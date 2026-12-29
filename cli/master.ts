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
import { maxDecodedBytes } from "./analyze.ts";
import { applyGain, clampFiniteSample, integratedLoudness, limit, normalizeLoudness, round, samplePeak, toDb } from "./dsp.ts";
import { bassHarmonicSupport } from "./mixcheck.ts";
import { applyFilters, biquad, type Biquad, butterworth, filtered, linkwitzRiley, loudnessStats, MAX_RMS_ENVELOPE_STEPS, MAX_TRUE_PEAK_SAMPLES, mono, rmsEnvelope, spectralFrames, thirdOctaveLtas, tilt, truePeakDb, REFERENCE_TILT } from "./spectrum.ts";

// ---------------------------------------------------------------- processors

export interface EqBand {
  type: "peak" | "lowshelf" | "highshelf" | "hpf" | "lpf" | "notch";
  hz: number;
  db?: number;
  q?: number;
  /** For hpf/lpf: Butterworth order (2, 4, 6, 8). Default 2. */
  order?: number;
}

export const MAX_EQ_BANDS = 32;
export const MAX_BUTTERWORTH_ORDER = 16;

export function eqFilters(bands: EqBand[], sampleRate: number): Biquad[] {
  if (bands.length > MAX_EQ_BANDS) throw new Error(`EQ chain exceeds maximum of ${MAX_EQ_BANDS} bands`);
  const out: Biquad[] = [];
  for (const b of bands) {
    if (!Number.isFinite(b.hz) || !(b.hz > 0)) throw new Error(`EQ band needs hz > 0: ${JSON.stringify(b)}`);
    if (b.type === "hpf" || b.type === "lpf") {
      const rawOrder = b.order ?? 2;
      if (!Number.isFinite(rawOrder) || rawOrder <= 0 || rawOrder > MAX_BUTTERWORTH_ORDER) {
        throw new Error(`EQ ${b.type} order must be between 1 and ${MAX_BUTTERWORTH_ORDER} (got ${rawOrder})`);
      }
      out.push(...butterworth(b.type === "hpf" ? "highpass" : "lowpass", b.hz, sampleRate, Math.max(2, Math.min(MAX_BUTTERWORTH_ORDER, Math.round(rawOrder / 2) * 2))));
    } else if (b.type === "notch") {
      const q = b.q ?? 4;
      if (!Number.isFinite(q) || q < 0.05 || q > 100) throw new Error(`EQ notch q must be between 0.05 and 100 (got ${q})`);
      out.push(biquad("notch", b.hz, sampleRate, q));
    } else if (b.type === "peak" || b.type === "lowshelf" || b.type === "highshelf") {
      const q = b.q ?? (b.type === "peak" ? 1 : Math.SQRT1_2);
      const db = b.db ?? 0;
      if (!Number.isFinite(q) || q < 0.05 || q > 100) throw new Error(`EQ ${b.type} q must be between 0.05 and 100 (got ${q})`);
      if (!Number.isFinite(db) || db < -48 || db > 48) throw new Error(`EQ ${b.type} db must be between -48 and 48 (got ${db})`);
      out.push(biquad(b.type, b.hz, sampleRate, q, db));
    } else throw new Error(`unknown EQ type "${(b as EqBand).type}" (peak, lowshelf, highshelf, hpf, lpf, notch)`);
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
  for (let i = 0; i < L.length; i++) {
    const l = clampFiniteSample(L[i]);
    const r = clampFiniteSample(R[i]);
    L[i] = l;
    R[i] = r;
    side[i] = (l - r) / 2;
  }
  applyFilters(side, linkwitzRiley("highpass", hz, sampleRate));
  for (let i = 0; i < L.length; i++) {
    const m = (L[i] + R[i]) / 2;
    L[i] = clampFiniteSample(m + side[i]);
    R[i] = clampFiniteSample(m - side[i]);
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
export function exciter(channels: Float32Array[], sampleRate: number, o: ExciterOptions = {}): { addedDb: number; sourceDb: number; harmonics?: Float32Array } {
  const from = o.from ?? 40;
  const to = o.to ?? 150;
  const lo = o.lo ?? 280;
  const hi = o.hi ?? 1200;
  if (!Number.isFinite(from) || !Number.isFinite(to) || from <= 0 || to <= from) throw new Error("exciter requires 0 < from < to");
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo <= 0 || hi <= lo) throw new Error("exciter requires 0 < lo < hi");
  const drive = Math.max(0, Math.min(1, o.amount ?? 0.5));
  const mixLevel = Math.max(0, Math.min(2, o.mix ?? 0.5));
  const frames = channels[0]?.length ?? 0;
  const envStep = Math.max(1, Math.round(0.001 * sampleRate));
  if (Math.floor(frames / envStep) > MAX_RMS_ENVELOPE_STEPS) {
    throw new Error(`audio duration exceeds maximum exciter analysis budget (${MAX_RMS_ENVELOPE_STEPS} ms)`);
  }
  // Avoid duplicating mono inputs and stream the peak follower in O(1) memory instead of holding 5x full buffers.
  const m = channels.length === 1 ? channels[0] : mono(channels);
  const band = filtered(m, [...butterworth("highpass", from, sampleRate, 2), ...butterworth("lowpass", to, sampleRate, 4)]);
  // Envelope: instant-attack peak follower whose release spans the lowest period. It must not
  // lag the attack: a late envelope pins u at ±1 and the polynomials emit a square-wave burst.
  const releaseMs = Math.max(25, Math.min(2000, 2000 / from));
  const rel = Math.exp(-1000 / (releaseMs * sampleRate));
  let peakEnv = 0;
  let envState = 0;
  for (let i = 0; i < band.length; i++) {
    const a = Math.abs(band[i]);
    envState = a > envState ? a : envState * rel;
    if (envState > peakEnv) peakEnv = envState;
  }
  const w = [0, 0, 1, 0.35 + 0.65 * drive, 0.6 * drive, 0.4 * drive];
  const h = new Float32Array(m.length);
  const gate = peakEnv * 1e-3;
  envState = 0;
  let eb = 0;
  for (let i = 0; i < m.length; i++) {
    const bv = band[i];
    eb += bv * bv;
    const a = Math.abs(bv);
    envState = a > envState ? a : envState * rel;
    const e = Math.max(envState, a);
    if (e <= gate) continue;
    const u = Math.max(-1, Math.min(1, bv / e));
    // Chebyshev T_n(u) = cos(n·acos u); with u = sin θ these are pure harmonics.
    const t2 = 2 * u * u - 1;
    const t3 = 4 * u * u * u - 3 * u;
    const t4 = 8 * u ** 4 - 8 * u * u + 1;
    const t5 = 16 * u ** 5 - 20 * u ** 3 + 5 * u;
    h[i] = e * (w[2] * t2 + w[3] * t3 + w[4] * t4 + w[5] * t5);
  }
  applyFilters(h, [...butterworth("highpass", lo, sampleRate, 4), ...butterworth("lowpass", hi, sampleRate, 4)]);
  // The band filters delay the harmonics behind the bass attack; heard together, the late
  // copy reads as a doubled transient. Offline we can undo it: find the lag (0–40 ms) that best
  // lines the harmonics' envelope up with the dry signal's and shift them earlier by it.
  const envDry = rmsEnvelope(m, sampleRate, 1, 4);
  const envH = rmsEnvelope(h, sampleRate, 1, 4);
  let bestLag = 0;
  let bestScore = -Infinity;
  for (let lag = 0; lag <= 40; lag++) {
    let acc = 0;
    // Mean over the overlap, so larger lags are not penalized for having fewer products.
    const overlap = Math.min(envDry.length, envH.length - lag);
    for (let i = 0; i < overlap; i++) acc += envDry[i] * envH[i + lag];
    acc /= Math.max(1, overlap);
    if (acc > bestScore) [bestScore, bestLag] = [acc, lag];
  }
  if (bestLag > 0) {
    const shift = Math.round((bestLag / 1000) * sampleRate);
    h.copyWithin(0, shift);
    h.fill(0, h.length - shift);
  }
  // Level: harmonics at `mix` × the source band's RMS.
  let eh = 0;
  for (let i = 0; i < h.length; i++) eh += h[i] * h[i];
  if (eb <= 0 || eh <= 0 || mixLevel === 0) return { addedDb: -Infinity, sourceDb: round(toDb(Math.sqrt(eb / Math.max(1, m.length)))) };
  const g = mixLevel * Math.sqrt(eb / eh);
  for (let i = 0; i < h.length; i++) h[i] *= g;
  for (const c of channels) for (let i = 0; i < c.length; i++) c[i] += h[i];
  return { addedDb: round(toDb(mixLevel), 1), sourceDb: round(toDb(Math.sqrt(eb / m.length)), 1), harmonics: h };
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
export function softClip(channels: Float32Array[], thresholdDb: number, ceilingDb: number, gains?: Float32Array[]): number {
  const t = Math.pow(10, thresholdDb / 20);
  const c = Math.pow(10, ceilingDb / 20);
  const room = Math.max(1e-6, c - t);
  let maxRed = 0;
  for (let chIdx = 0; chIdx < channels.length; chIdx++) {
    const ch = channels[chIdx];
    const chGains = gains ? gains[chIdx] : undefined;
    for (let i = 0; i < ch.length; i++) {
      const s = ch[i];
      if (!Number.isFinite(s)) {
        ch[i] = 0;
        if (chGains) chGains[i] = 0;
        continue;
      }
      const a = Math.abs(s);
      if (a <= t) continue;
      const y = t + room * Math.tanh((a - t) / room);
      const red = 20 * Math.log10(a / y);
      if (Number.isFinite(red) && red > maxRed) maxRed = red;
      ch[i] = Math.sign(s) * y;
      if (chGains) chGains[i] *= y / a;
    }
  }
  return round(maxRed, 2);
}

/** Look-ahead limiter iterated until the 4x-oversampled true peak is at or below `ceilingDb`. */
export function truePeakLimit(channels: Float32Array[], sampleRate: number, ceilingDb = -1, envelope?: Float32Array): { limiterDb: number; truePeakDb: number } {
  // Aim 0.05 dB under the ceiling so the 2-decimal true peak never reads above it.
  ceilingDb -= 0.05;
  let ceil = ceilingDb;
  let limiterDb = 0;
  let tp = truePeakDb(channels);
  for (let pass = 0; pass < 5 && tp > ceilingDb; pass++) {
    limiterDb = Math.max(limiterDb, limit(channels, sampleRate, ceil, envelope));
    tp = truePeakDb(channels);
    ceil -= Math.max(0.05, tp - ceilingDb);
  }
  return { limiterDb: round(limiterDb, 2), truePeakDb: tp };
}

/** Measure per channel so long exports can stay within the meter's sample budget. */
function exportPeakDb(channels: Float32Array[]): number {
  let peak = -180;
  for (const channel of channels) {
    for (let start = 0; start < channel.length; start += MAX_TRUE_PEAK_SAMPLES - 24) {
      // Overlap by the interpolation kernel so joins retain their neighbours.
      const block = channel.subarray(start, start + MAX_TRUE_PEAK_SAMPLES);
      peak = Math.max(peak, truePeakDb([block]));
      if (start + block.length === channel.length) break;
    }
  }
  return peak;
}

/** Preserve the limiter's dynamics and stereo balance. A final linked trim also
 * goes into the stem envelope, so recombining stems reproduces the mix. */
export function normalizeForExport(channels: Float32Array[], sampleRate: number, targetLufs: number, ceilingDb = -1, envelope?: Float32Array) {
  const report = normalizeLoudness(channels, sampleRate, targetLufs, ceilingDb, envelope);
  const peak = exportPeakDb(channels);
  const trim = round(Math.max(0, peak - ceilingDb + 0.05));
  if (!trim) return { ...report, truePeakTrimDb: 0, outputTruePeakDb: peak };

  const gain = Math.pow(10, -trim / 20);
  applyGain(channels, gain);
  if (envelope) applyGain([envelope], gain);
  return {
    ...report,
    truePeakTrimDb: trim,
    outputTruePeakDb: exportPeakDb(channels),
    outputPeakDb: round(Math.max(-180, toDb(samplePeak(channels)))),
    outputLufs: round(Math.max(-180, integratedLoudness(channels, sampleRate))),
  };
}

/** Stateful biquad cascade for O(blockSize) streaming Linkwitz-Riley splitting. */
interface StatefulCascade {
  filters: Biquad[];
  z1: Float64Array;
  z2: Float64Array;
}

function makeCascade(filters: Biquad[]): StatefulCascade {
  return { filters, z1: new Float64Array(filters.length), z2: new Float64Array(filters.length) };
}

const MAX_CASCADE_FINITE_SAMPLE = 1e12;

function runCascade(x: Float32Array, len: number, c: StatefulCascade): void {
  const { filters, z1, z2 } = c;
  for (let k = 0; k < filters.length; k++) {
    const f = filters[k];
    let s1 = z1[k];
    let s2 = z2[k];
    for (let i = 0; i < len; i++) {
      const raw = x[i];
      const v = Number.isFinite(raw)
        ? raw > MAX_CASCADE_FINITE_SAMPLE
          ? MAX_CASCADE_FINITE_SAMPLE
          : raw < -MAX_CASCADE_FINITE_SAMPLE
            ? -MAX_CASCADE_FINITE_SAMPLE
            : raw
        : 0;
      const y = f.b0 * v + s1;
      s1 = f.b1 * v - f.a1 * y + s2;
      s2 = f.b2 * v - f.a2 * y;
      x[i] = Number.isFinite(y)
        ? y > MAX_CASCADE_FINITE_SAMPLE
          ? MAX_CASCADE_FINITE_SAMPLE
          : y < -MAX_CASCADE_FINITE_SAMPLE
            ? -MAX_CASCADE_FINITE_SAMPLE
            : y
        : 0;
    }
    z1[k] = Number.isFinite(s1) ? s1 : 0;
    z2[k] = Number.isFinite(s2) ? s2 : 0;
  }
}

const SPLIT4_BLOCK_SAMPLES = 65536;

interface Split4State {
  lp0: StatefulCascade;
  hp0: StatefulCascade;
  lp1: StatefulCascade;
  hp1: StatefulCascade;
  lp2: StatefulCascade;
  hp2: StatefulCascade;
  apLow1Lp: StatefulCascade;
  apLow1Hp: StatefulCascade;
  apLow2Lp: StatefulCascade;
  apLow2Hp: StatefulCascade;
  apMid2Lp: StatefulCascade;
  apMid2Hp: StatefulCascade;
}

function createSplit4State(sampleRate: number): Split4State {
  const xs = [120, 2000, 5000];
  return {
    lp0: makeCascade(linkwitzRiley("lowpass", xs[0], sampleRate)),
    hp0: makeCascade(linkwitzRiley("highpass", xs[0], sampleRate)),
    lp1: makeCascade(linkwitzRiley("lowpass", xs[1], sampleRate)),
    hp1: makeCascade(linkwitzRiley("highpass", xs[1], sampleRate)),
    lp2: makeCascade(linkwitzRiley("lowpass", xs[2], sampleRate)),
    hp2: makeCascade(linkwitzRiley("highpass", xs[2], sampleRate)),
    apLow1Lp: makeCascade(linkwitzRiley("lowpass", xs[1], sampleRate)),
    apLow1Hp: makeCascade(linkwitzRiley("highpass", xs[1], sampleRate)),
    apLow2Lp: makeCascade(linkwitzRiley("lowpass", xs[2], sampleRate)),
    apLow2Hp: makeCascade(linkwitzRiley("highpass", xs[2], sampleRate)),
    apMid2Lp: makeCascade(linkwitzRiley("lowpass", xs[2], sampleRate)),
    apMid2Hp: makeCascade(linkwitzRiley("highpass", xs[2], sampleRate)),
  };
}

function split4Block(
  src: Float32Array,
  len: number,
  state: Split4State,
  low: Float32Array,
  mid: Float32Array,
  pres: Float32Array,
  rest: Float32Array,
  scratch: Float32Array,
): void {
  const apBlock = (x: Float32Array, lp: StatefulCascade, hp: StatefulCascade) => {
    scratch.set(x.subarray(0, len));
    runCascade(scratch, len, hp);
    runCascade(x, len, lp);
    for (let i = 0; i < len; i++) x[i] += scratch[i];
  };
  low.set(src.subarray(0, len));
  rest.set(src.subarray(0, len));
  runCascade(low, len, state.lp0);
  runCascade(rest, len, state.hp0);
  mid.set(rest.subarray(0, len));
  runCascade(mid, len, state.lp1);
  runCascade(rest, len, state.hp1);
  pres.set(rest.subarray(0, len));
  runCascade(pres, len, state.lp2);
  runCascade(rest, len, state.hp2);
  apBlock(low, state.apLow1Lp, state.apLow1Hp);
  apBlock(low, state.apLow2Lp, state.apLow2Hp);
  apBlock(mid, state.apMid2Lp, state.apMid2Hp);
}

/** Per-band gain, one value per control step, so the same gain can be applied to stems. */
export interface BandGains {
  stepSamples: number;
  gains: Float32Array[];
}

/** Compute an RMS envelope over `winSteps` control steps from per-step mean-square prefix sums. */
function rmsFromStepPrefix(prefix: Float64Array, frames: number, step: number, winMs: number, sampleRate: number): Float32Array {
  const count = Math.floor(frames / step);
  const out = new Float32Array(count);
  const winSamples = Math.max(1, Math.round((winMs / 1000) * sampleRate));
  const winSteps = Math.max(1, Math.round(winSamples / step));
  const totalSteps = prefix.length - 1;
  for (let s = 0; s < count; s++) {
    const startSample = s * step;
    const endStep = Math.min(totalSteps, s + winSteps);
    const endSample = Math.min(frames, endStep * step);
    const span = Math.max(1, endSample - startSample);
    const sumSq = Math.max(0, prefix[endStep] - prefix[s]);
    out[s] = Math.sqrt(sumSq / span);
  }
  return out;
}

/**
 * Gain curve that compresses only what jumps above the band's own local level (2 s RMS)
 * by more than `aboveDb`: peaks get tamed, but a quiet intro and a loud drop keep their
 * difference (loudness range survives). 5 ms control steps, smoothed attack/release.
 */
function peakCompressGainsFromPrefix(prefix: Float64Array, frames: number, sampleRate: number, step: number, o: { ratio: number; aboveDb: number; maxGrDb: number; attackMs: number; releaseMs: number }): { gains: Float32Array; maxGr: number } {
  const stepMs = (step / sampleRate) * 1000;
  const fast = rmsFromStepPrefix(prefix, frames, step, 15, sampleRate);
  const slow = rmsFromStepPrefix(prefix, frames, step, 2000, sampleRate);
  const att = Math.exp(-stepMs / o.attackMs);
  const rel = Math.exp(-stepMs / o.releaseMs);
  // Center the slow window on each step (rmsEnvelope's window starts at the step).
  const lag = Math.round(1000 / stepMs);
  const n = Math.ceil(frames / step);
  const gains = new Float32Array(n);
  let gr = 0;
  let maxGr = 0;
  for (let s = 0; s < n; s++) {
    const f = fast[s] ?? 0;
    const sl = slow[Math.max(0, s - lag)] ?? 0;
    const over = f > 1e-7 && sl > 1e-7 ? toDb(f) - toDb(sl) - o.aboveDb : -1;
    const target = over > 0 ? Math.min(o.maxGrDb, over * (1 - 1 / o.ratio)) : 0;
    gr = target > gr ? att * gr + (1 - att) * target : rel * gr + (1 - rel) * target;
    maxGr = Math.max(maxGr, gr);
    gains[s] = Math.pow(10, -gr / 20);
  }
  return { gains, maxGr };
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
 * local 2 s level, at most `maxGrDb` (default 3 dB), so sections keep their levels. The
 * 2–5 kHz band is keyed to the 500 Hz–2 kHz band instead: it is pulled down when it rises
 * more than `deharshDb` above its usual relation to the mids (dynamic de-harsh).
 * Returns the gain curves so stems can get exactly the same processing.
 */
export function multiband(channels: Float32Array[], sampleRate: number, o: { ratio?: number; deharshDb?: number; deharshDepth?: number; maxGrDb?: number } = {}): MultibandReport & { bandGains: BandGains } {
  const frames = channels[0]?.length ?? 0;
  const step = Math.max(1, Math.round(0.005 * sampleRate));
  const stepCount = Math.ceil(frames / step);
  if (stepCount > MAX_RMS_ENVELOPE_STEPS) {
    throw new Error(`audio duration exceeds maximum multiband analysis budget (${MAX_RMS_ENVELOPE_STEPS} steps)`);
  }
  // Stream the mono sum through the 4-band Linkwitz-Riley split in 65,536-sample blocks
  // (O(blockSize) auxiliary memory instead of holding 5x full-channel buffers in RAM).
  const prefixes = [
    new Float64Array(stepCount + 1),
    new Float64Array(stepCount + 1),
    new Float64Array(stepCount + 1),
    new Float64Array(stepCount + 1),
  ];
  const blockSize = Math.min(SPLIT4_BLOCK_SAMPLES, Math.max(1, frames));
  const srcBlock = new Float32Array(blockSize);
  const low = new Float32Array(blockSize);
  const mid = new Float32Array(blockSize);
  const pres = new Float32Array(blockSize);
  const rest = new Float32Array(blockSize);
  const scratch = new Float32Array(blockSize);
  const state = createSplit4State(sampleRate);
  const chCount = channels.length;
  const invCh = chCount > 0 ? 1 / chCount : 1;
  for (let off = 0; off < frames; off += blockSize) {
    const len = Math.min(blockSize, frames - off);
    if (chCount === 1) {
      srcBlock.set(channels[0].subarray(off, off + len));
    } else {
      for (let i = 0; i < len; i++) {
        let sum = 0;
        for (let c = 0; c < chCount; c++) sum += channels[c][off + i];
        srcBlock[i] = sum * invCh;
      }
    }
    split4Block(srcBlock, len, state, low, mid, pres, rest, scratch);
    for (let i = 0; i < len; i++) {
      const sIdx = Math.floor((off + i) / step) + 1;
      prefixes[0][sIdx] += low[i] * low[i];
      prefixes[1][sIdx] += mid[i] * mid[i];
      prefixes[2][sIdx] += pres[i] * pres[i];
      prefixes[3][sIdx] += rest[i] * rest[i];
    }
  }
  for (let k = 0; k < 4; k++) {
    const p = prefixes[k];
    for (let s = 1; s < p.length; s++) p[s] += p[s - 1];
  }
  const ratio = o.ratio ?? 1.6;
  const red: number[] = [];
  const gains: Float32Array[] = [];
  for (const k of [0, 1, 3]) {
    const r = peakCompressGainsFromPrefix(prefixes[k], frames, sampleRate, step, { ratio, aboveDb: 6, maxGrDb: o.maxGrDb ?? 3, attackMs: k === 0 ? 20 : 8, releaseMs: k === 0 ? 200 : 120 });
    gains[k] = r.gains;
    red[k] = r.maxGr;
  }
  // Keyed de-harsh: presence vs mid envelopes.
  const stepMs = (step / sampleRate) * 1000;
  const pEnv = rmsFromStepPrefix(prefixes[2], frames, step, 30, sampleRate);
  const mEnv = rmsFromStepPrefix(prefixes[1], frames, step, 30, sampleRate);
  const diff = new Float64Array(pEnv.length);
  let usualCount = 0;
  for (let i = 0; i < pEnv.length; i++) {
    const d = pEnv[i] > 1e-7 && mEnv[i] > 1e-7 ? toDb(pEnv[i]) - toDb(mEnv[i]) : -60;
    diff[i] = d;
    if (d > -59) usualCount++;
  }
  const usual = new Float64Array(usualCount);
  let ui = 0;
  for (let i = 0; i < diff.length; i++) if (diff[i] > -59) usual[ui++] = diff[i];
  usual.sort();
  const typical = usual.length ? usual[Math.floor(usual.length * 0.5)] : 0;
  const allow = o.deharshDb ?? 3;
  const depth = o.deharshDepth ?? 4;
  const n = stepCount;
  const pg = new Float32Array(n);
  let gr = 0;
  let maxGr = 0;
  const att = Math.exp(-stepMs / 5);
  const rel = Math.exp(-stepMs / 80);
  for (let s = 0; s < n; s++) {
    const over = (s < diff.length ? diff[s] : -60) - (typical + allow);
    const target = over > 0 ? Math.min(depth, over * 0.7) : 0;
    gr = target > gr ? att * gr + (1 - att) * target : rel * gr + (1 - rel) * target;
    maxGr = Math.max(maxGr, gr);
    pg[s] = Math.pow(10, -gr / 20);
  }
  gains[2] = pg;
  red[2] = maxGr;
  const bandGains = { stepSamples: step, gains };
  applyBandGains(channels, sampleRate, bandGains);
  return { lowDb: round(red[0], 1), midDb: round(red[1], 1), presenceDb: round(red[2], 1), highDb: round(red[3], 1), bandGains };
}

/** Split, apply the recorded per-band gain curves, and sum back, in place (streaming O(blockSize) per channel). */
export function applyBandGains(channels: Float32Array[], sampleRate: number, g: BandGains): void {
  const frames = channels[0]?.length ?? 0;
  if (frames === 0) return;
  const blockSize = Math.min(SPLIT4_BLOCK_SAMPLES, frames);
  const low = new Float32Array(blockSize);
  const mid = new Float32Array(blockSize);
  const pres = new Float32Array(blockSize);
  const rest = new Float32Array(blockSize);
  const scratch = new Float32Array(blockSize);
  const step = g.stepSamples;
  const g0 = g.gains[0];
  const g1 = g.gains[1];
  const g2 = g.gains[2];
  const g3 = g.gains[3];
  const last0 = g0.length - 1;
  const last1 = g1.length - 1;
  const last2 = g2.length - 1;
  const last3 = g3.length - 1;
  for (let ch = 0; ch < channels.length; ch++) {
    const out = channels[ch];
    const state = createSplit4State(sampleRate);
    for (let off = 0; off < frames; off += blockSize) {
      const len = Math.min(blockSize, frames - off);
      split4Block(out.subarray(off, off + len), len, state, low, mid, pres, rest, scratch);
      for (let i = 0; i < len; i++) {
        const s = Math.floor((off + i) / step);
        out[off + i] =
          low[i] * g0[s < last0 ? s : last0] +
          mid[i] * g1[s < last1 ? s : last1] +
          pres[i] * g2[s < last2 ? s : last2] +
          rest[i] * g3[s < last3 ? s : last3];
      }
    }
  }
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
  /** No multiband, at most 2 dB of soft clipping and 1 dB of limiting (default 4 and 2): drops and builds keep their size. */
  preserveDynamics?: boolean;
  /** Reach the loudness target whatever the peak reduction costs (the old behavior). */
  loudnessFirst?: boolean;
  /** Most limiting allowed for loudness, dB, in place of the 2 (or 1) above. */
  limitDb?: number;
  /** The artist's own tone, applied after the corrective EQ so that is not measured as a fault and undone. */
  tone?: EqBand[];
  /** Record per-sample gain/harmonic buffers for `applyPlanToStems()` (default true). */
  recordPlan?: boolean;
}

/** Everything master did, recorded so stems can be processed identically and sum to the mastered mix. */
export interface MasterPlan {
  eq: EqBand[];
  monoBelow: number;
  harmonics?: Float32Array;
  bandGains?: BandGains;
  /** Per channel, per sample: loudness gain × clipper × limiter. */
  post: Float32Array[];
}

export interface MasterReport {
  target: MasterTarget;
  changes: string[];
  warnings: string[];
  inputLufs: number;
  outputLufs: number;
  outputTruePeakDb: number;
  gainDb: number;
  clipperDb: number;
  limiterDb: number;
  multiband?: MultibandReport;
  eq: EqBand[];
  exciter?: { mix: number; amount: number; addedDb: number };
  /** Input crest (peak - RMS) and how the transient overs were handled. */
  crestDb: number;
  /** Loudness range and section contrast (short-term P95 - P10) before → after (null when clip has < 4 short-term windows). */
  dynamics: { lraBefore: number; lraAfter: number; contrastBefore: number | null; contrastAfter: number | null };
  /** Limiting allowed for loudness, dB (the soft clipper has its own 4 dB, 2 with --preserve-dynamics). */
  peakBudgetDb: number | null;
}

function contrast(shortTerm: number[]): number | null {
  const v = shortTerm.filter((x) => Number.isFinite(x) && x > -70).sort((a, b) => a - b);
  if (v.length < 4) return null;
  return round(v[Math.floor(v.length * 0.95)] - v[Math.floor(v.length * 0.1)], 1);
}

export function master(channels: Float32Array[], sampleRate: number, o: MasterOptions = {}): MasterReport & { plan: MasterPlan } {
  const target = o.target ?? "balanced";
  const lufsTarget = o.lufs ?? -14;
  const ceiling = o.ceilingDb ?? -1;
  if (!Number.isFinite(lufsTarget) || lufsTarget < -70 || lufsTarget > 0) {
    throw new Error(`master: lufs must be between -70 and 0 (got ${lufsTarget})`);
  }
  if (!Number.isFinite(ceiling) || ceiling < -60 || ceiling > 0) {
    throw new Error(`master: ceilingDb must be between -60 and 0 (got ${ceiling})`);
  }
  const mb = o.monoBelow ?? 120;
  if (!Number.isFinite(mb) || mb < 0 || mb >= sampleRate / 2) {
    throw new Error(`master: monoBelow must be >= 0 and < ${sampleRate / 2} Hz (got ${mb})`);
  }
  const exMix = o.exciterMix ?? (target === "phone" ? 0.7 : target === "balanced" ? 0.4 : 0);
  if (!Number.isFinite(exMix) || exMix < 0 || exMix > 2) {
    throw new Error(`master: exciterMix must be between 0 and 2 (got ${exMix})`);
  }
  const changes: string[] = [];
  const warnings: string[] = [];
  const inputLufs = integratedLoudness(channels, sampleRate);
  if (!Number.isFinite(inputLufs)) throw new Error("input is silent; nothing to master");
  const before = loudnessStats(channels, sampleRate);
  const budget = o.loudnessFirst ? Infinity : o.limitDb ?? (o.preserveDynamics ? 1 : 2);

  // 1. Clean-up high-pass and low end to mono.
  const sub = target === "phone" ? 35 : 25;
  const eq: EqBand[] = [{ type: "hpf", hz: sub, order: 4 }];
  changes.push(`high-pass ${sub} Hz (24 dB/oct): removes inaudible rumble that eats headroom`);
  applyEq(channels, sampleRate, eq);
  if (mb > 0 && channels.length > 1) {
    monoBelow(channels, sampleRate, mb);
    changes.push(`low end mono below ${mb} Hz (side channel high-passed): bass and kick sit centered and survive a mono speaker`);
  }

  // 2. Corrective EQ from the measured spectrum.
  const t = tilt(thirdOctaveLtas(spectralFrames(channels, sampleRate)));
  const corrective: EqBand[] = [];
  const tiltFix = Math.max(-2, Math.min(2, (REFERENCE_TILT - t.slopeDbPerOct) * 1.2));
  if (Math.abs(tiltFix) >= 0.5) {
    corrective.push({ type: "highshelf", hz: 4500, db: round(tiltFix, 1), q: 0.6 });
    changes.push(`tilt: high shelf ${tiltFix > 0 ? "+" : ""}${round(tiltFix, 1)} dB at 4.5 kHz (spectrum slope ${t.slopeDbPerOct} dB/oct vs neutral ${REFERENCE_TILT})`);
  }
  if (t.mudDb > 1.5) {
    // Centered at 240 Hz and narrow, so it stays under the exciter's 280 Hz–1.2 kHz band.
    const cut = -Math.min(3, round((t.mudDb - 1) * 0.8, 1));
    corrective.push({ type: "peak", hz: 240, db: cut, q: 1.6 });
    changes.push(`mud: ${cut} dB at 240 Hz (200–500 Hz was ${t.mudDb} dB over neutral; kept below the exciter's band)`);
  }
  const harshAllow = target === "phone" ? 0 : 1;
  if (t.harshDb > harshAllow) {
    const cut = -Math.min(3, round((t.harshDb - harshAllow) * 0.6, 1));
    corrective.push({ type: "peak", hz: 3200, db: cut, q: 0.9 });
    changes.push(`de-harsh (static): ${cut} dB at 3.2 kHz (2–5 kHz was ${t.harshDb} dB over neutral)`);
  }
  if (target === "phone") {
    corrective.push({ type: "peak", hz: 2700, db: -1.5, q: 1.2 }, { type: "lowshelf", hz: 80, db: -3, q: 0.7 });
    changes.push("phone: -1.5 dB at 2.7 kHz (pre-compensates the speaker's resonance) and -3 dB low shelf at 80 Hz (a phone cannot play it; frees headroom)");
  }
  if (o.tone?.length) {
    corrective.push(...o.tone);
    changes.push(`tone: ${o.tone.map((band) => `${band.type} ${band.hz} Hz ${band.db ?? 0} dB`).join(", ")}`);
  }
  applyEq(channels, sampleRate, corrective);
  eq.push(...corrective);

  // 3. Bass exciter.
  let ex: MasterReport["exciter"];
  let harmonics: Float32Array | undefined;
  if (exMix > 0) {
    const amount = target === "phone" ? 0.7 : 0.4;
    const supportBefore = bassHarmonicSupport(mono(channels), sampleRate);
    const r = exciter(channels, sampleRate, { from: 40, to: 150, amount, mix: exMix });
    ex = { mix: exMix, amount, addedDb: r.addedDb };
    harmonics = r.harmonics;
    // The exciter must never leave the bass with weaker harmonics than it had (the generated
    // ones can partly cancel existing ones): top it up by the shortfall, at most +6 dB.
    const supportAfter = bassHarmonicSupport(mono(channels), sampleRate);
    if (harmonics && supportBefore !== null && supportAfter !== null && supportAfter < supportBefore + 0.5) {
      const extra = Math.pow(10, Math.min(6, supportBefore + 1 - supportAfter) / 20) - 1;
      for (let i = 0; i < harmonics.length; i++) {
        const d = harmonics[i] * extra;
        harmonics[i] += d;
        for (const c of channels) c[i] += d;
      }
      changes.push(`bass exciter topped up ${round(20 * Math.log10(1 + extra), 1)} dB so the bass harmonics end no weaker than the input's (${supportBefore} dB)`);
    }
    if (Number.isFinite(r.addedDb)) changes.push(`bass exciter: 2nd/3rd${amount > 0.5 ? "/4th/5th" : ""} harmonics of 40–150 Hz at ${r.addedDb} dB relative to that band, kept to 280 Hz–1.2 kHz, so phones suggest the missing fundamental`);
    if (o.recordPlan === false) harmonics = undefined;
  }

  // 4. Gentle multiband compression with keyed de-harsh (skipped when preserving dynamics).
  let mbr: (MultibandReport & { bandGains: BandGains }) | undefined;
  if (!o.preserveDynamics) {
    mbr = multiband(channels, sampleRate, { ratio: target === "phone" ? 2 : 1.5, deharshDb: target === "phone" ? 2 : 3, deharshDepth: target === "phone" ? 5 : 3, maxGrDb: target === "phone" ? 4 : 3 });
    changes.push(`multiband (120 Hz / 2 kHz / 5 kHz): peaks more than 6 dB over each band's 2 s level reduced at most low ${mbr.lowDb} dB, mid ${mbr.midDb} dB, high ${mbr.highDb} dB; 2–5 kHz keyed to the mids took off up to ${mbr.presenceDb} dB where it jumped above its usual level`);
  } else changes.push("multiband skipped (--preserve-dynamics)");

  // 5. Loudness within a peak-reduction budget, so drops and builds keep their size. The soft
  // clipper takes transient overs (it acts per sample, so sections keep their level); the
  // limiter, which pulls whole passages down and shrinks the loudness range, gets the small
  // budget. Gain may go down when the input already peaks far over the ceiling.
  // Fixed passes (deterministic).
  const clipMax = o.preserveDynamics ? 2 : 4;
  const limitBudget = budget;
  const recordPlan = o.recordPlan !== false;
  const post = recordPlan ? channels.map((c) => new Float32Array(c.length).fill(1)) : undefined;
  const limEnv = recordPlan ? new Float32Array(channels[0].length).fill(1) : undefined;
  let gainDb = 0;
  let clipperDb = 0;
  let limiterDb = 0;
  let tp = truePeakDb(channels);
  let capped = false;
  for (let pass = 0; pass < 3; pass++) {
    const cur = round(integratedLoudness(channels, sampleRate), 2);
    if (!Number.isFinite(cur)) break;
    let step = round(lufsTarget - cur, 2);
    if (!Number.isFinite(step)) break;
    const peakDb = tp;
    const over = Number.isFinite(peakDb) ? peakDb + step - ceiling : -Infinity;
    const allowance = Math.max(0, clipMax - clipperDb) + Math.max(0, limitBudget - limiterDb);
    if (Number.isFinite(over) && over > allowance) {
      const allowed = round(step - (over - allowance), 2);
      if (allowed < step) capped = true;
      step = allowed;
    }
    if (!Number.isFinite(step) || (Math.abs(step) < 0.05 && pass > 0)) break;
    const g = Math.pow(10, step / 20);
    applyGain(channels, g);
    if (post) applyGain(post, g);
    gainDb += step;
    const peakOver = toDb(samplePeak(channels)) - ceiling;
    if (peakOver > 0.5) {
      const take = Math.min(clipMax, peakOver);
      const clipCeil = ceiling + peakOver - take;
      clipperDb = Math.max(clipperDb, softClip(channels, clipCeil - 3, clipCeil, post));
    }
    const l = truePeakLimit(channels, sampleRate, ceiling, limEnv);
    limiterDb = Math.max(limiterDb, l.limiterDb);
    tp = l.truePeakDb;
  }
  // A final limiter pass catches a target below the input (negative step) that still peaks.
  if (tp > ceiling) {
    const l = truePeakLimit(channels, sampleRate, ceiling, limEnv);
    limiterDb = Math.max(limiterDb, l.limiterDb);
    tp = l.truePeakDb;
  }
  if (post && limEnv) for (const p of post) for (let i = 0; i < p.length; i++) p[i] *= limEnv[i];
  const rawOutputLufs = integratedLoudness(channels, sampleRate);
  const outputLufs = Number.isFinite(rawOutputLufs) ? Math.max(-180, round(rawOutputLufs)) : -180;
  const outputTruePeakDb = Number.isFinite(tp) ? Math.max(-180, tp) : -180;
  changes.push(`loudness: ${round(inputLufs)} → ${outputLufs} LUFS (gain ${round(gainDb, 1)} dB)${clipperDb > 0 ? `; soft clipper took ${clipperDb} dB off transient overs (input crest ${before.crestDb} dB)` : ""}; true-peak limiter ${limiterDb} dB to ${outputTruePeakDb} dBTP (ceiling ${ceiling})`);
  if (capped && lufsTarget - outputLufs > 0.5) warnings.push(`stopped at ${outputLufs} LUFS instead of ${lufsTarget}: getting there would take more than ${clipMax} dB of soft clipping plus ${limitBudget} dB of limiting and flatten the transients and section contrast. Lower the transient layers in Strudel, or pass --loudness-first to push anyway`);
  if (limiterDb > 4) warnings.push(`the limiter reduced ${limiterDb} dB; transient layers (clicks, beaters) are peaking far above the body of the mix. Lower them in Strudel or aim for a quieter --lufs`);
  const afterStats = loudnessStats(channels, sampleRate);
  const dynamics = { lraBefore: before.lra, lraAfter: afterStats.lra, contrastBefore: contrast(before.shortTerm), contrastAfter: contrast(afterStats.shortTerm) };
  const contrastShrank = dynamics.contrastBefore !== null && dynamics.contrastAfter !== null && dynamics.contrastBefore - dynamics.contrastAfter > 2;
  if (dynamics.lraBefore - dynamics.lraAfter > 1.5 || contrastShrank) {
    const cBefore = dynamics.contrastBefore ?? "n/a";
    const cAfter = dynamics.contrastAfter ?? "n/a";
    warnings.push(`dynamics shrank: loudness range ${dynamics.lraBefore} → ${dynamics.lraAfter} LU, section contrast (loud vs quiet parts) ${cBefore} → ${cAfter} dB. If the quiet/loud moments are intentional, use --preserve-dynamics`);
  }
  return {
    target,
    changes,
    warnings,
    inputLufs: round(inputLufs),
    outputLufs,
    outputTruePeakDb,
    gainDb: round(gainDb, 2),
    clipperDb,
    limiterDb,
    ...(mbr ? { multiband: { lowDb: mbr.lowDb, midDb: mbr.midDb, presenceDb: mbr.presenceDb, highDb: mbr.highDb } } : {}),
    eq,
    ...(ex ? { exciter: ex } : {}),
    crestDb: before.crestDb,
    dynamics,
    // null = no budget (--loudness-first); Infinity would serialize to null anyway, untyped.
    peakBudgetDb: Number.isFinite(budget) ? budget : null,
    plan: { eq, monoBelow: mb > 0 && channels.length > 1 ? mb : 0, ...(recordPlan && harmonics ? { harmonics } : {}), ...(mbr ? { bandGains: mbr.bandGains } : {}), post: post ?? [] },
  };
}

/**
 * Apply a recorded master plan to stems so they sum to the mastered mix (when they summed
 * to the input mix): the same EQ and mono-below, the same multiband gain curves, the same
 * per-sample loudness/clipper/limiter gain. The exciter's harmonics are added to the stem
 * with the most 40–150 Hz energy (named in `harmonicsTo`).
 */
export function applyPlanToStems(
  stems: Array<{ name: string; channels: Float32Array[] }>,
  sampleRate: number,
  plan: MasterPlan,
  opts?: { maxBytes?: number },
): { harmonicsTo?: string } {
  const mixChannels = plan.post.length;
  const budget = opts?.maxBytes ?? maxDecodedBytes();
  let totalPostBytes = 0;
  for (const st of stems) {
    // Validate channel compatibility and post-upmix PCM byte budget BEFORE cloning mono channels
    // so a mono-to-multichannel upmix (up to 64x) cannot bypass maxDecodedBytes().
    if (st.channels.length > mixChannels) {
      throw new Error(`stem "${st.name}" has ${st.channels.length} channels but the mix has ${mixChannels}; mastered stems would not sum to the mastered mix`);
    }
    if (st.channels.length < mixChannels && st.channels.length !== 1) {
      throw new Error(`stem "${st.name}" has ${st.channels.length} channels but the mix has ${mixChannels}`);
    }
    const frames = st.channels[0]?.length ?? 0;
    const postBytes = Math.max(
      st.channels.reduce((sum, c) => sum + c.byteLength, 0),
      mixChannels * frames * Float32Array.BYTES_PER_ELEMENT,
    );
    totalPostBytes += postBytes;
    if (!Number.isFinite(totalPostBytes) || totalPostBytes > budget) {
      throw new Error(`mastered stems exceed decoded-PCM budget after upmix (${totalPostBytes} > ${budget} bytes)`);
    }
  }
  let harmonicsTo: string | undefined;
  if (plan.harmonics) {
    let best = -1;
    for (const st of stems) {
      const low = filtered(mono(st.channels), [...butterworth("highpass", 40, sampleRate, 2), ...butterworth("lowpass", 150, sampleRate, 4)]);
      let e = 0;
      for (let i = 0; i < low.length; i++) e += low[i] * low[i];
      if (e > best) [best, harmonicsTo] = [e, st.name];
    }
  }
  for (const st of stems) {
    // Per-channel gains need one stem channel per mix channel. A mono stem feeds every mix
    // channel equally, so it is upmixed; a stem with more channels than the mix cannot map.
    if (st.channels.length < mixChannels) {
      while (st.channels.length < mixChannels) st.channels.push(Float32Array.from(st.channels[0]));
    }
    applyEq(st.channels, sampleRate, plan.eq);
    if (plan.monoBelow) monoBelow(st.channels, sampleRate, plan.monoBelow);
    if (plan.harmonics && st.name === harmonicsTo) for (const c of st.channels) for (let i = 0; i < c.length && i < plan.harmonics.length; i++) c[i] += plan.harmonics[i];
    if (plan.bandGains) applyBandGains(st.channels, sampleRate, plan.bandGains);
    st.channels.forEach((c, ch) => {
      const p = plan.post[ch];
      for (let i = 0; i < c.length && i < p.length; i++) c[i] *= p[i];
    });
  }
  return { harmonicsTo };
}
