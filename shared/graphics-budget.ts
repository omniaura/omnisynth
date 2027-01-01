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
export const MAX_IMAGE_BLOB_BYTES = 50 * 1024 * 1024;
export const MAX_LIVE_BLOB_URL_BYTES = 128 * 1024 * 1024;
export const MAX_SVG_INSPECT_BYTES = 2 * 1024 * 1024;
const SVG_PROBE_BYTES = 4096;
export const MAX_IMAGE_INSPECT_TIMEOUT_MS = 60_000;
export const MAX_PATH2D_SEGMENTS = 1_000_000;
export const PATH2D_BYTES_PER_SEGMENT = 24;
export const MAX_PATH2D_SVG_STRING_CHARS = 262_144;
export const PATH2D_BUDGET_BLOCK = 4096;

// Capture primordials at module load before any untrusted script executes.
const _Number = Number;
const _String = String;
const _Boolean = Boolean;
const _Error = Error;
const _RangeError = RangeError;
const _TypeError = TypeError;
const _isFinite = Number.isFinite;
const _isNaN = Number.isNaN;
const _parseInt = Number.parseInt;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathFloor = Math.floor;
const _MathCeil = Math.ceil;
const _MathTrunc = Math.trunc;
const _MathAbs = Math.abs;
const _MathTan = Math.tan;
const _MathSqrt = Math.sqrt;
const _MathPI = Math.PI;
const _Uint8Array = Uint8Array;
const _u8Set = Uint8Array.prototype.set;
const _u8Subarray = Uint8Array.prototype.subarray;
const _ArrayIsArray = Array.isArray;
const _ArrayBufferIsView = ArrayBuffer.isView;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const pushArr = <T>(arr: T[], value: T): void => {
  _ObjectDefineProperty(arr, arr.length, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
};
const setArrElem = <T>(arr: T[], idx: number, value: T): void => {
  _ObjectDefineProperty(arr, idx, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
};
const _ObjectFreeze = Object.freeze;
const _ObjectIsExtensible = Object.isExtensible;
const _ObjectPreventExtensions = Object.preventExtensions;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ReflectOwnKeys = Reflect.ownKeys;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectSetPrototypeOf = Object.setPrototypeOf;
const _ObjectPrototype = Object.prototype;
const _ObjectKeys = Object.keys;
const _ObjectGetOwnPropertyNames = Object.getOwnPropertyNames;
const _ObjectHasOwn = Object.prototype.hasOwnProperty;
const _DateGetTime = Date.prototype.getTime;
const _RegExpPrototype = RegExp.prototype;
const _RegExpSourceGet = _ObjectGetOwnPropertyDescriptor(RegExp.prototype, "source")?.get;
const _BooleanPrototype = Boolean.prototype;
const _BooleanValueOf = Boolean.prototype.valueOf;
const _NumberPrototype = Number.prototype;
const _NumberValueOf = Number.prototype.valueOf;
const _StringPrototype = String.prototype;
const _StringValueOf = String.prototype.valueOf;
const _BigIntValueOf = typeof BigInt !== "undefined" ? BigInt.prototype.valueOf : undefined;
const _BigIntToString = typeof BigInt !== "undefined" ? BigInt.prototype.toString : undefined;
const _BIGINT_ZERO = typeof BigInt === "function" ? BigInt(0) : null;
const _BIGINT_MAX_WORKLET_ABS = typeof BigInt === "function" ? (BigInt(1) << BigInt(65536)) : null;
const _BlobSizeGet =
  typeof Blob !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Blob.prototype, "size")?.get : undefined;
const _BlobTypeGet =
  typeof Blob !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Blob.prototype, "type")?.get : undefined;
const _FileNameGet =
  typeof File !== "undefined" ? _ObjectGetOwnPropertyDescriptor(File.prototype, "name")?.get : undefined;
const _ErrorProto = Error.prototype;
const _ErrorIsError =
  typeof (Error as unknown as { isError?: (v: unknown) => boolean }).isError === "function"
    ? (Error as unknown as { isError: (v: unknown) => boolean }).isError
    : null;
const _ObjectToString = Object.prototype.toString;
const _ObjectIsPrototypeOf = Object.prototype.isPrototypeOf;
const _DOMExceptionProto = typeof DOMException !== "undefined" ? DOMException.prototype : null;
const _DOMExceptionNameGet = _DOMExceptionProto
  ? _ObjectGetOwnPropertyDescriptor(_DOMExceptionProto, "name")?.get
  : undefined;
const _DOMExceptionMessageGet = _DOMExceptionProto
  ? _ObjectGetOwnPropertyDescriptor(_DOMExceptionProto, "message")?.get
  : undefined;
const _Proxy = Proxy;
const _ReflectApply = Reflect.apply;
const _ReflectConstruct = Reflect.construct;
const _ReflectDeleteProperty = Reflect.deleteProperty;
const _SymbolIterator = Symbol.iterator;
const _StringFromCharCode = String.fromCharCode;
const _StringFromCodePoint = String.fromCodePoint;
const _StringToLowerCase = String.prototype.toLowerCase;
const _StringSlice = String.prototype.slice;
const _StringIndexOf = String.prototype.indexOf;
const _StringLastIndexOf = String.prototype.lastIndexOf;
const _StringStartsWith = String.prototype.startsWith;
const _StringCharCodeAt = String.prototype.charCodeAt;
const _StringTrim = String.prototype.trim;
const _RegExpExec = RegExp.prototype.exec;
const _Promise = Promise;
const _PromiseThen = Promise.prototype.then;
const _PromiseReject = Promise.reject.bind(Promise);

/**
 * Invoke native `Promise.prototype.then` while temporarily shadowing own `constructor: undefined`
 * so ECMA-262 `SpeciesConstructor(promise, %Promise%)` returns `%Promise%` directly without
 * reading `Promise[Symbol.species]` or `Promise.prototype.constructor`.
 */
function safePromiseThen<T, R1 = T, R2 = never>(
  promise: PromiseLike<T>,
  onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
  onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
): Promise<R1 | R2> {
  let shadowed = false;
  let prevDesc: PropertyDescriptor | undefined;
  let hadOwn = false;
  try {
    if (promise && typeof promise === "object") {
      prevDesc = _ObjectGetOwnPropertyDescriptor(promise, "constructor");
      hadOwn = prevDesc !== undefined;
      if (!prevDesc || prevDesc.configurable !== false) {
        try {
          _ObjectDefineProperty(promise, "constructor", {
            value: undefined,
            configurable: true,
            writable: true,
            enumerable: false,
          });
          shadowed = true;
        } catch {
          /* non-extensible promise */
        }
      }
    }
    return _ReflectApply(_PromiseThen, promise, [onFulfilled, onRejected]) as Promise<R1 | R2>;
  } finally {
    if (shadowed) {
      try {
        if (hadOwn && prevDesc) {
          _ObjectDefineProperty(promise, "constructor", prevDesc);
        } else {
          _ReflectDeleteProperty(promise, "constructor");
        }
      } catch {
        /* ignore */
      }
    }
  }
}
const _URL = typeof URL === "function" ? URL : undefined;
const _URLHrefGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "href")?.get : undefined;
const _NodeBaseUriGet =
  typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "baseURI")?.get : undefined;
const _atob = typeof atob === "function" ? atob.bind(globalThis) : undefined;
const _TextEncoder = typeof TextEncoder === "function" ? TextEncoder : undefined;
const _structuredClone =
  typeof structuredClone === "function" ? structuredClone : undefined;
let activeStructuredCloneSanitizer: ((value: unknown, label: string) => unknown) | null = null;

/**
 * Clone and inspect a structured-cloneable payload (e.g. `AudioWorkletNode.processorOptions`)
 * using the active graphics-budget clone guard so `ImageData`, `ImageBitmap`, and
 * `OffscreenCanvas` surfaces cannot be cloned outside `graphicsBudget`.
 */
export function sanitizeUntrustedStructuredClone(value: unknown, label = "structuredClone"): unknown {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === "boolean" || t === "number" || t === "string" || t === "bigint") return value;
  if (activeStructuredCloneSanitizer) {
    return activeStructuredCloneSanitizer(value, label);
  }
  if (!_structuredClone) return value;
  const cloned = _ReflectApply(_structuredClone, globalThis, [value]);
  const MAX_SCAN = 65_536;
  const visited = new _WeakSet<object>();
  const stack: unknown[] = [cloned];
  const imgDataProto = typeof ImageData === "function" ? ImageData.prototype : undefined;
  const imgBitmapProto = typeof ImageBitmap === "function" ? ImageBitmap.prototype : undefined;
  const offscreenProto = typeof OffscreenCanvas === "function" ? OffscreenCanvas.prototype : undefined;
  const imgDataDataGet = imgDataProto ? _ObjectGetOwnPropertyDescriptor(imgDataProto, "data")?.get : undefined;
  const imgBitmapWidthGet = imgBitmapProto ? _ObjectGetOwnPropertyDescriptor(imgBitmapProto, "width")?.get : undefined;
  const imgBitmapClose = imgBitmapProto ? _ObjectGetOwnPropertyDescriptor(imgBitmapProto, "close")?.value : undefined;
  const offscreenWidthGet = offscreenProto ? _ObjectGetOwnPropertyDescriptor(offscreenProto, "width")?.get : undefined;
  const hasBrand = (obj: object, getter: ((this: unknown) => unknown) | undefined): boolean => {
    if (!getter) return false;
    try {
      _ReflectApply(getter, obj, []);
      return true;
    } catch {
      return false;
    }
  };
  let nodes = 0;
  let foundGraphics = false;
  let overflow = false;
  while (stack.length > 0) {
    const cur = stack[stack.length - 1];
    stack.length -= 1;
    if (!cur || typeof cur !== "object") continue;
    if (_ReflectApply(_WeakSetHas, visited, [cur])) continue;
    _ReflectApply(_WeakSetAdd, visited, [cur]);
    if (++nodes > MAX_SCAN) {
      overflow = true;
      break;
    }
    const isBitmap = hasBrand(cur, imgBitmapWidthGet);
    if (isBitmap || hasBrand(cur, imgDataDataGet) || hasBrand(cur, offscreenWidthGet)) {
      foundGraphics = true;
      if (isBitmap && typeof imgBitmapClose === "function") {
        try {
          _ReflectApply(imgBitmapClose, cur, []);
        } catch {
          /* ignore */
        }
      }
      continue;
    }
    if (_ArrayBufferIsView(cur)) continue;
    if (_abByteLengthGet) {
      try {
        _ReflectApply(_abByteLengthGet, cur, []);
        continue;
      } catch {
        /* not an ArrayBuffer */
      }
    }
    if (_MapSizeGet) {
      let isMap = false;
      try {
        _ReflectApply(_MapSizeGet, cur, []);
        isMap = true;
      } catch {
        isMap = false;
      }
      if (isMap) {
        const it = _ReflectApply(_MapEntries, cur, []) as IterableIterator<[unknown, unknown]>;
        for (;;) {
          const step = _ReflectApply(_MapEntriesIterNext, it, []) as IteratorResult<[unknown, unknown]>;
          if (step.done) break;
          pushArr(stack, step.value[0]);
          pushArr(stack, step.value[1]);
        }
        continue;
      }
    }
    if (typeof Set !== "undefined") {
      let isSet = false;
      try {
        const it = _ReflectApply(_SetValues, cur, []) as IterableIterator<unknown>;
        isSet = true;
        for (;;) {
          const step = _ReflectApply(_SetIterNext, it, []) as IteratorResult<unknown>;
          if (step.done) break;
          pushArr(stack, step.value);
        }
      } catch {
        isSet = false;
      }
      if (isSet) continue;
    }
    const isArr = _ArrayIsArray(cur);
    const keys = _ObjectGetOwnPropertyNames(cur);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (isArr && k === "length") continue;
      const val = (cur as Record<string, unknown>)[k];
      if (val && typeof val === "object") pushArr(stack, val);
    }
  }
  if (foundGraphics) {
    throw new _RangeError(`${label} cannot clone or transfer graphics surfaces outside the graphics memory budget.`);
  }
  if (overflow) {
    throw new _RangeError(`${label} payload exceeds maximum inspectable object graph size (${MAX_SCAN}).`);
  }
  return cloned;
}
const _teEncode = _TextEncoder ? _ObjectGetOwnPropertyDescriptor(_TextEncoder.prototype, "encode")?.value : undefined;
const _sharedTextEncoder = _TextEncoder ? new _TextEncoder() : undefined;
const _TextDecoder = typeof TextDecoder === "function" ? TextDecoder : undefined;
const _tdDecode = _TextDecoder ? _ObjectGetOwnPropertyDescriptor(_TextDecoder.prototype, "decode")?.value : undefined;
const _sharedUtf8Decoder = _TextDecoder ? new _TextDecoder("utf-8") : undefined;
const _sharedUtf8FatalDecoder = _TextDecoder ? new _TextDecoder("utf-8", { fatal: true }) : undefined;
const _sharedUtf16LeDecoder = _TextDecoder
  ? (() => {
      try {
        return new _TextDecoder("utf-16le");
      } catch {
        return undefined;
      }
    })()
  : undefined;
const _sharedUtf16BeDecoder = _TextDecoder
  ? (() => {
      try {
        return new _TextDecoder("utf-16be");
      } catch {
        return undefined;
      }
    })()
  : undefined;
const _fetch = typeof fetch === "function" ? fetch.bind(globalThis) : undefined;
const _AbortController = typeof AbortController === "function" ? AbortController : undefined;
const _abortControllerAbort = _AbortController
  ? _ObjectGetOwnPropertyDescriptor(_AbortController.prototype, "abort")?.value
  : undefined;
const _abortControllerSignalGet = _AbortController
  ? _ObjectGetOwnPropertyDescriptor(_AbortController.prototype, "signal")?.get
  : undefined;
const _setTimeout = typeof setTimeout === "function" ? setTimeout.bind(globalThis) : undefined;
const _clearTimeout = typeof clearTimeout === "function" ? clearTimeout.bind(globalThis) : undefined;
const _ResponseOkGet =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "ok")?.get : undefined;
const _ResponseBodyGet =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "body")?.get : undefined;
const _ResponseHeadersGet =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "headers")?.get : undefined;
const _ResponseArrayBuffer =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "arrayBuffer")?.value : undefined;
const _HeadersGet =
  typeof Headers !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Headers.prototype, "get")?.value : undefined;
const _ReadableStreamGetReader =
  typeof ReadableStream !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ReadableStream.prototype, "getReader")?.value : undefined;
const _ReaderRead =
  typeof ReadableStreamDefaultReader !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(ReadableStreamDefaultReader.prototype, "read")?.value
    : undefined;
const _ReaderCancel =
  typeof ReadableStreamDefaultReader !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(ReadableStreamDefaultReader.prototype, "cancel")?.value
    : undefined;
const _Blob = typeof Blob === "function" ? Blob : undefined;
const _File = typeof File === "function" ? File : undefined;
const _blobSizeGet = _Blob ? _ObjectGetOwnPropertyDescriptor(_Blob.prototype, "size")?.get : undefined;
const _blobTypeGet = _Blob ? _ObjectGetOwnPropertyDescriptor(_Blob.prototype, "type")?.get : undefined;
const _blobArrayBuffer = _Blob ? _ObjectGetOwnPropertyDescriptor(_Blob.prototype, "arrayBuffer")?.value : undefined;
const _blobSlice = _Blob ? _ObjectGetOwnPropertyDescriptor(_Blob.prototype, "slice")?.value : undefined;
const _Map = Map;
const _MapGet = Map.prototype.get;
const _MapSet = Map.prototype.set;
const _MapDelete = Map.prototype.delete;
const _MapKeys = Map.prototype.keys;
const _MapEntries = Map.prototype.entries;
const _MapValues = Map.prototype.values;
const _MapIterNext = (_ObjectGetPrototypeOf(new _Map().keys()) as { next: () => IteratorResult<unknown> }).next;
const _MapSizeGet = _ObjectGetOwnPropertyDescriptor(Map.prototype, "size")?.get;
const _Set = Set;
const _SetAdd = Set.prototype.add;
const _SetHas = Set.prototype.has;
const _SetDelete = Set.prototype.delete;
const _SetValues = Set.prototype.values;
const _SetSizeGet = _ObjectGetOwnPropertyDescriptor(Set.prototype, "size")?.get;
const _SetIterNext = (_ObjectGetPrototypeOf(new _Set().values()) as { next: () => IteratorResult<unknown> }).next;
const _MapEntriesIterNext = (_ObjectGetPrototypeOf(new _Map().entries()) as { next: () => IteratorResult<[unknown, unknown]> }).next;
const _WeakMap = WeakMap;
const _WeakMapGet = WeakMap.prototype.get;
const _WeakMapHas = WeakMap.prototype.has;
const _WeakMapSet = WeakMap.prototype.set;
const _WeakMapDelete = WeakMap.prototype.delete;
const _WeakSet = WeakSet;
const _WeakSetAdd = WeakSet.prototype.add;
const _WeakSetHas = WeakSet.prototype.has;
const protectedWorkletPorts = new _WeakSet<object>();
const closedWorkletPorts = new _WeakSet<object>();
const workletUserPortToNative = new _WeakMap<object, MessagePort>();
const workletPortPostCounts = new _WeakMap<object, number>();
const workletPortPostBytes = new _WeakMap<object, number>();
export const MAX_WORKLET_PORT_MESSAGES = 128;
export const MAX_WORKLET_PORT_MSG_BYTES = 16 * 1024 * 1024;
export const MAX_WORKLET_PORT_TOTAL_BYTES = 32 * 1024 * 1024;
export const MAX_WORKLET_PROCESSOR_OPTIONS_BYTES = 4 * 1024 * 1024;
const _MessagePortOnMessageGet =
  typeof MessagePort !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(MessagePort.prototype, "onmessage")?.get
    : undefined;
const isNativeMessagePort = (v: unknown): boolean => {
  if (!v || typeof v !== "object") return false;
  if (typeof _MessagePortOnMessageGet === "function") {
    try {
      _ReflectApply(_MessagePortOnMessageGet, v, []);
      return true;
    } catch {
      return false;
    }
  }
  return typeof MessagePort === "function" && v instanceof MessagePort;
};

/**
 * Mark an `AudioWorkletNode.prototype.port` instance as host-protected so untrusted code
 * cannot disentangle it via `MessagePort.prototype.close()` or `structuredClone` /
 * `postMessage` transfer lists before epoch teardown posts `"__omnisynth_stop__"`.
 */
export function registerProtectedWorkletPort(port: unknown): void {
  if (port && typeof port === "object") {
    _ReflectApply(_WeakSetAdd, protectedWorkletPorts, [port]);
  }
}

export function isProtectedWorkletPort(port: unknown): boolean {
  return Boolean(port && typeof port === "object" && _ReflectApply(_WeakSetHas, protectedWorkletPorts, [port]));
}

/**
 * Bind an exposed `AudioWorkletNode` facade `MessagePort` to its host-private native
 * `AudioWorkletNode` `MessagePort` so `MessagePort.prototype.postMessage` forwards
 * synchronously to the native port without exposing the native port to untrusted code
 * (where cross-origin `top.postMessage(..., [node.port])` could otherwise neuter it).
 */
export function registerWorkletPortBridge(userPort: unknown, nativePort: MessagePort): void {
  if (userPort && typeof userPort === "object" && nativePort && typeof nativePort === "object") {
    _ReflectApply(_WeakMapSet, workletUserPortToNative, [userPort, nativePort]);
  }
}

export function unregisterWorkletPortBridge(userPort: unknown): void {
  if (userPort && typeof userPort === "object") {
    _ReflectApply(_WeakMapDelete, workletUserPortToNative, [userPort]);
    _ReflectApply(_WeakSetAdd, closedWorkletPorts, [userPort]);
  }
}

/**
 * Estimate the structured-clone byte footprint of an AudioWorklet `MessagePort` or
 * `processorOptions` payload. Deduplicates shared backing `ArrayBuffer`s across
 * `TypedArray`/`DataView` sub-views (matching HTML `StructuredSerializeInternal` so a
 * 0- or 1-byte sub-view over a multi-MiB backing buffer bills the full backing buffer once,
 * while multi-frame wavetable arrays sharing one buffer are not over-billed), accounts for
 * `string`, `BigInt`, boxed `String`/`BigInt`, `Blob`, `RegExp.source`, `Error`/`DOMException`
 * (`name`/`message`/`stack`/`cause`), `Map`, `Set`, and plain object/array properties, and
 * fails closed (`limit + 1`) when traversal or collection bounds are exceeded.
 */
export function estimateWorkletPayloadBytes(
  root: unknown,
  limit: number,
  maxNodes = 64,
  maxDepth = 4,
): number {
  let total = 0;
  let visited = 0;
  const seen = new _WeakSet<object>();
  const addBigInt = (bi: bigint): void => {
    if (_BIGINT_ZERO === null) {
      total = limit + 1;
      return;
    }
    const abs = bi < _BIGINT_ZERO ? -bi : bi;
    if (_BIGINT_MAX_WORKLET_ABS !== null && abs >= _BIGINT_MAX_WORKLET_ABS) {
      total = limit + 1;
      return;
    }
    if (_BigIntToString) {
      try {
        const hex = _ReflectApply(_BigIntToString, abs, [16]) as string;
        total += _MathCeil(hex.length / 2);
        return;
      } catch {
        total = limit + 1;
        return;
      }
    }
    total = limit + 1;
  };
  const readBufferBytes = (
    buf: unknown,
    lenGet: ((this: unknown) => unknown) | undefined,
    maxLenGet: ((this: unknown) => unknown) | undefined,
  ): number | null => {
    if (!lenGet) return null;
    try {
      const len = _ReflectApply(lenGet, buf, []) as number;
      let cost = _isFinite(len) && len > 0 ? len : 0;
      if (maxLenGet) {
        try {
          const maxLen = _ReflectApply(maxLenGet, buf, []) as number;
          if (_isFinite(maxLen) && maxLen > cost) cost = maxLen;
        } catch {
          /* fixed-length or unsupported maxByteLength */
        }
      }
      return cost;
    } catch {
      return null;
    }
  };
  const billBackingBuffer = (buf: unknown): boolean => {
    if (!buf || typeof buf !== "object") return false;
    if (_ReflectApply(_WeakSetHas, seen, [buf as object])) return true;
    _ReflectApply(_WeakSetAdd, seen, [buf as object]);
    const abCost = readBufferBytes(buf, _abByteLengthGet, _abMaxByteLengthGet);
    if (abCost !== null) {
      total += abCost;
      return true;
    }
    const sabCost = readBufferBytes(buf, _sabByteLengthGet, _sabMaxByteLengthGet);
    if (sabCost !== null) {
      total += sabCost;
      return true;
    }
    return false;
  };
  const walk = (v: unknown, depth: number): void => {
    if (v === null || v === undefined) return;
    if (++visited > maxNodes || depth > maxDepth) {
      total = limit + 1;
      return;
    }
    if (total > limit) return;
    if (typeof v === "string") {
      total += v.length * 2;
      return;
    }
    if (typeof v === "bigint") {
      addBigInt(v);
      return;
    }
    if (typeof v !== "object") return;
    if (_ReflectApply(_WeakSetHas, seen, [v as object])) return;
    _ReflectApply(_WeakSetAdd, seen, [v as object]);
    const abCost = readBufferBytes(v, _abByteLengthGet, _abMaxByteLengthGet);
    if (abCost !== null) {
      total += abCost;
      return;
    }
    const sabCost = readBufferBytes(v, _sabByteLengthGet, _sabMaxByteLengthGet);
    if (sabCost !== null) {
      total += sabCost;
      return;
    }
    if (_typedArrayByteLengthGet) {
      try {
        const taLen = _ReflectApply(_typedArrayByteLengthGet, v, []) as number;
        let billedBuf = false;
        if (_typedArrayBufferGet) {
          try {
            const buf = _ReflectApply(_typedArrayBufferGet, v, []);
            billedBuf = billBackingBuffer(buf);
          } catch {
            /* ignore */
          }
        }
        if (!billedBuf && _isFinite(taLen) && taLen > 0) total += taLen;
        return;
      } catch {
        /* not a TypedArray */
      }
    }
    if (_dataViewByteLengthGet) {
      try {
        const dvLen = _ReflectApply(_dataViewByteLengthGet, v, []) as number;
        let billedBuf = false;
        if (_dataViewBufferGet) {
          try {
            const buf = _ReflectApply(_dataViewBufferGet, v, []);
            billedBuf = billBackingBuffer(buf);
          } catch {
            /* ignore */
          }
        }
        if (!billedBuf && _isFinite(dvLen) && dvLen > 0) total += dvLen;
        return;
      } catch {
        /* not a DataView */
      }
    }
    if (_BlobSizeGet) {
      try {
        const blobSize = _ReflectApply(_BlobSizeGet, v, []) as number;
        if (_isFinite(blobSize) && blobSize > 0) total += blobSize;
        if (_BlobTypeGet) {
          try {
            const blobType = _ReflectApply(_BlobTypeGet, v, []) as unknown;
            if (typeof blobType === "string") total += blobType.length * 2;
          } catch {
            /* ignore */
          }
        }
        if (_FileNameGet) {
          try {
            const fileName = _ReflectApply(_FileNameGet, v, []) as unknown;
            if (typeof fileName === "string") total += fileName.length * 2;
          } catch {
            /* not a File */
          }
        }
        return;
      } catch {
        /* not a Blob */
      }
    }
    if (_RegExpSourceGet) {
      try {
        const src = _ReflectApply(_RegExpSourceGet, v, []) as string;
        if (typeof src === "string") total += src.length * 2;
        return;
      } catch {
        /* not a RegExp */
      }
    }
    try {
      const sv = _ReflectApply(_StringValueOf, v, []) as string;
      if (typeof sv === "string") total += sv.length * 2;
      return;
    } catch {
      /* not a boxed String */
    }
    if (_BigIntValueOf) {
      try {
        const bi = _ReflectApply(_BigIntValueOf, v, []) as bigint;
        if (typeof bi === "bigint") addBigInt(bi);
        return;
      } catch {
        /* not a boxed BigInt */
      }
    }
    if (_MapSizeGet) {
      try {
        const mSize = _ReflectApply(_MapSizeGet, v, []) as number;
        if (mSize > maxNodes) {
          total = limit + 1;
          return;
        }
        const mIter = _ReflectApply(_MapEntries, v, []) as IterableIterator<[unknown, unknown]>;
        for (;;) {
          const step = _ReflectApply(_MapEntriesIterNext, mIter, []) as IteratorResult<[unknown, unknown]>;
          if (step.done) break;
          walk(step.value[0], depth + 1);
          if (total > limit) return;
          walk(step.value[1], depth + 1);
          if (total > limit) return;
        }
      } catch {
        /* not a Map */
      }
    }
    try {
      const sIter = _ReflectApply(_SetValues, v, []) as IterableIterator<unknown>;
      let sCount = 0;
      for (;;) {
        const step = _ReflectApply(_SetIterNext, sIter, []) as IteratorResult<unknown>;
        if (step.done) break;
        if (++sCount > maxNodes) {
          total = limit + 1;
          return;
        }
        walk(step.value, depth + 1);
        if (total > limit) return;
      }
    } catch {
      /* not a Set */
    }
    let isDomEx = false;
    let domExNameWalked = false;
    let domExMsgWalked = false;
    if (_DOMExceptionNameGet) {
      try {
        const deName = _ReflectApply(_DOMExceptionNameGet, v, []);
        isDomEx = true;
        domExNameWalked = true;
        walk(deName, depth + 1);
        if (total > limit) return;
        if (_DOMExceptionMessageGet) {
          domExMsgWalked = true;
          walk(_ReflectApply(_DOMExceptionMessageGet, v, []), depth + 1);
          if (total > limit) return;
        }
      } catch {
        if (isDomEx) {
          total = limit + 1;
          return;
        }
      }
    } else if (_DOMExceptionProto && _ReflectApply(_ObjectIsPrototypeOf, _DOMExceptionProto, [v])) {
      isDomEx = true;
    }
    let isErr = isDomEx;
    if (!isErr) {
      if (_ErrorIsError) {
        try {
          isErr = _ErrorIsError(v);
        } catch {
          isErr = false;
        }
      }
      if (!isErr) {
        try {
          isErr = _ReflectApply(_ObjectIsPrototypeOf, _ErrorProto, [v]);
        } catch {
          isErr = false;
        }
      }
      if (!isErr) {
        try {
          isErr = _ReflectApply(_ObjectToString, v, []) === "[object Error]";
        } catch {
          isErr = false;
        }
      }
    }
    if (isErr) {
      try {
        const errProps = ["name", "message", "stack", "cause", "errors"] as const;
        for (let ei = 0; ei < errProps.length; ei++) {
          const ep = errProps[ei];
          if ((ep === "name" && domExNameWalked) || (ep === "message" && domExMsgWalked)) continue;
          const desc = _ObjectGetOwnPropertyDescriptor(v, ep);
          const propVal = desc && "value" in desc ? desc.value : (v as Record<string, unknown>)[ep];
          // Reject non-string Error.{name,message,stack} before structuredClone() can invoke
          // ToString() / Symbol.toPrimitive mid-serialization on attacker objects.
          if ((ep === "name" || ep === "message" || ep === "stack") && propVal !== undefined && typeof propVal !== "string") {
            total = limit + 1;
            return;
          }
          walk(propVal, depth + 1);
          if (total > limit) return;
        }
      } catch {
        total = limit + 1;
        return;
      }
      if (total > limit) return;
    }
    let keys: string[];
    try {
      keys = _ObjectKeys(v);
    } catch {
      total = limit + 1;
      return;
    }
    if (keys.length > maxNodes) {
      total = limit + 1;
      return;
    }
    for (let i = 0; i < keys.length; i++) {
      total += keys[i].length * 2;
      if (total > limit) return;
      try {
        walk((v as Record<string, unknown>)[keys[i]], depth + 1);
      } catch {
        total = limit + 1;
        return;
      }
      if (total > limit) return;
    }
  };
  walk(root, 0);
  return total;
}

export function resolveWorkletPostTarget(port: unknown): MessagePort | undefined {
  if (!port || typeof port !== "object") return undefined;
  return _ReflectApply(_WeakMapGet, workletUserPortToNative, [port]) as MessagePort | undefined;
}
const _WeakRef = typeof WeakRef === "function" ? WeakRef : null;
const _WeakRefDeref = _WeakRef ? _ObjectGetOwnPropertyDescriptor(_WeakRef.prototype, "deref")?.value : undefined;
const _FinalizationRegistry = typeof FinalizationRegistry === "function" ? FinalizationRegistry : null;
const _frRegister = _FinalizationRegistry ? _FinalizationRegistry.prototype.register : null;
const _frUnregister = _FinalizationRegistry ? _FinalizationRegistry.prototype.unregister : null;
const _abByteLengthGet =
  typeof ArrayBuffer !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")?.get : undefined;
const _abMaxByteLengthGet =
  typeof ArrayBuffer !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ArrayBuffer.prototype, "maxByteLength")?.get : undefined;
const _sabByteLengthGet =
  typeof SharedArrayBuffer !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(SharedArrayBuffer.prototype, "byteLength")?.get
    : undefined;
const _sabMaxByteLengthGet =
  typeof SharedArrayBuffer !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(SharedArrayBuffer.prototype, "maxByteLength")?.get
    : undefined;
const _typedArrayProto = typeof Uint8Array !== "undefined" ? (_ObjectGetPrototypeOf(Uint8Array.prototype) as object | null) : null;
const _typedArrayByteLengthGet = _typedArrayProto
  ? _ObjectGetOwnPropertyDescriptor(_typedArrayProto, "byteLength")?.get
  : undefined;
const _typedArrayLenGet = _typedArrayProto ? _ObjectGetOwnPropertyDescriptor(_typedArrayProto, "length")?.get : undefined;
const _typedArrayByteOffsetGet = _typedArrayProto
  ? _ObjectGetOwnPropertyDescriptor(_typedArrayProto, "byteOffset")?.get
  : undefined;
const _typedArrayBufferGet = _typedArrayProto
  ? _ObjectGetOwnPropertyDescriptor(_typedArrayProto, "buffer")?.get
  : undefined;
const _dataViewByteLengthGet =
  typeof DataView !== "undefined" ? _ObjectGetOwnPropertyDescriptor(DataView.prototype, "byteLength")?.get : undefined;
const _dataViewByteOffsetGet =
  typeof DataView !== "undefined" ? _ObjectGetOwnPropertyDescriptor(DataView.prototype, "byteOffset")?.get : undefined;
const _dataViewBufferGet =
  typeof DataView !== "undefined" ? _ObjectGetOwnPropertyDescriptor(DataView.prototype, "buffer")?.get : undefined;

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
  const epochs = new _WeakMap<object, number>();
  const bumpEpoch = (target: object): void => {
    const cur = (_ReflectApply(_WeakMapGet, epochs, [target]) as number | undefined) ?? 0;
    _ReflectApply(_WeakMapSet, epochs, [target, cur + 1]);
  };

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
    bumpEpoch(target);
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
      const startEpoch = (_ReflectApply(_WeakMapGet, epochs, [target]) as number | undefined) ?? 0;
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
          const curEpoch = (_ReflectApply(_WeakMapGet, epochs, [target]) as number | undefined) ?? 0;
          if (curEpoch !== startEpoch) {
            // A re-entrant update already updated `records[target]` and `live` to a newer size;
            // only release our upfront reservation without clobbering the newer record or double-subtracting.
            if (reservedDelta > 0) {
              live = _MathMax(0, live - reservedDelta);
            }
            return;
          }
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
      bumpEpoch(target);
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
    // 1-byte sized formats
    case 0x8229: // R8
    case 0x8f94: // R8_SNORM
    case 0x8231: // R8I
    case 0x8232: // R8UI
    case 0x8d48: // STENCIL_INDEX8
      return 1;
    // 2-byte sized formats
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
    // Unsized 1-channel formats (`ALPHA` / `LUMINANCE` / `RED`): depend on `type`
    // (ANGLE/Metal expand unsized float/half-float textures up to RGBA32F/RGBA16F).
    case 0x1906: // ALPHA
    case 0x1909: // LUMINANCE
    case 0x1903: // RED
      if (type === 0x1406 /* FLOAT */ || type === 0x1405 /* UNSIGNED_INT */ || type === 0x1404 /* INT */) {
        return 16;
      }
      if (type === 0x140b /* HALF_FLOAT */ || type === 0x8d61 /* HALF_FLOAT_OES */ || type === 0x1403 /* UNSIGNED_SHORT */) {
        return 8;
      }
      return 1;
    // Unsized 2-channel formats (`LUMINANCE_ALPHA` / `RG`): depend on `type`.
    case 0x190a: // LUMINANCE_ALPHA
    case 0x8227: // RG
      if (type === 0x1406 /* FLOAT */ || type === 0x1405 /* UNSIGNED_INT */ || type === 0x1404 /* INT */) {
        return 16;
      }
      if (type === 0x140b /* HALF_FLOAT */ || type === 0x8d61 /* HALF_FLOAT_OES */ || type === 0x1403 /* UNSIGNED_SHORT */) {
        return 8;
      }
      return 2;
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

/** Estimate total VRAM bytes across `levels` mip levels of a 2D, 3D, or 2D-array texture. */
export function estimateWebglMipChainBytes(
  width: number,
  height: number,
  depth: number,
  levels: number,
  bpp: number,
  isArray = false,
): number {
  const safeLevels = _MathMax(1, _MathMin(MAX_WEBGL_MIP_LEVELS, _MathFloor(levels)));
  let total = 0;
  let w = _MathMax(1, _MathFloor(width));
  let h = _MathMax(1, _MathFloor(height));
  let d = _MathMax(1, _MathFloor(depth));
  for (let i = 0; i < safeLevels; i++) {
    total += w * h * d * bpp;
    if (w === 1 && h === 1 && (isArray || d === 1)) break;
    w = _MathMax(1, w >> 1);
    h = _MathMax(1, h >> 1);
    if (!isArray) d = _MathMax(1, d >> 1);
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

// --- Pre-decode encoded image dimension inspection (primordial-safe, zero prototype calls) ---

function imgU16le(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8);
}

function imgU16be(b: Uint8Array, o: number): number {
  return (b[o] << 8) | b[o + 1];
}

function imgU24le(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
}

function imgU32le(b: Uint8Array, o: number): number {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function imgI32le(b: Uint8Array, o: number): number {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) | 0;
}

function imgU32be(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function imgU64be(b: Uint8Array, o: number): number {
  return imgU32be(b, o) * 4294967296 + imgU32be(b, o + 4);
}

function imgMatch4(b: Uint8Array, o: number, c0: number, c1: number, c2: number, c3: number): boolean {
  return o + 4 <= b.length && b[o] === c0 && b[o + 1] === c1 && b[o + 2] === c2 && b[o + 3] === c3;
}

function isPngSignatureAt(b: Uint8Array, o: number): boolean {
  return (
    o + 24 <= b.length &&
    b[o] === 0x89 &&
    b[o + 1] === 0x50 &&
    b[o + 2] === 0x4e &&
    b[o + 3] === 0x47 &&
    b[o + 4] === 0x0d &&
    b[o + 5] === 0x0a &&
    b[o + 6] === 0x1a &&
    b[o + 7] === 0x0a &&
    imgMatch4(b, o + 12, 0x49, 0x48, 0x44, 0x52) && // IHDR
    imgU32be(b, o + 8) >= 13
  );
}

function detectXmlUtf16(b: Uint8Array): "utf16le" | "utf16be" | null {
  if (b.length < 2) return null;
  if (b[0] === 0xff && b[1] === 0xfe) return "utf16le";
  if (b[0] === 0xfe && b[1] === 0xff) return "utf16be";
  // XML 1.0 Appendix F auto-detects BOM-less UTF-16BE (`00 3C` / `00 <ws>`) and UTF-16LE (`3C 00` / `<ws> 00`).
  const lim = _MathMin(b.length, SVG_PROBE_BYTES);
  if (b[0] === 0x00) {
    let i = 0;
    while (i + 1 < lim && b[i] === 0x00) {
      const c = b[i + 1];
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c) {
        i += 2;
        continue;
      }
      if (c === 0x3c) return "utf16be";
      break;
    }
    if (i > 0 && i + 1 >= lim) return "utf16be";
  }
  if (b[1] === 0x00) {
    let i = 0;
    while (i + 1 < lim && b[i + 1] === 0x00) {
      const c = b[i];
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c) {
        i += 2;
        continue;
      }
      if (c === 0x3c) return "utf16le";
      break;
    }
    if (i > 0 && i + 1 >= lim) return "utf16le";
  }
  return null;
}

function looksLikeSvgOrXml(b: Uint8Array): boolean {
  const utf16 = detectXmlUtf16(b);
  if (utf16) {
    // UTF-16LE/BE (with or without BOM): inspect 16-bit code units for leading whitespace then '<'.
    const le = utf16 === "utf16le";
    const hasBom = b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff));
    const start = hasBom ? 2 : 0;
    let i = start;
    const lim = _MathMin(b.length, SVG_PROBE_BYTES);
    while (i + 1 < lim) {
      const cu = le ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1];
      if (cu === 0x20 || cu === 0x09 || cu === 0x0a || cu === 0x0d || cu === 0x0c) {
        i += 2;
        continue;
      }
      return cu === 0x3c;
    }
    // Fail closed when the entire probe window is whitespace so padded XML/SVG cannot slip past.
    return i > start;
  }
  let i = 0;
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) i = 3; // UTF-8 BOM
  const lim = _MathMin(b.length, SVG_PROBE_BYTES);
  while (i < lim) {
    const c = b[i];
    if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c) {
      i++;
      continue;
    }
    return c === 0x3c; // '<'
  }
  // Fail closed when the entire probe window is whitespace so padded XML/SVG cannot slip past.
  return b.length > 0;
}

function decodeXmlEntitiesOnce(raw: string): string {
  if ((_ReflectApply(_StringIndexOf, raw, ["&"]) as number) < 0) return raw;
  const len = raw.length;
  let out = "";
  for (let i = 0; i < len; ) {
    const c = _ReflectApply(_StringCharCodeAt, raw, [i]) as number;
    if (c !== 0x26) {
      out += _StringFromCharCode(c);
      i++;
      continue;
    }
    // Parse numeric character references (`&#...;` / `&#x...;`) in strictly linear O(N) time
    // with no length cap so arbitrary leading zeros (e.g. `&#0000000000000097;`) are always decoded.
    if (i + 2 < len && (_ReflectApply(_StringCharCodeAt, raw, [i + 1]) as number) === 0x23) {
      let j = i + 2;
      const firstAfterHash = _ReflectApply(_StringCharCodeAt, raw, [j]) as number;
      const isHex = firstAfterHash === 0x78 || firstAfterHash === 0x58;
      if (isHex) j++;
      let sawDigit = false;
      let cp = 0;
      let overflow = false;
      while (j < len) {
        const d = _ReflectApply(_StringCharCodeAt, raw, [j]) as number;
        let val = -1;
        if (d >= 0x30 && d <= 0x39) val = d - 0x30;
        else if (isHex && d >= 0x41 && d <= 0x46) val = d - 0x41 + 10;
        else if (isHex && d >= 0x61 && d <= 0x66) val = d - 0x61 + 10;
        if (val < 0) break;
        sawDigit = true;
        if (!overflow) {
          cp = cp * (isHex ? 16 : 10) + val;
          if (cp > 0x10ffff) overflow = true;
        }
        j++;
      }
      if (sawDigit && !overflow && j < len && (_ReflectApply(_StringCharCodeAt, raw, [j]) as number) === 0x3b) {
        try {
          out += _StringFromCodePoint(cp);
          i = j + 1;
          continue;
        } catch {
          /* fall through */
        }
      }
      // Advance past the scanned non-`&` digits in one step so pathological `&#0000...` stays O(N).
      out += _ReflectApply(_StringSlice, raw, [i, j]) as string;
      i = j;
      continue;
    }
    const semi = _ReflectApply(_StringIndexOf, raw, [";", i + 1]) as number;
    if (semi > i + 1 && semi - i <= 16) {
      const ref = _ReflectApply(_StringSlice, raw, [i + 1, semi]) as string;
      const lowerRef = _ReflectApply(_StringToLowerCase, ref, []) as string;
      if (lowerRef === "colon") {
        out += ":";
        i = semi + 1;
        continue;
      }
      if (lowerRef === "tab") {
        out += "\t";
        i = semi + 1;
        continue;
      }
      if (lowerRef === "newline") {
        out += "\n";
        i = semi + 1;
        continue;
      }
      if (lowerRef === "amp") {
        out += "&";
        i = semi + 1;
        continue;
      }
    }
    out += "&";
    i++;
  }
  return out;
}

/**
 * Linear O(N) stripper for XML comments (`<!--...-->`), processing instructions (`<?...?>`),
 * and CDATA section wrappers (`<![CDATA[` / `]]>`) so SVG `<style>` text reconstructed by
 * Blink's XML parser cannot split `data:` URLs across comment/PI/CDATA boundaries.
 */
function stripXmlMarkupNoise(raw: string): string {
  const len = raw.length;
  let out = "";
  let segStart = 0;
  let i = 0;
  while (i < len) {
    const c = _ReflectApply(_StringCharCodeAt, raw, [i]) as number;
    if (c === 0x3c /* < */ && i + 1 < len) {
      const next = _ReflectApply(_StringCharCodeAt, raw, [i + 1]) as number;
      if (
        next === 0x21 /* ! */ &&
        i + 8 < len &&
        (_ReflectApply(_StringSlice, raw, [i, i + 9]) as string) === "<![CDATA["
      ) {
        if (i > segStart) out += _ReflectApply(_StringSlice, raw, [segStart, i]) as string;
        const closeIdx = _ReflectApply(_StringIndexOf, raw, ["]]>", i + 9]) as number;
        if (closeIdx >= 0) {
          out += _ReflectApply(_StringSlice, raw, [i + 9, closeIdx]) as string;
          i = closeIdx + 3;
          segStart = i;
          continue;
        }
        out += _ReflectApply(_StringSlice, raw, [i + 9]) as string;
        return out;
      }
      if (
        next === 0x21 /* ! */ &&
        i + 3 < len &&
        (_ReflectApply(_StringCharCodeAt, raw, [i + 2]) as number) === 0x2d &&
        (_ReflectApply(_StringCharCodeAt, raw, [i + 3]) as number) === 0x2d
      ) {
        if (i > segStart) out += _ReflectApply(_StringSlice, raw, [segStart, i]) as string;
        const closeIdx = _ReflectApply(_StringIndexOf, raw, ["-->", i + 4]) as number;
        if (closeIdx < 0) return out;
        i = closeIdx + 3;
        segStart = i;
        continue;
      }
      if (next === 0x3f /* ? */) {
        if (i > segStart) out += _ReflectApply(_StringSlice, raw, [segStart, i]) as string;
        const closeIdx = _ReflectApply(_StringIndexOf, raw, ["?>", i + 2]) as number;
        if (closeIdx < 0) return out;
        i = closeIdx + 2;
        segStart = i;
        continue;
      }
    }
    i++;
  }
  if (segStart === 0) return raw;
  if (len > segStart) out += _ReflectApply(_StringSlice, raw, [segStart]) as string;
  return out;
}

function compactSvgInspectText(raw: string): string {
  let normalized = decodeXmlEntitiesOnce(decodeXmlEntitiesOnce(raw));
  if ((_ReflectApply(_StringIndexOf, normalized, ["\\"]) as number) >= 0) {
    normalized = unescapeCssText(normalized);
  }
  const lower = _ReflectApply(_StringToLowerCase, normalized, []) as string;
  let compact = "";
  let segStart = 0;
  for (let i = 0; i < lower.length; i++) {
    const c = _ReflectApply(_StringCharCodeAt, lower, [i]) as number;
    if (c <= 0x1f) {
      if (i > segStart) compact += _ReflectApply(_StringSlice, lower, [segStart, i]) as string;
      segStart = i + 1;
    }
  }
  if (lower.length > segStart) {
    compact = segStart === 0 ? lower : compact + (_ReflectApply(_StringSlice, lower, [segStart]) as string);
  }
  return compact;
}

const ALLOWED_SVG_CHARSETS: Record<string, true> = (() => {
  const m = _ObjectCreate(null) as Record<string, true>;
  m["utf-8"] = true;
  m["utf8"] = true;
  m["us-ascii"] = true;
  m["ascii"] = true;
  m["utf-16"] = true;
  m["utf-16le"] = true;
  m["utf-16be"] = true;
  m["unicode-1-1-utf-8"] = true;
  return m;
})();

function extractMimeCharset(mimeOrMeta: string | null | undefined): string | null {
  if (typeof mimeOrMeta !== "string" || !mimeOrMeta) return null;
  let pos = _ReflectApply(_StringIndexOf, mimeOrMeta, [";"]) as number;
  if (pos < 0) return null;
  const len = mimeOrMeta.length;
  const isHttpWs = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
  let foundCharset: string | null = null;
  while (pos >= 0 && pos < len) {
    let i = pos + 1;
    while (i < len && isHttpWs(_ReflectApply(_StringCharCodeAt, mimeOrMeta, [i]) as number)) i++;
    if (i >= len) break;
    const nameStart = i;
    while (i < len) {
      const c = _ReflectApply(_StringCharCodeAt, mimeOrMeta, [i]) as number;
      if (c === 0x3d /* = */ || c === 0x3b /* ; */) break;
      i++;
    }
    if (i >= len) break;
    const sep = _ReflectApply(_StringCharCodeAt, mimeOrMeta, [i]) as number;
    if (sep === 0x3b /* ; */) {
      pos = i;
      continue;
    }
    const rawKey = _ReflectApply(_StringTrim, _ReflectApply(_StringSlice, mimeOrMeta, [nameStart, i]), []) as string;
    const key = _ReflectApply(_StringToLowerCase, rawKey, []) as string;
    i++; // skip '='
    while (i < len && isHttpWs(_ReflectApply(_StringCharCodeAt, mimeOrMeta, [i]) as number)) i++;
    let val = "";
    if (i < len && (_ReflectApply(_StringCharCodeAt, mimeOrMeta, [i]) as number) === 0x22 /* " */) {
      // Quoted-string parameter value (WHATWG MIME Sniffing §4.4 / RFC 9110):
      // semicolons inside quotes do not terminate the parameter.
      i++;
      let closed = false;
      while (i < len) {
        const c = _ReflectApply(_StringCharCodeAt, mimeOrMeta, [i]) as number;
        if (c === 0x5c /* \ */) {
          if (i + 1 >= len) return "__invalid__";
          val += _ReflectApply(_StringSlice, mimeOrMeta, [i + 1, i + 2]) as string;
          i += 2;
          continue;
        }
        if (c === 0x22 /* " */) {
          closed = true;
          i++;
          break;
        }
        val += _ReflectApply(_StringSlice, mimeOrMeta, [i, i + 1]) as string;
        i++;
      }
      if (!closed) return "__invalid__";
      while (i < len && isHttpWs(_ReflectApply(_StringCharCodeAt, mimeOrMeta, [i]) as number)) i++;
      if (i < len && (_ReflectApply(_StringCharCodeAt, mimeOrMeta, [i]) as number) !== 0x3b /* ; */) {
        if (key === "charset") return "__invalid__";
        const nextSemi = _ReflectApply(_StringIndexOf, mimeOrMeta, [";", i]) as number;
        pos = nextSemi;
      } else {
        pos = i < len ? i : -1;
      }
    } else {
      const valStart = i;
      const nextSemi = _ReflectApply(_StringIndexOf, mimeOrMeta, [";", i]) as number;
      const valEnd = nextSemi < 0 ? len : nextSemi;
      val = _ReflectApply(_StringTrim, _ReflectApply(_StringSlice, mimeOrMeta, [valStart, valEnd]), []) as string;
      if (val.length >= 2) {
        const first = _ReflectApply(_StringCharCodeAt, val, [0]) as number;
        const last = _ReflectApply(_StringCharCodeAt, val, [val.length - 1]) as number;
        if (first === 0x27 && last === 0x27) {
          val = _ReflectApply(_StringTrim, _ReflectApply(_StringSlice, val, [1, val.length - 1]), []) as string;
        }
      }
      pos = nextSemi;
    }
    if (key === "charset") {
      const lowerVal = _ReflectApply(_StringToLowerCase, _ReflectApply(_StringTrim, val, []), []) as string;
      if (!lowerVal) return "__invalid__";
      if (foundCharset !== null && foundCharset !== lowerVal) {
        return "__conflicting__";
      }
      foundCharset = lowerVal;
    }
  }
  return foundCharset;
}

function inspectXmlDeclaredEncoding(text: string): { ok: true } | { ok: false; reason: string } {
  const MAX_XML_DECL_CHARS = 4096;
  const head = _ReflectApply(_StringSlice, text, [0, MAX_XML_DECL_CHARS]) as string;
  const lower = _ReflectApply(_StringToLowerCase, head, []) as string;
  const xmlIdx = _ReflectApply(_StringIndexOf, lower, ["<?xml"]) as number;
  if (xmlIdx < 0) return { ok: true };
  for (let prefixIdx = 0; prefixIdx < xmlIdx; prefixIdx++) {
    const ch = _ReflectApply(_StringCharCodeAt, lower, [prefixIdx]) as number;
    if (ch !== 0xfeff && ch !== 0x20 && ch !== 0x09 && ch !== 0x0a && ch !== 0x0d) {
      return { ok: true };
    }
  }
  const closeIdx = _ReflectApply(_StringIndexOf, lower, ["?>", xmlIdx + 5]) as number;
  if (closeIdx < 0) {
    return { ok: false, reason: "SVG payload has oversized or unterminated XML declaration" };
  }
  const decl = _ReflectApply(_StringSlice, lower, [xmlIdx + 5, closeIdx]) as string;
  const encIdx = _ReflectApply(_StringIndexOf, decl, ["encoding"]) as number;
  if (encIdx < 0) return { ok: true };
  let p = encIdx + 8;
  while (p < decl.length) {
    const ch = _ReflectApply(_StringCharCodeAt, decl, [p]) as number;
    if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) p++;
    else break;
  }
  if (p >= decl.length || (_ReflectApply(_StringCharCodeAt, decl, [p]) as number) !== 0x3d) {
    return { ok: true };
  }
  p++;
  while (p < decl.length) {
    const ch = _ReflectApply(_StringCharCodeAt, decl, [p]) as number;
    if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) p++;
    else break;
  }
  if (p >= decl.length) return { ok: false, reason: "SVG payload has malformed XML encoding declaration" };
  const quote = _ReflectApply(_StringCharCodeAt, decl, [p]) as number;
  if (quote !== 0x22 && quote !== 0x27) {
    return { ok: false, reason: "SVG payload has malformed XML encoding declaration" };
  }
  const endQuote = _ReflectApply(_StringIndexOf, decl, [_StringFromCharCode(quote), p + 1]) as number;
  if (endQuote < 0) return { ok: false, reason: "SVG payload has unterminated XML encoding declaration" };
  const enc = _ReflectApply(_StringTrim, _ReflectApply(_StringSlice, decl, [p + 1, endQuote]), []) as string;
  if (!enc || !ALLOWED_SVG_CHARSETS[enc]) {
    return { ok: false, reason: `SVG payload declares unsupported XML encoding (${enc || "empty"})` };
  }
  return { ok: true };
}

function decodeSvgBytesStrictUtf8(bytes: Uint8Array): string | null {
  if (_sharedUtf8FatalDecoder && _tdDecode) {
    try {
      return _ReflectApply(_tdDecode, _sharedUtf8FatalDecoder, [bytes]) as string;
    } catch {
      return null;
    }
  }
  return decodeSvgBytes(bytes, "utf8");
}

function decodeSvgBytes(bytes: Uint8Array, mode: "utf8" | "utf16le" | "utf16be"): string {
  if (mode === "utf16le") {
    if (_sharedUtf16LeDecoder && _tdDecode) {
      return _ReflectApply(_tdDecode, _sharedUtf16LeDecoder, [bytes]) as string;
    }
    const start = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe ? 2 : 0;
    let out = "";
    for (let i = start; i + 1 < bytes.length; i += 2) out += _StringFromCharCode(bytes[i] | (bytes[i + 1] << 8));
    return out;
  }
  if (mode === "utf16be") {
    if (_sharedUtf16BeDecoder && _tdDecode) {
      return _ReflectApply(_tdDecode, _sharedUtf16BeDecoder, [bytes]) as string;
    }
    const start = bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff ? 2 : 0;
    let out = "";
    for (let i = start; i + 1 < bytes.length; i += 2) out += _StringFromCharCode((bytes[i] << 8) | bytes[i + 1]);
    return out;
  }
  if (_sharedUtf8Decoder && _tdDecode) {
    return _ReflectApply(_tdDecode, _sharedUtf8Decoder, [bytes]) as string;
  }
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += _StringFromCharCode(bytes[i]);
  return out;
}

function hasNestedMarkupInSvgStyle(raw: string): boolean {
  const len = raw.length;
  const isNameChar = (c: number): boolean =>
    (c >= 0x41 && c <= 0x5a) ||
    (c >= 0x61 && c <= 0x7a) ||
    (c >= 0x30 && c <= 0x39) ||
    c === 0x5f ||
    c === 0x2d ||
    c === 0x2e ||
    c === 0x3a ||
    c >= 0x80;
  const isStyleLocalName = (name: string): boolean => {
    const colon = _ReflectApply(_StringLastIndexOf, name, [":"]) as number;
    const local = colon >= 0 ? (_ReflectApply(_StringSlice, name, [colon + 1]) as string) : name;
    return (_ReflectApply(_StringToLowerCase, local, []) as string) === "style";
  };
  let i = 0;
  let inStyle = false;
  while (i < len) {
    const c = _ReflectApply(_StringCharCodeAt, raw, [i]) as number;
    if (c !== 0x3c /* < */) {
      i++;
      continue;
    }
    if (i + 1 >= len) {
      if (inStyle) return true;
      break;
    }
    const next = _ReflectApply(_StringCharCodeAt, raw, [i + 1]) as number;
    if (
      next === 0x21 /* ! */ &&
      i + 8 < len &&
      (_ReflectApply(_StringSlice, raw, [i, i + 9]) as string) === "<![CDATA["
    ) {
      const closeIdx = _ReflectApply(_StringIndexOf, raw, ["]]>", i + 9]) as number;
      if (closeIdx < 0) return inStyle;
      i = closeIdx + 3;
      continue;
    }
    if (
      next === 0x21 /* ! */ &&
      i + 3 < len &&
      (_ReflectApply(_StringCharCodeAt, raw, [i + 2]) as number) === 0x2d &&
      (_ReflectApply(_StringCharCodeAt, raw, [i + 3]) as number) === 0x2d
    ) {
      const closeIdx = _ReflectApply(_StringIndexOf, raw, ["-->", i + 4]) as number;
      if (closeIdx < 0) return inStyle;
      i = closeIdx + 3;
      continue;
    }
    if (next === 0x3f /* ? */) {
      const closeIdx = _ReflectApply(_StringIndexOf, raw, ["?>", i + 2]) as number;
      if (closeIdx < 0) return inStyle;
      i = closeIdx + 2;
      continue;
    }
    if (inStyle) {
      if (next !== 0x2f /* / */) return true;
      let p = i + 2;
      while (p < len && isNameChar(_ReflectApply(_StringCharCodeAt, raw, [p]) as number)) p++;
      const closeName = _ReflectApply(_StringSlice, raw, [i + 2, p]) as string;
      if (!isStyleLocalName(closeName)) return true;
      while (p < len) {
        const wc = _ReflectApply(_StringCharCodeAt, raw, [p]) as number;
        if (wc === 0x20 || wc === 0x09 || wc === 0x0a || wc === 0x0d) p++;
        else break;
      }
      if (p >= len || (_ReflectApply(_StringCharCodeAt, raw, [p]) as number) !== 0x3e /* > */) return true;
      inStyle = false;
      i = p + 1;
      continue;
    }
    if (next === 0x2f || next === 0x21) {
      i++;
      continue;
    }
    let p = i + 1;
    while (p < len && isNameChar(_ReflectApply(_StringCharCodeAt, raw, [p]) as number)) p++;
    const tagName = _ReflectApply(_StringSlice, raw, [i + 1, p]) as string;
    if (tagName.length > 0 && isStyleLocalName(tagName)) {
      let quote = 0;
      let lastNonWs = 0;
      while (p < len) {
        const tc = _ReflectApply(_StringCharCodeAt, raw, [p]) as number;
        if (quote !== 0) {
          if (tc === quote) quote = 0;
          p++;
          continue;
        }
        if (tc === 0x22 || tc === 0x27) {
          quote = tc;
          lastNonWs = tc;
          p++;
          continue;
        }
        if (tc === 0x3e /* > */) {
          if (lastNonWs !== 0x2f /* / */) inStyle = true;
          p++;
          break;
        }
        if (tc !== 0x20 && tc !== 0x09 && tc !== 0x0a && tc !== 0x0d) lastNonWs = tc;
        p++;
      }
      i = p;
      continue;
    }
    i = p > i ? p : i + 1;
  }
  return false;
}

const MAX_SVG_USE_ELEMENTS = 64;
const MAX_SVG_USE_EXPANSION = 64;
const MAX_SVG_FILTERS = 16;
const MAX_SVG_FILTER_PRIMITIVES = 32;
const MAX_SVG_BLUR_STD_DEV = 64;
const MAX_SVG_CONVOLVE_ORDER = 9;
const MAX_SVG_CONVOLVE_KERNEL = 25;
const MAX_SVG_MORPHOLOGY_RADIUS = 32;
const MAX_SVG_TURBULENCE_OCTAVES = 8;

function decodeXmlAttrEntities(raw: string): string {
  if ((_ReflectApply(_StringIndexOf, raw, ["&"]) as number) < 0) return raw;
  let out = "";
  let i = 0;
  const len = raw.length;
  while (i < len) {
    const ch = _ReflectApply(_StringCharCodeAt, raw, [i]) as number;
    if (ch === 0x26 /* & */) {
      // Parse numeric character references (`&#...;` / `&#x...;`) in linear O(N) time with no
      // length cap so arbitrary leading zeros (e.g. `&#000000000000057;`) are always decoded.
      if (i + 2 < len && (_ReflectApply(_StringCharCodeAt, raw, [i + 1]) as number) === 0x23 /* # */) {
        let j = i + 2;
        const second = _ReflectApply(_StringCharCodeAt, raw, [j]) as number;
        const isHex = second === 0x78 /* x */ || second === 0x58 /* X */;
        if (isHex) j++;
        let sawDigit = false;
        let cp = 0;
        let overflow = false;
        while (j < len) {
          const d = _ReflectApply(_StringCharCodeAt, raw, [j]) as number;
          let val = -1;
          if (d >= 0x30 && d <= 0x39) val = d - 0x30;
          else if (isHex && d >= 0x41 && d <= 0x46) val = d - 0x41 + 10;
          else if (isHex && d >= 0x61 && d <= 0x66) val = d - 0x61 + 10;
          if (val < 0) break;
          sawDigit = true;
          if (!overflow) {
            cp = cp * (isHex ? 16 : 10) + val;
            if (cp > 0x10ffff) overflow = true;
          }
          j++;
        }
        if (sawDigit && !overflow && cp >= 1 && j < len && (_ReflectApply(_StringCharCodeAt, raw, [j]) as number) === 0x3b /* ; */) {
          try {
            out += _StringFromCodePoint(cp);
            i = j + 1;
            continue;
          } catch {
            /* fall through */
          }
        }
        out += _ReflectApply(_StringSlice, raw, [i, j]) as string;
        i = j;
        continue;
      }
      const semi = _ReflectApply(_StringIndexOf, raw, [";", i + 1]) as number;
      if (semi > i + 1 && semi - i <= 12) {
        const ent = _ReflectApply(_StringSlice, raw, [i + 1, semi]) as string;
        const lower = _ReflectApply(_StringToLowerCase, ent, []) as string;
        if (lower === "amp") { out += "&"; i = semi + 1; continue; }
        if (lower === "lt") { out += "<"; i = semi + 1; continue; }
        if (lower === "gt") { out += ">"; i = semi + 1; continue; }
        if (lower === "quot") { out += '"'; i = semi + 1; continue; }
        if (lower === "apos") { out += "'"; i = semi + 1; continue; }
      }
    }
    out += _ReflectApply(_StringSlice, raw, [i, i + 1]) as string;
    i++;
  }
  return out;
}

// Allow only absolute SVG length units and percentages; reject font-relative units
// (`em`, `rem`, `ex`, `ch`, `cap`, `ic`, `lh`, `rlh`) because `font-size` attributes or CSS
// can scale `1em`/`1rem` to arbitrary pixel dimensions bypassing static `<svg>`/`<filter>` caps.
const SVG_LENGTH_RE = /^\s*[+-]?(\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?\s*(px|pt|pc|in|cm|mm|q|%)?\s*$/i;
const SVG_NUM_TOKEN_RE = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/gi;
const SVG_NUM_LIST_RE = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:[\s,]+[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)*\s*$/i;

/**
 * Linear-time SVG 1.1 §8.3.9 path tokenizer supporting uppercase/lowercase exponents (`e`/`E`),
 * adjacent decimal-point numbers (`.1.1`), and compact 1-character elliptical-arc flags
 * (`A`/`a` large-arc-flag and sweep-flag at argument positions 3 and 4 mod 7).
 * Return `false` from `onToken` to stop scanning early.
 */
function scanSvgPathData(
  d: string,
  onToken: (kind: "cmd" | "num", token: string, curCmd: string, argIdx: number) => boolean | void,
): void {
  const len = d.length;
  let i = 0;
  let curCmd = "";
  let argIdx = 0;
  while (i < len) {
    const c = _ReflectApply(_StringCharCodeAt, d, [i]) as number;
    if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c || c === 0x2c) {
      i++;
      continue;
    }
    if (
      c === 0x4d || c === 0x6d || c === 0x4c || c === 0x6c || c === 0x48 || c === 0x68 ||
      c === 0x56 || c === 0x76 || c === 0x43 || c === 0x63 || c === 0x53 || c === 0x73 ||
      c === 0x51 || c === 0x71 || c === 0x54 || c === 0x74 || c === 0x41 || c === 0x61 ||
      c === 0x5a || c === 0x7a
    ) {
      const cmd = _ReflectApply(_StringSlice, d, [i, i + 1]) as string;
      curCmd = cmd;
      argIdx = 0;
      i++;
      if (onToken("cmd", cmd, curCmd, 0) === false) return;
      continue;
    }
    if ((curCmd === "A" || curCmd === "a") && (argIdx % 7 === 3 || argIdx % 7 === 4) && (c === 0x30 || c === 0x31)) {
      const flag = c === 0x30 ? "0" : "1";
      const idx = argIdx++;
      i++;
      if (onToken("num", flag, curCmd, idx) === false) return;
      continue;
    }
    const start = i;
    let p = i;
    if (c === 0x2b || c === 0x2d) p++;
    let hasDigits = false;
    while (p < len) {
      const dc = _ReflectApply(_StringCharCodeAt, d, [p]) as number;
      if (dc >= 0x30 && dc <= 0x39) {
        hasDigits = true;
        p++;
      } else {
        break;
      }
    }
    if (p < len && (_ReflectApply(_StringCharCodeAt, d, [p]) as number) === 0x2e) {
      p++;
      while (p < len) {
        const dc = _ReflectApply(_StringCharCodeAt, d, [p]) as number;
        if (dc >= 0x30 && dc <= 0x39) {
          hasDigits = true;
          p++;
        } else {
          break;
        }
      }
    }
    if (hasDigits) {
      if (p < len) {
        const ec = _ReflectApply(_StringCharCodeAt, d, [p]) as number;
        if (ec === 0x65 || ec === 0x45) {
          let ep = p + 1;
          if (ep < len) {
            const sc = _ReflectApply(_StringCharCodeAt, d, [ep]) as number;
            if (sc === 0x2b || sc === 0x2d) ep++;
          }
          let expDigits = false;
          while (ep < len) {
            const dc = _ReflectApply(_StringCharCodeAt, d, [ep]) as number;
            if (dc >= 0x30 && dc <= 0x39) {
              expDigits = true;
              ep++;
            } else {
              break;
            }
          }
          if (expDigits) p = ep;
        }
      }
      const numStr = _ReflectApply(_StringSlice, d, [start, p]) as string;
      const idx = argIdx++;
      i = p;
      if (onToken("num", numStr, curCmd, idx) === false) return;
      continue;
    }
    i++;
  }
}
const SVG_CSS_DISALLOWED_SIZE_PROP_RE =
  /(?:^|[;{}\s)/])(?:all|width|height|min-width|min-height|block-size|inline-size|min-block-size|min-inline-size|-webkit-logical-width|-webkit-logical-height|-webkit-min-logical-width|-webkit-min-logical-height|-webkit-max-logical-width|-webkit-max-logical-height|aspect-ratio|contain-intrinsic-size|contain-intrinsic-width|contain-intrinsic-height|contain-intrinsic-block-size|contain-intrinsic-inline-size|font-size|font-size-adjust|font|zoom|filter|backdrop-filter|-webkit-filter|-webkit-backdrop-filter|text-shadow|box-shadow|-webkit-box-shadow|transform|-webkit-transform|scale|translate|rotate|offset|offset-path|offset-distance|offset-position|offset-anchor|baseline-shift|r|rx|ry|cx|cy|x|y|d|stroke-width|stroke-miterlimit|letter-spacing|word-spacing)\s*:/i;
const SVG_CSS_URL_FUNC_RE = /(?:^|[^a-z0-9_-])url\s*\(/i;
const SVG_LOCAL_URL_REF_RE = /url\(\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^)\s'"]+))(?:\s*\)|\s*$)/gi;
const MAX_SVG_PATTERN_ELEMENTS = 16;
const MAX_SVG_MASK_ELEMENTS = 16;
const MAX_SVG_MARKER_ELEMENTS = 16;
const MAX_SVG_FEIMAGE_ELEMENTS = 16;
const MIN_SVG_PATTERN_USER_DIM = 4;
const MIN_SVG_PATTERN_USER_AREA = 64;
const MIN_SVG_PATTERN_BBOX_FRACTION = 0.05;
const MIN_SVG_PATTERN_BBOX_PERCENT = 5;
// Allow only explicit keyword values or a single local `#id` reference in SVG2 presentation `filter` attributes;
// reject CSS filter functions like `blur(99999px)` or `drop-shadow(...)` that bypass `<filter>` complexity caps.
const SVG_SAFE_FILTER_ATTR_RE =
  /^(?:none|inherit|initial|unset|revert|url\(\s*(?:"#[A-Za-z0-9_.:-]+"|'#[A-Za-z0-9_.:-]+'|#[A-Za-z0-9_.:-]+)\s*\))$/i;

const SVG_SMIL_ANIMATION_TAGS = new _Set<string>([
  "set",
  "animate",
  "animatetransform",
  "animatemotion",
  "animatecolor",
]);

function inspectSvgCssSizing(
  rawCss: string,
  label: string,
  opts?: { disallowUrl?: boolean },
): { ok: true } | { ok: false; reason: string } {
  if (!rawCss) return { ok: true };
  // Reject CSS backslash escapes (e.g. `w\69 dth:65536px`) so property names cannot be obfuscated.
  if ((_ReflectApply(_StringIndexOf, rawCss, ["\\"]) as number) >= 0) {
    return { ok: false, reason: `${label} contains disallowed CSS escape sequence` };
  }
  const stripped = stripCssComments(rawCss);
  if (_ReflectApply(_RegExpExec, SVG_CSS_DISALLOWED_SIZE_PROP_RE, [stripped]) !== null) {
    return { ok: false, reason: `${label} contains disallowed CSS sizing or font-size declaration` };
  }
  if (opts?.disallowUrl && _ReflectApply(_RegExpExec, SVG_CSS_URL_FUNC_RE, [stripped]) !== null) {
    return { ok: false, reason: `${label} contains disallowed CSS url() reference` };
  }
  return { ok: true };
}

function parseSvgLengthPx(
  raw: string,
): { kind: "empty" } | { kind: "auto" } | { kind: "invalid" } | { kind: "px"; value: number } | { kind: "percent"; value: number } {
  const decoded = decodeXmlAttrEntities(raw);
  const trimmed = _ReflectApply(_StringTrim, decoded, []) as string;
  if (!trimmed) return { kind: "empty" };
  if ((_ReflectApply(_StringToLowerCase, trimmed, []) as string) === "auto") return { kind: "auto" };
  const m = _ReflectApply(_RegExpExec, SVG_LENGTH_RE, [trimmed]) as RegExpExecArray | null;
  if (!m) return { kind: "invalid" };
  const unit = m[2] ? (_ReflectApply(_StringToLowerCase, m[2], []) as string) : "px";
  const numStr = _ReflectApply(_StringTrim, _ReflectApply(_StringSlice, trimmed, [0, trimmed.length - (m[2] ? m[2].length : 0)]), []) as string;
  const n = _Number(numStr);
  if (!_isFinite(n)) return { kind: "px", value: Infinity };
  const abs = _MathAbs(n);
  if (unit === "%") return { kind: "percent", value: abs };
  const scale =
    unit === "in" ? 96 :
    unit === "cm" ? 96 / 2.54 :
    unit === "mm" ? 96 / 25.4 :
    unit === "pt" ? 96 / 72 :
    unit === "pc" ? 16 :
    unit === "q" ? 96 / 101.6 :
    1;
  return { kind: "px", value: abs * scale };
}

function parseSvgNumbersStrict(raw: string, maxCount: number): { ok: true; nums: number[] } | { ok: false } {
  const decoded = decodeXmlAttrEntities(raw);
  const trimmed = _ReflectApply(_StringTrim, decoded, []) as string;
  if (!trimmed) return { ok: true, nums: [] };
  if (_ReflectApply(_RegExpExec, SVG_NUM_LIST_RE, [trimmed]) === null) {
    return { ok: false };
  }
  const out: number[] = [];
  SVG_NUM_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = _ReflectApply(_RegExpExec, SVG_NUM_TOKEN_RE, [trimmed]) as RegExpExecArray | null) !== null) {
    pushArr(out, _Number(m[0]));
    if (out.length >= maxCount) break;
  }
  return { ok: true, nums: out };
}

const MAX_SVG_TRANSFORM_FUNCS = 16;
const MAX_SVG_TRANSFORM_SCALE = 64;
const MAX_SVG_TRANSFORM_TRANSLATE = MAX_SURFACE_DIM * 4;
const MAX_SVG_DISPLACEMENT_SCALE = 256;
const MAX_SVG_LIGHTING_SURFACE_SCALE = 256;
const MIN_SVG_KERNEL_UNIT_LENGTH = 0.5;
const MAX_SVG_KERNEL_UNIT_LENGTH = 256;
const MAX_SVG_FILTERED_GEOM_COORD = MAX_SURFACE_DIM * 2;
const SVG_TRANSFORM_FUNC_RE = /([a-zA-Z]+)\s*\(([^)]*)\)/g;

function inspectSvgTransformAttr(
  raw: string,
  label: string,
): { ok: true; scale: number; minScale: number } | { ok: false; reason: string } {
  const decoded = decodeXmlAttrEntities(raw);
  const trimmed = _ReflectApply(_StringTrim, decoded, []) as string;
  if (!trimmed) return { ok: true, scale: 1, minScale: 1 };
  if ((_ReflectApply(_StringToLowerCase, trimmed, []) as string) === "none") return { ok: true, scale: 1, minScale: 1 };
  SVG_TRANSFORM_FUNC_RE.lastIndex = 0;
  let pos = 0;
  let funcCount = 0;
  let cumScale = 1;
  let cumMinScale = 1;
  let m: RegExpExecArray | null;
  while ((m = _ReflectApply(_RegExpExec, SVG_TRANSFORM_FUNC_RE, [trimmed]) as RegExpExecArray | null) !== null) {
    const gap = _ReflectApply(_StringTrim, _ReflectApply(_StringSlice, trimmed, [pos, m.index]), []) as string;
    if (gap && gap !== ",") {
      return { ok: false, reason: `${label} uses unsupported transform syntax` };
    }
    pos = m.index + m[0].length;
    if (++funcCount > MAX_SVG_TRANSFORM_FUNCS) {
      return { ok: false, reason: `${label} exceeds maximum transform function count (${MAX_SVG_TRANSFORM_FUNCS})` };
    }
    const fn = _ReflectApply(_StringToLowerCase, m[1], []) as string;
    const parsed = parseSvgNumbersStrict(m[2], 8);
    if (!parsed.ok || parsed.nums.length === 0) {
      return { ok: false, reason: `${label} uses invalid transform arguments` };
    }
    const nums = parsed.nums;
    for (let ni = 0; ni < nums.length; ni++) {
      if (!_isFinite(nums[ni])) {
        return { ok: false, reason: `${label} uses non-finite transform argument` };
      }
    }
    if (fn === "scale") {
      if (nums.length > 2) return { ok: false, reason: `${label} scale() has too many arguments` };
      const sx = _MathAbs(nums[0]);
      const sy = nums.length >= 2 ? _MathAbs(nums[1]) : sx;
      const factor = _MathMax(sx, sy);
      if (factor > MAX_SVG_TRANSFORM_SCALE) {
        return { ok: false, reason: `${label} scale() exceeds safety limit (${MAX_SVG_TRANSFORM_SCALE})` };
      }
      cumScale *= _MathMax(1, factor);
      cumMinScale *= _MathMin(1, _MathMin(sx, sy));
    } else if (fn === "matrix") {
      if (nums.length !== 6) return { ok: false, reason: `${label} matrix() requires 6 arguments` };
      const sx = _MathAbs(nums[0]) + _MathAbs(nums[1]);
      const sy = _MathAbs(nums[2]) + _MathAbs(nums[3]);
      const factor = _MathMax(sx, sy);
      if (factor > MAX_SVG_TRANSFORM_SCALE) {
        return { ok: false, reason: `${label} matrix() scale exceeds safety limit (${MAX_SVG_TRANSFORM_SCALE})` };
      }
      if (_MathAbs(nums[4]) > MAX_SVG_TRANSFORM_TRANSLATE || _MathAbs(nums[5]) > MAX_SVG_TRANSFORM_TRANSLATE) {
        return { ok: false, reason: `${label} matrix() translation exceeds safety limit` };
      }
      cumScale *= _MathMax(1, factor);
      const col1 = _MathSqrt(nums[0] * nums[0] + nums[1] * nums[1]);
      const col2 = _MathSqrt(nums[2] * nums[2] + nums[3] * nums[3]);
      const maxCol = _MathMax(col1, col2);
      const det = _MathAbs(nums[0] * nums[3] - nums[1] * nums[2]);
      const sMin = maxCol > 0 ? det / maxCol : 0;
      cumMinScale *= _MathMin(1, sMin);
    } else if (fn === "translate") {
      if (nums.length > 2) return { ok: false, reason: `${label} translate() has too many arguments` };
      if (_MathAbs(nums[0]) > MAX_SVG_TRANSFORM_TRANSLATE || (nums.length >= 2 && _MathAbs(nums[1]) > MAX_SVG_TRANSFORM_TRANSLATE)) {
        return { ok: false, reason: `${label} translate() exceeds safety limit` };
      }
    } else if (fn === "rotate") {
      if (nums.length !== 1 && nums.length !== 3) return { ok: false, reason: `${label} rotate() has invalid argument count` };
      if (nums.length === 3 && (_MathAbs(nums[1]) > MAX_SVG_TRANSFORM_TRANSLATE || _MathAbs(nums[2]) > MAX_SVG_TRANSFORM_TRANSLATE)) {
        return { ok: false, reason: `${label} rotate() pivot exceeds safety limit` };
      }
    } else if (fn === "skewx" || fn === "skewy") {
      if (nums.length !== 1) return { ok: false, reason: `${label} ${fn}() requires 1 argument` };
      const deg = _MathAbs(nums[0]) % 180;
      const dist90 = _MathAbs(deg - 90);
      if (dist90 < 1) {
        return { ok: false, reason: `${label} ${fn}() angle near 90deg exceeds safety limit` };
      }
      // tan(89deg) ≈ 57.3; cap cumulative shear/scale conservatively and fold the shear matrix's
      // singular-value lower bound (1 / sqrt(1 + s^2), matching det / maxCol in matrix()) into
      // cumMinScale so steep shears cannot collapse userSpaceOnUse <pattern> tiles below minimum bounds.
      const shear = _MathAbs(_MathTan((nums[0] * _MathPI) / 180));
      cumScale *= _MathMax(1, shear);
      cumMinScale *= 1 / _MathSqrt(1 + shear * shear);
    } else {
      return { ok: false, reason: `${label} uses unsupported transform function ${fn}()` };
    }
    if (!_isFinite(cumScale) || cumScale > MAX_SVG_TRANSFORM_SCALE) {
      return { ok: false, reason: `${label} cumulative transform scale exceeds safety limit (${MAX_SVG_TRANSFORM_SCALE})` };
    }
  }
  const tail = _ReflectApply(_StringTrim, _ReflectApply(_StringSlice, trimmed, [pos]), []) as string;
  if (tail || funcCount === 0) {
    return { ok: false, reason: `${label} uses unsupported transform syntax` };
  }
  return { ok: true, scale: cumScale, minScale: cumMinScale };
}

function inspectSvgComplexityAndBounds(text: string): { ok: true } | { ok: false; reason: string } {
  const len = text.length;
  let i = 0;
  let useCount = 0;
  let patternCount = 0;
  let maskCount = 0;
  let markerCount = 0;
  let feImageCount = 0;
  let filterCount = 0;
  let filterPrimCount = 0;
  let hasFilterRef = false;
  let hasOversizedGeom = false;
  let hasStyleTag = false;
  let rootSvgMaxW: number | null = null;
  let rootSvgMaxH: number | null = null;
  let rootSvgVbScale = 1;
  let rootMaxDrawVbScale = 1;
  let maxCumScale = 1;
  let globalMinElementScale = 1;
  const openStack: Array<{
    tag: string;
    ids: string[];
    cumScale: number;
    minScale: number;
    strokeWidth: number;
    inheritedMarkerIds: string[];
    inheritedMarkerMidIds: string[];
    inheritedPaintIds: string[];
  }> = [];
  const idDescendantStats = new _Map<
    string,
    { minRelScale: number; maxRelScale: number; maxStroke: number; maxVertices: number }
  >();
  const useInheritedRefs: Array<{
    targetId: string;
    callerScale: number;
    callerMinScale: number;
    callerStrokeWidth: number;
    ownerIds: string[];
    ownerEntries: Array<{ id: string; relScale: number; relMinScale: number }>;
    markerIds: string[];
    markerMidIds: string[];
    paintIds: string[];
  }> = [];
  const MAX_SVG_INHERITED_REF_IDS = 64;
  const mergeUniqueIds = (
    base: string[],
    added: string[],
  ): { ok: true; ids: string[] } | { ok: false; reason: string } => {
    if (added.length === 0) return { ok: true, ids: base };
    const out: string[] = [];
    for (let bi = 0; bi < base.length; bi++) pushArr(out, base[bi]);
    for (let ai = 0; ai < added.length; ai++) {
      const id = added[ai];
      let found = false;
      for (let oi = 0; oi < out.length; oi++) {
        if (out[oi] === id) {
          found = true;
          break;
        }
      }
      if (!found) {
        if (out.length >= MAX_SVG_INHERITED_REF_IDS) {
          return { ok: false, reason: `SVG inherited presentation reference count exceeds limit (${MAX_SVG_INHERITED_REF_IDS})` };
        }
        pushArr(out, id);
      }
    }
    return { ok: true, ids: out };
  };
  const edges = new _Map<
    string,
    Array<{ targetId: string; edgeScale: number; edgeMinScale: number; weight: number; markerStrokeScale: number; isPatternHref?: boolean }>
  >();
  const idScale = new _Map<string, number>();
  const directRefMinScale = new _Map<string, number>();
  const markerStrokeUnits = new _Map<string, boolean>();
  const symbolViewBoxes = new _Map<
    string,
    {
      vbW: number;
      vbH: number;
      maxVbW: number;
      maxVbH: number;
      symW: number | null;
      symH: number | null;
      symMinW: number | null;
      symMinH: number | null;
    }
  >();
  const useTargetViewports: Array<{
    targetId: string;
    useW: number | null;
    useH: number | null;
    useMinW: number | null;
    useMinH: number | null;
    callerScale: number;
    callerMinScale: number;
    ownerIds: string[];
  }> = [];
  interface PatternDecl {
    ids: string[];
    hrefTargets: string[];
    ownUnits: "userSpaceOnUse" | "objectBoundingBox" | null;
    ownWidth: string[] | null;
    ownHeight: string[] | null;
    ownViewBoxes: Array<{ vbW: number; vbH: number }> | null;
    hasOwnPatTransform: boolean;
    ownPatMinTransformScale: number;
    ownPatMaxTransformScale: number;
    parentCumScale: number;
    parentMinScale: number;
    baseCumScale: number;
  }
  const patternDecls: PatternDecl[] = [];
  const patternById = new _Map<string, PatternDecl>();
  const userSpacePatterns: Array<{
    ids: string[];
    w: number | null;
    h: number | null;
    pctW: number | null;
    pctH: number | null;
    patMinTransformScale: number;
  }> = [];
  const topUseTargets: Array<{
    targetId: string;
    callerScale: number;
    callerMinScale: number;
    weight: number;
    markerStrokeScale: number;
  }> = [];
  let hasRefEdges = false;

  const recordIdRef = (
    targetId: string,
    curElemIds: string[],
    curCumScale: number,
    curMinScale: number,
    weight = 1,
    markerStrokeScale = 1,
    isPatternHref = false,
  ) => {
    if (!targetId) return;
    hasRefEdges = true;
    const safeWeight = _isFinite(weight) && weight > 1 ? _MathMin(weight, MAX_SVG_USE_EXPANSION + 1) : 1;
    const safeMarkerStroke = _isFinite(markerStrokeScale) && markerStrokeScale > 1 ? markerStrokeScale : 1;
    const prevMin = _ReflectApply(_MapGet, directRefMinScale, [targetId]) as number | undefined;
    const safeCurMin = _MathMin(1, curMinScale);
    if (prevMin === undefined || safeCurMin < prevMin) {
      _ReflectApply(_MapSet, directRefMinScale, [targetId, safeCurMin]);
    }
    let hasOwnerId = false;
    for (let s = 0; s < openStack.length; s++) {
      const ancIds = openStack[s].ids;
      const ancScale = openStack[s].cumScale > 0 ? openStack[s].cumScale : 1;
      const ancMinScale = openStack[s].minScale > 0 ? openStack[s].minScale : 1;
      const edgeScale = _MathMax(1, curCumScale / ancScale);
      const edgeMinScale = _MathMin(1, curMinScale / ancMinScale);
      for (let ai = 0; ai < ancIds.length; ai++) {
        const ancId = ancIds[ai];
        hasOwnerId = true;
        let list = _ReflectApply(_MapGet, edges, [ancId]) as
          | Array<{ targetId: string; edgeScale: number; edgeMinScale: number; weight: number; markerStrokeScale: number; isPatternHref?: boolean }>
          | undefined;
        if (!list) {
          list = [];
          _ReflectApply(_MapSet, edges, [ancId, list]);
        }
        pushArr(list, { targetId, edgeScale, edgeMinScale, weight: safeWeight, markerStrokeScale: safeMarkerStroke, isPatternHref });
      }
    }
    for (let ei = 0; ei < curElemIds.length; ei++) {
      const elemId = curElemIds[ei];
      hasOwnerId = true;
      let list = _ReflectApply(_MapGet, edges, [elemId]) as
        | Array<{ targetId: string; edgeScale: number; edgeMinScale: number; weight: number; markerStrokeScale: number; isPatternHref?: boolean }>
        | undefined;
      if (!list) {
        list = [];
        _ReflectApply(_MapSet, edges, [elemId, list]);
      }
      pushArr(list, { targetId, edgeScale: 1, edgeMinScale: 1, weight: safeWeight, markerStrokeScale: safeMarkerStroke, isPatternHref });
    }
    if (!hasOwnerId) {
      pushArr(topUseTargets, {
        targetId,
        callerScale: _MathMax(1, curCumScale),
        callerMinScale: safeCurMin,
        weight: safeWeight,
        markerStrokeScale: safeMarkerStroke,
      });
    }
  };

  const extractSvgLocalFragment = (
    rawUrl: string,
    label: string,
  ): { ok: true; id: string | null } | { ok: false; reason: string } => {
    // Trim leading/trailing WHATWG C0 control + space (<= 0x20) on the whole URL value, then reject
    // any embedded C0/DEL control (including \t/\n/\r from XML character references like &#x09; that
    // WHATWG URL strips inside Blink's KURL) or percent-encoding (%XX that Blink decodes before
    // getElementById) so local #id references cannot diverge from exact-string DAG/scale/pattern maps.
    let start = 0;
    let end = rawUrl.length;
    while (start < end && (_ReflectApply(_StringCharCodeAt, rawUrl, [start]) as number) <= 0x20) start++;
    while (end > start && (_ReflectApply(_StringCharCodeAt, rawUrl, [end - 1]) as number) <= 0x20) end--;
    if (start >= end) return { ok: true, id: null };
    const trimmed = _ReflectApply(_StringSlice, rawUrl, [start, end]) as string;
    const hashIdx = _ReflectApply(_StringIndexOf, trimmed, ["#"]) as number;
    if (hashIdx < 0) return { ok: true, id: null };
    for (let ci = 0; ci < hashIdx; ci++) {
      const ch = _ReflectApply(_StringCharCodeAt, trimmed, [ci]) as number;
      if (ch <= 0x1f || ch === 0x7f) {
        return { ok: false, reason: `${label} contains disallowed control character in URL` };
      }
    }
    const frag = _ReflectApply(_StringSlice, trimmed, [hashIdx + 1]) as string;
    for (let ci = 0; ci < frag.length; ci++) {
      const ch = _ReflectApply(_StringCharCodeAt, frag, [ci]) as number;
      if (ch <= 0x1f || ch === 0x7f || ch === 0x25 /* % */) {
        return {
          ok: false,
          reason: `${label} contains disallowed control character or percent-encoding in local #fragment`,
        };
      }
    }
    const cleanFrag = _ReflectApply(_StringTrim, frag, []) as string;
    return { ok: true, id: cleanFrag || null };
  };

  const recordUrlRefsFromText = (
    rawVal: string,
    curElemIds: string[],
    curCumScale: number,
    curMinScale: number,
    weight = 1,
    markerStrokeScale = 1,
    collectedIds?: string[],
  ): { ok: true } | { ok: false; reason: string } => {
    SVG_LOCAL_URL_REF_RE.lastIndex = 0;
    let um: RegExpExecArray | null;
    while ((um = _ReflectApply(_RegExpExec, SVG_LOCAL_URL_REF_RE, [rawVal]) as RegExpExecArray | null) !== null) {
      const refRaw = um[1] ?? um[2] ?? um[3] ?? "";
      const extracted = extractSvgLocalFragment(refRaw, "SVG url() reference");
      if (!extracted.ok) return extracted;
      if (extracted.id) {
        recordIdRef(extracted.id, curElemIds, curCumScale, curMinScale, weight, markerStrokeScale);
        if (collectedIds) pushArr(collectedIds, extracted.id);
      }
    }
    return { ok: true };
  };

  const isWs = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
  const isNameChar = (c: number) =>
    (c >= 0x41 && c <= 0x5a) ||
    (c >= 0x61 && c <= 0x7a) ||
    (c >= 0x30 && c <= 0x39) ||
    c === 0x2d ||
    c === 0x5f ||
    c === 0x3a ||
    c === 0x2e ||
    c >= 0x80;

  while (i < len) {
    const lt = _ReflectApply(_StringIndexOf, text, ["<", i]) as number;
    if (lt < 0 || lt + 1 >= len) break;
    const next = _ReflectApply(_StringCharCodeAt, text, [lt + 1]) as number;
    if (next === 0x21 /* ! */) {
      if ((_ReflectApply(_StringSlice, text, [lt, lt + 4]) as string) === "<!--") {
        const end = _ReflectApply(_StringIndexOf, text, ["-->", lt + 4]) as number;
        if (end < 0) return { ok: false, reason: "SVG payload contains unterminated XML comment" };
        i = end + 3;
      } else if ((_ReflectApply(_StringSlice, text, [lt, lt + 9]) as string) === "<![CDATA[") {
        const end = _ReflectApply(_StringIndexOf, text, ["]]>", lt + 9]) as number;
        if (end < 0) return { ok: false, reason: "SVG payload contains unterminated CDATA section" };
        i = end + 3;
      } else {
        // Scan DOCTYPE / markup declarations respecting quoted strings and rejecting internal DTD subsets (`[`).
        let dPos = lt + 2;
        let dQuote = 0;
        let foundGt = false;
        while (dPos < len) {
          const dc = _ReflectApply(_StringCharCodeAt, text, [dPos]) as number;
          if (dQuote !== 0) {
            if (dc === dQuote) dQuote = 0;
          } else if (dc === 0x22 || dc === 0x27) {
            dQuote = dc;
          } else if (dc === 0x5b /* [ */) {
            return { ok: false, reason: "SVG payload contains disallowed internal DTD subset" };
          } else if (dc === 0x3e /* > */) {
            dPos++;
            foundGt = true;
            break;
          }
          dPos++;
        }
        if (!foundGt) return { ok: false, reason: "SVG payload contains unterminated markup declaration" };
        i = dPos;
      }
      continue;
    }
    if (next === 0x3f /* ? */) {
      const end = _ReflectApply(_StringIndexOf, text, ["?>", lt + 2]) as number;
      if (end < 0) return { ok: false, reason: "SVG payload contains unterminated processing instruction" };
      i = end + 2;
      continue;
    }
    const isClose = next === 0x2f /* / */;
    let p = isClose ? lt + 2 : lt + 1;
    const nameStart = p;
    while (p < len && isNameChar(_ReflectApply(_StringCharCodeAt, text, [p]) as number)) p++;
    if (p === nameStart) {
      i = lt + 1;
      continue;
    }
    const rawTag = _ReflectApply(_StringSlice, text, [nameStart, p]) as string;
    const colon = _ReflectApply(_StringLastIndexOf, rawTag, [":"]) as number;
    const localTag = _ReflectApply(_StringToLowerCase, colon >= 0 ? (_ReflectApply(_StringSlice, rawTag, [colon + 1]) as string) : rawTag, []) as string;

    if (isClose) {
      const gt = _ReflectApply(_StringIndexOf, text, [">", p]) as number;
      i = gt < 0 ? len : gt + 1;
      for (let s = openStack.length - 1; s >= 0; s--) {
        if (openStack[s].tag === localTag) {
          openStack.length = s;
          break;
        }
      }
      continue;
    }

    // Parse start-tag attributes cleanly, respecting single/double quotes and recording ALL
    // values per local attribute name so namespaced dummy attributes (e.g. `x:width="10" width="99999"`
    // or `x:href="" href="#a"`) can never shadow real SVG attributes.
    const attrs = _ObjectCreate(null) as Record<string, string[]>;
    let selfClosing = false;
    while (p < len) {
      while (p < len && isWs(_ReflectApply(_StringCharCodeAt, text, [p]) as number)) p++;
      if (p >= len) break;
      const c = _ReflectApply(_StringCharCodeAt, text, [p]) as number;
      if (c === 0x3e /* > */) {
        p++;
        break;
      }
      if (c === 0x2f /* / */) {
        selfClosing = true;
        p++;
        while (p < len && isWs(_ReflectApply(_StringCharCodeAt, text, [p]) as number)) p++;
        if (p < len && (_ReflectApply(_StringCharCodeAt, text, [p]) as number) === 0x3e) p++;
        break;
      }
      const aStart = p;
      while (p < len && isNameChar(_ReflectApply(_StringCharCodeAt, text, [p]) as number)) p++;
      if (p === aStart) {
        p++;
        continue;
      }
      const rawAttr = _ReflectApply(_StringSlice, text, [aStart, p]) as string;
      const aColon = _ReflectApply(_StringLastIndexOf, rawAttr, [":"]) as number;
      const attrName = _ReflectApply(_StringToLowerCase, aColon >= 0 ? (_ReflectApply(_StringSlice, rawAttr, [aColon + 1]) as string) : rawAttr, []) as string;
      while (p < len && isWs(_ReflectApply(_StringCharCodeAt, text, [p]) as number)) p++;
      let attrVal = "";
      if (p < len && (_ReflectApply(_StringCharCodeAt, text, [p]) as number) === 0x3d /* = */) {
        p++;
        while (p < len && isWs(_ReflectApply(_StringCharCodeAt, text, [p]) as number)) p++;
        if (p < len) {
          const q = _ReflectApply(_StringCharCodeAt, text, [p]) as number;
          if (q === 0x22 /* " */ || q === 0x27 /* ' */) {
            p++;
            const vStart = p;
            const vEnd = _ReflectApply(_StringIndexOf, text, [q === 0x22 ? '"' : "'", p]) as number;
            if (vEnd < 0) {
              attrVal = _ReflectApply(_StringSlice, text, [vStart]) as string;
              p = len;
            } else {
              attrVal = _ReflectApply(_StringSlice, text, [vStart, vEnd]) as string;
              p = vEnd + 1;
            }
          } else {
            const vStart = p;
            while (p < len) {
              const vc = _ReflectApply(_StringCharCodeAt, text, [p]) as number;
              if (isWs(vc) || vc === 0x3e || vc === 0x2f) break;
              p++;
            }
            attrVal = _ReflectApply(_StringSlice, text, [vStart, p]) as string;
          }
        }
      }
      let attrList = attrs[attrName];
      if (!attrList) {
        attrList = [];
        attrs[attrName] = attrList;
      }
      pushArr(attrList, attrVal);
    }
    i = p;

    if (localTag === "foreignobject") {
      return { ok: false, reason: "SVG payload contains disallowed <foreignObject> element" };
    }
    if (localTag === "view") {
      return { ok: false, reason: "SVG payload contains disallowed <view> element" };
    }
    if (_ReflectApply(_SetHas, SVG_SMIL_ANIMATION_TAGS, [localTag]) as boolean) {
      return { ok: false, reason: `SVG payload contains disallowed SMIL animation element <${localTag}>` };
    }
    const rawElemStyles = attrs.style;
    if (rawElemStyles) {
      for (let sti = 0; sti < rawElemStyles.length; sti++) {
        const cssCheck = inspectSvgCssSizing(decodeXmlAttrEntities(rawElemStyles[sti]), `SVG <${localTag}> style attribute`);
        if (!cssCheck.ok) return cssCheck;
      }
    }
    const rawElemFilters = attrs.filter;
    if (rawElemFilters) {
      for (let fi = 0; fi < rawElemFilters.length; fi++) {
        const decodedFilter = _ReflectApply(_StringTrim, decodeXmlAttrEntities(rawElemFilters[fi]), []) as string;
        if (decodedFilter && _ReflectApply(_RegExpExec, SVG_SAFE_FILTER_ATTR_RE, [decodedFilter]) === null) {
          return { ok: false, reason: `SVG <${localTag}> filter attribute uses disallowed filter syntax` };
        }
        if (decodedFilter) {
          const flLower = _ReflectApply(_StringToLowerCase, decodedFilter, []) as string;
          if (flLower !== "none" && flLower !== "inherit" && flLower !== "initial" && flLower !== "unset" && flLower !== "revert") {
            hasFilterRef = true;
          }
        }
      }
    }
    const parentCumScale = openStack.length > 0 ? openStack[openStack.length - 1].cumScale : 1;
    const parentMinScale = openStack.length > 0 ? openStack[openStack.length - 1].minScale : 1;
    let elemTransformScale = 1;
    let elemMinScale = 1;
    let patMinTransformScale = 1;
    let patMaxTransformScale = 1;
    let hasOwnPatTransform = false;
    const tfAttrNames = ["transform", "gradienttransform", "patterntransform"] as const;
    for (let tfa = 0; tfa < tfAttrNames.length; tfa++) {
      const tfAttr = tfAttrNames[tfa];
      const rawTransforms = attrs[tfAttr];
      if (rawTransforms) {
        for (let tfi = 0; tfi < rawTransforms.length; tfi++) {
          const tfCheck = inspectSvgTransformAttr(rawTransforms[tfi], `SVG <${localTag}> ${tfAttr} attribute`);
          if (!tfCheck.ok) return tfCheck;
          elemTransformScale = _MathMax(elemTransformScale, tfCheck.scale);
          elemMinScale = _MathMin(elemMinScale, tfCheck.minScale);
          if (tfAttr === "patterntransform") {
            hasOwnPatTransform = true;
            patMinTransformScale = _MathMin(patMinTransformScale, tfCheck.minScale);
            patMaxTransformScale = _MathMax(patMaxTransformScale, tfCheck.scale);
          }
        }
      }
    }
    let nextCumScale = parentCumScale * elemTransformScale;
    let nextMinScale = parentMinScale * elemMinScale;
    const parentStrokeWidth = openStack.length > 0 ? openStack[openStack.length - 1].strokeWidth : 1;
    let nextStrokeWidth = parentStrokeWidth;
    const rawStrokeWidths = attrs["stroke-width"];
    if (rawStrokeWidths && rawStrokeWidths.length > 0) {
      let maxSw = 0;
      for (let swi = 0; swi < rawStrokeWidths.length; swi++) {
        const parsedSw = parseSvgLengthPx(rawStrokeWidths[swi]);
        if (parsedSw.kind === "invalid") {
          hasOversizedGeom = true;
          maxSw = MAX_SVG_TRANSFORM_SCALE + 1;
        } else if (parsedSw.kind === "px") {
          if (!_isFinite(parsedSw.value) || parsedSw.value > MAX_SVG_FILTERED_GEOM_COORD) {
            hasOversizedGeom = true;
            maxSw = MAX_SVG_TRANSFORM_SCALE + 1;
          } else {
            maxSw = _MathMax(maxSw, parsedSw.value);
          }
        } else if (parsedSw.kind === "percent") {
          if (!_isFinite(parsedSw.value) || parsedSw.value > 400) {
            hasOversizedGeom = true;
            maxSw = MAX_SVG_TRANSFORM_SCALE + 1;
          } else {
            maxSw = _MathMax(maxSw, (parsedSw.value / 100) * MAX_SURFACE_DIM);
          }
        }
      }
      if (maxSw > 0) nextStrokeWidth = maxSw;
    }
    // Count shape vertices for `marker`/`marker-mid` fan-out accounting (both direct and inherited
    // via ancestor `<g marker-mid=...>` or `<use>`). Early-exits at `MAX_SVG_USE_EXPANSION + 1`.
    let elemMarkerVertexWeight = 1;
    if (attrs.d || attrs.points) {
      const rawD = attrs.d;
      if (rawD) {
        for (let di = 0; di < rawD.length; di++) {
          const decodedD = decodeXmlAttrEntities(rawD[di]);
          let hvCount = 0;
          let otherNumCount = 0;
          scanSvgPathData(decodedD, (kind, _tok, curCmd) => {
            if (kind !== "num") return;
            if (curCmd === "H" || curCmd === "h" || curCmd === "V" || curCmd === "v") hvCount++;
            else otherNumCount++;
            if (hvCount + _MathCeil(otherNumCount / 2) > MAX_SVG_USE_EXPANSION + 1) return false;
          });
          elemMarkerVertexWeight = _MathMax(elemMarkerVertexWeight, hvCount + _MathCeil(otherNumCount / 2));
        }
      }
      const rawPts = attrs.points;
      if (rawPts) {
        for (let pi = 0; pi < rawPts.length; pi++) {
          const decodedPts = decodeXmlAttrEntities(rawPts[pi]);
          SVG_NUM_TOKEN_RE.lastIndex = 0;
          let numCount = 0;
          while (_ReflectApply(_RegExpExec, SVG_NUM_TOKEN_RE, [decodedPts]) !== null) {
            numCount++;
            if (_MathCeil(numCount / 2) > MAX_SVG_USE_EXPANSION + 1) break;
          }
          elemMarkerVertexWeight = _MathMax(elemMarkerVertexWeight, _MathCeil(numCount / 2));
        }
      }
    }
    if (_isFinite(nextMinScale) && nextMinScale < globalMinElementScale) {
      globalMinElementScale = nextMinScale;
    }
    if (!_isFinite(nextCumScale) || nextCumScale > MAX_SVG_TRANSFORM_SCALE) {
      return {
        ok: false,
        reason: `SVG <${localTag}> cumulative nested transform scale exceeds safety limit (${MAX_SVG_TRANSFORM_SCALE})`,
      };
    }
    if (!hasOversizedGeom && localTag !== "filter" && !(_ReflectApply(_StringStartsWith, localTag, ["fe"]) as boolean)) {
      const isSvgEl = localTag === "svg";
      const geomAttrs = isSvgEl
        ? ([
            "x",
            "y",
            "stroke-width",
            "font-size",
            "textlength",
            "letter-spacing",
            "word-spacing",
            "baseline-shift",
          ] as const)
        : ([
            "width",
            "height",
            "r",
            "rx",
            "ry",
            "x",
            "y",
            "x1",
            "y1",
            "x2",
            "y2",
            "cx",
            "cy",
            "stroke-width",
            "font-size",
            "textlength",
            "letter-spacing",
            "word-spacing",
            "baseline-shift",
          ] as const);
      for (let gIdx = 0; gIdx < geomAttrs.length; gIdx++) {
        const geomAttr = geomAttrs[gIdx];
        const rawVals = attrs[geomAttr];
        if (!rawVals) continue;
        for (let gi = 0; gi < rawVals.length; gi++) {
          const parsedLen = parseSvgLengthPx(rawVals[gi]);
          if (
            parsedLen.kind === "invalid" ||
            (parsedLen.kind === "px" && (!_isFinite(parsedLen.value) || parsedLen.value > MAX_SVG_FILTERED_GEOM_COORD)) ||
            (parsedLen.kind === "percent" && (!_isFinite(parsedLen.value) || parsedLen.value > 400))
          ) {
            hasOversizedGeom = true;
            break;
          }
        }
        if (hasOversizedGeom) break;
      }
      if (!hasOversizedGeom && attrs["stroke-miterlimit"]) {
        const miterVals = attrs["stroke-miterlimit"];
        for (let mi = 0; mi < miterVals.length; mi++) {
          const decoded = _ReflectApply(_StringToLowerCase, _ReflectApply(_StringTrim, decodeXmlAttrEntities(miterVals[mi]), []), []) as string;
          if (decoded === "inherit" || decoded === "initial" || decoded === "unset" || decoded === "revert") continue;
          const num = _Number(decoded);
          if (!_isFinite(num) || num < 0 || num > 64) {
            hasOversizedGeom = true;
            break;
          }
        }
      }
      if (!hasOversizedGeom && attrs["font-size-adjust"]) {
        const fsaVals = attrs["font-size-adjust"];
        for (let fi = 0; fi < fsaVals.length; fi++) {
          const decoded = _ReflectApply(_StringToLowerCase, _ReflectApply(_StringTrim, decodeXmlAttrEntities(fsaVals[fi]), []), []) as string;
          if (
            decoded === "none" ||
            decoded === "inherit" ||
            decoded === "initial" ||
            decoded === "unset" ||
            decoded === "revert"
          ) {
            continue;
          }
          // Allow optional CSS Fonts 4 metric keyword (`ex-height`, `cap-height`, `ch-width`, `ic-width`, `ic-height`)
          // followed by a bounded non-negative finite number <= 4; reject `from-font` or oversized multipliers.
          const spaceIdx = _ReflectApply(_StringIndexOf, decoded, [" "]) as number;
          const numPart =
            spaceIdx > 0
              ? (_ReflectApply(_StringTrim, _ReflectApply(_StringSlice, decoded, [spaceIdx + 1]), []) as string)
              : decoded;
          const num = _Number(numPart);
          if (!_isFinite(num) || num < 0 || num > 4) {
            hasOversizedGeom = true;
            break;
          }
        }
      }
      if (!hasOversizedGeom) {
        const listAttrs = ["dx", "dy"] as const;
        for (let laIdx = 0; laIdx < listAttrs.length; laIdx++) {
          const listAttr = listAttrs[laIdx];
          const rawLists = attrs[listAttr];
          if (!rawLists) continue;
          for (let li = 0; li < rawLists.length && !hasOversizedGeom; li++) {
            const decodedList = decodeXmlAttrEntities(rawLists[li]);
            // Split on whitespace/commas and validate each length token in dx/dy lists.
            let tPos = 0;
            let tokenCount = 0;
            const dLen = decodedList.length;
            while (tPos < dLen && !hasOversizedGeom) {
              while (
                tPos < dLen &&
                (isWs(_ReflectApply(_StringCharCodeAt, decodedList, [tPos]) as number) ||
                  (_ReflectApply(_StringCharCodeAt, decodedList, [tPos]) as number) === 0x2c)
              ) {
                tPos++;
              }
              if (tPos >= dLen) break;
              const tStart = tPos;
              while (
                tPos < dLen &&
                !isWs(_ReflectApply(_StringCharCodeAt, decodedList, [tPos]) as number) &&
                (_ReflectApply(_StringCharCodeAt, decodedList, [tPos]) as number) !== 0x2c
              ) {
                tPos++;
              }
              const tok = _ReflectApply(_StringSlice, decodedList, [tStart, tPos]) as string;
              const parsedTok = parseSvgLengthPx(tok);
              if (
                ++tokenCount > 512 ||
                parsedTok.kind === "invalid" ||
                (parsedTok.kind === "px" && (!_isFinite(parsedTok.value) || parsedTok.value > MAX_SVG_FILTERED_GEOM_COORD)) ||
                (parsedTok.kind === "percent" && (!_isFinite(parsedTok.value) || parsedTok.value > 400))
              ) {
                hasOversizedGeom = true;
                break;
              }
            }
          }
        }
      }
      if (!hasOversizedGeom) {
        const pathAttrs = ["d", "points"] as const;
        for (let paIdx = 0; paIdx < pathAttrs.length; paIdx++) {
          const pathAttr = pathAttrs[paIdx];
          const rawPaths = attrs[pathAttr];
          if (!rawPaths) continue;
          for (let pi = 0; pi < rawPaths.length && !hasOversizedGeom; pi++) {
            const decodedPath = decodeXmlAttrEntities(rawPaths[pi]);
            if (pathAttr === "d") {
              let scannedNums = 0;
              let sumAbsTravel = 0;
              scanSvgPathData(decodedPath, (kind, tok, curCmd, argIdx) => {
                if (kind !== "num") return;
                const nv = _Number(tok);
                const absNv = _MathAbs(nv);
                if (!_isFinite(nv) || absNv > MAX_SVG_FILTERED_GEOM_COORD) {
                  hasOversizedGeom = true;
                  return false;
                }
                // For elliptical arcs (`A`/`a`: rx ry x-axis-rotation large-arc-flag sweep-flag x y),
                // only charge endpoint travel (`x`, `y` at arg indices 5 & 6 mod 7) against cumulative
                // travel so an in-bounds single arc like `M 0 0 a 8192 8192 0 1 1 8192 8192` is allowed.
                const isArcNonEndpoint = (curCmd === "a" || curCmd === "A") && argIdx % 7 < 5;
                if (!isArcNonEndpoint) {
                  sumAbsTravel += absNv;
                  if (sumAbsTravel > MAX_SVG_FILTERED_GEOM_COORD * 4) {
                    hasOversizedGeom = true;
                    return false;
                  }
                }
                if (++scannedNums > 4096) {
                  hasOversizedGeom = true;
                  return false;
                }
              });
            } else {
              SVG_NUM_TOKEN_RE.lastIndex = 0;
              let pm: RegExpExecArray | null;
              let scannedNums = 0;
              while ((pm = _ReflectApply(_RegExpExec, SVG_NUM_TOKEN_RE, [decodedPath]) as RegExpExecArray | null) !== null) {
                const nv = _Number(pm[0]);
                if (!_isFinite(nv) || _MathAbs(nv) > MAX_SVG_FILTERED_GEOM_COORD) {
                  hasOversizedGeom = true;
                  break;
                }
                if (++scannedNums > 4096) {
                  hasOversizedGeom = true;
                  break;
                }
              }
            }
          }
        }
      }
    }

    if (localTag === "style" && !selfClosing) {
      hasStyleTag = true;
      // Inspect raw CSS inside `<style>...</style>` (including CDATA bodies) so CSS rules cannot
      // override `<svg>`/`<filter>` dimensions or `:root` font-size. Per XML 1.0 §2.7, decode
      // character references only on non-CDATA text segments; CDATA content is literal CSS.
      let sPos = i;
      let cssContent = "";
      let closedStyle = false;
      while (sPos < len) {
        const nextLt = _ReflectApply(_StringIndexOf, text, ["<", sPos]) as number;
        if (nextLt < 0) break;
        cssContent += decodeXmlAttrEntities(_ReflectApply(_StringSlice, text, [sPos, nextLt]) as string);
        if ((_ReflectApply(_StringSlice, text, [nextLt, nextLt + 9]) as string) === "<![CDATA[") {
          const cEnd = _ReflectApply(_StringIndexOf, text, ["]]>", nextLt + 9]) as number;
          if (cEnd < 0) return { ok: false, reason: "SVG <style> contains unterminated CDATA section" };
          cssContent += _ReflectApply(_StringSlice, text, [nextLt + 9, cEnd]) as string;
          sPos = cEnd + 3;
          continue;
        }
        if ((_ReflectApply(_StringSlice, text, [nextLt, nextLt + 4]) as string) === "<!--") {
          const cmEnd = _ReflectApply(_StringIndexOf, text, ["-->", nextLt + 4]) as number;
          if (cmEnd < 0) return { ok: false, reason: "SVG <style> contains unterminated XML comment" };
          sPos = cmEnd + 3;
          continue;
        }
        if ((_ReflectApply(_StringCharCodeAt, text, [nextLt + 1]) as number) === 0x2f /* / */) {
          let cp = nextLt + 2;
          while (cp < len && isNameChar(_ReflectApply(_StringCharCodeAt, text, [cp]) as number)) cp++;
          const closeRaw = _ReflectApply(_StringSlice, text, [nextLt + 2, cp]) as string;
          const cCol = _ReflectApply(_StringLastIndexOf, closeRaw, [":"]) as number;
          const closeLocal = _ReflectApply(
            _StringToLowerCase,
            cCol >= 0 ? (_ReflectApply(_StringSlice, closeRaw, [cCol + 1]) as string) : closeRaw,
            [],
          ) as string;
          if (closeLocal === "style") {
            const gt = _ReflectApply(_StringIndexOf, text, [">", cp]) as number;
            if (gt < 0) return { ok: false, reason: "SVG <style> closing tag is unterminated" };
            i = gt + 1;
            closedStyle = true;
            break;
          }
        }
        return { ok: false, reason: "SVG payload contains nested XML markup inside <style>" };
      }
      if (!closedStyle) {
        return { ok: false, reason: "SVG <style> element is unterminated" };
      }
      const cssCheck = inspectSvgCssSizing(cssContent, "SVG <style>", { disallowUrl: true });
      if (!cssCheck.ok) return cssCheck;
      continue;
    }

    const elemIds: string[] = [];
    const rawIds = attrs.id;
    if (rawIds) {
      // Avoid squaring the root <svg>'s viewBox magnification when a descendant definition
      // (e.g. <filter id="f1"> inside <defs>) is referenced from an element under the same root <svg>.
      const defScale = openStack.length > 0 && rootSvgVbScale > 1 ? _MathMax(1, nextCumScale / rootSvgVbScale) : nextCumScale;
      for (let idi = 0; idi < rawIds.length; idi++) {
        const decodedId = _ReflectApply(_StringTrim, decodeXmlAttrEntities(rawIds[idi]), []) as string;
        if (decodedId) {
          pushArr(elemIds, decodedId);
          const prevSc = (_ReflectApply(_MapGet, idScale, [decodedId]) as number | undefined) ?? 1;
          _ReflectApply(_MapSet, idScale, [decodedId, _MathMax(prevSc, defScale)]);
        }
      }
    }

    // Record local `url(#id)` references across paint/mask/clip/marker/filter/style attributes so
    // chained `<pattern>`, `<mask>`, `<marker>`, and `<feImage>` billion-laughs DAGs are bounded.
    // Reject CSS backslash escapes (`\`) fail-closed because Blink parses SVG presentation attributes
    // through its CSS Syntax Level 3 parser, where `\75 rl(#id)` or `url(#\70 1)` would otherwise evade
    // literal `SVG_LOCAL_URL_REF_RE` extraction.
    const ownMarkerIds: string[] = [];
    const ownMarkerMidIds: string[] = [];
    const ownPaintIds: string[] = [];
    const refAttrs = [
      "fill",
      "stroke",
      "mask",
      "clip-path",
      "marker",
      "marker-start",
      "marker-mid",
      "marker-end",
      "filter",
      "style",
    ] as const;
    for (let raIdx = 0; raIdx < refAttrs.length; raIdx++) {
      const refAttr = refAttrs[raIdx];
      const rawRefs = attrs[refAttr];
      if (!rawRefs) continue;
      const isMarkerAttr =
        refAttr === "marker" ||
        refAttr === "marker-start" ||
        refAttr === "marker-mid" ||
        refAttr === "marker-end" ||
        refAttr === "style";
      const isMarkerMidAttr = refAttr === "marker" || refAttr === "marker-mid" || refAttr === "style";
      const isPaintAttr = refAttr === "fill" || refAttr === "stroke" || refAttr === "style";
      const refWeight = isMarkerMidAttr ? elemMarkerVertexWeight : 1;
      const refMarkerStroke = isMarkerAttr ? _MathMax(1, nextStrokeWidth) : 1;
      for (let ri = 0; ri < rawRefs.length; ri++) {
        const decodedRef = decodeXmlAttrEntities(rawRefs[ri]);
        if ((_ReflectApply(_StringIndexOf, decodedRef, ["\\"]) as number) >= 0) {
          return {
            ok: false,
            reason: `SVG ${refAttr} attribute must not contain CSS backslash escapes`,
          };
        }
        const collected: string[] | undefined = isMarkerAttr || isPaintAttr ? [] : undefined;
        const urlRefCheck = recordUrlRefsFromText(
          stripCssComments(decodedRef),
          elemIds,
          nextCumScale,
          nextMinScale,
          refWeight,
          refMarkerStroke,
          collected,
        );
        if (!urlRefCheck.ok) return urlRefCheck;
        if (collected && collected.length > 0) {
          for (let ci = 0; ci < collected.length; ci++) {
            const cid = collected[ci];
            if (isMarkerMidAttr) pushArr(ownMarkerMidIds, cid);
            if (isMarkerAttr) pushArr(ownMarkerIds, cid);
            if (isPaintAttr) pushArr(ownPaintIds, cid);
          }
        }
      }
    }
    const parentFrame = openStack.length > 0 ? openStack[openStack.length - 1] : null;
    const parentMarkerIds = parentFrame ? parentFrame.inheritedMarkerIds : [];
    const parentMarkerMidIds = parentFrame ? parentFrame.inheritedMarkerMidIds : [];
    const parentPaintIds = parentFrame ? parentFrame.inheritedPaintIds : [];
    const mergedMarkerIdsRes = mergeUniqueIds(parentMarkerIds, ownMarkerIds);
    if (!mergedMarkerIdsRes.ok) return mergedMarkerIdsRes;
    const mergedMarkerMidIdsRes = mergeUniqueIds(parentMarkerMidIds, ownMarkerMidIds);
    if (!mergedMarkerMidIdsRes.ok) return mergedMarkerMidIdsRes;
    const mergedPaintIdsRes = mergeUniqueIds(parentPaintIds, ownPaintIds);
    if (!mergedPaintIdsRes.ok) return mergedPaintIdsRes;
    const nextInheritedMarkerIds = mergedMarkerIdsRes.ids;
    const nextInheritedMarkerMidIds = mergedMarkerMidIdsRes.ids;
    const nextInheritedPaintIds = mergedPaintIdsRes.ids;

    // Account for inherited SVG presentation properties (`marker`, `marker-start`, `marker-mid`,
    // `marker-end`, `fill`, `stroke`) evaluated in descendant coordinate systems and vertex/stroke scopes.
    const hasShapeGeometry = Boolean(attrs.d || attrs.points);
    if (
      parentMarkerMidIds.length > 0 &&
      (hasShapeGeometry || nextStrokeWidth > parentStrokeWidth || elemTransformScale > 1)
    ) {
      for (let mi = 0; mi < parentMarkerMidIds.length; mi++) {
        recordIdRef(
          parentMarkerMidIds[mi],
          elemIds,
          nextCumScale,
          nextMinScale,
          elemMarkerVertexWeight,
          _MathMax(1, nextStrokeWidth),
        );
      }
    }
    if (parentMarkerIds.length > 0 && (nextStrokeWidth > parentStrokeWidth || elemTransformScale > 1)) {
      for (let mi = 0; mi < parentMarkerIds.length; mi++) {
        recordIdRef(parentMarkerIds[mi], elemIds, nextCumScale, nextMinScale, 1, _MathMax(1, nextStrokeWidth));
      }
    }

    const MAX_SVG_SINGLE_DIM_LOCAL = MAX_SURFACE_DIM * 4;
    if (localTag === "pattern") {
      if (++patternCount > MAX_SVG_PATTERN_ELEMENTS) {
        return { ok: false, reason: `SVG payload exceeds maximum <pattern> element count (${MAX_SVG_PATTERN_ELEMENTS})` };
      }
      if (!_isFinite(patMinTransformScale) || patMinTransformScale <= 0) {
        return { ok: false, reason: "SVG <pattern> patternTransform scale is degenerate" };
      }
      let ownUnits: "userSpaceOnUse" | "objectBoundingBox" | null = null;
      const rawUnits = attrs.patternunits;
      if (rawUnits) {
        for (let ui = 0; ui < rawUnits.length; ui++) {
          const u = _ReflectApply(_StringToLowerCase, _ReflectApply(_StringTrim, decodeXmlAttrEntities(rawUnits[ui]), []), []) as string;
          if (u === "userspaceonuse") ownUnits = "userSpaceOnUse";
          else if (u === "objectboundingbox") {
            if (ownUnits !== "userSpaceOnUse") ownUnits = "objectBoundingBox";
          } else if (u) {
            return { ok: false, reason: "SVG <pattern> uses unsupported patternUnits" };
          }
        }
      }
      // Reject patternContentUnits="objectBoundingBox" (or unknown values) because it scales
      // the pattern's entire content subtree by the target element's bounding box dimensions,
      // bypassing MAX_SVG_TRANSFORM_SCALE and amplifying nested filter primitives.
      const rawPatContentUnits = attrs.patterncontentunits;
      if (rawPatContentUnits && rawPatContentUnits.length > 0) {
        for (let cui = 0; cui < rawPatContentUnits.length; cui++) {
          const cu = _ReflectApply(
            _StringToLowerCase,
            _ReflectApply(_StringTrim, decodeXmlAttrEntities(rawPatContentUnits[cui]), []),
            [],
          ) as string;
          if (cu !== "userspaceonuse") {
            return { ok: false, reason: "SVG <pattern> patternContentUnits must be userSpaceOnUse" };
          }
        }
      }
      const patDimAttrs = ["width", "height"] as const;
      for (let pd = 0; pd < patDimAttrs.length; pd++) {
        const dimAttr = patDimAttrs[pd];
        const rawDims = attrs[dimAttr];
        if (!rawDims) continue;
        for (let di = 0; di < rawDims.length; di++) {
          const parsed = parseSvgLengthPx(rawDims[di]);
          if (parsed.kind === "invalid") {
            return { ok: false, reason: `SVG <pattern> ${dimAttr} uses invalid syntax` };
          }
        }
      }
      let ownViewBoxes: Array<{ vbW: number; vbH: number }> | null = null;
      const rawPatViewBoxes = attrs.viewbox;
      if (rawPatViewBoxes) {
        for (let vi = 0; vi < rawPatViewBoxes.length; vi++) {
          const parsedVb = parseSvgNumbersStrict(rawPatViewBoxes[vi], 5);
          if (!parsedVb.ok || (parsedVb.nums.length > 0 && parsedVb.nums.length !== 4)) {
            return { ok: false, reason: "SVG <pattern> viewBox uses unsupported or invalid numeric syntax" };
          }
          if (parsedVb.nums.length === 4) {
            const vbW = _MathAbs(parsedVb.nums[2]);
            const vbH = _MathAbs(parsedVb.nums[3]);
            if (!_isFinite(vbW) || !_isFinite(vbH) || vbW <= 0 || vbH <= 0 || vbW > MAX_SVG_SINGLE_DIM_LOCAL * 4 || vbH > MAX_SVG_SINGLE_DIM_LOCAL * 4) {
              return { ok: false, reason: "SVG <pattern> viewBox is outside safety bounds" };
            }
            if (!ownViewBoxes) ownViewBoxes = [];
            pushArr(ownViewBoxes, { vbW, vbH });
          }
        }
      }
      const patHrefTargets: string[] = [];
      const seenPatHrefs = new _Set<string>();
      const rawPatHrefs = attrs.href;
      if (rawPatHrefs) {
        for (let hi = 0; hi < rawPatHrefs.length; hi++) {
          const decodedHref = decodeXmlAttrEntities(rawPatHrefs[hi]);
          const extracted = extractSvgLocalFragment(decodedHref, "SVG <pattern> href");
          if (!extracted.ok) return extracted;
          const tid = extracted.id;
          if (tid && !(_ReflectApply(_SetHas, seenPatHrefs, [tid]) as boolean)) {
            if (patHrefTargets.length >= 4) {
              return { ok: false, reason: "SVG <pattern> declares too many href targets" };
            }
            _ReflectApply(_SetAdd, seenPatHrefs, [tid]);
            pushArr(patHrefTargets, tid);
            recordIdRef(tid, elemIds, nextCumScale, nextMinScale, 1, 1, true);
          }
        }
      }
      const decl: PatternDecl = {
        ids: elemIds,
        hrefTargets: patHrefTargets,
        ownUnits,
        ownWidth: attrs.width ?? null,
        ownHeight: attrs.height ?? null,
        ownViewBoxes,
        hasOwnPatTransform,
        ownPatMinTransformScale: patMinTransformScale,
        ownPatMaxTransformScale: patMaxTransformScale,
        parentCumScale,
        parentMinScale,
        baseCumScale: nextCumScale,
      };
      pushArr(patternDecls, decl);
      for (let idi = 0; idi < elemIds.length; idi++) {
        if (_ReflectApply(_MapGet, patternById, [elemIds[idi]]) === undefined) {
          _ReflectApply(_MapSet, patternById, [elemIds[idi], decl]);
        }
      }
    } else if (localTag === "mask") {
      if (++maskCount > MAX_SVG_MASK_ELEMENTS) {
        return { ok: false, reason: `SVG payload exceeds maximum <mask> element count (${MAX_SVG_MASK_ELEMENTS})` };
      }
      // Reject maskContentUnits="objectBoundingBox" (or unknown values) because it scales
      // the mask's entire content subtree by the masked element's bounding box dimensions.
      const rawMaskContentUnits = attrs.maskcontentunits;
      if (rawMaskContentUnits && rawMaskContentUnits.length > 0) {
        for (let cui = 0; cui < rawMaskContentUnits.length; cui++) {
          const cu = _ReflectApply(
            _StringToLowerCase,
            _ReflectApply(_StringTrim, decodeXmlAttrEntities(rawMaskContentUnits[cui]), []),
            [],
          ) as string;
          if (cu !== "userspaceonuse") {
            return { ok: false, reason: "SVG <mask> maskContentUnits must be userSpaceOnUse" };
          }
        }
      }
      // Per SVG 1.1 §14.4, <mask> defaults to maskUnits="objectBoundingBox". Mirror <filter>'s
      // region bounds so oversized mask buffers cannot bypass MAX_SURFACE_DIM.
      let maskUsesObjectBoundingBox = true;
      const rawMaskUnits = attrs.maskunits;
      if (rawMaskUnits && rawMaskUnits.length > 0) {
        let allUserSpace = true;
        for (let mui = 0; mui < rawMaskUnits.length; mui++) {
          const mu = _ReflectApply(
            _StringToLowerCase,
            _ReflectApply(_StringTrim, decodeXmlAttrEntities(rawMaskUnits[mui]), []),
            [],
          ) as string;
          if (mu === "userspaceonuse") continue;
          if (mu === "objectboundingbox") {
            allUserSpace = false;
            continue;
          }
          return { ok: false, reason: "SVG <mask> uses unsupported maskUnits value" };
        }
        maskUsesObjectBoundingBox = !allUserSpace;
      }
      const maxMaskUserUnitDim = maskUsesObjectBoundingBox ? 4 : MAX_SURFACE_DIM;
      const maskDimAttrs = ["width", "height"] as const;
      for (let md = 0; md < maskDimAttrs.length; md++) {
        const dimAttr = maskDimAttrs[md];
        const rawDims = attrs[dimAttr];
        if (rawDims) {
          for (let di = 0; di < rawDims.length; di++) {
            const parsed = parseSvgLengthPx(rawDims[di]);
            if (parsed.kind === "invalid") {
              return { ok: false, reason: `SVG <mask> ${dimAttr} uses unsupported or invalid length syntax` };
            }
            if (parsed.kind === "percent" && (!_isFinite(parsed.value) || parsed.value > 400)) {
              return { ok: false, reason: "SVG <mask> percentage region exceeds safety limit" };
            }
            if (parsed.kind === "px" && (!_isFinite(parsed.value) || parsed.value > maxMaskUserUnitDim)) {
              return { ok: false, reason: "SVG <mask> region exceeds safety limit" };
            }
          }
        }
      }
    } else if (localTag === "marker") {
      if (++markerCount > MAX_SVG_MARKER_ELEMENTS) {
        return { ok: false, reason: `SVG payload exceeds maximum <marker> element count (${MAX_SVG_MARKER_ELEMENTS})` };
      }
      let markerUsesStrokeWidth = true;
      const rawMUnits = attrs.markerunits;
      if (rawMUnits && rawMUnits.length > 0) {
        let allUserSpace = true;
        for (let ui = 0; ui < rawMUnits.length; ui++) {
          const u = _ReflectApply(_StringToLowerCase, _ReflectApply(_StringTrim, decodeXmlAttrEntities(rawMUnits[ui]), []), []) as string;
          if (u && u !== "strokewidth" && u !== "userspaceonuse") {
            return { ok: false, reason: "SVG <marker> uses unsupported markerUnits" };
          }
          if (u !== "userspaceonuse") allUserSpace = false;
        }
        markerUsesStrokeWidth = !allUserSpace;
      }
      for (let idi = 0; idi < elemIds.length; idi++) {
        const prev = (_ReflectApply(_MapGet, markerStrokeUnits, [elemIds[idi]]) as boolean | undefined) ?? false;
        _ReflectApply(_MapSet, markerStrokeUnits, [elemIds[idi], prev || markerUsesStrokeWidth]);
      }
      let markerW: number | null = null;
      let markerH: number | null = null;
      const markerDimAttrs = ["markerwidth", "markerheight"] as const;
      for (let mda = 0; mda < markerDimAttrs.length; mda++) {
        const mDim = markerDimAttrs[mda];
        const rawDims = attrs[mDim];
        if (!rawDims) continue;
        for (let di = 0; di < rawDims.length; di++) {
          const parsed = parseSvgLengthPx(rawDims[di]);
          if (parsed.kind === "invalid") {
            return { ok: false, reason: `SVG <marker> ${mDim} uses invalid syntax` };
          }
          let pxVal = 3;
          if (parsed.kind === "px") {
            if (!_isFinite(parsed.value) || parsed.value > MAX_SVG_SINGLE_DIM_LOCAL) {
              return { ok: false, reason: `SVG <marker> ${mDim} exceeds safety limit` };
            }
            pxVal = parsed.value;
          } else if (parsed.kind === "percent") {
            if (!_isFinite(parsed.value) || parsed.value > 400) {
              return { ok: false, reason: `SVG <marker> ${mDim} percentage exceeds safety limit` };
            }
            pxVal = (parsed.value / 100) * MAX_SURFACE_DIM;
          }
          if (mDim === "markerwidth") markerW = markerW === null ? pxVal : _MathMax(markerW, pxVal);
          else markerH = markerH === null ? pxVal : _MathMax(markerH, pxVal);
        }
      }
      const rawMarkerViewBoxes = attrs.viewbox;
      if (rawMarkerViewBoxes) {
        for (let vi = 0; vi < rawMarkerViewBoxes.length; vi++) {
          const parsedVb = parseSvgNumbersStrict(rawMarkerViewBoxes[vi], 5);
          if (!parsedVb.ok || (parsedVb.nums.length > 0 && parsedVb.nums.length !== 4)) {
            return { ok: false, reason: "SVG <marker> viewBox uses unsupported or invalid numeric syntax" };
          }
          if (parsedVb.nums.length === 4) {
            const vbW = _MathAbs(parsedVb.nums[2]);
            const vbH = _MathAbs(parsedVb.nums[3]);
            if (!_isFinite(vbW) || !_isFinite(vbH) || vbW <= 0 || vbH <= 0 || vbW > MAX_SVG_SINGLE_DIM_LOCAL * 4 || vbH > MAX_SVG_SINGLE_DIM_LOCAL * 4) {
              return { ok: false, reason: "SVG <marker> viewBox is outside safety bounds" };
            }
            const effMW = markerW ?? 3;
            const effMH = markerH ?? 3;
            const vbMagScale = _MathMax(1, effMW / vbW, effMH / vbH);
            nextCumScale *= vbMagScale;
            if (!_isFinite(nextCumScale) || nextCumScale > MAX_SVG_TRANSFORM_SCALE) {
              return {
                ok: false,
                reason: `SVG <marker> viewBox magnification scale exceeds safety limit (${MAX_SVG_TRANSFORM_SCALE})`,
              };
            }
            nextMinScale *= _MathMin(1, effMW / vbW, effMH / vbH);
            const markerDefScale = openStack.length > 0 && rootSvgVbScale > 1 ? _MathMax(1, nextCumScale / rootSvgVbScale) : nextCumScale;
            for (let idi = 0; idi < elemIds.length; idi++) {
              const prevSc = (_ReflectApply(_MapGet, idScale, [elemIds[idi]]) as number | undefined) ?? 1;
              _ReflectApply(_MapSet, idScale, [elemIds[idi], _MathMax(prevSc, markerDefScale)]);
            }
          }
        }
      }
    } else if (localTag === "symbol") {
      let symW: number | null = null;
      let symH: number | null = null;
      let symMinW: number | null = null;
      let symMinH: number | null = null;
      const symDimAttrs = ["width", "height"] as const;
      for (let sda = 0; sda < symDimAttrs.length; sda++) {
        const sDim = symDimAttrs[sda];
        const rawDims = attrs[sDim];
        if (!rawDims) continue;
        for (let di = 0; di < rawDims.length; di++) {
          const parsed = parseSvgLengthPx(rawDims[di]);
          if (parsed.kind === "invalid") {
            return { ok: false, reason: `SVG <symbol> ${sDim} uses invalid syntax` };
          }
          let pxVal = 0;
          let minPxVal: number | null = null;
          if (parsed.kind === "px") {
            if (!_isFinite(parsed.value) || parsed.value > MAX_SVG_SINGLE_DIM_LOCAL) {
              return { ok: false, reason: `SVG <symbol> ${sDim} exceeds safety limit` };
            }
            pxVal = parsed.value;
            minPxVal = parsed.value;
          } else if (parsed.kind === "percent") {
            if (!_isFinite(parsed.value) || parsed.value > 400) {
              return { ok: false, reason: `SVG <symbol> ${sDim} percentage exceeds safety limit` };
            }
            pxVal = (parsed.value / 100) * MAX_SURFACE_DIM;
            const refAxis = sDim === "width" ? (rootSvgMaxW ?? 300) : (rootSvgMaxH ?? 150);
            minPxVal = (parsed.value / 100) * refAxis;
          }
          if (sDim === "width") {
            symW = symW === null ? pxVal : _MathMax(symW, pxVal);
            if (minPxVal !== null) symMinW = symMinW === null ? minPxVal : _MathMin(symMinW, minPxVal);
          } else {
            symH = symH === null ? pxVal : _MathMax(symH, pxVal);
            if (minPxVal !== null) symMinH = symMinH === null ? minPxVal : _MathMin(symMinH, minPxVal);
          }
        }
      }
      const rawSymViewBoxes = attrs.viewbox;
      if (rawSymViewBoxes) {
        for (let vi = 0; vi < rawSymViewBoxes.length; vi++) {
          const parsedVb = parseSvgNumbersStrict(rawSymViewBoxes[vi], 5);
          if (!parsedVb.ok || (parsedVb.nums.length > 0 && parsedVb.nums.length !== 4)) {
            return { ok: false, reason: "SVG <symbol> viewBox uses unsupported or invalid numeric syntax" };
          }
          if (parsedVb.nums.length === 4) {
            const vbW = _MathAbs(parsedVb.nums[2]);
            const vbH = _MathAbs(parsedVb.nums[3]);
            if (!_isFinite(vbW) || !_isFinite(vbH) || vbW <= 0 || vbH <= 0 || vbW > MAX_SVG_SINGLE_DIM_LOCAL * 4 || vbH > MAX_SVG_SINGLE_DIM_LOCAL * 4) {
              return { ok: false, reason: "SVG <symbol> viewBox is outside safety bounds" };
            }
            if (symW !== null || symH !== null) {
              const directScale = _MathMax(1, (symW ?? 0) / vbW, (symH ?? 0) / vbH);
              nextCumScale *= directScale;
              if (!_isFinite(nextCumScale) || nextCumScale > MAX_SVG_TRANSFORM_SCALE) {
                return {
                  ok: false,
                  reason: `SVG <symbol> viewBox magnification scale exceeds safety limit (${MAX_SVG_TRANSFORM_SCALE})`,
                };
              }
            }
            if (symMinW !== null || symMinH !== null) {
              const directMinW = symMinW !== null ? symMinW / vbW : 1;
              const directMinH = symMinH !== null ? symMinH / vbH : 1;
              nextMinScale *= _MathMin(1, directMinW, directMinH);
            }
            for (let idi = 0; idi < elemIds.length; idi++) {
              const prev = _ReflectApply(_MapGet, symbolViewBoxes, [elemIds[idi]]) as
                | {
                    vbW: number;
                    vbH: number;
                    maxVbW: number;
                    maxVbH: number;
                    symW: number | null;
                    symH: number | null;
                    symMinW: number | null;
                    symMinH: number | null;
                  }
                | undefined;
              _ReflectApply(_MapSet, symbolViewBoxes, [
                elemIds[idi],
                {
                  vbW: prev ? _MathMin(prev.vbW, vbW) : vbW,
                  vbH: prev ? _MathMin(prev.vbH, vbH) : vbH,
                  maxVbW: prev ? _MathMax(prev.maxVbW, vbW) : vbW,
                  maxVbH: prev ? _MathMax(prev.maxVbH, vbH) : vbH,
                  symW: symW !== null ? (prev?.symW != null ? _MathMax(prev.symW, symW) : symW) : (prev?.symW ?? null),
                  symH: symH !== null ? (prev?.symH != null ? _MathMax(prev.symH, symH) : symH) : (prev?.symH ?? null),
                  symMinW: symMinW !== null ? (prev?.symMinW != null ? _MathMin(prev.symMinW, symMinW) : symMinW) : (prev?.symMinW ?? null),
                  symMinH: symMinH !== null ? (prev?.symMinH != null ? _MathMin(prev.symMinH, symMinH) : symMinH) : (prev?.symMinH ?? null),
                },
              ]);
            }
          }
        }
      }
    }

    if (localTag === "feimage") {
      if (++feImageCount > MAX_SVG_FEIMAGE_ELEMENTS) {
        return { ok: false, reason: `SVG payload exceeds maximum <feImage> element count (${MAX_SVG_FEIMAGE_ELEMENTS})` };
      }
      const rawFeHrefs = attrs.href;
      if (rawFeHrefs) {
        for (let hi = 0; hi < rawFeHrefs.length; hi++) {
          const decodedHref = decodeXmlAttrEntities(rawFeHrefs[hi]);
          const extracted = extractSvgLocalFragment(decodedHref, "SVG <feImage> href");
          if (!extracted.ok) return extracted;
          if (extracted.id) {
            recordIdRef(extracted.id, elemIds, nextCumScale, nextMinScale);
          }
        }
      }
    }

    if (localTag === "use") {
      if (++useCount > MAX_SVG_USE_ELEMENTS) {
        return { ok: false, reason: `SVG payload exceeds maximum <use> element count (${MAX_SVG_USE_ELEMENTS})` };
      }
      let useW: number | null = null;
      let useH: number | null = null;
      let useMinW: number | null = null;
      let useMinH: number | null = null;
      const useDimAttrs = ["width", "height"] as const;
      for (let uda = 0; uda < useDimAttrs.length; uda++) {
        const uDim = useDimAttrs[uda];
        const rawDims = attrs[uDim];
        if (!rawDims) continue;
        for (let di = 0; di < rawDims.length; di++) {
          const parsed = parseSvgLengthPx(rawDims[di]);
          if (parsed.kind === "invalid") {
            return { ok: false, reason: `SVG <use> ${uDim} uses invalid syntax` };
          }
          let pxVal = 0;
          let minPxVal: number | null = null;
          if (parsed.kind === "px") {
            if (!_isFinite(parsed.value) || parsed.value > MAX_SVG_SINGLE_DIM_LOCAL) {
              return { ok: false, reason: `SVG <use> ${uDim} exceeds safety limit` };
            }
            pxVal = parsed.value;
            minPxVal = parsed.value;
          } else if (parsed.kind === "percent") {
            if (!_isFinite(parsed.value) || parsed.value > 400) {
              return { ok: false, reason: `SVG <use> ${uDim} percentage exceeds safety limit` };
            }
            pxVal = (parsed.value / 100) * MAX_SURFACE_DIM;
            const refAxis = uDim === "width" ? (rootSvgMaxW ?? 300) : (rootSvgMaxH ?? 150);
            minPxVal = (parsed.value / 100) * refAxis;
          }
          if (uDim === "width") {
            useW = useW === null ? pxVal : _MathMax(useW, pxVal);
            if (minPxVal !== null) useMinW = useMinW === null ? minPxVal : _MathMin(useMinW, minPxVal);
          } else {
            useH = useH === null ? pxVal : _MathMax(useH, pxVal);
            if (minPxVal !== null) useMinH = useMinH === null ? minPxVal : _MathMin(useMinH, minPxVal);
          }
        }
      }
      const rawHrefs = attrs.href;
      if (rawHrefs) {
        const ownerIds: string[] = [];
        const ownerEntries: Array<{ id: string; relScale: number; relMinScale: number }> = [];
        for (let s = 0; s < openStack.length; s++) {
          const ancIds = openStack[s].ids;
          const ancScale = openStack[s].cumScale > 0 ? openStack[s].cumScale : 1;
          const ancMinScale = openStack[s].minScale > 0 ? openStack[s].minScale : 1;
          const relScale = _MathMax(1, nextCumScale / ancScale);
          const relMinScale = _MathMin(1, nextMinScale / ancMinScale);
          for (let ai = 0; ai < ancIds.length; ai++) {
            pushArr(ownerIds, ancIds[ai]);
            pushArr(ownerEntries, { id: ancIds[ai], relScale, relMinScale });
          }
        }
        for (let ei = 0; ei < elemIds.length; ei++) {
          pushArr(ownerIds, elemIds[ei]);
          pushArr(ownerEntries, { id: elemIds[ei], relScale: 1, relMinScale: 1 });
        }
        for (let hi = 0; hi < rawHrefs.length; hi++) {
          const decodedHref = decodeXmlAttrEntities(rawHrefs[hi]);
          const extracted = extractSvgLocalFragment(decodedHref, "SVG <use> href");
          if (!extracted.ok) return extracted;
          const targetId = extracted.id;
          if (targetId) {
            recordIdRef(targetId, elemIds, nextCumScale, nextMinScale);
            pushArr(useTargetViewports, {
              targetId,
              useW,
              useH,
              useMinW,
              useMinH,
              callerScale: _MathMax(1, nextCumScale),
              callerMinScale: _MathMin(1, nextMinScale),
              ownerIds,
            });
            if (
              nextInheritedMarkerIds.length > 0 ||
              nextInheritedMarkerMidIds.length > 0 ||
              nextInheritedPaintIds.length > 0
            ) {
              pushArr(useInheritedRefs, {
                targetId,
                callerScale: _MathMax(1, nextCumScale),
                callerMinScale: _MathMin(1, nextMinScale),
                callerStrokeWidth: _MathMax(1, nextStrokeWidth),
                ownerIds,
                ownerEntries,
                markerIds: nextInheritedMarkerIds,
                markerMidIds: nextInheritedMarkerMidIds,
                paintIds: nextInheritedPaintIds,
              });
            }
          }
        }
      }
    } else if (localTag === "svg") {
      const MAX_SVG_SINGLE_DIM = MAX_SURFACE_DIM * 4;
      const MAX_SVG_AREA = MAX_SURFACE_DIM * MAX_SURFACE_DIM;
      let maxWPx: number | null = null;
      let maxHPx: number | null = null;
      let fixedWPx: number | null = null;
      let fixedHPx: number | null = null;
      let hasPctW = false;
      let hasPctH = false;
      const rawWidths = attrs.width;
      if (rawWidths) {
        for (let wi = 0; wi < rawWidths.length; wi++) {
          const wLen = parseSvgLengthPx(rawWidths[wi]);
          if (wLen.kind === "invalid") {
            return { ok: false, reason: "SVG width uses unsupported or invalid length syntax" };
          }
          if (wLen.kind === "percent") {
            if (!_isFinite(wLen.value) || wLen.value > 400) {
              return { ok: false, reason: "SVG percentage width exceeds safety limit" };
            }
            hasPctW = true;
            const pctPx = (wLen.value / 100) * MAX_SURFACE_DIM;
            maxWPx = maxWPx === null ? pctPx : _MathMax(maxWPx, pctPx);
          }
          if (wLen.kind === "px") {
            if (!_isFinite(wLen.value) || wLen.value > MAX_SVG_SINGLE_DIM) {
              return { ok: false, reason: `SVG dimensions exceed maximum surface dimension (${MAX_SVG_SINGLE_DIM})` };
            }
            maxWPx = maxWPx === null ? wLen.value : _MathMax(maxWPx, wLen.value);
            fixedWPx = fixedWPx === null ? wLen.value : _MathMax(fixedWPx, wLen.value);
          }
        }
      }
      const rawHeights = attrs.height;
      if (rawHeights) {
        for (let hi = 0; hi < rawHeights.length; hi++) {
          const hLen = parseSvgLengthPx(rawHeights[hi]);
          if (hLen.kind === "invalid") {
            return { ok: false, reason: "SVG height uses unsupported or invalid length syntax" };
          }
          if (hLen.kind === "percent") {
            if (!_isFinite(hLen.value) || hLen.value > 400) {
              return { ok: false, reason: "SVG percentage height exceeds safety limit" };
            }
            hasPctH = true;
            const pctPx = (hLen.value / 100) * MAX_SURFACE_DIM;
            maxHPx = maxHPx === null ? pctPx : _MathMax(maxHPx, pctPx);
          }
          if (hLen.kind === "px") {
            if (!_isFinite(hLen.value) || hLen.value > MAX_SVG_SINGLE_DIM) {
              return { ok: false, reason: `SVG dimensions exceed maximum surface dimension (${MAX_SVG_SINGLE_DIM})` };
            }
            maxHPx = maxHPx === null ? hLen.value : _MathMax(maxHPx, hLen.value);
            fixedHPx = fixedHPx === null ? hLen.value : _MathMax(fixedHPx, hLen.value);
          }
        }
      }
      if ((maxWPx !== null || maxHPx !== null) && (maxWPx ?? 300) * (maxHPx ?? 150) > MAX_SVG_AREA) {
        return { ok: false, reason: "SVG pixel area exceeds maximum surface limit" };
      }
      if (openStack.length === 0) {
        if (maxWPx !== null) rootSvgMaxW = rootSvgMaxW === null ? maxWPx : _MathMax(rootSvgMaxW, maxWPx);
        if (maxHPx !== null) rootSvgMaxH = rootSvgMaxH === null ? maxHPx : _MathMax(rootSvgMaxH, maxHPx);
      }
      const rawViewBoxes = attrs.viewbox;
      let sawValidViewBox = false;
      if (rawViewBoxes) {
        for (let vi = 0; vi < rawViewBoxes.length; vi++) {
          const parsedVb = parseSvgNumbersStrict(rawViewBoxes[vi], 5);
          if (!parsedVb.ok || (parsedVb.nums.length > 0 && parsedVb.nums.length !== 4)) {
            return { ok: false, reason: "SVG viewBox uses unsupported or invalid numeric syntax" };
          }
          if (parsedVb.nums.length === 4) {
            const vbW = _MathAbs(parsedVb.nums[2]);
            const vbH = _MathAbs(parsedVb.nums[3]);
            if (!_isFinite(vbW) || !_isFinite(vbH) || vbW > MAX_SVG_SINGLE_DIM * 4 || vbH > MAX_SVG_SINGLE_DIM * 4) {
              return { ok: false, reason: "SVG viewBox exceeds maximum surface dimension" };
            }
            const widthUnfixed = fixedWPx === null || hasPctW;
            const heightUnfixed = fixedHPx === null || hasPctH;
            if ((widthUnfixed || heightUnfixed) && (vbW > MAX_SVG_SINGLE_DIM || vbH > MAX_SVG_SINGLE_DIM || vbW * vbH > MAX_SVG_AREA)) {
              return { ok: false, reason: "SVG viewBox pixel area exceeds maximum surface limit" };
            }
            // When one `<svg>` axis is omitted or `auto`/`%`, Blink derives it via `viewBox` aspect
            // ratio (`known * vbOther / vbKnown`), so a skewed ratio like `width="8000" height="1%" viewBox="0 0 1 10"`
            // or `width="400%" viewBox="0 0 1 1000"` resolves past MAX_SVG_SINGLE_DIM / MAX_SVG_AREA.
            // Use the bounded resolved axis (`maxWPx`/`maxHPx`, covering both fixed px and `%` widths/heights).
            if (maxWPx !== null && heightUnfixed) {
              if (vbW <= 0 && vbH > 0) {
                return { ok: false, reason: "SVG viewBox has degenerate zero width with positive height" };
              }
              if (vbW > 0 && vbH > 0) {
                const derivedH = (maxWPx * vbH) / vbW;
                if (!_isFinite(derivedH) || derivedH > MAX_SVG_SINGLE_DIM || maxWPx * derivedH > MAX_SVG_AREA) {
                  return { ok: false, reason: "SVG viewBox-derived dimensions exceed maximum surface limit" };
                }
              }
            }
            if (maxHPx !== null && widthUnfixed) {
              if (vbH <= 0 && vbW > 0) {
                return { ok: false, reason: "SVG viewBox has degenerate zero height with positive width" };
              }
              if (vbW > 0 && vbH > 0) {
                const derivedW = (maxHPx * vbW) / vbH;
                if (!_isFinite(derivedW) || derivedW > MAX_SVG_SINGLE_DIM || derivedW * maxHPx > MAX_SVG_AREA) {
                  return { ok: false, reason: "SVG viewBox-derived dimensions exceed maximum surface limit" };
                }
              }
            }
            // Even when both width and height are omitted/auto, Blink derives replaced-element
            // dimensions from the intrinsic `viewBox` aspect ratio (e.g. default 300px width
            // times `vbH / vbW`, or a sized container axis). Reject extreme ratios fail-closed.
            if (maxWPx === null && maxHPx === null && vbW > 0 && vbH > 0) {
              const defaultDerivedH = (300 * vbH) / vbW;
              const defaultDerivedW = (150 * vbW) / vbH;
              const aspectRatio = _MathMax(vbW / vbH, vbH / vbW);
              if (
                !_isFinite(defaultDerivedH) ||
                !_isFinite(defaultDerivedW) ||
                !_isFinite(aspectRatio) ||
                defaultDerivedH > MAX_SVG_SINGLE_DIM ||
                defaultDerivedW > MAX_SVG_SINGLE_DIM ||
                300 * defaultDerivedH > MAX_SVG_AREA ||
                defaultDerivedW * 150 > MAX_SVG_AREA ||
                aspectRatio > MAX_SURFACE_DIM
              ) {
                return { ok: false, reason: "SVG viewBox aspect ratio exceeds maximum surface limit" };
              }
            }
            // Bound implicit viewBox-to-viewport CTM magnification (e.g. width="4096" height="4096"
            // viewBox="0 0 0.001 0.001" yielding 4e6x scale on filter primitives) and fold viewBox
            // downscale into `nextMinScale` so huge viewBoxes cannot shrink `<pattern>` tiles to sub-pixel.
            // Also record `<svg id="..." viewBox="...">` into `symbolViewBoxes` because SVG 2 §5.6
            // `<use width="..." height="..." href="#svgId">` overrides `<svg>` dimensions just like `<symbol>`.
            if (vbW > 0 && vbH > 0) {
              sawValidViewBox = true;
              const effW = maxWPx ?? (openStack.length === 0 ? 300 : MAX_SURFACE_DIM);
              const effH = maxHPx ?? (openStack.length === 0 ? 150 : MAX_SURFACE_DIM);
              const vbMagScale = _MathMax(1, effW / vbW, effH / vbH);
              if (openStack.length === 0) {
                rootSvgVbScale = _MathMax(rootSvgVbScale, vbMagScale);
                // Enforce magnification against MAX_SURFACE_DIM for viewport-less axes and against
                // at least the CSS replaced-element floor (300x150) for explicit small fixed viewports
                // (e.g. `width="1" height="1" viewBox="0 0 1 1"` or `width="0.01"`) so tiny root
                // viewports cannot bypass `MAX_SVG_TRANSFORM_SCALE` when scaled up on draw.
                const drawEffW = maxWPx === null ? MAX_SURFACE_DIM : _MathMax(maxWPx, 300);
                const drawEffH = maxHPx === null ? MAX_SURFACE_DIM : _MathMax(maxHPx, 150);
                rootMaxDrawVbScale = _MathMax(rootMaxDrawVbScale, _MathMax(1, drawEffW / vbW, drawEffH / vbH));
              }
              nextCumScale *= vbMagScale;
              if (!_isFinite(nextCumScale) || nextCumScale > MAX_SVG_TRANSFORM_SCALE) {
                return {
                  ok: false,
                  reason: `SVG viewBox magnification scale exceeds safety limit (${MAX_SVG_TRANSFORM_SCALE})`,
                };
              }
              const vbMinScale = _MathMin(1, effW / vbW, effH / vbH);
              nextMinScale *= vbMinScale;
              // Record `<svg id="..." viewBox="...">` magnification into `idScale` so non-`<use>`
              // references (e.g. `<feImage href="#nestedSvg"/>`) include the nested `<svg>`'s
              // `viewBox` scale during transitive scale validation.
              const svgDefScale =
                openStack.length > 0 && rootSvgVbScale > 1 ? _MathMax(1, nextCumScale / rootSvgVbScale) : nextCumScale;
              for (let idi = 0; idi < elemIds.length; idi++) {
                const prevIdSc = (_ReflectApply(_MapGet, idScale, [elemIds[idi]]) as number | undefined) ?? 1;
                _ReflectApply(_MapSet, idScale, [elemIds[idi], _MathMax(prevIdSc, svgDefScale)]);
                const prev = _ReflectApply(_MapGet, symbolViewBoxes, [elemIds[idi]]) as
                  | {
                      vbW: number;
                      vbH: number;
                      maxVbW: number;
                      maxVbH: number;
                      symW: number | null;
                      symH: number | null;
                      symMinW: number | null;
                      symMinH: number | null;
                    }
                  | undefined;
                _ReflectApply(_MapSet, symbolViewBoxes, [
                  elemIds[idi],
                  {
                    vbW: prev ? _MathMin(prev.vbW, vbW) : vbW,
                    vbH: prev ? _MathMin(prev.vbH, vbH) : vbH,
                    maxVbW: prev ? _MathMax(prev.maxVbW, vbW) : vbW,
                    maxVbH: prev ? _MathMax(prev.maxVbH, vbH) : vbH,
                    symW: maxWPx !== null ? (prev?.symW != null ? _MathMax(prev.symW, maxWPx) : maxWPx) : (prev?.symW ?? null),
                    symH: maxHPx !== null ? (prev?.symH != null ? _MathMax(prev.symH, maxHPx) : maxHPx) : (prev?.symH ?? null),
                    symMinW: fixedWPx !== null ? (prev?.symMinW != null ? _MathMin(prev.symMinW, fixedWPx) : fixedWPx) : (prev?.symMinW ?? null),
                    symMinH: fixedHPx !== null ? (prev?.symMinH != null ? _MathMin(prev.symMinH, fixedHPx) : fixedHPx) : (prev?.symMinH ?? null),
                  },
                ]);
              }
            }
          }
        }
      }
      if (!sawValidViewBox && openStack.length === 0) {
        // Even without a `viewBox`, an explicit tiny root viewport (e.g. `width="1" height="1"`)
        // is magnified when rendered into a larger container or canvas.
        const noVbScaleW = maxWPx !== null && maxWPx > 0 ? _MathMax(1, 300 / maxWPx) : 1;
        const noVbScaleH = maxHPx !== null && maxHPx > 0 ? _MathMax(1, 150 / maxHPx) : 1;
        rootMaxDrawVbScale = _MathMax(rootMaxDrawVbScale, _MathMax(1, noVbScaleW, noVbScaleH));
      }
    } else if (localTag === "filter") {
      if (++filterCount > MAX_SVG_FILTERS) {
        return { ok: false, reason: `SVG payload exceeds maximum <filter> count (${MAX_SVG_FILTERS})` };
      }
      // Per SVG 1.1 §15.3, <filter> defaults to filterUnits="objectBoundingBox", where user-unit
      // (unitless or px) width/height values are fractions of the bounding box (1.0 == 100%).
      // Enforce the stricter objectBoundingBox cap (<= 4.0, matching 400%) unless every declared
      // filterUnits attribute explicitly specifies "userSpaceOnUse".
      let filterUsesObjectBoundingBox = true;
      const rawFilterUnits = attrs.filterunits;
      if (rawFilterUnits && rawFilterUnits.length > 0) {
        let allUserSpace = true;
        for (let fui = 0; fui < rawFilterUnits.length; fui++) {
          const fu = _ReflectApply(
            _StringToLowerCase,
            _ReflectApply(_StringTrim, decodeXmlAttrEntities(rawFilterUnits[fui]), []),
            [],
          ) as string;
          if (fu === "userspaceonuse") continue;
          if (fu === "objectboundingbox") {
            allUserSpace = false;
            continue;
          }
          return { ok: false, reason: "SVG <filter> uses unsupported filterUnits value" };
        }
        filterUsesObjectBoundingBox = !allUserSpace;
      }
      // Reject primitiveUnits="objectBoundingBox" (or unknown values) because it scales
      // stdDeviation/radius/primitive subregions by the filtered element's bounding box dimensions.
      const rawPrimUnits = attrs.primitiveunits;
      if (rawPrimUnits && rawPrimUnits.length > 0) {
        for (let pui = 0; pui < rawPrimUnits.length; pui++) {
          const pu = _ReflectApply(
            _StringToLowerCase,
            _ReflectApply(_StringTrim, decodeXmlAttrEntities(rawPrimUnits[pui]), []),
            [],
          ) as string;
          if (pu !== "userspaceonuse") {
            return { ok: false, reason: "SVG <filter> primitiveUnits must be userSpaceOnUse" };
          }
        }
      }
      const maxFilterUserUnitDim = filterUsesObjectBoundingBox ? 4 : MAX_SURFACE_DIM;
      const filterDimAttrs = ["width", "height"] as const;
      for (let fda = 0; fda < filterDimAttrs.length; fda++) {
        const dimAttr = filterDimAttrs[fda];
        const rawDims = attrs[dimAttr];
        if (rawDims) {
          for (let di = 0; di < rawDims.length; di++) {
            const parsed = parseSvgLengthPx(rawDims[di]);
            if (parsed.kind === "invalid") {
              return { ok: false, reason: `SVG <filter> ${dimAttr} uses unsupported or invalid length syntax` };
            }
            if (parsed.kind === "percent" && (!_isFinite(parsed.value) || parsed.value > 400)) {
              return { ok: false, reason: "SVG <filter> percentage region exceeds safety limit" };
            }
            if (parsed.kind === "px" && (!_isFinite(parsed.value) || parsed.value > maxFilterUserUnitDim)) {
              return { ok: false, reason: "SVG <filter> region exceeds safety limit" };
            }
          }
        }
      }
      const rawFilterStyles = attrs.style;
      if (rawFilterStyles) {
        for (let sti = 0; sti < rawFilterStyles.length; sti++) {
          const cssCheck = inspectSvgCssSizing(decodeXmlAttrEntities(rawFilterStyles[sti]), "SVG <filter> style attribute");
          if (!cssCheck.ok) return cssCheck;
        }
      }
    } else if ((_ReflectApply(_StringStartsWith, localTag, ["fe"]) as boolean) && localTag.length > 2) {
      if (++filterPrimCount > MAX_SVG_FILTER_PRIMITIVES) {
        return { ok: false, reason: `SVG payload exceeds maximum filter primitive count (${MAX_SVG_FILTER_PRIMITIVES})` };
      }
      const feDimAttrs = ["width", "height"] as const;
      for (let feda = 0; feda < feDimAttrs.length; feda++) {
        const dimAttr = feDimAttrs[feda];
        const rawDims = attrs[dimAttr];
        if (rawDims) {
          for (let di = 0; di < rawDims.length; di++) {
            const parsed = parseSvgLengthPx(rawDims[di]);
            if (parsed.kind === "invalid") {
              return { ok: false, reason: `SVG <${localTag}> ${dimAttr} uses unsupported or invalid length syntax` };
            }
            if (parsed.kind === "percent" && (!_isFinite(parsed.value) || parsed.value > 400)) {
              return { ok: false, reason: `SVG <${localTag}> percentage region exceeds safety limit` };
            }
            if (parsed.kind === "px" && (!_isFinite(parsed.value) || parsed.value > MAX_SURFACE_DIM)) {
              return { ok: false, reason: `SVG <${localTag}> pixel region exceeds safety limit` };
            }
          }
        }
      }
      if (localTag === "fegaussianblur" || localTag === "fedropshadow") {
        const rawDevs = attrs.stddeviation;
        if (rawDevs) {
          for (let si = 0; si < rawDevs.length; si++) {
            const parsed = parseSvgNumbersStrict(rawDevs[si], 2);
            if (!parsed.ok) {
              return { ok: false, reason: `SVG <${localTag}> stdDeviation uses invalid syntax` };
            }
            for (let ni = 0; ni < parsed.nums.length; ni++) {
              if (!_isFinite(parsed.nums[ni]) || _MathAbs(parsed.nums[ni]) > MAX_SVG_BLUR_STD_DEV) {
                return { ok: false, reason: `SVG <${localTag}> stdDeviation exceeds safety limit (${MAX_SVG_BLUR_STD_DEV})` };
              }
            }
          }
        }
      } else if (localTag === "feconvolvematrix") {
        const rawOrders = attrs.order;
        if (rawOrders) {
          for (let oi = 0; oi < rawOrders.length; oi++) {
            const parsed = parseSvgNumbersStrict(rawOrders[oi], 2);
            if (!parsed.ok) {
              return { ok: false, reason: "SVG <feConvolveMatrix> order uses invalid syntax" };
            }
            const ox = parsed.nums.length >= 1 ? _MathAbs(parsed.nums[0]) : 3;
            const oy = parsed.nums.length >= 2 ? _MathAbs(parsed.nums[1]) : ox;
            if (!_isFinite(ox) || !_isFinite(oy) || ox > MAX_SVG_CONVOLVE_ORDER || oy > MAX_SVG_CONVOLVE_ORDER || ox * oy > MAX_SVG_CONVOLVE_KERNEL) {
              return { ok: false, reason: "SVG <feConvolveMatrix> order exceeds safety limit" };
            }
          }
        }
        const rawKul = attrs.kernelunitlength;
        if (rawKul) {
          for (let ki = 0; ki < rawKul.length; ki++) {
            const parsed = parseSvgNumbersStrict(rawKul[ki], 2);
            if (!parsed.ok || parsed.nums.length === 0) {
              return { ok: false, reason: "SVG <feConvolveMatrix> kernelUnitLength uses invalid syntax" };
            }
            for (let ni = 0; ni < parsed.nums.length; ni++) {
              const v = parsed.nums[ni];
              if (!_isFinite(v) || v < MIN_SVG_KERNEL_UNIT_LENGTH || v > MAX_SVG_KERNEL_UNIT_LENGTH) {
                return { ok: false, reason: "SVG <feConvolveMatrix> kernelUnitLength is outside safety bounds" };
              }
            }
          }
        }
      } else if (localTag === "fedisplacementmap") {
        const rawScales = attrs.scale;
        if (rawScales) {
          for (let si = 0; si < rawScales.length; si++) {
            const parsed = parseSvgNumbersStrict(rawScales[si], 1);
            if (!parsed.ok) {
              return { ok: false, reason: "SVG <feDisplacementMap> scale uses invalid syntax" };
            }
            if (parsed.nums.length >= 1 && (!_isFinite(parsed.nums[0]) || _MathAbs(parsed.nums[0]) > MAX_SVG_DISPLACEMENT_SCALE)) {
              return { ok: false, reason: `SVG <feDisplacementMap> scale exceeds safety limit (${MAX_SVG_DISPLACEMENT_SCALE})` };
            }
          }
        }
      } else if (localTag === "fediffuselighting" || localTag === "fespecularlighting") {
        const rawSurf = attrs.surfacescale;
        if (rawSurf) {
          for (let si = 0; si < rawSurf.length; si++) {
            const parsed = parseSvgNumbersStrict(rawSurf[si], 1);
            if (!parsed.ok) {
              return { ok: false, reason: `SVG <${localTag}> surfaceScale uses invalid syntax` };
            }
            if (parsed.nums.length >= 1 && (!_isFinite(parsed.nums[0]) || _MathAbs(parsed.nums[0]) > MAX_SVG_LIGHTING_SURFACE_SCALE)) {
              return { ok: false, reason: `SVG <${localTag}> surfaceScale exceeds safety limit (${MAX_SVG_LIGHTING_SURFACE_SCALE})` };
            }
          }
        }
        const rawKul = attrs.kernelunitlength;
        if (rawKul) {
          for (let ki = 0; ki < rawKul.length; ki++) {
            const parsed = parseSvgNumbersStrict(rawKul[ki], 2);
            if (!parsed.ok || parsed.nums.length === 0) {
              return { ok: false, reason: `SVG <${localTag}> kernelUnitLength uses invalid syntax` };
            }
            for (let ni = 0; ni < parsed.nums.length; ni++) {
              const v = parsed.nums[ni];
              if (!_isFinite(v) || v < MIN_SVG_KERNEL_UNIT_LENGTH || v > MAX_SVG_KERNEL_UNIT_LENGTH) {
                return { ok: false, reason: `SVG <${localTag}> kernelUnitLength is outside safety bounds` };
              }
            }
          }
        }
      } else if (localTag === "femorphology") {
        const rawRadii = attrs.radius;
        if (rawRadii) {
          for (let ri = 0; ri < rawRadii.length; ri++) {
            const parsed = parseSvgNumbersStrict(rawRadii[ri], 2);
            if (!parsed.ok) {
              return { ok: false, reason: "SVG <feMorphology> radius uses invalid syntax" };
            }
            for (let ni = 0; ni < parsed.nums.length; ni++) {
              if (!_isFinite(parsed.nums[ni]) || _MathAbs(parsed.nums[ni]) > MAX_SVG_MORPHOLOGY_RADIUS) {
                return { ok: false, reason: `SVG <feMorphology> radius exceeds safety limit (${MAX_SVG_MORPHOLOGY_RADIUS})` };
              }
            }
          }
        }
      } else if (localTag === "feturbulence") {
        const rawOcts = attrs.numoctaves;
        if (rawOcts) {
          for (let ti = 0; ti < rawOcts.length; ti++) {
            const parsed = parseSvgNumbersStrict(rawOcts[ti], 1);
            if (!parsed.ok) {
              return { ok: false, reason: "SVG <feTurbulence> numOctaves uses invalid syntax" };
            }
            if (parsed.nums.length >= 1 && (!_isFinite(parsed.nums[0]) || _MathAbs(parsed.nums[0]) > MAX_SVG_TURBULENCE_OCTAVES)) {
              return { ok: false, reason: `SVG <feTurbulence> numOctaves exceeds safety limit (${MAX_SVG_TURBULENCE_OCTAVES})` };
            }
          }
        }
      }
    }

    // Propagate descendant transform downscale/upscale into inherited paint servers (`fill`/`stroke`)
    // AFTER `<svg>`/`<symbol>`/`<marker>` viewBox updates to `nextCumScale` and `nextMinScale`.
    if (parentPaintIds.length > 0 && (nextMinScale < parentMinScale || nextCumScale > parentCumScale)) {
      const safeCurMin = _MathMin(1, nextMinScale);
      for (let pi = 0; pi < parentPaintIds.length; pi++) {
        const paintId = parentPaintIds[pi];
        const prevMin = _ReflectApply(_MapGet, directRefMinScale, [paintId]) as number | undefined;
        if (prevMin === undefined || safeCurMin < prevMin) {
          _ReflectApply(_MapSet, directRefMinScale, [paintId, safeCurMin]);
        }
        if (nextCumScale > parentCumScale) {
          recordIdRef(paintId, elemIds, nextCumScale, nextMinScale, 1, 1);
        }
      }
    }
    // Update per-ancestor-id descendant scale/stroke/vertex summaries so `<g fill/marker*><use href="#id"/>`
    // inherits descendant scales, stroke-widths, and vertex weights accurately.
    const updateDescendantStat = (id: string, relMin: number, relMax: number) => {
      let st = _ReflectApply(_MapGet, idDescendantStats, [id]) as
        | { minRelScale: number; maxRelScale: number; maxStroke: number; maxVertices: number }
        | undefined;
      if (!st) {
        st = { minRelScale: 1, maxRelScale: 1, maxStroke: 1, maxVertices: 1 };
        _ReflectApply(_MapSet, idDescendantStats, [id, st]);
      }
      if (_isFinite(relMin) && relMin < st.minRelScale) st.minRelScale = relMin;
      if (_isFinite(relMax) && relMax > st.maxRelScale) st.maxRelScale = relMax;
      if (_isFinite(nextStrokeWidth) && nextStrokeWidth > st.maxStroke) st.maxStroke = nextStrokeWidth;
      if (elemMarkerVertexWeight > st.maxVertices) st.maxVertices = elemMarkerVertexWeight;
    };
    for (let s = 0; s < openStack.length; s++) {
      const anc = openStack[s];
      if (anc.ids.length === 0) continue;
      const relMin = anc.minScale > 0 ? _MathMin(1, nextMinScale / anc.minScale) : _MathMin(1, nextMinScale);
      const relMax = anc.cumScale > 0 ? _MathMax(1, nextCumScale / anc.cumScale) : _MathMax(1, nextCumScale);
      for (let ai = 0; ai < anc.ids.length; ai++) updateDescendantStat(anc.ids[ai], relMin, relMax);
    }
    for (let ei = 0; ei < elemIds.length; ei++) {
      updateDescendantStat(elemIds[ei], _MathMin(1, elemMinScale), _MathMax(1, elemTransformScale));
    }

    if (nextCumScale > maxCumScale) {
      maxCumScale = nextCumScale;
    }

    if (!selfClosing) {
      if (openStack.length >= 512) {
        return { ok: false, reason: "SVG payload nesting depth exceeds inspection limit (512)" };
      }
      pushArr(openStack, {
        tag: localTag,
        ids: elemIds,
        cumScale: nextCumScale,
        minScale: nextMinScale,
        strokeWidth: nextStrokeWidth,
        inheritedMarkerIds: nextInheritedMarkerIds,
        inheritedMarkerMidIds: nextInheritedMarkerMidIds,
        inheritedPaintIds: nextInheritedPaintIds,
      });
    }
  }

  if (hasOversizedGeom && (filterCount > 0 || hasFilterRef || patternCount > 0 || markerCount > 0 || maskCount > 0)) {
    return { ok: false, reason: "SVG filtered, patterned, masked, or marker element geometry exceeds safety limit" };
  }

  // When a viewport-less root `<svg viewBox="...">` (omitting `width` and/or `height`) is rendered
  // into a large destination rect (e.g. `drawImage(img, 0, 0, 4096, 4096)` or `<img width="4096">`),
  // Blink scales its viewBox to `MAX_SURFACE_DIM`. Keep pure vector icons like `viewBox="0 0 24 24"`
  // allowed, but enforce `MAX_SVG_TRANSFORM_SCALE` at `MAX_SURFACE_DIM` whenever filters, patterns,
  // masks, or markers are present so filter radii cannot be amplified by up to 27x in device space.
  const hasScaleSensitiveEffects =
    filterCount > 0 || hasFilterRef || patternCount > 0 || markerCount > 0 || maskCount > 0;
  const rootDrawScaleRatio =
    hasScaleSensitiveEffects && rootMaxDrawVbScale > rootSvgVbScale
      ? rootMaxDrawVbScale / _MathMax(1, rootSvgVbScale)
      : 1;
  if (rootDrawScaleRatio > 1) {
    const worstDrawScale = maxCumScale * rootDrawScaleRatio;
    if (!_isFinite(worstDrawScale) || worstDrawScale > MAX_SVG_TRANSFORM_SCALE) {
      return {
        ok: false,
        reason: `SVG viewBox magnification scale exceeds safety limit (${MAX_SVG_TRANSFORM_SCALE})`,
      };
    }
  }

  // Fold `<use>` -> `<symbol viewBox>` / `<svg viewBox>` viewport-to-viewBox magnification and
  // downscaling into `idScale`, `directRefMinScale`, and `edges` before evaluating transitive
  // scale and `<pattern patternUnits="userSpaceOnUse">` micro-tile bounds.
  for (let ui = 0; ui < useTargetViewports.length; ui++) {
    const u = useTargetViewports[ui];
    const sym = _ReflectApply(_MapGet, symbolViewBoxes, [u.targetId]) as
      | {
          vbW: number;
          vbH: number;
          maxVbW: number;
          maxVbH: number;
          symW: number | null;
          symH: number | null;
          symMinW: number | null;
          symMinH: number | null;
        }
      | undefined;
    if (!sym) continue;
    const effW = u.useW ?? sym.symW ?? rootSvgMaxW ?? MAX_SURFACE_DIM;
    const effH = u.useH ?? sym.symH ?? rootSvgMaxH ?? MAX_SURFACE_DIM;
    const symScale = _MathMax(1, effW / sym.vbW, effH / sym.vbH);
    const totalSymScale = u.callerScale * symScale;
    if (!_isFinite(totalSymScale) || totalSymScale > MAX_SVG_TRANSFORM_SCALE) {
      return {
        ok: false,
        reason: `SVG <symbol> viewBox magnification scale exceeds safety limit (${MAX_SVG_TRANSFORM_SCALE})`,
      };
    }
    const prevSymSc = (_ReflectApply(_MapGet, idScale, [u.targetId]) as number | undefined) ?? 1;
    _ReflectApply(_MapSet, idScale, [u.targetId, _MathMax(prevSymSc, symScale)]);

    const effMinW = u.useMinW ?? sym.symMinW ?? rootSvgMaxW ?? 300;
    const effMinH = u.useMinH ?? sym.symMinH ?? rootSvgMaxH ?? 150;
    const symMinScale = _MathMin(1, effMinW / sym.maxVbW, effMinH / sym.maxVbH);
    if (symMinScale < 1) {
      const combinedMin = u.callerMinScale * symMinScale;
      const prevDirectMin = _ReflectApply(_MapGet, directRefMinScale, [u.targetId]) as number | undefined;
      if (prevDirectMin === undefined || combinedMin < prevDirectMin) {
        _ReflectApply(_MapSet, directRefMinScale, [u.targetId, combinedMin]);
      }
      for (let oi = 0; oi < u.ownerIds.length; oi++) {
        const ownerEdges = _ReflectApply(_MapGet, edges, [u.ownerIds[oi]]) as
          | Array<{ targetId: string; edgeScale: number; edgeMinScale: number; weight: number; markerStrokeScale: number; isPatternHref?: boolean }>
          | undefined;
        if (!ownerEdges) continue;
        for (let ei = 0; ei < ownerEdges.length; ei++) {
          if (ownerEdges[ei].targetId === u.targetId && symMinScale < ownerEdges[ei].edgeMinScale) {
            ownerEdges[ei].edgeMinScale = _MathMin(ownerEdges[ei].edgeMinScale, ownerEdges[ei].edgeMinScale * symMinScale);
          }
        }
      }
    }
  }

  // Resolve transitive `<pattern href="#base">` / `xlink:href="#base"` attribute inheritance
  // (SVG 1.1 §13.3 / SVG 2 §14.3) before enforcing micro-tile, viewBox magnification, and
  // referencing-transform bounds so omitted `patternUnits`, `width`, `height`, `viewBox`,
  // or `patternTransform` cannot bypass limits via template inheritance.
  if (patternDecls.length > 0) {
    const validateResolvedPattern = (
      pat: PatternDecl,
      effUnits: "userSpaceOnUse" | "objectBoundingBox" | null,
      effWidth: string[] | null,
      effHeight: string[] | null,
      effViewBoxes: Array<{ vbW: number; vbH: number }> | null,
      effPatMinTf: number,
      effPatMaxTf: number,
    ): { ok: true } | { ok: false; reason: string } => {
      const isUserSpace = effUnits === "userSpaceOnUse";
      let patW: number | null = null;
      let patH: number | null = null;
      let rawPatMinW: number | null = null;
      let rawPatMinH: number | null = null;
      let rawPatMaxW: number | null = null;
      let rawPatMaxH: number | null = null;
      let rawPatMinPctW: number | null = null;
      let rawPatMinPctH: number | null = null;
      let patBboxFracW: number | null = null;
      let patBboxFracH: number | null = null;
      let patPctW: number | null = null;
      let patPctH: number | null = null;
      const effectivePatScale = pat.parentMinScale * effPatMinTf;
      const patEffDimAttrs = ["width", "height"] as const;
      for (let peda = 0; peda < patEffDimAttrs.length; peda++) {
        const dimAttr = patEffDimAttrs[peda];
        const rawDims = dimAttr === "width" ? effWidth : effHeight;
        if (!rawDims) continue;
        for (let di = 0; di < rawDims.length; di++) {
          const parsed = parseSvgLengthPx(rawDims[di]);
          if (parsed.kind === "invalid") {
            return { ok: false, reason: `SVG <pattern> ${dimAttr} uses invalid syntax` };
          }
          if (isUserSpace) {
            if (parsed.kind === "px") {
              const effDim = parsed.value * effectivePatScale;
              if (
                !_isFinite(parsed.value) ||
                !_isFinite(effDim) ||
                effDim < MIN_SVG_PATTERN_USER_DIM ||
                parsed.value > MAX_SVG_FILTERED_GEOM_COORD
              ) {
                return { ok: false, reason: `SVG <pattern> userSpaceOnUse ${dimAttr} is outside safety bounds` };
              }
              if (dimAttr === "width") {
                patW = patW === null ? effDim : _MathMin(patW, effDim);
                rawPatMinW = rawPatMinW === null ? parsed.value : _MathMin(rawPatMinW, parsed.value);
                rawPatMaxW = rawPatMaxW === null ? parsed.value : _MathMax(rawPatMaxW, parsed.value);
              } else {
                patH = patH === null ? effDim : _MathMin(patH, effDim);
                rawPatMinH = rawPatMinH === null ? parsed.value : _MathMin(rawPatMinH, parsed.value);
                rawPatMaxH = rawPatMaxH === null ? parsed.value : _MathMax(rawPatMaxH, parsed.value);
              }
            } else if (parsed.kind === "percent") {
              const effPct = parsed.value * effPatMinTf;
              if (!_isFinite(parsed.value) || !_isFinite(effPct) || effPct < MIN_SVG_PATTERN_BBOX_PERCENT || parsed.value > 400) {
                return { ok: false, reason: `SVG <pattern> ${dimAttr} percentage is outside safety bounds` };
              }
              if (dimAttr === "width") {
                patPctW = patPctW === null ? effPct : _MathMin(patPctW, effPct);
                rawPatMinPctW = rawPatMinPctW === null ? parsed.value : _MathMin(rawPatMinPctW, parsed.value);
              } else {
                patPctH = patPctH === null ? effPct : _MathMin(patPctH, effPct);
                rawPatMinPctH = rawPatMinPctH === null ? parsed.value : _MathMin(rawPatMinPctH, parsed.value);
              }
            }
          } else {
            if (parsed.kind === "px") {
              const effFrac = parsed.value * effPatMinTf;
              if (!_isFinite(parsed.value) || !_isFinite(effFrac) || effFrac < MIN_SVG_PATTERN_BBOX_FRACTION || parsed.value > 4) {
                return { ok: false, reason: `SVG <pattern> objectBoundingBox ${dimAttr} is outside safety bounds` };
              }
              if (dimAttr === "width") patBboxFracW = patBboxFracW === null ? effFrac : _MathMin(patBboxFracW, effFrac);
              else patBboxFracH = patBboxFracH === null ? effFrac : _MathMin(patBboxFracH, effFrac);
            } else if (parsed.kind === "percent") {
              const effPct = parsed.value * effPatMinTf;
              if (!_isFinite(parsed.value) || !_isFinite(effPct) || effPct < MIN_SVG_PATTERN_BBOX_PERCENT || parsed.value > 400) {
                return { ok: false, reason: `SVG <pattern> ${dimAttr} percentage is outside safety bounds` };
              }
              if (dimAttr === "width") patPctW = patPctW === null ? effPct : _MathMin(patPctW, effPct);
              else patPctH = patPctH === null ? effPct : _MathMin(patPctH, effPct);
            }
          }
        }
      }
      if (isUserSpace && patW !== null && patH !== null && patW * patH < MIN_SVG_PATTERN_USER_AREA) {
        return { ok: false, reason: `SVG <pattern> tile area is below minimum safety limit (${MIN_SVG_PATTERN_USER_AREA} px^2)` };
      }
      if (
        !isUserSpace &&
        patBboxFracW === null &&
        patBboxFracH === null &&
        patPctW === null &&
        patPctH === null &&
        effPatMinTf < MIN_SVG_PATTERN_BBOX_FRACTION
      ) {
        return { ok: false, reason: "SVG <pattern> patternTransform downscale exceeds safety limit" };
      }
      if (isUserSpace) {
        pushArr(userSpacePatterns, {
          ids: pat.ids,
          w: rawPatMinW,
          h: rawPatMinH,
          pctW: rawPatMinPctW,
          pctH: rawPatMinPctH,
          patMinTransformScale: effPatMinTf,
        });
      }
      if (effViewBoxes) {
        const baseScale = pat.hasOwnPatTransform ? pat.baseCumScale : pat.parentCumScale * effPatMaxTf;
        let patCumScale = baseScale;
        for (let vi = 0; vi < effViewBoxes.length; vi++) {
          const { vbW, vbH } = effViewBoxes[vi];
          const effPatW = isUserSpace && rawPatMaxW !== null ? rawPatMaxW : MAX_SURFACE_DIM;
          const effPatH = isUserSpace && rawPatMaxH !== null ? rawPatMaxH : MAX_SURFACE_DIM;
          const vbMagScale = _MathMax(1, effPatW / vbW, effPatH / vbH);
          patCumScale *= vbMagScale;
          if (!_isFinite(patCumScale) || patCumScale > MAX_SVG_TRANSFORM_SCALE) {
            return {
              ok: false,
              reason: `SVG <pattern> viewBox magnification scale exceeds safety limit (${MAX_SVG_TRANSFORM_SCALE})`,
            };
          }
          for (let idi = 0; idi < pat.ids.length; idi++) {
            const prevSc = (_ReflectApply(_MapGet, idScale, [pat.ids[idi]]) as number | undefined) ?? 1;
            _ReflectApply(_MapSet, idScale, [pat.ids[idi], _MathMax(prevSc, patCumScale)]);
          }
        }
      }
      return { ok: true };
    };

    const MAX_PATTERN_HREF_WALK_STEPS = 256;
    let patternHrefWalkSteps = 0;
    for (let pi = 0; pi < patternDecls.length; pi++) {
      const pat = patternDecls[pi];
      if (pat.hrefTargets.length === 0) {
        const res = validateResolvedPattern(
          pat,
          pat.ownUnits,
          pat.ownWidth,
          pat.ownHeight,
          pat.ownViewBoxes,
          pat.ownPatMinTransformScale,
          pat.ownPatMaxTransformScale,
        );
        if (!res.ok) return res;
        continue;
      }
      const walkPatternChain = (
        targetId: string,
        visited: Set<string>,
        depth: number,
        curUnits: "userSpaceOnUse" | "objectBoundingBox" | null,
        curWidth: string[] | null,
        curHeight: string[] | null,
        curViewBoxes: Array<{ vbW: number; vbH: number }> | null,
        curHasPatTf: boolean,
        curPatMinTf: number,
        curPatMaxTf: number,
      ): { ok: true } | { ok: false; reason: string } => {
        if (++patternHrefWalkSteps > MAX_PATTERN_HREF_WALK_STEPS) {
          return { ok: false, reason: "SVG <pattern> href inheritance graph exceeds safety limit" };
        }
        if (_ReflectApply(_SetHas, visited, [targetId]) as boolean) {
          return { ok: false, reason: "SVG payload contains cyclic reference" };
        }
        if (depth > 32) {
          return { ok: false, reason: "SVG <pattern> href inheritance chain exceeds safety limit" };
        }
        const anc = _ReflectApply(_MapGet, patternById, [targetId]) as PatternDecl | undefined;
        if (!anc) {
          return validateResolvedPattern(pat, curUnits, curWidth, curHeight, curViewBoxes, curPatMinTf, curPatMaxTf);
        }
        const nextUnits = curUnits ?? anc.ownUnits;
        const nextWidth = curWidth ?? anc.ownWidth;
        const nextHeight = curHeight ?? anc.ownHeight;
        const nextViewBoxes = curViewBoxes ?? anc.ownViewBoxes;
        const nextHasPatTf = curHasPatTf || anc.hasOwnPatTransform;
        const nextPatMinTf = curHasPatTf ? curPatMinTf : anc.hasOwnPatTransform ? anc.ownPatMinTransformScale : curPatMinTf;
        const nextPatMaxTf = curHasPatTf ? curPatMaxTf : anc.hasOwnPatTransform ? anc.ownPatMaxTransformScale : curPatMaxTf;
        if (anc.hrefTargets.length === 0) {
          return validateResolvedPattern(pat, nextUnits, nextWidth, nextHeight, nextViewBoxes, nextPatMinTf, nextPatMaxTf);
        }
        _ReflectApply(_SetAdd, visited, [targetId]);
        for (let hi = 0; hi < anc.hrefTargets.length; hi++) {
          const branchRes = walkPatternChain(
            anc.hrefTargets[hi],
            visited,
            depth + 1,
            nextUnits,
            nextWidth,
            nextHeight,
            nextViewBoxes,
            nextHasPatTf,
            nextPatMinTf,
            nextPatMaxTf,
          );
          if (!branchRes.ok) {
            _ReflectApply(_SetDelete, visited, [targetId]);
            return branchRes;
          }
        }
        _ReflectApply(_SetDelete, visited, [targetId]);
        return { ok: true };
      };

      const visited = new _Set<string>();
      for (let idi = 0; idi < pat.ids.length; idi++) _ReflectApply(_SetAdd, visited, [pat.ids[idi]]);
      for (let hi = 0; hi < pat.hrefTargets.length; hi++) {
        const res = walkPatternChain(
          pat.hrefTargets[hi],
          visited,
          1,
          pat.ownUnits,
          pat.ownWidth,
          pat.ownHeight,
          pat.ownViewBoxes,
          pat.hasOwnPatTransform,
          pat.ownPatMinTransformScale,
          pat.ownPatMaxTransformScale,
        );
        if (!res.ok) return res;
      }
    }
  }

  // Propagate inherited paint/marker references into `<use href="#target">` shadow subtrees
  // BEFORE the DAG expansion/scale check so `<g fill="url(#p)"><use href="#scaledG"/></g>` and
  // `<g marker-mid="url(#m)"><use href="#pathG"/></g>` (including transitive `<use>` chains)
  // inherit the target subtree's minimum scale, maximum scale, stroke-width, and vertex weight.
  if (useInheritedRefs.length > 0) {
    // Compute bottom-up DP subtree stats across the reference DAG so diamond DAGs
    // (where a node is reached through both an unscaled decoy path and a scaled path)
    // accurately capture the worst-case min/max scale, stroke-width, and vertex weight
    // in O(V + E) time before any synthetic owner -> paint/marker edges are added.
    type SubtreeStats = { minRelScale: number; maxRelScale: number; maxStroke: number; maxVertices: number };
    const subtreeMemo = new _Map<string, SubtreeStats>();
    const subtreeVisiting = new _Set<string>();
    const resolveSubtreeStats = (id: string, depth = 0): SubtreeStats => {
      if (depth > 128 || (_ReflectApply(_SetHas, subtreeVisiting, [id]) as boolean)) {
        return {
          minRelScale: 0,
          maxRelScale: MAX_SVG_TRANSFORM_SCALE + 1,
          maxStroke: MAX_SVG_TRANSFORM_SCALE + 1,
          maxVertices: MAX_SVG_USE_EXPANSION + 1,
        };
      }
      const cached = _ReflectApply(_MapGet, subtreeMemo, [id]) as SubtreeStats | undefined;
      if (cached) return cached;
      _ReflectApply(_SetAdd, subtreeVisiting, [id]);
      const st = _ReflectApply(_MapGet, idDescendantStats, [id]) as SubtreeStats | undefined;
      let minRelScale = st && _isFinite(st.minRelScale) ? _MathMin(1, st.minRelScale) : 1;
      let maxRelScale = st && _isFinite(st.maxRelScale) ? _MathMax(1, st.maxRelScale) : 1;
      let maxStroke = st && _isFinite(st.maxStroke) ? _MathMax(1, st.maxStroke) : 1;
      let maxVertices = st ? _MathMax(1, st.maxVertices) : 1;
      const targets = _ReflectApply(_MapGet, edges, [id]) as
        | Array<{ targetId: string; edgeScale: number; edgeMinScale: number }>
        | undefined;
      if (targets) {
        for (let ti = 0; ti < targets.length; ti++) {
          const e = targets[ti];
          const child = resolveSubtreeStats(e.targetId, depth + 1);
          const edgeMin = e.edgeMinScale * child.minRelScale;
          const edgeMax = e.edgeScale * child.maxRelScale;
          if (_isFinite(edgeMin) && edgeMin < minRelScale) minRelScale = edgeMin;
          if (!_isFinite(edgeMax) || edgeMax > MAX_SVG_TRANSFORM_SCALE) {
            maxRelScale = MAX_SVG_TRANSFORM_SCALE + 1;
          } else if (edgeMax > maxRelScale) {
            maxRelScale = edgeMax;
          }
          if (_isFinite(child.maxStroke) && child.maxStroke > maxStroke) maxStroke = child.maxStroke;
          if (child.maxVertices > maxVertices) maxVertices = child.maxVertices;
        }
      }
      _ReflectApply(_SetDelete, subtreeVisiting, [id]);
      const out: SubtreeStats = { minRelScale, maxRelScale, maxStroke, maxVertices };
      _ReflectApply(_MapSet, subtreeMemo, [id, out]);
      return out;
    };
    const resolvedStats: SubtreeStats[] = [];
    for (let ui = 0; ui < useInheritedRefs.length; ui++) {
      pushArr(resolvedStats, resolveSubtreeStats(useInheritedRefs[ui].targetId, 0));
    }
    const upsertOwnerInheritedEdge = (
      ownerId: string,
      targetId: string,
      edgeScale: number,
      edgeMinScale: number,
      weight: number,
      markerStrokeScale: number,
    ): void => {
      hasRefEdges = true;
      let list = _ReflectApply(_MapGet, edges, [ownerId]) as
        | Array<{ targetId: string; edgeScale: number; edgeMinScale: number; weight: number; markerStrokeScale: number; isPatternHref?: boolean }>
        | undefined;
      if (!list) {
        list = [];
        _ReflectApply(_MapSet, edges, [ownerId, list]);
      }
      for (let ei = 0; ei < list.length; ei++) {
        const existing = list[ei];
        if (existing.targetId === targetId && !existing.isPatternHref) {
          if (edgeScale > existing.edgeScale) existing.edgeScale = edgeScale;
          if (edgeMinScale < existing.edgeMinScale) existing.edgeMinScale = edgeMinScale;
          if (weight > existing.weight) existing.weight = weight;
          if (markerStrokeScale > existing.markerStrokeScale) existing.markerStrokeScale = markerStrokeScale;
          return;
        }
      }
      pushArr(list, { targetId, edgeScale, edgeMinScale, weight, markerStrokeScale, isPatternHref: false });
    };
    for (let ui = 0; ui < useInheritedRefs.length; ui++) {
      const ref = useInheritedRefs[ui];
      const st = resolvedStats[ui];
      const effMin = _MathMin(1, ref.callerMinScale * st.minRelScale);
      const effMax = _MathMax(1, ref.callerScale * st.maxRelScale);
      const effStroke = _MathMax(1, ref.callerStrokeWidth, st.maxStroke);
      for (let pi = 0; pi < ref.paintIds.length; pi++) {
        const pid = ref.paintIds[pi];
        const prevMin = _ReflectApply(_MapGet, directRefMinScale, [pid]) as number | undefined;
        if (prevMin === undefined || effMin < prevMin) {
          _ReflectApply(_MapSet, directRefMinScale, [pid, effMin]);
        }
        if (effMax > ref.callerScale) {
          hasRefEdges = true;
          pushArr(topUseTargets, { targetId: pid, callerScale: effMax, callerMinScale: effMin, weight: 1, markerStrokeScale: 1 });
        }
        for (let oi = 0; oi < ref.ownerEntries.length; oi++) {
          const owner = ref.ownerEntries[oi];
          upsertOwnerInheritedEdge(
            owner.id,
            pid,
            _MathMax(1, owner.relScale * st.maxRelScale),
            _MathMin(1, owner.relMinScale * st.minRelScale),
            1,
            1,
          );
        }
      }
      if (st.maxVertices > 1 || effStroke > ref.callerStrokeWidth || effMax > ref.callerScale) {
        const midWeight = _MathMin(st.maxVertices, MAX_SVG_USE_EXPANSION + 1);
        for (let mi = 0; mi < ref.markerMidIds.length; mi++) {
          const mid = ref.markerMidIds[mi];
          hasRefEdges = true;
          pushArr(topUseTargets, {
            targetId: mid,
            callerScale: effMax,
            callerMinScale: effMin,
            weight: midWeight,
            markerStrokeScale: effStroke,
          });
          for (let oi = 0; oi < ref.ownerEntries.length; oi++) {
            const owner = ref.ownerEntries[oi];
            upsertOwnerInheritedEdge(
              owner.id,
              mid,
              _MathMax(1, owner.relScale * st.maxRelScale),
              _MathMin(1, owner.relMinScale * st.minRelScale),
              midWeight,
              effStroke,
            );
          }
        }
      }
      if (effStroke > ref.callerStrokeWidth || effMax > ref.callerScale) {
        for (let mi = 0; mi < ref.markerIds.length; mi++) {
          const mid = ref.markerIds[mi];
          hasRefEdges = true;
          pushArr(topUseTargets, {
            targetId: mid,
            callerScale: effMax,
            callerMinScale: effMin,
            weight: 1,
            markerStrokeScale: effStroke,
          });
          for (let oi = 0; oi < ref.ownerEntries.length; oi++) {
            const owner = ref.ownerEntries[oi];
            upsertOwnerInheritedEdge(
              owner.id,
              mid,
              _MathMax(1, owner.relScale * st.maxRelScale),
              _MathMin(1, owner.relMinScale * st.minRelScale),
              1,
              effStroke,
            );
          }
        }
      }
    }
  }

  // Evaluate transitive `#id` reference expansion & transform scale across `<use>`, `<pattern>`,
  // `<mask>`, `<marker>`, and `<feImage>` (blocks cyclic references, DAG billion-laughs, and chained scale bombs).
  if (hasRefEdges) {
    const memo = new _Map<string, number>();
    const scaleMemo = new _Map<string, number>();
    const visiting = new _Set<string>();
    const evalExpansion = (id: string): number => {
      if (_ReflectApply(_SetHas, visiting, [id]) as boolean) return -1;
      const cached = _ReflectApply(_MapGet, memo, [id]) as number | undefined;
      if (cached !== undefined) return cached;
      _ReflectApply(_SetAdd, visiting, [id]);
      const targets = _ReflectApply(_MapGet, edges, [id]) as
        | Array<{ targetId: string; edgeScale: number; edgeMinScale: number; weight: number; markerStrokeScale: number }>
        | undefined;
      let total = 1;
      if (targets) {
        for (let ti = 0; ti < targets.length; ti++) {
          const sub = evalExpansion(targets[ti].targetId);
          if (sub < 0) return -1;
          total += targets[ti].weight * sub;
          if (total > MAX_SVG_USE_EXPANSION) {
            _ReflectApply(_SetDelete, visiting, [id]);
            return MAX_SVG_USE_EXPANSION + 1;
          }
        }
      }
      _ReflectApply(_SetDelete, visiting, [id]);
      _ReflectApply(_MapSet, memo, [id, total]);
      return total;
    };
    const evalTransitiveScale = (id: string, skipSelfScale = false): number => {
      if (_ReflectApply(_SetHas, visiting, [id]) as boolean) return -1;
      const cacheKey = skipSelfScale ? `\u0000${id}` : id;
      const cached = _ReflectApply(_MapGet, scaleMemo, [cacheKey]) as number | undefined;
      if (cached !== undefined) return cached;
      _ReflectApply(_SetAdd, visiting, [id]);
      const selfScale = skipSelfScale ? 1 : ((_ReflectApply(_MapGet, idScale, [id]) as number | undefined) ?? 1);
      let maxSub = 1;
      const targets = _ReflectApply(_MapGet, edges, [id]) as
        | Array<{ targetId: string; edgeScale: number; edgeMinScale: number; weight: number; markerStrokeScale: number; isPatternHref?: boolean }>
        | undefined;
      if (targets) {
        for (let ti = 0; ti < targets.length; ti++) {
          const edge = targets[ti];
          const sub = evalTransitiveScale(edge.targetId, Boolean(edge.isPatternHref));
          if (sub < 0) return -1;
          const mScale = (_ReflectApply(_MapGet, markerStrokeUnits, [edge.targetId]) as boolean | undefined)
            ? edge.markerStrokeScale
            : 1;
          const scaledSub = edge.edgeScale * mScale * sub;
          if (scaledSub > maxSub) maxSub = scaledSub;
        }
      }
      _ReflectApply(_SetDelete, visiting, [id]);
      const combined = selfScale * maxSub;
      const clamped = !_isFinite(combined) || combined > MAX_SVG_TRANSFORM_SCALE ? MAX_SVG_TRANSFORM_SCALE + 1 : combined;
      _ReflectApply(_MapSet, scaleMemo, [cacheKey, clamped]);
      return clamped;
    };
    const keyIter = _ReflectApply(_MapKeys, edges, []) as IterableIterator<string>;
    for (;;) {
      const step = _ReflectApply(_MapIterNext, keyIter, []) as IteratorResult<string>;
      if (step.done) break;
      const count = evalExpansion(step.value);
      if (count < 0) return { ok: false, reason: "SVG payload contains cyclic reference" };
      if (count > MAX_SVG_USE_EXPANSION) {
        return { ok: false, reason: `SVG payload exceeds maximum reference expansion limit (${MAX_SVG_USE_EXPANSION})` };
      }
      const sc = evalTransitiveScale(step.value);
      if (sc < 0) return { ok: false, reason: "SVG payload contains cyclic reference" };
      if (sc * rootDrawScaleRatio > MAX_SVG_TRANSFORM_SCALE) {
        return { ok: false, reason: `SVG payload exceeds maximum transitive transform scale (${MAX_SVG_TRANSFORM_SCALE})` };
      }
    }
    let totalTopExpanded = 0;
    for (let ti = 0; ti < topUseTargets.length; ti++) {
      const entry = topUseTargets[ti];
      const count = evalExpansion(entry.targetId);
      if (count < 0) return { ok: false, reason: "SVG payload contains cyclic reference" };
      totalTopExpanded += entry.weight * count;
      if (totalTopExpanded > MAX_SVG_USE_EXPANSION) {
        return { ok: false, reason: `SVG payload exceeds maximum reference expansion limit (${MAX_SVG_USE_EXPANSION})` };
      }
      const sc = evalTransitiveScale(entry.targetId);
      const mScale = (_ReflectApply(_MapGet, markerStrokeUnits, [entry.targetId]) as boolean | undefined)
        ? entry.markerStrokeScale
        : 1;
      const totalSc = sc < 0 ? -1 : entry.callerScale * mScale * sc * rootDrawScaleRatio;
      if (totalSc < 0 || !_isFinite(totalSc) || totalSc > MAX_SVG_TRANSFORM_SCALE) {
        return { ok: false, reason: `SVG payload exceeds maximum transitive transform scale (${MAX_SVG_TRANSFORM_SCALE})` };
      }
    }
  }

  // Enforce `<pattern patternUnits="userSpaceOnUse">` micro-tile bounds in the referencing
  // element's coordinate system (per SVG 1.1 §13.3), including transitive `<use>`/`<g>` downscales.
  if (userSpacePatterns.length > 0) {
    const propagatedMinScale = new _Map<string, number>();
    const propagateMin = (id: string, scale: number, depth: number) => {
      if (depth > 32) return;
      const prev = _ReflectApply(_MapGet, propagatedMinScale, [id]) as number | undefined;
      if (prev !== undefined && scale >= prev) return;
      _ReflectApply(_MapSet, propagatedMinScale, [id, scale]);
      const targets = _ReflectApply(_MapGet, edges, [id]) as
        | Array<{ targetId: string; edgeScale: number; edgeMinScale: number }>
        | undefined;
      if (targets) {
        for (let ti = 0; ti < targets.length; ti++) {
          propagateMin(targets[ti].targetId, scale * targets[ti].edgeMinScale, depth + 1);
        }
      }
    };
    const directIter = _ReflectApply(_MapKeys, directRefMinScale, []) as IterableIterator<string>;
    for (;;) {
      const step = _ReflectApply(_MapIterNext, directIter, []) as IteratorResult<string>;
      if (step.done) break;
      const s = _ReflectApply(_MapGet, directRefMinScale, [step.value]) as number | undefined;
      if (s !== undefined) propagateMin(step.value, s, 0);
    }
    for (let ti = 0; ti < topUseTargets.length; ti++) {
      propagateMin(topUseTargets[ti].targetId, topUseTargets[ti].callerMinScale, 0);
    }
    for (let pi = 0; pi < userSpacePatterns.length; pi++) {
      const pat = userSpacePatterns[pi];
      let refMin = hasStyleTag ? globalMinElementScale : 1;
      for (let idi = 0; idi < pat.ids.length; idi++) {
        const ms = _ReflectApply(_MapGet, propagatedMinScale, [pat.ids[idi]]) as number | undefined;
        if (ms !== undefined && ms < refMin) refMin = ms;
      }
      const effScale = pat.patMinTransformScale * refMin;
      const effW = pat.w !== null ? pat.w * effScale : null;
      const effH = pat.h !== null ? pat.h * effScale : null;
      if (
        (effW !== null && (!_isFinite(effW) || effW < MIN_SVG_PATTERN_USER_DIM)) ||
        (effH !== null && (!_isFinite(effH) || effH < MIN_SVG_PATTERN_USER_DIM))
      ) {
        return { ok: false, reason: "SVG <pattern> userSpaceOnUse tile size under referencing transform is below safety bounds" };
      }
      if (effW !== null && effH !== null && effW * effH < MIN_SVG_PATTERN_USER_AREA) {
        return { ok: false, reason: `SVG <pattern> tile area under referencing transform is below minimum safety limit (${MIN_SVG_PATTERN_USER_AREA} px^2)` };
      }
      const effPctW = pat.pctW !== null ? pat.pctW * effScale : null;
      const effPctH = pat.pctH !== null ? pat.pctH * effScale : null;
      if (
        (effPctW !== null && (!_isFinite(effPctW) || effPctW < MIN_SVG_PATTERN_BBOX_PERCENT)) ||
        (effPctH !== null && (!_isFinite(effPctH) || effPctH < MIN_SVG_PATTERN_BBOX_PERCENT))
      ) {
        return { ok: false, reason: "SVG <pattern> userSpaceOnUse percentage tile size under referencing transform is below safety bounds" };
      }
    }
  }

  return { ok: true };
}

function inspectDecodedSvgText(text: string): { ok: true } | { ok: false; reason: string } {
  // Reject U+001B (ESC) which is forbidden in XML 1.0 and introduces stateful ISO-2022 escape sequences.
  if ((_ReflectApply(_StringIndexOf, text, ["\u001b"]) as number) >= 0) {
    return { ok: false, reason: "SVG payload contains disallowed escape character" };
  }
  const encCheck = inspectXmlDeclaredEncoding(text);
  if (!encCheck.ok) return encCheck;
  if (hasNestedMarkupInSvgStyle(text)) {
    return { ok: false, reason: "SVG payload contains nested XML markup inside <style>" };
  }
  const rawCompact = compactSvgInspectText(text);
  if ((_ReflectApply(_StringIndexOf, rawCompact, ["<!entity"]) as number) >= 0) {
    return { ok: false, reason: "SVG payload contains XML entity declarations" };
  }
  if ((_ReflectApply(_StringIndexOf, rawCompact, ["data:"]) as number) >= 0) {
    return { ok: false, reason: "SVG payload contains embedded data: URL" };
  }
  const stripped = stripXmlMarkupNoise(text);
  if (stripped !== text) {
    const strippedCompact = compactSvgInspectText(stripped);
    if ((_ReflectApply(_StringIndexOf, strippedCompact, ["<!entity"]) as number) >= 0) {
      return { ok: false, reason: "SVG payload contains XML entity declarations" };
    }
    if ((_ReflectApply(_StringIndexOf, strippedCompact, ["data:"]) as number) >= 0) {
      return { ok: false, reason: "SVG payload contains embedded data: URL" };
    }
  }
  // Pass original `text` (NOT `stripped`) to `inspectSvgComplexityAndBounds`: `stripXmlMarkupNoise()`
  // unwraps `<![CDATA[...]]>` bodies for substring checks, which would otherwise let CDATA text like
  // `<desc><![CDATA[<x a="]]></desc>` open a fake double-quoted attribute and hide subsequent elements.
  return inspectSvgComplexityAndBounds(text);
}

/**
 * Inspect an SVG/XML payload to block embedded `data:` URLs (which Blink's SVGImage
 * decodes synchronously or via `<image>` / `<feImage>` / `<style>`), `<!ENTITY`
 * declarations (which can split `data:` across entity expansions or trigger Billion Laughs),
 * and non-UTF-8/UTF-16 encodings (such as `ISO-2022-JP` ESC sequences) that could hide tokens.
 */
export function inspectSvgPayload(bytes: Uint8Array, mimeType?: string): { ok: true } | { ok: false; reason: string } {
  if (bytes.length > MAX_SVG_INSPECT_BYTES) {
    return { ok: false, reason: `SVG payload exceeds maximum size (${MAX_SVG_INSPECT_BYTES} bytes)` };
  }
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0xfe && bytes[3] === 0xff) ||
      (bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0x00 && bytes[3] === 0x00))
  ) {
    return { ok: false, reason: "SVG payload uses unsupported UTF-32 encoding" };
  }
  const mimeCharset = extractMimeCharset(mimeType);
  if (mimeCharset !== null && (!mimeCharset || !ALLOWED_SVG_CHARSETS[mimeCharset])) {
    return { ok: false, reason: `SVG payload uses unsupported charset (${mimeCharset || "empty"})` };
  }
  const utf16 = detectXmlUtf16(bytes);
  if (utf16 === null) {
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] === 0x1b) {
        return { ok: false, reason: "SVG payload contains disallowed escape byte" };
      }
    }
  }
  const primaryMode: "utf8" | "utf16le" | "utf16be" = utf16 ?? "utf8";
  let primaryText: string;
  if (
    primaryMode === "utf8" &&
    mimeCharset !== "utf-16" &&
    mimeCharset !== "utf-16le" &&
    mimeCharset !== "utf-16be"
  ) {
    const strictUtf8 = decodeSvgBytesStrictUtf8(bytes);
    if (strictUtf8 === null) {
      return { ok: false, reason: "SVG payload contains invalid UTF-8 byte sequence" };
    }
    primaryText = strictUtf8;
  } else {
    primaryText = decodeSvgBytes(bytes, primaryMode);
  }
  const primaryRes = inspectDecodedSvgText(primaryText);
  if (!primaryRes.ok) return primaryRes;
  if (mimeCharset === "utf-16le" && primaryMode !== "utf16le") {
    const altRes = inspectDecodedSvgText(decodeSvgBytes(bytes, "utf16le"));
    if (!altRes.ok) return altRes;
  } else if (mimeCharset === "utf-16be" && primaryMode !== "utf16be") {
    const altRes = inspectDecodedSvgText(decodeSvgBytes(bytes, "utf16be"));
    if (!altRes.ok) return altRes;
  } else if (mimeCharset === "utf-16" && primaryMode === "utf8") {
    const leRes = inspectDecodedSvgText(decodeSvgBytes(bytes, "utf16le"));
    if (!leRes.ok) return leRes;
    const beRes = inspectDecodedSvgText(decodeSvgBytes(bytes, "utf16be"));
    if (!beRes.ok) return beRes;
  }
  return { ok: true };
}

export type EncodedImageInspectionResult =
  | {
      ok: true;
      width: number;
      height: number;
      format: "png" | "gif" | "jpeg" | "webp" | "bmp" | "ico" | "avif";
      /** True when EXIF Orientation (5..8) or AVIF `irot` (90/270 deg) swaps display width & height. */
      swappedOrientation?: boolean;
      /** True when orientation metadata is ambiguous/conflicting so both [w,h] and [h,w] must be bounded. */
      maybeRotated?: boolean;
      /**
       * True when multi-frame/multi-entry/crop containers (GIF sub-frames exceeding logical screen,
       * multi-entry ICO, multi-box WebP/JPEG/AVIF, or AVIF `clap` crop) make `[width, height]` an
       * upper bound rather than the exact decoded aspect ratio; single-axis `createImageBitmap`
       * resizes must fail closed and require both `resizeWidth` and `resizeHeight`.
       */
      aspectUncertain?: boolean;
    }
  | { ok: false; isSvg?: boolean; reason: string };

/**
 * Inspect a TIFF/EXIF header starting at `bytes[start..end)` for IFD0 tag 0x0112 (Orientation).
 * Returns `"swapped"` for 90°/270° orientations (5..8), `"normal"` for 1..4 or absent tag,
 * and `"ambiguous"` for malformed/unparseable EXIF payloads so callers fail safe.
 */
function inspectTiffOrientation(bytes: Uint8Array, start: number, end: number): "swapped" | "normal" | "ambiguous" {
  if (end - start < 8) return "ambiguous";
  let le = false;
  if (bytes[start] === 0x49 && bytes[start + 1] === 0x49) {
    le = true;
  } else if (bytes[start] === 0x4d && bytes[start + 1] === 0x4d) {
    le = false;
  } else {
    return "ambiguous";
  }
  const read16 = (off: number): number => (le ? imgU16le(bytes, off) : imgU16be(bytes, off));
  const read32 = (off: number): number => (le ? imgU32le(bytes, off) : imgU32be(bytes, off));
  if (read16(start + 2) !== 42) return "ambiguous";
  const ifdOff = read32(start + 4);
  if (ifdOff < 8 || start + ifdOff + 2 > end) return "ambiguous";
  const ifdPos = start + ifdOff;
  const entryCount = read16(ifdPos);
  if (entryCount > 256 || ifdPos + 2 + entryCount * 12 > end) return "ambiguous";
  let seenOrientation = false;
  let result: "swapped" | "normal" = "normal";
  for (let i = 0; i < entryCount; i++) {
    const ePos = ifdPos + 2 + i * 12;
    const tag = read16(ePos);
    if (tag === 0x0112) {
      if (seenOrientation) return "ambiguous";
      seenOrientation = true;
      const type = read16(ePos + 2);
      const count = read32(ePos + 4);
      if (type !== 3 || count !== 1) return "ambiguous";
      const val = read16(ePos + 8);
      if (val >= 5 && val <= 8) result = "swapped";
      else if (val >= 1 && val <= 4) result = "normal";
      else return "ambiguous";
    }
  }
  return result;
}

/**
 * Inspect an encoded image byte buffer BEFORE invoking Chromium's native image decoder
 * (`createImageBitmap(Blob, ...)` or `HTMLImageElement.prototype.decode()`) and extract
 * its full uncompressed raster dimensions. Fails closed on SVG, truncated, or unrecognized formats.
 */
export function inspectEncodedImageDimensions(
  bytes: Uint8Array,
  maxBytes = MAX_IMAGE_BLOB_BYTES,
): EncodedImageInspectionResult {
  if (bytes.length < 4) return { ok: false, reason: "empty or truncated image buffer" };
  if (bytes.length > maxBytes) {
    return { ok: false, reason: `encoded image exceeds maximum input size (${maxBytes} bytes)` };
  }
  if (looksLikeSvgOrXml(bytes)) {
    return { ok: false, isSvg: true, reason: "SVG/XML image payloads are not allowed" };
  }

  const inspectPngExifOrientation = (
    data: Uint8Array,
    chunkStart: number,
    chunkEnd: number,
  ): { swappedOrientation: boolean; maybeRotated: boolean } => {
    // Bounded walk for PNG `eXIf` chunks so EXIF 90°/270° orientation swaps are accounted for.
    let swappedOrientation = false;
    let sawNormalOrientation = false;
    let maybeRotated = false;
    let pos = chunkStart;
    let chunks = 0;
    while (pos + 12 <= chunkEnd && chunks < 4096) {
      chunks++;
      const chunkLen = imgU32be(data, pos);
      const bodyStart = pos + 8;
      const bodyEnd = bodyStart + chunkLen;
      if (bodyEnd + 4 > chunkEnd) break;
      if (imgMatch4(data, pos + 4, 0x65, 0x58, 0x49, 0x66)) {
        // `eXIf` chunk
        const exifRes = inspectTiffOrientation(data, bodyStart, bodyEnd);
        if (exifRes === "swapped") swappedOrientation = true;
        else if (exifRes === "normal") sawNormalOrientation = true;
        else maybeRotated = true;
      } else if (imgMatch4(data, pos + 4, 0x49, 0x45, 0x4e, 0x44)) {
        break; // IEND
      }
      pos = bodyEnd + 4;
    }
    if (chunks >= 4096 && pos + 12 <= chunkEnd) maybeRotated = true;
    if (swappedOrientation && sawNormalOrientation) maybeRotated = true;
    return { swappedOrientation, maybeRotated };
  };

  // PNG
  if (isPngSignatureAt(bytes, 0)) {
    const width = imgU32be(bytes, 16);
    const height = imgU32be(bytes, 20);
    if (width < 1 || height < 1) return { ok: false, reason: "invalid PNG dimensions" };
    const { swappedOrientation, maybeRotated } = inspectPngExifOrientation(bytes, 8, bytes.length);
    return {
      ok: true,
      width,
      height,
      format: "png",
      ...(swappedOrientation ? { swappedOrientation: true } : {}),
      ...(maybeRotated ? { maybeRotated: true } : {}),
    };
  }

  // GIF87a / GIF89a
  if (
    bytes.length >= 10 &&
    imgMatch4(bytes, 0, 0x47, 0x49, 0x46, 0x38) &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    const lsW = imgU16le(bytes, 6);
    const lsH = imgU16le(bytes, 8);
    let maxW = lsW;
    let maxH = lsH;
    // Bounded walk over GIF blocks so sub-frames larger than the declared logical screen are still bounded.
    if (bytes.length >= 13) {
      const packed = bytes[10];
      const gctSize = (packed & 0x80) !== 0 ? 3 * (1 << ((packed & 0x07) + 1)) : 0;
      let pos = 13 + gctSize;
      let blocks = 0;
      while (pos < bytes.length && blocks < 4096) {
        blocks++;
        const intro = bytes[pos++];
        if (intro === 0x3b) break; // trailer
        if (intro === 0x00) continue; // Skia/Wuffs skips inter-block NUL padding bytes
        if (intro === 0x2c) {
          if (pos + 9 > bytes.length) return { ok: false, reason: "truncated GIF image descriptor" };
          const left = imgU16le(bytes, pos);
          const top = imgU16le(bytes, pos + 2);
          const fw = imgU16le(bytes, pos + 4);
          const fh = imgU16le(bytes, pos + 6);
          const lctPacked = bytes[pos + 8];
          maxW = _MathMax(maxW, left + fw);
          maxH = _MathMax(maxH, top + fh);
          pos += 9;
          if ((lctPacked & 0x80) !== 0) pos += 3 * (1 << ((lctPacked & 0x07) + 1));
          if (pos >= bytes.length) return { ok: false, reason: "truncated GIF image data" };
          pos++; // LZW min code size
          while (pos < bytes.length) {
            const subLen = bytes[pos++];
            if (subLen === 0) break;
            if (pos + subLen > bytes.length) return { ok: false, reason: "truncated GIF image sub-block" };
            pos += subLen;
          }
        } else if (intro === 0x21) {
          if (pos >= bytes.length) return { ok: false, reason: "truncated GIF extension block" };
          pos++; // extension label
          while (pos < bytes.length) {
            const subLen = bytes[pos++];
            if (subLen === 0) break;
            if (pos + subLen > bytes.length) return { ok: false, reason: "truncated GIF extension sub-block" };
            pos += subLen;
          }
        } else {
          return { ok: false, reason: "unexpected GIF block introducer" };
        }
      }
      if (blocks >= 4096 && pos < bytes.length) {
        return { ok: false, reason: "GIF exceeds maximum block count" };
      }
    }
    if (maxW < 1 || maxH < 1) return { ok: false, reason: "invalid GIF dimensions" };
    const aspectUncertain = lsW < 1 || lsH < 1 || maxW !== lsW || maxH !== lsH;
    return {
      ok: true,
      width: maxW,
      height: maxH,
      format: "gif",
      ...(aspectUncertain ? { aspectUncertain: true } : {}),
    };
  }

  // JPEG (SOI = FF D8)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2;
    let markers = 0;
    let maxW = 0;
    let maxH = 0;
    let firstSofW = 0;
    let firstSofH = 0;
    let aspectUncertain = false;
    let swappedOrientation = false;
    let sawNormalOrientation = false;
    let maybeRotated = false;
    while (pos + 1 < bytes.length && markers < 4096) {
      while (pos < bytes.length && bytes[pos] !== 0xff) pos++;
      while (pos < bytes.length && bytes[pos] === 0xff) pos++;
      if (pos >= bytes.length) break;
      markers++;
      const marker = bytes[pos++];
      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (pos + 2 > bytes.length) return { ok: false, reason: "truncated JPEG marker" };
      const segLen = imgU16be(bytes, pos);
      if (segLen < 2 || pos + segLen > bytes.length) return { ok: false, reason: "invalid JPEG segment length" };
      if (marker === 0xe1 && segLen >= 6 && imgMatch4(bytes, pos + 2, 0x45, 0x78, 0x69, 0x66)) {
        // APP1 Exif segment (`Exif\0\0` + TIFF header)
        if (segLen >= 8 && bytes[pos + 6] === 0x00 && bytes[pos + 7] === 0x00) {
          const exifRes = inspectTiffOrientation(bytes, pos + 8, pos + segLen);
          if (exifRes === "swapped") swappedOrientation = true;
          else if (exifRes === "normal") sawNormalOrientation = true;
          else maybeRotated = true;
        } else {
          maybeRotated = true;
        }
      }
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof) {
        if (segLen < 7) return { ok: false, reason: "truncated JPEG SOF marker" };
        const h = imgU16be(bytes, pos + 3);
        const w = imgU16be(bytes, pos + 5);
        if (w < 1 || h < 1) return { ok: false, reason: "invalid JPEG SOF dimensions" };
        if (firstSofW === 0) {
          firstSofW = w;
          firstSofH = h;
        } else if (w !== firstSofW || h !== firstSofH) {
          aspectUncertain = true;
        }
        maxW = _MathMax(maxW, w);
        maxH = _MathMax(maxH, h);
      }
      pos += segLen;
    }
    if (markers >= 4096 && pos + 1 < bytes.length) {
      return { ok: false, reason: "JPEG exceeds maximum marker count" };
    }
    if (maxW < 1 || maxH < 1) return { ok: false, reason: "missing JPEG SOF dimensions" };
    if (swappedOrientation && sawNormalOrientation) maybeRotated = true;
    return {
      ok: true,
      width: maxW,
      height: maxH,
      format: "jpeg",
      ...(swappedOrientation ? { swappedOrientation: true } : {}),
      ...(maybeRotated ? { maybeRotated: true } : {}),
      ...(aspectUncertain ? { aspectUncertain: true } : {}),
    };
  }

  // WebP (RIFF .... WEBP)
  if (bytes.length >= 16 && imgMatch4(bytes, 0, 0x52, 0x49, 0x46, 0x46) && imgMatch4(bytes, 8, 0x57, 0x45, 0x42, 0x50)) {
    let pos = 12;
    let chunks = 0;
    let maxW = 0;
    let maxH = 0;
    let vp8xW = 0;
    let vp8xH = 0;
    let firstChunkW = 0;
    let firstChunkH = 0;
    let aspectUncertain = false;
    const recordWebpDims = (w: number, h: number) => {
      if (w > 0 && h > 0) {
        if (firstChunkW === 0) {
          firstChunkW = w;
          firstChunkH = h;
        } else if (w !== firstChunkW || h !== firstChunkH) {
          aspectUncertain = true;
        }
      }
      maxW = _MathMax(maxW, w);
      maxH = _MathMax(maxH, h);
    };
    let swappedOrientation = false;
    let sawNormalOrientation = false;
    let maybeRotated = false;
    while (pos + 8 <= bytes.length && chunks < 512) {
      chunks++;
      const size = imgU32le(bytes, pos + 4);
      const body = pos + 8;
      if (body + size > bytes.length) break;
      if (imgMatch4(bytes, pos, 0x56, 0x50, 0x38, 0x20) && size >= 10) {
        // VP8 lossy keyframe
        if (bytes[body + 3] === 0x9d && bytes[body + 4] === 0x01 && bytes[body + 5] === 0x2a) {
          recordWebpDims(imgU16le(bytes, body + 6) & 0x3fff, imgU16le(bytes, body + 8) & 0x3fff);
        }
      } else if (imgMatch4(bytes, pos, 0x56, 0x50, 0x38, 0x4c) && size >= 5) {
        // VP8L lossless
        if (bytes[body] === 0x2f) {
          const bits = imgU32le(bytes, body + 1);
          recordWebpDims((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
        }
      } else if (imgMatch4(bytes, pos, 0x56, 0x50, 0x38, 0x58) && size >= 10) {
        // VP8X extended header
        const cw = imgU24le(bytes, body + 4) + 1;
        const ch = imgU24le(bytes, body + 7) + 1;
        if (vp8xW === 0) {
          vp8xW = cw;
          vp8xH = ch;
        } else if (vp8xW !== cw || vp8xH !== ch) {
          aspectUncertain = true;
        }
        recordWebpDims(cw, ch);
      } else if (imgMatch4(bytes, pos, 0x41, 0x4e, 0x4d, 0x46) && size >= 16) {
        // Animated WebP frame offset + dimensions
        const fx = imgU24le(bytes, body) * 2;
        const fy = imgU24le(bytes, body + 3) * 2;
        const fw = imgU24le(bytes, body + 6) + 1;
        const fh = imgU24le(bytes, body + 9) + 1;
        recordWebpDims(fx + fw, fy + fh);
      } else if (imgMatch4(bytes, pos, 0x45, 0x58, 0x49, 0x46)) {
        // WebP EXIF chunk (raw TIFF header or optional `Exif\0\0` prefix)
        const tiffStart =
          size >= 6 && imgMatch4(bytes, body, 0x45, 0x78, 0x69, 0x66) && bytes[body + 4] === 0 && bytes[body + 5] === 0
            ? body + 6
            : body;
        const exifRes = inspectTiffOrientation(bytes, tiffStart, body + size);
        if (exifRes === "swapped") swappedOrientation = true;
        else if (exifRes === "normal") sawNormalOrientation = true;
        else maybeRotated = true;
      }
      const next = body + size + (size & 1);
      if (next <= pos) break;
      pos = next;
    }
    if (chunks >= 512 && pos + 8 <= bytes.length) {
      return { ok: false, reason: "WebP exceeds maximum chunk count" };
    }
    if (maxW < 1 || maxH < 1) return { ok: false, reason: "invalid WebP dimensions" };
    if (vp8xW > 0 && (maxW !== vp8xW || maxH !== vp8xH)) aspectUncertain = true;
    if (swappedOrientation && sawNormalOrientation) maybeRotated = true;
    return {
      ok: true,
      width: maxW,
      height: maxH,
      format: "webp",
      ...(swappedOrientation ? { swappedOrientation: true } : {}),
      ...(maybeRotated ? { maybeRotated: true } : {}),
      ...(aspectUncertain ? { aspectUncertain: true } : {}),
    };
  }

  // BMP ("BM")
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const dibSize = imgU32le(bytes, 14);
    let width = 0;
    let height = 0;
    if (dibSize === 12) {
      width = imgU16le(bytes, 18);
      height = imgU16le(bytes, 20);
    } else if (dibSize >= 40) {
      width = imgI32le(bytes, 18);
      height = _MathAbs(imgI32le(bytes, 22));
    } else {
      return { ok: false, reason: "unsupported BMP header" };
    }
    if (width < 1 || height < 1) return { ok: false, reason: "invalid BMP dimensions" };
    return { ok: true, width, height, format: "bmp" };
  }

  // ICO / CUR (00 00 01 00 or 00 00 02 00)
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    (bytes[2] === 0x01 || bytes[2] === 0x02) &&
    bytes[3] === 0x00
  ) {
    const count = imgU16le(bytes, 4);
    if (count < 1 || count > 256 || 6 + count * 16 > bytes.length) {
      return { ok: false, reason: "invalid ICO/CUR directory" };
    }
    let maxW = 0;
    let maxH = 0;
    let aspectUncertain = count > 1;
    let swappedOrientation = false;
    let maybeRotated = false;
    for (let i = 0; i < count; i++) {
      const off = 6 + i * 16;
      const ew = bytes[off] === 0 ? 256 : bytes[off];
      const eh = bytes[off + 1] === 0 ? 256 : bytes[off + 1];
      maxW = _MathMax(maxW, ew);
      maxH = _MathMax(maxH, eh);
      const bytesInRes = imgU32le(bytes, off + 8);
      const imgOff = imgU32le(bytes, off + 12);
      if (imgOff + 12 <= bytes.length) {
        if (isPngSignatureAt(bytes, imgOff)) {
          const pw = imgU32be(bytes, imgOff + 16);
          const ph = imgU32be(bytes, imgOff + 20);
          if (pw !== ew || ph !== eh) aspectUncertain = true;
          maxW = _MathMax(maxW, pw);
          maxH = _MathMax(maxH, ph);
          const pngEnd = bytesInRes > 0 ? _MathMin(bytes.length, imgOff + bytesInRes) : bytes.length;
          const pngExif = inspectPngExifOrientation(bytes, imgOff + 8, pngEnd);
          if (pngExif.swappedOrientation) swappedOrientation = true;
          if (pngExif.maybeRotated) maybeRotated = true;
          if (pngExif.swappedOrientation || pngExif.maybeRotated) maybeRotated = true;
        } else if (imgU32le(bytes, imgOff) >= 40) {
          const bw = imgI32le(bytes, imgOff + 4);
          const bh = _MathFloor(_MathAbs(imgI32le(bytes, imgOff + 8)) / 2);
          if (bw !== ew || bh !== eh) aspectUncertain = true;
          if (bw > 0) maxW = _MathMax(maxW, bw);
          if (bh > 0) maxH = _MathMax(maxH, bh);
        } else if (imgU32le(bytes, imgOff) === 12) {
          const bw = imgU16le(bytes, imgOff + 4);
          const bh = _MathFloor(imgU16le(bytes, imgOff + 6) / 2);
          if (bw !== ew || bh !== eh) aspectUncertain = true;
          if (bw > 0) maxW = _MathMax(maxW, bw);
          if (bh > 0) maxH = _MathMax(maxH, bh);
        }
      }
    }
    if (maxW < 1 || maxH < 1) return { ok: false, reason: "invalid ICO/CUR dimensions" };
    return {
      ok: true,
      width: maxW,
      height: maxH,
      format: "ico",
      ...(aspectUncertain ? { aspectUncertain: true } : {}),
      ...(swappedOrientation ? { swappedOrientation: true } : {}),
      ...(maybeRotated ? { maybeRotated: true } : {}),
    };
  }

  // AVIF / HEIF (ISOBMFF `ftyp` with avif/avis/mif1/msf1/heic/heix/mif2 brand)
  if (bytes.length >= 16 && imgMatch4(bytes, 4, 0x66, 0x74, 0x79, 0x70)) {
    const ftypSize = imgU32be(bytes, 0);
    if (ftypSize >= 16 && ftypSize <= bytes.length) {
      const isAvifBrand = (o: number): boolean =>
        imgMatch4(bytes, o, 0x61, 0x76, 0x69, 0x66) || // avif
        imgMatch4(bytes, o, 0x61, 0x76, 0x69, 0x73) || // avis
        imgMatch4(bytes, o, 0x6d, 0x69, 0x66, 0x31) || // mif1
        imgMatch4(bytes, o, 0x6d, 0x73, 0x66, 0x31); // msf1
      const isHeicOnlyBrand = (o: number): boolean =>
        imgMatch4(bytes, o, 0x68, 0x65, 0x69, 0x63) || // heic
        imgMatch4(bytes, o, 0x68, 0x65, 0x69, 0x78) || // heix
        imgMatch4(bytes, o, 0x6d, 0x69, 0x66, 0x32); // mif2
      let matchedAvif = isAvifBrand(8);
      let matchedHeic = isHeicOnlyBrand(8);
      for (let bp = 16; bp + 4 <= ftypSize; bp += 4) {
        if (isAvifBrand(bp)) matchedAvif = true;
        if (isHeicOnlyBrand(bp)) matchedHeic = true;
      }
      if (matchedHeic && !matchedAvif) {
        return { ok: false, reason: "unsupported HEIF/HEVC image brand" };
      }
      if (matchedAvif) {
        // Parse AV1 OBU_SEQUENCE_HEADER (AV1 §5.3.1 / §5.5.1) from av1C configOBUs and
        // exact iloc/stco/idat/mdat AV1 item payloads so a forged small `ispe` box cannot
        // hide a giant AV1 bitstream decoded by Chromium's libavif/dav1d.
        const parseAv1SequenceHeader = (
          buf: Uint8Array,
          start: number,
          end: number,
        ): { width: number; height: number } | null => {
          let bitPos = start * 8;
          const bitEnd = end * 8;
          const readBits = (n: number): number => {
            if (n < 0 || bitPos + n > bitEnd) return -1;
            let val = 0;
            for (let k = 0; k < n; k++) {
              const byteIdx = bitPos >> 3;
              const shift = 7 - (bitPos & 7);
              val = val * 2 + ((buf[byteIdx] >> shift) & 1);
              bitPos++;
            }
            return val;
          };
          const seqProfile = readBits(3);
          const stillPicture = readBits(1);
          const reducedStillPictureHeader = readBits(1);
          if (seqProfile < 0 || stillPicture < 0 || reducedStillPictureHeader < 0) return null;
          if (reducedStillPictureHeader) {
            if (readBits(5) < 0) return null; // seq_level_idx[0]
          } else {
            const timingInfoPresent = readBits(1);
            if (timingInfoPresent < 0) return null;
            let decoderModelPresent = 0;
            let bdlm1 = 0;
            if (timingInfoPresent) {
              if (readBits(32) < 0 || readBits(32) < 0) return null;
              const equalPic = readBits(1);
              if (equalPic < 0) return null;
              if (equalPic) {
                // AV1 Bitstream Spec §4.10.3: uvlc() consumes 1-bit flags until it reads
                // a terminating `1` bit, even when `leadingZeros >= 32` (returning 0xFFFFFFFF).
                // Failing to consume the terminating `1` bit at `leadingZeros === 32` desyncs
                // `decoder_model_info_present_flag` and lets a 65535x65535 frame spoof as 1x1.
                let leadingZeros = 0;
                for (;;) {
                  const b = readBits(1);
                  if (b < 0) return null;
                  if (b === 1) break;
                  leadingZeros++;
                  if (leadingZeros > 64) return null;
                }
                if (leadingZeros < 32 && readBits(leadingZeros) < 0) return null;
              }
              decoderModelPresent = readBits(1);
              if (decoderModelPresent < 0) return null;
              if (decoderModelPresent) {
                bdlm1 = readBits(5);
                if (bdlm1 < 0 || readBits(32) < 0 || readBits(5) < 0 || readBits(5) < 0) return null;
              }
            }
            const initDispPresent = readBits(1);
            const opCountMinus1 = readBits(5);
            if (initDispPresent < 0 || opCountMinus1 < 0) return null;
            for (let oi = 0; oi <= opCountMinus1; oi++) {
              if (readBits(12) < 0) return null; // operating_point_idc
              const seqLevelIdx = readBits(5);
              if (seqLevelIdx < 0) return null;
              if (seqLevelIdx > 7 && readBits(1) < 0) return null; // seq_tier
              if (decoderModelPresent) {
                const dmpForOp = readBits(1);
                if (dmpForOp < 0) return null;
                if (dmpForOp) {
                  const nBits = bdlm1 + 1;
                  if (readBits(nBits) < 0 || readBits(nBits) < 0 || readBits(1) < 0) return null;
                }
              }
              if (initDispPresent) {
                const idpForOp = readBits(1);
                if (idpForOp < 0) return null;
                if (idpForOp && readBits(4) < 0) return null;
              }
            }
          }
          const frameWidthBitsMinus1 = readBits(4);
          const frameHeightBitsMinus1 = readBits(4);
          if (frameWidthBitsMinus1 < 0 || frameHeightBitsMinus1 < 0) return null;
          const maxFrameWidthMinus1 = readBits(frameWidthBitsMinus1 + 1);
          const maxFrameHeightMinus1 = readBits(frameHeightBitsMinus1 + 1);
          if (maxFrameWidthMinus1 < 0 || maxFrameHeightMinus1 < 0) return null;
          return { width: maxFrameWidthMinus1 + 1, height: maxFrameHeightMinus1 + 1 };
        };

        let maxW = 0;
        let maxH = 0;
        let firstAvifW = 0;
        let firstAvifH = 0;
        let avifAspectUncertain = false;
        const recordAvifDims = (w: number, h: number) => {
          if (w > 0 && h > 0) {
            if (firstAvifW === 0) {
              firstAvifW = w;
              firstAvifH = h;
            } else if (w !== firstAvifW || h !== firstAvifH) {
              avifAspectUncertain = true;
            }
          }
          maxW = _MathMax(maxW, w);
          maxH = _MathMax(maxH, h);
        };
        let avifSwappedOrientation = false;
        let avifMaybeRotated = false;
        let av1ConfigSeqCount = 0;
        let av1ItemSeqCount = 0;
        let hasAv1CodecBox = false;
        let hasMediaData = false;
        let hasUnsupportedCodec = false;
        let idatStart = -1;
        let idatEnd = -1;
        const mdatRanges: Array<readonly [number, number]> = [];
        const itemTypes: Record<number, string> = _ObjectCreate(null);
        let hasTopLevelMeta = false;
        let hasIinf = false;
        type IlocItem = {
          id: number;
          method: number;
          baseOffset: number;
          extents: Array<readonly [number, number]>;
        };
        const ilocItems: IlocItem[] = [];
        type AvifTrack = {
          isAv1: boolean;
          chunkOffsets: number[];
          hasChunkTable: boolean;
          stscRuns: Array<readonly [number, number]>;
          hasStsc: boolean;
          fixedSampleSize: number;
          sampleCount: number;
          sampleSizes: number[];
          hasStsz: boolean;
          tableInvalid: boolean;
        };
        const avifTracks: AvifTrack[] = [];
        let obuCount = 0;
        const MAX_AV1_OBUS = 4096;

        const scanAv1Obus = (buf: Uint8Array, start: number, end: number): number => {
          let found = 0;
          let p = start;
          while (p < end) {
            if (++obuCount > MAX_AV1_OBUS) return -1;
            const hdr = buf[p++];
            if ((hdr & 0x80) !== 0) return -1;
            const obuType = (hdr >> 3) & 0x0f;
            const hasExt = (hdr & 0x04) !== 0;
            const hasSize = (hdr & 0x02) !== 0;
            if (hasExt) {
              if (p >= end) return -1;
              p++;
            }
            let obuSize: number;
            if (hasSize) {
              let val = 0;
              let shift = 1;
              let done = false;
              for (let k = 0; k < 8; k++) {
                if (p >= end) return -1;
                const b = buf[p++];
                val += (b & 0x7f) * shift;
                if ((b & 0x80) === 0) {
                  done = true;
                  break;
                }
                shift *= 128;
              }
              if (!done || !_isFinite(val) || val < 0 || p + val > end) return -1;
              obuSize = val;
            } else {
              obuSize = end - p;
            }
            const payloadStart = p;
            const payloadEnd = p + obuSize;
            if (obuType === 1 /* OBU_SEQUENCE_HEADER */) {
              const seqDims = parseAv1SequenceHeader(buf, payloadStart, payloadEnd);
              if (!seqDims || seqDims.width < 1 || seqDims.height < 1) return -1;
              recordAvifDims(seqDims.width, seqDims.height);
              found++;
            }
            p = payloadEnd;
          }
          return found;
        };

        const readSizedUInt = (pos: number, size: number, end: number): number => {
          if (size === 0) return 0;
          if (pos + size > end) return -1;
          if (size === 4) return imgU32be(bytes, pos);
          if (size === 8) return imgU64be(bytes, pos);
          return -1;
        };

        let boxes = 0;
        const walkAvif = (start: number, end: number, depth: number, curTrack: AvifTrack | null = null): boolean => {
          if (depth > 8) return false;
          let p = start;
          while (p + 8 <= end) {
            if (++boxes > 1024) return false;
            let sz = imgU32be(bytes, p);
            let hLen = 8;
            if (sz === 1) {
              if (p + 16 > end) return false;
              sz = imgU64be(bytes, p + 8);
              hLen = 16;
            } else if (sz === 0) {
              sz = end - p;
            }
            if (sz < hLen || p + sz > end) return false;
            const bodyStart = p + hLen;
            const bodyEnd = p + sz;
            if (imgMatch4(bytes, p + 4, 0x6d, 0x65, 0x74, 0x61)) {
              // Chromium's libavif only reads the single top-level `meta` box for still AVIF items
              // and ignores `moov/meta`. Reject duplicate top-level `meta` boxes and do not merge
              // nested `moov/meta` boxes into top-level `iinf`/`iloc`/`idat` tables.
              if (depth !== 0) {
                p = bodyEnd;
                continue;
              }
              if (hasTopLevelMeta) return false;
              hasTopLevelMeta = true;
              if (bodyStart + 4 <= bodyEnd && !walkAvif(bodyStart + 4, bodyEnd, depth + 1, curTrack)) return false;
            } else if (imgMatch4(bytes, p + 4, 0x74, 0x72, 0x61, 0x6b)) {
              const nextTrack: AvifTrack = {
                isAv1: false,
                chunkOffsets: [],
                hasChunkTable: false,
                stscRuns: [],
                hasStsc: false,
                fixedSampleSize: 0,
                sampleCount: 0,
                sampleSizes: [],
                hasStsz: false,
                tableInvalid: false,
              };
              pushArr(avifTracks, nextTrack);
              if (!walkAvif(bodyStart, bodyEnd, depth + 1, nextTrack)) return false;
            } else if (
              imgMatch4(bytes, p + 4, 0x6d, 0x6f, 0x6f, 0x66) || // moof
              imgMatch4(bytes, p + 4, 0x6d, 0x76, 0x65, 0x78) || // mvex
              imgMatch4(bytes, p + 4, 0x74, 0x72, 0x61, 0x66) || // traf
              imgMatch4(bytes, p + 4, 0x74, 0x72, 0x75, 0x6e) // trun
            ) {
              // Fail closed on fragmented ISOBMFF movie boxes (`moof`/`mvex`/`traf`/`trun`) in AVIF/avis
              // sequences so fragment-stored AV1 frames cannot bypass `moov`/`stbl` dimension inspection.
              return false;
            } else if (
              imgMatch4(bytes, p + 4, 0x69, 0x70, 0x72, 0x70) || // iprp
              imgMatch4(bytes, p + 4, 0x69, 0x70, 0x63, 0x6f) || // ipco
              imgMatch4(bytes, p + 4, 0x6d, 0x6f, 0x6f, 0x76) || // moov
              imgMatch4(bytes, p + 4, 0x6d, 0x64, 0x69, 0x61) || // mdia
              imgMatch4(bytes, p + 4, 0x6d, 0x69, 0x6e, 0x66) || // minf
              imgMatch4(bytes, p + 4, 0x73, 0x74, 0x62, 0x6c) // stbl
            ) {
              if (!walkAvif(bodyStart, bodyEnd, depth + 1, curTrack)) return false;
            } else if (imgMatch4(bytes, p + 4, 0x69, 0x73, 0x70, 0x65) && bodyStart + 12 <= bodyEnd) {
              recordAvifDims(imgU32be(bytes, bodyStart + 4), imgU32be(bytes, bodyStart + 8));
            } else if (imgMatch4(bytes, p + 4, 0x63, 0x6c, 0x61, 0x70)) {
              // CleanApertureBox (`clap`, ISO/IEC 14496-12 §12.1.4): crops the displayed dimensions
              // relative to `ispe`/AV1 sequence dims, altering the decoded aspect ratio.
              avifAspectUncertain = true;
            } else if (imgMatch4(bytes, p + 4, 0x74, 0x6b, 0x68, 0x64)) {
              // TrackHeaderBox (`tkhd`, ISO/IEC 14496-12 §8.3.2): inspect 3x3 transformation matrix
              // on animated AVIF (`avis`) tracks so 90°/270° rotated tracks cannot spoof aspect ratio.
              if (bodyStart + 4 > bodyEnd) {
                avifMaybeRotated = true;
              } else {
                const ver = bytes[bodyStart];
                const matrixOff = ver === 1 ? bodyStart + 52 : ver === 0 ? bodyStart + 40 : -1;
                if (matrixOff < 0 || matrixOff + 36 > bodyEnd) {
                  avifMaybeRotated = true;
                } else {
                  const ma = imgU32be(bytes, matrixOff);
                  const mb = imgU32be(bytes, matrixOff + 4);
                  const mc = imgU32be(bytes, matrixOff + 12);
                  const md = imgU32be(bytes, matrixOff + 16);
                  if (mb !== 0 || mc !== 0 || ma !== md) {
                    avifMaybeRotated = true;
                    if (ma === 0 && md === 0 && mb !== 0 && mc !== 0) {
                      avifSwappedOrientation = true;
                    }
                  }
                }
              }
            } else if (imgMatch4(bytes, p + 4, 0x69, 0x72, 0x6f, 0x74)) {
              // ImageRotation (`irot`, ISO/IEC 23008-12 §6.5.10): 1-byte angle (0=0°, 1=90°, 2=180°, 3=270°).
              // Because we do not resolve `pitm`/`ipma` item-property associations (an `irot` in `ipco`
              // may belong only to a secondary item, or multiple `irot` boxes may compose/cancel), always
              // set `avifMaybeRotated = true` so callers conservatively bound BOTH `[w, h]` and `[h, w]`
              // orientations, while still recording `avifSwappedOrientation` for 90°/270° metadata.
              avifMaybeRotated = true;
              if (bodyStart < bodyEnd) {
                const angle = bytes[bodyStart] & 0x03;
                if (angle === 1 || angle === 3) avifSwappedOrientation = true;
              }
            } else if (imgMatch4(bytes, p + 4, 0x61, 0x76, 0x31, 0x43) && bodyStart + 4 <= bodyEnd) {
              hasAv1CodecBox = true;
              if (curTrack) curTrack.isAv1 = true;
              if (bodyStart + 4 < bodyEnd) {
                const found = scanAv1Obus(bytes, bodyStart + 4, bodyEnd);
                if (found < 0) return false;
                av1ConfigSeqCount += found;
              }
            } else if (imgMatch4(bytes, p + 4, 0x69, 0x64, 0x61, 0x74)) {
              hasMediaData = true;
              if (idatStart >= 0) return false;
              idatStart = bodyStart;
              idatEnd = bodyEnd;
            } else if (imgMatch4(bytes, p + 4, 0x6d, 0x64, 0x61, 0x74)) {
              hasMediaData = true;
              pushArr(mdatRanges, [bodyStart, bodyEnd]);
            } else if (imgMatch4(bytes, p + 4, 0x69, 0x69, 0x6e, 0x66) && bodyStart + 6 <= bodyEnd) {
              // ItemInfoBox (`iinf`): FullBox + count (u16 v0, u32 v1+) + `infe` children.
              if (hasIinf) return false;
              hasIinf = true;
              const ver = bytes[bodyStart];
              const infeStart = ver === 0 ? bodyStart + 6 : bodyStart + 8;
              if (infeStart <= bodyEnd && !walkAvif(infeStart, bodyEnd, depth + 1, curTrack)) return false;
            } else if (imgMatch4(bytes, p + 4, 0x69, 0x6e, 0x66, 0x65) && bodyStart + 12 <= bodyEnd) {
              // ItemInfoEntry (`infe`): v2 uses u16 item_ID + u16 protection + 4B item_type; v3 uses u32 item_ID.
              const ver = bytes[bodyStart];
              let itemId = -1;
              let typeOff = -1;
              if (ver === 2 && bodyStart + 12 <= bodyEnd) {
                itemId = imgU16be(bytes, bodyStart + 4);
                typeOff = bodyStart + 8;
              } else if (ver === 3 && bodyStart + 14 <= bodyEnd) {
                itemId = imgU32be(bytes, bodyStart + 4);
                typeOff = bodyStart + 10;
              }
              if (itemId >= 0 && typeOff + 4 <= bodyEnd) {
                // Fail closed on duplicate item IDs so a later entry cannot shadow an earlier `av01` item.
                if (itemTypes[itemId] !== undefined) return false;
                const tStr =
                  _StringFromCharCode(bytes[typeOff], bytes[typeOff + 1], bytes[typeOff + 2], bytes[typeOff + 3]);
                itemTypes[itemId] = tStr;
                if (tStr === "hvc1" || tStr === "hev1") hasUnsupportedCodec = true;
                if (tStr === "Exif") avifMaybeRotated = true;
              }
            } else if (imgMatch4(bytes, p + 4, 0x69, 0x6c, 0x6f, 0x63) && bodyStart + 8 <= bodyEnd) {
              // ItemLocationBox (`iloc`, ISO/IEC 14496-12 §8.11.3)
              const ver = bytes[bodyStart];
              if (ver > 2) return false;
              let q = bodyStart + 4;
              const offSize = bytes[q] >> 4;
              const lenSize = bytes[q] & 0x0f;
              const baseOffSize = bytes[q + 1] >> 4;
              const idxSize = ver === 1 || ver === 2 ? bytes[q + 1] & 0x0f : 0;
              q += 2;
              if (
                (offSize !== 0 && offSize !== 4 && offSize !== 8) ||
                (lenSize !== 0 && lenSize !== 4 && lenSize !== 8) ||
                (baseOffSize !== 0 && baseOffSize !== 4 && baseOffSize !== 8) ||
                (idxSize !== 0 && idxSize !== 4 && idxSize !== 8)
              ) {
                return false;
              }
              let itemCount = 0;
              if (ver < 2) {
                if (q + 2 > bodyEnd) return false;
                itemCount = imgU16be(bytes, q);
                q += 2;
              } else {
                if (q + 4 > bodyEnd) return false;
                itemCount = imgU32be(bytes, q);
                q += 4;
              }
              if (itemCount > 1024) return false;
              for (let ii = 0; ii < itemCount; ii++) {
                let id = 0;
                if (ver < 2) {
                  if (q + 2 > bodyEnd) return false;
                  id = imgU16be(bytes, q);
                  q += 2;
                } else {
                  if (q + 4 > bodyEnd) return false;
                  id = imgU32be(bytes, q);
                  q += 4;
                }
                let method = 0;
                if (ver === 1 || ver === 2) {
                  if (q + 2 > bodyEnd) return false;
                  method = imgU16be(bytes, q) & 0x0f;
                  q += 2;
                }
                if (method > 1) return false; // Fail closed on construction_method === 2 (item-relative).
                if (q + 2 > bodyEnd) return false;
                const dataRefIdx = imgU16be(bytes, q);
                q += 2;
                if (dataRefIdx !== 0) return false;
                const baseOff = readSizedUInt(q, baseOffSize, bodyEnd);
                if (baseOff < 0) return false;
                q += baseOffSize;
                if (q + 2 > bodyEnd) return false;
                const extCount = imgU16be(bytes, q);
                q += 2;
                if (extCount > 64) return false;
                const extents: Array<readonly [number, number]> = [];
                for (let ei = 0; ei < extCount; ei++) {
                  if (idxSize > 0) {
                    if (q + idxSize > bodyEnd) return false;
                    q += idxSize;
                  }
                  const eOff = readSizedUInt(q, offSize, bodyEnd);
                  if (eOff < 0) return false;
                  q += offSize;
                  const eLen = readSizedUInt(q, lenSize, bodyEnd);
                  if (eLen < 0) return false;
                  q += lenSize;
                  pushArr(extents, [eOff, eLen]);
                }
                pushArr(ilocItems, { id, method, baseOffset: baseOff, extents });
              }
            } else if (imgMatch4(bytes, p + 4, 0x73, 0x74, 0x63, 0x6f) && bodyStart + 8 <= bodyEnd) {
              if (curTrack) {
                const cnt = imgU32be(bytes, bodyStart + 4);
                if (curTrack.hasChunkTable || cnt > 4096 || bodyStart + 8 + cnt * 4 > bodyEnd) {
                  curTrack.tableInvalid = true;
                } else {
                  curTrack.hasChunkTable = true;
                  for (let ci = 0; ci < cnt; ci++) {
                    pushArr(curTrack.chunkOffsets, imgU32be(bytes, bodyStart + 8 + ci * 4));
                  }
                }
              }
            } else if (imgMatch4(bytes, p + 4, 0x63, 0x6f, 0x36, 0x34) && bodyStart + 8 <= bodyEnd) {
              if (curTrack) {
                const cnt = imgU32be(bytes, bodyStart + 4);
                if (curTrack.hasChunkTable || cnt > 4096 || bodyStart + 8 + cnt * 8 > bodyEnd) {
                  curTrack.tableInvalid = true;
                } else {
                  curTrack.hasChunkTable = true;
                  for (let ci = 0; ci < cnt; ci++) {
                    pushArr(curTrack.chunkOffsets, imgU64be(bytes, bodyStart + 8 + ci * 8));
                  }
                }
              }
            } else if (imgMatch4(bytes, p + 4, 0x73, 0x74, 0x73, 0x63) && bodyStart + 8 <= bodyEnd) {
              if (curTrack) {
                const cnt = imgU32be(bytes, bodyStart + 4);
                if (curTrack.hasStsc || cnt > 4096 || bodyStart + 8 + cnt * 12 > bodyEnd) {
                  curTrack.tableInvalid = true;
                } else {
                  curTrack.hasStsc = true;
                  for (let ri = 0; ri < cnt; ri++) {
                    const firstChunk = imgU32be(bytes, bodyStart + 8 + ri * 12);
                    const samplesPerChunk = imgU32be(bytes, bodyStart + 12 + ri * 12);
                    pushArr(curTrack.stscRuns, [firstChunk, samplesPerChunk]);
                  }
                }
              }
            } else if (imgMatch4(bytes, p + 4, 0x73, 0x74, 0x73, 0x7a) && bodyStart + 12 <= bodyEnd) {
              if (curTrack) {
                const fixedSize = imgU32be(bytes, bodyStart + 4);
                const cnt = imgU32be(bytes, bodyStart + 8);
                if (curTrack.hasStsz || cnt > 4096 || (fixedSize === 0 && bodyStart + 12 + cnt * 4 > bodyEnd)) {
                  curTrack.tableInvalid = true;
                } else {
                  curTrack.hasStsz = true;
                  curTrack.fixedSampleSize = fixedSize;
                  curTrack.sampleCount = cnt;
                  if (fixedSize === 0) {
                    for (let si = 0; si < cnt; si++) {
                      pushArr(curTrack.sampleSizes, imgU32be(bytes, bodyStart + 12 + si * 4));
                    }
                  }
                }
              }
            } else if (imgMatch4(bytes, p + 4, 0x73, 0x74, 0x7a, 0x32) && bodyStart + 12 <= bodyEnd) {
              if (curTrack) {
                const fieldSize = bytes[bodyStart + 7];
                const cnt = imgU32be(bytes, bodyStart + 8);
                const neededBytes =
                  fieldSize === 4 ? ((cnt + 1) >> 1) : fieldSize === 8 ? cnt : fieldSize === 16 ? cnt * 2 : -1;
                if (curTrack.hasStsz || neededBytes < 0 || cnt > 4096 || bodyStart + 12 + neededBytes > bodyEnd) {
                  curTrack.tableInvalid = true;
                } else {
                  curTrack.hasStsz = true;
                  curTrack.fixedSampleSize = 0;
                  curTrack.sampleCount = cnt;
                  const dataOff = bodyStart + 12;
                  for (let si = 0; si < cnt; si++) {
                    let sSize = 0;
                    if (fieldSize === 4) {
                      const b = bytes[dataOff + (si >> 1)];
                      sSize = (si & 1) === 0 ? (b >> 4) & 0x0f : b & 0x0f;
                    } else if (fieldSize === 8) {
                      sSize = bytes[dataOff + si];
                    } else {
                      sSize = imgU16be(bytes, dataOff + si * 2);
                    }
                    pushArr(curTrack.sampleSizes, sSize);
                  }
                }
              }
            } else if (imgMatch4(bytes, p + 4, 0x73, 0x74, 0x73, 0x64) && bodyStart + 8 <= bodyEnd) {
              const rawCnt = imgU32be(bytes, bodyStart + 4);
              if (rawCnt > 16) return false;
              let ep = bodyStart + 8;
              for (let i = 0; i < rawCnt; i++) {
                if (ep + 8 > bodyEnd) return false;
                let esz = imgU32be(bytes, ep);
                let ehLen = 8;
                if (esz === 1) {
                  if (ep + 16 > bodyEnd) return false;
                  esz = imgU64be(bytes, ep + 8);
                  ehLen = 16;
                } else if (esz === 0) {
                  esz = bodyEnd - ep;
                }
                if (esz < ehLen + 28 || ep + esz > bodyEnd) return false;
                const entryTypeOff = ep + 4;
                const visualOff = ep + ehLen;
                if (
                  imgMatch4(bytes, entryTypeOff, 0x68, 0x76, 0x63, 0x31) || // hvc1
                  imgMatch4(bytes, entryTypeOff, 0x68, 0x65, 0x76, 0x31) // hev1
                ) {
                  hasUnsupportedCodec = true;
                } else if (imgMatch4(bytes, entryTypeOff, 0x61, 0x76, 0x30, 0x31)) {
                  if (curTrack) curTrack.isAv1 = true;
                  // VisualSampleEntry stores width/height as u16be at +24/+26 after the box header, child boxes at +78.
                  recordAvifDims(imgU16be(bytes, visualOff + 24), imgU16be(bytes, visualOff + 26));
                  if (visualOff + 78 <= ep + esz && !walkAvif(visualOff + 78, ep + esz, depth + 1, curTrack)) return false;
                }
                ep += esz;
              }
            }
            p = bodyEnd;
          }
          return true;
        };

        if (!walkAvif(0, bytes.length, 0) || hasUnsupportedCodec) {
          return { ok: false, reason: "invalid or unsupported AVIF/HEIF container" };
        }

        // Inspect all AV1 item payloads and derived `grid`/`iovl` canvas dimensions referenced by `iloc`.
        const isNonAv1MetaItemType = (t: string | undefined): boolean =>
          t === "Exif" || t === "mime" || t === "uri " || t === "iden" || t === "tmap";
        const inspectDerivedImagePayload = (
          kind: "grid" | "iovl",
          buf: Uint8Array,
          start: number,
          end: number,
        ): boolean => {
          const len = end - start;
          if (kind === "grid") {
            // ISO/IEC 23008-12 §6.6.2.3.2 ImageGrid: version(1), flags(1), rows_m1(1), cols_m1(1), output_width/height (2B or 4B each).
            if (len < 8 || buf[start] !== 0) return false;
            const fieldLen32 = (buf[start + 1] & 1) !== 0;
            if (fieldLen32) {
              if (len < 12) return false;
              const gw = imgU32be(buf, start + 4);
              const gh = imgU32be(buf, start + 8);
              if (gw < 1 || gh < 1) return false;
              recordAvifDims(gw, gh);
            } else {
              const gw = imgU16be(buf, start + 4);
              const gh = imgU16be(buf, start + 6);
              if (gw < 1 || gh < 1) return false;
              recordAvifDims(gw, gh);
            }
            return true;
          }
          // ISO/IEC 23008-12 §6.6.2.4.2 ImageOverlay (`iovl`):
          // version(u8) + flags(u8) + canvas_fill_value(always 4x u16 = 8B, fixed regardless of flags & 1)
          // followed by output_width & output_height using FieldLength = ((flags & 1) + 1) * 16 (2B or 4B each).
          if (len < 14 || buf[start] !== 0) return false;
          const fieldLen32 = (buf[start + 1] & 1) !== 0;
          if (fieldLen32) {
            if (len < 18) return false;
            const ow = imgU32be(buf, start + 10);
            const oh = imgU32be(buf, start + 14);
            if (ow < 1 || oh < 1) return false;
            recordAvifDims(ow, oh);
          } else {
            const ow = imgU16be(buf, start + 10);
            const oh = imgU16be(buf, start + 12);
            if (ow < 1 || oh < 1) return false;
            recordAvifDims(ow, oh);
          }
          return true;
        };
        if (ilocItems.length > 0) {
          let totalReassembled = 0;
          for (let ii = 0; ii < ilocItems.length; ii++) {
            const item = ilocItems[ii];
            const tStr = itemTypes[item.id];
            if (hasIinf && isNonAv1MetaItemType(tStr)) continue;
            const isDerived = hasIinf && (tStr === "grid" || tStr === "iovl");
            if (hasIinf && !isDerived && tStr !== undefined && tStr !== "av01") {
              return { ok: false, reason: "AVIF contains unsupported image item type" };
            }
            const origin = item.method === 1 ? idatStart : 0;
            const limit = item.method === 1 ? idatEnd : bytes.length;
            if (item.method === 1 && idatStart < 0) {
              return { ok: false, reason: "AVIF iloc references missing idat box" };
            }
            if (item.extents.length === 0) continue;
            if (item.extents.length === 1) {
              const extOff = origin + item.baseOffset + item.extents[0][0];
              const extLen = item.extents[0][1] === 0 ? limit - extOff : item.extents[0][1];
              if (extOff < origin || extLen < 0 || extOff + extLen > limit) {
                return { ok: false, reason: "AVIF iloc extent out of bounds" };
              }
              if (isDerived) {
                if (!inspectDerivedImagePayload(tStr as "grid" | "iovl", bytes, extOff, extOff + extLen)) {
                  return { ok: false, reason: `invalid AVIF ${tStr} item payload` };
                }
              } else {
                const found = scanAv1Obus(bytes, extOff, extOff + extLen);
                if (found < 0) return { ok: false, reason: "invalid AV1 OBU bitstream in AVIF item" };
                av1ItemSeqCount += found;
              }
            } else {
              let itemLen = 0;
              for (let ei = 0; ei < item.extents.length; ei++) {
                const extOff = origin + item.baseOffset + item.extents[ei][0];
                const extLen = item.extents[ei][1] === 0 ? limit - extOff : item.extents[ei][1];
                if (extOff < origin || extLen < 0 || extOff + extLen > limit) {
                  return { ok: false, reason: "AVIF iloc extent out of bounds" };
                }
                itemLen += extLen;
              }
              totalReassembled += itemLen;
              if (totalReassembled > maxBytes) {
                return { ok: false, reason: "AVIF reassembled item exceeds size cap" };
              }
              const joined = new _Uint8Array(itemLen);
              let dst = 0;
              for (let ei = 0; ei < item.extents.length; ei++) {
                const extOff = origin + item.baseOffset + item.extents[ei][0];
                const extLen = item.extents[ei][1] === 0 ? limit - extOff : item.extents[ei][1];
                const slice = _ReflectApply(_u8Subarray, bytes, [extOff, extOff + extLen]) as Uint8Array;
                _ReflectApply(_u8Set, joined, [slice, dst]);
                dst += extLen;
              }
              if (isDerived) {
                if (!inspectDerivedImagePayload(tStr as "grid" | "iovl", joined, 0, joined.length)) {
                  return { ok: false, reason: `invalid AVIF ${tStr} item payload` };
                }
              } else {
                const found = scanAv1Obus(joined, 0, joined.length);
                if (found < 0) return { ok: false, reason: "invalid AV1 OBU bitstream in AVIF item" };
                av1ItemSeqCount += found;
              }
            }
          }
        }
        if (avifTracks.length > 0) {
          // Animated AVIF (`avis`/`msf1`): resolve exact sample ranges per AV1 track from its own
          // `stco`/`co64` + `stsc` + `stsz`/`stz2` tables so interleaved non-AV1 tracks are never
          // parsed as AV1 OBUs and aliased/malformed tables fail closed. Run even when `iloc` items
          // are also present (standard `avis` files carry both a primary cover item and tracks).
          let scannedAv1Tracks = 0;
          let totalTrackScannedBytes = 0;
          for (let ti = 0; ti < avifTracks.length; ti++) {
            const tr = avifTracks[ti];
            if (!tr.isAv1) continue;
            scannedAv1Tracks++;
            if (tr.tableInvalid || !tr.hasChunkTable || !tr.hasStsz || tr.chunkOffsets.length === 0 || tr.sampleCount === 0) {
              return { ok: false, reason: "invalid AVIF track sample table" };
            }
            const runs: Array<readonly [number, number]> =
              tr.stscRuns.length > 0
                ? tr.stscRuns
                : tr.sampleCount === tr.chunkOffsets.length
                  ? [[1, 1]]
                  : [];
            if (runs.length === 0 || runs[0][0] !== 1) {
              return { ok: false, reason: "invalid AVIF track stsc table" };
            }
            for (let ri = 0; ri < runs.length; ri++) {
              if (runs[ri][1] <= 0 || (ri > 0 && runs[ri][0] <= runs[ri - 1][0])) {
                return { ok: false, reason: "invalid AVIF track stsc table" };
              }
            }
            let runIdx = 0;
            let sampleIdx = 0;
            for (let ci = 0; ci < tr.chunkOffsets.length && sampleIdx < tr.sampleCount; ci++) {
              const chunkNum = ci + 1;
              while (runIdx + 1 < runs.length && chunkNum >= runs[runIdx + 1][0]) runIdx++;
              const n = _MathMin(runs[runIdx][1], tr.sampleCount - sampleIdx);
              let curOff = tr.chunkOffsets[ci];
              if (!_isFinite(curOff) || curOff < 0 || curOff > bytes.length) {
                return { ok: false, reason: "AVIF track chunk offset out of bounds" };
              }
              for (let k = 0; k < n; k++) {
                const sSize = tr.fixedSampleSize > 0 ? tr.fixedSampleSize : tr.sampleSizes[sampleIdx + k];
                if (!_isFinite(sSize) || sSize < 0 || curOff + sSize > bytes.length) {
                  return { ok: false, reason: "AVIF track sample range out of bounds" };
                }
                totalTrackScannedBytes += sSize;
                if (totalTrackScannedBytes > maxBytes) {
                  return { ok: false, reason: "AVIF track scanned bytes exceed size cap" };
                }
                if (sSize > 0) {
                  const found = scanAv1Obus(bytes, curOff, curOff + sSize);
                  if (found < 0) return { ok: false, reason: "invalid AV1 OBU bitstream in AVIF track" };
                  av1ItemSeqCount += found;
                }
                curOff += sSize;
              }
              sampleIdx += n;
            }
            if (sampleIdx !== tr.sampleCount) {
              return { ok: false, reason: "AVIF track sample table truncated" };
            }
          }
          if (scannedAv1Tracks === 0 && ilocItems.length === 0 && hasMediaData) {
            return { ok: false, reason: "AVIF container has no AV1 track" };
          }
        }
        if (ilocItems.length === 0 && avifTracks.length === 0 && hasMediaData) {
          // Fallback when mdat/idat is present without iloc or track offsets: scan raw OBU streams.
          for (let mi = 0; mi < mdatRanges.length; mi++) {
            const found = scanAv1Obus(bytes, mdatRanges[mi][0], mdatRanges[mi][1]);
            if (found < 0) return { ok: false, reason: "invalid AV1 OBU bitstream in AVIF mdat" };
            av1ItemSeqCount += found;
          }
          if (idatStart >= 0 && idatEnd > idatStart) {
            const found = scanAv1Obus(bytes, idatStart, idatEnd);
            if (found < 0) return { ok: false, reason: "invalid AV1 OBU bitstream in AVIF idat" };
            av1ItemSeqCount += found;
          }
        }

        if (maxW < 1 || maxH < 1) {
          return { ok: false, reason: "invalid or missing AVIF/HEIF dimensions" };
        }
        if ((hasMediaData || hasAv1CodecBox) && av1ConfigSeqCount + av1ItemSeqCount === 0) {
          return { ok: false, reason: "AVIF media payload missing parseable AV1 sequence header" };
        }
        return {
          ok: true,
          width: maxW,
          height: maxH,
          format: "avif",
          ...(avifSwappedOrientation ? { swappedOrientation: true } : {}),
          ...(avifMaybeRotated ? { maybeRotated: true } : {}),
          ...(avifAspectUncertain ? { aspectUncertain: true } : {}),
        };
      }
    }
  }

  return { ok: false, reason: "unsupported or unrecognized image format" };
}

function stripWhatwgUrlControls(raw: string): string {
  const len = raw.length;
  if (len === 0) return raw;
  let start = 0;
  while (start < len && (_ReflectApply(_StringCharCodeAt, raw, [start]) as number) <= 0x20) {
    start++;
  }
  let end = len;
  while (end > start && (_ReflectApply(_StringCharCodeAt, raw, [end - 1]) as number) <= 0x20) {
    end--;
  }
  let hasTabOrNl = false;
  for (let i = start; i < end; i++) {
    const c = _ReflectApply(_StringCharCodeAt, raw, [i]) as number;
    if (c === 0x09 || c === 0x0a || c === 0x0d) {
      hasTabOrNl = true;
      break;
    }
  }
  if (!hasTabOrNl) {
    return start === 0 && end === len ? raw : (_ReflectApply(_StringSlice, raw, [start, end]) as string);
  }
  let out = "";
  let segStart = start;
  for (let i = start; i < end; i++) {
    const c = _ReflectApply(_StringCharCodeAt, raw, [i]) as number;
    if (c === 0x09 || c === 0x0a || c === 0x0d) {
      if (i > segStart) out += _ReflectApply(_StringSlice, raw, [segStart, i]) as string;
      segStart = i + 1;
    }
  }
  if (end > segStart) out += _ReflectApply(_StringSlice, raw, [segStart, end]) as string;
  return out;
}

export function decodeDataUrlBytes(
  url: string,
  maxBytes: number,
):
  | { ok: true; bytes: Uint8Array; isSvgMime: boolean; isImageMime: boolean; isCssMime: boolean; mimeType: string; hasFragment: boolean }
  | { ok: false; reason: string } {
  const normalized = stripWhatwgUrlControls(url);
  if (normalized.length < 6) return { ok: false, reason: "malformed data: image URL" };
  const prefixLower = _ReflectApply(_StringToLowerCase, _ReflectApply(_StringSlice, normalized, [0, 5]), []) as string;
  if (prefixLower !== "data:") return { ok: false, reason: "malformed data: image URL" };
  // Per WHATWG URL & SVG 1.1 §17.3.2, `#fragment` terminates the `data:` payload and can apply
  // `#svgView(viewBox(...);transform(...))` to an SVG document. Strip `#fragment` before decoding
  // and expose `hasFragment` so SVG callers can fail closed.
  const hashIdx = _ReflectApply(_StringIndexOf, normalized, ["#"]) as number;
  const hasFragment = hashIdx >= 0;
  const withoutFragment = hasFragment ? (_ReflectApply(_StringSlice, normalized, [0, hashIdx]) as string) : normalized;
  const comma = _ReflectApply(_StringIndexOf, withoutFragment, [","]) as number;
  if (comma < 5) return { ok: false, reason: "malformed data: image URL" };
  const meta = _ReflectApply(_StringToLowerCase, _ReflectApply(_StringSlice, withoutFragment, [5, comma]), []) as string;
  const payload = _ReflectApply(_StringSlice, withoutFragment, [comma + 1]) as string;
  const firstSemi = _ReflectApply(_StringIndexOf, meta, [";"]) as number;
  const rawEssence = firstSemi >= 0 ? (_ReflectApply(_StringSlice, meta, [0, firstSemi]) as string) : meta;
  const essence = _ReflectApply(_StringTrim, rawEssence, []) as string;
  const isSvgMime = essence === "image/svg+xml";
  const isImageMime = _ReflectApply(_StringStartsWith, essence, ["image/"]) as boolean;
  const isCssMime = essence === "text/css";
  let isBase64 = false;
  if (firstSemi >= 0) {
    let lastSemi = firstSemi;
    let nextSemi = _ReflectApply(_StringIndexOf, meta, [";", lastSemi + 1]) as number;
    while (nextSemi >= 0) {
      lastSemi = nextSemi;
      nextSemi = _ReflectApply(_StringIndexOf, meta, [";", lastSemi + 1]) as number;
    }
    const tailToken = _ReflectApply(_StringTrim, _ReflectApply(_StringSlice, meta, [lastSemi + 1]), []) as string;
    isBase64 = tailToken === "base64";
  }
  if (isBase64) {
    if (!_atob) return { ok: false, reason: "base64 decoding unavailable" };
    // Quick pre-check before atob() allocates.
    if (payload.length > _MathCeil((maxBytes * 4) / 3) + 1024) {
      return { ok: false, reason: `data: image exceeds maximum input size (${maxBytes} bytes)` };
    }
    try {
      const bin = _atob(_ReflectApply(_StringTrim, payload, []) as string);
      if (bin.length > maxBytes) {
        return { ok: false, reason: `data: image exceeds maximum input size (${maxBytes} bytes)` };
      }
      const out = new _Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        out[i] = (_ReflectApply(_StringCharCodeAt, bin, [i]) as number) & 0xff;
      }
      return { ok: true, bytes: out, isSvgMime, isImageMime, isCssMime, mimeType: meta, hasFragment };
    } catch {
      return { ok: false, reason: "invalid base64 data: image URL" };
    }
  }
  if (payload.length > maxBytes * 3) {
    return { ok: false, reason: `data: image exceeds maximum input size (${maxBytes} bytes)` };
  }
  const hexValue = (index: number): number => {
    const c = _ReflectApply(_StringCharCodeAt, payload, [index]) as number;
    if (c >= 0x30 && c <= 0x39) return c - 0x30;
    if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
    if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10;
    return -1;
  };
  // Per WHATWG URL & Fetch specs, non-base64 `data:` payloads UTF-8-encode raw non-ASCII code
  // points (replacing unpaired surrogates with U+FFFD) before percent-decoding `%XX` octets.
  // Pass 1 computes exact UTF-8-expanded output length and validates percent-escapes & `maxBytes`.
  let byteLength = 0;
  for (let i = 0; i < payload.length; i++) {
    const c = _ReflectApply(_StringCharCodeAt, payload, [i]) as number;
    if (c === 0x25) {
      if (i + 2 >= payload.length) return { ok: false, reason: "invalid percent-encoding in data: image URL" };
      const high = hexValue(i + 1);
      const low = hexValue(i + 2);
      if (high < 0 || low < 0) return { ok: false, reason: "invalid percent-encoding in data: image URL" };
      byteLength += 1;
      i += 2;
    } else if (c < 0x80) {
      byteLength += 1;
    } else if (c < 0x800) {
      byteLength += 2;
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < payload.length) {
      const next = _ReflectApply(_StringCharCodeAt, payload, [i + 1]) as number;
      if (next >= 0xdc00 && next <= 0xdfff) {
        byteLength += 4;
        i += 1;
      } else {
        byteLength += 3;
      }
    } else {
      byteLength += 3;
    }
    if (byteLength > maxBytes) {
      return { ok: false, reason: `data: image exceeds maximum input size (${maxBytes} bytes)` };
    }
  }
  const bytes = new _Uint8Array(byteLength);
  let outIdx = 0;
  for (let i = 0; i < payload.length; i++) {
    const c = _ReflectApply(_StringCharCodeAt, payload, [i]) as number;
    if (c === 0x25) {
      const high = hexValue(i + 1);
      const low = hexValue(i + 2);
      bytes[outIdx++] = (high << 4) | low;
      i += 2;
    } else if (c < 0x80) {
      bytes[outIdx++] = c;
    } else if (c < 0x800) {
      bytes[outIdx++] = 0xc0 | (c >> 6);
      bytes[outIdx++] = 0x80 | (c & 0x3f);
    } else if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < payload.length ? (_ReflectApply(_StringCharCodeAt, payload, [i + 1]) as number) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = 0x10000 + ((c - 0xd800) << 10) + (next - 0xdc00);
        bytes[outIdx++] = 0xf0 | (cp >> 18);
        bytes[outIdx++] = 0x80 | ((cp >> 12) & 0x3f);
        bytes[outIdx++] = 0x80 | ((cp >> 6) & 0x3f);
        bytes[outIdx++] = 0x80 | (cp & 0x3f);
        i += 1;
      } else {
        bytes[outIdx++] = 0xef;
        bytes[outIdx++] = 0xbf;
        bytes[outIdx++] = 0xbd;
      }
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      bytes[outIdx++] = 0xef;
      bytes[outIdx++] = 0xbf;
      bytes[outIdx++] = 0xbd;
    } else {
      bytes[outIdx++] = 0xe0 | (c >> 12);
      bytes[outIdx++] = 0x80 | ((c >> 6) & 0x3f);
      bytes[outIdx++] = 0x80 | (c & 0x3f);
    }
  }
  return { ok: true, bytes, isSvgMime, isImageMime, isCssMime, mimeType: meta, hasFragment };
}

/** True when `bytes` begins with a supported raster image container signature (PNG/GIF/JPEG/WebP/BMP/ICO/AVIF/HEIF). */
export function isRasterImageSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 2) return false;
  // JPEG SOI (FF D8)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return true;
  // BMP ("BM")
  if (bytes[0] === 0x42 && bytes[1] === 0x4d && bytes.length >= 18) return true;
  if (bytes.length < 4) return false;
  // PNG signature
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true;
  // GIF87a / GIF89a
  if (
    bytes.length >= 6 &&
    imgMatch4(bytes, 0, 0x47, 0x49, 0x46, 0x38) &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return true;
  }
  // WebP (RIFF .... WEBP)
  if (bytes.length >= 12 && imgMatch4(bytes, 0, 0x52, 0x49, 0x46, 0x46) && imgMatch4(bytes, 8, 0x57, 0x45, 0x42, 0x50)) {
    return true;
  }
  // ICO / CUR
  if (bytes[0] === 0x00 && bytes[1] === 0x00 && (bytes[2] === 0x01 || bytes[2] === 0x02) && bytes[3] === 0x00) {
    return true;
  }
  // AVIF / HEIF (ISOBMFF ftyp with image brand)
  if (bytes.length >= 12 && imgMatch4(bytes, 4, 0x66, 0x74, 0x79, 0x70)) {
    const ftypSize = imgU32be(bytes, 0);
    const lim = ftypSize >= 12 ? _MathMin(bytes.length, ftypSize) : bytes.length;
    const isBrand = (o: number): boolean =>
      imgMatch4(bytes, o, 0x61, 0x76, 0x69, 0x66) || // avif
      imgMatch4(bytes, o, 0x61, 0x76, 0x69, 0x73) || // avis
      imgMatch4(bytes, o, 0x6d, 0x69, 0x66, 0x31) || // mif1
      imgMatch4(bytes, o, 0x6d, 0x73, 0x66, 0x31) || // msf1
      imgMatch4(bytes, o, 0x68, 0x65, 0x69, 0x63) || // heic
      imgMatch4(bytes, o, 0x68, 0x65, 0x69, 0x78) || // heix
      imgMatch4(bytes, o, 0x6d, 0x69, 0x66, 0x32); // mif2
    if (isBrand(8)) return true;
    for (let bp = 16; bp + 4 <= lim; bp += 4) {
      if (isBrand(bp)) return true;
    }
  }
  return false;
}

function unescapeCssText(raw: string): string {
  if (
    (_ReflectApply(_StringIndexOf, raw, ["\\"]) as number) < 0 &&
    (_ReflectApply(_StringIndexOf, raw, ["\0"]) as number) < 0
  ) {
    return raw;
  }
  const len = raw.length;
  let out = "";
  const isHex = (c: number): boolean =>
    (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
  const isCssWs = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d;
  for (let i = 0; i < len; ) {
    const c = _ReflectApply(_StringCharCodeAt, raw, [i]) as number;
    if (c !== 0x5c) {
      // CSS Syntax Level 3 §3.3 replaces U+0000 NULL with U+FFFD before tokenization.
      out += c === 0x00 ? "\ufffd" : _StringFromCharCode(c);
      i++;
      continue;
    }
    i++;
    if (i >= len) break;
    const next = _ReflectApply(_StringCharCodeAt, raw, [i]) as number;
    if (next === 0x0a || next === 0x0c) {
      i++;
      continue;
    }
    if (next === 0x0d) {
      i++;
      if (i < len && (_ReflectApply(_StringCharCodeAt, raw, [i]) as number) === 0x0a) i++;
      continue;
    }
    if (next === 0x00) {
      out += "\ufffd";
      i++;
      continue;
    }
    if (isHex(next)) {
      const hexStart = i;
      let hexCount = 0;
      while (i < len && hexCount < 6 && isHex(_ReflectApply(_StringCharCodeAt, raw, [i]) as number)) {
        i++;
        hexCount++;
      }
      const hexStr = _ReflectApply(_StringSlice, raw, [hexStart, i]) as string;
      const cp = _parseInt(hexStr, 16);
      if (i < len) {
        const ws = _ReflectApply(_StringCharCodeAt, raw, [i]) as number;
        if (ws === 0x0d) {
          i++;
          if (i < len && (_ReflectApply(_StringCharCodeAt, raw, [i]) as number) === 0x0a) i++;
        } else if (isCssWs(ws)) {
          i++;
        }
      }
      // CSS Syntax Level 3 §4.3.7: zero, surrogate, or > U+10FFFF hex escapes decode to U+FFFD.
      const validScalar = !_isNaN(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff);
      out += validScalar ? _StringFromCodePoint(cp) : "\ufffd";
      continue;
    }
    out += _StringFromCharCode(next);
    i++;
  }
  return out;
}

/**
 * Extract all `data:` URLs embedded in CSS text (handling CSS backslash escapes,
 * WHATWG URL C0/tab/newline stripping, quoted/unquoted `url(...)`, `image-set(...)`,
 * and custom properties) in linear time.
 */
export function extractCssDataUrls(cssText: string): string[] {
  if (cssText.length < 5) return [];
  const out: string[] = [];
  const seen: Record<string, true> = _ObjectCreate(null);
  const pushUnique = (rawCandidate: string): void => {
    const norm = stripWhatwgUrlControls(rawCandidate);
    if (norm.length < 5) return;
    const pfx = _ReflectApply(_StringToLowerCase, _ReflectApply(_StringSlice, norm, [0, 5]), []) as string;
    if (pfx !== "data:") return;
    if (_ReflectApply(_ObjectHasOwn, seen, [norm])) return;
    seen[norm] = true;
    pushArr(out, norm);
  };

  // Pass 1: CSS Syntax Level 3 escape-aware tokenization of identifiers (`url(` / `\75 rl(`),
  // unquoted `<url-token>` / `<bad-url-token>` (consuming through `)` even across `{`/`}`/`/*`),
  // `/* ... */` comments, and quoted strings (preserving `\"` / `\'` escapes) so no escaped
  // identifier, bad-url token, or escaped `\/` can desynchronize comment/string scanning.
  const rawLen = cssText.length;
  const isCssWs = (code: number): boolean => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d;
  const isHexDigit = (code: number): boolean =>
    (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
  const isIdentChar = (code: number): boolean =>
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x5f ||
    code === 0x2d ||
    // CSS Syntax Level 3 §3.3 replaces U+0000 with U+FFFD (non-ASCII ident code point) before tokenization.
    code === 0x00 ||
    code >= 0x80;
  const readCssEscape = (idx: number): { next: number; ch: string } => {
    let p = idx + 1;
    if (p >= rawLen) return { next: p, ch: "\ufffd" };
    const c1 = _ReflectApply(_StringCharCodeAt, cssText, [p]) as number;
    if (c1 === 0x0a || c1 === 0x0c || c1 === 0x0d) {
      return { next: idx + 1, ch: "\\" };
    }
    if (c1 === 0x00) {
      return { next: p + 1, ch: "\ufffd" };
    }
    if (isHexDigit(c1)) {
      const hexStart = p;
      let count = 0;
      while (p < rawLen && count < 6 && isHexDigit(_ReflectApply(_StringCharCodeAt, cssText, [p]) as number)) {
        p++;
        count++;
      }
      const cp = _parseInt(_ReflectApply(_StringSlice, cssText, [hexStart, p]) as string, 16);
      if (p < rawLen) {
        const ws = _ReflectApply(_StringCharCodeAt, cssText, [p]) as number;
        if (ws === 0x0d) {
          p++;
          if (p < rawLen && (_ReflectApply(_StringCharCodeAt, cssText, [p]) as number) === 0x0a) p++;
        } else if (isCssWs(ws)) {
          p++;
        }
      }
      const ch = !_isNaN(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? _StringFromCodePoint(cp) : "\ufffd";
      return { next: p, ch };
    }
    return { next: p + 1, ch: _StringFromCharCode(c1) };
  };
  for (let i = 0; i < rawLen; ) {
    const c = _ReflectApply(_StringCharCodeAt, cssText, [i]) as number;
    if (c === 0x2f && i + 1 < rawLen && (_ReflectApply(_StringCharCodeAt, cssText, [i + 1]) as number) === 0x2a) {
      i += 2;
      while (i + 1 < rawLen) {
        if (
          (_ReflectApply(_StringCharCodeAt, cssText, [i]) as number) === 0x2a &&
          (_ReflectApply(_StringCharCodeAt, cssText, [i + 1]) as number) === 0x2f
        ) {
          i += 2;
          break;
        }
        i++;
      }
      continue;
    }
    if (c === 0x22 || c === 0x27) {
      const quote = c;
      const start = i + 1;
      i = start;
      while (i < rawLen) {
        const ch = _ReflectApply(_StringCharCodeAt, cssText, [i]) as number;
        if (ch === 0x5c) {
          if (i + 1 >= rawLen) {
            i++;
            break;
          }
          const nextCh = _ReflectApply(_StringCharCodeAt, cssText, [i + 1]) as number;
          if (nextCh === 0x0d) {
            i += 2;
            if (i < rawLen && (_ReflectApply(_StringCharCodeAt, cssText, [i]) as number) === 0x0a) i++;
          } else if (nextCh === 0x0a || nextCh === 0x0c) {
            i += 2;
          } else {
            i = readCssEscape(i).next;
          }
          continue;
        }
        if (ch === quote || ch === 0x0a || ch === 0x0c || ch === 0x0d) break;
        i++;
      }
      const rawInner = _ReflectApply(_StringSlice, cssText, [start, i]) as string;
      const unescapedInner = unescapeCssText(rawInner);
      pushUnique(unescapedInner);
      if (i < rawLen && (_ReflectApply(_StringCharCodeAt, cssText, [i]) as number) === quote) i++;
      continue;
    }
    // CSS Syntax §4.3.1: `#url(` is `<hash-token "url">` + `(` and `@url(` is `<at-keyword-token "url">` + `(`,
    // never an unquoted `<url-token>`. Consume `#`/`@` + ident/escape so `#url(/*)` and `@url(/*)` open a comment.
    if (c === 0x23 || c === 0x40) {
      let p = i + 1;
      while (p < rawLen) {
        const ic = _ReflectApply(_StringCharCodeAt, cssText, [p]) as number;
        if (isIdentChar(ic)) {
          p++;
        } else if (ic === 0x5c) {
          const esc = readCssEscape(p);
          if (esc.next === p + 1 && esc.ch === "\\") break;
          p = esc.next;
        } else {
          break;
        }
      }
      i = p;
      continue;
    }
    // CSS Syntax §4.3.1: `<CDO-token>` (`<!--`) and `<CDC-token>` (`-->`) are standalone tokens
    // rather than identifier prefixes, so `<!--url(/*)` tokenizes as `<CDO-token>` + `<url-token>`.
    if (
      c === 0x3c &&
      i + 3 < rawLen &&
      (_ReflectApply(_StringCharCodeAt, cssText, [i + 1]) as number) === 0x21 &&
      (_ReflectApply(_StringCharCodeAt, cssText, [i + 2]) as number) === 0x2d &&
      (_ReflectApply(_StringCharCodeAt, cssText, [i + 3]) as number) === 0x2d
    ) {
      i += 4;
      continue;
    }
    if (
      c === 0x2d &&
      i + 2 < rawLen &&
      (_ReflectApply(_StringCharCodeAt, cssText, [i + 1]) as number) === 0x2d &&
      (_ReflectApply(_StringCharCodeAt, cssText, [i + 2]) as number) === 0x3e
    ) {
      i += 3;
      continue;
    }
    if (isIdentChar(c) || c === 0x5c) {
      let ident = "";
      let p = i;
      while (p < rawLen) {
        const ic = _ReflectApply(_StringCharCodeAt, cssText, [p]) as number;
        if (isIdentChar(ic)) {
          if (ident.length < 4) ident += _StringFromCharCode(ic);
          p++;
        } else if (ic === 0x5c) {
          const esc = readCssEscape(p);
          if (esc.next === p + 1 && esc.ch === "\\") break;
          if (ident.length < 4) ident += esc.ch;
          p = esc.next;
        } else {
          break;
        }
      }
      if (p === i) {
        i++;
        continue;
      }
      if (
        p < rawLen &&
        (_ReflectApply(_StringCharCodeAt, cssText, [p]) as number) === 0x28 &&
        (_ReflectApply(_StringToLowerCase, ident, []) as string) === "url"
      ) {
        let j = p + 1;
        while (j < rawLen && isCssWs(_ReflectApply(_StringCharCodeAt, cssText, [j]) as number)) j++;
        if (j < rawLen) {
          const nextCh = _ReflectApply(_StringCharCodeAt, cssText, [j]) as number;
          if (nextCh !== 0x22 && nextCh !== 0x27) {
            // Unquoted `<url-token>` / `<bad-url-token>`: per CSS Syntax §4.3.6 & §4.3.14,
            // consume all characters (including `{`, `}`, `/*`) up to the next unescaped `)`.
            const start = j;
            while (j < rawLen) {
              const ch = _ReflectApply(_StringCharCodeAt, cssText, [j]) as number;
              if (ch === 0x5c) {
                if (j + 1 >= rawLen) {
                  j++;
                  break;
                }
                const nextCh = _ReflectApply(_StringCharCodeAt, cssText, [j + 1]) as number;
                if (nextCh === 0x0a || nextCh === 0x0c || nextCh === 0x0d) {
                  j++;
                } else {
                  j = readCssEscape(j).next;
                }
                continue;
              }
              if (ch === 0x29) break;
              j++;
            }
            const rawInner = _ReflectApply(_StringSlice, cssText, [start, j]) as string;
            const unescapedInner = unescapeCssText(rawInner);
            pushUnique(unescapedInner);
            i = j < rawLen && (_ReflectApply(_StringCharCodeAt, cssText, [j]) as number) === 0x29 ? j + 1 : j;
            continue;
          }
        }
        i = p + 1;
        continue;
      }
      i = p;
      continue;
    }
    i++;
  }

  const text = unescapeCssText(cssText);
  const lower = _ReflectApply(_StringToLowerCase, text, []) as string;
  const len = text.length;

  // Pass 2: extract unquoted `url(...)` arguments on unescaped text so `url(d\9 ata:...)` and `\75 rl(\x01data:...)` are caught.
  let uPos = 0;
  while (uPos + 4 <= len) {
    const uIdx = _ReflectApply(_StringIndexOf, lower, ["url(", uPos]) as number;
    if (uIdx < 0) break;
    let end = uIdx + 4;
    while (end < len) {
      const ch = _ReflectApply(_StringCharCodeAt, text, [end]) as number;
      if (ch === 0x29 || ch === 0x7b || ch === 0x7d) break;
      end++;
    }
    let inner = stripWhatwgUrlControls(_ReflectApply(_StringSlice, text, [uIdx + 4, end]) as string);
    if (inner.length >= 2) {
      const first = _ReflectApply(_StringCharCodeAt, inner, [0]) as number;
      const last = _ReflectApply(_StringCharCodeAt, inner, [inner.length - 1]) as number;
      if ((first === 0x22 || first === 0x27) && last === first) {
        inner = _ReflectApply(_StringSlice, inner, [1, inner.length - 1]) as string;
      }
    }
    pushUnique(inner);
    uPos = end + 1;
  }

  // Pass 3: direct `data:` scan on unescaped text (and a WHATWG control-stripped copy so
  // tab/newline/C0 obfuscation like `d\tata:` outside quoted strings is never missed).
  let scanText = text;
  let scanLower = lower;
  let hasWhatwgCtrl = false;
  for (let i = 0; i < len; i++) {
    const ch = _ReflectApply(_StringCharCodeAt, text, [i]) as number;
    if (ch <= 0x1f) {
      hasWhatwgCtrl = true;
      break;
    }
  }
  if (hasWhatwgCtrl) {
    let stripped = "";
    let segStart = 0;
    for (let i = 0; i < len; i++) {
      const ch = _ReflectApply(_StringCharCodeAt, text, [i]) as number;
      if (ch <= 0x1f) {
        if (i > segStart) stripped += _ReflectApply(_StringSlice, text, [segStart, i]) as string;
        segStart = i + 1;
      }
    }
    if (len > segStart) stripped += _ReflectApply(_StringSlice, text, [segStart]) as string;
    scanText = stripped;
    scanLower = _ReflectApply(_StringToLowerCase, stripped, []) as string;
  }
  const scanLen = scanText.length;
  if ((_ReflectApply(_StringIndexOf, scanLower, ["data:"]) as number) >= 0) {
    const isWs = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d;
    const isDelim = (c: number): boolean =>
      c <= 0x20 || c === 0x22 || c === 0x27 || c === 0x28 || c === 0x2c || c === 0x3a || c === 0x3b || c === 0x3d;
    let pos = 0;
    while (pos + 5 <= scanLen) {
      const idx = _ReflectApply(_StringIndexOf, scanLower, ["data:", pos]) as number;
      if (idx < 0) break;
      const prev = idx > 0 ? (_ReflectApply(_StringCharCodeAt, scanText, [idx - 1]) as number) : 0x20;
      if (idx > 0 && !isDelim(prev)) {
        pos = idx + 5;
        continue;
      }
      let back = idx - 1;
      while (back >= 0 && (_ReflectApply(_StringCharCodeAt, scanText, [back]) as number) <= 0x20) back--;
      const nonWsPrev = back >= 0 ? (_ReflectApply(_StringCharCodeAt, scanText, [back]) as number) : -1;
      if (nonWsPrev === 0x22 || nonWsPrev === 0x27) {
        let end = idx + 5;
        while (end < scanLen) {
          const ch = _ReflectApply(_StringCharCodeAt, scanText, [end]) as number;
          if (ch === 0x5c && end + 1 < scanLen) {
            end += 2;
            continue;
          }
          if (ch === nonWsPrev) break;
          end++;
        }
        pushUnique(_ReflectApply(_StringSlice, scanText, [idx, end]) as string);
        pos = end + 1;
      } else if (nonWsPrev === 0x28) {
        let end = idx + 5;
        while (end < scanLen) {
          const ch = _ReflectApply(_StringCharCodeAt, scanText, [end]) as number;
          if (ch === 0x29 || ch === 0x28 || ch === 0x22 || ch === 0x27 || ch === 0x7b || ch === 0x7d || isWs(ch)) break;
          end++;
        }
        pushUnique(_ReflectApply(_StringSlice, scanText, [idx, end]) as string);
        pos = end;
      } else {
        let end = idx + 5;
        let seenComma = false;
        while (end < scanLen) {
          const ch = _ReflectApply(_StringCharCodeAt, scanText, [end]) as number;
          if (ch === 0x2c) {
            seenComma = true;
            end++;
            continue;
          }
          if (
            ch === 0x29 ||
            ch === 0x22 ||
            ch === 0x27 ||
            (seenComma && ch === 0x3b) ||
            ch === 0x7b ||
            ch === 0x7d ||
            isWs(ch)
          ) {
            break;
          }
          end++;
        }
        pushUnique(_ReflectApply(_StringSlice, scanText, [idx, end]) as string);
        pos = end;
      }
    }
  }
  return out;
}

function stripCssComments(cssText: string): string {
  const len = cssText.length;
  const isCssWs = (code: number): boolean => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d;
  const isHexDigit = (code: number): boolean =>
    (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
  const isIdentChar = (code: number): boolean =>
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x5f ||
    code === 0x2d ||
    // CSS Syntax Level 3 §3.3 replaces U+0000 with U+FFFD (non-ASCII ident code point) before tokenization.
    code === 0x00 ||
    code >= 0x80;
  const readCssEscape = (idx: number): { next: number; ch: string } => {
    let p = idx + 1;
    if (p >= len) return { next: p, ch: "\ufffd" };
    const c1 = _ReflectApply(_StringCharCodeAt, cssText, [p]) as number;
    if (c1 === 0x0a || c1 === 0x0c || c1 === 0x0d) {
      return { next: idx + 1, ch: "\\" };
    }
    if (c1 === 0x00) {
      return { next: p + 1, ch: "\ufffd" };
    }
    if (isHexDigit(c1)) {
      const hexStart = p;
      let count = 0;
      while (p < len && count < 6 && isHexDigit(_ReflectApply(_StringCharCodeAt, cssText, [p]) as number)) {
        p++;
        count++;
      }
      const cp = _parseInt(_ReflectApply(_StringSlice, cssText, [hexStart, p]) as string, 16);
      if (p < len) {
        const ws = _ReflectApply(_StringCharCodeAt, cssText, [p]) as number;
        if (ws === 0x0d) {
          p++;
          if (p < len && (_ReflectApply(_StringCharCodeAt, cssText, [p]) as number) === 0x0a) p++;
        } else if (isCssWs(ws)) {
          p++;
        }
      }
      const ch = !_isNaN(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? _StringFromCodePoint(cp) : "\ufffd";
      return { next: p, ch };
    }
    return { next: p + 1, ch: _StringFromCharCode(c1) };
  };
  let out = "";
  let segStart = 0;
  let i = 0;
  while (i < len) {
    const ch = _ReflectApply(_StringCharCodeAt, cssText, [i]) as number;
    // Preserve single- and double-quoted CSS strings so a quoted `/*` cannot open a comment.
    if (ch === 0x22 || ch === 0x27) {
      const quote = ch;
      i++;
      while (i < len) {
        const sc = _ReflectApply(_StringCharCodeAt, cssText, [i]) as number;
        if (sc === 0x5c) {
          if (i + 1 >= len) {
            i++;
            break;
          }
          const nextCh = _ReflectApply(_StringCharCodeAt, cssText, [i + 1]) as number;
          if (nextCh === 0x0d) {
            i += 2;
            if (i < len && (_ReflectApply(_StringCharCodeAt, cssText, [i]) as number) === 0x0a) i++;
          } else if (nextCh === 0x0a || nextCh === 0x0c) {
            i += 2;
          } else {
            i = readCssEscape(i).next;
          }
          continue;
        }
        i++;
        if (sc === quote || sc === 0x0a || sc === 0x0c || sc === 0x0d) break;
      }
      continue;
    }
    // CSS Syntax §4.3.1: `#url(` (`<hash-token>`) and `@url(` (`<at-keyword-token>`) are not `<url-token>`,
    // so `/*` immediately following them opens a real CSS comment in Blink.
    if (ch === 0x23 || ch === 0x40) {
      let p = i + 1;
      while (p < len) {
        const ic = _ReflectApply(_StringCharCodeAt, cssText, [p]) as number;
        if (isIdentChar(ic)) {
          p++;
        } else if (ic === 0x5c) {
          const esc = readCssEscape(p);
          if (esc.next === p + 1 && esc.ch === "\\") break;
          p = esc.next;
        } else {
          break;
        }
      }
      i = p;
      continue;
    }
    // CSS Syntax §4.3.1: `<CDO-token>` (`<!--`) and `<CDC-token>` (`-->`) are standalone tokens
    // rather than identifier prefixes, so `<!--url(/*)` does not merge `--` into `--url`.
    if (
      ch === 0x3c &&
      i + 3 < len &&
      (_ReflectApply(_StringCharCodeAt, cssText, [i + 1]) as number) === 0x21 &&
      (_ReflectApply(_StringCharCodeAt, cssText, [i + 2]) as number) === 0x2d &&
      (_ReflectApply(_StringCharCodeAt, cssText, [i + 3]) as number) === 0x2d
    ) {
      i += 4;
      continue;
    }
    if (
      ch === 0x2d &&
      i + 2 < len &&
      (_ReflectApply(_StringCharCodeAt, cssText, [i + 1]) as number) === 0x2d &&
      (_ReflectApply(_StringCharCodeAt, cssText, [i + 2]) as number) === 0x3e
    ) {
      i += 3;
      continue;
    }
    // Preserve unquoted `url(...)` tokens (including CSS-escaped forms like `\75 rl(/*)`)
    // per CSS Syntax Level 3 §4.3.4/§4.3.6 so `/*` inside `<url-token>` cannot open a comment.
    if (isIdentChar(ch) || ch === 0x5c) {
      let ident = "";
      let p = i;
      while (p < len) {
        const ic = _ReflectApply(_StringCharCodeAt, cssText, [p]) as number;
        if (isIdentChar(ic)) {
          if (ident.length < 4) ident += _StringFromCharCode(ic);
          p++;
        } else if (ic === 0x5c) {
          const esc = readCssEscape(p);
          if (esc.next === p + 1 && esc.ch === "\\") break;
          if (ident.length < 4) ident += esc.ch;
          p = esc.next;
        } else {
          break;
        }
      }
      if (p === i) {
        i++;
        continue;
      }
      if (
        p < len &&
        (_ReflectApply(_StringCharCodeAt, cssText, [p]) as number) === 0x28 &&
        (_ReflectApply(_StringToLowerCase, ident, []) as string) === "url"
      ) {
        let j = p + 1;
        while (j < len && isCssWs(_ReflectApply(_StringCharCodeAt, cssText, [j]) as number)) j++;
        if (j < len) {
          const nextCh = _ReflectApply(_StringCharCodeAt, cssText, [j]) as number;
          if (nextCh !== 0x22 && nextCh !== 0x27) {
            while (j < len) {
              const uc = _ReflectApply(_StringCharCodeAt, cssText, [j]) as number;
              if (uc === 0x5c) {
                if (j + 1 >= len) {
                  j++;
                  break;
                }
                const nextCh = _ReflectApply(_StringCharCodeAt, cssText, [j + 1]) as number;
                if (nextCh === 0x0a || nextCh === 0x0c || nextCh === 0x0d) {
                  j++;
                } else {
                  j = readCssEscape(j).next;
                }
                continue;
              }
              j++;
              if (uc === 0x29) break;
            }
            i = j;
            continue;
          }
        }
        i = p + 1;
        continue;
      }
      i = p;
      continue;
    }
    if (ch === 0x2f && i + 1 < len && (_ReflectApply(_StringCharCodeAt, cssText, [i + 1]) as number) === 0x2a) {
      if (i > segStart) out += _ReflectApply(_StringSlice, cssText, [segStart, i]) as string;
      // CSS Syntax Level 3 §4.3.2: comments separate adjacent tokens; emit ASCII space so
      // `alpha/**/url(#m)`, `red/**/9999999px`, and `@import/**/url(...)` cannot fuse tokens.
      out += " ";
      i += 2;
      while (i < len) {
        if (
          (_ReflectApply(_StringCharCodeAt, cssText, [i]) as number) === 0x2a &&
          i + 1 < len &&
          (_ReflectApply(_StringCharCodeAt, cssText, [i + 1]) as number) === 0x2f
        ) {
          i += 2;
          break;
        }
        i++;
      }
      segStart = i;
      continue;
    }
    i++;
  }
  if (len > segStart) out += _ReflectApply(_StringSlice, cssText, [segStart, len]) as string;
  return out;
}

function hasBlockedCssBlobImport(cssText: string): boolean {
  const decommented = stripCssComments(cssText);
  const unescaped = unescapeCssText(decommented);
  const lowerRaw = _ReflectApply(_StringToLowerCase, unescaped, []) as string;
  const stripC0Controls = (s: string): string => {
    let out = "";
    let segStart = 0;
    for (let i = 0; i < s.length; i++) {
      const ch = _ReflectApply(_StringCharCodeAt, s, [i]) as number;
      if (ch <= 0x1f) {
        if (i > segStart) out += _ReflectApply(_StringSlice, s, [segStart, i]) as string;
        segStart = i + 1;
      }
    }
    if (s.length > segStart) out += _ReflectApply(_StringSlice, s, [segStart, s.length]) as string;
    return out;
  };
  // Scan on newline-preserving decommented CSS first so unescaped newlines terminate bad strings
  // (CSS Syntax Level 3 §4.3.5), then strip C0 controls within each `@import` statement.
  let importPos = _ReflectApply(_StringIndexOf, lowerRaw, ["@import"]) as number;
  while (importPos >= 0) {
    let stmtEnd = importPos + 7;
    let inQuote = 0;
    while (stmtEnd < lowerRaw.length) {
      const ch = _ReflectApply(_StringCharCodeAt, lowerRaw, [stmtEnd]) as number;
      if (inQuote) {
        if (ch === 0x5c) {
          stmtEnd += 2;
          continue;
        }
        if (ch === inQuote || ch === 0x0a || ch === 0x0c || ch === 0x0d) inQuote = 0;
        stmtEnd++;
        continue;
      }
      if (ch === 0x22 || ch === 0x27) {
        inQuote = ch;
        stmtEnd++;
        continue;
      }
      if (ch === 0x3b || ch === 0x7b) break;
      stmtEnd++;
    }
    const stmtText = stripC0Controls(_ReflectApply(_StringSlice, lowerRaw, [importPos + 7, stmtEnd]) as string);
    if ((_ReflectApply(_StringIndexOf, stmtText, ["blob:"]) as number) >= 0) return true;
    importPos = _ReflectApply(_StringIndexOf, lowerRaw, ["@import", stmtEnd > importPos + 7 ? stmtEnd : importPos + 7]) as number;
  }
  // Also scan C0-stripped text to catch obfuscated `@im\x00port` / `@im\tport` sequences.
  const stripped = stripC0Controls(lowerRaw);
  let strippedPos = _ReflectApply(_StringIndexOf, stripped, ["@import"]) as number;
  while (strippedPos >= 0) {
    let stmtEnd = strippedPos + 7;
    let inQuote = 0;
    while (stmtEnd < stripped.length) {
      const ch = _ReflectApply(_StringCharCodeAt, stripped, [stmtEnd]) as number;
      if (inQuote) {
        if (ch === 0x5c) {
          stmtEnd += 2;
          continue;
        }
        if (ch === inQuote) inQuote = 0;
        stmtEnd++;
        continue;
      }
      if (ch === 0x22 || ch === 0x27) {
        inQuote = ch;
        stmtEnd++;
        continue;
      }
      if (ch === 0x3b || ch === 0x7b) break;
      stmtEnd++;
    }
    const blobPos = _ReflectApply(_StringIndexOf, stripped, ["blob:", strippedPos + 7]) as number;
    if (blobPos >= 0 && blobPos < stmtEnd) return true;
    strippedPos = _ReflectApply(_StringIndexOf, stripped, ["@import", stmtEnd > strippedPos + 7 ? stmtEnd : strippedPos + 7]) as number;
  }
  return false;
}

/**
 * Synchronously validate that a CSS string contains no oversized or unsupported raster
 * `data:` image URLs or `@import` `blob:` stylesheet loads (blocking DOM/CSS rasterization
 * and SVG bombs before Blink decodes them).
 */
function hasBlockedCssBlobFragmentUrl(cssText: string): boolean {
  const decommented = stripCssComments(cssText);
  const stripC0Controls = (raw: string): string => {
    let out = "";
    let segStart = 0;
    for (let i = 0; i < raw.length; i++) {
      const ch = _ReflectApply(_StringCharCodeAt, raw, [i]) as number;
      if (ch <= 0x1f) {
        if (i > segStart) out += _ReflectApply(_StringSlice, raw, [segStart, i]) as string;
        segStart = i + 1;
      }
    }
    if (raw.length > segStart) out += _ReflectApply(_StringSlice, raw, [segStart, raw.length]) as string;
    return out;
  };
  const tokenHasBlobFragment = (rawToken: string): boolean => {
    const norm = stripC0Controls(
      _ReflectApply(_StringToLowerCase, unescapeCssText(rawToken), []) as string,
    );
    const bp = _ReflectApply(_StringIndexOf, norm, ["blob:"]) as number;
    return bp >= 0 && (_ReflectApply(_StringIndexOf, norm, ["#", bp + 5]) as number) >= 0;
  };
  // Pass 1: escape-aware extraction of quoted strings and unquoted url(...) tokens BEFORE
  // unescaping CSS escapes, so escaped delimiters like `\"`, `\22 `, or `\)` inside a blob:
  // URL cannot prematurely terminate the fragment scan.
  {
    const len = decommented.length;
    const isHex = (c: number): boolean =>
      (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
    const isCssWs = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d;
    const isIdentChar = (c: number): boolean =>
      (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39) || c === 0x5f || c === 0x2d || c === 0x00 || c >= 0x80;
    const readCssEsc = (idx: number): { next: number; ch: string } => {
      let p = idx + 1;
      if (p >= len) return { next: p, ch: "\ufffd" };
      const c1 = _ReflectApply(_StringCharCodeAt, decommented, [p]) as number;
      if (c1 === 0x0a || c1 === 0x0c || c1 === 0x0d) return { next: idx + 1, ch: "\\" };
      if (c1 === 0x00) return { next: p + 1, ch: "\ufffd" };
      if (isHex(c1)) {
        const hexStart = p;
        let cnt = 0;
        while (p < len && cnt < 6 && isHex(_ReflectApply(_StringCharCodeAt, decommented, [p]) as number)) {
          p++;
          cnt++;
        }
        const cp = _parseInt(_ReflectApply(_StringSlice, decommented, [hexStart, p]) as string, 16);
        if (p < len) {
          const ws = _ReflectApply(_StringCharCodeAt, decommented, [p]) as number;
          if (ws === 0x0d) {
            p++;
            if (p < len && (_ReflectApply(_StringCharCodeAt, decommented, [p]) as number) === 0x0a) p++;
          } else if (isCssWs(ws)) {
            p++;
          }
        }
        const ch = !_isNaN(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? _StringFromCodePoint(cp) : "\ufffd";
        return { next: p, ch };
      }
      return { next: p + 1, ch: _StringFromCharCode(c1) };
    };
    let i = 0;
    while (i < len) {
      const ch = _ReflectApply(_StringCharCodeAt, decommented, [i]) as number;
      if (ch === 0x22 || ch === 0x27) {
        const quote = ch;
        const start = i + 1;
        i++;
        while (i < len) {
          const sc = _ReflectApply(_StringCharCodeAt, decommented, [i]) as number;
          if (sc === 0x5c) {
            if (i + 1 >= len) { i++; break; }
            const nextCh = _ReflectApply(_StringCharCodeAt, decommented, [i + 1]) as number;
            if (nextCh === 0x0d) {
              i += 2;
              if (i < len && (_ReflectApply(_StringCharCodeAt, decommented, [i]) as number) === 0x0a) i++;
            } else if (nextCh === 0x0a || nextCh === 0x0c) {
              i += 2;
            } else {
              i = readCssEsc(i).next;
            }
            continue;
          }
          if (sc === quote || sc === 0x0a || sc === 0x0c || sc === 0x0d) break;
          i++;
        }
        if (tokenHasBlobFragment(_ReflectApply(_StringSlice, decommented, [start, i]) as string)) return true;
        if (i < len) i++;
        continue;
      }
      if (isIdentChar(ch) || ch === 0x5c) {
        let ident = "";
        let p = i;
        while (p < len) {
          const ic = _ReflectApply(_StringCharCodeAt, decommented, [p]) as number;
          if (isIdentChar(ic)) {
            if (ident.length < 4) ident += _StringFromCharCode(ic);
            p++;
          } else if (ic === 0x5c) {
            const esc = readCssEsc(p);
            if (esc.next === p + 1 && esc.ch === "\\") break;
            if (ident.length < 4) ident += esc.ch;
            p = esc.next;
          } else {
            break;
          }
        }
        if (p === i) { i++; continue; }
        if (
          p < len &&
          (_ReflectApply(_StringCharCodeAt, decommented, [p]) as number) === 0x28 &&
          (_ReflectApply(_StringToLowerCase, ident, []) as string) === "url"
        ) {
          let j = p + 1;
          while (j < len && isCssWs(_ReflectApply(_StringCharCodeAt, decommented, [j]) as number)) j++;
          if (j < len) {
            const nextCh = _ReflectApply(_StringCharCodeAt, decommented, [j]) as number;
            if (nextCh !== 0x22 && nextCh !== 0x27) {
              const start = j;
              while (j < len) {
                const uc = _ReflectApply(_StringCharCodeAt, decommented, [j]) as number;
                if (uc === 0x5c) {
                  if (j + 1 >= len) { j++; break; }
                  const nc = _ReflectApply(_StringCharCodeAt, decommented, [j + 1]) as number;
                  if (nc === 0x0a || nc === 0x0c || nc === 0x0d) j++;
                  else j = readCssEsc(j).next;
                  continue;
                }
                if (uc === 0x29) break;
                j++;
              }
              if (tokenHasBlobFragment(_ReflectApply(_StringSlice, decommented, [start, j]) as string)) return true;
              i = j < len && (_ReflectApply(_StringCharCodeAt, decommented, [j]) as number) === 0x29 ? j + 1 : j;
              continue;
            }
          }
          i = p + 1;
          continue;
        }
        i = p;
        continue;
      }
      i++;
    }
  }
  const unescaped = unescapeCssText(decommented);
  const lower = _ReflectApply(_StringToLowerCase, unescaped, []) as string;
  // Strip C0 control characters (including \t/\n/\r) which WHATWG URL parsing ignores inside URLs.
  const compact = stripC0Controls(lower);
  let pos = _ReflectApply(_StringIndexOf, compact, ["blob:"]) as number;
  while (pos >= 0) {
    let prev = pos - 1;
    while (prev >= 0 && (_ReflectApply(_StringCharCodeAt, compact, [prev]) as number) === 0x20) {
      prev--;
    }
    const prevCh = prev >= 0 ? (_ReflectApply(_StringCharCodeAt, compact, [prev]) as number) : 0;
    const quoteCh = prevCh === 0x22 || prevCh === 0x27 ? prevCh : 0;
    let scan = pos + 5;
    while (scan < compact.length) {
      const ch = _ReflectApply(_StringCharCodeAt, compact, [scan]) as number;
      if (ch === 0x23 /* # */) return true;
      if (quoteCh !== 0) {
        if (ch === quoteCh) break;
      } else if (ch === 0x22 || ch === 0x27 || ch === 0x29 /* ) */ || ch === 0x3b /* ; */ || ch === 0x7d /* } */) {
        break;
      }
      scan++;
    }
    pos = _ReflectApply(_StringIndexOf, compact, ["blob:", scan > pos + 5 ? scan : pos + 5]) as number;
  }
  return false;
}

const MAX_CSS_FILTER_CHARS = 1024;
const MAX_CSS_FILTER_FUNCTIONS = 8;
const MAX_CSS_BLUR_PX = 64;
const MAX_CSS_TOTAL_BLUR_PX = 128;
const MAX_CSS_SHADOW_OFFSET_PX = 1024;
const MAX_CSS_SHADOW_SPREAD_PX = 64;
const MAX_CSS_SHADOW_LAYERS = 8;
const MAX_CSS_SHADOW_CHARS = 1024;
const ALLOWED_CSS_FILTERS = new _Set<string>([
  "blur",
  "brightness",
  "contrast",
  "drop-shadow",
  "grayscale",
  "hue-rotate",
  "invert",
  "opacity",
  "saturate",
  "sepia",
]);
const CSS_DYNAMIC_FN_RE =
  /\b(?:var|calc|calc-size|min|max|clamp|env|attr|url|abs|sign|round|mod|rem|pow|sqrt|hypot|log|exp|sin|cos|tan|asin|acos|atan|atan2|if|progress|sibling-index|sibling-count|random)\s*\(/i;
const ALLOWED_CSS_COLOR_FNS = new _Set<string>([
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
]);
const CSS_ABS_LEN_RE = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|pt|pc|mm|cm|q|in)?$/i;
const CSS_SIMPLE_COLOR_RE = /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|[a-z]+)$/i;
const CSS_WIDE_NONE_KEYWORDS = new _Set<string>(["none", "initial", "inherit", "unset", "revert", "revert-layer"]);
const CSS_WIDE_AUTO_KEYWORDS = new _Set<string>(["auto", "initial", "inherit", "unset", "revert", "revert-layer"]);

function parseCssAbsLengthPx(token: string): number | null {
  const m = _ReflectApply(_RegExpExec, CSS_ABS_LEN_RE, [token]) as RegExpExecArray | null;
  if (!m) return null;
  const num = _Number(m[1]);
  if (!_isFinite(num)) return null;
  const unit = m[2] ? (_ReflectApply(_StringToLowerCase, m[2], []) as string) : "";
  if (!unit) return num === 0 ? 0 : null;
  switch (unit) {
    case "px":
      return num;
    case "pt":
      return num * (96 / 72);
    case "pc":
      return num * 16;
    case "mm":
      return num * (96 / 25.4);
    case "cm":
      return num * (96 / 2.54);
    case "q":
      return num * (96 / 101.6);
    case "in":
      return num * 96;
    default:
      return null;
  }
}

function stripTrailingCssImportant(raw: string): string {
  const trimmed = _ReflectApply(_StringTrim, raw, []) as string;
  const lower = _ReflectApply(_StringToLowerCase, trimmed, []) as string;
  const idx = _ReflectApply(_StringLastIndexOf, lower, ["!"]) as number;
  if (idx >= 0) {
    const tail = _ReflectApply(_StringTrim, _ReflectApply(_StringSlice, lower, [idx + 1]), []) as string;
    if (tail === "important") {
      return _ReflectApply(_StringTrim, _ReflectApply(_StringSlice, trimmed, [0, idx]), []) as string;
    }
  }
  return trimmed;
}

function assertSafeCssFilterValue(raw: string, label: string, allowKeywords: boolean): void {
  if (raw.length > MAX_CSS_FILTER_CHARS) {
    throw new _RangeError(`${label} exceeds maximum length (${MAX_CSS_FILTER_CHARS} chars).`);
  }
  if ((_ReflectApply(_StringIndexOf, raw, ["\\"]) as number) >= 0) {
    throw new _RangeError(`${label} must not contain CSS backslash escapes.`);
  }
  const stripped = stripCssComments(raw);
  const trimmed = allowKeywords
    ? stripTrailingCssImportant(stripped)
    : (_ReflectApply(_StringTrim, stripped, []) as string);
  if (!trimmed) return;
  const lowerAll = _ReflectApply(_StringToLowerCase, trimmed, []) as string;
  if (lowerAll === "none" || (allowKeywords && (_ReflectApply(_SetHas, CSS_WIDE_NONE_KEYWORDS, [lowerAll]) as boolean))) {
    return;
  }
  let i = 0;
  const len = trimmed.length;
  let fnCount = 0;
  let totalBlurPx = 0;
  while (i < len) {
    while (i < len && (_ReflectApply(_StringCharCodeAt, trimmed, [i]) as number) <= 0x20) i++;
    if (i >= len) break;
    const nameStart = i;
    while (i < len) {
      const ch = _ReflectApply(_StringCharCodeAt, trimmed, [i]) as number;
      if ((ch >= 0x61 && ch <= 0x7a) || (ch >= 0x41 && ch <= 0x5a) || ch === 0x2d) {
        i++;
      } else {
        break;
      }
    }
    if (i === nameStart || i >= len || (_ReflectApply(_StringCharCodeAt, trimmed, [i]) as number) !== 0x28) {
      throw new _RangeError(`${label} uses disallowed or malformed CSS filter syntax.`);
    }
    const fnName = _ReflectApply(
      _StringToLowerCase,
      _ReflectApply(_StringSlice, trimmed, [nameStart, i]),
      [],
    ) as string;
    if (!(_ReflectApply(_SetHas, ALLOWED_CSS_FILTERS, [fnName]) as boolean)) {
      throw new _RangeError(`${label} function '${fnName}' is not allowed.`);
    }
    if (++fnCount > MAX_CSS_FILTER_FUNCTIONS) {
      throw new _RangeError(`${label} exceeds maximum function chain length (${MAX_CSS_FILTER_FUNCTIONS}).`);
    }
    i++; // skip '('
    const argStart = i;
    let depth = 1;
    while (i < len && depth > 0) {
      const ch = _ReflectApply(_StringCharCodeAt, trimmed, [i]) as number;
      if (ch === 0x28) {
        depth++;
        if (depth > 2) throw new _RangeError(`${label} nested parentheses exceed limit.`);
      } else if (ch === 0x29) {
        depth--;
        if (depth === 0) break;
      }
      i++;
    }
    if (depth !== 0) {
      throw new _RangeError(`${label} has unbalanced parentheses.`);
    }
    const argRaw = _ReflectApply(_StringTrim, _ReflectApply(_StringSlice, trimmed, [argStart, i]), []) as string;
    i++; // skip ')'
    if (_ReflectApply(_RegExpExec, CSS_DYNAMIC_FN_RE, [argRaw]) !== null) {
      throw new _RangeError(`${label} must not use dynamic CSS functions inside ${fnName}().`);
    }
    if (fnName === "blur") {
      if (argRaw.length > 0) {
        const px = parseCssAbsLengthPx(argRaw);
        if (px === null || px < 0 || px > MAX_CSS_BLUR_PX) {
          throw new _RangeError(`${label} blur() radius must be an absolute length <= ${MAX_CSS_BLUR_PX}px.`);
        }
        totalBlurPx += px;
        if (totalBlurPx > MAX_CSS_TOTAL_BLUR_PX) {
          throw new _RangeError(`${label} cumulative blur radius exceeds ${MAX_CSS_TOTAL_BLUR_PX}px.`);
        }
      }
    } else if (fnName === "drop-shadow") {
      let flat = "";
      let pDepth = 0;
      let inColorFn = false;
      let colorFnCount = 0;
      for (let k = 0; k < argRaw.length; k++) {
        const ch = _ReflectApply(_StringCharCodeAt, argRaw, [k]) as number;
        if (ch === 0x28) {
          pDepth++;
          if (pDepth === 1) {
            let cut = flat.length;
            while (cut > 0) {
              const fc = _ReflectApply(_StringCharCodeAt, flat, [cut - 1]) as number;
              if ((fc >= 0x61 && fc <= 0x7a) || (fc >= 0x41 && fc <= 0x5a) || (fc >= 0x30 && fc <= 0x39) || fc === 0x2d) cut--;
              else break;
            }
            const nestedFn = _ReflectApply(
              _StringToLowerCase,
              _ReflectApply(_StringSlice, flat, [cut, flat.length]),
              [],
            ) as string;
            if (!nestedFn || !(_ReflectApply(_SetHas, ALLOWED_CSS_COLOR_FNS, [nestedFn]) as boolean)) {
              throw new _RangeError(`${label} drop-shadow() nested function '${nestedFn}' is not allowed.`);
            }
            flat = _ReflectApply(_StringSlice, flat, [0, cut]) as string;
            inColorFn = true;
            if (++colorFnCount > 1) {
              throw new _RangeError(`${label} drop-shadow() accepts at most one color function.`);
            }
          }
        } else if (ch === 0x29) {
          if (pDepth > 0) pDepth--;
          if (pDepth === 0) {
            inColorFn = false;
            flat += " ";
          }
        } else if (!inColorFn) {
          flat += _StringFromCharCode(ch);
        }
      }
      const lengths: number[] = [];
      let nonLenTokens = 0;
      let tPos = 0;
      while (tPos < flat.length) {
        while (tPos < flat.length && (_ReflectApply(_StringCharCodeAt, flat, [tPos]) as number) <= 0x20) tPos++;
        if (tPos >= flat.length) break;
        const tStart = tPos;
        while (tPos < flat.length && (_ReflectApply(_StringCharCodeAt, flat, [tPos]) as number) > 0x20) tPos++;
        const tok = _ReflectApply(_StringSlice, flat, [tStart, tPos]) as string;
        const firstCh = _ReflectApply(_StringCharCodeAt, tok, [0]) as number;
        const looksNumeric =
          (firstCh >= 0x30 && firstCh <= 0x39) || firstCh === 0x2b || firstCh === 0x2d || firstCh === 0x2e;
        if (looksNumeric) {
          const px = parseCssAbsLengthPx(tok);
          if (px === null) {
            throw new _RangeError(`${label} drop-shadow() requires absolute length units.`);
          }
          pushArr(lengths, px);
        } else {
          if (_ReflectApply(_RegExpExec, CSS_SIMPLE_COLOR_RE, [tok]) === null) {
            throw new _RangeError(`${label} drop-shadow() has invalid color or length token.`);
          }
          nonLenTokens++;
        }
      }
      if (lengths.length < 2 || lengths.length > 3 || nonLenTokens + colorFnCount > 1) {
        throw new _RangeError(`${label} drop-shadow() has invalid arguments.`);
      }
      if (
        _MathAbs(lengths[0]) > MAX_CSS_SHADOW_OFFSET_PX ||
        _MathAbs(lengths[1]) > MAX_CSS_SHADOW_OFFSET_PX
      ) {
        throw new _RangeError(`${label} drop-shadow() offset exceeds ${MAX_CSS_SHADOW_OFFSET_PX}px.`);
      }
      if (lengths.length === 3) {
        if (lengths[2] < 0 || lengths[2] > MAX_CSS_BLUR_PX) {
          throw new _RangeError(`${label} drop-shadow() blur radius must be <= ${MAX_CSS_BLUR_PX}px.`);
        }
        totalBlurPx += lengths[2];
        if (totalBlurPx > MAX_CSS_TOTAL_BLUR_PX) {
          throw new _RangeError(`${label} cumulative blur radius exceeds ${MAX_CSS_TOTAL_BLUR_PX}px.`);
        }
      }
    }
  }
}

function assertSafeCssShadowValue(raw: string, label: string, isBoxShadow: boolean): void {
  if (raw.length > MAX_CSS_SHADOW_CHARS) {
    throw new _RangeError(`${label} exceeds maximum length (${MAX_CSS_SHADOW_CHARS} chars).`);
  }
  if ((_ReflectApply(_StringIndexOf, raw, ["\\"]) as number) >= 0) {
    throw new _RangeError(`${label} must not contain CSS backslash escapes.`);
  }
  const stripped = stripCssComments(raw);
  const trimmed = stripTrailingCssImportant(stripped);
  if (!trimmed) return;
  const lowerAll = _ReflectApply(_StringToLowerCase, trimmed, []) as string;
  if (_ReflectApply(_SetHas, CSS_WIDE_NONE_KEYWORDS, [lowerAll]) as boolean) return;
  if (_ReflectApply(_RegExpExec, CSS_DYNAMIC_FN_RE, [trimmed]) !== null) {
    throw new _RangeError(`${label} must not use dynamic CSS functions.`);
  }
  // Split comma-separated shadow layers outside parentheses.
  const layers: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= trimmed.length; i++) {
    const ch = i < trimmed.length ? (_ReflectApply(_StringCharCodeAt, trimmed, [i]) as number) : 0x2c;
    if (ch === 0x28) {
      depth++;
      if (depth > 2) throw new _RangeError(`${label} nested parentheses exceed limit.`);
    } else if (ch === 0x29) {
      depth--;
      if (depth < 0) throw new _RangeError(`${label} has unbalanced parentheses.`);
    } else if (ch === 0x2c && depth === 0) {
      const part = _ReflectApply(_StringTrim, _ReflectApply(_StringSlice, trimmed, [start, i]), []) as string;
      if (!part) throw new _RangeError(`${label} has empty shadow layer.`);
      pushArr(layers, part);
      if (layers.length > MAX_CSS_SHADOW_LAYERS) {
        throw new _RangeError(`${label} exceeds maximum of ${MAX_CSS_SHADOW_LAYERS} shadow layers.`);
      }
      start = i + 1;
    }
  }
  if (depth !== 0) throw new _RangeError(`${label} has unbalanced parentheses.`);
  let totalExtentPx = 0;
  for (let li = 0; li < layers.length; li++) {
    const layer = layers[li];
    let flat = "";
    let pDepth = 0;
    let inColorFn = false;
    let colorFnCount = 0;
    for (let k = 0; k < layer.length; k++) {
      const ch = _ReflectApply(_StringCharCodeAt, layer, [k]) as number;
      if (ch === 0x28) {
        pDepth++;
        if (pDepth === 1) {
          let cut = flat.length;
          while (cut > 0) {
            const fc = _ReflectApply(_StringCharCodeAt, flat, [cut - 1]) as number;
            if ((fc >= 0x61 && fc <= 0x7a) || (fc >= 0x41 && fc <= 0x5a) || (fc >= 0x30 && fc <= 0x39) || fc === 0x2d) cut--;
            else break;
          }
          const nestedFn = _ReflectApply(
            _StringToLowerCase,
            _ReflectApply(_StringSlice, flat, [cut, flat.length]),
            [],
          ) as string;
          if (!nestedFn || !(_ReflectApply(_SetHas, ALLOWED_CSS_COLOR_FNS, [nestedFn]) as boolean)) {
            throw new _RangeError(`${label} nested function '${nestedFn}' is not allowed.`);
          }
          flat = _ReflectApply(_StringSlice, flat, [0, cut]) as string;
          inColorFn = true;
          if (++colorFnCount > 1) {
            throw new _RangeError(`${label} accepts at most one color function per layer.`);
          }
        }
      } else if (ch === 0x29) {
        if (pDepth > 0) pDepth--;
        if (pDepth === 0) {
          inColorFn = false;
          flat += " ";
        }
      } else if (!inColorFn) {
        flat += _StringFromCharCode(ch);
      }
    }
    const lengths: number[] = [];
    let colorTokens = 0;
    let insetCount = 0;
    let tPos = 0;
    while (tPos < flat.length) {
      while (tPos < flat.length && (_ReflectApply(_StringCharCodeAt, flat, [tPos]) as number) <= 0x20) tPos++;
      if (tPos >= flat.length) break;
      const tStart = tPos;
      while (tPos < flat.length && (_ReflectApply(_StringCharCodeAt, flat, [tPos]) as number) > 0x20) tPos++;
      const tok = _ReflectApply(_StringSlice, flat, [tStart, tPos]) as string;
      const firstCh = _ReflectApply(_StringCharCodeAt, tok, [0]) as number;
      const looksNumeric =
        (firstCh >= 0x30 && firstCh <= 0x39) || firstCh === 0x2b || firstCh === 0x2d || firstCh === 0x2e;
      if (looksNumeric) {
        const px = parseCssAbsLengthPx(tok);
        if (px === null) {
          throw new _RangeError(`${label} requires absolute length units.`);
        }
        pushArr(lengths, px);
      } else {
        const lowerTok = _ReflectApply(_StringToLowerCase, tok, []) as string;
        if (isBoxShadow && lowerTok === "inset") {
          insetCount++;
        } else if (_ReflectApply(_RegExpExec, CSS_SIMPLE_COLOR_RE, [tok]) !== null) {
          colorTokens++;
        } else {
          throw new _RangeError(`${label} has invalid color or length token.`);
        }
      }
    }
    const maxLengths = isBoxShadow ? 4 : 3;
    if (lengths.length < 2 || lengths.length > maxLengths || colorTokens + colorFnCount > 1 || insetCount > 1) {
      throw new _RangeError(`${label} has invalid shadow arguments.`);
    }
    if (
      _MathAbs(lengths[0]) > MAX_CSS_SHADOW_OFFSET_PX ||
      _MathAbs(lengths[1]) > MAX_CSS_SHADOW_OFFSET_PX
    ) {
      throw new _RangeError(`${label} offset exceeds ${MAX_CSS_SHADOW_OFFSET_PX}px.`);
    }
    if (lengths.length >= 3) {
      if (lengths[2] < 0 || lengths[2] > MAX_CSS_BLUR_PX) {
        throw new _RangeError(`${label} blur radius must be <= ${MAX_CSS_BLUR_PX}px.`);
      }
      totalExtentPx += lengths[2];
    }
    if (isBoxShadow && lengths.length === 4) {
      if (_MathAbs(lengths[3]) > MAX_CSS_SHADOW_SPREAD_PX) {
        throw new _RangeError(`${label} spread radius must be <= ${MAX_CSS_SHADOW_SPREAD_PX}px.`);
      }
      totalExtentPx += _MathAbs(lengths[3]);
    }
    if (totalExtentPx > MAX_CSS_TOTAL_BLUR_PX) {
      throw new _RangeError(`${label} cumulative blur/spread radius exceeds ${MAX_CSS_TOTAL_BLUR_PX}px.`);
    }
  }
}

function normalizeCssGuardedProp(rawProp: string): "filter" | "backdrop-filter" | "box-shadow" | "text-shadow" | "will-change" | null {
  const unescaped = (_ReflectApply(_StringIndexOf, rawProp, ["\\"]) as number) >= 0 ? unescapeCssText(rawProp) : rawProp;
  const trimmed = _ReflectApply(_StringTrim, unescaped, []) as string;
  if (!trimmed) return null;
  const lower = _ReflectApply(_StringToLowerCase, trimmed, []) as string;
  switch (lower) {
    case "filter":
    case "-webkit-filter":
    case "webkit-filter":
    case "webkitfilter":
    case "-webkitfilter":
      return "filter";
    case "backdrop-filter":
    case "-webkit-backdrop-filter":
    case "webkit-backdrop-filter":
    case "backdropfilter":
    case "webkitbackdropfilter":
    case "-webkitbackdropfilter":
      return "backdrop-filter";
    case "box-shadow":
    case "-webkit-box-shadow":
    case "webkit-box-shadow":
    case "boxshadow":
    case "webkitboxshadow":
    case "-webkitboxshadow":
      return "box-shadow";
    case "text-shadow":
    case "textshadow":
      return "text-shadow";
    case "will-change":
    case "willchange":
      return "will-change";
    default:
      return null;
  }
}

export function assertSafeCssPropertyValue(propName: string, rawValue: string, label = "CSS property"): void {
  const canonical = normalizeCssGuardedProp(propName);
  if (!canonical) return;
  if (canonical === "backdrop-filter") {
    if ((_ReflectApply(_StringIndexOf, rawValue, ["\\"]) as number) >= 0) {
      throw new _RangeError(`${label} (${canonical}) must not contain CSS backslash escapes.`);
    }
    const stripped = stripTrailingCssImportant(stripCssComments(rawValue));
    if (!stripped) return;
    const lower = _ReflectApply(_StringToLowerCase, stripped, []) as string;
    if (!(_ReflectApply(_SetHas, CSS_WIDE_NONE_KEYWORDS, [lower]) as boolean)) {
      throw new _RangeError(`${label} rejected: backdrop-filter is disabled in untrusted frames.`);
    }
    return;
  }
  if (canonical === "will-change") {
    if ((_ReflectApply(_StringIndexOf, rawValue, ["\\"]) as number) >= 0) {
      throw new _RangeError(`${label} (will-change) must not contain CSS backslash escapes.`);
    }
    const stripped = stripTrailingCssImportant(stripCssComments(rawValue));
    if (!stripped) return;
    const lower = _ReflectApply(_StringToLowerCase, stripped, []) as string;
    if (!(_ReflectApply(_SetHas, CSS_WIDE_AUTO_KEYWORDS, [lower]) as boolean)) {
      throw new _RangeError(`${label} rejected: will-change is restricted to 'auto' in untrusted frames.`);
    }
    return;
  }
  if (canonical === "filter") {
    assertSafeCssFilterValue(rawValue, `${label} (${canonical})`, true);
    return;
  }
  assertSafeCssShadowValue(rawValue, `${label} (${canonical})`, canonical === "box-shadow");
}

function assertSafeCssCompositorDeclarations(cssText: string, label: string): void {
  if (!cssText) return;
  const decommented = stripCssComments(cssText);
  const len = decommented.length;
  const isCssWs = (code: number): boolean =>
    code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d;
  const isHexDigit = (code: number): boolean =>
    (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
  const isIdentChar = (code: number): boolean =>
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x5f ||
    code === 0x2d ||
    // CSS Syntax Level 3 §3.3 replaces U+0000 with U+FFFD (non-ASCII ident code point) before tokenization.
    code === 0x00 ||
    code >= 0x80;
  const readCssEscape = (idx: number): { next: number; ch: string; valid: boolean } => {
    let p = idx + 1;
    if (p >= len) return { next: p, ch: "\ufffd", valid: true };
    const c1 = _ReflectApply(_StringCharCodeAt, decommented, [p]) as number;
    if (c1 === 0x0a || c1 === 0x0c || c1 === 0x0d) {
      return { next: idx + 1, ch: "\\", valid: false };
    }
    if (c1 === 0x00) {
      return { next: p + 1, ch: "\ufffd", valid: true };
    }
    if (isHexDigit(c1)) {
      const hexStart = p;
      let count = 0;
      while (p < len && count < 6 && isHexDigit(_ReflectApply(_StringCharCodeAt, decommented, [p]) as number)) {
        p++;
        count++;
      }
      const cp = _parseInt(_ReflectApply(_StringSlice, decommented, [hexStart, p]) as string, 16);
      if (p < len) {
        const ws = _ReflectApply(_StringCharCodeAt, decommented, [p]) as number;
        if (ws === 0x0d) {
          p++;
          if (p < len && (_ReflectApply(_StringCharCodeAt, decommented, [p]) as number) === 0x0a) p++;
        } else if (isCssWs(ws)) {
          p++;
        }
      }
      const ch =
        !_isNaN(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)
          ? _StringFromCodePoint(cp)
          : "\ufffd";
      return { next: p, ch, valid: true };
    }
    return { next: p + 1, ch: _StringFromCharCode(c1), valid: true };
  };
  const consumeQuotedString = (startIdx: number): number => {
    const quote = _ReflectApply(_StringCharCodeAt, decommented, [startIdx]) as number;
    let p = startIdx + 1;
    while (p < len) {
      const sc = _ReflectApply(_StringCharCodeAt, decommented, [p]) as number;
      if (sc === 0x5c) {
        if (p + 1 >= len) {
          p++;
          break;
        }
        const nextCh = _ReflectApply(_StringCharCodeAt, decommented, [p + 1]) as number;
        if (nextCh === 0x0d) {
          p += 2;
          if (p < len && (_ReflectApply(_StringCharCodeAt, decommented, [p]) as number) === 0x0a) p++;
        } else if (nextCh === 0x0a || nextCh === 0x0c) {
          p += 2;
        } else {
          p = readCssEscape(p).next;
        }
        continue;
      }
      p++;
      if (sc === quote || sc === 0x0a || sc === 0x0c || sc === 0x0d) break;
    }
    return p;
  };
  // Consume one CSS Syntax Level 3 non-delimiter token (quoted string, hash, at-keyword,
  // CDO/CDC, ident/escape, or unquoted `<url-token>` / `<bad-url-token>`). Returns the new index
  // when a token was consumed, or `-1` for structural punctuation handled by the caller.
  const consumeCssToken = (startIdx: number): number => {
    const ch = _ReflectApply(_StringCharCodeAt, decommented, [startIdx]) as number;
    if (ch === 0x22 || ch === 0x27) {
      return consumeQuotedString(startIdx);
    }
    if (ch === 0x23 || ch === 0x40) {
      let p = startIdx + 1;
      while (p < len) {
        const ic = _ReflectApply(_StringCharCodeAt, decommented, [p]) as number;
        if (isIdentChar(ic)) {
          p++;
        } else if (ic === 0x5c) {
          const esc = readCssEscape(p);
          if (!esc.valid) break;
          p = esc.next;
        } else {
          break;
        }
      }
      return p;
    }
    if (
      ch === 0x3c &&
      startIdx + 3 < len &&
      (_ReflectApply(_StringCharCodeAt, decommented, [startIdx + 1]) as number) === 0x21 &&
      (_ReflectApply(_StringCharCodeAt, decommented, [startIdx + 2]) as number) === 0x2d &&
      (_ReflectApply(_StringCharCodeAt, decommented, [startIdx + 3]) as number) === 0x2d
    ) {
      return startIdx + 4;
    }
    if (
      ch === 0x2d &&
      startIdx + 2 < len &&
      (_ReflectApply(_StringCharCodeAt, decommented, [startIdx + 1]) as number) === 0x2d &&
      (_ReflectApply(_StringCharCodeAt, decommented, [startIdx + 2]) as number) === 0x3e
    ) {
      return startIdx + 3;
    }
    if (isIdentChar(ch) || ch === 0x5c) {
      if (ch === 0x5c && !readCssEscape(startIdx).valid) {
        return startIdx + 1;
      }
      let ident = "";
      let p = startIdx;
      while (p < len) {
        const ic = _ReflectApply(_StringCharCodeAt, decommented, [p]) as number;
        if (isIdentChar(ic)) {
          if (ident.length < 4) ident += _StringFromCharCode(ic);
          p++;
        } else if (ic === 0x5c) {
          const esc = readCssEscape(p);
          if (!esc.valid) break;
          if (ident.length < 4) ident += esc.ch;
          p = esc.next;
        } else {
          break;
        }
      }
      if (
        p < len &&
        (_ReflectApply(_StringCharCodeAt, decommented, [p]) as number) === 0x28 &&
        (_ReflectApply(_StringToLowerCase, ident, []) as string) === "url"
      ) {
        let j = p + 1;
        while (j < len && isCssWs(_ReflectApply(_StringCharCodeAt, decommented, [j]) as number)) j++;
        if (j >= len) return len;
        const nextCh = _ReflectApply(_StringCharCodeAt, decommented, [j]) as number;
        if (nextCh !== 0x22 && nextCh !== 0x27) {
          // CSS Syntax Level 3 §4.3.6 & §4.3.14: unquoted `<url-token>` and `<bad-url-token>`
          // consume until the first unescaped `)` (or EOF) without nesting `(` or opening quotes.
          while (j < len) {
            const uc = _ReflectApply(_StringCharCodeAt, decommented, [j]) as number;
            if (uc === 0x5c) {
              if (j + 1 >= len) {
                j++;
                break;
              }
              const escNext = _ReflectApply(_StringCharCodeAt, decommented, [j + 1]) as number;
              if (escNext === 0x0a || escNext === 0x0c || escNext === 0x0d) {
                j++;
              } else {
                j = readCssEscape(j).next;
              }
              continue;
            }
            j++;
            if (uc === 0x29) break;
          }
          return j;
        }
      }
      return p;
    }
    return -1;
  };
  let i = 0;
  let declStart = 0;
  let parenDepth = 0;
  while (i < len) {
    const nextTok = consumeCssToken(i);
    if (nextTok > i) {
      i = nextTok;
      continue;
    }
    const ch = _ReflectApply(_StringCharCodeAt, decommented, [i]) as number;
    if (ch === 0x28) {
      parenDepth++;
      i++;
      continue;
    }
    if (ch === 0x29) {
      if (parenDepth > 0) parenDepth--;
      i++;
      continue;
    }
    if (parenDepth === 0 && (ch === 0x7b /* { */ || ch === 0x7d /* } */ || ch === 0x3b /* ; */)) {
      declStart = i + 1;
      i++;
      continue;
    }
    if (parenDepth === 0 && ch === 0x3a /* : */) {
      const propSlice = _ReflectApply(_StringSlice, decommented, [declStart, i]) as string;
      const canonical = normalizeCssGuardedProp(propSlice);
      if (canonical) {
        const valStart = i + 1;
        let j = valStart;
        let vDepth = 0;
        while (j < len) {
          const vNext = consumeCssToken(j);
          if (vNext > j) {
            j = vNext;
            continue;
          }
          const vc = _ReflectApply(_StringCharCodeAt, decommented, [j]) as number;
          if (vc === 0x28) {
            vDepth++;
            j++;
            continue;
          }
          if (vc === 0x29) {
            if (vDepth > 0) vDepth--;
            j++;
            continue;
          }
          if (vDepth === 0 && (vc === 0x3b /* ; */ || vc === 0x7d /* } */ || vc === 0x7b /* { */)) {
            break;
          }
          j++;
        }
        const valSlice = _ReflectApply(_StringSlice, decommented, [valStart, j]) as string;
        assertSafeCssPropertyValue(canonical, valSlice, label);
        declStart = j < len ? j + 1 : len;
        i = declStart;
        continue;
      }
    }
    i++;
  }
}

export function assertSafeCssDataImages(cssText: string, label = "CSS image", maxDim = MAX_SURFACE_DIM): void {
  if (hasBlockedCssBlobImport(cssText)) {
    throw new _RangeError(`${label} rejected: @import with blob: URLs is not permitted.`);
  }
  if (hasBlockedCssBlobFragmentUrl(cssText)) {
    throw new _RangeError(`${label} rejected: blob: URLs with #fragment identifiers are not permitted.`);
  }
  assertSafeCssCompositorDeclarations(cssText, label);
  const urls = extractCssDataUrls(cssText);
  if (urls.length === 0) return;
  const maxPixels = maxDim * maxDim;
  for (let i = 0; i < urls.length; i++) {
    const u = urls[i];
    const decoded = decodeDataUrlBytes(u, MAX_IMAGE_BLOB_BYTES);
    if (!decoded.ok) {
      throw new _RangeError(`${label} rejected: ${decoded.reason}.`);
    }
    if (decoded.isCssMime) {
      throw new _RangeError(`${label} rejected: nested data:text/css URLs are not permitted.`);
    }
    const isRaster = isRasterImageSignature(decoded.bytes);
    if (!isRaster && (decoded.isSvgMime || looksLikeSvgOrXml(decoded.bytes))) {
      const svgCheck = inspectSvgPayload(decoded.bytes, decoded.mimeType);
      if (!svgCheck.ok) {
        throw new _RangeError(`${label} rejected: ${svgCheck.reason}.`);
      }
      if (decoded.hasFragment) {
        throw new _RangeError(`${label} rejected: SVG data: URLs with #fragment view specifications are not permitted.`);
      }
      continue;
    }
    if (!isRaster && !decoded.isImageMime) continue;
    const inspected = inspectEncodedImageDimensions(decoded.bytes, MAX_IMAGE_BLOB_BYTES);
    if (
      !inspected.ok ||
      inspected.width * inspected.height > maxPixels ||
      inspected.width > maxDim * 4 ||
      inspected.height > maxDim * 4
    ) {
      const detail = inspected.ok
        ? `source (${inspected.width}x${inspected.height}) exceeds maximum rasterization area`
        : inspected.reason;
      throw new _RangeError(`${label} rejected: ${detail}.`);
    }
  }
}

export interface InstallGraphicsGuardOptions {
  maxDim?: number;
  maxLiveGraphicsBytes?: number;
  maxLiveWebglBytes?: number;
  imageInspectTimeoutMs?: number;
  /** Optional gate controlling whether `getContext("webgl"|"webgl2"|"experimental-webgl")` is allowed. */
  allowWebglContext?: () => boolean;
  /** Disable `Element.prototype.animate()` outright (used by reused desktop frames). */
  disableElementAnimate?: boolean;
  /**
   * Whether `HTMLImageElement.prototype.decode()` may issue `fetch()` requests to inspect
   * non-`data:`/non-`blob:` HTTP(S) image URLs. Set `false` in untrusted frames that restrict
   * `fetch()` (e.g. Strudel, Hydra, CLI render-page) so `img.decode()` cannot bypass fetch guards.
   */
  allowNetworkImageInspect?: boolean;
  /**
   * Optional epoch gate for reused desktop frames (`hydra/main.ts`, `strudel/main.ts`) so
   * async graphics APIs (`toBlob`, `convertToBlob`, `createImageBitmap`, `HTMLImageElement.decode`)
   * cannot deliver callbacks or settle Promises after `resetEpoch()` or `stop`.
   */
  asyncEpoch?: {
    getEpoch: () => number;
    isActive?: () => boolean;
  };
}

export interface GraphicsGuardBudgets {
  graphics: LiveByteBudget;
  webgl: LiveByteBudget;
  revokeTrackedBlobUrls: () => void;
}

/**
 * Install primordial-safe, non-configurable dimension and cumulative memory
 * guards across 2D canvas/bitmap surfaces and WebGL1/2 GPU allocations.
 */
export function installGraphicsAllocationGuards(opts: InstallGraphicsGuardOptions = {}): GraphicsGuardBudgets {
  const maxDim = opts.maxDim ?? MAX_SURFACE_DIM;
  const rawTimeout = opts.imageInspectTimeoutMs;
  const imageInspectTimeoutMs =
    rawTimeout === undefined
      ? MAX_IMAGE_INSPECT_TIMEOUT_MS
      : _isFinite(rawTimeout) && rawTimeout >= 0
        ? rawTimeout
        : MAX_IMAGE_INSPECT_TIMEOUT_MS;
  const allowWebglContext = opts.allowWebglContext;
  const allowNetworkImageInspect = opts.allowNetworkImageInspect !== false;
  const activeImageInspectAborts = new _Map<object, () => void>();
  const abortActiveImageInspections = (): void => {
    const tokens: object[] = [];
    const keys = _ReflectApply(_MapKeys, activeImageInspectAborts, []) as IterableIterator<object>;
    for (;;) {
      const step = _ReflectApply(_MapIterNext, keys, []) as IteratorResult<object>;
      if (step.done) break;
      pushArr(tokens, step.value);
    }
    for (let i = 0; i < tokens.length; i++) {
      const fn = _ReflectApply(_MapGet, activeImageInspectAborts, [tokens[i]]) as (() => void) | undefined;
      _ReflectApply(_MapDelete, activeImageInspectAborts, [tokens[i]]);
      if (fn) {
        try {
          fn();
        } catch {
          /* ignore */
        }
      }
    }
  };
  const asyncEpoch = opts.asyncEpoch;
  const isAsyncEpochCurrent = (ownerEpoch: number): boolean =>
    !asyncEpoch || (asyncEpoch.getEpoch() === ownerEpoch && (asyncEpoch.isActive ? asyncEpoch.isActive() : true));
  const gateEpochPromise = <T>(
    promise: Promise<T>,
    ownerEpoch: number,
    onStaleResolve?: (val: T) => void,
  ): Promise<T> => {
    if (!asyncEpoch) return promise;
    return new _Promise<T>((resolve, reject) => {
      safePromiseThen(
        promise,
        (val: T) => {
          if (!isAsyncEpochCurrent(ownerEpoch)) {
            if (onStaleResolve) {
              try {
                onStaleResolve(val);
              } catch {
                /* ignore */
              }
            }
            return;
          }
          resolve(val);
        },
        (err: unknown) => {
          if (!isAsyncEpochCurrent(ownerEpoch)) return;
          reject(err);
        },
      );
    });
  };
  const isWebglContextId = (id: string): boolean => {
    const lower = _ReflectApply(_StringToLowerCase, id, []);
    return lower === "webgl" || lower === "webgl2" || lower === "experimental-webgl" || lower === "webgl2-compute";
  };
  const graphicsBudget = createByteBudget({ maxBytes: opts.maxLiveGraphicsBytes ?? MAX_LIVE_GRAPHICS_BYTES });
  const webglBudget = createByteBudget({ maxBytes: opts.maxLiveWebglBytes ?? MAX_LIVE_WEBGL_BYTES });
  const isWebIdlObject = (value: unknown): value is object =>
    value !== null && (typeof value === "object" || typeof value === "function");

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
    if (!_isFinite(n)) return n;
    const t = _MathTrunc(n);
    if (_MathAbs(t) > maxDim) {
      return t < 0 ? -maxDim : maxDim;
    }
    return t;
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
  const drawingBufferTokens = new _WeakMap<object, object>();
  const drawingBufferMeta = new _WeakMap<object, CanvasBackingInfo>();
  type CanvasBackingInfo = {
    colorBpp: number;
    webglBpp: number;
    webglToken: object | null;
    antialias: boolean;
    depthOrStencil: boolean;
  };
  const canvasContextInfo = new _WeakMap<object, CanvasBackingInfo>();

  const computeCanvasBackingInfo = (
    contextId: string,
    cleanOpts: unknown,
    existing: CanvasBackingInfo | undefined,
  ): CanvasBackingInfo => {
    // Per HTML Canvas spec, once a canvas creates a context, subsequent getContext() calls return
    // the same context with its original creation attributes; never allow downgrading tracked BPP.
    if (existing) return existing;
    const lowerId = _ReflectApply(_StringToLowerCase, contextId, []) as string;
    const rec = cleanOpts && typeof cleanOpts === "object" ? (cleanOpts as Record<string, unknown>) : null;
    const pixelFormat = typeof rec?.pixelFormat === "string"
      ? (_ReflectApply(_StringToLowerCase, rec.pixelFormat, []) as string)
      : "";
    const colorBpp =
      pixelFormat === "float32" || pixelFormat === "rgba-float32"
        ? 16
        : pixelFormat === "float16" || pixelFormat === "rgba-float16"
          ? 8
          : 4;
    const isWebgl =
      lowerId === "webgl" ||
      lowerId === "webgl2" ||
      lowerId === "experimental-webgl" ||
      lowerId === "webgl-experimental";
    if (!isWebgl) {
      return { colorBpp, webglBpp: 0, webglToken: null, antialias: false, depthOrStencil: false };
    }
    const antialias = rec?.antialias !== false;
    const depth = rec?.depth !== false;
    const stencil = rec?.stencil === true;
    const depthOrStencil = depth || stencil;
    const samples = antialias ? 4 : 1;
    // Account for MSAA color + resolve buffer + depth/stencil attachment VRAM on default WebGL drawing buffers.
    const webglBpp = colorBpp * samples + (antialias ? colorBpp : 0) + (depthOrStencil ? 4 * samples : 0);
    return { colorBpp, webglBpp, webglToken: _ObjectCreate(null) as object, antialias, depthOrStencil };
  };

  const canvas2dCtx = new _WeakMap<object, object>();
  let onCanvas2dReset: ((ctx: object) => void) | undefined;

  const prepareCanvasBackingUpdate = (
    canvas: object,
    w: number,
    h: number,
    label: string,
    infoOverride?: CanvasBackingInfo,
  ) => {
    const info = infoOverride ?? (_ReflectApply(_WeakMapGet, canvasContextInfo, [canvas]) as CanvasBackingInfo | undefined);
    const colorBpp = info?.colorBpp ?? 4;
    const pixels = _isFinite(w) && _isFinite(h) && w > 0 && h > 0 ? w * h : 0;
    const gfxUpdate = graphicsBudget.prepareObjectUpdate(canvas, pixels * colorBpp, label);
    if (!info || info.webglBpp <= 0 || !info.webglToken) {
      return gfxUpdate;
    }
    try {
      const glBytes = pixels * info.webglBpp;
      if (info.colorBpp > 4 && (!_isFinite(glBytes) || glBytes > MAX_WEBGL_SINGLE_ALLOC_BYTES)) {
        throw new _RangeError(`${label} WebGL drawingBuffer (${glBytes} bytes) exceeds per-surface limit.`);
      }
      const glUpdate = webglBudget.prepareObjectUpdate(info.webglToken, glBytes, `${label} WebGL drawingBuffer`);
      return {
        commit() {
          gfxUpdate.commit();
          glUpdate.commit();
        },
        rollback() {
          glUpdate.rollback();
          gfxUpdate.rollback();
        },
      };
    } catch (err) {
      gfxUpdate.rollback();
      throw err;
    }
  };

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
        const update = prepareCanvasBackingUpdate(this, clamped, other, label);
        try {
          _ReflectApply(origSet, this, [clamped]);
          update.commit();
          // Per HTML spec, assigning `canvas.width`/`height` resets any bound 2D context's
          // current path and clip stack; release their tracked charges when the resize succeeds.
          const ctx2d = _ReflectApply(_WeakMapGet, canvas2dCtx, [this]) as object | undefined;
          if (ctx2d && onCanvas2dReset) onCanvas2dReset(ctx2d);
        } catch (err) {
          update.rollback();
          throw err;
        }
      },
    });
    return origGet;
  };

  const sanitizeContextOptions = (raw: unknown): unknown => {
    if (!isWebIdlObject(raw)) return raw;
    const rec = raw as Record<string, unknown>;
    const clean = _ObjectCreate(null) as Record<string, unknown>;
    const boolKeys = [
      "alpha",
      "desynchronized",
      "willReadFrequently",
      "depth",
      "stencil",
      "antialias",
      "premultipliedAlpha",
      "preserveDrawingBuffer",
      "failIfMajorPerformanceCaveat",
      "xrCompatible",
    ] as const;
    for (let bi = 0; bi < boolKeys.length; bi++) {
      const boolKey = boolKeys[bi];
      const v = rec[boolKey];
      if (v !== undefined) clean[boolKey] = _Boolean(v);
    }
    const strKeys = ["colorSpace", "powerPreference", "pixelFormat"] as const;
    for (let si = 0; si < strKeys.length; si++) {
      const strKey = strKeys[si];
      const v = rec[strKey];
      if (v !== undefined) clean[strKey] = _String(v);
    }
    return clean;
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
          // Coerce contextId and context attributes BEFORE reserving budget so hostile option
          // getters cannot re-enter canvas resizing between prepareObjectUpdate() and commit().
          const fwd: unknown[] = [];
          const contextId = args.length >= 1 ? _String(args[0]) : "";
          if (allowWebglContext && isWebglContextId(contextId) && !allowWebglContext()) {
            return null;
          }
          if (args.length >= 1) fwd[0] = contextId;
          if (args.length >= 2) fwd[1] = sanitizeContextOptions(args[1]);
          const existingInfo = _ReflectApply(_WeakMapGet, canvasContextInfo, [this]) as CanvasBackingInfo | undefined;
          const nextInfo = computeCanvasBackingInfo(contextId, fwd[1], existingInfo);
          const curW = _Number(_ReflectApply(origCanvasWidthGet, this, []));
          const curH = _Number(_ReflectApply(origCanvasHeightGet, this, []));
          const update = prepareCanvasBackingUpdate(this, curW, curH, "HTMLCanvasElement", nextInfo);
          try {
            const ctx = _ReflectApply(origGetContext, this, fwd);
            if (ctx) {
              if (!existingInfo) {
                _ReflectApply(_WeakMapSet, canvasContextInfo, [this, nextInfo]);
              }
              if (nextInfo.webglToken && typeof ctx === "object") {
                _ReflectApply(_WeakMapSet, drawingBufferTokens, [ctx as object, nextInfo.webglToken]);
                _ReflectApply(_WeakMapSet, drawingBufferMeta, [ctx as object, nextInfo]);
              } else if (ctx && typeof ctx === "object" && (_ReflectApply(_StringToLowerCase, contextId, []) as string) === "2d") {
                _ReflectApply(_WeakMapSet, canvas2dCtx, [this, ctx as object]);
              }
              update.commit();
            } else {
              update.rollback();
            }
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
    const disableCanvasMethod = (proto: object | undefined, prop: string, label: string) => {
      if (!proto) return;
      const d = _ObjectGetOwnPropertyDescriptor(proto, prop);
      if (!d || typeof d.value !== "function" || d.configurable === false) return;
      _ObjectDefineProperty(proto, prop, {
        configurable: false,
        writable: false,
        enumerable: d.enumerable ?? true,
        value() {
          throw new _RangeError(`${label} is disabled in this sandboxed frame.`);
        },
      });
    };
    disableCanvasMethod(CanvasCtor.prototype, "captureElementImage", "HTMLCanvasElement.captureElementImage");
    disableCanvasMethod(CanvasCtor.prototype, "requestPaint", "HTMLCanvasElement.requestPaint");
    if (typeof CanvasRenderingContext2D !== "undefined") {
      disableCanvasMethod(CanvasRenderingContext2D.prototype, "drawElementImage", "CanvasRenderingContext2D.drawElementImage");
    }
    if (typeof OffscreenCanvasRenderingContext2D !== "undefined") {
      disableCanvasMethod(
        OffscreenCanvasRenderingContext2D.prototype,
        "drawElementImage",
        "OffscreenCanvasRenderingContext2D.drawElementImage",
      );
    }
    if (typeof WebGLRenderingContext !== "undefined") {
      disableCanvasMethod(
        WebGLRenderingContext.prototype,
        "texElementSubImage2D",
        "WebGLRenderingContext.texElementSubImage2D",
      );
    }
    if (typeof WebGL2RenderingContext !== "undefined") {
      disableCanvasMethod(
        WebGL2RenderingContext.prototype,
        "texElementSubImage2D",
        "WebGL2RenderingContext.texElementSubImage2D",
      );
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
    return prepareCanvasBackingUpdate(canvas, _MathMax(0, w), _MathMax(0, h), "HTMLCanvasElement");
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
  const origOffscreenWidthSet = origOffscreenWidthDesc?.set;
  const origOffscreenHeightSet = origOffscreenHeightDesc?.set;
  if (NativeOffscreenCanvas) {
    capCanvasDimensionAccessor(NativeOffscreenCanvas.prototype, "width", origOffscreenHeightGet, "OffscreenCanvas");
    capCanvasDimensionAccessor(NativeOffscreenCanvas.prototype, "height", origOffscreenWidthGet, "OffscreenCanvas");
    const ocGcDesc = _ObjectGetOwnPropertyDescriptor(NativeOffscreenCanvas.prototype, "getContext");
    if (
      ocGcDesc &&
      typeof ocGcDesc.value === "function" &&
      ocGcDesc.configurable !== false &&
      origOffscreenWidthGet &&
      origOffscreenHeightGet
    ) {
      const origOcGetContext = ocGcDesc.value as (...args: unknown[]) => unknown;
      _ObjectDefineProperty(NativeOffscreenCanvas.prototype, "getContext", {
        configurable: false,
        writable: false,
        enumerable: ocGcDesc.enumerable ?? true,
        value(this: OffscreenCanvas, ...args: unknown[]) {
          const fwd: unknown[] = [];
          const contextId = args.length >= 1 ? _String(args[0]) : "";
          if (allowWebglContext && isWebglContextId(contextId) && !allowWebglContext()) {
            return null;
          }
          if (args.length >= 1) fwd[0] = contextId;
          if (args.length >= 2) fwd[1] = sanitizeContextOptions(args[1]);
          const existingInfo = _ReflectApply(_WeakMapGet, canvasContextInfo, [this]) as CanvasBackingInfo | undefined;
          const nextInfo = computeCanvasBackingInfo(contextId, fwd[1], existingInfo);
          const curW = _Number(_ReflectApply(origOffscreenWidthGet, this, []));
          const curH = _Number(_ReflectApply(origOffscreenHeightGet, this, []));
          const update = prepareCanvasBackingUpdate(this, curW, curH, "OffscreenCanvas", nextInfo);
          try {
            const ctx = _ReflectApply(origOcGetContext, this, fwd);
            if (ctx) {
              if (!existingInfo) {
                _ReflectApply(_WeakMapSet, canvasContextInfo, [this, nextInfo]);
              }
              if (nextInfo.webglToken && typeof ctx === "object") {
                _ReflectApply(_WeakMapSet, drawingBufferTokens, [ctx as object, nextInfo.webglToken]);
                _ReflectApply(_WeakMapSet, drawingBufferMeta, [ctx as object, nextInfo]);
              } else if (ctx && typeof ctx === "object" && (_ReflectApply(_StringToLowerCase, contextId, []) as string) === "2d") {
                _ReflectApply(_WeakMapSet, canvas2dCtx, [this, ctx as object]);
              }
              update.commit();
            } else {
              update.rollback();
            }
            return ctx;
          } catch (err) {
            update.rollback();
            throw err;
          }
        },
      });
    }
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
  const origImageDataStorageFormatGet = NativeImageData
    ? _ObjectGetOwnPropertyDescriptor(NativeImageData.prototype, "storageFormat")?.get
    : undefined;
  const origImageDataDataGet = NativeImageData
    ? _ObjectGetOwnPropertyDescriptor(NativeImageData.prototype, "data")?.get
    : undefined;
  const readImageDataColorBpp = (source: unknown, fallbackOnError: number): number | null => {
    if (!source || typeof source !== "object") return null;
    let recognized = false;
    if (origImageDataPixelFormatGet) {
      try {
        const pf = _ReflectApply(origImageDataPixelFormatGet, source, []);
        recognized = true;
        if (pf === "rgba-float32") return 16;
        if (pf === "rgba-float16") return 8;
        if (typeof pf === "string" && pf !== "rgba-unorm8") return 16;
      } catch {
        /* not an ImageData instance (or getter threw) */
      }
    }
    if (origImageDataStorageFormatGet) {
      try {
        const sf = _ReflectApply(origImageDataStorageFormatGet, source, []);
        recognized = true;
        if (sf === "float32") return 16;
        if (sf === "float16") return 8;
        if (typeof sf === "string" && sf !== "uint8" && sf !== "unorm8") return 16;
      } catch {
        /* not an ImageData instance */
      }
    }
    if (origImageDataDataGet) {
      try {
        const data = _ReflectApply(origImageDataDataGet, source, []);
        recognized = true;
        if (data && typeof data === "object" && _typedArrayByteLengthGet && _typedArrayLenGet) {
          const bl = _Number(_ReflectApply(_typedArrayByteLengthGet, data, []));
          const ln = _Number(_ReflectApply(_typedArrayLenGet, data, []));
          if (_isFinite(bl) && _isFinite(ln) && ln > 0) {
            const elemBytes = bl / ln;
            if (elemBytes >= 4) return 16;
            if (elemBytes >= 2) return 8;
          }
        }
      } catch {
        /* not an ImageData instance */
      }
    }
    if (!recognized) {
      return fallbackOnError;
    }
    return 4;
  };
  const sanitizeImageDataSettings = (raw: unknown): { settings: unknown; bpp: number } => {
    if (!isWebIdlObject(raw)) return { settings: raw, bpp: 4 };
    const rec = raw as Record<string, unknown>;
    const clean = _ObjectCreate(null) as Record<string, unknown>;
    let bpp = 4;
    const rawColorSpace = rec.colorSpace;
    if (rawColorSpace !== undefined) clean.colorSpace = _String(rawColorSpace);
    const rawPixelFormat = rec.pixelFormat;
    if (rawPixelFormat !== undefined) {
      const pf = _String(rawPixelFormat);
      clean.pixelFormat = pf;
      if (pf === "rgba-float32") bpp = _MathMax(bpp, 16);
      else if (pf === "rgba-float16") bpp = _MathMax(bpp, 8);
      else if (pf !== "rgba-unorm8") bpp = _MathMax(bpp, 16);
    }
    const rawStorageFormat = rec.storageFormat;
    if (rawStorageFormat !== undefined) {
      const sf = _String(rawStorageFormat);
      clean.storageFormat = sf;
      if (sf === "float32") bpp = _MathMax(bpp, 16);
      else if (sf === "float16") bpp = _MathMax(bpp, 8);
      else if (sf !== "uint8" && sf !== "unorm8") bpp = _MathMax(bpp, 16);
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
          // Per WebIDL, ImageData sw/sh are `unsigned long` (ToUint32); normalize before
          // bounds checks so negative values like -(2**32 - 8192) cannot wrap past maxDim.
          const sw = _isFinite(rawSw) ? rawSw >>> 0 : rawSw;
          if (sw > maxDim) {
            throw new _RangeError(`ImageData width must not exceed ${maxDim}.`);
          }
          const hasSh = argArray.length >= 3 && argArray[2] !== undefined;
          let coercedSh: number | undefined;
          let estH = 0;
          if (hasSh) {
            const rawSh = _Number(argArray[2]);
            coercedSh = _isFinite(rawSh) ? rawSh >>> 0 : rawSh;
            if (coercedSh > maxDim) {
              throw new _RangeError(`ImageData height must not exceed ${maxDim}.`);
            }
            estH = _isFinite(coercedSh) && coercedSh > 0 ? coercedSh : 0;
          }
          // Sanitize settings BEFORE measuring `data.length` / `byteLength` so a hostile
          // `settings.colorSpace` / `pixelFormat` getter cannot resize a resizable ArrayBuffer
          // after the `estH > maxDim` and byte-budget checks (TOCTOU).
          const hasSettings = argArray.length >= 4 && argArray[3] !== undefined;
          const { settings: cleanSettings, bpp } = hasSettings
            ? sanitizeImageDataSettings(argArray[3])
            : { settings: undefined, bpp: 4 };
          // Also resolve `nt.prototype` ONCE before measuring `data.length` / `byteLength` and
          // reserving budget, then construct via `target` and apply the resolved prototype after
          // so a hostile `newTarget.prototype` getter cannot resize a resizable ArrayBuffer
          // between bounds validation and native construction (TOCTOU).
          let customProto: object | null = null;
          if (nt !== target) {
            const rawProto = (nt as { prototype?: unknown }).prototype;
            if (rawProto && (typeof rawProto === "object" || typeof rawProto === "function")) {
              customProto = rawProto as object;
            }
          }
          if (!hasSh && _isFinite(sw) && sw >= 1 && _typedArrayLenGet) {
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
            const id = _ReflectConstruct(target, fwd, target) as ImageData;
            if (customProto && customProto !== target.prototype) {
              _ObjectSetPrototypeOf(id, customProto);
            }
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
          const bpp =
            origImageDataPixelFormatGet || origImageDataStorageFormatGet || origImageDataDataGet
              ? (readImageDataColorBpp(args[0], 16) ?? 16)
              : 4;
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
  const MAX_CONCURRENT_IMAGE_INSPECTIONS = 8;
  let activeImageInspections = 0;
  let liveImageInspectBytes = 0;
  const blobRasterSafe = new _WeakSet<object>();
  const blobRasterBlocked = new _WeakSet<object>();

  const isNativeBlobObj = (value: unknown): value is Blob => {
    if (!_blobSizeGet || !_blobArrayBuffer || !value || typeof value !== "object") return false;
    try {
      _ReflectApply(_blobSizeGet, value, []);
      return true;
    } catch {
      return false;
    }
  };

  const isRasterBytesWithinLimit = (bytes: Uint8Array, allowSvg: boolean): { ok: true } | { ok: false; reason: string } => {
    const inspected = inspectEncodedImageDimensions(bytes, MAX_IMAGE_BLOB_BYTES);
    if (inspected.ok) {
      if (
        inspected.width * inspected.height > maxSourcePixels ||
        inspected.width > maxDim * 4 ||
        inspected.height > maxDim * 4
      ) {
        return {
          ok: false,
          reason: `source (${inspected.width}x${inspected.height}) exceeds maximum rasterization area`,
        };
      }
      return { ok: true };
    }
    if (allowSvg && inspected.isSvg) {
      return inspectSvgPayload(bytes);
    }
    return { ok: false, reason: inspected.reason };
  };

  const readBoundedBlobForInspect = (
    backing: Blob,
    maxBytes: number,
    label: string,
  ): Promise<Uint8Array> => {
    if (!_blobSizeGet || !_blobArrayBuffer) {
      return _PromiseReject(new _RangeError(`${label} could not inspect image source.`));
    }
    const sz = _Number(_ReflectApply(_blobSizeGet, backing, []));
    if (!_isFinite(sz) || sz < 4 || sz > maxBytes || liveImageInspectBytes + sz > MAX_IMAGE_BLOB_BYTES) {
      return _PromiseReject(
        new _RangeError(
          `${label} Blob exceeds maximum input size (${_MathMin(maxBytes, MAX_IMAGE_BLOB_BYTES)} bytes).`,
        ),
      );
    }
    if (activeImageInspections >= MAX_CONCURRENT_IMAGE_INSPECTIONS) {
      return _PromiseReject(
        new _RangeError(
          `${label} exceeds maximum concurrent inspections (${MAX_CONCURRENT_IMAGE_INSPECTIONS}).`,
        ),
      );
    }
    activeImageInspections++;
    liveImageInspectBytes += sz;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      activeImageInspections = _MathMax(0, activeImageInspections - 1);
      liveImageInspectBytes = _MathMax(0, liveImageInspectBytes - sz);
    };
    let abP: Promise<ArrayBuffer>;
    try {
      abP = _ReflectApply(_blobArrayBuffer, backing, []) as Promise<ArrayBuffer>;
    } catch (err) {
      release();
      return _PromiseReject(err);
    }
    return safePromiseThen(
      abP,
      (ab: ArrayBuffer) => {
        try {
          const abLen = _abByteLengthGet ? (_ReflectApply(_abByteLengthGet, ab, []) as number) : ab.byteLength;
          if (abLen > maxBytes) {
            throw new _RangeError(
              `${label} Blob exceeds maximum input size (${_MathMin(maxBytes, MAX_IMAGE_BLOB_BYTES)} bytes).`,
            );
          }
          return new _Uint8Array(ab);
        } finally {
          release();
        }
      },
      (err: unknown) => {
        release();
        throw err;
      },
    ) as Promise<Uint8Array>;
  };

  const origLinkRelGet =
    typeof HTMLLinkElement !== "undefined" ? _ObjectGetOwnPropertyDescriptor(HTMLLinkElement.prototype, "rel")?.get : undefined;
  const isNativeLinkElement = (el: unknown): boolean => hasNativeGetter(el, origLinkRelGet);

  const assertSafeDataImageUrl = (rawUrl: string, label: string): void => {
    const normalized = stripWhatwgUrlControls(rawUrl);
    const lower = _ReflectApply(_StringToLowerCase, normalized, []) as string;
    if (_ReflectApply(_StringStartsWith, lower, ["blob:"]) as boolean) {
      if ((_ReflectApply(_StringIndexOf, normalized, ["#"]) as number) >= 0) {
        throw new _RangeError(`${label} rejected: blob: URLs with #fragment identifiers are not permitted.`);
      }
      return;
    }
    if (!(_ReflectApply(_StringStartsWith, lower, ["data:"]) as boolean)) return;
    const decoded = decodeDataUrlBytes(normalized, MAX_IMAGE_BLOB_BYTES);
    if (!decoded.ok) {
      throw new _RangeError(`${label} rejected: ${decoded.reason}.`);
    }
    if (decoded.isCssMime) {
      throw new _RangeError(`${label} rejected: data:text/css URLs are not permitted.`);
    }
    const isRaster = isRasterImageSignature(decoded.bytes);
    if (!isRaster && (decoded.isSvgMime || looksLikeSvgOrXml(decoded.bytes))) {
      const svgCheck = inspectSvgPayload(decoded.bytes, decoded.mimeType);
      if (!svgCheck.ok) {
        throw new _RangeError(`${label} rejected: ${svgCheck.reason}.`);
      }
      if (decoded.hasFragment) {
        throw new _RangeError(`${label} rejected: SVG data: URLs with #fragment view specifications are not permitted.`);
      }
      return;
    }
    if (!isRaster && !decoded.isImageMime) return;
    const check = isRasterBytesWithinLimit(decoded.bytes, true);
    if (!check.ok) {
      throw new _RangeError(`${label} rejected: ${check.reason}.`);
    }
  };

  const assertSafeLinkHrefUrl = (rawUrl: string, label: string): void => {
    assertSafeDataImageUrl(rawUrl, label);
    const normalized = stripWhatwgUrlControls(rawUrl);
    const lower = _ReflectApply(_StringToLowerCase, normalized, []) as string;
    if (_ReflectApply(_StringStartsWith, lower, ["blob:"]) as boolean) {
      throw new _RangeError(`${label} rejected: blob: URLs are not permitted on <link> elements.`);
    }
  };

  const BLOCKED_LINK_REL_RE = /(?:^|[\t\n\f\r ])(?:dns-prefetch|preconnect|prefetch|preload|modulepreload|prerender)(?:$|[\t\n\f\r ])/i;
  const assertSafeLinkRelValue = (rawRel: string, label: string): void => {
    if (_ReflectApply(_RegExpExec, BLOCKED_LINK_REL_RE, [rawRel]) !== null) {
      throw new _RangeError(`${label} rejected: resource-hint <link rel> values are not permitted in this sandbox.`);
    }
  };

  const parseSrcsetCandidateUrls = (rawSrcset: string): string[] => {
    const urls: string[] = [];
    if ((_ReflectApply(_StringIndexOf, rawSrcset, [":"]) as number) < 0) return urls;
    const len = rawSrcset.length;
    let pos = 0;
    const isWs = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d;
    while (pos < len) {
      while (pos < len) {
        const c = _ReflectApply(_StringCharCodeAt, rawSrcset, [pos]) as number;
        if (!isWs(c) && c !== 0x2c) break;
        pos++;
      }
      if (pos >= len) break;
      const urlStart = pos;
      while (pos < len && !isWs(_ReflectApply(_StringCharCodeAt, rawSrcset, [pos]) as number)) {
        pos++;
      }
      let rawUrl = _ReflectApply(_StringSlice, rawSrcset, [urlStart, pos]) as string;
      let hadTrailingComma = false;
      while (rawUrl.length > 0 && _ReflectApply(_StringCharCodeAt, rawUrl, [rawUrl.length - 1]) === 0x2c) {
        hadTrailingComma = true;
        rawUrl = _ReflectApply(_StringSlice, rawUrl, [0, rawUrl.length - 1]) as string;
      }
      if (!hadTrailingComma) {
        let inParen = false;
        while (pos < len) {
          const ch = _ReflectApply(_StringCharCodeAt, rawSrcset, [pos]) as number;
          pos++;
          if (ch === 0x28) inParen = true;
          else if (ch === 0x29) inParen = false;
          else if (ch === 0x2c && !inParen) break;
        }
      }
      if (rawUrl.length > 0) {
        pushArr(urls, rawUrl);
      }
    }
    return urls;
  };

  const assertSafeSrcsetValue = (rawSrcset: string, label: string): void => {
    const urls = parseSrcsetCandidateUrls(rawSrcset);
    for (let i = 0; i < urls.length; i++) {
      assertSafeDataImageUrl(urls[i], label);
    }
  };

  if (CanvasCtor) {
    const tbDesc = _ObjectGetOwnPropertyDescriptor(CanvasCtor.prototype, "toBlob");
    if (tbDesc && typeof tbDesc.value === "function" && tbDesc.configurable !== false) {
      const origToBlob = tbDesc.value as (cb: BlobCallback, type?: string, quality?: unknown) => void;
      _ObjectDefineProperty(CanvasCtor.prototype, "toBlob", {
        configurable: false,
        writable: false,
        enumerable: tbDesc.enumerable ?? true,
        value(this: HTMLCanvasElement, callback: BlobCallback) {
          if (typeof callback !== "function") {
            return _ReflectApply(origToBlob, this, arguments);
          }
          if (asyncEpoch && asyncEpoch.isActive && !asyncEpoch.isActive()) {
            return;
          }
          const ownerEpoch = asyncEpoch ? asyncEpoch.getEpoch() : 0;
          const wrappedCb: BlobCallback = (b: Blob | null) => {
            if (b && typeof b === "object") _ReflectApply(_WeakSetAdd, blobRasterSafe, [b]);
            if (!isAsyncEpochCurrent(ownerEpoch)) return;
            return _ReflectApply(callback, undefined, [b]);
          };
          const fwd: unknown[] = [wrappedCb];
          for (let i = 1; i < arguments.length; i++) fwd[i] = arguments[i];
          return _ReflectApply(origToBlob, this, fwd);
        },
      });
    }
  }
  if (NativeOffscreenCanvas) {
    const ctbDesc = _ObjectGetOwnPropertyDescriptor(NativeOffscreenCanvas.prototype, "convertToBlob");
    if (ctbDesc && typeof ctbDesc.value === "function" && ctbDesc.configurable !== false) {
      const origConvertToBlob = ctbDesc.value as (options?: ImageEncodeOptions) => Promise<Blob>;
      _ObjectDefineProperty(NativeOffscreenCanvas.prototype, "convertToBlob", {
        configurable: false,
        writable: false,
        enumerable: ctbDesc.enumerable ?? true,
        value(this: OffscreenCanvas, ...args: unknown[]) {
          if (asyncEpoch && asyncEpoch.isActive && !asyncEpoch.isActive()) {
            return new _Promise<Blob>(() => {});
          }
          const ownerEpoch = asyncEpoch ? asyncEpoch.getEpoch() : 0;
          const p = _ReflectApply(origConvertToBlob, this, args) as Promise<Blob>;
          const tracked = safePromiseThen(p, (b: Blob) => {
            if (!isAsyncEpochCurrent(ownerEpoch)) return undefined as unknown as Blob;
            if (b && typeof b === "object") _ReflectApply(_WeakSetAdd, blobRasterSafe, [b]);
            return b;
          }) as Promise<Blob>;
          return gateEpochPromise(tracked, ownerEpoch);
        },
      });
    }
  }
  const assertSourceAreaWithinLimit = (
    source: unknown,
    label: string,
    preReadDims?: [number, number] | null,
  ): [number, number] | null => {
    // SVGImageElement does not expose naturalWidth/naturalHeight and can rasterize arbitrary oversized SVGs even
    // when its own width/height attributes are omitted (0x0), so reject SVGImageElement sources fail-closed.
    if (isNativeSvgImage(source)) {
      throw new _RangeError(`${label} does not allow SVGImageElement sources.`);
    }
    const srcDims = preReadDims !== undefined ? preReadDims : readBitmapSourceDims(source);
    if (!srcDims) return null;
    if (srcDims[0] * srcDims[1] > maxSourcePixels || srcDims[0] > maxDim * 4 || srcDims[1] > maxDim * 4) {
      throw new _RangeError(
        `${label} source (${srcDims[0]}x${srcDims[1]}) exceeds maximum rasterization area.`,
      );
    }
    return srcDims;
  };

  const origImgSrcGetForDraw =
    typeof HTMLImageElement !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(HTMLImageElement.prototype, "src")?.get
      : undefined;
  const origImgCurrentSrcGetForDraw =
    typeof HTMLImageElement !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(HTMLImageElement.prototype, "currentSrc")?.get
      : undefined;
  const isSvgImageSourceForDraw = (source: unknown): boolean => {
    if (!source || typeof source !== "object" || !origImgNatWidthGet) return false;
    try {
      _ReflectApply(origImgNatWidthGet, source, []);
    } catch {
      return false;
    }
    const urls: string[] = [];
    if (origImgCurrentSrcGetForDraw) {
      try {
        const u = _ReflectApply(origImgCurrentSrcGetForDraw, source, []);
        if (typeof u === "string" && u) pushArr(urls, u);
      } catch {
        /* ignore */
      }
    }
    if (origImgSrcGetForDraw) {
      try {
        const u = _ReflectApply(origImgSrcGetForDraw, source, []);
        if (typeof u === "string" && u) pushArr(urls, u);
      } catch {
        /* ignore */
      }
    }
    for (let i = 0; i < urls.length; i++) {
      const trimmed = stripWhatwgUrlControls(urls[i]);
      const lower = _ReflectApply(_StringToLowerCase, trimmed, []) as string;
      if (_ReflectApply(_StringStartsWith, lower, ["data:"]) as boolean) {
        const hashIdx = _ReflectApply(_StringIndexOf, lower, ["#"]) as number;
        const beforeHash = hashIdx >= 0 ? (_ReflectApply(_StringSlice, lower, [5, hashIdx]) as string) : (_ReflectApply(_StringSlice, lower, [5]) as string);
        const commaIdx = _ReflectApply(_StringIndexOf, beforeHash, [","]) as number;
        const meta = commaIdx >= 0 ? (_ReflectApply(_StringSlice, beforeHash, [0, commaIdx]) as string) : beforeHash;
        const semiIdx = _ReflectApply(_StringIndexOf, meta, [";"]) as number;
        const rawEssence = semiIdx >= 0 ? (_ReflectApply(_StringSlice, meta, [0, semiIdx]) as string) : meta;
        const essence = _ReflectApply(_StringTrim, rawEssence, []) as string;
        if (isXmlMimeType(essence)) return true;
        continue;
      }
      if (_ReflectApply(_StringStartsWith, lower, ["blob:"]) as boolean) {
        const hashIdx = _ReflectApply(_StringIndexOf, trimmed, ["#"]) as number;
        const lookupUrl = hashIdx >= 0 ? (_ReflectApply(_StringSlice, trimmed, [0, hashIdx]) as string) : trimmed;
        const ref = _ReflectApply(_MapGet, blobUrlMap, [lookupUrl]) as WeakRef<Blob> | undefined;
        const blob = ref ? (_WeakRefDeref ? (_ReflectApply(_WeakRefDeref, ref, []) as Blob | undefined) : ref.deref()) : undefined;
        if (blob) {
          const rawMime = _blobTypeGet ? _ReflectApply(_blobTypeGet, blob, []) : "";
          const mime = _ReflectApply(_StringToLowerCase, _String(rawMime ?? ""), []) as string;
          if (!mime || isXmlMimeType(mime)) return true;
          continue;
        }
        const backing = _ReflectApply(_WeakMapGet, imgBackingBlob, [source]) as
          | { url: string; ref: WeakRef<Blob>; isSvg: boolean }
          | undefined;
        if (backing && backing.url === lookupUrl) {
          if (backing.isSvg) return true;
          continue;
        }
        const srcsetMap = _ReflectApply(_WeakMapGet, imgSrcsetBlobs, [source]) as
          | Map<string, { ref: WeakRef<Blob>; isSvg: boolean }>
          | undefined;
        if (srcsetMap) {
          const srcsetEntry = _ReflectApply(_MapGet, srcsetMap, [lookupUrl]) as
            | { ref: WeakRef<Blob>; isSvg: boolean }
            | undefined;
          if (srcsetEntry) {
            if (srcsetEntry.isSvg) return true;
            continue;
          }
        }
        // Fail closed on revoked/GC'd/untracked `blob:` URLs (e.g. after `URL.revokeObjectURL()` or
        // `<picture>`/`srcset` loads) so revoking an SVG Blob URL cannot disable SVG scale guards.
        return true;
      }
      if ((_ReflectApply(_StringIndexOf, lower, [".svg"]) as number) >= 0) {
        return true;
      }
    }
    return false;
  };

  const capContextDrawImage = (proto: object | undefined) => {
    if (!proto) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, "drawImage");
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    const orig = desc.value as (...args: unknown[]) => unknown;
    const origGetTransform = _ObjectGetOwnPropertyDescriptor(proto, "getTransform")?.value as
      | ((this: unknown) => { a?: number; b?: number; c?: number; d?: number })
      | undefined;
    _ObjectDefineProperty(proto, "drawImage", {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value(this: unknown, ...args: unknown[]) {
        // Coerce numeric coordinate arguments BEFORE reading/validating source dimensions so
        // valueOf()/toString() hooks cannot mutate the source backing store after the limit check.
        const coerced: unknown[] = [];
        if (args.length >= 1) {
          pushArr(coerced, args[0]);
          for (let i = 1; i < args.length; i++) {
            pushArr(coerced, _Number(args[i]));
          }
          const srcDims = assertSourceAreaWithinLimit(args[0], "drawImage");
          if (srcDims && isSvgImageSourceForDraw(args[0])) {
            let effSw = srcDims[0];
            let effSh = srcDims[1];
            let effDw = srcDims[0];
            let effDh = srcDims[1];
            if (coerced.length >= 9) {
              effSw = _MathAbs(coerced[3] as number);
              effSh = _MathAbs(coerced[4] as number);
              effDw = _MathAbs(coerced[7] as number);
              effDh = _MathAbs(coerced[8] as number);
            } else if (coerced.length >= 5) {
              effDw = _MathAbs(coerced[3] as number);
              effDh = _MathAbs(coerced[4] as number);
            }
            let ctmScaleX = 1;
            let ctmScaleY = 1;
            if (typeof origGetTransform === "function") {
              try {
                const m = _ReflectApply(origGetTransform, this, []) as
                  | { a?: number; b?: number; c?: number; d?: number }
                  | undefined;
                if (m && typeof m === "object") {
                  const ma = _Number(m.a ?? 1);
                  const mb = _Number(m.b ?? 0);
                  const mc = _Number(m.c ?? 0);
                  const md = _Number(m.d ?? 1);
                  const sx = _MathSqrt(ma * ma + mb * mb);
                  const sy = _MathSqrt(mc * mc + md * md);
                  if (_isFinite(sx) && sx > 1) ctmScaleX = sx;
                  if (_isFinite(sy) && sy > 1) ctmScaleY = sy;
                }
              } catch {
                /* ignore non-canvas receiver */
              }
            }
            const scaleX = effSw > 0 ? (effDw / effSw) * ctmScaleX : 0;
            const scaleY = effSh > 0 ? (effDh / effSh) * ctmScaleY : 0;
            if (
              !_isFinite(scaleX) ||
              !_isFinite(scaleY) ||
              scaleX > MAX_SVG_TRANSFORM_SCALE ||
              scaleY > MAX_SVG_TRANSFORM_SCALE
            ) {
              throw new _RangeError(
                `drawImage SVG magnification scale exceeds safety limit (${MAX_SVG_TRANSFORM_SCALE}).`,
              );
            }
          }
        }
        return _ReflectApply(orig, this, coerced);
      },
    });
  };
  const imageBitmapBpp = new _WeakMap<object, number>();
  const readSourceColorBpp = (source: unknown): number => {
    if (!source || typeof source !== "object") return 4;
    const canvasInfo = _ReflectApply(_WeakMapGet, canvasContextInfo, [source]) as CanvasBackingInfo | undefined;
    if (canvasInfo) return canvasInfo.colorBpp;
    const bmBpp = _ReflectApply(_WeakMapGet, imageBitmapBpp, [source]) as number | undefined;
    if (bmBpp !== undefined) return bmBpp;
    const idBpp = readImageDataColorBpp(source, 4);
    if (idBpp !== null) return idBpp;
    return 4;
  };

  const capContextCreatePattern = (proto: object | undefined) => {
    if (!proto) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, "createPattern");
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    const orig = desc.value as (...args: unknown[]) => unknown;
    _ObjectDefineProperty(proto, "createPattern", {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value(this: unknown, ...args: unknown[]) {
        // Coerce WebIDL `[LegacyNullToEmptyString] DOMString repetition` BEFORE inspecting source
        // dimensions and reserving budget so `repetition.toString()` cannot resize a 1x1 canvas
        // to 4096x4096 after `graphicsBudget.reserve()` has already committed 4 bytes.
        const coercedArgs: unknown[] = [];
        if (args.length >= 1) pushArr(coercedArgs, args[0]);
        if (args.length >= 2) {
          const rep = args[1] === null ? "" : _String(args[1]);
          pushArr(coercedArgs, rep);
        }
        const srcDims = coercedArgs.length >= 1 ? assertSourceAreaWithinLimit(coercedArgs[0], "createPattern") : null;
        if (coercedArgs.length >= 1 && isSvgImageSourceForDraw(coercedArgs[0])) {
          throw new _RangeError("createPattern does not allow SVG image sources in this sandbox.");
        }
        const bpp = coercedArgs.length >= 1 ? readSourceColorBpp(coercedArgs[0]) : 4;
        const bytes = srcDims ? srcDims[0] * srcDims[1] * bpp : 0;
        const rollback = graphicsBudget.reserve(bytes, "createPattern");
        try {
          const pattern = _ReflectApply(orig, this, coercedArgs);
          if (pattern && typeof pattern === "object") {
            graphicsBudget.commit(pattern, bytes, rollback);
          } else {
            rollback();
          }
          return pattern;
        } catch (err) {
          rollback();
          throw err;
        }
      },
    });
  };
  if (typeof CanvasRenderingContext2D !== "undefined") {
    capContextDrawImage(CanvasRenderingContext2D.prototype);
    capContextCreatePattern(CanvasRenderingContext2D.prototype);
  }
  if (typeof OffscreenCanvasRenderingContext2D !== "undefined") {
    capContextDrawImage(OffscreenCanvasRenderingContext2D.prototype);
    capContextCreatePattern(OffscreenCanvasRenderingContext2D.prototype);
  }

  if (typeof ImageBitmapRenderingContext !== "undefined") {
    const tfDesc = _ObjectGetOwnPropertyDescriptor(ImageBitmapRenderingContext.prototype, "transferFromImageBitmap");
    if (tfDesc && typeof tfDesc.value === "function" && tfDesc.configurable !== false) {
      const origTransferFrom = tfDesc.value as (bitmap: ImageBitmap | null) => void;
      _ObjectDefineProperty(ImageBitmapRenderingContext.prototype, "transferFromImageBitmap", {
        configurable: false,
        writable: false,
        enumerable: tfDesc.enumerable ?? true,
        value(this: ImageBitmapRenderingContext, bitmap: ImageBitmap | null) {
          if (bitmap === null || bitmap === undefined) {
            const res = _ReflectApply(origTransferFrom, this, [bitmap]);
            graphicsBudget.releaseObject(this);
            return res;
          }
          const dims = readDimPair(bitmap, origImageBitmapWidthGet, origImageBitmapHeightGet);
          if (!dims) {
            return _ReflectApply(origTransferFrom, this, [bitmap]);
          }
          const bpp = readSourceColorBpp(bitmap);
          const bytes = dims[0] * dims[1] * bpp;
          const prevCtxBytes = graphicsBudget.objectBytes(this);
          const srcTrackedBytes = graphicsBudget.objectBytes(bitmap as object);
          const extra = _MathMax(0, bytes - prevCtxBytes - srcTrackedBytes);
          const extraRollback = graphicsBudget.reserve(extra, "ImageBitmapRenderingContext.transferFromImageBitmap");
          try {
            const res = _ReflectApply(origTransferFrom, this, [bitmap]);
            extraRollback();
            graphicsBudget.releaseObject(bitmap as object);
            const update = graphicsBudget.prepareObjectUpdate(this, bytes, "ImageBitmapRenderingContext.transferFromImageBitmap");
            update.commit();
            return res;
          } catch (err) {
            extraRollback();
            throw err;
          }
        },
      });
    }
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
          const bpp = readSourceColorBpp(this);
          const bytes = _isFinite(w) && _isFinite(h) && w > 0 && h > 0 ? w * h * bpp : 0;
          const rollback = graphicsBudget.reserve(bytes, "transferToImageBitmap");
          let bm: ImageBitmap | undefined;
          try {
            bm = _ReflectApply(origTransfer, this, []) as ImageBitmap;
            if (bm && typeof bm === "object") _ReflectApply(_WeakMapSet, imageBitmapBpp, [bm, bpp]);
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

  const sealPlatformObject = (obj: object | null | undefined) => {
    if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return;
    const keys = _ReflectOwnKeys(obj);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const desc = _ObjectGetOwnPropertyDescriptor(obj, key);
      if (!desc || desc.configurable === false) continue;
      try {
        if ("get" in desc || "set" in desc) {
          _ObjectDefineProperty(obj, key, {
            configurable: false,
            enumerable: desc.enumerable ?? false,
            get: desc.get,
            set: desc.set,
          });
        } else {
          _ObjectDefineProperty(obj, key, {
            configurable: false,
            writable: false,
            enumerable: desc.enumerable ?? false,
            value: desc.value,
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

  let origImageBitmapClose: (() => void) | undefined;
  if (typeof ImageBitmap !== "undefined") {
    const closeDesc = _ObjectGetOwnPropertyDescriptor(ImageBitmap.prototype, "close");
    if (closeDesc && typeof closeDesc.value === "function" && closeDesc.configurable !== false) {
      const origClose = closeDesc.value as () => void;
      origImageBitmapClose = origClose;
      _ObjectDefineProperty(ImageBitmap.prototype, "close", {
        configurable: false,
        writable: false,
        enumerable: closeDesc.enumerable ?? true,
        value(this: ImageBitmap) {
          const res = _ReflectApply(origClose, this, []);
          graphicsBudget.releaseObject(this);
          return res;
        },
      });
    }
    // Seal ImageBitmap and ImageBitmap.prototype so untrusted code cannot define
    // `ImageBitmap.prototype.then` to intercept createImageBitmap() Promise resolution,
    // steal live bitmaps, roll back budget accounting, or execute in a stale epoch.
    sealPlatformObject(ImageBitmap.prototype);
    sealPlatformObject(ImageBitmap);
  }
  const closeBitmapSafe = (bm: ImageBitmap): void => {
    try {
      graphicsBudget.releaseObject(bm);
      if (origImageBitmapClose) _ReflectApply(origImageBitmapClose, bm, []);
      else bm.close();
    } catch {
      /* ignore */
    }
  };

  const origCreateImageBitmap = typeof createImageBitmap === "function" ? createImageBitmap : undefined;
  if (origCreateImageBitmap) {
    const sanitizeBitmapOptions = (
      rawOpts: unknown,
      srcDims: [number, number] | null,
      allowSwapOrientation = false,
    ): ImageBitmapOptions | undefined => {
      if (!isWebIdlObject(rawOpts)) return rawOpts as undefined;
      const optsObj = rawOpts as Record<string, unknown>;
      const clean = _ObjectCreate(null) as Record<string, unknown>;
      // Read each WebIDL enum property once and coerce to primitive string immediately so
      // hostile `toString()` / getter hooks cannot mutate the source image during native WebIDL
      // conversion after `sanitizeBitmapOptions()` and `estimateOutputBytes()` have completed.
      const rawOrientation = optsObj.imageOrientation;
      if (rawOrientation !== undefined) clean.imageOrientation = _String(rawOrientation);
      const rawPremultiply = optsObj.premultiplyAlpha;
      if (rawPremultiply !== undefined) clean.premultiplyAlpha = _String(rawPremultiply);
      const rawColorSpace = optsObj.colorSpaceConversion;
      if (rawColorSpace !== undefined) clean.colorSpaceConversion = _String(rawColorSpace);
      const rawQuality = optsObj.resizeQuality;
      if (rawQuality !== undefined) clean.resizeQuality = _String(rawQuality);
      const rawW = optsObj.resizeWidth;
      const rawH = optsObj.resizeHeight;
      const hasW = rawW !== undefined;
      const hasH = rawH !== undefined;
      let resizeW = hasW ? capDimValue(rawW, 1) : undefined;
      let resizeH = hasH ? capDimValue(rawH, 1) : undefined;
      if (srcDims && hasW !== hasH) {
        const [srcW, srcH] = srcDims;
        if (resizeW !== undefined) {
          const estHNormal = (resizeW * srcH) / srcW;
          const estHSwapped = allowSwapOrientation ? (resizeW * srcW) / srcH : 0;
          if (estHNormal > maxDim) {
            const useSwapped = allowSwapOrientation && estHSwapped > estHNormal;
            if (useSwapped) {
              // Orientation is ambiguous: cap width for worst-case orientation while keeping the
              // resize 1-dimensional so neither normal nor swapped decoding distorts the aspect ratio.
              resizeW = capDim((maxDim * srcH) / srcW, 1);
            } else {
              resizeH = maxDim;
              resizeW = capDim((maxDim * srcW) / srcH, 1);
            }
          } else if (estHSwapped > maxDim) {
            // Ambiguous orientation: keep 1-dimensional resizeWidth capped so swapped height <= maxDim.
            resizeW = capDim((maxDim * srcH) / srcW, 1);
          }
        } else if (resizeH !== undefined) {
          const estWNormal = (resizeH * srcW) / srcH;
          const estWSwapped = allowSwapOrientation ? (resizeH * srcH) / srcW : 0;
          if (estWNormal > maxDim) {
            const useSwapped = allowSwapOrientation && estWSwapped > estWNormal;
            if (useSwapped) {
              resizeH = capDim((maxDim * srcW) / srcH, 1);
            } else {
              resizeW = maxDim;
              resizeH = capDim((maxDim * srcH) / srcW, 1);
            }
          } else if (estWSwapped > maxDim) {
            resizeH = capDim((maxDim * srcW) / srcH, 1);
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

    const estimateOutputBytes = (
      srcDims: [number, number] | null,
      bitmapOptions?: ImageBitmapOptions,
      allowSwapOrientation = false,
      bpp = 4,
    ): number => {
      const rw = bitmapOptions?.resizeWidth;
      const rh = bitmapOptions?.resizeHeight;
      let w = rw ?? srcDims?.[0] ?? 0;
      let h = rh ?? srcDims?.[1] ?? 0;
      if (rw !== undefined && rh === undefined && srcDims) {
        const hNormal = _MathMin(maxDim, _MathMax(1, _MathFloor((rw * srcDims[1]) / srcDims[0])));
        const hSwapped = allowSwapOrientation
          ? _MathMin(maxDim, _MathMax(1, _MathFloor((rw * srcDims[0]) / srcDims[1])))
          : 0;
        h = _MathMax(hNormal, hSwapped);
      } else if (rh !== undefined && rw === undefined && srcDims) {
        const wNormal = _MathMin(maxDim, _MathMax(1, _MathFloor((rh * srcDims[0]) / srcDims[1])));
        const wSwapped = allowSwapOrientation
          ? _MathMin(maxDim, _MathMax(1, _MathFloor((rh * srcDims[1]) / srcDims[0])))
          : 0;
        w = _MathMax(wNormal, wSwapped);
      }
      return w > 0 && h > 0 ? _MathMin(w, maxDim) * _MathMin(h, maxDim) * bpp : 0;
    };

    const runBudgetedBitmap = (callArgs: unknown[], estBytes: number, ownerEpoch: number, bpp = 4): Promise<ImageBitmap> => {
      if (asyncEpoch && !isAsyncEpochCurrent(ownerEpoch)) {
        return new _Promise<ImageBitmap>(() => {});
      }
      const rollback = graphicsBudget.reserve(estBytes, "createImageBitmap");
      let promise: Promise<ImageBitmap>;
      try {
        promise = _ReflectApply(origCreateImageBitmap, globalThis, callArgs) as Promise<ImageBitmap>;
      } catch (err) {
        rollback();
        throw err;
      }
      const tracked = safePromiseThen(
        promise,
        (bm: ImageBitmap) => {
          rollback();
          if (!isAsyncEpochCurrent(ownerEpoch)) {
            closeBitmapSafe(bm);
            return undefined as unknown as ImageBitmap;
          }
          const actualDims = readDimPair(bm, origImageBitmapWidthGet, origImageBitmapHeightGet);
          if (actualDims && (actualDims[0] > maxDim || actualDims[1] > maxDim)) {
            closeBitmapSafe(bm);
            throw new _RangeError(
              `createImageBitmap output dimensions (${actualDims[0]}x${actualDims[1]}) exceed maximum ${maxDim}.`,
            );
          }
          const actualBytes = actualDims ? actualDims[0] * actualDims[1] * bpp : estBytes;
          try {
            const actualRollback = graphicsBudget.reserve(actualBytes, "createImageBitmap");
            if (bm && typeof bm === "object") _ReflectApply(_WeakMapSet, imageBitmapBpp, [bm, bpp]);
            graphicsBudget.commit(bm, actualBytes, actualRollback);
          } catch (err) {
            closeBitmapSafe(bm);
            throw err;
          }
          return bm;
        },
        (err: unknown) => {
          rollback();
          throw err;
        },
      ) as Promise<ImageBitmap>;
      return gateEpochPromise(tracked, ownerEpoch, (bm) => {
        closeBitmapSafe(bm);
      });
    };

    const isNativeBlob = (value: unknown): value is Blob => {
      if (!_blobSizeGet || !_blobArrayBuffer || !value || typeof value !== "object") return false;
      try {
        _ReflectApply(_blobSizeGet, value, []);
        return true;
      } catch {
        return false;
      }
    };

    const makeSafeBlob = (bytes: Uint8Array, mimeType: string): Blob => {
      const seq = _ObjectCreate(null) as Record<PropertyKey, unknown>;
      seq[_SymbolIterator] = function () {
        let done = false;
        const iter = _ObjectCreate(null) as { next: () => { value: Uint8Array | undefined; done: boolean } };
        iter.next = () => {
          const res = _ObjectCreate(null) as { value: Uint8Array | undefined; done: boolean };
          if (!done) {
            done = true;
            res.value = bytes;
            res.done = false;
          } else {
            res.value = undefined;
            res.done = true;
          }
          return res;
        };
        return iter;
      };
      const bag = _ObjectCreate(null) as BlobPropertyBag;
      if (mimeType) bag.type = mimeType;
      return new _Blob!(seq as unknown as BlobPart[], bag);
    };

    // Snapshot raw ImageBitmapOptions properties synchronously in WebIDL order (reading each
    // property exactly once) so user getters cannot mutate or observe re-evaluation.
    const snapshotRawBitmapOptions = (rawOpts: unknown): unknown => {
      if (!isWebIdlObject(rawOpts)) return rawOpts;
      const optsObj = rawOpts as Record<string, unknown>;
      const snap = _ObjectCreate(null) as Record<string, unknown>;
      const rawOrientation = optsObj.imageOrientation;
      if (rawOrientation !== undefined) snap.imageOrientation = _String(rawOrientation);
      const rawPremultiply = optsObj.premultiplyAlpha;
      if (rawPremultiply !== undefined) snap.premultiplyAlpha = _String(rawPremultiply);
      const rawColorSpace = optsObj.colorSpaceConversion;
      if (rawColorSpace !== undefined) snap.colorSpaceConversion = _String(rawColorSpace);
      const rawQuality = optsObj.resizeQuality;
      if (rawQuality !== undefined) snap.resizeQuality = _String(rawQuality);
      const rawW = optsObj.resizeWidth;
      if (rawW !== undefined) snap.resizeWidth = _Number(rawW);
      const rawH = optsObj.resizeHeight;
      if (rawH !== undefined) snap.resizeHeight = _Number(rawH);
      return snap;
    };

    const createImageBitmapFromBlob = (blob: Blob, args: unknown[], ownerEpoch: number): Promise<ImageBitmap> => {
      if (asyncEpoch && !isAsyncEpochCurrent(ownerEpoch)) {
        return new _Promise<ImageBitmap>(() => {});
      }
      if (!_Blob || !_blobSizeGet || !_blobArrayBuffer) {
        return gateEpochPromise(
          _PromiseReject(new _RangeError("createImageBitmap Blob inspection is unavailable.")),
          ownerEpoch,
        );
      }
      const blobSize = _Number(_ReflectApply(_blobSizeGet, blob, []));
      if (!_isFinite(blobSize) || blobSize < 4 || blobSize > MAX_IMAGE_BLOB_BYTES) {
        return gateEpochPromise(
          _PromiseReject(
            new _RangeError(`createImageBitmap Blob exceeds maximum input size (${MAX_IMAGE_BLOB_BYTES} bytes).`),
          ),
          ownerEpoch,
        );
      }
      const mimeType = _blobTypeGet ? _String(_ReflectApply(_blobTypeGet, blob, [])) : "";
      const isCrop = args.length >= 5;
      let sx = 0;
      let sy = 0;
      let sw = 0;
      let sh = 0;
      let cropDims: [number, number] | null = null;
      let hasOpts = false;
      let rawOptsSnap: unknown = undefined;
      let cropCleanOpts: ImageBitmapOptions | undefined;
      try {
        if (isCrop) {
          sx = _Number(args[1]);
          sy = _Number(args[2]);
          sw = clampSignedSpan(args[3]);
          sh = clampSignedSpan(args[4]);
          cropDims = _isFinite(sw) && _isFinite(sh) && sw !== 0 && sh !== 0 ? [_MathAbs(sw), _MathAbs(sh)] : null;
          if (args.length >= 6 && args[5] !== undefined) {
            hasOpts = true;
            cropCleanOpts = sanitizeBitmapOptions(args[5], cropDims);
          }
        } else if (args.length === 2 && args[1] !== undefined) {
          hasOpts = true;
          rawOptsSnap = snapshotRawBitmapOptions(args[1]);
        }
      } catch (err) {
        return gateEpochPromise(_PromiseReject(err), ownerEpoch);
      }
      const bytesP = readBoundedBlobForInspect(blob, MAX_IMAGE_BLOB_BYTES, "createImageBitmap");
      const chained = safePromiseThen(bytesP, (bytes: Uint8Array) => {
        if (!isAsyncEpochCurrent(ownerEpoch)) {
          return new _Promise<ImageBitmap>(() => {});
        }
        const inspected = inspectEncodedImageDimensions(bytes, MAX_IMAGE_BLOB_BYTES);
        if (!inspected.ok) {
          throw new _RangeError(`createImageBitmap Blob rejected: ${inspected.reason}.`);
        }
        const srcDims: [number, number] = [inspected.width, inspected.height];
        assertSourceAreaWithinLimit(blob, "createImageBitmap", srcDims);
        const immutableBlob = makeSafeBlob(bytes, mimeType);
        if (isCrop) {
          const callArgs = hasOpts
            ? [immutableBlob, sx, sy, sw, sh, cropCleanOpts]
            : [immutableBlob, sx, sy, sw, sh];
          return runBudgetedBitmap(callArgs, estimateOutputBytes(cropDims, cropCleanOpts), ownerEpoch);
        }
        // In Chromium (WHATWG HTML PR #7318 / Blink `ImageBitmap::ParseOptions`),
        // `imageOrientation: "none"` is a deprecated alias for `"from-image"` and still
        // applies EXIF / AVIF `irot` / `tkhd` 90°/270° rotation (it only skips flipY).
        // Every valid WebIDL `ImageOrientation` value respects image orientation.
        const effectiveSrcDims: [number, number] =
          inspected.swappedOrientation && !inspected.maybeRotated
            ? [inspected.height, inspected.width]
            : srcDims;
        const allowSwapOrientation = Boolean(inspected.maybeRotated);
        // When `inspected.aspectUncertain` is true (e.g. GIF sub-frames larger than logical screen,
        // multi-entry ICO, multi-box WebP/JPEG/AVIF, or AVIF `clap` crop), `[width, height]` is only
        // a worst-case bounding box rather than the exact decoded aspect ratio; pass `null` to
        // `sanitizeBitmapOptions` so single-axis resizes fail closed and require both axes.
        const cleanOpts = hasOpts
          ? sanitizeBitmapOptions(rawOptsSnap, inspected.aspectUncertain ? null : effectiveSrcDims, allowSwapOrientation)
          : undefined;
        const hasResize = cleanOpts?.resizeWidth !== undefined || cleanOpts?.resizeHeight !== undefined;
        if ((srcDims[0] > maxDim || srcDims[1] > maxDim) && !hasResize) {
          throw new _RangeError(`createImageBitmap source must not exceed ${maxDim}.`);
        }
        const callArgs = hasOpts ? [immutableBlob, cleanOpts] : [immutableBlob];
        return runBudgetedBitmap(
          callArgs,
          estimateOutputBytes(effectiveSrcDims, cleanOpts, allowSwapOrientation),
          ownerEpoch,
        );
      }) as Promise<ImageBitmap>;
      return gateEpochPromise(chained, ownerEpoch, (bm) => {
        closeBitmapSafe(bm);
      });
    };

    const assertSafeSvgBitmapScale = (
      image: unknown,
      srcDims: [number, number] | null,
      cropDims: [number, number] | null,
      cleanOpts: ImageBitmapOptions | undefined,
    ): void => {
      if (!isSvgImageSourceForDraw(image)) return;
      const reqW = typeof cleanOpts?.resizeWidth === "number" ? cleanOpts.resizeWidth : undefined;
      const reqH = typeof cleanOpts?.resizeHeight === "number" ? cleanOpts.resizeHeight : undefined;
      if (reqW === undefined && reqH === undefined) return;
      const baseW = cropDims ? cropDims[0] : srcDims?.[0];
      const baseH = cropDims ? cropDims[1] : srcDims?.[1];
      if (!baseW || !baseH || baseW <= 0 || baseH <= 0) {
        throw new _RangeError(
          `createImageBitmap SVG magnification scale exceeds safety limit (${MAX_SVG_TRANSFORM_SCALE}).`,
        );
      }
      let outW = baseW;
      let outH = baseH;
      if (reqW !== undefined && reqH !== undefined) {
        outW = reqW;
        outH = reqH;
      } else if (reqW !== undefined) {
        outW = reqW;
        outH = (reqW * baseH) / baseW;
      } else if (reqH !== undefined) {
        outH = reqH;
        outW = (reqH * baseW) / baseH;
      }
      const scaleX = outW / baseW;
      const scaleY = outH / baseH;
      if (
        !_isFinite(scaleX) ||
        !_isFinite(scaleY) ||
        scaleX > MAX_SVG_TRANSFORM_SCALE ||
        scaleY > MAX_SVG_TRANSFORM_SCALE
      ) {
        throw new _RangeError(
          `createImageBitmap SVG magnification scale exceeds safety limit (${MAX_SVG_TRANSFORM_SCALE}).`,
        );
      }
    };

    const cappedCreateImageBitmap = function (this: unknown, ...args: unknown[]) {
      if (asyncEpoch && asyncEpoch.isActive && !asyncEpoch.isActive()) {
        return new _Promise<ImageBitmap>(() => {});
      }
      const ownerEpoch = asyncEpoch ? asyncEpoch.getEpoch() : 0;
      if (args.length >= 1 && isNativeBlob(args[0])) {
        return createImageBitmapFromBlob(args[0], args, ownerEpoch);
      }
      if (args.length >= 5) {
        const image = args[0];
        // Coerce crop coordinates and snapshot options BEFORE reading/validating source dimensions
        // so user getters/`valueOf()` cannot mutate `image` after `assertSourceAreaWithinLimit()`.
        const sx = _Number(args[1]);
        const sy = _Number(args[2]);
        const sw = clampSignedSpan(args[3]);
        const sh = clampSignedSpan(args[4]);
        const cropDims: [number, number] | null =
          _isFinite(sw) && _isFinite(sh) && sw !== 0 && sh !== 0 ? [_MathAbs(sw), _MathAbs(sh)] : null;
        const rawOptsSnap = args.length >= 6 && args[5] !== undefined ? snapshotRawBitmapOptions(args[5]) : undefined;
        const srcDims = assertSourceAreaWithinLimit(image, "createImageBitmap");
        const srcBpp = readSourceColorBpp(image);
        if (args.length >= 6 && args[5] !== undefined) {
          const cleanOpts = sanitizeBitmapOptions(rawOptsSnap, cropDims);
          assertSafeSvgBitmapScale(image, srcDims, cropDims, cleanOpts);
          return runBudgetedBitmap(
            [image, sx, sy, sw, sh, cleanOpts],
            estimateOutputBytes(cropDims, cleanOpts, false, srcBpp),
            ownerEpoch,
            srcBpp,
          );
        }
        return runBudgetedBitmap(
          [image, sx, sy, sw, sh],
          estimateOutputBytes(cropDims, undefined, false, srcBpp),
          ownerEpoch,
          srcBpp,
        );
      }
      if (args.length === 2 && args[1] !== undefined) {
        const image = args[0];
        // Snapshot and coerce `args[1]` (evaluating all option getters and enum `toString()` once)
        // BEFORE reading `srcDims` so an option getter cannot shrink a canvas after `srcDims` was
        // captured and trigger an unbounded single-axis aspect-ratio resize in native Chromium.
        const rawOptsSnap = snapshotRawBitmapOptions(args[1]);
        const srcDims = readBitmapSourceDims(image);
        assertSourceAreaWithinLimit(image, "createImageBitmap", srcDims);
        const srcBpp = readSourceColorBpp(image);
        const bitmapOptions = sanitizeBitmapOptions(rawOptsSnap, srcDims);
        assertSafeSvgBitmapScale(image, srcDims, null, bitmapOptions);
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
        return runBudgetedBitmap(
          [image, bitmapOptions],
          estimateOutputBytes(srcDims, bitmapOptions, false, srcBpp),
          ownerEpoch,
          srcBpp,
        );
      }
      if (args.length === 1 || (args.length === 2 && args[1] === undefined)) {
        const image = args[0];
        const srcDims = readBitmapSourceDims(image);
        assertSourceAreaWithinLimit(image, "createImageBitmap", srcDims);
        const srcBpp = readSourceColorBpp(image);
        if (srcDims) {
          if (srcDims[0] > maxDim || srcDims[1] > maxDim) {
            throw new _RangeError(`createImageBitmap source must not exceed ${maxDim}.`);
          }
        } else if (image && typeof image === "object") {
          throw new _RangeError(
            "createImageBitmap requires explicit resizeWidth and resizeHeight when source dimensions are unavailable.",
          );
        }
        return runBudgetedBitmap(args, estimateOutputBytes(srcDims, undefined, false, srcBpp), ownerEpoch, srcBpp);
      }
      return gateEpochPromise(_ReflectApply(origCreateImageBitmap, this, args) as Promise<ImageBitmap>, ownerEpoch);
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

  // --- structuredClone & postMessage graphics-surface cloning/transfer guards ---
  // Cloning or transferring an ImageBitmap, OffscreenCanvas, or ImageData via structuredClone,
  // MessagePort.prototype.postMessage, or window.postMessage mints a brand-new native object
  // outside graphicsBudget's WeakMap so closing the original would zero liveBytes while retaining
  // untracked multi-GiB GPU/Skia memory.
  const origStructuredClone =
    typeof (globalThis as { structuredClone?: unknown }).structuredClone === "function"
      ? ((globalThis as unknown as { structuredClone: (value: unknown, options?: { transfer?: unknown[] }) => unknown }).structuredClone)
      : undefined;
  const MAX_CLONE_TRANSFER_ITEMS = 1024;
  const MAX_CLONE_SCAN_NODES = 100_000;
  const origReadableStreamLockedGet =
    typeof ReadableStream !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(ReadableStream.prototype, "locked")?.get
      : undefined;
  const origWritableStreamLockedGet =
    typeof WritableStream !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(WritableStream.prototype, "locked")?.get
      : undefined;
  const origTransformStreamReadableGet =
    typeof TransformStream !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(TransformStream.prototype, "readable")?.get
      : undefined;
  const isNativeImageBitmap = (v: unknown): boolean => hasNativeGetter(v, origImageBitmapWidthGet);
  const isNativeOffscreenCanvas = (v: unknown): boolean => hasNativeGetter(v, origOffscreenWidthGet);
  const isNativeImageData = (v: unknown): boolean => hasNativeGetter(v, origImageDataWidthGet);
  const isNativeTransferableStream = (v: unknown): boolean =>
    hasNativeGetter(v, origReadableStreamLockedGet) ||
    hasNativeGetter(v, origWritableStreamLockedGet) ||
    hasNativeGetter(v, origTransformStreamReadableGet);
  const isBlockedGraphicsCloneSurface = (v: unknown): boolean =>
    isNativeImageBitmap(v) || isNativeOffscreenCanvas(v) || isNativeImageData(v);
  // Transferring a Web Stream (`ReadableStream` / `WritableStream` / `TransformStream`) via
  // `structuredClone` or `postMessage` creates a C++-internal `MessageChannel` pipe that bypasses
  // JS `MessagePort.prototype.postMessage` guards and clones `ImageBitmap`/`ImageData` chunks
  // outside `graphicsBudget`.
  const isBlockedTransferItem = (v: unknown): boolean =>
    isBlockedGraphicsCloneSurface(v) || isNativeTransferableStream(v) || isProtectedWorkletPort(v);

  const releaseClonedGraphicsSurface = (v: unknown): void => {
    if (isNativeImageBitmap(v) && origImageBitmapClose) {
      try {
        _ReflectApply(origImageBitmapClose, v, []);
      } catch {
        /* ignore */
      }
    } else if (isNativeOffscreenCanvas(v)) {
      try {
        if (origOffscreenWidthSet) _ReflectApply(origOffscreenWidthSet, v, [0]);
        if (origOffscreenHeightSet) _ReflectApply(origOffscreenHeightSet, v, [0]);
      } catch {
        /* ignore */
      }
    }
  };

  const sealSafeArray = <T>(items: T[]): T[] => {
    const count = items.length;
    _ObjectDefineProperty(items, _SymbolIterator, {
      configurable: false,
      writable: false,
      enumerable: false,
      value() {
        let idx = 0;
        const iter = _ObjectCreate(null) as { next: () => { value: T | undefined; done: boolean } };
        iter.next = () => {
          const res = _ObjectCreate(null) as { value: T | undefined; done: boolean };
          if (idx < count) {
            res.value = items[idx++];
            res.done = false;
          } else {
            res.value = undefined;
            res.done = true;
          }
          return res;
        };
        return iter;
      },
    });
    return items;
  };
  const sealSafeArrayCopy = <T>(items: readonly T[]): T[] => {
    const copy: T[] = [];
    for (let i = 0; i < items.length; i++) pushArr(copy, items[i]);
    return sealSafeArray(copy);
  };

  const extractSafeTransferList = (rawTransfer: unknown, label: string): unknown[] | undefined => {
    if (rawTransfer === undefined || rawTransfer === null) return undefined;
    const out: unknown[] = [];
    if (_ArrayIsArray(rawTransfer)) {
      const len = rawTransfer.length;
      if (len > MAX_CLONE_TRANSFER_ITEMS) {
        throw new _RangeError(`${label} transfer list exceeds maximum of ${MAX_CLONE_TRANSFER_ITEMS} items.`);
      }
      for (let i = 0; i < len; i++) {
        const item = rawTransfer[i];
        if (isBlockedTransferItem(item)) {
          throw new _RangeError(`${label} cannot transfer graphics surfaces or streams outside the graphics memory budget.`);
        }
        pushArr(out, item);
      }
      return out;
    }
    if (typeof rawTransfer === "object" || typeof rawTransfer === "string") {
      const iterFn = (rawTransfer as Record<PropertyKey, unknown>)[_SymbolIterator];
      if (typeof iterFn !== "function") {
        throw new _TypeError(`${label} transfer list must be iterable.`);
      }
      const iter = _ReflectApply(iterFn as () => Iterator<unknown>, rawTransfer, []);
      for (;;) {
        const step = iter.next();
        if (step.done) break;
        if (out.length >= MAX_CLONE_TRANSFER_ITEMS) {
          throw new _RangeError(`${label} transfer list exceeds maximum of ${MAX_CLONE_TRANSFER_ITEMS} items.`);
        }
        if (isBlockedTransferItem(step.value)) {
          throw new _RangeError(`${label} cannot transfer graphics surfaces or streams outside the graphics memory budget.`);
        }
        pushArr(out, step.value);
      }
      return out;
    }
    throw new _TypeError(`${label} transfer list must be iterable.`);
  };

  const isNativeArrayBuffer = (v: unknown): boolean => {
    if (!_abByteLengthGet || !v || typeof v !== "object") return false;
    try {
      _ReflectApply(_abByteLengthGet, v, []);
      return true;
    } catch {
      return false;
    }
  };

  const inspectClonedGraph = (
    root: unknown,
    label: string,
    collectArrayBuffers = false,
  ): ArrayBuffer[] => {
    const visited = new _WeakSet<object>();
    const stack: unknown[] = [root];
    const buffers = collectArrayBuffers ? new _Set<ArrayBuffer>() : null;
    let nodes = 0;
    let foundGraphics = false;
    let overflow = false;

    while (stack.length > 0) {
      const cur = stack[stack.length - 1];
      stack.length -= 1;
      if (!cur || typeof cur !== "object") continue;
      if (_ReflectApply(_WeakSetHas, visited, [cur])) continue;
      _ReflectApply(_WeakSetAdd, visited, [cur]);

      if (++nodes > MAX_CLONE_SCAN_NODES) {
        overflow = true;
        break;
      }
      if (isBlockedGraphicsCloneSurface(cur)) {
        foundGraphics = true;
        releaseClonedGraphicsSurface(cur);
        continue;
      }
      if (isNativeArrayBuffer(cur)) {
        if (buffers) _ReflectApply(_SetAdd, buffers, [cur as ArrayBuffer]);
        continue;
      }
      if (_ArrayBufferIsView(cur)) {
        if (buffers) {
          let backing: unknown;
          try {
            backing = _typedArrayBufferGet ? _ReflectApply(_typedArrayBufferGet, cur, []) : undefined;
          } catch {
            try {
              backing = _dataViewBufferGet ? _ReflectApply(_dataViewBufferGet, cur, []) : undefined;
            } catch {
              backing = undefined;
            }
          }
          if (isNativeArrayBuffer(backing)) _ReflectApply(_SetAdd, buffers, [backing as ArrayBuffer]);
        }
        continue;
      }
      // Native Map / Set created by structuredClone
      if (_MapSizeGet) {
        let isMap = false;
        try {
          _ReflectApply(_MapSizeGet, cur, []);
          isMap = true;
        } catch {
          isMap = false;
        }
        if (isMap) {
          const it = _ReflectApply(_MapEntries, cur, []) as IterableIterator<[unknown, unknown]>;
          for (;;) {
            const step = _ReflectApply(_MapEntriesIterNext, it, []) as IteratorResult<[unknown, unknown]>;
            if (step.done) break;
            pushArr(stack, step.value[0]);
            pushArr(stack, step.value[1]);
          }
          continue;
        }
      }
      if (typeof Set !== "undefined") {
        let isSet = false;
        try {
          const it = _ReflectApply(_SetValues, cur, []) as IterableIterator<unknown>;
          isSet = true;
          for (;;) {
            const step = _ReflectApply(_SetIterNext, it, []) as IteratorResult<unknown>;
            if (step.done) break;
            pushArr(stack, step.value);
          }
        } catch {
          isSet = false;
        }
        if (isSet) continue;
      }
      // Arrays (including expando properties & sparse arrays), plain objects, Errors, etc.
      // HTML StructuredSerializeInternal clones ALL own enumerable string keys on Arrays, so
      // traversing getOwnPropertyNames (skipping "length" on Arrays) covers both indexed elements
      // and expando properties while avoiding O(cur.length) hangs on sparse arrays (`a[0x7fffffff]=1`).
      // Push only object values so large flat arrays of primitives stay within the visited-object budget.
      const isArr = _ArrayIsArray(cur);
      const keys = _ObjectGetOwnPropertyNames(cur);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (isArr && k === "length") continue;
        const val = (cur as Record<string, unknown>)[k];
        if (val && typeof val === "object") pushArr(stack, val);
      }
    }

    if (foundGraphics) {
      throw new _RangeError(`${label} cannot clone or transfer graphics surfaces outside the graphics memory budget.`);
    }
    if (overflow) {
      throw new _RangeError(`${label} payload exceeds maximum inspectable object graph size (${MAX_CLONE_SCAN_NODES}).`);
    }
    const out: ArrayBuffer[] = [];
    if (buffers) {
      const it = _ReflectApply(_SetValues, buffers, []) as IterableIterator<ArrayBuffer>;
      for (;;) {
        const step = _ReflectApply(_SetIterNext, it, []) as IteratorResult<ArrayBuffer>;
        if (step.done) break;
        pushArr(out, step.value);
      }
    }
    return out;
  };

  if (origStructuredClone) {
    const isNativeSharedArrayBuffer = (v: unknown): boolean => {
      if (!_sabByteLengthGet || !v || typeof v !== "object") return false;
      try {
        _ReflectApply(_sabByteLengthGet, v, []);
        return true;
      } catch {
        return false;
      }
    };

    const isNativeMethodMatch = (v: unknown, fn: ((...args: unknown[]) => unknown) | undefined): boolean => {
      if (!fn || !v || typeof v !== "object") return false;
      try {
        _ReflectApply(fn, v, []);
        return true;
      } catch {
        return false;
      }
    };

    // Native value/leaf types whose structuredClone serialization reads only internal slots
    // (never user getters) and cannot hold references to graphics surfaces.
    const isNativeCloneLeaf = (v: unknown): boolean =>
      isNativeArrayBuffer(v) ||
      isNativeSharedArrayBuffer(v) ||
      _ArrayBufferIsView(v) ||
      isNativeBlobObj(v) ||
      isNativeMethodMatch(v, _DateGetTime) ||
      (v !== _RegExpPrototype && hasNativeGetter(v, _RegExpSourceGet)) ||
      (v !== _BooleanPrototype && isNativeMethodMatch(v, _BooleanValueOf)) ||
      (v !== _NumberPrototype && isNativeMethodMatch(v, _NumberValueOf)) ||
      (v !== _StringPrototype && isNativeMethodMatch(v, _StringValueOf)) ||
      isNativeMethodMatch(v, _BigIntValueOf);

    // Materialize a single-pass, getter-free snapshot of `root` before passing non-ArrayBuffer
    // transferables (such as MessagePort) to native `structuredClone`:
    // - Every own enumerable property/getter on plain objects, arrays, and custom containers is
    //   read AT MOST ONCE, eliminating getter TOCTOU between validation and native cloning.
    // - Blocked graphics surfaces, oversized graphs, and non-cloneable values throw BEFORE any
    //   caller transferable is detached.
    // - Objects present in `transferSet` (already verified not to be graphics surfaces) are kept
    //   by reference so the final native `origStructuredClone([snapshot, safeTransfer], { transfer })`
    //   transfers them intact.
    const materializeTransferSafeSnapshot = (
      root: unknown,
      transferSet: Set<unknown>,
      label: string,
    ): unknown => {
      const memo = new _WeakMap<object, unknown>();
      const transferNodes: object[] = [];
      const fallbackNodes: Array<{ outObj: object; err: unknown }> = [];
      const edgeParents: object[] = [];
      const edgeChildren: object[] = [];
      let nodes = 0;

      type WorkItem =
        | { kind: "prop"; src: Record<string, unknown>; dst: Record<string, unknown>; key: string }
        | { kind: "map"; dst: Map<unknown, unknown>; rawKey: unknown; rawVal: unknown }
        | { kind: "set"; dst: Set<unknown>; rawVal: unknown };
      const work: WorkItem[] = [];

      const recordEdge = (parent: object, child: unknown): void => {
        if (child && typeof child === "object") {
          const idx = edgeParents.length;
          if (idx >= MAX_CLONE_SCAN_NODES * 4) {
            throw new _RangeError(`${label} payload exceeds maximum inspectable object graph edge count (${MAX_CLONE_SCAN_NODES * 4}).`);
          }
          setArrElem(edgeParents, idx, parent);
          setArrElem(edgeChildren, idx, child as object);
        }
      };

      const checkBudget = (add = 1): void => {
        nodes += add;
        if (nodes > MAX_CLONE_SCAN_NODES) {
          throw new _RangeError(`${label} payload exceeds maximum inspectable object graph size (${MAX_CLONE_SCAN_NODES}).`);
        }
      };

      const stageNode = (cur: unknown): unknown => {
        if (cur === null || cur === undefined) return cur;
        const t = typeof cur;
        if (t === "boolean" || t === "number" || t === "string" || t === "bigint") return cur;
        if (t === "function" || t === "symbol") {
          // Trigger native DataCloneError before any transferables are detached.
          return _ReflectApply(origStructuredClone, globalThis, [cur]);
        }
        const obj = cur as object;
        if (_ReflectApply(_WeakMapHas, memo, [obj])) {
          return _ReflectApply(_WeakMapGet, memo, [obj]);
        }
        checkBudget(1);
        if (isBlockedGraphicsCloneSurface(obj)) {
          throw new _RangeError(`${label} cannot clone or transfer graphics surfaces outside the graphics memory budget.`);
        }
        if (_ReflectApply(_SetHas, transferSet, [obj])) {
          pushArr(transferNodes, obj);
          _ReflectApply(_WeakMapSet, memo, [obj, obj]);
          return obj;
        }
        if (isNativeCloneLeaf(obj)) {
          _ReflectApply(_WeakMapSet, memo, [obj, obj]);
          return obj;
        }
        if (_ArrayIsArray(obj)) {
          const out: unknown[] = [];
          out.length = obj.length;
          _ReflectApply(_WeakMapSet, memo, [obj, out]);
          const keys = _ObjectKeys(obj);
          if (work.length + keys.length > MAX_CLONE_SCAN_NODES * 2) {
            throw new _RangeError(`${label} payload exceeds maximum inspectable object graph size (${MAX_CLONE_SCAN_NODES}).`);
          }
          for (let i = keys.length - 1; i >= 0; i--) {
            pushArr(work, {
              kind: "prop",
              src: obj as unknown as Record<string, unknown>,
              dst: out as unknown as Record<string, unknown>,
              key: keys[i],
            });
          }
          return out;
        }
        if (hasNativeGetter(obj, _MapSizeGet)) {
          const out = new _Map<unknown, unknown>();
          _ReflectApply(_WeakMapSet, memo, [obj, out]);
          const entries: Array<[unknown, unknown]> = [];
          const it = _ReflectApply(_MapEntries, obj, []) as IterableIterator<[unknown, unknown]>;
          for (;;) {
            const step = _ReflectApply(_MapEntriesIterNext, it, []) as IteratorResult<[unknown, unknown]>;
            if (step.done) break;
            if (work.length + entries.length >= MAX_CLONE_SCAN_NODES * 2) {
              throw new _RangeError(`${label} payload exceeds maximum inspectable object graph size (${MAX_CLONE_SCAN_NODES}).`);
            }
            pushArr(entries, step.value);
          }
          for (let i = entries.length - 1; i >= 0; i--) {
            pushArr(work, { kind: "map", dst: out, rawKey: entries[i][0], rawVal: entries[i][1] });
          }
          return out;
        }
        if (hasNativeGetter(obj, _SetSizeGet)) {
          const out = new _Set<unknown>();
          _ReflectApply(_WeakMapSet, memo, [obj, out]);
          const vals: unknown[] = [];
          const it = _ReflectApply(_SetValues, obj, []) as IterableIterator<unknown>;
          for (;;) {
            const step = _ReflectApply(_SetIterNext, it, []) as IteratorResult<unknown>;
            if (step.done) break;
            if (work.length + vals.length >= MAX_CLONE_SCAN_NODES * 2) {
              throw new _RangeError(`${label} payload exceeds maximum inspectable object graph size (${MAX_CLONE_SCAN_NODES}).`);
            }
            pushArr(vals, step.value);
          }
          for (let i = vals.length - 1; i >= 0; i--) {
            pushArr(work, { kind: "set", dst: out, rawVal: vals[i] });
          }
          return out;
        }
        const proto = _ObjectGetPrototypeOf(obj);
        if (proto === _ObjectPrototype || proto === null) {
          const out: Record<string, unknown> = {};
          _ReflectApply(_WeakMapSet, memo, [obj, out]);
          const keys = _ObjectKeys(obj);
          if (work.length + keys.length > MAX_CLONE_SCAN_NODES * 2) {
            throw new _RangeError(`${label} payload exceeds maximum inspectable object graph size (${MAX_CLONE_SCAN_NODES}).`);
          }
          for (let i = keys.length - 1; i >= 0; i--) {
            pushArr(work, {
              kind: "prop",
              src: obj as Record<string, unknown>,
              dst: out,
              key: keys[i],
            });
          }
          return out;
        }
        // Non-plain object (Error, DOMPoint, CryptoKey, custom class instance, or exotic Proxy):
        // Clone without transfer first so failures or blocked graphics surfaces never detach caller
        // transferables.
        try {
          const subClone = _ReflectApply(origStructuredClone, globalThis, [obj]);
          inspectClonedGraph(subClone, label, false);
          _ReflectApply(_WeakMapSet, memo, [obj, subClone]);
          return subClone;
        } catch (err) {
          if (err instanceof _RangeError || !err || typeof err !== "object" || (err as { name?: unknown }).name !== "DataCloneError") {
            throw err;
          }
          // Could be a custom class instance whose subgraph reaches a transferred object.
          // Materialize its own enumerable properties iteratively into a fresh plain object; after
          // staging completes, exact reverse-BFS reachability from `transferNodes` verifies that
          // every fallback node genuinely reaches a transferred object (otherwise `err` is rethrown).
          const out: Record<string, unknown> = {};
          _ReflectApply(_WeakMapSet, memo, [obj, out]);
          pushArr(fallbackNodes, { outObj: out, err });
          const keys = _ObjectKeys(obj);
          if (work.length + keys.length > MAX_CLONE_SCAN_NODES * 2) {
            throw new _RangeError(`${label} payload exceeds maximum inspectable object graph size (${MAX_CLONE_SCAN_NODES}).`);
          }
          for (let i = keys.length - 1; i >= 0; i--) {
            pushArr(work, {
              kind: "prop",
              src: obj as Record<string, unknown>,
              dst: out,
              key: keys[i],
            });
          }
          return out;
        }
      };

      const rootOut = stageNode(root);
      while (work.length > 0) {
        const item = work[work.length - 1];
        work.length -= 1;
        if (item.kind === "prop") {
          const raw = item.src[item.key];
          const clonedVal = stageNode(raw);
          recordEdge(item.dst, clonedVal);
          _ObjectDefineProperty(item.dst, item.key, {
            value: clonedVal,
            writable: true,
            enumerable: true,
            configurable: true,
          });
        } else if (item.kind === "map") {
          const k = stageNode(item.rawKey);
          const v = stageNode(item.rawVal);
          recordEdge(item.dst, k);
          recordEdge(item.dst, v);
          _ReflectApply(_MapSet, item.dst, [k, v]);
        } else {
          const v = stageNode(item.rawVal);
          recordEdge(item.dst, v);
          _ReflectApply(_SetAdd, item.dst, [v]);
        }
      }

      // Exact O(V + E) reverse reachability from `transferNodes`: rescue a non-plain fallback
      // object if and only if a directed path in the staged graph leads from it to a transferred
      // object (handles arbitrary cycles, intervening containers, and shared fallbacks cleanly).
      if (fallbackNodes.length > 0) {
        const revAdj = new _Map<object, object[]>();
        for (let i = 0; i < edgeChildren.length; i++) {
          const child = edgeChildren[i];
          const parent = edgeParents[i];
          let list = _ReflectApply(_MapGet, revAdj, [child]) as object[] | undefined;
          if (!list) {
            list = [];
            _ReflectApply(_MapSet, revAdj, [child, list]);
          }
          pushArr(list, parent);
        }
        const canReachTransfer = new _Set<object>();
        const queue: object[] = [];
        for (let i = 0; i < transferNodes.length; i++) {
          const tn = transferNodes[i];
          if (!_ReflectApply(_SetHas, canReachTransfer, [tn])) {
            _ReflectApply(_SetAdd, canReachTransfer, [tn]);
            pushArr(queue, tn);
          }
        }
        for (let qi = 0; qi < queue.length; qi++) {
          const cur = queue[qi];
          const parents = _ReflectApply(_MapGet, revAdj, [cur]) as object[] | undefined;
          if (!parents) continue;
          for (let j = 0; j < parents.length; j++) {
            const p = parents[j];
            if (!_ReflectApply(_SetHas, canReachTransfer, [p])) {
              _ReflectApply(_SetAdd, canReachTransfer, [p]);
              pushArr(queue, p);
            }
          }
        }
        for (let i = 0; i < fallbackNodes.length; i++) {
          if (!_ReflectApply(_SetHas, canReachTransfer, [fallbackNodes[i].outObj])) {
            throw fallbackNodes[i].err;
          }
        }
      }
      return rootOut;
    };

    const hasNonArrayBufferTransfer = (transfer: unknown[] | undefined): boolean => {
      if (!transfer || transfer.length === 0) return false;
      for (let i = 0; i < transfer.length; i++) {
        if (!isNativeArrayBuffer(transfer[i])) return true;
      }
      return false;
    };

    // Shared clone + validation helper for structuredClone, MessagePort.prototype.postMessage,
    // and window.postMessage:
    // - When transfer contains only ArrayBuffers (or is empty), clones without transfer first so
    //   validation failures never detach caller buffers, then detaches caller buffers on success.
    // - When transfer contains non-ArrayBuffer transferables (e.g. MessagePort), materializes a
    //   single-pass getter-free snapshot first (evaluating every getter at most once and rejecting
    //   graphics surfaces or oversized graphs BEFORE detaching any transferables), then clones
    //   `[snapshot, safeTransfer]` with `{ transfer: safeTransfer }` and runs post-clone inspection
    //   (`inspectClonedGraph`). The final native clone plus post-clone inspection is the authoritative
    //   security boundary (failing closed if anything slipped past the snapshot, even though transferables
    //   would already be detached in that unreachable fallback case).
    const cloneAndValidateTransfer = (
      value: unknown,
      safeTransfer: unknown[] | undefined,
      label: string,
      forPostMessage: boolean,
    ): { cloned: unknown; outTransfer: unknown[] } => {
      if (hasNonArrayBufferTransfer(safeTransfer)) {
        const transferSet = new _Set<unknown>();
        for (let i = 0; i < safeTransfer!.length; i++) {
          _ReflectApply(_SetAdd, transferSet, [safeTransfer![i]]);
        }
        const snapshot = materializeTransferSafeSnapshot(value, transferSet, label);
        const transferOpts = _ObjectCreate(null) as { transfer: unknown[] };
        transferOpts.transfer = sealSafeArrayCopy(safeTransfer!);
        const pair = _ReflectApply(origStructuredClone, globalThis, [
          [snapshot, safeTransfer],
          transferOpts,
        ]) as [unknown, unknown[]];
        const cloned = pair[0];
        const transferredList = _ArrayIsArray(pair[1]) ? pair[1] : [];
        const extraBuffers = inspectClonedGraph(cloned, label, forPostMessage);
        if (!forPostMessage) return { cloned, outTransfer: [] };
        // Combine transferred objects (e.g. MessagePorts, transferred ArrayBuffers) with any
        // freshly cloned ArrayBuffers in `cloned` without duplicating buffers.
        const seen = new _Set<unknown>();
        const outTransfer: unknown[] = [];
        for (let i = 0; i < transferredList.length; i++) {
          const item = transferredList[i];
          if (!_ReflectApply(_SetHas, seen, [item])) {
            _ReflectApply(_SetAdd, seen, [item]);
            pushArr(outTransfer, item);
          }
        }
        for (let i = 0; i < extraBuffers.length; i++) {
          const buf = extraBuffers[i];
          if (!_ReflectApply(_SetHas, seen, [buf])) {
            _ReflectApply(_SetAdd, seen, [buf]);
            pushArr(outTransfer, buf);
          }
        }
        return { cloned, outTransfer };
      }

      const cloned = _ReflectApply(origStructuredClone, globalThis, [value]);
      const outBuffers = inspectClonedGraph(cloned, label, forPostMessage);
      if (safeTransfer && safeTransfer.length > 0) {
        const transferOpts = _ObjectCreate(null) as { transfer: unknown[] };
        transferOpts.transfer = sealSafeArray(safeTransfer);
        _ReflectApply(origStructuredClone, globalThis, [null, transferOpts]);
      }
      return { cloned, outTransfer: outBuffers };
    };

    activeStructuredCloneSanitizer = (value: unknown, label: string): unknown =>
      cloneAndValidateTransfer(value, undefined, label, false).cloned;

    const guardedStructuredClone = function structuredClone(value: unknown, options?: unknown): unknown {
      let safeTransfer: unknown[] | undefined;
      if (options !== undefined && options !== null) {
        if (typeof options !== "object") {
          throw new _TypeError("structuredClone options must be an object.");
        }
        const rawTransfer = (options as { transfer?: unknown }).transfer;
        if (rawTransfer !== undefined) {
          safeTransfer = extractSafeTransferList(rawTransfer, "structuredClone");
        }
      }
      return cloneAndValidateTransfer(value, safeTransfer, "structuredClone", false).cloned;
    };

    const scDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "structuredClone");
    if (!scDesc || scDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "structuredClone", {
        value: guardedStructuredClone,
        writable: false,
        configurable: false,
        enumerable: true,
      });
    }
    if (typeof Window !== "undefined") {
      const wScDesc = _ObjectGetOwnPropertyDescriptor(Window.prototype, "structuredClone");
      if (wScDesc && wScDesc.configurable !== false) {
        _ObjectDefineProperty(Window.prototype, "structuredClone", {
          value: guardedStructuredClone,
          writable: false,
          configurable: false,
          enumerable: true,
        });
      }
    }

    // Wrap MessagePort.prototype.postMessage BEFORE lockWebAudioPrototypes() seals MessagePort.
    if (typeof MessagePort !== "undefined") {
      const mpDesc = _ObjectGetOwnPropertyDescriptor(MessagePort.prototype, "postMessage");
      if (mpDesc && typeof mpDesc.value === "function" && mpDesc.configurable !== false) {
        const origMpPost = mpDesc.value as (...args: unknown[]) => void;
        _ObjectDefineProperty(MessagePort.prototype, "postMessage", {
          configurable: false,
          writable: false,
          enumerable: mpDesc.enumerable ?? true,
          value(this: MessagePort, message: unknown, transferOrOptions?: unknown) {
            let rawTransfer: unknown;
            if (transferOrOptions !== undefined && transferOrOptions !== null) {
              if (
                _ArrayIsArray(transferOrOptions) ||
                (typeof transferOrOptions === "object" &&
                  typeof (transferOrOptions as Record<PropertyKey, unknown>)[_SymbolIterator] === "function")
              ) {
                rawTransfer = transferOrOptions;
              } else if (typeof transferOrOptions === "object" && "transfer" in (transferOrOptions as object)) {
                rawTransfer = (transferOrOptions as { transfer?: unknown }).transfer;
              }
            }
            const safeTransfer = extractSafeTransferList(rawTransfer, "MessagePort.postMessage");
            const bridgedTarget = resolveWorkletPostTarget(this);
            const isWorkletPort =
              Boolean(bridgedTarget) ||
              isProtectedWorkletPort(this) ||
              _ReflectApply(_WeakSetHas, closedWorkletPorts, [this]);
            if (!isWorkletPort && safeTransfer) {
              for (let i = 0; i < safeTransfer.length; i++) {
                const item = safeTransfer[i];
                if (
                  typeof item === "object" &&
                  item !== null &&
                  (Boolean(resolveWorkletPostTarget(item as MessagePort)) ||
                    isProtectedWorkletPort(item as MessagePort))
                ) {
                  throw new _TypeError("Transferring a MessagePort into an AudioWorklet is disabled.");
                }
              }
            }
            let workletCountKey: object | null = null;
            let workletSlotReserved = false;
            let workletSent = false;
            if (isWorkletPort) {
              if (_ReflectApply(_WeakSetHas, closedWorkletPorts, [this])) return;
              if (asyncEpoch && asyncEpoch.isActive && !asyncEpoch.isActive()) return;
              if (safeTransfer) {
                for (let i = 0; i < safeTransfer.length; i++) {
                  if (isNativeMessagePort(safeTransfer[i])) {
                    throw new _TypeError("Transferring a MessagePort into an AudioWorklet is disabled.");
                  }
                }
              }
              workletCountKey = bridgedTarget ?? this;
              const prevCount = (_ReflectApply(_WeakMapGet, workletPortPostCounts, [workletCountKey]) as number | undefined) ?? 0;
              if (prevCount >= MAX_WORKLET_PORT_MESSAGES) {
                throw new _RangeError(
                  `AudioWorkletNode.port.postMessage() exceeds maximum ${MAX_WORKLET_PORT_MESSAGES} messages per node.`,
                );
              }
              // Reserve the message slot BEFORE running any user-observable property reads
              // (`estimateWorkletPayloadBytes` / `cloneAndValidateTransfer`) so re-entrant
              // getters cannot bypass `MAX_WORKLET_PORT_MESSAGES`.
              _ReflectApply(_WeakMapSet, workletPortPostCounts, [workletCountKey, prevCount + 1]);
              workletSlotReserved = true;
            }
            try {
              if (isWorkletPort && workletCountKey) {
                const prevBytes =
                  (_ReflectApply(_WeakMapGet, workletPortPostBytes, [workletCountKey]) as number | undefined) ?? 0;
                const preBytes = estimateWorkletPayloadBytes(message, MAX_WORKLET_PORT_MSG_BYTES, 4096, 8);
                if (preBytes > MAX_WORKLET_PORT_MSG_BYTES) {
                  throw new _RangeError(
                    `AudioWorkletNode.port.postMessage() payload exceeds maximum ${MAX_WORKLET_PORT_MSG_BYTES} bytes.`,
                  );
                }
                if (prevBytes + preBytes > MAX_WORKLET_PORT_TOTAL_BYTES) {
                  throw new _RangeError(
                    `AudioWorkletNode.port.postMessage() cumulative payload exceeds maximum ${MAX_WORKLET_PORT_TOTAL_BYTES} bytes per node.`,
                  );
                }
              }
              const { cloned, outTransfer } = cloneAndValidateTransfer(
                message,
                safeTransfer,
                "MessagePort.postMessage",
                true,
              );
              if (isWorkletPort && workletCountKey) {
                const msgBytes = estimateWorkletPayloadBytes(cloned, MAX_WORKLET_PORT_MSG_BYTES, 4096, 8);
                const latestBytes =
                  (_ReflectApply(_WeakMapGet, workletPortPostBytes, [workletCountKey]) as number | undefined) ?? 0;
                if (msgBytes > MAX_WORKLET_PORT_MSG_BYTES) {
                  throw new _RangeError(
                    `AudioWorkletNode.port.postMessage() payload exceeds maximum ${MAX_WORKLET_PORT_MSG_BYTES} bytes.`,
                  );
                }
                if (latestBytes + msgBytes > MAX_WORKLET_PORT_TOTAL_BYTES) {
                  throw new _RangeError(
                    `AudioWorkletNode.port.postMessage() cumulative payload exceeds maximum ${MAX_WORKLET_PORT_TOTAL_BYTES} bytes per node.`,
                  );
                }
                _ReflectApply(_WeakMapSet, workletPortPostBytes, [workletCountKey, latestBytes + msgBytes]);
              }
              const targetPort = bridgedTarget ?? this;
              workletSent = true;
              return _ReflectApply(
                origMpPost,
                targetPort,
                outTransfer.length > 0 ? [cloned, sealSafeArray(outTransfer)] : [cloned],
              );
            } finally {
              if (workletSlotReserved && !workletSent && workletCountKey) {
                const cur =
                  (_ReflectApply(_WeakMapGet, workletPortPostCounts, [workletCountKey]) as number | undefined) ?? 0;
                _ReflectApply(_WeakMapSet, workletPortPostCounts, [workletCountKey, cur > 0 ? cur - 1 : 0]);
              }
            }
          },
        });
      }
    }

    // Wrap window.postMessage (both globalThis and Window.prototype) to stop self-postMessage
    // graphics-surface cloning/transferring while preserving parent.postMessage captured at load.
    const wrapWindowPostMessage = (hostObj: object, key: string) => {
      const desc = _ObjectGetOwnPropertyDescriptor(hostObj, key);
      if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
      const origWinPost = desc.value as (...args: unknown[]) => void;
      _ObjectDefineProperty(hostObj, key, {
        configurable: false,
        writable: false,
        enumerable: desc.enumerable ?? true,
        value(this: unknown, message: unknown, targetOriginOrOptions?: unknown, transfer?: unknown) {
          let targetOrigin: string | undefined;
          let rawTransfer = transfer;
          let usedOptionsObj = false;
          if (
            arguments.length <= 2 &&
            targetOriginOrOptions !== undefined &&
            targetOriginOrOptions !== null &&
            typeof targetOriginOrOptions === "object"
          ) {
            usedOptionsObj = true;
            const optsObj = targetOriginOrOptions as { targetOrigin?: unknown; transfer?: unknown };
            if (optsObj.targetOrigin !== undefined) targetOrigin = _String(optsObj.targetOrigin);
            rawTransfer = optsObj.transfer;
          } else if (targetOriginOrOptions !== undefined) {
            targetOrigin = _String(targetOriginOrOptions);
          }
          const safeTransfer = extractSafeTransferList(rawTransfer, "window.postMessage");
          const { cloned, outTransfer } = cloneAndValidateTransfer(
            message,
            safeTransfer,
            "window.postMessage",
            true,
          );
          if (usedOptionsObj) {
            const cleanPostOpts = _ObjectCreate(null) as { targetOrigin?: string; transfer?: unknown[] };
            if (targetOrigin !== undefined) cleanPostOpts.targetOrigin = targetOrigin;
            if (outTransfer.length > 0) cleanPostOpts.transfer = sealSafeArray(outTransfer);
            return _ReflectApply(origWinPost, this, [cloned, cleanPostOpts]);
          }
          const fwd: unknown[] = [cloned];
          if (targetOrigin !== undefined) {
            setArrElem(fwd, fwd.length, targetOrigin);
            if (outTransfer.length > 0) setArrElem(fwd, fwd.length, sealSafeArray(outTransfer));
          }
          return _ReflectApply(origWinPost, this, fwd);
        },
      });
    };
    wrapWindowPostMessage(globalThis, "postMessage");
    if (typeof Window !== "undefined") wrapWindowPostMessage(Window.prototype, "postMessage");

    // Guard W3C User Timing Level 3 (`new PerformanceMark`, `performance.mark`, `performance.measure`),
    // whose `options.detail` performs Blink `StructuredSerialize` and would otherwise clone native
    // `ImageBitmap` / `ImageData` surfaces completely outside `graphicsBudget`.
    const sanitizeUserTimingDetail = (rawDetail: unknown, label: string): unknown => {
      if (rawDetail === undefined || rawDetail === null) return rawDetail;
      return cloneAndValidateTransfer(rawDetail, undefined, label, false).cloned;
    };
    const sanitizeMarkOptions = (rawOpts: unknown, label: string): Record<string, unknown> | undefined => {
      if (rawOpts === undefined || rawOpts === null) return undefined;
      if (typeof rawOpts !== "object" && typeof rawOpts !== "function") {
        throw new _TypeError(`${label} options must be an object.`);
      }
      const src = rawOpts as Record<string, unknown>;
      const clean = _ObjectCreate(null) as Record<string, unknown>;
      // Read and coerce each dictionary field once before native User Timing conversion.
      const rawStartTime = src.startTime;
      if (rawStartTime !== undefined) clean.startTime = _Number(rawStartTime);
      const rawDetail = src.detail;
      if (rawDetail !== undefined) clean.detail = sanitizeUserTimingDetail(rawDetail, label);
      return clean;
    };
    const sanitizeMeasureEndpoint = (raw: unknown): string | number =>
      typeof raw === "number" ? raw : _String(raw);
    const sanitizeMeasureOptions = (rawOpts: unknown, label: string): Record<string, unknown> => {
      const src = rawOpts as Record<string, unknown>;
      const clean = _ObjectCreate(null) as Record<string, unknown>;
      const rawStart = src.start;
      if (rawStart !== undefined) clean.start = sanitizeMeasureEndpoint(rawStart);
      const rawDuration = src.duration;
      if (rawDuration !== undefined) clean.duration = _Number(rawDuration);
      const rawEnd = src.end;
      if (rawEnd !== undefined) clean.end = sanitizeMeasureEndpoint(rawEnd);
      const rawDetail = src.detail;
      if (rawDetail !== undefined) clean.detail = sanitizeUserTimingDetail(rawDetail, label);
      return clean;
    };
    const NativePerformanceMark =
      typeof (globalThis as Record<string, unknown>).PerformanceMark === "function"
        ? ((globalThis as Record<string, unknown>).PerformanceMark as new (...args: unknown[]) => unknown)
        : undefined;
    if (NativePerformanceMark) {
      const GuardedPerformanceMark = new _Proxy(NativePerformanceMark, {
        construct(target, argArray, newTarget): object {
          const nt = newTarget === GuardedPerformanceMark ? target : newTarget;
          if (argArray.length === 0) {
            return _ReflectConstruct(target, [], nt) as object;
          }
          const safeName = _String(argArray[0]);
          if (argArray.length < 2 || argArray[1] === undefined || argArray[1] === null) {
            return _ReflectConstruct(target, [safeName], nt) as object;
          }
          const safeOpts = sanitizeMarkOptions(argArray[1], "PerformanceMark");
          return _ReflectConstruct(target, safeOpts ? [safeName, safeOpts] : [safeName], nt) as object;
        },
      });
      if (NativePerformanceMark.prototype) {
        const pmCtorDesc = _ObjectGetOwnPropertyDescriptor(NativePerformanceMark.prototype, "constructor");
        if (!pmCtorDesc || pmCtorDesc.configurable !== false) {
          _ObjectDefineProperty(NativePerformanceMark.prototype, "constructor", {
            value: GuardedPerformanceMark,
            writable: false,
            configurable: false,
            enumerable: false,
          });
        }
      }
      const pmGlobalDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "PerformanceMark");
      if (!pmGlobalDesc || pmGlobalDesc.configurable !== false) {
        _ObjectDefineProperty(globalThis, "PerformanceMark", {
          value: GuardedPerformanceMark,
          writable: false,
          configurable: false,
          enumerable: pmGlobalDesc?.enumerable ?? false,
        });
      }
    }
    const PerfCtor =
      typeof (globalThis as Record<string, unknown>).Performance === "function"
        ? ((globalThis as Record<string, unknown>).Performance as { prototype?: Record<string, unknown> })
        : undefined;
    const perfProto = PerfCtor?.prototype;
    if (perfProto) {
      const markDesc = _ObjectGetOwnPropertyDescriptor(perfProto, "mark");
      if (markDesc && typeof markDesc.value === "function" && markDesc.configurable !== false) {
        const origPerfMark = markDesc.value as (...args: unknown[]) => unknown;
        _ObjectDefineProperty(perfProto, "mark", {
          configurable: false,
          writable: false,
          enumerable: markDesc.enumerable ?? true,
          value(this: unknown, markName?: unknown, markOptions?: unknown): unknown {
            if (arguments.length === 0) return _ReflectApply(origPerfMark, this, []);
            const safeName = _String(markName);
            if (arguments.length < 2 || markOptions === undefined || markOptions === null) {
              return _ReflectApply(origPerfMark, this, [safeName]);
            }
            const safeOpts = sanitizeMarkOptions(markOptions, "performance.mark");
            return _ReflectApply(origPerfMark, this, safeOpts ? [safeName, safeOpts] : [safeName]);
          },
        });
      }
      const measureDesc = _ObjectGetOwnPropertyDescriptor(perfProto, "measure");
      if (measureDesc && typeof measureDesc.value === "function" && measureDesc.configurable !== false) {
        const origPerfMeasure = measureDesc.value as (...args: unknown[]) => unknown;
        _ObjectDefineProperty(perfProto, "measure", {
          configurable: false,
          writable: false,
          enumerable: measureDesc.enumerable ?? true,
          value(this: unknown, measureName?: unknown, startOrOptions?: unknown, endMark?: unknown): unknown {
            if (arguments.length === 0) return _ReflectApply(origPerfMeasure, this, []);
            const safeName = _String(measureName);
            if (arguments.length < 2 || startOrOptions === undefined) {
              return _ReflectApply(origPerfMeasure, this, [safeName]);
            }
            const fwd: unknown[] = [safeName];
            if (startOrOptions !== null && typeof startOrOptions === "object") {
              fwd[1] = sanitizeMeasureOptions(startOrOptions, "performance.measure");
            } else if (startOrOptions === null) {
              fwd[1] = null;
            } else {
              fwd[1] = _String(startOrOptions);
            }
            if (arguments.length >= 3 && endMark !== undefined) {
              fwd[2] = _String(endMark);
            }
            return _ReflectApply(origPerfMeasure, this, fwd);
          },
        });
      }
    }
  }

  // --- Blob / File pre-decode raster inspection, Blob URL tracking & HTMLImageElement.prototype.decode ---

  const MAX_TRACKED_BLOB_URLS = 4096;
  const blobUrlMap = new _Map<string, WeakRef<Blob>>();
  const blobUrlSizes = new _Map<string, number>();
  let liveBlobUrlBytes = 0;
  let revokeTrackedBlobUrlsImpl: () => void = () => {};
  const imgBackingBlob = new _WeakMap<object, { url: string; ref: WeakRef<Blob>; isSvg: boolean }>();
  const imgSrcsetBlobs = new _WeakMap<object, Map<string, { ref: WeakRef<Blob>; isSvg: boolean }>>();

  const toUint8View = (part: unknown): { view: Uint8Array | null; isBufferSource: boolean; shared: boolean } => {
    if (!part || typeof part !== "object") return { view: null, isBufferSource: false, shared: false };
    if (_ArrayBufferIsView(part)) {
      if (_typedArrayByteLengthGet && _typedArrayBufferGet && _typedArrayByteOffsetGet) {
        try {
          const len = _Number(_ReflectApply(_typedArrayByteLengthGet, part, []));
          const buf = _ReflectApply(_typedArrayBufferGet, part, []) as ArrayBuffer;
          const off = _Number(_ReflectApply(_typedArrayByteOffsetGet, part, []));
          if (_abByteLengthGet) {
            try {
              _ReflectApply(_abByteLengthGet, buf, []);
            } catch {
              return { view: null, isBufferSource: true, shared: true };
            }
          }
          return { view: new _Uint8Array(buf, off, len), isBufferSource: true, shared: false };
        } catch {
          /* fall through to DataView getters */
        }
      }
      if (_dataViewByteLengthGet && _dataViewBufferGet && _dataViewByteOffsetGet) {
        try {
          const len = _Number(_ReflectApply(_dataViewByteLengthGet, part, []));
          const buf = _ReflectApply(_dataViewBufferGet, part, []) as ArrayBuffer;
          const off = _Number(_ReflectApply(_dataViewByteOffsetGet, part, []));
          if (_abByteLengthGet) {
            try {
              _ReflectApply(_abByteLengthGet, buf, []);
            } catch {
              return { view: null, isBufferSource: true, shared: true };
            }
          }
          return { view: new _Uint8Array(buf, off, len), isBufferSource: true, shared: false };
        } catch {
          return { view: null, isBufferSource: true, shared: false };
        }
      }
      return { view: null, isBufferSource: true, shared: false };
    }
    if (_abByteLengthGet) {
      try {
        _ReflectApply(_abByteLengthGet, part, []);
        return { view: new _Uint8Array(part as ArrayBuffer), isBufferSource: true, shared: false };
      } catch {
        /* not an ArrayBuffer */
      }
    }
    return { view: null, isBufferSource: false, shared: false };
  };

  const encodeUtf8Bytes = (s: string): Uint8Array => {
    if (_sharedTextEncoder && _teEncode) {
      return _ReflectApply(_teEncode, _sharedTextEncoder, [s]) as Uint8Array;
    }
    const out = new _Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = (_ReflectApply(_StringCharCodeAt, s, [i]) as number) & 0xff;
    return out;
  };

  const makeSafeBlobPartSeq = (parts: BlobPart[]): BlobPart[] => {
    const seq = _ObjectCreate(null) as Record<PropertyKey, unknown>;
    const count = parts.length;
    seq[_SymbolIterator] = function () {
      let idx = 0;
      const iter = _ObjectCreate(null) as { next: () => { value: BlobPart | undefined; done: boolean } };
      iter.next = () => {
        const res = _ObjectCreate(null) as { value: BlobPart | undefined; done: boolean };
        if (idx < count) {
          res.value = parts[idx++];
          res.done = false;
        } else {
          res.value = undefined;
          res.done = true;
        }
        return res;
      };
      return iter;
    };
    return seq as unknown as BlobPart[];
  };

  const isHtmlDocumentMimeType = (rawMime: string): boolean => {
    const semi = _ReflectApply(_StringIndexOf, rawMime, [";"]) as number;
    const rawEssence = semi >= 0 ? (_ReflectApply(_StringSlice, rawMime, [0, semi]) as string) : rawMime;
    const essence = _ReflectApply(_StringToLowerCase, _ReflectApply(_StringTrim, rawEssence, []), []) as string;
    return essence === "text/html" || essence === "application/xhtml+xml";
  };

  const isXmlMimeType = (lowerMime: string): boolean => {
    const semi = _ReflectApply(_StringIndexOf, lowerMime, [";"]) as number;
    const essence = semi >= 0 ? (_ReflectApply(_StringTrim, _ReflectApply(_StringSlice, lowerMime, [0, semi]), []) as string) : lowerMime;
    return (
      (_ReflectApply(_StringStartsWith, essence, ["image/svg"]) as boolean) ||
      essence === "application/xml" ||
      essence === "text/xml" ||
      essence === "application/xhtml+xml" ||
      (_ReflectApply(_StringIndexOf, essence, ["+xml"]) as number) >= 0
    );
  };

  const isCssMimeType = (lowerMime: string): boolean => {
    const semi = _ReflectApply(_StringIndexOf, lowerMime, [";"]) as number;
    const essence = semi >= 0 ? (_ReflectApply(_StringTrim, _ReflectApply(_StringSlice, lowerMime, [0, semi]), []) as string) : lowerMime;
    return essence === "text/css";
  };

  const isImageOrXmlMimeType = (rawMime: string): boolean => {
    const lowerMime = _ReflectApply(_StringToLowerCase, _ReflectApply(_StringTrim, rawMime, []), []) as string;
    return (_ReflectApply(_StringStartsWith, lowerMime, ["image/"]) as boolean) || isXmlMimeType(lowerMime) || isCssMimeType(lowerMime);
  };

  // W3C File API §3.1 / §3.2: if a Blob/File/slice `type` contains any character outside
  // U+0020..U+007E, the platform silently normalizes `blob.type` to `""`. Mirror that
  // normalization before classifying so `{ type: "x\u0080" }` or `{ type: "text/plain\n" }`
  // cannot bypass empty-MIME CSS inspection or empty-MIME retype checks.
  const normalizeBlobMimeType = (rawMime: string): string => {
    for (let i = 0; i < rawMime.length; i++) {
      const c = _ReflectApply(_StringCharCodeAt, rawMime, [i]) as number;
      if (c < 0x20 || c > 0x7e) return "";
    }
    return _ReflectApply(_StringToLowerCase, _ReflectApply(_StringTrim, rawMime, []), []) as string;
  };

  const isHttpTokenCharCode = (c: number): boolean =>
    (c >= 0x30 && c <= 0x39) ||
    (c >= 0x41 && c <= 0x5a) ||
    (c >= 0x61 && c <= 0x7a) ||
    c === 0x21 ||
    c === 0x23 ||
    c === 0x24 ||
    c === 0x25 ||
    c === 0x26 ||
    c === 0x27 ||
    c === 0x2a ||
    c === 0x2b ||
    c === 0x2d ||
    c === 0x2e ||
    c === 0x5e ||
    c === 0x5f ||
    c === 0x60 ||
    c === 0x7c ||
    c === 0x7e;

  // Chromium's Standards-Mode stylesheet loader accepts Blobs whose `type` is empty OR lacks a
  // syntactically valid WHATWG `type/subtype` MIME essence (e.g. `"foo"`, `";"`, `";charset=utf-8"`).
  // Treat all such Blobs as empty-MIME CSS candidates across construction, nesting, slicing, and
  // Response/Request.prototype.blob().
  const isEmptyOrInvalidMimeEssence = (rawMime: string): boolean => {
    const normalized = normalizeBlobMimeType(rawMime);
    if (!normalized) return true;
    const semi = _ReflectApply(_StringIndexOf, normalized, [";"]) as number;
    const rawEssence = semi >= 0 ? (_ReflectApply(_StringSlice, normalized, [0, semi]) as string) : normalized;
    const essence = _ReflectApply(_StringTrim, rawEssence, []) as string;
    const slash = _ReflectApply(_StringIndexOf, essence, ["/"]) as number;
    if (slash <= 0 || slash >= essence.length - 1) return true;
    for (let i = 0; i < essence.length; i++) {
      if (i === slash) continue;
      if (!isHttpTokenCharCode(_ReflectApply(_StringCharCodeAt, essence, [i]) as number)) return true;
    }
    return false;
  };

  // CSS Syntax §3.2: an exact ASCII `@charset "<label>";` at byte 0 switches the stylesheet
  // decoder to `<label>` (e.g. `iso-2022-jp`, `shift_jis`, `windows-1252`). Reject any non-UTF-8
  // / non-ASCII `@charset` declaration fail-closed so decoder differentials cannot hide `@import`.
  const hasUnsupportedCssAtCharset = (bytes: Uint8Array): boolean => {
    if (
      bytes.length < 13 ||
      bytes[0] !== 0x40 || // @
      bytes[1] !== 0x63 || // c
      bytes[2] !== 0x68 || // h
      bytes[3] !== 0x61 || // a
      bytes[4] !== 0x72 || // r
      bytes[5] !== 0x73 || // s
      bytes[6] !== 0x65 || // e
      bytes[7] !== 0x74 || // t
      bytes[8] !== 0x20 || // ' '
      bytes[9] !== 0x22 // "
    ) {
      return false;
    }
    const maxEnd = _MathMin(bytes.length, 1024);
    let closeQuote = -1;
    for (let i = 10; i < maxEnd; i++) {
      if (bytes[i] === 0x22) {
        closeQuote = i;
        break;
      }
    }
    if (closeQuote < 0 || closeQuote + 1 >= bytes.length || bytes[closeQuote + 1] !== 0x3b) {
      return false;
    }
    let label = "";
    for (let i = 10; i < closeQuote; i++) {
      label += _StringFromCharCode(bytes[i]);
    }
    const lower = _ReflectApply(_StringToLowerCase, _ReflectApply(_StringTrim, label, []), []) as string;
    return (
      lower !== "utf-8" &&
      lower !== "utf8" &&
      lower !== "us-ascii" &&
      lower !== "ascii" &&
      lower !== "unicode-1-1-utf-8"
    );
  };

  const isAllowedCssCharset = (declaredCharset: string | null): boolean =>
    declaredCharset === null ||
    declaredCharset === "utf-8" ||
    declaredCharset === "utf8" ||
    declaredCharset === "us-ascii" ||
    declaredCharset === "ascii" ||
    declaredCharset === "unicode-1-1-utf-8";

  const inspectCssBlobPayload = (bytes: Uint8Array, mimeType: string): { ok: true } | { ok: false } => {
    if (bytes.length > MAX_SVG_INSPECT_BYTES) return { ok: false };
    if (hasUnsupportedCssAtCharset(bytes)) return { ok: false };
    if (!isAllowedCssCharset(extractMimeCharset(mimeType))) {
      return { ok: false };
    }
    // Reject UTF-16/UTF-32 BOMs, ESC (ISO-2022), and NUL bytes (BOM-less UTF-16) fail-closed.
    if (
      (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) ||
      (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0xfe && bytes[3] === 0xff)
    ) {
      return { ok: false };
    }
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (b === 0x00 || b === 0x1b) return { ok: false };
    }
    const text = decodeSvgBytesStrictUtf8(bytes);
    if (text === null) return { ok: false };
    try {
      assertSafeCssDataImages(text, "CSS Blob", maxDim);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  };

  const inspectEmptyMimeCssCandidate = (bytes: Uint8Array, mimeType = ""): { ok: true } | { ok: false } => {
    if (!isAllowedCssCharset(extractMimeCharset(mimeType))) return { ok: false };
    if (bytes.length === 0) return { ok: true };
    if (bytes.length > MAX_SVG_INSPECT_BYTES) return { ok: false };
    if (hasUnsupportedCssAtCharset(bytes)) return { ok: false };
    // Reject UTF-32 BOMs fail-closed before checking UTF-16LE/BE BOMs.
    if (
      bytes.length >= 4 &&
      ((bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0xfe && bytes[3] === 0xff) ||
        (bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0x00 && bytes[3] === 0x00))
    ) {
      return { ok: false };
    }
    let text: string | null = null;
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe && _sharedUtf16LeDecoder && _tdDecode) {
      try {
        text = _ReflectApply(_tdDecode, _sharedUtf16LeDecoder, [bytes]) as string;
      } catch {
        text = null;
      }
    } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff && _sharedUtf16BeDecoder && _tdDecode) {
      try {
        text = _ReflectApply(_tdDecode, _sharedUtf16BeDecoder, [bytes]) as string;
      } catch {
        text = null;
      }
    } else if (_sharedUtf8Decoder && _tdDecode) {
      try {
        text = _ReflectApply(_tdDecode, _sharedUtf8Decoder, [bytes]) as string;
      } catch {
        text = null;
      }
    } else {
      text = decodeSvgBytesStrictUtf8(bytes);
    }
    if (text === null) return { ok: false };
    try {
      assertSafeCssDataImages(text, "CSS Blob", maxDim);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  };

  const classifyBlobNeeds = (
    headBytes: Uint8Array,
    normalizedMime: string,
  ): { needsCss: boolean; needsEmptyMimeCss: boolean; needsSvg: boolean; needsRaster: boolean } => {
    const isSvgOrXml = isXmlMimeType(normalizedMime);
    const isNonSvgImageMime =
      (_ReflectApply(_StringStartsWith, normalizedMime, ["image/"]) as boolean) && !isSvgOrXml;
    return {
      needsCss: isCssMimeType(normalizedMime),
      needsEmptyMimeCss: isEmptyOrInvalidMimeEssence(normalizedMime),
      needsSvg: isSvgOrXml || looksLikeSvgOrXml(headBytes),
      needsRaster: isRasterImageSignature(headBytes) || isNonSvgImageMime,
    };
  };

  const nativeEolIsCrlf = (() => {
    try {
      return _Blob ? new _Blob(["\n"], { endings: "native" }).size === 2 : false;
    } catch {
      return false;
    }
  })();

  // W3C File API §3.1 "convert line endings to native": normalize CRLF, lone CR, and lone LF
  // on string parts before UTF-8 inspection so `options.endings === "native"` cannot introduce a
  // byte-length differential between inspected parts and the native Blob/File backing store.
  const convertLineEndingsToNative = (s: string): string => {
    const nativeEol = nativeEolIsCrlf ? "\r\n" : "\n";
    let out = "";
    let segStart = 0;
    let changed = false;
    for (let i = 0; i < s.length; i++) {
      const c = _ReflectApply(_StringCharCodeAt, s, [i]) as number;
      if (c === 0x0d) {
        const hasLf = i + 1 < s.length && (_ReflectApply(_StringCharCodeAt, s, [i + 1]) as number) === 0x0a;
        if (!nativeEolIsCrlf || !hasLf) {
          changed = true;
          if (i > segStart) out += _ReflectApply(_StringSlice, s, [segStart, i]) as string;
          out += nativeEol;
          if (hasLf) i++;
          segStart = i + 1;
        } else {
          i++;
        }
      } else if (c === 0x0a && nativeEolIsCrlf) {
        changed = true;
        if (i > segStart) out += _ReflectApply(_StringSlice, s, [segStart, i]) as string;
        out += nativeEol;
        segStart = i + 1;
      }
    }
    if (!changed) return s;
    if (s.length > segStart) out += _ReflectApply(_StringSlice, s, [segStart]) as string;
    return out;
  };

  const classifyConstructedBlobParts = (
    rawParts: unknown,
    mimeType: string,
    copyBufferParts = false,
    nativeEndings = false,
  ): {
    cleanParts: BlobPart[] | null;
    verdict: "safe" | "blocked" | "unverified";
  } => {
    if (rawParts === undefined) {
      return { cleanParts: [], verdict: "safe" };
    }
    if (!isWebIdlObject(rawParts)) {
      throw new _TypeError("Blob/File parts must be an iterable sequence.");
    }
    const cleanParts: BlobPart[] = [];
    const encodedStrings: Array<Uint8Array | null> = [];
    let hasNestedBlob = false;
    let hasSharedBuffer = false;

    const pushPart = (item: unknown) => {
      if (isNativeBlobObj(item)) {
        hasNestedBlob = true;
        pushArr(cleanParts, item);
        pushArr(encodedStrings, null);
        return;
      }
      const probe = toUint8View(item);
      if (probe.isBufferSource) {
        if (probe.shared) hasSharedBuffer = true;
        pushArr(cleanParts, item as BlobPart);
        pushArr(encodedStrings, null);
      } else {
        const rawStr = _String(item);
        const str = nativeEndings ? convertLineEndingsToNative(rawStr) : rawStr;
        pushArr(cleanParts, str);
        pushArr(encodedStrings, encodeUtf8Bytes(str));
      }
    };

    // Pass 1: exhaust user sequence and stringify non-BufferSource / non-Blob parts first so no
    // subsequent user JS can mutate an earlier ArrayBuffer/TypedArray before inspection.
    // Match Blink's native Array fast path so tampering Array.prototype[Symbol.iterator] cannot
    // hijack plain-Array Blob construction while still supporting custom iterables.
    if (_ArrayIsArray(rawParts) && !(_ReflectApply(_ObjectHasOwn, rawParts, [_SymbolIterator]) as boolean)) {
      const arrLen = (rawParts as unknown[]).length;
      for (let i = 0; i < arrLen; i++) {
        pushPart((rawParts as unknown[])[i]);
      }
    } else {
      const iterFn = (rawParts as Record<PropertyKey, unknown>)[_SymbolIterator];
      if (typeof iterFn !== "function") {
        throw new _TypeError("Blob/File parts must be an iterable sequence.");
      }
      const iter = _ReflectApply(iterFn as () => Iterator<unknown>, rawParts, []);
      const nextFn = iter && typeof iter === "object" ? (iter as Iterator<unknown>).next : undefined;
      if (typeof nextFn !== "function") {
        throw new _TypeError("Blob/File parts iterator must provide a next() method.");
      }
      while (true) {
        const step = _ReflectApply(nextFn, iter, []) as IteratorResult<unknown>;
        if (step.done) break;
        pushPart(step.value);
      }
    }

    if (hasNestedBlob) {
      // Do not propagate "safe" from a nested Blob when retyped to an image/, XML, CSS, or
      // empty MIME type (Chromium loads empty-MIME `blob:` stylesheets in Standards Mode),
      // because a typed non-CSS Blob (e.g. `text/plain`) that bypassed CSS/SVG sniffing could
      // otherwise be retyped and loaded as CSS/SVG.
      const normalizedMime = normalizeBlobMimeType(mimeType);
      const nestedMime =
        cleanParts.length === 1 && _blobTypeGet
          ? normalizeBlobMimeType(_String(_ReflectApply(_blobTypeGet, cleanParts[0] as Blob, [])))
          : "";
      const retypedToEmpty =
        isEmptyOrInvalidMimeEssence(normalizedMime) && !isEmptyOrInvalidMimeEssence(nestedMime);
      const hasDisallowedEmptyCharset =
        isEmptyOrInvalidMimeEssence(normalizedMime) && !isAllowedCssCharset(extractMimeCharset(normalizedMime));
      if (hasDisallowedEmptyCharset) {
        return { cleanParts, verdict: "blocked" };
      }
      if (
        !isImageOrXmlMimeType(mimeType) &&
        !isImageOrXmlMimeType(normalizedMime) &&
        !retypedToEmpty &&
        cleanParts.length === 1 &&
        _ReflectApply(_WeakSetHas, blobRasterSafe, [cleanParts[0] as object])
      ) {
        return { cleanParts, verdict: "safe" };
      }
      if (cleanParts.length === 1 && _ReflectApply(_WeakSetHas, blobRasterBlocked, [cleanParts[0] as object])) {
        return { cleanParts, verdict: "blocked" };
      }
      return { cleanParts, verdict: "unverified" };
    }
    if (hasSharedBuffer) {
      return { cleanParts, verdict: "unverified" };
    }

    // Pass 2: after all user coercions have finished, capture final bytes from all parts.
    const byteViews: Uint8Array[] = [];
    let totalBytes = 0;
    let hasBufferPart = false;
    const headBuf = new _Uint8Array(SVG_PROBE_BYTES);
    let headLen = 0;
    for (let i = 0; i < cleanParts.length; i++) {
      let view = encodedStrings[i];
      if (!view) {
        const fresh = toUint8View(cleanParts[i]);
        if (fresh.shared || !fresh.view) {
          return { cleanParts, verdict: "unverified" };
        }
        view = fresh.view;
        hasBufferPart = true;
      }
      pushArr(byteViews, view);
      totalBytes += view.byteLength;
      if (headLen < SVG_PROBE_BYTES && view.byteLength > 0) {
        const take = _MathMin(SVG_PROBE_BYTES - headLen, view.byteLength);
        _ReflectApply(_u8Set, headBuf, [take === view.byteLength ? view : _ReflectApply(_u8Subarray, view, [0, take]), headLen]);
        headLen += take;
      }
    }
    // When constructed with a custom `newTarget` (e.g. Proxy subclassing via Reflect.construct),
    // V8 reads `newTarget.prototype` AFTER this classification and BEFORE native Blob/File copies
    // BufferSource bytes. Snapshot caller-owned buffers into private Uint8Array copies (up to
    // MAX_IMAGE_BLOB_BYTES) or mark unverified so a `newTarget.prototype` getter cannot mutate
    // already-verified bytes in place.
    if (copyBufferParts && hasBufferPart) {
      if (totalBytes > MAX_IMAGE_BLOB_BYTES) {
        return { cleanParts, verdict: "unverified" };
      }
      for (let i = 0; i < cleanParts.length; i++) {
        if (!encodedStrings[i]) {
          const src = byteViews[i];
          const copy = new _Uint8Array(src.byteLength);
          if (src.byteLength > 0) _ReflectApply(_u8Set, copy, [src, 0]);
          cleanParts[i] = copy;
          byteViews[i] = copy;
        }
      }
    }

    if (totalBytes === 0) {
      return { cleanParts, verdict: "safe" };
    }
    const normalizedMime = normalizeBlobMimeType(mimeType);
    const headSlice =
      headLen < SVG_PROBE_BYTES ? (_ReflectApply(_u8Subarray, headBuf, [0, headLen]) as Uint8Array) : headBuf;
    const needs = classifyBlobNeeds(headSlice, normalizedMime);
    const needsFullPayload = needs.needsCss || needs.needsEmptyMimeCss || needs.needsSvg;
    if (!needsFullPayload && !needs.needsRaster) {
      return { cleanParts, verdict: "safe" };
    }
    if (needsFullPayload) {
      if (totalBytes > MAX_SVG_INSPECT_BYTES) {
        return { cleanParts, verdict: "blocked" };
      }
      let payloadBuf: Uint8Array;
      if (byteViews.length === 1) {
        payloadBuf = byteViews[0];
      } else {
        payloadBuf = new _Uint8Array(totalBytes);
        let off = 0;
        for (let i = 0; i < byteViews.length; i++) {
          const v = byteViews[i];
          _ReflectApply(_u8Set, payloadBuf, [v, off]);
          off += v.byteLength;
        }
      }
      if (needs.needsCss && !inspectCssBlobPayload(payloadBuf, normalizedMime).ok) {
        return { cleanParts, verdict: "blocked" };
      }
      if (needs.needsEmptyMimeCss && !inspectEmptyMimeCssCandidate(payloadBuf, normalizedMime).ok) {
        return { cleanParts, verdict: "blocked" };
      }
      if (needs.needsSvg && !inspectSvgPayload(payloadBuf, normalizedMime).ok) {
        return { cleanParts, verdict: "blocked" };
      }
      if (needs.needsRaster && (totalBytes > MAX_IMAGE_BLOB_BYTES || !isRasterBytesWithinLimit(payloadBuf, false).ok)) {
        return { cleanParts, verdict: "blocked" };
      }
      return { cleanParts, verdict: "safe" };
    }
    if (totalBytes > MAX_IMAGE_BLOB_BYTES) {
      return { cleanParts, verdict: "blocked" };
    }

    let inspectBuf: Uint8Array;
    if (byteViews.length === 1) {
      inspectBuf = byteViews[0];
    } else if (
      (headLen >= 4 && headBuf[0] === 0x89 && headBuf[1] === 0x50 && headBuf[2] === 0x4e && headBuf[3] === 0x47) ||
      (headLen >= 2 && headBuf[0] === 0x42 && headBuf[1] === 0x4d)
    ) {
      // PNG IHDR (24 B) and BMP DIB header (26 B) live strictly in the first 64 bytes.
      const cap = _MathMin(totalBytes, 64);
      inspectBuf = new _Uint8Array(cap);
      let off = 0;
      for (let i = 0; i < byteViews.length && off < cap; i++) {
        const v = byteViews[i];
        const take = _MathMin(cap - off, v.byteLength);
        for (let k = 0; k < take; k++) inspectBuf[off++] = v[k];
      }
    } else {
      inspectBuf = new _Uint8Array(totalBytes);
      let off = 0;
      for (let i = 0; i < byteViews.length; i++) {
        const v = byteViews[i];
        _ReflectApply(_u8Set, inspectBuf, [v, off]);
        off += v.byteLength;
      }
    }

    const check = isRasterBytesWithinLimit(inspectBuf, false);
    return { cleanParts, verdict: check.ok ? "safe" : "blocked" };
  };

  const applyBlobVerdict = (blob: object, verdict: "safe" | "blocked" | "unverified"): void => {
    if (verdict === "safe") _ReflectApply(_WeakSetAdd, blobRasterSafe, [blob]);
    else if (verdict === "blocked") _ReflectApply(_WeakSetAdd, blobRasterBlocked, [blob]);
  };

  if (_Blob) {
    const sanitizeBlobBag = (raw: unknown): { bag: BlobPropertyBag | undefined; mime: string } => {
      if (!isWebIdlObject(raw)) return { bag: raw as BlobPropertyBag | undefined, mime: "" };
      const rec = raw as Record<string, unknown>;
      const clean = _ObjectCreate(null) as Record<string, unknown>;
      let mime = "";
      if (rec.type !== undefined) {
        mime = _String(rec.type);
        clean.type = mime;
      }
      if (rec.endings !== undefined) clean.endings = _String(rec.endings);
      return { bag: clean as BlobPropertyBag, mime };
    };
    const CappedBlob: typeof Blob = new _Proxy(_Blob, {
      construct(target, argArray, newTarget): Blob {
        const nt = newTarget === CappedBlob ? target : newTarget;
        if (argArray.length === 0) {
          const b = _ReflectConstruct(target, [], nt) as Blob;
          _ReflectApply(_WeakSetAdd, blobRasterSafe, [b]);
          return b;
        }
        const { bag, mime } = argArray.length >= 2 ? sanitizeBlobBag(argArray[1]) : { bag: undefined, mime: "" };
        const nativeEndings = bag?.endings === "native";
        const classified = classifyConstructedBlobParts(argArray[0], mime, nt !== target, nativeEndings);
        if (classified.cleanParts === null) {
          return _ReflectConstruct(target, bag !== undefined ? [argArray[0], bag] : [argArray[0]], nt) as Blob;
        }
        let fwdBag = bag;
        if (nativeEndings && bag) {
          const bClean = _ObjectCreate(null) as Record<string, unknown>;
          if (bag.type !== undefined) bClean.type = bag.type;
          bClean.endings = "transparent";
          fwdBag = bClean as BlobPropertyBag;
        }
        const seq = makeSafeBlobPartSeq(classified.cleanParts);
        const fwd = fwdBag !== undefined ? [seq, fwdBag] : [seq];
        const b = _ReflectConstruct(target, fwd, nt) as Blob;
        applyBlobVerdict(b, classified.verdict);
        return b;
      },
    });
    const bCtorDesc = _ObjectGetOwnPropertyDescriptor(_Blob.prototype, "constructor");
    if (!bCtorDesc || bCtorDesc.configurable !== false) {
      _ObjectDefineProperty(_Blob.prototype, "constructor", {
        value: CappedBlob,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const bGlobalDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "Blob");
    if (!bGlobalDesc || bGlobalDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "Blob", {
        value: CappedBlob,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }

    if (_blobSlice) {
      const slDesc = _ObjectGetOwnPropertyDescriptor(_Blob.prototype, "slice");
      if (slDesc && typeof slDesc.value === "function" && slDesc.configurable !== false) {
        _ObjectDefineProperty(_Blob.prototype, "slice", {
          configurable: false,
          writable: false,
          enumerable: slDesc.enumerable ?? true,
          value(this: Blob, start?: unknown, end?: unknown, contentType?: unknown) {
            const s = start === undefined ? undefined : _Number(start);
            const e = end === undefined ? undefined : _Number(end);
            const ct = contentType === undefined ? undefined : _String(contentType);
            const origSize = _blobSizeGet ? _Number(_ReflectApply(_blobSizeGet, this, [])) : -1;
            const fwd =
              arguments.length >= 3
                ? [s, e, ct]
                : arguments.length === 2
                  ? [s, e]
                  : arguments.length === 1
                    ? [s]
                    : [];
            const origMime = _blobTypeGet
              ? normalizeBlobMimeType(_String(_ReflectApply(_blobTypeGet, this, [])))
              : "";
            const targetMime = ct === undefined ? "" : normalizeBlobMimeType(ct);
            const sliced = _ReflectApply(_blobSlice, this, fwd) as Blob;
            const slicedMime =
              sliced && typeof sliced === "object" && _blobTypeGet
                ? normalizeBlobMimeType(_String(_ReflectApply(_blobTypeGet, sliced, [])))
                : "";
            const retypedImage =
              (ct !== undefined && (isImageOrXmlMimeType(ct) || isImageOrXmlMimeType(targetMime))) ||
              isImageOrXmlMimeType(slicedMime);
            const retypedToEmpty =
              (isEmptyOrInvalidMimeEssence(targetMime) || isEmptyOrInvalidMimeEssence(slicedMime)) &&
              !isEmptyOrInvalidMimeEssence(origMime);
            const hasDisallowedEmptyCharset =
              (isEmptyOrInvalidMimeEssence(targetMime) && !isAllowedCssCharset(extractMimeCharset(targetMime))) ||
              (isEmptyOrInvalidMimeEssence(slicedMime) && !isAllowedCssCharset(extractMimeCharset(slicedMime)));
            if (sliced && typeof sliced === "object" && hasDisallowedEmptyCharset) {
              _ReflectApply(_WeakSetAdd, blobRasterBlocked, [sliced]);
            } else if (
              sliced &&
              typeof sliced === "object" &&
              !retypedImage &&
              !retypedToEmpty &&
              _ReflectApply(_WeakSetHas, blobRasterSafe, [this]) &&
              (s === undefined || s === 0) &&
              (e === undefined || (origSize >= 0 && e >= origSize))
            ) {
              _ReflectApply(_WeakSetAdd, blobRasterSafe, [sliced]);
            }
            return sliced;
          },
        });
      }
    }
  }

  if (_File) {
    const CappedFile: typeof File = new _Proxy(_File, {
      construct(target, argArray, newTarget): File {
        const nt = newTarget === CappedFile ? target : newTarget;
        if (argArray.length < 2) {
          return _ReflectConstruct(target, argArray, nt) as File;
        }
        const fileName = _String(argArray[1]);
        let bag: FilePropertyBag | undefined;
        let mime = "";
        if (argArray.length >= 3 && isWebIdlObject(argArray[2])) {
          const rec = argArray[2] as Record<string, unknown>;
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          if (rec.type !== undefined) {
            mime = _String(rec.type);
            clean.type = mime;
          }
          if (rec.endings !== undefined) clean.endings = _String(rec.endings);
          if (rec.lastModified !== undefined) clean.lastModified = _Number(rec.lastModified);
          bag = clean as FilePropertyBag;
        }
        const nativeEndings = bag?.endings === "native";
        const classified = classifyConstructedBlobParts(argArray[0], mime, nt !== target, nativeEndings);
        if (classified.cleanParts === null) {
          return _ReflectConstruct(target, bag !== undefined ? [argArray[0], fileName, bag] : [argArray[0], fileName], nt) as File;
        }
        let fwdBag = bag;
        if (nativeEndings && bag) {
          const fClean = _ObjectCreate(null) as Record<string, unknown>;
          if (bag.type !== undefined) fClean.type = bag.type;
          if (bag.lastModified !== undefined) fClean.lastModified = bag.lastModified;
          fClean.endings = "transparent";
          fwdBag = fClean as FilePropertyBag;
        }
        const seq = makeSafeBlobPartSeq(classified.cleanParts);
        const fwd = fwdBag !== undefined ? [seq, fileName, fwdBag] : [seq, fileName];
        const f = _ReflectConstruct(target, fwd, nt) as File;
        applyBlobVerdict(f, classified.verdict);
        return f;
      },
    });
    const fCtorDesc = _ObjectGetOwnPropertyDescriptor(_File.prototype, "constructor");
    if (!fCtorDesc || fCtorDesc.configurable !== false) {
      _ObjectDefineProperty(_File.prototype, "constructor", {
        value: CappedFile,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const fGlobalDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "File");
    if (!fGlobalDesc || fGlobalDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "File", {
        value: CappedFile,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  const wrapBodyBlobMethod = (proto: object | undefined, label: string) => {
    if (!proto || !_blobSizeGet || !_blobArrayBuffer || !_blobSlice) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, "blob");
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    const origBlob = desc.value as () => Promise<Blob>;
    _ObjectDefineProperty(proto, "blob", {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value(this: unknown) {
        if (asyncEpoch && asyncEpoch.isActive && !asyncEpoch.isActive()) {
          return new _Promise<Blob>(() => {});
        }
        const ownerEpoch = asyncEpoch ? asyncEpoch.getEpoch() : 0;
        const p = _ReflectApply(origBlob, this, []) as Promise<Blob>;
        const inspected = safePromiseThen(p, (b: Blob) => {
          if (!isAsyncEpochCurrent(ownerEpoch)) return undefined as unknown as Blob;
          if (!isNativeBlobObj(b)) return b;
          const sz = _Number(_ReflectApply(_blobSizeGet, b, []));
          if (!_isFinite(sz) || sz === 0) {
            _ReflectApply(_WeakSetAdd, blobRasterSafe, [b]);
            return b;
          }
          const mime = _blobTypeGet ? normalizeBlobMimeType(_String(_ReflectApply(_blobTypeGet, b, []))) : "";
          const headBlob = _ReflectApply(_blobSlice, b, [0, _MathMin(SVG_PROBE_BYTES, sz)]) as Blob;
          const headP = _ReflectApply(_blobArrayBuffer, headBlob, []) as Promise<ArrayBuffer>;
          return safePromiseThen(
            headP,
            (headAb: ArrayBuffer) => {
              if (!isAsyncEpochCurrent(ownerEpoch)) return undefined as unknown as Blob;
              const headBytes = new _Uint8Array(headAb);
              const needs = classifyBlobNeeds(headBytes, mime);
              const needsFullPayload = needs.needsCss || needs.needsEmptyMimeCss || needs.needsSvg;
              if (!needsFullPayload && !needs.needsRaster) {
                _ReflectApply(_WeakSetAdd, blobRasterSafe, [b]);
                return b;
              }
              if (needsFullPayload) {
                if (sz > MAX_SVG_INSPECT_BYTES) {
                  _ReflectApply(_WeakSetAdd, blobRasterBlocked, [b]);
                  return b;
                }
                const fullP = readBoundedBlobForInspect(b, MAX_SVG_INSPECT_BYTES, label);
                return safePromiseThen(
                  fullP,
                  (fullBytes: Uint8Array) => {
                    if (!isAsyncEpochCurrent(ownerEpoch)) return undefined as unknown as Blob;
                    let ok = true;
                    if (needs.needsCss && !inspectCssBlobPayload(fullBytes, mime).ok) ok = false;
                    if (ok && needs.needsEmptyMimeCss && !inspectEmptyMimeCssCandidate(fullBytes, mime).ok) ok = false;
                    if (ok && needs.needsSvg && !inspectSvgPayload(fullBytes, mime).ok) ok = false;
                    if (ok && needs.needsRaster && (sz > MAX_IMAGE_BLOB_BYTES || !isRasterBytesWithinLimit(fullBytes, false).ok)) {
                      ok = false;
                    }
                    applyBlobVerdict(b, ok ? "safe" : "blocked");
                    return b;
                  },
                  () => {
                    _ReflectApply(_WeakSetAdd, blobRasterBlocked, [b]);
                    return isAsyncEpochCurrent(ownerEpoch) ? b : (undefined as unknown as Blob);
                  },
                ) as Promise<Blob>;
              }
              if (sz > MAX_IMAGE_BLOB_BYTES) {
                _ReflectApply(_WeakSetAdd, blobRasterBlocked, [b]);
                return b;
              }
              const fullP = readBoundedBlobForInspect(b, MAX_IMAGE_BLOB_BYTES, label);
              return safePromiseThen(
                fullP,
                (fullBytes: Uint8Array) => {
                  if (!isAsyncEpochCurrent(ownerEpoch)) return undefined as unknown as Blob;
                  const check = isRasterBytesWithinLimit(fullBytes, false);
                  applyBlobVerdict(b, check.ok ? "safe" : "blocked");
                  return b;
                },
                () => {
                  _ReflectApply(_WeakSetAdd, blobRasterBlocked, [b]);
                  return isAsyncEpochCurrent(ownerEpoch) ? b : (undefined as unknown as Blob);
                },
              );
            },
            () => (isAsyncEpochCurrent(ownerEpoch) ? b : (undefined as unknown as Blob)),
          );
        }) as Promise<Blob>;
        return gateEpochPromise(inspected, ownerEpoch);
      },
    });
  };
  if (typeof Response !== "undefined") wrapBodyBlobMethod(Response.prototype, "Response.blob");
  if (typeof Request !== "undefined") wrapBodyBlobMethod(Request.prototype, "Request.blob");

  if (typeof URL !== "undefined" && _WeakRef) {
    const revokeUrlDesc = _ObjectGetOwnPropertyDescriptor(URL, "revokeObjectURL");
    const origRevokeObjectUrl =
      revokeUrlDesc && typeof revokeUrlDesc.value === "function"
        ? (revokeUrlDesc.value as (url: string) => void)
        : undefined;
    const forgetBlobUrl = (urlStr: string, callNativeRevoke: boolean): void => {
      _ReflectApply(_MapDelete, blobUrlMap, [urlStr]);
      const prevSize = _ReflectApply(_MapGet, blobUrlSizes, [urlStr]) as number | undefined;
      if (prevSize !== undefined) {
        liveBlobUrlBytes = _MathMax(0, liveBlobUrlBytes - prevSize);
        _ReflectApply(_MapDelete, blobUrlSizes, [urlStr]);
      }
      if (callNativeRevoke && origRevokeObjectUrl) {
        try {
          _ReflectApply(origRevokeObjectUrl, URL, [urlStr]);
        } catch {
          /* ignore */
        }
      }
    };
    revokeTrackedBlobUrlsImpl = (): void => {
      const urls: string[] = [];
      const keys = _ReflectApply(_MapKeys, blobUrlMap, []) as IterableIterator<string>;
      for (;;) {
        const step = _ReflectApply(_MapIterNext, keys, []) as IteratorResult<string>;
        if (step.done) break;
        pushArr(urls, step.value);
      }
      for (let i = 0; i < urls.length; i++) {
        forgetBlobUrl(urls[i], true);
      }
      liveBlobUrlBytes = 0;
    };
    const createUrlDesc = _ObjectGetOwnPropertyDescriptor(URL, "createObjectURL");
    if (createUrlDesc && typeof createUrlDesc.value === "function" && createUrlDesc.configurable !== false) {
      const origCreateObjectUrl = createUrlDesc.value as (obj: Blob | MediaSource) => string;
      _ObjectDefineProperty(URL, "createObjectURL", {
        configurable: false,
        writable: false,
        enumerable: createUrlDesc.enumerable ?? true,
        value(this: unknown, obj: Blob | MediaSource) {
          let blobSize = 0;
          const nativeBlob = isNativeBlobObj(obj);
          if (nativeBlob) {
            const blobMime = _blobTypeGet ? _String(_ReflectApply(_blobTypeGet, obj, [])) : "";
            if (isHtmlDocumentMimeType(blobMime)) {
              throw new _RangeError("URL.createObjectURL rejected HTML/XHTML document Blob.");
            }
            if (_ReflectApply(_WeakSetHas, blobRasterBlocked, [obj])) {
              throw new _RangeError("URL.createObjectURL rejected oversized or invalid raster image Blob.");
            }
            if (!_ReflectApply(_WeakSetHas, blobRasterSafe, [obj])) {
              throw new _RangeError("URL.createObjectURL rejected unverified Blob.");
            }
            const sz = _MapSizeGet ? (_ReflectApply(_MapSizeGet, blobUrlMap, []) as number) : 0;
            if (sz >= MAX_TRACKED_BLOB_URLS) {
              throw new _RangeError(
                `URL.createObjectURL active Blob URL count exceeds maximum ${MAX_TRACKED_BLOB_URLS}.`,
              );
            }
            const rawSize = _blobSizeGet ? _Number(_ReflectApply(_blobSizeGet, obj, [])) : 0;
            blobSize = _isFinite(rawSize) && rawSize > 0 ? rawSize : 0;
            if (blobSize > MAX_LIVE_BLOB_URL_BYTES || liveBlobUrlBytes + blobSize > MAX_LIVE_BLOB_URL_BYTES) {
              throw new _RangeError(
                `URL.createObjectURL cumulative live Blob URL bytes exceed maximum ${MAX_LIVE_BLOB_URL_BYTES} bytes.`,
              );
            }
          }
          const url = _String(_ReflectApply(origCreateObjectUrl, this, [obj]));
          if (nativeBlob) {
            const prevSize = _ReflectApply(_MapGet, blobUrlSizes, [url]) as number | undefined;
            if (prevSize !== undefined) {
              liveBlobUrlBytes = _MathMax(0, liveBlobUrlBytes - prevSize);
            }
            _ReflectApply(_MapSet, blobUrlMap, [url, new _WeakRef(obj)]);
            _ReflectApply(_MapSet, blobUrlSizes, [url, blobSize]);
            liveBlobUrlBytes += blobSize;
          }
          return url;
        },
      });
    }
    if (revokeUrlDesc && origRevokeObjectUrl && revokeUrlDesc.configurable !== false) {
      _ObjectDefineProperty(URL, "revokeObjectURL", {
        configurable: false,
        writable: false,
        enumerable: revokeUrlDesc.enumerable ?? true,
        value(this: unknown, url: string) {
          const urlStr = _String(url);
          forgetBlobUrl(urlStr, false);
          return _ReflectApply(origRevokeObjectUrl, this, [urlStr]);
        },
      });
    }
  }

  const recordImgBlobSrc = (img: object, rawUrl: string): void => {
    const trimmed = stripWhatwgUrlControls(rawUrl);
    const hashIdx = _ReflectApply(_StringIndexOf, trimmed, ["#"]) as number;
    const lookupUrl = hashIdx >= 0 ? (_ReflectApply(_StringSlice, trimmed, [0, hashIdx]) as string) : trimmed;
    const tracked = _ReflectApply(_MapGet, blobUrlMap, [lookupUrl]) as WeakRef<Blob> | undefined;
    if (tracked) {
      const blob = _WeakRefDeref ? (_ReflectApply(_WeakRefDeref, tracked, []) as Blob | undefined) : tracked.deref();
      let isSvg = true;
      if (blob) {
        const rawMime = _blobTypeGet ? _ReflectApply(_blobTypeGet, blob, []) : "";
        const mime = _ReflectApply(_StringToLowerCase, _String(rawMime ?? ""), []) as string;
        isSvg = !mime || isXmlMimeType(mime);
      }
      _ReflectApply(_WeakMapSet, imgBackingBlob, [img, { url: lookupUrl, ref: tracked, isSvg }]);
    } else {
      _ReflectApply(_WeakMapDelete, imgBackingBlob, [img]);
    }
  };
  const recordImgBlobSrcset = (img: object, rawSrcset: string): void => {
    const urls = parseSrcsetCandidateUrls(rawSrcset);
    let recorded: Map<string, { ref: WeakRef<Blob>; isSvg: boolean }> | null = null;
    for (let i = 0; i < urls.length; i++) {
      const trimmed = stripWhatwgUrlControls(urls[i]);
      const hashIdx = _ReflectApply(_StringIndexOf, trimmed, ["#"]) as number;
      const lookupUrl = hashIdx >= 0 ? (_ReflectApply(_StringSlice, trimmed, [0, hashIdx]) as string) : trimmed;
      const tracked = _ReflectApply(_MapGet, blobUrlMap, [lookupUrl]) as WeakRef<Blob> | undefined;
      if (!tracked) continue;
      const blob = _WeakRefDeref ? (_ReflectApply(_WeakRefDeref, tracked, []) as Blob | undefined) : tracked.deref();
      let isSvg = true;
      if (blob) {
        const rawMime = _blobTypeGet ? _ReflectApply(_blobTypeGet, blob, []) : "";
        const mime = _ReflectApply(_StringToLowerCase, _String(rawMime ?? ""), []) as string;
        isSvg = !mime || isXmlMimeType(mime);
      }
      if (!recorded) recorded = new _Map<string, { ref: WeakRef<Blob>; isSvg: boolean }>();
      _ReflectApply(_MapSet, recorded, [lookupUrl, { ref: tracked, isSvg }]);
    }
    if (recorded) {
      _ReflectApply(_WeakMapSet, imgSrcsetBlobs, [img, recorded]);
    } else {
      _ReflectApply(_WeakMapDelete, imgSrcsetBlobs, [img]);
    }
  };

  const guardUrlStringAccessor = (
    proto: object | undefined,
    prop: string,
    label: string,
    validator: (str: string, lbl: string) => void,
  ): void => {
    if (!proto) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, prop);
    if (!desc?.get || !desc.set || desc.configurable === false) return;
    const origGet = desc.get;
    const origSet = desc.set;
    _ObjectDefineProperty(proto, prop, {
      configurable: false,
      enumerable: desc.enumerable ?? true,
      get(this: unknown) {
        return _ReflectApply(origGet, this, []);
      },
      set(this: unknown, value: string) {
        const str = _String(value);
        validator(str, label);
        _ReflectApply(origSet, this, [str]);
      },
    });
  };

  if (typeof HTMLSourceElement !== "undefined") {
    guardUrlStringAccessor(HTMLSourceElement.prototype, "srcset", "HTMLSourceElement.srcset", assertSafeSrcsetValue);
    guardUrlStringAccessor(HTMLSourceElement.prototype, "src", "HTMLSourceElement.src", assertSafeDataImageUrl);
  }
  if (typeof HTMLInputElement !== "undefined") {
    guardUrlStringAccessor(HTMLInputElement.prototype, "src", "HTMLInputElement.src", assertSafeDataImageUrl);
  }
  if (typeof HTMLVideoElement !== "undefined") {
    guardUrlStringAccessor(HTMLVideoElement.prototype, "poster", "HTMLVideoElement.poster", assertSafeDataImageUrl);
  }
  if (typeof HTMLLinkElement !== "undefined") {
    guardUrlStringAccessor(HTMLLinkElement.prototype, "href", "HTMLLinkElement.href", assertSafeLinkHrefUrl);
    guardUrlStringAccessor(HTMLLinkElement.prototype, "imageSrcset", "HTMLLinkElement.imageSrcset", assertSafeSrcsetValue);
    guardUrlStringAccessor(HTMLLinkElement.prototype, "rel", "HTMLLinkElement.rel", assertSafeLinkRelValue);
    const relListDesc = _ObjectGetOwnPropertyDescriptor(HTMLLinkElement.prototype, "relList");
    if (relListDesc && relListDesc.configurable !== false) {
      // Return a frozen read-only stub (with every own method/accessor sealed) so Vite's
      // modulepreload feature-detect (`createElement("link").relList.supports("modulepreload")`)
      // succeeds while mutations cannot set resource-hint rel values or stash cross-epoch expandos.
      const sealRelListFn = (fn: unknown): void => {
        if (typeof fn !== "function") return;
        const fKeys = _ReflectOwnKeys(fn);
        for (let fi = 0; fi < fKeys.length; fi++) {
          const fk = fKeys[fi];
          const fd = _ObjectGetOwnPropertyDescriptor(fn, fk);
          if (!fd || fd.configurable === false) continue;
          try {
            if ("value" in fd) {
              _ObjectDefineProperty(fn, fk, {
                value: fd.value,
                writable: false,
                configurable: false,
                enumerable: !!fd.enumerable,
              });
            } else {
              _ObjectDefineProperty(fn, fk, {
                get: fd.get,
                set: fd.set,
                configurable: false,
                enumerable: !!fd.enumerable,
              });
            }
          } catch {
            /* ignore */
          }
        }
        try {
          if (_ObjectIsExtensible(fn)) _ObjectPreventExtensions(fn);
        } catch {
          /* ignore */
        }
      };
      const readonlyRelList = {
        supports(token: unknown) {
          return _String(token) === "modulepreload";
        },
        add() {
          throw new _RangeError("HTMLLinkElement.relList mutations are disabled in this sandbox.");
        },
        replace() {
          throw new _RangeError("HTMLLinkElement.relList mutations are disabled in this sandbox.");
        },
        toggle() {
          throw new _RangeError("HTMLLinkElement.relList mutations are disabled in this sandbox.");
        },
        remove() {},
        contains() {
          return false;
        },
        get value() {
          return "";
        },
        set value(_v: unknown) {
          throw new _RangeError("HTMLLinkElement.relList mutations are disabled in this sandbox.");
        },
      };
      const rlKeys = _ReflectOwnKeys(readonlyRelList);
      for (let ri = 0; ri < rlKeys.length; ri++) {
        const rd = _ObjectGetOwnPropertyDescriptor(readonlyRelList, rlKeys[ri]);
        if (!rd) continue;
        sealRelListFn(rd.value);
        sealRelListFn(rd.get);
        sealRelListFn(rd.set);
      }
      _ObjectFreeze(readonlyRelList);
      const relListGet = () => readonlyRelList;
      const relListSet = () => {
        throw new _RangeError("HTMLLinkElement.relList is read-only in this sandbox.");
      };
      sealRelListFn(relListGet);
      sealRelListFn(relListSet);
      _ObjectDefineProperty(HTMLLinkElement.prototype, "relList", {
        configurable: false,
        enumerable: relListDesc.enumerable ?? true,
        get: relListGet,
        set: relListSet,
      });
    }
  }
  if (typeof HTMLBodyElement !== "undefined") {
    guardUrlStringAccessor(HTMLBodyElement.prototype, "background", "HTMLBodyElement.background", assertSafeDataImageUrl);
  }
  if (typeof HTMLTableElement !== "undefined") {
    guardUrlStringAccessor(HTMLTableElement.prototype, "background", "HTMLTableElement.background", assertSafeDataImageUrl);
  }
  if (typeof HTMLTableSectionElement !== "undefined") {
    guardUrlStringAccessor(HTMLTableSectionElement.prototype, "background", "HTMLTableSectionElement.background", assertSafeDataImageUrl);
  }
  if (typeof HTMLTableRowElement !== "undefined") {
    guardUrlStringAccessor(HTMLTableRowElement.prototype, "background", "HTMLTableRowElement.background", assertSafeDataImageUrl);
  }
  if (typeof HTMLTableCellElement !== "undefined") {
    guardUrlStringAccessor(HTMLTableCellElement.prototype, "background", "HTMLTableCellElement.background", assertSafeDataImageUrl);
  }
  if (typeof HTMLObjectElement !== "undefined") {
    guardUrlStringAccessor(HTMLObjectElement.prototype, "data", "HTMLObjectElement.data", assertSafeDataImageUrl);
  }
  if (typeof HTMLEmbedElement !== "undefined") {
    guardUrlStringAccessor(HTMLEmbedElement.prototype, "src", "HTMLEmbedElement.src", assertSafeDataImageUrl);
  }

  if (typeof SVGAnimatedString !== "undefined") {
    const bvDesc = _ObjectGetOwnPropertyDescriptor(SVGAnimatedString.prototype, "baseVal");
    if (bvDesc?.get && bvDesc.set && bvDesc.configurable !== false) {
      const origGet = bvDesc.get;
      const origSet = bvDesc.set;
      _ObjectDefineProperty(SVGAnimatedString.prototype, "baseVal", {
        configurable: false,
        enumerable: bvDesc.enumerable ?? true,
        get(this: SVGAnimatedString) {
          return _ReflectApply(origGet, this, []);
        },
        set(this: SVGAnimatedString, value: string) {
          const str = _String(value);
          assertSafeDataImageUrl(str, "SVGAnimatedString.baseVal");
          _ReflectApply(origSet, this, [str]);
        },
      });
    }
  }

  if (typeof HTMLImageElement !== "undefined") {
    const imgProto = HTMLImageElement.prototype;
    const srcDesc = _ObjectGetOwnPropertyDescriptor(imgProto, "src");
    const origImgSrcGet = srcDesc?.get;
    const origImgSrcSet = srcDesc?.set;
    const origImgCurrentSrcGet = _ObjectGetOwnPropertyDescriptor(imgProto, "currentSrc")?.get;
    const origImgCompleteGet = _ObjectGetOwnPropertyDescriptor(imgProto, "complete")?.get;
    const srcsetDesc = _ObjectGetOwnPropertyDescriptor(imgProto, "srcset");
    const origImgSrcsetGet = srcsetDesc?.get;
    const origImgSrcsetSet = srcsetDesc?.set;
    if (origImgSrcGet && origImgSrcSet && srcDesc?.configurable !== false) {
      _ObjectDefineProperty(imgProto, "src", {
        configurable: false,
        enumerable: srcDesc?.enumerable ?? true,
        get(this: HTMLImageElement) {
          return _ReflectApply(origImgSrcGet, this, []);
        },
        set(this: HTMLImageElement, value: string) {
          const str = _String(value);
          assertSafeDataImageUrl(str, "HTMLImageElement.src");
          recordImgBlobSrc(this, str);
          _ReflectApply(origImgSrcSet, this, [str]);
        },
      });
    }
    if (origImgSrcsetGet && origImgSrcsetSet && srcsetDesc?.configurable !== false) {
      _ObjectDefineProperty(imgProto, "srcset", {
        configurable: false,
        enumerable: srcsetDesc?.enumerable ?? true,
        get(this: HTMLImageElement) {
          return _ReflectApply(origImgSrcsetGet, this, []);
        },
        set(this: HTMLImageElement, value: string) {
          const str = _String(value);
          assertSafeSrcsetValue(str, "HTMLImageElement.srcset");
          recordImgBlobSrcset(this, str);
          _ReflectApply(origImgSrcsetSet, this, [str]);
        },
      });
    }

    const decodeDesc = _ObjectGetOwnPropertyDescriptor(imgProto, "decode");
    if (decodeDesc && typeof decodeDesc.value === "function" && decodeDesc.configurable !== false) {
      const origDecode = decodeDesc.value as (this: HTMLImageElement) => Promise<void>;
      const origNodeParentElGetForImg =
        typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "parentElement")?.get : undefined;
      const origNodeFirstChildGetForImg =
        typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "firstChild")?.get : undefined;
      const origNodeNextSiblingGetForImg =
        typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "nextSibling")?.get : undefined;
      const origNodeTypeGetForImg =
        typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "nodeType")?.get : undefined;
      const origElLocalNameGetForImg =
        typeof Element !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Element.prototype, "localName")?.get : undefined;
      const origElGetAttributeForImg =
        typeof Element !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Element.prototype, "getAttribute")?.value : undefined;
      const origSourceSrcsetGetForImg =
        typeof HTMLSourceElement !== "undefined"
          ? _ObjectGetOwnPropertyDescriptor(HTMLSourceElement.prototype, "srcset")?.get
          : undefined;
      const MAX_PICTURE_SIBLINGS_INSPECT = 64;
      const readPictureSourceSrcsets = (
        img: HTMLImageElement,
      ): { ok: true; srcsets: string[]; key: string } | { ok: false } => {
        const srcsets: string[] = [];
        if (
          !origNodeParentElGetForImg ||
          !origNodeFirstChildGetForImg ||
          !origNodeNextSiblingGetForImg ||
          !origNodeTypeGetForImg ||
          !origElLocalNameGetForImg
        ) {
          return { ok: true, srcsets, key: "" };
        }
        let parent: unknown;
        try {
          parent = _ReflectApply(origNodeParentElGetForImg, img, []);
        } catch {
          return { ok: true, srcsets, key: "" };
        }
        if (!parent || typeof parent !== "object") return { ok: true, srcsets, key: "" };
        let parentLocal = "";
        try {
          if (_ReflectApply(origNodeTypeGetForImg, parent, []) !== 1) return { ok: true, srcsets, key: "" };
          parentLocal = _ReflectApply(
            _StringToLowerCase,
            _String(_ReflectApply(origElLocalNameGetForImg, parent, [])),
            [],
          ) as string;
        } catch {
          return { ok: true, srcsets, key: "" };
        }
        if (parentLocal !== "picture") return { ok: true, srcsets, key: "" };
        let child: unknown;
        try {
          child = _ReflectApply(origNodeFirstChildGetForImg, parent, []);
        } catch {
          return { ok: false };
        }
        let seen = 0;
        let key = "P:";
        while (child && typeof child === "object" && child !== img) {
          if (++seen > MAX_PICTURE_SIBLINGS_INSPECT) return { ok: false };
          try {
            if (_ReflectApply(origNodeTypeGetForImg, child, []) === 1) {
              const childLocal = _ReflectApply(
                _StringToLowerCase,
                _String(_ReflectApply(origElLocalNameGetForImg, child, [])),
                [],
              ) as string;
              if (childLocal === "source") {
                let ss = "";
                if (origSourceSrcsetGetForImg) {
                  try {
                    ss = _String(_ReflectApply(origSourceSrcsetGetForImg, child, []));
                  } catch {
                    ss = "";
                  }
                }
                if (!ss && typeof origElGetAttributeForImg === "function") {
                  const attr = _ReflectApply(origElGetAttributeForImg, child, ["srcset"]);
                  if (attr != null) ss = _String(attr);
                }
                if (ss) {
                  pushArr(srcsets, ss);
                  key += `${ss.length}:${ss}\u0000`;
                }
              }
            }
            child = _ReflectApply(origNodeNextSiblingGetForImg, child, []);
          } catch {
            return { ok: false };
          }
        }
        return { ok: true, srcsets, key };
      };
      const readImgSourceState = (
        img: HTMLImageElement,
      ): {
        src: string;
        currentSrc: string;
        srcset: string;
        complete: boolean;
        targetUrl: string;
        pictureOk: boolean;
        pictureSrcsets: string[];
        pictureKey: string;
      } => {
        const src = origImgSrcGet ? _String(_ReflectApply(origImgSrcGet, img, [])) : "";
        const currentSrc = origImgCurrentSrcGet ? _String(_ReflectApply(origImgCurrentSrcGet, img, [])) : "";
        const srcset = origImgSrcsetGet ? _String(_ReflectApply(origImgSrcsetGet, img, [])) : "";
        const complete = origImgCompleteGet ? Boolean(_ReflectApply(origImgCompleteGet, img, [])) : false;
        const targetUrl = currentSrc || src;
        const pic = readPictureSourceSrcsets(img);
        return {
          src,
          currentSrc,
          srcset,
          complete,
          targetUrl,
          pictureOk: pic.ok,
          pictureSrcsets: pic.ok ? pic.srcsets : [],
          pictureKey: pic.ok ? pic.key : "",
        };
      };
      const validateDecodedRasterBytes = (bytes: Uint8Array): void => {
        // SVG <img>.decode() only parses XML without allocating a raster bitmap; oversized SVG
        // rasterization is blocked on drawImage / createPattern / createImageBitmap / texImage*.
        // Rely strictly on content inspection (never spoofable MIME types).
        const check = isRasterBytesWithinLimit(bytes, true);
        if (!check.ok) {
          throw new _RangeError(`HTMLImageElement.decode rejected: ${check.reason}.`);
        }
      };
      const inFlightImgDecodes = new _WeakMap<
        object,
        { src: string; currentSrc: string; srcset: string; pictureKey: string; epoch: number; promise: Promise<void> }
      >();
      const inspectBoundedBackingBlob = (backing: Blob, maxBytes: number): Promise<number> => {
        const bytesP = readBoundedBlobForInspect(backing, maxBytes, "HTMLImageElement.decode");
        return safePromiseThen(bytesP, (bytes: Uint8Array) => {
          validateDecodedRasterBytes(bytes);
          return bytes.length;
        }) as Promise<number>;
      };
      const inspectBoundedFetchBytes = (url: string, maxBytes: number, isBlobUrl: boolean): Promise<number> => {
        if (!isBlobUrl && !allowNetworkImageInspect) {
          return _PromiseReject(new _RangeError("HTMLImageElement.decode network image inspection is disabled."));
        }
        if (!_fetch || !_ResponseOkGet) {
          return _PromiseReject(new _RangeError("HTMLImageElement.decode could not inspect image source."));
        }
        if (!_isFinite(maxBytes) || maxBytes < 4 || liveImageInspectBytes + 4 > MAX_IMAGE_BLOB_BYTES) {
          return _PromiseReject(
            new _RangeError(`HTMLImageElement.decode exceeds aggregate inspection byte budget (${MAX_IMAGE_BLOB_BYTES} bytes).`),
          );
        }
        if (activeImageInspections >= MAX_CONCURRENT_IMAGE_INSPECTIONS) {
          return _PromiseReject(
            new _RangeError(
              `HTMLImageElement.decode exceeds maximum concurrent inspections (${MAX_CONCURRENT_IMAGE_INSPECTIONS}).`,
            ),
          );
        }
        activeImageInspections++;
        let chargedBytes = 0;
        let released = false;
        let timedOut = false;
        let timerId: ReturnType<typeof setTimeout> | undefined;
        let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
        let rejectOnTimeout: ((err: Error) => void) | null = null;
        const abortToken = _ObjectCreate(null) as object;
        const release = (): void => {
          if (released) return;
          released = true;
          _ReflectApply(_MapDelete, activeImageInspectAborts, [abortToken]);
          if (timerId !== undefined && _clearTimeout) {
            try {
              _clearTimeout(timerId);
            } catch {
              /* ignore */
            }
            timerId = undefined;
          }
          activeImageInspections = _MathMax(0, activeImageInspections - 1);
          liveImageInspectBytes = _MathMax(0, liveImageInspectBytes - chargedBytes);
          chargedBytes = 0;
        };
        const init = _ObjectCreate(null) as RequestInit;
        init.credentials = isBlobUrl ? "same-origin" : "omit";
        if (!isBlobUrl) {
          init.mode = "cors";
          init.redirect = "error";
          init.referrerPolicy = "no-referrer";
        }
        const controller = _AbortController ? new _AbortController() : null;
        let signalAttached = false;
        if (controller && _abortControllerSignalGet && _abortControllerAbort) {
          try {
            init.signal = _ReflectApply(_abortControllerSignalGet, controller, []) as AbortSignal;
            signalAttached = true;
          } catch {
            /* ignore */
          }
        }
        if (imageInspectTimeoutMs > 0 && (!_setTimeout || !signalAttached)) {
          release();
          return _PromiseReject(new _RangeError("HTMLImageElement.decode could not inspect image source."));
        }
        const cancelActiveInspection = (reason: string): void => {
          timedOut = true;
          if (controller && _abortControllerAbort) {
            try {
              _ReflectApply(_abortControllerAbort, controller, []);
            } catch {
              /* ignore */
            }
          }
          if (activeReader && _ReaderCancel) {
            try {
              const cp = _ReflectApply(_ReaderCancel, activeReader, []) as Promise<void>;
              if (cp && typeof cp === "object") safePromiseThen(cp, undefined, () => {});
            } catch {
              /* ignore */
            }
          }
          release();
          if (rejectOnTimeout) {
            rejectOnTimeout(new _RangeError(reason));
          }
        };
        _ReflectApply(_MapSet, activeImageInspectAborts, [
          abortToken,
          () => cancelActiveInspection("HTMLImageElement.decode inspection aborted."),
        ]);
        return new _Promise<number>((resolve, reject) => {
          rejectOnTimeout = reject;
          if (_setTimeout && _isFinite(imageInspectTimeoutMs) && imageInspectTimeoutMs > 0) {
            timerId = _setTimeout(() => {
              cancelActiveInspection("HTMLImageElement.decode inspection timed out.");
            }, imageInspectTimeoutMs);
          }
          let resP: Promise<Response>;
          try {
            resP = _fetch(url, init);
          } catch {
            release();
            reject(new _RangeError("HTMLImageElement.decode could not inspect image source."));
            return;
          }
          const readP = safePromiseThen(
            resP,
            (res: Response) => {
              const cancelBody = (body: unknown): void => {
                if (!body || typeof body !== "object" || !_ReadableStreamGetReader || !_ReaderCancel) return;
                try {
                  const rdr = _ReflectApply(_ReadableStreamGetReader, body, []) as ReadableStreamDefaultReader<Uint8Array>;
                  const cp = _ReflectApply(_ReaderCancel, rdr, []) as Promise<void>;
                  if (cp && typeof cp === "object") safePromiseThen(cp, undefined, () => {});
                } catch {
                  /* ignore */
                }
              };
              if (timedOut) {
                if (_ResponseBodyGet) cancelBody(_ReflectApply(_ResponseBodyGet, res, []));
                throw new _RangeError("HTMLImageElement.decode inspection timed out.");
              }
              if (!_ReflectApply(_ResponseOkGet, res, [])) {
                if (_ResponseBodyGet) cancelBody(_ReflectApply(_ResponseBodyGet, res, []));
                throw new _RangeError("HTMLImageElement.decode could not inspect image source.");
              }
              if (_ResponseHeadersGet && _HeadersGet) {
                const hdrs = _ReflectApply(_ResponseHeadersGet, res, []) as Headers | null;
                if (hdrs) {
                  const clRaw = _ReflectApply(_HeadersGet, hdrs, ["content-length"]) as string | null;
                  if (clRaw !== null) {
                    const clTrimmed = _ReflectApply(_StringTrim, clRaw, []) as string;
                    if (clTrimmed.length > 0) {
                      const cl = _Number(clTrimmed);
                      if (_isFinite(cl) && (cl > maxBytes || liveImageInspectBytes + cl > MAX_IMAGE_BLOB_BYTES)) {
                        if (_ResponseBodyGet) cancelBody(_ReflectApply(_ResponseBodyGet, res, []));
                        throw new _RangeError(
                          `HTMLImageElement.decode source exceeds maximum input size (${_MathMin(maxBytes, MAX_IMAGE_BLOB_BYTES)} bytes).`,
                        );
                      }
                    }
                  }
                }
              }
              const body = _ResponseBodyGet ? _ReflectApply(_ResponseBodyGet, res, []) : null;
              if (body && typeof body === "object" && _ReadableStreamGetReader && _ReaderRead) {
                const reader = _ReflectApply(_ReadableStreamGetReader, body, []) as ReadableStreamDefaultReader<Uint8Array>;
                activeReader = reader;
                const chunks: Uint8Array[] = [];
                const chunkLens: number[] = [];
                let total = 0;
                const pump = (): Promise<Uint8Array> => {
                  const stepP = _ReflectApply(_ReaderRead, reader, []) as Promise<ReadableStreamReadResult<Uint8Array>>;
                  return safePromiseThen(stepP, (step: ReadableStreamReadResult<Uint8Array>) => {
                    if (timedOut) {
                      throw new _RangeError("HTMLImageElement.decode inspection timed out.");
                    }
                    if (step.done) {
                      const out = new _Uint8Array(total);
                      let off = 0;
                      for (let i = 0; i < chunks.length; i++) {
                        _ReflectApply(_u8Set, out, [chunks[i], off]);
                        off += chunkLens[i];
                      }
                      return out;
                    }
                    const chunk = step.value as ArrayBufferView | undefined;
                    if (chunk && _ArrayBufferIsView(chunk)) {
                      const len = _typedArrayByteLengthGet
                        ? (_ReflectApply(_typedArrayByteLengthGet, chunk, []) as number)
                        : chunk.byteLength;
                      if (len > 0) {
                        const u8 =
                          chunk instanceof _Uint8Array
                            ? chunk
                            : new _Uint8Array(
                                _typedArrayBufferGet ? (_ReflectApply(_typedArrayBufferGet, chunk, []) as ArrayBuffer) : chunk.buffer,
                                _typedArrayByteOffsetGet ? (_ReflectApply(_typedArrayByteOffsetGet, chunk, []) as number) : chunk.byteOffset,
                                len,
                              );
                        if (total + len > maxBytes || liveImageInspectBytes + len > MAX_IMAGE_BLOB_BYTES) {
                          if (_ReaderCancel) {
                            try {
                              const cp = _ReflectApply(_ReaderCancel, reader, []) as Promise<void>;
                              if (cp && typeof cp === "object") safePromiseThen(cp, undefined, () => {});
                            } catch {
                              /* ignore */
                            }
                          }
                          throw new _RangeError(
                            `HTMLImageElement.decode source exceeds maximum input size (${_MathMin(maxBytes, MAX_IMAGE_BLOB_BYTES)} bytes).`,
                          );
                        }
                        total += len;
                        chargedBytes += len;
                        liveImageInspectBytes += len;
                        pushArr(chunks, u8);
                        pushArr(chunkLens, len);
                      }
                    }
                    return pump();
                  }) as Promise<Uint8Array>;
                };
                return pump();
              }
              if (_ResponseArrayBuffer) {
                const abP = _ReflectApply(_ResponseArrayBuffer, res, []) as Promise<ArrayBuffer>;
                return safePromiseThen(abP, (ab: ArrayBuffer) => {
                  if (timedOut) {
                    throw new _RangeError("HTMLImageElement.decode inspection timed out.");
                  }
                  const abLen = _abByteLengthGet ? (_ReflectApply(_abByteLengthGet, ab, []) as number) : ab.byteLength;
                  if (abLen > maxBytes || liveImageInspectBytes + abLen > MAX_IMAGE_BLOB_BYTES) {
                    throw new _RangeError(
                      `HTMLImageElement.decode source exceeds maximum input size (${_MathMin(maxBytes, MAX_IMAGE_BLOB_BYTES)} bytes).`,
                    );
                  }
                  chargedBytes += abLen;
                  liveImageInspectBytes += abLen;
                  return new _Uint8Array(ab);
                }) as Promise<Uint8Array>;
              }
              throw new _RangeError("HTMLImageElement.decode could not inspect image source.");
            },
            () => {
              throw new _RangeError(
                timedOut
                  ? "HTMLImageElement.decode inspection timed out."
                  : "HTMLImageElement.decode could not inspect image source.",
              );
            },
          ) as Promise<Uint8Array>;
          safePromiseThen(
            readP,
            (bytes: Uint8Array) => {
              try {
                if (timedOut) {
                  throw new _RangeError("HTMLImageElement.decode inspection timed out.");
                }
                validateDecodedRasterBytes(bytes);
                resolve(bytes.length);
              } catch (err) {
                reject(err);
              } finally {
                release();
              }
            },
            (err: unknown) => {
              release();
              reject(err);
            },
          );
        });
      };
      const parseSrcsetCandidates = (srcset: string, baseUrl: string): string[] | null => {
        const urls: string[] = [];
        const len = srcset.length;
        let pos = 0;
        let parsedTokens = 0;
        const isWs = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d;
        while (pos < len) {
          while (pos < len) {
            const c = _ReflectApply(_StringCharCodeAt, srcset, [pos]) as number;
            if (!isWs(c) && c !== 0x2c) break;
            pos++;
          }
          if (pos >= len) break;
          const urlStart = pos;
          while (pos < len && !isWs(_ReflectApply(_StringCharCodeAt, srcset, [pos]) as number)) {
            pos++;
          }
          let rawUrl = _ReflectApply(_StringSlice, srcset, [urlStart, pos]) as string;
          let hadTrailingComma = false;
          while (rawUrl.length > 0 && _ReflectApply(_StringCharCodeAt, rawUrl, [rawUrl.length - 1]) === 0x2c) {
            hadTrailingComma = true;
            rawUrl = _ReflectApply(_StringSlice, rawUrl, [0, rawUrl.length - 1]) as string;
          }
          if (!hadTrailingComma) {
            let inParen = false;
            while (pos < len) {
              const ch = _ReflectApply(_StringCharCodeAt, srcset, [pos]) as number;
              pos++;
              if (ch === 0x28) {
                inParen = true;
              } else if (ch === 0x29) {
                inParen = false;
              } else if (ch === 0x2c && !inParen) {
                break;
              }
            }
          }
          if (rawUrl.length > 0) {
            if (++parsedTokens > 32 || urls.length >= 16) return null;
            let resolved = rawUrl;
            if (_URL && baseUrl) {
              try {
                const u = new _URL(rawUrl, baseUrl);
                resolved = _URLHrefGet ? _String(_ReflectApply(_URLHrefGet, u, [])) : _String(u);
              } catch {
                continue;
              }
            }
            pushArr(urls, resolved);
          }
        }
        return urls.length > 0 ? urls : null;
      };
      const assertImgSourceUnchanged = (
        img: HTMLImageElement,
        initial: { src: string; currentSrc: string; srcset: string; targetUrl: string; pictureKey: string },
        validatedUrls: string[],
      ): void => {
        const after = readImgSourceState(img);
        if (!after.pictureOk || after.src !== initial.src || after.srcset !== initial.srcset || after.pictureKey !== initial.pictureKey) {
          throw new _RangeError("HTMLImageElement.decode source changed during validation.");
        }
        if (after.currentSrc !== "") {
          let matched = false;
          for (let i = 0; i < validatedUrls.length; i++) {
            if (validatedUrls[i] === after.currentSrc) {
              matched = true;
              break;
            }
          }
          if (!matched) {
            throw new _RangeError("HTMLImageElement.decode source changed during validation.");
          }
        }
      };

      _ObjectDefineProperty(imgProto, "decode", {
        configurable: false,
        writable: false,
        enumerable: decodeDesc.enumerable ?? true,
        value(this: HTMLImageElement): Promise<void> {
          if (asyncEpoch && asyncEpoch.isActive && !asyncEpoch.isActive()) {
            return new _Promise<void>(() => {});
          }
          const ownerEpoch = asyncEpoch ? asyncEpoch.getEpoch() : 0;
          const gate = (p: Promise<void>) => gateEpochPromise(p, ownerEpoch);
          if (!this || typeof this !== "object") {
            return gate(_ReflectApply(origDecode, this, []) as Promise<void>);
          }
          let initial: {
            src: string;
            currentSrc: string;
            srcset: string;
            complete: boolean;
            targetUrl: string;
            pictureOk: boolean;
            pictureSrcsets: string[];
            pictureKey: string;
          };
          try {
            initial = readImgSourceState(this);
          } catch {
            return gate(_ReflectApply(origDecode, this, []) as Promise<void>);
          }
          if (!initial.pictureOk) {
            return gate(_PromiseReject(new _RangeError("HTMLImageElement.decode could not inspect <picture> source candidates.")));
          }
          // Coalesce concurrent decode() calls on the same image while its source state is unchanged
          // (entry is cleared immediately on settle so later calls always re-validate fresh bytes).
          const existingDecode = _ReflectApply(_WeakMapGet, inFlightImgDecodes, [this]) as
            | { src: string; currentSrc: string; srcset: string; pictureKey: string; epoch: number; promise: Promise<void> }
            | undefined;
          if (
            existingDecode &&
            existingDecode.epoch === ownerEpoch &&
            existingDecode.src === initial.src &&
            existingDecode.currentSrc === initial.currentSrc &&
            existingDecode.srcset === initial.srcset &&
            existingDecode.pictureKey === initial.pictureKey
          ) {
            return existingDecode.promise;
          }

          const primaryUrl = initial.targetUrl;
          if (!primaryUrl && !initial.srcset && initial.pictureSrcsets.length === 0) {
            return gate(_ReflectApply(origDecode, this, []) as Promise<void>);
          }
          // For already-loaded non-data/non-blob images with known intrinsic dimensions and matching src/currentSrc,
          // validate intrinsic dimensions synchronously; pending images (0x0 / !complete) MUST fetch & inspect headers first.
          if (
            primaryUrl &&
            initial.complete &&
            initial.pictureSrcsets.length === 0 &&
            (!initial.src || initial.src === primaryUrl || initial.currentSrc === primaryUrl)
          ) {
            const lowerPrimary = _ReflectApply(_StringToLowerCase, stripWhatwgUrlControls(primaryUrl), []) as string;
            const isDataOrBlob =
              (_ReflectApply(_StringStartsWith, lowerPrimary, ["data:"]) as boolean) ||
              (_ReflectApply(_StringStartsWith, lowerPrimary, ["blob:"]) as boolean);
            if (!isDataOrBlob) {
              const loadedDims = readDimPair(this, origImgNatWidthGet, origImgNatHeightGet);
              if (loadedDims) {
                try {
                  assertSourceAreaWithinLimit(this, "HTMLImageElement.decode", loadedDims);
                } catch (err) {
                  return gate(_PromiseReject(err));
                }
                return gate(_ReflectApply(origDecode, this, []) as Promise<void>);
              }
            }
          }

          const urlsToInspect: string[] = [];
          const addUniqueUrl = (u: string): void => {
            if (!u) return;
            for (let i = 0; i < urlsToInspect.length; i++) {
              if (urlsToInspect[i] === u) return;
            }
            pushArr(urlsToInspect, u);
          };
          addUniqueUrl(primaryUrl);
          addUniqueUrl(initial.src);
          let baseUri = "";
          if ((initial.srcset || initial.pictureSrcsets.length > 0) && _NodeBaseUriGet) {
            try {
              baseUri = _String(_ReflectApply(_NodeBaseUriGet, this, []));
            } catch {
              baseUri = "";
            }
          }
          if (initial.srcset) {
            const candidates = parseSrcsetCandidates(initial.srcset, baseUri);
            if (!candidates) {
              return gate(
                _PromiseReject(new _RangeError("HTMLImageElement.decode could not inspect pending srcset image source.")),
              );
            }
            for (let i = 0; i < candidates.length; i++) addUniqueUrl(candidates[i]);
          }
          for (let pi = 0; pi < initial.pictureSrcsets.length; pi++) {
            const candidates = parseSrcsetCandidates(initial.pictureSrcsets[pi], baseUri);
            if (!candidates) {
              return gate(
                _PromiseReject(
                  new _RangeError("HTMLImageElement.decode could not inspect pending <picture> srcset source."),
                ),
              );
            }
            for (let i = 0; i < candidates.length; i++) addUniqueUrl(candidates[i]);
            if (urlsToInspect.length > 32) {
              return gate(
                _PromiseReject(
                  new _RangeError("HTMLImageElement.decode <picture> source candidate count exceeded limit."),
                ),
              );
            }
          }
          if (urlsToInspect.length === 0) {
            return gate(_ReflectApply(origDecode, this, []) as Promise<void>);
          }

          // Inspect candidate URLs sequentially under a single shared aggregate byte budget (MAX_IMAGE_BLOB_BYTES)
          // so multi-candidate srcset lists cannot amplify inspection reads beyond the per-decode limit.
          let remainingDecodeBytes = MAX_IMAGE_BLOB_BYTES;
          const inspectOneUrl = (url: string): Promise<void> | null => {
            const normUrl = stripWhatwgUrlControls(url);
            const lower = _ReflectApply(_StringToLowerCase, normUrl, []) as string;
            if (_ReflectApply(_StringStartsWith, lower, ["data:"])) {
              const decoded = decodeDataUrlBytes(normUrl, remainingDecodeBytes);
              if (!decoded.ok) {
                return _PromiseReject(new _RangeError(`HTMLImageElement.decode rejected: ${decoded.reason}.`));
              }
              remainingDecodeBytes -= decoded.bytes.length;
              try {
                validateDecodedRasterBytes(decoded.bytes);
              } catch (err) {
                return _PromiseReject(err);
              }
              return null;
            }
            if (_ReflectApply(_StringStartsWith, lower, ["blob:"])) {
              let backing: Blob | undefined;
              if (_WeakRefDeref) {
                const entry = _ReflectApply(_WeakMapGet, imgBackingBlob, [this]) as
                  | { url: string; ref: WeakRef<Blob> }
                  | undefined;
                const ref =
                  (entry && entry.url === normUrl ? entry.ref : undefined) ??
                  (_ReflectApply(_MapGet, blobUrlMap, [normUrl]) as WeakRef<Blob> | undefined);
                if (ref) backing = _ReflectApply(_WeakRefDeref, ref, []) as Blob | undefined;
              }
              const lenP =
                backing && _blobSizeGet && _blobArrayBuffer
                  ? inspectBoundedBackingBlob(backing, remainingDecodeBytes)
                  : inspectBoundedFetchBytes(normUrl, remainingDecodeBytes, true);
              return safePromiseThen(lenP, (byteLen: number) => {
                remainingDecodeBytes -= byteLen;
              }) as Promise<void>;
            }
            return safePromiseThen(inspectBoundedFetchBytes(url, remainingDecodeBytes, false), (byteLen: number) => {
              remainingDecodeBytes -= byteLen;
            }) as Promise<void>;
          };

          const runFrom = (idx: number): Promise<void> | null => {
            for (let i = idx; i < urlsToInspect.length; i++) {
              const stepP = inspectOneUrl(urlsToInspect[i]);
              if (stepP) {
                const nextIdx = i + 1;
                return safePromiseThen(stepP, () => {
                  assertImgSourceUnchanged(this, initial, urlsToInspect);
                  return runFrom(nextIdx);
                }) as Promise<void>;
              }
            }
            return null;
          };

          const inspectChain = runFrom(0);
          if (!inspectChain) {
            return gate(_ReflectApply(origDecode, this, []) as Promise<void>);
          }
          const finalPromise = safePromiseThen(inspectChain, () => {
            assertImgSourceUnchanged(this, initial, urlsToInspect);
            assertSourceAreaWithinLimit(this, "HTMLImageElement.decode");
            return _ReflectApply(origDecode, this, []);
          }) as Promise<void>;
          const gatedFinalPromise = gate(finalPromise);
          const inFlightEntry = {
            src: initial.src,
            currentSrc: initial.currentSrc,
            srcset: initial.srcset,
            pictureKey: initial.pictureKey,
            epoch: ownerEpoch,
            promise: gatedFinalPromise,
          };
          _ReflectApply(_WeakMapSet, inFlightImgDecodes, [this, inFlightEntry]);
          const clearInFlight = (): void => {
            if (_ReflectApply(_WeakMapGet, inFlightImgDecodes, [this]) === inFlightEntry) {
              _ReflectApply(_WeakMapDelete, inFlightImgDecodes, [this]);
            }
          };
          safePromiseThen(finalPromise, clearInFlight, clearInFlight);
          return gatedFinalPromise;
        },
      });
    }
  }

  // Disable SVGImageElement.prototype.decode() so untrusted code cannot bypass pre-decode
  // image dimension checks or drive unkillable cross-epoch decode macrotask loops (SVGImageElement
  // is already blocked as a Canvas2D/WebGL/ImageBitmap source).
  if (typeof SVGImageElement !== "undefined" && SVGImageElement.prototype) {
    const svgImgDecodeDesc = _ObjectGetOwnPropertyDescriptor(SVGImageElement.prototype, "decode");
    if (svgImgDecodeDesc && svgImgDecodeDesc.configurable !== false) {
      const disabledSvgImageDecode = function decode(): Promise<void> {
        throw new _RangeError("SVGImageElement.decode is disabled in this sandbox.");
      };
      const fnKeys = _ReflectOwnKeys(disabledSvgImageDecode);
      for (let fi = 0; fi < fnKeys.length; fi++) {
        const fd = _ObjectGetOwnPropertyDescriptor(disabledSvgImageDecode, fnKeys[fi]);
        if (!fd || fd.configurable === false) continue;
        try {
          _ObjectDefineProperty(disabledSvgImageDecode, fnKeys[fi], {
            value: fd.value,
            writable: false,
            configurable: false,
            enumerable: !!fd.enumerable,
          });
        } catch {
          /* ignore */
        }
      }
      try {
        if (_ObjectIsExtensible(disabledSvgImageDecode)) _ObjectPreventExtensions(disabledSvgImageDecode);
      } catch {
        /* ignore */
      }
      _ObjectDefineProperty(SVGImageElement.prototype, "decode", {
        configurable: false,
        writable: false,
        enumerable: svgImgDecodeDesc.enumerable ?? true,
        value: disabledSvgImageDecode,
      });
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

  const origNodeFirstChildGet =
    typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "firstChild")?.get : undefined;
  const origNodeNextSiblingGet =
    typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "nextSibling")?.get : undefined;
  const origNodeParentElementGet =
    typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "parentElement")?.get : undefined;
  const origNodeTextContentGet =
    typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "textContent")?.get : undefined;
  const isStyleElementNode = (node: unknown): boolean => {
    if (!origNodeTypeGet || !origElementLocalNameGet || !node || typeof node !== "object") return false;
    try {
      if (_ReflectApply(origNodeTypeGet, node, []) !== 1) return false;
      return _ReflectApply(_StringToLowerCase, _String(_ReflectApply(origElementLocalNameGet, node, [])), []) === "style";
    } catch {
      return false;
    }
  };
  const getParentElementSafeGfx = (node: unknown): unknown => {
    if (!origNodeParentElementGet || !node || typeof node !== "object") return null;
    try {
      return _ReflectApply(origNodeParentElementGet, node, []);
    } catch {
      return null;
    }
  };
  const collectContainingStyleNodes = (node: unknown, includeSelf: boolean): unknown[] => {
    const out: unknown[] = [];
    let cur: unknown = includeSelf ? node : getParentElementSafeGfx(node);
    while (cur) {
      if (isStyleElementNode(cur)) pushArr(out, cur);
      cur = getParentElementSafeGfx(cur);
    }
    return out;
  };
  const buildStyleTextWithReplacement = (
    styleRoot: unknown,
    targetNode: unknown,
    replacementText: string,
    replaceElementWithText = false,
  ): string => {
    if (styleRoot === targetNode) return replacementText;
    if (!origNodeFirstChildGet || !origNodeNextSiblingGet || !origNodeTextContentGet || !origNodeTypeGet) {
      throw new _RangeError("HTMLStyleElement CSS rejected: style text inspection is unavailable.");
    }
    // Per HTML / Chromium Element::TextFromChildren, a <style>'s stylesheet is built ONLY from
    // its direct Text / CDATASection children (element descendants are ignored by the CSS parser).
    let out = "";
    let cur = _ReflectApply(origNodeFirstChildGet, styleRoot, []) as Node | null;
    while (cur) {
      let nt = 0;
      try {
        nt = _Number(_ReflectApply(origNodeTypeGet, cur, []));
      } catch {
        nt = 0;
      }
      if (cur === targetNode) {
        if (nt === 3 || nt === 4 || replaceElementWithText) {
          out += replacementText;
        }
      } else if (nt === 3 || nt === 4) {
        const t = _ReflectApply(origNodeTextContentGet, cur, []);
        if (t != null) out += _String(t);
      }
      cur = _ReflectApply(origNodeNextSiblingGet, cur, []) as Node | null;
    }
    return out;
  };
  const validateStyleAncestorsOnReplace = (
    targetNode: unknown,
    includeSelf: boolean,
    replacementText: string,
    replaceElementWithText = false,
  ): boolean => {
    const styles = collectContainingStyleNodes(targetNode, includeSelf);
    if (styles.length === 0) return false;
    for (let i = 0; i < styles.length; i++) {
      const combined = buildStyleTextWithReplacement(styles[i], targetNode, replacementText, replaceElementWithText);
      assertSafeCssDataImages(combined, "HTMLStyleElement CSS", maxDim);
    }
    return true;
  };
  const assertSafeSmilAnimValue = (valStr: string, attrLabel: string, splitList: boolean): void => {
    assertSafeCssDataImages(valStr, attrLabel, maxDim);
    assertSafeDataImageUrl(valStr, attrLabel);
    if (splitList && _ReflectApply(_StringIndexOf, valStr, [";"]) >= 0) {
      let start = 0;
      const len = valStr.length;
      while (start <= len) {
        const semi = _ReflectApply(_StringIndexOf, valStr, [";", start]) as number;
        const end = semi >= 0 ? semi : len;
        const seg = _ReflectApply(_StringTrim, _ReflectApply(_StringSlice, valStr, [start, end]), []) as string;
        if (seg.length > 0) {
          assertSafeDataImageUrl(seg, attrLabel);
        }
        if (semi < 0) break;
        start = semi + 1;
      }
    }
  };
  const isNativeObjectElement = (el: unknown): boolean => {
    if (!origElementLocalNameGet || !el || typeof el !== "object") return false;
    try {
      return _ReflectApply(origElementLocalNameGet, el, []) === "object";
    } catch {
      return false;
    }
  };
  const isNativeMetaOrBaseElement = (el: unknown): boolean => {
    if (!origElementLocalNameGet || !el || typeof el !== "object") return false;
    try {
      const local = _ReflectApply(
        _StringToLowerCase,
        _String(_ReflectApply(origElementLocalNameGet, el, [])),
        [],
      ) as string;
      return local === "meta" || local === "base";
    } catch {
      return false;
    }
  };
  const isNativeMediaElement = (el: unknown): boolean => {
    if (!origElementLocalNameGet || !el || typeof el !== "object") return false;
    try {
      const local = _ReflectApply(
        _StringToLowerCase,
        _String(_ReflectApply(origElementLocalNameGet, el, [])),
        [],
      ) as string;
      return local === "audio" || local === "video";
    } catch {
      return false;
    }
  };
  const isNativeInputElement = (el: unknown): boolean => {
    if (!origElementLocalNameGet || !el || typeof el !== "object") return false;
    try {
      const local = _ReflectApply(
        _StringToLowerCase,
        _String(_ReflectApply(origElementLocalNameGet, el, [])),
        [],
      ) as string;
      return local === "input";
    } catch {
      return false;
    }
  };
  const validateElementAttrValue = (el: unknown, attrName: string, rawVal: unknown): string | null => {
    if (isNativeMetaOrBaseElement(el)) {
      throw new _Error("Mutating <meta> or <base> attributes is disabled in untrusted frames.");
    }
    const lower = _ReflectApply(_StringToLowerCase, attrName, []) as string;
    const colonIdx = _ReflectApply(_StringLastIndexOf, lower, [":"]) as number;
    const localLower = colonIdx >= 0 ? (_ReflectApply(_StringSlice, lower, [colonIdx + 1]) as string) : lower;
    if (isNativeMediaElement(el) && (localLower === "src" || localLower === "poster")) {
      throw new _Error("Mutating <audio> or <video> media attributes is disabled in untrusted frames.");
    }
    if (localLower === "type" && isNativeInputElement(el)) {
      const valStr = _String(rawVal);
      const norm = _ReflectApply(_StringTrim, _ReflectApply(_StringToLowerCase, valStr, []), []) as string;
      if (norm === "file") {
        throw new _Error('Setting <input type="file"> is disabled in untrusted frames.');
      }
      return valStr;
    }
    if (
      localLower === "style" ||
      localLower === "mask" ||
      localLower === "filter" ||
      localLower === "clip-path" ||
      localLower === "cursor" ||
      localLower === "fill" ||
      localLower === "stroke" ||
      localLower === "marker" ||
      localLower === "marker-start" ||
      localLower === "marker-mid" ||
      localLower === "marker-end"
    ) {
      const valStr = _String(rawVal);
      assertSafeCssDataImages(valStr, `Element ${lower} attribute`, maxDim);
      if (localLower === "filter") {
        assertSafeCssPropertyValue("filter", valStr, `Element ${lower} attribute`);
      }
      return valStr;
    }
    if (localLower === "rel" && isNativeLinkElement(el)) {
      const valStr = _String(rawVal);
      assertSafeLinkRelValue(valStr, `Element ${lower} attribute`);
      return valStr;
    }
    if (localLower === "to" || localLower === "from" || localLower === "by" || localLower === "values") {
      const valStr = _String(rawVal);
      assertSafeSmilAnimValue(valStr, `Element ${lower} attribute`, localLower === "values");
      return valStr;
    }
    if (
      localLower === "src" ||
      localLower === "srcset" ||
      localLower === "href" ||
      localLower === "poster" ||
      localLower === "imagesrcset" ||
      localLower === "background" ||
      (localLower === "data" && isNativeObjectElement(el))
    ) {
      const valStr = _String(rawVal);
      if (localLower === "srcset" || localLower === "imagesrcset") {
        assertSafeSrcsetValue(valStr, `Element ${lower} attribute`);
      } else if (localLower === "href" && isNativeLinkElement(el)) {
        assertSafeLinkHrefUrl(valStr, `Element ${lower} attribute`);
      } else {
        assertSafeDataImageUrl(valStr, `Element ${lower} attribute`);
      }
      if (localLower === "src" && hasNativeGetter(el, origImgNatWidthGet)) {
        recordImgBlobSrc(el as object, valStr);
      } else if (localLower === "srcset" && hasNativeGetter(el, origImgNatWidthGet)) {
        recordImgBlobSrcset(el as object, valStr);
      }
      return valStr;
    }
    return null;
  };
  const validateAttrNodeValue = (attr: unknown, targetEl?: unknown): void => {
    if (!origAttrValueDesc?.get) return;
    const meta = readNativeAttrMeta(attr);
    if (!meta) return;
    if (isNativeMetaOrBaseElement(targetEl ?? meta.owner)) {
      throw new _Error("Mutating <meta> or <base> attributes is disabled in untrusted frames.");
    }
    const lower = _ReflectApply(_StringToLowerCase, meta.localName, []) as string;
    if (
      lower === "style" ||
      lower === "mask" ||
      lower === "filter" ||
      lower === "clip-path" ||
      lower === "cursor" ||
      lower === "fill" ||
      lower === "stroke" ||
      lower === "marker" ||
      lower === "marker-start" ||
      lower === "marker-mid" ||
      lower === "marker-end" ||
      lower === "rel" ||
      lower === "type" ||
      lower === "src" ||
      lower === "srcset" ||
      lower === "href" ||
      lower === "poster" ||
      lower === "imagesrcset" ||
      lower === "background" ||
      lower === "data" ||
      lower === "to" ||
      lower === "from" ||
      lower === "by" ||
      lower === "values"
    ) {
      const cur = _ReflectApply(origAttrValueDesc.get, attr, []);
      validateElementAttrValue(targetEl ?? meta.owner, lower, cur);
    }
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
          const validated = validateElementAttrValue(this, nameStr, value);
          if (validated !== null) {
            return _ReflectApply(origSetAttr, this, [nameStr, validated]);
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
          const validated = validateElementAttrValue(this, nameStr, value);
          if (validated !== null) {
            return _ReflectApply(origSetAttrNS, this, [nsStr, nameStr, validated]);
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
          validateAttrNodeValue(attr, this);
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
          validateAttrNodeValue(attr, this);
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

    // Removing `width`/`height` attributes from an HTMLCanvasElement resets the dimension to
    // the HTML spec default (300x150), reallocating the backing store; account for it in graphicsBudget.
    const defaultCanvasDimStr = (attrName: string): string => {
      const lower = _ReflectApply(_StringToLowerCase, attrName, []) as string;
      return lower === "height" ? "150" : "300";
    };
    const origHasAttr = _ObjectGetOwnPropertyDescriptor(elemProto, "hasAttribute")?.value as
      | ((name: string) => boolean)
      | undefined;

    const raDesc = _ObjectGetOwnPropertyDescriptor(elemProto, "removeAttribute");
    if (raDesc && typeof raDesc.value === "function" && raDesc.configurable !== false) {
      const origRemoveAttr = raDesc.value as (name: string) => void;
      _ObjectDefineProperty(elemProto, "removeAttribute", {
        configurable: false,
        writable: false,
        enumerable: true,
        value(this: Element, name: string) {
          const nameStr = _String(name);
          if (isNativeCanvas(this) && isCanvasDimAttr(nameStr)) {
            const update = prepareCanvasAttrBudget(this, nameStr, defaultCanvasDimStr(nameStr));
            try {
              const res = _ReflectApply(origRemoveAttr, this, [nameStr]);
              update.commit();
              return res;
            } catch (err) {
              update.rollback();
              throw err;
            }
          }
          return _ReflectApply(origRemoveAttr, this, [nameStr]);
        },
      });
    }

    const raNsDesc = _ObjectGetOwnPropertyDescriptor(elemProto, "removeAttributeNS");
    if (raNsDesc && typeof raNsDesc.value === "function" && raNsDesc.configurable !== false) {
      const origRemoveAttrNS = raNsDesc.value as (ns: string | null, localName: string) => void;
      _ObjectDefineProperty(elemProto, "removeAttributeNS", {
        configurable: false,
        writable: false,
        enumerable: true,
        value(this: Element, ns: string | null, localName: string) {
          const nsStr = ns == null ? null : _String(ns);
          const nameStr = _String(localName);
          if (isNativeCanvas(this) && !nsStr && isCanvasDimAttr(nameStr)) {
            const update = prepareCanvasAttrBudget(this, nameStr, defaultCanvasDimStr(nameStr));
            try {
              const res = _ReflectApply(origRemoveAttrNS, this, [nsStr, nameStr]);
              update.commit();
              return res;
            } catch (err) {
              update.rollback();
              throw err;
            }
          }
          return _ReflectApply(origRemoveAttrNS, this, [nsStr, nameStr]);
        },
      });
    }

    const ranDesc = _ObjectGetOwnPropertyDescriptor(elemProto, "removeAttributeNode");
    if (ranDesc && typeof ranDesc.value === "function" && ranDesc.configurable !== false) {
      const origRemoveAttrNode = ranDesc.value as (attr: Attr) => Attr;
      _ObjectDefineProperty(elemProto, "removeAttributeNode", {
        configurable: false,
        writable: false,
        enumerable: true,
        value(this: Element, attr: Attr) {
          const meta = isNativeCanvas(this) ? readNativeAttrMeta(attr) : null;
          if (meta && meta.owner === this && !meta.ns && isCanvasDimAttr(meta.localName)) {
            const update = prepareCanvasAttrBudget(this, meta.localName, defaultCanvasDimStr(meta.localName));
            try {
              const res = _ReflectApply(origRemoveAttrNode, this, [attr]);
              update.commit();
              return res;
            } catch (err) {
              update.rollback();
              throw err;
            }
          }
          return _ReflectApply(origRemoveAttrNode, this, [attr]);
        },
      });
    }

    const taDesc = _ObjectGetOwnPropertyDescriptor(elemProto, "toggleAttribute");
    if (taDesc && typeof taDesc.value === "function" && taDesc.configurable !== false) {
      const origToggleAttr = taDesc.value as (name: string, force?: boolean) => boolean;
      _ObjectDefineProperty(elemProto, "toggleAttribute", {
        configurable: false,
        writable: false,
        enumerable: true,
        value(this: Element, name: string, force?: boolean) {
          const nameStr = _String(name);
          const hasForce = arguments.length >= 2 && force !== undefined;
          const forceBool = hasForce ? Boolean(force) : undefined;
          const fwd = hasForce ? [nameStr, forceBool] : [nameStr];
          if (isNativeCanvas(this) && isCanvasDimAttr(nameStr)) {
            let alreadyHas = true;
            if (typeof origHasAttr === "function") {
              try {
                alreadyHas = Boolean(_ReflectApply(origHasAttr, this, [nameStr]));
              } catch {
                alreadyHas = true;
              }
            }
            const willMutate = hasForce ? (forceBool ? !alreadyHas : alreadyHas) : true;
            if (willMutate) {
              // Both removing and setting to "" reset canvas width/height to 300/150 per HTML spec.
              const update = prepareCanvasAttrBudget(this, nameStr, defaultCanvasDimStr(nameStr));
              try {
                const res = _ReflectApply(origToggleAttr, this, fwd);
                update.commit();
                return res;
              } catch (err) {
                update.rollback();
                throw err;
              }
            }
          }
          return _ReflectApply(origToggleAttr, this, fwd);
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
          // Coerce `value` to a string BEFORE reading Attr owner metadata so a hostile
          // `toString()` cannot attach a detached Attr to a <canvas>/<input>/<link>/<object>
          // after owner checks have passed. Preserve WebIDL [LegacyNullToEmptyString].
          const valStr = value === null ? "" : _String(value);
          const meta = readNativeAttrMeta(this);
          if (meta && isNativeCanvas(meta.owner) && !meta.ns && isCanvasDimAttr(meta.localName)) {
            const clamped = clampCanvasAttrValue(meta.localName, valStr);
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
          if (meta) {
            const validated = validateElementAttrValue(meta.owner, meta.localName, valStr);
            if (validated !== null) {
              _ReflectApply(origSet, this, [validated]);
              return;
            }
          }
          _ReflectApply(origSet, this, [valStr]);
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
              if (nodeType === 2 || nodeType === 1 || nodeType === 3 || nodeType === 4) {
                // Coerce `value` BEFORE reading Attr owner metadata or ancestor `<style>` nodes so a
                // hostile `toString()` cannot attach a detached Attr/Text/Element into a guarded tree
                // after checks pass.
                const coerced = value == null ? null : _String(value);
                const valStr = coerced === null ? "" : coerced;
                if (nodeType === 2) {
                  const meta = readNativeAttrMeta(this);
                  if (meta && isNativeCanvas(meta.owner) && !meta.ns && isCanvasDimAttr(meta.localName)) {
                    const clamped = clampCanvasAttrValue(meta.localName, valStr);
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
                  if (meta) {
                    const validated = validateElementAttrValue(meta.owner, meta.localName, valStr);
                    if (validated !== null) {
                      _ReflectApply(origSet, this, [validated]);
                      return;
                    }
                  }
                  _ReflectApply(origSet, this, [coerced]);
                  return;
                }
                if (prop === "textContent" && (nodeType === 1 || nodeType === 3 || nodeType === 4)) {
                  const styles = collectContainingStyleNodes(this, nodeType === 1);
                  if (styles.length > 0) {
                    for (let i = 0; i < styles.length; i++) {
                      assertSafeCssDataImages(buildStyleTextWithReplacement(styles[i], this, valStr), "HTMLStyleElement CSS", maxDim);
                    }
                    _ReflectApply(origSet, this, [valStr]);
                    return;
                  }
                } else if (prop === "nodeValue" && (nodeType === 3 || nodeType === 4)) {
                  const styles = collectContainingStyleNodes(this, false);
                  if (styles.length > 0) {
                    for (let i = 0; i < styles.length; i++) {
                      assertSafeCssDataImages(buildStyleTextWithReplacement(styles[i], this, valStr), "HTMLStyleElement CSS", maxDim);
                    }
                    _ReflectApply(origSet, this, [valStr]);
                    return;
                  }
                }
                _ReflectApply(origSet, this, [coerced]);
                return;
              }
              _ReflectApply(origSet, this, [value]);
            },
          });
        }
      }
    }

    if (typeof HTMLStyleElement !== "undefined") {
      const stTextDesc = _ObjectGetOwnPropertyDescriptor(HTMLStyleElement.prototype, "text");
      if (stTextDesc?.get && stTextDesc.set && stTextDesc.configurable !== false) {
        const origGet = stTextDesc.get;
        const origSet = stTextDesc.set;
        _ObjectDefineProperty(HTMLStyleElement.prototype, "text", {
          configurable: false,
          enumerable: stTextDesc.enumerable ?? true,
          get(this: HTMLStyleElement) {
            return _ReflectApply(origGet, this, []);
          },
          set(this: HTMLStyleElement, value: string) {
            const valStr = value == null ? "" : _String(value);
            if (!validateStyleAncestorsOnReplace(this, true, valStr)) {
              assertSafeCssDataImages(valStr, "HTMLStyleElement CSS", maxDim);
            }
            _ReflectApply(origSet, this, [valStr]);
          },
        });
      }
    }

    if (typeof HTMLElement !== "undefined") {
      const stripCrLfPrimordial = (text: string): string => {
        let out = "";
        let start = 0;
        for (let i = 0; i < text.length; i++) {
          const ch = _ReflectApply(_StringCharCodeAt, text, [i]) as number;
          if (ch === 0x0a || ch === 0x0d) {
            if (i > start) out += _ReflectApply(_StringSlice, text, [start, i]) as string;
            start = i + 1;
          }
        }
        if (start === 0) return text;
        if (start < text.length) out += _ReflectApply(_StringSlice, text, [start]) as string;
        return out;
      };
      for (const prop of ["innerText", "outerText"] as const) {
        const tDesc = _ObjectGetOwnPropertyDescriptor(HTMLElement.prototype, prop);
        if (tDesc?.get && tDesc.set && tDesc.configurable !== false) {
          const origGet = tDesc.get;
          const origSet = tDesc.set;
          _ObjectDefineProperty(HTMLElement.prototype, prop, {
            configurable: false,
            enumerable: tDesc.enumerable ?? true,
            get(this: HTMLElement) {
              return _ReflectApply(origGet, this, []);
            },
            set(this: HTMLElement, value: string) {
              // Coerce `value` BEFORE collecting ancestor `<style>` nodes so a hostile `toString()`
              // cannot move this element into a `<style>` element after checks pass.
              const valStr = value === null ? "" : _String(value);
              const styles = collectContainingStyleNodes(this, prop === "innerText");
              if (styles.length > 0) {
                // Blink's `innerText`/`outerText` setter converts CR/LF into `<br>` elements,
                // which `HTMLStyleElement` skips with zero characters when concatenating direct
                // Text children, fusing split tokens (e.g. `fil\nter:` -> `filter:`). Validate
                // both verbatim and newline-collapsed text.
                const collapsed = stripCrLfPrimordial(valStr);
                for (let i = 0; i < styles.length; i++) {
                  assertSafeCssDataImages(
                    buildStyleTextWithReplacement(styles[i], this, valStr, prop === "outerText"),
                    "HTMLStyleElement CSS",
                    maxDim,
                  );
                  if (collapsed !== valStr) {
                    assertSafeCssDataImages(
                      buildStyleTextWithReplacement(styles[i], this, collapsed, prop === "outerText"),
                      "HTMLStyleElement CSS",
                      maxDim,
                    );
                  }
                }
              }
              _ReflectApply(origSet, this, [valStr]);
            },
          });
        }
      }
    }

    if (typeof CharacterData !== "undefined" && origNodeParentElementGet) {
      const cdProto = CharacterData.prototype;
      const dataDesc = _ObjectGetOwnPropertyDescriptor(cdProto, "data");
      const origDataGet = dataDesc?.get;
      const checkParentStyle = (cd: CharacterData, nextText: string): void => {
        validateStyleAncestorsOnReplace(cd, false, nextText);
      };
      if (origDataGet && dataDesc?.set && dataDesc.configurable !== false) {
        const origDataSet = dataDesc.set;
        _ObjectDefineProperty(cdProto, "data", {
          configurable: false,
          enumerable: dataDesc.enumerable ?? true,
          get(this: CharacterData) {
            return _ReflectApply(origDataGet, this, []);
          },
          set(this: CharacterData, value: string) {
            const str = _String(value);
            checkParentStyle(this, str);
            _ReflectApply(origDataSet, this, [str]);
          },
        });
      }
      for (const m of ["appendData", "insertData", "replaceData", "deleteData"] as const) {
        const mDesc = _ObjectGetOwnPropertyDescriptor(cdProto, m);
        if (mDesc && typeof mDesc.value === "function" && mDesc.configurable !== false) {
          const origFn = mDesc.value as (...args: unknown[]) => void;
          _ObjectDefineProperty(cdProto, m, {
            configurable: false,
            writable: false,
            enumerable: mDesc.enumerable ?? true,
            value(this: CharacterData, ...args: unknown[]) {
              if (m === "deleteData") {
                if (args.length >= 2) {
                  const off = _Number(args[0]) >>> 0;
                  const cnt = _Number(args[1]) >>> 0;
                  args[0] = off;
                  args[1] = cnt;
                  const cur = origDataGet ? _String(_ReflectApply(origDataGet, this, [])) : "";
                  const nextText =
                    (_ReflectApply(_StringSlice, cur, [0, off]) as string) +
                    (_ReflectApply(_StringSlice, cur, [off + cnt]) as string);
                  checkParentStyle(this, nextText);
                }
                return _ReflectApply(origFn, this, args);
              }
              const strIdx = m === "appendData" ? 0 : m === "insertData" ? 1 : 2;
              if (args.length > strIdx) {
                // Coerce all arguments in WebIDL left-to-right order BEFORE reading `this.data`
                // so hostile `valueOf()`/`toString()` hooks cannot mutate `this.data` or move the
                // node into a `<style>` element between snapshotting `cur` and running native `origFn`.
                let nextText: string;
                if (m === "appendData") {
                  const str = _String(args[0]);
                  args[0] = str;
                  const cur = origDataGet ? _String(_ReflectApply(origDataGet, this, [])) : "";
                  nextText = cur + str;
                } else if (m === "insertData") {
                  const off = _Number(args[0]) >>> 0;
                  const str = _String(args[1]);
                  args[0] = off;
                  args[1] = str;
                  const cur = origDataGet ? _String(_ReflectApply(origDataGet, this, [])) : "";
                  nextText =
                    (_ReflectApply(_StringSlice, cur, [0, off]) as string) +
                    str +
                    (_ReflectApply(_StringSlice, cur, [off]) as string);
                } else {
                  const off = _Number(args[0]) >>> 0;
                  const cnt = _Number(args[1]) >>> 0;
                  const str = _String(args[2]);
                  args[0] = off;
                  args[1] = cnt;
                  args[2] = str;
                  const cur = origDataGet ? _String(_ReflectApply(origDataGet, this, [])) : "";
                  nextText =
                    (_ReflectApply(_StringSlice, cur, [0, off]) as string) +
                    str +
                    (_ReflectApply(_StringSlice, cur, [off + cnt]) as string);
                }
                checkParentStyle(this, nextText);
              }
              return _ReflectApply(origFn, this, args);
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
            if (map && typeof map === "object") {
              _ReflectApply(_WeakMapSet, namedNodeMapOwner, [map, this]);
            }
            return map;
          },
        });
      }
      const origNamedItem = _ObjectGetOwnPropertyDescriptor(NamedNodeMap.prototype, "item")?.value as
        | ((index: number) => Attr | null)
        | undefined;
      const resolveNamedMapOwner = (map: NamedNodeMap): object | undefined => {
        const tracked = _ReflectApply(_WeakMapGet, namedNodeMapOwner, [map]) as object | undefined;
        if (tracked) return tracked;
        if (typeof origNamedItem === "function") {
          try {
            const first = _ReflectApply(origNamedItem, map, [0]);
            const meta = readNativeAttrMeta(first);
            if (meta?.owner && typeof meta.owner === "object") return meta.owner as object;
          } catch {
            /* ignore */
          }
        }
        return undefined;
      };
      const resolveNamedMapCanvas = (map: NamedNodeMap): object | undefined => {
        const owner = resolveNamedMapOwner(map);
        return owner && isNativeCanvas(owner) ? owner : undefined;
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
              const owner = resolveNamedMapOwner(this);
              validateAttrNodeValue(attr, owner);
              const canvasOwner = owner && isNativeCanvas(owner) ? owner : undefined;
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
      for (const method of ["removeNamedItem", "removeNamedItemNS"] as const) {
        const desc = _ObjectGetOwnPropertyDescriptor(NamedNodeMap.prototype, method);
        if (desc && typeof desc.value === "function" && desc.configurable !== false) {
          const orig = desc.value as (...args: unknown[]) => Attr;
          _ObjectDefineProperty(NamedNodeMap.prototype, method, {
            configurable: false,
            writable: false,
            enumerable: true,
            value(this: NamedNodeMap, arg0: unknown, arg1?: unknown) {
              const canvasOwner = resolveNamedMapCanvas(this);
              if (method === "removeNamedItem") {
                const nameStr = _String(arg0);
                if (canvasOwner && isCanvasDimAttr(nameStr)) {
                  const update = prepareCanvasAttrBudget(canvasOwner, nameStr, defaultCanvasDimStr(nameStr));
                  try {
                    const res = _ReflectApply(orig, this, [nameStr]);
                    update.commit();
                    return res;
                  } catch (err) {
                    update.rollback();
                    throw err;
                  }
                }
                return _ReflectApply(orig, this, [nameStr]);
              }
              const nsStr = arg0 == null ? null : _String(arg0);
              const nameStr = _String(arg1);
              if (canvasOwner && !nsStr && isCanvasDimAttr(nameStr)) {
                const update = prepareCanvasAttrBudget(canvasOwner, nameStr, defaultCanvasDimStr(nameStr));
                try {
                  const res = _ReflectApply(orig, this, [nsStr, nameStr]);
                  update.commit();
                  return res;
                } catch (err) {
                  update.rollback();
                  throw err;
                }
              }
              return _ReflectApply(orig, this, [nsStr, nameStr]);
            },
          });
        }
      }
    }
  }

  // --- CSS style & stylesheet data: raster image bomb guards ---

  if (typeof CSSStyleDeclaration !== "undefined") {
    const cssProto = CSSStyleDeclaration.prototype;
    const spDesc = _ObjectGetOwnPropertyDescriptor(cssProto, "setProperty");
    const gpDesc = _ObjectGetOwnPropertyDescriptor(cssProto, "getPropertyValue");
    const origSetProperty = spDesc && typeof spDesc.value === "function" ? (spDesc.value as (p: string, v: string, prio?: string) => void) : undefined;
    const origGetPropertyValue = gpDesc && typeof gpDesc.value === "function" ? (gpDesc.value as (p: string) => string) : undefined;
    if (origSetProperty && spDesc?.configurable !== false) {
      _ObjectDefineProperty(cssProto, "setProperty", {
        configurable: false,
        writable: false,
        enumerable: spDesc?.enumerable ?? true,
        value(this: CSSStyleDeclaration, prop: unknown, value: unknown, priority?: unknown) {
          const propStr = _String(prop);
          const valStr = value == null ? "" : _String(value);
          assertSafeCssDataImages(valStr, `CSSStyleDeclaration.setProperty(${propStr})`, maxDim);
          assertSafeCssPropertyValue(propStr, valStr, `CSSStyleDeclaration.setProperty(${propStr})`);
          return arguments.length >= 3
            ? _ReflectApply(origSetProperty, this, [propStr, valStr, priority == null ? "" : _String(priority)])
            : _ReflectApply(origSetProperty, this, [propStr, valStr]);
        },
      });
    }
    const ctDesc = _ObjectGetOwnPropertyDescriptor(cssProto, "cssText");
    if (ctDesc?.get && ctDesc.set && ctDesc.configurable !== false) {
      const origGet = ctDesc.get;
      const origSet = ctDesc.set;
      _ObjectDefineProperty(cssProto, "cssText", {
        configurable: false,
        enumerable: ctDesc.enumerable ?? true,
        get(this: CSSStyleDeclaration) {
          return _ReflectApply(origGet, this, []);
        },
        set(this: CSSStyleDeclaration, value: unknown) {
          const valStr = value == null ? "" : _String(value);
          assertSafeCssDataImages(valStr, "CSSStyleDeclaration.cssText", maxDim);
          _ReflectApply(origSet, this, [valStr]);
        },
      });
    }
    if (origSetProperty && origGetPropertyValue) {
      const imageStyleProps: ReadonlyArray<readonly [string, string]> = [
        ["all", "all"],
        ["background", "background"],
        ["backgroundImage", "background-image"],
        ["borderImage", "border-image"],
        ["borderImageSource", "border-image-source"],
        ["content", "content"],
        ["cursor", "cursor"],
        ["listStyle", "list-style"],
        ["listStyleImage", "list-style-image"],
        ["mask", "mask"],
        ["maskImage", "mask-image"],
        ["maskBorder", "mask-border"],
        ["maskBorderSource", "mask-border-source"],
        ["webkitMask", "-webkit-mask"],
        ["WebkitMask", "-webkit-mask"],
        ["webkitMaskImage", "-webkit-mask-image"],
        ["WebkitMaskImage", "-webkit-mask-image"],
        ["webkitMaskBoxImage", "-webkit-mask-box-image"],
        ["WebkitMaskBoxImage", "-webkit-mask-box-image"],
        ["webkitMaskBoxImageSource", "-webkit-mask-box-image-source"],
        ["WebkitMaskBoxImageSource", "-webkit-mask-box-image-source"],
        ["webkitBoxReflect", "-webkit-box-reflect"],
        ["WebkitBoxReflect", "-webkit-box-reflect"],
        ["webkitBorderImage", "-webkit-border-image"],
        ["WebkitBorderImage", "-webkit-border-image"],
        ["webkitClipPath", "-webkit-clip-path"],
        ["WebkitClipPath", "-webkit-clip-path"],
        ["webkitFilter", "-webkit-filter"],
        ["WebkitFilter", "-webkit-filter"],
        ["webkitShapeOutside", "-webkit-shape-outside"],
        ["WebkitShapeOutside", "-webkit-shape-outside"],
        ["shapeOutside", "shape-outside"],
        ["filter", "filter"],
        ["backdropFilter", "backdrop-filter"],
        ["webkitBackdropFilter", "-webkit-backdrop-filter"],
        ["WebkitBackdropFilter", "-webkit-backdrop-filter"],
        ["boxShadow", "box-shadow"],
        ["webkitBoxShadow", "-webkit-box-shadow"],
        ["WebkitBoxShadow", "-webkit-box-shadow"],
        ["textShadow", "text-shadow"],
        ["willChange", "will-change"],
        ["clipPath", "clip-path"],
        ["offset", "offset"],
        ["offsetPath", "offset-path"],
        ["fill", "fill"],
        ["stroke", "stroke"],
        ["marker", "marker"],
        ["markerStart", "marker-start"],
        ["markerMid", "marker-mid"],
        ["markerEnd", "marker-end"],
        ["src", "src"],
        ["result", "result"],
      ];
      // Guard both CSSStyleDeclaration.prototype AND Chromium 136+ CSS sub-interface prototypes
      // (CSSStyleProperties.prototype shadows CSSStyleDeclaration.prototype on element.style and
      // CSSStyleRule.style, so property assignments would otherwise bypass CSSStyleDeclaration).
      // Dynamically discover every constructor on globalThis inheriting from CSSStyleDeclaration
      // alongside the known sub-interfaces so newer Chromium descriptor prototypes (e.g.
      // CSSFunctionDescriptors) are automatically guarded.
      const cssTargetProtos: object[] = [cssProto];
      const addCssTargetProto = (subProto: unknown): void => {
        if (!subProto || typeof subProto !== "object") return;
        for (let pi = 0; pi < cssTargetProtos.length; pi++) {
          if (cssTargetProtos[pi] === subProto) return;
        }
        cssTargetProtos[cssTargetProtos.length] = subProto;
      };
      const gRec = globalThis as Record<string, unknown>;
      for (const subName of [
        "CSSStyleProperties",
        "CSSPageDescriptors",
        "CSSPositionTryDescriptors",
        "CSSKeyframeProperties",
        "CSSFontFaceDescriptors",
        "CSSFunctionDescriptors",
      ] as const) {
        const subCtor = gRec[subName];
        if (typeof subCtor === "function") {
          addCssTargetProto((subCtor as { prototype?: unknown }).prototype);
        }
      }
      try {
        const gNames = _ObjectGetOwnPropertyNames(globalThis);
        for (let gi = 0; gi < gNames.length; gi++) {
          const gName = gNames[gi];
          if (!gName || gName.length < 4 || gName[0] !== "C" || gName[1] !== "S" || gName[2] !== "S") continue;
          const desc = _ObjectGetOwnPropertyDescriptor(globalThis, gName);
          if (!desc || !("value" in desc) || typeof desc.value !== "function") continue;
          const subProto = (desc.value as { prototype?: unknown }).prototype;
          if (!subProto || typeof subProto !== "object" || subProto === cssProto) continue;
          let walk: object | null = _ObjectGetPrototypeOf(subProto) as object | null;
          for (let hops = 0; hops < 8 && walk; hops++) {
            if (walk === cssProto) {
              addCssTargetProto(subProto);
              break;
            }
            walk = _ObjectGetPrototypeOf(walk) as object | null;
          }
        }
      } catch {
        /* ignore restricted globals */
      }
      for (let pi = 0; pi < cssTargetProtos.length; pi++) {
        const targetProto = cssTargetProtos[pi];
        for (let i = 0; i < imageStyleProps.length; i++) {
          const camel = imageStyleProps[i][0];
          const kebab = imageStyleProps[i][1];
          // Blink also resolves hyphenless `webkit-*` named property aliases (e.g. `style["webkit-mask-image"]`)
          // and leading-hyphen camelCase aliases (e.g. `style["-webkitMaskImage"]`) directly onto the live
          // `-webkit-*`/standard CSS properties.
          const names = camel === kebab ? [camel] : [camel, kebab];
          if (kebab.length > 1 && kebab[0] === "-") {
            const noLeadingHyphen = kebab.slice(1);
            if (noLeadingHyphen !== camel && noLeadingHyphen !== kebab) {
              names[names.length] = noLeadingHyphen;
            }
            if (camel.length > 0 && camel[0] !== "-") {
              const leadingHyphenCamel = `-${camel}`;
              if (leadingHyphenCamel !== kebab && leadingHyphenCamel !== noLeadingHyphen) {
                names[names.length] = leadingHyphenCamel;
              }
            }
          }
          for (let j = 0; j < names.length; j++) {
            const propName = names[j];
            const d = _ObjectGetOwnPropertyDescriptor(targetProto, propName);
            if (d && d.configurable === false) continue;
            _ObjectDefineProperty(targetProto, propName, {
              configurable: false,
              enumerable: true,
              get(this: CSSStyleDeclaration) {
                return _ReflectApply(origGetPropertyValue, this, [kebab]);
              },
              set(this: CSSStyleDeclaration, value: unknown) {
                const valStr = value == null ? "" : _String(value);
                assertSafeCssDataImages(valStr, `CSSStyleDeclaration.${propName}`, maxDim);
                assertSafeCssPropertyValue(kebab, valStr, `CSSStyleDeclaration.${propName}`);
                _ReflectApply(origSetProperty, this, [kebab, valStr]);
              },
            });
          }
        }
      }
    }
  }

  if (typeof CSSStyleSheet !== "undefined") {
    const NativeCSSStyleSheet = CSSStyleSheet;
    const sheetProto = NativeCSSStyleSheet.prototype;
    for (const method of ["insertRule", "replace", "replaceSync"] as const) {
      const desc = _ObjectGetOwnPropertyDescriptor(sheetProto, method);
      if (!desc || typeof desc.value !== "function" || desc.configurable === false) continue;
      const orig = desc.value as (...args: unknown[]) => unknown;
      _ObjectDefineProperty(sheetProto, method, {
        configurable: false,
        writable: false,
        enumerable: desc.enumerable ?? true,
        value(this: CSSStyleSheet, ruleOrText: unknown) {
          if (method === "replace" && asyncEpoch && asyncEpoch.isActive && !asyncEpoch.isActive()) {
            return new _Promise<CSSStyleSheet>(() => {});
          }
          const ownerEpoch = method === "replace" && asyncEpoch ? asyncEpoch.getEpoch() : 0;
          const cssStr = _String(ruleOrText);
          try {
            assertSafeCssDataImages(cssStr, `CSSStyleSheet.${method}`, maxDim);
            if (method === "replace" && asyncEpoch) {
              // Disallow `@import` in reused frames so `CSSStyleSheet.prototype.replace()` cannot
              // trigger asynchronous same-origin stylesheet fetches across evaluation epochs.
              const strippedCss = stripCssComments(cssStr);
              if (_ReflectApply(_RegExpExec, /@import(?![a-z0-9_-])/i, [strippedCss]) !== null || _ReflectApply(_StringIndexOf, cssStr, ["\\"]) >= 0) {
                throw new _RangeError("CSSStyleSheet.replace @import rules and CSS escapes are disabled in reused frames.");
              }
              // Neutralize any own `.then` getter on the `CSSStyleSheet` instance BEFORE invoking
              // native `replace()` because Blink's `ScriptPromiseResolver::Resolve(this)` invokes
              // `Get(this, "then")` synchronously before `gateEpochPromise`'s epoch check runs.
              if (this && typeof this === "object") {
                const ownThen = _ObjectGetOwnPropertyDescriptor(this, "then");
                if (ownThen && ownThen.configurable === false && (!("value" in ownThen) || ownThen.value !== undefined)) {
                  throw new _RangeError("CSSStyleSheet.replace rejected: non-configurable own 'then' property.");
                }
                if (!ownThen || ownThen.configurable !== false) {
                  _ObjectDefineProperty(this, "then", {
                    value: undefined,
                    writable: false,
                    configurable: false,
                    enumerable: false,
                  });
                }
              }
            }
          } catch (err) {
            if (method === "replace") return gateEpochPromise(_PromiseReject(err), ownerEpoch);
            throw err;
          }
          const fwd: unknown[] = [cssStr];
          for (let i = 1; i < arguments.length; i++) fwd[i] = arguments[i];
          const res = _ReflectApply(orig, this, fwd);
          return method === "replace" ? gateEpochPromise(res as Promise<CSSStyleSheet>, ownerEpoch) : res;
        },
      });
    }
    const addRuleDesc = _ObjectGetOwnPropertyDescriptor(sheetProto, "addRule");
    if (addRuleDesc && typeof addRuleDesc.value === "function" && addRuleDesc.configurable !== false) {
      const origAddRule = addRuleDesc.value as (...args: unknown[]) => unknown;
      _ObjectDefineProperty(sheetProto, "addRule", {
        configurable: false,
        writable: false,
        enumerable: addRuleDesc.enumerable ?? true,
        value(this: CSSStyleSheet, selector?: unknown, style?: unknown) {
          const selStr = arguments.length >= 1 ? _String(selector) : undefined;
          const styleStr = arguments.length >= 2 ? _String(style) : undefined;
          if (selStr !== undefined) assertSafeCssDataImages(selStr, "CSSStyleSheet.addRule", maxDim);
          if (styleStr !== undefined) assertSafeCssDataImages(styleStr, "CSSStyleSheet.addRule", maxDim);
          // Blink concatenates `${selector} { ${style} }` before invoking the CSS parser, so validate
          // the combined rule string as well to prevent split-argument `@import blob:` / `data:` SVG smuggling.
          assertSafeCssDataImages(
            `${selStr ?? "undefined"} { ${styleStr ?? "undefined"} }`,
            "CSSStyleSheet.addRule",
            maxDim,
          );
          const fwd: unknown[] = [];
          if (arguments.length >= 1) fwd[0] = selStr;
          if (arguments.length >= 2) fwd[1] = styleStr;
          for (let i = 2; i < arguments.length; i++) fwd[i] = arguments[i];
          return _ReflectApply(origAddRule, this, fwd);
        },
      });
    }
    const NativeMediaList = typeof MediaList !== "undefined" ? MediaList : undefined;
    const mediaListTextGet = NativeMediaList
      ? _ObjectGetOwnPropertyDescriptor(NativeMediaList.prototype, "mediaText")?.get
      : undefined;
    const isNativeMediaList = (v: unknown): boolean => {
      if (!v || typeof v !== "object" || !mediaListTextGet) return false;
      try {
        _ReflectApply(mediaListTextGet, v, []);
        return true;
      } catch {
        return false;
      }
    };
    const GuardedCSSStyleSheet: typeof CSSStyleSheet = new _Proxy(NativeCSSStyleSheet, {
      construct(target, argArray, newTarget): CSSStyleSheet {
        const nt = newTarget === GuardedCSSStyleSheet ? target : newTarget;
        if (argArray.length === 0 || argArray[0] === undefined || argArray[0] === null) {
          return _ReflectConstruct(target, [], nt) as CSSStyleSheet;
        }
        const rawInit = argArray[0];
        if (!isWebIdlObject(rawInit)) {
          throw new _TypeError("Failed to construct 'CSSStyleSheet': parameter 1 is not of type 'CSSStyleSheetInit'.");
        }
        const initRec = rawInit as Record<string, unknown>;
        if (initRec.baseURL !== undefined) {
          throw new _RangeError("CSSStyleSheet baseURL option is disabled in untrusted frames.");
        }
        const safeInit = _ObjectCreate(null) as Record<string, unknown>;
        const rawMedia = initRec.media;
        if (rawMedia !== undefined) {
          safeInit.media = isNativeMediaList(rawMedia) ? rawMedia : _String(rawMedia);
        }
        const rawDisabled = initRec.disabled;
        if (rawDisabled !== undefined) {
          safeInit.disabled = Boolean(rawDisabled);
        }
        return _ReflectConstruct(target, [safeInit], nt) as CSSStyleSheet;
      },
    });
    const ctorDesc = _ObjectGetOwnPropertyDescriptor(sheetProto, "constructor");
    if (!ctorDesc || ctorDesc.configurable !== false) {
      _ObjectDefineProperty(sheetProto, "constructor", {
        value: GuardedCSSStyleSheet,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const globalDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "CSSStyleSheet");
    if (!globalDesc || globalDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "CSSStyleSheet", {
        value: GuardedCSSStyleSheet,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    // Seal CSSStyleSheet and CSSStyleSheet.prototype so untrusted code cannot define
    // `CSSStyleSheet.prototype.then` to intercept `sheet.replace()` Promise resolution
    // across epoch resets.
    sealPlatformObject(sheetProto);
    sealPlatformObject(NativeCSSStyleSheet);
  }

  if (typeof CSSGroupingRule !== "undefined") {
    const irDesc = _ObjectGetOwnPropertyDescriptor(CSSGroupingRule.prototype, "insertRule");
    if (irDesc && typeof irDesc.value === "function" && irDesc.configurable !== false) {
      const origInsertRule = irDesc.value as (...args: unknown[]) => unknown;
      _ObjectDefineProperty(CSSGroupingRule.prototype, "insertRule", {
        configurable: false,
        writable: false,
        enumerable: irDesc.enumerable ?? true,
        value(this: CSSGroupingRule, rule: unknown) {
          const ruleStr = _String(rule);
          assertSafeCssDataImages(ruleStr, "CSSGroupingRule.insertRule", maxDim);
          const fwd: unknown[] = [ruleStr];
          for (let i = 1; i < arguments.length; i++) fwd[i] = arguments[i];
          return _ReflectApply(origInsertRule, this, fwd);
        },
      });
    }
  }

  // CSS Nesting Level 1 exposes `CSSStyleRule.prototype.insertRule` directly on `CSSStyleRule`
  // (which inherits from `CSSRule`, not `CSSGroupingRule`), so wrap it alongside `CSSGroupingRule`.
  if (typeof CSSStyleRule !== "undefined") {
    const srInsertDesc = _ObjectGetOwnPropertyDescriptor(CSSStyleRule.prototype, "insertRule");
    if (srInsertDesc && typeof srInsertDesc.value === "function" && srInsertDesc.configurable !== false) {
      const origStyleInsertRule = srInsertDesc.value as (...args: unknown[]) => unknown;
      _ObjectDefineProperty(CSSStyleRule.prototype, "insertRule", {
        configurable: false,
        writable: false,
        enumerable: srInsertDesc.enumerable ?? true,
        value(this: CSSStyleRule, rule: unknown) {
          const ruleStr = _String(rule);
          assertSafeCssDataImages(ruleStr, "CSSStyleRule.insertRule", maxDim);
          const fwd: unknown[] = [ruleStr];
          for (let i = 1; i < arguments.length; i++) fwd[i] = arguments[i];
          return _ReflectApply(origStyleInsertRule, this, fwd);
        },
      });
    }
  }

  if (typeof CSSKeyframesRule !== "undefined") {
    const arDesc = _ObjectGetOwnPropertyDescriptor(CSSKeyframesRule.prototype, "appendRule");
    if (arDesc && typeof arDesc.value === "function" && arDesc.configurable !== false) {
      const origAppendRule = arDesc.value as (rule: string) => void;
      _ObjectDefineProperty(CSSKeyframesRule.prototype, "appendRule", {
        configurable: false,
        writable: false,
        enumerable: arDesc.enumerable ?? true,
        value(this: CSSKeyframesRule, rule: unknown) {
          const ruleStr = _String(rule);
          assertSafeCssDataImages(ruleStr, "CSSKeyframesRule.appendRule", maxDim);
          return _ReflectApply(origAppendRule, this, [ruleStr]);
        },
      });
    }
  }

  const CssNamespace = (globalThis as { CSS?: Record<string, unknown> }).CSS;
  if (CssNamespace && typeof CssNamespace === "object") {
    const rpDesc = _ObjectGetOwnPropertyDescriptor(CssNamespace, "registerProperty");
    if (rpDesc && typeof rpDesc.value === "function" && rpDesc.configurable !== false) {
      const origRegisterProperty = rpDesc.value as (def: unknown) => void;
      _ObjectDefineProperty(CssNamespace, "registerProperty", {
        configurable: false,
        writable: false,
        enumerable: rpDesc.enumerable ?? true,
        value(this: unknown, def: unknown) {
          if (asyncEpoch) {
            // `CSS.registerProperty` permanently mutates the document's CSS property registry
            // with no unregister API; disable it in reused frames to prevent cross-epoch poisoning/DoS.
            throw new _Error("CSS.registerProperty is disabled in reused frames.");
          }
          if (!isWebIdlObject(def)) {
            return _ReflectApply(origRegisterProperty, this, [def]);
          }
          const rec = def as Record<string, unknown>;
          const clean = _ObjectCreate(null) as Record<string, unknown>;
          if (rec.name !== undefined) clean.name = _String(rec.name);
          if (rec.syntax !== undefined) clean.syntax = _String(rec.syntax);
          if (rec.inherits !== undefined) clean.inherits = Boolean(rec.inherits);
          if (rec.initialValue !== undefined) {
            const initStr = _String(rec.initialValue);
            assertSafeCssDataImages(initStr, "CSS.registerProperty", maxDim);
            clean.initialValue = initStr;
          }
          return _ReflectApply(origRegisterProperty, this, [clean]);
        },
      });
    }
  }

  // Guard Web Animations (`Element.prototype.animate`, `new KeyframeEffect(...)`, `KeyframeEffect.prototype.setKeyframes`)
  // so keyframe CSS values cannot inject oversized `data:` raster image URLs.
  const sanitizeAnimationKeyframes = (raw: unknown, label: string): unknown => {
    if (!isWebIdlObject(raw)) return raw;
    const sanitizeVal = (key: string, val: unknown): unknown => {
      if (key === "offset") return val == null ? null : _Number(val);
      if (val === undefined || val === null) return val;
      const s = _String(val);
      assertSafeCssDataImages(s, label, maxDim);
      assertSafeCssPropertyValue(key, s, label);
      return s;
    };
    const sanitizeFrameObj = (frame: unknown): unknown => {
      if (!isWebIdlObject(frame)) return frame;
      const rec = frame as Record<string, unknown>;
      const clean = _ObjectCreate(null) as Record<string, unknown>;
      const keys = _ObjectKeys(rec);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        clean[k] = sanitizeVal(k, rec[k]);
      }
      return clean;
    };
    const iterMethod = (raw as Record<PropertyKey, unknown>)[_SymbolIterator];
    if (typeof iterMethod === "function") {
      const frames: unknown[] = [];
      if (_ArrayIsArray(raw) && !(_ReflectApply(_ObjectHasOwn, raw, [_SymbolIterator]) as boolean)) {
        const arr = raw as unknown[];
        for (let i = 0; i < arr.length; i++) {
          pushArr(frames, sanitizeFrameObj(arr[i]));
        }
      } else {
        const iter = _ReflectApply(iterMethod as () => Iterator<unknown>, raw, []);
        while (true) {
          const step = iter.next();
          if (step.done) break;
          pushArr(frames, sanitizeFrameObj(step.value));
        }
      }
      return sealSafeArray(frames);
    }
    const rec = raw as Record<string, unknown>;
    const clean = _ObjectCreate(null) as Record<string, unknown>;
    const keys = _ObjectKeys(rec);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = rec[k];
      if (isWebIdlObject(v)) {
        const vIter = (v as Record<PropertyKey, unknown>)[_SymbolIterator];
        if (typeof vIter === "function") {
          const arr: unknown[] = [];
          if (_ArrayIsArray(v) && !(_ReflectApply(_ObjectHasOwn, v, [_SymbolIterator]) as boolean)) {
            const rawArr = v as unknown[];
            for (let j = 0; j < rawArr.length; j++) {
              pushArr(arr, sanitizeVal(k, rawArr[j]));
            }
          } else {
            const iter = _ReflectApply(vIter as () => Iterator<unknown>, v, []);
            while (true) {
              const step = iter.next();
              if (step.done) break;
              pushArr(arr, sanitizeVal(k, step.value));
            }
          }
          clean[k] = sealSafeArray(arr);
          continue;
        }
      }
      clean[k] = sanitizeVal(k, v);
    }
    return clean;
  };

  if (typeof Element !== "undefined") {
    const animDesc = _ObjectGetOwnPropertyDescriptor(Element.prototype, "animate");
    if (animDesc && typeof animDesc.value === "function" && animDesc.configurable !== false) {
      if (opts.disableElementAnimate) {
        _ObjectDefineProperty(Element.prototype, "animate", {
          configurable: false,
          writable: false,
          enumerable: animDesc.enumerable ?? true,
          value() {
            throw new _Error("Element.prototype.animate() is disabled in this sandbox.");
          },
        });
      } else {
        const origAnimate = animDesc.value as (...args: unknown[]) => unknown;
        _ObjectDefineProperty(Element.prototype, "animate", {
          configurable: false,
          writable: false,
          enumerable: animDesc.enumerable ?? true,
          value(this: Element, keyframes: unknown) {
            const cleanKf = sanitizeAnimationKeyframes(keyframes, "Element.animate");
            const fwd: unknown[] = [cleanKf];
            for (let i = 1; i < arguments.length; i++) setArrElem(fwd, i, arguments[i]);
            return _ReflectApply(origAnimate, this, fwd);
          },
        });
      }
    }
  }

  const NativeKeyframeEffect =
    typeof KeyframeEffect === "function" ? KeyframeEffect : undefined;
  if (NativeKeyframeEffect) {
    const skDesc = _ObjectGetOwnPropertyDescriptor(NativeKeyframeEffect.prototype, "setKeyframes");
    if (skDesc && typeof skDesc.value === "function" && skDesc.configurable !== false) {
      const origSetKeyframes = skDesc.value as (keyframes: unknown) => void;
      _ObjectDefineProperty(NativeKeyframeEffect.prototype, "setKeyframes", {
        configurable: false,
        writable: false,
        enumerable: skDesc.enumerable ?? true,
        value(this: KeyframeEffect, keyframes: unknown) {
          const cleanKf = sanitizeAnimationKeyframes(keyframes, "KeyframeEffect.setKeyframes");
          return _ReflectApply(origSetKeyframes, this, [cleanKf]);
        },
      });
    }
    const GuardedKeyframeEffect: typeof KeyframeEffect = new _Proxy(NativeKeyframeEffect, {
      construct(target, argArray, newTarget): KeyframeEffect {
        const nt = newTarget === GuardedKeyframeEffect ? target : newTarget;
        if (argArray.length >= 2) {
          const cleanKf = sanitizeAnimationKeyframes(argArray[1], "KeyframeEffect");
          const fwd: unknown[] = [argArray[0], cleanKf];
          for (let i = 2; i < argArray.length; i++) setArrElem(fwd, i, argArray[i]);
          return _ReflectConstruct(target, fwd, nt) as KeyframeEffect;
        }
        return _ReflectConstruct(target, argArray, nt) as KeyframeEffect;
      },
    });
    const keCtorDesc = _ObjectGetOwnPropertyDescriptor(NativeKeyframeEffect.prototype, "constructor");
    if (!keCtorDesc || keCtorDesc.configurable !== false) {
      _ObjectDefineProperty(NativeKeyframeEffect.prototype, "constructor", {
        value: GuardedKeyframeEffect,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const keGlobalDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "KeyframeEffect");
    if (!keGlobalDesc || keGlobalDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "KeyframeEffect", {
        value: GuardedKeyframeEffect,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }

  const CssStyleValCtor = (globalThis as { CSSStyleValue?: { prototype?: object } }).CSSStyleValue;
  const origCssStyleValToString = CssStyleValCtor?.prototype
    ? _ObjectGetOwnPropertyDescriptor(CssStyleValCtor.prototype, "toString")?.value
    : undefined;
  const isNativeCssStyleValue = (v: unknown): boolean => {
    if (!origCssStyleValToString || !v || typeof v !== "object") return false;
    try {
      _ReflectApply(origCssStyleValToString, v, []);
      return true;
    } catch {
      return false;
    }
  };
  const StylePropMapCtor = (globalThis as { StylePropertyMap?: { prototype?: object } }).StylePropertyMap;
  if (StylePropMapCtor?.prototype) {
    for (const method of ["set", "append"] as const) {
      const desc = _ObjectGetOwnPropertyDescriptor(StylePropMapCtor.prototype, method);
      if (!desc || typeof desc.value !== "function" || desc.configurable === false) continue;
      const orig = desc.value as (...args: unknown[]) => unknown;
      _ObjectDefineProperty(StylePropMapCtor.prototype, method, {
        configurable: false,
        writable: false,
        enumerable: desc.enumerable ?? true,
        value(this: unknown, prop: unknown) {
          const propStr = _String(prop);
          const guardedProp = normalizeCssGuardedProp(propStr);
          if (method === "append" && guardedProp) {
            throw new _RangeError(`StylePropertyMap.append(${propStr}) is disabled for compositor-effect properties.`);
          }
          if (guardedProp && arguments.length > 2) {
            throw new _RangeError(`StylePropertyMap.${method}(${propStr}) does not accept multi-value lists for compositor-effect properties.`);
          }
          const fwd: unknown[] = [propStr];
          const cssValueIndices: number[] = [];
          // Pass 1: coerce all non-CSSStyleValue arguments first so untrusted `toString`/`valueOf`
          // hooks cannot mutate an earlier `CSSUnparsedValue` after it has been inspected.
          for (let i = 1; i < arguments.length; i++) {
            const v = arguments[i];
            if (isNativeCssStyleValue(v)) {
              setArrElem(fwd, i, v);
              pushArr(cssValueIndices, i);
            } else {
              const s = _String(v);
              assertSafeCssDataImages(s, `StylePropertyMap.${method}(${propStr})`, maxDim);
              assertSafeCssPropertyValue(propStr, s, `StylePropertyMap.${method}(${propStr})`);
              setArrElem(fwd, i, s);
            }
          }
          // Pass 2: inspect all native CSSStyleValue instances after user coercions have finished,
          // and forward `fwd` directly without array spread (avoiding `Array.prototype[Symbol.iterator]`).
          for (let j = 0; j < cssValueIndices.length; j++) {
            const v = fwd[cssValueIndices[j]];
            const s = _String(_ReflectApply(origCssStyleValToString!, v, []));
            assertSafeCssDataImages(s, `StylePropertyMap.${method}(${propStr})`, maxDim);
            assertSafeCssPropertyValue(propStr, s, `StylePropertyMap.${method}(${propStr})`);
          }
          return _ReflectApply(orig, this, fwd);
        },
      });
    }
  }

  if (CssStyleValCtor) {
    for (const method of ["parse", "parseAll"] as const) {
      const desc = _ObjectGetOwnPropertyDescriptor(CssStyleValCtor, method);
      if (!desc || typeof desc.value !== "function" || desc.configurable === false) continue;
      const orig = desc.value as (prop: string, cssText: string) => unknown;
      _ObjectDefineProperty(CssStyleValCtor, method, {
        configurable: false,
        writable: false,
        enumerable: desc.enumerable ?? true,
        value(this: unknown, prop: unknown, cssText: unknown) {
          const propStr = _String(prop);
          const cssStr = _String(cssText);
          assertSafeCssDataImages(cssStr, `CSSStyleValue.${method}(${propStr})`, maxDim);
          assertSafeCssPropertyValue(propStr, cssStr, `CSSStyleValue.${method}(${propStr})`);
          return _ReflectApply(orig, this, [propStr, cssStr]);
        },
      });
    }
  }

  // --- Path2D & Canvas2D path exponential native Skia segment caps ---

  const pathSegmentCounts = new _WeakMap<object, number>();
  const pathBudgetBlocks = (segments: number): number =>
    segments <= 0 ? 0 : _MathCeil(segments / PATH2D_BUDGET_BLOCK) * PATH2D_BUDGET_BLOCK * PATH2D_BYTES_PER_SEGMENT;

  const estimateSvgPathSegments = (d: string): number => {
    if (d.length > MAX_PATH2D_SVG_STRING_CHARS) {
      throw new _RangeError(`Path2D SVG path data exceeds maximum length (${MAX_PATH2D_SVG_STRING_CHARS} chars).`);
    }
    let cmds = 0;
    let segments = 0;
    scanSvgPathData(d, (kind, tok, curCmd, argIdx) => {
      if (kind === "cmd") {
        cmds++;
        if (tok === "Z" || tok === "z") segments++;
        if (segments > MAX_PATH2D_SEGMENTS || cmds > MAX_PATH2D_SEGMENTS) return false;
        return;
      }
      if (curCmd === "H" || curCmd === "h" || curCmd === "V" || curCmd === "v" || curCmd === "") {
        segments++;
      } else if (curCmd === "M" || curCmd === "m" || curCmd === "L" || curCmd === "l" || curCmd === "T" || curCmd === "t") {
        if (argIdx % 2 === 0) segments++;
      } else if (curCmd === "Q" || curCmd === "q" || curCmd === "S" || curCmd === "s") {
        if (argIdx % 4 === 0) segments++;
      } else if (curCmd === "C" || curCmd === "c") {
        if (argIdx % 6 === 0) segments++;
      } else if (curCmd === "A" || curCmd === "a") {
        // Blink decomposes an elliptical arc into up to 4 cubic Bezier segments in Skia.
        if (argIdx % 7 === 0) segments += 4;
      } else {
        segments++;
      }
      if (segments > MAX_PATH2D_SEGMENTS) return false;
    });
    const est = _MathMax(cmds, segments);
    if (est > MAX_PATH2D_SEGMENTS) {
      throw new _RangeError(`Path2D segment count (${est}) exceeds maximum ${MAX_PATH2D_SEGMENTS}.`);
    }
    return est;
  };

  const preparePathIncrement = (target: object, delta: number, label: string) => {
    const prev = (_ReflectApply(_WeakMapGet, pathSegmentCounts, [target]) as number | undefined) ?? 0;
    const next = prev + delta;
    if (!_isFinite(next) || next > MAX_PATH2D_SEGMENTS) {
      throw new _RangeError(`${label} exceeds maximum path segments (${MAX_PATH2D_SEGMENTS}).`);
    }
    const prevBytes = pathBudgetBlocks(prev);
    const nextBytes = pathBudgetBlocks(next);
    const budgetUpdate =
      nextBytes !== prevBytes ? graphicsBudget.prepareObjectUpdate(target, nextBytes, label) : null;
    return {
      commit() {
        const cur = (_ReflectApply(_WeakMapGet, pathSegmentCounts, [target]) as number | undefined) ?? 0;
        if (cur !== prev) {
          // Defense in depth: if any re-entrant path mutation occurred despite arg coercion,
          // accumulate onto the current count instead of overwriting with the stale `next`.
          const merged = cur + delta;
          budgetUpdate?.rollback();
          if (!_isFinite(merged) || merged > MAX_PATH2D_SEGMENTS) {
            _ReflectApply(_WeakMapSet, pathSegmentCounts, [target, MAX_PATH2D_SEGMENTS]);
            throw new _RangeError(`${label} exceeds maximum path segments (${MAX_PATH2D_SEGMENTS}).`);
          }
          const mergedBytes = pathBudgetBlocks(merged);
          const syncUpdate = graphicsBudget.prepareObjectUpdate(target, mergedBytes, label);
          syncUpdate.commit();
          _ReflectApply(_WeakMapSet, pathSegmentCounts, [target, merged]);
          return;
        }
        budgetUpdate?.commit();
        _ReflectApply(_WeakMapSet, pathSegmentCounts, [target, next]);
      },
      rollback() {
        budgetUpdate?.rollback();
      },
    };
  };

  const sanitizeDomPointRadii = (raw: unknown): unknown => {
    if (raw === undefined) return undefined;
    if (typeof raw === "number") return raw;
    if (!isWebIdlObject(raw)) return _Number(raw);
    const rec = raw as Record<string, unknown>;
    // DOMPointInit (`{ x, y }`) vs iterable sequence of up to 4 radii.
    const iterFn = (raw as Record<PropertyKey, unknown>)[_SymbolIterator];
    if (typeof iterFn === "function") {
      const iter = _ReflectApply(iterFn as () => Iterator<unknown>, raw, []);
      const arr: unknown[] = [];
      // Canvas roundRect rejects > 4 radii with RangeError; collect up to 5 so native error matches.
      while (arr.length < 5) {
        const step = iter.next();
        if (step.done) break;
        const item = step.value;
        if (isWebIdlObject(item)) {
          const pt = item as Record<string, unknown>;
          const cleanPt = _ObjectCreate(null) as Record<string, unknown>;
          if (pt.x !== undefined) cleanPt.x = _Number(pt.x);
          if (pt.y !== undefined) cleanPt.y = _Number(pt.y);
          pushArr(arr, cleanPt);
        } else {
          pushArr(arr, _Number(item));
        }
      }
      return sealSafeArray(arr);
    }
    const cleanPt = _ObjectCreate(null) as Record<string, unknown>;
    if (rec.x !== undefined) cleanPt.x = _Number(rec.x);
    if (rec.y !== undefined) cleanPt.y = _Number(rec.y);
    return cleanPt;
  };

  const sanitizeDomMatrix2DInit = (raw: unknown): unknown => {
    if (!isWebIdlObject(raw)) return raw;
    const rec = raw as Record<string, unknown>;
    const clean = _ObjectCreate(null) as Record<string, unknown>;
    const numKeys = [
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
      "m11",
      "m12",
      "m13",
      "m14",
      "m21",
      "m22",
      "m23",
      "m24",
      "m31",
      "m32",
      "m33",
      "m34",
      "m41",
      "m42",
      "m43",
      "m44",
    ] as const;
    for (let ni = 0; ni < numKeys.length; ni++) {
      const numKey = numKeys[ni];
      const v = rec[numKey];
      if (v !== undefined) clean[numKey] = _Number(v);
    }
    if (rec.is2D !== undefined) clean.is2D = _Boolean(rec.is2D);
    return clean;
  };

  const coercePathMethodArgs = (method: string, rawArgs: IArguments): unknown[] => {
    const argc = rawArgs.length;
    if (method === "closePath") return [];
    const out: unknown[] = [];
    if (method === "arc") {
      for (let k = 0; k < argc && k < 6; k++) {
        out[k] = k === 5 ? _Boolean(rawArgs[k]) : _Number(rawArgs[k]);
      }
      return out;
    }
    if (method === "ellipse") {
      for (let k = 0; k < argc && k < 8; k++) {
        out[k] = k === 7 ? _Boolean(rawArgs[k]) : _Number(rawArgs[k]);
      }
      return out;
    }
    if (method === "roundRect") {
      for (let k = 0; k < argc && k < 4; k++) out[k] = _Number(rawArgs[k]);
      if (argc >= 5) out[4] = sanitizeDomPointRadii(rawArgs[4]);
      return out;
    }
    const maxNumeric = method === "bezierCurveTo" ? 6 : method === "arcTo" ? 5 : method === "quadraticCurveTo" || method === "rect" ? 4 : 2;
    for (let k = 0; k < argc && k < maxNumeric; k++) {
      out[k] = _Number(rawArgs[k]);
    }
    return out;
  };

  const PATH_CMD_COSTS: ReadonlyArray<readonly [string, number]> = [
    ["moveTo", 1],
    ["lineTo", 1],
    ["closePath", 1],
    ["quadraticCurveTo", 2],
    ["bezierCurveTo", 3],
    ["arcTo", 4],
    ["arc", 4],
    ["ellipse", 4],
    ["rect", 5],
    ["roundRect", 9],
  ];

  const trackedPath2Ds = new _WeakSet<object>();
  let isNativePath2DObject = (_v: unknown): _v is Path2D => false;
  type CanvasClipState = {
    retainer: object;
    stack: number[];
    dashStack: number[];
    totalSegs: number;
    totalDashBytes: number;
  };
  const ctxClipStates = new _WeakMap<object, CanvasClipState>();
  const MAX_CANVAS_CLIP_STACK_DEPTH = 512;
  const MAX_CANVAS_LINE_DASH_SEGMENTS = 64;
  const CANVAS_STATE_SAVE_BYTES = 1024;
  const ctxRetainedBytes = (st: CanvasClipState): number =>
    pathBudgetBlocks(st.totalSegs) + st.totalDashBytes + _MathMax(0, st.stack.length - 1) * CANVAS_STATE_SAVE_BYTES;
  const getCtxClipState = (ctx: object): CanvasClipState => {
    let st = _ReflectApply(_WeakMapGet, ctxClipStates, [ctx]) as CanvasClipState | undefined;
    if (!st) {
      const stack: number[] = [];
      pushArr(stack, 0);
      const dashStack: number[] = [];
      pushArr(dashStack, 0);
      st = { retainer: _ObjectCreate(null) as object, stack, dashStack, totalSegs: 0, totalDashBytes: 0 };
      _ReflectApply(_WeakMapSet, ctxClipStates, [ctx, st]);
    }
    return st;
  };
  const resetCtxClipState = (ctx: object): void => {
    const st = _ReflectApply(_WeakMapGet, ctxClipStates, [ctx]) as CanvasClipState | undefined;
    if (!st) return;
    graphicsBudget.releaseObject(st.retainer);
    st.stack.length = 0;
    pushArr(st.stack, 0);
    st.dashStack.length = 0;
    pushArr(st.dashStack, 0);
    st.totalSegs = 0;
    st.totalDashBytes = 0;
  };
  onCanvas2dReset = (ctx: object): void => {
    _ReflectApply(_WeakMapSet, pathSegmentCounts, [ctx, 0]);
    graphicsBudget.releaseObject(ctx);
    resetCtxClipState(ctx);
  };

  const wrapPathBuilderMethods = (proto: object | undefined, labelPrefix: string, isCanvas2D: boolean) => {
    if (!proto) return;
    if (isCanvas2D) {
      const bpDesc = _ObjectGetOwnPropertyDescriptor(proto, "beginPath");
      if (bpDesc && typeof bpDesc.value === "function" && bpDesc.configurable !== false) {
        const origBegin = bpDesc.value as () => void;
        _ObjectDefineProperty(proto, "beginPath", {
          configurable: false,
          writable: false,
          enumerable: bpDesc.enumerable ?? true,
          value(this: unknown) {
            const r = _ReflectApply(origBegin, this, arguments);
            if (this && typeof this === "object") {
              _ReflectApply(_WeakMapSet, pathSegmentCounts, [this, 0]);
              graphicsBudget.releaseObject(this);
            }
            return r;
          },
        });
      }
      // Track `clip()` / `save()` / `restore()` / `reset()` because Blink's `ClipList` retains
      // clipped `SkPath` objects across `beginPath()` and `Path2D` GC until `restore()`/`reset()`.
      const clipDesc = _ObjectGetOwnPropertyDescriptor(proto, "clip");
      if (clipDesc && typeof clipDesc.value === "function" && clipDesc.configurable !== false) {
        const origClip = clipDesc.value as (...args: unknown[]) => void;
        _ObjectDefineProperty(proto, "clip", {
          configurable: false,
          writable: false,
          enumerable: clipDesc.enumerable ?? true,
          value(this: unknown) {
            if (!this || typeof this !== "object") {
              return _ReflectApply(origClip, this, arguments);
            }
            const argc = arguments.length;
            const arg0 = argc >= 1 ? arguments[0] : undefined;
            const isPath2dArg =
              arg0 !== null &&
              arg0 !== undefined &&
              typeof arg0 === "object" &&
              (_ReflectApply(_WeakSetHas, trackedPath2Ds, [arg0]) || isNativePath2DObject(arg0));
            const fwd: unknown[] = [];
            if (isPath2dArg) {
              fwd[0] = arg0;
              if (argc >= 2 && arguments[1] !== undefined) {
                fwd[1] = _String(arguments[1]);
              }
            } else if (argc >= 1 && arg0 !== undefined) {
              fwd[0] = _String(arg0);
            }
            const segCost = isPath2dArg
              ? _ReflectApply(_WeakSetHas, trackedPath2Ds, [arg0 as object])
                ? _MathMax(1, (_ReflectApply(_WeakMapGet, pathSegmentCounts, [arg0 as object]) as number | undefined) ?? 1)
                : MAX_PATH2D_SEGMENTS
              : _MathMax(1, (_ReflectApply(_WeakMapGet, pathSegmentCounts, [this]) as number | undefined) ?? 0);
            const st = getCtxClipState(this);
            const nextTotal = st.totalSegs + segCost;
            if (!_isFinite(nextTotal) || nextTotal > MAX_PATH2D_SEGMENTS) {
              throw new _RangeError(
                `${labelPrefix}.clip exceeds maximum retained clip path segments (${MAX_PATH2D_SEGMENTS}).`,
              );
            }
            const nextBytes =
              pathBudgetBlocks(nextTotal) +
              st.totalDashBytes +
              _MathMax(0, st.stack.length - 1) * CANVAS_STATE_SAVE_BYTES;
            const update = graphicsBudget.prepareObjectUpdate(st.retainer, nextBytes, `${labelPrefix}.clip`);
            try {
              const res = _ReflectApply(origClip, this, fwd);
              update.commit();
              st.stack[st.stack.length - 1] = (st.stack[st.stack.length - 1] ?? 0) + segCost;
              st.totalSegs = nextTotal;
              return res;
            } catch (err) {
              update.rollback();
              throw err;
            }
          },
        });
      }
      const dashDesc = _ObjectGetOwnPropertyDescriptor(proto, "setLineDash");
      if (dashDesc && typeof dashDesc.value === "function" && dashDesc.configurable !== false) {
        const origSetLineDash = dashDesc.value as (segments: number[]) => void;
        _ObjectDefineProperty(proto, "setLineDash", {
          configurable: false,
          writable: false,
          enumerable: dashDesc.enumerable ?? true,
          value(this: unknown) {
            if (!this || typeof this !== "object" || arguments.length < 1) {
              return _ReflectApply(origSetLineDash, this, arguments);
            }
            const rawSegments = arguments[0];
            if (rawSegments == null || (typeof rawSegments !== "object" && typeof rawSegments !== "function")) {
              throw new _TypeError(`${labelPrefix}.setLineDash segments must be an iterable sequence.`);
            }
            const iterFn = (rawSegments as Record<PropertyKey, unknown>)[_SymbolIterator];
            if (typeof iterFn !== "function") {
              throw new _TypeError(`${labelPrefix}.setLineDash segments must be an iterable sequence.`);
            }
            const iter = _ReflectApply(iterFn as () => Iterator<unknown>, rawSegments, []);
            const nextFn = iter && typeof iter === "object" ? (iter as Iterator<unknown>).next : undefined;
            if (typeof nextFn !== "function") {
              throw new _TypeError(`${labelPrefix}.setLineDash segments iterator must provide a next() method.`);
            }
            const clean: number[] = [];
            let allValid = true;
            for (;;) {
              const step = _ReflectApply(nextFn, iter, []) as IteratorResult<unknown>;
              if (step.done) break;
              if (clean.length >= MAX_CANVAS_LINE_DASH_SEGMENTS) {
                try {
                  iter.return?.();
                } catch {
                  /* ignore */
                }
                throw new _RangeError(
                  `${labelPrefix}.setLineDash exceeds maximum segment count (${MAX_CANVAS_LINE_DASH_SEGMENTS}).`,
                );
              }
              const val = _Number(step.value);
              if (!_isFinite(val) || val < 0) allValid = false;
              pushArr(clean, val);
            }
            if (!allValid) {
              // Per HTML Canvas spec, non-finite or negative segments are ignored without changing state.
              return _ReflectApply(origSetLineDash, this, [sealSafeArray(clean)]);
            }
            const st = getCtxClipState(this);
            const topIdx = st.dashStack.length - 1;
            const prevDashBytes = st.dashStack[topIdx] ?? 0;
            // Per HTML Canvas §4.12.5.1.11, odd-length dash lists are doubled in native storage.
            const storedLen = clean.length === 0 ? 0 : clean.length % 2 === 1 ? clean.length * 2 : clean.length;
            const nextDashBytes = storedLen * 8;
            const nextTotalDash = _MathMax(0, st.totalDashBytes - prevDashBytes + nextDashBytes);
            const nextBytes =
              pathBudgetBlocks(st.totalSegs) +
              nextTotalDash +
              _MathMax(0, st.stack.length - 1) * CANVAS_STATE_SAVE_BYTES;
            const update = graphicsBudget.prepareObjectUpdate(st.retainer, nextBytes, `${labelPrefix}.setLineDash`);
            try {
              const res = _ReflectApply(origSetLineDash, this, [sealSafeArray(clean)]);
              update.commit();
              setArrElem(st.dashStack, topIdx, nextDashBytes);
              st.totalDashBytes = nextTotalDash;
              return res;
            } catch (err) {
              update.rollback();
              throw err;
            }
          },
        });
      }
      const saveDesc = _ObjectGetOwnPropertyDescriptor(proto, "save");
      if (saveDesc && typeof saveDesc.value === "function" && saveDesc.configurable !== false) {
        const origSave = saveDesc.value as () => void;
        _ObjectDefineProperty(proto, "save", {
          configurable: false,
          writable: false,
          enumerable: saveDesc.enumerable ?? true,
          value(this: unknown) {
            if (!this || typeof this !== "object") {
              return _ReflectApply(origSave, this, arguments);
            }
            const st = getCtxClipState(this);
            if (st.stack.length >= MAX_CANVAS_CLIP_STACK_DEPTH) {
              throw new _RangeError(
                `${labelPrefix}.save exceeds maximum state stack depth (${MAX_CANVAS_CLIP_STACK_DEPTH}).`,
              );
            }
            const curDash = st.dashStack[st.dashStack.length - 1] ?? 0;
            const nextTotalDash = st.totalDashBytes + curDash;
            const nextBytes =
              pathBudgetBlocks(st.totalSegs) + nextTotalDash + st.stack.length * CANVAS_STATE_SAVE_BYTES;
            const update = graphicsBudget.prepareObjectUpdate(st.retainer, nextBytes, `${labelPrefix}.save`);
            try {
              const res = _ReflectApply(origSave, this, []);
              update.commit();
              pushArr(st.stack, 0);
              pushArr(st.dashStack, curDash);
              st.totalDashBytes = nextTotalDash;
              return res;
            } catch (err) {
              update.rollback();
              throw err;
            }
          },
        });
      }
      const restoreDesc = _ObjectGetOwnPropertyDescriptor(proto, "restore");
      if (restoreDesc && typeof restoreDesc.value === "function" && restoreDesc.configurable !== false) {
        const origRestore = restoreDesc.value as () => void;
        _ObjectDefineProperty(proto, "restore", {
          configurable: false,
          writable: false,
          enumerable: restoreDesc.enumerable ?? true,
          value(this: unknown) {
            const res = _ReflectApply(origRestore, this, []);
            if (this && typeof this === "object") {
              const st = _ReflectApply(_WeakMapGet, ctxClipStates, [this]) as CanvasClipState | undefined;
              if (st && st.stack.length > 1) {
                const popped = st.stack[st.stack.length - 1] ?? 0;
                st.stack.length -= 1;
                const poppedDash = st.dashStack[st.dashStack.length - 1] ?? 0;
                if (st.dashStack.length > 1) st.dashStack.length -= 1;
                st.totalSegs = _MathMax(0, st.totalSegs - popped);
                st.totalDashBytes = _MathMax(0, st.totalDashBytes - poppedDash);
                const retained = ctxRetainedBytes(st);
                if (retained === 0) {
                  graphicsBudget.releaseObject(st.retainer);
                } else {
                  const shrink = graphicsBudget.prepareObjectUpdate(
                    st.retainer,
                    retained,
                    `${labelPrefix}.restore`,
                  );
                  shrink.commit();
                }
              }
            }
            return res;
          },
        });
      }
      const resetDesc = _ObjectGetOwnPropertyDescriptor(proto, "reset");
      if (resetDesc && typeof resetDesc.value === "function" && resetDesc.configurable !== false) {
        const origReset = resetDesc.value as () => void;
        _ObjectDefineProperty(proto, "reset", {
          configurable: false,
          writable: false,
          enumerable: resetDesc.enumerable ?? true,
          value(this: unknown) {
            const res = _ReflectApply(origReset, this, []);
            if (this && typeof this === "object") {
              _ReflectApply(_WeakMapSet, pathSegmentCounts, [this, 0]);
              graphicsBudget.releaseObject(this);
              resetCtxClipState(this);
            }
            return res;
          },
        });
      }
    }
    for (let i = 0; i < PATH_CMD_COSTS.length; i++) {
      const method = PATH_CMD_COSTS[i][0];
      const cost = PATH_CMD_COSTS[i][1];
      const desc = _ObjectGetOwnPropertyDescriptor(proto, method);
      if (!desc || typeof desc.value !== "function" || desc.configurable === false) continue;
      const orig = desc.value as (...args: unknown[]) => unknown;
      _ObjectDefineProperty(proto, method, {
        configurable: false,
        writable: false,
        enumerable: desc.enumerable ?? true,
        value(this: unknown) {
          if (!this || typeof this !== "object") {
            return _ReflectApply(orig, this, arguments);
          }
          // Coerce all WebIDL arguments upfront so hostile `valueOf()` / dictionary getters
          // cannot re-enter path builders between `preparePathIncrement()` and `commit()`.
          const coerced = coercePathMethodArgs(method, arguments);
          const update = preparePathIncrement(this, cost, `${labelPrefix}.${method}`);
          try {
            const res = _ReflectApply(orig, this, coerced);
            update.commit();
            return res;
          } catch (err) {
            update.rollback();
            throw err;
          }
        },
      });
    }
  };

  const NativePath2D = typeof Path2D === "function" ? Path2D : undefined;
  if (NativePath2D) {
    const apDesc = _ObjectGetOwnPropertyDescriptor(NativePath2D.prototype, "addPath");
    const origAddPathFn =
      apDesc && typeof apDesc.value === "function"
        ? (apDesc.value as (path: Path2D, transform?: DOMMatrix2DInit) => void)
        : undefined;
    const emptyNativePath2D = new NativePath2D();
    isNativePath2DObject = (v: unknown): v is Path2D => {
      if (!v || typeof v !== "object") return false;
      // Always perform a native WebIDL brand check rather than `instanceof NativePath2D`,
      // because `Object.create(Path2D.prototype)` satisfies `instanceof` while Blink treats it
      // as a DOMString (`toString()`) in `new Path2D(arg0)`.
      if (origAddPathFn) {
        try {
          _ReflectApply(origAddPathFn, v, [emptyNativePath2D]);
          return true;
        } catch {
          return false;
        }
      }
      return false;
    };
    if (origAddPathFn && apDesc && apDesc.configurable !== false) {
      const origAddPath = origAddPathFn;
      _ObjectDefineProperty(NativePath2D.prototype, "addPath", {
        configurable: false,
        writable: false,
        enumerable: apDesc.enumerable ?? true,
        value(this: Path2D, path: unknown, ...rest: unknown[]) {
          if (!this || typeof this !== "object" || !path || typeof path !== "object") {
            return _ReflectApply(origAddPath, this, arguments);
          }
          // Sanitize optional DOMMatrix2DInit BEFORE reading segment counts so transform getters
          // cannot mutate `this` or `path` between accounting and native `addPath()`.
          const fwd: unknown[] = [path as Path2D];
          if (rest.length >= 1 && rest[0] !== undefined) {
            fwd[1] = sanitizeDomMatrix2DInit(rest[0]);
          }
          const selfSegs = (_ReflectApply(_WeakMapGet, pathSegmentCounts, [this]) as number | undefined) ?? 0;
          const srcSegs =
            path === this
              ? _MathMax(1, selfSegs)
              : _ReflectApply(_WeakSetHas, trackedPath2Ds, [path])
                ? _MathMax(1, (_ReflectApply(_WeakMapGet, pathSegmentCounts, [path]) as number | undefined) ?? 1)
                : 1024;
          const update = preparePathIncrement(this, srcSegs, "Path2D.addPath");
          try {
            const res = _ReflectApply(origAddPath, this, fwd);
            update.commit();
            return res;
          } catch (err) {
            update.rollback();
            throw err;
          }
        },
      });
    }
    wrapPathBuilderMethods(NativePath2D.prototype, "Path2D", false);

    const CappedPath2D: typeof Path2D = new _Proxy(NativePath2D, {
      construct(target, argArray, newTarget): Path2D {
        const nt = newTarget === CappedPath2D ? target : newTarget;
        let initSegs = 0;
        let fwd: unknown[] = [];
        if (argArray.length >= 1 && argArray[0] !== undefined) {
          const arg0 = argArray[0];
          if (arg0 && typeof arg0 === "object" && _ReflectApply(_WeakSetHas, trackedPath2Ds, [arg0])) {
            initSegs = (_ReflectApply(_WeakMapGet, pathSegmentCounts, [arg0]) as number | undefined) ?? 0;
            // When subclassed with a custom `newTarget`, snapshot `arg0` via native Path2D first so
            // a `newTarget.prototype` getter cannot mutate `arg0` before native copy reads it.
            fwd = [nt !== target ? _ReflectConstruct(target, [arg0], target) : arg0];
          } else if (isNativePath2DObject(arg0)) {
            initSegs = MAX_PATH2D_SEGMENTS;
            fwd = [nt !== target ? _ReflectConstruct(target, [arg0], target) : arg0];
          } else {
            const dStr = _String(arg0);
            initSegs = estimateSvgPathSegments(dStr);
            fwd = [dStr];
          }
        }
        const initBytes = pathBudgetBlocks(initSegs);
        const rollback = graphicsBudget.reserve(initBytes, "Path2D");
        try {
          const p = _ReflectConstruct(target, fwd, nt) as Path2D;
          _ReflectApply(_WeakSetAdd, trackedPath2Ds, [p]);
          _ReflectApply(_WeakMapSet, pathSegmentCounts, [p, initSegs]);
          graphicsBudget.commit(p, initBytes, rollback);
          return p;
        } catch (err) {
          rollback();
          throw err;
        }
      },
    });
    const pCtorDesc = _ObjectGetOwnPropertyDescriptor(NativePath2D.prototype, "constructor");
    if (!pCtorDesc || pCtorDesc.configurable !== false) {
      _ObjectDefineProperty(NativePath2D.prototype, "constructor", {
        value: CappedPath2D,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    const pGlobalDesc = _ObjectGetOwnPropertyDescriptor(globalThis, "Path2D");
    if (!pGlobalDesc || pGlobalDesc.configurable !== false) {
      _ObjectDefineProperty(globalThis, "Path2D", {
        value: CappedPath2D,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  }
  const assertSafeCanvas2dFilterValue = (raw: string, label: string): void => {
    assertSafeCssFilterValue(raw, `${label}.filter`, false);
  };
  const MAX_CANVAS_BLUR_PX = MAX_CSS_BLUR_PX;
  const wrapCanvas2dFilter = (proto: object, label: string): void => {
    const desc = _ObjectGetOwnPropertyDescriptor(proto, "filter");
    if (desc && desc.configurable !== false && typeof desc.set === "function") {
      const origGet = desc.get;
      const origSet = desc.set;
      _ObjectDefineProperty(proto, "filter", {
        configurable: false,
        enumerable: desc.enumerable ?? true,
        get(this: unknown) {
          return typeof origGet === "function" ? _ReflectApply(origGet, this, []) : undefined;
        },
        set(this: unknown, value: unknown) {
          const valStr = value == null ? "" : _String(value);
          assertSafeCssDataImages(valStr, `${label}.filter`, maxDim);
          assertSafeCanvas2dFilterValue(valStr, label);
          _ReflectApply(origSet, this, [valStr]);
        },
      });
    }
    const sbDesc = _ObjectGetOwnPropertyDescriptor(proto, "shadowBlur");
    if (sbDesc && sbDesc.configurable !== false && typeof sbDesc.set === "function") {
      const origSbGet = sbDesc.get;
      const origSbSet = sbDesc.set;
      _ObjectDefineProperty(proto, "shadowBlur", {
        configurable: false,
        enumerable: sbDesc.enumerable ?? true,
        get(this: unknown) {
          return typeof origSbGet === "function" ? _ReflectApply(origSbGet, this, []) : undefined;
        },
        set(this: unknown, value: unknown) {
          const blurPx = _Number(value);
          if (_isFinite(blurPx) && blurPx > MAX_CANVAS_BLUR_PX) {
            throw new _RangeError(`${label}.shadowBlur (${blurPx}) exceeds maximum ${MAX_CANVAS_BLUR_PX}.`);
          }
          _ReflectApply(origSbSet, this, [blurPx]);
        },
      });
    }
    const fontDesc = _ObjectGetOwnPropertyDescriptor(proto, "font");
    if (fontDesc && fontDesc.configurable !== false && typeof fontDesc.set === "function") {
      const origFontGet = fontDesc.get;
      const origFontSet = fontDesc.set;
      _ObjectDefineProperty(proto, "font", {
        configurable: false,
        enumerable: fontDesc.enumerable ?? true,
        get(this: unknown) {
          return typeof origFontGet === "function" ? _ReflectApply(origFontGet, this, []) : undefined;
        },
        set(this: unknown, value: unknown) {
          const valStr = value == null ? "" : _String(value);
          assertSafeCanvas2dFontValue(valStr, label);
          _ReflectApply(origFontSet, this, [valStr]);
        },
      });
    }
  };
  const MAX_CANVAS_FONT_CHARS = 512;
  const MAX_CANVAS_FONT_PX = 512;
  const CANVAS_FONT_SIZE_TOKEN_RE = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([a-z%]+)$/i;
  const assertSafeCanvas2dFontValue = (raw: string, label: string): void => {
    if (raw.length > MAX_CANVAS_FONT_CHARS) {
      throw new _RangeError(`${label}.font exceeds maximum length (${MAX_CANVAS_FONT_CHARS} chars).`);
    }
    if (_ReflectApply(_StringIndexOf, raw, ["\\"]) >= 0) {
      throw new _RangeError(`${label}.font must not contain CSS backslash escapes.`);
    }
    if (_ReflectApply(_StringIndexOf, raw, ["/*"]) >= 0) {
      throw new _RangeError(`${label}.font must not contain CSS comments.`);
    }
    if (_ReflectApply(_RegExpExec, CSS_DYNAMIC_FN_RE, [raw]) !== null) {
      throw new _RangeError(`${label}.font must not contain dynamic CSS math/var functions.`);
    }
    // Tokenize unquoted CSS preamble (font-style / weight / size [/ line-height]) per CSS Syntax §4.3
    // before the quoted or comma-delimited family list so adjacent tokens without whitespace
    // (e.g. `bold+999999px`, `italic+99999in`, `normal+100000em`, `bold.5in`, `700+99999px`) cannot bypass validation.
    const isFontIdentChar = (c: number): boolean =>
      (c >= 0x61 && c <= 0x7a) ||
      (c >= 0x41 && c <= 0x5a) ||
      (c >= 0x30 && c <= 0x39) ||
      c === 0x5f ||
      c === 0x2d ||
      c >= 0x80;
    const isFontDigit = (c: number): boolean => c >= 0x30 && c <= 0x39;
    const len = raw.length;
    let i = 0;
    let prevWasSizeToken = false;
    let skipLineHeight = false;
    while (i < len) {
      while (i < len && (_ReflectApply(_StringCharCodeAt, raw, [i]) as number) <= 32) i++;
      if (i >= len) break;
      const cc = _ReflectApply(_StringCharCodeAt, raw, [i]) as number;
      if (cc === 34 /* " */ || cc === 39 /* ' */ || cc === 44 /* , */) break;
      if (cc === 40 /* ( */ || cc === 41 /* ) */) {
        throw new _RangeError(`${label}.font must not contain CSS functions in the font shorthand preamble.`);
      }
      if (cc === 47 /* / */) {
        i++;
        if (prevWasSizeToken) {
          skipLineHeight = true;
          prevWasSizeToken = false;
        }
        continue;
      }
      const nextCc = i + 1 < len ? (_ReflectApply(_StringCharCodeAt, raw, [i + 1]) as number) : -1;
      const next2Cc = i + 2 < len ? (_ReflectApply(_StringCharCodeAt, raw, [i + 2]) as number) : -1;
      const startsNumber =
        isFontDigit(cc) ||
        (cc === 0x2e && isFontDigit(nextCc)) ||
        ((cc === 0x2b || cc === 0x2d) && (isFontDigit(nextCc) || (nextCc === 0x2e && isFontDigit(next2Cc))));
      const start = i;
      if (startsNumber) {
        if (cc === 0x2b || cc === 0x2d) i++;
        while (i < len && isFontDigit(_ReflectApply(_StringCharCodeAt, raw, [i]) as number)) i++;
        if (
          i + 1 < len &&
          (_ReflectApply(_StringCharCodeAt, raw, [i]) as number) === 0x2e &&
          isFontDigit(_ReflectApply(_StringCharCodeAt, raw, [i + 1]) as number)
        ) {
          i++;
          while (i < len && isFontDigit(_ReflectApply(_StringCharCodeAt, raw, [i]) as number)) i++;
        }
        if (i < len) {
          const ec = _ReflectApply(_StringCharCodeAt, raw, [i]) as number;
          if (ec === 0x65 || ec === 0x45) {
            let ePos = i + 1;
            if (ePos < len) {
              const sc = _ReflectApply(_StringCharCodeAt, raw, [ePos]) as number;
              if (sc === 0x2b || sc === 0x2d) ePos++;
            }
            if (ePos < len && isFontDigit(_ReflectApply(_StringCharCodeAt, raw, [ePos]) as number)) {
              i = ePos;
              while (i < len && isFontDigit(_ReflectApply(_StringCharCodeAt, raw, [i]) as number)) i++;
            }
          }
        }
        if (i < len) {
          const uc = _ReflectApply(_StringCharCodeAt, raw, [i]) as number;
          if (uc === 0x25 /* % */) {
            i++;
          } else if (
            (uc >= 0x61 && uc <= 0x7a) ||
            (uc >= 0x41 && uc <= 0x5a) ||
            uc === 0x5f ||
            uc >= 0x80 ||
            (uc === 0x2d &&
              i + 1 < len &&
              !isFontDigit(_ReflectApply(_StringCharCodeAt, raw, [i + 1]) as number) &&
              isFontIdentChar(_ReflectApply(_StringCharCodeAt, raw, [i + 1]) as number))
          ) {
            while (i < len && isFontIdentChar(_ReflectApply(_StringCharCodeAt, raw, [i]) as number)) i++;
          }
        }
      } else if (isFontIdentChar(cc)) {
        while (i < len && isFontIdentChar(_ReflectApply(_StringCharCodeAt, raw, [i]) as number)) i++;
      } else {
        i++;
        prevWasSizeToken = false;
        skipLineHeight = false;
        continue;
      }
      const sizePart = _ReflectApply(_StringSlice, raw, [start, i]) as string;
      if (skipLineHeight) {
        skipLineHeight = false;
        prevWasSizeToken = false;
        continue;
      }
      const sizeLower = _ReflectApply(_StringToLowerCase, sizePart, []) as string;
      if (
        sizeLower === "larger" ||
        sizeLower === "smaller" ||
        sizeLower === "inherit" ||
        sizeLower === "unset" ||
        sizeLower === "revert" ||
        sizeLower === "revert-layer"
      ) {
        throw new _RangeError(`${label}.font relative size keyword "${sizeLower}" is not allowed.`);
      }
      if (
        sizeLower === "xx-small" ||
        sizeLower === "x-small" ||
        sizeLower === "small" ||
        sizeLower === "medium" ||
        sizeLower === "large" ||
        sizeLower === "x-large" ||
        sizeLower === "xx-large" ||
        sizeLower === "xxx-large"
      ) {
        prevWasSizeToken = true;
        continue;
      }
      const m = _ReflectApply(_RegExpExec, CANVAS_FONT_SIZE_TOKEN_RE, [sizePart]) as RegExpExecArray | null;
      if (!m) {
        prevWasSizeToken = false;
        continue;
      }
      const num = _Number(m[1]);
      const unit = _ReflectApply(_StringToLowerCase, m[2], []) as string;
      if (!_isFinite(num) || num < 0) {
        throw new _RangeError(`${label}.font contains an invalid font size.`);
      }
      const absPx = parseCssAbsLengthPx(sizePart);
      if (absPx !== null) {
        if (absPx > MAX_CANVAS_FONT_PX) {
          throw new _RangeError(`${label}.font size (${absPx}px) exceeds maximum ${MAX_CANVAS_FONT_PX}px.`);
        }
        prevWasSizeToken = true;
        continue;
      }
      // Reject font-relative and percentage units (`em`, `rem`, `ex`, `ch`, `cap`, `ic`, `lh`, `rlh`,
      // `%`, etc.) because on connected `<canvas>` elements Blink resolves them against the canvas or
      // `:root` CSS `font-size`, allowing unbounded glyph rasterization amplification.
      if (
        unit === "vw" ||
        unit === "vh" ||
        unit === "vi" ||
        unit === "vb" ||
        unit === "vmin" ||
        unit === "vmax" ||
        unit === "svw" ||
        unit === "svh" ||
        unit === "lvw" ||
        unit === "lvh" ||
        unit === "dvw" ||
        unit === "dvh"
      ) {
        if (num > 100) {
          throw new _RangeError(`${label}.font viewport size (${sizePart}) exceeds maximum 100${unit}.`);
        }
        prevWasSizeToken = true;
        continue;
      }
      throw new _RangeError(`${label}.font relative size unit "${unit}" is not allowed.`);
    }
  };
  const MAX_CANVAS_GRADIENT_STOPS = 256;
  const CANVAS_GRADIENT_STOP_BYTES = 32;
  const gradientStopCounts = new _WeakMap<object, number>();
  if (typeof CanvasGradient !== "undefined" && CanvasGradient.prototype) {
    const addStopDesc = _ObjectGetOwnPropertyDescriptor(CanvasGradient.prototype, "addColorStop");
    if (addStopDesc && typeof addStopDesc.value === "function" && addStopDesc.configurable !== false) {
      const origAddColorStop = addStopDesc.value as (offset: number, color: string) => void;
      _ObjectDefineProperty(CanvasGradient.prototype, "addColorStop", {
        configurable: false,
        writable: false,
        enumerable: addStopDesc.enumerable ?? true,
        value(this: unknown) {
          if (!this || typeof this !== "object") {
            return _ReflectApply(origAddColorStop, this, arguments);
          }
          const offset = _Number(arguments[0]);
          const color = _String(arguments[1]);
          const prevCount = (_ReflectApply(_WeakMapGet, gradientStopCounts, [this]) as number | undefined) ?? 0;
          if (prevCount >= MAX_CANVAS_GRADIENT_STOPS) {
            throw new _RangeError(
              `CanvasGradient.addColorStop exceeds maximum stop count (${MAX_CANVAS_GRADIENT_STOPS}).`,
            );
          }
          const nextCount = prevCount + 1;
          const update = graphicsBudget.prepareObjectUpdate(
            this,
            nextCount * CANVAS_GRADIENT_STOP_BYTES,
            "CanvasGradient.addColorStop",
          );
          try {
            const res = _ReflectApply(origAddColorStop, this, [offset, color]);
            update.commit();
            _ReflectApply(_WeakMapSet, gradientStopCounts, [this, nextCount]);
            return res;
          } catch (err) {
            update.rollback();
            throw err;
          }
        },
      });
    }
  }
  if (typeof CanvasRenderingContext2D !== "undefined") {
    wrapPathBuilderMethods(CanvasRenderingContext2D.prototype, "CanvasRenderingContext2D", true);
    wrapCanvas2dFilter(CanvasRenderingContext2D.prototype, "CanvasRenderingContext2D");
  }
  if (typeof OffscreenCanvasRenderingContext2D !== "undefined") {
    wrapPathBuilderMethods(OffscreenCanvasRenderingContext2D.prototype, "OffscreenCanvasRenderingContext2D", true);
    wrapCanvas2dFilter(OffscreenCanvasRenderingContext2D.prototype, "OffscreenCanvasRenderingContext2D");
  }

  // --- WebGL1 & WebGL2 GPU texture, renderbuffer, and buffer allocation caps ---
  // Also track GPU container object retainers (Framebuffers, VertexArrayObjects,
  // TransformFeedbacks) because OpenGL ES / ANGLE keeps a deleted texture,
  // renderbuffer, or buffer allocated in VRAM while any unbound container still
  // references it.

  const texLevelBytes = new _WeakMap<object, Map<string, number>>();
  const texLevelMipExtra = new _WeakMap<object, Map<string, number>>();
  const deletedResources = new _WeakSet<object>();
  const resourceOwner = new _WeakMap<object, object>();
  const vaoExtOwner = new _WeakMap<object, object>();
  const multiviewExtOwner = new _WeakMap<object, object>();
  const containerSlots = new _WeakMap<object, Map<string, object>>();
  const containerWeakRef = new _WeakMap<object, WeakRef<object>>();
  const resourceRetainers = new _WeakMap<object, Set<WeakRef<object>>>();
  const hasOesVaoExt = new _WeakSet<object>();
  const hasDrawBuffersExt = new _WeakSet<object>();
  const wrappedVaoExts = new _WeakSet<object>();
  const wrappedMultiviewExts = new _WeakSet<object>();

  const trackResourceOwner = (ctx: unknown, obj: unknown): void => {
    if (ctx && typeof ctx === "object" && obj && typeof obj === "object") {
      _ReflectApply(_WeakMapSet, resourceOwner, [obj as object, ctx as object]);
    }
  };
  const canDeleteOnContext = (ctx: unknown, obj: unknown): boolean => {
    if (!ctx || typeof ctx !== "object" || !obj || typeof obj !== "object") return false;
    const owner = _ReflectApply(_WeakMapGet, resourceOwner, [obj as object]);
    return owner === undefined || owner === ctx;
  };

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
    for (;;) {
      const step = _ReflectApply(_SetIterNext, it, []) as IteratorResult<WeakRef<object>>;
      if (step.done) break;
      const ref = step.value;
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
    _ReflectApply(_WeakMapDelete, texLevelMipExtra, [res]);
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

  const setContainerSlot = (
    container: object | null,
    slotKey: string,
    nextRes: object | null,
    allowDeleted = false,
  ): void => {
    if (!container) return;
    let slots = _ReflectApply(_WeakMapGet, containerSlots, [container]) as Map<string, object> | undefined;
    if (slots) {
      const prevRes = _ReflectApply(_MapGet, slots, [slotKey]) as object | undefined;
      if (prevRes === nextRes) return;
      if (prevRes) {
        _ReflectApply(_MapDelete, slots, [slotKey]);
        let stillInContainer = false;
        const vals = _ReflectApply(_MapValues, slots, []) as IterableIterator<object>;
        for (;;) {
          const step = _ReflectApply(_MapIterNext, vals, []) as IteratorResult<object>;
          if (step.done) break;
          if (step.value === prevRes) {
            stillInContainer = true;
            break;
          }
        }
        if (!stillInContainer) detachResourceFromContainer(container, prevRes);
      }
    }
    if (nextRes && (allowDeleted || !_ReflectApply(_WeakSetHas, deletedResources, [nextRes]))) {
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
    for (;;) {
      const step = _ReflectApply(_MapEntriesIterNext, entries, []) as IteratorResult<[string, object]>;
      if (step.done) break;
      const pair = step.value;
      if (pair[1] === res) pushArr(keysToDelete, pair[0]);
    }
    if (keysToDelete.length === 0) return;
    for (let i = 0; i < keysToDelete.length; i++) {
      _ReflectApply(_MapDelete, slots, [keysToDelete[i]]);
    }
    detachResourceFromContainer(container, res);
  };

  type FboMsaaEntry = { tex: object; samples: number; retainer: object };
  const fboMsaaMeta = new _WeakMap<object, Map<string, FboMsaaEntry>>();
  const texMsaaFbos = new _WeakMap<object, Set<WeakRef<object>>>();

  const getContainerSlot = (container: object | null, slotKey: string): object | null => {
    if (!container) return null;
    const slots = _ReflectApply(_WeakMapGet, containerSlots, [container]) as Map<string, object> | undefined;
    if (!slots) return null;
    return (_ReflectApply(_MapGet, slots, [slotKey]) as object | undefined) ?? null;
  };

  const getFboMsaaEntry = (fb: object | null, slotKey: string): FboMsaaEntry | null => {
    if (!fb) return null;
    const meta = _ReflectApply(_WeakMapGet, fboMsaaMeta, [fb]) as Map<string, FboMsaaEntry> | undefined;
    if (!meta) return null;
    return (_ReflectApply(_MapGet, meta, [slotKey]) as FboMsaaEntry | undefined) ?? null;
  };

  const clearFboMsaaSlot = (fb: object | null, slotKey: string): void => {
    if (!fb) return;
    const meta = _ReflectApply(_WeakMapGet, fboMsaaMeta, [fb]) as Map<string, FboMsaaEntry> | undefined;
    if (meta) {
      _ReflectApply(_MapDelete, meta, [slotKey]);
    }
    setContainerSlot(fb, slotKey, null);
  };

  const setFboMsaaSlot = (fb: object, slotKey: string, entry: FboMsaaEntry): void => {
    let meta = _ReflectApply(_WeakMapGet, fboMsaaMeta, [fb]) as Map<string, FboMsaaEntry> | undefined;
    if (!meta) {
      meta = new _Map<string, FboMsaaEntry>();
      _ReflectApply(_WeakMapSet, fboMsaaMeta, [fb, meta]);
    }
    _ReflectApply(_MapSet, meta, [slotKey, entry]);
    const fbRef = getContainerRef(fb);
    if (fbRef) {
      let refs = _ReflectApply(_WeakMapGet, texMsaaFbos, [entry.tex]) as Set<WeakRef<object>> | undefined;
      if (!refs) {
        refs = new _Set<WeakRef<object>>();
        _ReflectApply(_WeakMapSet, texMsaaFbos, [entry.tex, refs]);
      }
      _ReflectApply(_SetAdd, refs, [fbRef]);
    }
    setContainerSlot(fb, slotKey, entry.retainer, true);
    // Mark synthetic MSAA retainer deleted AFTER attaching to the FBO slot so
    // replacing the attachment or deleting the FBO immediately releases its VRAM.
    _ReflectApply(_WeakSetAdd, deletedResources, [entry.retainer]);
  };

  const releaseContainer = (container: unknown): void => {
    if (!container || typeof container !== "object") return;
    _ReflectApply(_WeakMapDelete, fboMsaaMeta, [container]);
    const slots = _ReflectApply(_WeakMapGet, containerSlots, [container]) as Map<string, object> | undefined;
    if (!slots) return;
    const attached: object[] = [];
    const vals = _ReflectApply(_MapValues, slots, []) as IterableIterator<object>;
    for (;;) {
      const step = _ReflectApply(_MapIterNext, vals, []) as IteratorResult<object>;
      if (step.done) break;
      pushArr(attached, step.value);
    }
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

  const computeMipExtraBytes = (
    w: number,
    h: number,
    d: number,
    baseBytes: number,
    isArray: boolean,
  ): number => {
    if (w <= 0 || h <= 0 || d <= 0 || baseBytes <= 0) return 0;
    const effBpp = baseBytes / (w * h * d);
    if (!_isFinite(effBpp) || effBpp <= 0) return 0;
    const full = estimateWebglMipChainBytes(w, h, d, MAX_WEBGL_MIP_LEVELS, effBpp, isArray);
    return _MathMax(0, _MathCeil(full - baseBytes));
  };

  const MAX_WEBGL_TEXTURE_MIP_TOTAL_BYTES = _MathCeil((MAX_WEBGL_SINGLE_ALLOC_BYTES * 4) / 3);
  const isCubeMapTarget = (target: number): boolean => target === 0x8513 || (target >= 0x8515 && target <= 0x851a);

  const prepareTextureSlot = (
    tex: object | null,
    slotKey: string,
    slotBytes: number,
    label: string,
    mipExtraBytes?: number,
    maxTotalBytes: number = MAX_WEBGL_SINGLE_ALLOC_BYTES,
  ) => {
    if (!tex) {
      return { commit() {}, rollback() {} };
    }
    let slots = _ReflectApply(_WeakMapGet, texLevelBytes, [tex]) as Map<string, number> | undefined;
    if (!slots) {
      slots = new _Map<string, number>();
      _ReflectApply(_WeakMapSet, texLevelBytes, [tex, slots]);
    }
    const prevSlot = (_ReflectApply(_MapGet, slots, [slotKey]) as number | undefined) ?? 0;
    // WebGL texture errors (GL_INVALID_VALUE / GL_INVALID_ENUM / GL_INVALID_OPERATION) fail
    // silently without throwing JS exceptions and leave existing GPU VRAM intact. Keep each
    // texture slot monotonic (high-water mark) until owning deleteTexture / context loss / GC.
    const effectiveSlotBytes = _MathMax(prevSlot, slotBytes);
    let total = 0;
    const vals = _ReflectApply(_MapValues, slots, []) as IterableIterator<number>;
    for (;;) {
      const step = _ReflectApply(_MapIterNext, vals, []) as IteratorResult<number>;
      if (step.done) break;
      total += step.value;
    }
    const nextTotal = _MathMax(0, total - prevSlot + effectiveSlotBytes);
    if (!_isFinite(nextTotal) || nextTotal > maxTotalBytes) {
      throw new _RangeError(`${label} total texture allocation (${nextTotal} bytes) exceeds per-texture limit.`);
    }
    // Re-validate and re-bill any active OCULUS_multiview implicit MSAA attachments referencing
    // `tex` so attaching a 0-byte / small texture before allocating storage cannot bypass per-buffer
    // or aggregate WebGL VRAM limits.
    const pendingMsaaEntries: Array<{ retainer: object; nextBytes: number }> = [];
    const seenMsaaRetainers = new _Set<object>();
    const msaaRefs = _ReflectApply(_WeakMapGet, texMsaaFbos, [tex]) as Set<WeakRef<object>> | undefined;
    if (msaaRefs && _WeakRefDeref) {
      const staleRefs: WeakRef<object>[] = [];
      const refIter = _ReflectApply(_SetValues, msaaRefs, []) as IterableIterator<WeakRef<object>>;
      for (;;) {
        const step = _ReflectApply(_SetIterNext, refIter, []) as IteratorResult<WeakRef<object>>;
        if (step.done) break;
        const ref = step.value;
        const fb = _ReflectApply(_WeakRefDeref, ref, []) as object | undefined;
        if (!fb) {
          pushArr(staleRefs, ref);
          continue;
        }
        const meta = _ReflectApply(_WeakMapGet, fboMsaaMeta, [fb]) as Map<string, FboMsaaEntry> | undefined;
        if (!meta) {
          pushArr(staleRefs, ref);
          continue;
        }
        let stillHasTex = false;
        const mVals = _ReflectApply(_MapValues, meta, []) as IterableIterator<FboMsaaEntry>;
        for (;;) {
          const mStep = _ReflectApply(_MapIterNext, mVals, []) as IteratorResult<FboMsaaEntry>;
          if (mStep.done) break;
          const entry = mStep.value;
          if (entry.tex !== tex) continue;
          stillHasTex = true;
          const nextMsaaBytes = nextTotal * entry.samples;
          if (!_isFinite(nextMsaaBytes) || nextMsaaBytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
            throw new _RangeError(
              `${label} implicit multiview MSAA allocation (${nextMsaaBytes} bytes) exceeds per-buffer limit.`,
            );
          }
          // Deduplicate shared retainers (e.g. DEPTH_STENCIL_ATTACHMENT tracked on both
          // DEPTH_ATTACHMENT and STENCIL_ATTACHMENT slots) so we bill each retainer once.
          if (!_ReflectApply(_SetHas, seenMsaaRetainers, [entry.retainer])) {
            _ReflectApply(_SetAdd, seenMsaaRetainers, [entry.retainer]);
            pushArr(pendingMsaaEntries, { retainer: entry.retainer, nextBytes: nextMsaaBytes });
          }
        }
        if (!stillHasTex) pushArr(staleRefs, ref);
      }
      for (let i = 0; i < staleRefs.length; i++) {
        _ReflectApply(_SetDelete, msaaRefs, [staleRefs[i]]);
      }
    }
    const update = webglBudget.prepareObjectUpdate(tex, nextTotal, label);
    const msaaUpdates: Array<{ commit(): void; rollback(): void }> = [];
    try {
      for (let i = 0; i < pendingMsaaEntries.length; i++) {
        const entry = pendingMsaaEntries[i];
        pushArr(msaaUpdates, webglBudget.prepareObjectUpdate(entry.retainer, entry.nextBytes, label));
      }
    } catch (err) {
      for (let i = msaaUpdates.length - 1; i >= 0; i--) msaaUpdates[i].rollback();
      update.rollback();
      throw err;
    }
    return {
      commit() {
        _ReflectApply(_MapSet, slots!, [slotKey, effectiveSlotBytes]);
        if (mipExtraBytes !== undefined && mipExtraBytes > 0) {
          let extraSlots = _ReflectApply(_WeakMapGet, texLevelMipExtra, [tex]) as Map<string, number> | undefined;
          if (!extraSlots) {
            extraSlots = new _Map<string, number>();
            _ReflectApply(_WeakMapSet, texLevelMipExtra, [tex, extraSlots]);
          }
          const prevExtra = (_ReflectApply(_MapGet, extraSlots, [slotKey]) as number | undefined) ?? 0;
          _ReflectApply(_MapSet, extraSlots, [slotKey, _MathMax(prevExtra, mipExtraBytes)]);
        }
        update.commit();
        for (let i = 0; i < msaaUpdates.length; i++) msaaUpdates[i].commit();
      },
      rollback() {
        for (let i = msaaUpdates.length - 1; i >= 0; i--) msaaUpdates[i].rollback();
        update.rollback();
      },
    };
  };

  const guardWebglProto = (proto: object | undefined, isWebGL2: boolean) => {
    if (!proto) return;
    const getParamDesc = _ObjectGetOwnPropertyDescriptor(proto, "getParameter");
    const origGetParam = getParamDesc && typeof getParamDesc.value === "function" ? (getParamDesc.value as (p: number) => unknown) : null;
    const getBufParamDesc = _ObjectGetOwnPropertyDescriptor(proto, "getBufferParameter");
    const origGetBufParam =
      getBufParamDesc && typeof getBufParamDesc.value === "function"
        ? (getBufParamDesc.value as (target: number, pname: number) => unknown)
        : null;
    const getRbParamDesc = _ObjectGetOwnPropertyDescriptor(proto, "getRenderbufferParameter");
    const origGetRbParam =
      getRbParamDesc && typeof getRbParamDesc.value === "function"
        ? (getRbParamDesc.value as (target: number, pname: number) => unknown)
        : null;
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
    const getTexParamDesc = _ObjectGetOwnPropertyDescriptor(proto, "getTexParameter");
    const origGetTexParam =
      getTexParamDesc && typeof getTexParamDesc.value === "function"
        ? (getTexParamDesc.value as (target: number, pname: number) => unknown)
        : null;
    const isTfDesc = isWebGL2 ? _ObjectGetOwnPropertyDescriptor(proto, "isTransformFeedback") : undefined;
    const origIsTransformFeedback =
      isTfDesc && typeof isTfDesc.value === "function" ? (isTfDesc.value as (tf: unknown) => boolean) : null;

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

    const readActualFbAttachmentSamples = (
      ctx: unknown,
      target: number,
      singleAttachment: number,
    ): number | null => {
      if (!origGetFbAttachParam) return null;
      try {
        const raw = _ReflectApply(origGetFbAttachParam, ctx, [
          target,
          singleAttachment,
          0x8d6c /* FRAMEBUFFER_ATTACHMENT_TEXTURE_SAMPLES_EXT */,
        ]);
        if (typeof raw === "number" && _isFinite(raw) && raw >= 0) {
          return raw;
        }
        return null;
      } catch {
        return null;
      }
    };

    // Sync container slot state against the actual WebGL framebuffer attachment without
    // calling getError() (so any pre-existing WebGL error remains observable to the caller,
    // and failed attachment calls never leave phantom retainers or drop live MSAA retainers).
    const syncSingleFramebufferAttachment = (
      ctx: unknown,
      fb: object,
      target: number,
      singleAtt: number,
      clearMsaaSlot: boolean,
    ): void => {
      const prevObj = getContainerSlot(fb, `fbo:${singleAtt}`);
      const nextObj = readActualFbAttachment(ctx, target, singleAtt);
      setContainerSlot(fb, `fbo:${singleAtt}`, nextObj);
      if (clearMsaaSlot) {
        // Only drop an existing implicit MSAA retainer when the attachment actually changed
        // (detached or replaced by a different object) or GL confirms sample count is 0.
        // Silent GL error no-ops leave `nextObj === prevObj` intact in VRAM.
        if (nextObj !== prevObj || nextObj === null || readActualFbAttachmentSamples(ctx, target, singleAtt) === 0) {
          clearFboMsaaSlot(fb, `fbo:msaa:${singleAtt}`);
        }
      }
    };

    const syncFramebufferAttachment = (ctx: unknown, target: number, attachment: number, clearMsaaSlot = true): void => {
      const fb = getBound(ctx, fboBindingForTarget(target, isWebGL2));
      if (!fb || !origGetFbAttachParam || !isQueryValidFbAttachment(ctx, attachment)) return;
      if (attachment === 0x821a /* DEPTH_STENCIL_ATTACHMENT */) {
        syncSingleFramebufferAttachment(ctx, fb, target, 0x8d00, clearMsaaSlot);
        syncSingleFramebufferAttachment(ctx, fb, target, 0x8d20, clearMsaaSlot);
      } else {
        syncSingleFramebufferAttachment(ctx, fb, target, attachment, clearMsaaSlot);
      }
    };

    const defaultVaoByContext = new _WeakMap<object, object>();
    const getBoundVaoOrDefault = (ctx: unknown, queryBoundVao: boolean): object | null => {
      if (queryBoundVao) {
        const bound = getBound(ctx, 0x85b5 /* VERTEX_ARRAY_BINDING */);
        if (bound) return bound;
      }
      if (!ctx || typeof ctx !== "object") return null;
      let defVao = _ReflectApply(_WeakMapGet, defaultVaoByContext, [ctx as object]) as object | undefined;
      if (!defVao) {
        defVao = _ObjectCreate(null) as object;
        _ReflectApply(_WeakMapSet, defaultVaoByContext, [ctx as object, defVao]);
      }
      return defVao;
    };

    const maxVertexAttribsByContext = new _WeakMap<object, number>();
    const syncVaoAttribBinding = (ctx: unknown, index: number): void => {
      if (!origGetVertexAttrib || !origGetParam) return;
      const queryBoundVao = isWebGL2 || (Boolean(ctx && typeof ctx === "object") && _ReflectApply(_WeakSetHas, hasOesVaoExt, [ctx as object]));
      const vao = getBoundVaoOrDefault(ctx, queryBoundVao);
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

    const defaultTfByContext = new _WeakMap<object, object>();
    const getBoundTransformFeedbackOrDefault = (ctx: unknown): object | null => {
      const bound = getBound(ctx, 0x8e25 /* TRANSFORM_FEEDBACK_BINDING */);
      if (bound) return bound;
      if (!ctx || typeof ctx !== "object") return null;
      let defTf = _ReflectApply(_WeakMapGet, defaultTfByContext, [ctx as object]) as object | undefined;
      if (!defTf) {
        defTf = _ObjectCreate(null) as object;
        _ReflectApply(_WeakMapSet, defaultTfByContext, [ctx as object, defTf]);
      }
      return defTf;
    };

    const maxTfBindingsByContext = new _WeakMap<object, number>();
    const syncTransformFeedbackBinding = (ctx: unknown, index: number): void => {
      if (!origGetIndexedParam || !origGetParam) return;
      const tf = getBoundTransformFeedbackOrDefault(ctx);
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
        if (obj && typeof obj === "object") {
          trackResourceOwner(ctx, obj);
          return obj as object;
        }
        return null;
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

    // Track exact owning context for every created GPU resource and container object so
    // cross-context `gl2.delete*(resFromGl1)` no-ops can never drop VRAM accounting.
    for (const createMethod of [
      "createTexture",
      "createRenderbuffer",
      "createBuffer",
      "createFramebuffer",
      "createVertexArray",
      "createTransformFeedback",
    ] as const) {
      wrapMethod(createMethod, (orig) => {
        return function (this: unknown) {
          const obj = _ReflectApply(orig, this, arguments);
          trackResourceOwner(this, obj);
          return obj;
        };
      });
    }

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
        if (w < 0 || h < 0) {
          return _ReflectApply(orig, this, fwd);
        }
        const bpp = webglBytesPerPixel(internalformat, format, type);
        const bytes = w > 0 && h > 0 ? w * h * bpp : 0;
        if (bytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL texImage2D allocation (${bytes} bytes) exceeds per-texture limit.`);
        }
        const tex = getBound(this, textureBindingForTarget(target));
        const mipExtra = computeMipExtraBytes(w, h, 1, bytes, false);
        const maxTexBytes = isCubeMapTarget(target) ? MAX_WEBGL_SINGLE_ALLOC_BYTES : MAX_WEBGL_TEXTURE_MIP_TOTAL_BYTES;
        const update = prepareTextureSlot(tex, `${target}:${level}`, bytes, "WebGL texImage2D", mipExtra, maxTexBytes);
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
        if (w < 0 || h < 0) {
          return _ReflectApply(orig, this, [target, level, internalformat, x, y, w, h, border]);
        }
        const bytes = w > 0 && h > 0 ? w * h * webglBytesPerPixel(internalformat) : 0;
        if (bytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL copyTexImage2D allocation (${bytes} bytes) exceeds per-texture limit.`);
        }
        const tex = getBound(this, textureBindingForTarget(target));
        const mipExtra = computeMipExtraBytes(w, h, 1, bytes, false);
        const maxTexBytes = isCubeMapTarget(target) ? MAX_WEBGL_SINGLE_ALLOC_BYTES : MAX_WEBGL_TEXTURE_MIP_TOTAL_BYTES;
        const update = prepareTextureSlot(tex, `${target}:${level}`, bytes, "WebGL copyTexImage2D", mipExtra, maxTexBytes);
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
        if (w <= 0 || h <= 0) {
          return _ReflectApply(orig, this, [target, levels, internalformat, w, h]);
        }
        const faces = target === 0x8513 ? 6 : 1;
        const bytes = estimateWebglMipChainBytes(w, h, 1, levels, webglBytesPerPixel(internalformat)) * faces;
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
        if (w < 0 || h < 0 || d < 0) {
          const src = args[9];
          const cleanSrc =
            src === null || src === undefined || isNativeBufferSource(src) || isNativeTexImageSource(src)
              ? src
              : toGLint(src);
          const negFwd =
            args.length >= 11
              ? [target, level, internalformat, w, h, d, border, format, type, cleanSrc, toGLenum(args[10])]
              : [target, level, internalformat, w, h, d, border, format, type, cleanSrc];
          return _ReflectApply(orig, this, negFwd);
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
        const mipExtra = computeMipExtraBytes(w, h, d, bytes, target === 0x8c1a /* TEXTURE_2D_ARRAY */);
        const update = prepareTextureSlot(
          tex,
          `${target}:${level}`,
          bytes,
          "WebGL texImage3D",
          mipExtra,
          MAX_WEBGL_TEXTURE_MIP_TOTAL_BYTES,
        );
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
        if (w <= 0 || h <= 0 || d <= 0) {
          return _ReflectApply(orig, this, [target, levels, internalformat, w, h, d]);
        }
        const bytes = estimateWebglMipChainBytes(
          w,
          h,
          d,
          levels,
          webglBytesPerPixel(internalformat),
          target === 0x8c1a /* TEXTURE_2D_ARRAY */,
        );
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
          // Coerce srcOffset/srcLen BEFORE reading byteLength so a valueOf() callback cannot
          // resize an ES2024 resizable ArrayBuffer after budget measurement (TOCTOU).
          const hasSrcOffset = args.length >= 8 && args[7] !== undefined;
          const hasSrcLen = args.length >= 9 && args[8] !== undefined;
          const srcOffset = hasSrcOffset ? toGLenum(args[7]) : 0;
          const srcLen = hasSrcLen ? toGLenum(args[8]) : 0;
          bytes = bufferSourceByteLength(args[6]);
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
        // Desktop/software ANGLE backends transcode core WebGL2 ETC2/EAC and ASTC formats to
        // uncompressed RGBA8 (4 BPP) in VRAM; bill at least uncompressed RGBA8 footprint.
        const decodedBytes = w > 0 && h > 0 ? w * h * 4 : 0;
        const billedBytes = _MathMax(bytes, decodedBytes);
        if (!_isFinite(billedBytes) || billedBytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL compressedTexImage2D allocation exceeds per-texture limit.`);
        }
        const tex = getBound(this, textureBindingForTarget(target));
        const mipExtra = computeMipExtraBytes(w, h, 1, billedBytes, false);
        const maxTexBytes = isCubeMapTarget(target) ? MAX_WEBGL_SINGLE_ALLOC_BYTES : MAX_WEBGL_TEXTURE_MIP_TOTAL_BYTES;
        const update = prepareTextureSlot(tex, `${target}:${level}`, billedBytes, "WebGL compressedTexImage2D", mipExtra, maxTexBytes);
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
          // Coerce srcOffset/srcLen BEFORE reading byteLength so a valueOf() callback cannot
          // resize an ES2024 resizable ArrayBuffer after budget measurement (TOCTOU).
          const hasSrcOffset = args.length >= 9 && args[8] !== undefined;
          const hasSrcLen = args.length >= 10 && args[9] !== undefined;
          const srcOffset = hasSrcOffset ? toGLenum(args[8]) : 0;
          const srcLen = hasSrcLen ? toGLenum(args[9]) : 0;
          bytes = bufferSourceByteLength(args[7]);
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
        const decodedBytes = w > 0 && h > 0 && d > 0 ? w * h * d * 4 : 0;
        const billedBytes = _MathMax(bytes, decodedBytes);
        if (!_isFinite(billedBytes) || billedBytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL compressedTexImage3D allocation exceeds per-texture limit.`);
        }
        const tex = getBound(this, textureBindingForTarget(target));
        const mipExtra = computeMipExtraBytes(w, h, d, billedBytes, target === 0x8c1a /* TEXTURE_2D_ARRAY */);
        const update = prepareTextureSlot(
          tex,
          `${target}:${level}`,
          billedBytes,
          "WebGL compressedTexImage3D",
          mipExtra,
          MAX_WEBGL_TEXTURE_MIP_TOTAL_BYTES,
        );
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
        if (w < 0 || h < 0) {
          return _ReflectApply(orig, this, [target, internalformat, w, h]);
        }
        const bytes = w > 0 && h > 0 ? w * h * webglBytesPerPixel(internalformat) : 0;
        if (bytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL renderbufferStorage allocation (${bytes} bytes) exceeds per-buffer limit.`);
        }
        const rb = getBound(this, 0x8ca7 /* RENDERBUFFER_BINDING */);
        const prevBytes = rb ? webglBudget.objectBytes(rb) : 0;
        const isShrink = Boolean(rb && bytes < prevBytes);
        const update =
          rb && !isShrink
            ? webglBudget.prepareObjectUpdate(rb, bytes, "WebGL renderbufferStorage")
            : { commit() {}, rollback() {} };
        try {
          const res = _ReflectApply(orig, this, [target, internalformat, w, h]);
          if (isShrink && rb && target === 0x8d41 /* RENDERBUFFER */ && origGetRbParam) {
            try {
              const actualW = _Number(_ReflectApply(origGetRbParam, this, [0x8d41, 0x8d42 /* RENDERBUFFER_WIDTH */]));
              const actualH = _Number(_ReflectApply(origGetRbParam, this, [0x8d41, 0x8d43 /* RENDERBUFFER_HEIGHT */]));
              const actualFmt = _Number(
                _ReflectApply(origGetRbParam, this, [0x8d41, 0x8d44 /* RENDERBUFFER_INTERNAL_FORMAT */]),
              );
              if (actualW === w && actualH === h && (w === 0 || h === 0 || actualFmt === internalformat)) {
                webglBudget.prepareObjectUpdate(rb, bytes, "WebGL renderbufferStorage").commit();
              }
            } catch {
              /* retain previous tracked bytes if GL state cannot be verified */
            }
          } else {
            update.commit();
          }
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
        if (samples < 0 || w < 0 || h < 0) {
          return _ReflectApply(orig, this, [target, samples, internalformat, w, h]);
        }
        const effectiveSamples = _MathMax(1, samples);
        const bytes = w > 0 && h > 0 ? w * h * effectiveSamples * webglBytesPerPixel(internalformat) : 0;
        if (bytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL renderbufferStorageMultisample allocation (${bytes} bytes) exceeds per-buffer limit.`);
        }
        const rb = getBound(this, 0x8ca7 /* RENDERBUFFER_BINDING */);
        const prevBytes = rb ? webglBudget.objectBytes(rb) : 0;
        const isShrink = Boolean(rb && bytes < prevBytes);
        const update =
          rb && !isShrink
            ? webglBudget.prepareObjectUpdate(rb, bytes, "WebGL renderbufferStorageMultisample")
            : { commit() {}, rollback() {} };
        try {
          const res = _ReflectApply(orig, this, [target, samples, internalformat, w, h]);
          if (rb && target === 0x8d41 /* RENDERBUFFER */ && origGetRbParam) {
            let actualW = -1;
            let actualH = -1;
            let actualFmt = -1;
            let actualSamples = -1;
            let queried = false;
            try {
              actualW = _Number(_ReflectApply(origGetRbParam, this, [0x8d41, 0x8d42 /* RENDERBUFFER_WIDTH */]));
              actualH = _Number(_ReflectApply(origGetRbParam, this, [0x8d41, 0x8d43 /* RENDERBUFFER_HEIGHT */]));
              actualFmt = _Number(
                _ReflectApply(origGetRbParam, this, [0x8d41, 0x8d44 /* RENDERBUFFER_INTERNAL_FORMAT */]),
              );
              actualSamples = _Number(
                _ReflectApply(origGetRbParam, this, [0x8d41, 0x8cab /* RENDERBUFFER_SAMPLES */]),
              );
              queried = true;
            } catch {
              /* fall through to conservative accounting if GL state cannot be queried */
            }
            if (queried) {
              const matched =
                actualW === w &&
                actualH === h &&
                (w === 0 || h === 0 || (actualFmt === internalformat && actualSamples >= samples));
              if (matched) {
                // OpenGL ES 3.0 §4.4.2.1 rounds `samples` UP to the smallest supported MSAA sample count
                // (e.g. requesting samples=1 allocates 4x MSAA on Chromium/ANGLE). Reconcile against
                // the live RENDERBUFFER_SAMPLES so rounded-up allocations cannot bypass caps.
                const resolvedSamples =
                  w > 0 && h > 0
                    ? _MathMax(effectiveSamples, _isFinite(actualSamples) && actualSamples > 0 ? actualSamples : effectiveSamples)
                    : 0;
                const actualBytes =
                  w > 0 && h > 0 ? w * h * resolvedSamples * webglBytesPerPixel(internalformat) : 0;
                if (actualBytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
                  try {
                    _ReflectApply(orig, this, [target, 0, internalformat, 0, 0]);
                  } catch {
                    /* ignore reset failure */
                  }
                  update.rollback();
                  if (prevBytes > 0) {
                    try {
                      const resetW = _Number(_ReflectApply(origGetRbParam, this, [0x8d41, 0x8d42]));
                      if (resetW === 0) {
                        webglBudget.prepareObjectUpdate(rb, 0, "WebGL renderbufferStorageMultisample").commit();
                      }
                    } catch {
                      /* retain conservative prevBytes */
                    }
                  }
                  throw new _RangeError(
                    `WebGL renderbufferStorageMultisample actual MSAA allocation (${resolvedSamples}x, ${actualBytes} bytes) exceeds per-buffer limit.`,
                  );
                }
                if (actualBytes > bytes) {
                  update.rollback();
                  try {
                    webglBudget.prepareObjectUpdate(rb, actualBytes, "WebGL renderbufferStorageMultisample").commit();
                  } catch (budgetErr) {
                    try {
                      _ReflectApply(orig, this, [target, 0, internalformat, 0, 0]);
                    } catch {
                      /* ignore reset failure */
                    }
                    if (prevBytes > 0) {
                      try {
                        const resetW = _Number(_ReflectApply(origGetRbParam, this, [0x8d41, 0x8d42]));
                        if (resetW === 0) {
                          webglBudget.prepareObjectUpdate(rb, 0, "WebGL renderbufferStorageMultisample").commit();
                        }
                      } catch {
                        /* retain conservative prevBytes */
                      }
                    }
                    throw budgetErr;
                  }
                } else if (isShrink) {
                  webglBudget.prepareObjectUpdate(rb, actualBytes, "WebGL renderbufferStorageMultisample").commit();
                } else {
                  update.commit();
                }
              } else if (!isShrink) {
                // Silent GL error left the renderbuffer unchanged or different; stay monotonic/conservative.
                update.commit();
              }
            } else if (!isShrink) {
              update.commit();
            }
          } else {
            update.commit();
          }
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
            let baseLevel = 0;
            let baseLevelQueried = !isWebGL2;
            if (isWebGL2 && origGetTexParam) {
              try {
                const rawBase = _Number(_ReflectApply(origGetTexParam, this, [target, 0x813c /* TEXTURE_BASE_LEVEL */]));
                if (_isFinite(rawBase) && rawBase >= 0 && rawBase < MAX_WEBGL_MIP_LEVELS) {
                  baseLevel = _MathFloor(rawBase);
                  baseLevelQueried = true;
                }
              } catch {
                baseLevelQueried = false;
              }
            }
            const extraSlots = _ReflectApply(_WeakMapGet, texLevelMipExtra, [tex]) as Map<string, number> | undefined;
            let baseBytes = 0;
            let mipExtraBytes = 0;
            if (target === 0x8513 /* TEXTURE_CUBE_MAP */) {
              for (let face = 0x8515; face <= 0x851a; face++) {
                let faceBytes = (_ReflectApply(_MapGet, slots, [`${face}:${baseLevel}`]) as number | undefined) ?? 0;
                let faceExtra = (extraSlots ? (_ReflectApply(_MapGet, extraSlots, [`${face}:${baseLevel}`]) as number | undefined) : undefined) ?? 0;
                if (isWebGL2 && !baseLevelQueried && faceBytes === 0) {
                  for (let lvl = 0; lvl < MAX_WEBGL_MIP_LEVELS; lvl++) {
                    const lvlBytes = (_ReflectApply(_MapGet, slots, [`${face}:${lvl}`]) as number | undefined) ?? 0;
                    if (lvlBytes > faceBytes) faceBytes = lvlBytes;
                    const lvlExtra = (extraSlots ? (_ReflectApply(_MapGet, extraSlots, [`${face}:${lvl}`]) as number | undefined) : undefined) ?? 0;
                    if (lvlExtra > faceExtra) faceExtra = lvlExtra;
                  }
                }
                baseBytes += faceBytes;
                mipExtraBytes += _MathMax(_MathCeil(faceBytes / 3), faceExtra);
              }
            } else {
              baseBytes = (_ReflectApply(_MapGet, slots, [`${target}:${baseLevel}`]) as number | undefined) ?? 0;
              mipExtraBytes = (extraSlots ? (_ReflectApply(_MapGet, extraSlots, [`${target}:${baseLevel}`]) as number | undefined) : undefined) ?? 0;
              if (isWebGL2 && !baseLevelQueried && baseBytes === 0) {
                for (let lvl = 0; lvl < MAX_WEBGL_MIP_LEVELS; lvl++) {
                  const lvlBytes = (_ReflectApply(_MapGet, slots, [`${target}:${lvl}`]) as number | undefined) ?? 0;
                  if (lvlBytes > baseBytes) baseBytes = lvlBytes;
                  const lvlExtra = (extraSlots ? (_ReflectApply(_MapGet, extraSlots, [`${target}:${lvl}`]) as number | undefined) : undefined) ?? 0;
                  if (lvlExtra > mipExtraBytes) mipExtraBytes = lvlExtra;
                }
              }
            }
            if (baseBytes > 0) {
              // 1D-aspect textures (e.g. 4096x1 or 4096x1x64 TEXTURE_2D_ARRAY) halve only one axis per
              // mip level (~1.0x baseBytes extra vs 1/3x for square 2D textures); bill the exact mip chain.
              const mipBytes = _MathMax(_MathCeil(baseBytes / 3), mipExtraBytes);
              if (baseBytes + mipBytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
                throw new _RangeError(
                  `WebGL generateMipmap total texture allocation (${baseBytes + mipBytes} bytes) exceeds per-texture limit.`,
                );
              }
              update = prepareTextureSlot(tex, `${target}:mipchain`, mipBytes, "WebGL generateMipmap");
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
          // Per WebGL2 §3.7.4, the 4/5-arg `(target, srcData, usage, srcOffset, length)` overload
          // ONLY applies to WebGL2 with an `ArrayBufferView`. WebGL 1.0 (and WebGL 2.0 with a raw
          // `ArrayBuffer`) match the 3-arg overload and silently ignore args 4 and 5.
          // Coerce srcOffset/length BEFORE reading byteLength so a valueOf() callback cannot
          // resize an ES2024 resizable ArrayBuffer after budget measurement (TOCTOU).
          const supportsSliceArgs = isWebGL2 && _ArrayBufferIsView(sizeOrData);
          const hasSrcOffset = supportsSliceArgs && args.length >= 4 && args[3] !== undefined;
          const hasLen = supportsSliceArgs && args.length >= 5 && args[4] !== undefined;
          const srcOffset = hasSrcOffset ? toGLenum(args[3]) : undefined;
          const len = hasLen ? toGLenum(args[4]) : undefined;
          bytes = bufferSourceByteLength(sizeOrData);
          if (len !== undefined && len > 0) {
            let bpe = 1;
            if (_typedArrayLenGet && bytes > 0) {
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
        const bufBinding = bufferBindingForTarget(target);
        const buf = getBound(this, bufBinding);
        const prevBytes = buf ? webglBudget.objectBytes(buf) : 0;
        const isShrink = Boolean(buf && bytes < prevBytes);
        const update =
          buf && !isShrink
            ? webglBudget.prepareObjectUpdate(buf, bytes, "WebGL bufferData")
            : { commit() {}, rollback() {} };
        try {
          const res = _ReflectApply(orig, this, fwd);
          if (isShrink && buf && bufBinding !== null && origGetBufParam) {
            try {
              const actualSize = _Number(_ReflectApply(origGetBufParam, this, [target, 0x8764 /* BUFFER_SIZE */]));
              if (_isFinite(actualSize) && actualSize === bytes) {
                webglBudget.prepareObjectUpdate(buf, bytes, "WebGL bufferData").commit();
              }
            } catch {
              /* retain previous tracked bytes if GL state cannot be verified */
            }
          } else {
            update.commit();
          }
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
        if (target === 0x8893 /* ELEMENT_ARRAY_BUFFER */) {
          const queryBoundVao = isWebGL2 || (Boolean(this && typeof this === "object") && _ReflectApply(_WeakSetHas, hasOesVaoExt, [this as object]));
          const vao = getBoundVaoOrDefault(this, queryBoundVao);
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
        syncVaoAttribBinding(this, index);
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

    const origDrawingBufferWidthGet = _ObjectGetOwnPropertyDescriptor(proto, "drawingBufferWidth")?.get;
    const origDrawingBufferHeightGet = _ObjectGetOwnPropertyDescriptor(proto, "drawingBufferHeight")?.get;
    const origDrawingBufferFormatGet = _ObjectGetOwnPropertyDescriptor(proto, "drawingBufferFormat")?.get;

    wrapMethod("drawingBufferStorage", (orig) => {
      return function (this: unknown, ...args: unknown[]) {
        if (args.length < 3) return _ReflectApply(orig, this, args);
        const sizedFormat = toGLenum(args[0]);
        const w = toGLint(args[1]);
        const h = toGLint(args[2]);
        if (w > maxDim || h > maxDim || w < 0 || h < 0) {
          throw new _RangeError(`WebGL drawingBufferStorage (${w}x${h}) exceeds maximum dimension ${maxDim}.`);
        }
        const colorBpp = webglBytesPerPixel(sizedFormat);
        const colorBytes = w * h * colorBpp;
        if (!_isFinite(colorBytes) || colorBytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL drawingBufferStorage allocation (${colorBytes} bytes) exceeds per-surface limit.`);
        }
        const meta =
          this && typeof this === "object"
            ? (_ReflectApply(_WeakMapGet, drawingBufferMeta, [this as object]) as CanvasBackingInfo | undefined)
            : undefined;
        const samples = meta?.antialias ? 4 : 1;
        const effBpp = meta
          ? colorBpp * samples + (meta.antialias ? colorBpp : 0) + (meta.depthOrStencil ? 4 * samples : 0)
          : colorBpp;
        const bytes = w * h * effBpp;
        if (!_isFinite(bytes) || bytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
          throw new _RangeError(`WebGL drawingBufferStorage allocation (${bytes} bytes) exceeds per-surface limit.`);
        }
        let token: object | null = null;
        if (this && typeof this === "object") {
          token = _ReflectApply(_WeakMapGet, drawingBufferTokens, [this as object]) as object | undefined ?? null;
          if (!token) {
            token = _ObjectCreate(null) as object;
            _ReflectApply(_WeakMapSet, drawingBufferTokens, [this as object, token]);
          }
        }
        const prevBytes = token ? webglBudget.objectBytes(token) : 0;
        const isShrink = Boolean(token && bytes < prevBytes);
        const update =
          token && !isShrink
            ? webglBudget.prepareObjectUpdate(token, bytes, "WebGL drawingBufferStorage")
            : { commit() {}, rollback() {} };
        try {
          const res = _ReflectApply(orig, this, [sizedFormat, w, h]);
          let formatVerified = false;
          if (origDrawingBufferFormatGet) {
            try {
              formatVerified = _Number(_ReflectApply(origDrawingBufferFormatGet, this, [])) === sizedFormat;
            } catch {
              formatVerified = false;
            }
          }
          // Persist format upgrades onto the shared CanvasBackingInfo record so subsequent
          // `canvas.width`/`height` resizes bill the upgraded BPP (e.g. RGBA16F = 8 BPP)
          // instead of falling back to the initial RGBA8 (4 BPP) estimate.
          if (meta) {
            if (colorBpp >= meta.colorBpp || formatVerified) {
              meta.colorBpp = colorBpp;
              meta.webglBpp = effBpp;
            }
          }
          if (isShrink && token && origDrawingBufferWidthGet && origDrawingBufferHeightGet) {
            try {
              const actualW = _Number(_ReflectApply(origDrawingBufferWidthGet, this, []));
              const actualH = _Number(_ReflectApply(origDrawingBufferHeightGet, this, []));
              const formatMatches = w === 0 || h === 0 || formatVerified;
              if (actualW === w && actualH === h && formatMatches) {
                webglBudget.prepareObjectUpdate(token, bytes, "WebGL drawingBufferStorage").commit();
              }
            } catch {
              /* retain previous tracked bytes if GL state cannot be verified */
            }
          } else {
            update.commit();
          }
          return res;
        } catch (err) {
          update.rollback();
          throw err;
        }
      };
    });

    wrapMethod("getExtension", (orig) => {
      return function (this: unknown, name: unknown) {
        const nameStr = _String(name);
        const lowerName = _ReflectApply(_StringToLowerCase, nameStr, []) as string;
        // Block WEBGL_lose_context (prevents killing shared contexts across resets) and
        // WEBGL_shader_pixel_local_storage (whose FBO plane attachments retain GPU textures
        // past deleteTexture outside standard framebufferTexture2D/multiview tracking).
        if (lowerName === "webgl_lose_context" || lowerName === "webgl_shader_pixel_local_storage") {
          return null;
        }
        const ext = _ReflectApply(orig, this, [nameStr]);
        if (!isWebGL2 && ext && typeof ext === "object" && lowerName === "webgl_draw_buffers") {
          if (this && typeof this === "object") _ReflectApply(_WeakSetAdd, hasDrawBuffersExt, [this as object]);
        }
        if (!isWebGL2 && ext && typeof ext === "object" && lowerName === "oes_vertex_array_object") {
          if (this && typeof this === "object") {
            _ReflectApply(_WeakSetAdd, hasOesVaoExt, [this as object]);
            _ReflectApply(_WeakMapSet, vaoExtOwner, [ext as object, this as object]);
          }
          const extProto = _ObjectGetPrototypeOf(ext) as object | null;
          const target = extProto && extProto !== Object.prototype ? extProto : (ext as object);
          if (!_ReflectApply(_WeakSetHas, wrappedVaoExts, [target])) {
            _ReflectApply(_WeakSetAdd, wrappedVaoExts, [target]);
            const createDesc = _ObjectGetOwnPropertyDescriptor(target, "createVertexArrayOES");
            if (createDesc && typeof createDesc.value === "function" && createDesc.configurable !== false) {
              const origCreate = createDesc.value as () => unknown;
              _ObjectDefineProperty(target, "createVertexArrayOES", {
                configurable: false,
                writable: false,
                enumerable: createDesc.enumerable ?? true,
                value(this: unknown) {
                  const vao = _ReflectApply(origCreate, this, arguments);
                  const ownerCtx =
                    this && typeof this === "object" ? _ReflectApply(_WeakMapGet, vaoExtOwner, [this as object]) : undefined;
                  trackResourceOwner(ownerCtx, vao);
                  return vao;
                },
              });
            }
            const delDesc = _ObjectGetOwnPropertyDescriptor(target, "deleteVertexArrayOES");
            if (delDesc && typeof delDesc.value === "function" && delDesc.configurable !== false) {
              const origDel = delDesc.value as (vao: unknown) => void;
              _ObjectDefineProperty(target, "deleteVertexArrayOES", {
                configurable: false,
                writable: false,
                enumerable: delDesc.enumerable ?? true,
                value(this: unknown, vao: unknown) {
                  const r = _ReflectApply(origDel, this, arguments);
                  const ownerCtx =
                    this && typeof this === "object" ? _ReflectApply(_WeakMapGet, vaoExtOwner, [this as object]) : undefined;
                  if (canDeleteOnContext(ownerCtx, vao)) {
                    releaseContainer(vao);
                  }
                  return r;
                },
              });
            }
          }
        }
        if (
          isWebGL2 &&
          ext &&
          typeof ext === "object" &&
          (lowerName === "ovr_multiview2" || lowerName === "oculus_multiview")
        ) {
          if (this && typeof this === "object") {
            _ReflectApply(_WeakMapSet, multiviewExtOwner, [ext as object, this as object]);
          }
          const extProto = _ObjectGetPrototypeOf(ext) as object | null;
          const target = extProto && extProto !== Object.prototype ? extProto : (ext as object);
          if (!_ReflectApply(_WeakSetHas, wrappedMultiviewExts, [target])) {
            _ReflectApply(_WeakSetAdd, wrappedMultiviewExts, [target]);
            for (const mvMethod of [
              "framebufferTextureMultiviewOVR",
              "framebufferTextureMultisampleMultiviewOVR",
            ] as const) {
              const mvDesc = _ObjectGetOwnPropertyDescriptor(target, mvMethod);
              if (mvDesc && typeof mvDesc.value === "function" && mvDesc.configurable !== false) {
                const origMv = mvDesc.value as (...a: unknown[]) => unknown;
                _ObjectDefineProperty(target, mvMethod, {
                  configurable: false,
                  writable: false,
                  enumerable: mvDesc.enumerable ?? true,
                  value(this: unknown, ...mvArgs: unknown[]) {
                    const ownerCtx =
                      this && typeof this === "object"
                        ? _ReflectApply(_WeakMapGet, multiviewExtOwner, [this as object])
                        : undefined;
                    if (mvArgs.length < 2) return _ReflectApply(origMv, this, mvArgs);
                    const fbTarget = toGLenum(mvArgs[0]);
                    const attachment = toGLenum(mvArgs[1]);
                    const fwdArgs: unknown[] = [fbTarget, attachment];
                    for (let ai = 2; ai < mvArgs.length; ai++) {
                      fwdArgs[ai] = ai === 2 ? mvArgs[ai] : toGLint(mvArgs[ai]);
                    }
                    let msaaRetainer: object | null = null;
                    let msaaUpdate: { commit(): void; rollback(): void } = { commit() {}, rollback() {} };
                    let effectiveMsaaSamples = 0;
                    let requestedSamples = 0;
                    const queryAtt = attachment === 0x821a /* DEPTH_STENCIL_ATTACHMENT */ ? 0x8d00 : attachment;
                    const preFb =
                      ownerCtx && isQueryValidFbAttachment(ownerCtx, attachment)
                        ? getBound(ownerCtx, fboBindingForTarget(fbTarget, isWebGL2))
                        : null;
                    const preAttached = preFb ? getContainerSlot(preFb, `fbo:${queryAtt}`) : null;
                    const preStencilAttached =
                      preFb && attachment === 0x821a ? getContainerSlot(preFb, `fbo:${0x8d20}`) : null;
                    const preMsaaMeta = preFb ? getFboMsaaEntry(preFb, `fbo:msaa:${queryAtt}`) : null;
                    if (mvMethod === "framebufferTextureMultisampleMultiviewOVR") {
                      const samples = fwdArgs.length >= 5 ? (fwdArgs[4] as number) : 0;
                      const numViews = fwdArgs.length >= 7 ? (fwdArgs[6] as number) : 0;
                      requestedSamples = samples;
                      if (
                        !_isFinite(samples) ||
                        samples < 0 ||
                        samples > MAX_WEBGL_MSAA_SAMPLES ||
                        !_isFinite(numViews) ||
                        numViews < 0 ||
                        numViews > MAX_WEBGL_3D_DEPTH
                      ) {
                        throw new _RangeError(
                          `WebGL framebufferTextureMultisampleMultiviewOVR (${samples}x, ${numViews} views) exceeds safety limits.`,
                        );
                      }
                      // Per OpenGL ES 3.0 §4.4.2.1 / OVR_multiview_multisampled_render_to_texture,
                      // any non-zero `samples` rounds UP to the driver's minimum MSAA sample count
                      // (typically 4x on ANGLE/Metal/D3D/Vulkan). Bill at least 4x for samples >= 1.
                      effectiveMsaaSamples = samples >= 1 ? _MathMax(samples, 4) : 0;
                      const tex = fwdArgs[2];
                      const texBytes = tex && typeof tex === "object" ? webglBudget.objectBytes(tex as object) : 0;
                      const implicitMsaaBytes =
                        tex && effectiveMsaaSamples > 0 && texBytes > 0 ? texBytes * effectiveMsaaSamples : 0;
                      if (!_isFinite(implicitMsaaBytes) || implicitMsaaBytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
                        throw new _RangeError(
                          `WebGL framebufferTextureMultisampleMultiviewOVR implicit MSAA allocation (${implicitMsaaBytes} bytes) exceeds per-buffer limit.`,
                        );
                      }
                      if (preFb && tex && typeof tex === "object" && effectiveMsaaSamples > 0) {
                        msaaRetainer = _ObjectCreate(null) as object;
                        if (implicitMsaaBytes > 0) {
                          msaaUpdate = webglBudget.prepareObjectUpdate(
                            msaaRetainer,
                            implicitMsaaBytes,
                            "WebGL framebufferTextureMultisampleMultiviewOVR",
                          );
                        }
                      }
                    }
                    let res: unknown;
                    try {
                      res = _ReflectApply(origMv, this, fwdArgs);
                      msaaUpdate.commit();
                    } catch (err) {
                      msaaUpdate.rollback();
                      throw err;
                    }
                    if (mvMethod === "framebufferTextureMultisampleMultiviewOVR" && ownerCtx) {
                      syncFramebufferAttachment(ownerCtx, fbTarget, attachment, false);
                      const fb = getBound(ownerCtx, fboBindingForTarget(fbTarget, isWebGL2));
                      const tex = fwdArgs[2];
                      if (fb && isQueryValidFbAttachment(ownerCtx, attachment)) {
                        const attached = readActualFbAttachment(ownerCtx, fbTarget, queryAtt);
                        const actualSamples = readActualFbAttachmentSamples(ownerCtx, fbTarget, queryAtt);
                        if (attached && tex && attached === tex && msaaRetainer && effectiveMsaaSamples > 0) {
                          const resolvedSamples =
                            actualSamples !== null && actualSamples > effectiveMsaaSamples
                              ? actualSamples
                              : effectiveMsaaSamples;
                          if (
                            preMsaaMeta &&
                            preMsaaMeta.tex === attached &&
                            preMsaaMeta.samples > resolvedSamples &&
                            actualSamples !== null &&
                            actualSamples !== requestedSamples
                          ) {
                            // Silent GL error on a sample-downgrade call: keep the higher existing retainer.
                            webglBudget.releaseObject(msaaRetainer);
                          } else {
                            if (resolvedSamples > effectiveMsaaSamples) {
                              const curTexBytes = webglBudget.objectBytes(attached);
                              const actualMsaaBytes = curTexBytes * resolvedSamples;
                              const rollbackOverLimitMsaa = (limitErr: unknown): never => {
                                // Native attach already succeeded; try detaching the over-limit
                                // attachment before releasing the retainer. If detaching fails
                                // and the attachment stays live, keep `msaaRetainer` tracked on
                                // the FBO so resize/detach/FBO-delete accounting stays intact.
                                try {
                                  _ReflectApply(origMv, this, [fbTarget, attachment, null, 0, 0, 0, 1]);
                                } catch {
                                  /* ignore detach failure */
                                }
                                const afterDetach = readActualFbAttachment(ownerCtx, fbTarget, queryAtt);
                                const afterDetachStencil =
                                  attachment === 0x821a ? readActualFbAttachment(ownerCtx, fbTarget, 0x8d20) : null;
                                if (afterDetach === null && afterDetachStencil === null) {
                                  webglBudget.releaseObject(msaaRetainer!);
                                  setContainerSlot(fb, `fbo:${queryAtt}`, null);
                                  clearFboMsaaSlot(fb, `fbo:msaa:${queryAtt}`);
                                  if (attachment === 0x821a) {
                                    setContainerSlot(fb, `fbo:${0x8d20}`, null);
                                    clearFboMsaaSlot(fb, `fbo:msaa:${0x8d20}`);
                                  }
                                } else {
                                  if (afterDetach !== null) {
                                    setFboMsaaSlot(fb, `fbo:msaa:${queryAtt}`, {
                                      tex: afterDetach,
                                      samples: resolvedSamples,
                                      retainer: msaaRetainer!,
                                    });
                                  } else {
                                    setContainerSlot(fb, `fbo:${queryAtt}`, null);
                                    clearFboMsaaSlot(fb, `fbo:msaa:${queryAtt}`);
                                  }
                                  if (attachment === 0x821a) {
                                    if (afterDetachStencil !== null) {
                                      setFboMsaaSlot(fb, `fbo:msaa:${0x8d20}`, {
                                        tex: afterDetachStencil,
                                        samples: resolvedSamples,
                                        retainer: msaaRetainer!,
                                      });
                                    } else {
                                      setContainerSlot(fb, `fbo:${0x8d20}`, null);
                                      clearFboMsaaSlot(fb, `fbo:msaa:${0x8d20}`);
                                    }
                                  }
                                }
                                throw limitErr;
                              };
                              if (!_isFinite(actualMsaaBytes) || actualMsaaBytes > MAX_WEBGL_SINGLE_ALLOC_BYTES) {
                                rollbackOverLimitMsaa(
                                  new _RangeError(
                                    `WebGL framebufferTextureMultisampleMultiviewOVR actual MSAA allocation (${resolvedSamples}x, ${actualMsaaBytes} bytes) exceeds per-buffer limit.`,
                                  ),
                                );
                              }
                              if (actualMsaaBytes > 0) {
                                try {
                                  webglBudget
                                    .prepareObjectUpdate(
                                      msaaRetainer,
                                      actualMsaaBytes,
                                      "WebGL framebufferTextureMultisampleMultiviewOVR",
                                    )
                                    .commit();
                                } catch (budgetErr) {
                                  rollbackOverLimitMsaa(budgetErr);
                                }
                              }
                            }
                            setFboMsaaSlot(fb, `fbo:msaa:${queryAtt}`, {
                              tex: attached,
                              samples: resolvedSamples,
                              retainer: msaaRetainer,
                            });
                            if (attachment === 0x821a) {
                              const nextStencil = readActualFbAttachment(ownerCtx, fbTarget, 0x8d20);
                              if (nextStencil === attached) {
                                // Track the shared MSAA retainer on STENCIL_ATTACHMENT too so
                                // detaching DEPTH_ATTACHMENT alone cannot release the live
                                // multisampled stencil attachment or bypass resize re-billing.
                                setFboMsaaSlot(fb, `fbo:msaa:${0x8d20}`, {
                                  tex: attached,
                                  samples: resolvedSamples,
                                  retainer: msaaRetainer,
                                });
                              } else if (
                                nextStencil !== preStencilAttached ||
                                nextStencil === null ||
                                readActualFbAttachmentSamples(ownerCtx, fbTarget, 0x8d20) === 0
                              ) {
                                clearFboMsaaSlot(fb, `fbo:msaa:${0x8d20}`);
                              }
                            }
                          }
                        } else {
                          if (msaaRetainer) webglBudget.releaseObject(msaaRetainer);
                          // Only drop an existing implicit MSAA retainer when the attachment actually
                          // detached/changed or GL confirms non-multisampled (0 samples).
                          if (attached !== preAttached || attached === null || actualSamples === 0) {
                            clearFboMsaaSlot(fb, `fbo:msaa:${queryAtt}`);
                          }
                          if (attachment === 0x821a) {
                            const nextStencil = readActualFbAttachment(ownerCtx, fbTarget, 0x8d20);
                            if (
                              nextStencil !== preStencilAttached ||
                              nextStencil === null ||
                              readActualFbAttachmentSamples(ownerCtx, fbTarget, 0x8d20) === 0
                            ) {
                              clearFboMsaaSlot(fb, `fbo:msaa:${0x8d20}`);
                            }
                          }
                        }
                      } else if (msaaRetainer) {
                        webglBudget.releaseObject(msaaRetainer);
                      }
                    } else {
                      syncFramebufferAttachment(ownerCtx, fbTarget, attachment);
                    }
                    return res;
                  },
                });
              }
            }
          }
        }
        // Seal [LegacyNoInterfaceObject] WebGL extension prototypes (and their methods/accessors)
        // on first retrieval so untrusted code cannot plant persistent cross-epoch expandos or
        // hijack extension methods across reused frames.
        if (ext && typeof ext === "object") {
          let extProto = _ObjectGetPrototypeOf(ext) as object | null;
          let extProtoDepth = 0;
          while (extProto && extProto !== Object.prototype && ++extProtoDepth <= 16) {
            sealWebglObject(extProto);
            extProto = _ObjectGetPrototypeOf(extProto) as object | null;
          }
        }
        return ext;
      };
    });

    for (const delContainer of ["deleteFramebuffer", "deleteVertexArray", "deleteTransformFeedback"] as const) {
      wrapMethod(delContainer, (orig) => {
        return function (this: unknown, obj: unknown) {
          const res = _ReflectApply(orig, this, arguments);
          if (!canDeleteOnContext(this, obj)) return res;
          // Per OpenGL ES 3.0 / WebGL2 spec, deleteTransformFeedback fails with INVALID_OPERATION
          // while the TransformFeedback is active (including paused), leaving it alive and retaining
          // its bound buffers in VRAM. Verify via isTransformFeedback() without consuming getError().
          if (delContainer === "deleteTransformFeedback" && origIsTransformFeedback) {
            try {
              if (_ReflectApply(origIsTransformFeedback, this, [obj])) return res;
            } catch {
              return res;
            }
          }
          releaseContainer(obj);
          return res;
        };
      });
    }

    for (const delMethod of ["deleteTexture", "deleteRenderbuffer", "deleteBuffer"] as const) {
      wrapMethod(delMethod, (orig) => {
        return function (this: unknown, obj: unknown) {
          const res = _ReflectApply(orig, this, arguments);
          if (obj && typeof obj === "object" && canDeleteOnContext(this, obj)) {
            // Per WebGL 1.0 §5.14 / OpenGL ES 3.0 §5.1.2-5.1.3, deleting an already-deleted
            // texture, renderbuffer, or buffer is a complete no-op and MUST NOT detach it from
            // any currently bound container that still retains its VRAM.
            if (_ReflectApply(_WeakSetHas, deletedResources, [obj])) {
              return res;
            }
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
              const queryBoundVao = isWebGL2 || (Boolean(this && typeof this === "object") && _ReflectApply(_WeakSetHas, hasOesVaoExt, [this as object]));
              const boundVao = getBoundVaoOrDefault(this, queryBoundVao);
              if (boundVao) {
                const vaoSlots = _ReflectApply(_WeakMapGet, containerSlots, [boundVao]) as Map<string, object> | undefined;
                if (vaoSlots && _ReflectApply(_MapGet, vaoSlots, ["ebo"]) === obj) {
                  setContainerSlot(boundVao, "ebo", null);
                }
              }
              if (isWebGL2) {
                // Per OpenGL ES 3.0 §5.1.2 / WebGL2, glDeleteBuffers does NOT detach a buffer
                // from the currently bound TransformFeedback (default or custom) while transform
                // feedback is active (including paused), so VRAM stays pinned until endTransformFeedback.
                let tfActive = false;
                if (origGetParam) {
                  try {
                    tfActive = Boolean(_ReflectApply(origGetParam, this, [0x8e24 /* TRANSFORM_FEEDBACK_ACTIVE */]));
                  } catch {
                    tfActive = true;
                  }
                }
                if (!tfActive) {
                  detachAllSlotsForResource(getBoundTransformFeedbackOrDefault(this), obj);
                }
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

  return {
    graphics: graphicsBudget,
    webgl: webglBudget,
    revokeTrackedBlobUrls: () => {
      abortActiveImageInspections();
      revokeTrackedBlobUrlsImpl();
    },
  };
}

const sealedWebglObjects = new _WeakSet<object>();

function sealWebglObject(obj: object | null | undefined): void {
  if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return;
  if (obj === Object.prototype || obj === Function.prototype) return;
  if (_ReflectApply(_WeakSetHas, sealedWebglObjects, [obj])) return;
  _ReflectApply(_WeakSetAdd, sealedWebglObjects, [obj]);
  const keys = _ReflectOwnKeys(obj);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const desc = _ObjectGetOwnPropertyDescriptor(obj, key);
    if (!desc) continue;
    if ("value" in desc && typeof desc.value === "function") sealWebglObject(desc.value);
    if (typeof desc.get === "function") sealWebglObject(desc.get);
    if (typeof desc.set === "function") sealWebglObject(desc.set);
    if (desc.configurable === false) continue;
    try {
      if ("get" in desc || "set" in desc) {
        _ObjectDefineProperty(obj, key, {
          configurable: false,
          enumerable: desc.enumerable ?? false,
          get: desc.get,
          set: desc.set,
        });
      } else {
        _ObjectDefineProperty(obj, key, {
          configurable: false,
          writable: false,
          enumerable: desc.enumerable ?? false,
          value: desc.value,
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
}

/**
 * Seal `WebGLRenderingContext` / `WebGL2RenderingContext` constructors, prototypes, and an
 * optional live host WebGL context (`Object.preventExtensions` + non-writable/non-configurable
 * own descriptors) so untrusted code cannot patch `drawArrays` or attach persistent hooks.
 */
export function sealWebglPrototypes(hostGl?: object | null): void {
  if (typeof WebGLRenderingContext !== "undefined") {
    sealWebglObject(WebGLRenderingContext.prototype);
    sealWebglObject(WebGLRenderingContext);
  }
  if (typeof WebGL2RenderingContext !== "undefined") {
    sealWebglObject(WebGL2RenderingContext.prototype);
    sealWebglObject(WebGL2RenderingContext);
  }
  if (hostGl && typeof hostGl === "object") {
    sealWebglObject(hostGl);
  }
}
