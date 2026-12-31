/**
 * Render host for the CLI bundled inside OmniSynth.app. The CLI runs in the
 * app's Electron main process (`OmniSynth --omnisynth-cli …`, see
 * electron/main.ts), so the render page is hosted in a hidden BrowserWindow on
 * the app's own Chromium: no Playwright, no browser download, no system Node.
 *
 * Same contract as the Playwright host in browser.ts: a seeded Math.random
 * before any page script (inlined into the served index.html), every external
 * request answered from the sample cache (session protocol handlers), and a
 * fresh page per render.
 */
import { randomBytes } from "node:crypto";
import type { BrowserWindow as ElectronWindow, Session } from "electron";
import {
  buildBudgetedResponse,
  createFetchMemoryBudget,
  DEFAULT_SESSION_MAX_BYTES,
  DEFAULT_SESSION_MAX_NEGATIVE_WRITES,
  DEFAULT_SESSION_MAX_REQUESTS,
} from "../shared/net.ts";
import { sanitizeCliText } from "../shared/sanitize.ts";
import { cachedFetch, MAX_CACHE_STATS_ENTRIES, renderUrlPolicy, userHttpOrigins, userInternalOrigins, type CacheStats } from "./samples.ts";
import { ensureRenderPage, formatBoundedHostLog, initScript, isAllowedRenderNavUrl, registerRenderPageToken, revokeRenderPageToken, serve, type HostOptions, type RenderHost, type RenderPage } from "./browser.ts";

const ALLOWED_RENDER_REQUEST_SCHEMES = new Set(["http:", "https:", "data:", "blob:", "about:"]);

/** Allowlist network/resource schemes for the hidden Electron render host session. */
export function isAllowedRenderRequestUrl(url: string): boolean {
  const parsed = URL.parse(url);
  return parsed !== null && ALLOWED_RENDER_REQUEST_SCHEMES.has(parsed.protocol);
}

/**
 * Build an async IIFE script for `webContents.executeJavaScript` whose envelope uses
 * null-prototype object literals and prototype-free string coercion so untrusted page
 * code cannot hijack resolution via `Object.prototype.then` or break error reporting by
 * clobbering `globalThis.String`.
 */
export function buildEvaluatorScript(fn: unknown, arg?: unknown): string {
  const call = `(${String(fn)})(${arg === undefined ? "" : JSON.stringify(arg)})`;
  return `(async () => { try { return { __proto__: null, ok: true, value: await (${call}) }; } catch (error) { let msg = "page evaluation failed"; try { const raw = error && typeof error === "object" && "message" in error && error.message != null ? error.message : error; msg = typeof raw === "string" ? raw : "" + raw; } catch {} return { __proto__: null, ok: false, error: msg }; } })()`;
}

/** Sanitize untrusted render-page error strings before surfacing them to CLI callers or logs. */
export function sanitizeRenderHostError(rawErr: unknown): string {
  const text = typeof rawErr === "string" ? rawErr : "page evaluation failed";
  return sanitizeCliText(text, 4000) || "page evaluation failed";
}

/** Run `fn(arg)` in the page and return its (awaited) result, preserving page-side error messages. */
function evaluator(win: ElectronWindow): RenderPage {
  const evaluate = async (fn: unknown, arg?: unknown) => {
    if (win.isDestroyed()) throw new Error("render page was closed");
    const script = buildEvaluatorScript(fn, arg);
    const r = (await win.webContents.executeJavaScript(script, true)) as { ok: boolean; value?: unknown; error?: string };
    if (!r || !r.ok) {
      throw new Error(sanitizeRenderHostError(r?.error));
    }
    return r.value;
  };
  const url = () => (win.isDestroyed() ? "" : win.webContents.getURL());
  return { evaluate, url } as unknown as RenderPage;
}

export async function openElectronRenderHost(opts: HostOptions = {}): Promise<RenderHost> {
  const log = opts.log ?? (() => {});
  const { app, BrowserWindow, net, session } = await import("electron");
  await app.whenReady();
  await ensureRenderPage(log);
  const userSources = opts.userSources ?? [];
  const allowUrl = opts.allowUrl ?? renderUrlPolicy(userSources);
  const internalOrigins = userInternalOrigins(userSources);
  const { server, origin } = await serve(initScript(opts.seed ?? 0), { allowHttpOrigins: userHttpOrigins(userSources) });
  const stats: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
  const recordFailure = (msg: string) => {
    if (stats.failures.length < MAX_CACHE_STATS_ENTRIES) stats.failures.push(sanitizeCliText(msg, 512));
  };
  // In-memory partition: nothing is written to the app's profile.
  const ses: Session = session.fromPartition(`omnisynth-cli-render-${process.pid}-${new URL(origin).port}`);
  await ses.clearStorageData({
    storages: ["serviceworkers", "cookies", "filesystem", "indexdb", "localstorage", "cachestorage", "websql"],
  });
  const fetchBudget = createFetchMemoryBudget({
    maxTotalRequests: DEFAULT_SESSION_MAX_REQUESTS,
    maxTotalBytes: DEFAULT_SESSION_MAX_BYTES,
    maxNegativeWrites: DEFAULT_SESSION_MAX_NEGATIVE_WRITES,
  });
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  ses.setBluetoothPairingHandler?.((_details, callback) => callback({ confirmed: false }));
  let hostEventLogs = 0;
  const logBoundedEvent = (prefix: string, raw: unknown) => {
    if (hostEventLogs >= 50) return;
    hostEventLogs++;
    log(formatBoundedHostLog(prefix, raw));
  };
  const onWillDownload = (event: Electron.Event, item: Electron.DownloadItem) => {
    event.preventDefault();
    item.cancel();
    recordFailure(`${item.getURL()} (blocked: downloads are not allowed in the render host)`);
    logBoundedEvent("download blocked: ", item.getFilename());
  };
  ses.on("will-download", onWillDownload);
  // Defense in depth beside the render page's CSP: allow only explicit http(s)/data/blob/about schemes.
  ses.webRequest.onBeforeRequest((details, callback) => {
    const protocol = URL.parse(details.url)?.protocol;
    // Allow Chromium's synthetic error-page scheme without attributing it to sample failures,
    // while strictly blocking chrome:, devtools:, chrome-extension:, ws:, file:, ftp:, etc.
    if (protocol === "chrome-error:") {
      callback({});
      return;
    }
    if (!isAllowedRenderRequestUrl(details.url)) {
      recordFailure(`${details.url} (blocked: protocol is not allowed in the render host)`);
      logBoundedEvent("request blocked: ", details.url);
      callback({ cancel: true });
      return;
    }
    callback({});
  });
  const handler = async (request: Request): Promise<Response> => {
    const url = request.url;
    const parsed = URL.parse(url);
    if (!parsed || parsed.username || parsed.password) return Response.error();
    if (parsed.origin === origin) {
      if (request.method !== "GET" && request.method !== "HEAD") return Response.error();
      return net.fetch(request, { bypassCustomProtocolHandlers: true });
    }
    // Same as the Playwright host (route.abort): a network error, not an HTTP response.
    if (request.method !== "GET" || request.mode === "navigate" || request.destination === "document" || request.destination === "iframe") {
      return Response.error();
    }
    const blocked = allowUrl(url);
    if (blocked) {
      recordFailure(`${url} (blocked: ${blocked})`);
      logBoundedEvent("asset blocked: ", `${url} (${blocked})`);
      return Response.error();
    }
    try {
      const allowInternal = internalOrigins.has(parsed.origin.toLowerCase());
      const entry = await cachedFetch(url, Boolean(opts.offline), stats, {
        allowInternal,
        budget: fetchBudget,
        signal: request.signal,
      });
      return buildBudgetedResponse(
        {
          status: entry.status,
          headers: {
            "Content-Type": entry.contentType,
            "Access-Control-Allow-Origin": origin,
            "X-Content-Type-Options": "nosniff",
          },
          body: entry.body,
          release: entry.release ?? (() => {}),
        },
        "GET",
        request.signal,
      );
    } catch (error) {
      logBoundedEvent("asset unavailable: ", (error as Error).message);
      return Response.error();
    }
  };
  ses.protocol.handle("http", handler);
  ses.protocol.handle("https", handler);

  const windows = new Set<ElectronWindow>();
  const openPage = async (): Promise<{ win: ElectronWindow; page: RenderPage }> => {
    const win = new BrowserWindow({
      show: false,
      width: 640,
      height: 480,
      webPreferences: { session: ses, backgroundThrottling: false, contextIsolation: true, sandbox: true, nodeIntegration: false, autoplayPolicy: "no-user-gesture-required" },
    });
    windows.add(win);
    win.on("closed", () => windows.delete(win));
    win.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-attach-webview", (event) => event.preventDefault());
    let initialLoadCompleted = false;
    let boundPage: RenderPage | null = null;
    const teardownOnNav = () => {
      if (boundPage) revokeRenderPageToken(boundPage);
      if (!win.isDestroyed()) win.destroy();
    };
    win.webContents.on("will-navigate", (event, navUrl) => {
      if (initialLoadCompleted || !isAllowedRenderNavUrl(navUrl, origin)) {
        event.preventDefault();
        if (initialLoadCompleted) teardownOnNav();
      }
    });
    win.webContents.on("will-redirect", (event, navUrl) => {
      if (initialLoadCompleted || !isAllowedRenderNavUrl(navUrl, origin)) {
        event.preventDefault();
        if (initialLoadCompleted) teardownOnNav();
      }
    });
    // Electron's `will-frame-navigate` delivers a single Event<WebContentsWillFrameNavigateEventParams> object (`details.url` + `details.preventDefault()`).
    win.webContents.on("will-frame-navigate", (details) => {
      if (initialLoadCompleted || !details.isMainFrame || !isAllowedRenderNavUrl(details.url, origin)) {
        details.preventDefault();
        if (initialLoadCompleted) teardownOnNav();
      }
    });
    win.webContents.on("did-navigate", (_event, navUrl) => {
      if (initialLoadCompleted || !isAllowedRenderNavUrl(navUrl, origin)) {
        teardownOnNav();
      }
    });
    let pageErrorLogs = 0;
    win.webContents.on("console-message", (event) => {
      const e = event as unknown as { level?: string; message?: string };
      if (e.level === "error") {
        if (pageErrorLogs >= 50) return;
        pageErrorLogs++;
        log(formatBoundedHostLog("page error: ", e.message ?? ""));
      }
    });
    await win.loadURL(`${origin}/index.html`);
    initialLoadCompleted = true;
    const page = evaluator(win);
    boundPage = page;
    const deadline = Date.now() + 30000;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        destroy(win);
        throw new Error("render page did not become ready within 30 s");
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const title = await Promise.race([
        win.webContents.executeJavaScript("document.title", true).catch(() => null),
        new Promise<null>((r) => {
          timer = setTimeout(() => r(null), remaining);
        }),
      ]);
      clearTimeout(timer);
      if (title === "omnisynth-render-ready") break;
      if (Date.now() > deadline) {
        destroy(win);
        throw new Error("render page did not become ready within 30 s");
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    const hostToken = randomBytes(24).toString("hex");
    registerRenderPageToken(page, hostToken, origin);
    await page.evaluate((t) => window.omnisynthRender.init(t), hostToken);
    return { win, page };
  };
  const destroy = (win: ElectronWindow) => {
    if (!win.isDestroyed()) win.destroy();
  };
  /** Destroy a window and wait (bounded) until Electron reports it closed, so exit never races renderer teardown. */
  const closeWindow = (win: ElectronWindow) =>
    new Promise<void>((resolve) => {
      if (win.isDestroyed()) return resolve();
      const timer = setTimeout(resolve, 3000);
      win.once("closed", () => {
        clearTimeout(timer);
        resolve();
      });
      win.destroy();
    });

  try {
    let current = await openPage();
    let used = false;
    const host: RenderHost = {
      page: current.page,
      stats,
      async fresh() {
        if (used) {
          const old = current.win;
          revokeRenderPageToken(current.page);
          // Destroy the previous window BEFORE opening the replacement so a deferred infinite loop
          // in the old same-origin renderer process cannot hang `openPage()`.
          destroy(old);
          try {
            current = await openPage();
          } catch (error) {
            await host.recover().catch(() => {});
            throw error;
          }
          host.page = current.page;
        }
        used = true;
        return host.page;
      },
      async recover() {
        const old = current.win;
        revokeRenderPageToken(current.page);
        destroy(old);
        current = await openPage();
        host.page = current.page;
        used = false;
      },
      async close() {
        await Promise.all([...windows].map(closeWindow));
        ses.removeListener("will-download", onWillDownload);
        ses.webRequest.onBeforeRequest(null);
        ses.protocol.unhandle("http");
        ses.protocol.unhandle("https");
        server.closeAllConnections();
        server.close();
      },
    };
    return host;
  } catch (error) {
    for (const win of windows) destroy(win);
    ses.removeListener("will-download", onWillDownload);
    ses.webRequest.onBeforeRequest(null);
    ses.protocol.unhandle("http");
    ses.protocol.unhandle("https");
    server.closeAllConnections();
    server.close();
    throw error;
  }
}
