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

// Capture primordials at module load before any untrusted script executes.
const _String = String;
const _Number = Number;
const _isFinite = Number.isFinite;
const _Error = Error;
const _JSONStringify = JSON.stringify;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ReflectApply = Reflect.apply;
const _SymbolIterator = Symbol.iterator;
const _StringToLowerCase = String.prototype.toLowerCase;
const _StringLastIndexOf = String.prototype.lastIndexOf;
const _StringSlice = String.prototype.slice;
const _StringStartsWith = String.prototype.startsWith;
const _SetHas = Set.prototype.has;
const _URL = typeof URL === "function" ? URL : undefined;
const _URLHrefGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "href")?.get : undefined;
const _URLProtocolGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "protocol")?.get : undefined;
const _URLOriginGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "origin")?.get : undefined;
const _URLUsernameGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "username")?.get : undefined;
const _URLPasswordGet = _URL ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, "password")?.get : undefined;
const _fetch = typeof fetch === "function" ? fetch.bind(globalThis) : null;
const _Blob = typeof Blob === "function" ? Blob : null;
const _createObjectURL =
  typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL.createObjectURL.bind(URL) : null;
const _revokeObjectURL =
  typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function" ? URL.revokeObjectURL.bind(URL) : null;
const _ResponseOkGet =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "ok")?.get : undefined;
const _ResponseStatusGet =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "status")?.get : undefined;
const _ResponseHeadersGet =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "headers")?.get : undefined;
const _ResponseBodyGet =
  typeof Response !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Response.prototype, "body")?.get : undefined;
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
const _ReaderReleaseLock =
  typeof ReadableStreamDefaultReader !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(ReadableStreamDefaultReader.prototype, "releaseLock")?.value
    : undefined;
const _abByteLengthGet =
  typeof ArrayBuffer !== "undefined" ? _ObjectGetOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")?.get : undefined;
const _u8ByteLengthGet =
  typeof Uint8Array !== "undefined"
    ? _ObjectGetOwnPropertyDescriptor(_ObjectGetPrototypeOf(Uint8Array.prototype), "byteLength")?.get
    : undefined;
const _jsBlobOpts = _ObjectDefineProperty(_ObjectCreate(null), "type", {
  value: "text/javascript",
  enumerable: true,
  configurable: false,
  writable: false,
}) as BlobPropertyBag;
const _workletFetchOpts = _ObjectDefineProperty(_ObjectCreate(null), "redirect", {
  value: "error",
  enumerable: true,
  configurable: false,
  writable: false,
}) as RequestInit;

function safeBlobSequence(items: Record<number, BlobPart>, count: number): BlobPart[] {
  const seq = _ObjectCreate(null) as Record<PropertyKey, unknown>;
  seq[_SymbolIterator] = function () {
    let idx = 0;
    const iter = _ObjectCreate(null) as { next: () => { value: BlobPart | undefined; done: boolean } };
    iter.next = () => {
      if (idx < count) {
        const res = _ObjectCreate(null) as { value: BlobPart; done: boolean };
        res.value = items[idx++];
        res.done = false;
        return res;
      }
      const end = _ObjectCreate(null) as { value: undefined; done: boolean };
      end.value = undefined;
      end.done = true;
      return end;
    };
    return iter;
  };
  return seq as unknown as BlobPart[];
}

const MAX_WORKLET_MODULE_BYTES = 2 * 1024 * 1024;
const MAX_WORKLET_MODULES = 256;
const MAX_CONCURRENT_WORKLET_LOADS = 16;

/**
 * Prelude imported as the first static ES module dependency of every Worklet
 * (AudioWorkletGlobalScope) so untrusted worklet code — including hoisted
 * static `import` graphs — cannot regain WebAssembly or SharedArrayBuffer.
 */
export const WORKLET_LOCKDOWN_PRELUDE =
  '(()=>{const d=Object.defineProperty;for(const k of ["WebAssembly","SharedArrayBuffer"]){try{d(globalThis,k,{value:undefined,writable:false,configurable:false,enumerable:false});}catch{}}})();';

export const BLOCKED_SANDBOX_TAGS: ReadonlySet<string> = new Set([
  "iframe",
  "frame",
  "object",
  "embed",
  "portal",
  "fencedframe",
]);

const BLOCKED_TAG_SELECTOR =
  "iframe,frame,object,embed,portal,fencedframe,IFRAME,FRAME,OBJECT,EMBED,PORTAL,FENCEDFRAME";

const DEFAULT_BLOCKED_GLOBALS: readonly string[] = [
  "RTCPeerConnection",
  "webkitRTCPeerConnection",
  "RTCSessionDescription",
  "RTCIceCandidate",
  "RTCIceGatherer",
  "Worker",
  "SharedWorker",
  "WebAssembly",
  "DOMParser",
  "XSLTProcessor",
  "showOpenFilePicker",
  "showSaveFilePicker",
  "showDirectoryPicker",
  // WebCodecs & native media allocators that bypass Web Audio / 2D / WebGL budgets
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
  // Persistent origin storage & cross-context/UI surfaces unnecessary in untrusted sandboxes
  "indexedDB",
  "caches",
  "localStorage",
  "sessionStorage",
  "BroadcastChannel",
  "Notification",
  "PaymentRequest",
];

const BLOCKED_NAVIGATOR_GETTERS: readonly string[] = [
  "gpu",
  "storage",
  "locks",
  "clipboard",
  "mediaDevices",
  "bluetooth",
  "usb",
  "hid",
  "serial",
  "credentials",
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

  // Harden Worklet.prototype.addModule (inherited by AudioWorklet.prototype) so every worklet
  // module imports our lockdown prelude FIRST (defeating static ES module import hoisting and
  // blocking WebAssembly escapes inside AudioWorkletGlobalScope), enforces scheme/origin, size,
  // concurrency, and module-count bounds, and fails closed without falling back to raw addModule.
  const workletProto = typeof (globalThis as { Worklet?: { prototype?: object } }).Worklet === "function"
    ? (globalThis as unknown as { Worklet: { prototype: object } }).Worklet.prototype
    : undefined;
  const audioWorkletProto = typeof AudioWorklet !== "undefined" ? AudioWorklet.prototype : undefined;
  const primaryWorkletProto = workletProto ?? audioWorkletProto;
  if (primaryWorkletProto) {
    const addDesc =
      _ObjectGetOwnPropertyDescriptor(primaryWorkletProto, "addModule") ??
      (audioWorkletProto ? _ObjectGetOwnPropertyDescriptor(audioWorkletProto, "addModule") : undefined);
    if (addDesc && typeof addDesc.value === "function" && addDesc.configurable !== false) {
      const origAdd = addDesc.value as (url: string, options?: WorkletOptions) => Promise<void>;
      const pageHref = typeof location !== "undefined" && typeof location.href === "string" ? location.href : "";
      const pageOrigin = typeof location !== "undefined" && typeof location.origin === "string" ? location.origin : "";
      let loadedWorklets = 0;
      let activeWorkletLoads = 0;

      const guardedAddModule = async function (this: unknown, url: unknown, options?: WorkletOptions): Promise<void> {
        const urlStr = _String(url);
        if (!_URL || !_fetch || !_Blob || !_createObjectURL || !_revokeObjectURL) {
          throw new _Error(`Worklet loading is unavailable in ${label}.`);
        }
        let parsed: URL;
        try {
          parsed = pageHref ? new _URL(urlStr, pageHref) : new _URL(urlStr);
        } catch {
          throw new _Error(`Invalid worklet module URL in ${label}.`);
        }
        const proto = _URLProtocolGet ? _String(_ReflectApply(_URLProtocolGet, parsed, [])) : parsed.protocol;
        const username = _URLUsernameGet ? _String(_ReflectApply(_URLUsernameGet, parsed, [])) : parsed.username;
        const password = _URLPasswordGet ? _String(_ReflectApply(_URLPasswordGet, parsed, [])) : parsed.password;
        const origin = _URLOriginGet ? _String(_ReflectApply(_URLOriginGet, parsed, [])) : parsed.origin;
        const href = _URLHrefGet ? _String(_ReflectApply(_URLHrefGet, parsed, [])) : parsed.href;
        const allowedScheme =
          proto === "blob:" ||
          proto === "data:" ||
          ((proto === "http:" || proto === "https:") &&
            !username &&
            !password &&
            pageOrigin !== "" &&
            pageOrigin !== "null" &&
            origin === pageOrigin);
        if (!allowedScheme) {
          throw new _Error(`Worklet module origin/scheme is blocked in ${label}.`);
        }
        if (loadedWorklets >= MAX_WORKLET_MODULES) {
          throw new _Error(`Worklet module limit (${MAX_WORKLET_MODULES}) exceeded in ${label}.`);
        }
        if (activeWorkletLoads >= MAX_CONCURRENT_WORKLET_LOADS) {
          throw new _Error(`Too many concurrent worklet loads in ${label}.`);
        }
        loadedWorklets++;
        activeWorkletLoads++;
        let preludeUrl: string | null = null;
        let patchedUrl: string | null = null;
        try {
          const fetchOpts = _ObjectCreate(_workletFetchOpts) as RequestInit;
          if (options?.credentials !== undefined) {
            _ObjectDefineProperty(fetchOpts, "credentials", { value: options.credentials, enumerable: true });
          }
          const res = await _fetch(href, fetchOpts);
          const ok = _ResponseOkGet ? Boolean(_ReflectApply(_ResponseOkGet, res, [])) : res.ok;
          const status = _ResponseStatusGet ? _Number(_ReflectApply(_ResponseStatusGet, res, [])) : res.status;
          if (!ok) throw new _Error(`Worklet fetch failed (HTTP ${status}) in ${label}.`);
          const hdrs = _ResponseHeadersGet ? (_ReflectApply(_ResponseHeadersGet, res, []) as Headers) : res.headers;
          const clRaw = hdrs && _HeadersGet ? _ReflectApply(_HeadersGet, hdrs, ["content-length"]) : null;
          const declaredLen = clRaw != null ? _Number(clRaw) : NaN;
          if (_isFinite(declaredLen) && declaredLen > MAX_WORKLET_MODULE_BYTES) {
            throw new _Error(`Worklet module exceeds maximum size (${MAX_WORKLET_MODULE_BYTES} bytes) in ${label}.`);
          }
          const body = _ResponseBodyGet ? (_ReflectApply(_ResponseBodyGet, res, []) as ReadableStream<Uint8Array> | null) : res.body;
          const chunks = _ObjectCreate(null) as Record<number, BlobPart>;
          let chunkCount = 0;
          let totalBytes = 0;
          if (body && _ReadableStreamGetReader && _ReaderRead) {
            const reader = _ReflectApply(_ReadableStreamGetReader, body, []) as ReadableStreamDefaultReader<Uint8Array>;
            try {
              for (;;) {
                const step = (await _ReflectApply(_ReaderRead, reader, [])) as { done: boolean; value?: Uint8Array };
                if (step.done) break;
                const val = step.value;
                const len =
                  val && _u8ByteLengthGet ? _Number(_ReflectApply(_u8ByteLengthGet, val, [])) : (val?.byteLength ?? 0);
                totalBytes += len;
                if (totalBytes > MAX_WORKLET_MODULE_BYTES) {
                  try {
                    if (_ReaderCancel) await _ReflectApply(_ReaderCancel, reader, []);
                  } catch {
                    /* ignore */
                  }
                  throw new _Error(`Worklet module exceeds maximum size (${MAX_WORKLET_MODULE_BYTES} bytes) in ${label}.`);
                }
                if (val) chunks[chunkCount++] = val as unknown as BlobPart;
              }
            } finally {
              try {
                if (_ReaderReleaseLock) _ReflectApply(_ReaderReleaseLock, reader, []);
              } catch {
                /* ignore */
              }
            }
          } else if (_ResponseArrayBuffer) {
            const ab = (await _ReflectApply(_ResponseArrayBuffer, res, [])) as ArrayBuffer;
            const len = _abByteLengthGet ? _Number(_ReflectApply(_abByteLengthGet, ab, [])) : ab.byteLength;
            if (len > MAX_WORKLET_MODULE_BYTES) {
              throw new _Error(`Worklet module exceeds maximum size (${MAX_WORKLET_MODULE_BYTES} bytes) in ${label}.`);
            }
            chunks[chunkCount++] = ab;
          }
          const preludeParts = _ObjectCreate(null) as Record<number, BlobPart>;
          preludeParts[0] = WORKLET_LOCKDOWN_PRELUDE;
          const preludeBlob = new _Blob(safeBlobSequence(preludeParts, 1), _jsBlobOpts);
          preludeUrl = _createObjectURL(preludeBlob);
          const wrappedParts = _ObjectCreate(null) as Record<number, BlobPart>;
          wrappedParts[0] = `import ${_JSONStringify(preludeUrl)};\n`;
          for (let i = 0; i < chunkCount; i++) wrappedParts[i + 1] = chunks[i];
          const wrappedBlob = new _Blob(safeBlobSequence(wrappedParts, chunkCount + 1), _jsBlobOpts);
          patchedUrl = _createObjectURL(wrappedBlob);
          return await (options === undefined
            ? _ReflectApply(origAdd, this, [patchedUrl])
            : _ReflectApply(origAdd, this, [patchedUrl, options]));
        } finally {
          activeWorkletLoads--;
          if (patchedUrl) _revokeObjectURL(patchedUrl);
          if (preludeUrl) _revokeObjectURL(preludeUrl);
        }
      };

      const lockAdd = (target: object | undefined) => {
        if (!target) return;
        const d = _ObjectGetOwnPropertyDescriptor(target, "addModule");
        if (d && d.configurable === false) return;
        _ObjectDefineProperty(target, "addModule", {
          configurable: false,
          writable: false,
          enumerable: d?.enumerable ?? true,
          value: guardedAddModule,
        });
      };
      lockAdd(workletProto);
      lockAdd(audioWorkletProto);
    }
  }

  const origNodeTypeGet =
    typeof Node !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Node.prototype, "nodeType")?.get : undefined;
  const origElementLocalNameGet =
    typeof Element !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Element.prototype, "localName")?.get : undefined;
  const origElementQuerySelector =
    typeof Element !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Element.prototype, "querySelector")?.value : undefined;
  const origFragQuerySelector =
    typeof DocumentFragment !== "undefined"
      ? _ObjectGetOwnPropertyDescriptor(DocumentFragment.prototype, "querySelector")?.value
      : undefined;
  const origDocQuerySelector =
    typeof Document !== "undefined" ? _ObjectGetOwnPropertyDescriptor(Document.prototype, "querySelector")?.value : undefined;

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
          const lower = _ReflectApply(_StringToLowerCase, _String(value), []);
          if (lower === "document") {
            throw new _Error(`XMLHttpRequest document responses are disabled in ${label}.`);
          }
          _ReflectApply(origSet, this, [value]);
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

  if (typeof Element !== "undefined") {
    const elemProto = Element.prototype;
    disableHtmlSetter(elemProto, "innerHTML");
    disableHtmlSetter(elemProto, "outerHTML");
    disableMethod(elemProto, "insertAdjacentHTML", "insertAdjacentHTML");
    disableMethod(elemProto, "setHTMLUnsafe", "setHTMLUnsafe");
    disableMethod(elemProto, "setHTML", "setHTML");
  }
  if (typeof ShadowRoot !== "undefined") {
    disableHtmlSetter(ShadowRoot.prototype, "innerHTML");
    disableMethod(ShadowRoot.prototype, "setHTMLUnsafe", "ShadowRoot.setHTMLUnsafe");
    disableMethod(ShadowRoot.prototype, "setHTML", "ShadowRoot.setHTML");
  }
  if (typeof Document !== "undefined") {
    disableMethod(Document, "parseHTMLUnsafe", "Document.parseHTMLUnsafe");
    disableMethod(Document.prototype, "write", "document.write");
    disableMethod(Document.prototype, "writeln", "document.writeln");
    disableMethod(Document.prototype, "open", "document.open");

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
        if (isBlockedSandboxTag(local)) {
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

  const guardInsertion = (proto: object | undefined, method: string, checkAllArgs: boolean) => {
    if (!proto) return;
    const desc = _ObjectGetOwnPropertyDescriptor(proto, method);
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    const orig = desc.value as (...args: unknown[]) => unknown;
    _ObjectDefineProperty(proto, method, {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable ?? true,
      value(this: unknown) {
        if (checkAllArgs) {
          for (let i = 0; i < arguments.length; i++) {
            assertNoBlockedNode(arguments[i]);
          }
        } else if (arguments.length > 0) {
          assertNoBlockedNode(arguments[0]);
        }
        return _ReflectApply(orig, this, arguments);
      },
    });
  };

  if (typeof Node !== "undefined") {
    guardInsertion(Node.prototype, "appendChild", false);
    guardInsertion(Node.prototype, "insertBefore", false);
    guardInsertion(Node.prototype, "replaceChild", false);
  }
  if (typeof Element !== "undefined") {
    guardInsertion(Element.prototype, "append", true);
    guardInsertion(Element.prototype, "prepend", true);
    guardInsertion(Element.prototype, "after", true);
    guardInsertion(Element.prototype, "before", true);
    guardInsertion(Element.prototype, "replaceWith", true);
    guardInsertion(Element.prototype, "replaceChildren", true);
    guardInsertion(Element.prototype, "insertAdjacentElement", true);
  }
  if (typeof CharacterData !== "undefined") {
    guardInsertion(CharacterData.prototype, "after", true);
    guardInsertion(CharacterData.prototype, "before", true);
    guardInsertion(CharacterData.prototype, "replaceWith", true);
  }
  if (typeof DocumentType !== "undefined") {
    guardInsertion(DocumentType.prototype, "after", true);
    guardInsertion(DocumentType.prototype, "before", true);
    guardInsertion(DocumentType.prototype, "replaceWith", true);
  }
  if (typeof Range !== "undefined") {
    guardInsertion(Range.prototype, "insertNode", false);
  }
  if (typeof Document !== "undefined") {
    guardInsertion(Document.prototype, "append", true);
    guardInsertion(Document.prototype, "prepend", true);
    guardInsertion(Document.prototype, "replaceChildren", true);
  }
  if (typeof DocumentFragment !== "undefined") {
    guardInsertion(DocumentFragment.prototype, "append", true);
    guardInsertion(DocumentFragment.prototype, "prepend", true);
    guardInsertion(DocumentFragment.prototype, "replaceChildren", true);
  }
  if (activeServiceWorkerController) {
    throw new _Error(`Active ServiceWorker controls ${label}; refusing to run untrusted code.`);
  }
}
