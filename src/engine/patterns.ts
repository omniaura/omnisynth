import { NOTE_NAMES, SCALE_INTERVALS } from "./presets";

/**
 * Step-sequencer data model plus the generative tools the agent can call:
 * Markov extension, euclidean rhythms, scale sequences and mutations.
 */

export type Subdivision = "4n" | "8n" | "16n" | "32n";

export interface Step {
  /** Pitch(es) for melodic instruments, e.g. "C4" or ["C4","E4","G4"]. */
  note?: string | string[];
  /** Untuned drum hit. */
  hit?: boolean;
  rest?: boolean;
  duration?: string;
  velocity?: number;
  /** 0..1 chance the step fires on a given pass (default 1). */
  prob?: number;
  /** Retrigger the step this many times within its slot (1-4). */
  ratchet?: number;
  /** Micro-timing offset in milliseconds (-50..50). */
  nudge?: number;
  /** Conditional trigger: "1:4" fires on pass 1 of every 4, "!1:2" skips pass 1 of every 2. */
  cond?: string;
  /** Portamento into this step (seconds) for mono synths. */
  slide?: number;
  /** Locked steps are never touched by evolution ops. */
  lock?: boolean;
}

export interface Pattern {
  subdivision: Subdivision;
  notes: Step[];
}

export const STEPS_PER_BAR: Record<Subdivision, number> = { "4n": 4, "8n": 8, "16n": 16, "32n": 32 };
/** Upper bound on steps accepted or generated for a single pattern to prevent OOM/CPU stalls. */
export const MAX_STEPS = 4096;
/** Upper bound on expanded section-pattern steps (`expandToBars`). */
export const MAX_EXPANDED_STEPS = 32768;

/** Steps per bar for a subdivision under a time signature (beats/unit). */
/** A playable meter: 1..32 whole beats of a 1, 2, 4, 8, 16 or 32 note (same bounds as the CLI's song check). */
export function isValidMeter(value: unknown): value is [number, number] {
  if (!Array.isArray(value) || value.length !== 2) return false;
  const [beats, unit] = value as unknown[];
  return Number.isInteger(beats) && (beats as number) >= 1 && (beats as number) <= 32 && [1, 2, 4, 8, 16, 32].includes(unit as number);
}

export function meterOrThrow(value: unknown): [number, number] {
  if (!isValidMeter(value)) throw new Error(`unsupported time signature ${JSON.stringify(value)}: beats must be a whole number 1-32 and the unit 1, 2, 4, 8, 16 or 32`);
  return value;
}
export function stepsPerBar(subdivision: Subdivision, beatsPerBar = 4, unit = 4): number {
  return Math.max(1, Math.round((STEPS_PER_BAR[subdivision] * beatsPerBar) / unit));
}

/** True when a step should fire on this pass given prob/cond. `pass` is 1-based loop count. */
export function stepFires(step: Step, pass: number): boolean {
  if (step.rest) return false;
  if (step.cond) {
    const m = step.cond.trim().match(/^(!?)(\d+):(\d+)$/);
    if (m) {
      const negate = m[1] === "!";
      const n = Number(m[2]);
      const of = Number(m[3]);
      // An out-of-range condition ("5:4") never fires rather than silently firing every pass.
      if (!(of > 0 && n >= 1 && n <= of)) return false;
      const hit = ((pass - 1) % of) + 1 === n;
      if (negate ? hit : !hit) return false;
    }
  }
  if (step.prob !== undefined && step.prob < 1 && Math.random() > step.prob) return false;
  return true;
}

export class MarkovChain {
  private transitions = new Map<string, Map<string, { step: Step; n: number }>>();
  readonly order: number;

  constructor(order = 1) {
    this.order = Number.isFinite(order) ? Math.max(1, Math.min(4, Math.floor(order))) : 1;
  }

  train(steps: Step[]): void {
    this.transitions.clear();
    for (let i = 0; i < steps.length - this.order; i++) {
      const key = this.contextKey(steps.slice(i, i + this.order));
      let counts = this.transitions.get(key);
      if (!counts) {
        counts = new Map();
        this.transitions.set(key, counts);
      }
      const next = steps[i + this.order];
      const nextKey = stateKey(next);
      const existing = counts.get(nextKey);
      if (existing) existing.n++;
      else counts.set(nextKey, { step: next, n: 1 });
    }
  }

  /** Generate n steps continuing from `seed` (uses the last `order` steps as context). temperature>1 flattens choices, <1 sharpens. */
  generate(seed: Step[], n: number, temperature = 1): Step[] {
    const out: Step[] = [];
    const safeN = Number.isFinite(n) ? Math.max(0, Math.min(MAX_EXPANDED_STEPS, Math.floor(n))) : 0;
    const keys = [...this.transitions.keys()];
    if (keys.length === 0 || safeN === 0) return out;
    const t = Number.isFinite(temperature) ? Math.max(0.05, Math.min(100, temperature)) : 1;
    const invT = 1 / t;
    // Precompute per-context cumulative distribution tables lazily so each generated step
    // runs in O(log |options|) binary search instead of O(|options|) Math.pow rescans.
    const cdfCache = new Map<Map<string, { step: Step; n: number }>, { steps: Step[]; cdf: Float64Array; total: number }>();
    const pickFrom = (options: Map<string, { step: Step; n: number }>): Step => {
      let cached = cdfCache.get(options);
      if (!cached) {
        const stepsArr: Step[] = new Array(options.size);
        const cdf = new Float64Array(options.size);
        let total = 0;
        let idx = 0;
        for (const e of options.values()) {
          const w = Math.pow(e.n, invT);
          const safeW = Number.isFinite(w) && w > 0 ? w : 1;
          total += safeW;
          stepsArr[idx] = e.step;
          cdf[idx] = total;
          idx++;
        }
        cached = { steps: stepsArr, cdf, total };
        cdfCache.set(options, cached);
      }
      const target = Math.random() * cached.total;
      let lo = 0;
      let hi = cached.cdf.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cached.cdf[mid] < target) lo = mid + 1;
        else hi = mid;
      }
      return cached.steps[lo];
    };
    let context = seed.slice(-this.order);
    for (let i = 0; i < safeN; i++) {
      let options = this.transitions.get(this.contextKey(context));
      if (!options || options.size === 0) {
        options = this.transitions.get(pick(keys))!;
      }
      const next = { ...pickFrom(options) };
      out.push(next);
      context = [...context, next].slice(-this.order);
    }
    return out;
  }

  private contextKey(steps: Step[]): string {
    return steps.map(stateKey).join("|");
  }
}

function stateKey(step: Step): string {
  if (step.rest) return "REST";
  if (step.note) return Array.isArray(step.note) ? step.note.join("+") : step.note;
  return step.hit ? "HIT" : "REST";
}

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export const Mutators = {
  dropout(steps: Step[], probability = 0.15): Step[] {
    const prob = Number.isFinite(probability) ? Math.max(0, Math.min(1, probability)) : 0.15;
    return steps.map((s) => (s.rest || s.lock ? s : Math.random() < prob ? { rest: true } : { ...s }));
  },

  humanize(steps: Step[], amount = 0.12, timing = 0): Step[] {
    const safeAmount = Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 0.12;
    const safeTiming = Number.isFinite(timing) ? Math.max(0, Math.min(50, timing)) : 0;
    return steps.map((s) => {
      if (s.rest || s.lock || (!s.note && !s.hit)) return s;
      const vel = (s.velocity ?? 0.8) + (Math.random() * 2 - 1) * safeAmount;
      const out: Step = { ...s, velocity: Math.max(0.2, Math.min(1.0, vvel(vel))) };
      if (safeTiming > 0) out.nudge = Math.max(-50, Math.min(50, Math.round((Math.random() * 2 - 1) * safeTiming)));
      return out;
    });
  },

  reverse(steps: Step[]): Step[] {
    const result = [...steps];
    const unlocked = steps.map((step, index) => (step.lock ? -1 : index)).filter((index) => index >= 0);
    const reversed = unlocked.map((index) => steps[index]).reverse();
    unlocked.forEach((index, i) => {
      result[index] = reversed[i];
    });
    return result;
  },

  rotate(steps: Step[], n = 1): Step[] {
    const result = [...steps];
    const unlocked = steps.map((step, index) => (step.lock ? -1 : index)).filter((index) => index >= 0);
    if (unlocked.length === 0) return result;
    const safeN = Number.isFinite(n) ? Math.trunc(n) : 1;
    const shift = ((safeN % unlocked.length) + unlocked.length) % unlocked.length;
    const values = unlocked.map((index) => steps[index]);
    unlocked.forEach((index, i) => {
      result[index] = values[(i + shift) % unlocked.length];
    });
    return result;
  },

  /** Bjorklund-style distribution of `hits` across `totalSteps`, optionally rotated. */
  euclidean(hits: number, totalSteps: number, velocity = 0.8, note: string | null = null, duration = "16n", rotation = 0): Step[] {
    const safeTotal = Number.isFinite(totalSteps) ? Math.max(1, Math.min(MAX_STEPS, Math.floor(totalSteps))) : 16;
    const safeHits = Number.isFinite(hits) ? Math.max(0, Math.min(safeTotal, Math.floor(hits))) : 0;
    const safeRotation = Number.isFinite(rotation) ? Math.trunc(rotation) : 0;
    const safeNote = typeof note === "string" && note.length > 0 ? note.slice(0, 32) : null;
    const safeDuration = typeof duration === "string" && duration.trim().length > 0 ? duration.slice(0, 16) : "16n";
    const safeVelocity = Number.isFinite(velocity) ? Math.max(0, Math.min(1, velocity)) : 0.8;
    const pattern: Step[] = [];
    // Bresenham form: step 0 is always a hit, so E(3,8) is the tresillo x..x..x. and E(4,16) is four on the floor.
    for (let i = 0; i < safeTotal; i++) {
      if ((i * safeHits) % safeTotal < safeHits) {
        pattern.push(safeNote ? { note: safeNote, duration: safeDuration, velocity: safeVelocity } : { hit: true, duration: safeDuration, velocity: safeVelocity });
      } else {
        pattern.push({ rest: true });
      }
    }
    return safeRotation ? Mutators.rotate(pattern, safeRotation) : pattern;
  },

  densityMorph(steps: Step[], targetDensity: number, fill?: Step): Step[] {
    const safeTarget = Number.isFinite(targetDensity) ? Math.max(0, Math.min(1, targetDensity)) : 0.5;
    const inferredNote = steps.find((s) => !s.rest && s.note)?.note;
    const defaultFill: Step = fill ?? (inferredNote ? { note: inferredNote, duration: "16n" } : { hit: true, duration: "16n" });
    const result = steps.map((s) => ({ ...s }));
    if (result.length === 0) return result;
    const active = result.filter((s) => !s.rest).length;
    const current = active / result.length;
    if (safeTarget > current) {
      const toAdd = Math.round((safeTarget - current) * result.length);
      const restIdx = result.map((s, i) => (s.rest && !s.lock ? i : -1)).filter((i) => i >= 0);
      const limit = Math.min(toAdd, restIdx.length);
      for (let i = 0; i < limit; i++) {
        const r = Math.floor(Math.random() * restIdx.length);
        const idx = restIdx[r];
        restIdx[r] = restIdx[restIdx.length - 1];
        restIdx.pop();
        result[idx] = { ...defaultFill, velocity: 0.6 + Math.random() * 0.3 };
      }
    } else if (safeTarget < current) {
      const toRemove = Math.round((current - safeTarget) * result.length);
      const activeIdx = result.map((s, i) => (!s.rest && !s.lock ? i : -1)).filter((i) => i >= 0);
      const limit = Math.min(toRemove, activeIdx.length);
      for (let i = 0; i < limit; i++) {
        const r = Math.floor(Math.random() * activeIdx.length);
        const idx = activeIdx[r];
        activeIdx[r] = activeIdx[activeIdx.length - 1];
        activeIdx.pop();
        result[idx] = { rest: true };
      }
    }
    return result;
  },

  /** Shift every note up/down by scale degrees, staying in key. */
  transposeScale(steps: Step[], degrees: number, key: string, scale: string): Step[] {
    const safeDegrees = Number.isFinite(degrees) ? Math.trunc(degrees) : 0;
    const notes = scaleNotes(key, scale, 0, 8);
    const move = (n: string): string => {
      // scaleNotes spells with NOTE_NAMES; map enharmonics (D#4 → Eb4) before looking up.
      const match = /^([A-Ga-g](?:#|b)?)(-?\d+)$/.exec(n);
      const accidental = match?.[1].toLowerCase();
      const octave = match ? Number(match[2]) + (accidental === "cb" ? -1 : accidental === "b#" ? 1 : 0) : 0;
      const idx = notes.indexOf(match ? `${normalizeNote(match[1])}${octave}` : n);
      if (idx < 0) return n;
      return notes[Math.max(0, Math.min(notes.length - 1, idx + safeDegrees))];
    };
    return steps.map((s) => {
      if (s.rest || s.lock || !s.note) return s;
      return { ...s, note: Array.isArray(s.note) ? s.note.map(move) : move(s.note) };
    });
  },

  /** Randomly add ratchets / probability to active steps for IDM-style stutter. */
  stutter(steps: Step[], probability = 0.15, maxRatchet = 3): Step[] {
    const prob = Number.isFinite(probability) ? Math.max(0, Math.min(1, probability)) : 0.15;
    const upper = Number.isFinite(maxRatchet) ? Math.max(1, Math.min(4, Math.floor(maxRatchet))) : 3;
    return steps.map((s) => {
      if (s.rest || s.lock) return s;
      if (Math.random() < prob) {
        return { ...s, ratchet: upper < 2 ? 1 : 2 + Math.floor(Math.random() * (upper - 1)) };
      }
      return { ...s };
    });
  },

  scaleSequence(
    key: string,
    scale: string,
    octave: number,
    length: number,
    options: { direction?: "up" | "down" | "random" | "pendulum"; stepSize?: number; restProbability?: number; velocityRange?: [number, number]; duration?: string } = {},
  ): Step[] {
    const safeOctave = Number.isFinite(octave) ? Math.max(0, Math.min(8, Math.floor(octave))) : 4;
    const safeLength = Number.isFinite(length) ? Math.max(1, Math.min(MAX_STEPS, Math.floor(length))) : 16;
    const notes = scaleNotes(key, scale, safeOctave - 1, safeOctave + 1);
    const { direction = "random" } = options;
    const duration = typeof options.duration === "string" && options.duration.trim().length > 0 ? options.duration.slice(0, 16) : "8n";
    const stepSize = Number.isFinite(options.stepSize) ? Math.max(1, Math.min(12, Math.floor(options.stepSize!))) : 1;
    const restProbability = Number.isFinite(options.restProbability) ? Math.max(0, Math.min(1, options.restProbability!)) : 0.2;
    const vLo = Array.isArray(options.velocityRange) && Number.isFinite(options.velocityRange[0]) ? Math.max(0, Math.min(1, options.velocityRange[0])) : 0.5;
    const vHi = Array.isArray(options.velocityRange) && Number.isFinite(options.velocityRange[1]) ? Math.max(vLo, Math.min(1, options.velocityRange[1])) : 0.9;
    const result: Step[] = [];
    let pos = Math.floor(notes.length / 2);
    let dir = 1;
    for (let i = 0; i < safeLength; i++) {
      if (Math.random() < restProbability) {
        result.push({ rest: true });
        continue;
      }
      const vel = vLo + Math.random() * (vHi - vLo);
      result.push({ note: notes[pos], duration, velocity: vvel(vel) });
      switch (direction) {
        case "up":
          pos = Math.min(pos + stepSize, notes.length - 1);
          break;
        case "down":
          pos = Math.max(pos - stepSize, 0);
          break;
        case "pendulum":
          pos += dir * stepSize;
          if (pos >= notes.length - 1 || pos <= 0) dir *= -1;
          pos = Math.max(0, Math.min(notes.length - 1, pos));
          break;
        default:
          pos += (Math.random() > 0.5 ? 1 : -1) * stepSize;
          pos = Math.max(0, Math.min(notes.length - 1, pos));
      }
    }
    return result;
  },
};

/** All scale notes from octave `lo` to `hi` inclusive. */
export function scaleNotes(key: string, scale: string, lo: number, hi: number): string[] {
  const root = Math.max(0, NOTE_NAMES.indexOf(normalizeNote(key)));
  const intervals = Object.hasOwn(SCALE_INTERVALS, scale) ? SCALE_INTERVALS[scale] : SCALE_INTERVALS.minor;
  const safeLo = Number.isFinite(lo) ? Math.max(-2, Math.min(10, Math.floor(lo))) : 0;
  const safeHi = Number.isFinite(hi) ? Math.max(safeLo, Math.min(10, Math.floor(hi))) : safeLo;
  const out: string[] = [];
  for (let oct = safeLo; oct <= safeHi; oct++) {
    for (const interval of intervals) {
      const idx = root + interval;
      out.push(`${NOTE_NAMES[idx % 12]}${oct + Math.floor(idx / 12)}`);
    }
  }
  return out;
}

function vvel(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Accepts "Db"/"D#" style spellings and maps them onto NOTE_NAMES. */
export function normalizeNote(name: string): string {
  const map: Record<string, string> = { Db: "C#", "D#": "Eb", Gb: "F#", "G#": "Ab", "A#": "Bb", Cb: "B", "E#": "F", Fb: "E", "B#": "C" };
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 32) return "";
  // Models write keys with mode suffixes, such as "F#M" or "Eb minor".
  const modeMatch = /^([A-Ga-g][#b]?)(?:\s+(?:major|minor|maj|min|m)|(?:major|minor|maj|min|m))?$/i.exec(trimmed);
  const base = modeMatch ? modeMatch[1] : trimmed;
  const cased = base.charAt(0).toUpperCase() + base.slice(1).toLowerCase();
  return Object.hasOwn(map, cased) ? map[cased] : cased;
}

/** Parses a notes argument that may arrive as JSON text or as an array. */
export function parseSteps(input: unknown, max = MAX_STEPS): Step[] {
  const raw = typeof input === "string" ? (JSON.parse(input) as unknown) : input;
  if (!Array.isArray(raw)) throw new Error("notes must be a JSON array of step objects");
  if (raw.length > max) throw new Error(`notes array exceeds maximum length of ${max} steps`);
  return raw.map((s) => {
    if (s === null || s === "-" || s === "." || s === "~") return { rest: true };
    if (typeof s === "string") {
      if (s.length > 32) throw new Error("step note must be a string (<= 32 chars) or an array of up to 16 bounded strings");
      return /^(x|X)$/.test(s) ? { hit: true } : { note: s };
    }
    if (typeof s === "number" || typeof s === "boolean") return s ? { hit: true } : { rest: true };
    if (typeof s === "object" && !Array.isArray(s)) {
      const o = s as Record<string, unknown>;
      const validNote =
        (typeof o.note === "string" && o.note.length <= 32) ||
        (Array.isArray(o.note) && o.note.length > 0 && o.note.length <= 16 && o.note.every((n) => typeof n === "string" && n.length <= 32));
      if (o.note !== undefined && !validNote) throw new Error("step note must be a string (<= 32 chars) or an array of up to 16 bounded strings");
      if (o.hit !== undefined && typeof o.hit !== "boolean") throw new Error("step hit must be a boolean");
      if (o.rest !== undefined && typeof o.rest !== "boolean") throw new Error("step rest must be a boolean");
      if (o.note === undefined && o.hit !== true && o.rest !== true) throw new Error('each step needs a "note", "hit": true or "rest": true');
      // Build a clean Step object containing only recognized keys (never forwarding __proto__/extra keys).
      const clean: Step = {};
      if (o.note !== undefined) clean.note = Array.isArray(o.note) ? [...o.note] : (o.note as string);
      if (o.hit !== undefined) clean.hit = o.hit as boolean;
      if (o.rest !== undefined) clean.rest = o.rest as boolean;
      // Numeric fields must be finite numbers (a string ratchet became NaN and silenced the step);
      // in-type values outside the documented range are clamped rather than rejected.
      const ranges: Array<[keyof Step, number, number]> = [["velocity", 0, 1], ["prob", 0, 1], ["nudge", -50, 50], ["ratchet", 1, 4], ["slide", 0, 10]];
      for (const [name, min, max] of ranges) {
        const value = Object.hasOwn(o, name) ? o[name] : undefined;
        if (value === undefined) continue;
        if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`step ${name} must be a number ${min}..${max}`);
        const clamped = Math.max(min, Math.min(max, name === "ratchet" ? Math.round(value) : value));
        (clean as Record<string, unknown>)[name] = clamped;
      }
      if (o.duration !== undefined) {
        if (typeof o.duration !== "string" || o.duration.length === 0 || o.duration.length > 16) {
          throw new Error('step duration must be a string (1..16 chars) such as "8n"');
        }
        const trimmedDur = o.duration.trim();
        const musicalMatch = /^([1-9]\d{0,2})([ntm])(\.?)$/.exec(trimmedDur);
        const secMatch = /^(\d+(?:\.\d+)?)s?$/.exec(trimmedDur);
        let validDuration = false;
        if (musicalMatch) {
          const qty = Number(musicalMatch[1]);
          const unit = musicalMatch[2];
          validDuration = unit === "m" ? qty >= 1 && qty <= 16 : qty >= 1 && qty <= 128;
        } else if (secMatch) {
          const secs = Number(secMatch[1]);
          validDuration = Number.isFinite(secs) && secs >= 0.001 && secs <= 30;
        }
        if (!validDuration) {
          throw new Error(`step duration "${o.duration}" is invalid or out of range (use e.g. "16n", "4n.", "2m", or 0.001..30s)`);
        }
        clean.duration = trimmedDur;
      }
      if (o.lock !== undefined) {
        if (typeof o.lock !== "boolean") throw new Error("step lock must be a boolean");
        clean.lock = o.lock;
      }
      if (o.cond !== undefined) {
        if (typeof o.cond !== "string" || o.cond.length > 24) {
          throw new Error('step cond must look like "n:of" or "!n:of", e.g. "1:4"');
        }
        const match = /^\s*(!?)(\d+):(\d+)\s*$/.exec(o.cond);
        if (!match) throw new Error('step cond must look like "n:of" or "!n:of", e.g. "1:4"');
        const negate = match[1] === "!";
        const n = Number(match[2]);
        const of = Number(match[3]);
        if (!Number.isSafeInteger(n) || !Number.isSafeInteger(of) || n < 1 || of < 1 || n > of) {
          throw new Error(`step cond "${o.cond}" is out of range: n must be 1..of with of > 0`);
        }
        clean.cond = `${negate ? "!" : ""}${n}:${of}`;
      }
      return clean;
    }
    if (typeof s === "object") throw new Error("a step must be an object, a note string, or a rest");
    return { rest: true };
  });
}

/** Repeats a short pattern to fill `bars` bars. */
export function expandToBars(notes: Step[], subdivision: Subdivision, bars: number, beatsPerBar = 4, unit = 4): Step[] {
  if (notes.length === 0) return [];
  const safeBars = Number.isFinite(bars) ? Math.max(1, Math.min(256, Math.floor(bars))) : 1;
  const total = Math.min(MAX_EXPANDED_STEPS, stepsPerBar(subdivision, beatsPerBar, unit) * safeBars);
  const out: Step[] = [];
  for (let i = 0; i < total; i++) out.push({ ...notes[i % notes.length] });
  return out;
}

/** Compact one-line rendering for logs and model context. */
export function describeSteps(steps: Step[], max = 64): string {
  return steps
    .slice(0, max)
    .map((s) => {
      if (s.rest) return "-";
      let t = s.hit ? "x" : Array.isArray(s.note) ? s.note.join("+") : (s.note ?? "?");
      if (s.ratchet && s.ratchet > 1) t += `*${s.ratchet}`;
      if (s.prob !== undefined && s.prob < 1) t += `?${Math.round(s.prob * 100)}`;
      if (s.cond) t += `[${s.cond}]`;
      return t;
    })
    .join(" ");
}
