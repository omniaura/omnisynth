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
import { installUntrustedFrameSandbox } from "../shared/frame-sandbox.ts";
import { installGraphicsAllocationGuards, MAX_SURFACE_DIM } from "../shared/graphics-budget.ts";
import { lockSandboxBuiltins } from "../shared/strudel-sandbox.ts";

const CHANNEL = "omnisynth-hydra";
// Capture primordials and lock down realm, Web Audio, graphics, WebGL, and WASM surfaces before Hydra or sketches execute.
const _ObjectCreate = Object.create;
const _ObjectHasOwn = Object.hasOwn;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _Error = Error;
const _String = String;
const _StringTrim = String.prototype.trim;
const _FunctionBind = Function.prototype.bind;
const _SetHas = Set.prototype.has;
const _isSafeInteger = Number.isSafeInteger;
const _isFinite = Number.isFinite;
const _isArray = Array.isArray;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathFloor = Math.floor;
const _Function = Function;
const _ReflectApply = Reflect.apply;
const _postMessage = parent.postMessage.bind(parent);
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
const post = (value: Record<string, unknown>) => _postMessage({ channel: CHANNEL, ...value }, replyOrigin);

interface HydraSynth {
  [fn: string]: unknown;
  hush: () => void;
}

const canvas = document.getElementById("hydra") as HTMLCanvasElement;
canvas.width = capDim(window.innerWidth, 1);
canvas.height = capDim(window.innerHeight, 1);
const hydra = new Hydra({
  canvas,
  detectAudio: false,
  enableStreamCapture: false,
  autoLoop: true,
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
const audio = {
  fft: [0, 0, 0, 0],
  level: 0,
  setBins: (_n: number) => {},
  setSmooth: (_s: number) => {},
  setCutoff: (_c: number) => {},
  setScale: (_s: number) => {},
  show: () => {},
  hide: () => {},
};

const synth = hydra.synth as unknown as HydraSynth;
// Cap setResolution and exposed output/source/framebuffer resize methods (including shared prototypes,
// locked non-writable/non-configurable) so untrusted sketches cannot allocate giant WebGL framebuffers.
const wrappedObjs = new WeakMap<object, Set<string>>();
const wrapMethodCapped = (target: object, method: "resize" | "setResolution") => {
  let seen = wrappedObjs.get(target);
  if (seen?.has(method)) return;
  const desc = _ObjectGetOwnPropertyDescriptor(target, method);
  if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
  const orig = desc.value as (this: unknown, w: number, h: number) => unknown;
  _ObjectDefineProperty(target, method, {
    configurable: false,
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
const capResize = (obj: object | null | undefined) => {
  if (!obj || typeof obj !== "object") return;
  const proto = _ObjectGetPrototypeOf(obj) as object | null;
  if (proto && proto !== Object.prototype) wrapMethodCapped(proto, "resize");
  wrapMethodCapped(obj, "resize");
  const fbos = (obj as { fbos?: unknown }).fbos;
  if (_isArray(fbos)) {
    for (let i = 0; i < fbos.length; i++) {
      const fbo = fbos[i];
      if (fbo && (typeof fbo === "object" || typeof fbo === "function")) {
        wrapMethodCapped(fbo as object, "resize");
      }
    }
  }
};
const hydraRec = hydra as unknown as Record<string, unknown>;
const hydraProto = _ObjectGetPrototypeOf(hydra) as object | null;
if (hydraProto && hydraProto !== Object.prototype) wrapMethodCapped(hydraProto, "setResolution");
wrapMethodCapped(hydraRec, "setResolution");
wrapMethodCapped(synth as unknown as object, "setResolution");
for (const targets of [hydraRec.o, hydraRec.s, synth.o, synth.s]) {
  if (_isArray(targets)) targets.forEach((t) => capResize(t as object));
}
for (let i = 0; i < 4; i++) {
  capResize(synth[`o${i}`] as object | undefined);
  capResize(synth[`s${i}`] as object | undefined);
}
// Disable side-effectful / device-capture Hydra methods (`screencap`, `loadScript`, `tick`,
// and source camera/screen/stream capture) so untrusted sketches cannot trigger download loops,
// script injection attempts, recursive draw floods, or media-device probes.
const BLOCKED_SYNTH_KEYS = new Set(["screencap", "loadScript", "tick"]);
const lockDisabledMethod = (target: object | null | undefined, method: string) => {
  if (!target || typeof target !== "object") return;
  const desc = _ObjectGetOwnPropertyDescriptor(target, method);
  if (desc && desc.configurable === false) return;
  _ObjectDefineProperty(target, method, {
    configurable: false,
    writable: false,
    enumerable: false,
    value() {
      throw new _Error(`Hydra ${method}() is disabled in this sandboxed frame.`);
    },
  });
};
for (const method of ["screencap", "loadScript", "tick"]) {
  lockDisabledMethod(synth as unknown as object, method);
}
for (const method of ["loadScript", "canvasToImage", "getScreenImage"]) {
  lockDisabledMethod(hydraProto, method);
  lockDisabledMethod(hydraRec, method);
}
const s0Obj = synth.s0 as object | undefined;
const sourceProto = s0Obj && typeof s0Obj === "object" ? (_ObjectGetPrototypeOf(s0Obj) as object | null) : null;
for (const method of ["initCam", "initScreen", "initStream"]) {
  if (sourceProto && sourceProto !== Object.prototype) lockDisabledMethod(sourceProto, method);
  for (let i = 0; i < 4; i++) {
    lockDisabledMethod(synth[`s${i}`] as object | undefined, method);
  }
}
// Seal core JS built-in constructors, prototypes (including Object.prototype, Array.prototype
// after Hydra's ArrayUtils.init(), Set/Map/WeakMap/Promise/Function/Proxy/Reflect), and
// collection iterators so untrusted Hydra sketches cannot tamper with origin checks or frame control.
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
const scope = new Proxy(_ObjectCreate(null) as Record<string, unknown>, {
  has: (_t, key) =>
    typeof key === "string" &&
    !_ReflectApply(_SetHas, BLOCKED_SYNTH_KEYS, [key]) &&
    (_ObjectHasOwn(live, key) || _ObjectHasOwn(synth, key)) &&
    !(key in globalThis),
  get: (_t, key) => {
    if (typeof key !== "string" || _ReflectApply(_SetHas, BLOCKED_SYNTH_KEYS, [key])) return undefined;
    if (_ObjectHasOwn(live, key)) return live[key]();
    if (!_ObjectHasOwn(synth, key)) return undefined;
    const v = synth[key];
    return typeof v === "function" ? (_ReflectApply(_FunctionBind, v, [synth]) as unknown) : v;
  },
});

function evaluate(code: string): void {
  // Clear outputs first so a stale chain never keeps rendering under (or instead of) the new sketch.
  try {
    synth.hush();
  } catch {
    /* nothing rendering yet */
  }
  if (!(_ReflectApply(_StringTrim, code, []) as string)) return;
  new _Function("scope", `with (scope) {\n${code}\n}`)(scope);
}

window.addEventListener("message", (event) => {
  if (
    event.source !== parent ||
    !(_ReflectApply(_SetHas, TRUSTED_PARENTS, [event.origin]) as boolean) ||
    event.data?.channel !== CHANNEL
  ) {
    return;
  }
  if (_ReflectApply(_SetHas, DEV_PARENTS, [event.origin]) as boolean) replyOrigin = event.origin;
  const data = event.data as { type?: string; id?: unknown; code?: unknown; fft?: unknown; level?: unknown };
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
        for (let i = 0; i < 4; i++) audio.fft[i] = _MathMax(0, _MathMin(1, data.fft[i] as number));
      }
    }
    if (typeof data.level === "number" && _isFinite(data.level)) audio.level = _MathMax(0, _MathMin(1, data.level));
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
