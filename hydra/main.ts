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
const _ObjectGetOwnPropertyNames = Object.getOwnPropertyNames;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _Error = Error;
const _RangeError = RangeError;
const _TypeError = TypeError;
const _String = String;
const _StringTrim = String.prototype.trim;
const _RegExpTest = RegExp.prototype.test;
const _FunctionBind = Function.prototype.bind;
const _Set = Set;
const _SetHas = Set.prototype.has;
const _SetAdd = Set.prototype.add;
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
const MAX_HYDRA_CUSTOM_FUNCTIONS = 64;
const MAX_HYDRA_GLSL_CHARS = 16_384;
const MAX_HYDRA_FUNCTION_INPUTS = 16;
const MAX_HYDRA_INPUT_DEFAULT_STR = 64;
const SAFE_GLSL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const UNSAFE_HYDRA_KEYS = new _Set<string>(["__proto__", "constructor", "prototype", ..._ObjectGetOwnPropertyNames(Object.prototype)]);
const ALLOWED_HYDRA_FN_TYPES = new _Set<string>(["src", "coord", "color", "combine", "combineCoord"]);
const ALLOWED_HYDRA_INPUT_TYPES = new _Set<string>(["float", "vec2", "vec3", "vec4", "int", "bool", "sampler2D"]);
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
for (const method of ["initCam", "initScreen", "initStream", "initVideo"]) {
  if (sourceProto && sourceProto !== Object.prototype) lockDisabledMethod(sourceProto, method);
  for (let i = 0; i < 4; i++) {
    lockDisabledMethod(synth[`s${i}`] as object | undefined, method);
  }
}

// Lock core Hydra cleanup and frame-loop methods so untrusted sketches cannot overwrite
// `synth.hush`, `synth.solid`, `synth.render`, `s0..s3.{clear,tick,getTexture}`, or
// `o0..o3.{tick,render,getCurrent,getTexture}` to persist malicious hooks across sketches.
const lockExistingMethod = (target: object | null | undefined, method: string) => {
  if (!target || typeof target !== "object") return;
  const desc = _ObjectGetOwnPropertyDescriptor(target, method);
  if (!desc || desc.configurable === false || !("value" in desc)) return;
  _ObjectDefineProperty(target, method, {
    value: desc.value,
    writable: false,
    configurable: false,
    enumerable: desc.enumerable ?? false,
  });
};
const origHush =
  typeof hydraRec.hush === "function"
    ? (_ReflectApply(_FunctionBind, hydraRec.hush, [hydra]) as () => void)
    : (_ReflectApply(_FunctionBind, synth.hush, [synth]) as () => void);
for (const method of ["hush", "solid", "render"]) {
  lockExistingMethod(synth as unknown as object, method);
}
lockExistingMethod(hydraProto, "hush");
lockExistingMethod(hydraRec, "hush");
for (const method of ["clear", "tick", "getTexture"]) {
  if (sourceProto && sourceProto !== Object.prototype) lockExistingMethod(sourceProto, method);
  for (let i = 0; i < 4; i++) {
    lockExistingMethod(synth[`s${i}`] as object | undefined, method);
  }
}
const o0Obj = synth.o0 as object | undefined;
const outputProto = o0Obj && typeof o0Obj === "object" ? (_ObjectGetPrototypeOf(o0Obj) as object | null) : null;
for (const method of ["tick", "render", "getCurrent", "getTexture"]) {
  if (outputProto && outputProto !== Object.prototype) lockExistingMethod(outputProto, method);
  for (let i = 0; i < 4; i++) {
    lockExistingMethod(synth[`o${i}`] as object | undefined, method);
  }
}

// Wrap synth.setFunction so untrusted sketches cannot overwrite built-in/reserved/inherited
// synth methods (e.g. `hush`, `solid`, `render`, `setResolution`), inject arbitrary GLSL via
// input names/types, exploit getter TOCTOU, or flood custom GLSL functions.
const origSetFunction = synth.setFunction;
if (typeof origSetFunction === "function") {
  const collectProtoChainKeys = (start: object | null | undefined, out: Set<string>) => {
    let cur: object | null | undefined = start;
    while (cur && cur !== Object.prototype) {
      for (const k of _ObjectGetOwnPropertyNames(cur)) {
        _ReflectApply(_SetAdd, out, [k]);
      }
      cur = _ObjectGetPrototypeOf(cur) as object | null;
    }
  };
  const generatorRec = hydraRec.generator as { sourceClass?: { prototype?: object } } | undefined;
  const sourceClassProto = generatorRec?.sourceClass?.prototype ?? null;
  const reservedSynthKeys = new _Set<string>();
  collectProtoChainKeys(synth as unknown as object, reservedSynthKeys);
  collectProtoChainKeys(hydraRec, reservedSynthKeys);
  const reservedSourceProtoKeys = new _Set<string>();
  collectProtoChainKeys(sourceClassProto, reservedSourceProtoKeys);
  const registeredCustomFns = new _Set<string>();
  const guardedSetFunction = function setFunction(rawObj: unknown): unknown {
    if (!rawObj || typeof rawObj !== "object" || _isArray(rawObj)) {
      throw new _TypeError("Hydra setFunction() expects a plain configuration object.");
    }
    const rec = rawObj as Record<string, unknown>;
    const name = rec.name;
    const fnType = rec.type;
    const glsl = rec.glsl;
    const rawInputs = rec.inputs;
    if (
      typeof name !== "string" ||
      !(_ReflectApply(_RegExpTest, SAFE_GLSL_IDENT_RE, [name]) as boolean) ||
      (_ReflectApply(_SetHas, UNSAFE_HYDRA_KEYS, [name]) as boolean) ||
      (_ReflectApply(_SetHas, BLOCKED_SYNTH_KEYS, [name]) as boolean) ||
      (_ReflectApply(_SetHas, reservedSynthKeys, [name]) as boolean) ||
      (_ReflectApply(_SetHas, reservedSourceProtoKeys, [name]) as boolean)
    ) {
      throw new _Error(`Hydra setFunction() name "${_String(name)}" is invalid or reserved.`);
    }
    if (typeof fnType !== "string" || !(_ReflectApply(_SetHas, ALLOWED_HYDRA_FN_TYPES, [fnType]) as boolean)) {
      throw new _Error(`Hydra setFunction() type "${_String(fnType)}" is invalid.`);
    }
    if (
      !(_ReflectApply(_SetHas, registeredCustomFns, [name]) as boolean) &&
      registeredCustomFns.size >= MAX_HYDRA_CUSTOM_FUNCTIONS
    ) {
      throw new _RangeError(`Hydra setFunction() exceeds maximum ${MAX_HYDRA_CUSTOM_FUNCTIONS} custom functions.`);
    }
    if (typeof glsl !== "string" || glsl.length > MAX_HYDRA_GLSL_CHARS) {
      throw new _RangeError(`Hydra setFunction() glsl must be a string up to ${MAX_HYDRA_GLSL_CHARS} characters.`);
    }
    const cleanInputs: Array<Record<string, unknown>> = [];
    if (rawInputs !== undefined) {
      if (!_isArray(rawInputs) || rawInputs.length > MAX_HYDRA_FUNCTION_INPUTS) {
        throw new _RangeError(`Hydra setFunction() inputs exceeds maximum ${MAX_HYDRA_FUNCTION_INPUTS} entries.`);
      }
      for (let i = 0; i < rawInputs.length; i++) {
        const input = rawInputs[i];
        if (!input || typeof input !== "object" || _isArray(input)) {
          throw new _TypeError("Hydra setFunction() inputs entries must be objects.");
        }
        const inputRec = input as Record<string, unknown>;
        const inputName = inputRec.name;
        if (
          typeof inputName !== "string" ||
          !(_ReflectApply(_RegExpTest, SAFE_GLSL_IDENT_RE, [inputName]) as boolean) ||
          (_ReflectApply(_SetHas, UNSAFE_HYDRA_KEYS, [inputName]) as boolean)
        ) {
          throw new _Error("Hydra setFunction() input name is invalid.");
        }
        const inputType = inputRec.type;
        if (typeof inputType !== "string" || !(_ReflectApply(_SetHas, ALLOWED_HYDRA_INPUT_TYPES, [inputType]) as boolean)) {
          throw new _Error("Hydra setFunction() input type is invalid.");
        }
        const cleanInput: Record<string, unknown> = { name: inputName, type: inputType };
        if (_ObjectHasOwn(inputRec, "default")) {
          const inputDefault = inputRec.default;
          if (
            typeof inputDefault !== "number" &&
            typeof inputDefault !== "boolean" &&
            typeof inputDefault !== "string"
          ) {
            throw new _TypeError("Hydra setFunction() input default must be a primitive value.");
          }
          if (typeof inputDefault === "string" && inputDefault.length > MAX_HYDRA_INPUT_DEFAULT_STR) {
            throw new _RangeError(`Hydra setFunction() input default exceeds ${MAX_HYDRA_INPUT_DEFAULT_STR} characters.`);
          }
          cleanInput.default = inputDefault;
        }
        cleanInputs[cleanInputs.length] = cleanInput;
      }
    }
    const cleanConfig = { name, type: fnType, glsl, inputs: cleanInputs };
    const res = _ReflectApply(origSetFunction as (o: unknown) => unknown, synth, [cleanConfig]);
    _ReflectApply(_SetAdd, registeredCustomFns, [name]);
    return res;
  };
  _ObjectDefineProperty(synth, "setFunction", {
    value: guardedSetFunction,
    writable: false,
    configurable: false,
    enumerable: true,
  });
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
    origHush();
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
