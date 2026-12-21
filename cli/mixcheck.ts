/**
 * `omnisynth mixcheck`: mix analysis an agent that cannot hear can act on.
 * Spectrogram and envelope measurements turned into findings with bar or
 * time ranges and fixes phrased in Strudel and mix terms.
 *
 * All numbers are deterministic. Thresholds are heuristics tuned on rendered
 * Strudel mixes; they flag what to look at, they are not a verdict.
 */
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { clampFiniteSample, integratedLoudness, round } from "./dsp.ts";
import { sanitizeCliText } from "../shared/sanitize.ts";
import { bandSurvival, phoneLinear, phoneProfile, type BandSurvival } from "./phone.ts";
import {
  BANDS,
  butterworth,
  fft,
  detectOnsets,
  filtered,
  formatHz,
  formatTime,
  loudnessStats,
  type LoudnessStats,
  mono,
  type Onset,
  perWindow,
  powDb,
  rmsEnvelope,
  runs,
  spanLabel,
  sparkline,
  spectralFrames,
  type SpectralFrames,
  THIRD_OCTAVES,
  thirdOctaveEdges,
  thirdOctaveLtas,
  tilt,
  type Tilt,
  windowGrid,
  type WindowGrid,
} from "./spectrum.ts";

export type Target = "phone" | "headphones" | "both";

/** Bumped whenever thresholds or score weights change, so scores from different runs are comparable only within one version. */
export const SCORING_VERSION = "mixcheck-3";

export interface AudioInput {
  name: string;
  path: string;
  channels: Float32Array[];
  sampleRate: number;
}

export interface MixcheckOptions {
  bpm?: number;
  meter?: [number, number];
  offset?: number;
  windowSec?: number;
  target?: Target;
  profile?: string;
  stems?: AudioInput[];
  /** Stem roles given by the user (name → role); overrides the guess. */
  roles?: Record<string, StemRole["role"]>;
  /** Fast repeated hits on one stem are intentional (ply/ratchets): do not report them as doubled transients. */
  allowRatchets?: boolean;
}

export type Severity = "high" | "medium" | "low";

export interface Finding {
  kind: string;
  severity: Severity;
  /** Larger = more important; findings are sorted by this. */
  weight: number;
  where?: string;
  start?: number;
  end?: number;
  message: string;
  fixes: string[];
  /** What the finding was measured on: "mix" (scored) or "stems: a, b" (diagnostic, not scored). */
  source: string;
}

export interface StemRole {
  name: string;
  role: "drums" | "bass" | "keys/pad" | "lead/high" | "texture";
  /** "auto" (a guess from the audio) or "given" (--role / manifest). */
  roleFrom: "auto" | "given";
  /** Median seconds for a hit to fall 15 dB (capped at 1): small = percussive. */
  decaySec: number;
  /** Spectral flatness 100 Hz–8 kHz (0 tonal … 1 noise). */
  flatness: number;
  bandShares: Record<string, number>;
  lufs: number;
  centroidHz: number;
}

export interface MaskingRun {
  a: string;
  b: string;
  from: number;
  to: number;
  where: string;
  start: number;
  end: number;
  loHz: number;
  hiHz: number;
  overlap: number;
  /** Which stem is louder in the shared range. */
  louder: string;
  /** Band ids involved. */
  bands: string[];
}

export interface FlamRun {
  /** "within <stem>" or "<a> vs <b>". */
  source: string;
  from: number;
  to: number;
  where: string;
  start: number;
  end: number;
  count: number;
  medianMs: number;
  /** Most common positions in the bar (16th steps, 0-based), when bars are known. */
  positions?: number[];
  /** For cross-stem flams: which stem is late. */
  late?: string;
}

export interface MixcheckReport {
  ok: true;
  file: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
  target: Target;
  profile: string;
  grid: { kind: "bars" | "seconds"; seconds: number; bpm?: number; meter?: [number, number]; offset: number; count: number };
  loudness: Omit<LoudnessStats, "shortTerm">;
  bandShares: Record<string, number>;
  bandTimeline: Array<{ index: number; start: number; end: number; bar?: number; db: Record<string, number> }>;
  tilt: Tilt;
  stereo: { correlation: number; monoLossDb: number; bands: Array<{ band: string; width: number; correlation: number; monoLossDb: number }> };
  lowEnd: { kickPunchDb: number | null; sustainedShare: number; buriedWindows: number[]; kickBassOverlap?: number; kickStem?: string; bassStem?: string };
  stems?: StemRole[];
  /** How well the stems sum to this mix (correlation, level of the sum vs the mix in dB). */
  stemsMatch?: { correlation: number; levelDb: number };
  masking?: MaskingRun[];
  flams: FlamRun[];
  phone?: { profile: string; bands: BandSurvival[]; energyKept: number; stems?: Array<{ name: string; kept: number; lostPct: number }>; bassHarmonics?: { supportDb: number; source: string; stemDb?: number; stem?: string }; kick?: { midRiseDb: number; highRiseDb: number; kickToMixDb?: number; reads: "both" | "click-only" | "body-only" | "lost" } };
  scores: { headphones?: number; phone?: number };
  scoringVersion: string;
  findings: Finding[];
}

// ---------------------------------------------------------------- helpers

export const MAX_STEMS = 64;
export const MAX_STEMS_MANIFEST_BYTES = 1024 * 1024;

function arrayMax(v: number[], fallback = -Infinity): number {
  let m = fallback;
  for (let i = 0; i < v.length; i++) if (v[i] > m) m = v[i];
  return m;
}

function readRegularManifestBounded(path: string, maxBytes: number): string {
  const flags =
    constants.O_RDONLY |
    (process.platform === "win32" ? 0 : (constants.O_NONBLOCK ?? 0)) |
    (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);
  let fd: number;
  try {
    fd = openSync(path, flags);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ELOOP" || code === "EMLINK") {
      throw new Error(`${basename(path)}: stems manifest symbolic links are not allowed`);
    }
    throw err;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${basename(path)}: stems manifest is not a regular file`);
    if (st.size > maxBytes) throw new Error(`${basename(path)}: stems manifest exceeds ${maxBytes} byte limit`);
    const chunks: Buffer[] = [];
    const buf = Buffer.allocUnsafe(Math.min(65536, maxBytes + 1));
    let total = 0;
    while (true) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) throw new Error(`${basename(path)}: stems manifest exceeds ${maxBytes} byte limit`);
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return Buffer.concat(chunks, total).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

const bandIndex = (id: string) => BANDS.findIndex((b) => b.id === id);

function median(v: number[]): number {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Fraction of an envelope's energy that is sustained: the running 150 ms minimum vs the envelope. */
function sustainedShare(env: Float32Array, stepMs: number): { share: number; floor: Float32Array } {
  const w = Math.max(1, Math.round(150 / stepMs));
  const floor = new Float32Array(env.length);
  // Sliding minimum over the trailing window (monotonic deque).
  const dq = new Int32Array(env.length);
  let h = 0;
  let t = 0;
  for (let i = 0; i < env.length; i++) {
    while (t > h && env[dq[t - 1]] >= env[i]) t--;
    dq[t++] = i;
    while (dq[h] <= i - w) h++;
    floor[i] = env[dq[h]];
  }
  let e = 0;
  let f = 0;
  for (let i = 0; i < env.length; i++) {
    e += env[i] * env[i];
    f += floor[i] * floor[i];
  }
  return { share: e > 0 ? f / e : 0, floor };
}

function bandShares(s: SpectralFrames): Record<string, number> {
  const tot = BANDS.map((_, k) => s.band.reduce((a, f) => a + f[k], 0));
  const sum = tot.reduce((a, b) => a + b, 0) || 1;
  return Object.fromEntries(BANDS.map((b, k) => [b.id, round(tot[k] / sum, 3)]));
}

function centroid(s: SpectralFrames): number {
  let num = 0;
  let den = 0;
  for (let k = 1; k < s.ltas.length; k++) {
    num += k * s.binHz * s.ltas[k];
    den += s.ltas[k];
  }
  return den > 0 ? Math.round(num / den) : 0;
}

/** Median time (ms) for a stem's hits to fall 15 dB below their attack peak: drums decay fast, keys and bass sustain. */
function medianDecayMs(x: Float32Array, sampleRate: number): number {
  const env = rmsEnvelope(x, sampleRate, 5, 10);
  const on = detectOnsets(x, sampleRate, { minRiseDb: 9, floorMs: 20, refractoryMs: 40, relMinDb: -30, winMs: 12 });
  const decays: number[] = [];
  for (let n = 0; n < on.length; n++) {
    const i = Math.round((on[n].t * 1000) / 5);
    const stop = n + 1 < on.length ? Math.round((on[n + 1].t * 1000) / 5) : env.length;
    let peak = 0;
    let pi = i;
    for (let q = i; q < Math.min(stop, i + 10); q++) if (env[q] > peak) [peak, pi] = [env[q], q];
    if (peak <= 0) continue;
    const thr = peak * Math.pow(10, -15 / 20);
    let q = pi;
    while (q < stop && env[q] > thr) q++;
    decays.push((q - pi) * 5);
  }
  return decays.length ? median(decays) : 1000;
}

/**
 * Share of low-band hits within ±1 semitone of the median pitch: a kick drum hits one pitch
 * every time, a bass line moves. Pitch per hit = the strongest 35–200 Hz peak of a 16384-point
 * FFT (2.9 Hz bins) over the first 340 ms of the hit.
 */
export const MAX_LOW_HIT_PITCH_FFTS_PER_STEM = 250;
const MAX_LOW_HIT_PITCH_FFTS_TOTAL = 2_000;
const MAX_CROSS_FLAM_ONSETS_PER_STEM = 4_000;
const MAX_CROSS_FLAM_PAIR_EVENTS = 64_000;

export function samePitchShare(x: Float32Array, sampleRate: number, fftBudget?: { remaining: number }): number {
  const maxHits = fftBudget ? Math.min(MAX_LOW_HIT_PITCH_FFTS_PER_STEM, Math.max(0, fftBudget.remaining)) : MAX_LOW_HIT_PITCH_FFTS_PER_STEM;
  if (maxHits < 6) return 0;
  const pitches = lowHitPitches(x, sampleRate, maxHits).map((h) => h.semitone);
  if (fftBudget) fftBudget.remaining = Math.max(0, fftBudget.remaining - pitches.length);
  if (pitches.length < 6) return 0;
  const m = median(pitches);
  return pitches.filter((p) => Math.abs(p - m) <= 1).length / pitches.length;
}

/** Low-band hits (< 200 Hz) with the pitch of each (semitones above A1 = 55 Hz). */
export function lowHitPitches(
  x: Float32Array,
  sampleRate: number,
  maxHits = MAX_LOW_HIT_PITCH_FFTS_PER_STEM,
): Array<{ t: number; semitone: number }> {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || x.length === 0) return [];
  const cap = Number.isFinite(maxHits) ? Math.max(0, Math.min(MAX_LOW_HIT_PITCH_FFTS_PER_STEM, Math.floor(maxHits))) : MAX_LOW_HIT_PITCH_FFTS_PER_STEM;
  if (cap === 0) return [];
  const low = filtered(x, butterworth("lowpass", 200, sampleRate, 4));
  const on = detectOnsets(low, sampleRate, { minRiseDb: 9, floorMs: 30, refractoryMs: 80, relMinDb: -24, winMs: 10 });
  const size = 16384;
  const binHz = sampleRate / size;
  const kLo = Math.max(1, Math.ceil(35 / binHz));
  const kHi = Math.min(size / 2 - 1, Math.floor(200 / binHz));
  if (kHi < kLo) return [];
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const pitches: Array<{ t: number; semitone: number }> = [];
  // Evenly sample up to `cap` hits across the track so long low-rate WAVs stay bounded without biasing toward the intro.
  const step = on.length > cap ? on.length / cap : 1;
  const count = Math.min(on.length, cap);
  for (let idx = 0; idx < count; idx++) {
    const o = on[Math.floor(idx * step)];
    const start = Math.round(o.t * sampleRate);
    const len = Math.min(size, Math.round(0.34 * sampleRate), x.length - start);
    if (len < sampleRate * 0.05) continue;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < len; i++) re[i] = low[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / len));
    fft(re, im);
    let kb = kLo;
    for (let k = kLo; k <= kHi; k++) if (re[k] ** 2 + im[k] ** 2 > re[kb] ** 2 + im[kb] ** 2) kb = k;
    pitches.push({ t: o.t, semitone: 12 * Math.log2((kb * binHz) / 55) });
  }
  return pitches;
}

function classify(
  name: string,
  channels: Float32Array[],
  sampleRate: number,
  spec: SpectralFrames,
  fftBudget?: { remaining: number },
): StemRole {
  const m = mono(channels);
  const shares = bandShares(spec);
  const flat = spec.flatness ?? spectralFrames([m], sampleRate, { flatness: true, skipBands: true }).flatness ?? 0;
  const c = centroid(spec);
  const lufs = round(integratedLoudness(channels, sampleRate));
  const low = shares.sub + shares.low;
  const decay = medianDecayMs(m, sampleRate);
  let role: StemRole["role"];
  if (shares.air + shares.presence > 0.6 && c > 4000) role = flat > 0.2 || decay < 60 ? "texture" : "lead/high";
  else if (flat > 0.02 || decay < 60) role = "drums";
  else if (low > 0.55) role = decay < 300 && samePitchShare(m, sampleRate, fftBudget) >= 0.8 ? "drums" : "bass";
  else if (c > 2500) role = "lead/high";
  else role = "keys/pad";
  return { name, role, roleFrom: "auto", decaySec: round(Math.min(1, decay / 1000), 3), flatness: round(flat, 3), bandShares: shares, lufs, centroidHz: c };
}

/** Positions (16th steps in the bar) that occur most often among onsets. */
function commonPositions(times: number[], grid: WindowGrid): number[] | undefined {
  if (grid.kind !== "bars" || !times.length) return undefined;
  const counts = new Map<number, number>();
  for (const t of times) {
    const rel = (t - grid.offset) / grid.seconds;
    const steps = stepsPerBar(grid.meter);
    const pos = Math.round((rel - Math.floor(rel)) * steps) % steps;
    counts.set(pos, (counts.get(pos) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const top = sorted[0][1];
  return sorted.filter(([, n]) => n >= Math.max(2, top * 0.5)).map(([p]) => p).sort((a, b) => a - b);
}

/** Sixteenth-note steps in one bar of a meter: 16 in 4/4, 12 in 3/4, 14 in 7/8. */
export function stepsPerBar(meter: [number, number] = [4, 4]): number {
  return Math.max(1, Math.round((meter[0] * 16) / meter[1]));
}

/** Step numbers (sixteenths from the downbeat) as counts: "beat 2", "2&", or "beat 3 +1/16" in non-quarter meters. */
export function positionsLabel(pos: number[] | undefined, meter: [number, number] = [4, 4]): string {
  if (!pos?.length) return "";
  // Sixteenths per counted beat (the meter's unit): 4 for x/4, 2 for x/8, 1 for x/16.
  const per = Math.max(1, Math.round(16 / meter[1]));
  const names = pos.map((p) => {
    const beat = Math.floor(p / per) + 1;
    const sub = p % per;
    if (sub === 0) return `beat ${beat}`;
    return per === 4 ? `${beat}${["", "e", "&", "a"][sub]}` : `beat ${beat} +${sub}/16`;
  });
  return names.length <= 4 ? `on ${names.join(", ")}` : `on ${names.slice(0, 4).join(", ")}…`;
}

function windowIndex(grid: WindowGrid, t: number): number {
  const i = Math.floor((t - grid.offset) / grid.seconds);
  return Math.max(0, Math.min(grid.windows.length - 1, i));
}

/** Group events (time, value) into runs of windows with at least `minPerWindow` events. */
function eventRuns(grid: WindowGrid, events: Array<{ t: number; ms: number }>, minPerWindow: number): Array<{ from: number; to: number; events: Array<{ t: number; ms: number }> }> {
  if (!grid.windows.length) return [];
  const per: Array<Array<{ t: number; ms: number }>> = grid.windows.map(() => []);
  for (const e of events) per[windowIndex(grid, e.t)].push(e);
  const flags = per.map((p) => p.length >= minPerWindow);
  // Bridge single-window gaps so a run is not split by one quiet bar.
  for (let i = 1; i < flags.length - 1; i++) if (!flags[i] && flags[i - 1] && flags[i + 1]) flags[i] = true;
  return runs(flags).map(([from, to]) => ({ from, to, events: per.slice(from, to + 1).flat() }));
}

// ---------------------------------------------------------------- flams

/** Doubled transients: second attacks 5–40 ms after the first, in one signal. */
function doubledTransients(x: Float32Array, sampleRate: number): Array<{ t: number; ms: number }> {
  // Attacks are sharpest above ~1.5 kHz; the low end smears them.
  const hp = filtered(x, butterworth("highpass", 1500, sampleRate, 4));
  const all = detectOnsets(hp, sampleRate, { jump: true, minRiseDb: 4, refractoryMs: 3, relMinDb: -30 });
  // Keep attacks within 18 dB of the loud hits around them (90th percentile within ±2 s), so
  // crackle, hiss and ghost texture under the drums cannot pass for flams.
  // `all` is sorted by `t` and `peakDb` is quantized to 0.1 dB by `detectOnsets()`, so maintain
  // the ±2 s sliding window in a 2-level 0.1 dB histogram (O(1) insert/remove/percentile, no splice DoS).
  const on: Onset[] = [];
  const DB_MIN_TENTHS = -1800; // -180.0 dB
  const DB_BINS = 2048; // -180.0 .. +24.7 dB in 0.1 dB steps (32 coarse blocks of 64)
  const fine = new Int32Array(DB_BINS);
  const coarse = new Int32Array(32);
  const toBin = (dbVal: number): number => {
    const b = Math.round(dbVal * 10) - DB_MIN_TENTHS;
    return b < 0 ? 0 : b >= DB_BINS ? DB_BINS - 1 : b;
  };
  let winCount = 0;
  let winLo = 0;
  let winHi = 0;
  for (let idx = 0; idx < all.length; idx++) {
    const o = all[idx];
    while (winHi < all.length && all[winHi].t - o.t <= 2) {
      const b = toBin(all[winHi].peakDb);
      fine[b]++;
      coarse[b >> 6]++;
      winCount++;
      winHi++;
    }
    while (winLo < winHi && o.t - all[winLo].t > 2) {
      const b = toBin(all[winLo].peakDb);
      fine[b]--;
      coarse[b >> 6]--;
      winCount--;
      winLo++;
    }
    if (winCount > 0) {
      let target = Math.floor(winCount * 0.9);
      let blk = 0;
      while (blk < 31 && target >= coarse[blk]) {
        target -= coarse[blk];
        blk++;
      }
      let bin = blk << 6;
      const endBin = Math.min(DB_BINS - 1, bin + 63);
      while (bin < endBin && target >= fine[bin]) {
        target -= fine[bin];
        bin++;
      }
      const p90Db = (bin + DB_MIN_TENTHS) / 10;
      if (o.peakDb >= p90Db - 18) on.push(o);
    }
  }
  const out: Array<{ t: number; ms: number }> = [];
  // A ratchet or roll (ply) is a chain of three or more evenly spaced hits; a flam is two.
  const gap = (i: number) => (i >= 1 && i < on.length ? (on[i].t - on[i - 1].t) * 1000 : Infinity);
  const even = (a: number, b: number) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 0.2 * Math.max(a, b);
  for (let i = 1; i < on.length; i++) {
    const ms = (on[i].t - on[i - 1].t) * 1000;
    if (even(ms, gap(i - 1)) || even(ms, gap(i + 1))) continue;
    // The second attack must be a real hit (a clear new rise, not far below the first), not ripple in a tail.
    if (ms >= 5 && ms <= 40 && on[i].riseDb >= 8 && on[i].peakDb > on[i - 1].peakDb - 12) out.push({ t: on[i - 1].t, ms: round(ms, 1) });
  }
  return out;
}

interface FlamCluster {
  from: number;
  to: number;
  events: Array<{ t: number; ms: number }>;
  positions?: number[];
}

/**
 * Two layers that flam do it the same way every time: same step in the bar, same gap.
 * With bars, group doubled attacks by 16th-step position and gap (±5 ms) and keep groups
 * that repeat at least 3 times; groups at different steps with a similar gap merge into
 * one finding. Without bars, fall back to windows with ≥ 2 events.
 */
function flamClusters(grid: WindowGrid, events: Array<{ t: number; ms: number }>): FlamCluster[] {
  if (!grid.windows.length || !events.length) return [];
  if (grid.kind !== "bars") return eventRuns(grid, events, 2).map((r) => ({ ...r }));
  const step = (t: number) => {
    const rel = (t - grid.offset) / grid.seconds;
    const steps = stepsPerBar(grid.meter);
    return Math.round((rel - Math.floor(rel)) * steps) % steps;
  };
  const groups = new Map<string, Array<{ t: number; ms: number }>>();
  for (const e of events) {
    // Signed: a cross-stem flam where A leads and one where B leads need opposite fixes.
    const key = `${step(e.t)}:${Math.round(e.ms / 10)}`;
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = [];
      groups.set(key, bucket);
    }
    bucket.push(e);
  }
  // A flam repeats: at least 3 times, in at least half the bars it spans, with a steady gap.
  const strong = [...groups.values()].filter((g) => {
    if (g.length < 3) return false;
    const span = windowIndex(grid, g[g.length - 1].t) - windowIndex(grid, g[0].t) + 1;
    const gaps = g.map((e) => Math.abs(e.ms));
    const m = median(gaps);
    return g.length / span >= 0.5 && median(gaps.map((v) => Math.abs(v - m))) <= 3;
  });
  // Merge groups that share a gap bucket and overlap in time.
  type FlamCluster = { events: Array<{ t: number; ms: number }>; lo: number; hi: number };
  const merged: FlamCluster[] = [];
  const byGap = new Map<number, FlamCluster[]>();
  for (const g of strong.sort((a, b) => a[0].t - b[0].t)) {
    const gap = Math.round(median(g.map((e) => e.ms)) / 10);
    let lo = Infinity;
    let hi = -Infinity;
    for (const e of g) {
      if (e.t < lo) lo = e.t;
      if (e.t > hi) hi = e.t;
    }
    const bucket = byGap.get(gap);
    let into: FlamCluster | undefined;
    if (bucket) {
      for (let i = 0; i < bucket.length; i++) {
        const c = bucket[i];
        if (c.lo <= hi + grid.seconds && c.hi >= lo - grid.seconds) {
          into = c;
          break;
        }
      }
    }
    if (into) {
      for (let k = 0; k < g.length; k++) into.events.push(g[k]);
      if (lo < into.lo) into.lo = lo;
      if (hi > into.hi) into.hi = hi;
    } else {
      const cluster: FlamCluster = { events: g.slice(), lo, hi };
      merged.push(cluster);
      if (bucket) bucket.push(cluster);
      else byGap.set(gap, [cluster]);
    }
  }
  // Many positions at once is texture (crackle, rolls), not two layers flamming.
  return merged.filter((c) => new Set(c.events.map((e) => step(e.t))).size <= 4).map((c) => {
    return { from: windowIndex(grid, c.lo), to: windowIndex(grid, c.hi), events: c.events.sort((a, b) => a.t - b.t), positions: [...new Set(c.events.map((e) => step(e.t)))].sort((a, b) => a - b) };
  });
}

function crossFlams(a: Onset[], b: Onset[]): Array<{ t: number; ms: number }> {
  const out: Array<{ t: number; ms: number }> = [];
  let j = 0;
  for (const o of a) {
    while (j < b.length - 1 && b[j + 1].t <= o.t) j++;
    let best: Onset | undefined;
    for (const c of [b[j], b[j + 1]]) if (c && (!best || Math.abs(c.t - o.t) < Math.abs(best.t - o.t))) best = c;
    if (!best) continue;
    const ms = (best.t - o.t) * 1000;
    if (Math.abs(ms) >= 5 && Math.abs(ms) <= 40) out.push({ t: Math.min(o.t, best.t), ms: round(ms, 1) });
  }
  return out;
}

// ---------------------------------------------------------------- masking

interface StemSpec {
  name: string;
  spec: SpectralFrames;
}

/**
 * Overlap is a Dice score of per-frame third-octave amplitudes: 100% = same level in the same
 * bands at the same time; two parts 6 dB apart score 67%; one sustaining under the other's
 * stabs scores 30–45%. 0.33 flags real clutter between pitched parts without flagging
 * every chord under a drum kit.
 */
const OVERLAP_FLAG = 0.33;
const MAX_MASKING_RUNS_ALL = 128;
const MAX_MASKING_RUNS_ELIGIBLE = 64;

function maskingPairWeight(roleA: StemRole["role"] | undefined, roleB: StemRole["role"] | undefined): number {
  return (roleA === "drums" || roleB === "drums" ? 0.6 : 1) * (roleA === "texture" || roleB === "texture" ? 0.3 : 1);
}

function maskingRunRank(run: MaskingRun, weight: number): number {
  return weight * run.overlap * Math.min(8, run.to - run.from + 1) * Math.log2(Math.max(2, run.hiHz / Math.max(1, run.loHz)));
}

function maskingRuns(stems: StemSpec[], grid: WindowGrid, roleByName?: Map<string, StemRole>): MaskingRun[] {
  if (!stems.length || !grid.windows.length) return [];
  const frameSec = stems[0].spec.size / stems[0].spec.sampleRate;
  const hop = stems[0].spec.hopSec;
  const nT = THIRD_OCTAVES.length;
  const nW = grid.windows.length;
  // Frame → window mapping, compacted to only active windows that contain >= 1 frame.
  const frames = Math.min(...stems.map((s) => s.spec.frames));
  const win = new Int32Array(frames).fill(-1);
  const winToDense = new Int32Array(nW).fill(-1);
  const activeWins: number[] = [];
  for (let f = 0; f < frames; f++) {
    const center = f * hop + frameSec / 2;
    const w = Math.floor((center - grid.offset) / grid.seconds);
    if (center >= grid.offset && w >= 0 && w < nW) {
      let d = winToDense[w];
      if (d < 0) {
        d = activeWins.length;
        winToDense[w] = d;
        activeWins.push(w);
      }
      win[f] = d;
    }
  }
  const nA = activeWins.length;
  if (nA === 0) return [];
  // Per active window × third octave: total stems power (for audibility) and linear -30 dB floor.
  const total = new Float64Array(nA * nT);
  // Precompute sqrt(power) once per stem so O(stems^2) pair loops avoid redundant Math.sqrt calls.
  const sqrtStems = stems.map((s) => {
    const flat = new Float64Array(frames * nT);
    const third = s.spec.third;
    for (let f = 0; f < frames; f++) {
      const d = win[f];
      const row = third[f];
      const fBase = f * nT;
      if (d >= 0) {
        const wBase = d * nT;
        for (let k = 0; k < nT; k++) {
          const p = row[k];
          total[wBase + k] += p;
          flat[fBase + k] = Math.sqrt(p);
        }
      }
    }
    return flat;
  });
  const winFloorLin = new Float64Array(nA);
  for (let d = 0; d < nA; d++) {
    const base = d * nT;
    let maxTot = 0;
    for (let k = 0; k < nT; k++) if (total[base + k] > maxTot) maxTot = total[base + k];
    // powDb(tot) < powDb(maxTot) - 30 <=> tot < maxTot * 1e-3 (in linear power).
    winFloorLin[d] = maxTot * 1e-3;
  }
  // Reuse flat per-pair scratch buffers sized to active windows only (O(activeWindows × 29)).
  const num = new Float64Array(nA * nT);
  const den = new Float64Array(nA * nT);
  const pa = new Float64Array(nA * nT);
  const pb = new Float64Array(nA * nT);
  // Retain bounded top-K runs (overall + finding-eligible) using a tracked floor so
  // 64-stem × fine-grid inputs short-circuit dominated runs before allocating objects/strings.
  type RankedRun = { run: MaskingRun; rank: number };
  type TopBucket = { items: RankedRun[]; cap: number; floor: number };
  const topAll: TopBucket = { items: [], cap: MAX_MASKING_RUNS_ALL, floor: -Infinity };
  const topEligible: TopBucket = { items: [], cap: MAX_MASKING_RUNS_ELIGIBLE, floor: -Infinity };
  const pushBounded = (bucket: TopBucket, item: RankedRun): void => {
    if (bucket.items.length >= bucket.cap && item.rank <= bucket.floor) return;
    bucket.items.push(item);
    if (bucket.items.length >= bucket.cap * 2) {
      bucket.items.sort((x, y) => y.rank - x.rank);
      bucket.items.length = bucket.cap;
      bucket.floor = bucket.items[bucket.cap - 1].rank;
    } else if (bucket.items.length === bucket.cap) {
      bucket.items.sort((x, y) => y.rank - x.rank);
      bucket.floor = bucket.items[bucket.cap - 1].rank;
    }
  };
  const bandOfThird = new Int8Array(nT);
  const thirdLo = new Float64Array(nT);
  const thirdHi = new Float64Array(nT);
  for (let k = 0; k < nT; k++) {
    const c = THIRD_OCTAVES[k];
    bandOfThird[k] = BANDS.findIndex((b) => c >= b.lo && c < b.hi);
    const [lo, hi] = thirdOctaveEdges(c);
    thirdLo[k] = lo;
    thirdHi[k] = hi;
  }
  const bandThirds: number[][] = [];
  for (let bi = 1; bi <= 4; bi++) {
    const ks: number[] = [];
    for (let k = 0; k < nT; k++) if (bandOfThird[k] === bi) ks.push(k);
    bandThirds.push(ks);
  }
  const mixBandIds = [BANDS[1].id, BANDS[2].id, BANDS[3].id, BANDS[4].id];
  // Per-active-window 4-bit band mask + hoisted per-run scratch buffers (zero per-pair nW scans or per-run heap churn).
  const denseMask = new Uint8Array(nA);
  const per = new Float64Array(nT);
  const dsum = new Float64Array(nT);
  const strongKs = new Int32Array(nT);
  for (let i = 0; i < stems.length; i++) {
    const roleA = roleByName?.get(stems[i].name)?.role;
    for (let j = i + 1; j < stems.length; j++) {
      const A = stems[i].spec.third;
      const B = stems[j].spec.third;
      const sA = sqrtStems[i];
      const sB = sqrtStems[j];
      const weight = maskingPairWeight(roleA, roleByName?.get(stems[j].name)?.role);
      num.fill(0);
      den.fill(0);
      pa.fill(0);
      pb.fill(0);
      for (let f = 0; f < frames; f++) {
        const d = win[f];
        if (d < 0) continue;
        const wBase = d * nT;
        const fBase = f * nT;
        const aRow = A[f];
        const bRow = B[f];
        for (let k = 0; k < nT; k++) {
          const idx = wBase + k;
          const a = sA[fBase + k];
          const b = sB[fBase + k];
          num[idx] += a < b ? a : b;
          den[idx] += (a + b) * 0.5;
          pa[idx] += aRow[k];
          pb[idx] += bRow[k];
        }
      }
      // Flag active windows where any of the mix bands 60 Hz–5 kHz has >= OVERLAP_FLAG overlap.
      let anyFlagged = false;
      for (let d = 0; d < nA; d++) {
        const dBase = d * nT;
        const floorLin = winFloorLin[d];
        let mask = 0;
        for (let bIdx = 0; bIdx < 4; bIdx++) {
          const ks = bandThirds[bIdx];
          let n = 0;
          let dvSum = 0;
          for (let q = 0; q < ks.length; q++) {
            const idx = dBase + ks[q];
            const dv = den[idx];
            if (dv <= 0) continue;
            const tot = total[idx];
            if (tot > 0 && tot >= floorLin && pa[idx] + pb[idx] >= tot * 1e-2) {
              n += num[idx];
            }
            dvSum += dv;
          }
          if (dvSum > 0 && n / dvSum >= OVERLAP_FLAG) {
            mask |= 1 << bIdx;
          }
        }
        denseMask[d] = mask;
        if (mask !== 0) anyFlagged = true;
      }
      if (!anyFlagged) continue;
      // Walk contiguous flagged runs directly in dense active-window index space (O(nA), not O(nW)).
      let dStart = 0;
      while (dStart < nA) {
        if (denseMask[dStart] === 0) {
          dStart++;
          continue;
        }
        let dEnd = dStart;
        let runBandMask = denseMask[dStart];
        while (dEnd + 1 < nA && denseMask[dEnd + 1] !== 0 && activeWins[dEnd + 1] === activeWins[dEnd] + 1) {
          dEnd++;
          runBandMask |= denseMask[dEnd];
        }
        const from = activeWins[dStart];
        const to = activeWins[dEnd];
        // Over the run: overlap per third octave, then the contiguous range of strong cells.
        per.fill(0);
        dsum.fill(0);
        for (let d = dStart; d <= dEnd; d++) {
          const dBase = d * nT;
          const floorLin = winFloorLin[d];
          for (let k = 0; k < nT; k++) {
            const idx = dBase + k;
            const dv = den[idx];
            if (dv <= 0) continue;
            const tot = total[idx];
            if (tot > 0 && tot >= floorLin && pa[idx] + pb[idx] >= tot * 1e-2) {
              per[k] += num[idx];
            }
            dsum[k] += dv;
          }
        }
        let ksLen = 0;
        for (let k = 0; k < nT; k++) {
          if (bandOfThird[k] >= 1 && bandOfThird[k] <= 4 && dsum[k] > 0 && per[k] / dsum[k] >= OVERLAP_FLAG - 0.05) {
            strongKs[ksLen++] = k;
          }
        }
        if (ksLen > 0) {
          // Largest contiguous block (allow one gap).
          let best0 = strongKs[0];
          let best1 = strongKs[0];
          let cur0 = strongKs[0];
          let cur1 = strongKs[0];
          for (let q = 1; q < ksLen; q++) {
            const kq = strongKs[q];
            if (kq - cur1 <= 2) cur1 = kq;
            else {
              cur0 = kq;
              cur1 = kq;
            }
            if (cur1 - cur0 > best1 - best0) {
              best0 = cur0;
              best1 = cur1;
            }
          }
          let n = 0;
          let dvSum = 0;
          for (let k = best0; k <= best1; k++) {
            n += per[k];
            dvSum += dsum[k];
          }
          const loHz = Math.round(thirdLo[best0]);
          const hiHz = Math.round(thirdHi[best1]);
          const overlap = round(dvSum > 0 ? n / dvSum : 0, 2);
          const rank = weight * overlap * Math.min(8, to - from + 1) * Math.log2(Math.max(2, hiHz / Math.max(1, loHz)));
          const isEligible = weight === 1 || overlap >= 0.5;
          const keepInAll = topAll.items.length < topAll.cap || rank > topAll.floor;
          const keepInEligible = isEligible && (topEligible.items.length < topEligible.cap || rank > topEligible.floor);
          if (keepInAll || keepInEligible) {
            let ea = 0;
            let eb = 0;
            for (let k = best0; k <= best1; k++) {
              for (let d = dStart; d <= dEnd; d++) {
                const idx = d * nT + k;
                ea += pa[idx];
                eb += pb[idx];
              }
            }
            const bands: string[] = [];
            for (let bIdx = 0; bIdx < 4; bIdx++) {
              if (runBandMask & (1 << bIdx)) bands.push(mixBandIds[bIdx]);
            }
            const run: MaskingRun = {
              a: stems[i].name,
              b: stems[j].name,
              from,
              to,
              where: spanLabel(grid, from, to),
              start: grid.windows[from].start,
              end: grid.windows[to].end,
              loHz,
              hiHz,
              overlap,
              louder: ea >= eb ? stems[i].name : stems[j].name,
              bands,
            };
            const item: RankedRun = { run, rank };
            if (keepInAll) pushBounded(topAll, item);
            if (keepInEligible) pushBounded(topEligible, item);
          }
        }
        dStart = dEnd + 1;
      }
    }
  }
  topAll.items.sort((x, y) => y.rank - x.rank);
  if (topAll.items.length > MAX_MASKING_RUNS_ALL) topAll.items.length = MAX_MASKING_RUNS_ALL;
  topEligible.items.sort((x, y) => y.rank - x.rank);
  if (topEligible.items.length > MAX_MASKING_RUNS_ELIGIBLE) topEligible.items.length = MAX_MASKING_RUNS_ELIGIBLE;
  const seen = new Set<MaskingRun>();
  const merged: RankedRun[] = [];
  for (const item of topAll.items) {
    if (!seen.has(item.run)) {
      seen.add(item.run);
      merged.push(item);
    }
  }
  for (const item of topEligible.items) {
    if (!seen.has(item.run)) {
      seen.add(item.run);
      merged.push(item);
    }
  }
  merged.sort((x, y) => y.rank - x.rank);
  return merged.map((item) => item.run);
}

/**
 * How well a bass line survives a phone through its harmonics: per frame, find the bass
 * fundamental (strongest peak in 40–150 Hz) and sum the energy at its 2nd–8th harmonics
 * that fall in 280 Hz–1.2 kHz, relative to the fundamental (dB, median over frames where
 * the bass plays). Above about -12 dB the ear infers the missing fundamental on a phone.
 * On a full mix, chords that share the bass's notes inflate this; a bass stem is exact.
 */
export function bassHarmonicSupport(x: Float32Array, sampleRate: number): number | null {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || x.length === 0) return null;
  let energy: Float64Array | null = null;
  let ratio: Float64Array | null = null;
  let validRange = true;
  let maxE = 0;
  let lo = 1;
  let hi = 0;
  let totalFrames = 0;
  spectralFrames([x], sampleRate, {
    skipBands: true,
    onFrame(f, c, binHz, count) {
      if (f === 0) {
        totalFrames = count;
        lo = Math.max(1, Math.ceil(40 / binHz));
        hi = Math.min(c.length - 1, Math.floor(150 / binHz));
        if (hi < lo) {
          validRange = false;
          return;
        }
        energy = new Float64Array(count);
        ratio = new Float64Array(count).fill(Number.NaN);
      }
      if (!validRange || !energy || !ratio) return;
      let e = 0;
      let kb = lo;
      for (let k = lo; k <= hi; k++) {
        const v = c[k];
        e += v;
        if (v > c[kb]) kb = k;
      }
      energy[f] = e;
      if (e > maxE) maxE = e;
      const a = c[kb - 1] ?? 0;
      const b = c[kb];
      const d = c[kb + 1] ?? 0;
      const den = a - 2 * b + d;
      const f0 = (kb + (den < 0 ? (0.5 * (a - d)) / den : 0)) * binHz;
      const fund = a + b + d;
      if (fund <= 0) return;
      let harm = 0;
      for (let n = 2; n <= 8; n++) {
        const hz = n * f0;
        if (hz < 280 || hz > 1200) continue;
        const k = Math.round(hz / binHz);
        if (k < 0 || k >= c.length) continue;
        harm += Math.max(c[k - 1] ?? 0, c[k] ?? 0, c[k + 1] ?? 0);
      }
      // Floor at -60 dB: no harmonics at all is "none", not a log of zero.
      ratio[f] = Math.max(-60, 10 * Math.log10(Math.max(harm, 1e-20) / fund));
    },
  });
  if (!validRange || !energy || !ratio || maxE <= 0) return null;
  const threshold = maxE * 1e-3;
  const vals: number[] = [];
  for (let f = 0; f < totalFrames; f++) {
    if (energy[f] >= threshold && Number.isFinite(ratio[f])) vals.push(ratio[f]);
  }
  return vals.length >= 10 ? round(median(vals), 1) : null;
}

// ---------------------------------------------------------------- the report

export function mixcheck(mix: AudioInput, opts: MixcheckOptions = {}): MixcheckReport {
  const sr = mix.sampleRate;
  if (!Number.isFinite(sr) || sr <= 0) throw new Error(`mixcheck: invalid sample rate ${sr}`);
  const channels = mix.channels;
  const frames = channels[0]?.length ?? 0;
  const duration = frames / sr;
  const target = opts.target ?? "both";
  const profileId = opts.profile ?? "iphone";
  const grid = windowGrid(duration, { bpm: opts.bpm, meter: opts.meter, windowSec: opts.windowSec, offset: opts.offset });
  const findings: Finding[] = [];
  const add = (f: Omit<Finding, "source"> & { source?: string }) => findings.push({ ...f, source: f.source ?? "mix" });
  const fmtSpan = (from: number, to: number) => spanLabel(grid, from, to);

  // Loudness and dynamics.
  const { shortTerm: _st, ...loud } = loudnessStats(channels, sr);
  void _st;

  // Spectrum: stereo frames for the mix.
  const spec = spectralFrames(channels, sr, { stereo: true });
  const frameSec = spec.size / sr;
  const shares = bandShares(spec);
  const winBands = perWindow(spec.band, spec.hopSec, frameSec, grid);
  const bandTimeline = grid.windows.map((w, i) => ({ index: w.index, start: w.start, end: w.end, ...(w.bar ? { bar: w.bar } : {}), db: Object.fromEntries(BANDS.map((b, k) => [b.id, round(powDb(winBands[i][k]), 1)])) }));
  const ltas = thirdOctaveLtas(spec);
  const t = tilt(ltas);

  // Stereo and mono compatibility per band.
  const stereoBands = BANDS.map((b, k) => {
    let l = 0;
    let r = 0;
    let x = 0;
    for (let f = 0; f < spec.frames; f++) {
      l += spec.ll?.[f][k] ?? 0;
      r += spec.rr?.[f][k] ?? 0;
      x += spec.lr?.[f][k] ?? 0;
    }
    const mid = (l + r + 2 * x) / 4;
    const side = (l + r - 2 * x) / 4;
    const avg = (l + r) / 2;
    return { band: b.id, width: round(mid + side > 0 ? side / (mid + side) : 0, 2), correlation: round(l > 0 && r > 0 ? x / Math.sqrt(l * r) : 1, 2), monoLossDb: round(avg > 0 ? powDb(mid) - powDb(avg) : 0, 1) };
  });
  let corr = 1;
  let monoLoss = 0;
  if (channels.length > 1) {
    let lr = 0;
    let ll = 0;
    let rr = 0;
    const [L, R] = channels;
    for (let i = 0; i < frames; i++) {
      lr += L[i] * R[i];
      ll += L[i] * L[i];
      rr += R[i] * R[i];
    }
    corr = ll > 0 && rr > 0 ? lr / Math.sqrt(ll * rr) : 1;
    const midP = (ll + rr + 2 * lr) / 4;
    monoLoss = ll + rr > 0 ? powDb(midP) - powDb((ll + rr) / 2) : 0;
  }
  const stereo = { correlation: round(corr, 2), monoLossDb: round(monoLoss, 1), bands: stereoBands };

  // Low end: kick vs sustained bass in the mix (40–160 Hz).
  const m = mono(channels);
  const lowSig = filtered(m, [...butterworth("lowpass", 160, sr, 4), ...butterworth("highpass", 35, sr, 2)]);
  const lowEnv = rmsEnvelope(lowSig, sr, 5, 10);
  const { share: lowSustained, floor: lowFloor } = sustainedShare(lowEnv, 5);
  const lowOnsets = detectOnsets(lowSig, sr, { minRiseDb: 6, floorMs: 30, refractoryMs: 80, relMinDb: -24, winMs: 10 });
  const punches = lowOnsets.map((o) => {
    const i = Math.min(lowEnv.length - 1, Math.round((o.t * 1000) / 5));
    let peak = 0;
    for (let k = i; k < Math.min(lowEnv.length, i + 8); k++) peak = Math.max(peak, lowEnv[k]);
    const fl = lowFloor[Math.max(0, i - 1)] || 1e-9;
    return { t: o.t, db: 20 * Math.log10(peak / fl) };
  });
  const kickPunch = punches.length >= 4 ? round(median(punches.map((p) => p.db)), 1) : null;
  // Per window: punch and sustained share.
  const buried: number[] = [];
  let punchIdx = 0;
  const lowWindowStats = grid.windows.map((w) => {
    while (punchIdx < punches.length && punches[punchIdx].t < w.start) punchIdx++;
    const ps: number[] = [];
    for (let k = punchIdx; k < punches.length && punches[k].t < w.end; k++) ps.push(punches[k].db);
    const a = Math.max(0, Math.floor((w.start * 1000) / 5));
    const b = Math.min(lowEnv.length, Math.floor((w.end * 1000) / 5));
    let e = 0;
    let f = 0;
    for (let i = a; i < b; i++) {
      e += lowEnv[i] ** 2;
      f += lowFloor[i] ** 2;
    }
    return { punch: ps.length ? median(ps) : null, sustained: e > 0 ? f / e : 0, energy: e };
  });
  const maxLowE = arrayMax(lowWindowStats.map((s) => s.energy), 1e-20);
  lowWindowStats.forEach((s, i) => {
    if (s.punch !== null && s.punch < 6 && s.sustained > 0.45 && s.energy > maxLowE * 0.05) buried.push(i);
  });
  const lowEnd: MixcheckReport["lowEnd"] = { kickPunchDb: kickPunch, sustainedShare: round(lowSustained, 2), buriedWindows: buried.map((i) => grid.windows[i].index) };

  // Stems.
  let roles: StemRole[] | undefined;
  let masking: MaskingRun[] | undefined;
  const stemSpecs: StemSpec[] = [];
  const flams: FlamRun[] = [];
  let stemsMatch: { correlation: number; levelDb: number } | undefined;
  const rawStems = opts.stems ?? [];
  if (rawStems.length > MAX_STEMS) throw new Error(`mixcheck: too many stems (${rawStems.length}; maximum ${MAX_STEMS})`);
  const stems = rawStems.map((s) => {
    if (s.sampleRate !== sr) throw new Error(`stem ${s.name} is ${s.sampleRate} Hz but the mix is ${sr} Hz; render stems and mix at the same rate`);
    const n = Math.min(frames, s.channels[0]?.length ?? 0);
    return { ...s, channels: s.channels.map((c) => c.subarray(0, n)) };
  });
  if (stems.length) {
    roles = [];
    const lowHitFftBudget = { remaining: MAX_LOW_HIT_PITCH_FFTS_TOTAL };
    for (const s of stems) {
      const sp = spectralFrames([mono(s.channels)], sr, { flatness: true });
      stemSpecs.push({ name: s.name, spec: sp });
      const given = opts.roles && Object.hasOwn(opts.roles, s.name) ? opts.roles[s.name] : undefined;
      const r = classify(s.name, s.channels, sr, sp, lowHitFftBudget);
      roles.push(given ? { ...r, role: given, roleFrom: "given" } : r);
    }
    // Stems that no longer sum to this mix (mastered, re-rendered or edited since) make stem
    // findings unreliable: the mix stays authoritative and the report says so.
    const sum = channels.map((c, ch) => {
      const out = new Float32Array(c.length);
      for (const st of stems) {
        const src = st.channels[ch] ?? st.channels[0];
        for (let i = 0; i < src.length && i < out.length; i += 4) {
          out[i] = clampFiniteSample(out[i] + clampFiniteSample(src[i]));
        }
      }
      return out;
    });
    let xy = 0;
    let xx = 0;
    let yy = 0;
    for (let ch = 0; ch < channels.length; ch++) {
      const a = channels[ch];
      const b = sum[ch];
      for (let i = 0; i < a.length; i += 4) {
        const av = clampFiniteSample(a[i]);
        const bv = clampFiniteSample(b[i]);
        xy += av * bv;
        xx += av * av;
        yy += bv * bv;
      }
    }
    const corr = xx > 0 && yy > 0 && Number.isFinite(xy) && Number.isFinite(xx) && Number.isFinite(yy) ? xy / Math.sqrt(xx * yy) : 0;
    const levelRatio = Number.isFinite(yy) && Number.isFinite(xx) ? Math.max(1e-20, yy) / Math.max(1e-20, xx) : 1;
    stemsMatch = { correlation: round(Number.isFinite(corr) ? corr : 0, 3), levelDb: round(10 * Math.log10(levelRatio), 1) };
  }
  const roleByName = new Map<string, StemRole>();
  if (roles) {
    for (const r of roles) roleByName.set(r.name, r);
    // Ignore stems that are essentially silent.
    const audible = stemSpecs.filter((_, i) => Number.isFinite(roles![i].lufs) && roles![i].lufs > -60);
    masking = audible.length > 1 ? maskingRuns(audible, grid, roleByName) : [];
  }
  const roleOf = (name: string) => roleByName.get(name)?.role;
  const nameRole = (name: string) => {
    const r = roleByName.get(name);
    return r ? `${name} (${r.role}${r.roleFrom === "auto" ? "?" : ""})` : name;
  };
  const stemSource = (...names: string[]) => `stems: ${names.join(", ")}`;

  // Kick/bass with stems: kicks from drum stems with real low end; bass from bass stems.
  if (roles) {
    const kickStem = roles.filter((r) => r.role === "drums" && r.bandShares.sub + r.bandShares.low > 0.15).sort((a, b) => b.bandShares.low - a.bandShares.low)[0];
    const bassStem = roles.filter((r) => r.role === "bass").sort((a, b) => b.lufs - a.lufs)[0] ?? roles.filter((r) => r.name !== kickStem?.name && r.bandShares.sub + r.bandShares.low > 0.4)[0];
    if (kickStem && bassStem) {
      const k = stems.find((s) => s.name === kickStem.name)!;
      const b = stems.find((s) => s.name === bassStem.name)!;
      const lp = [...butterworth("lowpass", 160, sr, 4), ...butterworth("highpass", 35, sr, 2)];
      const kl = filtered(mono(k.channels), lp);
      const bl = filtered(mono(b.channels), lp);
      const kOn = detectOnsets(kl, sr, { minRiseDb: 9, floorMs: 30, refractoryMs: 100, relMinDb: -20, winMs: 10 });
      const kEnv = rmsEnvelope(kl, sr, 5, 20);
      const bEnv = rmsEnvelope(bl, sr, 5, 20);
      let conflict = 0;
      const conflictTimes: number[] = [];
      for (const o of kOn) {
        const i = Math.round((o.t * 1000) / 5);
        let kp = 0;
        let bp = 0;
        for (let q = i; q < Math.min(kEnv.length, i + 16); q++) {
          kp = Math.max(kp, kEnv[q]);
          bp = Math.max(bp, bEnv[q] ?? 0);
        }
        if (kp > 0 && bp > 0 && 20 * Math.log10(bp / kp) > -6) {
          conflict++;
          conflictTimes.push(o.t);
        }
      }
      lowEnd.kickStem = kickStem.name;
      lowEnd.bassStem = bassStem.name;
      lowEnd.kickBassOverlap = kOn.length ? round(conflict / kOn.length, 2) : 0;
      if (kOn.length >= 4 && conflict / kOn.length >= 0.4) {
        const r = eventRuns(grid, conflictTimes.map((t) => ({ t, ms: 0 })), 1);
        const longest = r.sort((x, y) => y.to - y.from - (x.to - x.from))[0];
        // The mix decides how bad it is: ducking, mastering and the other parts all act there.
        const mixPunch = kickPunch;
        add({
          kind: "kick-bass",
          source: stemSource(kickStem.name, bassStem.name),
          severity: mixPunch === null ? "medium" : mixPunch < 6 ? "high" : mixPunch < 9 ? "medium" : "low",
          weight: 70 * (conflict / kOn.length),
          where: longest ? fmtSpan(longest.from, longest.to) : undefined,
          start: longest ? grid.windows[longest.from].start : undefined,
          end: longest ? grid.windows[longest.to].end : undefined,
          message: `kick/bass conflict: on ${Math.round((conflict / kOn.length) * 100)}% of kicks in ${kickStem.name}, ${bassStem.name} is within 6 dB of the kick in 35–160 Hz; ${mixPunch === null ? "; the full mix has too few clear kicks to measure the kick's punch there" : `; in the full mix the kick rises ${mixPunch} dB over the sustained low end (${mixPunch < 6 ? "buried" : mixPunch < 9 ? "thin" : "fine, so this is minor"})`}`,
          fixes: [`shorten the bass notes so they stop before the next kick: .release(0.1) or .legato(0.6) on ${bassStem.name}`, `duck the bass under the kick: put the bass on its own orbit and add .duckorbit(<bass orbit>).duckdepth(0.6).duckattack(0.15) to the kick`, `or split the range: .hpf(70) on the bass and let the kick own the sub, or .lpf(90) on the kick's sub and keep the bass at 80–160 Hz`],
        });
      }
    }
  }
  if (kickPunch !== null && buried.length >= Math.max(2, grid.windows.length * 0.2)) {
    const buriedSet = new Set(buried);
    const r = runs(grid.windows.map((_, i) => buriedSet.has(i)));
    const longest = r.sort((x, y) => y[1] - y[0] - (x[1] - x[0]))[0];
    add({
      kind: "kick-bass",
      severity: "medium",
      weight: 45,
      where: fmtSpan(longest[0], longest[1]),
      start: grid.windows[longest[0]].start,
      end: grid.windows[longest[1]].end,
        message: `kick buried in sustained low end: below 160 Hz the kick rises only ${round(median(Array.from({ length: longest[1] - longest[0] + 1 }, (_, offset) => lowWindowStats[longest[0] + offset].punch ?? 0)), 1)} dB over the sustained bass (want ≥ 6 dB); ${Math.round(lowSustained * 100)}% of the low end is sustained`,
      fixes: ["shorten the bass releases (.release(0.1) or .legato(0.6)) so the low end breathes between kicks", "duck the bass with the kick (.duckorbit on the kick, bass on its own orbit)"],
    });
  }

  // Masking findings.
  // Pitched parts colliding matter more than a chord under a drum kit (that overlap is normal).
  const pairWeight = (run: MaskingRun) => maskingPairWeight(roleOf(run.a), roleOf(run.b));
  const rank = (run: MaskingRun) => maskingRunRank(run, pairWeight(run));
  masking?.sort((x, y) => rank(y) - rank(x));
  for (const run of (masking ?? []).filter((r) => pairWeight(r) === 1 || r.overlap >= 0.5).slice(0, 6)) {
    const len = run.to - run.from + 1;
    if (len < 2 || run.hiHz / run.loHz < 2) continue;
    const quieter = run.louder === run.a ? run.b : run.a;
    const ra = roleOf(run.a);
    const rb = roleOf(run.b);
    const mid = Math.sqrt(run.loHz * run.hiHz);
    const lowRange = run.hiHz <= 500;
    const fixes: string[] = [];
    if (lowRange) {
      const notBass = [run.a, run.b].find((n) => roleOf(n) !== "bass" && roleOf(n) !== "drums") ?? quieter;
      fixes.push(`hpf ${notBass} at ${Math.round(Math.max(150, run.hiHz * 0.8) / 10) * 10} Hz (.hpf(${Math.round(Math.max(150, run.hiHz * 0.8) / 10) * 10})) so the bass and kick own the low end`);
    } else if (ra === "bass" || rb === "bass") {
      const other = ra === "bass" ? run.b : run.a;
      const bass = ra === "bass" ? run.a : run.b;
      const hz = Math.round(Math.min(300, Math.max(150, run.loHz * 1.5)) / 10) * 10;
      fixes.push(`hpf ${other} at ${hz} Hz (.hpf(${hz})) so ${bass} owns the low end`);
      fixes.push(`voice ${other}'s chords higher (fewer notes below C4), or shorten ${bass}'s notes there (.legato(0.6))`);
    } else {
      const lowFirst = (roleByName.get(run.a)?.centroidHz ?? 0) <= (roleByName.get(run.b)?.centroidHz ?? 0) ? [run.a, run.b] : [run.b, run.a];
      fixes.push(`split the range: .lpf(${Math.round(mid / 50) * 50}) on ${lowFirst[0]} and .hpf(${Math.round(mid / 50) * 50}) on ${lowFirst[1]}, or move ${quieter} up an octave (.add(note(12)) / .transpose(12))`);
      fixes.push(`thin the arrangement there: give one part rests or longer notes in ${grid.kind === "bars" ? `cycles ${grid.windows[run.from].index}–${grid.windows[run.to].index}` : "that span"} (.mask(...)/.struct(...)) so they take turns`);
      if (ra !== "drums" && rb !== "drums") fixes.push(`hpf the lower-priority part at 200 Hz (.hpf(200)) to clear its low-mid weight`);
    }
    add({
      kind: "masking",
      source: stemSource(run.a, run.b),
      severity: pairWeight(run) === 1 && run.overlap >= 0.35 && len >= 3 ? "high" : "medium",
      weight: (40 + 40 * run.overlap + Math.min(20, len * 2)) * (0.5 + pairWeight(run) / 2),
      where: run.where,
      start: run.start,
      end: run.end,
      message: `${run.where}: ${nameRole(run.a)} and ${nameRole(run.b)} overlap ${Math.round(run.overlap * 100)}% in ${formatHz(run.loHz)}–${formatHz(run.hiHz)} (${run.louder} is louder, ${quieter} gets masked)`,
      fixes,
    });
  }

  // Flams and doubled transients.
  // Flams only matter on percussive parts loud enough to hear; crackle and noise are impulsive by design.
  const loudest = arrayMax((roles ?? []).map((r) => (Number.isFinite(r.lufs) ? r.lufs : -200)));
  const drumIdx = stems.map((_, i) => i).filter((i) => roles?.[i].role === "drums" && roles[i].lufs > loudest - 18);
  // The mix is always checked (scored); drum stems add a per-part diagnosis.
  const flamSources: Array<{ name: string; x: Float32Array }> = opts.allowRatchets ? [] : [{ name: "the mix", x: m }, ...drumIdx.map((i) => ({ name: stems[i].name, x: mono(stems[i].channels) }))];
  for (const src of flamSources) {
    const ev = doubledTransients(src.x, sr);
    for (const r of flamClusters(grid, ev)) {
      const count = r.events.length;
      const ms = median(r.events.map((e) => e.ms));
      const pos = r.positions ?? commonPositions(r.events.map((e) => e.t), grid);
      flams.push({ source: `within ${src.name}`, from: r.from, to: r.to, where: fmtSpan(r.from, r.to), start: grid.windows[r.from].start, end: grid.windows[r.to].end, count, medianMs: round(ms, 1), positions: pos });
    }
  }
  if (drumIdx.length > 1) {
    // Cross-stem flams between percussive stems (sample attack shapes make keys vs drums unreliable).
    const hp = butterworth("highpass", 150, sr, 2);
    const on = new Map(
      drumIdx.map((i) => {
        const detected = detectOnsets(filtered(mono(stems[i].channels), hp), sr, { minRiseDb: 15, refractoryMs: 30, relMinDb: -24 });
        const sampled = detected.length > MAX_CROSS_FLAM_ONSETS_PER_STEM
          ? Array.from({ length: MAX_CROSS_FLAM_ONSETS_PER_STEM }, (_, n) => detected[Math.floor(n * (detected.length - 1) / (MAX_CROSS_FLAM_ONSETS_PER_STEM - 1))]!)
          : detected;
        return [i, sampled] as const;
      }),
    );
    let pairEventsBudget = MAX_CROSS_FLAM_PAIR_EVENTS;
    outer: for (const i of drumIdx) {
      for (const j of drumIdx) {
        if (j <= i) continue;
        if (pairEventsBudget <= 0) break outer;
        const oi = on.get(i)!;
        const oj = on.get(j)!;
        if (oi.length < 4 || oj.length < 4) continue;
        const ev = crossFlams(oi, oj);
        pairEventsBudget -= Math.max(1, ev.length);
        for (const r of flamClusters(grid, ev)) {
          const medMs = median(r.events.map((e) => e.ms));
          const late = medMs > 0 ? stems[j].name : stems[i].name;
          flams.push({ source: `${stems[i].name} vs ${stems[j].name}`, from: r.from, to: r.to, where: fmtSpan(r.from, r.to), start: grid.windows[r.from].start, end: grid.windows[r.to].end, count: r.events.length, medianMs: round(Math.abs(medMs), 1), positions: r.positions ?? commonPositions(r.events.map((e) => e.t), grid), late });
        }
      }
    }
  }
  const cps = grid.kind === "bars" ? 1 / grid.seconds : undefined;
  for (const f of flams.sort((a, b) => b.count - a.count).slice(0, 6)) {
    const bars = f.to - f.from + 1;
    const rate = f.count / bars;
    if (f.count < 3) continue;
    const shift = cps ? round((f.medianMs / 1000) * cps, 4) : undefined;
    const within = f.source.startsWith("within ");
    add({
      kind: "flam",
      source: f.source === "within the mix" ? "mix" : stemSource(...f.source.replace(/^within /, "").split(" vs ")),
      severity: rate >= 2 && bars >= 2 ? "high" : "medium",
      weight: 45 + Math.min(35, rate * 8) + Math.min(10, bars),
      where: f.where,
      start: f.start,
      end: f.end,
      message: within
        ? `${f.where}: doubled transients ${f.source}: ${f.count} hits have a second attack ${f.medianMs} ms after the first${f.positions ? `, ${positionsLabel(f.positions, grid.meter)}, repeating bar after bar` : ""}; two layers (e.g. a chopped break under programmed hits) are flamming`
        : `${f.where}: flams between ${f.source.replace(" vs ", " and ")}: ${f.count} onsets ${f.medianMs} ms apart (${f.late} late)${f.positions ? `, ${positionsLabel(f.positions, grid.meter)}` : ""}`,
      fixes: within
        ? [
            "find the two layers playing those hits (e.g. a chopped break under a programmed snare, or two stacked snare samples) and drop one on those steps (.mask or remove the hit from the mini-notation)",
            `or give both layers the same groove: identical .swingBy(...) and no slice that starts mid-hit; a break slice's transient sits late, so play it .begin(0.0x) or .early(${shift ?? "Δ"})${shift ? ` (≈${f.medianMs} ms at this tempo)` : ""}`,
            "if the doubling is a deliberate layer, high-pass one layer (.hpf(300)) so only one attack carries the crack",
          ]
        : [`shift ${f.late} by .early(${shift ?? "Δ cycles"})${shift ? ` (≈${f.medianMs} ms at this tempo)` : ""}, or match their swing (.swingBy) so the hits land together`, "or drop one of the two hits on those steps"],
    });
  }

  // Tonal balance.
  if (t.harshDb > 2) {
    const worst = roles?.filter((r) => r.bandShares.presence > 0.2).sort((a, b) => b.bandShares.presence - a.bandShares.presence)[0];
    add({
      kind: "harshness",
      severity: t.harshDb > 4 ? "high" : "medium",
      weight: 30 + t.harshDb * 6,
      message: `harsh: 2–5 kHz sits ${t.harshDb} dB above a neutral tilt${target !== "headphones" ? "; phone speakers resonate here, so it gets worse on a phone" : ""}`,
      fixes: [worst ? `.lpf(${worst.centroidHz > 4000 ? 6000 : 4500}) on ${worst.name}, the brightest part (${Math.round(worst.bandShares.presence * 100)}% of its energy is 2–5 kHz)` : "lower or low-pass the brightest part (.lpf(5000))", "omnisynth master de-harshes 2–5 kHz dynamically"],
    });
  }
  if (t.mudDb > 2) {
    const offenders = (roles ?? []).filter((r) => r.role !== "bass" && r.bandShares.lowmid + r.bandShares.low > 0.25).sort((a, b) => b.bandShares.lowmid - a.bandShares.lowmid);
    add({
      kind: "mud",
      severity: t.mudDb > 4 ? "high" : "medium",
      weight: 30 + t.mudDb * 6,
      message: `muddy: 200–500 Hz sits ${t.mudDb} dB above a neutral tilt${offenders.length ? `; most of it from ${offenders.map((o) => o.name).join(", ")}` : ""}`,
      fixes: offenders.length ? offenders.slice(0, 3).map((o) => `.hpf(${o.role === "drums" ? 120 : 200}) on ${o.name} (${Math.round((o.bandShares.low + o.bandShares.lowmid) * 100)}% of its energy is below 500 Hz)`) : ["hpf the keys and pads at 200 Hz (.hpf(200)) and keep only bass and kick below it", "voice chords higher (fewer notes below C4)"],
    });
  }
  if (t.slopeDbPerOct < -6.5) add({ kind: "dark", severity: "low", weight: 20, message: `dark overall: the spectrum falls ${-t.slopeDbPerOct} dB/octave (neutral ≈ 4.5)`, fixes: ["open the filters on keys and drums (.lpf higher)", "omnisynth master tilts gently toward neutral"] });
  if (t.slopeDbPerOct > -2.5) add({ kind: "bright", severity: "low", weight: 20, message: `bright overall: the spectrum falls only ${-t.slopeDbPerOct} dB/octave (neutral ≈ 4.5)`, fixes: ["low-pass hats and noise layers (.lpf(8000))", "omnisynth master tilts gently toward neutral"] });

  // Stereo.
  const lowWide = stereoBands.slice(0, 2).some((b) => b.width > 0.15);
  if (channels.length > 1 && lowWide) add({ kind: "stereo-low", severity: "medium", weight: 35, message: `the low end is wide: side energy is ${Math.round(Math.max(stereoBands[0].width, stereoBands[1].width) * 100)}% below 250 Hz; it cancels on a mono speaker and wastes headroom`, fixes: ["keep bass and kick centered: remove .pan/.jux on them", "omnisynth master monos everything below 120 Hz"] });
  if (channels.length > 1 && (corr < 0.3 || stereoBands.some((b, k) => k >= 2 && k <= 4 && b.monoLossDb < -3))) {
    const bad = stereoBands.filter((b, k) => k >= 2 && k <= 4 && b.monoLossDb < -3);
    add({ kind: "mono", severity: corr < 0 ? "high" : "medium", weight: corr < 0 ? 75 : 40, message: `mono compatibility: correlation ${round(corr, 2)}${bad.length ? `; folding to mono loses ${bad.map((b) => `${-b.monoLossDb} dB in ${BANDS[bandIndex(b.band)].label}`).join(", ")}` : ""}. Phones play mono`, fixes: ["reduce .jux/.pan width and wide stereo delays on the main parts", "keep the hook and lead centered; widen only pads and texture"] });
  }

  // Loudness.
  if (loud.truePeakDb > -1) add({ kind: "true-peak", severity: loud.truePeakDb > 0 ? "high" : "medium", weight: 40, message: `true peak ${loud.truePeakDb} dBTP (streaming wants ≤ -1 dBTP)`, fixes: ["omnisynth master (true-peak limiter at -1 dBTP) or omnisynth normalize --ceiling -1.5"] });
  if (loud.plr < 7 && Number.isFinite(loud.plr)) add({ kind: "crushed", severity: "medium", weight: 30, message: `squashed: PLR ${loud.plr} dB (crest ${loud.crestDb} dB); dynamic mixes sit at 9–14`, fixes: ["lower the limiter/normalize target (--lufs -16) and back off .shape/.distort on the bus"] });
  if (Number.isFinite(loud.integratedLufs) && (loud.integratedLufs < -20 || loud.integratedLufs > -9)) add({ kind: "loudness", severity: "low", weight: 15, message: `integrated loudness ${loud.integratedLufs} LUFS; streaming normalizes to about -14`, fixes: ["omnisynth master --lufs -14"] });

  // Phone.
  // Always measured, so the phone score is the same whatever --target asks to show.
  let phone: MixcheckReport["phone"];
  {
    const p = phoneProfile(profileId);
    const surv = bandSurvival(channels, sr, p);
    const lowShare = surv.bands[0].inputShare + surv.bands[1].inputShare;
    const lowKept = lowShare > 0 ? (surv.bands[0].kept * surv.bands[0].inputShare + surv.bands[1].kept * surv.bands[1].inputShare) / lowShare : 1;
    phone = { profile: p.id, bands: surv.bands, energyKept: surv.totalKept };
    if (stems.length) {
      const bandEnergy = (x: SpectralFrames) => {
        let sum = 0;
        for (let f = 0; f < x.band.length; f++) {
          const row = x.band[f];
          for (let k = 0; k < row.length; k++) sum += row[k];
        }
        return sum;
      };
      phone.stems = stems.map((s, idx) => {
        const before = stemSpecs[idx].spec;
        const after = spectralFrames(phoneLinear([mono(s.channels)], sr, p), sr);
        const beforeE = bandEnergy(before);
        const kept = beforeE > 0 ? bandEnergy(after) / beforeE : 0;
        return { name: s.name, kept: round(kept, 2), lostPct: Math.round(Math.max(0, 1 - kept) * 100) };
      });
    }
    // Kick audibility on the phone. A phone cannot play the kick's fundamental, so the kick is
    // heard only through its beater/click and upper harmonics, mostly 1–4 kHz. Two measures at
    // each kick: the rise of the phone mix in 1–4 kHz (and in 300 Hz–1 kHz for body), and, with
    // a drum stem, the kick transient's level against the whole phone mix in 1–4 kHz.
    const phoneMono = mono(phoneLinear(channels, sr, p));
    const band = (x: Float32Array, lo: number, hi: number) => filtered(x, [...butterworth("highpass", lo, sr, 4), ...butterworth("lowpass", hi, sr, 4)]);
    const clickEnv = rmsEnvelope(band(phoneMono, 1000, 4000), sr, 5, 10);
    const bodyEnv = rmsEnvelope(band(phoneMono, 300, 1000), sr, 5, 10);
    // The verdict comes from the mix (low-band hits in the mix); a kick stem adds the kick-only ratio.
    const kickSrc = lowEnd.kickStem ? stems.find((s) => s.name === lowEnd.kickStem) : undefined;
    const kickTimes = lowOnsets.map((o) => o.t);
    const stemKickTimes = kickSrc ? detectOnsets(filtered(mono(kickSrc.channels), butterworth("lowpass", 160, sr, 4)), sr, { minRiseDb: 9, floorMs: 30, refractoryMs: 100, relMinDb: -20, winMs: 10 }).map((o) => o.t) : [];
    const peakAfter = (env: Float32Array, t0: number) => {
      const i = Math.round((t0 * 1000) / 5);
      let v = 0;
      for (let q = Math.max(0, i - 1); q < Math.min(env.length, i + 8); q++) v = Math.max(v, env[q]);
      return v;
    };
      const rise = (env: Float32Array) => {
        const vals: number[] = [];
        for (const t0 of kickTimes) {
          const i = Math.round((t0 * 1000) / 5);
          let before = 1e9;
          for (let q = Math.max(0, i - 12); q < i - 1; q++) before = Math.min(before, env[q]);
          const after = peakAfter(env, t0);
          if (before > 0 && before < 1e9 && after > 0) vals.push(20 * Math.log10(after / before));
        }
        return vals.length ? median(vals) : 0;
      };
    if (kickTimes.length >= 4) {
      const bodyRise = round(rise(bodyEnv), 1);
      const clickRise = round(rise(clickEnv), 1);
      let kickToMixDb: number | undefined;
      if (kickSrc && stemKickTimes.length > 0) {
        // Kick-only signal: the drum stem's hits that start in the low band, 1–4 kHz through the phone, 30 ms after each kick.
        const kEnv = rmsEnvelope(band(mono(phoneLinear(kickSrc.channels, sr, p)), 1000, 4000), sr, 5, 10);
        kickToMixDb = round(median(stemKickTimes.map((t0) => {
          const k = peakAfter(kEnv, t0);
          const mx = peakAfter(clickEnv, t0);
          return k > 0 && mx > 0 ? 20 * Math.log10(k / mx) : -60;
        })), 1);
      }
      const clickOk = clickRise >= 4;
      const bodyOk = bodyRise >= 4;
      const reads = clickOk && bodyOk ? "both" : clickOk ? "click-only" : bodyOk ? "body-only" : "lost";
      phone.kick = { midRiseDb: bodyRise, highRiseDb: clickRise, ...(kickToMixDb !== undefined ? { kickToMixDb } : {}), reads };
      const ratio = kickToMixDb !== undefined ? `; from the ${kickSrc!.name} stem, the kick transient is ${kickToMixDb} dB against the phone mix in 1–4 kHz (want ≥ -6)` : "";
      if (!clickOk)
        add({
          kind: "phone-kick",
          severity: reads === "lost" ? "high" : "medium",
          weight: reads === "lost" ? 70 : 50,
          message: reads === "lost" ? `on phone: the kick nearly vanishes: at each kick the phone mix rises only ${clickRise} dB in 1–4 kHz and ${bodyRise} dB in 300 Hz–1 kHz${ratio}` : `on phone: the kick has some body at 300 Hz–1 kHz (+${bodyRise} dB) but no click: 1–4 kHz rises only ${clickRise} dB at each kick${ratio}`,
          fixes: [
            "give the kick a beater click in 1–4 kHz: stack(kick, kick.s(\"rim\").hpf(2000).lpf(5000).gain(0.15)) or a short noise tick (s(\"white\").decay(0.012).sustain(0).hpf(1500).gain(0.12) on the kick's steps)",
            "saturate the kick for upper harmonics: .shape(0.25) on sample/synth kicks, or \"saturate\": 0.3 on the kick's orbit in the render mix chain (// @mix)",
            "make room at the kick: the parts that fill 1–4 kHz on the kick's steps (hats, keys) can dip there (.duckorbit from the kick)",
          ],
        });
    }
    // The mix decides (mastering and every part act there). On a full mix, chord tones that
    // coincide with bass harmonics inflate support by ~6 dB, hence the stricter bar; the bass
    // stem's own figure is reported beside it.
    const bassStemInput = stems.find((s) => s.name === lowEnd.bassStem) ?? stems.find((s) => roleOf(s.name) === "bass");
    const support = bassHarmonicSupport(m, sr);
    const stemSupport = bassStemInput ? bassHarmonicSupport(mono(bassStemInput.channels), sr) : null;
    if (support !== null) phone.bassHarmonics = { supportDb: support, source: "the mix (bar -6 dB: chords inflate it)", ...(stemSupport !== null ? { stemDb: stemSupport, stem: bassStemInput!.name } : {}) };
    const supportBar = -6;
    if (lowShare > 0.25 && lowKept < 0.3 && (support === null || support < supportBar)) {
      const bassStem = phone.stems?.find((s) => s.name === lowEnd.bassStem) ?? phone.stems?.filter((s) => roleOf(s.name) === "bass").sort((a, b) => b.lostPct - a.lostPct)[0];
      add({
        kind: "phone-bass",
        severity: lowShare > 0.4 ? "high" : "medium",
        weight: 55 + lowShare * 40,
        message: `on phone: ${Math.round(lowShare * 100)}% of the mix's energy is below 250 Hz and the speaker keeps ${Math.round(lowKept * 100)}% of it${bassStem ? `; ${bassStem.name} loses ${bassStem.lostPct}% of its energy` : ""}; bass harmonics in 280 Hz–1.2 kHz sit ${support ?? "n/a"} dB under the fundamental in the mix (want ≥ ${supportBar})${stemSupport !== null ? `, ${stemSupport} dB on the ${bassStemInput!.name} stem alone (want ≥ -12)` : ""}. The bass line vanishes on a phone`,
        fixes: [`run the bass orbit through the render mix chain's exciter: // @mix {"orbits":{"<bass orbit>":{"exciter":{"from":40,"to":150,"amount":0.6,"mix":0.7}}}} (works on any voice; .shape/.distort barely touch gm_* soundfonts)`, `double the bass an octave up quietly: .superimpose(x => x.add(note(12)).gain(0.3).hpf(250))`, "or omnisynth master --target phone / balanced, whose exciter adds 2nd–5th harmonics of 40–150 Hz so the bass is heard through the missing fundamental"],
      });
    }
    const presence = surv.bands[4];
    if (t.harshDb > 0.5 && presence.kept > 1.4 && !findings.some((f) => f.kind === "harshness")) add({ kind: "phone-harsh", severity: "low", weight: 25, message: `on phone: 2–5 kHz is already ${t.harshDb} dB hot and the speaker lifts it further (+${Math.round((presence.kept - 1) * 100)}% energy)`, fixes: ["tame the brightest part a little (.lpf(5000) or lower gain)", "omnisynth master --target phone de-harshes 2–5 kHz"] });
  }

  // Scores (heuristic, 100 = nothing flagged).
  const sev = { high: 1, medium: 0.55, low: 0.25 };
  // Headline scores use only findings measured on the mix, so they are the same with or
  // without --stems and for every --target (stem findings are diagnosis, not score).
  const penalty = (kinds: string[]) => findings.filter((f) => f.source === "mix" && kinds.includes(f.kind)).reduce((s, f) => s + sev[f.severity] * 12, 0);
  const hpKinds = ["kick-bass", "masking", "flam", "harshness", "mud", "dark", "bright", "stereo-low", "true-peak", "crushed", "loudness", "mono"];
  const headphones = Math.max(0, Math.round(100 - penalty(hpKinds)));
  const phoneScore = Math.max(0, Math.round(100 - penalty([...hpKinds.filter((k) => k !== "stereo-low"), "phone-kick", "phone-bass", "phone-harsh"]) - (findings.some((f) => f.kind === "mono" && f.source === "mix") ? 10 : 0)));
  const scores: MixcheckReport["scores"] = { ...(target !== "phone" ? { headphones } : {}), ...(target !== "headphones" ? { phone: phoneScore } : {}) };
  // --target headphones does not list phone findings (they are still measured).
  if (target === "headphones") for (let i = findings.length - 1; i >= 0; i--) if (findings[i].kind.startsWith("phone-")) findings.splice(i, 1);
  if (target === "headphones") phone = undefined;

  findings.sort((a, b) => b.weight - a.weight);
  return {
    ok: true,
    file: mix.path,
    durationSec: round(duration, 2),
    sampleRate: sr,
    channels: channels.length,
    target,
    profile: profileId,
    grid: { kind: grid.kind, seconds: round(grid.seconds, 4), ...(grid.bpm ? { bpm: grid.bpm, meter: grid.meter } : {}), offset: grid.offset, count: grid.windows.length },
    loudness: loud,
    bandShares: shares,
    bandTimeline,
    tilt: t,
    stereo,
    lowEnd,
    ...(roles ? { stems: roles } : {}),
    ...(stemsMatch ? { stemsMatch } : {}),
    ...(masking ? { masking: masking.slice(0, 20) } : {}),
    flams: flams.slice(0, 20),
    ...(phone ? { phone } : {}),
    scores,
    scoringVersion: SCORING_VERSION,
    findings,
  };
}

// ---------------------------------------------------------------- text

export function formatMixcheck(r: MixcheckReport, opts: { verbose?: boolean } = {}): string {
  const safe = (v: unknown, max = 256) => sanitizeCliText(String(v ?? ""), max);
  const L: string[] = [];
  const g = r.grid;
  L.push(`mixcheck ${safe(basename(r.file))} · ${formatTime(r.durationSec)} · ${r.sampleRate} Hz ${r.channels === 1 ? "mono" : "stereo"} · ${g.kind === "bars" ? `bars of ${round(g.seconds, 3)} s (${round(g.bpm ?? 0, 2)} bpm ${g.meter?.join("/")}${g.offset ? `, bar 1 at ${g.offset}s` : ""}); bar N = Strudel cycle N-1` : `${g.seconds} s windows (pass --bpm/--meter or --cps for bars)`} · target ${safe(r.target, 64)}${r.target !== "headphones" ? ` (phone profile ${safe(r.profile, 64)})` : ""}`);
  L.push(`scores (${r.scoringVersion}; heuristic, 100 = nothing flagged; from the mix only, so the same with or without --stems): ${Object.entries(r.scores).map(([k, v]) => `${safe(k, 64)} ${v}`).join(" · ")}`);
  L.push("");
  L.push(r.findings.length ? "FIXES IN PRIORITY ORDER" : "FIXES: nothing flagged");
  if (r.stemsMatch && (r.stemsMatch.correlation < 0.9 || Math.abs(r.stemsMatch.levelDb) > 3)) L.push(`note: the stems do not sum to this mix (correlation ${r.stemsMatch.correlation}, level ${r.stemsMatch.levelDb} dB); were they rendered before the mix was mastered or changed? Findings marked [stems] may not apply; [mix] findings and the scores are authoritative.`);
  r.findings.forEach((f, i) => {
    L.push(`${String(i + 1).padStart(2)}. [${safe(f.severity, 32)}] [${safe(f.source, 64)}] ${safe(f.message, 512)}`);
    for (const x of f.fixes) L.push(`      → ${safe(x, 512)}`);
  });
  L.push("");
  const ld = r.loudness;
  L.push("LOUDNESS AND DYNAMICS");
  L.push(`  ${ld.integratedLufs} LUFS integrated · true peak ${ld.truePeakDb} dBTP (sample ${ld.samplePeakDb}) · LRA ${ld.lra} LU · PLR ${ld.plr} dB · crest ${ld.crestDb} dB · short-term max ${ld.shortTermMaxLufs !== null && Number.isFinite(ld.shortTermMaxLufs) ? `${ld.shortTermMaxLufs} LUFS` : "n/a (under 3 s)"}`);
  L.push("");
  L.push("TONAL BALANCE");
  L.push(`  energy share: ${BANDS.map((b) => `${b.id} ${Math.round(r.bandShares[b.id] * 100)}%`).join(" · ")}`);
  L.push(`  tilt ${r.tilt.slopeDbPerOct} dB/oct (neutral ≈ ${-4.5}) · vs neutral: <100 Hz ${signed(r.tilt.lowDb)} dB · mud 200–500 Hz ${signed(r.tilt.mudDb)} dB · harsh 2–5 kHz ${signed(r.tilt.harshDb)} dB · air 6–16 kHz ${signed(r.tilt.airDb)} dB`);
  L.push("");
  L.push("STEREO AND MONO");
  L.push(`  correlation ${r.stereo.correlation} · mono fold-down ${r.stereo.monoLossDb} dB · per band width (side share) / mono loss: ${r.stereo.bands.map((b) => `${b.band} ${Math.round(b.width * 100)}%/${b.monoLossDb}dB`).join(" · ")}`);
  L.push("");
  L.push("LOW END");
  L.push(`  kick punch over the sustained low end ${r.lowEnd.kickPunchDb ?? "n/a"} dB (want ≥ 6) · ${Math.round(r.lowEnd.sustainedShare * 100)}% of 35–160 Hz is sustained${r.lowEnd.kickBassOverlap !== undefined ? ` · kick ${safe(r.lowEnd.kickStem, 128)} vs bass ${safe(r.lowEnd.bassStem, 128)}: bass within 6 dB on ${Math.round(r.lowEnd.kickBassOverlap * 100)}% of kicks` : ""}`);
  if (r.phone) {
    L.push("");
    L.push(`ON A PHONE (${safe(r.phone.profile, 64)}, linear speaker response)`);
    L.push(`  the speaker reproduces ${Math.round(r.phone.energyKept * 100)}% of the energy; per band level change: ${r.phone.bands.map((b) => `${b.band} ${b.kept > 0 ? signed(round(10 * Math.log10(b.kept), 1)) : "-∞"} dB`).join(" · ")}`);
    if (r.phone.kick) L.push(`  kick on phone: at each kick the phone mix rises +${r.phone.kick.highRiseDb} dB in 1–4 kHz (click) and +${r.phone.kick.midRiseDb} dB in 300 Hz–1 kHz (body)${r.phone.kick.kickToMixDb !== undefined ? `; kick transient-to-mix in 1–4 kHz ${r.phone.kick.kickToMixDb} dB` : ""} → ${r.phone.kick.reads === "lost" ? "nearly vanishes" : r.phone.kick.reads}`);
    if (r.phone.bassHarmonics) L.push(`  bass harmonics in 280 Hz–1.2 kHz vs the fundamental: ${r.phone.bassHarmonics.supportDb <= -60 ? "none" : `${r.phone.bassHarmonics.supportDb} dB`} in the mix (≥ -6 reads)${r.phone.bassHarmonics.stemDb !== undefined ? `; ${r.phone.bassHarmonics.stemDb <= -60 ? "none" : `${r.phone.bassHarmonics.stemDb} dB`} on the ${safe(r.phone.bassHarmonics.stem, 128)} stem alone (≥ -12 reads)` : ""}`);
    for (const s of r.phone.stems ?? []) L.push(`  ${safe(s.name, 128).padEnd(14)} loses ${s.lostPct}% of its energy on phone`);
  }
  if (r.stems?.length) {
    L.push("");
    L.push("STEMS");
    L.push("  (role? = guessed from the audio; set it with --role stem=drums|bass|keys/pad|lead/high|texture)");
    for (const s of r.stems) L.push(`  ${safe(s.name, 128).padEnd(14)} ${(safe(s.role, 32) + (s.roleFrom === "auto" ? "?" : "")).padEnd(11)} ${String(s.lufs).padStart(6)} LUFS · centroid ${formatHz(s.centroidHz)} · hits decay in ${Math.round(s.decaySec * 1000)} ms · ${BANDS.map((b) => `${b.id} ${Math.round(s.bandShares[b.id] * 100)}%`).join(" ")}`);
  }
  if (r.masking?.length) {
    L.push("");
    L.push("MASKING (stem pairs sharing the same frequencies at the same time)");
    for (const m of r.masking.slice(0, opts.verbose ? 20 : 10)) L.push(`  ${safe(m.where, 64)}: ${safe(m.a, 128)} and ${safe(m.b, 128)} overlap ${Math.round(m.overlap * 100)}% in ${formatHz(m.loHz)}–${formatHz(m.hiHz)} (${safe(m.louder, 128)} louder)`);
  }
  if (r.flams.length) {
    L.push("");
    L.push("FLAMS AND DOUBLED TRANSIENTS (attacks 5–40 ms apart)");
    for (const f of r.flams.slice(0, opts.verbose ? 20 : 8)) L.push(`  ${safe(f.where, 64)}: ${safe(f.source, 128)}: ${f.count} × ${f.medianMs} ms${f.late ? ` (${safe(f.late, 128)} late)` : ""}${f.positions ? ` ${positionsLabel(f.positions, r.grid.meter)}` : ""}`);
  }
  L.push("");
  L.push(`BAND ENERGY PER ${r.grid.kind === "bars" ? "BAR" : `${r.grid.seconds} s`} (dB; sparkline per band)`);
  for (const b of BANDS) {
    const v = r.bandTimeline.map((w) => w.db[b.id]);
    const hi = v.length ? arrayMax(v) : -200;
    L.push(`  ${b.id.padEnd(9)}${sparkline(v, hi - 40, hi)}  max ${round(hi, 1)} dB`);
  }
  L.push(`  ${"".padEnd(9)}${r.bandTimeline.map((_, i) => (i % 10 === 0 ? "|" : " ")).join("")}  (| every 10 ${r.grid.kind === "bars" ? "bars, from bar 1" : "windows"})`);
  if (opts.verbose) {
    L.push(`  ${"window".padEnd(24)}${BANDS.map((b) => b.id.padStart(9)).join("")}`);
    for (const w of r.bandTimeline) L.push(`  ${(w.bar ? `bar ${w.bar} ${formatTime(w.start)}` : formatTime(w.start)).padEnd(24)}${BANDS.map((b) => String(w.db[b.id]).padStart(9)).join("")}`);
  }
  return L.join("\n");
}

function signed(v: number): string {
  return `${v > 0 ? "+" : ""}${v}`;
}

// ---------------------------------------------------------------- inputs

/**
 * `--stems` values: a directory (every audio file in it except the mix), a
 * file, or `label=path`. Render stems are named by orbit (track.orbit2.wav →
 * orbit2); `--label orbit2=rhodes` renames them.
 */
export function stemPaths(values: string[], mixPath: string, labels: Record<string, string> = {}, intent: string[] = []): Array<{ name: string; path: string; readPath: string }> {
  const out: Array<{ name: string; path: string; readPath: string }> = [];
  const audio = /\.(wav|flac|mp3|m4a|aif|aiff|ogg)$/i;
  const nameOf = (p: string) => {
    const base = basename(p).replace(audio, "");
    const orbit = /\.(orbit\d+)$/.exec(base);
    return orbit ? orbit[1] : base;
  };
  const inside = (child: string, parent: string) => {
    const fold = process.platform === "win32" || process.platform === "darwin";
    const c = fold ? child.toLowerCase() : child;
    const p = fold ? parent.toLowerCase() : parent;
    return c.startsWith(p.endsWith(sep) ? p : `${p}${sep}`);
  };
  const canonicalPathOrAncestor = (target: string): string => {
    if (existsSync(target)) return realpathSync(target);
    const trailing: string[] = [];
    let cur = target;
    while (!existsSync(cur)) {
      const parent = dirname(cur);
      if (parent === cur) return target;
      trailing.push(basename(cur));
      cur = parent;
    }
    return join(realpathSync(cur), ...trailing.reverse());
  };
  const assertNoEscapingSymlinkUnder = (target: string, root: string, label: string): void => {
    if (!inside(target, root)) throw new Error(`${label} escapes stems directory`);
    const rel = relative(root, target);
    const parts = rel.split(/[\\/]+/).filter(Boolean);
    let cur = root;
    for (const part of parts) {
      cur = join(cur, part);
      let lst: ReturnType<typeof lstatSync>;
      try {
        lst = lstatSync(cur);
      } catch {
        // Non-existent trailing segment (no symlink at or below this point).
        break;
      }
      if (lst.isSymbolicLink()) {
        // Reject dangling symlinks (whose target could be created outside `root` before read)
        // as well as live symlinks resolving outside `root`.
        if (!existsSync(cur)) throw new Error(`${label} escapes stems directory`);
        const realSeg = realpathSync(cur);
        if (realSeg !== root && !inside(realSeg, root)) {
          throw new Error(`${label} escapes stems directory`);
        }
      }
    }
  };
  const seenReadPaths = new Set<string>();
  const pushStem = (name: string, path: string, readPath: string, sourceLabel?: string) => {
    if (seenReadPaths.has(readPath)) {
      throw new Error(`${sourceLabel ?? "--stems"}: duplicate stem path "${name}"`);
    }
    if (out.length >= MAX_STEMS) throw new Error(`too many stems (maximum ${MAX_STEMS})`);
    seenReadPaths.add(readPath);
    out.push({ name, path, readPath });
  };
  for (const v of values) {
    const eq = v.indexOf("=");
    const [label, path] = eq > 0 && !existsSync(v) ? [v.slice(0, eq), v.slice(eq + 1)] : [undefined, v];
    const abs = resolve(path);
    if (!existsSync(abs)) throw new Error(`no such stem: ${path}`);
    if (statSync(abs).isDirectory()) {
      const realDir = realpathSync(abs);
      const files = readdirSync(abs).sort();
      // render --stems writes <mix>.stems.json listing the stems it produced; prefer it over
      // globbing, so stems left from an earlier render are not picked up.
      const manifests = files.filter((f) => f.endsWith(".stems.json"));
      const manifest = manifests.find((f) => join(abs, f.replace(/\.stems\.json$/, "")) === mixPath.replace(/\.[^.]+$/, "")) ?? (manifests.length === 1 ? manifests[0] : undefined);
      if (manifest) {
        const manifestPath = join(abs, manifest);
        const realManifest = realpathSync(manifestPath);
        if (!inside(realManifest, realDir)) throw new Error(`${manifest}: manifest escapes stems directory`);
        const m = JSON.parse(readRegularManifestBounded(realManifest, MAX_STEMS_MANIFEST_BYTES)) as { stems?: Array<{ file: string }>; intent?: string[] };
        const entries = Array.isArray(m.stems) ? m.stems : [];
        if (entries.length > MAX_STEMS) throw new Error(`${manifest}: lists ${entries.length} stems (maximum ${MAX_STEMS})`);
        for (const st of entries) {
          if (typeof st?.file !== "string" || !st.file.trim()) throw new Error(`${manifest}: stem entry is missing a file path`);
          const declaredPath = resolve(abs, st.file);
          const candidate = resolve(realDir, st.file);
          assertNoEscapingSymlinkUnder(candidate, realDir, `${manifest}: stem path "${st.file}"`);
          const exists = existsSync(candidate);
          const checkedPath = canonicalPathOrAncestor(candidate);
          if (!inside(checkedPath, realDir)) throw new Error(`${manifest}: stem path "${st.file}" escapes stems directory`);
          if (exists && !statSync(checkedPath).isFile()) throw new Error(`${manifest}: stem path "${st.file}" is not a regular file`);
          pushStem(nameOf(st.file), declaredPath, checkedPath, manifest);
        }
        if (Array.isArray(m.intent)) intent.push(...m.intent.filter((x): x is string => typeof x === "string").slice(0, 64));
        continue;
      }
      // render --stems writes track.wav beside track.orbitN.wav: that file is the mix, not a stem.
      const mixes = new Set(files.map((f) => /^(.*)\.orbit\d+\.[^.]+$/.exec(f)?.[1]).filter((b): b is string => !!b));
      for (const f of files) {
        const p = join(abs, f);
        if (!audio.test(f) || p === mixPath || mixes.has(f.replace(audio, ""))) continue;
        let realP: string;
        try {
          if (!statSync(p).isFile()) continue;
          realP = realpathSync(p);
        } catch {
          continue;
        }
        if (!inside(realP, realDir)) throw new Error(`stem "${f}" escapes stems directory`);
        pushStem(nameOf(p), p, realP);
      }
    } else pushStem(label ?? nameOf(abs), abs, realpathSync(abs));
  }
  for (const s of out) if (Object.hasOwn(labels, s.name)) s.name = labels[s.name];
  const seen = new Set<string>();
  for (const s of out) {
    let n = s.name;
    for (let i = 2; seen.has(n); i++) n = `${s.name}-${i}`;
    s.name = n;
    seen.add(n);
  }
  return out;
}

const ROLES = ["drums", "bass", "keys/pad", "lead/high", "texture"] as const;

/** --role orbit1=drums,orbit3=bass */
export function parseRoles(values: string[]): Record<string, StemRole["role"]> {
  const out = Object.create(null) as Record<string, StemRole["role"]>;
  for (const [k, v] of Object.entries(parseLabels(values))) {
    if (!(ROLES as readonly string[]).includes(v)) throw new Error(`--role ${k}=${v}: role must be one of ${ROLES.join(", ")}`);
    out[k] = v as StemRole["role"];
  }
  return out;
}

export function parseLabels(values: string[]): Record<string, string> {
  const out = Object.create(null) as Record<string, string>;
  for (const v of values.flatMap((x) => x.split(","))) {
    // Split at the first "=" only, so a name may itself contain "=".
    const eq = v.indexOf("=");
    const k = eq < 0 ? "" : v.slice(0, eq);
    const name = eq < 0 ? "" : v.slice(eq + 1);
    if (!k.trim() || !name.trim()) throw new Error(`--label expects stem=name, got "${v}"`);
    out[k.trim()] = name.trim();
  }
  return out;
}
