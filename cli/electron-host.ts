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
import type { BrowserWindow as ElectronWindow, Session } from "electron";
import { cachedFetch, type CacheStats } from "./samples.ts";
import { ensureRenderPage, initScript, serve, type HostOptions, type RenderHost, type RenderPage } from "./browser.ts";

/** Run `fn(arg)` in the page and return its (awaited) result, preserving page-side error messages. */
function evaluator(win: ElectronWindow): RenderPage {
  const evaluate = async (fn: unknown, arg?: unknown) => {
    if (win.isDestroyed()) throw new Error("render page was closed");
    const call = `(${String(fn)})(${arg === undefined ? "" : JSON.stringify(arg)})`;
    const script = `Promise.resolve().then(() => ${call}).then((value) => ({ ok: true, value }), (error) => ({ ok: false, error: String((error && error.message) || error) }))`;
    const r = (await win.webContents.executeJavaScript(script, true)) as { ok: boolean; value?: unknown; error?: string };
    if (!r.ok) throw new Error(r.error ?? "page evaluation failed");
    return r.value;
  };
  return { evaluate } as unknown as RenderPage;
}

export async function openElectronRenderHost(opts: HostOptions = {}): Promise<RenderHost> {
  const log = opts.log ?? (() => {});
  const { app, BrowserWindow, net, session } = await import("electron");
  await app.whenReady();
  await ensureRenderPage(log);
  const { server, origin } = await serve(initScript(opts.seed ?? 0));
  const stats: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
  // In-memory partition: nothing is written to the app's profile.
  const ses: Session = session.fromPartition(`omnisynth-cli-render-${process.pid}-${new URL(origin).port}`);
  const handler = async (request: Request): Promise<Response> => {
    const url = request.url;
    if (new URL(url).origin === origin) return net.fetch(request, { bypassCustomProtocolHandlers: true });
    // Same as the Playwright host (route.abort): a network error, not an HTTP response.
    if (request.method !== "GET") return Response.error();
    const blocked = opts.allowUrl?.(url);
    if (blocked) {
      stats.failures.push(`${url} (blocked: ${blocked})`);
      log(`asset blocked: ${url} (${blocked})`);
      return Response.error();
    }
    try {
      const entry = await cachedFetch(url, Boolean(opts.offline), stats);
      return new Response(new Uint8Array(entry.body), { status: entry.status, headers: { "Content-Type": entry.contentType, "Access-Control-Allow-Origin": "*" } });
    } catch (error) {
      log(`asset unavailable: ${(error as Error).message}`);
      return Response.error();
    }
  };
  ses.protocol.handle("http", handler);
  ses.protocol.handle("https", handler);

  const windows = new Set<ElectronWindow>();
  const openPage = async (): Promise<ElectronWindow> => {
    const win = new BrowserWindow({
      show: false,
      width: 640,
      height: 480,
      webPreferences: { session: ses, backgroundThrottling: false, contextIsolation: true, sandbox: true, nodeIntegration: false, autoplayPolicy: "no-user-gesture-required" },
    });
    windows.add(win);
    win.on("closed", () => windows.delete(win));
    win.webContents.on("console-message", (event) => {
      const e = event as unknown as { level?: string; message?: string };
      if (e.level === "error") log(`page error: ${e.message ?? ""}`);
    });
    await win.loadURL(`${origin}/index.html`);
    const page = evaluator(win);
    const deadline = Date.now() + 30000;
    while ((await win.webContents.executeJavaScript("document.title", true)) !== "omnisynth-render-ready") {
      if (Date.now() > deadline) throw new Error("render page did not become ready within 30 s");
      await new Promise((r) => setTimeout(r, 25));
    }
    await page.evaluate(() => window.omnisynthRender.init());
    return win;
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
      page: evaluator(current),
      stats,
      async fresh() {
        if (used) {
          const old = current;
          current = await openPage();
          host.page = evaluator(current);
          destroy(old);
        }
        used = true;
        return host.page;
      },
      async recover() {
        const old = current;
        current = await openPage();
        host.page = evaluator(current);
        used = false;
        destroy(old);
      },
      async close() {
        await Promise.all([...windows].map(closeWindow));
        ses.protocol.unhandle("http");
        ses.protocol.unhandle("https");
        server.closeAllConnections();
        server.close();
      },
    };
    return host;
  } catch (error) {
    for (const win of windows) destroy(win);
    ses.protocol.unhandle("http");
    ses.protocol.unhandle("https");
    server.closeAllConnections();
    server.close();
    throw error;
  }
}
