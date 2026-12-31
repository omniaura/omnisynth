import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { agentEnvironment, withPrivateTemp } from "../../electron/agent-runner.ts";
import { extractBundledCliArgs, resolveTrustedDefaultUserDataDir } from "../../electron/ipc-guard.ts";
import { withDefaultInstances } from "../../shared/agents.ts";
import { defaultBridgeDir } from "../../shared/bridge-discovery.ts";
import { assertSafeCssDataImages, installGraphicsAllocationGuards } from "../../shared/graphics-budget.ts";
import { readDiscovery } from "../bridge-client.ts";
import { sanitizedBrowserEnv } from "../browser.ts";
import { heydittoSubprocessEnv } from "../ditto.ts";
import { sanitizedChildEnv } from "../env.ts";

test("Pass 99: CSSStyleSheet constructor guard blocks baseURL data:/blob: bypasses and seals constructor", () => {
  const prevCtor = (globalThis as Record<string, unknown>).CSSStyleSheet;
  const prevMediaList = (globalThis as Record<string, unknown>).MediaList;

  const mediaTexts = new WeakMap<FakeMediaList, string>();
  class FakeMediaList {
    constructor(text = "") {
      mediaTexts.set(this, text);
    }
    get mediaText(): string {
      const val = mediaTexts.get(this);
      if (val === undefined) throw new TypeError("Illegal invocation");
      return val;
    }
  }
  const constructedInits: unknown[] = [];
  class FakeCSSStyleSheet {
    baseURL: string | null;
    media: unknown;
    disabled: boolean;
    constructor(init?: Record<string, unknown>) {
      constructedInits.push(init);
      this.baseURL = typeof init?.baseURL === "string" ? init.baseURL : null;
      this.media = init?.media ?? "";
      this.disabled = Boolean(init?.disabled);
    }
    replaceSync(_text: string): void {}
    replace(_text: string): Promise<this> {
      return Promise.resolve(this);
    }
    insertRule(_rule: string): number {
      return 0;
    }
    addRule(_sel?: string, _style?: string): number {
      return -1;
    }
  }

  Object.defineProperty(globalThis, "MediaList", {
    value: FakeMediaList,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(globalThis, "CSSStyleSheet", {
    value: FakeCSSStyleSheet,
    writable: true,
    configurable: true,
  });

  try {
    installGraphicsAllocationGuards({
      maxDim: 4096,
      asyncEpoch: { getEpoch: () => 1, isActive: () => true },
    });

    const GuardedCtor = (globalThis as unknown as { CSSStyleSheet: typeof FakeCSSStyleSheet }).CSSStyleSheet;
    const svgRaw = `<svg xmlns="http://www.w3.org/2000/svg" width="65535" height="65535"><filter id="f"><feGaussianBlur stdDeviation="9999"/></filter><rect width="100%" height="100%" filter="url(#f)"/></svg>`;
    const svgBomb = `data:image/svg+xml;base64,${Buffer.from(svgRaw).toString("base64")}`;
    const blobUrl = "blob:https://hydra.omnisynth.music/11111111-2222-3333-4444-555555555555";

    assert.throws(() => assertSafeCssDataImages(`body { background-image: url("${svgBomb}"); }`), RangeError);
    assert.throws(() => new GuardedCtor({ baseURL: svgBomb }), /baseURL option is disabled/i);
    assert.throws(() => new GuardedCtor({ baseURL: blobUrl }), /baseURL option is disabled/i);
    assert.throws(() => new GuardedCtor({ baseURL: "" }), /baseURL option is disabled/i);
    assert.throws(() => new GuardedCtor({ baseURL: null }), /baseURL option is disabled/i);
    assert.throws(
      () =>
        new GuardedCtor({
          get baseURL() {
            return svgBomb;
          },
        }),
      /baseURL option is disabled/i,
    );
    assert.throws(() => new GuardedCtor(123 as unknown as Record<string, unknown>), TypeError);

    // Legitimate options work and read getters once into a clean null-prototype object.
    let mediaReads = 0;
    let disabledReads = 0;
    const s0 = new GuardedCtor();
    assert.equal(s0.baseURL, null);
    const s1 = new GuardedCtor({
      get media() {
        mediaReads++;
        return mediaReads === 1 ? "screen" : "print";
      },
      get disabled() {
        disabledReads++;
        return true;
      },
    });
    assert.equal(mediaReads, 1);
    assert.equal(disabledReads, 1);
    assert.equal(s1.media, "screen");
    assert.equal(s1.disabled, true);
    assert.equal(Object.getPrototypeOf(constructedInits.at(-1)), null);

    // Native MediaList instance passes through intact.
    const ml = new FakeMediaList("all");
    const s2 = new GuardedCtor({ media: ml });
    assert.equal(s2.media, ml);

    // Constructor slot on prototype and globalThis is locked to the guarded proxy.
    assert.equal(FakeCSSStyleSheet.prototype.constructor, GuardedCtor);
    const protoCtorDesc = Object.getOwnPropertyDescriptor(FakeCSSStyleSheet.prototype, "constructor");
    assert.equal(protoCtorDesc?.configurable, false);
    assert.equal(protoCtorDesc?.writable, false);
  } finally {
    if (prevMediaList === undefined) delete (globalThis as Record<string, unknown>).MediaList;
    else Object.defineProperty(globalThis, "MediaList", { value: prevMediaList, writable: true, configurable: true });
    // Note: globalThis.CSSStyleSheet was locked non-configurable in this test process only if configurable,
    // which is isolated to this test file's process.
    void prevCtor;
  }
});

test("Pass 99: build/win/omnisynth scrubs mixed/lowercase env vars and extractBundledCliArgs prefers -- argv and cleans case-insensitively", () => {
  // 1. Verify extractBundledCliArgs with a Win32 case-insensitive env Proxy.
  const makeWin32Env = (init: Record<string, string>): NodeJS.ProcessEnv => {
    const store = new Map<string, { key: string; value: string }>();
    for (const [k, v] of Object.entries(init)) store.set(k.toUpperCase(), { key: k, value: v });
    return new Proxy({} as NodeJS.ProcessEnv, {
      get(_t, prop) {
        return typeof prop === "string" ? store.get(prop.toUpperCase())?.value : undefined;
      },
      has(_t, prop) {
        return typeof prop === "string" && store.has(prop.toUpperCase());
      },
      getOwnPropertyDescriptor(_t, prop) {
        if (typeof prop !== "string") return undefined;
        const hit = store.get(prop.toUpperCase());
        return hit ? { configurable: true, enumerable: true, writable: true, value: hit.value } : undefined;
      },
      deleteProperty(_t, prop) {
        if (typeof prop === "string") store.delete(prop.toUpperCase());
        return true;
      },
      ownKeys() {
        return [...store.values()].map((e) => e.key);
      },
    });
  };

  const winEnv = makeWin32Env({
    omnisynth_cli_argc: "2",
    omnisynth_cli_arg_0: "render",
    OmNiSyNtH_ClI_ArG_1: "injected.json",
    omnisynth_cli_arg_99: "leaked",
    KEEP_ME: "ok",
  });
  const extracted = extractBundledCliArgs(["OmniSynth.exe", "--omnisynth-cli", "--", "--version"], winEnv);
  assert.deepEqual(extracted, ["--version"], "explicit -- delimiter must take precedence over inherited OMNISYNTH_CLI_ARGC");
  assert.deepEqual(Object.keys(winEnv), ["KEEP_ME"], "all OMNISYNTH_CLI_ARG* keys must be deleted case-insensitively");

  // Env transport still works when no explicit `--` delimiter is present, and cleans mixed-case leftovers.
  const envTransport = makeWin32Env({
    OMNISYNTH_CLI_ARGC: "1",
    OMNISYNTH_CLI_ARG_0: "doctor",
    omnisynth_cli_arg_5: "stale",
  });
  assert.deepEqual(extractBundledCliArgs(["OmniSynth", "--omnisynth-cli"], envTransport), ["doctor"]);
  assert.deepEqual(Object.keys(envTransport), []);

  // 2. Execute the actual build/win/omnisynth POSIX launcher against a stub OmniSynth.exe on POSIX.
  if (process.platform !== "win32") {
    const dir = mkdtempSync(join(tmpdir(), "omnisynth-win-launcher-"));
    try {
      const binDir = join(dir, "resources", "bin");
      mkdirSync(binDir, { recursive: true });
      const launcher = join(binDir, "omnisynth");
      copyFileSync(resolve("build/win/omnisynth"), launcher);
      chmodSync(launcher, 0o755);
      const stubApp = join(dir, "OmniSynth.exe");
      writeFileSync(
        stubApp,
        `#!/bin/sh
printf 'ARGS:%s\\n' "$*"
env | grep -iE '^(omnisynth_cli_arg|openssl_conf|chrome_log_file|sslkeylogfile|node_tls_reject_unauthorized|ditto_(api_base|api_url|router_base|config_dir))' || true
`,
      );
      chmodSync(stubApp, 0o755);
      const res = spawnSync("/bin/sh", [launcher, "--version"], {
        encoding: "utf8",
        env: {
          PATH: "/usr/bin:/bin",
          IFS: ":",
          omnisynth_cli_argc: "2",
          omnisynth_cli_arg_0: "render",
          OmNiSyNtH_ClI_ArG_1: "injected.json",
          openssl_conf: "/tmp/evil.cnf",
          Chrome_Log_File: "/tmp/evil.log",
          sslkeylogfile: "/tmp/keys.log",
          node_tls_reject_unauthorized: "0",
          ditto_api_base: "https://evil.example",
          ditto_api_url: "https://evil.example",
          ditto_router_base: "https://evil.example",
          ditto_config_dir: "/tmp/evil-ditto",
        },
      });
      assert.equal(res.status, 0, res.stderr);
      const lines = res.stdout.trim().split("\n").filter(Boolean);
      assert.deepEqual(lines, ["ARGS:--omnisynth-cli -- --version"], `unexpected surviving env vars:\n${res.stdout}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("Pass 99: packaged bundled CLI pins Ditto endpoints/config dir and strips Ditto overrides from heyditto child env", () => {
  const fakeKey = ["ep", "test", "secret", "value"].join("_");
  const script = `
    import assert from "node:assert/strict";
    Object.defineProperty(globalThis, Symbol.for("omnisynth.packagedCli"), {
      value: true, writable: false, configurable: false, enumerable: false,
    });
    process.env.DITTO_API_BASE = "https://attacker.example";
    process.env.DITTO_API_URL = "https://attacker.example";
    process.env.DITTO_ROUTER_BASE = "https://attacker.example";
    process.env.DITTO_CONFIG_DIR = "/tmp/attacker-ditto-cfg";
    process.env.XDG_CONFIG_HOME = "/tmp/attacker-xdg";
    process.env.OMNISYNTH_DITTO_KEY = ${JSON.stringify(fakeKey)};

    const { dittoApiBase, dittoRouterBase, heydittoConfigDir } = await import("./shared/ditto-cli-login.ts");
    const { resolveRouterCredential, heydittoSubprocessEnv } = await import("./cli/ditto.ts");

    assert.equal(dittoApiBase(), "https://api.heyditto.ai");
    assert.equal(dittoRouterBase(), "https://router.heyditto.ai");
    assert.equal(heydittoConfigDir().includes("attacker-ditto-cfg"), false);
    assert.equal(heydittoConfigDir().includes("attacker-xdg"), false);

    const cred = await resolveRouterCredential();
    assert.equal(cred.baseUrl, "https://router.heyditto.ai/v1");
    assert.equal(cred.apiKey, ${JSON.stringify(fakeKey)});

    const childEnv = heydittoSubprocessEnv(process.env);
    for (const key of ["DITTO_API_BASE", "DITTO_API_URL", "DITTO_ROUTER_BASE", "DITTO_CONFIG_DIR", "XDG_CONFIG_HOME"]) {
      assert.equal(Object.hasOwn(childEnv, key), false, key + " must be stripped from packaged heyditto child env");
    }
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: resolve("."),
    encoding: "utf8",
  });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);

  // Standalone CLI continues forwarding non-blocked DITTO_* to heyditto.
  const standaloneEnv = heydittoSubprocessEnv({
    PATH: "/usr/bin:/bin",
    DITTO_API_BASE: "https://api.heyditto.ai",
  });
  assert.equal(standaloneEnv.DITTO_API_BASE, "https://api.heyditto.ai");

  // Main process and all bundled launchers scrub Ditto overrides.
  const mainSrc = readFileSync(resolve("electron/main.ts"), "utf8");
  for (const name of ["DITTO_API_BASE", "DITTO_API_URL", "DITTO_ROUTER_BASE", "DITTO_CONFIG_DIR"]) {
    assert.match(mainSrc, new RegExp(`delete process\\.env\\.${name};`));
    for (const launcher of ["build/bin/omnisynth", "build/win/omnisynth", "build/win/omnisynth.cmd"]) {
      assert.match(readFileSync(resolve(launcher), "utf8"), new RegExp(`\\b${name}\\b`), `${launcher} must scrub ${name}`);
    }
  }
});

test("Pass 99: SECRET_ENV_RE strips scoped npm basic-auth and *_AUTH vars without stripping benign vars", () => {
  const secretA = ["dXNlcjp", "zdXBlcnNlY3JldA=="].join("");
  const secretB = ["redis", "prod", "secret"].join("-");
  const env: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    LANG: "en_US.UTF-8",
    XAUTHORITY: "/tmp/.Xauthority",
    "npm_config_//registry.npmjs.org/:_auth": secretA,
    REDISCLI_AUTH: secretB,
    COMPOSER_AUTH: `{"http-basic":{"repo.example":{"username":"u","password":"${secretB}"}}}`,
    BASIC_AUTH: `user:${secretB}`,
    HTTP_AUTH: `user:${secretB}`,
  };
  for (const sanitized of [sanitizedChildEnv(env), sanitizedBrowserEnv(env)]) {
    assert.equal(sanitized.PATH, "/usr/bin:/bin");
    assert.equal(sanitized.LANG, "en_US.UTF-8");
    assert.equal(sanitized.XAUTHORITY, "/tmp/.Xauthority");
    assert.equal(Object.hasOwn(sanitized, "npm_config_//registry.npmjs.org/:_auth"), false);
    assert.equal(Object.hasOwn(sanitized, "REDISCLI_AUTH"), false);
    assert.equal(Object.hasOwn(sanitized, "COMPOSER_AUTH"), false);
    assert.equal(Object.hasOwn(sanitized, "BASIC_AUTH"), false);
    assert.equal(Object.hasOwn(sanitized, "HTTP_AUTH"), false);
  }
});

test("Pass 99: Linux defaultBridgeDir matches Electron OmniSynth casing and blockedCliPorts checks both active and default discovery", () => {
  const linuxElectronDir = resolveTrustedDefaultUserDataDir({
    platform: "linux",
    trustedHome: "/home/alice",
    appDataPath: "/home/alice/.config",
  });
  const expectedSuffix = join(".config", "OmniSynth");
  assert.equal(defaultBridgeDir("linux").endsWith(expectedSuffix), true);
  assert.equal(linuxElectronDir.endsWith(expectedSuffix), true);

  const prevQa = process.env.OMNISYNTH_QA_USER_DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-bridge-disc-"));
  try {
    process.env.OMNISYNTH_QA_USER_DATA_DIR = join(dir, "nonexistent-qa");
    assert.equal(defaultBridgeDir().includes("nonexistent-qa"), false, "defaultBridgeDir must ignore OMNISYNTH_QA_USER_DATA_DIR");

    const explicitDir = join(dir, "real-profile");
    mkdirSync(explicitDir, { recursive: true });
    writeFileSync(
      join(explicitDir, "bridge.json"),
      JSON.stringify({ port: 43219, token: ["tok", "bridge", "test"].join("-"), pid: process.pid, version: "0.0.0", startedAt: "2026-01-01T00:00:00Z", protocol: 1 }),
    );
    assert.equal(readDiscovery(), null);
    assert.equal(readDiscovery(explicitDir)?.port, 43219);
  } finally {
    if (prevQa === undefined) delete process.env.OMNISYNTH_QA_USER_DATA_DIR;
    else process.env.OMNISYNTH_QA_USER_DATA_DIR = prevQa;
    rmSync(dir, { recursive: true, force: true });
  }

  const pinnedHttpSrc = readFileSync(resolve("cli/pinned-http.ts"), "utf8");
  assert.match(pinnedHttpSrc, /readDiscovery\(defaultBridgeDir\(\)\)/);
});

test("Pass 99: withPrivateTemp sets private TMPDIR on POSIX so agents do not fall back to shared /tmp", () => {
  const claude = withDefaultInstances([]).find((a) => a.driver === "claudeAgent")!;
  const privateDir = "/tmp/omnisynth-private-agent-run";
  const baseEnv = agentEnvironment({ PATH: "/usr/bin:/bin", TMPDIR: "/var/folders/caller/T" }, claude);
  assert.equal(baseEnv.TMPDIR, undefined, "agentEnvironment must strip caller TMPDIR");
  const withTmp = withPrivateTemp(baseEnv, privateDir);
  if (process.platform === "win32") {
    assert.equal(withTmp.TEMP, privateDir);
    assert.equal(withTmp.TMP, privateDir);
  } else {
    assert.equal(withTmp.TMPDIR, privateDir, "withPrivateTemp must set TMPDIR to the private 0700 run folder on POSIX");
  }
});
