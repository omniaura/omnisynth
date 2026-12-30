/**
 * `omnisynth phone`: what a mix sounds like on a small speaker. A device
 * profile is a linear stage (fold-down to mono, a steep high-pass where the
 * driver stops moving air, a presence resonance, a low-mid dip and a top-end
 * roll-off) followed by small-driver compression and a limiter.
 *
 * mixcheck --target phone runs stems and the mix through the linear stage
 * only, so "the bass loses 78% of its energy" is about the speaker, not the
 * compressor.
 */
import { sanitizeCliText } from "../shared/sanitize.ts";
import { applyGain, clampFiniteSample, integratedLoudness, limit, round } from "./dsp.ts";
import { applyFilters, BANDS, biquad, butterworth, type Biquad, loudnessStats, mono, spectralFrames } from "./spectrum.ts";

export interface PhoneProfile {
  id: string;
  description: string;
  /** High-pass corner (Hz) and Butterworth order. */
  hpHz: number;
  hpOrder: number;
  /** Presence resonance: center Hz, gain dB, Q. */
  resonance: { hz: number; db: number; q: number };
  /** Low-mid cabinet dip (boxiness the enclosure absorbs). */
  dip: { hz: number; db: number; q: number };
  lpHz: number;
  /** Side-channel gain kept (0 = mono). */
  width: number;
  compressor: { thresholdDb: number; ratio: number; attackMs: number; releaseMs: number };
  /** Limiter ceiling dBFS. */
  ceilingDb: number;
}

export const PHONE_PROFILES: Record<string, PhoneProfile> = {
  iphone: {
    id: "iphone",
    description: "recent iPhone held in portrait: effectively mono, nothing useful below ~300 Hz, 2.5–3 kHz resonance",
    hpHz: 300,
    hpOrder: 6,
    resonance: { hz: 2700, db: 5, q: 1.2 },
    dip: { hz: 600, db: -2, q: 1 },
    lpHz: 14000,
    width: 0,
    compressor: { thresholdDb: -18, ratio: 3, attackMs: 5, releaseMs: 80 },
    ceilingDb: -1,
  },
  "android-small": {
    id: "android-small",
    description: "small single bottom-firing Android speaker: mono, corner ~350 Hz, harsher 3 kHz peak, dull top",
    hpHz: 350,
    hpOrder: 8,
    resonance: { hz: 3000, db: 7, q: 1.0 },
    dip: { hz: 700, db: -3, q: 1 },
    lpHz: 9000,
    width: 0,
    compressor: { thresholdDb: -20, ratio: 4, attackMs: 3, releaseMs: 60 },
    ceilingDb: -1,
  },
  laptop: {
    id: "laptop",
    description: "laptop speakers: narrow stereo, corner ~180 Hz, mild 4 kHz lift",
    hpHz: 180,
    hpOrder: 4,
    resonance: { hz: 4000, db: 3, q: 1.0 },
    dip: { hz: 500, db: -1.5, q: 1 },
    lpHz: 16000,
    width: 0.3,
    compressor: { thresholdDb: -16, ratio: 2, attackMs: 8, releaseMs: 120 },
    ceilingDb: -1,
  },
};

export function phoneProfile(id = "iphone"): PhoneProfile {
  if (!Object.hasOwn(PHONE_PROFILES, id)) throw new Error(`unknown phone profile "${id}" (${Object.keys(PHONE_PROFILES).join(", ")})`);
  return PHONE_PROFILES[id];
}

export function phoneFilters(p: PhoneProfile, sampleRate: number): Biquad[] {
  return [
    ...butterworth("highpass", p.hpHz, sampleRate, p.hpOrder),
    biquad("peak", p.resonance.hz, sampleRate, p.resonance.q, p.resonance.db),
    biquad("peak", p.dip.hz, sampleRate, p.dip.q, p.dip.db),
    ...butterworth("lowpass", p.lpHz, sampleRate, 2),
  ];
}

/** Linear part only: fold-down plus speaker EQ. Returns 1 channel when the profile is mono. */
export function phoneLinear(channels: Float32Array[], sampleRate: number, p: PhoneProfile): Float32Array[] {
  const filters = phoneFilters(p, sampleRate);
  if (p.width <= 0 || channels.length < 2) return [applyFilters(mono(channels), filters)];
  const [L, R] = channels.length > 2 ? [mono(channels), mono(channels)] : channels;
  const l = new Float32Array(L.length);
  const r = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) {
    const lv = clampFiniteSample(L[i]);
    const rv = clampFiniteSample(R[i]);
    const m = (lv + rv) / 2;
    const s = ((lv - rv) / 2) * p.width;
    l[i] = m + s;
    r[i] = m - s;
  }
  return [applyFilters(l, filters), applyFilters(r, filters)];
}

/** Feed-forward RMS compressor (stereo-linked), in place. Returns max gain reduction dB. */
export function compress(channels: Float32Array[], sampleRate: number, c: { thresholdDb: number; ratio: number; attackMs: number; releaseMs: number; kneeDb?: number; makeupDb?: number; maxGrDb?: number }): number {
  const att = Math.exp(-1 / ((c.attackMs / 1000) * sampleRate));
  const rel = Math.exp(-1 / ((c.releaseMs / 1000) * sampleRate));
  const rmsCoef = Math.exp(-1 / (0.005 * sampleRate));
  const knee = c.kneeDb ?? 6;
  const makeup = Math.pow(10, (c.makeupDb ?? 0) / 20);
  let ms = 0;
  let gr = 0;
  let maxGr = 0;
  const MAX_COMPRESS_SAMPLE = 1e12;
  const n = channels[0]?.length ?? 0;
  for (let i = 0; i < n; i++) {
    let p = 0;
    for (const ch of channels) {
      const raw = ch[i];
      const s = Number.isFinite(raw)
        ? raw > MAX_COMPRESS_SAMPLE
          ? MAX_COMPRESS_SAMPLE
          : raw < -MAX_COMPRESS_SAMPLE
            ? -MAX_COMPRESS_SAMPLE
            : raw
        : 0;
      if (s !== raw) ch[i] = s;
      p = Math.max(p, s * s);
    }
    ms = rmsCoef * ms + (1 - rmsCoef) * p;
    const level = 10 * Math.log10(ms + 1e-20);
    const over = level - c.thresholdDb;
    let target = 0;
    if (over > knee / 2) target = over * (1 - 1 / c.ratio);
    else if (over > -knee / 2) target = ((over + knee / 2) ** 2 / (2 * knee)) * (1 - 1 / c.ratio);
    if (c.maxGrDb !== undefined) target = Math.min(target, c.maxGrDb);
    gr = target > gr ? att * gr + (1 - att) * target : rel * gr + (1 - rel) * target;
    if (Number.isFinite(gr) && gr > maxGr) maxGr = gr;
    const g = Math.pow(10, -gr / 20) * makeup;
    for (const ch of channels) {
      const y = ch[i] * g;
      ch[i] = Number.isFinite(y)
        ? y > MAX_COMPRESS_SAMPLE
          ? MAX_COMPRESS_SAMPLE
          : y < -MAX_COMPRESS_SAMPLE
            ? -MAX_COMPRESS_SAMPLE
            : y
        : 0;
    }
  }
  return maxGr;
}

export interface PhoneSim {
  profile: PhoneProfile;
  channels: Float32Array[];
  compressorDb: number;
  limiterDb: number;
}

/**
 * Full simulation: linear stage, level matched so the result plays back at
 * the input's integrated loudness before the driver's compressor, then the
 * compressor and a limiter.
 */
export function simulatePhone(channels: Float32Array[], sampleRate: number, profileId = "iphone", linear?: Float32Array[]): PhoneSim {
  const p = phoneProfile(profileId);
  // `linear` (phoneLinear's output for this profile) is reused and processed in place.
  const out = linear ?? phoneLinear(channels, sampleRate, p);
  const before = integratedLoudness(channels.length === 1 ? [channels[0], channels[0]] : channels, sampleRate);
  const after = integratedLoudness(out.length === 1 ? [out[0], out[0]] : out, sampleRate);
  if (Number.isFinite(before) && Number.isFinite(after)) {
    const g = Math.pow(10, (before - after) / 20);
    applyGain(out, g);
  }
  const compressorDb = compress(out, sampleRate, p.compressor);
  const limiterDb = limit(out, sampleRate, p.ceilingDb);
  return { profile: p, channels: out, compressorDb: round(compressorDb, 1), limiterDb: round(limiterDb, 1) };
}

export interface BandSurvival {
  band: string;
  label: string;
  /** Share of the band's energy that reaches the listener through the speaker's linear response. */
  kept: number;
  inputShare: number;
}

/** Per-band energy kept by the speaker's linear response, and the input's band shares. */
export function bandSurvival(channels: Float32Array[], sampleRate: number, p: PhoneProfile, linear?: Float32Array[]): { bands: BandSurvival[]; totalKept: number } {
  const lin = linear ?? phoneLinear(channels, sampleRate, p);
  const input = spectralFrames(channels.length === 1 ? channels : [mono(channels)], sampleRate);
  const output = spectralFrames(lin.length === 1 ? lin : [mono(lin)], sampleRate);
  const sum = (s: typeof input, k: number) => s.band.reduce((a, f) => a + f[k], 0);
  const total = BANDS.reduce((a, _, k) => a + sum(input, k), 0);
  const totalOut = BANDS.reduce((a, _, k) => a + sum(output, k), 0);
  const bands = BANDS.map((b, k) => {
    const i = sum(input, k);
    const o = sum(output, k);
    const kept = Number.isFinite(i) && i > 0 && Number.isFinite(o) ? round(o / i, 3) : 0;
    const inputShare = Number.isFinite(total) && total > 0 && Number.isFinite(i) ? round(i / total, 3) : 0;
    return { band: b.id, label: b.label, kept, inputShare };
  });
  const totalKept = Number.isFinite(total) && total > 0 && Number.isFinite(totalOut) ? round(totalOut / total, 3) : 0;
  return { bands, totalKept };
}

export interface PhoneReport {
  ok: true;
  input: string;
  out: string;
  profile: string;
  description: string;
  inputLufs: number;
  outputLufs: number;
  outputTruePeakDb: number;
  compressorDb: number;
  limiterDb: number;
  bands: BandSurvival[];
  /** Share of total energy the speaker reproduces (before level matching). */
  energyKept: number;
  notes: string[];
}

export function phoneNotes(bands: BandSurvival[]): string[] {
  const notes: string[] = [];
  const get = (id: string) => bands.find((b) => b.band === id)!;
  const low = get("low");
  const sub = get("sub");
  const lowShare = low.inputShare + sub.inputShare;
  if (lowShare > 0.35) notes.push(`${Math.round(lowShare * 100)}% of this mix's energy is below 250 Hz; the speaker keeps ${Math.round(((low.kept * low.inputShare + sub.kept * sub.inputShare) / Math.max(1e-9, lowShare)) * 100)}% of it, so the bass line must be carried by its harmonics above 300 Hz`);
  if (get("presence").kept > 1.4) notes.push(`the speaker lifts 2–5 kHz (${Math.round((get("presence").kept - 1) * 100)}% more energy): anything already bright there gets harsh first`);
  return notes;
}

export function formatPhone(r: PhoneReport): string {
  return [
    `wrote ${sanitizeCliText(r.out, 512)} (${r.profile}: ${r.description})`,
    `  loudness ${r.inputLufs} → ${r.outputLufs} LUFS, true peak ${r.outputTruePeakDb} dBTP; driver compression up to ${r.compressorDb} dB, limiter ${r.limiterDb} dB`,
    `  energy the speaker reproduces: ${Math.round(r.energyKept * 100)}% of the input (before level matching)`,
    "  per band (share of the input → share of that band the speaker keeps):",
    ...r.bands.map((b) => `    ${b.label.padEnd(20)} ${String(Math.round(b.inputShare * 100)).padStart(3)}% of input → keeps ${String(Math.round(b.kept * 100)).padStart(3)}%`),
    ...r.notes.map((n) => `  note: ${n}`),
  ].join("\n");
}

export function phoneCommand(file: string, channels: Float32Array[], sampleRate: number, out: string, profileId: string): { report: PhoneReport; channels: Float32Array[] } {
  const p = phoneProfile(profileId);
  // Validate input duration/loudness first (before allocating the linear copy or running STFTs).
  // Measure a mono input on the same duplicated-channel basis as the mono output.
  const inStats = loudnessStats(channels.length === 1 ? [channels[0], channels[0]] : channels, sampleRate);
  // One linear pass: measure band survival on it first, then the simulation processes it in place.
  const linear = phoneLinear(channels, sampleRate, p);
  const survival = bandSurvival(channels, sampleRate, p, linear);
  const sim = simulatePhone(channels, sampleRate, profileId, linear);
  const outCh = sim.channels.length === 1 ? [sim.channels[0], sim.channels[0]] : sim.channels;
  const outStats = loudnessStats(outCh, sampleRate);
  return {
    channels: outCh,
    report: {
      ok: true,
      input: file,
      out,
      profile: p.id,
      description: p.description,
      // Silence or a clip too short to gate measures -Infinity; report the -180 floor instead.
      inputLufs: Math.max(-180, inStats.integratedLufs),
      outputLufs: Math.max(-180, outStats.integratedLufs),
      outputTruePeakDb: Math.max(-180, outStats.truePeakDb),
      compressorDb: sim.compressorDb,
      limiterDb: sim.limiterDb,
      bands: survival.bands,
      energyKept: survival.totalKept,
      notes: phoneNotes(survival.bands),
    },
  };
}

