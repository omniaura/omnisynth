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
        let iframeBlocked = false;
        let iframeRTC = "undefined";
        let iframeRtcCtor: typeof RTCPeerConnection | undefined;
        try {
          const iframe = document.createElement("iframe");
          document.body.append(iframe);
          iframeRtcCtor = (iframe.contentWindow as (Window & { RTCPeerConnection?: typeof RTCPeerConnection }) | null)?.RTCPeerConnection;
          iframeRTC = typeof iframeRtcCtor;
        } catch {
          iframeBlocked = true;
        }
        const mainRTC = typeof globalThis.RTCPeerConnection;
        const mainWorker = typeof globalThis.Worker;
        const mainSharedWorker = typeof globalThis.SharedWorker;
        const RTC = (globalThis as { RTCPeerConnection?: typeof RTCPeerConnection }).RTCPeerConnection ?? iframeRtcCtor;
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
        return { mainRTC, iframeBlocked, iframeRTC, mainWorker, mainSharedWorker };
      },
      { uPort: udpPort, tPort: tcpPort },
    );
    assert.equal(res.mainRTC, "undefined", "RTCPeerConnection must be disabled in the render page");
    assert.equal(res.iframeBlocked, true, "creating child <iframe> elements must be blocked in the render page");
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
        new Promise((_r, rej) => setTimeout(() => rej(new Error("hydra ready timeout")), 15000)),
      ]);
      const frameWin = (document.getElementById("f") as HTMLIFrameElement).contentWindow!;
      const evalSketch = (id: number, code: string) =>
        new Promise<{ ok: boolean; error?: string }>((resolveRes) => {
          const timer = setTimeout(() => resolveRes({ ok: false, error: "timeout" }), 15000);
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
        // Invalid canvas dimension attributes must preserve HTML defaults (300 x 150) across all attribute routes.
        const probe = document.createElement("canvas");
        probe.setAttribute("width", "abc");
        probe.setAttribute("height", "abc");
        if (probe.width !== 300 || probe.height !== 150) throw new Error("INVALID_ATTR_DEFAULT:" + probe.width + "x" + probe.height);
        probe.setAttributeNS(null, "width", "-5");
        probe.setAttributeNS(null, "height", "");
        if (probe.width !== 300 || probe.height !== 150) throw new Error("INVALID_ATTR_NS_DEFAULT:" + probe.width + "x" + probe.height);
        const wAttr = probe.attributes.getNamedItem("width");
        const hAttr = probe.attributes.getNamedItem("height");
        if (wAttr) wAttr.value = "invalid";
        if (hAttr) hAttr.nodeValue = "invalid";
        if (probe.width !== 300 || probe.height !== 150) throw new Error("INVALID_NODEVALUE_DEFAULT:" + probe.width + "x" + probe.height);
        if (hAttr) hAttr.textContent = "65535px";
        if (probe.height !== 4096) throw new Error("TEXTCONTENT_CAP:" + probe.height);
        // Non-Attr Node setters must continue to work cleanly without throwing.
        const textNode = document.createTextNode("a");
        textNode.nodeValue = "b";
        const div = document.createElement("div");
        div.textContent = "hello";
        if (textNode.nodeValue !== "b" || div.textContent !== "hello") throw new Error("NON_ATTR_NODE_BROKEN");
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
        if (typeof ImageData !== "undefined") {
          const id1 = new ImageData(65535, 4096);
          if (id1.width > 4096 || id1.height > 4096) throw new Error("IMAGEDATA_UNCAPPED:" + id1.width + "x" + id1.height);
          const id2 = new id1.constructor(65535, 4096);
          if (id2.width > 4096 || id2.height > 4096) throw new Error("IMAGEDATA_CTOR_UNCAPPED:" + id2.width + "x" + id2.height);
          let overWidthBlocked = false;
          try { new ImageData(new Uint8ClampedArray(4 * 4097), 4097, 1); } catch { overWidthBlocked = true; }
          if (!overWidthBlocked) throw new Error("IMAGEDATA_ARRAY_W_NOT_BLOCKED");
          let overHeightBlocked = false;
          try { new ImageData(new Uint8ClampedArray(4 * 4097), 1); } catch { overHeightBlocked = true; }
          if (!overHeightBlocked) throw new Error("IMAGEDATA_ARRAY_H_NOT_BLOCKED");
          const ctx2d = probe.getContext("2d");
          if (ctx2d) {
            const id3 = ctx2d.createImageData(65535, 4096);
            if (id3.width > 4096 || id3.height > 4096) throw new Error("CTX_IMAGEDATA_UNCAPPED:" + id3.width + "x" + id3.height);
            const idNeg = ctx2d.createImageData(-12, -8);
            if (idNeg.width !== 12 || idNeg.height !== 8) throw new Error("CTX_IMAGEDATA_NEG:" + idNeg.width + "x" + idNeg.height);
            let zeroThrew = false;
            try { ctx2d.createImageData(0, 0); } catch { zeroThrew = true; }
            if (!zeroThrew) throw new Error("CTX_IMAGEDATA_ZERO_DID_NOT_THROW");
            let nanThrew = false;
            try { ctx2d.createImageData(NaN, NaN); } catch { nanThrew = true; }
            if (!nanThrew) throw new Error("CTX_IMAGEDATA_NAN_DID_NOT_THROW");
            const origArrIter = Array.prototype[Symbol.iterator];
            try {
              Array.prototype[Symbol.iterator] = function* () {};
              const gid = ctx2d.getImageData(0, 0, 1000000, 1000000);
              if (gid.width > 4096 || gid.height > 4096) throw new Error("CTX_GETIMAGEDATA_UNCAPPED:" + gid.width + "x" + gid.height);
            } finally {
              Array.prototype[Symbol.iterator] = origArrIter;
            }
          }
          if (typeof OffscreenCanvas !== "undefined") {
            const octx = new OffscreenCanvas(8, 8).getContext("2d");
            if (octx) {
              const ogid = octx.getImageData(0, 0, 1000000, 1000000);
              if (ogid.width > 4096 || ogid.height > 4096) throw new Error("OFFSCREEN_GETIMAGEDATA_UNCAPPED:" + ogid.width + "x" + ogid.height);
            }
          }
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
    const hydraFrame = page.frames().find((f) => f !== page.mainFrame());
    assert.ok(hydraFrame, "hydra iframe present");
    const bitmapCheck = await hydraFrame!.evaluate(async () => {
      const src = new Image();
      src.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='5000' height='16'/%3E";
      await src.decode();
      const bm1 = await createImageBitmap(src, { resizeWidth: 65535, resizeHeight: 65535 });
      const r1 = { w: bm1.width, h: bm1.height };
      bm1.close();
      const bm2 = await createImageBitmap(src, 0, 0, 65535, 65535);
      const r2 = { w: bm2.width, h: bm2.height };
      bm2.close();
      const tall = document.createElement("canvas");
      tall.width = 1;
      tall.height = 4096;
      const bm3 = await createImageBitmap(tall, { resizeWidth: 4096 });
      const r3 = { w: bm3.width, h: bm3.height };
      bm3.close();
      const protoObj = Object.prototype as Record<string, unknown>;
      protoObj.resizeWidth = 65535;
      let r4 = { w: 0, h: 0 };
      try {
        const bm4 = await createImageBitmap(src, {});
        r4 = { w: bm4.width, h: bm4.height };
        bm4.close();
      } finally {
        delete protoObj.resizeWidth;
      }
      let unresizedBlocked = false;
      try {
        const bm = await createImageBitmap(src);
        bm.close();
      } catch {
        unresizedBlocked = true;
      }
      let emptyOptsBlocked = false;
      try {
        const bm = await createImageBitmap(src, {});
        bm.close();
      } catch {
        emptyOptsBlocked = true;
      }
      const smallCanvas = document.createElement("canvas");
      smallCanvas.width = 4;
      smallCanvas.height = 4;
      const blob = await new Promise<Blob>((ok, rej) => smallCanvas.toBlob((b) => (b ? ok(b) : rej(new Error("no blob"))), "image/png"));
      let blobOneSidedBlocked = false;
      try {
        const bm = await createImageBitmap(blob, { resizeWidth: 4096 });
        bm.close();
      } catch {
        blobOneSidedBlocked = true;
      }
      let blobUnresizedBlocked = false;
      try {
        const bm = await createImageBitmap(blob);
        bm.close();
      } catch {
        blobUnresizedBlocked = true;
      }
      const bmBlobExplicit = await createImageBitmap(blob, { resizeWidth: 16, resizeHeight: 16 });
      const rBlob = { w: bmBlobExplicit.width, h: bmBlobExplicit.height };
      bmBlobExplicit.close();
      return { r1, r2, r3, r4, unresizedBlocked, emptyOptsBlocked, blobOneSidedBlocked, blobUnresizedBlocked, rBlob };
    });
    assert.ok(bitmapCheck.r1.w <= 4096 && bitmapCheck.r1.h <= 4096, `createImageBitmap resize uncapped: ${JSON.stringify(bitmapCheck.r1)}`);
    assert.ok(bitmapCheck.r2.w <= 4096 && bitmapCheck.r2.h <= 4096, `createImageBitmap crop uncapped: ${JSON.stringify(bitmapCheck.r2)}`);
    assert.ok(bitmapCheck.r3.w <= 4096 && bitmapCheck.r3.h <= 4096, `createImageBitmap aspect uncapped: ${JSON.stringify(bitmapCheck.r3)}`);
    assert.ok(bitmapCheck.r4.w <= 4096 && bitmapCheck.r4.h <= 4096, `createImageBitmap proto-polluted uncapped: ${JSON.stringify(bitmapCheck.r4)}`);
    assert.equal(bitmapCheck.unresizedBlocked, true, "unresized oversized image must be rejected");
    assert.equal(bitmapCheck.emptyOptsBlocked, true, "empty-options oversized image must be rejected");
    assert.equal(bitmapCheck.blobOneSidedBlocked, true, "one-sided Blob resize must be rejected");
    assert.equal(bitmapCheck.blobUnresizedBlocked, true, "unresized Blob without dimensions must be rejected");
    assert.deepEqual(bitmapCheck.rBlob, { w: 16, h: 16 });
    assert.deepEqual(pageErrors, []);
    assert.equal(result.ok, true, result.error ?? "");
  } finally {
    await browser.close();
    assetSrv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Strudel frame blocks child-iframe WebRTC escapes, post-cycle-1 Cyclist floods, and oversized Web Audio allocations", async (t) => {
  const distStrudel = resolve("dist/strudel/index.html");
  if (!existsSync(distStrudel)) {
    t.skip("dist/strudel not built");
    return;
  }
  const mime: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  const csp =
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; script-src 'self' 'unsafe-eval' blob:; worker-src 'none'; connect-src 'self' https: data: blob:; media-src 'self' https: data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors file: http://localhost:1420 http://127.0.0.1:1420";
  const assetSrv = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const p = resolve("dist", pathname.replace(/^\/+/, ""));
    if (!existsSync(p)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader("Content-Type", mime[extname(p)] ?? "application/octet-stream");
    res.setHeader("Content-Security-Policy", csp);
    res.end(readFileSync(p));
  });
  await new Promise<void>((ok) => assetSrv.listen(0, "127.0.0.1", ok));
  const port = (assetSrv.address() as { port: number }).port;
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-strudel-sec-"));
  const parentHtml = join(dir, "parent.html");
  writeFileSync(
    parentHtml,
    `<!doctype html><html><body><script>window.__strudelReady = new Promise((r) => { const onMsg = (e) => { if (e.data?.channel === "omnisynth-strudel" && e.data?.type === "ready") { window.removeEventListener("message", onMsg); r(true); } }; window.addEventListener("message", onMsg); });</script><iframe id="f" sandbox="allow-scripts allow-same-origin" allow="autoplay" src="http://127.0.0.1:${port}/strudel/index.html"></iframe></body></html>`,
  );
  const browser = await chromium.launch({
    headless: true,
    args: ["--autoplay-policy=no-user-gesture-required", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
  });
  try {
    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    await page.goto(`file://${parentHtml}`);
    const evalStrudel = (id: number, code: string) =>
      page.evaluate(
        async ([reqId, src]) => {
          await Promise.race([
            (window as unknown as { __strudelReady: Promise<boolean> }).__strudelReady,
            new Promise((_r, rej) => setTimeout(() => rej(new Error("strudel ready timeout")), 15000)),
          ]);
          const frameWin = (document.getElementById("f") as HTMLIFrameElement).contentWindow!;
          return new Promise<{ ok: boolean; error?: string; state?: { playing: boolean; error: string | null; events: number } }>((resolveRes) => {
            const timer = setTimeout(() => resolveRes({ ok: false, error: "timeout" }), 15000);
            const onMsg = (e: MessageEvent) => {
              if (e.data?.channel === "omnisynth-strudel" && e.data?.type === "reply" && e.data?.id === reqId) {
                clearTimeout(timer);
                window.removeEventListener("message", onMsg);
                resolveRes(e.data as { ok: boolean; error?: string; state?: { playing: boolean; error: string | null; events: number } });
              }
            };
            window.addEventListener("message", onMsg);
            frameWin.postMessage({ channel: "omnisynth-strudel", id: reqId, operation: reqId, action: "evaluate", code: src }, "*");
          });
        },
        [id, code] as const,
      );

    // 1. Child-iframe escape, HTML injection, DOMParser, WebRTC/Worker, and oversized Web Audio buffers (including WebIDL negative -1 wrap) are all blocked.
    const r1 = await evalStrudel(
      1,
      `
      if (typeof RTCPeerConnection !== 'undefined' || typeof Worker !== 'undefined' || typeof DOMParser !== 'undefined' || typeof initStrudel !== 'undefined') throw new Error('GLOBALS_NOT_DISABLED');
      let iframeBlocked = false;
      try { document.createElement('iframe'); } catch { iframeBlocked = true; }
      if (!iframeBlocked) throw new Error('IFRAME_NOT_BLOCKED');
      let iframeNsBlocked = false;
      try { document.createElementNS('http://www.w3.org/1999/xhtml', 'IFRAME'); } catch { iframeNsBlocked = true; }
      if (!iframeNsBlocked) throw new Error('IFRAMENS_NOT_BLOCKED');
      let htmlBlocked = false;
      try { document.body.innerHTML = '<iframe></iframe>'; } catch { htmlBlocked = true; }
      if (!htmlBlocked) throw new Error('INNERHTML_NOT_BLOCKED');
      let oacBlocked = false;
      try { new OfflineAudioContext(16, 16 * 1024 * 1024, 44100); } catch { oacBlocked = true; }
      if (!oacBlocked) throw new Error('OAC_POS_NOT_BLOCKED');
      let oacNegBlocked = false;
      try { new OfflineAudioContext(1, -1, 44100); } catch { oacNegBlocked = true; }
      if (!oacNegBlocked) throw new Error('OAC_NEG_NOT_BLOCKED');
      let oacOptsBlocked = false;
      try { new OfflineAudioContext({ numberOfChannels: 16, length: 16 * 1024 * 1024, sampleRate: 44100 }); } catch { oacOptsBlocked = true; }
      if (!oacOptsBlocked) throw new Error('OAC_OPTS_NOT_BLOCKED');
      let bufBlocked = false;
      try { getAudioContext().createBuffer(16, 16 * 1024 * 1024, 44100); } catch { bufBlocked = true; }
      if (!bufBlocked) throw new Error('CREATEBUFFER_NOT_BLOCKED');
      let bufNegBlocked = false;
      try { getAudioContext().createBuffer(1, -1, 44100); } catch { bufNegBlocked = true; }
      if (!bufNegBlocked) throw new Error('CREATEBUFFER_NEG_NOT_BLOCKED');
      let abBlocked = false;
      try { new AudioBuffer({ numberOfChannels: 16, length: 16 * 1024 * 1024, sampleRate: 44100 }); } catch { abBlocked = true; }
      if (!abBlocked) throw new Error('AUDIOBUFFER_NOT_BLOCKED');
      stack(s("sbd*4").crush(4), s("white*4").room(0.2))
      `,
    );
    assert.equal(r1.ok, true, r1.error ?? "");

    // 2. Post-cycle-1 explosion (silent on cycle 0, 12,000 events/cycle on cycle 1) must trip live guard and auto-hush.
    const r2 = await evalStrudel(
      2,
      `
      setcps(4)
      cat(silence, stack(...Array(60).fill(s("sbd").fast(200))))
      `,
    );
    assert.equal(r2.ok, true, r2.error ?? "");
    const tripped = await page.evaluate(
      () =>
        new Promise<{ playing: boolean; error: string | null }>((resolveRes) => {
          const timer = setTimeout(() => resolveRes({ playing: true, error: null }), 4000);
          const onMsg = (e: MessageEvent) => {
            if (e.data?.channel === "omnisynth-strudel" && e.data?.type === "meter" && e.data?.playing === false && typeof e.data?.error === "string") {
              clearTimeout(timer);
              window.removeEventListener("message", onMsg);
              resolveRes({ playing: e.data.playing, error: e.data.error });
            }
          };
          window.addEventListener("message", onMsg);
        }),
    );
    assert.equal(tripped.playing, false, "post-cycle-1 runaway pattern must auto-hush");
    assert.match(tripped.error ?? "", /safety limit/i);

    // 3. Calling `.play()` directly on a runaway pattern during evaluate(code, false) must NOT bypass queryBounded.
    const r3 = await evalStrudel(3, `s("sbd*1073741824").late(0.5).play()`);
    assert.equal(r3.ok, false, "runaway .play() pattern must be rejected");
    assert.equal(r3.state?.playing, false, "runaway .play() pattern must not start playback");
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
    assetSrv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI render host initScript blocks child-iframe WebRTC escapes and oversized Web Audio allocations", async () => {
  const host = await openRenderHost({ offline: true, allowUrl: urlPolicy([]) });
  try {
    await host.fresh();
    const check = await host.page.evaluate(() =>
      window.omnisynthRender.check({
        code: `
          let iframeBlocked = false;
          try { document.createElement('iframe'); } catch { iframeBlocked = true; }
          if (!iframeBlocked) throw new Error('CLI_IFRAME_NOT_BLOCKED');
          let htmlBlocked = false;
          try { document.body.innerHTML = '<iframe></iframe>'; } catch { htmlBlocked = true; }
          if (!htmlBlocked) throw new Error('CLI_INNERHTML_NOT_BLOCKED');
          if (typeof DOMParser !== 'undefined') throw new Error('CLI_DOMPARSER_PRESENT');
          let oacBlocked = false;
          try { new OfflineAudioContext(16, 16 * 1024 * 1024, 44100); } catch { oacBlocked = true; }
          if (!oacBlocked) throw new Error('CLI_OAC_NOT_BLOCKED');
          let oacNegBlocked = false;
          try { new OfflineAudioContext(1, -1, 44100); } catch { oacNegBlocked = true; }
          if (!oacNegBlocked) throw new Error('CLI_OAC_NEG_NOT_BLOCKED');
          let abBlocked = false;
          try { new AudioBuffer({ numberOfChannels: 16, length: 16 * 1024 * 1024, sampleRate: 44100 }); } catch { abBlocked = true; }
          if (!abBlocked) throw new Error('CLI_AB_NOT_BLOCKED');
          s("sbd*2")
        `,
        cycles: 1,
        seed: 0,
      }),
    );
    assert.equal(check.ok, true, check.error ?? "");
  } finally {
    await host.close();
  }
});
