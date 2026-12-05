import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isAllowedBridgeHost,
  isAllowedSecretProvider,
  isBlockedBridgeAttachmentPath,
  isBlockedDesktopSessionRequest,
  isBlockedStrudelFrameRequest,
  isSafeExternalUrl,
  isTrustedAppUrl,
  isValidProviderId,
  parseQaPort,
  resolveAllowedBridgeAttachmentPath,
  sanitizeSuggestedFilename,
  validateCustomBaseUrl,
} from "../../electron/ipc-guard.ts";
import { formatGenerateConsent } from "../../shared/consent.ts";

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

test("validateCustomBaseUrl accepts https and loopback http, rejects remote http, non-http schemes, and embedded credentials", () => {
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
  ]) {
    assert.throws(() => validateCustomBaseUrl(bad), `should reject ${bad}`);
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
});
