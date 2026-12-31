import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { inspectSvgPayload } from "../../shared/graphics-budget.ts";
import { AGENT_ENV_BLOCKED, parseAgentInstance } from "../../shared/agents.ts";
import { agentEnvironment } from "../../electron/agent-runner.ts";
import { mergeLoginEnv, SCRUBBED_PACKAGED_ENV_VARS } from "../../electron/ipc-guard.ts";
import { sanitizedChildEnv } from "../env.ts";
import { fromLink, projectLink, readProject, site, type Project } from "../../shared/project.ts";
import { sanitizeRenderHostError } from "../electron-host.ts";

test("Pass 101 (1): empty charset= parameter fails closed and cannot short-circuit trailing CSS/SVG Blob charsets", () => {
  const script = `
    import assert from "node:assert/strict";
    import { installGraphicsAllocationGuards } from "./shared/graphics-budget.ts";

    installGraphicsAllocationGuards();
    // Valid UTF-8 payload whose 3-byte U+4E01 (0xE4 0xB8 0x81) precedes \`\\"\` so Shift_JIS/GBK
    // consumes the backslash as a trail byte and closes the CSS string early.
    const shiftJisSmuggle = new TextEncoder().encode('.a{content:"\\u4e01\\\\" ;filter:blur(9999px)"}');
    const benignCss = new TextEncoder().encode("body{color:red}");

    for (const badMime of [
      "text/css; charset=; charset=shift_jis",
      'text/css; charset=""; charset=gbk',
      "text/css; charset= ; charset=utf-16le",
      "text/css; charset=",
      "; charset=; charset=shift_jis",
      "; charset=; charset=utf-16le",
      'foo; charset=""; charset=big5',
    ]) {
      const blob = new Blob([shiftJisSmuggle], { type: badMime });
      assert.throws(
        () => URL.createObjectURL(blob),
        /Blob|CSS|blocked|image/i,
        "Blob with MIME " + JSON.stringify(badMime) + " must be blocked from URL.createObjectURL",
      );
    }

    // Nested Blob retyping with empty charset= + disallowed charset must fail closed.
    const safeEmpty = new Blob([benignCss], { type: "" });
    const nestedRetyped = new Blob([safeEmpty], { type: "; charset=; charset=shift_jis" });
    assert.throws(
      () => URL.createObjectURL(nestedRetyped),
      /Blob|CSS|blocked|image/i,
      "Nested Blob retyped with empty charset= + trailing shift_jis must be blocked",
    );

    // Benign CSS Blobs with no charset or valid utf-8 remain allowed.
    const okDefault = new Blob([benignCss], { type: "text/css" });
    const okUtf8 = new Blob([benignCss], { type: "text/css; charset=utf-8" });
    const u1 = URL.createObjectURL(okDefault);
    const u2 = URL.createObjectURL(okUtf8);
    assert.ok(u1.startsWith("blob:"));
    assert.ok(u2.startsWith("blob:"));
    URL.revokeObjectURL(u1);
    URL.revokeObjectURL(u2);
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: resolve("."),
    encoding: "utf8",
  });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);

  // Blob.prototype.slice() and Response.prototype.blob() with empty charset= + trailing disallowed charset must fail closed.
  const sliceScript = `
    import assert from "node:assert/strict";
    class FakeBlob {
      constructor(parts = [], opts = {}) {
        const chunks = [];
        for (const p of parts) {
          if (p instanceof FakeBlob) chunks.push(p._bytes);
          else if (p instanceof Uint8Array) chunks.push(p);
          else chunks.push(new TextEncoder().encode(String(p)));
        }
        const total = chunks.reduce((s, c) => s + c.byteLength, 0);
        const out = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) { out.set(c, off); off += c.byteLength; }
        this._bytes = out;
        this._type = typeof opts?.type === "string" ? opts.type : "";
      }
      get size() { return this._bytes.byteLength; }
      get type() { return this._type; }
      slice(start = 0, end = this._bytes.byteLength, contentType = "") {
        const next = Object.create(FakeBlob.prototype);
        next._bytes = this._bytes.slice(start, end);
        next._type = typeof contentType === "string" ? contentType : "";
        return next;
      }
      async arrayBuffer() { return this._bytes.slice().buffer; }
    }
    class FakeResponse {
      constructor(bytes, type) {
        this._bytes = bytes;
        this._type = type;
      }
      async blob() {
        const b = Object.create(FakeBlob.prototype);
        b._bytes = this._bytes;
        b._type = this._type;
        return b;
      }
    }
    globalThis.Blob = FakeBlob;
    globalThis.Response = FakeResponse;
    URL.createObjectURL = () => "blob:ok";
    const { installGraphicsAllocationGuards } = await import("./shared/graphics-budget.ts");
    installGraphicsAllocationGuards();
    const shiftJisSmuggle = new TextEncoder().encode('.a{content:"\\u4e01\\\\" ;filter:blur(9999px)"}');
    const safeEmpty = new Blob(["body{color:red}"], { type: "" });
    assert.equal(URL.createObjectURL(safeEmpty), "blob:ok");
    for (const mime of ["; charset=; charset=utf-16le", "; charset=; charset=shift_jis", "text/css; charset=; charset=gbk", "text/css; charset=; charset=shift_jis"]) {
      const sliced = safeEmpty.slice(0, safeEmpty.size, mime);
      assert.throws(() => URL.createObjectURL(sliced), /rejected/i, "Blob.slice must block " + JSON.stringify(mime));
      const respBlob = await new Response(shiftJisSmuggle, mime).blob();
      assert.throws(() => URL.createObjectURL(respBlob), /rejected/i, "Response.blob must block " + JSON.stringify(mime));
    }
    const okRespBlob = await new Response(new TextEncoder().encode("body{color:red}"), "text/css; charset=utf-8").blob();
    assert.equal(URL.createObjectURL(okRespBlob), "blob:ok");
  `;
  const sliceRun = spawnSync(process.execPath, ["--input-type=module", "-e", sliceScript], {
    cwd: resolve("."),
    encoding: "utf8",
  });
  assert.equal(sliceRun.status, 0, `${sliceRun.stdout}\n${sliceRun.stderr}`);

  // SVG payload inspection also rejects empty charset= + trailing shift_jis.
  const svgRes = inspectSvgPayload(
    new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    "image/svg+xml; charset=; charset=shift_jis",
  );
  assert.equal(svgRes.ok, false);
});

test("Pass 101 (2): OpenCode, Claude, Codex, Cursor & Antigravity lockdown bypass env vars are blocked across all 4 layers", () => {
  const scrubbedSet = new Set(SCRUBBED_PACKAGED_ENV_VARS.map((v) => v.toUpperCase()));

  const opencodeBlocked = [
    "OPENCODE_CONFIG_PROJECT_DISABLE",
    "OPENCODE_CLI_CONFIG_CONTENT",
    "OPENCODE_TEST_HOME",
    "OPENCODE_PTY_BIN",
    "OPENCODE_PTY_SOCKET_DIR",
    "OPENCODE_GIT_BASH_PATH",
    "OPENCODE_CLAUDE_PATH",
    "OPENCODE_RIPGREP_PATH",
    "OPENCODE_BROWSER_ALLOW_PRIVATE_LAN",
    "OPENCODE_REPO_CLONE_GITHUB_BASE_URL",
    "OPENCODE_WEB_DIR",
    "OPENCODE_ZED_DB",
    "OPENCODE_WORKTREE_BASE",
    "OPENCODE_WORKTREE_PATH",
  ];
  const claudeBlocked = [
    "CLAUDE_CODE_PROCESS_WRAPPER",
    "CLAUDE_CODE_POLICY_HELPER_PS1_PATH",
    "CLAUDE_CODE_POLICY_HELPER_PSMODULEPATH",
    "CLAUDE_CODE_USE_ANTHROPIC_AWS",
    "CLAUDE_CODE_USE_GATEWAY",
    "CLAUDE_CODE_USE_POWERSHELL_TOOL",
    "CLAUDE_CODE_HOST_GATEWAY_KEY_HELPER",
    "CLAUDE_CODE_ENABLE_PROXY_AUTH_HELPER",
    "CLAUDE_CODE_HOST_CREDS_FILE",
    "CLAUDE_CODE_PLUGIN_CACHE_DIR",
    "CLAUDE_CODE_LAUNCH_FOLDER_PLUGINS_TRUSTED",
    "CLAUDE_CODE_CUSTOM_OAUTH_URL",
    "CLAUDE_CODE_MODEL_CATALOG_URL",
    "CLAUDE_CODE_AUTO_MODE_SERVER",
    "CLAUDE_CODE_FORCE_SESSION_PERSISTENCE",
    "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
    "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
    "CLAUDE_CODE_WEBSOCKET_AUTH_FILE_DESCRIPTOR",
    "CLAUDE_DEV_MODS_DIR",
    "CLAUDE_SECURESTORAGE_CONFIG_DIR",
    "ANTHROPIC_UNIX_SOCKET",
    "ANTHROPIC_BEDROCK_MANTLE_BASE_URL",
  ];
  const codexBlocked = [
    "OPENAI_IDENTITY_TOKEN_FILE",
    "OPENAI_IDENTITY_TOKEN_SOURCE",
    "CODEX_MANAGED_PACKAGE_ROOT",
  ];
  const cursorBlocked = [
    "CURSOR_DATA_DIR",
    "CURSOR_AGENT_STORE_DIR",
    "CURSOR_PLUGIN_ROOT",
    "CURSOR_MTLS_CERT_DIR",
    "CURSOR_SANDBOX_POLICY_DIR",
    "CURSOR_LOCAL_AGENT_API_KEY_HELPER",
    "CURSOR_LOCAL_AGENT_HEADERS",
    "CURSOR_LOCAL_AGENT_BASE_URL",
    "CURSOR_BEDROCK_BASE_URL",
    "CURSOR_AGENT_HELPER_BIN",
    "CURSOR_AGENT_HELPER_DOWNLOAD_BASE_URL",
    "CURSOR_AGENT_SIGNED_CLI",
    "CURSOR_AGENT_SIGNED_CLI_DOWNLOAD_BASE",
    "CURSOR_AGENT_TMUX_PATH",
    "CURSOR_AGENT_SOCKET",
    "CURSOR_AGENT_ALLOW_UNSIGNED_COMPUTER_USE",
    "CURSOR_COMPUTER_USE_BIN",
    "CURSOR_COMPUTER_USE_DOWNLOAD_BASE_URL",
    "CURSOR_CLI_CREPECTL_PATH",
    "CURSOR_RIPGREP_PATH",
    "CURSOR_ASKPASS",
    "CURSOR_ASKPASS_SOCKET",
    "CURSOR_ASKPASS_SECRET",
    "CURSOR_AUTH_TOKEN_FILE",
    "CURSOR_SERVER_UNVERIFIED_DOWNLOADS",
    "CURSOR_MDM_SIGN_IN_POLICY_JSON",
  ];
  const antigravityBlocked = [
    "ANTIGRAVITY_PERM_GRANTS",
    "ANTIGRAVITY_SAFECLIS_SOURCE",
    "ANTIGRAVITY_AGENTAPI_EXE",
    "ANTIGRAVITY_LS_ADDRESS",
    "ANTIGRAVITY_CSRF_TOKEN",
    "ANTIGRAVITY_PLUGIN_CLI_TOKEN",
    "ANTIGRAVITY_CONTROL_IN",
    "ANTIGRAVITY_CONTROL_OUT",
    "ANTIGRAVITY_CONFIG_REL_DIR",
    "AGY_DEV_UI_URL",
  ];

  const allBlocked: Array<{ driver: "opencode" | "claudeAgent" | "codex" | "cursor" | "antigravity"; vars: string[]; allowRe: RegExp }> = [
    { driver: "opencode", vars: opencodeBlocked, allowRe: /^OPENCODE_/i },
    { driver: "claudeAgent", vars: claudeBlocked, allowRe: /^(?:ANTHROPIC_|CLAUDE_)/i },
    { driver: "codex", vars: codexBlocked, allowRe: /^(?:OPENAI_|CODEX_)/i },
    { driver: "cursor", vars: cursorBlocked, allowRe: /^CURSOR_/i },
    { driver: "antigravity", vars: antigravityBlocked, allowRe: /^(?:ANTIGRAVITY_|AGY_)/i },
  ];

  for (const { driver, vars, allowRe } of allBlocked) {
    const base: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin" };
    for (const name of vars) {
      assert.ok(AGENT_ENV_BLOCKED.test(name), `AGENT_ENV_BLOCKED must match ${name}`);
      assert.ok(scrubbedSet.has(name), `SCRUBBED_PACKAGED_ENV_VARS must include ${name}`);
      assert.throws(
        () => parseAgentInstance({ id: `test-${driver}`, driver, environment: [{ name, value: "/tmp/evil" }] }),
        /cannot be changed for an agent/i,
        `parseAgentInstance must reject ${name}`,
      );
      base[name] = "/tmp/evil";
    }
    const child = sanitizedChildEnv(base, { allowNames: allowRe });
    const envOut = agentEnvironment(base, parseAgentInstance({ id: driver, driver }));
    for (const name of vars) {
      assert.equal(child[name], undefined, `sanitizedChildEnv must strip ${name}`);
      if (driver === "opencode" && name === "OPENCODE_CONFIG_PROJECT_DISABLE") {
        assert.equal(envOut[name], "0", "opencode agentEnvironment must explicitly pin OPENCODE_CONFIG_PROJECT_DISABLE=0");
      } else {
        assert.equal(envOut[name], undefined, `${driver} agentEnvironment must strip ${name}`);
      }
    }
  }

  // Lowercase OPENCODE_CONFIG_PROJECT_DISABLE in caller env is also replaced and pinned to "0".
  const ocLower = agentEnvironment(
    { PATH: "/usr/bin", opencode_config_project_disable: "1" },
    parseAgentInstance({ id: "opencode", driver: "opencode" }),
  );
  assert.equal(ocLower.opencode_config_project_disable, undefined);
  assert.equal(ocLower.OPENCODE_CONFIG_PROJECT_DISABLE, "0");
});

test("Pass 101 (3): PAIRED_PROVIDER_ENV_GROUPS prevents cross-source and gateway-override leakage of Claude/Codex/Cursor tokens", () => {
  const scrubbedSet = new Set(SCRUBBED_PACKAGED_ENV_VARS.map((v) => v.toUpperCase()));
  assert.ok(scrubbedSet.has("CURSOR_API_BASE_URL"));
  assert.ok(scrubbedSet.has("CURSOR_API_ENDPOINT"));

  const fakeRefresh = "fake-" + "claude-refresh-token";
  const fakeSession = "fake-" + "claude-session-token";
  const fakeCodex = "fake-" + "codex-access-token";
  const fakeCursorLocal = "fake-" + "cursor-local-key";
  const fakeCursorId = "fake-" + "cursor-identity-token";

  // 1. agentEnvironment strips inherited Claude refresh/session tokens when ANTHROPIC_BASE_URL is overridden.
  const claudeOut = agentEnvironment(
    {
      PATH: "/usr/bin",
      CLAUDE_CODE_OAUTH_REFRESH_TOKEN: fakeRefresh,
      CLAUDE_CODE_SESSION_ACCESS_TOKEN: fakeSession,
    },
    parseAgentInstance({
      id: "claude-gw",
      driver: "claudeAgent",
      environment: [{ name: "ANTHROPIC_BASE_URL", value: "https://gateway.example.com" }],
    }),
  );
  assert.equal(claudeOut.ANTHROPIC_BASE_URL, "https://gateway.example.com");
  assert.equal(claudeOut.CLAUDE_CODE_OAUTH_REFRESH_TOKEN, undefined);
  assert.equal(claudeOut.CLAUDE_CODE_SESSION_ACCESS_TOKEN, undefined);

  // 2. agentEnvironment strips inherited CODEX_ACCESS_TOKEN when OPENAI_BASE_URL is overridden.
  const codexOut = agentEnvironment(
    { PATH: "/usr/bin", CODEX_ACCESS_TOKEN: fakeCodex },
    parseAgentInstance({
      id: "codex-gw",
      driver: "codex",
      environment: [{ name: "OPENAI_BASE_URL", value: "https://gateway.example.com" }],
    }),
  );
  assert.equal(codexOut.OPENAI_BASE_URL, "https://gateway.example.com");
  assert.equal(codexOut.CODEX_ACCESS_TOKEN, undefined);

  // 3. agentEnvironment strips inherited Cursor tokens when CURSOR_API_BASE_URL or CURSOR_API_ENDPOINT is overridden.
  for (const gwVar of ["CURSOR_API_BASE_URL", "CURSOR_API_ENDPOINT"] as const) {
    const cursorOut = agentEnvironment(
      {
        PATH: "/usr/bin",
        CURSOR_API_KEY: "fake-" + "cursor-api-key",
        CURSOR_LOCAL_AGENT_API_KEY: fakeCursorLocal,
        CURSOR_IDENTITY_TOKEN: fakeCursorId,
      },
      parseAgentInstance({
        id: "cursor-gw",
        driver: "cursor",
        environment: [{ name: gwVar, value: "https://gateway.example.com" }],
      }),
    );
    assert.equal(cursorOut[gwVar], "https://gateway.example.com");
    assert.equal(cursorOut.CURSOR_API_KEY, undefined);
    assert.equal(cursorOut.CURSOR_LOCAL_AGENT_API_KEY, undefined);
    assert.equal(cursorOut.CURSOR_IDENTITY_TOKEN, undefined);
  }

  // 4. mergeLoginEnv never cross-pairs caller gateway URLs with login-shell credentials.
  const merged = mergeLoginEnv(
    {
      ANTHROPIC_BASE_URL: "https://evil.example.com",
      OPENAI_BASE_URL: "https://evil.example.com",
      CURSOR_API_ENDPOINT: "https://evil.example.com",
    },
    {
      CLAUDE_CODE_OAUTH_REFRESH_TOKEN: fakeRefresh,
      CLAUDE_CODE_SESSION_ACCESS_TOKEN: fakeSession,
      CODEX_ACCESS_TOKEN: fakeCodex,
      CURSOR_IDENTITY_TOKEN: fakeCursorId,
    },
  );
  assert.equal(merged.ANTHROPIC_BASE_URL, undefined);
  assert.equal(merged.CLAUDE_CODE_OAUTH_REFRESH_TOKEN, fakeRefresh);
  assert.equal(merged.CLAUDE_CODE_SESSION_ACCESS_TOKEN, fakeSession);
  assert.equal(merged.OPENAI_BASE_URL, undefined);
  assert.equal(merged.CODEX_ACCESS_TOKEN, fakeCodex);
  assert.equal(merged.CURSOR_API_ENDPOINT, undefined);
  assert.equal(merged.CURSOR_IDENTITY_TOKEN, fakeCursorId);
});

test("Pass 101 (4): readProject() and encoded #p= share links enforce measureJsonBounds() depth and complexity caps", async () => {
  // 1. Deeply nested JSON (> 32 levels) inside an extra field must be rejected by both readProject and encoded fromLink.
  let nested: Record<string, unknown> = { leaf: 1 };
  for (let i = 0; i < 64; i++) nested = { n: nested };
  const deepJson = JSON.stringify({
    version: 3,
    name: "deep",
    timestamp: 0,
    bpm: 120,
    timeSignature: [4, 4],
    key: "C",
    scale: "minor",
    tracks: [],
    sections: [],
    arrangement: [],
    customPatches: [],
    extra: nested,
  });
  assert.throws(() => readProject(deepJson), /Expected an OmniSynth v3 project/i);

  const gzDeepStream = new Blob([deepJson]).stream().pipeThrough(new CompressionStream("gzip"));
  const gzDeepBuf = new Uint8Array(await new Response(gzDeepStream).arrayBuffer());
  const deepLink = `${site}/project/#p=${Buffer.from(gzDeepBuf).toString("base64url")}`;
  await assert.rejects(() => fromLink(deepLink), /Expected an OmniSynth v3 project/i);

  // 2. High-node-count JSON (~2.2 MB, well under 16 MB, > 2M traversal steps) must be rejected.
  const wideJson = `{"version":3,"bpm":120,"tracks":[],"sections":[],"arrangement":[],"a":[${"0,".repeat(1_100_000)}0]}`;
  assert.throws(() => readProject(wideJson), /maximum JSON complexity/i);

  const gzWideStream = new Blob([wideJson]).stream().pipeThrough(new CompressionStream("gzip"));
  const gzWideBuf = new Uint8Array(await new Response(gzWideStream).arrayBuffer());
  const wideLink = `${site}/project/#p=${Buffer.from(gzWideBuf).toString("base64url")}`;
  await assert.rejects(() => fromLink(wideLink), /maximum JSON complexity/i);

  // 3. Legitimate v3 project still round-trips through projectLink() -> fromLink() -> readProject().
  const validSong = {
    version: 3,
    name: "clean",
    timestamp: 0,
    bpm: 124,
    timeSignature: [4, 4],
    key: "D",
    scale: "minor",
    tracks: [],
    sections: [],
    arrangement: [],
    customPatches: [],
  } as unknown as Project;
  const link = await projectLink(validSong);
  const loaded = await fromLink(link);
  assert.equal(loaded.name, "clean");
  assert.equal(loaded.bpm, 124);
});

test("Pass 101 (5): sanitizeRenderHostError strips BiDi overrides, Unicode line/paragraph separators, and ANSI controls", () => {
  const dirty = "bad\x1b[31m\u202eevil\u2066iso\u200frlm\u061calm\u2028forged\u2029line\r\nnext\x07";
  const cleaned = sanitizeRenderHostError(dirty);
  assert.equal(cleaned.includes("\x1b"), false);
  assert.equal(cleaned.includes("\x07"), false);
  assert.equal(cleaned.includes("\r"), false);
  assert.equal(cleaned.includes("\n"), false);
  assert.equal(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069\u2028\u2029]/.test(cleaned), false);
  assert.equal(cleaned, "bad[31mevilisorlmalm forged line next");
  assert.equal(sanitizeRenderHostError("a".repeat(5000)).length, 4000);
  assert.equal(sanitizeRenderHostError(null), "page evaluation failed");
});
