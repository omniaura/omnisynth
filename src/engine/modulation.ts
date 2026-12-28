import * as Tone from "tone";

/**
 * Mod matrix. Sources produce a 0..1 (or -1..1 bipolar) value; targets are
 * parameter paths resolved by the engine (`resolveParam`). Audio-rate LFOs
 * connect straight to Tone Signals; everything else is sampled by a 32n tick.
 */

export type LfoShape = "sine" | "triangle" | "sawtooth" | "square" | "random" | "sh";

export type ModSource =
  | { type: "lfo"; rate: string | number; shape?: LfoShape; phase?: number }
  | { type: "follower"; track: string; attack?: number; release?: number; invert?: boolean }
  | { type: "random"; rate: string | number; smooth?: number }
  | { type: "steps"; values: number[]; rate: string | number }
  | { type: "band"; band: 0 | 1 | 2 | 3 }
  | { type: "macro"; name: string }
  | { type: "bar" } // 0..1 position within the current section
  | { type: "section" }; // 0..1 position within the arrangement

export interface Modulation {
  id: string;
  source: ModSource;
  /** Parameter path, e.g. "acid.fx.0.frequency", "pad.volume", "master.fx.1.wet". */
  target: string;
  /** Range of the modulated parameter: value = offset + depth * source. */
  depth: number;
  offset: number;
  /** Shapes the 0..1 source: 1 linear, 2 squared (slow start), 0.5 sqrt. */
  curve?: number;
  /** True when the source is -1..1 (LFO) rather than 0..1. */
  bipolar?: boolean;
}

export interface ParamHandle {
  path: string;
  /** Current value getter. */
  get(): number;
  /** Set a value (immediate or ramped). */
  set(value: number, rampSeconds?: number): void;
  /** Underlying Tone Signal/Param when the target is audio-rate. */
  signal?: Tone.Signal<"number"> | Tone.Param<"number"> | Tone.Signal<"frequency"> | Tone.Param<"frequency"> | Tone.Signal<"decibels"> | Tone.Param<"decibels">;
  /** Call before connecting anything to `signal`: an idle knob's signal is unplugged (see resting.ts). */
  wake?(): void;
  min: number;
  max: number;
  unit?: string;
}

export interface Automation {
  id: string;
  target: string;
  from: number;
  to: number;
  bars: number;
  curve?: "linear" | "exponential";
  startedAtBar?: number;
}

type ParamResolver = (path: string) => ParamHandle | null;
type FollowerSource = (trackId: string) => Tone.ToneAudioNode | null;

interface Live {
  mod: Modulation;
  lfo?: Tone.LFO;
  /** The signal an audio-rate LFO drives, and its value before Tone zeroed it on connect. */
  lfoTarget?: ParamHandle["signal"];
  lfoBase?: number;
  /** The handle the sampled path writes, and its value before the first write (restored on remove). */
  sampledHandle?: ParamHandle;
  sampledBase?: number;
  /** Last value the sampled path wrote; restore only if nothing else changed the target since. */
  sampledLast?: number;
  /** Follower envelope with separate attack/release (the meter only supplies the raw level). */
  envelope?: number;
  envelopeAt?: number;
  follower?: Tone.Meter;
  followerGain?: Tone.Gain;
  /** Live node feeding the follower tap; disconnected on teardown so no stale edges accumulate. */
  followerSrc?: Tone.ToneAudioNode;
  /** Cached target handle; cleared by invalidate() when the node graph changes. */
  handle?: ParamHandle | null;
  phase: number;
  shValue: number;
  lastStep: number;
  smoothed: number;
}

export const MAX_MODULATIONS = 128;
export const MAX_AUTOMATIONS = 128;
export const MAX_MACROS = 128;
const MAX_LFO_HZ = 2000;

const UNSAFE_MOD_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

function isSafeModKey(key: unknown): key is string {
  return typeof key === "string" && key.length > 0 && key.length <= 128 && !UNSAFE_MOD_KEYS.has(key);
}

export class ModMatrix {
  readonly mods = new Map<string, Live>();
  readonly automations = new Map<string, Automation>();
  readonly macros = new Map<string, number>();
  readonly values = new Map<string, number>();
  private tick: Tone.Loop | null = null;
  private bands = [0, 0, 0, 0];
  private barPos = 0;
  private sectionPos = 0;
  private onValues: ((v: Record<string, number>) => void) | null = null;

  constructor(
    private resolve: ParamResolver,
    private followerSource: FollowerSource,
  ) {}

  start(): void {
    if (this.tick) return;
    this.tick = new Tone.Loop((time) => this.step(time), "32n").start(0);
    // Audio-rate LFOs follow the tick: start waiting ones, and re-attach any stop() released.
    for (const live of this.mods.values()) {
      if (live.lfo) {
        if (live.lfo.state !== "started") live.lfo.start();
        continue;
      }
      if (!audioRateLfo(live.mod)) continue;
      const handle = this.resolve(live.mod.target);
      if (handle?.signal) this.startAudioLfo(live, handle);
    }
  }

  stop(): void {
    this.tick?.stop();
    this.tick?.dispose();
    this.tick = null;
    // Release audio-rate targets back to their pre-LFO values while stopped; start() re-attaches.
    for (const live of this.mods.values()) this.stopAudioLfo(live, true);
  }

  setBands(bands: number[]): void {
    this.bands = bands;
  }
  setPositions(bar: number, section: number): void {
    this.barPos = bar;
    this.sectionPos = section;
  }
  setMacro(name: string, value: number): void {
    if (!isSafeModKey(name)) throw new Error(`invalid macro name "${String(name)}"`);
    if (!Number.isFinite(value)) return;
    if (!this.macros.has(name) && this.macros.size >= MAX_MACROS) {
      throw new Error(`macro limit reached (maximum ${MAX_MACROS})`);
    }
    this.macros.set(name, Math.max(0, Math.min(1, value)));
  }
  /** Receive live modulation values; returns an unsubscribe. */
  subscribe(cb: (v: Record<string, number>) => void): () => void {
    this.onValues = cb;
    return () => {
      if (this.onValues === cb) this.onValues = null;
    };
  }

  add(mod: Modulation): Modulation {
    if (!isSafeModKey(mod.id)) throw new Error(`invalid modulation id "${String(mod.id)}"`);
    if (!Number.isFinite(mod.depth) || !Number.isFinite(mod.offset)) {
      throw new Error("modulation depth and offset must be finite numbers");
    }
    if (mod.curve !== undefined && (!Number.isFinite(mod.curve) || mod.curve <= 0 || mod.curve > 16)) {
      throw new Error("modulation curve must be > 0 and <= 16");
    }
    if (!this.mods.has(mod.id) && this.mods.size >= MAX_MODULATIONS) {
      throw new Error(`modulation limit reached (maximum ${MAX_MODULATIONS})`);
    }
    const source = parseModSource(mod.source);
    const normalized: Modulation = { ...mod, source };
    const handle = this.resolve(normalized.target);
    if (!handle) throw new Error(`unknown parameter "${normalized.target}"`);
    if (normalized.source.type === "follower" && !this.followerSource(normalized.source.track)) {
      throw new Error(`follower: unknown track "${normalized.source.track}"`);
    }
    this.remove(normalized.id);
    const live: Live = { mod: normalized, phase: 0, shValue: Math.random(), lastStep: -1, smoothed: 0 };

    if (normalized.source.type === "lfo") {
      const audioRate = handle.signal && audioRateLfo(normalized);
      if (audioRate) this.startAudioLfo(live, handle);
    } else if (normalized.source.type === "follower") {
      const src = this.followerSource(normalized.source.track);
      if (!src) throw new Error(`follower: unknown track "${normalized.source.track}"`);
      this.attachFollower(live, src);
    }
    this.mods.set(normalized.id, live);
    return normalized;
  }

  remove(id: string): boolean {
    const live = this.mods.get(id);
    if (!live) return false;
    this.stopAudioLfo(live, true);
    this.detachFollower(live);
    // The sampled path overwrote its target every tick; put back the value it had before.
    if (live.sampledHandle && live.sampledBase !== undefined) {
      try {
        // If an automation or the user moved the target since our last write, keep their value.
        const current = live.sampledHandle.get();
        const untouched = live.sampledLast === undefined || Math.abs(current - live.sampledLast) <= 1e-3 * Math.max(1, Math.abs(live.sampledLast));
        if (untouched) live.sampledHandle.set(live.sampledBase, 0.03);
      } catch {
        /* target node already disposed with its track */
      }
    }
    this.mods.delete(id);
    this.values.delete(id);
    return true;
  }

  /** Drop modulations/automations that point at a track being removed. */
  removeForTrack(trackId: string): void {
    for (const [id, live] of [...this.mods]) {
      const src = live.mod.source;
      if (live.mod.target.startsWith(`${trackId}.`) || (src.type === "follower" && src.track === trackId)) this.remove(id);
    }
    for (const [id, a] of [...this.automations]) if (a.target.startsWith(`${trackId}.`)) this.automations.delete(id);
  }

  /** Point everything at new paths after effects moved; null drops it. Returns the dropped ids. */
  retarget(follow: (path: string) => string | null): string[] {
    const dropped: string[] = [];
    for (const [id, live] of [...this.mods]) {
      const target = follow(live.mod.target);
      if (target === null) {
        this.remove(id);
        dropped.push(id);
      } else if (target !== live.mod.target) live.mod = { ...live.mod, target };
    }
    for (const [id, automation] of [...this.automations]) {
      const target = follow(automation.target);
      if (target === null) {
        this.automations.delete(id);
        dropped.push(id);
      } else if (target !== automation.target) this.automations.set(id, { ...automation, target });
    }
    return dropped;
  }

  clear(): void {
    for (const id of [...this.mods.keys()]) this.remove(id);
    this.automations.clear();
  }

  list(): Modulation[] {
    return [...this.mods.values()].map((l) => l.mod);
  }

  addAutomation(a: Automation, currentBar: number): void {
    if (!isSafeModKey(a.id)) throw new Error(`invalid automation id "${String(a.id)}"`);
    if (!this.resolve(a.target)) throw new Error(`unknown parameter "${a.target}"`);
    if (!Number.isFinite(a.from) || !Number.isFinite(a.to)) throw new Error("automation from/to must be finite numbers");
    const bars = Number.isFinite(a.bars) ? Math.max(1, Math.min(256, Math.floor(a.bars))) : 4;
    if (this.automations.size >= MAX_AUTOMATIONS && !this.automations.has(a.id)) throw new Error(`automation limit reached (maximum ${MAX_AUTOMATIONS})`);
    this.automations.set(a.id, { ...a, bars, startedAtBar: currentBar });
  }

  removeAutomation(id: string): boolean {
    return this.automations.delete(id);
  }

  /** Called by the engine on every bar with the global bar counter. */
  onBar(bar: number, secondsPerBar: number): void {
    for (const [id, a] of [...this.automations]) {
      const start = a.startedAtBar ?? bar;
      const elapsed = bar - start;
      const handle = this.resolve(a.target);
      if (!handle) {
        this.automations.delete(id);
        continue;
      }
      if (elapsed >= a.bars) {
        handle.set(a.to, 0.05);
        this.automations.delete(id);
        continue;
      }
      const t0 = elapsed / a.bars;
      const t1 = (elapsed + 1) / a.bars;
      const shape = (t: number) => (a.curve === "exponential" ? t * t : t);
      const v0 = a.from + (a.to - a.from) * shape(t0);
      const v1 = a.from + (a.to - a.from) * shape(t1);
      handle.set(v0, 0);
      handle.set(v1, secondsPerBar);
    }
  }

  private sourceValue(live: Live, time: number): number | null {
    const s = live.mod.source;
    switch (s.type) {
      case "lfo": {
        if (live.lfo) return null; // audio-rate, nothing to do per tick
        const rawHz = typeof s.rate === "number" ? s.rate : 1 / Tone.Time(s.rate).toSeconds();
        if (!Number.isFinite(rawHz) || rawHz <= 0) return 0;
        const hz = Math.min(MAX_LFO_HZ, rawHz);
        const period = 1 / Math.max(0.001, hz);
        const ph = ((((time % period) / period + (s.phase ?? 0) / 360) % 1) + 1) % 1;
        if (s.shape === "sh" || s.shape === "random") {
          const step = Math.floor(time / period);
          if (step !== live.lastStep) {
            live.lastStep = step;
            live.shValue = Math.random();
          }
          return live.shValue;
        }
        switch (s.shape ?? "sine") {
          case "sine":
            return 0.5 + 0.5 * Math.sin(2 * Math.PI * ph);
          case "triangle":
            return ph < 0.5 ? 2 * ph : 2 * (1 - ph);
          case "square":
            return ph < 0.5 ? 1 : 0;
          default:
            return ph;
        }
      }
      case "follower": {
        const v = live.follower ? (live.follower.getValue() as number) : 0;
        const level = Math.min(1, Math.max(0, v * 4));
        // One-pole envelope with separate attack (rising) and release (falling) times.
        const env = live.envelope ?? level;
        const dt = live.envelopeAt === undefined ? 0 : Math.max(0, time - live.envelopeAt);
        const tau = level > env ? followerTime(s.attack, 0.01) : followerTime(s.release, 0.15);
        const n = dt === 0 ? env : env + (level - env) * (1 - Math.exp(-dt / Math.max(0.001, tau)));
        live.envelope = n;
        live.envelopeAt = time;
        return s.invert ? 1 - n : n;
      }
      case "random": {
        const rawHz = typeof s.rate === "number" ? s.rate : 1 / Tone.Time(s.rate).toSeconds();
        if (!Number.isFinite(rawHz) || rawHz <= 0) return 0;
        const hz = Math.min(MAX_LFO_HZ, rawHz);
        const step = Math.floor(time * hz);
        if (step !== live.lastStep) {
          live.lastStep = step;
          live.shValue = Math.random();
        }
        const sm = Math.max(0, Math.min(0.98, s.smooth ?? 0.6));
        live.smoothed = live.smoothed * sm + live.shValue * (1 - sm);
        return live.smoothed;
      }
      case "steps": {
        if (!s.values.length) return 0;
        const sec = typeof s.rate === "number" ? 1 / s.rate : Tone.Time(s.rate).toSeconds();
        if (!Number.isFinite(sec) || sec <= 0) return 0;
        const idx = ((Math.floor(time / sec) % s.values.length) + s.values.length) % s.values.length;
        return Math.max(0, Math.min(1, s.values[idx]));
      }
      case "band":
        return this.bands[s.band] ?? 0;
      case "macro":
        return this.macros.get(s.name) ?? 0;
      case "bar":
        return this.barPos;
      case "section":
        return this.sectionPos;
    }
  }

  private step(time: number): void {
    const now = Tone.getTransport().seconds;
    // Skip catch-up ticks after a stall; the next on-time tick resumes modulation.
    if (time < Tone.now() - 0.08) return;
    const snapshot = Object.create(null) as Record<string, number>;
    for (const live of this.mods.values()) {
      const raw = this.sourceValue(live, now);
      if (raw === null) continue;
      const m = live.mod;
      let v = Math.max(0, Math.min(1, raw));
      if (m.curve && m.curve !== 1) v = Math.pow(v, m.curve);
      const value = m.offset + m.depth * (m.bipolar ? v * 2 - 1 : v);
      if (live.handle === undefined) live.handle = this.resolve(m.target);
      const handle = live.handle;
      if (!handle) continue;
      const clamped = Math.max(handle.min, Math.min(handle.max, value));
      // The same knob under a new handle (another effect moved) still has its original value saved.
      if (live.sampledHandle?.signal && live.sampledHandle.signal === handle.signal) live.sampledHandle = handle;
      else if (live.sampledHandle !== handle) {
        live.sampledHandle = handle;
        try {
          live.sampledBase = handle.get();
        } catch {
          live.handle = undefined;
          live.sampledHandle = undefined;
          live.sampledBase = undefined;
          continue;
        }
      }
      try {
        handle.set(clamped, 0.03);
      } catch {
        continue;
      }
      live.sampledLast = clamped;
      this.values.set(m.id, clamped);
      snapshot[m.id] = clamped;
    }
    if (this.onValues) Tone.getDraw().schedule(() => this.onValues?.(snapshot), time);
  }

  /** Forget cached parameter handles (tracks or master chain were rebuilt). */
  invalidate(): void {
    for (const live of this.mods.values()) {
      live.handle = undefined;
      this.stopAudioLfo(live, false);
      const source = live.mod.source;
      if (source.type === "follower") {
        this.detachFollower(live);
        const src = this.followerSource(source.track);
        if (src) this.attachFollower(live, src);
        continue;
      }
      if (!audioRateLfo(live.mod)) continue;
      const handle = this.resolve(live.mod.target);
      if (handle?.signal) this.startAudioLfo(live, handle);
    }
  }

  /**
   * Drive an audio-rate parameter with a Tone.LFO spanning the same endpoints
   * as the sampled path. Connecting zeroes the parameter (Tone's connectSignal
   * makes the LFO's output absolute), so the prior value is kept to restore
   * when the modulation is removed.
   */
  private startAudioLfo(live: Live, handle: ParamHandle): void {
    // Connecting zeroes the target, so attach only while the matrix runs; start() attaches the rest.
    if (!this.tick) return;
    const mod = live.mod;
    const source = mod.source as Extract<ModSource, { type: "lfo" }>;
    const a = mod.offset + (mod.bipolar ? -Math.abs(mod.depth) : Math.min(0, mod.depth));
    const b = mod.offset + (mod.bipolar ? Math.abs(mod.depth) : Math.max(0, mod.depth));
    const lo = Math.max(handle.min, Math.min(handle.max, a));
    const hi = Math.max(handle.min, Math.min(handle.max, b));
    // Same node as before (e.g. invalidate on an unchanged master chain): it still reads 0, keep the saved base.
    live.lfoBase = live.lfoTarget === handle.signal && live.lfoBase !== undefined ? live.lfoBase : handle.get();
    live.lfoTarget = handle.signal;
    // audioRateLfo() admits only numeric (Hz) rates; tempo-synced ones stay sampled.
    const frequency = Math.max(0.001, Math.min(MAX_LFO_HZ, source.rate as number));
    const lfo = new Tone.LFO({ frequency, min: lo, max: hi, type: (source.shape ?? "sine") as Tone.ToneOscillatorType });
    if (source.phase) lfo.phase = source.phase;
    handle.wake?.();
    lfo.connect(handle.signal as unknown as Tone.InputNode);
    lfo.start();
    live.lfo = lfo;
  }

  /** Dispose an audio-rate LFO; with `restore`, put the parameter back to its pre-LFO value. */
  private stopAudioLfo(live: Live, restore: boolean): void {
    if (!live.lfo) return;
    live.lfo.stop();
    live.lfo.dispose();
    live.lfo = undefined;
    if (!restore) return;
    const handle = this.resolve(live.mod.target);
    if (handle && handle.signal === live.lfoTarget && live.lfoBase !== undefined) handle.set(live.lfoBase);
    live.lfoTarget = undefined;
    live.lfoBase = undefined;
  }

  /** A lightly smoothed meter supplies the level; sourceValue applies attack/release. */
  private attachFollower(live: Live, src: Tone.ToneAudioNode): void {
    const follower = new Tone.Meter({ normalRange: true, smoothing: 0.2 });
    const tap = new Tone.Gain(1);
    src.connect(tap);
    tap.connect(follower);
    live.follower = follower;
    live.followerGain = tap;
    live.followerSrc = src;
  }

  private detachFollower(live: Live): void {
    if (live.followerSrc && live.followerGain) {
      try {
        live.followerSrc.disconnect(live.followerGain);
      } catch {
        /* source already disposed with its track */
      }
    }
    live.follower?.dispose();
    live.followerGain?.dispose();
    live.follower = undefined;
    live.followerGain = undefined;
    live.followerSrc = undefined;
  }
}

function followerTime(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function linearCurve(mod: Modulation): boolean {
  return !mod.curve || mod.curve === 1;
}

/**
 * Whether an LFO can run as an audio-rate Tone.LFO. Sample-and-hold and random
 * shapes, non-linear curves and tempo-synced rates ("4n", "1m") stay on the
 * sampled path: it applies the curve and re-reads Tone.Time(rate) every tick, so
 * it follows BPM changes that a fixed-frequency oscillator would not.
 */
function audioRateLfo(mod: Modulation): boolean {
  const source = mod.source;
  return source.type === "lfo" && source.shape !== "sh" && source.shape !== "random" && typeof source.rate === "number" && linearCurve(mod);
}

export function parseModSource(input: unknown): ModSource {
  const raw = (typeof input === "string" ? JSON.parse(input) : input) as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || typeof raw.type !== "string") throw new Error("source must be an object with a type");
  const isRate = typeof raw.rate === "string" || typeof raw.rate === "number";
  switch (raw.type) {
    case "lfo":
    case "random":
    case "steps": {
      if (!isRate) {
        throw new Error(`source "${raw.type}" requires a positive rate (<= ${MAX_LFO_HZ} Hz)`);
      }
      if (typeof raw.rate === "number" && (!Number.isFinite(raw.rate) || raw.rate <= 0 || raw.rate > MAX_LFO_HZ)) {
        throw new Error(`source "${raw.type}" requires a positive rate (<= ${MAX_LFO_HZ} Hz)`);
      }
      if (typeof raw.rate === "string") {
        const trimmedRate = raw.rate.trim();
        if (!trimmedRate || trimmedRate.length > 16) {
          throw new Error(`source "${raw.type}" requires a positive rate (<= ${MAX_LFO_HZ} Hz)`);
        }
        const seconds = Tone.Time(trimmedRate).toSeconds();
        if (!Number.isFinite(seconds) || seconds <= 0 || 1 / seconds > MAX_LFO_HZ) {
          throw new Error(`source "${raw.type}" requires a positive rate (<= ${MAX_LFO_HZ} Hz)`);
        }
      }
      if (raw.type === "random" && raw.smooth !== undefined && (typeof raw.smooth !== "number" || !Number.isFinite(raw.smooth) || raw.smooth < 0 || raw.smooth > 0.99)) {
        throw new Error('source "random" smooth must be a finite number in 0..0.99');
      }
      if (raw.type === "steps" && (!Array.isArray(raw.values) || raw.values.length > 4096 || !raw.values.every((value) => typeof value === "number" && Number.isFinite(value)))) {
        throw new Error('source "steps" requires up to 4096 finite numeric values');
      }
      if (raw.type === "lfo" && raw.shape !== undefined && (typeof raw.shape !== "string" || !["sine", "triangle", "sawtooth", "square", "random", "sh"].includes(raw.shape))) throw new Error('source "lfo" has an invalid shape');
      if (raw.type === "lfo" && raw.phase !== undefined && (typeof raw.phase !== "number" || !Number.isFinite(raw.phase))) throw new Error('source "lfo" requires a finite phase');
      break;
    }
    case "follower":
      if (!isSafeModKey(raw.track)) throw new Error('source "follower" requires a valid track id');
      for (const key of ["attack", "release"] as const) {
        const v = raw[key];
        if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) throw new Error(`source "follower" ${key} must be a non-negative number of seconds`);
      }
      break;
    case "band":
      if (raw.band !== 0 && raw.band !== 1 && raw.band !== 2 && raw.band !== 3) throw new Error('source "band" requires band 0..3');
      break;
    case "macro":
      if (!isSafeModKey(raw.name)) throw new Error('source "macro" requires a valid name');
      break;
    case "bar":
    case "section":
      break;
    default:
      throw new Error(`unknown modulation source type "${raw.type}"`);
  }
  return raw as unknown as ModSource;
}

export const MOD_SOURCE_DOC = `Sources:
{"type":"lfo","rate":"1m","shape":"sine"} tempo-synced ("4m","1m","2n","4n","8n") or Hz; shapes sine|triangle|sawtooth|square|random|sh; set bipolar:true for -1..1
{"type":"follower","track":"kick","attack":0.005,"release":0.12,"invert":true} envelope follower — invert:true for sidechain ducking
{"type":"random","rate":"8n","smooth":0.7} smoothed random walk   {"type":"steps","values":[0,0.5,1,0.25],"rate":"4n"} mod lane
{"type":"band","band":0} live audio band 0 bass..3 treble   {"type":"macro","name":"intensity"} 0..1 knob set with set_macro
{"type":"bar"} 0..1 position in the current section   {"type":"section"} 0..1 position through the arrangement
value = offset + depth * source (clamped to the parameter's range). curve 2 = slow start, 0.5 = fast start.`;
