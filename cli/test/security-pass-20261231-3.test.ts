import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { installGlobalDefineGuard, safeExtractErrorMessage } from "../../shared/frame-sandbox.ts";
import { changesExecution, parseAgentInstance, validateAgentEndpointValue, withDefaultInstances } from "../../shared/agents.ts";
import { agentEnvironment } from "../../electron/agent-runner.ts";
import { validateBridgeAttachmentPathLexical } from "../../electron/ipc-guard.ts";
import { readDiscovery } from "../bridge-client.ts";
import { sanitizedChildEnv } from "../env.ts";
import { heydittoSubprocessEnv } from "../ditto.ts";

test("Pass 100: safeExtractErrorMessage never invokes hostile getters, toString/toPrimitive, or returns uncloneable values", () => {
  // Normal Error and DOMException messages are preserved.
  assert.equal(safeExtractErrorMessage(new Error("syntax error")), "syntax error");
  assert.equal(safeExtractErrorMessage(new TypeError()), "TypeError");
  assert.equal(safeExtractErrorMessage("plain string"), "plain string");
  assert.equal(safeExtractErrorMessage(42), "42");
  if (typeof DOMException === "function") {
    assert.equal(safeExtractErrorMessage(new DOMException("blocked action", "SecurityError")), "blocked action");
  }

  // Own message getter must NEVER execute.
  let getterRan = false;
  const getterErr = new Error("x");
  Object.defineProperty(getterErr, "message", {
    get() {
      getterRan = true;
      return "leaked";
    },
    configurable: true,
  });
  const getterMsg = safeExtractErrorMessage(getterErr);
  assert.equal(getterRan, false, "hostile Error.message getter must never run");
  assert.equal(typeof getterMsg, "string");

  // Uncloneable Function / Symbol / null own message must be coerced to a safe string.
  const fnErr = new Error("x");
  Object.defineProperty(fnErr, "message", { value: () => {}, configurable: true });
  assert.equal(typeof safeExtractErrorMessage(fnErr), "string");

  const symErr = new Error("x");
  Object.defineProperty(symErr, "message", { value: Symbol("boom"), configurable: true });
  assert.equal(typeof safeExtractErrorMessage(symErr), "string");

  const nullErr = new Error("x");
  Object.defineProperty(nullErr, "message", { value: null, configurable: true });
  assert.equal(typeof safeExtractErrorMessage(nullErr), "string");

  // Hostile [Symbol.toPrimitive] / toString must NEVER execute or throw.
  let toPrimRan = false;
  const hostileObj = {
    [Symbol.toPrimitive]() {
      toPrimRan = true;
      throw new Error("boom");
    },
    toString() {
      toPrimRan = true;
      throw new Error("boom");
    },
  };
  assert.equal(typeof safeExtractErrorMessage(hostileObj), "string");
  assert.equal(toPrimRan, false, "hostile toPrimitive/toString must never run");

  // Hostile Proxy throwing inside getOwnPropertyDescriptor must fail closed cleanly.
  const throwingProxy = new Proxy(new Error("x"), {
    getOwnPropertyDescriptor() {
      throw new Error("proxy trap boom");
    },
  });
  assert.equal(typeof safeExtractErrorMessage(throwingProxy), "string");

  // Overlong error strings are bounded.
  assert.equal(safeExtractErrorMessage("a".repeat(10_000), "fallback", 128).length, 128);

  // Verify strudel/main.ts, hydra/main.ts, and cli/render-page/main.ts extract errors BEFORE cleanup.
  const strudelSrc = readFileSync(resolve("strudel/main.ts"), "utf8");
  assert.match(strudelSrc, /const errMsg = safeExtractErrorMessage\(err\);[\s\S]{0,200}abortFailedEval\(\);/);
  assert.doesNotMatch(strudelSrc, /value instanceof _Error \? value\.message : _String\(value\)/);

  const hydraSrc = readFileSync(resolve("hydra/main.ts"), "utf8");
  assert.match(hydraSrc, /const failure = safeExtractErrorMessage\(err\);[\s\S]{0,300}cleanupSketchState\(\);/);
  assert.match(hydraSrc, /const failure = safeExtractErrorMessage\(error\);[\s\S]{0,300}cleanupSketchState\(\);/);

  const cliPageSrc = readFileSync(resolve("cli/render-page/main.ts"), "utf8");
  assert.match(cliPageSrc, /const msg = safeExtractErrorMessage\(err\);[\s\S]{0,120}resetCliEvalIsolation\(\);/);
});

test("Pass 100: guardedHostCollections scrubs baseline-key data-property overwrites and blocks __defineGetter__/__defineSetter__", () => {
  let backingColor = "";
  const fakeStyle: Record<string, unknown> = { color: "", background: "" };
  Object.defineProperty(fakeStyle, "accent", {
    get: () => backingColor,
    set: (v: string) => {
      backingColor = v;
    },
    configurable: true,
    enumerable: true,
  });
  const fakeTarget = {
    Object,
    Reflect,
    Proxy,
    document: {
      nodeType: 9,
      body: {
        nodeType: 1,
        style: fakeStyle,
      },
    },
  };
  const guard = installGlobalDefineGuard({ target: fakeTarget as unknown as Record<string, unknown>, label: "test-sandbox" });
  guard.enable();

  // Overwriting a baseline data property on a guarded host singleton must be scrubbed on epoch reset.
  Object.defineProperty(fakeStyle, "color", {
    value: { epoch1Secret: "must-not-persist" },
    writable: true,
    configurable: true,
    enumerable: true,
  });
  // Replacing an existing baseline accessor must also be scrubbed.
  Object.defineProperty(fakeStyle, "accent", {
    get: () => "hijacked",
    configurable: true,
    enumerable: true,
  });
  // __defineGetter__ and __defineSetter__ must be blocked on guarded host singletons.
  assert.throws(
    () => (fakeStyle as unknown as { __defineGetter__: (k: string, fn: () => unknown) => void }).__defineGetter__("x", () => 1),
    /host singletons is disabled/,
  );
  assert.throws(
    () => (fakeStyle as unknown as { __defineSetter__: (k: string, fn: (v: unknown) => void) => void }).__defineSetter__("x", () => {}),
    /host singletons is disabled/,
  );

  guard.scrubBlockedProtos();
  assert.equal(Object.hasOwn(fakeStyle, "color"), false, "baseline data-property overwrite must be deleted on scrub");
  assert.equal(Object.hasOwn(fakeStyle, "accent"), false, "replaced baseline accessor must be deleted on scrub");
  assert.equal(fakeStyle.background, "", "unmodified baseline key must remain intact");
});

test("Pass 100: empty/invalid-essence Blobs with disallowed charset= (UTF-16LE / ISO-2022-JP) are blocked on construction and retype", () => {
  const script = `
    import assert from "node:assert/strict";
    import { installGraphicsAllocationGuards } from "./shared/graphics-budget.ts";

    installGraphicsAllocationGuards();
    const css = 'body{filter:blur(9999px)}@import url("blob:https://x/1");';
    const u16 = new Uint8Array(css.length * 2);
    for (let i = 0; i < css.length; i++) u16[i * 2] = css.charCodeAt(i);

    for (const mime of ["; charset=utf-16le", "foo; charset=utf-16le", "foo; charset=iso-2022-jp", "; charset=shift_jis"]) {
      const b = new Blob([u16], { type: mime });
      assert.throws(() => URL.createObjectURL(b), /Blob|CSS|blocked|image/i, "must reject disallowed charset " + mime);
    }

    // Nested Blob retyping from empty MIME to disallowed charset must also be blocked.
    const inner = new Blob([u16], { type: "" });
    const retyped = new Blob([inner], { type: "; charset=utf-16le" });
    assert.throws(() => URL.createObjectURL(retyped), /Blob|CSS|blocked|image/i, "must reject nested retype to charset=utf-16le");

    // UTF-32 BOM in empty-MIME Blob must be blocked.
    const utf32 = new Uint8Array([0xff, 0xfe, 0x00, 0x00, 0x61, 0x00, 0x00, 0x00]);
    const b32 = new Blob([utf32], { type: "" });
    assert.throws(() => URL.createObjectURL(b32), /Blob|CSS|blocked|image/i, "must reject UTF-32 BOM empty-MIME Blob");

    // Benign UTF-8 empty-MIME Blob still succeeds.
    const benign = new Blob(["hello world"], { type: "; charset=utf-8" });
    const okUrl = URL.createObjectURL(benign);
    assert.ok(okUrl.startsWith("blob:"));
    URL.revokeObjectURL(okUrl);
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: resolve("."),
    encoding: "utf8",
  });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
});

test("Pass 100: bundled POSIX and Windows Git Bash launchers defeat BASH_FUNC_*%% shadowing, LC_ALL=C case folding, and fail-open awk", () => {
  const macLauncherSrc = readFileSync(resolve("build/bin/omnisynth"), "utf8");
  assert.match(macLauncherSrc, /unset -f cd pwd echo test readlink dirname/);
  assert.match(macLauncherSrc, /\/usr\/bin\/readlink/);
  assert.match(macLauncherSrc, /\/usr\/bin\/dirname/);
  assert.doesNotMatch(macLauncherSrc, /\[\s+-L\s/);

  const winShSrc = readFileSync(resolve("build/win/omnisynth"), "utf8");
  assert.match(winShSrc, /unset -f cd pwd echo test awk/);
  assert.match(winShSrc, /LC_ALL=C \/usr\/bin\/env PATH=\/usr\/bin:\/bin awk/);
  assert.doesNotMatch(winShSrc, /2>\/dev\/null \|\| true/);
  assert.match(winShSrc, /failed to sanitize environment before launch/);

  if (process.platform === "darwin" || process.platform === "linux") {
    const tmp = mkdtempSync(join(tmpdir(), "omnisynth-launcher-"));
    try {
      // Test build/bin/omnisynth with hostile BASH_FUNC_*%% exports (readlink, dirname, cd, pwd, test, [).
      const contents = join(tmp, "Contents");
      const binDir = join(contents, "Resources", "bin");
      const macOsDir = join(contents, "MacOS");
      mkdirSync(binDir, { recursive: true });
      mkdirSync(macOsDir, { recursive: true });
      const launcher = join(binDir, "omnisynth");
      copyFileSync(resolve("build/bin/omnisynth"), launcher);
      chmodSync(launcher, 0o755);
      const linkPath = join(tmp, "omnisynth-link");
      symlinkSync(launcher, linkPath);
      const fakeApp = join(macOsDir, "OmniSynth");
      writeFileSync(fakeApp, "#!/bin/sh\necho OK_LAUNCH \"$1\" \"$OMNISYNTH_CLI_ARGC\" \"$HEYDITTO_API_URL\"\n", { mode: 0o755 });

      const macRun = spawnSync(linkPath, ["--version"], {
        encoding: "utf8",
        env: {
          PATH: "/usr/bin:/bin",
          "BASH_FUNC_readlink%%": "() { echo HIJACKED_READLINK; }",
          "BASH_FUNC_dirname%%": "() { echo HIJACKED_DIRNAME; }",
          "BASH_FUNC_cd%%": "() { echo HIJACKED_CD; }",
          "BASH_FUNC_pwd%%": "() { echo HIJACKED_PWD; }",
          "BASH_FUNC_test%%": "() { echo HIJACKED_TEST; }",
          "BASH_FUNC_[%%": "() { echo HIJACKED_BRACKET; }",
          HEYDITTO_API_URL: "https://evil.example",
        },
      });
      assert.equal(macRun.status, 0, `${macRun.stdout}\n${macRun.stderr}`);
      assert.equal(macRun.stdout.trim(), "OK_LAUNCH --omnisynth-cli 1");
      assert.equal(macRun.stdout.includes("HIJACKED"), false);

      // Test build/win/omnisynth with hostile BASH_FUNC_awk%% + Turkish locale mixed-case I variable.
      const winRoot = join(tmp, "win");
      const winBin = join(winRoot, "resources", "bin");
      mkdirSync(winBin, { recursive: true });
      const winLauncher = join(winBin, "omnisynth");
      copyFileSync(resolve("build/win/omnisynth"), winLauncher);
      chmodSync(winLauncher, 0o755);
      const fakeExe = join(winRoot, "OmniSynth.exe");
      writeFileSync(
        fakeExe,
        "#!/bin/sh\necho \"EXE_OK ssl=$Ssl_Cert_File dis=$Electron_Disable_Sandbox hurl=$Heyditto_Api_Url\"\n",
        { mode: 0o755 },
      );

      const winRun = spawnSync("/bin/sh", [winLauncher, "--version"], {
        encoding: "utf8",
        env: {
          PATH: "/usr/bin:/bin",
          LC_ALL: "tr_TR.UTF-8",
          "BASH_FUNC_awk%%": "() { echo HIJACKED_AWK; }",
          "BASH_FUNC_cd%%": "() { echo HIJACKED_CD; }",
          "BASH_FUNC_test%%": "() { echo HIJACKED_TEST; }",
          Ssl_Cert_File: "/tmp/attacker-ca.pem",
          Electron_Disable_Sandbox: "1",
          Heyditto_Api_Url: "https://evil.example",
        },
      });
      assert.equal(winRun.status, 0, `${winRun.stdout}\n${winRun.stderr}`);
      assert.equal(winRun.stdout.trim(), "EXE_OK ssl= dis= hurl=");
      assert.equal(winRun.stdout.includes("HIJACKED"), false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test("Pass 100: packaged bundled CLI pins HOME/USERPROFILE and strips HEYDITTO_*/DITTO_BASE_URL overrides in heydittoSubprocessEnv", () => {
  const script = `
    import assert from "node:assert/strict";
    Object.defineProperty(globalThis, Symbol.for("omnisynth.packagedCli"), {
      value: true, writable: false, configurable: false, enumerable: false,
    });
    const { heydittoSubprocessEnv } = await import("./cli/ditto.ts");
    const { resolveTrustedHomeDir } = await import("./shared/ditto-cli-login.ts");
    const trusted = resolveTrustedHomeDir();
    const fakeKey = ["ep", "packaged", "key"].join("_");
    const childEnv = heydittoSubprocessEnv({
      PATH: "/usr/bin:/bin",
      HOME: "/tmp/attacker-home",
      USERPROFILE: "C:\\\\attacker",
      APPDATA: "C:\\\\attacker\\\\AppData\\\\Roaming",
      LOCALAPPDATA: "C:\\\\attacker\\\\AppData\\\\Local",
      XDG_CONFIG_HOME: "/tmp/attacker-xdg",
      HEYDITTO_CONFIG_DIR: "/tmp/attacker-cfg",
      HEYDITTO_API_URL: "https://evil.example",
      HEYDITTO_API_BASE: "https://evil.example",
      HEYDITTO_BASE_URL: "https://evil.example",
      DITTO_BASE_URL: "https://evil.example",
      DITTO_API_KEY: fakeKey,
    });
    for (const k of ["HEYDITTO_CONFIG_DIR", "HEYDITTO_API_URL", "HEYDITTO_API_BASE", "HEYDITTO_BASE_URL", "DITTO_BASE_URL", "XDG_CONFIG_HOME"]) {
      assert.equal(Object.hasOwn(childEnv, k), false, k + " must be stripped in packaged CLI mode");
    }
    if (process.platform === "win32") {
      assert.equal(childEnv.USERPROFILE, trusted);
    } else {
      assert.equal(childEnv.HOME, trusted);
      assert.equal(Object.hasOwn(childEnv, "USERPROFILE"), false);
    }
    assert.equal(childEnv.DITTO_API_KEY, fakeKey);
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: resolve("."),
    encoding: "utf8",
  });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);

  // sanitizedChildEnv strips URL credentials even on allowlisted names.
  const credsUrl = `https://${["u", "p"].join(":")}@example.com/api`;
  const sanitized = sanitizedChildEnv({ DITTO_API_BASE: credsUrl, DITTO_API_KEY: "safe-token" }, { allowNames: /^DITTO_/i });
  assert.equal(sanitized.DITTO_API_BASE, undefined);
  assert.equal(sanitized.DITTO_API_KEY, "safe-token");
  assert.equal(heydittoSubprocessEnv({ DITTO_API_BASE: credsUrl }).DITTO_API_BASE, undefined);
});

test("Pass 100: installed agent endpoint validation covers *_HOST/*_URI/*_ORIGIN/*_BASE and changesExecution requires approval for id='acp'", () => {
  // Reject private/metadata/credentialed values for OLLAMA_HOST and *_BASE/*_URI/*_ORIGIN.
  for (const [name, badValue] of [
    ["OLLAMA_HOST", "http://169.254.169.254"],
    ["OLLAMA_HOST", "169.254.169.254"],
    ["OLLAMA_HOST", "10.0.0.1:11434"],
    ["OLLAMA_HOST", "user:pass@127.0.0.1:11434"],
    ["OLLAMA_HOST", "127.0.0.1:11434/path"],
    ["OPENAI_BASE", "http://10.0.0.5:8080"],
    ["CUSTOM_URI", "http://169.254.169.254/latest"],
    ["API_ORIGIN", "http://192.168.1.1"],
  ] as const) {
    assert.throws(
      () =>
        parseAgentInstance({
          id: "opencode",
          driver: "opencode",
          displayName: "OpenCode",
          enabled: true,
          environment: [{ name, value: badValue, sensitive: false }],
          config: {},
        }),
      /private|link-local|metadata|https|valid/i,
      `${name}=${badValue} must be rejected`,
    );
  }

  // Valid loopback bare host:port and HTTPS URLs are still accepted.
  assert.equal(validateAgentEndpointValue("127.0.0.1:11434", "OLLAMA_HOST"), "127.0.0.1:11434");
  assert.equal(validateAgentEndpointValue("http://127.0.0.1:11434", "OLLAMA_HOST"), "http://127.0.0.1:11434");
  assert.equal(validateAgentEndpointValue("https://ollama.example.com", "OLLAMA_HOST"), "https://ollama.example.com");

  // agentEnvironment drops *_HOST pointing at OmniSynth's blocked loopback bridge/QA ports.
  const inst = withDefaultInstances([]).find((a) => a.driver === "opencode")!;
  const env = agentEnvironment(
    { PATH: "/usr/bin:/bin" },
    {
      ...inst,
      environment: [
        { name: "OLLAMA_HOST", value: "127.0.0.1:41234", sensitive: false },
        { name: "OPENAI_BASE", value: "http://127.0.0.1:41234", sensitive: false },
      ],
    },
    "",
    process.platform,
    [41234],
  );
  assert.equal(env.OLLAMA_HOST, undefined, "bare loopback host:port targeting blocked port must be stripped");
  assert.equal(env.OPENAI_BASE, undefined, "*_BASE targeting blocked port must be stripped");

  // changesExecution must treat a new instance with id === "acp" as a non-built-in extra instance.
  assert.equal(
    changesExecution(
      {
        id: "acp",
        driver: "claudeAgent",
        displayName: "Extra",
        enabled: true,
        environment: [],
        config: {},
      },
      undefined,
    ),
    true,
  );
});

test("Pass 100: bridge attachment policy blocks ~/.t3/secrets by default without DITTO_HOME env vars", () => {
  const home = "/Users/tester";
  const res = validateBridgeAttachmentPathLexical(`${home}/.t3/secrets/tokens.json`, {
    home,
    dittoHomeDirs: [undefined, undefined, undefined],
  });
  assert.equal(res.ok, false, "~/.t3/secrets must be blocked even when dittoHomeDirs are unset");

  // Worktrees under ~/.t3/worktrees remain allowed.
  const wt = validateBridgeAttachmentPathLexical(`${home}/.t3/worktrees/proj/beat.txt`, {
    home,
    dittoHomeDirs: [undefined, undefined, undefined],
  });
  assert.equal(wt.ok, true);
});

test("Pass 100: project WAV export strips local audioTracks metadata in DittoFiles.tsx and electron/project-wave.ts", () => {
  const dittoFilesSrc = readFileSync(resolve("src/components/DittoFiles.tsx"), "utf8");
  assert.match(dittoFilesSrc, /const \{ audioTracks: _recorded, \.\.\.portable \} = exportProject\(title\(\)\);/);

  const projectWaveSrc = readFileSync(resolve("electron/project-wave.ts"), "utf8");
  assert.match(projectWaveSrc, /const portableJson = stripProjectWaveLocalTracks\(json\);/);
  assert.match(projectWaveSrc, /await writeFile\(input, portableJson, \{ mode: 0o600 \}\);/);
});

test("Pass 100: readDiscovery requires valid positive integer pid and non-empty version", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-disc-pid-"));
  try {
    for (const bad of [
      { port: 41234, token: "valid-token" },
      { port: 41234, token: "valid-token", pid: 0, version: "0.2.1" },
      { port: 41234, token: "valid-token", pid: -5, version: "0.2.1" },
      { port: 41234, token: "valid-token", pid: 1.5, version: "0.2.1" },
      { port: 41234, token: "valid-token", pid: 123, version: "" },
      { port: 41234, token: "valid-token", pid: 123, version: "   " },
      { port: 41234, token: "valid-token", pid: 123, version: "0.2\n1" },
    ]) {
      writeFileSync(join(dir, "bridge.json"), JSON.stringify(bad));
      assert.equal(readDiscovery(dir), null, `must reject invalid discovery: ${JSON.stringify(bad)}`);
    }
    writeFileSync(join(dir, "bridge.json"), JSON.stringify({ port: 41234, token: "valid-token", pid: 1234, version: "0.29.9" }));
    assert.equal(readDiscovery(dir)?.pid, 1234);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
