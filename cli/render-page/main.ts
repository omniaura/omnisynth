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

const _Number = Number;
const _RangeError = RangeError;
const _isInteger = Number.isInteger;
const _isFinite = Number.isFinite;
const _ArrayIsArray = Array.isArray;
const _arraySort = Array.prototype.sort;
const _ObjectCreate = Object.create;
const _ObjectHasOwn = Object.hasOwn;
const _ObjectFreeze = Object.freeze;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectKeys = Object.keys;
const _ObjectEntries = Object.entries;
const _ObjectValues = Object.values;
const _Proxy = Proxy;
const _ReflectApply = Reflect.apply;
const _ReflectConstruct = Reflect.construct;
const _WeakRef = globalThis.WeakRef;
const _OfflineAudioContext = globalThis.OfflineAudioContext;
const _MathImul = Math.imul;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathCeil = Math.ceil;
const _MathFloor = Math.floor;
const _MathRound = Math.round;
const _MathTrunc = Math.trunc;
const _btoa = globalThis.btoa.bind(globalThis);
const _fromCharCode = String.fromCharCode;
const _reseed = window.__omnisynthReseed;
let _chordFn: ((s: string) => { voicing(): StrudelPattern }) | undefined;
// Bound untrusted script AudioBuffer/OfflineAudioContext allocations (32M float32 samples ≈ 128 MiB);
// renderVoices()/renderTone() use captured `_OfflineAudioContext` subject to MAX_PAGE_STEREO_FRAMES.
const MAX_UNTRUSTED_AUDIO_SAMPLES = 32_000_000;

(() => {
  const assertAudioSamplesBounded = (channels: number, length: number, label: string) => {
    // WebIDL unsigned long uses ToUint32 (`>>> 0`), so negative values like `-1` wrap to 4,294,967,295.
    const ch = _isFinite(channels) ? channels >>> 0 : 0;
    const len = _isFinite(length) ? length >>> 0 : 0;
    if (ch > 0 && len > 0 && ch * len > MAX_UNTRUSTED_AUDIO_SAMPLES) {
      throw new _RangeError(`${label} exceeds maximum audio sample budget (${MAX_UNTRUSTED_AUDIO_SAMPLES} samples).`);
    }
  };
  if (typeof BaseAudioContext !== "undefined") {
    const proto = BaseAudioContext.prototype;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, "createBuffer");
    if (desc && typeof desc.value === "function") {
      const origCreateBuffer = desc.value as (...args: unknown[]) => AudioBuffer;
      _ObjectDefineProperty(proto, "createBuffer", {
        configurable: false,
        writable: false,
        enumerable: desc.enumerable ?? true,
        value(this: BaseAudioContext, numberOfChannels: unknown, length: unknown, sampleRate: unknown) {
          if (arguments.length < 3) return _ReflectApply(origCreateBuffer, this, arguments);
          const ch = _Number(numberOfChannels);
          const len = _Number(length);
          const sr = _Number(sampleRate);
          assertAudioSamplesBounded(ch, len, "createBuffer");
          return _ReflectApply(origCreateBuffer, this, [ch, len, sr]);
        },
      });
    }
  }
  const NativeAudioBuffer = typeof AudioBuffer !== "undefined" ? AudioBuffer : undefined;
  if (NativeAudioBuffer) {
    const CappedAudioBuffer: typeof AudioBuffer = new _Proxy(NativeAudioBuffer, {
      construct(target, argArray, newTarget): AudioBuffer {
        const nt = newTarget === CappedAudioBuffer ? target : newTarget;
        const raw = argArray[0];
        if (argArray.length >= 1 && raw && typeof raw === "object") {
          const rec = raw as Record<string, unknown>;
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          const hasCh = rec.numberOfChannels !== undefined;
          const ch = hasCh ? _Number(rec.numberOfChannels) : 1;
          const len = _Number(rec.length);
          const sr = _Number(rec.sampleRate);
          assertAudioSamplesBounded(ch, len, "AudioBuffer");
          if (hasCh) clean.numberOfChannels = ch;
          clean.length = len;
          clean.sampleRate = sr;
          return _ReflectConstruct(target, [clean], nt) as AudioBuffer;
        }
        return _ReflectConstruct(target, argArray, nt) as AudioBuffer;
      },
    });
    _ObjectDefineProperty(NativeAudioBuffer.prototype, "constructor", {
      value: CappedAudioBuffer,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    _ObjectDefineProperty(globalThis, "AudioBuffer", {
      value: CappedAudioBuffer,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
  const NativeOfflineAudioContext = _OfflineAudioContext;
  if (NativeOfflineAudioContext) {
    const CappedOfflineAudioContext: typeof OfflineAudioContext = new _Proxy(NativeOfflineAudioContext, {
      construct(target, argArray, newTarget): OfflineAudioContext {
        const nt = newTarget === CappedOfflineAudioContext ? target : newTarget;
        if (argArray.length === 1 && argArray[0] && typeof argArray[0] === "object") {
          const rec = argArray[0] as Record<string, unknown>;
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          const hasCh = rec.numberOfChannels !== undefined;
          const ch = hasCh ? _Number(rec.numberOfChannels) : 1;
          const len = _Number(rec.length);
          const sr = _Number(rec.sampleRate);
          assertAudioSamplesBounded(ch, len, "OfflineAudioContext");
          if (hasCh) clean.numberOfChannels = ch;
          clean.length = len;
          clean.sampleRate = sr;
          return _ReflectConstruct(target, [clean], nt) as OfflineAudioContext;
        }
        if (argArray.length >= 3) {
          const ch = _Number(argArray[0]);
          const len = _Number(argArray[1]);
          const sr = _Number(argArray[2]);
          assertAudioSamplesBounded(ch, len, "OfflineAudioContext");
          return _ReflectConstruct(target, [ch, len, sr], nt) as OfflineAudioContext;
        }
        return _ReflectConstruct(target, argArray, nt) as OfflineAudioContext;
      },
    });
    _ObjectDefineProperty(NativeOfflineAudioContext.prototype, "constructor", {
      value: CappedOfflineAudioContext,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    _ObjectDefineProperty(globalThis, "OfflineAudioContext", {
      value: CappedOfflineAudioContext,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
})();

const MAX_PAGE_RENDER_SECONDS = 3600;
const MAX_PAGE_TAIL_SECONDS = 120;
const MAX_PAGE_HAPS = 200_000;
const MAX_PAGE_ORBIT = 255;
const MAX_PAGE_CPS = 1000;
const MAX_PAGE_QUERY_CYCLES = 10_000;
const MAX_PAGE_STEREO_FRAMES = Math.floor((1.5 * 1024 ** 3) / (2 * 4));
const MAX_PAGE_RECORDED_LAYERS = 256;
const MAX_PAGE_PENDING_LOADS = 64;
const MAX_PAGE_ALL_TRANSFORMS = 64;
const MAX_PAGE_P_PATTERNS = 512;
const MAX_PAGE_CHECK_HAPS = 200_000;
const MAX_PAGE_CHECK_CHORDS = 256;
const MAX_PAGE_SOUNDS = 1024;
const MAX_PAGE_CHUNK_FRAMES = 1 << 20;
const MAX_PAGE_STORED_RESULTS = 8;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const METER_UNITS = new Set([1, 2, 4, 8, 16, 32]);

function lookupKnown<T>(map: Record<string, T> | null | undefined, name: string): T | undefined {
  return map && _ObjectHasOwn(map, name) ? map[name] : undefined;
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
/** setMeter(11, 8) / setMeter("11/8") from the code: only used to report bpm. */
let userMeter: [number, number] | undefined;
/** Layers passed to stack()/arrange() during the last evaluation, for `check`. */
let recordedLayers: Array<{ group: number; index: number; of: number; kind: string; pattern: StrudelPattern }> = [];
let recordedGroups = 0;
let recording = false;
const pPatterns = new Map<string, StrudelPattern>();
let anonymousIndex = 0;
let allTransforms: Array<(p: StrudelPattern) => StrudelPattern> = [];
let eachTransform: ((p: StrudelPattern) => StrudelPattern) | undefined;
const pendingLoads: Array<Promise<unknown>> = [];
const unpure = (value: unknown): number => {
  const v = value as { _Pattern?: boolean; __pure?: number } | number;
  return typeof v === "object" && v?._Pattern ? _Number(v.__pure) : _Number(v);
};
const track = <T>(promise: Promise<T>): Promise<T> => {
  pendingLoads.push(promise);
  return promise;
};
const resetScope = () => {
  pPatterns.clear();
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
        if (allTransforms.length >= MAX_PAGE_ALL_TRANSFORMS) throw new Error(`too many all() transforms (limit ${MAX_PAGE_ALL_TRANSFORMS})`);
        allTransforms.push(transform);
        return core.silence;
      },
      each: (transform: (p: StrudelPattern) => StrudelPattern) => {
        eachTransform = transform;
        return core.silence;
      },
      setMeter: (beats: unknown, unit?: unknown) => {
        const m = typeof beats === "string" ? /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(beats) : null;
        const b = m ? _Number(m[1]) : _MathFloor(unpure(beats));
        const u = m ? _Number(m[2]) : _MathFloor(unpure(unit ?? 4));
        if (_isInteger(b) && b >= 1 && b <= 32 && METER_UNITS.has(u)) userMeter = [b, u];
        return core.silence;
      },
      stack: (...layers: StrudelPattern[]) => {
        if (recording && recordedLayers.length < MAX_PAGE_RECORDED_LAYERS) {
          const group = ++recordedGroups;
          layers.forEach((pattern, i) => {
            if (recordedLayers.length < MAX_PAGE_RECORDED_LAYERS && core.isPattern(pattern)) {
              recordedLayers.push({ group, index: i + 1, of: layers.length, kind: "stack", pattern });
            }
          });
        }
        return core.stack(...layers);
      },
      arrange: (...sections: Array<[number, StrudelPattern]>) => {
        if (recording && recordedLayers.length < MAX_PAGE_RECORDED_LAYERS) {
          const group = ++recordedGroups;
          sections.forEach((section, i) => {
            if (recordedLayers.length < MAX_PAGE_RECORDED_LAYERS && _ArrayIsArray(section) && core.isPattern(section[1])) {
              recordedLayers.push({ group, index: i + 1, of: sections.length, kind: "arrange section", pattern: section[1] });
            }
          });
        }
        return core.arrange(...sections);
      },
      setMaxPolyphony: (n: unknown) => {
        const v = _MathFloor(unpure(n));
        userPolyphony = _isFinite(v) && v > 0 ? _MathMin(1024, v) : undefined;
        return core.silence;
      },
      samples: (...args: unknown[]) => {
        if (pendingLoads.length >= MAX_PAGE_PENDING_LOADS) throw new Error(`too many samples() calls (limit ${MAX_PAGE_PENDING_LOADS})`);
        return track(webaudio.samples(...args));
      },
      aliasBank: (...args: unknown[]) => {
        if (pendingLoads.length >= MAX_PAGE_PENDING_LOADS) throw new Error(`too many aliasBank() calls (limit ${MAX_PAGE_PENDING_LOADS})`);
        return track(webaudio.aliasBank(...args));
      },
    };
    Object.assign(extras, { setCps: extras.setcps, setCpm: extras.setcpm });
    await core.evalScope(core, mini, tonal, webaudio, soundfonts, extras);
    _chordFn = (globalThis as unknown as { chord?: (s: string) => { voicing(): StrudelPattern } }).chord;
    installTimeSpanBudgetGuard();
    const proto = core.Pattern.prototype as Record<string, unknown>;
    proto.p = function (this: StrudelPattern, id: string | number) {
      let key = String(id);
      if (key.startsWith("_") || key.endsWith("_")) return core.silence;
      if (key.includes("$")) key = `${key}${anonymousIndex++}`;
      if (!pPatterns.has(key) && pPatterns.size >= MAX_PAGE_P_PATTERNS) {
        throw new Error(`too many named patterns (limit ${MAX_PAGE_P_PATTERNS})`);
      }
      pPatterns.set(key, this);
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
  })().catch((error) => {
    // A failed setup must not poison later calls: let the next init() retry.
    initialized = null;
    throw error;
  }));
}

async function evaluateCode(code: string, cpsOverride?: number): Promise<{ pattern: StrudelPattern | null; error: string | null; cps: number }> {
  await init();
  resetScope();
  cps = 0.5;
  cpsLocked = false;
  userPolyphony = undefined;
  userMeter = undefined;
  recordedLayers = [];
  recordedGroups = 0;
  if (cpsOverride && cpsOverride > 0) {
    cps = cpsOverride;
    cpsLocked = true;
  }
  pendingLoads.length = 0;
  try {
    recording = true;
    let pattern: StrudelPattern;
    try {
      ({ pattern } = (await core.evaluate(code, transpilerModule.transpiler)) as { pattern: StrudelPattern });
    } finally {
      recording = false;
    }
    const loads = await Promise.allSettled(pendingLoads);
    for (const load of loads) if (load.status === "rejected") pushLog(`sample bank failed to load: ${(load.reason as Error)?.message ?? load.reason}`);
    if (pPatterns.size) {
      let patterns: StrudelPattern[] = [];
      let soloActive = false;
      for (const [key, value] of pPatterns.entries()) {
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
    if (!_isFinite(cps) || cps <= 0 || cps > MAX_PAGE_CPS) {
      return { pattern: null, error: `Invalid tempo: cps=${cps}. Use setcpm(BPM/4) or setcps(n) with a positive number (<= ${MAX_PAGE_CPS} cps).`, cps };
    }
    return { pattern, error: null, cps };
  } catch (error) {
    let message = error instanceof Error ? error.message : String(error);
    if (/\[mini\] parse error/.test(message)) message += ' Hint: double quotes and backticks are mini-notation in Strudel; use single quotes for plain JS strings (labels, string concatenation).';
    return { pattern: null, error: message, cps };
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

const PROBE_SLICE_CYCLES = 1 / 32;
const MAX_DEFAULT_SPAN_CYCLES = 250_000;

class EventCapError extends Error {
  constructor(maxHaps: number) {
    super(`pattern produced more than ${maxHaps} events`);
    this.name = "EventCapError";
  }
}

let activeCapMaxHaps = MAX_PAGE_HAPS;
let activeSingleSpanCap = MAX_DEFAULT_SPAN_CYCLES;
let activeSpanBudget: number | null = null;
let activeOpBudget: number | null = null;
let activeBudgetError: EventCapError | null = null;
let spanGuardInstalled = false;

/**
 * Guard Strudel's TimeSpan.prototype.spanCycles and intersection BEFORE allocation
 * so dense or time-shifted patterns (e.g. `s("bd*2**30").late(0.5)` or
 * `arrange([0.5, silence], [0.5, s("bd*1000000")])`) abort in O(1) without
 * eagerly allocating huge Hap/TimeSpan arrays inside `queryArc()`.
 */
function installTimeSpanBudgetGuard(): void {
  if (spanGuardInstalled) return;
  spanGuardInstalled = true;
  const tsProto = core.TimeSpan?.prototype as Record<string, unknown> | undefined;
  if (!tsProto) return;
  const desc = _ObjectGetOwnPropertyDescriptor(tsProto, "spanCycles");
  if (desc?.get) {
    const origGet = desc.get;
    _ObjectDefineProperty(tsProto, "spanCycles", {
      configurable: false,
      enumerable: desc.enumerable ?? false,
      get(this: { begin?: { valueOf(): number }; end?: { valueOf(): number } }) {
        const beginVal = this.begin ? _Number(this.begin.valueOf()) : 0;
        const endVal = this.end ? _Number(this.end.valueOf()) : 0;
        const diff = endVal - beginVal;
        const est = !_isFinite(diff) ? Infinity : diff <= 0 ? 1 : _MathCeil(diff) + 1;
        const singleCap = activeSpanBudget !== null ? activeSingleSpanCap : MAX_DEFAULT_SPAN_CYCLES;
        if (!_isFinite(est) || est > singleCap || (activeSpanBudget !== null && est > activeSpanBudget)) {
          const err = new EventCapError(activeCapMaxHaps);
          if (activeSpanBudget !== null) activeBudgetError = err;
          throw err;
        }
        if (activeSpanBudget !== null) activeSpanBudget -= est;
        return _ReflectApply(origGet, this, []);
      },
    });
  }
  const origIntersection = tsProto.intersection as ((other: unknown) => unknown) | undefined;
  if (typeof origIntersection === "function") {
    _ObjectDefineProperty(tsProto, "intersection", {
      configurable: false,
      writable: false,
      enumerable: false,
      value(this: unknown, other: unknown) {
        if (activeOpBudget !== null) {
          activeOpBudget--;
          if (activeOpBudget < 0) {
            const err = new EventCapError(activeCapMaxHaps);
            activeBudgetError = err;
            throw err;
          }
        }
        return _ReflectApply(origIntersection, this, [other]);
      },
    });
  }
}

function positiveIndex(n: number, length: number): number {
  if (length <= 0) return 0;
  const i = _isFinite(n) ? _MathTrunc(n) : 0;
  return ((i % length) + length) % length;
}

/**
 * Query onset haps across [begin, end) one cycle at a time with an O(1)
 * pre-allocation TimeSpan budget and a 1/32-cycle onset density probe so
 * runaway or time-shifted dense patterns fail fast before exhausting memory.
 */
function onsetHapsBounded(pattern: StrudelPattern, begin: number, end: number, cpsValue: number, maxHaps: number): Hap[] {
  installTimeSpanBudgetGuard();
  const out: Hap[] = [];
  const perSliceProbeCap = _MathMax(4096, _MathCeil(maxHaps / 16));
  const prevCapMax = activeCapMaxHaps;
  const prevSingleCap = activeSingleSpanCap;
  const prevSpanBudget = activeSpanBudget;
  const prevOpBudget = activeOpBudget;
  const prevBudgetErr = activeBudgetError;
  activeCapMaxHaps = maxHaps;
  activeSingleSpanCap = _MathMax(4096, _MathMin(MAX_DEFAULT_SPAN_CYCLES, maxHaps * 2));
  activeSpanBudget = _MathMax(65_536, maxHaps * 16);
  activeOpBudget = _MathMax(250_000, maxHaps * 32);
  activeBudgetError = null;
  try {
    for (let c = begin; c < end; ) {
      const next = _MathMin(end, c + 1);
      if (next - c > PROBE_SLICE_CYCLES) {
        const probe = pattern.queryArc(c, c + PROBE_SLICE_CYCLES, { _cps: cpsValue });
        if (activeBudgetError) throw activeBudgetError;
        if (!_ArrayIsArray(probe)) throw new EventCapError(maxHaps);
        // Bound raw overlapping haps generously (above onset cap) while keeping sustained chords safe.
        if (probe.length > _MathMax(perSliceProbeCap * 2, 16384)) throw new EventCapError(maxHaps);
        let probeOnsets = 0;
        for (let i = 0; i < probe.length; i++) {
          const hap = probe[i];
          if (hap && typeof hap.hasOnset === "function" && hap.hasOnset()) {
            probeOnsets++;
            if (out.length + probeOnsets > maxHaps) throw new EventCapError(maxHaps);
          }
        }
        if (probeOnsets > perSliceProbeCap) throw new EventCapError(maxHaps);
      }
      const raw = pattern.queryArc(c, next, { _cps: cpsValue });
      if (activeBudgetError) throw activeBudgetError;
      if (!_ArrayIsArray(raw)) throw new Error("pattern.queryArc did not return an array");
      for (let i = 0; i < raw.length; i++) {
        const hap = raw[i];
        if (hap && typeof hap.hasOnset === "function" && hap.hasOnset()) {
          out.push(hap);
          if (out.length > maxHaps) throw new EventCapError(maxHaps);
        }
      }
      c = next;
    }
  } finally {
    activeCapMaxHaps = prevCapMax;
    activeSingleSpanCap = prevSingleCap;
    activeSpanBudget = prevSpanBudget;
    activeOpBudget = prevOpBudget;
    activeBudgetError = prevBudgetErr;
  }
  return _arraySort.call(out, (a, b) => a.whole!.begin.valueOf() - b.whole!.begin.valueOf());
}

function onsetHaps(pattern: StrudelPattern, begin: number, end: number, cpsValue: number, maxHaps = MAX_PAGE_CHECK_HAPS): Hap[] {
  return onsetHapsBounded(pattern, begin, end, cpsValue, maxHaps);
}

async function check(opts: { code: string; cps?: number; cycles?: number; banks?: string[]; seed?: number; chords?: string[] }) {
  logs.length = 0;
  const bankError = await tryLoadBanks(opts.banks ?? []);
  if (bankError) return { ok: false, error: bankError, errors: [bankError], logs: [...logs] };
  _reseed?.(opts.seed ?? 0);
  const { pattern, error, cps: tempo } = await evaluateCode(opts.code, opts.cps);
  if (!pattern) return { ok: false, error, cps: tempo, logs: [...logs] };
  const cycles = _MathMax(1, _MathMin(256, _MathRound(opts.cycles ?? 8)));
  const known = webaudio.soundMap.get() as Record<string, { data?: { type?: string; fonts?: string[] } }>;
  const eventsPerCycle: number[] = [];
  const sounds = new Map<string, { events: number; type: string }>();
  const unknown = new Set<string>();
  const orbits = new Set<number>();
  const valueErrors = new Set<string>();
  const fontChecks = new Map<string, { name: string; note: unknown; n: number }>();
  let queryError: string | null = null;
  let totalHaps = 0;
  let truncatedByEventCap = false;
  try {
    for (let c = 0; c < cycles; c++) {
      const haps = onsetHaps(pattern, c, c + 1, tempo, MAX_PAGE_CHECK_HAPS - totalHaps);
      if (totalHaps + haps.length > MAX_PAGE_CHECK_HAPS) {
        queryError = `pattern produced more than ${MAX_PAGE_CHECK_HAPS} events across ${cycles} cycles`;
        truncatedByEventCap = true;
        break;
      }
      totalHaps += haps.length;
      eventsPerCycle.push(haps.length);
      for (const hap of haps) {
        if (typeof hap.value !== "object" || hap.value === null) {
          if (valueErrors.size < 256) valueErrors.add(`event value "${String(hap.value)}" is not an object: append .s() or .note()`);
          continue;
        }
        const value = hap.value as Record<string, unknown>;
        orbits.add(orbitOf(hap));
        if (value.note !== undefined && typeof value.note !== "number") {
          try {
            core.noteToMidi(value.note);
          } catch {
            if (valueErrors.size < 256) {
              valueErrors.add(
                typeof value.note === "object"
                  ? `not a note: "object": a pattern ended up inside a note value (often a pattern concatenated into a string, or note(note(...))); combine patterns with .add()/stack()/cat() instead`
                  : `not a note: "${String(value.note)}"`,
              );
            }
          }
        }
        const name = soundName(value);
        if (!name) {
          if (valueErrors.size < 256) valueErrors.add(`event has no sound or note: ${JSON.stringify(value).slice(0, 120)}`);
          continue;
        }
        const entry = lookupKnown(known, name);
        if (!entry && unknown.size < MAX_PAGE_SOUNDS) unknown.add(name);
        let stat = sounds.get(name);
        if (!stat && sounds.size < MAX_PAGE_SOUNDS) {
          stat = { events: 0, type: entry?.data?.type ?? "unknown" };
          sounds.set(name, stat);
        }
        if (stat) stat.events++;
        if (c < 32 && fontChecks.size < 48 && entry?.data?.type === "soundfont") {
          const note = value.note ?? value.freq ?? value.n;
          const key = `${name}|${String(note)}|${String(value.n ?? 0)}`;
          if (!fontChecks.has(key)) fontChecks.set(key, { name, note: value.note ?? (value.freq ? undefined : "c3"), n: _Number(value.n ?? 0) || 0 });
        }
      }
    }
  } catch (err) {
    if (err instanceof EventCapError) {
      queryError = `pattern produced more than ${MAX_PAGE_CHECK_HAPS} events across ${cycles} cycles`;
      truncatedByEventCap = true;
    } else {
      queryError = err instanceof Error ? err.message : String(err);
    }
  }
  const errors = [...(queryError ? [queryError] : []), ...[...unknown].map((n) => `sound "${n}" is not loaded (check spelling, bank, or add samples(...) / --samples)`), ...valueErrors];
  const silentCycles = eventsPerCycle.filter((n) => n === 0).length;
  const warnings: string[] = [];
  // Layers that never sound: each stack()/arrange() argument queried on its own timeline.
  if (!truncatedByEventCap) {
    const groups = new Set(recordedLayers.map((l) => l.group));
    for (const layer of recordedLayers) {
      try {
        let count = 0;
        for (let c = 0; c < cycles && count === 0; c++) count += onsetHaps(layer.pattern, c, c + 1, tempo).length;
        if (count === 0) warnings.push(`${layer.kind} ${layer.index} of ${layer.of}${groups.size > 1 ? ` (call ${layer.group} of ${groups.size})` : ""} produced no events in ${cycles} cycles`);
      } catch {
        /* the layer's own error surfaces in the full query */
      }
    }
  }
  // Chord symbols the voicing dictionary does not know voice to nothing.
  const unknownChords: string[] = [];
  const chordsToCheck = _ArrayIsArray(opts.chords) ? opts.chords.slice(0, MAX_PAGE_CHECK_CHORDS) : [];
  for (const symbol of chordsToCheck) {
    if (typeof symbol !== "string") continue;
    try {
      if (!_chordFn || !_chordFn(symbol).voicing().queryArc(0, 1).length) unknownChords.push(symbol);
    } catch {
      unknownChords.push(symbol);
    }
  }
  if (unknownChords.length) warnings.push(`chord symbols the voicing dictionary does not know (they voice to nothing): ${unknownChords.join(", ")}. Use iReal spellings such as C^7, Cm9, C7sus, C9sus, C13sus, C7#9, C7b13, C^7#11, C7alt, Cm7b5, Co7`);
  // Soundfont zones that do not decode are played from another font variant by render; say so here.
  if (fontChecks.size && !truncatedByEventCap) {
    const ac = new _OfflineAudioContext(1, 128, 44100);
    for (const { name, note, n } of fontChecks.values()) {
      const fonts = lookupKnown(known, name)?.data?.fonts ?? [];
      const font = fonts[positiveIndex(n, fonts.length)];
      if (!font || note === undefined) continue;
      try {
        await soundfonts.getFontBufferSource(font, { note }, ac);
      } catch {
        warnings.push(`${name} note ${String(note)} does not decode in font variant n=${n} (${font}); render plays it from the next font variant (set .n() to choose one)`);
      }
    }
  }
  const soundsRecord: Record<string, { events: number; type: string }> = {};
  for (const [name, stat] of sounds) {
    if (UNSAFE_KEYS.has(name)) continue;
    _ObjectDefineProperty(soundsRecord, name, { value: stat, enumerable: true, configurable: true, writable: true });
  }
  return {
    ok: errors.length === 0,
    error: errors[0] ?? null,
    errors,
    cps: tempo,
    bpm4: _MathRound(tempo * 240 * 1000) / 1000,
    secondsPerCycle: 1 / tempo,
    cycles,
    eventsPerCycle,
    totalEvents: eventsPerCycle.reduce((a, b) => a + b, 0),
    silentCycles,
    sounds: soundsRecord,
    orbits: _arraySort.call([...orbits], (a, b) => a - b),
    meter: userMeter ?? null,
    warnings,
    logs: [...logs],
  };
}

/** Load banks; a failure becomes an error message for the result report instead of a throw. */
async function tryLoadBanks(banks: string[]): Promise<string | null> {
  try {
    await loadBanks(banks);
    return null;
  } catch (error) {
    return `sample bank failed to load: ${error instanceof Error ? error.message : String(error)}`;
  }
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
 * @strudel/soundfonts decodes zone data with decodeAudioData(buffer, resolve)
 * and no error callback, so a zone Chromium cannot decode (gm_vibraphone at D6
 * and above) left the note's promise pending forever and the render hung.
 * Settle such calls: the success callback gets null, the loader throws "no
 * soundfont buffer", and the note is skipped with a log line.
 */
(() => {
  const proto = BaseAudioContext.prototype;
  const decode = proto.decodeAudioData;
  proto.decodeAudioData = function (this: BaseAudioContext, data: ArrayBuffer, success?: DecodeSuccessCallback | null, failure?: DecodeErrorCallback | null) {
    const promise = decode.call(this, data);
    if (!success && !failure) return promise;
    return promise.then(
      (buffer) => {
        success?.(buffer);
        return buffer;
      },
      (error: DOMException) => {
        if (failure) failure(error);
        else success?.(null as unknown as AudioBuffer);
        return null as unknown as AudioBuffer;
      },
    );
  } as typeof proto.decodeAudioData;
})();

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
const MAX_REVERB_SECONDS = 20;
const MAX_REVERB_FADE_SECONDS = 10;
const clampReverbDuration = (d: unknown): unknown => {
  if (d === undefined) return undefined;
  const n = _Number(d);
  return _isFinite(n) ? _MathMax(0.01, _MathMin(MAX_REVERB_SECONDS, n)) : 2;
};
const clampReverbFade = (f: unknown): unknown => {
  if (f === undefined) return undefined;
  const n = _Number(f);
  return _isFinite(n) ? _MathMax(0, _MathMin(MAX_REVERB_FADE_SECONDS, n)) : 0.1;
};

const awaitingIR = new Set<ConvolverNode>();
(() => {
  type ReverbNode = ConvolverNode & { duration?: unknown; fade?: unknown; generate(...g: unknown[]): void };
  type ReverbContext = BaseAudioContext & { createReverb?: (...args: unknown[]) => ReverbNode };
  const proto = BaseAudioContext.prototype as ReverbContext;
  const create = proto.createReverb;
  const desc = _ObjectGetOwnPropertyDescriptor(ConvolverNode.prototype, "buffer");
  if (!create || !desc?.set || !desc.get) return;
  _ObjectDefineProperty(ConvolverNode.prototype, "buffer", {
    configurable: false,
    get(this: ConvolverNode) {
      return _ReflectApply(desc.get!, this, []);
    },
    set(this: ConvolverNode, value: AudioBuffer | null) {
      _ReflectApply(desc.set!, this, [value]);
      if (value) awaitingIR.delete(this);
    },
  });
  _ObjectDefineProperty(proto, "createReverb", {
    configurable: false,
    writable: false,
    enumerable: true,
    value(this: BaseAudioContext, ...args: unknown[]) {
      const rawDuration = args[0];
      const rawFade = args[1];
      args[0] = clampReverbDuration(rawDuration);
      args[1] = clampReverbFade(rawFade);
      const convolver = _ReflectApply(create, this, args);
      if (rawDuration !== undefined) convolver.duration = args[0];
      if (rawFade !== undefined) convolver.fade = args[1];
      if (!args[4] && !convolver.buffer) awaitingIR.add(convolver);
      const generate = convolver.generate;
      if (typeof generate === "function") {
        _ObjectDefineProperty(convolver, "generate", {
          configurable: false,
          writable: false,
          enumerable: true,
          value(...g: unknown[]) {
            const gDur = g[0];
            const gFade = g[1];
            g[0] = clampReverbDuration(gDur);
            g[1] = clampReverbFade(gFade);
            if (!g[4]) awaitingIR.add(convolver);
            _ReflectApply(generate, convolver, g);
            if (gDur !== undefined) convolver.duration = g[0];
            if (gFade !== undefined) convolver.fade = g[1];
            if (convolver.buffer && g[4]) awaitingIR.delete(convolver);
          },
        });
      }
      return convolver;
    },
  });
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
  const step = _MathMax(quantum, _MathRound(SUSPEND_EVERY_SECONDS / quantum) * quantum);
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

const fontFallbacks = new Map<string, number>();
/**
 * Play one voice. Some General MIDI soundfont zones do not decode in Chromium
 * (gm_vibraphone from D6 up in the default JCLive font); then the same note is
 * played from the instrument's next font variant (`n`), which is logged once.
 */
async function playVoice(value: Record<string, unknown>, onset: number, duration: number, tempo: number, cycle: number): Promise<void> {
  try {
    await webaudio.superdough({ ...value }, onset, duration, tempo, cycle);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const name = soundName(value) ?? String(value.s ?? "").toLowerCase();
    const fonts = lookupKnown(webaudio.soundMap.get() as Record<string, { data?: { fonts?: string[] } }>, name)?.data?.fonts;
    if (!/no soundfont buffer/.test(message) || !fonts?.length) throw error;
    const first = _Number(value.n ?? 0) || 0;
    for (let k = 1; k < _MathMin(fonts.length, 6); k++) {
      const n = positiveIndex(first + k, fonts.length);
      try {
        await webaudio.superdough({ ...value, n }, onset, duration, tempo, cycle);
        const key = `${name}:${String(value.note ?? value.freq)}`;
        if (!fontFallbacks.has(key)) {
          fontFallbacks.set(key, n);
          pushLog(`${name} note ${String(value.note ?? value.freq)} does not decode in font ${first}; played from font variant n=${n} (${fonts[n]})`);
        }
        return;
      } catch {
        /* try the next variant */
      }
    }
    throw error;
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

const orbitOf = (hap: Hap) => {
  const n = _Number((hap.value as Record<string, unknown> | null)?.orbit ?? 1);
  return _isInteger(n) && n >= 0 && n <= MAX_PAGE_ORBIT ? n : 1;
};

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
  _reseed?.(o.seed);
  const duration = o.seconds + o.tail;
  const frames = _MathMax(1, _MathCeil(duration * o.sampleRate));
  const context = new _OfflineAudioContext(2, frames, o.sampleRate);
  webaudio.setAudioContext(context);
  webaudio.setSuperdoughAudioController(null);
  webaudio.resetGlobalEffects();
  await webaudio.initAudio({ maxPolyphony: 1e9 });
  webaudio.setMaxPolyphony(1e9);
  const quantum = 128 / o.sampleRate;
  const step = _MathMax(quantum, _MathRound(SUSPEND_EVERY_SECONDS / quantum) * quantum);
  // Each voice is scheduled at least one step before its onset (latency compensation
  // such as `stretch` moves onsets up to 40 ms earlier).
  const ahead = 2 * step;
  type Voice = { index: number; hap: Hap; onset: number };
  const voices: Voice[] = [];
  haps.forEach((hap, i) => {
    const onset = hap.whole!.begin.valueOf() / o.tempo - o.from;
    if (onset >= 0 && onset < o.seconds) voices.push({ index: i + 1, hap, onset });
  });
  // superdough creates an orbit's bus when that orbit first plays, and `duckorbit` fails
  // ("duck target orbit N does not exist") when its target has not played yet, which is
  // always the case in a stem pass for another orbit. Create every orbit and duck target up front.
  const orbitNums = new Set<number>();
  for (const v of voices) {
    const value = v.hap.value as Record<string, unknown> | null;
    orbitNums.add(orbitOf(v.hap));
    for (const d of [value?.duckorbit].flat()) {
      const dn = _Number(d);
      if (d !== undefined && d !== null && _isInteger(dn) && dn >= 0 && dn <= MAX_PAGE_ORBIT) orbitNums.add(dn);
    }
  }
  const controller = (webaudio as unknown as { getSuperdoughAudioController?: () => { getOrbit: (n: number, channels: number[]) => unknown } }).getSuperdoughAudioController?.();
  for (const n of _arraySort.call([...orbitNums], (a, b) => a - b)) controller?.getOrbit(n, [0, 1]);
  const active: Array<{ end: number; handle: { node?: { gain?: AudioParam }; stop?: (t: number) => void } }> = [];
  let next = 0;
  let stolen = 0;
  let skipped = 0;
  const NativeWeakRef = _WeakRef;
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
      _reseed?.(_MathImul(o.seed + 1, 0x9e3779b1) ^ _MathImul(index, 0x85ebca6b));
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
        // superdough schedules a duck callback at t - 10 ms, which throws for a hit in the first
        // 10 ms of the render. Drop that one duck up front (not as a retry, so unrelated
        // playback errors still reach the handler below).
        if (value.duckorbit !== undefined && onset < 0.01) {
          delete value.duckorbit;
          pushLog(`duckorbit on the hit at ${onset.toFixed(3)}s was skipped (superdough cannot duck in the first 10 ms)`);
        }
        await playVoice(value, onset, hap.duration.valueOf() / o.tempo, o.tempo, hap.whole!.begin.valueOf());
      } catch (error) {
        skipped++;
        pushLog(`skipped a ${String(value.s ?? value.note ?? "voice")} event at ${onset.toFixed(2)}s: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        globalThis.WeakRef = NativeWeakRef;
      }
      if (o.maxPolyphony && sounding) {
        const handle = captured.reverse().find((c) => c && typeof c === "object" && ("node" in c || "stop" in c)) as (typeof active)[number]["handle"] | undefined;
        const release = _Number(value.release ?? 0.1);
        if (handle) active.push({ end: onset + hap.duration.valueOf() / o.tempo + (_isFinite(release) ? release : 0.1), handle });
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

function storeResult(id: string, rendered: Rendered): void {
  if (typeof id !== "string" || !id || id.length > 128) throw new Error("invalid render result id");
  if (!results.has(id) && results.size >= MAX_PAGE_STORED_RESULTS) {
    const oldest = results.keys().next().value;
    if (oldest !== undefined) results.delete(oldest);
  }
  results.set(id, rendered);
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
  logs.length = 0;
  const bankError = await tryLoadBanks(opts.banks ?? []);
  if (bankError) return { ok: false, error: bankError, logs: [...logs] };
  _reseed?.(opts.seed);
  const evaluated = await evaluateCode(opts.code, opts.cps);
  if (!evaluated.pattern) return { ok: false, error: evaluated.error, logs: [...logs] };
  let pattern = evaluated.pattern;
  if (opts.patternSeed != null && typeof pattern.seed === "function") pattern = pattern.seed(opts.patternSeed);
  const tempo = evaluated.cps;
  if (!_isFinite(tempo) || tempo <= 0 || tempo > MAX_PAGE_CPS) return { ok: false, error: `invalid tempo: cps=${tempo}`, logs: [...logs] };
  const seconds = opts.seconds ?? (opts.cycles ?? 8) / tempo;
  const start = _MathMax(0, opts.start ?? 0);
  const tail = _MathMax(0, opts.tail ?? 0);
  if (!_isFinite(seconds) || seconds <= 0 || seconds > MAX_PAGE_RENDER_SECONDS) {
    return { ok: false, error: `render duration must be between 0 and ${MAX_PAGE_RENDER_SECONDS} s (got ${seconds})`, logs: [...logs] };
  }
  if (!_isFinite(tail) || tail > MAX_PAGE_TAIL_SECONDS) {
    return { ok: false, error: `render tail exceeds ${MAX_PAGE_TAIL_SECONDS} s (got ${tail})`, logs: [...logs] };
  }
  if (!_isFinite(start) || start > MAX_PAGE_RENDER_SECONDS) {
    return { ok: false, error: `render start exceeds ${MAX_PAGE_RENDER_SECONDS} s (got ${start})`, logs: [...logs] };
  }
  if (!_isInteger(opts.sampleRate) || opts.sampleRate < 8000 || opts.sampleRate > 192000) {
    return { ok: false, error: `invalid sampleRate ${opts.sampleRate}`, logs: [...logs] };
  }
  const renderFrames = _MathCeil((_MathMin(start, 4) + seconds + tail) * opts.sampleRate);
  if (renderFrames > MAX_PAGE_STEREO_FRAMES) {
    return { ok: false, error: `render exceeds ${MAX_PAGE_STEREO_FRAMES} stereo frames`, logs: [...logs] };
  }
  const endCycle = (start + seconds) * tempo;
  if (!_isFinite(endCycle) || endCycle > MAX_PAGE_QUERY_CYCLES) {
    return { ok: false, error: `render spans ${endCycle} cycles, exceeding limit of ${MAX_PAGE_QUERY_CYCLES}`, logs: [...logs] };
  }
  // Pre-roll so notes and effect tails that began before the range are heard in it.
  const preroll = _MathMin(start, 4);
  const from = start - preroll;
  let haps: Hap[];
  try {
    haps = onsetHapsBounded(pattern, 0, endCycle, tempo, MAX_PAGE_HAPS);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), logs: [...logs] };
  }
  if (haps.length > MAX_PAGE_HAPS) {
    return { ok: false, error: `pattern produced ${haps.length} events, exceeding limit of ${MAX_PAGE_HAPS}`, logs: [...logs] };
  }
  const polyphony = opts.maxPolyphony ?? userPolyphony;
  const r = await renderVoices(haps, { tempo, from, seconds: preroll + seconds, tail, sampleRate: opts.sampleRate, seed: opts.seed, maxPolyphony: polyphony, orbit: opts.orbit });
  const skip = _MathRound(preroll * opts.sampleRate);
  const channels = skip ? r.channels.map((c) => c.slice(skip)) : r.channels;
  storeResult(opts.id, { channels, sampleRate: r.sampleRate });
  const inRange = haps.filter((h) => h.whole!.begin.valueOf() / tempo >= start);
  const orbitsSeen: number[] = [];
  for (const h of inRange) {
    const o = orbitOf(h);
    if (!orbitsSeen.includes(o)) orbitsSeen.push(o);
  }
  _arraySort.call(orbitsSeen, (a, b) => a - b);
  const orbits = orbitsSeen;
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
  if (!_isFinite(opts.seconds) || opts.seconds <= 0 || opts.seconds > MAX_PAGE_RENDER_SECONDS + MAX_PAGE_TAIL_SECONDS) {
    return { ok: false, error: `render duration must be between 0 and ${MAX_PAGE_RENDER_SECONDS + MAX_PAGE_TAIL_SECONDS} s`, logs: [] };
  }
  if (!_isInteger(opts.sampleRate) || opts.sampleRate < 8000 || opts.sampleRate > 192000) {
    return { ok: false, error: `invalid sampleRate ${opts.sampleRate}`, logs: [] };
  }
  if (_MathCeil(opts.seconds * opts.sampleRate) > MAX_PAGE_STEREO_FRAMES) {
    return { ok: false, error: `render exceeds ${MAX_PAGE_STEREO_FRAMES} stereo frames`, logs: [] };
  }
  _reseed?.(opts.seed);
  // A native OfflineAudioContext (rather than Tone's wrapped one) so the render can be suspended deterministically.
  const raw = new _OfflineAudioContext(2, _MathMax(1, _MathCeil(opts.seconds * opts.sampleRate)), opts.sampleRate);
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
    const buffer = await renderDeterministically(raw, () => context.render());
    const errors = engine.getState().tracks.length ? [] : ["song has no tracks"];
    const channels = [buffer.getChannelData(0), buffer.getChannelData(1)];
    storeResult(opts.id, { channels, sampleRate: opts.sampleRate });
    return { ok: errors.length === 0, error: errors[0] ?? null, frames: channels[0].length, totalBars: engine.totalBars, logs: [...logs] };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), logs: [...logs] };
  } finally {
    Tone.Reverb.prototype.generate = generate;
  }
}

function toneInstruments(): { builtin: string[]; all: string[] } {
  return { builtin: [...BUILTIN_INSTRUMENTS], all: _ObjectKeys(INSTRUMENT_PRESETS) };
}

async function listSounds(opts: { banks?: string[] }) {
  await init();
  const before = new Set(_ObjectKeys(webaudio.soundMap.get()));
  await loadBanks(opts.banks ?? []);
  const map = webaudio.soundMap.get() as Record<string, { data?: { type?: string; samples?: unknown; fonts?: string[] } }>;
  const out: Record<string, Array<{ name: string; variants?: number; fonts?: string[] }>> = { synth: [], soundfont: [], sample: [], other: [] };
  for (const [name, entry] of _ObjectEntries(map)) {
    const type = entry.data?.type ?? "other";
    const group = type === "synth" ? "synth" : type === "soundfont" ? "soundfont" : type === "sample" ? "sample" : "other";
    const samples = entry.data?.samples;
    const variants = _ArrayIsArray(samples) ? samples.length : samples && typeof samples === "object" ? _ObjectKeys(samples).length : undefined;
    const fonts = (entry.data as { fonts?: string[] } | undefined)?.fonts;
    out[group].push({ name, ...(variants ? { variants } : {}), ...(fonts ? { fonts } : {}) });
  }
  for (const list of _ObjectValues(out)) _arraySort.call(list, (a, b) => a.name.localeCompare(b.name));
  return { groups: out, fromBanks: _arraySort.call(_ObjectKeys(map).filter((name) => !before.has(name))), tone: toneInstruments(), effects: AudioEngine.EFFECT_TYPES };
}

function chunk(id: string, channel: number, start: number, length: number): string {
  const result = results.get(id);
  if (!result) throw new Error(`no render result ${id}`);
  if (!_isInteger(channel) || channel < 0 || channel >= result.channels.length) {
    throw new Error(`invalid render channel ${String(channel)}`);
  }
  const ch = result.channels[channel];
  if (!_isInteger(start) || start < 0 || !_isInteger(length) || length < 0 || length > MAX_PAGE_CHUNK_FRAMES || start + length > ch.length) {
    throw new Error(`invalid render chunk range [${String(start)}, ${String(length)}) for ${ch.length} frames`);
  }
  const data = ch.subarray(start, start + length);
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) binary += _fromCharCode(...bytes.subarray(i, i + step));
  return _btoa(binary);
}

function release(id: string): void {
  for (const key of [...results.keys()]) if (key === id || key.startsWith(`${id}:`)) results.delete(key);
}

const api = _ObjectFreeze({ init, check, renderStrudel, renderTone, listSounds, chunk, release, toneInstruments });
_ObjectDefineProperty(window, "omnisynthRender", { value: api, writable: false, configurable: false, enumerable: true });
document.title = "omnisynth-render-ready";
