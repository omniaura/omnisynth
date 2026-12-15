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

function kWeightingFilters(sampleRate: number): [Biquad, Biquad] {
  const identity: Biquad = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return [identity, identity];
  // BS.1770 K-weighting re-derived for any sample rate (libebur128's design);
  // at 48 kHz this reproduces the coefficients printed in the standard.
  // Bypass stages whose corner frequency meets or exceeds Nyquist (sampleRate * 0.49) so low-rate
  // WAVs (e.g. 1000..3363 Hz) never produce negative tan(pi*f0/sr) poles outside the unit circle.
  const shelfF0 = 1681.974450955533;
  const shelf: Biquad =
    shelfF0 < sampleRate * 0.49
      ? (() => {
          const G = 3.999843853973347;
          const Q = 0.7071752369554196;
          const K = Math.tan((Math.PI * shelfF0) / sampleRate);
          const Vh = Math.pow(10, G / 20);
          const Vb = Math.pow(Vh, 0.4996667741545416);
          const a0 = 1 + K / Q + K * K;
          return {
            b0: (Vh + (Vb * K) / Q + K * K) / a0,
            b1: (2 * (K * K - Vh)) / a0,
            b2: (Vh - (Vb * K) / Q + K * K) / a0,
            a1: (2 * (K * K - 1)) / a0,
            a2: (1 - K / Q + K * K) / a0,
          };
        })()
      : identity;
  const hpF0 = 38.13547087602444;
  const highpass: Biquad =
    hpF0 < sampleRate * 0.49
      ? (() => {
          const Q = 0.5003270373238773;
          const K = Math.tan((Math.PI * hpF0) / sampleRate);
          const a0 = 1 + K / Q + K * K;
          return { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0 };
        })()
      : identity;
  return [shelf, highpass];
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

/** Maximum number of 100 ms loudness blocks processed by `integratedLoudness()` (4 hours = 144,000 blocks). */
export const MAX_LOUDNESS_BLOCKS = 144_000;

/** Integrated loudness in LUFS (BS.1770-4, 400 ms blocks, 75% overlap, -70 LUFS absolute and -10 LU relative gates). */
export function integratedLoudness(channels: Float32Array[], sampleRate: number): number {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return -Infinity;
  const frames = channels[0]?.length ?? 0;
  const block = Math.max(1, Math.round(0.4 * sampleRate));
  const hop = Math.max(1, Math.round(0.1 * sampleRate));
  if (frames < block) return -Infinity;
  const [shelf, hp] = kWeightingFilters(sampleRate);
  const gains = loudnessWeights(channels.length);
  const numBlocks = Math.floor((frames - block) / hop) + 1;
  if (numBlocks > MAX_LOUDNESS_BLOCKS) {
    throw new Error(`audio duration exceeds maximum loudness analysis budget (${MAX_LOUDNESS_BLOCKS / 10}s)`);
  }
  // Stream K-weighting one channel at a time directly into per-block mean-square accumulators
  // (O(duration) instead of retaining 5x full-length Float64Array buffers per channel).
  const powers = new Float64Array(numBlocks);
  const invBlock = 1 / block;
  for (let ch = 0; ch < channels.length; ch++) {
    const g = gains[ch];
    if (!(g > 0)) continue;
    const c = channels[ch];
    const wg = g * invBlock;
    let sx1 = 0;
    let sx2 = 0;
    let sy1 = 0;
    let sy2 = 0;
    let hx1 = 0;
    let hx2 = 0;
    let hy1 = 0;
    let hy2 = 0;
    let bLo = 0;
    let bHi = 0;
    let nextLoEnd = block;
    let nextHiStart = 0;
    for (let i = 0; i < frames; i++) {
      // Clamp extreme finite float32 samples (e.g. 3.4e38) before K-weighting so the +4 dB
      // high-shelf stage cannot overflow float32 into Infinity and produce NaN in the HP filter.
      const raw = c[i];
      const x = Number.isFinite(raw) ? (raw > 1e12 ? 1e12 : raw < -1e12 ? -1e12 : raw) : 0;
      const sy = shelf.b0 * x + shelf.b1 * sx1 + shelf.b2 * sx2 - shelf.a1 * sy1 - shelf.a2 * sy2;
      sx2 = sx1;
      sx1 = x;
      sy2 = sy1;
      sy1 = sy;
      const hx = Math.fround(sy);
      const hy = hp.b0 * hx + hp.b1 * hx1 + hp.b2 * hx2 - hp.a1 * hy1 - hp.a2 * hy2;
      hx2 = hx1;
      hx1 = hx;
      hy2 = hy1;
      hy1 = hy;
      const e = hy * hy * wg;
      while (bLo < numBlocks && nextLoEnd <= i) {
        bLo++;
        nextLoEnd += hop;
      }
      while (bHi < numBlocks && nextHiStart <= i) {
        bHi++;
        nextHiStart += hop;
      }
      for (let b = bLo; b < bHi; b++) powers[b] += e;
    }
  }
  const lufs = (z: number) => -0.691 + 10 * Math.log10(z);
  let absSum = 0;
  let absCount = 0;
  for (let b = 0; b < numBlocks; b++) {
    const z = powers[b];
    if (z > 0 && lufs(z) > -70) {
      absSum += z;
      absCount++;
    }
  }
  if (!absCount) return -Infinity;
  const relativeGate = lufs(absSum / absCount) - 10;
  let gateSum = 0;
  let gateCount = 0;
  for (let b = 0; b < numBlocks; b++) {
    const z = powers[b];
    if (z > 0 && lufs(z) > -70 && lufs(z) > relativeGate) {
      gateSum += z;
      gateCount++;
    }
  }
  if (!gateCount) return -Infinity;
  return lufs(gateSum / gateCount);
}

export function samplePeak(channels: Float32Array[]): number {
  let peak = 0;
  for (const c of channels) {
    for (let i = 0; i < c.length; i++) {
      const s = c[i];
      if (!Number.isFinite(s)) {
        if (!Number.isNaN(s)) return Infinity;
        continue;
      }
      const a = Math.abs(clampFiniteSample(s));
      if (a > peak) peak = a;
    }
  }
  return peak;
}

export function toDb(amplitude: number): number {
  return amplitude > 0 ? 20 * Math.log10(amplitude) : -Infinity;
}

export function rmsDb(channels: Float32Array[], start = 0, end = channels[0]?.length ?? 0): number {
  let acc = 0;
  let n = 0;
  for (const c of channels) {
    for (let i = start; i < end; i++) {
      const s = clampFiniteSample(c[i]);
      acc += s * s;
    }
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

/** Maximum finite float32 magnitude permitted in CLI DSP arithmetic (prevents ±Infinity / NaN overflow). */
export const MAX_DSP_FINITE_SAMPLE = 1e12;

/** Clamp a sample to finite [-MAX_DSP_FINITE_SAMPLE, MAX_DSP_FINITE_SAMPLE], mapping NaN/Infinity to 0. */
export function clampFiniteSample(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  return raw > MAX_DSP_FINITE_SAMPLE ? MAX_DSP_FINITE_SAMPLE : raw < -MAX_DSP_FINITE_SAMPLE ? -MAX_DSP_FINITE_SAMPLE : raw;
}

export function applyGain(channels: Float32Array[], gain: number): void {
  if (!Number.isFinite(gain)) return;
  for (const c of channels) {
    for (let i = 0; i < c.length; i++) {
      const s = c[i];
      if (!Number.isFinite(s)) {
        c[i] = 0;
        continue;
      }
      const v = s * gain;
      c[i] = v > MAX_DSP_FINITE_SAMPLE ? MAX_DSP_FINITE_SAMPLE : v < -MAX_DSP_FINITE_SAMPLE ? -MAX_DSP_FINITE_SAMPLE : v;
    }
  }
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
  // Single-pass streaming look-ahead limiter using O(look) circular buffers (~48 KiB fixed)
  // instead of five full-length typed arrays (5x decoded PCM on mono inputs).
  const cap = look + 3;
  const envCap = look + 1;
  // Use Float64Array so extreme finite peaks (up to ~3.4e38) never underflow `ceiling / p` to 0
  // and turn `Infinity * 0` into `NaN` or `-toDb(0)` into `Infinity`.
  const needRing = new Float64Array(cap);
  const dq = new Int32Array(cap);
  const envRing = new Float64Array(envCap);
  let dqHead = 0;
  let dqTail = 0;
  let g = 1;
  let acc = 0;
  let maxReduction = 0;
  for (let j = 0; j < frames + look; j++) {
    if (j < frames) {
      let p = 0;
      for (const c of channels) {
        const s = c[j];
        if (!Number.isFinite(s)) {
          c[j] = 0;
          continue;
        }
        const a = Math.abs(s);
        if (a > p) p = a;
      }
      const needJ = p > ceiling ? ceiling / p : 1;
      needRing[j % cap] = needJ;
      while (dqTail !== dqHead) {
        const lastPos = dqTail === 0 ? cap - 1 : dqTail - 1;
        if (needRing[dq[lastPos] % cap] < needJ) break;
        dqTail = lastPos;
      }
      dq[dqTail] = j;
      dqTail = dqTail + 1 === cap ? 0 : dqTail + 1;
    }
    const i = j - look;
    if (i >= 0 && i < frames) {
      while (dqHead !== dqTail && dq[dqHead] < i) {
        dqHead = dqHead + 1 === cap ? 0 : dqHead + 1;
      }
      const winMin = needRing[dq[dqHead] % cap];
      g = Math.min(winMin, 1 - (1 - g) * release);
      const slot = i % envCap;
      if (i > look) {
        acc -= envRing[slot];
        envRing[slot] = g;
        acc += g;
        // Periodically recompute running sum to avoid floating-point subtraction drift.
        if ((i & 65535) === 0) {
          let exact = 0;
          for (let k = 0; k < envCap; k++) exact += envRing[k];
          acc = exact;
        }
      } else {
        envRing[slot] = g;
        acc += g;
      }
      const gain = acc / Math.min(i + 1, look + 1);
      if (gain > 0) maxReduction = Math.max(maxReduction, -toDb(gain));
      if (envelope) envelope[i] *= gain;
      let peak = 0;
      for (const c of channels) {
        const s = c[i];
        if (!Number.isFinite(s)) {
          c[i] = 0;
          continue;
        }
        const scaled = s * gain;
        c[i] = Number.isFinite(scaled) ? scaled : Math.sign(s) * ceiling;
        const a = Math.abs(c[i]);
        if (a > peak) peak = a;
      }
      // Guard against residual overs from the release smoothing.
      if (peak > ceiling) {
        const correction = (ceiling / peak) * (1 - 1e-7);
        if (gain * correction > 0) maxReduction = Math.max(maxReduction, -toDb(gain * correction));
        if (envelope) envelope[i] *= correction;
        for (const c of channels) {
          const scaled = c[i] * correction;
          c[i] = Number.isFinite(scaled) ? scaled : Math.sign(c[i]) * ceiling;
        }
      }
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
