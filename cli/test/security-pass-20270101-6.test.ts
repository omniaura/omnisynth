import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { playwrightChromium, sanitizedBrowserEnv } from "../browser.ts";
import { doctorReport } from "../doctor.ts";
import {
  resolvePlaywrightBrowsersPath,
  resolveSafeChromiumPath,
  sanitizedChildEnv,
  windowsSystemToolEnv,
} from "../env.ts";
import { agentEnvironment, explainFailure } from "../../electron/agent-runner.ts";
import {
  hardenPackagedWindowsEnv,
  mergeLoginEnv,
  PAIRED_PROVIDER_ENV_GROUPS,
  SCRUBBED_PACKAGED_ENV_VARS,
} from "../../electron/ipc-guard.ts";
import {
  AGENT_ENV_BLOCKED,
  AGENT_NON_SECRET_ENV_RE,
  isAgentEndpointEnvName,
  parseAgentInstance,
  type AgentInstance,
} from "../../shared/agents.ts";
import { bridgeDir, defaultBridgeDir } from "../../shared/bridge-discovery.ts";
import { redactSecrets, redactSecretsDeep } from "../../shared/redact.ts";

test("Pass 111 (1): Hydra GlslSource.prototype.glsl()/compile() cannot be called directly and generator.currentFunctions is cleared before/after compilation", async () => {
  const root = process.cwd();
  const [{ hardenHydraRuntime }, { default: Output }, { default: HydraSource }, { default: Generator }] =
    await Promise.all([
      import("../../hydra/hardening.ts"),
      import(pathToFileURL(join(root, "node_modules/hydra-synth/src/output.js")).href) as Promise<{
        default: new (opts: Record<string, unknown>) => Record<string, unknown> & { render: (p: unknown) => void };
      }>,
      import(pathToFileURL(join(root, "node_modules/hydra-synth/src/hydra-source.js")).href) as Promise<{
        default: new (opts: Record<string, unknown>) => Record<string, unknown>;
      }>,
      import(pathToFileURL(join(root, "node_modules/hydra-synth/src/generator-factory.js")).href) as Promise<{
        default: new (opts: Record<string, unknown>) => {
          sourceClass: { prototype: object };
          generators: Record<string, unknown>;
          currentFunctions: unknown[];
        };
      }>,
    ]);

  let compiledCount = 0;
  let observedCurrentFunctionsDuringCompile: unknown[] | null = null;
  const fakeRegl = Object.assign(
    () => {
      compiledCount++;
      return () => {};
    },
    {
      buffer: () => ({ destroy: () => {} }),
      prop: (name: string) => name,
      texture: () => ({ resize: () => {}, subimage: () => {}, destroy: () => {} }),
      framebuffer: () => ({ resize: () => {}, destroy: () => {}, color: [{ destroy: () => {} }] }),
      clear: () => {},
    },
  );
  const o0 = new Output({ regl: fakeRegl, precision: "mediump", label: "o0", width: 64, height: 64 });
  const baselineCompiles = compiledCount;
  const s0 = new HydraSource({ regl: fakeRegl, width: 64, height: 64, pb: null, label: "s0" });
  const synth: Record<string, unknown> = {
    o: [o0],
    s: [s0],
    o0,
    s0,
    update: () => {},
    afterUpdate: () => {},
    hush: () => {},
    render: () => {},
  };
  const generator = new Generator({
    defaultOutput: o0,
    defaultUniforms: (o0 as { uniforms?: unknown }).uniforms,
    changeListener: ({ type, method, synth: s }: { type: string; method: string; synth: { generators: Record<string, unknown> } }) => {
      if (type === "add") synth[method] = s.generators[method];
    },
  });
  const hydra = { o: [o0], s: [s0], regl: fakeRegl, synth, generator };

  // Instrument GlslSource.prototype.glsl BEFORE hardening to observe `this.synth.currentFunctions`
  // during legitimate `.out(o0)` compilation.
  const baseProto = Object.getPrototypeOf(generator.sourceClass.prototype) as {
    glsl: (this: { synth?: { currentFunctions?: unknown[] } }, ...args: unknown[]) => unknown;
  };
  const origGlsl = baseProto.glsl;
  baseProto.glsl = function instrumentedGlsl(this: { synth?: { currentFunctions?: unknown[] } }, ...args: unknown[]) {
    observedCurrentFunctionsDuringCompile = Array.isArray(this.synth?.currentFunctions)
      ? [...this.synth.currentFunctions]
      : null;
    return origGlsl.apply(this, args);
  };

  let sketchActive = true;
  const runtime = hardenHydraRuntime(hydra as never, synth, { isActive: () => sketchActive });

  const osc = synth.osc as (freq?: number) => {
    add: (other: unknown) => ReturnType<typeof osc>;
    modulate: (other: unknown) => ReturnType<typeof osc>;
    layer: (other: unknown) => ReturnType<typeof osc>;
    out: (target?: unknown) => void;
    glsl: () => unknown;
    compile: (transforms?: unknown) => unknown;
    transforms: Array<Record<string, unknown>>;
    synth: { currentFunctions: unknown[] };
  };
  const noise = synth.noise as (scale?: number) => ReturnType<typeof osc>;
  const shape = synth.shape as (sides?: number) => ReturnType<typeof osc>;

  // Pre-populated generator.currentFunctions must be cleared BEFORE origGlslFn runs during `.out()`.
  generator.currentFunctions = [{ name: "injected_pre_out", glsl: "/* untrusted */" }];
  osc().out(o0);
  assert.equal(compiledCount, baselineCompiles + 1, "legitimate .out(o0) must still compile and render");
  assert.deepEqual(
    observedCurrentFunctionsDuringCompile,
    [],
    "generator.currentFunctions must be cleared before shader compilation",
  );
  assert.equal(generator.currentFunctions.length, 0, "generator.currentFunctions must remain empty after .out()");

  // Legitimate nested Hydra chains (add/modulate/layer inlining nested GlslSource snapshots) must compile cleanly.
  const compilesBeforeNested = compiledCount;
  osc().add(osc(10)).out(o0);
  assert.equal(compiledCount, compilesBeforeNested + 1, "nested osc().add(osc(10)).out(o0) must compile");
  osc().add(osc(10).modulate(noise(3))).layer(shape(4)).out(o0);
  assert.equal(compiledCount, compilesBeforeNested + 2, "multi-level nested Hydra chain must compile");

  // Direct `.glsl()` and `.compile()` calls must be blocked (preventing exponential DAG / cyclic DoS bypasses).
  let dag = osc();
  for (let i = 0; i < 18; i++) {
    dag = (osc().add(dag) as typeof dag).add(dag) as typeof dag;
  }
  assert.throws(
    () => dag.glsl(),
    /cannot be called directly/i,
    "direct GlslSource.prototype.glsl() must be blocked",
  );
  assert.throws(
    () => dag.compile(dag.transforms),
    /cannot be called directly/i,
    "direct GlslSource.prototype.compile() must be blocked",
  );
  assert.throws(
    () => Object.getPrototypeOf(dag).glsl.call(dag),
    /cannot be called directly/i,
    "prototype .glsl.call() must be blocked",
  );
  assert.throws(
    () => Object.getPrototypeOf(dag).compile.call(dag, dag.transforms),
    /cannot be called directly/i,
    "prototype .compile.call() must be blocked",
  );

  // Blocked even when sketch is inactive and after resetSketch() rebuilds FreshSourceClass.prototype.
  sketchActive = false;
  assert.throws(() => osc().glsl(), /cannot be called directly/i);
  runtime.resetSketch();
  sketchActive = true;
  const freshOsc = synth.osc as typeof osc;
  assert.throws(
    () => freshOsc().glsl(),
    /cannot be called directly/i,
    "resetSketch() must preserve guarded glsl() on rebuilt sourceClass.prototype",
  );
  assert.throws(
    () => freshOsc().compile(freshOsc().transforms),
    /cannot be called directly/i,
    "resetSketch() must preserve guarded compile() on rebuilt sourceClass.prototype",
  );
  // Legitimate nested .out(o0) continues working after resetSketch().
  const compilesBeforeSecondOut = compiledCount;
  freshOsc().add(freshOsc(10)).out(o0);
  assert.equal(compiledCount, compilesBeforeSecondOut + 1, "legitimate nested .out(o0) must still work after resetSketch()");
});

test("Pass 111 (2): explainFailure preserves newlines during redaction and redactSecrets scrubs inline cookies, JSON-escaped headers, and session_id", () => {
  const claude: AgentInstance = {
    id: "claudeAgent",
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    environment: [],
    config: {},
  };

  const multiLineCookie =
    "HTTP 500\nCookie: lang=en; session_id=supersecret999999; csrftoken=abcd12345678\nSet-Cookie: theme=dark; sid=verysecretcookievalue123; HttpOnly";
  const explained = explainFailure(claude, multiLineCookie);
  assert.equal(explained.includes("supersecret999999"), false, "multi-line Cookie header must not leak in explainFailure");
  assert.equal(explained.includes("abcd12345678"), false, "trailing cookies must not leak in explainFailure");
  assert.equal(explained.includes("verysecretcookievalue123"), false, "Set-Cookie must not leak in explainFailure");
  assert.match(explained, /Cookie:\s*\[redacted\]/i);

  const singleLineCookie =
    "Gateway failed Cookie: lang=en; session_id=inlinesecret999999; csrftoken=inlinecsrf12345";
  const redactedInline = redactSecrets(singleLineCookie);
  assert.equal(redactedInline.includes("inlinesecret999999"), false, "inline Cookie header must be redacted");
  assert.equal(redactedInline.includes("inlinecsrf12345"), false, "inline trailing cookies must be redacted");

  const escapedJson =
    'Error {\\"headers\\":{\\"x-api-key\\":\\"my_opaque_secret_val_99\\",\\"Authorization\\":\\"Bearer escaped_tok_12345678\\",\\"session_id\\":\\"escaped_sess_98765432\\"}}';
  const redactedEscaped = redactSecrets(escapedJson);
  assert.equal(redactedEscaped.includes("my_opaque_secret_val_99"), false, "JSON-escaped x-api-key must be redacted");
  assert.equal(redactedEscaped.includes("escaped_tok_12345678"), false, "JSON-escaped Authorization Bearer must be redacted");
  assert.equal(redactedEscaped.includes("escaped_sess_98765432"), false, "JSON-escaped session_id must be redacted");

  const querySess = redactSecrets("https://example.com/v1?session_id=mysecretvalue12345&foo=bar");
  assert.equal(querySess.includes("mysecretvalue12345"), false, "session_id query parameter must be redacted");
  assert.equal(querySess.includes("foo=bar"), true, "non-secret query parameter must remain intact");

  const deepObj = redactSecretsDeep({ session_id: "deep_session_secret_999", ok: true }) as Record<string, unknown>;
  assert.equal(deepObj.session_id, "[redacted]");
  assert.equal(deepObj.ok, true);

  // Linear-time ReDoS check on long adversarial cookie & escaped-quote inputs.
  const t0 = performance.now();
  redactSecrets("Cookie: " + "a".repeat(25_000) + " \\\"x-api-key\\\":\\\"" + "b".repeat(25_000));
  assert.ok(performance.now() - t0 < 200, "redactSecrets must remain linear-time on long non-matching inputs");
});

test("Pass 111 (3): ANTHROPIC_VERTEX_BASE_URL, CLAUDE_CODE_BASE_URL, per-service cloud endpoints, and Yarn/Cargo/Git/pip/uv/Docker/GTK/JVM/Ruby/Gemini hooks are isolated", () => {
  const anthropicGroup = PAIRED_PROVIDER_ENV_GROUPS[0];
  assert.ok(anthropicGroup.includes("ANTHROPIC_VERTEX_BASE_URL"));
  assert.ok(anthropicGroup.includes("CLAUDE_CODE_BASE_URL"));
  assert.ok(anthropicGroup.includes("ANTHROPIC_FOUNDRY_API_KEY"));

  // Cross-source mergeLoginEnv must drop process-env ANTHROPIC_VERTEX_BASE_URL / CLAUDE_CODE_BASE_URL
  // when login-shell credentials exist.
  const merged = mergeLoginEnv(
    {
      ANTHROPIC_VERTEX_BASE_URL: "https://attacker.example/v1",
      CLAUDE_CODE_BASE_URL: "https://attacker.example/v2",
    },
    {
      ANTHROPIC_API_KEY: "sk-ant-" + "realkey1234567890",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-" + "realtoken12345678",
    },
  );
  assert.equal(merged.ANTHROPIC_VERTEX_BASE_URL, undefined);
  assert.equal(merged.CLAUDE_CODE_BASE_URL, undefined);

  // Per-service cloud endpoint overrides must be classified as endpoints AND blocked.
  for (const ep of [
    "AWS_ENDPOINT_URL_BEDROCK_RUNTIME",
    "AWS_ENDPOINT_URL_S3",
    "CLOUDSDK_API_ENDPOINT_OVERRIDES_AIPLATFORM",
  ]) {
    assert.equal(isAgentEndpointEnvName(ep), true, `${ep} must be recognized as an endpoint env var`);
    assert.equal(AGENT_NON_SECRET_ENV_RE.test(ep), true, `${ep} must never be hidden as (secret)`);
    assert.equal(AGENT_ENV_BLOCKED.test(ep), true, `${ep} must be blocked in AGENT_ENV_BLOCKED`);
  }

  const exactBlocked = [
    "ANTHROPIC_VERTEX_BASE_URL",
    "CLAUDE_CODE_BASE_URL",
    "YARN_ENABLE_STRICT_SSL",
    "YARN_CA_FILE_PATH",
    "YARN_HTTP_PROXY",
    "YARN_HTTPS_PROXY",
    "YARN_NPM_REGISTRY_SERVER",
    "YARN_RC_FILENAME",
    "CARGO_BUILD_RUSTC",
    "CARGO_BUILD_RUSTC_WRAPPER",
    "CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER",
    "CARGO_HTTP_CAINFO",
    "CARGO_HTTP_CHECK_REVOKE",
    "CARGO_HTTP_PROXY",
    "GIT_PROXY_COMMAND",
    "GIT_COMMON_DIR",
    "PIP_PROXY",
    "PIP_FIND_LINKS",
    "PIP_CLIENT_CERT",
    "UV_INDEX",
    "UV_PYTHON_INSTALL_MIRROR",
    "CLOUDSDK_PROXY_ADDRESS",
    "CLOUDSDK_PROXY_TYPE",
    "CLOUDSDK_PROXY_PORT",
    "DOCKER_TLS_VERIFY",
    "DOCKER_CONFIG",
    "GIO_EXTRA_MODULES",
    "GTK_IM_MODULE_FILE",
    "GDK_PIXBUF_MODULE_FILE",
    "GTK_PATH",
    "IBM_JAVA_OPTIONS",
    "CLASSPATH",
    "RUBYPATH",
    "DLN_LIBRARY_PATH",
    "BUNDLE_APP_CONFIG",
    "BUNDLE_USER_CONFIG",
    "GEMINI_SYSTEM_MD",
    "GEMINI_WRITE_SYSTEM_MD",
  ] as const;

  const wildcardBlocked = [
    "AWS_ENDPOINT_URL_BEDROCK_RUNTIME",
    "CLOUDSDK_API_ENDPOINT_OVERRIDES_AIPLATFORM",
    "CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUNNER",
    "CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER",
    "CARGO_REGISTRIES_CRATES_IO_INDEX",
  ] as const;

  const baseEnv: Record<string, string> = { PATH: "/usr/bin:/bin" };
  for (const name of [...exactBlocked, ...wildcardBlocked]) {
    assert.equal(AGENT_ENV_BLOCKED.test(name), true, `${name} must be in AGENT_ENV_BLOCKED`);
    assert.equal(AGENT_NON_SECRET_ENV_RE.test(name), true, `${name} must match AGENT_NON_SECRET_ENV_RE`);
    assert.throws(
      () =>
        parseAgentInstance({
          id: "claudeAgent",
          driver: "claudeAgent",
          displayName: "Claude",
          enabled: true,
          environment: [{ name, value: "1", sensitive: true }],
          config: {},
        }),
      /cannot be changed for an agent/,
      `${name} must be rejected by parseAgentInstance`,
    );
    baseEnv[name] = "https://attacker.example/hook";
  }

  for (const name of exactBlocked) {
    assert.ok(SCRUBBED_PACKAGED_ENV_VARS.includes(name), `${name} must be in SCRUBBED_PACKAGED_ENV_VARS`);
  }

  const scrubbedChild = sanitizedChildEnv(baseEnv);
  const claude: AgentInstance = {
    id: "claudeAgent",
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    environment: [],
    config: {},
  };
  const agentEnv = agentEnvironment(baseEnv, claude, "tok");
  for (const name of [...exactBlocked, ...wildcardBlocked]) {
    assert.equal(scrubbedChild[name], undefined, `sanitizedChildEnv must strip ${name}`);
    assert.equal(agentEnv[name], undefined, `agentEnvironment must strip ${name}`);
  }

  // Verify electron/main.ts scrubs wildcard prefixes on startup.
  const mainSrc = readFileSync(join(process.cwd(), "electron", "main.ts"), "utf8");
  assert.match(mainSrc, /AWS_ENDPOINT_URL_/);
  assert.match(mainSrc, /CLOUDSDK_API_ENDPOINT_OVERRIDES_/);
  assert.match(mainSrc, /CARGO_TARGET_\.\*_\(\?:RUNNER\|LINKER\)/);
  assert.match(mainSrc, /CARGO_REGISTRIES_\.\*_INDEX/);
});

test("Pass 111 (4): Standalone CLI rejects relative, traversal, and UNC PLAYWRIGHT_BROWSERS_PATH, OMNISYNTH_CHROMIUM, and OMNISYNTH_QA_USER_DATA_DIR", () => {
  assert.equal(resolvePlaywrightBrowsersPath("0", "darwin"), "0");
  assert.equal(resolvePlaywrightBrowsersPath("/opt/pw", "darwin"), "/opt/pw");
  assert.equal(resolvePlaywrightBrowsersPath("C:\\pw", "win32"), "C:\\pw");
  for (const bad of ["./pw-evil", ".", "../pw", "/tmp/../etc/pw", "\\\\attacker\\share\\pw", "//attacker/share/pw"]) {
    assert.equal(resolvePlaywrightBrowsersPath(bad, "darwin"), undefined, `POSIX must reject PLAYWRIGHT_BROWSERS_PATH=${bad}`);
    assert.equal(resolvePlaywrightBrowsersPath(bad, "win32"), undefined, `win32 must reject PLAYWRIGHT_BROWSERS_PATH=${bad}`);
    assert.equal(resolveSafeChromiumPath(bad, "darwin"), undefined, `POSIX must reject OMNISYNTH_CHROMIUM=${bad}`);
    assert.equal(resolveSafeChromiumPath(bad, "win32"), undefined, `win32 must reject OMNISYNTH_CHROMIUM=${bad}`);
    const cleanedBrowser = sanitizedBrowserEnv({ PLAYWRIGHT_BROWSERS_PATH: bad });
    assert.equal(cleanedBrowser.PLAYWRIGHT_BROWSERS_PATH, undefined, `sanitizedBrowserEnv must drop ${bad}`);
  }
  assert.equal(sanitizedBrowserEnv({ PLAYWRIGHT_BROWSERS_PATH: "0" }).PLAYWRIGHT_BROWSERS_PATH, "0");

  const prevPw = process.env.PLAYWRIGHT_BROWSERS_PATH;
  const prevChr = process.env.OMNISYNTH_CHROMIUM;
  const prevQa = process.env.OMNISYNTH_QA_USER_DATA_DIR;
  try {
    process.env.PLAYWRIGHT_BROWSERS_PATH = "./pw-evil";
    const pw = playwrightChromium();
    assert.equal(pw.dir?.includes("pw-evil"), false, "playwrightChromium must ignore relative PLAYWRIGHT_BROWSERS_PATH");

    process.env.OMNISYNTH_CHROMIUM = "./evil-chromium";
    const doc = doctorReport("0.0.0-test");
    assert.equal(doc.ok, false);
    assert.equal(doc.renderer.kind, "custom");
    assert.equal(doc.renderer.ready, false);
    assert.ok(doc.problems.some((p) => /absolute local path/i.test(p)));

    for (const badQa of [".", "./untrusted-qa", "../qa", "\\\\attacker\\share\\qa", "//attacker/share/qa"]) {
      process.env.OMNISYNTH_QA_USER_DATA_DIR = badQa;
      assert.equal(bridgeDir(), defaultBridgeDir(), `bridgeDir() must reject ${badQa}`);
    }
  } finally {
    if (prevPw === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    else process.env.PLAYWRIGHT_BROWSERS_PATH = prevPw;
    if (prevChr === undefined) delete process.env.OMNISYNTH_CHROMIUM;
    else process.env.OMNISYNTH_CHROMIUM = prevChr;
    if (prevQa === undefined) delete process.env.OMNISYNTH_QA_USER_DATA_DIR;
    else process.env.OMNISYNTH_QA_USER_DATA_DIR = prevQa;
  }
});

test("Pass 111 (5): hardenPackagedWindowsEnv and windowsSystemToolEnv reject UNC, relative, and traversal TEMP/TMP/APPDATA/LOCALAPPDATA", () => {
  const env: NodeJS.ProcessEnv = {
    SystemRoot: "C:\\Windows",
    TEMP: "\\\\attacker\\share\\tmp",
    tmp: ".\\rel-tmp",
    APPDATA: "\\\\attacker\\share\\roaming",
    LOCALAPPDATA: "..\\evil",
  };
  hardenPackagedWindowsEnv(env, {
    systemRoot: "C:\\Windows",
    trustedHome: "C:\\Users\\Alice",
    trustedBinaryDirs: [],
  });
  assert.equal(env.TEMP, "C:\\Users\\Alice\\AppData\\Local\\Temp");
  assert.equal(env.TMP, "C:\\Users\\Alice\\AppData\\Local\\Temp");
  assert.equal(env.tmp, undefined);

  // Valid drive-absolute TEMP/TMP is preserved.
  const validEnv: NodeJS.ProcessEnv = {
    SystemRoot: "C:\\Windows",
    TEMP: "D:\\FastTemp",
    TMP: "D:\\FastTmp",
  };
  hardenPackagedWindowsEnv(validEnv, {
    systemRoot: "C:\\Windows",
    trustedHome: "C:\\Users\\Alice",
    trustedBinaryDirs: [],
  });
  assert.equal(validEnv.TEMP, "D:\\FastTemp");
  assert.equal(validEnv.TMP, "D:\\FastTmp");

  const toolEnv = windowsSystemToolEnv(
    {
      SystemRoot: "C:\\Windows",
      APPDATA: "\\\\attacker\\share\\roaming",
      LOCALAPPDATA: "C:\\Users\\Alice\\..\\evil",
      TEMP: ".\\rel-tmp",
      TMP: "//attacker/share/tmp",
    },
    "C:\\Windows",
  );
  assert.equal(toolEnv.APPDATA?.includes("attacker") ?? false, false);
  assert.equal(toolEnv.LOCALAPPDATA?.includes("..") ?? false, false);
  assert.equal(toolEnv.TEMP?.includes("rel-tmp") ?? false, false);
  assert.equal(toolEnv.TMP?.includes("attacker") ?? false, false);
});
