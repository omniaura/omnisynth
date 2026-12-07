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
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _Number = Number;
const _String = String;
const _RangeError = RangeError;
const _isSafeInteger = Number.isSafeInteger;
const _isFinite = Number.isFinite;
const _isArray = Array.isArray;
const _ArrayBufferIsView = ArrayBuffer.isView;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathFloor = Math.floor;
const _MathAbs = Math.abs;
const _Function = Function;
const _Proxy = Proxy;
const _ReflectApply = Reflect.apply;
const _ReflectConstruct = Reflect.construct;
const _StringToLowerCase = String.prototype.toLowerCase;
const _StringLastIndexOf = String.prototype.lastIndexOf;
const _StringSlice = String.prototype.slice;
const _RegExpExec = RegExp.prototype.exec;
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

// Cap all native canvas/bitmap sizing paths (direct setters, OffscreenCanvas, ImageData, createImageBitmap,
// DOM attribute APIs, raw HTML injection, and child-frame creation) before Hydra or any sketch runs.
(() => {
  const BLOCKED_TAGS = new Set(["iframe", "frame", "object", "embed", "portal", "fencedframe"]);
  const NON_NEG_INT_RE = /^[ \t\n\f\r]*\+?([0-9]+)/;
  const isCanvasDimAttr = (name: string): boolean => {
    const lower = _ReflectApply(_StringToLowerCase, name, []);
    return lower === "width" || lower === "height";
  };
  const clampCanvasAttrValue = (name: string, value: unknown): string => {
    const raw = value == null ? "" : _String(value);
    const match = _ReflectApply(_RegExpExec, NON_NEG_INT_RE, [raw]);
    if (!match) {
      const lower = _ReflectApply(_StringToLowerCase, name, []);
      return lower === "height" ? "150" : "300";
    }
    const parsed = _Number(match[1]);
    return _String(_isFinite(parsed) ? _MathMin(MAX_HYDRA_DIM, parsed) : MAX_HYDRA_DIM);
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
  const origNodeTypeGet = typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "nodeType")?.get : undefined;
  const origElementLocalNameGet = typeof Element !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Element.prototype, "localName")?.get : undefined;
  const origCanvasWidthGet = CanvasCtor ? capDimensionAccessor(CanvasCtor.prototype, "width") : undefined;
  const origCanvasHeightGet = CanvasCtor ? capDimensionAccessor(CanvasCtor.prototype, "height") : undefined;
  const isNativeCanvas = (value: unknown): boolean => {
    if (!origCanvasWidthGet || !value || typeof value !== "object") return false;
    try {
      if (origElementLocalNameGet && _ReflectApply(origElementLocalNameGet, value, []) !== "canvas") return false;
      _ReflectApply(origCanvasWidthGet, value, []);
      return true;
    } catch {
      return false;
    }
  };
  const NativeOffscreenCanvas = typeof OffscreenCanvas !== "undefined" ? OffscreenCanvas : undefined;
  const origOffscreenWidthGet = NativeOffscreenCanvas ? capDimensionAccessor(NativeOffscreenCanvas.prototype, "width") : undefined;
  const origOffscreenHeightGet = NativeOffscreenCanvas ? capDimensionAccessor(NativeOffscreenCanvas.prototype, "height") : undefined;
  if (NativeOffscreenCanvas) {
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
  const typedArrayProto = _ObjectGetPrototypeOf(Uint8ClampedArray.prototype) as object | null;
  const origTypedArrayLenGet = typedArrayProto ? _ObjectGetOwnPropertyDescriptor(typedArrayProto, "length")?.get : undefined;
  const NativeImageData = typeof ImageData !== "undefined" ? ImageData : undefined;
  const origImageDataWidthGet = NativeImageData ? _ObjectGetOwnPropertyDescriptor(NativeImageData.prototype, "width")?.get : undefined;
  const origImageDataHeightGet = NativeImageData ? _ObjectGetOwnPropertyDescriptor(NativeImageData.prototype, "height")?.get : undefined;
  if (NativeImageData) {
    const CappedImageData: typeof ImageData = new _Proxy(NativeImageData, {
      construct(target, argArray, newTarget): ImageData {
        const nt = newTarget === CappedImageData ? target : newTarget;
        if (argArray.length < 2) {
          return _ReflectConstruct(target, argArray, nt) as ImageData;
        }
        if (_ArrayBufferIsView(argArray[0])) {
          const data = argArray[0];
          const rawSw = _Number(argArray[1]);
          const sw = _isFinite(rawSw) ? _MathFloor(rawSw) : rawSw;
          if (sw > MAX_HYDRA_DIM) {
            throw new _RangeError(`ImageData width must not exceed ${MAX_HYDRA_DIM}.`);
          }
          const hasSh = argArray.length >= 3 && argArray[2] !== undefined;
          if (hasSh) {
            const rawSh = _Number(argArray[2]);
            const sh = _isFinite(rawSh) ? _MathFloor(rawSh) : rawSh;
            if (sh > MAX_HYDRA_DIM) {
              throw new _RangeError(`ImageData height must not exceed ${MAX_HYDRA_DIM}.`);
            }
            const fwd = argArray.length >= 4 ? [data, sw, sh, argArray[3]] : [data, sw, sh];
            return _ReflectConstruct(target, fwd, nt) as ImageData;
          }
          if (_isFinite(sw) && sw >= 1 && origTypedArrayLenGet) {
            let len = 0;
            try {
              len = _Number(_ReflectApply(origTypedArrayLenGet, data, []));
            } catch {
              len = 0;
            }
            if (len / (4 * sw) > MAX_HYDRA_DIM) {
              throw new _RangeError(`ImageData height must not exceed ${MAX_HYDRA_DIM}.`);
            }
          }
          const fwd = argArray.length >= 4 ? [data, sw, undefined, argArray[3]] : [data, sw];
          return _ReflectConstruct(target, fwd, nt) as ImageData;
        }
        const sw = capDimValue(argArray[0], 1);
        const sh = capDimValue(argArray[1], 1);
        const fwd = argArray.length >= 3 ? [sw, sh, argArray[2]] : [sw, sh];
        return _ReflectConstruct(target, fwd, nt) as ImageData;
      },
    });
    _ObjectDefineProperty(NativeImageData.prototype, "constructor", {
      value: CappedImageData,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    _ObjectDefineProperty(globalThis, "ImageData", {
      value: CappedImageData,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
  const clampSignedSpan = (raw: unknown): number => {
    const n = _Number(raw);
    if (_isFinite(n) && _MathAbs(n) > MAX_HYDRA_DIM) {
      return n < 0 ? -MAX_HYDRA_DIM : MAX_HYDRA_DIM;
    }
    return n;
  };
  const capContextCreateImageData = (proto: object | undefined) => {
    if (!proto) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, "createImageData");
    if (!desc || typeof desc.value !== "function") return;
    const orig = desc.value as (...args: unknown[]) => ImageData;
    _ObjectDefineProperty(proto, "createImageData", {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value(this: unknown, ...args: unknown[]) {
        if (args.length >= 2) {
          const rawSw = _Number(args[0]);
          const rawSh = _Number(args[1]);
          if ((rawSw | 0) === 0 || (rawSh | 0) === 0) {
            const fwd = args.length >= 3 ? [rawSw, rawSh, args[2]] : [rawSw, rawSh];
            return _ReflectApply(orig, this, fwd);
          }
          const sw = capDim(_MathAbs(rawSw), 1);
          const sh = capDim(_MathAbs(rawSh), 1);
          const fwd = args.length >= 3 ? [sw, sh, args[2]] : [sw, sh];
          return _ReflectApply(orig, this, fwd);
        }
        return _ReflectApply(orig, this, args);
      },
    });
  };
  const capContextGetImageData = (proto: object | undefined) => {
    if (!proto) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, "getImageData");
    if (!desc || typeof desc.value !== "function") return;
    const orig = desc.value as (...args: unknown[]) => ImageData;
    _ObjectDefineProperty(proto, "getImageData", {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value(this: unknown, ...args: unknown[]) {
        if (args.length >= 4) {
          args[2] = clampSignedSpan(args[2]);
          args[3] = clampSignedSpan(args[3]);
        }
        return _ReflectApply(orig, this, args);
      },
    });
  };
  if (typeof CanvasRenderingContext2D !== "undefined") {
    capContextCreateImageData(CanvasRenderingContext2D.prototype);
    capContextGetImageData(CanvasRenderingContext2D.prototype);
  }
  if (typeof OffscreenCanvasRenderingContext2D !== "undefined") {
    capContextCreateImageData(OffscreenCanvasRenderingContext2D.prototype);
    capContextGetImageData(OffscreenCanvasRenderingContext2D.prototype);
  }
  const origCreateImageBitmap = typeof createImageBitmap === "function" ? createImageBitmap : undefined;
  if (origCreateImageBitmap) {
    const origImageBitmapWidthGet =
      typeof ImageBitmap !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ImageBitmap.prototype, "width")?.get : undefined;
    const origImageBitmapHeightGet =
      typeof ImageBitmap !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ImageBitmap.prototype, "height")?.get : undefined;
    const origImgNatWidthGet =
      typeof HTMLImageElement !== "undefined" ? _ObjectGetOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth")?.get : undefined;
    const origImgNatHeightGet =
      typeof HTMLImageElement !== "undefined" ? _ObjectGetOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalHeight")?.get : undefined;
    const origVideoWidthGet =
      typeof HTMLVideoElement !== "undefined" ? _ObjectGetOwnPropertyDescriptor(HTMLVideoElement.prototype, "videoWidth")?.get : undefined;
    const origVideoHeightGet =
      typeof HTMLVideoElement !== "undefined" ? _ObjectGetOwnPropertyDescriptor(HTMLVideoElement.prototype, "videoHeight")?.get : undefined;
    const readDimPair = (
      source: unknown,
      getW: (() => unknown) | undefined,
      getH: (() => unknown) | undefined,
    ): [number, number] | null => {
      if (!getW || !getH || !source || typeof source !== "object") return null;
      try {
        const w = _Number(_ReflectApply(getW, source, []));
        const h = _Number(_ReflectApply(getH, source, []));
        return _isFinite(w) && _isFinite(h) && w > 0 && h > 0 ? [w, h] : null;
      } catch {
        return null;
      }
    };
    const readBitmapSourceDims = (source: unknown): [number, number] | null =>
      readDimPair(source, origCanvasWidthGet, origCanvasHeightGet) ??
      readDimPair(source, origOffscreenWidthGet, origOffscreenHeightGet) ??
      readDimPair(source, origImageDataWidthGet, origImageDataHeightGet) ??
      readDimPair(source, origImageBitmapWidthGet, origImageBitmapHeightGet) ??
      readDimPair(source, origImgNatWidthGet, origImgNatHeightGet) ??
      readDimPair(source, origVideoWidthGet, origVideoHeightGet);
    const sanitizeBitmapOptions = (rawOpts: unknown, srcDims: [number, number] | null): ImageBitmapOptions | undefined => {
      if (rawOpts == null || typeof rawOpts !== "object") return rawOpts as undefined;
      const opts = rawOpts as Record<string, unknown>;
      const clean = _ObjectCreate(null) as Record<string, unknown>;
      if (opts.imageOrientation !== undefined) clean.imageOrientation = opts.imageOrientation;
      if (opts.premultiplyAlpha !== undefined) clean.premultiplyAlpha = opts.premultiplyAlpha;
      if (opts.colorSpaceConversion !== undefined) clean.colorSpaceConversion = opts.colorSpaceConversion;
      if (opts.resizeQuality !== undefined) clean.resizeQuality = opts.resizeQuality;
      const rawW = opts.resizeWidth;
      const rawH = opts.resizeHeight;
      const hasW = rawW !== undefined;
      const hasH = rawH !== undefined;
      let resizeW = hasW ? capDimValue(rawW, 1) : undefined;
      let resizeH = hasH ? capDimValue(rawH, 1) : undefined;
      if (srcDims && hasW !== hasH) {
        const [srcW, srcH] = srcDims;
        if (resizeW !== undefined) {
          const estH = (resizeW * srcH) / srcW;
          if (estH > MAX_HYDRA_DIM) {
            resizeH = MAX_HYDRA_DIM;
            resizeW = capDim((MAX_HYDRA_DIM * srcW) / srcH, 1);
          }
        } else if (resizeH !== undefined) {
          const estW = (resizeH * srcW) / srcH;
          if (estW > MAX_HYDRA_DIM) {
            resizeW = MAX_HYDRA_DIM;
            resizeH = capDim((MAX_HYDRA_DIM * srcH) / srcW, 1);
          }
        }
      } else if (!srcDims && hasW !== hasH) {
        throw new _RangeError("createImageBitmap resize requires both resizeWidth and resizeHeight when source dimensions are unavailable.");
      }
      if (resizeW !== undefined) clean.resizeWidth = resizeW;
      if (resizeH !== undefined) clean.resizeHeight = resizeH;
      return clean as ImageBitmapOptions;
    };
    const cappedCreateImageBitmap = function (this: unknown, ...args: unknown[]) {
      if (args.length >= 5) {
        const image = args[0];
        const sx = _Number(args[1]);
        const sy = _Number(args[2]);
        const sw = clampSignedSpan(args[3]);
        const sh = clampSignedSpan(args[4]);
        const cropDims: [number, number] | null =
          _isFinite(sw) && _isFinite(sh) && sw !== 0 && sh !== 0 ? [_MathAbs(sw), _MathAbs(sh)] : null;
        if (args.length >= 6 && args[5] !== undefined) {
          return _ReflectApply(origCreateImageBitmap, this, [image, sx, sy, sw, sh, sanitizeBitmapOptions(args[5], cropDims)]);
        }
        return _ReflectApply(origCreateImageBitmap, this, [image, sx, sy, sw, sh]);
      }
      if (args.length === 2 && args[1] !== undefined) {
        const image = args[0];
        const srcDims = readBitmapSourceDims(image);
        const bitmapOptions = sanitizeBitmapOptions(args[1], srcDims);
        const hasResize = bitmapOptions?.resizeWidth !== undefined || bitmapOptions?.resizeHeight !== undefined;
        if (srcDims) {
          if ((srcDims[0] > MAX_HYDRA_DIM || srcDims[1] > MAX_HYDRA_DIM) && !hasResize) {
            throw new _RangeError(`createImageBitmap source must not exceed ${MAX_HYDRA_DIM}.`);
          }
        } else if (image && typeof image === "object" && !hasResize) {
          throw new _RangeError("createImageBitmap requires explicit resizeWidth and resizeHeight when source dimensions are unavailable.");
        }
        return _ReflectApply(origCreateImageBitmap, this, [image, bitmapOptions]);
      }
      if (args.length === 1 || (args.length === 2 && args[1] === undefined)) {
        const image = args[0];
        const srcDims = readBitmapSourceDims(image);
        if (srcDims) {
          if (srcDims[0] > MAX_HYDRA_DIM || srcDims[1] > MAX_HYDRA_DIM) {
            throw new _RangeError(`createImageBitmap source must not exceed ${MAX_HYDRA_DIM}.`);
          }
        } else if (image && typeof image === "object") {
          throw new _RangeError("createImageBitmap requires explicit resizeWidth and resizeHeight when source dimensions are unavailable.");
        }
      }
      return _ReflectApply(origCreateImageBitmap, this, args);
    };
    _ObjectDefineProperty(globalThis, "createImageBitmap", {
      value: cappedCreateImageBitmap,
      writable: false,
      configurable: false,
      enumerable: true,
    });
    if (typeof Window !== "undefined" && _ObjectGetOwnPropertyDescriptor(Window.prototype, "createImageBitmap")) {
      _ObjectDefineProperty(Window.prototype, "createImageBitmap", {
        value: cappedCreateImageBitmap,
        writable: false,
        configurable: false,
        enumerable: true,
      });
    }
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
      _ReflectApply(origAttrValueDesc.set, attr, [clampCanvasAttrValue(meta.localName, cur)]);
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
          return _ReflectApply(origSetAttr, this, [nameStr, clampCanvasAttrValue(nameStr, value)]);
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
          return _ReflectApply(origSetAttrNS, this, [nsStr, nameStr, clampCanvasAttrValue(nameStr, value)]);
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
            _ReflectApply(origSet, this, [clampCanvasAttrValue(meta.localName, value)]);
            return;
          }
          _ReflectApply(origSet, this, [value]);
        },
      });
    }
    if (typeof Node !== "undefined" && AttrCtor && origNodeTypeGet) {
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
              let nodeType: unknown;
              try {
                nodeType = _ReflectApply(origNodeTypeGet, this, []);
              } catch {
                nodeType = -1;
              }
              if (nodeType === 2) {
                const meta = readNativeAttrMeta(this);
                if (meta && isNativeCanvas(meta.owner) && !meta.ns && isCanvasDimAttr(meta.localName)) {
                  _ReflectApply(origSet, this, [clampCanvasAttrValue(meta.localName, value)]);
                  return;
                }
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
