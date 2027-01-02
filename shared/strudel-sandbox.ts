/**
 * Shared Strudel / Superdough / Soundfonts global and Pattern.prototype lockdown
 * for untrusted Strudel code in both the desktop Strudel iframe (`strudel/main.ts`)
 * and the headless CLI render page (`cli/render-page/main.ts`).
 *
 * Keeping a single canonical allow/block list prevents drift or typos between the
 * two runtimes and ensures `@strudel/core`'s `strudelScope` mirror object is
 * sanitized alongside `globalThis`.
 */

import { postHostWorkletStop } from "./audio-budget.ts";

const _Number = Number;
const _BigInt = BigInt;
const _String = String;
const _Boolean = Boolean;
const _Error = Error;
const _RangeError = RangeError;
const _TypeError = TypeError;
const _SyntaxError = SyntaxError;
const _ReferenceError = ReferenceError;
const _URIError = URIError;
const _EvalError = EvalError;
const _AggregateError = typeof AggregateError === "function" ? AggregateError : undefined;
const _isFinite = Number.isFinite;
const _isNaN = Number.isNaN;
const _isInteger = Number.isInteger;
const _ArrayIsArray = Array.isArray;
const _MathAbs = Math.abs;
const _MathFloor = Math.floor;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathTrunc = Math.trunc;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetOwnPropertyNames = Object.getOwnPropertyNames;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectHasOwn = Object.hasOwn;
const _ObjectIs = Object.is;
const _ObjectIsExtensible = Object.isExtensible;
const _ObjectIsFrozen = Object.isFrozen;
const _RegExpExec = RegExp.prototype.exec;
const _EMPTY_REGEXP = /(?:)/;
const _ObjectKeys = Object.keys;
const _Map = Map;
const _MapGet = Map.prototype.get;
const _MapSet = Map.prototype.set;
const _MapDelete = Map.prototype.delete;
const _MapClear = Map.prototype.clear;
const _SetClear = Set.prototype.clear;
const _SetSizeGet = _ObjectGetOwnPropertyDescriptor(Set.prototype, "size")?.get;
const _ArraySplice = Array.prototype.splice;
const _Symbol = Symbol;
const _ObjectPreventExtensions = Object.preventExtensions;
const _ReflectApply = Reflect.apply;
const _ReflectDeleteProperty = Reflect.deleteProperty;
const _ReflectOwnKeys = Reflect.ownKeys;
const _SymbolIterator = Symbol.iterator;
const _SymbolUnscopables = typeof Symbol === "function" ? Symbol.unscopables : undefined;
const _RegExpTest = RegExp.prototype.test;
const _StringToLowerCase = String.prototype.toLowerCase;
const _StringCharCodeAt = String.prototype.charCodeAt;
const _StringSplit = String.prototype.split;
const _StringStartsWith = String.prototype.startsWith;
const _StringEndsWith = String.prototype.endsWith;
const _StringSlice = String.prototype.slice;
const _StringIndexOf = String.prototype.indexOf;
const _StringReplace = String.prototype.replace;
const _URL = typeof URL === "function" ? URL : null;
const _URLHrefGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "href")?.get : undefined;
const _URLProtocolGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "protocol")?.get : undefined;
const _URLOriginGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "origin")?.get : undefined;
const _URLPathnameGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "pathname")?.get : undefined;
const _URLSearchGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "search")?.get : undefined;
const _URLHashGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "hash")?.get : undefined;
const _URLUsernameGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "username")?.get : undefined;
const _URLPasswordGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "password")?.get : undefined;
const _Request = typeof Request === "function" ? Request : null;
const _RequestUrlGet = _Request ? _ObjectGetOwnPropertyDescriptor(_Request.prototype, "url")?.get : undefined;
const _RequestMethodGet = _Request ? _ObjectGetOwnPropertyDescriptor(_Request.prototype, "method")?.get : undefined;
const _RequestCredentialsGet = _Request ? _ObjectGetOwnPropertyDescriptor(_Request.prototype, "credentials")?.get : undefined;
const _AbortSignal = typeof AbortSignal === "function" ? AbortSignal : null;
const _Promise = Promise;
const _PromiseResolve = Promise.resolve.bind(Promise);
const _PromiseThen = Promise.prototype.then;
const _fetch = typeof fetch === "function" ? fetch.bind(globalThis) : null;
const _AbortController = typeof AbortController === "function" ? AbortController : null;
const _AbortControllerAbort = _AbortController
  ? _ObjectGetOwnPropertyDescriptor(_AbortController.prototype, "abort")?.value
  : undefined;
const _AudioNodeContextGet =
  typeof AudioNode !== "undefined" ? _ObjectGetOwnPropertyDescriptor(AudioNode.prototype, "context")?.get : undefined;
const _BaseAudioContextCurrentTimeGet =
  typeof BaseAudioContext !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(BaseAudioContext.prototype, "currentTime")?.get
    : undefined;
const _AudioScheduledSourceStop =
  typeof AudioScheduledSourceNode !== "undefined"
    ? (_ObjectGetOwnPropertyDescriptor(AudioScheduledSourceNode.prototype, "stop")?.value as
        | ((when?: number) => void)
        | undefined)
    : undefined;
const _GainNodeGainGet =
  typeof GainNode !== "undefined" ? _ObjectGetOwnPropertyDescriptor(GainNode.prototype, "gain")?.get : undefined;
const _AudioParamSetValueAtTime =
  typeof AudioParam !== "undefined"
    ? (_ObjectGetOwnPropertyDescriptor(AudioParam.prototype, "setValueAtTime")?.value as
        | ((value: number, startTime: number) => unknown)
        | undefined)
    : undefined;
const _AudioParamLinearRamp =
  typeof AudioParam !== "undefined"
    ? (_ObjectGetOwnPropertyDescriptor(AudioParam.prototype, "linearRampToValueAtTime")?.value as
        | ((value: number, endTime: number) => unknown)
        | undefined)
    : undefined;
const _AbortControllerSignalGet = _AbortController
  ? _ObjectGetOwnPropertyDescriptor(_AbortController.prototype, "signal")?.get
  : undefined;
const _AbortSignalAbortedGet =
  typeof AbortSignal !== "undefined" ? _ObjectGetOwnPropertyDescriptor(AbortSignal.prototype, "aborted")?.get : undefined;
const _EventTargetAddListener =
  typeof EventTarget !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(EventTarget.prototype, "addEventListener")?.value
    : undefined;
const _EventTargetRemoveListener =
  typeof EventTarget !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(EventTarget.prototype, "removeEventListener")?.value
    : undefined;
const _setTimeout = typeof setTimeout === "function" ? setTimeout.bind(globalThis) : null;
const _clearTimeout = typeof clearTimeout === "function" ? clearTimeout.bind(globalThis) : null;
const _TextDecoder = typeof TextDecoder === "function" ? TextDecoder : null;
const _TextDecoderDecode = _TextDecoder ? _ObjectGetOwnPropertyDescriptor(_TextDecoder.prototype, "decode")?.value : undefined;
const _JSONParse = JSON.parse;
const _Response = typeof Response !== "undefined" ? Response : null;
const _ResponseOkGet =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "ok")?.get : undefined;
const _ResponseStatusGet =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "status")?.get : undefined;
const _ResponseUrlGet =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "url")?.get : undefined;
const _ResponseRedirectedGet =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "redirected")?.get : undefined;
const _ResponseHeadersGet =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "headers")?.get : undefined;
const _ResponseBodyGet =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "body")?.get : undefined;
const _ResponseArrayBuffer =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "arrayBuffer")?.value : undefined;
const _HeadersGet =
  typeof Headers !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Headers.prototype, "get")?.value : undefined;
const _ReadableStreamGetReader =
  typeof ReadableStream !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ReadableStream.prototype, "getReader")?.value : undefined;
const _ReaderRead =
  typeof ReadableStreamDefaultReader !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(ReadableStreamDefaultReader.prototype, "read")?.value
    : undefined;
const _ReaderCancel =
  typeof ReadableStreamDefaultReader !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(ReadableStreamDefaultReader.prototype, "cancel")?.value
    : undefined;
const _ReaderReleaseLock =
  typeof ReadableStreamDefaultReader !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(ReadableStreamDefaultReader.prototype, "releaseLock")?.value
    : undefined;
const _abByteLengthGet =
  typeof ArrayBuffer !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")?.get : undefined;
const _u8ByteLengthGet =
  typeof Uint8Array !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(_ObjectGetPrototypeOf(Uint8Array.prototype), "byteLength")?.get
    : undefined;
const _Set = Set;
const _SetAdd = Set.prototype.add;
const _SetDelete = Set.prototype.delete;
const _SetHas = Set.prototype.has;
const _SetValues = Set.prototype.values;
const _SetIterNext = _ObjectGetPrototypeOf(new Set().values()).next;
const _ObjectGetOwnPropertySymbols = Object.getOwnPropertySymbols;
const _SymbolDescriptionGet = _ObjectGetOwnPropertyDescriptor(Symbol.prototype, "description")?.get;
const _WeakMap = WeakMap;
const _WeakMapGet = WeakMap.prototype.get;
const _WeakMapSet = WeakMap.prototype.set;
const _WeakMapDelete = WeakMap.prototype.delete;
const _WeakSet = WeakSet;
const _WeakSetHas = WeakSet.prototype.has;
const _WeakSetAdd = WeakSet.prototype.add;
const _EventTargetAddEventListener =
  typeof EventTarget !== "undefined" && typeof EventTarget.prototype.addEventListener === "function"
    ? EventTarget.prototype.addEventListener
    : undefined;
const _AudioNodeDisconnect =
  typeof AudioNode !== "undefined" && typeof AudioNode.prototype.disconnect === "function"
    ? AudioNode.prototype.disconnect
    : undefined;
const _StringTrim = String.prototype.trim;
const SAMPLE_URL_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

/** Maximum per-hap `FX[]` delay stages allowed in a single Strudel hap. */
export const MAX_STRUDEL_FX_DELAY_STAGES = 2;

/** Maximum additive harmonic partial count allowed for Strudel synth waveforms before `waveformN` allocation. */
export const MAX_STRUDEL_SYNTH_PARTIALS = 512;
/** Maximum cumulative duration (seconds) synthesized in JS by Superdough ZZFX `buildSamples` before `createBuffer`. */
export const MAX_STRUDEL_ZZFX_SECONDS = 20;
/** Maximum cumulative duration (seconds) synthesized via Superdough ZZFX per render or evaluation. */
export const MAX_STRUDEL_CUMULATIVE_ZZFX_SECONDS = 120;
/** Maximum uncached `s("crackle")` 2-second AudioBuffer triggers allowed per offline render. */
export const MAX_STRUDEL_CRACKLE_TRIGGERS = 256;
/** Maximum cumulative additive-synth `waveformN` / `createPeriodicWave` harmonics allowed per offline render. */
export const MAX_STRUDEL_PERIODIC_WAVE_HARMONICS = 262_144;
/** Maximum uncached reversed sample (`speed < 0`) `AudioBuffer` clones allowed per offline render. */
export const MAX_STRUDEL_REVERSED_SAMPLE_TRIGGERS = 512;
/** Maximum chained FX stages allowed per hap in `hap.value.FX`. */
export const MAX_STRUDEL_FX_CHAIN = 16;
/** Maximum modulator IDs (`lfo.__ids`, `env.__ids`, `bmod.__ids`) allowed per FX stage. */
export const MAX_STRUDEL_MODULATORS_PER_FX = 8;
/** Maximum bus modulators (`bmod`) allowed across a single hap (top-level + `FX[]`). */
export const MAX_STRUDEL_HAP_BMODS = 2;
/** Maximum sidechain ducking targets per hap (`duckorbit`). */
export const MAX_STRUDEL_DUCK_TARGETS = 8;
/** Maximum output channel routing entries per hap (`channels`). */
export const MAX_STRUDEL_CHANNELS = 16;
/** Maximum orbit index allowed per hap (`orbit`, `duckorbit`). */
export const MAX_STRUDEL_ORBIT = 255;
/** Maximum bus index allowed per hap (`bus`, `s("bus").n()`, `bmod.bus`). */
export const MAX_STRUDEL_BUS = 63;
/** Maximum cut-group index allowed per hap (`cut`). */
export const MAX_STRUDEL_CUT = 255;
/** Minimum cycles-per-second tempo allowed (1 cycle/minute) to prevent multi-decade or Infinity voice durations. */
export const MIN_STRUDEL_CPS = 1 / 60;
/** Maximum voice/FX release tail (seconds) allowed per hap (`release`, `FXrelease`). */
export const MAX_STRUDEL_RELEASE_SECONDS = 60;
/** Maximum voice duration (seconds) allowed per hap (`duration`) and per rendered voice. */
export const MAX_STRUDEL_VOICE_DURATION_SECONDS = 60;
/** Maximum unison voices allowed per hap (`unison`, bounded well below Superdough's 100-voice CPU cliff). */
export const MAX_STRUDEL_UNISON = 16;
/** Maximum `fft` exponent allowed per hap (`2 ** (fft + 5)`, max 4096). */
export const MAX_STRUDEL_FFT = 7;
/** Maximum inline keys allowed in a single `samples(map)` call. */
export const MAX_STRUDEL_SAMPLE_KEYS = 512;
/** Maximum sample variants allowed per key in a single `samples(map)` call. */
export const MAX_STRUDEL_SAMPLE_VARIANTS = 256;
/** Maximum bank entries allowed in a single `aliasBank()` call (accommodates upstream drum machine alias maps). */
export const MAX_STRUDEL_ALIAS_BANKS = 256;
/** Maximum aliases per bank allowed in a single `aliasBank()` call. */
export const MAX_STRUDEL_ALIASES_PER_BANK = 16;
/** Maximum total bank aliases allowed in a single `aliasBank()` call. */
export const MAX_STRUDEL_TOTAL_ALIASES = 512;
/** Maximum total registered entries allowed in Superdough's `soundMap`. */
export const MAX_STRUDEL_SOUNDMAP_ENTRIES = 4096;
const MAX_MODULATOR_CONTROL_LENGTH = 64;

/**
 * Superdough AudioWorklet processor names that evaluate dynamic JS via `new Function`
 * inside `AudioWorkletGlobalScope` and must never be instantiated by untrusted code.
 */
export const BLOCKED_STRUDEL_WORKLET_PROCESSORS: readonly string[] = [
  "byte-beat-processor",
  "generic-processor",
];

/** Hap control keys that leak the host `AudioContext` or trigger dynamic `new Function` evaluation inside Superdough's preloaded AudioWorklets. */
export const BLOCKED_STRUDEL_HAP_KEYS: readonly string[] = [
  "source",
  "workletSrc",
  "workletInputs",
  "byteBeatExpression",
  "bbexpr",
  "byteBeatStartTime",
  "bbst",
];

/** Additional hap control keys shadowed when polluted on `Object.prototype`. */
/** Minimum absolute playback speed for Strudel samples (4 octaves down) to prevent sliceDuration DoS. */
export const MIN_STRUDEL_SAMPLE_SPEED = 0.0625;
/** Maximum absolute playback speed for Strudel samples (6 octaves up). */
export const MAX_STRUDEL_SAMPLE_SPEED = 64;
/** Maximum absolute per-voice `nudge` offset in seconds. */
export const MAX_STRUDEL_NUDGE_SECONDS = 2;

const SHADOWED_STRUDEL_CONTROL_KEYS: readonly string[] = [
  "FX",
  "lfo",
  "env",
  "bmod",
  "duckorbit",
  "duckonset",
  "duckattack",
  "duckdepth",
  "channels",
  "orbit",
  "bus",
  "cut",
  "attack",
  "hold",
  "decay",
  "release",
  "FXrelease",
  "duration",
  "speed",
  "begin",
  "end",
  "loop",
  "clip",
  "ftype",
  "loopBegin",
  "loopEnd",
  "nudge",
  "ir",
  "s",
  "sound",
  "bank",
  "n",
  "unison",
  "analyze",
  "fft",
  "roomsize",
  "roomfade",
  "partials",
  "phases",
  "density",
  "zzfx",
  "cps",
];

const UNSAFE_OBJECT_KEYS = new _Set<string>(["__proto__", "constructor", "prototype"]);
const BLOCKED_HAP_KEY_SET = new _Set<string>(BLOCKED_STRUDEL_HAP_KEYS);
const SYNTH_PARTIAL_SOUNDS = new _Set<string>(["triangle", "tri", "square", "sqr", "sawtooth", "saw", "user"]);
const ZZFX_SOUNDS = new _Set<string>(["zzfx", "z_sine", "z_sawtooth", "z_triangle", "z_square", "z_tan", "z_noise"]);

/**
 * Canonical allowlist of Superdough modulatable control targets (matching
 * `superdough/superdoughdata.mjs`, excluding `byteBeatStartTime`). Restricting
 * `lfo`/`env`/`bmod` `control` and `subControl` to this allowlist prevents
 * arbitrary prototype-chain property lookups inside `superdough/modulators.mjs`.
 */
export const ALLOWED_STRUDEL_MODULATOR_CONTROLS: readonly string[] = [
  "stretch",
  "gain",
  "postgain",
  "pan",
  "tremolo",
  "tremolosync",
  "tremolodepth",
  "tremoloskew",
  "tremolophase",
  "tremoloshape",
  "lfo",
  "lfo_rate",
  "lfo_sync",
  "lfo_depth",
  "lfo_depthabs",
  "lfo_skew",
  "lfo_curve",
  "lfo_dcoffset",
  "env",
  "env_attack",
  "env_decay",
  "env_sustain",
  "env_release",
  "bmod",
  "bmod_depth",
  "bmod_depthabs",
  "cutoff",
  "resonance",
  "lprate",
  "lpsync",
  "lpdepth",
  "lpdepthfrequency",
  "lpshape",
  "lpdc",
  "lpskew",
  "hcutoff",
  "hresonance",
  "hprate",
  "hpsync",
  "hpdepth",
  "hpdepthfrequency",
  "hpshape",
  "hpdc",
  "hpskew",
  "bandf",
  "bandq",
  "bprate",
  "bpsync",
  "bpdepth",
  "bpdepthfrequency",
  "bpshape",
  "bpdc",
  "bpskew",
  "vowel",
  "coarse",
  "crush",
  "shape",
  "shapevol",
  "distort",
  "distortvol",
  "distorttype",
  "compressor",
  "compressorRatio",
  "compressorKnee",
  "compressorAttack",
  "compressorRelease",
  "phaserrate",
  "phasersweep",
  "phasercenter",
  "phaserdepth",
  "delay",
  "delaytime",
  "delayfeedback",
  "delaysync",
  "dry",
  "room",
  "djf",
  "busgain",
  "s",
  "detune",
  "wt",
  "warp",
  "freq",
  "note",
  "wtdc",
  "wtskew",
  "wtrate",
  "wtsync",
  "wtdepth",
  "warpdc",
  "warpskew",
  "warprate",
  "warpsync",
  "warpdepth",
  "fmi",
  "fmi2",
  "fmi3",
  "fmi4",
  "fmi5",
  "fmi6",
  "fmi7",
  "fmi8",
  "fmh",
  "fmh2",
  "fmh3",
  "fmh4",
  "fmh5",
  "fmh6",
  "fmh7",
  "fmh8",
  "pw",
  "pwrate",
  "pwsweep",
  "vib",
  "vibmod",
  "spread",
  "transient",
];
const ALLOWED_MODULATOR_CONTROL_SET = new _Set<string>(ALLOWED_STRUDEL_MODULATOR_CONTROLS);
const MODULATOR_PREFIX_SET = new _Set<string>(["lfo", "env", "bmod"]);
const SAFE_MODULATOR_ID_RE = /^[A-Za-z0-9-]+$/;
const ZZFX_TIME_INDICES: readonly [number, number][] = [
  [3, 0],   // attack
  [4, 0],   // sustain
  [5, 0.1], // release
  [16, 0],  // delay
  [18, 0],  // decay
];
interface CutGroupEntry {
  context: unknown;
  gain: {
    setValueAtTime?: (v: number, t: number) => unknown;
    linearRampToValueAtTime?: (v: number, t: number) => unknown;
  };
}
const activeCutGroups = new _Map<number, CutGroupEntry>();
let cutGroupEpoch = 0;

/**
 * Clear host-managed sample cut groups across evaluations, stops, and offline renders so
 * Superdough's unexported module-global `cutGroups` array is never populated and stale
 * `GainNode`/`AudioBufferSourceNode`/`OfflineAudioContext` instances cannot leak or cross-ramp.
 */
export function resetStrudelCutGroups(): void {
  cutGroupEpoch++;
  _ReflectApply(_MapClear, activeCutGroups, []);
  _ReflectApply(_SetClear, activeWavetableTriggerIds, []);
  pendingWavetableWorklets.length = 0;
}

// Track `wavetable-oscillator-processor` AudioWorkletNodes against the exact wavetable triggers
// in flight when each node was created. A node is stopped and disconnected ONLY once every
// wavetable trigger that was in flight at its creation has settled without claiming it — so
// delayed successful wavetable triggers are never prematurely cut off, and a never-settling
// trigger cannot cause later unrelated worklets to be stopped.
interface PendingWavetableWorklet {
  node: AudioWorkletNode;
  stopAndDisconnect: (n: AudioWorkletNode) => void;
  owners: Set<symbol>;
}
const activeWavetableTriggerIds = new _Set<symbol>();
const pendingWavetableWorklets: PendingWavetableWorklet[] = [];

function claimHandleWavetableWorklets(handle: unknown): void {
  if (!handle || typeof handle !== "object" || pendingWavetableWorklets.length === 0) return;
  const claimed = new _WeakSet<object>();
  const visit = (item: unknown, depth: number): void => {
    if (!item || typeof item !== "object" || depth > 4) return;
    if (_ArrayIsArray(item)) {
      for (let i = 0; i < item.length; i++) visit(item[i], depth + 1);
      return;
    }
    _ReflectApply(_WeakSetAdd, claimed, [item]);
  };
  const nodesMap = (handle as { nodes?: unknown }).nodes;
  if (nodesMap && typeof nodesMap === "object") {
    const keys = _ObjectKeys(nodesMap as Record<string, unknown>);
    for (let i = 0; i < keys.length; i++) {
      visit((nodesMap as Record<string, unknown>)[keys[i]], 0);
    }
  }
  for (let i = pendingWavetableWorklets.length - 1; i >= 0; i--) {
    if (_ReflectApply(_WeakSetHas, claimed, [pendingWavetableWorklets[i].node])) {
      _ReflectApply(_ArraySplice, pendingWavetableWorklets, [i, 1]);
    }
  }
}

function settleWavetableTrigger(triggerId: symbol): void {
  _ReflectApply(_SetDelete, activeWavetableTriggerIds, [triggerId]);
  for (let i = pendingWavetableWorklets.length - 1; i >= 0; i--) {
    const entry = pendingWavetableWorklets[i];
    _ReflectApply(_SetDelete, entry.owners, [triggerId]);
    const remaining = _SetSizeGet ? (_ReflectApply(_SetSizeGet, entry.owners, []) as number) : entry.owners.size;
    if (remaining === 0) {
      _ReflectApply(_ArraySplice, pendingWavetableWorklets, [i, 1]);
      try {
        entry.stopAndDisconnect(entry.node);
      } catch {
        /* ignore */
      }
    }
  }
}

export function noteStrudelWavetableWorkletCreated(
  node: AudioWorkletNode,
  stopAndDisconnect: (n: AudioWorkletNode) => void,
): void {
  if (!node || typeof node !== "object") return;
  const activeCount = _SetSizeGet
    ? (_ReflectApply(_SetSizeGet, activeWavetableTriggerIds, []) as number)
    : activeWavetableTriggerIds.size;
  if (activeCount === 0) return;
  const owners = new _Set<symbol>();
  const iter = _ReflectApply(_SetValues, activeWavetableTriggerIds, []) as IterableIterator<symbol>;
  for (;;) {
    const step = _ReflectApply(_SetIterNext, iter, []) as IteratorResult<symbol>;
    if (step.done) break;
    _ReflectApply(_SetAdd, owners, [step.value]);
  }
  pendingWavetableWorklets[pendingWavetableWorklets.length] = { node, stopAndDisconnect, owners };
}

const wrappedSoundTriggers = new _WeakSet<object>();
const hardenedMapCounts = new _WeakMap<object, number>();
const soundMapLoadQueues = new _WeakMap<object, Promise<unknown>>();
const MAX_SOUNDMAP_KEY_LENGTH = 128;
const MAX_REMOTE_ALIAS_JSON_BYTES = 2 * 1024 * 1024;
interface HardenedSoundMapState {
  origSet: (next: Record<string, unknown>) => void;
  hapOptions?: SanitizeStrudelHapOptions;
  protectedKeys?: Set<string>;
  protectedEntries?: Record<string, unknown>;
  baselineEntries?: Record<string, unknown>;
  baselineCount?: number;
}
const hardenedSoundMaps = new _WeakMap<object, HardenedSoundMapState>();

/**
 * Globals injected by `@strudel/core`, `@strudel/webaudio` (`superdough`), and
 * `@strudel/soundfonts` that would allow untrusted music code to:
 * - Recover blocked globals through `@strudel/core`'s `strudelScope` mirror object
 * - Start or mutate REPL schedulers/clocks directly (bypassing query/CPS/stop bounds)
 * - Leak or replace the host `AudioContext` / `SuperdoughAudioController` (including
 *   via `gainNode().context`, `getClockBridge().audioContext`, or audio-node factories)
 * - Connect raw audio or dynamic `AudioWorklet` processors (`rawdsp`, `dspWorklet`,
 *   `registerWorklet`, `loadWorklets`) directly to destination
 * - Redirect soundfont base URLs (`setSoundfontUrl`), hijack sample-prefix fetchers
 *   (`registerSamplesPrefix`), or poison/wipe the global sound/effect registries
 * - Mutate DOM/UI state (`backgroundImage`, `cleanupUi`, `draw*`) or enumerate devices
 */
export const BLOCKED_STRUDEL_GLOBALS: readonly string[] = [
  // Scope mirror object populated by evalScope() with live references to every export
  "strudelScope",
  // REPL, evaluator, scheduler, and clock controls
  "evaluate",
  "evalScope",
  "repl",
  "webaudioRepl",
  "Cyclist",
  "ClockCollator",
  "ClockBridge",
  "getClockBridge",
  "createClock",
  "renderPatternAudio",
  "setPattern",
  "getPattern",
  "setCpsFunc",
  "setTriggerFunc",
  "getTriggerFunc",
  "getTrigger",
  "setScheduleFunc",
  "getScheduleFunc",
  "getSchedule",
  "setIsStarted",
  "setTime",
  "setClockTime",
  "setStringParser",
  "reset_state",
  "reset_timelines",
  // AudioContext, controller, direct output, and AudioNode factories that call getAudioContext()
  "getAudioDevices",
  "getAudioContext",
  "getAudioContextCurrentTime",
  "setAudioContext",
  "setDefaultAudioContext",
  "getSuperdoughAudioController",
  "setSuperdoughAudioController",
  "superdough",
  "superdoughTrigger",
  "webaudioOutput",
  "connectToDestination",
  "webAudioTimeout",
  "scheduleAtTime",
  "ensureMinimalOutput",
  "releaseAudioNode",
  "cleanupOnEnd",
  "onceEnded",
  "initAudio",
  "initAudioOnFirstClick",
  "onTriggerSample",
  "onTriggerSynth",
  "gainNode",
  "createFilter",
  "drywet",
  "effectSend",
  "applyFM",
  "applyParameterModulators",
  "connectBusModulator",
  "connectEnvelope",
  "connectLFO",
  "getOscillator",
  "getCompressor",
  "getDistortion",
  "getEnvelope",
  "getLfo",
  "getParamADSR",
  "getParamLfo",
  "getPitchEnvelope",
  "getVibratoOscillator",
  "getZZFX",
  "waveformN",
  "reverseBuffer",
  // Worklet & raw DSP surfaces (including historical/variant spellings and dynamic worklet evaluators)
  "dspWorklet",
  "dough",
  "doughTrigger",
  "doughsamples",
  "getWorklet",
  "registerWorklet",
  "registerWorklets",
  "loadWorklet",
  "loadWorklets",
  "rawdsp",
  "rawdspOutput",
  "compileKabel",
  "worklet",
  "bbexpr",
  "byteBeatExpression",
  "byteBeatStartTime",
  "bbst",
  // Persistent Superdough / Strudel default & registry mutators
  "setDefault",
  "setDefaultValue",
  "setDefaultValues",
  "getDefaultValue",
  "resetDefaults",
  "resetDefaultValues",
  "setVersionDefaults",
  "register",
  "registerControl",
  "registerMultiControl",
  "registerLanguage",
  "registerWidgetType",
  "setDefaultJoin",
  "noises",
  "distortionAlgorithms",
  "multiChannelOrbits",
  "voicingRegistry",
  "voicingAlias",
  "addVoicings",
  "registerVoicings",
  "resetVoicings",
  "resetTonalScaleCache",
  "resetScaleStepsCache",
  "setDefaultVoicings",
  "setVoicingRange",
  // Live voicing dictionaries & global state mutators (persisting across desktop/CLI evals)
  "simple",
  "complex",
  "calculateSteps",
  "useRNG",
  "keyAlias",
  // Raw AudioNode source injection & speech synthesis
  "source",
  "src",
  "speak",
  // Soundfont URL redirection & direct AudioContext triggers
  "setSoundfontUrl",
  "loadSoundfont",
  "startPresetNote",
  "getFontBufferSource",
  "registerSoundfonts",
  "resetSoundfontCaches",
  // Sample-map fetchers, buffer loaders, global sound/effect registries, and loggers
  "setPatternQueryBudgetHook",
  "fetchSampleMap",
  "loadBuffer",
  "resetSamplerCaches",
  "getLoadedBuffer",
  "getCachedBuffer",
  "getSampleBuffer",
  "getSampleBufferSource",
  "processSampleMap",
  "registerSampleSource",
  "registerSamplesPrefix",
  "registerSound",
  "registerSynthSounds",
  "registerZZFXSounds",
  "registerChainEffect",
  "registerWaveTable",
  "resetGlobalEffects",
  "resetLoadedSounds",
  "resetSeenKeys",
  "setMultiChannelOrbits",
  "setGainCurve",
  "setLogger",
  "errorLogger",
  "logger",
  "soundMap",
  "getSound",
  "soundAlias",
  "tables",
  // DOM/UI/analyser helpers
  "backgroundImage",
  "cleanupUi",
  "drawTimeScope",
  "drawFrequencyScope",
  "drawLine",
  "analysers",
  "analysersData",
  "getAnalyserById",
  "getAnalyzerData",
  // Control namespace & dynamic control/parameter registrars that re-expose blocked controls or mutate Pattern.prototype
  "controls",
  "createParam",
  "createParams",
  // Superdough reverbGen leaks a BiquadFilterNode (and its OfflineAudioContext) onto window.filterNode
  "filterNode",
  // `@strudel/core` keyboard and mouse state helpers maintain private module-level maps/floats
  // that are never cleared on epoch reset and attach permanent document/window listeners once.
  "getCurrentKeyboardState",
  "keyDown",
  "_keyDown",
  "whenKey",
  "mouseX",
  "mouseY",
  "mousex",
  "mousey",
  // Internal Superdough helper returning shared distortion algorithm function singletons
  "getDistortionAlgorithm",
];

/**
 * Pattern.prototype methods that auto-start playback, wire raw worklets/DSP to
 * destination, or trigger soundfont notes directly on the host AudioContext.
 */
export const BLOCKED_STRUDEL_PATTERN_METHODS: readonly string[] = [
  "play",
  "supradough",
  "dough",
  "rawdsp",
  "soundfont",
  "source",
  "src",
  "speak",
  "_speak",
  "worklet",
  "bbexpr",
  "byteBeatExpression",
  "byteBeatStartTime",
  "bbst",
  "onTrigger",
  "onTriggerTime",
  "draw",
  "drawLine",
  "defragmentHaps",
  "onPaint",
  "getPainters",
  "animate",
  "pianoroll",
  "_pianoroll",
  "punchcard",
  "_punchcard",
  "spiral",
  "_spiral",
  "scope",
  "_scope",
  "tscope",
  "fscope",
  "spectrum",
  "_spectrum",
  "wordfall",
  "pitchwheel",
  "_pitchwheel",
  "markcss",
  "keyDown",
  "whenKey",
  "_whenKey",
];

/** Core Pattern.prototype methods locked non-writable/non-configurable so untrusted patterns cannot poison query/composition pipelines. */
const LOCKED_STRUDEL_PATTERN_METHODS: readonly string[] = [
  "queryArc",
  "set",
  "withState",
  "withHaps",
  "withQuery",
];

const _ObjectProtoRef = Object.prototype;
const _FunctionProtoRef = Function.prototype;
const sealedFunctionsSeen = new _WeakSet<object>();

/**
 * Recursively seal a persistent function object (built-in method, accessor getter/setter, or
 * sandbox helper) by locking all own configurable properties (`name`, `length`, etc.), locking
 * any non-arrow own `prototype` object (`writable: false`, own properties locked, non-extensible),
 * and calling `Object.preventExtensions()` so untrusted code cannot smuggle cross-epoch state
 * onto method functions or their `.prototype` / `.name` / `.length` descriptors.
 */
export function sealFunctionObject(
  fn: unknown,
  seen: WeakSet<object> = sealedFunctionsSeen,
  skipProtos?: Set<object>,
): void {
  if (typeof fn !== "function") return;
  if (_ReflectApply(_WeakSetHas, seen, [fn])) return;
  _ReflectApply(_WeakSetAdd, seen, [fn]);
  try {
    const keys = _ReflectOwnKeys(fn);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const desc = _ObjectGetOwnPropertyDescriptor(fn, key);
      if (!desc) continue;
      if (key === "prototype" && "value" in desc) {
        const fnProto = desc.value;
        if (
          fnProto &&
          (typeof fnProto === "object" || typeof fnProto === "function") &&
          fnProto !== _ObjectProtoRef &&
          fnProto !== _FunctionProtoRef &&
          !(skipProtos && _ReflectApply(_SetHas, skipProtos, [fnProto])) &&
          !_ReflectApply(_WeakSetHas, seen, [fnProto])
        ) {
          _ReflectApply(_WeakSetAdd, seen, [fnProto]);
          try {
            const pKeys = _ReflectOwnKeys(fnProto);
            for (let pi = 0; pi < pKeys.length; pi++) {
              const pk = pKeys[pi];
              const pd = _ObjectGetOwnPropertyDescriptor(fnProto, pk);
              if (!pd) continue;
              if ("value" in pd) {
                if (typeof pd.value === "function") sealFunctionObject(pd.value, seen, skipProtos);
                if (pd.configurable !== false || pd.writable !== false) {
                  try {
                    _ObjectDefineProperty(fnProto, pk, {
                      value: pd.value,
                      writable: false,
                      configurable: false,
                      enumerable: pd.enumerable ?? false,
                    });
                  } catch {
                    /* ignore */
                  }
                }
              } else {
                if (typeof pd.get === "function") sealFunctionObject(pd.get, seen, skipProtos);
                if (typeof pd.set === "function") sealFunctionObject(pd.set, seen, skipProtos);
                if (pd.configurable !== false) {
                  try {
                    _ObjectDefineProperty(fnProto, pk, {
                      get: pd.get,
                      set: pd.set,
                      configurable: false,
                      enumerable: pd.enumerable ?? false,
                    });
                  } catch {
                    /* ignore */
                  }
                }
              }
            }
            if (_ObjectIsExtensible(fnProto)) _ObjectPreventExtensions(fnProto);
          } catch {
            /* ignore exotic prototype */
          }
        }
        if (desc.writable !== false || desc.configurable !== false) {
          try {
            _ObjectDefineProperty(fn, "prototype", {
              value: fnProto,
              writable: false,
              configurable: false,
              enumerable: desc.enumerable ?? false,
            });
          } catch {
            /* ignore */
          }
        }
        continue;
      }
      if ("value" in desc) {
        if (typeof desc.value === "function") sealFunctionObject(desc.value, seen, skipProtos);
        if (desc.configurable !== false || desc.writable !== false) {
          try {
            _ObjectDefineProperty(fn, key, {
              value: desc.value,
              writable: false,
              configurable: false,
              enumerable: desc.enumerable ?? false,
            });
          } catch {
            /* ignore non-redefinable function property */
          }
        }
      } else {
        if (typeof desc.get === "function") sealFunctionObject(desc.get, seen, skipProtos);
        if (typeof desc.set === "function") sealFunctionObject(desc.set, seen, skipProtos);
        if (desc.configurable !== false) {
          try {
            _ObjectDefineProperty(fn, key, {
              get: desc.get,
              set: desc.set,
              configurable: false,
              enumerable: desc.enumerable ?? false,
            });
          } catch {
            /* ignore */
          }
        }
      }
    }
    if (_ObjectIsExtensible(fn)) _ObjectPreventExtensions(fn);
  } catch {
    /* ignore non-extensible or exotic function */
  }
}

const blockedPatternNoop = function (this: unknown) {
  return this;
};
sealFunctionObject(blockedPatternNoop);

const silentUndefinedGetter = function (): undefined {
  return undefined;
};
sealFunctionObject(silentUndefinedGetter);
const silentNoopSetter = function (_value: unknown): void {
  /* intentionally ignored */
};
sealFunctionObject(silentNoopSetter);

/**
 * Globals that `@strudel/web`'s `repl.evaluate()` or Superdough internals (`reverbGen.mjs`)
 * assign to at runtime; locking them as non-configurable no-op accessors keeps them
 * permanently `undefined` without breaking strict-mode assignments or allowing setter traps.
 */
const SILENT_WRITE_BLOCKED_GLOBALS = new _Set<string>(["compileKabel", "filterNode"]);

function lockGlobalUndefined(target: Record<string, unknown>, name: string): void {
  const existing = _ObjectGetOwnPropertyDescriptor(target, name);
  if (_ReflectApply(_SetHas, SILENT_WRITE_BLOCKED_GLOBALS, [name])) {
    if (existing?.configurable === false && existing.get === silentUndefinedGetter && existing.set === silentNoopSetter) {
      return;
    }
    _ObjectDefineProperty(target, name, {
      get: silentUndefinedGetter,
      set: silentNoopSetter,
      configurable: false,
      enumerable: false,
    });
    return;
  }
  if (existing?.configurable === false && existing.writable === false && existing.value === undefined) return;
  _ObjectDefineProperty(target, name, {
    value: undefined,
    writable: false,
    configurable: false,
    enumerable: false,
  });
}

export interface StrudelPatternLockdownOptions {
  /** Lock all own properties on Pattern.prototype and call Object.preventExtensions(). */
  sealAll?: boolean;
  /** Methods that upstream `repl.evaluate()` reassigns on every evaluation (locked as non-configurable read-only value + silent no-op setter). */
  silentWriteMethods?: readonly string[];
}

export interface StrudelLockdownOptions {
  /** Global object to lock down (defaults to `globalThis`; overrideable for isolated unit tests). */
  target?: Record<string, unknown>;
  /** Pattern.prototype to lock `.play()` / `.supradough()` / `.dough()` / `.rawdsp()` / `.soundfont()` / `.then`. */
  patternProto?: Record<string, unknown> | null;
  /** Additional global names to lock to `undefined` alongside `BLOCKED_STRUDEL_GLOBALS`. */
  extraBlockedGlobals?: readonly string[];
  /** Wrapped replacements to mirror into `strudelScope` (or delete if omitted) so raw upstream functions are never retained. */
  sanitizedScopeOverrides?: Record<string, unknown>;
  /** Lock all own properties on Pattern.prototype (and Strudel core prototypes on `target`) and make them non-extensible. */
  sealPatternProto?: boolean;
  /** Pattern.prototype methods to lock with a silent no-op setter (for REPL `injectPatternMethods` reassignments). */
  silentWritePatternMethods?: readonly string[];
  /** Globals on `target` to lock to their current value with a silent no-op setter (for REPL `evalScope` reassignments). */
  silentWriteGlobals?: readonly string[];
  /** Additional core prototypes (`State.prototype`, `Hap.prototype`, `TimeSpan.prototype`, `Fraction.prototype`) to seal. */
  extraSealedProtos?: readonly (object | null | undefined)[];
  /**
   * Lock all remaining allowed Strudel globals (discovered via `strudelScope`) as own
   * non-writable, non-configurable properties on `target` (and `strudelScope`) so untrusted
   * patterns cannot persistently trojanize or brick `s`, `note`, `stack`, etc. across evaluations.
   */
  lockScopeGlobals?: boolean;
}

function lockReadOnlySilentWrite(target: Record<string, unknown>, name: string): void {
  const existing = _ObjectGetOwnPropertyDescriptor(target, name);
  if (!existing) return;
  if ("value" in existing && typeof existing.value === "function") sealFunctionObject(existing.value);
  if (typeof existing.get === "function") sealFunctionObject(existing.get);
  if (typeof existing.set === "function") sealFunctionObject(existing.set);
  if (existing.configurable === false) return;
  if ("value" in existing) {
    const fixed = existing.value;
    const getter = () => fixed;
    sealFunctionObject(getter);
    _ObjectDefineProperty(target, name, {
      configurable: false,
      enumerable: existing.enumerable ?? false,
      get: getter,
      set: silentNoopSetter,
    });
  } else {
    _ObjectDefineProperty(target, name, {
      configurable: false,
      enumerable: existing.enumerable ?? false,
      get: existing.get,
      set: existing.set ?? silentNoopSetter,
    });
  }
}

const FRACTION_INSTANCE_OVERRIDE_KEYS = new _Set<string>(["s", "n", "d"]);

function sealPrototypeObject(
  proto: object | ((...args: never[]) => unknown) | null | undefined,
  silentWriteKeys?: Set<string>,
  instanceOverrideKeys?: Set<string>,
): void {
  if (!proto || (typeof proto !== "object" && typeof proto !== "function")) return;
  const skipSelf = new _Set<object>([proto]);
  const keys = _ReflectOwnKeys(proto);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const desc = _ObjectGetOwnPropertyDescriptor(proto, key);
    if (!desc) continue;
    if ("value" in desc && typeof desc.value === "function") sealFunctionObject(desc.value, sealedFunctionsSeen, skipSelf);
    if (typeof desc.get === "function") sealFunctionObject(desc.get, sealedFunctionsSeen, skipSelf);
    if (typeof desc.set === "function") sealFunctionObject(desc.set, sealedFunctionsSeen, skipSelf);
    if (desc.configurable === false) continue;
    if (typeof key === "string" && silentWriteKeys && _ReflectApply(_SetHas, silentWriteKeys, [key])) {
      lockReadOnlySilentWrite(proto as Record<string, unknown>, key);
      continue;
    }
    if ("value" in desc) {
      if (typeof key === "string" && instanceOverrideKeys && _ReflectApply(_SetHas, instanceOverrideKeys, [key])) {
        const defaultVal = desc.value;
        const getter = () => defaultVal;
        const setter = function (this: unknown, nextVal: unknown) {
          if (this === proto || !this || (typeof this !== "object" && typeof this !== "function")) {
            throw new _TypeError(`Cannot modify sealed prototype property '${key}'.`);
          }
          _ObjectDefineProperty(this, key, {
            value: nextVal,
            writable: true,
            enumerable: true,
            configurable: true,
          });
        };
        sealFunctionObject(getter);
        sealFunctionObject(setter);
        _ObjectDefineProperty(proto, key, {
          configurable: false,
          enumerable: desc.enumerable ?? false,
          get: getter,
          set: setter,
        });
        continue;
      }
      _ObjectDefineProperty(proto, key, {
        configurable: false,
        writable: false,
        enumerable: desc.enumerable ?? false,
        value: desc.value,
      });
    } else {
      _ObjectDefineProperty(proto, key, {
        configurable: false,
        enumerable: desc.enumerable ?? false,
        get: desc.get,
        set: desc.set,
      });
    }
  }
  try {
    if (_ObjectIsExtensible(proto)) _ObjectPreventExtensions(proto);
  } catch {
    /* ignore non-extensible exotic prototype */
  }
}

/**
 * Lock down `Pattern.prototype` playback/DSP/soundfont/then surfaces before or after
 * Strudel initialization. Safe to call multiple times (idempotent).
 */
export function lockdownStrudelPatternPrototype(
  patternProto: Record<string, unknown> | null | undefined,
  opts?: StrudelPatternLockdownOptions,
): void {
  if (!patternProto) return;
  for (let i = 0; i < BLOCKED_STRUDEL_PATTERN_METHODS.length; i++) {
    const method = BLOCKED_STRUDEL_PATTERN_METHODS[i];
    const existing = _ObjectGetOwnPropertyDescriptor(patternProto, method);
    if (existing?.configurable === false && existing.writable === false && existing.value === blockedPatternNoop) continue;
    _ObjectDefineProperty(patternProto, method, {
      configurable: false,
      writable: false,
      enumerable: false,
      value: blockedPatternNoop,
    });
  }
  for (let i = 0; i < LOCKED_STRUDEL_PATTERN_METHODS.length; i++) {
    const method = LOCKED_STRUDEL_PATTERN_METHODS[i];
    const existing = _ObjectGetOwnPropertyDescriptor(patternProto, method);
    if (!existing) continue;
    if ("value" in existing && typeof existing.value === "function") sealFunctionObject(existing.value);
    if (typeof existing.get === "function") sealFunctionObject(existing.get);
    if (typeof existing.set === "function") sealFunctionObject(existing.set);
    if (existing.configurable === false) continue;
    if ("value" in existing) {
      _ObjectDefineProperty(patternProto, method, {
        configurable: false,
        writable: false,
        enumerable: existing.enumerable ?? false,
        value: existing.value,
      });
    } else {
      _ObjectDefineProperty(patternProto, method, {
        configurable: false,
        enumerable: existing.enumerable ?? false,
        get: existing.get,
        set: existing.set,
      });
    }
  }
  const existingThen = _ObjectGetOwnPropertyDescriptor(patternProto, "then");
  if (!(existingThen?.configurable === false && existingThen.writable === false && existingThen.value === undefined)) {
    _ObjectDefineProperty(patternProto, "then", {
      value: undefined,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
  if (opts?.sealAll) {
    const swSet = opts.silentWriteMethods?.length ? new _Set<string>(opts.silentWriteMethods) : undefined;
    sealPrototypeObject(patternProto, swSet);
  }
}

const capturedStrudelScopes = new _WeakMap<object, Record<string, unknown>>();

/**
 * Strip all blocked globals from both `globalThis` and `@strudel/core`'s `strudelScope`
 * mirror object, lock `globalThis.strudelScope` to `undefined`, and lock dangerous
 * `Pattern.prototype` methods.
 */
const deepFreezePlain = (val: unknown, depth = 0, seen = new _WeakSet<object>()): void => {
  if (!val || typeof val !== "object" || depth > 4) return;
  if (_ReflectApply(_WeakSetHas, seen, [val])) return;
  _ReflectApply(_WeakSetAdd, seen, [val]);
  try {
    _ObjectFreeze(val);
  } catch {
    // ES Module Namespace exotic objects (e.g. `import * as soundfontList`) throw TypeError
    // on `Object.freeze()`; continue recursing so their exported arrays/objects are still frozen.
  }
  const keys = _ObjectKeys(val as Record<string, unknown>);
  for (let i = 0; i < keys.length; i++) {
    deepFreezePlain((val as Record<string, unknown>)[keys[i]], depth + 1, seen);
  }
};

export function lockdownStrudelScope(opts: StrudelLockdownOptions = {}): void {
  const target = opts.target ?? (globalThis as Record<string, unknown>);
  const rawScopeObj = target.strudelScope;
  let scopeRec: Record<string, unknown> | undefined;
  if (rawScopeObj && typeof rawScopeObj === "object") {
    scopeRec = rawScopeObj as Record<string, unknown>;
    _ReflectApply(_WeakMapSet, capturedStrudelScopes, [target, scopeRec]);
  } else {
    scopeRec = _ReflectApply(_WeakMapGet, capturedStrudelScopes, [target]) as Record<string, unknown> | undefined;
  }
  const extra = opts.extraBlockedGlobals ?? [];

  // Freeze live mutable internal arrays/objects returned by `getDefaultValue("channels")` (and
  // remaining mutable exports) BEFORE locking `getDefaultValue` to undefined so untrusted code
  // cannot tamper with Superdough's shared default channel array (`[1, 2]`).
  for (const container of [target, scopeRec]) {
    if (!container) continue;
    const origGetDefaultValue = container.getDefaultValue;
    if (typeof origGetDefaultValue === "function") {
      try {
        const defaultChannels = _ReflectApply(origGetDefaultValue as (k: string) => unknown, undefined, ["channels"]);
        if (defaultChannels && typeof defaultChannels === "object") {
          _ObjectFreeze(defaultChannels);
        }
      } catch {
        /* ignore */
      }
    }
    for (const frozenExport of ["StartRules", "soundfontList"] as const) {
      const val = container[frozenExport];
      if (val && typeof val === "object") {
        deepFreezePlain(val);
      }
    }
  }

  if (scopeRec) {
    for (let i = 0; i < BLOCKED_STRUDEL_GLOBALS.length; i++) {
      const name = BLOCKED_STRUDEL_GLOBALS[i];
      if (_ReflectApply(_SetHas, SILENT_WRITE_BLOCKED_GLOBALS, [name])) {
        lockGlobalUndefined(scopeRec, name);
      } else {
        _ReflectDeleteProperty(scopeRec, name);
      }
    }
    for (let i = 0; i < extra.length; i++) {
      _ReflectDeleteProperty(scopeRec, extra[i]);
    }
    if (opts.sanitizedScopeOverrides) {
      for (const [k, v] of Object.entries(opts.sanitizedScopeOverrides)) {
        scopeRec[k] = v;
      }
    }
  }

  const frozenPlainSeen = new _WeakSet<object>();
  const deepFreezePlainObject = (obj: unknown, depth = 0): void => {
    if (!obj || typeof obj !== "object" || depth > 4) return;
    if (obj === target || obj === scopeRec) return;
    if (_ReflectApply(_WeakSetHas, frozenPlainSeen, [obj])) return;
    _ReflectApply(_WeakSetAdd, frozenPlainSeen, [obj]);
    try {
      if (_ObjectIsFrozen(obj)) return;
    } catch {
      return;
    }
    const proto = _ObjectGetPrototypeOf(obj);
    if (proto !== Object.prototype && proto !== null && !_ArrayIsArray(obj)) return;
    const names = _ObjectGetOwnPropertyNames(obj);
    for (let i = 0; i < names.length; i++) {
      const d = _ObjectGetOwnPropertyDescriptor(obj, names[i]);
      if (d && "value" in d) {
        if (d.value && typeof d.value === "object") {
          deepFreezePlainObject(d.value, depth + 1);
        } else if (typeof d.value === "function") {
          sealFunctionObject(d.value);
        }
      } else if (d) {
        if (typeof d.get === "function") sealFunctionObject(d.get);
        if (typeof d.set === "function") sealFunctionObject(d.set);
      }
    }
    try {
      _ObjectFreeze(obj);
    } catch {
      /* ignore */
    }
  };
  for (const dictKey of ["simple", "complex"] as const) {
    for (const container of [target, scopeRec]) {
      if (!container) continue;
      const d = _ObjectGetOwnPropertyDescriptor(container, dictKey);
      if (d && "value" in d && d.value && typeof d.value === "object") {
        deepFreezePlainObject(d.value);
      }
    }
  }

  for (let i = 0; i < BLOCKED_STRUDEL_GLOBALS.length; i++) {
    lockGlobalUndefined(target, BLOCKED_STRUDEL_GLOBALS[i]);
  }
  for (let i = 0; i < extra.length; i++) {
    lockGlobalUndefined(target, extra[i]);
  }

  if (opts.silentWriteGlobals) {
    for (let i = 0; i < opts.silentWriteGlobals.length; i++) {
      const name = opts.silentWriteGlobals[i];
      lockReadOnlySilentWrite(target, name);
      if (scopeRec) {
        lockReadOnlySilentWrite(scopeRec, name);
      }
    }
  }

  if (opts.lockScopeGlobals && scopeRec) {
    const deferredCoreProtos = new _Set<object>();
    if (opts.patternProto) _ReflectApply(_SetAdd, deferredCoreProtos, [opts.patternProto]);
    for (const coreCtorName of ["Pattern", "State", "Hap", "TimeSpan", "Fraction"] as const) {
      const ctor = target[coreCtorName] as { prototype?: unknown; _original?: { prototype?: unknown } } | undefined;
      if (ctor?.prototype && typeof ctor.prototype === "object") {
        _ReflectApply(_SetAdd, deferredCoreProtos, [ctor.prototype]);
      }
      if (ctor?._original?.prototype && typeof ctor._original.prototype === "object") {
        _ReflectApply(_SetAdd, deferredCoreProtos, [ctor._original.prototype]);
      }
    }
    const scopeKeys = _ReflectOwnKeys(scopeRec);
    for (let i = 0; i < scopeKeys.length; i++) {
      const key = scopeKeys[i];
      if (typeof key !== "string" || !key) continue;
      for (const container of [target, scopeRec]) {
        const desc = _ObjectGetOwnPropertyDescriptor(container, key);
        if (!desc || desc.configurable === false) continue;
        try {
          if ("value" in desc) {
            if (
              opts.patternProto &&
              desc.value &&
              typeof desc.value === "object" &&
              _ObjectGetPrototypeOf(desc.value) === opts.patternProto
            ) {
              try {
                const patObj = desc.value as Record<string, unknown>;
                const freezeOwnedValue = (val: unknown, depth = 0): void => {
                  if (!val || depth > 3) return;
                  if (typeof val === "function") {
                    sealFunctionObject(val, sealedFunctionsSeen, deferredCoreProtos);
                    return;
                  }
                  if (typeof val !== "object") return;
                  if (_ObjectIsFrozen(val)) return;
                  const keys = _ReflectOwnKeys(val);
                  for (let kIdx = 0; kIdx < keys.length; kIdx++) {
                    const kd = _ObjectGetOwnPropertyDescriptor(val, keys[kIdx]);
                    if (!kd) continue;
                    if ("value" in kd) {
                      freezeOwnedValue(kd.value, depth + 1);
                    } else {
                      if (typeof kd.get === "function") sealFunctionObject(kd.get, sealedFunctionsSeen, deferredCoreProtos);
                      if (typeof kd.set === "function") sealFunctionObject(kd.set, sealedFunctionsSeen, deferredCoreProtos);
                    }
                    if (kd.configurable !== false) {
                      try {
                        if ("value" in kd) {
                          _ObjectDefineProperty(val, keys[kIdx], {
                            value: kd.value,
                            writable: false,
                            configurable: false,
                            enumerable: kd.enumerable ?? true,
                          });
                        } else {
                          _ObjectDefineProperty(val, keys[kIdx], {
                            get: kd.get,
                            set: kd.set,
                            configurable: false,
                            enumerable: kd.enumerable ?? true,
                          });
                        }
                      } catch {
                        /* ignore */
                      }
                    }
                  }
                  try {
                    if (_ObjectIsExtensible(val)) _ObjectPreventExtensions(val);
                  } catch {
                    /* ignore */
                  }
                };
                const ownNames = _ObjectGetOwnPropertyNames(patObj);
                for (let j = 0; j < ownNames.length; j++) {
                  const pk = ownNames[j];
                  if (pk === "__steps" || pk === "__steps_source" || pk === "__weight") continue;
                  const pd = _ObjectGetOwnPropertyDescriptor(patObj, pk);
                  if (!pd) continue;
                  if ("value" in pd) {
                    freezeOwnedValue(pd.value, 0);
                  } else {
                    if (typeof pd.get === "function") sealFunctionObject(pd.get, sealedFunctionsSeen, deferredCoreProtos);
                    if (typeof pd.set === "function") sealFunctionObject(pd.set, sealedFunctionsSeen, deferredCoreProtos);
                  }
                  if (pd.configurable === false) continue;
                  if ("value" in pd) {
                    _ObjectDefineProperty(patObj, pk, {
                      value: pd.value,
                      writable: false,
                      configurable: false,
                      enumerable: pd.enumerable ?? true,
                    });
                  } else {
                    _ObjectDefineProperty(patObj, pk, {
                      get: pd.get,
                      set: pd.set,
                      configurable: false,
                      enumerable: pd.enumerable ?? true,
                    });
                  }
                }
                // `@strudel/mini` writes `pat.__steps_source = ...` onto `silence` when parsing `~` rests;
                // freeze the initial metadata object (e.g. `Fraction` in `itri.__steps` / `tri.__steps` /
                // `silence.__steps`) and lock internal step metadata as non-configurable silent-write slots
                // before preventing extensions so untrusted code cannot poison built-in signals across epochs.
                for (const metaKey of ["__steps", "__steps_source", "__weight"] as const) {
                  const md = _ObjectGetOwnPropertyDescriptor(patObj, metaKey);
                  if (md && md.configurable === false) continue;
                  const initialMeta = md && "value" in md ? md.value : undefined;
                  freezeOwnedValue(initialMeta, 0);
                  const metaGetter = () => initialMeta;
                  sealFunctionObject(metaGetter);
                  _ObjectDefineProperty(patObj, metaKey, {
                    configurable: false,
                    enumerable: false,
                    get: metaGetter,
                    set: silentNoopSetter,
                  });
                }
                if (_ObjectIsExtensible(patObj)) _ObjectPreventExtensions(patObj);
              } catch {
                /* ignore */
              }
            } else if (typeof desc.value === "function") {
              sealFunctionObject(desc.value, sealedFunctionsSeen, deferredCoreProtos);
            } else if (desc.value && typeof desc.value === "object") {
              // Deep-freeze plain objects/arrays exported into `strudelScope` (such as
              // `plyWith`, `plyForEach`, `euclidLegato`, `euclidLegatoRot`) so Epoch 1
              // cannot mutate them or attach persistent cross-epoch expandos.
              deepFreezePlainObject(desc.value);
            }
            _ObjectDefineProperty(container, key, {
              configurable: false,
              writable: false,
              enumerable: desc.enumerable ?? true,
              value: desc.value,
            });
          } else {
            _ObjectDefineProperty(container, key, {
              configurable: false,
              enumerable: desc.enumerable ?? true,
              get: desc.get,
              set: desc.set,
            });
          }
        } catch {
          /* ignore non-configurable host global */
        }
      }
    }
    try {
      if (_ObjectIsExtensible(scopeRec)) _ObjectPreventExtensions(scopeRec);
    } catch {
      /* ignore */
    }
  }

  if (opts.patternProto) {
    lockdownStrudelPatternPrototype(opts.patternProto, {
      sealAll: opts.sealPatternProto,
      silentWriteMethods: opts.silentWritePatternMethods,
    });
  }
  if (opts.sealPatternProto) {
    const patternCtor =
      (opts.patternProto && typeof (opts.patternProto as { constructor?: unknown }).constructor === "function"
        ? ((opts.patternProto as { constructor?: unknown }).constructor as (...args: never[]) => unknown)
        : undefined) ??
      (typeof target.Pattern === "function" ? (target.Pattern as (...args: never[]) => unknown) : undefined);
    if (patternCtor && patternCtor !== Object) {
      sealPrototypeObject(patternCtor);
    }
    for (const coreCtorName of ["Pattern", "State", "Hap", "TimeSpan", "Fraction"] as const) {
      const ctor = target[coreCtorName] as unknown;
      const protoOverrideKeys = coreCtorName === "Fraction" ? FRACTION_INSTANCE_OVERRIDE_KEYS : undefined;
      if (typeof ctor === "function") {
        const coreProto = (ctor as { prototype?: unknown }).prototype;
        if (coreProto && typeof coreProto === "object") {
          sealPrototypeObject(coreProto, undefined, protoOverrideKeys);
        }
        // `@strudel/core`'s `Fraction` is an arrow factory (`const m = (t) => T(t); m._original = T;`)
        // whose own `.prototype` is `undefined`, leaving `Fraction._original` and `Fraction._original.prototype`
        // (`Object.getPrototypeOf(Fraction(0))`) extensible unless sealed explicitly.
        const origCtor = (ctor as { _original?: unknown })._original;
        if (typeof origCtor === "function") {
          const origProto = (origCtor as { prototype?: unknown }).prototype;
          if (origProto && typeof origProto === "object") {
            if (coreCtorName === "Fraction") _ReflectApply(_WeakSetAdd, knownFractionProtos, [origProto]);
            sealPrototypeObject(origProto, undefined, protoOverrideKeys);
          }
          sealPrototypeObject(origCtor as (...args: never[]) => unknown);
        }
        if (coreCtorName === "Fraction") {
          try {
            const sample = _ReflectApply(ctor as (n: number) => unknown, undefined, [0]);
            if (sample && typeof sample === "object") {
              const sampleProto = _ObjectGetPrototypeOf(sample);
              if (sampleProto && typeof sampleProto === "object" && sampleProto !== Object.prototype) {
                _ReflectApply(_WeakSetAdd, knownFractionProtos, [sampleProto]);
                sealPrototypeObject(sampleProto, undefined, FRACTION_INSTANCE_OVERRIDE_KEYS);
                const sampleCtor = (sampleProto as { constructor?: unknown }).constructor;
                if (typeof sampleCtor === "function" && sampleCtor !== Object) {
                  sealPrototypeObject(sampleCtor as (...args: never[]) => unknown);
                }
              }
            }
          } catch {
            /* ignore if Fraction(0) is unavailable in synthetic test scopes */
          }
        }
        sealPrototypeObject(ctor as (...args: never[]) => unknown);
        const ctorDesc = _ObjectGetOwnPropertyDescriptor(target, coreCtorName);
        if (ctorDesc && ctorDesc.configurable !== false) {
          try {
            _ObjectDefineProperty(target, coreCtorName, {
              configurable: false,
              writable: false,
              enumerable: ctorDesc.enumerable ?? true,
              value: ctor,
            });
          } catch {
            /* ignore non-configurable host global */
          }
        }
      }
    }
  }
  if (opts.extraSealedProtos) {
    for (let i = 0; i < opts.extraSealedProtos.length; i++) {
      const extraProto = opts.extraSealedProtos[i];
      sealPrototypeObject(extraProto);
      const extraCtor =
        extraProto && typeof (extraProto as { constructor?: unknown }).constructor === "function"
          ? ((extraProto as { constructor?: unknown }).constructor as (...args: never[]) => unknown)
          : undefined;
      if (extraCtor && extraCtor !== Object) {
        sealPrototypeObject(extraCtor);
      }
    }
  }
}

function normalizeSoundKey(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  const parts = _ReflectApply(_StringSplit, raw, [":"]) as string[];
  const base = parts[0] ?? "";
  if (!base) return null;
  return _ReflectApply(_StringToLowerCase, base, []) as string;
}

function resolveEffectiveSoundName(value: Record<string, unknown>, explicitSoundName?: string): string | null {
  if (explicitSoundName) {
    return normalizeSoundKey(explicitSoundName);
  }
  let key: string | null = null;
  if (_ObjectHasOwn(value, "s") && value.s != null) {
    key = normalizeSoundKey(value.s);
  }
  if (!key && _ObjectHasOwn(value, "sound") && value.sound != null) {
    key = normalizeSoundKey(value.sound);
  }
  if (!key) {
    const hasNote = _ObjectHasOwn(value, "note") && value.note != null;
    const hasFreq = _ObjectHasOwn(value, "freq") && value.freq != null;
    const hasN = _ObjectHasOwn(value, "n") && value.n != null;
    key = hasNote || hasFreq || hasN ? "triangle" : null;
  }
  const bank = _ObjectHasOwn(value, "bank") ? value.bank : undefined;
  if (bank && !(key && _ReflectApply(_SetHas, SYNTH_PARTIAL_SOUNDS, [key]))) return null;
  return key;
}

function clampPartialsValue(raw: unknown): unknown {
  if (raw === undefined || raw === null) return raw;
  if (typeof raw === "object") {
    const rawLen = _Number((raw as { length?: unknown }).length);
    if (!_isFinite(rawLen) || rawLen <= 0) return [];
    const len = _MathMin(MAX_STRUDEL_SYNTH_PARTIALS, _MathTrunc(rawLen));
    const copy: number[] = new Array(len);
    for (let i = 0; i < len; i++) {
      const v = _Number((raw as Record<number, unknown>)[i]);
      copy[i] = _isFinite(v) ? v : 0;
    }
    return copy;
  }
  const n = _Number(raw);
  if (!_isFinite(n) || n <= 0) return 0;
  return _MathMin(MAX_STRUDEL_SYNTH_PARTIALS, _MathTrunc(n));
}

function sanitizePhasesValue(raw: unknown): number[] | undefined {
  if (raw === undefined || raw === null || typeof raw !== "object") return undefined;
  const rawLen = _Number((raw as { length?: unknown }).length);
  if (!_isFinite(rawLen) || rawLen <= 0) return [];
  const len = _MathMin(MAX_STRUDEL_SYNTH_PARTIALS, _MathTrunc(rawLen));
  const copy: number[] = new Array(len);
  for (let i = 0; i < len; i++) {
    const v = _Number((raw as Record<number, unknown>)[i]);
    copy[i] = _isFinite(v) ? _MathMax(-1e6, _MathMin(1e6, v)) : 0;
  }
  return copy;
}

/**
 * Count the number of additive harmonics `waveformN()` will synthesize for a sanitized
 * hap value (returns `0` when stock oscillators are used instead of `createPeriodicWave`).
 */
export function countStrudelPeriodicWaveHarmonics(val: unknown, soundName: string): number {
  if (!val || typeof val !== "object") return 0;
  if (!_ReflectApply(_SetHas, SYNTH_PARTIAL_SOUNDS, [soundName]) || soundName === "sine") return 0;
  const rec = val as Record<string, unknown>;
  const partials = rec.partials !== undefined && rec.partials !== null ? rec.partials : rec.n;
  if (!partials) return 0;
  if (typeof partials === "number") {
    return _isFinite(partials) && partials > 0 ? _MathMin(MAX_STRUDEL_SYNTH_PARTIALS, _MathTrunc(partials)) : 0;
  }
  if (typeof partials === "object") {
    const len = _Number((partials as { length?: unknown }).length);
    return _isFinite(len) && len > 0 ? _MathMin(MAX_STRUDEL_SYNTH_PARTIALS, _MathTrunc(len)) : 0;
  }
  return 0;
}

function clampZzfxParamsArray(raw: unknown): Array<number | undefined> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const rawLen = _Number((raw as { length?: unknown }).length);
  if (!_isFinite(rawLen) || rawLen <= 0) return [];
  const len = _MathMin(20, _MathTrunc(rawLen));
  const out: Array<number | undefined> = new Array(len);
  for (let i = 0; i < len; i++) {
    const entry = (raw as Record<number, unknown>)[i];
    if (entry === undefined) {
      out[i] = undefined;
    } else {
      const n = _Number(entry);
      out[i] = _isFinite(n) ? n : undefined;
    }
  }
  let total = 0;
  for (let i = 0; i < ZZFX_TIME_INDICES.length; i++) {
    const [idx, fallback] = ZZFX_TIME_INDICES[i];
    if (idx < len && out[idx] !== undefined) {
      const clamped = _MathMax(0, _MathMin(MAX_STRUDEL_ZZFX_SECONDS, out[idx]!));
      out[idx] = clamped;
      total += clamped;
    } else {
      total += fallback;
    }
  }
  if (total > MAX_STRUDEL_ZZFX_SECONDS) {
    const scale = MAX_STRUDEL_ZZFX_SECONDS / total;
    for (let i = 0; i < ZZFX_TIME_INDICES.length; i++) {
      const [idx] = ZZFX_TIME_INDICES[i];
      if (idx < len && out[idx] !== undefined && out[idx]! > 0) {
        out[idx] = out[idx]! * scale;
      }
    }
  }
  return out;
}

function clampNonNegativeDuration(raw: unknown, fallback: number): number {
  const n = _Number(raw);
  if (!_isFinite(n)) return fallback;
  return _MathMax(0, _MathMin(MAX_STRUDEL_ZZFX_SECONDS, n));
}

function clampZzfxControlTimings(out: Record<string, unknown>): void {
  const hasAttack = out.attack !== undefined;
  const hasDecay = out.decay !== undefined;
  const hasRelease = out.release !== undefined;
  const hasZdelay = out.zdelay !== undefined;
  const hasDuration = out.duration !== undefined;

  let attack = hasAttack ? clampNonNegativeDuration(out.attack, 0) : 0;
  let decay = hasDecay ? clampNonNegativeDuration(out.decay, 0) : 0;
  let release = hasRelease ? clampNonNegativeDuration(out.release, 0.1) : 0.1;
  let zdelay = hasZdelay ? clampNonNegativeDuration(out.zdelay, 0) : 0;
  let duration = hasDuration ? clampNonNegativeDuration(out.duration, 0.2) : 0.2;

  const total = _MathMax(duration, attack + decay) + release + zdelay;
  if (total > MAX_STRUDEL_ZZFX_SECONDS) {
    const scale = MAX_STRUDEL_ZZFX_SECONDS / total;
    attack *= scale;
    decay *= scale;
    release *= scale;
    zdelay *= scale;
    duration *= scale;
  }

  if (hasAttack) out.attack = attack;
  if (hasDecay) out.decay = decay;
  if (hasRelease) out.release = release;
  if (hasZdelay) out.zdelay = zdelay;
  if (hasDuration) out.duration = duration;
}

/** Estimate the total ZZFX synthesis duration (seconds) for a sanitized hap value before `buildSamples()` runs. */
export function estimateZzfxDurationSeconds(val: unknown): number {
  if (!val || typeof val !== "object") return 0.3;
  const rec = val as Record<string, unknown>;
  const zzfx = _ObjectHasOwn(rec, "zzfx") ? rec.zzfx : undefined;
  if (_ArrayIsArray(zzfx)) {
    let total = 0;
    for (let i = 0; i < ZZFX_TIME_INDICES.length; i++) {
      const [idx, fallback] = ZZFX_TIME_INDICES[i];
      const raw = idx < zzfx.length ? zzfx[idx] : undefined;
      const n = raw === undefined ? fallback : _Number(raw);
      total += _isFinite(n) && n >= 0 ? _MathMin(MAX_STRUDEL_ZZFX_SECONDS, n) : fallback;
    }
    return _MathMin(MAX_STRUDEL_ZZFX_SECONDS, total);
  }
  const attack = _ObjectHasOwn(rec, "attack") && rec.attack !== undefined ? clampNonNegativeDuration(rec.attack, 0) : 0;
  const decay = _ObjectHasOwn(rec, "decay") && rec.decay !== undefined ? clampNonNegativeDuration(rec.decay, 0) : 0;
  const release = _ObjectHasOwn(rec, "release") && rec.release !== undefined ? clampNonNegativeDuration(rec.release, 0.1) : 0.1;
  const zdelay = _ObjectHasOwn(rec, "zdelay") && rec.zdelay !== undefined ? clampNonNegativeDuration(rec.zdelay, 0) : 0;
  const duration = _ObjectHasOwn(rec, "duration") && rec.duration !== undefined ? clampNonNegativeDuration(rec.duration, 0.2) : 0.2;
  return _MathMin(MAX_STRUDEL_ZZFX_SECONDS, _MathMax(duration, attack + decay) + release + zdelay);
}

function shadowUndefined(obj: Record<string, unknown>, key: string): void {
  if (obj[key] !== undefined) {
    _ObjectDefineProperty(obj, key, {
      value: undefined,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
}

function deleteAndShadow(obj: Record<string, unknown>, key: string): void {
  _ReflectDeleteProperty(obj, key);
  shadowUndefined(obj, key);
}

function clampFinite(raw: unknown, min: number, max: number, fallback: number): number {
  const n = _Number(raw);
  if (!_isFinite(n)) return fallback;
  return _MathMax(min, _MathMin(max, n));
}

function parseAllowedModulatorControl(raw: unknown): { control: string; base: string } | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_MODULATOR_CONTROL_LENGTH) return null;
  if (_ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [raw])) return null;
  if (_ReflectApply(_SetHas, ALLOWED_MODULATOR_CONTROL_SET, [raw])) {
    const parts = _ReflectApply(_StringSplit, raw, ["_"]) as string[];
    return { control: raw, base: parts[0] };
  }
  const parts = _ReflectApply(_StringSplit, raw, ["_"]) as string[];
  if (
    parts.length === 2 &&
    _ReflectApply(_SetHas, MODULATOR_PREFIX_SET, [parts[0]]) &&
    parts[1].length > 0 &&
    !_ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [parts[1]]) &&
    (_ReflectApply(_RegExpTest, SAFE_MODULATOR_ID_RE, [parts[1]]) as boolean)
  ) {
    return { control: raw, base: parts[0] };
  }
  return null;
}

function isAllowedModulatorSubControl(baseControl: string, rawSub: unknown): rawSub is string {
  if (typeof rawSub !== "string" || !rawSub || rawSub.length > MAX_MODULATOR_CONTROL_LENGTH) return false;
  if (_ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [rawSub])) return false;
  return _ReflectApply(_SetHas, ALLOWED_MODULATOR_CONTROL_SET, [`${baseControl}_${rawSub}`]) as boolean;
}

function isSoundInheritedFromPrototype(
  rawName: unknown,
  soundMapObj: SuperdoughSoundMapLike | null | undefined,
): boolean {
  if (typeof rawName !== "string" || !rawName || !soundMapObj || typeof soundMapObj.get !== "function") return false;
  const sm = soundMapObj.get();
  if (!sm || typeof sm !== "object") return false;
  const key = normalizeSoundKey(rawName);
  if (!key) return false;
  return (key in sm && !_ObjectHasOwn(sm, key)) || (rawName in sm && !_ObjectHasOwn(sm, rawName));
}

function sanitizeModulatorBlock(
  raw: unknown,
  modKind: "lfo" | "env" | "bmod",
  fxCount: number,
  modBudget?: { remaining: number },
  workletBudget?: { remaining: number },
  bmodBudget?: { remaining: number },
): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || _ArrayIsArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  if (!_ObjectHasOwn(rec, "__ids")) return undefined;
  const rawIds = rec.__ids;
  if (!_ArrayIsArray(rawIds)) return undefined;
  const cleanIds: Array<string | number> = [];
  const block: Record<string, unknown> = { __ids: cleanIds };
  const limit = _MathMin(rawIds.length, MAX_STRUDEL_MODULATORS_PER_FX);
  const usesWorklet = modKind === "lfo" || modKind === "env" || modKind === "bmod";
  for (let i = 0; i < limit; i++) {
    if (modBudget && modBudget.remaining <= 0) break;
    if (usesWorklet && workletBudget && workletBudget.remaining <= 0) break;
    if (modKind === "bmod" && bmodBudget && bmodBudget.remaining <= 0) break;
    const id = rawIds[i];
    if (typeof id !== "string" && (typeof id !== "number" || !_isFinite(id))) continue;
    const idKey = _String(id);
    if (!idKey || idKey === "__ids" || _ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [idKey])) continue;
    if (!_ObjectHasOwn(rec, idKey)) continue;
    const rawParams = rec[idKey];
    if (!rawParams || typeof rawParams !== "object" || _ArrayIsArray(rawParams)) continue;
    const pRec = rawParams as Record<string, unknown>;
    const cleanParams: Record<string, unknown> = {};
    const pKeys = _ObjectKeys(pRec);
    for (let j = 0; j < pKeys.length; j++) {
      const pk = pKeys[j];
      if (_ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [pk]) || _ReflectApply(_SetHas, BLOCKED_HAP_KEY_SET, [pk])) continue;
      cleanParams[pk] = pRec[pk];
    }
    let baseControl = modKind === "lfo" ? "lfo" : "";
    if (_ObjectHasOwn(cleanParams, "control") && cleanParams.control !== undefined) {
      const parsed = parseAllowedModulatorControl(cleanParams.control);
      if (!parsed) continue;
      cleanParams.control = parsed.control;
      baseControl = parsed.base;
    } else {
      shadowUndefined(cleanParams, "control");
    }
    if (_ObjectHasOwn(cleanParams, "subControl") && cleanParams.subControl !== undefined) {
      if (!baseControl || !isAllowedModulatorSubControl(baseControl, cleanParams.subControl)) {
        deleteAndShadow(cleanParams, "subControl");
      }
    } else {
      shadowUndefined(cleanParams, "subControl");
    }
    if (_ObjectHasOwn(cleanParams, "fxi") && cleanParams.fxi !== undefined) {
      const rawFxi = cleanParams.fxi;
      if (rawFxi !== "main") {
        const fi = _Number(rawFxi);
        if (_isInteger(fi) && fi >= 0 && fi < fxCount && fi < MAX_STRUDEL_FX_CHAIN) {
          cleanParams.fxi = fi;
        } else {
          deleteAndShadow(cleanParams, "fxi");
        }
      }
    } else {
      shadowUndefined(cleanParams, "fxi");
    }
    if (modKind === "bmod") {
      const bn = _ObjectHasOwn(cleanParams, "bus") && cleanParams.bus !== undefined ? _Number(cleanParams.bus) : 0;
      cleanParams.bus = _isInteger(bn) && bn >= 0 && bn <= MAX_STRUDEL_BUS ? bn : 0;
    } else if (!_ObjectHasOwn(cleanParams, "bus")) {
      shadowUndefined(cleanParams, "bus");
    }
    if (!_ObjectHasOwn(cleanParams, "dc")) shadowUndefined(cleanParams, "dc");
    scrubNonPrimitiveValues(cleanParams);
    for (let j = 0; j < BLOCKED_STRUDEL_HAP_KEYS.length; j++) {
      shadowUndefined(cleanParams, BLOCKED_STRUDEL_HAP_KEYS[j]);
    }
    if (modBudget) modBudget.remaining--;
    if (usesWorklet && workletBudget) workletBudget.remaining--;
    if (modKind === "bmod" && bmodBudget) bmodBudget.remaining--;
    cleanIds[cleanIds.length] = id;
    block[idKey] = cleanParams;
  }
  return cleanIds.length > 0 ? block : undefined;
}

const MAX_STRUDEL_FX_REVERB_STAGES = 2;

const _SymbolToPrimitive = Symbol.toPrimitive;
const knownFractionProtos = new _WeakSet<object>();
const INVALID_NOTE_OBJECT_SENTINEL: object = _ObjectFreeze(_ObjectCreate(null));
const MAX_STRUDEL_HAP_STRING_LENGTH = 4096;
const FX_STRUCTURED_KEYS = new _Set<string>(["lfo", "env", "bmod"]);
const HAP_STRUCTURED_KEYS = new _Set<string>([
  "FX",
  "lfo",
  "env",
  "bmod",
  "duckorbit",
  "duckonset",
  "duckattack",
  "duckdepth",
  "channels",
  "partials",
  "phases",
  "zzfx",
]);

function extractSafeFractionNumber(v: object): number | undefined {
  const proto = _ObjectGetPrototypeOf(v);
  if (!proto || !(_ReflectApply(_WeakSetHas, knownFractionProtos, [proto]) as boolean)) return undefined;
  if (_ObjectHasOwn(v, "valueOf") || _ObjectHasOwn(v, "toString") || _ObjectHasOwn(v, _SymbolToPrimitive)) {
    return undefined;
  }
  const sDesc = _ObjectGetOwnPropertyDescriptor(v, "s");
  const nDesc = _ObjectGetOwnPropertyDescriptor(v, "n");
  const dDesc = _ObjectGetOwnPropertyDescriptor(v, "d");
  if (!sDesc || !("value" in sDesc) || !nDesc || !("value" in nDesc) || !dDesc || !("value" in dDesc)) {
    return undefined;
  }
  const s = sDesc.value;
  const n = nDesc.value;
  const d = dDesc.value;
  if (typeof s !== "number" || typeof n !== "number" || typeof d !== "number") return undefined;
  if (!_isFinite(s) || !_isFinite(n) || !_isFinite(d) || d === 0) return undefined;
  const val = s * (n / d);
  return _isFinite(val) ? val : undefined;
}

/**
 * Strip any non-primitive property values (hostile objects/Proxies with `valueOf`/`toString`/
 * `[Symbol.toPrimitive]`/`toJSON`, functions, symbols, bigints) and overlong strings from a
 * sanitized hap/FX/modulator record so untrusted callbacks can never execute later inside
 * `superdough()` or `renderVoices()` after `resetCliEvalIsolation()`.
 */
function scrubNonPrimitiveValues(
  obj: Record<string, unknown>,
  allowedStructuredKeys?: Set<string>,
  preserveInvalidNoteObject = false,
): void {
  const keys = _ObjectKeys(obj);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (allowedStructuredKeys && (_ReflectApply(_SetHas, allowedStructuredKeys, [k]) as boolean)) {
      continue;
    }
    const v = obj[k];
    if (v === undefined || v === null || typeof v === "boolean") continue;
    if (typeof v === "number") {
      if (!_isFinite(v)) deleteAndShadow(obj, k);
      continue;
    }
    if (typeof v === "string") {
      if (v.length > MAX_STRUDEL_HAP_STRING_LENGTH) deleteAndShadow(obj, k);
      continue;
    }
    if (typeof v === "object") {
      const fracNum = extractSafeFractionNumber(v);
      if (fracNum !== undefined) {
        obj[k] = fracNum;
        continue;
      }
      if (preserveInvalidNoteObject && k === "note") {
        // Replace untrusted non-primitive `note` objects (e.g. `note(note("c3"))`) with a frozen
        // callback-free null-prototype sentinel so `check()` still diagnoses `not a note: "object"`
        // without ever executing attacker `valueOf`/`toString`/`[Symbol.toPrimitive]` hooks.
        obj[k] = INVALID_NOTE_OBJECT_SENTINEL;
        continue;
      }
    }
    deleteAndShadow(obj, k);
  }
}
const MAX_STRUDEL_FX_REVERB_SECONDS = 4;
const MAX_STRUDEL_HAP_MODULATORS = 16;
const MAX_STRUDEL_HAP_WORKLETS = 16;

const SUPERDOUGH_FILTER_TYPES = ["12db", "ladder", "24db"] as const;
function normalizeSuperdoughFtypeValue(raw: unknown): number | string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "number") {
    return _isFinite(raw) ? raw : undefined;
  }
  if (typeof raw === "string") {
    return raw.length <= MAX_STRUDEL_HAP_STRING_LENGTH ? raw : undefined;
  }
  if (typeof raw === "object") {
    return extractSafeFractionNumber(raw);
  }
  return undefined;
}
function resolveSuperdoughFilterType(raw: unknown): string {
  const norm = normalizeSuperdoughFtypeValue(raw);
  const v = norm ?? 0;
  if (typeof v === "number") {
    if (!_isFinite(v)) return "12db";
    const idx = _MathFloor(((v % 3) + 3) % 3);
    return SUPERDOUGH_FILTER_TYPES[idx] ?? "12db";
  }
  return typeof v === "string" ? v : "12db";
}

// Single-property AudioWorklet FX triggers: Superdough instantiates these whenever `!== undefined`
// (including `0`, `false`, or `null`).
const SINGLE_WORKLET_FX_KEYS = ["stretch", "transient", "coarse", "crush", "shape", "distort"] as const;
const TREMOLO_WORKLET_KEYS = [
  "tremolo",
  "tremolosync",
  "tremolodepth",
  "tremoloskew",
  "tremolophase",
  "tremoloshape",
] as const;
const PHASER_WORKLET_KEYS = ["phaser", "phaserrate", "phaserdepth", "phasersweep", "phasercenter"] as const;
const WT_POS_LFO_WORKLET_KEYS = ["wtrate", "wtsync", "wtdepth", "wtshape", "wtskew"] as const;
const WT_WARP_LFO_WORKLET_KEYS = ["warprate", "warpsync", "warpdepth", "warpshape", "warpskew"] as const;
// Each active filter band (`cutoff`/`lpf`, `hcutoff`/`hpf`, `bandf`/`bpf`) instantiates an
// `lfo-processor` AudioWorkletNode in `createFilter()` whenever any of its 6 LFO params is defined,
// and a `ladder-processor` AudioWorkletNode when `ftype` resolves to `"ladder"`. Both are doubled
// whenever the top-level `value.ftype` resolves to `"24db"`.
const FILTER_BAND_WORKLET_SPECS: ReadonlyArray<{
  freqKeys: readonly string[];
  syncKey: string;
  lfoKeys: readonly string[];
}> = [
  {
    freqKeys: ["cutoff", "lpf"],
    syncKey: "lpsync",
    lfoKeys: ["lprate", "lpsync", "lpdepth", "lpdepthfrequency", "lpskew", "lpshape"],
  },
  {
    freqKeys: ["hcutoff", "hpf"],
    syncKey: "hpsync",
    lfoKeys: ["hprate", "hpsync", "hpdepth", "hpdepthfrequency", "hpskew", "hpshape"],
  },
  {
    freqKeys: ["bandf", "bpf"],
    syncKey: "bpsync",
    lfoKeys: ["bprate", "bpsync", "bpdepth", "bpdepthfrequency", "bpskew", "bpshape"],
  },
];

function applyHapWorkletBudget(
  target: Record<string, unknown>,
  workletBudget: { remaining: number },
  topIs24db = false,
): void {
  const hasDefinedVal = (k: string): boolean => _ObjectHasOwn(target, k) && target[k] !== undefined;
  const hasNonNullVal = (k: string): boolean => _ObjectHasOwn(target, k) && target[k] !== undefined && target[k] !== null;

  for (let i = 0; i < SINGLE_WORKLET_FX_KEYS.length; i++) {
    const k = SINGLE_WORKLET_FX_KEYS[i];
    if (!hasDefinedVal(k)) continue;
    if (workletBudget.remaining > 0) {
      workletBudget.remaining--;
    } else {
      deleteAndShadow(target, k);
    }
  }

  // Tremolo instantiates an `lfo-processor` whenever `tremolo !== undefined` OR `tremolosync != null`.
  if (hasDefinedVal("tremolo") || hasNonNullVal("tremolosync")) {
    if (workletBudget.remaining > 0) {
      workletBudget.remaining--;
    } else {
      for (let ki = 0; ki < TREMOLO_WORKLET_KEYS.length; ki++) {
        if (_ObjectHasOwn(target, TREMOLO_WORKLET_KEYS[ki])) deleteAndShadow(target, TREMOLO_WORKLET_KEYS[ki]);
      }
    }
  }

  // Phaser instantiates an `lfo-processor` whenever `phaserrate !== undefined` and `phaserdepth > 0`
  // (default `phaserdepth` is `0.75`). Coerce `phaserdepth` once and write back the primitive so
  // a stateful `valueOf()` object cannot return 0 during sanitization and > 0 inside Superdough.
  if (hasDefinedVal("phaserrate")) {
    const rawDepth = _ObjectHasOwn(target, "phaserdepth") ? target.phaserdepth : undefined;
    const depthNum = rawDepth === undefined ? 0.75 : _Number(rawDepth);
    if (rawDepth !== undefined) {
      target.phaserdepth = _isFinite(depthNum) ? depthNum : 0.75;
    }
    if (!_isFinite(depthNum) || depthNum > 0) {
      if (workletBudget.remaining > 0) {
        workletBudget.remaining--;
      } else {
        for (let ki = 0; ki < PHASER_WORKLET_KEYS.length; ki++) {
          if (_ObjectHasOwn(target, PHASER_WORKLET_KEYS[ki])) deleteAndShadow(target, PHASER_WORKLET_KEYS[ki]);
        }
      }
    } else {
      for (let ki = 0; ki < PHASER_WORKLET_KEYS.length; ki++) {
        if (_ObjectHasOwn(target, PHASER_WORKLET_KEYS[ki])) deleteAndShadow(target, PHASER_WORKLET_KEYS[ki]);
      }
    }
  }

  const filterMultiplier = topIs24db ? 2 : 1;
  const rawFtype = _ObjectHasOwn(target, "ftype") ? target.ftype : undefined;
  const stageIsLadder = resolveSuperdoughFilterType(rawFtype) === "ladder";

  // Account for filter-LFO worklets per active filter band (all 6 `createFilter` LFO trigger keys).
  for (let bi = 0; bi < FILTER_BAND_WORKLET_SPECS.length; bi++) {
    const band = FILTER_BAND_WORKLET_SPECS[bi];
    let bandActive = false;
    for (let fi = 0; fi < band.freqKeys.length; fi++) {
      if (hasDefinedVal(band.freqKeys[fi])) {
        bandActive = true;
        break;
      }
    }
    if (!bandActive) continue;
    let hasBandLfo = false;
    for (let li = 0; li < band.lfoKeys.length; li++) {
      const lk = band.lfoKeys[li];
      if (lk === band.syncKey ? hasNonNullVal(lk) : hasDefinedVal(lk)) {
        hasBandLfo = true;
        break;
      }
    }
    if (!hasBandLfo) continue;
    if (workletBudget.remaining >= filterMultiplier) {
      workletBudget.remaining -= filterMultiplier;
    } else {
      for (let li = 0; li < band.lfoKeys.length; li++) {
        if (_ObjectHasOwn(target, band.lfoKeys[li])) deleteAndShadow(target, band.lfoKeys[li]);
      }
    }
  }

  // Ladder filter instantiates `filterMultiplier` `ladder-processor` worklets per active filter band.
  if (stageIsLadder) {
    let needed = 0;
    for (let bi = 0; bi < FILTER_BAND_WORKLET_SPECS.length; bi++) {
      const band = FILTER_BAND_WORKLET_SPECS[bi];
      for (let fi = 0; fi < band.freqKeys.length; fi++) {
        if (hasDefinedVal(band.freqKeys[fi])) {
          needed += filterMultiplier;
          break;
        }
      }
    }
    if (needed > 0) {
      if (workletBudget.remaining >= needed) {
        workletBudget.remaining -= needed;
      } else {
        target.ftype = "12db";
      }
    }
  }
}

function sanitizeFxEntry(
  raw: unknown,
  fxCount: number,
  opts?: SanitizeStrudelHapOptions,
  reverbBudget?: { remaining: number },
  modBudget?: { remaining: number },
  workletBudget?: { remaining: number },
  topIs24db = false,
  delayBudget?: { remaining: number },
  bmodBudget?: { remaining: number },
): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || _ArrayIsArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const entry: Record<string, unknown> = {};
  const keys = _ObjectKeys(rec);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (_ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [k]) || _ReflectApply(_SetHas, BLOCKED_HAP_KEY_SET, [k]) || k === "FX") {
      continue;
    }
    entry[k] = rec[k];
  }
  for (let i = 0; i < BLOCKED_STRUDEL_HAP_KEYS.length; i++) {
    shadowUndefined(entry, BLOCKED_STRUDEL_HAP_KEYS[i]);
  }
  for (const modKey of ["lfo", "env", "bmod"] as const) {
    if (_ObjectHasOwn(entry, modKey)) {
      const cleanMod = sanitizeModulatorBlock(entry[modKey], modKey, fxCount, modBudget, workletBudget, bmodBudget);
      if (cleanMod) entry[modKey] = cleanMod;
      else deleteAndShadow(entry, modKey);
    } else {
      shadowUndefined(entry, modKey);
    }
  }
  if (_ObjectHasOwn(entry, "ftype")) {
    const normFtype = normalizeSuperdoughFtypeValue(entry.ftype);
    if (normFtype !== undefined) entry.ftype = normFtype;
    else deleteAndShadow(entry, "ftype");
  } else {
    shadowUndefined(entry, "ftype");
  }
  if (workletBudget) {
    applyHapWorkletBudget(entry, workletBudget, topIs24db);
  }
  if (_ObjectHasOwn(entry, "room") && entry.room !== undefined) {
    const rawRoom = _Number(entry.room);
    if (_isFinite(rawRoom) && rawRoom > 0) {
      if (reverbBudget && reverbBudget.remaining <= 0) {
        for (const rk of ["room", "roomsize", "roomfade", "roomlp", "roomdim", "ir", "irspeed", "irbegin"] as const) {
          deleteAndShadow(entry, rk);
        }
      } else {
        if (reverbBudget) reverbBudget.remaining--;
        entry.room = clampFinite(rawRoom, 0, 10, 0);
      }
    } else {
      deleteAndShadow(entry, "room");
    }
  } else {
    shadowUndefined(entry, "room");
  }
  if (_ObjectHasOwn(entry, "roomsize") && entry.roomsize !== undefined) {
    entry.roomsize = clampFinite(entry.roomsize, 0.01, MAX_STRUDEL_FX_REVERB_SECONDS, 2);
  } else {
    shadowUndefined(entry, "roomsize");
  }
  if (_ObjectHasOwn(entry, "roomfade") && entry.roomfade !== undefined) {
    entry.roomfade = clampFinite(entry.roomfade, 0, 10, 0.1);
  } else {
    shadowUndefined(entry, "roomfade");
  }
  if (_ObjectHasOwn(entry, "roomlp") && entry.roomlp !== undefined) {
    entry.roomlp = clampFinite(entry.roomlp, 20, 24000, 10000);
  }
  if (_ObjectHasOwn(entry, "roomdim") && entry.roomdim !== undefined) {
    entry.roomdim = clampFinite(entry.roomdim, 20, 24000, 5000);
  }
  if (_ObjectHasOwn(entry, "irspeed") && entry.irspeed !== undefined) {
    entry.irspeed = clampFinite(entry.irspeed, 0.05, 16, 1);
  }
  if (_ObjectHasOwn(entry, "irbegin") && entry.irbegin !== undefined) {
    entry.irbegin = clampFinite(entry.irbegin, 0, 1, 0);
  }
  if (_ObjectHasOwn(entry, "delay") && entry.delay !== undefined) {
    const rawDelay = _Number(entry.delay);
    if (_isFinite(rawDelay) && rawDelay > 0) {
      if (delayBudget && delayBudget.remaining <= 0) {
        for (const dk of ["delay", "delaytime", "delayfeedback"] as const) {
          deleteAndShadow(entry, dk);
        }
      } else {
        if (delayBudget) delayBudget.remaining--;
        entry.delay = clampFinite(rawDelay, 0, 10, 0);
      }
    } else {
      deleteAndShadow(entry, "delay");
    }
  } else {
    shadowUndefined(entry, "delay");
  }
  if (_ObjectHasOwn(entry, "delaytime") && entry.delaytime !== undefined) {
    entry.delaytime = clampFinite(entry.delaytime, 0, 4, 0.25);
  }
  if (_ObjectHasOwn(entry, "delayfeedback") && entry.delayfeedback !== undefined) {
    entry.delayfeedback = clampFinite(entry.delayfeedback, 0, 0.99, 0.5);
  }
  if (_ObjectHasOwn(entry, "dry") && entry.dry !== undefined) {
    entry.dry = clampFinite(entry.dry, 0, 10, 1);
  }
  if (_ObjectHasOwn(entry, "release") && entry.release !== undefined) {
    entry.release = clampFinite(entry.release, 0, MAX_STRUDEL_RELEASE_SECONDS, 0.1);
  } else {
    shadowUndefined(entry, "release");
  }
  if (_ObjectHasOwn(entry, "FXrelease") && entry.FXrelease !== undefined) {
    entry.FXrelease = clampFinite(entry.FXrelease, 0, MAX_STRUDEL_RELEASE_SECONDS, 0);
  } else {
    shadowUndefined(entry, "FXrelease");
  }
  if (_ObjectHasOwn(entry, "ir") && entry.ir !== undefined) {
    const sm = opts?.getSoundMap?.();
    if (
      typeof entry.ir !== "string" ||
      entry.ir.length > MAX_SOUNDMAP_KEY_LENGTH ||
      isSoundInheritedFromPrototype(entry.ir, sm)
    ) {
      deleteAndShadow(entry, "ir");
    }
  } else {
    shadowUndefined(entry, "ir");
  }
  scrubNonPrimitiveValues(entry, FX_STRUCTURED_KEYS);
  return entry;
}

function sanitizeDuckOrbit(raw: unknown): number | number[] | undefined {
  if (_ArrayIsArray(raw)) {
    const out: number[] = [];
    for (let i = 0; i < raw.length && out.length < MAX_STRUDEL_DUCK_TARGETS; i++) {
      const item = raw[i];
      if (_ArrayIsArray(item)) {
        for (let j = 0; j < item.length && out.length < MAX_STRUDEL_DUCK_TARGETS; j++) {
          const n = _Number(item[j]);
          if (_isInteger(n) && n >= 0 && n <= MAX_STRUDEL_ORBIT) out[out.length] = n;
        }
      } else {
        const n = _Number(item);
        if (_isInteger(n) && n >= 0 && n <= MAX_STRUDEL_ORBIT) out[out.length] = n;
      }
    }
    return out.length > 0 ? out : undefined;
  }
  if (typeof raw === "string") {
    const parts = _ReflectApply(_StringSplit, raw, [":"]) as string[];
    if (parts.length > 1) {
      const out: number[] = [];
      for (let i = 0; i < parts.length && out.length < MAX_STRUDEL_DUCK_TARGETS; i++) {
        const n = _Number(parts[i]);
        if (_isInteger(n) && n >= 0 && n <= MAX_STRUDEL_ORBIT) out[out.length] = n;
      }
      return out.length > 0 ? out : undefined;
    }
    const n = _Number(raw);
    return _isInteger(n) && n >= 0 && n <= MAX_STRUDEL_ORBIT ? n : undefined;
  }
  if (typeof raw === "number") {
    return _isInteger(raw) && raw >= 0 && raw <= MAX_STRUDEL_ORBIT ? raw : undefined;
  }
  return undefined;
}

function sanitizeDuckNumericParam(raw: unknown, min: number, max: number): number | number[] | undefined {
  if (_ArrayIsArray(raw)) {
    const out: number[] = [];
    for (let i = 0; i < raw.length && out.length < MAX_STRUDEL_DUCK_TARGETS; i++) {
      const item = raw[i];
      if (_ArrayIsArray(item)) {
        for (let j = 0; j < item.length && out.length < MAX_STRUDEL_DUCK_TARGETS; j++) {
          const n = _Number(item[j]);
          if (_isFinite(n)) out[out.length] = _MathMax(min, _MathMin(max, n));
        }
      } else {
        const n = _Number(item);
        if (_isFinite(n)) out[out.length] = _MathMax(min, _MathMin(max, n));
      }
    }
    return out.length > 0 ? out : undefined;
  }
  if (typeof raw === "number" || typeof raw === "string") {
    const n = _Number(raw);
    return _isFinite(n) ? _MathMax(min, _MathMin(max, n)) : undefined;
  }
  return undefined;
}

function sanitizeChannels(raw: unknown): number | number[] | undefined {
  if (_ArrayIsArray(raw)) {
    const out: number[] = [];
    for (let i = 0; i < raw.length && out.length < MAX_STRUDEL_CHANNELS; i++) {
      const n = _Number(raw[i]);
      if (_isInteger(n) && n >= 1 && n <= 32) out[out.length] = n;
    }
    return out.length > 0 ? out : undefined;
  }
  if (typeof raw === "number" || typeof raw === "string") {
    const n = _Number(raw);
    return _isInteger(n) && n >= 1 && n <= 32 ? n : undefined;
  }
  return undefined;
}

/** Maximum active FM modulation edges (`fmi*`) permitted per hap in Superdough's 8x8 FM matrix. */
export const MAX_STRUDEL_FM_MATRIX_EDGES = 8;

const ALLOWED_STRUDEL_FM_WAVES = new _Set<string>([
  "sine",
  "triangle",
  "sawtooth",
  "square",
  "white",
  "pink",
  "brown",
]);

const STRUDEL_FM_SUFFIXES: readonly string[] = ["", "2", "3", "4", "5", "6", "7", "8"];

const STRUDEL_FM_EDGE_KEYS: readonly string[] = (() => {
  const keys: string[] = [];
  // Prioritize standard serial FM chain (fmi, fmi2..fmi8) before cross-matrix edges (fmi10..fmi88).
  for (let i = 1; i <= 8; i++) {
    keys[keys.length] = i === 1 ? "fmi" : `fmi${i}`;
  }
  for (let i = 1; i <= 8; i++) {
    for (let j = 0; j <= 8; j++) {
      if (i === j + 1) continue;
      keys[keys.length] = `fmi${i}${j}`;
    }
  }
  return keys;
})();

export interface StrudelVoiceAdmissionHooks {
  onHandle?: (handle: unknown) => boolean | void;
  onDone?: () => void;
}

export interface StrudelVoiceTriggerMeta {
  /** True when the soundMap entry is a sample bank entry (can invoke `reverseBuffer()` when `speed < 0`). */
  readonly isSample: boolean;
}

export interface SanitizeStrudelHapOptions {
  /** Allow `analyze: 1` for the desktop Strudel frame's built-in level meter; all other analyser IDs are stripped. */
  allowMeterAnalyze?: boolean;
  /** Optional `soundMap` accessor used to reject prototype-inherited `s`/`ir` lookups as defense-in-depth. */
  getSoundMap?: () => SuperdoughSoundMapLike | null | undefined;
  /**
   * Optional trusted callback invoked synchronously before Superdough `onTrigger`.
   * Returning `false` skips the voice; returning lifecycle hooks binds handle/completion callbacks to that exact trigger.
   */
  beforeVoiceTrigger?: (
    t: unknown,
    val: unknown,
    soundName: string,
    meta?: StrudelVoiceTriggerMeta,
  ) => boolean | StrudelVoiceAdmissionHooks | void;
  /** Optional trusted callback invoked before Superdough ZZFX `buildSamples()` to enforce a cumulative synthesis budget. */
  consumeZzfxSeconds?: (seconds: number) => boolean;
  /** Optional trusted callback notified with genuine voice handles returned by Superdough `onTrigger` calls. */
  onVoiceHandle?: (handle: unknown) => void;
}

/**
 * Return a sanitized copy of a Strudel hap value before handing it to Superdough:
 * - Strips host-context-leaking (`source`) and dynamic AudioWorklet evaluation keys
 *   (`workletSrc`, `workletInputs`, `byteBeatExpression`, `bbexpr`, `byteBeatStartTime`,
 *   `bbst`) and shadows any inherited values on `Object.prototype`
 * - Recursively sanitizes and bounds `FX` chains and `lfo`/`env`/`bmod` modulator IDs/buses
 * - Bounds `duckorbit`, `channels`, `orbit`, `bus`, `s("bus").n()`, `cut`, `release`,
 *   `FXrelease`, `unison`, `analyze`/`fft`, and reverb params
 * - Clamps `partials` (and `n` on additive synth waveforms) to `MAX_STRUDEL_SYNTH_PARTIALS`
 *   before `waveformN` allocates `Float32Array`s
 * - Bounds ZZFX `zzfx` parameter arrays and `attack`/`decay`/`release`/`zdelay`/`duration`
 *   so `buildSamples` cannot allocate unbounded JS arrays before `createBuffer`
 */
export function sanitizeStrudelHapValue(
  value: Record<string, unknown>,
  explicitSoundName?: string,
  opts?: SanitizeStrudelHapOptions,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const keys = _ObjectKeys(value);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (_ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [k]) || _ReflectApply(_SetHas, BLOCKED_HAP_KEY_SET, [k])) continue;
    out[k] = value[k];
  }
  // Shadow any blocked control key inherited from a poisoned prototype (e.g. Object.prototype.source / workletSrc).
  for (let i = 0; i < BLOCKED_STRUDEL_HAP_KEYS.length; i++) {
    shadowUndefined(out, BLOCKED_STRUDEL_HAP_KEYS[i]);
  }

  // Validate and strip invalid/overlong/prototype-inherited `ir`, `bank`, `s`, and `sound`
  // BEFORE computing `hapWorkletBudget` so an invalid `s` (e.g. >128 chars or prototype-inherited)
  // cannot mask a valid `sound` (e.g. `wt_*` or `pulse`) during worklet budget accounting.
  const sm = opts?.getSoundMap?.();
  if (_ObjectHasOwn(out, "ir") && out.ir !== undefined) {
    if (
      typeof out.ir !== "string" ||
      out.ir.length > MAX_SOUNDMAP_KEY_LENGTH ||
      isSoundInheritedFromPrototype(out.ir, sm)
    ) {
      deleteAndShadow(out, "ir");
    }
  }
  if (_ObjectHasOwn(out, "bank") && out.bank !== undefined) {
    if (typeof out.bank !== "string" || out.bank.length > MAX_SOUNDMAP_KEY_LENGTH) {
      deleteAndShadow(out, "bank");
    }
  }
  const bankPrefix = _ObjectHasOwn(out, "bank") && typeof out.bank === "string" && out.bank ? `${out.bank}_` : "";
  for (const sKey of ["s", "sound"] as const) {
    if (_ObjectHasOwn(out, sKey) && out[sKey] !== undefined) {
      if (typeof out[sKey] !== "string" || (out[sKey] as string).length > MAX_SOUNDMAP_KEY_LENGTH) {
        deleteAndShadow(out, sKey);
      } else if (sm) {
        const rawSound = out[sKey] as string;
        if (
          isSoundInheritedFromPrototype(rawSound, sm) ||
          (bankPrefix && isSoundInheritedFromPrototype(`${bankPrefix}${rawSound}`, sm))
        ) {
          deleteAndShadow(out, sKey);
        }
      }
    }
  }

  let fxCount = 0;
  const hapModBudget = { remaining: MAX_STRUDEL_HAP_MODULATORS };
  const hapWorkletBudget = { remaining: MAX_STRUDEL_HAP_WORKLETS };
  const stripVariant = (raw: string): string => {
    const parts = _ReflectApply(_StringSplit, raw, [":"]) as string[];
    return parts[0] ?? "";
  };
  const smMapRaw = sm?.get?.();
  const smMap = smMapRaw && typeof smMapRaw === "object" ? (smMapRaw as Record<string, unknown>) : undefined;
  const isWavetableMapEntry = (key: string): boolean => {
    if (!smMap || !key) return false;
    const lower = _ReflectApply(_StringToLowerCase, key, []) as string;
    const entry =
      (_ObjectHasOwn(smMap, key) ? smMap[key] : undefined) ??
      (_ObjectHasOwn(smMap, lower) ? smMap[lower] : undefined);
    return Boolean(
      entry &&
        typeof entry === "object" &&
        _ObjectHasOwn(entry, "data") &&
        (entry as { data?: unknown }).data &&
        typeof (entry as { data?: unknown }).data === "object" &&
        _ObjectHasOwn((entry as { data: Record<string, unknown> }).data, "type") &&
        (entry as { data: Record<string, unknown> }).data.type === "wavetable",
    );
  };
  let effectiveSoundKey = "";
  let fallbackSoundKey = "";
  if (typeof explicitSoundName === "string" && explicitSoundName) {
    // `explicitSoundName` is already the resolved soundMap trigger key; never prepend `out.bank`.
    effectiveSoundKey = stripVariant(explicitSoundName);
  } else {
    const sCand = _ObjectHasOwn(out, "s") && typeof out.s === "string" ? stripVariant(out.s) : "";
    const soundCand = _ObjectHasOwn(out, "sound") && typeof out.sound === "string" ? stripVariant(out.sound) : "";
    const rawSoundName = sCand || soundCand;
    const rawBank = bankPrefix;
    if (rawSoundName) {
      if (rawBank) {
        const banked = `${rawBank}${rawSoundName}`;
        const bankedLower = _ReflectApply(_StringToLowerCase, banked, []) as string;
        const hasBanked = Boolean(smMap && (_ObjectHasOwn(smMap, banked) || _ObjectHasOwn(smMap, bankedLower)));
        if (hasBanked) {
          effectiveSoundKey = banked;
        } else {
          // When the banked sound is absent (or soundMap is unavailable), Superdough falls back
          // to the unbanked sound name; check both banked and unbanked names conservatively.
          effectiveSoundKey = rawSoundName;
          fallbackSoundKey = banked;
        }
      } else {
        effectiveSoundKey = rawSoundName;
      }
    }
  }
  const effectiveSoundLower = effectiveSoundKey
    ? (_ReflectApply(_StringToLowerCase, effectiveSoundKey, []) as string)
    : "";
  const fallbackSoundLower = fallbackSoundKey
    ? (_ReflectApply(_StringToLowerCase, fallbackSoundKey, []) as string)
    : "";
  const isWavetableSound =
    (_ReflectApply(_StringStartsWith, effectiveSoundLower, ["wt_"]) as boolean) ||
    (_ReflectApply(_StringStartsWith, fallbackSoundLower, ["wt_"]) as boolean) ||
    isWavetableMapEntry(effectiveSoundKey) ||
    isWavetableMapEntry(fallbackSoundKey);
  const isSupersawSound = effectiveSoundLower === "supersaw" || fallbackSoundLower === "supersaw";
  const isPulseSound = effectiveSoundLower === "pulse" || fallbackSoundLower === "pulse";
  // Charge worklet-backed synth sources (`supersaw`, `pulse`, `wt_*` and aliased wavetable entries)
  // plus wavetable position/warp LFOs and orbit `djf` against the shared hap budget.
  if (isSupersawSound) {
    hapWorkletBudget.remaining = _MathMax(0, hapWorkletBudget.remaining - 1);
  } else if (isWavetableSound) {
    hapWorkletBudget.remaining = _MathMax(0, hapWorkletBudget.remaining - 1);
    for (const wtLfoGroup of [WT_POS_LFO_WORKLET_KEYS, WT_WARP_LFO_WORKLET_KEYS] as const) {
      let groupActive = false;
      for (let ki = 0; ki < wtLfoGroup.length; ki++) {
        const k = wtLfoGroup[ki];
        if (_ObjectHasOwn(out, k) && out[k] !== undefined && out[k] !== null) {
          groupActive = true;
          break;
        }
      }
      if (!groupActive) continue;
      if (hapWorkletBudget.remaining > 0) {
        hapWorkletBudget.remaining--;
      } else {
        for (let ki = 0; ki < wtLfoGroup.length; ki++) {
          if (_ObjectHasOwn(out, wtLfoGroup[ki])) deleteAndShadow(out, wtLfoGroup[ki]);
        }
      }
    }
  } else if (isPulseSound) {
    const pulseCost =
      (_ObjectHasOwn(out, "pwrate") && out.pwrate !== undefined) ||
      (_ObjectHasOwn(out, "pwsweep") && out.pwsweep !== undefined)
        ? 2
        : 1;
    hapWorkletBudget.remaining = _MathMax(0, hapWorkletBudget.remaining - pulseCost);
  }
  if (_ObjectHasOwn(out, "djf") && out.djf !== undefined) {
    if (hapWorkletBudget.remaining > 0) hapWorkletBudget.remaining--;
    else deleteAndShadow(out, "djf");
  }
  if (_ObjectHasOwn(out, "ftype")) {
    const normFtype = normalizeSuperdoughFtypeValue(out.ftype);
    if (normFtype !== undefined) out.ftype = normFtype;
    else deleteAndShadow(out, "ftype");
  }
  const topIs24db = _ObjectHasOwn(out, "ftype") && resolveSuperdoughFilterType(out.ftype) === "24db";
  const hapBmodBudget = { remaining: MAX_STRUDEL_HAP_BMODS };
  if (_ObjectHasOwn(out, "FX")) {
    const rawFx = out.FX;
    if (_ArrayIsArray(rawFx)) {
      const validRawFx: Record<string, unknown>[] = [];
      for (let i = 0; i < rawFx.length && validRawFx.length < MAX_STRUDEL_FX_CHAIN; i++) {
        const candidate = rawFx[i];
        if (candidate && typeof candidate === "object" && !_ArrayIsArray(candidate)) {
          validRawFx[validRawFx.length] = candidate as Record<string, unknown>;
        }
      }
      fxCount = validRawFx.length;
      const cleanFx: Record<string, unknown>[] = [];
      const reverbBudget = { remaining: MAX_STRUDEL_FX_REVERB_STAGES };
      const delayBudget = { remaining: MAX_STRUDEL_FX_DELAY_STAGES };
      for (let i = 0; i < validRawFx.length; i++) {
        const entry = sanitizeFxEntry(
          validRawFx[i],
          fxCount,
          opts,
          reverbBudget,
          hapModBudget,
          hapWorkletBudget,
          topIs24db,
          delayBudget,
          hapBmodBudget,
        );
        if (entry) cleanFx[cleanFx.length] = entry;
      }
      fxCount = cleanFx.length;
      out.FX = cleanFx;
    } else {
      out.FX = [];
    }
  }
  for (const modKey of ["lfo", "env", "bmod"] as const) {
    if (_ObjectHasOwn(out, modKey)) {
      const cleanMod = sanitizeModulatorBlock(out[modKey], modKey, fxCount, hapModBudget, hapWorkletBudget, hapBmodBudget);
      if (cleanMod) out[modKey] = cleanMod;
      else deleteAndShadow(out, modKey);
    }
  }
  applyHapWorkletBudget(out, hapWorkletBudget, topIs24db);

  if (_ObjectHasOwn(out, "duckorbit") && out.duckorbit !== undefined) {
    const cleanDuck = sanitizeDuckOrbit(out.duckorbit);
    if (cleanDuck !== undefined) out.duckorbit = cleanDuck;
    else deleteAndShadow(out, "duckorbit");
  }
  if (_ObjectHasOwn(out, "duckonset") && out.duckonset !== undefined) {
    const v = sanitizeDuckNumericParam(out.duckonset, 0, 10);
    if (v !== undefined) out.duckonset = v;
    else deleteAndShadow(out, "duckonset");
  }
  if (_ObjectHasOwn(out, "duckattack") && out.duckattack !== undefined) {
    const v = sanitizeDuckNumericParam(out.duckattack, 0.002, 10);
    if (v !== undefined) out.duckattack = v;
    else deleteAndShadow(out, "duckattack");
  }
  if (_ObjectHasOwn(out, "duckdepth") && out.duckdepth !== undefined) {
    const v = sanitizeDuckNumericParam(out.duckdepth, 0, 1);
    if (v !== undefined) out.duckdepth = v;
    else deleteAndShadow(out, "duckdepth");
  }

  if (_ObjectHasOwn(out, "channels") && out.channels !== undefined) {
    const cleanCh = sanitizeChannels(out.channels);
    if (cleanCh !== undefined) out.channels = cleanCh;
    else deleteAndShadow(out, "channels");
  }
  if (_ObjectHasOwn(out, "orbit") && out.orbit !== undefined) {
    const n = _Number(out.orbit);
    out.orbit = _isInteger(n) && n >= 0 && n <= MAX_STRUDEL_ORBIT ? n : 1;
  }
  if (_ObjectHasOwn(out, "bus") && out.bus !== undefined) {
    const n = _Number(out.bus);
    if (_isInteger(n) && n >= 0 && n <= MAX_STRUDEL_BUS) out.bus = n;
    else deleteAndShadow(out, "bus");
  }
  if (_ObjectHasOwn(out, "cut") && out.cut !== undefined) {
    const n = _Number(out.cut);
    if (_isInteger(n) && n >= 0 && n <= MAX_STRUDEL_CUT) out.cut = n;
    else deleteAndShadow(out, "cut");
  }
  if (_ObjectHasOwn(out, "attack") && out.attack !== undefined) {
    out.attack = clampFinite(out.attack, 0, MAX_STRUDEL_RELEASE_SECONDS, 0.001);
  }
  if (_ObjectHasOwn(out, "hold") && out.hold !== undefined) {
    out.hold = clampFinite(out.hold, 0, MAX_STRUDEL_RELEASE_SECONDS, 0);
  }
  if (_ObjectHasOwn(out, "decay") && out.decay !== undefined) {
    out.decay = clampFinite(out.decay, 0, MAX_STRUDEL_RELEASE_SECONDS, 0.1);
  }
  if (_ObjectHasOwn(out, "release") && out.release !== undefined) {
    out.release = clampFinite(out.release, 0, MAX_STRUDEL_RELEASE_SECONDS, 0.1);
  }
  if (_ObjectHasOwn(out, "FXrelease") && out.FXrelease !== undefined) {
    out.FXrelease = clampFinite(out.FXrelease, 0, MAX_STRUDEL_RELEASE_SECONDS, 0);
  }
  if (_ObjectHasOwn(out, "duration") && out.duration !== undefined) {
    out.duration = clampFinite(out.duration, 0, MAX_STRUDEL_VOICE_DURATION_SECONDS, 0.2);
  }
  if (_ObjectHasOwn(out, "speed") && out.speed !== undefined) {
    const rawSpeed = _Number(out.speed);
    if (!_isFinite(rawSpeed)) {
      out.speed = 1;
    } else {
      const sign = rawSpeed < 0 ? -1 : 1;
      const mag = _MathMax(MIN_STRUDEL_SAMPLE_SPEED, _MathMin(MAX_STRUDEL_SAMPLE_SPEED, _MathAbs(rawSpeed)));
      out.speed = sign * mag;
    }
  }
  if (_ObjectHasOwn(out, "begin") && out.begin !== undefined) {
    out.begin = clampFinite(out.begin, 0, 1, 0);
  }
  if (_ObjectHasOwn(out, "end") && out.end !== undefined) {
    out.end = clampFinite(out.end, 0, 1, 1);
  }
  if (_ObjectHasOwn(out, "loopBegin") && out.loopBegin !== undefined) {
    out.loopBegin = clampFinite(out.loopBegin, 0, 1, 0);
  }
  if (_ObjectHasOwn(out, "loopEnd") && out.loopEnd !== undefined) {
    out.loopEnd = clampFinite(out.loopEnd, 0, 1, 1);
  }
  if (_ObjectHasOwn(out, "nudge") && out.nudge !== undefined) {
    out.nudge = clampFinite(out.nudge, -MAX_STRUDEL_NUDGE_SECONDS, MAX_STRUDEL_NUDGE_SECONDS, 0);
  }
  if (_ObjectHasOwn(out, "unison") && out.unison !== undefined) {
    const n = _Number(out.unison);
    out.unison = _isFinite(n) ? _MathMax(1, _MathMin(MAX_STRUDEL_UNISON, _MathTrunc(n))) : 1;
  }
  if (_ObjectHasOwn(out, "analyze")) {
    if (opts?.allowMeterAnalyze && out.analyze === 1) {
      out.analyze = 1;
    } else {
      deleteAndShadow(out, "analyze");
    }
  }
  if (_ObjectHasOwn(out, "fft") && out.fft !== undefined) {
    const n = _Number(out.fft);
    out.fft = _isFinite(n) ? _MathMax(0, _MathMin(MAX_STRUDEL_FFT, _MathTrunc(n))) : 5;
  }
  if (_ObjectHasOwn(out, "roomsize") && out.roomsize !== undefined) {
    out.roomsize = clampFinite(out.roomsize, 0.01, 10, 2);
  }
  if (_ObjectHasOwn(out, "roomfade") && out.roomfade !== undefined) {
    out.roomfade = clampFinite(out.roomfade, 0, 10, 0.1);
  }
  if (_ObjectHasOwn(out, "roomlp") && out.roomlp !== undefined) {
    out.roomlp = clampFinite(out.roomlp, 20, 24000, 10000);
  }
  if (_ObjectHasOwn(out, "roomdim") && out.roomdim !== undefined) {
    out.roomdim = clampFinite(out.roomdim, 20, 24000, 5000);
  }
  if (_ObjectHasOwn(out, "irspeed") && out.irspeed !== undefined) {
    out.irspeed = clampFinite(out.irspeed, 0.05, 16, 1);
  }
  if (_ObjectHasOwn(out, "irbegin") && out.irbegin !== undefined) {
    out.irbegin = clampFinite(out.irbegin, 0, 1, 0);
  }

  const effectiveSound = resolveEffectiveSoundName(out, explicitSoundName);
  if (_ObjectHasOwn(out, "partials") && out.partials !== undefined) {
    out.partials = clampPartialsValue(out.partials);
  }
  if (_ObjectHasOwn(out, "phases") && out.phases !== undefined) {
    const cleanPhases = sanitizePhasesValue(out.phases);
    if (cleanPhases === undefined) {
      deleteAndShadow(out, "phases");
    } else {
      out.phases = cleanPhases;
    }
  }
  if (_ObjectHasOwn(out, "density") && out.density !== undefined) {
    out.density = clampFinite(out.density, 0, 100, 0.02);
  }
  if (effectiveSound === "bus") {
    const bn = _ObjectHasOwn(out, "n") && out.n !== undefined ? _Number(out.n) : 0;
    out.n = _isInteger(bn) && bn >= 0 && bn <= MAX_STRUDEL_BUS ? bn : 0;
  } else if (
    effectiveSound &&
    _ReflectApply(_SetHas, SYNTH_PARTIAL_SOUNDS, [effectiveSound]) &&
    _ObjectHasOwn(out, "n") &&
    out.n !== undefined
  ) {
    out.n = clampPartialsValue(out.n);
  }
  if (_ObjectHasOwn(out, "zzfx") && out.zzfx !== undefined) {
    const clampedZzfx = clampZzfxParamsArray(out.zzfx);
    if (clampedZzfx === undefined) {
      deleteAndShadow(out, "zzfx");
    } else {
      out.zzfx = clampedZzfx;
    }
  }
  if (effectiveSound && _ReflectApply(_SetHas, ZZFX_SOUNDS, [effectiveSound])) {
    clampZzfxControlTimings(out);
  }
  // Bound Superdough's 8x8 FM matrix (`applyFM`) so a single hap cannot instantiate up to 304
  // Oscillator/Gain nodes + 144 `ended` listeners or spawn `crackle` worklets via `fmwave*`.
  let activeFmEdges = 0;
  for (let i = 0; i < STRUDEL_FM_EDGE_KEYS.length; i++) {
    const fmKey = STRUDEL_FM_EDGE_KEYS[i];
    if (!_ObjectHasOwn(out, fmKey)) continue;
    const rawAmt = out[fmKey];
    if (rawAmt === undefined || rawAmt === null) {
      deleteAndShadow(out, fmKey);
      continue;
    }
    const amt = _Number(rawAmt);
    if (!_isFinite(amt) || amt === 0 || activeFmEdges >= MAX_STRUDEL_FM_MATRIX_EDGES) {
      deleteAndShadow(out, fmKey);
      continue;
    }
    out[fmKey] = _MathMax(-1000, _MathMin(1000, amt));
    activeFmEdges++;
  }
  for (let i = 0; i < STRUDEL_FM_SUFFIXES.length; i++) {
    const sfx = STRUDEL_FM_SUFFIXES[i];
    const hKey = `fmh${sfx}`;
    if (_ObjectHasOwn(out, hKey) && out[hKey] !== undefined) {
      out[hKey] = clampFinite(out[hKey], 0, 1000, 1);
    }
    const waveKey = `fmwave${sfx}`;
    if (_ObjectHasOwn(out, waveKey) && out[waveKey] !== undefined) {
      const w = out[waveKey];
      if (typeof w !== "string" || !(_ReflectApply(_SetHas, ALLOWED_STRUDEL_FM_WAVES, [w]) as boolean)) {
        deleteAndShadow(out, waveKey);
      }
    }
    for (const envPart of ["attack", "decay", "release"] as const) {
      const eKey = `fm${envPart}${sfx}`;
      if (_ObjectHasOwn(out, eKey) && out[eKey] !== undefined) {
        out[eKey] = clampFinite(out[eKey], 0, MAX_STRUDEL_VOICE_DURATION_SECONDS, 0);
      }
    }
    const susKey = `fmsustain${sfx}`;
    if (_ObjectHasOwn(out, susKey) && out[susKey] !== undefined) {
      out[susKey] = clampFinite(out[susKey], 0, 1, 1);
    }
  }
  // Normalize `loop` and `clip` so falsy/non-positive values (`loop: false`, `loop: 0`,
  // `clip: false`, `clip: ""`) cannot skip `capSampleHandleStop()` or offline polyphony
  // tracking while Superdough still plays the full scaled sample buffer.
  if (_ObjectHasOwn(out, "loop")) {
    const rawLoop = out.loop;
    const loopNum =
      typeof rawLoop === "number"
        ? rawLoop
        : typeof rawLoop === "object" && rawLoop !== null
          ? extractSafeFractionNumber(rawLoop)
          : undefined;
    if (loopNum !== undefined) {
      if (_isFinite(loopNum) && loopNum > 0) out.loop = _MathMin(MAX_STRUDEL_HAP_DURATION_CYCLES, loopNum);
      else deleteAndShadow(out, "loop");
    } else if (typeof rawLoop === "boolean") {
      if (rawLoop) out.loop = true;
      else deleteAndShadow(out, "loop");
    } else if (typeof rawLoop === "string") {
      const trimmedLoop = _ReflectApply(_StringTrim, rawLoop, []) as string;
      const parsedLoop = trimmedLoop ? _Number(trimmedLoop) : NaN;
      if (_isFinite(parsedLoop) && parsedLoop > 0) out.loop = _MathMin(MAX_STRUDEL_HAP_DURATION_CYCLES, parsedLoop);
      else if (trimmedLoop && _isNaN(parsedLoop) && trimmedLoop !== "0" && trimmedLoop !== "false") out.loop = true;
      else deleteAndShadow(out, "loop");
    } else {
      deleteAndShadow(out, "loop");
    }
  }
  if (_ObjectHasOwn(out, "clip")) {
    const rawClip = out.clip;
    const clipNum =
      typeof rawClip === "number"
        ? rawClip
        : typeof rawClip === "string"
          ? (_ReflectApply(_StringTrim, rawClip, []) ? _Number(rawClip) : NaN)
          : typeof rawClip === "object" && rawClip !== null
            ? extractSafeFractionNumber(rawClip)
            : NaN;
    if (typeof clipNum === "number" && _isFinite(clipNum) && clipNum > 0) {
      out.clip = _MathMin(MAX_STRUDEL_HAP_DURATION_CYCLES, clipNum);
    } else {
      deleteAndShadow(out, "clip");
    }
  }
  // Strip any remaining non-primitive objects/Proxies/functions (which could fire untrusted
  // `valueOf`/`toString`/`[Symbol.toPrimitive]`/`toJSON` inside `superdough()` or `renderVoices()`
  // after `resetCliEvalIsolation()`) before shadowing absent sensitive control keys.
  scrubNonPrimitiveValues(out, HAP_STRUCTURED_KEYS, true);
  // Shadow sensitive control keys that are absent from `out` if inherited from a poisoned prototype.
  for (let i = 0; i < SHADOWED_STRUDEL_CONTROL_KEYS.length; i++) {
    const k = SHADOWED_STRUDEL_CONTROL_KEYS[i];
    if (!_ObjectHasOwn(out, k)) shadowUndefined(out, k);
  }
  return out;
}

/** Maximum duration (in cycles) permitted on a materialized Strudel hap. */
export const MAX_STRUDEL_HAP_DURATION_CYCLES = 1024;

export interface GuardedStrudelTimeSpan {
  readonly begin: number;
  readonly end: number;
}

export interface GuardedStrudelHap {
  readonly whole: GuardedStrudelTimeSpan | undefined;
  readonly part: GuardedStrudelTimeSpan;
  readonly duration: number;
  readonly value: unknown;
  readonly context: Record<string, unknown>;
  hasOnset(): boolean;
  ensureObjectValue(): void;
}

export interface MaterializeStrudelHapsOptions {
  /** Maximum materialized haps returned in this pass. */
  maxHaps: number;
  /** Optional upper bound on raw array length when `onlyOnsets` is true. */
  maxRawHaps?: number;
  /** Optional maximum finite per-hap `cps` value (rejects non-finite, <=0, or >maxCps). */
  maxCps?: number;
  /** Optional upper bound on materialized hap duration in seconds (scaled by active/hap `cps`). */
  maxDurationSeconds?: number;
  overrideCps?: number;
  /** Current scheduler tempo in cycles per second used with `maxDurationSeconds`. */
  cps?: number;
  /** When true, only haps with `hasOnset() === true` (and a valid finite `whole`) are included. */
  onlyOnsets?: boolean;
  /** Options forwarded to `sanitizeStrudelHapValue`. */
  hapOptions?: SanitizeStrudelHapOptions;
}

export type MaterializeStrudelHapsResult =
  | { ok: true; haps: GuardedStrudelHap[] }
  | { ok: false; reason: "limit" | "cps" | "value"; message: string };

const EMPTY_FROZEN_HAP_CONTEXT: Record<string, unknown> = _ObjectFreeze(_ObjectCreate(null) as Record<string, unknown>);

function readFiniteTimeValue(raw: unknown): number {
  if (typeof raw === "number") return _isFinite(raw) ? raw : NaN;
  if (raw && typeof raw === "object") {
    const vo = (raw as { valueOf?: unknown }).valueOf;
    if (typeof vo === "function") {
      const n = _Number(_ReflectApply(vo as () => unknown, raw, []));
      return _isFinite(n) ? n : NaN;
    }
  }
  const n = _Number(raw);
  return _isFinite(n) ? n : NaN;
}

function readTimeSpanSnapshot(raw: unknown): GuardedStrudelTimeSpan | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const rec = raw as { begin?: unknown; end?: unknown };
  const begin = readFiniteTimeValue(rec.begin);
  const end = readFiniteTimeValue(rec.end);
  if (!_isFinite(begin) || !_isFinite(end)) return undefined;
  const span = _ObjectCreate(null) as { begin: number; end: number };
  span.begin = begin === 0 ? 0 : begin;
  span.end = end === 0 ? 0 : end;
  return _ObjectFreeze(span);
}

/**
 * Copy and sanitize raw haps returned by an untrusted Strudel `queryArc()` in a
 * single pass into a brand-new plain Array of host-owned, non-extensible
 * `GuardedStrudelHap` snapshots.
 *
 * Eliminates custom `Hap` accessor/getter TOCTOU (`get value()` / no-op `set value()`),
 * custom `ensureObjectValue()` value swapping, `Proxy` array element swapping,
 * toggling `hasOnset()` onset-cap bypasses, untrusted `hap.duration` / `valueOf()`
 * execution, and `hap.context.onTrigger` scheduler callbacks.
 */
export function materializeGuardedStrudelHaps(
  rawHaps: unknown,
  opts: MaterializeStrudelHapsOptions,
): MaterializeStrudelHapsResult {
  if (!_ArrayIsArray(rawHaps)) {
    return { ok: false, reason: "limit", message: "Pattern queryArc did not return an array." };
  }
  const maxHaps = opts.maxHaps;
  const rawLen = _Number((rawHaps as unknown[]).length);
  const maxRawHaps = opts.onlyOnsets ? (opts.maxRawHaps ?? _MathMax(maxHaps * 4, 16_384)) : maxHaps;
  if (!_isFinite(rawLen) || rawLen < 0 || rawLen > maxRawHaps) {
    return { ok: false, reason: "limit", message: `Pattern exceeds safety limit (maximum ${maxHaps} events).` };
  }
  const out: GuardedStrudelHap[] = [];
  const rawBaseCps =
    opts.cps !== undefined && _isFinite(opts.cps) && opts.cps >= MIN_STRUDEL_CPS ? opts.cps : undefined;
  const rawOverrideCps =
    opts.overrideCps !== undefined && _isFinite(opts.overrideCps) && opts.overrideCps >= MIN_STRUDEL_CPS
      ? opts.overrideCps
      : undefined;
  const initialBaseCps =
    rawBaseCps !== undefined && rawOverrideCps !== undefined
      ? _MathMin(rawBaseCps, rawOverrideCps)
      : (rawOverrideCps ?? rawBaseCps);
  // Track Cyclist's running CPS across haps in this tick: an earlier hap with a lowered `cps`
  // updates `this.cps` before subsequent haps' `hap.duration / this.cps` is computed.
  let runningCps = initialBaseCps;
  for (let i = 0; i < rawLen; i++) {
    const rawHap = (rawHaps as unknown[])[i];
    if (!rawHap || typeof rawHap !== "object") {
      if (opts.onlyOnsets) continue;
      return { ok: false, reason: "value", message: "Pattern produced a non-object event." };
    }
    let onset = true;
    const rawHasOnset = (rawHap as { hasOnset?: unknown }).hasOnset;
    if (typeof rawHasOnset === "function") {
      try {
        onset = _Boolean(_ReflectApply(rawHasOnset as () => unknown, rawHap, []));
      } catch {
        return { ok: false, reason: "value", message: "Pattern event hasOnset() threw." };
      }
    }
    let whole: GuardedStrudelTimeSpan | undefined;
    try {
      whole = readTimeSpanSnapshot((rawHap as { whole?: unknown }).whole);
    } catch {
      return { ok: false, reason: "value", message: "Pattern event timespan cannot be read." };
    }
    if (onset && !whole) {
      onset = false;
    }
    if (opts.onlyOnsets && !onset) continue;
    if (out.length >= maxHaps) {
      return { ok: false, reason: "limit", message: `Pattern exceeds safety limit (maximum ${maxHaps} events).` };
    }
    let part: GuardedStrudelTimeSpan | undefined;
    try {
      part = readTimeSpanSnapshot((rawHap as { part?: unknown }).part);
    } catch {
      return { ok: false, reason: "value", message: "Pattern event part timespan cannot be read." };
    }
    const safePart = part ?? whole ?? _ObjectFreeze({ begin: 0, end: 0 });

    let rawVal: unknown;
    try {
      rawVal = (rawHap as { value?: unknown }).value;
    } catch {
      return { ok: false, reason: "value", message: "Pattern event value cannot be read." };
    }

    let finalValue: unknown;
    let maxDurCycles = MAX_STRUDEL_HAP_DURATION_CYCLES;
    let nextHapCps: number | undefined;
    if (opts.maxDurationSeconds !== undefined && _isFinite(opts.maxDurationSeconds) && opts.maxDurationSeconds > 0) {
      const effCps = runningCps ?? MIN_STRUDEL_CPS;
      maxDurCycles = _MathMin(maxDurCycles, opts.maxDurationSeconds * effCps);
    }
    const rawSpanDur = whole ? whole.end - whole.begin : safePart.end - safePart.begin;
    let baseDuration = _isFinite(rawSpanDur)
      ? rawSpanDur
      : rawSpanDur > 0
        ? maxDurCycles
        : 0;
    if (rawVal !== null && typeof rawVal === "object") {
      let sanitized: Record<string, unknown>;
      try {
        sanitized = sanitizeStrudelHapValue(rawVal as Record<string, unknown>, undefined, opts.hapOptions);
      } catch {
        return { ok: false, reason: "value", message: "Pattern event value cannot be sanitized." };
      }
      if (_ObjectHasOwn(sanitized, "cps") && sanitized.cps !== undefined) {
        if (opts.maxCps !== undefined) {
          const c = _Number(sanitized.cps);
          if (!_isFinite(c) || c < MIN_STRUDEL_CPS || c > opts.maxCps) {
            return {
              ok: false,
              reason: "cps",
              message: `Pattern tempo exceeds safety limit (${MIN_STRUDEL_CPS.toFixed(4)}..${opts.maxCps} cps).`,
            };
          }
          if (opts.overrideCps === undefined) sanitized.cps = c;
        }
        if (opts.overrideCps !== undefined) deleteAndShadow(sanitized, "cps");
      }
      if (_ObjectHasOwn(sanitized, "cps") && typeof sanitized.cps === "number" && _isFinite(sanitized.cps) && sanitized.cps >= MIN_STRUDEL_CPS) {
        nextHapCps = sanitized.cps;
      }
      if (opts.maxDurationSeconds !== undefined && _isFinite(opts.maxDurationSeconds) && opts.maxDurationSeconds > 0) {
        const minCps =
          runningCps !== undefined && nextHapCps !== undefined
            ? _MathMin(runningCps, nextHapCps)
            : (nextHapCps ?? runningCps ?? MIN_STRUDEL_CPS);
        maxDurCycles = _MathMin(MAX_STRUDEL_HAP_DURATION_CYCLES, opts.maxDurationSeconds * minCps);
      }
      if (_ObjectHasOwn(sanitized, "duration") && typeof sanitized.duration === "number" && _isFinite(sanitized.duration)) {
        baseDuration = sanitized.duration;
      }
      if (_ObjectHasOwn(sanitized, "clip") && typeof sanitized.clip === "number" && _isFinite(sanitized.clip)) {
        baseDuration = _MathMax(0, _MathMin(baseDuration * sanitized.clip, maxDurCycles));
      }
      finalValue = sanitized;
    } else {
      finalValue = rawVal;
    }
    if (nextHapCps !== undefined && onset) {
      runningCps = nextHapCps;
    }
    const safeDuration = clampFinite(baseDuration, 0, maxDurCycles, 0);
    if (
      finalValue !== null &&
      typeof finalValue === "object" &&
      _ObjectHasOwn(finalValue as Record<string, unknown>, "duration") &&
      typeof (finalValue as Record<string, unknown>).duration === "number"
    ) {
      (finalValue as Record<string, unknown>).duration = _MathMin(
        (finalValue as Record<string, unknown>).duration as number,
        safeDuration,
      );
    }
    const fixedOnset = onset;
    const hap = _ObjectCreate(null) as GuardedStrudelHap;
    _ObjectDefineProperty(hap, "whole", { value: whole, writable: false, configurable: false, enumerable: true });
    _ObjectDefineProperty(hap, "part", { value: safePart, writable: false, configurable: false, enumerable: true });
    _ObjectDefineProperty(hap, "duration", { value: safeDuration, writable: false, configurable: false, enumerable: true });
    _ObjectDefineProperty(hap, "value", { value: finalValue, writable: false, configurable: false, enumerable: true });
    _ObjectDefineProperty(hap, "context", {
      value: EMPTY_FROZEN_HAP_CONTEXT,
      writable: false,
      configurable: false,
      enumerable: true,
    });
    _ObjectDefineProperty(hap, "hasOnset", {
      value: () => fixedOnset,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    _ObjectDefineProperty(hap, "ensureObjectValue", {
      value: () => {
        if (typeof finalValue !== "object" || finalValue === null) {
          throw new _Error(
            `expected hap.value to be an object, but got "${_String(finalValue)}". Hint: append .note() or .s() to the end`,
          );
        }
      },
      writable: false,
      configurable: false,
      enumerable: false,
    });
    _ObjectPreventExtensions(hap);
    out[out.length] = hap;
  }
  return { ok: true, haps: out };
}

export interface SuperdoughSoundMapLike {
  get(): Record<string, unknown>;
  set(next: Record<string, unknown>): void;
  setKey?(key: string, value: unknown): void;
  lc?: number;
}

const MAX_STRUDEL_NOTE_MAP_ARRAY_VARIANTS = 64;
const MAX_STRUDEL_NOTE_MAP_TOTAL_URLS = 4096;

function validateSoundMapVariantCollection(
  key: string,
  field: "samples" | "tables",
  raw: unknown,
  enforceCap: boolean,
): boolean {
  const failRange = (msg: string): false => {
    if (enforceCap) throw new _RangeError(msg);
    return false;
  };
  const failType = (msg: string): false => {
    if (enforceCap) throw new _TypeError(msg);
    return false;
  };
  if (typeof raw === "string") {
    if (raw.length > MAX_SAMPLE_URL_LENGTH) {
      return failRange(`samples() ${field} entry "${key}" URL exceeds ${MAX_SAMPLE_URL_LENGTH} characters.`);
    }
    return true;
  }
  if (_ArrayIsArray(raw)) {
    if (raw.length > MAX_STRUDEL_SAMPLE_VARIANTS) {
      return failRange(`samples() ${field} entry "${key}" exceeds maximum ${MAX_STRUDEL_SAMPLE_VARIANTS} variants.`);
    }
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      if (typeof item !== "string") {
        return failType(`samples() ${field} entry "${key}" variants must be URL strings.`);
      }
      if (item.length > MAX_SAMPLE_URL_LENGTH) {
        return failRange(`samples() ${field} entry "${key}" URL exceeds ${MAX_SAMPLE_URL_LENGTH} characters.`);
      }
    }
    return true;
  }
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    const sampleKeys = _ObjectKeys(rec);
    if (sampleKeys.length > MAX_STRUDEL_SAMPLE_VARIANTS) {
      return failRange(`samples() note map "${key}" exceeds maximum ${MAX_STRUDEL_SAMPLE_VARIANTS} entries.`);
    }
    let totalUrls = 0;
    for (let i = 0; i < sampleKeys.length; i++) {
      const nk = sampleKeys[i];
      if (_ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [nk])) continue;
      const v = rec[nk];
      if (typeof v === "string") {
        if (v.length > MAX_SAMPLE_URL_LENGTH) {
          return failRange(`samples() note map "${key}" URL exceeds ${MAX_SAMPLE_URL_LENGTH} characters.`);
        }
        totalUrls++;
        if (totalUrls > MAX_STRUDEL_NOTE_MAP_TOTAL_URLS) {
          return failRange(`samples() note map "${key}" exceeds maximum ${MAX_STRUDEL_NOTE_MAP_TOTAL_URLS} total URLs.`);
        }
      } else if (_ArrayIsArray(v)) {
        if (v.length > MAX_STRUDEL_NOTE_MAP_ARRAY_VARIANTS) {
          return failRange(
            `samples() note map "${key}" key "${nk}" exceeds maximum ${MAX_STRUDEL_NOTE_MAP_ARRAY_VARIANTS} variants.`,
          );
        }
        for (let j = 0; j < v.length; j++) {
          const item = v[j];
          if (typeof item !== "string") {
            return failType(`samples() note map "${key}" entries must be URL strings.`);
          }
          if (item.length > MAX_SAMPLE_URL_LENGTH) {
            return failRange(`samples() note map "${key}" URL exceeds ${MAX_SAMPLE_URL_LENGTH} characters.`);
          }
        }
        totalUrls += v.length;
        if (totalUrls > MAX_STRUDEL_NOTE_MAP_TOTAL_URLS) {
          return failRange(`samples() note map "${key}" exceeds maximum ${MAX_STRUDEL_NOTE_MAP_TOTAL_URLS} total URLs.`);
        }
      } else {
        return failType(`samples() note map "${key}" entries must be URL strings or arrays.`);
      }
    }
    return true;
  }
  return failType(`samples() ${field} entry "${key}" must be a URL string, array, or note map.`);
}

function sanitizeSoundMapEntry(
  key: string,
  entry: unknown,
  getHapOptions: () => SanitizeStrudelHapOptions | undefined,
  enforceCap = true,
): { skip: true } | { skip: false; entry: unknown } {
  if (!key || key.length > MAX_SOUNDMAP_KEY_LENGTH || _ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [key])) return { skip: true };
  const lower = _ReflectApply(_StringToLowerCase, key, []) as string;
  if (lower === "bytebeat") return { skip: true };
  const entryData =
    entry && typeof entry === "object"
      ? ((entry as { data?: Record<string, unknown> }).data as Record<string, unknown> | undefined)
      : undefined;
  const entryType = entryData && typeof entryData === "object" ? entryData.type : undefined;
  if (entryData && typeof entryData === "object") {
    if (entryData.samples !== undefined && !validateSoundMapVariantCollection(key, "samples", entryData.samples, enforceCap)) {
      return { skip: true };
    }
    if (entryData.tables !== undefined && !validateSoundMapVariantCollection(key, "tables", entryData.tables, enforceCap)) {
      return { skip: true };
    }
  }
  const curHapOpts = getHapOptions();
  const wantVoiceCapture =
    typeof curHapOpts?.onVoiceHandle === "function" ||
    typeof curHapOpts?.beforeVoiceTrigger === "function" ||
    typeof curHapOpts?.getSoundMap === "function";
  const isSampleEntry = Boolean(
    entryData && typeof entryData === "object" && (entryData.samples !== undefined || entryType === "sample"),
  );
  const isZzfxEntry = Boolean(_ReflectApply(_SetHas, ZZFX_SOUNDS, [lower]));
  const isSoundfontEntry = entryType === "soundfont";
  const isOneEntry = lower === "one";
  const isWorkletSynthEntry =
    lower === "supersaw" ||
    lower === "pulse" ||
    entryType === "wavetable" ||
    (_ReflectApply(_StringStartsWith, lower, ["wt_"]) as boolean);
  const isWavetableEntry =
    entryType === "wavetable" || (_ReflectApply(_StringStartsWith, lower, ["wt_"]) as boolean);
  const needsTriggerWrap =
    entry &&
    typeof entry === "object" &&
    (wantVoiceCapture ||
      isSampleEntry ||
      isZzfxEntry ||
      isSoundfontEntry ||
      isOneEntry ||
      isWorkletSynthEntry ||
      lower === "bus" ||
      _ReflectApply(_SetHas, SYNTH_PARTIAL_SOUNDS, [lower]));
  if (needsTriggerWrap) {
    const rec = entry as { onTrigger?: (...args: unknown[]) => unknown; data?: unknown };
    const orig = rec.onTrigger;
    if (typeof orig === "function" && !_ReflectApply(_WeakSetHas, wrappedSoundTriggers, [orig])) {
      // Superdough's worklet-backed synths (`supersaw`, `pulse`, `wt_*`) return
      // `stop: (time) => timeoutNode.stop(time)` without updating their AudioWorkletNodes' `end`
      // AudioParam. Clamp `end` on every worklet node inside `handle.nodes` when `stop(endTime)`
      // is invoked so stolen/stopped voices terminate promptly instead of running for up to 90.5 s.
      const patchWorkletSourceStop = (h: unknown): void => {
        if (!isWorkletSynthEntry || !h || typeof h !== "object") return;
        const handleRec = h as {
          stop?: (endTime: number) => void;
          nodes?: Record<string, unknown>;
        };
        const nodesMap = handleRec.nodes;
        if (!nodesMap || typeof nodesMap !== "object") return;
        const workletNodes: Array<{
          parameters?: {
            get?: (k: string) =>
              | {
                  value?: number;
                  cancelScheduledValues?: (t: number) => void;
                  setValueAtTime?: (v: number, t: number) => void;
                }
              | undefined;
          };
        }> = [];
        const collectNodes = (item: unknown, depth: number): void => {
          if (!item || typeof item !== "object" || depth > 4) return;
          if (_ArrayIsArray(item)) {
            for (let i = 0; i < item.length; i++) collectNodes(item[i], depth + 1);
            return;
          }
          const params = (item as { parameters?: { get?: unknown } }).parameters;
          if (params && typeof params.get === "function") {
            workletNodes[workletNodes.length] = item as (typeof workletNodes)[number];
          }
        };
        const keys = _ObjectKeys(nodesMap);
        for (let ki = 0; ki < keys.length; ki++) {
          collectNodes(nodesMap[keys[ki]], 0);
        }
        if (workletNodes.length === 0) return;
        const origStop = typeof handleRec.stop === "function" ? handleRec.stop : undefined;
        handleRec.stop = (endTime: number) => {
          const safeEnd = _Number(endTime);
          if (_isFinite(safeEnd) && safeEnd >= 0) {
            for (let wi = 0; wi < workletNodes.length; wi++) {
              try {
                const endParam = workletNodes[wi].parameters?.get?.("end");
                if (endParam && typeof endParam === "object") {
                  try {
                    endParam.cancelScheduledValues?.(0);
                  } catch {
                    /* ignore */
                  }
                  try {
                    endParam.setValueAtTime?.(safeEnd, 0);
                  } catch {
                    /* ignore */
                  }
                  try {
                    endParam.value = safeEnd;
                  } catch {
                    /* ignore */
                  }
                }
              } catch {
                /* ignore */
              }
            }
          }
          if (origStop) {
            return _ReflectApply(origStop, handleRec, [endTime]);
          }
        };
      };
      // Superdough's ZZFX (`zzfx.mjs:94`) and `@strudel/soundfonts` (`fontloader.mjs:174`)
      // return a no-op `stop: () => {}`, leaving stolen voices running until natural completion.
      // Attach a real source-stopping `stop(endTime)` wrapper so voice stealing stops them cleanly.
      const patchNoopSourceStop = (h: unknown): void => {
        if ((!isZzfxEntry && !isSoundfontEntry) || !h || typeof h !== "object") return;
        const handleRec = h as {
          stop?: (endTime: number) => void;
          nodes?: { source?: Array<{ stop?: (when?: number) => void }> };
        };
        const sources = handleRec.nodes?.source;
        if (!_ArrayIsArray(sources) || sources.length === 0) return;
        const origStop = typeof handleRec.stop === "function" ? handleRec.stop : undefined;
        const capturedSources: Array<{ stop?: (when?: number) => void }> = [];
        for (let si = 0; si < sources.length; si++) capturedSources[si] = sources[si];
        handleRec.stop = (endTime: number) => {
          if (origStop) {
            try {
              _ReflectApply(origStop, handleRec, [endTime]);
            } catch {
              /* ignore */
            }
          }
          for (let si = 0; si < capturedSources.length; si++) {
            const src = capturedSources[si];
            if (src && typeof src.stop === "function") {
              try {
                src.stop(endTime);
              } catch {
                /* already stopped */
              }
            }
          }
        };
      };
      // Superdough's `s("one")` (`synth.mjs:512-520`) starts a `ConstantSourceNode` without
      // attaching `onceEnded`, so `onended` / `chain.releaseNodes()` never fire and per-hap FX
      // nodes stay permanently connected to the orbit bus. Attach a one-shot `ended` listener
      // on `handle.nodes.source` to release the node and invoke `onended` cleanly.
      const patchOneSourceEnded = (h: unknown, onEndedCb: unknown): void => {
        if (!isOneEntry || !h || typeof h !== "object") return;
        const handleRec = h as {
          node?: unknown;
          nodes?: { source?: EventTarget & { disconnect?: () => void } };
        };
        const src = handleRec.nodes?.source;
        if (!src || typeof src !== "object") return;
        let endedFired = false;
        const handleEnded = () => {
          if (endedFired) return;
          endedFired = true;
          try {
            if (_AudioNodeDisconnect) _ReflectApply(_AudioNodeDisconnect, src, []);
            else if (typeof src.disconnect === "function") src.disconnect();
          } catch {
            /* ignore */
          }
          if (handleRec.node && handleRec.node !== src && typeof handleRec.node === "object") {
            try {
              if (_AudioNodeDisconnect) _ReflectApply(_AudioNodeDisconnect, handleRec.node, []);
              else if (typeof (handleRec.node as { disconnect?: () => void }).disconnect === "function") {
                (handleRec.node as { disconnect: () => void }).disconnect();
              }
            } catch {
              /* ignore */
            }
          }
          if (typeof onEndedCb === "function") {
            try {
              _ReflectApply(onEndedCb as () => unknown, undefined, []);
            } catch {
              /* ignore */
            }
          }
        };
        try {
          const listenOpts = _ObjectCreate(null) as AddEventListenerOptions;
          listenOpts.once = true;
          if (_EventTargetAddEventListener) {
            _ReflectApply(_EventTargetAddEventListener, src, ["ended", handleEnded, listenOpts]);
          } else if (typeof src.addEventListener === "function") {
            src.addEventListener("ended", handleEnded, listenOpts);
          }
        } catch {
          /* ignore */
        }
      };
      const capSampleHandleStop = (h: unknown, t: unknown, safeVal: unknown): void => {
        if (!isSampleEntry || !h || typeof h !== "object" || !safeVal || typeof safeVal !== "object") return;
        const valRec = safeVal as Record<string, unknown>;
        const hasActiveClip = typeof valRec.clip === "number" && _isFinite(valRec.clip) && valRec.clip > 0;
        const hasActiveLoop = Boolean(valRec.loop);
        if (hasActiveClip || hasActiveLoop || valRec.release != null) return;
        const handleRec = h as {
          stop?: (endTime: number) => void;
          nodes?: { source?: Array<{ buffer?: { duration?: number } | null; playbackRate?: { value?: number } }> };
        };
        if (typeof handleRec.stop !== "function") return;
        const src = handleRec.nodes?.source?.[0];
        const bufDur = src?.buffer?.duration;
        const rate = src?.playbackRate?.value;
        if (typeof bufDur !== "number" || !_isFinite(bufDur) || bufDur <= 0) return;
        const absRate = typeof rate === "number" && _isFinite(rate) && _MathAbs(rate) > 0 ? _MathAbs(rate) : 0;
        const begin = typeof valRec.begin === "number" && _isFinite(valRec.begin) ? valRec.begin : 0;
        const end = typeof valRec.end === "number" && _isFinite(valRec.end) ? valRec.end : 1;
        const rawSlice = absRate > 0 ? _MathMax(0, end - begin) * (bufDur / absRate) : Infinity;
        if (rawSlice > MAX_STRUDEL_VOICE_DURATION_SECONDS) {
          const startT = typeof t === "number" && _isFinite(t) ? t : 0;
          const nudge = typeof valRec.nudge === "number" && _isFinite(valRec.nudge) ? _MathMax(0, valRec.nudge) : 0;
          try {
            handleRec.stop(startT + nudge + MAX_STRUDEL_VOICE_DURATION_SECONDS + 0.02);
          } catch {
            /* ignore */
          }
        }
      };
      const wrapped = function (this: unknown, t: unknown, val: unknown, onended: unknown, cps: unknown) {
        const curOpts = getHapOptions();
        const safeVal =
          val && typeof val === "object"
            ? sanitizeStrudelHapValue(val as Record<string, unknown>, lower, curOpts)
            : val;
        // Take ownership of sample `cut` groups in a host-resettable map instead of letting
        // Superdough's unexported module-global `cutGroups[]` pin AudioBufferSourceNodes and
        // OfflineAudioContexts indefinitely across evaluations/renders.
        let managedCutGroup: number | undefined;
        const triggerCutEpoch = cutGroupEpoch;
        if (isSampleEntry && safeVal && typeof safeVal === "object") {
          const sv = safeVal as Record<string, unknown>;
          if (_ObjectHasOwn(sv, "cut") && typeof sv.cut === "number" && _isInteger(sv.cut) && sv.cut >= 0 && sv.cut <= MAX_STRUDEL_CUT) {
            managedCutGroup = sv.cut;
            deleteAndShadow(sv, "cut");
          }
        }
        const applyManagedCutGroup = (h: unknown): void => {
          if (managedCutGroup === undefined || triggerCutEpoch !== cutGroupEpoch || !h || typeof h !== "object") return;
          const node = (h as { node?: unknown }).node;
          if (!node || typeof node !== "object") return;
          let ctx: unknown = undefined;
          try {
            ctx = _AudioNodeContextGet ? _ReflectApply(_AudioNodeContextGet, node, []) : (node as { context?: unknown }).context;
          } catch {
            ctx = (node as { context?: unknown }).context;
          }
          let gainParam: CutGroupEntry["gain"] | undefined;
          try {
            gainParam = (_GainNodeGainGet ? _ReflectApply(_GainNodeGainGet, node, []) : (node as { gain?: unknown }).gain) as
              | CutGroupEntry["gain"]
              | undefined;
          } catch {
            gainParam = (node as { gain?: unknown }).gain as CutGroupEntry["gain"] | undefined;
          }
          if (!gainParam || typeof gainParam !== "object") return;
          const prev = _ReflectApply(_MapGet, activeCutGroups, [managedCutGroup]) as CutGroupEntry | undefined;
          if (prev && prev.gain !== gainParam && (ctx === undefined || prev.context === ctx)) {
            const rawT = typeof t === "number" && _isFinite(t) ? t : 0;
            const rawNudge =
              safeVal &&
              typeof safeVal === "object" &&
              typeof (safeVal as Record<string, unknown>).nudge === "number" &&
              _isFinite((safeVal as Record<string, unknown>).nudge as number)
                ? ((safeVal as Record<string, unknown>).nudge as number)
                : 0;
            const cutTime = rawT + rawNudge;
            try {
              if (_AudioParamSetValueAtTime) _ReflectApply(_AudioParamSetValueAtTime, prev.gain, [1, cutTime]);
              else prev.gain.setValueAtTime?.(1, cutTime);
              if (_AudioParamLinearRamp) _ReflectApply(_AudioParamLinearRamp, prev.gain, [0, cutTime + 0.01]);
              else prev.gain.linearRampToValueAtTime?.(0, cutTime + 0.01);
            } catch {
              /* ignore closed context or invalid schedule time */
            }
          }
          _ReflectApply(_MapSet, activeCutGroups, [managedCutGroup, { context: ctx, gain: gainParam }]);
        };
        if (isZzfxEntry && typeof curOpts?.consumeZzfxSeconds === "function") {
          const estSec = estimateZzfxDurationSeconds(safeVal);
          if (!curOpts.consumeZzfxSeconds(estSec)) {
            throw new _RangeError(
              `ZZFX synthesis exceeds cumulative duration budget (${MAX_STRUDEL_CUMULATIVE_ZZFX_SECONDS}s).`,
            );
          }
        }
        const beforeTrigger = curOpts?.beforeVoiceTrigger;
        const admission = beforeTrigger ? beforeTrigger(t, safeVal, lower, { isSample: isSampleEntry }) : undefined;
        if (admission === false) {
          return undefined;
        }
        const hooks =
          admission && typeof admission === "object" ? (admission as StrudelVoiceAdmissionHooks) : undefined;
        let doneCalled = false;
        const finishAdmission = () => {
          if (doneCalled) return;
          doneCalled = true;
          try {
            hooks?.onDone?.();
          } catch {
            /* ignore */
          }
        };
        let stolenStopTime: number | null = null;
        let releaseTimeoutNode: { stop?: (when?: number) => void } | null = null;
        const stopTimeoutNodeEarly = (tn: { stop?: (when?: number) => void } | null, atTime: number): void => {
          if (!tn || typeof tn !== "object" || !_isFinite(atTime)) return;
          const clamped = atTime < 0 ? 0 : atTime;
          try {
            if (_AudioScheduledSourceStop) {
              _ReflectApply(_AudioScheduledSourceStop, tn, [clamped]);
              return;
            }
          } catch {
            /* fall back to method call for lightweight test mocks */
          }
          try {
            if (typeof tn.stop === "function") tn.stop(clamped);
          } catch {
            /* already stopped */
          }
        };
        const patchStolenVoiceRelease = (h: unknown): void => {
          if (!h || typeof h !== "object") return;
          const handleRec = h as { stop?: (endTime: number) => unknown };
          const origStop = typeof handleRec.stop === "function" ? handleRec.stop : undefined;
          if (!origStop) return;
          handleRec.stop = (endTime: number) => {
            const safeEnd = _Number(endTime);
            if (_isFinite(safeEnd) && safeEnd >= 0) {
              stolenStopTime = stolenStopTime === null ? safeEnd : _MathMin(stolenStopTime, safeEnd);
              if (releaseTimeoutNode) {
                stopTimeoutNodeEarly(releaseTimeoutNode, stolenStopTime + 0.05);
              }
            }
            return _ReflectApply(origStop, handleRec, [endTime]);
          };
        };
        const getLateTriggerNow = (h: unknown, startT: unknown): number | null => {
          if (typeof startT !== "number" || !_isFinite(startT) || !h || typeof h !== "object") return null;
          const node = (h as { node?: unknown }).node;
          if (!node || typeof node !== "object") return null;
          let ctx: unknown = undefined;
          try {
            ctx = _AudioNodeContextGet ? _ReflectApply(_AudioNodeContextGet, node, []) : (node as { context?: unknown }).context;
          } catch {
            ctx = (node as { context?: unknown }).context;
          }
          if (!ctx || typeof ctx !== "object") return null;
          let now = NaN;
          try {
            now = _BaseAudioContextCurrentTimeGet
              ? _Number(_ReflectApply(_BaseAudioContextCurrentTimeGet, ctx, []))
              : _Number((ctx as { currentTime?: unknown }).currentTime);
          } catch {
            now = _Number((ctx as { currentTime?: unknown }).currentTime);
          }
          return _isFinite(now) && now > startT ? now : null;
        };
        const wrappedOnEnded =
          typeof onended === "function"
            ? function (this: unknown, ...args: unknown[]) {
                const resNode = _ReflectApply(onended as (...a: unknown[]) => unknown, this, args);
                if (resNode && typeof resNode === "object") {
                  releaseTimeoutNode = resNode as { stop?: (when?: number) => void };
                  let deferredAdmission = false;
                  if (hooks?.onDone) {
                    try {
                      const listenOpts = _ObjectCreate(null) as AddEventListenerOptions;
                      listenOpts.once = true;
                      if (_EventTargetAddEventListener) {
                        _ReflectApply(_EventTargetAddEventListener, resNode, ["ended", finishAdmission, listenOpts]);
                        deferredAdmission = true;
                      } else if (typeof (resNode as { addEventListener?: unknown }).addEventListener === "function") {
                        (resNode as EventTarget).addEventListener("ended", finishAdmission, listenOpts);
                        deferredAdmission = true;
                      }
                    } catch {
                      deferredAdmission = false;
                    }
                  }
                  if (!deferredAdmission) finishAdmission();
                  if (stolenStopTime !== null) {
                    stopTimeoutNodeEarly(releaseTimeoutNode, stolenStopTime + 0.05);
                  }
                } else {
                  finishAdmission();
                }
                return resNode;
              }
            : onended;
        const wtTriggerId = isWavetableEntry ? _Symbol("wt-trigger") : null;
        if (wtTriggerId) _ReflectApply(_SetAdd, activeWavetableTriggerIds, [wtTriggerId]);
        let wtSettled = false;
        const releaseWavetableTrigger = () => {
          if (!wtTriggerId || wtSettled) return;
          wtSettled = true;
          settleWavetableTrigger(wtTriggerId);
        };
        let res: unknown;
        try {
          if (safeVal && typeof safeVal === "object") {
            authorizeStrudelHapIrFetches(safeVal as Record<string, unknown>, curOpts?.getSoundMap?.());
          }
          strudelHostFetchDepth++;
          try {
            res = _ReflectApply(orig, this, [t, safeVal, wrappedOnEnded, cps]);
          } finally {
            strudelHostFetchDepth--;
          }
        } catch (err) {
          releaseWavetableTrigger();
          finishAdmission();
          throw err;
        }
        const onHandle = curOpts?.onVoiceHandle;
        const onAdmissionHandle = hooks?.onHandle;
        const finalizeHandle = (h: unknown, isAsync: boolean): unknown => {
          if (!h || typeof h !== "object") {
            releaseWavetableTrigger();
            finishAdmission();
            return h;
          }
          patchWorkletSourceStop(h);
          patchNoopSourceStop(h);
          patchOneSourceEnded(h, wrappedOnEnded);
          capSampleHandleStop(h, t, safeVal);
          patchStolenVoiceRelease(h);
          if (isAsync) {
            const lateNow = getLateTriggerNow(h, t);
            if (lateNow !== null) {
              try {
                (h as { stop?: (at: number) => void }).stop?.(lateNow);
              } catch {
                /* ignore */
              }
              releaseWavetableTrigger();
              finishAdmission();
              return undefined;
            }
          }
          const admitted = onAdmissionHandle ? onAdmissionHandle(h) !== false : true;
          if (!admitted) {
            releaseWavetableTrigger();
            finishAdmission();
            return undefined;
          }
          if (isWavetableEntry) {
            claimHandleWavetableWorklets(h);
            releaseWavetableTrigger();
          }
          applyManagedCutGroup(h);
          if (onHandle) onHandle(h);
          return h;
        };
        if (res && typeof (res as PromiseLike<unknown>).then === "function") {
          return _ReflectApply(_PromiseThen, res as Promise<unknown>, [
            (h: unknown) => finalizeHandle(h, true),
            (err: unknown) => {
              releaseWavetableTrigger();
              finishAdmission();
              throw err;
            },
          ]);
        }
        return finalizeHandle(res, false);
      };
      _ReflectApply(_WeakSetAdd, wrappedSoundTriggers, [wrapped]);
      const wrappedEntry: Record<string, unknown> = {};
      const entryKeys = _ObjectKeys(rec);
      for (let j = 0; j < entryKeys.length; j++) {
        const ek = entryKeys[j];
        if (_ObjectHasOwn(rec, ek)) wrappedEntry[ek] = (rec as Record<string, unknown>)[ek];
      }
      wrappedEntry.onTrigger = wrapped;
      return { skip: false, entry: wrappedEntry };
    }
  }
  return { skip: false, entry };
}

function buildHardenedSoundMapObject(
  source: Record<string, unknown>,
  getHapOptions: () => SanitizeStrudelHapOptions | undefined,
  enforceCap = false,
): Record<string, unknown> {
  // Use a null-prototype dictionary so `soundMap.get()[name]` in Superdough's `getSound()`
  // can never resolve properties polluted onto `Object.prototype`.
  const next = _ObjectCreate(null) as Record<string, unknown>;
  const keys = _ObjectKeys(source);
  if (enforceCap && keys.length > MAX_STRUDEL_SOUNDMAP_ENTRIES) {
    throw new _RangeError(`soundMap exceeds maximum ${MAX_STRUDEL_SOUNDMAP_ENTRIES} registered sounds.`);
  }
  let count = 0;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const sanitized = sanitizeSoundMapEntry(key, source[key], getHapOptions, enforceCap);
    if (!sanitized.skip) {
      if (enforceCap && count >= MAX_STRUDEL_SOUNDMAP_ENTRIES) {
        throw new _RangeError(`soundMap exceeds maximum ${MAX_STRUDEL_SOUNDMAP_ENTRIES} registered sounds.`);
      }
      next[key] = sanitized.entry;
      count++;
    }
  }
  _ReflectApply(_WeakMapSet, hardenedMapCounts, [next, count]);
  return next;
}

/**
 * Harden Superdough's registered `soundMap`:
 * - Stores entries in a null-prototype dictionary and wraps `soundMap.set` / `soundMap.setKey`
 *   so subsequent internal Superdough mutations (`samples()`, `aliasBank()`, `registerSound()`)
 *   cannot restore `Object.prototype` inheritance, re-introduce `bytebeat`, or exceed
 *   `MAX_STRUDEL_SOUNDMAP_ENTRIES` (including remote JSON URLs)
 * - Copies already-hardened snapshots via native `Object.assign` without re-sanitizing all
 *   existing entries on each `setKey`, eliminating O(N²) CPU hangs during bulk `samples()` loading
 * - Removes `bytebeat` so `ByteBeatProcessor`'s `new Function` AudioWorklet evaluator
 *   cannot be invoked by untrusted Strudel patterns
 * - Wraps `bus`, ZZFX (`zzfx`, `z_*`), additive synth waveform (`sawtooth`, `square`,
 *   `triangle`, `user`, aliases), and wavetable (`wt_*`) triggers so resolved hap values
 *   (including slow-pattern `duration`, bus indices, and wavetable `unison`) are always
 *   sanitized prior to JS-heap or AudioWorklet pre-allocation
 *
 * Idempotent and safe to call repeatedly.
 */
export function hardenSuperdoughSoundMap(
  soundMapObj: SuperdoughSoundMapLike | null | undefined,
  hapOptions?: SanitizeStrudelHapOptions,
): void {
  if (!soundMapObj || typeof soundMapObj.get !== "function" || typeof soundMapObj.set !== "function") return;
  let state = _ReflectApply(_WeakMapGet, hardenedSoundMaps, [soundMapObj]) as HardenedSoundMapState | undefined;
  if (!state) {
    state = {
      origSet: soundMapObj.set,
      hapOptions,
    };
    _ReflectApply(_WeakMapSet, hardenedSoundMaps, [soundMapObj, state]);
    const st = state;
    const getOpts = () => st.hapOptions;
    const guardedSet = function (this: SuperdoughSoundMapLike, next: Record<string, unknown>) {
      const normalized =
        next && typeof next === "object"
          ? buildHardenedSoundMapObject(next, getOpts, true)
          : (() => {
              const empty = _ObjectCreate(null) as Record<string, unknown>;
              _ReflectApply(_WeakMapSet, hardenedMapCounts, [empty, 0]);
              return empty;
            })();
      if (st.protectedEntries && st.protectedKeys) {
        let count = (_ReflectApply(_WeakMapGet, hardenedMapCounts, [normalized]) as number | undefined) ?? 0;
        const normalizedKeys = _ObjectKeys(normalized);
        for (let i = 0; i < normalizedKeys.length; i++) {
          const nk = normalizedKeys[i];
          if (
            (_ReflectApply(_SetHas, st.protectedKeys, [nk]) as boolean) ||
            (_ReflectApply(_SetHas, st.protectedKeys, [_ReflectApply(_StringToLowerCase, nk, []) as string]) as boolean)
          ) {
            _ReflectDeleteProperty(normalized, nk);
            count = _MathMax(0, count - 1);
          }
        }
        for (const pk in st.protectedEntries) {
          if (!_ObjectHasOwn(normalized, pk)) count++;
          normalized[pk] = st.protectedEntries[pk];
        }
        _ReflectApply(_WeakMapSet, hardenedMapCounts, [normalized, count]);
      }
      return _ReflectApply(st.origSet, this, [normalized]);
    };
    _ObjectDefineProperty(soundMapObj, "set", {
      value: guardedSet,
      writable: false,
      configurable: false,
      enumerable: true,
    });
    if (typeof soundMapObj.setKey === "function") {
      const cloneNullProto = (src: Record<string, unknown>): Record<string, unknown> => {
        const copy = _ObjectCreate(null) as Record<string, unknown>;
        for (const ek in src) copy[ek] = src[ek];
        return copy;
      };
      const guardedSetKey = function (this: SuperdoughSoundMapLike, key: string, value: unknown) {
        const cur = this.get();
        const k = _String(key);
        if (
          st.protectedKeys &&
          ((_ReflectApply(_SetHas, st.protectedKeys, [k]) as boolean) ||
            (_ReflectApply(_SetHas, st.protectedKeys, [_ReflectApply(_StringToLowerCase, k, []) as string]) as boolean))
        ) {
          return;
        }
        const trackedCount =
          cur && typeof cur === "object"
            ? (_ReflectApply(_WeakMapGet, hardenedMapCounts, [cur]) as number | undefined)
            : undefined;
        if (trackedCount !== undefined && cur && typeof cur === "object") {
          const hadKey = _ObjectHasOwn(cur, k);
          // Fast O(1) path for nanostores map with zero active listeners (`lc === 0`): avoids O(N^2) copies during bulk samples() loads.
          const canMutateInPlace = this.lc === 0;
          if (value === undefined) {
            if (!hadKey) return;
            const nextCount = _MathMax(0, trackedCount - 1);
            if (canMutateInPlace) {
              _ReflectDeleteProperty(cur, k);
              _ReflectApply(_WeakMapSet, hardenedMapCounts, [cur, nextCount]);
              return;
            }
            const normalized = cloneNullProto(cur);
            _ReflectDeleteProperty(normalized, k);
            _ReflectApply(_WeakMapSet, hardenedMapCounts, [normalized, nextCount]);
            _ReflectApply(st.origSet, this, [normalized]);
            return;
          }
          if (!hadKey && trackedCount >= MAX_STRUDEL_SOUNDMAP_ENTRIES) {
            throw new _RangeError(`soundMap exceeds maximum ${MAX_STRUDEL_SOUNDMAP_ENTRIES} registered sounds.`);
          }
          const sanitized = sanitizeSoundMapEntry(k, value, getOpts);
          if (sanitized.skip) return;
          const nextCount = hadKey ? trackedCount : trackedCount + 1;
          if (canMutateInPlace) {
            cur[k] = sanitized.entry;
            _ReflectApply(_WeakMapSet, hardenedMapCounts, [cur, nextCount]);
            return;
          }
          const normalized = cloneNullProto(cur);
          normalized[k] = sanitized.entry;
          _ReflectApply(_WeakMapSet, hardenedMapCounts, [normalized, nextCount]);
          _ReflectApply(st.origSet, this, [normalized]);
          return;
        }
        const normalized =
          cur && typeof cur === "object"
            ? buildHardenedSoundMapObject(cur, getOpts, false)
            : (() => {
                const empty = _ObjectCreate(null) as Record<string, unknown>;
                _ReflectApply(_WeakMapSet, hardenedMapCounts, [empty, 0]);
                return empty;
              })();
        const baseCount = (_ReflectApply(_WeakMapGet, hardenedMapCounts, [normalized]) as number | undefined) ?? 0;
        if (value === undefined) {
          if (_ObjectHasOwn(normalized, k)) {
            _ReflectDeleteProperty(normalized, k);
            _ReflectApply(_WeakMapSet, hardenedMapCounts, [normalized, _MathMax(0, baseCount - 1)]);
            _ReflectApply(st.origSet, this, [normalized]);
          }
          return;
        }
        const hadKey = _ObjectHasOwn(normalized, k);
        if (!hadKey && baseCount >= MAX_STRUDEL_SOUNDMAP_ENTRIES) {
          throw new _RangeError(`soundMap exceeds maximum ${MAX_STRUDEL_SOUNDMAP_ENTRIES} registered sounds.`);
        }
        const sanitized = sanitizeSoundMapEntry(k, value, getOpts);
        if (sanitized.skip) return;
        normalized[k] = sanitized.entry;
        _ReflectApply(_WeakMapSet, hardenedMapCounts, [normalized, hadKey ? baseCount : baseCount + 1]);
        _ReflectApply(st.origSet, this, [normalized]);
      };
      _ObjectDefineProperty(soundMapObj, "setKey", {
        value: guardedSetKey,
        writable: false,
        configurable: false,
        enumerable: true,
      });
    }
  } else if (hapOptions !== undefined) {
    // Merge defensively so subsequent bank-load calls without `onVoiceHandle` / `beforeVoiceTrigger`
    // cannot clobber already-registered trusted polyphony hooks.
    state.hapOptions = {
      ...state.hapOptions,
      ...hapOptions,
      beforeVoiceTrigger: hapOptions.beforeVoiceTrigger ?? state.hapOptions?.beforeVoiceTrigger,
      consumeZzfxSeconds: hapOptions.consumeZzfxSeconds ?? state.hapOptions?.consumeZzfxSeconds,
      onVoiceHandle: hapOptions.onVoiceHandle ?? state.hapOptions?.onVoiceHandle,
    };
  }

  const current = soundMapObj.get();
  if (!current || typeof current !== "object") return;
  const next = buildHardenedSoundMapObject(current, () => state!.hapOptions, false);
  _ReflectApply(state.origSet, soundMapObj, [next]);
}

/**
 * Snapshot the current hardened `soundMap` as the trusted evaluation baseline and protect
 * built-in non-sample sound entries (`synth`, `input`, `soundfont`, `zzfx`, etc.) from being
 * overwritten or deleted by untrusted `samples()` / `aliasBank()` calls.
 */
export function captureStrudelSoundMapBaseline(
  soundMapObj: SuperdoughSoundMapLike | null | undefined,
  opts: { updateBaselineOnly?: boolean } = {},
): void {
  if (!soundMapObj || typeof soundMapObj.get !== "function") return;
  const state = _ReflectApply(_WeakMapGet, hardenedSoundMaps, [soundMapObj]) as HardenedSoundMapState | undefined;
  if (!state) return;
  const cur = soundMapObj.get();
  if (!cur || typeof cur !== "object") return;
  const baseline = _ObjectCreate(null) as Record<string, unknown>;
  let baselineCount = 0;
  const shouldCaptureProtected = !opts.updateBaselineOnly || !state.protectedKeys;
  const protectedKeys = shouldCaptureProtected ? new _Set<string>() : state.protectedKeys!;
  const protectedEntries = shouldCaptureProtected
    ? (_ObjectCreate(null) as Record<string, unknown>)
    : state.protectedEntries!;
  const keys = _ObjectKeys(cur);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const entry = cur[k];
    baseline[k] = entry;
    baselineCount++;
    if (shouldCaptureProtected) {
      const entryType =
        entry && typeof entry === "object"
          ? ((entry as { data?: { type?: unknown } }).data?.type ?? undefined)
          : undefined;
      if (entryType !== "sample") {
        _ReflectApply(_SetAdd, protectedKeys, [k]);
        protectedEntries[k] = entry;
      }
    }
  }
  state.baselineEntries = baseline;
  state.baselineCount = baselineCount;
  if (shouldCaptureProtected) {
    state.protectedKeys = protectedKeys;
    state.protectedEntries = protectedEntries;
  }
}

/**
 * Restore a hardened `soundMap` to its last captured trusted baseline so untrusted
 * `samples()` / `aliasBank()` registrations cannot leak across evaluations or exhaust
 * the global `MAX_STRUDEL_SOUNDMAP_ENTRIES` quota.
 */
export function resetStrudelSoundMapLoadQueue(
  soundMapObj: SuperdoughSoundMapLike | null | undefined,
): void {
  if (!soundMapObj || typeof soundMapObj !== "object") return;
  _ReflectApply(_WeakMapDelete, soundMapLoadQueues, [soundMapObj]);
}

export function resetStrudelSoundMapToBaseline(
  soundMapObj: SuperdoughSoundMapLike | null | undefined,
): void {
  if (!soundMapObj || typeof soundMapObj.get !== "function") return;
  resetStrudelSoundMapLoadQueue(soundMapObj);
  const state = _ReflectApply(_WeakMapGet, hardenedSoundMaps, [soundMapObj]) as HardenedSoundMapState | undefined;
  if (!state || !state.baselineEntries) return;
  const copy = _ObjectCreate(null) as Record<string, unknown>;
  for (const k in state.baselineEntries) {
    copy[k] = state.baselineEntries[k];
  }
  _ReflectApply(_WeakMapSet, hardenedMapCounts, [copy, state.baselineCount ?? 0]);
  _ReflectApply(state.origSet, soundMapObj, [copy]);
}

export interface StrudelLoaderWrapperOptions {
  /** Accessor for Superdough's `soundMap` to enforce total size caps and post-load trigger hardening. */
  getSoundMap?: () => SuperdoughSoundMapLike | null | undefined;
  /** Optional hap-sanitization options forwarded to `hardenSuperdoughSoundMap` after loads complete. */
  hapOptions?: SanitizeStrudelHapOptions;
  /** Optional call-rate guard executed before forwarding the call (throw to reject; may return a per-call validity predicate checked before committing async loads). */
  beforeCall?: () => (() => boolean) | void;
  /** Optional epoch-scoped AbortSignal accessor for cancelling in-flight remote JSON loads on stop/reset. */
  getSignal?: () => AbortSignal | undefined;
  /** Optional timeout (ms) for remote JSON loads (defaults to 15000 ms). */
  remoteFetchTimeoutMs?: number;
  /** Optional promise tracker (e.g. CLI render page `pendingLoads` or desktop epoch-gating wrapper). */
  trackPromise?: <T>(promise: Promise<T>, isStillValid?: () => boolean) => Promise<T>;
  /** Fetch and validate remote `aliasBank(url)` JSON with byte & expansion caps before invoking Superdough. */
  fetchRemoteAliasJson?: boolean;
  /** Fetch and validate remote `samples(url)` JSON with byte & entry caps before invoking Superdough. */
  fetchRemoteSampleMapJson?: boolean;
  /** Disable external sample bank / alias loading (used in public web builds). */
  disableRemoteSamples?: boolean;
  /** Optional required path prefix for same-origin sample/alias map URLs (e.g. `"/strudel/"`). */
  allowedSameOriginPrefix?: string;
  /** Optional base URL used to resolve relative sample/alias URLs (defaults to `location.href`). */
  baseHref?: string;
}

const MAX_REMOTE_SAMPLE_MAP_BYTES = 2 * 1024 * 1024;
const DEFAULT_REMOTE_JSON_TIMEOUT_MS = 15_000;

const MAX_SAMPLE_URL_LENGTH = 2048;
const MAX_ALIAS_NAME_LENGTH = 64;

function snapshotSoundMapKeys(getSoundMap?: () => SuperdoughSoundMapLike | null | undefined): string[] {
  const sm = getSoundMap?.();
  if (!sm || typeof sm.get !== "function") return [];
  const cur = sm.get();
  return cur && typeof cur === "object" ? _ObjectKeys(cur) : [];
}

function serializeSoundMapLoad<T>(
  getSoundMap: (() => SuperdoughSoundMapLike | null | undefined) | undefined,
  run: () => Promise<T>,
): Promise<T> {
  const sm = getSoundMap?.();
  if (!sm || typeof sm !== "object") return run();
  const prev = (_ReflectApply(_WeakMapGet, soundMapLoadQueues, [sm]) as Promise<unknown> | undefined) ?? _PromiseResolve();
  const settledPrev = _ReflectApply(_PromiseThen, prev, [() => {}, () => {}]) as Promise<unknown>;
  const next = _ReflectApply(_PromiseThen, settledPrev, [run]) as Promise<T>;
  const tail = _ReflectApply(_PromiseThen, next, [() => {}, () => {}]) as Promise<unknown>;
  _ReflectApply(_WeakMapSet, soundMapLoadQueues, [sm, tail]);
  return next;
}

function rollbackSoundMapKeys(
  getSoundMap: (() => SuperdoughSoundMapLike | null | undefined) | undefined,
  previousKeys: Set<string>,
  hapOptions?: SanitizeStrudelHapOptions,
): void {
  const sm = getSoundMap?.();
  if (!sm || typeof sm.get !== "function" || typeof sm.set !== "function") return;
  const current = sm.get();
  if (current && typeof current === "object") {
    const keys = _ObjectKeys(current);
    const trimmed = _ObjectCreate(null) as Record<string, unknown>;
    let kept = 0;
    for (let i = 0; i < keys.length && kept < MAX_STRUDEL_SOUNDMAP_ENTRIES; i++) {
      const k = keys[i];
      if (_ReflectApply(_SetHas, previousKeys, [k])) {
        trimmed[k] = current[k];
        kept++;
      }
    }
    sm.set(trimmed);
  }
  hardenSuperdoughSoundMap(sm, hapOptions);
}

function finalizeSoundMapAfterLoad(
  getSoundMap: (() => SuperdoughSoundMapLike | null | undefined) | undefined,
  previousKeys: Set<string>,
  hapOptions?: SanitizeStrudelHapOptions,
): void {
  const sm = getSoundMap?.();
  if (!sm || typeof sm.get !== "function" || typeof sm.set !== "function") return;
  const current = sm.get();
  if (current && typeof current === "object") {
    const keys = _ObjectKeys(current);
    if (keys.length > MAX_STRUDEL_SOUNDMAP_ENTRIES) {
      rollbackSoundMapKeys(getSoundMap, previousKeys, hapOptions);
      throw new _RangeError(`soundMap exceeds maximum ${MAX_STRUDEL_SOUNDMAP_ENTRIES} registered sounds.`);
    }
  }
  hardenSuperdoughSoundMap(sm, hapOptions);
}

async function fetchBoundedRemoteJson(
  url: string,
  maxBytes: number,
  fetchOpts?: { signal?: AbortSignal; timeoutMs?: number; policy?: SampleUrlPolicy; label?: string },
): Promise<unknown> {
  const label = fetchOpts?.label ?? "aliasBank()";
  if (!_fetch || !_TextDecoder || !_TextDecoderDecode) {
    throw new _Error(`Remote ${label} loading is unavailable.`);
  }
  const callerSignal = fetchOpts?.signal;
  const timeoutMs =
    fetchOpts?.timeoutMs !== undefined && _isFinite(fetchOpts.timeoutMs) && fetchOpts.timeoutMs > 0
      ? fetchOpts.timeoutMs
      : DEFAULT_REMOTE_JSON_TIMEOUT_MS;
  const ctrl = _AbortController ? new _AbortController() : null;
  const ctrlSignal =
    ctrl && _AbortControllerSignalGet
      ? (_ReflectApply(_AbortControllerSignalGet, ctrl, []) as AbortSignal)
      : ctrl?.signal;
  const abortCtrl = () => {
    if (!ctrl) return;
    try {
      if (_AbortControllerAbort) _ReflectApply(_AbortControllerAbort, ctrl, []);
      else ctrl.abort();
    } catch {
      /* ignore */
    }
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onCallerAbort = () => abortCtrl();
  if (ctrl && callerSignal) {
    const alreadyAborted = _AbortSignalAbortedGet
      ? _Boolean(_ReflectApply(_AbortSignalAbortedGet, callerSignal, []))
      : Boolean(callerSignal.aborted);
    if (alreadyAborted) {
      abortCtrl();
    } else if (_EventTargetAddListener) {
      try {
        _ReflectApply(_EventTargetAddListener, callerSignal, ["abort", onCallerAbort, { once: true }]);
      } catch {
        /* ignore */
      }
    }
  }
  if (ctrl && _setTimeout) {
    timer = _setTimeout(abortCtrl, timeoutMs);
  }
  const cleanupFetchControls = () => {
    if (timer !== null && _clearTimeout) {
      _clearTimeout(timer);
      timer = null;
    }
    if (callerSignal && _EventTargetRemoveListener) {
      try {
        _ReflectApply(_EventTargetRemoveListener, callerSignal, ["abort", onCallerAbort]);
      } catch {
        /* ignore */
      }
    }
  };
  try {
    const fetchInit = _ObjectCreate(null) as RequestInit;
    fetchInit.credentials = "omit";
    fetchInit.referrerPolicy = "no-referrer";
    fetchInit.redirect = "error";
    if (ctrlSignal) fetchInit.signal = ctrlSignal;
    const res = await _fetch(url, fetchInit);
    const isRealResponse = _Response !== null && res instanceof _Response;
    const redirected =
      isRealResponse && _ResponseRedirectedGet
        ? _Boolean(_ReflectApply(_ResponseRedirectedGet, res, []))
        : _Boolean((res as { redirected?: unknown } | null | undefined)?.redirected);
    if (redirected) {
      throw new _TypeError(`${label} redirects are not allowed.`);
    }
    const resUrlRaw =
      isRealResponse && _ResponseUrlGet
        ? _ReflectApply(_ResponseUrlGet, res, [])
        : (res as { url?: unknown } | null | undefined)?.url;
    if (typeof resUrlRaw === "string" && resUrlRaw) {
      assertSafeSampleUrl(resUrlRaw, `${label} response URL`, fetchOpts?.policy);
    }
    const ok = isRealResponse && _ResponseOkGet ? _Boolean(_ReflectApply(_ResponseOkGet, res, [])) : _Boolean(res.ok);
    const status = isRealResponse && _ResponseStatusGet ? _Number(_ReflectApply(_ResponseStatusGet, res, [])) : _Number(res.status);
    if (!ok) throw new _Error(`${label} fetch failed (HTTP ${status}).`);
    const hdrs = isRealResponse && _ResponseHeadersGet ? (_ReflectApply(_ResponseHeadersGet, res, []) as Headers) : res.headers;
    const clRaw = hdrs && _HeadersGet ? _ReflectApply(_HeadersGet, hdrs, ["content-length"]) : null;
    const declaredLen = clRaw != null ? _Number(clRaw) : NaN;
    if (_isFinite(declaredLen) && declaredLen > maxBytes) {
      throw new _RangeError(`aliasBank() response exceeds maximum ${maxBytes} bytes.`);
    }
    const decoder = new _TextDecoder("utf-8");
    let text = "";
    let totalBytes = 0;
    const body = _ResponseBodyGet ? (_ReflectApply(_ResponseBodyGet, res, []) as ReadableStream<Uint8Array> | null) : res.body;
    if (body && _ReadableStreamGetReader && _ReaderRead) {
      const reader = _ReflectApply(_ReadableStreamGetReader, body, []) as ReadableStreamDefaultReader<Uint8Array>;
      const streamOpts = _ObjectCreate(null) as TextDecodeOptions;
      streamOpts.stream = true;
      try {
        for (;;) {
          const step = (await _ReflectApply(_ReaderRead, reader, [])) as { done: boolean; value?: Uint8Array };
          if (step.done) break;
          const val = step.value;
          const len = val && _u8ByteLengthGet ? _Number(_ReflectApply(_u8ByteLengthGet, val, [])) : (val?.byteLength ?? 0);
          totalBytes += len;
          if (totalBytes > maxBytes) {
            try {
              if (_ReaderCancel) await _ReflectApply(_ReaderCancel, reader, []);
            } catch {
              /* ignore */
            }
            throw new _RangeError(`aliasBank() response exceeds maximum ${maxBytes} bytes.`);
          }
          if (val) text += _String(_ReflectApply(_TextDecoderDecode, decoder, [val, streamOpts]));
        }
        text += _String(_ReflectApply(_TextDecoderDecode, decoder, []));
      } finally {
        try {
          if (_ReaderReleaseLock) _ReflectApply(_ReaderReleaseLock, reader, []);
        } catch {
          /* ignore */
        }
      }
    } else if (_ResponseArrayBuffer) {
      const ab = (await _ReflectApply(_ResponseArrayBuffer, res, [])) as ArrayBuffer;
      const len = _abByteLengthGet ? _Number(_ReflectApply(_abByteLengthGet, ab, [])) : ab.byteLength;
      if (len > maxBytes) {
        throw new _RangeError(`aliasBank() response exceeds maximum ${maxBytes} bytes.`);
      }
      text = _String(_ReflectApply(_TextDecoderDecode, decoder, [ab]));
    } else {
      throw new _Error("aliasBank() response body cannot be read safely.");
    }
    try {
      return _JSONParse(text);
    } catch {
      throw new _Error("Remote sample/alias map response is not valid JSON.");
    }
  } finally {
    cleanupFetchControls();
  }
}

function assertAllowedSameOriginAndNoCredentials(
  parsed: URL,
  baseHref: string | undefined,
  allowedSameOriginPrefix: string | undefined,
  label: string,
): void {
  const username = _URLUsernameGet ? _String(_ReflectApply(_URLUsernameGet, parsed, [])) : parsed.username;
  const password = _URLPasswordGet ? _String(_ReflectApply(_URLPasswordGet, parsed, [])) : parsed.password;
  if (username || password) {
    throw new _TypeError(`${label} URL must not include embedded credentials.`);
  }
  if (allowedSameOriginPrefix && baseHref && _URL) {
    try {
      const baseParsed = new _URL(baseHref);
      const baseOrigin = _URLOriginGet ? _String(_ReflectApply(_URLOriginGet, baseParsed, [])) : baseParsed.origin;
      const origin = _URLOriginGet ? _String(_ReflectApply(_URLOriginGet, parsed, [])) : parsed.origin;
      const pathname = _URLPathnameGet ? _String(_ReflectApply(_URLPathnameGet, parsed, [])) : parsed.pathname;
      if (
        baseOrigin &&
        baseOrigin !== "null" &&
        origin === baseOrigin &&
        !(_ReflectApply(_StringStartsWith, pathname, [allowedSameOriginPrefix]) as boolean)
      ) {
        throw new _TypeError(`${label} same-origin URL is outside the allowed asset path.`);
      }
    } catch (err) {
      if (err instanceof _TypeError) throw err;
    }
  }
}

function resolveRemoteSampleMapUrl(
  raw: string,
  allowedSameOriginPrefix?: string,
  baseHrefOverride?: string,
): { fetchUrl: string; defaultBase: string } {
  let url = raw;
  if (_ReflectApply(_StringStartsWith, url, ["local:"])) {
    throw new _TypeError("samples() local: URLs are disabled in untrusted audio sandboxes.");
  }
  if (_ReflectApply(_StringStartsWith, url, ["bubo:"])) {
    const repo = _ReflectApply(_StringSlice, url, [5]) as string;
    url = `github:Bubobubobubobubo/dough-${repo}`;
  }
  if (_ReflectApply(_StringStartsWith, url, ["github:"])) {
    let path = _ReflectApply(_StringSlice, url, [7]) as string;
    if (_ReflectApply(_StringEndsWith, path, ["/"])) path = _ReflectApply(_StringSlice, path, [0, -1]) as string;
    const components = _ReflectApply(_StringSplit, path, ["/"]) as string[];
    if (components.length < 1 || !components[0]) {
      throw new _TypeError("samples() github: URL is invalid.");
    }
    for (let i = 0; i < components.length; i++) {
      const seg = components[i];
      if (
        !seg ||
        seg === "." ||
        seg === ".." ||
        (_ReflectApply(_StringIndexOf, seg, ["?"]) as number) >= 0 ||
        (_ReflectApply(_StringIndexOf, seg, ["#"]) as number) >= 0 ||
        (_ReflectApply(_StringIndexOf, seg, ["\\"]) as number) >= 0
      ) {
        throw new _TypeError("samples() github: URL contains invalid path segments.");
      }
    }
    const user = components[0];
    const repo = components.length >= 2 ? components[1] : "samples";
    const branch = components.length >= 3 ? components[2] : "main";
    let subpath = "";
    for (let i = 3; i < components.length; i++) subpath += `${components[i]}/`;
    url = `https://raw.githubusercontent.com/${user}/${repo}/${branch}/${subpath}strudel.json`;
  } else if (_ReflectApply(_StringStartsWith, url, ["shabda:"])) {
    const rest = _ReflectApply(_StringSlice, url, [7]) as string;
    if (
      !rest ||
      (_ReflectApply(_StringIndexOf, rest, [".."]) as number) >= 0 ||
      (_ReflectApply(_StringIndexOf, rest, ["?"]) as number) >= 0 ||
      (_ReflectApply(_StringIndexOf, rest, ["#"]) as number) >= 0
    ) {
      throw new _TypeError("samples() shabda: URL is invalid.");
    }
    url = `https://shabda.ndre.gr/${rest}.json?strudel=1`;
  } else if (_ReflectApply(_StringStartsWith, url, ["shabda/speech"])) {
    let rest = _ReflectApply(_StringSlice, url, [13]) as string;
    if (_ReflectApply(_StringStartsWith, rest, ["/"])) rest = _ReflectApply(_StringSlice, rest, [1]) as string;
    const colonParts = _ReflectApply(_StringSplit, rest, [":"]) as string[];
    const params = colonParts[0] ?? "";
    const words = colonParts[1] ?? "";
    let language = "en-GB";
    let gender = "f";
    if (params) {
      const lp = _ReflectApply(_StringSplit, params, ["/"]) as string[];
      if (lp[0]) language = lp[0];
      if (lp[1]) gender = lp[1];
    }
    const hasUnsafeShabdaPart = (s: string) =>
      !s ||
      (_ReflectApply(_StringIndexOf, s, [".."]) as number) >= 0 ||
      (_ReflectApply(_StringIndexOf, s, ["?"]) as number) >= 0 ||
      (_ReflectApply(_StringIndexOf, s, ["#"]) as number) >= 0 ||
      (_ReflectApply(_StringIndexOf, s, ["&"]) as number) >= 0 ||
      (_ReflectApply(_StringIndexOf, s, ["\\"]) as number) >= 0 ||
      (_ReflectApply(_StringIndexOf, s, ["/"]) as number) >= 0;
    if (hasUnsafeShabdaPart(words) || hasUnsafeShabdaPart(language) || hasUnsafeShabdaPart(gender)) {
      throw new _TypeError("samples() shabda/speech URL is invalid.");
    }
    url = `https://shabda.ndre.gr/speech/${words}.json?gender=${gender}&language=${language}&strudel=1`;
  }
  if (!_URL) {
    throw new _Error("Remote samples() loading is unavailable.");
  }
  let parsed: URL;
  const baseHref =
    baseHrefOverride ?? (typeof location !== "undefined" && typeof location.href === "string" ? location.href : undefined);
  try {
    parsed = baseHref ? new _URL(url, baseHref) : new _URL(url);
  } catch {
    throw new _TypeError("samples() URL is invalid.");
  }
  const protocol = _URLProtocolGet ? _String(_ReflectApply(_URLProtocolGet, parsed, [])) : parsed.protocol;
  if (protocol !== "https:" && protocol !== "http:") {
    throw new _TypeError(`samples() URL scheme "${protocol}" is not allowed.`);
  }
  assertAllowedSameOriginAndNoCredentials(parsed, baseHref, allowedSameOriginPrefix, "samples()");
  const fetchUrl = _URLHrefGet ? _String(_ReflectApply(_URLHrefGet, parsed, [])) : parsed.href;
  let defaultBase: string;
  try {
    const dirUrl = new _URL(".", parsed);
    defaultBase = _URLHrefGet ? _String(_ReflectApply(_URLHrefGet, dirUrl, [])) : dirUrl.href;
  } catch {
    defaultBase = "";
  }
  return { fetchUrl, defaultBase };
}

interface SampleUrlPolicy {
  baseHref?: string;
  allowedSameOriginPrefix?: string;
}

function normalizeWhatwgSampleUrlCandidate(rawUrl: string, label: string): string {
  // Match WHATWG URL preprocessing: trim leading/trailing ASCII C0 + space (<= 0x20),
  // strip interior ASCII tabs and newlines (\t, \n, \r), and reject other ASCII C0/DEL
  // controls instead of deleting interior 0x20 spaces (which caused parser differentials).
  let start = 0;
  let end = rawUrl.length;
  while (start < end && (_ReflectApply(_StringCharCodeAt, rawUrl, [start]) as number) <= 0x20) start++;
  while (end > start && (_ReflectApply(_StringCharCodeAt, rawUrl, [end - 1]) as number) <= 0x20) end--;
  let cleaned = "";
  for (let i = start; i < end; i++) {
    const c = _ReflectApply(_StringCharCodeAt, rawUrl, [i]) as number;
    if (c === 0x09 || c === 0x0a || c === 0x0d) continue;
    if (c < 0x20 || c === 0x7f) {
      throw new _TypeError(`${label} contains disallowed control characters.`);
    }
    cleaned += rawUrl[i];
  }
  return cleaned;
}

/** True for WHATWG special-scheme authority-relative prefixes (`//`, `/\`, `\/`, `\\`). */
function isSchemeRelativeSampleUrl(candidate: string): boolean {
  if (candidate.length < 2) return false;
  const c0 = _ReflectApply(_StringCharCodeAt, candidate, [0]) as number;
  const c1 = _ReflectApply(_StringCharCodeAt, candidate, [1]) as number;
  return (c0 === 0x2f || c0 === 0x5c) && (c1 === 0x2f || c1 === 0x5c);
}

function validateParsedSampleCandidate(candidate: string, label: string, policy?: SampleUrlPolicy): void {
  const schemeMatch = SAMPLE_URL_SCHEME_RE.exec(candidate);
  if (schemeMatch) {
    const scheme = _ReflectApply(_StringToLowerCase, schemeMatch[1], []) as string;
    if (scheme !== "http" && scheme !== "https") {
      throw new _TypeError(`${label} scheme "${scheme}:" is disabled in untrusted audio sandboxes.`);
    }
  }
  if (_URL && candidate) {
    const baseHref = policy?.baseHref;
    const isProtoRel = isSchemeRelativeSampleUrl(candidate);
    if (baseHref || schemeMatch || isProtoRel) {
      let parsed: URL;
      try {
        parsed = baseHref
          ? new _URL(candidate, baseHref)
          : isProtoRel
            ? new _URL(candidate, "https://placeholder.invalid/")
            : new _URL(candidate);
      } catch {
        throw new _TypeError(`${label} URL is invalid.`);
      }
      const protocol = _URLProtocolGet ? _String(_ReflectApply(_URLProtocolGet, parsed, [])) : parsed.protocol;
      if (protocol !== "http:" && protocol !== "https:") {
        throw new _TypeError(`${label} scheme "${protocol}" is disabled in untrusted audio sandboxes.`);
      }
      assertAllowedSameOriginAndNoCredentials(parsed, baseHref, policy?.allowedSameOriginPrefix, label);
    }
  }
}

function assertSafeSampleUrl(rawUrl: string, label: string, policy?: SampleUrlPolicy): string {
  const cleaned = normalizeWhatwgSampleUrlCandidate(rawUrl, label);
  validateParsedSampleCandidate(cleaned, label, policy);
  // Superdough encodes `#` to `%23` when fetching sample URLs (e.g. `C#4.wav`), which turns
  // a WHATWG URL fragment into path/query syntax. Validate both first-`#` and all-`#` forms.
  const firstHash = _ReflectApply(_StringIndexOf, cleaned, ["#"]) as number;
  if (firstHash >= 0) {
    const firstEncoded =
      (_ReflectApply(_StringSlice, cleaned, [0, firstHash]) as string) +
      "%23" +
      (_ReflectApply(_StringSlice, cleaned, [firstHash + 1]) as string);
    validateParsedSampleCandidate(firstEncoded, label, policy);
    if ((_ReflectApply(_StringIndexOf, firstEncoded, ["#"]) as number) >= 0) {
      const parts = _ReflectApply(_StringSplit, cleaned, ["#"]) as string[];
      let allEncoded = "";
      for (let i = 0; i < parts.length; i++) {
        if (i > 0) allEncoded += "%23";
        allEncoded += parts[i];
      }
      validateParsedSampleCandidate(allEncoded, label, policy);
    }
  }
  return rawUrl;
}

function assertSafeCombinedSampleUrl(
  baseUrl: string,
  entry: string,
  label: string,
  policy?: SampleUrlPolicy,
): string {
  const entryClean = normalizeWhatwgSampleUrlCandidate(entry, label);
  const entryAbsolute =
    SAMPLE_URL_SCHEME_RE.test(entryClean) || isSchemeRelativeSampleUrl(entryClean);
  assertSafeSampleUrl(entry, label, !baseUrl || entryAbsolute ? policy : undefined);
  if (baseUrl) {
    const combined = baseUrl + entry;
    if (combined.length > MAX_SAMPLE_URL_LENGTH) {
      throw new _RangeError(`${label} exceeds ${MAX_SAMPLE_URL_LENGTH} characters.`);
    }
    assertSafeSampleUrl(combined, label, policy);
  }
  return entry;
}

function sanitizeSampleMapObject(
  rec: Record<string, unknown>,
  maxKeys: number,
  existingCount: number,
  explicitBase?: string,
  policy?: SampleUrlPolicy,
): { cleanMap: Record<string, unknown>; soundKeys: number } {
  const keys = _ObjectKeys(rec);
  if (keys.length > maxKeys) {
    throw new _RangeError(`samples() map exceeds maximum ${maxKeys} entries.`);
  }
  const cleanMap: Record<string, unknown> = {};
  // Inspect top-level `_base` before iterating entries: Superdough's `processSampleMap`
  // evaluates `sampleMap._base` before `Object.entries(sampleMap)` regardless of key order.
  let topBase = "";
  if (_ObjectHasOwn(rec, "_base")) {
    const b = rec._base;
    if (typeof b !== "string" || b.length > MAX_SAMPLE_URL_LENGTH) {
      throw new _TypeError("samples() _base must be a bounded string.");
    }
    cleanMap._base = assertSafeSampleUrl(b, "samples() _base", policy);
    topBase = b;
  }
  // Match Superdough's `samples(sampleMap, baseUrl = sampleMap._base || '')`: an explicit
  // `baseUrl` (including `""`) overrides `sampleMap._base`, whereas `undefined` falls back to
  // `sampleMap._base`. When both an explicit `baseUrl` and top-level `_base` are provided and
  // differ (including `explicitBase === ""` with a decoy `_base`), validate entries before any
  // nested `_base` override against BOTH bases so neither runtime precedence can bypass policy.
  let runningBase = explicitBase !== undefined ? explicitBase : topBase;
  let altBase = explicitBase !== undefined && topBase && topBase !== explicitBase ? topBase : "";
  let soundKeys = 0;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (_ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [k])) continue;
    if (k === "_base") continue;
    const lower = _ReflectApply(_StringToLowerCase, k, []) as string;
    if (lower === "bytebeat" || k.length > MAX_ALIAS_NAME_LENGTH) continue;
    const sanitized = sanitizeSampleVariantValue(rec[k], runningBase, altBase, policy);
    cleanMap[k] = sanitized.value;
    runningBase = sanitized.nextBase;
    if (sanitized.overrodeBase) altBase = "";
    soundKeys++;
  }
  if (existingCount + soundKeys > MAX_STRUDEL_SOUNDMAP_ENTRIES) {
    throw new _RangeError(`soundMap exceeds maximum ${MAX_STRUDEL_SOUNDMAP_ENTRIES} registered sounds.`);
  }
  return { cleanMap, soundKeys };
}

function sanitizeSampleVariantValue(
  raw: unknown,
  runningBase: string,
  altBase = "",
  policy?: SampleUrlPolicy,
): { value: unknown; nextBase: string; overrodeBase: boolean } {
  const validateEntry = (entry: string): string => {
    assertSafeCombinedSampleUrl(runningBase, entry, "samples() URL", policy);
    if (altBase) assertSafeCombinedSampleUrl(altBase, entry, "samples() URL", policy);
    return entry;
  };
  if (typeof raw === "string") {
    if (raw.length > MAX_SAMPLE_URL_LENGTH) {
      throw new _RangeError(`samples() URL entry exceeds ${MAX_SAMPLE_URL_LENGTH} characters.`);
    }
    return { value: validateEntry(raw), nextBase: runningBase, overrodeBase: false };
  }
  if (_ArrayIsArray(raw)) {
    if (raw.length > MAX_STRUDEL_SAMPLE_VARIANTS) {
      throw new _RangeError(`samples() entry exceeds maximum ${MAX_STRUDEL_SAMPLE_VARIANTS} variants.`);
    }
    const out: string[] = [];
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      if (typeof item !== "string" || item.length > MAX_SAMPLE_URL_LENGTH) {
        throw new _TypeError("samples() array variants must be bounded URL strings.");
      }
      out[out.length] = validateEntry(item);
    }
    return { value: out, nextBase: runningBase, overrodeBase: false };
  }
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    const keys = _ObjectKeys(rec);
    if (keys.length > MAX_STRUDEL_SAMPLE_VARIANTS) {
      throw new _RangeError(`samples() note map exceeds maximum ${MAX_STRUDEL_SAMPLE_VARIANTS} entries.`);
    }
    const out: Record<string, unknown> = {};
    // Superdough's `processSampleMap` updates its mutable `baseUrl = value._base || baseUrl`
    // for the current note-map object and all subsequent top-level entries.
    let effectiveBase = runningBase;
    let effectiveAltBase = altBase;
    let overrodeBase = false;
    if (_ObjectHasOwn(rec, "_base")) {
      const nb = rec._base;
      if (typeof nb !== "string" || nb.length > MAX_SAMPLE_URL_LENGTH) {
        throw new _TypeError("samples() _base must be a bounded string.");
      }
      assertSafeSampleUrl(nb, "samples() _base", policy);
      if (nb) {
        effectiveBase = nb;
        effectiveAltBase = "";
        overrodeBase = true;
      }
      out._base = nb;
    }
    const validateNoteEntry = (entry: string): string => {
      assertSafeCombinedSampleUrl(effectiveBase, entry, "samples() URL", policy);
      if (effectiveAltBase) assertSafeCombinedSampleUrl(effectiveAltBase, entry, "samples() URL", policy);
      return entry;
    };
    let totalUrls = 0;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (_ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [k])) continue;
      if (k === "_base") continue;
      const v = rec[k];
      if (typeof v === "string") {
        if (v.length > MAX_SAMPLE_URL_LENGTH) {
          throw new _RangeError(`samples() URL entry exceeds ${MAX_SAMPLE_URL_LENGTH} characters.`);
        }
        totalUrls++;
        if (totalUrls > MAX_STRUDEL_NOTE_MAP_TOTAL_URLS) {
          throw new _RangeError(`samples() note map exceeds maximum ${MAX_STRUDEL_NOTE_MAP_TOTAL_URLS} total URLs.`);
        }
        out[k] = validateNoteEntry(v);
      } else if (_ArrayIsArray(v)) {
        if (v.length > MAX_STRUDEL_NOTE_MAP_ARRAY_VARIANTS) {
          throw new _RangeError(`samples() note-map array exceeds maximum ${MAX_STRUDEL_NOTE_MAP_ARRAY_VARIANTS} variants.`);
        }
        const arr: string[] = [];
        for (let j = 0; j < v.length; j++) {
          if (typeof v[j] !== "string" || (v[j] as string).length > MAX_SAMPLE_URL_LENGTH) {
            throw new _TypeError("samples() note-map array entries must be bounded URL strings.");
          }
          arr[arr.length] = validateNoteEntry(v[j] as string);
        }
        totalUrls += arr.length;
        if (totalUrls > MAX_STRUDEL_NOTE_MAP_TOTAL_URLS) {
          throw new _RangeError(`samples() note map exceeds maximum ${MAX_STRUDEL_NOTE_MAP_TOTAL_URLS} total URLs.`);
        }
        out[k] = arr;
      } else {
        throw new _TypeError("samples() note-map entries must be URL strings or arrays.");
      }
    }
    return { value: out, nextBase: effectiveBase, overrodeBase };
  }
  throw new _TypeError("samples() map values must be URL strings, arrays, or note-map objects.");
}

/**
 * Wrap Superdough's `samples()` so untrusted code cannot flood `soundMap`, pollute
 * prototypes, register `bytebeat`, or leave newly registered `wt_*` wavetable triggers unguarded.
 */
export function wrapStrudelSamples(
  rawSamples: (...args: unknown[]) => unknown,
  opts: StrudelLoaderWrapperOptions = {},
): (...args: unknown[]) => Promise<unknown> {
  return function samples(sampleMap: unknown, baseUrl?: unknown, options?: unknown): Promise<unknown> {
    if (opts.disableRemoteSamples) {
      throw new _TypeError("External sample banks are disabled on the web.");
    }
    const isStillValid = opts.beforeCall?.();
    const callSignal = opts.getSignal?.();
    const existingKeys = snapshotSoundMapKeys(opts.getSoundMap);
    const existingCount = existingKeys.length;
    if (existingCount >= MAX_STRUDEL_SOUNDMAP_ENTRIES) {
      throw new _RangeError(`soundMap exceeds maximum ${MAX_STRUDEL_SOUNDMAP_ENTRIES} registered sounds.`);
    }
    const resolvedBaseHref =
      opts.baseHref ?? (typeof location !== "undefined" && typeof location.href === "string" ? location.href : undefined);
    const urlPolicy: SampleUrlPolicy = {
      baseHref: resolvedBaseHref,
      allowedSameOriginPrefix: opts.allowedSameOriginPrefix,
    };
    let cleanBase: string | undefined;
    if (baseUrl !== undefined) {
      if (typeof baseUrl !== "string" || baseUrl.length > MAX_SAMPLE_URL_LENGTH) {
        throw new _TypeError("samples() baseUrl must be a bounded string.");
      }
      cleanBase = assertSafeSampleUrl(baseUrl, "samples() baseUrl", urlPolicy);
    }
    let cleanOpts: Record<string, unknown> | undefined;
    if (options !== undefined) {
      if (!options || typeof options !== "object" || _ArrayIsArray(options)) {
        throw new _TypeError("samples() options must be a plain object.");
      }
      const oRec = options as Record<string, unknown>;
      cleanOpts = {};
      if (_ObjectHasOwn(oRec, "prebake")) cleanOpts.prebake = _Boolean(oRec.prebake);
      if (_ObjectHasOwn(oRec, "tag") && typeof oRec.tag === "string") {
        cleanOpts.tag = _ReflectApply(_StringSlice, oRec.tag, [0, MAX_ALIAS_NAME_LENGTH]);
      }
    }

    const isRemoteUrl = typeof sampleMap === "string";
    let remoteResolved: { fetchUrl: string; defaultBase: string } | null = null;
    let fwdArg0: unknown;
    if (isRemoteUrl) {
      if (!sampleMap || sampleMap.length > MAX_SAMPLE_URL_LENGTH) {
        throw new _RangeError(`samples() URL exceeds ${MAX_SAMPLE_URL_LENGTH} characters.`);
      }
      if (opts.fetchRemoteSampleMapJson) {
        remoteResolved = resolveRemoteSampleMapUrl(sampleMap, opts.allowedSameOriginPrefix, opts.baseHref);
      } else {
        resolveRemoteSampleMapUrl(sampleMap, opts.allowedSameOriginPrefix, opts.baseHref);
        fwdArg0 = sampleMap;
      }
    } else if (sampleMap && typeof sampleMap === "object" && !_ArrayIsArray(sampleMap)) {
      const { cleanMap } = sanitizeSampleMapObject(
        sampleMap as Record<string, unknown>,
        MAX_STRUDEL_SAMPLE_KEYS,
        existingCount,
        cleanBase,
        urlPolicy,
      );
      fwdArg0 = cleanMap;
    } else {
      throw new _TypeError("samples() expects a URL string or sample map object.");
    }

    const buildFwd = (arg0: unknown, base: string | undefined): unknown[] =>
      cleanOpts !== undefined ? [arg0, base, cleanOpts] : base !== undefined ? [arg0, base] : [arg0];

    const pending = serializeSoundMapLoad(opts.getSoundMap, () => {
      if (typeof isStillValid === "function" && !isStillValid()) {
        return _PromiseResolve(undefined);
      }
      const liveKeys = snapshotSoundMapKeys(opts.getSoundMap);
      const liveKeySet = new _Set<string>(liveKeys);
      let projectedCount = liveKeys.length;
      if (!isRemoteUrl && fwdArg0 && typeof fwdArg0 === "object") {
        const requestedKeys = _ObjectKeys(fwdArg0 as Record<string, unknown>);
        for (let i = 0; i < requestedKeys.length; i++) {
          const key = requestedKeys[i];
          if (key !== "_base" && !_ReflectApply(_SetHas, liveKeySet, [key])) projectedCount++;
        }
      }
      if (liveKeys.length >= MAX_STRUDEL_SOUNDMAP_ENTRIES || projectedCount > MAX_STRUDEL_SOUNDMAP_ENTRIES) {
        throw new _RangeError(`soundMap exceeds maximum ${MAX_STRUDEL_SOUNDMAP_ENTRIES} registered sounds.`);
      }
      const prevKeys = new _Set<string>(liveKeys);
      let invokePromise: Promise<unknown>;
      if (remoteResolved) {
        const resolved = remoteResolved;
        invokePromise = _ReflectApply(
          _PromiseThen,
          fetchBoundedRemoteJson(resolved.fetchUrl, MAX_REMOTE_SAMPLE_MAP_BYTES, {
            signal: callSignal,
            timeoutMs: opts.remoteFetchTimeoutMs,
            policy: urlPolicy,
            label: "samples()",
          }),
          [
            (parsed: unknown) => {
              if (typeof isStillValid === "function" && !isStillValid()) {
                return undefined;
              }
              if (!parsed || typeof parsed !== "object" || _ArrayIsArray(parsed)) {
                throw new _TypeError("samples() remote JSON must be a plain object.");
              }
              const currentKeys = snapshotSoundMapKeys(opts.getSoundMap);
              const currentKeySet = new _Set<string>(currentKeys);
              const parsedRec = parsed as Record<string, unknown>;
              const remoteExplicitBase =
                cleanBase ||
                (typeof parsedRec._base === "string" && parsedRec._base ? parsedRec._base : resolved.defaultBase);
              const { cleanMap } = sanitizeSampleMapObject(
                parsedRec,
                MAX_STRUDEL_SOUNDMAP_ENTRIES,
                0,
                remoteExplicitBase,
                urlPolicy,
              );
              let additions = 0;
              const mapKeys = _ObjectKeys(cleanMap);
              for (let i = 0; i < mapKeys.length; i++) {
                const mk = mapKeys[i];
                if (mk !== "_base" && !_ReflectApply(_SetHas, currentKeySet, [mk])) additions++;
              }
              if (currentKeys.length + additions > MAX_STRUDEL_SOUNDMAP_ENTRIES) {
                throw new _RangeError(`soundMap exceeds maximum ${MAX_STRUDEL_SOUNDMAP_ENTRIES} registered sounds.`);
              }
              const effectiveBase =
                cleanBase || (typeof cleanMap._base === "string" && cleanMap._base ? cleanMap._base : resolved.defaultBase);
              return _PromiseResolve(_ReflectApply(rawSamples, undefined, buildFwd(cleanMap, effectiveBase)));
            },
          ],
        ) as Promise<unknown>;
      } else {
        invokePromise = _ReflectApply(_PromiseThen, _PromiseResolve(), [
          () => _ReflectApply(rawSamples, undefined, buildFwd(fwdArg0, cleanBase)),
        ]) as Promise<unknown>;
      }
      return _ReflectApply(_PromiseThen, invokePromise, [
        (res: unknown) => {
          if (typeof isStillValid === "function" && !isStillValid()) {
            return undefined;
          }
          finalizeSoundMapAfterLoad(opts.getSoundMap, prevKeys, opts.hapOptions);
          return res;
        },
        (err: unknown) => {
          if (typeof isStillValid === "function" && !isStillValid()) {
            return undefined;
          }
          try {
            if (err instanceof _RangeError) {
              rollbackSoundMapKeys(opts.getSoundMap, prevKeys, opts.hapOptions);
            } else {
              finalizeSoundMapAfterLoad(opts.getSoundMap, prevKeys, opts.hapOptions);
            }
          } catch {
            /* preserve primary load error after trimming excess entries */
          }
          throw err;
        },
      ]) as Promise<unknown>;
    });
    return opts.trackPromise ? opts.trackPromise(pending, typeof isStillValid === "function" ? isStillValid : undefined) : pending;
  };
}

function sanitizeAliasName(raw: unknown, label: string): string {
  if (typeof raw !== "string" || !raw || raw.length > MAX_ALIAS_NAME_LENGTH) {
    throw new _TypeError(`aliasBank() ${label} must be a non-empty string (max ${MAX_ALIAS_NAME_LENGTH} chars).`);
  }
  const lower = _ReflectApply(_StringToLowerCase, raw, []) as string;
  if (_ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [lower]) || lower === "bytebeat") {
    throw new _TypeError(`aliasBank() ${label} "${raw}" is not allowed.`);
  }
  return lower;
}

function sanitizeAliasBankMap(
  rawMap: Record<string, unknown>,
  existingKeys: readonly string[],
): Record<string, string | string[]> {
  const bankKeys = _ObjectKeys(rawMap);
  if (bankKeys.length > MAX_STRUDEL_ALIAS_BANKS) {
    throw new _RangeError(`aliasBank() map exceeds maximum ${MAX_STRUDEL_ALIAS_BANKS} banks.`);
  }
  const cleanMap: Record<string, string | string[]> = {};
  let totalAliases = 0;
  for (let i = 0; i < bankKeys.length; i++) {
    const bk = bankKeys[i];
    if (_ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [bk])) continue;
    const cleanBank = sanitizeAliasName(bk, "bank");
    const rawTarget = rawMap[bk];
    if (typeof rawTarget === "string") {
      totalAliases++;
      if (totalAliases > MAX_STRUDEL_TOTAL_ALIASES) {
        throw new _RangeError(`aliasBank() exceeds maximum ${MAX_STRUDEL_TOTAL_ALIASES} total aliases.`);
      }
      cleanMap[cleanBank] = sanitizeAliasName(rawTarget, "alias");
    } else if (_ArrayIsArray(rawTarget)) {
      if (rawTarget.length > MAX_STRUDEL_ALIASES_PER_BANK) {
        throw new _RangeError(`aliasBank() exceeds maximum ${MAX_STRUDEL_ALIASES_PER_BANK} aliases per bank.`);
      }
      const cleanArr: string[] = [];
      for (let j = 0; j < rawTarget.length; j++) {
        totalAliases++;
        if (totalAliases > MAX_STRUDEL_TOTAL_ALIASES) {
          throw new _RangeError(`aliasBank() exceeds maximum ${MAX_STRUDEL_TOTAL_ALIASES} total aliases.`);
        }
        cleanArr[cleanArr.length] = sanitizeAliasName(rawTarget[j], "alias");
      }
      cleanMap[cleanBank] = cleanArr;
    } else {
      throw new _TypeError("aliasBank() alias value must be a string or array of strings.");
    }
  }

  // Estimate projected soundMap expansion before invoking Superdough's multiplier loop.
  if (existingKeys.length > 0) {
    let projectedAdditions = 0;
    for (let i = 0; i < existingKeys.length; i++) {
      const parts = _ReflectApply(_StringSplit, existingKeys[i], ["_"]) as string[];
      if (parts.length < 2 || !parts[1]) continue;
      const bank = parts[0];
      if (_ObjectHasOwn(cleanMap, bank)) {
        const target = cleanMap[bank];
        projectedAdditions += _ArrayIsArray(target) ? target.length : 1;
        if (existingKeys.length + projectedAdditions > MAX_STRUDEL_SOUNDMAP_ENTRIES) {
          throw new _RangeError(
            `aliasBank() would exceed maximum ${MAX_STRUDEL_SOUNDMAP_ENTRIES} registered sounds.`,
          );
        }
      }
    }
  }
  return cleanMap;
}

/**
 * Wrap Superdough's `aliasBank()` so untrusted code cannot multiply `soundMap`
 * into millions of entries or inject unsafe prototype keys (both inline and remote URL JSON).
 */
export function wrapStrudelAliasBank(
  rawAliasBank: (...args: unknown[]) => unknown,
  opts: StrudelLoaderWrapperOptions = {},
): (...args: unknown[]) => Promise<unknown> {
  return function aliasBank(...args: unknown[]): Promise<unknown> {
    if (opts.disableRemoteSamples) {
      throw new _TypeError("External sample banks are disabled on the web.");
    }
    const isStillValid = opts.beforeCall?.();
    const callSignal = opts.getSignal?.();
    if (args.length !== 1 && args.length !== 2) {
      throw new _Error(`aliasBank expects 1 or 2 arguments, received ${args.length}`);
    }
    const existingKeys = snapshotSoundMapKeys(opts.getSoundMap);
    if (existingKeys.length >= MAX_STRUDEL_SOUNDMAP_ENTRIES) {
      throw new _RangeError(`soundMap exceeds maximum ${MAX_STRUDEL_SOUNDMAP_ENTRIES} registered sounds.`);
    }

    const isRemoteUrl = args.length === 1 && typeof args[0] === "string";
    let remoteUrl = "";
    let cleanInlineMap: Record<string, string | string[]> | null = null;
    if (isRemoteUrl) {
      if (!args[0] || (args[0] as string).length > MAX_SAMPLE_URL_LENGTH) {
        throw new _RangeError(`aliasBank() URL exceeds ${MAX_SAMPLE_URL_LENGTH} characters.`);
      }
      const rawUrl = args[0] as string;
      if (_ReflectApply(_StringStartsWith, rawUrl, ["local:"])) {
        throw new _TypeError("aliasBank() local: URLs are disabled in untrusted audio sandboxes.");
      }
      if (!_URL) {
        throw new _Error("Remote aliasBank() loading is unavailable.");
      }
      let parsedAliasUrl: URL;
      const baseHref =
        opts.baseHref ?? (typeof location !== "undefined" && typeof location.href === "string" ? location.href : undefined);
      try {
        parsedAliasUrl = baseHref ? new _URL(rawUrl, baseHref) : new _URL(rawUrl);
      } catch {
        throw new _TypeError("aliasBank() URL is invalid.");
      }
      const aliasProto = _URLProtocolGet ? _String(_ReflectApply(_URLProtocolGet, parsedAliasUrl, [])) : parsedAliasUrl.protocol;
      if (aliasProto !== "https:" && aliasProto !== "http:") {
        throw new _TypeError(`aliasBank() URL scheme "${aliasProto}" is not allowed.`);
      }
      assertAllowedSameOriginAndNoCredentials(parsedAliasUrl, baseHref, opts.allowedSameOriginPrefix, "aliasBank()");
      remoteUrl = _URLHrefGet ? _String(_ReflectApply(_URLHrefGet, parsedAliasUrl, [])) : parsedAliasUrl.href;
    } else {
      let rawMap: Record<string, unknown>;
      if (args.length === 2) {
        const bank = sanitizeAliasName(args[0], "bank");
        rawMap = { [bank]: args[1] };
      } else if (args[0] && typeof args[0] === "object" && !_ArrayIsArray(args[0])) {
        rawMap = args[0] as Record<string, unknown>;
      } else {
        throw new _TypeError("aliasBank() expects a URL string, an alias map object, or (bank, alias).");
      }
      cleanInlineMap = sanitizeAliasBankMap(rawMap, existingKeys);
    }

    const pending = serializeSoundMapLoad(opts.getSoundMap, () => {
      if (typeof isStillValid === "function" && !isStillValid()) {
        return _PromiseResolve(undefined);
      }
      const liveKeys = snapshotSoundMapKeys(opts.getSoundMap);
      if (liveKeys.length >= MAX_STRUDEL_SOUNDMAP_ENTRIES) {
        throw new _RangeError(`soundMap exceeds maximum ${MAX_STRUDEL_SOUNDMAP_ENTRIES} registered sounds.`);
      }
      const prevKeys = new _Set<string>(liveKeys);
      let callPromise: Promise<unknown>;
      if (isRemoteUrl) {
        if (opts.fetchRemoteAliasJson) {
          callPromise = _ReflectApply(
            _PromiseThen,
            fetchBoundedRemoteJson(remoteUrl, MAX_REMOTE_ALIAS_JSON_BYTES, {
              signal: callSignal,
              timeoutMs: opts.remoteFetchTimeoutMs,
              policy: {
                baseHref:
                  opts.baseHref ??
                  (typeof location !== "undefined" && typeof location.href === "string" ? location.href : undefined),
                allowedSameOriginPrefix: opts.allowedSameOriginPrefix,
              },
              label: "aliasBank()",
            }),
            [
              (parsed: unknown) => {
                if (typeof isStillValid === "function" && !isStillValid()) {
                  return undefined;
                }
                if (!parsed || typeof parsed !== "object" || _ArrayIsArray(parsed)) {
                  throw new _TypeError("aliasBank() remote JSON must be a plain object.");
                }
                const currentKeys = snapshotSoundMapKeys(opts.getSoundMap);
                const cleanMap = sanitizeAliasBankMap(parsed as Record<string, unknown>, currentKeys);
                return _PromiseResolve(_ReflectApply(rawAliasBank, undefined, [cleanMap]));
              },
            ],
          ) as Promise<unknown>;
        } else {
          callPromise = _ReflectApply(_PromiseThen, _PromiseResolve(), [
            () => _ReflectApply(rawAliasBank, undefined, [remoteUrl]),
          ]) as Promise<unknown>;
        }
      } else {
        // Re-check projected expansion against the latest serialized soundMap state.
        const recheckedMap = sanitizeAliasBankMap(cleanInlineMap as Record<string, unknown>, liveKeys);
        callPromise = _ReflectApply(_PromiseThen, _PromiseResolve(), [
          () => _ReflectApply(rawAliasBank, undefined, [recheckedMap]),
        ]) as Promise<unknown>;
      }
      return _ReflectApply(_PromiseThen, callPromise, [
        (res: unknown) => {
          if (typeof isStillValid === "function" && !isStillValid()) {
            return undefined;
          }
          finalizeSoundMapAfterLoad(opts.getSoundMap, prevKeys, opts.hapOptions);
          return res;
        },
        (err: unknown) => {
          if (typeof isStillValid === "function" && !isStillValid()) {
            return undefined;
          }
          try {
            if (err instanceof _RangeError) {
              rollbackSoundMapKeys(opts.getSoundMap, prevKeys, opts.hapOptions);
            } else {
              finalizeSoundMapAfterLoad(opts.getSoundMap, prevKeys, opts.hapOptions);
            }
          } catch {
            /* preserve primary load error after trimming excess entries */
          }
          throw err;
        },
      ]) as Promise<unknown>;
    });
    return opts.trackPromise ? opts.trackPromise(pending, typeof isStillValid === "function" ? isStillValid : undefined) : pending;
  };
}

export const MAX_STRUDEL_ADJUST_LENGTH_SECONDS = 20;
const MAX_STRUDEL_ADJUST_LENGTH_CHANNELS = 32;
const MAX_STRUDEL_ADJUST_LENGTH_SAMPLES = 32_000_000;
const MIN_STRUDEL_ADJUST_SAMPLE_RATE = 3000;
const MAX_STRUDEL_ADJUST_SAMPLE_RATE = 768_000;

export interface GuardSuperdoughAdjustLengthOptions {
  /** Global object holding `BaseAudioContext` / `AudioBuffer` (defaults to `globalThis`). */
  target?: Record<string, unknown>;
  /** Maximum IR duration in seconds (defaults to `MAX_STRUDEL_ADJUST_LENGTH_SECONDS`). */
  maxSeconds?: number;
}

/**
 * Guard Superdough's `BaseAudioContext.prototype.adjustLength` before
 * `lockWebAudioPrototypes()` seals it:
 * - Brand-checks `buffer` against `AudioBuffer.prototype` getters (rejecting forged
 *   plain objects with huge fake `sampleRate` passed directly or via `createReverb(..., ir)`)
 * - Clamps `duration` to `min(maxSeconds, buffer.length / buffer.sampleRate)` so
 *   `newLength = buffer.sampleRate * duration` cannot trigger multi-billion-iteration
 *   synchronous CPU hangs or out-of-bounds loops
 * - Normalizes `speed` and `offsetAmount` to bounded finite numbers
 *
 * Idempotent and safe to call multiple times.
 */
export function guardSuperdoughAdjustLength(opts: GuardSuperdoughAdjustLengthOptions = {}): void {
  const target = opts.target ?? (globalThis as Record<string, unknown>);
  const maxSeconds =
    typeof opts.maxSeconds === "number" && _isFinite(opts.maxSeconds) && opts.maxSeconds > 0
      ? opts.maxSeconds
      : MAX_STRUDEL_ADJUST_LENGTH_SECONDS;
  const baseAcCtor = target.BaseAudioContext as { prototype?: Record<string, unknown> } | undefined;
  const proto = baseAcCtor?.prototype;
  if (!proto || typeof proto !== "object") return;
  const desc = _ObjectGetOwnPropertyDescriptor(proto, "adjustLength");
  if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
  const origAdjustLength = desc.value as (
    this: unknown,
    duration: unknown,
    buffer: unknown,
    speed?: unknown,
    offsetAmount?: unknown,
  ) => unknown;

  const audioBufCtor = target.AudioBuffer as { prototype?: object } | undefined;
  const audioBufProto = audioBufCtor?.prototype;
  const srGet = audioBufProto ? _ObjectGetOwnPropertyDescriptor(audioBufProto, "sampleRate")?.get : undefined;
  const lenGet = audioBufProto ? _ObjectGetOwnPropertyDescriptor(audioBufProto, "length")?.get : undefined;
  const chGet = audioBufProto ? _ObjectGetOwnPropertyDescriptor(audioBufProto, "numberOfChannels")?.get : undefined;

  _ObjectDefineProperty(proto, "adjustLength", {
    configurable: false,
    writable: false,
    enumerable: desc.enumerable ?? true,
    value(this: unknown, duration: unknown, buffer: unknown, speed?: unknown, offsetAmount?: unknown) {
      if (!buffer || typeof buffer !== "object") {
        throw new _TypeError("BaseAudioContext.adjustLength requires an AudioBuffer.");
      }
      const sr = srGet
        ? _Number(_ReflectApply(srGet, buffer, []))
        : _Number((buffer as { sampleRate?: unknown }).sampleRate);
      const len = lenGet
        ? _Number(_ReflectApply(lenGet, buffer, []))
        : _Number((buffer as { length?: unknown }).length);
      const ch = chGet
        ? _Number(_ReflectApply(chGet, buffer, []))
        : _Number((buffer as { numberOfChannels?: unknown }).numberOfChannels);
      if (
        !_isFinite(sr) ||
        sr < MIN_STRUDEL_ADJUST_SAMPLE_RATE ||
        sr > MAX_STRUDEL_ADJUST_SAMPLE_RATE ||
        !_isFinite(len) ||
        len < 1 ||
        len > MAX_STRUDEL_ADJUST_LENGTH_SAMPLES ||
        !_isFinite(ch) ||
        ch < 1 ||
        ch > MAX_STRUDEL_ADJUST_LENGTH_CHANNELS
      ) {
        throw new _RangeError("BaseAudioContext.adjustLength buffer dimensions exceed safety limits.");
      }
      const maxDur = _MathMin(maxSeconds, len / sr);
      const safeDuration =
        duration === undefined
          ? _MathMin(2, maxDur)
          : clampFinite(duration, 0, maxDur, _MathMin(2, maxDur));
      const rawSpeed = speed === undefined ? 1 : _Number(speed);
      const safeSpeed = _isFinite(rawSpeed) && rawSpeed !== 0 ? clampFinite(rawSpeed, -16, 16, 1) : 1;
      const safeOffset = offsetAmount === undefined ? 0 : clampFinite(offsetAmount, 0, 1, 0);
      return _ReflectApply(origAdjustLength, this, [safeDuration, buffer, safeSpeed, safeOffset]);
    },
  });
}

const SANDBOX_LOCKED_BUILTINS: readonly string[] = [
  "Object",
  "Array",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "WeakRef",
  "Promise",
  "Function",
  "Reflect",
  "Proxy",
  "Iterator",
  "Atomics",
  "String",
  "Number",
  "Boolean",
  "Symbol",
  "BigInt",
  "RegExp",
  "Math",
  "JSON",
  "Date",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "URIError",
  "EvalError",
  "AggregateError",
  "SuppressedError",
  "DisposableStack",
  "AsyncDisposableStack",
  "ArrayBuffer",
  "DataView",
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float16Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
  "Response",
  "Request",
  "Headers",
  "FormData",
  "URL",
  "URLSearchParams",
  "URLPattern",
  "XMLHttpRequest",
  "XMLHttpRequestEventTarget",
  "XMLHttpRequestUpload",
  "Blob",
  "File",
  "FontFaceSet",
  "FontFace",
  "TextDecoder",
  "TextEncoder",
  "TextEncoderStream",
  "TextDecoderStream",
  "ReadableStream",
  "ReadableStreamDefaultReader",
  "ReadableStreamBYOBReader",
  "WritableStream",
  "WritableStreamDefaultWriter",
  "TransformStream",
  "ByteLengthQueuingStrategy",
  "CountQueuingStrategy",
  "AbortController",
  "AbortSignal",
  "DOMException",
  "Event",
  "MessageEvent",
  "CustomEvent",
  "ErrorEvent",
  "PromiseRejectionEvent",
  "MouseEvent",
  "KeyboardEvent",
  "PointerEvent",
  "UIEvent",
  "ProgressEvent",
  "SecurityPolicyViolationEvent",
  "HashChangeEvent",
  "PopStateEvent",
  "FocusEvent",
  "InputEvent",
  "PageTransitionEvent",
  "Window",
  "Location",
  "OffscreenCanvas",
  "CanvasRenderingContext2D",
  "OffscreenCanvasRenderingContext2D",
  "Path2D",
  "CanvasGradient",
  "CanvasPattern",
  "ImageData",
  "ImageBitmap",
  "DOMMatrix",
  "DOMMatrixReadOnly",
  "DOMPoint",
  "DOMPointReadOnly",
  "DOMRect",
  "DOMRectReadOnly",
  "DOMQuad",
  "CSSStyleSheet",
  "CSSStyleDeclaration",
  "CSSStyleProperties",
  "CSSRule",
  "CSSStyleRule",
  "CSSRuleList",
  "MediaList",
  "StyleSheet",
  "MediaQueryList",
  "StylePropertyMap",
  "StylePropertyMapReadOnly",
  "StyleSheetList",
  "Selection",
  "Range",
  "AbstractRange",
  "StaticRange",
  "DOMImplementation",
  "DOMStringMap",
  "AnimationTimeline",
  "DocumentTimeline",
  "Crypto",
  "NamedNodeMap",
  "Attr",
  "NodeList",
  "HTMLCollection",
  "HTMLAllCollection",
  "DOMTokenList",
  "Node",
  "DocumentFragment",
  "ShadowRoot",
  "CharacterData",
  "Text",
  "Comment",
  "DocumentType",
  "Element",
  "HTMLElement",
  "SVGElement",
  "Document",
  "HTMLDocument",
  "HTMLHtmlElement",
  "HTMLHeadElement",
  "HTMLBodyElement",
  "HTMLCanvasElement",
  "HTMLStyleElement",
  "HTMLImageElement",
  "HTMLMediaElement",
  "HTMLVideoElement",
  "HTMLAudioElement",
  "HTMLAnchorElement",
  "HTMLTemplateElement",
  "HTMLMetaElement",
  "HTMLBaseElement",
  "ScreenOrientation",
  "NetworkInformation",
  "Navigator",
  "Screen",
  "History",
  "VisualViewport",
  "Performance",
  "BarProp",
  "External",
  "StyleMedia",
  "PluginArray",
  "MimeTypeArray",
  "UserActivation",
  "Scheduling",
  "EventCounts",
];

const ERROR_BUILTIN_NAMES = new _Set<string>([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "URIError",
  "EvalError",
  "AggregateError",
  "SuppressedError",
  "DOMException",
]);

const OBJECT_PROTO_OVERRIDE_SAFE_KEYS = new _Set<PropertyKey>([
  "constructor",
  "toString",
  "valueOf",
  "toLocaleString",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
]);

const ERROR_PROTO_OVERRIDE_SAFE_KEYS = new _Set<PropertyKey>([
  "constructor",
  "name",
  "message",
  // stack is an accessor on V8; lock it directly via lockBuiltinDescriptor.
  "toString",
  "valueOf",
  "toLocaleString",
]);

const SUBPROTO_OVERRIDE_SAFE_KEYS = new _Set<PropertyKey>([
  "constructor",
  "toString",
  "valueOf",
  "toLocaleString",
]);

function lockBuiltinDescriptor(
  target: object,
  key: PropertyKey,
  opts?: { sealFunctions?: boolean; skipProtos?: Set<object> },
): void {
  const desc = _ObjectGetOwnPropertyDescriptor(target, key);
  if (!desc) return;
  if (opts?.sealFunctions !== false) {
    if ("value" in desc && typeof desc.value === "function") sealFunctionObject(desc.value, sealedFunctionsSeen, opts?.skipProtos);
    if (typeof desc.get === "function") sealFunctionObject(desc.get, sealedFunctionsSeen, opts?.skipProtos);
    if (typeof desc.set === "function") sealFunctionObject(desc.set, sealedFunctionsSeen, opts?.skipProtos);
  }
  if (
    _SymbolUnscopables !== undefined &&
    key === _SymbolUnscopables &&
    "value" in desc &&
    desc.value &&
    typeof desc.value === "object"
  ) {
    const unscopables = desc.value as object;
    const uKeys = _ReflectOwnKeys(unscopables);
    for (let ui = 0; ui < uKeys.length; ui++) {
      lockBuiltinDescriptor(unscopables, uKeys[ui], opts);
    }
    try {
      if (_ObjectIsExtensible(unscopables)) _ObjectPreventExtensions(unscopables);
    } catch {
      /* ignore */
    }
  }
  if (desc.configurable === false) return;
  if ("value" in desc) {
    _ObjectDefineProperty(target, key, {
      value: desc.value,
      writable: false,
      configurable: false,
      enumerable: desc.enumerable ?? false,
    });
  } else {
    _ObjectDefineProperty(target, key, {
      get: desc.get,
      set: desc.set,
      configurable: false,
      enumerable: desc.enumerable ?? false,
    });
  }
}

function lockOverrideSafeDescriptor(proto: object, key: PropertyKey, lockedProtos: Set<object>): void {
  const desc = _ObjectGetOwnPropertyDescriptor(proto, key);
  if (!desc) return;
  if ("value" in desc && typeof desc.value === "function") sealFunctionObject(desc.value, sealedFunctionsSeen, lockedProtos);
  if (typeof desc.get === "function") sealFunctionObject(desc.get, sealedFunctionsSeen, lockedProtos);
  if (typeof desc.set === "function") sealFunctionObject(desc.set, sealedFunctionsSeen, lockedProtos);
  if (desc.configurable === false) return;
  if (!("value" in desc)) {
    lockBuiltinDescriptor(proto, key, { skipProtos: lockedProtos });
    return;
  }
  const orig = desc.value;
  const getter = () => orig;
  const setter = function (this: unknown, value: unknown) {
    if (
      this === null ||
      (typeof this !== "object" && typeof this !== "function") ||
      _ReflectApply(_SetHas, lockedProtos, [this])
    ) {
      throw new _TypeError(`Cannot assign to read-only property '${_String(key)}'.`);
    }
    _ObjectDefineProperty(this, key, {
      value,
      writable: true,
      configurable: true,
      enumerable: true,
    });
  };
  sealFunctionObject(getter);
  sealFunctionObject(setter);
  _ObjectDefineProperty(proto, key, {
    configurable: false,
    enumerable: desc.enumerable ?? false,
    get: getter,
    set: setter,
  });
}

export interface LockSandboxBuiltinsOptions {
  /** Global object to lock down (defaults to `globalThis`; overrideable for isolated unit tests). */
  target?: Record<string, unknown>;
  /** Set false in synthetic unit-test harnesses without real Array/Map/Set iterators. */
  includeIterators?: boolean;
}

/**
 * Seal core JavaScript built-in constructors, prototypes, and collection iterator
 * prototypes in untrusted Strudel sandboxes (`strudel/main.ts`, `cli/render-page/main.ts`):
 * - Prevents `WeakRef` replacement (desktop Strudel frame) and `WeakRef.prototype.deref`
 *   hooking from stealing live host `soundHandle`s, `AudioNode`s, or `AudioContext`s
 * - Makes `Object.prototype` non-extensible and non-configurable (using override-safe
 *   accessors for `toString`/`valueOf`/`constructor`/etc. so ordinary `obj.toString = fn`
 *   continues to work without triggering the JS override mistake), closing all
 *   `Object.prototype` getter/property-pollution leaks in Superdough's plain-object
 *   maps (`audioController.nodes`/`buses`, `modulators`, `applyFM`, `vowelFormant`)
 * - Locks `Array`, `Map`, `Set`, `WeakMap`, `WeakSet`, `Promise`, `Function`, `Reflect`,
 *   `Proxy` constructors (including `Symbol.species` and static methods), their prototypes,
 *   and `Array`/`Map`/`Set` iterator prototypes so Superdough's internal method calls on
 *   live `AudioNode`/`Orbit`/`WeakRef` collections cannot be intercepted
 *
 * Idempotent and safe to call multiple times.
 */
export function lockSandboxBuiltins(opts: LockSandboxBuiltinsOptions = {}): void {
  const target = opts.target ?? (globalThis as Record<string, unknown>);
  const objectCtor = target.Object as { prototype?: object } | undefined;
  const objectProto = objectCtor?.prototype && typeof objectCtor.prototype === "object" ? objectCtor.prototype : null;
  const arrayCtor = target.Array as (new () => { values?: () => unknown }) & { prototype?: object } | undefined;
  const arrayProto = arrayCtor?.prototype && typeof arrayCtor.prototype === "object" ? arrayCtor.prototype : null;
  const functionCtor = target.Function as { prototype?: object } | undefined;
  const functionProto =
    functionCtor?.prototype && (typeof functionCtor.prototype === "function" || typeof functionCtor.prototype === "object")
      ? (functionCtor.prototype as object)
      : null;

  const lockedProtos = new _Set<object>();
  const errorProtos = new _Set<object>();
  const addProtoChain = (start: unknown) => {
    let cur = start;
    while (cur && (typeof cur === "object" || typeof cur === "function")) {
      if (_ReflectApply(_SetHas, lockedProtos, [cur])) break;
      _ReflectApply(_SetAdd, lockedProtos, [cur as object]);
      if (cur === objectProto) break;
      cur = _ObjectGetPrototypeOf(cur);
    }
  };

  if (objectProto) _ReflectApply(_SetAdd, lockedProtos, [objectProto]);
  // Also seal `target`'s own prototype chain (e.g. `Window.prototype` -> `WindowProperties` ->
  // `EventTarget.prototype`) so untrusted code cannot define persistent getters/setters on
  // `Window.prototype` that bypass `scrubUntrustedGlobals()` and `installGlobalDefineGuard()`.
  const targetProto = _ObjectGetPrototypeOf(target);
  if (targetProto && targetProto !== objectProto) {
    addProtoChain(targetProto);
  }

  const ctorsToSeal = new _Set<object>();
  const addCtor = (ctor: object) => {
    if (!_ReflectApply(_SetHas, ctorsToSeal, [ctor])) {
      _ReflectApply(_SetAdd, ctorsToSeal, [ctor]);
    }
  };
  for (let i = 0; i < SANDBOX_LOCKED_BUILTINS.length; i++) {
    const name = SANDBOX_LOCKED_BUILTINS[i];
    const val = target[name];
    if (val == null || (typeof val !== "function" && typeof val !== "object")) continue;
    lockBuiltinDescriptor(target, name, { sealFunctions: false });
    addCtor(val as object);
    // Seal shared intrinsic parent constructors such as %TypedArray% (prototype of Uint8Array).
    const ctorParent = _ObjectGetPrototypeOf(val);
    if (
      ctorParent &&
      typeof ctorParent === "function" &&
      ctorParent !== functionProto &&
      ctorParent !== objectProto
    ) {
      addCtor(ctorParent);
    }
    const proto = (val as { prototype?: unknown }).prototype;
    if (proto && (typeof proto === "object" || typeof proto === "function")) {
      addProtoChain(proto);
      if (_ReflectApply(_SetHas, ERROR_BUILTIN_NAMES, [name])) {
        _ReflectApply(_SetAdd, errorProtos, [proto as object]);
      }
    }
  }

  // Dynamically sweep remaining PascalCase / `webkit*` platform constructors and namespace objects
  // exposed on `target` (e.g. `HTMLDivElement`, `NodeFilter`, `GPUBufferUsage`, `GPUColorWrite`,
  // `GPUMapMode`, `GPUShaderStage`, `GPUTextureUsage`, `Temporal`, etc.) using own data descriptors
  // (never invoking getters) so unenumerated Chromium Web API constructors, prototypes, and
  // constant/namespace objects cannot retain non-configurable cross-epoch expandos.
  const allOwnNames = _ObjectGetOwnPropertyNames(target);
  for (let i = 0; i < allOwnNames.length; i++) {
    const name = allOwnNames[i];
    if (!name) continue;
    const first = name[0];
    const isPlatformCtorName =
      (first >= "A" && first <= "Z") || (_ReflectApply(_StringStartsWith, name, ["webkit"]) as boolean);
    if (!isPlatformCtorName) continue;
    const desc = _ObjectGetOwnPropertyDescriptor(target, name);
    if (!desc || !("value" in desc) || desc.value == null) continue;
    if (typeof desc.value === "object") {
      const nsObj = desc.value as object;
      if (nsObj !== target && nsObj !== objectProto) {
        lockBuiltinDescriptor(target, name, { sealFunctions: false });
        addCtor(nsObj);
        const nsProto = _ObjectGetPrototypeOf(nsObj);
        if (nsProto && nsProto !== objectProto) addProtoChain(nsProto);
      }
      continue;
    }
    if (typeof desc.value !== "function") continue;
    const val = desc.value as object;
    addCtor(val);
    let ctorParent = _ObjectGetPrototypeOf(val);
    let ctorDepth = 0;
    while (
      ctorParent &&
      typeof ctorParent === "function" &&
      ctorParent !== functionProto &&
      ctorParent !== objectProto &&
      ++ctorDepth <= 32
    ) {
      addCtor(ctorParent);
      ctorParent = _ObjectGetPrototypeOf(ctorParent);
    }
    const protoDesc = _ObjectGetOwnPropertyDescriptor(val, "prototype");
    if (
      protoDesc &&
      "value" in protoDesc &&
      protoDesc.value &&
      (typeof protoDesc.value === "object" || typeof protoDesc.value === "function")
    ) {
      addProtoChain(protoDesc.value);
    }
  }

  // Seal native JS error intrinsics captured at module load (and probe native `%SyntaxError%` in
  // foreign/VM targets) so libraries like `@strudel/mini` that overwrite `globalThis.SyntaxError`
  // with Peggy's parser `SyntaxError` before `lockSandboxBuiltins()` cannot leave native
  // `%SyntaxError%` and `%SyntaxError.prototype%` unsealed and extensible.
  const sealNativeErrorCtor = (errCtor: unknown) => {
    if (typeof errCtor !== "function") return;
    addCtor(errCtor);
    const errProto = (errCtor as { prototype?: unknown }).prototype;
    if (errProto && typeof errProto === "object") {
      addProtoChain(errProto);
      _ReflectApply(_SetAdd, errorProtos, [errProto]);
    }
  };
  if (target === (globalThis as Record<string, unknown>)) {
    for (const nativeErr of [
      _Error,
      _TypeError,
      _RangeError,
      _SyntaxError,
      _ReferenceError,
      _URIError,
      _EvalError,
      _AggregateError,
    ]) {
      sealNativeErrorCtor(nativeErr);
    }
  } else {
    try {
      const jsonParse = (target.JSON as { parse?: (s: string) => unknown } | undefined)?.parse;
      if (typeof jsonParse === "function") {
        _ReflectApply(jsonParse, target.JSON, ["{"]);
      }
    } catch (err) {
      if (err && typeof err === "object") {
        const synProto = _ObjectGetPrototypeOf(err);
        if (synProto && typeof synProto === "object" && synProto !== objectProto) {
          addProtoChain(synProto);
          _ReflectApply(_SetAdd, errorProtos, [synProto]);
          const synCtor = (synProto as { constructor?: unknown }).constructor;
          if (typeof synCtor === "function" && synCtor !== objectCtor) addCtor(synCtor);
        }
      }
    }
  }

  // Seal non-global async/generator function & iterator intrinsics (`AsyncFunction`,
  // `GeneratorFunction`, `AsyncGeneratorFunction`, `Generator.prototype`, `AsyncGenerator.prototype`)
  // so untrusted code in reused sandboxes cannot hijack `tslib.__awaiter` or async/generator control flow.
  const sealFnIntrinsic = (sampleFn: unknown, isGenerator: boolean) => {
    if (typeof sampleFn !== "function") return;
    const fnProto = _ObjectGetPrototypeOf(sampleFn) as (object & { constructor?: unknown; prototype?: unknown }) | null;
    if (fnProto && (typeof fnProto === "object" || typeof fnProto === "function")) {
      addProtoChain(fnProto);
      if (typeof fnProto.constructor === "function") addCtor(fnProto.constructor);
      if (fnProto.prototype && typeof fnProto.prototype === "object") {
        addProtoChain(fnProto.prototype);
      }
    }
    if (isGenerator) {
      try {
        const genInstance = _ReflectApply(sampleFn as () => unknown, undefined, []);
        if (genInstance && typeof genInstance === "object") {
          addProtoChain(_ObjectGetPrototypeOf(genInstance));
        }
      } catch {
        /* ignore */
      }
    }
  };
  if (target === (globalThis as Record<string, unknown>)) {
    sealFnIntrinsic(async () => {}, false);
    sealFnIntrinsic(function* () {}, true);
    sealFnIntrinsic(async function* () {}, true);
  } else if (typeof functionCtor === "function" && opts.includeIterators !== false) {
    try {
      const probe = new (functionCtor as unknown as new (body: string) => () => [unknown, unknown, unknown])(
        "return [async () => {}, function* () {}, async function* () {}];",
      )();
      if (_ArrayIsArray(probe)) {
        sealFnIntrinsic(probe[0], false);
        sealFnIntrinsic(probe[1], true);
        sealFnIntrinsic(probe[2], true);
      }
    } catch {
      /* ignore non-constructible Function mock */
    }
  }

  if (opts.includeIterators !== false) {
    const mapCtor = target.Map as (new () => { entries?: () => unknown }) | undefined;
    const setCtor = target.Set as (new () => { values?: () => unknown }) | undefined;
    const sampleIters: unknown[] = [];
    try {
      if (typeof arrayCtor === "function") {
        const a = new arrayCtor();
        if (typeof a?.values === "function") sampleIters[sampleIters.length] = a.values();
      }
    } catch {
      /* ignore non-constructible mock */
    }
    try {
      if (typeof mapCtor === "function") {
        const m = new mapCtor();
        if (typeof m?.entries === "function") sampleIters[sampleIters.length] = m.entries();
      }
    } catch {
      /* ignore non-constructible mock */
    }
    try {
      if (typeof setCtor === "function") {
        const s = new setCtor();
        if (typeof s?.values === "function") sampleIters[sampleIters.length] = s.values();
      }
    } catch {
      /* ignore non-constructible mock */
    }
    try {
      const strCtor = target.String as { prototype?: Record<PropertyKey, unknown> } | undefined;
      const strIterFn = strCtor?.prototype?.[_SymbolIterator];
      if (typeof strIterFn === "function") {
        sampleIters[sampleIters.length] = _ReflectApply(strIterFn as () => unknown, "", []);
      }
      const matchAllFn = strCtor?.prototype?.matchAll;
      const reCtor = target.RegExp as (new (p: string, f: string) => RegExp) | undefined;
      if (typeof matchAllFn === "function" && typeof reCtor === "function") {
        sampleIters[sampleIters.length] = _ReflectApply(matchAllFn as (re: RegExp) => unknown, "", [new reCtor("a", "g")]);
      }
    } catch {
      /* ignore non-iterable mock */
    }
    try {
      if (typeof arrayCtor === "function") {
        const arrInst = new arrayCtor();
        if (typeof arrInst?.values === "function") {
          const arrIter = arrInst.values() as { map?: (fn: (x: unknown) => unknown) => unknown };
          if (arrIter && typeof arrIter.map === "function") {
            sampleIters[sampleIters.length] = arrIter.map((x) => x);
          }
        }
      }
    } catch {
      /* ignore if Iterator helpers are unavailable */
    }
    try {
      const iterCtor = target.Iterator as { from?: (o: unknown) => unknown } | undefined;
      if (iterCtor && typeof iterCtor.from === "function") {
        sampleIters[sampleIters.length] = iterCtor.from({ next: () => ({ done: true, value: undefined }) });
      }
    } catch {
      /* ignore if Iterator.from is unavailable */
    }
    try {
      const rsCtor = target.ReadableStream as (new () => { values?: () => unknown }) | undefined;
      if (typeof rsCtor === "function") {
        const rs = new rsCtor();
        if (typeof rs?.values === "function") sampleIters[sampleIters.length] = rs.values();
      }
    } catch {
      /* ignore non-constructible or stopped-epoch ReadableStream */
    }
    // Probe distinct WebIDL iterable / maplike / setlike iterator prototypes
    // (URLSearchParams, Headers, FormData, FontFaceSet, StylePropertyMapReadOnly, EventCounts,
    // HighlightRegistry, NodeList, DOMTokenList) so untrusted code cannot plant persistent
    // cross-epoch expandos or hijack `.next` on WebIDL iterator prototypes.
    for (const webIdlIterCtorName of ["URLSearchParams", "Headers", "FormData", "Highlight"] as const) {
      try {
        const Ctor = target[webIdlIterCtorName] as (new () => { entries?: () => unknown }) | undefined;
        if (typeof Ctor === "function") {
          const inst = new Ctor();
          if (typeof inst?.entries === "function") sampleIters[sampleIters.length] = inst.entries();
        }
      } catch {
        /* ignore unavailable or non-constructible WebIDL iterable */
      }
    }
    // Probe CSS Typed OM WebIDL iterable interfaces (`CSSUnparsedValue`, `CSSTransformValue`,
    // `CSSNumericArray`) so their iterator prototypes are sealed even if a browser engine uses
    // dedicated per-interface iterator prototypes rather than `%ArrayIteratorPrototype%`.
    try {
      const CSSUnparsedCtor = target.CSSUnparsedValue as (new (members: unknown[]) => { entries?: () => unknown }) | undefined;
      if (typeof CSSUnparsedCtor === "function") {
        const inst = new CSSUnparsedCtor([]);
        if (typeof inst?.entries === "function") sampleIters[sampleIters.length] = inst.entries();
      }
    } catch { /* ignore */ }
    try {
      const cssNs = target.CSS as { px?: (v: number) => unknown } | undefined;
      const CSSTranslateCtor = target.CSSTranslate as (new (x: unknown, y: unknown) => unknown) | undefined;
      const CSSTransformCtor = target.CSSTransformValue as (new (transforms: unknown[]) => { entries?: () => unknown }) | undefined;
      if (typeof cssNs?.px === "function" && typeof CSSTranslateCtor === "function" && typeof CSSTransformCtor === "function") {
        const inst = new CSSTransformCtor([new CSSTranslateCtor(cssNs.px(0), cssNs.px(0))]);
        if (typeof inst?.entries === "function") sampleIters[sampleIters.length] = inst.entries();
      }
    } catch { /* ignore */ }
    try {
      const cssNs = target.CSS as { px?: (v: number) => unknown } | undefined;
      const CSSMathSumCtor = target.CSSMathSum as (new (...args: unknown[]) => { values?: { entries?: () => unknown } }) | undefined;
      if (typeof cssNs?.px === "function" && typeof CSSMathSumCtor === "function") {
        const inst = new CSSMathSumCtor(cssNs.px(0));
        if (typeof inst?.values?.entries === "function") sampleIters[sampleIters.length] = inst.values.entries();
      }
    } catch { /* ignore */ }
    // Probe `[LegacyNoInterfaceObject]` `CSSFontFeatureValuesMap` and its WebIDL maplike
    // iterator prototype via a throwaway `CSSStyleSheet` so untrusted code cannot plant
    // persistent cross-epoch expandos or hijack map/iterator methods.
    try {
      const CSSStyleSheetCtor = target.CSSStyleSheet as
        | (new () => {
            replaceSync?: (text: string) => void;
            cssRules?: { [i: number]: { styleset?: { entries?: () => unknown } } };
          })
        | undefined;
      if (typeof CSSStyleSheetCtor === "function") {
        const sheet = new CSSStyleSheetCtor();
        if (typeof sheet?.replaceSync === "function") {
          sheet.replaceSync("@font-feature-values _ { @styleset { a: 1; } }");
          const map = sheet.cssRules?.[0]?.styleset;
          if (map && typeof map === "object") {
            addProtoChain(_ObjectGetPrototypeOf(map));
            if (typeof map.entries === "function") sampleIters[sampleIters.length] = map.entries();
          }
        }
      }
    } catch { /* ignore */ }
    try {
      const docRec = target.document as {
        fonts?: { entries?: () => unknown };
        childNodes?: { entries?: () => unknown };
        documentElement?: {
          classList?: { entries?: () => unknown };
          attributeStyleMap?: { entries?: () => unknown };
          computedStyleMap?: () => { entries?: () => unknown };
        };
      } | undefined;
      if (docRec && typeof docRec === "object") {
        try {
          if (typeof docRec.fonts?.entries === "function") sampleIters[sampleIters.length] = docRec.fonts.entries();
        } catch { /* ignore */ }
        try {
          if (typeof docRec.childNodes?.entries === "function") sampleIters[sampleIters.length] = docRec.childNodes.entries();
        } catch { /* ignore */ }
        const docEl = docRec.documentElement;
        if (docEl && typeof docEl === "object") {
          try {
            if (typeof docEl.classList?.entries === "function") sampleIters[sampleIters.length] = docEl.classList.entries();
          } catch { /* ignore */ }
          try {
            if (typeof docEl.attributeStyleMap?.entries === "function") {
              sampleIters[sampleIters.length] = docEl.attributeStyleMap.entries();
            }
          } catch { /* ignore */ }
          try {
            const csm = typeof docEl.computedStyleMap === "function" ? docEl.computedStyleMap() : null;
            if (typeof csm?.entries === "function") sampleIters[sampleIters.length] = csm.entries();
          } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
    try {
      const perfRec = target.performance as { eventCounts?: { entries?: () => unknown } } | undefined;
      if (typeof perfRec?.eventCounts?.entries === "function") {
        sampleIters[sampleIters.length] = perfRec.eventCounts.entries();
      }
    } catch { /* ignore */ }
    try {
      const cssRec = target.CSS as { highlights?: { entries?: () => unknown } } | undefined;
      if (typeof cssRec?.highlights?.entries === "function") {
        sampleIters[sampleIters.length] = cssRec.highlights.entries();
      }
    } catch { /* ignore */ }
    for (let i = 0; i < sampleIters.length; i++) {
      const iter = sampleIters[i];
      if (iter && typeof iter === "object") {
        addProtoChain(_ObjectGetPrototypeOf(iter));
      }
    }
  }

  // Ensure Object.prototype.then and Array.prototype.then are locked undefined before preventing extensions.
  // Use an override-safe accessor so assigning `obj.then = ...` on ordinary objects/functions (e.g. regl's
  // internal codegen) works in strict mode while prototype pollution (`Object.prototype.then = ...`) throws.
  for (const p of [objectProto, arrayProto]) {
    if (!p) continue;
    const thenDesc = _ObjectGetOwnPropertyDescriptor(p, "then");
    if ((!thenDesc && _ObjectIsExtensible(p)) || (thenDesc && thenDesc.configurable !== false)) {
      const thenGetter = () => undefined;
      const thenSetter = function (this: unknown, value: unknown) {
        if (
          this === null ||
          (typeof this !== "object" && typeof this !== "function") ||
          _ReflectApply(_SetHas, lockedProtos, [this])
        ) {
          throw new _TypeError("Cannot assign to read-only property 'then'.");
        }
        _ObjectDefineProperty(this, "then", {
          value,
          writable: true,
          configurable: true,
          enumerable: true,
        });
      };
      sealFunctionObject(thenGetter);
      sealFunctionObject(thenSetter);
      _ObjectDefineProperty(p, "then", {
        configurable: false,
        enumerable: false,
        get: thenGetter,
        set: thenSetter,
      });
    }
  }

  for (const proto of lockedProtos) {
    const overrideSafe =
      proto === objectProto
        ? OBJECT_PROTO_OVERRIDE_SAFE_KEYS
        : _ReflectApply(_SetHas, errorProtos, [proto])
          ? ERROR_PROTO_OVERRIDE_SAFE_KEYS
          : SUBPROTO_OVERRIDE_SAFE_KEYS;
    const keys = _ReflectOwnKeys(proto);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      try {
        if (overrideSafe && _ReflectApply(_SetHas, overrideSafe, [k])) {
          lockOverrideSafeDescriptor(proto, k, lockedProtos);
        } else {
          lockBuiltinDescriptor(proto, k, { skipProtos: lockedProtos });
        }
      } catch (error) {
        // WebKit refuses every property definition on `WindowProperties`, for untrusted code too,
        // so there is nothing to lock. Anything else that cannot be locked still stops the sandbox.
        if (_ObjectGetOwnPropertyDescriptor(proto, Symbol.toStringTag)?.value !== "WindowProperties") throw error;
      }
    }
    try {
      if (_ObjectIsExtensible(proto)) _ObjectPreventExtensions(proto);
    } catch {
      /* ignore exotic host prototypes (e.g. WindowProperties) that disallow preventExtensions */
    }
  }

  // Lock global `fetch`, browser scheduler/clock globals, and global JS coercion/encoding helpers
  // non-writable/non-configurable so untrusted code in persistent desktop frames cannot hijack
  // subsequent fetches, suppress `clearInterval`/`clearTimeout` on `hush()`, tamper with
  // `performance.now()`, or override `parseInt`/`isNaN`/`atob` to bypass Superdough's
  // `setMaxPolyphony` cap or soundfont decoding.
  for (const gFn of [
    "eval",
    "reportError",
    "fetch",
    "setTimeout",
    "clearTimeout",
    "setInterval",
    "clearInterval",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "webkitRequestAnimationFrame",
    "webkitCancelAnimationFrame",
    "queueMicrotask",
    "structuredClone",
    "createImageBitmap",
    "postMessage",
    "alert",
    "blur",
    "captureEvents",
    "close",
    "confirm",
    "find",
    "focus",
    "getComputedStyle",
    "getSelection",
    "matchMedia",
    "moveBy",
    "moveTo",
    "open",
    "print",
    "prompt",
    "releaseEvents",
    "requestResize",
    "resizeBy",
    "resizeTo",
    "scroll",
    "scrollBy",
    "scrollTo",
    "stop",
    "parseInt",
    "parseFloat",
    "isNaN",
    "isFinite",
    "atob",
    "btoa",
    "decodeURI",
    "decodeURIComponent",
    "encodeURI",
    "encodeURIComponent",
    "escape",
    "unescape",
  ] as const) {
    if (typeof target[gFn] === "function") {
      lockBuiltinDescriptor(target, gFn);
    }
  }
  const perfObj = target.performance as object | undefined;
  if (perfObj && typeof perfObj === "object") {
    lockBuiltinDescriptor(target, "performance");
    const perfProto = _ObjectGetPrototypeOf(perfObj) as object | null;
    if (perfProto && perfProto !== objectProto) {
      lockBuiltinDescriptor(perfProto, "now");
      _ObjectPreventExtensions(perfProto);
    }
    const ownPerfNow = _ObjectGetOwnPropertyDescriptor(perfObj, "now");
    if (ownPerfNow) {
      lockBuiltinDescriptor(perfObj, "now");
    } else if (perfProto && perfProto !== objectProto) {
      const protoPerfNow = _ObjectGetOwnPropertyDescriptor(perfProto, "now");
      if (protoPerfNow) {
        try {
          if ("value" in protoPerfNow) {
            _ObjectDefineProperty(perfObj, "now", {
              value: protoPerfNow.value,
              writable: false,
              enumerable: protoPerfNow.enumerable ?? false,
              configurable: false,
            });
          } else {
            _ObjectDefineProperty(perfObj, "now", {
              get: protoPerfNow.get,
              set: protoPerfNow.set,
              enumerable: protoPerfNow.enumerable ?? false,
              configurable: false,
            });
          }
        } catch {
          /* ignore non-configurable exotic property */
        }
      }
    }
    try {
      if (_ObjectIsExtensible(perfObj)) _ObjectPreventExtensions(perfObj);
    } catch {
      /* ignore non-extensible exotic host object */
    }
  }

  // Lock `console` and its prototype so untrusted Hydra/Strudel code cannot override
  // `console.log`/`console.warn` to intercept host warnings or run callbacks during host ticks.
  const consoleObj = target.console as object | undefined;
  if (consoleObj && typeof consoleObj === "object") {
    // `globalThis.console` is an accessor property in Node/Chromium whose setter allows reassignment;
    // replace it with a non-writable, non-configurable data descriptor pointing to the live `console`.
    const consoleDesc = _ObjectGetOwnPropertyDescriptor(target, "console");
    if (!consoleDesc || consoleDesc.configurable !== false) {
      _ObjectDefineProperty(target, "console", {
        value: consoleObj,
        writable: false,
        configurable: false,
        enumerable: consoleDesc?.enumerable ?? false,
      });
    }
    const consoleProto = _ObjectGetPrototypeOf(consoleObj) as object | null;
    if (consoleProto && consoleProto !== objectProto) {
      const protoKeys = _ReflectOwnKeys(consoleProto);
      for (let i = 0; i < protoKeys.length; i++) {
        lockBuiltinDescriptor(consoleProto, protoKeys[i]);
      }
      try {
        if (_ObjectIsExtensible(consoleProto)) _ObjectPreventExtensions(consoleProto);
      } catch {
        /* ignore */
      }
    }
    const ownConsoleKeys = _ReflectOwnKeys(consoleObj);
    for (let i = 0; i < ownConsoleKeys.length; i++) {
      lockBuiltinDescriptor(consoleObj, ownConsoleKeys[i]);
    }
    try {
      if (_ObjectIsExtensible(consoleObj)) _ObjectPreventExtensions(consoleObj);
    } catch {
      /* ignore non-extensible exotic host object */
    }
  }

  // Seal the persistent `document.fonts` FontFaceSet singleton so untrusted code in one
  // evaluation cannot define an own `.then` getter (or persistent expando) that intercepts
  // `document.fonts.ready` Promise resolution across epoch resets.
  const docObj = target.document as { fonts?: unknown } | undefined;
  const fontsObj = docObj && typeof docObj === "object" ? docObj.fonts : undefined;
  if (fontsObj && typeof fontsObj === "object") {
    const fontsProto = _ObjectGetPrototypeOf(fontsObj) as object | null;
    if (fontsProto && fontsProto !== objectProto) {
      const protoKeys = _ReflectOwnKeys(fontsProto);
      for (let i = 0; i < protoKeys.length; i++) {
        lockBuiltinDescriptor(fontsProto, protoKeys[i]);
      }
      try {
        if (_ObjectIsExtensible(fontsProto)) _ObjectPreventExtensions(fontsProto);
      } catch {
        /* ignore */
      }
    }
    const ownFontsKeys = _ReflectOwnKeys(fontsObj);
    for (let i = 0; i < ownFontsKeys.length; i++) {
      lockBuiltinDescriptor(fontsObj, ownFontsKeys[i]);
    }
    try {
      if (_ObjectIsExtensible(fontsObj)) {
        const thenDesc = _ObjectGetOwnPropertyDescriptor(fontsObj, "then");
        if (!thenDesc || thenDesc.configurable !== false) {
          _ObjectDefineProperty(fontsObj, "then", {
            value: undefined,
            writable: false,
            configurable: false,
            enumerable: false,
          });
        }
      }
    } catch {
      /* ignore */
    }
    try {
      if (_ObjectIsExtensible(fontsObj)) _ObjectPreventExtensions(fontsObj);
    } catch {
      /* ignore exotic host object */
    }
  }

  // Seal persistent host singletons (`document`, `document.documentElement`, `document.head`,
  // `document.body`, `document.implementation`, `document.timeline`, `document.styleSheets`,
  // `crypto`, `Intl` + its constructors/prototypes, `navigator`, `navigator.connection`,
  // `screen`, `screen.orientation`, `history`, `visualViewport`, `CSS`, `CSS.highlights`,
  // `performance.timing`, `performance.navigation`) so untrusted Epoch 1 code cannot define
  // non-configurable own properties or cross-epoch expandos that persist across epochs.
  const sealHostSingleton = (obj: unknown): void => {
    if (_ObjectIs(obj, null) || _ObjectIs(obj, undefined)) return;
    if (typeof obj !== "object" && typeof obj !== "function" && typeof obj !== "undefined") return;
    if (obj === target || obj === objectProto) return;
    const keys = _ReflectOwnKeys(obj as object);
    for (let i = 0; i < keys.length; i++) {
      lockBuiltinDescriptor(obj as object, keys[i]);
    }
    try {
      if (_ObjectIsExtensible(obj as object)) _ObjectPreventExtensions(obj as object);
    } catch {
      /* ignore non-extensible or exotic host singleton */
    }
  };
  const sealProtoAndObject = (obj: unknown): void => {
    if (_ObjectIs(obj, null) || _ObjectIs(obj, undefined)) return;
    if (typeof obj !== "object" && typeof obj !== "function" && typeof obj !== "undefined") return;
    try {
      const proto = _ObjectGetPrototypeOf(obj as object) as object | null;
      if (proto && proto !== objectProto) sealHostSingleton(proto);
    } catch {
      /* ignore */
    }
    sealHostSingleton(obj);
  };
  const sealBaselineStyleSheet = (sheet: unknown): void => {
    if (!sheet || typeof sheet !== "object") return;
    const sRec = sheet as Record<string, unknown>;
    try { sealProtoAndObject(sRec.media); } catch { /* ignore */ }
    try {
      const rules = sRec.cssRules as { length?: number; item?: (i: number) => unknown; [i: number]: unknown } | undefined;
      if (rules && typeof rules === "object") {
        sealProtoAndObject(rules);
        const rn = typeof rules.length === "number" && rules.length > 0 ? (rules.length > 256 ? 256 : rules.length) : 0;
        for (let ri = 0; ri < rn; ri++) {
          let rule: unknown;
          try {
            rule = typeof rules.item === "function" ? rules.item(ri) : rules[ri];
          } catch {
            continue;
          }
          if (rule && typeof rule === "object") {
            try { sealProtoAndObject((rule as Record<string, unknown>).style); } catch { /* ignore */ }
            sealProtoAndObject(rule);
          }
        }
      }
    } catch { /* ignore */ }
    sealProtoAndObject(sheet);
  };
  const MAX_BASELINE_DOM_DEPTH = 64;
  const MAX_BASELINE_DOM_NODES = 4096;
  const sealedBaselineDomNodes = new _WeakSet<object>();
  const sealPersistentElement = (el: unknown): void => {
    if (!el || typeof el !== "object") return;
    if (_ReflectApply(_WeakSetHas, sealedBaselineDomNodes, [el])) return;
    _ReflectApply(_WeakSetAdd, sealedBaselineDomNodes, [el]);
    const rec = el as Record<string, unknown>;
    try { sealHostSingleton(rec.style); } catch { /* ignore */ }
    try { sealHostSingleton(rec.attributeStyleMap); } catch { /* ignore */ }
    try {
      const csmFn = rec.computedStyleMap;
      if (typeof csmFn === "function") sealHostSingleton(_ReflectApply(csmFn as () => unknown, el, []));
    } catch { /* ignore */ }
    try { sealHostSingleton(rec.classList); } catch { /* ignore */ }
    try { sealHostSingleton(rec.part); } catch { /* ignore */ }
    try { sealHostSingleton(rec.dataset); } catch { /* ignore */ }
    try { sealProtoAndObject(rec.blocking); } catch { /* ignore */ }
    try { sealProtoAndObject(rec.focusGroup); } catch { /* ignore */ }
    try { sealBaselineStyleSheet(rec.sheet); } catch { /* ignore */ }
    try {
      const attrs = rec.attributes as { length?: number; item?: (i: number) => unknown; [i: number]: unknown } | undefined;
      if (attrs && typeof attrs === "object") {
        const attrLen = typeof attrs.length === "number" && attrs.length > 0 ? attrs.length : 0;
        for (let ai = 0; ai < attrLen; ai++) {
          const attrNode = typeof attrs.item === "function" ? attrs.item(ai) : attrs[ai];
          if (attrNode && typeof attrNode === "object") {
            const attrProto = _ObjectGetPrototypeOf(attrNode) as object | null;
            if (attrProto && attrProto !== objectProto) sealHostSingleton(attrProto);
            sealHostSingleton(attrNode);
          }
        }
        sealHostSingleton(attrs);
      }
    } catch { /* ignore */ }
    try { sealHostSingleton(rec.children); } catch { /* ignore */ }
    try { sealHostSingleton(rec.childNodes); } catch { /* ignore */ }
    try {
      let curElProto = _ObjectGetPrototypeOf(el) as object | null;
      let elProtoDepth = 0;
      while (curElProto && curElProto !== objectProto && ++elProtoDepth <= 32) {
        sealHostSingleton(curElProto);
        curElProto = _ObjectGetPrototypeOf(curElProto) as object | null;
      }
    } catch { /* ignore */ }
    sealHostSingleton(el);
  };
  let sealedDomCount = 0;
  const sealBaselineDomSubtree = (root: unknown, depth = 0): void => {
    if (!root || typeof root !== "object") return;
    if (_ReflectApply(_WeakSetHas, sealedBaselineDomNodes, [root])) return;
    if (depth > MAX_BASELINE_DOM_DEPTH || sealedDomCount >= MAX_BASELINE_DOM_NODES) {
      throw new _Error("Baseline DOM exceeds sandbox sealing bounds.");
    }
    sealedDomCount++;
    const rec = root as Record<string, unknown>;
    let cn: { length?: number; item?: (i: number) => unknown; [i: number]: unknown } | undefined;
    try {
      cn = rec.childNodes as { length?: number; item?: (i: number) => unknown; [i: number]: unknown } | undefined;
    } catch {
      cn = undefined;
    }
    let children: unknown[] = [];
    if (cn && typeof cn === "object" && typeof cn.length === "number" && cn.length > 0) {
      const n = cn.length;
      if (n > MAX_BASELINE_DOM_NODES - sealedDomCount) {
        throw new _Error("Baseline DOM exceeds sandbox sealing bounds.");
      }
      try {
        for (let ci = 0; ci < n; ci++) {
          const c = typeof cn.item === "function" ? cn.item(ci) : cn[ci];
          if (c && typeof c === "object") children[children.length] = c;
        }
      } catch {
        children = [];
      }
    }
    if (rec.nodeType === 1) {
      sealPersistentElement(root);
    } else {
      _ReflectApply(_WeakSetAdd, sealedBaselineDomNodes, [root]);
      sealHostSingleton(root);
    }
    for (let ci = 0; ci < children.length; ci++) {
      sealBaselineDomSubtree(children[ci], depth + 1);
    }
  };
  if (docObj && typeof docObj === "object") {
    const docRec = docObj as Record<string, unknown>;
    try { sealPersistentElement(docRec.documentElement); } catch { /* ignore */ }
    try { sealPersistentElement(docRec.head); } catch { /* ignore */ }
    try { sealPersistentElement(docRec.body); } catch { /* ignore */ }
    // Recursively seal all baseline DOM nodes parsed from the frame HTML (e.g. `<script>`,
    // `<title>`, baseline Text/Comment nodes, and `document.doctype`) so Epoch 1 cannot
    // stash persistent cross-epoch expandos on surviving baseline nodes. Fails closed if
    // baseline DOM depth/count bounds are exceeded.
    try {
      if (docRec.doctype && typeof docRec.doctype === "object") {
        const dtProto = _ObjectGetPrototypeOf(docRec.doctype) as object | null;
        if (dtProto && dtProto !== objectProto) sealHostSingleton(dtProto);
        sealHostSingleton(docRec.doctype);
      }
    } catch { /* ignore */ }
    const walkRoots = [docRec, docRec.head, docRec.body, docRec.documentElement];
    for (let wi = 0; wi < walkRoots.length; wi++) {
      const wr = walkRoots[wi] as { childNodes?: { length?: number; item?: (i: number) => unknown; [i: number]: unknown } } | undefined;
      if (!wr || typeof wr !== "object") continue;
      let cn: { length?: number; item?: (i: number) => unknown; [i: number]: unknown } | undefined;
      try {
        cn = wr.childNodes;
      } catch {
        continue;
      }
      if (!cn || typeof cn !== "object" || typeof cn.length !== "number") continue;
      const n = cn.length;
      if (n > MAX_BASELINE_DOM_NODES - sealedDomCount) {
        throw new _Error("Baseline DOM exceeds sandbox sealing bounds.");
      }
      for (let ci = 0; ci < n; ci++) {
        let c: unknown;
        try {
          c = typeof cn.item === "function" ? cn.item(ci) : cn[ci];
        } catch {
          continue;
        }
        if (c && typeof c === "object") sealBaselineDomSubtree(c, 1);
      }
    }
    try { sealHostSingleton(docRec.implementation); } catch { /* ignore */ }
    try {
      const tl = docRec.timeline;
      if (tl && typeof tl === "object") {
        let curProto = _ObjectGetPrototypeOf(tl) as object | null;
        while (curProto && curProto !== objectProto) {
          sealHostSingleton(curProto);
          curProto = _ObjectGetPrototypeOf(curProto) as object | null;
        }
        sealHostSingleton(tl);
      }
    } catch { /* ignore */ }
    try {
      const sheets = docRec.styleSheets as { length?: number; item?: (i: number) => unknown; [i: number]: unknown } | undefined;
      if (sheets && typeof sheets === "object") {
        const sn = typeof sheets.length === "number" && sheets.length > 0 ? (sheets.length > 64 ? 64 : sheets.length) : 0;
        for (let si = 0; si < sn; si++) {
          try {
            const sheet = typeof sheets.item === "function" ? sheets.item(si) : sheets[si];
            sealBaselineStyleSheet(sheet);
          } catch {
            /* ignore */
          }
        }
        sealHostSingleton(sheets);
      }
    } catch { /* ignore */ }
    try {
      const getSel = docRec.getSelection;
      if (typeof getSel === "function") {
        const sel = _ReflectApply(getSel as () => unknown, docObj, []);
        if (sel && typeof sel === "object") {
          const selProto = _ObjectGetPrototypeOf(sel) as object | null;
          if (selProto && selProto !== objectProto) sealHostSingleton(selProto);
          sealHostSingleton(sel);
        }
      }
    } catch { /* ignore */ }
    for (const collKey of [
      "children",
      "childNodes",
      "scripts",
      "links",
      "images",
      "forms",
      "embeds",
      "plugins",
      "anchors",
      "applets",
      "all",
      "featurePolicy",
      "permissionsPolicy",
      "fragmentDirective",
      "customElementRegistry",
      "fonts",
    ] as const) {
      try {
        const coll = docRec[collKey];
        if (!_ObjectIs(coll, null) && !_ObjectIs(coll, undefined)) {
          const collProto = _ObjectGetPrototypeOf(coll) as object | null;
          if (collProto && collProto !== objectProto) sealHostSingleton(collProto);
          sealHostSingleton(coll);
        }
      } catch { /* ignore */ }
    }
    sealHostSingleton(docRec);
  }
  const cryptoObj = target.crypto;
  if (cryptoObj && typeof cryptoObj === "object") {
    lockBuiltinDescriptor(target, "crypto");
    const cryptoProto = _ObjectGetPrototypeOf(cryptoObj) as object | null;
    if (cryptoProto && cryptoProto !== objectProto) sealHostSingleton(cryptoProto);
    sealHostSingleton(cryptoObj);
  }
  const intlObj = target.Intl;
  if (intlObj && typeof intlObj === "object") {
    lockBuiltinDescriptor(target, "Intl");
    const intlRec = intlObj as Record<string, unknown>;
    const intlKeys = _ReflectOwnKeys(intlObj);
    for (let i = 0; i < intlKeys.length; i++) {
      const sub = intlRec[intlKeys[i] as string];
      if (typeof sub === "function") {
        const subProto = (sub as { prototype?: unknown }).prototype;
        if (subProto && typeof subProto === "object" && subProto !== objectProto) {
          sealHostSingleton(subProto);
        }
        sealHostSingleton(sub);
      }
    }
    try {
      const segCtor = intlRec.Segmenter as (new () => { segment?: (s: string) => unknown }) | undefined;
      if (typeof segCtor === "function") {
        const segs = new segCtor().segment?.("");
        if (segs && typeof segs === "object") {
          const segsProto = _ObjectGetPrototypeOf(segs) as object | null;
          if (segsProto && segsProto !== objectProto) sealHostSingleton(segsProto);
          const segIterFn = (segs as Record<PropertyKey, unknown>)[_SymbolIterator];
          if (typeof segIterFn === "function") {
            const segIter = _ReflectApply(segIterFn as () => unknown, segs, []);
            if (segIter && typeof segIter === "object") {
              const segIterProto = _ObjectGetPrototypeOf(segIter) as object | null;
              if (segIterProto && segIterProto !== objectProto) sealHostSingleton(segIterProto);
            }
          }
        }
      }
    } catch {
      /* ignore if Intl.Segmenter is unavailable */
    }
    sealHostSingleton(intlObj);
  }
  const temporalObj = target.Temporal;
  if (temporalObj && typeof temporalObj === "object") {
    lockBuiltinDescriptor(target, "Temporal");
    const temporalRec = temporalObj as Record<PropertyKey, unknown>;
    const temporalKeys = _ReflectOwnKeys(temporalObj);
    for (let i = 0; i < temporalKeys.length; i++) {
      const sub = temporalRec[temporalKeys[i]];
      if (typeof sub === "function") {
        const subProto = (sub as { prototype?: unknown }).prototype;
        if (subProto && typeof subProto === "object" && subProto !== objectProto) {
          sealHostSingleton(subProto);
        }
        sealHostSingleton(sub);
      } else if (sub && typeof sub === "object" && sub !== objectProto) {
        const subProto = _ObjectGetPrototypeOf(sub) as object | null;
        if (subProto && subProto !== objectProto) sealHostSingleton(subProto);
        sealHostSingleton(sub);
      }
    }
    sealHostSingleton(temporalObj);
  }
  if (perfObj && typeof perfObj === "object") {
    const perfRec = perfObj as Record<string, unknown>;
    try { sealHostSingleton(perfRec.timing); } catch { /* ignore */ }
    try { sealHostSingleton(perfRec.navigation); } catch { /* ignore */ }
    try {
      const ec = perfRec.eventCounts;
      if (ec && typeof ec === "object") {
        const ecProto = _ObjectGetPrototypeOf(ec) as object | null;
        if (ecProto && ecProto !== objectProto) sealHostSingleton(ecProto);
        sealHostSingleton(ec);
      }
    } catch { /* ignore */ }
    try {
      const mem = perfRec.memory;
      if (mem && typeof mem === "object") {
        const memProto = _ObjectGetPrototypeOf(mem) as object | null;
        if (memProto && memProto !== objectProto) sealHostSingleton(memProto);
        sealHostSingleton(mem);
      }
    } catch { /* ignore */ }
  }
  const lockHostSingletonGlobal = (key: string): void => {
    const desc = _ObjectGetOwnPropertyDescriptor(target, key);
    if (!desc) return;
    if (typeof desc.get === "function") sealFunctionObject(desc.get);
    if (typeof desc.set === "function") sealFunctionObject(desc.set);
    if (desc.configurable === false) return;
    try {
      if ("value" in desc) {
        _ObjectDefineProperty(target, key, {
          value: desc.value,
          writable: false,
          configurable: false,
          enumerable: desc.enumerable ?? true,
        });
      } else if (desc.get) {
        // Clear any WebIDL `[Replaceable]` setter while preserving the native getter.
        _ObjectDefineProperty(target, key, {
          get: desc.get,
          set: undefined,
          configurable: false,
          enumerable: desc.enumerable ?? true,
        });
      }
    } catch {
      /* ignore exotic host global descriptor */
    }
  };
  const navObj = target.navigator;
  if (navObj && typeof navObj === "object") {
    lockHostSingletonGlobal("navigator");
    lockHostSingletonGlobal("clientInformation");
    const navRec = navObj as Record<string, unknown>;
    for (const navSubKey of [
      "connection",
      "plugins",
      "mimeTypes",
      "userActivation",
      "scheduling",
      "windowControlsOverlay",
    ] as const) {
      try {
        const sub = navRec[navSubKey];
        if (sub && typeof sub === "object") {
          const subProto = _ObjectGetPrototypeOf(sub) as object | null;
          if (subProto && subProto !== objectProto) sealHostSingleton(subProto);
          if (navSubKey === "plugins" || navSubKey === "mimeTypes") {
            const list = sub as { length?: number; item?: (i: number) => unknown; [i: number]: unknown };
            const count = typeof list.length === "number" && list.length > 0 ? _MathMin(list.length, 256) : 0;
            for (let li = 0; li < count; li++) {
              try {
                const entry = typeof list.item === "function" ? list.item(li) : list[li];
                if (entry && typeof entry === "object") {
                  let entryProto = _ObjectGetPrototypeOf(entry) as object | null;
                  let epDepth = 0;
                  while (entryProto && entryProto !== objectProto && ++epDepth <= 16) {
                    sealHostSingleton(entryProto);
                    entryProto = _ObjectGetPrototypeOf(entryProto) as object | null;
                  }
                  sealHostSingleton(entry);
                }
              } catch { /* ignore */ }
            }
          }
          sealHostSingleton(sub);
        }
      } catch { /* ignore */ }
    }
    sealHostSingleton(navObj);
  }
  for (const winSingletonKey of [
    "locationbar",
    "menubar",
    "personalbar",
    "scrollbars",
    "statusbar",
    "toolbar",
    "external",
    "styleMedia",
  ] as const) {
    try {
      const sub = target[winSingletonKey];
      if (sub && typeof sub === "object") {
        lockHostSingletonGlobal(winSingletonKey);
        const subProto = _ObjectGetPrototypeOf(sub) as object | null;
        if (subProto && subProto !== objectProto) sealHostSingleton(subProto);
        sealHostSingleton(sub);
      }
    } catch { /* ignore */ }
  }
  const scrObj = target.screen;
  if (scrObj && typeof scrObj === "object") {
    lockHostSingletonGlobal("screen");
    try { sealHostSingleton((scrObj as Record<string, unknown>).orientation); } catch { /* ignore */ }
    sealHostSingleton(scrObj);
  }
  if (target.history && typeof target.history === "object") {
    lockHostSingletonGlobal("history");
    sealHostSingleton(target.history);
  }
  if (target.visualViewport && typeof target.visualViewport === "object") {
    lockHostSingletonGlobal("visualViewport");
    sealHostSingleton(target.visualViewport);
  }
  if (target.viewport && typeof target.viewport === "object") {
    lockHostSingletonGlobal("viewport");
    sealProtoAndObject(target.viewport);
  }
  if (target.location && typeof target.location === "object") {
    lockHostSingletonGlobal("location");
    sealProtoAndObject(target.location);
  }
  const cssObj = target.CSS;
  if (cssObj && (typeof cssObj === "object" || typeof cssObj === "function")) {
    lockHostSingletonGlobal("CSS");
    try { sealHostSingleton((cssObj as Record<string, unknown>).highlights); } catch { /* ignore */ }
    sealHostSingleton(cssObj);
  }

  // Seal every own function and accessor getter/setter Function object on `target` (`window`),
  // including `[LegacyUnforgeable]` slots (`document`, `window`, `location`, `top`), WebIDL
  // accessors (`navigator`, `screen`, `self`, `devicePixelRatio`, `on*`, etc.), and any
  // lowercase Window methods (e.g. `requestResize` or future Chromium additions), so untrusted
  // code cannot plant permanent non-configurable cross-epoch expandos on native Window functions.
  const targetOwnAccessorKeys = _ReflectOwnKeys(target);
  for (let i = 0; i < targetOwnAccessorKeys.length; i++) {
    const desc = _ObjectGetOwnPropertyDescriptor(target, targetOwnAccessorKeys[i]);
    if (!desc) continue;
    if ("value" in desc && typeof desc.value === "function") {
      sealFunctionObject(desc.value, sealedFunctionsSeen, lockedProtos);
    }
    if (typeof desc.get === "function") sealFunctionObject(desc.get);
    if (typeof desc.set === "function") sealFunctionObject(desc.set);
  }

  // Seal cross-origin per-realm cached JS Function objects exposed on `parent` / `top` and
  // their `.location` (postMessage, blur, focus, close, accessors, location.replace, location.href
  // setter) so untrusted code in reused iframes cannot smuggle persistent non-configurable
  // properties or closures across song/sketch resets.
  const crossOriginWindowKeys: readonly PropertyKey[] = [
    "postMessage",
    "blur",
    "focus",
    "close",
    "window",
    "self",
    "frames",
    "top",
    "parent",
    "length",
    "closed",
    "opener",
    "location",
  ];
  const crossOriginLocationKeys: readonly PropertyKey[] = ["replace", "href"];
  const sealCrossOriginHostFunctions = (hostObj: unknown, fallbackKeys: readonly PropertyKey[]): void => {
    if (!hostObj || (typeof hostObj !== "object" && typeof hostObj !== "function")) return;
    const keysSeen = new _Set<PropertyKey>();
    const allKeys: PropertyKey[] = [];
    const addKey = (k: PropertyKey) => {
      if (_ReflectApply(_SetHas, keysSeen, [k])) return;
      _ReflectApply(_SetAdd, keysSeen, [k]);
      allKeys[allKeys.length] = k;
    };
    for (let i = 0; i < fallbackKeys.length; i++) addKey(fallbackKeys[i]);
    try {
      const own = _ReflectOwnKeys(hostObj as object);
      for (let i = 0; i < own.length; i++) addKey(own[i]);
    } catch {
      /* ignore cross-origin ownKeys errors */
    }
    for (let i = 0; i < allKeys.length; i++) {
      let desc: PropertyDescriptor | undefined;
      try {
        desc = _ObjectGetOwnPropertyDescriptor(hostObj, allKeys[i]);
      } catch {
        continue;
      }
      if (!desc) continue;
      if ("value" in desc && typeof desc.value === "function") {
        sealFunctionObject(desc.value, sealedFunctionsSeen, lockedProtos);
      }
      if (typeof desc.get === "function") sealFunctionObject(desc.get);
      if (typeof desc.set === "function") sealFunctionObject(desc.set);
    }
  };
  const seenCrossOriginWindows = new _Set<unknown>();
  const seenCrossOriginLocations = new _Set<unknown>();
  for (const winKey of ["parent", "top"] as const) {
    let otherWin: unknown;
    try {
      otherWin = target[winKey];
    } catch {
      continue;
    }
    if (!otherWin || otherWin === target || _ReflectApply(_SetHas, seenCrossOriginWindows, [otherWin])) continue;
    _ReflectApply(_SetAdd, seenCrossOriginWindows, [otherWin]);
    sealCrossOriginHostFunctions(otherWin, crossOriginWindowKeys);
    let otherLoc: unknown;
    try {
      otherLoc = (otherWin as { location?: unknown }).location;
    } catch {
      continue;
    }
    if (!otherLoc || otherLoc === target.location || _ReflectApply(_SetHas, seenCrossOriginLocations, [otherLoc])) {
      continue;
    }
    _ReflectApply(_SetAdd, seenCrossOriginLocations, [otherLoc]);
    sealCrossOriginHostFunctions(otherLoc, crossOriginLocationKeys);
  }

  for (const ctor of ctorsToSeal) {
    const keys = _ReflectOwnKeys(ctor);
    for (let j = 0; j < keys.length; j++) {
      lockBuiltinDescriptor(ctor, keys[j], { skipProtos: lockedProtos });
    }
    try {
      if (_ObjectIsExtensible(ctor)) _ObjectPreventExtensions(ctor);
    } catch {
      /* ignore exotic host constructors */
    }
  }
}

export interface GlobalBaselineScrubber {
  /** Scrub added globals and restore baseline descriptors. Returns `false` if any property could not be deleted or restored. */
  scrub(): boolean;
}

/**
 * Snapshot all own keys on `globalThis` (including both data descriptors and configurable
 * WebIDL `[Replaceable]` / accessor descriptors such as `self`, `frames`, `devicePixelRatio`,
 * `origin`, `innerWidth`, `innerHeight`, etc.) so `scrub()` both deletes untrusted additions
 * AND restores any overwritten, redefined, or deleted initial global across reused-frame resets.
 */
export function createGlobalBaselineScrubber(opts?: {
  target?: Record<string, unknown>;
  onUndeletable?: (key: PropertyKey) => void;
}): GlobalBaselineScrubber {
  const target = (opts?.target ?? globalThis) as Record<string, unknown>;
  const onUndeletable = opts?.onUndeletable;
  const initialKeys = new _Set<PropertyKey>();
  const dataBaseline: Array<{
    key: PropertyKey;
    value: unknown;
    writable: boolean;
    enumerable: boolean;
    configurable: boolean;
  }> = [];
  const accessorBaseline: Array<{
    key: PropertyKey;
    get: (() => unknown) | undefined;
    set: ((v: unknown) => void) | undefined;
    enumerable: boolean;
  }> = [];
  const ownKeys = _ReflectOwnKeys(target);
  for (let i = 0; i < ownKeys.length; i++) {
    const k = ownKeys[i];
    _ReflectApply(_SetAdd, initialKeys, [k]);
    const desc = _ObjectGetOwnPropertyDescriptor(target, k);
    if (!desc) continue;
    if ("value" in desc) {
      if (desc.writable === true || desc.configurable === true) {
        dataBaseline[dataBaseline.length] = {
          key: k,
          value: desc.value,
          writable: desc.writable === true,
          enumerable: desc.enumerable ?? true,
          configurable: desc.configurable ?? true,
        };
      }
    } else if (desc.configurable === true && ("get" in desc || "set" in desc)) {
      accessorBaseline[accessorBaseline.length] = {
        key: k,
        get: desc.get,
        set: desc.set,
        enumerable: desc.enumerable ?? true,
      };
    }
  }
  return {
    scrub(): boolean {
      let clean = true;
      const reportUnrestorable = (key: PropertyKey): void => {
        clean = false;
        if (onUndeletable) onUndeletable(key);
      };
      const keys = _ReflectOwnKeys(target);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (_ReflectApply(_SetHas, initialKeys, [k]) as boolean) continue;
        let deleted = false;
        try {
          deleted = _ReflectDeleteProperty(target, k);
        } catch {
          /* ignore non-configurable host/browser properties */
        }
        if (!deleted) {
          reportUnrestorable(k);
        }
      }
      for (let i = 0; i < dataBaseline.length; i++) {
        const entry = dataBaseline[i];
        const cur = _ObjectGetOwnPropertyDescriptor(target, entry.key);
        if (
          cur &&
          "value" in cur &&
          _ObjectIs(cur.value, entry.value) &&
          cur.writable === entry.writable &&
          cur.enumerable === entry.enumerable &&
          cur.configurable === entry.configurable
        ) {
          continue;
        }
        let restored = false;
        try {
          if (!cur || cur.configurable !== false) {
            _ObjectDefineProperty(target, entry.key, {
              value: entry.value,
              writable: entry.writable,
              enumerable: entry.enumerable,
              configurable: entry.configurable,
            });
            restored = true;
          } else if ("value" in cur && cur.writable === true) {
            target[entry.key as string] = entry.value;
            const after = _ObjectGetOwnPropertyDescriptor(target, entry.key);
            restored = Boolean(after && "value" in after && _ObjectIs(after.value, entry.value));
          }
        } catch {
          /* ignore exotic host property */
        }
        if (!restored) {
          reportUnrestorable(entry.key);
        }
      }
      for (let i = 0; i < accessorBaseline.length; i++) {
        const entry = accessorBaseline[i];
        const cur = _ObjectGetOwnPropertyDescriptor(target, entry.key);
        if (
          cur &&
          !("value" in cur) &&
          cur.get === entry.get &&
          cur.set === entry.set &&
          cur.enumerable === entry.enumerable &&
          cur.configurable === true
        ) {
          continue;
        }
        let restored = false;
        try {
          if (!cur || cur.configurable !== false) {
            _ObjectDefineProperty(target, entry.key, {
              get: entry.get,
              set: entry.set,
              enumerable: entry.enumerable,
              configurable: true,
            });
            restored = true;
          }
        } catch {
          /* ignore exotic host property */
        }
        if (!restored) {
          reportUnrestorable(entry.key);
        }
      }
      // Clear V8's legacy `RegExp` static accessors (`$1`–`$9`, `input`, `lastMatch`, etc.)
      // between reused-frame epochs.
      try {
        _ReflectApply(_RegExpExec, _EMPTY_REGEXP, [""]);
      } catch {
        /* ignore */
      }
      return clean;
    },
  };
}

/**
 * Harden Superdough's `AudioNode` lifecycle BEFORE `lockWebAudioPrototypes()` seals
 * `AudioNode.prototype.{connect,disconnect}`:
 *
 * 1. Track outgoing `busNode.connect(target)` edges created on Superdough bus nodes
 *    (such as `connectBusModulator()`'s `signal.connect(shifted)`) and automatically call
 *    `busNode.disconnect(target)` when `target.disconnect()` runs during voice teardown so
 *    per-voice `GainNode` fan-out edges never leak permanently on persistent bus nodes.
 * 2. Strip Superdough's private `Symbol("nodePoolKey")` tag inside `disconnect()` before
 *    `releaseNodeToPool()` inspects `node[POOL_KEY]`, preventing stale `OfflineAudioContext`-bound
 *    nodes from being reused across reused CLI render-page calls (`InvalidAccessError`) and
 *    preventing unreset `BiquadFilterNode` state (`gain`/`detune`) and unbounded `WeakRef` pool
 *    arrays from persisting across evaluation epochs.
 */
export function installSuperdoughAudioNodeLifecycleGuards(
  target: Record<string, unknown> = globalThis as Record<string, unknown>,
  opts?: {
    onWorkletDisconnected?: (node: AudioWorkletNode) => void;
  },
): {
  trackBusController: (controller: unknown) => void;
  registerBusNode: (node: unknown) => void;
  stopWorkletNode: (node: unknown) => boolean;
} {
  const busNodes = new _WeakSet<object>();
  const incomingBusSenders = new _WeakMap<object, Set<object>>();
  const wrappedControllers = new _WeakSet<object>();
  const wrappedProtos = new _WeakSet<object>();

  const registerBusNode = (node: unknown): void => {
    if (node && typeof node === "object") {
      _ReflectApply(_WeakSetAdd, busNodes, [node]);
    }
  };

  const audioNodeCtor = target.AudioNode;
  const audioNodeProto =
    typeof audioNodeCtor === "function" ? (audioNodeCtor as { prototype?: object }).prototype : undefined;
  const audioNodeContextGet =
    audioNodeProto && typeof audioNodeProto === "object"
      ? _ObjectGetOwnPropertyDescriptor(audioNodeProto, "context")?.get
      : undefined;
  const baseAudioCtxProto =
    typeof target.BaseAudioContext === "function"
      ? (target.BaseAudioContext as { prototype?: object }).prototype
      : undefined;
  const ctxCurrentTimeGet =
    baseAudioCtxProto && typeof baseAudioCtxProto === "object"
      ? _ObjectGetOwnPropertyDescriptor(baseAudioCtxProto, "currentTime")?.get
      : undefined;
  const workletNodeCtor = target.AudioWorkletNode;
  const workletNodeProto =
    typeof workletNodeCtor === "function" ? (workletNodeCtor as { prototype?: object }).prototype : undefined;
  const workletPortGet =
    workletNodeProto && typeof workletNodeProto === "object"
      ? _ObjectGetOwnPropertyDescriptor(workletNodeProto, "port")?.get
      : undefined;
  const workletParamsGet =
    workletNodeProto && typeof workletNodeProto === "object"
      ? _ObjectGetOwnPropertyDescriptor(workletNodeProto, "parameters")?.get
      : undefined;
  const messagePortProto =
    typeof target.MessagePort === "function" ? (target.MessagePort as { prototype?: object }).prototype : undefined;
  const messagePortPost =
    messagePortProto && typeof messagePortProto === "object"
      ? (_ObjectGetOwnPropertyDescriptor(messagePortProto, "postMessage")?.value as
          | ((this: unknown, msg: unknown) => void)
          | undefined)
      : undefined;
  const audioParamMapProto =
    typeof target.AudioParamMap === "function"
      ? (target.AudioParamMap as { prototype?: object }).prototype
      : undefined;
  const audioParamMapGet =
    audioParamMapProto && typeof audioParamMapProto === "object"
      ? (_ObjectGetOwnPropertyDescriptor(audioParamMapProto, "get")?.value as
          | ((this: unknown, key: string) => unknown)
          | undefined)
      : undefined;
  const audioParamProto =
    typeof target.AudioParam === "function" ? (target.AudioParam as { prototype?: object }).prototype : undefined;
  const audioParamCancel =
    audioParamProto && typeof audioParamProto === "object"
      ? (_ObjectGetOwnPropertyDescriptor(audioParamProto, "cancelScheduledValues")?.value as
          | ((this: unknown, t: number) => unknown)
          | undefined)
      : undefined;
  const audioParamSetAt =
    audioParamProto && typeof audioParamProto === "object"
      ? (_ObjectGetOwnPropertyDescriptor(audioParamProto, "setValueAtTime")?.value as
          | ((this: unknown, v: number, t: number) => unknown)
          | undefined)
      : undefined;
  const audioParamValueSet =
    audioParamProto && typeof audioParamProto === "object"
      ? _ObjectGetOwnPropertyDescriptor(audioParamProto, "value")?.set
      : undefined;
  const bufferSourceCtor = target.AudioBufferSourceNode;
  const bufferSourceProto =
    typeof bufferSourceCtor === "function" ? (bufferSourceCtor as { prototype?: object }).prototype : undefined;
  const bufferSourceBufferDesc =
    bufferSourceProto && typeof bufferSourceProto === "object"
      ? _ObjectGetOwnPropertyDescriptor(bufferSourceProto, "buffer")
      : undefined;
  const bufferSourceBufferGet = bufferSourceBufferDesc?.get;
  const bufferSourceBufferSet = bufferSourceBufferDesc?.set;

  const stopDisconnectedWorklet = (node: object): boolean => {
    let port: unknown = undefined;
    let params: unknown = undefined;
    let isWorklet = false;
    if (workletPortGet) {
      try {
        port = _ReflectApply(workletPortGet, node, []);
        isWorklet = true;
      } catch {
        isWorklet = false;
      }
      if (isWorklet && workletParamsGet) {
        try {
          params = _ReflectApply(workletParamsGet, node, []);
        } catch {
          params = undefined;
        }
      }
    } else if (
      typeof workletNodeCtor === "function" &&
      node instanceof (workletNodeCtor as new (...a: unknown[]) => object)
    ) {
      isWorklet = true;
      port = (node as { port?: unknown }).port;
      params = (node as { parameters?: unknown }).parameters;
    }
    if (!isWorklet) return false;
    if (params && typeof params === "object") {
      try {
        let now = 0;
        if (audioNodeContextGet) {
          const ctx = _ReflectApply(audioNodeContextGet, node, []) as { currentTime?: number } | undefined;
          if (ctx && typeof ctx === "object") {
            const rawNow = ctxCurrentTimeGet
              ? _Number(_ReflectApply(ctxCurrentTimeGet, ctx, []))
              : _Number(ctx.currentTime);
            if (_isFinite(rawNow) && rawNow >= 0) now = rawNow;
          }
        }
        let endParam: unknown = undefined;
        if (audioParamMapGet) {
          try {
            endParam = _ReflectApply(audioParamMapGet, params, ["end"]);
          } catch {
            endParam = undefined;
          }
        }
        if (endParam === undefined && typeof (params as { get?: (k: string) => unknown }).get === "function") {
          endParam = (params as { get: (k: string) => unknown }).get("end");
        }
        if (endParam && typeof endParam === "object") {
          try {
            if (audioParamCancel) _ReflectApply(audioParamCancel, endParam, [0]);
            else if (
              typeof (endParam as { cancelScheduledValues?: (t: number) => void }).cancelScheduledValues === "function"
            ) {
              (endParam as { cancelScheduledValues: (t: number) => void }).cancelScheduledValues(0);
            }
          } catch {
            /* ignore */
          }
          try {
            if (audioParamSetAt) _ReflectApply(audioParamSetAt, endParam, [now, 0]);
            else if (
              typeof (endParam as { setValueAtTime?: (v: number, t: number) => void }).setValueAtTime === "function"
            ) {
              (endParam as { setValueAtTime: (v: number, t: number) => void }).setValueAtTime(now, 0);
            }
          } catch {
            /* ignore */
          }
          try {
            if (audioParamValueSet) _ReflectApply(audioParamValueSet, endParam, [now]);
            else (endParam as { value: number }).value = now;
          } catch {
            /* ignore */
          }
        }
      } catch {
        /* ignore */
      }
    }
    let stopped = postHostWorkletStop(node);
    if (!stopped && port && typeof port === "object") {
      try {
        if (messagePortPost) {
          _ReflectApply(messagePortPost, port, ["__omnisynth_stop__"]);
          stopped = true;
        } else if (typeof (port as { postMessage?: (m: unknown) => void }).postMessage === "function") {
          (port as { postMessage: (m: unknown) => void }).postMessage("__omnisynth_stop__");
          stopped = true;
        }
      } catch {
        /* ignore */
      }
    }
    if (opts?.onWorkletDisconnected) {
      try {
        opts.onWorkletDisconnected(node as AudioWorkletNode);
      } catch {
        /* ignore */
      }
    }
    return stopped;
  };

  const detachDisconnectedBufferSource = (node: object): void => {
    if (bufferSourceBufferGet && bufferSourceBufferSet) {
      try {
        const current = _ReflectApply(bufferSourceBufferGet, node, []);
        if (current !== null && current !== undefined) {
          _ReflectApply(bufferSourceBufferSet, node, [null]);
        }
      } catch {
        /* not an AudioBufferSourceNode or runtime rejected null reset */
      }
    } else if (
      typeof bufferSourceCtor === "function" &&
      node instanceof (bufferSourceCtor as new (...a: unknown[]) => object)
    ) {
      try {
        (node as { buffer: unknown }).buffer = null;
      } catch {
        /* ignore */
      }
    }
  };

  const stripNodePoolKey = (node: object): void => {
    try {
      const syms = _ObjectGetOwnPropertySymbols(node);
      for (let i = 0; i < syms.length; i++) {
        const sym = syms[i];
        const symDesc = _SymbolDescriptionGet ? _ReflectApply(_SymbolDescriptionGet, sym, []) : sym.description;
        if (symDesc === "nodePoolKey") {
          _ReflectDeleteProperty(node, sym);
        }
      }
    } catch {
      /* ignore non-extensible or exotic node */
    }
  };

  let origDisconnectRef: ((...args: unknown[]) => unknown) | null = null;
  if (audioNodeProto && typeof audioNodeProto === "object") {
    const connectDesc = _ObjectGetOwnPropertyDescriptor(audioNodeProto, "connect");
    const disconnectDesc = _ObjectGetOwnPropertyDescriptor(audioNodeProto, "disconnect");
    const origConnect = typeof connectDesc?.value === "function" ? (connectDesc.value as (...args: unknown[]) => unknown) : null;
    const origDisconnect =
      typeof disconnectDesc?.value === "function" ? (disconnectDesc.value as (...args: unknown[]) => unknown) : null;
    origDisconnectRef = origDisconnect;

    if (origConnect && connectDesc?.configurable !== false) {
      _ObjectDefineProperty(audioNodeProto, "connect", {
        configurable: true,
        writable: true,
        enumerable: connectDesc?.enumerable ?? true,
        value: function connect(this: unknown, ...args: unknown[]) {
          const result = _ReflectApply(origConnect, this, args);
          if (this && typeof this === "object" && (_ReflectApply(_WeakSetHas, busNodes, [this]) as boolean)) {
            const dest = args[0];
            if (
              dest &&
              typeof dest === "object" &&
              (typeof audioNodeCtor !== "function" || dest instanceof (audioNodeCtor as new (...a: unknown[]) => object))
            ) {
              let senders = _ReflectApply(_WeakMapGet, incomingBusSenders, [dest]) as Set<object> | undefined;
              if (!senders) {
                senders = new _Set<object>();
                _ReflectApply(_WeakMapSet, incomingBusSenders, [dest, senders]);
              }
              _ReflectApply(_SetAdd, senders, [this]);
            }
          }
          return result;
        },
      });
    }

    if (origDisconnect && disconnectDesc?.configurable !== false) {
      _ObjectDefineProperty(audioNodeProto, "disconnect", {
        configurable: true,
        writable: true,
        enumerable: disconnectDesc?.enumerable ?? true,
        value: function disconnect(this: unknown, ...args: unknown[]) {
          const result = _ReflectApply(origDisconnect, this, args);
          if (!this || typeof this !== "object") return result;
          if (args.length === 0) {
            const senders = _ReflectApply(_WeakMapGet, incomingBusSenders, [this]) as Set<object> | undefined;
            if (senders) {
              _ReflectApply(_WeakMapDelete, incomingBusSenders, [this]);
              const iter = _ReflectApply(_SetValues, senders, []) as IterableIterator<object>;
              for (;;) {
                const step = _ReflectApply(_SetIterNext, iter, []) as IteratorResult<object>;
                if (step.done) break;
                try {
                  _ReflectApply(origDisconnect, step.value, [this]);
                } catch {
                  /* ignore already-disconnected edge */
                }
              }
            }
            // Strip Superdough's `Symbol("nodePoolKey")` marker before `releaseNodeToPool()`
            // pushes this node into its module-global `nodePools` Map.
            stripNodePoolKey(this);
            stopDisconnectedWorklet(this);
            detachDisconnectedBufferSource(this);
          } else if (_ReflectApply(_WeakSetHas, busNodes, [this]) as boolean) {
            const dest = args[0];
            if (dest && typeof dest === "object") {
              const senders = _ReflectApply(_WeakMapGet, incomingBusSenders, [dest]) as Set<object> | undefined;
              if (senders) {
                _ReflectApply(_SetDelete, senders, [this]);
              }
            }
          }
          return result;
        },
      });
    }
  }

  const wrapGetBusOn = (obj: object): void => {
    const desc = _ObjectGetOwnPropertyDescriptor(obj, "getBus");
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    const origGetBus = desc.value as (...args: unknown[]) => unknown;
    _ObjectDefineProperty(obj, "getBus", {
      configurable: desc.configurable,
      writable: desc.writable,
      enumerable: desc.enumerable,
      value: function getBus(this: unknown, ...args: unknown[]) {
        const busNode = _ReflectApply(origGetBus, this, args);
        registerBusNode(busNode);
        return busNode;
      },
    });
  };

  const trackBusController = (controller: unknown): void => {
    if (!controller || typeof controller !== "object") return;
    const rec = controller as { buses?: Record<string, unknown> };
    if (rec.buses && typeof rec.buses === "object") {
      const busKeys = _ObjectKeys(rec.buses);
      for (let i = 0; i < busKeys.length; i++) {
        registerBusNode(rec.buses[busKeys[i]]);
      }
    }
    const proto = _ObjectGetPrototypeOf(controller) as object | null;
    if (proto && proto !== Object.prototype && !(_ReflectApply(_WeakSetHas, wrappedProtos, [proto]) as boolean)) {
      if (_ObjectGetOwnPropertyDescriptor(proto, "getBus")) {
        _ReflectApply(_WeakSetAdd, wrappedProtos, [proto]);
        wrapGetBusOn(proto);
      }
    }
    if (!(_ReflectApply(_WeakSetHas, wrappedControllers, [controller]) as boolean)) {
      _ReflectApply(_WeakSetAdd, wrappedControllers, [controller]);
      if (_ObjectGetOwnPropertyDescriptor(controller, "getBus")) {
        wrapGetBusOn(controller);
      }
    }
  };

  const stopWorkletNode = (node: unknown): boolean => {
    if (!node || typeof node !== "object") return false;
    let disconnected = false;
    try {
      if (origDisconnectRef) {
        _ReflectApply(origDisconnectRef, node, []);
        disconnected = true;
      }
    } catch {
      /* ignore */
    }
    stripNodePoolKey(node);
    const stopped = stopDisconnectedWorklet(node);
    return disconnected && stopped;
  };

  return { trackBusController, registerBusNode, stopWorkletNode };
}

const BUILTIN_SOUNDFONT_ORIGIN = "https://felixroos.github.io";
const BUILTIN_SOUNDFONT_PATH_RE = /^\/webaudiofontdata\/sound\/[A-Za-z0-9_.-]+\.js$/;
const MAX_STRUDEL_IR_FETCH_PERMITS = 64;

let strudelHostFetchDepth = 0;
const strudelIrFetchPermits = new _Map<string, number>();
let armedSuperdoughIrFetchHref: string | null = null;
let armedSuperdoughIrFetchToken = 0;

/** True while executing synchronously inside a host-wrapped Superdough `soundMap` trigger. */
export function isStrudelHostFetchActive(): boolean {
  return strudelHostFetchDepth > 0;
}

/** Run a synchronous host callback with the internal Strudel fetch scope active. */
export function runWithStrudelHostFetch<T>(fn: () => T): T {
  strudelHostFetchDepth++;
  try {
    return fn();
  } finally {
    strudelHostFetchDepth--;
  }
}

/** Clear any queued one-shot reverb IR fetch permits (invoked on evaluation reset/stop). */
export function clearStrudelIrFetchPermits(): void {
  _ReflectApply(_MapClear, strudelIrFetchPermits, []);
  armedSuperdoughIrFetchHref = null;
  armedSuperdoughIrFetchToken++;
}

/** Consume a one-shot reverb IR fetch permit previously authorized for a sanitized hap. */
export function consumeStrudelIrFetch(href: string): boolean {
  const count = _ReflectApply(_MapGet, strudelIrFetchPermits, [href]) as number | undefined;
  if (!count || count <= 0) return false;
  if (count <= 1) _ReflectApply(_MapDelete, strudelIrFetchPermits, [href]);
  else _ReflectApply(_MapSet, strudelIrFetchPermits, [href, count - 1]);
  return true;
}

/**
 * Consume a synchronous one-shot reverb IR fetch permit armed by Superdough's internal
 * `loadBuffer()` `"load-sample"` hook on the exact current turn. Untrusted timers, microtasks,
 * or event listeners cannot harvest or redeem IR permits because `setLogger`/`logger` are
 * unreachable from untrusted code and the armed slot auto-expires on the next microtask.
 */
export function consumeArmedSuperdoughIrFetch(href: string): boolean {
  if (!href || armedSuperdoughIrFetchHref !== href) return false;
  armedSuperdoughIrFetchHref = null;
  armedSuperdoughIrFetchToken++;
  return consumeStrudelIrFetch(href);
}

/**
 * Hook Superdough's `setLogger` (before `lockdownStrudelScope()` blocks `setLogger`/`logger`)
 * so `loadBuffer()`'s synchronous `"load-sample"` event right before `fetch(url)` arms a
 * single-shot IR fetch permit for that exact URL, auto-expiring on the immediately following
 * primordial microtask if not synchronously consumed.
 */
export function installSuperdoughLoadLoggerHook(
  setLoggerFn: unknown,
  opts?: { baseHref?: string },
): boolean {
  if (typeof setLoggerFn !== "function") return false;
  const baseHref = opts?.baseHref;
  const hook = (_msg: unknown, type?: unknown, data?: unknown): void => {
    if (type !== "load-sample" || !data || typeof data !== "object") return;
    const rawUrl = (data as { url?: unknown }).url;
    if (typeof rawUrl !== "string" || !rawUrl) return;
    const href = urlHrefOf(rawUrl, baseHref);
    if (!href) return;
    const count = _ReflectApply(_MapGet, strudelIrFetchPermits, [href]) as number | undefined;
    if (!count || count <= 0) return;
    armedSuperdoughIrFetchHref = href;
    const token = ++armedSuperdoughIrFetchToken;
    _ReflectApply(_PromiseThen, _PromiseResolve(), [
      () => {
        if (armedSuperdoughIrFetchToken === token) armedSuperdoughIrFetchHref = null;
      },
    ]);
  };
  sealFunctionObject(hook);
  _ReflectApply(setLoggerFn as (fn: typeof hook) => void, undefined, [hook]);
  return true;
}

function collectSoundMapFlatSamples(raw: unknown, out: string[]): void {
  const push = (candidate: unknown): void => {
    if (typeof candidate === "string" && candidate && out.length < MAX_STRUDEL_IR_FETCH_PERMITS) {
      out[out.length] = candidate;
    }
  };
  if (typeof raw === "string") {
    push(raw);
    return;
  }
  if (_ArrayIsArray(raw)) {
    for (let i = 0; i < raw.length && out.length < MAX_STRUDEL_IR_FETCH_PERMITS; i++) push(raw[i]);
    return;
  }
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    const keys = _ObjectKeys(rec);
    for (let i = 0; i < keys.length && out.length < MAX_STRUDEL_IR_FETCH_PERMITS; i++) {
      const k = keys[i];
      if (_ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [k])) continue;
      const v = rec[k];
      if (typeof v === "string") push(v);
      else if (_ArrayIsArray(v)) {
        for (let j = 0; j < v.length && out.length < MAX_STRUDEL_IR_FETCH_PERMITS; j++) push(v[j]);
      }
    }
  }
}

function authorizeIrSoundKey(
  irKey: unknown,
  soundMap: SuperdoughSoundMapLike | null | undefined,
  baseHref?: string,
  indexHint?: unknown,
): void {
  if (typeof irKey !== "string" || !irKey || !soundMap || typeof soundMap.get !== "function") return;
  const map = soundMap.get();
  if (!map || typeof map !== "object") return;
  const lowerKey = _ReflectApply(_StringToLowerCase, irKey, []) as string;
  const entry = _ObjectHasOwn(map, irKey)
    ? map[irKey]
    : _ObjectHasOwn(map, lowerKey)
      ? map[lowerKey]
      : undefined;
  const data =
    entry && typeof entry === "object"
      ? ((entry as { data?: Record<string, unknown> }).data as Record<string, unknown> | undefined)
      : undefined;
  if (!data || typeof data !== "object" || data.samples === undefined) return;
  const flat: string[] = [];
  collectSoundMapFlatSamples(data.samples, flat);
  if (flat.length === 0) return;
  // Match Superdough's exact single-variant selection (`flat[i % flat.length]`) instead of
  // minting permits for every URL in `data.samples`, and cap each URL to 1 pending permit.
  const rawIndex = _Number(indexHint ?? 0);
  const selectedIndex =
    _isFinite(rawIndex) && rawIndex >= 0 ? _MathFloor(rawIndex) % flat.length : 0;
  const chosen = flat[selectedIndex];
  if (!chosen) return;
  const urls: string[] = [];
  const direct = urlHrefOf(chosen, baseHref);
  if (direct) urls[urls.length] = direct;
  const hashEncoded = _ReflectApply(_StringReplace, chosen, ["#", "%23"]) as string;
  if (hashEncoded !== chosen) {
    const encoded = urlHrefOf(hashEncoded, baseHref);
    if (encoded && encoded !== direct) urls[urls.length] = encoded;
  }
  for (let i = 0; i < urls.length; i++) {
    const href = urls[i];
    const existing = _ReflectApply(_MapGet, strudelIrFetchPermits, [href]) as number | undefined;
    if (existing !== undefined) {
      _ReflectApply(_MapSet, strudelIrFetchPermits, [href, 1]);
    } else if (strudelIrFetchPermits.size < MAX_STRUDEL_IR_FETCH_PERMITS) {
      _ReflectApply(_MapSet, strudelIrFetchPermits, [href, 1]);
    }
  }
}

function authorizeStrudelHapIrFetches(
  safeVal: Record<string, unknown>,
  soundMap: SuperdoughSoundMapLike | null | undefined,
): void {
  if (!soundMap) return;
  const baseHref = typeof location !== "undefined" ? location.href : undefined;
  const topRoom = _Number(safeVal.room);
  if (_isFinite(topRoom) && topRoom > 0 && typeof safeVal.ir === "string") {
    authorizeIrSoundKey(safeVal.ir, soundMap, baseHref, safeVal.i ?? 0);
  }
  const fxList = safeVal.FX;
  if (_ArrayIsArray(fxList)) {
    for (let i = 0; i < fxList.length && i < MAX_STRUDEL_FX_CHAIN; i++) {
      const fx = fxList[i];
      if (!fx || typeof fx !== "object") continue;
      const fxRec = fx as Record<string, unknown>;
      const fxRoom = _Number(fxRec.room);
      if (_isFinite(fxRoom) && fxRoom > 0 && typeof fxRec.ir === "string") {
        authorizeIrSoundKey(fxRec.ir, soundMap, baseHref, fxRec.i ?? safeVal.i ?? 0);
      }
    }
  }
}

function urlHrefOf(raw: string, baseHref?: string): string | null {
  if (!_URL || typeof raw !== "string" || !raw) return null;
  try {
    const parsed = baseHref ? new _URL(raw, baseHref) : new _URL(raw);
    return _URLHrefGet ? _String(_ReflectApply(_URLHrefGet, parsed, [])) : parsed.href;
  } catch {
    return null;
  }
}

function soundMapCollectionContainsHref(raw: unknown, targetHref: string, baseHref?: string): boolean {
  const matches = (candidate: unknown): boolean => {
    if (typeof candidate !== "string" || !candidate) return false;
    if (urlHrefOf(candidate, baseHref) === targetHref) return true;
    const hashEncoded = _ReflectApply(_StringReplace, candidate, ["#", "%23"]) as string;
    return hashEncoded !== candidate && urlHrefOf(hashEncoded, baseHref) === targetHref;
  };
  if (typeof raw === "string") return matches(raw);
  if (_ArrayIsArray(raw)) {
    for (let i = 0; i < raw.length; i++) {
      if (matches(raw[i])) return true;
    }
    return false;
  }
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    const keys = _ObjectKeys(rec);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (_ReflectApply(_SetHas, UNSAFE_OBJECT_KEYS, [k])) continue;
      const v = rec[k];
      if (typeof v === "string") {
        if (matches(v)) return true;
      } else if (_ArrayIsArray(v)) {
        for (let j = 0; j < v.length; j++) {
          if (matches(v[j])) return true;
        }
      }
    }
  }
  return false;
}

/**
 * Verify that a desktop Strudel or CLI render-host `fetch()` URL is either same-origin
 * (optionally constrained to a path prefix such as `/strudel/`), a built-in
 * `@strudel/soundfonts` preset, or an exact sample/wavetable URL registered in `soundMap`.
 */
export function isAllowedStrudelFetchUrl(
  rawUrl: string,
  soundMap: SuperdoughSoundMapLike | null | undefined,
  baseHref?: string,
  opts?: { allowedSameOriginPrefix?: string },
): boolean {
  if (!_URL || typeof rawUrl !== "string" || !rawUrl || rawUrl.length > MAX_SAMPLE_URL_LENGTH) return false;
  let parsed: URL;
  try {
    parsed = baseHref ? new _URL(rawUrl, baseHref) : new _URL(rawUrl);
  } catch {
    return false;
  }
  const proto = _URLProtocolGet ? _String(_ReflectApply(_URLProtocolGet, parsed, [])) : parsed.protocol;
  if (proto !== "http:" && proto !== "https:") return false;
  const username = _URLUsernameGet ? _String(_ReflectApply(_URLUsernameGet, parsed, [])) : parsed.username;
  const password = _URLPasswordGet ? _String(_ReflectApply(_URLPasswordGet, parsed, [])) : parsed.password;
  if (username || password) return false;
  const origin = _URLOriginGet ? _String(_ReflectApply(_URLOriginGet, parsed, [])) : parsed.origin;
  const pathname = _URLPathnameGet ? _String(_ReflectApply(_URLPathnameGet, parsed, [])) : parsed.pathname;
  const search = _URLSearchGet ? _String(_ReflectApply(_URLSearchGet, parsed, [])) : parsed.search;
  const hash = _URLHashGet ? _String(_ReflectApply(_URLHashGet, parsed, [])) : parsed.hash;
  const href = _URLHrefGet ? _String(_ReflectApply(_URLHrefGet, parsed, [])) : parsed.href;

  if (baseHref) {
    try {
      const baseParsed = new _URL(baseHref);
      const baseOrigin = _URLOriginGet ? _String(_ReflectApply(_URLOriginGet, baseParsed, [])) : baseParsed.origin;
      if (baseOrigin && baseOrigin !== "null" && origin === baseOrigin) {
        const prefix = opts?.allowedSameOriginPrefix;
        if (!prefix || (_ReflectApply(_StringStartsWith, pathname, [prefix]) as boolean)) {
          return true;
        }
        return false;
      }
    } catch {
      /* ignore malformed baseHref */
    }
  }

  if (
    origin === BUILTIN_SOUNDFONT_ORIGIN &&
    !search &&
    !hash &&
    (_ReflectApply(_RegExpTest, BUILTIN_SOUNDFONT_PATH_RE, [pathname]) as boolean) &&
    (_ReflectApply(_StringIndexOf, pathname, [".."]) as number) === -1
  ) {
    return true;
  }

  if (!soundMap || typeof soundMap.get !== "function") return false;
  const map = soundMap.get();
  if (!map || typeof map !== "object") return false;
  const keys = _ObjectKeys(map);
  for (let i = 0; i < keys.length; i++) {
    const entry = map[keys[i]];
    const data =
      entry && typeof entry === "object"
        ? ((entry as { data?: Record<string, unknown> }).data as Record<string, unknown> | undefined)
        : undefined;
    if (!data || typeof data !== "object") continue;
    if (data.samples !== undefined && soundMapCollectionContainsHref(data.samples, href, baseHref)) return true;
    if (data.tables !== undefined && soundMapCollectionContainsHref(data.tables, href, baseHref)) return true;
  }
  return false;
}

/**
 * Wrap `target.fetch` in desktop Strudel frames and CLI render hosts so untrusted Strudel code
 * cannot issue raw arbitrary HTTPS `fetch()` requests bypassing `samples()` validation (including
 * for URLs registered inline via `samples({ k: "https://..." })`), while Superdough sample
 * buffers, wavetables, built-in soundfonts, and same-origin assets continue working.
 */
export function installStrudelFetchGuard(opts: {
  target?: Record<string, unknown>;
  getSoundMap: () => SuperdoughSoundMapLike | null | undefined;
  baseHref?: string;
  allowedSameOriginPrefix?: string;
  /** Optional host-scope predicate required before permitting `fetch(href)` (blocks direct untrusted calls). */
  allowFetch?: (href: string) => boolean;
  onFetchStart?: () => void;
  onFetchEnd?: () => void;
}): void {
  const target = (opts.target ?? globalThis) as Record<string, unknown>;
  const desc = _ObjectGetOwnPropertyDescriptor(target, "fetch");
  const rawFetch = desc && "value" in desc ? desc.value : target.fetch;
  if (typeof rawFetch !== "function" || (desc && desc.configurable === false)) {
    throw new _TypeError("installStrudelFetchGuard: fetch is missing or non-configurable; refusing to skip the guard.");
  }
  const origFetch = rawFetch as (input: unknown, init?: unknown) => Promise<Response>;

  const rejectFetch = (message: string): Promise<never> =>
    new _Promise<never>((_, reject) => reject(new _TypeError(message)));

  const guardedFetch = function (this: unknown, input: unknown, init?: unknown): Promise<Response> {
    let rawUrl: string;
    let method = "get";
    if (typeof input === "string") {
      rawUrl = input;
    } else if (_URL && input instanceof _URL) {
      try {
        rawUrl = _URLHrefGet ? _String(_ReflectApply(_URLHrefGet, input, [])) : _String(input);
      } catch {
        return rejectFetch("Direct fetch() is disabled in the Strudel frame; use samples() to load audio banks.");
      }
    } else if (_Request && input instanceof _Request) {
      try {
        rawUrl = _RequestUrlGet ? _String(_ReflectApply(_RequestUrlGet, input, [])) : "";
        const reqMethod = _RequestMethodGet ? _String(_ReflectApply(_RequestMethodGet, input, [])) : "GET";
        method = _ReflectApply(_StringToLowerCase, reqMethod, []) as string;
        if (_RequestCredentialsGet) {
          const reqCreds = _String(_ReflectApply(_RequestCredentialsGet, input, []));
          if (reqCreds !== "omit" && reqCreds !== "same-origin") {
            return rejectFetch("Direct fetch() is disabled in the Strudel frame; use samples() to load audio banks.");
          }
        }
      } catch {
        return rejectFetch("Direct fetch() is disabled in the Strudel frame; use samples() to load audio banks.");
      }
    } else {
      return rejectFetch("Direct fetch() is disabled in the Strudel frame; use samples() to load audio banks.");
    }

    let safeSignal: AbortSignal | undefined;
    if (init !== undefined && init !== null) {
      if (typeof init !== "object") {
        return rejectFetch("Direct fetch() is disabled in the Strudel frame; use samples() to load audio banks.");
      }
      const initRec = init as { method?: unknown; body?: unknown; credentials?: unknown; signal?: unknown };
      if (initRec.body !== undefined && initRec.body !== null) {
        return rejectFetch("Direct fetch() is disabled in the Strudel frame; use samples() to load audio banks.");
      }
      const initCreds = initRec.credentials;
      if (initCreds !== undefined) {
        if (initCreds !== "omit" && initCreds !== "same-origin") {
          return rejectFetch("Direct fetch() is disabled in the Strudel frame; use samples() to load audio banks.");
        }
      }
      const initMethod = initRec.method;
      if (initMethod !== undefined) {
        if (typeof initMethod !== "string") {
          return rejectFetch("Direct fetch() is disabled in the Strudel frame; use samples() to load audio banks.");
        }
        method = _ReflectApply(_StringToLowerCase, initMethod, []) as string;
      }
      const initSignal = initRec.signal;
      if (initSignal !== undefined && initSignal !== null && _AbortSignal && initSignal instanceof _AbortSignal) {
        safeSignal = initSignal;
      }
    }

    if (method !== "get" && method !== "head") {
      return rejectFetch("Direct fetch() is disabled in the Strudel frame; use samples() to load audio banks.");
    }
    const baseHref = opts.baseHref ?? (typeof location !== "undefined" ? location.href : undefined);
    const resolvedHref = urlHrefOf(rawUrl, baseHref);
    if (
      !resolvedHref ||
      !isAllowedStrudelFetchUrl(rawUrl, opts.getSoundMap(), baseHref, {
        allowedSameOriginPrefix: opts.allowedSameOriginPrefix,
      })
    ) {
      return rejectFetch("Direct fetch() is disabled in the Strudel frame; use samples() to load audio banks.");
    }
    if (opts.allowFetch && !opts.allowFetch(resolvedHref)) {
      return rejectFetch("Direct fetch() is disabled in the Strudel frame; use samples() to load audio banks.");
    }
    opts.onFetchStart?.();
    let p: Promise<Response>;
    try {
      const safeInit = _ObjectCreate(null) as RequestInit;
      safeInit.method = method === "head" ? "HEAD" : "GET";
      safeInit.credentials = "omit";
      safeInit.referrerPolicy = "no-referrer";
      safeInit.redirect = "error";
      if (safeSignal) safeInit.signal = safeSignal;
      p = _ReflectApply(origFetch, target, [rawUrl, safeInit]) as Promise<Response>;
    } catch (err) {
      opts.onFetchEnd?.();
      throw err;
    }
    const validatedPromise = _ReflectApply(_PromiseThen, p, [
      (res: Response) => {
        const isRealResponse = _Response !== null && res instanceof _Response;
        const redirected =
          isRealResponse && _ResponseRedirectedGet
            ? _Boolean(_ReflectApply(_ResponseRedirectedGet, res, []))
            : _Boolean((res as { redirected?: unknown } | null | undefined)?.redirected);
        if (redirected) {
          throw new _TypeError("Direct fetch() is disabled in the Strudel frame; redirects are not allowed.");
        }
        const resUrlRaw =
          isRealResponse && _ResponseUrlGet
            ? _ReflectApply(_ResponseUrlGet, res, [])
            : (res as { url?: unknown } | null | undefined)?.url;
        if (typeof resUrlRaw === "string" && resUrlRaw) {
          // Fetch removes URL fragments before sending network requests, so compare the
          // fragment-stripped response URL against the already-validated `resolvedHref`.
          const responseHash = _ReflectApply(_StringIndexOf, resUrlRaw, ["#"]) as number;
          const requestHash = _ReflectApply(_StringIndexOf, resolvedHref, ["#"]) as number;
          const responseTarget = responseHash >= 0 ? (_ReflectApply(_StringSlice, resUrlRaw, [0, responseHash]) as string) : resUrlRaw;
          const requestTarget = requestHash >= 0 ? (_ReflectApply(_StringSlice, resolvedHref, [0, requestHash]) as string) : resolvedHref;
          if (responseTarget !== requestTarget) {
            throw new _TypeError("Direct fetch() is disabled in the Strudel frame; use samples() to load audio banks.");
          }
        }
        return res;
      },
    ]) as Promise<Response>;
    if (opts.onFetchEnd) {
      const done = opts.onFetchEnd;
      let finished = false;
      const once = () => {
        if (finished) return;
        finished = true;
        done();
      };
      try {
        _ReflectApply(_PromiseThen, validatedPromise, [once, once]);
      } catch {
        once();
      }
    }
    return validatedPromise;
  };

  _ObjectDefineProperty(target, "fetch", {
    value: guardedFetch,
    writable: true,
    configurable: true,
    enumerable: desc?.enumerable ?? true,
  });
}

/**
 * Create a brand-checked, exact BigInt `TimeSpan.prototype.spanCycles` cycle
 * count estimator. Using exact `Fraction` `{s, n, d}` BigInt arithmetic instead
 * of float64 `valueOf()` subtraction prevents IEEE 754 cancellation bypasses
 * (e.g. `s("bd").early(1e25).fast(1e7)` where `Number(end) - Number(begin) === 0`)
 * and rejects getter-based or spoofed `begin`/`end` objects fail-closed.
 */
export function createExactTimeSpanEstimator(
  TimeSpanCtor: (new (begin: number, end: number) => unknown) | undefined,
): (span: unknown, cap: number) => number {
  let fractionProto: object | null = null;
  if (typeof TimeSpanCtor === "function") {
    try {
      const sample = new TimeSpanCtor(0, 1);
      const beginDesc =
        sample && typeof sample === "object" ? _ObjectGetOwnPropertyDescriptor(sample, "begin") : undefined;
      if (beginDesc && !beginDesc.get && !beginDesc.set && beginDesc.value && typeof beginDesc.value === "object") {
        fractionProto = _ObjectGetPrototypeOf(beginDesc.value);
      }
    } catch {
      fractionProto = null;
    }
  }

  const readExactFraction = (val: unknown): { s: bigint; n: bigint; d: bigint } | null => {
    if (typeof val !== "object" || val === null || fractionProto === null) return null;
    if (_ObjectGetPrototypeOf(val) !== fractionProto) return null;
    const sd = _ObjectGetOwnPropertyDescriptor(val, "s");
    const nd = _ObjectGetOwnPropertyDescriptor(val, "n");
    const dd = _ObjectGetOwnPropertyDescriptor(val, "d");
    if (!sd || !nd || !dd) return null;
    if (sd.get || sd.set || nd.get || nd.set || dd.get || dd.set) return null;
    if (typeof sd.value !== "bigint" || typeof nd.value !== "bigint" || typeof dd.value !== "bigint") return null;
    if (dd.value <= 0n || nd.value < 0n || (sd.value !== 1n && sd.value !== -1n)) return null;
    return { s: sd.value, n: nd.value, d: dd.value };
  };

  return (span: unknown, cap: number): number => {
    if (typeof span !== "object" || span === null || !_isFinite(cap) || cap < 1) return Infinity;
    const bd = _ObjectGetOwnPropertyDescriptor(span, "begin");
    const ed = _ObjectGetOwnPropertyDescriptor(span, "end");
    if (!bd || !ed || bd.get || bd.set || ed.get || ed.set) return Infinity;
    const b = readExactFraction(bd.value);
    const e = readExactFraction(ed.value);
    if (!b || !e) return Infinity;
    const bNum = b.s * b.n;
    const eNum = e.s * e.n;
    const lhs = bNum * e.d;
    const rhs = eNum * b.d;
    if (lhs >= rhs) return 1;
    const diffNum = rhs - lhs;
    const diffDen = b.d * e.d;
    const ceilDiff = (diffNum + diffDen - 1n) / diffDen;
    const est = ceilDiff + 1n;
    const safeCap = _MathFloor(cap);
    if (est > _BigInt(safeCap)) return Infinity;
    return _Number(est);
  };
}
