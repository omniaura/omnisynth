import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "omnisynth-agent-session-"));
// The bridge and agents modules only need these names; the suites run under Bun without Electron.
const bun = (globalThis as unknown as { Bun: { plugin(options: { name: string; setup(build: { module(name: string, load: () => unknown): void }): void }): void } }).Bun;
bun.plugin({
  name: "electron-stub",
  setup: (build) =>
    build.module("electron", () => ({
      loader: "object",
      exports: {
        app: { getVersion: () => "0", getPath: () => dir, isPackaged: false },
        BrowserWindow: class {},
        safeStorage: {
          isEncryptionAvailable: () => true,
          encryptString: (s: string) => Buffer.from(s, "utf8"),
          decryptString: (b: Buffer) => b.toString("utf8"),
        },
      },
    })),
});
const { Bridge } = await import("../../electron/bridge");
const { findBinary, listAgents, removeAgent, saveAgent, startAgent } = await import("../../electron/agents");
const { setQaCredentialsIsolated } = await import("../../electron/ipc-guard");
const { deleteSecret, getSecret, MAX_SECRETS_FILE_BYTES, setSecret } = await import("../../electron/secrets");
const { parseAgentInstance } = await import("../../shared/agents");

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

test("findBinary rejects world-writable PATH directories and world-writable binaries", () => {
  if (process.platform === "win32") return;
  const wwDir = join(dir, "ww-bin");
  mkdirSync(wwDir, { recursive: true });
  const wwBin = join(wwDir, "claude");
  writeFileSync(wwBin, "#!/bin/sh\nexit 0\n");
  chmodSync(wwBin, 0o755);
  chmodSync(wwDir, 0o777);

  const safeDir = join(dir, "safe-bin");
  mkdirSync(safeDir, { recursive: true });
  chmodSync(safeDir, 0o755);
  const wwFileInSafeDir = join(safeDir, "codex");
  writeFileSync(wwFileInSafeDir, "#!/bin/sh\nexit 0\n");
  chmodSync(wwFileInSafeDir, 0o777);
  const safeBin = join(safeDir, "claude");
  writeFileSync(safeBin, "#!/bin/sh\nexit 0\n");
  chmodSync(safeBin, 0o755);

  const claudeInst = parseAgentInstance({ id: "claudeAgent", driver: "claudeAgent" });
  assert.equal(findBinary(claudeInst, { PATH: `${wwDir}:${safeDir}` }), realpathSync(safeBin), "must skip world-writable directory on PATH");

  const codexInst = parseAgentInstance({ id: "codex", driver: "codex" });
  assert.equal(findBinary(codexInst, { PATH: safeDir }), null, "must reject world-writable executable");

  const customWwInst = parseAgentInstance({ id: "claudeAgent", driver: "claudeAgent", config: { binaryPath: wwFileInSafeDir } });
  assert.equal(findBinary(customWwInst, { PATH: safeDir }), null, "must reject world-writable explicit binaryPath");

  // Group-writable executables and symlinks pointing into world-writable directories must be rejected.
  const gwBin = join(safeDir, "opencode");
  writeFileSync(gwBin, "#!/bin/sh\nexit 0\n");
  chmodSync(gwBin, 0o775);
  assert.equal(
    findBinary(parseAgentInstance({ id: "opencode", driver: "opencode" }), { PATH: safeDir }),
    null,
    "must reject group-writable executable",
  );

  const symlinkToWw = join(safeDir, "agy");
  symlinkSync(wwBin, symlinkToWw);
  assert.equal(
    findBinary(parseAgentInstance({ id: "antigravity", driver: "antigravity" }), { PATH: safeDir }),
    null,
    "must reject symlink whose canonical parent directory is world-writable",
  );

  // Spoofed env.HOME must not redirect ~/.local/bin fallback lookup.
  const fakeHome = join(dir, "fake-home");
  const fakeLocalBin = join(fakeHome, ".local", "bin");
  mkdirSync(fakeLocalBin, { recursive: true });
  chmodSync(fakeHome, 0o755);
  chmodSync(fakeLocalBin, 0o755);
  const fakeClaude = join(fakeLocalBin, "claude");
  writeFileSync(fakeClaude, "#!/bin/sh\nexit 0\n");
  chmodSync(fakeClaude, 0o755);
  const foundWithSpoofedHome = findBinary(claudeInst, { PATH: "", HOME: fakeHome });
  assert.notEqual(foundWithSpoofedHome, fakeClaude, "must ignore spoofed env.HOME when resolving fallback bin dirs");
});

test("removeAgent requires approval when resetting a built-in agent with custom execution settings", async () => {
  let approvals = 0;
  const customBinary = process.platform === "win32" ? "C:\\Windows\\System32\\cmd.exe" : "/usr/bin/true";
  await saveAgent(
    { id: "claudeAgent", driver: "claudeAgent", config: { binaryPath: customBinary } },
    async () => { approvals++; return true; },
  );
  assert.equal(approvals, 1);

  // Declining reset keeps custom binaryPath; approving reset completes it.
  await assert.rejects(
    () => removeAgent("claudeAgent", async () => { approvals++; return false; }),
    /Not saved/,
  );
  assert.equal(approvals, 2);

  await removeAgent("claudeAgent", async () => { approvals++; return true; });
  assert.equal(approvals, 3);
});

test("legacy platform-incompatible stored agent paths stay preserved in Settings without running or being erased", async () => {
  const legacyHome = process.platform === "win32" ? "/Users/alice/.claude-legacy" : "C:\\Users\\alice\\.claude-legacy";
  const validHome = process.platform === "win32" ? "C:\\Users\\alice\\.codex-valid" : "/Users/alice/.codex-valid";
  setSecret(
    "agents.instances",
    JSON.stringify([
      {
        id: "workClaude",
        driver: "claudeAgent",
        displayName: "Work Claude",
        enabled: true,
        config: { homePath: legacyHome, model: "sonnet" },
        environment: [{ name: "ANTHROPIC_API_KEY", value: "sk-" + "legacy-keep", sensitive: true }],
      },
    ]),
  );

  // Saving another agent must NOT discard the existing legacy entry or its stored secret.
  await saveAgent(
    { id: "workCodex", driver: "codex", displayName: "Work Codex", config: { homePath: validHome } },
    async () => true,
  );
  const rawStored = JSON.parse(getSecret("agents.instances") ?? "[]") as Array<{ id: string; environment?: Array<{ value: string }> }>;
  const kept = rawStored.find((entry) => entry.id === "workClaude");
  assert.ok(kept, "legacy agent record must not be dropped when saving another agent");
  assert.equal(kept?.environment?.[0]?.value, "sk-" + "legacy-keep", "legacy agent secret must survive");

  setQaCredentialsIsolated(true);
  try {
    const listed = await listAgents(true);
    const legacyStatus = listed.find((entry) => entry.id === "workClaude");
    assert.equal(legacyStatus?.health, "missing", "incompatible stored homePath must be marked missing instead of running");
    assert.match(legacyStatus?.note ?? "", /full path for this computer/i);
  } finally {
    setQaCredentialsIsolated(false);
  }

  await assert.rejects(
    () =>
      startAgent(
        { runId: "legacy-run", instanceId: "workClaude", system: "s", prompt: "p", media: [] },
        { openSession: () => { throw new Error("should not open session"); }, onText: () => {}, askPermission: async () => false },
      ),
    /settings folder path that is not valid/i,
  );

  // Clean up test instances.
  await removeAgent("workCodex");
  await removeAgent("workClaude");
});

test("secrets store rejects writes exceeding MAX_SECRETS_FILE_BYTES and refuses to wipe an oversized store", () => {
  setSecret("existing.key", "keep-me-safe");
  assert.equal(getSecret("existing.key"), "keep-me-safe");

  // Writing a payload whose base64-encoded JSON exceeds 1 MiB must fail before overwriting secrets.json.
  const hugeVal = "x".repeat(MAX_SECRETS_FILE_BYTES);
  assert.throws(() => setSecret("too.big", hugeVal), /exceed the 1 MiB storage limit/);
  assert.equal(getSecret("existing.key"), "keep-me-safe", "prior secrets must stay intact after rejected oversized write");

  // If secrets.json on disk is already oversized, updateSecrets/setSecret/deleteSecret must fail closed instead of wiping it.
  const secretsFile = join(dir, "secrets.json");
  const backup = writeFileSync;
  void backup;
  const before = JSON.stringify({ "existing.key": `enc:${Buffer.from("keep-me-safe", "utf8").toString("base64")}`, pad: "y".repeat(MAX_SECRETS_FILE_BYTES + 128) });
  writeFileSync(secretsFile, before, { mode: 0o600 });
  assert.throws(() => setSecret("another.key", "v"), /exceeds the 1 MiB storage limit/);
  assert.throws(() => deleteSecret("existing.key"), /exceeds the 1 MiB storage limit/);
  // Clean up oversized file so any later test in this file sees a valid store.
  rmSync(secretsFile, { force: true });
});
