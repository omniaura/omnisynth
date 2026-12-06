/**
 * Offline post-processing and measurement for rendered audio: ITU-R BS.1770-4
 * integrated loudness (K-weighted, gated LUFS), sample peak, fades, and
 * loudness normalization with a deterministic look-ahead peak limiter.
 */

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function kWeightingFilters(sampleRate: number): Biquad[] {
  // BS.1770 K-weighting re-derived for any sample rate (libebur128's design);
  // at 48 kHz this reproduces the coefficients printed in the standard.
  const shelf = (() => {
    const f0 = 1681.974450955533;
    const G = 3.999843853973347;
    const Q = 0.7071752369554196;
    const K = Math.tan((Math.PI * f0) / sampleRate);
    const Vh = Math.pow(10, G / 20);
    const Vb = Math.pow(Vh, 0.4996667741545416);
    const a0 = 1 + K / Q + K * K;
    return { b0: (Vh + (Vb * K) / Q + K * K) / a0, b1: (2 * (K * K - Vh)) / a0, b2: (Vh - (Vb * K) / Q + K * K) / a0, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0 };
  })();
  const highpass = (() => {
    const f0 = 38.13547087602444;
    const Q = 0.5003270373238773;
    const K = Math.tan((Math.PI * f0) / sampleRate);
    const a0 = 1 + K / Q + K * K;
    return { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0 };
  })();
  return [shelf, highpass];
}

function filter(input: Float32Array, f: Biquad): Float64Array {
  const out = new Float64Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = f.b0 * x + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    out[i] = y;
  }
  return out;
}

/**
 * BS.1770 channel weights for the usual WAV channel orders: front channels 1.0,
 * surrounds 1.41, LFE excluded (4 = quad L R Ls Rs, 5 = L R C Ls Rs,
 * 6 = 5.1 and 8 = 7.1 as L R C LFE …). Other counts weight every channel 1.0.
 */
export function loudnessWeights(count: number): number[] {
  const layouts: Record<number, number[]> = {
    4: [1, 1, 1.41, 1.41],
    5: [1, 1, 1, 1.41, 1.41],
    6: [1, 1, 1, 0, 1.41, 1.41],
    8: [1, 1, 1, 0, 1.41, 1.41, 1.41, 1.41],
  };
  return layouts[count] ?? Array.from({ length: count }, () => 1);
}

/** Integrated loudness in LUFS (BS.1770-4, 400 ms blocks, 75% overlap, -70 LUFS absolute and -10 LU relative gates). */
export function integratedLoudness(channels: Float32Array[], sampleRate: number): number {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return -Infinity;
  const frames = channels[0]?.length ?? 0;
  const block = Math.max(1, Math.round(0.4 * sampleRate));
  const hop = Math.max(1, Math.round(0.1 * sampleRate));
  if (frames < block) return -Infinity;
  const [shelf, hp] = kWeightingFilters(sampleRate);
  const gains = loudnessWeights(channels.length);
  const measured = channels.map((c, i) => ({ c, g: gains[i] })).filter((x) => x.g > 0);
  const weighted = measured.map(({ c }) => {
    const a = filter(c, shelf);
    const f32 = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) f32[i] = a[i];
    return filter(f32, hp);
  });
  // Prefix sums of squares make every block O(1).
  const prefix = weighted.map((w) => {
    const p = new Float64Array(w.length + 1);
    for (let i = 0; i < w.length; i++) p[i + 1] = p[i] + w[i] * w[i];
    return p;
  });
  const powers: number[] = [];
  for (let start = 0; start + block <= frames; start += hop) {
    let z = 0;
    for (let ch = 0; ch < prefix.length; ch++) z += (measured[ch].g * (prefix[ch][start + block] - prefix[ch][start])) / block;
    powers.push(z);
  }
  const lufs = (z: number) => -0.691 + 10 * Math.log10(z);
  const absolute = powers.filter((z) => z > 0 && lufs(z) > -70);
  if (!absolute.length) return -Infinity;
  const relativeGate = lufs(absolute.reduce((a, b) => a + b, 0) / absolute.length) - 10;
  const gated = absolute.filter((z) => lufs(z) > relativeGate);
  if (!gated.length) return -Infinity;
  return lufs(gated.reduce((a, b) => a + b, 0) / gated.length);
}

export function samplePeak(channels: Float32Array[]): number {
  let peak = 0;
  for (const c of channels) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]));
  return peak;
}

export function toDb(amplitude: number): number {
  return amplitude > 0 ? 20 * Math.log10(amplitude) : -Infinity;
}

export function rmsDb(channels: Float32Array[], start = 0, end = channels[0]?.length ?? 0): number {
  let acc = 0;
  let n = 0;
  for (const c of channels) {
    for (let i = start; i < end; i++) acc += c[i] * c[i];
    n += Math.max(0, end - start);
  }
  return n ? toDb(Math.sqrt(acc / n)) : -Infinity;
}

/** Equal-power-ish (sine) fades, in place. */
export function applyFades(channels: Float32Array[], sampleRate: number, fadeIn: number, fadeOut: number): void {
  const frames = channels[0]?.length ?? 0;
  const inFrames = Math.min(frames, Math.max(0, Math.round(fadeIn * sampleRate)));
  const outFrames = Math.min(frames, Math.max(0, Math.round(fadeOut * sampleRate)));
  for (const c of channels) {
    for (let i = 0; i < inFrames; i++) c[i] *= Math.sin(((i / inFrames) * Math.PI) / 2);
    for (let i = 0; i < outFrames; i++) c[frames - 1 - i] *= Math.sin(((i / outFrames) * Math.PI) / 2);
  }
}

export function applyGain(channels: Float32Array[], gain: number): void {
  for (const c of channels) for (let i = 0; i < c.length; i++) c[i] *= gain;
}

/**
 * Deterministic stereo-linked look-ahead peak limiter: the gain envelope
 * reaches the needed reduction before each peak (5 ms look-ahead) and
 * recovers with a 60 ms exponential release. Keeps sample peaks ≤ ceiling.
 */
export function limit(channels: Float32Array[], sampleRate: number, ceilingDb = -1, envelope?: Float32Array): number {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return 0;
  const ceiling = Math.pow(10, ceilingDb / 20);
  const frames = channels[0]?.length ?? 0;
  if (samplePeak(channels) <= ceiling) return 0;
  const look = Math.max(1, Math.min(4096, Math.round(0.005 * sampleRate)));
  const release = Math.exp(-1 / (0.06 * sampleRate));
  const need = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let p = 0;
    for (const c of channels) p = Math.max(p, Math.abs(c[i]));
    need[i] = p > ceiling ? ceiling / p : 1;
  }
  // windowMin[i] = min(need[i..i+look]) via a monotonic deque.
  const windowMin = new Float32Array(frames);
  const dq = new Int32Array(frames);
  let h = 0;
  let t = 0;
  for (let j = 0; j < frames + look; j++) {
    if (j < frames) {
      while (t > h && need[dq[t - 1]] >= need[j]) t--;
      dq[t++] = j;
    }
    const i = j - look;
    if (i >= 0 && i < frames) {
      while (dq[h] < i) h++;
      windowMin[i] = need[dq[h]];
    }
  }
  // Release smoothing, then a trailing box average over the look-ahead length.
  // Each averaged value covers the current sample, so gain[i] <= need[i] holds.
  const env = new Float32Array(frames);
  let g = 1;
  for (let i = 0; i < frames; i++) {
    g = Math.min(windowMin[i], 1 - (1 - g) * release);
    env[i] = g;
  }
  let acc = 0;
  let maxReduction = 0;
  const applied = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    acc += env[i];
    if (i > look) acc -= env[i - look - 1];
    const gain = acc / Math.min(i + 1, look + 1);
    applied[i] = gain;
    maxReduction = Math.max(maxReduction, -toDb(gain));
    if (envelope) envelope[i] *= gain;
    for (const c of channels) c[i] *= gain;
  }
  // Guard against residual overs from the release smoothing.
  for (let i = 0; i < frames; i++) {
    let peak = 0;
    for (const c of channels) peak = Math.max(peak, Math.abs(c[i]));
    if (peak > ceiling) {
      const correction = (ceiling / peak) * (1 - 1e-7);
      maxReduction = Math.max(maxReduction, -toDb(applied[i] * correction));
      if (envelope) envelope[i] *= correction;
      for (const c of channels) c[i] *= correction;
    }
  }
  return maxReduction;
}

export interface NormalizeReport {
  mode: "lufs";
  /** The input had no measurable loudness; nothing was changed. */
  silent: boolean;
  targetLufs: number;
  inputLufs: number;
  gainDb: number;
  limiterReductionDb: number;
  outputLufs: number;
  outputPeakDb: number;
}

/**
 * Normalize integrated loudness to `targetLufs`, then limit sample peaks to `ceilingDb`.
 * When `envelope` is given (length = frames, initially 1), it receives the total per-sample
 * gain applied, so stems can be processed identically to the mix.
 */
export function normalizeLoudness(channels: Float32Array[], sampleRate: number, targetLufs: number, ceilingDb = -1, envelope?: Float32Array): NormalizeReport {
  if (!Number.isFinite(targetLufs) || targetLufs < -70 || targetLufs > 0) {
    throw new Error(`normalizeLoudness: targetLufs must be between -70 and 0 (got ${targetLufs})`);
  }
  if (!Number.isFinite(ceilingDb) || ceilingDb < -60 || ceilingDb > 0) {
    throw new Error(`normalizeLoudness: ceilingDb must be between -60 and 0 (got ${ceilingDb})`);
  }
  const inputLufs = integratedLoudness(channels, sampleRate);
  if (!Number.isFinite(inputLufs)) {
    // Silence: finite -180 dB floors so JSON reports keep numbers (not null), like the render report.
    const floor = (db: number) => round(Math.max(-180, db));
    return { mode: "lufs", silent: true, targetLufs, inputLufs: floor(inputLufs), gainDb: 0, limiterReductionDb: 0, outputLufs: floor(inputLufs), outputPeakDb: floor(toDb(samplePeak(channels))) };
  }
  // Gain, limit, re-measure: limiting lowers loudness, so take a fixed number of passes toward
  // the target. Measurements are rounded to 0.01 LU and the pass count is fixed so that
  // last-bit differences in the input cannot change the gain path.
  let gainDb = 0;
  let limiterReductionDb = 0;
  let current = round(inputLufs, 2);
  for (let pass = 0; pass < 3; pass++) {
    const step = round(targetLufs - current, 2);
    // A pass that pushed the signal under the absolute gate measures -Infinity: stop, never apply an infinite gain.
    if (step === 0 || !Number.isFinite(step)) break;
    applyGain(channels, Math.pow(10, step / 20));
    if (envelope) applyGain([envelope], Math.pow(10, step / 20));
    gainDb += step;
    limiterReductionDb = Math.max(limiterReductionDb, limit(channels, sampleRate, ceilingDb, envelope));
    current = round(integratedLoudness(channels, sampleRate), 2);
  }
  return {
    mode: "lufs",
    silent: false,
    targetLufs,
    inputLufs: round(inputLufs),
    gainDb: round(gainDb),
    limiterReductionDb: round(limiterReductionDb),
    outputLufs: round(Math.max(-180, integratedLoudness(channels, sampleRate))),
    outputPeakDb: round(toDb(samplePeak(channels))),
  };
}

export function round(v: number, digits = 2): number {
  if (!Number.isFinite(v)) return v;
  const f = Math.pow(10, digits);
  return Math.round(v * f) / f;
}
