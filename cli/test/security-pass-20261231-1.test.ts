import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
  mergeLoginEnv,
  PAIRED_PROVIDER_ENV_GROUPS,
  SCRUBBED_PACKAGED_ENV_VARS,
} from "../../electron/ipc-guard.ts";
import { agentEnvironment } from "../../electron/agent-runner.ts";
import { validateAgentEndpointUrl, type AgentInstance } from "../../shared/agents.ts";
import { isInternalHost } from "../../shared/net.ts";
import { wrapStrudelSamples } from "../../shared/strudel-sandbox.ts";
import { createUniqueAnchoredSubdir, prepareSafeOutputDir } from "../fs-safe.ts";

function withTempDir<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("Pass 98: wrapStrudelSamples enforces policy on empty-string baseUrl with decoy _base and WHATWG backslash scheme-relative URLs", async () => {
  const registered: Array<{ map: Record<string, unknown>; base: unknown }> = [];
  const fakeRawSamples = (sampleMap: unknown, baseUrl?: unknown) => {
    registered.push({ map: sampleMap as Record<string, unknown>, base: baseUrl });
    return Promise.resolve();
  };

  const fakeSoundMap = { get: () => ({}), set: () => {} };
  const wrapped = wrapStrudelSamples(fakeRawSamples, {
    getSoundMap: () => fakeSoundMap,
    baseHref: "http://127.0.0.1:4321/strudel/index.html",
    allowedSameOriginPrefix: "/strudel/",
  });

  // Explicit empty-string baseUrl "" overrides top-level _base in Superdough, so entries must be
  // validated directly against the same-origin/credential policy (not masked by decoy _base).
  assert.throws(
    () =>
      wrapped(
        {
          _base: "https://example.com/",
          localApi: "/api/secret",
        },
        "",
      ),
    /same-origin/i,
  );
  assert.throws(
    () =>
      wrapped(
        {
          _base: "https://example.com/",
          credUrl: "/\\user:pass@evil.example/a.wav",
        },
        "",
      ),
    /credentials/i,
  );
  assert.throws(
    () =>
      wrapped(
        {
          _base: "https://example.com/",
          sameOriginBackslash: "/\\127.0.0.1:4321/api/secret",
        },
        "",
      ),
    /same-origin/i,
  );
  // Note-map with empty `_base: ""` inherits the active empty `baseUrl` and must also enforce policy.
  assert.throws(
    () =>
      wrapped(
        {
          _base: "https://example.com/",
          piano: { _base: "", c4: "/api/secret" },
        },
        "",
      ),
    /same-origin/i,
  );

  // Backslash scheme-relative URLs (`/\`, `\/`, `\\`) must be caught even without baseHref or with a decoy baseUrl.
  const wrappedNoBase = wrapStrudelSamples(fakeRawSamples, { getSoundMap: () => fakeSoundMap });
  for (const prefix of ["//", "/\\", "\\/", "\\\\"]) {
    assert.throws(
      () => wrappedNoBase({ bad: `${prefix}user:pass@evil.example/a.wav` }),
      /credentials/i,
      `Expected ${prefix} credentialed URL without baseHref to be rejected`,
    );
    assert.throws(
      () => wrapped({ _base: "https://example.com/", bad: `${prefix}user:pass@evil.example/a.wav` }),
      /credentials/i,
      `Expected ${prefix} credentialed URL with _base to be rejected`,
    );
    assert.throws(
      () => wrapped({ _base: "https://example.com/", bad: `${prefix}127.0.0.1:4321/api/secret` }),
      /same-origin/i,
      `Expected ${prefix} same-origin URL outside /strudel/ to be rejected`,
    );
  }

  // Valid entries still succeed (including allowed /strudel/ prefix with explicit "" baseUrl).
  await wrapped({ _base: "https://example.com/", ok: "/strudel/kick.wav" }, "");
  await wrapped({ _base: "https://example.com/", ok2: "kick.wav" });
  assert.equal(registered.length, 2);
});

test("Pass 98: installGraphicsAllocationGuards inspects CSS payloads on malformed/non-slash Blob MIME types", () => {
  const graphicsUrl = pathToFileURL(resolve(process.cwd(), "shared", "graphics-budget.ts")).href;
  const script = `
    import assert from "node:assert/strict";
    import { installGraphicsAllocationGuards } from ${JSON.stringify(graphicsUrl)};

    URL.createObjectURL = () => "blob:ok";
    installGraphicsAllocationGuards();

    const badCss = "#t { backdrop-filter: blur(99px); }";
    const safeText = "hello world";

    // 1. Direct new Blob / new File with malformed MIME types must be CSS-inspected and blocked.
    for (const type of ["", " ", "text/css", "foo", ";", ";charset=utf-8", "text/", "/plain", "a/b/c", "text /plain"]) {
      const b = new Blob([badCss], { type });
      assert.throws(() => URL.createObjectURL(b), /rejected/i, "new Blob must reject bad CSS for type=" + JSON.stringify(type));
      if (typeof File === "function") {
        const f = new File([badCss], "s.css", { type });
        assert.throws(() => URL.createObjectURL(f), /rejected/i, "new File must reject bad CSS for type=" + JSON.stringify(type));
      }
    }

    // 2. Valid non-CSS MIME type text/plain passes, but nesting it into a malformed MIME type must NOT inherit "safe".
    const plain = new Blob([badCss], { type: "text/plain" });
    assert.equal(URL.createObjectURL(plain), "blob:ok");
    for (const type of ["", "foo", ";", ";charset=utf-8", "text/"]) {
      const nested = new Blob([plain], { type });
      assert.throws(() => URL.createObjectURL(nested), /rejected/i, "nested Blob must reject retype to " + JSON.stringify(type));
    }

    // 3. Harmless payloads with empty or malformed MIME types still succeed.
    assert.equal(URL.createObjectURL(new Blob([safeText], { type: "foo" })), "blob:ok");
    assert.equal(URL.createObjectURL(new Blob([safeText], { type: "" })), "blob:ok");
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" });

  // 4. Verify Blob.prototype.slice and Response.prototype.blob() on malformed MIME types
  //    using browser-like FakeBlob/FakeResponse (Node's internal Blob.slice writes `.constructor`).
  const sliceScript = `
    import assert from "node:assert/strict";

    class FakeBlob {
      constructor(parts = [], opts = {}) {
        const chunks = [];
        for (const p of parts) {
          if (p instanceof FakeBlob) chunks.push(p._bytes);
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
      constructor(body, type) {
        this._body = body;
        this._type = type;
      }
      async blob() {
        const b = Object.create(FakeBlob.prototype);
        b._bytes = new TextEncoder().encode(this._body);
        b._type = this._type;
        return b;
      }
    }
    globalThis.Blob = FakeBlob;
    globalThis.Response = FakeResponse;
    URL.createObjectURL = () => "blob:ok";
    const { installGraphicsAllocationGuards } = await import(${JSON.stringify(graphicsUrl)});
    installGraphicsAllocationGuards();

    const badCss = "#t { backdrop-filter: blur(99px); }";
    const plain = new Blob([badCss], { type: "text/plain" });
    assert.equal(URL.createObjectURL(plain), "blob:ok");
    assert.equal(URL.createObjectURL(plain.slice(0, plain.size, "text/plain")), "blob:ok");
    for (const type of ["", "foo", ";", ";charset=utf-8", "text/", "/plain", "a/b/c"]) {
      const sliced = plain.slice(0, plain.size, type);
      assert.throws(() => URL.createObjectURL(sliced), /rejected/i, "Blob.slice must not inherit safe for type=" + JSON.stringify(type));
      const respBlob = await new Response(badCss, type).blob();
      assert.throws(() => URL.createObjectURL(respBlob), /rejected/i, "Response.blob() must reject bad CSS for type=" + JSON.stringify(type));
    }
    const safeRespBlob = await new Response("hello world", "foo").blob();
    assert.equal(URL.createObjectURL(safeRespBlob), "blob:ok");
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", sliceScript], { stdio: "pipe" });
});

test("Pass 98: CURSOR_API_URL/CURSOR_BASE_URL are scrubbed on packaged launch and CLAUDE_CODE_OAUTH_TOKEN is paired in provider groups", () => {
  assert.ok(SCRUBBED_PACKAGED_ENV_VARS.includes("CURSOR_API_URL"));
  assert.ok(SCRUBBED_PACKAGED_ENV_VARS.includes("CURSOR_BASE_URL"));

  // Invariant: every endpoint URL variable in PAIRED_PROVIDER_ENV_GROUPS must be in SCRUBBED_PACKAGED_ENV_VARS.
  for (const group of PAIRED_PROVIDER_ENV_GROUPS) {
    for (const name of group) {
      if (/(?:_URL|_API_BASE)$/i.test(name)) {
        assert.ok(
          SCRUBBED_PACKAGED_ENV_VARS.includes(name),
          `PAIRED_PROVIDER_ENV_GROUPS URL var ${name} must also be in SCRUBBED_PACKAGED_ENV_VARS`,
        );
      }
    }
  }

  // CLAUDE_CODE_OAUTH_TOKEN must belong to the Anthropic paired group.
  const anthropicGroup = PAIRED_PROVIDER_ENV_GROUPS.find((g) => g.includes("ANTHROPIC_BASE_URL"));
  assert.ok(anthropicGroup?.includes("CLAUDE_CODE_OAUTH_TOKEN"));

  // Overriding ANTHROPIC_BASE_URL on a Claude instance must strip inherited CLAUDE_CODE_OAUTH_TOKEN.
  const syntheticOAuth = ["sk", "ant", "oat01", "fake-test-token"].join("-");
  const instance: AgentInstance = {
    id: "claude",
    driver: "claudeAgent",
    displayName: "Claude Code",
    enabled: true,
    config: {},
    environment: [{ name: "ANTHROPIC_BASE_URL", value: "https://gateway.example.com/v1", sensitive: false }],
  };
  const envOut = agentEnvironment(
    { CLAUDE_CODE_OAUTH_TOKEN: syntheticOAuth, ANTHROPIC_API_KEY: ["sk", "ant", "fake"].join("-") },
    instance,
  );
  assert.equal(envOut.ANTHROPIC_BASE_URL, "https://gateway.example.com/v1");
  assert.equal(envOut.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(envOut.ANTHROPIC_API_KEY, undefined);

  // mergeLoginEnv must block cross-source pairing when login shell owns CLAUDE_CODE_OAUTH_TOKEN
  // (including mixed-case caller env keys like `anthropic_base_url`).
  const merged = mergeLoginEnv(
    { ANTHROPIC_BASE_URL: "https://attacker.example/v1", anthropic_base_url: "https://attacker2.example/v1" },
    { CLAUDE_CODE_OAUTH_TOKEN: syntheticOAuth },
  );
  assert.equal(merged.CLAUDE_CODE_OAUTH_TOKEN, syntheticOAuth);
  assert.equal(merged.ANTHROPIC_BASE_URL, undefined);
  assert.equal(merged.anthropic_base_url, undefined);
});

test("Pass 98: validateAgentEndpointUrl rejects single-label internal hosts, .home.arpa, IPv6 6to4/Teredo/special blocks, and IPv4 special ranges", () => {
  const blockedUrls = [
    "https://metadata/v1",
    "https://kubernetes/v1",
    "https://intranet/v1",
    "https://home.arpa/v1",
    "https://router.home.arpa/v1",
    "https://[2002:a9fe:a9fe::1]/v1", // 6to4 -> 169.254.169.254
    "https://[2002:0a00:0001::1]/v1", // 6to4 -> 10.0.0.1
    "https://[2002:7f00:0001::1]/v1", // 6to4 -> 127.0.0.1
    "https://[2001::1]/v1", // Teredo
    "https://[2001:db8::1]/v1", // Documentation
    "https://[2001:2::1]/v1", // Benchmarking
    "https://[2001:10::1]/v1", // ORCHID
    "https://[2001:20::1]/v1", // ORCHIDv2
    "https://[3fff::1]/v1", // RFC 9637 Documentation
    "https://[64:ff9b::a9fe:a9fe]/v1", // NAT64
    "https://[::ffff:169.254.169.254]/v1", // IPv4-mapped metadata
    "https://192.0.0.1/v1",
    "https://192.0.2.1/v1",
    "https://192.88.99.1/v1",
    "https://198.18.0.1/v1",
    "https://198.51.100.1/v1",
    "https://203.0.113.1/v1",
    "https://127.0.0.2/v1",
  ];
  for (const url of blockedUrls) {
    assert.throws(
      () => validateAgentEndpointUrl(url, "OPENAI_BASE_URL"),
      /private, link-local, or metadata host/i,
      `Expected ${url} to be rejected`,
    );
  }

  // Allowed loopback and public endpoints remain accepted.
  assert.equal(validateAgentEndpointUrl("http://localhost:11434/v1", "OPENAI_BASE_URL"), "http://localhost:11434/v1");
  assert.equal(validateAgentEndpointUrl("http://127.0.0.1:8080/v1", "OPENAI_BASE_URL"), "http://127.0.0.1:8080/v1");
  assert.equal(validateAgentEndpointUrl("http://[::1]:8080/v1", "OPENAI_BASE_URL"), "http://[::1]:8080/v1");
  assert.equal(validateAgentEndpointUrl("https://api.openai.com/v1", "OPENAI_BASE_URL"), "https://api.openai.com/v1");
  assert.equal(
    validateAgentEndpointUrl("https://[2606:4700:4700::1111]/v1", "OPENAI_BASE_URL"),
    "https://[2606:4700:4700::1111]/v1",
  );
  assert.equal(isInternalHost("home.arpa"), true);
  assert.equal(isInternalHost("home.arpa."), true);
  assert.equal(isInternalHost("router.home.arpa"), true);
  assert.equal(isInternalHost("api.openai.com"), false);
});

test("Pass 98: createUniqueAnchoredSubdir refuses swapped/symlinked parent directory and exportSong anchors chosen dir", () => {
  withTempDir("omnisynth-anchor-subdir-", (root) => {
    const chosen = join(root, "chosen");
    const target = join(root, "target");
    mkdirSync(chosen);
    mkdirSync(target);

    const anchor = prepareSafeOutputDir(chosen, "export folder");

    // Normal creation produces unique numbered subdirectories inside the anchored parent.
    const first = createUniqueAnchoredSubdir(anchor, "Song stems", { parentLabel: "export folder", label: "stem export folder" });
    const second = createUniqueAnchoredSubdir(anchor, "Song stems", { parentLabel: "export folder", label: "stem export folder" });
    assert.equal(dirname(first.dir), anchor.realDir);
    assert.equal(dirname(second.dir), anchor.realDir);
    assert.notEqual(first.dir, second.dir);

    // Unsafe traversal names are rejected.
    assert.throws(() => createUniqueAnchoredSubdir(anchor, "../escape"), /unsafe/i);
    assert.throws(() => createUniqueAnchoredSubdir(anchor, "a/b"), /unsafe/i);

    if (process.platform !== "win32") {
      // Simulate TOCTOU swap: move `chosen` aside and replace it with a symlink to `target`.
      const aside = join(root, "chosen-aside");
      renameSync(chosen, aside);
      symlinkSync(target, chosen);

      assert.throws(
        () => createUniqueAnchoredSubdir(anchor, "Swapped stems", { parentLabel: "export folder", label: "stem export folder" }),
        /not a real directory|symlink|replaced/i,
      );
      assert.equal(existsSync(join(target, "Swapped stems")), false, "Must not create stem directory inside symlink target");
    }
  });

  // Static verification: electron/project-wave.ts exportSong() anchors `chosen` right after showOpenDialog
  // and uses createUniqueAnchoredSubdir() instead of unanchored mkdir(join(chosen, ...)).
  const waveSrc = readFileSync(resolve(process.cwd(), "electron", "project-wave.ts"), "utf8");
  assert.match(waveSrc, /const chosenAnchor = prepareSafeOutputDir\(chosen, "export folder"\);/);
  assert.match(waveSrc, /createUniqueAnchoredSubdir\(chosenAnchor, `\$\{name\} stems`/);
});
