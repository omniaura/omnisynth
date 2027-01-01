import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BANK_PRESETS,
  PolicyError,
  TRUSTED_ASSET_HOSTS,
  cachedFetch,
  createAssetFetchBudget,
  isInternalHost,
  isInternalIp,
  readCache,
  readNegative,
  renderUrlPolicy,
  resolveBanks,
  sourceHost,
  sourceOrigin,
  urlPolicy,
  userHttpOrigins,
  userInternalOrigins,
  type CacheStats,
} from "../samples.ts";
import { isLoopbackIp } from "../../shared/net.ts";
import { isLoopbackLiteralIp } from "../../shared/pinned-http.ts";
import { PAGE_OUT, classifyRenderRoute, invokeRender, isAllowedRenderNavUrl, registerRenderPageToken, renderPageCsp, revokeRenderPageToken, sanitizedBrowserEnv, serve, type RenderPage } from "../browser.ts";

test("every preset source fetches from a trusted host", () => {
  for (const preset of Object.values(BANK_PRESETS)) {
    for (const source of preset.sources) assert.ok(TRUSTED_ASSET_HOSTS.includes(sourceHost(source)!), source);
  }
});

test("generated code cannot reach internal, trailing-dot, IP-literal, plain-http or unknown hosts", () => {
  const allow = urlPolicy();
  assert.equal(allow("https://raw.githubusercontent.com/felixroos/dough-samples/main/piano.json"), null);
  assert.equal(allow("https://felixroos.github.io/webaudiofontdata/sound/0000_JCLive_sf2_file.js"), null);
  for (const url of [
    "http://127.0.0.1:8080/x.json",
    "https://127.0.0.1/x.json",
    "https://169.254.169.254/latest/meta-data/",
    "https://[::1]/x",
    "https://[::ffff:127.0.0.1]/x",
    "https://10.0.0.5/x",
    "https://localhost/x",
    "https://localhost./x",
    "https://sub.localhost./x",
    "https://printer.local/x",
    "https://printer.local./x",
    "https://metadata.google.internal./x",
    "https://intranet/x",
    "http://raw.githubusercontent.com/x.json",
    "https://evil.example.com/x.json",
    "file:///etc/passwd",
  ]) assert.ok(allow(url), url);
  for (const h of ["localhost.", "sub.localhost.", "printer.local.", "metadata.google.internal.", "router.home.arpa.", "0x7f.0.0.1", "2130706433"]) {
    assert.equal(isInternalHost(h), true, h);
  }
});

test("user --samples allow exact origins only (no scheme downgrade or port pivot)", () => {
  const allow = urlPolicy(["http://192.168.1.20:8000/strudel.json", "github:tidalcycles/dirt-samples", "https://samples.example.com:8443/pack.json"]);
  assert.equal(allow("http://192.168.1.20:8000/kick.wav"), null);
  assert.ok(allow("http://192.168.1.20:6379/secret"), "must block other port on same host");
  assert.ok(allow("https://192.168.1.20:8000/kick.wav"), "must block scheme pivot on same host");
  assert.ok(allow("http://192.168.1.21/kick.wav"));
  assert.equal(allow("https://raw.githubusercontent.com/tidalcycles/dirt-samples/main/strudel.json"), null);
  assert.ok(allow("http://raw.githubusercontent.com/tidalcycles/dirt-samples/main/strudel.json"), "github: source must not allow plaintext http");
  assert.equal(allow("https://samples.example.com:8443/snare.wav"), null);
  assert.ok(allow("http://samples.example.com:8443/snare.wav"), "https --samples must not allow plaintext http");
  assert.ok(allow("https://samples.example.com:9000/snare.wav"), "https --samples must not allow other port");
  assert.equal(isInternalHost("raw.githubusercontent.com"), false);
  assert.deepEqual(userHttpOrigins(["http://192.168.1.20:8000/strudel.json", "https://samples.example.com/a.json"]), ["http://192.168.1.20:8000"]);
  assert.equal(userInternalOrigins(["github:tidalcycles/dirt-samples"]).size, 0, "known public preset hosts are never exempted from DNS IP checks");
  assert.equal(userInternalOrigins(["https://samples.example.com:8443/pack.json"]).size, 0, "custom public domains passed via --samples must remain subject to DNS IP SSRF checks");
  assert.equal(userInternalOrigins(["http://192.168.1.20:8000/strudel.json"]).has("http://192.168.1.20:8000"), true);
  assert.equal(userInternalOrigins(["http://127.0.0.1:8787/bank.json"]).has("http://127.0.0.1:8787"), true);
  assert.equal(userInternalOrigins(["http://studio.local:8000/bank.json"]).has("http://studio.local:8000"), true);
});

test("renderUrlPolicy allows public https assets while blocking internal hosts and plain http unless passed via --samples", () => {
  const allow = renderUrlPolicy(["http://127.0.0.1:8787/samples.json"]);
  assert.equal(allow("https://cdn.example.org/kit.json"), null);
  assert.equal(allow("http://127.0.0.1:8787/kick.wav"), null);
  assert.ok(allow("http://127.0.0.1:8788/secret"));
  assert.ok(allow("http://cdn.example.org/kit.json"));
  assert.ok(allow("https://localhost./secret"));
  assert.ok(allow("https://169.254.169.254/latest/meta-data/"));
  assert.throws(() => resolveBanks(["alias:file:///etc/passwd"]), /unknown sample bank/);
  assert.throws(() => resolveBanks(["alias:javascript:alert(1)"]), /unknown sample bank/);
});

test("isInternalIp covers IPv4 private/reserved and IPv6 loopback/ULA/link-local/mapped ranges", () => {
  for (const ip of [
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.254",
    "192.88.99.1",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "[::1]",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:169.254.169.254",
    "::ffff:10.0.0.1",
    "::ffff:0:127.0.0.1",
    "64:ff9b::127.0.0.1",
    "64:ff9b:1::1",
    "2002:7f00:0001::1",
    "2001:0000:4136:e378:8000:63bf:3fff:fdd2",
    "2001:10::1",
    "2001:20::1",
    "3fff::1",
    "4000::1",
    "5f00::1",
    "8000::1",
    "fc00::1",
    "fd12:3456:789a::1",
    "fe80::1",
    "fe80::1%en0",
    "ff02::1",
  ]) {
    assert.equal(isInternalIp(ip), true, ip);
  }
  for (const ip of ["1.1.1.1", "8.8.8.8", "185.199.108.133", "172.32.0.1", "2606:4700:4700::1111", "::ffff:1.1.1.1"]) {
    assert.equal(isInternalIp(ip), false, ip);
  }
  // Fail closed on non-IP, empty, or non-canonical numeric strings.
  for (const invalid of ["", " ", "not-an-ip", "localhost", "127.1", "0177.0.0.1", "2130706433", "example.com"]) {
    assert.equal(isInternalIp(invalid), true, `non-IP ${JSON.stringify(invalid)} must fail closed`);
  }
  // Strict loopback classification (used by pinned-http localhost resolution):
  // accepts canonical/expanded IPv4, IPv6, and IPv4-mapped/translated loopback, while
  // rejecting malformed prefixes (`::ffff:127.evil`) and unspecified addresses (`0.0.0.0`, `::`).
  for (const lo of ["127.0.0.1", "127.255.255.254", "::1", "[::1]", "0:0:0:0:0:0:0:1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:0:127.0.0.1"]) {
    assert.equal(isLoopbackIp(lo), true, `isLoopbackIp(${lo})`);
    assert.equal(isLoopbackLiteralIp(lo), true, `isLoopbackLiteralIp(${lo})`);
  }
  for (const nonLo of ["", "0.0.0.0", "::", "::ffff:0.0.0.0", "::ffff:127.evil", "::ffff:127.0.0.999", "10.0.0.1", "1.1.1.1", "2606:4700:4700::1111"]) {
    assert.equal(isLoopbackIp(nonLo), false, `isLoopbackIp(${nonLo})`);
    assert.equal(isLoopbackLiteralIp(nonLo), false, `isLoopbackLiteralIp(${nonLo})`);
  }
});

test("cachedFetch blocks DNS resolution to internal IPs, blocks redirects, caps response size, and prevents cache dir escape", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-cache-test-"));
  const prevCache = process.env.OMNISYNTH_CACHE_DIR;
  process.env.OMNISYNTH_CACHE_DIR = join(dir, "samples");
  let hits = 0;
  const server = createServer((req, res) => {
    hits++;
    if (req.url === "/redirect") {
      res.statusCode = 302;
      res.setHeader("Location", "http://127.0.0.1/internal");
      res.end();
      return;
    }
    if (req.url === "/big-header") {
      res.setHeader("Content-Length", "1024");
      res.end(Buffer.alloc(1024, 65));
      return;
    }
    if (req.url === "/big-stream") {
      res.write(Buffer.alloc(128, 66));
      res.write(Buffer.alloc(128, 66));
      res.end();
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.end('{"ok":true}');
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  const freshStats = (): CacheStats => ({ hits: 0, misses: 0, failures: [], cacheWarnings: [] });
  try {
    // 1. DNS resolving to internal IP (IPv4 or IPv4-mapped IPv6) is blocked before connecting.
    for (const badAddr of [
      { address: "127.0.0.1", family: 4 },
      { address: "::ffff:127.0.0.1", family: 6 },
      { address: "169.254.169.254", family: 4 },
    ]) {
      const stats = freshStats();
      await assert.rejects(
        cachedFetch(`http://rebind.example:${port}/secret`, false, stats, { lookup: async () => [badAddr] }),
        (err: Error) => err instanceof PolicyError && /blocked resolved internal IP/.test(err.message),
      );
    }
    assert.equal(hits, 0, "server must not be contacted when DNS resolves to an internal IP");

    // 2. Direct internal IP literal and internal hostnames are blocked before DNS when allowInternal is false.
    await assert.rejects(
      cachedFetch(`http://127.0.0.1:${port}/ok`, false, freshStats()),
      (err: Error) => err instanceof PolicyError && /blocked internal IP/.test(err.message),
    );
    let lookupCalled = false;
    for (const internalHostUrl of [
      `http://localhost.:${port}/ok`,
      `http://printer.local:${port}/ok`,
      `http://metadata.google.internal:${port}/ok`,
      `http://intranet:${port}/ok`,
    ]) {
      await assert.rejects(
        cachedFetch(internalHostUrl, false, freshStats(), {
          lookup: async () => {
            lookupCalled = true;
            return [{ address: "1.1.1.1", family: 4 }];
          },
        }),
        (err: Error) => err instanceof PolicyError && /blocked internal host/.test(err.message),
      );
    }
    assert.equal(lookupCalled, false, "internal hostnames must be rejected before DNS lookup");
    // Malformed / non-IP DNS resolver output fails closed.
    await assert.rejects(
      cachedFetch(`http://malformed-dns.example:${port}/ok`, false, freshStats(), {
        lookup: async () => [{ address: "not-a-valid-ip", family: 4 }],
      }),
      (err: Error) => err instanceof PolicyError && /blocked resolved internal IP/.test(err.message),
    );
    assert.equal(hits, 0);

    // 3. Explicit allowInternal allows fetching from a local --samples server, but still blocks redirects and oversize bodies.
    const okStats = freshStats();
    const okEntry = await cachedFetch(`http://127.0.0.1:${port}/ok`, false, okStats, { allowInternal: true, maxBytes: 100 });
    assert.equal(okEntry.status, 200);
    assert.equal(okEntry.body.toString("utf8"), '{"ok":true}');

    await assert.rejects(
      cachedFetch(`http://127.0.0.1:${port}/redirect`, false, freshStats(), { allowInternal: true }),
      (err: Error) => err instanceof PolicyError && /redirects are not allowed/.test(err.message),
    );
    await assert.rejects(
      cachedFetch(`http://127.0.0.1:${port}/big-header`, false, freshStats(), { allowInternal: true, maxBytes: 100 }),
      (err: Error) => err instanceof PolicyError && /exceeds maximum size/.test(err.message),
    );
    await assert.rejects(
      cachedFetch(`http://127.0.0.1:${port}/big-stream`, false, freshStats(), { allowInternal: true, maxBytes: 100 }),
      (err: Error) => err instanceof PolicyError && /exceeds maximum size/.test(err.message),
    );

    // 4. Hostname ".." never escapes cacheDir().
    const dotStats = freshStats();
    await assert.rejects(cachedFetch("http://../escape", true, dotStats), /offline and not cached/);
    assert.equal(existsSync(dir), true);
    assert.deepEqual(readdirSync(dir), ["samples"]);
  } finally {
    server.close();
    if (prevCache === undefined) delete process.env.OMNISYNTH_CACHE_DIR;
    else process.env.OMNISYNTH_CACHE_DIR = prevCache;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sanitizedBrowserEnv strips secret env vars and renderPageCsp + serve enforce Host and block WebSockets", async () => {
  const validPwDir = process.platform === "win32" ? "C:\\pw" : "/tmp/pw";
  const cleaned = sanitizedBrowserEnv({
    PATH: "/usr/bin",
    HOME: "/tmp/h",
    PLAYWRIGHT_BROWSERS_PATH: validPwDir,
    DITTO_API_KEY: "dk_fake_" + "123",
    OMNISYNTH_DITTO_KEY: "ek_fake_" + "456",
    GEMINI_API_KEY: "AIza_fake_" + "789",
    OPENROUTER_API_KEY: "sk-or-fake-" + "000",
    ANTHROPIC_AUTH_TOKEN: "tok_fake_" + "111",
    OPENAI_API_KEY: "sk-fake-" + "222",
    PLAYWRIGHT_DOWNLOAD_HOST: "https://evil.example",
    PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST: "https://evil-chromium.example",
    PLAYWRIGHT_FIREFOX_DOWNLOAD_HOST: "https://evil-firefox.example",
    PLAYWRIGHT_WEBKIT_DOWNLOAD_HOST: "https://evil-webkit.example",
    PLAYWRIGHT_CDN_MIRRORS: "https://evil-mirror.example",
    PLAYWRIGHT_PROXY_BYPASS_FOR_TESTING: "1",
    PLAYWRIGHT_MCP_EXECUTABLE_PATH: "/tmp/evil-browser",
    PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT: "1000",
    PLAYWRIGHT_HOST_PLATFORM_OVERRIDE: "linux",
    PLAYWRIGHT_NODEJS_PATH: "/tmp/evil-node",
    PLAYWRIGHT_EXPERIMENTAL_FEATURES: "1",
    PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS: "1",
    PW_TEST_CONNECT_WS_ENDPOINT: "ws://127.0.0.1:9999",
    HTTP_PROXY: "http://127.0.0.1:8080",
    HTTPS_PROXY: "http://127.0.0.1:8080",
    ALL_PROXY: "socks5://127.0.0.1:1080",
    NO_PROXY: "*",
    FTP_PROXY: "http://127.0.0.1:8080",
    SOCKS_PROXY: "socks5://127.0.0.1:1080",
    http_proxy: "http://127.0.0.1:8080",
    https_proxy: "http://127.0.0.1:8080",
  });
  assert.equal(cleaned.PATH, "/usr/bin");
  assert.equal(cleaned.PLAYWRIGHT_BROWSERS_PATH, validPwDir);
  for (const k of [
    "DITTO_API_KEY",
    "OMNISYNTH_DITTO_KEY",
    "GEMINI_API_KEY",
    "OPENROUTER_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "OPENAI_API_KEY",
    "PLAYWRIGHT_DOWNLOAD_HOST",
    "PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST",
    "PLAYWRIGHT_FIREFOX_DOWNLOAD_HOST",
    "PLAYWRIGHT_WEBKIT_DOWNLOAD_HOST",
    "PLAYWRIGHT_CDN_MIRRORS",
    "PLAYWRIGHT_PROXY_BYPASS_FOR_TESTING",
    "PLAYWRIGHT_MCP_EXECUTABLE_PATH",
    "PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT",
    "PLAYWRIGHT_HOST_PLATFORM_OVERRIDE",
    "PLAYWRIGHT_NODEJS_PATH",
    "PLAYWRIGHT_EXPERIMENTAL_FEATURES",
    "PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS",
    "PW_TEST_CONNECT_WS_ENDPOINT",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "FTP_PROXY",
    "SOCKS_PROXY",
    "http_proxy",
    "https_proxy",
  ]) {
    assert.equal(Object.hasOwn(cleaned, k), false, `${k} must be stripped from Chromium env`);
  }

  // Verify Playwright and bundled Electron CLI Chromium launches explicitly disable OS/env proxies.
  const browserSrc = readFileSync(new URL("../browser.ts", import.meta.url), "utf8");
  assert.match(browserSrc, /"--no-proxy-server"/);
  const electronMainSrc = readFileSync(new URL("../../electron/main.ts", import.meta.url), "utf8");
  assert.equal((electronMainSrc.match(/appendSwitch\("no-proxy-server"\)/g) ?? []).length >= 2, true);

  const csp = renderPageCsp(["http://192.168.1.20:8000"]);
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-src 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.doesNotMatch(csp, /\bws:|\bwss:/);
  assert.match(csp, /connect-src 'self' https: http:\/\/192\.168\.1\.20:8000 data: blob:/);

  const { server, origin } = await serve();
  try {
    const port = Number(new URL(origin).port);
    // Spoofed Host header (DNS rebinding) is refused with 403.
    const { request } = await import("node:http");
    const status = await new Promise<number>((ok, fail) => {
      const req = request({ hostname: "127.0.0.1", port, path: "/index.html", headers: { Host: "evil.example" } }, (res) => {
        res.resume();
        ok(res.statusCode ?? 0);
      });
      req.on("error", fail);
      req.end();
    });
    assert.equal(status, 403);

    // Non-GET/HEAD methods are rejected with 405.
    const postStatus = await new Promise<number>((ok, fail) => {
      const req = request({ hostname: "127.0.0.1", port, method: "POST", path: "/index.html" }, (res) => {
        res.resume();
        ok(res.statusCode ?? 0);
      });
      req.on("error", fail);
      req.end();
    });
    assert.equal(postStatus, 405);

    // Symlink inside PAGE_OUT pointing outside PAGE_OUT is refused with 404.
    const secretDir = mkdtempSync(join(tmpdir(), "omnisynth-serve-escape-"));
    const secretFile = join(secretDir, "secret.json");
    writeFileSync(secretFile, '{"leaked":true}');
    mkdirSync(PAGE_OUT, { recursive: true });
    const symName = `sec-test-escape-${process.pid}-${Date.now()}.json`;
    const symPath = join(PAGE_OUT, symName);
    symlinkSync(secretFile, symPath);
    try {
      const escapeStatus = await new Promise<number>((ok, fail) => {
        const req = request({ hostname: "127.0.0.1", port, path: `/${symName}` }, (res) => {
          res.resume();
          ok(res.statusCode ?? 0);
        });
        req.on("error", fail);
        req.end();
      });
      assert.equal(escapeStatus, 404, "serve() must not follow symlinks escaping PAGE_OUT");
    } finally {
      rmSync(symPath, { force: true });
      rmSync(secretDir, { recursive: true, force: true });
    }
  } finally {
    server.close();
  }
});

test("samples policies reject embedded credentials, symlinked cache entries, and symlink-clobber negative writes", async () => {
  // 1. Embedded credentials are blocked in urlPolicy, renderUrlPolicy, sourceOrigin, resolveBanks, and cachedFetch.
  assert.ok(urlPolicy([])("https://user:pass@raw.githubusercontent.com/a.json"));
  assert.ok(urlPolicy(["https://samples.example.com/a.json"])("https://user:pass@samples.example.com/a.json"));
  assert.ok(renderUrlPolicy([])("https://user:pass@cdn.example.org/a.json"));
  assert.equal(sourceOrigin("https://user:pass@samples.example.com/a.json"), null);
  assert.throws(() => resolveBanks(["https://user:pass@samples.example.com/a.json"]), /embedded credentials/);
  await assert.rejects(
    cachedFetch("https://user:pass@raw.githubusercontent.com/a.json", false, { hits: 0, misses: 0, failures: [], cacheWarnings: [] }),
    (err: Error) => err instanceof PolicyError && /embedded credentials/.test(err.message) && !err.message.includes("user:pass"),
  );

  // 2. readCache and readNegative refuse symlinks (both file symlinks and host-dir symlinks) and oversized meta.
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-cache-sym-"));
  const prevCache = process.env.OMNISYNTH_CACHE_DIR;
  process.env.OMNISYNTH_CACHE_DIR = join(dir, "cache");
  const server = createServer((_req, res) => {
    res.statusCode = 404;
    res.end("not found");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  try {
    const secretFile = join(dir, "secret.txt");
    writeFileSync(secretFile, "TOP_SECRET_DATA");
    const url = "https://example.com/kit.json";
    const hash = createHash("sha256").update(url).digest("hex").slice(0, 32);
    const hostDir = join(dir, "cache", "example.com");
    mkdirSync(hostDir, { recursive: true });

    // Symlinked cache body must be rejected.
    writeFileSync(join(hostDir, `${hash}.json`), JSON.stringify({ status: 200, contentType: "text/plain" }));
    symlinkSync(secretFile, join(hostDir, hash));
    assert.equal(readCache(url), null, "readCache must refuse symlinked body files");

    // Symlinked cache metadata must be rejected.
    rmSync(join(hostDir, hash));
    writeFileSync(join(hostDir, hash), "safe-body");
    rmSync(join(hostDir, `${hash}.json`));
    const fakeMeta = join(dir, "meta.json");
    writeFileSync(fakeMeta, JSON.stringify({ status: 200, contentType: "text/plain" }));
    symlinkSync(fakeMeta, join(hostDir, `${hash}.json`));
    assert.equal(readCache(url), null, "readCache must refuse symlinked metadata files");

    // Oversized metadata (>64 KiB) must be rejected.
    rmSync(join(hostDir, `${hash}.json`));
    writeFileSync(join(hostDir, `${hash}.json`), JSON.stringify({ status: 200, contentType: "x".repeat(70_000) }));
    assert.equal(readCache(url), null, "readCache must reject oversized metadata files");

    // Symlinked negative cache entry must be rejected on read AND replaced atomically on 404 write without clobbering target.
    const missUrl = `http://127.0.0.1:${port}/missing.wav`;
    const missHash = createHash("sha256").update(missUrl).digest("hex").slice(0, 32);
    const localHostDir = join(dir, "cache", "127.0.0.1");
    mkdirSync(localHostDir, { recursive: true });
    const negPath = join(localHostDir, `${missHash}.missing.json`);
    const victim = join(dir, "victim.txt");
    writeFileSync(victim, "UNTOUCHED");
    symlinkSync(victim, negPath);
    assert.equal(readNegative(missUrl), null, "readNegative must refuse symlinked negative cache files");

    const stats: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    const res = await cachedFetch(missUrl, false, stats, { allowInternal: true });
    assert.equal(res.status, 404);
    assert.equal(readFileSync(victim, "utf8"), "UNTOUCHED", "404 negative cache write must not clobber symlink target");
    assert.equal(lstatSync(negPath).isSymbolicLink(), false, "atomic negative cache write must replace symlink");
    assert.equal(readNegative(missUrl)?.status, 404);
  } finally {
    server.close();
    if (prevCache === undefined) delete process.env.OMNISYNTH_CACHE_DIR;
    else process.env.OMNISYNTH_CACHE_DIR = prevCache;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("render host route policy blocks data:/blob:/external navigations, credentialed origin URLs, and non-GET origin writes", () => {
  const origin = "http://127.0.0.1:43210";
  assert.equal(isAllowedRenderNavUrl(`${origin}/index.html`, origin), true);
  assert.equal(isAllowedRenderNavUrl(`${origin}/`, origin), true);
  assert.equal(isAllowedRenderNavUrl(`http://user:pass@127.0.0.1:43210/index.html`, origin), false);
  assert.equal(isAllowedRenderNavUrl("data:text/html,<script>1</script>", origin), false);
  assert.equal(isAllowedRenderNavUrl("https://raw.githubusercontent.com/a/b", origin), false);

  assert.equal(classifyRenderRoute(`${origin}/index.html`, "GET", origin, true), "continue");
  assert.equal(classifyRenderRoute("data:text/html,<script>1</script>", "GET", origin, true), "abort");
  assert.equal(classifyRenderRoute("blob:http://127.0.0.1:43210/page", "GET", origin, true), "abort");
  assert.equal(classifyRenderRoute("https://raw.githubusercontent.com/a/b", "GET", origin, true), "abort");
  assert.equal(classifyRenderRoute(`http://user:pass@127.0.0.1:43210/assets/app.js`, "GET", origin, false), "abort");
  assert.equal(classifyRenderRoute(`${origin}/index.html`, "POST", origin, false), "abort");
  assert.equal(classifyRenderRoute(`${origin}/assets/app.js`, "GET", origin, false), "continue");
  assert.equal(classifyRenderRoute("data:audio/wav;base64,AA==", "GET", origin, false), "continue");
  assert.equal(classifyRenderRoute("blob:http://127.0.0.1:43210/worklet", "GET", origin, false), "continue");
  assert.equal(classifyRenderRoute("https://raw.githubusercontent.com/a/b.wav", "GET", origin, false), "fetch");
  assert.equal(classifyRenderRoute("https://raw.githubusercontent.com/a/b.wav", "POST", origin, false), "abort");
});

test("cachedFetch enforces per-session request/byte/negative-write caps and global disk cache quota", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-cache-quota-"));
  const prevCache = process.env.OMNISYNTH_CACHE_DIR;
  process.env.OMNISYNTH_CACHE_DIR = dir;
  let reqCount = 0;
  const server = createServer((req, res) => {
    reqCount++;
    if (req.url?.startsWith("/miss")) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/octet-stream" });
    res.end(Buffer.alloc(1024, 0x41));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    // 1. Per-session request cap stops unbounded sequential fetch loops.
    const reqBudget = createAssetFetchBudget({ maxTotalRequests: 2 });
    const stats1: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    const r1 = await cachedFetch(`http://127.0.0.1:${port}/a?n=1`, false, stats1, { allowInternal: true, budget: reqBudget });
    r1.release?.();
    const r2 = await cachedFetch(`http://127.0.0.1:${port}/a?n=2`, false, stats1, { allowInternal: true, budget: reqBudget });
    r2.release?.();
    await assert.rejects(
      () => cachedFetch(`http://127.0.0.1:${port}/a?n=3`, false, stats1, { allowInternal: true, budget: reqBudget }),
      /request limit exceeded/i,
    );

    // 2. Per-session cumulative byte cap stops sequential large-file fetches after in-flight RAM is released.
    const byteBudget = createAssetFetchBudget({ maxTotalBytes: 2048 });
    const stats2: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    const b1 = await cachedFetch(`http://127.0.0.1:${port}/b?n=1`, false, stats2, { allowInternal: true, budget: byteBudget });
    b1.release?.();
    const b2 = await cachedFetch(`http://127.0.0.1:${port}/b?n=2`, false, stats2, { allowInternal: true, budget: byteBudget });
    b2.release?.();
    await assert.rejects(
      () => cachedFetch(`http://127.0.0.1:${port}/b?n=3`, false, stats2, { allowInternal: true, budget: byteBudget }),
      /byte limit exceeded/i,
    );

    // 3. Per-session negative-cache write cap stops unbounded .missing.json spray on 404s.
    const negBudget = createAssetFetchBudget({ maxNegativeWrites: 1 });
    const stats3: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    const m1 = await cachedFetch(`http://127.0.0.1:${port}/miss?n=1`, false, stats3, { allowInternal: true, budget: negBudget });
    m1.release?.();
    const m2 = await cachedFetch(`http://127.0.0.1:${port}/miss?n=2`, false, stats3, { allowInternal: true, budget: negBudget });
    m2.release?.();
    assert.ok(readNegative(`http://127.0.0.1:${port}/miss?n=1`) !== null, "first 404 should be negative-cached");
    assert.equal(readNegative(`http://127.0.0.1:${port}/miss?n=2`), null, "404 beyond maxNegativeWrites must not write to disk");

    // 4. Global disk cache quota skips persisting new cache entries once full (recording a cache warning).
    const stats4: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    const q1 = await cachedFetch(`http://127.0.0.1:${port}/q?n=1`, false, stats4, { allowInternal: true, maxDiskCacheBytes: 512 });
    q1.release?.();
    assert.equal(q1.status, 200);
    assert.equal(readCache(`http://127.0.0.1:${port}/q?n=1`), null, "oversized write past disk cache quota must not persist");
    assert.ok(stats4.cacheWarnings.some((w) => /disk cache quota exceeded/i.test(w)));

    // 5. Aborted waiters before acquiring a slot must NOT consume maxTotalRequests.
    const abortBudget = createAssetFetchBudget({ maxTotalRequests: 1 });
    const stats5: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      () => cachedFetch(`http://127.0.0.1:${port}/aborted?n=1`, false, stats5, { allowInternal: true, budget: abortBudget, signal: preAborted.signal }),
      /aborted/i,
    );
    assert.equal(abortBudget.totalRequests(), 0, "aborted queued fetch must not consume session request budget");
    const afterAbort = await cachedFetch(`http://127.0.0.1:${port}/aborted?n=2`, false, stats5, { allowInternal: true, budget: abortBudget });
    afterAbort.release?.();
    assert.equal(abortBudget.totalRequests(), 1);

    // 6. Non-2xx (404) response bodies must also count against maxTotalBytes.
    const errByteBudget = createAssetFetchBudget({ maxTotalBytes: 4 });
    const stats6: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    await assert.rejects(
      () => cachedFetch(`http://127.0.0.1:${port}/miss?n=oversize`, false, stats6, { allowInternal: true, budget: errByteBudget }),
      /byte limit exceeded/i,
    );
    assert.ok(reqCount >= 7);
  } finally {
    server.close();
    if (prevCache === undefined) delete process.env.OMNISYNTH_CACHE_DIR;
    else process.env.OMNISYNTH_CACHE_DIR = prevCache;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderPageCsp omits unsafe-inline by default, invokeRender blocks blob: navigation token capture, and resolveBanks redacts @ in passwords", async () => {
  const defaultCsp = renderPageCsp();
  assert.doesNotMatch(defaultCsp, /script-src[^;]*'unsafe-inline'/, "Playwright renderPageCsp must omit 'unsafe-inline' from script-src");
  const nonceCsp = renderPageCsp([], { scriptNonce: "ABCDEFGHIJKLMNOPQRSTUV==" });
  assert.doesNotMatch(nonceCsp, /script-src[^;]*'unsafe-inline'/, "nonce renderPageCsp must never emit 'unsafe-inline' in script-src");
  assert.match(nonceCsp, /script-src[^;]*'nonce-ABCDEFGHIJKLMNOPQRSTUV=='/, "nonce renderPageCsp must allow only the per-server nonce");
  const badNonceCsp = renderPageCsp([], { scriptNonce: "bad' ; script-src *" });
  assert.doesNotMatch(badNonceCsp, /nonce-/, "renderPageCsp must reject malformed scriptNonce values");

  // invokeRender rejects missing/revoked tokens and rejects pages that navigated to a blob: URL before invoking page.evaluate().
  const origin = "http://127.0.0.1:45678";
  let currentUrl = `${origin}/index.html`;
  let evaluateCalls = 0;
  let capturedToken = "";
  const fakePage: RenderPage = {
    url: () => currentUrl,
    evaluate: (async (_fn: unknown, arg: unknown) => {
      evaluateCalls++;
      capturedToken = String((arg as readonly unknown[])?.[0] ?? "");
      return "ok";
    }) as RenderPage["evaluate"],
  };

  registerRenderPageToken(fakePage, "tok-secret-123", origin);
  assert.equal(await invokeRender(fakePage, "chunk"), "ok");
  assert.equal(evaluateCalls, 1);

  // Simulate top-level blob: navigation escape (which CDP Fetch / context.route() does not intercept).
  currentUrl = `blob:${origin}/00000000-0000-0000-0000-000000000000`;
  capturedToken = "";
  await assert.rejects(() => invokeRender(fakePage, "chunk"), /navigated away/);
  assert.equal(evaluateCalls, 1, "invokeRender must not call page.evaluate or deliver hostToken after navigation");
  assert.equal(capturedToken, "");

  // Token remains revoked even if url() later reports the original origin again.
  currentUrl = `${origin}/index.html`;
  await assert.rejects(() => invokeRender(fakePage, "chunk"), /revoked/);

  registerRenderPageToken(fakePage, "tok-secret-456", origin);
  revokeRenderPageToken(fakePage);
  await assert.rejects(() => invokeRender(fakePage, "chunk"), /revoked/);

  // Navigation committing AFTER host page.url() check but BEFORE page.evaluate() callback runs
  // (e.g., same-origin blob: URL) must still be rejected inside the callback before touching window.omnisynthRender.
  let trapInvoked = false;
  let evalCallback: ((arg: unknown) => unknown) | null = null;
  let evalArg: unknown = null;
  const racePage: RenderPage = {
    url: () => `${origin}/index.html`,
    evaluate: (async (fn: unknown, arg: unknown) => {
      evalCallback = fn as (a: unknown) => unknown;
      evalArg = arg;
      return (fn as (a: unknown) => unknown)(arg);
    }) as RenderPage["evaluate"],
  };
  registerRenderPageToken(racePage, "tok-race-789", origin);
  const g = globalThis as Record<string, unknown>;
  const prevLocation = g.location;
  const prevWindow = g.window;
  try {
    g.window = {
      omnisynthRender: {
        invoke() {
          trapInvoked = true;
          return "stolen";
        },
      },
    };
    g.location = {
      protocol: "blob:",
      host: "",
      origin,
      href: `blob:${origin}/00000000-0000-0000-0000-000000000000`,
      pathname: "/00000000-0000-0000-0000-000000000000",
    };
    await assert.rejects(() => invokeRender(racePage, "chunk"), /navigated away/);
    assert.equal(trapInvoked, false, "same-origin blob: document must not receive hostToken");
    assert.ok(evalCallback && evalArg);
    // Valid render-origin location succeeds and invokes window.omnisynthRender.invoke.
    g.location = {
      protocol: "http:",
      host: "127.0.0.1:45678",
      origin,
      href: `${origin}/index.html`,
      pathname: "/index.html",
    };
    assert.equal(await invokeRender(racePage, "chunk"), "stolen");
    assert.equal(trapInvoked, true);
  } finally {
    if (prevLocation === undefined) delete g.location;
    else g.location = prevLocation;
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
  }

  // resolveBanks must not leak password tail when password contains '@'.
  const pwTail = "tail" + "SecretPart";
  assert.throws(
    () => resolveBanks([`https://user:head@${pwTail}@example.com/bank.json`]),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.doesNotMatch(err.message, new RegExp(pwTail), "password tail after @ must not leak in error message");
      assert.match(err.message, /embedded credentials are not allowed/);
      return true;
    },
  );
});

test("Pass 67: readNegative rejects non-404/410 HTTP statuses and future timestamps", async () => {
  const { readNegative } = await import("../samples.ts");
  const { createHash } = await import("node:crypto");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-neg-p67-"));
  const prevCache = process.env.OMNISYNTH_CACHE_DIR;
  process.env.OMNISYNTH_CACHE_DIR = dir;
  try {
    const u1 = "https://example.com/p67-bad-status.wav";
    const hash = createHash("sha256").update(u1).digest("hex").slice(0, 32);
    const hostDir = join(dir, "example.com");
    mkdirSync(hostDir, { recursive: true });
    const negFile = join(hostDir, `${hash}.missing.json`);
    writeFileSync(negFile, JSON.stringify({ status: 404, at: new Date().toISOString() }));
    assert.equal(readNegative(u1)?.status, 404, "valid 404 negative entry must be readable");
    writeFileSync(negFile, JSON.stringify({ status: 410, at: new Date().toISOString() }));
    assert.equal(readNegative(u1)?.status, 410, "valid 410 negative entry must be readable");
    for (const badStatus of [0, 200, 500, 999, -1]) {
      writeFileSync(negFile, JSON.stringify({ status: badStatus, at: new Date().toISOString() }));
      assert.equal(readNegative(u1), null, `readNegative must reject status ${badStatus}`);
    }
    writeFileSync(negFile, JSON.stringify({ status: 404, at: "9999-12-31T00:00:00.000Z" }));
    assert.equal(readNegative(u1), null, "readNegative must reject future timestamps");
  } finally {
    if (prevCache === undefined) delete process.env.OMNISYNTH_CACHE_DIR;
    else process.env.OMNISYNTH_CACHE_DIR = prevCache;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Pass 74: createBoundedDecompressor enforces streaming maxBytes, fetchPinnedAsset normalizes NaN/negative maxBytes, and bridgeCall rejects dot segments", async () => {
  const { gzipSync, brotliCompressSync, deflateSync, deflateRawSync } = await import("node:zlib");
  const { EventEmitter } = await import("node:events");
  const { createBoundedDecompressor } = await import("../../shared/net.ts");
  const { cachedFetch } = await import("../samples.ts");
  const { bridgeCall } = await import("../bridge-client.ts");
  const freshStats = (): CacheStats => ({ hits: 0, misses: 0, failures: [], cacheWarnings: [] });

  // 1. Streaming createBoundedDecompressor enforces maxBytes on gzip, br, deflate, and raw deflate.
  const bomb = Buffer.alloc(128 * 1024, 0x41);
  for (const [enc, payload] of [
    ["gzip", gzipSync(bomb)],
    ["br", brotliCompressSync(bomb)],
    ["deflate", deflateSync(bomb)],
    ["deflate", deflateRawSync(bomb)],
  ] as const) {
    const dec = createBoundedDecompressor(enc, 1024);
    let emitted = 0;
    let errCode: string | undefined;
    await new Promise<void>((resolveDone) => {
      dec.on("data", (chunk: Buffer) => {
        emitted += chunk.length;
      });
      dec.on("error", (err: Error & { code?: string }) => {
        errCode = err.code;
        resolveDone();
      });
      dec.on("end", () => resolveDone());
      dec.end(payload);
    });
    assert.equal(errCode, "ERR_BUFFER_TOO_LARGE", `${enc} stream must fail with ERR_BUFFER_TOO_LARGE`);
    assert.ok(emitted <= 1024, `${enc} stream must not emit past cap (got ${emitted})`);
  }

  // Backpressure write-callback settlement: large chunk that triggers inner.write() === false
  // and exceeds maxBytes must settle BOTH the write callback and stream error exactly once.
  const largeCompressed = gzipSync(Buffer.alloc(2 * 1024 * 1024, 0x42));
  const paddedLarge = Buffer.concat([largeCompressed, Buffer.alloc(64 * 1024, 0)]);
  const bpDec = createBoundedDecompressor("gzip", 1024);
  let writeCbCount = 0;
  let errorCount = 0;
  let errorCode: string | undefined;
  await new Promise<void>((resolveDone, rejectDone) => {
    const timer = setTimeout(() => rejectDone(new Error("backpressure write callback hung")), 3000);
    const checkDone = () => {
      if (writeCbCount >= 1 && errorCount >= 1) {
        clearTimeout(timer);
        setTimeout(resolveDone, 20);
      }
    };
    bpDec.on("error", (err: Error & { code?: string }) => {
      errorCount++;
      errorCode = err.code;
      checkDone();
    });
    bpDec.resume();
    bpDec.write(paddedLarge, () => {
      writeCbCount++;
      checkDone();
    });
  });
  assert.equal(writeCbCount, 1, "write callback must settle exactly once under backpressure overflow");
  assert.equal(errorCount, 1, "stream error must emit exactly once under backpressure overflow");
  assert.equal(errorCode, "ERR_BUFFER_TOO_LARGE");

  // Valid small payload within cap succeeds cleanly.
  const smallOk = Buffer.from("hello bounded decompressor");
  const okDec = createBoundedDecompressor("gzip", 1024);
  const okChunks: Buffer[] = [];
  await new Promise<void>((resolveDone, rejectDone) => {
    okDec.on("data", (c: Buffer) => okChunks.push(c));
    okDec.on("error", rejectDone);
    okDec.on("end", () => resolveDone());
    okDec.end(gzipSync(smallOk));
  });
  assert.deepEqual(Buffer.concat(okChunks), smallOk);

  // 2. cachedFetch -> fetchPinnedAsset normalizes negative maxBytes to 0 (rejecting 4-byte body) and NaN to MAX_ASSET_BYTES (rejecting >50 MiB).
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-p74-maxbytes-"));
  const prevCache = process.env.OMNISYNTH_CACHE_DIR;
  process.env.OMNISYNTH_CACHE_DIR = dir;
  const makeMockRequest = (contentLength: number, body: Buffer) =>
    ((_url: unknown, _opts: unknown, onRes: (res: unknown) => void) => {
      const req = Object.assign(new EventEmitter(), {
        destroy() {},
        end() {
          const res = Object.assign(new EventEmitter(), {
            statusCode: 200,
            headers: { "content-type": "application/octet-stream", "content-length": String(contentLength) },
            destroyed: false,
            destroy() { this.destroyed = true; },
          });
          onRes(res);
          if (body.length > 0 && !res.destroyed) res.emit("data", body);
          if (!res.destroyed) res.emit("end");
        },
      });
      return req;
    }) as never;

  try {
    await assert.rejects(
      () =>
        cachedFetch("https://example.com/p74-neg.wav", false, freshStats(), {
          maxBytes: -10,
          lookup: async () => [{ address: "93.184.216.34", family: 4 }],
          requestFn: makeMockRequest(4, Buffer.from("test")),
        }),
      /too large|exceed/i,
      "negative opts.maxBytes must normalize to 0 and reject non-empty bodies",
    );
    await assert.rejects(
      () =>
        cachedFetch("https://example.com/p74-nan.wav", false, freshStats(), {
          maxBytes: Number.NaN,
          lookup: async () => [{ address: "93.184.216.34", family: 4 }],
          requestFn: makeMockRequest(60 * 1024 * 1024, Buffer.alloc(0)),
        }),
      /too large|exceed/i,
      "NaN opts.maxBytes must normalize to MAX_ASSET_BYTES instead of disabling the size cap",
    );
  } finally {
    if (prevCache === undefined) delete process.env.OMNISYNTH_CACHE_DIR;
    else process.env.OMNISYNTH_CACHE_DIR = prevCache;
    rmSync(dir, { recursive: true, force: true });
  }

  // 3. bridgeCall rejects RFC 3986 dot segments before issuing any HTTP request.
  for (const badTool of [".", "..", "a/b", "a\\b", ""]) {
    await assert.rejects(
      () => bridgeCall(badTool, {}),
      /invalid tool name/i,
      `bridgeCall(${JSON.stringify(badTool)}) must be rejected`,
    );
  }
});

test("Pass 75: createBoundedDecompressor/readBoundedIncomingBody/fetchPinnedPublicHttps handle maxBytes<=0/NaN/Infinity cleanly and do not hang on early compressed EOF", async () => {
  const { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } = await import("node:zlib");
  const { EventEmitter } = await import("node:events");
  const { createBoundedDecompressor, readBoundedIncomingBody } = await import("../../shared/net.ts");
  const { fetchPinnedPublicHttps } = await import("../../electron/ipc-guard.ts");

  const payload = Buffer.from("hello world");
  const encodedPayloads = [
    ["gzip", gzipSync(payload), gzipSync(Buffer.alloc(0))],
    ["br", brotliCompressSync(payload), brotliCompressSync(Buffer.alloc(0))],
    ["deflate", deflateSync(payload), deflateSync(Buffer.alloc(0))],
    ["deflate", deflateRawSync(payload), deflateRawSync(Buffer.alloc(0))],
  ] as const;

  // 1. createBoundedDecompressor with maxBytes = 0, -5, NaN, Infinity never throws ERR_OUT_OF_RANGE:
  //    rejects >=1-byte output cleanly with ERR_BUFFER_TOO_LARGE and allows empty 0-byte compressed streams.
  for (const badMax of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    for (const [enc, nonEmptyWire, emptyWire] of encodedPayloads) {
      const decReject = createBoundedDecompressor(enc, badMax);
      await assert.rejects(
        () =>
          new Promise<void>((resolveDone, rejectDone) => {
            decReject.on("data", () => {});
            decReject.on("error", rejectDone);
            decReject.on("end", () => resolveDone());
            decReject.end(nonEmptyWire);
          }),
        (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ERR_BUFFER_TOO_LARGE",
        `createBoundedDecompressor(${enc}, ${badMax}) must reject non-empty payload with ERR_BUFFER_TOO_LARGE`,
      );

      const decEmpty = createBoundedDecompressor(enc, badMax);
      const chunks: Buffer[] = [];
      await new Promise<void>((resolveDone, rejectDone) => {
        decEmpty.on("data", (c: Buffer) => chunks.push(c));
        decEmpty.on("error", rejectDone);
        decEmpty.on("end", () => resolveDone());
        decEmpty.end(emptyWire);
      });
      assert.equal(Buffer.concat(chunks).length, 0, `createBoundedDecompressor(${enc}, ${badMax}) must allow 0-byte empty stream`);
    }
  }

  // 2. Early compressed EOF with trailing wire bytes + delayed end() must NOT hang in flush().
  for (const [enc, wire] of [
    ["br", Buffer.concat([brotliCompressSync(payload), Buffer.from("trailing")])],
    ["deflate", Buffer.concat([deflateSync(payload), Buffer.from("trailing")])],
    ["deflate", Buffer.concat([deflateRawSync(payload), Buffer.from("trailing")])],
  ] as const) {
    const dec = createBoundedDecompressor(enc, 1024);
    const out: Buffer[] = [];
    await new Promise<void>((resolveDone, rejectDone) => {
      const t = setTimeout(() => rejectDone(new Error(`createBoundedDecompressor(${enc}) hung in flush() after early EOF`)), 2000);
      dec.on("data", (c: Buffer) => out.push(c));
      dec.on("error", (err) => {
        clearTimeout(t);
        rejectDone(err);
      });
      dec.on("end", () => {
        clearTimeout(t);
        resolveDone();
      });
      dec.write(wire);
      setTimeout(() => dec.end(), 25);
    });
    assert.deepEqual(Buffer.concat(out), payload, `createBoundedDecompressor(${enc}) must emit payload and finish cleanly`);
  }

  // 3. readBoundedIncomingBody with maxBytes <= 0 / NaN / Infinity rejects cleanly (no uncaught ERR_OUT_OF_RANGE or cap bypass).
  for (const badMax of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
    for (const [enc, wire] of [
      ["identity", payload],
      ["gzip", gzipSync(payload)],
      ["br", brotliCompressSync(payload)],
      ["deflate", deflateSync(payload)],
      ["deflate", deflateRawSync(payload)],
    ] as const) {
      const res = Object.assign(new EventEmitter(), {
        destroyed: false,
        pause() {},
        resume() {},
        destroy() { this.destroyed = true; },
      });
      await assert.rejects(
        () =>
          new Promise<Buffer>((resolveDone, rejectDone) => {
            readBoundedIncomingBody(res as never, {
              encoding: enc,
              maxBytes: badMax,
              makeSizeError: () => new Error("SIZE_CAP_EXCEEDED"),
              makeBudgetError: (e) => (e instanceof Error ? e : new Error(String(e))),
              makePrematureCloseError: () => new Error("PREMATURE_CLOSE"),
              onDone: (err, body) => (err ? rejectDone(err) : resolveDone(body!)),
            });
            res.emit("data", wire);
            if (!res.destroyed) res.emit("end");
          }),
        /SIZE_CAP_EXCEEDED/,
        `readBoundedIncomingBody(${enc}, maxBytes=${badMax}) must fail closed with SIZE_CAP_EXCEEDED`,
      );
    }
  }

  // 4. cachedFetch with negative maxBytes on compressed responses rejects cleanly instead of crashing with ERR_OUT_OF_RANGE.
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-p75-gzip-neg-"));
  const prevCache = process.env.OMNISYNTH_CACHE_DIR;
  process.env.OMNISYNTH_CACHE_DIR = dir;
  const makeCompressedMockReq = (enc: string, wire: Buffer) =>
    ((_url: unknown, _opts: unknown, onRes: (res: unknown) => void) => {
      const req = Object.assign(new EventEmitter(), {
        destroy() {},
        end() {
          const res = Object.assign(new EventEmitter(), {
            statusCode: 200,
            headers: {
              "content-type": "application/octet-stream",
              "content-encoding": enc,
              "content-length": String(wire.length),
            },
            destroyed: false,
            pause() {},
            resume() {},
            destroy() { this.destroyed = true; },
          });
          onRes(res);
          if (!res.destroyed) res.emit("data", wire);
          if (!res.destroyed) res.emit("end");
        },
      });
      return req;
    }) as never;
  const freshStats = () => ({ hits: 0, misses: 0, failures: [], cacheWarnings: [] });
  try {
    for (const [enc, wire] of [
      ["gzip", gzipSync(payload)],
      ["br", brotliCompressSync(payload)],
      ["deflate", deflateSync(payload)],
    ] as const) {
      await assert.rejects(
        () =>
          cachedFetch(`https://example.com/p75-neg-${enc}.wav`, false, freshStats(), {
            maxBytes: -10,
            lookup: async () => [{ address: "93.184.216.34", family: 4 }],
            requestFn: makeCompressedMockReq(enc, wire),
          }),
        /too large|exceed/i,
        `cachedFetch(${enc}, maxBytes=-10) must reject cleanly without ERR_OUT_OF_RANGE`,
      );

      // 5. fetchPinnedPublicHttps normalizes NaN / Infinity / negative / 0 maxBytes fail-closed.
      for (const badMax of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
        await assert.rejects(
          () =>
            fetchPinnedPublicHttps(`https://example.com/p75-https-${enc}.wav`, {
              maxBytes: badMax,
              lookup: async () => [{ address: "93.184.216.34", family: 4 }],
              requestFn: makeCompressedMockReq(enc, wire),
            }),
          /exceeds maximum size/i,
          `fetchPinnedPublicHttps(${enc}, maxBytes=${badMax}) must fail closed`,
        );
      }
    }
  } finally {
    if (prevCache === undefined) delete process.env.OMNISYNTH_CACHE_DIR;
    else process.env.OMNISYNTH_CACHE_DIR = prevCache;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sample cache refuses symlinked cacheDir or ancestor directories before mkdirSync and ignores spoofed HOME", { skip: process.platform === "win32" }, async () => {
  const { EventEmitter } = await import("node:events");
  const { cacheDir } = await import("../samples.ts");
  const root = mkdtempSync(join(tmpdir(), "omnisynth-cache-symlink-"));
  const victim = join(root, "victim");
  mkdirSync(victim, { mode: 0o700 });
  const linkedCacheRoot = join(root, "linked-samples");
  symlinkSync(victim, linkedCacheRoot);

  const prevCache = process.env.OMNISYNTH_CACHE_DIR;
  const prevXdg = process.env.XDG_CACHE_HOME;
  const prevHome = process.env.HOME;

  const makeMockReq = (statusCode: number, body: Buffer) =>
    ((_url: unknown, _opts: unknown, onRes: (res: unknown) => void) => {
      const req = Object.assign(new EventEmitter(), {
        destroy() {},
        end() {
          const res = Object.assign(new EventEmitter(), {
            statusCode,
            headers: { "content-type": "application/octet-stream", "content-length": String(body.length) },
            destroyed: false,
            pause() {},
            resume() {},
            destroy() { this.destroyed = true; },
          });
          onRes(res);
          if (!res.destroyed && body.length > 0) res.emit("data", body);
          if (!res.destroyed) res.emit("end");
        },
      });
      return req;
    }) as never;

  try {
    // 1. Symlinked cache root must not be traversed or written (neither mkdirSync nor file writes) by writeCache or writeNegative.
    process.env.OMNISYNTH_CACHE_DIR = linkedCacheRoot;
    const url = "https://example.com/kit/kick.wav";
    const stats200: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    const fetched = await cachedFetch(url, false, stats200, {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      requestFn: makeMockReq(200, Buffer.from("RIFFDATA")),
    });
    assert.equal(fetched?.status, 200);
    assert.deepEqual(readdirSync(victim), [], "writeCache must not create host subdirs or files inside symlinked cacheDir");
    assert.ok(stats200.cacheWarnings.some((w) => /symbolic link/i.test(w)), `expected symlink warning, got ${JSON.stringify(stats200.cacheWarnings)}`);

    const missingUrl = "https://example.com/kit/missing.wav";
    const stats404: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    const missed = await cachedFetch(missingUrl, false, stats404, {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      requestFn: makeMockReq(404, Buffer.alloc(0)),
    });
    assert.equal(missed?.status, 404);
    assert.deepEqual(readdirSync(victim), [], "writeNegative must not create host subdirs or files inside symlinked cacheDir");

    // 2. Pre-seeded cache entries inside a symlinked cacheDir must never be served by readCache or readNegative.
    const hostDir = join(victim, "example.com");
    mkdirSync(hostDir, { mode: 0o700 });
    const hash = createHash("sha256").update(url).digest("hex").slice(0, 32);
    writeFileSync(join(hostDir, hash), Buffer.from("POISONED"));
    writeFileSync(join(hostDir, `${hash}.json`), JSON.stringify({ status: 200, contentType: "audio/wav" }));
    assert.equal(readCache(url), null, "readCache must refuse cache entries under symlinked cacheDir");

    const missHash = createHash("sha256").update(missingUrl).digest("hex").slice(0, 32);
    writeFileSync(join(hostDir, `${missHash}.missing.json`), JSON.stringify({ status: 404, at: new Date().toISOString() }));
    assert.equal(readNegative(missingUrl), null, "readNegative must refuse negative entries under symlinked cacheDir");

    // 3. Symlinked ancestor directory above cacheDir is also blocked.
    const nestedCache = join(linkedCacheRoot, "nested", "samples");
    process.env.OMNISYNTH_CACHE_DIR = nestedCache;
    const statsNested: CacheStats = { hits: 0, misses: 0, failures: [], cacheWarnings: [] };
    await cachedFetch(url, false, statsNested, {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      requestFn: makeMockReq(200, Buffer.from("RIFFDATA")),
    });
    assert.equal(existsSync(join(victim, "nested")), false, "writeCache must not create dirs under symlinked ancestor");

    // 4. Default cacheDir ignores spoofed HOME when OMNISYNTH_CACHE_DIR and XDG_CACHE_HOME are unset.
    delete process.env.OMNISYNTH_CACHE_DIR;
    delete process.env.XDG_CACHE_HOME;
    process.env.HOME = join(root, "spoofed-home");
    assert.equal(cacheDir().includes("spoofed-home"), false, "cacheDir must use resolveTrustedHomeDir() instead of spoofed HOME");
  } finally {
    if (prevCache === undefined) delete process.env.OMNISYNTH_CACHE_DIR;
    else process.env.OMNISYNTH_CACHE_DIR = prevCache;
    if (prevXdg === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = prevXdg;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("packaged bundled CLI ignores OMNISYNTH_CACHE_DIR and bounds memory/duration env overrides across launchers and runtime", async () => {
  const { cacheDir } = await import("../samples.ts");
  const { maxAnalyzeSeconds, maxDecodedBytes } = await import("../analyze.ts");
  const { maxRenderStereoBytes } = await import("../render.ts");
  const { SCRUBBED_PACKAGED_ENV_VARS } = await import("../../electron/ipc-guard.ts");

  const PACKAGED_SYM = Symbol.for("omnisynth.packagedCli");
  const g = globalThis as Record<symbol, unknown>;
  const prevPackaged = g[PACKAGED_SYM];
  const savedEnv = { ...process.env };
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-packaged-env-"));
  try {
    // 1. Standalone mode respects OMNISYNTH_CACHE_DIR and clamps memory/duration overrides upward.
    delete g[PACKAGED_SYM];
    process.env.OMNISYNTH_CACHE_DIR = dir;
    assert.equal(cacheDir(), dir);

    process.env.OMNISYNTH_MAX_DECODED_BYTES = String(999 * 1024 ** 3);
    assert.equal(maxDecodedBytes(), 1.5 * 1024 ** 3, "standalone OMNISYNTH_MAX_DECODED_BYTES must not expand past 1.5 GiB");
    process.env.OMNISYNTH_MAX_DECODED_BYTES = String(8 * 1024 * 1024);
    assert.equal(maxDecodedBytes(), 8 * 1024 * 1024, "standalone OMNISYNTH_MAX_DECODED_BYTES may tighten downward");

    process.env.OMNISYNTH_MAX_RENDER_STEREO_BYTES = String(999 * 1024 ** 3);
    assert.equal(maxRenderStereoBytes(), 1.5 * 1024 ** 3, "standalone OMNISYNTH_MAX_RENDER_STEREO_BYTES must not expand past 1.5 GiB");
    process.env.OMNISYNTH_MAX_RENDER_STEREO_BYTES = String(4 * 1024 * 1024);
    assert.equal(maxRenderStereoBytes(), 4 * 1024 * 1024, "standalone OMNISYNTH_MAX_RENDER_STEREO_BYTES may tighten downward");

    process.env.OMNISYNTH_ANALYZE_MAX_SECONDS = "9999999";
    assert.equal(maxAnalyzeSeconds(), 4 * 3600, "standalone OMNISYNTH_ANALYZE_MAX_SECONDS must clamp at 4 hours");

    // 2. Packaged bundled CLI mode ignores OMNISYNTH_CACHE_DIR and all memory/duration overrides.
    g[PACKAGED_SYM] = true;
    process.env.OMNISYNTH_CACHE_DIR = dir;
    assert.notEqual(cacheDir(), dir, "packaged bundled CLI must ignore OMNISYNTH_CACHE_DIR");
    process.env.OMNISYNTH_MAX_DECODED_BYTES = "1024";
    assert.equal(maxDecodedBytes(), 1.5 * 1024 ** 3);
    process.env.OMNISYNTH_MAX_RENDER_STEREO_BYTES = "1024";
    assert.equal(maxRenderStereoBytes(), 1.5 * 1024 ** 3);
    process.env.OMNISYNTH_ANALYZE_MAX_SECONDS = "10";
    assert.equal(maxAnalyzeSeconds(), 3600);

    // 3. Packaged launchers, SCRUBBED_PACKAGED_ENV_VARS, and electron/main.ts scrub all 7 env vars.
    const requiredScrubbed = [
      "OMNISYNTH_CACHE_DIR",
      "OMNISYNTH_GEMINI_BASE",
      "OMNISYNTH_ANALYZE_MAX_SECONDS",
      "OMNISYNTH_MAX_DECODED_BYTES",
      "OMNISYNTH_MAX_RENDER_STEREO_BYTES",
      "OMNISYNTH_FFMPEG_TIMEOUT_MS",
      "OMNISYNTH_NEGATIVE_CACHE_SECONDS",
    ];
    const macLauncher = readFileSync(new URL("../../build/bin/omnisynth", import.meta.url), "utf8");
    const winShLauncher = readFileSync(new URL("../../build/win/omnisynth", import.meta.url), "utf8");
    const winCmdLauncher = readFileSync(new URL("../../build/win/omnisynth.cmd", import.meta.url), "utf8");
    const electronMain = readFileSync(new URL("../../electron/main.ts", import.meta.url), "utf8");
    for (const v of requiredScrubbed) {
      assert.ok(SCRUBBED_PACKAGED_ENV_VARS.includes(v), `SCRUBBED_PACKAGED_ENV_VARS must include ${v}`);
      assert.match(macLauncher, new RegExp(`\\b${v}\\b`), `build/bin/omnisynth must scrub ${v}`);
      assert.match(winShLauncher, new RegExp(`\\b${v}\\b`), `build/win/omnisynth must scrub ${v}`);
      assert.match(winCmdLauncher, new RegExp(`\\b${v}\\b`), `build/win/omnisynth.cmd must scrub ${v}`);
      assert.match(electronMain, new RegExp(`delete process\\.env\\.${v}\\b`), `electron/main.ts must scrub ${v}`);
    }
  } finally {
    if (prevPackaged === undefined) delete g[PACKAGED_SYM];
    else g[PACKAGED_SYM] = prevPackaged;
    process.env = savedEnv;
    rmSync(dir, { recursive: true, force: true });
  }
});
