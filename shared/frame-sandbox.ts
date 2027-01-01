/**
 * Primordial-safe browser realm and DOM isolation guards shared across all
 * untrusted script surfaces (`hydra/main.ts`, `strudel/main.ts`, and
 * `cli/render-page/main.ts`).
 *
 * Prevents untrusted code from:
 * - Accessing WebRTC, Workers, WebAssembly, File System Access pickers, or DOM/XSLT parsers.
 * - Spawning synchronous popups (`window.open`) or child `<iframe>` realms via
 *   `createElement`, `createElementNS`, `DOMImplementation.createDocument`,
 *   `XMLHttpRequest` (`responseType="document"` / `responseXML`), `XSLTProcessor`,
 *   or raw HTML injection APIs.
 * - Inserting blocked embedded-context elements into the DOM or reading their
 *   `contentWindow` / `contentDocument`.
 */

import {
  createWorkletModuleAnalyzer,
  installWorkletAddModuleGuard,
  WORKLET_LOCKDOWN_PRELUDE,
  type WorkletGuardController,
} from "./worklet-guard.ts";
import { assertSafeCssDataImages } from "./graphics-budget.ts";

export { WORKLET_LOCKDOWN_PRELUDE };

// Capture primordials at module load before any untrusted script executes.
const _Number = Number;
const _String = String;
const _Error = Error;
const _TypeError = TypeError;
const _Set = Set;
const _SymbolAsyncIterator = Symbol.asyncIterator;
const _SymbolIterator = Symbol.iterator;
const _PromiseResolve = Promise.resolve;
const _ObjectCreate = Object.create;
const _ObjectAssign = Object.assign;
const _ObjectDefineProperties = Object.defineProperties;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetOwnPropertyNames = Object.getOwnPropertyNames;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectIs = Object.is;
const _ObjectIsExtensible = Object.isExtensible;
const _RegExpExec = RegExp.prototype.exec;
const _EMPTY_REGEXP = /(?:)/;
const _ObjectPreventExtensions = Object.preventExtensions;
const _ObjectProto = Object.prototype;
const _ObjectSeal = Object.seal;
const _ObjectSetPrototypeOf = Object.setPrototypeOf;
const _Proxy = Proxy;
const _ReflectApply = Reflect.apply;
const _ReflectConstruct = Reflect.construct;
const _ReflectDefineProperty = Reflect.defineProperty;
const _ReflectDeleteProperty = Reflect.deleteProperty;
const _ReflectOwnKeys = Reflect.ownKeys;
const _ReflectPreventExtensions = Reflect.preventExtensions;
const _ReflectSet = Reflect.set;
const _ReflectSetPrototypeOf = Reflect.setPrototypeOf;
const _Map = Map;
const _MapGet = Map.prototype.get;
const _MapSet = Map.prototype.set;
const _WeakMap = WeakMap;
const _WeakMapGet = WeakMap.prototype.get;
const _WeakMapSet = WeakMap.prototype.set;
const _StringToLowerCase = String.prototype.toLowerCase;
const _StringTrim = String.prototype.trim;
const _StringLastIndexOf = String.prototype.lastIndexOf;
const _StringSlice = String.prototype.slice;
const _StringStartsWith = String.prototype.startsWith;
const _RegExpTest = RegExp.prototype.test;
const _SetAdd = Set.prototype.add;
const _SetHas = Set.prototype.has;
const _SetDelete = Set.prototype.delete;
const _SetClear = Set.prototype.clear;
const _SetValues = Set.prototype.values;
const _SetSizeGet = _ObjectGetOwnPropertyDescriptor(Set.prototype, "size")?.get;
const _SetIterNext = (_ObjectGetPrototypeOf(new _Set().values()) as { next: () => IteratorResult<unknown> }).next;
const _WeakSet = WeakSet;
const _WeakSetAdd = WeakSet.prototype.add;
const _WeakSetHas = WeakSet.prototype.has;
const _ArrayIsArray = Array.isArray;
const _MathFloor = Math.floor;
const _Promise = Promise;
const _PromiseThen = Promise.prototype.then;
const _DOMExceptionMessageGet =
  typeof DOMException === "function"
    ? _ObjectGetOwnPropertyDescriptor(DOMException.prototype, "message")?.get
    : undefined;

/**
 * Safely extract a bounded primitive string message from an untrusted thrown value
 * without invoking hostile own getters, `toString()`, or `[Symbol.toPrimitive]()` traps
 * and without returning non-string/uncloneable values (e.g. Functions or Symbols).
 *
 * Callers in reused sandbox frames MUST still run epoch cleanup AFTER calling this
 * helper (or extract before cleanup) because `Object.getOwnPropertyDescriptor` can still
 * trigger a `Proxy`'s `getOwnPropertyDescriptor` trap if the thrown value is a Proxy.
 */
export function safeExtractErrorMessage(
  err: unknown,
  fallback = "Untrusted script threw an error.",
  maxChars = 4096,
): string {
  const bound = (s: string): string =>
    s.length > maxChars ? (_ReflectApply(_StringSlice, s, [0, maxChars]) as string) : s;
  if (typeof err === "string") return bound(err);
  if (typeof err === "number" || typeof err === "boolean" || typeof err === "bigint") {
    try {
      return bound(_String(err));
    } catch {
      return fallback;
    }
  }
  if (err === null) return "null";
  if (err === undefined) return "undefined";
  if (typeof err === "object") {
    try {
      const msgDesc = _ObjectGetOwnPropertyDescriptor(err, "message");
      if (msgDesc && "value" in msgDesc && typeof msgDesc.value === "string") {
        return bound(msgDesc.value);
      }
      // Preserve native `DOMException` messages whose `.message` lives on a WebIDL getter
      // (native brand-check rejects Proxies with TypeError without invoking JS traps).
      if (msgDesc === undefined && _DOMExceptionMessageGet) {
        try {
          const domMsg = _ReflectApply(_DOMExceptionMessageGet, err, []);
          if (typeof domMsg === "string" && domMsg.length > 0) return bound(domMsg);
        } catch {
          /* not a native DOMException */
        }
      }
      const nameDesc = _ObjectGetOwnPropertyDescriptor(err, "name");
      if (nameDesc && "value" in nameDesc && typeof nameDesc.value === "string" && nameDesc.value.length > 0) {
        return bound(nameDesc.value);
      }
      const proto = _ObjectGetPrototypeOf(err) as object | null;
      if (proto && proto !== _ObjectProto) {
        const pMsg = _ObjectGetOwnPropertyDescriptor(proto, "message");
        if (pMsg && "value" in pMsg && typeof pMsg.value === "string" && pMsg.value.length > 0) {
          return bound(pMsg.value);
        }
        const pName = _ObjectGetOwnPropertyDescriptor(proto, "name");
        if (pName && "value" in pName && typeof pName.value === "string" && pName.value.length > 0) {
          return bound(pName.value);
        }
      }
    } catch {
      return fallback;
    }
  }
  return fallback;
}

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

// Capture Animation / RemotePlayback prototypes & methods at module load (before
// `installUntrustedFrameSandbox()` deletes their global constructors) so reused-frame
// epoch isolation can still wrap their `on*` inline handlers and cancel animations
// using primordial methods.
let _capturedAnimationProto: Record<string, unknown> | null =
  typeof (globalThis as unknown as { Animation?: { prototype?: Record<string, unknown> } }).Animation === "function"
    ? ((globalThis as unknown as { Animation: { prototype?: Record<string, unknown> } }).Animation.prototype ?? null)
    : null;
let _capturedAnimationCancel: ((this: unknown) => unknown) | null =
  _capturedAnimationProto && typeof _ObjectGetOwnPropertyDescriptor(_capturedAnimationProto, "cancel")?.value === "function"
    ? (_ObjectGetOwnPropertyDescriptor(_capturedAnimationProto, "cancel")!.value as (this: unknown) => unknown)
    : null;
let _capturedRemotePlaybackProto: Record<string, unknown> | null =
  typeof (globalThis as unknown as { RemotePlayback?: { prototype?: Record<string, unknown> } }).RemotePlayback === "function"
    ? ((globalThis as unknown as { RemotePlayback: { prototype?: Record<string, unknown> } }).RemotePlayback.prototype ?? null)
    : null;
let _capturedMediaStreamProto: Record<string, unknown> | null =
  typeof (globalThis as unknown as { MediaStream?: { prototype?: Record<string, unknown> } }).MediaStream === "function"
    ? ((globalThis as unknown as { MediaStream: { prototype?: Record<string, unknown> } }).MediaStream.prototype ?? null)
    : null;
let _capturedMediaStreamTrackProto: Record<string, unknown> | null =
  typeof (globalThis as unknown as { MediaStreamTrack?: { prototype?: Record<string, unknown> } }).MediaStreamTrack === "function"
    ? ((globalThis as unknown as { MediaStreamTrack: { prototype?: Record<string, unknown> } }).MediaStreamTrack.prototype ?? null)
    : null;
// Capture raw un-wrapped Node.prototype.{appendChild,insertBefore,removeChild} before
// `installUntrustedFrameSandbox()` locks insertion guards so `installScopedEventListeners()`'s
// `resetEpoch()` can safely re-attach detached baseline nodes (including `documentElement`,
// `head`, `body`, `doctype`, and initial `<script>`/`<style>` tags) in exact baseline order.
type RawNodeDomOps = {
  appendChild?: (this: unknown, child: unknown) => unknown;
  insertBefore?: (this: unknown, child: unknown, ref: unknown) => unknown;
  removeChild?: (this: unknown, child: unknown) => unknown;
};
const _rawNodeDomOps = new _WeakMap<object, RawNodeDomOps>();
function captureRawNodeDomOps(proto: object | null | undefined): void {
  if (!proto || _ReflectApply(_WeakMapGet, _rawNodeDomOps, [proto]) !== undefined) return;
  const ops: RawNodeDomOps = {};
  const appendDesc = _ObjectGetOwnPropertyDescriptor(proto, "appendChild");
  if (appendDesc && typeof appendDesc.value === "function") {
    ops.appendChild = appendDesc.value as (this: unknown, child: unknown) => unknown;
  }
  const insertDesc = _ObjectGetOwnPropertyDescriptor(proto, "insertBefore");
  if (insertDesc && typeof insertDesc.value === "function") {
    ops.insertBefore = insertDesc.value as (this: unknown, child: unknown, ref: unknown) => unknown;
  }
  const removeDesc = _ObjectGetOwnPropertyDescriptor(proto, "removeChild");
  if (removeDesc && typeof removeDesc.value === "function") {
    ops.removeChild = removeDesc.value as (this: unknown, child: unknown) => unknown;
  }
  if (ops.appendChild || ops.insertBefore || ops.removeChild) {
    _ReflectApply(_WeakMapSet, _rawNodeDomOps, [proto, ops]);
  }
}
if (typeof Node !== "undefined" && Node.prototype) {
  captureRawNodeDomOps(Node.prototype);
}
let _capturedFontFaceProto: Record<string, unknown> | null =
  typeof (globalThis as unknown as { FontFace?: { prototype?: Record<string, unknown> } }).FontFace === "function"
    ? ((globalThis as unknown as { FontFace: { prototype?: Record<string, unknown> } }).FontFace.prototype ?? null)
    : null;
let _capturedDocumentTimelineProto: Record<string, unknown> | null =
  typeof (globalThis as unknown as { DocumentTimeline?: { prototype?: Record<string, unknown> } }).DocumentTimeline === "function"
    ? ((globalThis as unknown as { DocumentTimeline: { prototype?: Record<string, unknown> } }).DocumentTimeline.prototype ?? null)
    : null;
let _capturedAnimationTimelineProto: Record<string, unknown> | null =
  typeof (globalThis as unknown as { AnimationTimeline?: { prototype?: Record<string, unknown> } }).AnimationTimeline === "function"
    ? ((globalThis as unknown as { AnimationTimeline: { prototype?: Record<string, unknown> } }).AnimationTimeline.prototype ?? null)
    : null;
let _capturedDataTransferItemProto: Record<string, unknown> | null =
  typeof (globalThis as unknown as { DataTransferItem?: { prototype?: Record<string, unknown> } }).DataTransferItem === "function"
    ? ((globalThis as unknown as { DataTransferItem: { prototype?: Record<string, unknown> } }).DataTransferItem.prototype ?? null)
    : null;
let _capturedTrustedTypePolicyFactoryProto: Record<string, unknown> | null =
  typeof (globalThis as unknown as { TrustedTypePolicyFactory?: { prototype?: Record<string, unknown> } }).TrustedTypePolicyFactory === "function"
    ? ((globalThis as unknown as { TrustedTypePolicyFactory: { prototype?: Record<string, unknown> } }).TrustedTypePolicyFactory.prototype ?? null)
    : null;

const HTML_INJECTION_METHOD_RE =
  /^(?:parse|set|append|prepend|before|after|replaceWith|insertAdjacent|stream).*HTML(?:Unsafe)?$/;

export const BLOCKED_SANDBOX_TAGS: ReadonlySet<string> = new Set([
  "iframe",
  "frame",
  "object",
  "embed",
  "portal",
  "fencedframe",
  "script",
  "meta",
  "base",
  "audio",
  "video",
  "install",
  "camera",
  "microphone",
  "geolocation",
  "usermedia",
  "permission",
]);

export const BLOCKED_SANDBOX_SVG_TAGS: ReadonlySet<string> = new Set([
  "use",
  "filter",
  "foreignobject",
  "pattern",
  "mask",
  "marker",
  "clippath",
  "view",
  "set",
  "animate",
  "animatetransform",
  "animatemotion",
  "animatecolor",
]);

const SVG_NS_URI = "http://www.w3.org/2000/svg";

export function isBlockedSandboxSvgTag(ns: string | null, name: string): boolean {
  if (ns !== SVG_NS_URI) return false;
  const lower = _ReflectApply(_StringToLowerCase, name, []);
  const colon = _ReflectApply(_StringLastIndexOf, lower, [":"]);
  const local = colon >= 0 ? _ReflectApply(_StringSlice, lower, [colon + 1]) : lower;
  if (_ReflectApply(_SetHas, BLOCKED_SANDBOX_SVG_TAGS, [local])) return true;
  return local.length > 2 && _ReflectApply(_StringStartsWith, local, ["fe"]);
}

// Also block DOM insertion of `<link>` elements (which trigger dns-prefetch/preconnect resource hints
// outside CSP and Fetch/route interception) while allowing Vite's modulepreload feature-detect
// `document.createElement("link").relList.supports("modulepreload")` to succeed without insertion.
export const BLOCKED_SANDBOX_INSERTION_TAGS: ReadonlySet<string> = new Set([
  ...BLOCKED_SANDBOX_TAGS,
  "link",
]);

const BLOCKED_TAG_SELECTOR =
  "iframe,frame,object,embed,portal,fencedframe,script,meta,base,audio,video,install,camera,microphone,geolocation,usermedia,permission,link,IFRAME,FRAME,OBJECT,EMBED,PORTAL,FENCEDFRAME,SCRIPT,META,BASE,AUDIO,VIDEO,INSTALL,CAMERA,MICROPHONE,GEOLOCATION,USERMEDIA,PERMISSION,LINK";

export const DEFAULT_BLOCKED_GLOBALS: readonly string[] = [
  "RTCPeerConnection",
  "webkitRTCPeerConnection",
  "RTCSessionDescription",
  "RTCIceCandidate",
  "RTCIceGatherer",
  "RTCDataChannel",
  "Worker",
  "SharedWorker",
  "WebAssembly",
  "DOMParser",
  "XSLTProcessor",
  "showOpenFilePicker",
  "showSaveFilePicker",
  "showDirectoryPicker",
  // Network transports outside fetch/XHR
  "WebSocket",
  "WebSocketStream",
  "WebTransport",
  "EventSource",
  // WebCodecs & native media allocators/capture surfaces that bypass Web Audio / 2D / WebGL budgets
  "Audio",
  "AudioData",
  "VideoFrame",
  "ImageDecoder",
  "AudioDecoder",
  "VideoDecoder",
  "AudioEncoder",
  "VideoEncoder",
  "EncodedAudioChunk",
  "EncodedVideoChunk",
  "MediaRecorder",
  "MediaSource",
  "ManagedMediaSource",
  "MediaStream",
  "webkitMediaStream",
  "MediaStreamTrack",
  "MediaStreamTrackProcessor",
  "MediaStreamTrackGenerator",
  "MediaStreamAudioDestinationNode",
  "MediaStreamAudioSourceNode",
  "MediaStreamTrackAudioSourceNode",
  "MediaSession",
  "MediaMetadata",
  // Fenced frames & Sanitizer API
  "FencedFrameConfig",
  "Fence",
  "fence",
  "Sanitizer",
  // Persistent origin storage, cookies, legacy sandboxed FS, navigation, speech, and hardware pickers
  "indexedDB",
  "caches",
  "StorageBucketManager",
  "StorageBucket",
  "localStorage",
  "sessionStorage",
  "cookieStore",
  "webkitRequestFileSystem",
  "webkitResolveLocalFileSystemURL",
  "FileSystemWritableFileStream",
  "BroadcastChannel",
  "MessageChannel",
  "Notification",
  "PaymentRequest",
  "navigation",
  "speechSynthesis",
  "SpeechSynthesisUtterance",
  "SpeechRecognition",
  "webkitSpeechRecognition",
  "CloseWatcher",
  "EditContext",
  "RemotePlayback",
  "EyeDropper",
  "Serial",
  "USB",
  "HID",
  "Bluetooth",
  "BarcodeDetector",
  // Native decompression & font-parsing surfaces unused by Strudel/Hydra/Tone
  "CompressionStream",
  "DecompressionStream",
  "FontFace",
  // SecureContext PiP, local font/display enumeration, and compute/FS observers
  "documentPictureInPicture",
  "DocumentPictureInPicture",
  "queryLocalFonts",
  "getScreenDetails",
  "PressureObserver",
  "FileSystemObserver",
  // Deferred background fetch transport and browser-IPC / highlight / profiling surfaces unused by Strudel/Hydra/Tone
  "fetchLater",
  "launchQueue",
  "LaunchQueue",
  "crashReport",
  "CrashReportContext",
  "Profiler",
  "Highlight",
  "HighlightRegistry",
  // Untracked cross-epoch macrotask queue (`DataTransferItem.prototype.getAsString`), irrevocable
  // document-wide Trusted Types default policies, and Chromium native benchmarking extensions
  "DataTransfer",
  "DataTransferItem",
  "DataTransferItemList",
  "trustedTypes",
  "TrustedTypePolicyFactory",
  "chrome",
  "statsCollectionController",
  // SecureContext persistent storage, idle detection, and Generic Sensor EventTargets unused by Strudel/Hydra/Tone
  "sharedStorage",
  "SharedStorage",
  "SharedStorageWorklet",
  "IdleDetector",
  "Sensor",
  "Accelerometer",
  "Gyroscope",
  "Magnetometer",
  "LinearAccelerationSensor",
  "GravitySensor",
  "AbsoluteOrientationSensor",
  "RelativeOrientationSensor",
  "AmbientLightSensor",
  // Shape detection, image capture, digital goods, WebNN, and Chromium Built-in AI surfaces
  "FaceDetector",
  "TextDetector",
  "ImageCapture",
  "getDigitalGoodsService",
  "ML",
  "MLContext",
  "MLGraphBuilder",
  "MLTensor",
  "ai",
  "LanguageModel",
  "Translator",
  "Summarizer",
  "Writer",
  "Rewriter",
  "LanguageDetector",
  "Proofreader",
  // WebAuthn, FedCM, Region/Element Capture, Push/BackgroundFetch, Presentation & Observable
  // browser-IPC Promise APIs unused by Strudel/Hydra/Tone
  "PublicKeyCredential",
  "Credential",
  "CredentialsContainer",
  "DigitalCredential",
  "IdentityCredential",
  "IdentityProvider",
  "CropTarget",
  "RestrictionTarget",
  "Observable",
  "BackgroundFetchManager",
  "PushManager",
  "PresentationRequest",
  // HTML-in-Canvas unbudgeted ElementImage & TrustedHTML parser options (Chromium 160+)
  "ElementImage",
  "TrustedHTMLParserOptions",
  // Chromium 160+ Web Install, PEPC, and Launch Handler globals
  "HTMLInstallElement",
  "InstallResultEvent",
  "BeforeInstallPromptEvent",
  "HTMLCameraElement",
  "HTMLMicrophoneElement",
  "HTMLGeolocationElement",
  "HTMLUserMediaElement",
  "HTMLPermissionElement",
  "LaunchParams",
  // Hardware gamepad, WebMCP, OS Contacts, Handwriting Recognition, and TimelineTrigger globals
  "Gamepad",
  "GamepadButton",
  "GamepadHapticActuator",
  "GamepadEvent",
  "ModelContext",
  "ModelContextClient",
  "ContactsManager",
  "HandwritingRecognizer",
  "HandwritingDrawing",
  "TimelineTrigger",
  "TimelineTriggerRange",
  "TimelineTriggerRangeList",
];

/**
 * Idle callbacks and DOM/performance observers blocked in long-lived desktop iframes
 * (`hydra/main.ts`, `strudel/main.ts`) so untrusted sketches/patterns cannot persist
 * callbacks across evaluations. Kept separate from `DEFAULT_BLOCKED_GLOBALS` because
 * Playwright's `InjectedScript` in the standalone CLI render page depends on `MutationObserver`.
 */
export const REUSED_FRAME_BLOCKED_OBSERVERS: readonly string[] = [
  "requestIdleCallback",
  "cancelIdleCallback",
  "ResizeObserver",
  "MutationObserver",
  "WebKitMutationObserver",
  "IntersectionObserver",
  "PerformanceObserver",
  "ReportingObserver",
  "customElements",
  "CustomElementRegistry",
  "ViewTransition",
  "FinalizationRegistry",
  "scheduler",
  "TaskController",
  "TaskSignal",
  "Animation",
  "CSSAnimation",
  "CSSTransition",
  "DocumentTimeline",
  "ScrollTimeline",
  "ViewTimeline",
  "FileReader",
  "FileReaderSync",
];

export const BLOCKED_NAVIGATOR_GETTERS: readonly string[] = [
  "gpu",
  "storage",
  "storageBuckets",
  "webkitTemporaryStorage",
  "webkitPersistentStorage",
  "locks",
  "clipboard",
  "mediaDevices",
  "mediaSession",
  "getUserMedia",
  "webkitGetUserMedia",
  "bluetooth",
  "usb",
  "hid",
  "serial",
  "credentials",
  "wakeLock",
  "geolocation",
  "vibrate",
  "share",
  "canShare",
  "getBattery",
  "keyboard",
  "presentation",
  "managed",
  "xr",
  "permissions",
  "mediaCapabilities",
  "userAgentData",
  "requestMediaKeySystemAccess",
  // Native Promise-returning / browser-IPC APIs unused by Strudel/Hydra/Tone
  "getInstalledRelatedApps",
  "setAppBadge",
  "clearAppBadge",
  "ink",
  "virtualKeyboard",
  "devicePosture",
  // SecureContext FedCM / Protected Audience / protocol-handler browser-IPC Promise APIs
  "login",
  "protectedAudience",
  "createAuctionNonce",
  "clearOriginJoinedAdInterestGroups",
  "joinAdInterestGroup",
  "leaveAdInterestGroup",
  "runAdAuction",
  "getInterestGroupAdAuctionData",
  "adAuctionComponents",
  "deprecatedURNToURL",
  "deprecatedReplaceInURN",
  "canLoadAdAuctionFencedFrame",
  "deprecatedRunAdAuctionEnforcesKAnonymity",
  "updateAdInterestGroups",
  "registerProtocolHandler",
  "unregisterProtocolHandler",
  // WebNN, Built-in AI, Sub-Apps, and Web Install (Chromium 160+) browser-IPC surfaces
  "ml",
  "ai",
  "subApps",
  "install",
  // Hardware gamepad, WebMCP agent context, OS contacts picker, and handwriting recognition
  "getGamepads",
  "modelContext",
  "contacts",
  "createHandwritingRecognizer",
  "queryHandwritingRecognizer",
];

export function isBlockedSandboxTag(name: string): boolean {
  const lower = _ReflectApply(_StringToLowerCase, name, []);
  const colon = _ReflectApply(_StringLastIndexOf, lower, [":"]);
  const local = colon >= 0 ? _ReflectApply(_StringSlice, lower, [colon + 1]) : lower;
  return _ReflectApply(_SetHas, BLOCKED_SANDBOX_TAGS, [local]);
}

export interface UntrustedFrameSandboxOptions {
  /** Human-readable context name for thrown errors (e.g. "the Strudel frame"). */
  label?: string;
  /** Additional global identifiers to lock to `undefined` (e.g. `initStrudel` or Web Audio APIs in Hydra). */
  extraBlockedGlobals?: readonly string[];
  /** Optional epoch gate plumbed into `Worklet.prototype.addModule` for reused desktop frames. */
  asyncEpoch?: {
    getEpoch: () => number;
    isActive?: () => boolean;
  };
  /** Optional host predicate identifying trusted AudioWorklets exempt from untrusted module-count exhaustion. */
  isTrustedWorklet?: (worklet: unknown) => boolean;
  /** Optional host hook invoked before an untrusted AudioWorklet.addModule() load begins. */
  beforeAddModule?: (worklet: unknown) => void;
  /** Optional same-origin pathname prefix restricting HTTP(S) Worklet.addModule() fetches. */
  allowedSameOriginPrefix?: string;
}

export function lockCustomElementRegistry(label = "this sandboxed frame"): void {
  // Capture and lock CustomElementRegistry.prototype and scoped customElementRegistry getters
  // BEFORE deleting globalThis.customElements / globalThis.CustomElementRegistry so untrusted
  // code cannot reach the live registry via `document.customElementRegistry`,
  // `Element.prototype.customElementRegistry`, or `ShadowRoot.prototype.customElementRegistry`,
  // resurrect `new reg.constructor()`, or install persistent cross-epoch custom elements.
  let ceProto: Record<string, unknown> | null = null;
  if (typeof (globalThis as unknown as { CustomElementRegistry?: { prototype?: Record<string, unknown> } }).CustomElementRegistry === "function") {
    ceProto = (globalThis as unknown as { CustomElementRegistry: { prototype?: Record<string, unknown> } }).CustomElementRegistry.prototype ?? null;
  }
  if (!ceProto && typeof document !== "undefined" && document && typeof document === "object") {
    try {
      const reg = (document as unknown as { customElementRegistry?: unknown }).customElementRegistry;
      if (reg && typeof reg === "object") {
        const proto = _ObjectGetPrototypeOf(reg) as Record<string, unknown> | null;
        if (proto && proto !== _ObjectProto) ceProto = proto;
      }
    } catch {
      /* ignore */
    }
  }
  if (!ceProto && typeof (globalThis as unknown as { customElements?: unknown }).customElements === "object") {
    try {
      const reg = (globalThis as unknown as { customElements?: unknown }).customElements;
      if (reg && typeof reg === "object") {
        const proto = _ObjectGetPrototypeOf(reg) as Record<string, unknown> | null;
        if (proto && proto !== _ObjectProto) ceProto = proto;
      }
    } catch {
      /* ignore */
    }
  }
  if (ceProto) {
    const ceKeys = _ReflectOwnKeys(ceProto);
    for (let ci = 0; ci < ceKeys.length; ci++) {
      const ck = ceKeys[ci];
      if (typeof ck !== "string" || ck === "constructor") continue;
      const cd = _ObjectGetOwnPropertyDescriptor(ceProto, ck);
      if (!cd || cd.configurable === false || typeof cd.value !== "function") continue;
      try {
        _ObjectDefineProperty(ceProto, ck, {
          configurable: false,
          writable: false,
          enumerable: cd.enumerable ?? true,
          value() {
            throw new _Error(`CustomElementRegistry.${ck} is disabled in ${label}.`);
          },
        });
      } catch {
        /* ignore */
      }
    }
    const ctorDesc = _ObjectGetOwnPropertyDescriptor(ceProto, "constructor");
    if (!ctorDesc || ctorDesc.configurable !== false) {
      try {
        _ObjectDefineProperty(ceProto, "constructor", {
          value: undefined,
          writable: false,
          configurable: false,
          enumerable: false,
        });
      } catch {
        /* ignore */
      }
    }
    const sealCerFn = (fn: unknown): void => {
      if (typeof fn !== "function") return;
      const fKeys = _ReflectOwnKeys(fn);
      for (let fi = 0; fi < fKeys.length; fi++) {
        const fk = fKeys[fi];
        const fd = _ObjectGetOwnPropertyDescriptor(fn, fk);
        if (!fd || fd.configurable === false) continue;
        try {
          if ("get" in fd || "set" in fd) {
            _ObjectDefineProperty(fn, fk, { configurable: false, enumerable: fd.enumerable ?? false, get: fd.get, set: fd.set });
          } else {
            _ObjectDefineProperty(fn, fk, { configurable: false, writable: false, enumerable: fd.enumerable ?? false, value: fd.value });
          }
        } catch {
          /* ignore */
        }
      }
      const fpDesc = _ObjectGetOwnPropertyDescriptor(fn, "prototype");
      if (fpDesc && "value" in fpDesc && fpDesc.value && typeof fpDesc.value === "object") {
        try {
          if (_ObjectIsExtensible(fpDesc.value)) _ObjectPreventExtensions(fpDesc.value);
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
    for (let ci = 0; ci < ceKeys.length; ci++) {
      const ck = ceKeys[ci];
      const cd = _ObjectGetOwnPropertyDescriptor(ceProto, ck);
      if (!cd) continue;
      sealCerFn(cd.value);
      sealCerFn(cd.get);
      sealCerFn(cd.set);
      if (cd.configurable === false) continue;
      try {
        if ("get" in cd || "set" in cd) {
          _ObjectDefineProperty(ceProto, ck, {
            configurable: false,
            enumerable: cd.enumerable ?? false,
            get: cd.get,
            set: cd.set,
          });
        } else {
          _ObjectDefineProperty(ceProto, ck, {
            configurable: false,
            writable: false,
            enumerable: cd.enumerable ?? false,
            value: cd.value,
          });
        }
      } catch {
        /* ignore */
      }
    }
    try {
      if (_ObjectIsExtensible(ceProto)) _ObjectPreventExtensions(ceProto);
    } catch {
      /* ignore */
    }
  }
  const cerHosts: Array<object | undefined> = [
    typeof Document !== "undefined" ? Document.prototype : undefined,
    typeof Element !== "undefined" ? Element.prototype : undefined,
    typeof ShadowRoot !== "undefined" ? ShadowRoot.prototype : undefined,
    typeof DocumentFragment !== "undefined" ? DocumentFragment.prototype : undefined,
    typeof Node !== "undefined" ? Node.prototype : undefined,
    typeof document !== "undefined" && document && typeof document === "object" ? document : undefined,
  ];
  const blockedCerGetter = function customElementRegistry() {
    return undefined;
  };
  try {
    if (_ObjectIsExtensible(blockedCerGetter)) _ObjectPreventExtensions(blockedCerGetter);
  } catch {
    /* ignore */
  }
  for (let hi = 0; hi < cerHosts.length; hi++) {
    const hostProto = cerHosts[hi];
    if (!hostProto) continue;
    const cerDesc = _ObjectGetOwnPropertyDescriptor(hostProto, "customElementRegistry");
    if (cerDesc && cerDesc.configurable !== false) {
      try {
        _ObjectDefineProperty(hostProto, "customElementRegistry", {
          configurable: false,
          enumerable: cerDesc.enumerable ?? true,
          get: blockedCerGetter,
        });
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Install idempotent, non-configurable realm and DOM sandbox guards.
 * Safe to invoke even if a host `initScript` already locked a subset of globals/methods.
 */
export function installUntrustedFrameSandbox(opts: UntrustedFrameSandboxOptions = {}): WorkletGuardController | null {
  const label = opts.label ?? "this sandboxed frame";
  const extra = opts.extraBlockedGlobals ?? [];

  const disableGlobal = (key: string) => {
    try {
      // Chromium exposes window.chrome as enumerable and non-configurable.
      // Its value and writability can still be locked in one operation.
      const current = _ObjectGetOwnPropertyDescriptor(globalThis, key);
      _ObjectDefineProperty(globalThis, key, {
        value: undefined,
        writable: false,
        configurable: false,
        enumerable: current?.configurable === false ? current.enumerable : false,
      });
    } catch {
      const desc = _ObjectGetOwnPropertyDescriptor(globalThis, key);
      if (!desc || desc.configurable || desc.get || desc.value !== undefined) {
        throw new _Error(`Unable to disable ${key} in ${label}.`);
      }
    }
  };

  // Capture Worklet / AudioWorklet, Animation, and RemotePlayback prototypes BEFORE disabling
  // globals so reused frames and non-global entry points (e.g. `CSS.paintWorklet`,
  // `HTMLMediaElement.prototype.remote`, `Element.prototype.animate`) remain locked even when
  // their global constructors are deleted.
  let workletBlockedByExtra = false;
  let animationBlockedByExtra = false;
  let customElementsBlockedByExtra = false;
  for (let i = 0; i < extra.length; i++) {
    if (extra[i] === "Worklet") workletBlockedByExtra = true;
    if (extra[i] === "Animation") animationBlockedByExtra = true;
    if (extra[i] === "CustomElementRegistry" || extra[i] === "customElements") customElementsBlockedByExtra = true;
  }
  if (typeof (globalThis as unknown as { Animation?: { prototype?: Record<string, unknown> } }).Animation === "function") {
    const proto = (globalThis as unknown as { Animation: { prototype?: Record<string, unknown> } }).Animation.prototype ?? null;
    if (proto) {
      _capturedAnimationProto = proto;
      const cancelDesc = _ObjectGetOwnPropertyDescriptor(proto, "cancel");
      if (cancelDesc && typeof cancelDesc.value === "function") {
        _capturedAnimationCancel = cancelDesc.value as (this: unknown) => unknown;
      }
    }
  }
  if (typeof (globalThis as unknown as { RemotePlayback?: { prototype?: Record<string, unknown> } }).RemotePlayback === "function") {
    const proto = (globalThis as unknown as { RemotePlayback: { prototype?: Record<string, unknown> } }).RemotePlayback.prototype ?? null;
    if (proto) _capturedRemotePlaybackProto = proto;
  }
  if (typeof (globalThis as unknown as { MediaStream?: { prototype?: Record<string, unknown> } }).MediaStream === "function") {
    const proto = (globalThis as unknown as { MediaStream: { prototype?: Record<string, unknown> } }).MediaStream.prototype ?? null;
    if (proto) _capturedMediaStreamProto = proto;
  }
  if (typeof (globalThis as unknown as { MediaStreamTrack?: { prototype?: Record<string, unknown> } }).MediaStreamTrack === "function") {
    const proto = (globalThis as unknown as { MediaStreamTrack: { prototype?: Record<string, unknown> } }).MediaStreamTrack.prototype ?? null;
    if (proto) _capturedMediaStreamTrackProto = proto;
  }
  if (typeof (globalThis as unknown as { FontFace?: { prototype?: Record<string, unknown> } }).FontFace === "function") {
    const proto = (globalThis as unknown as { FontFace: { prototype?: Record<string, unknown> } }).FontFace.prototype ?? null;
    if (proto) _capturedFontFaceProto = proto;
  }
  // Seal Highlight's distinct WebIDL iterator prototype (`Highlight Iterator`) BEFORE
  // `DEFAULT_BLOCKED_GLOBALS` deletes `globalThis.Highlight`.
  try {
    const HighlightCtor = (globalThis as unknown as { Highlight?: new () => { entries?: () => unknown } }).Highlight;
    if (typeof HighlightCtor === "function") {
      const hlIter = new HighlightCtor().entries?.();
      const hlIterProto = hlIter && typeof hlIter === "object" ? _ObjectGetPrototypeOf(hlIter) : null;
      if (hlIterProto && hlIterProto !== _ObjectProto) {
        for (const k of _ReflectOwnKeys(hlIterProto)) {
          const d = _ObjectGetOwnPropertyDescriptor(hlIterProto, k);
          if (!d || d.configurable === false) continue;
          try {
            if ("value" in d) {
              if (typeof d.value === "function" && _ObjectIsExtensible(d.value)) _ObjectPreventExtensions(d.value);
              _ObjectDefineProperty(hlIterProto, k, {
                value: d.value,
                writable: false,
                configurable: false,
                enumerable: !!d.enumerable,
              });
            } else {
              _ObjectDefineProperty(hlIterProto, k, {
                get: d.get,
                set: d.set,
                configurable: false,
                enumerable: !!d.enumerable,
              });
            }
          } catch {
            /* ignore */
          }
        }
        if (_ObjectIsExtensible(hlIterProto)) _ObjectPreventExtensions(hlIterProto);
      }
    }
  } catch {
    /* ignore unavailable Highlight */
  }
  if (typeof (globalThis as unknown as { DocumentTimeline?: { prototype?: Record<string, unknown> } }).DocumentTimeline === "function") {
    const proto = (globalThis as unknown as { DocumentTimeline: { prototype?: Record<string, unknown> } }).DocumentTimeline.prototype ?? null;
    if (proto) _capturedDocumentTimelineProto = proto;
  }
  if (typeof (globalThis as unknown as { AnimationTimeline?: { prototype?: Record<string, unknown> } }).AnimationTimeline === "function") {
    const proto = (globalThis as unknown as { AnimationTimeline: { prototype?: Record<string, unknown> } }).AnimationTimeline.prototype ?? null;
    if (proto) _capturedAnimationTimelineProto = proto;
  }
  // Fallback: if `DocumentTimeline` was already removed from globalThis, capture its prototype
  // from `document.timeline` before sealing.
  if (!_capturedDocumentTimelineProto && typeof document !== "undefined" && document && typeof document === "object") {
    try {
      const tl = (document as unknown as { timeline?: unknown }).timeline;
      if (tl && typeof tl === "object") {
        const tlProto = _ObjectGetPrototypeOf(tl) as Record<string, unknown> | null;
        if (tlProto && tlProto !== _ObjectProto) {
          _capturedDocumentTimelineProto = tlProto;
          const parentProto = _ObjectGetPrototypeOf(tlProto) as Record<string, unknown> | null;
          if (!_capturedAnimationTimelineProto && parentProto && parentProto !== _ObjectProto) {
            _capturedAnimationTimelineProto = parentProto;
          }
        }
      }
    } catch {
      /* ignore */
    }
  }
  // Lock FontFace.prototype BEFORE `DEFAULT_BLOCKED_GLOBALS` deletes `globalThis.FontFace` so
  // CSS `@font-face` rules (which still populate `document.fonts`) cannot resurrect the FontFace
  // constructor via `[...document.fonts][0].constructor`, invoke ungated `load()`/`loaded`
  // Promises across epochs, or smuggle cross-epoch state on an unsealed `FontFace.prototype`.
  const sealProtoFn = (fn: unknown): void => {
    if (typeof fn !== "function") return;
    const fKeys = _ReflectOwnKeys(fn);
    for (let fi = 0; fi < fKeys.length; fi++) {
      const fk = fKeys[fi];
      const fd = _ObjectGetOwnPropertyDescriptor(fn, fk);
      if (!fd || fd.configurable === false) continue;
      try {
        if ("get" in fd || "set" in fd) {
          _ObjectDefineProperty(fn, fk, {
            configurable: false,
            enumerable: fd.enumerable ?? false,
            get: fd.get,
            set: fd.set,
          });
        } else {
          _ObjectDefineProperty(fn, fk, {
            configurable: false,
            writable: false,
            enumerable: fd.enumerable ?? false,
            value: fd.value,
          });
        }
      } catch {
        /* ignore */
      }
    }
    const fpDesc = _ObjectGetOwnPropertyDescriptor(fn, "prototype");
    if (fpDesc && "value" in fpDesc && fpDesc.value && typeof fpDesc.value === "object") {
      const fpKeys = _ReflectOwnKeys(fpDesc.value);
      for (let pi = 0; pi < fpKeys.length; pi++) {
        const pk = fpKeys[pi];
        const pd = _ObjectGetOwnPropertyDescriptor(fpDesc.value, pk);
        if (!pd || pd.configurable === false) continue;
        try {
          if ("get" in pd || "set" in pd) {
            _ObjectDefineProperty(fpDesc.value, pk, {
              configurable: false,
              enumerable: pd.enumerable ?? false,
              get: pd.get,
              set: pd.set,
            });
          } else {
            _ObjectDefineProperty(fpDesc.value, pk, {
              configurable: false,
              writable: false,
              enumerable: pd.enumerable ?? false,
              value: pd.value,
            });
          }
        } catch {
          /* ignore */
        }
      }
      try {
        if (_ObjectIsExtensible(fpDesc.value)) _ObjectPreventExtensions(fpDesc.value);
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
  const sealCapturedProto = (
    proto: Record<string, unknown> | null,
    scrubConstructor: boolean,
    skipOnHandlers = false,
  ): void => {
    if (!proto) return;
    if (scrubConstructor) {
      const ctorDesc = _ObjectGetOwnPropertyDescriptor(proto, "constructor");
      if (!ctorDesc || ctorDesc.configurable !== false) {
        try {
          _ObjectDefineProperty(proto, "constructor", {
            value: undefined,
            writable: false,
            configurable: false,
            enumerable: false,
          });
        } catch {
          /* ignore */
        }
      }
    }
    const keys = _ReflectOwnKeys(proto);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const d = _ObjectGetOwnPropertyDescriptor(proto, k);
      if (!d) continue;
      // Seal method and accessor Function objects even on non-configurable descriptors (and on
      // deferred `on*` handlers before `installScopedEventListeners()` wraps and locks them) so
      // detached/deleted-global prototypes (e.g. `FontFace.prototype`, `RemotePlayback.prototype`)
      // cannot retain cross-epoch expandos.
      sealProtoFn(d.value);
      sealProtoFn(d.get);
      sealProtoFn(d.set);
      if (skipOnHandlers && typeof k === "string" && k.length > 2 && _ReflectApply(_StringStartsWith, k, ["on"])) {
        continue;
      }
      if (d.configurable === false) continue;
      try {
        if ("get" in d || "set" in d) {
          _ObjectDefineProperty(proto, k, {
            configurable: false,
            enumerable: d.enumerable ?? false,
            get: d.get,
            set: d.set,
          });
        } else {
          _ObjectDefineProperty(proto, k, {
            configurable: false,
            writable: false,
            enumerable: d.enumerable ?? false,
            value: d.value,
          });
        }
      } catch {
        /* ignore */
      }
    }
    try {
      if (_ObjectIsExtensible(proto)) _ObjectPreventExtensions(proto);
    } catch {
      /* ignore */
    }
  };
  if (_capturedFontFaceProto) {
    const loadDesc = _ObjectGetOwnPropertyDescriptor(_capturedFontFaceProto, "load");
    if (loadDesc && loadDesc.configurable !== false) {
      try {
        _ObjectDefineProperty(_capturedFontFaceProto, "load", {
          configurable: false,
          writable: false,
          enumerable: loadDesc.enumerable ?? true,
          value() {
            throw new _Error(`FontFace.load is disabled in ${label}.`);
          },
        });
      } catch {
        /* ignore */
      }
    }
    const loadedDesc = _ObjectGetOwnPropertyDescriptor(_capturedFontFaceProto, "loaded");
    if (loadedDesc && loadedDesc.configurable !== false) {
      try {
        _ObjectDefineProperty(_capturedFontFaceProto, "loaded", {
          configurable: false,
          enumerable: loadedDesc.enumerable ?? true,
          get() {
            throw new _Error(`FontFace.loaded is disabled in ${label}.`);
          },
        });
      } catch {
        /* ignore */
      }
    }
    sealCapturedProto(_capturedFontFaceProto, true);
  }
  sealCapturedProto(_capturedDocumentTimelineProto, true);
  if (_capturedAnimationTimelineProto) {
    const playDesc = _ObjectGetOwnPropertyDescriptor(_capturedAnimationTimelineProto, "play");
    if (playDesc && playDesc.configurable !== false) {
      try {
        _ObjectDefineProperty(_capturedAnimationTimelineProto, "play", {
          configurable: false,
          writable: false,
          enumerable: playDesc.enumerable ?? true,
          value() {
            throw new _Error(`AnimationTimeline.play is disabled in ${label}.`);
          },
        });
      } catch {
        /* ignore */
      }
    }
    sealCapturedProto(_capturedAnimationTimelineProto, false);
  }
  for (const tlName of ["ScrollTimeline", "ViewTimeline"] as const) {
    const tlCtor = (globalThis as Record<string, unknown>)[tlName];
    const tlProto =
      typeof tlCtor === "function" ? ((tlCtor as { prototype?: Record<string, unknown> }).prototype ?? null) : null;
    if (tlProto && typeof tlProto === "object") {
      sealCapturedProto(tlProto, true);
    }
  }
  if (animationBlockedByExtra) {
    // Seal Animation / CSSAnimation / CSSTransition prototypes (scrubbing `.constructor` while
    // preserving `on*` handlers until `installScopedEventListeners()` wraps and locks them)
    // BEFORE `REUSED_FRAME_BLOCKED_OBSERVERS` deletes their global constructors.
    sealCapturedProto(_capturedAnimationProto, true, true);
    for (const animName of ["CSSAnimation", "CSSTransition"] as const) {
      const animCtor = (globalThis as Record<string, unknown>)[animName];
      const animProto =
        typeof animCtor === "function" ? ((animCtor as { prototype?: Record<string, unknown> }).prototype ?? null) : null;
      if (animProto && typeof animProto === "object") {
        sealCapturedProto(animProto, true, true);
      }
    }
  }
  // Lock & seal SharedStorage / IdleDetector / Generic Sensor / WebAuthn / FedCM / Capture /
  // Push / BackgroundFetch / Presentation / Observable constructors and prototypes BEFORE deleting
  // their globals so static or prototype methods cannot invoke unkillable cross-epoch browser-IPC
  // Promises or retain cross-epoch expandos.
  for (const blockedCtorName of [
    "SharedStorage",
    "SharedStorageWorklet",
    "IdleDetector",
    "Sensor",
    "PublicKeyCredential",
    "Credential",
    "CredentialsContainer",
    "DigitalCredential",
    "IdentityCredential",
    "IdentityProvider",
    "CropTarget",
    "RestrictionTarget",
    "Observable",
    "BackgroundFetchManager",
    "PushManager",
    "PresentationRequest",
    "ElementImage",
    "Gamepad",
    "GamepadHapticActuator",
    "ModelContext",
    "ModelContextClient",
    "ContactsManager",
    "HandwritingRecognizer",
    "TimelineTrigger",
  ] as const) {
    const blockedCtor = (globalThis as Record<string, unknown>)[blockedCtorName];
    const blockedProto =
      typeof blockedCtor === "function"
        ? ((blockedCtor as { prototype?: Record<string, unknown> }).prototype ?? null)
        : null;
    if (blockedProto && typeof blockedProto === "object") {
      const pKeys = _ReflectOwnKeys(blockedProto);
      for (let pi = 0; pi < pKeys.length; pi++) {
        const pk = pKeys[pi];
        if (typeof pk !== "string" || pk === "constructor") continue;
        const pd = _ObjectGetOwnPropertyDescriptor(blockedProto, pk);
        if (!pd || pd.configurable === false || typeof pd.value !== "function") continue;
        try {
          _ObjectDefineProperty(blockedProto, pk, {
            configurable: false,
            writable: false,
            enumerable: pd.enumerable ?? true,
            value() {
              throw new _Error(`${blockedCtorName}.${pk} is disabled in ${label}.`);
            },
          });
        } catch {
          /* ignore */
        }
      }
      sealCapturedProto(blockedProto, true);
    }
    if (typeof blockedCtor === "function") {
      const staticKeys = _ReflectOwnKeys(blockedCtor);
      for (let si = 0; si < staticKeys.length; si++) {
        const sk = staticKeys[si];
        if (typeof sk !== "string" || sk === "prototype" || sk === "name" || sk === "length") continue;
        const sd = _ObjectGetOwnPropertyDescriptor(blockedCtor, sk);
        if (!sd || sd.configurable === false || typeof sd.value !== "function") continue;
        try {
          _ObjectDefineProperty(blockedCtor, sk, {
            configurable: false,
            writable: false,
            enumerable: sd.enumerable ?? true,
            value() {
              throw new _Error(`${blockedCtorName}.${sk} is disabled in ${label}.`);
            },
          });
        } catch {
          /* ignore */
        }
      }
      sealProtoFn(blockedCtor);
    }
  }
  // Lock DataTransferItem.prototype.getAsString() (which queues an untracked browser macrotask
  // bypassing epoch-scoped timers) and TrustedTypePolicyFactory.prototype.createPolicy() (which
  // can install an irrevocable document-wide `"default"` policy) BEFORE deleting their globals.
  const dtItemProto =
    _capturedDataTransferItemProto ??
    (typeof (globalThis as unknown as { DataTransferItem?: { prototype?: Record<string, unknown> } }).DataTransferItem === "function"
      ? ((globalThis as unknown as { DataTransferItem: { prototype?: Record<string, unknown> } }).DataTransferItem.prototype ?? null)
      : null);
  if (dtItemProto) {
    const gasDesc = _ObjectGetOwnPropertyDescriptor(dtItemProto, "getAsString");
    if (gasDesc && gasDesc.configurable !== false) {
      try {
        _ObjectDefineProperty(dtItemProto, "getAsString", {
          configurable: false,
          writable: false,
          enumerable: gasDesc.enumerable ?? true,
          value() {
            throw new _Error(`DataTransferItem.getAsString is disabled in ${label}.`);
          },
        });
      } catch {
        /* ignore */
      }
    }
    sealCapturedProto(dtItemProto, true);
  }
  const ttFactoryProto =
    _capturedTrustedTypePolicyFactoryProto ??
    (typeof (globalThis as unknown as { TrustedTypePolicyFactory?: { prototype?: Record<string, unknown> } }).TrustedTypePolicyFactory === "function"
      ? ((globalThis as unknown as { TrustedTypePolicyFactory: { prototype?: Record<string, unknown> } }).TrustedTypePolicyFactory.prototype ?? null)
      : null);
  if (ttFactoryProto) {
    const cpDesc = _ObjectGetOwnPropertyDescriptor(ttFactoryProto, "createPolicy");
    if (cpDesc && cpDesc.configurable !== false) {
      try {
        _ObjectDefineProperty(ttFactoryProto, "createPolicy", {
          configurable: false,
          writable: false,
          enumerable: cpDesc.enumerable ?? true,
          value() {
            throw new _Error(`TrustedTypePolicyFactory.createPolicy is disabled in ${label}.`);
          },
        });
      } catch {
        /* ignore */
      }
    }
    sealCapturedProto(ttFactoryProto, true);
  }
  if (_capturedRemotePlaybackProto) {
    for (const rpMethod of ["watchAvailability", "cancelWatchAvailability", "prompt"] as const) {
      const rpDesc = _ObjectGetOwnPropertyDescriptor(_capturedRemotePlaybackProto, rpMethod);
      if (rpDesc && typeof rpDesc.value === "function" && rpDesc.configurable !== false) {
        try {
          _ObjectDefineProperty(_capturedRemotePlaybackProto, rpMethod, {
            configurable: false,
            writable: false,
            enumerable: rpDesc.enumerable ?? true,
            value() {
              throw new _Error(`RemotePlayback.${rpMethod} is disabled in ${label}.`);
            },
          });
        } catch {
          /* ignore */
        }
      }
    }
    sealCapturedProto(_capturedRemotePlaybackProto, true, true);
  }
  if (customElementsBlockedByExtra) {
    lockCustomElementRegistry(label);
  }
  if (animationBlockedByExtra && typeof Element !== "undefined") {
    // Disable Element.prototype.animate BEFORE installGraphicsAllocationGuards() runs so the
    // graphics wrapper cannot claim the property non-configurably ahead of reused-frame teardown.
    const animDesc = _ObjectGetOwnPropertyDescriptor(Element.prototype, "animate");
    if (animDesc && animDesc.configurable !== false) {
      try {
        _ObjectDefineProperty(Element.prototype, "animate", {
          configurable: false,
          writable: false,
          enumerable: animDesc.enumerable ?? true,
          value() {
            throw new _Error(`Element.prototype.animate() is disabled in ${label}.`);
          },
        });
      } catch {
        /* ignore */
      }
    }
  }
  const workletProtoBeforeDisable =
    typeof (globalThis as { Worklet?: { prototype?: object } }).Worklet === "function"
      ? (globalThis as unknown as { Worklet: { prototype: object } }).Worklet.prototype
      : undefined;
  const audioWorkletProtoBeforeDisable =
    typeof AudioWorklet !== "undefined" ? AudioWorklet.prototype : undefined;

  let workletController: WorkletGuardController | null = null;
  if (workletBlockedByExtra) {
    const lockDisabledAddModule = (proto: object | undefined) => {
      if (!proto) return;
      const d = _ObjectGetOwnPropertyDescriptor(proto, "addModule");
      if (!d || d.configurable === false) return;
      _ObjectDefineProperty(proto, "addModule", {
        configurable: false,
        writable: false,
        enumerable: d.enumerable ?? true,
        value() {
          throw new _Error(`Worklet.addModule is disabled in ${label}.`);
        },
      });
    };
    lockDisabledAddModule(workletProtoBeforeDisable);
    lockDisabledAddModule(audioWorkletProtoBeforeDisable);
    if (audioWorkletProtoBeforeDisable) {
      const portDesc = _ObjectGetOwnPropertyDescriptor(audioWorkletProtoBeforeDisable, "port");
      if (portDesc && portDesc.configurable !== false) {
        const origPortGet = portDesc.get;
        _ObjectDefineProperty(audioWorkletProtoBeforeDisable, "port", {
          configurable: false,
          enumerable: portDesc.enumerable ?? true,
          get() {
            if (typeof origPortGet === "function") _ReflectApply(origPortGet, this, []);
            return undefined;
          },
        });
      }
    }
  } else {
    // Harden Worklet.prototype.addModule (inherited by AudioWorklet.prototype) using the shared
    // single-fetch transitive graph guard (`shared/worklet-guard.ts`) BEFORE disabling globals.
    workletController = installWorkletAddModuleGuard(createWorkletModuleAnalyzer, {
      label,
      prelude: WORKLET_LOCKDOWN_PRELUDE,
      asyncEpoch: opts.asyncEpoch,
      isTrustedWorklet: opts.isTrustedWorklet,
      beforeAddModule: opts.beforeAddModule,
      allowedSameOriginPrefix: opts.allowedSameOriginPrefix,
    });
  }

  for (let i = 0; i < DEFAULT_BLOCKED_GLOBALS.length; i++) {
    disableGlobal(DEFAULT_BLOCKED_GLOBALS[i]);
  }
  for (let i = 0; i < extra.length; i++) {
    disableGlobal(extra[i]);
  }

  // Capture any pre-existing ServiceWorker controller/registrations BEFORE locking Navigator.prototype.serviceWorker.
  // Primary mitigation lives at the trusted host boundary (`serviceWorkers: "block"`, ephemeral partition, or
  // origin-scoped `clearStorageData({ storages: ["serviceworkers"] })` before loading the frame); this provides
  // fail-closed defense in depth if a frame ever loads under an active worker.
  let activeServiceWorkerController = false;
  if (typeof Navigator !== "undefined") {
    const swDesc = _ObjectGetOwnPropertyDescriptor(Navigator.prototype, "serviceWorker");
    let swContainer: ServiceWorkerContainer | undefined;
    if (swDesc?.get && typeof navigator !== "undefined") {
      try {
        swContainer = _ReflectApply(swDesc.get, navigator, []) as ServiceWorkerContainer | undefined;
      } catch {
        swContainer = undefined;
      }
    }
    if (swContainer && typeof ServiceWorkerContainer !== "undefined") {
      const ctrlGet = _ObjectGetOwnPropertyDescriptor(ServiceWorkerContainer.prototype, "controller")?.get;
      if (ctrlGet) {
        try {
          activeServiceWorkerController = _ReflectApply(ctrlGet, swContainer, []) != null;
        } catch {
          activeServiceWorkerController = false;
        }
      }
      // Selectively unregister ONLY registrations scoped strictly under this sandbox route's directory
      // (never root "/" on a shared origin, avoiding removal of unrelated application workers).
      const getRegs = _ObjectGetOwnPropertyDescriptor(ServiceWorkerContainer.prototype, "getRegistrations")?.value;
      const scopeGet =
        typeof ServiceWorkerRegistration !== "undefined"
          ? _ObjectGetOwnPropertyDescriptor(ServiceWorkerRegistration.prototype, "scope")?.get
          : undefined;
      const unregFn =
        typeof ServiceWorkerRegistration !== "undefined"
          ? _ObjectGetOwnPropertyDescriptor(ServiceWorkerRegistration.prototype, "unregister")?.value
          : undefined;
      if (
        typeof getRegs === "function" &&
        scopeGet &&
        typeof unregFn === "function" &&
        _URL &&
        typeof location !== "undefined" &&
        typeof location.href === "string"
      ) {
        try {
          const curUrl = new _URL(location.href);
          const curPath = curUrl.pathname;
          const lastSlash = _ReflectApply(_StringLastIndexOf, curPath, ["/"]);
          const sandboxDir = lastSlash > 0 ? _ReflectApply(_StringSlice, curPath, [0, lastSlash + 1]) : "/";
          if (sandboxDir !== "/") {
            const p = _ReflectApply(getRegs, swContainer, []) as Promise<readonly ServiceWorkerRegistration[]>;
            if (p && typeof p.then === "function") {
              p.then((regs) => {
                for (let i = 0; i < regs.length; i++) {
                  try {
                    const scopeUrl = new _URL(_String(_ReflectApply(scopeGet, regs[i], [])));
                    if (
                      scopeUrl.origin === curUrl.origin &&
                      _ReflectApply(_StringStartsWith, scopeUrl.pathname, [sandboxDir])
                    ) {
                      void _ReflectApply(unregFn, regs[i], []);
                    }
                  } catch {
                    /* ignore */
                  }
                }
              }).catch(() => {});
            }
          }
        } catch {
          /* ignore */
        }
      }
    }
    if (swDesc && swDesc.configurable !== false) {
      _ObjectDefineProperty(Navigator.prototype, "serviceWorker", {
        configurable: false,
        enumerable: swDesc.enumerable ?? true,
        get() {
          return undefined;
        },
      });
    }
  }
  if (typeof ServiceWorkerContainer !== "undefined") {
    const regDesc = _ObjectGetOwnPropertyDescriptor(ServiceWorkerContainer.prototype, "register");
    if (regDesc && typeof regDesc.value === "function" && regDesc.configurable !== false) {
      _ObjectDefineProperty(ServiceWorkerContainer.prototype, "register", {
        configurable: false,
        writable: false,
        enumerable: regDesc.enumerable ?? true,
        value() {
          throw new _Error(`ServiceWorker registration is disabled in ${label}.`);
        },
      });
    }
  }

  if (typeof Navigator !== "undefined") {
    for (let i = 0; i < BLOCKED_NAVIGATOR_GETTERS.length; i++) {
      const prop = BLOCKED_NAVIGATOR_GETTERS[i];
      const navDesc = _ObjectGetOwnPropertyDescriptor(Navigator.prototype, prop);
      if (navDesc && navDesc.configurable !== false) {
        _ObjectDefineProperty(Navigator.prototype, prop, {
          configurable: false,
          enumerable: navDesc.enumerable ?? true,
          get() {
            return undefined;
          },
        });
      }
    }
    const beaconDesc = _ObjectGetOwnPropertyDescriptor(Navigator.prototype, "sendBeacon");
    if (beaconDesc && typeof beaconDesc.value === "function" && beaconDesc.configurable !== false) {
      _ObjectDefineProperty(Navigator.prototype, "sendBeacon", {
        configurable: false,
        writable: false,
        enumerable: beaconDesc.enumerable ?? true,
        value() {
          return false;
        },
      });
    }
    const midiDesc = _ObjectGetOwnPropertyDescriptor(Navigator.prototype, "requestMIDIAccess");
    if (midiDesc && typeof midiDesc.value === "function" && midiDesc.configurable !== false) {
      _ObjectDefineProperty(Navigator.prototype, "requestMIDIAccess", {
        configurable: false,
        writable: false,
        enumerable: midiDesc.enumerable ?? true,
        value() {
          throw new _Error(`Web MIDI is disabled in ${label}.`);
        },
      });
    }
  }
  if (typeof Performance !== "undefined") {
    const memDesc = _ObjectGetOwnPropertyDescriptor(Performance.prototype, "measureUserAgentSpecificMemory");
    if (memDesc && memDesc.configurable !== false) {
      _ObjectDefineProperty(Performance.prototype, "measureUserAgentSpecificMemory", {
        configurable: false,
        writable: false,
        enumerable: memDesc.enumerable ?? true,
        value() {
          throw new _Error(`Performance.measureUserAgentSpecificMemory is disabled in ${label}.`);
        },
      });
    }
  }

  // Disable synchronous popups (`window.open`) and blocking OS modal/print dialogs (`alert`/`confirm`/`prompt`/`print`).
  const lockWindowFn = (target: object | undefined, prop: string, returnValue: unknown) => {
    if (!target) return;
    const desc = _ObjectGetOwnPropertyDescriptor(target, prop);
    if (!desc || desc.configurable === false) return;
    _ObjectDefineProperty(target, prop, {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value() {
        return returnValue;
      },
    });
  };
  const winTargets: Array<object | undefined> = [globalThis, typeof Window !== "undefined" ? Window.prototype : undefined];
  for (let i = 0; i < winTargets.length; i++) {
    const t = winTargets[i];
    lockWindowFn(t, "open", null);
    lockWindowFn(t, "alert", undefined);
    lockWindowFn(t, "confirm", false);
    lockWindowFn(t, "prompt", null);
    lockWindowFn(t, "print", undefined);
  }

  // Disable Document.prototype.cookie so untrusted scripts cannot persist cookies on loopback origins,
  // and disable Promise-returning storage-access, fullscreen, pointer-lock, and screen-orientation
  // lock APIs that settle asynchronously on browser IPC macrotask queues across reused-frame epochs.
  if (typeof Document !== "undefined") {
    const cookieDesc = _ObjectGetOwnPropertyDescriptor(Document.prototype, "cookie");
    if (cookieDesc && cookieDesc.configurable !== false) {
      _ObjectDefineProperty(Document.prototype, "cookie", {
        configurable: false,
        enumerable: cookieDesc.enumerable ?? true,
        get() {
          return "";
        },
        set() {
          throw new _Error(`Cookies are disabled in ${label}.`);
        },
      });
    }
    for (const docMethod of [
      "hasStorageAccess",
      "hasUnpartitionedCookieAccess",
      "requestStorageAccess",
      "requestStorageAccessFor",
      "exitFullscreen",
      "webkitExitFullscreen",
      "webkitCancelFullScreen",
      "exitPointerLock",
      "webkitExitPointerLock",
      "exitPictureInPicture",
      "browsingTopics",
      "hasPrivateToken",
      "hasRedemptionRecord",
      "ariaNotify",
    ] as const) {
      const mDesc = _ObjectGetOwnPropertyDescriptor(Document.prototype, docMethod);
      if (mDesc && mDesc.configurable !== false) {
        _ObjectDefineProperty(Document.prototype, docMethod, {
          configurable: false,
          writable: false,
          enumerable: mDesc.enumerable ?? true,
          value() {
            throw new _Error(`Document.prototype.${docMethod} is disabled in ${label}.`);
          },
        });
      }
    }
    const xmlStandaloneDesc = _ObjectGetOwnPropertyDescriptor(Document.prototype, "xmlStandalone");
    if (xmlStandaloneDesc && xmlStandaloneDesc.configurable !== false) {
      _ObjectDefineProperty(Document.prototype, "xmlStandalone", {
        configurable: false,
        enumerable: xmlStandaloneDesc.enumerable ?? true,
        get() {
          return false;
        },
        set() {
          throw new _Error(`Document.prototype.xmlStandalone is disabled in ${label}.`);
        },
      });
    }
    const xmlVersionDesc = _ObjectGetOwnPropertyDescriptor(Document.prototype, "xmlVersion");
    if (xmlVersionDesc && xmlVersionDesc.configurable !== false) {
      _ObjectDefineProperty(Document.prototype, "xmlVersion", {
        configurable: false,
        enumerable: xmlVersionDesc.enumerable ?? true,
        get() {
          return null;
        },
        set() {
          throw new _Error(`Document.prototype.xmlVersion is disabled in ${label}.`);
        },
      });
    }
  }
  if (typeof Element !== "undefined") {
    for (const elMethod of ["requestFullscreen", "webkitRequestFullscreen", "webkitRequestFullScreen", "requestPointerLock", "ariaNotify"] as const) {
      const mDesc = _ObjectGetOwnPropertyDescriptor(Element.prototype, elMethod);
      if (mDesc && mDesc.configurable !== false) {
        _ObjectDefineProperty(Element.prototype, elMethod, {
          configurable: false,
          writable: false,
          enumerable: mDesc.enumerable ?? true,
          value() {
            throw new _Error(`Element.prototype.${elMethod} is disabled in ${label}.`);
          },
        });
      }
    }
    const attachShadowDesc = _ObjectGetOwnPropertyDescriptor(Element.prototype, "attachShadow");
    if (attachShadowDesc && attachShadowDesc.configurable !== false) {
      _ObjectDefineProperty(Element.prototype, "attachShadow", {
        configurable: false,
        writable: false,
        enumerable: attachShadowDesc.enumerable ?? true,
        value() {
          throw new _Error(`${label} disables Element.prototype.attachShadow().`);
        },
      });
    }
    // Disable ARIAMixin element-reflection accessors (`ariaActionsElements`, `ariaControlsElements`, etc.)
    // because Blink stores element references in internal C++ rare-data slots that can survive
    // content-attribute removal across reused-frame epoch resets.
    const ariaElementProps = new _Set<string>([
      "ariaActionsElements",
      "ariaActiveDescendantElement",
      "ariaControlsElements",
      "ariaDescribedByElements",
      "ariaDetailsElements",
      "ariaErrorMessageElements",
      "ariaFlowToElements",
      "ariaLabelledByElements",
      "ariaOwnsElements",
    ]);
    for (const hostInfo of [
      { proto: Element.prototype as unknown as Record<string, unknown>, name: "Element" },
      ...(typeof ElementInternals !== "undefined" && ElementInternals?.prototype
        ? [{ proto: ElementInternals.prototype as unknown as Record<string, unknown>, name: "ElementInternals" }]
        : []),
    ]) {
      for (const propName of _ObjectGetOwnPropertyNames(hostInfo.proto)) {
        if (/^aria.*Elements?$/.test(propName)) _ReflectApply(_SetAdd, ariaElementProps, [propName]);
      }
      for (const propName of ariaElementProps) {
        const desc = _ObjectGetOwnPropertyDescriptor(hostInfo.proto, propName);
        if (desc && desc.configurable !== false) {
          _ObjectDefineProperty(hostInfo.proto, propName, {
            configurable: false,
            enumerable: desc.enumerable ?? true,
            get() {
              return null;
            },
            set() {
              throw new _Error(`${hostInfo.name}.prototype.${propName} is disabled in ${label}.`);
            },
          });
        }
      }
    }
  }
  // Disable `HTMLOrSVGElement.nonce` on HTMLElement/SVGElement/MathMLElement prototypes because
  // WHATWG CSP nonce hiding stores arbitrary strings in an internal C++ slot without creating a
  // `nonce` content attribute, allowing unbounded cross-epoch covert channels on baseline DOM nodes.
  for (const ctorInfo of [
    { ctor: typeof HTMLElement === "function" ? HTMLElement : undefined, name: "HTMLElement" },
    { ctor: typeof SVGElement === "function" ? SVGElement : undefined, name: "SVGElement" },
    { ctor: typeof MathMLElement === "function" ? MathMLElement : undefined, name: "MathMLElement" },
  ]) {
    const proto = ctorInfo.ctor?.prototype as Record<string, unknown> | undefined;
    if (!proto) continue;
    const nonceDesc = _ObjectGetOwnPropertyDescriptor(proto, "nonce");
    if (nonceDesc && nonceDesc.configurable !== false) {
      _ObjectDefineProperty(proto, "nonce", {
        configurable: false,
        enumerable: nonceDesc.enumerable ?? true,
        get() {
          return "";
        },
        set() {
          throw new _Error(`${ctorInfo.name}.prototype.nonce is disabled in ${label}.`);
        },
      });
    }
  }
  if (typeof ScreenOrientation !== "undefined") {
    const lockDesc = _ObjectGetOwnPropertyDescriptor(ScreenOrientation.prototype, "lock");
    if (lockDesc && lockDesc.configurable !== false) {
      _ObjectDefineProperty(ScreenOrientation.prototype, "lock", {
        configurable: false,
        writable: false,
        enumerable: lockDesc.enumerable ?? true,
        value() {
          throw new _Error(`ScreenOrientation.prototype.lock is disabled in ${label}.`);
        },
      });
    }
  }

  // Worklet.prototype.addModule was already hardened/disabled above before `extraBlockedGlobals` ran.
  // Also disable CSS Worklets (`CSS.paintWorklet`, `CSS.layoutWorklet`, `CSS.animationWorklet`) so
  // frames that keep `AudioWorklet` cannot spawn unguarded `PaintWorkletGlobalScope` contexts.
  if (typeof CSS !== "undefined" && CSS && (typeof CSS === "object" || typeof CSS === "function")) {
    for (const key of ["paintWorklet", "layoutWorklet", "animationWorklet", "highlights"] as const) {
      const desc = _ObjectGetOwnPropertyDescriptor(CSS, key);
      if (desc && desc.configurable === false) continue;
      try {
        _ObjectDefineProperty(CSS, key, {
          value: undefined,
          writable: false,
          configurable: false,
          enumerable: false,
        });
      } catch {
        /* ignore non-configurable CSS property */
      }
    }
  }

  const origNodeTypeGet =
    typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "nodeType")?.get : undefined;
  const origNodeTextContentGet =
    typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "textContent")?.get : undefined;
  const origNodeParentElementGet =
    typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "parentElement")?.get : undefined;
  const origNodeParentNodeGet =
    typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "parentNode")?.get : undefined;
  const origShadowRootHostGet =
    typeof ShadowRoot !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ShadowRoot.prototype, "host")?.get : undefined;
  // Disable native OS picker dialogs (`showPicker()`, `<input type="file">`, and `<input>`/`<label>` activation via `.click()`).
  if (typeof HTMLInputElement !== "undefined") {
    const pickerDesc = _ObjectGetOwnPropertyDescriptor(HTMLInputElement.prototype, "showPicker");
    if (pickerDesc && typeof pickerDesc.value === "function" && pickerDesc.configurable !== false) {
      _ObjectDefineProperty(HTMLInputElement.prototype, "showPicker", {
        configurable: false,
        writable: false,
        enumerable: pickerDesc.enumerable ?? true,
        value() {
          throw new _Error(`HTMLInputElement.prototype.showPicker is disabled in ${label}.`);
        },
      });
    }
  }
  if (typeof HTMLSelectElement !== "undefined") {
    const pickerDesc = _ObjectGetOwnPropertyDescriptor(HTMLSelectElement.prototype, "showPicker");
    if (pickerDesc && typeof pickerDesc.value === "function" && pickerDesc.configurable !== false) {
      _ObjectDefineProperty(HTMLSelectElement.prototype, "showPicker", {
        configurable: false,
        writable: false,
        enumerable: pickerDesc.enumerable ?? true,
        value() {
          throw new _Error(`HTMLSelectElement.prototype.showPicker is disabled in ${label}.`);
        },
      });
    }
  }
  const origInputTypeDesc =
    typeof HTMLInputElement !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(HTMLInputElement.prototype, "type")
      : undefined;
  const origInputTypeGet = origInputTypeDesc?.get;
  if (origInputTypeDesc?.get && origInputTypeDesc.set && origInputTypeDesc.configurable !== false) {
    const origGet = origInputTypeDesc.get;
    const origSet = origInputTypeDesc.set;
    _ObjectDefineProperty(HTMLInputElement.prototype, "type", {
      configurable: false,
      enumerable: origInputTypeDesc.enumerable ?? true,
      get() {
        return _ReflectApply(origGet, this, []);
      },
      set(value: unknown) {
        const str = _String(value);
        const norm = _ReflectApply(_StringTrim, _ReflectApply(_StringToLowerCase, str, []), []) as string;
        if (norm === "file") {
          throw new _Error(`Setting HTMLInputElement.type to "file" is disabled in ${label}.`);
        }
        _ReflectApply(origSet, this, [str]);
      },
    });
  }
  const origLabelControlGet =
    typeof HTMLLabelElement !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(HTMLLabelElement.prototype, "control")?.get
      : undefined;
  const origElementAssignedSlotGet =
    typeof Element !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(Element.prototype, "assignedSlot")?.get
      : undefined;
  const origTextAssignedSlotGet =
    typeof Text !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(Text.prototype, "assignedSlot")?.get
      : undefined;
  const isNativeInput = (node: unknown): boolean => {
    if (!origInputTypeGet || !node || typeof node !== "object") return false;
    try {
      _ReflectApply(origInputTypeGet, node, []);
      return true;
    } catch {
      return false;
    }
  };
  const getLabelControl = (node: unknown): unknown => {
    if (!origLabelControlGet || !node || typeof node !== "object") return null;
    try {
      return _ReflectApply(origLabelControlGet, node, []);
    } catch {
      return null;
    }
  };
  const assertNotInputActivationTarget = (start: unknown): void => {
    let cur: unknown = start;
    let depth = 0;
    while (cur && typeof cur === "object" && depth < 512) {
      if (isNativeInput(cur)) {
        throw new _Error(`HTMLInputElement activation is disabled in ${label}.`);
      }
      const ctrl = getLabelControl(cur);
      if (ctrl && isNativeInput(ctrl)) {
        throw new _Error(`HTMLInputElement activation is disabled in ${label}.`);
      }
      let next: unknown = null;
      if (origElementAssignedSlotGet) {
        try {
          next = _ReflectApply(origElementAssignedSlotGet, cur, []);
        } catch {
          next = null;
        }
      }
      if (next == null && origTextAssignedSlotGet) {
        try {
          next = _ReflectApply(origTextAssignedSlotGet, cur, []);
        } catch {
          next = null;
        }
      }
      if (next == null && origNodeParentNodeGet) {
        try {
          next = _ReflectApply(origNodeParentNodeGet, cur, []);
        } catch {
          next = null;
        }
      }
      if (next == null && origShadowRootHostGet) {
        try {
          next = _ReflectApply(origShadowRootHostGet, cur, []);
        } catch {
          next = null;
        }
      }
      cur = next;
      depth++;
    }
    if (cur && typeof cur === "object" && depth >= 512) {
      throw new _Error(`Element activation exceeded maximum ancestor depth in ${label}.`);
    }
  };
  if (typeof HTMLElement !== "undefined") {
    const clickDesc = _ObjectGetOwnPropertyDescriptor(HTMLElement.prototype, "click");
    if (clickDesc && typeof clickDesc.value === "function" && clickDesc.configurable !== false) {
      const origClick = clickDesc.value as (this: unknown) => void;
      _ObjectDefineProperty(HTMLElement.prototype, "click", {
        configurable: false,
        writable: false,
        enumerable: clickDesc.enumerable ?? true,
        value(this: unknown) {
          assertNotInputActivationTarget(this);
          return _ReflectApply(origClick, this, []);
        },
      });
    }
  }
  const origEventTypeGet =
    typeof Event !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Event.prototype, "type")?.get : undefined;
  if (typeof EventTarget !== "undefined" && origEventTypeGet) {
    const dispatchDesc = _ObjectGetOwnPropertyDescriptor(EventTarget.prototype, "dispatchEvent");
    if (dispatchDesc && typeof dispatchDesc.value === "function" && dispatchDesc.configurable !== false) {
      const origDispatchEvent = dispatchDesc.value as (this: unknown, event: Event) => boolean;
      _ObjectDefineProperty(EventTarget.prototype, "dispatchEvent", {
        configurable: false,
        writable: false,
        enumerable: dispatchDesc.enumerable ?? true,
        value(this: unknown, event: Event) {
          let evType: unknown = undefined;
          if (event && typeof event === "object") {
            try {
              evType = _ReflectApply(origEventTypeGet, event, []);
            } catch {
              evType = undefined;
            }
          }
          if (evType === "click" || evType === "DOMActivate") {
            assertNotInputActivationTarget(this);
          }
          return _ReflectApply(origDispatchEvent, this, [event]);
        },
      });
    }
  }
  const origNodeFirstChildGet =
    typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "firstChild")?.get : undefined;
  const origNodeNextSiblingGet =
    typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "nextSibling")?.get : undefined;
  const origElementLocalNameGet =
    typeof Element !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Element.prototype, "localName")?.get : undefined;
  const origElementQuerySelector =
    typeof Element !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Element.prototype, "querySelector")?.value : undefined;
  const origElementQuerySelectorAll =
    typeof Element !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Element.prototype, "querySelectorAll")?.value : undefined;
  const origFragQuerySelector =
    typeof DocumentFragment !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(DocumentFragment.prototype, "querySelector")?.value
      : undefined;
  const origFragQuerySelectorAll =
    typeof DocumentFragment !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(DocumentFragment.prototype, "querySelectorAll")?.value
      : undefined;
  const origDocQuerySelector =
    typeof Document !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Document.prototype, "querySelector")?.value : undefined;
  const origDocQuerySelectorAll =
    typeof Document !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Document.prototype, "querySelectorAll")?.value : undefined;
  const getProtoGetter = (proto: object | undefined, prop: string): (() => unknown) | undefined => {
    let cur: object | null | undefined = proto;
    while (cur) {
      const desc = _ObjectGetOwnPropertyDescriptor(cur, prop);
      if (desc?.get) return desc.get;
      cur = _ObjectGetPrototypeOf(cur);
    }
    return undefined;
  };
  const origRangeStartContainerGet =
    typeof Range !== "undefined" ? getProtoGetter(Range.prototype, "startContainer") : undefined;
  const origRangeStartOffsetGet =
    typeof Range !== "undefined" ? getProtoGetter(Range.prototype, "startOffset") : undefined;
  const origRangeEndContainerGet =
    typeof Range !== "undefined" ? getProtoGetter(Range.prototype, "endContainer") : undefined;
  const origRangeEndOffsetGet =
    typeof Range !== "undefined" ? getProtoGetter(Range.prototype, "endOffset") : undefined;
  const origRangeCommonAncestorGet =
    typeof Range !== "undefined" ? getProtoGetter(Range.prototype, "commonAncestorContainer") : undefined;
  const origSelRangeCountGet =
    typeof Selection !== "undefined" ? getProtoGetter(Selection.prototype, "rangeCount") : undefined;
  const origSelGetRangeAt =
    typeof Selection !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Selection.prototype, "getRangeAt")?.value : undefined;
  const origRangeToString =
    typeof Range !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Range.prototype, "toString")?.value : undefined;

  // Block XMLHttpRequest from parsing HTML/XML into DOM Documents (`responseType = "document"` / `responseXML`),
  // which otherwise creates detached <iframe> or oversized <canvas> elements without touching createElement/DOMParser.
  if (typeof XMLHttpRequest !== "undefined") {
    const xhrProto = XMLHttpRequest.prototype;
    const rtDesc = _ObjectGetOwnPropertyDescriptor(xhrProto, "responseType");
    if (rtDesc?.get && rtDesc.set && rtDesc.configurable !== false) {
      const origGet = rtDesc.get;
      const origSet = rtDesc.set;
      _ObjectDefineProperty(xhrProto, "responseType", {
        configurable: false,
        enumerable: rtDesc.enumerable ?? true,
        get(this: XMLHttpRequest) {
          return _ReflectApply(origGet, this, []);
        },
        set(this: XMLHttpRequest, value: unknown) {
          const valStr = _String(value);
          const lower = _ReflectApply(_StringToLowerCase, valStr, []);
          if (lower === "document") {
            throw new _Error(`XMLHttpRequest document responses are disabled in ${label}.`);
          }
          _ReflectApply(origSet, this, [valStr]);
        },
      });
    }
    const xmlDesc = _ObjectGetOwnPropertyDescriptor(xhrProto, "responseXML");
    if (xmlDesc && xmlDesc.configurable !== false) {
      _ObjectDefineProperty(xhrProto, "responseXML", {
        configurable: false,
        enumerable: xmlDesc.enumerable ?? true,
        get() {
          throw new _Error(`XMLHttpRequest.responseXML is disabled in ${label}.`);
        },
      });
    }
    const respDesc = _ObjectGetOwnPropertyDescriptor(xhrProto, "response");
    if (respDesc?.get && respDesc.configurable !== false) {
      const origGet = respDesc.get;
      _ObjectDefineProperty(xhrProto, "response", {
        configurable: false,
        enumerable: respDesc.enumerable ?? true,
        get(this: XMLHttpRequest) {
          const val = _ReflectApply(origGet, this, []);
          if (origNodeTypeGet && val && typeof val === "object") {
            let nt: unknown = 0;
            try {
              nt = _ReflectApply(origNodeTypeGet, val, []);
            } catch {
              nt = 0;
            }
            if (nt === 9) {
              throw new _Error(`XMLHttpRequest document responses are disabled in ${label}.`);
            }
          }
          return val;
        },
      });
    }
  }

  const disableHtmlSetter = (proto: object | undefined, prop: string) => {
    if (!proto) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, prop);
    if (!desc?.get || desc.configurable === false) return;
    const origGet = desc.get;
    _ObjectDefineProperty(proto, prop, {
      configurable: false,
      enumerable: desc.enumerable ?? true,
      get(this: unknown) {
        return _ReflectApply(origGet, this, []);
      },
      set() {
        throw new _Error(`Setting ${prop} is disabled in ${label}.`);
      },
    });
  };

  const disableMethod = (target: object | undefined, method: string, methodLabel: string) => {
    if (!target) return;
    const desc = _ObjectGetOwnPropertyDescriptor(target, method);
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    _ObjectDefineProperty(target, method, {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value() {
        throw new _Error(`${methodLabel} is disabled in ${label}.`);
      },
    });
  };

  const disableHtmlMethodsMatching = (target: object | undefined, prefix: string) => {
    if (!target) return;
    const names = _ObjectGetOwnPropertyNames(target);
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      if (_ReflectApply(_RegExpTest, HTML_INJECTION_METHOD_RE, [name])) {
        disableMethod(target, name, prefix ? `${prefix}.${name}` : name);
      }
    }
  };

  if (typeof Element !== "undefined") {
    const elemProto = Element.prototype;
    disableHtmlSetter(elemProto, "innerHTML");
    disableHtmlSetter(elemProto, "outerHTML");
    disableMethod(elemProto, "insertAdjacentHTML", "insertAdjacentHTML");
    disableMethod(elemProto, "setHTMLUnsafe", "setHTMLUnsafe");
    disableMethod(elemProto, "setHTML", "setHTML");
    for (const m of [
      "appendHTML",
      "appendHTMLUnsafe",
      "prependHTML",
      "prependHTMLUnsafe",
      "beforeHTML",
      "beforeHTMLUnsafe",
      "afterHTML",
      "afterHTMLUnsafe",
      "replaceWithHTML",
      "replaceWithHTMLUnsafe",
      "streamHTML",
      "streamHTMLUnsafe",
      "streamAppendHTML",
      "streamAppendHTMLUnsafe",
      "streamPrependHTML",
      "streamPrependHTMLUnsafe",
      "streamBeforeHTML",
      "streamBeforeHTMLUnsafe",
      "streamAfterHTML",
      "streamAfterHTMLUnsafe",
      "streamReplaceWithHTML",
      "streamReplaceWithHTMLUnsafe",
    ]) {
      disableMethod(elemProto, m, m);
    }
    disableHtmlMethodsMatching(elemProto, "");
  }
  if (typeof HTMLElement !== "undefined") {
    disableHtmlMethodsMatching(HTMLElement.prototype, "HTMLElement");
  }
  if (typeof ShadowRoot !== "undefined") {
    const srProto = ShadowRoot.prototype;
    disableHtmlSetter(srProto, "innerHTML");
    disableMethod(srProto, "setHTMLUnsafe", "ShadowRoot.setHTMLUnsafe");
    disableMethod(srProto, "setHTML", "ShadowRoot.setHTML");
    for (const m of [
      "appendHTML",
      "appendHTMLUnsafe",
      "prependHTML",
      "prependHTMLUnsafe",
      "streamHTML",
      "streamHTMLUnsafe",
      "streamAppendHTML",
      "streamAppendHTMLUnsafe",
      "streamPrependHTML",
      "streamPrependHTMLUnsafe",
    ]) {
      disableMethod(srProto, m, `ShadowRoot.${m}`);
    }
    disableHtmlMethodsMatching(srProto, "ShadowRoot");
  }
  if (typeof CharacterData !== "undefined") {
    const cdProto = CharacterData.prototype;
    for (const m of [
      "beforeHTML",
      "beforeHTMLUnsafe",
      "afterHTML",
      "afterHTMLUnsafe",
      "replaceWithHTML",
      "replaceWithHTMLUnsafe",
      "streamBeforeHTML",
      "streamBeforeHTMLUnsafe",
      "streamAfterHTML",
      "streamAfterHTMLUnsafe",
      "streamReplaceWithHTML",
      "streamReplaceWithHTMLUnsafe",
    ]) {
      disableMethod(cdProto, m, `CharacterData.${m}`);
    }
    disableHtmlMethodsMatching(cdProto, "CharacterData");
  }
  if (typeof DocumentType !== "undefined") {
    disableHtmlMethodsMatching(DocumentType.prototype, "DocumentType");
  }
  if (typeof Document !== "undefined") {
    disableMethod(Document, "parseHTMLUnsafe", "Document.parseHTMLUnsafe");
    disableMethod(Document, "parseHTML", "Document.parseHTML");
    disableHtmlMethodsMatching(Document, "Document");
    disableMethod(Document.prototype, "execCommand", "document.execCommand");
    disableMethod(Document.prototype, "write", "document.write");
    disableMethod(Document.prototype, "writeln", "document.writeln");
    disableMethod(Document.prototype, "open", "document.open");
    disableHtmlMethodsMatching(Document.prototype, "document");

    const ceDesc = _ObjectGetOwnPropertyDescriptor(Document.prototype, "createElement");
    if (ceDesc && typeof ceDesc.value === "function" && ceDesc.configurable !== false) {
      const origCreateElement = ceDesc.value as (tagName: string, options?: ElementCreationOptions) => HTMLElement;
      _ObjectDefineProperty(Document.prototype, "createElement", {
        configurable: false,
        writable: false,
        enumerable: true,
        value(this: Document, tagName: string, options?: ElementCreationOptions) {
          const tagStr = _String(tagName);
          if (isBlockedSandboxTag(tagStr)) {
            throw new _Error(`Creating <${tagStr}> elements is disabled in ${label}.`);
          }
          return options === undefined
            ? _ReflectApply(origCreateElement, this, [tagStr])
            : _ReflectApply(origCreateElement, this, [tagStr, options]);
        },
      });
    }

    const ceNsDesc = _ObjectGetOwnPropertyDescriptor(Document.prototype, "createElementNS");
    if (ceNsDesc && typeof ceNsDesc.value === "function" && ceNsDesc.configurable !== false) {
      const origCreateElementNS = ceNsDesc.value as (
        ns: string | null,
        qualifiedName: string,
        options?: ElementCreationOptions,
      ) => Element;
      _ObjectDefineProperty(Document.prototype, "createElementNS", {
        configurable: false,
        writable: false,
        enumerable: true,
        value(this: Document, ns: string | null, qualifiedName: string, options?: ElementCreationOptions) {
          const nsStr = ns == null ? null : _String(ns);
          const nameStr = _String(qualifiedName);
          if (isBlockedSandboxTag(nameStr) || isBlockedSandboxSvgTag(nsStr, nameStr)) {
            throw new _Error(`Creating <${nameStr}> elements is disabled in ${label}.`);
          }
          return options === undefined
            ? _ReflectApply(origCreateElementNS, this, [nsStr, nameStr])
            : _ReflectApply(origCreateElementNS, this, [nsStr, nameStr, options]);
        },
      });
    }
  }

  // Block DOMImplementation.prototype.createDocument(XHTML_NS, "iframe", null), which directly
  // mints a root element in native Blink without calling Document.prototype.createElement(NS).
  if (typeof DOMImplementation !== "undefined") {
    const cdDesc = _ObjectGetOwnPropertyDescriptor(DOMImplementation.prototype, "createDocument");
    if (cdDesc && typeof cdDesc.value === "function" && cdDesc.configurable !== false) {
      const origCreateDoc = cdDesc.value as (
        ns: string | null,
        qualifiedName: string | null,
        doctype?: DocumentType | null,
      ) => XMLDocument;
      _ObjectDefineProperty(DOMImplementation.prototype, "createDocument", {
        configurable: false,
        writable: false,
        enumerable: cdDesc.enumerable ?? true,
        value(this: DOMImplementation, ns: string | null, qualifiedName: string | null, doctype?: DocumentType | null) {
          const nsStr = ns == null ? null : _String(ns);
          const nameStr = qualifiedName == null ? null : _String(qualifiedName);
          if (nameStr && (isBlockedSandboxTag(nameStr) || isBlockedSandboxSvgTag(nsStr, nameStr))) {
            throw new _Error(`Creating <${nameStr}> elements is disabled in ${label}.`);
          }
          return arguments.length >= 3
            ? _ReflectApply(origCreateDoc, this, [nsStr, nameStr, doctype])
            : _ReflectApply(origCreateDoc, this, [nsStr, nameStr]);
        },
      });
    }
  }

  if (typeof Range !== "undefined") {
    disableMethod(Range.prototype, "createContextualFragment", "Range.createContextualFragment");
    disableHtmlMethodsMatching(Range.prototype, "Range");
  }
  if (typeof HTMLIFrameElement !== "undefined") {
    disableHtmlSetter(HTMLIFrameElement.prototype, "srcdoc");
  }
  const FencedFrameCtor = (globalThis as { HTMLFencedFrameElement?: { prototype?: object } }).HTMLFencedFrameElement;
  if (FencedFrameCtor?.prototype) {
    disableHtmlSetter(FencedFrameCtor.prototype, "config");
  }
  const MetaCtor = (globalThis as { HTMLMetaElement?: { prototype?: object } }).HTMLMetaElement;
  if (MetaCtor?.prototype) {
    disableHtmlSetter(MetaCtor.prototype, "httpEquiv");
    disableHtmlSetter(MetaCtor.prototype, "content");
    disableHtmlSetter(MetaCtor.prototype, "name");
    disableHtmlSetter(MetaCtor.prototype, "scheme");
    disableHtmlSetter(MetaCtor.prototype, "media");
  }
  const BaseCtor = (globalThis as { HTMLBaseElement?: { prototype?: object } }).HTMLBaseElement;
  if (BaseCtor?.prototype) {
    disableHtmlSetter(BaseCtor.prototype, "href");
    disableHtmlSetter(BaseCtor.prototype, "target");
  }
  // Remove static `<meta>` / `<base>` tags already parsed from the frame HTML (e.g. `<meta charset="utf-8">`,
  // whose character encoding is already applied at parse time) so untrusted code cannot mutate a connected
  // `<meta>` element into a permanent CSP brick or delayed `<meta http-equiv="refresh">` navigation bomb.
  if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
    try {
      const existingMetaOrBase = document.querySelectorAll("meta,base,META,BASE");
      for (let mi = existingMetaOrBase.length - 1; mi >= 0; mi--) {
        const el = existingMetaOrBase[mi];
        if (el && el.parentNode) {
          el.parentNode.removeChild(el);
        }
      }
    } catch {
      /* ignore non-DOM test mocks */
    }
  }
  if (typeof HTMLCanvasElement !== "undefined") {
    disableMethod(HTMLCanvasElement.prototype, "captureStream", "HTMLCanvasElement.captureStream");
    disableMethod(HTMLCanvasElement.prototype, "captureElementImage", "HTMLCanvasElement.captureElementImage");
    disableMethod(HTMLCanvasElement.prototype, "requestPaint", "HTMLCanvasElement.requestPaint");
    disableMethod(HTMLCanvasElement.prototype, "updateElementGeometry", "HTMLCanvasElement.updateElementGeometry");
    disableMethod(HTMLCanvasElement.prototype, "clearElementGeometry", "HTMLCanvasElement.clearElementGeometry");
  }
  if (typeof OffscreenCanvas !== "undefined") {
    disableMethod(OffscreenCanvas.prototype, "updateElementGeometry", "OffscreenCanvas.updateElementGeometry");
    disableMethod(OffscreenCanvas.prototype, "clearElementGeometry", "OffscreenCanvas.clearElementGeometry");
  }
  if (typeof CanvasRenderingContext2D !== "undefined") {
    disableMethod(CanvasRenderingContext2D.prototype, "drawElementImage", "CanvasRenderingContext2D.drawElementImage");
  }
  if (typeof OffscreenCanvasRenderingContext2D !== "undefined") {
    disableMethod(
      OffscreenCanvasRenderingContext2D.prototype,
      "drawElementImage",
      "OffscreenCanvasRenderingContext2D.drawElementImage",
    );
  }
  if (typeof WebGLRenderingContext !== "undefined") {
    disableMethod(WebGLRenderingContext.prototype, "texElementSubImage2D", "WebGLRenderingContext.texElementSubImage2D");
  }
  if (typeof WebGL2RenderingContext !== "undefined") {
    disableMethod(WebGL2RenderingContext.prototype, "texElementSubImage2D", "WebGL2RenderingContext.texElementSubImage2D");
  }
  if (typeof HTMLMediaElement !== "undefined") {
    disableMethod(HTMLMediaElement.prototype, "captureStream", "HTMLMediaElement.captureStream");
    disableMethod(HTMLMediaElement.prototype, "setSinkId", "HTMLMediaElement.setSinkId");
    disableMethod(HTMLMediaElement.prototype, "play", "HTMLMediaElement.play");
    disableMethod(HTMLMediaElement.prototype, "load", "HTMLMediaElement.load");
    disableHtmlSetter(HTMLMediaElement.prototype, "src");
    disableHtmlSetter(HTMLMediaElement.prototype, "srcObject");
    const remoteDesc = _ObjectGetOwnPropertyDescriptor(HTMLMediaElement.prototype, "remote");
    if (remoteDesc && remoteDesc.configurable !== false) {
      _ObjectDefineProperty(HTMLMediaElement.prototype, "remote", {
        configurable: false,
        enumerable: remoteDesc.enumerable ?? true,
        get() {
          return undefined;
        },
      });
    }
  }
  if (typeof AudioContext !== "undefined" && AudioContext.prototype) {
    disableMethod(AudioContext.prototype, "createMediaStreamDestination", "AudioContext.createMediaStreamDestination");
    disableMethod(AudioContext.prototype, "createMediaStreamSource", "AudioContext.createMediaStreamSource");
    disableMethod(AudioContext.prototype, "createMediaStreamTrackSource", "AudioContext.createMediaStreamTrackSource");
    disableMethod(AudioContext.prototype, "setSinkId", "AudioContext.setSinkId");
  }
  if (typeof FontFaceSet !== "undefined") {
    disableMethod(FontFaceSet.prototype, "add", "FontFaceSet.add");
    disableMethod(FontFaceSet.prototype, "load", "FontFaceSet.load");
  }
  if (typeof HTMLScriptElement !== "undefined") {
    disableHtmlSetter(HTMLScriptElement.prototype, "src");
    disableHtmlSetter(HTMLScriptElement.prototype, "text");
  }
  // Disable History API URL mutations & session navigation (`history.replaceState`, `pushState`,
  // `go`, `back`, `forward`) so untrusted frames cannot rewrite their committed frame URL.
  if (typeof History !== "undefined") {
    disableMethod(History.prototype, "pushState", "History.pushState");
    disableMethod(History.prototype, "replaceState", "History.replaceState");
    disableMethod(History.prototype, "go", "History.go");
    disableMethod(History.prototype, "back", "History.back");
    disableMethod(History.prototype, "forward", "History.forward");
  }

  // Defense in depth: lock embedded-context realm accessors (`contentWindow`/`contentDocument`/`getSVGDocument`)
  // to return `null` on all frame/object/embed prototypes.
  const lockNullGetter = (proto: object | undefined, prop: string) => {
    if (!proto) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, prop);
    if (!desc || desc.configurable === false) return;
    _ObjectDefineProperty(proto, prop, {
      configurable: false,
      enumerable: desc.enumerable ?? true,
      get() {
        return null;
      },
    });
  };
  const lockNullMethod = (proto: object | undefined, method: string) => {
    if (!proto) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, method);
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    _ObjectDefineProperty(proto, method, {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value() {
        return null;
      },
    });
  };
  const embeddedProtos: Array<object | undefined> = [
    typeof HTMLIFrameElement !== "undefined" ? HTMLIFrameElement.prototype : undefined,
    typeof HTMLFrameElement !== "undefined" ? HTMLFrameElement.prototype : undefined,
    typeof HTMLObjectElement !== "undefined" ? HTMLObjectElement.prototype : undefined,
    typeof HTMLEmbedElement !== "undefined" ? HTMLEmbedElement.prototype : undefined,
  ];
  for (let i = 0; i < embeddedProtos.length; i++) {
    const proto = embeddedProtos[i];
    lockNullGetter(proto, "contentWindow");
    lockNullGetter(proto, "contentDocument");
    lockNullMethod(proto, "getSVGDocument");
  }
  if (typeof SVGScriptElement !== "undefined") {
    lockNullGetter(SVGScriptElement.prototype, "href");
  }

  // Defense in depth: block inserting any blocked element (or fragment/subtree containing one) into the DOM
  // so no child browsing context (`window[0]`) can ever be created even if a detached element were obtained.
  const isBlockedInsertionTag = (tagName: unknown): boolean => {
    const lower = _ReflectApply(_StringToLowerCase, _String(tagName), []) as string;
    const colon = _ReflectApply(_StringLastIndexOf, lower, [":"]) as number;
    const local = colon >= 0 ? (_ReflectApply(_StringSlice, lower, [colon + 1]) as string) : lower;
    return _ReflectApply(_SetHas, BLOCKED_SANDBOX_INSERTION_TAGS, [local]) as boolean;
  };
  const assertNoBlockedNode = (candidate: unknown): void => {
    if (!origNodeTypeGet || !candidate || typeof candidate !== "object") return;
    let nodeType: unknown = 0;
    try {
      nodeType = _ReflectApply(origNodeTypeGet, candidate, []);
    } catch {
      return;
    }
    if (nodeType === 1) {
      if (origElementLocalNameGet) {
        const local = _String(_ReflectApply(origElementLocalNameGet, candidate, []));
        if (isBlockedInsertionTag(local)) {
          throw new _Error(`Inserting <${local}> elements is disabled in ${label}.`);
        }
      }
      if (typeof origElementQuerySelector === "function") {
        const bad = _ReflectApply(origElementQuerySelector, candidate, [BLOCKED_TAG_SELECTOR]);
        if (bad) {
          throw new _Error(`Inserting embedded frame/object elements is disabled in ${label}.`);
        }
      }
    } else if (nodeType === 11) {
      if (typeof origFragQuerySelector === "function") {
        const bad = _ReflectApply(origFragQuerySelector, candidate, [BLOCKED_TAG_SELECTOR]);
        if (bad) {
          throw new _Error(`Inserting embedded frame/object elements is disabled in ${label}.`);
        }
      }
    } else if (nodeType === 9) {
      if (typeof origDocQuerySelector === "function") {
        const bad = _ReflectApply(origDocQuerySelector, candidate, [BLOCKED_TAG_SELECTOR]);
        if (bad) {
          throw new _Error(`Inserting embedded frame/object elements is disabled in ${label}.`);
        }
      }
    }
  };

  const isStyleElement = (node: unknown): boolean => {
    if (!origNodeTypeGet || !origElementLocalNameGet || !node || typeof node !== "object") return false;
    try {
      if (_ReflectApply(origNodeTypeGet, node, []) !== 1) return false;
      return _ReflectApply(_StringToLowerCase, _String(_ReflectApply(origElementLocalNameGet, node, [])), []) === "style";
    } catch {
      return false;
    }
  };
  const readCharNodeText = (node: unknown): string => {
    if (typeof node === "string") return node;
    if (!origNodeTextContentGet || !node || typeof node !== "object") return "";
    try {
      const t = _ReflectApply(origNodeTextContentGet, node, []);
      return t == null ? "" : _String(t);
    } catch {
      return "";
    }
  };
  const getParentElementSafe = (node: unknown): unknown => {
    if (!origNodeParentElementGet || !node || typeof node !== "object") return null;
    try {
      return _ReflectApply(origNodeParentElementGet, node, []);
    } catch {
      return null;
    }
  };
  const getParentNodeSafe = (node: unknown): unknown => {
    if (!origNodeParentNodeGet || !node || typeof node !== "object") return getParentElementSafe(node);
    try {
      return _ReflectApply(origNodeParentNodeGet, node, []);
    } catch {
      return null;
    }
  };
  const getNodeTypeSafe = (node: unknown): number => {
    if (!origNodeTypeGet || !node || typeof node !== "object") return 0;
    try {
      return _Number(_ReflectApply(origNodeTypeGet, node, []));
    } catch {
      return 0;
    }
  };
  // Per HTML / Chromium Element::TextFromChildren, a <style>'s stylesheet is built ONLY from
  // direct Text (3) / CDATASection (4) children; element children and their descendants are ignored.
  const readStyleChildText = (styleNode: unknown): string => {
    if (!origNodeFirstChildGet || !origNodeNextSiblingGet) {
      throw new _Error(`HTMLStyleElement CSS inspection is unavailable in ${label}.`);
    }
    let out = "";
    let cur = _ReflectApply(origNodeFirstChildGet, styleNode, []);
    while (cur) {
      const nt = getNodeTypeSafe(cur);
      if (nt === 3 || nt === 4) out += readCharNodeText(cur);
      cur = _ReflectApply(origNodeNextSiblingGet, cur, []);
    }
    return out;
  };
  const readDirectStyleInsertText = (candidate: unknown): string => {
    if (typeof candidate === "string") return candidate;
    const nt = getNodeTypeSafe(candidate);
    if (nt === 3 || nt === 4) return readCharNodeText(candidate);
    if (nt === 11) {
      if (!origNodeFirstChildGet || !origNodeNextSiblingGet) {
        throw new _Error(`HTMLStyleElement CSS inspection is unavailable in ${label}.`);
      }
      let out = "";
      let cur = _ReflectApply(origNodeFirstChildGet, candidate, []);
      while (cur) {
        const cnt = getNodeTypeSafe(cur);
        if (cnt === 3 || cnt === 4) out += readCharNodeText(cur);
        cur = _ReflectApply(origNodeNextSiblingGet, cur, []);
      }
      return out;
    }
    return "";
  };
  const isDescendantOrSelf = (node: unknown, ancestor: unknown): boolean => {
    let cur: unknown = node;
    while (cur) {
      if (cur === ancestor) return true;
      cur = getParentNodeSafe(cur);
    }
    return false;
  };
  const collectContainingStyles = (node: unknown, includeSelf: boolean): unknown[] => {
    const out: unknown[] = [];
    let cur: unknown = includeSelf ? node : getParentElementSafe(node);
    while (cur) {
      if (isStyleElement(cur)) out[out.length] = cur;
      cur = getParentElementSafe(cur);
    }
    return out;
  };
  const hasInList = (list: readonly unknown[], item: unknown): boolean => {
    for (let i = 0; i < list.length; i++) {
      if (list[i] === item) return true;
    }
    return false;
  };
  const assertSafeInsertedStyleSubtree = (candidate: unknown): void => {
    if (!origNodeTypeGet || !candidate || typeof candidate !== "object") return;
    if (isStyleElement(candidate)) {
      assertSafeCssDataImages(readStyleChildText(candidate), "HTMLStyleElement CSS");
    }
    const nt = getNodeTypeSafe(candidate);
    let list: ArrayLike<unknown> | null = null;
    try {
      if (nt === 1 && typeof origElementQuerySelectorAll === "function") {
        list = _ReflectApply(origElementQuerySelectorAll, candidate, ["style,STYLE"]) as ArrayLike<unknown>;
      } else if (nt === 11 && typeof origFragQuerySelectorAll === "function") {
        list = _ReflectApply(origFragQuerySelectorAll, candidate, ["style,STYLE"]) as ArrayLike<unknown>;
      } else if (nt === 9 && typeof origDocQuerySelectorAll === "function") {
        list = _ReflectApply(origDocQuerySelectorAll, candidate, ["style,STYLE"]) as ArrayLike<unknown>;
      }
    } catch {
      list = null;
    }
    if (list && list.length > 0) {
      for (let i = 0; i < list.length; i++) {
        assertSafeCssDataImages(readStyleChildText(list[i]), "HTMLStyleElement CSS");
      }
    }
  };
  const computeStyleTextOmittingNodes = (styleRoot: unknown, omitted: readonly unknown[]): string => {
    if (!origNodeFirstChildGet || !origNodeNextSiblingGet) {
      throw new _Error(`HTMLStyleElement CSS inspection is unavailable in ${label}.`);
    }
    let out = "";
    let cur = _ReflectApply(origNodeFirstChildGet, styleRoot, []);
    while (cur) {
      if (!hasInList(omitted, cur)) {
        const nt = getNodeTypeSafe(cur);
        if (nt === 3 || nt === 4) out += readCharNodeText(cur);
      }
      cur = _ReflectApply(origNodeNextSiblingGet, cur, []);
    }
    return out;
  };
  const flattenInsertedStyleItems = (
    inserted: readonly unknown[],
  ): { items: unknown[]; movedNodes: unknown[] } => {
    const items: unknown[] = [];
    const movedNodes: unknown[] = [];
    const removeFromItems = (node: unknown) => {
      let write = 0;
      for (let k = 0; k < items.length; k++) {
        if (items[k] !== node) items[write++] = items[k];
      }
      items.length = write;
    };
    for (let i = 0; i < inserted.length; i++) {
      const item = inserted[i];
      if (typeof item === "string") {
        items[items.length] = item;
        continue;
      }
      const nt = getNodeTypeSafe(item);
      if (nt === 11 && origNodeFirstChildGet && origNodeNextSiblingGet) {
        let child = _ReflectApply(origNodeFirstChildGet, item, []);
        while (child) {
          if (!hasInList(movedNodes, child)) {
            movedNodes[movedNodes.length] = child;
            items[items.length] = child;
          }
          child = _ReflectApply(origNodeNextSiblingGet, child, []);
        }
      } else if (nt > 0) {
        if (hasInList(movedNodes, item)) {
          removeFromItems(item);
        } else {
          movedNodes[movedNodes.length] = item;
        }
        items[items.length] = item;
      }
    }
    return { items, movedNodes };
  };
  const computeResultingStyleText = (
    styleRoot: unknown,
    targetContainer: unknown,
    mode: string,
    refNode: unknown,
    inserted: readonly unknown[],
  ): string => {
    if (!origNodeFirstChildGet || !origNodeNextSiblingGet) {
      throw new _Error(`HTMLStyleElement CSS inspection is unavailable in ${label}.`);
    }
    const { items, movedNodes } = flattenInsertedStyleItems(inserted);
    if (styleRoot !== targetContainer) {
      // Mutating a descendant of <style> does not add direct children to <style>,
      // but moving any existing direct Text child of <style> into that descendant removes it from <style>.
      return computeStyleTextOmittingNodes(styleRoot, movedNodes);
    }
    let ins = "";
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (typeof item === "string") {
        ins += item;
      } else {
        const nt = getNodeTypeSafe(item);
        if (nt === 3 || nt === 4) ins += readCharNodeText(item);
      }
    }
    if (mode === "replaceChildren") return ins;
    let out = "";
    const appendDirect = (item: unknown) => {
      if (typeof item === "string") {
        out += item;
        return;
      }
      const nt = getNodeTypeSafe(item);
      if (nt === 3 || nt === 4) out += readCharNodeText(item);
    };
    if (mode === "prepend") {
      out += ins;
      let cur = _ReflectApply(origNodeFirstChildGet, styleRoot, []);
      while (cur) {
        if (!hasInList(movedNodes, cur)) appendDirect(cur);
        cur = _ReflectApply(origNodeNextSiblingGet, cur, []);
      }
    } else if (mode === "append" || mode === "appendChild") {
      let cur = _ReflectApply(origNodeFirstChildGet, styleRoot, []);
      while (cur) {
        if (!hasInList(movedNodes, cur)) appendDirect(cur);
        cur = _ReflectApply(origNodeNextSiblingGet, cur, []);
      }
      out += ins;
    } else {
      let placed = false;
      let cur = _ReflectApply(origNodeFirstChildGet, styleRoot, []);
      while (cur) {
        if (cur === refNode) {
          if (mode === "insertBefore" || mode === "before") {
            out += ins;
            placed = true;
            if (!hasInList(movedNodes, cur)) appendDirect(cur);
          } else if (mode === "after") {
            if (!hasInList(movedNodes, cur)) appendDirect(cur);
            out += ins;
            placed = true;
          } else if (mode === "replaceChild" || mode === "replaceWith" || mode === "removeChild") {
            out += ins;
            placed = true;
          }
        } else if (!hasInList(movedNodes, cur)) {
          appendDirect(cur);
        }
        cur = _ReflectApply(origNodeNextSiblingGet, cur, []);
      }
      if (!placed && mode === "insertBefore") out += ins;
    }
    return out;
  };
  const validateContainingStyles = (
    container: unknown,
    includeSelf: boolean,
    mode: string,
    refNode: unknown,
    inserted: readonly unknown[],
  ): void => {
    const styles = collectContainingStyles(container, includeSelf);
    for (let i = 0; i < styles.length; i++) {
      assertSafeCssDataImages(
        computeResultingStyleText(styles[i], container, mode, refNode, inserted),
        "HTMLStyleElement CSS",
      );
      if (styles[i] !== container && inserted.length > 0) {
        let insText = "";
        for (let j = 0; j < inserted.length; j++) insText += readCharNodeText(inserted[j]);
        if (insText) assertSafeCssDataImages(insText, "HTMLStyleElement CSS");
      }
    }
    // Also validate any other <style> element losing direct Text children moved by this insertion.
    if (inserted.length > 0) {
      const checked: unknown[] = [];
      for (let i = 0; i < styles.length; i++) checked[checked.length] = styles[i];
      for (let i = 0; i < inserted.length; i++) {
        const item = inserted[i];
        if (!item || typeof item !== "object") continue;
        const srcParent = getParentElementSafe(item);
        if (srcParent && isStyleElement(srcParent) && !hasInList(checked, srcParent)) {
          checked[checked.length] = srcParent;
          assertSafeCssDataImages(computeStyleTextOmittingNodes(srcParent, inserted), "HTMLStyleElement CSS");
        }
      }
    }
  };
  const computeRangeInsertStyleText = (styleRoot: unknown, sc: unknown, so: number, insertedNode: unknown): string => {
    if (!origNodeFirstChildGet || !origNodeNextSiblingGet) {
      throw new _Error(`HTMLStyleElement CSS inspection is unavailable in ${label}.`);
    }
    const insText = readDirectStyleInsertText(insertedNode);
    let out = "";
    if (sc === styleRoot) {
      let cur = _ReflectApply(origNodeFirstChildGet, styleRoot, []);
      let idx = 0;
      let placed = false;
      while (cur) {
        if (idx === so) {
          out += insText;
          placed = true;
        }
        if (cur !== insertedNode) {
          const nt = getNodeTypeSafe(cur);
          if (nt === 3 || nt === 4) out += readCharNodeText(cur);
        }
        idx++;
        cur = _ReflectApply(origNodeNextSiblingGet, cur, []);
      }
      if (!placed) out += insText;
      return out;
    }
    const scIsDirectChild = getParentNodeSafe(sc) === styleRoot;
    let cur = _ReflectApply(origNodeFirstChildGet, styleRoot, []);
    while (cur) {
      const nt = getNodeTypeSafe(cur);
      if (scIsDirectChild && cur === sc) {
        if (nt === 3 || nt === 4) {
          if (cur === insertedNode) {
            out += insText;
          } else {
            const curText = readCharNodeText(cur);
            const off = so < 0 ? 0 : so > curText.length ? curText.length : so;
            out +=
              (_ReflectApply(_StringSlice, curText, [0, off]) as string) +
              insText +
              (_ReflectApply(_StringSlice, curText, [off]) as string);
          }
        } else if (nt === 7 || nt === 8) {
          out += insText;
        }
      } else if (cur !== insertedNode && (nt === 3 || nt === 4)) {
        out += readCharNodeText(cur);
      }
      cur = _ReflectApply(origNodeNextSiblingGet, cur, []);
    }
    return out;
  };
  const computeRangeReplaceStyleText = (
    styleRoot: unknown,
    sc: unknown,
    so: number,
    ec: unknown,
    eo: number,
    replacementText: string,
    omitNode: unknown,
  ): string => {
    if (!origNodeFirstChildGet || !origNodeNextSiblingGet) {
      throw new _Error(`HTMLStyleElement CSS inspection is unavailable in ${label}.`);
    }
    const scNt = getNodeTypeSafe(sc);
    const isDirectStart =
      sc === styleRoot ||
      (getParentNodeSafe(sc) === styleRoot && (scNt === 3 || scNt === 4 || scNt === 7 || scNt === 8));
    const directRepl = isDirectStart ? replacementText : "";
    let phase = isDescendantOrSelf(sc, styleRoot) ? 0 : 1;
    let out = "";
    const stack: unknown[] = [styleRoot];
    let sp = 1;
    while (sp > 0) {
      const item = stack[--sp];
      if (typeof item === "string") {
        out += item;
        continue;
      }
      if (item === 1) {
        phase = 1;
        continue;
      }
      if (item === 2) {
        phase = 2;
        continue;
      }
      if (omitNode && item === omitNode) {
        if (item === sc && item === ec) {
          if (directRepl) out += directRepl;
          phase = 2;
        } else if (item === sc) {
          if (directRepl) out += directRepl;
          phase = 1;
        } else if (item === ec) {
          phase = 2;
        }
        continue;
      }
      const nt = getNodeTypeSafe(item);
      if (nt === 3 || nt === 4) {
        const isDirectChild = getParentNodeSafe(item) === styleRoot;
        const curText = isDirectChild ? readCharNodeText(item) : "";
        if (item === sc && item === ec) {
          if (isDirectChild) {
            const a = so < 0 ? 0 : so > curText.length ? curText.length : so;
            const b = eo < a ? a : eo > curText.length ? curText.length : eo;
            out +=
              (_ReflectApply(_StringSlice, curText, [0, a]) as string) +
              directRepl +
              (_ReflectApply(_StringSlice, curText, [b]) as string);
          }
          phase = 2;
        } else if (item === sc) {
          if (isDirectChild) {
            const a = so < 0 ? 0 : so > curText.length ? curText.length : so;
            out += (_ReflectApply(_StringSlice, curText, [0, a]) as string) + directRepl;
          }
          phase = 1;
        } else if (item === ec) {
          if (isDirectChild) {
            const b = eo < 0 ? 0 : eo > curText.length ? curText.length : eo;
            out += _ReflectApply(_StringSlice, curText, [b]) as string;
          }
          phase = 2;
        } else if (phase !== 1 && isDirectChild) {
          out += curText;
        }
        continue;
      }
      if (nt === 7 || nt === 8) {
        if (item === sc && item === ec) {
          if (directRepl) out += directRepl;
          phase = 2;
        } else if (item === sc) {
          if (directRepl) out += directRepl;
          phase = 1;
        } else if (item === ec) {
          phase = 2;
        }
        continue;
      }
      const kids: unknown[] = [];
      let cur = _ReflectApply(origNodeFirstChildGet, item, []);
      while (cur) {
        kids[kids.length] = cur;
        cur = _ReflectApply(origNodeNextSiblingGet, cur, []);
      }
      const seq: unknown[] = [];
      for (let i = 0; i <= kids.length; i++) {
        if (item === sc && i === so) {
          if (directRepl && item === styleRoot) seq[seq.length] = directRepl;
          seq[seq.length] = 1;
        }
        if (item === ec && i === eo) seq[seq.length] = 2;
        if (i < kids.length) seq[seq.length] = kids[i];
      }
      for (let i = seq.length - 1; i >= 0; i--) stack[sp++] = seq[i];
    }
    return out;
  };
  const computeRangeExtractedDirectText = (ca: unknown, sc: unknown, so: number, ec: unknown, eo: number): string => {
    if (!origNodeFirstChildGet || !origNodeNextSiblingGet) return "";
    const scNt = getNodeTypeSafe(sc);
    if (sc === ec && (scNt === 3 || scNt === 4)) {
      const t = readCharNodeText(sc);
      const a = so < 0 ? 0 : so > t.length ? t.length : so;
      const b = eo < a ? a : eo > t.length ? t.length : eo;
      return _ReflectApply(_StringSlice, t, [a, b]) as string;
    }
    if (!ca) return "";
    let out = "";
    let phase = 0;
    let idx = 0;
    let cur = _ReflectApply(origNodeFirstChildGet, ca, []);
    while (cur) {
      if (ca === sc && idx === so) phase = 1;
      if (ca === ec && idx === eo) phase = 2;
      const nt = getNodeTypeSafe(cur);
      if (cur === sc && (nt === 3 || nt === 4)) {
        const t = readCharNodeText(cur);
        const a = so < 0 ? 0 : so > t.length ? t.length : so;
        out += _ReflectApply(_StringSlice, t, [a]) as string;
        phase = 1;
      } else if (cur === ec && (nt === 3 || nt === 4)) {
        const t = readCharNodeText(cur);
        const b = eo < 0 ? 0 : eo > t.length ? t.length : eo;
        out += _ReflectApply(_StringSlice, t, [0, b]) as string;
        phase = 2;
      } else if (phase === 1 && (nt === 3 || nt === 4)) {
        out += readCharNodeText(cur);
      } else {
        if (isDescendantOrSelf(sc, cur)) phase = 1;
        if (isDescendantOrSelf(ec, cur)) phase = 2;
      }
      idx++;
      cur = _ReflectApply(origNodeNextSiblingGet, cur, []);
    }
    return out;
  };
  const collectRangeAffectedStyles = (sc: unknown, ec: unknown, ca: unknown): unknown[] => {
    const out: unknown[] = [];
    const addFrom = (node: unknown) => {
      if (!node) return;
      const list = collectContainingStyles(node, true);
      for (let i = 0; i < list.length; i++) {
        if (!hasInList(out, list[i])) out[out.length] = list[i];
      }
    };
    addFrom(ca);
    addFrom(sc);
    addFrom(ec);
    return out;
  };

  const guardInsertion = (proto: object | undefined, method: string, checkAllArgs: boolean) => {
    if (!proto) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, method);
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    const orig = desc.value as (...args: unknown[]) => unknown;
    const isSiblingOp = method === "before" || method === "after" || method === "replaceWith";
    const isVariadicDomStringOp =
      method === "append" ||
      method === "prepend" ||
      method === "replaceChildren" ||
      method === "before" ||
      method === "after" ||
      method === "replaceWith";
    const isChildOp =
      method === "appendChild" ||
      method === "insertBefore" ||
      method === "moveBefore" ||
      method === "replaceChild" ||
      method === "removeChild" ||
      method === "append" ||
      method === "prepend" ||
      method === "replaceChildren";
    _ObjectDefineProperty(proto, method, {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value(this: unknown) {
        let forwarded: unknown[] | null = null;
        if (isVariadicDomStringOp) {
          // Coerce non-Node arguments once upfront to match WebIDL `(Node or DOMString)...`
          // so custom `toString()` objects cannot bypass <style> CSS inspection or cause TOCTOU.
          forwarded = [];
          for (let i = 0; i < arguments.length; i++) {
            const raw = arguments[i];
            forwarded[i] = getNodeTypeSafe(raw) > 0 ? raw : _String(raw);
          }
        }
        const effectiveArgs: ArrayLike<unknown> = forwarded ?? arguments;
        if (
          method !== "removeChild" &&
          method !== "remove" &&
          method !== "insertAdjacentText" &&
          method !== "deleteContents" &&
          method !== "extractContents"
        ) {
          const checkCount = checkAllArgs ? effectiveArgs.length : effectiveArgs.length > 0 ? 1 : 0;
          for (let i = 0; i < checkCount; i++) {
            assertNoBlockedNode(effectiveArgs[i]);
            assertSafeInsertedStyleSubtree(effectiveArgs[i]);
          }
        }
        if (isChildOp) {
          if (method === "removeChild") {
            if (effectiveArgs.length > 0) {
              validateContainingStyles(this, true, "removeChild", effectiveArgs[0], []);
            }
          } else {
            const inserted: unknown[] = [];
            if (method === "appendChild" || method === "insertBefore" || method === "moveBefore" || method === "replaceChild") {
              if (effectiveArgs.length > 0) inserted[0] = effectiveArgs[0];
            } else {
              for (let i = 0; i < effectiveArgs.length; i++) inserted[i] = effectiveArgs[i];
            }
            const ref =
              method === "insertBefore" || method === "moveBefore" || method === "replaceChild"
                ? effectiveArgs[1]
                : null;
            validateContainingStyles(
              this,
              true,
              method === "moveBefore" ? "insertBefore" : method,
              ref,
              inserted,
            );
          }
        } else if (isSiblingOp) {
          const parent = getParentNodeSafe(this);
          if (parent) {
            const inserted: unknown[] = [];
            for (let i = 0; i < effectiveArgs.length; i++) inserted[i] = effectiveArgs[i];
            validateContainingStyles(parent, true, method, this, inserted);
          }
        } else if (method === "remove") {
          const parent = getParentElementSafe(this);
          if (parent) {
            validateContainingStyles(parent, true, "replaceWith", this, []);
          }
        } else if (method === "adoptNode") {
          if (effectiveArgs.length > 0) {
            const parent = getParentElementSafe(effectiveArgs[0]);
            if (parent) {
              validateContainingStyles(parent, true, "replaceWith", effectiveArgs[0], []);
            }
          }
        } else if (method === "insertNode") {
          if (!origRangeStartContainerGet || !origRangeStartOffsetGet) {
            throw new _Error(`Range.insertNode CSS inspection is unavailable in ${label}.`);
          }
          if (arguments.length > 0) {
            let sc: unknown = null;
            let so = 0;
            let validRange = false;
            try {
              sc = _ReflectApply(origRangeStartContainerGet, this, []);
              so = _Number(_ReflectApply(origRangeStartOffsetGet, this, []));
              validRange = true;
            } catch {
              validRange = false;
            }
            if (validRange && sc) {
              const targetStyles = collectContainingStyles(sc, true);
              for (let i = 0; i < targetStyles.length; i++) {
                assertSafeCssDataImages(
                  computeRangeInsertStyleText(targetStyles[i], sc, so, arguments[0]),
                  "HTMLStyleElement CSS",
                );
              }
              const movedParent = getParentElementSafe(arguments[0]);
              if (movedParent) {
                const srcStyles = collectContainingStyles(movedParent, true);
                for (let i = 0; i < srcStyles.length; i++) {
                  if (!hasInList(targetStyles, srcStyles[i])) {
                    assertSafeCssDataImages(
                      computeResultingStyleText(srcStyles[i], movedParent, "replaceWith", arguments[0], []),
                      "HTMLStyleElement CSS",
                    );
                  }
                }
              }
            }
          }
        } else if (method === "deleteContents" || method === "extractContents") {
          if (
            !origRangeStartContainerGet ||
            !origRangeStartOffsetGet ||
            !origRangeEndContainerGet ||
            !origRangeEndOffsetGet
          ) {
            throw new _Error(`Range.${method} CSS inspection is unavailable in ${label}.`);
          }
          let sc: unknown = null;
          let so = 0;
          let ec: unknown = null;
          let eo = 0;
          let ca: unknown = null;
          let validRange = false;
          try {
            sc = _ReflectApply(origRangeStartContainerGet, this, []);
            so = _Number(_ReflectApply(origRangeStartOffsetGet, this, []));
            ec = _ReflectApply(origRangeEndContainerGet, this, []);
            eo = _Number(_ReflectApply(origRangeEndOffsetGet, this, []));
            ca = origRangeCommonAncestorGet ? _ReflectApply(origRangeCommonAncestorGet, this, []) : null;
            validRange = true;
          } catch {
            validRange = false;
          }
          if (validRange && sc && ec) {
            const styles = collectRangeAffectedStyles(sc, ec, ca);
            for (let i = 0; i < styles.length; i++) {
              assertSafeCssDataImages(
                computeRangeReplaceStyleText(styles[i], sc, so, ec, eo, "", null),
                "HTMLStyleElement CSS",
              );
            }
          }
        } else if (method === "surroundContents") {
          if (
            !origRangeStartContainerGet ||
            !origRangeStartOffsetGet ||
            !origRangeEndContainerGet ||
            !origRangeEndOffsetGet ||
            typeof origRangeToString !== "function"
          ) {
            throw new _Error(`Range.surroundContents CSS inspection is unavailable in ${label}.`);
          }
          if (arguments.length > 0) {
            let sc: unknown = null;
            let so = 0;
            let ec: unknown = null;
            let eo = 0;
            let ca: unknown = null;
            let rangeText = "";
            let validRange = false;
            try {
              sc = _ReflectApply(origRangeStartContainerGet, this, []);
              so = _Number(_ReflectApply(origRangeStartOffsetGet, this, []));
              ec = _ReflectApply(origRangeEndContainerGet, this, []);
              eo = _Number(_ReflectApply(origRangeEndOffsetGet, this, []));
              ca = origRangeCommonAncestorGet ? _ReflectApply(origRangeCommonAncestorGet, this, []) : null;
              rangeText = _String(_ReflectApply(origRangeToString, this, []));
              validRange = true;
            } catch {
              validRange = false;
            }
            if (validRange && sc && ec) {
              const newParent = arguments[0];
              const newParentDirectText = readDirectStyleInsertText(newParent);
              const extractedDirectText = computeRangeExtractedDirectText(ca, sc, so, ec, eo);
              if (isStyleElement(newParent)) {
                assertSafeCssDataImages(rangeText, "HTMLStyleElement CSS");
                if (extractedDirectText && extractedDirectText !== rangeText) {
                  assertSafeCssDataImages(extractedDirectText, "HTMLStyleElement CSS");
                }
                const existingStyleText = readStyleChildText(newParent);
                if (existingStyleText) {
                  assertSafeCssDataImages(existingStyleText + rangeText, "HTMLStyleElement CSS");
                  if (extractedDirectText && extractedDirectText !== rangeText) {
                    assertSafeCssDataImages(existingStyleText + extractedDirectText, "HTMLStyleElement CSS");
                  }
                }
              }
              const styles = collectRangeAffectedStyles(sc, ec, ca);
              for (let i = 0; i < styles.length; i++) {
                assertSafeCssDataImages(
                  computeRangeReplaceStyleText(styles[i], sc, so, ec, eo, "", newParent),
                  "HTMLStyleElement CSS",
                );
                if (rangeText) {
                  assertSafeCssDataImages(
                    computeRangeReplaceStyleText(styles[i], sc, so, ec, eo, rangeText, newParent),
                    "HTMLStyleElement CSS",
                  );
                }
                if (extractedDirectText && extractedDirectText !== rangeText) {
                  assertSafeCssDataImages(
                    computeRangeReplaceStyleText(styles[i], sc, so, ec, eo, extractedDirectText, newParent),
                    "HTMLStyleElement CSS",
                  );
                }
                if (newParentDirectText) {
                  assertSafeCssDataImages(
                    computeRangeReplaceStyleText(styles[i], sc, so, ec, eo, newParentDirectText, newParent),
                    "HTMLStyleElement CSS",
                  );
                  if (rangeText) {
                    assertSafeCssDataImages(
                      computeRangeReplaceStyleText(styles[i], sc, so, ec, eo, newParentDirectText + rangeText, newParent),
                      "HTMLStyleElement CSS",
                    );
                  }
                  if (extractedDirectText && extractedDirectText !== rangeText) {
                    assertSafeCssDataImages(
                      computeRangeReplaceStyleText(
                        styles[i],
                        sc,
                        so,
                        ec,
                        eo,
                        newParentDirectText + extractedDirectText,
                        newParent,
                      ),
                      "HTMLStyleElement CSS",
                    );
                  }
                }
              }
              const movedParent = getParentElementSafe(newParent);
              if (movedParent) {
                const srcStyles = collectContainingStyles(movedParent, true);
                for (let i = 0; i < srcStyles.length; i++) {
                  if (!hasInList(styles, srcStyles[i])) {
                    assertSafeCssDataImages(
                      computeResultingStyleText(srcStyles[i], movedParent, "replaceWith", newParent, []),
                      "HTMLStyleElement CSS",
                    );
                  }
                }
              }
            }
          }
        } else if (method === "insertAdjacentElement" && arguments.length >= 2) {
          const posStr = _String(arguments[0]);
          const posLower = _ReflectApply(_StringToLowerCase, posStr, []) as string;
          if (posLower === "afterbegin") {
            validateContainingStyles(this, true, "prepend", null, [arguments[1]]);
          } else if (posLower === "beforeend") {
            validateContainingStyles(this, true, "append", null, [arguments[1]]);
          } else if (posLower === "beforebegin" || posLower === "afterend") {
            const parent = getParentElementSafe(this);
            if (parent) {
              validateContainingStyles(parent, true, posLower === "beforebegin" ? "before" : "after", this, [arguments[1]]);
            }
          }
          return _ReflectApply(orig, this, [posStr, arguments[1]]);
        } else if (method === "insertAdjacentText" && arguments.length >= 2) {
          const posStr = _String(arguments[0]);
          const dataStr = _String(arguments[1]);
          const posLower = _ReflectApply(_StringToLowerCase, posStr, []) as string;
          if (posLower === "afterbegin") {
            validateContainingStyles(this, true, "prepend", null, [dataStr]);
          } else if (posLower === "beforeend") {
            validateContainingStyles(this, true, "append", null, [dataStr]);
          } else if (posLower === "beforebegin" || posLower === "afterend") {
            const parent = getParentElementSafe(this);
            if (parent) {
              validateContainingStyles(parent, true, posLower === "beforebegin" ? "before" : "after", this, [dataStr]);
            }
          }
          return _ReflectApply(orig, this, [posStr, dataStr]);
        }
        return _ReflectApply(orig, this, forwarded ?? arguments);
      },
    });
  };

  if (typeof Node !== "undefined") {
    captureRawNodeDomOps(Node.prototype);
    guardInsertion(Node.prototype, "appendChild", false);
    guardInsertion(Node.prototype, "insertBefore", false);
    guardInsertion(Node.prototype, "replaceChild", false);
    guardInsertion(Node.prototype, "removeChild", false);
  }
  if (typeof Element !== "undefined") {
    guardInsertion(Element.prototype, "append", true);
    guardInsertion(Element.prototype, "prepend", true);
    guardInsertion(Element.prototype, "after", true);
    guardInsertion(Element.prototype, "before", true);
    guardInsertion(Element.prototype, "replaceWith", true);
    guardInsertion(Element.prototype, "remove", false);
    guardInsertion(Element.prototype, "replaceChildren", true);
    guardInsertion(Element.prototype, "moveBefore", false);
    guardInsertion(Element.prototype, "insertAdjacentElement", true);
    guardInsertion(Element.prototype, "insertAdjacentText", false);
  }
  if (typeof CharacterData !== "undefined") {
    guardInsertion(CharacterData.prototype, "after", true);
    guardInsertion(CharacterData.prototype, "before", true);
    guardInsertion(CharacterData.prototype, "replaceWith", true);
    guardInsertion(CharacterData.prototype, "remove", false);
  }
  if (typeof DocumentType !== "undefined") {
    guardInsertion(DocumentType.prototype, "after", true);
    guardInsertion(DocumentType.prototype, "before", true);
    guardInsertion(DocumentType.prototype, "replaceWith", true);
    guardInsertion(DocumentType.prototype, "remove", false);
  }
  if (typeof Range !== "undefined") {
    guardInsertion(Range.prototype, "insertNode", false);
    guardInsertion(Range.prototype, "deleteContents", false);
    guardInsertion(Range.prototype, "extractContents", false);
    guardInsertion(Range.prototype, "surroundContents", false);
  }
  if (typeof Selection !== "undefined") {
    const delDesc = _ObjectGetOwnPropertyDescriptor(Selection.prototype, "deleteFromDocument");
    if (delDesc && typeof delDesc.value === "function" && delDesc.configurable !== false) {
      const origDeleteFromDoc = delDesc.value as () => void;
      _ObjectDefineProperty(Selection.prototype, "deleteFromDocument", {
        configurable: false,
        writable: false,
        enumerable: delDesc.enumerable ?? true,
        value(this: Selection) {
          if (
            !origSelRangeCountGet ||
            typeof origSelGetRangeAt !== "function" ||
            !origRangeStartContainerGet ||
            !origRangeStartOffsetGet ||
            !origRangeEndContainerGet ||
            !origRangeEndOffsetGet
          ) {
            throw new _Error(`Selection.deleteFromDocument CSS inspection is unavailable in ${label}.`);
          }
          let count = 0;
          try {
            count = _Number(_ReflectApply(origSelRangeCountGet, this, []));
          } catch {
            count = 0;
          }
          for (let rIdx = 0; rIdx < count; rIdx++) {
            let range: unknown = null;
            try {
              range = _ReflectApply(origSelGetRangeAt, this, [rIdx]);
            } catch {
              range = null;
            }
            if (!range) continue;
            let sc: unknown = null;
            let so = 0;
            let ec: unknown = null;
            let eo = 0;
            let ca: unknown = null;
            let validRange = false;
            try {
              sc = _ReflectApply(origRangeStartContainerGet, range, []);
              so = _Number(_ReflectApply(origRangeStartOffsetGet, range, []));
              ec = _ReflectApply(origRangeEndContainerGet, range, []);
              eo = _Number(_ReflectApply(origRangeEndOffsetGet, range, []));
              ca = origRangeCommonAncestorGet ? _ReflectApply(origRangeCommonAncestorGet, range, []) : null;
              validRange = true;
            } catch {
              validRange = false;
            }
            if (validRange && sc && ec) {
              const styles = collectRangeAffectedStyles(sc, ec, ca);
              for (let i = 0; i < styles.length; i++) {
                assertSafeCssDataImages(
                  computeRangeReplaceStyleText(styles[i], sc, so, ec, eo, "", null),
                  "HTMLStyleElement CSS",
                );
              }
            }
          }
          return _ReflectApply(origDeleteFromDoc, this, arguments);
        },
      });
    }
  }
  if (typeof Document !== "undefined") {
    guardInsertion(Document.prototype, "append", true);
    guardInsertion(Document.prototype, "prepend", true);
    guardInsertion(Document.prototype, "replaceChildren", true);
    guardInsertion(Document.prototype, "moveBefore", false);
    guardInsertion(Document.prototype, "adoptNode", false);
  }
  if (typeof DocumentFragment !== "undefined") {
    guardInsertion(DocumentFragment.prototype, "append", true);
    guardInsertion(DocumentFragment.prototype, "prepend", true);
    guardInsertion(DocumentFragment.prototype, "replaceChildren", true);
    guardInsertion(DocumentFragment.prototype, "moveBefore", false);
  }
  if (activeServiceWorkerController) {
    throw new _Error(`Active ServiceWorker controls ${label}; refusing to run untrusted code.`);
  }
  return workletController;
}

export interface ScopedTimersController {
  /** Cancel all pending untrusted timers/intervals/animation frames and advance the epoch. */
  resetEpoch(): void;
  /** Current epoch counter. */
  getEpoch(): number;
}

export interface InstallScopedTimersOptions {
  /** Global object to install wrapped timer methods on (defaults to `globalThis`). */
  target?: Record<string, unknown>;
  /** Human-readable surface label used in error messages (e.g. `"Hydra"` or `"Strudel"`). */
  label: string;
  /** Maximum concurrently active handles per timer family (default 128). */
  maxTimers?: number;
  /** Optional predicate returning false when the sandboxed sketch/evaluation is inactive or torn down. */
  isActive?: () => boolean;
}

/**
 * Wrap `setTimeout`/`clearTimeout`, `setInterval`/`clearInterval`, and
 * `requestAnimationFrame`/`cancelAnimationFrame` on `target` as non-configurable,
 * epoch-scoped globals so untrusted sketches/patterns cannot persist callbacks
 * across `resetEpoch()` transitions or exhaust timer tables.
 */
export function installScopedTimers(opts: InstallScopedTimersOptions): ScopedTimersController {
  const target = opts.target ?? (globalThis as Record<string, unknown>);
  const label = opts.label;
  const maxTimers = opts.maxTimers ?? 128;
  const isActive = opts.isActive;

  const rawSetTimeout = typeof target.setTimeout === "function" ? (target.setTimeout as (...a: unknown[]) => unknown) : null;
  const rawClearTimeout = typeof target.clearTimeout === "function" ? (target.clearTimeout as (id?: unknown) => unknown) : null;
  const rawSetInterval = typeof target.setInterval === "function" ? (target.setInterval as (...a: unknown[]) => unknown) : null;
  const rawClearInterval = typeof target.clearInterval === "function" ? (target.clearInterval as (id?: unknown) => unknown) : null;
  const rawRaf = typeof target.requestAnimationFrame === "function" ? (target.requestAnimationFrame as (cb: (ts: number) => void) => number) : null;
  const rawCancelRaf = typeof target.cancelAnimationFrame === "function" ? (target.cancelAnimationFrame as (id: number) => void) : null;

  const timeouts = new _Set<unknown>();
  const intervals = new _Set<unknown>();
  const rafs = new _Set<number>();
  let pendingTimeouts = 0;
  let pendingIntervals = 0;
  let pendingRafs = 0;
  let epoch = 0;
  const setSize = (set: Set<unknown>): number =>
    _SetSizeGet ? (_ReflectApply(_SetSizeGet, set, []) as number) : set.size;

  const drain = (set: Set<unknown>, cancel: ((id: unknown) => unknown) | null) => {
    const iter = _ReflectApply(_SetValues, set, []) as IterableIterator<unknown>;
    for (;;) {
      const step = _ReflectApply(_SetIterNext, iter, []) as IteratorResult<unknown>;
      if (step.done) break;
      if (cancel) {
        try {
          _ReflectApply(cancel, target, [step.value]);
        } catch {
          /* ignore */
        }
      }
    }
    _ReflectApply(_SetClear, set, []);
  };

  const defineTimer = (name: string, fn: (...args: unknown[]) => unknown) => {
    const desc = _ObjectGetOwnPropertyDescriptor(target, name);
    if (desc && desc.configurable === false) return;
    _ObjectDefineProperty(target, name, {
      configurable: false,
      writable: false,
      enumerable: desc?.enumerable ?? true,
      value: fn,
    });
  };

  if (rawSetTimeout && rawClearTimeout) {
    defineTimer("setTimeout", function setTimeout(cb: unknown, delay?: unknown, ...rest: unknown[]) {
      if (typeof cb !== "function") throw new _Error(`${label} setTimeout() requires a function callback.`);
      // Coerce delay BEFORE checking capacity so re-entrant `delay.valueOf()` cannot bypass `maxTimers`.
      const safeDelay = delay === undefined ? 0 : _Number(delay);
      if (isActive && !isActive()) {
        throw new _Error(`${label} setTimeout() is disabled while inactive.`);
      }
      if (setSize(timeouts) + pendingTimeouts >= maxTimers) {
        throw new _Error(`${label} setTimeout() active timer limit exceeded.`);
      }
      const ownerEpoch = epoch;
      let handle: unknown;
      pendingTimeouts++;
      try {
        handle = _ReflectApply(rawSetTimeout, target, [
          () => {
            _ReflectApply(_SetDelete, timeouts, [handle]);
            if (ownerEpoch !== epoch || (isActive && !isActive())) return;
            _ReflectApply(cb as (...a: unknown[]) => unknown, undefined, rest);
          },
          safeDelay,
        ]);
      } finally {
        pendingTimeouts--;
      }
      _ReflectApply(_SetAdd, timeouts, [handle]);
      return handle;
    });
    defineTimer("clearTimeout", function clearTimeout(id?: unknown) {
      if (_ReflectApply(_SetHas, timeouts, [id]) as boolean) {
        _ReflectApply(_SetDelete, timeouts, [id]);
        _ReflectApply(rawClearTimeout, target, [id]);
        return;
      }
      const n = _Number(id);
      if (_ReflectApply(_SetHas, timeouts, [n]) as boolean) {
        _ReflectApply(_SetDelete, timeouts, [n]);
        _ReflectApply(rawClearTimeout, target, [n]);
      }
    });
  }

  if (rawSetInterval && rawClearInterval) {
    defineTimer("setInterval", function setInterval(cb: unknown, delay?: unknown, ...rest: unknown[]) {
      if (typeof cb !== "function") throw new _Error(`${label} setInterval() requires a function callback.`);
      // Coerce delay BEFORE checking capacity so re-entrant `delay.valueOf()` cannot bypass `maxTimers`.
      const safeDelay = delay === undefined ? 0 : _Number(delay);
      if (isActive && !isActive()) {
        throw new _Error(`${label} setInterval() is disabled while inactive.`);
      }
      if (setSize(intervals) + pendingIntervals >= maxTimers) {
        throw new _Error(`${label} setInterval() active timer limit exceeded.`);
      }
      const ownerEpoch = epoch;
      let handle: unknown;
      pendingIntervals++;
      try {
        handle = _ReflectApply(rawSetInterval, target, [
          () => {
            if (ownerEpoch !== epoch || (isActive && !isActive())) {
              _ReflectApply(_SetDelete, intervals, [handle]);
              _ReflectApply(rawClearInterval, target, [handle]);
              return;
            }
            _ReflectApply(cb as (...a: unknown[]) => unknown, undefined, rest);
          },
          safeDelay,
        ]);
      } finally {
        pendingIntervals--;
      }
      _ReflectApply(_SetAdd, intervals, [handle]);
      return handle;
    });
    defineTimer("clearInterval", function clearInterval(id?: unknown) {
      if (_ReflectApply(_SetHas, intervals, [id]) as boolean) {
        _ReflectApply(_SetDelete, intervals, [id]);
        _ReflectApply(rawClearInterval, target, [id]);
        return;
      }
      const n = _Number(id);
      if (_ReflectApply(_SetHas, intervals, [n]) as boolean) {
        _ReflectApply(_SetDelete, intervals, [n]);
        _ReflectApply(rawClearInterval, target, [n]);
      }
    });
  }

  if (rawRaf && rawCancelRaf) {
    const scopedRaf = function requestAnimationFrame(cb: unknown) {
      if (typeof cb !== "function") throw new _Error(`${label} requestAnimationFrame() requires a function callback.`);
      if (isActive && !isActive()) {
        throw new _Error(`${label} requestAnimationFrame() is disabled while inactive.`);
      }
      if (setSize(rafs as Set<unknown>) + pendingRafs >= maxTimers) {
        throw new _Error(`${label} requestAnimationFrame() active callback limit exceeded.`);
      }
      const ownerEpoch = epoch;
      let handle = 0;
      pendingRafs++;
      try {
        handle = _ReflectApply(rawRaf, target, [
          (ts: number) => {
            _ReflectApply(_SetDelete, rafs, [handle]);
            if (ownerEpoch !== epoch || (isActive && !isActive())) return;
            _ReflectApply(cb as (t: number) => unknown, undefined, [ts]);
          },
        ]) as number;
      } finally {
        pendingRafs--;
      }
      _ReflectApply(_SetAdd, rafs, [handle]);
      return handle;
    };
    const scopedCancelRaf = function cancelAnimationFrame(id?: unknown) {
      const n = _Number(id);
      if (_ReflectApply(_SetHas, rafs, [n]) as boolean) {
        _ReflectApply(_SetDelete, rafs, [n]);
        _ReflectApply(rawCancelRaf, target, [n]);
      }
    };
    defineTimer("requestAnimationFrame", scopedRaf);
    defineTimer("cancelAnimationFrame", scopedCancelRaf);
    // Also lock Chromium/WebKit legacy rAF aliases so untrusted code cannot bypass epoch revocation or timer caps.
    if ("webkitRequestAnimationFrame" in target) defineTimer("webkitRequestAnimationFrame", scopedRaf);
    if ("webkitCancelAnimationFrame" in target) defineTimer("webkitCancelAnimationFrame", scopedCancelRaf);
  }

  return {
    resetEpoch() {
      epoch++;
      drain(timeouts, rawClearTimeout);
      drain(intervals, rawClearInterval);
      drain(rafs as Set<unknown>, rawCancelRaf as ((id: unknown) => unknown) | null);
    },
    getEpoch() {
      return epoch;
    },
  };
}

export interface ScopedEventListenersController {
  /** Begin enforcing untrusted listener restrictions (no-op if already active). */
  activate(): void;
  /** Remove all tracked untrusted listeners, clear common window/document `on*` handlers, and advance epoch. */
  resetEpoch(): void;
  /** Register a trusted host listener directly through the captured native `EventTarget.prototype.addEventListener`. */
  addHostListener(
    eventTarget: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  /** Current epoch counter. */
  getEpoch(): number;
}

export interface InstallScopedEventListenersOptions {
  /** Global window/target object (defaults to `globalThis`). */
  target?: Record<string, unknown>;
  /** Human-readable surface label used in error messages. */
  label: string;
  /** Maximum tracked untrusted listeners (default 256). */
  maxListeners?: number;
  /** Start bypassed while trusted initialization runs; call `activate()` before untrusted code executes. */
  initialBypass?: boolean;
  /** Optional predicate allowing one-shot `"ended"` listeners on AudioNodes (needed by Superdough voice cleanup). */
  allowAudioNodeEnded?: (receiver: unknown) => boolean;
  /** Snapshot initial `document.head`/`document.body` children on activation and prune untrusted DOM additions on `resetEpoch()`. */
  pruneAddedDomNodes?: boolean;
  /** Optional predicate; when it returns `false` while active, untrusted `addEventListener` registrations are rejected. */
  allowUntrustedRegistration?: () => boolean;
}

const RESETTABLE_EVENT_HANDLER_PROPS: readonly string[] = [
  "onresize",
  "onmousemove",
  "onmousedown",
  "onmouseup",
  "onpointermove",
  "onpointerdown",
  "onpointerup",
  "onkeydown",
  "onkeyup",
  "onkeypress",
  "onclick",
  "ondblclick",
  "onwheel",
  "onfocus",
  "onblur",
  "onhashchange",
  "onpopstate",
  "onvisibilitychange",
  "onanimationstart",
  "onanimationend",
  "onanimationiteration",
  "ontransitionend",
  "onerror",
  "onunhandledrejection",
  "onrejectionhandled",
];

/**
 * Install epoch-scoped `EventTarget.prototype.{addEventListener,removeEventListener}` guards,
 * disable Chromium's `EventTarget.prototype.when` Observable event-subscription bypass, and
 * lock `window.onmessage` / `window.onmessageerror` so untrusted sketches or patterns cannot
 * intercept host control `postMessage` payloads or persist event listeners across evaluations.
 *
 * Call BEFORE `lockWebAudioPrototypes()` so the wrapped `EventTarget.prototype` methods are
 * sealed non-configurably on the prototype.
 */
export function installScopedEventListeners(opts: InstallScopedEventListenersOptions): ScopedEventListenersController {
  const target = opts.target ?? (globalThis as Record<string, unknown>);
  const label = opts.label;
  const maxListeners = opts.maxListeners ?? 256;
  const allowAudioNodeEnded = opts.allowAudioNodeEnded;
  const allowUntrustedRegistration = opts.allowUntrustedRegistration;
  let active = !opts.initialBypass;
  let epoch = 0;
  let inEpochReset = false;

  interface ListenerEntry {
    receiver: object;
    type: string;
    original: EventListenerOrEventListenerObject;
    wrapped: EventListener;
    capture: boolean;
    signal?: AbortSignal;
    onAbort?: EventListener;
  }
  const activeListeners = new _Set<ListenerEntry>();
  const listenerSetSize = (): number =>
    _SetSizeGet ? (_ReflectApply(_SetSizeGet, activeListeners, []) as number) : activeListeners.size;
  const pruneAddedDomNodes = Boolean(opts.pruneAddedDomNodes);
  const initialDomNodes = new _WeakSet<object>();
  const capturedDomContainers = new _WeakSet<object>();
  const capturedDomRoots: object[] = [];
  const capturedDomChildren: Array<{ parent: object; children: object[] }> = [];
  const capturedDomParentSet = new _WeakSet<object>();
  const capturedStyleSnapshots: Array<{ node: object; text: string; disabled?: boolean; media?: string; typeAttr?: string | null }> = [];
  const capturedStyleNodes = new _WeakSet<object>();
  const capturedCharDataSnapshots: Array<{ node: object; data: string }> = [];
  const capturedCharDataNodes = new _WeakSet<object>();
  const nodeProto =
    typeof target.Node === "function"
      ? ((target.Node as { prototype?: Record<string, unknown> }).prototype ?? null)
      : null;
  const nodeFirstChildGet = nodeProto ? _ObjectGetOwnPropertyDescriptor(nodeProto, "firstChild")?.get : undefined;
  const nodeNextSiblingGet = nodeProto ? _ObjectGetOwnPropertyDescriptor(nodeProto, "nextSibling")?.get : undefined;
  const nodeNameGet = nodeProto ? _ObjectGetOwnPropertyDescriptor(nodeProto, "nodeName")?.get : undefined;
  const nodeTypeGet = nodeProto ? _ObjectGetOwnPropertyDescriptor(nodeProto, "nodeType")?.get : undefined;
  const nodeTextContentDesc = nodeProto ? _ObjectGetOwnPropertyDescriptor(nodeProto, "textContent") : undefined;
  const nodeTextContentGet = nodeTextContentDesc?.get;
  const nodeTextContentSet = nodeTextContentDesc?.set;
  const charDataProto =
    typeof target.CharacterData === "function"
      ? ((target.CharacterData as { prototype?: Record<string, unknown> }).prototype ?? null)
      : null;
  const charDataDesc = charDataProto ? _ObjectGetOwnPropertyDescriptor(charDataProto, "data") : undefined;
  const origCharDataGet = charDataDesc?.get;
  const origCharDataSet = charDataDesc?.set;
  const rawOps = nodeProto ? (_ReflectApply(_WeakMapGet, _rawNodeDomOps, [nodeProto]) as RawNodeDomOps | undefined) : undefined;
  const nodeAppendChild =
    rawOps?.appendChild ??
    (nodeProto && typeof _ObjectGetOwnPropertyDescriptor(nodeProto, "appendChild")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(nodeProto, "appendChild")!.value as (this: unknown, child: unknown) => unknown)
      : null);
  const nodeInsertBefore =
    rawOps?.insertBefore ??
    (nodeProto && typeof _ObjectGetOwnPropertyDescriptor(nodeProto, "insertBefore")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(nodeProto, "insertBefore")!.value as (
          this: unknown,
          child: unknown,
          ref: unknown,
        ) => unknown)
      : null);
  const nodeRemoveChild =
    rawOps?.removeChild ??
    (nodeProto && typeof _ObjectGetOwnPropertyDescriptor(nodeProto, "removeChild")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(nodeProto, "removeChild")!.value as (this: unknown, child: unknown) => unknown)
      : null);
  const docProtoForAnim =
    typeof target.Document === "function"
      ? ((target.Document as { prototype?: Record<string, unknown> }).prototype ?? null)
      : null;
  const docElementGet = docProtoForAnim ? _ObjectGetOwnPropertyDescriptor(docProtoForAnim, "documentElement")?.get : undefined;
  const docHeadGet = docProtoForAnim ? _ObjectGetOwnPropertyDescriptor(docProtoForAnim, "head")?.get : undefined;
  const docBodyGet = docProtoForAnim ? _ObjectGetOwnPropertyDescriptor(docProtoForAnim, "body")?.get : undefined;
  const docAdoptedSheetsDesc = docProtoForAnim
    ? _ObjectGetOwnPropertyDescriptor(docProtoForAnim, "adoptedStyleSheets")
    : undefined;
  const docAdoptedSheetsGet = docAdoptedSheetsDesc?.get;
  const docAdoptedSheetsSet = docAdoptedSheetsDesc?.set;
  const styleDisabledDesc =
    typeof target.HTMLStyleElement === "function" &&
    (target.HTMLStyleElement as { prototype?: Record<string, unknown> }).prototype
      ? _ObjectGetOwnPropertyDescriptor(
          (target.HTMLStyleElement as { prototype: Record<string, unknown> }).prototype,
          "disabled",
        )
      : undefined;
  const styleDisabledGet = styleDisabledDesc?.get;
  const styleDisabledSet = styleDisabledDesc?.set;
  const styleMediaDesc =
    typeof target.HTMLStyleElement === "function" &&
    (target.HTMLStyleElement as { prototype?: Record<string, unknown> }).prototype
      ? _ObjectGetOwnPropertyDescriptor(
          (target.HTMLStyleElement as { prototype: Record<string, unknown> }).prototype,
          "media",
        )
      : undefined;
  const styleMediaGet = styleMediaDesc?.get;
  const styleMediaSet = styleMediaDesc?.set;
  const elemProtoForStyle =
    typeof target.Element === "function"
      ? ((target.Element as { prototype?: Record<string, unknown> }).prototype ?? null)
      : null;
  const elemGetAttr =
    elemProtoForStyle && typeof _ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "getAttribute")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "getAttribute")!.value as (this: unknown, name: string) => string | null)
      : undefined;
  const elemSetAttr =
    elemProtoForStyle && typeof _ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "setAttribute")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "setAttribute")!.value as (this: unknown, name: string, value: string) => void)
      : undefined;
  const elemRemoveAttr =
    elemProtoForStyle && typeof _ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "removeAttribute")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "removeAttribute")!.value as (this: unknown, name: string) => void)
      : undefined;
  const elemSetAttrNS =
    elemProtoForStyle && typeof _ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "setAttributeNS")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "setAttributeNS")!.value as (
          this: unknown,
          ns: string | null,
          name: string,
          value: string,
        ) => void)
      : undefined;
  const elemRemoveAttrNS =
    elemProtoForStyle && typeof _ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "removeAttributeNS")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "removeAttributeNS")!.value as (
          this: unknown,
          ns: string | null,
          localName: string,
        ) => void)
      : undefined;
  const elemSetAttrNode =
    elemProtoForStyle && typeof _ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "setAttributeNode")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "setAttributeNode")!.value as (this: unknown, attr: object) => unknown)
      : undefined;
  const elemSetAttrNodeNS =
    elemProtoForStyle && typeof _ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "setAttributeNodeNS")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "setAttributeNodeNS")!.value as (this: unknown, attr: object) => unknown)
      : undefined;
  const elemRemoveAttrNode =
    elemProtoForStyle && typeof _ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "removeAttributeNode")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "removeAttributeNode")!.value as (this: unknown, attr: object) => unknown)
      : undefined;
  const elemAttributesGet = elemProtoForStyle
    ? _ObjectGetOwnPropertyDescriptor(elemProtoForStyle, "attributes")?.get
    : undefined;
  const namedNodeMapProto =
    typeof target.NamedNodeMap === "function"
      ? ((target.NamedNodeMap as { prototype?: Record<string, unknown> }).prototype ?? null)
      : null;
  const namedNodeMapLenGet = namedNodeMapProto
    ? _ObjectGetOwnPropertyDescriptor(namedNodeMapProto, "length")?.get
    : undefined;
  const namedNodeMapItem =
    namedNodeMapProto && typeof _ObjectGetOwnPropertyDescriptor(namedNodeMapProto, "item")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(namedNodeMapProto, "item")!.value as (this: unknown, idx: number) => unknown)
      : undefined;
  const attrProtoForReset =
    typeof target.Attr === "function"
      ? ((target.Attr as { prototype?: Record<string, unknown> }).prototype ?? null)
      : null;
  const attrNsGet = attrProtoForReset ? _ObjectGetOwnPropertyDescriptor(attrProtoForReset, "namespaceURI")?.get : undefined;
  const attrNameGet = attrProtoForReset ? _ObjectGetOwnPropertyDescriptor(attrProtoForReset, "name")?.get : undefined;
  const attrLocalNameGet = attrProtoForReset ? _ObjectGetOwnPropertyDescriptor(attrProtoForReset, "localName")?.get : undefined;
  const attrValueDesc = attrProtoForReset ? _ObjectGetOwnPropertyDescriptor(attrProtoForReset, "value") : undefined;
  const attrValueGet = attrValueDesc?.get;
  const attrValueSet = attrValueDesc?.set;
  const attrOwnerElementGet = attrProtoForReset ? _ObjectGetOwnPropertyDescriptor(attrProtoForReset, "ownerElement")?.get : undefined;
  const docTitleDesc = docProtoForAnim ? _ObjectGetOwnPropertyDescriptor(docProtoForAnim, "title") : undefined;
  const origDocTitleGet = docTitleDesc?.get;
  const origDocTitleSet = docTitleDesc?.set;
  let baselineDocTitle: string | undefined;
  let hasBaselineDocTitle = false;
  let capturedScreenOrientation: Record<string, unknown> | null = null;
  let capturedNavConnection: Record<string, unknown> | null = null;
  try {
    const scr = target.screen as Record<string, unknown> | undefined;
    if (scr && typeof scr === "object" && scr.orientation && typeof scr.orientation === "object") {
      capturedScreenOrientation = scr.orientation as Record<string, unknown>;
    }
  } catch { /* ignore */ }
  try {
    const nav = target.navigator as Record<string, unknown> | undefined;
    if (nav && typeof nav === "object" && nav.connection && typeof nav.connection === "object") {
      capturedNavConnection = nav.connection as Record<string, unknown>;
    }
  } catch { /* ignore */ }
  const capturedPerformance =
    target.performance && typeof target.performance === "object" ? (target.performance as Record<string, unknown>) : null;
  let capturedVisualViewport: Record<string, unknown> | null = null;
  let capturedDocumentFonts: Record<string, unknown> | null = null;
  let capturedWindowControlsOverlay: Record<string, unknown> | null = null;
  try {
    if (target.visualViewport && typeof target.visualViewport === "object") {
      capturedVisualViewport = target.visualViewport as Record<string, unknown>;
    }
  } catch { /* ignore */ }
  try {
    const docRef = target.document as Record<string, unknown> | undefined;
    if (docRef && typeof docRef === "object" && docRef.fonts && typeof docRef.fonts === "object") {
      capturedDocumentFonts = docRef.fonts as Record<string, unknown>;
    }
  } catch { /* ignore */ }
  try {
    const nav = target.navigator as Record<string, unknown> | undefined;
    if (nav && typeof nav === "object" && nav.windowControlsOverlay && typeof nav.windowControlsOverlay === "object") {
      capturedWindowControlsOverlay = nav.windowControlsOverlay as Record<string, unknown>;
    }
  } catch { /* ignore */ }
  const perfProto =
    typeof target.Performance === "function"
      ? ((target.Performance as { prototype?: Record<string, unknown> }).prototype ?? null)
      : capturedPerformance
        ? (_ObjectGetPrototypeOf(capturedPerformance) as Record<string, unknown> | null)
        : null;
  const origPerfClearMarks =
    (perfProto && typeof _ObjectGetOwnPropertyDescriptor(perfProto, "clearMarks")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(perfProto, "clearMarks")!.value as (this: unknown) => void)
      : capturedPerformance && typeof _ObjectGetOwnPropertyDescriptor(capturedPerformance, "clearMarks")?.value === "function"
        ? (_ObjectGetOwnPropertyDescriptor(capturedPerformance, "clearMarks")!.value as (this: unknown) => void)
        : undefined);
  const origPerfClearMeasures =
    (perfProto && typeof _ObjectGetOwnPropertyDescriptor(perfProto, "clearMeasures")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(perfProto, "clearMeasures")!.value as (this: unknown) => void)
      : capturedPerformance && typeof _ObjectGetOwnPropertyDescriptor(capturedPerformance, "clearMeasures")?.value === "function"
        ? (_ObjectGetOwnPropertyDescriptor(capturedPerformance, "clearMeasures")!.value as (this: unknown) => void)
        : undefined);
  const origPerfClearResourceTimings =
    (perfProto && typeof _ObjectGetOwnPropertyDescriptor(perfProto, "clearResourceTimings")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(perfProto, "clearResourceTimings")!.value as (this: unknown) => void)
      : capturedPerformance &&
          typeof _ObjectGetOwnPropertyDescriptor(capturedPerformance, "clearResourceTimings")?.value === "function"
        ? (_ObjectGetOwnPropertyDescriptor(capturedPerformance, "clearResourceTimings")!.value as (this: unknown) => void)
        : undefined);
  const origPerfSetResourceTimingBufferSize =
    (perfProto && typeof _ObjectGetOwnPropertyDescriptor(perfProto, "setResourceTimingBufferSize")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(perfProto, "setResourceTimingBufferSize")!.value as (this: unknown, maxSize: number) => void)
      : capturedPerformance &&
          typeof _ObjectGetOwnPropertyDescriptor(capturedPerformance, "setResourceTimingBufferSize")?.value === "function"
        ? (_ObjectGetOwnPropertyDescriptor(capturedPerformance, "setResourceTimingBufferSize")!.value as (this: unknown, maxSize: number) => void)
        : undefined);
  const winProtoForName =
    typeof target.Window === "function"
      ? ((target.Window as { prototype?: Record<string, unknown> }).prototype ?? null)
      : null;
  const origWindowNameDesc =
    _ObjectGetOwnPropertyDescriptor(target, "name") ??
    (winProtoForName ? _ObjectGetOwnPropertyDescriptor(winProtoForName, "name") : undefined);
  const origWindowNameGet = origWindowNameDesc?.get;
  const origWindowNameSet = origWindowNameDesc?.set;
  const origWindowNameIsOwn = _ObjectGetOwnPropertyDescriptor(target, "name") !== undefined;
  const origWindowStatusDesc =
    _ObjectGetOwnPropertyDescriptor(target, "status") ??
    (winProtoForName ? _ObjectGetOwnPropertyDescriptor(winProtoForName, "status") : undefined);
  const origWindowStatusGet = origWindowStatusDesc?.get;
  const origWindowStatusSet = origWindowStatusDesc?.set;
  const origWindowStatusIsOwn = _ObjectGetOwnPropertyDescriptor(target, "status") !== undefined;
  const origDocGetSelection =
    docProtoForAnim && typeof _ObjectGetOwnPropertyDescriptor(docProtoForAnim, "getSelection")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(docProtoForAnim, "getSelection")!.value as (this: unknown) => unknown)
      : null;
  const selProtoForReset =
    typeof target.Selection === "function"
      ? ((target.Selection as { prototype?: Record<string, unknown> }).prototype ?? null)
      : null;
  const origSelRemoveAllRanges =
    selProtoForReset && typeof _ObjectGetOwnPropertyDescriptor(selProtoForReset, "removeAllRanges")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(selProtoForReset, "removeAllRanges")!.value as (this: unknown) => void)
      : null;
  const origDocDesignModeSet =
    docProtoForAnim ? _ObjectGetOwnPropertyDescriptor(docProtoForAnim, "designMode")?.set : undefined;
  const origDocDirSet =
    docProtoForAnim ? _ObjectGetOwnPropertyDescriptor(docProtoForAnim, "dir")?.set : undefined;
  const docXmlStandaloneDesc = docProtoForAnim
    ? _ObjectGetOwnPropertyDescriptor(docProtoForAnim, "xmlStandalone")
    : undefined;
  const origDocXmlStandaloneSet =
    docXmlStandaloneDesc && docXmlStandaloneDesc.configurable !== false ? docXmlStandaloneDesc.set : undefined;
  const origElementNonceSetters: Array<(this: unknown, value: string) => void> = [];
  for (const ctorName of ["HTMLElement", "SVGElement", "MathMLElement"] as const) {
    const ctor = target[ctorName];
    const proto = typeof ctor === "function" ? ((ctor as { prototype?: Record<string, unknown> }).prototype ?? undefined) : undefined;
    if (!proto) continue;
    const d = _ObjectGetOwnPropertyDescriptor(proto, "nonce");
    if (d && d.configurable !== false && typeof d.set === "function") {
      origElementNonceSetters[origElementNonceSetters.length] = d.set as (this: unknown, value: string) => void;
    }
  }
  const origAriaElementSetters: Array<(this: unknown, value: null) => void> = [];
  if (elemProtoForStyle) {
    for (const propName of _ObjectGetOwnPropertyNames(elemProtoForStyle)) {
      if (!/^aria.*Elements?$/.test(propName)) continue;
      const d = _ObjectGetOwnPropertyDescriptor(elemProtoForStyle, propName);
      if (d && d.configurable !== false && typeof d.set === "function") {
        origAriaElementSetters[origAriaElementSetters.length] = d.set as (this: unknown, value: null) => void;
      }
    }
  }
  const capturedHistory =
    target.history && typeof target.history === "object" ? (target.history as Record<string, unknown>) : null;
  const historyProtoForReset =
    typeof target.History === "function"
      ? ((target.History as { prototype?: Record<string, unknown> }).prototype ?? null)
      : capturedHistory
        ? (_ObjectGetPrototypeOf(capturedHistory) as Record<string, unknown> | null)
        : null;
  const origHistoryScrollRestorationSet =
    historyProtoForReset ? _ObjectGetOwnPropertyDescriptor(historyProtoForReset, "scrollRestoration")?.set : undefined;
  const capturedLocation =
    target.location && typeof target.location === "object" ? (target.location as Record<string, unknown>) : null;
  const locationHashDesc =
    (capturedLocation ? _ObjectGetOwnPropertyDescriptor(capturedLocation, "hash") : undefined) ??
    (typeof target.Location === "function"
      ? _ObjectGetOwnPropertyDescriptor(
          ((target.Location as { prototype?: Record<string, unknown> }).prototype ?? {}),
          "hash",
        )
      : undefined);
  const origLocationHashGet = locationHashDesc?.get;
  const origLocationHashSet = locationHashDesc?.set;
  let capturedCssHighlights: object | null = null;
  let origCssHighlightsClear: ((this: unknown) => void) | undefined;
  try {
    const cssObj = target.CSS as Record<string, unknown> | undefined;
    if (cssObj && (typeof cssObj === "object" || typeof cssObj === "function")) {
      const hl = cssObj.highlights;
      if (hl && typeof hl === "object") {
        capturedCssHighlights = hl;
        const hlProto = _ObjectGetPrototypeOf(hl) as Record<string, unknown> | null;
        const clearDesc =
          (hlProto ? _ObjectGetOwnPropertyDescriptor(hlProto, "clear") : undefined) ??
          _ObjectGetOwnPropertyDescriptor(hl, "clear");
        if (clearDesc && typeof clearDesc.value === "function") {
          origCssHighlightsClear = clearDesc.value as (this: unknown) => void;
        }
      }
    }
  } catch { /* ignore */ }
  const origDocGetAnimations =
    docProtoForAnim && typeof _ObjectGetOwnPropertyDescriptor(docProtoForAnim, "getAnimations")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(docProtoForAnim, "getAnimations")!.value as (this: unknown) => unknown[])
      : null;
  const animProto =
    typeof target.Animation === "function"
      ? ((target.Animation as { prototype?: Record<string, unknown> }).prototype ?? null)
      : target === globalThis
        ? _capturedAnimationProto
        : null;
  const origAnimCancel =
    animProto && typeof _ObjectGetOwnPropertyDescriptor(animProto, "cancel")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(animProto, "cancel")!.value as (this: unknown) => unknown)
      : target === globalThis
        ? _capturedAnimationCancel
        : null;
  const capturedDoc =
    target.document && typeof target.document === "object" ? (target.document as Record<string, unknown>) : null;
  const readDocProp = (
    doc: Record<string, unknown> | null,
    getter: ((this: unknown) => unknown) | undefined,
    prop: string,
  ): unknown => {
    if (!doc) return null;
    if (typeof getter === "function") {
      try {
        return _ReflectApply(getter, doc, []);
      } catch {
        return null;
      }
    }
    return doc[prop];
  };
  let capturedDocEl: Record<string, unknown> | null = null;
  let capturedHeadEl: Record<string, unknown> | null = null;
  let capturedBodyEl: Record<string, unknown> | null = null;
  type CapturedAttrEntry = { ns: string | null; name: string; localName: string; value: string; attrNode: object };
  const capturedBaselineAttrs: Array<{ node: object; attrs: CapturedAttrEntry[] }> = [];
  const capturedBaselineAttrNodes = new _WeakSet<object>();
  const readElementAttrs = (el: object): CapturedAttrEntry[] | null => {
    try {
      const map = elemAttributesGet
        ? _ReflectApply(elemAttributesGet, el, [])
        : (el as { attributes?: unknown }).attributes;
      if (!map || typeof map !== "object") return null;
      const rawLen = namedNodeMapLenGet
        ? _ReflectApply(namedNodeMapLenGet, map, [])
        : (map as { length?: unknown }).length;
      if (typeof rawLen !== "number" || !Number.isFinite(rawLen) || rawLen < 0) return null;
      const out: CapturedAttrEntry[] = [];
      for (let i = 0; i < rawLen; i++) {
        const attr = namedNodeMapItem
          ? _ReflectApply(namedNodeMapItem, map, [i])
          : (map as Record<number, unknown>)[i];
        if (!attr || typeof attr !== "object") continue;
        const nsVal = attrNsGet
          ? _ReflectApply(attrNsGet, attr, [])
          : (attr as { namespaceURI?: unknown }).namespaceURI;
        const nameVal = attrNameGet
          ? _ReflectApply(attrNameGet, attr, [])
          : (attr as { name?: unknown }).name;
        const localVal = attrLocalNameGet
          ? _ReflectApply(attrLocalNameGet, attr, [])
          : (attr as { localName?: unknown }).localName;
        const valVal = attrValueGet
          ? _ReflectApply(attrValueGet, attr, [])
          : (attr as { value?: unknown }).value;
        if (typeof nameVal !== "string" || typeof valVal !== "string") continue;
        out[out.length] = {
          ns: typeof nsVal === "string" ? nsVal : null,
          name: nameVal,
          localName: typeof localVal === "string" ? localVal : nameVal,
          value: valVal,
          attrNode: attr,
        };
      }
      return out;
    } catch {
      return null;
    }
  };
  const snapshotBaselineElementAttrs = (el: object): void => {
    if (_ReflectApply(_WeakSetHas, capturedBaselineAttrNodes, [el]) as boolean) return;
    const attrs = readElementAttrs(el);
    if (!attrs) return;
    _ReflectApply(_WeakSetAdd, capturedBaselineAttrNodes, [el]);
    capturedBaselineAttrs[capturedBaselineAttrs.length] = { node: el, attrs };
  };
  const captureBaselineTitle = (): void => {
    const doc = capturedDoc ?? (target.document && typeof target.document === "object" ? (target.document as Record<string, unknown>) : null);
    if (!doc) return;
    try {
      const t = origDocTitleGet ? _ReflectApply(origDocTitleGet, doc, []) : doc.title;
      if (typeof t === "string") {
        baselineDocTitle = t;
        hasBaselineDocTitle = true;
      }
    } catch {
      /* ignore */
    }
  };
  const recordBaselineSubtree = (root: object, depth: number, insideStyle = false): boolean => {
    if (!nodeFirstChildGet || !nodeNextSiblingGet || depth > 64) return false;
    let child: unknown;
    try {
      child = _ReflectApply(nodeFirstChildGet, root, []);
    } catch {
      return false;
    }
    let clean = true;
    const directChildren: object[] = [];
    const recordChildren = !insideStyle && !(_ReflectApply(_WeakSetHas, capturedDomParentSet, [root]) as boolean);
    let snapIdx = -1;
    if (recordChildren) {
      _ReflectApply(_WeakSetAdd, capturedDomParentSet, [root]);
      snapIdx = capturedDomChildren.length;
      capturedDomChildren[snapIdx] = { parent: root, children: directChildren };
    }
    while (child && typeof child === "object") {
      if (recordChildren) directChildren[directChildren.length] = child;
      _ReflectApply(_WeakSetAdd, initialDomNodes, [child]);
      snapshotBaselineElementAttrs(child);
      let childIsStyle = false;
      if (nodeNameGet && nodeTextContentGet) {
        try {
          const nName = _ReflectApply(nodeNameGet, child, []);
          if (typeof nName === "string" && _ReflectApply(_StringToLowerCase, nName, []) === "style") {
            childIsStyle = true;
            if (!(_ReflectApply(_WeakSetHas, capturedStyleNodes, [child]) as boolean)) {
              const text = _ReflectApply(nodeTextContentGet, child, []);
              if (typeof text === "string") {
                const snap: { node: object; text: string; disabled?: boolean; media?: string; typeAttr?: string | null } = { node: child, text };
                if (styleDisabledGet) {
                  try {
                    const d = _ReflectApply(styleDisabledGet, child, []);
                    if (typeof d === "boolean") snap.disabled = d;
                  } catch { /* ignore */ }
                }
                if (styleMediaGet) {
                  try {
                    const m = _ReflectApply(styleMediaGet, child, []);
                    if (typeof m === "string") snap.media = m;
                  } catch { /* ignore */ }
                }
                if (elemGetAttr) {
                  try {
                    const t = _ReflectApply(elemGetAttr, child, ["type"]);
                    if (t === null || typeof t === "string") snap.typeAttr = t;
                  } catch { /* ignore */ }
                }
                _ReflectApply(_WeakSetAdd, capturedStyleNodes, [child]);
                capturedStyleSnapshots[capturedStyleSnapshots.length] = snap;
              }
            }
          }
        } catch {
          /* ignore non-standard node */
        }
      }
      // Snapshot baseline CharacterData nodes (Text/CDATASection/Comment outside `<style>`) so
      // Epoch 1 mutations via `.data`/`appendData()`/`nodeValue`/`textContent` are restored in `resetEpoch()`.
      if (!insideStyle && !childIsStyle && !(_ReflectApply(_WeakSetHas, capturedCharDataNodes, [child]) as boolean)) {
        try {
          const nType = nodeTypeGet
            ? _ReflectApply(nodeTypeGet, child, [])
            : (child as { nodeType?: unknown }).nodeType;
          if (nType === 3 || nType === 4 || nType === 8) {
            const rawData = origCharDataGet
              ? _ReflectApply(origCharDataGet, child, [])
              : typeof (child as { data?: unknown }).data === "string"
                ? (child as { data: string }).data
                : nodeTextContentGet
                  ? _ReflectApply(nodeTextContentGet, child, [])
                  : undefined;
            if (typeof rawData === "string") {
              _ReflectApply(_WeakSetAdd, capturedCharDataNodes, [child]);
              capturedCharDataSnapshots[capturedCharDataSnapshots.length] = { node: child, data: rawData };
            }
          }
        } catch {
          /* ignore non-standard node */
        }
      }
      if (!recordBaselineSubtree(child, depth + 1, insideStyle || childIsStyle)) clean = false;
      try {
        child = _ReflectApply(nodeNextSiblingGet, child, []);
      } catch {
        clean = false;
        break;
      }
    }
    return clean;
  };
  const captureDomBaseline = (): void => {
    const doc = capturedDoc ?? (target.document && typeof target.document === "object" ? (target.document as Record<string, unknown>) : null);
    if (!doc) return;
    captureBaselineTitle();
    const docEl = readDocProp(doc, docElementGet, "documentElement");
    const headEl = readDocProp(doc, docHeadGet, "head");
    const bodyEl = readDocProp(doc, docBodyGet, "body");
    if (!capturedDocEl && docEl && typeof docEl === "object") capturedDocEl = docEl as Record<string, unknown>;
    if (!capturedHeadEl && headEl && typeof headEl === "object") capturedHeadEl = headEl as Record<string, unknown>;
    if (!capturedBodyEl && bodyEl && typeof bodyEl === "object") capturedBodyEl = bodyEl as Record<string, unknown>;
    for (const container of [capturedDocEl, capturedHeadEl, capturedBodyEl]) {
      if (container && typeof container === "object") snapshotBaselineElementAttrs(container);
    }
    if (!pruneAddedDomNodes || !nodeFirstChildGet || !nodeNextSiblingGet) return;
    // Include `doc` so direct `Document` children (e.g. `document.appendChild(document.createComment(...))`
    // or `ProcessingInstruction`s outside `<html>`) are also recorded and pruned on `resetEpoch()`.
    for (const container of [doc, capturedDocEl, capturedHeadEl, capturedBodyEl]) {
      if (!container || typeof container !== "object") continue;
      if (_ReflectApply(_WeakSetHas, capturedDomContainers, [container]) as boolean) continue;
      _ReflectApply(_WeakSetAdd, initialDomNodes, [container]);
      const traversedCleanly = recordBaselineSubtree(container, 0);
      if (traversedCleanly) {
        _ReflectApply(_WeakSetAdd, capturedDomContainers, [container]);
        capturedDomRoots[capturedDomRoots.length] = container;
      }
    }
  };
  const inlineEventHostProtos = (): unknown[] => {
    const seenProtos = new _WeakSet<object>();
    const hosts: object[] = [];
    const addHost = (candidate: unknown) => {
      if (!candidate || typeof candidate !== "object") return;
      if (_ReflectApply(_WeakSetHas, seenProtos, [candidate]) as boolean) return;
      _ReflectApply(_WeakSetAdd, seenProtos, [candidate]);
      hosts[hosts.length] = candidate;
    };
    const explicit: unknown[] = [
      target,
      typeof target.Window === "function" ? (target.Window as { prototype?: unknown }).prototype : null,
      typeof target.Document === "function" ? (target.Document as { prototype?: unknown }).prototype : null,
      typeof target.HTMLElement === "function" ? (target.HTMLElement as { prototype?: unknown }).prototype : null,
      typeof target.Element === "function" ? (target.Element as { prototype?: unknown }).prototype : null,
      typeof target.SVGElement === "function" ? (target.SVGElement as { prototype?: unknown }).prototype : null,
      typeof target.MathMLElement === "function" ? (target.MathMLElement as { prototype?: unknown }).prototype : null,
      typeof target.HTMLBodyElement === "function" ? (target.HTMLBodyElement as { prototype?: unknown }).prototype : null,
      typeof target.HTMLFrameSetElement === "function" ? (target.HTMLFrameSetElement as { prototype?: unknown }).prototype : null,
      typeof target.Animation === "function"
        ? (target.Animation as { prototype?: unknown }).prototype
        : target === globalThis
          ? _capturedAnimationProto
          : null,
      typeof target.FontFaceSet === "function" ? (target.FontFaceSet as { prototype?: unknown }).prototype : null,
      typeof target.Performance === "function" ? (target.Performance as { prototype?: unknown }).prototype : null,
      typeof target.BaseAudioContext === "function" ? (target.BaseAudioContext as { prototype?: unknown }).prototype : null,
      typeof target.AudioContext === "function" ? (target.AudioContext as { prototype?: unknown }).prototype : null,
      typeof target.OfflineAudioContext === "function" ? (target.OfflineAudioContext as { prototype?: unknown }).prototype : null,
      typeof target.AudioScheduledSourceNode === "function" ? (target.AudioScheduledSourceNode as { prototype?: unknown }).prototype : null,
      typeof target.ScriptProcessorNode === "function" ? (target.ScriptProcessorNode as { prototype?: unknown }).prototype : null,
      typeof target.AudioWorkletNode === "function" ? (target.AudioWorkletNode as { prototype?: unknown }).prototype : null,
      typeof target.XMLHttpRequestEventTarget === "function" ? (target.XMLHttpRequestEventTarget as { prototype?: unknown }).prototype : null,
      typeof target.XMLHttpRequest === "function" ? (target.XMLHttpRequest as { prototype?: unknown }).prototype : null,
      typeof target.HTMLMediaElement === "function" ? (target.HTMLMediaElement as { prototype?: unknown }).prototype : null,
      typeof target.HTMLVideoElement === "function" ? (target.HTMLVideoElement as { prototype?: unknown }).prototype : null,
      typeof target.OffscreenCanvas === "function" ? (target.OffscreenCanvas as { prototype?: unknown }).prototype : null,
      typeof target.MediaQueryList === "function" ? (target.MediaQueryList as { prototype?: unknown }).prototype : null,
      typeof target.VisualViewport === "function" ? (target.VisualViewport as { prototype?: unknown }).prototype : null,
      typeof target.ScreenOrientation === "function" ? (target.ScreenOrientation as { prototype?: unknown }).prototype : null,
      typeof target.NetworkInformation === "function" ? (target.NetworkInformation as { prototype?: unknown }).prototype : null,
      typeof target.PermissionStatus === "function" ? (target.PermissionStatus as { prototype?: unknown }).prototype : null,
      typeof target.FileReader === "function" ? (target.FileReader as { prototype?: unknown }).prototype : null,
      typeof target.AbortSignal === "function" ? (target.AbortSignal as { prototype?: unknown }).prototype : null,
      typeof target.TextTrackList === "function" ? (target.TextTrackList as { prototype?: unknown }).prototype : null,
      typeof target.TextTrack === "function" ? (target.TextTrack as { prototype?: unknown }).prototype : null,
      typeof target.TextTrackCue === "function" ? (target.TextTrackCue as { prototype?: unknown }).prototype : null,
      typeof target.VTTCue === "function" ? (target.VTTCue as { prototype?: unknown }).prototype : null,
      typeof target.CloseWatcher === "function" ? (target.CloseWatcher as { prototype?: unknown }).prototype : null,
      typeof target.WindowControlsOverlay === "function" ? (target.WindowControlsOverlay as { prototype?: unknown }).prototype : null,
      typeof target.EditContext === "function" ? (target.EditContext as { prototype?: unknown }).prototype : null,
      typeof target.RemotePlayback === "function"
        ? (target.RemotePlayback as { prototype?: unknown }).prototype
        : target === globalThis
          ? _capturedRemotePlaybackProto
          : null,
      typeof target.MediaStream === "function"
        ? (target.MediaStream as { prototype?: unknown }).prototype
        : target === globalThis
          ? _capturedMediaStreamProto
          : null,
      typeof target.MediaStreamTrack === "function"
        ? (target.MediaStreamTrack as { prototype?: unknown }).prototype
        : target === globalThis
          ? _capturedMediaStreamTrackProto
          : null,
      typeof target.SpeechRecognition === "function" ? (target.SpeechRecognition as { prototype?: unknown }).prototype : null,
      typeof target.webkitSpeechRecognition === "function" ? (target.webkitSpeechRecognition as { prototype?: unknown }).prototype : null,
    ];
    for (let i = 0; i < explicit.length; i++) addHost(explicit[i]);
    // Also discover any remaining EventTarget subclass prototypes exposed on the global object
    // via descriptor inspection (zero getter invocation) so newly added Chromium EventTargets
    // cannot retain unwrapped `on*` inline handlers across epochs.
    const etPrototype =
      typeof target.EventTarget === "function"
        ? ((target.EventTarget as { prototype?: unknown }).prototype ?? null)
        : null;
    const msgPortPrototype =
      typeof target.MessagePort === "function"
        ? ((target.MessagePort as { prototype?: unknown }).prototype ?? null)
        : null;
    if (etPrototype && typeof etPrototype === "object") {
      try {
        const gNames = _ObjectGetOwnPropertyNames(target);
        for (let gi = 0; gi < gNames.length; gi++) {
          const gDesc = _ObjectGetOwnPropertyDescriptor(target, gNames[gi]);
          if (!gDesc || typeof gDesc.value !== "function") continue;
          const pDesc = _ObjectGetOwnPropertyDescriptor(gDesc.value, "prototype");
          const proto = pDesc && typeof pDesc.value === "object" ? pDesc.value : null;
          if (!proto || proto === msgPortPrototype) continue;
          let cur: unknown = proto;
          let inheritsEt = false;
          const chain: object[] = [];
          for (let hops = 0; cur && typeof cur === "object" && hops < 16; hops++) {
            if (cur === etPrototype) {
              inheritsEt = true;
              break;
            }
            if (cur !== msgPortPrototype) chain[chain.length] = cur;
            cur = _ObjectGetPrototypeOf(cur);
          }
          if (inheritsEt) {
            for (let ci = 0; ci < chain.length; ci++) addHost(chain[ci]);
          }
        }
      } catch {
        /* ignore host enumeration errors */
      }
    }
    return hosts;
  };
  const allResettableHandlerProps: string[] = [];
  (() => {
    const seen = new _Set<string>();
    const addProp = (name: string) => {
      if (name === "onmessage" || name === "onmessageerror") return;
      if (_ReflectApply(_SetHas, seen, [name]) as boolean) return;
      _ReflectApply(_SetAdd, seen, [name]);
      allResettableHandlerProps[allResettableHandlerProps.length] = name;
    };
    for (let i = 0; i < RESETTABLE_EVENT_HANDLER_PROPS.length; i++) {
      addProp(RESETTABLE_EVENT_HANDLER_PROPS[i]);
    }
    const hosts = inlineEventHostProtos();
    for (let hi = 0; hi < hosts.length; hi++) {
      const h = hosts[hi];
      if (!h || typeof h !== "object") continue;
      try {
        const names = _ObjectGetOwnPropertyNames(h);
        for (let ni = 0; ni < names.length; ni++) {
          const k = names[ni];
          if (k.length > 2 && (_ReflectApply(_StringStartsWith, k, ["on"]) as boolean)) {
            addProp(k);
          }
        }
      } catch {
        /* ignore */
      }
    }
  })();
  const abortSignalAbortedGet =
    typeof target.AbortSignal === "function"
      ? _ObjectGetOwnPropertyDescriptor(
          (target.AbortSignal as { prototype?: Record<string, unknown> }).prototype ?? {},
          "aborted",
        )?.get
      : undefined;
  const isSignalAborted = (sig: AbortSignal): boolean => {
    if (typeof abortSignalAbortedGet === "function") {
      try {
        return Boolean(_ReflectApply(abortSignalAbortedGet, sig, []));
      } catch {
        /* non-AbortSignal object; let native addEventListener validate it */
      }
    }
    return Boolean((sig as { aborted?: unknown }).aborted);
  };

  const eventTargetCtor = target.EventTarget as { prototype?: Record<string, unknown> } | undefined;
  const etProto = eventTargetCtor?.prototype;
  const origAdd =
    etProto && typeof _ObjectGetOwnPropertyDescriptor(etProto, "addEventListener")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(etProto, "addEventListener")!.value as (
          this: unknown,
          type: string,
          listener: EventListenerOrEventListenerObject | null,
          options?: boolean | AddEventListenerOptions,
        ) => void)
      : null;
  const origRemove =
    etProto && typeof _ObjectGetOwnPropertyDescriptor(etProto, "removeEventListener")?.value === "function"
      ? (_ObjectGetOwnPropertyDescriptor(etProto, "removeEventListener")!.value as (
          this: unknown,
          type: string,
          listener: EventListenerOrEventListenerObject | null,
          options?: boolean | EventListenerOptions,
        ) => void)
      : null;

  const detachAbortCleanup = (entry: ListenerEntry): void => {
    if (entry.signal && entry.onAbort && origRemove) {
      try {
        _ReflectApply(origRemove, entry.signal, ["abort", entry.onAbort, false]);
      } catch {
        /* ignore */
      }
      entry.signal = undefined;
      entry.onAbort = undefined;
    }
  };

  const untrackEntry = (entry: ListenerEntry): void => {
    _ReflectApply(_SetDelete, activeListeners, [entry]);
    detachAbortCleanup(entry);
  };

  const extractCapture = (options: unknown): boolean => {
    if (typeof options === "boolean") return options;
    if (options && typeof options === "object") {
      return Boolean((options as { capture?: unknown }).capture);
    }
    return false;
  };

  const findEntry = (
    receiver: object,
    type: string,
    original: EventListenerOrEventListenerObject,
    capture: boolean,
  ): ListenerEntry | null => {
    const iter = _ReflectApply(_SetValues, activeListeners, []) as IterableIterator<ListenerEntry>;
    for (;;) {
      const step = _ReflectApply(_SetIterNext, iter, []) as IteratorResult<ListenerEntry>;
      if (step.done) return null;
      const entry = step.value;
      if (entry.receiver === receiver && entry.type === type && entry.original === original && entry.capture === capture) {
        return entry;
      }
    }
  };

  const lockBlockedMessageHandlers = () => {
    const windowProto =
      typeof target.Window === "function"
        ? ((target.Window as { prototype?: Record<string, unknown> }).prototype ?? null)
        : null;
    const bodyProto =
      typeof target.HTMLBodyElement === "function"
        ? ((target.HTMLBodyElement as { prototype?: Record<string, unknown> }).prototype ?? null)
        : null;
    const framesetProto =
      typeof target.HTMLFrameSetElement === "function"
        ? ((target.HTMLFrameSetElement as { prototype?: Record<string, unknown> }).prototype ?? null)
        : null;
    const doc = target.document && typeof target.document === "object" ? (target.document as Record<string, unknown>) : null;
    const bodyEl = doc && doc.body && typeof doc.body === "object" ? (doc.body as Record<string, unknown>) : null;
    // Clear any pre-existing inline message handler before locking the accessors non-configurably.
    for (const clearTarget of [target, bodyEl]) {
      if (!clearTarget) continue;
      for (const prop of ["onmessage", "onmessageerror"] as const) {
        try {
          if (clearTarget[prop] != null) clearTarget[prop] = null;
        } catch {
          /* ignore */
        }
      }
    }
    // Lock `onmessage` / `onmessageerror` on Window AND WindowEventHandlers mixins
    // (`HTMLBodyElement.prototype`, `HTMLFrameSetElement.prototype`) so untrusted code cannot
    // attach persistent window message handlers via `document.createElement("body").onmessage = fn`.
    for (const host of [target, windowProto, bodyProto, framesetProto]) {
      if (!host || typeof host !== "object") continue;
      for (const prop of ["onmessage", "onmessageerror"] as const) {
        const desc = _ObjectGetOwnPropertyDescriptor(host, prop);
        if (desc && desc.configurable === false) continue;
        try {
          _ObjectDefineProperty(host, prop, {
            configurable: false,
            enumerable: desc?.enumerable ?? true,
            get() {
              return null;
            },
            set() {
              throw new _Error(`${label} cannot assign ${prop}.`);
            },
          });
        } catch {
          /* ignore non-redefinable host property */
        }
      }
    }
    // Disable auxiliary untracked native timer/animation callback APIs (`AbortSignal.timeout`,
    // `Element.prototype.animate`, `Document.prototype.getAnimations`) that otherwise bypass
    // epoch-scoped timers and listeners in reused desktop iframes.
    const abortSignalCtor = target.AbortSignal as Record<string, unknown> | undefined;
    if (typeof abortSignalCtor === "function") {
      const timeoutDesc = _ObjectGetOwnPropertyDescriptor(abortSignalCtor, "timeout");
      if (timeoutDesc && timeoutDesc.configurable !== false) {
        try {
          _ObjectDefineProperty(abortSignalCtor, "timeout", {
            configurable: false,
            writable: false,
            enumerable: timeoutDesc.enumerable ?? true,
            value: function timeout() {
              throw new _Error(`${label} disables AbortSignal.timeout().`);
            },
          });
        } catch {
          /* ignore */
        }
      }
    }
    const elementProto =
      typeof target.Element === "function"
        ? ((target.Element as { prototype?: Record<string, unknown> }).prototype ?? null)
        : null;
    if (elementProto) {
      for (const blockedMethod of ["animate", "attachShadow"] as const) {
        const mDesc = _ObjectGetOwnPropertyDescriptor(elementProto, blockedMethod);
        if (mDesc && mDesc.configurable !== false) {
          try {
            _ObjectDefineProperty(elementProto, blockedMethod, {
              configurable: false,
              writable: false,
              enumerable: mDesc.enumerable ?? true,
              value: function blockedElementMethod() {
                throw new _Error(`${label} disables Element.prototype.${blockedMethod}().`);
              },
            });
          } catch {
            /* ignore */
          }
        }
      }
      const elGetAnimDesc = _ObjectGetOwnPropertyDescriptor(elementProto, "getAnimations");
      if (elGetAnimDesc && elGetAnimDesc.configurable !== false) {
        try {
          _ObjectDefineProperty(elementProto, "getAnimations", {
            configurable: false,
            writable: false,
            enumerable: elGetAnimDesc.enumerable ?? true,
            value: function getAnimations() {
              return [];
            },
          });
        } catch {
          /* ignore */
        }
      }
      for (const elBlocked of ["startViewTransition", "pseudo"] as const) {
        const desc = _ObjectGetOwnPropertyDescriptor(elementProto, elBlocked);
        if (desc && desc.configurable !== false) {
          try {
            _ObjectDefineProperty(elementProto, elBlocked, {
              configurable: false,
              writable: false,
              enumerable: desc.enumerable ?? true,
              value: function blockedElementMethod() {
                throw new _Error(`${label} disables Element.prototype.${elBlocked}().`);
              },
            });
          } catch {
            /* ignore */
          }
        }
      }
    }
    const cssPseudoProto =
      typeof target.CSSPseudoElement === "function"
        ? ((target.CSSPseudoElement as { prototype?: Record<string, unknown> }).prototype ?? null)
        : null;
    if (cssPseudoProto) {
      for (const pseudoBlocked of ["pseudo", "startViewTransition", "animate"] as const) {
        const desc = _ObjectGetOwnPropertyDescriptor(cssPseudoProto, pseudoBlocked);
        if (desc && desc.configurable !== false) {
          try {
            _ObjectDefineProperty(cssPseudoProto, pseudoBlocked, {
              configurable: false,
              writable: false,
              enumerable: desc.enumerable ?? true,
              value: function blockedCssPseudoElementMethod() {
                throw new _Error(`${label} disables CSSPseudoElement.prototype.${pseudoBlocked}().`);
              },
            });
          } catch {
            /* ignore */
          }
        }
      }
      const pseudoGetAnimDesc = _ObjectGetOwnPropertyDescriptor(cssPseudoProto, "getAnimations");
      if (pseudoGetAnimDesc && pseudoGetAnimDesc.configurable !== false) {
        try {
          _ObjectDefineProperty(cssPseudoProto, "getAnimations", {
            configurable: false,
            writable: false,
            enumerable: pseudoGetAnimDesc.enumerable ?? true,
            value: function getAnimations() {
              return [];
            },
          });
        } catch {
          /* ignore */
        }
      }
    }
    const shadowRootProto =
      typeof target.ShadowRoot === "function"
        ? ((target.ShadowRoot as { prototype?: Record<string, unknown> }).prototype ?? null)
        : null;
    if (shadowRootProto) {
      const srGetAnimDesc = _ObjectGetOwnPropertyDescriptor(shadowRootProto, "getAnimations");
      if (srGetAnimDesc && srGetAnimDesc.configurable !== false) {
        try {
          _ObjectDefineProperty(shadowRootProto, "getAnimations", {
            configurable: false,
            writable: false,
            enumerable: srGetAnimDesc.enumerable ?? true,
            value: function getAnimations() {
              return [];
            },
          });
        } catch {
          /* ignore */
        }
      }
    }
    const mqlProto =
      typeof target.MediaQueryList === "function"
        ? ((target.MediaQueryList as { prototype?: Record<string, unknown> }).prototype ?? null)
        : null;
    if (mqlProto) {
      for (const deprecatedMethod of ["addListener", "removeListener"] as const) {
        const mqlDesc = _ObjectGetOwnPropertyDescriptor(mqlProto, deprecatedMethod);
        if (mqlDesc && mqlDesc.configurable !== false) {
          try {
            _ObjectDefineProperty(mqlProto, deprecatedMethod, {
              configurable: false,
              writable: false,
              enumerable: mqlDesc.enumerable ?? true,
              value: function blockedMediaQueryListMethod() {
                throw new _Error(`${label} disables MediaQueryList.prototype.${deprecatedMethod}().`);
              },
            });
          } catch {
            /* ignore */
          }
        }
      }
    }
    const videoProto =
      typeof target.HTMLVideoElement === "function"
        ? ((target.HTMLVideoElement as { prototype?: Record<string, unknown> }).prototype ?? null)
        : null;
    if (videoProto) {
      const rvfcDesc = _ObjectGetOwnPropertyDescriptor(videoProto, "requestVideoFrameCallback");
      if (rvfcDesc && rvfcDesc.configurable !== false) {
        try {
          _ObjectDefineProperty(videoProto, "requestVideoFrameCallback", {
            configurable: false,
            writable: false,
            enumerable: rvfcDesc.enumerable ?? true,
            value: function blockedRequestVideoFrameCallback() {
              throw new _Error(`${label} disables HTMLVideoElement.prototype.requestVideoFrameCallback().`);
            },
          });
        } catch {
          /* ignore */
        }
      }
    }
    if (docProtoForAnim) {
      const getAnimDesc = _ObjectGetOwnPropertyDescriptor(docProtoForAnim, "getAnimations");
      if (getAnimDesc && getAnimDesc.configurable !== false) {
        try {
          _ObjectDefineProperty(docProtoForAnim, "getAnimations", {
            configurable: false,
            writable: false,
            enumerable: getAnimDesc.enumerable ?? true,
            value: function getAnimations() {
              return [];
            },
          });
        } catch {
          /* ignore */
        }
      }
      const startVtDesc = _ObjectGetOwnPropertyDescriptor(docProtoForAnim, "startViewTransition");
      if (startVtDesc && startVtDesc.configurable !== false) {
        try {
          _ObjectDefineProperty(docProtoForAnim, "startViewTransition", {
            configurable: false,
            writable: false,
            enumerable: startVtDesc.enumerable ?? true,
            value: function startViewTransition() {
              throw new _Error(`${label} disables Document.prototype.startViewTransition().`);
            },
          });
        } catch {
          /* ignore */
        }
      }
    }
    captureDomBaseline();
  };

  // Epoch-wrap inline `on*` event handler setters immediately (BEFORE `lockWebAudioPrototypes()`
  // seals Web Audio / MessagePort prototypes) across Window, DOM, and non-DOM EventTarget
  // prototypes. When `!active` (e.g. during initial host bootstrap), assignments pass through
  // untouched; once active, assigned functions are bound to the current `epoch` so callbacks from
  // prior evaluations become silent no-ops after `resetEpoch()`, and `allowUntrustedRegistration`
  // blocks late assignments during settlement/stopped states.
  interface CapturedInlineAccessor {
    prop: string;
    get?: (this: unknown) => unknown;
    set?: (this: unknown, value: unknown) => unknown;
    resetSlot?: () => void;
  }
  const capturedInlineAccessors = new _WeakMap<object, CapturedInlineAccessor[]>();
  const recordInlineAccessor = (owner: object, entry: CapturedInlineAccessor): void => {
    let list = _ReflectApply(_WeakMapGet, capturedInlineAccessors, [owner]) as CapturedInlineAccessor[] | undefined;
    if (!list) {
      list = [];
      _ReflectApply(_WeakMapSet, capturedInlineAccessors, [owner, list]);
    }
    list[list.length] = entry;
  };
  const wrapInlineHandlerProps = (host: unknown, props: readonly string[]): void => {
    if (!host || typeof host !== "object") return;
    const isTargetObj = host === target;
    for (let pi = 0; pi < props.length; pi++) {
      const prop = props[pi];
      const desc = _ObjectGetOwnPropertyDescriptor(host, prop);
      if (!desc) continue;
      if (typeof desc.set === "function") {
        const origGet = desc.get;
        const origSet = desc.set;
        if (prop !== "onmessage" && prop !== "onmessageerror") {
          recordInlineAccessor(host, { prop, get: origGet, set: origSet });
        }
        if (desc.configurable === false) continue;
        const sealInlineFn = (fn: (...a: unknown[]) => unknown) => {
          try {
            const pDesc = _ObjectGetOwnPropertyDescriptor(fn, "prototype");
            if (pDesc && "value" in pDesc && pDesc.value && typeof pDesc.value === "object") {
              const fnP = pDesc.value as object;
              const pKeys = _ReflectOwnKeys(fnP);
              for (let pi = 0; pi < pKeys.length; pi++) {
                const pd = _ObjectGetOwnPropertyDescriptor(fnP, pKeys[pi]);
                if (pd && "value" in pd && (pd.configurable !== false || pd.writable !== false)) {
                  try {
                    _ObjectDefineProperty(fnP, pKeys[pi], {
                      value: pd.value,
                      writable: false,
                      configurable: false,
                      enumerable: pd.enumerable ?? false,
                    });
                  } catch {
                    /* ignore */
                  }
                }
              }
              if (_ObjectIsExtensible(fnP)) _ObjectPreventExtensions(fnP);
              if (pDesc.writable !== false || pDesc.configurable !== false) {
                try {
                  _ObjectDefineProperty(fn, "prototype", {
                    value: fnP,
                    writable: false,
                    configurable: false,
                    enumerable: pDesc.enumerable ?? false,
                  });
                } catch {
                  /* ignore */
                }
              }
            }
            const fKeys = _ReflectOwnKeys(fn);
            for (let fi = 0; fi < fKeys.length; fi++) {
              const fd = _ObjectGetOwnPropertyDescriptor(fn, fKeys[fi]);
              if (fd && "value" in fd && (fd.configurable !== false || fd.writable !== false)) {
                try {
                  _ObjectDefineProperty(fn, fKeys[fi], {
                    value: fd.value,
                    writable: false,
                    configurable: false,
                    enumerable: fd.enumerable ?? false,
                  });
                } catch {
                  /* ignore */
                }
              }
            }
            if (_ObjectIsExtensible(fn)) _ObjectPreventExtensions(fn);
          } catch {
            /* ignore */
          }
          return fn;
        };
        try {
          if (typeof origGet === "function") sealInlineFn(origGet as (...a: unknown[]) => unknown);
          const wrappedSet = sealInlineFn(function (this: unknown, value: unknown) {
            if (!active) {
              return _ReflectApply(origSet, this, [value]);
            }
            if (value != null && (inEpochReset || (allowUntrustedRegistration && !allowUntrustedRegistration()))) {
              throw new _Error(`${label} cannot assign ${prop} while a stopped evaluation is settling.`);
            }
            if (typeof value === "function") {
              const ownerEpoch = epoch;
              const wrapped = sealInlineFn(function (this: unknown, ...args: unknown[]) {
                if (ownerEpoch !== epoch) return;
                return _ReflectApply(value as (...a: unknown[]) => unknown, this, args);
              });
              return _ReflectApply(origSet, this, [wrapped]);
            }
            return _ReflectApply(origSet, this, [value]);
          });
          _ObjectDefineProperty(host, prop, {
            configurable: false,
            enumerable: desc.enumerable ?? true,
            get: origGet,
            set: wrappedSet,
          });
        } catch {
          /* ignore non-redefinable host property */
        }
      } else if (isTargetObj && "value" in desc && desc.writable !== false && desc.configurable !== false) {
        let slot = desc.value;
        if (prop !== "onmessage" && prop !== "onmessageerror") {
          recordInlineAccessor(host, {
            prop,
            resetSlot: () => {
              slot = null;
            },
          });
        }
        const sealSlotFn = (fn: (...a: unknown[]) => unknown) => {
          try {
            const fKeys = _ReflectOwnKeys(fn);
            for (let fi = 0; fi < fKeys.length; fi++) {
              const fd = _ObjectGetOwnPropertyDescriptor(fn, fKeys[fi]);
              if (fd && "value" in fd && (fd.configurable !== false || fd.writable !== false)) {
                try {
                  _ObjectDefineProperty(fn, fKeys[fi], {
                    value: fd.value,
                    writable: false,
                    configurable: false,
                    enumerable: fd.enumerable ?? false,
                  });
                } catch {
                  /* ignore */
                }
              }
            }
            const pDesc = _ObjectGetOwnPropertyDescriptor(fn, "prototype");
            if (pDesc && "value" in pDesc && pDesc.value && typeof pDesc.value === "object") {
              const fnP = pDesc.value as object;
              const pKeys = _ReflectOwnKeys(fnP);
              for (let pi = 0; pi < pKeys.length; pi++) {
                const pd = _ObjectGetOwnPropertyDescriptor(fnP, pKeys[pi]);
                if (pd && "value" in pd && (pd.configurable !== false || pd.writable !== false)) {
                  try {
                    _ObjectDefineProperty(fnP, pKeys[pi], {
                      value: pd.value,
                      writable: false,
                      configurable: false,
                      enumerable: pd.enumerable ?? false,
                    });
                  } catch {
                    /* ignore */
                  }
                }
              }
              if (_ObjectIsExtensible(fnP)) _ObjectPreventExtensions(fnP);
            }
            if (_ObjectIsExtensible(fn)) _ObjectPreventExtensions(fn);
          } catch {
            /* ignore */
          }
          return fn;
        };
        try {
          const slotGet = sealSlotFn(function () {
            return slot;
          });
          const slotSet = sealSlotFn(function (value: unknown) {
            if (!active) {
              slot = value;
              return;
            }
            if (value != null && (inEpochReset || (allowUntrustedRegistration && !allowUntrustedRegistration()))) {
              throw new _Error(`${label} cannot assign ${prop} while a stopped evaluation is settling.`);
            }
            if (typeof value === "function") {
              const ownerEpoch = epoch;
              slot = sealSlotFn(function (this: unknown, ...args: unknown[]) {
                if (ownerEpoch !== epoch) return;
                return _ReflectApply(value as (...a: unknown[]) => unknown, this, args);
              });
            } else {
              slot = value;
            }
          });
          _ObjectDefineProperty(host, prop, {
            configurable: false,
            enumerable: desc.enumerable ?? true,
            get: slotGet,
            set: slotSet,
          });
        } catch {
          /* ignore */
        }
      }
    }
  };
  {
    const inlineHosts = inlineEventHostProtos();
    for (let hi = 0; hi < inlineHosts.length; hi++) {
      wrapInlineHandlerProps(inlineHosts[hi], allResettableHandlerProps);
    }
    const msgPortProto =
      typeof target.MessagePort === "function"
        ? (target.MessagePort as { prototype?: unknown }).prototype
        : null;
    if (msgPortProto) {
      wrapInlineHandlerProps(msgPortProto, ["onmessage", "onmessageerror"]);
    }
    // Lock any remaining configurable `on*` properties on detached `_capturedRemotePlaybackProto`
    // (properties with setters were already locked `configurable: false` with sealed getter/setter
    // by `wrapInlineHandlerProps` above).
    if (target === globalThis && _capturedRemotePlaybackProto) {
      const rpKeys = _ReflectOwnKeys(_capturedRemotePlaybackProto);
      for (let ri = 0; ri < rpKeys.length; ri++) {
        const rk = rpKeys[ri];
        const rd = _ObjectGetOwnPropertyDescriptor(_capturedRemotePlaybackProto, rk);
        if (!rd || rd.configurable === false) continue;
        try {
          if ("get" in rd || "set" in rd) {
            _ObjectDefineProperty(_capturedRemotePlaybackProto, rk, {
              configurable: false,
              enumerable: rd.enumerable ?? false,
              get: rd.get,
              set: rd.set,
            });
          } else {
            _ObjectDefineProperty(_capturedRemotePlaybackProto, rk, {
              configurable: false,
              writable: false,
              enumerable: rd.enumerable ?? false,
              value: rd.value,
            });
          }
        } catch {
          /* ignore */
        }
      }
      try {
        if (_ObjectIsExtensible(_capturedRemotePlaybackProto)) _ObjectPreventExtensions(_capturedRemotePlaybackProto);
      } catch {
        /* ignore */
      }
    }
  }

  if (etProto && origAdd && origRemove) {
    // Disable Chromium's Observable `EventTarget.prototype.when(type)` before `lockWebAudioPrototypes()`
    // seals it with instance-override support (preserving Strudel's `globalThis.when = ...` assignment
    // while preventing `EventTarget.prototype.when.call(window, "message").subscribe(...)`).
    const whenDesc = _ObjectGetOwnPropertyDescriptor(etProto, "when");
    if (whenDesc && whenDesc.configurable !== false) {
      _ObjectDefineProperty(etProto, "when", {
        configurable: true,
        writable: true,
        enumerable: whenDesc.enumerable ?? true,
        value: function when() {
          throw new _Error(`${label} disables EventTarget.prototype.when().`);
        },
      });
    }

    const addDesc = _ObjectGetOwnPropertyDescriptor(etProto, "addEventListener");
    if (addDesc && addDesc.configurable !== false) {
      _ObjectDefineProperty(etProto, "addEventListener", {
        configurable: true,
        writable: true,
        enumerable: addDesc.enumerable ?? true,
        value: function addEventListener(
          this: unknown,
          rawType: unknown,
          listener: unknown,
          options?: boolean | AddEventListenerOptions,
        ) {
          const typeStr = _String(rawType);
          // Per WebIDL §3.7.4, invoking EventTarget methods on `undefined`/`null` (e.g. bare
          // `addEventListener("message", fn)`) resolves the receiver to the global Window (`target`).
          // Normalize before checking `receiver === target` so bare calls never bypass lockdown.
          const receiver = this === undefined || this === null ? target : this;
          if (!active) {
            return _ReflectApply(origAdd, receiver, [
              typeStr,
              listener as EventListenerOrEventListenerObject | null,
              options,
            ]);
          }
          if (receiver === target && (typeStr === "message" || typeStr === "messageerror")) {
            throw new _Error(`${label} cannot register window "${typeStr}" listeners.`);
          }
          const isAllowedAudioEnded = Boolean(
            typeStr === "ended" && allowAudioNodeEnded && allowAudioNodeEnded(receiver),
          );
          if ((inEpochReset || (allowUntrustedRegistration && !allowUntrustedRegistration())) && !isAllowedAudioEnded) {
            throw new _Error(`${label} cannot register event listeners while a stopped evaluation is settling.`);
          }
          if (listener === null || listener === undefined) return;
          if (typeof listener !== "function" && typeof listener !== "object") {
            throw new _TypeError("Event listener must be a function or object.");
          }
          if (isAllowedAudioEnded) {
            // Host-context AudioNode "ended" listeners bypass maxListeners so high-polyphony voices
            // never exhaust the untrusted listener cap, while still enforcing epoch isolation so
            // callbacks registered during or before settlement cannot execute after `resetEpoch()`.
            const ownerEpoch = epoch;
            const typedListener = listener as EventListenerOrEventListenerObject;
            const capture = extractCapture(options);
            const once = Boolean(options && typeof options === "object" && (options as { once?: unknown }).once);
            const passive =
              options && typeof options === "object" && "passive" in options
                ? Boolean((options as { passive?: unknown }).passive)
                : undefined;
            const signal =
              options && typeof options === "object" && "signal" in options
                ? (options as { signal?: AbortSignal }).signal
                : undefined;
            const endedOptions: boolean | AddEventListenerOptions =
              options && typeof options === "object"
                ? {
                    capture,
                    once,
                    ...(passive !== undefined ? { passive } : {}),
                    ...(signal !== undefined ? { signal } : {}),
                  }
                : capture;
            const wrappedEnded: EventListener = (ev: Event) => {
              if (ownerEpoch !== epoch) {
                try {
                  _ReflectApply(origRemove, receiver, [typeStr, wrappedEnded, capture]);
                } catch {
                  /* ignore */
                }
                return;
              }
              if (typeof typedListener === "function") {
                _ReflectApply(typedListener, receiver, [ev]);
              } else {
                const he = (typedListener as { handleEvent?: unknown }).handleEvent;
                if (typeof he === "function") {
                  _ReflectApply(he, typedListener, [ev]);
                }
              }
            };
            return _ReflectApply(origAdd, receiver, [typeStr, wrappedEnded, endedOptions]);
          }
          if (!receiver || typeof receiver !== "object") {
            return _ReflectApply(origAdd, receiver, [
              typeStr,
              listener as EventListenerOrEventListenerObject,
              options,
            ]);
          }
          const capture = extractCapture(options);
          const once = Boolean(options && typeof options === "object" && (options as { once?: unknown }).once);
          const passive =
            options && typeof options === "object" && "passive" in options
              ? Boolean((options as { passive?: unknown }).passive)
              : undefined;
          const signal =
            options && typeof options === "object" && "signal" in options
              ? (options as { signal?: AbortSignal }).signal
              : undefined;
          const safeOptions: boolean | AddEventListenerOptions =
            options && typeof options === "object"
              ? {
                  capture,
                  once,
                  ...(passive !== undefined ? { passive } : {}),
                  ...(signal !== undefined ? { signal } : {}),
                }
              : capture;
          const typedListener = listener as EventListenerOrEventListenerObject;
          if (findEntry(receiver, typeStr, typedListener, capture)) return;
          if (listenerSetSize() >= maxListeners) {
            throw new _Error(`${label} active event listener limit (${maxListeners}) exceeded.`);
          }
          const ownerEpoch = epoch;
          const entry: ListenerEntry = {
            receiver,
            type: typeStr,
            original: typedListener,
            wrapped: (ev: Event) => {
              if (ownerEpoch !== epoch) {
                untrackEntry(entry);
                try {
                  _ReflectApply(origRemove, receiver, [typeStr, entry.wrapped, capture]);
                } catch {
                  /* ignore */
                }
                return;
              }
              if (once) {
                untrackEntry(entry);
              }
              if (typeof typedListener === "function") {
                _ReflectApply(typedListener, receiver, [ev]);
              } else {
                const he = (typedListener as { handleEvent?: unknown }).handleEvent;
                if (typeof he === "function") {
                  _ReflectApply(he, typedListener, [ev]);
                }
              }
            },
            capture,
          };
          _ReflectApply(origAdd, receiver, [typeStr, entry.wrapped, safeOptions]);
          // If the caller supplied an AbortSignal that was already aborted, the platform did not
          // register the listener; skip tracking so aborted registrations never consume the budget.
          if (signal && isSignalAborted(signal)) {
            return;
          }
          _ReflectApply(_SetAdd, activeListeners, [entry]);
          if (signal) {
            const onAbort: EventListener = () => {
              untrackEntry(entry);
            };
            entry.signal = signal;
            entry.onAbort = onAbort;
            try {
              _ReflectApply(origAdd, signal, ["abort", onAbort, { once: true }]);
            } catch {
              entry.signal = undefined;
              entry.onAbort = undefined;
            }
          }
        },
      });
    }

    const remDesc = _ObjectGetOwnPropertyDescriptor(etProto, "removeEventListener");
    if (remDesc && remDesc.configurable !== false) {
      _ObjectDefineProperty(etProto, "removeEventListener", {
        configurable: true,
        writable: true,
        enumerable: remDesc.enumerable ?? true,
        value: function removeEventListener(
          this: unknown,
          rawType: unknown,
          listener: unknown,
          options?: boolean | EventListenerOptions,
        ) {
          const typeStr = _String(rawType);
          const capture = extractCapture(options);
          const receiver = this === undefined || this === null ? target : this;
          if (receiver && typeof receiver === "object" && (typeof listener === "function" || (typeof listener === "object" && listener !== null))) {
            const entry = findEntry(receiver, typeStr, listener as EventListenerOrEventListenerObject, capture);
            if (entry) {
              untrackEntry(entry);
              return _ReflectApply(origRemove, receiver, [typeStr, entry.wrapped, capture]);
            }
          }
          return _ReflectApply(origRemove, receiver, [
            typeStr,
            listener as EventListenerOrEventListenerObject | null,
            capture,
          ]);
        },
      });
    }
  }

  if (active) {
    lockBlockedMessageHandlers();
  }

  const clearInlineHandlers = () => {
    const doc = capturedDoc ?? (target.document && typeof target.document === "object" ? (target.document as Record<string, unknown>) : null);
    const liveDocEl = readDocProp(doc, docElementGet, "documentElement");
    const liveHeadEl = readDocProp(doc, docHeadGet, "head");
    const liveBodyEl = readDocProp(doc, docBodyGet, "body");
    const liveDocElObj = liveDocEl && typeof liveDocEl === "object" ? (liveDocEl as Record<string, unknown>) : null;
    const liveHeadElObj = liveHeadEl && typeof liveHeadEl === "object" ? (liveHeadEl as Record<string, unknown>) : null;
    const liveBodyElObj = liveBodyEl && typeof liveBodyEl === "object" ? (liveBodyEl as Record<string, unknown>) : null;
    const clearHostProps = (host: Record<string, unknown>) => {
      // Invoke only captured native WebIDL getter/setter pairs (and target closure slots)
      // belonging to prototypes actually in `host`'s chain — never perform raw `host[prop]`
      // lookups that could invoke untrusted getters installed on extensible host nodes or
      // unsealed DOM prototypes.
      const clearedProps = new _Set<string>();
      let cur: unknown = host;
      for (let depth = 0; cur && typeof cur === "object" && depth < 16; depth++) {
        const entries = _ReflectApply(_WeakMapGet, capturedInlineAccessors, [cur as object]) as
          | CapturedInlineAccessor[]
          | undefined;
        if (entries) {
          for (let ei = 0; ei < entries.length; ei++) {
            const entry = entries[ei];
            if (_ReflectApply(_SetHas, clearedProps, [entry.prop]) as boolean) continue;
            _ReflectApply(_SetAdd, clearedProps, [entry.prop]);
            try {
              if (entry.resetSlot) {
                if (host === target) entry.resetSlot();
              } else if (entry.set) {
                const curVal = entry.get ? _ReflectApply(entry.get, host, []) : true;
                if (curVal != null) {
                  _ReflectApply(entry.set, host, [null]);
                }
              }
            } catch {
              /* ignore non-applicable receiver or read-only slot */
            }
          }
        }
        cur = _ObjectGetPrototypeOf(cur);
        if (cur === _ObjectProto) break;
      }
      // Also clear any plain own data `on*` properties (e.g. synthetic test nodes) without
      // invoking own accessor getters or prototype setters.
      for (let i = 0; i < allResettableHandlerProps.length; i++) {
        const prop = allResettableHandlerProps[i];
        const ownDesc = _ObjectGetOwnPropertyDescriptor(host, prop);
        if (!ownDesc || !("value" in ownDesc) || ownDesc.value == null || ownDesc.writable === false) continue;
        try {
          _ObjectDefineProperty(host, prop, {
            value: null,
            writable: ownDesc.writable,
            enumerable: ownDesc.enumerable,
            configurable: ownDesc.configurable,
          });
        } catch {
          /* ignore non-writable own data slot */
        }
      }
    };
    const seenHosts = new _WeakSet<object>();
    for (const host of [
      target,
      doc,
      capturedDocEl,
      capturedHeadEl,
      capturedBodyEl,
      liveDocElObj,
      liveHeadElObj,
      liveBodyElObj,
      capturedScreenOrientation,
      capturedNavConnection,
      capturedPerformance,
      capturedVisualViewport,
      capturedDocumentFonts,
      capturedWindowControlsOverlay,
    ]) {
      if (!host || (_ReflectApply(_WeakSetHas, seenHosts, [host]) as boolean)) continue;
      _ReflectApply(_WeakSetAdd, seenHosts, [host]);
      clearHostProps(host);
    }
    if (doc) {
      try {
        const scrubAdoptedExpandos = (sheetsObj: unknown): void => {
          if (!sheetsObj || typeof sheetsObj !== "object") return;
          const keys = _ReflectOwnKeys(sheetsObj);
          for (let ki = 0; ki < keys.length; ki++) {
            const k = keys[ki];
            if (k === "length") continue;
            if (typeof k === "string") {
              const n = _Number(k);
              if (n >= 0 && n <= 0xfffffffe && _MathFloor(n) === n && _String(n) === k) continue;
            }
            try {
              _ReflectDeleteProperty(sheetsObj, k);
            } catch {
              /* ignore non-configurable key */
            }
          }
        };
        if (typeof docAdoptedSheetsGet === "function" && typeof docAdoptedSheetsSet === "function") {
          const sheets = _ReflectApply(docAdoptedSheetsGet, doc, []);
          if (_ArrayIsArray(sheets) && sheets.length > 0) {
            _ReflectApply(docAdoptedSheetsSet, doc, [[]]);
          }
          scrubAdoptedExpandos(sheets);
        } else if ("adoptedStyleSheets" in doc && _ArrayIsArray(doc.adoptedStyleSheets)) {
          if (doc.adoptedStyleSheets.length > 0) {
            doc.adoptedStyleSheets = [];
          }
          scrubAdoptedExpandos(doc.adoptedStyleSheets);
        }
      } catch {
        /* ignore non-writable adoptedStyleSheets */
      }
    }
    if (doc && origDocGetAnimations) {
      try {
        const anims = _ReflectApply(origDocGetAnimations, doc, []) as Array<{ cancel?: () => void }>;
        if (anims && typeof anims.length === "number") {
          for (let i = 0; i < anims.length; i++) {
            const anim = anims[i];
            if (!anim || typeof anim !== "object") continue;
            try {
              if (origAnimCancel) {
                _ReflectApply(origAnimCancel, anim, []);
              } else {
                anim.cancel?.();
              }
            } catch {
              /* ignore */
            }
          }
        }
      } catch {
        /* ignore */
      }
    }
    if (pruneAddedDomNodes && nodeFirstChildGet && nodeNextSiblingGet && nodeRemoveChild) {
      const pruneSubtree = (container: object, depth: number): void => {
        if (depth > 64) return;
        let child: unknown;
        try {
          child = _ReflectApply(nodeFirstChildGet, container, []);
        } catch {
          return;
        }
        while (child && typeof child === "object") {
          let next: unknown = null;
          try {
            next = _ReflectApply(nodeNextSiblingGet, child, []);
          } catch {
            next = null;
          }
          if (!(_ReflectApply(_WeakSetHas, initialDomNodes, [child]) as boolean)) {
            try {
              _ReflectApply(nodeRemoveChild, container, [child]);
            } catch {
              /* ignore */
            }
          } else {
            clearHostProps(child as Record<string, unknown>);
            pruneSubtree(child, depth + 1);
          }
          child = next;
        }
      };
      const seenPruneRoots = new _WeakSet<object>();
      const pruneIfNew = (root: object | null) => {
        if (!root || (_ReflectApply(_WeakSetHas, seenPruneRoots, [root]) as boolean)) return;
        _ReflectApply(_WeakSetAdd, seenPruneRoots, [root]);
        pruneSubtree(root, 0);
      };
      for (let ri = 0; ri < capturedDomRoots.length; ri++) {
        pruneIfNew(capturedDomRoots[ri]);
      }
      // Also prune every captured baseline parent directly so non-baseline nodes appended inside
      // a detached baseline subtree (e.g. a detached `<title>` or `<body>`) are still removed.
      for (let pi = 0; pi < capturedDomChildren.length; pi++) {
        pruneIfNew(capturedDomChildren[pi].parent);
      }
      // Also prune any replacement live document roots (when the corresponding baseline root was
      // cleanly captured and untrusted code later swapped documentElement/head/body) so added
      // nodes/styles inside the replacement tree cannot survive epoch reset, while never pruning
      // containers whose initial baseline was never captured.
      if (capturedDocEl && liveDocElObj && liveDocElObj !== capturedDocEl && (_ReflectApply(_WeakSetHas, capturedDomContainers, [capturedDocEl]) as boolean)) {
        pruneIfNew(liveDocElObj);
      }
      if (capturedHeadEl && liveHeadElObj && liveHeadElObj !== capturedHeadEl && (_ReflectApply(_WeakSetHas, capturedDomContainers, [capturedHeadEl]) as boolean)) {
        pruneIfNew(liveHeadElObj);
      }
      if (capturedBodyEl && liveBodyElObj && liveBodyElObj !== capturedBodyEl && (_ReflectApply(_WeakSetHas, capturedDomContainers, [capturedBodyEl]) as boolean)) {
        pruneIfNew(liveBodyElObj);
      }
      // Restore baseline DOM parent/child structure in exact order so detaching or reparenting
      // baseline nodes (`doctype`, `documentElement`, `head`, `body`, `<title>`, `<style>`, etc.)
      // cannot persist across epochs or create a cross-epoch structural channel.
      if (nodeInsertBefore || nodeAppendChild) {
        const childrenMatchBaseline = (parent: object, expected: object[]): boolean => {
          let cur: unknown;
          try {
            cur = _ReflectApply(nodeFirstChildGet, parent, []);
          } catch {
            return true;
          }
          for (let ei = 0; ei < expected.length; ei++) {
            if (cur !== expected[ei]) return false;
            try {
              cur = _ReflectApply(nodeNextSiblingGet, cur as object, []);
            } catch {
              return false;
            }
          }
          return cur === null || cur === undefined;
        };
        const mismatchedIndices: number[] = [];
        for (let pi = 0; pi < capturedDomChildren.length; pi++) {
          const snap = capturedDomChildren[pi];
          if (!childrenMatchBaseline(snap.parent, snap.children)) {
            mismatchedIndices[mismatchedIndices.length] = pi;
          }
        }
        if (mismatchedIndices.length > 0) {
          // Phase A: detach any misplaced child from mismatched baseline parents first so
          // restoring `Document` children (e.g. `doctype` + `documentElement`) cannot hit
          // `HierarchyRequestError` due to a foreign baseline element temporarily attached.
          for (let mi = 0; mi < mismatchedIndices.length; mi++) {
            const snap = capturedDomChildren[mismatchedIndices[mi]];
            const expectedSet = new _WeakSet<object>();
            for (let ei = 0; ei < snap.children.length; ei++) {
              _ReflectApply(_WeakSetAdd, expectedSet, [snap.children[ei]]);
            }
            let cur: unknown;
            try {
              cur = _ReflectApply(nodeFirstChildGet, snap.parent, []);
            } catch {
              continue;
            }
            while (cur && typeof cur === "object") {
              let next: unknown = null;
              try {
                next = _ReflectApply(nodeNextSiblingGet, cur, []);
              } catch {
                next = null;
              }
              if (!(_ReflectApply(_WeakSetHas, expectedSet, [cur]) as boolean)) {
                try {
                  _ReflectApply(nodeRemoveChild, snap.parent, [cur]);
                } catch {
                  /* ignore */
                }
              }
              cur = next;
            }
          }
          // Phase B: re-attach and reorder baseline children in captured top-down order.
          for (let mi = 0; mi < mismatchedIndices.length; mi++) {
            const snap = capturedDomChildren[mismatchedIndices[mi]];
            let cursor: unknown = null;
            try {
              cursor = _ReflectApply(nodeFirstChildGet, snap.parent, []);
            } catch {
              continue;
            }
            for (let ei = 0; ei < snap.children.length; ei++) {
              const expectedChild = snap.children[ei];
              if (cursor === expectedChild) {
                try {
                  cursor = _ReflectApply(nodeNextSiblingGet, cursor as object, []);
                } catch {
                  cursor = null;
                }
                continue;
              }
              try {
                if (cursor && nodeInsertBefore) {
                  _ReflectApply(nodeInsertBefore, snap.parent, [expectedChild, cursor]);
                } else if (nodeAppendChild) {
                  _ReflectApply(nodeAppendChild, snap.parent, [expectedChild]);
                } else if (nodeInsertBefore) {
                  _ReflectApply(nodeInsertBefore, snap.parent, [expectedChild, null]);
                }
              } catch {
                /* ignore non-standard node */
              }
            }
          }
        }
      }
      for (let si = 0; si < capturedStyleSnapshots.length; si++) {
        const snap = capturedStyleSnapshots[si];
        try {
          // Restore `type` before rewriting textContent so Blink re-parses the stylesheet
          // even if untrusted code disabled it via `style.setAttribute("type", "text/plain")`.
          if (snap.typeAttr !== undefined) {
            try {
              if (snap.typeAttr === null && elemRemoveAttr) {
                _ReflectApply(elemRemoveAttr, snap.node, ["type"]);
              } else if (typeof snap.typeAttr === "string" && elemSetAttr) {
                _ReflectApply(elemSetAttr, snap.node, ["type", snap.typeAttr]);
              }
            } catch { /* ignore */ }
          }
          // Always rebuild the `<style>` block in O(1) via a two-step `textContent` toggle so
          // CSSOM mutations (`sheet.insertRule`/`deleteRule`) that leave `textContent` unchanged
          // (including an arbitrary number of rules inserted into an initially empty `<style>`)
          // are discarded by HTML's "update a style block" algorithm in constant time without
          // looping over `deleteRule(0)`.
          if (nodeTextContentSet) {
            _ReflectApply(nodeTextContentSet, snap.node, [snap.text === "" ? " " : ""]);
            _ReflectApply(nodeTextContentSet, snap.node, [snap.text]);
          }
          if (styleDisabledSet && snap.disabled !== undefined) {
            try { _ReflectApply(styleDisabledSet, snap.node, [snap.disabled]); } catch { /* ignore */ }
          }
          if (styleMediaSet && snap.media !== undefined) {
            try { _ReflectApply(styleMediaSet, snap.node, [snap.media]); } catch { /* ignore */ }
          }
        } catch {
          /* ignore */
        }
      }
      for (let ci = 0; ci < capturedCharDataSnapshots.length; ci++) {
        const snap = capturedCharDataSnapshots[ci];
        try {
          const cur = origCharDataGet
            ? _ReflectApply(origCharDataGet, snap.node, [])
            : typeof (snap.node as { data?: unknown }).data === "string"
              ? (snap.node as { data: string }).data
              : nodeTextContentGet
                ? _ReflectApply(nodeTextContentGet, snap.node, [])
                : undefined;
          if (cur !== snap.data) {
            if (origCharDataSet) {
              _ReflectApply(origCharDataSet, snap.node, [snap.data]);
            } else if (nodeTextContentSet) {
              _ReflectApply(nodeTextContentSet, snap.node, [snap.data]);
            } else if ("data" in (snap.node as Record<string, unknown>)) {
              (snap.node as { data: string }).data = snap.data;
            }
          }
        } catch {
          /* ignore */
        }
      }
    }
    // Restore baseline element attributes (removing untrusted `data-*`, `style`, `class`, etc.
    // and restoring modified/removed baseline attributes) so persistent DOM nodes cannot carry
    // cross-epoch state or CSS custom properties across reused-frame resets.
    for (let bi = 0; bi < capturedBaselineAttrs.length; bi++) {
      const snap = capturedBaselineAttrs[bi];
      const current = readElementAttrs(snap.node);
      if (!current) continue;
      for (let ci = 0; ci < current.length; ci++) {
        const cur = current[ci];
        let keep = false;
        for (let ai = 0; ai < snap.attrs.length; ai++) {
          if (snap.attrs[ai].ns === cur.ns && snap.attrs[ai].localName === cur.localName) {
            keep = true;
            break;
          }
        }
        if (!keep) {
          try {
            if (cur.ns !== null && elemRemoveAttrNS) {
              _ReflectApply(elemRemoveAttrNS, snap.node, [cur.ns, cur.localName]);
            } else if (elemRemoveAttr) {
              _ReflectApply(elemRemoveAttr, snap.node, [cur.name]);
            } else if (typeof (snap.node as { removeAttribute?: (n: string) => void }).removeAttribute === "function") {
              (snap.node as { removeAttribute: (n: string) => void }).removeAttribute(cur.name);
            }
          } catch {
            /* ignore */
          }
        }
      }
      for (let ai = 0; ai < snap.attrs.length; ai++) {
        const expected = snap.attrs[ai];
        let matched = false;
        let hasSpoofedSameName = false;
        for (let ci = 0; ci < current.length; ci++) {
          if (current[ci].ns === expected.ns && current[ci].localName === expected.localName) {
            if (current[ci].attrNode === expected.attrNode && current[ci].value === expected.value) {
              matched = true;
            } else if (current[ci].attrNode !== expected.attrNode) {
              hasSpoofedSameName = true;
            }
            break;
          }
        }
        if (!matched) {
          try {
            if (hasSpoofedSameName) {
              if (expected.ns !== null && elemRemoveAttrNS) {
                _ReflectApply(elemRemoveAttrNS, snap.node, [expected.ns, expected.localName]);
              } else if (elemRemoveAttr) {
                _ReflectApply(elemRemoveAttr, snap.node, [expected.name]);
              }
            }
            // If Epoch 1 detached our original sealed Attr node and attached it to another element,
            // detach it from that element first so setAttributeNode/NS succeeds cleanly.
            const prevOwner =
              attrOwnerElementGet && expected.attrNode
                ? _ReflectApply(attrOwnerElementGet, expected.attrNode, [])
                : null;
            if (prevOwner && typeof prevOwner === "object" && prevOwner !== snap.node && elemRemoveAttrNode) {
              try {
                _ReflectApply(elemRemoveAttrNode, prevOwner, [expected.attrNode]);
              } catch {
                /* ignore */
              }
            }
            // Restore the original sealed Attr node's value and re-attach the exact sealed instance
            // so spoofed extensible Attr nodes planted via `setAttributeNode()` cannot persist.
            let reattached = false;
            if (expected.attrNode && (expected.ns !== null ? elemSetAttrNodeNS : elemSetAttrNode)) {
              try {
                if (attrValueSet) {
                  _ReflectApply(attrValueSet, expected.attrNode, [expected.value]);
                }
                if (expected.ns !== null && elemSetAttrNodeNS) {
                  _ReflectApply(elemSetAttrNodeNS, snap.node, [expected.attrNode]);
                  reattached = true;
                } else if (elemSetAttrNode) {
                  _ReflectApply(elemSetAttrNode, snap.node, [expected.attrNode]);
                  reattached = true;
                }
              } catch {
                reattached = false;
              }
            }
            if (!reattached) {
              if (expected.ns !== null && elemSetAttrNS) {
                _ReflectApply(elemSetAttrNS, snap.node, [expected.ns, expected.name, expected.value]);
              } else if (elemSetAttr) {
                _ReflectApply(elemSetAttr, snap.node, [expected.name, expected.value]);
              } else if (typeof (snap.node as { setAttribute?: (n: string, v: string) => void }).setAttribute === "function") {
                (snap.node as { setAttribute: (n: string, v: string) => void }).setAttribute(expected.name, expected.value);
              }
            }
          } catch {
            /* ignore */
          }
        }
      }
      for (let ai = 0; ai < origElementNonceSetters.length; ai++) {
        try { _ReflectApply(origElementNonceSetters[ai], snap.node, [""]); } catch { /* ignore */ }
      }
      for (let ai = 0; ai < origAriaElementSetters.length; ai++) {
        try { _ReflectApply(origAriaElementSetters[ai], snap.node, [null]); } catch { /* ignore */ }
      }
    }
    // Clear persistent browser timeline/state stores (`performance` marks/measures/resource timings,
    // `CSS.highlights`, and `window.name`) so closures, objects, and strings from Epoch 1 cannot
    // survive into Epoch 2 or accumulate unboundedly across reused-frame resets.
    if (capturedPerformance) {
      if (origPerfClearMarks) {
        try { _ReflectApply(origPerfClearMarks, capturedPerformance, []); } catch { /* ignore */ }
      }
      if (origPerfClearMeasures) {
        try { _ReflectApply(origPerfClearMeasures, capturedPerformance, []); } catch { /* ignore */ }
      }
      if (origPerfClearResourceTimings) {
        try { _ReflectApply(origPerfClearResourceTimings, capturedPerformance, []); } catch { /* ignore */ }
      }
      if (origPerfSetResourceTimingBufferSize) {
        try { _ReflectApply(origPerfSetResourceTimingBufferSize, capturedPerformance, [250]); } catch { /* ignore */ }
      }
    }
    if (capturedCssHighlights && origCssHighlightsClear) {
      try { _ReflectApply(origCssHighlightsClear, capturedCssHighlights, []); } catch { /* ignore */ }
    }
    const ownNameDesc = _ObjectGetOwnPropertyDescriptor(target, "name");
    if (ownNameDesc) {
      const isNativeAccessor =
        origWindowNameSet !== undefined &&
        ownNameDesc.get === origWindowNameGet &&
        ownNameDesc.set === origWindowNameSet;
      if (!isNativeAccessor) {
        if (origWindowNameSet && !origWindowNameIsOwn && ownNameDesc.configurable !== false) {
          try { _ReflectDeleteProperty(target, "name"); } catch { /* ignore */ }
        } else if (origWindowNameSet && origWindowNameIsOwn && ownNameDesc.configurable !== false) {
          try {
            _ObjectDefineProperty(target, "name", {
              get: origWindowNameGet,
              set: origWindowNameSet,
              enumerable: origWindowNameDesc?.enumerable ?? true,
              configurable: origWindowNameDesc?.configurable ?? true,
            });
          } catch { /* ignore */ }
        } else if (ownNameDesc.configurable !== false || ("value" in ownNameDesc && ownNameDesc.writable !== false)) {
          try {
            _ObjectDefineProperty(target, "name", {
              value: "",
              writable: "value" in ownNameDesc ? ownNameDesc.writable : true,
              enumerable: ownNameDesc.enumerable,
              configurable: ownNameDesc.configurable,
            });
          } catch { /* ignore */ }
        }
      }
    }
    if (origWindowNameSet) {
      try { _ReflectApply(origWindowNameSet, target, [""]); } catch { /* ignore */ }
    }
    const ownStatusDesc = _ObjectGetOwnPropertyDescriptor(target, "status");
    if (ownStatusDesc) {
      const isNativeAccessor =
        origWindowStatusSet !== undefined &&
        ownStatusDesc.get === origWindowStatusGet &&
        ownStatusDesc.set === origWindowStatusSet;
      if (!isNativeAccessor) {
        if (origWindowStatusSet && !origWindowStatusIsOwn && ownStatusDesc.configurable !== false) {
          try { _ReflectDeleteProperty(target, "status"); } catch { /* ignore */ }
        } else if (origWindowStatusSet && origWindowStatusIsOwn && ownStatusDesc.configurable !== false) {
          try {
            _ObjectDefineProperty(target, "status", {
              get: origWindowStatusGet,
              set: origWindowStatusSet,
              enumerable: origWindowStatusDesc?.enumerable ?? true,
              configurable: origWindowStatusDesc?.configurable ?? true,
            });
          } catch { /* ignore */ }
        } else if (ownStatusDesc.configurable !== false || ("value" in ownStatusDesc && ownStatusDesc.writable !== false)) {
          try {
            _ObjectDefineProperty(target, "status", {
              value: "",
              writable: "value" in ownStatusDesc ? ownStatusDesc.writable : true,
              enumerable: ownStatusDesc.enumerable,
              configurable: ownStatusDesc.configurable,
            });
          } catch { /* ignore */ }
        }
      }
    }
    if (origWindowStatusSet) {
      try { _ReflectApply(origWindowStatusSet, target, [""]); } catch { /* ignore */ }
    }
    // Reset persistent Document/Selection/History/Location state (`Selection` ranges,
    // `document.title`, `document.designMode`, `document.dir`, `history.scrollRestoration`,
    // and same-document `location.hash`) so Epoch 1 mutations cannot persist across reused-frame evaluations.
    if (doc) {
      if (hasBaselineDocTitle && typeof baselineDocTitle === "string") {
        try {
          if (origDocTitleSet) {
            _ReflectApply(origDocTitleSet, doc, [baselineDocTitle]);
          } else {
            doc.title = baselineDocTitle;
          }
        } catch { /* ignore */ }
      }
      if (origDocGetSelection && origSelRemoveAllRanges) {
        try {
          const sel = _ReflectApply(origDocGetSelection, doc, []);
          if (sel && typeof sel === "object") {
            _ReflectApply(origSelRemoveAllRanges, sel, []);
          }
        } catch { /* ignore */ }
      }
      if (origDocDesignModeSet) {
        try { _ReflectApply(origDocDesignModeSet, doc, ["off"]); } catch { /* ignore */ }
      }
      if (origDocDirSet) {
        try { _ReflectApply(origDocDirSet, doc, [""]); } catch { /* ignore */ }
      }
      if (origDocXmlStandaloneSet) {
        try { _ReflectApply(origDocXmlStandaloneSet, doc, [false]); } catch { /* ignore */ }
      }
    }
    if (capturedHistory && origHistoryScrollRestorationSet) {
      try { _ReflectApply(origHistoryScrollRestorationSet, capturedHistory, ["auto"]); } catch { /* ignore */ }
    }
    if (capturedLocation && origLocationHashGet && origLocationHashSet) {
      try {
        const curHash = _ReflectApply(origLocationHashGet, capturedLocation, []);
        if (typeof curHash === "string" && curHash.length > 0) {
          _ReflectApply(origLocationHashSet, capturedLocation, [""]);
        }
      } catch { /* ignore */ }
    }
    // Clear V8's legacy `RegExp` static accessors (`$1`–`$9`, `input`, `lastMatch`, etc.)
    // so strings matched in Epoch 1 cannot persist into Epoch 2+.
    try {
      _ReflectApply(_RegExpExec, _EMPTY_REGEXP, [""]);
    } catch { /* ignore */ }
  };

  return {
    activate() {
      if (active) return;
      active = true;
      captureBaselineTitle();
      lockBlockedMessageHandlers();
    },
    resetEpoch() {
      // Advance `epoch` first so prior-epoch callbacks (e.g. `Animation.oncancel` fired synchronously
      // by `anim.cancel()`) are immediately inert; hold `inEpochReset = true` while clearing inline
      // handlers and pruning untrusted DOM nodes so no synchronous removal lifecycle callback can
      // register listeners or handlers, then advance `epoch` again and revoke all active listeners.
      epoch++;
      inEpochReset = true;
      try {
        clearInlineHandlers();
      } finally {
        inEpochReset = false;
      }
      epoch++;
      const iter = _ReflectApply(_SetValues, activeListeners, []) as IterableIterator<ListenerEntry>;
      for (;;) {
        const step = _ReflectApply(_SetIterNext, iter, []) as IteratorResult<ListenerEntry>;
        if (step.done) break;
        const entry = step.value;
        detachAbortCleanup(entry);
        if (origRemove) {
          try {
            _ReflectApply(origRemove, entry.receiver, [entry.type, entry.wrapped, entry.capture]);
          } catch {
            /* ignore */
          }
        }
      }
      _ReflectApply(_SetClear, activeListeners, []);
    },
    addHostListener(eventTarget, type, listener, options) {
      if (origAdd) {
        _ReflectApply(origAdd, eventTarget, [type, listener, options]);
      } else {
        eventTarget.addEventListener(type, listener, options);
      }
    },
    getEpoch() {
      return epoch;
    },
  };
}

export interface InstallReusedFrameAsyncGuardsOptions {
  /** Human-readable context name (e.g. "Hydra" or "Strudel"). */
  label: string;
  /** Returns the current evaluation/sketch epoch; promises whose creation epoch no longer matches never settle. */
  getEpoch: () => number;
  /** Optional predicate returning false when the frame is stopped or settling. */
  isActive?: () => boolean;
  /** Also epoch-gate global `fetch()` (safe for Hydra and Strudel). Defaults to true. */
  scopeFetch?: boolean;
  /** Optional callback notified when a scoped `fetch()` settles after its epoch ended (poisoning memoized caches). */
  onStaleFetch?: () => void;
  /** Optional target object (defaults to `globalThis`) for unit testing. */
  target?: Record<string, unknown>;
}

/**
 * Epoch-gate native background-thread Promise/stream APIs and disable unused WebCrypto
 * (`crypto.subtle` / `SubtleCrypto`) in long-lived reused desktop frames (`hydra/main.ts`,
 * `strudel/main.ts`) so untrusted Epoch 1 code cannot schedule cross-epoch macrotasks via
 * `Blob.prototype.{arrayBuffer,text,bytes,stream}`, `Response.prototype.{arrayBuffer,text,json,bytes,blob}`,
 * `Request.prototype.{arrayBuffer,text,json,bytes,blob}`, `ReadableStream*Reader.prototype.read`,
 * `fetch()`, or `crypto.subtle.*` that outlive `stop` or `resetEpoch()`.
 *
 * When a call's epoch becomes stale before completion, the returned Promise intentionally
 * stays pending (never invoking `.then()`, `.catch()`, or `.finally()`).
 */
export function installReusedFrameAsyncGuards(opts: InstallReusedFrameAsyncGuardsOptions): void {
  const target = opts.target ?? (globalThis as unknown as Record<string, unknown>);
  const getEpoch = opts.getEpoch;
  const isActive = opts.isActive;
  const scopeFetch = opts.scopeFetch ?? true;

  const isCurrent = (ownerEpoch: number): boolean =>
    getEpoch() === ownerEpoch && (isActive ? isActive() : true);

  const wrapAsyncMethod = (obj: object | undefined, key: string, onStale?: () => void): void => {
    if (!obj) return;
    const desc = _ObjectGetOwnPropertyDescriptor(obj, key);
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    const orig = desc.value as (...args: unknown[]) => unknown;
    _ObjectDefineProperty(obj, key, {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value(this: unknown, ...args: unknown[]) {
        if (isActive && !isActive()) {
          return new _Promise<unknown>(() => {});
        }
        const ownerEpoch = getEpoch();
        const result = _ReflectApply(orig, this, args);
        if (!result || (typeof result !== "object" && typeof result !== "function")) {
          return result;
        }
        if (typeof (result as Promise<unknown>).then !== "function") {
          return result;
        }
        return new _Promise<unknown>((resolve, reject) => {
          safePromiseThen(
            result as Promise<unknown>,
            (val: unknown) => {
              if (!isCurrent(ownerEpoch)) {
                onStale?.();
                return;
              }
              resolve(val);
            },
            (err: unknown) => {
              if (!isCurrent(ownerEpoch)) {
                onStale?.();
                return;
              }
              reject(err);
            },
          );
        });
      },
    });
  };

  // Disable unused WebCrypto (`SubtleCrypto` / `crypto.subtle`) — neither Hydra nor Strudel
  // uses SubtleCrypto, and its background-thread Promises can drive cross-epoch loops.
  try {
    const subtleDesc = _ObjectGetOwnPropertyDescriptor(target, "SubtleCrypto");
    if (!subtleDesc || subtleDesc.configurable !== false) {
      _ObjectDefineProperty(target, "SubtleCrypto", {
        value: undefined,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
  } catch {
    /* ignore */
  }
  const CryptoCtor = target.Crypto as { prototype?: object } | undefined;
  if (CryptoCtor?.prototype) {
    try {
      const desc = _ObjectGetOwnPropertyDescriptor(CryptoCtor.prototype, "subtle");
      if (desc && desc.configurable !== false) {
        _ObjectDefineProperty(CryptoCtor.prototype, "subtle", {
          configurable: false,
          enumerable: desc.enumerable ?? true,
          get: () => undefined,
        });
      }
    } catch {
      /* ignore */
    }
  }
  const cryptoObj = target.crypto as object | undefined;
  if (cryptoObj && typeof cryptoObj === "object") {
    try {
      const ownDesc = _ObjectGetOwnPropertyDescriptor(cryptoObj, "subtle");
      if (ownDesc && ownDesc.configurable !== false) {
        _ObjectDefineProperty(cryptoObj, "subtle", {
          configurable: false,
          enumerable: ownDesc.enumerable ?? true,
          get: () => undefined,
        });
      }
    } catch {
      /* ignore */
    }
  }

  const BlobCtor = target.Blob as { prototype?: object } | undefined;
  if (BlobCtor?.prototype) {
    for (const m of ["arrayBuffer", "text", "bytes"] as const) {
      wrapAsyncMethod(BlobCtor.prototype, m);
    }
  }
  const ResponseCtor = target.Response as { prototype?: object } | undefined;
  if (ResponseCtor?.prototype) {
    for (const m of ["arrayBuffer", "text", "json", "bytes", "blob", "formData"] as const) {
      wrapAsyncMethod(ResponseCtor.prototype, m);
    }
  }
  const RequestCtor = target.Request as { prototype?: object } | undefined;
  if (RequestCtor?.prototype) {
    for (const m of ["arrayBuffer", "text", "json", "bytes", "blob", "formData"] as const) {
      wrapAsyncMethod(RequestCtor.prototype, m);
    }
  }
  const wrapAsyncGetter = (obj: object | undefined, key: string): void => {
    if (!obj) return;
    const desc = _ObjectGetOwnPropertyDescriptor(obj, key);
    if (!desc || typeof desc.get !== "function" || desc.configurable === false) return;
    const origGet = desc.get;
    _ObjectDefineProperty(obj, key, {
      configurable: false,
      enumerable: desc.enumerable ?? true,
      get(this: unknown) {
        if (isActive && !isActive()) {
          return new _Promise<unknown>(() => {});
        }
        const ownerEpoch = getEpoch();
        const result = _ReflectApply(origGet, this, []);
        if (!result || (typeof result !== "object" && typeof result !== "function")) {
          return result;
        }
        if (typeof (result as Promise<unknown>).then !== "function") {
          return result;
        }
        return new _Promise<unknown>((resolve, reject) => {
          safePromiseThen(
            result as Promise<unknown>,
            (val: unknown) => {
              if (!isCurrent(ownerEpoch)) return;
              resolve(val);
            },
            (err: unknown) => {
              if (!isCurrent(ownerEpoch)) return;
              reject(err);
            },
          );
        });
      },
    });
  };
  const FontFaceSetCtor = target.FontFaceSet as { prototype?: object } | undefined;
  if (FontFaceSetCtor?.prototype) {
    wrapAsyncMethod(FontFaceSetCtor.prototype, "load");
    wrapAsyncGetter(FontFaceSetCtor.prototype, "ready");
  }
  // Seal FormData, FontFaceSet, FontFace, and the persistent `document.fonts` singleton so
  // untrusted code cannot attach `.then` getters that execute synchronously during native
  // Promise resolution (`Response/Request.prototype.formData()`, `document.fonts.ready`)
  // before `wrapAsyncMethod`/`wrapAsyncGetter`'s `isCurrent(ownerEpoch)` check runs.
  const sealAsyncResultType = (ctor: unknown): void => {
    if (typeof ctor !== "function") return;
    const proto = (ctor as { prototype?: unknown }).prototype;
    if (proto && typeof proto === "object") {
      try {
        if (_ObjectIsExtensible(proto)) _ObjectPreventExtensions(proto);
      } catch {
        /* ignore */
      }
    }
    try {
      if (_ObjectIsExtensible(ctor)) _ObjectPreventExtensions(ctor);
    } catch {
      /* ignore */
    }
  };
  sealAsyncResultType(target.FormData);
  sealAsyncResultType(target.FontFaceSet);
  sealAsyncResultType(target.FontFace);
  if (_capturedFontFaceProto) {
    try {
      if (_ObjectIsExtensible(_capturedFontFaceProto)) _ObjectPreventExtensions(_capturedFontFaceProto);
    } catch {
      /* ignore */
    }
  }
  const docForFonts = target.document as { fonts?: unknown } | undefined;
  const fontsSingleton = docForFonts && typeof docForFonts === "object" ? docForFonts.fonts : undefined;
  if (fontsSingleton && typeof fontsSingleton === "object") {
    try {
      if (_ObjectIsExtensible(fontsSingleton)) {
        const td = _ObjectGetOwnPropertyDescriptor(fontsSingleton, "then");
        if (!td || td.configurable !== false) {
          _ObjectDefineProperty(fontsSingleton, "then", {
            value: undefined,
            writable: false,
            configurable: false,
            enumerable: false,
          });
        }
      }
    } catch {
      /* ignore */
    }
    try {
      if (_ObjectIsExtensible(fontsSingleton)) _ObjectPreventExtensions(fontsSingleton);
    } catch {
      /* ignore */
    }
  }
  const DefaultReaderCtor = target.ReadableStreamDefaultReader as { prototype?: object } | undefined;
  if (DefaultReaderCtor?.prototype) {
    wrapAsyncMethod(DefaultReaderCtor.prototype, "read");
    wrapAsyncMethod(DefaultReaderCtor.prototype, "cancel");
    wrapAsyncGetter(DefaultReaderCtor.prototype, "closed");
  }
  const ByobReaderCtor = target.ReadableStreamBYOBReader as { prototype?: object } | undefined;
  if (ByobReaderCtor?.prototype) {
    wrapAsyncMethod(ByobReaderCtor.prototype, "read");
    wrapAsyncMethod(ByobReaderCtor.prototype, "cancel");
    wrapAsyncGetter(ByobReaderCtor.prototype, "closed");
  }
  const WriterCtor = target.WritableStreamDefaultWriter as { prototype?: object } | undefined;
  if (WriterCtor?.prototype) {
    for (const m of ["write", "close", "abort"] as const) {
      wrapAsyncMethod(WriterCtor.prototype, m);
    }
    wrapAsyncGetter(WriterCtor.prototype, "ready");
    wrapAsyncGetter(WriterCtor.prototype, "closed");
  }
  const wrappedAsyncIterProtos = new _WeakSet<object>();
  const wrapStreamAsyncIteratorProto = (iterProto: object | null | undefined): void => {
    if (!iterProto || typeof iterProto !== "object") return;
    if (_ReflectApply(_WeakSetHas, wrappedAsyncIterProtos, [iterProto]) as boolean) return;
    let wrappedAny = false;
    for (const methodName of ["next", "return"] as const) {
      const mDesc = _ObjectGetOwnPropertyDescriptor(iterProto, methodName);
      if (!mDesc || typeof mDesc.value !== "function" || mDesc.configurable === false) continue;
      const origProtoFn = mDesc.value as (...a: unknown[]) => Promise<IteratorResult<unknown>>;
      const wrappedMethod = function (this: unknown, ...stepArgs: unknown[]) {
        if (isActive && !isActive()) return new _Promise<IteratorResult<unknown>>(() => {});
        const ownerEpoch = getEpoch();
        const p = _ReflectApply(origProtoFn, this, stepArgs);
        if (!p || (typeof p !== "object" && typeof p !== "function") || typeof (p as Promise<unknown>).then !== "function") {
          return p;
        }
        return new _Promise<IteratorResult<unknown>>((resolve, reject) => {
          safePromiseThen(
            p,
            (val: IteratorResult<unknown>) => {
              if (!isCurrent(ownerEpoch)) return;
              resolve(val);
            },
            (err: unknown) => {
              if (!isCurrent(ownerEpoch)) return;
              reject(err);
            },
          );
        });
      };
      try {
        if (_ObjectIsExtensible(wrappedMethod)) _ObjectPreventExtensions(wrappedMethod);
      } catch {
        /* ignore */
      }
      _ObjectDefineProperty(iterProto, methodName, {
        configurable: false,
        writable: false,
        enumerable: mDesc.enumerable ?? false,
        value: wrappedMethod,
      });
      wrappedAny = true;
    }
    // Lock all remaining own descriptors on `%ReadableStreamAsyncIteratorPrototype%` (such as
    // `[Symbol.toStringTag]`) and seal the prototype itself so frames initialized while stopped
    // (e.g., Hydra) never leave `%ReadableStreamAsyncIteratorPrototype%` extensible or mutable.
    try {
      const ownKeys = _ReflectOwnKeys(iterProto);
      for (let i = 0; i < ownKeys.length; i++) {
        const key = ownKeys[i];
        const desc = _ObjectGetOwnPropertyDescriptor(iterProto, key);
        if (!desc) continue;
        if ("value" in desc && typeof desc.value === "function") {
          try {
            if (_ObjectIsExtensible(desc.value)) _ObjectPreventExtensions(desc.value);
          } catch {
            /* ignore */
          }
        }
        if (typeof desc.get === "function") {
          try {
            if (_ObjectIsExtensible(desc.get)) _ObjectPreventExtensions(desc.get);
          } catch {
            /* ignore */
          }
        }
        if (typeof desc.set === "function") {
          try {
            if (_ObjectIsExtensible(desc.set)) _ObjectPreventExtensions(desc.set);
          } catch {
            /* ignore */
          }
        }
        if (desc.configurable !== false) {
          if ("value" in desc) {
            _ObjectDefineProperty(iterProto, key, {
              value: desc.value,
              writable: false,
              enumerable: Boolean(desc.enumerable),
              configurable: false,
            });
          } else {
            _ObjectDefineProperty(iterProto, key, {
              get: desc.get,
              set: desc.set,
              enumerable: Boolean(desc.enumerable),
              configurable: false,
            });
          }
        }
      }
      if (_ObjectIsExtensible(iterProto)) _ObjectPreventExtensions(iterProto);
    } catch {
      /* ignore exotic host iterator prototype */
    }
    if (wrappedAny) {
      _ReflectApply(_WeakSetAdd, wrappedAsyncIterProtos, [iterProto]);
    }
  };
  const wrapStreamAsyncIteratorFactory = (proto: object, key: string | symbol): void => {
    const iterDesc = _ObjectGetOwnPropertyDescriptor(proto, key);
    if (!iterDesc || typeof iterDesc.value !== "function" || iterDesc.configurable === false) return;
    const origFactory = iterDesc.value as (this: ReadableStream, ...args: unknown[]) => AsyncIterator<unknown>;
    _ObjectDefineProperty(proto, key, {
      configurable: false,
      writable: false,
      enumerable: iterDesc.enumerable ?? false,
      value(this: ReadableStream, ...args: unknown[]) {
        const iter = _ReflectApply(origFactory, this, args) as AsyncIterator<unknown>;
        if (iter && typeof iter === "object") {
          const iterProto = _ObjectGetPrototypeOf(iter);
          if (iterProto && iterProto !== Object.prototype) {
            wrapStreamAsyncIteratorProto(iterProto);
          }
          for (const methodName of ["next", "return"] as const) {
            const ownDesc = _ObjectGetOwnPropertyDescriptor(iter, methodName);
            // If the prototype already provides our locked epoch-gated wrapper and `iter` has no
            // own override, no own property is needed; otherwise wrap own methods too.
            if (!ownDesc && iterProto && (_ReflectApply(_WeakSetHas, wrappedAsyncIterProtos, [iterProto]) as boolean)) {
              continue;
            }
            const origFn = (iter as unknown as Record<string, unknown>)[methodName];
            if (typeof origFn !== "function") continue;
            _ObjectDefineProperty(iter, methodName, {
              configurable: false,
              writable: false,
              enumerable: false,
              value(...stepArgs: unknown[]) {
                if (isActive && !isActive()) return new _Promise<IteratorResult<unknown>>(() => {});
                const ownerEpoch = getEpoch();
                const p = _ReflectApply(origFn as (...a: unknown[]) => Promise<IteratorResult<unknown>>, iter, stepArgs);
                return new _Promise<IteratorResult<unknown>>((resolve, reject) => {
                  safePromiseThen(
                    p,
                    (val: IteratorResult<unknown>) => {
                      if (!isCurrent(ownerEpoch)) return;
                      resolve(val);
                    },
                    (err: unknown) => {
                      if (!isCurrent(ownerEpoch)) return;
                      reject(err);
                    },
                  );
                });
              },
            });
          }
        }
        return iter;
      },
    });
  };
  const wrapStreamCallbackDict = (
    raw: unknown,
    callbackKeys: readonly string[],
    ownerEpoch: number,
    staleReturn: unknown = undefined,
    abortOnStaleKeys?: readonly string[],
  ): unknown => {
    if (!raw || (typeof raw !== "object" && typeof raw !== "function")) return raw;
    const rec = raw as Record<string, unknown>;
    const copy = _ObjectCreate(null) as Record<string, unknown>;
    const seenOwn = new _Set<string>();
    const abortSet = abortOnStaleKeys ? new _Set<string>(abortOnStaleKeys) : null;
    const ownKeys = _ObjectGetOwnPropertyNames(rec);
    for (let i = 0; i < ownKeys.length; i++) {
      const k = ownKeys[i];
      copy[k] = rec[k];
      _ReflectApply(_SetAdd, seenOwn, [k]);
    }
    for (let i = 0; i < callbackKeys.length; i++) {
      const ck = callbackKeys[i];
      // Read each property at most once: reuse the already-captured own value so a stateful
      // getter cannot return a raw function on the first read and `undefined` on the second.
      const val = (_ReflectApply(_SetHas, seenOwn, [ck]) as boolean) ? copy[ck] : rec[ck];
      if (typeof val === "function") {
        const shouldThrowOnStale = Boolean(abortSet && (_ReflectApply(_SetHas, abortSet, [ck]) as boolean));
        copy[ck] = function (this: unknown, ...cbArgs: unknown[]) {
          if (!isCurrent(ownerEpoch)) {
            if (shouldThrowOnStale) {
              throw new _Error("Stream from a prior evaluation is closed.");
            }
            return staleReturn;
          }
          return _ReflectApply(val as (...a: unknown[]) => unknown, rec, cbArgs);
        };
      }
    }
    return copy;
  };
  const wrapStreamCtor = (
    ctorKey: string,
    callbackKeys: readonly string[],
    strategyArgIndices: readonly number[],
    abortOnStaleKeys?: readonly string[],
  ): void => {
    const desc = _ObjectGetOwnPropertyDescriptor(target, ctorKey);
    const OrigCtor = target[ctorKey] as (new (...args: unknown[]) => object) | undefined;
    if (!OrigCtor || typeof OrigCtor !== "function" || (desc && desc.configurable === false)) return;
    const WrappedCtor: new (...args: unknown[]) => object = new _Proxy(OrigCtor, {
      construct(origTarget, argArray, newTarget): object {
        if (isActive && !isActive()) {
          throw new _TypeError(`${ctorKey} construction is disabled while stopped.`);
        }
        const ownerEpoch = getEpoch();
        const nt = newTarget === WrappedCtor ? origTarget : newTarget;
        const fwd: unknown[] = [];
        for (let i = 0; i < argArray.length; i++) fwd[i] = argArray[i];
        if (fwd.length > 0 && fwd[0] !== undefined && fwd[0] !== null) {
          fwd[0] = wrapStreamCallbackDict(fwd[0], callbackKeys, ownerEpoch, undefined, abortOnStaleKeys);
        }
        for (let si = 0; si < strategyArgIndices.length; si++) {
          const idx = strategyArgIndices[si];
          if (fwd.length > idx && fwd[idx] !== undefined && fwd[idx] !== null) {
            fwd[idx] = wrapStreamCallbackDict(fwd[idx], ["size"], ownerEpoch, 0);
          }
        }
        return _ReflectConstruct(origTarget, fwd, nt) as object;
      },
    });
    try {
      const proto = OrigCtor.prototype as object | undefined;
      if (proto) {
        const cDesc = _ObjectGetOwnPropertyDescriptor(proto, "constructor");
        if (!cDesc || cDesc.configurable !== false) {
          // Use a non-configurable accessor (no-op setter) instead of a read-only data property:
          // Node 22's `createReadableStream` executes `stream.constructor = ReadableStream` in
          // strict mode, which throws on a non-writable prototype property and would leak the
          // unwrapped constructor onto `stream` if `writable: true` were used.
          _ObjectDefineProperty(proto, "constructor", {
            get: () => WrappedCtor,
            set: () => {},
            configurable: false,
            enumerable: false,
          });
        }
      }
      _ObjectDefineProperty(target, ctorKey, {
        value: WrappedCtor,
        writable: false,
        configurable: false,
        enumerable: desc?.enumerable ?? false,
      });
    } catch {
      /* ignore */
    }
  };
  const ReadableStreamCtor = target.ReadableStream as (
    (new () => { values?: () => unknown; [_SymbolAsyncIterator]?: () => unknown }) &
    { prototype?: object; from?: unknown } &
    Record<string, unknown>
  ) | undefined;
  if (typeof ReadableStreamCtor === "function") {
    // Proactively obtain and lock `%ReadableStreamAsyncIteratorPrototype%.{next,return}` before
    // untrusted code can extract raw prototype methods via `Object.getPrototypeOf(stream.values()).next`.
    try {
      const probeStream = new ReadableStreamCtor();
      const probeIter =
        typeof probeStream.values === "function"
          ? probeStream.values()
          : typeof probeStream[_SymbolAsyncIterator] === "function"
            ? probeStream[_SymbolAsyncIterator]()
            : null;
      if (probeIter && typeof probeIter === "object") {
        const probeProto = _ObjectGetPrototypeOf(probeIter);
        if (probeProto && probeProto !== Object.prototype) {
          wrapStreamAsyncIteratorProto(probeProto);
        }
      }
    } catch {
      /* ignore non-constructible mock */
    }
  }
  if (ReadableStreamCtor?.prototype) {
    wrapStreamAsyncIteratorFactory(ReadableStreamCtor.prototype, _SymbolAsyncIterator);
    wrapStreamAsyncIteratorFactory(ReadableStreamCtor.prototype, "values");
    wrapAsyncMethod(ReadableStreamCtor.prototype, "pipeTo");
    wrapAsyncMethod(ReadableStreamCtor.prototype, "cancel");
  }
  if (ReadableStreamCtor && typeof ReadableStreamCtor.from === "function") {
    const fromDesc = _ObjectGetOwnPropertyDescriptor(ReadableStreamCtor, "from");
    if (fromDesc && typeof fromDesc.value === "function" && fromDesc.configurable !== false) {
      const origFrom = fromDesc.value as (...args: unknown[]) => unknown;
      const wrapIterObj = (iter: object | ((...args: never[]) => unknown), ownerEpoch: number, isAsync: boolean): object => {
        const rec = iter as unknown as Record<string, unknown>;
        const out = _ObjectCreate(null) as Record<PropertyKey, unknown>;
        const doneResult = () =>
          isAsync
            ? _ReflectApply(_PromiseResolve, _Promise, [{ value: undefined, done: true }])
            : { value: undefined, done: true };
        for (const m of ["next", "return", "throw"] as const) {
          const fn = rec[m];
          if (typeof fn === "function") {
            out[m] = function (this: unknown, ...mArgs: unknown[]) {
              if (!isCurrent(ownerEpoch)) return doneResult();
              const res = _ReflectApply(fn as (...a: unknown[]) => unknown, iter, mArgs);
              if (!isAsync || !res || (typeof res !== "object" && typeof res !== "function")) return res;
              if (typeof (res as Promise<unknown>).then !== "function") return res;
              return new _Promise<unknown>((resolve, reject) => {
                safePromiseThen(
                  res as Promise<unknown>,
                  (val: unknown) => {
                    if (!isCurrent(ownerEpoch)) {
                      resolve({ value: undefined, done: true });
                      return;
                    }
                    resolve(val);
                  },
                  (err: unknown) => {
                    if (!isCurrent(ownerEpoch)) {
                      resolve({ value: undefined, done: true });
                      return;
                    }
                    reject(err);
                  },
                );
              });
            };
          }
        }
        return out;
      };
      _ObjectDefineProperty(ReadableStreamCtor, "from", {
        configurable: false,
        writable: false,
        enumerable: fromDesc.enumerable ?? true,
        value(this: unknown, asyncIterable: unknown) {
          if (isActive && !isActive()) {
            throw new _TypeError("ReadableStream.from is disabled while stopped.");
          }
          const ownerEpoch = getEpoch();
          let wrappedIterable = asyncIterable;
          if (asyncIterable && (typeof asyncIterable === "object" || typeof asyncIterable === "function")) {
            const src = asyncIterable as Record<PropertyKey, unknown>;
            const asyncMethod = src[_SymbolAsyncIterator];
            const syncMethod = src[_SymbolIterator];
            if (typeof asyncMethod === "function") {
              wrappedIterable = {
                [_SymbolAsyncIterator]() {
                  if (!isCurrent(ownerEpoch)) {
                    return {
                      next: () => _ReflectApply(_PromiseResolve, _Promise, [{ value: undefined, done: true }]),
                    };
                  }
                  const it = _ReflectApply(asyncMethod as () => unknown, asyncIterable, []);
                  return it && (typeof it === "object" || typeof it === "function")
                    ? wrapIterObj(it as object | ((...args: never[]) => unknown), ownerEpoch, true)
                    : it;
                },
              };
            } else if (typeof syncMethod === "function") {
              wrappedIterable = {
                [_SymbolIterator]() {
                  if (!isCurrent(ownerEpoch)) {
                    return { next: () => ({ value: undefined, done: true }) };
                  }
                  const it = _ReflectApply(syncMethod as () => unknown, asyncIterable, []);
                  return it && (typeof it === "object" || typeof it === "function")
                    ? wrapIterObj(it as object | ((...args: never[]) => unknown), ownerEpoch, false)
                    : it;
                },
              };
            } else {
              // Fail closed instead of passing the raw object to native `origFrom`: a stateful
              // `[Symbol.asyncIterator]` / `[Symbol.iterator]` getter could return `undefined` on
              // the first read and a raw unwrapped iterator factory on native `origFrom`'s second read.
              throw new _TypeError("ReadableStream.from requires an iterable or async iterable.");
            }
          }
          return _ReflectApply(origFrom, this === target.ReadableStream ? ReadableStreamCtor : this, [wrappedIterable]);
        },
      });
    }
  }
  const WritableStreamCtor = target.WritableStream as { prototype?: object } | undefined;
  if (WritableStreamCtor?.prototype) {
    wrapAsyncMethod(WritableStreamCtor.prototype, "close");
    wrapAsyncMethod(WritableStreamCtor.prototype, "abort");
  }
  wrapStreamCtor("ReadableStream", ["start", "pull", "cancel"], [1], ["pull"]);
  wrapStreamCtor("WritableStream", ["start", "write", "close", "abort"], [1], ["write"]);
  wrapStreamCtor("TransformStream", ["start", "transform", "flush", "cancel"], [1, 2], ["transform"]);
  if (scopeFetch) {
    wrapAsyncMethod(target, "fetch", opts.onStaleFetch);
  }
}

export interface InstallGlobalDefineGuardOptions {
  target?: Record<string, unknown>;
  label: string;
}

export interface GlobalDefineGuardController {
  enable(): void;
  /** Delete any own properties (including Symbols) added to global prototypes like WindowProperties since enable(). */
  scrubBlockedProtos(): void;
}

/**
 * Prevent untrusted scripts in reused frames from installing persistent non-configurable
 * properties on `globalThis`, sealing/freezing `globalThis`, or defining properties on
 * exotic global prototypes (`Window.prototype` / `WindowProperties`) that survive
 * `scrubUntrustedGlobals()`.
 *
 * Call BEFORE `lockSandboxBuiltins()` so `Object` and `Reflect` seal these wrappers
 * non-configurably, then invoke `enable()` once host bootstrap finishes.
 */
export function installGlobalDefineGuard(opts: InstallGlobalDefineGuardOptions): GlobalDefineGuardController {
  const target = (opts.target ?? globalThis) as object & Record<string, unknown>;
  const label = opts.label;
  const targetObject = (target.Object as typeof Object | undefined) ?? Object;
  const targetReflect = (target.Reflect as typeof Reflect | undefined) ?? Reflect;
  const targetObjectProto = targetObject.prototype ?? _ObjectProto;
  const origDefineProperty = targetObject.defineProperty ?? _ObjectDefineProperty;
  const origDefineProperties = targetObject.defineProperties ?? _ObjectDefineProperties;
  const origAssign = targetObject.assign ?? _ObjectAssign;
  const origSeal = targetObject.seal ?? _ObjectSeal;
  const origFreeze = targetObject.freeze ?? _ObjectFreeze;
  const origPreventExtensions = targetObject.preventExtensions ?? _ObjectPreventExtensions;
  const origSetPrototypeOf = targetObject.setPrototypeOf ?? _ObjectSetPrototypeOf;
  const origReflectDefineProperty = targetReflect.defineProperty ?? _ReflectDefineProperty;
  const origReflectPreventExtensions = targetReflect.preventExtensions ?? _ReflectPreventExtensions;
  const origReflectSet = targetReflect.set ?? _ReflectSet;
  const origReflectSetPrototypeOf = targetReflect.setPrototypeOf ?? _ReflectSetPrototypeOf;
  const origDefineGetter = _ObjectGetOwnPropertyDescriptor(targetObjectProto, "__defineGetter__")?.value as
    | ((this: unknown, prop: PropertyKey, fn: () => unknown) => void)
    | undefined;
  const origDefineSetter = _ObjectGetOwnPropertyDescriptor(targetObjectProto, "__defineSetter__")?.value as
    | ((this: unknown, prop: PropertyKey, fn: (v: unknown) => void) => void)
    | undefined;

  // Track every prototype in `target`'s chain below `Object.prototype` (e.g. `Window.prototype`,
  // `WindowProperties`, `EventTarget.prototype`). In Chromium, `WindowProperties` rejects
  // `Object.preventExtensions` yet still permits defining Symbol properties unless guarded here.
  const blockedGlobalProtos = new _Set<object>();
  const initialBlockedProtoKeys = new _Map<object, Set<PropertyKey>>();
  // Also track persistent Blink legacy platform objects (HTMLCollection, NodeList, NamedNodeMap,
  // DOMTokenList, CSSStyleDeclaration, StyleSheetList, ObservableArray `adoptedStyleSheets`,
  // PluginArray, MimeTypeArray, HTMLAllCollection, DOMStringList `location.ancestorOrigins`)
  // that reject `Object.preventExtensions()` per WebIDL §3.9.4, plus dynamically cached live
  // collections returned by `getElementsByTagName*`/`getElementsByClassName`/`getElementsByName`
  // on persistent baseline nodes, so untrusted code cannot pin non-configurable expandos or
  // persist expandos across epochs.
  interface BaselineDescriptorSnapshot {
    isAccessor: boolean;
    value: unknown;
    writable: boolean | undefined;
    get: (() => unknown) | undefined;
    set: ((v: unknown) => void) | undefined;
  }
  const guardedHostCollections = new _Set<object>();
  const initialHostCollectionKeys = new _Map<object, Set<PropertyKey>>();
  const initialHostCollectionDescs = new _Map<object, Map<PropertyKey, BaselineDescriptorSnapshot>>();
  const baselineNodes = new _WeakSet<object>();
  const guardedDynamicCollections = new _WeakSet<object>();
  const activeDynamicCollections = new _Set<object>();
  const MAX_DYNAMIC_HOST_COLLECTIONS = 512;
  const _SetClear = Set.prototype.clear;
  const _SetSizeGet = _ObjectGetOwnPropertyDescriptor(Set.prototype, "size")?.get;
  // Detect any non-null JS object, including `[[IsHTMLDDA]]` exotic objects like `document.all`
  // whose `typeof` is `"undefined"` and which coerce to falsy (`document.all == null` is true!).
  // Use `Object.is` so minifiers (esbuild) cannot fold strict checks into `!= null`.
  const isNonNullObject = (v: unknown): v is object =>
    !_ObjectIs(v, null) && !_ObjectIs(v, undefined) && (typeof v === "object" || typeof v === "undefined");
  const recordHostCollection = (obj: unknown): void => {
    if (!isNonNullObject(obj)) return;
    if (obj === target || obj === targetObjectProto || obj === _ObjectProto) return;
    try {
      if (!_ObjectIsExtensible(obj)) return;
    } catch {
      return;
    }
    if (_ReflectApply(_SetHas, guardedHostCollections, [obj])) return;
    _ReflectApply(_SetAdd, guardedHostCollections, [obj]);
    const keySet = new _Set<PropertyKey>();
    const descMap = new _Map<PropertyKey, BaselineDescriptorSnapshot>();
    try {
      const keys = _ReflectOwnKeys(obj);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        _ReflectApply(_SetAdd, keySet, [k]);
        try {
          const desc = _ObjectGetOwnPropertyDescriptor(obj, k);
          if (desc) {
            const snap = _ObjectCreate(null) as BaselineDescriptorSnapshot;
            snap.isAccessor = typeof desc.get === "function" || typeof desc.set === "function";
            snap.value = desc.value;
            snap.writable = desc.writable;
            snap.get = desc.get;
            snap.set = desc.set;
            _ReflectApply(_MapSet, descMap, [k, snap]);
          }
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
    _ReflectApply(_MapSet, initialHostCollectionKeys, [obj, keySet]);
    _ReflectApply(_MapSet, initialHostCollectionDescs, [obj, descMap]);
  };
  const recordStyleSheetCollections = (sheet: unknown): void => {
    if (!isNonNullObject(sheet)) return;
    const sRec = sheet as Record<string, unknown>;
    try {
      recordHostCollection(sRec.media);
    } catch {
      /* ignore */
    }
    let rules: { length?: number; item?: (i: number) => unknown; [i: number]: unknown } | undefined;
    try {
      rules = sRec.cssRules as typeof rules;
      recordHostCollection(rules);
    } catch {
      rules = undefined;
    }
    if (rules && typeof rules === "object" && typeof rules.length === "number" && rules.length > 0) {
      const rn = rules.length > 256 ? 256 : rules.length;
      for (let ri = 0; ri < rn; ri++) {
        let rule: unknown;
        try {
          rule = typeof rules.item === "function" ? rules.item(ri) : rules[ri];
        } catch {
          continue;
        }
        if (isNonNullObject(rule)) {
          try {
            recordHostCollection((rule as Record<string, unknown>).style);
          } catch {
            /* ignore */
          }
          try {
            recordHostCollection((rule as Record<string, unknown>).cssRules);
          } catch {
            /* ignore */
          }
        }
      }
    }
  };
  const snapshotGuardedHostCollections = () => {
    const doc = target.document as Record<string, unknown> | undefined;
    if (doc && typeof doc === "object") {
      _ReflectApply(_WeakSetAdd, baselineNodes, [doc as object]);
      for (const k of [
        "children",
        "childNodes",
        "scripts",
        "links",
        "images",
        "forms",
        "embeds",
        "plugins",
        "anchors",
        "applets",
        "all",
        "styleSheets",
        "adoptedStyleSheets",
      ] as const) {
        try {
          recordHostCollection(doc[k]);
        } catch {
          /* ignore */
        }
      }
      try {
        const sheets = doc.styleSheets as { length?: number; item?: (i: number) => unknown; [i: number]: unknown } | undefined;
        if (sheets && typeof sheets === "object" && typeof sheets.length === "number" && sheets.length > 0) {
          const sn = sheets.length > 64 ? 64 : sheets.length;
          for (let si = 0; si < sn; si++) {
            try {
              const sheet = typeof sheets.item === "function" ? sheets.item(si) : sheets[si];
              recordStyleSheetCollections(sheet);
            } catch {
              /* ignore */
            }
          }
        }
      } catch {
        /* ignore */
      }
      const MAX_HOST_DOM_DEPTH = 64;
      const MAX_HOST_DOM_NODES = 4096;
      const seenEls = new _WeakSet<object>();
      let count = 0;
      const walkNode = (node: unknown, depth: number): void => {
        if (!node || typeof node !== "object") return;
        if (_ReflectApply(_WeakSetHas, seenEls, [node as object])) return;
        if (depth > MAX_HOST_DOM_DEPTH || count >= MAX_HOST_DOM_NODES) {
          throw new _Error(`Baseline DOM exceeds host-collection guard bounds in ${label}.`);
        }
        _ReflectApply(_WeakSetAdd, seenEls, [node as object]);
        _ReflectApply(_WeakSetAdd, baselineNodes, [node as object]);
        count++;
        const rec = node as Record<string, unknown>;
        const isElement = rec.nodeType === 1;
        if (isElement) {
          for (const ek of [
            "children",
            "childNodes",
            "attributes",
            "classList",
            "part",
            "dataset",
            "style",
            "attributeStyleMap",
            "blocking",
            "focusGroup",
            "relList",
            "sandbox",
            "sizes",
          ] as const) {
            try {
              recordHostCollection(rec[ek]);
            } catch {
              /* ignore */
            }
          }
          try {
            const csmFn = rec.computedStyleMap;
            if (typeof csmFn === "function") {
              recordHostCollection(_ReflectApply(csmFn as () => unknown, node, []));
            }
          } catch {
            /* ignore */
          }
          try {
            recordStyleSheetCollections(rec.sheet);
          } catch {
            /* ignore */
          }
          try {
            const attrs = rec.attributes as { length?: number; item?: (i: number) => unknown; [i: number]: unknown } | undefined;
            if (attrs && typeof attrs === "object" && typeof attrs.length === "number" && attrs.length > 0) {
              const an = attrs.length > 256 ? 256 : attrs.length;
              for (let ai = 0; ai < an; ai++) {
                let attrNode: unknown;
                try {
                  attrNode = typeof attrs.item === "function" ? attrs.item(ai) : attrs[ai];
                } catch {
                  continue;
                }
                if (attrNode && typeof attrNode === "object") {
                  _ReflectApply(_WeakSetAdd, baselineNodes, [attrNode as object]);
                  try {
                    recordHostCollection((attrNode as Record<string, unknown>).childNodes);
                  } catch {
                    /* ignore */
                  }
                }
              }
            }
          } catch {
            /* ignore */
          }
        } else {
          // Non-element baseline nodes (DocumentType, Text, Comment, ProcessingInstruction) still
          // expose a live cached `.childNodes` NodeList in Blink that cannot be made non-extensible.
          try {
            recordHostCollection(rec.childNodes);
          } catch {
            /* ignore */
          }
        }
        let cn: { length?: number; item?: (i: number) => unknown; [i: number]: unknown } | undefined;
        try {
          cn = rec.childNodes as { length?: number; item?: (i: number) => unknown; [i: number]: unknown } | undefined;
        } catch {
          return;
        }
        if (cn && typeof cn === "object" && typeof cn.length === "number" && cn.length > 0) {
          const n = cn.length;
          if (n > MAX_HOST_DOM_NODES) {
            throw new _Error(`Baseline DOM exceeds host-collection guard bounds in ${label}.`);
          }
          for (let ci = 0; ci < n; ci++) {
            let child: unknown;
            try {
              child = typeof cn.item === "function" ? cn.item(ci) : cn[ci];
            } catch {
              continue;
            }
            if (child && typeof child === "object") {
              walkNode(child, depth + 1);
            }
          }
        }
      };
      let docCn: { length?: number; item?: (i: number) => unknown; [i: number]: unknown } | undefined;
      try {
        docCn = doc.childNodes as { length?: number; item?: (i: number) => unknown; [i: number]: unknown } | undefined;
      } catch {
        docCn = undefined;
      }
      if (docCn && typeof docCn === "object" && typeof docCn.length === "number" && docCn.length > 0) {
        const dn = docCn.length > 256 ? 256 : docCn.length;
        for (let di = 0; di < dn; di++) {
          let child: unknown;
          try {
            child = typeof docCn.item === "function" ? docCn.item(di) : docCn[di];
          } catch {
            continue;
          }
          walkNode(child, 0);
        }
      }
      for (const rootKey of ["doctype", "documentElement", "head", "body"] as const) {
        let rootNode: unknown;
        try {
          rootNode = doc[rootKey];
        } catch {
          continue;
        }
        walkNode(rootNode, 0);
      }
    }
    const nav = target.navigator as Record<string, unknown> | undefined;
    if (nav && typeof nav === "object") {
      for (const nk of ["plugins", "mimeTypes"] as const) {
        try {
          const coll = nav[nk];
          recordHostCollection(coll);
          if (coll && typeof coll === "object") {
            const list = coll as { length?: number; item?: (i: number) => unknown; [i: number]: unknown };
            const count = typeof list.length === "number" && list.length > 0 ? (list.length > 256 ? 256 : list.length) : 0;
            for (let li = 0; li < count; li++) {
              try {
                const entry = typeof list.item === "function" ? list.item(li) : list[li];
                recordHostCollection(entry);
              } catch {
                /* ignore */
              }
            }
          }
        } catch {
          /* ignore */
        }
      }
    }
    const loc = target.location as Record<string, unknown> | undefined;
    if (loc && typeof loc === "object") {
      // Blink's `[LegacyUnforgeable]` Location exotic object rejects `Object.preventExtensions()`,
      // so track `location` itself alongside `location.ancestorOrigins` to prevent permanent
      // non-configurable expandos and scrub configurable expandos across epochs.
      try {
        recordHostCollection(loc);
      } catch {
        /* ignore */
      }
      try {
        recordHostCollection(loc.ancestorOrigins);
      } catch {
        /* ignore */
      }
    }
  };
  const snapshotBlockedProtos = () => {
    let curProto = _ObjectGetPrototypeOf(target) as object | null;
    let depth = 0;
    while (curProto && curProto !== targetObjectProto && curProto !== _ObjectProto) {
      if (++depth > 64) break;
      if (!_ReflectApply(_SetHas, blockedGlobalProtos, [curProto])) {
        _ReflectApply(_SetAdd, blockedGlobalProtos, [curProto]);
      }
      const keySet = new _Set<PropertyKey>();
      try {
        const keys = _ReflectOwnKeys(curProto);
        for (let i = 0; i < keys.length; i++) {
          _ReflectApply(_SetAdd, keySet, [keys[i]]);
        }
      } catch {
        /* ignore */
      }
      _ReflectApply(_MapSet, initialBlockedProtoKeys, [curProto, keySet]);
      curProto = _ObjectGetPrototypeOf(curProto) as object | null;
    }
    snapshotGuardedHostCollections();
  };
  snapshotBlockedProtos();

  let enabled = false;

  // Coerce `prop` via spec-exact `ToPropertyKey` ONCE so a stateful `toString()` /
  // `[Symbol.toPrimitive]()` key cannot return a configurable existing key on the
  // check read and a fresh key (defaulting to `configurable: false`) on the define.
  const toPropertyKeyOnce = (prop: unknown): PropertyKey => {
    if (typeof prop === "string" || typeof prop === "symbol") return prop;
    const tmp = _ObjectCreate(null) as object;
    _ObjectDefineProperty(tmp, prop as PropertyKey, {
      value: 1,
      configurable: true,
      enumerable: true,
    });
    const keys = _ReflectOwnKeys(tmp);
    return keys[0];
  };

  const snapshotSafeTargetDescriptor = (
    hostObj: object,
    key: PropertyKey,
    rawDesc: unknown,
  ): { ok: true; desc: PropertyDescriptor } | { ok: false } => {
    if (!isNonNullObject(rawDesc) && typeof rawDesc !== "function") {
      return { ok: true, desc: rawDesc as PropertyDescriptor };
    }
    const src = rawDesc as Record<string, unknown>;
    const snap = _ObjectCreate(null) as PropertyDescriptor;
    const hasConfigurable = "configurable" in src;
    if ("enumerable" in src) snap.enumerable = Boolean(src.enumerable);
    if (hasConfigurable) snap.configurable = Boolean(src.configurable);
    if ("value" in src) snap.value = src.value;
    if ("writable" in src) snap.writable = Boolean(src.writable);
    if ("get" in src) snap.get = src.get as PropertyDescriptor["get"];
    if ("set" in src) snap.set = src.set as PropertyDescriptor["set"];
    const existing = _ObjectGetOwnPropertyDescriptor(hostObj, key);
    if (existing === undefined) {
      if (snap.configurable !== true) return { ok: false };
    } else {
      if (snap.configurable === false) return { ok: false };
      if (existing.configurable === false && snap.writable === false) return { ok: false };
      if (!hasConfigurable && existing.configurable === true) {
        snap.configurable = true;
      }
    }
    return { ok: true, desc: snap };
  };

  const isGuardedHostCollection = (obj: unknown): boolean =>
    Boolean(
      isNonNullObject(obj) &&
        (_ReflectApply(_SetHas, guardedHostCollections, [obj]) ||
          _ReflectApply(_WeakSetHas, guardedDynamicCollections, [obj])),
    );

  const isBlockedProtoTarget = (obj: unknown): boolean => {
    if (!isNonNullObject(obj) && typeof obj !== "function") return false;
    if (_ReflectApply(_SetHas, blockedGlobalProtos, [obj as object])) return true;
    let curProto = _ObjectGetPrototypeOf(target) as object | null;
    let depth = 0;
    while (curProto && curProto !== targetObjectProto && curProto !== _ObjectProto) {
      if (++depth > 64) return true;
      if (curProto === obj) return true;
      curProto = _ObjectGetPrototypeOf(curProto) as object | null;
    }
    return false;
  };

  const wrapMethod = (host: object, name: string, fn: (...args: never[]) => unknown) => {
    const desc = _ObjectGetOwnPropertyDescriptor(host, name);
    if (!desc || desc.configurable === false) return;
    _ObjectDefineProperty(host, name, {
      configurable: true,
      writable: true,
      enumerable: desc.enumerable ?? false,
      value: fn,
    });
  };

  // Wrap live cached DOM collection getters on `Document.prototype` and `Element.prototype` so
  // collections cached in Blink's `NodeListsNodeData` on persistent baseline nodes (`document`,
  // `documentElement`, `head`, `body`, etc.) are guarded against non-configurable defines and
  // scrubbed across epochs.
  const recordDynamicHostCollection = (col: unknown): void => {
    if (!isNonNullObject(col)) return;
    const obj = col;
    if (obj === target || obj === targetObjectProto || obj === _ObjectProto) return;
    if (_ReflectApply(_SetHas, guardedHostCollections, [obj])) return;
    if (!_ReflectApply(_SetHas, activeDynamicCollections, [obj])) {
      const sz = _SetSizeGet ? (_ReflectApply(_SetSizeGet, activeDynamicCollections, []) as number) : 0;
      if (sz >= MAX_DYNAMIC_HOST_COLLECTIONS) {
        throw new _Error(`Live DOM collection cache limit (${MAX_DYNAMIC_HOST_COLLECTIONS}) exceeded in ${label}.`);
      }
      _ReflectApply(_SetAdd, activeDynamicCollections, [obj]);
    }
    _ReflectApply(_WeakSetAdd, guardedDynamicCollections, [obj]);
  };
  const wrapBaselineCollectionGetter = (proto: object | null | undefined, methodName: string) => {
    if (!proto || typeof proto !== "object") return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, methodName);
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    const origFn = desc.value as (...args: unknown[]) => unknown;
    _ObjectDefineProperty(proto, methodName, {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value(this: unknown): unknown {
        const res = _ReflectApply(origFn, this, arguments);
        if (enabled && this && typeof this === "object" && _ReflectApply(_WeakSetHas, baselineNodes, [this as object])) {
          recordDynamicHostCollection(res);
        }
        return res;
      },
    });
  };
  const targetDocProto =
    typeof target.Document === "function"
      ? ((target.Document as { prototype?: object }).prototype ?? null)
      : null;
  for (const m of ["getElementsByTagName", "getElementsByTagNameNS", "getElementsByClassName", "getElementsByName"] as const) {
    wrapBaselineCollectionGetter(targetDocProto, m);
  }
  const targetElemProto =
    typeof target.Element === "function"
      ? ((target.Element as { prototype?: object }).prototype ?? null)
      : null;
  for (const m of ["getElementsByTagName", "getElementsByTagNameNS", "getElementsByClassName"] as const) {
    wrapBaselineCollectionGetter(targetElemProto, m);
  }

  wrapMethod(
    targetObject,
    "defineProperty",
    function defineProperty(obj: unknown, prop: PropertyKey, descriptor: PropertyDescriptor) {
      if (enabled) {
        if (isBlockedProtoTarget(obj)) {
          throw new _TypeError(`Defining properties on global prototypes is disabled in ${label}.`);
        }
        if (obj === target || isGuardedHostCollection(obj)) {
          const key = toPropertyKeyOnce(prop);
          const check = snapshotSafeTargetDescriptor(obj as object, key, descriptor);
          if (!check.ok) {
            throw new _TypeError(
              obj === target
                ? `Defining non-configurable properties on globalThis is disabled in ${label}.`
                : `Defining non-configurable properties on host singletons is disabled in ${label}.`,
            );
          }
          return _ReflectApply(origDefineProperty, targetObject, [obj, key, check.desc]);
        }
      }
      return _ReflectApply(origDefineProperty, targetObject, [obj as object, prop, descriptor]);
    },
  );

  wrapMethod(
    targetObject,
    "defineProperties",
    function defineProperties(obj: unknown, props: PropertyDescriptorMap & ThisType<unknown>) {
      if (enabled) {
        if (isBlockedProtoTarget(obj)) {
          throw new _TypeError(`Defining properties on global prototypes is disabled in ${label}.`);
        }
        if ((obj === target || isGuardedHostCollection(obj)) && (isNonNullObject(props) || typeof props === "function")) {
          const safeMap = _ObjectCreate(null) as PropertyDescriptorMap;
          const keys = _ReflectOwnKeys(props);
          for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            const pd = _ObjectGetOwnPropertyDescriptor(props, k);
            if (!pd || !pd.enumerable) continue;
            const check = snapshotSafeTargetDescriptor(obj as object, k, (props as Record<PropertyKey, unknown>)[k]);
            if (!check.ok) {
              throw new _TypeError(
                obj === target
                  ? `Defining non-configurable properties on globalThis is disabled in ${label}.`
                  : `Defining non-configurable properties on host singletons is disabled in ${label}.`,
              );
            }
            _ObjectDefineProperty(safeMap, k, {
              value: check.desc,
              enumerable: true,
              configurable: true,
              writable: true,
            });
          }
          return _ReflectApply(origDefineProperties, targetObject, [obj, safeMap]);
        }
      }
      return _ReflectApply(origDefineProperties, targetObject, [obj as object, props]);
    },
  );

  wrapMethod(
    targetReflect,
    "defineProperty",
    function defineProperty(obj: object, prop: PropertyKey, descriptor: PropertyDescriptor) {
      if (enabled) {
        if (isBlockedProtoTarget(obj)) return false;
        if (obj === target || isGuardedHostCollection(obj)) {
          const key = toPropertyKeyOnce(prop);
          const check = snapshotSafeTargetDescriptor(obj, key, descriptor);
          if (!check.ok) return false;
          return _ReflectApply(origReflectDefineProperty, targetReflect, [obj, key, check.desc]);
        }
      }
      return _ReflectApply(origReflectDefineProperty, targetReflect, [obj, prop, descriptor]);
    },
  );

  wrapMethod(targetObject, "seal", function seal(obj: unknown) {
    if (enabled && (obj === target || isBlockedProtoTarget(obj) || isGuardedHostCollection(obj))) {
      throw new _TypeError(`Sealing globalThis, its prototypes, or host singletons is disabled in ${label}.`);
    }
    return _ReflectApply(origSeal, targetObject, [obj]);
  });

  wrapMethod(targetObject, "freeze", function freeze(obj: unknown) {
    if (enabled && (obj === target || isBlockedProtoTarget(obj) || isGuardedHostCollection(obj))) {
      throw new _TypeError(`Freezing globalThis, its prototypes, or host singletons is disabled in ${label}.`);
    }
    return _ReflectApply(origFreeze, targetObject, [obj]);
  });

  wrapMethod(targetObject, "preventExtensions", function preventExtensions(obj: unknown) {
    if (enabled && (obj === target || isBlockedProtoTarget(obj) || isGuardedHostCollection(obj))) {
      throw new _TypeError(`Preventing extensions on globalThis, its prototypes, or host singletons is disabled in ${label}.`);
    }
    return _ReflectApply(origPreventExtensions, targetObject, [obj]);
  });

  wrapMethod(targetReflect, "preventExtensions", function preventExtensions(obj: object) {
    if (enabled && (obj === target || isBlockedProtoTarget(obj) || isGuardedHostCollection(obj))) return false;
    return _ReflectApply(origReflectPreventExtensions, targetReflect, [obj]);
  });

  wrapMethod(targetObject, "setPrototypeOf", function setPrototypeOf(obj: unknown, proto: object | null) {
    if (enabled && (obj === target || isBlockedProtoTarget(obj) || isGuardedHostCollection(obj))) {
      throw new _TypeError(`Changing the prototype of globalThis, its prototypes, or host singletons is disabled in ${label}.`);
    }
    return _ReflectApply(origSetPrototypeOf, targetObject, [obj, proto]);
  });

  wrapMethod(targetReflect, "setPrototypeOf", function setPrototypeOf(obj: object, proto: object | null) {
    if (enabled && (obj === target || isBlockedProtoTarget(obj) || isGuardedHostCollection(obj))) return false;
    return _ReflectApply(origReflectSetPrototypeOf, targetReflect, [obj, proto]);
  });

  const protoAccessorDesc = _ObjectGetOwnPropertyDescriptor(targetObjectProto, "__proto__");
  if (protoAccessorDesc && protoAccessorDesc.configurable !== false && typeof protoAccessorDesc.set === "function") {
    const origProtoGet = protoAccessorDesc.get;
    const origProtoSet = protoAccessorDesc.set;
    _ObjectDefineProperty(targetObjectProto, "__proto__", {
      configurable: true,
      enumerable: protoAccessorDesc.enumerable ?? false,
      get: origProtoGet,
      set(this: unknown, proto: object | null) {
        if (enabled && (this === target || isBlockedProtoTarget(this) || isGuardedHostCollection(this))) {
          throw new _TypeError(
            `Changing the prototype of globalThis, its prototypes, or host singletons is disabled in ${label}.`,
          );
        }
        return _ReflectApply(origProtoSet, this, [proto]);
      },
    });
  }

  // Also block `Reflect.set`, `Object.assign`, and `Object.prototype.__defineGetter__`/`__defineSetter__`
  // from installing own (including Symbol) properties or getters onto `WindowProperties` / global prototypes.
  wrapMethod(
    targetReflect,
    "set",
    function set(obj: object, prop: PropertyKey, value: unknown, ...rest: unknown[]) {
      if (enabled && isBlockedProtoTarget(obj)) return false;
      if (rest.length > 0) {
        if (enabled && isBlockedProtoTarget(rest[0])) return false;
        return _ReflectApply(origReflectSet, targetReflect, [obj, prop, value, rest[0]]);
      }
      return _ReflectApply(origReflectSet, targetReflect, [obj, prop, value]);
    },
  );

  wrapMethod(targetObject, "assign", function assign(dst: unknown, ...sources: unknown[]) {
    if (enabled && isBlockedProtoTarget(dst)) {
      throw new _TypeError(`Mutating global prototypes via Object.assign is disabled in ${label}.`);
    }
    return _ReflectApply(origAssign, targetObject, [dst, ...sources]);
  });

  if (typeof origDefineGetter === "function") {
    wrapMethod(targetObjectProto, "__defineGetter__", function __defineGetter__(this: unknown, prop: PropertyKey, fn: () => unknown) {
      if (enabled && (isBlockedProtoTarget(this) || isGuardedHostCollection(this))) {
        throw new _TypeError(`Defining getters on global prototypes or host singletons is disabled in ${label}.`);
      }
      return _ReflectApply(origDefineGetter, this, [prop, fn]);
    });
  }
  if (typeof origDefineSetter === "function") {
    wrapMethod(targetObjectProto, "__defineSetter__", function __defineSetter__(this: unknown, prop: PropertyKey, fn: (v: unknown) => void) {
      if (enabled && (isBlockedProtoTarget(this) || isGuardedHostCollection(this))) {
        throw new _TypeError(`Defining setters on global prototypes or host singletons is disabled in ${label}.`);
      }
      return _ReflectApply(origDefineSetter, this, [prop, fn]);
    });
  }

  // Block creating a Proxy (or Proxy.revocable) targeting `globalThis` or any global prototype so
  // untrusted code cannot forward `Object.defineProperty`/`Object.seal`/`Reflect.defineProperty`
  // through a Proxy wrapper to bypass the identity checks above.
  const targetProxy = target.Proxy as typeof Proxy | undefined;
  const proxyGlobalDesc = _ObjectGetOwnPropertyDescriptor(target, "Proxy");
  if (typeof targetProxy === "function" && (!proxyGlobalDesc || proxyGlobalDesc.configurable !== false)) {
    const origRevocable = targetProxy.revocable;
    if (typeof origRevocable === "function") {
      wrapMethod(targetProxy, "revocable", function revocable(pTarget: object, handler: ProxyHandler<object>) {
        if (enabled && (pTarget === target || isBlockedProtoTarget(pTarget) || isGuardedHostCollection(pTarget))) {
          throw new _TypeError(`Creating a Proxy around globalThis or its prototypes is disabled in ${label}.`);
        }
        return _ReflectApply(origRevocable, targetProxy, [pTarget, handler]);
      });
    }
    const guardedProxy: typeof Proxy = new _Proxy(targetProxy, {
      construct(ctor, argArray, newTarget): object {
        const pTarget = argArray[0];
        if (enabled && (pTarget === target || isBlockedProtoTarget(pTarget) || isGuardedHostCollection(pTarget))) {
          throw new _TypeError(`Creating a Proxy around globalThis or its prototypes is disabled in ${label}.`);
        }
        return _ReflectConstruct(ctor, argArray, newTarget === guardedProxy ? ctor : newTarget) as object;
      },
    });
    _ObjectDefineProperty(target, "Proxy", {
      configurable: true,
      writable: true,
      enumerable: proxyGlobalDesc?.enumerable ?? false,
      value: guardedProxy,
    });
  }

  return {
    enable() {
      snapshotBlockedProtos();
      enabled = true;
    },
    scrubBlockedProtos() {
      const iter = _ReflectApply(_SetValues, blockedGlobalProtos, []) as IterableIterator<object>;
      for (;;) {
        const step = _ReflectApply(_SetIterNext, iter, []) as IteratorResult<object>;
        if (step.done) break;
        const proto = step.value;
        const baseline = _ReflectApply(_MapGet, initialBlockedProtoKeys, [proto]) as Set<PropertyKey> | undefined;
        try {
          const keys = _ReflectOwnKeys(proto);
          for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            if (baseline && (_ReflectApply(_SetHas, baseline, [k]) as boolean)) continue;
            try {
              _ReflectDeleteProperty(proto, k);
            } catch {
              /* ignore non-configurable host properties */
            }
          }
        } catch {
          /* ignore */
        }
      }
      const collIter = _ReflectApply(_SetValues, guardedHostCollections, []) as IterableIterator<object>;
      for (;;) {
        const step = _ReflectApply(_SetIterNext, collIter, []) as IteratorResult<object>;
        if (step.done) break;
        const coll = step.value;
        const baseline = _ReflectApply(_MapGet, initialHostCollectionKeys, [coll]) as Set<PropertyKey> | undefined;
        const baselineDescs = _ReflectApply(_MapGet, initialHostCollectionDescs, [coll]) as
          | Map<PropertyKey, BaselineDescriptorSnapshot>
          | undefined;
        try {
          const keys = _ReflectOwnKeys(coll);
          for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            if (baseline && (_ReflectApply(_SetHas, baseline, [k]) as boolean)) {
              // Scrub any baseline key whose own descriptor was overwritten (either by a new
              // data property value/writability override or a new/replaced accessor) so untrusted
              // JS values/getters cannot persist across epochs on Blink legacy platform objects
              // such as `document.body.style` or `location`.
              const desc = _ObjectGetOwnPropertyDescriptor(coll, k);
              const baseDesc = baselineDescs
                ? (_ReflectApply(_MapGet, baselineDescs, [k]) as BaselineDescriptorSnapshot | undefined)
                : undefined;
              if (!desc) continue;
              const isAccessor = typeof desc.get === "function" || typeof desc.set === "function";
              const modified = !baseDesc
                ? true
                : baseDesc.isAccessor
                  ? !isAccessor || !_ObjectIs(desc.get, baseDesc.get) || !_ObjectIs(desc.set, baseDesc.set)
                  : isAccessor || !_ObjectIs(desc.value, baseDesc.value) || desc.writable !== baseDesc.writable;
              if (!modified) continue;
            }
            try {
              _ReflectDeleteProperty(coll, k);
            } catch {
              /* ignore non-configurable host properties */
            }
          }
        } catch {
          /* ignore */
        }
      }
      const dynIter = _ReflectApply(_SetValues, activeDynamicCollections, []) as IterableIterator<object>;
      for (;;) {
        const step = _ReflectApply(_SetIterNext, dynIter, []) as IteratorResult<object>;
        if (step.done) break;
        const coll = step.value;
        try {
          const keys = _ReflectOwnKeys(coll);
          for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            try {
              _ReflectDeleteProperty(coll, k);
            } catch {
              /* ignore non-configurable host properties */
            }
          }
        } catch {
          /* ignore */
        }
      }
      _ReflectApply(_SetClear, activeDynamicCollections, []);
    },
  };
}
