/**
 * Headless render page for the `omnisynth` CLI. It runs inside headless
 * Chromium (driven by Playwright from cli/render.ts) and renders Strudel
 * patterns and OmniSynth Tone songs through OfflineAudioContext, so audio is
 * produced faster than real time and without an audio device.
 *
 * Strudel: the same 1.3 packages the app's Strudel frame uses (core, mini,
 * tonal, transpiler, webaudio/superdough) plus @strudel/soundfonts, imported
 * as separate modules so General MIDI instruments register into the same
 * sound map. The offline renderer is a variant of upstream
 * `renderPatternAudio` that returns the rendered buffer instead of
 * downloading it through an <a> tag.
 *
 * Tone: the real OmniSynth engine (src/engine/engine.ts) on a Tone
 * OfflineContext that stays the global context for the whole render, so the
 * engine's own Transport/section/meter logic runs unchanged.
 */
import * as core from "@strudel/core";
import * as mini from "@strudel/mini";
import * as tonal from "@strudel/tonal";
import * as transpilerModule from "@strudel/transpiler";
import * as webaudio from "@strudel/webaudio";
import * as soundfonts from "@strudel/soundfonts";
import * as Tone from "tone";
import { AudioEngine, type SongFile } from "../../src/engine/engine";
import { BUILTIN_INSTRUMENTS, INSTRUMENT_PRESETS } from "../../src/engine/presets";

declare global {
  interface Window {
    __omnisynthReseed?: (seed: number) => void;
    omnisynthRender: typeof api;
  }
}

type Hap = {
  value: unknown;
  whole?: { begin: { valueOf(): number } };
  duration: { valueOf(): number };
  hasOnset(): boolean;
  ensureObjectValue(): void;
  context: Record<string, unknown>;
};
type StrudelPattern = {
  queryArc(begin: number, end: number, controls?: Record<string, unknown>): Hap[];
  seed?: (n: number) => StrudelPattern;
  withState(f: (state: { setControls(c: Record<string, unknown>): unknown }) => unknown): StrudelPattern;
};

interface Rendered {
  channels: Float32Array[];
  sampleRate: number;
}

const results = new Map<string, Rendered>();
const logs: string[] = [];
const pushLog = (message: string) => {
  if (logs.length < 500) logs.push(message);
};
document.addEventListener("strudel.log", (event) => {
  const detail = (event as CustomEvent<{ message?: string; type?: string }>).detail;
  if (detail?.message && (detail.type === "error" || detail.type === "warning" || /error|not found|failed/i.test(detail.message))) pushLog(detail.message);
});
const warn = console.warn.bind(console);
console.warn = (...args: unknown[]) => {
  pushLog(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "));
  warn(...args);
};

// --- Strudel scope (mirrors @strudel/core repl's injected helpers) ---
let cps = 0.5;
let cpsLocked = false;
/** setMaxPolyphony(n) from the code; offline renders otherwise never steal voices. */
let userPolyphony: number | undefined;
let pPatterns: Record<string, StrudelPattern> = {};
let anonymousIndex = 0;
let allTransforms: Array<(p: StrudelPattern) => StrudelPattern> = [];
let eachTransform: ((p: StrudelPattern) => StrudelPattern) | undefined;
const pendingLoads: Array<Promise<unknown>> = [];
const unpure = (value: unknown): number => {
  const v = value as { _Pattern?: boolean; __pure?: number } | number;
  return typeof v === "object" && v?._Pattern ? Number(v.__pure) : Number(v);
};
const track = <T>(promise: Promise<T>): Promise<T> => {
  pendingLoads.push(promise);
  return promise;
};
const resetScope = () => {
  pPatterns = {};
  anonymousIndex = 0;
  allTransforms = [];
  eachTransform = undefined;
};

const VISUAL_METHODS = ["pianoroll", "_pianoroll", "punchcard", "_punchcard", "spiral", "_spiral", "scope", "_scope", "tscope", "fscope", "spectrum", "_spectrum", "wordfall", "pitchwheel", "_pitchwheel", "markcss", "draw", "onPaint"];

let initialized: Promise<void> | null = null;
function init(): Promise<void> {
  return (initialized ??= (async () => {
    mini.miniAllStrings();
    const extras = {
      setcps: (v: unknown) => {
        if (!cpsLocked) cps = unpure(v);
        return core.silence;
      },
      setcpm: (v: unknown) => {
        if (!cpsLocked) cps = unpure(v) / 60;
        return core.silence;
      },
      hush: () => {
        resetScope();
        return core.silence;
      },
      all: (transform: (p: StrudelPattern) => StrudelPattern) => {
        allTransforms.push(transform);
        return core.silence;
      },
      each: (transform: (p: StrudelPattern) => StrudelPattern) => {
        eachTransform = transform;
        return core.silence;
      },
      setMaxPolyphony: (n: unknown) => {
        const v = Math.floor(unpure(n));
        userPolyphony = Number.isFinite(v) && v > 0 ? v : undefined;
        return core.silence;
      },
      samples: (...args: unknown[]) => track(webaudio.samples(...args)),
      aliasBank: (...args: unknown[]) => track(webaudio.aliasBank(...args)),
    };
    Object.assign(extras, { setCps: extras.setcps, setCpm: extras.setcpm });
    await core.evalScope(core, mini, tonal, webaudio, soundfonts, extras);
    const proto = core.Pattern.prototype as Record<string, unknown>;
    proto.p = function (this: StrudelPattern, id: string | number) {
      if (typeof id === "string" && (id.startsWith("_") || id.endsWith("_"))) return core.silence;
      let key = String(id);
      if (key.includes("$")) key = `${key}${anonymousIndex++}`;
      pPatterns[key] = this;
      return this;
    };
    proto.q = () => core.silence;
    for (let i = 1; i < 10; i++) {
      Object.defineProperty(proto, `d${i}`, { get() { return (this as { p(id: number): unknown }).p(i); }, configurable: true });
      Object.defineProperty(proto, `p${i}`, { get() { return (this as { p(id: number): unknown }).p(i); }, configurable: true });
      proto[`q${i}`] = core.silence;
    }
    // Visual-only methods are accepted and ignored when rendering audio.
    for (const name of VISUAL_METHODS) proto[name] = function (this: unknown) { return this; };
    core.register("cpm", function (value: number, pat: { _fast(n: number): unknown }) {
      return pat._fast(value / 60 / cps);
    });
    core.setTime(() => 0);
    webaudio.registerSynthSounds();
    webaudio.registerZZFXSounds?.();
    soundfonts.registerSoundfonts();
  })());
}

async function evaluateCode(code: string, cpsOverride?: number): Promise<{ pattern: StrudelPattern | null; error: string | null; cps: number }> {
  await init();
  resetScope();
  cps = 0.5;
  cpsLocked = false;
  userPolyphony = undefined;
  if (cpsOverride && cpsOverride > 0) {
    cps = cpsOverride;
    cpsLocked = true;
  }
  pendingLoads.length = 0;
  try {
    let { pattern } = (await core.evaluate(code, transpilerModule.transpiler)) as { pattern: StrudelPattern };
    const loads = await Promise.allSettled(pendingLoads);
    for (const load of loads) if (load.status === "rejected") pushLog(`sample bank failed to load: ${(load.reason as Error)?.message ?? load.reason}`);
    if (Object.keys(pPatterns).length) {
      let patterns: StrudelPattern[] = [];
      let soloActive = false;
      for (const [key, value] of Object.entries(pPatterns)) {
        const solo = key.length > 1 && key.startsWith("S");
        if (solo && !soloActive) {
          patterns = [];
          soloActive = true;
        }
        if (!soloActive || solo) patterns.push(value.withState((state) => state.setControls({ id: key })));
      }
      if (eachTransform) patterns = patterns.map((p) => eachTransform!(p));
      pattern = core.stack(...patterns);
    } else if (eachTransform) pattern = eachTransform(pattern);
    for (const transform of allTransforms) pattern = transform(pattern);
    if (!core.isPattern(pattern)) return { pattern: null, error: "Code did not produce a Strudel pattern. End with a pattern expression (e.g. stack(...)) or use $: labels.", cps };
    if (!Number.isFinite(cps) || cps <= 0) return { pattern: null, error: `Invalid tempo: cps=${cps}. Use setcpm(BPM/4) or setcps(n) with a positive number.`, cps };
    return { pattern, error: null, cps };
  } catch (error) {
    return { pattern: null, error: error instanceof Error ? error.message : String(error), cps };
  }
}

function soundName(value: Record<string, unknown>): string | null {
  let s = value.s ?? value.sound;
  if (s == null) {
    if (value.note != null || value.freq != null || value.n != null) s = "triangle";
    else return null;
  }
  let name = String(s);
  if (name.includes(":")) name = name.split(":")[0];
  if (value.bank) name = `${value.bank}_${name}`;
  return name.toLowerCase();
}

function onsetHaps(pattern: StrudelPattern, begin: number, end: number, cpsValue: number): Hap[] {
  return pattern
    .queryArc(begin, end, { _cps: cpsValue })
    .filter((hap) => hap.hasOnset())
    .sort((a, b) => a.whole!.begin.valueOf() - b.whole!.begin.valueOf());
}

async function check(opts: { code: string; cps?: number; cycles?: number; banks?: string[]; seed?: number }) {
  await loadBanks(opts.banks ?? []);
  logs.length = 0;
  window.__omnisynthReseed?.(opts.seed ?? 0);
  const { pattern, error, cps: tempo } = await evaluateCode(opts.code, opts.cps);
  if (!pattern) return { ok: false, error, cps: tempo, logs: [...logs] };
  const cycles = Math.max(1, Math.min(256, Math.round(opts.cycles ?? 8)));
  const known = webaudio.soundMap.get() as Record<string, { data?: { type?: string } }>;
  const eventsPerCycle: number[] = [];
  const sounds: Record<string, { events: number; type: string }> = {};
  const unknown = new Set<string>();
  const orbits = new Set<number>();
  const valueErrors = new Set<string>();
  let queryError: string | null = null;
  try {
    for (let c = 0; c < cycles; c++) {
      const haps = onsetHaps(pattern, c, c + 1, tempo);
      eventsPerCycle.push(haps.length);
      for (const hap of haps) {
        if (typeof hap.value !== "object" || hap.value === null) {
          valueErrors.add(`event value "${String(hap.value)}" is not an object: append .s() or .note()`);
          continue;
        }
        const value = hap.value as Record<string, unknown>;
        orbits.add(Number(value.orbit ?? 1));
        const name = soundName(value);
        if (!name) {
          valueErrors.add(`event has no sound or note: ${JSON.stringify(value).slice(0, 120)}`);
          continue;
        }
        const entry = known[name];
        if (!entry) unknown.add(name);
        sounds[name] ??= { events: 0, type: entry?.data?.type ?? "unknown" };
        sounds[name].events++;
      }
    }
  } catch (err) {
    queryError = err instanceof Error ? err.message : String(err);
  }
  const errors = [...(queryError ? [queryError] : []), ...[...unknown].map((n) => `sound "${n}" is not loaded (check spelling, bank, or add samples(...) / --samples)`), ...valueErrors];
  const silentCycles = eventsPerCycle.filter((n) => n === 0).length;
  return {
    ok: errors.length === 0,
    error: errors[0] ?? null,
    errors,
    cps: tempo,
    bpm4: Math.round(tempo * 240 * 1000) / 1000,
    secondsPerCycle: 1 / tempo,
    cycles,
    eventsPerCycle,
    totalEvents: eventsPerCycle.reduce((a, b) => a + b, 0),
    silentCycles,
    sounds,
    orbits: [...orbits].sort((a, b) => a - b),
    logs: [...logs],
  };
}

const loadedBanks = new Set<string>();
async function loadBanks(banks: string[]): Promise<void> {
  await init();
  for (const spec of banks) {
    if (loadedBanks.has(spec)) continue;
    const [kind, url] = spec.startsWith("alias:") ? ["alias", spec.slice(6)] : ["samples", spec];
    if (kind === "alias") await webaudio.aliasBank(url);
    else await webaudio.samples(url);
    loadedBanks.add(spec);
  }
}

/**
 * Deterministic offline rendering. Superdough and Tone release finished voices
 * from `ended` handlers on the main thread (disconnect, cancelScheduledValues
 * at context.currentTime). A BiquadFilter or WaveShaper still rings after its
 * source stops, so when those handlers run at whatever position the audio
 * thread has reached, the tail is cut at a different frame each run and the
 * output differs in the last bits. Here `ended` handlers are queued while an
 * offline render runs, and the render suspends at fixed times; each suspension
 * runs the queued handlers, so every graph change lands on the same frame.
 */
const SUSPEND_EVERY_SECONDS = 0.1;
const endedQueue: Array<() => void> = [];
let deferEnded = false;
(() => {
  const proto = AudioScheduledSourceNode.prototype as AudioScheduledSourceNode & { __omnisynthEnded?: boolean };
  const add = EventTarget.prototype.addEventListener;
  const defer = (run: () => void) => {
    if (deferEnded) endedQueue.push(run);
    else run();
  };
  proto.addEventListener = function (this: AudioScheduledSourceNode, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
    if (type !== "ended" || !listener) return add.call(this, type, listener, options);
    const wrapped = function (this: AudioScheduledSourceNode, event: Event) {
      defer(() => (typeof listener === "function" ? listener.call(this, event) : listener.handleEvent(event)));
    };
    return add.call(this, type, wrapped, options);
  } as typeof proto.addEventListener;
  const handlers = new WeakMap<object, ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null>();
  Object.defineProperty(proto, "onended", {
    configurable: true,
    get(this: AudioScheduledSourceNode) {
      return handlers.get(this) ?? null;
    },
    set(this: AudioScheduledSourceNode, fn: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null) {
      if (!handlers.has(this)) {
        add.call(this, "ended", (event: Event) => {
          const handler = handlers.get(this);
          if (handler) defer(() => handler.call(this, event));
        });
      }
      handlers.set(this, fn);
    },
  });
})();

/**
 * Superdough builds reverb impulse responses on a side OfflineAudioContext and
 * assigns convolver.buffer from a callback. Track convolvers still waiting for
 * their IR so a render starts only once every IR is in place (otherwise the
 * reverb switches on at an arbitrary frame).
 */
const awaitingIR = new Set<ConvolverNode>();
(() => {
  type ReverbContext = BaseAudioContext & { createReverb?: (...args: unknown[]) => ConvolverNode & { generate(...g: unknown[]): void } };
  const proto = BaseAudioContext.prototype as ReverbContext;
  const create = proto.createReverb;
  const desc = Object.getOwnPropertyDescriptor(ConvolverNode.prototype, "buffer");
  if (!create || !desc?.set || !desc.get) return;
  Object.defineProperty(ConvolverNode.prototype, "buffer", {
    configurable: true,
    get(this: ConvolverNode) {
      return desc.get!.call(this);
    },
    set(this: ConvolverNode, value: AudioBuffer | null) {
      desc.set!.call(this, value);
      if (value) awaitingIR.delete(this);
    },
  });
  proto.createReverb = function (this: BaseAudioContext, ...args: unknown[]) {
    const convolver = create.apply(this, args);
    if (!args[4] && !convolver.buffer) awaitingIR.add(convolver);
    const generate = convolver.generate;
    convolver.generate = (...g: unknown[]) => {
      if (!g[4]) awaitingIR.add(convolver);
      generate(...g);
      if (convolver.buffer && g[4]) awaitingIR.delete(convolver);
    };
    return convolver;
  };
})();

async function impulseResponsesReady(timeoutMs = 30000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (awaitingIR.size && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 2));
  if (awaitingIR.size) pushLog(`${awaitingIR.size} reverb impulse responses were not ready before rendering`);
  awaitingIR.clear();
}

function flushEnded(): void {
  while (endedQueue.length) {
    try {
      endedQueue.shift()!();
    } catch (error) {
      pushLog(error instanceof Error ? error.message : String(error));
    }
  }
}

async function renderDeterministically<T>(context: OfflineAudioContext, start: () => Promise<T>): Promise<T> {
  const quantum = 128 / context.sampleRate;
  const step = Math.max(quantum, Math.round(SUSPEND_EVERY_SECONDS / quantum) * quantum);
  const settle = async () => {
    for (let i = 0; i < 2; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  for (let t = step; t < context.length / context.sampleRate; t += step) {
    void context.suspend(t).then(async () => {
      try {
        // Let already-posted `ended` events reach the queue, then apply them here.
        await settle();
        flushEnded();
      } finally {
        await context.resume();
      }
    });
  }
  deferEnded = true;
  try {
    return await start();
  } finally {
    deferEnded = false;
    flushEnded();
  }
}

interface VoiceOptions {
  tempo: number;
  /** Render span in seconds of the pattern timeline: [from, from + seconds + tail). */
  from: number;
  seconds: number;
  tail: number;
  sampleRate: number;
  seed: number;
  /** Voice limit (oldest voice fades out over 0.25 s when exceeded); undefined = unlimited. */
  maxPolyphony?: number;
  /** Stem pass: only voices on this orbit sound; ducking from other orbits still applies. */
  orbit?: number;
}

const orbitOf = (hap: Hap) => Number((hap.value as Record<string, unknown> | null)?.orbit ?? 1);

/**
 * Offline Strudel rendering, streamed. Voices are handed to superdough in onset
 * order a short window ahead of the render position, at fixed suspension
 * points, instead of all before rendering starts. That keeps the live graph
 * small (render time stays linear in length) and lets released voices leave
 * the graph. Superdough's own voice stealing (which assumes a live clock and,
 * offline, fades every earlier note from t=0) is disabled; a polyphony limit
 * from --max-polyphony or setMaxPolyphony() is applied here against the
 * voices actually sounding at each onset.
 */
async function renderVoices(haps: Hap[], o: VoiceOptions): Promise<Rendered & { scheduled: number; stolen: number; skipped: number }> {
  window.__omnisynthReseed?.(o.seed);
  const duration = o.seconds + o.tail;
  const frames = Math.max(1, Math.ceil(duration * o.sampleRate));
  const context = new OfflineAudioContext(2, frames, o.sampleRate);
  webaudio.setAudioContext(context);
  webaudio.setSuperdoughAudioController(null);
  webaudio.resetGlobalEffects();
  await webaudio.initAudio({ maxPolyphony: 1e9 });
  webaudio.setMaxPolyphony(1e9);
  const quantum = 128 / o.sampleRate;
  const step = Math.max(quantum, Math.round(SUSPEND_EVERY_SECONDS / quantum) * quantum);
  // Each voice is scheduled at least one step before its onset (latency compensation
  // such as `stretch` moves onsets up to 40 ms earlier).
  const ahead = 2 * step;
  type Voice = { index: number; hap: Hap; onset: number };
  const voices: Voice[] = [];
  haps.forEach((hap, i) => {
    const onset = hap.whole!.begin.valueOf() / o.tempo - o.from;
    if (onset >= 0 && onset < o.seconds) voices.push({ index: i + 1, hap, onset });
  });
  const active: Array<{ end: number; handle: { node?: { gain?: AudioParam }; stop?: (t: number) => void } }> = [];
  let next = 0;
  let stolen = 0;
  let skipped = 0;
  const NativeWeakRef = globalThis.WeakRef;
  const schedule = async (until: number) => {
    while (next < voices.length && voices[next].onset < until) {
      const { index, hap, onset } = voices[next++];
      hap.ensureObjectValue();
      const value = { ...(hap.value as Record<string, unknown>) };
      const sounding = o.orbit === undefined || orbitOf(hap) === o.orbit;
      if (!sounding) {
        // Keep other orbits' ducking in a stem pass; nothing else from them.
        if (value.duckorbit === undefined) continue;
        value.gain = 0;
      }
      // Each voice draws from its own random stream (seed, voice index), so voices that use
      // randomness (noise, crackle) do not depend on how async work interleaves.
      window.__omnisynthReseed?.(Math.imul(o.seed + 1, 0x9e3779b1) ^ Math.imul(index, 0x85ebca6b));
      if (o.maxPolyphony) {
        for (let i = active.length - 1; i >= 0; i--) if (active[i].end <= onset) active.splice(i, 1);
        while (active.length >= o.maxPolyphony) {
          const victim = active.shift()!;
          const gain = victim.handle.node?.gain;
          try {
            gain?.cancelAndHoldAtTime(onset);
            gain?.linearRampToValueAtTime(0, onset + 0.25);
            victim.handle.stop?.(onset + 0.25);
          } catch {
            /* already stopped */
          }
          stolen++;
        }
      }
      const captured: unknown[] = [];
      if (o.maxPolyphony) {
        globalThis.WeakRef = class extends NativeWeakRef<object> {
          constructor(target: object) {
            super(target);
            captured.push(target);
          }
        } as typeof WeakRef;
      }
      try {
        await webaudio.superdough(value, onset, hap.duration.valueOf() / o.tempo, o.tempo, hap.whole!.begin.valueOf());
      } catch (error) {
        skipped++;
        pushLog(`skipped a ${String(value.s ?? value.note ?? "voice")} event at ${onset.toFixed(2)}s: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        globalThis.WeakRef = NativeWeakRef;
      }
      if (o.maxPolyphony && sounding) {
        const handle = captured.reverse().find((c) => c && typeof c === "object" && ("node" in c || "stop" in c)) as (typeof active)[number]["handle"] | undefined;
        const release = Number(value.release ?? 0.1);
        if (handle) active.push({ end: onset + hap.duration.valueOf() / o.tempo + (Number.isFinite(release) ? release : 0.1), handle });
      }
    }
  };
  const settle = async () => {
    for (let i = 0; i < 2; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  await schedule(ahead);
  await impulseResponsesReady();
  for (let t = step; t < duration; t += step) {
    void context.suspend(t).then(async () => {
      try {
        await settle();
        flushEnded();
        await schedule(t + ahead);
        await impulseResponsesReady();
      } catch (error) {
        pushLog(`render step at ${t.toFixed(2)}s: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        await context.resume();
      }
    });
  }
  deferEnded = true;
  let buffer: AudioBuffer;
  try {
    buffer = await context.startRendering();
  } finally {
    deferEnded = false;
    flushEnded();
  }
  webaudio.resetGlobalEffects();
  return { channels: [buffer.getChannelData(0), buffer.getChannelData(1)], sampleRate: buffer.sampleRate, scheduled: next, stolen, skipped };
}

async function renderStrudel(opts: {
  id: string;
  code: string;
  cps?: number;
  seconds?: number;
  cycles?: number;
  /** Start of the rendered range, in seconds of the pattern timeline. */
  start?: number;
  tail?: number;
  sampleRate: number;
  maxPolyphony?: number;
  seed: number;
  patternSeed?: number;
  banks?: string[];
  /** Stem pass: render only this orbit. */
  orbit?: number;
}) {
  await loadBanks(opts.banks ?? []);
  logs.length = 0;
  window.__omnisynthReseed?.(opts.seed);
  const evaluated = await evaluateCode(opts.code, opts.cps);
  if (!evaluated.pattern) return { ok: false, error: evaluated.error, logs: [...logs] };
  let pattern = evaluated.pattern;
  if (opts.patternSeed && typeof pattern.seed === "function") pattern = pattern.seed(opts.patternSeed);
  const tempo = evaluated.cps;
  const seconds = opts.seconds ?? (opts.cycles ?? 8) / tempo;
  const start = Math.max(0, opts.start ?? 0);
  // Pre-roll so notes and effect tails that began before the range are heard in it.
  const preroll = Math.min(start, 4);
  const from = start - preroll;
  const haps = onsetHaps(pattern, 0, (start + seconds) * tempo, tempo);
  const polyphony = opts.maxPolyphony ?? userPolyphony;
  const r = await renderVoices(haps, { tempo, from, seconds: preroll + seconds, tail: opts.tail ?? 0, sampleRate: opts.sampleRate, seed: opts.seed, maxPolyphony: polyphony, orbit: opts.orbit });
  const skip = Math.round(preroll * opts.sampleRate);
  const channels = skip ? r.channels.map((c) => c.slice(skip)) : r.channels;
  results.set(opts.id, { channels, sampleRate: r.sampleRate });
  const inRange = haps.filter((h) => h.whole!.begin.valueOf() / tempo >= start);
  const orbits = [...new Set(inRange.map(orbitOf))].sort((a, b) => a - b);
  return {
    ok: true,
    error: null,
    cps: tempo,
    seconds,
    start,
    cycles: seconds * tempo,
    events: (opts.orbit === undefined ? inRange : inRange.filter((h) => orbitOf(h) === opts.orbit)).length,
    orbits,
    maxPolyphony: polyphony ?? null,
    stolenVoices: r.stolen,
    skippedVoices: r.skipped,
    frames: channels[0].length,
    logs: [...logs],
  };
}

// --- Tone (real OmniSynth engine on an offline context) ---
async function renderTone(opts: { id: string; song: SongFile; seconds: number; sampleRate: number; seed: number }) {
  logs.length = 0;
  window.__omnisynthReseed?.(opts.seed);
  // A native OfflineAudioContext (rather than Tone's wrapped one) so the render can be suspended deterministically.
  const raw = new OfflineAudioContext(2, Math.max(1, Math.ceil(opts.seconds * opts.sampleRate)), opts.sampleRate);
  const context = new Tone.OfflineContext(raw);
  Tone.setContext(context);
  // Reverb impulse responses render asynchronously; wait for them before the clock runs.
  const reverbReady: Array<Promise<unknown>> = [];
  const generate = Tone.Reverb.prototype.generate;
  Tone.Reverb.prototype.generate = function (this: Tone.Reverb) {
    const promise = generate.call(this);
    reverbReady.push(promise);
    return promise;
  };
  try {
    const engine = new AudioEngine();
    await engine.importSong(opts.song);
    await Promise.all(reverbReady);
    await engine.play();
    const buffer = await renderDeterministically(raw, () => context.render(false));
    const errors = engine.getState().tracks.length ? [] : ["song has no tracks"];
    const data = buffer.toArray() as Float32Array | Float32Array[];
    const channels = Array.isArray(data) ? data : [data, data];
    results.set(opts.id, { channels, sampleRate: opts.sampleRate });
    return { ok: errors.length === 0, error: errors[0] ?? null, frames: channels[0].length, totalBars: engine.totalBars, logs: [...logs] };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), logs: [...logs] };
  } finally {
    Tone.Reverb.prototype.generate = generate;
  }
}

function toneInstruments(): { builtin: string[]; all: string[] } {
  return { builtin: [...BUILTIN_INSTRUMENTS], all: Object.keys(INSTRUMENT_PRESETS) };
}

async function listSounds(opts: { banks?: string[] }) {
  await init();
  const before = new Set(Object.keys(webaudio.soundMap.get()));
  await loadBanks(opts.banks ?? []);
  const map = webaudio.soundMap.get() as Record<string, { data?: { type?: string; samples?: unknown; fonts?: string[] } }>;
  const out: Record<string, Array<{ name: string; variants?: number; fonts?: string[] }>> = { synth: [], soundfont: [], sample: [], other: [] };
  for (const [name, entry] of Object.entries(map)) {
    const type = entry.data?.type ?? "other";
    const group = type === "synth" ? "synth" : type === "soundfont" ? "soundfont" : type === "sample" ? "sample" : "other";
    const samples = entry.data?.samples;
    const variants = Array.isArray(samples) ? samples.length : samples && typeof samples === "object" ? Object.keys(samples).length : undefined;
    const fonts = (entry.data as { fonts?: string[] } | undefined)?.fonts;
    out[group].push({ name, ...(variants ? { variants } : {}), ...(fonts ? { fonts } : {}) });
  }
  for (const list of Object.values(out)) list.sort((a, b) => a.name.localeCompare(b.name));
  return { groups: out, fromBanks: Object.keys(map).filter((name) => !before.has(name)).sort(), tone: toneInstruments(), effects: AudioEngine.EFFECT_TYPES };
}

function chunk(id: string, channel: number, start: number, length: number): string {
  const result = results.get(id);
  if (!result) throw new Error(`no render result ${id}`);
  const data = result.channels[channel].subarray(start, start + length);
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(binary);
}

function release(id: string): void {
  for (const key of [...results.keys()]) if (key === id || key.startsWith(`${id}:`)) results.delete(key);
}

const api = { init, check, renderStrudel, renderTone, listSounds, chunk, release, toneInstruments };
window.omnisynthRender = api;
document.title = "omnisynth-render-ready";
