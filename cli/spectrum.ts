/**
 * Shared DSP for the agentic-mixing commands (mixcheck, phone, master,
 * describe): RBJ biquads and Butterworth / Linkwitz-Riley cascades, an STFT
 * that reports per-band and per-third-octave power for L, R and their cross
 * term, onset detection at 1 ms resolution, 4x-oversampled true peak, and
 * EBU R128 short-term loudness and loudness range. Everything is
 * deterministic: same input, same numbers.
 */
import { clampFiniteSample, integratedLoudness, round, toDb } from "./dsp.ts";

// ---------------------------------------------------------------- bands

export interface Band {
  id: string;
  label: string;
  lo: number;
  hi: number;
}

/** The six mix bands every report uses. */
export const BANDS: Band[] = [
  { id: "sub", label: "sub <60 Hz", lo: 20, hi: 60 },
  { id: "low", label: "low 60–250 Hz", lo: 60, hi: 250 },
  { id: "lowmid", label: "low-mid 250–500 Hz", lo: 250, hi: 500 },
  { id: "mid", label: "mid 500 Hz–2 kHz", lo: 500, hi: 2000 },
  { id: "presence", label: "presence 2–5 kHz", lo: 2000, hi: 5000 },
  { id: "air", label: "air 5 kHz+", lo: 5000, hi: 20000 },
];

/** ISO third-octave centers 25 Hz–16 kHz. */
export const THIRD_OCTAVES: number[] = Array.from({ length: 29 }, (_, i) => 1000 * Math.pow(2, (i - 16) / 3));

export function thirdOctaveEdges(center: number): [number, number] {
  return [center / Math.pow(2, 1 / 6), center * Math.pow(2, 1 / 6)];
}

export function formatHz(hz: number): string {
  if (hz >= 1000) {
    const k = hz / 1000;
    return `${k >= 10 ? Math.round(k) : Math.round(k * 10) / 10} kHz`;
  }
  return `${hz >= 100 ? Math.round(hz / 10) * 10 : Math.round(hz)} Hz`;
}

export function formatTime(sec: number): string {
  // Round first, then carry: 59.96 s is "1:00.0", not "0:60.0".
  const tenths = Math.round(sec * 10);
  const m = Math.floor(tenths / 600);
  const s = (tenths - m * 600) / 10;
  return `${m}:${s < 10 ? "0" : ""}${s.toFixed(1)}`;
}

// ---------------------------------------------------------------- filters

export interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export type FilterKind = "lowpass" | "highpass" | "bandpass" | "notch" | "peak" | "lowshelf" | "highshelf";

/** RBJ cookbook biquad. `gainDb` applies to peak and shelves; `q` is Q (shelves use slope 1 when q is omitted). */
export function biquad(kind: FilterKind, freq: number, sampleRate: number, q = Math.SQRT1_2, gainDb = 0): Biquad {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error(`biquad: invalid sample rate ${sampleRate}`);
  const f = Math.max(1e-3, Math.min(Number.isFinite(freq) ? freq : 1, sampleRate * 0.49));
  const safeQ = Number.isFinite(q) && q > 0 ? Math.max(1e-3, q) : Math.SQRT1_2;
  const safeGain = Number.isFinite(gainDb) ? Math.max(-96, Math.min(96, gainDb)) : 0;
  const w0 = (2 * Math.PI * f) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const A = Math.pow(10, safeGain / 40);
  const alpha = sin / (2 * safeQ);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  switch (kind) {
    case "lowpass":
      b0 = (1 - cos) / 2;
      b1 = 1 - cos;
      b2 = (1 - cos) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
    case "highpass":
      b0 = (1 + cos) / 2;
      b1 = -(1 + cos);
      b2 = (1 + cos) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
    case "bandpass":
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
    case "notch":
      b0 = 1;
      b1 = -2 * cos;
      b2 = 1;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
    case "peak":
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
      break;
    case "lowshelf":
    case "highshelf": {
      const s = 2 * Math.sqrt(A) * alpha;
      const sign = kind === "lowshelf" ? 1 : -1;
      b0 = A * (A + 1 - sign * (A - 1) * cos + s);
      b1 = sign * 2 * A * (A - 1 - sign * (A + 1) * cos);
      b2 = A * (A + 1 - sign * (A - 1) * cos - s);
      a0 = A + 1 + sign * (A - 1) * cos + s;
      a1 = -sign * 2 * (A - 1 + sign * (A + 1) * cos);
      a2 = A + 1 + sign * (A - 1) * cos - s;
      break;
    }
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/** Q values of the second-order sections of an order-N Butterworth (N even, 2..32). */
export function butterworthQs(order: number): number[] {
  if (!Number.isFinite(order) || order < 2 || order > 32) {
    throw new Error(`Butterworth order must be between 2 and 32 (got ${order})`);
  }
  const qs: number[] = [];
  for (let k = 0; k < order / 2; k++) qs.push(1 / (2 * Math.sin(((2 * k + 1) * Math.PI) / (2 * order))));
  return qs;
}

/** Butterworth low/high-pass of an even order as a biquad cascade. */
export function butterworth(kind: "lowpass" | "highpass", freq: number, sampleRate: number, order = 4): Biquad[] {
  return butterworthQs(order).map((q) => biquad(kind, freq, sampleRate, q));
}

/** Linkwitz-Riley 4th order (two 2nd-order Butterworths): LP + HP sum to an allpass. */
export function linkwitzRiley(kind: "lowpass" | "highpass", freq: number, sampleRate: number): Biquad[] {
  const s = biquad(kind, freq, sampleRate, Math.SQRT1_2);
  return [s, { ...s }];
}

const MAX_BIQUAD_FINITE_SAMPLE = 1e12;

/** Per-section transposed direct form II state for streaming biquad cascades. */
export interface FilterState {
  z1: Float64Array;
  z2: Float64Array;
}

export function createFilterState(filters: Biquad[]): FilterState {
  return { z1: new Float64Array(filters.length), z2: new Float64Array(filters.length) };
}

/** Filter the first `length` samples of `x` in place, carrying state across consecutive chunks. */
export function applyFiltersChunk(x: Float32Array, filters: Biquad[], state: FilterState, length = x.length): Float32Array {
  const n = Math.min(length, x.length);
  for (let s = 0; s < filters.length; s++) {
    const f = filters[s];
    let z1 = state.z1[s];
    let z2 = state.z2[s];
    for (let i = 0; i < n; i++) {
      const raw = x[i];
      const v = Number.isFinite(raw)
        ? raw > MAX_BIQUAD_FINITE_SAMPLE
          ? MAX_BIQUAD_FINITE_SAMPLE
          : raw < -MAX_BIQUAD_FINITE_SAMPLE
            ? -MAX_BIQUAD_FINITE_SAMPLE
            : raw
        : 0;
      const y = f.b0 * v + z1;
      z1 = f.b1 * v - f.a1 * y + z2;
      z2 = f.b2 * v - f.a2 * y;
      x[i] = Number.isFinite(y)
        ? y > MAX_BIQUAD_FINITE_SAMPLE
          ? MAX_BIQUAD_FINITE_SAMPLE
          : y < -MAX_BIQUAD_FINITE_SAMPLE
            ? -MAX_BIQUAD_FINITE_SAMPLE
            : y
        : 0;
    }
    state.z1[s] = z1;
    state.z2[s] = z2;
  }
  return x;
}

/** Filter in place through a cascade (transposed direct form II, float64 state). */
export function applyFilters(x: Float32Array, filters: Biquad[]): Float32Array {
  return applyFiltersChunk(x, filters, createFilterState(filters), x.length);
}

/** A filtered copy. */
export function filtered(x: Float32Array, filters: Biquad[]): Float32Array {
  return applyFilters(Float32Array.from(x), filters);
}

/** Magnitude response of a cascade at `freq`, dB. */
export function responseDb(filters: Biquad[], freq: number, sampleRate: number): number {
  const w = (2 * Math.PI * freq) / sampleRate;
  let db = 0;
  for (const f of filters) {
    const re = (c0: number, c1: number, c2: number) => c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w);
    const im = (c1: number, c2: number) => -(c1 * Math.sin(w) + c2 * Math.sin(2 * w));
    const num = Math.hypot(re(f.b0, f.b1, f.b2), im(f.b1, f.b2));
    const den = Math.hypot(re(1, f.a1, f.a2), im(f.a1, f.a2));
    db += 20 * Math.log10(num / den);
  }
  return db;
}

export function mono(channels: Float32Array[]): Float32Array {
  const n = channels[0]?.length ?? 0;
  const out = new Float32Array(n);
  if (channels.length === 0 || n === 0) return out;
  if (channels.length === 1) {
    const c = channels[0];
    for (let i = 0; i < n; i++) out[i] = clampFiniteSample(c[i]);
    return out;
  }
  const inv = 1 / channels.length;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let ch = 0; ch < channels.length; ch++) sum += clampFiniteSample(channels[ch][i]);
    out[i] = sum * inv;
  }
  return out;
}

/** Pad a 1-channel input to stereo (same array twice) so L/R math always works. */
export function stereo(channels: Float32Array[]): [Float32Array, Float32Array] {
  if (!channels.length) {
    const empty = new Float32Array(0);
    return [empty, empty];
  }
  return [channels[0], channels[1] ?? channels[0]];
}

// ---------------------------------------------------------------- FFT / STFT

export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const ang = (-2 * Math.PI) / size;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += size) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < half; j++) {
        const k = i + j;
        const l = k + half;
        const tr = re[l] * cr - im[l] * ci;
        const ti = re[l] * ci + im[l] * cr;
        re[l] = re[k] - tr;
        im[l] = im[k] - ti;
        re[k] += tr;
        im[k] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

export interface SpectralFrames {
  sampleRate: number;
  size: number;
  hop: number;
  /** Seconds per frame step. */
  hopSec: number;
  frames: number;
  /** Per frame × band power (mono = (L+R)/2), BANDS order. */
  band: Float64Array[];
  /** Per frame × third-octave power of the mono sum, THIRD_OCTAVES order. */
  third: Float64Array[];
  /** Per frame × band: |L|², |R|², Re(L·R̄). Only with `stereo: true`. */
  ll?: Float64Array[];
  rr?: Float64Array[];
  lr?: Float64Array[];
  /** Long-term average power per FFT bin (mono), for tilt and spectrograms. */
  ltas: Float64Array;
  /** Optional per-frame log-magnitude columns for a spectrogram image. */
  columns?: Float32Array[];
  /** Optional streaming energy-weighted spectral flatness over 100 Hz–8 kHz (computed without storing columns). */
  flatness?: number;
  /** Optional per-frame streaming band flatness/tonality stats for `describePcm` (computed without storing columns). */
  describeStats?: {
    hiFlatNum: Float64Array;
    hiFlatDen: Float64Array;
    tonalMid: Float64Array;
    tonalHigh: Float64Array;
  };
  binHz: number;
}

/** Maximum STFT frames processed by `spectralFrames()` (~3.5 hours at 48 kHz / 2048 hop). */
export const MAX_SPECTRAL_FRAMES = 300_000;
/** Maximum 100 ms steps processed by `loudnessStats()` (4 hours = 144,000 steps). */
export const MAX_LOUDNESS_STEPS = 144_000;

/**
 * Hann-windowed STFT summarized per band. 4096-point frames at 48 kHz (11.7 Hz
 * bins, enough for the sub band) with 50% overlap: ~23 frames per second.
 */
export function spectralFrames(
  channels: Float32Array[],
  sampleRate: number,
  opts: {
    stereo?: boolean;
    size?: number;
    columns?: boolean;
    flatness?: boolean;
    describeBands?: boolean;
    skipBands?: boolean;
    onFrame?: (frameIndex: number, power: Float32Array, binHz: number, totalFrames: number) => void;
  } = {},
): SpectralFrames {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error(`spectralFrames: invalid sample rate ${sampleRate}`);
  const size = opts.size ?? (sampleRate > 60000 ? 8192 : 4096);
  if (!Number.isInteger(size) || size < 64 || size > 65536 || (size & (size - 1)) !== 0) {
    throw new Error(`spectralFrames: FFT size must be a power of two between 64 and 65536 (got ${size})`);
  }
  const hop = size / 2;
  const [L, R] = stereo(channels);
  const n = L.length;
  const count = n >= size ? Math.floor((n - size) / hop) + 1 : n > 0 ? 1 : 0;
  if (count > MAX_SPECTRAL_FRAMES) {
    throw new Error(`spectralFrames: frame count ${count} exceeds maximum of ${MAX_SPECTRAL_FRAMES}`);
  }
  const binHz = sampleRate / size;
  const win = new Float64Array(size);
  for (let i = 0; i < size; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
  // Normalize so a full-scale sine reads ~0 dB band power (power of the analytic amplitude).
  let wsum = 0;
  for (let i = 0; i < size; i++) wsum += win[i];
  const norm = 2 / wsum;
  const bandOf = new Int8Array(size / 2).fill(-1);
  const thirdOf = new Int8Array(size / 2).fill(-1);
  for (let k = 1; k < size / 2; k++) {
    const hz = k * binHz;
    bandOf[k] = BANDS.findIndex((b) => hz >= b.lo && hz < b.hi);
    thirdOf[k] = THIRD_OCTAVES.findIndex((c) => {
      const [lo, hi] = thirdOctaveEdges(c);
      return hz >= lo && hz < hi;
    });
  }
  const lre = new Float64Array(size);
  const lim = new Float64Array(size);
  const rre = new Float64Array(size);
  const rim = new Float64Array(size);
  const band: Float64Array[] = [];
  const third: Float64Array[] = [];
  const ll: Float64Array[] = [];
  const rr: Float64Array[] = [];
  const lr: Float64Array[] = [];
  const columns: Float32Array[] = [];
  const ltas = new Float64Array(size / 2);
  const wantStereo = opts.stereo && channels.length > 1;
  const wantBands = !opts.skipBands;
  const frameScratch = opts.onFrame && !opts.columns ? new Float32Array(size / 2) : undefined;
  const flatLo = Math.max(1, Math.round(100 / binHz));
  const flatHi = Math.min(size / 2, Math.round(8000 / binHz));
  const wantFlatness = Boolean(opts.flatness) && flatHi > flatLo;
  let flatNum = 0;
  let flatDen = 0;
  const wantDescribe = Boolean(opts.describeBands);
  const half = size / 2;
  const dHiLo = Math.max(1, Math.min(half, Math.round(2000 / binHz)));
  const dHiHi = Math.max(dHiLo, Math.min(half, Math.round(10000 / binHz)));
  const dMidLo = Math.max(1, Math.min(half, Math.round(250 / binHz)));
  const dMidHi = Math.max(dMidLo, Math.min(half, Math.round(2000 / binHz)));
  const dTopLo = Math.max(1, Math.min(half, Math.round(1000 / binHz)));
  const dTopHi = Math.max(dTopLo, Math.min(half, Math.round(5000 / binHz)));
  const describeStats = wantDescribe
    ? {
        hiFlatNum: new Float64Array(count),
        hiFlatDen: new Float64Array(count),
        tonalMid: new Float64Array(count),
        tonalHigh: new Float64Array(count),
      }
    : undefined;
  for (let f = 0; f < count; f++) {
    const off = f * hop;
    for (let i = 0; i < size; i++) {
      const a = off + i < n ? clampFiniteSample(L[off + i]) : 0;
      const b = off + i < n ? clampFiniteSample(R[off + i]) : 0;
      if (wantStereo) {
        lre[i] = a * win[i];
        rre[i] = b * win[i];
        rim[i] = 0;
      } else lre[i] = ((a + b) / 2) * win[i];
      lim[i] = 0;
    }
    fft(lre, lim);
    if (wantStereo) fft(rre, rim);
    const bp = wantBands ? new Float64Array(BANDS.length) : undefined;
    const tp = wantBands ? new Float64Array(THIRD_OCTAVES.length) : undefined;
    const fl = wantStereo ? new Float64Array(BANDS.length) : undefined;
    const fr = wantStereo ? new Float64Array(BANDS.length) : undefined;
    const fx = wantStereo ? new Float64Array(BANDS.length) : undefined;
    const col = opts.columns ? new Float32Array(size / 2) : frameScratch;
    let frameFlatE = 0;
    let frameFlatLg = 0;
    let dHiE = 0, dHiLg = 0;
    let dMidE = 0, dMidLg = 0;
    let dTopE = 0, dTopLg = 0;
    for (let k = 1; k < size / 2; k++) {
      let p: number;
      if (wantStereo) {
        const ar = lre[k] * norm;
        const ai = lim[k] * norm;
        const br = rre[k] * norm;
        const bi = rim[k] * norm;
        const mr = (ar + br) / 2;
        const mi = (ai + bi) / 2;
        p = mr * mr + mi * mi;
        const bi2 = bandOf[k];
        if (bi2 >= 0) {
          fl![bi2] += ar * ar + ai * ai;
          fr![bi2] += br * br + bi * bi;
          fx![bi2] += ar * br + ai * bi;
        }
      } else {
        const ar = lre[k] * norm;
        const ai = lim[k] * norm;
        p = ar * ar + ai * ai;
      }
      ltas[k] += p;
      if (bp && bandOf[k] >= 0) bp[bandOf[k]] += p;
      if (tp && thirdOf[k] >= 0) tp[thirdOf[k]] += p;
      if (col) col[k] = Number.isFinite(p) ? Math.min(p, 3.4e38) : 3.4e38;
      if (wantFlatness && k >= flatLo && k < flatHi) {
        const pf = p + 1e-14;
        frameFlatE += pf;
        frameFlatLg += Math.log(pf);
      }
      if (wantDescribe) {
        const pf = p + 1e-14;
        if (k >= dHiLo && k < dHiHi) {
          dHiE += pf;
          dHiLg += Math.log(pf);
        }
        if (k >= dMidLo && k < dMidHi) {
          dMidE += pf;
          dMidLg += Math.log(pf);
        }
        if (k >= dTopLo && k < dTopHi) {
          dTopE += pf;
          dTopLg += Math.log(pf);
        }
      }
    }
    if (wantFlatness) {
      const span = flatHi - flatLo;
      flatNum += (Math.exp(frameFlatLg / span) / (frameFlatE / span)) * frameFlatE;
      flatDen += frameFlatE;
    }
    if (describeStats) {
      if (dHiHi > dHiLo) {
        const span = dHiHi - dHiLo;
        const hiFlat = Math.exp(dHiLg / span) / (dHiE / span);
        describeStats.hiFlatNum[f] = hiFlat * dHiE;
        describeStats.hiFlatDen[f] = dHiE;
      }
      if (dMidHi > dMidLo) {
        const span = dMidHi - dMidLo;
        const midFlat = Math.exp(dMidLg / span) / (dMidE / span);
        describeStats.tonalMid[f] = (1 - Math.min(1, midFlat * 10)) * dMidE;
      }
      if (dTopHi > dTopLo) {
        const span = dTopHi - dTopLo;
        const topFlat = Math.exp(dTopLg / span) / (dTopE / span);
        describeStats.tonalHigh[f] = (1 - Math.min(1, topFlat * 10)) * dTopE;
      }
    }
    if (bp) band.push(bp);
    if (tp) third.push(tp);
    if (wantStereo) {
      ll.push(fl!);
      rr.push(fr!);
      lr.push(fx!);
    }
    if (opts.onFrame && col) opts.onFrame(f, col, binHz, count);
    if (opts.columns && col) columns.push(col);
  }
  if (count) for (let k = 0; k < ltas.length; k++) ltas[k] /= count;
  return {
    sampleRate,
    size,
    hop,
    hopSec: hop / sampleRate,
    frames: count,
    band,
    third,
    ...(wantStereo ? { ll, rr, lr } : {}),
    ltas,
    ...(opts.columns ? { columns } : {}),
    ...(opts.flatness ? { flatness: flatDen > 0 ? flatNum / flatDen : 0 } : {}),
    ...(describeStats ? { describeStats } : {}),
    binHz,
  };
}

export function powDb(p: number): number {
  return p > 1e-20 ? 10 * Math.log10(p) : -200;
}

/** Long-term average spectrum in third octaves, dB. */
export function thirdOctaveLtas(s: SpectralFrames): number[] {
  return THIRD_OCTAVES.map((c) => {
    const [lo, hi] = thirdOctaveEdges(c);
    let p = 0;
    for (let k = Math.max(1, Math.ceil(lo / s.binHz)); k < s.ltas.length && k * s.binHz < hi; k++) p += s.ltas[k];
    return powDb(p);
  });
}

export interface Tilt {
  /** Free least-squares slope of the third-octave LTAS, 100 Hz–10 kHz, dB per octave. */
  slopeDbPerOct: number;
  /** Mean residual vs the reference tilt (dB) in 200–500 Hz (mud) and 2–5 kHz (harshness), and below 100 Hz. */
  mudDb: number;
  harshDb: number;
  lowDb: number;
  airDb: number;
}

/**
 * Average mixes fall about 4.5 dB per octave in third-octave bands above ~100 Hz
 * (pink noise is flat per third octave; mixes are darker). A fixed-slope line is
 * fitted through 100 Hz–10 kHz, and the residual over a region says whether the
 * mix has more energy there than a neutral tilt would.
 */
export const REFERENCE_TILT = -4.5;

export function tilt(levels: number[]): Tilt {
  const x = THIRD_OCTAVES.map((c) => Math.log2(c / 1000));
  const fit = THIRD_OCTAVES.map((c, i) => ({ c, i })).filter(({ c, i }) => c >= 100 && c <= 10000 && levels[i] > -150);
  if (fit.length < 4) return { slopeDbPerOct: 0, mudDb: 0, harshDb: 0, lowDb: 0, airDb: 0 };
  const mx = fit.reduce((s, p) => s + x[p.i], 0) / fit.length;
  const my = fit.reduce((s, p) => s + levels[p.i], 0) / fit.length;
  let num = 0;
  let den = 0;
  for (const p of fit) {
    num += (x[p.i] - mx) * (levels[p.i] - my);
    den += (x[p.i] - mx) ** 2;
  }
  const slope = den ? num / den : 0;
  const offset = my - REFERENCE_TILT * mx;
  const resid = (lo: number, hi: number) => {
    const sel = THIRD_OCTAVES.map((c, i) => ({ c, i })).filter(({ c, i }) => c >= lo && c <= hi && levels[i] > -150);
    if (!sel.length) return 0;
    return sel.reduce((s, p) => s + (levels[p.i] - (offset + REFERENCE_TILT * x[p.i])), 0) / sel.length;
  };
  // The fit is anchored on the whole 100 Hz–10 kHz range, so a hump in one region
  // also lifts the line; measure each region against the line fitted without it.
  const excl = (lo: number, hi: number) => {
    const rest = fit.filter((p) => THIRD_OCTAVES[p.i] < lo || THIRD_OCTAVES[p.i] > hi);
    const o = rest.reduce((s, p) => s + levels[p.i] - REFERENCE_TILT * x[p.i], 0) / Math.max(1, rest.length);
    // The anchor uses 100 Hz–10 kHz; the measured region uses every valid band (air reaches 16 kHz).
    const sel = THIRD_OCTAVES.map((c, i) => ({ c, i })).filter(({ c, i }) => c >= lo && c <= hi && levels[i] > -150);
    return sel.length ? sel.reduce((s, p) => s + (levels[p.i] - (o + REFERENCE_TILT * x[p.i])), 0) / sel.length : 0;
  };
  return { slopeDbPerOct: round(slope, 2), mudDb: round(excl(200, 500), 1), harshDb: round(excl(2000, 5000), 1), lowDb: round(resid(25, 100), 1), airDb: round(excl(6300, 16000), 1) };
}

// ---------------------------------------------------------------- envelopes and onsets

/** Maximum envelope steps allocated by `rmsEnvelope()` (2 hours at 1 ms resolution = ~28.8 MiB). */
export const MAX_RMS_ENVELOPE_STEPS = 7_200_000;
/** Maximum onset records returned by `detectOnsets()` to prevent V8 heap OOM on crafted low-rate WAVs. */
export const MAX_DETECT_ONSETS = 250_000;

/** Compute `rmsEnvelope(filtered(x, filters), sampleRate, stepMs, winMs)` in O(chunk) memory. */
export function filteredRmsEnvelope(
  x: Float32Array,
  filters: Biquad[],
  sampleRate: number,
  stepMs = 1,
  winMs = 2,
): Float32Array {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || !Number.isFinite(stepMs) || stepMs <= 0 || x.length === 0) {
    return new Float32Array(0);
  }
  const step = Math.max(1, Math.round((stepMs / 1000) * sampleRate));
  const win = Math.min(x.length, Math.max(1, Math.round((winMs / 1000) * sampleRate)));
  const count = Math.floor(x.length / step);
  if (count > MAX_RMS_ENVELOPE_STEPS) {
    throw new Error(`audio duration exceeds maximum envelope analysis budget (${MAX_RMS_ENVELOPE_STEPS} steps)`);
  }
  const out = new Float32Array(count);
  if (count === 0) return out;
  const chunk = Math.max(win, step * 64, 4096);
  const buf = new Float32Array(chunk + Math.max(0, win - 1));
  const state = createFilterState(filters);
  let bufStart = 0;
  let filteredEnd = 0;
  for (let k = 0; k < count; k++) {
    const a = k * step;
    const b = Math.min(x.length, a + win);
    while (filteredEnd < b) {
      const keepStart = Math.min(a, filteredEnd);
      const keepLen = filteredEnd - keepStart;
      if (keepStart > bufStart && keepLen > 0) {
        buf.copyWithin(0, keepStart - bufStart, filteredEnd - bufStart);
      }
      bufStart = keepStart;
      const room = buf.length - keepLen;
      const take = Math.min(room, x.length - filteredEnd);
      if (take <= 0) break;
      const slice = buf.subarray(keepLen, keepLen + take);
      slice.set(x.subarray(filteredEnd, filteredEnd + take));
      applyFiltersChunk(slice, filters, state, take);
      filteredEnd += take;
    }
    let sum = 0;
    const lo = a - bufStart;
    const hi = b - bufStart;
    for (let i = lo; i < hi; i++) {
      const s = clampFiniteSample(buf[i]);
      sum += s * s;
    }
    out[k] = Math.sqrt(Math.max(0, sum) / Math.max(1, b - a));
  }
  return out;
}

/** RMS envelope in `stepMs` steps over a `winMs` window. Returns values per step with O(1) auxiliary memory. */
export function rmsEnvelope(x: Float32Array, sampleRate: number, stepMs = 1, winMs = 2): Float32Array {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || !Number.isFinite(stepMs) || stepMs <= 0 || x.length === 0) {
    return new Float32Array(0);
  }
  const step = Math.max(1, Math.round((stepMs / 1000) * sampleRate));
  const win = Math.max(1, Math.round((winMs / 1000) * sampleRate));
  const count = Math.floor(x.length / step);
  if (count > MAX_RMS_ENVELOPE_STEPS) {
    throw new Error(`audio duration exceeds maximum envelope analysis budget (${MAX_RMS_ENVELOPE_STEPS} steps)`);
  }
  const out = new Float32Array(count);
  if (win <= step * 4) {
    for (let k = 0; k < count; k++) {
      const a = k * step;
      const b = Math.min(x.length, a + win);
      let sum = 0;
      for (let i = a; i < b; i++) {
        const s = clampFiniteSample(x[i]);
        sum += s * s;
      }
      out[k] = Math.sqrt(Math.max(0, sum) / Math.max(1, b - a));
    }
    return out;
  }
  let curA = 0;
  let curB = 0;
  let sum = 0;
  for (let k = 0; k < count; k++) {
    const a = k * step;
    const b = Math.min(x.length, a + win);
    if (a >= curB || (k & 255) === 0) {
      sum = 0;
      for (let i = a; i < b; i++) {
        const s = clampFiniteSample(x[i]);
        sum += s * s;
      }
    } else {
      for (let i = curA; i < a; i++) {
        const s = clampFiniteSample(x[i]);
        sum -= s * s;
      }
      for (let i = curB; i < b; i++) {
        const s = clampFiniteSample(x[i]);
        sum += s * s;
      }
    }
    curA = a;
    curB = b;
    out[k] = Math.sqrt(Math.max(0, sum) / Math.max(1, b - a));
  }
  return out;
}

export interface Onset {
  /** Seconds. */
  t: number;
  /** Rise in dB above the preceding floor. */
  riseDb: number;
  /** Peak level (dBFS) of the attack. */
  peakDb: number;
}

/**
 * Onsets at ~1 ms resolution: the log RMS envelope (2 ms window, 1 ms steps)
 * rises at least `minRiseDb` above the minimum of the previous `floorMs`, and
 * the attack peaks above `minDb`. The onset time is the first step at or above
 * the midpoint (in dB) between floor and peak, which is stable for clicks and
 * drum hits. `refractoryMs` stops one attack from counting twice; keep it
 * below 5 ms to see flams.
 */
export function detectOnsets(x: Float32Array, sampleRate: number, opts: { minRiseDb?: number; floorMs?: number; refractoryMs?: number; minDb?: number; relMinDb?: number; jump?: boolean; winMs?: number; maxOnsets?: number } = {}): Onset[] {
  const minRise = opts.minRiseDb ?? 9;
  const floorSteps = opts.floorMs ?? (opts.jump ? 3 : 6);
  const refractory = opts.refractoryMs ?? 4;
  const maxOnsets = opts.maxOnsets !== undefined && Number.isFinite(opts.maxOnsets) ? Math.max(0, Math.floor(opts.maxOnsets)) : MAX_DETECT_ONSETS;
  // 2 ms resolves clicks; low-frequency material needs a longer window or the waveform itself ripples.
  // Convert the RMS envelope to dB in-place to avoid allocating a second full-length Float32Array.
  const db = rmsEnvelope(x, sampleRate, 1, opts.winMs ?? 2);
  let peakAll = -200;
  for (let i = 0; i < db.length; i++) {
    const v = db[i] > 1e-9 ? 20 * Math.log10(db[i]) : -180;
    db[i] = v;
    if (v > peakAll) peakAll = v;
  }
  const minDb = Math.max(opts.minDb ?? -60, peakAll + (opts.relMinDb ?? -40));
  const onsets: Onset[] = [];
  let last = -1e9;
  for (let i = floorSteps; i < db.length - 3; i++) {
    // "jump" mode measures the rise over the loudest of the previous few ms, so a
    // second attack on top of a decaying first one still counts (doubled transients).
    let floor = opts.jump ? -1e9 : 1e9;
    for (let k = i - floorSteps; k < i; k++) floor = opts.jump ? Math.max(floor, db[k]) : Math.min(floor, db[k]);
    // Peak of the next 3 ms: the attack.
    const peak = Math.max(db[i], db[i + 1], db[i + 2], db[i + 3]);
    if (peak - floor < minRise || peak < minDb) continue;
    if (i - last < refractory) continue;
    // Edge-triggered: this step crosses half the rise and the previous one had not, so a
    // decaying hit cannot retrigger against the silence before it.
    if (db[i] - floor < minRise / 2 || db[i - 1] - floor >= minRise / 2) continue;
    // Walk back to the midpoint crossing for a stable time.
    const mid = floor + (peak - floor) / 2;
    let j = i;
    while (j > i - floorSteps && db[j - 1] >= mid) j--;
    if (onsets.length >= maxOnsets) {
      console.warn(`detectOnsets: results truncated at ${maxOnsets} onsets`);
      break;
    }
    onsets.push({ t: j / 1000 + 0.001, riseDb: round(peak - floor, 1), peakDb: round(peak, 1) });
    last = i;
    // Skip to the attack peak so the same rise does not retrigger.
    i += 2;
  }
  return onsets;
}

/** Peak-follower envelope: instant attack (per sample), exponential release. */
export function peakFollower(x: Float32Array, sampleRate: number, releaseMs: number): Float32Array {
  const rel = Math.exp(-1 / ((releaseMs / 1000) * sampleRate));
  const out = new Float32Array(x.length);
  let e = 0;
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i]);
    e = a > e ? a : e * rel;
    out[i] = e;
  }
  return out;
}

// ---------------------------------------------------------------- loudness

/** Maximum total samples across channels allowed in `truePeakDb` (~16.6 min stereo at 48 kHz). */
export const MAX_TRUE_PEAK_SAMPLES = 96_000_000;
/** Maximum oversampled interpolation evaluations across all channels before striding dense brickwalled inputs. */
const MAX_TRUE_PEAK_INTERP_EVALS = 4_000_000;

const TRUE_PEAK_TAPS = 12;
const TRUE_PEAK_PHASES = 4;
const TRUE_PEAK_KERNEL: Float64Array[] = [];
let TRUE_PEAK_MAX_CONST_GAIN = 1;
{
  for (let p = 0; p < TRUE_PEAK_PHASES; p++) {
    const k = new Float64Array(TRUE_PEAK_TAPS * 2);
    let sum = 0;
    for (let t = -TRUE_PEAK_TAPS; t < TRUE_PEAK_TAPS; t++) {
      const x = t - p / TRUE_PEAK_PHASES;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const w = 0.5 + 0.5 * Math.cos((Math.PI * x) / (TRUE_PEAK_TAPS + 1));
      const coeff = sinc * w;
      k[t + TRUE_PEAK_TAPS] = coeff;
      sum += coeff;
    }
    if (Math.abs(sum) > TRUE_PEAK_MAX_CONST_GAIN) TRUE_PEAK_MAX_CONST_GAIN = Math.abs(sum);
    TRUE_PEAK_KERNEL.push(k);
  }
}

/** 4x oversampled true peak (ITU-R BS.1770-4 Annex 2 style, 24-tap windowed-sinc polyphase), dBTP. */
export function truePeakDb(channels: Float32Array[]): number {
  let totalSamples = 0;
  for (const c of channels) {
    totalSamples += c.length;
    if (totalSamples > MAX_TRUE_PEAK_SAMPLES) {
      throw new Error(`truePeakDb: sample count exceeds maximum of ${MAX_TRUE_PEAK_SAMPLES}`);
    }
  }
  const taps = TRUE_PEAK_TAPS;
  const k1 = TRUE_PEAK_KERNEL[1];
  const k2 = TRUE_PEAK_KERNEL[2];
  const k3 = TRUE_PEAK_KERNEL[3];
  let peak = 0;
  let interpEvals = 0;
  for (const c of channels) {
    const len = c.length;
    for (let i = 0; i < len; i++) {
      const a = Math.abs(clampFiniteSample(c[i]));
      if (a > peak) peak = a;
    }
    if (peak === 0) continue;
    let sameRun = 0;
    let prevSample = NaN;
    let flatEnd = -1;
    let stride = 1;
    for (let i = 0; i < len; i += stride) {
      const raw = c[i];
      const cur = Number.isFinite(raw) ? (raw > 1e12 ? 1e12 : raw < -1e12 ? -1e12 : raw) : 0;
      if (stride === 1 && cur === prevSample) {
        sameRun++;
      } else {
        sameRun = 1;
        prevSample = cur;
        flatEnd = -1;
      }
      // Only interpolate where a sample is near the running peak; others cannot exceed it.
      const absCur = cur < 0 ? -cur : cur;
      if (absCur < peak * 0.5) continue;
      // Skip interior samples of constant plateaus (e.g. square-wave flats / DC): once we verify
      // every index in `[i - taps .. i + taps]` equals `cur`, the oversampled peak is bounded by
      // `|cur| * TRUE_PEAK_MAX_CONST_GAIN`. `flatEnd` advances monotonically (O(N) total).
      if (stride === 1 && sameRun > taps) {
        if (i + taps > flatEnd) {
          let probe = Math.max(i + 1, flatEnd + 1);
          while (probe < len && c[probe] === cur) probe++;
          flatEnd = probe - 1;
        }
        if (i + taps <= flatEnd) {
          const flatPeak = absCur * TRUE_PEAK_MAX_CONST_GAIN;
          if (flatPeak > peak) peak = flatPeak;
          continue;
        }
      }
      interpEvals++;
      if (interpEvals > MAX_TRUE_PEAK_INTERP_EVALS && stride === 1) {
        const remaining = len - i;
        stride = Math.max(2, Math.ceil(remaining / 500_000));
      }
      let acc1 = 0;
      let acc2 = 0;
      let acc3 = 0;
      for (let t = -taps; t < taps; t++) {
        const j = i - t;
        if (j >= 0 && j < len) {
          const rj = c[j];
          const sj = Number.isFinite(rj) ? (rj > 1e12 ? 1e12 : rj < -1e12 ? -1e12 : rj) : 0;
          const idx = t + taps;
          acc1 += sj * k1[idx];
          acc2 += sj * k2[idx];
          acc3 += sj * k3[idx];
        }
      }
      const a1 = acc1 < 0 ? -acc1 : acc1;
      const a2 = acc2 < 0 ? -acc2 : acc2;
      const a3 = acc3 < 0 ? -acc3 : acc3;
      if (a1 > peak) peak = a1;
      if (a2 > peak) peak = a2;
      if (a3 > peak) peak = a3;
    }
  }
  return round(toDb(peak), 2);
}

/** K-weighted mean-square per 100 ms step (BS.1770 K-weighting via dsp.ts), summed over channels. */
function kWeightedSteps(channels: Float32Array[], sampleRate: number): { steps: Float64Array; step: number } {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return { steps: new Float64Array(0), step: 1 };
  // K-weighting: +4 dB high shelf at ~1.68 kHz and a 38 Hz high-pass (BS.1770).
  const shelf = biquad("highshelf", 1681.97, sampleRate, 0.7072, 3.9998);
  const hp = biquad("highpass", 38.135, sampleRate, 0.5003);
  const step = Math.max(1, Math.round(0.1 * sampleRate));
  const n = channels[0]?.length ?? 0;
  const count = Math.floor(n / step);
  if (count > MAX_LOUDNESS_STEPS) {
    throw new Error(`loudnessStats: audio duration exceeds maximum of ${MAX_LOUDNESS_STEPS / 10}s`);
  }
  const steps = new Float64Array(count);
  // Stream the 2-biquad cascade in place with O(1) auxiliary memory instead of copying each channel.
  for (const c of channels.slice(0, 2)) {
    let sz1 = 0;
    let sz2 = 0;
    let hz1 = 0;
    let hz2 = 0;
    for (let k = 0; k < count; k++) {
      let acc = 0;
      const start = k * step;
      const end = start + step;
      for (let i = start; i < end; i++) {
        // Clamp extreme finite float32 samples (e.g. 3.4e38) identically to integratedLoudness()
        // so the +4 dB high-shelf stage cannot overflow float32 into Infinity and produce NaN.
        const raw = c[i];
        const v = Number.isFinite(raw)
          ? raw > MAX_BIQUAD_FINITE_SAMPLE
            ? MAX_BIQUAD_FINITE_SAMPLE
            : raw < -MAX_BIQUAD_FINITE_SAMPLE
              ? -MAX_BIQUAD_FINITE_SAMPLE
              : raw
          : 0;
        const sy = shelf.b0 * v + sz1;
        sz1 = shelf.b1 * v - shelf.a1 * sy + sz2;
        sz2 = shelf.b2 * v - shelf.a2 * sy;
        const hv = Math.fround(sy);
        const hy = hp.b0 * hv + hz1;
        hz1 = hp.b1 * hv - hp.a1 * hy + hz2;
        hz2 = hp.b2 * hv - hp.a2 * hy;
        const w = Math.fround(hy);
        acc += w * w;
      }
      steps[k] += acc / step;
    }
  }
  return { steps, step };
}

export interface LoudnessStats {
  integratedLufs: number;
  truePeakDb: number;
  samplePeakDb: number;
  /** EBU R128 loudness range (LU), short-term 3 s, -20 LU relative gate, P95 - P10. */
  lra: number;
  /** Null when the clip has no complete 3 s (short-term) or 400 ms (momentary) window. */
  shortTermMaxLufs: number | null;
  momentaryMaxLufs: number | null;
  /** Peak-to-loudness ratio: true peak - integrated loudness. */
  plr: number;
  /** Crest factor: sample peak - RMS, dB. */
  crestDb: number;
  rmsDb: number;
  /** Short-term loudness per second (3 s window ending at each second), for timelines. */
  shortTerm: number[];
}

export function loudnessStats(channels: Float32Array[], sampleRate: number): LoudnessStats {
  const integrated = integratedLoudness(channels, sampleRate);
  const { steps } = kWeightedSteps(channels, sampleRate);
  const lufs = (z: number) => (z > 0 ? -0.691 + 10 * Math.log10(z) : -Infinity);
  // O(N) prefix-sum sliding windows in Float64Array instead of O(30*N) nested loops & boxed arrays.
  const prefix = new Float64Array(steps.length + 1);
  for (let i = 0; i < steps.length; i++) prefix[i + 1] = prefix[i] + steps[i];
  const stCount = Math.max(0, steps.length - 29);
  const st = new Float64Array(stCount);
  let stMax = -Infinity;
  let gatedCount = 0;
  let gatedPowerSum = 0;
  for (let i = 0; i < stCount; i++) {
    const z = (prefix[i + 30] - prefix[i]) / 30;
    const v = lufs(z);
    st[i] = v;
    if (v > stMax) stMax = v;
    if (v > -70) {
      gatedCount++;
      gatedPowerSum += Math.pow(10, (v + 0.691) / 10);
    }
  }
  let momMax = -Infinity;
  const momCount = Math.max(0, steps.length - 3);
  for (let i = 0; i < momCount; i++) {
    const v = lufs((prefix[i + 4] - prefix[i]) / 4);
    if (v > momMax) momMax = v;
  }
  const rel = gatedCount ? lufs(gatedPowerSum / gatedCount) - 20 : -Infinity;
  let poolCount = 0;
  for (let i = 0; i < stCount; i++) {
    if (st[i] > -70 && st[i] > rel) poolCount++;
  }
  const pool = new Float64Array(poolCount);
  let pi = 0;
  for (let i = 0; i < stCount; i++) {
    if (st[i] > -70 && st[i] > rel) pool[pi++] = st[i];
  }
  pool.sort();
  const pct = (p: number) => pool[Math.min(pool.length - 1, Math.max(0, Math.round((p / 100) * (pool.length - 1))))];
  const lra = pool.length > 1 ? pct(95) - pct(10) : 0;
  let peak = 0;
  let acc = 0;
  let count = 0;
  for (const c of channels) {
    for (let i = 0; i < c.length; i++) {
      const s = clampFiniteSample(c[i]);
      const a = Math.abs(s);
      if (a > peak) peak = a;
      acc += s * s;
    }
    count += c.length;
  }
  const rms = toDb(Math.sqrt(acc / Math.max(1, count)));
  const tp = truePeakDb(channels);
  const shortTerm: number[] = [];
  for (let k = 30; k <= steps.length; k += 10) {
    shortTerm.push(round(lufs((prefix[k] - prefix[k - 30]) / 30), 1));
  }
  return {
    integratedLufs: round(integrated),
    truePeakDb: tp,
    samplePeakDb: round(toDb(peak)),
    lra: round(lra, 1),
    shortTermMaxLufs: stCount ? round(stMax, 1) : null,
    momentaryMaxLufs: momCount ? round(momMax, 1) : null,
    // Silence: keep the -Infinity sentinel instead of -Infinity - -Infinity = NaN.
    plr: round(Number.isFinite(integrated) ? tp - integrated : -Infinity, 1),
    crestDb: round(Number.isFinite(rms) ? toDb(peak) - rms : -Infinity, 1),
    rmsDb: round(rms),
    shortTerm,
  };
}

// ---------------------------------------------------------------- windows (bars or seconds)

export interface TimeWindow {
  index: number;
  start: number;
  end: number;
  /** 1-based bar number when windows are bars. */
  bar?: number;
}

export interface WindowGrid {
  kind: "bars" | "seconds";
  /** Seconds per window. */
  seconds: number;
  windows: TimeWindow[];
  bpm?: number;
  meter?: [number, number];
  offset: number;
}

const MAX_GRID_WINDOWS = 50_000;
const GRID_METER_UNITS = new Set([1, 2, 4, 8, 16, 32]);

function buildGridWindows(durationSec: number, offset: number, seconds: number, withBar: boolean): TimeWindow[] {
  const windows: TimeWindow[] = [];
  for (let i = 0, t = offset; t < durationSec - 0.05; i++, t += seconds) {
    if (windows.length >= MAX_GRID_WINDOWS) {
      throw new Error(`timeline exceeds maximum of ${MAX_GRID_WINDOWS} windows; use a larger window size`);
    }
    windows.push({ index: i, start: round(t, 3), end: round(Math.min(durationSec, t + seconds), 3), ...(withBar ? { bar: i + 1 } : {}) });
  }
  return windows;
}

/** Bars from quarter-note BPM and a meter (Strudel: one cycle = one bar), else fixed windows. */
export function windowGrid(durationSec: number, opts: { bpm?: number; meter?: [number, number]; windowSec?: number; offset?: number }): WindowGrid {
  const offset = opts.offset ?? 0;
  if (!Number.isFinite(offset) || offset < 0) {
    throw new Error(`offset must be a finite non-negative number (got ${offset})`);
  }
  if (opts.bpm !== undefined) {
    if (!Number.isFinite(opts.bpm) || opts.bpm < 1 || opts.bpm > 1000) {
      throw new Error(`bpm must be between 1 and 1000 (got ${opts.bpm})`);
    }
    const meter = opts.meter ?? [4, 4];
    if (!Array.isArray(meter) || meter.length !== 2 || !Number.isInteger(meter[0]) || meter[0] < 1 || meter[0] > 32 || !GRID_METER_UNITS.has(meter[1])) {
      throw new Error(`invalid meter ${JSON.stringify(meter)}`);
    }
    const seconds = ((meter[0] * 4) / meter[1]) * (60 / opts.bpm);
    if (!Number.isFinite(seconds) || seconds < 0.05) {
      throw new Error(`bar duration must be at least 0.05s (got ${Number.isFinite(seconds) ? round(seconds, 4) : seconds}s)`);
    }
    const windows = buildGridWindows(durationSec, offset, seconds, true);
    return { kind: "bars", seconds, windows, bpm: opts.bpm, meter, offset };
  }
  const rawSeconds = opts.windowSec ?? 2;
  const seconds = Number.isFinite(rawSeconds) && rawSeconds > 0 ? Math.max(0.05, rawSeconds) : 2;
  const windows = buildGridWindows(durationSec, offset, seconds, false);
  return { kind: "seconds", seconds, windows, offset };
}

/** "bars 29–31 (cycles 28–30, 1:13.7–1:21.6)" or "1:12.0–1:20.0". */
export function spanLabel(grid: WindowGrid, from: number, to: number): string {
  const a = grid.windows[from];
  const b = grid.windows[to];
  const time = `${formatTime(a.start)}–${formatTime(b.end)}`;
  if (grid.kind === "bars") return from === to ? `bar ${a.bar} (cycle ${a.index}, ${time})` : `bars ${a.bar}–${b.bar} (cycles ${a.index}–${b.index}, ${time})`;
  return time;
}

/** Sum of per-frame values over the frames inside each window. */
export function perWindow(frames: Float64Array[], hopSec: number, frameSec: number, grid: WindowGrid): Float64Array[] {
  const width = frames[0]?.length ?? 0;
  if (!frames.length || !(hopSec > 0)) return grid.windows.map(() => new Float64Array(width));
  return grid.windows.map((w) => {
    const acc = new Float64Array(width);
    let n = 0;
    const fStart = Math.max(0, Math.floor((w.start - frameSec / 2) / hopSec) - 1);
    for (let f = fStart; f < frames.length; f++) {
      const center = f * hopSec + frameSec / 2;
      if (center < w.start) continue;
      if (center >= w.end) break;
      for (let k = 0; k < width; k++) acc[k] += frames[f][k];
      n++;
    }
    if (n) for (let k = 0; k < width; k++) acc[k] /= n;
    return acc;
  });
}

/** Group consecutive true indices into [from, to] runs. */
export function runs(flags: boolean[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < flags.length; i++) {
    if (!flags[i]) continue;
    let j = i;
    while (j + 1 < flags.length && flags[j + 1]) j++;
    out.push([i, j]);
    i = j;
  }
  return out;
}

export const SPARK = " ▁▂▃▄▅▆▇█";
export function sparkline(values: number[], lo: number, hi: number): string {
  return values.map((v) => SPARK[Math.max(0, Math.min(8, Math.round(((v - lo) / Math.max(1e-9, hi - lo)) * 8)))]).join("");
}
