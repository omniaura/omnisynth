// Runtime hardening for the isolated Hydra visuals frame.
// Extracted into a standalone module so both hydra/main.ts and unit tests exercise
// the exact same locking, setFunction validation, output.draw guard, and sketch-reset logic.

const _ObjectCreate = Object.create;
const _ObjectFreeze = Object.freeze;
const _ObjectIsFrozen = Object.isFrozen;
const _ObjectIsExtensible = Object.isExtensible;
const _ObjectPreventExtensions = Object.preventExtensions;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetOwnPropertyNames = Object.getOwnPropertyNames;
const _ObjectKeys = Object.keys;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectHasOwn = Object.hasOwn;
const _ReflectApply = Reflect.apply;
const _ReflectDeleteProperty = Reflect.deleteProperty;
const _ReflectOwnKeys = Reflect.ownKeys;
const _FunctionBind = Function.prototype.bind;
const _Set = Set;
const _SetHas = Set.prototype.has;
const _SetAdd = Set.prototype.add;
const _SetDelete = Set.prototype.delete;
const _SetClear = Set.prototype.clear;
const _SetValues = Set.prototype.values;
const _SetIterNext = (_ObjectGetPrototypeOf(new _Set().values()) as { next: () => IteratorResult<unknown> }).next;
const _Map = Map;
const _MapGet = Map.prototype.get;
const _MapSet = Map.prototype.set;
const _MapHas = Map.prototype.has;
const _MapClear = Map.prototype.clear;
const _MapEntries = Map.prototype.entries;
const _MapIterNext = (_ObjectGetPrototypeOf(new _Map().entries()) as { next: () => IteratorResult<[unknown, unknown]> }).next;
const _MathFloor = Math.floor;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _WeakMap = WeakMap;
const _WeakMapGet = WeakMap.prototype.get;
const _WeakMapSet = WeakMap.prototype.set;
const _WeakMapDelete = WeakMap.prototype.delete;
const _WeakSet = WeakSet;
const _WeakSetAdd = WeakSet.prototype.add;
const _WeakSetDelete = WeakSet.prototype.delete;
const _WeakSetHas = WeakSet.prototype.has;
const _RegExpTest = RegExp.prototype.test;
const _isArray = Array.isArray;
const _isArrayBufferView = ArrayBuffer.isView;
const _Error = Error;
const _TypeError = TypeError;
const _RangeError = RangeError;
const _String = String;
const _StringSlice = String.prototype.slice;
const _StringCharCodeAt = String.prototype.charCodeAt;
const _Number = Number;
const _isFinite = Number.isFinite;
const _SymbolToStringTag = Symbol.toStringTag;
const _ObjectToString = Object.prototype.toString;
// Capture native WebIDL prototypes and brand-checked getters at module load so `Proxy`
// wrappers and reparented prototype chains (e.g. `Object.setPrototypeOf(canvas, fakeProto)`
// with a `Symbol.toStringTag` or `regl` getter) cannot smuggle NDArray/option descriptors.
const _htmlCanvasProto: object | null =
  typeof HTMLCanvasElement === "function" ? HTMLCanvasElement.prototype : null;
const _offscreenCanvasProto: object | null =
  typeof OffscreenCanvas === "function" ? OffscreenCanvas.prototype : null;
const _imageBitmapProto: object | null =
  typeof ImageBitmap === "function" ? ImageBitmap.prototype : null;
const _htmlImageProto: object | null =
  typeof HTMLImageElement === "function" ? HTMLImageElement.prototype : null;
const _htmlVideoProto: object | null =
  typeof HTMLVideoElement === "function" ? HTMLVideoElement.prototype : null;
const _imageDataProto: object | null =
  typeof ImageData === "function" ? ImageData.prototype : null;
const _htmlCanvasWidthGet =
  typeof HTMLCanvasElement === "function"
    ? _ObjectGetOwnPropertyDescriptor(HTMLCanvasElement.prototype, "width")?.get
    : undefined;
const _htmlCanvasHeightGet =
  typeof HTMLCanvasElement === "function"
    ? _ObjectGetOwnPropertyDescriptor(HTMLCanvasElement.prototype, "height")?.get
    : undefined;
const _offscreenCanvasWidthGet =
  typeof OffscreenCanvas === "function"
    ? _ObjectGetOwnPropertyDescriptor(OffscreenCanvas.prototype, "width")?.get
    : undefined;
const _offscreenCanvasHeightGet =
  typeof OffscreenCanvas === "function"
    ? _ObjectGetOwnPropertyDescriptor(OffscreenCanvas.prototype, "height")?.get
    : undefined;
const _imageBitmapWidthGet =
  typeof ImageBitmap === "function"
    ? _ObjectGetOwnPropertyDescriptor(ImageBitmap.prototype, "width")?.get
    : undefined;
const _imageBitmapHeightGet =
  typeof ImageBitmap === "function"
    ? _ObjectGetOwnPropertyDescriptor(ImageBitmap.prototype, "height")?.get
    : undefined;
const _htmlImageNaturalWidthGet =
  typeof HTMLImageElement === "function"
    ? _ObjectGetOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth")?.get
    : undefined;
const _htmlImageNaturalHeightGet =
  typeof HTMLImageElement === "function"
    ? _ObjectGetOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalHeight")?.get
    : undefined;
const _htmlVideoWidthGet =
  typeof HTMLVideoElement === "function"
    ? _ObjectGetOwnPropertyDescriptor(HTMLVideoElement.prototype, "videoWidth")?.get
    : undefined;
const _htmlVideoHeightGet =
  typeof HTMLVideoElement === "function"
    ? _ObjectGetOwnPropertyDescriptor(HTMLVideoElement.prototype, "videoHeight")?.get
    : undefined;
const _imageDataDataGet =
  typeof ImageData === "function"
    ? _ObjectGetOwnPropertyDescriptor(ImageData.prototype, "data")?.get
    : undefined;
const _imageDataWidthGet =
  typeof ImageData === "function"
    ? _ObjectGetOwnPropertyDescriptor(ImageData.prototype, "width")?.get
    : undefined;
const _EventTargetAddListener =
  typeof EventTarget !== "undefined" ? EventTarget.prototype.addEventListener : undefined;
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
const isTrustedHydraEvent = (ev: Event): boolean => {
  if (typeof _EventIsTrustedGet !== "function") return false;
  try {
    return _ReflectApply(_EventIsTrustedGet, ev, []) === true;
  } catch {
    return false;
  }
};
const _MouseEventPageXGet =
  typeof MouseEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(MouseEvent.prototype, "pageX")?.get : undefined;
const _MouseEventPageYGet =
  typeof MouseEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(MouseEvent.prototype, "pageY")?.get : undefined;
const _MouseEventClientXGet =
  typeof MouseEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(MouseEvent.prototype, "clientX")?.get : undefined;
const _MouseEventClientYGet =
  typeof MouseEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(MouseEvent.prototype, "clientY")?.get : undefined;
const _MouseEventButtonsGet =
  typeof MouseEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(MouseEvent.prototype, "buttons")?.get : undefined;
const _MouseEventAltKeyGet =
  typeof MouseEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(MouseEvent.prototype, "altKey")?.get : undefined;
const _MouseEventShiftKeyGet =
  typeof MouseEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(MouseEvent.prototype, "shiftKey")?.get : undefined;
const _MouseEventCtrlKeyGet =
  typeof MouseEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(MouseEvent.prototype, "ctrlKey")?.get : undefined;
const _MouseEventMetaKeyGet =
  typeof MouseEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(MouseEvent.prototype, "metaKey")?.get : undefined;
const _KeyboardEventAltKeyGet =
  typeof KeyboardEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(KeyboardEvent.prototype, "altKey")?.get : undefined;
const _KeyboardEventShiftKeyGet =
  typeof KeyboardEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(KeyboardEvent.prototype, "shiftKey")?.get : undefined;
const _KeyboardEventCtrlKeyGet =
  typeof KeyboardEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(KeyboardEvent.prototype, "ctrlKey")?.get : undefined;
const _KeyboardEventMetaKeyGet =
  typeof KeyboardEvent !== "undefined" ? _ObjectGetOwnPropertyDescriptor(KeyboardEvent.prototype, "metaKey")?.get : undefined;
const _imageDataHeightGet =
  typeof ImageData === "function"
    ? _ObjectGetOwnPropertyDescriptor(ImageData.prototype, "height")?.get
    : undefined;
const _ArrayBuffer = ArrayBuffer;
const _Uint8Array = Uint8Array;
const _u8Set = Uint8Array.prototype.set;
const _typedArrayProto = _ObjectGetPrototypeOf(Uint8Array.prototype) as object;
const _typedArrayByteLengthGet = _ObjectGetOwnPropertyDescriptor(_typedArrayProto, "byteLength")?.get;
const _typedArrayByteOffsetGet = _ObjectGetOwnPropertyDescriptor(_typedArrayProto, "byteOffset")?.get;
const _typedArrayBufferGet = _ObjectGetOwnPropertyDescriptor(_typedArrayProto, "buffer")?.get;
// Exact 9 legacy TypedArray prototypes recognized by regl/lib/util/is-typed-array.js.
// DataView, BigInt64Array, BigUint64Array, Float16Array, subclasses, and reparented views
// fail regl's isTypedArray() and fall through to isNDArrayLike(), which would allocate
// unbounded pre-GL pool memory if expando shape/stride/data properties are attached.
type ReglTypedArrayCtor = new (buffer: ArrayBuffer) => ArrayBufferView;
const _REGL_TYPED_ARRAY_CTORS = new _Map<object, ReglTypedArrayCtor>([
  [Uint8Array.prototype, Uint8Array],
  [Uint16Array.prototype, Uint16Array],
  [Uint32Array.prototype, Uint32Array],
  [Int8Array.prototype, Int8Array],
  [Int16Array.prototype, Int16Array],
  [Int32Array.prototype, Int32Array],
  [Float32Array.prototype, Float32Array],
  [Float64Array.prototype, Float64Array],
  [Uint8ClampedArray.prototype, Uint8ClampedArray],
]);
const _REGL_TYPED_ARRAY_PROTOS = new _Set<object>([
  Uint8Array.prototype,
  Uint16Array.prototype,
  Uint32Array.prototype,
  Int8Array.prototype,
  Int16Array.prototype,
  Int32Array.prototype,
  Float32Array.prototype,
  Float64Array.prototype,
  Uint8ClampedArray.prototype,
]);

const HYDRA_BLOCKED_GLSL_LOOP_WORDS = new _Set(["for", "while", "do"]);
const MAX_HYDRA_CUSTOM_CALL_WEIGHT = 32;
const MAX_HYDRA_CUSTOM_BUILTIN_COST = 96;
const MAX_HYDRA_RENDER_SHADER_COST = 4096;
// Price non-whitespace GLSL body tokens/operators so loop-free arithmetic/matrix chains
// (e.g. `mat4 * vec4` repeated 1,400 times with zero priced calls) cannot fan out millions
// of GPU ALU operations per pixel per frame.
const HYDRA_GLSL_BODY_COST_UNIT_CHARS = 64;
// Static per-invocation cost weights for built-in GLSL helpers (Hydra's 3D simplex
// `_noise`, nested-loop `voronoi`, texture fetches, Hydra shader helpers, and GLSL ES
// transcendental/vector math) so loop-free custom functions cannot fan out millions of
// heavy operations per pixel per frame. Any non-constructor function call not listed here
// defaults to cost 1 (never 0).
const HYDRA_BUILTIN_GLSL_COSTS = new _Map<string, number>([
  ["voronoi", 24],
  ["_noise", 16],
  ["noise", 16],
  ["texture2D", 4],
  ["texture2DProj", 4],
  ["texture2DLodEXT", 4],
  ["textureCube", 4],
  ["texture", 4],
  ["prev", 4],
  ["src", 4],
  ["osc", 4],
  ["shape", 4],
  ["kaleid", 4],
  ["kaleidoscope", 4],
  ["posterize", 4],
  ["rotate", 3],
  ["modulate", 4],
  ["modulateScale", 4],
  ["modulateRotate", 6],
  ["modulateRepeat", 4],
  ["modulateRepeatX", 4],
  ["modulateRepeatY", 4],
  ["modulateKaleid", 6],
  ["modulateScrollX", 4],
  ["modulateScrollY", 4],
  ["modulateHue", 8],
  ["modulatePixelate", 4],
  ["pixelate", 2],
  ["repeat", 2],
  ["repeatX", 2],
  ["repeatY", 2],
  ["scroll", 2],
  ["scrollX", 2],
  ["scrollY", 2],
  ["scale", 2],
  ["gradient", 2],
  ["solid", 1],
  ["hue", 4],
  ["colorama", 4],
  ["saturate", 2],
  ["luma", 2],
  ["mask", 2],
  ["_rgbToHsv", 3],
  ["_hsvToRgb", 3],
  ["_luminance", 1],
  ["pow", 2],
  ["sin", 1],
  ["cos", 1],
  ["tan", 1],
  ["asin", 2],
  ["acos", 2],
  ["atan", 2],
  ["sinh", 2],
  ["cosh", 2],
  ["tanh", 2],
  ["exp", 2],
  ["exp2", 2],
  ["log", 2],
  ["log2", 2],
  ["sqrt", 1],
  ["inversesqrt", 1],
  ["normalize", 2],
  ["length", 2],
  ["distance", 2],
  ["refract", 3],
  ["reflect", 2],
  ["dFdx", 2],
  ["dFdy", 2],
  ["fwidth", 2],
  ["mat2", 1],
  ["mat3", 4],
  ["mat4", 8],
]);
const GLSL_ZERO_COST_CALL_IDENTIFIERS = new _Set<string>([
  "if",
  "else",
  "switch",
  "return",
  "vec2",
  "vec3",
  "vec4",
  "ivec2",
  "ivec3",
  "ivec4",
  "bvec2",
  "bvec3",
  "bvec4",
  "float",
  "int",
  "bool",
  "sampler2D",
  "samplerCube",
]);
const getBuiltinGlslCallCost = (callee: string): number => {
  const known = _ReflectApply(_MapGet, HYDRA_BUILTIN_GLSL_COSTS, [callee]) as number | undefined;
  if (known !== undefined) return known;
  if (_ReflectApply(_SetHas, GLSL_ZERO_COST_CALL_IDENTIFIERS, [callee]) as boolean) return 0;
  return 1;
};

/**
 * Parse top-level GLSL function definitions in an emitted fragment shader (`frag`) and compute
 * the true expanded per-pixel call cost of `main()` directly from the emitted bodies (closing
 * any discrepancy between mutable JS-side cost maps and actual emitted shader code).
 */
function assertSafeRenderFragCost(frag: string): void {
  const len = frag.length;
  const isIdentStart = (c: number) =>
    (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;
  const isIdentCont = (c: number) => isIdentStart(c) || (c >= 0x30 && c <= 0x39);
  const isWs = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c || c === 0x0b;
  const skipWsAndComments = (pos: number): number => {
    let p = pos;
    while (p < len) {
      const ch = _ReflectApply(_StringCharCodeAt, frag, [p]) as number;
      if (isWs(ch)) { p++; continue; }
      if (ch === 0x2f && p + 1 < len) {
        const nxt = _ReflectApply(_StringCharCodeAt, frag, [p + 1]) as number;
        if (nxt === 0x2f) {
          p += 2;
          while (p < len) {
            const lc = _ReflectApply(_StringCharCodeAt, frag, [p]) as number;
            if (lc === 0x0a || lc === 0x0d) break;
            p++;
          }
          continue;
        }
        if (nxt === 0x2a) {
          p += 2;
          while (p + 1 < len) {
            if (
              (_ReflectApply(_StringCharCodeAt, frag, [p]) as number) === 0x2a &&
              (_ReflectApply(_StringCharCodeAt, frag, [p + 1]) as number) === 0x2f
            ) {
              p += 2;
              break;
            }
            p++;
          }
          continue;
        }
      }
      break;
    }
    return p;
  };
  const scanBodyMetrics = (bodyStart: number, bodyEnd: number): { calls: Map<string, number>; baseCost: number } => {
    const counts = new _Map<string, number>();
    let nonWsChars = 0;
    let ops = 0;
    let mulOps = 0;
    let hasMat3 = false;
    let hasMat4 = false;
    let p = bodyStart;
    while (p < bodyEnd) {
      p = skipWsAndComments(p);
      if (p >= bodyEnd) break;
      const ch = _ReflectApply(_StringCharCodeAt, frag, [p]) as number;
      if (isIdentStart(ch)) {
        const s = p;
        p++;
        while (p < bodyEnd && isIdentCont(_ReflectApply(_StringCharCodeAt, frag, [p]) as number)) p++;
        nonWsChars += p - s;
        const word = _ReflectApply(_StringSlice, frag, [s, p]) as string;
        if (word === "mat4") hasMat4 = true;
        else if (word === "mat3") hasMat3 = true;
        const after = skipWsAndComments(p);
        if (after < bodyEnd && (_ReflectApply(_StringCharCodeAt, frag, [after]) as number) === 0x28 /* ( */) {
          const prev = (_ReflectApply(_MapGet, counts, [word]) as number | undefined) ?? 0;
          _ReflectApply(_MapSet, counts, [word, prev + 1]);
        }
        continue;
      }
      nonWsChars++;
      if (ch === 0x2a /* * */) {
        ops++;
        mulOps++;
      } else if (
        ch === 0x2f /* / */ ||
        ch === 0x2b /* + */ ||
        ch === 0x2d /* - */ ||
        ch === 0x3b /* ; */
      ) {
        ops++;
      }
      p++;
    }
    const weightedOps = ops + (hasMat4 ? mulOps * 11 : hasMat3 ? mulOps * 5 : 0);
    const baseCost = 1 + _MathMax(_MathFloor(nonWsChars / HYDRA_GLSL_BODY_COST_UNIT_CHARS), _MathFloor(weightedOps / 8));
    return { calls: counts, baseCost };
  };

  const fnBodies = new _Map<string, Map<string, number>>();
  const fnBaseCosts = new _Map<string, number>();
  let i = 0;
  let lastWord = "";
  let prevWord = "";
  while (i < len) {
    i = skipWsAndComments(i);
    if (i >= len) break;
    const ch = _ReflectApply(_StringCharCodeAt, frag, [i]) as number;
    if (isIdentStart(ch)) {
      const s = i;
      i++;
      while (i < len && isIdentCont(_ReflectApply(_StringCharCodeAt, frag, [i]) as number)) i++;
      prevWord = lastWord;
      lastWord = _ReflectApply(_StringSlice, frag, [s, i]) as string;
      continue;
    }
    if (ch === 0x28 /* ( */ && lastWord && prevWord) {
      // Skip parameter list `(...)`
      let depth = 1;
      let p = i + 1;
      while (p < len && depth > 0) {
        p = skipWsAndComments(p);
        if (p >= len) break;
        const pc = _ReflectApply(_StringCharCodeAt, frag, [p]) as number;
        if (pc === 0x28) depth++;
        else if (pc === 0x29) depth--;
        p++;
      }
      const afterParams = skipWsAndComments(p);
      if (afterParams < len && (_ReflectApply(_StringCharCodeAt, frag, [afterParams]) as number) === 0x7b /* { */) {
        const fnName = lastWord;
        let bDepth = 1;
        let bp = afterParams + 1;
        while (bp < len && bDepth > 0) {
          bp = skipWsAndComments(bp);
          if (bp >= len) break;
          const bc = _ReflectApply(_StringCharCodeAt, frag, [bp]) as number;
          if (bc === 0x7b) bDepth++;
          else if (bc === 0x7d) bDepth--;
          bp++;
        }
        const metrics = scanBodyMetrics(afterParams + 1, bp > afterParams + 1 ? bp - 1 : afterParams + 1);
        const bodyCalls = metrics.calls;
        const prevBase = (_ReflectApply(_MapGet, fnBaseCosts, [fnName]) as number | undefined) ?? 0;
        _ReflectApply(_MapSet, fnBaseCosts, [fnName, prevBase + metrics.baseCost]);
        const existing = _ReflectApply(_MapGet, fnBodies, [fnName]) as Map<string, number> | undefined;
        if (existing) {
          const eIter = _ReflectApply(_MapEntries, bodyCalls, []) as IterableIterator<[string, number]>;
          for (;;) {
            const eStep = _ReflectApply(_MapIterNext, eIter, []) as IteratorResult<[string, number]>;
            if (eStep.done) break;
            const prev = (_ReflectApply(_MapGet, existing, [eStep.value[0]]) as number | undefined) ?? 0;
            _ReflectApply(_MapSet, existing, [eStep.value[0], prev + eStep.value[1]]);
          }
        } else {
          _ReflectApply(_MapSet, fnBodies, [fnName, bodyCalls]);
        }
        i = bp;
        lastWord = "";
        prevWord = "";
        continue;
      }
      i = p;
      continue;
    }
    if (ch === 0x3b /* ; */ || ch === 0x7d /* } */) {
      lastWord = "";
      prevWord = "";
    }
    i++;
  }

  const memoCost = new _Map<string, number>();
  const visiting = new _Set<string>();
  const computeCost = (fnName: string): number => {
    const cached = _ReflectApply(_MapGet, memoCost, [fnName]) as number | undefined;
    if (cached !== undefined) return cached;
    if (_ReflectApply(_SetHas, visiting, [fnName]) as boolean) {
      throw new _RangeError(`Hydra output.render() shader contains recursive GLSL calls involving "${fnName}".`);
    }
    const calls = _ReflectApply(_MapGet, fnBodies, [fnName]) as Map<string, number> | undefined;
    if (!calls) return getBuiltinGlslCallCost(fnName);
    _ReflectApply(_SetAdd, visiting, [fnName]);
    // Always inspect emitted `fnBodies` first (even if `fnName` matches a built-in GLSL name via
    // overload or Hydra helper), and include its non-whitespace/operator `baseCost`.
    const builtinBase =
      fnName !== "main" && (_ReflectApply(_MapHas, HYDRA_BUILTIN_GLSL_COSTS, [fnName]) as boolean)
        ? (_ReflectApply(_MapGet, HYDRA_BUILTIN_GLSL_COSTS, [fnName]) as number)
        : 0;
    const rawBase = (_ReflectApply(_MapGet, fnBaseCosts, [fnName]) as number | undefined) ?? 1;
    let cost = fnName === "main" ? rawBase - 1 : _MathMax(builtinBase, rawBase);
    if (cost > MAX_HYDRA_RENDER_SHADER_COST) {
      _ReflectApply(_SetDelete, visiting, [fnName]);
      throw new _RangeError(
        `Hydra output.render() shader complexity exceeds per-pixel safety limit (${MAX_HYDRA_RENDER_SHADER_COST}).`,
      );
    }
    const cIter = _ReflectApply(_MapEntries, calls, []) as IterableIterator<[string, number]>;
    for (;;) {
      const cStep = _ReflectApply(_MapIterNext, cIter, []) as IteratorResult<[string, number]>;
      if (cStep.done) break;
      const [callee, mult] = cStep.value;
      const unitCost =
        callee !== "main" && (_ReflectApply(_MapHas, fnBodies, [callee]) as boolean)
          ? computeCost(callee)
          : getBuiltinGlslCallCost(callee);
      if (unitCost > 0) {
        cost += mult * unitCost;
        if (cost > MAX_HYDRA_RENDER_SHADER_COST) {
          _ReflectApply(_SetDelete, visiting, [fnName]);
          throw new _RangeError(
            `Hydra output.render() shader complexity exceeds per-pixel safety limit (${MAX_HYDRA_RENDER_SHADER_COST}).`,
          );
        }
      }
    }
    _ReflectApply(_SetDelete, visiting, [fnName]);
    _ReflectApply(_MapSet, memoCost, [fnName, cost]);
    return cost;
  };
  if (_ReflectApply(_MapHas, fnBodies, ["main"]) as boolean) {
    computeCost("main");
  }
}

const ALLOWED_HYDRA_SOURCE_INIT_PARAMS = new _Set<string>([
  "min",
  "mag",
  "wrapS",
  "wrapT",
  "wrap",
  "flipY",
  "premultiplyAlpha",
  "format",
  "type",
  "width",
  "height",
]);
const MAX_HYDRA_SOURCE_DIM = 4096;
const MAX_HYDRA_SOURCE_TYPED_ARRAY_BYTES = 64 * 1024 * 1024;
/** Maximum byte size for a single dynamic (`dynamic: true`) Hydra source re-uploaded at 60 Hz. */
const MAX_HYDRA_DYNAMIC_SOURCE_BYTES = 4 * 1024 * 1024;
/** Maximum aggregate byte size across all dynamic (`dynamic: true`) Hydra sources (`s0..s3`) per frame. */
const MAX_HYDRA_DYNAMIC_TOTAL_BYTES = 8 * 1024 * 1024;
const HYDRA_MIPMAP_RE = /mipmap/i;

function assertSafeHydraGlsl(
  glsl: unknown,
  label: string,
  maxChars: number,
  opts: { allowLoops: boolean; requireBalancedBody: boolean; callCounts?: Map<string, number>; bodyStats?: { baseCost: number } },
): string {
  if (typeof glsl !== "string") {
    throw new _RangeError(`${label} must be a string up to ${maxChars} characters.`);
  }
  if (glsl.length > maxChars) {
    throw new _RangeError(`${label} exceeds maximum ${maxChars} characters.`);
  }
  const len = glsl.length;
  // Reject NUL bytes and backslashes unconditionally BEFORE comment scanning so C-style
  // backslash line-continuations (`\<LF>` / `\<CR><LF>` / `\<CR>`) inside `//` or `/* ... */`
  // comments cannot splice comment delimiters in ANGLE's GLSL ES preprocessor and hide live code.
  for (let k = 0; k < len; k++) {
    const ch = _ReflectApply(_StringCharCodeAt, glsl, [k]) as number;
    if (ch === 0x00) {
      throw new _Error(`${label} contains a disallowed NUL byte.`);
    }
    if (ch === 0x5c /* \ */) {
      throw new _Error(`${label} contains a disallowed backslash escape or line continuation.`);
    }
  }
  let braceDepth = 0;
  let i = 0;
  let nonWsChars = 0;
  let ops = 0;
  let mulOps = 0;
  let hasMat3 = false;
  let hasMat4 = false;
  const isIdentStart = (c: number) =>
    (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;
  const isIdentCont = (c: number) => isIdentStart(c) || (c >= 0x30 && c <= 0x39);
  const isWs = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c || c === 0x0b;
  const skipWsAndComments = (pos: number): number => {
    let p = pos;
    while (p < len) {
      const ch = _ReflectApply(_StringCharCodeAt, glsl, [p]) as number;
      if (isWs(ch)) {
        p++;
        continue;
      }
      if (ch === 0x2f /* / */ && p + 1 < len) {
        const nxt = _ReflectApply(_StringCharCodeAt, glsl, [p + 1]) as number;
        if (nxt === 0x2f /* // */) {
          p += 2;
          while (p < len) {
            const lc = _ReflectApply(_StringCharCodeAt, glsl, [p]) as number;
            if (lc === 0x0a || lc === 0x0d) break;
            p++;
          }
          continue;
        }
        if (nxt === 0x2a /* /* */) {
          p += 2;
          let closed = false;
          while (p + 1 < len) {
            if (
              (_ReflectApply(_StringCharCodeAt, glsl, [p]) as number) === 0x2a &&
              (_ReflectApply(_StringCharCodeAt, glsl, [p + 1]) as number) === 0x2f
            ) {
              p += 2;
              closed = true;
              break;
            }
            p++;
          }
          if (!closed) return p;
          continue;
        }
      }
      break;
    }
    return p;
  };
  while (i < len) {
    const c = _ReflectApply(_StringCharCodeAt, glsl, [i]) as number;
    if (c === 0x00) {
      throw new _Error(`${label} contains a disallowed NUL byte.`);
    }
    if (c === 0x5c /* \ */) {
      throw new _Error(`${label} contains a disallowed backslash escape or line continuation.`);
    }
    if (c === 0x2f /* / */ && i + 1 < len) {
      const next = _ReflectApply(_StringCharCodeAt, glsl, [i + 1]) as number;
      if (next === 0x2f /* // */) {
        i += 2;
        while (i < len) {
          const lc = _ReflectApply(_StringCharCodeAt, glsl, [i]) as number;
          if (lc === 0x0a || lc === 0x0d) break;
          i++;
        }
        continue;
      }
      if (next === 0x2a /* /* */) {
        i += 2;
        let closed = false;
        while (i + 1 < len) {
          if (
            (_ReflectApply(_StringCharCodeAt, glsl, [i]) as number) === 0x2a &&
            (_ReflectApply(_StringCharCodeAt, glsl, [i + 1]) as number) === 0x2f
          ) {
            i += 2;
            closed = true;
            break;
          }
          i++;
        }
        if (!closed) {
          throw new _Error(`${label} contains an unterminated block comment.`);
        }
        continue;
      }
    }
    if (c === 0x23 /* # */) {
      throw new _Error(`${label} cannot contain GLSL preprocessor directives.`);
    }
    if (c === 0x7b /* { */) {
      braceDepth++;
      i++;
      continue;
    }
    if (c === 0x7d /* } */) {
      braceDepth--;
      if (braceDepth < 0) {
        throw new _Error(`${label} contains unmatched closing brace.`);
      }
      i++;
      continue;
    }
    if ((!opts.allowLoops || opts.callCounts || opts.bodyStats) && isIdentStart(c)) {
      const start = i;
      i++;
      while (i < len && isIdentCont(_ReflectApply(_StringCharCodeAt, glsl, [i]) as number)) i++;
      nonWsChars += i - start;
      const word = _ReflectApply(_StringSlice, glsl, [start, i]) as string;
      if (!opts.allowLoops && (_ReflectApply(_SetHas, HYDRA_BLOCKED_GLSL_LOOP_WORDS, [word]) as boolean)) {
        throw new _Error(`${label} cannot contain GLSL loop statements (${word}).`);
      }
      if (word === "mat4") hasMat4 = true;
      else if (word === "mat3") hasMat3 = true;
      if (opts.callCounts) {
        const afterWs = skipWsAndComments(i);
        if (afterWs < len && (_ReflectApply(_StringCharCodeAt, glsl, [afterWs]) as number) === 0x28 /* ( */) {
          const prev = (_ReflectApply(_MapGet, opts.callCounts, [word]) as number | undefined) ?? 0;
          _ReflectApply(_MapSet, opts.callCounts, [word, prev + 1]);
        }
      }
      continue;
    }
    if (!isWs(c)) {
      nonWsChars++;
      if (c === 0x2a /* * */) {
        ops++;
        mulOps++;
      } else if (
        c === 0x2f /* / */ ||
        c === 0x2b /* + */ ||
        c === 0x2d /* - */ ||
        c === 0x3b /* ; */
      ) {
        ops++;
      }
    }
    i++;
  }
  if (opts.requireBalancedBody && braceDepth !== 0) {
    throw new _Error(`${label} contains unbalanced braces.`);
  }
  if (opts.bodyStats) {
    const weightedOps = ops + (hasMat4 ? mulOps * 11 : hasMat3 ? mulOps * 5 : 0);
    opts.bodyStats.baseCost = 1 + _MathMax(_MathFloor(nonWsChars / HYDRA_GLSL_BODY_COST_UNIT_CHARS), _MathFloor(weightedOps / 8));
  }
  return glsl;
}

const SAFE_GLSL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const ALLOWED_HYDRA_FN_TYPES = new _Set(["src", "coord", "color", "combine", "combineCoord"]);
const ALLOWED_HYDRA_INPUT_TYPES = new _Set(["float", "vec2", "vec3", "vec4", "int", "bool", "sampler2D"]);
const UNSAFE_HYDRA_KEYS = new _Set<string>([
  "__proto__",
  "constructor",
  "prototype",
  ..._ObjectGetOwnPropertyNames(Object.prototype),
]);
const MAX_HYDRA_CUSTOM_FUNCTIONS = 64;
const MAX_HYDRA_FUNCTION_INPUTS = 16;
const MAX_HYDRA_GLSL_CHARS = 16_384;
const MAX_HYDRA_RENDER_GLSL_CHARS = 131_072;
const MAX_HYDRA_RENDER_UNIFORMS = 256;
const MAX_HYDRA_TRANSFORMS = 128;
const MAX_HYDRA_INPUT_DEFAULT_STR = 64;
const MAX_HYDRA_GRAPH_VISITS = 256;
const MAX_HYDRA_GRAPH_DEPTH = 16;
const MAX_HYDRA_USER_ARGS = 32;
const MAX_HYDRA_UNIFORM_ARRAY_LEN = 16;
export const MAX_HYDRA_OUT_COMPILATIONS_PER_SKETCH = 32;
export const MAX_HYDRA_TOTAL_OUT_COMPILATIONS = 256;
export const MAX_HYDRA_SOURCE_INIT_CALLS_PER_SKETCH = 32;
export const MAX_HYDRA_SOURCE_INIT_TOTAL_CALLS = 256;
export const MAX_HYDRA_SOURCE_INIT_BYTES_PER_SKETCH = 128 * 1024 * 1024;
export const MAX_HYDRA_SOURCE_INIT_TOTAL_BYTES = 512 * 1024 * 1024;
export const MAX_HYDRA_OUTPUT_RESIZE_CALLS_PER_SKETCH = 64;

export const BLOCKED_SYNTH_KEYS: ReadonlySet<string> = new _Set(["screencap", "loadScript", "tick"]);

export interface HardenedHydraRuntime {
  resetSketch: () => void;
  tickFrame: (dt: number) => void;
  needsFrameReset: () => boolean;
  assertResizeAllowed: (label?: string) => void;
  runHostResize: <T>(fn: () => T) => T;
}

const _ObjectProtoRef = Object.prototype;
const _FunctionProtoRef = Function.prototype;
const sealedHydraFns = new _WeakSet<object>();

const sealPersistentFn = (val: unknown, skipProtos?: ReadonlySet<object>): void => {
  if (typeof val !== "function") return;
  if (_ReflectApply(_WeakSetHas, sealedHydraFns, [val])) return;
  _ReflectApply(_WeakSetAdd, sealedHydraFns, [val]);
  try {
    const keys = _ReflectOwnKeys(val);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const d = _ObjectGetOwnPropertyDescriptor(val, k);
      if (!d) continue;
      if (k === "prototype" && "value" in d) {
        const fnProto = d.value;
        if (
          fnProto &&
          (typeof fnProto === "object" || typeof fnProto === "function") &&
          fnProto !== _ObjectProtoRef &&
          fnProto !== _FunctionProtoRef &&
          !(skipProtos && _ReflectApply(_SetHas, skipProtos, [fnProto])) &&
          !_ReflectApply(_WeakSetHas, sealedHydraFns, [fnProto])
        ) {
          _ReflectApply(_WeakSetAdd, sealedHydraFns, [fnProto]);
          try {
            const pKeys = _ReflectOwnKeys(fnProto);
            for (let pi = 0; pi < pKeys.length; pi++) {
              const pd = _ObjectGetOwnPropertyDescriptor(fnProto, pKeys[pi]);
              if (!pd) continue;
              if ("value" in pd) {
                if (typeof pd.value === "function") sealPersistentFn(pd.value, skipProtos);
                if (pd.configurable !== false || pd.writable !== false) {
                  try {
                    _ObjectDefineProperty(fnProto, pKeys[pi], {
                      value: pd.value,
                      writable: false,
                      configurable: false,
                      enumerable: pd.enumerable ?? false,
                    });
                  } catch {
                    /* ignore */
                  }
                }
              } else {
                if (typeof pd.get === "function") sealPersistentFn(pd.get, skipProtos);
                if (typeof pd.set === "function") sealPersistentFn(pd.set, skipProtos);
                if (pd.configurable !== false) {
                  try {
                    _ObjectDefineProperty(fnProto, pKeys[pi], {
                      get: pd.get,
                      set: pd.set,
                      configurable: false,
                      enumerable: pd.enumerable ?? false,
                    });
                  } catch {
                    /* ignore */
                  }
                }
              }
            }
            if (_ObjectIsExtensible(fnProto)) _ObjectPreventExtensions(fnProto);
          } catch {
            /* ignore */
          }
        }
        if (d.writable !== false || d.configurable !== false) {
          try {
            _ObjectDefineProperty(val, "prototype", {
              value: fnProto,
              writable: false,
              configurable: false,
              enumerable: d.enumerable ?? false,
            });
          } catch {
            /* ignore */
          }
        }
        continue;
      }
      if ("value" in d) {
        if (typeof d.value === "function") sealPersistentFn(d.value, skipProtos);
        if (d.configurable !== false || d.writable !== false) {
          try {
            _ObjectDefineProperty(val, k, {
              value: d.value,
              writable: false,
              configurable: false,
              enumerable: d.enumerable ?? false,
            });
          } catch {
            /* ignore */
          }
        }
      } else {
        if (typeof d.get === "function") sealPersistentFn(d.get, skipProtos);
        if (typeof d.set === "function") sealPersistentFn(d.set, skipProtos);
        if (d.configurable !== false) {
          try {
            _ObjectDefineProperty(val, k, {
              get: d.get,
              set: d.set,
              configurable: false,
              enumerable: d.enumerable ?? false,
            });
          } catch {
            /* ignore */
          }
        }
      }
    }
    if (_ObjectIsExtensible(val)) _ObjectPreventExtensions(val);
  } catch {
    /* ignore non-extensible or host function */
  }
};

const sealObjectFunctions = (
  target: unknown,
  skipKeys?: ReadonlySet<PropertyKey>,
  skipProtos?: ReadonlySet<object>,
): void => {
  if (!target || (typeof target !== "object" && typeof target !== "function")) return;
  const keys = _ReflectOwnKeys(target);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (skipKeys && _ReflectApply(_SetHas, skipKeys, [k])) continue;
    const desc = _ObjectGetOwnPropertyDescriptor(target, k);
    if (!desc) continue;
    if ("value" in desc && typeof desc.value === "function") sealPersistentFn(desc.value, skipProtos);
    if (typeof desc.get === "function") sealPersistentFn(desc.get, skipProtos);
    if (typeof desc.set === "function") sealPersistentFn(desc.set, skipProtos);
  }
};

const lockDisabledMethod = (target: object | null | undefined, method: string): void => {
  if (!target || (typeof target !== "object" && typeof target !== "function")) return;
  const desc = _ObjectGetOwnPropertyDescriptor(target, method);
  if (desc && desc.configurable === false) {
    if ("value" in desc) sealPersistentFn(desc.value);
    return;
  }
  if (!desc && !_ObjectIsExtensible(target)) return;
  const disabledFn = function () {
    throw new _Error(`Hydra ${method}() is disabled in this sandboxed frame.`);
  };
  sealPersistentFn(disabledFn);
  _ObjectDefineProperty(target, method, {
    configurable: false,
    writable: false,
    enumerable: false,
    value: disabledFn,
  });
};

const lockExistingMethod = (
  target: object | null | undefined,
  method: string,
  skipProtos?: ReadonlySet<object>,
): void => {
  if (!target || (typeof target !== "object" && typeof target !== "function")) return;
  const desc = _ObjectGetOwnPropertyDescriptor(target, method);
  if (!desc || !("value" in desc)) return;
  sealPersistentFn(desc.value, skipProtos);
  if (desc.configurable === false) return;
  _ObjectDefineProperty(target, method, {
    value: desc.value,
    writable: false,
    configurable: false,
    enumerable: desc.enumerable ?? false,
  });
};

// Resolve a data property from `target` or its prototype chain and define it as an own
// non-writable, non-configurable property on `target` so untrusted code cannot shadow
// prototype-locked methods via `Object.defineProperty(instanceOrSubProto, method, ...)`.
const resolvePrototypeDataDescriptor = (start: object | null | undefined, prop: string): PropertyDescriptor | null => {
  let cur: object | null | undefined = start;
  while (cur && cur !== Object.prototype) {
    const desc = _ObjectGetOwnPropertyDescriptor(cur, prop);
    if (desc) return desc;
    cur = _ObjectGetPrototypeOf(cur) as object | null;
  }
  return null;
};

const lockOwnOrInheritedMethod = (
  target: object | null | undefined,
  fallbackProto: object | null | undefined,
  method: string,
): void => {
  if (!target || typeof target !== "object") return;
  const ownDesc = _ObjectGetOwnPropertyDescriptor(target, method);
  if (ownDesc && ownDesc.configurable === false) {
    if ("value" in ownDesc) sealPersistentFn(ownDesc.value);
    return;
  }
  const resolved = ownDesc ?? resolvePrototypeDataDescriptor(fallbackProto ?? (_ObjectGetPrototypeOf(target) as object | null), method);
  if (!resolved || !("value" in resolved)) return;
  sealPersistentFn(resolved.value);
  _ObjectDefineProperty(target, method, {
    value: resolved.value,
    writable: false,
    configurable: false,
    enumerable: ownDesc ? (ownDesc.enumerable ?? false) : false,
  });
};

const collectProtoChainKeys = (start: object | null | undefined, out: Set<string>): void => {
  let cur: object | null | undefined = start;
  while (cur && cur !== Object.prototype) {
    for (const k of _ObjectGetOwnPropertyNames(cur)) {
      _ReflectApply(_SetAdd, out, [k]);
    }
    cur = _ObjectGetPrototypeOf(cur) as object | null;
  }
};

const deepFreezeTransform = (t: unknown): void => {
  if (!t || typeof t !== "object") return;
  const rec = t as Record<string, unknown>;
  const inputs = rec.inputs;
  if (_isArray(inputs)) {
    for (let i = 0; i < inputs.length; i++) {
      const item = inputs[i];
      if (item && typeof item === "object") _ObjectFreeze(item);
    }
    _ObjectFreeze(inputs);
  }
  _ObjectFreeze(t);
};

const sweepExtraOwnKeys = (target: object | null | undefined, keep: Set<string>): string[] => {
  const pinned: string[] = [];
  if (!target || typeof target !== "object") return pinned;
  const keys = _ObjectGetOwnPropertyNames(target);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (_ReflectApply(_SetHas, keep, [k]) as boolean) continue;
    let deleted = false;
    try {
      deleted = _ReflectDeleteProperty(target, k);
    } catch {
      deleted = false;
    }
    if (!deleted) pinned[pinned.length] = k;
  }
  return pinned;
};

export function hardenHydraRuntime(
  hydra: Record<string, unknown>,
  synth: Record<string, unknown>,
  opts?: { isActive?: () => boolean },
): HardenedHydraRuntime {
  const isSketchActive = opts?.isActive;
  const hydraProto = _ObjectGetPrototypeOf(hydra) as object | null;
  const origHydraTick =
    typeof hydra.tick === "function"
      ? (_ReflectApply(_FunctionBind, hydra.tick, [hydra]) as (dt: number) => unknown)
      : null;
  // Private depth counter granting host-only access to o0..o3.{fbos,positionBuffer,attributes},
  // o0..o3.{getCurrent,getTexture}, and s0..s3.{tex,getTexture,regl.texture} during Output/Source
  // host operations and host ticks. Untrusted callbacks (synth.update, synth.afterUpdate, dynamic
  // uniform functions) zero this counter while executing so sketches can never obtain callable regl
  // FBO/buffer/texture handles.
  let hostOutputResourceDepth = 0;
  // Separate depth counter for `tickFrame()` that is NOT zeroed inside `wrapUntrustedCallback`,
  // so per-frame uniform/update callbacks cannot call `.out()` / `output.render()` at 60 Hz to
  // thrash GPU shader compilation and permanently leak `regl` program/string caches.
  let tickFrameDepth = 0;
  // Captures the first uncaught sandbox-guard violation escaping `wrapUntrustedCallback`,
  // `source.tick()`, or `output.tick()` during `tickFrame()` so `hydra-synth`'s internal
  // `try { ... } catch` wrappers in `HydraRenderer.tick()` and `format-arguments.js` cannot
  // silently swallow per-frame sandbox violations and keep the offending sketch running.
  const frameSandboxViolations = new _WeakSet<object>();
  let frameTickViolation: unknown = null;
  const recordFrameViolation = (err: Error): never => {
    if (!inHostResetSketch && tickFrameDepth > 0) {
      _ReflectApply(_WeakSetAdd, frameSandboxViolations, [err]);
    }
    throw err;
  };
  let inHostResetSketch = false;
  let inHostResizeDepth = 0;
  let sketchOutCompilations = 0;
  let totalOutCompilations = 0;
  let sketchSourceInitCalls = 0;
  let totalSourceInitCalls = 0;
  let sketchSourceInitBytes = 0;
  let totalSourceInitBytes = 0;
  let sourceInitBudgetExhausted = false;
  let sketchResizeCalls = 0;
  const assertResizeAllowed = (label = "Hydra output.resize()"): void => {
    if (inHostResizeDepth > 0 || inHostResetSketch) return;
    if (isSketchActive && !isSketchActive()) {
      throw new _Error(`${label} is disabled while no Hydra sketch is active.`);
    }
    if (tickFrameDepth > 0) {
      recordFrameViolation(new _RangeError(`${label} cannot be called inside per-frame render callbacks.`));
    }
    if (sketchResizeCalls >= MAX_HYDRA_OUTPUT_RESIZE_CALLS_PER_SKETCH) {
      recordFrameViolation(
        new _RangeError(
          `Hydra sketch exceeded maximum ${MAX_HYDRA_OUTPUT_RESIZE_CALLS_PER_SKETCH} framebuffer resize operations.`,
        ),
      );
    }
  };
  const runHostResize = <T>(fn: () => T): T => {
    inHostResizeDepth++;
    try {
      return fn();
    } finally {
      inHostResizeDepth--;
    }
  };
  const assertSourceInitBudget = (uploadBytes: number, label: string): void => {
    if (inHostResetSketch) return;
    if (isSketchActive && !isSketchActive()) {
      throw new _Error(`${label} is disabled while no Hydra sketch is active.`);
    }
    if (tickFrameDepth > 0) {
      recordFrameViolation(new _RangeError(`${label} cannot be called inside per-frame render callbacks.`));
    }
    if (sketchSourceInitCalls >= MAX_HYDRA_SOURCE_INIT_CALLS_PER_SKETCH) {
      throw new _RangeError(
        `Hydra sketch exceeded maximum ${MAX_HYDRA_SOURCE_INIT_CALLS_PER_SKETCH} source texture initializations.`,
      );
    }
    if (totalSourceInitCalls >= MAX_HYDRA_SOURCE_INIT_TOTAL_CALLS) {
      sourceInitBudgetExhausted = true;
      throw new _RangeError(
        `Hydra frame reached maximum ${MAX_HYDRA_SOURCE_INIT_TOTAL_CALLS} cumulative source texture initializations; resetting visuals frame.`,
      );
    }
    if (uploadBytes > 0 && sketchSourceInitBytes + uploadBytes > MAX_HYDRA_SOURCE_INIT_BYTES_PER_SKETCH) {
      throw new _RangeError(
        `Hydra sketch exceeded maximum ${MAX_HYDRA_SOURCE_INIT_BYTES_PER_SKETCH} cumulative source upload bytes.`,
      );
    }
    if (uploadBytes > 0 && totalSourceInitBytes + uploadBytes > MAX_HYDRA_SOURCE_INIT_TOTAL_BYTES) {
      sourceInitBudgetExhausted = true;
      throw new _RangeError(
        `Hydra frame reached maximum ${MAX_HYDRA_SOURCE_INIT_TOTAL_BYTES} cumulative source upload bytes; resetting visuals frame.`,
      );
    }
  };
  const wrapUntrustedCallback = (fn: (...args: unknown[]) => unknown): ((...args: unknown[]) => unknown) =>
    function wrappedHydraUserCallback(this: unknown, ...args: unknown[]) {
      const savedDepth = hostOutputResourceDepth;
      hostOutputResourceDepth = 0;
      try {
        const res = _ReflectApply(fn, this, args);
        // Coerce/snapshot non-primitive return values BEFORE restoring `hostOutputResourceDepth` so
        // hostile `valueOf` / `[Symbol.toPrimitive]` / array-element getters cannot execute inside
        // regl's `gl.uniform*` or Hydra's `array-utils` while `hostOutputResourceDepth > 0`.
        if (
          res === undefined ||
          res === null ||
          typeof res === "number" ||
          typeof res === "boolean" ||
          typeof res === "string"
        ) {
          return res;
        }
        if (_isArray(res) || _isArrayBufferView(res)) {
          const len = (res as ArrayLike<unknown>).length;
          if (typeof len !== "number" || len < 0 || len > MAX_HYDRA_UNIFORM_ARRAY_LEN || len % 1 !== 0) {
            recordFrameViolation(new _RangeError(`Hydra uniform array exceeds maximum ${MAX_HYDRA_UNIFORM_ARRAY_LEN} elements.`));
          }
          const copy: number[] = [];
          for (let i = 0; i < len; i++) {
            copy[i] = _Number((res as ArrayLike<unknown>)[i]);
          }
          return copy;
        }
        if (typeof res === "symbol" || typeof res === "function") {
          return NaN;
        }
        return _Number(res);
      } catch (err) {
        if (
          !inHostResetSketch &&
          tickFrameDepth > 0 &&
          frameTickViolation === null &&
          err &&
          typeof err === "object" &&
          (_ReflectApply(_WeakSetHas, frameSandboxViolations, [err]) as boolean)
        ) {
          frameTickViolation = err;
        }
        throw err;
      } finally {
        hostOutputResourceDepth = savedDepth;
      }
    };

  // Disable side-effectful / device-capture Hydra methods (`screencap`, `loadScript`, `tick`,
  // and source camera/screen/stream capture) so untrusted sketches cannot trigger download loops,
  // script injection attempts, recursive draw floods, or media-device probes.
  for (const method of ["screencap", "loadScript", "tick"]) {
    lockDisabledMethod(synth, method);
  }
  for (const method of ["loadScript", "canvasToImage", "getScreenImage"]) {
    if (hydraProto && hydraProto !== Object.prototype) lockDisabledMethod(hydraProto, method);
    lockDisabledMethod(hydra, method);
  }
  const s0Obj = synth.s0 as object | undefined;
  const sourceProto = s0Obj && typeof s0Obj === "object" ? (_ObjectGetPrototypeOf(s0Obj) as object | null) : null;
  for (const method of ["initCam", "initScreen", "initStream", "initVideo", "initImage"]) {
    if (sourceProto && sourceProto !== Object.prototype) lockDisabledMethod(sourceProto, method);
    for (let i = 0; i < 4; i++) {
      lockDisabledMethod(synth[`s${i}`] as object | undefined, method);
    }
  }

  // Lock `synth.stats` behind a private slot so sketches cannot define a persistent
  // `stats.fps` getter/setter that executes on every HydraRenderer.tick() across resetSketch().
  let resetStatsFps = () => {};
  const statsObj = synth.stats;
  if (statsObj && typeof statsObj === "object") {
    let statsFps = typeof (statsObj as { fps?: unknown }).fps === "number" ? (statsObj as { fps: number }).fps : 0;
    resetStatsFps = () => {
      statsFps = 0;
    };
    const fpsDesc = _ObjectGetOwnPropertyDescriptor(statsObj, "fps");
    if (!fpsDesc || fpsDesc.configurable !== false) {
      _ObjectDefineProperty(statsObj, "fps", {
        configurable: false,
        enumerable: true,
        get() {
          return statsFps;
        },
        set(v: unknown) {
          const n = _Number(v);
          statsFps = _isFinite(n) ? n : 0;
        },
      });
    }
    _ObjectPreventExtensions(statsObj);
    lockExistingMethod(synth, "stats");
  }

  // Lock `synth.mouse` (`x`, `y`, `enabled`, `element`, `mods`) so untrusted sketches cannot
  // install persistent getters/setters, disable Hydra's mouse listeners across resets, mutate
  // `mouse.mods`, hijack `mouse.element`, or poison cross-epoch state via untrusted synthetic events.
  let resetMouseState = () => {};
  const mouseObj = synth.mouse;
  if (mouseObj && typeof mouseObj === "object") {
    // Keep the host-owned mods object mutable; the facade below returns frozen snapshots.
    const enabledDesc = _ObjectGetOwnPropertyDescriptor(mouseObj, "enabled");
    const hasNonConfigurableEnabledSetter = Boolean(
      enabledDesc && enabledDesc.configurable === false && typeof enabledDesc.set === "function",
    );
    if (enabledDesc && enabledDesc.configurable !== false) {
      const origEnabledGet = enabledDesc.get;
      _ObjectDefineProperty(mouseObj, "enabled", {
        configurable: false,
        enumerable: enabledDesc.enumerable ?? true,
        get() {
          return origEnabledGet ? _ReflectApply(origEnabledGet, mouseObj, []) : true;
        },
        set() {
          /* ignore untrusted attempts to detach host mouse listeners */
        },
      });
    }
    lockExistingMethod(mouseObj, "element");
    let mouseX = typeof (mouseObj as { x?: unknown }).x === "number" ? (mouseObj as { x: number }).x : 0;
    let mouseY = typeof (mouseObj as { y?: unknown }).y === "number" ? (mouseObj as { y: number }).y : 0;
    for (const [axis, getVal, setVal] of [
      ["x", () => mouseX, (n: number) => { mouseX = n; }],
      ["y", () => mouseY, (n: number) => { mouseY = n; }],
    ] as const) {
      const desc = _ObjectGetOwnPropertyDescriptor(mouseObj, axis);
      if (!desc || desc.configurable !== false) {
        _ObjectDefineProperty(mouseObj, axis, {
          configurable: false,
          enumerable: true,
          get: getVal,
          set(v: unknown) {
            const n = _Number(v);
            setVal(_isFinite(n) ? n : 0);
          },
        });
      }
    }
    _ObjectPreventExtensions(mouseObj);
    if (hasNonConfigurableEnabledSetter) {
      // `hydra-synth`'s `mouse.js` attaches raw `window` listeners without checking `ev.isTrusted`
      // and defines `enabled` as a non-configurable accessor whose setter detaches them. Detach
      // those untrusted listeners immediately and replace `synth.mouse` with a locked read-only
      // facade backed by host-owned listeners that ignore untrusted synthetic events and reset
      // cleanly on `resetSketch()`.
      try {
        _ReflectApply(enabledDesc!.set!, mouseObj, [false]);
      } catch {
        /* ignore if listener detachment fails */
      }
      let trackedX = 0;
      let trackedY = 0;
      let trackedButtons = 0;
      let trackedShift = false;
      let trackedControl = false;
      let trackedAlt = false;
      let trackedMeta = false;
      resetMouseState = () => {
        trackedX = 0;
        trackedY = 0;
        trackedButtons = 0;
        trackedShift = false;
        trackedControl = false;
        trackedAlt = false;
        trackedMeta = false;
      };
      if (typeof window !== "undefined" && _EventTargetAddListener) {
        const readNumGetter = (fn: ((this: unknown) => unknown) | undefined, ev: Event): number | undefined => {
          if (!fn) return undefined;
          try {
            const v = _Number(_ReflectApply(fn, ev, []));
            return _isFinite(v) ? v : undefined;
          } catch {
            return undefined;
          }
        };
        const readBoolGetter = (fn: ((this: unknown) => unknown) | undefined, ev: Event): boolean | undefined => {
          if (!fn) return undefined;
          try {
            return Boolean(_ReflectApply(fn, ev, []));
          } catch {
            return undefined;
          }
        };
        const updateMouseMods = (ev: Event): void => {
          const alt = readBoolGetter(_MouseEventAltKeyGet, ev);
          if (alt !== undefined) trackedAlt = alt;
          const shift = readBoolGetter(_MouseEventShiftKeyGet, ev);
          if (shift !== undefined) trackedShift = shift;
          const ctrl = readBoolGetter(_MouseEventCtrlKeyGet, ev);
          if (ctrl !== undefined) trackedControl = ctrl;
          const meta = readBoolGetter(_MouseEventMetaKeyGet, ev);
          if (meta !== undefined) trackedMeta = meta;
        };
        const updateMouseCoords = (ev: Event): void => {
          const px = readNumGetter(_MouseEventPageXGet, ev) ?? readNumGetter(_MouseEventClientXGet, ev);
          const py = readNumGetter(_MouseEventPageYGet, ev) ?? readNumGetter(_MouseEventClientYGet, ev);
          if (px !== undefined) trackedX = px;
          if (py !== undefined) trackedY = py;
        };
        const onPointerMoveOrButton = (ev: Event): void => {
          if (!isTrustedHydraEvent(ev)) return;
          updateMouseCoords(ev);
          const btns = readNumGetter(_MouseEventButtonsGet, ev);
          if (btns !== undefined) trackedButtons = btns | 0;
          updateMouseMods(ev);
        };
        const onPointerBoundary = (ev: Event): void => {
          if (!isTrustedHydraEvent(ev)) return;
          if (
            (ev.type === "mouseover" || ev.type === "mouseout") &&
            (ev as MouseEvent).relatedTarget !== null
          ) return;
          updateMouseCoords(ev);
          trackedButtons = 0;
          updateMouseMods(ev);
        };
        const onKeyMods = (ev: Event): void => {
          if (!isTrustedHydraEvent(ev)) return;
          const alt = readBoolGetter(_KeyboardEventAltKeyGet, ev);
          if (alt !== undefined) trackedAlt = alt;
          const shift = readBoolGetter(_KeyboardEventShiftKeyGet, ev);
          if (shift !== undefined) trackedShift = shift;
          const ctrl = readBoolGetter(_KeyboardEventCtrlKeyGet, ev);
          if (ctrl !== undefined) trackedControl = ctrl;
          const meta = readBoolGetter(_KeyboardEventMetaKeyGet, ev);
          if (meta !== undefined) trackedMeta = meta;
        };
        const onBlur = (ev: Event): void => {
          if (!isTrustedHydraEvent(ev)) return;
          resetMouseState();
        };
        for (const t of ["mousemove", "mousedown", "mouseup"] as const) {
          _ReflectApply(_EventTargetAddListener, window, [t, onPointerMoveOrButton]);
        }
        for (const t of ["mouseleave", "mouseenter", "mouseout", "mouseover"] as const) {
          _ReflectApply(_EventTargetAddListener, window, [t, onPointerBoundary]);
        }
        for (const t of ["keyup", "keydown", "keypress"] as const) {
          _ReflectApply(_EventTargetAddListener, window, [t, onKeyMods]);
        }
        _ReflectApply(_EventTargetAddListener, window, ["blur", onBlur]);
      }
      const safeMouse: Record<string, unknown> = {};
      _ObjectDefineProperty(safeMouse, "x", {
        configurable: false,
        enumerable: true,
        get: () => trackedX,
      });
      _ObjectDefineProperty(safeMouse, "y", {
        configurable: false,
        enumerable: true,
        get: () => trackedY,
      });
      _ObjectDefineProperty(safeMouse, "buttons", {
        configurable: false,
        enumerable: true,
        get: () => trackedButtons,
      });
      _ObjectDefineProperty(safeMouse, "enabled", {
        configurable: false,
        enumerable: true,
        get: () => true,
        set: () => {
          /* ignore untrusted attempts to detach host mouse listeners */
        },
      });
      _ObjectDefineProperty(safeMouse, "mods", {
        configurable: false,
        enumerable: true,
        get: () =>
          _ObjectFreeze({
            shift: trackedShift,
            control: trackedControl,
            alt: trackedAlt,
            meta: trackedMeta,
          }),
      });
      _ObjectPreventExtensions(safeMouse);
      const synthMouseDesc = _ObjectGetOwnPropertyDescriptor(synth, "mouse");
      if (!synthMouseDesc || synthMouseDesc.configurable !== false) {
        _ObjectDefineProperty(synth, "mouse", {
          value: safeMouse,
          writable: false,
          configurable: false,
          enumerable: synthMouseDesc?.enumerable ?? true,
        });
      }
    } else {
      resetMouseState = () => {
        mouseX = 0;
        mouseY = 0;
      };
      lockExistingMethod(synth, "mouse");
    }
  }

  // Lock scalar Hydra runtime properties (`time`, `speed`, `bpm`, `width`, `height`, `fps`) behind
  // private non-configurable numeric slots so untrusted sketches cannot install hostile objects
  // (`{ valueOf() {} }`) or getters/setters that execute inside `tickFrame()` while
  // `hostOutputResourceDepth > 0` or persist across `resetSketch()`.
  let synthTime = typeof synth.time === "number" && _isFinite(synth.time) ? synth.time : 0;
  let synthSpeed = typeof synth.speed === "number" && _isFinite(synth.speed) ? synth.speed : 1;
  let synthBpm = typeof synth.bpm === "number" && _isFinite(synth.bpm) ? synth.bpm : 30;
  let synthWidth = typeof synth.width === "number" && _isFinite(synth.width) ? synth.width : 1280;
  let synthHeight = typeof synth.height === "number" && _isFinite(synth.height) ? synth.height : 720;
  let synthFps: number | undefined =
    typeof synth.fps === "number" && _isFinite(synth.fps) && synth.fps > 0 ? synth.fps : undefined;
  const defineNumericSlot = (
    prop: string,
    getVal: () => number,
    setVal: (n: number) => void,
    fallback: number,
  ): void => {
    const desc = _ObjectGetOwnPropertyDescriptor(synth, prop);
    if (desc && desc.configurable === false) return;
    _ObjectDefineProperty(synth, prop, {
      configurable: false,
      enumerable: desc?.enumerable ?? true,
      get: getVal,
      set(v: unknown) {
        const n = _Number(v);
        setVal(_isFinite(n) ? n : fallback);
      },
    });
  };
  defineNumericSlot("time", () => synthTime, (n) => { synthTime = n; }, 0);
  defineNumericSlot("speed", () => synthSpeed, (n) => { synthSpeed = n; }, 1);
  defineNumericSlot("bpm", () => synthBpm, (n) => { synthBpm = n; }, 30);
  defineNumericSlot("width", () => synthWidth, (n) => { synthWidth = n; }, synthWidth);
  defineNumericSlot("height", () => synthHeight, (n) => { synthHeight = n; }, synthHeight);
  const fpsPropDesc = _ObjectGetOwnPropertyDescriptor(synth, "fps");
  if (!fpsPropDesc || fpsPropDesc.configurable !== false) {
    _ObjectDefineProperty(synth, "fps", {
      configurable: false,
      enumerable: fpsPropDesc?.enumerable ?? true,
      get() {
        return synthFps;
      },
      set(v: unknown) {
        if (v === undefined || v === null) {
          synthFps = undefined;
          return;
        }
        const n = _Number(v);
        synthFps = _isFinite(n) && n > 0 ? n : undefined;
      },
    });
  }

  // Capture and lock core Hydra cleanup and frame-loop methods so untrusted sketches cannot
  // overwrite or shadow `synth.{hush,solid,render}`, `s0..s3.{clear,tick,getTexture}`, or
  // `o0..o3.{tick,render,getCurrent,getTexture}` to persist malicious hooks across sketches.
  const validOutputs = new _WeakSet<object>();
  for (let i = 0; i < 4; i++) {
    const outObj = synth[`o${i}`];
    if (outObj && typeof outObj === "object") _ReflectApply(_WeakSetAdd, validOutputs, [outObj]);
  }
  const origHush =
    typeof hydra.hush === "function"
      ? (_ReflectApply(_FunctionBind, hydra.hush, [hydra]) as () => void)
      : typeof synth.hush === "function"
        ? (_ReflectApply(_FunctionBind, synth.hush, [synth]) as () => void)
        : null;
  const origSolid =
    typeof synth.solid === "function"
      ? (_ReflectApply(_FunctionBind, synth.solid, [synth]) as (r: number, g: number, b: number, a: number) => object)
      : null;
  const origRender =
    typeof synth.render === "function"
      ? (_ReflectApply(_FunctionBind, synth.render, [synth]) as (o?: unknown) => void)
      : null;
  const origHydraInternalRender =
    typeof hydra._render === "function"
      ? (_ReflectApply(_FunctionBind, hydra._render, [hydra]) as (o?: unknown) => void)
      : null;
  const guardedRender = origRender
    ? function render(this: unknown, output?: unknown) {
        if (output !== undefined && output !== null) {
          if (typeof output !== "object" || !_ReflectApply(_WeakSetHas, validOutputs, [output])) {
            throw new _TypeError("Hydra render() target must be a valid Hydra output (o0..o3) or omitted.");
          }
        }
        return origRender(output);
      }
    : null;
  const guardedHydraInternalRender = origHydraInternalRender
    ? function _render(this: unknown, output?: unknown) {
        if (output !== undefined && output !== null) {
          if (typeof output !== "object" || !_ReflectApply(_WeakSetHas, validOutputs, [output])) {
            throw new _TypeError("Hydra _render() target must be a valid Hydra output (o0..o3) or omitted.");
          }
        }
        return origHydraInternalRender(output);
      }
    : null;
  if (guardedRender) {
    const renderDesc = _ObjectGetOwnPropertyDescriptor(synth, "render");
    if (!renderDesc || renderDesc.configurable !== false) {
      _ObjectDefineProperty(synth, "render", {
        value: guardedRender,
        writable: false,
        configurable: false,
        enumerable: renderDesc?.enumerable ?? true,
      });
    }
  }
  if (guardedHydraInternalRender) {
    if (hydraProto && hydraProto !== Object.prototype) {
      const protoRenderDesc = _ObjectGetOwnPropertyDescriptor(hydraProto, "_render");
      if (!protoRenderDesc || protoRenderDesc.configurable !== false) {
        _ObjectDefineProperty(hydraProto, "_render", {
          value: guardedHydraInternalRender,
          writable: false,
          configurable: false,
          enumerable: protoRenderDesc?.enumerable ?? false,
        });
      }
    }
    const ownInternalRenderDesc = _ObjectGetOwnPropertyDescriptor(hydra, "_render");
    if (!ownInternalRenderDesc || ownInternalRenderDesc.configurable !== false) {
      _ObjectDefineProperty(hydra, "_render", {
        value: guardedHydraInternalRender,
        writable: false,
        configurable: false,
        enumerable: ownInternalRenderDesc?.enumerable ?? false,
      });
    }
  }
  for (const method of ["hush", "solid", "render"]) {
    lockOwnOrInheritedMethod(synth, null, method);
  }
  if (hydraProto && hydraProto !== Object.prototype) lockOwnOrInheritedMethod(hydraProto, null, "hush");
  lockOwnOrInheritedMethod(hydra, hydraProto, "hush");

  // Lock `hydra.canvas` `width`/`height` as own non-configurable accessors and prevent extensions
  // so untrusted sketches cannot shadow `document.getElementById("hydra").width` with a hostile
  // getter that runs inside `tickFrame()` while `hostOutputResourceDepth === 1` and survives resets.
  const hydraCanvas = hydra.canvas;
  if (hydraCanvas && typeof hydraCanvas === "object") {
    const canvasObj = hydraCanvas as Record<string, unknown>;
    for (const dim of ["width", "height"] as const) {
      const ownDesc = _ObjectGetOwnPropertyDescriptor(canvasObj, dim);
      if (ownDesc && ownDesc.configurable === false) continue;
      const protoDesc = resolvePrototypeDataDescriptor(_ObjectGetPrototypeOf(canvasObj) as object | null, dim);
      if (protoDesc && (typeof protoDesc.get === "function" || typeof protoDesc.set === "function")) {
        const origGet = protoDesc.get;
        const origSet = protoDesc.set;
        _ObjectDefineProperty(canvasObj, dim, {
          configurable: false,
          enumerable: true,
          get(this: unknown) {
            return origGet ? _ReflectApply(origGet, this, []) : 0;
          },
          set(this: unknown, v: unknown) {
            if (origSet) _ReflectApply(origSet, this, [v]);
          },
        });
      } else {
        let slot = _Number(canvasObj[dim] ?? 0);
        if (!_isFinite(slot) || slot < 0) slot = 0;
        _ObjectDefineProperty(canvasObj, dim, {
          configurable: false,
          enumerable: true,
          get() {
            return slot;
          },
          set(v: unknown) {
            const n = _Number(v);
            if (_isFinite(n) && n >= 0) slot = n;
          },
        });
      }
    }
    try {
      if (_ObjectIsExtensible(canvasObj)) _ObjectPreventExtensions(canvasObj);
    } catch {
      /* ignore non-extensible host element */
    }
  }

  // Freeze live `o`/`s` output/source arrays and lock `o`, `s`, `o0..o3`, `s0..s3` properties on
  // both `hydra` and `synth` so untrusted sketches cannot append persistent `{ tick() {} }` hooks
  // to Hydra's frame loop or replace outputs/sources across sketch resets.
  for (const arr of [hydra.o, hydra.s, synth.o, synth.s]) {
    if (_isArray(arr)) _ObjectFreeze(arr);
  }
  for (const prop of ["o", "s", "o0", "o1", "o2", "o3", "s0", "s1", "s2", "s3"]) {
    lockExistingMethod(hydra, prop);
    lockExistingMethod(synth, prop);
  }

  // Capture and harden the shared `regl` instance(s) so untrusted sketches cannot
  // overwrite `regl.texture` to persist hooks across resets, call `regl.destroy()` to kill
  // the shared WebGL context, or register persistent `regl.frame()`/`regl.on()` callbacks.
  const lockedReglSet = new _WeakSet<object>();
  let capturedReglTexture: ((o: unknown) => unknown) | null = null;
  let capturedReglFn: ((...args: unknown[]) => unknown) | null = null;
  const hardenRegl = (candidate: unknown): void => {
    if (!candidate || (typeof candidate !== "object" && typeof candidate !== "function")) return;
    const reglObj = candidate as object & Record<string, unknown>;
    if (_ReflectApply(_WeakSetHas, lockedReglSet, [reglObj])) return;
    _ReflectApply(_WeakSetAdd, lockedReglSet, [reglObj]);
    if (!capturedReglFn && typeof reglObj === "function") {
      capturedReglFn = reglObj as unknown as (...args: unknown[]) => unknown;
    }
    if (!capturedReglTexture && typeof reglObj.texture === "function") {
      capturedReglTexture = _ReflectApply(_FunctionBind, reglObj.texture, [reglObj]) as (o: unknown) => unknown;
    }
    for (const blocked of ["destroy", "frame", "on"]) {
      lockDisabledMethod(reglObj, blocked);
    }
    const keys = _ObjectGetOwnPropertyNames(reglObj);
    for (let k = 0; k < keys.length; k++) {
      const prop = keys[k];
      if (prop === "destroy" || prop === "frame" || prop === "on") continue;
      lockExistingMethod(reglObj, prop);
    }
    try {
      _ObjectPreventExtensions(reglObj);
    } catch {
      /* ignore non-extensible regl */
    }
  };
  hardenRegl(hydra.regl);
  for (let i = 0; i < 4; i++) {
    hardenRegl((synth[`s${i}`] as { regl?: unknown } | undefined)?.regl);
    hardenRegl((synth[`o${i}`] as { regl?: unknown } | undefined)?.regl);
  }

  const sourceTextureDestroyers = new _WeakMap<object, () => void>();
  const lockSourceTexture = (tex: unknown): void => {
    if (!tex || (typeof tex !== "object" && typeof tex !== "function")) return;
    if (!_ReflectApply(_WeakMapGet, sourceTextureDestroyers, [tex as object])) {
      const destroyDesc = _ObjectGetOwnPropertyDescriptor(tex as object, "destroy");
      const rawDestroy = destroyDesc && "value" in destroyDesc ? destroyDesc.value : (tex as { destroy?: unknown }).destroy;
      if (typeof rawDestroy === "function") {
        _ReflectApply(_WeakMapSet, sourceTextureDestroyers, [
          tex as object,
          _ReflectApply(_FunctionBind, rawDestroy, [tex]) as () => void,
        ]);
      }
    }
    lockDisabledMethod(tex as object, "destroy");
    lockExistingMethod(tex as object, "_texture");
  };
  const destroySourceTexture = (tex: unknown): void => {
    if (!tex || (typeof tex !== "object" && typeof tex !== "function")) return;
    const destroyFn = _ReflectApply(_WeakMapGet, sourceTextureDestroyers, [tex as object]) as (() => void) | undefined;
    if (!destroyFn) return;
    try {
      destroyFn();
    } catch {
      /* ignore already-destroyed texture */
    }
  };

  // Back s0..s3 mutable fields (`src`, `tex`, `dynamic`, `width`, `height`) with private WeakMap slots, gate
  // `s0..s3.{tex,getTexture,regl.texture}` behind `hostOutputResourceDepth` so untrusted sketches
  // can never obtain callable regl texture handles, and lock `regl`, `label`, `pb`, and `canvases`.
  const sourceSrcMap = new _WeakMap<object, unknown>();
  const sourceTexMap = new _WeakMap<object, unknown>();
  const sourceDynamicMap = new _WeakMap<object, boolean>();
  const sourceDynamicExplicitSet = new _WeakSet<object>();
  const sourceHasMipmapSet = new _WeakSet<object>();
  const sourceWidthMap = new _WeakMap<object, number>();
  const sourceHeightMap = new _WeakMap<object, number>();
  const sourceCanvasesMap = new _WeakMap<object, Record<string, unknown>>();
  const sourceTextureCreators = new _WeakMap<object, (o: unknown) => unknown>();
  const sourceStagingBufMap = new _WeakMap<object, ArrayBuffer>();
  const hardenedSources = new _WeakSet<object>();
  for (let i = 0; i < 4; i++) {
    const s = synth[`s${i}`];
    if (s && typeof s === "object") _ReflectApply(_WeakSetAdd, hardenedSources, [s]);
  }

  // Wrap HydraSource.prototype.clear so a malicious `sN.src` (e.g. throwing `srcObject.getTracks`)
  // can never abort source clearing during sketch resets, and never exposes host resource depth
  // to user-controlled `src.srcObject` getters.
  const origSourceClearDesc = sourceProto ? resolvePrototypeDataDescriptor(sourceProto, "clear") : null;
  const origSourceClear =
    origSourceClearDesc && typeof origSourceClearDesc.value === "function"
      ? (origSourceClearDesc.value as (this: object) => void)
      : null;
  let safeSourceClear: ((this: { src?: unknown; tex?: unknown; regl?: { texture?: (o: unknown) => unknown } }) => void) | null = null;
  if (origSourceClear) {
    safeSourceClear = function clear(this: { src?: unknown; tex?: unknown; regl?: { texture?: (o: unknown) => unknown } }) {
      if (!this || typeof this !== "object" || !_ReflectApply(_WeakSetHas, hardenedSources, [this])) {
        throw new _TypeError("Hydra source.clear() requires a valid Hydra source.");
      }
      if (!inHostResetSketch && tickFrameDepth > 0) {
        recordFrameViolation(new _RangeError("Hydra source.clear() cannot be called inside per-frame render callbacks."));
      }
      const savedDepth = hostOutputResourceDepth;
      hostOutputResourceDepth = 0;
      try {
        const curSrc = _ReflectApply(_WeakMapGet, sourceSrcMap, [this]) as { srcObject?: { getTracks?: () => Array<{ stop?: () => void }> } } | null | undefined;
        if (curSrc && typeof curSrc === "object" && curSrc.srcObject && typeof curSrc.srcObject.getTracks === "function") {
          const tracks = curSrc.srcObject.getTracks();
          if (_isArray(tracks)) {
            for (let ti = 0; ti < tracks.length; ti++) {
              if (tracks[ti] && typeof tracks[ti].stop === "function") tracks[ti].stop!();
            }
          }
        }
      } catch {
        /* ignore poisoned srcObject getter */
      } finally {
        hostOutputResourceDepth = savedDepth;
      }
      _ReflectApply(_WeakMapSet, sourceSrcMap, [this, null]);
      _ReflectApply(_WeakMapDelete, sourceStagingBufMap, [this]);
      _ReflectApply(_WeakSetDelete, sourceDynamicExplicitSet, [this]);
      _ReflectApply(_WeakSetDelete, sourceHasMipmapSet, [this]);
      const mkTex = (_ReflectApply(_WeakMapGet, sourceTextureCreators, [this]) as ((o: unknown) => unknown) | undefined) ?? capturedReglTexture;
      if (mkTex) {
        const prevTex = _ReflectApply(_WeakMapGet, sourceTexMap, [this]);
        const freshTex = mkTex({ shape: [1, 1] });
        lockSourceTexture(freshTex);
        _ReflectApply(_WeakMapSet, sourceTexMap, [this, freshTex]);
        if (prevTex && prevTex !== freshTex) destroySourceTexture(prevTex);
      }
    };
  }
  if (sourceProto && sourceProto !== Object.prototype && safeSourceClear) {
    const clearDesc = _ObjectGetOwnPropertyDescriptor(sourceProto, "clear");
    if (clearDesc && clearDesc.configurable !== false) {
      _ObjectDefineProperty(sourceProto, "clear", {
        configurable: false,
        writable: false,
        enumerable: clearDesc.enumerable ?? false,
        value: safeSourceClear,
      });
    }
  }
  const hasNativeBrand = (val: object, getter: ((this: unknown) => unknown) | undefined): boolean => {
    if (typeof getter !== "function") return false;
    try {
      _ReflectApply(getter, val, []);
      return true;
    } catch {
      return false;
    }
  };
  const assertSafeHydraSourceSrc = (srcVal: unknown, label: string): void => {
    if (srcVal === null || srcVal === undefined) return;
    // Reject JS arrays (cyclic RectArray causes infinite loop in regl/lib/util/flatten.js)
    // and NDArray-like descriptors ({ data, shape, stride, mipmap }) that allocate up to 256 MiB
    // per mipmap level in regl's pre-GL pool before graphics-budget WebGL guards execute.
    if (_isArray(srcVal) || typeof srcVal !== "object") {
      throw new _TypeError(`${label} must be a canvas, image, video, ImageBitmap, ImageData, or bounded TypedArray.`);
    }
    const srcRec = srcVal as Record<PropertyKey, unknown>;
    if (_isArrayBufferView(srcVal)) {
      const proto = _ObjectGetPrototypeOf(srcVal) as object | null;
      if (
        !proto ||
        !(_ReflectApply(_SetHas, _REGL_TYPED_ARRAY_PROTOS, [proto]) as boolean) ||
        !hasNativeBrand(srcVal, _typedArrayByteLengthGet)
      ) {
        throw new _TypeError(`${label} only allows standard TypedArray views (no DataView, 64-bit/Float16, or reparented views).`);
      }
      if (
        _ObjectHasOwn(srcRec, _SymbolToStringTag) ||
        "data" in srcRec ||
        "shape" in srcRec ||
        "stride" in srcRec ||
        "offset" in srcRec ||
        "mipmap" in srcRec ||
        srcRec.data !== undefined ||
        srcRec.shape !== undefined ||
        srcRec.stride !== undefined ||
        srcRec.offset !== undefined ||
        srcRec.mipmap !== undefined
      ) {
        throw new _TypeError(`${label} does not allow NDArray/mipmap descriptors or spoofed Symbol.toStringTag on TypedArrays.`);
      }
      const byteLength = _typedArrayByteLengthGet
        ? (_ReflectApply(_typedArrayByteLengthGet, srcVal, []) as number)
        : srcVal.byteLength;
      if (!_isFinite(byteLength) || byteLength > MAX_HYDRA_SOURCE_TYPED_ARRAY_BYTES) {
        throw new _RangeError(`${label} TypedArray exceeds maximum texture byte limit.`);
      }
      return;
    }
    const inBrowserDom = typeof HTMLCanvasElement === "function";
    if (inBrowserDom) {
      // Require BOTH native WebIDL internal-slot branding AND exact native prototype identity
      // so neither `Proxy` wrappers nor `Object.setPrototypeOf(canvas, customProto)` chains
      // (which could carry a `Symbol.toStringTag` TOCTOU getter or inherited `regl` option/NDArray
      // getters) can smuggle NDArray `{ shape, stride, offset, data }` descriptors into regl.
      const proto = _ObjectGetPrototypeOf(srcVal) as object | null;
      const isNativeImageData =
        _imageDataProto !== null && proto === _imageDataProto && hasNativeBrand(srcVal, _imageDataDataGet);
      const isNativeMediaOrCanvas =
        !isNativeImageData &&
        ((_htmlCanvasProto !== null && proto === _htmlCanvasProto && hasNativeBrand(srcVal, _htmlCanvasWidthGet)) ||
          (_offscreenCanvasProto !== null &&
            proto === _offscreenCanvasProto &&
            hasNativeBrand(srcVal, _offscreenCanvasWidthGet)) ||
          (_imageBitmapProto !== null && proto === _imageBitmapProto && hasNativeBrand(srcVal, _imageBitmapWidthGet)) ||
          (_htmlImageProto !== null && proto === _htmlImageProto && hasNativeBrand(srcVal, _htmlImageNaturalWidthGet)) ||
          (_htmlVideoProto !== null && proto === _htmlVideoProto && hasNativeBrand(srcVal, _htmlVideoWidthGet)));
      if (!isNativeImageData && !isNativeMediaOrCanvas) {
        throw new _TypeError(`${label} must be a valid native media/canvas/ImageData element or bounded TypedArray.`);
      }
      if (isNativeImageData && _imageDataDataGet) {
        const pixels = _ReflectApply(_imageDataDataGet, srcVal, []) as Uint8ClampedArray | undefined;
        const pixelBytes =
          pixels && _isArrayBufferView(pixels) && _typedArrayByteLengthGet
            ? (_ReflectApply(_typedArrayByteLengthGet, pixels, []) as number)
            : -1;
        if (!pixels || !_isFinite(pixelBytes) || pixelBytes < 0 || pixelBytes > MAX_HYDRA_SOURCE_TYPED_ARRAY_BYTES) {
          throw new _RangeError(`${label} ImageData exceeds maximum texture byte limit.`);
        }
        const imgW = _imageDataWidthGet ? _Number(_ReflectApply(_imageDataWidthGet, srcVal, [])) : NaN;
        const imgH = _imageDataHeightGet ? _Number(_ReflectApply(_imageDataHeightGet, srcVal, [])) : NaN;
        if (
          !_isFinite(imgW) ||
          !_isFinite(imgH) ||
          imgW < 1 ||
          imgH < 1 ||
          imgW > MAX_HYDRA_SOURCE_DIM ||
          imgH > MAX_HYDRA_SOURCE_DIM
        ) {
          throw new _RangeError(`${label} ImageData dimensions exceed maximum texture limit (${MAX_HYDRA_SOURCE_DIM}).`);
        }
      }
      // Also guard real native elements against expando NDArray/regl-option shadowing + `Symbol.toStringTag` spoofing.
      // Note: genuine WebIDL `ImageData` and media/canvas elements expose `data`/`width`/`height`/etc.
      // on their prototype, never as own properties — rejecting own `data` and regl option keys closes
      // `regl` `parseImage()` option-bag / NDArray / cyclic-array smuggling.
      if (
        _ObjectHasOwn(srcRec, _SymbolToStringTag) ||
        _ObjectHasOwn(srcRec, "data") ||
        _ObjectHasOwn(srcRec, "width") ||
        _ObjectHasOwn(srcRec, "height") ||
        _ObjectHasOwn(srcRec, "videoWidth") ||
        _ObjectHasOwn(srcRec, "videoHeight") ||
        _ObjectHasOwn(srcRec, "naturalWidth") ||
        _ObjectHasOwn(srcRec, "naturalHeight") ||
        _ObjectHasOwn(srcRec, "copy") ||
        _ObjectHasOwn(srcRec, "type") ||
        _ObjectHasOwn(srcRec, "format") ||
        _ObjectHasOwn(srcRec, "channels") ||
        _ObjectHasOwn(srcRec, "radius") ||
        _ObjectHasOwn(srcRec, "offset") ||
        _ObjectHasOwn(srcRec, "x") ||
        _ObjectHasOwn(srcRec, "y") ||
        "shape" in srcRec ||
        "stride" in srcRec ||
        "offset" in srcRec ||
        "mipmap" in srcRec ||
        srcRec.shape !== undefined ||
        srcRec.stride !== undefined ||
        srcRec.offset !== undefined ||
        srcRec.mipmap !== undefined ||
        (!isNativeImageData && ("data" in srcRec || srcRec.data !== undefined))
      ) {
        throw new _TypeError(`${label} does not allow NDArray/mipmap descriptors, shadowed texture properties, or spoofed Symbol.toStringTag.`);
      }
      const tag = _ReflectApply(_ObjectToString, srcVal, []) as string;
      if (
        tag !== "[object HTMLCanvasElement]" &&
        tag !== "[object OffscreenCanvas]" &&
        tag !== "[object ImageBitmap]" &&
        tag !== "[object HTMLImageElement]" &&
        tag !== "[object HTMLVideoElement]" &&
        tag !== "[object ImageData]"
      ) {
        throw new _TypeError(`${label} must have a valid native media/canvas/ImageData tag.`);
      }
    } else {
      // Non-DOM unit-test fallback: check both `in` and `[[Get]]` so a `Proxy` with a lying `has` trap
      // cannot smuggle NDArray `{ shape, stride, offset, data }` descriptors.
      if (
        _ObjectHasOwn(srcRec, _SymbolToStringTag) ||
        "data" in srcRec ||
        "shape" in srcRec ||
        "stride" in srcRec ||
        "offset" in srcRec ||
        "mipmap" in srcRec ||
        srcRec.data !== undefined ||
        srcRec.shape !== undefined ||
        srcRec.stride !== undefined ||
        srcRec.offset !== undefined ||
        srcRec.mipmap !== undefined
      ) {
        throw new _TypeError(`${label} does not allow NDArray/mipmap descriptors.`);
      }
    }
  };
  const readHydraRawCpuSourceBytes = (srcVal: unknown): number => {
    if (!srcVal || typeof srcVal !== "object") return 0;
    if (_imageDataDataGet && hasNativeBrand(srcVal, _imageDataDataGet)) {
      const pixels = _ReflectApply(_imageDataDataGet, srcVal, []) as ArrayBufferView | undefined;
      if (pixels && _isArrayBufferView(pixels) && _typedArrayByteLengthGet) {
        const bl = _ReflectApply(_typedArrayByteLengthGet, pixels, []) as number;
        return _isFinite(bl) && bl > 0 ? bl : 0;
      }
      return 0;
    }
    if (_isArrayBufferView(srcVal) && _typedArrayByteLengthGet) {
      const bl = _ReflectApply(_typedArrayByteLengthGet, srcVal, []) as number;
      return _isFinite(bl) && bl > 0 ? bl : 0;
    }
    return 0;
  };
  const readHydraDynamicSourceBytes = (srcVal: unknown): number => {
    if (!srcVal || typeof srcVal !== "object") return 0;
    const rawCpuBytes = readHydraRawCpuSourceBytes(srcVal);
    if (rawCpuBytes > 0) return rawCpuBytes;
    const dims = readNativeHydraSourceDims(srcVal);
    if (dims.w !== null && dims.h !== null && dims.w > 0 && dims.h > 0) {
      return dims.w * dims.h * 4;
    }
    return 0;
  };
  const assertHydraDynamicBytesBudget = (
    targetSrcObj: object,
    candidateBytes: number,
    label: string,
  ): void => {
    if (candidateBytes <= 0) return;
    if (candidateBytes > MAX_HYDRA_DYNAMIC_SOURCE_BYTES) {
      recordFrameViolation(
        new _RangeError(
          `${label} dynamic source exceeds maximum per-frame upload limit (${MAX_HYDRA_DYNAMIC_SOURCE_BYTES} bytes).`,
        ),
      );
    }
    let totalBytes = candidateBytes;
    for (let si = 0; si < 4; si++) {
      const other = synth[`s${si}`];
      if (!other || typeof other !== "object" || other === targetSrcObj) continue;
      if ((_ReflectApply(_WeakMapGet, sourceDynamicMap, [other]) as boolean | undefined) !== true) continue;
      totalBytes += readHydraDynamicSourceBytes(_ReflectApply(_WeakMapGet, sourceSrcMap, [other]));
      if (totalBytes > MAX_HYDRA_DYNAMIC_TOTAL_BYTES) {
        recordFrameViolation(
          new _RangeError(
            `${label} aggregate dynamic sources exceed per-frame upload limit (${MAX_HYDRA_DYNAMIC_TOTAL_BYTES} bytes).`,
          ),
        );
      }
    }
  };
  const assertHydraDynamicSourceBudget = (
    targetSrcObj: object,
    candidateSrc: unknown,
    candidateDynamic: boolean,
    label: string,
  ): void => {
    if (!candidateDynamic) return;
    const candidateBytes = readHydraDynamicSourceBytes(candidateSrc);
    assertHydraDynamicBytesBudget(targetSrcObj, candidateBytes, label);
  };
  const snapshotHydraTypedArray = (
    view: ArrayBufferView,
    label: string,
    maxBytes = MAX_HYDRA_SOURCE_TYPED_ARRAY_BYTES,
    stagingOwner?: object,
  ): ArrayBufferView => {
    const proto = _ObjectGetPrototypeOf(view) as object | null;
    const ctor = proto
      ? (_ReflectApply(_MapGet, _REGL_TYPED_ARRAY_CTORS, [proto]) as ReglTypedArrayCtor | undefined)
      : undefined;
    if (!ctor || !_typedArrayByteLengthGet || !_typedArrayByteOffsetGet || !_typedArrayBufferGet) {
      throw new _TypeError(`${label} requires a standard TypedArray view.`);
    }
    const byteLength = _ReflectApply(_typedArrayByteLengthGet, view, []) as number;
    const byteOffset = _ReflectApply(_typedArrayByteOffsetGet, view, []) as number;
    const buffer = _ReflectApply(_typedArrayBufferGet, view, []) as ArrayBufferLike;
    if (!_isFinite(byteLength) || byteLength < 0 || byteLength > maxBytes) {
      throw new _RangeError(`${label} TypedArray exceeds maximum texture byte limit.`);
    }
    // Copy into a private fixed-length ArrayBuffer so neither `Object.setPrototypeOf`
    // NDArray forgery nor `ResizableArrayBuffer.prototype.resize` TOCTOU can mutate `data`
    // between validation and regl texture upload. Reuse a per-source staging buffer during
    // 60 Hz `source.tick()` uploads to avoid per-frame heap churn.
    let copyBuf: ArrayBuffer;
    if (stagingOwner) {
      const existing = _ReflectApply(_WeakMapGet, sourceStagingBufMap, [stagingOwner]) as ArrayBuffer | undefined;
      if (existing && existing.byteLength === byteLength) {
        copyBuf = existing;
      } else {
        copyBuf = new _ArrayBuffer(byteLength);
        _ReflectApply(_WeakMapSet, sourceStagingBufMap, [stagingOwner, copyBuf]);
      }
    } else {
      copyBuf = new _ArrayBuffer(byteLength);
    }
    if (byteLength > 0) {
      const dst = new _Uint8Array(copyBuf);
      const srcBytes = new _Uint8Array(buffer, byteOffset, byteLength);
      _ReflectApply(_u8Set, dst, [srcBytes]);
    }
    return new ctor(copyBuf);
  };
  const snapshotHydraImageData = (
    srcVal: object,
    label: string,
    maxBytes = MAX_HYDRA_SOURCE_TYPED_ARRAY_BYTES,
    stagingOwner?: object,
  ): { data: ArrayBufferView; width: number; height: number } | null => {
    if (!_imageDataDataGet || !hasNativeBrand(srcVal, _imageDataDataGet)) return null;
    const pixels = _ReflectApply(_imageDataDataGet, srcVal, []) as Uint8ClampedArray | undefined;
    if (!pixels || !_isArrayBufferView(pixels)) {
      throw new _TypeError(`${label} ImageData pixels are invalid.`);
    }
    const w = _imageDataWidthGet ? _Number(_ReflectApply(_imageDataWidthGet, srcVal, [])) : NaN;
    const h = _imageDataHeightGet ? _Number(_ReflectApply(_imageDataHeightGet, srcVal, [])) : NaN;
    if (
      !_isFinite(w) ||
      !_isFinite(h) ||
      w < 1 ||
      h < 1 ||
      w > MAX_HYDRA_SOURCE_DIM ||
      h > MAX_HYDRA_SOURCE_DIM
    ) {
      throw new _RangeError(`${label} ImageData dimensions exceed maximum texture limit (${MAX_HYDRA_SOURCE_DIM}).`);
    }
    return {
      data: snapshotHydraTypedArray(pixels, label, maxBytes, stagingOwner),
      width: _MathFloor(w),
      height: _MathFloor(h),
    };
  };
  const readNativeHydraSourceDims = (src: object): { w: number | null; h: number | null } => {
    const clampDim = (raw: unknown): number | null => {
      const n = _Number(raw);
      if (!_isFinite(n) || n <= 0) return null;
      return _MathMax(1, _MathMin(MAX_HYDRA_SOURCE_DIM, _MathFloor(n)));
    };
    if (_isArrayBufferView(src)) return { w: null, h: null };
    const inBrowserDom = typeof HTMLCanvasElement === "function";
    if (inBrowserDom) {
      const pairs: Array<[((this: unknown) => unknown) | undefined, ((this: unknown) => unknown) | undefined]> = [
        [_htmlVideoWidthGet, _htmlVideoHeightGet],
        [_htmlCanvasWidthGet, _htmlCanvasHeightGet],
        [_offscreenCanvasWidthGet, _offscreenCanvasHeightGet],
        [_imageBitmapWidthGet, _imageBitmapHeightGet],
        [_htmlImageNaturalWidthGet, _htmlImageNaturalHeightGet],
        [_imageDataWidthGet, _imageDataHeightGet],
      ];
      for (let pi = 0; pi < pairs.length; pi++) {
        const [wGet, hGet] = pairs[pi];
        if (!wGet) continue;
        try {
          const wVal = _ReflectApply(wGet, src, []);
          const hVal = hGet ? _ReflectApply(hGet, src, []) : undefined;
          return { w: clampDim(wVal), h: clampDim(hVal) };
        } catch {
          /* not this native WebIDL brand */
        }
      }
      return { w: null, h: null };
    }
    // Non-DOM unit-test fallback: only read plain own data descriptors so attacker getters on
    // `src` can never execute between `assertSafeHydraSourceSrc()` and `tex.subimage()`.
    const readOwnDataNum = (key: string): number | null => {
      const d = _ObjectGetOwnPropertyDescriptor(src, key);
      if (!d || !("value" in d)) return null;
      return clampDim(d.value);
    };
    const vw = readOwnDataNum("videoWidth");
    if (vw !== null) return { w: vw, h: readOwnDataNum("videoHeight") };
    return { w: readOwnDataNum("width"), h: readOwnDataNum("height") };
  };
  if (sourceProto && sourceProto !== Object.prototype) {
    const srcGetTexDesc = _ObjectGetOwnPropertyDescriptor(sourceProto, "getTexture");
    if (srcGetTexDesc && typeof srcGetTexDesc.value === "function" && srcGetTexDesc.configurable !== false) {
      _ObjectDefineProperty(sourceProto, "getTexture", {
        configurable: false,
        writable: false,
        enumerable: srcGetTexDesc.enumerable ?? false,
        value(this: object) {
          if (hostOutputResourceDepth <= 0) {
            throw new _Error("Hydra source.getTexture() cannot be called directly in this sandboxed frame.");
          }
          return _ReflectApply(_WeakMapGet, sourceTexMap, [this]);
        },
      });
    }
    const srcInitDesc = _ObjectGetOwnPropertyDescriptor(sourceProto, "init");
    if (srcInitDesc && typeof srcInitDesc.value === "function" && srcInitDesc.configurable !== false) {
      _ObjectDefineProperty(sourceProto, "init", {
        configurable: false,
        writable: false,
        enumerable: srcInitDesc.enumerable ?? false,
        value(this: object, opts: unknown, params?: unknown) {
          if (!this || typeof this !== "object" || !_ReflectApply(_WeakSetHas, hardenedSources, [this])) {
            throw new _TypeError("Hydra source.init() requires a valid Hydra source.");
          }
          if (!inHostResetSketch && isSketchActive && !isSketchActive()) {
            throw new _Error("Hydra source.init() is disabled while no Hydra sketch is active.");
          }
          if (!inHostResetSketch && tickFrameDepth > 0) {
            recordFrameViolation(new _RangeError("Hydra source.init() cannot be called inside per-frame render callbacks."));
          }
          if (!opts || typeof opts !== "object") {
            throw new _TypeError("Hydra source.init() options must be an object.");
          }
          const savedDepth = hostOutputResourceDepth;
          hostOutputResourceDepth = 0;
          try {
            const optsRec = opts as Record<string, unknown>;
            const hasSrc = "src" in optsRec;
            const srcVal = hasSrc ? optsRec.src : undefined;
            const hasDynamic = "dynamic" in optsRec;
            const dynamicVal = hasDynamic ? Boolean(optsRec.dynamic) : undefined;
            // Sanitize and coerce `params` BEFORE validating `srcVal` so user getters on
            // `params` cannot mutate `srcVal` (e.g. `Object.setPrototypeOf` NDArray forgery
            // or `ResizableArrayBuffer.resize`) between `assertSafeHydraSourceSrc()` and `mkTex()`.
            const cleanParams: Record<string, unknown> = {};
            if (params !== undefined && params !== null) {
              if (typeof params !== "object" || _isArray(params)) {
                throw new _TypeError("Hydra source.init() params must be a plain object.");
              }
              const pKeys = _ObjectKeys(params as Record<string, unknown>);
              for (let pi = 0; pi < pKeys.length; pi++) {
                const pk = pKeys[pi];
                if (!(_ReflectApply(_SetHas, ALLOWED_HYDRA_SOURCE_INIT_PARAMS, [pk]) as boolean)) {
                  throw new _TypeError(`Hydra source.init() parameter "${pk}" is not allowed in this sandboxed frame.`);
                }
                const pv = (params as Record<string, unknown>)[pk];
                if (pk === "width" || pk === "height") {
                  const dim = _Number(pv);
                  if (!_isFinite(dim) || dim < 1 || dim > MAX_HYDRA_SOURCE_DIM || dim % 1 !== 0) {
                    throw new _RangeError(`Hydra source.init() ${pk} must be an integer between 1 and ${MAX_HYDRA_SOURCE_DIM}.`);
                  }
                  cleanParams[pk] = dim;
                } else if (typeof pv === "string" || typeof pv === "number" || typeof pv === "boolean") {
                  cleanParams[pk] = pv;
                } else {
                  throw new _TypeError(`Hydra source.init() parameter "${pk}" must be a primitive value.`);
                }
              }
            }
            if (hasSrc) {
              assertSafeHydraSourceSrc(srcVal, "Hydra source.init() src");
              const isRawCpuSrc = readHydraRawCpuSourceBytes(srcVal) > 0;
              // Default `dynamic` to `false` for raw TypedArray/ImageData sources unless explicitly opted in
              // via `init({ dynamic: ... })` or a prior explicit `source.dynamic = ...` assignment,
              // so fresh/reset sources (whose default `sourceDynamicMap` is `true`) do not re-copy and
              // re-upload huge static pixel buffers at 60 Hz inside the host render loop.
              const priorDynamic = _ReflectApply(_WeakMapGet, sourceDynamicMap, [this]) as boolean | undefined;
              const priorDynamicExplicit = _ReflectApply(_WeakSetHas, sourceDynamicExplicitSet, [this]) as boolean;
              const effectiveDynamic = hasDynamic
                ? Boolean(dynamicVal)
                : isRawCpuSrc
                  ? (priorDynamicExplicit ? Boolean(priorDynamic) : false)
                  : Boolean(priorDynamic ?? true);
              const hasMipmapMin =
                typeof cleanParams.min === "string" &&
                (_ReflectApply(_RegExpTest, HYDRA_MIPMAP_RE, [cleanParams.min]) as boolean);
              if (effectiveDynamic && hasMipmapMin) {
                throw new _RangeError("Hydra source.init() does not allow mipmap minification on dynamic sources.");
              }
              assertHydraDynamicSourceBudget(this, srcVal, effectiveDynamic, "Hydra source.init() src");
              const paramBytes =
                typeof cleanParams.width === "number" && typeof cleanParams.height === "number"
                  ? cleanParams.width * cleanParams.height * 4
                  : 0;
              const baseUploadBytes = _MathMax(readHydraDynamicSourceBytes(srcVal), paramBytes);
              const uploadBytes = hasMipmapMin ? _MathFloor((baseUploadBytes * 4 + 2) / 3) : baseUploadBytes;
              assertSourceInitBudget(uploadBytes, "Hydra source.init()");
              if (!inHostResetSketch) {
                sketchSourceInitCalls++;
                totalSourceInitCalls++;
                if (uploadBytes > 0) {
                  sketchSourceInitBytes += uploadBytes;
                  totalSourceInitBytes += uploadBytes;
                }
              }
              const snapLimit = effectiveDynamic ? MAX_HYDRA_DYNAMIC_SOURCE_BYTES : MAX_HYDRA_SOURCE_TYPED_ARRAY_BYTES;
              const imgSnap =
                srcVal && typeof srcVal === "object"
                  ? snapshotHydraImageData(srcVal, "Hydra source.init() src", snapLimit)
                  : null;
              const uploadSrc = imgSnap
                ? imgSnap.data
                : srcVal && typeof srcVal === "object" && _isArrayBufferView(srcVal)
                  ? snapshotHydraTypedArray(srcVal, "Hydra source.init() src", snapLimit)
                  : srcVal;
              const mkTex = (_ReflectApply(_WeakMapGet, sourceTextureCreators, [this]) as ((o: unknown) => unknown) | undefined) ?? capturedReglTexture;
              let prevTex: unknown = undefined;
              let nextTex: unknown = undefined;
              let hasNextTex = false;
              if (mkTex) {
                prevTex = _ReflectApply(_WeakMapGet, sourceTexMap, [this]);
                const texOpts: Record<string, unknown> = imgSnap
                  ? { width: imgSnap.width, height: imgSnap.height, ...cleanParams, data: uploadSrc }
                  : { data: uploadSrc, ...cleanParams };
                nextTex = mkTex(texOpts);
                lockSourceTexture(nextTex);
                hasNextTex = true;
              }
              _ReflectApply(_WeakMapSet, sourceSrcMap, [this, srcVal]);
              _ReflectApply(_WeakMapSet, sourceDynamicMap, [this, effectiveDynamic]);
              if (hasDynamic) _ReflectApply(_WeakSetAdd, sourceDynamicExplicitSet, [this]);
              if (hasMipmapMin) _ReflectApply(_WeakSetAdd, sourceHasMipmapSet, [this]);
              else _ReflectApply(_WeakSetDelete, sourceHasMipmapSet, [this]);
              if (hasNextTex) {
                _ReflectApply(_WeakMapSet, sourceTexMap, [this, nextTex]);
                if (prevTex && prevTex !== nextTex) destroySourceTexture(prevTex);
              }
            } else if (hasDynamic) {
              const curSrc = _ReflectApply(_WeakMapGet, sourceSrcMap, [this]);
              if (Boolean(dynamicVal) && (_ReflectApply(_WeakSetHas, sourceHasMipmapSet, [this]) as boolean)) {
                throw new _RangeError("Hydra source.init() cannot enable dynamic uploads on a mipmap texture.");
              }
              assertHydraDynamicSourceBudget(this, curSrc, Boolean(dynamicVal), "Hydra source.init() dynamic");
              _ReflectApply(_WeakMapSet, sourceDynamicMap, [this, Boolean(dynamicVal)]);
              _ReflectApply(_WeakSetAdd, sourceDynamicExplicitSet, [this]);
            }
            return undefined;
          } finally {
            hostOutputResourceDepth = savedDepth;
          }
        },
      });
    }
    const srcInitCanvasDesc = _ObjectGetOwnPropertyDescriptor(sourceProto, "initCanvas");
    if (srcInitCanvasDesc && typeof srcInitCanvasDesc.value === "function" && srcInitCanvasDesc.configurable !== false) {
      const origInitCanvas = srcInitCanvasDesc.value as (this: object, width?: unknown, height?: unknown) => unknown;
      _ObjectDefineProperty(sourceProto, "initCanvas", {
        configurable: false,
        writable: false,
        enumerable: srcInitCanvasDesc.enumerable ?? false,
        value(this: object, width: unknown = 1000, height: unknown = 1000) {
          if (!this || typeof this !== "object" || !_ReflectApply(_WeakSetHas, hardenedSources, [this])) {
            throw new _TypeError("Hydra source.initCanvas() requires a valid Hydra source.");
          }
          if (!inHostResetSketch && tickFrameDepth > 0) {
            recordFrameViolation(new _RangeError("Hydra source.initCanvas() cannot be called inside per-frame render callbacks."));
          }
          const w = _Number(width);
          const h = _Number(height);
          if (
            !_isFinite(w) ||
            !_isFinite(h) ||
            w < 1 ||
            h < 1 ||
            w > MAX_HYDRA_SOURCE_DIM ||
            h > MAX_HYDRA_SOURCE_DIM
          ) {
            throw new _RangeError(
              `Hydra source.initCanvas() dimensions must be between 1 and ${MAX_HYDRA_SOURCE_DIM}.`,
            );
          }
          const fw = _MathFloor(w);
          const fh = _MathFloor(h);
          // `HydraSource.prototype.initCanvas()` (`hydra-synth/src/hydra-source.js:116`)
          // unconditionally sets `this.dynamic = true` after `this.init({ src: canvas })`, so it
          // always creates a dynamic canvas regardless of any prior `source.dynamic = false` state.
          // Enforce the dynamic byte budget and per-sketch upload budget upfront before allocating
          // the backing canvas/texture (`origInitCanvas` commits the init counters inside `init()`).
          const canvasBytes = fw * fh * 4;
          assertHydraDynamicBytesBudget(this, canvasBytes, "Hydra source.initCanvas()");
          assertSourceInitBudget(canvasBytes, "Hydra source.initCanvas()");
          return _ReflectApply(origInitCanvas, this, [fw, fh]);
        },
      });
    }
    const srcResizeDesc = _ObjectGetOwnPropertyDescriptor(sourceProto, "resize");
    if (srcResizeDesc && typeof srcResizeDesc.value === "function" && srcResizeDesc.configurable !== false) {
      const origSrcResize = srcResizeDesc.value as (this: object, ...a: unknown[]) => unknown;
      _ObjectDefineProperty(sourceProto, "resize", {
        configurable: false,
        writable: false,
        enumerable: srcResizeDesc.enumerable ?? false,
        value(this: object, ...args: unknown[]) {
          if (!this || typeof this !== "object" || !_ReflectApply(_WeakSetHas, hardenedSources, [this])) {
            throw new _TypeError("Hydra source.resize() requires a valid Hydra source.");
          }
          assertResizeAllowed("Hydra source.resize()");
          const savedDepth = hostOutputResourceDepth;
          hostOutputResourceDepth = 0;
          let coercedArgs: unknown[];
          try {
            coercedArgs = args.length === 0 ? [] : args.length === 1 ? [_Number(args[0])] : [_Number(args[0]), _Number(args[1])];
          } finally {
            hostOutputResourceDepth = savedDepth;
          }
          assertResizeAllowed("Hydra source.resize()");
          if (inHostResizeDepth <= 0 && !inHostResetSketch) {
            sketchResizeCalls++;
          }
          return _ReflectApply(origSrcResize, this, coercedArgs);
        },
      });
    }
    const srcTickDesc = _ObjectGetOwnPropertyDescriptor(sourceProto, "tick");
    if (srcTickDesc && typeof srcTickDesc.value === "function" && srcTickDesc.configurable !== false) {
      _ObjectDefineProperty(sourceProto, "tick", {
        configurable: false,
        writable: false,
        enumerable: srcTickDesc.enumerable ?? false,
        value(this: object) {
          if (hostOutputResourceDepth <= 0) {
            recordFrameViolation(new _Error("Hydra source.tick() cannot be called directly in this sandboxed frame."));
          }
          const savedDepth = hostOutputResourceDepth;
          hostOutputResourceDepth = 0;
          try {
            const src = _ReflectApply(_WeakMapGet, sourceSrcMap, [this]) as object | null | undefined;
            const dyn = _ReflectApply(_WeakMapGet, sourceDynamicMap, [this]) as boolean | undefined;
            if (!src || dyn !== true) return;
            try {
              assertSafeHydraSourceSrc(src, "Hydra source.tick() src");
              assertHydraDynamicSourceBudget(this, src, true, "Hydra source.tick() src");
            } catch (guardErr) {
              if (guardErr instanceof _Error) recordFrameViolation(guardErr);
              throw guardErr;
            }
            const tex = _ReflectApply(_WeakMapGet, sourceTexMap, [this]) as
              | { width?: unknown; height?: unknown; resize?: (w: unknown, h: unknown) => void; subimage?: (s: unknown) => void }
              | null
              | undefined;
            if (!tex || (typeof tex !== "object" && typeof tex !== "function")) return;
            const dims = readNativeHydraSourceDims(src);
            if (dims.w !== null && (dims.w !== tex.width || (dims.h !== null && dims.h !== tex.height)) && typeof tex.resize === "function") {
              tex.resize(dims.w, dims.h ?? tex.height);
            }
            if (typeof tex.subimage === "function") {
              let uploadSrc: unknown;
              try {
                const imgSnap = snapshotHydraImageData(src, "Hydra source.tick() src", MAX_HYDRA_DYNAMIC_SOURCE_BYTES, this);
                uploadSrc = imgSnap
                  ? imgSnap.data
                  : _isArrayBufferView(src)
                    ? snapshotHydraTypedArray(src, "Hydra source.tick() src", MAX_HYDRA_DYNAMIC_SOURCE_BYTES, this)
                    : src;
              } catch (guardErr) {
                if (guardErr instanceof _Error) recordFrameViolation(guardErr);
                throw guardErr;
              }
              tex.subimage(uploadSrc);
            }
          } catch (err) {
            if (
              !inHostResetSketch &&
              tickFrameDepth > 0 &&
              frameTickViolation === null &&
              err &&
              typeof err === "object" &&
              (_ReflectApply(_WeakSetHas, frameSandboxViolations, [err]) as boolean)
            ) {
              frameTickViolation = err;
            }
            throw err;
          } finally {
            hostOutputResourceDepth = savedDepth;
          }
        },
      });
    }
  }
  // Back synth.update and synth.afterUpdate with private closure slots so untrusted sketches
  // cannot freeze or install persistent getters on them across sketch resets.
  const noopUpdate = () => {};
  let synthUpdateFn: (...args: unknown[]) => unknown =
    typeof synth.update === "function" ? wrapUntrustedCallback(synth.update as (...args: unknown[]) => unknown) : noopUpdate;
  let synthAfterUpdateFn: (...args: unknown[]) => unknown =
    typeof synth.afterUpdate === "function" ? wrapUntrustedCallback(synth.afterUpdate as (...args: unknown[]) => unknown) : noopUpdate;
  for (const [prop, getFn, setFn] of [
    ["update", () => synthUpdateFn, (fn: (...args: unknown[]) => unknown) => { synthUpdateFn = fn; }],
    ["afterUpdate", () => synthAfterUpdateFn, (fn: (...args: unknown[]) => unknown) => { synthAfterUpdateFn = fn; }],
  ] as const) {
    const desc = _ObjectGetOwnPropertyDescriptor(synth, prop);
    if (!desc || desc.configurable !== false) {
      _ObjectDefineProperty(synth, prop, {
        configurable: false,
        enumerable: true,
        get: getFn,
        set(v: unknown) {
          if (!inHostResetSketch && isSketchActive && !isSketchActive()) {
            throw new _Error(`Hydra synth.${prop} cannot be set while no Hydra sketch is active.`);
          }
          setFn(typeof v === "function" ? wrapUntrustedCallback(v as (...args: unknown[]) => unknown) : noopUpdate);
        },
      });
    }
  }

  for (let i = 0; i < 4; i++) {
    const srcObj = synth[`s${i}`] as object | undefined;
    if (!srcObj || typeof srcObj !== "object") continue;
    const ownSrcResizeDesc = _ObjectGetOwnPropertyDescriptor(srcObj, "resize");
    if (ownSrcResizeDesc && typeof ownSrcResizeDesc.value === "function" && ownSrcResizeDesc.configurable !== false) {
      const origOwnSrcResize = ownSrcResizeDesc.value as (this: object, ...a: unknown[]) => unknown;
      _ObjectDefineProperty(srcObj, "resize", {
        configurable: false,
        writable: false,
        enumerable: ownSrcResizeDesc.enumerable ?? false,
        value(this: object, ...args: unknown[]) {
          if (!this || typeof this !== "object" || !_ReflectApply(_WeakSetHas, hardenedSources, [this])) {
            throw new _TypeError("Hydra source.resize() requires a valid Hydra source.");
          }
          assertResizeAllowed("Hydra source.resize()");
          const savedDepth = hostOutputResourceDepth;
          hostOutputResourceDepth = 0;
          let coercedArgs: unknown[];
          try {
            coercedArgs = args.length === 0 ? [] : args.length === 1 ? [_Number(args[0])] : [_Number(args[0]), _Number(args[1])];
          } finally {
            hostOutputResourceDepth = savedDepth;
          }
          assertResizeAllowed("Hydra source.resize()");
          if (inHostResizeDepth <= 0 && !inHostResetSketch) {
            sketchResizeCalls++;
          }
          return _ReflectApply(origOwnSrcResize, this, coercedArgs);
        },
      });
    } else {
      lockOwnOrInheritedMethod(srcObj, sourceProto, "resize");
    }
  }
  for (const method of ["clear", "tick", "getTexture", "init", "initCanvas", "resize"]) {
    if (sourceProto && sourceProto !== Object.prototype) lockOwnOrInheritedMethod(sourceProto, null, method);
    for (let i = 0; i < 4; i++) {
      lockOwnOrInheritedMethod(synth[`s${i}`] as object | undefined, sourceProto, method);
    }
  }
  for (let i = 0; i < 4; i++) {
    const srcObj = synth[`s${i}`] as Record<string, unknown> | undefined;
    if (!srcObj || typeof srcObj !== "object") continue;
    // Replace sN.regl with a frozen non-callable facade whose `texture()` is host-gated so untrusted
    // sketches cannot invoke regl(...) or mint/obtain callable regl texture handles directly.
    const srcOrigRegl = srcObj.regl as { texture?: (o: unknown) => unknown } | undefined;
    const srcTextureFn =
      srcOrigRegl && typeof srcOrigRegl.texture === "function"
        ? (_ReflectApply(_FunctionBind, srcOrigRegl.texture, [srcOrigRegl]) as (o: unknown) => unknown)
        : capturedReglTexture;
    if (srcTextureFn) {
      _ReflectApply(_WeakMapSet, sourceTextureCreators, [srcObj, srcTextureFn]);
      const reglDesc = _ObjectGetOwnPropertyDescriptor(srcObj, "regl");
      if (!reglDesc || reglDesc.configurable !== false) {
        const gatedSrcTexture = function gatedSourceTexture(this: unknown, o: unknown) {
          if (hostOutputResourceDepth <= 0) {
            recordFrameViolation(new _Error("Hydra source.regl.texture() cannot be called directly in this sandboxed frame."));
          }
          const tex = srcTextureFn(o);
          lockSourceTexture(tex);
          return tex;
        };
        sealPersistentFn(gatedSrcTexture);
        const boundClear =
          srcOrigRegl && typeof (srcOrigRegl as { clear?: unknown }).clear === "function"
            ? (_ReflectApply(_FunctionBind, (srcOrigRegl as { clear: (...a: unknown[]) => unknown }).clear, [srcOrigRegl]) as (
                ...a: unknown[]
              ) => unknown)
            : undefined;
        const gatedSrcClear = boundClear
          ? function gatedSourceClear(this: unknown, ...args: unknown[]) {
              if (hostOutputResourceDepth <= 0) {
                recordFrameViolation(new _Error("Hydra source.regl.clear() cannot be called directly in this sandboxed frame."));
              }
              return _ReflectApply(boundClear, undefined, args);
            }
          : undefined;
        if (gatedSrcClear) sealPersistentFn(gatedSrcClear);
        const restrictedSrcRegl = _ObjectFreeze({
          texture: gatedSrcTexture,
          ...(gatedSrcClear ? { clear: gatedSrcClear } : {}),
        });
        _ObjectDefineProperty(srcObj, "regl", {
          value: restrictedSrcRegl,
          writable: false,
          configurable: false,
          enumerable: reglDesc?.enumerable ?? true,
        });
      }
    } else {
      lockExistingMethod(srcObj, "regl");
    }
    lockExistingMethod(srcObj, "label");
    if (_ObjectHasOwn(srcObj, "pb")) {
      lockExistingMethod(srcObj, "pb");
    } else if (_ObjectIsExtensible(srcObj)) {
      _ObjectDefineProperty(srcObj, "pb", {
        value: null,
        writable: false,
        configurable: false,
        enumerable: true,
      });
    }
    _ReflectApply(_WeakMapSet, sourceSrcMap, [srcObj, srcObj.src ?? null]);
    lockSourceTexture(srcObj.tex);
    _ReflectApply(_WeakMapSet, sourceTexMap, [srcObj, srcObj.tex]);
    _ReflectApply(_WeakMapSet, sourceDynamicMap, [srcObj, Boolean(srcObj.dynamic ?? true)]);
    const initSrcW = _Number(srcObj.width ?? 0);
    const initSrcH = _Number(srcObj.height ?? 0);
    _ReflectApply(_WeakMapSet, sourceWidthMap, [srcObj, _isFinite(initSrcW) && initSrcW >= 0 ? initSrcW : 0]);
    _ReflectApply(_WeakMapSet, sourceHeightMap, [srcObj, _isFinite(initSrcH) && initSrcH >= 0 ? initSrcH : 0]);
    for (const [dimField, dimMap] of [
      ["width", sourceWidthMap],
      ["height", sourceHeightMap],
    ] as const) {
      const dd = _ObjectGetOwnPropertyDescriptor(srcObj, dimField);
      if (!dd || dd.configurable !== false) {
        _ObjectDefineProperty(srcObj, dimField, {
          configurable: false,
          enumerable: dd?.enumerable ?? true,
          get(this: object) {
            return _ReflectApply(_WeakMapGet, dimMap, [this]);
          },
          set(this: object, v: unknown) {
            const n = _Number(v);
            if (_isFinite(n) && n >= 0) {
              _ReflectApply(_WeakMapSet, dimMap, [this, n]);
            }
          },
        });
      }
    }
    const cleanCanvases = _ObjectCreate(null) as Record<string, unknown>;
    _ReflectApply(_WeakMapSet, sourceCanvasesMap, [srcObj, cleanCanvases]);
    const canvasesDesc = _ObjectGetOwnPropertyDescriptor(srcObj, "canvases");
    if (!canvasesDesc || canvasesDesc.configurable !== false) {
      _ObjectDefineProperty(srcObj, "canvases", {
        configurable: false,
        enumerable: canvasesDesc?.enumerable ?? true,
        get(this: object) {
          return _ReflectApply(_WeakMapGet, sourceCanvasesMap, [this]);
        },
        set() {
          /* ignore external reassignment of source.canvases */
        },
      });
    }
    const texDesc = _ObjectGetOwnPropertyDescriptor(srcObj, "tex");
    if (!texDesc || texDesc.configurable !== false) {
      _ObjectDefineProperty(srcObj, "tex", {
        configurable: false,
        enumerable: true,
        get(this: object) {
          if (hostOutputResourceDepth <= 0) return undefined;
          return _ReflectApply(_WeakMapGet, sourceTexMap, [this]);
        },
        set(this: object, v: unknown) {
          if (hostOutputResourceDepth <= 0) {
            throw new _Error("Hydra source.tex cannot be modified directly in this sandboxed frame.");
          }
          lockSourceTexture(v);
          _ReflectApply(_WeakMapSet, sourceTexMap, [this, v]);
        },
      });
    }
    for (const [field, map, coerce] of [
      [
        "src",
        sourceSrcMap,
        (self: object, v: unknown) => {
          assertSafeHydraSourceSrc(v, "Hydra source.src");
          const dyn = (_ReflectApply(_WeakMapGet, sourceDynamicMap, [self]) as boolean | undefined) === true;
          assertHydraDynamicSourceBudget(self, v, dyn, "Hydra source.src");
          return v;
        },
      ],
      [
        "dynamic",
        sourceDynamicMap,
        (self: object, v: unknown) => {
          const nextDyn = Boolean(v);
          const curSrc = _ReflectApply(_WeakMapGet, sourceSrcMap, [self]);
          if (nextDyn && (_ReflectApply(_WeakSetHas, sourceHasMipmapSet, [self]) as boolean)) {
            throw new _RangeError("Hydra source.dynamic cannot enable dynamic uploads on a mipmap texture.");
          }
          assertHydraDynamicSourceBudget(self, curSrc, nextDyn, "Hydra source.dynamic");
          _ReflectApply(_WeakSetAdd, sourceDynamicExplicitSet, [self]);
          return nextDyn;
        },
      ],
    ] as const) {
      const d = _ObjectGetOwnPropertyDescriptor(srcObj, field);
      if (!d || d.configurable !== false) {
        _ObjectDefineProperty(srcObj, field, {
          configurable: false,
          enumerable: true,
          get(this: object) {
            return _ReflectApply(_WeakMapGet, map, [this]);
          },
          set(this: object, v: unknown) {
            _ReflectApply(_WeakMapSet, map, [this, coerce(this, v)]);
          },
        });
      }
    }
  }

  // Guard o0..o3.draw behind a private WeakMap slot controlled solely by Output.prototype.render,
  // and gate Output.prototype.render behind GlslSource.prototype.out + pre-render pass validation
  // so untrusted sketches cannot freeze/hijack `o0.draw`, call `o0.render(rawGlsl)` directly, or
  // persist malicious getters on `o0.{fbos,attributes,uniforms,vert,pingPongIndex}`.
  const o0Obj = synth.o0 as object | undefined;
  const outputProto = o0Obj && typeof o0Obj === "object" ? (_ObjectGetPrototypeOf(o0Obj) as object | null) : null;
  const validSources = new _WeakSet<object>();
  for (let i = 0; i < 4; i++) {
    const srcObj = synth[`s${i}`];
    if (srcObj && typeof srcObj === "object") _ReflectApply(_WeakSetAdd, validSources, [srcObj]);
  }
  const outputDrawFns = new _WeakMap<object, (props?: unknown) => unknown>();
  const outputPingPong = new _WeakMap<object, 0 | 1>();
  const outputDefaultUniformValues = new _WeakMap<object, Set<unknown>>();
  const trustedDynamicUniformSnapshots = new _WeakMap<object, { type: unknown; data: unknown }>();
  const lockTrustedDefaultUniformValue = (val: unknown): unknown => {
    if (typeof val === "function") {
      sealPersistentFn(val);
      return val;
    }
    if (val && typeof val === "object") {
      const rec = val as Record<string, unknown>;
      const proto = _ObjectGetPrototypeOf(val);
      if (proto && proto !== Object.prototype) {
        sealObjectFunctions(proto);
        try {
          _ObjectFreeze(proto);
        } catch {
          /* ignore */
        }
      }
      sealObjectFunctions(val);
      try {
        _ObjectFreeze(val);
      } catch {
        /* ignore */
      }
      _ReflectApply(_WeakMapSet, trustedDynamicUniformSnapshots, [val, { type: rec.type, data: rec.data }]);
    }
    return val;
  };
  const isIntactTrustedDefaultUniform = (val: unknown): boolean => {
    if (!val || typeof val !== "object") return true;
    if (!_ObjectIsFrozen(val)) return false;
    const snap = _ReflectApply(_WeakMapGet, trustedDynamicUniformSnapshots, [val]) as
      | { type: unknown; data: unknown }
      | undefined;
    if (!snap) return false;
    const rec = val as Record<string, unknown>;
    return rec.type === snap.type && rec.data === snap.data;
  };
  const outputFbosMap = new _WeakMap<object, unknown>();
  const outputPositionBufferMap = new _WeakMap<object, unknown>();
  const outputAttributesMap = new _WeakMap<object, unknown>();
  let allowedOutputTarget: object | null = null;
  let activeRenderTarget: object | null = null;
  let inReglCompile = false;
  let pendingCompiledDraw: unknown = null;
  for (let i = 0; i < 4; i++) {
    const outObj = synth[`o${i}`] as Record<string, unknown> | undefined;
    if (!outObj || typeof outObj !== "object") continue;
    _ReflectApply(_WeakSetAdd, validOutputs, [outObj]);
    const initialDraw = typeof outObj.draw === "function" ? (outObj.draw as (props?: unknown) => unknown) : () => {};
    _ReflectApply(_WeakMapSet, outputDrawFns, [outObj, initialDraw]);
    _ReflectApply(_WeakMapSet, outputPingPong, [outObj, outObj.pingPongIndex ? 1 : 0]);
    const allowedUniformObjs = new _Set<unknown>();
    if (outObj.uniforms && typeof outObj.uniforms === "object") {
      for (const uk of _ObjectKeys(outObj.uniforms as Record<string, unknown>)) {
        const uVal = lockTrustedDefaultUniformValue((outObj.uniforms as Record<string, unknown>)[uk]);
        _ReflectApply(_SetAdd, allowedUniformObjs, [uVal]);
      }
    }
    _ReflectApply(_WeakMapSet, outputDefaultUniformValues, [outObj, allowedUniformObjs]);
    const drawDesc = _ObjectGetOwnPropertyDescriptor(outObj, "draw");
    if (!drawDesc || drawDesc.configurable !== false) {
      _ObjectDefineProperty(outObj, "draw", {
        configurable: false,
        enumerable: true,
        get(this: object) {
          if (hostOutputResourceDepth <= 0) return undefined;
          return _ReflectApply(_WeakMapGet, outputDrawFns, [this]);
        },
        set(this: object, fn: unknown) {
          if (
            activeRenderTarget !== this ||
            inReglCompile ||
            (pendingCompiledDraw !== null && fn !== pendingCompiledDraw)
          ) {
            throw new _Error("Hydra output.draw cannot be modified directly in this sandboxed frame.");
          }
          if (typeof fn === "function") {
            pendingCompiledDraw = null;
            _ReflectApply(_WeakMapSet, outputDrawFns, [this, fn as (props?: unknown) => unknown]);
          }
        },
      });
    }
    // Gate oN.regl so untrusted sketches cannot call o0.regl({ frag, vert, uniforms }) directly
    // outside Output.prototype.render, and bracket regl compilation with `inReglCompile` so hostile
    // uniform Proxies cannot hijack o0.draw mid-compile.
    const outOrigRegl =
      typeof outObj.regl === "function" ? (outObj.regl as (...args: unknown[]) => unknown) : capturedReglFn;
    if (outOrigRegl) {
      const reglDesc = _ObjectGetOwnPropertyDescriptor(outObj, "regl");
      if (!reglDesc || reglDesc.configurable !== false) {
        const gatedOutRegl = function gatedOutputRegl(this: unknown, ...args: unknown[]) {
          if (activeRenderTarget !== outObj) {
            throw new _Error("Hydra output.regl() cannot be called directly in this sandboxed frame.");
          }
          const prevCompile = inReglCompile;
          inReglCompile = true;
          try {
            const compiled = _ReflectApply(outOrigRegl, outOrigRegl, args);
            pendingCompiledDraw = compiled;
            return compiled;
          } finally {
            inReglCompile = prevCompile;
          }
        };
        _ObjectFreeze(gatedOutRegl);
        _ObjectDefineProperty(outObj, "regl", {
          value: gatedOutRegl,
          writable: false,
          configurable: false,
          enumerable: reglDesc?.enumerable ?? true,
        });
      }
    }
    const ppDesc = _ObjectGetOwnPropertyDescriptor(outObj, "pingPongIndex");
    if (!ppDesc || ppDesc.configurable !== false) {
      _ObjectDefineProperty(outObj, "pingPongIndex", {
        configurable: false,
        enumerable: true,
        get(this: object) {
          return _ReflectApply(_WeakMapGet, outputPingPong, [this]) ?? 0;
        },
        set(this: object, v: unknown) {
          _ReflectApply(_WeakMapSet, outputPingPong, [this, v ? 1 : 0]);
        },
      });
    }
    if (outObj.fbos && typeof outObj.fbos === "object") {
      if (_isArray(outObj.fbos)) {
        for (let fi = 0; fi < outObj.fbos.length; fi++) {
          const fbo = outObj.fbos[fi] as { color?: unknown; _framebuffer?: unknown } | null | undefined;
          if (fbo && (typeof fbo === "object" || typeof fbo === "function")) {
            lockDisabledMethod(fbo as object, "destroy");
            lockDisabledMethod(fbo as object, "use");
            lockExistingMethod(fbo as object, "_framebuffer");
            if (_isArray(fbo.color)) {
              for (let ci = 0; ci < fbo.color.length; ci++) {
                const tex = fbo.color[ci];
                if (tex && (typeof tex === "object" || typeof tex === "function")) {
                  lockDisabledMethod(tex as object, "destroy");
                  lockDisabledMethod(tex as object, "subimage");
                  lockExistingMethod(tex as object, "_texture");
                }
              }
              _ObjectFreeze(fbo.color);
            }
          }
        }
      }
      _ObjectFreeze(outObj.fbos);
      _ReflectApply(_WeakMapSet, outputFbosMap, [outObj, outObj.fbos]);
    }
    if (outObj.positionBuffer && (typeof outObj.positionBuffer === "object" || typeof outObj.positionBuffer === "function")) {
      lockDisabledMethod(outObj.positionBuffer as object, "destroy");
      lockDisabledMethod(outObj.positionBuffer as object, "subdata");
      lockExistingMethod(outObj.positionBuffer as object, "_buffer");
      _ReflectApply(_WeakMapSet, outputPositionBufferMap, [outObj, outObj.positionBuffer]);
    }
    if (outObj.attributes && typeof outObj.attributes === "object") {
      _ObjectFreeze(outObj.attributes);
      _ReflectApply(_WeakMapSet, outputAttributesMap, [outObj, outObj.attributes]);
    }
    // Hide callable regl FBO/buffer/texture handles and attributes behind host-gated getters so
    // untrusted sketches cannot invoke `o0.positionBuffer(0)`, `o0.fbos[0](1, 1)`, `o0.fbos[0].color[0](...)`,
    // or mutate internal `_buffer`/`_framebuffer`/`_texture` handles across sketch resets.
    for (const [prop, map] of [
      ["fbos", outputFbosMap],
      ["positionBuffer", outputPositionBufferMap],
      ["attributes", outputAttributesMap],
    ] as const) {
      const desc = _ObjectGetOwnPropertyDescriptor(outObj, prop);
      if (!desc || desc.configurable !== false) {
        _ObjectDefineProperty(outObj, prop, {
          configurable: false,
          enumerable: desc?.enumerable ?? true,
          get(this: object) {
            if (hostOutputResourceDepth <= 0) return undefined;
            return _ReflectApply(_WeakMapGet, map, [this]);
          },
        });
      }
    }
    if (outObj.uniforms && typeof outObj.uniforms === "object") _ObjectFreeze(outObj.uniforms);
    for (const prop of ["uniforms", "vert", "precision", "regl"]) {
      lockExistingMethod(outObj, prop);
    }
  }
  const genDefaultUniformValues = new _Set<unknown>();
  const rawGenForUniforms = hydra.generator as { defaultUniforms?: unknown } | undefined;
  if (rawGenForUniforms?.defaultUniforms && typeof rawGenForUniforms.defaultUniforms === "object") {
    for (const uk of _ObjectKeys(rawGenForUniforms.defaultUniforms as Record<string, unknown>)) {
      const uVal = lockTrustedDefaultUniformValue((rawGenForUniforms.defaultUniforms as Record<string, unknown>)[uk]);
      _ReflectApply(_SetAdd, genDefaultUniformValues, [uVal]);
    }
  }
  const sanitizeUniformValue = (val: unknown, allowedDefaults: Set<unknown> | undefined): unknown => {
    if (typeof val === "number" || typeof val === "boolean") return val;
    if (
      (allowedDefaults && (_ReflectApply(_SetHas, allowedDefaults, [val]) as boolean)) ||
      (_ReflectApply(_SetHas, genDefaultUniformValues, [val]) as boolean)
    ) {
      if (!isIntactTrustedDefaultUniform(val)) {
        throw new _TypeError("Hydra default uniform descriptor is tampered or unfrozen.");
      }
      return val;
    }
    if (typeof val === "function") {
      // Wrap user/hydra dynamic uniform callbacks in a plain host function with no `_reglType`
      // own property so regl's introspection cannot trigger untrusted getters during compilation.
      // Note: Hydra's built-in `() => x.getTexture()` thunks run inside Output.prototype.tick
      // and need `hostOutputResourceDepth`, whereas user-supplied function args are wrapped
      // with `wrapUntrustedCallback` inside `snapshotSafeHydraGraph` before reaching Hydra.
      const origFn = val as (...a: unknown[]) => unknown;
      return function (...uArgs: unknown[]) {
        return _ReflectApply(origFn, undefined, uArgs);
      };
    }
    if (_isArray(val) || _isArrayBufferView(val)) {
      const len = (val as ArrayLike<unknown>).length;
      if (typeof len !== "number" || len < 0 || len > MAX_HYDRA_UNIFORM_ARRAY_LEN || len % 1 !== 0) {
        throw new _RangeError(`Hydra uniform array exceeds maximum ${MAX_HYDRA_UNIFORM_ARRAY_LEN} elements.`);
      }
      const copy: number[] = [];
      for (let i = 0; i < len; i++) {
        copy[i] = _Number((val as ArrayLike<unknown>)[i]);
      }
      return copy;
    }
    throw new _TypeError("Hydra output.render() uniform value is not allowed in this sandboxed frame.");
  };
  const registeredCustomFns = new _Set<string>();
  const customFnCallCounts = new _Map<string, Map<string, number>>();
  const customFnBaseCost = new _Map<string, number>();
  const customFnExpandedCost = new _Map<string, number>();

  let wrappedOutRender: ((this: object, passes: unknown) => unknown) | null = null;
  if (outputProto && outputProto !== Object.prototype) {
    lockDisabledMethod(outputProto, "init");
    const renderDesc = _ObjectGetOwnPropertyDescriptor(outputProto, "render");
    if (renderDesc && typeof renderDesc.value === "function" && renderDesc.configurable !== false) {
      const origOutRender = renderDesc.value as (this: object, passes: unknown) => unknown;
      wrappedOutRender = function render(this: object, passes: unknown) {
        if (!inHostResetSketch && isSketchActive && !isSketchActive()) {
          throw new _Error("Hydra output.render() is disabled while no Hydra sketch is active.");
        }
        if (!inHostResetSketch && tickFrameDepth > 0) {
          recordFrameViolation(new _RangeError("Hydra output.render() cannot be called inside per-frame render callbacks."));
        }
        if (allowedOutputTarget !== this) {
          recordFrameViolation(new _Error("Hydra output.render() cannot be called directly in this sandboxed frame."));
        }
        // Single-use gate: consume immediately so getters or uniform callbacks cannot re-enter render().
        allowedOutputTarget = null;
        if (!_isArray(passes) || passes.length === 0 || passes.length > 16) {
          throw new _TypeError("Hydra output.render() expects a non-empty passes array.");
        }
        const allowedDefaults = _ReflectApply(_WeakMapGet, outputDefaultUniformValues, [this]) as
          | Set<unknown>
          | undefined;
        const cleanPasses: Array<{ frag: string; uniforms: Record<string, unknown> }> = [];
        for (let pi = 0; pi < passes.length; pi++) {
          const rawPass = passes[pi];
          if (!rawPass || typeof rawPass !== "object" || _isArray(rawPass)) {
            throw new _TypeError("Hydra output.render() pass must be an object.");
          }
          const passRec = rawPass as Record<string, unknown>;
          const passCalls = new _Map<string, number>();
          const frag = assertSafeHydraGlsl(
            passRec.frag,
            "Hydra output.render() shader",
            MAX_HYDRA_RENDER_GLSL_CHARS,
            { allowLoops: true, requireBalancedBody: true, callCounts: passCalls },
          );
          // Bound aggregate per-pixel GPU cost directly from emitted `frag` function bodies
          // AND across `passCalls` so stale redefined custom functions or unpriced built-ins
          // cannot fan out millions of heavy operations per pixel per frame.
          assertSafeRenderFragCost(frag);
          let totalRenderCost = 0;
          const pIter = _ReflectApply(_MapEntries, passCalls, []) as IterableIterator<[string, number]>;
          for (;;) {
            const pStep = _ReflectApply(_MapIterNext, pIter, []) as IteratorResult<[string, number]>;
            if (pStep.done) break;
            const [callee, mult] = pStep.value;
            const unitCost = _ReflectApply(_MapHas, customFnExpandedCost, [callee])
              ? (_ReflectApply(_MapGet, customFnExpandedCost, [callee]) as number)
              : getBuiltinGlslCallCost(callee);
            if (unitCost > 0) {
              totalRenderCost += mult * unitCost;
              if (totalRenderCost > MAX_HYDRA_RENDER_SHADER_COST) {
                throw new _RangeError(
                  `Hydra output.render() shader complexity exceeds per-pixel safety limit (${MAX_HYDRA_RENDER_SHADER_COST}).`,
                );
              }
            }
          }
          const cleanUniforms: Record<string, unknown> = {};
          const rawUniforms = passRec.uniforms;
          if (rawUniforms !== undefined && rawUniforms !== null) {
            if (typeof rawUniforms !== "object" || _isArray(rawUniforms)) {
              throw new _TypeError("Hydra output.render() uniforms must be an object.");
            }
            const uKeys = _ObjectKeys(rawUniforms as Record<string, unknown>);
            if (uKeys.length > MAX_HYDRA_RENDER_UNIFORMS) {
              throw new _RangeError(
                `Hydra output.render() uniforms exceeds maximum ${MAX_HYDRA_RENDER_UNIFORMS} entries.`,
              );
            }
            for (let ui = 0; ui < uKeys.length; ui++) {
              const k = uKeys[ui];
              if (_ReflectApply(_SetHas, UNSAFE_HYDRA_KEYS, [k]) as boolean) continue;
              cleanUniforms[k] = sanitizeUniformValue(
                (rawUniforms as Record<string, unknown>)[k],
                allowedDefaults,
              );
            }
          }
          cleanPasses[cleanPasses.length] = { frag, uniforms: cleanUniforms };
        }
        const prev = activeRenderTarget;
        const prevPending = pendingCompiledDraw;
        activeRenderTarget = this;
        pendingCompiledDraw = null;
        hostOutputResourceDepth++;
        try {
          return _ReflectApply(origOutRender, this, [cleanPasses]);
        } finally {
          hostOutputResourceDepth--;
          activeRenderTarget = prev;
          pendingCompiledDraw = prevPending;
        }
      };
      _ObjectDefineProperty(outputProto, "render", {
        configurable: false,
        writable: false,
        enumerable: renderDesc.enumerable ?? false,
        value: wrappedOutRender,
      });
    }
    const tickDesc = _ObjectGetOwnPropertyDescriptor(outputProto, "tick");
    if (tickDesc && typeof tickDesc.value === "function" && tickDesc.configurable !== false) {
      _ObjectDefineProperty(outputProto, "tick", {
        configurable: false,
        writable: false,
        enumerable: tickDesc.enumerable ?? false,
        value(this: object, props: unknown) {
          if (!this || typeof this !== "object" || !_ReflectApply(_WeakSetHas, validOutputs, [this])) {
            throw new _TypeError("Invalid Hydra output receiver.");
          }
          if (hostOutputResourceDepth <= 0) {
            recordFrameViolation(new _Error("Hydra output.tick() cannot be called directly in this sandboxed frame."));
          }
          const fn = _ReflectApply(_WeakMapGet, outputDrawFns, [this]) as ((p: unknown) => unknown) | undefined;
          if (typeof fn !== "function") return undefined;
          // Snapshot untrusted `props` with `hostOutputResourceDepth === 0` so attacker-defined
          // getters (`{ get time() { ... } }`) cannot read `o0.fbos`, `o0.positionBuffer`, `s0.tex`,
          // or call `s0.regl.texture()` while host output resources are unlocked.
          let safeProps: Record<string, unknown> | undefined;
          if (props !== undefined) {
            const savedDepth = hostOutputResourceDepth;
            hostOutputResourceDepth = 0;
            try {
              const p = props && typeof props === "object" ? (props as Record<string, unknown>) : null;
              safeProps = _ObjectCreate(null) as Record<string, unknown>;
              if (p) {
                if ("time" in p) safeProps.time = _Number(p.time);
                if ("bpm" in p) safeProps.bpm = _Number(p.bpm);
                if ("mouse" in p && p.mouse && typeof p.mouse === "object") {
                  const m = p.mouse as Record<string, unknown>;
                  safeProps.mouse = { x: _Number(m.x), y: _Number(m.y) };
                }
                if ("resolution" in p && p.resolution && typeof p.resolution === "object") {
                  const r = p.resolution as Record<number, unknown>;
                  safeProps.resolution = [_Number(r[0]), _Number(r[1])];
                }
              }
            } finally {
              hostOutputResourceDepth = savedDepth;
            }
          }
          hostOutputResourceDepth++;
          try {
            return _ReflectApply(fn, this, safeProps !== undefined ? [safeProps] : []);
          } finally {
            hostOutputResourceDepth--;
          }
        },
      });
    }
    const resizeDesc = _ObjectGetOwnPropertyDescriptor(outputProto, "resize");
    if (resizeDesc && typeof resizeDesc.value === "function" && resizeDesc.configurable !== false) {
      const origOutResize = resizeDesc.value as (this: object, ...a: unknown[]) => unknown;
      _ObjectDefineProperty(outputProto, "resize", {
        configurable: false,
        writable: false,
        enumerable: resizeDesc.enumerable ?? false,
        value(this: object, ...args: unknown[]) {
          if (!this || typeof this !== "object" || !_ReflectApply(_WeakSetHas, validOutputs, [this])) {
            throw new _TypeError("Invalid Hydra output receiver.");
          }
          assertResizeAllowed("Hydra output.resize()");
          // Coerce width/height BEFORE elevating `hostOutputResourceDepth` so hostile valueOf()
          // arguments cannot run while `o0.fbos` / `o0.positionBuffer` / `s0.tex` are accessible.
          const savedDepth = hostOutputResourceDepth;
          hostOutputResourceDepth = 0;
          let coercedArgs: unknown[];
          try {
            coercedArgs = args.length === 0 ? [] : args.length === 1 ? [_Number(args[0])] : [_Number(args[0]), _Number(args[1])];
          } finally {
            hostOutputResourceDepth = savedDepth;
          }
          assertResizeAllowed("Hydra output.resize()");
          if (inHostResizeDepth <= 0 && !inHostResetSketch) {
            sketchResizeCalls++;
          }
          hostOutputResourceDepth++;
          try {
            return _ReflectApply(origOutResize, this, coercedArgs);
          } finally {
            hostOutputResourceDepth--;
          }
        },
      });
    }
    for (const getterMethod of ["getCurrent", "getTexture"] as const) {
      const gDesc = _ObjectGetOwnPropertyDescriptor(outputProto, getterMethod);
      if (gDesc && typeof gDesc.value === "function" && gDesc.configurable !== false) {
        const origGetter = gDesc.value as (this: object) => unknown;
        _ObjectDefineProperty(outputProto, getterMethod, {
          configurable: false,
          writable: false,
          enumerable: gDesc.enumerable ?? false,
          value(this: object) {
            if (hostOutputResourceDepth <= 0) {
              throw new _Error(`Hydra output.${getterMethod}() cannot be called directly in this sandboxed frame.`);
            }
            return _ReflectApply(origGetter, this, []);
          },
        });
      }
    }
  }
  for (let i = 0; i < 4; i++) {
    const outObj = synth[`o${i}`] as object | undefined;
    if (!outObj || typeof outObj !== "object") continue;
    const ownResizeDesc = _ObjectGetOwnPropertyDescriptor(outObj, "resize");
    if (ownResizeDesc && typeof ownResizeDesc.value === "function" && ownResizeDesc.configurable !== false) {
      const origOwnResize = ownResizeDesc.value as (this: object, ...a: unknown[]) => unknown;
      _ObjectDefineProperty(outObj, "resize", {
        configurable: false,
        writable: false,
        enumerable: ownResizeDesc.enumerable ?? false,
        value(this: object, ...args: unknown[]) {
          if (!this || typeof this !== "object" || !_ReflectApply(_WeakSetHas, validOutputs, [this])) {
            throw new _TypeError("Invalid Hydra output receiver.");
          }
          assertResizeAllowed("Hydra output.resize()");
          const savedDepth = hostOutputResourceDepth;
          hostOutputResourceDepth = 0;
          let coercedArgs: unknown[];
          try {
            coercedArgs = args.length === 0 ? [] : args.length === 1 ? [_Number(args[0])] : [_Number(args[0]), _Number(args[1])];
          } finally {
            hostOutputResourceDepth = savedDepth;
          }
          assertResizeAllowed("Hydra output.resize()");
          if (inHostResizeDepth <= 0 && !inHostResetSketch) {
            sketchResizeCalls++;
          }
          hostOutputResourceDepth++;
          try {
            return _ReflectApply(origOwnResize, this, coercedArgs);
          } finally {
            hostOutputResourceDepth--;
          }
        },
      });
    } else {
      lockOwnOrInheritedMethod(outObj, outputProto, "resize");
    }
  }
  for (const method of ["tick", "render", "getCurrent", "getTexture", "resize"]) {
    if (outputProto && outputProto !== Object.prototype) lockOwnOrInheritedMethod(outputProto, null, method);
    for (let i = 0; i < 4; i++) {
      lockOwnOrInheritedMethod(synth[`o${i}`] as object | undefined, outputProto, method);
    }
  }
  for (let i = 0; i < 4; i++) {
    lockDisabledMethod(synth[`o${i}`] as object | undefined, "init");
    lockExistingMethod(synth[`o${i}`] as object | undefined, "regl");
  }

  // Wrap and lock GlslSource.prototype.out (and sourceClass.prototype.out) so Output.prototype.render
  // is armed solely during legitimate `.out()` compilation/dispatch.
  const generatorRec = hydra.generator as (Record<string, unknown> & { sourceClass?: { prototype?: object } }) | undefined;
  const initialSourceClass =
    typeof generatorRec?.sourceClass === "function"
      ? (generatorRec.sourceClass as unknown as new (...args: unknown[]) => object)
      : null;
  let activeSourceClass: (new (...args: unknown[]) => object) | null = initialSourceClass;
  let activeSourceClassProto: object | null = initialSourceClass?.prototype ?? generatorRec?.sourceClass?.prototype ?? null;
  const glslSourceProto = activeSourceClassProto ? (_ObjectGetPrototypeOf(activeSourceClassProto) as object | null) : null;
  const glslSourceCtor =
    glslSourceProto && typeof (glslSourceProto as { constructor?: unknown }).constructor === "function"
      ? ((glslSourceProto as { constructor: new (...args: unknown[]) => object }).constructor)
      : null;
  const trustedTransforms = new _WeakSet<object>();
  const activeCustomTransforms = new _Map<string, object>();
  let hasTrustedTransformRegistry = false;
  let currentFunctionsSlot: unknown[] = [];
  if (generatorRec && typeof generatorRec === "object") {
    if (_isArray(generatorRec.currentFunctions)) {
      currentFunctionsSlot = generatorRec.currentFunctions as unknown[];
    }
    const cfDesc = _ObjectGetOwnPropertyDescriptor(generatorRec, "currentFunctions");
    if (!cfDesc || cfDesc.configurable !== false) {
      _ObjectDefineProperty(generatorRec, "currentFunctions", {
        configurable: false,
        enumerable: cfDesc?.enumerable ?? true,
        get() {
          return currentFunctionsSlot;
        },
        set(v: unknown) {
          currentFunctionsSlot = _isArray(v) ? (v as unknown[]) : [];
        },
      });
    }
  }
  // Deep-snapshot and validate a GlslSource's transform DAG BEFORE calling `origGlslFn` / `generateGlsl`
  // so hostile getters on `this.transforms`, `step.transform`, `step.userArgs`, or nested `GlslSource`
  // args cannot swap in forged/oversized transforms or an exponential DAG during compilation (TOCTOU).
  const snapshotSafeHydraGraph = (rootTransforms: unknown, compileReceivers?: Set<object>): unknown[] => {
    let visits = 0;
    const walk = (transforms: unknown, depth: number): unknown[] => {
      if (depth > MAX_HYDRA_GRAPH_DEPTH) {
        throw new _RangeError(`Hydra shader graph exceeds maximum nesting depth (${MAX_HYDRA_GRAPH_DEPTH}).`);
      }
      if (!_isArray(transforms)) {
        throw new _TypeError("Hydra GlslSource transforms must be an array.");
      }
      const len = transforms.length;
      if (len > MAX_HYDRA_TRANSFORMS) {
        throw new _RangeError(`Hydra .out() transforms must be an array up to ${MAX_HYDRA_TRANSFORMS} entries.`);
      }
      if (len > MAX_HYDRA_GRAPH_VISITS) {
        throw new _RangeError(`Hydra shader graph exceeds maximum ${MAX_HYDRA_GRAPH_VISITS} expanded nodes.`);
      }
      const clonedList: unknown[] = [];
      for (let ti = 0; ti < len; ti++) {
        if (++visits > MAX_HYDRA_GRAPH_VISITS) {
          throw new _RangeError(`Hydra shader graph exceeds maximum ${MAX_HYDRA_GRAPH_VISITS} expanded nodes.`);
        }
        const step = transforms[ti] as Record<string, unknown> | null | undefined;
        if (!step || typeof step !== "object") {
          clonedList[ti] = step;
          continue;
        }
        const stepTransform = step.transform;
        let safeTransform: unknown = stepTransform;
        if (stepTransform !== undefined && stepTransform !== null) {
          if (typeof stepTransform !== "object" || _isArray(stepTransform)) {
            throw new _TypeError("Hydra transform descriptor must be a valid registered transform object.");
          }
          if (hasTrustedTransformRegistry) {
            const trName = (stepTransform as Record<string, unknown>).name;
            const isTrusted =
              (_ReflectApply(_WeakSetHas, trustedTransforms, [stepTransform as object]) as boolean) ||
              (typeof trName === "string" &&
                _ReflectApply(_MapGet, activeCustomTransforms, [trName]) === (stepTransform as object));
            if (!isTrusted) {
              throw new _TypeError("Hydra transform descriptor must be registered via built-ins or setFunction().");
            }
          } else {
            const trRec = stepTransform as Record<string, unknown>;
            const trGlsl = trRec.glsl;
            if (typeof trGlsl === "string" && trGlsl.length > MAX_HYDRA_GLSL_CHARS) {
              throw new _RangeError(
                `Hydra .out() transform shader exceeds maximum ${MAX_HYDRA_GLSL_CHARS} characters.`,
              );
            }
              const rawInputs = trRec.inputs;
              let safeInputs: unknown[] | undefined;
              if (_isArray(rawInputs)) {
                const inputLen = rawInputs.length;
                if (inputLen > MAX_HYDRA_USER_ARGS) {
                  throw new _RangeError(`Hydra transform exceeds maximum ${MAX_HYDRA_USER_ARGS} inputs.`);
                }
                safeInputs = [];
                for (let ii = 0; ii < inputLen; ii++) {
                  const rawInput = rawInputs[ii];
                  if (!rawInput || typeof rawInput !== "object" || _isArray(rawInput)) {
                    throw new _TypeError("Hydra transform inputs must be descriptor objects.");
                  }
                  const inputRec = rawInput as Record<string, unknown>;
                  const inputName = inputRec.name;
                  const inputType = inputRec.type;
                  const inputDefault = inputRec.default;
                  if (
                    typeof inputName !== "string" ||
                    inputName.length > MAX_HYDRA_INPUT_DEFAULT_STR ||
                    !(_ReflectApply(_RegExpTest, SAFE_GLSL_IDENT_RE, [inputName]) as boolean) ||
                    (_ReflectApply(_SetHas, UNSAFE_HYDRA_KEYS, [inputName]) as boolean) ||
                    typeof inputType !== "string" ||
                    !(_ReflectApply(_SetHas, ALLOWED_HYDRA_INPUT_TYPES, [inputType]) as boolean) ||
                    (inputDefault !== undefined &&
                      typeof inputDefault !== "number" &&
                      typeof inputDefault !== "boolean")
                  ) {
                    throw new _TypeError("Hydra transform input descriptor has invalid fields.");
                  }
                  safeInputs[ii] = _ObjectFreeze({ name: inputName, type: inputType, default: inputDefault });
                }
                _ObjectFreeze(safeInputs);
              }
              safeTransform = _ObjectFreeze({
                name: trRec.name,
                type: trRec.type,
                glsl: trGlsl,
                inputs: safeInputs,
              });
          }
        }
        const trName =
          safeTransform && typeof safeTransform === "object"
            ? (safeTransform as { name?: unknown }).name
            : undefined;
        let safeStepName: unknown;
        if (trName !== undefined) {
          if (typeof trName !== "string" || !(_ReflectApply(_RegExpTest, SAFE_GLSL_IDENT_RE, [trName]) as boolean)) {
            throw new _TypeError("Hydra transform step name must be a valid GLSL identifier.");
          }
          safeStepName = trName;
        } else if (hasTrustedTransformRegistry) {
          throw new _TypeError("Hydra transform step name must be a valid GLSL identifier.");
        } else if (step.name !== undefined) {
          if (typeof step.name !== "string" || !(_ReflectApply(_RegExpTest, SAFE_GLSL_IDENT_RE, [step.name]) as boolean)) {
            throw new _TypeError("Hydra transform step name must be a valid GLSL identifier.");
          }
          safeStepName = step.name;
        }
        const clonedStep: Record<string, unknown> = {
          name: safeStepName,
          transform: safeTransform,
          defaultOutput: step.defaultOutput,
          defaultUniforms: generatorRec?.defaultUniforms ?? step.defaultUniforms,
          synth: hydra.generator ?? step.synth,
        };
        const uArgs = step.userArgs;
        if (uArgs !== undefined && uArgs !== null) {
          if (!_isArray(uArgs)) {
            throw new _TypeError("Hydra transform userArgs must be an array.");
          }
          const argLen = uArgs.length;
          if (argLen > MAX_HYDRA_USER_ARGS) {
            throw new _RangeError(`Hydra transform exceeds maximum ${MAX_HYDRA_USER_ARGS} arguments.`);
          }
          const clonedArgs: unknown[] = [];
          for (let ai = 0; ai < argLen; ai++) {
            const arg = uArgs[ai];
            if (arg && typeof arg === "object") {
              const nestedTransforms = (arg as { transforms?: unknown }).transforms;
              if (nestedTransforms !== undefined && nestedTransforms !== null) {
                const snapNested = walk(nestedTransforms, depth + 1);
                const nestedClone = _ObjectCreate(activeSourceClassProto ?? glslSourceProto ?? Object.prototype) as Record<string, unknown>;
                const defineCloneField = (key: string, val: unknown) => {
                  _ObjectDefineProperty(nestedClone, key, {
                    value: val,
                    writable: false,
                    configurable: false,
                    enumerable: true,
                  });
                };
                defineCloneField("transforms", snapNested);
                defineCloneField("type", (arg as { type?: unknown }).type);
                defineCloneField("defaultOutput", (arg as { defaultOutput?: unknown }).defaultOutput);
                defineCloneField(
                  "defaultUniforms",
                  generatorRec?.defaultUniforms ?? (arg as { defaultUniforms?: unknown }).defaultUniforms,
                );
                defineCloneField("synth", hydra.generator ?? (arg as { synth?: unknown }).synth);
                _ObjectPreventExtensions(nestedClone);
                if (compileReceivers) {
                  _ReflectApply(_SetAdd, compileReceivers, [nestedClone]);
                }
                clonedArgs[ai] = nestedClone;
                continue;
              }
              if (_ReflectApply(_WeakSetHas, validOutputs, [arg]) || _ReflectApply(_WeakSetHas, validSources, [arg])) {
                clonedArgs[ai] = arg;
                continue;
              }
              if (_isArray(arg)) {
                if (arg.length > MAX_HYDRA_GRAPH_VISITS) {
                  throw new _RangeError(`Hydra array argument exceeds maximum length (${MAX_HYDRA_GRAPH_VISITS}).`);
                }
                const arrCopy: unknown[] = [];
                for (let k = 0; k < arg.length; k++) {
                  const item = arg[k];
                  if (typeof item === "number" && _isFinite(item)) {
                    arrCopy[k] = item;
                  } else if (typeof item === "boolean") {
                    arrCopy[k] = item ? 1 : 0;
                  } else {
                    arrCopy[k] = 0;
                  }
                }
                // Preserve Hydra array-utils sequencing metadata (fast/smooth/offset/ease) without passing Proxies/getters.
                for (const metaKey of ["_speed", "_smooth", "_offset", "_ease"] as const) {
                  if (_ObjectHasOwn(arg, metaKey)) {
                    const mv = (arg as unknown as Record<string, unknown>)[metaKey];
                    if (typeof mv === "function") {
                      (arrCopy as unknown as Record<string, unknown>)[metaKey] = wrapUntrustedCallback(
                        mv as (...a: unknown[]) => unknown,
                      );
                    } else if (typeof mv === "number" || typeof mv === "boolean" || (metaKey === "_ease" && typeof mv === "string")) {
                      (arrCopy as unknown as Record<string, unknown>)[metaKey] = mv;
                    }
                  }
                }
                clonedArgs[ai] = arrCopy;
                continue;
              }
              throw new _TypeError(
                "Hydra transform object arguments must be a GlslSource, array, or valid Hydra source/output (s0-s3, o0-o3).",
              );
            }
            if (typeof arg === "function") {
              clonedArgs[ai] = wrapUntrustedCallback(arg as (...a: unknown[]) => unknown);
              continue;
            }
            if (typeof arg === "string") {
              throw new _TypeError("Hydra transform arguments cannot be raw GLSL strings.");
            }
            if (typeof arg === "number" && !_isFinite(arg)) {
              clonedArgs[ai] = 0;
              continue;
            }
            if (arg !== undefined && typeof arg !== "number" && typeof arg !== "boolean") {
              throw new _TypeError("Hydra transform argument has unsupported type.");
            }
            clonedArgs[ai] = arg;
          }
          clonedStep.userArgs = clonedArgs;
        } else {
          clonedStep.userArgs = uArgs;
        }
        clonedList[ti] = clonedStep;
      }
      return clonedList;
    };
    return walk(rootTransforms, 0);
  };

  const origGlslOutDesc = glslSourceProto ? resolvePrototypeDataDescriptor(glslSourceProto, "out") : null;
  const origGlslOut =
    origGlslOutDesc && typeof origGlslOutDesc.value === "function"
      ? (origGlslOutDesc.value as (this: object, output?: unknown) => unknown)
      : null;
  const origGlslFnDesc = glslSourceProto ? resolvePrototypeDataDescriptor(glslSourceProto, "glsl") : null;
  const origGlslFn =
    origGlslFnDesc && typeof origGlslFnDesc.value === "function"
      ? (origGlslFnDesc.value as (this: object, output?: unknown) => unknown)
      : null;
  const origCompileFnDesc = glslSourceProto ? resolvePrototypeDataDescriptor(glslSourceProto, "compile") : null;
  const origCompileFn =
    origCompileFnDesc && typeof origCompileFnDesc.value === "function"
      ? (origCompileFnDesc.value as (this: object, ...args: unknown[]) => unknown)
      : null;
  // Gate `GlslSource.prototype.glsl` and `GlslSource.prototype.compile` so untrusted sketches
  // cannot bypass `guardedGlslOut`'s `snapshotSafeHydraGraph()`, compilation caps, trusted-transform
  // checks, or lifecycle gates by calling `.glsl()` or `.compile()` directly.
  let inHostGlslCompile = 0;
  let activeHostCompileReceivers: Set<object> | null = null;
  const isAllowedHostCompileReceiver = (receiver: unknown): boolean =>
    inHostGlslCompile > 0 &&
    activeHostCompileReceivers !== null &&
    receiver !== null &&
    typeof receiver === "object" &&
    Boolean(_ReflectApply(_SetHas, activeHostCompileReceivers, [receiver]));
  const clearGeneratorCurrentFunctions = (receiver: object): void => {
    if (generatorRec && typeof generatorRec === "object") {
      currentFunctionsSlot = [];
      try {
        generatorRec.currentFunctions = [];
      } catch {
        /* ignore */
      }
    } else {
      const synthRef = (receiver as { synth?: { currentFunctions?: unknown[] } }).synth;
      if (synthRef && typeof synthRef === "object") synthRef.currentFunctions = [];
    }
  };
  const guardedGlslFn = origGlslFn
    ? function glsl(this: object, ...args: unknown[]) {
        if (!isAllowedHostCompileReceiver(this)) {
          throw new _TypeError("Hydra GlslSource.glsl() cannot be called directly in this sandboxed frame.");
        }
        return _ReflectApply(origGlslFn, this, args);
      }
    : null;
  const guardedCompileFn = origCompileFn
    ? function compile(this: object, ...args: unknown[]) {
        if (!isAllowedHostCompileReceiver(this)) {
          throw new _TypeError("Hydra GlslSource.compile() cannot be called directly in this sandboxed frame.");
        }
        return _ReflectApply(origCompileFn, this, args);
      }
    : null;
  const guardedGlslOut = origGlslOut
    ? function out(this: object, output?: unknown) {
        if (!inHostResetSketch) {
          if (isSketchActive && !isSketchActive()) {
            throw new _Error("Hydra .out() is disabled while no Hydra sketch is active.");
          }
          if (tickFrameDepth > 0) {
            recordFrameViolation(new _RangeError("Hydra .out() cannot be called inside per-frame render callbacks."));
          }
          if (sketchOutCompilations >= MAX_HYDRA_OUT_COMPILATIONS_PER_SKETCH) {
            throw new _RangeError(
              `Hydra sketch exceeded maximum ${MAX_HYDRA_OUT_COMPILATIONS_PER_SKETCH} .out() shader compilations.`,
            );
          }
          if (totalOutCompilations >= MAX_HYDRA_TOTAL_OUT_COMPILATIONS) {
            throw new _RangeError(
              `Hydra frame reached maximum ${MAX_HYDRA_TOTAL_OUT_COMPILATIONS} cumulative shader compilations; resetting visuals frame.`,
            );
          }
          sketchOutCompilations++;
          totalOutCompilations++;
        }
        const target =
          arguments.length > 0 && output !== undefined
            ? output
            : (this as { defaultOutput?: unknown }).defaultOutput;
        if (!target || typeof target !== "object" || !_ReflectApply(_WeakSetHas, validOutputs, [target])) {
          throw new _TypeError("Hydra .out() target must be a valid Hydra output (o0-o3).");
        }
        const proto = _ObjectGetPrototypeOf(this);
        const validReceiver =
          (activeSourceClassProto !== null && proto === activeSourceClassProto) ||
          (glslSourceProto !== null && proto === glslSourceProto);
        if (
          !validReceiver ||
          _ObjectHasOwn(this, "glsl") ||
          _ObjectHasOwn(this, "compile") ||
          _ObjectHasOwn(this, "out") ||
          _ObjectHasOwn(this, "addTransform")
        ) {
          throw new _TypeError("Hydra .out() must be invoked on a valid GlslSource instance.");
        }
        if (
          generatorRec &&
          generatorRec.defaultUniforms !== undefined &&
          (this as { defaultUniforms?: unknown }).defaultUniforms !== generatorRec.defaultUniforms
        ) {
          throw new _TypeError("Hydra GlslSource defaultUniforms cannot be replaced in this sandboxed frame.");
        }
        const rawTransforms = (this as { transforms?: unknown }).transforms;
        const compileReceivers = new _Set<object>();
        const safeTransforms =
          rawTransforms !== undefined ? snapshotSafeHydraGraph(rawTransforms, compileReceivers) : undefined;
        // Always build a getter-free snapshot so hostile getters on `this` (including a `transforms`
        // getter returning `undefined` on first read and forged transforms on second read) cannot
        // bypass `snapshotSafeHydraGraph()` inside `origGlslFn` or `origGlslOut`.
        const snap = _ObjectCreate(activeSourceClassProto ?? glslSourceProto ?? Object.prototype) as Record<string, unknown>;
        const defineSnapField = (key: string, val: unknown) => {
          _ObjectDefineProperty(snap, key, {
            value: val,
            writable: false,
            configurable: false,
            enumerable: true,
          });
        };
        defineSnapField("transforms", safeTransforms);
        defineSnapField("type", (this as { type?: unknown }).type);
        defineSnapField("defaultOutput", target);
        defineSnapField(
          "defaultUniforms",
          generatorRec?.defaultUniforms ?? (this as { defaultUniforms?: unknown }).defaultUniforms,
        );
        defineSnapField("synth", hydra.generator ?? (this as { synth?: unknown }).synth);
        _ObjectPreventExtensions(snap);
        _ReflectApply(_SetAdd, compileReceivers, [snap]);
        if (origGlslFn && wrappedOutRender) {
          // Compile passes on the getter-free snapshot BEFORE arming `allowedOutputTarget` so
          // hostile getters on `this` cannot swap in an exponential DAG (TOCTOU), inject unwrapped
          // callbacks, or call `o0.render(...)` directly during compilation.
          // Clear `currentFunctions` both before and after compilation (including on throw) so
          // pre-populated untrusted entries are never visible during compilation or left behind.
          clearGeneratorCurrentFunctions(this);
          const prevCompileReceivers = activeHostCompileReceivers;
          activeHostCompileReceivers = compileReceivers;
          inHostGlslCompile++;
          let passes: unknown;
          try {
            passes = _ReflectApply(origGlslFn, snap, [target]);
          } finally {
            inHostGlslCompile--;
            activeHostCompileReceivers = prevCompileReceivers;
            clearGeneratorCurrentFunctions(this);
          }
          if (_isArray(passes)) {
            const prevTarget = allowedOutputTarget;
            allowedOutputTarget = target;
            try {
              _ReflectApply(wrappedOutRender, target, [passes]);
            } finally {
              allowedOutputTarget = prevTarget;
            }
            return;
          }
        }
        clearGeneratorCurrentFunctions(this);
        const prevTarget = allowedOutputTarget;
        const prevCompileReceivers = activeHostCompileReceivers;
        allowedOutputTarget = target;
        activeHostCompileReceivers = compileReceivers;
        inHostGlslCompile++;
        try {
          return _ReflectApply(origGlslOut, snap, [target]);
        } finally {
          inHostGlslCompile--;
          activeHostCompileReceivers = prevCompileReceivers;
          allowedOutputTarget = prevTarget;
          clearGeneratorCurrentFunctions(this);
        }
      }
    : null;
  if (glslSourceProto && glslSourceProto !== Object.prototype) {
    if (guardedGlslOut) {
      const outDesc = _ObjectGetOwnPropertyDescriptor(glslSourceProto, "out");
      if (!outDesc || outDesc.configurable !== false) {
        _ObjectDefineProperty(glslSourceProto, "out", {
          configurable: false,
          writable: false,
          enumerable: outDesc?.enumerable ?? false,
          value: guardedGlslOut,
        });
      }
    }
    if (guardedGlslFn) {
      const glslDesc = _ObjectGetOwnPropertyDescriptor(glslSourceProto, "glsl");
      if (!glslDesc || glslDesc.configurable !== false) {
        _ObjectDefineProperty(glslSourceProto, "glsl", {
          configurable: false,
          writable: false,
          enumerable: glslDesc?.enumerable ?? false,
          value: guardedGlslFn,
        });
      }
    }
    if (guardedCompileFn) {
      const compileDesc = _ObjectGetOwnPropertyDescriptor(glslSourceProto, "compile");
      if (!compileDesc || compileDesc.configurable !== false) {
        _ObjectDefineProperty(glslSourceProto, "compile", {
          configurable: false,
          writable: false,
          enumerable: compileDesc?.enumerable ?? false,
          value: guardedCompileFn,
        });
      }
    }
  }

  // Lock `out`, `glsl`, `compile`, `addTransform`, and all existing built-in methods on BOTH
  // GlslSource.prototype and generator.sourceClass.prototype (`osc().constructor.prototype`)
  // as own non-configurable properties so untrusted sketches cannot shadow or replace them.
  if (glslSourceProto && glslSourceProto !== Object.prototype) {
    for (const method of ["out", "glsl", "compile", "addTransform"]) {
      lockOwnOrInheritedMethod(glslSourceProto, null, method);
      if (activeSourceClassProto && activeSourceClassProto !== Object.prototype) {
        lockOwnOrInheritedMethod(activeSourceClassProto, glslSourceProto, method);
      }
    }
    for (const key of _ObjectGetOwnPropertyNames(glslSourceProto)) {
      lockExistingMethod(glslSourceProto, key);
    }
    try {
      if (_ObjectIsExtensible(glslSourceProto)) _ObjectPreventExtensions(glslSourceProto);
    } catch {
      /* ignore non-extensible prototype */
    }
  }
  const initialSourceProtoKeys = new _Set<string>();
  const builtinSourceProtoDescs: Array<readonly [string, PropertyDescriptor]> = [];
  const dynamicSourceProtos = activeSourceClassProto ? new _Set<object>([activeSourceClassProto]) : undefined;
  if (activeSourceClassProto && activeSourceClassProto !== Object.prototype) {
    for (const key of _ObjectGetOwnPropertyNames(activeSourceClassProto)) {
      lockExistingMethod(activeSourceClassProto, key, dynamicSourceProtos);
      _ReflectApply(_SetAdd, initialSourceProtoKeys, [key]);
      if (key !== "constructor") {
        const d = _ObjectGetOwnPropertyDescriptor(activeSourceClassProto, key);
        if (d) builtinSourceProtoDescs[builtinSourceProtoDescs.length] = [key, d];
      }
    }
  }

  // Deep-freeze built-in transform descriptors and lock built-in entries on generator.glslTransforms,
  // generator.generators, generator.extendTransforms, and corresponding built-in generator bindings on synth.
  let activeGlslTransforms: Record<string, unknown> | null =
    generatorRec && typeof generatorRec.glslTransforms === "object" && generatorRec.glslTransforms !== null
      ? (generatorRec.glslTransforms as Record<string, unknown>)
      : null;
  let activeGenerators: Record<string, unknown> | null =
    generatorRec && typeof generatorRec.generators === "object" && generatorRec.generators !== null
      ? (generatorRec.generators as Record<string, unknown>)
      : null;
  const initialGlslTransformKeys = new _Set<string>();
  const builtinGlslTransformEntries: Array<readonly [string, unknown]> = [];
  if (activeGlslTransforms) {
    hasTrustedTransformRegistry = true;
    for (const key of _ObjectGetOwnPropertyNames(activeGlslTransforms)) {
      const trVal = activeGlslTransforms[key];
      deepFreezeTransform(trVal);
      if (trVal && typeof trVal === "object") {
        _ReflectApply(_WeakSetAdd, trustedTransforms, [trVal as object]);
      }
      lockExistingMethod(activeGlslTransforms, key);
      _ReflectApply(_SetAdd, initialGlslTransformKeys, [key]);
      builtinGlslTransformEntries[builtinGlslTransformEntries.length] = [key, trVal];
    }
  }
  const initialGeneratorKeys = new _Set<string>();
  const builtinGeneratorEntries: Array<readonly [string, unknown]> = [];
  if (activeGenerators) {
    for (const key of _ObjectGetOwnPropertyNames(activeGenerators)) {
      const gVal = activeGenerators[key];
      lockExistingMethod(activeGenerators, key);
      lockExistingMethod(synth, key);
      _ReflectApply(_SetAdd, initialGeneratorKeys, [key]);
      builtinGeneratorEntries[builtinGeneratorEntries.length] = [key, gVal];
    }
  }
  if (generatorRec && typeof generatorRec === "object") {
    if (generatorRec.extendTransforms && typeof generatorRec.extendTransforms === "object") {
      if (_isArray(generatorRec.extendTransforms)) {
        for (let i = 0; i < generatorRec.extendTransforms.length; i++) {
          const extTr = generatorRec.extendTransforms[i];
          deepFreezeTransform(extTr);
          if (extTr && typeof extTr === "object") {
            _ReflectApply(_WeakSetAdd, trustedTransforms, [extTr as object]);
          }
        }
      } else {
        deepFreezeTransform(generatorRec.extendTransforms);
        _ReflectApply(_WeakSetAdd, trustedTransforms, [generatorRec.extendTransforms as object]);
      }
      _ObjectFreeze(generatorRec.extendTransforms);
    }
    lockExistingMethod(generatorRec, "extendTransforms");
    // Back generator.{glslTransforms, generators, sourceClass} with private closure slots so
    // resetSketch() can abandon objects frozen or polluted with non-configurable setters by a
    // previous sketch and install fresh built-in-only registries for the next sketch.
    for (const [prop, getter] of [
      ["glslTransforms", () => activeGlslTransforms],
      ["generators", () => activeGenerators],
      ["sourceClass", () => activeSourceClass],
    ] as const) {
      if (prop === "glslTransforms" && !activeGlslTransforms) continue;
      if (prop === "generators" && !activeGenerators) continue;
      if (prop === "sourceClass" && !activeSourceClass) continue;
      const d = _ObjectGetOwnPropertyDescriptor(generatorRec, prop);
      if (!d || d.configurable !== false) {
        sealPersistentFn(getter);
        _ObjectDefineProperty(generatorRec, prop, {
          configurable: false,
          enumerable: d?.enumerable ?? true,
          get: getter,
        });
      }
    }
  }

  // Wrap synth.setFunction AND the underlying GeneratorFactory (`solid().synth`) so untrusted
  // sketches cannot bypass setFunction validation, overwrite built-in/reserved/inherited methods,
  // invoke `_addMethod`/`init` directly, or inject arbitrary GLSL.
  const assertSafeCustomCallGraph = (
    candidateName: string,
    candidateCalls: Map<string, number>,
    candidateBaseCost: number,
  ): Map<string, number> => {
    if (_ReflectApply(_MapHas, candidateCalls, [candidateName]) as boolean) {
      throw new _Error(`Hydra setFunction() glsl cannot recursively call itself (${candidateName}).`);
    }
    const memoWeight = new _Map<string, number>();
    const memoCost = new _Map<string, number>();
    const visiting = new _Set<string>();
    const hasCustomFn = (fnName: string): boolean =>
      fnName === candidateName || (_ReflectApply(_SetHas, registeredCustomFns, [fnName]) as boolean);
    const getCalls = (fnName: string): Map<string, number> | undefined =>
      fnName === candidateName
        ? candidateCalls
        : (_ReflectApply(_MapGet, customFnCallCounts, [fnName]) as Map<string, number> | undefined);
    const getBaseCost = (fnName: string): number =>
      fnName === candidateName
        ? candidateBaseCost
        : ((_ReflectApply(_MapGet, customFnBaseCost, [fnName]) as number | undefined) ?? 1);
    const evalMetrics = (fnName: string): { weight: number; cost: number } => {
      if (_ReflectApply(_SetHas, visiting, [fnName]) as boolean) {
        throw new _Error(`Hydra setFunction() glsl contains cyclic custom function calls involving "${fnName}".`);
      }
      const cachedWeight = _ReflectApply(_MapGet, memoWeight, [fnName]) as number | undefined;
      const cachedCost = _ReflectApply(_MapGet, memoCost, [fnName]) as number | undefined;
      if (cachedWeight !== undefined && cachedCost !== undefined) {
        return { weight: cachedWeight, cost: cachedCost };
      }
      _ReflectApply(_SetAdd, visiting, [fnName]);
      let weight = 1;
      let cost = getBaseCost(fnName);
      if (cost > MAX_HYDRA_CUSTOM_BUILTIN_COST) {
        _ReflectApply(_SetDelete, visiting, [fnName]);
        throw new _RangeError(
          `Hydra setFunction() GLSL operation cost exceeds limit (${MAX_HYDRA_CUSTOM_BUILTIN_COST}).`,
        );
      }
      const calls = getCalls(fnName);
      if (calls) {
        const iter = _ReflectApply(_MapEntries, calls, []) as IterableIterator<[string, number]>;
        for (;;) {
          const step = _ReflectApply(_MapIterNext, iter, []) as IteratorResult<[string, number]>;
          if (step.done) break;
          const [callee, mult] = step.value;
          if (hasCustomFn(callee)) {
            const sub = evalMetrics(callee);
            weight += mult * sub.weight;
            cost += mult * sub.cost;
          } else {
            const builtinCost = getBuiltinGlslCallCost(callee);
            cost += mult * builtinCost;
          }
          if (weight > MAX_HYDRA_CUSTOM_CALL_WEIGHT) {
            _ReflectApply(_SetDelete, visiting, [fnName]);
            throw new _RangeError(
              `Hydra setFunction() custom GLSL call-graph expansion exceeds limit (${MAX_HYDRA_CUSTOM_CALL_WEIGHT}).`,
            );
          }
          if (cost > MAX_HYDRA_CUSTOM_BUILTIN_COST) {
            _ReflectApply(_SetDelete, visiting, [fnName]);
            throw new _RangeError(
              `Hydra setFunction() GLSL operation cost exceeds limit (${MAX_HYDRA_CUSTOM_BUILTIN_COST}).`,
            );
          }
        }
      }
      _ReflectApply(_SetDelete, visiting, [fnName]);
      _ReflectApply(_MapSet, memoWeight, [fnName, weight]);
      _ReflectApply(_MapSet, memoCost, [fnName, cost]);
      return { weight, cost };
    };
    evalMetrics(candidateName);
    const regIter = _ReflectApply(_SetValues, registeredCustomFns, []) as IterableIterator<string>;
    for (;;) {
      const step = _ReflectApply(_SetIterNext, regIter, []) as IteratorResult<string>;
      if (step.done) break;
      evalMetrics(step.value);
    }
    return memoCost;
  };
  const origSetFunction = synth.setFunction;
  if (typeof origSetFunction === "function") {
    const genProto =
      generatorRec && typeof generatorRec === "object"
        ? (_ObjectGetPrototypeOf(generatorRec) as Record<string, unknown> | null)
        : null;
    // Capture the underlying GeneratorFactory.prototype.setFunction before locking generatorRec/genProto
    // so guardedSetFunction never recurses through a wrapped delegate.
    const origGenSetFunction =
      generatorRec && typeof generatorRec.setFunction === "function"
        ? (generatorRec.setFunction as (this: unknown, o: unknown) => unknown)
        : genProto && typeof genProto.setFunction === "function"
          ? (genProto.setFunction as (this: unknown, o: unknown) => unknown)
          : null;
    const reservedSynthKeys = new _Set<string>();
    collectProtoChainKeys(synth, reservedSynthKeys);
    collectProtoChainKeys(hydra, reservedSynthKeys);
    const reservedSourceProtoKeys = new _Set<string>();
    collectProtoChainKeys(activeSourceClassProto, reservedSourceProtoKeys);
    let pendingAddMethodName: string | null = null;
    let pendingChangeListenerName: string | null = null;
    let pendingChangeTransform: object | null = null;
    const assertNoPoisonedProperty = (
      target: object | null | undefined,
      key: string,
      expectedProto?: object | null,
    ): void => {
      if (!target || typeof target !== "object") return;
      if (expectedProto !== undefined) {
        const actualProto = _ObjectGetPrototypeOf(target);
        if (actualProto !== expectedProto && actualProto !== null) {
          throw new _Error(`Hydra setFunction() cannot register "${key}" onto a registry with a modified prototype.`);
        }
      }
      let cur: object | null = target;
      let depth = 0;
      while (cur && depth < 32) {
        const desc = _ObjectGetOwnPropertyDescriptor(cur, key);
        if (desc) {
          if (
            desc.configurable === false ||
            typeof desc.get === "function" ||
            typeof desc.set === "function" ||
            (cur !== target && desc.writable === false)
          ) {
            throw new _Error(`Hydra setFunction() cannot register "${key}" onto a poisoned registry slot.`);
          }
        }
        cur = _ObjectGetPrototypeOf(cur);
        depth++;
      }
      if (cur !== null) {
        throw new _Error(`Hydra setFunction() cannot register "${key}" onto a deeply nested prototype chain.`);
      }
    };
    const assertValidCustomTransform = (method: string, transform: unknown): Record<string, unknown> => {
      if (!transform || typeof transform !== "object" || _isArray(transform)) {
        throw new _TypeError("Hydra _addMethod() requires a valid transform object.");
      }
      const trRec = transform as Record<string, unknown>;
      if (typeof trRec.type !== "string" || !(_ReflectApply(_SetHas, ALLOWED_HYDRA_FN_TYPES, [trRec.type]) as boolean)) {
        throw new _Error("Hydra _addMethod() transform type is invalid.");
      }
      assertSafeHydraGlsl(trRec.glsl, "Hydra _addMethod() transform glsl", MAX_HYDRA_GLSL_CHARS * 4, {
        allowLoops: false,
        requireBalancedBody: true,
      });
      if (trRec.name !== undefined && trRec.name !== method) {
        throw new _Error("Hydra _addMethod() transform name mismatch.");
      }
      const rawInputs = trRec.inputs;
      if (rawInputs !== undefined) {
        // `processGlsl()` prepends the second combine arg (`_c1`/`_c0`) to `inputs` for combine/combineCoord.
        if (!_isArray(rawInputs) || rawInputs.length > MAX_HYDRA_FUNCTION_INPUTS + 1) {
          throw new _RangeError(`Hydra _addMethod() inputs exceeds maximum ${MAX_HYDRA_FUNCTION_INPUTS} entries.`);
        }
        for (let i = 0; i < rawInputs.length; i++) {
          const inp = rawInputs[i];
          if (!inp || typeof inp !== "object" || _isArray(inp)) {
            throw new _TypeError("Hydra _addMethod() input descriptor must be an object.");
          }
          const inpRec = inp as Record<string, unknown>;
          if (
            typeof inpRec.name !== "string" ||
            !(_ReflectApply(_RegExpTest, SAFE_GLSL_IDENT_RE, [inpRec.name]) as boolean) ||
            (_ReflectApply(_SetHas, UNSAFE_HYDRA_KEYS, [inpRec.name]) as boolean) ||
            typeof inpRec.type !== "string" ||
            !(_ReflectApply(_SetHas, ALLOWED_HYDRA_INPUT_TYPES, [inpRec.type]) as boolean)
          ) {
            throw new _Error("Hydra _addMethod() input descriptor is invalid.");
          }
          if (_ObjectHasOwn(inpRec, "default")) {
            const d = inpRec.default;
            if (d !== undefined && typeof d !== "number" && typeof d !== "boolean") {
              throw new _TypeError("Hydra _addMethod() input default must be a number or boolean.");
            }
          }
        }
      }
      return trRec;
    };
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
        (_ReflectApply(_SetHas, reservedSourceProtoKeys, [name]) as boolean) ||
        (_ReflectApply(_MapHas, HYDRA_BUILTIN_GLSL_COSTS, [name]) as boolean) ||
        (_ReflectApply(_SetHas, GLSL_ZERO_COST_CALL_IDENTIFIERS, [name]) as boolean) ||
        name === "main"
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
      const candidateCalls = new _Map<string, number>();
      const candidateBodyStats = { baseCost: 1 };
      assertSafeHydraGlsl(glsl, "Hydra setFunction() glsl", MAX_HYDRA_GLSL_CHARS, {
        allowLoops: false,
        requireBalancedBody: true,
        callCounts: candidateCalls,
        bodyStats: candidateBodyStats,
      });
      const updatedCosts = assertSafeCustomCallGraph(name, candidateCalls, candidateBodyStats.baseCost);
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
            if (typeof inputDefault !== "number" && typeof inputDefault !== "boolean") {
              throw new _TypeError("Hydra setFunction() input default must be a number or boolean.");
            }
            if (typeof inputDefault === "number" && !_isFinite(inputDefault) && inputType !== "sampler2D") {
              throw new _RangeError("Hydra setFunction() numeric input default must be finite.");
            }
            cleanInput.default = inputDefault;
          }
          cleanInputs[cleanInputs.length] = cleanInput;
        }
      }
      // Reject pre-installed accessor traps or tampered prototype chains on mutable registries
      // so Hydra's internal assignments inside `_addMethod()` cannot execute untrusted setters re-entrantly.
      assertNoPoisonedProperty(activeGlslTransforms, name, Object.prototype);
      assertNoPoisonedProperty(activeGenerators, name, Object.prototype);
      assertNoPoisonedProperty(activeSourceClassProto, name, glslSourceProto);
      assertNoPoisonedProperty(synth, name);
      // Clear any pre-existing custom own slot before `_addMethod()` writes to it so stale attacker
      // functions cannot be picked up if a registry write ever fails midway.
      for (const reg of [activeGlslTransforms, activeGenerators, activeSourceClassProto, synth]) {
        if (reg && typeof reg === "object" && _ObjectHasOwn(reg, name)) {
          _ReflectDeleteProperty(reg, name);
        }
      }
      const cleanConfig = { name, type: fnType, glsl, inputs: cleanInputs };
      const prevAddName = pendingAddMethodName;
      const prevChangeName = pendingChangeListenerName;
      const prevChangeTransform = pendingChangeTransform;
      pendingAddMethodName = name;
      pendingChangeListenerName = null;
      pendingChangeTransform = null;
      let res: unknown;
      try {
        if (generatorRec && typeof generatorRec === "object") {
          if (!origGenSetFunction) {
            throw new _Error("Hydra setFunction() is unavailable in this sandboxed frame.");
          }
          res = _ReflectApply(origGenSetFunction, generatorRec, [cleanConfig]);
        } else {
          // Only reached when hydra.generator is absent and therefore never locked.
          res = _ReflectApply(origSetFunction as (o: unknown) => unknown, synth, [cleanConfig]);
        }
      } finally {
        pendingAddMethodName = prevAddName;
        pendingChangeListenerName = prevChangeName;
        pendingChangeTransform = prevChangeTransform;
      }
      _ReflectApply(_SetAdd, registeredCustomFns, [name]);
      _ReflectApply(_MapSet, customFnCallCounts, [name, candidateCalls]);
      _ReflectApply(_MapSet, customFnBaseCost, [name, candidateBodyStats.baseCost]);
      const costIter = _ReflectApply(_MapEntries, updatedCosts, []) as IterableIterator<[string, number]>;
      for (;;) {
        const cStep = _ReflectApply(_MapIterNext, costIter, []) as IteratorResult<[string, number]>;
        if (cStep.done) break;
        _ReflectApply(_MapSet, customFnExpandedCost, [cStep.value[0], cStep.value[1]]);
      }
      return res;
    };
    _ObjectDefineProperty(synth, "setFunction", {
      value: guardedSetFunction,
      writable: false,
      configurable: false,
      enumerable: true,
    });
    if (generatorRec && typeof generatorRec === "object") {
      const lockGenSetFunction = (target: object | null | undefined) => {
        if (!target || typeof target !== "object") return;
        const desc = _ObjectGetOwnPropertyDescriptor(target, "setFunction");
        if (desc && desc.configurable === false) return;
        _ObjectDefineProperty(target, "setFunction", {
          value: guardedSetFunction,
          writable: false,
          configurable: false,
          enumerable: desc?.enumerable ?? false,
        });
      };
      const origAddDesc =
        _ObjectGetOwnPropertyDescriptor(generatorRec, "_addMethod") ??
        resolvePrototypeDataDescriptor(genProto, "_addMethod");
      const origGenAddMethod =
        origAddDesc && typeof origAddDesc.value === "function"
          ? (origAddDesc.value as (this: unknown, method: unknown, transform: unknown) => unknown)
          : null;
      const guardedAddMethod = origGenAddMethod
        ? function _addMethod(this: unknown, method: unknown, transform: unknown) {
            if (
              pendingAddMethodName === null ||
              this !== generatorRec ||
              typeof method !== "string" ||
              method !== pendingAddMethodName
            ) {
              throw new _Error("Hydra _addMethod() is disabled in this sandboxed frame.");
            }
            // Single-use registration ticket: consume immediately before touching mutable registries.
            const expectedName = pendingAddMethodName;
            pendingAddMethodName = null;
            assertNoPoisonedProperty(activeGlslTransforms, expectedName, Object.prototype);
            assertNoPoisonedProperty(activeGenerators, expectedName, Object.prototype);
            assertNoPoisonedProperty(activeSourceClassProto, expectedName, glslSourceProto);
            assertNoPoisonedProperty(synth, expectedName);
            const validTr = assertValidCustomTransform(expectedName, transform);
            deepFreezeTransform(validTr);
            const prevChangeName = pendingChangeListenerName;
            const prevChangeTransform = pendingChangeTransform;
            pendingChangeListenerName = validTr.type === "src" ? expectedName : null;
            pendingChangeTransform = validTr.type === "src" ? validTr : null;
            try {
              const out = _ReflectApply(origGenAddMethod, this, [method, validTr]);
              // Only trust the currently active transform for `expectedName` after `_addMethod()`
              // completes without throwing, invalidating any stale pre-redefinition transform object.
              _ReflectApply(_MapSet, activeCustomTransforms, [expectedName, validTr]);
              return out;
            } finally {
              pendingChangeListenerName = prevChangeName;
              pendingChangeTransform = prevChangeTransform;
            }
          }
        : null;
      const lockGenAddMethod = (target: object | null | undefined) => {
        if (!target || typeof target !== "object" || !guardedAddMethod) return;
        const ownDesc = _ObjectGetOwnPropertyDescriptor(target, "_addMethod");
        if (ownDesc && ownDesc.configurable === false) return;
        _ObjectDefineProperty(target, "_addMethod", {
          configurable: false,
          writable: false,
          enumerable: ownDesc?.enumerable ?? false,
          value: guardedAddMethod,
        });
      };
      if (genProto && genProto !== Object.prototype) {
        lockGenSetFunction(genProto);
        lockGenAddMethod(genProto);
        lockDisabledMethod(genProto, "init");
      }
      lockGenSetFunction(generatorRec);
      lockGenAddMethod(generatorRec);
      lockDisabledMethod(generatorRec, "init");
      const clDesc = _ObjectGetOwnPropertyDescriptor(generatorRec, "changeListener");
      if (clDesc && typeof clDesc.value === "function" && clDesc.configurable !== false) {
        const origChangeListener = clDesc.value as (this: unknown, ev: unknown) => unknown;
        _ObjectDefineProperty(generatorRec, "changeListener", {
          configurable: false,
          writable: false,
          enumerable: clDesc.enumerable ?? false,
          value(this: unknown, ev: unknown) {
            if (pendingChangeListenerName === null || !ev || typeof ev !== "object") {
              throw new _Error("Hydra changeListener() is disabled in this sandboxed frame.");
            }
            const expectedName = pendingChangeListenerName;
            const expectedTr = pendingChangeTransform;
            pendingChangeListenerName = null;
            pendingChangeTransform = null;
            const evRec = ev as Record<string, unknown>;
            const genDesc =
              activeGenerators && typeof activeGenerators === "object"
                ? _ObjectGetOwnPropertyDescriptor(activeGenerators, expectedName)
                : undefined;
            const trDesc =
              activeGlslTransforms && typeof activeGlslTransforms === "object"
                ? _ObjectGetOwnPropertyDescriptor(activeGlslTransforms, expectedName)
                : undefined;
            if (
              evRec.type !== "add" ||
              evRec.method !== expectedName ||
              evRec.synth !== generatorRec ||
              !genDesc ||
              typeof genDesc.value !== "function" ||
              (expectedTr !== null && (!trDesc || trDesc.value !== expectedTr)) ||
              (_ReflectApply(_SetHas, UNSAFE_HYDRA_KEYS, [expectedName]) as boolean) ||
              (_ReflectApply(_SetHas, BLOCKED_SYNTH_KEYS, [expectedName]) as boolean) ||
              (_ReflectApply(_SetHas, reservedSynthKeys, [expectedName]) as boolean)
            ) {
              throw new _Error("Hydra changeListener() event is invalid in this sandboxed frame.");
            }
            return _ReflectApply(origChangeListener, this, [{ type: "add", method: expectedName, synth: generatorRec }]);
          },
        });
      }
      if (generatorRec.defaultUniforms && typeof generatorRec.defaultUniforms === "object") {
        _ObjectFreeze(generatorRec.defaultUniforms);
      }
      for (const prop of ["changeListener", "defaultOutput", "defaultUniforms"]) {
        lockExistingMethod(generatorRec, prop);
      }
      try {
        if (_ObjectIsExtensible(generatorRec)) _ObjectPreventExtensions(generatorRec);
      } catch {
        /* ignore */
      }
      if (genProto && genProto !== Object.prototype) {
        try {
          if (_ObjectIsExtensible(genProto)) _ObjectPreventExtensions(genProto);
        } catch {
          /* ignore */
        }
      }
    }
  }
  const lockAllOwnProps = (proto: object | null | undefined): void => {
    if (!proto || proto === Object.prototype) return;
    const keys = _ObjectGetOwnPropertyNames(proto);
    for (let i = 0; i < keys.length; i++) {
      lockExistingMethod(proto, keys[i]);
    }
    try {
      if (_ObjectIsExtensible(proto)) _ObjectPreventExtensions(proto);
    } catch {
      /* ignore */
    }
  };
  lockAllOwnProps(outputProto);
  lockAllOwnProps(sourceProto);
  sealObjectFunctions(outputProto);
  sealObjectFunctions(sourceProto);
  sealObjectFunctions(synth);
  sealObjectFunctions(hydra);
  sealObjectFunctions(generatorRec, new _Set<PropertyKey>(["sourceClass"]), dynamicSourceProtos);
  const genRecProto = generatorRec && typeof generatorRec === "object" ? _ObjectGetPrototypeOf(generatorRec) : null;
  if (genRecProto && genRecProto !== _ObjectProtoRef) sealObjectFunctions(genRecProto, undefined, dynamicSourceProtos);
  sealObjectFunctions(glslSourceProto, undefined, dynamicSourceProtos);
  sealObjectFunctions(activeSourceClassProto, new _Set<PropertyKey>(["constructor"]), dynamicSourceProtos);
  sealObjectFunctions(activeGenerators);
  sealObjectFunctions(synth.mouse);
  sealObjectFunctions(synth.stats);
  // Seal the closed-over easing function singletons returned by `Array.prototype.ease(name)`
  // (installed by Hydra's `ArrayUtils.init()`) so sketches cannot attach cross-epoch expandos
  // to `[].ease("linear")._ease` or its `.prototype` object.
  const arrayEaseFn = (Array.prototype as unknown as { ease?: unknown }).ease;
  if (typeof arrayEaseFn === "function") {
    sealPersistentFn(arrayEaseFn);
    for (const easeName of [
      "linear",
      "easeInQuad",
      "easeOutQuad",
      "easeInOutQuad",
      "easeInCubic",
      "easeOutCubic",
      "easeInOutCubic",
      "easeInQuart",
      "easeOutQuart",
      "easeInOutQuart",
      "easeInQuint",
      "easeOutQuint",
      "easeInOutQuint",
      "sin",
    ] as const) {
      try {
        const probe: unknown[] & { _ease?: unknown } = [];
        _ReflectApply(arrayEaseFn as (this: unknown, name: string) => unknown, probe, [easeName]);
        if (typeof probe._ease === "function") {
          sealPersistentFn(probe._ease);
        }
      } catch {
        /* ignore */
      }
    }
  }
  for (let i = 0; i < 4; i++) {
    const srcObj = synth[`s${i}`];
    if (srcObj && typeof srcObj === "object") {
      lockAllOwnProps(srcObj);
      sealObjectFunctions(srcObj);
    }
    const outObj = synth[`o${i}`];
    if (outObj && typeof outObj === "object") {
      lockAllOwnProps(outObj);
      sealObjectFunctions(outObj);
    }
  }

  const initialSynthKeys = new _Set<string>();
  for (const key of _ObjectGetOwnPropertyNames(synth)) {
    _ReflectApply(_SetAdd, initialSynthKeys, [key]);
  }

  function rebuildSketchRegistries(): void {
    if (activeGlslTransforms) {
      const freshTransforms: Record<string, unknown> = {};
      for (let i = 0; i < builtinGlslTransformEntries.length; i++) {
        const [k, v] = builtinGlslTransformEntries[i];
        _ObjectDefineProperty(freshTransforms, k, {
          value: v,
          writable: false,
          configurable: false,
          enumerable: true,
        });
      }
      activeGlslTransforms = freshTransforms;
    }
    if (activeGenerators) {
      const freshGenerators: Record<string, unknown> = {};
      for (let i = 0; i < builtinGeneratorEntries.length; i++) {
        const [k, v] = builtinGeneratorEntries[i];
        _ObjectDefineProperty(freshGenerators, k, {
          value: v,
          writable: false,
          configurable: false,
          enumerable: true,
        });
      }
      activeGenerators = freshGenerators;
    }
    if (activeSourceClass && glslSourceCtor) {
      const FreshSourceClass = class extends glslSourceCtor {};
      const freshProto = FreshSourceClass.prototype;
      for (let i = 0; i < builtinSourceProtoDescs.length; i++) {
        const [k, d] = builtinSourceProtoDescs[i];
        _ObjectDefineProperty(freshProto, k, {
          ...d,
          writable: false,
          configurable: false,
        });
      }
      activeSourceClass = FreshSourceClass;
      activeSourceClassProto = freshProto;
    }
  }

  function resetSketch(): void {
    // Sweep custom functions and ad-hoc properties added by the previous sketch so custom
    // GLSL transforms cannot persist across sketches or exhaust the custom-function quota.
    const pinnedKeys: string[] = [];
    for (const [label, obj, keep] of [
      ["glslTransforms", activeGlslTransforms, initialGlslTransformKeys],
      ["generators", activeGenerators, initialGeneratorKeys],
      ["sourceClass.prototype", activeSourceClassProto, initialSourceProtoKeys],
      ["synth", synth, initialSynthKeys],
    ] as const) {
      try {
        const failed = sweepExtraOwnKeys(obj, keep);
        for (let fi = 0; fi < failed.length; fi++) {
          pinnedKeys[pinnedKeys.length] = `${label}.${failed[fi]}`;
        }
      } catch {
        /* ignore sweep failure */
      }
    }
    // Replace mutable sketch registries with fresh copies of the frozen built-ins so
    // Object.preventExtensions() / non-configurable setter traps on the previous sketch's
    // glslTransforms, generators, or sourceClass.prototype cannot brick or hijack future sketches.
    rebuildSketchRegistries();
    if (pinnedKeys.length > 0) {
      try {
        const limit = pinnedKeys.length < 8 ? pinnedKeys.length : 8;
        let summary = "";
        for (let i = 0; i < limit; i++) {
          const key = pinnedKeys[i];
          const truncated = key.length > 64 ? `${_ReflectApply(_StringSlice, key, [0, 61])}...` : key;
          summary = i === 0 ? truncated : `${summary}, ${truncated}`;
        }
        const extra = pinnedKeys.length > 8 ? ` (+${pinnedKeys.length - 8} more)` : "";
        console.warn(`Hydra resetSketch: could not remove pinned properties: ${summary}${extra}`);
      } catch {
        /* ignore console failure */
      }
    }
    _ReflectApply(_SetClear, registeredCustomFns, []);
    _ReflectApply(_MapClear, customFnCallCounts, []);
    _ReflectApply(_MapClear, customFnBaseCost, []);
    _ReflectApply(_MapClear, customFnExpandedCost, []);
    _ReflectApply(_MapClear, activeCustomTransforms, []);
    sketchOutCompilations = 0;
    sketchSourceInitCalls = 0;
    sketchSourceInitBytes = 0;
    sketchResizeCalls = 0;
    frameTickViolation = null;
    synthSpeed = 1;
    synthBpm = 30;
    synthFps = undefined;
    resetStatsFps();
    resetMouseState();
    currentFunctionsSlot = [];
    if (generatorRec && typeof generatorRec === "object") {
      try {
        generatorRec.currentFunctions = [];
      } catch {
        /* ignore */
      }
    }
    // Independently reset every source, output, and update hook so a poisoned source/object
    // (including non-configurable properties on `sN.canvases`) cannot abort cleanup and leave
    // malicious Hydra callbacks running across sketches.
    // (Note: iframe-scoped timers such as setTimeout/requestAnimationFrame are outside Hydra state.)
    for (let i = 0; i < 4; i++) {
      const srcObj = synth[`s${i}`] as { src?: unknown; clear?: () => void } | undefined;
      if (srcObj && typeof srcObj === "object") {
        _ReflectApply(_WeakMapSet, sourceSrcMap, [srcObj, null]);
        _ReflectApply(_WeakMapSet, sourceDynamicMap, [srcObj, true]);
        _ReflectApply(_WeakSetDelete, sourceDynamicExplicitSet, [srcObj]);
        _ReflectApply(_WeakSetDelete, sourceHasMipmapSet, [srcObj]);
        _ReflectApply(_WeakMapDelete, sourceStagingBufMap, [srcObj]);
        _ReflectApply(_WeakMapSet, sourceWidthMap, [srcObj, synthWidth]);
        _ReflectApply(_WeakMapSet, sourceHeightMap, [srcObj, synthHeight]);
        // Replace `sN.canvases` with a brand-new null-prototype dictionary instead of deleting
        // keys in place so non-configurable attacker properties cannot throw or persist.
        _ReflectApply(_WeakMapSet, sourceCanvasesMap, [srcObj, _ObjectCreate(null) as Record<string, unknown>]);
        try {
          if (safeSourceClear) {
            _ReflectApply(safeSourceClear, srcObj, []);
          } else if (typeof srcObj.clear === "function") {
            srcObj.clear();
          }
        } catch {
          /* ignore source clear failure */
        }
      }
    }
    for (let i = 0; i < 4; i++) {
      const outObj = synth[`o${i}`];
      if (!outObj || typeof outObj !== "object") continue;
      _ReflectApply(_WeakMapSet, outputPingPong, [outObj, 0]);
      _ReflectApply(_WeakMapSet, outputDrawFns, [outObj, () => {}]);
      if (origSolid) {
        inHostResetSketch = true;
        try {
          const blank = origSolid(0, 0, 0, 0);
          if (guardedGlslOut) {
            _ReflectApply(guardedGlslOut, blank, [outObj]);
          } else if (typeof (blank as { out?: (o: unknown) => unknown }).out === "function") {
            (blank as { out: (o: unknown) => unknown }).out(outObj);
          }
        } catch {
          /* keep the no-op draw if output reset fails */
        } finally {
          inHostResetSketch = false;
        }
      }
    }
    try {
      origRender?.(synth.o0);
    } catch {
      /* ignore render reset failure */
    }
    synthUpdateFn = noopUpdate;
    synthAfterUpdateFn = noopUpdate;
    try {
      origHush?.();
    } catch {
      /* nothing rendering yet */
    }
  }

  function tickFrame(dt: number): void {
    if (!origHydraTick) return;
    frameTickViolation = null;
    tickFrameDepth++;
    hostOutputResourceDepth++;
    try {
      origHydraTick(dt);
    } finally {
      hostOutputResourceDepth--;
      tickFrameDepth--;
    }
    if (frameTickViolation !== null) {
      const err = frameTickViolation;
      frameTickViolation = null;
      throw err;
    }
  }

  function needsFrameReset(): boolean {
    return (
      totalOutCompilations >= MAX_HYDRA_TOTAL_OUT_COMPILATIONS ||
      totalSourceInitCalls >= MAX_HYDRA_SOURCE_INIT_TOTAL_CALLS ||
      totalSourceInitBytes >= MAX_HYDRA_SOURCE_INIT_TOTAL_BYTES ||
      sourceInitBudgetExhausted
    );
  }

  return { resetSketch, tickFrame, needsFrameReset, assertResizeAllowed, runHostResize };
}
