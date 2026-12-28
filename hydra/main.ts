/**
 * Isolated Hydra visuals frame. Served by the bridge asset server at
 * http://127.0.0.1:<port>/hydra/ and embedded by the renderer in an iframe
 * sandboxed to `allow-scripts` only (opaque origin, no preload, no
 * window.omnisynth), so user- or agent-written sketches can only draw.
 *
 * Protocol (channel "omnisynth-hydra"):
 *   parent → frame  { type: "code", id, code }      evaluate a sketch ("" clears)
 *                   { type: "audio", fft: [4], level } live audio bands 0..1
 *                   { type: "image", width, height, data } generated picture (RGBA bytes); becomes
 *                     `s0`, the one before it moves to `s1`, and `img.mix` ramps 0..1 between them
 *   frame  → parent { type: "ready" } | { type: "result", id, ok, error? }
 */
import Hydra from "hydra-synth";
import { lockWebAudioPrototypes } from "../shared/audio-budget.ts";
import {
  REUSED_FRAME_BLOCKED_OBSERVERS,
  installGlobalDefineGuard,
  installReusedFrameAsyncGuards,
  installScopedEventListeners,
  installScopedTimers,
  installUntrustedFrameSandbox,
} from "../shared/frame-sandbox.ts";
import { installGraphicsAllocationGuards, MAX_SURFACE_DIM, sealWebglPrototypes } from "../shared/graphics-budget.ts";
import { createGlobalBaselineScrubber, lockSandboxBuiltins, sealFunctionObject } from "../shared/strudel-sandbox.ts";
import { assertNoDynamicImport, installDynamicImportGuard } from "../shared/worklet-guard.ts";
import { BLOCKED_SYNTH_KEYS, hardenHydraRuntime, type HostImage } from "./hardening.ts";

const CHANNEL = "omnisynth-hydra";
// Capture primordials and lock down realm, Web Audio, graphics, WebGL, and WASM surfaces before Hydra or sketches execute.
const _ObjectCreate = Object.create;
const _ObjectFreeze = Object.freeze;
const _ObjectHasOwn = Object.hasOwn;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectIsExtensible = Object.isExtensible;
const _ObjectPreventExtensions = Object.preventExtensions;
const _Error = Error;
const _String = String;
const _StringTrim = String.prototype.trim;
const _FunctionBind = Function.prototype.bind;
const _Set = Set;
const _SetAdd = Set.prototype.add;
const _SetHas = Set.prototype.has;
const _ReflectOwnKeys = Reflect.ownKeys;
const _isSafeInteger = Number.isSafeInteger;
const _isFinite = Number.isFinite;
const _isArray = Array.isArray;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathFloor = Math.floor;
const _Function = Function;
const _PromiseResolve = Promise.resolve.bind(Promise);
const _PromiseThen = Promise.prototype.then;
const _ReflectApply = Reflect.apply;
const _requestAnimationFrame = requestAnimationFrame.bind(globalThis);
const _setTimeout = setTimeout.bind(globalThis);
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
const _NodeAppendChild = typeof Node !== "undefined" ? Node.prototype.appendChild : undefined;
const _NodeRemoveChild = typeof Node !== "undefined" ? Node.prototype.removeChild : undefined;
const _DocumentElementGet =
  typeof Document !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(Document.prototype, "documentElement")?.get
    : undefined;
const _NodeTextContentDesc =
  typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "textContent") : undefined;
const _NodeTextContentGet = _NodeTextContentDesc?.get;
const _NodeTextContentSet = _NodeTextContentDesc?.set;
const _ElementRemoveAttribute = typeof Element !== "undefined" ? Element.prototype.removeAttribute : undefined;
const _ElementAttributesGet =
  typeof Element !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Element.prototype, "attributes")?.get : undefined;
const _NamedNodeMapLengthGet =
  typeof NamedNodeMap !== "undefined" ? _ObjectGetOwnPropertyDescriptor(NamedNodeMap.prototype, "length")?.get : undefined;
const _NamedNodeMapItem =
  typeof NamedNodeMap !== "undefined" ? NamedNodeMap.prototype.item : undefined;
const _AttrNameGet =
  typeof Attr !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Attr.prototype, "name")?.get : undefined;
const _StyleDisabledSet =
  typeof HTMLStyleElement !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(HTMLStyleElement.prototype, "disabled")?.set
    : undefined;
const _StyleMediaSet =
  typeof HTMLStyleElement !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(HTMLStyleElement.prototype, "media")?.set
    : undefined;
const _NodeParentNodeGet =
  typeof Node !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "parentNode")?.get
    : undefined;
const _WindowInnerWidthGet =
  _ObjectGetOwnPropertyDescriptor(window, "innerWidth")?.get ??
  (typeof Window !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Window.prototype, "innerWidth")?.get : undefined);
const _WindowInnerHeightGet =
  _ObjectGetOwnPropertyDescriptor(window, "innerHeight")?.get ??
  (typeof Window !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Window.prototype, "innerHeight")?.get : undefined);
const _EventTargetAddListener =
  typeof EventTarget !== "undefined" ? EventTarget.prototype.addEventListener : undefined;
const _parent = parent;
const _postMessage = _parent.postMessage.bind(_parent);
// Lock [Replaceable] window.parent, window.innerWidth, and window.innerHeight so untrusted sketches
// cannot shadow them with persistent getters that execute on postMessage or resize across resets.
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
if (typeof _WindowInnerWidthGet === "function") {
  try {
    const iwDesc = _ObjectGetOwnPropertyDescriptor(window, "innerWidth");
    if (!iwDesc || iwDesc.configurable !== false) {
      const innerWidthGet = () => _ReflectApply(_WindowInnerWidthGet, window, []);
      sealFunctionObject(innerWidthGet);
      _ObjectDefineProperty(window, "innerWidth", {
        configurable: false,
        enumerable: iwDesc?.enumerable ?? true,
        get: innerWidthGet,
      });
    }
  } catch {
    /* ignore if host prevents redefining window.innerWidth */
  }
}
if (typeof _WindowInnerHeightGet === "function") {
  try {
    const ihDesc = _ObjectGetOwnPropertyDescriptor(window, "innerHeight");
    if (!ihDesc || ihDesc.configurable !== false) {
      const innerHeightGet = () => _ReflectApply(_WindowInnerHeightGet, window, []);
      sealFunctionObject(innerHeightGet);
      _ObjectDefineProperty(window, "innerHeight", {
        configurable: false,
        enumerable: ihDesc?.enumerable ?? true,
        get: innerHeightGet,
      });
    }
  } catch {
    /* ignore if host prevents redefining window.innerHeight */
  }
}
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

// Hydra runs with detectAudio:false and receives FFT bands over postMessage, so Web Audio and
// network APIs are unnecessary here.
installUntrustedFrameSandbox({
  label: "the Hydra frame",
  extraBlockedGlobals: [
    "fetch",
    "XMLHttpRequest",
    "AudioContext",
    "webkitAudioContext",
    "OfflineAudioContext",
    "webkitOfflineAudioContext",
    "AudioBuffer",
    "BaseAudioContext",
    "Worklet",
    "AudioWorklet",
    "AudioWorkletNode",
    "Meyda",
    ...REUSED_FRAME_BLOCKED_OBSERVERS,
  ],
});
let allowHostWebglContext = true;
let sketchActive = false;
const graphicsGuards = installGraphicsAllocationGuards({
  maxDim: MAX_HYDRA_DIM,
  allowWebglContext: () => allowHostWebglContext,
  disableElementAnimate: true,
  asyncEpoch: {
    getEpoch: () => scopedTimers.getEpoch(),
    isActive: () => sketchActive,
  },
});
// Capture budget-guarded HTMLCanvasElement.prototype.{width,height} accessors AFTER
// `installGraphicsAllocationGuards()` so host resize/reset paths cannot be intercepted by
// own non-configurable accessors installed on `#hydra` by an untrusted sketch.
const _CanvasWidthDesc =
  typeof HTMLCanvasElement !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(HTMLCanvasElement.prototype, "width")
    : undefined;
const _CanvasHeightDesc =
  typeof HTMLCanvasElement !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(HTMLCanvasElement.prototype, "height")
    : undefined;
const _CanvasWidthGet = _CanvasWidthDesc?.get;
const _CanvasWidthSet = _CanvasWidthDesc?.set;
const _CanvasHeightGet = _CanvasHeightDesc?.get;
const _CanvasHeightSet = _CanvasHeightDesc?.set;
// Only the app may drive this frame: its file:// window in production or the
// Vite dev server (or the dedicated share origin in public web builds).
const IS_WEB_MODE = import.meta.env.MODE === "web";
const WEB_ORIGIN = "https://share.omnisynth.music";
const DEV_PARENTS = new Set(IS_WEB_MODE ? [WEB_ORIGIN] : ["http://localhost:1420", "http://127.0.0.1:1420"]);
const TRUSTED_PARENTS = new Set(IS_WEB_MODE ? [WEB_ORIGIN] : ["file://", "null", "http://localhost:1420", "http://127.0.0.1:1420"]);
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
let replyOrigin = initialReplyOrigin();
const post = (value: Record<string, unknown>) => _postMessage({ channel: CHANNEL, token: FRAME_TOKEN, ...value }, replyOrigin);

interface HydraSynth {
  [fn: string]: unknown;
  hush: () => void;
}

const hostDocEl = document.documentElement;
const hostHead = document.head;
const hostBody = document.body;
const canvas = document.getElementById("hydra") as HTMLCanvasElement;
const hostStyleNode = hostHead?.querySelector("style") ?? null;
const hostStyleInitialText =
  hostStyleNode && _NodeTextContentGet
    ? (_ReflectApply(_NodeTextContentGet, hostStyleNode, []) as string)
    : (hostStyleNode?.textContent ?? "");
const readInnerWidth = (): number =>
  typeof _WindowInnerWidthGet === "function"
    ? (_ReflectApply(_WindowInnerWidthGet, window, []) as number)
    : window.innerWidth;
const readInnerHeight = (): number =>
  typeof _WindowInnerHeightGet === "function"
    ? (_ReflectApply(_WindowInnerHeightGet, window, []) as number)
    : window.innerHeight;
const readCanvasWidth = (): number =>
  canvas && typeof _CanvasWidthGet === "function"
    ? (_ReflectApply(_CanvasWidthGet, canvas, []) as number)
    : canvas.width;
const readCanvasHeight = (): number =>
  canvas && typeof _CanvasHeightGet === "function"
    ? (_ReflectApply(_CanvasHeightGet, canvas, []) as number)
    : canvas.height;
const writeCanvasDimensions = (w: number, h: number): void => {
  if (!canvas) return;
  if (typeof _CanvasWidthSet === "function") _ReflectApply(_CanvasWidthSet, canvas, [w]);
  else canvas.width = w;
  if (typeof _CanvasHeightSet === "function") _ReflectApply(_CanvasHeightSet, canvas, [h]);
  else canvas.height = h;
};
// Lock `width` and `height` as non-configurable delegating accessors directly on `#hydra`
// so untrusted sketches cannot install persistent own getters/setters that survive sketch resets.
if (canvas) {
  if (typeof _CanvasWidthGet === "function" && typeof _CanvasWidthSet === "function") {
    try {
      const canvasWidthGet = () => _ReflectApply(_CanvasWidthGet, canvas, []);
      const canvasWidthSet = (v: number) => { _ReflectApply(_CanvasWidthSet, canvas, [v]); };
      sealFunctionObject(canvasWidthGet);
      sealFunctionObject(canvasWidthSet);
      _ObjectDefineProperty(canvas, "width", {
        configurable: false,
        enumerable: true,
        get: canvasWidthGet,
        set: canvasWidthSet,
      });
    } catch { /* ignore */ }
  }
  if (typeof _CanvasHeightGet === "function" && typeof _CanvasHeightSet === "function") {
    try {
      const canvasHeightGet = () => _ReflectApply(_CanvasHeightGet, canvas, []);
      const canvasHeightSet = (v: number) => { _ReflectApply(_CanvasHeightSet, canvas, [v]); };
      sealFunctionObject(canvasHeightGet);
      sealFunctionObject(canvasHeightSet);
      _ObjectDefineProperty(canvas, "height", {
        configurable: false,
        enumerable: true,
        get: canvasHeightGet,
        set: canvasHeightSet,
      });
    } catch { /* ignore */ }
  }
}
// Filter synthetic (untrusted) `webglcontextlost`/`webglcontextrestored` events on `#hydra` before
// `new Hydra(...)` initializes `regl`, so an untrusted sketch cannot call
// `canvas.dispatchEvent(new Event("webglcontextlost"))` to permanently brick subsequent sketches
// or leak VRAM via repeated `webglcontextrestored` events.
if (_EventTargetAddListener && canvas) {
  const origCanvasAdd = _EventTargetAddListener;
  _ObjectDefineProperty(canvas, "addEventListener", {
    configurable: true,
    writable: true,
    enumerable: true,
    value(this: EventTarget, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
      if ((type === "webglcontextlost" || type === "webglcontextrestored") && listener) {
        const wrapped: EventListener = (ev: Event) => {
          if (!isTrustedEvent(ev)) return;
          if (typeof listener === "function") {
            _ReflectApply(listener, this, [ev]);
          } else if (typeof listener.handleEvent === "function") {
            _ReflectApply(listener.handleEvent, listener, [ev]);
          }
        };
        return _ReflectApply(origCanvasAdd, this, [type, wrapped, options]);
      }
      return _ReflectApply(origCanvasAdd, this, [type, listener, options]);
    },
  });
}
canvas.width = capDim(window.innerWidth, 1);
canvas.height = capDim(window.innerHeight, 1);
// Hydra draws full-screen quads with depth disabled and FBOs without depthStencil;
// creating the canvas WebGL context without MSAA or depth/stencil avoids ~9x wasted VRAM.
const hostGl = canvas.getContext("webgl", { alpha: true, depth: false, stencil: false, antialias: false });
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
// Remove the temporary per-instance `addEventListener` override so `EventTarget.prototype.addEventListener`
// (wrapped by `installScopedEventListeners` below) governs all subsequent untrusted calls on `#hydra`.
delete (canvas as { addEventListener?: unknown }).addEventListener;
// Once Hydra/regl owns its WebGL context, block all subsequent WebGL getContext() calls (preventing
// sketches from retrieving `#hydra`'s live WebGLRenderingContext or compiling unvalidated shaders)
// and seal WebGLRenderingContext.prototype / WebGL2RenderingContext.prototype / hostGl so sketches
// cannot hook `gl.drawArrays` to execute during `tickFrame()` with `hostOutputResourceDepth === 1`.
allowHostWebglContext = false;
sealWebglPrototypes(hostGl);
let hostSetResolution: ((w: number, h: number) => unknown) | null = null;
let hostRunResize: (<T>(fn: () => T) => T) | null = null;
let checkResizeAllowed: ((label?: string) => void) | null = null;
window.addEventListener("resize", (event) => {
  if (!isTrustedEvent(event)) return;
  const w = capDim(readInnerWidth(), 1);
  const h = capDim(readInnerHeight(), 1);
  writeCanvasDimensions(w, h);
  if (hostRunResize) hostRunResize(() => hostSetResolution?.(w, h));
  else hostSetResolution?.(w, h);
});

// Standard sketches call a.setBins()/a.setSmooth()/a.show(); our bands are fixed, so these are no-ops.
// Back fft/level with private closure state exposed through frozen read-only getters so untrusted
// sketches cannot attach persistent getters/setters to `a` or `a.fft` that survive sketch resets.
const fftBands = [0, 0, 0, 0];
let audioLevel = 0;
const fftView: number[] = [0, 0, 0, 0];
for (let i = 0; i < 4; i++) {
  const idx = i;
  const bandGetter = () => fftBands[idx];
  sealFunctionObject(bandGetter);
  _ObjectDefineProperty(fftView, idx, {
    configurable: false,
    enumerable: true,
    get: bandGetter,
  });
}
_ObjectFreeze(fftView);
const audioNoop = (_v?: number) => {};
sealFunctionObject(audioNoop);
const audioFftGetter = () => fftView;
const audioLevelGetter = () => audioLevel;
sealFunctionObject(audioFftGetter);
sealFunctionObject(audioLevelGetter);
const audio: Record<string, unknown> = {
  setBins: audioNoop,
  setSmooth: audioNoop,
  setCutoff: audioNoop,
  setScale: audioNoop,
  show: audioNoop,
  hide: audioNoop,
};
_ObjectDefineProperty(audio, "fft", { configurable: false, enumerable: true, get: audioFftGetter });
_ObjectDefineProperty(audio, "level", { configurable: false, enumerable: true, get: audioLevelGetter });
_ObjectFreeze(audio);

// Pictures generated by the app arrive as raw pixels from the trusted parent, never as a URL, so the
// frame stays network-free. The newest is `s0`, the previous is `s1`, and `img.mix` crossfades them.
const MAX_IMAGE_DIM = 1024;
const IMAGE_FADE_MS = 700;
const _Uint8Array = Uint8Array;
const _TypedArrayTagGet = _ObjectGetOwnPropertyDescriptor(_ObjectGetPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)?.get;
const _TypedArrayLengthGet = _ObjectGetOwnPropertyDescriptor(_ObjectGetPrototypeOf(Uint8Array.prototype), "length")?.get;
const hostImages: [HostImage | null, HostImage | null] = [null, null];
let imageArrivedAt = 0;
const img: Record<string, unknown> = {};
const imgMixGetter = () => _MathMax(0, _MathMin(1, (_performanceNow() - imageArrivedAt) / IMAGE_FADE_MS));
sealFunctionObject(imgMixGetter);
_ObjectDefineProperty(img, "mix", { configurable: false, enumerable: true, get: imgMixGetter });
_ObjectFreeze(img);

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
  const wrappedMethod = function (this: unknown, w: unknown, h: unknown) {
    // Check per-sketch/per-frame resize budget before `setResolution()` mutates `canvas.width/height`.
    // Individual `o0..o3.resize()` and `s0..s3.resize()` calls are wrapped and accounted by
    // `hardenHydraRuntime()` (with `deferLock = true` below); internal `fbo.resize()` handles are
    // hidden behind `hostOutputResourceDepth` and invoked only from accounted `output.resize()`.
    if (method === "setResolution") checkResizeAllowed?.("Hydra setResolution()");
    return _ReflectApply(orig, this, [capDim(w, readCanvasWidth()), capDim(h, readCanvasHeight())]);
  };
  sealFunctionObject(wrappedMethod);
  _ObjectDefineProperty(target, method, {
    configurable: !lock,
    writable: false,
    enumerable: desc.enumerable ?? false,
    value: wrappedMethod,
  });
  if (!seen) {
    seen = new Set<string>();
    wrappedObjs.set(target, seen);
  }
  seen.add(method);
};
const capResize = (obj: object | null | undefined, deferLock = false) => {
  if (!obj || typeof obj !== "object") return;
  const proto = _ObjectGetPrototypeOf(obj) as object | null;
  if (proto && proto !== Object.prototype) wrapMethodCapped(proto, "resize", !deferLock);
  wrapMethodCapped(obj, "resize", !deferLock);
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
  if (_isArray(targets)) targets.forEach((t) => capResize(t as object, true));
}
for (let i = 0; i < 4; i++) {
  capResize(synth[`o${i}`] as object | undefined, true);
  capResize(synth[`s${i}`] as object | undefined, true);
}
let postMicrotaskCleanupQueued = false;
const { resetSketch, tickFrame, needsFrameReset, assertResizeAllowed, runHostResize, setHostSourceImage } = hardenHydraRuntime(
  hydraRec,
  synth as unknown as Record<string, unknown>,
  { isActive: () => sketchActive },
);
checkResizeAllowed = assertResizeAllowed;
hostRunResize = runHostResize;
hostSetResolution =
  typeof hydra.setResolution === "function"
    ? (_ReflectApply(_FunctionBind, hydra.setResolution, [hydra]) as (w: number, h: number) => unknown)
    : null;
const ensureParent = (child: Node | null | undefined, expectedParent: Node | null | undefined): void => {
  if (!child || !expectedParent || !_NodeAppendChild) return;
  const currentParent = _NodeParentNodeGet ? _ReflectApply(_NodeParentNodeGet, child, []) : child.parentNode;
  if (currentParent !== expectedParent) {
    _ReflectApply(_NodeAppendChild, expectedParent, [child]);
  }
};
const restoreHydraSurface = (): void => {
  try {
    // Restore the exact DOM ancestor chain (`document -> html -> head/body`, `head -> style`,
    // `body -> #hydra`) so reparenting `#hydra` into `<head>`, replacing `document.documentElement`,
    // or detaching `<body>`/`<head>`/`<html>` cannot permanently blank visuals across sketch resets.
    if (hostDocEl && _NodeRemoveChild) {
      const liveDocEl = _DocumentElementGet ? (_ReflectApply(_DocumentElementGet, document, []) as Node | null) : document.documentElement;
      if (liveDocEl && liveDocEl !== hostDocEl) {
        _ReflectApply(_NodeRemoveChild, document, [liveDocEl]);
      }
    }
    ensureParent(hostDocEl, document);
    ensureParent(hostHead, hostDocEl);
    ensureParent(hostBody, hostDocEl);
    const stripNonBaselineAttrs = (el: Element | null | undefined, keep: readonly string[]): void => {
      if (!el || !_ElementRemoveAttribute) return;
      const toRemove: string[] = [];
      if (_ElementAttributesGet) {
        try {
          const attrs = _ReflectApply(_ElementAttributesGet, el, []) as NamedNodeMap | null | undefined;
          const attrLen = attrs
            ? (_NamedNodeMapLengthGet ? (_ReflectApply(_NamedNodeMapLengthGet, attrs, []) as number) : attrs.length)
            : 0;
          if (attrs && typeof attrLen === "number") {
            for (let ai = 0; ai < attrLen; ai++) {
              const attrNode = _NamedNodeMapItem ? (_ReflectApply(_NamedNodeMapItem, attrs, [ai]) as Attr | null) : attrs[ai];
              const rawName = attrNode
                ? (_AttrNameGet ? (_ReflectApply(_AttrNameGet, attrNode, []) as string) : attrNode.name)
                : "";
              if (!rawName) continue;
              let allowed = false;
              for (let ki = 0; ki < keep.length; ki++) {
                if (rawName === keep[ki]) {
                  allowed = true;
                  break;
                }
              }
              if (!allowed) toRemove[toRemove.length] = rawName;
            }
          }
        } catch {
          /* ignore */
        }
      }
      for (const fallbackAttr of ["style", "hidden", "class", "popover", "inert"] as const) {
        toRemove[toRemove.length] = fallbackAttr;
      }
      for (let ri = 0; ri < toRemove.length; ri++) {
        try {
          _ReflectApply(_ElementRemoveAttribute, el, [toRemove[ri]]);
        } catch {
          /* ignore */
        }
      }
    };
    if (hostStyleNode && hostHead) {
      ensureParent(hostStyleNode, hostHead);
      stripNonBaselineAttrs(hostStyleNode, []);
      if (_ElementRemoveAttribute) {
        for (const attr of ["type", "media", "disabled"] as const) {
          try { _ReflectApply(_ElementRemoveAttribute, hostStyleNode, [attr]); } catch { /* ignore */ }
        }
      }
      // Unconditionally rewrite textContent so CSSOM mutations (`sheet.insertRule`/`deleteRule`)
      // that leave `textContent` unchanged are wiped and the stylesheet is rebuilt cleanly.
      if (_NodeTextContentSet) {
        _ReflectApply(_NodeTextContentSet, hostStyleNode, [hostStyleInitialText]);
      }
      if (_StyleDisabledSet) {
        try { _ReflectApply(_StyleDisabledSet, hostStyleNode, [false]); } catch { /* ignore */ }
      }
      if (_StyleMediaSet) {
        try { _ReflectApply(_StyleMediaSet, hostStyleNode, [""]); } catch { /* ignore */ }
      }
    }
    ensureParent(canvas, hostBody);
    stripNonBaselineAttrs(hostDocEl, ["lang"]);
    stripNonBaselineAttrs(hostHead, []);
    stripNonBaselineAttrs(hostBody, []);
    stripNonBaselineAttrs(canvas, ["id", "width", "height"]);
    const w = capDim(readInnerWidth(), 1);
    const h = capDim(readInnerHeight(), 1);
    writeCanvasDimensions(w, h);
    runHostResize(() => hostSetResolution?.(w, h));
  } catch {
    /* ignore surface restoration failure */
  }
};
// Drive Hydra's render loop via the host-only `tickFrame` capability so `o0..o3.getCurrent()`,
// `o0..o3.getTexture()`, and `o0..o3.{fbos,positionBuffer,attributes}` stay hidden from sketches.
let lastFrameTime = _performanceNow();
let activeEvalId: number | null = null;
const runFrameLoop = (now: number) => {
  const dt = _isFinite(now) ? _MathMax(0, _MathMin(1000, now - lastFrameTime)) : 16;
  lastFrameTime = _isFinite(now) ? now : lastFrameTime;
  _requestAnimationFrame(runFrameLoop);
  try {
    tickFrame(dt);
  } catch (err) {
    // Stop and reset the offending sketch after a per-frame sandbox violation (e.g. `.out()` or
    // `output.render()` called from a uniform/update callback) so it cannot throw uncaught on
    // every 60 Hz animation frame, and report the failure once to the parent.
    cleanupSketchState();
    scheduleInactiveMicrotaskSweep();
    if (activeEvalId !== null) {
      const failedId = activeEvalId;
      activeEvalId = null;
      post({
        type: "result",
        id: failedId,
        ok: false,
        error: err instanceof _Error ? err.message : _String(err),
        resetRequired: needsFrameReset() || globalScrubCorrupted || undefined,
      });
    }
  }
};
_requestAnimationFrame(runFrameLoop);
// Track and revoke sketch-scheduled timers, animation frames, and event listeners on every
// sketch reset (and block window "message" listeners / EventTarget.prototype.when / onmessage)
// so an untrusted song's visuals cannot persist, intercept future code, or hijack subsequent sketches.
const scopedTimers = installScopedTimers({ label: "Hydra", maxTimers: 128, isActive: () => sketchActive });
const scopedListeners = installScopedEventListeners({
  label: "Hydra",
  maxListeners: 128,
  pruneAddedDomNodes: true,
  allowUntrustedRegistration: () => sketchActive,
});
installReusedFrameAsyncGuards({
  label: "Hydra",
  getEpoch: () => scopedTimers.getEpoch(),
  scopeFetch: true,
  isActive: () => sketchActive,
});

// Seal core JS built-in constructors, prototypes (including Object.prototype, Array.prototype
// after Hydra's ArrayUtils.init(), Set/Map/WeakMap/Promise/Function/Proxy/Reflect),
// EventTarget.prototype (via lockWebAudioPrototypes), and collection iterators so untrusted
// Hydra sketches cannot tamper with origin checks, DOM events, or frame control.
lockWebAudioPrototypes();
// Prevent untrusted sketches from creating persistent non-configurable properties on `globalThis`,
// sealing/freezing `globalThis`, or defining properties on global prototypes (`Window.prototype` /
// `WindowProperties`). Wrapped right before `lockSandboxBuiltins()` so `Object`/`Reflect` seal
// these guards non-configurably.
const globalDefineGuard = installGlobalDefineGuard({ label: "Hydra sketches" });
installDynamicImportGuard({ label: "Hydra sketches" });
lockSandboxBuiltins();
// Seal the persistent `#hydra` canvas, baseline `<style>` element, and their sub-singletons
// (`style`, `classList`, `dataset`, `attributes`) so untrusted sketches cannot attach cross-epoch
// expandos or shadow inherited DOM/canvas methods on them.
const sealHydraSingleton = (obj: unknown): void => {
  if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return;
  const elKeys = _ReflectOwnKeys(obj);
  for (let i = 0; i < elKeys.length; i++) {
    const desc = _ObjectGetOwnPropertyDescriptor(obj, elKeys[i]);
    if (!desc) continue;
    if ("value" in desc && typeof desc.value === "function") sealFunctionObject(desc.value);
    if (typeof desc.get === "function") sealFunctionObject(desc.get);
    if (typeof desc.set === "function") sealFunctionObject(desc.set);
    if (desc.configurable === false) continue;
    try {
      if ("value" in desc) {
        _ObjectDefineProperty(obj, elKeys[i], {
          value: desc.value,
          writable: false,
          configurable: false,
          enumerable: desc.enumerable ?? false,
        });
      } else {
        _ObjectDefineProperty(obj, elKeys[i], {
          get: desc.get,
          set: desc.set,
          configurable: false,
          enumerable: desc.enumerable ?? false,
        });
      }
    } catch {
      /* ignore non-redefinable host property */
    }
  }
  try {
    if (_ObjectIsExtensible(obj)) _ObjectPreventExtensions(obj);
  } catch {
    /* ignore */
  }
};
for (const persistentEl of [canvas, hostStyleNode] as Array<Record<string, unknown> | null | undefined>) {
  if (!persistentEl) continue;
  try { sealHydraSingleton(persistentEl.style); } catch { /* ignore */ }
  try { sealHydraSingleton(persistentEl.attributeStyleMap); } catch { /* ignore */ }
  try { sealHydraSingleton(persistentEl.classList); } catch { /* ignore */ }
  try { sealHydraSingleton(persistentEl.part); } catch { /* ignore */ }
  try { sealHydraSingleton(persistentEl.dataset); } catch { /* ignore */ }
  try { sealHydraSingleton(persistentEl.attributes); } catch { /* ignore */ }
  try { sealHydraSingleton(persistentEl.children); } catch { /* ignore */ }
  try { sealHydraSingleton(persistentEl.childNodes); } catch { /* ignore */ }
  sealHydraSingleton(persistentEl);
}
globalDefineGuard.enable();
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
  img: () => img,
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
const staleGlobalKeys = new _Set<PropertyKey>();
const scope = new Proxy(_ObjectFreeze(_ObjectCreate(null)) as Record<string, unknown>, {
  has: (_t, key) =>
    (_ReflectApply(_SetHas, staleGlobalKeys, [key]) as boolean) ||
    (typeof key === "string" &&
      !_ReflectApply(_SetHas, BLOCKED_SYNTH_KEYS, [key]) &&
      (_ObjectHasOwn(live, key) || (_ObjectHasOwn(synth, key) && !_ReflectApply(_SetHas, initialHostGlobalKeys, [key])))),
  get: (_t, key) => {
    if (_ReflectApply(_SetHas, staleGlobalKeys, [key]) as boolean) return undefined;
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

let globalScrubCorrupted = false;

const globalBaselineScrubber = createGlobalBaselineScrubber({
  onUndeletable: (k) => {
    _ReflectApply(_SetAdd, staleGlobalKeys, [k]);
  },
});

function scrubUntrustedGlobals(): void {
  globalDefineGuard.scrubBlockedProtos();
  if (!globalBaselineScrubber.scrub()) {
    globalScrubCorrupted = true;
  }
}

function clearSketchTimers(): void {
  scopedListeners.resetEpoch();
  scopedTimers.resetEpoch();
}

function cleanupSketchState(): void {
  sketchActive = false;
  try {
    clearSketchTimers();
  } catch {
    globalScrubCorrupted = true;
  }
  try {
    resetSketch();
  } catch {
    globalScrubCorrupted = true;
  }
  try {
    restoreHydraSurface();
  } catch {
    globalScrubCorrupted = true;
  }
  try {
    scrubUntrustedGlobals();
  } catch {
    globalScrubCorrupted = true;
  }
  try {
    graphicsGuards.revokeTrackedBlobUrls();
  } catch {
    globalScrubCorrupted = true;
  }
}

let postMacrotaskCleanupQueued = false;

function scheduleInactiveMicrotaskSweep(): void {
  if (!postMicrotaskCleanupQueued) {
    postMicrotaskCleanupQueued = true;
    _ReflectApply(_PromiseThen, _PromiseResolve(), [
      () => {
        postMicrotaskCleanupQueued = false;
        if (!sketchActive) cleanupSketchState();
      },
    ]);
  }
  if (!postMacrotaskCleanupQueued) {
    postMacrotaskCleanupQueued = true;
    _setTimeout(() => {
      postMacrotaskCleanupQueued = false;
      if (!sketchActive) cleanupSketchState();
    }, 0);
  }
}

function applyHostImages(): void {
  const [current, previous] = hostImages;
  if (!current) return;
  setHostSourceImage(0, current);
  setHostSourceImage(1, previous ?? current);
}

function receiveImage(width: unknown, height: unknown, data: unknown): void {
  if (!_isSafeInteger(width) || !_isSafeInteger(height)) return;
  const w = width as number;
  const h = height as number;
  if (w < 1 || h < 1 || w > MAX_IMAGE_DIM || h > MAX_IMAGE_DIM) return;
  if (!_TypedArrayTagGet || _ReflectApply(_TypedArrayTagGet, data, []) !== "Uint8Array") return;
  if (!_TypedArrayLengthGet || _ReflectApply(_TypedArrayLengthGet, data, []) !== w * h * 4) return;
  hostImages[1] = hostImages[0];
  // Copy, so the pixels are backed by a plain fixed-size buffer this frame owns.
  hostImages[0] = { width: w, height: h, pixels: new _Uint8Array(data as Uint8Array) };
  imageArrivedAt = _performanceNow();
  if (sketchActive) applyHostImages();
}

function evaluate(code: string): void {
  // Clear prior sketch timers, listeners, Blob URLs, DOM/style/resolution mutations, added globals, and outputs first
  // so a stale chain never keeps rendering under (or instead of) the new sketch.
  cleanupSketchState();
  if (globalScrubCorrupted) {
    throw new _Error("Hydra sandbox globals could not be restored; frame reset required.");
  }
  if (!(_ReflectApply(_StringTrim, code, []) as string)) return;
  assertNoDynamicImport(code, "Hydra sketches");
  applyHostImages();
  sketchActive = true;
  new _Function("__omnisynthHydraScope", `with (__omnisynthHydraScope) {\n${code}\n}`)(scope);
}

scopedListeners.addHostListener(window, "message", (event: Event) => {
  if (!isTrustedEvent(event)) return;
  const msgEvent = event as MessageEvent;
  const eventSource = _MessageEventSourceGet ? _ReflectApply(_MessageEventSourceGet, msgEvent, []) : msgEvent.source;
  const eventOrigin = _MessageEventOriginGet ? (_ReflectApply(_MessageEventOriginGet, msgEvent, []) as string) : msgEvent.origin;
  const eventData = (_MessageEventDataGet ? _ReflectApply(_MessageEventDataGet, msgEvent, []) : msgEvent.data) as
    | { channel?: unknown; type?: string; id?: unknown; code?: unknown; fft?: unknown; level?: unknown; width?: unknown; height?: unknown; data?: unknown }
    | null
    | undefined;
  if (
    eventSource !== _parent ||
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
  if (data.type === "image") {
    receiveImage(data.width, data.height, data.data);
    return;
  }
  if (data.type === "code" && _isSafeInteger(data.id)) {
    if (typeof data.code !== "string" || data.code.length > 32000) {
      post({ type: "result", id: data.id, ok: false, error: "Use up to 32,000 characters of Hydra code." });
      return;
    }
    activeEvalId = data.id as number;
    try {
      evaluate(data.code);
      post({ type: "result", id: data.id, ok: true, resetRequired: needsFrameReset() || globalScrubCorrupted || undefined });
    } catch (error) {
      activeEvalId = null;
      // Tear down any timers, rAF loops, GPU outputs/sources, DOM mutations, Blob URLs, and
      // globals installed before the sketch threw so a failed evaluation leaves no live side effects.
      cleanupSketchState();
      scheduleInactiveMicrotaskSweep();
      post({
        type: "result",
        id: data.id,
        ok: false,
        error: error instanceof _Error ? error.message : _String(error),
        resetRequired: needsFrameReset() || globalScrubCorrupted || undefined,
      });
    }
  }
});

post({ type: "ready" });
