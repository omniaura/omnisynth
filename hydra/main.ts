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

const CHANNEL = "omnisynth-hydra";
// Capture primordials and disable WebRTC before untrusted Hydra sketches execute in this frame.
const _ObjectHasOwn = Object.hasOwn;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _Number = Number;
const _String = String;
const _isSafeInteger = Number.isSafeInteger;
const _isFinite = Number.isFinite;
const _isArray = Array.isArray;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathFloor = Math.floor;
const _Function = Function;
const _Proxy = Proxy;
const _ReflectApply = Reflect.apply;
const _ReflectConstruct = Reflect.construct;
const _StringToLowerCase = String.prototype.toLowerCase;
const _StringLastIndexOf = String.prototype.lastIndexOf;
const _StringSlice = String.prototype.slice;
const _SetHas = Set.prototype.has;
const MAX_HYDRA_DIM = 4096;
const capDim = (v: unknown, fallback: number) => {
  const n = typeof v === "number" && _isFinite(v) ? v : fallback;
  return _MathMax(1, _MathMin(MAX_HYDRA_DIM, _MathFloor(n)));
};
const capDimValue = (v: unknown, fallback: number) => capDim(_Number(v), fallback);

for (const blockedKey of [
  "RTCPeerConnection",
  "webkitRTCPeerConnection",
  "RTCSessionDescription",
  "RTCIceCandidate",
  "RTCIceGatherer",
  "Worker",
  "SharedWorker",
  "DOMParser",
]) {
  try {
    _ObjectDefineProperty(globalThis, blockedKey, { value: undefined, writable: false, configurable: false, enumerable: false });
  } catch {
    const desc = _ObjectGetOwnPropertyDescriptor(globalThis, blockedKey);
    if (!desc || desc.configurable || desc.get || desc.value !== undefined) {
      throw new Error(`Unable to disable ${blockedKey}; refusing to run untrusted Hydra code.`);
    }
  }
}

// Cap all native canvas bitmap sizing paths (direct setters, OffscreenCanvas, DOM attribute APIs,
// raw HTML injection, and child-frame creation) at the prototype level before Hydra or any sketch runs.
(() => {
  const BLOCKED_TAGS = new Set(["iframe", "frame", "object", "embed", "portal", "fencedframe"]);
  const isCanvasDimAttr = (name: string): boolean => {
    const lower = _ReflectApply(_StringToLowerCase, name, []);
    return lower === "width" || lower === "height";
  };
  const isBlockedTag = (name: string): boolean => {
    const lower = _ReflectApply(_StringToLowerCase, name, []);
    const colon = _ReflectApply(_StringLastIndexOf, lower, [":"]);
    const local = colon >= 0 ? _ReflectApply(_StringSlice, lower, [colon + 1]) : lower;
    return _ReflectApply(_SetHas, BLOCKED_TAGS, [local]);
  };
  const capDimensionAccessor = (proto: object | undefined, prop: "width" | "height") => {
    if (!proto) return undefined;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, prop);
    if (!desc?.get || !desc.set) return undefined;
    const origGet = desc.get;
    const origSet = desc.set;
    _ObjectDefineProperty(proto, prop, {
      configurable: false,
      enumerable: desc.enumerable ?? true,
      get(this: unknown) {
        return _ReflectApply(origGet, this, []);
      },
      set(this: unknown, value: unknown) {
        const current = _Number(_ReflectApply(origGet, this, []));
        _ReflectApply(origSet, this, [capDimValue(value, _isFinite(current) && current > 0 ? current : 1)]);
      },
    });
    return origGet;
  };
  const CanvasCtor = typeof HTMLCanvasElement !== "undefined" ? HTMLCanvasElement : undefined;
  const AttrCtor = typeof Attr !== "undefined" ? Attr : undefined;
  const origCanvasWidthGet = CanvasCtor ? capDimensionAccessor(CanvasCtor.prototype, "width") : undefined;
  if (CanvasCtor) {
    capDimensionAccessor(CanvasCtor.prototype, "height");
  }
  const isNativeCanvas = (value: unknown): boolean => {
    if (!origCanvasWidthGet || !value || typeof value !== "object") return false;
    try {
      _ReflectApply(origCanvasWidthGet, value, []);
      return true;
    } catch {
      return false;
    }
  };
  const NativeOffscreenCanvas = typeof OffscreenCanvas !== "undefined" ? OffscreenCanvas : undefined;
  if (NativeOffscreenCanvas) {
    capDimensionAccessor(NativeOffscreenCanvas.prototype, "width");
    capDimensionAccessor(NativeOffscreenCanvas.prototype, "height");
    const CappedOffscreenCanvas: typeof OffscreenCanvas = new _Proxy(NativeOffscreenCanvas, {
      construct(target, argArray, newTarget): OffscreenCanvas {
        const w = capDimValue(argArray[0], 1);
        const h = capDimValue(argArray[1], 1);
        return _ReflectConstruct(target, [w, h], newTarget === CappedOffscreenCanvas ? target : newTarget) as OffscreenCanvas;
      },
    });
    _ObjectDefineProperty(NativeOffscreenCanvas.prototype, "constructor", {
      value: CappedOffscreenCanvas,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    _ObjectDefineProperty(globalThis, "OffscreenCanvas", {
      value: CappedOffscreenCanvas,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
  const origAttrValueDesc = AttrCtor ? _ObjectGetOwnPropertyDescriptor(AttrCtor.prototype, "value") : undefined;
  const origAttrOwnerGet = AttrCtor ? _ObjectGetOwnPropertyDescriptor(AttrCtor.prototype, "ownerElement")?.get : undefined;
  const origAttrLocalNameGet = AttrCtor ? _ObjectGetOwnPropertyDescriptor(AttrCtor.prototype, "localName")?.get : undefined;
  const origAttrNsGet = AttrCtor ? _ObjectGetOwnPropertyDescriptor(AttrCtor.prototype, "namespaceURI")?.get : undefined;
  const readNativeAttrMeta = (value: unknown): { owner: unknown; localName: string; ns: string | null } | null => {
    if (!origAttrLocalNameGet || !origAttrOwnerGet || !origAttrNsGet || !value || typeof value !== "object") return null;
    try {
      const localName = _String(_ReflectApply(origAttrLocalNameGet, value, []));
      const owner = _ReflectApply(origAttrOwnerGet, value, []);
      const nsVal = _ReflectApply(origAttrNsGet, value, []);
      return { owner, localName, ns: nsVal == null ? null : _String(nsVal) };
    } catch {
      return null;
    }
  };
  const clampAttrIfCanvasDim = (attr: unknown) => {
    if (!origAttrValueDesc?.get || !origAttrValueDesc.set) return;
    const meta = readNativeAttrMeta(attr);
    if (meta && !meta.ns && isCanvasDimAttr(meta.localName)) {
      const cur = _ReflectApply(origAttrValueDesc.get, attr, []);
      _ReflectApply(origAttrValueDesc.set, attr, [_String(capDimValue(cur, 1))]);
    }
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
        throw new Error(`Setting ${prop} is disabled in the Hydra frame.`);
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
        throw new Error(`${label} is disabled in the Hydra frame.`);
      },
    });
  };
  if (typeof Element !== "undefined" && origCanvasWidthGet) {
    const elemProto = Element.prototype;
    const origSetAttr = elemProto.setAttribute;
    _ObjectDefineProperty(elemProto, "setAttribute", {
      configurable: false,
      writable: false,
      enumerable: true,
      value(this: Element, name: string, value: string) {
        const nameStr = _String(name);
        if (isNativeCanvas(this) && isCanvasDimAttr(nameStr)) {
          return _ReflectApply(origSetAttr, this, [nameStr, _String(capDimValue(value, 1))]);
        }
        return _ReflectApply(origSetAttr, this, [nameStr, value]);
      },
    });
    const origSetAttrNS = elemProto.setAttributeNS;
    _ObjectDefineProperty(elemProto, "setAttributeNS", {
      configurable: false,
      writable: false,
      enumerable: true,
      value(this: Element, ns: string | null, name: string, value: string) {
        const nsStr = ns == null ? null : _String(ns);
        const nameStr = _String(name);
        if (isNativeCanvas(this) && !nsStr && isCanvasDimAttr(nameStr)) {
          return _ReflectApply(origSetAttrNS, this, [nsStr, nameStr, _String(capDimValue(value, 1))]);
        }
        return _ReflectApply(origSetAttrNS, this, [nsStr, nameStr, value]);
      },
    });
    const origSetAttrNode = elemProto.setAttributeNode;
    _ObjectDefineProperty(elemProto, "setAttributeNode", {
      configurable: false,
      writable: false,
      enumerable: true,
      value(this: Element, attr: Attr) {
        if (isNativeCanvas(this)) clampAttrIfCanvasDim(attr);
        return _ReflectApply(origSetAttrNode, this, [attr]);
      },
    });
    const origSetAttrNodeNS = elemProto.setAttributeNodeNS;
    _ObjectDefineProperty(elemProto, "setAttributeNodeNS", {
      configurable: false,
      writable: false,
      enumerable: true,
      value(this: Element, attr: Attr) {
        if (isNativeCanvas(this)) clampAttrIfCanvasDim(attr);
        return _ReflectApply(origSetAttrNodeNS, this, [attr]);
      },
    });
    if (AttrCtor && origAttrValueDesc?.get && origAttrValueDesc.set) {
      const origGet = origAttrValueDesc.get;
      const origSet = origAttrValueDesc.set;
      _ObjectDefineProperty(AttrCtor.prototype, "value", {
        configurable: false,
        enumerable: origAttrValueDesc.enumerable ?? true,
        get(this: Attr) {
          return _ReflectApply(origGet, this, []);
        },
        set(this: Attr, value: string) {
          const meta = readNativeAttrMeta(this);
          if (meta && isNativeCanvas(meta.owner) && !meta.ns && isCanvasDimAttr(meta.localName)) {
            _ReflectApply(origSet, this, [_String(capDimValue(value, 1))]);
            return;
          }
          _ReflectApply(origSet, this, [value]);
        },
      });
    }
    if (typeof Node !== "undefined" && AttrCtor) {
      for (const prop of ["nodeValue", "textContent"] as const) {
        const desc = _ObjectGetOwnPropertyDescriptor(Node.prototype, prop);
        if (desc?.get && desc.set) {
          const origGet = desc.get;
          const origSet = desc.set;
          _ObjectDefineProperty(Node.prototype, prop, {
            configurable: false,
            enumerable: desc.enumerable ?? true,
            get(this: Node) {
              return _ReflectApply(origGet, this, []);
            },
            set(this: Node, value: string | null) {
              const meta = readNativeAttrMeta(this);
              if (meta && isNativeCanvas(meta.owner) && !meta.ns && isCanvasDimAttr(meta.localName)) {
                _ReflectApply(origSet, this, [_String(capDimValue(value, 1))]);
                return;
              }
              _ReflectApply(origSet, this, [value]);
            },
          });
        }
      }
    }
    if (typeof NamedNodeMap !== "undefined" && AttrCtor) {
      for (const method of ["setNamedItem", "setNamedItemNS"] as const) {
        const orig = NamedNodeMap.prototype[method];
        if (typeof orig === "function") {
          _ObjectDefineProperty(NamedNodeMap.prototype, method, {
            configurable: false,
            writable: false,
            enumerable: true,
            value(this: NamedNodeMap, attr: Attr) {
              clampAttrIfCanvasDim(attr);
              return _ReflectApply(orig, this, [attr]);
            },
          });
        }
      }
    }
    // Disable raw HTML parsing paths that could inject an oversized <canvas width="65535"> or <iframe>.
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
            throw new Error(`Creating <${tagStr}> elements is disabled in the Hydra frame.`);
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
            throw new Error(`Creating <${nameStr}> elements is disabled in the Hydra frame.`);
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
const post = (value: Record<string, unknown>) => parent.postMessage({ channel: CHANNEL, ...value }, replyOrigin);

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
const scope = new Proxy(Object.create(null) as Record<string, unknown>, {
  has: (_t, key) => typeof key === "string" && (_ObjectHasOwn(live, key) || _ObjectHasOwn(synth, key)) && !(key in globalThis),
  get: (_t, key) => {
    if (typeof key !== "string") return undefined;
    if (_ObjectHasOwn(live, key)) return live[key]();
    if (!_ObjectHasOwn(synth, key)) return undefined;
    const v = synth[key];
    return typeof v === "function" ? (v as (...args: unknown[]) => unknown).bind(synth) : v;
  },
});

function evaluate(code: string): void {
  // Clear outputs first so a stale chain never keeps rendering under (or instead of) the new sketch.
  try {
    synth.hush();
  } catch {
    /* nothing rendering yet */
  }
  if (!code.trim()) return;
  new _Function("scope", `with (scope) {\n${code}\n}`)(scope);
}

window.addEventListener("message", (event) => {
  if (event.source !== parent || !TRUSTED_PARENTS.has(event.origin) || event.data?.channel !== CHANNEL) return;
  if (DEV_PARENTS.has(event.origin)) replyOrigin = event.origin;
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
      post({ type: "result", id: data.id, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
});

post({ type: "ready" });
