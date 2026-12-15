/**
 * Tempo and key estimation for `omnisynth analyze`, more robust than the
 * app's quick perceive-stage estimate on swung and harmonically dense music.
 *
 * Tempo: spectral-flux onset envelope (log-compressed STFT, ~86 frames/s),
 * autocorrelation, then a comb score per candidate tempo that sums the
 * autocorrelation at 1-4 beat periods and the half-beat, weighted by a
 * log-normal tempo prior centered at 100 bpm. Comb scoring favors the true
 * beat over the 2/3 and 4/3 periods that swing and triplets create.
 *
 * Key: energy chroma (50 Hz–2.5 kHz, bins near semitone centers) over the
 * whole file, correlated (Pearson) with Krumhansl-Kessler major and minor
 * profiles in all 24 keys, plus a small bonus for roots the bass register
 * (< 220 Hz) emphasizes. Confidence is the correlation margin to the best key
 * that is not the relative major/minor; modal music (dorian, mixolydian) is
 * often reported as the relative or the parallel key.
 */

import { clampFiniteSample } from "./dsp.ts";

const NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export interface TempoEstimate {
  /** null when no estimate is possible: clip shorter than 4 s, or no detectable onsets. */
  bpm: number | null;
  confidence: number;
  /** Next best tempo that is not within 4% of the winner (null when unavailable). */
  alternative: number | null;
}

export interface KeyEstimate {
  /** null when the clip is too short (< 1 s) to estimate. */
  key: string | null;
  confidence: number;
  alternatives: string[];
}

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const ang = (-2 * Math.PI) / size;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += size) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < size / 2; j++) {
        const k = i + j;
        const l = k + size / 2;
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

/**
 * Mono mix decimated by an integer factor toward ~22 kHz, over frames [start, end).
 * Plain block averaging is enough for key chroma; `antialias` low-passes with a
 * windowed-sinc FIR first, so cymbal and hi-hat energy above the new Nyquist does
 * not fold into the onset band the tempo estimate listens to.
 */
function monoDown(channels: Float32Array[], sampleRate: number, opts: { start?: number; end?: number; antialias?: boolean } = {}): { x: Float32Array; sr: number } {
  if (!channels.length || !Number.isFinite(sampleRate) || sampleRate <= 0) return { x: new Float32Array(0), sr: 0 };
  const factor = Math.max(1, Math.round(sampleRate / 22050));
  const total = channels[0]?.length ?? 0;
  const start = Math.max(0, Math.min(total, opts.start ?? 0));
  const end = Math.max(start, Math.min(total, opts.end ?? total));
  const n = Math.floor((end - start) / factor);
  const x = new Float32Array(n);
  const mono = (j: number) => {
    if (j < 0 || j >= total) return 0;
    let acc = 0;
    for (const c of channels) acc += j < c.length ? clampFiniteSample(c[j]) : 0;
    return acc / channels.length;
  };
  if (!opts.antialias || factor === 1) {
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let k = 0; k < factor; k++) acc += mono(start + i * factor + k);
      x[i] = acc / factor;
    }
    return { x, sr: sampleRate / factor };
  }
  // Downmix each chunk to mono once before convolving so high-channel-count audio stays
  // O(frames * channels + n * taps) instead of O(n * taps * channels).
  const taps = 8 * factor * 2 + 1;
  const half = (taps - 1) / 2;
  const cutoff = 0.45 / factor; // cycles per input sample, just under the new Nyquist
  const h = new Float64Array(taps);
  let sum = 0;
  for (let k = 0; k < taps; k++) {
    const m = k - half;
    const sinc = m === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * m) / (Math.PI * m);
    const blackman = 0.42 - 0.5 * Math.cos((2 * Math.PI * k) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * k) / (taps - 1));
    h[k] = sinc * blackman;
    sum += h[k];
  }
  for (let k = 0; k < taps; k++) h[k] /= sum;
  const numCh = channels.length;
  const invCh = 1 / numCh;
  const chunkOut = 4096;
  const chunkBufLen = chunkOut * factor + taps;
  // Accumulate in float64 with finite sample clamping so multi-channel extreme float32 WAVs
  // (e.g. ±3e38) cannot overflow float32 into ±Infinity and produce NaN through signed FIR taps.
  const monoChunk = new Float64Array(chunkBufLen);
  for (let outStart = 0; outStart < n; outStart += chunkOut) {
    const outEnd = Math.min(n, outStart + chunkOut);
    const inBase = start + outStart * factor - half;
    const inSpan = (outEnd - 1 - outStart) * factor + taps;
    monoChunk.fill(0, 0, inSpan);
    const validLo = Math.max(0, -inBase);
    const validHi = Math.min(inSpan, total - inBase);
    for (let ch = 0; ch < numCh; ch++) {
      const c = channels[ch];
      const hi = Math.min(validHi, c.length - inBase);
      for (let idx = validLo; idx < hi; idx++) monoChunk[idx] += clampFiniteSample(c[inBase + idx]);
    }
    if (numCh > 1) {
      for (let idx = validLo; idx < validHi; idx++) monoChunk[idx] *= invCh;
    }
    for (let i = outStart; i < outEnd; i++) {
      const off = (i - outStart) * factor;
      let acc = 0;
      for (let k = 0; k < taps; k++) acc += h[k] * monoChunk[off + k];
      x[i] = clampFiniteSample(acc);
    }
  }
  return { x, sr: sampleRate / factor };
}

/** Tempo is stable across a track: estimate it from at most this many seconds around the middle. */
const TEMPO_WINDOW_SECONDS = 120;

interface Spectra {
  frames: Float64Array[];
  hopSeconds: number;
  binHz: number;
}

function stft(x: Float32Array, sr: number, size: number, hop: number, maxFrames = 6000): Spectra {
  const count = Math.max(0, Math.floor((x.length - size) / hop) + 1);
  const stride = Math.max(1, Math.ceil(count / maxFrames));
  const window = new Float64Array(size);
  for (let i = 0; i < size; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const frames: Float64Array[] = [];
  for (let f = 0; f < count; f += stride) {
    const off = f * hop;
    for (let i = 0; i < size; i++) {
      re[i] = x[off + i] * window[i];
      im[i] = 0;
    }
    fft(re, im);
    const mag = new Float64Array(size / 2);
    for (let k = 0; k < size / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
    frames.push(mag);
  }
  return { frames, hopSeconds: (hop * stride) / sr, binHz: sr / size };
}

export function estimateTempo(channels: Float32Array[], sampleRate: number): TempoEstimate {
  if (!channels.length || !Number.isFinite(sampleRate) || sampleRate <= 0) return { bpm: null, confidence: 0, alternative: null };
  const total = channels[0]?.length ?? 0;
  const span = Math.min(total, Math.round(TEMPO_WINDOW_SECONDS * sampleRate));
  const start = Math.floor((total - span) / 2);
  const { x, sr } = monoDown(channels, sampleRate, { start, end: start + span, antialias: true });
  if (sr <= 0 || x.length < sr * 4) return { bpm: null, confidence: 0, alternative: null };
  const size = 1024;
  const hop = 256;
  const fps = sr / hop;
  const count = Math.max(0, Math.floor((x.length - size) / hop) + 1);
  const window = new Float64Array(size);
  for (let i = 0; i < size; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
  const top = Math.min(size / 2, Math.round(8000 / (sr / size)));
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const flux = new Float64Array(count);
  let prev = new Float64Array(top);
  let cur = new Float64Array(top);
  for (let f = 0; f < count; f++) {
    const off = f * hop;
    for (let i = 0; i < size; i++) {
      re[i] = x[off + i] * window[i];
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k < top; k++) cur[k] = Math.log1p(100 * Math.hypot(re[k], im[k]));
    if (f > 0) {
      let s = 0;
      for (let k = 0; k < top; k++) s += Math.max(0, cur[k] - prev[k]);
      flux[f] = s;
    }
    [prev, cur] = [cur, prev];
  }
  // Remove the local mean (adaptive threshold) and half-wave rectify.
  const w = Math.round(fps * 0.5);
  const onset = new Float64Array(flux.length);
  let run = 0;
  for (let f = 0; f < flux.length; f++) {
    run += flux[f] - (f - w >= 0 ? flux[f - w] : 0);
    onset[f] = Math.max(0, flux[f] - run / Math.min(f + 1, w));
  }
  // Autocorrelation up to a 4-beat period at 50 bpm.
  const maxLag = Math.min(onset.length - 1, Math.round(fps * (60 / 50) * 4));
  const acf = new Float64Array(maxLag + 1);
  for (let lag = 1; lag <= maxLag; lag++) {
    let s = 0;
    for (let f = 0; f + lag < onset.length; f++) s += onset[f] * onset[f + lag];
    acf[lag] = s / (onset.length - lag);
  }
  const at = (lagFloat: number) => {
    const l = Math.floor(lagFloat);
    if (l < 1 || l + 1 > maxLag) return 0;
    // Peak-pick within ±1 frame to absorb tempo quantization.
    const lo = Math.max(1, l - 1);
    const hi = Math.min(maxLag, l + 1);
    let best = 0;
    for (let k = lo; k <= hi; k++) best = Math.max(best, acf[k]);
    return best;
  };
  const scores: Array<{ bpm: number; score: number }> = [];
  for (let bpm = 55; bpm <= 200; bpm += 0.5) {
    const beat = (60 / bpm) * fps;
    const comb = at(beat) + 0.6 * at(2 * beat) + 0.4 * at(3 * beat) + 0.5 * at(4 * beat) + 0.25 * at(beat / 2);
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 100) / 0.9, 2));
    scores.push({ bpm, score: comb * prior });
  }
  scores.sort((a, b) => b.score - a.score);
  const best = scores[0];
  const alt = scores.find((s) => Math.abs(s.bpm - best.bpm) / best.bpm > 0.04) ?? best;
  const confidence = best.score > 0 ? Math.max(0, Math.min(1, 1 - alt.score / best.score)) : 0;
  // Refine: the autocorrelation peak near 4 beats (finer lag resolution), parabolic interpolation.
  const refine = (bpm: number) => {
    for (const beats of [4, 2, 1]) {
      const target = (60 / bpm) * fps * beats;
      if (target + 2 > maxLag) continue;
      let l = Math.round(target);
      for (const k of [l - 1, l + 1]) if (k >= 1 && k < maxLag && acf[k] > acf[l]) l = k;
      const [a, b, c] = [acf[l - 1], acf[l], acf[l + 1]];
      const denom = a - 2 * b + c;
      const shift = l > 1 && denom < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom)) : 0;
      const refined = (60 * fps * beats) / (l + shift);
      return Math.abs(refined - bpm) / bpm < 0.03 ? refined : bpm;
    }
    return bpm;
  };
  if (!best || !Number.isFinite(best.score) || best.score <= 0) return { bpm: null, confidence: 0, alternative: null };
  return { bpm: Math.round(refine(best.bpm) * 10) / 10, confidence: Number.isFinite(confidence) ? Math.round(confidence * 100) / 100 : 0, alternative: Math.round(alt.bpm) };
}

function pearson(a: number[], b: number[]): number {
  const ma = a.reduce((s, v) => s + v, 0) / a.length;
  const mb = b.reduce((s, v) => s + v, 0) / b.length;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

export function estimateKey(channels: Float32Array[], sampleRate: number): KeyEstimate {
  if (!channels.length || !Number.isFinite(sampleRate) || sampleRate <= 0) return { key: null, confidence: 0, alternatives: [] };
  const { x, sr } = monoDown(channels, sampleRate);
  const size = 8192;
  if (sr <= 0 || x.length < Math.max(sr, size)) return { key: null, confidence: 0, alternatives: [] };
  const spec = stft(x, sr, size, 4096, 1500);
  const chroma = new Array(12).fill(0);
  const bass = new Array(12).fill(0);
  for (const mag of spec.frames) {
    const frame = new Array(12).fill(0);
    const low = new Array(12).fill(0);
    for (let k = 1; k < mag.length; k++) {
      const hz = k * spec.binHz;
      if (hz < 50 || hz > 2500) continue;
      const midi = 69 + 12 * Math.log2(hz / 440);
      const pc = ((Math.round(midi) % 12) + 12) % 12;
      // Fold only bins close to a semitone center; use energy, not log magnitude, so weak
      // upper harmonics (thirds and fifths of the overtone series) do not swamp the notes.
      if (Math.abs(midi - Math.round(midi)) > 0.35) continue;
      const v = mag[k] * mag[k];
      frame[pc] += v;
      if (hz < 220) low[pc] += v;
    }
    const total = frame.reduce((s, v) => s + v, 0);
    if (total > 0) for (let i = 0; i < 12; i++) chroma[i] += frame[i] / total;
    const lowTotal = low.reduce((s, v) => s + v, 0);
    if (lowTotal > 0) for (let i = 0; i < 12; i++) bass[i] += low[i] / lowTotal;
  }
  // The bass register usually sits on the tonic: a small bonus for roots it emphasizes
  // separates modes and relative keys that share one pitch set.
  const bassMax = Math.max(...bass) || 1;
  const bassMean = bass.reduce((s, v) => s + v, 0) / 12;
  const candidates: Array<{ key: string; root: number; minor: boolean; r: number }> = [];
  for (let root = 0; root < 12; root++) {
    const rotated = Array.from({ length: 12 }, (_, i) => chroma[(root + i) % 12]);
    const bonus = (0.35 * (bass[root] - bassMean)) / bassMax;
    candidates.push({ key: `${NAMES[root]} major`, root, minor: false, r: pearson(rotated, MAJOR) + bonus });
    candidates.push({ key: `${NAMES[root]} minor`, root, minor: true, r: pearson(rotated, MINOR) + bonus });
  }
  candidates.sort((a, b) => b.r - a.r);
  const best = candidates[0];
  if (!best || !Number.isFinite(best.r)) return { key: null, confidence: 0, alternatives: [] };
  const relative = (c: { root: number; minor: boolean }) => (best.minor ? !c.minor && c.root === (best.root + 3) % 12 : c.minor && c.root === (best.root + 9) % 12);
  const rival = candidates.find((c) => c !== best && !relative(c)) ?? candidates[1];
  const confidence = Number.isFinite(rival.r) ? Math.max(0, Math.min(0.95, (best.r - rival.r) * 2.5)) : 0;
  return { key: best.key, confidence: Math.round(confidence * 100) / 100, alternatives: candidates.slice(1, 4).map((c) => c.key) };
}
