import { TimeSpan, initStrudel, evaluate, hush, getAudioContext, getAnalyserById } from "@strudel/web";

type Hap = { value?: Record<string, unknown> | null; hasOnset?: () => boolean };
type Pattern = { analyze(id: number): Pattern; queryArc(start: number, end: number): Hap[] };
const MAX_STRUDEL_CYCLE_EVENTS = 4096;
const MAX_STRUDEL_CPS = 32;
const MAX_STRUDEL_SPAN_CYCLES = 16_384;
const MAX_REVERB_SECONDS = 20;
const MAX_REVERB_FADE_SECONDS = 10;
const BAND_RANGES: ReadonlyArray<readonly [number, number]> = [[1, 6], [6, 24], [24, 80], [80, 200]];
// Capture primordials and disable WebRTC before untrusted Strudel code runs in this frame.
const _Number = Number;
const _isFinite = Number.isFinite;
const _isSafeInteger = Number.isSafeInteger;
const _isArray = Array.isArray;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathCeil = Math.ceil;
const _MathSqrt = Math.sqrt;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _clearInterval = clearInterval;

for (const blockedKey of [
  "RTCPeerConnection",
  "webkitRTCPeerConnection",
  "RTCSessionDescription",
  "RTCIceCandidate",
  "RTCIceGatherer",
  "Worker",
  "SharedWorker",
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
        return origGet.call(this);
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
        return origIntersection.call(this, other);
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
  proto.createReverb = function (this: BaseAudioContext, ...args: unknown[]) {
    const rawDuration = args[0];
    const rawFade = args[1];
    args[0] = clampDuration(rawDuration);
    args[1] = clampFade(rawFade);
    const convolver = origCreate.apply(this, args);
    if (rawDuration !== undefined) convolver.duration = args[0];
    if (rawFade !== undefined) convolver.fade = args[1];
    const origGenerate = convolver.generate;
    if (typeof origGenerate === "function") {
      convolver.generate = (...g: unknown[]) => {
        const gDur = g[0];
        const gFade = g[1];
        g[0] = clampDuration(gDur);
        g[1] = clampFade(gFade);
        origGenerate.apply(convolver, g);
        if (gDur !== undefined) convolver.duration = g[0];
        if (gFade !== undefined) convolver.fade = g[1];
      };
    }
    return convolver;
  };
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
const initialization = initStrudel({
  editPattern: (pattern: Pattern) => pattern.analyze(1),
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
  activeSpanBudget = MAX_STRUDEL_CYCLE_EVENTS * 16;
  activeOpBudget = MAX_STRUDEL_CYCLE_EVENTS * 32;
  activeBudgetError = null;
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
