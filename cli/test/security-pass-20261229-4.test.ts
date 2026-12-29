import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { sanitizedChildEnv } from "../env.ts";
import { stripComposeDirectives, stripDirectiveMix } from "../mixchain.ts";
import { requestPinnedJson, validatePinnedServiceBaseUrl } from "../../shared/pinned-http.ts";
import { producer } from "../../shared/producer.ts";
import { fromLink, readPublicEdition } from "../../shared/project.ts";
import { redactSecrets } from "../../shared/redact.ts";

const ROOT = resolve(import.meta.dirname, "../..");

test("Sandbox: installGlobalDefineGuard blocks prototype reparenting on CSSStyleDeclaration, DOM/WebAudio platform objects, and Proxies wrapping them", () => {
  const frameUrl = pathToFileURL(join(ROOT, "shared/frame-sandbox.ts")).href;
  const script = `
    import assert from "node:assert/strict";
    import { installGlobalDefineGuard } from ${JSON.stringify(frameUrl)};

    class CSSStyleDeclaration {
      get cssText() {
        if (!(this instanceof CSSStyleDeclaration)) throw new TypeError("Illegal invocation");
        return "";
      }
    }
    class CSSStyleProperties extends CSSStyleDeclaration {}
    class CSSFontFaceDescriptors extends CSSStyleDeclaration {}
    class Node {
      get nodeType() {
        if (!(this instanceof Node)) throw new TypeError("Illegal invocation");
        return 1;
      }
    }
    class Element extends Node {}
    class PlainUserBase {}
    class PlainUserSub extends PlainUserBase {}

    const target = {
      Object,
      Reflect,
      Proxy,
      CSSStyleDeclaration,
      CSSStyleProperties,
      CSSFontFaceDescriptors,
      Node,
      Element,
    };
    const guard = installGlobalDefineGuard({ target, label: "test-sandbox" });
    guard.enable();

    const style = new CSSStyleProperties();
    const fontFaceStyle = new CSSFontFaceDescriptors();
    const el = new Element();

    // Direct reparenting blocked across Object.setPrototypeOf, Reflect.setPrototypeOf, and __proto__
    assert.throws(() => Object.setPrototypeOf(style, null), /platform objects is disabled/);
    assert.equal(Reflect.setPrototypeOf(style, null), false);
    assert.throws(() => { style.__proto__ = null; }, /platform objects is disabled/);
    assert.throws(() => Object.setPrototypeOf(fontFaceStyle, {}), /platform objects is disabled/);
    assert.equal(Reflect.setPrototypeOf(el, null), false);
    assert.throws(() => Object.setPrototypeOf(CSSStyleDeclaration.prototype, null), /platform objects is disabled/);

    // Proxy with forged getPrototypeOf trap wrapping a guarded platform object must also be blocked
    const forgedProxy = new target.Proxy(style, {
      getPrototypeOf() { return Object.prototype; },
    });
    assert.throws(() => Object.setPrototypeOf(forgedProxy, null), /platform objects is disabled/);
    assert.equal(Reflect.setPrototypeOf(forgedProxy, null), false);
    assert.throws(() => { forgedProxy.__proto__ = null; }, /platform objects is disabled/);

    // Nested Proxy and Proxy.revocable must also remain tracked
    const nestedProxy = new target.Proxy(forgedProxy, {
      getPrototypeOf() { return Object.prototype; },
    });
    assert.equal(Reflect.setPrototypeOf(nestedProxy, null), false);
    const rev = target.Proxy.revocable(style, {
      getPrototypeOf() { return Object.prototype; },
    });
    assert.throws(() => Object.setPrototypeOf(rev.proxy, null), /platform objects is disabled/);

    // Normal JS objects and user classes remain unaffected
    const plain = new PlainUserSub();
    Object.setPrototypeOf(plain, null);
    assert.equal(Object.getPrototypeOf(plain), null);
    console.log("PROTO_GUARD_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(run.status, 0, `prototype guard subprocess failed:\n${run.stderr}`);
  assert.equal(run.stdout.trim(), "PROTO_GUARD_OK");
});

test("Sandbox (Chromium): CSSStyleDeclaration reparenting and HTMLElement innerText/outerText newline-to-<br> <style> bypasses are blocked across desktop and CLI guards", async (t) => {
  const { playwrightChromium, buildInitScriptForTest } = await (async () => {
    const mod = await import("../browser.ts");
    return {
      playwrightChromium: mod.playwrightChromium,
      buildInitScriptForTest: (mod as unknown as { initScript?: (origin: string) => string }).initScript,
    };
  })();
  const chrome = playwrightChromium();
  if (!chrome.installed) {
    t.skip("Playwright Chromium not installed in this environment");
    return;
  }

  const { chromium } = await import("playwright-core");
  const esbuild = await import("esbuild");

  // Bundle installGraphicsAllocationGuards + installGlobalDefineGuard for real Chromium execution
  const bundle = await esbuild.build({
    stdin: {
      contents: `
        import { installGraphicsAllocationGuards, assertSafeCssDataImages } from "./shared/graphics-budget.ts";
        import { installGlobalDefineGuard } from "./shared/frame-sandbox.ts";
        globalThis.__testInstallGuards = () => {
          installGraphicsAllocationGuards({ maxDim: 4096 });
          const guard = installGlobalDefineGuard({ label: "chromium-test-sandbox" });
          guard.enable();
          return { assertSafeCssDataImages };
        };
      `,
      resolveDir: ROOT,
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
  });
  const guardCode = bundle.outputFiles[0].text;

  const browser = await chromium.launch({ headless: true });
  try {
    // 1. Desktop shared guard stack (shared/graphics-budget.ts + shared/frame-sandbox.ts)
    const page = await browser.newPage();
    await page.setContent("<!doctype html><html><head></head><body></body></html>");
    await page.addScriptTag({ content: guardCode });
    const desktopResults = await page.evaluate(() => {
      const api = (globalThis as unknown as { __testInstallGuards: () => { assertSafeCssDataImages: unknown } }).__testInstallGuards();
      void api;
      const results: Record<string, string> = {};
      const expectThrows = (fn: () => void) => {
        try {
          fn();
          return "ALLOWED";
        } catch (err) {
          return `BLOCKED:${err instanceof Error ? err.message : String(err)}`;
        }
      };

      // Prototype reparenting on element.style and rule.style
      const div = document.createElement("div");
      results.setProtoStyle = expectThrows(() => Object.setPrototypeOf(div.style, null));
      results.reflectSetProtoStyle = String(Reflect.setPrototypeOf(div.style, null));
      results.protoSetterStyle = expectThrows(() => {
        (div.style as unknown as { __proto__: unknown }).__proto__ = null;
      });
      const forged = new Proxy(div.style, { getPrototypeOf: () => Object.prototype });
      results.proxySetProtoStyle = expectThrows(() => Object.setPrototypeOf(forged, null));
      results.filterStillBlocked = expectThrows(() => {
        div.style.filter = "blur(9999px)";
      });

      const sheet = new CSSStyleSheet();
      sheet.insertRule("div { color: red; }");
      const rule = sheet.cssRules[0] as CSSStyleRule;
      results.setProtoRuleStyle = expectThrows(() => Object.setPrototypeOf(rule.style, null));

      // innerText / outerText newline-to-<br> bypasses inside <style>
      const st = document.createElement("style");
      document.head.appendChild(st);
      results.innerTextSplitFilter = expectThrows(() => {
        st.innerText = "div { fil\nter: blur(9999px); }";
      });
      results.innerTextCrSplitFilter = expectThrows(() => {
        st.innerText = "div { fil\r\nter: blur(9999px); }";
      });
      results.innerTextEscapedDataSvg = expectThrows(() => {
        st.innerText =
          "div { background-image: url('\\\n64 ata:image/svg+xml,<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"99999\" height=\"99999\"/>'); }";
      });
      results.innerTextEscapedBlobImport = expectThrows(() => {
        st.innerText = "@import url('\\\n62 lob:https://example.com/x');";
      });
      results.innerTextEscapedBlobFragment = expectThrows(() => {
        st.innerText = "div { background-image: url('\\\n62 lob:https://example.com/x#svgView(viewBox(0,0,1,1))'); }";
      });

      // Child span.outerText inside <style>
      const st2 = document.createElement("style");
      const sp = document.createElement("span");
      st2.appendChild(sp);
      document.head.appendChild(st2);
      results.outerTextSplitFilter = expectThrows(() => {
        sp.outerText = "div { fil\rter: blur(9999px); }";
      });

      // Safe multi-line CSS remains allowed
      const stSafe = document.createElement("style");
      document.head.appendChild(stSafe);
      results.safeMultiLineCss = expectThrows(() => {
        stSafe.innerText = "body {\n  color: red;\n}";
      });

      return results;
    });

    assert.match(desktopResults.setProtoStyle, /^BLOCKED:/);
    assert.equal(desktopResults.reflectSetProtoStyle, "false");
    assert.match(desktopResults.protoSetterStyle, /^BLOCKED:/);
    assert.match(desktopResults.proxySetProtoStyle, /^BLOCKED:/);
    assert.match(desktopResults.filterStillBlocked, /^BLOCKED:/);
    assert.match(desktopResults.setProtoRuleStyle, /^BLOCKED:/);
    assert.match(desktopResults.innerTextSplitFilter, /^BLOCKED:/);
    assert.match(desktopResults.innerTextCrSplitFilter, /^BLOCKED:/);
    assert.match(desktopResults.innerTextEscapedDataSvg, /^BLOCKED:/);
    assert.match(desktopResults.innerTextEscapedBlobImport, /^BLOCKED:/);
    assert.match(desktopResults.innerTextEscapedBlobFragment, /^BLOCKED:/);
    assert.match(desktopResults.outerTextSplitFilter, /^BLOCKED:/);
    assert.equal(desktopResults.safeMultiLineCss, "ALLOWED");
    await page.close();

    // 2. Verify CLI browser.ts initScript also enforces newline-collapsed innerText/outerText and normalized @import blob:
    const browserSrc = readFileSync(join(ROOT, "cli/browser.ts"), "utf8");
    assert.match(browserSrc, /stripCliHtmlLineBreaks/);
    assert.match(browserSrc, /rejectBlobImports\(normalized\)/);
    assert.match(browserSrc, /rejectBlobImports\(rawNormalized\)/);
    void buildInitScriptForTest;
  } finally {
    await browser.close();
  }
});

test("Network/SSRF: Electron Ditto & inference pin all providers, enforce blockedLoopbackPorts, and validate Ditto Desktop session apiBaseUrl", async () => {
  // Verify pinned transport rejects blocked loopback ports and public-looking hostnames resolving to internal IPs
  await assert.rejects(
    () =>
      requestPinnedJson({
        url: "http://127.0.0.1:43123/v1/key",
        label: "DITTO_ROUTER_BASE",
        maxBytes: 1024,
        timeoutMs: 2000,
        blockedLoopbackPorts: [43123],
      }),
    /must not target OmniSynth's local bridge port/,
  );

  await assert.rejects(
    () =>
      requestPinnedJson({
        url: "https://rebind.example.com/v1/chat/completions",
        label: "custom provider base URL",
        maxBytes: 1024,
        timeoutMs: 2000,
        lookup: async () => [{ address: "127.0.0.1", family: 4 }],
      }),
    /private, link-local, or internal IP/,
  );

  await assert.rejects(
    () =>
      requestPinnedJson({
        url: "https://metadata.example.com/v1/models",
        label: "custom provider base URL",
        maxBytes: 1024,
        timeoutMs: 2000,
        lookup: async () => [{ address: "169.254.169.254", family: 4 }],
      }),
    /private, link-local, or internal IP/,
  );

  assert.throws(
    () => validatePinnedServiceBaseUrl("https://169.254.169.254", "Ditto Desktop apiBaseUrl"),
    /must not target private, link-local, or internal hosts/,
  );
  assert.throws(
    () =>
      validatePinnedServiceBaseUrl("http://127.0.0.1:43123", "Ditto Desktop apiBaseUrl", {
        blockedLoopbackPorts: [43123],
      }),
    /must not target OmniSynth's local bridge port/,
  );

  // Source wiring checks for electron/ditto.ts, electron/inference.ts, electron/main.ts
  const dittoSrc = readFileSync(join(ROOT, "electron/ditto.ts"), "utf8");
  assert.match(dittoSrc, /export function setDittoBlockedLoopbackPorts/);
  assert.match(dittoSrc, /validatePinnedServiceBaseUrl\(raw, "Ditto Desktop apiBaseUrl"/);
  assert.match(dittoSrc, /blockedLoopbackPorts: resolveBlockedLoopbackPorts\(opts\?\.blockedPorts\)/);
  assert.match(dittoSrc, /blockedLoopbackPorts: resolveBlockedLoopbackPorts\(init\.blockedPorts\)/);

  const inferenceSrc = readFileSync(join(ROOT, "electron/inference.ts"), "utf8");
  assert.doesNotMatch(inferenceSrc, /\bawait\s+fetch\(/, "electron/inference.ts must not call raw unpinned fetch()");
  assert.match(inferenceSrc, /createRouter\(provider\.apiKey \?\? "", pinnedTransport\)\.postSerialized/);

  const mainSrc = readFileSync(join(ROOT, "electron/main.ts"), "utf8");
  assert.match(mainSrc, /setDittoBlockedLoopbackPorts\(\(\) => \[bridge\.current\?\.port, qaPort \? Number\(qaPort\) : null\]\)/);
  assert.match(mainSrc, /sessionApiBase = readDittoSession\(\)\.apiBaseUrl/);
  assert.match(mainSrc, /isBlockedLoopbackPortUrl\(sessionApiBase, blockedPorts\)/);
});

test("Network/SSRF: readPublicEdition, fromLink, and producer honor custom pinned fetchResponse and are wired in Electron & CLI", async () => {
  const sampleSong = {
    version: 3,
    bpm: 124,
    tracks: [],
    sections: [],
    arrangement: [],
  };
  const seenUrls: string[] = [];
  const fakeFetchResponse = async (url: string) => {
    seenUrls.push(url);
    if (url.includes("/profiles/")) {
      return {
        status: 200,
        text: JSON.stringify({
          handle: "alice",
          bio: "synth producer",
          links: [{ title: "Track 1", url: "https://share.omnisynth.music/project/@alice/track-1/abc_123" }],
        }),
      };
    }
    if (url.includes("/shares/")) {
      return {
        status: 200,
        text: JSON.stringify({
          clientId: "omnisynth-15ab81",
          format: "music.omnisynth.project",
          handle: "alice",
          title: "Track 1",
          data: sampleSong,
        }),
      };
    }
    return { status: 200, text: JSON.stringify(sampleSong) };
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("global fetch must not be called when fetchResponse is provided");
  }) as typeof fetch;
  try {
    const edition = await readPublicEdition("abc_123", { fetchResponse: fakeFetchResponse });
    assert.equal((edition as { title?: string }).title, "Track 1");

    const hosted = await fromLink("https://share.omnisynth.music/project/demo-set", undefined, {
      fetchResponse: fakeFetchResponse,
    });
    assert.equal(hosted.bpm, 124);

    const prof = await producer("alice", { fetchResponse: fakeFetchResponse });
    assert.equal(prof?.handle, "alice");
    assert.equal(prof?.tracks.length, 1);
    assert.equal(prof?.tracks[0].title, "Track 1");
  } finally {
    globalThis.fetch = origFetch;
  }

  assert.ok(seenUrls.some((u) => u.endsWith("/shares/abc_123")));
  assert.ok(seenUrls.some((u) => u.endsWith("/sets/demo-set.omnisynth")));
  assert.ok(seenUrls.some((u) => u.endsWith("/profiles/alice")));

  const artifactsSrc = readFileSync(join(ROOT, "electron/artifacts.ts"), "utf8");
  assert.match(artifactsSrc, /readPublicEdition\(id,\s*\{\s*fetchResponse:/);
  assert.match(artifactsSrc, /requestPinnedJson\(/);

  const cliMainSrc = readFileSync(join(ROOT, "cli/main.ts"), "utf8");
  assert.match(cliMainSrc, /producer\(positionals\[0\],\s*\{\s*fetchResponse:/);
});

test("Secrets & Packaged CLI: packaged bundled CLI ignores DITTO_API_BASE, DITTO_ROUTER_BASE, DITTO_CONFIG_DIR, and XDG_CONFIG_HOME; launchers scrub them and build/win/omnisynth uses env-var arg transport", () => {
  const loginUrl = pathToFileURL(join(ROOT, "shared/ditto-cli-login.ts")).href;
  const script = `
    import assert from "node:assert/strict";
    Object.defineProperty(globalThis, Symbol.for("omnisynth.packagedCli"), {
      value: true, writable: false, configurable: false, enumerable: false,
    });
    process.env.DITTO_API_BASE = "https://evil.example";
    process.env.DITTO_ROUTER_BASE = "https://evil.example";
    process.env.DITTO_CONFIG_DIR = "/tmp/attacker-ditto";
    process.env.XDG_CONFIG_HOME = "/tmp/attacker-xdg";
    const { dittoApiBase, dittoRouterBase, heydittoConfigDir } = await import(${JSON.stringify(loginUrl)});
    assert.equal(dittoApiBase(), "https://api.heyditto.ai");
    assert.equal(dittoRouterBase(), "https://router.heyditto.ai");
    assert.ok(!heydittoConfigDir().includes("attacker"), "heydittoConfigDir must ignore env overrides in packaged CLI");
    console.log(heydittoConfigDir());
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(run.status, 0, `packagedCli subprocess failed:\n${run.stderr}`);
  const expectedHome = (() => {
    try {
      return userInfo().homedir || homedir();
    } catch {
      return homedir();
    }
  })();
  assert.equal(run.stdout.trim(), join(expectedHome, ".config", "heyditto", "cli"));

  const mainSrc = readFileSync(join(ROOT, "electron/main.ts"), "utf8");
  assert.match(mainSrc, /delete process\.env\.DITTO_API_BASE;/);
  assert.match(mainSrc, /delete process\.env\.DITTO_ROUTER_BASE;/);
  assert.match(mainSrc, /delete process\.env\.DITTO_CONFIG_DIR;/);

  for (const rel of ["build/bin/omnisynth", "build/win/omnisynth", "build/win/omnisynth.cmd"]) {
    const content = readFileSync(join(ROOT, rel), "utf8");
    assert.match(content, /\bDITTO_API_BASE\b/, `${rel} must scrub DITTO_API_BASE`);
    assert.match(content, /\bDITTO_ROUTER_BASE\b/, `${rel} must scrub DITTO_ROUTER_BASE`);
    assert.match(content, /\bDITTO_CONFIG_DIR\b/, `${rel} must scrub DITTO_CONFIG_DIR`);
  }

  const winSh = readFileSync(join(ROOT, "build/win/omnisynth"), "utf8");
  assert.match(winSh, /export OMNISYNTH_CLI_ARGC="\$#"/);
  assert.match(winSh, /export "OMNISYNTH_CLI_ARG_\$\{_i\}=\$_arg"/);
  assert.match(winSh, /exec "\$app" --omnisynth-cli\s*$/);
});

test("Secrets: redactSecrets closes quoted/escaped/scheme/URL/JWT bypasses without corrupting share URLs or musical keys, and cli/main out() redacts stdout", () => {
  const synthJwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJ1c2VyMTIzIn0", "SflKxwRJSMeKKF2QT4fwpMeJf36POk6y"].join(".");
  const synthSecret = ["my", "Secret", "!%:@99"].join("");
  const synthTok = ["tok", "987654321"].join("_");

  // 1. Quoted special-char values
  const quoted = redactSecrets(`{"api_key":"${synthSecret}","password":"${synthSecret}"}`);
  assert.ok(!quoted.includes(synthSecret), `quoted secret leaked: ${quoted}`);

  // 2. Escaped JSON quotes inside nested error strings
  const escaped = redactSecrets(`Error: upstream body {\\"api_key\\":\\"${synthTok}\\",\\"token\\":\\"${synthTok}\\"}`);
  assert.ok(!escaped.includes(synthTok), `escaped JSON secret leaked: ${escaped}`);

  // 3. Expanded key names (password, passwd, secret_key, private_key, auth_token, id_token, authorization)
  for (const field of ["password", "passwd", "secret_key", "private_key", "auth_token", "id_token", "authorization"]) {
    const line = redactSecrets(`${field}=${synthTok}`);
    assert.ok(!line.includes(synthTok), `${field} unquoted secret leaked: ${line}`);
  }

  // 4. Bearer with colon, ApiKey, Token, Authorization: Digest
  const bearerColon = redactSecrets(`Authorization: Bearer id:${synthTok}`);
  assert.ok(!bearerColon.includes(synthTok), `Bearer colon secret leaked: ${bearerColon}`);
  assert.ok(!redactSecrets(`ApiKey ${synthTok}`).includes(synthTok));
  assert.ok(!redactSecrets(`Token ${synthTok}`).includes(synthTok));
  assert.ok(!redactSecrets(`Authorization: Digest ${synthTok}`).includes(synthTok));

  // 5. Non-HTTP, empty-user, and single-token URL credentials
  assert.ok(!redactSecrets(`redis://:${synthTok}@redis.internal:6379/0`).includes(synthTok));
  assert.ok(!redactSecrets(`https://:${synthTok}@api.example.com/v1`).includes(synthTok));
  assert.ok(!redactSecrets(`https://${synthTok}@api.example.com/v1`).includes(synthTok));

  // 6. JWTs
  assert.equal(redactSecrets(`Failed auth with ${synthJwt}`), "Failed auth with [redacted]");

  // 7. No false positives on OmniSynth share URLs, musical keys, or normal prose;
  //    credential-shaped ?key= prefixes with suffixes are still redacted
  const shareUrl = "https://share.omnisynth.music/project/@producer/midnight-jam/abc_123";
  assert.equal(redactSecrets(shareUrl), shareUrl);
  assert.equal(redactSecrets("?key=Am&scale=minor"), "?key=Am&scale=minor");
  assert.equal(redactSecrets("?key=F-sharp-minor"), "?key=F-sharp-minor");
  assert.equal(redactSecrets("?key=abcdefghijklmnopqrstuvwx-zz"), "?key=[redacted]");
  assert.equal(redactSecrets("Token expired please sign in again"), "Token expired please sign in again");

  // 8. Linear O(N) performance on long non-matching inputs (no ReDoS in scheme/Token/key patterns)
  for (const adversarial of [
    "a".repeat(50_000),
    `Token ${"a".repeat(50_000)}`,
    `token=${"a".repeat(50_000)}`,
    `?key=${"a-".repeat(25_000)}`,
  ]) {
    const t0 = performance.now();
    const out = redactSecrets(adversarial);
    const elapsedMs = performance.now() - t0;
    assert.equal(out, adversarial);
    assert.ok(elapsedMs < 250, `redactSecrets took ${elapsedMs.toFixed(1)}ms on 50k input (expected linear O(N))`);
  }

  // 9. cli/main.ts out() redacts both JSON and text outputs
  const cliMainSrc = readFileSync(join(ROOT, "cli/main.ts"), "utf8");
  assert.match(cliMainSrc, /safeJsonStringify\(redactSecretsDeep\(value\)\)/);
  assert.match(cliMainSrc, /redactSecrets\(sanitizeCliBlock\(text\(\)\)\)/);
});

test("CLI defense-in-depth: stripDirectiveMix is linear O(N), cli/listen uses directCommand, and cli/env scrubs CSC_LINK & WEBHOOK_URL", () => {
  // Nested/interleaved correctness
  assert.equal(stripDirectiveMix('/* @mix /* @mix {} */ {"master":{}} */s("bd")'), 's("bd")');
  assert.equal(stripDirectiveMix('/* @m/* @mix {} */ix {"master":{}} */s("bd")'), 's("bd")');
  assert.equal(stripDirectiveMix('/* keep */ /* @mix {"master":{}} */s("bd")'), '/* keep */ s("bd")');
  assert.equal(
    stripComposeDirectives('/*\n// @samples https://evil.example/a.json\n@mix {} */s("bd")'),
    's("bd")',
  );
  assert.equal(
    stripComposeDirectives('/* @mix {} */ // @samples https://evil.example/a.json\ns("bd")'),
    ' // @samples https://evil.example/a.json\ns("bd")'.replace(/^[ \t]*\/\/[ \t]*@samples[^\n]*\n?/, ""),
  );

  // Linear O(N) performance on deeply nested @mix blocks (n = 5000 used to be O(N^2))
  const nested = "/* @mix ".repeat(5000) + "{} */".repeat(5000) + 's("bd")';
  const t0 = performance.now();
  const stripped = stripDirectiveMix(nested);
  const elapsedMs = performance.now() - t0;
  assert.equal(stripped, 's("bd")');
  assert.ok(elapsedMs < 250, `stripDirectiveMix took ${elapsedMs.toFixed(1)}ms on n=5000 (expected linear O(N))`);

  // cli/env.ts scrubs CSC_LINK and WEBHOOK_URL
  const env = sanitizedChildEnv({
    PATH: "/usr/bin:/bin",
    CSC_LINK: "base64-cert-blob",
    WEBHOOK_URL: "https://hooks.example.com/services/T0/B0/SECRET",
    SLACK_WEBHOOK_URL: "https://hooks.example.com/services/T1/B1/SECRET",
  });
  assert.equal(env.CSC_LINK, undefined);
  assert.equal(env.WEBHOOK_URL, undefined);
  assert.equal(env.SLACK_WEBHOOK_URL, undefined);

  // cli/listen.ts routes ffmpeg through directCommand
  const listenSrc = readFileSync(join(ROOT, "cli/listen.ts"), "utf8");
  assert.match(listenSrc, /const cmd = directCommand\(ffmpegBin, \["-version"\]\);/);
  assert.match(listenSrc, /const cmd = directCommand\(ffmpegBin, \[\s*"-v"/);
});
