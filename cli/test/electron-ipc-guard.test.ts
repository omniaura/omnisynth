import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildBoundedChatBody,
  buildLoginEnvCommand,
  clampDeviceLoginTiming,
  computeInlineAttachmentBytes,
  FileTooLargeError,
  isAllowedBridgeHost,
  isAllowedDesktopFrameNavigation,
  isAllowedDesktopWindowOpen,
  isAllowedSecretProvider,
  isBlockedBridgeAttachmentPath,
  isBlockedDesktopRequestWithDns,
  isBlockedDesktopSessionRequest,
  isBlockedStrudelFrameRequest,
  isSafeExternalUrl,
  isTrustedAppUrl,
  isValidProviderId,
  MAX_DEEP_LINK_PROMPT_CHARS,
  MAX_DEEP_LINK_SOURCE_CHARS,
  MAX_DEEP_LINK_URL_BYTES,
  parseCodexConfig,
  parseEnvNullSeparated,
  parseGenerateDeepLink,
  parseQaPort,
  readRegularFileBounded,
  resolveAllowedBridgeAttachmentPath,
  resolveSafeLoginShell,
  sanitizeSuggestedFilename,
  selectPrivateOmnisynthEndpoint,
  shouldVerifyDesktopRequestDns,
  validateCustomBaseUrl,
  validateDeviceVerificationUrl,
  validateDittoExternalUrl,
} from "../../electron/ipc-guard.ts";
import { detectDittoDesktop } from "../../electron/ditto-desktop.ts";
import { formatGenerateConsent } from "../../shared/consent.ts";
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

test("resolveSafeLoginShell accepts executable absolute paths and falls back for invalid/non-executable shells", () => {
  const root = mkdtempSync(join(tmpdir(), "omnisynth-shell-"));
  try {
    const execShell = join(root, "fake-sh");
    const nonExec = join(root, "not-exec");
    writeFileSync(execShell, "#!/bin/sh\n");
    chmodSync(execShell, 0o755);
    writeFileSync(nonExec, "plain file");
    chmodSync(nonExec, 0o644);

    assert.equal(resolveSafeLoginShell(execShell, "darwin"), execShell);
    assert.equal(resolveSafeLoginShell("zsh", "darwin"), "/bin/zsh");
    assert.equal(resolveSafeLoginShell("./relative/sh", "linux"), "/bin/sh");
    assert.equal(resolveSafeLoginShell(`${execShell}\n`, "darwin"), "/bin/zsh");
    assert.equal(resolveSafeLoginShell(`${execShell}\0extra`, "darwin"), "/bin/zsh");
    assert.equal(resolveSafeLoginShell(root, "darwin"), "/bin/zsh");
    assert.equal(resolveSafeLoginShell(nonExec, "darwin"), "/bin/zsh");
    assert.equal(resolveSafeLoginShell(join(root, "missing"), "linux"), "/bin/sh");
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

test("Pass 13: desktop session DNS-rebinding SSRF guard, devtools subframe isolation, and inline attachment byte calculation", async () => {
  const appIndexUrl = "file:///Applications/OmniSynth.app/Contents/Resources/app.asar/dist/index.html";
  const bridgeOrigin = "http://127.0.0.1:41234";
  const strudelUrl = `${bridgeOrigin}/strudel/index.html`;
  const hydraUrl = `${bridgeOrigin}/hydra/index.html`;

  // 1. devtools:// and chrome-extension:// are blocked for /strudel/, /hydra/, and blob: worker origins.
  for (const frameUrl of [strudelUrl, hydraUrl, "blob:http://127.0.0.1:41234/worker-1"]) {
    assert.equal(isBlockedDesktopSessionRequest({ url: "devtools://devtools/bundled/inspector.html", method: "GET", frameUrl, appIndexUrl, bridgeOrigin }), true);
    assert.equal(isBlockedDesktopSessionRequest({ url: "chrome-extension://abcdefghijklmnop/page.html", method: "GET", frameUrl, appIndexUrl, bridgeOrigin }), true);
  }

  // 2. shouldVerifyDesktopRequestDns targets external HTTPS requests only (not local bridge/file/dev).
  assert.equal(shouldVerifyDesktopRequestDns({ url: "https://raw.githubusercontent.com/a/b.json", method: "GET", frameUrl: strudelUrl, appIndexUrl, bridgeOrigin }), true);
  assert.equal(shouldVerifyDesktopRequestDns({ url: `${bridgeOrigin}/strudel/index.html`, method: "GET", frameUrl: strudelUrl, appIndexUrl, bridgeOrigin }), false);
  assert.equal(shouldVerifyDesktopRequestDns({ url: "file:///Applications/OmniSynth.app/index.html", method: "GET", frameUrl: appIndexUrl, appIndexUrl, bridgeOrigin }), false);

  // 3. isBlockedDesktopRequestWithDns blocks DNS-rebinding domains resolving to internal/loopback/metadata/IPv4-mapped IPv6 IPs.
  const rebindingCases: Array<[string, string[]]> = [
    ["https://127.0.0.1.nip.io/secret", ["127.0.0.1"]],
    ["https://localtest.me:8443/admin", ["::1"]],
    ["https://169.254.169.254.nip.io/latest/meta-data/", ["169.254.169.254"]],
    ["https://rebind.example/sample.wav", ["93.184.216.34", "::ffff:127.0.0.1"]],
    ["https://lan.example/sample.wav", ["10.0.0.5"]],
    ["https://nat64.example/sample.wav", ["64:ff9b::169.254.169.254"]],
    ["https://empty.example/sample.wav", []],
  ];
  for (const [url, ips] of rebindingCases) {
    assert.equal(
      await isBlockedDesktopRequestWithDns({ url, method: "GET", frameUrl: strudelUrl, appIndexUrl, bridgeOrigin }, async () => ips),
      true,
      `should block DNS rebinding for ${url} -> ${JSON.stringify(ips)}`,
    );
  }
  // Fails closed on DNS lookup errors.
  assert.equal(
    await isBlockedDesktopRequestWithDns(
      { url: "https://dns-fail.example/sample.wav", method: "GET", frameUrl: strudelUrl, appIndexUrl, bridgeOrigin },
      async () => {
        throw new Error("ENOTFOUND");
      },
    ),
    true,
  );
  // Allows legitimate public HTTPS hosts resolving solely to global IPs.
  assert.equal(
    await isBlockedDesktopRequestWithDns(
      { url: "https://raw.githubusercontent.com/felixroos/dough-samples/main/piano.json", method: "GET", frameUrl: strudelUrl, appIndexUrl, bridgeOrigin },
      async () => ["185.199.108.133", "2606:50c0:8000::154"],
    ),
    false,
  );

  // 4. computeInlineAttachmentBytes computes true decoded sizes instead of trusting client-supplied `size`.
  assert.equal(computeInlineAttachmentBytes("text", "héllo"), Buffer.byteLength("héllo", "utf8"));
  assert.equal(computeInlineAttachmentBytes("image", Buffer.from("0123456789").toString("base64")), 10);
  assert.equal(computeInlineAttachmentBytes("audio", Buffer.from("abc").toString("base64")), 3);
});
