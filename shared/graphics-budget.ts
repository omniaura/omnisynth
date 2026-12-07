/**
 * Primordial-safe graphics and WebGL GPU allocation caps shared across all
 * untrusted script frames (`hydra/main.ts`, `strudel/main.ts`, and
 * `cli/render-page/main.ts`).
 *
 * Caps:
 * - Single-surface dimensions (`<= 4096` for 2D canvases, OffscreenCanvas, ImageData,
 *   ImageBitmap, WebGL 2D textures/renderbuffers; `<= 64` for 3D depth; `<= 8` MSAA).
 * - Cumulative live 2D graphics surface memory (`768 MiB` across live canvases,
 *   OffscreenCanvases, ImageDatas, and ImageBitmaps; released on resize/close/GC).
 * - Per-object (`64 MiB` texture/renderbuffer, `32 MiB` buffer) and cumulative live
 *   WebGL GPU memory (`768 MiB`; keyed per native handle so resizing replaces rather
 *   than double-counts, and released immediately on delete or GC).
 */

export const MAX_SURFACE_DIM = 4096;
export const MAX_WEBGL_3D_DEPTH = 64;
export const MAX_WEBGL_MSAA_SAMPLES = 8;
export const MAX_WEBGL_MIP_LEVELS = 13;
export const MAX_WEBGL_SINGLE_ALLOC_BYTES = 64 * 1024 * 1024;
export const MAX_WEBGL_BUFFER_BYTES = 32 * 1024 * 1024;
export const MAX_LIVE_GRAPHICS_BYTES = 768 * 1024 * 1024;
export const MAX_LIVE_WEBGL_BYTES = 768 * 1024 * 1024;

// Capture primordials at module load before any untrusted script executes.
const _Number = Number;
const _String = String;
const _RangeError = RangeError;
const _isFinite = Number.isFinite;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathFloor = Math.floor;
const _MathCeil = Math.ceil;
const _MathTrunc = Math.trunc;
const _MathAbs = Math.abs;
const _ArrayBufferIsView = ArrayBuffer.isView;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _Proxy = Proxy;
const _ReflectApply = Reflect.apply;
const _ReflectConstruct = Reflect.construct;
const _StringToLowerCase = String.prototype.toLowerCase;
const _RegExpExec = RegExp.prototype.exec;
const _PromiseThen = Promise.prototype.then;
const _Map = Map;
const _MapGet = Map.prototype.get;
const _MapSet = Map.prototype.set;
const _MapDelete = Map.prototype.delete;
const _MapEntries = Map.prototype.entries;
const _MapValues = Map.prototype.values;
const _Set = Set;
const _SetAdd = Set.prototype.add;
const _SetDelete = Set.prototype.delete;
const _SetValues = Set.prototype.values;
const _WeakMap = WeakMap;
const _WeakMapGet = WeakMap.prototype.get;
const _WeakMapSet = WeakMap.prototype.set;
const _WeakMapDelete = WeakMap.prototype.delete;
const _WeakSet = WeakSet;
const _WeakSetAdd = WeakSet.prototype.add;
const _WeakSetHas = WeakSet.prototype.has;
const _WeakRef = typeof WeakRef === "function" ? WeakRef : null;
const _WeakRefDeref = _WeakRef ? _ObjectGetOwnPropertyDescriptor(_WeakRef.prototype, "deref")?.value : undefined;
const _FinalizationRegistry = typeof FinalizationRegistry === "function" ? FinalizationRegistry : null;
const _frRegister = _FinalizationRegistry ? _FinalizationRegistry.prototype.register : null;
const _frUnregister = _FinalizationRegistry ? _FinalizationRegistry.prototype.unregister : null;
const _abByteLengthGet =
  typeof ArrayBuffer !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")?.get : undefined;
const _sabByteLengthGet =
  typeof SharedArrayBuffer !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(SharedArrayBuffer.prototype, "byteLength")?.get
    : undefined;
const _typedArrayProto = typeof Uint8Array !== "undefined" ? (_ObjectGetPrototypeOf(Uint8Array.prototype) as object | null) : null;
const _typedArrayByteLengthGet = _typedArrayProto
  ? _ObjectGetOwnPropertyDescriptor(_typedArrayProto, "byteLength")?.get
  : undefined;
const _typedArrayLenGet = _typedArrayProto ? _ObjectGetOwnPropertyDescriptor(_typedArrayProto, "length")?.get : undefined;
const _dataViewByteLengthGet =
  typeof DataView !== "undefined" ? _ObjectGetOwnPropertyDescriptor(DataView.prototype, "byteLength")?.get : undefined;

export interface GraphicsFinalizationRegistryLike {
  register(target: object, heldValue: number, unregisterToken?: object): void;
  unregister?(unregisterToken: object): boolean;
}

export interface LiveByteBudget {
  readonly maxBytes: number;
  liveBytes(): number;
  reserve(bytes: number, label: string): () => void;
  commit(target: object, bytes: number, rollback: () => void): object | null;
  prepareObjectUpdate(target: object, newBytes: number, label: string): { commit: () => void; rollback: () => void };
  releaseObject(target: object): void;
  objectBytes(target: object): number;
}

/**
 * Cumulative live byte budget backed by `FinalizationRegistry`, supporting both
 * immutable allocations (`reserve` + `commit`) and mutable objects whose size
 * changes in place (`prepareObjectUpdate` + `releaseObject`).
 */
export function createByteBudget(opts: {
  maxBytes: number;
  unit?: string;
  createRegistry?: (cleanup: (heldValue: number) => void) => GraphicsFinalizationRegistryLike | null;
}): LiveByteBudget {
  const maxBytes = opts.maxBytes;
  const unit = opts.unit ?? "bytes";
  let live = 0;

  type ObjRecord = { bytes: number; token: object };
  const records = new _WeakMap<object, ObjRecord>();

  const onFinalize = (held: number) => {
    live = _MathMax(0, live - held);
  };
  const customRegistry = opts.createRegistry ? opts.createRegistry(onFinalize) : undefined;
  const nativeRegistry =
    customRegistry === undefined && _FinalizationRegistry ? new _FinalizationRegistry<number>(onFinalize) : null;

  const registerObj = (target: object, bytes: number, token: object): boolean => {
    if (customRegistry) {
      customRegistry.register(target, bytes, token);
      return true;
    }
    if (nativeRegistry && _frRegister) {
      _ReflectApply(_frRegister, nativeRegistry, [target, bytes, token]);
      return true;
    }
    return false;
  };

  const unregisterToken = (token: object): void => {
    if (customRegistry?.unregister) {
      customRegistry.unregister(token);
      return;
    }
    if (nativeRegistry && _frUnregister) {
      _ReflectApply(_frUnregister, nativeRegistry, [token]);
    }
  };

  const setRecord = (target: object, newBytes: number): boolean => {
    const existing = _ReflectApply(_WeakMapGet, records, [target]) as ObjRecord | undefined;
    if (existing) {
      unregisterToken(existing.token);
    }
    if (newBytes <= 0) {
      if (existing) _ReflectApply(_WeakMapDelete, records, [target]);
      return true;
    }
    const token = _ObjectCreate(null) as object;
    try {
      if (registerObj(target, newBytes, token)) {
        _ReflectApply(_WeakMapSet, records, [target, { bytes: newBytes, token }]);
        return true;
      }
    } catch {
      /* ignore registration error */
    }
    if (existing) _ReflectApply(_WeakMapDelete, records, [target]);
    return false;
  };

  return {
    maxBytes,
    liveBytes: () => live,
    reserve(bytes: number, label: string): () => void {
      if (!_isFinite(bytes) || bytes < 0) {
        throw new _RangeError(`${label} exceeds maximum budget (${maxBytes} ${unit}).`);
      }
      if (bytes === 0) return () => {};
      if (bytes > maxBytes || live + bytes > maxBytes) {
        throw new _RangeError(`${label} exceeds maximum budget (${maxBytes} ${unit}).`);
      }
      live += bytes;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        live = _MathMax(0, live - bytes);
      };
    },
    commit(target: object, bytes: number, rollback: () => void): object | null {
      if (bytes <= 0) {
        rollback();
        return null;
      }
      if (!setRecord(target, bytes)) {
        rollback();
        return null;
      }
      const rec = _ReflectApply(_WeakMapGet, records, [target]) as ObjRecord | undefined;
      return rec?.token ?? null;
    },
    prepareObjectUpdate(target: object, newBytes: number, label: string): { commit: () => void; rollback: () => void } {
      if (!_isFinite(newBytes) || newBytes < 0) {
        throw new _RangeError(`${label} exceeds maximum budget (${maxBytes} ${unit}).`);
      }
      const existing = _ReflectApply(_WeakMapGet, records, [target]) as ObjRecord | undefined;
      const prevBytes = existing ? existing.bytes : 0;
      const delta = newBytes - prevBytes;
      if (delta > 0 && (newBytes > maxBytes || live + delta > maxBytes)) {
        throw new _RangeError(`${label} exceeds maximum budget (${maxBytes} ${unit}).`);
      }
      // Reserve positive delta upfront before the native allocation runs.
      let reservedDelta = 0;
      if (delta > 0) {
        live += delta;
        reservedDelta = delta;
      }
      let settled = false;
      return {
        commit() {
          if (settled) return;
          settled = true;
          if (delta < 0) {
            live = _MathMax(0, live + delta);
          }
          if (!setRecord(target, newBytes) && newBytes > 0) {
            // Environment lacks FinalizationRegistry: avoid leaking the live counter.
            live = _MathMax(0, live - newBytes);
          }
        },
        rollback() {
          if (settled) return;
          settled = true;
          if (reservedDelta > 0) {
            live = _MathMax(0, live - reservedDelta);
          }
        },
      };
    },
    releaseObject(target: object): void {
      const existing = _ReflectApply(_WeakMapGet, records, [target]) as ObjRecord | undefined;
      if (!existing) return;
      unregisterToken(existing.token);
      live = _MathMax(0, live - existing.bytes);
      _ReflectApply(_WeakMapDelete, records, [target]);
    },
    objectBytes(target: object): number {
      const existing = _ReflectApply(_WeakMapGet, records, [target]) as ObjRecord | undefined;
      return existing ? existing.bytes : 0;
    },
  };
}

/**
 * Conservative VRAM bytes-per-pixel upper bound for WebGL1/WebGL2 texture and
 * renderbuffer formats. Unrecognized formats fail safe to 16 bytes/pixel.
 */
export function webglBytesPerPixel(internalformat: number, format?: number, type?: number): number {
  switch (internalformat) {
    // 1-byte formats
    case 0x1906: // ALPHA
    case 0x1909: // LUMINANCE
    case 0x1903: // RED
    case 0x8229: // R8
    case 0x8f94: // R8_SNORM
    case 0x8231: // R8I
    case 0x8232: // R8UI
    case 0x8d48: // STENCIL_INDEX8
      return 1;
    // 2-byte formats
    case 0x190a: // LUMINANCE_ALPHA
    case 0x8227: // RG
    case 0x822b: // RG8
    case 0x8f95: // RG8_SNORM
    case 0x8237: // RG8I
    case 0x8238: // RG8UI
    case 0x822d: // R16F
    case 0x8233: // R16I
    case 0x8234: // R16UI
    case 0x8056: // RGBA4
    case 0x8057: // RGB5_A1
    case 0x8d62: // RGB565
    case 0x81a5: // DEPTH_COMPONENT16
      return 2;
    // 4-byte formats (including RGB8 padded to 4 bytes on GPUs)
    case 0x8051: // RGB8
    case 0x8f96: // RGB8_SNORM
    case 0x8c41: // SRGB8
    case 0x8d8f: // RGB8I
    case 0x8d7d: // RGB8UI
    case 0x8058: // RGBA8
    case 0x8f97: // RGBA8_SNORM
    case 0x8c43: // SRGB8_ALPHA8
    case 0x8d8e: // RGBA8I
    case 0x8d7c: // RGBA8UI
    case 0x8059: // RGB10_A2
    case 0x906f: // RGB10_A2UI
    case 0x8c3a: // R11F_G11F_B10F
    case 0x8c3d: // RGB9_E5
    case 0x822e: // R32F
    case 0x8235: // R32I
    case 0x8236: // R32UI
    case 0x822f: // RG16F
    case 0x8239: // RG16I
    case 0x823a: // RG16UI
    case 0x81a6: // DEPTH_COMPONENT24
    case 0x8cac: // DEPTH_COMPONENT32F
    case 0x88f0: // DEPTH24_STENCIL8
    case 0x1902: // DEPTH_COMPONENT
    case 0x84f9: // DEPTH_STENCIL
      return 4;
    // 8-byte formats
    case 0x8230: // RG32F
    case 0x823b: // RG32I
    case 0x823c: // RG32UI
    case 0x881a: // RGBA16F
    case 0x8d88: // RGBA16I
    case 0x8d76: // RGBA16UI
    case 0x881b: // RGB16F (drivers commonly pad to 8 bytes)
    case 0x8d89: // RGB16I
    case 0x8d77: // RGB16UI
    case 0x8cad: // DEPTH32F_STENCIL8
      return 8;
    // 16-byte formats
    case 0x8814: // RGBA32F
    case 0x8d82: // RGBA32I
    case 0x8d70: // RGBA32UI
    case 0x8815: // RGB32F (padded to 16 bytes on many GPUs)
    case 0x8d83: // RGB32I
    case 0x8d71: // RGB32UI
      return 16;
    // Unsized WebGL1 internalformats (`RGB` / `RGBA`): depend on `type`.
    case 0x1907: // RGB
    case 0x1908: // RGBA
    case 0x8c40: // SRGB_EXT
    case 0x8c42: // SRGB_ALPHA_EXT
      if (type === 0x1406 /* FLOAT */ || type === 0x1405 /* UNSIGNED_INT */ || type === 0x1404 /* INT */) {
        return 16;
      }
      if (type === 0x140b /* HALF_FLOAT */ || type === 0x8d61 /* HALF_FLOAT_OES */ || type === 0x1403 /* UNSIGNED_SHORT */) {
        return 8;
      }
      return 4;
    default:
      if (format === 0x1908 /* RGBA */ && type === 0x1401 /* UNSIGNED_BYTE */) return 4;
      return 16;
  }
}

/** Estimate total VRAM bytes across `levels` mip levels of a 2D or 3D texture. */
export function estimateWebglMipChainBytes(
  width: number,
  height: number,
  depth: number,
  levels: number,
  bpp: number,
): number {
  const safeLevels = _MathMax(1, _MathMin(MAX_WEBGL_MIP_LEVELS, _MathFloor(levels)));
  let total = 0;
  let w = _MathMax(1, _MathFloor(width));
  let h = _MathMax(1, _MathFloor(height));
  let d = _MathMax(1, _MathFloor(depth));
  for (let i = 0; i < safeLevels; i++) {
    total += w * h * d * bpp;
    if (w === 1 && h === 1 && d === 1) break;
    w = _MathMax(1, w >> 1);
    h = _MathMax(1, h >> 1);
    d = _MathMax(1, d >> 1);
  }
  return total;
}

function isNativeBufferSource(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (_ArrayBufferIsView(value)) return true;
  if (_abByteLengthGet) {
    try {
      _ReflectApply(_abByteLengthGet, value, []);
      return true;
    } catch {
      /* not an ArrayBuffer */
    }
  }
  if (_sabByteLengthGet) {
    try {
      _ReflectApply(_sabByteLengthGet, value, []);
      return true;
    } catch {
      /* not a SharedArrayBuffer */
    }
  }
  return false;
}

function bufferSourceByteLength(value: unknown): number {
  if (!value || typeof value !== "object") return 0;
  if (_ArrayBufferIsView(value)) {
    if (_typedArrayByteLengthGet) {
      try {
        return _Number(_ReflectApply(_typedArrayByteLengthGet, value, []));
      } catch {
        /* try DataView */
      }
    }
    if (_dataViewByteLengthGet) {
      try {
        return _Number(_ReflectApply(_dataViewByteLengthGet, value, []));
      } catch {
        return 0;
      }
    }
    return 0;
  }
  if (_abByteLengthGet) {
    try {
      return _Number(_ReflectApply(_abByteLengthGet, value, []));
    } catch {
      /* try SharedArrayBuffer */
    }
  }
  if (_sabByteLengthGet) {
    try {
      return _Number(_ReflectApply(_sabByteLengthGet, value, []));
    } catch {
      return 0;
    }
  }
  return 0;
}

function bufferBindingForTarget(target: number): number | null {
  switch (target) {
    case 0x8892: // ARRAY_BUFFER
      return 0x8894;
    case 0x8893: // ELEMENT_ARRAY_BUFFER
      return 0x8895;
    case 0x8f36: // COPY_READ_BUFFER
      return 0x8f36;
    case 0x8f37: // COPY_WRITE_BUFFER
      return 0x8f37;
    case 0x88eb: // PIXEL_PACK_BUFFER
      return 0x88ed;
    case 0x88ec: // PIXEL_UNPACK_BUFFER
      return 0x88ef;
    case 0x8c8e: // TRANSFORM_FEEDBACK_BUFFER
      return 0x8c8f;
    case 0x8a11: // UNIFORM_BUFFER
      return 0x8a28;
    default:
      return null;
  }
}

function textureBindingForTarget(target: number): number | null {
  if (target === 0x0de1) return 0x8069; // TEXTURE_2D -> TEXTURE_BINDING_2D
  if (target === 0x8513 || (target >= 0x8515 && target <= 0x851a)) return 0x8514; // CUBE_MAP
  if (target === 0x806f) return 0x806a; // TEXTURE_3D -> TEXTURE_BINDING_3D
  if (target === 0x8c1a) return 0x8c1d; // TEXTURE_2D_ARRAY -> TEXTURE_BINDING_2D_ARRAY
  return null;
}

export interface InstallGraphicsGuardOptions {
  maxDim?: number;
  maxLiveGraphicsBytes?: number;
  maxLiveWebglBytes?: number;
}

export interface GraphicsGuardBudgets {
  graphics: LiveByteBudget;
  webgl: LiveByteBudget;
}

/**
 * Install primordial-safe, non-configurable dimension and cumulative memory
 * guards across 2D canvas/bitmap surfaces and WebGL1/2 GPU allocations.
 */
export function installGraphicsAllocationGuards(opts: InstallGraphicsGuardOptions = {}): GraphicsGuardBudgets {
  const maxDim = opts.maxDim ?? MAX_SURFACE_DIM;
  const graphicsBudget = createByteBudget({ maxBytes: opts.maxLiveGraphicsBytes ?? MAX_LIVE_GRAPHICS_BYTES });
  const webglBudget = createByteBudget({ maxBytes: opts.maxLiveWebglBytes ?? MAX_LIVE_WEBGL_BYTES });

  const capDim = (v: unknown, fallback: number): number => {
    const n = typeof v === "number" && _isFinite(v) ? v : fallback;
    return _MathMax(1, _MathMin(maxDim, _MathFloor(n)));
  };
  const capDimValue = (v: unknown, fallback: number): number => capDim(_Number(v), fallback);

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
    return _String(_isFinite(parsed) ? _MathMin(maxDim, parsed) : maxDim);
  };
  const clampSignedSpan = (raw: unknown): number => {
    const n = _Number(raw);
    if (_isFinite(n) && _MathAbs(n) > maxDim) {
      return n < 0 ? -maxDim : maxDim;
    }
    return n;
  };

  // --- HTMLCanvasElement & OffscreenCanvas dimension + live byte caps ---

  const CanvasCtor = typeof HTMLCanvasElement !== "undefined" ? HTMLCanvasElement : undefined;
  const AttrCtor = typeof Attr !== "undefined" ? Attr : undefined;
  const origNodeTypeGet =
    typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "nodeType")?.get : undefined;
  const origElementLocalNameGet =
    typeof Element !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Element.prototype, "localName")?.get : undefined;

  const origCanvasWidthDesc = CanvasCtor ? _ObjectGetOwnPropertyDescriptor(CanvasCtor.prototype, "width") : undefined;
  const origCanvasHeightDesc = CanvasCtor ? _ObjectGetOwnPropertyDescriptor(CanvasCtor.prototype, "height") : undefined;
  const origCanvasWidthGet = origCanvasWidthDesc?.get;
  const origCanvasHeightGet = origCanvasHeightDesc?.get;
  const transferredCanvases = new _WeakSet<object>();

  const capCanvasDimensionAccessor = (
    proto: object | undefined,
    prop: "width" | "height",
    otherGet: (() => unknown) | undefined,
    label: string,
  ) => {
    if (!proto) return undefined;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, prop);
    if (!desc?.get || !desc.set || desc.configurable === false) return desc?.get;
    const origGet = desc.get;
    const origSet = desc.set;
    _ObjectDefineProperty(proto, prop, {
      configurable: false,
      enumerable: desc.enumerable ?? true,
      get(this: unknown) {
        return _ReflectApply(origGet, this, []);
      },
      set(this: object, value: unknown) {
        const current = _Number(_ReflectApply(origGet, this, []));
        const clamped = capDimValue(value, _isFinite(current) && current > 0 ? current : 1);
        if (_ReflectApply(_WeakSetHas, transferredCanvases, [this])) {
          // Backing store ownership transferred to OffscreenCanvas; native setter throws InvalidStateError.
          _ReflectApply(origSet, this, [clamped]);
          return;
        }
        const otherRaw = otherGet ? _Number(_ReflectApply(otherGet, this, [])) : 1;
        const other = _isFinite(otherRaw) && otherRaw > 0 ? otherRaw : 1;
        const bytes = clamped * other * 4;
        const update = graphicsBudget.prepareObjectUpdate(this, bytes, label);
        try {
          _ReflectApply(origSet, this, [clamped]);
          update.commit();
        } catch (err) {
          update.rollback();
          throw err;
        }
      },
    });
    return origGet;
  };

  if (CanvasCtor) {
    capCanvasDimensionAccessor(CanvasCtor.prototype, "width", origCanvasHeightGet, "HTMLCanvasElement");
    capCanvasDimensionAccessor(CanvasCtor.prototype, "height", origCanvasWidthGet, "HTMLCanvasElement");
    const gcDesc = _ObjectGetOwnPropertyDescriptor(CanvasCtor.prototype, "getContext");
    if (gcDesc && typeof gcDesc.value === "function" && gcDesc.configurable !== false && origCanvasWidthGet && origCanvasHeightGet) {
      const origGetContext = gcDesc.value as (...args: unknown[]) => unknown;
      _ObjectDefineProperty(CanvasCtor.prototype, "getContext", {
        configurable: false,
        writable: false,
        enumerable: gcDesc.enumerable ?? true,
        value(this: HTMLCanvasElement, ...args: unknown[]) {
          const curW = _Number(_ReflectApply(origCanvasWidthGet, this, []));
          const curH = _Number(_ReflectApply(origCanvasHeightGet, this, []));
          const bytes = _isFinite(curW) && _isFinite(curH) && curW > 0 && curH > 0 ? curW * curH * 4 : 0;
          const update = graphicsBudget.prepareObjectUpdate(this, bytes, "HTMLCanvasElement");
          try {
            const ctx = _ReflectApply(origGetContext, this, args);
            if (ctx) update.commit();
            else update.rollback();
            return ctx;
          } catch (err) {
            update.rollback();
            throw err;
          }
        },
      });
    }
    const tctoDesc = _ObjectGetOwnPropertyDescriptor(CanvasCtor.prototype, "transferControlToOffscreen");
    if (
      tctoDesc &&
      typeof tctoDesc.value === "function" &&
      tctoDesc.configurable !== false &&
      origCanvasWidthGet &&
      origCanvasHeightGet
    ) {
      const origTransferControl = tctoDesc.value as () => OffscreenCanvas;
      _ObjectDefineProperty(CanvasCtor.prototype, "transferControlToOffscreen", {
        configurable: false,
        writable: false,
        enumerable: tctoDesc.enumerable ?? true,
        value(this: HTMLCanvasElement) {
          const curW = _Number(_ReflectApply(origCanvasWidthGet, this, []));
          const curH = _Number(_ReflectApply(origCanvasHeightGet, this, []));
          const bytes = _isFinite(curW) && _isFinite(curH) && curW > 0 && curH > 0 ? curW * curH * 4 : 0;
          const prevBytes = graphicsBudget.objectBytes(this);
          const extra = _MathMax(0, bytes - prevBytes);
          const rollbackExtra = graphicsBudget.reserve(extra, "transferControlToOffscreen");
          try {
            const oc = _ReflectApply(origTransferControl, this, []) as OffscreenCanvas;
            // Per HTML Canvas spec, transferControlToOffscreen moves backing-store ownership and
            // resizing exclusively to the returned OffscreenCanvas (subsequent HTMLCanvasElement
            // width/height resizes throw InvalidStateError). Move accounting onto `oc` so resizes
            // on `oc` replace this single reservation and shrinking/GC of `oc` releases it cleanly.
            _ReflectApply(_WeakSetAdd, transferredCanvases, [this]);
            graphicsBudget.releaseObject(this);
            rollbackExtra();
            if (oc && typeof oc === "object" && bytes > 0) {
              const ocRollback = graphicsBudget.reserve(bytes, "transferControlToOffscreen");
              graphicsBudget.commit(oc, bytes, ocRollback);
            }
            return oc;
          } catch (err) {
            rollbackExtra();
            throw err;
          }
        },
      });
    }
  }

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

  const prepareCanvasAttrBudget = (canvas: object, attrName: string, clampedStr: string) => {
    if (!origCanvasWidthGet || !origCanvasHeightGet || _ReflectApply(_WeakSetHas, transferredCanvases, [canvas])) {
      return { commit() {}, rollback() {} };
    }
    const lower = _ReflectApply(_StringToLowerCase, attrName, []);
    const nextDim = _Number(clampedStr);
    const curW = _Number(_ReflectApply(origCanvasWidthGet, canvas, []));
    const curH = _Number(_ReflectApply(origCanvasHeightGet, canvas, []));
    const w = lower === "width" ? (_isFinite(nextDim) ? nextDim : 300) : _isFinite(curW) ? curW : 300;
    const h = lower === "height" ? (_isFinite(nextDim) ? nextDim : 150) : _isFinite(curH) ? curH : 150;
    return graphicsBudget.prepareObjectUpdate(canvas, _MathMax(0, w * h * 4), "HTMLCanvasElement");
  };

  const NativeOffscreenCanvas = typeof OffscreenCanvas !== "undefined" ? OffscreenCanvas : undefined;
  const origOffscreenWidthDesc = NativeOffscreenCanvas
    ? _ObjectGetOwnPropertyDescriptor(NativeOffscreenCanvas.prototype, "width")
    : undefined;
  const origOffscreenHeightDesc = NativeOffscreenCanvas
    ? _ObjectGetOwnPropertyDescriptor(NativeOffscreenCanvas.prototype, "height")
    : undefined;
  const origOffscreenWidthGet = origOffscreenWidthDesc?.get;
  const origOffscreenHeightGet = origOffscreenHeightDesc?.get;
  if (NativeOffscreenCanvas) {
    capCanvasDimensionAccessor(NativeOffscreenCanvas.prototype, "width", origOffscreenHeightGet, "OffscreenCanvas");
    capCanvasDimensionAccessor(NativeOffscreenCanvas.prototype, "height", origOffscreenWidthGet, "OffscreenCanvas");
    const CappedOffscreenCanvas: typeof OffscreenCanvas = new _Proxy(NativeOffscreenCanvas, {
      construct(target, argArray, newTarget): OffscreenCanvas {
        const w = capDimValue(argArray[0], 1);
        const h = capDimValue(argArray[1], 1);
        const bytes = w * h * 4;
        const rollback = graphicsBudget.reserve(bytes, "OffscreenCanvas");
        try {
          const oc = _ReflectConstruct(
            target,
            [w, h],
            newTarget === CappedOffscreenCanvas ? target : newTarget,
          ) as OffscreenCanvas;
          graphicsBudget.commit(oc, bytes, rollback);
          return oc;
        } catch (err) {
          rollback();
          throw err;
        }
      },
    });
    const ctorDesc = _ObjectGetOwnPropertyDescriptor(NativeOffscreenCanvas.prototype, "constructor");
    if (!ctorDesc || ctorDesc.configurable !== false) {
      _ObjectDefineProperty(NativeOffscreenCanvas.prototype, "constructor", {
        value: CappedOffscreenCanvas,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const globalDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "OffscreenCanvas");
    if (!globalDesc || globalDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "OffscreenCanvas", {
        value: CappedOffscreenCanvas,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  // --- ImageData & Canvas2D createImageData / getImageData ---

  const NativeImageData = typeof ImageData !== "undefined" ? ImageData : undefined;
  const origImageDataWidthGet = NativeImageData
    ? _ObjectGetOwnPropertyDescriptor(NativeImageData.prototype, "width")?.get
    : undefined;
  const origImageDataHeightGet = NativeImageData
    ? _ObjectGetOwnPropertyDescriptor(NativeImageData.prototype, "height")?.get
    : undefined;
  const origImageDataPixelFormatGet = NativeImageData
    ? _ObjectGetOwnPropertyDescriptor(NativeImageData.prototype, "pixelFormat")?.get
    : undefined;
  const sanitizeImageDataSettings = (raw: unknown): { settings: unknown; bpp: number } => {
    if (raw == null || typeof raw !== "object") return { settings: raw, bpp: 4 };
    const rec = raw as Record<string, unknown>;
    const clean = _ObjectCreate(null) as Record<string, unknown>;
    let bpp = 4;
    if (rec.colorSpace !== undefined) clean.colorSpace = _String(rec.colorSpace);
    if (rec.pixelFormat !== undefined) {
      const pf = _String(rec.pixelFormat);
      clean.pixelFormat = pf;
      if (pf === "rgba-float16") bpp = 8;
    }
    if (rec.storageFormat !== undefined) {
      const sf = _String(rec.storageFormat);
      clean.storageFormat = sf;
      if (sf === "float16") bpp = 8;
    }
    return { settings: clean, bpp };
  };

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
          if (sw > maxDim) {
            throw new _RangeError(`ImageData width must not exceed ${maxDim}.`);
          }
          const hasSh = argArray.length >= 3 && argArray[2] !== undefined;
          let coercedSh: number | undefined;
          let estH = 0;
          if (hasSh) {
            const rawSh = _Number(argArray[2]);
            coercedSh = _isFinite(rawSh) ? _MathFloor(rawSh) : rawSh;
            if (coercedSh > maxDim) {
              throw new _RangeError(`ImageData height must not exceed ${maxDim}.`);
            }
            estH = _isFinite(coercedSh) && coercedSh > 0 ? coercedSh : 0;
          } else if (_isFinite(sw) && sw >= 1 && _typedArrayLenGet) {
            let len = 0;
            try {
              len = _Number(_ReflectApply(_typedArrayLenGet, data, []));
            } catch {
              len = 0;
            }
            estH = len / (4 * sw);
            if (estH > maxDim) {
              throw new _RangeError(`ImageData height must not exceed ${maxDim}.`);
            }
          }
          const hasSettings = argArray.length >= 4 && argArray[3] !== undefined;
          const { settings: cleanSettings, bpp } = hasSettings
            ? sanitizeImageDataSettings(argArray[3])
            : { settings: undefined, bpp: 4 };
          const calcBytes = _isFinite(sw) && sw > 0 && estH > 0 ? _MathFloor(sw * estH) * bpp : 0;
          const bytes = _MathMax(calcBytes, bufferSourceByteLength(data));
          const rollback = graphicsBudget.reserve(bytes, "ImageData");
          try {
            const fwd = hasSh
              ? hasSettings
                ? [data, sw, coercedSh, cleanSettings]
                : [data, sw, coercedSh]
              : hasSettings
                ? [data, sw, undefined, cleanSettings]
                : [data, sw];
            const id = _ReflectConstruct(target, fwd, nt) as ImageData;
            graphicsBudget.commit(id, bytes, rollback);
            return id;
          } catch (err) {
            rollback();
            throw err;
          }
        }
        const sw = capDimValue(argArray[0], 1);
        const sh = capDimValue(argArray[1], 1);
        const hasSettings = argArray.length >= 3 && argArray[2] !== undefined;
        const { settings: cleanSettings, bpp } = hasSettings
          ? sanitizeImageDataSettings(argArray[2])
          : { settings: undefined, bpp: 4 };
        const bytes = sw * sh * bpp;
        const rollback = graphicsBudget.reserve(bytes, "ImageData");
        try {
          const fwd = hasSettings ? [sw, sh, cleanSettings] : [sw, sh];
          const id = _ReflectConstruct(target, fwd, nt) as ImageData;
          graphicsBudget.commit(id, bytes, rollback);
          return id;
        } catch (err) {
          rollback();
          throw err;
        }
      },
    });
    const ctorDesc = _ObjectGetOwnPropertyDescriptor(NativeImageData.prototype, "constructor");
    if (!ctorDesc || ctorDesc.configurable !== false) {
      _ObjectDefineProperty(NativeImageData.prototype, "constructor", {
        value: CappedImageData,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const globalDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "ImageData");
    if (!globalDesc || globalDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "ImageData", {
        value: CappedImageData,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  const capContextCreateImageData = (proto: object | undefined) => {
    if (!proto) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, "createImageData");
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    const orig = desc.value as (...args: unknown[]) => ImageData;
    _ObjectDefineProperty(proto, "createImageData", {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value(this: unknown, ...args: unknown[]) {
        if (args.length >= 2) {
          const rawSw = _Number(args[0]);
          const rawSh = _Number(args[1]);
          const hasSettings = args.length >= 3 && args[2] !== undefined;
          const { settings: cleanSettings, bpp } = hasSettings
            ? sanitizeImageDataSettings(args[2])
            : { settings: undefined, bpp: 4 };
          if ((rawSw | 0) === 0 || (rawSh | 0) === 0) {
            const fwd = hasSettings ? [rawSw, rawSh, cleanSettings] : [rawSw, rawSh];
            return _ReflectApply(orig, this, fwd);
          }
          const sw = capDim(_MathAbs(rawSw), 1);
          const sh = capDim(_MathAbs(rawSh), 1);
          const bytes = sw * sh * bpp;
          const rollback = graphicsBudget.reserve(bytes, "createImageData");
          try {
            const fwd = hasSettings ? [sw, sh, cleanSettings] : [sw, sh];
            const id = _ReflectApply(orig, this, fwd);
            graphicsBudget.commit(id, bytes, rollback);
            return id;
          } catch (err) {
            rollback();
            throw err;
          }
        }
        // Single-argument overload: createImageData(imagedata)
        if (args.length === 1 && args[0] && typeof args[0] === "object" && origImageDataWidthGet && origImageDataHeightGet) {
          let w = 0;
          let h = 0;
          try {
            w = _Number(_ReflectApply(origImageDataWidthGet, args[0], []));
            h = _Number(_ReflectApply(origImageDataHeightGet, args[0], []));
          } catch {
            w = 0;
            h = 0;
          }
          let bpp = 4;
          if (origImageDataPixelFormatGet) {
            try {
              bpp = _ReflectApply(origImageDataPixelFormatGet, args[0], []) === "rgba-float16" ? 8 : 4;
            } catch {
              bpp = 8;
            }
          }
          const bytes = _isFinite(w) && _isFinite(h) && w > 0 && h > 0 ? _MathMin(w, maxDim) * _MathMin(h, maxDim) * bpp : 0;
          const rollback = graphicsBudget.reserve(bytes, "createImageData");
          try {
            const id = _ReflectApply(orig, this, [args[0]]);
            graphicsBudget.commit(id, bytes, rollback);
            return id;
          } catch (err) {
            rollback();
            throw err;
          }
        }
        return _ReflectApply(orig, this, args);
      },
    });
  };

  const capContextGetImageData = (proto: object | undefined) => {
    if (!proto) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, "getImageData");
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    const orig = desc.value as (...args: unknown[]) => ImageData;
    _ObjectDefineProperty(proto, "getImageData", {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value(this: unknown, ...args: unknown[]) {
        if (args.length >= 4) {
          const sx = _Number(args[0]);
          const sy = _Number(args[1]);
          const sw = clampSignedSpan(args[2]);
          const sh = clampSignedSpan(args[3]);
          const hasSettings = args.length >= 5 && args[4] !== undefined;
          const { settings: cleanSettings, bpp } = hasSettings
            ? sanitizeImageDataSettings(args[4])
            : { settings: undefined, bpp: 4 };
          const fwd = hasSettings ? [sx, sy, sw, sh, cleanSettings] : [sx, sy, sw, sh];
          const bytes =
            _isFinite(sw) && _isFinite(sh) && sw !== 0 && sh !== 0
              ? _MathFloor(_MathAbs(sw)) * _MathFloor(_MathAbs(sh)) * bpp
              : 0;
          const rollback = graphicsBudget.reserve(bytes, "getImageData");
          try {
            const id = _ReflectApply(orig, this, fwd);
            graphicsBudget.commit(id, bytes, rollback);
            return id;
          } catch (err) {
            rollback();
            throw err;
          }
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

  // --- ImageBitmap source dim readers, Canvas2D image guards, & createImageBitmap + ImageBitmap.prototype.close ---

  const origImageBitmapWidthGet =
    typeof ImageBitmap !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ImageBitmap.prototype, "width")?.get : undefined;
  const origImageBitmapHeightGet =
    typeof ImageBitmap !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ImageBitmap.prototype, "height")?.get : undefined;
  const origImgNatWidthGet =
    typeof HTMLImageElement !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth")?.get
      : undefined;
  const origImgNatHeightGet =
    typeof HTMLImageElement !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalHeight")?.get
      : undefined;
  const origSvgImgHrefGet =
    typeof SVGImageElement !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(SVGImageElement.prototype, "href")?.get
      : undefined;
  const origVideoWidthGet =
    typeof HTMLVideoElement !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(HTMLVideoElement.prototype, "videoWidth")?.get
      : undefined;
  const origVideoHeightGet =
    typeof HTMLVideoElement !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(HTMLVideoElement.prototype, "videoHeight")?.get
      : undefined;
  const videoFrameProto =
    typeof (globalThis as { VideoFrame?: { prototype?: object } }).VideoFrame === "function"
      ? (globalThis as unknown as { VideoFrame: { prototype: object } }).VideoFrame.prototype
      : undefined;
  const origVfDisplayWidthGet = videoFrameProto
    ? _ObjectGetOwnPropertyDescriptor(videoFrameProto, "displayWidth")?.get
    : undefined;
  const origVfDisplayHeightGet = videoFrameProto
    ? _ObjectGetOwnPropertyDescriptor(videoFrameProto, "displayHeight")?.get
    : undefined;
  const origVfCodedWidthGet = videoFrameProto
    ? _ObjectGetOwnPropertyDescriptor(videoFrameProto, "codedWidth")?.get
    : undefined;
  const origVfCodedHeightGet = videoFrameProto
    ? _ObjectGetOwnPropertyDescriptor(videoFrameProto, "codedHeight")?.get
    : undefined;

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
  const readVideoFrameDims = (source: unknown): [number, number] | null => {
    const disp = readDimPair(source, origVfDisplayWidthGet, origVfDisplayHeightGet);
    const coded = readDimPair(source, origVfCodedWidthGet, origVfCodedHeightGet);
    if (disp && coded) return [_MathMax(disp[0], coded[0]), _MathMax(disp[1], coded[1])];
    return disp ?? coded;
  };
  const readBitmapSourceDims = (source: unknown): [number, number] | null =>
    readDimPair(source, origCanvasWidthGet, origCanvasHeightGet) ??
    readDimPair(source, origOffscreenWidthGet, origOffscreenHeightGet) ??
    readDimPair(source, origImageDataWidthGet, origImageDataHeightGet) ??
    readDimPair(source, origImageBitmapWidthGet, origImageBitmapHeightGet) ??
    readDimPair(source, origImgNatWidthGet, origImgNatHeightGet) ??
    readDimPair(source, origVideoWidthGet, origVideoHeightGet) ??
    readVideoFrameDims(source);

  const hasNativeGetter = (source: unknown, getter: (() => unknown) | undefined): boolean => {
    if (!getter || !source || typeof source !== "object") return false;
    try {
      _ReflectApply(getter, source, []);
      return true;
    } catch {
      return false;
    }
  };
  const isNativeSvgImage = (source: unknown): boolean => hasNativeGetter(source, origSvgImgHrefGet);
  const isNativeTexImageSource = (source: unknown): boolean =>
    hasNativeGetter(source, origCanvasWidthGet) ||
    hasNativeGetter(source, origOffscreenWidthGet) ||
    hasNativeGetter(source, origImageDataWidthGet) ||
    hasNativeGetter(source, origImageBitmapWidthGet) ||
    hasNativeGetter(source, origImgNatWidthGet) ||
    hasNativeGetter(source, origVideoWidthGet) ||
    hasNativeGetter(source, origVfDisplayWidthGet);

  const maxSourcePixels = maxDim * maxDim;
  const assertSourceAreaWithinLimit = (
    source: unknown,
    label: string,
    preReadDims?: [number, number] | null,
  ): void => {
    // SVGImageElement does not expose naturalWidth/naturalHeight and can rasterize arbitrary oversized SVGs even
    // when its own width/height attributes are omitted (0x0), so reject SVGImageElement sources fail-closed.
    if (isNativeSvgImage(source)) {
      throw new _RangeError(`${label} does not allow SVGImageElement sources.`);
    }
    const srcDims = preReadDims !== undefined ? preReadDims : readBitmapSourceDims(source);
    if (!srcDims) return;
    if (srcDims[0] * srcDims[1] > maxSourcePixels || srcDims[0] > maxDim * 4 || srcDims[1] > maxDim * 4) {
      throw new _RangeError(
        `${label} source (${srcDims[0]}x${srcDims[1]}) exceeds maximum rasterization area.`,
      );
    }
  };

  const capContextImageSourceMethod = (proto: object | undefined, method: "drawImage" | "createPattern") => {
    if (!proto) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, method);
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    const orig = desc.value as (...args: unknown[]) => unknown;
    _ObjectDefineProperty(proto, method, {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value(this: unknown, ...args: unknown[]) {
        if (args.length >= 1) {
          assertSourceAreaWithinLimit(args[0], method);
        }
        return _ReflectApply(orig, this, args);
      },
    });
  };
  if (typeof CanvasRenderingContext2D !== "undefined") {
    capContextImageSourceMethod(CanvasRenderingContext2D.prototype, "drawImage");
    capContextImageSourceMethod(CanvasRenderingContext2D.prototype, "createPattern");
  }
  if (typeof OffscreenCanvasRenderingContext2D !== "undefined") {
    capContextImageSourceMethod(OffscreenCanvasRenderingContext2D.prototype, "drawImage");
    capContextImageSourceMethod(OffscreenCanvasRenderingContext2D.prototype, "createPattern");
  }

  if (NativeOffscreenCanvas && origOffscreenWidthGet && origOffscreenHeightGet) {
    const ttDesc = _ObjectGetOwnPropertyDescriptor(NativeOffscreenCanvas.prototype, "transferToImageBitmap");
    if (ttDesc && typeof ttDesc.value === "function" && ttDesc.configurable !== false) {
      const origTransfer = ttDesc.value as () => ImageBitmap;
      _ObjectDefineProperty(NativeOffscreenCanvas.prototype, "transferToImageBitmap", {
        configurable: false,
        writable: false,
        enumerable: ttDesc.enumerable ?? true,
        value(this: OffscreenCanvas) {
          const w = _Number(_ReflectApply(origOffscreenWidthGet, this, []));
          const h = _Number(_ReflectApply(origOffscreenHeightGet, this, []));
          const bytes = _isFinite(w) && _isFinite(h) && w > 0 && h > 0 ? w * h * 4 : 0;
          const rollback = graphicsBudget.reserve(bytes, "transferToImageBitmap");
          let bm: ImageBitmap | undefined;
          try {
            bm = _ReflectApply(origTransfer, this, []) as ImageBitmap;
            graphicsBudget.commit(bm, bytes, rollback);
            return bm;
          } catch (err) {
            rollback();
            if (bm) {
              try {
                bm.close();
              } catch {
                /* ignore */
              }
            }
            throw err;
          }
        },
      });
    }
  }

  if (typeof ImageBitmap !== "undefined") {
    const closeDesc = _ObjectGetOwnPropertyDescriptor(ImageBitmap.prototype, "close");
    if (closeDesc && typeof closeDesc.value === "function" && closeDesc.configurable !== false) {
      const origClose = closeDesc.value as () => void;
      _ObjectDefineProperty(ImageBitmap.prototype, "close", {
        configurable: false,
        writable: false,
        enumerable: closeDesc.enumerable ?? true,
        value(this: ImageBitmap) {
          graphicsBudget.releaseObject(this);
          return _ReflectApply(origClose, this, []);
        },
      });
    }
  }

  const origCreateImageBitmap = typeof createImageBitmap === "function" ? createImageBitmap : undefined;
  if (origCreateImageBitmap) {
    const sanitizeBitmapOptions = (rawOpts: unknown, srcDims: [number, number] | null): ImageBitmapOptions | undefined => {
      if (rawOpts == null || typeof rawOpts !== "object") return rawOpts as undefined;
      const optsObj = rawOpts as Record<string, unknown>;
      const clean = _ObjectCreate(null) as Record<string, unknown>;
      if (optsObj.imageOrientation !== undefined) clean.imageOrientation = optsObj.imageOrientation;
      if (optsObj.premultiplyAlpha !== undefined) clean.premultiplyAlpha = optsObj.premultiplyAlpha;
      if (optsObj.colorSpaceConversion !== undefined) clean.colorSpaceConversion = optsObj.colorSpaceConversion;
      if (optsObj.resizeQuality !== undefined) clean.resizeQuality = optsObj.resizeQuality;
      const rawW = optsObj.resizeWidth;
      const rawH = optsObj.resizeHeight;
      const hasW = rawW !== undefined;
      const hasH = rawH !== undefined;
      let resizeW = hasW ? capDimValue(rawW, 1) : undefined;
      let resizeH = hasH ? capDimValue(rawH, 1) : undefined;
      if (srcDims && hasW !== hasH) {
        const [srcW, srcH] = srcDims;
        if (resizeW !== undefined) {
          const estH = (resizeW * srcH) / srcW;
          if (estH > maxDim) {
            resizeH = maxDim;
            resizeW = capDim((maxDim * srcW) / srcH, 1);
          }
        } else if (resizeH !== undefined) {
          const estW = (resizeH * srcW) / srcH;
          if (estW > maxDim) {
            resizeW = maxDim;
            resizeH = capDim((maxDim * srcH) / srcW, 1);
          }
        }
      } else if (!srcDims && hasW !== hasH) {
        throw new _RangeError(
          "createImageBitmap resize requires both resizeWidth and resizeHeight when source dimensions are unavailable.",
        );
      }
      if (resizeW !== undefined) clean.resizeWidth = resizeW;
      if (resizeH !== undefined) clean.resizeHeight = resizeH;
      return clean as ImageBitmapOptions;
    };

    const estimateOutputBytes = (srcDims: [number, number] | null, bitmapOptions?: ImageBitmapOptions): number => {
      const rw = bitmapOptions?.resizeWidth;
      const rh = bitmapOptions?.resizeHeight;
      let w = rw ?? srcDims?.[0] ?? 0;
      let h = rh ?? srcDims?.[1] ?? 0;
      if (rw !== undefined && rh === undefined && srcDims) {
        h = _MathMin(maxDim, _MathMax(1, _MathFloor((rw * srcDims[1]) / srcDims[0])));
      } else if (rh !== undefined && rw === undefined && srcDims) {
        w = _MathMin(maxDim, _MathMax(1, _MathFloor((rh * srcDims[0]) / srcDims[1])));
      }
      return w > 0 && h > 0 ? _MathMin(w, maxDim) * _MathMin(h, maxDim) * 4 : 0;
    };

    const runBudgetedBitmap = (callArgs: unknown[], estBytes: number): Promise<ImageBitmap> => {
      const rollback = graphicsBudget.reserve(estBytes, "createImageBitmap");
      let promise: Promise<ImageBitmap>;
      try {
        promise = _ReflectApply(origCreateImageBitmap, globalThis, callArgs) as Promise<ImageBitmap>;
      } catch (err) {
        rollback();
        throw err;
      }
      return _ReflectApply(_PromiseThen, promise, [
        (bm: ImageBitmap) => {
          rollback();
          const actualDims = readDimPair(bm, origImageBitmapWidthGet, origImageBitmapHeightGet);
          const actualBytes = actualDims ? actualDims[0] * actualDims[1] * 4 : estBytes;
          try {
            const actualRollback = graphicsBudget.reserve(actualBytes, "createImageBitmap");
            graphicsBudget.commit(bm, actualBytes, actualRollback);
          } catch (err) {
            try {
              bm.close();
            } catch {
              /* ignore */
            }
            throw err;
          }
          return bm;
        },
        (err: unknown) => {
          rollback();
          throw err;
        },
      ]) as Promise<ImageBitmap>;
    };

    const cappedCreateImageBitmap = function (this: unknown, ...args: unknown[]) {
      if (args.length >= 5) {
        const image = args[0];
        assertSourceAreaWithinLimit(image, "createImageBitmap");
        const sx = _Number(args[1]);
        const sy = _Number(args[2]);
        const sw = clampSignedSpan(args[3]);
        const sh = clampSignedSpan(args[4]);
        const cropDims: [number, number] | null =
          _isFinite(sw) && _isFinite(sh) && sw !== 0 && sh !== 0 ? [_MathAbs(sw), _MathAbs(sh)] : null;
        if (args.length >= 6 && args[5] !== undefined) {
          const cleanOpts = sanitizeBitmapOptions(args[5], cropDims);
          return runBudgetedBitmap([image, sx, sy, sw, sh, cleanOpts], estimateOutputBytes(cropDims, cleanOpts));
        }
        return runBudgetedBitmap([image, sx, sy, sw, sh], estimateOutputBytes(cropDims));
      }
      if (args.length === 2 && args[1] !== undefined) {
        const image = args[0];
        const srcDims = readBitmapSourceDims(image);
        assertSourceAreaWithinLimit(image, "createImageBitmap", srcDims);
        const bitmapOptions = sanitizeBitmapOptions(args[1], srcDims);
        const hasResize = bitmapOptions?.resizeWidth !== undefined || bitmapOptions?.resizeHeight !== undefined;
        if (srcDims) {
          if ((srcDims[0] > maxDim || srcDims[1] > maxDim) && !hasResize) {
            throw new _RangeError(`createImageBitmap source must not exceed ${maxDim}.`);
          }
        } else if (image && typeof image === "object" && !hasResize) {
          throw new _RangeError(
            "createImageBitmap requires explicit resizeWidth and resizeHeight when source dimensions are unavailable.",
          );
        }
        return runBudgetedBitmap([image, bitmapOptions], estimateOutputBytes(srcDims, bitmapOptions));
      }
      if (args.length === 1 || (args.length === 2 && args[1] === undefined)) {
        const image = args[0];
        const srcDims = readBitmapSourceDims(image);
        assertSourceAreaWithinLimit(image, "createImageBitmap", srcDims);
        if (srcDims) {
          if (srcDims[0] > maxDim || srcDims[1] > maxDim) {
            throw new _RangeError(`createImageBitmap source must not exceed ${maxDim}.`);
          }
        } else if (image && typeof image === "object") {
          throw new _RangeError(
            "createImageBitmap requires explicit resizeWidth and resizeHeight when source dimensions are unavailable.",
          );
        }
        return runBudgetedBitmap(args, estimateOutputBytes(srcDims));
      }
      return _ReflectApply(origCreateImageBitmap, this, args);
    };

    const gDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "createImageBitmap");
    if (!gDesc || gDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "createImageBitmap", {
        value: cappedCreateImageBitmap,
        writable: false,
        configurable: false,
        enumerable: true,
      });
    }
    if (typeof Window !== "undefined") {
      const wDesc = _ObjectGetOwnPropertyDescriptor(Window.prototype, "createImageBitmap");
      if (wDesc && wDesc.configurable !== false) {
        _ObjectDefineProperty(Window.prototype, "createImageBitmap", {
          value: cappedCreateImageBitmap,
          writable: false,
          configurable: false,
          enumerable: true,
        });
      }
    }
  }

  // --- DOM canvas width/height attribute clamping ---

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
  const clampAttrIfCanvasDim = (attr: unknown, canvasTarget?: object) => {
    if (!origAttrValueDesc?.get || !origAttrValueDesc.set) return { commit() {}, rollback() {} };
    const meta = readNativeAttrMeta(attr);
    if (meta && !meta.ns && isCanvasDimAttr(meta.localName)) {
      const cur = _ReflectApply(origAttrValueDesc.get, attr, []);
      const clamped = clampCanvasAttrValue(meta.localName, cur);
      const owner = canvasTarget ?? (isNativeCanvas(meta.owner) ? (meta.owner as object) : undefined);
      const update = owner ? prepareCanvasAttrBudget(owner, meta.localName, clamped) : { commit() {}, rollback() {} };
      try {
        _ReflectApply(origAttrValueDesc.set, attr, [clamped]);
        return update;
      } catch (err) {
        update.rollback();
        throw err;
      }
    }
    return { commit() {}, rollback() {} };
  };

  if (typeof Element !== "undefined" && origCanvasWidthGet) {
    const elemProto = Element.prototype;
    const saDesc = _ObjectGetOwnPropertyDescriptor(elemProto, "setAttribute");
    if (saDesc && typeof saDesc.value === "function" && saDesc.configurable !== false) {
      const origSetAttr = saDesc.value as (name: string, value: string) => void;
      _ObjectDefineProperty(elemProto, "setAttribute", {
        configurable: false,
        writable: false,
        enumerable: true,
        value(this: Element, name: string, value: string) {
          const nameStr = _String(name);
          if (isNativeCanvas(this) && isCanvasDimAttr(nameStr)) {
            const clamped = clampCanvasAttrValue(nameStr, value);
            const update = prepareCanvasAttrBudget(this, nameStr, clamped);
            try {
              const res = _ReflectApply(origSetAttr, this, [nameStr, clamped]);
              update.commit();
              return res;
            } catch (err) {
              update.rollback();
              throw err;
            }
          }
          return _ReflectApply(origSetAttr, this, [nameStr, value]);
        },
      });
    }

    const saNsDesc = _ObjectGetOwnPropertyDescriptor(elemProto, "setAttributeNS");
    if (saNsDesc && typeof saNsDesc.value === "function" && saNsDesc.configurable !== false) {
      const origSetAttrNS = saNsDesc.value as (ns: string | null, name: string, value: string) => void;
      _ObjectDefineProperty(elemProto, "setAttributeNS", {
        configurable: false,
        writable: false,
        enumerable: true,
        value(this: Element, ns: string | null, name: string, value: string) {
          const nsStr = ns == null ? null : _String(ns);
          const nameStr = _String(name);
          if (isNativeCanvas(this) && !nsStr && isCanvasDimAttr(nameStr)) {
            const clamped = clampCanvasAttrValue(nameStr, value);
            const update = prepareCanvasAttrBudget(this, nameStr, clamped);
            try {
              const res = _ReflectApply(origSetAttrNS, this, [nsStr, nameStr, clamped]);
              update.commit();
              return res;
            } catch (err) {
              update.rollback();
              throw err;
            }
          }
          return _ReflectApply(origSetAttrNS, this, [nsStr, nameStr, value]);
        },
      });
    }

    const sanDesc = _ObjectGetOwnPropertyDescriptor(elemProto, "setAttributeNode");
    if (sanDesc && typeof sanDesc.value === "function" && sanDesc.configurable !== false) {
      const origSetAttrNode = sanDesc.value as (attr: Attr) => Attr | null;
      _ObjectDefineProperty(elemProto, "setAttributeNode", {
        configurable: false,
        writable: false,
        enumerable: true,
        value(this: Element, attr: Attr) {
          const update = isNativeCanvas(this) ? clampAttrIfCanvasDim(attr, this) : { commit() {}, rollback() {} };
          try {
            const res = _ReflectApply(origSetAttrNode, this, [attr]);
            update.commit();
            return res;
          } catch (err) {
            update.rollback();
            throw err;
          }
        },
      });
    }

    const sanNsDesc = _ObjectGetOwnPropertyDescriptor(elemProto, "setAttributeNodeNS");
    if (sanNsDesc && typeof sanNsDesc.value === "function" && sanNsDesc.configurable !== false) {
      const origSetAttrNodeNS = sanNsDesc.value as (attr: Attr) => Attr | null;
      _ObjectDefineProperty(elemProto, "setAttributeNodeNS", {
        configurable: false,
        writable: false,
        enumerable: true,
        value(this: Element, attr: Attr) {
          const update = isNativeCanvas(this) ? clampAttrIfCanvasDim(attr, this) : { commit() {}, rollback() {} };
          try {
            const res = _ReflectApply(origSetAttrNodeNS, this, [attr]);
            update.commit();
            return res;
          } catch (err) {
            update.rollback();
            throw err;
          }
        },
      });
    }

    if (AttrCtor && origAttrValueDesc?.get && origAttrValueDesc.set && origAttrValueDesc.configurable !== false) {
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
            const clamped = clampCanvasAttrValue(meta.localName, value);
            const update = prepareCanvasAttrBudget(meta.owner as object, meta.localName, clamped);
            try {
              _ReflectApply(origSet, this, [clamped]);
              update.commit();
            } catch (err) {
              update.rollback();
              throw err;
            }
            return;
          }
          _ReflectApply(origSet, this, [value]);
        },
      });
    }

    if (typeof Node !== "undefined" && AttrCtor && origNodeTypeGet) {
      for (const prop of ["nodeValue", "textContent"] as const) {
        const desc = _ObjectGetOwnPropertyDescriptor(Node.prototype, prop);
        if (desc?.get && desc.set && desc.configurable !== false) {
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
                  const clamped = clampCanvasAttrValue(meta.localName, value);
                  const update = prepareCanvasAttrBudget(meta.owner as object, meta.localName, clamped);
                  try {
                    _ReflectApply(origSet, this, [clamped]);
                    update.commit();
                  } catch (err) {
                    update.rollback();
                    throw err;
                  }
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
      const namedNodeMapOwner = new _WeakMap<object, object>();
      const attrsDesc = _ObjectGetOwnPropertyDescriptor(elemProto, "attributes");
      if (attrsDesc?.get && attrsDesc.configurable !== false) {
        const origAttrsGet = attrsDesc.get;
        _ObjectDefineProperty(elemProto, "attributes", {
          configurable: false,
          enumerable: attrsDesc.enumerable ?? true,
          get(this: Element) {
            const map = _ReflectApply(origAttrsGet, this, []) as NamedNodeMap;
            if (map && typeof map === "object" && isNativeCanvas(this)) {
              _ReflectApply(_WeakMapSet, namedNodeMapOwner, [map, this]);
            }
            return map;
          },
        });
      }
      const origNamedItem = _ObjectGetOwnPropertyDescriptor(NamedNodeMap.prototype, "item")?.value as
        | ((index: number) => Attr | null)
        | undefined;
      const resolveNamedMapCanvas = (map: NamedNodeMap): object | undefined => {
        const tracked = _ReflectApply(_WeakMapGet, namedNodeMapOwner, [map]) as object | undefined;
        if (tracked) return tracked;
        if (typeof origNamedItem === "function") {
          try {
            const first = _ReflectApply(origNamedItem, map, [0]);
            const meta = readNativeAttrMeta(first);
            if (meta && isNativeCanvas(meta.owner)) return meta.owner as object;
          } catch {
            /* ignore */
          }
        }
        return undefined;
      };
      for (const method of ["setNamedItem", "setNamedItemNS"] as const) {
        const desc = _ObjectGetOwnPropertyDescriptor(NamedNodeMap.prototype, method);
        if (desc && typeof desc.value === "function" && desc.configurable !== false) {
          const orig = desc.value as (attr: Attr) => Attr | null;
          _ObjectDefineProperty(NamedNodeMap.prototype, method, {
            configurable: false,
            writable: false,
            enumerable: true,
            value(this: NamedNodeMap, attr: Attr) {
              const canvasOwner = resolveNamedMapCanvas(this);
              const update = clampAttrIfCanvasDim(attr, canvasOwner);
              try {
                const res = _ReflectApply(orig, this, [attr]);
                update.commit();
                return res;
              } catch (err) {
                update.rollback();
                throw err;
              }
            },
          });
        }
      }
    }
  }

  // --- WebGL1 & WebGL2 GPU texture, renderbuffer, and buffer allocation caps ---
  // Also track GPU container object retainers (Framebuffers, VertexArrayObjects,
  // TransformFeedbacks) because OpenGL ES / ANGLE keeps a deleted texture,
  // renderbuffer, or buffer allocated in VRAM while any unbound container still
  // references it.

  const texLevelBytes = new _WeakMap<object, Map<string, number>>();
  const deletedResources = new _WeakSet<object>();
  const containerSlots = new _WeakMap<object, Map<string, object>>();
  const containerWeakRef = new _WeakMap<object, WeakRef<object>>();
  const resourceRetainers = new _WeakMap<object, Set<WeakRef<object>>>();
  const hasOesVaoExt = new _WeakSet<object>();
  const hasDrawBuffersExt = new _WeakSet<object>();
  const wrappedVaoExts = new _WeakSet<object>();

  const getContainerRef = (container: object): WeakRef<object> | null => {
    if (!_WeakRef) return null;
    let ref = _ReflectApply(_WeakMapGet, containerWeakRef, [container]) as WeakRef<object> | undefined;
    if (!ref) {
      ref = new _WeakRef(container);
      _ReflectApply(_WeakMapSet, containerWeakRef, [container, ref]);
    }
    return ref;
  };

  const isResourceRetained = (res: object): boolean => {
    const refs = _ReflectApply(_WeakMapGet, resourceRetainers, [res]) as Set<WeakRef<object>> | undefined;
    if (!refs || !_WeakRefDeref) return false;
    const it = _ReflectApply(_SetValues, refs, []) as IterableIterator<WeakRef<object>>;
    let alive = false;
    for (const ref of it) {
      const target = _ReflectApply(_WeakRefDeref, ref, []) as object | undefined;
      if (!target) {
        _ReflectApply(_SetDelete, refs, [ref]);
      } else {
        alive = true;
      }
    }
    return alive;
  };

  const releaseIfDeletedAndUnretained = (res: object): void => {
    if (!_ReflectApply(_WeakSetHas, deletedResources, [res])) return;
    if (isResourceRetained(res)) return;
    _ReflectApply(_WeakMapDelete, texLevelBytes, [res]);
    webglBudget.releaseObject(res);
  };

  const detachResourceFromContainer = (container: object, res: object): void => {
    const refs = _ReflectApply(_WeakMapGet, resourceRetainers, [res]) as Set<WeakRef<object>> | undefined;
    if (refs) {
      const cRef = _ReflectApply(_WeakMapGet, containerWeakRef, [container]) as WeakRef<object> | undefined;
      if (cRef) _ReflectApply(_SetDelete, refs, [cRef]);
    }
    releaseIfDeletedAndUnretained(res);
  };

  const setContainerSlot = (container: object | null, slotKey: string, nextRes: object | null): void => {
    if (!container) return;
    let slots = _ReflectApply(_WeakMapGet, containerSlots, [container]) as Map<string, object> | undefined;
    if (slots) {
      const prevRes = _ReflectApply(_MapGet, slots, [slotKey]) as object | undefined;
      if (prevRes === nextRes) return;
      if (prevRes) {
        _ReflectApply(_MapDelete, slots, [slotKey]);
        let stillInContainer = false;
        const vals = _ReflectApply(_MapValues, slots, []) as IterableIterator<object>;
        for (const v of vals) {
          if (v === prevRes) {
            stillInContainer = true;
            break;
          }
        }
        if (!stillInContainer) detachResourceFromContainer(container, prevRes);
      }
    }
    if (nextRes && !_ReflectApply(_WeakSetHas, deletedResources, [nextRes])) {
      if (!slots) {
        slots = new _Map<string, object>();
        _ReflectApply(_WeakMapSet, containerSlots, [container, slots]);
      }
      _ReflectApply(_MapSet, slots, [slotKey, nextRes]);
      const cRef = getContainerRef(container);
      if (cRef) {
        let refs = _ReflectApply(_WeakMapGet, resourceRetainers, [nextRes]) as Set<WeakRef<object>> | undefined;
        if (!refs) {
          refs = new _Set<WeakRef<object>>();
          _ReflectApply(_WeakMapSet, resourceRetainers, [nextRes, refs]);
        }
        _ReflectApply(_SetAdd, refs, [cRef]);
      }
    }
  };

  const detachAllSlotsForResource = (container: object | null, res: object): void => {
    if (!container) return;
    const slots = _ReflectApply(_WeakMapGet, containerSlots, [container]) as Map<string, object> | undefined;
    if (!slots) return;
    const keysToDelete: string[] = [];
    const entries = _ReflectApply(_MapEntries, slots, []) as IterableIterator<[string, object]>;
    for (const [k, v] of entries) {
      if (v === res) keysToDelete[keysToDelete.length] = k;
    }
    if (keysToDelete.length === 0) return;
    for (let i = 0; i < keysToDelete.length; i++) {
      _ReflectApply(_MapDelete, slots, [keysToDelete[i]]);
    }
    detachResourceFromContainer(container, res);
  };

  const releaseContainer = (container: unknown): void => {
    if (!container || typeof container !== "object") return;
    const slots = _ReflectApply(_WeakMapGet, containerSlots, [container]) as Map<string, object> | undefined;
    if (!slots) return;
    const attached: object[] = [];
    const vals = _ReflectApply(_MapValues, slots, []) as IterableIterator<object>;
    for (const v of vals) attached[attached.length] = v;
    _ReflectApply(_WeakMapDelete, containerSlots, [container]);
    for (let i = 0; i < attached.length; i++) {
      detachResourceFromContainer(container, attached[i]);
    }
  };

  const fboBindingForTarget = (target: number, isWebGL2: boolean): number | null => {
    if (target === 0x8d40 /* FRAMEBUFFER */ || (isWebGL2 && target === 0x8ca9 /* DRAW_FRAMEBUFFER */)) {
      return 0x8ca6; /* FRAMEBUFFER_BINDING / DRAW_FRAMEBUFFER_BINDING */
    }
    if (isWebGL2 && target === 0x8ca8 /* READ_FRAMEBUFFER */) {
      return 0x8caa; /* READ_FRAMEBUFFER_BINDING */
    }
    return null;
  };

  const prepareTextureSlot = (tex: object | null, slotKey: string, slotBytes: number, label: string) => {
    if (!tex) {
      return { commit() {}, rollback() {} };
    }
    let slots = _ReflectApply(_WeakMapGet, texLevelBytes, [tex]) as Map<string, number> | undefined;
    if (!slots) {
      slots = new _Map<string, number>();
      _ReflectApply(_WeakMapSet, texLevelBytes, [tex, slots]);
    }
    const prevSlot = (_ReflectApply(_MapGet, slots, [slotKey]) as number | undefined) ?? 0;
    let total = 0;
    const vals = _ReflectApply(_MapValues, slots, []) as IterableIterator<number>;
    for (const v of vals) total += v;
    const nextTotal = _MathMax(0, total - prevSlot + slotBytes);
    const update = webglBudget.prepareObjectUpdate(tex, nextTotal, label);
    return {
      commit() {
        _ReflectApply(_MapSet, slots!, [slotKey, slotBytes]);
        update.commit();
      },
      rollback() {
        update.rollback();
      },
    };
  };

  const guardWebglProto = (proto: object | undefined, isWebGL2: boolean) => {
    if (!proto) return;
    const getParamDesc = _ObjectGetOwnPropertyDescriptor(proto, "getParameter");
    const origGetParam = getParamDesc && typeof getParamDesc.value === "function" ? (getParamDesc.value as (p: number) => unknown) : null;
    const getFbAttachDesc = _ObjectGetOwnPropertyDescriptor(proto, "getFramebufferAttachmentParameter");
    const origGetFbAttachParam =
      getFbAttachDesc && typeof getFbAttachDesc.value === "function"
        ? (getFbAttachDesc.value as (target: number, attachment: number, pname: number) => unknown)
        : null;
    const getVertexAttribDesc = _ObjectGetOwnPropertyDescriptor(proto, "getVertexAttrib");
    const origGetVertexAttrib =
      getVertexAttribDesc && typeof getVertexAttribDesc.value === "function"
        ? (getVertexAttribDesc.value as (index: number, pname: number) => unknown)
        : null;
    const getIndexedParamDesc = _ObjectGetOwnPropertyDescriptor(proto, "getIndexedParameter");
    const origGetIndexedParam =
      getIndexedParamDesc && typeof getIndexedParamDesc.value === "function"
        ? (getIndexedParamDesc.value as (target: number, index: number) => unknown)
        : null;

    const isQueryValidFbAttachment = (ctx: unknown, attachment: number): boolean => {
      if (
        attachment === 0x8ce0 /* COLOR_ATTACHMENT0 */ ||
        attachment === 0x8d00 /* DEPTH_ATTACHMENT */ ||
        attachment === 0x8d20 /* STENCIL_ATTACHMENT */ ||
        attachment === 0x821a /* DEPTH_STENCIL_ATTACHMENT */
      ) {
        return true;
      }
      if (attachment >= 0x8ce1 && attachment <= 0x8cef /* COLOR_ATTACHMENT1..15 */) {
        if (
          !isWebGL2 &&
          !(Boolean(ctx && typeof ctx === "object") && _ReflectApply(_WeakSetHas, hasDrawBuffersExt, [ctx as object]))
        ) {
          return false;
        }
        if (!origGetParam) return false;
        try {
          const maxColor = _Number(_ReflectApply(origGetParam, ctx, [0x8cdf /* MAX_COLOR_ATTACHMENTS */]));
          return _isFinite(maxColor) && attachment < 0x8ce0 + maxColor;
        } catch {
          return false;
        }
      }
      return false;
    };

    const readActualFbAttachment = (ctx: unknown, target: number, singleAttachment: number): object | null => {
      if (!origGetFbAttachParam) return null;
      try {
        const objType = _ReflectApply(origGetFbAttachParam, ctx, [
          target,
          singleAttachment,
          0x8cd0 /* FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE */,
        ]);
        if (objType !== 0x1702 /* TEXTURE */ && objType !== 0x8d41 /* RENDERBUFFER */) {
          return null;
        }
        const obj = _ReflectApply(origGetFbAttachParam, ctx, [
          target,
          singleAttachment,
          0x8cd1 /* FRAMEBUFFER_ATTACHMENT_OBJECT_NAME */,
        ]);
        return obj && typeof obj === "object" ? (obj as object) : null;
      } catch {
        return null;
      }
    };

    // Sync container slot state against the actual WebGL framebuffer attachment without
    // calling getError() (so any pre-existing WebGL error remains observable to the caller,
    // and failed attachment calls never leave phantom retainers).
    const syncFramebufferAttachment = (ctx: unknown, target: number, attachment: number): void => {
      const fb = getBound(ctx, fboBindingForTarget(target, isWebGL2));
      if (!fb || !origGetFbAttachParam || !isQueryValidFbAttachment(ctx, attachment)) return;
      if (attachment === 0x821a /* DEPTH_STENCIL_ATTACHMENT */) {
        setContainerSlot(fb, `fbo:${0x8d00}`, readActualFbAttachment(ctx, target, 0x8d00));
        setContainerSlot(fb, `fbo:${0x8d20}`, readActualFbAttachment(ctx, target, 0x8d20));
      } else {
        setContainerSlot(fb, `fbo:${attachment}`, readActualFbAttachment(ctx, target, attachment));
      }
    };

    const maxVertexAttribsByContext = new _WeakMap<object, number>();
    const syncVaoAttribBinding = (ctx: unknown, index: number): void => {
      if (!origGetVertexAttrib || !origGetParam) return;
      const vao = getBound(ctx, 0x85b5 /* VERTEX_ARRAY_BINDING */);
      if (!vao || !ctx || typeof ctx !== "object") return;
      try {
        let maxAttribs = _ReflectApply(_WeakMapGet, maxVertexAttribsByContext, [ctx]) as number | undefined;
        if (maxAttribs === undefined) {
          maxAttribs = _Number(_ReflectApply(origGetParam, ctx, [0x8869 /* MAX_VERTEX_ATTRIBS */]));
          if (_isFinite(maxAttribs) && maxAttribs > 0) {
            _ReflectApply(_WeakMapSet, maxVertexAttribsByContext, [ctx, maxAttribs]);
          }
        }
        if (!_isFinite(maxAttribs) || index < 0 || index >= maxAttribs) return;
        const bound = _ReflectApply(origGetVertexAttrib, ctx, [
          index,
          0x889f /* VERTEX_ATTRIB_ARRAY_BUFFER_BINDING */,
        ]);
        setContainerSlot(vao, `attr:${index}`, bound && typeof bound === "object" ? (bound as object) : null);
      } catch {
        /* ignore invalid receiver */
      }
    };

    const maxTfBindingsByContext = new _WeakMap<object, number>();
    const syncTransformFeedbackBinding = (ctx: unknown, index: number): void => {
      if (!origGetIndexedParam || !origGetParam) return;
      const tf = getBound(ctx, 0x8e25 /* TRANSFORM_FEEDBACK_BINDING */);
      if (!tf || !ctx || typeof ctx !== "object") return;
      try {
        let maxBindings = _ReflectApply(_WeakMapGet, maxTfBindingsByContext, [ctx]) as number | undefined;
        if (maxBindings === undefined) {
          maxBindings = _Number(_ReflectApply(origGetParam, ctx, [0x8c8b /* MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS */]));
          if (_isFinite(maxBindings) && maxBindings > 0) {
            _ReflectApply(_WeakMapSet, maxTfBindingsByContext, [ctx, maxBindings]);
          }
        }
        if (!_isFinite(maxBindings) || index < 0 || index >= maxBindings) return;
        const bound = _ReflectApply(origGetIndexedParam, ctx, [
          0x8c8f /* TRANSFORM_FEEDBACK_BUFFER_BINDING */,
          index,
        ]);
        setContainerSlot(tf, `tf:${index}`, bound && typeof bound === "object" ? (bound as object) : null);
      } catch {
        /* ignore invalid receiver */
      }
    };

    // WebIDL exact single-coercion helpers: prevent stateful valueOf() TOCTOU, signed-32-bit
    // GLsizei negative wraparound, and unsigned-32-bit GLenum target wraparound.
    const toGLenum = (v: unknown): number => {
      const n = _Number(v);
      return _isFinite(n) ? n >>> 0 : 0;
    };
    const toGLint = (v: unknown): number => {
      const n = _Number(v);
      return _isFinite(n) ? n | 0 : 0;
    };

    const getBound = (ctx: unknown, bindingEnum: number | null): object | null => {
      if (!origGetParam || bindingEnum === null) return null;
      try {
        const obj = _ReflectApply(origGetParam, ctx, [bindingEnum]);
        return obj && typeof obj === "object" ? (obj as object) : null;
      } catch {
        return null;
      }
    };

    const wrapMethod = (method: string, wrapper: (orig: (...args: unknown[]) => unknown) => (...args: unknown[]) => unknown) => {
      const desc = _ObjectGetOwnPropertyDescriptor(proto, method);
      if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
      _ObjectDefineProperty(proto, method, {
        configurable: false,
        writable: false,
        enumerable: desc.enumerable ?? true,
        value: wrapper(desc.value as (...args: unknown[]) => unknown),
      });
    };

    wrapMethod("texImage2D", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 6) {
          return _ReflectApply(orig, this, args);
        }
        const target = toGLenum(args[0]);
        const level = toGLint(args[1]);
        const internalformat = toGLenum(args[2]);
        let w = 0;
        let h = 0;
        let format = internalformat;
        let type = 0x1401;
        let fwd: unknown[];
        if (args.length >= 9) {
          w = toGLint(args[3]);
          h = toGLint(args[4]);
          const border = toGLint(args[5]);
          format = toGLenum(args[6]);
          type = toGLenum(args[7]);
          const src = args[8];
          if (isNativeTexImageSource(src) || isNativeSvgImage(src)) {
            assertSourceAreaWithinLimit(src, "WebGL texImage2D");
          }
          const cleanSrc =
            src === null || src === undefined || isNativeBufferSource(src) || isNativeTexImageSource(src)
              ? src
              : toGLint(src);
          fwd =
            args.length >= 10
              ? [target, level, internalformat, w, h, border, format, type, cleanSrc, toGLenum(args[9])]
              : [target, level, internalformat, w, h, border, format, type, cleanSrc];
        } else {
          format = toGLenum(args[3]);
          type = toGLenum(args[4]);
          const dims = readBitmapSourceDims(args[5]);
          assertSourceAreaWithinLimit(args[5], "WebGL texImage2D", dims);
          if (dims) {
            w = dims[0];
            h = dims[1];
          }
          fwd = [target, level, internalformat, format, type, args[5]];
        }
        if (w > maxDim || h > maxDim) {
          throw new _RangeError(`WebGL texImage2D dimensions (${w}x${h}) exceed maximum ${maxDim}.`);
        }
        if (level < 0 || level >= MAX_WEBGL_MIP_LEVELS) {
          throw new _RangeError(`WebGL texImage2D level (${level}) out of bounds.`);
        }
        const bpp = webglBytesPerPixel(internalformat, format, type);
        const bytes = w > 0 && h > 0 ? w * h * bpp : 0;
        if (bytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL texImage2D allocation (${bytes} bytes) exceeds per-texture limit.`);
        }
        const tex = getBound(this, textureBindingForTarget(target));
        const update = prepareTextureSlot(tex, `${target}:${level}`, bytes, "WebGL texImage2D");
        try {
          const res = _ReflectApply(orig, this, fwd);
          update.commit();
          return res;
        } catch (err) {
          update.rollback();
          throw err;
        }
      };
    });

    wrapMethod("copyTexImage2D", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 8) {
          return _ReflectApply(orig, this, args);
        }
        const target = toGLenum(args[0]);
        const level = toGLint(args[1]);
        const internalformat = toGLenum(args[2]);
        const x = toGLint(args[3]);
        const y = toGLint(args[4]);
        const w = toGLint(args[5]);
        const h = toGLint(args[6]);
        const border = toGLint(args[7]);
        if (w > maxDim || h > maxDim) {
          throw new _RangeError(`WebGL copyTexImage2D dimensions (${w}x${h}) exceed maximum ${maxDim}.`);
        }
        if (level < 0 || level >= MAX_WEBGL_MIP_LEVELS) {
          throw new _RangeError(`WebGL copyTexImage2D level (${level}) out of bounds.`);
        }
        const bytes = w > 0 && h > 0 ? w * h * webglBytesPerPixel(internalformat) : 0;
        if (bytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL copyTexImage2D allocation (${bytes} bytes) exceeds per-texture limit.`);
        }
        const tex = getBound(this, textureBindingForTarget(target));
        const update = prepareTextureSlot(tex, `${target}:${level}`, bytes, "WebGL copyTexImage2D");
        try {
          const res = _ReflectApply(orig, this, [target, level, internalformat, x, y, w, h, border]);
          update.commit();
          return res;
        } catch (err) {
          update.rollback();
          throw err;
        }
      };
    });

    wrapMethod("texStorage2D", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 5) {
          return _ReflectApply(orig, this, args);
        }
        const target = toGLenum(args[0]);
        const levels = toGLint(args[1]);
        const internalformat = toGLenum(args[2]);
        const w = toGLint(args[3]);
        const h = toGLint(args[4]);
        if (w > maxDim || h > maxDim || levels < 1 || levels > MAX_WEBGL_MIP_LEVELS) {
          throw new _RangeError(`WebGL texStorage2D (${w}x${h}, levels=${levels}) exceeds safety limits.`);
        }
        const faces = target === 0x8513 ? 6 : 1;
        const bytes = w > 0 && h > 0 ? estimateWebglMipChainBytes(w, h, 1, levels, webglBytesPerPixel(internalformat)) * faces : 0;
        if (bytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL texStorage2D allocation (${bytes} bytes) exceeds per-texture limit.`);
        }
        const tex = getBound(this, textureBindingForTarget(target));
        const update = prepareTextureSlot(tex, "storage", bytes, "WebGL texStorage2D");
        try {
          const res = _ReflectApply(orig, this, [target, levels, internalformat, w, h]);
          update.commit();
          return res;
        } catch (err) {
          update.rollback();
          throw err;
        }
      };
    });

    wrapMethod("texImage3D", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 10) {
          return _ReflectApply(orig, this, args);
        }
        const target = toGLenum(args[0]);
        const level = toGLint(args[1]);
        const internalformat = toGLenum(args[2]);
        const w = toGLint(args[3]);
        const h = toGLint(args[4]);
        const d = toGLint(args[5]);
        const border = toGLint(args[6]);
        const format = toGLenum(args[7]);
        const type = toGLenum(args[8]);
        if (w > maxDim || h > maxDim || d > MAX_WEBGL_3D_DEPTH || level < 0 || level >= MAX_WEBGL_MIP_LEVELS) {
          throw new _RangeError(`WebGL texImage3D (${w}x${h}x${d}) exceeds safety limits.`);
        }
        const bytes = w > 0 && h > 0 && d > 0 ? w * h * d * webglBytesPerPixel(internalformat, format, type) : 0;
        if (bytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL texImage3D allocation (${bytes} bytes) exceeds per-texture limit.`);
        }
        const src = args[9];
        if (isNativeTexImageSource(src) || isNativeSvgImage(src)) {
          assertSourceAreaWithinLimit(src, "WebGL texImage3D");
        }
        const cleanSrc =
          src === null || src === undefined || isNativeBufferSource(src) || isNativeTexImageSource(src)
            ? src
            : toGLint(src);
        const fwd =
          args.length >= 11
            ? [target, level, internalformat, w, h, d, border, format, type, cleanSrc, toGLenum(args[10])]
            : [target, level, internalformat, w, h, d, border, format, type, cleanSrc];
        const tex = getBound(this, textureBindingForTarget(target));
        const update = prepareTextureSlot(tex, `${target}:${level}`, bytes, "WebGL texImage3D");
        try {
          const res = _ReflectApply(orig, this, fwd);
          update.commit();
          return res;
        } catch (err) {
          update.rollback();
          throw err;
        }
      };
    });

    wrapMethod("texSubImage2D", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length >= 9) {
          const src = args[8];
          if (isNativeTexImageSource(src) || isNativeSvgImage(src)) {
            assertSourceAreaWithinLimit(src, "WebGL texSubImage2D");
          }
        } else if (args.length >= 7) {
          const src = args[6];
          if (isNativeTexImageSource(src) || isNativeSvgImage(src)) {
            assertSourceAreaWithinLimit(src, "WebGL texSubImage2D");
          }
        }
        return _ReflectApply(orig, this, args);
      };
    });

    wrapMethod("texSubImage3D", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length >= 11) {
          const src = args[10];
          if (isNativeTexImageSource(src) || isNativeSvgImage(src)) {
            assertSourceAreaWithinLimit(src, "WebGL texSubImage3D");
          }
        }
        return _ReflectApply(orig, this, args);
      };
    });

    wrapMethod("texStorage3D", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 6) {
          return _ReflectApply(orig, this, args);
        }
        const target = toGLenum(args[0]);
        const levels = toGLint(args[1]);
        const internalformat = toGLenum(args[2]);
        const w = toGLint(args[3]);
        const h = toGLint(args[4]);
        const d = toGLint(args[5]);
        if (w > maxDim || h > maxDim || d > MAX_WEBGL_3D_DEPTH || levels < 1 || levels > MAX_WEBGL_MIP_LEVELS) {
          throw new _RangeError(`WebGL texStorage3D (${w}x${h}x${d}, levels=${levels}) exceeds safety limits.`);
        }
        const bytes = w > 0 && h > 0 && d > 0 ? estimateWebglMipChainBytes(w, h, d, levels, webglBytesPerPixel(internalformat)) : 0;
        if (bytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL texStorage3D allocation (${bytes} bytes) exceeds per-texture limit.`);
        }
        const tex = getBound(this, textureBindingForTarget(target));
        const update = prepareTextureSlot(tex, "storage", bytes, "WebGL texStorage3D");
        try {
          const res = _ReflectApply(orig, this, [target, levels, internalformat, w, h, d]);
          update.commit();
          return res;
        } catch (err) {
          update.rollback();
          throw err;
        }
      };
    });

    wrapMethod("compressedTexImage2D", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 7) {
          return _ReflectApply(orig, this, args);
        }
        const target = toGLenum(args[0]);
        const level = toGLint(args[1]);
        const internalformat = toGLenum(args[2]);
        const w = toGLint(args[3]);
        const h = toGLint(args[4]);
        const border = toGLint(args[5]);
        if (w > maxDim || h > maxDim || level < 0 || level >= MAX_WEBGL_MIP_LEVELS) {
          throw new _RangeError(`WebGL compressedTexImage2D (${w}x${h}) exceeds safety limits.`);
        }
        let bytes = 0;
        let fwd: unknown[];
        if (_ArrayBufferIsView(args[6])) {
          bytes = bufferSourceByteLength(args[6]);
          const hasSrcOffset = args.length >= 8 && args[7] !== undefined;
          const hasSrcLen = args.length >= 9 && args[8] !== undefined;
          const srcOffset = hasSrcOffset ? toGLenum(args[7]) : 0;
          const srcLen = hasSrcLen ? toGLenum(args[8]) : 0;
          fwd = hasSrcLen
            ? [target, level, internalformat, w, h, border, args[6], srcOffset, srcLen]
            : hasSrcOffset
              ? [target, level, internalformat, w, h, border, args[6], srcOffset]
              : [target, level, internalformat, w, h, border, args[6]];
        } else {
          const imageSize = toGLint(args[6]);
          bytes = imageSize;
          fwd =
            args.length >= 8
              ? [target, level, internalformat, w, h, border, imageSize, toGLint(args[7])]
              : [target, level, internalformat, w, h, border, imageSize];
        }
        if (!_isFinite(bytes) || bytes < 0 || bytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL compressedTexImage2D allocation exceeds per-texture limit.`);
        }
        const tex = getBound(this, textureBindingForTarget(target));
        const update = prepareTextureSlot(tex, `${target}:${level}`, bytes, "WebGL compressedTexImage2D");
        try {
          const res = _ReflectApply(orig, this, fwd);
          update.commit();
          return res;
        } catch (err) {
          update.rollback();
          throw err;
        }
      };
    });

    wrapMethod("compressedTexImage3D", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 8) {
          return _ReflectApply(orig, this, args);
        }
        const target = toGLenum(args[0]);
        const level = toGLint(args[1]);
        const internalformat = toGLenum(args[2]);
        const w = toGLint(args[3]);
        const h = toGLint(args[4]);
        const d = toGLint(args[5]);
        const border = toGLint(args[6]);
        if (w > maxDim || h > maxDim || d > MAX_WEBGL_3D_DEPTH || level < 0 || level >= MAX_WEBGL_MIP_LEVELS) {
          throw new _RangeError(`WebGL compressedTexImage3D (${w}x${h}x${d}) exceeds safety limits.`);
        }
        let bytes = 0;
        let fwd: unknown[];
        if (_ArrayBufferIsView(args[7])) {
          bytes = bufferSourceByteLength(args[7]);
          const hasSrcOffset = args.length >= 9 && args[8] !== undefined;
          const hasSrcLen = args.length >= 10 && args[9] !== undefined;
          const srcOffset = hasSrcOffset ? toGLenum(args[8]) : 0;
          const srcLen = hasSrcLen ? toGLenum(args[9]) : 0;
          fwd = hasSrcLen
            ? [target, level, internalformat, w, h, d, border, args[7], srcOffset, srcLen]
            : hasSrcOffset
              ? [target, level, internalformat, w, h, d, border, args[7], srcOffset]
              : [target, level, internalformat, w, h, d, border, args[7]];
        } else {
          const imageSize = toGLint(args[7]);
          bytes = imageSize;
          fwd =
            args.length >= 9
              ? [target, level, internalformat, w, h, d, border, imageSize, toGLint(args[8])]
              : [target, level, internalformat, w, h, d, border, imageSize];
        }
        if (!_isFinite(bytes) || bytes < 0 || bytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL compressedTexImage3D allocation exceeds per-texture limit.`);
        }
        const tex = getBound(this, textureBindingForTarget(target));
        const update = prepareTextureSlot(tex, `${target}:${level}`, bytes, "WebGL compressedTexImage3D");
        try {
          const res = _ReflectApply(orig, this, fwd);
          update.commit();
          return res;
        } catch (err) {
          update.rollback();
          throw err;
        }
      };
    });

    wrapMethod("renderbufferStorage", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 4) {
          return _ReflectApply(orig, this, args);
        }
        const target = toGLenum(args[0]);
        const internalformat = toGLenum(args[1]);
        const w = toGLint(args[2]);
        const h = toGLint(args[3]);
        if (w > maxDim || h > maxDim) {
          throw new _RangeError(`WebGL renderbufferStorage (${w}x${h}) exceeds maximum ${maxDim}.`);
        }
        const bytes = w > 0 && h > 0 ? w * h * webglBytesPerPixel(internalformat) : 0;
        if (bytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL renderbufferStorage allocation (${bytes} bytes) exceeds per-buffer limit.`);
        }
        const rb = getBound(this, 0x8ca7 /* RENDERBUFFER_BINDING */);
        const update = rb ? webglBudget.prepareObjectUpdate(rb, bytes, "WebGL renderbufferStorage") : { commit() {}, rollback() {} };
        try {
          const res = _ReflectApply(orig, this, [target, internalformat, w, h]);
          update.commit();
          return res;
        } catch (err) {
          update.rollback();
          throw err;
        }
      };
    });

    wrapMethod("renderbufferStorageMultisample", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 5) {
          return _ReflectApply(orig, this, args);
        }
        const target = toGLenum(args[0]);
        const samples = toGLint(args[1]);
        const internalformat = toGLenum(args[2]);
        const w = toGLint(args[3]);
        const h = toGLint(args[4]);
        if (samples > MAX_WEBGL_MSAA_SAMPLES || w > maxDim || h > maxDim) {
          throw new _RangeError(`WebGL renderbufferStorageMultisample (${samples}x, ${w}x${h}) exceeds safety limits.`);
        }
        const effectiveSamples = _MathMax(1, samples);
        const bytes = w > 0 && h > 0 ? w * h * effectiveSamples * webglBytesPerPixel(internalformat) : 0;
        if (bytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL renderbufferStorageMultisample allocation (${bytes} bytes) exceeds per-buffer limit.`);
        }
        const rb = getBound(this, 0x8ca7 /* RENDERBUFFER_BINDING */);
        const update = rb
          ? webglBudget.prepareObjectUpdate(rb, bytes, "WebGL renderbufferStorageMultisample")
          : { commit() {}, rollback() {} };
        try {
          const res = _ReflectApply(orig, this, [target, samples, internalformat, w, h]);
          update.commit();
          return res;
        } catch (err) {
          update.rollback();
          throw err;
        }
      };
    });

    wrapMethod("generateMipmap", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 1) {
          return _ReflectApply(orig, this, args);
        }
        const target = toGLenum(args[0]);
        const tex = getBound(this, textureBindingForTarget(target));
        let update: { commit: () => void; rollback: () => void } = { commit() {}, rollback() {} };
        if (tex) {
          const slots = _ReflectApply(_WeakMapGet, texLevelBytes, [tex]) as Map<string, number> | undefined;
          const hasStorage = slots ? (_ReflectApply(_MapGet, slots, ["storage"]) as number | undefined) !== undefined : false;
          if (slots && !hasStorage) {
            let baseBytes = 0;
            if (target === 0x8513 /* TEXTURE_CUBE_MAP */) {
              for (let face = 0x8515; face <= 0x851a; face++) {
                baseBytes += (_ReflectApply(_MapGet, slots, [`${face}:0`]) as number | undefined) ?? 0;
              }
            } else {
              baseBytes = (_ReflectApply(_MapGet, slots, [`${target}:0`]) as number | undefined) ?? 0;
            }
            if (baseBytes > 0) {
              update = prepareTextureSlot(tex, `${target}:mipchain`, _MathCeil(baseBytes / 3), "WebGL generateMipmap");
            }
          }
        }
        try {
          const res = _ReflectApply(orig, this, [target]);
          update.commit();
          return res;
        } catch (err) {
          update.rollback();
          throw err;
        }
      };
    });

    wrapMethod("bufferData", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 3) {
          return _ReflectApply(orig, this, args);
        }
        const target = toGLenum(args[0]);
        const sizeOrData = args[1];
        const usage = toGLenum(args[2]);
        let bytes = 0;
        let fwd: unknown[];
        if (sizeOrData == null) {
          bytes = 0;
          fwd = [target, sizeOrData, usage];
        } else if (isNativeBufferSource(sizeOrData)) {
          bytes = bufferSourceByteLength(sizeOrData);
          const hasSrcOffset = args.length >= 4 && args[3] !== undefined;
          const hasLen = args.length >= 5 && args[4] !== undefined;
          const srcOffset = hasSrcOffset ? toGLenum(args[3]) : undefined;
          const len = hasLen ? toGLenum(args[4]) : undefined;
          if (len !== undefined && len > 0) {
            let bpe = 1;
            if (_ArrayBufferIsView(sizeOrData) && _typedArrayLenGet && bytes > 0) {
              try {
                const elemLen = _Number(_ReflectApply(_typedArrayLenGet, sizeOrData, []));
                if (_isFinite(elemLen) && elemLen > 0) bpe = bytes / elemLen;
              } catch {
                bpe = 1;
              }
            }
            bytes = _MathMin(bytes, _MathFloor(len * bpe));
          }
          fwd = hasLen
            ? [target, sizeOrData, usage, srcOffset ?? 0, len]
            : hasSrcOffset
              ? [target, sizeOrData, usage, srcOffset]
              : [target, sizeOrData, usage];
        } else {
          // Non-BufferSource values (numbers, numeric strings, valueOf objects) coerce to WebIDL GLsizeiptr.
          const rawSize = _Number(sizeOrData);
          bytes = _isFinite(rawSize) ? _MathTrunc(rawSize) : Infinity;
          fwd = [target, bytes, usage];
        }
        if (!_isFinite(bytes) || bytes < 0 || bytes > MAX_WEBGL_BUFFER_BYTES) {
          throw new _RangeError(`WebGL bufferData allocation (${bytes} bytes) exceeds maximum ${MAX_WEBGL_BUFFER_BYTES} bytes.`);
        }
        const buf = getBound(this, bufferBindingForTarget(target));
        const update = buf ? webglBudget.prepareObjectUpdate(buf, bytes, "WebGL bufferData") : { commit() {}, rollback() {} };
        try {
          const res = _ReflectApply(orig, this, fwd);
          update.commit();
          return res;
        } catch (err) {
          update.rollback();
          throw err;
        }
      };
    });

    wrapMethod("framebufferTexture2D", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 5) return _ReflectApply(orig, this, args);
        const target = toGLenum(args[0]);
        const attachment = toGLenum(args[1]);
        const textarget = toGLenum(args[2]);
        const tex = args[3];
        const level = toGLint(args[4]);
        const res = _ReflectApply(orig, this, [target, attachment, textarget, tex, level]);
        syncFramebufferAttachment(this, target, attachment);
        return res;
      };
    });

    wrapMethod("framebufferTextureLayer", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 5) return _ReflectApply(orig, this, args);
        const target = toGLenum(args[0]);
        const attachment = toGLenum(args[1]);
        const tex = args[2];
        const level = toGLint(args[3]);
        const layer = toGLint(args[4]);
        const res = _ReflectApply(orig, this, [target, attachment, tex, level, layer]);
        syncFramebufferAttachment(this, target, attachment);
        return res;
      };
    });

    wrapMethod("framebufferRenderbuffer", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 4) return _ReflectApply(orig, this, args);
        const target = toGLenum(args[0]);
        const attachment = toGLenum(args[1]);
        const rbTarget = toGLenum(args[2]);
        const rb = args[3];
        const res = _ReflectApply(orig, this, [target, attachment, rbTarget, rb]);
        syncFramebufferAttachment(this, target, attachment);
        return res;
      };
    });

    wrapMethod("bindBuffer", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 2) return _ReflectApply(orig, this, args);
        const target = toGLenum(args[0]);
        const buf = args[1];
        const res = _ReflectApply(orig, this, [target, buf]);
        if (target === 0x8893 /* ELEMENT_ARRAY_BUFFER */ && (isWebGL2 || (this && typeof this === "object" && _ReflectApply(_WeakSetHas, hasOesVaoExt, [this as object])))) {
          const vao = getBound(this, 0x85b5 /* VERTEX_ARRAY_BINDING */);
          if (vao) setContainerSlot(vao, "ebo", getBound(this, 0x8895 /* ELEMENT_ARRAY_BUFFER_BINDING */));
        }
        return res;
      };
    });

    wrapMethod("vertexAttribPointer", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 6) return _ReflectApply(orig, this, args);
        const index = toGLenum(args[0]);
        const res = _ReflectApply(orig, this, [index, args[1], args[2], args[3], args[4], args[5]]);
        if (isWebGL2 || (this && typeof this === "object" && _ReflectApply(_WeakSetHas, hasOesVaoExt, [this as object]))) {
          syncVaoAttribBinding(this, index);
        }
        return res;
      };
    });

    wrapMethod("vertexAttribIPointer", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 5) return _ReflectApply(orig, this, args);
        const index = toGLenum(args[0]);
        const res = _ReflectApply(orig, this, [index, args[1], args[2], args[3], args[4]]);
        syncVaoAttribBinding(this, index);
        return res;
      };
    });

    wrapMethod("bindBufferBase", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 3) return _ReflectApply(orig, this, args);
        const target = toGLenum(args[0]);
        const index = toGLenum(args[1]);
        const buf = args[2];
        const res = _ReflectApply(orig, this, [target, index, buf]);
        if (target === 0x8c8e /* TRANSFORM_FEEDBACK_BUFFER */) {
          syncTransformFeedbackBinding(this, index);
        }
        return res;
      };
    });

    wrapMethod("bindBufferRange", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 5) return _ReflectApply(orig, this, args);
        const target = toGLenum(args[0]);
        const index = toGLenum(args[1]);
        const buf = args[2];
        const res = _ReflectApply(orig, this, [target, index, buf, args[3], args[4]]);
        if (target === 0x8c8e /* TRANSFORM_FEEDBACK_BUFFER */) {
          syncTransformFeedbackBinding(this, index);
        }
        return res;
      };
    });

    if (!isWebGL2) {
      wrapMethod("getExtension", (orig) => {
        return function (this: unknown, name: unknown) {
          const nameStr = _String(name);
          const ext = _ReflectApply(orig, this, [nameStr]);
          const lowerName = _ReflectApply(_StringToLowerCase, nameStr, []);
          if (ext && typeof ext === "object" && lowerName === "webgl_draw_buffers") {
            if (this && typeof this === "object") _ReflectApply(_WeakSetAdd, hasDrawBuffersExt, [this as object]);
          }
          if (ext && typeof ext === "object" && lowerName === "oes_vertex_array_object") {
            if (this && typeof this === "object") _ReflectApply(_WeakSetAdd, hasOesVaoExt, [this as object]);
            const extProto = _ObjectGetPrototypeOf(ext) as object | null;
            const target = extProto && extProto !== Object.prototype ? extProto : (ext as object);
            if (!_ReflectApply(_WeakSetHas, wrappedVaoExts, [target])) {
              _ReflectApply(_WeakSetAdd, wrappedVaoExts, [target]);
              const delDesc = _ObjectGetOwnPropertyDescriptor(target, "deleteVertexArrayOES");
              if (delDesc && typeof delDesc.value === "function" && delDesc.configurable !== false) {
                const origDel = delDesc.value as (vao: unknown) => void;
                _ObjectDefineProperty(target, "deleteVertexArrayOES", {
                  configurable: false,
                  writable: false,
                  enumerable: delDesc.enumerable ?? true,
                  value(this: unknown, vao: unknown) {
                    const r = _ReflectApply(origDel, this, arguments);
                    releaseContainer(vao);
                    return r;
                  },
                });
              }
            }
          }
          return ext;
        };
      });
    }

    for (const delContainer of ["deleteFramebuffer", "deleteVertexArray", "deleteTransformFeedback"] as const) {
      wrapMethod(delContainer, (orig) => {
        return function (this: unknown, obj: unknown) {
          const res = _ReflectApply(orig, this, arguments);
          releaseContainer(obj);
          return res;
        };
      });
    }

    for (const delMethod of ["deleteTexture", "deleteRenderbuffer", "deleteBuffer"] as const) {
      wrapMethod(delMethod, (orig) => {
        return function (this: unknown, obj: unknown) {
          const res = _ReflectApply(orig, this, arguments);
          if (obj && typeof obj === "object") {
            _ReflectApply(_WeakSetAdd, deletedResources, [obj]);
            // Per OpenGL ES spec, deleting an object detaches it from currently bound containers
            // on this context, but unbound FBOs/VAOs/TransformFeedbacks continue retaining its VRAM.
            if (delMethod === "deleteTexture" || delMethod === "deleteRenderbuffer") {
              detachAllSlotsForResource(getBound(this, 0x8ca6 /* FRAMEBUFFER / DRAW_FRAMEBUFFER */), obj);
              if (isWebGL2) {
                detachAllSlotsForResource(getBound(this, 0x8caa /* READ_FRAMEBUFFER */), obj);
              }
            } else {
              // Per OpenGL ES 3.0 spec section 5.1.2, glDeleteBuffers detaches ELEMENT_ARRAY_BUFFER
              // from the currently bound VAO and inactive TransformFeedback slots, whereas generic
              // vertexAttribPointer bindings (`attr:*`) stay pinned until VAO deletion or rebind.
              if (isWebGL2 || (this && typeof this === "object" && _ReflectApply(_WeakSetHas, hasOesVaoExt, [this as object]))) {
                const boundVao = getBound(this, 0x85b5 /* VERTEX_ARRAY_BINDING */);
                if (boundVao) {
                  const vaoSlots = _ReflectApply(_WeakMapGet, containerSlots, [boundVao]) as Map<string, object> | undefined;
                  if (vaoSlots && _ReflectApply(_MapGet, vaoSlots, ["ebo"]) === obj) {
                    setContainerSlot(boundVao, "ebo", null);
                  }
                }
              }
              if (isWebGL2) {
                detachAllSlotsForResource(getBound(this, 0x8e25 /* TRANSFORM_FEEDBACK_BINDING */), obj);
              }
            }
            releaseIfDeletedAndUnretained(obj);
          }
          return res;
        };
      });
    }
  };

  if (typeof WebGLRenderingContext !== "undefined") {
    guardWebglProto(WebGLRenderingContext.prototype, false);
  }
  if (typeof WebGL2RenderingContext !== "undefined") {
    guardWebglProto(WebGL2RenderingContext.prototype, true);
  }

  return { graphics: graphicsBudget, webgl: webglBudget };
}
