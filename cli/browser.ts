/**
 * Headless Chromium host for the render page. Builds cli/render-page with
 * Vite when the build is missing or stale, serves it on 127.0.0.1, seeds
 * Math.random (main thread and AudioWorklets) for deterministic output, and
 * routes every external request through the sample cache.
 *
 * Two hosts share one interface: inside the OmniSynth app (the CLI running in
 * Electron's main process) the page lives in a hidden BrowserWindow on the
 * app's own Chromium (cli/electron-host.ts); everywhere else Playwright drives
 * its headless Chromium, installed into the user cache on first use.
 */
import { createServer, type Server } from "node:http";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserServer, Page } from "playwright-core";
import { createFetchMemoryBudget } from "../shared/net.ts";
import { WORKLET_LOCKDOWN_PRELUDE } from "../shared/frame-sandbox.ts";
import { cachedFetch, MAX_CACHE_STATS_ENTRIES, renderUrlPolicy, userHttpOrigins, userInternalOrigins, type CacheStats } from "./samples.ts";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE_SRC = join(ROOT, "cli", "render-page");
export const PAGE_OUT = join(ROOT, "dist-cli", "render-page");

/** The CLI is running inside Electron's main process (the app's bundled launcher). */
export function inElectronMain(): boolean {
  return Boolean(process.versions.electron) && (process as { type?: string }).type === "browser";
}

function newestMtime(path: string): number {
  if (!existsSync(path)) return 0;
  const st = statSync(path);
  if (!st.isDirectory()) return st.mtimeMs;
  let newest = st.mtimeMs;
  for (const entry of readdirSync(path)) newest = Math.max(newest, newestMtime(join(path, entry)));
  return newest;
}

let building: Promise<void> | null = null;
export function ensureRenderPage(log: (m: string) => void = () => {}): Promise<void> {
  const attempt = (building ??= (async () => {
    const built = join(PAGE_OUT, "index.html");
    // Installed builds (app bundle, Homebrew) ship the page prebuilt and no sources.
    if (existsSync(built) && !existsSync(PAGE_SRC)) return;
    if (!existsSync(PAGE_SRC)) throw new Error(`render page missing at ${PAGE_OUT}; reinstall omnisynth`);
    const sources = [PAGE_SRC, join(ROOT, "src", "engine"), join(ROOT, "shared"), join(ROOT, "package.json"), join(ROOT, "bun.lock"), join(ROOT, "vite.cli-render.config.ts")];
    const stale = !existsSync(built) || Math.max(...sources.map(newestMtime)) > statSync(built).mtimeMs;
    if (!stale) return;
    log("building headless render page (one time)…");
    const { build } = await import("vite");
    await build({ configFile: join(ROOT, "vite.cli-render.config.ts"), root: PAGE_SRC, logLevel: "error" });
  })());
  return attempt.finally(() => {
    if (building === attempt) building = null;
  });
}

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm" };

import { sanitizedChildEnv } from "./env.ts";

/** Strip API keys and tokens from the environment passed to untrusted-code Chromium child processes. */
export function sanitizedBrowserEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return sanitizedChildEnv(base);
}

/** Build the Content-Security-Policy for the headless render page (no ws:/wss:, no frames/objects, https + explicit --samples http origins only). */
export function renderPageCsp(allowHttpOrigins: string[] = []): string {
  const extraHttp = allowHttpOrigins.filter((o) => /^http:\/\/[^\s;,'"<>]+$/i.test(o)).join(" ");
  const net = ["'self'", "https:", ...(extraHttp ? [extraHttp] : []), "data:", "blob:"].join(" ");
  return `default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; connect-src ${net}; media-src ${net}; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
}

/**
 * Serve the built render page on 127.0.0.1. `headScript` is inlined as the
 * first script of index.html (hosts without an init-script API use it to seed
 * randomness before any page script runs).
 */
export function serve(headScript?: string, opts: { allowHttpOrigins?: string[] } = {}): Promise<{ server: Server; origin: string }> {
  let expectedHost = "";
  const csp = renderPageCsp(opts.allowHttpOrigins);
  const server = createServer((req, res) => {
    if (expectedHost && req.headers.host !== expectedHost) {
      res.statusCode = 403;
      res.end();
      return;
    }
    if (req.headers["service-worker"]) {
      res.statusCode = 403;
      res.end();
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      res.statusCode = 405;
      res.end();
      return;
    }
    let raw: string;
    try {
      raw = new URL(req.url ?? "/", "http://x").pathname;
    } catch {
      res.statusCode = 400;
      res.end();
      return;
    }
    let path: string;
    try {
      path = decodeURIComponent(raw);
    } catch {
      res.statusCode = 400;
      res.end();
      return;
    }
    const file = resolve(PAGE_OUT, "." + (path === "/" ? "/index.html" : path));
    if (!file.startsWith(PAGE_OUT + sep)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    let body: Buffer | string;
    let ext: string;
    try {
      const realRoot = realpathSync(PAGE_OUT);
      const realFile = realpathSync(file);
      if (!realFile.startsWith(realRoot + sep) || !statSync(realFile).isFile()) {
        res.statusCode = 404;
        res.end();
        return;
      }
      ext = extname(realFile);
      body = readFileSync(realFile);
    } catch {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader("Content-Type", Object.hasOwn(MIME, ext) ? MIME[ext] : "application/octet-stream");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", csp);
    if (headScript && ext === ".html") body = body.toString("utf8").replace(/<head>/i, () => `<head><script>${headScript}</script>`);
    if (req.method === "HEAD") res.end();
    else res.end(body);
  });
  server.headersTimeout = 15_000;
  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return fail(new Error("no server address"));
      expectedHost = `127.0.0.1:${address.port}`;
      ok({ server, origin: `http://${expectedHost}` });
    });
  });
}

/**
 * Seeded Math.random. Installed before any page script runs and prepended to
 * every AudioWorklet module (each OfflineAudioContext gets a fresh worklet
 * scope, so worklet randomness restarts from the seed per render).
 */
const PRNG = (seed: number) => `(()=>{let s=${seed >>> 0}||0x9e3779b9;const r=()=>{s=(s+0x6D2B79F5)|0;let t=Math.imul(s^(s>>>15),1|s);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};Math.random=r;if(!Object.prototype.hasOwnProperty.call(globalThis,"__omnisynthReseed")){Object.defineProperty(globalThis,"__omnisynthReseed",{value:(n)=>{s=(n>>>0)||0x9e3779b9;},writable:false,configurable:false,enumerable:false});}})();`;

export function initScript(seed: number): string {
  return `${PRNG(seed)}
(() => {
  const _objectCreate = Object.create;
  const _defineProperty = Object.defineProperty;
  const _getOwnProp = Object.getOwnPropertyDescriptor;
  const _getProtoOf = Object.getPrototypeOf;
  const _reflectApply = Reflect.apply;
  const _symIter = Symbol.iterator;
  const _String = String;
  const _Number = Number;
  const _isFinite = Number.isFinite;
  const _JSONStringify = JSON.stringify;
  const _toLower = String.prototype.toLowerCase;
  const _lastIndexOf = String.prototype.lastIndexOf;
  const _slice = String.prototype.slice;
  const _setHas = Set.prototype.has;
  const _URL = typeof URL === "function" ? URL : null;
  const _URLHrefGet = _URL ? _getOwnProp(_URL.prototype, "href")?.get : undefined;
  const _URLProtocolGet = _URL ? _getOwnProp(_URL.prototype, "protocol")?.get : undefined;
  const _URLOriginGet = _URL ? _getOwnProp(_URL.prototype, "origin")?.get : undefined;
  const _URLUsernameGet = _URL ? _getOwnProp(_URL.prototype, "username")?.get : undefined;
  const _URLPasswordGet = _URL ? _getOwnProp(_URL.prototype, "password")?.get : undefined;
  const _fetch = typeof fetch === "function" ? fetch.bind(globalThis) : null;
  const _Blob = typeof Blob === "function" ? Blob : null;
  const _createObjectURL = typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL.createObjectURL.bind(URL) : null;
  const _revokeObjectURL = typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function" ? URL.revokeObjectURL.bind(URL) : null;
  const _ResponseOkGet = typeof Response !== "undefined" ? _getOwnProp(Response.prototype, "ok")?.get : undefined;
  const _ResponseStatusGet = typeof Response !== "undefined" ? _getOwnProp(Response.prototype, "status")?.get : undefined;
  const _ResponseHeadersGet = typeof Response !== "undefined" ? _getOwnProp(Response.prototype, "headers")?.get : undefined;
  const _ResponseBodyGet = typeof Response !== "undefined" ? _getOwnProp(Response.prototype, "body")?.get : undefined;
  const _ResponseArrayBuffer = typeof Response !== "undefined" ? _getOwnProp(Response.prototype, "arrayBuffer")?.value : undefined;
  const _HeadersGet = typeof Headers !== "undefined" ? _getOwnProp(Headers.prototype, "get")?.value : undefined;
  const _ReadableStreamGetReader = typeof ReadableStream !== "undefined" ? _getOwnProp(ReadableStream.prototype, "getReader")?.value : undefined;
  const _ReaderRead = typeof ReadableStreamDefaultReader !== "undefined" ? _getOwnProp(ReadableStreamDefaultReader.prototype, "read")?.value : undefined;
  const _ReaderCancel = typeof ReadableStreamDefaultReader !== "undefined" ? _getOwnProp(ReadableStreamDefaultReader.prototype, "cancel")?.value : undefined;
  const _ReaderReleaseLock = typeof ReadableStreamDefaultReader !== "undefined" ? _getOwnProp(ReadableStreamDefaultReader.prototype, "releaseLock")?.value : undefined;
  const _abByteLengthGet = typeof ArrayBuffer !== "undefined" ? _getOwnProp(ArrayBuffer.prototype, "byteLength")?.get : undefined;
  const _u8ByteLengthGet = typeof Uint8Array !== "undefined" ? _getOwnProp(_getProtoOf(Uint8Array.prototype), "byteLength")?.get : undefined;
  const _jsBlobOpts = _defineProperty(_objectCreate(null), "type", { value: "text/javascript", enumerable: true, configurable: false, writable: false });
  const _workletFetchOpts = _defineProperty(_objectCreate(null), "redirect", { value: "error", enumerable: true, configurable: false, writable: false });
  const safeBlobSeq = (items, count) => {
    const seq = _objectCreate(null);
    seq[_symIter] = function () {
      let idx = 0;
      const iter = _objectCreate(null);
      iter.next = () => {
        const out = _objectCreate(null);
        if (idx < count) { out.value = items[idx++]; out.done = false; }
        else { out.value = undefined; out.done = true; }
        return out;
      };
      return iter;
    };
    return seq;
  };
  // Disable WebRTC, Worker, WebAssembly, WebCodecs, persistent storage, and picker constructors before untrusted scripts execute
  // so code cannot bypass --offline, CSP, OOM caps, or route()/protocol handlers via workers, codecs, storage, or child realms.
  for (const key of [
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
    "indexedDB",
    "caches",
    "localStorage",
    "sessionStorage",
    "BroadcastChannel",
    "Notification",
    "PaymentRequest",
  ]) {
    try {
      _defineProperty(globalThis, key, { value: undefined, writable: false, configurable: false, enumerable: false });
    } catch {
      const desc = _getOwnProp(globalThis, key);
      if (!desc || desc.configurable || desc.get || desc.value !== undefined) {
        throw new Error("Unable to disable " + key + " in render host");
      }
    }
  }
  if (typeof Navigator !== "undefined") {
    for (const prop of ["serviceWorker", "gpu", "storage", "locks", "clipboard", "mediaDevices", "bluetooth", "usb", "hid", "serial", "credentials"]) {
      const navDesc = _getOwnProp(Navigator.prototype, prop);
      if (navDesc && navDesc.configurable !== false) {
        _defineProperty(Navigator.prototype, prop, {
          configurable: false,
          enumerable: navDesc.enumerable !== undefined ? navDesc.enumerable : true,
          get() { return undefined; },
        });
      }
    }
    const beaconDesc = _getOwnProp(Navigator.prototype, "sendBeacon");
    if (beaconDesc && typeof beaconDesc.value === "function" && beaconDesc.configurable !== false) {
      _defineProperty(Navigator.prototype, "sendBeacon", {
        configurable: false,
        writable: false,
        enumerable: beaconDesc.enumerable !== undefined ? beaconDesc.enumerable : true,
        value() { return false; },
      });
    }
    const midiDesc = _getOwnProp(Navigator.prototype, "requestMIDIAccess");
    if (midiDesc && typeof midiDesc.value === "function" && midiDesc.configurable !== false) {
      _defineProperty(Navigator.prototype, "requestMIDIAccess", {
        configurable: false,
        writable: false,
        enumerable: midiDesc.enumerable !== undefined ? midiDesc.enumerable : true,
        value() { throw new Error("Web MIDI is disabled in the render host."); },
      });
    }
  }
  if (typeof ServiceWorkerContainer !== "undefined") {
    const regDesc = _getOwnProp(ServiceWorkerContainer.prototype, "register");
    if (regDesc && typeof regDesc.value === "function" && regDesc.configurable !== false) {
      _defineProperty(ServiceWorkerContainer.prototype, "register", {
        configurable: false,
        writable: false,
        enumerable: regDesc.enumerable !== undefined ? regDesc.enumerable : true,
        value() { throw new Error("ServiceWorker registration is disabled in the render host."); },
      });
    }
  }
  const lockWindowFn = (target, prop, ret) => {
    if (!target) return;
    const desc = _getOwnProp(target, prop);
    if (!desc || desc.configurable === false) return;
    _defineProperty(target, prop, {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable !== undefined ? desc.enumerable : true,
      value() { return ret; },
    });
  };
  for (const t of [globalThis, typeof Window !== "undefined" ? Window.prototype : undefined]) {
    lockWindowFn(t, "open", null);
    lockWindowFn(t, "alert", undefined);
    lockWindowFn(t, "confirm", false);
    lockWindowFn(t, "prompt", null);
    lockWindowFn(t, "print", undefined);
  }
  if (typeof Document !== "undefined") {
    const cookieDesc = _getOwnProp(Document.prototype, "cookie");
    if (cookieDesc && cookieDesc.configurable !== false) {
      _defineProperty(Document.prototype, "cookie", {
        configurable: false,
        enumerable: cookieDesc.enumerable !== undefined ? cookieDesc.enumerable : true,
        get() { return ""; },
        set() { throw new Error("Cookies are disabled in the render host."); },
      });
    }
  }
  const origNodeTypeGet = typeof Node !== "undefined" ? _getOwnProp(Node.prototype, "nodeType")?.get : undefined;
  const origElementLocalNameGet = typeof Element !== "undefined" ? _getOwnProp(Element.prototype, "localName")?.get : undefined;
  const origElementQuerySelector = typeof Element !== "undefined" ? _getOwnProp(Element.prototype, "querySelector")?.value : undefined;
  const origFragQuerySelector = typeof DocumentFragment !== "undefined" ? _getOwnProp(DocumentFragment.prototype, "querySelector")?.value : undefined;
  const origDocQuerySelector = typeof Document !== "undefined" ? _getOwnProp(Document.prototype, "querySelector")?.value : undefined;
  if (typeof XMLHttpRequest !== "undefined") {
    const xp = XMLHttpRequest.prototype;
    const rtDesc = _getOwnProp(xp, "responseType");
    if (rtDesc && rtDesc.get && rtDesc.set && rtDesc.configurable !== false) {
      const origGet = rtDesc.get;
      const origSet = rtDesc.set;
      _defineProperty(xp, "responseType", {
        configurable: false,
        enumerable: rtDesc.enumerable !== undefined ? rtDesc.enumerable : true,
        get() { return _reflectApply(origGet, this, []); },
        set(v) {
          if (_reflectApply(_toLower, _String(v), []) === "document") {
            throw new Error("XMLHttpRequest document responses are disabled in the render host.");
          }
          _reflectApply(origSet, this, [v]);
        },
      });
    }
    const xmlDesc = _getOwnProp(xp, "responseXML");
    if (xmlDesc && xmlDesc.configurable !== false) {
      _defineProperty(xp, "responseXML", {
        configurable: false,
        enumerable: xmlDesc.enumerable !== undefined ? xmlDesc.enumerable : true,
        get() { throw new Error("XMLHttpRequest.responseXML is disabled in the render host."); },
      });
    }
    const respDesc = _getOwnProp(xp, "response");
    if (respDesc && respDesc.get && respDesc.configurable !== false) {
      const origGet = respDesc.get;
      _defineProperty(xp, "response", {
        configurable: false,
        enumerable: respDesc.enumerable !== undefined ? respDesc.enumerable : true,
        get() {
          const val = _reflectApply(origGet, this, []);
          if (origNodeTypeGet && val && typeof val === "object") {
            let nt = 0;
            try { nt = _reflectApply(origNodeTypeGet, val, []); } catch { nt = 0; }
            if (nt === 9) throw new Error("XMLHttpRequest document responses are disabled in the render host.");
          }
          return val;
        },
      });
    }
  }
  // Block child-frame creation (about:blank iframes regain unpatched realms) and raw HTML injection APIs.
  const BLOCKED_TAGS = new Set(["iframe", "frame", "object", "embed", "portal", "fencedframe"]);
  const BLOCKED_SEL = "iframe,frame,object,embed,portal,fencedframe,IFRAME,FRAME,OBJECT,EMBED,PORTAL,FENCEDFRAME";
  const isBlockedTag = (name) => {
    const lower = _reflectApply(_toLower, name, []);
    const colon = _reflectApply(_lastIndexOf, lower, [":"]);
    const local = colon >= 0 ? _reflectApply(_slice, lower, [colon + 1]) : lower;
    return _reflectApply(_setHas, BLOCKED_TAGS, [local]);
  };
  const lockHtmlSetter = (proto, prop) => {
    if (!proto) return;
    const desc = _getOwnProp(proto, prop);
    if (!desc || !desc.get || desc.configurable === false) return;
    const origGet = desc.get;
    _defineProperty(proto, prop, {
      configurable: false,
      enumerable: desc.enumerable !== undefined ? desc.enumerable : true,
      get() { return _reflectApply(origGet, this, []); },
      set() { throw new Error("Setting " + prop + " is disabled in the render host."); },
    });
  };
  const lockDisabledMethod = (target, method, label) => {
    if (!target) return;
    const desc = _getOwnProp(target, method);
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    _defineProperty(target, method, {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable !== undefined ? desc.enumerable : true,
      value() { throw new Error(label + " is disabled in the render host."); },
    });
  };
  if (typeof Element !== "undefined") {
    lockHtmlSetter(Element.prototype, "innerHTML");
    lockHtmlSetter(Element.prototype, "outerHTML");
    lockDisabledMethod(Element.prototype, "insertAdjacentHTML", "insertAdjacentHTML");
    lockDisabledMethod(Element.prototype, "setHTMLUnsafe", "setHTMLUnsafe");
    lockDisabledMethod(Element.prototype, "setHTML", "setHTML");
  }
  if (typeof ShadowRoot !== "undefined") {
    lockHtmlSetter(ShadowRoot.prototype, "innerHTML");
    lockDisabledMethod(ShadowRoot.prototype, "setHTMLUnsafe", "ShadowRoot.setHTMLUnsafe");
    lockDisabledMethod(ShadowRoot.prototype, "setHTML", "ShadowRoot.setHTML");
  }
  if (typeof Document !== "undefined") {
    lockDisabledMethod(Document, "parseHTMLUnsafe", "Document.parseHTMLUnsafe");
    lockDisabledMethod(Document.prototype, "write", "document.write");
    lockDisabledMethod(Document.prototype, "writeln", "document.writeln");
    lockDisabledMethod(Document.prototype, "open", "document.open");
    const ceDesc = _getOwnProp(Document.prototype, "createElement");
    if (ceDesc && typeof ceDesc.value === "function" && ceDesc.configurable !== false) {
      const origCreateElement = ceDesc.value;
      _defineProperty(Document.prototype, "createElement", {
        configurable: false,
        writable: false,
        enumerable: true,
        value(tagName, options) {
          const tagStr = _String(tagName);
          if (isBlockedTag(tagStr)) throw new Error("Creating <" + tagStr + "> elements is disabled in the render host.");
          return options === undefined ? _reflectApply(origCreateElement, this, [tagStr]) : _reflectApply(origCreateElement, this, [tagStr, options]);
        },
      });
    }
    const ceNsDesc = _getOwnProp(Document.prototype, "createElementNS");
    if (ceNsDesc && typeof ceNsDesc.value === "function" && ceNsDesc.configurable !== false) {
      const origCreateElementNS = ceNsDesc.value;
      _defineProperty(Document.prototype, "createElementNS", {
        configurable: false,
        writable: false,
        enumerable: true,
        value(ns, qualifiedName, options) {
          const nsStr = ns == null ? null : _String(ns);
          const nameStr = _String(qualifiedName);
          if (isBlockedTag(nameStr)) throw new Error("Creating <" + nameStr + "> elements is disabled in the render host.");
          return options === undefined ? _reflectApply(origCreateElementNS, this, [nsStr, nameStr]) : _reflectApply(origCreateElementNS, this, [nsStr, nameStr, options]);
        },
      });
    }
  }
  if (typeof DOMImplementation !== "undefined") {
    const cdDesc = _getOwnProp(DOMImplementation.prototype, "createDocument");
    if (cdDesc && typeof cdDesc.value === "function" && cdDesc.configurable !== false) {
      const origCreateDoc = cdDesc.value;
      _defineProperty(DOMImplementation.prototype, "createDocument", {
        configurable: false,
        writable: false,
        enumerable: cdDesc.enumerable !== undefined ? cdDesc.enumerable : true,
        value(ns, qualifiedName, doctype) {
          const nsStr = ns == null ? null : _String(ns);
          const nameStr = qualifiedName == null ? null : _String(qualifiedName);
          if (nameStr && isBlockedTag(nameStr)) throw new Error("Creating <" + nameStr + "> elements is disabled in the render host.");
          return arguments.length >= 3 ? _reflectApply(origCreateDoc, this, [nsStr, nameStr, doctype]) : _reflectApply(origCreateDoc, this, [nsStr, nameStr]);
        },
      });
    }
  }
  if (typeof Range !== "undefined") {
    lockDisabledMethod(Range.prototype, "createContextualFragment", "Range.createContextualFragment");
  }
  const lockNullGetter = (proto, prop) => {
    if (!proto) return;
    const desc = _getOwnProp(proto, prop);
    if (!desc || desc.configurable === false) return;
    _defineProperty(proto, prop, { configurable: false, enumerable: desc.enumerable !== undefined ? desc.enumerable : true, get() { return null; } });
  };
  const lockNullMethod = (proto, method) => {
    if (!proto) return;
    const desc = _getOwnProp(proto, method);
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    _defineProperty(proto, method, { configurable: false, writable: false, enumerable: desc.enumerable !== undefined ? desc.enumerable : true, value() { return null; } });
  };
  for (const proto of [
    typeof HTMLIFrameElement !== "undefined" ? HTMLIFrameElement.prototype : undefined,
    typeof HTMLFrameElement !== "undefined" ? HTMLFrameElement.prototype : undefined,
    typeof HTMLObjectElement !== "undefined" ? HTMLObjectElement.prototype : undefined,
    typeof HTMLEmbedElement !== "undefined" ? HTMLEmbedElement.prototype : undefined,
  ]) {
    lockNullGetter(proto, "contentWindow");
    lockNullGetter(proto, "contentDocument");
    lockNullMethod(proto, "getSVGDocument");
  }
  const assertNoBlockedNode = (candidate) => {
    if (!origNodeTypeGet || !candidate || typeof candidate !== "object") return;
    let nt = 0;
    try { nt = _reflectApply(origNodeTypeGet, candidate, []); } catch { return; }
    if (nt === 1) {
      if (origElementLocalNameGet) {
        const local = _String(_reflectApply(origElementLocalNameGet, candidate, []));
        if (isBlockedTag(local)) throw new Error("Inserting <" + local + "> elements is disabled in the render host.");
      }
      if (typeof origElementQuerySelector === "function" && _reflectApply(origElementQuerySelector, candidate, [BLOCKED_SEL])) {
        throw new Error("Inserting embedded frame/object elements is disabled in the render host.");
      }
    } else if (nt === 11 && typeof origFragQuerySelector === "function" && _reflectApply(origFragQuerySelector, candidate, [BLOCKED_SEL])) {
      throw new Error("Inserting embedded frame/object elements is disabled in the render host.");
    } else if (nt === 9 && typeof origDocQuerySelector === "function" && _reflectApply(origDocQuerySelector, candidate, [BLOCKED_SEL])) {
      throw new Error("Inserting embedded frame/object elements is disabled in the render host.");
    }
  };
  const guardInsert = (proto, method, allArgs) => {
    if (!proto) return;
    const desc = _getOwnProp(proto, method);
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    const orig = desc.value;
    _defineProperty(proto, method, {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable !== undefined ? desc.enumerable : true,
      value() {
        if (allArgs) { for (let i = 0; i < arguments.length; i++) assertNoBlockedNode(arguments[i]); }
        else if (arguments.length > 0) assertNoBlockedNode(arguments[0]);
        return _reflectApply(orig, this, arguments);
      },
    });
  };
  if (typeof Node !== "undefined") {
    guardInsert(Node.prototype, "appendChild", false);
    guardInsert(Node.prototype, "insertBefore", false);
    guardInsert(Node.prototype, "replaceChild", false);
  }
  if (typeof Element !== "undefined") {
    for (const m of ["append", "prepend", "after", "before", "replaceWith", "replaceChildren", "insertAdjacentElement"]) guardInsert(Element.prototype, m, true);
  }
  if (typeof CharacterData !== "undefined") {
    for (const m of ["after", "before", "replaceWith"]) guardInsert(CharacterData.prototype, m, true);
  }
  if (typeof DocumentType !== "undefined") {
    for (const m of ["after", "before", "replaceWith"]) guardInsert(DocumentType.prototype, m, true);
  }
  if (typeof Range !== "undefined") {
    guardInsert(Range.prototype, "insertNode", false);
  }
  if (typeof Document !== "undefined") {
    for (const m of ["append", "prepend", "replaceChildren"]) guardInsert(Document.prototype, m, true);
  }
  if (typeof DocumentFragment !== "undefined") {
    for (const m of ["append", "prepend", "replaceChildren"]) guardInsert(DocumentFragment.prototype, m, true);
  }
  const workletProto = typeof Worklet !== "undefined" ? Worklet.prototype : undefined;
  const audioWorkletProto = typeof AudioWorklet !== "undefined" ? AudioWorklet.prototype : undefined;
  const primaryWorkletProto = workletProto || audioWorkletProto;
  if (!primaryWorkletProto || primaryWorkletProto.__omnisynthPatched) return;
  const addDesc = _getOwnProp(primaryWorkletProto, "addModule") || (audioWorkletProto ? _getOwnProp(audioWorkletProto, "addModule") : undefined);
  const add = addDesc && typeof addDesc.value === "function" ? addDesc.value : undefined;
  if (typeof add !== "function" || addDesc.configurable === false) return;
  const pageHref = typeof location !== "undefined" && typeof location.href === "string" ? location.href : "";
  const pageOrigin = typeof location !== "undefined" && typeof location.origin === "string" ? location.origin : "";
  const MAX_WORKLET_BYTES = 2 * 1024 * 1024;
  const MAX_WORKLET_MODULES = 256;
  const MAX_CONCURRENT_WORKLET_LOADS = 16;
  let loadedWorklets = 0;
  let activeWorkletLoads = 0;
  const guardedAddModule = async function (url, options) {
    const urlStr = _String(url);
    if (!_URL || !_fetch || !_Blob || !_createObjectURL || !_revokeObjectURL) {
      throw new Error("Worklet loading is unavailable in the render host.");
    }
    let parsed;
    try {
      parsed = pageHref ? new _URL(urlStr, pageHref) : new _URL(urlStr);
    } catch {
      throw new Error("Invalid worklet module URL in the render host.");
    }
    const p = _URLProtocolGet ? _String(_reflectApply(_URLProtocolGet, parsed, [])) : parsed.protocol;
    const uname = _URLUsernameGet ? _String(_reflectApply(_URLUsernameGet, parsed, [])) : parsed.username;
    const upass = _URLPasswordGet ? _String(_reflectApply(_URLPasswordGet, parsed, [])) : parsed.password;
    const uorig = _URLOriginGet ? _String(_reflectApply(_URLOriginGet, parsed, [])) : parsed.origin;
    const uhref = _URLHrefGet ? _String(_reflectApply(_URLHrefGet, parsed, [])) : parsed.href;
    const allowedScheme =
      p === "blob:" ||
      p === "data:" ||
      ((p === "http:" || p === "https:") && !uname && !upass && pageOrigin && pageOrigin !== "null" && uorig === pageOrigin);
    if (!allowedScheme) throw new Error("Worklet module origin/scheme is blocked in the render host.");
    if (loadedWorklets >= MAX_WORKLET_MODULES) throw new Error("Worklet module limit exceeded in the render host.");
    if (activeWorkletLoads >= MAX_CONCURRENT_WORKLET_LOADS) throw new Error("Too many concurrent worklet loads in the render host.");
    loadedWorklets++;
    activeWorkletLoads++;
    let preludeUrl = null;
    let patched = null;
    try {
      const res = await _fetch(uhref, _workletFetchOpts);
      const ok = _ResponseOkGet ? Boolean(_reflectApply(_ResponseOkGet, res, [])) : res.ok;
      const status = _ResponseStatusGet ? _Number(_reflectApply(_ResponseStatusGet, res, [])) : res.status;
      if (!ok) throw new Error("HTTP " + status);
      const hdrs = _ResponseHeadersGet ? _reflectApply(_ResponseHeadersGet, res, []) : res.headers;
      const clRaw = hdrs && _HeadersGet ? _reflectApply(_HeadersGet, hdrs, ["content-length"]) : null;
      const declaredLen = clRaw != null ? _Number(clRaw) : NaN;
      if (_isFinite(declaredLen) && declaredLen > MAX_WORKLET_BYTES) throw new Error("Worklet module exceeds maximum size.");
      const body = _ResponseBodyGet ? _reflectApply(_ResponseBodyGet, res, []) : res.body;
      const chunks = _objectCreate(null);
      let chunkCount = 0;
      let totalBytes = 0;
      if (body && _ReadableStreamGetReader && _ReaderRead) {
        const reader = _reflectApply(_ReadableStreamGetReader, body, []);
        try {
          for (;;) {
            const step = await _reflectApply(_ReaderRead, reader, []);
            if (step.done) break;
            const val = step.value;
            const len = val && _u8ByteLengthGet ? _Number(_reflectApply(_u8ByteLengthGet, val, [])) : (val ? val.byteLength : 0);
            totalBytes += len;
            if (totalBytes > MAX_WORKLET_BYTES) {
              try { if (_ReaderCancel) await _reflectApply(_ReaderCancel, reader, []); } catch {}
              throw new Error("Worklet module exceeds maximum size.");
            }
            if (val) chunks[chunkCount++] = val;
          }
        } finally {
          try { if (_ReaderReleaseLock) _reflectApply(_ReaderReleaseLock, reader, []); } catch {}
        }
      } else if (_ResponseArrayBuffer) {
        const ab = await _reflectApply(_ResponseArrayBuffer, res, []);
        const len = _abByteLengthGet ? _Number(_reflectApply(_abByteLengthGet, ab, [])) : ab.byteLength;
        if (len > MAX_WORKLET_BYTES) throw new Error("Worklet module exceeds maximum size.");
        chunks[chunkCount++] = ab;
      }
      const prelude = ${JSON.stringify(`${PRNG(seed)}\n${WORKLET_LOCKDOWN_PRELUDE}`)};
      const preludeParts = _objectCreate(null);
      preludeParts[0] = prelude;
      preludeUrl = _createObjectURL(new _Blob(safeBlobSeq(preludeParts, 1), _jsBlobOpts));
      const parts = _objectCreate(null);
      parts[0] = "import " + _JSONStringify(preludeUrl) + ";\\n";
      for (let i = 0; i < chunkCount; i++) parts[i + 1] = chunks[i];
      patched = _createObjectURL(new _Blob(safeBlobSeq(parts, chunkCount + 1), _jsBlobOpts));
      return await (options === undefined ? _reflectApply(add, this, [patched]) : _reflectApply(add, this, [patched, options]));
    } finally {
      activeWorkletLoads--;
      if (patched) _revokeObjectURL(patched);
      if (preludeUrl) _revokeObjectURL(preludeUrl);
    }
  };
  const lockAdd = (target) => {
    if (!target) return;
    const d = _getOwnProp(target, "addModule");
    if (d && d.configurable === false) return;
    _defineProperty(target, "addModule", { configurable: false, writable: false, enumerable: d && d.enumerable !== undefined ? d.enumerable : true, value: guardedAddModule });
  };
  lockAdd(workletProto);
  lockAdd(audioWorkletProto);
  _defineProperty(primaryWorkletProto, "__omnisynthPatched", { value: true, writable: false, configurable: false, enumerable: false });
})();`;
}

/** The slice of a page the render code uses: evaluate a function with one JSON argument. */
export type RenderPage = Pick<Page, "evaluate">;

export interface RenderHost {
  page: RenderPage;
  stats: CacheStats;
  /**
   * Replace the page with a fresh one. Superdough keeps module state (noise
   * buffers, node pools, reverb buses) that would make a second render in the
   * same page draw different random numbers, so every render starts fresh.
   */
  fresh(): Promise<RenderPage>;
  /** Replace a page whose work timed out with a fresh one. */
  recover(): Promise<void>;
  close(): Promise<void>;
}

export interface HostOptions {
  seed?: number;
  offline?: boolean;
  log?: (message: string) => void;
  /** Gate for external asset URLs (see samples.ts urlPolicy/renderUrlPolicy): a reason blocks the request. */
  allowUrl?: (url: string) => string | null;
  /** Sample sources explicitly passed by the user via --samples/--bank (trusted for CSP and LAN opt-in). */
  userSources?: string[];
}

function chromiumPath(): string | undefined {
  return process.env.OMNISYNTH_CHROMIUM || undefined;
}

const PLAYWRIGHT_BROWSER = "chromium-headless-shell";

function playwrightPackageDir(): string | null {
  try {
    return dirname(createRequire(import.meta.url).resolve("playwright-core/package.json"));
  } catch {
    return null;
  }
}

/** Where Playwright keeps (or would keep) the headless Chromium this CLI launches. */
export function playwrightChromium(): { version: string | null; revision: string | null; dir: string | null; installed: boolean } {
  const pkg = playwrightPackageDir();
  if (!pkg) return { version: null, revision: null, dir: null, installed: false };
  const version = (JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")) as { version: string }).version;
  const browsers = (JSON.parse(readFileSync(join(pkg, "browsers.json"), "utf8")) as { browsers: Array<{ name: string; revision: string }> }).browsers;
  const revision = browsers.find((b) => b.name === PLAYWRIGHT_BROWSER)?.revision ?? null;
  const env = process.env.PLAYWRIGHT_BROWSERS_PATH;
  const base = env && env !== "0" ? env : process.platform === "darwin" ? join(homedir(), "Library", "Caches", "ms-playwright") : process.platform === "win32" ? join(process.env.LOCALAPPDATA ?? homedir(), "ms-playwright") : join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "ms-playwright");
  const dir = revision ? join(env === "0" ? join(pkg, ".local-browsers") : base, `${PLAYWRIGHT_BROWSER.replaceAll("-", "_")}-${revision}`) : null;
  return { version, revision, dir, installed: Boolean(dir && existsSync(join(dir, "INSTALLATION_COMPLETE"))) };
}

/** True only for credential-free navigations targeting the local render page itself. */
export function isAllowedRenderNavUrl(rawUrl: string, origin: string): boolean {
  const u = URL.parse(rawUrl);
  if (!u || u.username || u.password || u.origin !== origin) return false;
  return u.pathname === "/index.html" || u.pathname === "/";
}

/**
 * Decide how the Playwright render host routes a request:
 * - `"continue"`: local render-page asset or non-navigation data:/blob: resource
 * - `"fetch"`: external public/allowed HTTP(S) GET asset routed through the sample cache
 * - `"abort"`: blocked navigation (data:/blob:/external), popup, credentialed URL, or non-GET request
 */
export function classifyRenderRoute(
  url: string,
  method: string,
  origin: string,
  isNavigation: boolean,
): "continue" | "fetch" | "abort" {
  const parsed = URL.parse(url);
  if (!parsed || parsed.username || parsed.password) return "abort";
  const upperMethod = method.toUpperCase();
  if (isNavigation) {
    return upperMethod === "GET" && isAllowedRenderNavUrl(url, origin) ? "continue" : "abort";
  }
  if (parsed.protocol === "data:" || parsed.protocol === "blob:") return "continue";
  if (parsed.origin === origin) {
    return upperMethod === "GET" || upperMethod === "HEAD" ? "continue" : "abort";
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || upperMethod !== "GET") return "abort";
  return "fetch";
}

/** Download Playwright's headless Chromium into the user cache (`omnisynth setup`). */
export function installPlaywrightChromium(log: (m: string) => void = (m) => process.stderr.write(m + "\n")): void {
  const pkg = playwrightPackageDir();
  if (!pkg) throw new Error("playwright-core is not installed next to the CLI; reinstall omnisynth");
  log(`downloading headless Chromium (~90 MB, one time) into the Playwright cache…`);
  const env = sanitizedBrowserEnv();
  if (inElectronMain()) env.ELECTRON_RUN_AS_NODE = "1";
  const r = spawnSync(process.execPath, [join(pkg, "cli.js"), "install", PLAYWRIGHT_BROWSER], {
    stdio: ["ignore", "inherit", "inherit"],
    env,
  });
  if (r.status !== 0) throw new Error(`Chromium download failed (exit ${r.status ?? r.signal}); retry with: omnisynth setup`);
}

/** Open a render host on the best renderer available to this runtime. */
export async function openRenderHost(opts: HostOptions = {}): Promise<RenderHost> {
  if (inElectronMain() && !process.env.OMNISYNTH_CHROMIUM) {
    const { openElectronRenderHost } = await import("./electron-host.ts");
    return openElectronRenderHost(opts);
  }
  return openPlaywrightRenderHost(opts);
}

export async function openPlaywrightRenderHost(opts: HostOptions = {}): Promise<RenderHost> {
  const log = opts.log ?? (() => {});
  await ensureRenderPage(log);
  let chromium: typeof import("playwright-core").chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    throw new Error("playwright-core is not installed; run `bun install` (source checkout) or reinstall omnisynth");
  }
  // First use of an installed CLI: fetch Chromium instead of failing (unless told not to).
  if (!chromiumPath() && !playwrightChromium().installed && !opts.offline && process.env.OMNISYNTH_NO_BROWSER_DOWNLOAD !== "1") {
    installPlaywrightChromium();
  }
  const userSources = opts.userSources ?? [];
  const allowUrl = opts.allowUrl ?? renderUrlPolicy(userSources);
  const internalOrigins = userInternalOrigins(userSources);
  const { server, origin } = await serve(undefined, { allowHttpOrigins: userHttpOrigins(userSources) });
  let browser: Browser | undefined;
  let chromiumServer: BrowserServer | undefined;
  try {
    // launchServer keeps a handle on the Chromium process so a hung close can be killed.
    chromiumServer = await chromium.launchServer({
      headless: true,
      executablePath: chromiumPath(),
      env: sanitizedBrowserEnv(),
      args: [
        "--autoplay-policy=no-user-gesture-required",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      ],
    });
    browser = await chromium.connect(chromiumServer.wsEndpoint());
  } catch (error) {
    chromiumServer?.process().kill("SIGKILL");
    server.close();
    throw new Error(`could not launch headless Chromium (${(error as Error).message.split("\n")[0]}). Install it with: omnisynth setup, or set OMNISYNTH_CHROMIUM to a Chrome/Chromium binary.`);
  }
  const hostAbort = new AbortController();
  try {
    const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: "block" });
    const fetchBudget = createFetchMemoryBudget();
    const stats: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    const recordFailure = (msg: string) => {
      if (stats.failures.length < MAX_CACHE_STATS_ENTRIES) stats.failures.push(msg);
    };
    await context.addInitScript({ content: initScript(opts.seed ?? 0) });
    // Defense in depth beside the render page's CSP: block WebSockets so untrusted code cannot bypass route() or --offline.
    await context.routeWebSocket("**/*", (ws) => {
      recordFailure(`${ws.url()} (blocked: WebSockets are not allowed in the render host)`);
      log(`websocket blocked: ${ws.url()}`);
      void ws.close({ code: 1008, reason: "WebSockets are blocked in the render host" });
    });
    await context.route("**/*", async (route) => {
      const req = route.request();
      const url = req.url();
      const action = classifyRenderRoute(url, req.method(), origin, req.isNavigationRequest());
      if (action === "continue") return route.continue();
      if (action === "abort") return route.abort();
      const blocked = allowUrl(url);
      if (blocked) {
        recordFailure(`${url} (blocked: ${blocked})`);
        log(`asset blocked: ${url} (${blocked})`);
        return route.abort("blockedbyclient");
      }
      try {
        const allowInternal = internalOrigins.has(URL.parse(url)?.origin.toLowerCase() ?? "");
        const entry = await cachedFetch(url, Boolean(opts.offline), stats, {
          allowInternal,
          budget: fetchBudget,
          signal: hostAbort.signal,
        });
        try {
          await route.fulfill({
            status: entry.status,
            contentType: entry.contentType,
            body: entry.body,
            headers: { "Access-Control-Allow-Origin": origin, "X-Content-Type-Options": "nosniff" },
          });
        } finally {
          entry.release?.();
        }
      } catch (error) {
        log(`asset unavailable: ${(error as Error).message}`);
        await route.abort("internetdisconnected");
      }
    });
    const openPage = async () => {
      const page = await context.newPage();
      page.on("dialog", (dialog) => void dialog.dismiss().catch(() => {}));
      page.on("popup", (popup) => void popup.close().catch(() => {}));
      page.on("download", (download) => {
        recordFailure(`${download.url()} (blocked: downloads are not allowed in the render host)`);
        log(`download blocked: ${download.suggestedFilename()}`);
        void download.cancel().catch(() => {});
      });
      page.on("pageerror", (error) => log(`page error: ${error.message}`));
      await page.goto(`${origin}/index.html`);
      await page.waitForFunction(() => document.title === "omnisynth-render-ready", undefined, { timeout: 30000 });
      await page.evaluate(() => window.omnisynthRender.init());
      return page;
    };
    let used = false;
    const shutdown = async () => {
      hostAbort.abort();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = await Promise.race([
        Promise.all([browser?.close().catch(() => {}), chromiumServer?.close().catch(() => {})]).then(() => false),
        new Promise<boolean>((r) => {
          timer = setTimeout(() => r(true), 5000);
        }),
      ]);
      clearTimeout(timer);
      if (timedOut) chromiumServer?.process().kill("SIGKILL");
      server.closeAllConnections();
      server.close();
    };
    let current: Page = await openPage();
    const host: RenderHost = {
      page: current,
      stats,
      async fresh() {
        if (used) {
          const old = current;
          host.page = current = await openPage();
          await old.close().catch(() => {});
        }
        used = true;
        return host.page;
      },
      async recover() {
        // Abandon a page whose evaluation timed out: it may still be rendering.
        const old = current;
        host.page = current = await openPage();
        used = false;
        await old.close({ runBeforeUnload: false }).catch(() => {});
      },
      close: shutdown,
    };
    return host;
  } catch (error) {
    hostAbort.abort();
    await browser?.close().catch(() => {});
    chromiumServer?.process().kill("SIGKILL");
    server.close();
    throw error;
  }
}

const MAX_FETCH_FRAMES = Math.floor((1.5 * 1024 ** 3) / (2 * 4));

/** Pull a rendered result out of the page as Float32 channels (chunked base64), validating untrusted page output. */
export async function fetchChannels(page: RenderPage, id: string, frames: number): Promise<Float32Array[]> {
  if (typeof frames !== "number" || !Number.isInteger(frames) || frames < 0 || frames > MAX_FETCH_FRAMES) {
    throw new Error(`render page returned invalid frame count: ${String(frames)}`);
  }
  const channels: Float32Array[] = [];
  const chunkFrames = 1 << 20;
  for (let c = 0; c < 2; c++) {
    const out = new Float32Array(frames);
    for (let start = 0; start < frames; start += chunkFrames) {
      const length = Math.min(chunkFrames, frames - start);
      const b64 = await page.evaluate(([i, ch, s, l]) => window.omnisynthRender.chunk(i as string, ch as number, s as number, l as number), [id, c, start, length] as const);
      if (typeof b64 !== "string") throw new Error("render page returned non-string audio chunk");
      const maxB64Len = Math.ceil((length * 4) / 3) * 4 + 4;
      if (b64.length > maxB64Len) throw new Error(`render page audio chunk exceeds expected size (${b64.length} > ${maxB64Len})`);
      const bytes = new Uint8Array(Buffer.from(b64, "base64"));
      if (bytes.byteLength !== length * 4) {
        throw new Error(`render page audio chunk byte length mismatch (got ${bytes.byteLength}, expected ${length * 4})`);
      }
      out.set(new Float32Array(bytes.buffer, bytes.byteOffset, length), start);
    }
    channels.push(out);
  }
  return channels;
}
