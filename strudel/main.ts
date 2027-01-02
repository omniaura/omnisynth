import { monitorCurve } from "../shared/monitor";
import { Pattern as StrudelPatternCtor, TimeSpan, initStrudel, evaluate, hush, getAudioContext, getAnalyserById, getSuperdoughAudioController, resetGlobalEffects as rawResetGlobalEffects, reset_timelines, register } from "@strudel/web";
import { installStrudelTuning } from "../shared/tuning.ts";
import {
  createLiveCycleOnsetTracker,
  installAudioAllocationGuards,
  lockWebAudioPrototypes,
  postHostWorkletStop,
} from "../shared/audio-budget.ts";
import {
  REUSED_FRAME_BLOCKED_OBSERVERS,
  installGlobalDefineGuard,
  installReusedFrameAsyncGuards,
  installScopedEventListeners,
  installUntrustedFrameSandbox,
  safeExtractErrorMessage,
} from "../shared/frame-sandbox.ts";
import { installGraphicsAllocationGuards } from "../shared/graphics-budget.ts";
import { assertNoDynamicImport, installDynamicImportGuard } from "../shared/worklet-guard.ts";
import {
  BLOCKED_STRUDEL_WORKLET_PROCESSORS,
  MAX_STRUDEL_VOICE_DURATION_SECONDS,
  MIN_STRUDEL_CPS,
  type GuardedStrudelHap,
  type GlobalBaselineScrubber,
  type StrudelVoiceTriggerMeta,
  type SuperdoughSoundMapLike,
  captureStrudelSoundMapBaseline,
  clearStrudelIrFetchPermits,
  consumeArmedSuperdoughIrFetch,
  countStrudelPeriodicWaveHarmonics,
  createExactTimeSpanEstimator,
  createGlobalBaselineScrubber,
  hardenSuperdoughSoundMap,
  installSuperdoughAudioNodeLifecycleGuards,
  installSuperdoughLoadLoggerHook,
  installStrudelFetchGuard,
  isStrudelHostFetchActive,
  lockSandboxBuiltins,
  lockdownStrudelScope,
  materializeGuardedStrudelHaps,
  noteStrudelWavetableWorkletCreated,
  resetStrudelCutGroups,
  resetStrudelSoundMapLoadQueue,
  resetStrudelSoundMapToBaseline,
  sealFunctionObject,
  wrapStrudelAliasBank,
  wrapStrudelSamples,
} from "../shared/strudel-sandbox.ts";

type Hap = GuardedStrudelHap;
type Pattern = { analyze(id: number): Pattern; queryArc(start: number, end: number, controls?: Record<string, unknown>): Hap[] };
const MAX_STRUDEL_CYCLE_EVENTS = 4096;
const MAX_STRUDEL_CPS = 32;
const MAX_STRUDEL_SPAN_CYCLES = 16_384;
const MAX_REVERB_SECONDS = 10;
const MAX_REVERB_FADE_SECONDS = 10;
const MAX_EVAL_REVERB_GENERATIONS = 16;
const MAX_CONVOLVER_REVERB_GENERATIONS = 6;
let evalReverbGenerations = 0;
const _resetTimelines = typeof reset_timelines === "function" ? reset_timelines : null;
let _resetVoicings: (() => void) | null = null;
let _resetSamplerCaches: (() => void) | null = null;
let _resetSoundfontCaches: (() => void) | null = null;
const resetStrudelTimelines = (): void => {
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
  if (poisonedLoadCache || audioBudget.liveSamples() >= _MathFloor(audioBudget.maxSamples * 0.5)) {
    if (_resetSamplerCaches) {
      try {
        _ReflectApply(_resetSamplerCaches, undefined, []);
      } catch {
        /* ignore */
      }
    }
    if (_resetSoundfontCaches) {
      try {
        _ReflectApply(_resetSoundfontCaches, undefined, []);
      } catch {
        /* ignore */
      }
    }
  }
};
const BAND_RANGES: ReadonlyArray<readonly [number, number]> = [[1, 6], [6, 24], [24, 80], [80, 200]];
// Capture primordials and lock down realm, graphics/WebGL/WASM, and Web Audio surfaces before untrusted Strudel code runs.
const _Number = Number;
const _Error = Error;
const _isFinite = Number.isFinite;
const _isSafeInteger = Number.isSafeInteger;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathFloor = Math.floor;
const _MathCeil = Math.ceil;
const _MathSqrt = Math.sqrt;
const _StringIndexOf = String.prototype.indexOf;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ReflectApply = Reflect.apply;
const _Promise = Promise;
const _PromiseResolve = Promise.resolve.bind(Promise);
const _PromiseRace = Promise.race.bind(Promise);
const _PromiseThen = Promise.prototype.then;
const _PromiseCatch = Promise.prototype.catch;
const _AbortController = typeof AbortController === "function" ? AbortController : null;
const _AbortControllerAbort = _AbortController
  ? Object.getOwnPropertyDescriptor(_AbortController.prototype, "abort")?.value
  : undefined;
const _AbortControllerSignalGet = _AbortController
  ? Object.getOwnPropertyDescriptor(_AbortController.prototype, "signal")?.get
  : undefined;
const _setTimeout = setTimeout.bind(globalThis);
const _clearTimeout = clearTimeout.bind(globalThis);
const _setInterval = setInterval.bind(globalThis);
const _clearInterval = clearInterval.bind(globalThis);
const _requestAnimationFrame = typeof requestAnimationFrame === "function" ? requestAnimationFrame.bind(globalThis) : null;
const _cancelAnimationFrame = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame.bind(globalThis) : null;
const _queueMicrotask = typeof queueMicrotask === "function" ? queueMicrotask.bind(globalThis) : null;
const _ArrayIsArray = Array.isArray;
const _ArrayPush = Array.prototype.push;
const _ArrayIndexOf = Array.prototype.indexOf;
const _ArraySplice = Array.prototype.splice;
const _performanceNow =
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now.bind(performance)
    : () => Date.now();
const _Set = Set;
const _SetAdd = Set.prototype.add;
const _SetHas = Set.prototype.has;
const _SetDelete = Set.prototype.delete;
const _SetClear = Set.prototype.clear;
const _SetValues = Set.prototype.values;
const _SetIterNext = (_ObjectGetPrototypeOf(new _Set().values()) as { next: () => IteratorResult<unknown> }).next;
const _Map = Map;
const _MapHas = Map.prototype.has;
const _MapGet = Map.prototype.get;
const _MapSet = Map.prototype.set;
const _MapDelete = Map.prototype.delete;
const _MapClear = Map.prototype.clear;
const _MapEntries = Map.prototype.entries;
const _MapSizeGet = _ObjectGetOwnPropertyDescriptor(Map.prototype, "size")?.get;
const _MapIterNext = (_ObjectGetPrototypeOf(new _Map().entries()) as { next: () => IteratorResult<[unknown, unknown]> }).next;
const _AudioNodeContextGet =
  typeof AudioNode !== "undefined" ? _ObjectGetOwnPropertyDescriptor(AudioNode.prototype, "context")?.get : undefined;
const _AudioNodeConnect =
  typeof AudioNode !== "undefined" && typeof AudioNode.prototype.connect === "function"
    ? AudioNode.prototype.connect
    : undefined;
const _AudioNodeDisconnect =
  typeof AudioNode !== "undefined" && typeof AudioNode.prototype.disconnect === "function"
    ? AudioNode.prototype.disconnect
    : undefined;
const _NativeGainNode = typeof GainNode === "function" ? GainNode : undefined;
const _NativeWaveShaperNode = typeof WaveShaperNode === "function" ? WaveShaperNode : undefined;
const _NativeCreateAnalyser =
  typeof BaseAudioContext !== "undefined" && typeof BaseAudioContext.prototype.createAnalyser === "function"
    ? BaseAudioContext.prototype.createAnalyser
    : undefined;
const _NativeBaseAudioContextDestGet =
  typeof BaseAudioContext !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(BaseAudioContext.prototype, "destination")?.get
    : undefined;
const _NativeBaseAudioContextCurrentTimeGet =
  typeof BaseAudioContext !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(BaseAudioContext.prototype, "currentTime")?.get
    : undefined;
const _NativeAnalyserFftSizeSet =
  typeof AnalyserNode !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(AnalyserNode.prototype, "fftSize")?.set
    : undefined;
const _NativeGainParamGet =
  typeof GainNode !== "undefined" ? _ObjectGetOwnPropertyDescriptor(GainNode.prototype, "gain")?.get : undefined;
const _NativeAudioParamValueSet =
  typeof AudioParam !== "undefined" ? _ObjectGetOwnPropertyDescriptor(AudioParam.prototype, "value")?.set : undefined;
const _NativeAudioParamSetTargetAtTime =
  typeof AudioParam !== "undefined" && typeof AudioParam.prototype.setTargetAtTime === "function"
    ? AudioParam.prototype.setTargetAtTime
    : undefined;
const _AudioContextClose =
  typeof AudioContext !== "undefined" && typeof AudioContext.prototype.close === "function"
    ? AudioContext.prototype.close
    : undefined;
const _AudioContextResume =
  typeof AudioContext !== "undefined" && typeof AudioContext.prototype.resume === "function"
    ? AudioContext.prototype.resume
    : undefined;
const _BaseAudioContextStateGet =
  typeof BaseAudioContext !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(BaseAudioContext.prototype, "state")?.get
    : undefined;
const readAudioContextState = (ac: BaseAudioContext): AudioContextState =>
  _BaseAudioContextStateGet ? (_ReflectApply(_BaseAudioContextStateGet, ac, []) as AudioContextState) : ac.state;
const _BaseAudioContextWorkletGet =
  typeof BaseAudioContext !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(BaseAudioContext.prototype, "audioWorklet")?.get
    : undefined;
const _DocumentGetElementById =
  typeof Document !== "undefined" && typeof Document.prototype.getElementById === "function"
    ? Document.prototype.getElementById
    : undefined;
const _NodeParentNodeGet =
  typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "parentNode")?.get : undefined;
const _NodeRemoveChild =
  typeof Node !== "undefined" && typeof Node.prototype.removeChild === "function"
    ? Node.prototype.removeChild
    : undefined;
// Capture the native brand-checked Event `isTrusted` getter at module load (checking Event.prototype
// first, then a fresh `new Event("x")` instance where Chromium exposes [LegacyUnforgeable] `isTrusted`).
// Fails closed (returns false) if the native getter is unavailable or throws on a non-Event receiver.
const _EventIsTrustedGet = (() => {
  if (typeof Event === "undefined") return undefined;
  const protoGet = _ObjectGetOwnPropertyDescriptor(Event.prototype, "isTrusted")?.get;
  if (typeof protoGet === "function") return protoGet;
  try {
    const instGet = _ObjectGetOwnPropertyDescriptor(new Event("x"), "isTrusted")?.get;
    if (typeof instGet === "function") return instGet;
  } catch {
    /* fail closed if Event cannot be instantiated */
  }
  return undefined;
})();
const isTrustedEvent = (event: Event): boolean => {
  if (typeof _EventIsTrustedGet !== "function") return false;
  try {
    return _ReflectApply(_EventIsTrustedGet, event, []) === true;
  } catch {
    return false;
  }
};
const _MessageEventSourceGet =
  typeof MessageEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(MessageEvent.prototype, "source")?.get : undefined;
const _MessageEventOriginGet =
  typeof MessageEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(MessageEvent.prototype, "origin")?.get : undefined;
const _MessageEventDataGet =
  typeof MessageEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(MessageEvent.prototype, "data")?.get : undefined;
const _PageTransitionPersistedGet =
  typeof PageTransitionEvent !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(PageTransitionEvent.prototype, "persisted")?.get
    : undefined;
const _parent = parent;
const _postMessage = _parent.postMessage.bind(_parent);
// Lock [Replaceable] window.parent so untrusted Strudel code cannot shadow it with a getter
// that executes on every parent control message across song evaluations.
try {
  const parentDesc = _ObjectGetOwnPropertyDescriptor(window, "parent");
  if (!parentDesc || parentDesc.configurable !== false) {
    const parentGet = () => _parent;
    sealFunctionObject(parentGet);
    _ObjectDefineProperty(window, "parent", {
      configurable: false,
      enumerable: parentDesc?.enumerable ?? true,
      get: parentGet,
    });
  }
} catch {
  /* ignore if host prevents redefining window.parent */
}
// Unguessable per-frame capability token generated before any untrusted Strudel code runs.
// Authenticates frame -> parent replies, meter updates, and disposal acks.
const FRAME_TOKEN = (() => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, "0");
  return hex;
})();

let evalEpoch = 0;
let activeEvalEpoch = 0;
let settlingEvalEpoch: number | null = null;
let frameStopped = false;
let inUntrustedTimerDepth = 0;
let inFlightHostFetches = 0;
let poisonedLoadCache = false;
let hostAudioContext: BaseAudioContext | null = null;
const hostAudioContextReleases = new _Map<AudioContext, () => void>();
let trackUntrustedAudioContexts = false;
const untrustedAudioContexts = new _Map<AudioContext, (() => void) | undefined>();
const untrustedOfflineDrains = new _Map<OfflineAudioContext, () => void>();
let globalBaselineScrubber: GlobalBaselineScrubber | null = null;
let globalDefineGuard: { enable(): void; scrubBlockedProtos(): void } | null = null;
let pendingGlobalScrub = false;
const activeWorkletNodes = new _Set<AudioWorkletNode>();
const isLiveFrameActive = (): boolean => !frameStopped && !(settlingEvalEpoch !== null && activeEvalTicket === null);
const liveAsyncEpoch = {
  getEpoch: () => evalEpoch,
  isActive: isLiveFrameActive,
};
const IS_WEB_MODE = import.meta.env.MODE === "web";
const workletControl = installUntrustedFrameSandbox({
  label: "the Strudel frame",
  extraBlockedGlobals: IS_WEB_MODE
    ? ["initStrudel", "fetch", "XMLHttpRequest", ...REUSED_FRAME_BLOCKED_OBSERVERS]
    : ["initStrudel", "XMLHttpRequest", ...REUSED_FRAME_BLOCKED_OBSERVERS],
  allowedSameOriginPrefix: IS_WEB_MODE ? undefined : "/strudel/",
  asyncEpoch: liveAsyncEpoch,
  isTrustedWorklet: (w) => {
    if (!hostAudioContext || !_BaseAudioContextWorkletGet) return false;
    try {
      return _ReflectApply(_BaseAudioContextWorkletGet, hostAudioContext, []) === w;
    } catch {
      return false;
    }
  },
});
const graphicsGuards = installGraphicsAllocationGuards({
  disableElementAnimate: true,
  allowNetworkImageInspect: false,
  allowWebglContext: () => false,
  asyncEpoch: liveAsyncEpoch,
});
const audioBudget = installAudioAllocationGuards({
  blockedWorkletProcessors: BLOCKED_STRUDEL_WORKLET_PROCESSORS,
  allowUntrustedContext: () => !trackUntrustedAudioContexts || isFrameActive(),
  disableOfflineSuspend: true,
  workletControl,
  asyncEpoch: liveAsyncEpoch,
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
  onOfflineAudioContextCreated: (ctx, drainUntrusted) => {
    if (!trackUntrustedAudioContexts || !drainUntrusted) return;
    if (!isFrameActive()) {
      try {
        drainUntrusted();
      } catch {
        /* ignore */
      }
      return;
    }
    _ReflectApply(_MapSet, untrustedOfflineDrains, [ctx, drainUntrusted]);
  },
  onAudioContextCreated: (ctx, releaseSlot) => {
    if (!trackUntrustedAudioContexts || ctx === hostAudioContext) {
      if (releaseSlot) _ReflectApply(_MapSet, hostAudioContextReleases, [ctx, releaseSlot]);
      return;
    }
    if (!isFrameActive()) {
      if (_AudioContextClose) {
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
      return;
    }
    _ReflectApply(_MapSet, untrustedAudioContexts, [ctx, releaseSlot]);
  },
});
// `lockSandboxBuiltins()` below installs override-safe `Object.prototype.then` / `Array.prototype.then`
// locks before signaling `ready` or evaluating any untrusted Strudel code.

const patternSafetyErrors = new WeakSet<object>();
const _WeakSetAdd = WeakSet.prototype.add;
const _WeakSetHas = WeakSet.prototype.has;
const isPatternSafetyError = (value: unknown): boolean =>
  typeof value === "object" && value !== null && (_ReflectApply(_WeakSetHas, patternSafetyErrors, [value]) as boolean);

class PatternSafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PatternSafetyError";
    _ReflectApply(_WeakSetAdd, patternSafetyErrors, [this]);
  }
}

// Guard Strudel's TimeSpan.prototype.spanCycles and intersection BEFORE allocation
// so shifted high-density patterns (e.g. `s("bd*2**30").late(0.5)`) or runaway
// scheduler queries abort in O(1) instead of OOM-crashing the iframe.
let activeSpanBudget: number | null = null;
let activeOpBudget: number | null = null;
let activeBudgetError: PatternSafetyError | null = null;
let inBoundedQuery = false;
(() => {
  const tsProto = TimeSpan?.prototype;
  if (!tsProto) return;
  const estimateSpanCycles = createExactTimeSpanEstimator(
    TimeSpan as unknown as new (begin: number, end: number) => unknown,
  );
  const desc = _ObjectGetOwnPropertyDescriptor(tsProto, "spanCycles");
  if (desc?.get) {
    const origGet = desc.get;
    _ObjectDefineProperty(tsProto, "spanCycles", {
      configurable: false,
      enumerable: desc.enumerable ?? false,
      get(this: unknown) {
        const cap = activeSpanBudget !== null ? _MathMin(MAX_STRUDEL_SPAN_CYCLES, activeSpanBudget) : MAX_STRUDEL_SPAN_CYCLES;
        const est = estimateSpanCycles(this, cap);
        if (!_isFinite(est) || est > MAX_STRUDEL_SPAN_CYCLES || (activeSpanBudget !== null && est > activeSpanBudget)) {
          const err = new PatternSafetyError(`Pattern exceeds safety limit (maximum ${MAX_STRUDEL_CYCLE_EVENTS} events per cycle).`);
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
            const err = new PatternSafetyError(`Pattern exceeds safety limit (maximum ${MAX_STRUDEL_CYCLE_EVENTS} events per cycle).`);
            activeBudgetError = err;
            throw err;
          }
        }
        return _ReflectApply(origIntersection, this, [other]);
      },
    });
  }
})();

// Clamp Superdough reverb IR duration/fade so `roomsize(1e6)` cannot OOM the iframe.
(() => {
  type ReverbNode = ConvolverNode & { duration?: unknown; fade?: unknown; generate?: (...g: unknown[]) => void };
  type ReverbContext = BaseAudioContext & { createReverb?: (...args: unknown[]) => ReverbNode };
  if (typeof BaseAudioContext === "undefined") return;
  const proto = BaseAudioContext.prototype as ReverbContext;
  const origCreate = proto.createReverb;
  if (typeof origCreate !== "function") return;
  const clampDuration = (d: unknown): unknown => {
    if (d === undefined) return undefined;
    const n = _Number(d);
    return _isFinite(n) ? _MathMax(0.01, _MathMin(MAX_REVERB_SECONDS, n)) : 2;
  };
  const clampFade = (f: unknown): unknown => {
    if (f === undefined) return undefined;
    const n = _Number(f);
    return _isFinite(n) ? _MathMax(0, _MathMin(MAX_REVERB_FADE_SECONDS, n)) : 0.1;
  };
  const clampFreq = (hz: unknown, fallback: number): unknown => {
    if (hz === undefined) return undefined;
    const n = _Number(hz);
    return _isFinite(n) ? _MathMax(20, _MathMin(24000, n)) : fallback;
  };
  const origCreateConvolver = proto.createConvolver;
  _ObjectDefineProperty(proto, "createReverb", {
    configurable: false,
    writable: false,
    enumerable: true,
    value(this: BaseAudioContext, ...args: unknown[]) {
      const rawDuration = args[0];
      const rawFade = args[1];
      args[0] = clampDuration(rawDuration);
      args[1] = clampFade(rawFade);
      if (args.length > 2 && args[2] !== undefined) args[2] = clampFreq(args[2], 10000);
      if (args.length > 3 && args[3] !== undefined) args[3] = clampFreq(args[3], 5000);
      // Enforce the per-eval IR generation cap BEFORE `origCreate` invokes the unwrapped initial
      // `convolver.generate(...)` so per-hap FX reverbs and 256-orbit sweeps cannot bypass the cap
      // with synchronous main-thread `Math.pow` loops and side `OfflineAudioContext` storms.
      if (evalReverbGenerations >= MAX_EVAL_REVERB_GENERATIONS && typeof origCreateConvolver === "function") {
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
      evalReverbGenerations++;
      const convolver = _ReflectApply(origCreate, this, args);
      if (rawDuration !== undefined) convolver.duration = args[0];
      if (rawFade !== undefined) convolver.fade = args[1];
      const origGenerate = convolver.generate;
      let convolverGenerations = 1;
      if (typeof origGenerate === "function") {
        _ObjectDefineProperty(convolver, "generate", {
          configurable: false,
          writable: false,
          enumerable: true,
          value(...g: unknown[]) {
            // Unconditionally enforce per-convolver and per-eval IR regeneration caps
            // (even when prior `convolver.buffer` assignments were rejected and left `buffer === null`)
            // so varying roomdim/roomsize/roomlp on every hap cannot trigger main-thread CPU storms.
            if (
              convolverGenerations >= MAX_CONVOLVER_REVERB_GENERATIONS ||
              evalReverbGenerations >= MAX_EVAL_REVERB_GENERATIONS
            ) {
              return;
            }
            convolverGenerations++;
            evalReverbGenerations++;
            const gDur = g[0];
            const gFade = g[1];
            g[0] = clampDuration(gDur);
            g[1] = clampFade(gFade);
            if (g.length > 2 && g[2] !== undefined) g[2] = clampFreq(g[2], 10000);
            if (g.length > 3 && g[3] !== undefined) g[3] = clampFreq(g[3], 5000);
            _ReflectApply(origGenerate, convolver, g);
            if (gDur !== undefined) convolver.duration = g[0];
            if (gFade !== undefined) convolver.fade = g[1];
          },
        });
      }
      return convolver;
    },
  });
})();
// Install epoch-scoped EventTarget listener guards (bypassed until initStrudel() finishes
// registering Strudel's own listeners) BEFORE lockWebAudioPrototypes() seals EventTarget.prototype.
const scopedListeners = installScopedEventListeners({
  label: "Strudel",
  maxListeners: 128,
  initialBypass: true,
  pruneAddedDomNodes: true,
  allowUntrustedRegistration: () => isFrameActive(),
  allowAudioNodeEnded: (receiver) => {
    if (typeof AudioNode !== "function" || !(receiver instanceof AudioNode)) return false;
    if (!hostAudioContext || !_AudioNodeContextGet) return false;
    try {
      return _ReflectApply(_AudioNodeContextGet, receiver, []) === hostAudioContext;
    } catch {
      return false;
    }
  },
});
// Harden Superdough bus-modulator fan-out teardown and disable cross-epoch nodePools retention
// BEFORE lockWebAudioPrototypes() seals AudioNode.prototype.{connect,disconnect}.
const superdoughNodeLifecycle = installSuperdoughAudioNodeLifecycleGuards(globalThis as Record<string, unknown>, {
  onWorkletDisconnected: (node) => {
    _ReflectApply(_SetDelete, activeWorkletNodes, [node]);
  },
});
// Seal Web Audio constructors, prototypes, and EventTarget listener hooks after all host
// wrappers (`installAudioAllocationGuards`, `createReverb`, `scopedListeners`, `superdoughNodeLifecycle`) are installed.
lockWebAudioPrototypes();

// Safari lets this sandboxed frame make sound only after a tap inside it. The page brings the button
// into view when the sound is still suspended, and the waiting evaluation carries on only after the
// host hides the tap overlay and acknowledges audio startup.
const startSoundButton: HTMLElement | null = _DocumentGetElementById
  ? (_ReflectApply(_DocumentGetElementById, document, ["start-sound"]) as HTMLElement | null)
  : document.getElementById("start-sound");
let startSoundActive = IS_WEB_MODE && startSoundButton !== null;
const detachStartSoundButton = (): void => {
  if (!startSoundButton) return;
  try {
    const parent = _NodeParentNodeGet ? (_ReflectApply(_NodeParentNodeGet, startSoundButton, []) as Node | null) : startSoundButton.parentNode;
    if (parent) {
      if (_NodeRemoveChild) _ReflectApply(_NodeRemoveChild, parent, [startSoundButton]);
      else parent.removeChild(startSoundButton);
    }
  } catch {
    /* ignore if already detached */
  }
};
if (!IS_WEB_MODE) {
  detachStartSoundButton();
} else if (startSoundButton) {
  scopedListeners.addHostListener(startSoundButton, "click", (event: Event) => {
    if (!startSoundActive || !isTrustedEvent(event) || !_AudioContextResume) return;
    _ReflectApply(_PromiseCatch, _ReflectApply(_AudioContextResume, getAudioContext(), []) as Promise<void>, [() => {}]);
  });
}

// The web build serves this frame beside its page, on one of two addresses. Only that page may drive it.
// location.origin comes from the address, so the sandbox does not hide it. Only self.origin is "null" here.
const WEB_ORIGIN = location.origin === "https://app.omnisynth.music" ? "https://app.omnisynth.music" : "https://share.omnisynth.music";
const DEV_PARENTS = new Set(IS_WEB_MODE ? [WEB_ORIGIN] : ["http://localhost:1420", "http://127.0.0.1:1420"]);
function initialReplyOrigin(): string {
  if (IS_WEB_MODE) return WEB_ORIGIN;
  try {
    const refOrigin = document.referrer ? new URL(document.referrer).origin : "";
    if (DEV_PARENTS.has(refOrigin)) return refOrigin;
  } catch {
    /* ignore malformed referrer */
  }
  return "*";
}

let error: string | null = null;
let playing = false;
let generation = 0;
let events = 0;
let ready = false;
let commands: Promise<void> = _PromiseResolve();
let replyOrigin = initialReplyOrigin();
let lastRejectedCps: number | null = null;
let tempoOverride: number | undefined;
let sourceCps = 0.5;
let allowHostCpsWrite = false;
let inQueryArcDepth = 0;
let replHandle: Awaited<ReturnType<typeof initStrudel>> | null = null;
function setHostCps(value: number): void {
  allowHostCpsWrite = true;
  try {
    replHandle?.scheduler.setCps(value);
  } finally {
    allowHostCpsWrite = false;
  }
}
const message = (value: Record<string, unknown>) =>
  _postMessage({ channel: "omnisynth-strudel", token: FRAME_TOKEN, operation: generation, ...value }, replyOrigin);
const state = () => ({ cycle: playing ? replHandle?.scheduler.now?.() : 0, playing, error, events, cps: replHandle?.scheduler.cps, audioContext: readAudioContextState(getAudioContext()) });

function validTempo(value: unknown): value is number {
  return typeof value === "number" && _isFinite(value) && value >= MIN_STRUDEL_CPS && value <= MAX_STRUDEL_CPS;
}

const MAX_PROTO_CHAIN_DEPTH = 64;
function assertNoCustomProtoOverride(target: object, prop: "then" | "set" | "withValue" | "analyze"): void {
  let cur: object | null = target;
  let depth = 0;
  while (cur !== null && depth < MAX_PROTO_CHAIN_DEPTH) {
    if (cur === Object.prototype || cur === StrudelPatternCtor?.prototype) return;
    if (_ObjectGetOwnPropertyDescriptor(cur, prop) !== undefined) {
      throw new PatternSafetyError(`Pattern must not define or inherit a custom ${prop} property.`);
    }
    cur = _ObjectGetPrototypeOf(cur) as object | null;
    depth++;
  }
  if (cur !== null && cur !== Object.prototype && cur !== StrudelPatternCtor?.prototype) {
    throw new PatternSafetyError("Pattern prototype chain exceeds safety depth.");
  }
}

function assertNoCustomThen(target: object): void {
  assertNoCustomProtoOverride(target, "then");
}

/**
 * Wrap the active Strudel pattern's `queryArc` so EVERY background Cyclist tick
 * (including cycles >= 1 such as `cat(silence, stack(...))`) enforces TimeSpan/op
 * budgets, per-cycle onset caps, and per-hap CPS bounds, auto-hushing on violation.
 */
function guardLivePattern(pattern: Pattern): Pattern {
  if (!pattern || typeof pattern !== "object") {
    throw new PatternSafetyError("Code did not produce a guardable Strudel pattern.");
  }
  assertNoCustomThen(pattern);
  const origQueryArc = pattern.queryArc;
  if (typeof origQueryArc !== "function") {
    throw new PatternSafetyError("Pattern queryArc is missing and cannot be guarded.");
  }
  const onsetTracker = createLiveCycleOnsetTracker(MAX_STRUDEL_CYCLE_EVENTS);
  const ownerGeneration = generation;
  let tripped = false;
  const trip = (msg: string): Hap[] => {
    if (tripped) return [];
    tripped = true;
    frameStopped = true;
    playing = false;
    error = msg;
    clearEvalEffects(evalInFlight > 0 ? "prior-only" : "all");
    message({ type: "meter", meters: [], rms: 0, bands: [0, 0, 0, 0], ...state() });
    // Defer hush() until after zyklus's synchronous `while (phase < lookahead)` tick exits;
    // calling clock.stop() synchronously resets `phase = 0` mid-loop and hangs the frame.
    _setTimeout(() => {
      if (generation !== ownerGeneration) return;
      try {
        hush();
      } catch {
        /* ignore hush failure during safety trip */
      }
      try {
        resetGlobalEffects();
      } catch {
        /* ignore */
      }
      resetStrudelTimelines();
      resetStrudelSoundMapToBaseline(capturedSoundMap);
    }, 0);
    return [];
  };
  try {
    _ObjectDefineProperty(pattern, "queryArc", {
      configurable: false,
      writable: false,
      enumerable: false,
      value(this: Pattern, start: number, end: number, controls?: Record<string, unknown>): Hap[] {
        const fwd = arguments.length >= 3 ? [start, end, controls] : [start, end];
        if (inBoundedQuery) {
          return _ReflectApply(origQueryArc, this, fwd) as Hap[];
        }
        if (tripped) return [];
        const prevSpan = activeSpanBudget;
        const prevOp = activeOpBudget;
        const prevErr = activeBudgetError;
        activeSpanBudget = MAX_STRUDEL_CYCLE_EVENTS * 16;
        activeOpBudget = MAX_STRUDEL_CYCLE_EVENTS * 32;
        activeBudgetError = null;
        inQueryArcDepth++;
        try {
          const rawHaps = _ReflectApply(origQueryArc, this, fwd);
          const budgetErr = activeBudgetError as PatternSafetyError | null;
          if (budgetErr) return trip(budgetErr.message);
          const ctrlCps =
            controls && typeof controls._cps === "number" && _isFinite(controls._cps) && controls._cps >= MIN_STRUDEL_CPS
              ? controls._cps
              : undefined;
          const liveCps =
            replHandle?.scheduler && _isFinite(replHandle.scheduler.cps) && replHandle.scheduler.cps >= MIN_STRUDEL_CPS
              ? replHandle.scheduler.cps
              : undefined;
          const activeCps =
            ctrlCps !== undefined && liveCps !== undefined
              ? _MathMin(ctrlCps, liveCps)
              : (liveCps ?? ctrlCps ?? 0.5);
          const mat = materializeGuardedStrudelHaps(rawHaps, {
            maxHaps: MAX_STRUDEL_CYCLE_EVENTS,
            maxCps: MAX_STRUDEL_CPS,
            maxDurationSeconds: MAX_STRUDEL_VOICE_DURATION_SECONDS,
            cps: activeCps,
            overrideCps: tempoOverride,
            hapOptions: {
              allowMeterAnalyze: true,
              getSoundMap: () => capturedSoundMap,
            },
          });
          if (!mat.ok) {
            if (mat.reason === "cps") {
              return trip(`Pattern tempo exceeds safety limit (maximum ${MAX_STRUDEL_CPS} cps).`);
            }
            if (mat.reason === "limit") {
              return trip(`Pattern exceeds safety limit (maximum ${MAX_STRUDEL_CYCLE_EVENTS} events per cycle).`);
            }
            return trip("Pattern event could not be safely materialized.");
          }
          const haps = mat.haps;
          const startNum = _Number(start);
          const endNum = _Number(end);
          const sliceSpan = _isFinite(startNum) && _isFinite(endNum) && endNum > startNum ? endNum - startNum : 0;
          // Bound per-tick onset density proportional to slice length (and hard-cap at 512) so a dense
          // high-CPS tick cannot flood superdough before synchronous voice admission runs.
          const maxTickOnsets = _MathMin(512, _MathMax(256, _MathCeil(sliceSpan * MAX_STRUDEL_CYCLE_EVENTS * 1.5)));
          if (!onsetTracker.recordTick(startNum, haps, maxTickOnsets, endNum)) {
            return trip(`Pattern exceeds safety limit (maximum ${MAX_STRUDEL_CYCLE_EVENTS} events per cycle).`);
          }
          return haps;
        } catch (err) {
          if (isPatternSafetyError(err)) return trip(safeExtractErrorMessage(err, "Pattern exceeded safety limit."));
          throw err;
        } finally {
          inQueryArcDepth--;
          activeSpanBudget = prevSpan;
          activeOpBudget = prevOp;
          activeBudgetError = prevErr;
        }
      },
    });
  } catch {
    throw new PatternSafetyError("Pattern queryArc cannot be guarded.");
  }
  return pattern;
}

// Capture and lock Pattern.prototype.analyze before initStrudel() runs so untrusted code
// cannot bypass guardLivePattern via `Pattern.prototype.analyze = () => null` (which would
// fall back to `|| he` in @strudel/web). Full Pattern.prototype lockdown (`.play()`,
// `.supradough()`, `.dough()`, `.rawdsp()`, `.soundfont()`, `.then`) runs right after
// initStrudel() completes — still before any untrusted code can evaluate — so initialization
// and soundfont/worklet registration cannot fail on pre-locked properties.
const origPatternAnalyze = (StrudelPatternCtor?.prototype as { analyze?: (id: number) => Pattern } | undefined)?.analyze;
(() => {
  const patProto = StrudelPatternCtor?.prototype as Record<string, unknown> | undefined;
  if (!patProto) return;
  if (typeof origPatternAnalyze === "function") {
    _ObjectDefineProperty(patProto, "analyze", {
      configurable: false,
      writable: false,
      enumerable: false,
      value: origPatternAnalyze,
    });
  }
})();

const MAX_STRUDEL_POLYPHONY = 256;
const DEFAULT_STRUDEL_POLYPHONY = 128;
const MAX_STRUDEL_LOADER_CALLS_PER_EVAL = 64;

type TrackedLiveVoiceHandle = {
  node?: { gain?: { linearRampToValueAtTime?: (v: number, t: number) => void } };
  stop?: (t: number) => void;
};
type TrackedLiveVoiceSlot = {
  epoch: number;
  endTime: number;
  handle: TrackedLiveVoiceHandle | null;
  stolen: boolean;
};
const trackedLiveVoices: TrackedLiveVoiceSlot[] = [];

function stopTrackedVoiceHandle(handle: TrackedLiveVoiceHandle | null, atTime: number): void {
  if (!handle) return;
  try {
    handle.node?.gain?.linearRampToValueAtTime?.(0, atTime);
  } catch {
    /* ignore */
  }
  try {
    handle.stop?.(atTime);
  } catch {
    /* ignore */
  }
}

function clearTrackedLiveVoices(): void {
  const now = hostAudioContext ? hostAudioContext.currentTime : 0;
  for (let i = 0; i < trackedLiveVoices.length; i++) {
    trackedLiveVoices[i].stolen = true;
    stopTrackedVoiceHandle(trackedLiveVoices[i].handle, now + 0.05);
  }
  trackedLiveVoices.length = 0;
}

/**
 * Synchronous voice admission guard invoked before Superdough's `onTrigger`:
 * closes the `superdough()` microtask race where hundreds/thousands of haps dispatched in the
 * same `Cyclist` tick all observe a stale pre-`await` `activeSoundSources.size` and bypass `maxPolyphony`.
 */
// Sliding-window rate limits (per 1s wall-clock window) for expensive per-trigger synth/buffer
// allocations in live playback (crackle 2s AudioBuffers, sbd tanh waveshapers, custom PeriodicWave
// FFTs, reversed sample clones, and ZZFX synchronous JS synthesis).
const MAX_LIVE_CRACKLE_PER_SEC = 16;
const MAX_LIVE_SBD_PER_SEC = 32;
const MAX_LIVE_PERIODIC_WAVE_HARMONICS_PER_SEC = 4096;
const MAX_LIVE_REVERSED_SAMPLES_PER_SEC = 16;
const MAX_LIVE_ZZFX_SECONDS_PER_SEC = 8;
let liveRateWindowStartMs = 0;
let liveCrackleInWindow = 0;
let liveSbdInWindow = 0;
let liveHarmonicsInWindow = 0;
let liveReversedSamplesInWindow = 0;
let liveZzfxSecondsInWindow = 0;

function resetLiveRateWindows(): void {
  liveRateWindowStartMs = _performanceNow();
  liveCrackleInWindow = 0;
  liveSbdInWindow = 0;
  liveHarmonicsInWindow = 0;
  liveReversedSamplesInWindow = 0;
  liveZzfxSecondsInWindow = 0;
}

function advanceLiveRateWindow(): void {
  const nowMs = _performanceNow();
  if (nowMs - liveRateWindowStartMs >= 1000 || nowMs < liveRateWindowStartMs) {
    liveRateWindowStartMs = nowMs;
    liveCrackleInWindow = 0;
    liveSbdInWindow = 0;
    liveHarmonicsInWindow = 0;
    liveReversedSamplesInWindow = 0;
    liveZzfxSecondsInWindow = 0;
  }
}

function consumeLiveZzfxSeconds(sec: number): boolean {
  if (frameStopped || !_isFinite(sec) || sec < 0) return false;
  advanceLiveRateWindow();
  if (liveZzfxSecondsInWindow + sec > MAX_LIVE_ZZFX_SECONDS_PER_SEC) {
    return false;
  }
  liveZzfxSecondsInWindow += sec;
  return true;
}

function admitLiveVoiceTrigger(t: unknown, safeVal: unknown, soundName: string, meta?: StrudelVoiceTriggerMeta) {
  if (frameStopped) return false;
  advanceLiveRateWindow();
  if (soundName === "crackle") {
    if (liveCrackleInWindow >= MAX_LIVE_CRACKLE_PER_SEC) return false;
    liveCrackleInWindow++;
  } else if (soundName === "sbd") {
    if (liveSbdInWindow >= MAX_LIVE_SBD_PER_SEC) return false;
    liveSbdInWindow++;
  }
  const harmonics = countStrudelPeriodicWaveHarmonics(safeVal, soundName);
  if (harmonics > 0) {
    if (liveHarmonicsInWindow + harmonics > MAX_LIVE_PERIODIC_WAVE_HARMONICS_PER_SEC) return false;
    liveHarmonicsInWindow += harmonics;
  }
  if (meta?.isSample && safeVal && typeof safeVal === "object") {
    const speed = (safeVal as Record<string, unknown>).speed;
    if (typeof speed === "number" && _isFinite(speed) && speed < 0) {
      if (liveReversedSamplesInWindow >= MAX_LIVE_REVERSED_SAMPLES_PER_SEC) return false;
      liveReversedSamplesInWindow++;
    }
  }
  const now = hostAudioContext ? hostAudioContext.currentTime : 0;
  const startT = typeof t === "number" && _isFinite(t) ? t : now;
  const pruneT = _MathMax(now, startT);
  for (let i = trackedLiveVoices.length - 1; i >= 0; i--) {
    if (trackedLiveVoices[i].endTime <= pruneT) {
      trackedLiveVoices[i].stolen = true;
      _ReflectApply(_ArraySplice, trackedLiveVoices, [i, 1]);
    }
  }
  // Steal already-resolved older voices when at polyphony capacity; if `currentMaxPolyphony`
  // voices are already in-flight synchronously in this tick, drop the excess voice before
  // allocating any Web Audio nodes.
  let stealIdx = 0;
  while (trackedLiveVoices.length >= currentMaxPolyphony && stealIdx < trackedLiveVoices.length) {
    const candidate = trackedLiveVoices[stealIdx];
    if (candidate.handle !== null) {
      _ReflectApply(_ArraySplice, trackedLiveVoices, [stealIdx, 1]);
      candidate.stolen = true;
      stopTrackedVoiceHandle(candidate.handle, startT + 0.25);
    } else {
      stealIdx++;
    }
  }
  if (trackedLiveVoices.length >= currentMaxPolyphony) {
    return false;
  }
  const valRec = safeVal && typeof safeVal === "object" ? (safeVal as Record<string, unknown>) : null;
  const numOpt = (k: string, fb: number): number => {
    const raw = valRec?.[k];
    if (raw === undefined || raw === null) return fb;
    const n = _Number(raw);
    return _isFinite(n) && n >= 0 ? _MathMin(MAX_STRUDEL_VOICE_DURATION_SECONDS, n) : fb;
  };
  // When `value.duration` is omitted inside `onTrigger`, hap duration is unknown; default
  // conservatively to `MAX_STRUDEL_VOICE_DURATION_SECONDS` (relying on `onDone()` to remove
  // finished slots promptly) and include positive `nudge` so sustained/nudged voices are never
  // prematurely evicted from `trackedLiveVoices` before they finish playing.
  const dur = numOpt("duration", MAX_STRUDEL_VOICE_DURATION_SECONDS);
  const envSpan = numOpt("attack", 0) + numOpt("hold", 0) + numOpt("decay", 0);
  const rel = numOpt("release", 0.1) + numOpt("FXrelease", 0);
  const posNudge = numOpt("nudge", 0);
  const slot: TrackedLiveVoiceSlot = {
    epoch: evalEpoch,
    endTime: startT + posNudge + _MathMax(dur, envSpan) + rel + 0.05,
    handle: null,
    stolen: false,
  };
  _ReflectApply(_ArrayPush, trackedLiveVoices, [slot]);
  const removeSlot = () => {
    const idx = _ReflectApply(_ArrayIndexOf, trackedLiveVoices, [slot]) as number;
    if (idx >= 0) _ReflectApply(_ArraySplice, trackedLiveVoices, [idx, 1]);
  };
  return {
    onHandle(handle: unknown): boolean {
      const h = handle && typeof handle === "object" ? (handle as TrackedLiveVoiceHandle) : null;
      if (slot.stolen || frameStopped || slot.epoch !== evalEpoch) {
        removeSlot();
        const curNow = hostAudioContext ? hostAudioContext.currentTime : 0;
        stopTrackedVoiceHandle(h, curNow + 0.05);
        return false;
      }
      slot.handle = h;
      return true;
    },
    onDone() {
      removeSlot();
    },
  };
}

let capturedSoundMap: SuperdoughSoundMapLike | null = null;
let capturedSetMaxPolyphony: ((x: number) => unknown) | null = null;
let currentMaxPolyphony = DEFAULT_STRUDEL_POLYPHONY;
let loaderCallsInEval = 0;
let lastEditedPattern: Pattern | null = null;
let activeEvalTicket: number | null = null;
let evalInFlight = 0;
let bootstrappingRepl = false;
let bootstrapEvalError: Error | null = null;

// Disarm Superdough's `initAudioOnFirstClick()` document "mousedown" listener during
// `initStrudel()`: the Strudel iframe is off-screen (never clicked by a user), and if left
// armed an untrusted pattern can dispatch a synthetic `mousedown` event that calls
// `initAudio(undefined)` -> `setMaxPolyphony(undefined)` -> `maxPolyphony = NaN`,
// permanently disabling voice stealing.
const initMousedownListeners: Array<{
  listener: EventListenerOrEventListenerObject;
  options: boolean | AddEventListenerOptions | undefined;
}> = [];
const _origDocAddEventListener = EventTarget.prototype.addEventListener;
const _origDocRemoveEventListener = EventTarget.prototype.removeEventListener;
_ObjectDefineProperty(document, "addEventListener", {
  configurable: true,
  writable: true,
  enumerable: false,
  value(
    this: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (this === document && type === "mousedown" && listener) {
      initMousedownListeners.push({ listener, options });
      return;
    }
    return _ReflectApply(_origDocAddEventListener, this, [type, listener, options]);
  },
});
let initializationRaw: ReturnType<typeof initStrudel>;
try {
  initializationRaw = initStrudel({
  editPattern: (pattern: Pattern) => {
    if (bootstrappingRepl) return pattern;
    if (activeEvalTicket === null || activeEvalTicket !== generation) {
      throw new PatternSafetyError("Evaluation timed out or was superseded.");
    }
    if (
      !pattern ||
      typeof pattern !== "object" ||
      (typeof StrudelPatternCtor === "function" && !(pattern instanceof StrudelPatternCtor))
    ) {
      throw new PatternSafetyError("Code did not produce a Strudel pattern.");
    }
    assertNoCustomThen(pattern);
    assertNoCustomProtoOverride(pattern, "set");
    assertNoCustomProtoOverride(pattern, "withValue");
    assertNoCustomProtoOverride(pattern, "analyze");
    const analyzed = typeof origPatternAnalyze === "function"
      ? (_ReflectApply(origPatternAnalyze, pattern, [1]) as Pattern)
      : pattern;
    if (
      !analyzed ||
      typeof analyzed !== "object" ||
      (typeof StrudelPatternCtor === "function" && !(analyzed instanceof StrudelPatternCtor))
    ) {
      throw new PatternSafetyError("Code did not produce a Strudel pattern.");
    }
    const guarded = guardLivePattern(analyzed);
    lastEditedPattern = guarded;
    return guarded;
  },
  beforeStart: () => {
    if (capturedSetMaxPolyphony) {
      _ReflectApply(capturedSetMaxPolyphony, undefined, [currentMaxPolyphony]);
    }
    hardenSuperdoughSoundMap(capturedSoundMap, {
      allowMeterAnalyze: true,
      getSoundMap: () => capturedSoundMap,
    });
    return getAudioContext().resume();
  },
  onToggle: (value: boolean) => { playing = value; },
  onUpdateState: (value: { error?: Error }) => {
    if ((activeEvalTicket !== null && activeEvalTicket === generation) || (evalInFlight === 0 && playing)) {
      error = value.error != null ? safeExtractErrorMessage(value.error) : null;
    }
  },
  onEvalError: (value: Error) => {
    if (bootstrappingRepl) {
      bootstrapEvalError = value;
      return;
    }
    if (activeEvalTicket !== null && activeEvalTicket === generation) {
      error = safeExtractErrorMessage(value);
    }
  },
  });
} finally {
  delete (document as unknown as Record<string, unknown>).addEventListener;
  for (let i = 0; i < initMousedownListeners.length; i++) {
    const entry = initMousedownListeners[i];
    try {
      _ReflectApply(_origDocRemoveEventListener, document, ["mousedown", entry.listener, entry.options]);
    } catch {
      /* ignore */
    }
  }
}
const MAX_EVAL_TIMERS = 128;
const evalTimeouts = new _Map<unknown, number>();
const evalIntervals = new _Map<unknown, number>();
const evalRafs = new _Map<number, number>();
let pendingEvalTimeouts = 0;
let pendingEvalIntervals = 0;
let pendingEvalRafs = 0;
const mapSize = (map: Map<unknown, number>): number =>
  _MapSizeGet ? (_ReflectApply(_MapSizeGet, map, []) as number) : map.size;
const isActiveCurrentEval = (): boolean => activeEvalTicket !== null && activeEvalTicket === generation;
const isFrameActive = isLiveFrameActive;

function stopAndClearWorkletNodes(): void {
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

// SuperDough replaces the output gain on reset. Attach only to its current
// stereo monitor using captured native Web Audio constructors/methods so untrusted
// audio-budget exhaustion can never bypass the monitor limiter or double-route audio.
const curve = monitorCurve();
let monitored: GainNode | undefined;
let monitorTrim: GainNode | undefined;
let masterMeter: AnalyserNode | undefined;
let monitorShaper: WaveShaperNode | undefined;
function hostConnectNode(src: AudioNode, dst: AudioNode): AudioNode {
  if (_AudioNodeConnect) return _ReflectApply(_AudioNodeConnect, src, [dst]) as AudioNode;
  return src.connect(dst);
}
function hostDisconnectNode(src: AudioNode, dst?: AudioNode): void {
  if (_AudioNodeDisconnect) {
    _ReflectApply(_AudioNodeDisconnect, src, dst ? [dst] : []);
  } else if (dst) {
    src.disconnect(dst);
  } else {
    src.disconnect();
  }
}
function hostCreateAnalyser(ctx: BaseAudioContext): AnalyserNode {
  const meter = _NativeCreateAnalyser
    ? (_ReflectApply(_NativeCreateAnalyser, ctx, []) as AnalyserNode)
    : ctx.createAnalyser();
  if (_NativeAnalyserFftSizeSet) _ReflectApply(_NativeAnalyserFftSizeSet, meter, [1024]);
  else meter.fftSize = 1024;
  return meter;
}
function trackController() {
  const controller = getSuperdoughAudioController() as { output?: { destinationGain?: GainNode } } | undefined;
  superdoughNodeLifecycle.trackBusController(controller);
  const output = controller?.output?.destinationGain;
  if (!output || monitored === output) return;
  const ctx = _AudioNodeContextGet ? (_ReflectApply(_AudioNodeContextGet, output, []) as BaseAudioContext) : output.context;
  const dest = _NativeBaseAudioContextDestGet
    ? (_ReflectApply(_NativeBaseAudioContextDestGet, ctx, []) as AudioDestinationNode)
    : ctx.destination;
  const trim = _NativeGainNode ? new _NativeGainNode(ctx, { gain: 0.25 }) : new GainNode(ctx, { gain: 0.25 });
  const shaper = _NativeWaveShaperNode
    ? new _NativeWaveShaperNode(ctx, { curve, oversample: "4x" })
    : new WaveShaperNode(ctx, { curve, oversample: "4x" });
  const nextMeter = hostCreateAnalyser(ctx);
  if (monitored && monitorTrim && monitorShaper) {
    try { hostDisconnectNode(monitored, monitorTrim); } catch { /* already detached */ }
    try { hostDisconnectNode(monitorTrim); } catch { /* already detached */ }
    try { hostDisconnectNode(monitorShaper); } catch { /* already detached */ }
  }
  hostConnectNode(trim, shaper);
  hostConnectNode(shaper, dest);
  hostConnectNode(shaper, nextMeter);
  hostConnectNode(output, trim);
  try { hostDisconnectNode(output, dest); } catch { /* already detached */ }
  monitored = output;
  monitorTrim = trim;
  monitorShaper = shaper;
  masterMeter = nextMeter;
}

type Strip = { node: GainNode; meter: AnalyserNode };
let strips: Strip[] = [];
function disconnectMeters() {
  for (let i = 0; i < strips.length; i++) {
    const { node, meter } = strips[i];
    try { hostDisconnectNode(node, meter); } catch { /* orbit already detached */ }
  }
  strips = [];
}
function setMix(levels: unknown, initial: boolean) {
  if (!_ArrayIsArray(levels) || levels.length !== 6) {
    throw new _Error("Expected six channel levels.");
  }
  const cleanLevels: number[] = [];
  for (let i = 0; i < 6; i++) {
    const x = levels[i];
    if (typeof x !== "number" || !_isFinite(x) || x < 0 || x > 1.5) {
      throw new _Error("Expected six channel levels.");
    }
    cleanLevels[i] = x;
  }
  if (initial) {
    const controller = getSuperdoughAudioController() as { getOrbit(id: number, channels: number[]): { output: GainNode } };
    disconnectMeters();
    const created: Strip[] = [];
    try {
      for (let i = 0; i < 6; i++) {
        const node = controller.getOrbit(i, [0, 1]).output;
        const ctx = _AudioNodeContextGet ? (_ReflectApply(_AudioNodeContextGet, node, []) as BaseAudioContext) : node.context;
        const meter = hostCreateAnalyser(ctx);
        hostConnectNode(node, meter);
        created[i] = { node, meter };
      }
    } catch (err) {
      for (let i = 0; i < created.length; i++) {
        try { hostDisconnectNode(created[i].node, created[i].meter); } catch { /* ignore */ }
      }
      throw err;
    }
    strips = created;
  }
  if (strips.length !== 6) throw new _Error("Start a studio score before mixing.");
  for (let i = 0; i < 6; i++) {
    const { node } = strips[i];
    const gainParam = _NativeGainParamGet ? (_ReflectApply(_NativeGainParamGet, node, []) as AudioParam) : node.gain;
    if (initial) {
      if (_NativeAudioParamValueSet) _ReflectApply(_NativeAudioParamValueSet, gainParam, [cleanLevels[i]]);
      else gainParam.value = cleanLevels[i];
    } else {
      const ctx = _AudioNodeContextGet ? (_ReflectApply(_AudioNodeContextGet, node, []) as BaseAudioContext) : node.context;
      const now = _NativeBaseAudioContextCurrentTimeGet
        ? (_ReflectApply(_NativeBaseAudioContextCurrentTimeGet, ctx, []) as number)
        : ctx.currentTime;
      if (_NativeAudioParamSetTargetAtTime) {
        _ReflectApply(_NativeAudioParamSetTargetAtTime, gainParam, [cleanLevels[i], now, 0.009]);
      } else {
        gainParam.setTargetAtTime(cleanLevels[i], now, 0.009);
      }
    }
  }
}

function resetGlobalEffects(): void {
  disconnectMeters();
  try {
    rawResetGlobalEffects();
  } finally {
    try {
      trackController();
    } catch {
      /* AudioController may not be initialized yet */
    }
    resetStrudelCutGroups();
    stopAndClearWorkletNodes();
  }
}

function closeUntrustedAudioContexts(): void {
  stopAndClearWorkletNodes();
  const iter = _ReflectApply(_MapEntries, untrustedAudioContexts, []) as IterableIterator<[AudioContext, (() => void) | undefined]>;
  for (;;) {
    const step = _ReflectApply(_MapIterNext, iter, []) as IteratorResult<[AudioContext, (() => void) | undefined]>;
    if (step.done) break;
    const [ctx, releaseSlot] = step.value;
    if (ctx && ctx !== hostAudioContext && _AudioContextClose) {
      try {
        const p = _ReflectApply(_AudioContextClose, ctx, []) as Promise<void> | undefined;
        if (p && typeof p === "object") {
          _ReflectApply(_PromiseCatch, p, [() => {}]);
        }
      } catch {
        /* ignore already-closed context */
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

function scrubUntrustedGlobals(): void {
  globalDefineGuard?.scrubBlockedProtos();
  if (globalBaselineScrubber && !globalBaselineScrubber.scrub()) {
    globalScrubCorrupted = true;
  }
}

let evalLoaderAbortCtrl: AbortController | null = null;
function currentEvalLoaderSignal(): AbortSignal | undefined {
  if (!_AbortController) return undefined;
  if (!evalLoaderAbortCtrl) evalLoaderAbortCtrl = new _AbortController();
  return _AbortControllerSignalGet
    ? (_ReflectApply(_AbortControllerSignalGet, evalLoaderAbortCtrl, []) as AbortSignal)
    : evalLoaderAbortCtrl.signal;
}
function abortEvalLoaderFetches(): void {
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
  resetStrudelSoundMapLoadQueue(capturedSoundMap);
}

function clearEvalEffects(mode: "all" | "prior-only" = "all"): void {
  // Prune untrusted DOM nodes and inline handlers BEFORE advancing `evalEpoch` and draining timers
  // so any browser lifecycle callback triggered during DOM removal cannot register into the new epoch.
  scopedListeners.resetEpoch();
  if (!startSoundActive) detachStartSoundButton();
  abortEvalLoaderFetches();
  clearStrudelIrFetchPermits();
  if (inFlightHostFetches > 0) {
    // An in-flight Superdough/soundfont fetch will be orphaned by `evalEpoch++`, leaving
    // module-scoped `loadCache[url]` stuck as a never-resolving Promise until iframe reset.
    poisonedLoadCache = true;
  }
  graphicsGuards.revokeTrackedBlobUrls();
  if (mode === "all") {
    settlingEvalEpoch = null;
    evalEpoch++;
    clearTrackedLiveVoices();
    resetStrudelCutGroups();
    stopAndClearWorkletNodes();
    resetLiveRateWindows();
  } else {
    // `stop` arrived while an async evaluation is settling: allow already-pending `setTimeout`s
    // from `activeEvalEpoch` to fire once so `await new Promise(r => setTimeout(r, ...))` settles
    // cleanly as superseded, while advancing `evalEpoch` so they cannot reschedule new timers and
    // immediately revoking all intervals, rAFs, event listeners, DOM additions, and untrusted AudioContexts.
    settlingEvalEpoch = activeEvalEpoch;
    evalEpoch++;
  }
  const drainTimers = (
    map: Map<unknown, number>,
    cancel: (id: unknown) => void,
    keepEpoch: number | null,
  ) => {
    const iter = _ReflectApply(_MapEntries, map, []) as IterableIterator<[unknown, number]>;
    const toRemove: unknown[] = [];
    for (;;) {
      const step = _ReflectApply(_MapIterNext, iter, []) as IteratorResult<[unknown, number]>;
      if (step.done) break;
      const [handle, ownerEpoch] = step.value;
      if (keepEpoch !== null && ownerEpoch === keepEpoch) continue;
      toRemove[toRemove.length] = handle;
      try {
        cancel(handle);
      } catch {
        /* ignore */
      }
    }
    if (keepEpoch === null) {
      _ReflectApply(_MapClear, map, []);
    } else {
      for (let i = 0; i < toRemove.length; i++) {
        _ReflectApply(_MapDelete, map, [toRemove[i]]);
      }
    }
  };
  const keepTimeoutEpoch = mode === "prior-only" ? activeEvalEpoch : null;
  drainTimers(evalTimeouts, (id) => _clearTimeout(id as number), keepTimeoutEpoch);
  drainTimers(evalIntervals, (id) => _clearInterval(id as number), null);
  if (_cancelAnimationFrame) {
    drainTimers(evalRafs as Map<unknown, number>, (id) => _cancelAnimationFrame(id as number), null);
  }
  evalReverbGenerations = 0;
  closeUntrustedAudioContexts();
  if (mode === "all") {
    pendingGlobalScrub = false;
    scrubUntrustedGlobals();
  } else {
    // Defer global scrubbing until retained prior-only timeout continuations settle cleanly.
    pendingGlobalScrub = true;
  }
}

function installEvalTimers(): void {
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
    if (typeof cb !== "function") throw new _Error("Strudel setTimeout() requires a function callback.");
    if (!isFrameActive()) {
      throw new _Error("Strudel setTimeout() is disabled while playback is stopped.");
    }
    // Coerce delay BEFORE checking capacity so re-entrant `delay.valueOf()` cannot bypass MAX_EVAL_TIMERS.
    const safeDelay = delay === undefined ? 0 : _Number(delay);
    if (mapSize(evalTimeouts) + pendingEvalTimeouts >= MAX_EVAL_TIMERS) {
      throw new _Error("Strudel setTimeout() active timer limit exceeded.");
    }
    const ownerEpoch = evalEpoch;
    let handle: unknown;
    pendingEvalTimeouts++;
    try {
      handle = _setTimeout(() => {
        _ReflectApply(_MapDelete, evalTimeouts, [handle]);
        const isSettling = ownerEpoch === settlingEvalEpoch && activeEvalTicket === null;
        if (ownerEpoch !== evalEpoch && !isSettling) return;
        try {
          inUntrustedTimerDepth++;
          try {
            _ReflectApply(cb as (...a: unknown[]) => unknown, undefined, rest);
          } finally {
            inUntrustedTimerDepth--;
          }
        } finally {
          if (isSettling) {
            scopedListeners.resetEpoch();
            closeUntrustedAudioContexts();
            graphicsGuards.revokeTrackedBlobUrls();
            if (!startSoundActive) detachStartSoundButton();
            evalReverbGenerations = 0;
            // Also prune any effects created by immediate async promise continuations resumed by `cb`.
            _ReflectApply(_PromiseThen, _PromiseResolve(), [
              () => {
                if (settlingEvalEpoch === ownerEpoch && activeEvalTicket === null) {
                  scopedListeners.resetEpoch();
                  closeUntrustedAudioContexts();
                  graphicsGuards.revokeTrackedBlobUrls();
                  if (!startSoundActive) detachStartSoundButton();
                  evalReverbGenerations = 0;
                }
              },
            ]);
          }
        }
      }, safeDelay);
    } finally {
      pendingEvalTimeouts--;
    }
    _ReflectApply(_MapSet, evalTimeouts, [handle, ownerEpoch]);
    return handle;
  });
  defineTimer("clearTimeout", function clearTimeout(id?: unknown) {
    if (_ReflectApply(_MapHas, evalTimeouts, [id]) as boolean) {
      _ReflectApply(_MapDelete, evalTimeouts, [id]);
      _clearTimeout(id as number);
      return;
    }
    const n = _Number(id);
    if (_ReflectApply(_MapHas, evalTimeouts, [n]) as boolean) {
      _ReflectApply(_MapDelete, evalTimeouts, [n]);
      _clearTimeout(n);
    }
  });
  defineTimer("setInterval", function setInterval(cb: unknown, delay?: unknown, ...rest: unknown[]) {
    if (typeof cb !== "function") throw new _Error("Strudel setInterval() requires a function callback.");
    if (!isFrameActive()) {
      throw new _Error("Strudel setInterval() is disabled while playback is stopped.");
    }
    const safeDelay = delay === undefined ? 0 : _Number(delay);
    if (mapSize(evalIntervals) + pendingEvalIntervals >= MAX_EVAL_TIMERS) {
      throw new _Error("Strudel setInterval() active timer limit exceeded.");
    }
    const ownerEpoch = evalEpoch;
    let handle: unknown;
    pendingEvalIntervals++;
    try {
      handle = _setInterval(() => {
        if (ownerEpoch !== evalEpoch) {
          _ReflectApply(_MapDelete, evalIntervals, [handle]);
          _clearInterval(handle as number);
          return;
        }
        inUntrustedTimerDepth++;
        try {
          _ReflectApply(cb as (...a: unknown[]) => unknown, undefined, rest);
        } finally {
          inUntrustedTimerDepth--;
        }
      }, safeDelay);
    } finally {
      pendingEvalIntervals--;
    }
    _ReflectApply(_MapSet, evalIntervals, [handle, ownerEpoch]);
    return handle;
  });
  defineTimer("clearInterval", function clearInterval(id?: unknown) {
    if (_ReflectApply(_MapHas, evalIntervals, [id]) as boolean) {
      _ReflectApply(_MapDelete, evalIntervals, [id]);
      _clearInterval(id as number);
      return;
    }
    const n = _Number(id);
    if (_ReflectApply(_MapHas, evalIntervals, [n]) as boolean) {
      _ReflectApply(_MapDelete, evalIntervals, [n]);
      _clearInterval(n);
    }
  });
  if (_requestAnimationFrame && _cancelAnimationFrame) {
    const scopedRaf = function requestAnimationFrame(cb: unknown) {
      if (typeof cb !== "function") throw new _Error("Strudel requestAnimationFrame() requires a function callback.");
      if (!isFrameActive()) {
        throw new _Error("Strudel requestAnimationFrame() is disabled while playback is stopped.");
      }
      if (mapSize(evalRafs as Map<unknown, number>) + pendingEvalRafs >= MAX_EVAL_TIMERS) {
        throw new _Error("Strudel requestAnimationFrame() active callback limit exceeded.");
      }
      const ownerEpoch = evalEpoch;
      let handle = 0;
      pendingEvalRafs++;
      try {
        handle = _requestAnimationFrame((ts: number) => {
          _ReflectApply(_MapDelete, evalRafs, [handle]);
          if (ownerEpoch !== evalEpoch) return;
          inUntrustedTimerDepth++;
          try {
            _ReflectApply(cb as (t: number) => unknown, undefined, [ts]);
          } finally {
            inUntrustedTimerDepth--;
          }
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
    // Also lock Chromium/WebKit legacy rAF aliases so untrusted patterns cannot bypass eval timer revocation/caps.
    if ("webkitRequestAnimationFrame" in globalThis) defineTimer("webkitRequestAnimationFrame", scopedRaf);
    if ("webkitCancelAnimationFrame" in globalThis) defineTimer("webkitCancelAnimationFrame", scopedCancelRaf);
  }
  if (_queueMicrotask) {
    defineTimer("queueMicrotask", function queueMicrotask(cb: unknown) {
      if (typeof cb !== "function") throw new _Error("Strudel queueMicrotask() requires a function callback.");
      if (!isFrameActive()) {
        throw new _Error("Strudel queueMicrotask() is disabled while playback is stopped.");
      }
      const ownerEpoch = evalEpoch;
      _queueMicrotask(() => {
        if (ownerEpoch !== evalEpoch || !isFrameActive()) return;
        inUntrustedTimerDepth++;
        try {
          _ReflectApply(cb as () => unknown, undefined, []);
        } finally {
          inUntrustedTimerDepth--;
        }
      });
    });
  }
}

const initialization = initializationRaw.then(async (repl) => {
  replHandle = repl;
  installStrudelTuning(register);
  // Trigger Strudel's one-time `injectPatternMethods()` BEFORE sealing Pattern.prototype and
  // locking REPL-injected globals (`all`, `each`, `hush`, `cpm`, `setCps`, `setcps`, `setCpm`, `setcpm`)
  // so every `repl.evaluate()` thereafter sees non-configurable read-only bindings with silent-write
  // setters instead of writable/configurable targets that untrusted code can poison or brick.
  bootstrappingRepl = true;
  bootstrapEvalError = null;
  let bootstrapPattern: unknown;
  try {
    bootstrapPattern = await evaluate("silence", false);
  } finally {
    bootstrappingRepl = false;
  }
  if (bootstrapEvalError) {
    throw bootstrapEvalError;
  }
  if (!bootstrapPattern) {
    throw new _Error("Strudel REPL lockdown bootstrap failed.");
  }
  try {
    trackController();
  } catch {
    /* AudioController may initialize lazily on first trigger */
  }
  const rawSoundMap = (globalThis as Record<string, unknown>).soundMap;
  if (rawSoundMap && typeof rawSoundMap === "object") {
    capturedSoundMap = rawSoundMap as SuperdoughSoundMapLike;
  }
  const scopeOverrides: Record<string, unknown> = {};
  const origSetMaxPolyphony = (globalThis as Record<string, unknown>).setMaxPolyphony;
  if (typeof origSetMaxPolyphony === "function") {
    capturedSetMaxPolyphony = origSetMaxPolyphony as (x: number) => unknown;
    _ReflectApply(capturedSetMaxPolyphony, undefined, [currentMaxPolyphony]);
    const wrappedSetMaxPolyphony = function setMaxPolyphony(n: unknown) {
      if (!isActiveCurrentEval()) return;
      const v = _Number(n);
      const clamped = _isFinite(v) && v > 0 ? _MathMax(1, _MathMin(MAX_STRUDEL_POLYPHONY, _MathCeil(v))) : MAX_STRUDEL_POLYPHONY;
      currentMaxPolyphony = clamped;
      return _ReflectApply(capturedSetMaxPolyphony!, undefined, [clamped]);
    };
    _ObjectDefineProperty(globalThis, "setMaxPolyphony", {
      configurable: false,
      writable: false,
      enumerable: true,
      value: wrappedSetMaxPolyphony,
    });
    scopeOverrides.setMaxPolyphony = wrappedSetMaxPolyphony;
  }
  const gateLoaderPromise = <T>(promise: Promise<T>, isStillValid?: () => boolean): Promise<T> => {
    if (typeof isStillValid !== "function") return promise;
    return new _Promise<T>((resolve, reject) => {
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
    });
  };
  const origSamples = (globalThis as Record<string, unknown>).samples;
  if (typeof origSamples === "function") {
    const wrappedSamples = wrapStrudelSamples(origSamples as (...args: unknown[]) => unknown, {
      getSoundMap: () => capturedSoundMap,
      hapOptions: { allowMeterAnalyze: true, getSoundMap: () => capturedSoundMap },
      fetchRemoteSampleMapJson: true,
      disableRemoteSamples: IS_WEB_MODE,
      allowedSameOriginPrefix: "/strudel/",
      getSignal: () => currentEvalLoaderSignal(),
      trackPromise: gateLoaderPromise,
      beforeCall: () => {
        if (!isActiveCurrentEval()) {
          throw new _Error("samples() can only be called during active pattern evaluation.");
        }
        if (loaderCallsInEval >= MAX_STRUDEL_LOADER_CALLS_PER_EVAL) {
          throw new _Error(`too many samples() calls (limit ${MAX_STRUDEL_LOADER_CALLS_PER_EVAL})`);
        }
        loaderCallsInEval++;
        const callEpoch = evalEpoch;
        const callGen = generation;
        return () => !frameStopped && evalEpoch === callEpoch && generation === callGen;
      },
    });
    _ObjectDefineProperty(globalThis, "samples", {
      configurable: false,
      writable: false,
      enumerable: true,
      value: wrappedSamples,
    });
    scopeOverrides.samples = wrappedSamples;
  }
  const origAliasBank = (globalThis as Record<string, unknown>).aliasBank;
  if (typeof origAliasBank === "function") {
    const wrappedAliasBank = wrapStrudelAliasBank(origAliasBank as (...args: unknown[]) => unknown, {
      getSoundMap: () => capturedSoundMap,
      hapOptions: { allowMeterAnalyze: true, getSoundMap: () => capturedSoundMap },
      fetchRemoteAliasJson: true,
      disableRemoteSamples: IS_WEB_MODE,
      allowedSameOriginPrefix: "/strudel/",
      getSignal: () => currentEvalLoaderSignal(),
      trackPromise: gateLoaderPromise,
      beforeCall: () => {
        if (!isActiveCurrentEval()) {
          throw new _Error("aliasBank() can only be called during active pattern evaluation.");
        }
        if (loaderCallsInEval >= MAX_STRUDEL_LOADER_CALLS_PER_EVAL) {
          throw new _Error(`too many aliasBank() calls (limit ${MAX_STRUDEL_LOADER_CALLS_PER_EVAL})`);
        }
        loaderCallsInEval++;
        const callEpoch = evalEpoch;
        const callGen = generation;
        return () => !frameStopped && evalEpoch === callEpoch && generation === callGen;
      },
    });
    _ObjectDefineProperty(globalThis, "aliasBank", {
      configurable: false,
      writable: false,
      enumerable: true,
      value: wrappedAliasBank,
    });
    scopeOverrides.aliasBank = wrappedAliasBank;
  }
  // Gate global playback/transform mutators so deferred callbacks from an earlier evaluation
  // cannot hush playback or poison subsequent songs after evaluation finishes.
  for (const fnName of ["hush", "all", "each"] as const) {
    const origFn = (globalThis as Record<string, unknown>)[fnName];
    if (typeof origFn !== "function") continue;
    const wrappedFn = function (this: unknown, ...args: unknown[]) {
      if (!isActiveCurrentEval()) return undefined;
      return _ReflectApply(origFn as (...a: unknown[]) => unknown, this, args);
    };
    (globalThis as Record<string, unknown>)[fnName] = wrappedFn;
    scopeOverrides[fnName] = wrappedFn;
  }
  // Capture `@strudel/tonal`'s `resetVoicings`, Superdough's `resetSamplerCaches`, and `setLogger` before
  // `lockdownStrudelScope()` blocks them so voicings/caches reset cleanly and `loadBuffer()`
  // synchronously arms one-shot reverb IR fetch permits without leaving lingering tokens.
  const rawResetVoicings = (globalThis as Record<string, unknown>).resetVoicings;
  if (typeof rawResetVoicings === "function") {
    _resetVoicings = rawResetVoicings as () => void;
  }
  const rawResetSamplerCaches = (globalThis as Record<string, unknown>).resetSamplerCaches;
  if (typeof rawResetSamplerCaches === "function") {
    _resetSamplerCaches = rawResetSamplerCaches as () => void;
  }
  const rawResetSoundfontCaches = (globalThis as Record<string, unknown>).resetSoundfontCaches;
  if (typeof rawResetSoundfontCaches === "function") {
    _resetSoundfontCaches = rawResetSoundfontCaches as () => void;
  }
  const rawSetQueryBudgetHook = (globalThis as Record<string, unknown>).setPatternQueryBudgetHook;
  if (typeof rawSetQueryBudgetHook === "function") {
    _ReflectApply(rawSetQueryBudgetHook as (fn: (cost: number) => boolean) => void, undefined, [
      (cost: number) => {
        if (activeOpBudget === null) return false;
        activeOpBudget -= cost;
        if (activeOpBudget < 0) {
          const err = new PatternSafetyError("Pattern exceeds safety limit (pattern query budget exceeded).");
          activeBudgetError = err;
          throw err;
        }
        return true;
      },
    ]);
  }
  const baseHref = typeof location !== "undefined" ? location.href : undefined;
  if (!IS_WEB_MODE) {
    installSuperdoughLoadLoggerHook((globalThis as Record<string, unknown>).setLogger, { baseHref });
  }
  // Lock down REPL/scheduler/context/worklet/superdough/soundfont globals on BOTH globalThis and
  // @strudel/core's strudelScope mirror, seal Pattern/State/Hap/TimeSpan/Fraction prototypes, and
  // lock REPL-reassigned methods/globals as non-configurable silent-write slots before any untrusted code runs.
  lockdownStrudelScope({
    patternProto: StrudelPatternCtor?.prototype as Record<string, unknown> | undefined,
    sanitizedScopeOverrides: scopeOverrides,
    sealPatternProto: true,
    silentWritePatternMethods: [
      "p",
      "q",
      "q1",
      "q2",
      "q3",
      "q4",
      "q5",
      "q6",
      "q7",
      "q8",
      "q9",
      "cpm",
      "_cpm",
    ],
    silentWriteGlobals: ["all", "each", "hush", "cpm", "setCps", "setcps", "setCpm", "setcpm"],
    extraSealedProtos: [
      TimeSpan?.prototype,
      (() => {
        const f = (globalThis as Record<string, unknown>).Fraction;
        if (typeof f !== "function") return undefined;
        try {
          const inst = (f as (n: number) => unknown)(0);
          return inst && typeof inst === "object" ? Object.getPrototypeOf(inst) : undefined;
        } catch {
          return undefined;
        }
      })(),
    ],
    lockScopeGlobals: true,
  });
  hardenSuperdoughSoundMap(capturedSoundMap, {
    allowMeterAnalyze: true,
    getSoundMap: () => capturedSoundMap,
    consumeZzfxSeconds: consumeLiveZzfxSeconds,
    beforeVoiceTrigger: admitLiveVoiceTrigger,
  });
  captureStrudelSoundMapBaseline(capturedSoundMap);
  // Activate untrusted listener restrictions and epoch-scoped timers AFTER initStrudel() so
  // Capture the host AudioContext before activating untrusted listener/AudioContext tracking so
  // Superdough's `onceEnded` listeners on host nodes work while untrusted AudioContexts are isolated and closed on reset.
  hostAudioContext = getAudioContext();
  trackUntrustedAudioContexts = true;
  // Cyclist's internal clock keeps its captured native setInterval/clearInterval while untrusted
  // pattern timers/listeners are revoked on every evaluation and stop.
  scopedListeners.activate();
  installEvalTimers();
  if (!IS_WEB_MODE) {
    installStrudelFetchGuard({
      getSoundMap: () => capturedSoundMap,
      baseHref,
      allowedSameOriginPrefix: "/strudel/",
      allowFetch: (href) =>
        evalInFlight === 0 &&
        inQueryArcDepth === 0 &&
        inUntrustedTimerDepth === 0 &&
        (isStrudelHostFetchActive() || consumeArmedSuperdoughIrFetch(href)),
      onFetchStart: () => {
        inFlightHostFetches++;
      },
      onFetchEnd: () => {
        inFlightHostFetches = _MathMax(0, inFlightHostFetches - 1);
      },
    });
  }
  installReusedFrameAsyncGuards({
    label: "Strudel",
    getEpoch: () => evalEpoch,
    isActive: isFrameActive,
    scopeFetch: true,
    onStaleFetch: () => {
      poisonedLoadCache = true;
    },
  });
  // Seal JS built-in constructors, prototypes (including String.prototype after initStrudel's
  // miniAllStrings(), Object/Array/Map/Set/WeakRef/Promise/Function/Number/RegExp/Math/JSON/Error/TypedArray),
  // and iterator prototypes before ready is signaled or any untrusted Strudel code executes.
  // Wrap Object/Reflect global define/seal guards right before lockSandboxBuiltins() seals them.
  globalDefineGuard = installGlobalDefineGuard({ label: "Strudel" });
  installDynamicImportGuard({ label: "Strudel" });
  lockSandboxBuiltins();
  // Guard scheduler.cps against runaway or near-zero tempo from both setcps() and per-hap .cps() values,
  // and reject untrusted cps writes outside an active current evaluation (preventing deferred tempo hijack
  // or lastRejectedCps sabotage from stale callbacks).
  if (repl?.scheduler) {
    let safeCps =
      _isFinite(repl.scheduler.cps) && repl.scheduler.cps >= MIN_STRUDEL_CPS && repl.scheduler.cps <= MAX_STRUDEL_CPS
        ? repl.scheduler.cps
        : 0.5;
    const cpsGet = () => safeCps;
    const cpsSet = (value: unknown) => {
      if (!allowHostCpsWrite && !isActiveCurrentEval()) {
        return;
      }
      if (!allowHostCpsWrite && (inQueryArcDepth > 0 || inBoundedQuery || tempoOverride !== undefined)) {
        return;
      }
      const n = _Number(value);
      if (!_isFinite(n) || n < MIN_STRUDEL_CPS || n > MAX_STRUDEL_CPS) {
        if (!allowHostCpsWrite && isActiveCurrentEval()) {
          lastRejectedCps = n;
        }
        return;
      }
      safeCps = n;
    };
    sealFunctionObject(cpsGet);
    sealFunctionObject(cpsSet);
    _ObjectDefineProperty(repl.scheduler, "cps", {
      configurable: false,
      enumerable: true,
      get: cpsGet,
      set: cpsSet,
    });
  }
  globalBaselineScrubber = createGlobalBaselineScrubber();
  globalDefineGuard.enable();
  ready = true;
  message({ type: "ready" });
});
void initialization.catch((value) => {
  error = value instanceof Error ? value.message : String(value);
  // Tell the parent now instead of letting it wait out its 15 s timeout.
  message({ type: "init-error", error });
});

function queryBounded(pattern: Pattern, activeCpsOverride?: number, overrideCps?: number): Hap[] {
  const prevSpan = activeSpanBudget;
  const prevOp = activeOpBudget;
  const prevErr = activeBudgetError;
  const prevInBounded = inBoundedQuery;
  activeSpanBudget = MAX_STRUDEL_CYCLE_EVENTS * 16;
  activeOpBudget = MAX_STRUDEL_CYCLE_EVENTS * 32;
  activeBudgetError = null;
  inBoundedQuery = true;
  try {
    // Probe a 1/32-cycle slice first so runaway fast()/setcps() patterns are stopped before querying a full cycle.
    const rawProbe = pattern.queryArc(0, 1 / 32);
    if (activeBudgetError) throw activeBudgetError;
    const readSchedCps = () =>
      replHandle?.scheduler && _isFinite(replHandle.scheduler.cps) && replHandle.scheduler.cps >= MIN_STRUDEL_CPS
        ? replHandle.scheduler.cps
        : 0.5;
    const probeCps = overrideCps ?? activeCpsOverride ?? readSchedCps();
    const probeMat = materializeGuardedStrudelHaps(rawProbe, {
      maxHaps: MAX_STRUDEL_CYCLE_EVENTS,
      maxCps: MAX_STRUDEL_CPS,
      maxDurationSeconds: MAX_STRUDEL_VOICE_DURATION_SECONDS,
      cps: probeCps,
      overrideCps,
      hapOptions: { allowMeterAnalyze: true, getSoundMap: () => capturedSoundMap },
    });
    if (!probeMat.ok) {
      throw new PatternSafetyError(
        probeMat.reason === "cps"
          ? `Pattern tempo exceeds safety limit (maximum ${MAX_STRUDEL_CPS} cps).`
          : probeMat.reason === "value"
            ? "Pattern event could not be safely materialized."
            : `Pattern exceeds safety limit (maximum ${MAX_STRUDEL_CYCLE_EVENTS} events per cycle).`,
      );
    }
    let probeOnsets = 0;
    for (let i = 0; i < probeMat.haps.length; i++) {
      if (probeMat.haps[i].hasOnset()) {
        probeOnsets++;
        if (probeOnsets > MAX_STRUDEL_CYCLE_EVENTS / 32) {
          throw new PatternSafetyError(`Pattern exceeds safety limit (maximum ${MAX_STRUDEL_CYCLE_EVENTS} events per cycle).`);
        }
      }
    }
    const rawHaps = pattern.queryArc(0, 1);
    if (activeBudgetError) throw activeBudgetError;
    const fullCps = overrideCps ?? activeCpsOverride ?? readSchedCps();
    const hapsMat = materializeGuardedStrudelHaps(rawHaps, {
      maxHaps: MAX_STRUDEL_CYCLE_EVENTS,
      maxCps: MAX_STRUDEL_CPS,
      maxDurationSeconds: MAX_STRUDEL_VOICE_DURATION_SECONDS,
      cps: fullCps,
      overrideCps,
      hapOptions: { allowMeterAnalyze: true, getSoundMap: () => capturedSoundMap },
    });
    if (!hapsMat.ok) {
      throw new PatternSafetyError(
        hapsMat.reason === "cps"
          ? `Pattern tempo exceeds safety limit (maximum ${MAX_STRUDEL_CPS} cps).`
          : hapsMat.reason === "value"
            ? "Pattern event could not be safely materialized."
            : `Pattern exceeds safety limit (maximum ${MAX_STRUDEL_CYCLE_EVENTS} events per cycle).`,
      );
    }
    return hapsMat.haps;
  } finally {
    inBoundedQuery = prevInBounded;
    activeSpanBudget = prevSpan;
    activeOpBudget = prevOp;
    activeBudgetError = prevErr;
  }
}

const TAP_ACK_TIMEOUT_MS = 5_000;
let pendingTapAck: {
  id: number;
  operation: number;
  resolve: () => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
} | null = null;
let pendingResumeCancel: ((err: Error) => void) | null = null;

function cancelPendingTapWait(reason: string): void {
  const cancelResume = pendingResumeCancel;
  pendingResumeCancel = null;
  if (cancelResume) cancelResume(new _Error(reason));
  const ack = pendingTapAck;
  pendingTapAck = null;
  if (ack) {
    _clearTimeout(ack.timer);
    ack.reject(new _Error(reason));
  }
}

function waitForTapAck(id: number, operation: number): Promise<void> {
  if (pendingTapAck) {
    const stale = pendingTapAck;
    pendingTapAck = null;
    _clearTimeout(stale.timer);
    stale.reject(new _Error("Superseded by a newer transport command."));
  }
  return new _Promise<void>((resolve, reject) => {
    const timer = _setTimeout(() => {
      if (pendingTapAck && pendingTapAck.id === id && pendingTapAck.operation === operation) {
        pendingTapAck = null;
      }
      reject(new _Error("Strudel host did not acknowledge audio start."));
    }, TAP_ACK_TIMEOUT_MS);
    pendingTapAck = { id, operation, resolve, reject, timer };
  });
}

let disposal: Promise<void> | undefined;
function dispose(): Promise<void> {
  return disposal ??= (async () => {
    generation = Number.MAX_SAFE_INTEGER;
    cancelPendingTapWait("Strudel frame is disposing.");
    activeEvalTicket = null;
    frameStopped = true;
    clearEvalEffects("all");
    try { hush(); } catch { /* Initialization may still be pending. */ }
    try { resetGlobalEffects(); } catch { /* Initialization may still be pending. */ }
    resetStrudelTimelines();
    playing = false;
    const ac = getAudioContext();
    try {
      if (_AudioContextClose) await (_ReflectApply(_AudioContextClose, ac, []) as Promise<void>);
      else await ac.close();
    } finally {
      const releaseHost = _ReflectApply(_MapGet, hostAudioContextReleases, [ac as AudioContext]) as (() => void) | undefined;
      if (releaseHost) {
        _ReflectApply(_MapDelete, hostAudioContextReleases, [ac as AudioContext]);
        try {
          releaseHost();
        } catch {
          /* ignore */
        }
      }
    }
  })();
}
// A pagehide that will be restored from the back-forward cache must keep the engine alive.
scopedListeners.addHostListener(window, "pagehide", (event: Event) => {
  if (!isTrustedEvent(event)) return;
  const persisted = _PageTransitionPersistedGet
    ? Boolean(_ReflectApply(_PageTransitionPersistedGet, event, []))
    : (event as PageTransitionEvent).persisted;
  if (!persisted) void dispose().catch(() => {});
});
scopedListeners.addHostListener(window, "unload", (event: Event) => {
  if (!isTrustedEvent(event)) return;
  void dispose().catch(() => {});
});

// Only the app may drive this frame: its file:// window in production or the
// Vite dev server (or the page it is served beside in web builds).
const TRUSTED_PARENTS = new Set(IS_WEB_MODE ? [WEB_ORIGIN] : ["file://", "null", "http://localhost:1420", "http://127.0.0.1:1420"]);

scopedListeners.addHostListener(window, "message", (event: Event) => {
  if (!isTrustedEvent(event)) return;
  const msgEvent = event as MessageEvent;
  const eventSource = _MessageEventSourceGet ? _ReflectApply(_MessageEventSourceGet, msgEvent, []) : msgEvent.source;
  const eventOrigin = _MessageEventOriginGet ? (_ReflectApply(_MessageEventOriginGet, msgEvent, []) as string) : msgEvent.origin;
  const eventData = (_MessageEventDataGet ? _ReflectApply(_MessageEventDataGet, msgEvent, []) : msgEvent.data) as
    | { channel?: unknown; id?: unknown; action?: unknown; code?: unknown; operation?: unknown; mix?: unknown; cps?: unknown; allowBudgetReset?: unknown }
    | null
    | undefined;
  if (
    eventSource !== _parent ||
    !(_ReflectApply(_SetHas, TRUSTED_PARENTS, [eventOrigin]) as boolean) ||
    eventData?.channel !== "omnisynth-strudel"
  ) {
    return;
  }
  if (_ReflectApply(_SetHas, DEV_PARENTS, [eventOrigin]) as boolean) replyOrigin = eventOrigin;
  const { id, action, code, operation, cps, allowBudgetReset } = eventData;
  if (typeof id !== "number" || !_isSafeInteger(id) || typeof operation !== "number" || !_isSafeInteger(operation)) return;
  if (action === "tap-ack") {
    if (pendingTapAck && pendingTapAck.id === id && pendingTapAck.operation === operation) {
      const ack = pendingTapAck;
      pendingTapAck = null;
      _clearTimeout(ack.timer);
      ack.resolve();
    }
    return;
  }
  if (action === "dispose") {
    cancelPendingTapWait("Strudel frame is disposing.");
    _ReflectApply(_PromiseThen, dispose(), [
      () => message({ type: "disposed", id, ok: true, audioContext: readAudioContextState(getAudioContext()) }),
      () => message({ type: "disposed", id, ok: false }),
    ]);
    return;
  }
  if (operation < generation) { message({ type: "reply", id, ok: false, error: "Superseded command." }); return; }
  if (action === "stop" || operation > generation) {
    cancelPendingTapWait("Superseded by a newer transport command.");
  }
  generation = operation;
  const ticket = operation;
  // Evaluations stay serialized so stale completion can hush its own result
  // before newer playback starts. Stop bypasses the queue to hush immediately.
  const run = async () => {
  try {
    await initialization;
    if (ticket !== generation) throw new Error("Superseded by a newer transport command.");
    if (action === "stop") {
      activeEvalTicket = null;
      frameStopped = true;
      clearEvalEffects(evalInFlight > 0 ? "prior-only" : "all");
      hush();
      try { resetGlobalEffects(); } catch { /* ignore */ }
      resetStrudelTimelines();
      playing = false;
    } else if (action === "mix") {
      setMix(eventData.mix, false);
    } else if (action === "tempo") {
      if (cps !== null && !validTempo(cps)) throw new _Error("Strudel tempo is outside the scheduler limits.");
      tempoOverride = cps ?? undefined;
      setHostCps(tempoOverride ?? sourceCps);
    } else if (action === "evaluate") {
      if (typeof code !== "string" || !code.trim() || code.length > 32000) throw new Error("Use 1–32,000 characters of Strudel code.");
      if (ticket !== generation) throw new Error("Superseded by a newer transport command.");
      // Check evalInFlight BEFORE reopening frameStopped / clearing settlingEvalEpoch so a
      // rejected evaluate cannot re-enable callbacks/AudioContexts for a still-settling timed-out eval.
      if (evalInFlight > 0) {
        throw new PatternSafetyError("Previous pattern evaluation timed out and is still settling.");
      }
      if (globalScrubCorrupted) {
        throw new PatternSafetyError("Strudel sandbox globals could not be restored; frame reset required.");
      }
      if (poisonedLoadCache) {
        throw new PatternSafetyError("Strudel sample cache was interrupted by a reset; frame reset required.");
      }
      error = null;
      frameStopped = false;
      // Stop any running scheduler, clear timers/listeners from earlier evaluations, reset global
      // Superdough orbits/buses (releasing persistent reverb/delay ConvolverNodes & DJF filters),
      // and reset tempo before untrusted code evaluates so nothing persists across songs.
      clearEvalEffects("all");
      activeEvalEpoch = evalEpoch;
      hush();
      try { resetGlobalEffects(); } catch { /* ignore */ }
      resetStrudelTimelines();
      playing = false;
      const preEvalBudgetHigh = audioBudget.liveSamples() >= _MathFloor(audioBudget.maxSamples * 0.85);
      lastRejectedCps = null;
      const prevTempoOverride = tempoOverride;
      tempoOverride = undefined;
      setHostCps(0.5);
      currentMaxPolyphony = DEFAULT_STRUDEL_POLYPHONY;
      if (capturedSetMaxPolyphony) {
        _ReflectApply(capturedSetMaxPolyphony, undefined, [currentMaxPolyphony]);
      }
      const abortFailedEval = () => {
        if (ticket === generation) {
          frameStopped = true;
          clearEvalEffects(evalInFlight > 0 ? "prior-only" : "all");
          tempoOverride = prevTempoOverride;
          setHostCps(tempoOverride ?? sourceCps);
        }
        hush();
        try { resetGlobalEffects(); } catch { /* ignore */ }
        resetStrudelTimelines();
        resetStrudelSoundMapToBaseline(capturedSoundMap);
        playing = false;
      };
      const ac = getAudioContext();
      const wasSuspended = IS_WEB_MODE && readAudioContextState(ac) !== "running";
      const resumePromise = _AudioContextResume
        ? (_ReflectApply(_AudioContextResume, ac, []) as Promise<void>)
        : ac.resume();
      _ReflectApply(_PromiseCatch, resumePromise, [() => {}]);
      const cancelResumePromise = new _Promise<never>((_, reject) => {
        pendingResumeCancel = reject;
      });
      try {
        await _PromiseRace([resumePromise, cancelResumePromise]);
      } catch (err) {
        if (ticket === generation) abortFailedEval();
        throw err;
      } finally {
        pendingResumeCancel = null;
      }
      if (ticket !== generation) throw new _Error("Superseded by a newer transport command.");
      const acState = readAudioContextState(ac);
      if (acState === "running") {
        startSoundActive = false;
        detachStartSoundButton();
      }
      if (wasSuspended) {
        if (acState !== "running") {
          abortFailedEval();
          throw new _Error("Audio context did not start.");
        }
        const ackPromise = waitForTapAck(id, ticket);
        message({ type: "tap-resumed", id, operation: ticket, state: state() });
        try {
          await ackPromise;
        } catch (err) {
          if (ticket === generation) abortFailedEval();
          throw err;
        }
        if (ticket !== generation) throw new _Error("Superseded by a newer transport command.");
      }
      if (evalInFlight > 0) {
        throw new PatternSafetyError("Previous pattern evaluation timed out and is still settling.");
      }
      if (globalScrubCorrupted) {
        throw new PatternSafetyError("Strudel sandbox globals could not be restored; frame reset required.");
      }
      if (poisonedLoadCache) {
        throw new PatternSafetyError("Strudel sample cache was interrupted by a reset; frame reset required.");
      }
      if (allowBudgetReset === true && preEvalBudgetHigh) {
        throw new PatternSafetyError("Strudel audio budget exhausted by prior evaluation; frame reset required.");
      }
      lastEditedPattern = null;
      loaderCallsInEval = 0;
      resetStrudelSoundMapToBaseline(capturedSoundMap);
      assertNoDynamicImport(code, "Strudel");
      activeEvalTicket = ticket;
      evalInFlight++;
      const prevEvalSpanBudget = activeSpanBudget;
      const prevEvalOpBudget = activeOpBudget;
      const prevEvalBudgetErr = activeBudgetError;
      activeSpanBudget = MAX_STRUDEL_CYCLE_EVENTS * 16;
      activeOpBudget = MAX_STRUDEL_CYCLE_EVENTS * 32;
      activeBudgetError = null;
      const evalPromise = evaluate(code, false);
      const onEvalSettled = () => {
        evalInFlight = _MathMax(0, evalInFlight - 1);
        if (evalInFlight === 0 && pendingGlobalScrub) {
          pendingGlobalScrub = false;
          scrubUntrustedGlobals();
        }
      };
      _ReflectApply(_PromiseThen, evalPromise, [onEvalSettled, onEvalSettled]);
      // Exceeds the parent's 15 s request timeout so normal desktop timeouts dispose and replace
      // the frame cleanly, while still preventing a standalone caller's queue from wedging forever.
      const EVAL_TIMEOUT_MS = 20_000;
      let evalTimer: ReturnType<typeof setTimeout> | undefined;
      let pattern: Pattern | undefined;
      try {
        pattern = (await _PromiseRace([
          evalPromise,
          new _Promise<never>((_, reject) => {
            evalTimer = _setTimeout(() => reject(new PatternSafetyError("Pattern evaluation exceeded the time budget.")), EVAL_TIMEOUT_MS);
          }),
        ])) as Pattern | undefined;
        if (activeBudgetError) throw activeBudgetError;
      } catch (err) {
        // Extract error message and safety flag BEFORE tearing down epoch state so a hostile
        // thrown Error/Proxy cannot run getters or traps after `clearEvalEffects("all")`.
        const errMsg = safeExtractErrorMessage(err);
        const isSafety = isPatternSafetyError(err);
        abortFailedEval();
        if (
          preEvalBudgetHigh &&
          (_ReflectApply(_StringIndexOf, errMsg, [
            "exceeds maximum audio sample budget",
          ]) as number) >= 0
        ) {
          throw new PatternSafetyError("Strudel audio budget exhausted by prior evaluation; frame reset required.");
        }
        throw isSafety ? new PatternSafetyError(errMsg) : new _Error(errMsg);
      } finally {
        activeSpanBudget = prevEvalSpanBudget;
        activeOpBudget = prevEvalOpBudget;
        activeBudgetError = prevEvalBudgetErr;
        if (evalTimer !== undefined) _clearTimeout(evalTimer);
        if (activeEvalTicket === ticket) activeEvalTicket = null;
        if (ticket !== generation) clearEvalEffects("all");
      }
      const guardedPattern = lastEditedPattern as Pattern | null;
      lastEditedPattern = null;
      if (ticket !== generation) { hush(); playing = false; message({ type: "reply", id, ok: false, error: "Superseded by a newer transport command." }); return; }
      if (lastRejectedCps !== null) {
        const badCps = lastRejectedCps;
        lastRejectedCps = null;
        abortFailedEval();
        throw new _Error(`Pattern tempo exceeds safety limit (cps=${badCps}; maximum ${MAX_STRUDEL_CPS} cps).`);
      }
      if (error || !guardedPattern || guardedPattern !== pattern || typeof guardedPattern.queryArc !== "function") {
        abortFailedEval();
        throw new _Error(error || "Code did not produce a Strudel pattern.");
      }
      const nextSourceCps = replHandle?.scheduler.cps ?? 0.5;
      let nextTempoOverride: number | undefined;
      if (cps !== undefined) {
        if (!validTempo(cps)) {
          abortFailedEval();
          throw new _Error("Strudel tempo is outside the scheduler limits.");
        }
        nextTempoOverride = cps;
      }
      let haps: Hap[];
      try {
        haps = queryBounded(guardedPattern, nextTempoOverride ?? nextSourceCps, nextTempoOverride);
      } catch (err) {
        const errMsg = safeExtractErrorMessage(err);
        const isSafety = isPatternSafetyError(err);
        abortFailedEval();
        throw isSafety ? new PatternSafetyError(errMsg) : new _Error(errMsg);
      }
      if (ticket !== generation) {
        hush();
        playing = false;
        message({ type: "reply", id, ok: false, error: "Superseded by a newer transport command." });
        return;
      }
      sourceCps = nextSourceCps;
      tempoOverride = nextTempoOverride;
      setHostCps(tempoOverride ?? sourceCps);
      if (replHandle) {
        try {
          if (eventData.mix !== undefined) setMix(eventData.mix, true);
          await replHandle.start();
        } catch (err) {
          const errMsg = safeExtractErrorMessage(err);
          const isSafety = isPatternSafetyError(err);
          abortFailedEval();
          throw isSafety ? new PatternSafetyError(errMsg) : new _Error(errMsg);
        }
      }
      if (ticket !== generation) { hush(); playing = false; message({ type: "reply", id, ok: false, error: "Superseded by a newer transport command." }); return; }
      events = haps.length;
      message({ type: "reply", id, ok: true, state: { ...state(), sourceCps } });
      return;
    } else throw new _Error("Unknown Strudel action.");
    message({ type: "reply", id, ok: true, state: state() });
  } catch (value) {
    const failure = safeExtractErrorMessage(value);
    if (ticket === generation) error = failure;
    // Only request an iframe reset when a timed-out untrusted evaluation is still settling
    // (`evalInFlight > 0` with `PatternSafetyError`) or baseline globals could not be restored,
    // so normal superseded/stopped evaluations keep the existing frame intact while poisoned or
    // never-settling realms are never reused.
    const audioBudgetExhausted =
      audioBudget.liveSamples() >= _MathFloor(audioBudget.maxSamples * 0.85) ||
      (_ReflectApply(_StringIndexOf, failure, ["exceeds maximum audio sample budget"]) as number) >= 0;
    const resetRequired =
      (isPatternSafetyError(value) && evalInFlight > 0) ||
      globalScrubCorrupted ||
      poisonedLoadCache ||
      audioBudgetExhausted
        ? true
        : undefined;
    message({
      type: "reply",
      id,
      ok: false,
      error: failure,
      resetRequired,
      state: ready ? state() : undefined,
    });
  }
  };
  if (action === "stop") void run();
  else commands = _ReflectApply(_PromiseThen, _ReflectApply(_PromiseCatch, commands, [() => {}]) as Promise<void>, [run]) as Promise<void>;
});

const samples = new Float32Array(1024);
const spectrum = new Uint8Array(512);
let meter: ReturnType<typeof setInterval> | undefined;
meter = _setInterval(() => {
  if (disposal) { if (meter !== undefined) _clearInterval(meter); return; }
  if (!ready) return;
  const node = strips.length && masterMeter ? masterMeter : getAnalyserById(1, 1024);
  if (!node) return;
  node.getFloatTimeDomainData(samples);
  node.getByteFrequencyData(spectrum);
  let energy = 0;
  for (let i = 0; i < samples.length; i++) energy += samples[i] * samples[i];
  const bands: number[] = [];
  for (let b = 0; b < BAND_RANGES.length; b++) {
    const lo = BAND_RANGES[b][0];
    const hi = BAND_RANGES[b][1];
    let sum = 0;
    for (let i = lo; i < hi; i++) sum += spectrum[i];
    bands[b] = sum / (hi - lo) / 255;
  }
  const meters = strips.map(({ meter }) => {
    meter.getFloatTimeDomainData(samples);
    let power = 0;
    for (let i = 0; i < samples.length; i++) power += samples[i] * samples[i];
    return _MathSqrt(power / samples.length);
  });
  message({ type: "meter", meters, rms: _MathSqrt(energy / samples.length), bands, ...state() });
}, 100);
