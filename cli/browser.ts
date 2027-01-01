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
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserServer, Page } from "playwright-core";
import {
  createFetchMemoryBudget,
  DEFAULT_SESSION_MAX_BYTES,
  DEFAULT_SESSION_MAX_NEGATIVE_WRITES,
  DEFAULT_SESSION_MAX_REQUESTS,
} from "../shared/net.ts";
import { BLOCKED_NAVIGATOR_GETTERS, DEFAULT_BLOCKED_GLOBALS } from "../shared/frame-sandbox.ts";
import {
  createWorkletModuleAnalyzer,
  installWorkletAddModuleGuard,
  WORKLET_LOCKDOWN_PRELUDE,
} from "../shared/worklet-guard.ts";
import { sanitizeCliText } from "../shared/sanitize.ts";
import { resolveAbsoluteEnvDir, resolveTrustedHomeDir } from "../shared/ditto-cli-login.ts";
import { clampFiniteSample } from "./dsp.ts";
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
    const sources = [PAGE_SRC, join(ROOT, "src", "engine"), join(ROOT, "src", "library"), join(ROOT, "shared"), join(ROOT, "package.json"), join(ROOT, "bun.lock"), join(ROOT, "vite.cli-render.config.ts")];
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

import { resolvePlaywrightBrowsersPath, resolveSafeChromiumPath, sanitizedChildEnv } from "./env.ts";

const BROWSER_PROXY_ENV_RE = /^(?:HTTP|HTTPS|ALL|NO|FTP|SOCKS)_PROXY$/i;

/** Strip API keys, tokens, and ambient proxy vars from the environment passed to untrusted-code Chromium child processes. */
export function sanitizedBrowserEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const clean = sanitizedChildEnv(base);
  for (const key of Object.keys(clean)) {
    if (BROWSER_PROXY_ENV_RE.test(key)) delete clean[key];
  }
  return clean;
}

/** Build the Content-Security-Policy for the headless render page (no ws:/wss:, no frames/objects, https + explicit --samples http origins only). */
export function renderPageCsp(allowHttpOrigins: string[] = [], opts: { scriptNonce?: string } = {}): string {
  const extraHttp = allowHttpOrigins.filter((o) => /^http:\/\/[^\s;,'"<>]+$/i.test(o)).join(" ");
  const net = ["'self'", "https:", ...(extraHttp ? [extraHttp] : []), "data:", "blob:"].join(" ");
  const nonceToken =
    opts.scriptNonce && /^[A-Za-z0-9+/=_-]{16,128}$/.test(opts.scriptNonce) ? `'nonce-${opts.scriptNonce}'` : "";
  const scriptSrc = ["'self'", ...(nonceToken ? [nonceToken] : []), "'unsafe-eval'", "blob:"].join(" ");
  return `default-src 'none'; script-src ${scriptSrc}; worker-src blob:; connect-src ${net}; media-src 'none'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
}

/**
 * Serve the built render page on 127.0.0.1. `headScript` is inlined as the
 * first script of index.html using a per-server CSP nonce (hosts without an
 * init-script API use it to seed randomness before any page script runs).
 */
export function serve(headScript?: string, opts: { allowHttpOrigins?: string[] } = {}): Promise<{ server: Server; origin: string }> {
  let expectedHost = "";
  const scriptNonce = headScript ? randomBytes(16).toString("base64") : undefined;
  const csp = renderPageCsp(opts.allowHttpOrigins, scriptNonce ? { scriptNonce } : {});
  const server = createServer((req, res) => {
    if (!expectedHost || req.headers.host !== expectedHost) {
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
    if (headScript && scriptNonce && ext === ".html") {
      body = body.toString("utf8").replace(/<head>/i, () => `<head><script nonce="${scriptNonce}">${headScript}</script>`);
    }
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
const PRNG = (seed: number, exposeClaim = false) =>
  `(()=>{let s=${seed >>> 0}||0x9e3779b9;const r=Object.freeze(()=>{s=(s+0x6D2B79F5)|0;let t=Math.imul(s^(s>>>15),1|s);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;});Math.random=r;${
    exposeClaim
      ? `if(!Object.prototype.hasOwnProperty.call(globalThis,"__omnisynthClaimReseed")){let claimed=false;const reseed=Object.freeze((n)=>{s=(n>>>0)||0x9e3779b9;});const claim=Object.freeze(()=>{if(claimed)return null;claimed=true;try{Reflect.deleteProperty(globalThis,"__omnisynthClaimReseed");}catch{}return reseed;});Object.defineProperty(globalThis,"__omnisynthClaimReseed",{value:claim,writable:false,configurable:true,enumerable:false});}`
      : ""
  }})();`;

export function initScript(seed: number): string {
  return `${PRNG(seed, true)}
(() => {
  const _defineProperty = Object.defineProperty;
  const _getOwnProp = Object.getOwnPropertyDescriptor;
  const _getOwnPropNames = Object.getOwnPropertyNames;
  const _getProtoOf = Object.getPrototypeOf;
  const _reflectApply = Reflect.apply;
  const _Number = Number;
  const _String = String;
  const _toLower = String.prototype.toLowerCase;
  const _trim = String.prototype.trim;
  const _lastIndexOf = String.prototype.lastIndexOf;
  const _indexOf = String.prototype.indexOf;
  const _slice = String.prototype.slice;
  const _charCodeAt = String.prototype.charCodeAt;
  const _reTest = RegExp.prototype.test;
  const _setHas = Set.prototype.has;
  const HTML_INJECTION_RE = /^(?:parse|set|append|prepend|before|after|replaceWith|insertAdjacent|stream).*HTML(?:Unsafe)?$/;
  const _reflectOwnKeys = Reflect.ownKeys;
  const _isExtensible = Object.isExtensible;
  const _preventExtensions = Object.preventExtensions;
  const _sealBlockedFn = (fn) => {
    if (typeof fn !== "function") return;
    const fKeys = _reflectOwnKeys(fn);
    for (let fi = 0; fi < fKeys.length; fi++) {
      const fk = fKeys[fi];
      const fd = _getOwnProp(fn, fk);
      if (!fd || fd.configurable === false) continue;
      try {
        if ("get" in fd || "set" in fd) {
          _defineProperty(fn, fk, { configurable: false, enumerable: fd.enumerable !== undefined ? fd.enumerable : false, get: fd.get, set: fd.set });
        } else {
          _defineProperty(fn, fk, { configurable: false, writable: false, enumerable: fd.enumerable !== undefined ? fd.enumerable : false, value: fd.value });
        }
      } catch {}
    }
    const fpDesc = _getOwnProp(fn, "prototype");
    if (fpDesc && "value" in fpDesc && fpDesc.value && typeof fpDesc.value === "object") {
      try {
        if (_isExtensible(fpDesc.value)) _preventExtensions(fpDesc.value);
      } catch {}
    }
    try {
      if (_isExtensible(fn)) _preventExtensions(fn);
    } catch {}
  };
  const _sealBlockedProto = (proto, scrubConstructor = true) => {
    if (!proto || typeof proto !== "object") return;
    if (scrubConstructor) {
      const ctorDesc = _getOwnProp(proto, "constructor");
      if (!ctorDesc || ctorDesc.configurable !== false) {
        try {
          _defineProperty(proto, "constructor", {
            value: undefined,
            writable: false,
            configurable: false,
            enumerable: false,
          });
        } catch {}
      }
    }
    const keys = _reflectOwnKeys(proto);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const d = _getOwnProp(proto, k);
      if (!d) continue;
      _sealBlockedFn(d.value);
      _sealBlockedFn(d.get);
      _sealBlockedFn(d.set);
      if (d.configurable === false) continue;
      try {
        if ("get" in d || "set" in d) {
          _defineProperty(proto, k, { configurable: false, enumerable: d.enumerable !== undefined ? d.enumerable : false, get: d.get, set: d.set });
        } else {
          _defineProperty(proto, k, { configurable: false, writable: false, enumerable: d.enumerable !== undefined ? d.enumerable : false, value: d.value });
        }
      } catch {}
    }
    try {
      if (_isExtensible(proto)) _preventExtensions(proto);
    } catch {}
  };
  // Disable and seal FontFace, RemotePlayback, DataTransferItem, TrustedTypePolicyFactory,
  // SharedStorage, IdleDetector, and Generic Sensor prototypes BEFORE deleting their globals so
  // CSS @font-face / existing instances cannot resurrect constructors, run ungated Promises, or leak state.
  if (typeof FontFace !== "undefined" && FontFace.prototype) {
    const ffLoadDesc = _getOwnProp(FontFace.prototype, "load");
    if (ffLoadDesc && ffLoadDesc.configurable !== false) {
      try {
        _defineProperty(FontFace.prototype, "load", {
          configurable: false,
          writable: false,
          enumerable: ffLoadDesc.enumerable !== undefined ? ffLoadDesc.enumerable : true,
          value() { throw new Error("FontFace.load is disabled in the render host."); },
        });
      } catch {}
    }
    const ffLoadedDesc = _getOwnProp(FontFace.prototype, "loaded");
    if (ffLoadedDesc && ffLoadedDesc.configurable !== false) {
      try {
        _defineProperty(FontFace.prototype, "loaded", {
          configurable: false,
          enumerable: ffLoadedDesc.enumerable !== undefined ? ffLoadedDesc.enumerable : true,
          get() { throw new Error("FontFace.loaded is disabled in the render host."); },
        });
      } catch {}
    }
    _sealBlockedProto(FontFace.prototype);
  }
  if (typeof DataTransferItem !== "undefined" && DataTransferItem.prototype) {
    const gasDesc = _getOwnProp(DataTransferItem.prototype, "getAsString");
    if (gasDesc && gasDesc.configurable !== false) {
      try {
        _defineProperty(DataTransferItem.prototype, "getAsString", {
          configurable: false,
          writable: false,
          enumerable: gasDesc.enumerable !== undefined ? gasDesc.enumerable : true,
          value() { throw new Error("DataTransferItem.getAsString is disabled in the render host."); },
        });
      } catch {}
    }
    _sealBlockedProto(DataTransferItem.prototype);
  }
  if (typeof TrustedTypePolicyFactory !== "undefined" && TrustedTypePolicyFactory.prototype) {
    const cpDesc = _getOwnProp(TrustedTypePolicyFactory.prototype, "createPolicy");
    if (cpDesc && cpDesc.configurable !== false) {
      try {
        _defineProperty(TrustedTypePolicyFactory.prototype, "createPolicy", {
          configurable: false,
          writable: false,
          enumerable: cpDesc.enumerable !== undefined ? cpDesc.enumerable : true,
          value() { throw new Error("TrustedTypePolicyFactory.createPolicy is disabled in the render host."); },
        });
      } catch {}
    }
    _sealBlockedProto(TrustedTypePolicyFactory.prototype);
  }
  if (typeof RemotePlayback !== "undefined" && RemotePlayback.prototype) {
    for (const rpMethod of ["watchAvailability", "cancelWatchAvailability", "prompt"]) {
      const rpDesc = _getOwnProp(RemotePlayback.prototype, rpMethod);
      if (rpDesc && typeof rpDesc.value === "function" && rpDesc.configurable !== false) {
        try {
          _defineProperty(RemotePlayback.prototype, rpMethod, {
            configurable: false,
            writable: false,
            enumerable: rpDesc.enumerable !== undefined ? rpDesc.enumerable : true,
            value() { throw new Error("RemotePlayback." + rpMethod + " is disabled in the render host."); },
          });
        } catch {}
      }
    }
    _sealBlockedProto(RemotePlayback.prototype);
  }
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
  ]) {
    const blockedCtor = globalThis[blockedCtorName];
    const blockedProto = typeof blockedCtor === "function" ? blockedCtor.prototype : null;
    if (blockedProto && typeof blockedProto === "object") {
      const pKeys = _reflectOwnKeys(blockedProto);
      for (let pi = 0; pi < pKeys.length; pi++) {
        const pk = pKeys[pi];
        if (typeof pk !== "string" || pk === "constructor") continue;
        const pd = _getOwnProp(blockedProto, pk);
        if (!pd || pd.configurable === false || typeof pd.value !== "function") continue;
        try {
          _defineProperty(blockedProto, pk, {
            configurable: false,
            writable: false,
            enumerable: pd.enumerable !== undefined ? pd.enumerable : true,
            value() { throw new Error(blockedCtorName + "." + pk + " is disabled in the render host."); },
          });
        } catch {}
      }
      _sealBlockedProto(blockedProto);
    }
    if (typeof blockedCtor === "function") {
      const staticKeys = _reflectOwnKeys(blockedCtor);
      for (let si = 0; si < staticKeys.length; si++) {
        const sk = staticKeys[si];
        if (typeof sk !== "string" || sk === "prototype" || sk === "name" || sk === "length") continue;
        const sd = _getOwnProp(blockedCtor, sk);
        if (!sd || sd.configurable === false || typeof sd.value !== "function") continue;
        try {
          _defineProperty(blockedCtor, sk, {
            configurable: false,
            writable: false,
            enumerable: sd.enumerable !== undefined ? sd.enumerable : true,
            value() { throw new Error(blockedCtorName + "." + sk + " is disabled in the render host."); },
          });
        } catch {}
      }
      _sealBlockedProto(blockedCtor);
    }
  }
  // Seal Highlight.prototype and Highlight Iterator prototype BEFORE deleting globalThis.Highlight.
  try {
    if (typeof Highlight === "function") {
      _sealBlockedProto(Highlight.prototype);
      const hlIter = new Highlight().entries?.();
      const hlIterProto = hlIter && typeof hlIter === "object" ? Object.getPrototypeOf(hlIter) : null;
      if (hlIterProto && hlIterProto !== Object.prototype) {
        _sealBlockedProto(hlIterProto);
      }
    }
  } catch {}
  // Disable AnimationTimeline.prototype.play and seal DocumentTimeline / AnimationTimeline /
  // ScrollTimeline / ViewTimeline prototypes for early-boot parity with shared/frame-sandbox.ts.
  try {
    if (typeof AnimationTimeline === "function" && AnimationTimeline.prototype) {
      const atPlayDesc = _getOwnProp(AnimationTimeline.prototype, "play");
      if (atPlayDesc && atPlayDesc.configurable !== false) {
        try {
          _defineProperty(AnimationTimeline.prototype, "play", {
            configurable: false,
            writable: false,
            enumerable: atPlayDesc.enumerable !== undefined ? atPlayDesc.enumerable : true,
            value() { throw new Error("AnimationTimeline.play is disabled in the render host."); },
          });
        } catch {}
      }
      _sealBlockedProto(AnimationTimeline.prototype, false);
    }
    for (const tlName of ["DocumentTimeline", "ScrollTimeline", "ViewTimeline"]) {
      const tlCtor = globalThis[tlName];
      if (typeof tlCtor === "function" && tlCtor.prototype) {
        _sealBlockedProto(tlCtor.prototype);
      }
    }
  } catch {}
  // Disable WebRTC, Worker, WebAssembly, WebCodecs, network transports, persistent storage, and picker constructors
  // before untrusted scripts execute so code cannot bypass --offline, CSP, OOM caps, or route()/protocol handlers.
  for (const key of ${JSON.stringify(DEFAULT_BLOCKED_GLOBALS)}) {
    try {
      // Chromium exposes window.chrome as enumerable and non-configurable.
      // Its value and writability can still be locked in one operation.
      const current = _getOwnProp(globalThis, key);
      _defineProperty(globalThis, key, {
        value: undefined,
        writable: false,
        configurable: false,
        enumerable: current && current.configurable === false ? current.enumerable : false,
      });
    } catch {
      const desc = _getOwnProp(globalThis, key);
      if (!desc || desc.configurable || desc.get || desc.value !== undefined) {
        throw new Error("Unable to disable " + key + " in render host");
      }
    }
  }
  if (typeof Navigator !== "undefined") {
    let activeSwController = false;
    const swDescEarly = _getOwnProp(Navigator.prototype, "serviceWorker");
    if (swDescEarly && swDescEarly.get && typeof navigator !== "undefined" && typeof ServiceWorkerContainer !== "undefined") {
      try {
        const swc = _reflectApply(swDescEarly.get, navigator, []);
        const ctrlGet = _getOwnProp(ServiceWorkerContainer.prototype, "controller")?.get;
        if (swc && ctrlGet) activeSwController = _reflectApply(ctrlGet, swc, []) != null;
      } catch { activeSwController = false; }
    }
    for (const prop of ${JSON.stringify(["serviceWorker", ...BLOCKED_NAVIGATOR_GETTERS])}) {
      const navDesc = _getOwnProp(Navigator.prototype, prop);
      if (navDesc && navDesc.configurable !== false) {
        _defineProperty(Navigator.prototype, prop, {
          configurable: false,
          enumerable: navDesc.enumerable !== undefined ? navDesc.enumerable : true,
          get() { return undefined; },
        });
      }
    }
    if (activeSwController) {
      throw new Error("Active ServiceWorker controller detected in the render host.");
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
  if (typeof Performance !== "undefined") {
    const memDesc = _getOwnProp(Performance.prototype, "measureUserAgentSpecificMemory");
    if (memDesc && memDesc.configurable !== false) {
      _defineProperty(Performance.prototype, "measureUserAgentSpecificMemory", {
        configurable: false,
        writable: false,
        enumerable: memDesc.enumerable !== undefined ? memDesc.enumerable : true,
        value() { throw new Error("Performance.measureUserAgentSpecificMemory is disabled in the render host."); },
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
    ]) {
      const mDesc = _getOwnProp(Document.prototype, docMethod);
      if (mDesc && mDesc.configurable !== false) {
        _defineProperty(Document.prototype, docMethod, {
          configurable: false,
          writable: false,
          enumerable: mDesc.enumerable !== undefined ? mDesc.enumerable : true,
          value() { throw new Error("Document.prototype." + docMethod + " is disabled in the render host."); },
        });
      }
    }
    const xmlStandaloneDesc = _getOwnProp(Document.prototype, "xmlStandalone");
    if (xmlStandaloneDesc && xmlStandaloneDesc.configurable !== false) {
      _defineProperty(Document.prototype, "xmlStandalone", {
        configurable: false,
        enumerable: xmlStandaloneDesc.enumerable !== undefined ? xmlStandaloneDesc.enumerable : true,
        get() { return false; },
        set() { throw new Error("Document.prototype.xmlStandalone is disabled in the render host."); },
      });
    }
    const xmlVersionDesc = _getOwnProp(Document.prototype, "xmlVersion");
    if (xmlVersionDesc && xmlVersionDesc.configurable !== false) {
      _defineProperty(Document.prototype, "xmlVersion", {
        configurable: false,
        enumerable: xmlVersionDesc.enumerable !== undefined ? xmlVersionDesc.enumerable : true,
        get() { return null; },
        set() { throw new Error("Document.prototype.xmlVersion is disabled in the render host."); },
      });
    }
  }
  if (typeof Element !== "undefined") {
    for (const elMethod of ["requestFullscreen", "webkitRequestFullscreen", "webkitRequestFullScreen", "requestPointerLock", "ariaNotify"]) {
      const mDesc = _getOwnProp(Element.prototype, elMethod);
      if (mDesc && mDesc.configurable !== false) {
        _defineProperty(Element.prototype, elMethod, {
          configurable: false,
          writable: false,
          enumerable: mDesc.enumerable !== undefined ? mDesc.enumerable : true,
          value() { throw new Error("Element.prototype." + elMethod + " is disabled in the render host."); },
        });
      }
    }
    const attachShadowDesc = _getOwnProp(Element.prototype, "attachShadow");
    if (attachShadowDesc && attachShadowDesc.configurable !== false) {
      _defineProperty(Element.prototype, "attachShadow", {
        configurable: false,
        writable: false,
        enumerable: attachShadowDesc.enumerable !== undefined ? attachShadowDesc.enumerable : true,
        value() { throw new Error("The render host disables Element.prototype.attachShadow()."); },
      });
    }
    const ariaElProps = new Set([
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
    const ariaHosts = [{ proto: Element.prototype, name: "Element" }];
    if (typeof ElementInternals !== "undefined" && ElementInternals.prototype) {
      ariaHosts.push({ proto: ElementInternals.prototype, name: "ElementInternals" });
    }
    for (const host of ariaHosts) {
      for (const propName of Object.getOwnPropertyNames(host.proto)) {
        if (/^aria.*Elements?$/.test(propName)) ariaElProps.add(propName);
      }
      for (const propName of ariaElProps) {
        const desc = _getOwnProp(host.proto, propName);
        if (desc && desc.configurable !== false) {
          _defineProperty(host.proto, propName, {
            configurable: false,
            enumerable: desc.enumerable !== undefined ? desc.enumerable : true,
            get() { return null; },
            set() { throw new Error(host.name + ".prototype." + propName + " is disabled in the render host."); },
          });
        }
      }
    }
  }
  for (const ctorInfo of [
    { ctor: typeof HTMLElement === "function" ? HTMLElement : undefined, name: "HTMLElement" },
    { ctor: typeof SVGElement === "function" ? SVGElement : undefined, name: "SVGElement" },
    { ctor: typeof MathMLElement === "function" ? MathMLElement : undefined, name: "MathMLElement" },
  ]) {
    const proto = ctorInfo.ctor && ctorInfo.ctor.prototype;
    if (!proto) continue;
    const nonceDesc = _getOwnProp(proto, "nonce");
    if (nonceDesc && nonceDesc.configurable !== false) {
      _defineProperty(proto, "nonce", {
        configurable: false,
        enumerable: nonceDesc.enumerable !== undefined ? nonceDesc.enumerable : true,
        get() { return ""; },
        set() { throw new Error(ctorInfo.name + ".prototype.nonce is disabled in the render host."); },
      });
    }
  }
  if (typeof ScreenOrientation !== "undefined") {
    const lockDesc = _getOwnProp(ScreenOrientation.prototype, "lock");
    if (lockDesc && lockDesc.configurable !== false) {
      _defineProperty(ScreenOrientation.prototype, "lock", {
        configurable: false,
        writable: false,
        enumerable: lockDesc.enumerable !== undefined ? lockDesc.enumerable : true,
        value() { throw new Error("ScreenOrientation.prototype.lock is disabled in the render host."); },
      });
    }
  }
  if (typeof CSS !== "undefined" && CSS && (typeof CSS === "object" || typeof CSS === "function")) {
    for (const key of ["paintWorklet", "layoutWorklet", "animationWorklet", "highlights"]) {
      const cssDesc = _getOwnProp(CSS, key);
      if (cssDesc && cssDesc.configurable === false) continue;
      try {
        _defineProperty(CSS, key, {
          value: undefined,
          writable: false,
          configurable: false,
          enumerable: false,
        });
      } catch {}
    }
  }
  const origNodeTypeGet = typeof Node !== "undefined" ? _getOwnProp(Node.prototype, "nodeType")?.get : undefined;
  const origNodeTextContentGet = typeof Node !== "undefined" ? _getOwnProp(Node.prototype, "textContent")?.get : undefined;
  const origNodeParentElementGet = typeof Node !== "undefined" ? _getOwnProp(Node.prototype, "parentElement")?.get : undefined;
  const origNodeParentNodeGet = typeof Node !== "undefined" ? _getOwnProp(Node.prototype, "parentNode")?.get : undefined;
  const origShadowRootHostGet = typeof ShadowRoot !== "undefined" ? _getOwnProp(ShadowRoot.prototype, "host")?.get : undefined;
  if (typeof HTMLInputElement !== "undefined") {
    const pickerDesc = _getOwnProp(HTMLInputElement.prototype, "showPicker");
    if (pickerDesc && typeof pickerDesc.value === "function" && pickerDesc.configurable !== false) {
      _defineProperty(HTMLInputElement.prototype, "showPicker", {
        configurable: false,
        writable: false,
        enumerable: pickerDesc.enumerable !== undefined ? pickerDesc.enumerable : true,
        value() { throw new Error("HTMLInputElement.prototype.showPicker is disabled in the render host."); },
      });
    }
  }
  if (typeof HTMLSelectElement !== "undefined") {
    const pickerDesc = _getOwnProp(HTMLSelectElement.prototype, "showPicker");
    if (pickerDesc && typeof pickerDesc.value === "function" && pickerDesc.configurable !== false) {
      _defineProperty(HTMLSelectElement.prototype, "showPicker", {
        configurable: false,
        writable: false,
        enumerable: pickerDesc.enumerable !== undefined ? pickerDesc.enumerable : true,
        value() { throw new Error("HTMLSelectElement.prototype.showPicker is disabled in the render host."); },
      });
    }
  }
  const origInputTypeDesc = typeof HTMLInputElement !== "undefined" ? _getOwnProp(HTMLInputElement.prototype, "type") : undefined;
  const origInputTypeGet = origInputTypeDesc && origInputTypeDesc.get;
  if (origInputTypeDesc && origInputTypeDesc.get && origInputTypeDesc.set && origInputTypeDesc.configurable !== false) {
    const origGet = origInputTypeDesc.get;
    const origSet = origInputTypeDesc.set;
    _defineProperty(HTMLInputElement.prototype, "type", {
      configurable: false,
      enumerable: origInputTypeDesc.enumerable !== undefined ? origInputTypeDesc.enumerable : true,
      get() { return _reflectApply(origGet, this, []); },
      set(value) {
        const str = _String(value);
        const norm = _reflectApply(_trim, _reflectApply(_toLower, str, []), []);
        if (norm === "file") {
          throw new Error('Setting HTMLInputElement.type to "file" is disabled in the render host.');
        }
        _reflectApply(origSet, this, [str]);
      },
    });
  }
  const origLabelControlGet = typeof HTMLLabelElement !== "undefined" ? _getOwnProp(HTMLLabelElement.prototype, "control")?.get : undefined;
  const origElementAssignedSlotGet = typeof Element !== "undefined" ? _getOwnProp(Element.prototype, "assignedSlot")?.get : undefined;
  const origTextAssignedSlotGet = typeof Text !== "undefined" ? _getOwnProp(Text.prototype, "assignedSlot")?.get : undefined;
  const isNativeInput = (node) => {
    if (!origInputTypeGet || !node || typeof node !== "object") return false;
    try { _reflectApply(origInputTypeGet, node, []); return true; } catch { return false; }
  };
  const getLabelControl = (node) => {
    if (!origLabelControlGet || !node || typeof node !== "object") return null;
    try { return _reflectApply(origLabelControlGet, node, []); } catch { return null; }
  };
  const assertNotInputActivationTarget = (start) => {
    let cur = start;
    let depth = 0;
    while (cur && typeof cur === "object" && depth < 512) {
      if (isNativeInput(cur)) {
        throw new Error("HTMLInputElement activation is disabled in the render host.");
      }
      const ctrl = getLabelControl(cur);
      if (ctrl && isNativeInput(ctrl)) {
        throw new Error("HTMLInputElement activation is disabled in the render host.");
      }
      let next = null;
      if (origElementAssignedSlotGet) {
        try { next = _reflectApply(origElementAssignedSlotGet, cur, []); } catch { next = null; }
      }
      if (next == null && origTextAssignedSlotGet) {
        try { next = _reflectApply(origTextAssignedSlotGet, cur, []); } catch { next = null; }
      }
      if (next == null && origNodeParentNodeGet) {
        try { next = _reflectApply(origNodeParentNodeGet, cur, []); } catch { next = null; }
      }
      if (next == null && origShadowRootHostGet) {
        try { next = _reflectApply(origShadowRootHostGet, cur, []); } catch { next = null; }
      }
      cur = next;
      depth++;
    }
    if (cur && typeof cur === "object" && depth >= 512) {
      throw new Error("Element activation exceeded maximum ancestor depth in the render host.");
    }
  };
  if (typeof HTMLElement !== "undefined") {
    const clickDesc = _getOwnProp(HTMLElement.prototype, "click");
    if (clickDesc && typeof clickDesc.value === "function" && clickDesc.configurable !== false) {
      const origClick = clickDesc.value;
      _defineProperty(HTMLElement.prototype, "click", {
        configurable: false,
        writable: false,
        enumerable: clickDesc.enumerable !== undefined ? clickDesc.enumerable : true,
        value() {
          assertNotInputActivationTarget(this);
          return _reflectApply(origClick, this, []);
        },
      });
    }
  }
  const origEventTypeGet = typeof Event !== "undefined" ? _getOwnProp(Event.prototype, "type")?.get : undefined;
  if (typeof EventTarget !== "undefined" && origEventTypeGet) {
    const dispatchDesc = _getOwnProp(EventTarget.prototype, "dispatchEvent");
    if (dispatchDesc && typeof dispatchDesc.value === "function" && dispatchDesc.configurable !== false) {
      const origDispatchEvent = dispatchDesc.value;
      _defineProperty(EventTarget.prototype, "dispatchEvent", {
        configurable: false,
        writable: false,
        enumerable: dispatchDesc.enumerable !== undefined ? dispatchDesc.enumerable : true,
        value(event) {
          let evType = undefined;
          if (event && typeof event === "object") {
            try { evType = _reflectApply(origEventTypeGet, event, []); } catch { evType = undefined; }
          }
          if (evType === "click" || evType === "DOMActivate") {
            assertNotInputActivationTarget(this);
          }
          return _reflectApply(origDispatchEvent, this, [event]);
        },
      });
    }
  }
  const origNodeFirstChildGet = typeof Node !== "undefined" ? _getOwnProp(Node.prototype, "firstChild")?.get : undefined;
  const origNodeNextSiblingGet = typeof Node !== "undefined" ? _getOwnProp(Node.prototype, "nextSibling")?.get : undefined;
  const origElementLocalNameGet = typeof Element !== "undefined" ? _getOwnProp(Element.prototype, "localName")?.get : undefined;
  const origElementQuerySelector = typeof Element !== "undefined" ? _getOwnProp(Element.prototype, "querySelector")?.value : undefined;
  const origElementQuerySelectorAll = typeof Element !== "undefined" ? _getOwnProp(Element.prototype, "querySelectorAll")?.value : undefined;
  const origFragQuerySelector = typeof DocumentFragment !== "undefined" ? _getOwnProp(DocumentFragment.prototype, "querySelector")?.value : undefined;
  const origFragQuerySelectorAll = typeof DocumentFragment !== "undefined" ? _getOwnProp(DocumentFragment.prototype, "querySelectorAll")?.value : undefined;
  const origDocQuerySelector = typeof Document !== "undefined" ? _getOwnProp(Document.prototype, "querySelector")?.value : undefined;
  const origDocQuerySelectorAll = typeof Document !== "undefined" ? _getOwnProp(Document.prototype, "querySelectorAll")?.value : undefined;
  const origScriptSrcGet = typeof HTMLScriptElement !== "undefined" ? _getOwnProp(HTMLScriptElement.prototype, "src")?.get : undefined;
  const _WeakSet = WeakSet;
  const _WeakSetAdd = WeakSet.prototype.add;
  const _WeakSetHas = WeakSet.prototype.has;
  const initialBootScripts = new _WeakSet();
  const isTopRenderWindow = (() => {
    try { return typeof window !== "undefined" && window === window.top && typeof location !== "undefined" && location.origin !== "null"; } catch { return false; }
  })();
  if (isTopRenderWindow && typeof document !== "undefined" && typeof origDocQuerySelectorAll === "function") {
    let bootScriptsCaptured = false;
    const recordInitialBootScripts = () => {
      if (bootScriptsCaptured) return;
      bootScriptsCaptured = true;
      try {
        const originPrefix = _String(location.origin) + "/";
        const scripts = _reflectApply(origDocQuerySelectorAll, document, ["script"]);
        if (scripts && typeof scripts.length === "number") {
          for (let i = 0; i < scripts.length; i++) {
            const sc = scripts[i];
            if (!sc || typeof sc !== "object") continue;
            const srcVal = origScriptSrcGet ? _String(_reflectApply(origScriptSrcGet, sc, [])) : "";
            const txtVal = origNodeTextContentGet ? _String(_reflectApply(origNodeTextContentGet, sc, [])) : "";
            if (srcVal && _reflectApply(_indexOf, srcVal, [originPrefix]) === 0 && txtVal === "") {
              _reflectApply(_WeakSetAdd, initialBootScripts, [sc]);
            }
          }
        }
      } catch {}
    };
    if (typeof document.readyState === "string" && document.readyState !== "loading") {
      recordInitialBootScripts();
    } else if (typeof EventTarget !== "undefined" && typeof EventTarget.prototype.addEventListener === "function") {
      const origAddEv = EventTarget.prototype.addEventListener;
      _reflectApply(origAddEv, document, ["readystatechange", () => {
        if (typeof document.readyState === "string" && document.readyState !== "loading") recordInitialBootScripts();
      }, { capture: true }]);
      _reflectApply(origAddEv, document, ["DOMContentLoaded", recordInitialBootScripts, { once: true, capture: true }]);
    }
  }
  const getProtoGetter = (proto, prop) => {
    let cur = proto;
    while (cur) {
      const desc = _getOwnProp(cur, prop);
      if (desc && desc.get) return desc.get;
      cur = _getProtoOf(cur);
    }
    return undefined;
  };
  const origRangeStartContainerGet = typeof Range !== "undefined" ? getProtoGetter(Range.prototype, "startContainer") : undefined;
  const origRangeStartOffsetGet = typeof Range !== "undefined" ? getProtoGetter(Range.prototype, "startOffset") : undefined;
  const origRangeEndContainerGet = typeof Range !== "undefined" ? getProtoGetter(Range.prototype, "endContainer") : undefined;
  const origRangeEndOffsetGet = typeof Range !== "undefined" ? getProtoGetter(Range.prototype, "endOffset") : undefined;
  const origRangeCommonAncestorGet = typeof Range !== "undefined" ? getProtoGetter(Range.prototype, "commonAncestorContainer") : undefined;
  const origRangeToString = typeof Range !== "undefined" ? _getOwnProp(Range.prototype, "toString")?.value : undefined;
  const origSelRangeCountGet = typeof Selection !== "undefined" ? getProtoGetter(Selection.prototype, "rangeCount") : undefined;
  const origSelGetRangeAt = typeof Selection !== "undefined" ? _getOwnProp(Selection.prototype, "getRangeAt")?.value : undefined;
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
          const valStr = _String(v);
          if (_reflectApply(_toLower, valStr, []) === "document") {
            throw new Error("XMLHttpRequest document responses are disabled in the render host.");
          }
          _reflectApply(origSet, this, [valStr]);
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
  // Block child-frame creation (about:blank iframes regain unpatched realms), DOM insertion of <link>
  // resource hints (dns-prefetch/preconnect bypass CSP and route() interception), and raw HTML injection APIs.
  const BLOCKED_TAGS = new Set(["iframe", "frame", "object", "embed", "portal", "fencedframe", "script", "meta", "base", "audio", "video", "install", "camera", "microphone", "geolocation", "usermedia", "permission"]);
  const BLOCKED_SVG_TAGS = new Set(["use", "filter", "foreignobject", "pattern", "mask", "marker", "clippath", "view", "set", "animate", "animatetransform", "animatemotion", "animatecolor"]);
  const SVG_NS_URI = "http://www.w3.org/2000/svg";
  const BLOCKED_INSERT_TAGS = new Set(["iframe", "frame", "object", "embed", "portal", "fencedframe", "script", "meta", "base", "audio", "video", "install", "camera", "microphone", "geolocation", "usermedia", "permission", "link"]);
  const BLOCKED_SEL = "iframe,frame,object,embed,portal,fencedframe,script,meta,base,audio,video,install,camera,microphone,geolocation,usermedia,permission,link,IFRAME,FRAME,OBJECT,EMBED,PORTAL,FENCEDFRAME,SCRIPT,META,BASE,AUDIO,VIDEO,INSTALL,CAMERA,MICROPHONE,GEOLOCATION,USERMEDIA,PERMISSION,LINK";
  const isBlockedTag = (name) => {
    const lower = _reflectApply(_toLower, name, []);
    const colon = _reflectApply(_lastIndexOf, lower, [":"]);
    const local = colon >= 0 ? _reflectApply(_slice, lower, [colon + 1]) : lower;
    return _reflectApply(_setHas, BLOCKED_TAGS, [local]);
  };
  const isBlockedSvgTag = (ns, name) => {
    if (ns !== SVG_NS_URI) return false;
    const lower = _reflectApply(_toLower, name, []);
    const colon = _reflectApply(_lastIndexOf, lower, [":"]);
    const local = colon >= 0 ? _reflectApply(_slice, lower, [colon + 1]) : lower;
    if (_reflectApply(_setHas, BLOCKED_SVG_TAGS, [local])) return true;
    return local.length > 2 && _reflectApply(_slice, local, [0, 2]) === "fe";
  };
  const isBlockedInsertTag = (name) => {
    const lower = _reflectApply(_toLower, name, []);
    const colon = _reflectApply(_lastIndexOf, lower, [":"]);
    const local = colon >= 0 ? _reflectApply(_slice, lower, [colon + 1]) : lower;
    return _reflectApply(_setHas, BLOCKED_INSERT_TAGS, [local]);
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
  const lockHtmlMethodsMatching = (target, prefix) => {
    if (!target) return;
    const names = _getOwnPropNames(target);
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      if (_reflectApply(_reTest, HTML_INJECTION_RE, [name])) {
        lockDisabledMethod(target, name, prefix ? prefix + "." + name : name);
      }
    }
  };
  if (typeof Element !== "undefined") {
    lockHtmlSetter(Element.prototype, "innerHTML");
    lockHtmlSetter(Element.prototype, "outerHTML");
    lockDisabledMethod(Element.prototype, "insertAdjacentHTML", "insertAdjacentHTML");
    lockDisabledMethod(Element.prototype, "setHTMLUnsafe", "setHTMLUnsafe");
    lockDisabledMethod(Element.prototype, "setHTML", "setHTML");
    lockHtmlMethodsMatching(Element.prototype, "");
  }
  if (typeof HTMLElement !== "undefined") {
    lockHtmlMethodsMatching(HTMLElement.prototype, "HTMLElement");
  }
  if (typeof ShadowRoot !== "undefined") {
    lockHtmlSetter(ShadowRoot.prototype, "innerHTML");
    lockDisabledMethod(ShadowRoot.prototype, "setHTMLUnsafe", "ShadowRoot.setHTMLUnsafe");
    lockDisabledMethod(ShadowRoot.prototype, "setHTML", "ShadowRoot.setHTML");
    lockHtmlMethodsMatching(ShadowRoot.prototype, "ShadowRoot");
  }
  if (typeof CharacterData !== "undefined") {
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
      lockDisabledMethod(CharacterData.prototype, m, "CharacterData." + m);
    }
    lockHtmlMethodsMatching(CharacterData.prototype, "CharacterData");
  }
  if (typeof DocumentType !== "undefined") {
    lockHtmlMethodsMatching(DocumentType.prototype, "DocumentType");
  }
  if (typeof Document !== "undefined") {
    lockDisabledMethod(Document, "parseHTMLUnsafe", "Document.parseHTMLUnsafe");
    lockDisabledMethod(Document, "parseHTML", "Document.parseHTML");
    lockHtmlMethodsMatching(Document, "Document");
    lockDisabledMethod(Document.prototype, "execCommand", "document.execCommand");
    lockDisabledMethod(Document.prototype, "write", "document.write");
    lockDisabledMethod(Document.prototype, "writeln", "document.writeln");
    lockDisabledMethod(Document.prototype, "open", "document.open");
    lockHtmlMethodsMatching(Document.prototype, "document");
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
          if (isBlockedTag(nameStr) || isBlockedSvgTag(nsStr, nameStr)) throw new Error("Creating <" + nameStr + "> elements is disabled in the render host.");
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
          if (nameStr && (isBlockedTag(nameStr) || isBlockedSvgTag(nsStr, nameStr))) throw new Error("Creating <" + nameStr + "> elements is disabled in the render host.");
          return arguments.length >= 3 ? _reflectApply(origCreateDoc, this, [nsStr, nameStr, doctype]) : _reflectApply(origCreateDoc, this, [nsStr, nameStr]);
        },
      });
    }
  }
  if (typeof Range !== "undefined") {
    lockDisabledMethod(Range.prototype, "createContextualFragment", "Range.createContextualFragment");
    lockHtmlMethodsMatching(Range.prototype, "Range");
  }
  if (typeof HTMLIFrameElement !== "undefined") {
    lockHtmlSetter(HTMLIFrameElement.prototype, "srcdoc");
  }
  if (typeof HTMLFencedFrameElement !== "undefined") {
    lockHtmlSetter(HTMLFencedFrameElement.prototype, "config");
  }
  if (typeof HTMLMetaElement !== "undefined") {
    lockHtmlSetter(HTMLMetaElement.prototype, "httpEquiv");
    lockHtmlSetter(HTMLMetaElement.prototype, "content");
    lockHtmlSetter(HTMLMetaElement.prototype, "name");
    lockHtmlSetter(HTMLMetaElement.prototype, "scheme");
    lockHtmlSetter(HTMLMetaElement.prototype, "media");
  }
  if (typeof HTMLBaseElement !== "undefined") {
    lockHtmlSetter(HTMLBaseElement.prototype, "href");
    lockHtmlSetter(HTMLBaseElement.prototype, "target");
  }
  if (typeof HTMLCanvasElement !== "undefined") {
    lockDisabledMethod(HTMLCanvasElement.prototype, "captureStream", "HTMLCanvasElement.captureStream");
    lockDisabledMethod(HTMLCanvasElement.prototype, "captureElementImage", "HTMLCanvasElement.captureElementImage");
    lockDisabledMethod(HTMLCanvasElement.prototype, "requestPaint", "HTMLCanvasElement.requestPaint");
    lockDisabledMethod(HTMLCanvasElement.prototype, "updateElementGeometry", "HTMLCanvasElement.updateElementGeometry");
    lockDisabledMethod(HTMLCanvasElement.prototype, "clearElementGeometry", "HTMLCanvasElement.clearElementGeometry");
  }
  if (typeof OffscreenCanvas !== "undefined") {
    lockDisabledMethod(OffscreenCanvas.prototype, "updateElementGeometry", "OffscreenCanvas.updateElementGeometry");
    lockDisabledMethod(OffscreenCanvas.prototype, "clearElementGeometry", "OffscreenCanvas.clearElementGeometry");
  }
  if (typeof CanvasRenderingContext2D !== "undefined") {
    lockDisabledMethod(CanvasRenderingContext2D.prototype, "drawElementImage", "CanvasRenderingContext2D.drawElementImage");
  }
  if (typeof OffscreenCanvasRenderingContext2D !== "undefined") {
    lockDisabledMethod(OffscreenCanvasRenderingContext2D.prototype, "drawElementImage", "OffscreenCanvasRenderingContext2D.drawElementImage");
  }
  if (typeof WebGLRenderingContext !== "undefined") {
    lockDisabledMethod(WebGLRenderingContext.prototype, "texElementSubImage2D", "WebGLRenderingContext.texElementSubImage2D");
  }
  if (typeof WebGL2RenderingContext !== "undefined") {
    lockDisabledMethod(WebGL2RenderingContext.prototype, "texElementSubImage2D", "WebGL2RenderingContext.texElementSubImage2D");
  }
  if (typeof HTMLMediaElement !== "undefined") {
    lockDisabledMethod(HTMLMediaElement.prototype, "captureStream", "HTMLMediaElement.captureStream");
    lockDisabledMethod(HTMLMediaElement.prototype, "setSinkId", "HTMLMediaElement.setSinkId");
    lockDisabledMethod(HTMLMediaElement.prototype, "play", "HTMLMediaElement.play");
    lockDisabledMethod(HTMLMediaElement.prototype, "load", "HTMLMediaElement.load");
    lockHtmlSetter(HTMLMediaElement.prototype, "src");
    lockHtmlSetter(HTMLMediaElement.prototype, "srcObject");
    const remoteDesc = _getOwnProp(HTMLMediaElement.prototype, "remote");
    if (remoteDesc && remoteDesc.configurable !== false) {
      _defineProperty(HTMLMediaElement.prototype, "remote", {
        configurable: false,
        enumerable: remoteDesc.enumerable !== undefined ? remoteDesc.enumerable : true,
        get() { return undefined; },
      });
    }
  }
  if (typeof AudioContext !== "undefined" && AudioContext.prototype) {
    lockDisabledMethod(AudioContext.prototype, "createMediaStreamDestination", "AudioContext.createMediaStreamDestination");
    lockDisabledMethod(AudioContext.prototype, "createMediaStreamSource", "AudioContext.createMediaStreamSource");
    lockDisabledMethod(AudioContext.prototype, "createMediaStreamTrackSource", "AudioContext.createMediaStreamTrackSource");
    lockDisabledMethod(AudioContext.prototype, "setSinkId", "AudioContext.setSinkId");
  }
  if (typeof FontFaceSet !== "undefined") {
    lockDisabledMethod(FontFaceSet.prototype, "add", "FontFaceSet.add");
    lockDisabledMethod(FontFaceSet.prototype, "load", "FontFaceSet.load");
  }
  if (typeof HTMLScriptElement !== "undefined") {
    lockHtmlSetter(HTMLScriptElement.prototype, "src");
    lockHtmlSetter(HTMLScriptElement.prototype, "text");
  }
  if (typeof History !== "undefined") {
    lockDisabledMethod(History.prototype, "pushState", "History.pushState");
    lockDisabledMethod(History.prototype, "replaceState", "History.replaceState");
    lockDisabledMethod(History.prototype, "go", "History.go");
    lockDisabledMethod(History.prototype, "back", "History.back");
    lockDisabledMethod(History.prototype, "forward", "History.forward");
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
  if (typeof SVGScriptElement !== "undefined") {
    lockNullGetter(SVGScriptElement.prototype, "href");
  }
  const hasDisallowedDescendant = (root, qsaFn) => {
    if (typeof qsaFn !== "function") return false;
    const matches = _reflectApply(qsaFn, root, [BLOCKED_SEL]);
    if (!matches || typeof matches.length !== "number") return false;
    for (let i = 0; i < matches.length; i++) {
      const el = matches[i];
      if (!el || !(_reflectApply(_WeakSetHas, initialBootScripts, [el]))) return true;
    }
    return false;
  };
  const assertNoBlockedNode = (candidate) => {
    if (!origNodeTypeGet || !candidate || typeof candidate !== "object") return;
    let nt = 0;
    try { nt = _reflectApply(origNodeTypeGet, candidate, []); } catch { return; }
    if (nt === 1) {
      if (_reflectApply(_WeakSetHas, initialBootScripts, [candidate])) return;
      if (origElementLocalNameGet) {
        const local = _String(_reflectApply(origElementLocalNameGet, candidate, []));
        if (isBlockedInsertTag(local)) throw new Error("Inserting <" + local + "> elements is disabled in the render host.");
      }
      if (hasDisallowedDescendant(candidate, origElementQuerySelectorAll)) {
        throw new Error("Inserting embedded frame/object elements is disabled in the render host.");
      }
    } else if (nt === 11 && hasDisallowedDescendant(candidate, origFragQuerySelectorAll)) {
      throw new Error("Inserting embedded frame/object elements is disabled in the render host.");
    } else if (nt === 9 && hasDisallowedDescendant(candidate, origDocQuerySelectorAll)) {
      throw new Error("Inserting embedded frame/object elements is disabled in the render host.");
    }
  };
  const isStyleNode = (node) => {
    if (!origNodeTypeGet || !origElementLocalNameGet || !node || typeof node !== "object") return false;
    try {
      if (_reflectApply(origNodeTypeGet, node, []) !== 1) return false;
      return _reflectApply(_toLower, _String(_reflectApply(origElementLocalNameGet, node, [])), []) === "style";
    } catch { return false; }
  };
  const readCharNodeText = (node) => {
    if (typeof node === "string") return node;
    if (!origNodeTextContentGet || !node || typeof node !== "object") return "";
    try { const t = _reflectApply(origNodeTextContentGet, node, []); return t == null ? "" : _String(t); } catch { return ""; }
  };
  let extraStyleCssGuard = null;
  const assertSafeCliStyleCss = (cssText) => {
    if (!cssText) return;
    // Reject any single backslash (U+005C) before CSS/URL parsing so CSS escapes (e.g. \\62 lob: or \\64 ata:) cannot evade guards.
    for (let bi = 0; bi < cssText.length; bi++) {
      if (_reflectApply(_charCodeAt, cssText, [bi]) === 0x5c) {
        throw new Error("Embedding data: URLs or CSS escapes inside <style> is disabled in the render host.");
      }
    }
    const stripC0 = (s) => {
      let hasC0 = false;
      for (let i = 0; i < s.length; i++) {
        if (_reflectApply(_charCodeAt, s, [i]) <= 0x1f) { hasC0 = true; break; }
      }
      if (!hasC0) return s;
      let stripped = "";
      let segStart = 0;
      for (let i = 0; i < s.length; i++) {
        if (_reflectApply(_charCodeAt, s, [i]) <= 0x1f) {
          if (i > segStart) stripped += _reflectApply(_slice, s, [segStart, i]);
          segStart = i + 1;
        }
      }
      if (s.length > segStart) stripped += _reflectApply(_slice, s, [segStart]);
      return stripped;
    };
    const isCssWs = (c) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d;
    // CSS Syntax Level 3 §3.3 preprocesses U+0000 to U+FFFD (an ident code point) before tokenization.
    const isIdentChar = (c) =>
      (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f || c === 0x2d || c === 0x00 || c >= 0x80;
    const lower = _reflectApply(_toLower, cssText, []);
    // Strip CSS comments BEFORE stripping C0/newlines so CSS Syntax Level 3 bad-string
    // newline termination and unquoted url(/*) tokens match Blink's tokenizer.
    let decommented = lower;
    if (_reflectApply(_indexOf, lower, ["/*"]) >= 0) {
      let out = "";
      let seg = 0;
      let i = 0;
      const len = lower.length;
      while (i < len) {
        const ch = _reflectApply(_charCodeAt, lower, [i]);
        if (ch === 0x22 || ch === 0x27) {
          const quote = ch;
          i++;
          while (i < len) {
            const sc = _reflectApply(_charCodeAt, lower, [i]);
            i++;
            if (sc === quote || sc === 0x0a || sc === 0x0c || sc === 0x0d) break;
          }
          continue;
        }
        if (ch === 0x23 || ch === 0x40) {
          let p = i + 1;
          while (p < len && isIdentChar(_reflectApply(_charCodeAt, lower, [p]))) p++;
          i = p;
          continue;
        }
        if (
          ch === 0x3c &&
          i + 3 < len &&
          _reflectApply(_charCodeAt, lower, [i + 1]) === 0x21 &&
          _reflectApply(_charCodeAt, lower, [i + 2]) === 0x2d &&
          _reflectApply(_charCodeAt, lower, [i + 3]) === 0x2d
        ) {
          i += 4;
          continue;
        }
        if (
          ch === 0x2d &&
          i + 2 < len &&
          _reflectApply(_charCodeAt, lower, [i + 1]) === 0x2d &&
          _reflectApply(_charCodeAt, lower, [i + 2]) === 0x3e
        ) {
          i += 3;
          continue;
        }
        if (isIdentChar(ch)) {
          let p = i;
          while (p < len && isIdentChar(_reflectApply(_charCodeAt, lower, [p]))) p++;
          if (p < len && _reflectApply(_charCodeAt, lower, [p]) === 0x28 && p - i === 3 && _reflectApply(_slice, lower, [i, p]) === "url") {
            let j = p + 1;
            while (j < len && isCssWs(_reflectApply(_charCodeAt, lower, [j]))) j++;
            if (j < len) {
              const nextCh = _reflectApply(_charCodeAt, lower, [j]);
              if (nextCh !== 0x22 && nextCh !== 0x27) {
                while (j < len) {
                  const uc = _reflectApply(_charCodeAt, lower, [j]);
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
        if (ch === 0x2f && i + 1 < len && _reflectApply(_charCodeAt, lower, [i + 1]) === 0x2a) {
          if (i > seg) out += _reflectApply(_slice, lower, [seg, i]);
          out += " ";
          const end = _reflectApply(_indexOf, lower, ["*/", i + 2]);
          if (end < 0) { seg = len; break; }
          i = end + 2;
          seg = i;
          continue;
        }
        i++;
      }
      if (len > seg) out += _reflectApply(_slice, lower, [seg]);
      decommented = out;
    }
    const normalized = stripC0(decommented);
    const rawNormalized = stripC0(lower);
    if (_reflectApply(_indexOf, normalized, ["data:"]) >= 0 || _reflectApply(_indexOf, rawNormalized, ["data:"]) >= 0) {
      throw new Error("Embedding data: URLs or CSS escapes inside <style> is disabled in the render host.");
    }
    // Any single backslash (U+005C) was already rejected above, so CSS escapes cannot reach this scan.
    // Reject blob: URLs with #fragment identifiers (e.g. #svgView(...)) across both comment-stripped
    // and raw normalized CSS so tokenizer differentials cannot hide a fragment-bearing blob: URL.
    const rejectBlobFragments = (src) => {
      let blobFragPos = _reflectApply(_indexOf, src, ["blob:", 0]);
      while (blobFragPos >= 0) {
        let prev = blobFragPos - 1;
        while (prev >= 0 && _reflectApply(_charCodeAt, src, [prev]) === 0x20) {
          prev--;
        }
        const prevCh = prev >= 0 ? _reflectApply(_charCodeAt, src, [prev]) : 0;
        const quoteCh = prevCh === 0x22 || prevCh === 0x27 ? prevCh : 0;
        let scan = blobFragPos + 5;
        while (scan < src.length) {
          const ch = _reflectApply(_charCodeAt, src, [scan]);
          if (ch === 0x23) {
            throw new Error("blob: URLs with #fragment identifiers inside <style> are disabled in the render host.");
          }
          if (quoteCh !== 0) {
            if (ch === quoteCh) break;
          } else if (ch === 0x22 || ch === 0x27 || ch === 0x29 || ch === 0x3b || ch === 0x7d) {
            break;
          }
          scan++;
        }
        blobFragPos = _reflectApply(_indexOf, src, ["blob:", scan > blobFragPos + 5 ? scan : blobFragPos + 5]);
      }
    };
    rejectBlobFragments(normalized);
    rejectBlobFragments(rawNormalized);
    // Check every @import occurrence (matching shared/graphics-budget.ts hasBlockedCssBlobImport)
    // without skipping strings, using newline-aware bad-string termination on both decommented and raw CSS.
    const rejectBlobImports = (src) => {
      let importPos = _reflectApply(_indexOf, src, ["@import", 0]);
      while (importPos >= 0) {
        let stmtEnd = importPos + 7;
        let quote = 0;
        while (stmtEnd < src.length) {
          const ch = _reflectApply(_charCodeAt, src, [stmtEnd]);
          if (quote) {
            if (ch === quote || ch === 0x0a || ch === 0x0c || ch === 0x0d) quote = 0;
            stmtEnd++;
            continue;
          }
          if (ch === 0x22 || ch === 0x27) { quote = ch; stmtEnd++; continue; }
          if (ch === 0x3b || ch === 0x7b) break;
          stmtEnd++;
        }
        const stmtText = stripC0(_reflectApply(_slice, src, [importPos + 7, stmtEnd]));
        if (_reflectApply(_indexOf, stmtText, ["blob:"]) >= 0) {
          throw new Error("@import with blob: URLs inside <style> is disabled in the render host.");
        }
        importPos = _reflectApply(_indexOf, src, ["@import", stmtEnd > importPos + 7 ? stmtEnd : importPos + 7]);
      }
    };
    rejectBlobImports(decommented);
    rejectBlobImports(lower);
    if (typeof extraStyleCssGuard === "function") {
      _reflectApply(extraStyleCssGuard, undefined, [cssText]);
    }
  };
  const getParentElementSafe = (node) => {
    if (!origNodeParentElementGet || !node || typeof node !== "object") return null;
    try { return _reflectApply(origNodeParentElementGet, node, []); } catch { return null; }
  };
  const getParentNodeSafe = (node) => {
    if (!origNodeParentNodeGet || !node || typeof node !== "object") return getParentElementSafe(node);
    try { return _reflectApply(origNodeParentNodeGet, node, []); } catch { return null; }
  };
  const getNodeTypeSafe = (node) => {
    if (!origNodeTypeGet || !node || typeof node !== "object") return 0;
    try { return _Number(_reflectApply(origNodeTypeGet, node, [])); } catch { return 0; }
  };
  const readStyleChildText = (styleNode) => {
    if (!origNodeFirstChildGet || !origNodeNextSiblingGet) {
      throw new Error("HTMLStyleElement CSS inspection is unavailable in the render host.");
    }
    let out = "";
    let cur = _reflectApply(origNodeFirstChildGet, styleNode, []);
    while (cur) {
      const nt = getNodeTypeSafe(cur);
      if (nt === 3 || nt === 4) out += readCharNodeText(cur);
      cur = _reflectApply(origNodeNextSiblingGet, cur, []);
    }
    return out;
  };
  const readDirectStyleInsertText = (candidate) => {
    if (typeof candidate === "string") return candidate;
    const nt = getNodeTypeSafe(candidate);
    if (nt === 3 || nt === 4) return readCharNodeText(candidate);
    if (nt === 11) {
      if (!origNodeFirstChildGet || !origNodeNextSiblingGet) {
        throw new Error("HTMLStyleElement CSS inspection is unavailable in the render host.");
      }
      let out = "";
      let cur = _reflectApply(origNodeFirstChildGet, candidate, []);
      while (cur) {
        const cnt = getNodeTypeSafe(cur);
        if (cnt === 3 || cnt === 4) out += readCharNodeText(cur);
        cur = _reflectApply(origNodeNextSiblingGet, cur, []);
      }
      return out;
    }
    return "";
  };
  const assertSafeInsertedStyles = (candidate) => {
    if (!origNodeTypeGet || !candidate || typeof candidate !== "object") return;
    if (isStyleNode(candidate)) {
      assertSafeCliStyleCss(readStyleChildText(candidate));
    }
    const nt = getNodeTypeSafe(candidate);
    let list = null;
    try {
      if (nt === 1 && typeof origElementQuerySelectorAll === "function") list = _reflectApply(origElementQuerySelectorAll, candidate, ["style,STYLE"]);
      else if (nt === 11 && typeof origFragQuerySelectorAll === "function") list = _reflectApply(origFragQuerySelectorAll, candidate, ["style,STYLE"]);
      else if (nt === 9 && typeof origDocQuerySelectorAll === "function") list = _reflectApply(origDocQuerySelectorAll, candidate, ["style,STYLE"]);
    } catch { list = null; }
    if (list && list.length > 0) {
      for (let i = 0; i < list.length; i++) assertSafeCliStyleCss(readStyleChildText(list[i]));
    }
  };
  const isCliDescendantOrSelf = (node, ancestor) => {
    let cur = node;
    while (cur) {
      if (cur === ancestor) return true;
      cur = getParentNodeSafe(cur);
    }
    return false;
  };
  const collectCliContainingStyles = (node, includeSelf) => {
    const out = [];
    let cur = includeSelf ? node : getParentElementSafe(node);
    while (cur) {
      if (isStyleNode(cur)) out[out.length] = cur;
      cur = getParentElementSafe(cur);
    }
    return out;
  };
  const hasInCliList = (list, item) => {
    for (let i = 0; i < list.length; i++) { if (list[i] === item) return true; }
    return false;
  };
  const computeCliStyleTextOmittingNodes = (styleRoot, omitted) => {
    if (!origNodeFirstChildGet || !origNodeNextSiblingGet) {
      throw new Error("HTMLStyleElement CSS inspection is unavailable in the render host.");
    }
    let out = "";
    let cur = _reflectApply(origNodeFirstChildGet, styleRoot, []);
    while (cur) {
      if (!hasInCliList(omitted, cur)) {
        const nt = getNodeTypeSafe(cur);
        if (nt === 3 || nt === 4) out += readCharNodeText(cur);
      }
      cur = _reflectApply(origNodeNextSiblingGet, cur, []);
    }
    return out;
  };
  const flattenCliInsertedStyleItems = (args) => {
    const items = [];
    const movedNodes = [];
    const removeFromItems = (node) => {
      let write = 0;
      for (let k = 0; k < items.length; k++) {
        if (items[k] !== node) items[write++] = items[k];
      }
      items.length = write;
    };
    for (let i = 0; i < args.length; i++) {
      const item = args[i];
      if (typeof item === "string") {
        items[items.length] = item;
        continue;
      }
      const nt = getNodeTypeSafe(item);
      if (nt === 11 && origNodeFirstChildGet && origNodeNextSiblingGet) {
        let child = _reflectApply(origNodeFirstChildGet, item, []);
        while (child) {
          if (!hasInCliList(movedNodes, child)) {
            movedNodes[movedNodes.length] = child;
            items[items.length] = child;
          }
          child = _reflectApply(origNodeNextSiblingGet, child, []);
        }
      } else if (nt > 0) {
        if (hasInCliList(movedNodes, item)) {
          removeFromItems(item);
        } else {
          movedNodes[movedNodes.length] = item;
        }
        items[items.length] = item;
      }
    }
    return { items, movedNodes };
  };
  const computeCliStyleText = (styleRoot, targetContainer, mode, refNode, args) => {
    if (!origNodeFirstChildGet || !origNodeNextSiblingGet) {
      throw new Error("HTMLStyleElement CSS inspection is unavailable in the render host.");
    }
    const { items, movedNodes } = flattenCliInsertedStyleItems(args);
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
    if (styleRoot !== targetContainer) {
      if (mode === "replaceNode" || mode === "replaceElementWithText") {
        let out = "";
        let cur = _reflectApply(origNodeFirstChildGet, styleRoot, []);
        while (cur) {
          const nt = getNodeTypeSafe(cur);
          if (cur === targetContainer) {
            if (nt === 3 || nt === 4 || mode === "replaceElementWithText") out += ins;
          } else if (nt === 3 || nt === 4) {
            out += readCharNodeText(cur);
          }
          cur = _reflectApply(origNodeNextSiblingGet, cur, []);
        }
        return out;
      }
      return computeCliStyleTextOmittingNodes(styleRoot, movedNodes);
    }
    if (mode === "replaceChildren" || mode === "replaceNode") return ins;
    let out = "";
    const appendDirect = (item) => {
      if (typeof item === "string") { out += item; return; }
      const nt = getNodeTypeSafe(item);
      if (nt === 3 || nt === 4) out += readCharNodeText(item);
    };
    if (mode === "prepend") {
      out += ins;
      let cur = _reflectApply(origNodeFirstChildGet, styleRoot, []);
      while (cur) {
        if (!hasInCliList(movedNodes, cur)) appendDirect(cur);
        cur = _reflectApply(origNodeNextSiblingGet, cur, []);
      }
    } else if (mode === "append" || mode === "appendChild") {
      let cur = _reflectApply(origNodeFirstChildGet, styleRoot, []);
      while (cur) {
        if (!hasInCliList(movedNodes, cur)) appendDirect(cur);
        cur = _reflectApply(origNodeNextSiblingGet, cur, []);
      }
      out += ins;
    } else {
      let placed = false;
      let cur = _reflectApply(origNodeFirstChildGet, styleRoot, []);
      while (cur) {
        if (cur === refNode) {
          if (mode === "insertBefore" || mode === "before") {
            out += ins;
            placed = true;
            if (!hasInCliList(movedNodes, cur)) appendDirect(cur);
          } else if (mode === "after") {
            if (!hasInCliList(movedNodes, cur)) appendDirect(cur);
            out += ins;
            placed = true;
          } else if (mode === "replaceChild" || mode === "replaceWith" || mode === "removeChild") {
            out += ins;
            placed = true;
          }
        } else if (!hasInCliList(movedNodes, cur)) {
          appendDirect(cur);
        }
        cur = _reflectApply(origNodeNextSiblingGet, cur, []);
      }
      if (!placed && mode === "insertBefore") out += ins;
    }
    return out;
  };
  const validateCliContainingStyles = (container, includeSelf, mode, refNode, args) => {
    const styles = collectCliContainingStyles(container, includeSelf);
    for (let i = 0; i < styles.length; i++) {
      assertSafeCliStyleCss(computeCliStyleText(styles[i], container, mode, refNode, args));
      if (styles[i] !== container && args.length > 0 && mode !== "replaceNode" && mode !== "replaceElementWithText") {
        let insText = "";
        for (let j = 0; j < args.length; j++) insText += readCharNodeText(args[j]);
        if (insText) assertSafeCliStyleCss(insText);
      }
    }
    if (args.length > 0 && mode !== "replaceNode" && mode !== "replaceElementWithText") {
      const checked = [];
      for (let i = 0; i < styles.length; i++) checked[checked.length] = styles[i];
      for (let i = 0; i < args.length; i++) {
        const item = args[i];
        if (!item || typeof item !== "object") continue;
        const srcParent = getParentElementSafe(item);
        if (srcParent && isStyleNode(srcParent) && !hasInCliList(checked, srcParent)) {
          checked[checked.length] = srcParent;
          assertSafeCliStyleCss(computeCliStyleTextOmittingNodes(srcParent, args));
        }
      }
    }
    return styles.length > 0;
  };
  if (typeof HTMLStyleElement !== "undefined") {
    const stTextDesc = _getOwnProp(HTMLStyleElement.prototype, "text");
    if (stTextDesc && stTextDesc.get && stTextDesc.set && stTextDesc.configurable !== false) {
      const origGet = stTextDesc.get;
      const origSet = stTextDesc.set;
      _defineProperty(HTMLStyleElement.prototype, "text", {
        configurable: false,
        enumerable: stTextDesc.enumerable !== undefined ? stTextDesc.enumerable : true,
        get() { return _reflectApply(origGet, this, []); },
        set(v) {
          const valStr = v == null ? "" : _String(v);
          if (!validateCliContainingStyles(this, true, "replaceNode", null, [valStr])) {
            assertSafeCliStyleCss(valStr);
          }
          _reflectApply(origSet, this, [valStr]);
        },
      });
    }
  }
  if (typeof Node !== "undefined") {
    for (const prop of ["textContent", "nodeValue"]) {
      const nDesc = _getOwnProp(Node.prototype, prop);
      if (nDesc && nDesc.get && nDesc.set && nDesc.configurable !== false) {
        const origGet = nDesc.get;
        const origSet = nDesc.set;
        _defineProperty(Node.prototype, prop, {
          configurable: false,
          enumerable: nDesc.enumerable !== undefined ? nDesc.enumerable : true,
          get() { return _reflectApply(origGet, this, []); },
          set(v) {
            let nt = -1;
            if (origNodeTypeGet) {
              try { nt = _reflectApply(origNodeTypeGet, this, []); } catch { nt = -1; }
            }
            if (nt === 1 || nt === 2 || nt === 3 || nt === 4) {
              // Coerce value BEFORE reading Attr metadata or ancestor <style> nodes so hostile
              // toString() hooks cannot attach a detached node into a live <style> after checks pass.
              const coerced = v == null ? null : _String(v);
              const valStr = coerced === null ? "" : coerced;
              if (nt === 2 && typeof Attr !== "undefined") {
                const attrValDesc = _getOwnProp(Attr.prototype, "value");
                if (attrValDesc && attrValDesc.set && attrValDesc.configurable === false) {
                  _reflectApply(attrValDesc.set, this, [valStr]);
                  return;
                }
                _reflectApply(origSet, this, [coerced]);
                return;
              }
              if (prop === "textContent" && (nt === 1 || nt === 3 || nt === 4)) {
                const styles = collectCliContainingStyles(this, nt === 1);
                if (styles.length > 0) {
                  for (let i = 0; i < styles.length; i++) {
                    assertSafeCliStyleCss(computeCliStyleText(styles[i], this, "replaceNode", null, [valStr]));
                  }
                  _reflectApply(origSet, this, [valStr]);
                  return;
                }
              } else if (prop === "nodeValue" && (nt === 3 || nt === 4)) {
                const styles = collectCliContainingStyles(this, false);
                if (styles.length > 0) {
                  for (let i = 0; i < styles.length; i++) {
                    assertSafeCliStyleCss(computeCliStyleText(styles[i], this, "replaceNode", null, [valStr]));
                  }
                  _reflectApply(origSet, this, [valStr]);
                  return;
                }
              }
              _reflectApply(origSet, this, [coerced]);
              return;
            }
            _reflectApply(origSet, this, [v]);
          },
        });
      }
    }
  }
  if (typeof HTMLElement !== "undefined") {
    const stripCliCrLf = (text) => {
      let out = "";
      let start = 0;
      for (let i = 0; i < text.length; i++) {
        const ch = _reflectApply(_charCodeAt, text, [i]);
        if (ch === 0x0a || ch === 0x0d) {
          if (i > start) out += _reflectApply(_slice, text, [start, i]);
          start = i + 1;
        }
      }
      if (start === 0) return text;
      if (start < text.length) out += _reflectApply(_slice, text, [start]);
      return out;
    };
    for (const prop of ["innerText", "outerText"]) {
      const tDesc = _getOwnProp(HTMLElement.prototype, prop);
      if (tDesc && tDesc.get && tDesc.set && tDesc.configurable !== false) {
        const origGet = tDesc.get;
        const origSet = tDesc.set;
        _defineProperty(HTMLElement.prototype, prop, {
          configurable: false,
          enumerable: tDesc.enumerable !== undefined ? tDesc.enumerable : true,
          get() { return _reflectApply(origGet, this, []); },
          set(v) {
            // Coerce BEFORE collecting ancestor <style> nodes so hostile toString() cannot
            // attach this element into a <style> after checks pass, and validate both verbatim
            // and CR/LF-collapsed text (Blink converts CR/LF to <br> which <style> skips).
            const valStr = v === null ? "" : _String(v);
            const styles = collectCliContainingStyles(this, prop === "innerText");
            if (styles.length > 0) {
              const mode = prop === "outerText" ? "replaceElementWithText" : "replaceNode";
              const collapsed = stripCliCrLf(valStr);
              for (let i = 0; i < styles.length; i++) {
                assertSafeCliStyleCss(computeCliStyleText(styles[i], this, mode, null, [valStr]));
                if (collapsed !== valStr) {
                  assertSafeCliStyleCss(computeCliStyleText(styles[i], this, mode, null, [collapsed]));
                }
              }
            }
            _reflectApply(origSet, this, [valStr]);
          },
        });
      }
    }
  }
  if (typeof CharacterData !== "undefined") {
    const cdProto = CharacterData.prototype;
    const dataDesc = _getOwnProp(cdProto, "data");
    const origDataGet = dataDesc && dataDesc.get;
    if (origDataGet && dataDesc && dataDesc.set && dataDesc.configurable !== false) {
      const origDataSet = dataDesc.set;
      _defineProperty(cdProto, "data", {
        configurable: false,
        enumerable: dataDesc.enumerable !== undefined ? dataDesc.enumerable : true,
        get() { return _reflectApply(origDataGet, this, []); },
        set(v) {
          const valStr = _String(v);
          validateCliContainingStyles(this, false, "replaceNode", null, [valStr]);
          _reflectApply(origDataSet, this, [valStr]);
        },
      });
    }
    for (const m of ["appendData", "insertData", "replaceData", "deleteData"]) {
      const mDesc = _getOwnProp(cdProto, m);
      if (mDesc && typeof mDesc.value === "function" && mDesc.configurable !== false) {
        const origFn = mDesc.value;
        _defineProperty(cdProto, m, {
          configurable: false,
          writable: false,
          enumerable: mDesc.enumerable !== undefined ? mDesc.enumerable : true,
          value() {
            const args = [];
            for (let i = 0; i < arguments.length; i++) args[i] = arguments[i];
            if (m === "deleteData") {
              if (args.length >= 2) {
                const off = _Number(args[0]) >>> 0;
                const cnt = _Number(args[1]) >>> 0;
                args[0] = off;
                args[1] = cnt;
                const cur = origDataGet ? _String(_reflectApply(origDataGet, this, [])) : "";
                const nextText = _reflectApply(_slice, cur, [0, off]) + _reflectApply(_slice, cur, [off + cnt]);
                validateCliContainingStyles(this, false, "replaceNode", null, [nextText]);
              }
              return _reflectApply(origFn, this, args);
            }
            const strIdx = m === "appendData" ? 0 : m === "insertData" ? 1 : 2;
            if (args.length > strIdx) {
              // Coerce all arguments in WebIDL left-to-right order BEFORE reading this.data so
              // hostile valueOf()/toString() hooks cannot mutate this.data or move this node
              // into a <style> element between snapshotting cur and running native origFn.
              let nextText;
              if (m === "appendData") {
                const str = _String(args[0]);
                args[0] = str;
                const cur = origDataGet ? _String(_reflectApply(origDataGet, this, [])) : "";
                nextText = cur + str;
              } else if (m === "insertData") {
                const off = _Number(args[0]) >>> 0;
                const str = _String(args[1]);
                args[0] = off;
                args[1] = str;
                const cur = origDataGet ? _String(_reflectApply(origDataGet, this, [])) : "";
                nextText = _reflectApply(_slice, cur, [0, off]) + str + _reflectApply(_slice, cur, [off]);
              } else {
                const off = _Number(args[0]) >>> 0;
                const cnt = _Number(args[1]) >>> 0;
                const str = _String(args[2]);
                args[0] = off;
                args[1] = cnt;
                args[2] = str;
                const cur = origDataGet ? _String(_reflectApply(origDataGet, this, [])) : "";
                nextText = _reflectApply(_slice, cur, [0, off]) + str + _reflectApply(_slice, cur, [off + cnt]);
              }
              validateCliContainingStyles(this, false, "replaceNode", null, [nextText]);
            }
            return _reflectApply(origFn, this, args);
          },
        });
      }
    }
  }
  const computeCliRangeInsertStyleText = (styleRoot, sc, so, insertedNode) => {
    if (!origNodeFirstChildGet || !origNodeNextSiblingGet) {
      throw new Error("HTMLStyleElement CSS inspection is unavailable in the render host.");
    }
    const insText = readDirectStyleInsertText(insertedNode);
    let out = "";
    if (sc === styleRoot) {
      let cur = _reflectApply(origNodeFirstChildGet, styleRoot, []);
      let idx = 0;
      let placed = false;
      while (cur) {
        if (idx === so) { out += insText; placed = true; }
        if (cur !== insertedNode) {
          const nt = getNodeTypeSafe(cur);
          if (nt === 3 || nt === 4) out += readCharNodeText(cur);
        }
        idx++;
        cur = _reflectApply(origNodeNextSiblingGet, cur, []);
      }
      if (!placed) out += insText;
      return out;
    }
    const scIsDirectChild = getParentNodeSafe(sc) === styleRoot;
    let cur = _reflectApply(origNodeFirstChildGet, styleRoot, []);
    while (cur) {
      const nt = getNodeTypeSafe(cur);
      if (scIsDirectChild && cur === sc) {
        if (nt === 3 || nt === 4) {
          if (cur === insertedNode) {
            out += insText;
          } else {
            const curText = readCharNodeText(cur);
            const off = so < 0 ? 0 : so > curText.length ? curText.length : so;
            out += _reflectApply(_slice, curText, [0, off]) + insText + _reflectApply(_slice, curText, [off]);
          }
        } else if (nt === 7 || nt === 8) {
          out += insText;
        }
      } else if (cur !== insertedNode && (nt === 3 || nt === 4)) {
        out += readCharNodeText(cur);
      }
      cur = _reflectApply(origNodeNextSiblingGet, cur, []);
    }
    return out;
  };
  const computeCliRangeReplaceStyleText = (styleRoot, sc, so, ec, eo, replacementText, omitNode) => {
    if (!origNodeFirstChildGet || !origNodeNextSiblingGet) {
      throw new Error("HTMLStyleElement CSS inspection is unavailable in the render host.");
    }
    const scNt = getNodeTypeSafe(sc);
    const isDirectStart =
      sc === styleRoot ||
      (getParentNodeSafe(sc) === styleRoot && (scNt === 3 || scNt === 4 || scNt === 7 || scNt === 8));
    const directRepl = isDirectStart ? replacementText : "";
    let phase = isCliDescendantOrSelf(sc, styleRoot) ? 0 : 1;
    let out = "";
    const stack = [styleRoot];
    let sp = 1;
    while (sp > 0) {
      const item = stack[--sp];
      if (typeof item === "string") { out += item; continue; }
      if (item === 1) { phase = 1; continue; }
      if (item === 2) { phase = 2; continue; }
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
            out += _reflectApply(_slice, curText, [0, a]) + directRepl + _reflectApply(_slice, curText, [b]);
          }
          phase = 2;
        } else if (item === sc) {
          if (isDirectChild) {
            const a = so < 0 ? 0 : so > curText.length ? curText.length : so;
            out += _reflectApply(_slice, curText, [0, a]) + directRepl;
          }
          phase = 1;
        } else if (item === ec) {
          if (isDirectChild) {
            const b = eo < 0 ? 0 : eo > curText.length ? curText.length : eo;
            out += _reflectApply(_slice, curText, [b]);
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
      const kids = [];
      let cur = _reflectApply(origNodeFirstChildGet, item, []);
      while (cur) {
        kids[kids.length] = cur;
        cur = _reflectApply(origNodeNextSiblingGet, cur, []);
      }
      const seq = [];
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
  const computeCliRangeExtractedDirectText = (ca, sc, so, ec, eo) => {
    if (!origNodeFirstChildGet || !origNodeNextSiblingGet) return "";
    const scNt = getNodeTypeSafe(sc);
    if (sc === ec && (scNt === 3 || scNt === 4)) {
      const t = readCharNodeText(sc);
      const a = so < 0 ? 0 : so > t.length ? t.length : so;
      const b = eo < a ? a : eo > t.length ? t.length : eo;
      return _reflectApply(_slice, t, [a, b]);
    }
    if (!ca) return "";
    let out = "";
    let phase = 0;
    let idx = 0;
    let cur = _reflectApply(origNodeFirstChildGet, ca, []);
    while (cur) {
      if (ca === sc && idx === so) phase = 1;
      if (ca === ec && idx === eo) phase = 2;
      const nt = getNodeTypeSafe(cur);
      if (cur === sc && (nt === 3 || nt === 4)) {
        const t = readCharNodeText(cur);
        const a = so < 0 ? 0 : so > t.length ? t.length : so;
        out += _reflectApply(_slice, t, [a]);
        phase = 1;
      } else if (cur === ec && (nt === 3 || nt === 4)) {
        const t = readCharNodeText(cur);
        const b = eo < 0 ? 0 : eo > t.length ? t.length : eo;
        out += _reflectApply(_slice, t, [0, b]);
        phase = 2;
      } else if (phase === 1 && (nt === 3 || nt === 4)) {
        out += readCharNodeText(cur);
      } else {
        if (isCliDescendantOrSelf(sc, cur)) phase = 1;
        if (isCliDescendantOrSelf(ec, cur)) phase = 2;
      }
      idx++;
      cur = _reflectApply(origNodeNextSiblingGet, cur, []);
    }
    return out;
  };
  const collectCliRangeAffectedStyles = (sc, ec, ca) => {
    const out = [];
    const addFrom = (node) => {
      if (!node) return;
      const list = collectCliContainingStyles(node, true);
      for (let i = 0; i < list.length; i++) {
        if (!hasInCliList(out, list[i])) out[out.length] = list[i];
      }
    };
    addFrom(ca);
    addFrom(sc);
    addFrom(ec);
    return out;
  };
  const guardInsert = (proto, method, allArgs) => {
    if (!proto) return;
    const desc = _getOwnProp(proto, method);
    if (!desc || typeof desc.value !== "function" || desc.configurable === false) return;
    const orig = desc.value;
    const isSiblingOp = method === "before" || method === "after" || method === "replaceWith";
    const isVariadicDomStringOp = method === "append" || method === "prepend" || method === "replaceChildren" || method === "before" || method === "after" || method === "replaceWith";
    const isChildOp = method === "appendChild" || method === "insertBefore" || method === "moveBefore" || method === "replaceChild" || method === "removeChild" || method === "append" || method === "prepend" || method === "replaceChildren";
    _defineProperty(proto, method, {
      configurable: false,
      writable: false,
      enumerable: desc.enumerable !== undefined ? desc.enumerable : true,
      value() {
        let forwarded = null;
        if (isVariadicDomStringOp) {
          forwarded = [];
          for (let i = 0; i < arguments.length; i++) {
            const raw = arguments[i];
            forwarded[i] = getNodeTypeSafe(raw) > 0 ? raw : _String(raw);
          }
        }
        const effectiveArgs = forwarded || arguments;
        if (method !== "removeChild" && method !== "remove" && method !== "insertAdjacentText" && method !== "deleteContents" && method !== "extractContents") {
          const checkCount = allArgs ? effectiveArgs.length : effectiveArgs.length > 0 ? 1 : 0;
          for (let i = 0; i < checkCount; i++) {
            assertNoBlockedNode(effectiveArgs[i]);
            assertSafeInsertedStyles(effectiveArgs[i]);
          }
        }
        if (isChildOp) {
          if (method === "removeChild") {
            if (effectiveArgs.length > 0) validateCliContainingStyles(this, true, "removeChild", effectiveArgs[0], []);
          } else {
            const inserted = [];
            if (method === "appendChild" || method === "insertBefore" || method === "moveBefore" || method === "replaceChild") {
              if (effectiveArgs.length > 0) inserted[0] = effectiveArgs[0];
            } else {
              for (let i = 0; i < effectiveArgs.length; i++) inserted[i] = effectiveArgs[i];
            }
            const ref = method === "insertBefore" || method === "moveBefore" || method === "replaceChild" ? effectiveArgs[1] : null;
            validateCliContainingStyles(this, true, method === "moveBefore" ? "insertBefore" : method, ref, inserted);
          }
        } else if (isSiblingOp) {
          const parent = getParentNodeSafe(this);
          if (parent) {
            const inserted = [];
            for (let i = 0; i < effectiveArgs.length; i++) inserted[i] = effectiveArgs[i];
            validateCliContainingStyles(parent, true, method, this, inserted);
          }
        } else if (method === "remove") {
          const parent = getParentElementSafe(this);
          if (parent) validateCliContainingStyles(parent, true, "replaceWith", this, []);
        } else if (method === "adoptNode") {
          if (effectiveArgs.length > 0) {
            const parent = getParentElementSafe(effectiveArgs[0]);
            if (parent) validateCliContainingStyles(parent, true, "replaceWith", effectiveArgs[0], []);
          }
        } else if (method === "insertNode") {
          if (!origRangeStartContainerGet || !origRangeStartOffsetGet) {
            throw new Error("Range.insertNode CSS inspection is unavailable in the render host.");
          }
          if (arguments.length > 0) {
            let sc = null;
            let so = 0;
            let validRange = false;
            try {
              sc = _reflectApply(origRangeStartContainerGet, this, []);
              so = _Number(_reflectApply(origRangeStartOffsetGet, this, []));
              validRange = true;
            } catch { validRange = false; }
            if (validRange && sc) {
              const targetStyles = collectCliContainingStyles(sc, true);
              for (let i = 0; i < targetStyles.length; i++) {
                assertSafeCliStyleCss(computeCliRangeInsertStyleText(targetStyles[i], sc, so, arguments[0]));
              }
              const movedParent = getParentElementSafe(arguments[0]);
              if (movedParent) {
                const srcStyles = collectCliContainingStyles(movedParent, true);
                for (let i = 0; i < srcStyles.length; i++) {
                  if (!hasInCliList(targetStyles, srcStyles[i])) {
                    assertSafeCliStyleCss(computeCliStyleText(srcStyles[i], movedParent, "replaceWith", arguments[0], []));
                  }
                }
              }
            }
          }
        } else if (method === "deleteContents" || method === "extractContents") {
          if (!origRangeStartContainerGet || !origRangeStartOffsetGet || !origRangeEndContainerGet || !origRangeEndOffsetGet) {
            throw new Error("Range." + method + " CSS inspection is unavailable in the render host.");
          }
          let sc = null;
          let so = 0;
          let ec = null;
          let eo = 0;
          let ca = null;
          let validRange = false;
          try {
            sc = _reflectApply(origRangeStartContainerGet, this, []);
            so = _Number(_reflectApply(origRangeStartOffsetGet, this, []));
            ec = _reflectApply(origRangeEndContainerGet, this, []);
            eo = _Number(_reflectApply(origRangeEndOffsetGet, this, []));
            ca = origRangeCommonAncestorGet ? _reflectApply(origRangeCommonAncestorGet, this, []) : null;
            validRange = true;
          } catch { validRange = false; }
          if (validRange && sc && ec) {
            const styles = collectCliRangeAffectedStyles(sc, ec, ca);
            for (let i = 0; i < styles.length; i++) {
              assertSafeCliStyleCss(computeCliRangeReplaceStyleText(styles[i], sc, so, ec, eo, "", null));
            }
          }
        } else if (method === "surroundContents") {
          if (!origRangeStartContainerGet || !origRangeStartOffsetGet || !origRangeEndContainerGet || !origRangeEndOffsetGet || typeof origRangeToString !== "function") {
            throw new Error("Range.surroundContents CSS inspection is unavailable in the render host.");
          }
          if (arguments.length > 0) {
            let sc = null;
            let so = 0;
            let ec = null;
            let eo = 0;
            let ca = null;
            let rangeText = "";
            let validRange = false;
            try {
              sc = _reflectApply(origRangeStartContainerGet, this, []);
              so = _Number(_reflectApply(origRangeStartOffsetGet, this, []));
              ec = _reflectApply(origRangeEndContainerGet, this, []);
              eo = _Number(_reflectApply(origRangeEndOffsetGet, this, []));
              ca = origRangeCommonAncestorGet ? _reflectApply(origRangeCommonAncestorGet, this, []) : null;
              rangeText = _String(_reflectApply(origRangeToString, this, []));
              validRange = true;
            } catch { validRange = false; }
            if (validRange && sc && ec) {
              const newParent = arguments[0];
              const newParentDirectText = readDirectStyleInsertText(newParent);
              const extractedDirectText = computeCliRangeExtractedDirectText(ca, sc, so, ec, eo);
              if (isStyleNode(newParent)) {
                assertSafeCliStyleCss(rangeText);
                if (extractedDirectText && extractedDirectText !== rangeText) {
                  assertSafeCliStyleCss(extractedDirectText);
                }
                const existingStyleText = readStyleChildText(newParent);
                if (existingStyleText) {
                  assertSafeCliStyleCss(existingStyleText + rangeText);
                  if (extractedDirectText && extractedDirectText !== rangeText) {
                    assertSafeCliStyleCss(existingStyleText + extractedDirectText);
                  }
                }
              }
              const styles = collectCliRangeAffectedStyles(sc, ec, ca);
              for (let i = 0; i < styles.length; i++) {
                assertSafeCliStyleCss(computeCliRangeReplaceStyleText(styles[i], sc, so, ec, eo, "", newParent));
                if (rangeText) assertSafeCliStyleCss(computeCliRangeReplaceStyleText(styles[i], sc, so, ec, eo, rangeText, newParent));
                if (extractedDirectText && extractedDirectText !== rangeText) {
                  assertSafeCliStyleCss(computeCliRangeReplaceStyleText(styles[i], sc, so, ec, eo, extractedDirectText, newParent));
                }
                if (newParentDirectText) {
                  assertSafeCliStyleCss(computeCliRangeReplaceStyleText(styles[i], sc, so, ec, eo, newParentDirectText, newParent));
                  if (rangeText) assertSafeCliStyleCss(computeCliRangeReplaceStyleText(styles[i], sc, so, ec, eo, newParentDirectText + rangeText, newParent));
                  if (extractedDirectText && extractedDirectText !== rangeText) {
                    assertSafeCliStyleCss(computeCliRangeReplaceStyleText(styles[i], sc, so, ec, eo, newParentDirectText + extractedDirectText, newParent));
                  }
                }
              }
              const movedParent = getParentElementSafe(newParent);
              if (movedParent) {
                const srcStyles = collectCliContainingStyles(movedParent, true);
                for (let i = 0; i < srcStyles.length; i++) {
                  if (!hasInCliList(styles, srcStyles[i])) {
                    assertSafeCliStyleCss(computeCliStyleText(srcStyles[i], movedParent, "replaceWith", newParent, []));
                  }
                }
              }
            }
          }
        } else if (method === "insertAdjacentElement" && arguments.length >= 2) {
          const posStr = _String(arguments[0]);
          const posLower = _reflectApply(_toLower, posStr, []);
          if (posLower === "afterbegin") {
            validateCliContainingStyles(this, true, "prepend", null, [arguments[1]]);
          } else if (posLower === "beforeend") {
            validateCliContainingStyles(this, true, "append", null, [arguments[1]]);
          } else if (posLower === "beforebegin" || posLower === "afterend") {
            const parent = getParentElementSafe(this);
            if (parent) validateCliContainingStyles(parent, true, posLower === "beforebegin" ? "before" : "after", this, [arguments[1]]);
          }
          return _reflectApply(orig, this, [posStr, arguments[1]]);
        } else if (method === "insertAdjacentText" && arguments.length >= 2) {
          const posStr = _String(arguments[0]);
          const dataStr = _String(arguments[1]);
          const posLower = _reflectApply(_toLower, posStr, []);
          if (posLower === "afterbegin") {
            validateCliContainingStyles(this, true, "prepend", null, [dataStr]);
          } else if (posLower === "beforeend") {
            validateCliContainingStyles(this, true, "append", null, [dataStr]);
          } else if (posLower === "beforebegin" || posLower === "afterend") {
            const parent = getParentElementSafe(this);
            if (parent) validateCliContainingStyles(parent, true, posLower === "beforebegin" ? "before" : "after", this, [dataStr]);
          }
          return _reflectApply(orig, this, [posStr, dataStr]);
        }
        return _reflectApply(orig, this, forwarded || arguments);
      },
    });
  };
  if (typeof Node !== "undefined") {
    guardInsert(Node.prototype, "appendChild", false);
    guardInsert(Node.prototype, "insertBefore", false);
    guardInsert(Node.prototype, "replaceChild", false);
    guardInsert(Node.prototype, "removeChild", false);
  }
  if (typeof Element !== "undefined") {
    for (const m of ["append", "prepend", "after", "before", "replaceWith", "replaceChildren", "insertAdjacentElement"]) guardInsert(Element.prototype, m, true);
    guardInsert(Element.prototype, "remove", false);
    guardInsert(Element.prototype, "moveBefore", false);
    guardInsert(Element.prototype, "insertAdjacentText", false);
  }
  if (typeof CharacterData !== "undefined") {
    for (const m of ["after", "before", "replaceWith"]) guardInsert(CharacterData.prototype, m, true);
    guardInsert(CharacterData.prototype, "remove", false);
  }
  if (typeof DocumentType !== "undefined") {
    for (const m of ["after", "before", "replaceWith"]) guardInsert(DocumentType.prototype, m, true);
    guardInsert(DocumentType.prototype, "remove", false);
  }
  if (typeof Range !== "undefined") {
    guardInsert(Range.prototype, "insertNode", false);
    guardInsert(Range.prototype, "deleteContents", false);
    guardInsert(Range.prototype, "extractContents", false);
    guardInsert(Range.prototype, "surroundContents", false);
  }
  if (typeof Selection !== "undefined") {
    const delDesc = _getOwnProp(Selection.prototype, "deleteFromDocument");
    if (delDesc && typeof delDesc.value === "function" && delDesc.configurable !== false) {
      const origDeleteFromDoc = delDesc.value;
      _defineProperty(Selection.prototype, "deleteFromDocument", {
        configurable: false,
        writable: false,
        enumerable: delDesc.enumerable !== undefined ? delDesc.enumerable : true,
        value() {
          if (!origSelRangeCountGet || typeof origSelGetRangeAt !== "function" || !origRangeStartContainerGet || !origRangeStartOffsetGet || !origRangeEndContainerGet || !origRangeEndOffsetGet) {
            throw new Error("Selection.deleteFromDocument CSS inspection is unavailable in the render host.");
          }
          let count = 0;
          try { count = _Number(_reflectApply(origSelRangeCountGet, this, [])); } catch { count = 0; }
          for (let rIdx = 0; rIdx < count; rIdx++) {
            let range = null;
            try { range = _reflectApply(origSelGetRangeAt, this, [rIdx]); } catch { range = null; }
            if (!range) continue;
            let sc = null;
            let so = 0;
            let ec = null;
            let eo = 0;
            let ca = null;
            let validRange = false;
            try {
              sc = _reflectApply(origRangeStartContainerGet, range, []);
              so = _Number(_reflectApply(origRangeStartOffsetGet, range, []));
              ec = _reflectApply(origRangeEndContainerGet, range, []);
              eo = _Number(_reflectApply(origRangeEndOffsetGet, range, []));
              ca = origRangeCommonAncestorGet ? _reflectApply(origRangeCommonAncestorGet, range, []) : null;
              validRange = true;
            } catch { validRange = false; }
            if (validRange && sc && ec) {
              const styles = collectCliRangeAffectedStyles(sc, ec, ca);
              for (let i = 0; i < styles.length; i++) {
                assertSafeCliStyleCss(computeCliRangeReplaceStyleText(styles[i], sc, so, ec, eo, "", null));
              }
            }
          }
          return _reflectApply(origDeleteFromDoc, this, arguments);
        },
      });
    }
  }
  if (typeof Document !== "undefined") {
    for (const m of ["append", "prepend", "replaceChildren"]) guardInsert(Document.prototype, m, true);
    guardInsert(Document.prototype, "moveBefore", false);
    guardInsert(Document.prototype, "adoptNode", false);
  }
  if (typeof DocumentFragment !== "undefined") {
    for (const m of ["append", "prepend", "replaceChildren"]) guardInsert(DocumentFragment.prototype, m, true);
    guardInsert(DocumentFragment.prototype, "moveBefore", false);
  }
  if (!Object.prototype.hasOwnProperty.call(globalThis, "__omnisynthClaimStyleCssGuard")) {
    let styleCssGuardClaimed = false;
    const claimStyleCssGuard = Object.freeze((validator) => {
      if (styleCssGuardClaimed) return false;
      styleCssGuardClaimed = true;
      try { Reflect.deleteProperty(globalThis, "__omnisynthClaimStyleCssGuard"); } catch {}
      if (typeof validator === "function") {
        extraStyleCssGuard = validator;
        return true;
      }
      return false;
    });
    _defineProperty(globalThis, "__omnisynthClaimStyleCssGuard", {
      value: claimStyleCssGuard,
      writable: false,
      configurable: true,
      enumerable: false,
    });
  }
  (${installWorkletAddModuleGuard.toString()})(${createWorkletModuleAnalyzer.toString()}, {
    label: "the render host",
    prelude: ${JSON.stringify(`${PRNG(seed)}\n${WORKLET_LOCKDOWN_PRELUDE}`)},
    claimControlGlobal: "__omnisynthClaimWorkletControl",
  });
  if (typeof CSS !== "undefined" && CSS && (typeof CSS === "object" || typeof CSS === "function")) {
    for (const key of ["paintWorklet", "layoutWorklet", "animationWorklet"]) {
      const d = _getOwnProp(CSS, key);
      if (d && d.configurable === false) continue;
      try {
        _defineProperty(CSS, key, { value: undefined, writable: false, configurable: false, enumerable: false });
      } catch {}
    }
  }
})();`;
}

/** The slice of a page the render code uses: evaluate a function with one JSON argument. */
export type RenderPage = Pick<Page, "evaluate"> & { url?: () => string };

const renderPageTokens = new WeakMap<object, string>();
const renderPageOrigins = new WeakMap<object, string>();
const revokedRenderPages = new WeakSet<object>();

/** Associate a per-page capability token (and optional trusted origin) with a RenderPage (Node/Electron host memory only). */
export function registerRenderPageToken(page: RenderPage, token: string, origin?: string): void {
  revokedRenderPages.delete(page as object);
  renderPageTokens.set(page as object, token);
  if (origin) renderPageOrigins.set(page as object, origin);
}

/** Revoke a RenderPage's capability token so no subsequent invokeRender() can deliver it. */
export function revokeRenderPageToken(page: RenderPage): void {
  revokedRenderPages.add(page as object);
  renderPageTokens.delete(page as object);
  renderPageOrigins.delete(page as object);
}

/** Invoke a sealed `window.omnisynthRender` method from the trusted CLI host. */
export function invokeRender<T = unknown>(page: RenderPage, method: string, ...args: unknown[]): Promise<T> {
  if (revokedRenderPages.has(page as object)) {
    return Promise.reject(new Error("render page capability token was revoked"));
  }
  const expectedOrigin = renderPageOrigins.get(page as object);
  if (expectedOrigin && typeof page.url === "function") {
    const currentUrl = page.url();
    if (!isAllowedRenderNavUrl(currentUrl, expectedOrigin)) {
      revokeRenderPageToken(page);
      return Promise.reject(new Error(`render page navigated away from trusted render origin (${currentUrl || "unknown"})`));
    }
  }
  const token = renderPageTokens.get(page as object) ?? "";
  if (expectedOrigin) {
    return page.evaluate(
      ([t, m, a, o]) => {
        const proto = location.protocol;
        if (
          (proto !== "http:" && proto !== "https:") ||
          location.origin !== o ||
          `${proto}//${location.host}` !== o ||
          (location.pathname !== "/" && location.pathname !== "/index.html")
        ) {
          throw new Error("render page navigated away from trusted render origin");
        }
        return window.omnisynthRender.invoke(t as string, m as string, a as unknown[]);
      },
      [token, method, args, expectedOrigin] as const,
    ) as Promise<T>;
  }
  return page.evaluate(
    ([t, m, a]) => window.omnisynthRender.invoke(t as string, m as string, a as unknown[]),
    [token, method, args] as const,
  ) as Promise<T>;
}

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
  return resolveSafeChromiumPath(process.env.OMNISYNTH_CHROMIUM);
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
  const env = resolvePlaywrightBrowsersPath(process.env.PLAYWRIGHT_BROWSERS_PATH);
  const trustedHome = resolveTrustedHomeDir();
  const base =
    env && env !== "0"
      ? env
      : process.platform === "darwin"
        ? join(trustedHome, "Library", "Caches", "ms-playwright")
        : process.platform === "win32"
          ? join(resolveAbsoluteEnvDir(process.env.LOCALAPPDATA) ?? trustedHome, "ms-playwright")
          : join(resolveAbsoluteEnvDir(process.env.XDG_CACHE_HOME) ?? join(trustedHome, ".cache"), "ms-playwright");
  const dir = revision ? join(env === "0" ? join(pkg, ".local-browsers") : base, `${PLAYWRIGHT_BROWSER.replaceAll("-", "_")}-${revision}`) : null;
  return { version, revision, dir, installed: Boolean(dir && existsSync(join(dir, "INSTALLATION_COMPLETE"))) };
}

/** True only for credential-free navigations targeting the local render page itself. */
const MAX_HOST_LOG_CHARS = 1024;
const MAX_HOST_PAGE_ERROR_LOGS = 50;
// Strip C0/C1/BiDi control sequences (including ESC/BEL/OSC/CSI) and collapse CR/LF/LS/PS so untrusted
// pageerror / console-message text cannot inject terminal escape sequences, reorder text, or forge log lines.
export function formatBoundedHostLog(prefix: string, raw: unknown, maxChars = MAX_HOST_LOG_CHARS): string {
  const str = typeof raw === "string" ? raw : String(raw ?? "");
  const cleaned = str
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
  const body = cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
  return `${prefix}${body}`;
}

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
  if (inElectronMain() && !chromiumPath()) {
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
  const launchBrowser = async (
    onServer?: (srv: BrowserServer) => void,
  ): Promise<{ srv: BrowserServer; b: Browser; ctx: Awaited<ReturnType<Browser["newContext"]>> }> => {
    const srv = await chromium.launchServer({
      headless: true,
      executablePath: chromiumPath(),
      env: sanitizedBrowserEnv(),
      args: [
        "--autoplay-policy=no-user-gesture-required",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        "--dns-prefetch-disable",
        "--disable-background-networking",
        // Never allow ambient OS/env proxy settings to route Chromium's Network Service around
        // Node's pinned sample fetch policy or DNS-blocking host-resolver-rules.
        "--no-proxy-server",
        // All external sample fetches are intercepted and served by Node via context.route();
        // prevent Chromium's Network Service from resolving external DNS directly (e.g. via resource hints).
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      ],
    });
    onServer?.(srv);
    try {
      const b = await chromium.connect(srv.wsEndpoint());
      const ctx = await b.newContext({ acceptDownloads: false, serviceWorkers: "block" });
      return { srv, b, ctx };
    } catch (err) {
      try {
        srv.process().kill("SIGKILL");
      } catch {
        /* ignore */
      }
      throw err;
    }
  };
  let context: Awaited<ReturnType<Browser["newContext"]>> | undefined;
  try {
    // launchServer keeps a handle on the Chromium process so a hung close can be killed.
    const launched = await launchBrowser();
    chromiumServer = launched.srv;
    browser = launched.b;
    context = launched.ctx;
  } catch (error) {
    chromiumServer?.process().kill("SIGKILL");
    server.close();
    throw new Error(`could not launch headless Chromium (${(error as Error).message.split("\n")[0]}). Install it with: omnisynth setup, or set OMNISYNTH_CHROMIUM to a Chrome/Chromium binary.`);
  }
  const hostAbort = new AbortController();
  try {
    const fetchBudget = createFetchMemoryBudget({
      maxTotalRequests: DEFAULT_SESSION_MAX_REQUESTS,
      maxTotalBytes: DEFAULT_SESSION_MAX_BYTES,
      maxNegativeWrites: DEFAULT_SESSION_MAX_NEGATIVE_WRITES,
    });
    const stats: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    const recordFailure = (msg: string) => {
      if (stats.failures.length < MAX_CACHE_STATS_ENTRIES) stats.failures.push(sanitizeCliText(msg, 512));
    };
    let hostEventLogs = 0;
    const logBoundedEvent = (prefix: string, raw: unknown) => {
      if (hostEventLogs >= MAX_HOST_PAGE_ERROR_LOGS) return;
      hostEventLogs++;
      log(formatBoundedHostLog(prefix, raw));
    };
    const wireContext = async (ctx: Awaited<ReturnType<Browser["newContext"]>>) => {
      await ctx.addInitScript({ content: initScript(opts.seed ?? 0) });
      // Defense in depth beside the render page's CSP: block WebSockets so untrusted code cannot bypass route() or --offline.
      await ctx.routeWebSocket("**/*", (ws) => {
        recordFailure(`${ws.url()} (blocked: WebSockets are not allowed in the render host)`);
        logBoundedEvent("websocket blocked: ", ws.url());
        void ws.close({ code: 1008, reason: "WebSockets are blocked in the render host" });
      });
      await ctx.route("**/*", async (route) => {
        const req = route.request();
        const url = req.url();
        const action = classifyRenderRoute(url, req.method(), origin, req.isNavigationRequest());
        if (action === "continue") return route.continue();
        if (action === "abort") return route.abort();
        const blocked = allowUrl(url);
        if (blocked) {
          recordFailure(`${url} (blocked: ${blocked})`);
          logBoundedEvent("asset blocked: ", `${url} (${blocked})`);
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
          logBoundedEvent("asset unavailable: ", (error as Error).message);
          await route.abort("internetdisconnected");
        }
      });
    };
    await wireContext(context);
    const openPage = async () => {
      const page = await context!.newPage();
      let initialLoadSeen = false;
      page.on("dialog", (dialog) => void dialog.dismiss().catch(() => {}));
      page.on("popup", (popup) => void popup.close().catch(() => {}));
      let pageErrorLogs = 0;
      page.on("download", (download) => {
        recordFailure(`${download.url()} (blocked: downloads are not allowed in the render host)`);
        logBoundedEvent("download blocked: ", download.suggestedFilename());
        void download.cancel().catch(() => {});
      });
      page.on("pageerror", (error) => {
        if (pageErrorLogs >= MAX_HOST_PAGE_ERROR_LOGS) return;
        pageErrorLogs++;
        log(formatBoundedHostLog("page error: ", error.message));
      });
      // Playwright's context.route() uses CDP Fetch and does not intercept blob:/data: top-level
      // navigations; immediately revoke the host token and tear down the page if untrusted code
      // navigates away (or reloads/navigates again after initial render-page load).
      page.on("framenavigated", (frame) => {
        const navUrl = frame.url();
        const isInitialMainLoad = !initialLoadSeen && frame === page.mainFrame() && isAllowedRenderNavUrl(navUrl, origin);
        if (isInitialMainLoad) {
          initialLoadSeen = true;
          return;
        }
        revokeRenderPageToken(page);
        recordFailure(`${navUrl} (blocked: navigation is not allowed in the render host)`);
        logBoundedEvent("navigation blocked: ", navUrl);
        void page.close({ runBeforeUnload: false }).catch(() => {});
      });
      await page.goto(`${origin}/index.html`);
      initialLoadSeen = true;
      await page.waitForFunction(() => document.title === "omnisynth-render-ready", undefined, { timeout: 30000 });
      if (!isAllowedRenderNavUrl(page.url(), origin)) {
        await page.close({ runBeforeUnload: false }).catch(() => {});
        throw new Error(`render page navigated to unexpected URL during startup: ${page.url()}`);
      }
      const hostToken = randomBytes(24).toString("hex");
      registerRenderPageToken(page, hostToken, origin);
      await page.evaluate((t) => window.omnisynthRender.init(t), hostToken);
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
    const bounded = async <T>(p: Promise<T>, ms: number): Promise<{ ok: true; value: T } | { ok: false }> => {
      let t: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          p.then((value) => ({ ok: true as const, value })),
          new Promise<{ ok: false }>((r) => {
            t = setTimeout(() => r({ ok: false }), ms);
          }),
        ]);
      } finally {
        clearTimeout(t);
      }
    };
    let current: Page = await openPage();
    const host: RenderHost = {
      page: current,
      stats,
      async fresh() {
        if (used) {
          const old = current;
          revokeRenderPageToken(old);
          // Tear down `old` under a strict timeout BEFORE/alongside opening a fresh page so a
          // deferred timer (`setTimeout(() => { while (true) {} }, 20)`) left behind by the
          // previous evaluation cannot wedge `old.close()` or `openPage()` indefinitely.
          const closed = await bounded(old.close({ runBeforeUnload: false }).catch(() => {}), 3000);
          const next = closed.ok ? await bounded(openPage().catch(() => null), 15_000) : { ok: false as const };
          if (next.ok && next.value) {
            host.page = current = next.value;
          } else {
            await host.recover();
          }
        }
        used = true;
        return host.page;
      },
      async recover() {
        // Abandon a page whose evaluation timed out: it may still be wedged in a tight JS loop.
        // Bound both page replacement and teardown so a wedged Chromium process cannot hang past
        // the CLI watchdog; fall back to SIGKILL + fresh browser relaunch if recovery stalls.
        const old = current;
        revokeRenderPageToken(old);
        const closed = await bounded(old.close({ runBeforeUnload: false }).catch(() => {}), 3000);
        const nextPage = closed.ok ? await bounded(openPage().catch(() => null), 10000) : { ok: false as const };
        if (nextPage.ok && nextPage.value) {
          host.page = current = nextPage.value;
          used = false;
          return;
        }
        // Browser/renderer wedged: kill Chromium and relaunch a clean browser context under a bounded timeout.
        const killServer = (srv: BrowserServer | undefined) => {
          try {
            srv?.process().kill("SIGKILL");
          } catch {
            /* ignore */
          }
        };
        killServer(chromiumServer);
        chromiumServer = undefined;
        browser = undefined;
        context = undefined;
        let pendingSrv: BrowserServer | undefined;
        let timedOut = false;
        const relaunchStep = (async () => {
          const relaunched = await launchBrowser((srv) => {
            pendingSrv = srv;
            if (timedOut) killServer(srv);
          });
          if (timedOut) {
            killServer(relaunched.srv);
            return null;
          }
          await wireContext(relaunched.ctx);
          if (timedOut) {
            killServer(relaunched.srv);
            return null;
          }
          chromiumServer = relaunched.srv;
          browser = relaunched.b;
          context = relaunched.ctx;
          const freshPage = await openPage();
          return freshPage;
        })();
        const relaunchRes = await bounded(relaunchStep, 20_000);
        if (!relaunchRes.ok || !relaunchRes.value) {
          timedOut = true;
          killServer(pendingSrv);
          killServer(chromiumServer);
          chromiumServer = undefined;
          browser = undefined;
          context = undefined;
          throw new Error("render host recovery timed out while relaunching Chromium");
        }
        host.page = current = relaunchRes.value;
        used = false;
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
      const b64 = await invokeRender<string>(page, "chunk", id, c, start, length);
      if (typeof b64 !== "string") throw new Error("render page returned non-string audio chunk");
      const maxB64Len = Math.ceil((length * 4) / 3) * 4 + 4;
      if (b64.length > maxB64Len) throw new Error(`render page audio chunk exceeds expected size (${b64.length} > ${maxB64Len})`);
      const bytes = new Uint8Array(Buffer.from(b64, "base64"));
      if (bytes.byteLength !== length * 4) {
        throw new Error(`render page audio chunk byte length mismatch (got ${bytes.byteLength}, expected ${length * 4})`);
      }
      const view = new Float32Array(bytes.buffer, bytes.byteOffset, length);
      for (let i = 0; i < length; i++) {
        out[start + i] = clampFiniteSample(view[i]);
      }
    }
    channels.push(out);
  }
  return channels;
}
