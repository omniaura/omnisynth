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
} from "./worklet-guard.ts";
import { assertSafeCssDataImages } from "./graphics-budget.ts";

export { WORKLET_LOCKDOWN_PRELUDE };

// Capture primordials at module load before any untrusted script executes.
const _Number = Number;
const _String = String;
const _Error = Error;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetOwnPropertyNames = Object.getOwnPropertyNames;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ReflectApply = Reflect.apply;
const _StringToLowerCase = String.prototype.toLowerCase;
const _StringLastIndexOf = String.prototype.lastIndexOf;
const _StringSlice = String.prototype.slice;
const _StringStartsWith = String.prototype.startsWith;
const _RegExpTest = RegExp.prototype.test;
const _SetHas = Set.prototype.has;
const _URL = typeof URL === "function" ? URL : undefined;

const HTML_INJECTION_METHOD_RE =
  /^(?:parse|set|append|prepend|before|after|replaceWith|insertAdjacent|stream).*HTML(?:Unsafe)?$/;

export const BLOCKED_SANDBOX_TAGS: ReadonlySet<string> = new Set([
  "iframe",
  "frame",
  "object",
  "embed",
  "portal",
  "fencedframe",
]);

// Also block DOM insertion of `<link>` elements (which trigger dns-prefetch/preconnect resource hints
// outside CSP and Fetch/route interception) while allowing Vite's modulepreload feature-detect
// `document.createElement("link").relList.supports("modulepreload")` to succeed without insertion.
export const BLOCKED_SANDBOX_INSERTION_TAGS: ReadonlySet<string> = new Set([
  ...BLOCKED_SANDBOX_TAGS,
  "link",
]);

const BLOCKED_TAG_SELECTOR =
  "iframe,frame,object,embed,portal,fencedframe,link,IFRAME,FRAME,OBJECT,EMBED,PORTAL,FENCEDFRAME,LINK";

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
}

/**
 * Install idempotent, non-configurable realm and DOM sandbox guards.
 * Safe to invoke even if a host `initScript` already locked a subset of globals/methods.
 */
export function installUntrustedFrameSandbox(opts: UntrustedFrameSandboxOptions = {}): void {
  const label = opts.label ?? "this sandboxed frame";
  const extra = opts.extraBlockedGlobals ?? [];

  const disableGlobal = (key: string) => {
    try {
      _ObjectDefineProperty(globalThis, key, {
        value: undefined,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    } catch {
      const desc = _ObjectGetOwnPropertyDescriptor(globalThis, key);
      if (!desc || desc.configurable || desc.get || desc.value !== undefined) {
        throw new _Error(`Unable to disable ${key} in ${label}.`);
      }
    }
  };

  // Capture Worklet / AudioWorklet prototypes BEFORE disabling `extraBlockedGlobals`
  // so frames that block `Worklet` (e.g. Hydra) still lock `Worklet.prototype.addModule`
  // instead of leaving it unwrapped via non-global entry points (e.g. `CSS.paintWorklet`).
  let workletBlockedByExtra = false;
  for (let i = 0; i < extra.length; i++) {
    if (extra[i] === "Worklet") {
      workletBlockedByExtra = true;
      break;
    }
  }
  const workletProtoBeforeDisable =
    typeof (globalThis as { Worklet?: { prototype?: object } }).Worklet === "function"
      ? (globalThis as unknown as { Worklet: { prototype: object } }).Worklet.prototype
      : undefined;
  const audioWorkletProtoBeforeDisable =
    typeof AudioWorklet !== "undefined" ? AudioWorklet.prototype : undefined;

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
  } else {
    // Harden Worklet.prototype.addModule (inherited by AudioWorklet.prototype) using the shared
    // single-fetch transitive graph guard (`shared/worklet-guard.ts`) BEFORE disabling globals.
    installWorkletAddModuleGuard(createWorkletModuleAnalyzer, {
      label,
      prelude: WORKLET_LOCKDOWN_PRELUDE,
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

  // Disable Document.prototype.cookie so untrusted scripts cannot persist cookies on loopback origins.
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
  }

  // Worklet.prototype.addModule was already hardened/disabled above before `extraBlockedGlobals` ran.
  // Also disable CSS Worklets (`CSS.paintWorklet`, `CSS.layoutWorklet`, `CSS.animationWorklet`) so
  // frames that keep `AudioWorklet` cannot spawn unguarded `PaintWorkletGlobalScope` contexts.
  if (typeof CSS !== "undefined" && CSS && (typeof CSS === "object" || typeof CSS === "function")) {
    for (const key of ["paintWorklet", "layoutWorklet", "animationWorklet"] as const) {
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
          if (isBlockedSandboxTag(nameStr)) {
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
          if (nameStr && isBlockedSandboxTag(nameStr)) {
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
  if (typeof HTMLCanvasElement !== "undefined") {
    disableMethod(HTMLCanvasElement.prototype, "captureStream", "HTMLCanvasElement.captureStream");
  }
  if (typeof HTMLMediaElement !== "undefined") {
    disableMethod(HTMLMediaElement.prototype, "captureStream", "HTMLMediaElement.captureStream");
  }
  if (typeof FontFaceSet !== "undefined") {
    disableMethod(FontFaceSet.prototype, "add", "FontFaceSet.add");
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
    if (styleRoot !== targetContainer) {
      // Mutating a descendant of <style> does not add direct children to <style>,
      // but moving any existing direct Text child of <style> into that descendant removes it from <style>.
      return computeStyleTextOmittingNodes(styleRoot, inserted);
    }
    let ins = "";
    for (let i = 0; i < inserted.length; i++) ins += readDirectStyleInsertText(inserted[i]);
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
        if (!hasInList(inserted, cur)) appendDirect(cur);
        cur = _ReflectApply(origNodeNextSiblingGet, cur, []);
      }
    } else if (mode === "append" || mode === "appendChild") {
      let cur = _ReflectApply(origNodeFirstChildGet, styleRoot, []);
      while (cur) {
        if (!hasInList(inserted, cur)) appendDirect(cur);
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
            if (!hasInList(inserted, cur)) appendDirect(cur);
          } else if (mode === "after") {
            if (!hasInList(inserted, cur)) appendDirect(cur);
            out += ins;
            placed = true;
          } else if (mode === "replaceChild" || mode === "replaceWith" || mode === "removeChild") {
            out += ins;
            placed = true;
          }
        } else if (!hasInList(inserted, cur)) {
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
}
