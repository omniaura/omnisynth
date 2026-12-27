import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "omnisynth-agent-session-"));
// The bridge only needs these two names; the suites run under Bun without Electron.
const bun = (globalThis as unknown as { Bun: { plugin(options: { name: string; setup(build: { module(name: string, load: () => unknown): void }): void }): void } }).Bun;
bun.plugin({ name: "electron-stub", setup: (build) => build.module("electron", () => ({ loader: "object", exports: { app: { getVersion: () => "0", getPath: () => dir }, BrowserWindow: class {}, safeStorage: {} } })) });
const { Bridge } = await import("../../electron/bridge");

const calls: Array<{ id: string; kind: string; name?: string; agentRun?: string }> = [];
const bridge = new Bridge({
  dataDir: dir, readAttachments: () => [],
  window: () => ({
    isDestroyed: () => false,
    webContents: { isLoading: () => false, send: (_channel: string, call: (typeof calls)[number]) => {
      calls.push(call);
      queueMicrotask(() => bridge.onReply({ id: call.id, ok: true, result: call.kind === "tools" ? [{ name: "play", description: "", parameters: {} }] : "ok" }));
    } },
  }) as never,
});
let base = "";
before(async () => { base = `http://127.0.0.1:${(await bridge.start()).port}`; });
after(() => { bridge.stop(); rmSync(dir, { recursive: true, force: true }); });

const post = (path: string, token: string, body: unknown) => fetch(base + path, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
const rpc = async (token: string, method: string, params?: unknown) => (await post("/mcp", token, { jsonrpc: "2.0", id: 1, method, params })).json();

test("a producer agent reaches studio tools for its own run only", async () => {
  calls.length = 0;
  const session = bridge.openAgentSession("run-1");
  assert.equal(session.url, `${base}/mcp`);
  assert.deepEqual((await rpc(session.token, "tools/list")).result.tools.map((tool: { name: string }) => tool.name), ["play"]);
  assert.equal((await rpc(session.token, "tools/call", { name: "play" })).result.isError, false);
  assert.equal(calls.every((call) => call.agentRun === "run-1"), true);

  // It cannot start another producer or use the app-control routes.
  const before = calls.length;
  assert.equal((await rpc(session.token, "tools/call", { name: "omnisynth_generate", arguments: { prompt: "x" } })).error.message, "unknown tool");
  assert.equal((await post("/generate", session.token, { prompt: "x" })).status, 401);
  assert.equal((await post("/tools/play", session.token, {})).status, 401);
  assert.equal(calls.length, before);

  session.close();
  assert.equal((await post("/mcp", session.token, { jsonrpc: "2.0", id: 1, method: "ping" })).status, 401);
});

test("other local apps keep the full tool list and are never marked as the producer", async () => {
  const token = bridge.current!.token;
  calls.length = 0;
  assert.equal((await rpc(token, "tools/list")).result.tools[0].name, "omnisynth_generate");
  await rpc(token, "tools/call", { name: "play" });
  assert.equal(calls.some((call) => call.agentRun), false);
});
