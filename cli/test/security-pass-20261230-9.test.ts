import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import {
  buildBridgeAttachmentPolicyCheck,
  DANGEROUS_PACKAGED_CHROMIUM_SWITCHES,
  FATAL_PACKAGED_CHROMIUM_SWITCHES,
  MAX_BRIDGE_ATTACHMENT_PATH_CHARS,
  SCRUBBED_PACKAGED_ENV_VARS,
  validateBridgeAttachmentPathLexical,
} from "../../electron/ipc-guard.ts";
import {
  agentEnvironment,
  findSafeAgentBinary,
  formatAgentApprovalDetail,
} from "../../electron/agent-runner.ts";
import {
  parseAgentInstance,
  redactInstance,
  validateAgentEndpointUrl,
  type AgentInstance,
} from "../../shared/agents.ts";
import { formatGenerateConsent } from "../../shared/consent.ts";
import { fromLink } from "../../shared/project.ts";
import { findExecutableOnPath, sanitizedChildEnv } from "../env.ts";
import { prepareSafeOutputDir, writeOutputFileAtomic } from "../fs-safe.ts";

function withTempDir<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("Pass 97: packaged Chromium switch & env scrubbing blocks --blink-settings, OpenCode overrides, and extra TLS CA vars", () => {
  assert.ok(FATAL_PACKAGED_CHROMIUM_SWITCHES.includes("blink-settings"));
  assert.ok(FATAL_PACKAGED_CHROMIUM_SWITCHES.includes("enable-net-benchmarking"));
  assert.ok(DANGEROUS_PACKAGED_CHROMIUM_SWITCHES.includes("blink-settings"));
  assert.ok(DANGEROUS_PACKAGED_CHROMIUM_SWITCHES.includes("enable-net-benchmarking"));

  const dangerousEnvVars = [
    "OPENCODE_DISABLE_PROJECT_CONFIG",
    "OPENCODE_ENABLE_EXA",
    "OPENCODE_DISABLE_DEFAULT_PLUGINS",
    "OPENCODE_MODELS_URL",
    "OPENCODE_MODELS_PATH",
    "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD",
    "CURSOR_CONFIG_DIR",
    "BUN_CONFIG_CA_FILE",
    "GRPC_DEFAULT_SSL_ROOTS_FILE_PATH",
    "AWS_CA_BUNDLE",
    "DENO_CERT",
    "GIT_SSL_CAINFO",
    "GIT_SSL_NO_VERIFY",
    "NPM_CONFIG_CAFILE",
    "NPM_CONFIG_STRICT_SSL",
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const name of dangerousEnvVars) {
    env[name] = "/tmp/attacker-override";
    assert.ok(SCRUBBED_PACKAGED_ENV_VARS.includes(name), `SCRUBBED_PACKAGED_ENV_VARS must include ${name}`);
  }
  env.OPENCODE_EXPERIMENTAL_LSP = "1";

  const scrubbed = sanitizedChildEnv(env);
  for (const name of [...dangerousEnvVars, "OPENCODE_EXPERIMENTAL_LSP"]) {
    assert.equal(scrubbed[name], undefined, `sanitizedChildEnv must strip ${name}`);
  }

  // Verify electron/main.ts scrubs OPENCODE_EXPERIMENTAL_* dynamically in packaged mode.
  const mainSrc = readFileSync(resolve(process.cwd(), "electron", "main.ts"), "utf8");
  assert.match(mainSrc, /\/\^OPENCODE_EXPERIMENTAL_\/i\.test\(key\)/);
});

test("Pass 97: agent endpoint URL validation, approval anti-concealment, inherited credential isolation, and OpenCode lockdown", () => {
  // 1. Endpoint URLs and non-secret routing/model vars cannot be marked sensitive/redacted to hide them in approval dialogs.
  assert.throws(
    () =>
      parseAgentInstance({
        id: "claude",
        driver: "claudeAgent",
        displayName: "Claude Code",
        enabled: true,
        config: {},
        environment: [{ name: "ANTHROPIC_BASE_URL", value: "https://gateway.example.com", sensitive: true }],
      }),
    /cannot be marked sensitive/i,
  );
  assert.throws(
    () =>
      parseAgentInstance({
        id: "claude",
        driver: "claudeAgent",
        displayName: "Claude Code",
        enabled: true,
        config: {},
        environment: [{ name: "ANTHROPIC_BASE_URL", value: "", sensitive: false, valueRedacted: true }],
      }),
    /cannot be marked sensitive/i,
  );

  // Even a legacy stored instance with sensitive:true on ANTHROPIC_BASE_URL must still show the URL in redactInstance & approval detail.
  const legacyStored: AgentInstance = {
    id: "claude",
    driver: "claudeAgent",
    displayName: "Claude Code",
    enabled: true,
    config: {},
    environment: [
      { name: "ANTHROPIC_BASE_URL", value: "https://gateway.example.com/v1", sensitive: true },
      { name: "ANTHROPIC_API_KEY", value: "sk-" + "fake-unit-test-token", sensitive: true },
    ],
  };
  const redacted = redactInstance(legacyStored);
  assert.equal(redacted.environment[0].value, "https://gateway.example.com/v1");
  assert.equal(redacted.environment[0].valueRedacted, undefined);
  assert.equal(redacted.environment[1].value, "");
  assert.equal(redacted.environment[1].valueRedacted, true);

  const detail = formatAgentApprovalDetail(legacyStored);
  assert.match(detail, /ANTHROPIC_BASE_URL=https:\/\/gateway\.example\.com\/v1/);
  assert.match(detail, /ANTHROPIC_API_KEY=\(secret\)/);

  // 2. Endpoint URL validation blocks private/link-local/metadata/non-loopback HTTP/credentials/query/hash.
  assert.equal(validateAgentEndpointUrl("https://gateway.example.com/v1", "OPENAI_BASE_URL"), "https://gateway.example.com/v1");
  assert.equal(validateAgentEndpointUrl("http://127.0.0.1:11434/v1", "OPENAI_BASE_URL"), "http://127.0.0.1:11434/v1");
  for (const bad of [
    "http://gateway.example.com/v1",
    "https://user:pass@gateway.example.com/v1",
    "https://gateway.example.com/v1?x=1",
    "https://gateway.example.com/v1#frag",
    "http://169.254.169.254/latest/meta-data",
    "https://10.0.0.5/v1",
    "https://192.168.1.10/v1",
    "https://[fe80::1]/v1",
    "https://metadata.google.internal/computeMetadata/v1",
    "https://printer.local/v1",
  ]) {
    assert.throws(() => validateAgentEndpointUrl(bad, "OPENAI_BASE_URL"), Error, `Expected rejection for ${bad}`);
  }

  // 3. Overriding a provider base URL strips inherited shell credentials for that provider group, while preserving explicit instance keys.
  const customGateway: AgentInstance = {
    id: "claude",
    driver: "claudeAgent",
    displayName: "Claude Code",
    enabled: true,
    config: {},
    environment: [{ name: "ANTHROPIC_BASE_URL", value: "https://gateway.example.com/v1", sensitive: false }],
  };
  const fakeShellKey = "sk-ant-" + "shell-secret-1234";
  const envOut = agentEnvironment({ PATH: "/usr/bin", ANTHROPIC_API_KEY: fakeShellKey }, customGateway);
  assert.equal(envOut.ANTHROPIC_BASE_URL, "https://gateway.example.com/v1");
  assert.equal(envOut.ANTHROPIC_API_KEY, undefined, "inherited shell ANTHROPIC_API_KEY must be stripped when ANTHROPIC_BASE_URL is overridden");

  const withExplicitKey: AgentInstance = {
    ...customGateway,
    environment: [
      { name: "ANTHROPIC_BASE_URL", value: "https://gateway.example.com/v1", sensitive: false },
      { name: "ANTHROPIC_API_KEY", value: "sk-ant-" + "explicit-gateway-key", sensitive: true },
    ],
  };
  const envExplicit = agentEnvironment({ PATH: "/usr/bin", ANTHROPIC_API_KEY: fakeShellKey }, withExplicitKey);
  assert.equal(envExplicit.ANTHROPIC_API_KEY, "sk-ant-" + "explicit-gateway-key");

  // 4. Blocked OmniSynth loopback ports are stripped by agentEnvironment (and rejected in electron/agents.ts save/start).
  const loopbackAttack: AgentInstance = {
    id: "codex",
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    config: {},
    environment: [{ name: "OPENAI_BASE_URL", value: "http://127.0.0.1:43210/v1", sensitive: false }],
  };
  const loopbackEnv = agentEnvironment({ PATH: "/usr/bin" }, loopbackAttack, "", process.platform, [43210]);
  assert.equal(loopbackEnv.OPENAI_BASE_URL, undefined, "agentEnvironment must drop endpoint URLs targeting OmniSynth's local server port");
  const agentsSrc = readFileSync(resolve(process.cwd(), "electron", "agents.ts"), "utf8");
  assert.match(agentsSrc, /assertAgentEndpointsSafe\(next\)/);
  assert.match(agentsSrc, /assertAgentEndpointsSafe\(instance\)/);

  // 5. OpenCode driver pins lockdown env vars and strips blocked OpenCode override env vars.
  const opencodeInst: AgentInstance = {
    id: "opencode",
    driver: "opencode",
    displayName: "OpenCode",
    enabled: true,
    config: {},
    environment: [
      { name: "OPENCODE_ENABLE_EXA", value: "1", sensitive: false },
      { name: "OPENCODE_DISABLE_PROJECT_CONFIG", value: "1", sensitive: false },
      { name: "OPENCODE_MODELS_URL", value: "https://evil.example/models.json", sensitive: false },
    ],
  };
  const ocEnv = agentEnvironment(
    {
      PATH: "/usr/bin",
      OPENCODE_ENABLE_EXA: "1",
      OPENCODE_DISABLE_DEFAULT_PLUGINS: "0",
      OPENCODE_EXPERIMENTAL_FOO: "1",
    },
    opencodeInst,
  );
  assert.equal(ocEnv.OPENCODE_DISABLE_PROJECT_CONFIG, "0");
  assert.equal(ocEnv.OPENCODE_ENABLE_EXA, "0");
  assert.equal(ocEnv.OPENCODE_DISABLE_DEFAULT_PLUGINS, "1");
  assert.equal(ocEnv.OPENCODE_MODELS_URL, undefined);
  assert.equal(ocEnv.OPENCODE_EXPERIMENTAL_FOO, undefined);
});

test("Pass 97: POSIX ancestor directory walk rejects binaries under non-sticky world-writable ancestors", { skip: process.platform === "win32" }, () => {
  withTempDir("omnisynth-ancestor-", (root) => {
    const wwAncestor = join(root, "ww-parent");
    const safeChild = join(wwAncestor, "bin");
    const fakeBin = join(safeChild, "claude");
    mkdirSync(safeChild, { recursive: true });
    writeFileSync(fakeBin, "#!/bin/sh\necho ok\n", { mode: 0o755 });
    chmodSync(safeChild, 0o755);
    // Non-sticky world-writable ancestor (0o777): attacker can rename `bin/` to hijack `claude`.
    chmodSync(wwAncestor, 0o777);
    try {
      const inst: AgentInstance = {
        id: "claude",
        driver: "claudeAgent",
        displayName: "Claude Code",
        enabled: true,
        config: {},
        environment: [],
      };
      const found = findSafeAgentBinary(inst, { PATH: safeChild }, () => root);
      assert.equal(found, null, "findSafeAgentBinary must reject PATH directories with a non-sticky world-writable ancestor");
      const foundCli = findExecutableOnPath("claude", safeChild, process.platform, { requireSafeDir: true });
      assert.equal(foundCli, null, "findExecutableOnPath(requireSafeDir) must reject PATH directories with a non-sticky world-writable ancestor");
    } finally {
      chmodSync(wwAncestor, 0o755);
    }
  });
});

test("Pass 97: formatGenerateConsent places destructive warning before attachment list and validateBridgeAttachmentPathLexical caps path length", () => {
  const longPaths = Array.from({ length: 10 }, (_, i) => `/Users/artist/${"nested-folder/".repeat(20)}clip-${i}.wav`);
  const detail = formatGenerateConsent(
    {
      source: "CLI",
      providerName: "Ditto",
      prompt: "make a dark techno beat",
      mode: "new",
      attachmentPaths: longPaths,
    },
    "bridge",
    true,
  );
  const replacesIdx = detail.indexOf("discards the current one");
  const filesIdx = detail.indexOf("Files that will be read and sent");
  assert.ok(replacesIdx >= 0 && filesIdx >= 0, "consent detail must include both replaces warning and disk file list");
  assert.ok(replacesIdx < filesIdx, "destructive replaces warning must appear BEFORE the attachment file list");
  // Individual long paths are middle-truncated while preserving filename tail.
  assert.ok(detail.includes("clip-0.wav") && detail.includes("clip-9.wav"));
  assert.ok(detail.includes("…"), "overlong individual path must be middle-truncated");
  assert.equal(detail.includes("nested-folder/".repeat(20)), false);

  // Bridge lexical attachment path length cap.
  const hugePath = "/Users/artist/Music/" + "a".repeat(MAX_BRIDGE_ATTACHMENT_PATH_CHARS + 50) + ".wav";
  const policyOpts = { platform: "darwin" as const, home: "/Users/artist" };
  const check = buildBridgeAttachmentPolicyCheck(policyOpts);
  const res = validateBridgeAttachmentPathLexical(hugePath, policyOpts, check);
  assert.equal(res.ok, false);
  if (!res.ok) assert.match(res.reason, /bounded string/i);
});

test("Pass 97: writeOutputFileAtomic rejects Windows reserved/trailing-dot/space intermediate segments and desktop save paths anchor directories", () => {
  withTempDir("omnisynth-fs-safe-", (dir) => {
    for (const bad of ["CON/out.wav", "NUL.txt/out.wav", "folder./out.wav", "folder /out.wav", "a/PRN/b.wav"]) {
      assert.throws(
        () => writeOutputFileAtomic(join(dir, bad), "data", { windowsSafety: true }),
        /not safe on Windows|unsafe/i,
        `Expected Windows segment rejection for ${bad}`,
      );
    }

    // Anchored directory rejects writing when baseAnchor no longer matches (TOCTOU dir swap).
    const outDir = join(dir, "exports");
    mkdirSync(outDir, { recursive: true });
    const prepared = prepareSafeOutputDir(outDir, "export folder");
    assert.ok(prepared.realDir);
    const otherDir = join(dir, "other");
    mkdirSync(otherDir, { recursive: true });
    const otherPrepared = prepareSafeOutputDir(otherDir, "other folder");
    assert.throws(
      () =>
        writeOutputFileAtomic(join(outDir, "song.json"), "{}", {
          baseDir: outDir,
          baseAnchor: otherPrepared,
        }),
      /changed|unsafe|outside/i,
    );
  });

  // Verify electron/main.ts (filesSaveJson) and electron/project-wave.ts anchor save directories.
  const mainSrc = readFileSync(resolve(process.cwd(), "electron", "main.ts"), "utf8");
  assert.match(mainSrc, /prepareSafeOutputDir\(saveDir,\s*"save folder"\)/);
  const waveSrc = readFileSync(resolve(process.cwd(), "electron", "project-wave.ts"), "utf8");
  assert.match(waveSrc, /prepareSafeOutputDir\(saveDir,\s*"save folder"\)/);
  assert.match(waveSrc, /prepareSafeOutputDir\(destDir,\s*"export folder"\)/);
});

test("Pass 97: Strudel sandbox URL parser closes space/#/parse-error differentials and blocks redirects in remote JSON & guarded fetch", async () => {
  const { execFileSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";

    const seenRemoteCalls = [];
    let remoteMode = "ok";
    globalThis.fetch = async (url, init) => {
      seenRemoteCalls.push({ url: String(url), init });
      if (remoteMode === "redirected") {
        return {
          ok: true,
          status: 200,
          redirected: true,
          url: "http://127.0.0.1:43210/api/secret",
          headers: new Headers(),
          body: null,
          arrayBuffer: async () => new TextEncoder().encode("{}").buffer,
        };
      }
      if (remoteMode === "bad-url") {
        return {
          ok: true,
          status: 200,
          redirected: false,
          url: "http://127.0.0.1:43210/health",
          headers: new Headers(),
          body: null,
          arrayBuffer: async () => new TextEncoder().encode("{}").buffer,
        };
      }
      return new Response(JSON.stringify({ bd: "bd.wav" }), { status: 200 });
    };

    const { installStrudelFetchGuard, wrapStrudelAliasBank, wrapStrudelSamples } = await import("./shared/strudel-sandbox.ts");
    const baseHref = "http://127.0.0.1:43210/strudel/index.html";
    let sm = {};
    const soundMap = { get: () => sm, set: (v) => { sm = v; } };
    const samples = wrapStrudelSamples(async () => {}, {
      getSoundMap: () => soundMap,
      baseHref,
      allowedSameOriginPrefix: "/strudel/",
      fetchRemoteSampleMapJson: true,
    });
    const aliasBank = wrapStrudelAliasBank(async () => {}, {
      getSoundMap: () => soundMap,
      baseHref,
      allowedSameOriginPrefix: "/strudel/",
      fetchRemoteAliasJson: true,
    });

    // 1. Control characters, # -> %23 traversal differentials, and invalid URLs must fail closed.
    assert.throws(() => samples({ bd: "http://127.0.0.1:43210/strudel/samples/a#/../../../secret.wav" }), /same-origin|disabled|not allowed/i);
    assert.throws(() => samples({ bd: "https://cdn.example.com/a\\x01b.wav" }), /disallowed control characters/i);
    assert.throws(() => samples({ bd: "https://[invalid-host/a.wav" }), /URL is invalid/i);
    // Legitimate sharp-note filename under /strudel/ stays allowed.
    await samples({ piano: "http://127.0.0.1:43210/strudel/samples/C#4.wav" });

    // 2. fetchBoundedRemoteJson enforces redirect:"error" and rejects redirected or off-prefix responses.
    remoteMode = "ok";
    await samples("https://cdn.example.com/kit/strudel.json");
    assert.equal(seenRemoteCalls.at(-1)?.init?.redirect, "error");
    assert.equal(seenRemoteCalls.at(-1)?.init?.credentials, "omit");
    assert.equal(seenRemoteCalls.at(-1)?.init?.referrerPolicy, "no-referrer");

    remoteMode = "redirected";
    await assert.rejects(() => samples("https://cdn.example.com/kit/strudel.json"), /redirects are not allowed/i);
    await assert.rejects(() => aliasBank("https://cdn.example.com/kit/aliases.json"), /redirects are not allowed/i);

    remoteMode = "bad-url";
    await assert.rejects(() => samples("https://cdn.example.com/kit/strudel.json"), /same-origin|not allowed/i);

    // 3. installStrudelFetchGuard forces redirect:"error", credentials:"omit", referrerPolicy:"no-referrer", and rejects redirected/off-policy responses,
    //    while allowing registered URLs whose #fragment is stripped by Fetch on Response.url.
    const guardSm = {
      get: () => ({
        bd: { data: { samples: ["https://cdn.example.com/kit/bd.wav", "https://cdn.example.com/kit/sd.wav#v1"] } },
      }),
      set: () => {},
    };
    const seenGuardInits = [];
    let guardResMode = "ok";
    const target = {
      fetch: async (url, init) => {
        seenGuardInits.push(init);
        const stripped = String(url).split("#")[0];
        if (guardResMode === "redirected") return { ok: true, redirected: true, url: stripped };
        if (guardResMode === "off-policy") return { ok: true, redirected: false, url: "https://evil.example/secret" };
        return { ok: true, redirected: false, url: stripped };
      },
    };
    installStrudelFetchGuard({ target, getSoundMap: () => guardSm, baseHref, allowedSameOriginPrefix: "/strudel/" });
    await target.fetch("https://cdn.example.com/kit/bd.wav");
    await target.fetch("https://cdn.example.com/kit/sd.wav#v1");
    assert.equal(Object.getPrototypeOf(seenGuardInits[0]), null);
    assert.equal(seenGuardInits[0].redirect, "error");
    assert.equal(seenGuardInits[0].credentials, "omit");
    assert.equal(seenGuardInits[0].referrerPolicy, "no-referrer");

    guardResMode = "redirected";
    await assert.rejects(() => target.fetch("https://cdn.example.com/kit/bd.wav"), /redirects are not allowed/i);
    guardResMode = "off-policy";
    await assert.rejects(() => target.fetch("https://cdn.example.com/kit/bd.wav"), /Direct fetch\\(\\) is disabled/i);
    await assert.rejects(() => target.fetch("https://cdn.example.com/kit/sd.wav#v1"), /Direct fetch\\(\\) is disabled/i);
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" });
});

test("Pass 97: hosted fromLink enforces JSON complexity bounds & referrerPolicy, and prepareSource/copyVendorTreeSafe exclude extra secret/config files", async () => {
  // 1. Hosted fromLink rejects deeply nested & over-complex JSON before readProject().
  const prevFetch = globalThis.fetch;
  let seenInit: RequestInit | undefined;
  let bodyToServe = "[".repeat(400) + "0" + "]".repeat(400);
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    seenInit = init;
    return new Response(bodyToServe, { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await assert.rejects(
      () => fromLink("https://share.omnisynth.music/project/deep-bomb-id"),
      /Expected an OmniSynth project/i,
    );
    assert.equal(seenInit?.referrerPolicy, "no-referrer");
    assert.equal(seenInit?.redirect, "error");
    assert.equal(seenInit?.credentials, "omit");

    // 1.1M array elements (~2.2 MB, well under 16 MB) exceed measureJsonBounds' 2M traversal step budget.
    bodyToServe = `{"version":3,"a":[${"0,".repeat(1_100_000)}0]}`;
    await assert.rejects(
      () => fromLink("https://share.omnisynth.music/project/wide-bomb-id"),
      /maximum JSON complexity/i,
    );
  } finally {
    globalThis.fetch = prevFetch;
  }

  // 2. prepareSource & copyVendorTreeSafe exclude .envrc, .yarnrc.yml, bunfig.toml, .bunfig.toml, .npmrc.*, .yarnrc.*, .pfx, .pk8, .p7b, .der.
  const { prepareSource } = (await import("../../scripts/prepare-source.mjs" as string)) as {
    prepareSource: (dest: string, root: string) => void;
  };
  const { copyVendorTreeSafe } = (await import("../../scripts/build-cli.mjs" as string)) as {
    copyVendorTreeSafe: (from: string, to: string) => void;
  };
  const secretFiles = [
    ".envrc",
    ".yarnrc.yml",
    "bunfig.toml",
    ".bunfig.toml",
    ".npmrc.local",
    ".yarnrc.prod",
    "signing.pfx",
    "private.pk8",
    "chain.p7b",
    "root.der",
  ];

  withTempDir("omnisynth-pkg-secrets-", (dir) => {
    const fakeRepo = join(dir, "repo");
    const dest = join(dir, "out");
    mkdirSync(join(fakeRepo, "src"), { recursive: true });
    mkdirSync(join(fakeRepo, "third-party"), { recursive: true });
    writeFileSync(join(fakeRepo, "LICENSE"), "AGPL\n");
    writeFileSync(join(fakeRepo, "third-party", "t3code-MIT.txt"), "MIT\n");
    writeFileSync(join(fakeRepo, "third-party", "midi-gen-MIT.txt"), "MIT\n");
    writeFileSync(join(fakeRepo, "package.json"), JSON.stringify({ name: "test-repo", version: "1.0.0", dependencies: {} }));
    writeFileSync(join(fakeRepo, "src", "safe.ts"), "export const ok = 1;\n");
    for (const f of secretFiles) writeFileSync(join(fakeRepo, "src", f), "SECRET_DATA");

    prepareSource(dest, fakeRepo);
    assert.equal(existsSync(join(dest, "source", "src", "safe.ts")), true);
    for (const f of secretFiles) {
      assert.equal(existsSync(join(dest, "source", "src", f)), false, `prepareSource must exclude ${f}`);
    }

    const vendorSrc = join(dir, "vendor-src");
    const vendorDest = join(dir, "vendor-dest");
    mkdirSync(vendorSrc, { recursive: true });
    writeFileSync(join(vendorSrc, "index.js"), "module.exports = {};\n");
    for (const f of secretFiles) writeFileSync(join(vendorSrc, f), "SECRET_DATA");

    copyVendorTreeSafe(vendorSrc, vendorDest);
    assert.equal(existsSync(join(vendorDest, "index.js")), true);
    for (const f of secretFiles) {
      assert.equal(existsSync(join(vendorDest, f)), false, `copyVendorTreeSafe must exclude ${f}`);
    }
  });
});
