/**
 * Isolated Hydra visuals frame. Served by the bridge asset server at
 * http://127.0.0.1:<port>/hydra/ and embedded by the renderer in an iframe
 * sandboxed to `allow-scripts` only (opaque origin, no preload, no
 * window.omnisynth), so user- or agent-written sketches can only draw.
 *
 * Protocol (channel "omnisynth-hydra"):
 *   parent → frame  { type: "code", id, code }      evaluate a sketch ("" clears)
 *                   { type: "audio", fft: [4], level } live audio bands 0..1
 *   frame  → parent { type: "ready" } | { type: "result", id, ok, error? }
 */
import Hydra from "hydra-synth";
import { lockWebAudioPrototypes } from "../shared/audio-budget.ts";
import { installUntrustedFrameSandbox } from "../shared/frame-sandbox.ts";
import { installGraphicsAllocationGuards, MAX_SURFACE_DIM } from "../shared/graphics-budget.ts";
import { lockSandboxBuiltins } from "../shared/strudel-sandbox.ts";
import { BLOCKED_SYNTH_KEYS, hardenHydraRuntime } from "./hardening.ts";

const CHANNEL = "omnisynth-hydra";
// Capture primordials and lock down realm, Web Audio, graphics, WebGL, and WASM surfaces before Hydra or sketches execute.
const _ObjectCreate = Object.create;
const _ObjectFreeze = Object.freeze;
const _ObjectHasOwn = Object.hasOwn;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _Error = Error;
const _String = String;
const _StringTrim = String.prototype.trim;
const _FunctionBind = Function.prototype.bind;
const _Set = Set;
const _SetAdd = Set.prototype.add;
const _SetHas = Set.prototype.has;
const _SetDelete = Set.prototype.delete;
const _SetClear = Set.prototype.clear;
const _SetValues = Set.prototype.values;
const _SetIterNext = (_ObjectGetPrototypeOf(new _Set().values()) as { next: () => IteratorResult<unknown> }).next;
const _ReflectOwnKeys = Reflect.ownKeys;
const _isSafeInteger = Number.isSafeInteger;
const _isFinite = Number.isFinite;
const _Number = Number;
const _isArray = Array.isArray;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathFloor = Math.floor;
const _Function = Function;
const _ReflectApply = Reflect.apply;
const _setTimeout = setTimeout.bind(globalThis);
const _clearTimeout = clearTimeout.bind(globalThis);
const _setInterval = setInterval.bind(globalThis);
const _clearInterval = clearInterval.bind(globalThis);
const _requestAnimationFrame = requestAnimationFrame.bind(globalThis);
const _cancelAnimationFrame = cancelAnimationFrame.bind(globalThis);
const _performanceNow = performance.now.bind(performance);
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
const _postMessage = parent.postMessage.bind(parent);
// Unguessable per-frame capability token generated before any untrusted Hydra sketch runs.
// Authenticates frame -> parent control messages so untrusted sketches cannot spoof `ready` or `result`.
const FRAME_TOKEN = (() => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, "0");
  return hex;
})();
const MAX_HYDRA_DIM = MAX_SURFACE_DIM;
const capDim = (v: unknown, fallback: number) => {
  const n = typeof v === "number" && _isFinite(v) ? v : fallback;
  return _MathMax(1, _MathMin(MAX_HYDRA_DIM, _MathFloor(n)));
};

// Hydra runs with detectAudio:false and receives FFT bands over postMessage, so Web Audio APIs are unnecessary here.
installUntrustedFrameSandbox({
  label: "the Hydra frame",
  extraBlockedGlobals: [
    "AudioContext",
    "webkitAudioContext",
    "OfflineAudioContext",
    "webkitOfflineAudioContext",
    "AudioBuffer",
    "BaseAudioContext",
    "Worklet",
    "AudioWorklet",
    "AudioWorkletNode",
  ],
});
installGraphicsAllocationGuards({ maxDim: MAX_HYDRA_DIM });
// Only the app may drive this frame: its file:// window in production or the
// Vite dev server. The asset server's CSP frame-ancestors allows the same set.
const DEV_PARENTS = new Set(["http://localhost:1420", "http://127.0.0.1:1420"]);
const TRUSTED_PARENTS = new Set(["file://", "null", ...DEV_PARENTS]);
function initialReplyOrigin(): string {
  try {
    const refOrigin = document.referrer ? new URL(document.referrer).origin : "";
    if (DEV_PARENTS.has(refOrigin)) return refOrigin;
  } catch {
    /* ignore malformed referrer */
  }
  return "*";
}
let replyOrigin = initialReplyOrigin();
const post = (value: Record<string, unknown>) => _postMessage({ channel: CHANNEL, token: FRAME_TOKEN, ...value }, replyOrigin);

interface HydraSynth {
  [fn: string]: unknown;
  hush: () => void;
}

const canvas = document.getElementById("hydra") as HTMLCanvasElement;
canvas.width = capDim(window.innerWidth, 1);
canvas.height = capDim(window.innerHeight, 1);
// Hydra draws full-screen quads with depth disabled and FBOs without depthStencil;
// creating the canvas WebGL context without MSAA or depth/stencil avoids ~9x wasted VRAM.
canvas.getContext("webgl", { alpha: true, depth: false, stencil: false, antialias: false });
const hydra = new Hydra({
  canvas,
  detectAudio: false,
  enableStreamCapture: false,
  autoLoop: false,
  makeGlobal: false,
  numSources: 4,
  numOutputs: 4,
  precision: "mediump",
});
window.addEventListener("resize", () => {
  canvas.width = capDim(window.innerWidth, 1);
  canvas.height = capDim(window.innerHeight, 1);
  hydra.setResolution(canvas.width, canvas.height);
});

// Standard sketches call a.setBins()/a.setSmooth()/a.show(); our bands are fixed, so these are no-ops.
// Back fft/level with private closure state exposed through frozen read-only getters so untrusted
// sketches cannot attach persistent getters/setters to `a` or `a.fft` that survive sketch resets.
const fftBands = [0, 0, 0, 0];
let audioLevel = 0;
const fftView: number[] = [0, 0, 0, 0];
for (let i = 0; i < 4; i++) {
  const idx = i;
  _ObjectDefineProperty(fftView, idx, {
    configurable: false,
    enumerable: true,
    get() {
      return fftBands[idx];
    },
  });
}
_ObjectFreeze(fftView);
const audio = _ObjectFreeze({
  get fft() {
    return fftView;
  },
  get level() {
    return audioLevel;
  },
  setBins: (_n: number) => {},
  setSmooth: (_s: number) => {},
  setCutoff: (_c: number) => {},
  setScale: (_s: number) => {},
  show: () => {},
  hide: () => {},
});

const synth = hydra.synth as unknown as HydraSynth;
// Cap setResolution and exposed output/source/framebuffer resize methods (including shared prototypes,
// locked non-writable/non-configurable) so untrusted sketches cannot allocate giant WebGL framebuffers.
const wrappedObjs = new WeakMap<object, Set<string>>();
const wrapMethodCapped = (target: object, method: "resize" | "setResolution", lock = true) => {
  let seen = wrappedObjs.get(target);
  if (seen?.has(method)) return;
  const desc = _ObjectGetOwnPropertyDescriptor(target, method);
  if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
  const orig = desc.value as (this: unknown, w: number, h: number) => unknown;
  _ObjectDefineProperty(target, method, {
    configurable: !lock,
    writable: false,
    enumerable: desc.enumerable ?? false,
    value(this: unknown, w: unknown, h: unknown) {
      return _ReflectApply(orig, this, [capDim(w, canvas.width), capDim(h, canvas.height)]);
    },
  });
  if (!seen) {
    seen = new Set<string>();
    wrappedObjs.set(target, seen);
  }
  seen.add(method);
};
const capResize = (obj: object | null | undefined, deferOutputLock = false) => {
  if (!obj || typeof obj !== "object") return;
  const proto = _ObjectGetPrototypeOf(obj) as object | null;
  if (proto && proto !== Object.prototype) wrapMethodCapped(proto, "resize", !deferOutputLock);
  wrapMethodCapped(obj, "resize", !deferOutputLock);
  const fbos = (obj as { fbos?: unknown }).fbos;
  if (_isArray(fbos)) {
    for (let i = 0; i < fbos.length; i++) {
      const fbo = fbos[i];
      if (fbo && (typeof fbo === "object" || typeof fbo === "function")) {
        wrapMethodCapped(fbo as object, "resize", true);
      }
    }
  }
};
const hydraRec = hydra as unknown as Record<string, unknown>;
const hydraProto = _ObjectGetPrototypeOf(hydra) as object | null;
if (hydraProto && hydraProto !== Object.prototype) wrapMethodCapped(hydraProto, "setResolution");
wrapMethodCapped(hydraRec, "setResolution");
wrapMethodCapped(synth as unknown as object, "setResolution");
for (const targets of [hydraRec.o, synth.o]) {
  if (_isArray(targets)) targets.forEach((t) => capResize(t as object, true));
}
for (const targets of [hydraRec.s, synth.s]) {
  if (_isArray(targets)) targets.forEach((t) => capResize(t as object, false));
}
for (let i = 0; i < 4; i++) {
  capResize(synth[`o${i}`] as object | undefined, true);
  capResize(synth[`s${i}`] as object | undefined, false);
}
const { resetSketch, tickFrame } = hardenHydraRuntime(hydraRec, synth as unknown as Record<string, unknown>);
// Drive Hydra's render loop via the host-only `tickFrame` capability so `o0..o3.getCurrent()`,
// `o0..o3.getTexture()`, and `o0..o3.{fbos,positionBuffer,attributes}` stay hidden from sketches.
let lastFrameTime = _performanceNow();
const runFrameLoop = (now: number) => {
  const dt = _isFinite(now) ? _MathMax(0, _MathMin(1000, now - lastFrameTime)) : 16;
  lastFrameTime = _isFinite(now) ? now : lastFrameTime;
  _requestAnimationFrame(runFrameLoop);
  tickFrame(dt);
};
_requestAnimationFrame(runFrameLoop);
// Track and revoke sketch-scheduled timers and animation frames on every sketch reset so an
// untrusted song's visuals cannot persist or hijack subsequent sketches after loading another song.
const MAX_SKETCH_TIMERS = 128;
const sketchTimeouts = new _Set<number>();
const sketchIntervals = new _Set<number>();
const sketchRafs = new _Set<number>();
let sketchEpoch = 0;

function clearSketchTimers(): void {
  sketchEpoch++;
  for (const [set, cancel] of [
    [sketchTimeouts, _clearTimeout],
    [sketchIntervals, _clearInterval],
    [sketchRafs, _cancelAnimationFrame],
  ] as const) {
    const iter = _ReflectApply(_SetValues, set, []) as IterableIterator<number>;
    for (;;) {
      const next = _ReflectApply(_SetIterNext, iter, []) as IteratorResult<number>;
      if (next.done) break;
      try {
        cancel(next.value);
      } catch {
        /* ignore */
      }
    }
    _ReflectApply(_SetClear, set, []);
  }
}

const installSketchTimer = (name: string, fn: (...args: unknown[]) => unknown) => {
  const desc = _ObjectGetOwnPropertyDescriptor(globalThis, name);
  if (desc && desc.configurable === false) return;
  _ObjectDefineProperty(globalThis, name, {
    configurable: false,
    writable: false,
    enumerable: desc?.enumerable ?? true,
    value: fn,
  });
};
installSketchTimer("setTimeout", function setTimeout(cb: unknown, delay?: unknown, ...rest: unknown[]) {
  if (typeof cb !== "function") throw new _Error("Hydra setTimeout() requires a function callback.");
  if (sketchTimeouts.size >= MAX_SKETCH_TIMERS) throw new _Error("Hydra setTimeout() active timer limit exceeded.");
  const epoch = sketchEpoch;
  let handle = 0;
  handle = _setTimeout(() => {
    _ReflectApply(_SetDelete, sketchTimeouts, [handle]);
    if (epoch !== sketchEpoch) return;
    _ReflectApply(cb as (...a: unknown[]) => unknown, undefined, rest);
  }, delay as number) as unknown as number;
  _ReflectApply(_SetAdd, sketchTimeouts, [handle]);
  return handle;
});
installSketchTimer("clearTimeout", function clearTimeout(id?: unknown) {
  const n = _Number(id);
  if (_ReflectApply(_SetHas, sketchTimeouts, [n]) as boolean) {
    _ReflectApply(_SetDelete, sketchTimeouts, [n]);
    _clearTimeout(n);
  }
});
installSketchTimer("setInterval", function setInterval(cb: unknown, delay?: unknown, ...rest: unknown[]) {
  if (typeof cb !== "function") throw new _Error("Hydra setInterval() requires a function callback.");
  if (sketchIntervals.size >= MAX_SKETCH_TIMERS) throw new _Error("Hydra setInterval() active timer limit exceeded.");
  const epoch = sketchEpoch;
  let handle = 0;
  handle = _setInterval(() => {
    if (epoch !== sketchEpoch) {
      _ReflectApply(_SetDelete, sketchIntervals, [handle]);
      _clearInterval(handle);
      return;
    }
    _ReflectApply(cb as (...a: unknown[]) => unknown, undefined, rest);
  }, delay as number) as unknown as number;
  _ReflectApply(_SetAdd, sketchIntervals, [handle]);
  return handle;
});
installSketchTimer("clearInterval", function clearInterval(id?: unknown) {
  const n = _Number(id);
  if (_ReflectApply(_SetHas, sketchIntervals, [n]) as boolean) {
    _ReflectApply(_SetDelete, sketchIntervals, [n]);
    _clearInterval(n);
  }
});
installSketchTimer("requestAnimationFrame", function requestAnimationFrame(cb: unknown) {
  if (typeof cb !== "function") throw new _Error("Hydra requestAnimationFrame() requires a function callback.");
  if (sketchRafs.size >= MAX_SKETCH_TIMERS) throw new _Error("Hydra requestAnimationFrame() active callback limit exceeded.");
  const epoch = sketchEpoch;
  let handle = 0;
  handle = _requestAnimationFrame((ts: number) => {
    _ReflectApply(_SetDelete, sketchRafs, [handle]);
    if (epoch !== sketchEpoch) return;
    _ReflectApply(cb as (t: number) => unknown, undefined, [ts]);
  });
  _ReflectApply(_SetAdd, sketchRafs, [handle]);
  return handle;
});
installSketchTimer("cancelAnimationFrame", function cancelAnimationFrame(id?: unknown) {
  const n = _Number(id);
  if (_ReflectApply(_SetHas, sketchRafs, [n]) as boolean) {
    _ReflectApply(_SetDelete, sketchRafs, [n]);
    _cancelAnimationFrame(n);
  }
});

// Seal core JS built-in constructors, prototypes (including Object.prototype, Array.prototype
// after Hydra's ArrayUtils.init(), Set/Map/WeakMap/Promise/Function/Proxy/Reflect),
// EventTarget.prototype (via lockWebAudioPrototypes), and collection iterators so untrusted
// Hydra sketches cannot tamper with origin checks, DOM events, or frame control.
lockWebAudioPrototypes();
lockSandboxBuiltins();
// Sketches run inside `with (scope)`: Hydra sources/outputs are bound to the
// synth, while `time`, `bpm`, `a` and `level` resolve live on every frame so
// `() => Math.sin(time)` keeps working after evaluation.
const live: Record<string, () => unknown> = {
  time: () => synth.time,
  bpm: () => synth.bpm,
  width: () => synth.width,
  height: () => synth.height,
  mouse: () => synth.mouse,
  a: () => audio,
  level: () => () => audio.level,
};
// Snapshot host global keys BEFORE any untrusted sketch runs so a previous sketch cannot
// define `globalThis.osc` / `globalThis.o0` / `globalThis.time` (even non-configurably) to
// hijack Hydra built-in bindings in subsequent sketches.
const initialHostGlobalKeys = new _Set<PropertyKey>();
for (let cur: object | null = globalThis; cur && cur !== Object.prototype; cur = _ObjectGetPrototypeOf(cur) as object | null) {
  const keys = _ReflectOwnKeys(cur);
  for (let i = 0; i < keys.length; i++) {
    _ReflectApply(_SetAdd, initialHostGlobalKeys, [keys[i]]);
  }
}
const scope = new Proxy(_ObjectFreeze(_ObjectCreate(null)) as Record<string, unknown>, {
  has: (_t, key) =>
    typeof key === "string" &&
    !_ReflectApply(_SetHas, BLOCKED_SYNTH_KEYS, [key]) &&
    (_ObjectHasOwn(live, key) || (_ObjectHasOwn(synth, key) && !_ReflectApply(_SetHas, initialHostGlobalKeys, [key]))),
  get: (_t, key) => {
    if (typeof key !== "string" || _ReflectApply(_SetHas, BLOCKED_SYNTH_KEYS, [key])) return undefined;
    if (_ObjectHasOwn(live, key)) return live[key]();
    if (!_ObjectHasOwn(synth, key)) return undefined;
    const v = synth[key];
    return typeof v === "function" ? (_ReflectApply(_FunctionBind, v, [synth]) as unknown) : v;
  },
  set: () => false,
  defineProperty: () => false,
  deleteProperty: () => false,
  setPrototypeOf: () => false,
  preventExtensions: () => false,
  getOwnPropertyDescriptor: () => undefined,
  ownKeys: () => [],
});

function evaluate(code: string): void {
  // Clear prior sketch timers and outputs first so a stale chain never keeps rendering under (or instead of) the new sketch.
  clearSketchTimers();
  resetSketch();
  if (!(_ReflectApply(_StringTrim, code, []) as string)) return;
  new _Function("__omnisynthHydraScope", `with (__omnisynthHydraScope) {\n${code}\n}`)(scope);
}

window.addEventListener("message", (event) => {
  if (!isTrustedEvent(event)) return;
  const eventSource = _MessageEventSourceGet ? _ReflectApply(_MessageEventSourceGet, event, []) : event.source;
  const eventOrigin = _MessageEventOriginGet ? (_ReflectApply(_MessageEventOriginGet, event, []) as string) : event.origin;
  const eventData = (_MessageEventDataGet ? _ReflectApply(_MessageEventDataGet, event, []) : event.data) as
    | { channel?: unknown; type?: string; id?: unknown; code?: unknown; fft?: unknown; level?: unknown }
    | null
    | undefined;
  if (
    eventSource !== parent ||
    !(_ReflectApply(_SetHas, TRUSTED_PARENTS, [eventOrigin]) as boolean) ||
    eventData?.channel !== CHANNEL
  ) {
    return;
  }
  if (_ReflectApply(_SetHas, DEV_PARENTS, [eventOrigin]) as boolean) replyOrigin = eventOrigin;
  const data = eventData;
  if (data.type === "audio") {
    if (_isArray(data.fft) && data.fft.length === 4) {
      let valid = true;
      for (let i = 0; i < 4; i++) {
        if (typeof data.fft[i] !== "number" || !_isFinite(data.fft[i])) {
          valid = false;
          break;
        }
      }
      if (valid) {
        for (let i = 0; i < 4; i++) fftBands[i] = _MathMax(0, _MathMin(1, data.fft[i] as number));
      }
    }
    if (typeof data.level === "number" && _isFinite(data.level)) audioLevel = _MathMax(0, _MathMin(1, data.level));
    return;
  }
  if (data.type === "code" && _isSafeInteger(data.id)) {
    if (typeof data.code !== "string" || data.code.length > 32000) {
      post({ type: "result", id: data.id, ok: false, error: "Use up to 32,000 characters of Hydra code." });
      return;
    }
    try {
      evaluate(data.code);
      post({ type: "result", id: data.id, ok: true });
    } catch (error) {
      post({ type: "result", id: data.id, ok: false, error: error instanceof _Error ? error.message : _String(error) });
    }
  }
});

post({ type: "ready" });
