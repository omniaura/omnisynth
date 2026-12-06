// Regression tests for headless CLI render-host SSRF and WebSocket isolation.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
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
