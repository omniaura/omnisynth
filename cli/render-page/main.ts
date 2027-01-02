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
import { registerLibraryPatches } from "../../src/library/register";
import { installAudioAllocationGuards, lockWebAudioPrototypes, postHostWorkletStop } from "../../shared/audio-budget.ts";
import {
  REUSED_FRAME_BLOCKED_OBSERVERS,
  installGlobalDefineGuard,
  installReusedFrameAsyncGuards,
  installScopedEventListeners,
  installUntrustedFrameSandbox,
  lockCustomElementRegistry,
  safeExtractErrorMessage,
} from "../../shared/frame-sandbox.ts";
import { installStrudelTuning } from "../../shared/tuning.ts";
import { assertSafeCssDataImages, installGraphicsAllocationGuards } from "../../shared/graphics-budget.ts";
import {
  type WorkletGuardController,
  assertNoDynamicImport,
  installDynamicImportGuard,
} from "../../shared/worklet-guard.ts";
import {
  BLOCKED_STRUDEL_WORKLET_PROCESSORS,
  MAX_STRUDEL_CRACKLE_TRIGGERS,
  MAX_STRUDEL_CUMULATIVE_ZZFX_SECONDS,
  MAX_STRUDEL_DUCK_TARGETS,
  MAX_STRUDEL_PERIODIC_WAVE_HARMONICS,
  MAX_STRUDEL_REVERSED_SAMPLE_TRIGGERS,
  MAX_STRUDEL_VOICE_DURATION_SECONDS,
  MIN_STRUDEL_CPS,
  countStrudelPeriodicWaveHarmonics,
  createExactTimeSpanEstimator,
  type GlobalBaselineScrubber,
  type GuardedStrudelHap,
  type SuperdoughSoundMapLike,
  captureStrudelSoundMapBaseline,
  clearStrudelIrFetchPermits,
  consumeArmedSuperdoughIrFetch,
  createGlobalBaselineScrubber,
  hardenSuperdoughSoundMap,
  installStrudelFetchGuard,
  installSuperdoughAudioNodeLifecycleGuards,
  installSuperdoughLoadLoggerHook,
  isStrudelHostFetchActive,
  lockSandboxBuiltins,
  lockdownStrudelPatternPrototype,
  lockdownStrudelScope,
  materializeGuardedStrudelHaps,
  noteStrudelWavetableWorkletCreated,
  resetStrudelCutGroups,
  resetStrudelSoundMapLoadQueue,
  sealFunctionObject,
  resetStrudelSoundMapToBaseline,
  runWithStrudelHostFetch,
  sanitizeStrudelHapValue,
  wrapStrudelAliasBank,
  wrapStrudelSamples,
} from "../../shared/strudel-sandbox.ts";

declare global {
  interface Window {
    __omnisynthClaimReseed?: () => ((seed: number) => void) | null;
    __omnisynthClaimWorkletControl?: () => WorkletGuardController | null;
    __omnisynthClaimStyleCssGuard?: (validator: (cssText: string) => void) => boolean;
    omnisynthRender: typeof api;
  }
}

type Hap = GuardedStrudelHap;
type StrudelPattern = {
  queryArc(begin: number, end: number, controls?: Record<string, unknown>): Hap[];
  seed?: (n: number) => StrudelPattern;
  withState(f: (state: { setControls(c: Record<string, unknown>): unknown }) => unknown): StrudelPattern;
};

interface Rendered {
  channels: Float32Array[];
  sampleRate: number;
}

// Match the desktop registry before discovery, validation and offline rendering.
registerLibraryPatches();

const _Number = Number;
const _String = String;
const _DateNow = Date.now;
const _Error = Error;
const _TypeError = TypeError;
const _isInteger = Number.isInteger;
const _isFinite = Number.isFinite;
const _ArrayIsArray = Array.isArray;
const _arraySort = Array.prototype.sort;
const _arrayPush = Array.prototype.push;
const _arrayShift = Array.prototype.shift;
const _arraySplice = Array.prototype.splice;
const _arraySlice = Array.prototype.slice;
const _arrayFilter = Array.prototype.filter;
const _arrayMap = Array.prototype.map;
const _arrayIncludes = Array.prototype.includes;
const _arrayReverse = Array.prototype.reverse;
const _arrayFind = Array.prototype.find;
const _ObjectHasOwn = Object.hasOwn;
const _ObjectFreeze = Object.freeze;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectSetPrototypeOf = Object.setPrototypeOf;
const _ObjectKeys = Object.keys;
const _ObjectEntries = Object.entries;
const _ObjectValues = Object.values;
const nullProto = <T extends Record<string, unknown>>(obj: T): T => _ObjectSetPrototypeOf(obj, null) as T;
const _ReflectApply = Reflect.apply;
const _Promise = Promise;
const _PromiseAll = Promise.all.bind(Promise);
const _PromiseAllSettled = Promise.allSettled.bind(Promise);
const _PromiseThen = Promise.prototype.then;
const _PromiseCatch = Promise.prototype.catch;
const _setTimeout = setTimeout.bind(globalThis);
const _clearTimeout = clearTimeout.bind(globalThis);
const _setInterval = setInterval.bind(globalThis);
const _clearInterval = clearInterval.bind(globalThis);
const _requestAnimationFrame = typeof requestAnimationFrame === "function" ? requestAnimationFrame.bind(globalThis) : null;
const _cancelAnimationFrame = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame.bind(globalThis) : null;
const _queueMicrotask = typeof queueMicrotask === "function" ? queueMicrotask.bind(globalThis) : null;
const _perfNow = performance.now.bind(performance);
const _Map = Map;
const _MapGet = Map.prototype.get;
const _MapSet = Map.prototype.set;
const _MapHas = Map.prototype.has;
const _MapDelete = Map.prototype.delete;
const _MapClear = Map.prototype.clear;
const _MapKeys = Map.prototype.keys;
const _MapEntries = Map.prototype.entries;
const _MapIterNext = (Object.getPrototypeOf(new _Map().keys()) as { next: () => IteratorResult<unknown> }).next;
const _MapSizeGet = _ObjectGetOwnPropertyDescriptor(Map.prototype, "size")?.get;
const _Set = Set;
const _SetAdd = Set.prototype.add;
const _SetHas = Set.prototype.has;
const _SetDelete = Set.prototype.delete;
const _SetClear = Set.prototype.clear;
const _SetValues = Set.prototype.values;
const _SetIterNext = (Object.getPrototypeOf(new _Set().values()) as { next: () => IteratorResult<unknown> }).next;
const _SetSizeGet = _ObjectGetOwnPropertyDescriptor(Set.prototype, "size")?.get;
const _WeakMap = WeakMap;
const _WeakMapGet = WeakMap.prototype.get;
const _WeakMapSet = WeakMap.prototype.set;
const _WeakSet = WeakSet;
const _WeakSetAdd = WeakSet.prototype.add;
const _WeakSetHas = WeakSet.prototype.has;
const _EventTargetAddEventListener = EventTarget.prototype.addEventListener;
const _AudioNodeContextGet =
  typeof AudioNode !== "undefined" ? _ObjectGetOwnPropertyDescriptor(AudioNode.prototype, "context")?.get : undefined;
const _AudioNodeDisconnect =
  typeof AudioNode !== "undefined" && typeof AudioNode.prototype.disconnect === "function"
    ? AudioNode.prototype.disconnect
    : undefined;
const _AudioContextClose =
  typeof AudioContext !== "undefined" && typeof AudioContext.prototype.close === "function"
    ? AudioContext.prototype.close
    : undefined;
const _BaseAudioContextWorkletGet =
  typeof BaseAudioContext !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(BaseAudioContext.prototype, "audioWorklet")?.get
    : undefined;
const _AbortController = typeof AbortController === "function" ? AbortController : null;
const _AbortControllerAbort = _AbortController
  ? (_ObjectGetOwnPropertyDescriptor(_AbortController.prototype, "abort")?.value as (() => void) | undefined)
  : undefined;
const _AbortControllerSignalGet = _AbortController
  ? _ObjectGetOwnPropertyDescriptor(_AbortController.prototype, "signal")?.get
  : undefined;
const _mapSize = <K, V>(m: Map<K, V>): number => (_MapSizeGet ? (_ReflectApply(_MapSizeGet, m, []) as number) : m.size);
const _sleep = (ms: number): Promise<void> => new _Promise<void>((resolve) => { _setTimeout(resolve, ms); });
// Trusted voice-handle capture populated exclusively by hardenSuperdoughSoundMap()'s wrapped
// `onTrigger` callbacks (never by globalThis.WeakRef), so untrusted Strudel timers cannot
// spoof voice handles or bypass `maxPolyphony` via `new WeakRef({ stop() {} })`.
let activeVoiceHandleCapture: unknown[] | null = null;
const captureTrustedVoiceHandle = (handle: unknown): void => {
  if (activeVoiceHandleCapture !== null && handle && typeof handle === "object") {
    _ReflectApply(_arrayPush, activeVoiceHandleCapture, [handle]);
  }
};
let origPatternSeedFn: ((this: StrudelPattern, seed: number) => StrudelPattern) | null = null;
const _OfflineAudioContext = globalThis.OfflineAudioContext;
const _oacSuspend =
  _OfflineAudioContext?.prototype && typeof _OfflineAudioContext.prototype.suspend === "function"
    ? _OfflineAudioContext.prototype.suspend
    : undefined;
const _oacResume =
  _OfflineAudioContext?.prototype && typeof _OfflineAudioContext.prototype.resume === "function"
    ? _OfflineAudioContext.prototype.resume
    : undefined;
const _MathImul = Math.imul;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathCeil = Math.ceil;
const _MathFloor = Math.floor;
const _MathRound = Math.round;
const _MathTrunc = Math.trunc;
const _btoa = globalThis.btoa.bind(globalThis);
const _fromCharCode = String.fromCharCode;
const _JSONStringify = JSON.stringify;
const _Uint8Array = Uint8Array;
const _f32Subarray = Float32Array.prototype.subarray;
const _f32Slice = Float32Array.prototype.slice;
const _u8Subarray = Uint8Array.prototype.subarray;
const _reseed: ((seed: number) => void) | undefined =
  typeof window.__omnisynthClaimReseed === "function" ? (window.__omnisynthClaimReseed() ?? undefined) : undefined;
if (_reseed) sealFunctionObject(_reseed);
const _workletControl: WorkletGuardController | null =
  typeof window.__omnisynthClaimWorkletControl === "function" ? window.__omnisynthClaimWorkletControl() : null;
if (typeof window.__omnisynthClaimStyleCssGuard === "function") {
  window.__omnisynthClaimStyleCssGuard((cssText: string) => assertSafeCssDataImages(cssText, "HTMLStyleElement CSS"));
}
const trustedRenderWorklets = new _WeakSet<object>();
const markTrustedRenderContextWorklet = (ctx: BaseAudioContext | null | undefined): void => {
  if (!ctx || !_BaseAudioContextWorkletGet) return;
  try {
    const w = _ReflectApply(_BaseAudioContextWorkletGet, ctx, []) as object | undefined;
    if (w && typeof w === "object") {
      _ReflectApply(_WeakSetAdd, trustedRenderWorklets, [w]);
      _workletControl?.markTrustedWorklet(w);
    }
  } catch {
    /* ignore */
  }
};
let _chordFn: ((s: string) => { voicing(): StrudelPattern }) | undefined;
const awaitingIR = new _Set<ConvolverNode>();

// Reused CLI render-page evaluation-epoch isolation (matching desktop strudel/main.ts):
// prevents untrusted Strudel timers, listeners, observers, AudioContexts, OfflineAudioContexts,
// WebGL shaders, and `extras` mutators from leaking across check()/renderStrudel()/stem passes.
let evalEpoch = 0;
let evalActive = true;
let evalExecutionActive = false;
let inHostReverbCreate = 0;
let inQueryArcDepth = 0;
let trackUntrustedContexts = false;
const untrustedAudioContexts = new _Map<AudioContext, (() => void) | undefined>();
const untrustedOfflineDrains = new _Map<OfflineAudioContext, () => void>();
const activeWorkletNodes = new _Set<AudioWorkletNode>();
let globalBaselineScrubber: GlobalBaselineScrubber | null = null;
let globalDefineGuard: { enable(): void; scrubBlockedProtos(): void } | null = null;
const MAX_EVAL_TIMERS = 64;
const evalTimeouts = new _Map<number, number>();
const evalIntervals = new _Map<number, number>();
const evalRafs = new _Map<number, number>();
let pendingEvalTimeouts = 0;
let pendingEvalIntervals = 0;
let pendingEvalRafs = 0;

const cliAsyncEpoch = {
  getEpoch: () => evalEpoch,
  isActive: () => evalActive && inQueryArcDepth === 0,
};
_workletControl?.setAsyncEpoch(cliAsyncEpoch);

// Lock realm/DOM escape surfaces, cap graphics/WebGL/WASM memory, and bound untrusted script
// AudioBuffer/OfflineAudioContext/decodeAudioData/Delay/Convolver/WaveShaper/PeriodicWave/AudioContext
// allocations under a cumulative live 32M-sample budget (preserving @strudel/soundfonts null-on-error
// callback behavior, captured `_OfflineAudioContext` for renderVoices()/renderTone(), and `awaitingIR` tracking).
const frameWorkletControl = installUntrustedFrameSandbox({
  label: "the render host",
  asyncEpoch: cliAsyncEpoch,
  isTrustedWorklet: (w) => Boolean(w && typeof w === "object" && _ReflectApply(_WeakSetHas, trustedRenderWorklets, [w])),
});
const graphicsGuards = installGraphicsAllocationGuards({
  disableElementAnimate: true,
  allowNetworkImageInspect: false,
  allowWebglContext: () => false,
  asyncEpoch: cliAsyncEpoch,
});
const audioBudget = installAudioAllocationGuards({
  soundfontNullOnError: true,
  OfflineAudioContextCtor: _OfflineAudioContext,
  blockedWorkletProcessors: BLOCKED_STRUDEL_WORKLET_PROCESSORS,
  allowUntrustedContext: () => (evalExecutionActive || inHostReverbCreate > 0 || activeToneContext !== null) && inQueryArcDepth === 0,
  disableOfflineSuspend: true,
  workletControl: _workletControl ?? frameWorkletControl,
  asyncEpoch: cliAsyncEpoch,
  onAudioContextCreated: (ctx, releaseSlot) => {
    if (!trackUntrustedContexts) return;
    _ReflectApply(_MapSet, untrustedAudioContexts, [ctx, releaseSlot]);
  },
  onOfflineAudioContextCreated: (ctx, drainUntrusted) => {
    if (!trackUntrustedContexts || !drainUntrusted) return;
    _ReflectApply(_MapSet, untrustedOfflineDrains, [ctx, drainUntrusted]);
  },
  onWorkletNodeCreated: (name, node) => {
    _ReflectApply(_SetAdd, activeWorkletNodes, [node]);
    if (name === "wavetable-oscillator-processor") {
      noteStrudelWavetableWorkletCreated(node, (n) => {
        try {
          superdoughNodeLifecycle.stopWorkletNode(n);
        } catch {
          /* ignore */
        }
        try {
          n.disconnect();
        } catch {
          /* ignore */
        }
        _ReflectApply(_SetDelete, activeWorkletNodes, [n]);
      });
    }
  },
  onConvolverBufferSet(node, value) {
    if (value) _ReflectApply(_SetDelete, awaitingIR, [node]);
  },
  onConvolverBufferError(node) {
    _ReflectApply(_SetDelete, awaitingIR, [node]);
  },
});
// Register the host's own strudel.log listener BEFORE installScopedEventListeners so epoch resets never remove it.
const results = new _Map<string, Rendered>();
let storedFrames = 0;
const logs: string[] = [];
const MAX_LOG_ENTRY_CHARS = 2048;
const pushLog = (message: string) => {
  if (logs.length >= 500) return;
  const str = typeof message === "string" ? message : String(message);
  const bounded = str.length > MAX_LOG_ENTRY_CHARS ? `${str.slice(0, MAX_LOG_ENTRY_CHARS)}…` : str;
  _ReflectApply(_arrayPush, logs, [bounded]);
};
_ReflectApply(_EventTargetAddEventListener, document, [
  "strudel.log",
  (event: Event) => {
    const detail = (event as CustomEvent<{ message?: string; type?: string }>).detail;
    if (detail?.message && (detail.type === "error" || detail.type === "warning" || /error|not found|failed/i.test(detail.message))) pushLog(detail.message);
  },
]);
let scopedListeners: { activate: () => void; resetEpoch: () => void } = { activate: () => {}, resetEpoch: () => {} };

function stopAndClearCliWorkletNodes(): void {
  const iter = _ReflectApply(_SetValues, activeWorkletNodes, []) as IterableIterator<AudioWorkletNode>;
  const snapshot: AudioWorkletNode[] = [];
  for (;;) {
    const step = _ReflectApply(_SetIterNext, iter, []) as IteratorResult<AudioWorkletNode>;
    if (step.done) break;
    if (step.value) snapshot[snapshot.length] = step.value;
  }
  _ReflectApply(_SetClear, activeWorkletNodes, []);
  for (let i = 0; i < snapshot.length; i++) {
    const node = snapshot[i];
    let stopped = false;
    try {
      stopped = superdoughNodeLifecycle.stopWorkletNode(node);
    } catch {
      stopped = false;
    }
    if (!stopped) {
      try {
        if (_AudioNodeDisconnect) _ReflectApply(_AudioNodeDisconnect, node, []);
      } catch {
        /* ignore */
      }
      postHostWorkletStop(node);
    }
  }
}

function closeUntrustedCliContexts(): void {
  stopAndClearCliWorkletNodes();
  const iter = _ReflectApply(_MapEntries, untrustedAudioContexts, []) as IterableIterator<[AudioContext, (() => void) | undefined]>;
  for (;;) {
    const step = _ReflectApply(_MapIterNext, iter, []) as IteratorResult<[AudioContext, (() => void) | undefined]>;
    if (step.done) break;
    const [ctx, releaseSlot] = step.value;
    if (ctx && _AudioContextClose) {
      try {
        const p = _ReflectApply(_AudioContextClose, ctx, []) as Promise<void> | undefined;
        if (p && typeof p === "object") _ReflectApply(_PromiseCatch, p, [() => {}]);
      } catch {
        /* ignore */
      }
    }
    try {
      releaseSlot?.();
    } catch {
      /* ignore */
    }
  }
  _ReflectApply(_MapClear, untrustedAudioContexts, []);
  const offIter = _ReflectApply(_MapEntries, untrustedOfflineDrains, []) as IterableIterator<[OfflineAudioContext, () => void]>;
  for (;;) {
    const step = _ReflectApply(_MapIterNext, offIter, []) as IteratorResult<[OfflineAudioContext, () => void]>;
    if (step.done) break;
    const [, drainUntrusted] = step.value;
    try {
      drainUntrusted();
    } catch {
      /* ignore */
    }
  }
  _ReflectApply(_MapClear, untrustedOfflineDrains, []);
}

let globalScrubCorrupted = false;

function scrubUntrustedCliGlobals(): void {
  globalDefineGuard?.scrubBlockedProtos();
  if (globalBaselineScrubber && !globalBaselineScrubber.scrub()) {
    globalScrubCorrupted = true;
  }
}

function drainCliEvalTimers(): void {
  const drain = (map: Map<number, number>, cancel: (id: number) => void) => {
    const iter = _ReflectApply(_MapEntries, map, []) as IterableIterator<[number, number]>;
    for (;;) {
      const step = _ReflectApply(_MapIterNext, iter, []) as IteratorResult<[number, number]>;
      if (step.done) break;
      try {
        cancel(step.value[0]);
      } catch {
        /* ignore */
      }
    }
    _ReflectApply(_MapClear, map, []);
  };
  drain(evalTimeouts, (id) => _clearTimeout(id));
  drain(evalIntervals, (id) => _clearInterval(id));
  if (_cancelAnimationFrame) drain(evalRafs, (id) => _cancelAnimationFrame(id));
}

let evalLoaderAbortCtrl: AbortController | null = null;
function currentEvalLoaderSignal(): AbortSignal | undefined {
  if (!_AbortController) return undefined;
  if (!evalLoaderAbortCtrl) evalLoaderAbortCtrl = new _AbortController();
  return _AbortControllerSignalGet
    ? (_ReflectApply(_AbortControllerSignalGet, evalLoaderAbortCtrl, []) as AbortSignal)
    : evalLoaderAbortCtrl.signal;
}
function abortCliEvalLoaderFetches(): void {
  const prev = evalLoaderAbortCtrl;
  evalLoaderAbortCtrl = null;
  if (prev) {
    try {
      if (_AbortControllerAbort) _ReflectApply(_AbortControllerAbort, prev, []);
      else prev.abort();
    } catch {
      /* ignore */
    }
  }
  resetStrudelSoundMapLoadQueue(webaudio.soundMap as SuperdoughSoundMapLike);
}

let hostAudioRenderActive = false;
let resetSamplerCachesFn: (() => void) | null = null;
let resetSoundfontCachesFn: (() => void) | null = null;

function resetCliEvalIsolation(): void {
  scopedListeners.resetEpoch();
  evalEpoch++;
  evalExecutionActive = false;
  evalActive = false;
  hostAudioRenderActive = false;
  abortCliEvalLoaderFetches();
  clearStrudelIrFetchPermits();
  resetStrudelCutGroups();
  drainCliEvalTimers();
  closeUntrustedCliContexts();
  if (audioBudget.liveSamples() >= _MathFloor(audioBudget.maxSamples * 0.5)) {
    if (resetSamplerCachesFn) {
      try {
        _ReflectApply(resetSamplerCachesFn, undefined, []);
      } catch {
        /* ignore */
      }
    }
    if (resetSoundfontCachesFn) {
      try {
        _ReflectApply(resetSoundfontCachesFn, undefined, []);
      } catch {
        /* ignore */
      }
    }
  }
  graphicsGuards.revokeTrackedBlobUrls();
  scrubUntrustedCliGlobals();
}

async function drainAndResetCliEvalIsolation(): Promise<void> {
  // First reset immediately increments `evalEpoch` and sets `evalActive = false`:
  // - All platform async APIs (`Blob.*`, `Response.*`, `Request.*`, `fetch`, `ReadableStream*`,
  //   `createImageBitmap`, `decodeAudioData`, `AudioWorklet.addModule`, `FontFace`, `CSSStyleSheet.replace`,
  //   timers, `queueMicrotask`) are epoch-bound via `installReusedFrameAsyncGuards` / `cliAsyncEpoch`
  //   / `installCliEvalTimers`, so any delayed completion from the prior epoch stays permanently
  //   cancelled even if it settles after a later host operation begins.
  // - Yielding one macrotask (`_sleep(0)`) drains the entire synchronous pure-JS microtask checkpoint
  //   (`Promise.resolve().then(...)` chains of any length) while `evalActive === false` so they cannot
  //   start new epoch-N+1 async operations when `fontChecks`/`renderVoices` next flips `evalActive = true`.
  // - The second reset scrubs any DOM/global/Blob-URL side effects left by those draining microtasks
  //   and advances `evalEpoch` again before returning control to the next host phase.
  resetCliEvalIsolation();
  await _sleep(0);
  resetCliEvalIsolation();
}

function installCliEvalTimers(): void {
  const defineTimer = (name: string, fn: (...args: unknown[]) => unknown) => {
    const desc = _ObjectGetOwnPropertyDescriptor(globalThis, name);
    if (desc && desc.configurable === false) return;
    _ObjectDefineProperty(globalThis, name, {
      configurable: false,
      writable: false,
      enumerable: desc?.enumerable ?? true,
      value: fn,
    });
  };
  defineTimer("setTimeout", function setTimeout(cb: unknown, delay?: unknown, ...rest: unknown[]) {
    if (typeof cb !== "function") throw new _Error("Render host setTimeout() requires a function callback.");
    if (inQueryArcDepth > 0 || (!evalExecutionActive && activeToneContext === null)) {
      throw new _Error("Render host setTimeout() is disabled outside active evaluation.");
    }
    const msRaw = _Number(delay ?? 0);
    const ms = _isFinite(msRaw) && msRaw > 0 ? _MathMin(msRaw, 60_000) : 0;
    if (_mapSize(evalTimeouts) + pendingEvalTimeouts >= MAX_EVAL_TIMERS) {
      throw new _Error("Render host setTimeout() active timer limit exceeded.");
    }
    const ownerEpoch = evalEpoch;
    let handle = 0;
    pendingEvalTimeouts++;
    try {
      handle = _setTimeout(() => {
        _ReflectApply(_MapDelete, evalTimeouts, [handle]);
        if (ownerEpoch !== evalEpoch || inQueryArcDepth > 0 || (!evalExecutionActive && activeToneContext === null)) return;
        _ReflectApply(cb as (...a: unknown[]) => unknown, undefined, rest);
      }, ms) as unknown as number;
    } finally {
      pendingEvalTimeouts--;
    }
    _ReflectApply(_MapSet, evalTimeouts, [handle, ownerEpoch]);
    return handle;
  });
  defineTimer("clearTimeout", function clearTimeout(id?: unknown) {
    const n = _Number(id);
    if (_ReflectApply(_MapHas, evalTimeouts, [n]) as boolean) {
      _ReflectApply(_MapDelete, evalTimeouts, [n]);
      _clearTimeout(n);
    }
  });
  defineTimer("setInterval", function setInterval(cb: unknown, delay?: unknown, ...rest: unknown[]) {
    if (typeof cb !== "function") throw new _Error("Render host setInterval() requires a function callback.");
    if (inQueryArcDepth > 0 || (!evalExecutionActive && activeToneContext === null)) {
      throw new _Error("Render host setInterval() is disabled outside active evaluation.");
    }
    const msRaw = _Number(delay ?? 0);
    const ms = _isFinite(msRaw) && msRaw > 0 ? _MathMax(16, _MathMin(msRaw, 60_000)) : 16;
    if (_mapSize(evalIntervals) + pendingEvalIntervals >= MAX_EVAL_TIMERS) {
      throw new _Error("Render host setInterval() active timer limit exceeded.");
    }
    const ownerEpoch = evalEpoch;
    let handle = 0;
    pendingEvalIntervals++;
    try {
      handle = _setInterval(() => {
        if (ownerEpoch !== evalEpoch || inQueryArcDepth > 0 || (!evalExecutionActive && activeToneContext === null)) {
          _ReflectApply(_MapDelete, evalIntervals, [handle]);
          _clearInterval(handle);
          return;
        }
        _ReflectApply(cb as (...a: unknown[]) => unknown, undefined, rest);
      }, ms) as unknown as number;
    } finally {
      pendingEvalIntervals--;
    }
    _ReflectApply(_MapSet, evalIntervals, [handle, ownerEpoch]);
    return handle;
  });
  defineTimer("clearInterval", function clearInterval(id?: unknown) {
    const n = _Number(id);
    if (_ReflectApply(_MapHas, evalIntervals, [n]) as boolean) {
      _ReflectApply(_MapDelete, evalIntervals, [n]);
      _clearInterval(n);
    }
  });
  if (_requestAnimationFrame && _cancelAnimationFrame) {
    const scopedRaf = function requestAnimationFrame(cb: unknown) {
      if (typeof cb !== "function") throw new _Error("Render host requestAnimationFrame() requires a function callback.");
      if (inQueryArcDepth > 0 || (!evalExecutionActive && activeToneContext === null)) {
        throw new _Error("Render host requestAnimationFrame() is disabled outside active evaluation.");
      }
      if (_mapSize(evalRafs) + pendingEvalRafs >= MAX_EVAL_TIMERS) {
        throw new _Error("Render host requestAnimationFrame() active callback limit exceeded.");
      }
      const ownerEpoch = evalEpoch;
      let handle = 0;
      pendingEvalRafs++;
      try {
        handle = _requestAnimationFrame((ts: number) => {
          _ReflectApply(_MapDelete, evalRafs, [handle]);
          if (ownerEpoch !== evalEpoch || inQueryArcDepth > 0 || (!evalExecutionActive && activeToneContext === null)) return;
          _ReflectApply(cb as (t: number) => unknown, undefined, [ts]);
        });
      } finally {
        pendingEvalRafs--;
      }
      _ReflectApply(_MapSet, evalRafs, [handle, ownerEpoch]);
      return handle;
    };
    const scopedCancelRaf = function cancelAnimationFrame(id?: unknown) {
      const n = _Number(id);
      if (_ReflectApply(_MapHas, evalRafs, [n]) as boolean) {
        _ReflectApply(_MapDelete, evalRafs, [n]);
        _cancelAnimationFrame(n);
      }
    };
    defineTimer("requestAnimationFrame", scopedRaf);
    defineTimer("cancelAnimationFrame", scopedCancelRaf);
    if ("webkitRequestAnimationFrame" in globalThis) defineTimer("webkitRequestAnimationFrame", scopedRaf);
    if ("webkitCancelAnimationFrame" in globalThis) defineTimer("webkitCancelAnimationFrame", scopedCancelRaf);
  }
  if (_queueMicrotask) {
    defineTimer("queueMicrotask", function queueMicrotask(cb: unknown) {
      if (typeof cb !== "function") throw new _Error("Render host queueMicrotask() requires a function callback.");
      if (inQueryArcDepth > 0 || !evalActive) {
        throw new _Error("Render host queueMicrotask() is disabled outside active evaluation.");
      }
      const ownerEpoch = evalEpoch;
      _queueMicrotask(() => {
        if (ownerEpoch !== evalEpoch || inQueryArcDepth > 0 || !evalActive) return;
        _ReflectApply(cb as () => unknown, undefined, []);
      });
    });
  }
}
// `lockSandboxBuiltins()` inside `init()` installs override-safe `Object.prototype.then` /
// `Array.prototype.then` locks before evaluating any untrusted Strudel code.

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
const MAX_PAGE_STORED_RESULTS = 2;
const MAX_PAGE_STORED_FRAMES = MAX_PAGE_STEREO_FRAMES;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const METER_UNITS = new Set([1, 2, 4, 8, 16, 32]);
const MAX_RENDER_SBD_TRIGGERS = 2048;
let renderZzfxSecondsUsed = 0;
let renderSbdTriggersUsed = 0;
let renderCrackleTriggersUsed = 0;
let renderPeriodicWaveHarmonicsUsed = 0;
let renderReversedSampleTriggersUsed = 0;
let resetCoreTimelines: () => void = () => {};

function lookupKnown<T>(map: Record<string, T> | null | undefined, name: string): T | undefined {
  return map && _ObjectHasOwn(map, name) ? map[name] : undefined;
}

const warn = console.warn.bind(console);
console.warn = (...args: unknown[]) => {
  pushLog(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "));
  warn(...args);
};

// --- Strudel scope (mirrors @strudel/core repl's injected helpers) ---
let cps = 0.5;
let cpsLocked = false;
let lastRejectedCps: number | undefined;
/** setMaxPolyphony(n) from the code; offline renders otherwise never steal voices. */
let userPolyphony: number | undefined;
/** setMeter(11, 8) / setMeter("11/8") from the code: only used to report bpm. */
let userMeter: [number, number] | undefined;
/** Layers passed to stack()/arrange() during the last evaluation, for `check`. */
let recordedLayers: Array<{ group: number; index: number; of: number; kind: string; pattern: StrudelPattern }> = [];
let recordedGroups = 0;
let recording = false;
const pPatterns = new _Map<string, StrudelPattern>();
let anonymousIndex = 0;
let allTransforms: Array<(p: StrudelPattern) => StrudelPattern> = [];
let eachTransform: ((p: StrudelPattern) => StrudelPattern) | undefined;
const pendingLoads: Array<Promise<unknown>> = [];
const unpure = (value: unknown): number => {
  const v = value as { _Pattern?: boolean; __pure?: number } | number;
  return typeof v === "object" && v?._Pattern ? _Number(v.__pure) : _Number(v);
};
const track = <T>(promise: Promise<T>, isStillValid?: () => boolean): Promise<T> => {
  const gated = isStillValid
    ? new _Promise<T>((resolve, reject) => {
        _ReflectApply(_PromiseThen, promise, [
          (val: T) => {
            if (!isStillValid()) return;
            resolve(val);
          },
          (err: unknown) => {
            if (!isStillValid()) return;
            reject(err);
          },
        ]);
      })
    : promise;
  _ReflectApply(_PromiseThen, gated, [() => {}, () => {}]);
  _ReflectApply(_arrayPush, pendingLoads, [gated]);
  return gated;
};
const resetScope = () => {
  _ReflectApply(_MapClear, pPatterns, []);
  anonymousIndex = 0;
  allTransforms = [];
  eachTransform = undefined;
};

let initialized: Promise<void> | null = null;
function init(): Promise<void> {
  return (initialized ??= (async () => {
    mini.miniAllStrings();
    const applyCps = (next: number) => {
      if (!evalExecutionActive || cpsLocked) return;
      if (!_isFinite(next) || next < MIN_STRUDEL_CPS || next > MAX_PAGE_CPS) {
        lastRejectedCps = next;
        return;
      }
      cps = next;
    };
    const extras = {
      setcps: (v: unknown) => {
        applyCps(unpure(v));
        return core.silence;
      },
      setcpm: (v: unknown) => {
        applyCps(unpure(v) / 60);
        return core.silence;
      },
      hush: () => {
        if (evalExecutionActive) resetScope();
        return core.silence;
      },
      all: (transform: (p: StrudelPattern) => StrudelPattern) => {
        if (!evalExecutionActive) return core.silence;
        if (allTransforms.length >= MAX_PAGE_ALL_TRANSFORMS) throw new _Error(`too many all() transforms (limit ${MAX_PAGE_ALL_TRANSFORMS})`);
        _ReflectApply(_arrayPush, allTransforms, [transform]);
        return core.silence;
      },
      each: (transform: (p: StrudelPattern) => StrudelPattern) => {
        if (evalExecutionActive) eachTransform = transform;
        return core.silence;
      },
      setMeter: (beats: unknown, unit?: unknown) => {
        if (!evalExecutionActive) return core.silence;
        const m = typeof beats === "string" ? /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(beats) : null;
        const b = m ? _Number(m[1]) : _MathFloor(unpure(beats));
        const u = m ? _Number(m[2]) : _MathFloor(unpure(unit ?? 4));
        if (_isInteger(b) && b >= 1 && b <= 32 && METER_UNITS.has(u)) userMeter = [b, u];
        return core.silence;
      },
      stack: (...layers: StrudelPattern[]) => {
        if (recording && recordedLayers.length < MAX_PAGE_RECORDED_LAYERS) {
          const group = ++recordedGroups;
          for (let i = 0; i < layers.length; i++) {
            const pattern = layers[i];
            if (recordedLayers.length < MAX_PAGE_RECORDED_LAYERS && core.isPattern(pattern)) {
              _ReflectApply(_arrayPush, recordedLayers, [{ group, index: i + 1, of: layers.length, kind: "stack", pattern }]);
            }
          }
        }
        return core.stack(...layers);
      },
      arrange: (...sections: Array<[number, StrudelPattern]>) => {
        if (recording && recordedLayers.length < MAX_PAGE_RECORDED_LAYERS) {
          const group = ++recordedGroups;
          for (let i = 0; i < sections.length; i++) {
            const section = sections[i];
            if (recordedLayers.length < MAX_PAGE_RECORDED_LAYERS && _ArrayIsArray(section) && core.isPattern(section[1])) {
              _ReflectApply(_arrayPush, recordedLayers, [{ group, index: i + 1, of: sections.length, kind: "arrange section", pattern: section[1] }]);
            }
          }
        }
        return core.arrange(...sections);
      },
      setMaxPolyphony: (n: unknown) => {
        if (!evalExecutionActive) return core.silence;
        const v = _MathFloor(unpure(n));
        userPolyphony = _isFinite(v) && v > 0 ? _MathMin(1024, v) : undefined;
        return core.silence;
      },
      samples: wrapStrudelSamples(webaudio.samples as (...args: unknown[]) => unknown, {
        getSoundMap: () => webaudio.soundMap as SuperdoughSoundMapLike,
        hapOptions: {
          getSoundMap: () => webaudio.soundMap as SuperdoughSoundMapLike,
          onVoiceHandle: captureTrustedVoiceHandle,
        },
        fetchRemoteSampleMapJson: true,
        getSignal: () => currentEvalLoaderSignal(),
        beforeCall: () => {
          if (!evalExecutionActive) {
            throw new _Error("samples() is only permitted during active pattern evaluation.");
          }
          if (pendingLoads.length >= MAX_PAGE_PENDING_LOADS) {
            throw new _Error(`too many samples() calls (limit ${MAX_PAGE_PENDING_LOADS})`);
          }
          const callEpoch = evalEpoch;
          return () => evalEpoch === callEpoch && evalActive;
        },
        trackPromise: track,
      }),
      aliasBank: wrapStrudelAliasBank(webaudio.aliasBank as (...args: unknown[]) => unknown, {
        getSoundMap: () => webaudio.soundMap as SuperdoughSoundMapLike,
        hapOptions: {
          getSoundMap: () => webaudio.soundMap as SuperdoughSoundMapLike,
          onVoiceHandle: captureTrustedVoiceHandle,
        },
        fetchRemoteAliasJson: true,
        getSignal: () => currentEvalLoaderSignal(),
        beforeCall: () => {
          if (!evalExecutionActive) {
            throw new _Error("aliasBank() is only permitted during active pattern evaluation.");
          }
          if (pendingLoads.length >= MAX_PAGE_PENDING_LOADS) {
            throw new _Error(`too many aliasBank() calls (limit ${MAX_PAGE_PENDING_LOADS})`);
          }
          const callEpoch = evalEpoch;
          return () => evalEpoch === callEpoch && evalActive;
        },
        trackPromise: track,
      }),
    };
    Object.assign(extras, { setCps: extras.setcps, setCpm: extras.setcpm });
    installStrudelTuning(core.register);
    await core.evalScope(core, mini, tonal, webaudio, soundfonts, extras);
    _chordFn = (globalThis as unknown as { chord?: (s: string) => { voicing(): StrudelPattern } }).chord;
    installTimeSpanBudgetGuard();
    const proto = core.Pattern.prototype as Record<string, unknown>;
    for (const lockedHelper of ["setMaxPolyphony", "samples", "aliasBank"] as const) {
      _ObjectDefineProperty(globalThis, lockedHelper, {
        value: extras[lockedHelper],
        writable: false,
        configurable: false,
        enumerable: true,
      });
    }
    const baseHref = typeof location !== "undefined" ? location.href : undefined;
    installSuperdoughLoadLoggerHook((globalThis as Record<string, unknown>).setLogger, { baseHref });
    lockdownStrudelScope({
      patternProto: proto,
      sanitizedScopeOverrides: {
        setMaxPolyphony: extras.setMaxPolyphony,
        samples: extras.samples,
        aliasBank: extras.aliasBank,
      },
    });
    proto.p = function (this: StrudelPattern, id: string | number) {
      if (!evalExecutionActive || !core.isPattern(this)) return core.silence;
      let key = _String(id);
      if (key.startsWith("_") || key.endsWith("_")) return core.silence;
      if (key.includes("$")) key = `${key}${anonymousIndex++}`;
      if (!_ReflectApply(_MapHas, pPatterns, [key]) && _mapSize(pPatterns) >= MAX_PAGE_P_PATTERNS) {
        throw new _Error(`too many named patterns (limit ${MAX_PAGE_P_PATTERNS})`);
      }
      _ReflectApply(_MapSet, pPatterns, [key, this]);
      return this;
    };
    proto.q = () => core.silence;
    for (let i = 1; i < 10; i++) {
      _ObjectDefineProperty(proto, `d${i}`, { get() { return (this as { p(id: number): unknown }).p(i); }, configurable: true });
      _ObjectDefineProperty(proto, `p${i}`, { get() { return (this as { p(id: number): unknown }).p(i); }, configurable: true });
      proto[`q${i}`] = core.silence;
    }
    // Visual-only methods are already locked as no-ops returning `this` by lockdownStrudelScope().
    core.register("cpm", function (value: number, pat: { _fast(n: number): unknown }) {
      const n = _Number(value);
      const effectiveCps = n / 60;
      const factor = effectiveCps / cps;
      if (
        !_isFinite(effectiveCps) ||
        effectiveCps < MIN_STRUDEL_CPS ||
        effectiveCps > MAX_PAGE_CPS ||
        !_isFinite(factor) ||
        factor <= 0 ||
        factor > MAX_PAGE_CPS / MIN_STRUDEL_CPS
      ) {
        throw new _Error(`Invalid cpm factor: ${value}`);
      }
      return pat._fast(factor);
    });
    core.setTime(() => 0);
    const _resetTimelines =
      typeof (core as unknown as { reset_timelines?: () => void }).reset_timelines === "function"
        ? (core as unknown as { reset_timelines: () => void }).reset_timelines
        : null;
    const _resetVoicings =
      typeof (tonal as unknown as { resetVoicings?: () => void }).resetVoicings === "function"
        ? (tonal as unknown as { resetVoicings: () => void }).resetVoicings
        : null;
    resetSamplerCachesFn =
      typeof (webaudio as unknown as { resetSamplerCaches?: () => void }).resetSamplerCaches === "function"
        ? (webaudio as unknown as { resetSamplerCaches: () => void }).resetSamplerCaches
        : null;
    resetSoundfontCachesFn =
      typeof (soundfonts as unknown as { resetSoundfontCaches?: () => void }).resetSoundfontCaches === "function"
        ? (soundfonts as unknown as { resetSoundfontCaches: () => void }).resetSoundfontCaches
        : null;
    resetCoreTimelines = () => {
      if (_resetTimelines) {
        try {
          _ReflectApply(_resetTimelines, undefined, []);
        } catch {
          /* ignore */
        }
      }
      if (_resetVoicings) {
        try {
          _ReflectApply(_resetVoicings, undefined, []);
        } catch {
          /* ignore */
        }
      }
    };
    webaudio.registerSynthSounds();
    webaudio.registerZZFXSounds?.();
    soundfonts.registerSoundfonts();
    hardenSuperdoughSoundMap(webaudio.soundMap as SuperdoughSoundMapLike, {
      getSoundMap: () => webaudio.soundMap as SuperdoughSoundMapLike,
      consumeZzfxSeconds: (sec) => {
        if (!_isFinite(sec) || sec < 0 || renderZzfxSecondsUsed + sec > MAX_STRUDEL_CUMULATIVE_ZZFX_SECONDS) {
          return false;
        }
        renderZzfxSecondsUsed += sec;
        return true;
      },
      beforeVoiceTrigger: (_t, val, soundName, meta) => {
        if (soundName === "sbd") {
          if (++renderSbdTriggersUsed > MAX_RENDER_SBD_TRIGGERS) {
            throw new _Error(`sbd trigger count exceeds per-render safety limit (${MAX_RENDER_SBD_TRIGGERS}).`);
          }
        } else if (soundName === "crackle") {
          if (++renderCrackleTriggersUsed > MAX_STRUDEL_CRACKLE_TRIGGERS) {
            throw new _Error(`crackle trigger count exceeds per-render safety limit (${MAX_STRUDEL_CRACKLE_TRIGGERS}).`);
          }
        }
        const harmonics = countStrudelPeriodicWaveHarmonics(val, soundName);
        if (harmonics > 0) {
          renderPeriodicWaveHarmonicsUsed += harmonics;
          if (renderPeriodicWaveHarmonicsUsed > MAX_STRUDEL_PERIODIC_WAVE_HARMONICS) {
            throw new _Error(
              `custom waveform harmonic synthesis exceeds per-render safety limit (${MAX_STRUDEL_PERIODIC_WAVE_HARMONICS}).`,
            );
          }
        }
        if (meta?.isSample && val && typeof val === "object") {
          const speed = (val as Record<string, unknown>).speed;
          if (typeof speed === "number" && _isFinite(speed) && speed < 0) {
            if (++renderReversedSampleTriggersUsed > MAX_STRUDEL_REVERSED_SAMPLE_TRIGGERS) {
              throw new _Error(
                `reversed sample trigger count exceeds per-render safety limit (${MAX_STRUDEL_REVERSED_SAMPLE_TRIGGERS}).`,
              );
            }
          }
        }
      },
      onVoiceHandle: captureTrustedVoiceHandle,
    });
    captureStrudelSoundMapBaseline(webaudio.soundMap as SuperdoughSoundMapLike);
    origPatternSeedFn =
      typeof proto.seed === "function"
        ? (proto.seed as (this: StrudelPattern, seed: number) => StrudelPattern)
        : null;
    // Re-assert and seal Pattern/State/Hap/TimeSpan/Fraction prototypes AND lock all allowed
    // Strudel scope globals on `globalThis`/`strudelScope` after soundfont registration so
    // untrusted code cannot poison `.seed()`, `.voicing()`, `.withValue()`, `.p()`, `.cpm()`,
    // or global helpers (`s`, `note`, `stack`, `setcps`, etc.) across reused render-page calls.
    lockdownStrudelPatternPrototype(proto, { sealAll: true });
    lockdownStrudelScope({
      patternProto: proto,
      sealPatternProto: true,
      lockScopeGlobals: true,
      extraSealedProtos: [
        core.State?.prototype,
        core.Hap?.prototype,
        core.TimeSpan?.prototype,
        core.Fraction?.prototype,
        (core.Fraction as { _original?: { prototype?: unknown } } | undefined)?._original?.prototype,
        (() => {
          if (typeof core.Fraction !== "function") return undefined;
          try {
            const inst = (core.Fraction as (n: number) => unknown)(0);
            return inst && typeof inst === "object" ? Object.getPrototypeOf(inst) : undefined;
          } catch {
            return undefined;
          }
        })(),
      ],
    });
    // Disable reused-frame observers/animation/idle APIs inside init() (after Playwright's
    // openPage() waitForFunction has completed, which needs MutationObserver, and before any
    // untrusted Strudel code can ever execute). Seal each constructor's prototype and scrub
    // `.constructor` BEFORE removing the global so any surfaced instance cannot resurrect the
    // constructor or smuggle cross-epoch expandos.
    lockCustomElementRegistry("the render host");
    const deferredOnHandlerGlobals = new Set(["Animation", "CSSAnimation", "CSSTransition", "FileReader"]);
    for (let i = 0; i < REUSED_FRAME_BLOCKED_OBSERVERS.length; i++) {
      const k = REUSED_FRAME_BLOCKED_OBSERVERS[i];
      try {
        const ctor = (globalThis as Record<string, unknown>)[k];
        const proto =
          typeof ctor === "function" ? ((ctor as { prototype?: Record<string, unknown> }).prototype ?? null) : null;
        if (proto && typeof proto === "object") {
          const skipOn = deferredOnHandlerGlobals.has(k);
          const ctorDesc = Object.getOwnPropertyDescriptor(proto, "constructor");
          if (!ctorDesc || ctorDesc.configurable !== false) {
            try {
              _ObjectDefineProperty(proto, "constructor", {
                value: undefined,
                writable: false,
                configurable: false,
                enumerable: false,
              });
            } catch {
              /* ignore */
            }
          }
          for (const pk of Reflect.ownKeys(proto)) {
            if (skipOn && typeof pk === "string" && pk.length > 2 && pk.startsWith("on")) continue;
            const pd = Object.getOwnPropertyDescriptor(proto, pk);
            if (!pd) continue;
            for (const fn of [pd.value, pd.get, pd.set]) {
              if (typeof fn !== "function") continue;
              try {
                for (const fk of Reflect.ownKeys(fn)) {
                  const fd = Object.getOwnPropertyDescriptor(fn, fk);
                  if (!fd || fd.configurable === false) continue;
                  if ("get" in fd || "set" in fd) {
                    _ObjectDefineProperty(fn, fk, {
                      configurable: false,
                      enumerable: fd.enumerable ?? false,
                      get: fd.get,
                      set: fd.set,
                    });
                  } else {
                    _ObjectDefineProperty(fn, fk, {
                      configurable: false,
                      writable: false,
                      enumerable: fd.enumerable ?? false,
                      value: fd.value,
                    });
                  }
                }
                const fpDesc = Object.getOwnPropertyDescriptor(fn, "prototype");
                if (
                  fpDesc &&
                  "value" in fpDesc &&
                  fpDesc.value &&
                  typeof fpDesc.value === "object" &&
                  Object.isExtensible(fpDesc.value)
                ) {
                  Object.preventExtensions(fpDesc.value);
                }
                if (Object.isExtensible(fn)) Object.preventExtensions(fn);
              } catch {
                /* ignore */
              }
            }
            if (pd.configurable === false) continue;
            try {
              if ("get" in pd || "set" in pd) {
                _ObjectDefineProperty(proto, pk, {
                  configurable: false,
                  enumerable: pd.enumerable ?? false,
                  get: pd.get,
                  set: pd.set,
                });
              } else {
                _ObjectDefineProperty(proto, pk, {
                  configurable: false,
                  writable: false,
                  enumerable: pd.enumerable ?? false,
                  value: pd.value,
                });
              }
            } catch {
              /* ignore */
            }
          }
          if (Object.isExtensible(proto)) Object.preventExtensions(proto);
        }
      } catch {
        /* ignore */
      }
      try {
        _ObjectDefineProperty(globalThis, k, {
          value: undefined,
          writable: false,
          configurable: false,
          enumerable: false,
        });
      } catch {
        /* ignore non-configurable host global */
      }
    }
    try {
      _ObjectDefineProperty(globalThis, "XMLHttpRequest", {
        value: undefined,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    } catch {
      /* ignore non-configurable host global */
    }
    // Restrict global `fetch` to host-initiated Superdough/soundfont audio loading during
    // `renderVoices()` only (matching desktop `strudel/main.ts` so untrusted pattern code
    // cannot issue raw `fetch()` calls during `evaluate()` or `queryArc()`).
    installStrudelFetchGuard({
      getSoundMap: () => webaudio.soundMap as SuperdoughSoundMapLike,
      baseHref,
      allowFetch: (href) =>
        hostAudioRenderActive &&
        !evalExecutionActive &&
        inQueryArcDepth === 0 &&
        (isStrudelHostFetchActive() || consumeArmedSuperdoughIrFetch(href)),
    });
    // Seal JS built-in constructors, prototypes (including String.prototype after miniAllStrings(),
    // Object/Array/Map/Set/WeakRef/Promise/Function/Number/RegExp/Math/JSON/Error/TypedArray),
    // and iterator prototypes before any untrusted Strudel code executes.
    installReusedFrameAsyncGuards({
      label: "the render host",
      getEpoch: () => evalEpoch,
      isActive: () => evalActive && inQueryArcDepth === 0,
      scopeFetch: true,
    });
    installCliEvalTimers();
    scopedListeners.activate();
    globalDefineGuard = installGlobalDefineGuard({ label: "the render host" });
    installDynamicImportGuard({ label: "the render host" });
    lockSandboxBuiltins();
    globalBaselineScrubber = createGlobalBaselineScrubber();
    globalDefineGuard.enable();
    trackUntrustedContexts = true;
  })().catch((error) => {
    // A failed setup must not poison later calls: let the next init() retry.
    initialized = null;
    throw error;
  }));
}

async function evaluateCode(code: string, cpsOverride?: number): Promise<{ pattern: StrudelPattern | null; error: string | null; cps: number }> {
  await init();
  resetCliEvalIsolation();
  if (globalScrubCorrupted) {
    return { pattern: null, error: "Render host sandbox globals could not be restored; reload required.", cps: 0.5 };
  }
  resetCoreTimelines();
  renderZzfxSecondsUsed = 0;
  renderSbdTriggersUsed = 0;
  renderCrackleTriggersUsed = 0;
  renderPeriodicWaveHarmonicsUsed = 0;
  renderReversedSampleTriggersUsed = 0;
  resetStrudelSoundMapToBaseline(webaudio.soundMap as SuperdoughSoundMapLike);
  resetScope();
  cps = 0.5;
  cpsLocked = false;
  lastRejectedCps = undefined;
  userPolyphony = undefined;
  userMeter = undefined;
  recordedLayers = [];
  recordedGroups = 0;
  if (cpsOverride && cpsOverride > 0) {
    cps = cpsOverride;
    cpsLocked = true;
  }
  pendingLoads.length = 0;
  evalActive = true;
  evalExecutionActive = true;
  try {
    installTimeSpanBudgetGuard();
    recording = true;
    const prevEvalSingleCap = activeSingleSpanCap;
    const prevEvalSpanBudget = activeSpanBudget;
    const prevEvalOpBudget = activeOpBudget;
    const prevEvalBudgetErr = activeBudgetError;
    activeSingleSpanCap = MAX_DEFAULT_SPAN_CYCLES;
    activeSpanBudget = 65_536;
    activeOpBudget = 250_000;
    activeBudgetError = null;
    let pattern: StrudelPattern;
    try {
      assertNoDynamicImport(code, "the render host");
      ({ pattern } = (await core.evaluate(code, transpilerModule.transpiler)) as { pattern: StrudelPattern });
      if (activeBudgetError) throw activeBudgetError;
    } finally {
      activeSingleSpanCap = prevEvalSingleCap;
      activeSpanBudget = prevEvalSpanBudget;
      activeOpBudget = prevEvalOpBudget;
      activeBudgetError = prevEvalBudgetErr;
      recording = false;
    }
    const loads = await _PromiseAllSettled(pendingLoads);
    for (let i = 0; i < loads.length; i++) {
      const load = loads[i];
      if (load.status === "rejected") pushLog(`sample bank failed to load: ${safeExtractErrorMessage(load.reason)}`);
    }
    if (_mapSize(pPatterns)) {
      let patterns: StrudelPattern[] = [];
      let soloActive = false;
      const entries = _ReflectApply(_MapEntries, pPatterns, []) as IterableIterator<[string, StrudelPattern]>;
      for (;;) {
        const step = _ReflectApply(_MapIterNext, entries, []) as IteratorResult<[string, StrudelPattern]>;
        if (step.done) break;
        const [key, value] = step.value;
        const solo = key.length > 1 && key.startsWith("S");
        if (solo && !soloActive) {
          patterns = [];
          soloActive = true;
        }
        if (!soloActive || solo) _ReflectApply(_arrayPush, patterns, [value.withState((state) => state.setControls({ id: key }))]);
      }
      if (eachTransform) patterns = _ReflectApply(_arrayMap, patterns, [(p: StrudelPattern) => eachTransform!(p)]) as StrudelPattern[];
      pattern = core.stack(...patterns);
    } else if (eachTransform) pattern = eachTransform(pattern);
    for (let i = 0; i < allTransforms.length; i++) pattern = allTransforms[i](pattern);
    if (!core.isPattern(pattern)) return nullProto({ pattern: null, error: "Code did not produce a Strudel pattern. End with a pattern expression (e.g. stack(...)) or use $: labels.", cps });
    if (lastRejectedCps !== undefined) {
      return nullProto({ pattern: null, error: `Invalid tempo: cps=${lastRejectedCps}. Use setcpm(BPM/4) or setcps(n) between ${MIN_STRUDEL_CPS.toFixed(4)} and ${MAX_PAGE_CPS} cps.`, cps: lastRejectedCps });
    }
    if (!_isFinite(cps) || cps < MIN_STRUDEL_CPS || cps > MAX_PAGE_CPS) {
      return nullProto({ pattern: null, error: `Invalid tempo: cps=${cps}. Use setcpm(BPM/4) or setcps(n) between ${MIN_STRUDEL_CPS.toFixed(4)} and ${MAX_PAGE_CPS} cps.`, cps });
    }
    return nullProto({ pattern, error: null, cps });
  } catch (error) {
    let message = safeExtractErrorMessage(error);
    if (/\[mini\] parse error/.test(message)) message += ' Hint: double quotes and backticks are mini-notation in Strudel; use single quotes for plain JS strings (labels, string concatenation).';
    return nullProto({ pattern: null, error: message, cps });
  } finally {
    // Immediately revoke untrusted timers/listeners/contexts/globals before queryArc/renderVoices runs.
    resetCliEvalIsolation();
  }
}

function soundName(value: Record<string, unknown>): string | null {
  const sCand = typeof value.s === "string" && value.s.split(":")[0] ? value.s : undefined;
  const soundCand = typeof value.sound === "string" && value.sound.split(":")[0] ? value.sound : undefined;
  let s: unknown = sCand ?? soundCand;
  if (s == null) {
    if (value.note != null || value.freq != null || value.n != null) s = "triangle";
    else return null;
  }
  let name = String(s);
  if (name.includes(":")) name = name.split(":")[0];
  if (!name) return null;
  if (typeof value.bank === "string" && value.bank) name = `${value.bank}_${name}`;
  return name.toLowerCase();
}

const PROBE_SLICE_CYCLES = 1 / 32;
const MAX_DEFAULT_SPAN_CYCLES = 250_000;

const eventCapErrors = new _WeakSet<object>();
const isEventCapError = (value: unknown): boolean =>
  typeof value === "object" && value !== null && (_ReflectApply(_WeakSetHas, eventCapErrors, [value]) as boolean);

class EventCapError extends Error {
  constructor(maxHaps: number) {
    super(`pattern produced more than ${maxHaps} events`);
    this.name = "EventCapError";
    _ReflectApply(_WeakSetAdd, eventCapErrors, [this]);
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
  const setQueryBudgetHook = (core as unknown as { setPatternQueryBudgetHook?: (fn: (cost: number) => boolean) => void })
    .setPatternQueryBudgetHook;
  if (typeof setQueryBudgetHook === "function") {
    _ReflectApply(setQueryBudgetHook, undefined, [
      (cost: number) => {
        if (activeOpBudget === null) return false;
        activeOpBudget -= cost;
        if (activeOpBudget < 0) {
          const err = new EventCapError(activeCapMaxHaps);
          activeBudgetError = err;
          throw err;
        }
        return true;
      },
    ]);
  }
  const tsProto = core.TimeSpan?.prototype as Record<string, unknown> | undefined;
  if (!tsProto) return;
  const estimateSpanCycles = createExactTimeSpanEstimator(
    core.TimeSpan as unknown as new (begin: number, end: number) => unknown,
  );
  const desc = _ObjectGetOwnPropertyDescriptor(tsProto, "spanCycles");
  if (desc?.get) {
    const origGet = desc.get;
    _ObjectDefineProperty(tsProto, "spanCycles", {
      configurable: false,
      enumerable: desc.enumerable ?? false,
      get(this: unknown) {
        const singleCap = activeSpanBudget !== null ? activeSingleSpanCap : MAX_DEFAULT_SPAN_CYCLES;
        const cap = activeSpanBudget !== null ? _MathMin(singleCap, activeSpanBudget) : singleCap;
        const est = estimateSpanCycles(this, cap);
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
  inQueryArcDepth++;
  try {
    for (let c = begin; c < end; ) {
      const next = _MathMin(end, c + 1);
      if (next - c > PROBE_SLICE_CYCLES) {
        const probe = pattern.queryArc(c, c + PROBE_SLICE_CYCLES, { _cps: cpsValue });
        if (activeBudgetError) throw activeBudgetError;
        if (!_ArrayIsArray(probe)) throw new EventCapError(maxHaps);
        // Materialize probe slice via single-pass bounded snapshot so Proxy `.length` TOCTOU
        // or hostile `hasOnset` getters cannot bypass per-slice probe caps.
        const probeCap = _MathMin(perSliceProbeCap, _MathMax(0, maxHaps - out.length));
        const probeMat = materializeGuardedStrudelHaps(probe, {
          maxHaps: probeCap,
          maxRawHaps: _MathMax(perSliceProbeCap * 2, 16384),
          onlyOnsets: true,
          maxCps: MAX_PAGE_CPS,
          maxDurationSeconds: MAX_STRUDEL_VOICE_DURATION_SECONDS,
          cps: cpsValue,
          hapOptions: { getSoundMap: () => webaudio.soundMap as SuperdoughSoundMapLike },
        });
        if (!probeMat.ok) {
          if (probeMat.reason === "limit") throw new EventCapError(maxHaps);
          throw new _Error(probeMat.message);
        }
      }
      const raw = pattern.queryArc(c, next, { _cps: cpsValue });
      if (activeBudgetError) throw activeBudgetError;
      if (!_ArrayIsArray(raw)) throw new Error("pattern.queryArc did not return an array");
      const remaining = _MathMax(0, maxHaps - out.length);
      const mat = materializeGuardedStrudelHaps(raw, {
        maxHaps: remaining,
        maxRawHaps: _MathMax(remaining * 4, 16384),
        onlyOnsets: true,
        maxCps: MAX_PAGE_CPS,
        maxDurationSeconds: MAX_STRUDEL_VOICE_DURATION_SECONDS,
        cps: cpsValue,
        hapOptions: { getSoundMap: () => webaudio.soundMap as SuperdoughSoundMapLike },
      });
      if (!mat.ok) {
        if (mat.reason === "limit") throw new EventCapError(maxHaps);
        throw new _Error(mat.message);
      }
      for (let i = 0; i < mat.haps.length; i++) {
        _ReflectApply(_arrayPush, out, [mat.haps[i]]);
      }
      c = next;
    }
  } finally {
    inQueryArcDepth--;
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

async function check(opts: { code: string; cps?: number; cycles?: number; banks?: string[]; seed?: number; chords?: string[] }): Promise<{
  ok: boolean;
  error: string | null;
  errors?: string[];
  cps?: number;
  bpm4?: number;
  secondsPerCycle?: number;
  cycles?: number;
  eventsPerCycle?: number[];
  totalEvents?: number;
  silentCycles?: number;
  sounds?: Record<string, { events: number; type: string }>;
  orbits?: number[];
  meter?: [number, number] | null;
  warnings?: string[];
  logs: string[];
}> {
  logs.length = 0;
  const bankError = await tryLoadBanks(opts.banks ?? []);
  if (bankError) return nullProto({ ok: false, error: bankError, errors: [bankError], logs: [...logs] });
  _reseed?.(opts.seed ?? 0);
  const { pattern, error, cps: tempo } = await evaluateCode(opts.code, opts.cps);
  if (!pattern) return nullProto({ ok: false, error, cps: tempo, logs: [...logs] });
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
          if (valueErrors.size < 256) valueErrors.add(`event has no sound or note: ${_JSONStringify(value).slice(0, 120)}`);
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
        if (
          c < 32 &&
          fontChecks.size < 48 &&
          entry?.data?.type === "soundfont" &&
          (value.note === undefined || typeof value.note === "string" || typeof value.note === "number")
        ) {
          const note = value.note ?? value.freq ?? value.n;
          const key = `${name}|${String(note)}|${String(value.n ?? 0)}`;
          if (!fontChecks.has(key)) fontChecks.set(key, { name, note: value.note ?? (value.freq ? undefined : "c3"), n: _Number(value.n ?? 0) || 0 });
        }
      }
    }
  } catch (err) {
    if (isEventCapError(err)) {
      queryError = `pattern produced more than ${MAX_PAGE_CHECK_HAPS} events across ${cycles} cycles`;
      truncatedByEventCap = true;
    } else {
      queryError = safeExtractErrorMessage(err);
    }
  }
  const errors = [...(queryError ? [queryError] : []), ...[...unknown].map((n) => `sound "${n}" is not loaded (check spelling, bank, or add samples(...) / --samples)`), ...valueErrors];
  const silentCycles = eventsPerCycle.filter((n) => n === 0).length;
  const warnings: string[] = [];
  // Layers that never sound: each stack()/arrange() argument queried on its own timeline,
  // bounded by a shared remaining hap, query-count, and wall-clock budget so pathological
  // layer trees cannot multiply check() CPU work across 256 recorded layers.
  if (!truncatedByEventCap) {
    const MAX_LAYER_CHECK_QUERIES = 1024;
    const MAX_LAYER_CHECK_MS = 2000;
    let layerHapsRemaining = _MathMax(0, MAX_PAGE_CHECK_HAPS - totalHaps);
    let layerQueries = 0;
    const layerStartMs = _DateNow();
    const groups = new Set(recordedLayers.map((l) => l.group));
    layerLoop: for (const layer of recordedLayers) {
      if (layerHapsRemaining <= 0 || layerQueries >= MAX_LAYER_CHECK_QUERIES || _DateNow() - layerStartMs >= MAX_LAYER_CHECK_MS) {
        break;
      }
      try {
        let count = 0;
        for (let c = 0; c < cycles && count === 0; c++) {
          if (layerHapsRemaining <= 0 || layerQueries >= MAX_LAYER_CHECK_QUERIES || _DateNow() - layerStartMs >= MAX_LAYER_CHECK_MS) {
            break layerLoop;
          }
          layerQueries++;
          const layerHaps = onsetHaps(layer.pattern, c, c + 1, tempo, layerHapsRemaining);
          count += layerHaps.length;
          layerHapsRemaining = _MathMax(0, layerHapsRemaining - _MathMax(1, layerHaps.length));
        }
        if (count === 0) warnings.push(`${layer.kind} ${layer.index} of ${layer.of}${groups.size > 1 ? ` (call ${layer.group} of ${groups.size})` : ""} produced no events in ${cycles} cycles`);
      } catch (err) {
        if (isEventCapError(err)) break layerLoop;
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
      if (!_chordFn) {
        unknownChords.push(symbol);
        continue;
      }
      const voiced = _chordFn(symbol).voicing();
      if (!core.isPattern(voiced) || !onsetHapsBounded(voiced, 0, 1, tempo, 256).length) {
        unknownChords.push(symbol);
      }
    } catch {
      unknownChords.push(symbol);
    }
  }
  if (unknownChords.length) warnings.push(`chord symbols the voicing dictionary does not know (they voice to nothing): ${unknownChords.join(", ")}. Use iReal spellings such as C^7, Cm9, C7sus, C9sus, C13sus, C7#9, C7b13, C^7#11, C7alt, Cm7b5, Co7`);
  // Drain and scrub any microtask chains, globals, DOM mutations, or queued side effects left by
  // untrusted Pattern queryArc callbacks before `fontChecks` flips `evalActive = true`.
  await drainAndResetCliEvalIsolation();
  // Soundfont zones that do not decode are played from another font variant by render; say so here.
  if (fontChecks.size && !truncatedByEventCap) {
    evalActive = true;
    hostAudioRenderActive = true;
    try {
      const ac = new _OfflineAudioContext(1, 128, 44100);
      for (const { name, note, n } of fontChecks.values()) {
        const fonts = lookupKnown(known, name)?.data?.fonts ?? [];
        const font = fonts[positiveIndex(n, fonts.length)];
        if (!font || note === undefined) continue;
        try {
          await runWithStrudelHostFetch(() => soundfonts.getFontBufferSource(font, { note }, ac));
        } catch {
          warnings.push(`${name} note ${String(note)} does not decode in font variant n=${n} (${font}); render plays it from the next font variant (set .n() to choose one)`);
        }
      }
    } finally {
      hostAudioRenderActive = false;
      evalActive = false;
    }
  }
  const soundsRecord: Record<string, { events: number; type: string }> = {};
  for (const [name, stat] of sounds) {
    if (UNSAFE_KEYS.has(name)) continue;
    _ObjectDefineProperty(soundsRecord, name, { value: stat, enumerable: true, configurable: true, writable: true });
  }
  return nullProto({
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
  });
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

const loadBankSamples = wrapStrudelSamples(webaudio.samples as (...args: unknown[]) => unknown, {
  getSoundMap: () => webaudio.soundMap as SuperdoughSoundMapLike,
  hapOptions: {
    getSoundMap: () => webaudio.soundMap as SuperdoughSoundMapLike,
    onVoiceHandle: captureTrustedVoiceHandle,
  },
  fetchRemoteSampleMapJson: true,
});
const loadBankAlias = wrapStrudelAliasBank(webaudio.aliasBank as (...args: unknown[]) => unknown, {
  getSoundMap: () => webaudio.soundMap as SuperdoughSoundMapLike,
  hapOptions: {
    getSoundMap: () => webaudio.soundMap as SuperdoughSoundMapLike,
    onVoiceHandle: captureTrustedVoiceHandle,
  },
  fetchRemoteAliasJson: true,
});
const loadedBanks = new _Set<string>();
async function loadBanks(banks: string[]): Promise<void> {
  await init();
  if (banks.length > MAX_PAGE_PENDING_LOADS) {
    throw new _Error(`too many sample banks (limit ${MAX_PAGE_PENDING_LOADS})`);
  }
  const prevActive = evalActive;
  evalActive = true;
  try {
    let addedAny = false;
    for (let i = 0; i < banks.length; i++) {
      const spec = banks[i];
      if (_ReflectApply(_SetHas, loadedBanks, [spec])) continue;
      if (!addedAny) {
        resetStrudelSoundMapToBaseline(webaudio.soundMap as SuperdoughSoundMapLike);
      }
      const isAlias = spec.startsWith("alias:");
      const url = isAlias ? spec.slice(6) : spec;
      if (isAlias) await loadBankAlias(url);
      else await loadBankSamples(url);
      _ReflectApply(_SetAdd, loadedBanks, [spec]);
      addedAny = true;
      captureStrudelSoundMapBaseline(webaudio.soundMap as SuperdoughSoundMapLike, { updateBaselineOnly: true });
    }
  } finally {
    evalActive = prevActive;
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
// Populated immediately after `installScopedEventListeners()` runs below so
// `AudioScheduledSourceNode.prototype.{addEventListener,onended}` routes all
// non-host-node and non-`"ended"` registrations through the epoch-scoped guard.
let scopedAddEventListener: typeof EventTarget.prototype.addEventListener = _EventTargetAddEventListener;
(() => {
  const proto = AudioScheduledSourceNode.prototype;
  const origOnendedGet = _ObjectGetOwnPropertyDescriptor(proto, "onended")?.get;
  const isAudioScheduledSourceNode = (node: unknown): node is AudioScheduledSourceNode => {
    if (!node || typeof node !== "object") return false;
    if (origOnendedGet) {
      try {
        _ReflectApply(origOnendedGet, node, []);
        return true;
      } catch {
        return false;
      }
    }
    return node instanceof AudioScheduledSourceNode;
  };
  const isHostAudioNode = (node: unknown): boolean => {
    if (!node || typeof node !== "object" || !_AudioNodeContextGet) return false;
    try {
      const ctx = _ReflectApply(_AudioNodeContextGet, node, []);
      return Boolean(ctx && (ctx === activeRenderContext || ctx === activeToneContext));
    } catch {
      return false;
    }
  };
  const defer = (run: () => void) => {
    if (deferEnded) _ReflectApply(_arrayPush, endedQueue, [run]);
    else run();
  };
  _ObjectDefineProperty(proto, "addEventListener", {
    configurable: false,
    writable: false,
    enumerable: true,
    value(this: AudioScheduledSourceNode, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
      if (!isAudioScheduledSourceNode(this) || type !== "ended" || !listener) {
        return _ReflectApply(scopedAddEventListener, this, [type, listener, options]);
      }
      const trustedNode = isHostAudioNode(this);
      const ownerEpoch = evalEpoch;
      const wrapped = function (this: AudioScheduledSourceNode, event: Event) {
        if (!trustedNode && (ownerEpoch !== evalEpoch || !evalActive)) return;
        defer(() => (typeof listener === "function" ? _ReflectApply(listener, this, [event]) : listener.handleEvent(event)));
      };
      const addFn = trustedNode ? _EventTargetAddEventListener : scopedAddEventListener;
      return _ReflectApply(addFn, this, [type, wrapped, options]);
    },
  });
  const handlers = new _WeakMap<
    object,
    { fn: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null; epoch: number; trusted: boolean; listenerEpoch: number }
  >();
  _ObjectDefineProperty(proto, "onended", {
    configurable: false,
    enumerable: true,
    get(this: AudioScheduledSourceNode) {
      if (!isAudioScheduledSourceNode(this)) throw new _TypeError("Illegal invocation");
      const entry = _ReflectApply(_WeakMapGet, handlers, [this]) as
        | { fn: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null; epoch: number; trusted: boolean; listenerEpoch: number }
        | undefined;
      if (!entry || (!entry.trusted && entry.epoch !== evalEpoch)) return null;
      return entry.fn ?? null;
    },
    set(this: AudioScheduledSourceNode, fn: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null) {
      if (!isAudioScheduledSourceNode(this)) throw new _TypeError("Illegal invocation");
      const trusted = isHostAudioNode(this);
      const prev = _ReflectApply(_WeakMapGet, handlers, [this]) as
        | { fn: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null; epoch: number; trusted: boolean; listenerEpoch: number }
        | undefined;
      const needsListener = !prev || (!trusted && prev.listenerEpoch !== evalEpoch);
      if (needsListener) {
        const addFn = trusted ? _EventTargetAddEventListener : scopedAddEventListener;
        _ReflectApply(addFn, this, [
          "ended",
          (event: Event) => {
            const entry = _ReflectApply(_WeakMapGet, handlers, [this]) as
              | { fn: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null; epoch: number; trusted: boolean; listenerEpoch: number }
              | undefined;
            if (!entry?.fn) return;
            if (!entry.trusted && (entry.epoch !== evalEpoch || !evalActive)) return;
            defer(() => _ReflectApply(entry.fn!, this, [event]));
          },
        ]);
      }
      _ReflectApply(_WeakMapSet, handlers, [
        this,
        { fn: typeof fn === "function" ? fn : null, epoch: evalEpoch, trusted, listenerEpoch: evalEpoch },
      ]);
    },
  });
})();

/**
 * Superdough builds reverb impulse responses on a side OfflineAudioContext and
 * assigns convolver.buffer from a callback. Track convolvers still waiting for
 * their IR so a render starts only once every IR is in place (otherwise the
 * reverb switches on at an arbitrary frame).
 */
const MAX_REVERB_SECONDS = 10;
const MAX_REVERB_FADE_SECONDS = 10;
const MAX_RENDER_REVERB_GENERATIONS = 24;
const MAX_CONVOLVER_REVERB_GENERATIONS = 8;
let renderReverbGenerations = 0;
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
const clampReverbFreq = (hz: unknown, fallback: number): unknown => {
  if (hz === undefined) return undefined;
  const n = _Number(hz);
  return _isFinite(n) ? _MathMax(20, _MathMin(24000, n)) : fallback;
};

let activeRenderContext: BaseAudioContext | null = null;
let activeToneContext: OfflineAudioContext | null = null;
(() => {
  type ReverbNode = ConvolverNode & { duration?: unknown; fade?: unknown; generate(...g: unknown[]): void };
  type ReverbContext = BaseAudioContext & { createReverb?: (...args: unknown[]) => ReverbNode };
  const proto = BaseAudioContext.prototype as ReverbContext;
  const create = proto.createReverb;
  if (!create) return;
  const origCreateConvolver = proto.createConvolver;
  _ObjectDefineProperty(proto, "createReverb", {
    configurable: false,
    writable: false,
    enumerable: true,
    value(this: BaseAudioContext, ...args: unknown[]) {
      const rawDuration = args[0];
      const rawFade = args[1];
      args[0] = clampReverbDuration(rawDuration);
      args[1] = clampReverbFade(rawFade);
      if (args.length > 2 && args[2] !== undefined) args[2] = clampReverbFreq(args[2], 10000);
      if (args.length > 3 && args[3] !== undefined) args[3] = clampReverbFreq(args[3], 5000);
      const isHostContext = this === activeRenderContext;
      // Enforce the per-render IR generation cap BEFORE `create` invokes the unwrapped initial
      // `convolver.generate(...)` so per-hap FX reverbs and 256-orbit sweeps cannot bypass the cap
      // with main-thread CPU storms or repeated side `OfflineAudioContext` renders.
      if (renderReverbGenerations >= MAX_RENDER_REVERB_GENERATIONS && typeof origCreateConvolver === "function") {
        const silent = _ReflectApply(origCreateConvolver, this, []) as ReverbNode;
        if (rawDuration !== undefined) silent.duration = args[0];
        if (rawFade !== undefined) silent.fade = args[1];
        _ObjectDefineProperty(silent, "generate", {
          configurable: false,
          writable: false,
          enumerable: true,
          value() {},
        });
        return silent;
      }
      renderReverbGenerations++;
      if (isHostContext) inHostReverbCreate++;
      let convolver: ReverbNode;
      try {
        convolver = _ReflectApply(create, this, args);
      } finally {
        if (isHostContext) inHostReverbCreate--;
      }
      if (rawDuration !== undefined) convolver.duration = args[0];
      if (rawFade !== undefined) convolver.fade = args[1];
      if (isHostContext && !args[4] && !convolver.buffer) _ReflectApply(_SetAdd, awaitingIR, [convolver]);
      const generate = convolver.generate;
      let convolverGenerations = 1;
      if (typeof generate === "function") {
        _ObjectDefineProperty(convolver, "generate", {
          configurable: false,
          writable: false,
          enumerable: true,
          value(...g: unknown[]) {
            // Unconditionally enforce per-convolver and per-render IR regeneration caps
            // (even when prior `convolver.buffer` assignments were rejected and left `buffer === null`)
            // so per-hap parameter churn or repeated budget failures cannot trigger CPU/OfflineAudioContext storms.
            // The per-convolver cap preserves headroom for other orbits' initial IR generation.
            if (
              convolverGenerations >= MAX_CONVOLVER_REVERB_GENERATIONS ||
              renderReverbGenerations >= MAX_RENDER_REVERB_GENERATIONS
            ) {
              if (isHostContext) _ReflectApply(_SetDelete, awaitingIR, [convolver]);
              return;
            }
            convolverGenerations++;
            renderReverbGenerations++;
            const gDur = g[0];
            const gFade = g[1];
            g[0] = clampReverbDuration(gDur);
            g[1] = clampReverbFade(gFade);
            if (g.length > 2 && g[2] !== undefined) g[2] = clampReverbFreq(g[2], 10000);
            if (g.length > 3 && g[3] !== undefined) g[3] = clampReverbFreq(g[3], 5000);
            const trackIR = isHostContext && !g[4];
            if (trackIR) _ReflectApply(_SetAdd, awaitingIR, [convolver]);
            if (isHostContext) inHostReverbCreate++;
            try {
              _ReflectApply(generate, convolver, g);
            } catch (err) {
              if (trackIR) _ReflectApply(_SetDelete, awaitingIR, [convolver]);
              throw err;
            } finally {
              if (isHostContext) inHostReverbCreate--;
            }
            if (gDur !== undefined) convolver.duration = g[0];
            if (gFade !== undefined) convolver.fade = g[1];
            if (convolver.buffer && g[4]) _ReflectApply(_SetDelete, awaitingIR, [convolver]);
          },
        });
      }
      return convolver;
    },
  });
})();
// Install epoch-scoped EventTarget listener & inline-handler teardown after AudioScheduledSourceNode
// onended/addEventListener hooks and before lockWebAudioPrototypes() seals EventTarget.prototype.
scopedListeners = installScopedEventListeners({
  label: "the render host",
  initialBypass: true,
  pruneAddedDomNodes: true,
  allowUntrustedRegistration: () => (evalExecutionActive || inHostReverbCreate > 0 || activeToneContext !== null) && inQueryArcDepth === 0,
  allowAudioNodeEnded: (receiver) => {
    if (!receiver || typeof receiver !== "object" || !_AudioNodeContextGet) return false;
    try {
      const ctx = _ReflectApply(_AudioNodeContextGet, receiver, []);
      return Boolean(ctx && (ctx === activeRenderContext || ctx === activeToneContext));
    } catch {
      return false;
    }
  },
});
scopedAddEventListener = EventTarget.prototype.addEventListener;
// Harden Superdough bus-modulator fan-out teardown and disable cross-context nodePools reuse
// BEFORE lockWebAudioPrototypes() seals AudioNode.prototype.{connect,disconnect}.
const superdoughNodeLifecycle = installSuperdoughAudioNodeLifecycleGuards(globalThis as unknown as Record<string, unknown>, {
  onWorkletDisconnected: (node) => {
    _ReflectApply(_SetDelete, activeWorkletNodes, [node]);
  },
});
// Seal Web Audio constructors, prototypes, and EventTarget listener hooks after all host
// wrappers (`installAudioAllocationGuards`, `onended`/`addEventListener`, `createReverb`, `superdoughNodeLifecycle`) are installed.
lockWebAudioPrototypes();

async function impulseResponsesReady(timeoutMs = 30000): Promise<void> {
  const getSize = () => (_SetSizeGet ? (_ReflectApply(_SetSizeGet, awaitingIR, []) as number) : awaitingIR.size);
  const deadline = _perfNow() + timeoutMs;
  while (getSize() && _perfNow() < deadline) await _sleep(2);
  const remaining = getSize();
  if (remaining) pushLog(`${remaining} reverb impulse responses were not ready before rendering`);
  _ReflectApply(_SetClear, awaitingIR, []);
}

function flushEnded(): void {
  while (endedQueue.length) {
    try {
      const fn = _ReflectApply(_arrayShift, endedQueue, []) as (() => void) | undefined;
      if (fn) fn();
    } catch (error) {
      pushLog(error instanceof _Error ? error.message : _String(error));
    }
  }
}

async function renderDeterministically<T>(context: OfflineAudioContext, start: () => Promise<T>, onPause?: () => void): Promise<T> {
  const quantum = 128 / context.sampleRate;
  const step = _MathMax(quantum, _MathRound(SUSPEND_EVERY_SECONDS / quantum) * quantum);
  const settle = async () => {
    for (let i = 0; i < 2; i++) await _sleep(0);
  };
  for (let t = step; t < context.length / context.sampleRate; t += step) {
    const suspendPromise = _oacSuspend
      ? (_ReflectApply(_oacSuspend, context, [t]) as Promise<void>)
      : context.suspend(t);
    _ReflectApply(_PromiseThen, suspendPromise, [async () => {
      try {
        // Let already-posted `ended` events reach the queue, then apply them here.
        await settle();
        flushEnded();
        onPause?.();
      } finally {
        if (_oacResume) {
          await (_ReflectApply(_oacResume, context, []) as Promise<void>);
        } else {
          await context.resume();
        }
      }
    }]);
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
  const hapOpts = { getSoundMap: () => webaudio.soundMap as SuperdoughSoundMapLike };
  const safeValue = sanitizeStrudelHapValue(value, undefined, hapOpts);
  try {
    await webaudio.superdough(safeValue, onset, duration, tempo, cycle);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const name = soundName(safeValue) ?? String(safeValue.s ?? "").toLowerCase();
    const fonts = lookupKnown(webaudio.soundMap.get() as Record<string, { data?: { fonts?: string[] } }>, name)?.data?.fonts;
    if (
      (!/no soundfont buffer|unable to decode audio data/i.test(message) ||
        /exceeds maximum audio sample budget/i.test(message)) ||
      !fonts?.length
    ) {
      throw error;
    }
    const first = _Number(safeValue.n ?? 0) || 0;
    for (let k = 1; k < _MathMin(fonts.length, 6); k++) {
      const n = positiveIndex(first + k, fonts.length);
      try {
        await webaudio.superdough(sanitizeStrudelHapValue({ ...safeValue, n }, undefined, hapOpts), onset, duration, tempo, cycle);
        const key = `${name}:${String(safeValue.note ?? safeValue.freq)}`;
        if (!fontFallbacks.has(key)) {
          fontFallbacks.set(key, n);
          pushLog(`${name} note ${String(safeValue.note ?? safeValue.freq)} does not decode in font ${first}; played from font variant n=${n} (${fonts[n]})`);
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
/** Internal safety ceiling on simultaneous voices during offline CLI rendering when user polyphony is unset. */
const MAX_OFFLINE_RENDER_POLYPHONY = 512;

async function renderVoices(haps: Hap[], o: VoiceOptions): Promise<Rendered & { scheduled: number; stolen: number; skipped: number }> {
  _reseed?.(o.seed);
  evalActive = true;
  hostAudioRenderActive = true;
  const duration = o.seconds + o.tail;
  const frames = _MathMax(1, _MathCeil(duration * o.sampleRate));
  const context = new _OfflineAudioContext(2, frames, o.sampleRate);
  markTrustedRenderContextWorklet(context);
  activeRenderContext = context;
  renderReverbGenerations = 0;
  _ReflectApply(_SetClear, awaitingIR, []);
  renderZzfxSecondsUsed = 0;
  renderSbdTriggersUsed = 0;
  renderCrackleTriggersUsed = 0;
  renderPeriodicWaveHarmonicsUsed = 0;
  renderReversedSampleTriggersUsed = 0;
  try {
  webaudio.setAudioContext(context);
  webaudio.setSuperdoughAudioController(null);
  webaudio.resetGlobalEffects();
  resetStrudelCutGroups();
  await webaudio.initAudio({ maxPolyphony: 1e9 });
  webaudio.setMaxPolyphony(1e9);
  const quantum = 128 / o.sampleRate;
  const step = _MathMax(quantum, _MathRound(SUSPEND_EVERY_SECONDS / quantum) * quantum);
  // Each voice is scheduled at least one step before its onset (latency compensation
  // such as `stretch` moves onsets up to 40 ms earlier).
  const ahead = 2 * step;
  type Voice = { index: number; hap: Hap; onset: number };
  const voices: Voice[] = [];
  for (let i = 0; i < haps.length; i++) {
    const hap = haps[i];
    const onset = hap.whole!.begin.valueOf() / o.tempo - o.from;
    if (onset >= 0 && onset < o.seconds) _ReflectApply(_arrayPush, voices, [{ index: i + 1, hap, onset }]);
  }
  // superdough creates an orbit's bus when that orbit first plays, and `duckorbit` fails
  // ("duck target orbit N does not exist") when its target has not played yet, which is
  // always the case in a stem pass for another orbit. Create every orbit and duck target up front.
  const orbitNums = new _Set<number>();
  for (let vi = 0; vi < voices.length; vi++) {
    const v = voices[vi];
    const value = v.hap.value as Record<string, unknown> | null;
    _ReflectApply(_SetAdd, orbitNums, [orbitOf(v.hap)]);
    const rawDuck = value?.duckorbit;
    const ducks = _ArrayIsArray(rawDuck) ? rawDuck : [rawDuck];
    const duckLimit = _MathMin(ducks.length, MAX_STRUDEL_DUCK_TARGETS);
    for (let di = 0; di < duckLimit; di++) {
      const d = ducks[di];
      const dn = _Number(d);
      if (d !== undefined && d !== null && _isInteger(dn) && dn >= 0 && dn <= MAX_PAGE_ORBIT) _ReflectApply(_SetAdd, orbitNums, [dn]);
    }
  }
  const controller = (webaudio as unknown as { getSuperdoughAudioController?: () => { getOrbit: (n: number, channels: number[]) => unknown } }).getSuperdoughAudioController?.();
  superdoughNodeLifecycle.trackBusController(controller);
  const sortedOrbits: number[] = [];
  const orbitIter = _ReflectApply(_SetValues, orbitNums, []) as IterableIterator<number>;
  for (;;) {
    const step = _ReflectApply(_SetIterNext, orbitIter, []) as IteratorResult<number>;
    if (step.done) break;
    _ReflectApply(_arrayPush, sortedOrbits, [step.value]);
  }
  _ReflectApply(_arraySort, sortedOrbits, [(a: number, b: number) => a - b]);
  for (let oi = 0; oi < sortedOrbits.length; oi++) controller?.getOrbit(sortedOrbits[oi], [0, 1]);
  const active: Array<{ end: number; handle: { node?: { gain?: AudioParam }; stop?: (t: number) => void } }> = [];
  let next = 0;
  const effectiveMaxPolyphony = o.maxPolyphony ?? MAX_OFFLINE_RENDER_POLYPHONY;
  const trackStolen = effectiveMaxPolyphony > 0;
  let stolen = 0;
  let skipped = 0;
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
      if (effectiveMaxPolyphony > 0) {
        for (let i = active.length - 1; i >= 0; i--) if (active[i].end <= onset) _ReflectApply(_arraySplice, active, [i, 1]);
        while (active.length >= effectiveMaxPolyphony) {
          const victim = _ReflectApply(_arrayShift, active, []) as (typeof active)[number];
          const gain = victim.handle.node?.gain;
          try {
            gain?.cancelAndHoldAtTime(onset);
            gain?.linearRampToValueAtTime(0, onset + 0.25);
            victim.handle.stop?.(onset + 0.25);
          } catch {
            /* already stopped */
          }
          if (trackStolen) stolen++;
        }
      }
      const captured: unknown[] = [];
      if (effectiveMaxPolyphony > 0) {
        activeVoiceHandleCapture = captured;
      }
      const rawVoiceDur = hap.duration.valueOf() / o.tempo;
      const voiceDuration = _isFinite(rawVoiceDur)
        ? _MathMax(0, _MathMin(MAX_STRUDEL_VOICE_DURATION_SECONDS, rawVoiceDur))
        : MAX_STRUDEL_VOICE_DURATION_SECONDS;
      try {
        // superdough schedules a duck callback at t - 10 ms, which throws for a hit in the first
        // 10 ms of the render. Drop that one duck up front (not as a retry, so unrelated
        // playback errors still reach the handler below).
        if (value.duckorbit !== undefined && onset < 0.01) {
          delete value.duckorbit;
          pushLog(`duckorbit on the hit at ${onset.toFixed(3)}s was skipped (superdough cannot duck in the first 10 ms)`);
        }
        await playVoice(value, onset, voiceDuration, o.tempo, hap.whole!.begin.valueOf());
      } catch (error) {
        skipped++;
        pushLog(`skipped a ${_String(value.s ?? value.note ?? "voice")} event at ${onset.toFixed(2)}s: ${error instanceof _Error ? error.message : _String(error)}`);
      } finally {
        activeVoiceHandleCapture = null;
      }
      if (effectiveMaxPolyphony > 0) {
        _ReflectApply(_arrayReverse, captured, []);
        const handle = _ReflectApply(_arrayFind, captured, [(c: unknown) => c && typeof c === "object" && ("node" in c || "stop" in c)]) as
          | ((typeof active)[number]["handle"] & {
              nodes?: { source?: Array<{ buffer?: { duration?: number } | null; playbackRate?: { value?: number } }> };
            })
          | undefined;
        const clampEnv = (raw: unknown, fallback: number): number => {
          if (raw === undefined || raw === null) return fallback;
          const n = _Number(raw);
          return _isFinite(n) && n >= 0 ? _MathMin(MAX_STRUDEL_VOICE_DURATION_SECONDS, n) : fallback;
        };
        const attack = clampEnv(value.attack, 0);
        const hold = clampEnv(value.hold, 0);
        const decay = clampEnv(value.decay, 0);
        const release = clampEnv(value.release, 0.1);
        const fxRelease = clampEnv(value.FXrelease, 0);
        const rawNudge = value.nudge !== undefined && value.nudge !== null ? _Number(value.nudge) : 0;
        const posNudge = _isFinite(rawNudge) && rawNudge > 0 ? _MathMin(2, rawNudge) : 0;
        let sampleSliceSpan = 0;
        const hasActiveClip = typeof value.clip === "number" && _isFinite(value.clip) && value.clip > 0;
        const hasActiveLoop = Boolean(value.loop);
        if (!hasActiveClip && !hasActiveLoop && value.release == null) {
          const src = handle?.nodes?.source?.[0];
          const bufDur = src?.buffer?.duration;
          const rate = src?.playbackRate?.value;
          if (typeof bufDur === "number" && _isFinite(bufDur) && bufDur > 0) {
            const absRate = typeof rate === "number" && _isFinite(rate) && rate !== 0 ? (rate < 0 ? -rate : rate) : 0;
            const begin = typeof value.begin === "number" && _isFinite(value.begin) ? _MathMax(0, _MathMin(1, value.begin)) : 0;
            const end = typeof value.end === "number" && _isFinite(value.end) ? _MathMax(0, _MathMin(1, value.end)) : 1;
            const rawSlice = absRate > 0 ? _MathMax(0, end - begin) * (bufDur / absRate) : MAX_STRUDEL_VOICE_DURATION_SECONDS;
            sampleSliceSpan = _MathMin(MAX_STRUDEL_VOICE_DURATION_SECONDS, rawSlice);
          }
        }
        const activeSpan = _MathMax(voiceDuration, sampleSliceSpan, attack + hold + decay) + release + fxRelease + posNudge;
        if (handle) _ReflectApply(_arrayPush, active, [{ end: onset + activeSpan, handle }]);
      }
    }
  };
  const settle = async () => {
    for (let i = 0; i < 2; i++) await _sleep(0);
  };
  await schedule(ahead);
  await impulseResponsesReady();
  for (let t = step; t < duration; t += step) {
    const suspendPromise = _oacSuspend
      ? (_ReflectApply(_oacSuspend, context, [t]) as Promise<void>)
      : context.suspend(t);
    _ReflectApply(_PromiseThen, suspendPromise, [async () => {
      try {
        await settle();
        flushEnded();
        await schedule(t + ahead);
        await impulseResponsesReady();
      } catch (error) {
        pushLog(`render step at ${t.toFixed(2)}s: ${error instanceof _Error ? error.message : _String(error)}`);
      } finally {
        if (_oacResume) {
          await (_ReflectApply(_oacResume, context, []) as Promise<void>);
        } else {
          await context.resume();
        }
      }
    }]);
  }
  deferEnded = true;
  let buffer: AudioBuffer;
  try {
    buffer = await context.startRendering();
  } finally {
    deferEnded = false;
    flushEnded();
  }
  return nullProto({ channels: [buffer.getChannelData(0), buffer.getChannelData(1)], sampleRate: buffer.sampleRate, scheduled: next, stolen, skipped });
  } finally {
    try {
      webaudio.resetGlobalEffects();
    } catch {
      /* ignore reset failure */
    }
    try {
      webaudio.setSuperdoughAudioController(null);
    } catch {
      /* ignore controller clear failure */
    }
    resetStrudelCutGroups();
    clearStrudelIrFetchPermits();
    hostAudioRenderActive = false;
    evalActive = false;
    activeRenderContext = null;
    activeVoiceHandleCapture = null;
    _ReflectApply(_SetClear, awaitingIR, []);
  }
}

function deleteStoredResult(key: string): void {
  const existing = _ReflectApply(_MapGet, results, [key]) as Rendered | undefined;
  if (!existing) return;
  _ReflectApply(_MapDelete, results, [key]);
  const frames = existing.channels[0]?.length ?? 0;
  storedFrames = _MathMax(0, storedFrames - frames);
}

function storeResult(id: string, rendered: Rendered): void {
  if (typeof id !== "string" || !id || id.length > 128) throw new _Error("invalid render result id");
  const newFrames = rendered.channels[0]?.length ?? 0;
  if (_ReflectApply(_MapHas, results, [id])) deleteStoredResult(id);
  while (
    _mapSize(results) >= MAX_PAGE_STORED_RESULTS ||
    (storedFrames + newFrames > MAX_PAGE_STORED_FRAMES && _mapSize(results) > 0)
  ) {
    const keysIter = _ReflectApply(_MapKeys, results, []) as IterableIterator<string>;
    const first = _ReflectApply(_MapIterNext, keysIter, []) as IteratorResult<string>;
    if (first.done || first.value === undefined) break;
    deleteStoredResult(first.value);
  }
  _ReflectApply(_MapSet, results, [id, rendered]);
  storedFrames += newFrames;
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
}): Promise<{
  ok: boolean;
  error: string | null;
  logs: string[];
  cps?: number;
  seconds?: number;
  start?: number;
  cycles?: number;
  events?: number;
  orbits?: number[];
  maxPolyphony?: number | null;
  stolenVoices?: number;
  skippedVoices?: number;
  frames?: number;
}> {
  logs.length = 0;
  const bankError = await tryLoadBanks(opts.banks ?? []);
  if (bankError) return nullProto({ ok: false, error: bankError, logs: [...logs] });
  _reseed?.(opts.seed);
  const evaluated = await evaluateCode(opts.code, opts.cps);
  if (!evaluated.pattern) return nullProto({ ok: false, error: evaluated.error, logs: [...logs] });
  let pattern = evaluated.pattern;
  if (opts.patternSeed != null && origPatternSeedFn) {
    try {
      pattern = _ReflectApply(origPatternSeedFn, pattern, [opts.patternSeed]);
    } catch (error) {
      const msg = safeExtractErrorMessage(error);
      resetCliEvalIsolation();
      return nullProto({
        ok: false,
        error: msg,
        logs: [...logs],
      });
    }
    if (!core.isPattern(pattern)) {
      return nullProto({ ok: false, error: "Code did not produce a valid Strudel pattern after seeding.", logs: [...logs] });
    }
  }
  const tempo = evaluated.cps;
  if (!_isFinite(tempo) || tempo < MIN_STRUDEL_CPS || tempo > MAX_PAGE_CPS) return nullProto({ ok: false, error: `invalid tempo: cps=${tempo}`, logs: [...logs] });
  const seconds = opts.seconds ?? (opts.cycles ?? 8) / tempo;
  const start = _MathMax(0, opts.start ?? 0);
  const tail = _MathMax(0, opts.tail ?? 0);
  if (!_isFinite(seconds) || seconds <= 0 || seconds > MAX_PAGE_RENDER_SECONDS) {
    return nullProto({ ok: false, error: `render duration must be between 0 and ${MAX_PAGE_RENDER_SECONDS} s (got ${seconds})`, logs: [...logs] });
  }
  if (!_isFinite(tail) || tail > MAX_PAGE_TAIL_SECONDS) {
    return nullProto({ ok: false, error: `render tail exceeds ${MAX_PAGE_TAIL_SECONDS} s (got ${tail})`, logs: [...logs] });
  }
  if (!_isFinite(start) || start > MAX_PAGE_RENDER_SECONDS) {
    return nullProto({ ok: false, error: `render start exceeds ${MAX_PAGE_RENDER_SECONDS} s (got ${start})`, logs: [...logs] });
  }
  if (!_isInteger(opts.sampleRate) || opts.sampleRate < 8000 || opts.sampleRate > 192000) {
    return nullProto({ ok: false, error: `invalid sampleRate ${opts.sampleRate}`, logs: [...logs] });
  }
  const renderFrames = _MathCeil((_MathMin(start, 4) + seconds + tail) * opts.sampleRate);
  if (renderFrames > MAX_PAGE_STEREO_FRAMES) {
    return nullProto({ ok: false, error: `render exceeds ${MAX_PAGE_STEREO_FRAMES} stereo frames`, logs: [...logs] });
  }
  const endCycle = (start + seconds) * tempo;
  if (!_isFinite(endCycle) || endCycle > MAX_PAGE_QUERY_CYCLES) {
    return nullProto({ ok: false, error: `render spans ${endCycle} cycles, exceeding limit of ${MAX_PAGE_QUERY_CYCLES}`, logs: [...logs] });
  }
  // Pre-roll so notes and effect tails that began before the range are heard in it.
  const preroll = _MathMin(start, 4);
  const from = start - preroll;
  let haps: Hap[];
  try {
    haps = onsetHapsBounded(pattern, 0, endCycle, tempo, MAX_PAGE_HAPS);
  } catch (err) {
    const msg = safeExtractErrorMessage(err);
    resetCliEvalIsolation();
    return nullProto({ ok: false, error: msg, logs: [...logs] });
  }
  // Drain and scrub any microtask chains, globals, DOM mutations, or queued side effects left by
  // untrusted Pattern queryArc callbacks before `renderVoices()` flips `evalActive = true`.
  await drainAndResetCliEvalIsolation();
  if (haps.length > MAX_PAGE_HAPS) {
    return nullProto({ ok: false, error: `pattern produced ${haps.length} events, exceeding limit of ${MAX_PAGE_HAPS}`, logs: [...logs] });
  }
  const polyphony = opts.maxPolyphony ?? userPolyphony;
  const r = await renderVoices(haps, { tempo, from, seconds: preroll + seconds, tail, sampleRate: opts.sampleRate, seed: opts.seed, maxPolyphony: polyphony, orbit: opts.orbit });
  const skip = _MathRound(preroll * opts.sampleRate);
  const channels = skip ? (_ReflectApply(_arrayMap, r.channels, [(c: Float32Array) => _ReflectApply(_f32Slice, c, [skip])]) as Float32Array[]) : r.channels;
  storeResult(opts.id, { channels, sampleRate: r.sampleRate });
  const inRange = _ReflectApply(_arrayFilter, haps, [(h: Hap) => h.whole!.begin.valueOf() / tempo >= start]) as Hap[];
  const orbitsSeen: number[] = [];
  for (let i = 0; i < inRange.length; i++) {
    const o = orbitOf(inRange[i]);
    if (!_ReflectApply(_arrayIncludes, orbitsSeen, [o])) _ReflectApply(_arrayPush, orbitsSeen, [o]);
  }
  _ReflectApply(_arraySort, orbitsSeen, [(a: number, b: number) => a - b]);
  const orbits = orbitsSeen;
  const eventCount = opts.orbit === undefined
    ? inRange.length
    : (_ReflectApply(_arrayFilter, inRange, [(h: Hap) => orbitOf(h) === opts.orbit]) as Hap[]).length;
  return nullProto({
    ok: true,
    error: null,
    cps: tempo,
    seconds,
    start,
    cycles: seconds * tempo,
    events: eventCount,
    orbits,
    maxPolyphony: polyphony ?? null,
    stolenVoices: r.stolen,
    skippedVoices: r.skipped,
    frames: channels[0].length,
    logs: _ReflectApply(_arraySlice, logs, []) as string[],
  });
}

// --- Tone (real OmniSynth engine on an offline context) ---
/** Edges of the part bands in Hz; the order matches PartLevel.power in cli/mix-notes.ts. */
const PART_BANDS = [0, 20, 250, 2000, 5000, 20000];

/** Listen to every part on its way to the master, so one render also says how loud and how bright each part is. */
function tapParts(engine: AudioEngine, context: OfflineAudioContext) {
  const reach = 2 ** _MathCeil(Math.log2(SUSPEND_EVERY_SECONDS * context.sampleRate + 128));
  const taps = [...engine.tracks.values()].map((track) => {
    const node = context.createAnalyser();
    node.fftSize = 4096;
    node.smoothingTimeConstant = 0;
    Tone.connect(track.channel, node);
    // Long enough to reach back to the previous look, so no short hit falls between two of them.
    const scope = context.createAnalyser();
    scope.fftSize = reach;
    Tone.connect(track.channel, scope);
    return { id: track.config.id, node, scope, power: [0, 0, 0, 0, 0], peak: 0 };
  });
  const bins = new Float32Array(2048);
  const wave = new Float32Array(reach);
  const hz = context.sampleRate / 4096;
  return {
    sample() {
      for (const tap of taps) {
        tap.node.getFloatFrequencyData(bins);
        tap.scope.getFloatTimeDomainData(wave);
        for (let i = 0; i < wave.length; i++) tap.peak = _MathMax(tap.peak, wave[i], -wave[i]);
        for (let i = 0, band = 0; i < bins.length && i * hz < PART_BANDS[5]; i++) {
          while (i * hz >= PART_BANDS[band + 1]) band++;
          if (bins[i] > -200) tap.power[band] += 10 ** (bins[i] / 10);
        }
      }
    },
    levels: () => taps.map(({ id, power, peak }) => nullProto({ id, power, peak })),
  };
}

async function renderTone(opts: { id: string; song: SongFile; seconds: number; sampleRate: number; seed: number; parts?: boolean }): Promise<{
  ok: boolean;
  error: string | null;
  frames?: number;
  totalBars?: number;
  parts?: Array<{ id: string; power: number[]; peak: number }>;
  lost?: Array<{ id: string; count: number }>;
  logs: string[];
}> {
  logs.length = 0;
  resetCliEvalIsolation();
  if (!_isFinite(opts.seconds) || opts.seconds <= 0 || opts.seconds > MAX_PAGE_RENDER_SECONDS + MAX_PAGE_TAIL_SECONDS) {
    return nullProto({ ok: false, error: `render duration must be between 0 and ${MAX_PAGE_RENDER_SECONDS + MAX_PAGE_TAIL_SECONDS} s`, logs: [] });
  }
  if (!_isInteger(opts.sampleRate) || opts.sampleRate < 8000 || opts.sampleRate > 192000) {
    return nullProto({ ok: false, error: `invalid sampleRate ${opts.sampleRate}`, logs: [] });
  }
  if (_MathCeil(opts.seconds * opts.sampleRate) > MAX_PAGE_STEREO_FRAMES) {
    return nullProto({ ok: false, error: `render exceeds ${MAX_PAGE_STEREO_FRAMES} stereo frames`, logs: [] });
  }
  _reseed?.(opts.seed);
  // A native OfflineAudioContext (rather than Tone's wrapped one) so the render can be suspended deterministically.
  evalActive = true;
  const raw = new _OfflineAudioContext(2, _MathMax(1, _MathCeil(opts.seconds * opts.sampleRate)), opts.sampleRate);
  activeToneContext = raw;
  markTrustedRenderContextWorklet(raw);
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
  let engine: AudioEngine | null = null;
  try {
    engine = new AudioEngine();
    await engine.importSong(opts.song);
    await _PromiseAll(reverbReady);
    const taps = opts.parts ? tapParts(engine, raw) : null;
    await engine.play();
    const buffer = await renderDeterministically(raw, () => context.render(), taps?.sample);
    // What played after the last pause.
    taps?.sample();
    const errors = engine.getState().tracks.length ? [] : ["song has no tracks"];
    const channels = [buffer.getChannelData(0), buffer.getChannelData(1)];
    storeResult(opts.id, { channels, sampleRate: opts.sampleRate });
    return nullProto({ ok: errors.length === 0, error: errors[0] ?? null, frames: channels[0].length, totalBars: engine.totalBars, ...(taps ? { parts: taps.levels() } : {}), ...(engine.lostNotes.size ? { lost: [...engine.lostNotes].map(([id, count]) => ({ id, count })) } : {}), logs: _ReflectApply(_arraySlice, logs, []) as string[] });
  } catch (error) {
    return nullProto({ ok: false, error: safeExtractErrorMessage(error), logs: _ReflectApply(_arraySlice, logs, []) as string[] });
  } finally {
    Tone.Reverb.prototype.generate = generate;
    try {
      engine?.clear();
    } catch {
      /* ignore engine cleanup errors */
    }
    try {
      context.dispose();
    } catch {
      /* ignore context disposal errors */
    }
    try {
      Tone.getDraw().cancel(0);
    } catch {
      /* ignore draw cleanup errors */
    }
    activeToneContext = null;
    await drainAndResetCliEvalIsolation();
  }
}

function toneInstruments(): { builtin: string[]; all: string[] } {
  return nullProto({ builtin: [...BUILTIN_INSTRUMENTS], all: _ObjectKeys(INSTRUMENT_PRESETS) });
}

async function listSounds(opts: { banks?: string[] }) {
  await init();
  resetCliEvalIsolation();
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
  return nullProto({ groups: out, fromBanks: _arraySort.call(_ObjectKeys(map).filter((name) => !before.has(name))), tone: toneInstruments(), effects: AudioEngine.EFFECT_TYPES });
}

function chunk(id: string, channel: number, start: number, length: number): string {
  const result = _ReflectApply(_MapGet, results, [id]) as Rendered | undefined;
  if (!result) throw new _Error(`no render result ${id}`);
  if (!_isInteger(channel) || channel < 0 || channel >= result.channels.length) {
    throw new _Error(`invalid render channel ${_String(channel)}`);
  }
  const ch = result.channels[channel];
  if (!_isInteger(start) || start < 0 || !_isInteger(length) || length < 0 || length > MAX_PAGE_CHUNK_FRAMES || start + length > ch.length) {
    throw new _Error(`invalid render chunk range [${_String(start)}, ${_String(length)}) for ${ch.length} frames`);
  }
  const data = _ReflectApply(_f32Subarray, ch, [start, start + length]) as Float32Array;
  const bytes = new _Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += _ReflectApply(_fromCharCode, null, _ReflectApply(_u8Subarray, bytes, [i, i + step]) as Uint8Array) as string;
  }
  return _btoa(binary);
}

function release(id: string): void {
  const keys: string[] = [];
  const iter = _ReflectApply(_MapKeys, results, []) as IterableIterator<string>;
  for (;;) {
    const step = _ReflectApply(_MapIterNext, iter, []) as IteratorResult<string>;
    if (step.done) break;
    _ReflectApply(_arrayPush, keys, [step.value]);
  }
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key === id || key.startsWith(`${id}:`)) deleteStoredResult(key);
  }
}

// Seal window.omnisynthRender behind a per-page host capability token and a non-re-entrant
// operation lock so untrusted Strudel code (sync or async via timers/microtasks) cannot call
// renderTone()/renderStrudel() to allocate unwrapped _OfflineAudioContext buffers or corrupt
// stored results/logs.
let sealedHostToken: string | null = null;
let hostOpDepth = 0;

function assertUnsealedAndIdle(): void {
  if (sealedHostToken !== null || hostOpDepth > 0) {
    throw new _Error("window.omnisynthRender is restricted to the CLI host.");
  }
}

async function runHostOp<T>(fn: () => Promise<T> | T): Promise<T> {
  if (hostOpDepth > 0) {
    throw new _Error("window.omnisynthRender does not allow re-entrant calls.");
  }
  hostOpDepth++;
  try {
    return await fn();
  } finally {
    hostOpDepth--;
  }
}

const internalApi = nullProto({
  init: () => runHostOp(() => init()),
  check: (opts: Parameters<typeof check>[0]) =>
    runHostOp(async () => {
      try {
        return await check(opts);
      } finally {
        await drainAndResetCliEvalIsolation();
      }
    }),
  renderStrudel: (opts: Parameters<typeof renderStrudel>[0]) =>
    runHostOp(async () => {
      try {
        return await renderStrudel(opts);
      } finally {
        await drainAndResetCliEvalIsolation();
      }
    }),
  renderTone: (opts: Parameters<typeof renderTone>[0]) => runHostOp(() => renderTone(opts)),
  listSounds: (opts: Parameters<typeof listSounds>[0]) =>
    runHostOp(async () => {
      try {
        return await listSounds(opts);
      } finally {
        await drainAndResetCliEvalIsolation();
      }
    }),
  chunk: (id: string, channel: number, start: number, length: number) => chunk(id, channel, start, length),
  release: (id: string) => release(id),
  toneInstruments: () => toneInstruments(),
});

function initHost(hostToken?: string): Promise<void> {
  if (sealedHostToken !== null) {
    throw new _Error("window.omnisynthRender is restricted to the CLI host.");
  }
  if (typeof hostToken === "string" && hostToken.length >= 16) {
    sealedHostToken = hostToken;
  }
  return runHostOp(() => init());
}

function invoke(token: string, method: string, args: unknown[] = []): unknown {
  if (sealedHostToken === null || typeof token !== "string" || token !== sealedHostToken) {
    throw new _Error("window.omnisynthRender is restricted to the CLI host.");
  }
  if (typeof method !== "string" || !_ObjectHasOwn(internalApi, method)) {
    throw new _Error(`unknown render host method: ${_String(method)}`);
  }
  const fn = (internalApi as Record<string, (...a: unknown[]) => unknown>)[method];
  return _ReflectApply(fn, undefined, _ArrayIsArray(args) ? args : []);
}

const apiObj = nullProto({
  init: initHost,
  invoke,
  check: (opts: Parameters<typeof check>[0]) => {
    assertUnsealedAndIdle();
    return internalApi.check(opts);
  },
  renderStrudel: (opts: Parameters<typeof renderStrudel>[0]) => {
    assertUnsealedAndIdle();
    return internalApi.renderStrudel(opts);
  },
  renderTone: (opts: Parameters<typeof renderTone>[0]) => {
    assertUnsealedAndIdle();
    return internalApi.renderTone(opts);
  },
  listSounds: (opts: Parameters<typeof listSounds>[0]) => {
    assertUnsealedAndIdle();
    return internalApi.listSounds(opts);
  },
  chunk: (id: string, channel: number, start: number, length: number) => {
    assertUnsealedAndIdle();
    return internalApi.chunk(id, channel, start, length);
  },
  release: (id: string) => {
    assertUnsealedAndIdle();
    return internalApi.release(id);
  },
  toneInstruments: () => {
    assertUnsealedAndIdle();
    return internalApi.toneInstruments();
  },
});
for (const k of _ObjectKeys(apiObj)) {
  sealFunctionObject((apiObj as Record<string, unknown>)[k]);
}
const api = _ObjectFreeze(apiObj);
_ObjectDefineProperty(window, "omnisynthRender", { value: api, writable: false, configurable: false, enumerable: true });
document.title = "omnisynth-render-ready";
