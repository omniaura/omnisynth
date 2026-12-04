/**
 * `omnisynth master`: a deterministic mastering chain, and the processors the
 * render mix chain (`render --mix`, `// @mix`) reuses per orbit.
 *
 * Chain (in order): clean-up high-pass, low end to mono, corrective EQ (tilt
 * toward neutral, mud cut, static de-harsh), the psychoacoustic bass exciter
 * (2nd/3rd harmonics of 40–150 Hz so a phone suggests the missing
 * fundamental), gentle 4-band compression whose 2–5 kHz band is keyed to the
 * mids (dynamic de-harsh), then loudness gain, a soft clipper for transient
 * overs, and a true-peak limiter at -1 dBTP.
 *
 * Every decision is computed from measurements, so the same input gives the
 * same output and the report says what changed and why.
 */
import { integratedLoudness, limit, round, samplePeak, toDb } from "./dsp.ts";
import { applyFilters, biquad, type Biquad, butterworth, filtered, linkwitzRiley, loudnessStats, mono, peakFollower, rmsEnvelope, spectralFrames, thirdOctaveLtas, tilt, truePeakDb, REFERENCE_TILT } from "./spectrum.ts";

// ---------------------------------------------------------------- processors

export interface EqBand {
  type: "peak" | "lowshelf" | "highshelf" | "hpf" | "lpf" | "notch";
  hz: number;
  db?: number;
  q?: number;
  /** For hpf/lpf: Butterworth order (2, 4, 6, 8). Default 2. */
  order?: number;
}

export function eqFilters(bands: EqBand[], sampleRate: number): Biquad[] {
  const out: Biquad[] = [];
  for (const b of bands) {
    if (!(b.hz > 0)) throw new Error(`EQ band needs hz > 0: ${JSON.stringify(b)}`);
    if (b.type === "hpf" || b.type === "lpf") out.push(...butterworth(b.type === "hpf" ? "highpass" : "lowpass", b.hz, sampleRate, Math.max(2, Math.round((b.order ?? 2) / 2) * 2)));
    else if (b.type === "notch") out.push(biquad("peak", b.hz, sampleRate, b.q ?? 4, b.db ?? -12));
    else if (b.type === "peak" || b.type === "lowshelf" || b.type === "highshelf") out.push(biquad(b.type, b.hz, sampleRate, b.q ?? (b.type === "peak" ? 1 : Math.SQRT1_2), b.db ?? 0));
    else throw new Error(`unknown EQ type "${(b as EqBand).type}" (peak, lowshelf, highshelf, hpf, lpf, notch)`);
  }
  return out;
}

export function applyEq(channels: Float32Array[], sampleRate: number, bands: EqBand[]): void {
  if (!bands.length) return;
  for (const c of channels) applyFilters(c, eqFilters(bands, sampleRate));
}

/** Everything below `hz` to mono: the side channel is high-passed (Linkwitz-Riley 24 dB/oct). */
export function monoBelow(channels: Float32Array[], sampleRate: number, hz: number): void {
  if (channels.length < 2 || !(hz > 0)) return;
  const [L, R] = channels;
  const side = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) side[i] = (L[i] - R[i]) / 2;
  const hp = filtered(side, linkwitzRiley("highpass", hz, sampleRate));
  for (let i = 0; i < L.length; i++) {
    const m = (L[i] + R[i]) / 2;
    L[i] = m + hp[i];
    R[i] = m - hp[i];
  }
}

export interface ExciterOptions {
  /** Source band, Hz (default 40–150). */
  from?: number;
  to?: number;
  /** Drive 0..1: how much energy goes to the 3rd and higher harmonics vs the 2nd (default 0.5). */
  amount?: number;
  /** Level of the generated harmonics relative to the source band's RMS, 0..2 (default 0.5 ≈ -6 dB). */
  mix?: number;
  /** Where the harmonics are kept (default 280 Hz–1.2 kHz: phones play it, it stays out of the 200–280 Hz mud, and it stops below the nasal 1.5–2 kHz). */
  lo?: number;
  hi?: number;
}

/**
 * Psychoacoustic bass exciter: isolate the source band, normalize it by its
 * envelope (so u ≈ sin θ), and apply Chebyshev polynomials T2 and T3 (and T4,
 * T5 with more drive), which turn sin θ into exactly the 2nd, 3rd… harmonic,
 * then restore the envelope. The ear hears the pitch of the missing
 * fundamental from those harmonics on a speaker that cannot play it.
 * Harmonics are band-limited to lo–hi and added in parallel, in mono.
 * Returns the harmonic level added (dB relative to the source band).
 */
export function exciter(channels: Float32Array[], sampleRate: number, o: ExciterOptions = {}): { addedDb: number; sourceDb: number } {
  const from = o.from ?? 40;
  const to = o.to ?? 150;
  const drive = Math.max(0, Math.min(1, o.amount ?? 0.5));
  const mixLevel = Math.max(0, Math.min(2, o.mix ?? 0.5));
  const m = mono(channels);
  const band = filtered(m, [...butterworth("highpass", from, sampleRate, 2), ...butterworth("lowpass", to, sampleRate, 4)]);
  // Envelope: peak follower with a release longer than the lowest period, then smoothed.
  const env = peakFollower(band, sampleRate, Math.max(25, 2000 / from));
  const smooth = filtered(env, butterworth("lowpass", Math.max(5, from / 4), sampleRate, 2));
  const w = [0, 0, 1, 0.35 + 0.65 * drive, 0.6 * drive, 0.4 * drive];
  const h = new Float32Array(m.length);
  let peakEnv = 0;
  for (let i = 0; i < env.length; i++) peakEnv = Math.max(peakEnv, smooth[i]);
  const gate = peakEnv * 1e-3;
  for (let i = 0; i < m.length; i++) {
    const e = Math.max(smooth[i], Math.abs(band[i]));
    if (e <= gate) continue;
    const u = Math.max(-1, Math.min(1, band[i] / e));
    // Chebyshev T_n(u) = cos(n·acos u); with u = sin θ these are pure harmonics.
    const t2 = 2 * u * u - 1;
    const t3 = 4 * u * u * u - 3 * u;
    const t4 = 8 * u ** 4 - 8 * u * u + 1;
    const t5 = 16 * u ** 5 - 20 * u ** 3 + 5 * u;
    h[i] = e * (w[2] * t2 + w[3] * t3 + w[4] * t4 + w[5] * t5);
  }
  applyFilters(h, [...butterworth("highpass", o.lo ?? 280, sampleRate, 4), ...butterworth("lowpass", o.hi ?? 1200, sampleRate, 2)]);
  // Level: harmonics at `mix` × the source band's RMS.
  let eb = 0;
  let eh = 0;
  for (let i = 0; i < m.length; i++) {
    eb += band[i] * band[i];
    eh += h[i] * h[i];
  }
  if (eb <= 0 || eh <= 0 || mixLevel === 0) return { addedDb: -Infinity, sourceDb: round(toDb(Math.sqrt(eb / Math.max(1, m.length)))) };
  const g = mixLevel * Math.sqrt(eb / eh);
  for (const c of channels) for (let i = 0; i < c.length; i++) c[i] += h[i] * g;
  return { addedDb: round(toDb(mixLevel), 1), sourceDb: round(toDb(Math.sqrt(eb / m.length)), 1) };
}

/** Soft saturation (tanh, level-compensated) for a part that needs upper harmonics. */
export function saturate(channels: Float32Array[], drive: number): void {
  const k = 1 + Math.max(0, drive) * 9;
  const norm = 1 / Math.tanh(k);
  for (const c of channels) for (let i = 0; i < c.length; i++) c[i] = Math.tanh(k * c[i]) * norm;
}

/**
 * Soft clipper for transient overs before the limiter: samples above
 * `thresholdDb` are rounded off with a tanh knee so their peak cannot exceed
 * `ceilingDb`. Short drum and click transients take this with far less
 * audible pumping than a limiter pulling the whole mix down for each hit.
 * Returns the largest peak reduction, dB.
 */
export function softClip(channels: Float32Array[], thresholdDb: number, ceilingDb: number): number {
  const t = Math.pow(10, thresholdDb / 20);
  const c = Math.pow(10, ceilingDb / 20);
  const room = Math.max(1e-6, c - t);
  let maxRed = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]);
      if (a <= t) continue;
      const y = t + room * Math.tanh((a - t) / room);
      maxRed = Math.max(maxRed, 20 * Math.log10(a / y));
      ch[i] = Math.sign(ch[i]) * y;
    }
  }
  return round(maxRed, 2);
}

/** Look-ahead limiter iterated until the 4x-oversampled true peak is at or below `ceilingDb`. */
export function truePeakLimit(channels: Float32Array[], sampleRate: number, ceilingDb = -1): { limiterDb: number; truePeakDb: number } {
  let ceil = ceilingDb;
  let limiterDb = 0;
  let tp = truePeakDb(channels);
  for (let pass = 0; pass < 5 && tp > ceilingDb; pass++) {
    limiterDb = Math.max(limiterDb, limit(channels, sampleRate, ceil));
    tp = truePeakDb(channels);
    ceil -= Math.max(0.05, tp - ceilingDb);
  }
  return { limiterDb: round(limiterDb, 2), truePeakDb: tp };
}

interface Split {
  bands: Float32Array[][];
}

/** 4-band Linkwitz-Riley split (120 Hz, 2 kHz, 5 kHz) with allpass compensation so the bands sum flat. */
function split4(channels: Float32Array[], sampleRate: number): Split {
  const xs = [120, 2000, 5000];
  const ap = (x: Float32Array, hz: number) => {
    const lp = filtered(x, linkwitzRiley("lowpass", hz, sampleRate));
    const hp = filtered(x, linkwitzRiley("highpass", hz, sampleRate));
    for (let i = 0; i < x.length; i++) lp[i] += hp[i];
    return lp;
  };
  const bands: Float32Array[][] = [[], [], [], []];
  for (const c of channels) {
    let low = filtered(c, linkwitzRiley("lowpass", xs[0], sampleRate));
    const rest = filtered(c, linkwitzRiley("highpass", xs[0], sampleRate));
    let mid = filtered(rest, linkwitzRiley("lowpass", xs[1], sampleRate));
    const r2 = filtered(rest, linkwitzRiley("highpass", xs[1], sampleRate));
    const pres = filtered(r2, linkwitzRiley("lowpass", xs[2], sampleRate));
    const high = filtered(r2, linkwitzRiley("highpass", xs[2], sampleRate));
    low = ap(ap(low, xs[1]), xs[2]);
    mid = ap(mid, xs[2]);
    bands[0].push(low);
    bands[1].push(mid);
    bands[2].push(pres);
    bands[3].push(high);
  }
  return { bands };
}

/**
 * Compress only what jumps above the band's own local level (2 s RMS) by more than
 * `aboveDb`: peaks get tamed, but a quiet intro and a loud drop keep their difference
 * (loudness range survives). 5 ms control steps, smoothed attack/release.
 */
function peakCompress(chs: Float32Array[], sampleRate: number, o: { ratio: number; aboveDb: number; maxGrDb: number; attackMs: number; releaseMs: number }): number {
  const m = mono(chs);
  const fast = rmsEnvelope(m, sampleRate, 5, 15);
  const slow = rmsEnvelope(m, sampleRate, 5, 2000);
  const step = Math.round(0.005 * sampleRate);
  const att = Math.exp(-5 / o.attackMs);
  const rel = Math.exp(-5 / o.releaseMs);
  // Center the slow window on each step (rmsEnvelope's window starts at the step).
  const lag = Math.round(1000 / 5);
  let gr = 0;
  let maxGr = 0;
  const n = m.length;
  for (let s = 0; s * step < n; s++) {
    const f = fast[s] ?? 0;
    const sl = slow[Math.max(0, s - lag)] ?? 0;
    const over = f > 1e-7 && sl > 1e-7 ? toDb(f) - toDb(sl) - o.aboveDb : -1;
    const target = over > 0 ? Math.min(o.maxGrDb, over * (1 - 1 / o.ratio)) : 0;
    gr = target > gr ? att * gr + (1 - att) * target : rel * gr + (1 - rel) * target;
    maxGr = Math.max(maxGr, gr);
    const g = Math.pow(10, -gr / 20);
    for (const c of chs) for (let i = s * step; i < Math.min(n, (s + 1) * step); i++) c[i] *= g;
  }
  return maxGr;
}

export interface MultibandReport {
  /** Max gain reduction per band, dB. */
  lowDb: number;
  midDb: number;
  presenceDb: number;
  highDb: number;
}

/**
 * Gentle 4-band compression (ratio 1.5–2) of peaks more than 6 dB above each band's
 * local 2 s level, at most `maxGrDb` (default 3 dB), so sections keep their levels. The 2–5 kHz band
 * is keyed to the 500 Hz–2 kHz band: it is pulled down when it rises more than
 * `deharshDb` above its usual relation to the mids (dynamic de-harsh).
 */
export function multiband(channels: Float32Array[], sampleRate: number, o: { ratio?: number; deharshDb?: number; deharshDepth?: number; maxGrDb?: number } = {}): MultibandReport {
  const { bands } = split4(channels, sampleRate);
  const ratio = o.ratio ?? 1.6;
  const red: number[] = [];
  for (const k of [0, 1, 3]) red[k] = peakCompress(bands[k], sampleRate, { ratio, aboveDb: 6, maxGrDb: o.maxGrDb ?? 3, attackMs: k === 0 ? 20 : 8, releaseMs: k === 0 ? 200 : 120 });
  // Keyed de-harsh: presence vs mid envelopes (10 ms steps).
  const step = Math.round(0.01 * sampleRate);
  const pEnv = rmsEnvelope(mono(bands[2]), sampleRate, 10, 30);
  const mEnv = rmsEnvelope(mono(bands[1]), sampleRate, 10, 30);
  const diff = Array.from(pEnv, (p, i) => (p > 1e-7 && mEnv[i] > 1e-7 ? toDb(p) - toDb(mEnv[i]) : -60));
  const usual = [...diff].filter((d) => d > -59).sort((a, b) => a - b);
  const typical = usual.length ? usual[Math.floor(usual.length * 0.5)] : 0;
  const allow = o.deharshDb ?? 3;
  const depth = o.deharshDepth ?? 4;
  let gr = 0;
  let maxGr = 0;
  const att = Math.exp(-1 / 0.5);
  const rel = Math.exp(-1 / 8);
  const n = bands[2][0].length;
  for (let s = 0; s * step < n; s++) {
    const over = (diff[s] ?? -60) - (typical + allow);
    const target = over > 0 ? Math.min(depth, over * 0.7) : 0;
    gr = target > gr ? att * gr + (1 - att) * target : rel * gr + (1 - rel) * target;
    maxGr = Math.max(maxGr, gr);
    const g = Math.pow(10, -gr / 20);
    for (const c of bands[2]) for (let i = s * step; i < Math.min(n, (s + 1) * step); i++) c[i] *= g;
  }
  red[2] = maxGr;
  for (let ch = 0; ch < channels.length; ch++) {
    const out = channels[ch];
    for (let i = 0; i < out.length; i++) out[i] = bands[0][ch][i] + bands[1][ch][i] + bands[2][ch][i] + bands[3][ch][i];
  }
  return { lowDb: round(red[0], 1), midDb: round(red[1], 1), presenceDb: round(red[2], 1), highDb: round(red[3], 1) };
}

// ---------------------------------------------------------------- the chain

export type MasterTarget = "phone" | "headphones" | "balanced";

export interface MasterOptions {
  target?: MasterTarget;
  lufs?: number;
  ceilingDb?: number;
  /** Hz below which the mix is mono; 0 disables. Default 120. */
  monoBelow?: number;
  /** Override the exciter mix (0 disables). */
  exciterMix?: number;
}

export interface MasterReport {
  target: MasterTarget;
  changes: string[];
  inputLufs: number;
  outputLufs: number;
  outputTruePeakDb: number;
  gainDb: number;
  clipperDb: number;
  limiterDb: number;
  multiband: MultibandReport;
  eq: EqBand[];
  exciter?: { mix: number; amount: number; addedDb: number };
  /** Input crest (peak - RMS) and how the transient overs were handled. */
  crestDb: number;
}

export function master(channels: Float32Array[], sampleRate: number, o: MasterOptions = {}): MasterReport {
  const target = o.target ?? "balanced";
  const lufsTarget = o.lufs ?? -14;
  const ceiling = o.ceilingDb ?? -1;
  const changes: string[] = [];
  const inputLufs = integratedLoudness(channels, sampleRate);
  if (!Number.isFinite(inputLufs)) throw new Error("input is silent; nothing to master");
  const before = loudnessStats(channels, sampleRate);

  // 1. Clean-up high-pass and low end to mono.
  const sub = target === "phone" ? 35 : 25;
  applyEq(channels, sampleRate, [{ type: "hpf", hz: sub, order: 4 }]);
  changes.push(`high-pass ${sub} Hz (24 dB/oct): removes inaudible rumble that eats headroom`);
  const mb = o.monoBelow ?? 120;
  if (mb > 0 && channels.length > 1) {
    monoBelow(channels, sampleRate, mb);
    changes.push(`low end mono below ${mb} Hz (side channel high-passed): bass and kick sit centered and survive a mono speaker`);
  }

  // 2. Corrective EQ from the measured spectrum.
  const t = tilt(thirdOctaveLtas(spectralFrames(channels, sampleRate)));
  const eq: EqBand[] = [];
  const tiltFix = Math.max(-2, Math.min(2, (REFERENCE_TILT - t.slopeDbPerOct) * 1.2));
  if (Math.abs(tiltFix) >= 0.5) {
    eq.push({ type: "highshelf", hz: 4500, db: round(tiltFix, 1), q: 0.6 });
    changes.push(`tilt: high shelf ${tiltFix > 0 ? "+" : ""}${round(tiltFix, 1)} dB at 4.5 kHz (spectrum slope ${t.slopeDbPerOct} dB/oct vs neutral ${REFERENCE_TILT})`);
  }
  if (t.mudDb > 1.5) {
    const cut = -Math.min(3, round((t.mudDb - 1) * 0.8, 1));
    eq.push({ type: "peak", hz: 300, db: cut, q: 1 });
    changes.push(`mud: ${cut} dB at 300 Hz (200–500 Hz was ${t.mudDb} dB over neutral)`);
  }
  const harshAllow = target === "phone" ? 0 : 1;
  if (t.harshDb > harshAllow) {
    const cut = -Math.min(3, round((t.harshDb - harshAllow) * 0.6, 1));
    eq.push({ type: "peak", hz: 3200, db: cut, q: 0.9 });
    changes.push(`de-harsh (static): ${cut} dB at 3.2 kHz (2–5 kHz was ${t.harshDb} dB over neutral)`);
  }
  if (target === "phone") {
    eq.push({ type: "peak", hz: 2700, db: -1.5, q: 1.2 }, { type: "lowshelf", hz: 80, db: -3, q: 0.7 });
    changes.push("phone: -1.5 dB at 2.7 kHz (pre-compensates the speaker's resonance) and -3 dB low shelf at 80 Hz (a phone cannot play it; frees headroom)");
  }
  applyEq(channels, sampleRate, eq);

  // 3. Bass exciter.
  let ex: MasterReport["exciter"];
  const exMix = o.exciterMix ?? (target === "phone" ? 0.7 : target === "balanced" ? 0.4 : 0);
  if (exMix > 0) {
    const amount = target === "phone" ? 0.7 : 0.4;
    const r = exciter(channels, sampleRate, { from: 40, to: 150, amount, mix: exMix });
    ex = { mix: exMix, amount, addedDb: r.addedDb };
    if (Number.isFinite(r.addedDb)) changes.push(`bass exciter: 2nd/3rd${amount > 0.5 ? "/4th/5th" : ""} harmonics of 40–150 Hz at ${r.addedDb} dB relative to that band, kept to 280 Hz–1.2 kHz, so phones suggest the missing fundamental`);
  }

  // 4. Gentle multiband compression with keyed de-harsh.
  const mbr = multiband(channels, sampleRate, { ratio: target === "phone" ? 2 : 1.5, deharshDb: target === "phone" ? 2 : 3, deharshDepth: target === "phone" ? 5 : 3, maxGrDb: target === "phone" ? 4 : 3 });
  changes.push(`multiband (120 Hz / 2 kHz / 5 kHz): peaks reduced at most low ${mbr.lowDb} dB, mid ${mbr.midDb} dB, high ${mbr.highDb} dB; 2–5 kHz keyed to the mids took off up to ${mbr.presenceDb} dB where it jumped above its usual level`);

  // 5. Loudness, soft clip for transient overs, true-peak limit. Fixed passes (deterministic).
  let gainDb = 0;
  let clipperDb = 0;
  let limiterDb = 0;
  let tp = truePeakDb(channels);
  for (let pass = 0; pass < 3; pass++) {
    const cur = round(integratedLoudness(channels, sampleRate), 2);
    const step = round(lufsTarget - cur, 2);
    if (Math.abs(step) < 0.05) break;
    const g = Math.pow(10, step / 20);
    for (const c of channels) for (let i = 0; i < c.length; i++) c[i] *= g;
    gainDb += step;
    // Crest-aware staging: when transients overshoot the ceiling by more than 2 dB, a soft
    // clipper takes the first (up to 4) dB off them, so the limiter does not pump the whole
    // mix for every hit; the limiter handles the rest.
    const over = toDb(samplePeak(channels)) - ceiling;
    if (over > 2) {
      const clipCeil = ceiling + Math.max(0, over - 4);
      clipperDb = Math.max(clipperDb, softClip(channels, clipCeil - 3, clipCeil));
    }
    const l = truePeakLimit(channels, sampleRate, ceiling);
    limiterDb = Math.max(limiterDb, l.limiterDb);
    tp = l.truePeakDb;
  }
  const outputLufs = round(integratedLoudness(channels, sampleRate));
  changes.push(`loudness: ${round(inputLufs)} → ${outputLufs} LUFS (gain ${round(gainDb, 1)} dB)${clipperDb > 0 ? `; soft clipper took ${clipperDb} dB off transient overs (input crest ${before.crestDb} dB)` : ""}; true-peak limiter ${limiterDb} dB to ${tp} dBTP (ceiling ${ceiling})`);
  if (limiterDb > 4) changes.push(`warning: the limiter still reduced ${limiterDb} dB; transient layers (clicks, beaters) are peaking far above the body of the mix. Lower them in Strudel or aim for a quieter --lufs`);
  return { target, changes, inputLufs: round(inputLufs), outputLufs, outputTruePeakDb: tp, gainDb: round(gainDb, 2), clipperDb, limiterDb, multiband: mbr, eq, ...(ex ? { exciter: ex } : {}), crestDb: before.crestDb };
}
