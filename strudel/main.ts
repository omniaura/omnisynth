import { Pattern as StrudelPatternCtor, TimeSpan, initStrudel, evaluate, hush, getAudioContext, getAnalyserById } from "@strudel/web";

type Hap = { value?: Record<string, unknown> | null; hasOnset?: () => boolean };
type Pattern = { analyze(id: number): Pattern; queryArc(start: number, end: number, controls?: Record<string, unknown>): Hap[] };
const MAX_STRUDEL_CYCLE_EVENTS = 4096;
const MAX_STRUDEL_CPS = 32;
const MAX_STRUDEL_SPAN_CYCLES = 16_384;
const MAX_REVERB_SECONDS = 20;
const MAX_REVERB_FADE_SECONDS = 10;
// 32M float32 samples (~128 MiB) per buffer/context: covers ~6 min stereo @ 44.1 kHz while blocking GiB audio OOMs.
const MAX_UNTRUSTED_AUDIO_SAMPLES = 32_000_000;
const BAND_RANGES: ReadonlyArray<readonly [number, number]> = [[1, 6], [6, 24], [24, 80], [80, 200]];
// Capture primordials and disable WebRTC/Worker/DOM escape surfaces before untrusted Strudel code runs.
const _Number = Number;
const _String = String;
const _RangeError = RangeError;
const _isFinite = Number.isFinite;
const _isSafeInteger = Number.isSafeInteger;
const _isArray = Array.isArray;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathCeil = Math.ceil;
const _MathFloor = Math.floor;
const _MathSqrt = Math.sqrt;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _Proxy = Proxy;
const _ReflectApply = Reflect.apply;
const _ReflectConstruct = Reflect.construct;
const _StringToLowerCase = String.prototype.toLowerCase;
const _StringLastIndexOf = String.prototype.lastIndexOf;
const _StringSlice = String.prototype.slice;
const _SetHas = Set.prototype.has;
const _clearInterval = clearInterval;

for (const blockedKey of [
  "RTCPeerConnection",
  "webkitRTCPeerConnection",
  "RTCSessionDescription",
  "RTCIceCandidate",
  "RTCIceGatherer",
  "Worker",
  "SharedWorker",
  "DOMParser",
  "initStrudel",
]) {
  try {
    _ObjectDefineProperty(globalThis, blockedKey, { value: undefined, writable: false, configurable: false, enumerable: false });
  } catch {
    const desc = _ObjectGetOwnPropertyDescriptor(globalThis, blockedKey);
    if (!desc || desc.configurable || desc.get || desc.value !== undefined) {
      throw new Error(`Unable to disable ${blockedKey}; refusing to run untrusted Strudel code.`);
    }
  }
}

// Block child-frame creation (about:blank iframe escapes that expose fresh RTCPeerConnection/Worker/Audio realms)
// and raw HTML injection APIs before any untrusted Strudel code runs.
(() => {
  const BLOCKED_TAGS = new Set(["iframe", "frame", "object", "embed", "portal", "fencedframe"]);
  const isBlockedTag = (name: string): boolean => {
    const lower = _ReflectApply(_StringToLowerCase, name, []);
    const colon = _ReflectApply(_StringLastIndexOf, lower, [":"]);
    const local = colon >= 0 ? _ReflectApply(_StringSlice, lower, [colon + 1]) : lower;
    return _ReflectApply(_SetHas, BLOCKED_TAGS, [local]);
  };
  const disableHtmlSetter = (proto: object | undefined, prop: string) => {
    if (!proto) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, prop);
    if (!desc?.get) return;
    const origGet = desc.get;
    _ObjectDefineProperty(proto, prop, {
      configurable: false,
      enumerable: desc.enumerable ?? true,
      get(this: unknown) {
        return _ReflectApply(origGet, this, []);
      },
      set() {
        throw new Error(`Setting ${prop} is disabled in the Strudel frame.`);
      },
    });
  };
  const disableMethod = (target: object | undefined, method: string, label: string) => {
    if (!target) return;
    const desc = _ObjectGetOwnPropertyDescriptor(target, method);
    if (!desc || typeof desc.value !== "function") return;
    _ObjectDefineProperty(target, method, {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value() {
        throw new Error(`${label} is disabled in the Strudel frame.`);
      },
    });
  };
  if (typeof Element !== "undefined") {
    const elemProto = Element.prototype;
    disableHtmlSetter(elemProto, "innerHTML");
    disableHtmlSetter(elemProto, "outerHTML");
    disableMethod(elemProto, "insertAdjacentHTML", "insertAdjacentHTML");
    disableMethod(elemProto, "setHTMLUnsafe", "setHTMLUnsafe");
  }
  if (typeof ShadowRoot !== "undefined") {
    disableHtmlSetter(ShadowRoot.prototype, "innerHTML");
    disableMethod(ShadowRoot.prototype, "setHTMLUnsafe", "ShadowRoot.setHTMLUnsafe");
  }
  if (typeof Document !== "undefined") {
    disableMethod(Document, "parseHTMLUnsafe", "Document.parseHTMLUnsafe");
    disableMethod(Document.prototype, "write", "document.write");
    disableMethod(Document.prototype, "writeln", "document.writeln");
    const origCreateElement = Document.prototype.createElement;
    if (typeof origCreateElement === "function") {
      _ObjectDefineProperty(Document.prototype, "createElement", {
        configurable: false,
        writable: false,
        enumerable: true,
        value(this: Document, tagName: string, options?: ElementCreationOptions) {
          const tagStr = _String(tagName);
          if (isBlockedTag(tagStr)) {
            throw new Error(`Creating <${tagStr}> elements is disabled in the Strudel frame.`);
          }
          return options === undefined
            ? _ReflectApply(origCreateElement, this, [tagStr])
            : _ReflectApply(origCreateElement, this, [tagStr, options]);
        },
      });
    }
    const origCreateElementNS = Document.prototype.createElementNS;
    if (typeof origCreateElementNS === "function") {
      _ObjectDefineProperty(Document.prototype, "createElementNS", {
        configurable: false,
        writable: false,
        enumerable: true,
        value(this: Document, ns: string | null, qualifiedName: string, options?: ElementCreationOptions) {
          const nsStr = ns == null ? null : _String(ns);
          const nameStr = _String(qualifiedName);
          if (isBlockedTag(nameStr)) {
            throw new Error(`Creating <${nameStr}> elements is disabled in the Strudel frame.`);
          }
          return options === undefined
            ? _ReflectApply(origCreateElementNS, this, [nsStr, nameStr])
            : _ReflectApply(origCreateElementNS, this, [nsStr, nameStr, options]);
        },
      });
    }
  }
  if (typeof Range !== "undefined") {
    disableMethod(Range.prototype, "createContextualFragment", "Range.createContextualFragment");
  }
})();

// Bound direct Web Audio buffer and OfflineAudioContext allocations so untrusted code cannot allocate GiB buffers.
(() => {
  let allocatedAudioSamples = 0;
  const assertAudioSamplesBounded = (channels: number, length: number, label: string) => {
    // WebIDL unsigned long uses ToUint32 (`>>> 0`), so negative values like `-1` wrap to 4,294,967,295.
    const ch = _isFinite(channels) ? channels >>> 0 : 0;
    const len = _isFinite(length) ? length >>> 0 : 0;
    const samples = ch * len;
    if (ch > 0 && len > 0 && allocatedAudioSamples + samples > MAX_UNTRUSTED_AUDIO_SAMPLES) {
      throw new _RangeError(`${label} exceeds maximum audio sample budget (${MAX_UNTRUSTED_AUDIO_SAMPLES} samples).`);
    }
    if (ch > 0 && len > 0) allocatedAudioSamples += samples;
  };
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
  const NativeOfflineAudioContext = typeof OfflineAudioContext !== "undefined" ? OfflineAudioContext : undefined;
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

class PatternSafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PatternSafetyError";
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
  _ObjectDefineProperty(proto, "createReverb", {
    configurable: false,
    writable: false,
    enumerable: true,
    value(this: BaseAudioContext, ...args: unknown[]) {
      const rawDuration = args[0];
      const rawFade = args[1];
      args[0] = clampDuration(rawDuration);
      args[1] = clampFade(rawFade);
      const convolver = _ReflectApply(origCreate, this, args);
      if (rawDuration !== undefined) convolver.duration = args[0];
      if (rawFade !== undefined) convolver.fade = args[1];
      const origGenerate = convolver.generate;
      if (typeof origGenerate === "function") {
        _ObjectDefineProperty(convolver, "generate", {
          configurable: false,
          writable: false,
          enumerable: true,
          value(...g: unknown[]) {
            const gDur = g[0];
            const gFade = g[1];
            g[0] = clampDuration(gDur);
            g[1] = clampFade(gFade);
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

const DEV_PARENTS = new Set(["http://localhost:1420", "http://127.0.0.1:1420"]);
function initialReplyOrigin(): string {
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
let commands: Promise<void> = Promise.resolve();
let replyOrigin = initialReplyOrigin();
let lastRejectedCps: number | null = null;
let replHandle: Awaited<ReturnType<typeof initStrudel>> | null = null;
const message = (value: Record<string, unknown>) => parent.postMessage({ channel: "omnisynth-strudel", operation: generation, ...value }, replyOrigin);
const state = () => ({ playing, error, events, audioContext: getAudioContext().state });

/**
 * Wrap the active Strudel pattern's `queryArc` so EVERY background Cyclist tick
 * (including cycles >= 1 such as `cat(silence, stack(...))`) enforces TimeSpan/op
 * budgets, per-cycle onset caps, and per-hap CPS bounds, auto-hushing on violation.
 */
function guardLivePattern(pattern: Pattern): Pattern {
  if (!pattern || typeof pattern !== "object") return pattern;
  const origQueryArc = pattern.queryArc;
  if (typeof origQueryArc !== "function") return pattern;
  let lastCycleBucket = NaN;
  let cycleOnsets = 0;
  const trip = (msg: string): Hap[] => {
    try {
      hush();
    } catch {
      /* ignore hush failure during safety trip */
    }
    playing = false;
    error = msg;
    message({ type: "meter", rms: 0, bands: [0, 0, 0, 0], ...state() });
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
        const prevSpan = activeSpanBudget;
        const prevOp = activeOpBudget;
        const prevErr = activeBudgetError;
        activeSpanBudget = MAX_STRUDEL_CYCLE_EVENTS * 16;
        activeOpBudget = MAX_STRUDEL_CYCLE_EVENTS * 32;
        activeBudgetError = null;
        try {
          const haps = _ReflectApply(origQueryArc, this, fwd) as Hap[];
          const budgetErr = activeBudgetError as PatternSafetyError | null;
          if (budgetErr) return trip(budgetErr.message);
          if (!_isArray(haps) || haps.length > MAX_STRUDEL_CYCLE_EVENTS) {
            return trip(`Pattern exceeds safety limit (maximum ${MAX_STRUDEL_CYCLE_EVENTS} events per cycle).`);
          }
          const startNum = _Number(start);
          const endNum = _Number(end);
          const sliceSpan = _isFinite(startNum) && _isFinite(endNum) && endNum > startNum ? endNum - startNum : 0;
          // Bound per-tick onset density proportional to slice length so a dense cycle-1 explosion
          // trips BEFORE its first tick can hand thousands of voices to superdough.
          const maxTickOnsets = _MathMin(MAX_STRUDEL_CYCLE_EVENTS, _MathMax(256, _MathCeil(sliceSpan * MAX_STRUDEL_CYCLE_EVENTS * 1.5)));
          const bucket = _isFinite(startNum) ? _MathFloor(startNum) : 0;
          if (bucket !== lastCycleBucket) {
            lastCycleBucket = bucket;
            cycleOnsets = 0;
          }
          let tickOnsets = 0;
          for (let i = 0; i < haps.length; i++) {
            const hap = haps[i];
            if (!hap || typeof hap.hasOnset !== "function" || hap.hasOnset()) {
              tickOnsets++;
              cycleOnsets++;
              if (tickOnsets > maxTickOnsets || cycleOnsets > MAX_STRUDEL_CYCLE_EVENTS) {
                return trip(`Pattern exceeds safety limit (maximum ${MAX_STRUDEL_CYCLE_EVENTS} events per cycle).`);
              }
            }
            const val = hap?.value;
            if (val && typeof val === "object" && val.cps !== undefined) {
              const c = _Number(val.cps);
              if (!_isFinite(c) || c <= 0 || c > MAX_STRUDEL_CPS) {
                return trip(`Pattern tempo exceeds safety limit (maximum ${MAX_STRUDEL_CPS} cps).`);
              }
            }
          }
          return haps;
        } catch (err) {
          if (err instanceof PatternSafetyError) return trip(err.message);
          throw err;
        } finally {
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

// Prevent untrusted Strudel code from calling `.play()` inside evaluate(code, false) to bypass
// deferred safety checks (`queryBounded`) by auto-starting the scheduler early. Returning `this`
// preserves legitimate `s("bd").play()` sketches while routing startup strictly through our check.
(() => {
  const patProto = StrudelPatternCtor?.prototype as Record<string, unknown> | undefined;
  if (!patProto) return;
  _ObjectDefineProperty(patProto, "play", {
    configurable: false,
    writable: false,
    enumerable: false,
    value(this: unknown) {
      return this;
    },
  });
})();

const initialization = initStrudel({
  editPattern: (pattern: Pattern) => guardLivePattern(pattern.analyze(1)),
  beforeStart: () => getAudioContext().resume(),
  onToggle: (value: boolean) => { playing = value; },
  onUpdateState: (value: { error?: Error }) => { error = value.error?.message ?? null; },
  onEvalError: (value: Error) => { error = value.message; },
}).then((repl) => {
  replHandle = repl;
  // Guard scheduler.cps against runaway tempo from both setcps() and per-hap .cps() values.
  if (repl?.scheduler) {
    let safeCps = _isFinite(repl.scheduler.cps) && repl.scheduler.cps > 0 && repl.scheduler.cps <= MAX_STRUDEL_CPS ? repl.scheduler.cps : 0.5;
    _ObjectDefineProperty(repl.scheduler, "cps", {
      configurable: false,
      enumerable: true,
      get: () => safeCps,
      set: (value: unknown) => {
        const n = _Number(value);
        if (!_isFinite(n) || n <= 0 || n > MAX_STRUDEL_CPS) {
          lastRejectedCps = n;
          return;
        }
        safeCps = n;
      },
    });
  }
  ready = true;
  message({ type: "ready" });
});
void initialization.catch((value) => {
  error = value instanceof Error ? value.message : String(value);
  // Tell the parent now instead of letting it wait out its 15 s timeout.
  message({ type: "init-error", error });
});

function queryBounded(pattern: Pattern): Hap[] {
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
    const probe = pattern.queryArc(0, 1 / 32);
    if (activeBudgetError) throw activeBudgetError;
    if (!_isArray(probe) || probe.length > MAX_STRUDEL_CYCLE_EVENTS) {
      throw new PatternSafetyError(`Pattern exceeds safety limit (maximum ${MAX_STRUDEL_CYCLE_EVENTS} events per cycle).`);
    }
    let probeOnsets = 0;
    for (let i = 0; i < probe.length; i++) {
      const hap = probe[i];
      if (!hap || typeof hap.hasOnset !== "function" || hap.hasOnset()) {
        probeOnsets++;
        if (probeOnsets > MAX_STRUDEL_CYCLE_EVENTS / 32) {
          throw new PatternSafetyError(`Pattern exceeds safety limit (maximum ${MAX_STRUDEL_CYCLE_EVENTS} events per cycle).`);
        }
      }
    }
    const haps = pattern.queryArc(0, 1);
    if (activeBudgetError) throw activeBudgetError;
    if (!_isArray(haps) || haps.length > MAX_STRUDEL_CYCLE_EVENTS) {
      throw new PatternSafetyError(`Pattern exceeds safety limit (maximum ${MAX_STRUDEL_CYCLE_EVENTS} events per cycle).`);
    }
    for (let i = 0; i < haps.length; i++) {
      const val = haps[i]?.value;
      if (val && typeof val === "object" && val.cps !== undefined) {
        const c = _Number(val.cps);
        if (!_isFinite(c) || c <= 0 || c > MAX_STRUDEL_CPS) {
          throw new PatternSafetyError(`Pattern tempo exceeds safety limit (maximum ${MAX_STRUDEL_CPS} cps).`);
        }
      }
    }
    return haps;
  } finally {
    inBoundedQuery = prevInBounded;
    activeSpanBudget = prevSpan;
    activeOpBudget = prevOp;
    activeBudgetError = prevErr;
  }
}

let disposal: Promise<void> | undefined;
function dispose(): Promise<void> {
  return disposal ??= (async () => {
    generation = Number.MAX_SAFE_INTEGER;
    try { hush(); } catch { /* Initialization may still be pending. */ }
    playing = false;
    await getAudioContext().close();
  })();
}
// A pagehide that will be restored from the back-forward cache must keep the engine alive.
window.addEventListener("pagehide", (event) => {
  if (!event.persisted) void dispose().catch(() => {});
});
window.addEventListener("unload", () => void dispose().catch(() => {}));

// Only the app may drive this frame: its file:// window in production or the
// Vite dev server. The asset server's CSP frame-ancestors allows the same set,
// so no other page can embed the frame in the first place.
const TRUSTED_PARENTS = new Set(["file://", "null", "http://localhost:1420", "http://127.0.0.1:1420"]);

window.addEventListener("message", (event) => {
  if (event.source !== parent || !TRUSTED_PARENTS.has(event.origin) || event.data?.channel !== "omnisynth-strudel") return;
  if (DEV_PARENTS.has(event.origin)) replyOrigin = event.origin;
  const { id, action, code, operation } = event.data;
  if (!_isSafeInteger(id) || !_isSafeInteger(operation)) return;
  if (action === "dispose") {
    void dispose().then(() => message({ type: "disposed", id, ok: true }), () => message({ type: "disposed", id, ok: false }));
    return;
  }
  if (operation < generation) { message({ type: "reply", id, ok: false, error: "Superseded command." }); return; }
  generation = operation;
  const ticket = operation;
  // Evaluations stay serialized so stale completion can hush its own result
  // before newer playback starts. Stop bypasses the queue to hush immediately.
  const run = async () => {
  try {
    await initialization;
    if (ticket !== generation) throw new Error("Superseded by a newer transport command.");
    if (action === "stop") { hush(); playing = false; }
    else if (action === "evaluate") {
      if (typeof code !== "string" || !code.trim() || code.length > 32000) throw new Error("Use 1–32,000 characters of Strudel code.");
      if (ticket !== generation) throw new Error("Superseded by a newer transport command.");
      error = null;
      // Stop any running scheduler and reset tempo before untrusted code evaluates so
      // runaway patterns or tempo changes never execute before safety bounds are verified.
      hush();
      playing = false;
      lastRejectedCps = null;
      replHandle?.scheduler.setCps(0.5);
      await getAudioContext().resume();
      if (ticket !== generation) throw new Error("Superseded by a newer transport command.");
      const pattern = await evaluate(code, false) as Pattern | undefined;
      if (ticket !== generation) { hush(); playing = false; message({ type: "reply", id, ok: false, error: "Superseded by a newer transport command." }); return; }
      if (lastRejectedCps !== null) {
        const badCps = lastRejectedCps;
        lastRejectedCps = null;
        replHandle?.scheduler.setCps(0.5);
        hush();
        playing = false;
        throw new Error(`Pattern tempo exceeds safety limit (cps=${badCps}; maximum ${MAX_STRUDEL_CPS} cps).`);
      }
      if (error || !pattern || typeof pattern.queryArc !== "function") { hush(); playing = false; throw new Error(error || "Code did not produce a Strudel pattern."); }
      let haps: Hap[];
      try {
        haps = queryBounded(pattern);
      } catch (err) {
        hush();
        playing = false;
        throw err;
      }
      if (ticket !== generation) { hush(); playing = false; message({ type: "reply", id, ok: false, error: "Superseded by a newer transport command." }); return; }
      if (replHandle) await replHandle.start();
      if (ticket !== generation) { hush(); playing = false; message({ type: "reply", id, ok: false, error: "Superseded by a newer transport command." }); return; }
      events = haps.length;
    } else throw new Error("Unknown Strudel action.");
    message({ type: "reply", id, ok: true, state: state() });
  } catch (value) {
    const failure = value instanceof Error ? value.message : String(value);
    if (ticket === generation) error = failure;
    message({ type: "reply", id, ok: false, error: failure, state: ready ? state() : undefined });
  }
  };
  if (action === "stop") void run();
  else commands = commands.catch(() => {}).then(run);
});

const samples = new Float32Array(1024);
const spectrum = new Uint8Array(512);
let meter: ReturnType<typeof setInterval> | undefined;
meter = setInterval(() => {
  if (disposal) { if (meter !== undefined) _clearInterval(meter); return; }
  if (!ready) return;
  const node = getAnalyserById(1, 1024);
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
  message({ type: "meter", rms: _MathSqrt(energy / samples.length), bands, ...state() });
}, 100);
