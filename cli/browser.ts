/**
 * Headless Chromium host for the render page. Builds cli/render-page with
 * Vite when the build is missing or stale, serves it on 127.0.0.1, launches
 * Playwright's Chromium, seeds Math.random (main thread and AudioWorklets)
 * for deterministic output, and routes every external request through the
 * sample cache.
 */
import { createServer, type Server } from "node:http";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserServer, type Page } from "playwright-core";
import { cachedFetch, type CacheStats } from "./samples.ts";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE_SRC = join(ROOT, "cli", "render-page");
const PAGE_OUT = join(ROOT, "dist-cli", "render-page");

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
  if (!building) {
    building = (async () => {
      const built = join(PAGE_OUT, "index.html");
      const sources = [PAGE_SRC, join(ROOT, "src", "engine"), join(ROOT, "package.json"), join(ROOT, "bun.lock"), join(ROOT, "vite.cli-render.config.ts")];
      const stale = !existsSync(built) || Math.max(...sources.map(newestMtime)) > statSync(built).mtimeMs;
      if (!stale) return;
      log("building headless render page (one time)…");
      const { build } = await import("vite");
      await build({ configFile: join(ROOT, "vite.cli-render.config.ts"), root: PAGE_SRC, logLevel: "error" });
    })().catch((error) => {
      building = null;
      throw error;
    });
  }
  return building;
}

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm" };

function serve(): Promise<{ server: Server; origin: string }> {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    const file = resolve(PAGE_OUT, "." + (path === "/" ? "/index.html" : path));
    if (!file.startsWith(PAGE_OUT + sep) || !existsSync(file) || statSync(file).isDirectory()) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader("Content-Type", MIME[extname(file)] ?? "application/octet-stream");
    res.end(readFileSync(file));
  });
  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return fail(new Error("no server address"));
      ok({ server, origin: `http://127.0.0.1:${address.port}` });
    });
  });
}

/**
 * Seeded Math.random. Installed before any page script runs and prepended to
 * every AudioWorklet module (each OfflineAudioContext gets a fresh worklet
 * scope, so worklet randomness restarts from the seed per render).
 */
const PRNG = (seed: number) => `(()=>{let s=${seed >>> 0}||0x9e3779b9;const r=()=>{s=(s+0x6D2B79F5)|0;let t=Math.imul(s^(s>>>15),1|s);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};Math.random=r;globalThis.__omnisynthReseed=(n)=>{s=(n>>>0)||0x9e3779b9;};})();`;

function initScript(seed: number): string {
  return `${PRNG(seed)}
(() => {
  const proto = globalThis.AudioWorklet && AudioWorklet.prototype;
  if (!proto || proto.__omnisynthPatched) return;
  const add = proto.addModule;
  proto.addModule = async function (url, options) {
    try {
      const source = await (await fetch(url)).text();
      const prelude = ${JSON.stringify(PRNG(seed))};
      const blob = new Blob([prelude + "\\n" + source], { type: "text/javascript" });
      const patched = URL.createObjectURL(blob);
      return await add.call(this, patched, options);
    } catch (error) {
      return add.call(this, url, options);
    }
  };
  proto.__omnisynthPatched = true;
})();`;
}

export interface RenderHost {
  page: Page;
  stats: CacheStats;
  /**
   * Replace the page with a fresh one. Superdough keeps module state (noise
   * buffers, node pools, reverb buses) that would make a second render in the
   * same page draw different random numbers, so every render starts fresh.
   */
  fresh(): Promise<Page>;
  /** Replace a page whose work timed out with a fresh one. */
  recover(): Promise<void>;
  close(): Promise<void>;
}

export interface HostOptions {
  seed?: number;
  offline?: boolean;
  log?: (message: string) => void;
}

function chromiumPath(): string | undefined {
  return process.env.OMNISYNTH_CHROMIUM || undefined;
}

export async function openRenderHost(opts: HostOptions = {}): Promise<RenderHost> {
  const log = opts.log ?? (() => {});
  await ensureRenderPage(log);
  const { server, origin } = await serve();
  let browser: Browser | undefined;
  let chromiumServer: BrowserServer | undefined;
  try {
    // launchServer keeps a handle on the Chromium process so a hung close can be killed.
    chromiumServer = await chromium.launchServer({
      headless: true,
      executablePath: chromiumPath(),
      args: ["--autoplay-policy=no-user-gesture-required", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"],
    });
    browser = await chromium.connect(chromiumServer.wsEndpoint());
  } catch (error) {
    chromiumServer?.process().kill("SIGKILL");
    server.close();
    throw new Error(`could not launch headless Chromium (${(error as Error).message.split("\n")[0]}). Install it with: bunx playwright-core install chromium-headless-shell, or set OMNISYNTH_CHROMIUM to a Chrome/Chromium binary.`);
  }
  try {
    const context = await browser.newContext();
    const stats: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    await context.addInitScript({ content: initScript(opts.seed ?? 0) });
    await context.route("**/*", async (route) => {
      const url = route.request().url();
      if (url.startsWith(origin) || url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
      if (!/^https?:/.test(url) || route.request().method() !== "GET") return route.abort();
      try {
        const entry = await cachedFetch(url, Boolean(opts.offline), stats);
        await route.fulfill({ status: entry.status, contentType: entry.contentType, body: entry.body, headers: { "Access-Control-Allow-Origin": "*" } });
      } catch (error) {
        log(`asset unavailable: ${(error as Error).message}`);
        await route.abort("internetdisconnected");
      }
    });
    const openPage = async () => {
      const page = await context.newPage();
      page.on("pageerror", (error) => log(`page error: ${error.message}`));
      await page.goto(`${origin}/index.html`);
      await page.waitForFunction(() => document.title === "omnisynth-render-ready", undefined, { timeout: 30000 });
      await page.evaluate(() => window.omnisynthRender.init());
      return page;
    };
    let used = false;
    const shutdown = async () => {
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
    const host: RenderHost = {
      page: await openPage(),
      stats,
      async fresh() {
        if (used) {
          const old = host.page;
          host.page = await openPage();
          await old.close().catch(() => {});
        }
        used = true;
        return host.page;
      },
      async recover() {
        // Abandon a page whose evaluation timed out: it may still be rendering.
        const old = host.page;
        host.page = await openPage();
        used = false;
        await old.close({ runBeforeUnload: false }).catch(() => {});
      },
      close: shutdown,
    };
    return host;
  } catch (error) {
    await browser?.close().catch(() => {});
    chromiumServer?.process().kill("SIGKILL");
    server.close();
    throw error;
  }
}

/** Pull a rendered result out of the page as Float32 channels (chunked base64). */
export async function fetchChannels(page: Page, id: string, frames: number): Promise<Float32Array[]> {
  const channels: Float32Array[] = [];
  const chunkFrames = 1 << 20;
  for (let c = 0; c < 2; c++) {
    const out = new Float32Array(frames);
    for (let start = 0; start < frames; start += chunkFrames) {
      const length = Math.min(chunkFrames, frames - start);
      const b64 = await page.evaluate(([i, ch, s, l]) => window.omnisynthRender.chunk(i as string, ch as number, s as number, l as number), [id, c, start, length] as const);
      const bytes = new Uint8Array(Buffer.from(b64, "base64"));
      out.set(new Float32Array(bytes.buffer, 0, bytes.byteLength / 4), start);
    }
    channels.push(out);
  }
  return channels;
}
