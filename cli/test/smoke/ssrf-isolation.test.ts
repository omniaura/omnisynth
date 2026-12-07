// Regression tests for headless CLI render-host SSRF, WebRTC, primordial, and OOM isolation.
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { openRenderHost } from "../../browser.ts";
import { checkStrudel } from "../../render.ts";
import { urlPolicy } from "../../samples.ts";

let httpHits = 0;
let wsHits = 0;
let allowedHits = 0;

const internalServer = createServer((_req, res) => {
  httpHits++;
  res.setHeader("Content-Type", "text/plain");
  res.end("INTERNAL-SECRET-DATA");
});
internalServer.on("upgrade", (_req, sock) => {
  wsHits++;
  sock.destroy();
});

const sampleServer = createServer((req, res) => {
  allowedHits++;
  if (req.url === "/strudel.json") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ _base: `http://127.0.0.1:${samplePort}/`, testkick: "kick.wav" }));
    return;
  }
  res.statusCode = 404;
  res.end();
});

let internalPort = 0;
let samplePort = 0;

before(async () => {
  await new Promise<void>((ok) => internalServer.listen(0, "127.0.0.1", ok));
  internalPort = (internalServer.address() as { port: number }).port;
  await new Promise<void>((ok) => sampleServer.listen(0, "127.0.0.1", ok));
  samplePort = (sampleServer.address() as { port: number }).port;
});

after(() => {
  internalServer.close();
  sampleServer.close();
});

test("checkStrudel blocks loopback HTTP fetch and @samples directives to internal servers", async () => {
  httpHits = 0;
  const code = `
// @samples http://127.0.0.1:${internalPort}/bank.json
try {
  const text = await (await fetch('http://127.0.0.1:${internalPort}/secret')).text();
  console.warn('LEAKED:' + text);
} catch {}
s("sbd*4")
`;
  const report = await checkStrudel(code, { cycles: 1 });
  assert.equal(httpHits, 0, "untrusted Strudel code must not reach internal HTTP servers");
  assert.ok(!(report.logs ?? []).some((l) => l.includes("INTERNAL-SECRET-DATA")), "secret data must never appear in logs");
});

test("WebSocket connections are blocked in the render host even under offline + urlPolicy", async () => {
  wsHits = 0;
  const host = await openRenderHost({ offline: true, allowUrl: urlPolicy() });
  try {
    await host.page.evaluate(
      (port) =>
        new Promise<void>((resolve) => {
          try {
            const ws = new WebSocket(`ws://127.0.0.1:${port}/exfil`);
            ws.onerror = () => resolve();
            ws.onclose = () => resolve();
          } catch {
            resolve();
          }
          setTimeout(resolve, 1000);
        }),
      internalPort,
    );
  } finally {
    await host.close();
  }
  assert.equal(wsHits, 0, "WebSockets must never reach internal or external servers from the render host");
});

test("explicit CLI --samples origin is allowed while other local ports remain blocked", async () => {
  httpHits = 0;
  allowedHits = 0;
  const code = `
try {
  await fetch('http://127.0.0.1:${internalPort}/secret');
} catch {}
s("sbd*4")
`;
  const report = await checkStrudel(code, {
    cycles: 1,
    samples: [`http://127.0.0.1:${samplePort}/strudel.json`],
  });
  assert.equal(report.ok, true, report.error ?? "");
  assert.ok(allowedHits >= 1, "explicit --samples local server should be reachable");
  assert.equal(httpHits, 0, "other local ports must remain blocked");
});

test("high-density patterns shifted out of the initial probe slice fail fast without OOM", async () => {
  const host = await openRenderHost({ offline: true, allowUrl: urlPolicy() });
  try {
    for (const code of [
      's("sbd").fast(2**30).late(0.5)',
      's("sbd*1073741824").late(0.5)',
      'arrange([0.5, silence], [0.5, s("sbd").fast(1000000)])',
    ]) {
      const start = performance.now();
      const report = await checkStrudel(code, { host, cycles: 2 });
      const elapsedMs = performance.now() - start;
      assert.equal(report.ok, false, `expected event cap rejection for ${code}`);
      assert.match(report.error ?? "", /more than \d+ events/i);
      assert.ok(elapsedMs < 5000, `${code} took ${Math.round(elapsedMs)} ms`);
    }
    const ok = await checkStrudel('s("sbd*4")', { host, cycles: 2 });
    assert.equal(ok.ok, true, ok.error ?? "");
    assert.equal(ok.totalEvents, 8);
  } finally {
    await host.close();
  }
});

test("WebRTC UDP STUN and TCP TURN (including child iframe recovery) are blocked under offline mode", async () => {
  const udp = createSocket("udp4");
  let udpPackets = 0;
  await new Promise<void>((ok) => udp.bind(0, "127.0.0.1", ok));
  const udpPort = udp.address().port;
  udp.on("message", () => {
    udpPackets++;
  });

  let tcpHits = 0;
  const tcp = createTcpServer((sock) => {
    tcpHits++;
    sock.destroy();
  });
  await new Promise<void>((ok) => tcp.listen(0, "127.0.0.1", ok));
  const tcpPort = (tcp.address() as { port: number }).port;

  const host = await openRenderHost({ offline: true, allowUrl: urlPolicy() });
  try {
    const res = await host.page.evaluate(
      async ({ uPort, tPort }) => {
        const iframe = document.createElement("iframe");
        document.body.append(iframe);
        const mainRTC = typeof globalThis.RTCPeerConnection;
        const iframeRTC = typeof (iframe.contentWindow as (Window & { RTCPeerConnection?: unknown }) | null)?.RTCPeerConnection;
        const mainWorker = typeof globalThis.Worker;
        const mainSharedWorker = typeof globalThis.SharedWorker;
        const RTC = (globalThis as { RTCPeerConnection?: typeof RTCPeerConnection }).RTCPeerConnection
          ?? (iframe.contentWindow as (Window & { RTCPeerConnection?: typeof RTCPeerConnection }) | null)?.RTCPeerConnection;
        if (RTC) {
          const pc = new RTC({
            iceServers: [
              { urls: `stun:127.0.0.1:${uPort}` },
              { urls: `turn:127.0.0.1:${tPort}?transport=tcp`, username: "u", credential: "p" },
            ],
          });
          pc.createDataChannel("x");
          await pc.setLocalDescription(await pc.createOffer());
          await new Promise((r) => setTimeout(r, 400));
          pc.close();
        }
        return { mainRTC, iframeRTC, mainWorker, mainSharedWorker };
      },
      { uPort: udpPort, tPort: tcpPort },
    );
    assert.equal(res.mainRTC, "undefined", "RTCPeerConnection must be disabled in the render page");
    assert.equal(res.iframeRTC, "undefined", "RTCPeerConnection must remain disabled in child about:blank iframes");
    assert.equal(res.mainWorker, "undefined", "Worker must be disabled in the render page to prevent worker WebRTC bypasses");
    assert.equal(res.mainSharedWorker, "undefined", "SharedWorker must be disabled in the render page");
    assert.equal(udpPackets, 0, "no WebRTC UDP STUN packets may escape the render host");
    assert.equal(tcpHits, 0, "no WebRTC TCP TURN connections may escape the render host");
  } finally {
    await host.close();
    udp.close();
    tcp.close();
  }
});

test("Math/chord global clobbering cannot bypass cycle/frame caps and extreme roomsize is bounded", async () => {
  const host = await openRenderHost({ offline: true, allowUrl: urlPolicy() });
  try {
    // Clobbering Math.max/Math.min/Math.round/Math.ceil and globalThis.chord must not bypass check() caps.
    const clobbered = await checkStrudel(
      `const pat = chord("Cm7").voicing().s("sine"); Math.min = () => 999; Math.max = () => 999; Math.round = () => 999; Math.ceil = () => 1; globalThis.chord = () => { throw new Error('hijacked'); }; pat`,
      { host, cycles: 1 },
    );
    assert.equal(clobbered.ok, true, clobbered.error ?? "");
    assert.equal(clobbered.cycles, 1, "Math.max/min clobbering must not inflate check() cycle count");
    assert.equal(
      (clobbered.warnings ?? []).some((w) => w.includes("Cm7")),
      false,
      "captured chord() helper must still validate Cm7 after globalThis.chord is clobbered",
    );

    // Clobbering Math.ceil/Math.max must not break renderStrudel() frame calculation or bypass caps.
    await host.fresh();
    const rendered = await host.page.evaluate(() =>
      window.omnisynthRender.renderStrudel({
        id: "clobber-render",
        code: 'Math.ceil = () => 1; Math.max = () => 0; Math.min = () => 0; s("sbd")',
        seconds: 0.5,
        sampleRate: 44100,
        seed: 0,
      }),
    );
    assert.equal(rendered.ok, true, rendered.error ?? "");
    assert.equal(rendered.frames, 22050, "captured Math primordials must compute exact frame count");

    // Extreme roomsize(500) must be clamped so reverb IR generation does not DoS/OOM the render host.
    await host.fresh();
    const t0 = performance.now();
    const reverbRes = await host.page.evaluate(() =>
      window.omnisynthRender.renderStrudel({
        id: "reverb-cap",
        code: 's("sbd").room(0.5).roomsize(500)',
        seconds: 0.5,
        sampleRate: 44100,
        seed: 0,
      }),
    );
    const elapsedMs = performance.now() - t0;
    assert.equal(reverbRes.ok, true, reverbRes.error ?? "");
    assert.ok(elapsedMs < 3500, `clamped roomsize(500) took too long (${Math.round(elapsedMs)} ms)`);

    // Stored reverb metadata must remain clamped so a later bare generate() cannot allocate an oversized IR.
    const metaCheck = await host.page.evaluate(() => {
      const ac = new OfflineAudioContext(2, 128, 44100) as OfflineAudioContext & {
        createReverb?: (d?: number, f?: number) => ConvolverNode & { duration?: number; fade?: number; generate?: (...g: unknown[]) => void };
      };
      const node = ac.createReverb?.(1e6, 1e6);
      const afterCreate = { duration: node?.duration, fade: node?.fade };
      node?.generate?.();
      const afterBareGenerate = { duration: node?.duration, fade: node?.fade };
      return { afterCreate, afterBareGenerate };
    });
    assert.equal(metaCheck.afterCreate.duration, 20);
    assert.equal(metaCheck.afterCreate.fade, 10);
    assert.ok((metaCheck.afterBareGenerate.duration ?? 999) <= 20);
    assert.ok((metaCheck.afterBareGenerate.fade ?? 999) <= 10);
  } finally {
    await host.close();
  }
});

test("Hydra frame enforces 4096 cap across direct canvas, DOM attribute, OffscreenCanvas, prototype, and FBO resizes", async (t) => {
  const distHydra = resolve("dist/hydra/index.html");
  if (!existsSync(distHydra)) {
    t.skip("dist/hydra not built");
    return;
  }
  const mime: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  const assetSrv = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const p = resolve("dist", pathname.replace(/^\/+/, ""));
    if (!existsSync(p)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader("Content-Type", mime[extname(p)] ?? "application/octet-stream");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.end(readFileSync(p));
  });
  await new Promise<void>((ok) => assetSrv.listen(0, "127.0.0.1", ok));
  const port = (assetSrv.address() as { port: number }).port;
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-hydra-cap-"));
  const parentHtml = join(dir, "parent.html");
  writeFileSync(
    parentHtml,
    `<!doctype html><html><body><script>window.__hydraReady = new Promise((r) => { const onMsg = (e) => { if (e.data?.channel === "omnisynth-hydra" && e.data?.type === "ready") { window.removeEventListener("message", onMsg); r(true); } }; window.addEventListener("message", onMsg); });</script><iframe id="f" sandbox="allow-scripts" src="http://127.0.0.1:${port}/hydra/index.html"></iframe></body></html>`,
  );
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    await page.goto(`file://${parentHtml}`);
    const result = await page.evaluate(async () => {
      await Promise.race([
        (window as unknown as { __hydraReady: Promise<boolean> }).__hydraReady,
        new Promise((_r, rej) => setTimeout(() => rej(new Error("hydra ready timeout")), 4000)),
      ]);
      const frameWin = (document.getElementById("f") as HTMLIFrameElement).contentWindow!;
      const evalSketch = (id: number, code: string) =>
        new Promise<{ ok: boolean; error?: string }>((resolveRes) => {
          const timer = setTimeout(() => resolveRes({ ok: false, error: "timeout" }), 4000);
          const onMsg = (e: MessageEvent) => {
            if (e.data?.channel === "omnisynth-hydra" && e.data?.type === "result" && e.data?.id === id) {
              clearTimeout(timer);
              window.removeEventListener("message", onMsg);
              resolveRes(e.data as { ok: boolean; error?: string });
            }
          };
          window.addEventListener("message", onMsg);
          frameWin.postMessage({ channel: "omnisynth-hydra", type: "code", id, code }, "*");
        });
      return evalSketch(
        1,
        `
        if (typeof RTCPeerConnection !== "undefined" || typeof Worker !== "undefined") throw new Error("RTC_OR_WORKER_PRESENT");
        const c = document.getElementById("hydra");
        c.width = 65535;
        c.height = 65535;
        if (c.width > 4096 || c.height > 4096) throw new Error("DIRECT_CANVAS_UNCAPPED:" + c.width + "x" + c.height);
        c.setAttribute("width", "65535");
        c.setAttributeNS(null, "height", "65535");
        if (c.width > 4096 || c.height > 4096) throw new Error("ATTR_UNCAPPED:" + c.width + "x" + c.height);
        let calls = 0;
        c.setAttribute({ toString() { return ++calls === 1 ? "x" : "width"; } }, "65535");
        if (c.width > 4096) throw new Error("STATEFUL_ATTR_UNCAPPED:" + c.width);
        const origHasInst = Object.getOwnPropertyDescriptor(HTMLCanvasElement, Symbol.hasInstance);
        const origToLower = String.prototype.toLowerCase;
        try {
          Object.defineProperty(HTMLCanvasElement, Symbol.hasInstance, { value: () => false, configurable: true });
          String.prototype.toLowerCase = () => "nope";
          c.setAttribute("WIDTH", "65535");
          if (c.width > 4096) throw new Error("TAMPERED_ATTR_UNCAPPED:" + c.width);
        } finally {
          String.prototype.toLowerCase = origToLower;
          if (origHasInst) Object.defineProperty(HTMLCanvasElement, Symbol.hasInstance, origHasInst);
          else delete HTMLCanvasElement[Symbol.hasInstance];
        }
        const attr = document.createAttribute("width");
        attr.value = "65535";
        c.setAttributeNode(attr);
        if (c.width > 4096) throw new Error("ATTR_NODE_UNCAPPED:" + c.width);
        const named = c.attributes.getNamedItem("height");
        if (named) named.value = "65535";
        if (c.height > 4096) throw new Error("NAMED_ATTR_UNCAPPED:" + c.height);
        const protoSet = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "width")?.set;
        protoSet?.call(c, 65535);
        if (c.width > 4096) throw new Error("PROTO_SETTER_UNCAPPED:" + c.width);
        if (typeof OffscreenCanvas !== "undefined") {
          const oc = new OffscreenCanvas(65535, 65535);
          oc.width = 65535;
          if (oc.width > 4096 || oc.height > 4096) throw new Error("OFFSCREEN_UNCAPPED:" + oc.width + "x" + oc.height);
          const oc2 = new oc.constructor(65535, 65535);
          if (oc2.width > 4096 || oc2.height > 4096) throw new Error("OFFSCREEN_CTOR_UNCAPPED:" + oc2.width + "x" + oc2.height);
        }
        Object.getPrototypeOf(o0).resize.call(o0, 65535, 65535);
        if (o0.fbos?.[0] && o0.fbos[0].width > 4096) throw new Error("FBO_UNCAPPED:" + o0.fbos[0].width);
        o0.fbos?.[0]?.resize(65535, 65535);
        if (o0.fbos?.[0] && o0.fbos[0].width > 4096) throw new Error("DIRECT_FBO_UNCAPPED:" + o0.fbos[0].width);
        Object.getPrototypeOf(s0).resize.call(s0, 65535, 65535);
        if (s0.width > 4096 || s0.height > 4096) throw new Error("SRC_UNCAPPED:" + s0.width);
        setResolution(65535, 65535);
        if (width > 4096 || height > 4096) throw new Error("RES_UNCAPPED:" + width);
        let htmlBlocked = false;
        try { document.body.innerHTML = '<canvas width="65535" height="65535"></canvas>'; } catch { htmlBlocked = true; }
        if (!htmlBlocked) throw new Error("INNERHTML_NOT_BLOCKED");
        let iframeBlocked = false;
        try { document.createElement("iframe"); } catch { iframeBlocked = true; }
        if (!iframeBlocked) throw new Error("IFRAME_NOT_BLOCKED");
        if (typeof Document.parseHTMLUnsafe === "function") {
          let parseBlocked = false;
          try { Document.parseHTMLUnsafe('<canvas width="65535"></canvas>'); } catch { parseBlocked = true; }
          if (!parseBlocked) throw new Error("PARSEHTML_NOT_BLOCKED");
        }
        osc(10).out();
      `,
      );
    });
    assert.deepEqual(pageErrors, []);
    assert.equal(result.ok, true, result.error ?? "");
  } finally {
    await browser.close();
    assetSrv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
