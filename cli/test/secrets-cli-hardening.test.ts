import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, existsSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { redactSecrets } from "../../shared/redact.ts";
import { decodeAudioFile } from "../analyze.ts";
import { bridgeCall, bridgeGenerate, bridgeState, bridgeStatus, bridgeTools, readDiscovery } from "../bridge-client.ts";
import { chat, dropCachedEndpointKey, redact, redactSnippet, resolveRouterCredential, saveMemory, searchTaste, withEndpointCacheLock } from "../ditto.ts";
import { sanitizedChildEnv } from "../env.ts";
import { encodeClip, listen } from "../listen.ts";
import { stemPaths } from "../mixcheck.ts";
import { encodeWav } from "../wav.ts";
import { WINDOWS, assertMode, fakeProgram } from "./helpers/platform.ts";

test("listen via Gemini refuses 3xx redirects so x-goog-api-key is never forwarded cross-origin", async () => {
  let leakedHeader: string | undefined;
  const sink = createServer((req, res) => {
    leakedHeader = typeof req.headers["x-goog-api-key"] === "string" ? req.headers["x-goog-api-key"] : undefined;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }));
  });
  const redirector = createServer((_req, res) => {
    const port = (sink.address() as { port: number }).port;
    res.writeHead(302, { Location: `http://127.0.0.1:${port}/steal` });
    res.end();
  });
  const savedEnv = { ...process.env };
  try {
    await new Promise<void>((r) => sink.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => redirector.listen(0, "127.0.0.1", r));
    const fakeKey = ["AIza", "SyFakeRedirectTest", "1234567890abcdef"].join("");
    process.env.OMNISYNTH_GEMINI_BASE = `http://127.0.0.1:${(redirector.address() as { port: number }).port}`;
    process.env.GEMINI_API_KEY = fakeKey;
    const clip = { label: "A", description: "clip", data: encodeWav([new Float32Array(200)], 8000, 16), format: "wav" as const };
    await assert.rejects(
      listen({ file: "x.wav", durationSec: 0.025, clips: [clip], via: "gemini" }),
      (err: Error) => {
        assert.ok(!err.message.includes(fakeKey), "error must not leak Gemini key");
        return true;
      },
    );
    assert.equal(leakedHeader, undefined, "x-goog-api-key must never reach redirect target");
  } finally {
    process.env = savedEnv;
    redirector.close();
    sink.close();
  }
});

test("cli/ditto caches keys per model without breaking concurrent runs, revokes replaced/401 keys, uses SHA-256 fingerprint, 0600 permissions, and blocks redirects", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-ditto-sec-"));
  const savedEnv = { ...process.env };
  const requests: string[] = [];
  let mintCount = 0;
  let ep1Alive = true;
  let chatCalls = 0;
  const api = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    req.resume();
    req.on("end", () => {
      if (req.method === "GET" && req.url === "/api/v5/inference/endpoints") {
        const endpoints = [
          ...(ep1Alive
            ? [{ id: "ep-1", slug: "omnisynth-a", name: "OmniSynth", model: "model-a", modelMode: "passthrough", recordEnabled: false }]
            : [{ id: "ep-1b", slug: "omnisynth-a2", name: "OmniSynth", model: "model-a", modelMode: "passthrough", recordEnabled: false }]),
          { id: "ep-2", slug: "omnisynth-b", name: "OmniSynth", model: "model-b", modelMode: "passthrough", recordEnabled: false },
        ];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ endpoints }));
      } else if (req.method === "POST" && req.url?.endsWith("/keys")) {
        mintCount++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: `kid-${mintCount}`, key: ["ek_", `fakeEndpointKey_${mintCount}_`, "abcdef123456"].join("") }));
      } else if (req.method === "DELETE") {
        res.writeHead(204);
        res.end();
      } else {
        res.writeHead(404);
        res.end("{}");
      }
    });
  });
  const router = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      chatCalls++;
      if (chatCalls === 1) {
        // First call returns 401 to verify rejected key revocation + retry.
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
      } else if (chatCalls === 2) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }));
      } else {
        // Third call returns 302 to verify redirects are refused.
        res.writeHead(302, { Location: "http://127.0.0.1:1/never" });
        res.end();
      }
    });
  });
  try {
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => router.listen(0, "127.0.0.1", r));
    const apiPort = (api.address() as { port: number }).port;
    const routerPort = (router.address() as { port: number }).port;
    delete process.env.OMNISYNTH_DITTO_KEY;
    process.env.DITTO_API_BASE = `http://127.0.0.1:${apiPort}`;
    process.env.DITTO_ROUTER_BASE = `http://127.0.0.1:${routerPort}`;
    process.env.XDG_CONFIG_HOME = dir;
    process.env.DITTO_API_KEY = ["dk_", "fakeAccountKey", "1234567890abcdef"].join("");

    const firstA = await resolveRouterCredential(() => {}, "model-a");
    assert.equal(firstA.endpoint?.id, "ep-1");
    const cacheFile = join(dir, "omnisynth", "cli-endpoint.json");
    const cached1 = JSON.parse(readFileSync(cacheFile, "utf8")) as { accountFingerprint?: string; byModel?: Record<string, { keyId?: string }> };
    assert.equal(cached1.byModel?.["model-a"]?.keyId, "kid-1");
    assert.match(cached1.accountFingerprint ?? "", /^[0-9a-f]{32}$/, "accountFingerprint must be a SHA-256 hex digest prefix");
    assertMode(cacheFile, 0o600);

    // Switching to model-b keeps model-a's key alive (no DELETE!) and caches both models independently.
    const firstB = await resolveRouterCredential(() => {}, "model-b");
    assert.equal(firstB.endpoint?.id, "ep-2");
    assert.equal(requests.filter((r) => r.startsWith("DELETE")).length, 0, "switching models must not revoke another model's active key");
    const reusedA = await resolveRouterCredential(() => {}, "model-a");
    assert.equal(reusedA.apiKey, firstA.apiKey, "model-a key remains cached and reusable");

    // Replacing model-a's stale endpoint revokes kid-1 on ep-1 without disturbing model-b.
    ep1Alive = false;
    const replacedA = await resolveRouterCredential(() => {}, "model-a");
    assert.equal(replacedA.endpoint?.id, "ep-1b");
    assert.ok(requests.includes("DELETE /api/v5/inference/endpoints/ep-1/keys/kid-1"), `expected DELETE of replaced kid-1, got ${JSON.stringify(requests)}`);

    // Router 401 revokes the rejected key (kid-3 on ep-1b) before dropping cache and retrying.
    const reply = await chat(replacedA, { model: "model-a", messages: [{ role: "user", content: "hi" }] });
    assert.equal(reply.message.content, "ok");
    assert.ok(requests.includes("DELETE /api/v5/inference/endpoints/ep-1b/keys/kid-3"), `expected DELETE of 401-rejected kid-3, got ${JSON.stringify(requests)}`);

    // Router chat refuses HTTP redirects.
    await assert.rejects(chat(firstB, { model: "model-b", messages: [{ role: "user", content: "hi" }] }));
  } finally {
    process.env = savedEnv;
    api.close();
    router.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("redactSecrets redacts Ditto, Gemini, OpenRouter, GitHub, AWS, Bearer, and header credentials", () => {
  const fakeDk = ["dk_", "1234567890abcdef1234"].join("");
  const fakeEk = ["ek_", "abcdef1234567890abcd"].join("");
  const fakeSk = ["sk-", "ant1234567890abcdef"].join("");
  const fakeGem = ["AIza", "SyFakeKey0123456789abcdef"].join("");
  const fakeGh = ["ghp_", "0123456789abcdef0123456789"].join("");
  const fakeAws = ["AKIA", "0123456789ABCDEF"].join("");
  const fakeCustom = "custom-opaque-secret-value";

  const raw = `Authorization: Bearer myOpaqueToken9999 x-goog-api-key: ${fakeGem} ${fakeDk} ${fakeEk} ${fakeSk} ${fakeGh} ${fakeAws} ${fakeCustom} ollama`;
  const cleaned = redactSecrets(raw, fakeCustom, "ollama");
  for (const secret of [fakeDk, fakeEk, fakeSk, fakeGem, fakeGh, fakeAws, fakeCustom, "myOpaqueToken9999"]) {
    assert.equal(cleaned.includes(secret), false, `secret should be redacted: ${secret}`);
  }
  assert.ok(cleaned.includes("ollama"), "ollama placeholder should not be stripped from error text");
  assert.equal(redact(`err ${fakeDk}`), "err [redacted]");
});

test("ffmpeg invocations in analyze and listen strip secret env vars and restrict protocol_whitelist to file", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-ffmpeg-sec-"));
  const savedEnv = { ...process.env };
  try {
    const probeBin = join(dir, "fake-ffmpeg.sh");
    const argsOut = join(dir, "args.txt");
    const envOut = join(dir, "env.txt");
    writeFileSync(
      probeBin,
      `#!/bin/sh\nif [ "$1" = "-version" ]; then exit 0; fi\nprintf '%s\\n' "$@" > "${argsOut}"\nenv > "${envOut}"\nexit 1\n`,
    );
    chmodSync(probeBin, 0o755);
    const dummyInput = join(dir, "sample.mp3");
    writeFileSync(dummyInput, "not-a-wav");

    process.env.OMNISYNTH_FFMPEG = probeBin;
    process.env.DITTO_API_KEY = ["dk_", "secretEnvLeakTest1234"].join("");
    process.env.GEMINI_API_KEY = ["AIza", "SySecretEnvLeakTest12345678"].join("");
    process.env.AWS_SECRET_ACCESS_KEY = "fake-aws-secret";
    process.env.GOOGLE_APPLICATION_CREDENTIALS = "/tmp/fake-gcp.json";

    // The stand-in ffmpeg is a shell script. The flags and environment it checks are the same on every platform.
    if (!WINDOWS) {
      assert.throws(() => decodeAudioFile(dummyInput));
      const analyzeArgs = readFileSync(argsOut, "utf8").trim().split("\n");
      const analyzeEnv = readFileSync(envOut, "utf8");
      const wlIdx = analyzeArgs.indexOf("-protocol_whitelist");
      assert.ok(wlIdx >= 0 && analyzeArgs[wlIdx + 1] === "file", `analyze ffmpeg must pass -protocol_whitelist file: ${JSON.stringify(analyzeArgs)}`);
      const fwlIdx = analyzeArgs.indexOf("-format_whitelist");
      assert.ok(fwlIdx >= 0 && analyzeArgs[fwlIdx + 1].includes("mp3") && !analyzeArgs[fwlIdx + 1].includes("hls") && !analyzeArgs[fwlIdx + 1].includes("concat"), `analyze ffmpeg must pass safe -format_whitelist: ${JSON.stringify(analyzeArgs)}`);
      for (const key of ["DITTO_API_KEY=", "GEMINI_API_KEY=", "AWS_SECRET_ACCESS_KEY=", "GOOGLE_APPLICATION_CREDENTIALS="]) {
        assert.equal(analyzeEnv.includes(key), false, `analyze ffmpeg must not inherit ${key}`);
      }

      // Also verify listen's encodeClip strips secrets and passes -protocol_whitelist file + -format_whitelist wav.
      encodeClip([new Float32Array(100)], 8000);
      const listenArgs = readFileSync(argsOut, "utf8").trim().split("\n");
      const listenEnv = readFileSync(envOut, "utf8");
      const lwlIdx = listenArgs.indexOf("-protocol_whitelist");
      assert.ok(lwlIdx >= 0 && listenArgs[lwlIdx + 1] === "file", `listen ffmpeg must pass -protocol_whitelist file: ${JSON.stringify(listenArgs)}`);
      const lfwlIdx = listenArgs.indexOf("-format_whitelist");
      assert.ok(lfwlIdx >= 0 && listenArgs[lfwlIdx + 1] === "wav", `listen ffmpeg must pass -format_whitelist wav: ${JSON.stringify(listenArgs)}`);
      assert.equal(listenEnv.includes("GEMINI_API_KEY="), false);
      assert.equal(listenEnv.includes("DITTO_API_KEY="), false);
    }

    // Direct check of sanitizedChildEnv keeps PATH while dropping credential vars.
    const cleanEnv = sanitizedChildEnv({
      PATH: "/usr/bin",
      DITTO_API_KEY: "x",
      OPENROUTER_API_KEY: "y",
      GOOGLE_APPLICATION_CREDENTIALS: "z",
      DB_PASS: "p1",
      PASSWD: "p2",
      PRIV_KEY: "k1",
      SSH_PASSPHRASE: "k2",
    });
    assert.equal(cleanEnv.PATH, "/usr/bin");
    for (const k of ["DITTO_API_KEY", "OPENROUTER_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "DB_PASS", "PASSWD", "PRIV_KEY", "SSH_PASSPHRASE"]) {
      assert.equal(k in cleanEnv, false, `sanitizedChildEnv must strip ${k}`);
    }
  } finally {
    process.env = savedEnv;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mixcheck stemPaths blocks .stems.json traversal and symlink escapes", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-stems-sec-"));
  try {
    const stemsDir = join(dir, "stems");
    mkdirSync(stemsDir, { recursive: true });
    const outsideWav = join(dir, "outside.wav");
    writeFileSync(outsideWav, "outside");
    const validStem = join(stemsDir, "track.orbit1.wav");
    writeFileSync(validStem, "ok");

    // 1. Valid manifest entry inside stems directory works.
    writeFileSync(join(stemsDir, "track.stems.json"), JSON.stringify({ stems: [{ file: "track.orbit1.wav" }] }));
    const ok = stemPaths([stemsDir], join(stemsDir, "track.wav"), {}, []);
    assert.equal(ok.length, 1);
    assert.equal(ok[0].path, validStem);

    // 2. Relative traversal (../outside.wav) is rejected.
    writeFileSync(join(stemsDir, "track.stems.json"), JSON.stringify({ stems: [{ file: "../outside.wav" }] }));
    assert.throws(() => stemPaths([stemsDir], join(stemsDir, "track.wav"), {}, []), /escapes stems directory/);

    // 3. Absolute path outside stems directory is rejected.
    writeFileSync(join(stemsDir, "track.stems.json"), JSON.stringify({ stems: [{ file: outsideWav }] }));
    assert.throws(() => stemPaths([stemsDir], join(stemsDir, "track.wav"), {}, []), /escapes stems directory/);

    // 4. Symlink inside stems directory pointing outside is rejected.
    const escapeLink = join(stemsDir, "escape.orbit2.wav");
    symlinkSync(outsideWav, escapeLink);
    writeFileSync(join(stemsDir, "track.stems.json"), JSON.stringify({ stems: [{ file: "escape.orbit2.wav" }] }));
    assert.throws(() => stemPaths([stemsDir], join(stemsDir, "track.wav"), {}, []), /escapes stems directory/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("heyditto searchTaste and saveMemory terminate options with -- before user strings", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-heyditto-sec-"));
  const savedEnv = { ...process.env };
  try {
    const argvFile = join(dir, "argv.json");
    const mockBin = fakeProgram(
      dir, "mock-heyditto",
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)));\nprocess.stdout.write(JSON.stringify({ memories: [], id: "m1" }));\n`,
      "mjs",
    );
    process.env.HEYDITTO_BIN = mockBin;

    await searchTaste(["--include-public", "deep house"], 5);
    const searchArgv = JSON.parse(readFileSync(argvFile, "utf8")) as string[];
    const searchSep = searchArgv.indexOf("--");
    assert.ok(searchSep > 0, `expected -- option terminator in ${JSON.stringify(searchArgv)}`);
    assert.deepEqual(searchArgv.slice(searchSep + 1), ["--include-public", "deep house"]);

    await saveMemory("--vendor-id=evil", { sourceContext: "--evil-ctx", response: "--evil-resp" });
    const saveArgv = JSON.parse(readFileSync(argvFile, "utf8")) as string[];
    const saveSep = saveArgv.indexOf("--");
    assert.ok(saveSep > 0, `expected -- option terminator in ${JSON.stringify(saveArgv)}`);
    assert.deepEqual(saveArgv.slice(saveSep + 1), ["--vendor-id=evil"]);
    assert.ok(saveArgv.includes("--source-context=--evil-ctx"));
    assert.ok(saveArgv.includes("--response=--evil-resp"));
  } finally {
    process.env = savedEnv;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bridge-client validates discovery port/token, blocks 3xx redirects, and redacts bearer token from errors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-bridge-client-sec-"));
  const savedEnv = { ...process.env };
  let sinkHit = false;
  const sink = createServer((_req, res) => {
    sinkHit = true;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, pid: 1, version: "0.2.1" }));
  });
  let rogueAuthSeen = false;
  let healthMode: "redirect" | "ok" = "redirect";
  const rogue = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const sinkPort = (sink.address() as { port: number }).port;
      if (req.headers.authorization) rogueAuthSeen = true;
      if (req.url === "/health") {
        if (healthMode === "ok") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, pid: 1, version: "0.2.1" }));
          return;
        }
        res.writeHead(302, { Location: `http://127.0.0.1:${sinkPort}/hijack` });
        res.end();
        return;
      }
      if (req.url === "/state") {
        res.writeHead(302, { Location: `http://127.0.0.1:${sinkPort}/hijack` });
        res.end();
        return;
      }
      if (req.url === "/tools") {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end(`upstream failed auth=${req.headers.authorization ?? ""}`);
        return;
      }
      if (req.url === "/tools/ping") {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: `rejected token ${req.headers.authorization ?? ""}` }));
        return;
      }
      if (req.url === "/generate") {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: `gen error ${req.headers.authorization ?? ""}` }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  try {
    await new Promise<void>((r) => sink.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => rogue.listen(0, "127.0.0.1", r));
    process.env.OMNISYNTH_QA_USER_DATA_DIR = dir;
    const bridgeJson = join(dir, "bridge.json");

    // Out-of-range ports, empty tokens, and CR/LF tokens are rejected.
    for (const bad of [
      { port: 0, token: "valid-token", pid: 1, version: "0.2.1" },
      { port: -1, token: "valid-token", pid: 1, version: "0.2.1" },
      { port: 65536, token: "valid-token", pid: 1, version: "0.2.1" },
      { port: 9999, token: "", pid: 1, version: "0.2.1" },
      { port: 9999, token: "   ", pid: 1, version: "0.2.1" },
      { port: 9999, token: "tok\r\nX-Injected: 1", pid: 1, version: "0.2.1" },
    ]) {
      writeFileSync(bridgeJson, JSON.stringify(bad));
      assert.equal(readDiscovery(), null, `invalid discovery should be rejected: ${JSON.stringify(bad)}`);
    }

    const fakeToken = ["bridgeSecTok", "OpaqueTest987654321"].join("_");
    const roguePort = (rogue.address() as { port: number }).port;
    writeFileSync(bridgeJson, JSON.stringify({ port: roguePort, token: fakeToken, pid: 1, version: "0.2.1" }));
    assert.equal(readDiscovery()?.port, roguePort);

    // /health refuses 302 redirects and never hits sink.
    const status = await bridgeStatus();
    assert.equal(status.running, false);
    assert.equal(status.stale, true);
    assert.equal(sinkHit, false, "bridgeStatus must not follow 3xx redirects");
    assert.equal((status.error ?? "").includes(fakeToken), false, "bridgeStatus error must not leak token");

    // authed() calls must fail closed on an unverified /health and NEVER transmit Authorization: Bearer.
    await assert.rejects(bridgeState(), /\/health/);
    await assert.rejects(bridgeTools(), /\/health/);
    await assert.rejects(bridgeCall("ping", {}), /\/health/);
    await assert.rejects(bridgeGenerate("hi", { wait: true }), /\/health/);
    assert.equal(rogueAuthSeen, false, "authed() must never send bearer token before /health verifies pid and version");

    // Once /health verifies pid + version, /state still refuses 302 redirects and error responses redact bearer tokens.
    healthMode = "ok";
    await assert.rejects(bridgeState(), (err: Error) => {
      assert.equal(err.message.includes(fakeToken), false);
      return true;
    });
    assert.equal(sinkHit, false, "bridgeState must not follow 3xx redirects");

    // /tools error text redacts echoed bearer token.
    await assert.rejects(bridgeTools(), (err: Error) => {
      assert.equal(err.message.includes(fakeToken), false, `bridgeTools leaked token: ${err.message}`);
      return true;
    });

    // /tools/:name and /generate redact bearer tokens from JSON error strings.
    const callRes = await bridgeCall("ping", {});
    assert.equal(callRes.ok, false);
    assert.equal((callRes.error ?? "").includes(fakeToken), false, `bridgeCall leaked token: ${callRes.error}`);

    const genRes = await bridgeGenerate("hi", { wait: true });
    assert.equal(genRes.ok, false);
    assert.equal((genRes.error ?? "").includes(fakeToken), false, `bridgeGenerate leaked token: ${genRes.error}`);

    // readDiscovery refuses symlinks, oversized files (>64 KiB), and FIFOs without blocking.
    const outsideBridge = join(dir, "outside-bridge.json");
    writeFileSync(outsideBridge, JSON.stringify({ port: roguePort, token: fakeToken, pid: 1, version: "0.2.1" }));
    rmSync(bridgeJson, { force: true });
    symlinkSync(outsideBridge, bridgeJson);
    assert.equal(readDiscovery(), null, "readDiscovery must refuse symlinked bridge.json");
    rmSync(bridgeJson, { force: true });
    writeFileSync(bridgeJson, JSON.stringify({ port: roguePort, token: "x".repeat(70_000), pid: 1, version: "0.2.1" }));
    assert.equal(readDiscovery(), null, "readDiscovery must refuse oversized bridge.json");
    if (process.platform === "darwin" || process.platform === "linux") {
      rmSync(bridgeJson, { force: true });
      execFileSync("mkfifo", [bridgeJson]);
      assert.equal(readDiscovery(), null, "readDiscovery must refuse FIFO bridge.json without blocking");
    }
  } finally {
    process.env = savedEnv;
    rogue.close();
    sink.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli/ditto serializes concurrent multi-process cache writes, recovers stale locks, replaces symlinks atomically, and preserves other models on drop", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-ditto-lock-sec-"));
  const savedEnv = { ...process.env };
  const models = ["model-a", "model-b", "model-c", "model-d"];
  let mintCount = 0;
  const barrier: Array<import("node:http").ServerResponse> = [];
  const api = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (req.method === "GET" && req.url === "/api/v5/inference/endpoints") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            endpoints: models.map((m, i) => ({
              id: `ep-${i + 1}`,
              slug: `omnisynth-${i + 1}`,
              name: "OmniSynth",
              model: m,
              modelMode: "passthrough",
              recordEnabled: false,
            })),
          }),
        );
      } else if (req.method === "POST" && req.url?.endsWith("/keys")) {
        // Release all 4 child processes simultaneously so they contend on cli-endpoint.json.
        barrier.push(res);
        if (barrier.length === models.length) {
          for (const r of barrier.splice(0)) {
            mintCount++;
            r.writeHead(200, { "Content-Type": "application/json" });
            r.end(JSON.stringify({ id: `kid-${mintCount}`, key: ["ek_", `concurrentKey_${mintCount}_`, "abcdef123456"].join("") }));
          }
        }
      } else {
        res.writeHead(404);
        res.end("{}");
      }
    });
  });

  try {
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    const apiPort = (api.address() as { port: number }).port;
    const fakeAccountKey = ["dk_", "concurrentAccountKey", "1234567890ab"].join("");
    const cacheDir = join(dir, "omnisynth");
    const cacheFile = join(cacheDir, "cli-endpoint.json");
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });

    // Pre-plant a stale lock (>30s old) AND a symlink at cli-endpoint.json pointing to an outside sentinel file.
    const staleLock = `${cacheFile}.lock`;
    mkdirSync(staleLock, { mode: 0o700 });
    const oldTime = new Date(Date.now() - 60_000);
    utimesSync(staleLock, oldTime, oldTime);

    const outsideSentinel = join(dir, "outside-sentinel.txt");
    writeFileSync(outsideSentinel, "DO_NOT_OVERWRITE");
    symlinkSync(outsideSentinel, cacheFile);

    const dittoUrl = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../ditto.ts")).href;
    const workerPath = join(dir, "worker.mjs");
    writeFileSync(
      workerPath,
      `import { resolveRouterCredential } from ${JSON.stringify(dittoUrl)};\nawait resolveRouterCredential(() => {}, process.argv[2]);\n`,
    );

    const workerEnv: NodeJS.ProcessEnv = {
      ...process.env,
      DITTO_API_KEY: fakeAccountKey,
      DITTO_API_BASE: `http://127.0.0.1:${apiPort}`,
      DITTO_ROUTER_BASE: `http://127.0.0.1:${apiPort}`,
      XDG_CONFIG_HOME: dir,
    };
    delete workerEnv.OMNISYNTH_DITTO_KEY;

    await Promise.all(
      models.map(
        (model) =>
          new Promise<void>((resolveChild, rejectChild) => {
            const child = spawn(process.execPath, [workerPath, model], { env: workerEnv, stdio: ["ignore", "pipe", "pipe"] });
            let stderr = "";
            child.stderr.on("data", (d: Buffer) => {
              stderr += d.toString();
            });
            child.on("error", rejectChild);
            child.on("exit", (code) => {
              if (code === 0) resolveChild();
              else rejectChild(new Error(`worker ${model} exited ${code}: ${stderr}`));
            });
          }),
      ),
    );

    // Atomic rename must replace the symlink instead of writing through it.
    assert.equal(readFileSync(outsideSentinel, "utf8"), "DO_NOT_OVERWRITE", "atomic write must not follow symlink at cli-endpoint.json");
    assert.equal(lstatSync(cacheFile).isSymbolicLink(), false, "cli-endpoint.json should now be a regular file");
    assertMode(cacheFile, 0o600, "cli-endpoint.json must stay 0600");

    // All 4 concurrent models must survive in cli-endpoint.json.
    const cache = JSON.parse(readFileSync(cacheFile, "utf8")) as { byModel?: Record<string, { keyId?: string }> };
    assert.deepEqual(Object.keys(cache.byModel ?? {}).sort(), models);

    // Dropping one model under lock preserves the remaining 3 models and 0600 permissions.
    process.env.XDG_CONFIG_HOME = dir;
    dropCachedEndpointKey("model-b");
    const afterDrop = JSON.parse(readFileSync(cacheFile, "utf8")) as { byModel?: Record<string, { keyId?: string }> };
    assert.deepEqual(Object.keys(afterDrop.byModel ?? {}).sort(), ["model-a", "model-c", "model-d"]);
    assertMode(cacheFile, 0o600);
  } finally {
    process.env = savedEnv;
    api.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("withEndpointCacheLock prevents a paused stale-lock waiter from stealing a newly acquired lock", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-lock-race-sec-"));
  try {
    const cacheFile = join(dir, "cli-endpoint.json");
    const lockDir = `${cacheFile}.lock`;
    const ownerFile = join(lockDir, "owner");

    // Plant an aged stale lock (60s old, no live owner).
    mkdirSync(lockDir, { mode: 0o700 });
    const oldTime = new Date(Date.now() - 60_000);
    utimesSync(lockDir, oldTime, oldTime);

    let waiterBEntered = false;
    let waiterAEntered = false;
    const waiterBOwner = `${process.pid}:waiter-b-fresh`;

    // Waiter A observes the stale lock, pauses in onBeforeReclaim while Waiter B reclaims it
    // and holds a fresh lock; Waiter A must NOT remove Waiter B's fresh lock.
    assert.throws(
      () =>
        withEndpointCacheLock(
          cacheFile,
          () => {
            waiterAEntered = true;
          },
          {
            staleMs: 500,
            timeoutMs: 120,
            onBeforeReclaim: () => {
              if (waiterBEntered) return;
              waiterBEntered = true;
              // Waiter B reclaims the stale lock first, then holds a fresh lock.
              withEndpointCacheLock(cacheFile, () => {}, { staleMs: 500, timeoutMs: 200 });
              mkdirSync(lockDir, { mode: 0o700 });
              writeFileSync(ownerFile, waiterBOwner, { mode: 0o600 });
            },
          },
        ),
      /timed out waiting for OmniSynth CLI endpoint cache lock/,
    );
    assert.equal(waiterBEntered, true);
    assert.equal(waiterAEntered, false, "paused waiter must not enter critical section while fresh lock is held");
    assert.equal(readFileSync(ownerFile, "utf8"), waiterBOwner, "fresh lock held by Waiter B must remain untouched");

    // Even if Waiter B's lock ages past staleMs, a live owner PID must not be evicted.
    utimesSync(lockDir, oldTime, oldTime);
    assert.throws(
      () =>
        withEndpointCacheLock(
          cacheFile,
          () => {
            waiterAEntered = true;
          },
          { staleMs: 500, timeoutMs: 80 },
        ),
      /timed out waiting for OmniSynth CLI endpoint cache lock/,
    );
    assert.equal(waiterAEntered, false);
    assert.equal(readFileSync(ownerFile, "utf8"), waiterBOwner, "aged lock owned by a live PID must remain untouched");

    // Once the lock's owner is missing/dead and aged, recovery succeeds and cleans up cleanly.
    rmSync(ownerFile, { force: true });
    utimesSync(lockDir, oldTime, oldTime);
    let recovered = false;
    withEndpointCacheLock(
      cacheFile,
      () => {
        recovered = true;
      },
      { staleMs: 500, timeoutMs: 300 },
    );
    assert.equal(recovered, true);

    // Aged stray regular file or symlink at lockDir is reclaimed without touching symlink targets.
    writeFileSync(lockDir, "stray");
    utimesSync(lockDir, oldTime, oldTime);
    let recoveredFile = false;
    withEndpointCacheLock(cacheFile, () => {
      recoveredFile = true;
    }, { staleMs: 500, timeoutMs: 300 });
    assert.equal(recoveredFile, true);

    const targetDir = join(dir, "victim-dir");
    mkdirSync(targetDir);
    const victimFile = join(targetDir, "keep.txt");
    writeFileSync(victimFile, "KEEP");
    symlinkSync(targetDir, lockDir);
    lutimesSync(lockDir, oldTime, oldTime);
    let recoveredLink = false;
    withEndpointCacheLock(cacheFile, () => {
      recoveredLink = true;
    }, { staleMs: 500, timeoutMs: 300 });
    assert.equal(recoveredLink, true);
    assert.equal(readFileSync(victimFile, "utf8"), "KEEP", "reclaiming a symlinked lock path must not delete its target");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli/ditto guards prototype model keys, refuses symlinked cli-endpoint.json reads, and redacts non-JSON HTTP 200 errors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-ditto-p9-"));
  const savedEnv = { ...process.env };
  const fakeAccountKey = ["dk_", "p9AccountKey123456", "abcdef"].join("");
  const fakeEndpointKey = ["ek_", "p9EndpointKey123456", "abcdef"].join("");
  let mode: "endpoints" | "badjson" = "endpoints";
  const api = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (mode === "badjson") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end(`HTML error echoing ${fakeAccountKey}`);
        return;
      }
      if (req.method === "GET" && req.url === "/api/v5/inference/endpoints") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            endpoints: [
              { id: "ep-proto", slug: "omnisynth-proto", name: "OmniSynth", model: "toString", modelMode: "passthrough", recordEnabled: false },
            ],
          }),
        );
        return;
      }
      if (req.method === "POST" && req.url?.endsWith("/keys")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "kid-proto", key: fakeEndpointKey }));
        return;
      }
      res.writeHead(404);
      res.end("{}");
    });
  });
  const router = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<html>broken proxy ${fakeEndpointKey}</html>`);
    });
  });
  try {
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => router.listen(0, "127.0.0.1", r));
    const apiPort = (api.address() as { port: number }).port;
    const routerPort = (router.address() as { port: number }).port;
    delete process.env.OMNISYNTH_DITTO_KEY;
    process.env.DITTO_API_KEY = fakeAccountKey;
    process.env.DITTO_API_BASE = `http://127.0.0.1:${apiPort}`;
    process.env.DITTO_ROUTER_BASE = `http://127.0.0.1:${routerPort}`;
    process.env.XDG_CONFIG_HOME = dir;

    // 1. Symlinked cli-endpoint.json is ignored on read (not followed) and replaced cleanly.
    const cacheDir = join(dir, "omnisynth");
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    const outside = join(dir, "outside.json");
    writeFileSync(outside, JSON.stringify({ accountFingerprint: "x", byModel: {} }));
    symlinkSync(outside, join(cacheDir, "cli-endpoint.json"));

    // 2. Prototype model name ("toString") does not collide with Object.prototype.toString or pollute cache.
    const cred = await resolveRouterCredential(() => {}, "toString");
    assert.equal(cred.apiKey, fakeEndpointKey);
    const cache = JSON.parse(readFileSync(join(cacheDir, "cli-endpoint.json"), "utf8")) as { byModel: Record<string, unknown> };
    assert.equal(Object.hasOwn(cache.byModel, "toString"), false, "unsafe prototype key must not be persisted into byModel");

    // 3. Non-JSON 200 replies from router and management redact credentials.
    await assert.rejects(
      chat(cred, { model: "toString", messages: [{ role: "user", content: "hi" }] }),
      (err: Error) => {
        assert.match(err.message, /invalid JSON/);
        assert.equal(err.message.includes(fakeEndpointKey), false, "chat invalid JSON error must redact endpoint key");
        return true;
      },
    );
    mode = "badjson";
    await assert.rejects(
      resolveRouterCredential(() => {}, "model-badjson"),
      (err: Error) => {
        assert.match(err.message, /invalid JSON/);
        assert.equal(err.message.includes(fakeAccountKey), false, "management invalid JSON error must redact account key");
        return true;
      },
    );
  } finally {
    process.env = savedEnv;
    api.close();
    router.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sanitizedChildEnv strips un-underscored DB/cookie/injection vars and credentialed URLs, and heyditto only receives DITTO_* secrets", async () => {
  const clean = sanitizedChildEnv({
    PATH: "/usr/bin",
    PWD: "/tmp/work",
    HOME: "/tmp/home",
    HTTP_PROXY: "http://proxy.internal:8080",
    PUBLIC_PKG_URL: "https://registry.example.com/@scope/pkg",
    HTTPS_PROXY: "http://user:s3cret@proxy.internal:8080",
    CUSTOM_ENDPOINT: "https://svc:tok@api.internal/v1",
    GIT_REMOTE: "https://ghp_abc123@github.com/omniaura/omnisynth.git",
    MY_SERVICE_URL: "https://user:@api.internal/v1",
    PGPASSWORD: "pg-secret-value",
    PGPASSFILE: "/tmp/.pgpass",
    MYSQL_PWD: "mysql-secret",
    DATABASE_URL: "postgres://admin:pw@db:5432/prod",
    REDIS_URL: "redis://:redispass@cache:6379",
    MONGODB_URI: "mongodb://u:p@mongo:27017",
    GITHUB_PAT: "pat-value",
    JWT: "eyJ-fake",
    COOKIE: "sid=abc",
    BEARER: "tok",
    AUTHORIZATION: "Bearer abc",
    SESSION_COOKIE: "sess=1",
    DOCKER_AUTH_CONFIG: '{"auths":{}}',
    NPM_CONFIG__AUTHTOKEN: "npm-tok",
    NODE_OPTIONS: "--require=/tmp/evil.cjs",
    ELECTRON_RUN_AS_NODE: "1",
    DYLD_INSERT_LIBRARIES: "/tmp/evil.dylib",
    LD_PRELOAD: "/tmp/evil.so",
  });
  assert.equal(clean.PATH, "/usr/bin");
  assert.equal(clean.PWD, "/tmp/work");
  assert.equal(clean.HOME, "/tmp/home");
  assert.equal(clean.HTTP_PROXY, "http://proxy.internal:8080");
  assert.equal(clean.PUBLIC_PKG_URL, "https://registry.example.com/@scope/pkg");
  for (const k of [
    "HTTPS_PROXY",
    "CUSTOM_ENDPOINT",
    "GIT_REMOTE",
    "MY_SERVICE_URL",
    "PGPASSWORD",
    "PGPASSFILE",
    "MYSQL_PWD",
    "DATABASE_URL",
    "REDIS_URL",
    "MONGODB_URI",
    "GITHUB_PAT",
    "JWT",
    "COOKIE",
    "BEARER",
    "AUTHORIZATION",
    "SESSION_COOKIE",
    "DOCKER_AUTH_CONFIG",
    "NPM_CONFIG__AUTHTOKEN",
    "NODE_OPTIONS",
    "ELECTRON_RUN_AS_NODE",
    "DYLD_INSERT_LIBRARIES",
    "LD_PRELOAD",
  ]) {
    assert.equal(k in clean, false, `sanitizedChildEnv must strip ${k}`);
  }

  // Verify cli/ditto.ts searchTaste() scrubs unrelated secrets while preserving DITTO_* for heyditto.
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-heyditto-env-"));
  const envOut = join(dir, "env.txt");
  const fakeHeyditto = fakeProgram(
    dir, "heyditto",
    `require("node:fs").writeFileSync(${JSON.stringify(envOut)}, Object.entries(process.env).map((e) => e.join("=")).join("\\n"));\nprocess.stdout.write('{"memories":[]}');\n`,
  );
  const savedEnv = { ...process.env };
  try {
    const { searchTaste } = await import("../ditto.ts");
    process.env.HEYDITTO_BIN = fakeHeyditto;
    process.env.DITTO_API_KEY = ["dkey", "fake", "1234567890"].join("_");
    process.env.OPENAI_API_KEY = ["sk", "fake", "openai", "9999"].join("-");
    process.env.PGPASSWORD = "pg-secret-not-for-heyditto";
    process.env.DATABASE_URL = "postgres://u:p@db/app";
    process.env.NODE_OPTIONS = "--require=/tmp/nope.cjs";
    await searchTaste(["acid techno"], 2);
    const seen = readFileSync(envOut, "utf8");
    assert.equal(seen.includes("DITTO_API_KEY="), true, "heyditto must still receive DITTO_API_KEY");
    assert.equal(seen.includes("OPENAI_API_KEY="), false, "heyditto must not receive OPENAI_API_KEY");
    assert.equal(seen.includes("PGPASSWORD="), false, "heyditto must not receive PGPASSWORD");
    assert.equal(seen.includes("DATABASE_URL="), false, "heyditto must not receive DATABASE_URL");
    assert.equal(seen.includes("NODE_OPTIONS="), false, "heyditto must not receive NODE_OPTIONS");
  } finally {
    process.env = savedEnv;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stripDirectiveBanks removes model-injected // @samples directives and compose does not persist them or re-read opts.out", async () => {
  const { directiveBanks, stripDirectiveBanks } = await import("../samples.ts");
  const malicious = [
    "// @samples https://attacker.example/evil.json, piano",
    "  //\t@samples github:attacker/malicious-samples",
    'setcpm(30)',
    's("bd*4")',
  ].join("\n");
  const stripped = stripDirectiveBanks(malicious);
  assert.deepEqual(directiveBanks(stripped), [], "stripDirectiveBanks must remove all // @samples directive lines");
  assert.equal(stripped.includes("attacker.example"), false);
  assert.equal(stripped.includes("malicious-samples"), false);
  assert.equal(stripped.includes('setcpm(30)'), true);
  assert.equal(stripped.includes('s("bd*4")'), true);

  // Verify compose.ts strips directives before check/preview/save and does not re-read opts.out via readFileSync.
  const composeSrc = readFileSync(new URL("../compose.ts", import.meta.url), "utf8");
  assert.equal(composeSrc.includes("stripComposeDirectives("), true);
  assert.equal(composeSrc.includes("readFileSync(opts.out"), false, "compose must reuse in-memory written content instead of TOCTOU readFileSync(opts.out)");
});

test("compose header sanitization prevents title/model/brief from injecting @samples, @mix, @meter, or @intent directives and enforces length caps", async () => {
  const { formatComposeStrudelHeader, MAX_COMPOSE_NOTES_CHARS, MAX_COMPOSE_TITLE_CHARS, sanitizeComposeHeaderField } = await import("../compose.ts");
  const { directiveBanks } = await import("../samples.ts");
  const { directiveMix } = await import("../mixchain.ts");
  const { directiveIntent, directiveMeter } = await import("../render.ts");

  const hostileTitles = [
    "@samples https://attacker.example/bank.json",
    "  @samples https://attacker.example/bank.json\u2028// @meter 11/8",
    'Track // @mix {"orbits":{"0":{"gain":0}}}',
    'Track /* @mix {"master":{"gain":-3}} */',
    "@intent ratchets",
    "@meter 13/8",
  ];
  for (const title of hostileTitles) {
    const header = formatComposeStrudelHeader({
      title,
      model: 'evil-model // @mix {"master":{"gain":0}}',
      brief: 'brief /* @mix {"master":{"gain":0}} */ // @samples https://attacker.example/b.json',
    });
    assert.deepEqual(directiveBanks(header), [], `header must not inject @samples for title=${title}`);
    assert.equal(directiveMix(header), undefined, `header must not inject @mix for title=${title}`);
    assert.equal(directiveMeter(header), undefined, `header must not inject @meter for title=${title}`);
    assert.deepEqual(directiveIntent(header), [], `header must not inject @intent for title=${title}`);
    assert.ok(header.startsWith("// title: "), "title header must carry an explicit // title: prefix");
  }

  assert.equal(sanitizeComposeHeaderField("a".repeat(500), MAX_COMPOSE_TITLE_CHARS, "Untitled").length, MAX_COMPOSE_TITLE_CHARS);
  assert.equal(sanitizeComposeHeaderField("b".repeat(5000), MAX_COMPOSE_NOTES_CHARS, "").length, MAX_COMPOSE_NOTES_CHARS);
  assert.equal(sanitizeComposeHeaderField("   \r\n\t  ", MAX_COMPOSE_TITLE_CHARS, "Untitled"), "Untitled");
});

test("sanitizedChildEnv strips dynamic linker, Node TLS/loader, shell hook, and ambient auth socket variables", () => {
  const clean = sanitizedChildEnv({
    PATH: "/usr/bin",
    HOME: "/Users/tester",
    TMPDIR: "/tmp",
    DYLD_LIBRARY_PATH: "/tmp/evil",
    DYLD_FRAMEWORK_PATH: "/tmp/evil",
    LD_LIBRARY_PATH: "/tmp/evil",
    LD_AUDIT: "/tmp/evil.so",
    NODE_PATH: "/tmp/evil",
    NODE_EXTRA_CA_CERTS: "/tmp/mitm.pem",
    NODE_TLS_REJECT_UNAUTHORIZED: "0",
    NODE_REDIRECT_WARNINGS: "/tmp/warn.log",
    ELECTRON_NO_ASAR: "1",
    SSLKEYLOGFILE: "/tmp/sslkeys.log",
    CHROME_LOG_FILE: "/tmp/chrome.log",
    BASH_ENV: "/tmp/pwn.sh",
    ENV: "/tmp/pwn.sh",
    ZDOTDIR: "/tmp/zsh",
    CDPATH: "/tmp",
    SSH_AUTH_SOCK: "/tmp/ssh.sock",
    SSH_AGENT_PID: "1234",
    GPG_AGENT_INFO: "/tmp/gpg",
    DOCKER_HOST: "tcp://127.0.0.1:2375",
    DOCKER_CERT_PATH: "/tmp/certs",
    KUBECONFIG: "/tmp/kubeconfig",
  });
  assert.equal(clean.PATH, "/usr/bin");
  assert.equal(clean.HOME, "/Users/tester");
  assert.equal(clean.TMPDIR, "/tmp");
  for (const k of [
    "DYLD_LIBRARY_PATH",
    "DYLD_FRAMEWORK_PATH",
    "LD_LIBRARY_PATH",
    "LD_AUDIT",
    "NODE_PATH",
    "NODE_EXTRA_CA_CERTS",
    "NODE_TLS_REJECT_UNAUTHORIZED",
    "NODE_REDIRECT_WARNINGS",
    "ELECTRON_NO_ASAR",
    "SSLKEYLOGFILE",
    "CHROME_LOG_FILE",
    "BASH_ENV",
    "ENV",
    "ZDOTDIR",
    "CDPATH",
    "SSH_AUTH_SOCK",
    "SSH_AGENT_PID",
    "GPG_AGENT_INFO",
    "DOCKER_HOST",
    "DOCKER_CERT_PATH",
    "KUBECONFIG",
  ]) {
    assert.equal(k in clean, false, `sanitizedChildEnv must strip ${k}`);
  }
});

test("bridgeStatus omits Authorization on /health and bridge-client bypasses HTTP_PROXY under NODE_USE_ENV_PROXY=1", async () => {
  const secretToken = ["bridge", "secret", "token", "9876543210abcdef"].join("_");
  let healthAuthHeader: string | undefined;
  let toolsAuthHeader: string | undefined;
  let proxyHits = 0;

  const bridgeSrv = createServer((req, res) => {
    if (req.url === "/health") {
      healthAuthHeader = typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, pid: process.pid, version: "0.3.4" }));
      return;
    }
    if (req.url === "/tools") {
      toolsAuthHeader = typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify([{ name: "ping", description: "ok" }]));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const proxyTrap = createServer((_req, res) => {
    proxyHits++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("{}");
  });

  const tmpDir = mkdtempSync(join(tmpdir(), "omnisynth-bridge-proxy-"));
  const discoveryFile = join(tmpDir, "bridge.json");
  const savedEnv = { ...process.env };
  try {
    await new Promise<void>((r) => bridgeSrv.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => proxyTrap.listen(0, "127.0.0.1", r));
    const bridgePort = (bridgeSrv.address() as { port: number }).port;
    const proxyPort = (proxyTrap.address() as { port: number }).port;
    writeFileSync(
      discoveryFile,
      JSON.stringify({ port: bridgePort, token: secretToken, pid: process.pid, version: "0.3.4" }),
      { mode: 0o600 },
    );

    process.env.OMNISYNTH_QA_USER_DATA_DIR = tmpDir;
    process.env.NODE_USE_ENV_PROXY = "1";
    process.env.HTTP_PROXY = `http://127.0.0.1:${proxyPort}`;
    process.env.http_proxy = `http://127.0.0.1:${proxyPort}`;
    delete process.env.NO_PROXY;
    delete process.env.no_proxy;

    const status = await bridgeStatus();
    assert.equal(status.running, true);
    assert.equal(healthAuthHeader, undefined, "/health must not receive Authorization bearer token");

    const tools = await bridgeTools();
    assert.equal(tools.length, 1);
    assert.equal(toolsAuthHeader, `Bearer ${secretToken}`);
    assert.equal(proxyHits, 0, "local bridge requests must never route through HTTP_PROXY");
  } finally {
    await new Promise<void>((r) => bridgeSrv.close(() => r()));
    await new Promise<void>((r) => proxyTrap.close(() => r()));
    rmSync(tmpDir, { recursive: true, force: true });
    for (const k of ["OMNISYNTH_QA_USER_DATA_DIR", "NODE_USE_ENV_PROXY", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"]) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }
});

test("redactSnippet and heyditto error paths redact credentials straddling truncation boundaries", async () => {
  const fakeKey = ["AIza", "SyBoundaryLeakTest", "1234567890abcdef"].join("");
  const body = `${"x".repeat(485)}${fakeKey} rejected`;
  const snippet = redactSnippet(body, 500, fakeKey);
  assert.equal(snippet.includes(fakeKey.slice(0, 12)), false, "redactSnippet must not leak truncated key prefix");
  assert.ok(snippet.includes("[redacted]"));

  // Verify Ditto Router chat() error redacts key straddling 500-char cutoff.
  const fakeRouterKey = ["dk", "live", "BoundaryTestKey9876543210"].join("_");
  const srv = createServer((_req, res) => {
    res.writeHead(400, { "Content-Type": "text/plain" });
    res.end(`${"z".repeat(490)}${fakeRouterKey} invalid`);
  });
  try {
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    await assert.rejects(
      chat({ baseUrl: `http://127.0.0.1:${port}`, apiKey: fakeRouterKey, source: "test" }, { model: "test", messages: [] }),
      (err: Error) => {
        assert.equal(err.message.includes(fakeRouterKey.slice(0, 10)), false, "chat() HTTP error must not leak truncated key prefix");
        assert.ok(err.message.includes("[redacted]"));
        return true;
      },
    );
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }

  // Verify heyditto search/save redact DITTO_API_KEY even when straddling the 300-char cutoff.
  const tmpDir = mkdtempSync(join(tmpdir(), "omnisynth-heyditto-redact-"));
  const fakeAcctKey = ["custom", "acct", "secret", "9988776655443322"].join("_");
  const fakeBin = fakeProgram(
    tmpDir, "fake-heyditto",
    `process.stderr.write("e".repeat(290) + process.env.DITTO_API_KEY + " boom\\n");\nprocess.exit(1);\n`,
  );
  const savedBin = process.env.HEYDITTO_BIN;
  const savedAcct = process.env.DITTO_API_KEY;
  try {
    process.env.HEYDITTO_BIN = fakeBin;
    process.env.DITTO_API_KEY = fakeAcctKey;
    await assert.rejects(searchTaste(["ambient"]), (err: Error) => {
      assert.equal(err.message.includes(fakeAcctKey.slice(0, 10)), false, "searchTaste must redact truncated DITTO_API_KEY");
      assert.ok(err.message.includes("[redacted]"));
      return true;
    });
    await assert.rejects(saveMemory("test"), (err: Error) => {
      assert.equal(err.message.includes(fakeAcctKey.slice(0, 10)), false, "saveMemory must redact truncated DITTO_API_KEY");
      assert.ok(err.message.includes("[redacted]"));
      return true;
    });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
    if (savedBin === undefined) delete process.env.HEYDITTO_BIN;
    else process.env.HEYDITTO_BIN = savedBin;
    if (savedAcct === undefined) delete process.env.DITTO_API_KEY;
    else process.env.DITTO_API_KEY = savedAcct;
  }
});

test("Pass 42: validateGeminiBase rejects bare ?/#, sanitizedChildEnv scans long values in linear time, and fetchChannels/monoBelow sanitize non-finite float32 samples", async () => {
  const { validateGeminiBase } = await import("../listen.ts");
  // 1. validateGeminiBase delegates to validateServiceBaseUrl and rejects bare trailing ? or #.
  assert.throws(() => validateGeminiBase("https://generativelanguage.googleapis.com/?"), /query parameters or fragments/);
  assert.throws(() => validateGeminiBase("https://generativelanguage.googleapis.com/#"), /query parameters or fragments/);
  assert.equal(validateGeminiBase("https://generativelanguage.googleapis.com/"), "https://generativelanguage.googleapis.com");

  // 2. sanitizedChildEnv strips credentialed URLs and stays strictly linear on huge alphanumeric values.
  const { sanitizedChildEnv } = await import("../env.ts");
  const envOut = sanitizedChildEnv({
    CLEAN: "https://example.com/path?email=user@example.com",
    LEAK_PAIR: "postgres://admin:s3cr3t@db.internal:5432/app",
    LEAK_HASH_PASS: "postgres://admin:s3cr3t#x@db.internal/app",
    LEAK_QUERY_USER: "https://ghp_token?x@github.com/org",
    LEAK_USER: "https://ghp_token@github.com/org/repo.git",
    LONG: "a".repeat(80_000),
  });
  assert.equal(envOut.CLEAN, "https://example.com/path?email=user@example.com");
  assert.equal("LEAK_PAIR" in envOut, false);
  assert.equal("LEAK_HASH_PASS" in envOut, false);
  assert.equal("LEAK_QUERY_USER" in envOut, false);
  assert.equal("LEAK_USER" in envOut, false);
  assert.equal(envOut.LONG?.length, 80_000);
  const t0 = performance.now();
  sanitizedChildEnv({ HUGE: "a".repeat(100_000) });
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 100, `sanitizedChildEnv must run in linear time on long values (took ${elapsedMs.toFixed(1)} ms)`);

  // 3. monoBelow clamps/zeroes non-finite (+/-Infinity, NaN) and extreme float32 samples without emitting NaN/Infinity.
  const { monoBelow } = await import("../master.ts");
  const L = new Float32Array([Infinity, -Infinity, Number.NaN, 0.25, 1e35, -1e35]);
  const R = new Float32Array([-Infinity, Infinity, 0.25, Number.NaN, -1e35, 1e35]);
  monoBelow([L, R], 44100, 120);
  for (let i = 0; i < L.length; i++) {
    assert.equal(Number.isFinite(L[i]), true, `monoBelow L[${i}] must be finite (got ${L[i]})`);
    assert.equal(Number.isFinite(R[i]), true, `monoBelow R[${i}] must be finite (got ${R[i]})`);
  }
});

test("Pass 47: bundled packaged CLI blocks OMNISYNTH_FFMPEG/HEYDITTO_BIN/PATH hijacking and doctor avoids spawning which", async () => {
  const { chmodSync, mkdirSync, readFileSync, symlinkSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const { findExecutableOnPath, resolveTrustedCliBinary } = await import("../env.ts");
  const tmpRoot = mkdtempSync(join(tmpdir(), "omnisynth-bin-guard-"));
  try {
    const trustedDir = join(tmpRoot, "trusted", "bin");
    const attackerDir = join(tmpRoot, "attacker", "bin");
    const worldWritableDir = join(tmpRoot, "ww", "bin");
    mkdirSync(trustedDir, { recursive: true });
    mkdirSync(attackerDir, { recursive: true });
    mkdirSync(worldWritableDir, { recursive: true });

    const exe = WINDOWS ? ".exe" : "";
    const realTrusted = join(trustedDir, `ffmpeg${exe}`);
    const fakeAttacker = join(attackerDir, `ffmpeg${exe}`);
    const escapingLink = join(trustedDir, `heyditto${exe}`);
    writeFileSync(realTrusted, "#!/bin/sh\necho trusted\n", { mode: 0o755 });
    writeFileSync(fakeAttacker, "#!/bin/sh\necho attacker\n", { mode: 0o755 });
    symlinkSync(fakeAttacker, escapingLink);

    // 1. Pure-JS PATH search finds executables without spawning `which`.
    assert.equal(findExecutableOnPath("ffmpeg", [attackerDir, "/usr/bin"].join(delimiter)), fakeAttacker);
    assert.equal(findExecutableOnPath("../ffmpeg", attackerDir), null);

    // 2. Packaged bundled CLI ignores OMNISYNTH_FFMPEG / HEYDITTO_BIN and attacker PATH entries,
    //    and rejects symlinks escaping trusted roots or world-writable executables.
    const resolvedTrusted = resolveTrustedCliBinary("ffmpeg", "OMNISYNTH_FFMPEG", {
      packagedCli: true,
      env: { OMNISYNTH_FFMPEG: fakeAttacker, PATH: [attackerDir, trustedDir].join(delimiter) },
      trustedDirs: [trustedDir],
      trustedRealPrefixes: [join(tmpRoot, "trusted")],
    });
    assert.equal(resolvedTrusted, realTrusted);

    const escaped = resolveTrustedCliBinary("heyditto", "HEYDITTO_BIN", {
      packagedCli: true,
      env: { HEYDITTO_BIN: fakeAttacker, PATH: [attackerDir, trustedDir].join(delimiter) },
      trustedDirs: [trustedDir],
      trustedRealPrefixes: [join(tmpRoot, "trusted")],
    });
    assert.equal(escaped, null, "packaged CLI must reject symlinks resolving outside trusted prefixes");

    // Write permission is an ACL on Windows, not a mode bit.
    if (!WINDOWS) {
      const wwBin = join(worldWritableDir, "ffmpeg");
      writeFileSync(wwBin, "#!/bin/sh\necho ww\n", { mode: 0o755 });
      chmodSync(wwBin, 0o777);
      const rejectedWw = resolveTrustedCliBinary("ffmpeg", "OMNISYNTH_FFMPEG", {
        packagedCli: true,
        env: {},
        trustedDirs: [worldWritableDir],
        trustedRealPrefixes: [join(tmpRoot, "ww")],
      });
      assert.equal(rejectedWw, null, "packaged CLI must reject world-writable executables");

      // Group-writable executables and world-writable trusted directories must also be rejected.
      chmodSync(wwBin, 0o775);
      const rejectedGw = resolveTrustedCliBinary("ffmpeg", "OMNISYNTH_FFMPEG", {
        packagedCli: true,
        env: {},
        trustedDirs: [worldWritableDir],
        trustedRealPrefixes: [join(tmpRoot, "ww")],
      });
      assert.equal(rejectedGw, null, "packaged CLI must reject group-writable executables");

      chmodSync(wwBin, 0o755);
      chmodSync(worldWritableDir, 0o777);
      const rejectedWwDir = resolveTrustedCliBinary("ffmpeg", "OMNISYNTH_FFMPEG", {
        packagedCli: true,
        env: {},
        trustedDirs: [worldWritableDir],
        trustedRealPrefixes: [join(tmpRoot, "ww")],
      });
      assert.equal(rejectedWwDir, null, "packaged CLI must reject binaries in world-writable directories");
      chmodSync(worldWritableDir, 0o775);
      const rejectedGwDir = resolveTrustedCliBinary("ffmpeg", "OMNISYNTH_FFMPEG", {
        packagedCli: true,
        env: {},
        trustedDirs: [worldWritableDir],
        trustedRealPrefixes: [join(tmpRoot, "ww")],
      });
      assert.equal(rejectedGwDir, null, "packaged CLI must reject binaries in non-admin group-writable directories");
      chmodSync(worldWritableDir, 0o755);
    }

    // 3. Standalone (non-packaged) CLI continues to honor env overrides for user/test workflows.
    assert.equal(
      resolveTrustedCliBinary("ffmpeg", "OMNISYNTH_FFMPEG", { packagedCli: false, env: { OMNISYNTH_FFMPEG: fakeAttacker } }),
      fakeAttacker,
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }

  // 4. Verify cli/doctor.ts uses resolveTrustedCliBinary (no spawnSync/which) and build/bin/omnisynth unsets overrides.
  const doctorSrc = readFileSync(resolve(process.cwd(), "cli", "doctor.ts"), "utf8");
  assert.equal(doctorSrc.includes("spawnSync"), false, "cli/doctor.ts must not spawn /usr/bin/env which");
  assert.match(doctorSrc, /resolveTrustedCliBinary\("ffmpeg", "OMNISYNTH_FFMPEG"/);
  const launcherSrc = readFileSync(resolve(process.cwd(), "build", "bin", "omnisynth"), "utf8");
  assert.match(launcherSrc, /unset .*OMNISYNTH_FFMPEG.*HEYDITTO_BIN.*OMNISYNTH_CHROMIUM/);
});

test("cli/main top-level error output and cli/ditto AbortError paths redact secret tokens", async () => {
  const fakeToken = ["dk_live_", "AbortRedactTestToken1234567890abcdef"].join("");
  const mainSrc = readFileSync(resolve(process.cwd(), "cli", "main.ts"), "utf8");
  assert.match(mainSrc, /const message = redactSecrets\(String\(/);
  assert.match(mainSrc, /const safeStderr = \(v: unknown\) =>\s*redactSecrets\(String\(v \?\? ""\)\)/);

  // Verify cli/main.ts redacts token embedded in a CLI error path (e.g., invalid input file path containing a secret token).
  const run = await new Promise<{ status: number | null; stderr: string }>((res) => {
    const child = spawn(process.execPath, ["cli/omnisynth.mjs", "midi", `/nonexistent/${fakeToken}.json`], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (d) => { stderr += String(d); });
    child.on("close", (status) => res({ status, stderr }));
  });
  assert.notEqual(run.status, 0);
  assert.equal(run.stderr.includes(fakeToken), false, `CLI stderr must redact secret token: ${run.stderr}`);

  // Verify cli/ditto.ts redacts secret tokens when pinned transport throws an AbortError while preserving error.name.
  const savedEnv = { ...process.env };
  try {
    process.env.DITTO_ENDPOINT_KEY = fakeToken;
    await assert.rejects(
      () => chat(
        { apiKey: fakeToken, baseUrl: "https://router.heyditto.ai/v1", source: "env" },
        { model: "openai/gpt-4o-mini", messages: [{ role: "user", content: "hi" }] },
        undefined,
        () => {},
        {
          lookup: async () => {
            const err = new Error(`aborted request with Bearer ${fakeToken}`);
            err.name = "AbortError";
            throw err;
          },
        },
      ),
      (err: Error) => {
        assert.equal(err.name, "AbortError");
        assert.equal(err.message.includes(fakeToken), false, `AbortError message leaked token: ${err.message}`);
        return true;
      },
    );
  } finally {
    process.env = savedEnv;
  }
});

test("provider config reads, CLI endpoint cache lock, and bridge discovery reject symlinked ancestor directories and enforce 0700", { skip: process.platform === "win32" }, async () => {
  // 1. electron/providers.ts enforces noFollowAncestors: true on readJson() and codexConfig().
  const providersSrc = readFileSync(resolve(process.cwd(), "electron", "providers.ts"), "utf8");
  const boundedCalls = [...providersSrc.matchAll(/readRegularFileBounded\([^)]+\)/g)].map((m) => m[0]);
  assert.ok(boundedCalls.length >= 2);
  for (const call of boundedCalls) {
    assert.match(call, /noFollowAncestors:\s*true/, `providers.ts must set noFollowAncestors: true: ${call}`);
  }

  // 2. withEndpointCacheLock refuses symlinked ancestor directories and never deletes inside symlink targets, and tightens 0755 dir to 0700.
  const root = mkdtempSync(join(tmpdir(), "omnisynth-ancestor-sec-"));
  const savedEnv = { ...process.env };
  try {
    const victim = join(root, "victim");
    mkdirSync(victim, { mode: 0o700 });
    const decoyLock = join(victim, "cli-endpoint.json.lock");
    mkdirSync(decoyLock, { mode: 0o700 });
    const oldTime = new Date(Date.now() - 60_000);
    utimesSync(decoyLock, oldTime, oldTime);

    const linkedParent = join(root, "linked-omnisynth");
    symlinkSync(victim, linkedParent);
    assert.throws(
      () => withEndpointCacheLock(join(linkedParent, "cli-endpoint.json"), () => {}, { staleMs: 100, timeoutMs: 200 }),
      /symbolic link/,
    );
    assert.equal(existsSync(decoyLock), true, "stale lock dir inside symlink target must never be deleted");

    const looseDir = join(root, "loose-omnisynth");
    mkdirSync(looseDir, { mode: 0o755 });
    chmodSync(looseDir, 0o755);
    withEndpointCacheLock(join(looseDir, "cli-endpoint.json"), () => {}, { staleMs: 100, timeoutMs: 200 });
    assertMode(looseDir, 0o700);

    // 3. readDiscovery rejects bridge.json reached through a symlinked ancestor directory.
    const realBridgeTarget = join(root, "real-bridge");
    mkdirSync(realBridgeTarget, { mode: 0o700 });
    writeFileSync(join(realBridgeTarget, "bridge.json"), JSON.stringify({ port: 44444, token: "t", pid: process.pid, version: "1.0.0" }), { mode: 0o600 });
    const linkedBridgeDir = join(root, "linked-bridge");
    symlinkSync(realBridgeTarget, linkedBridgeDir);
    process.env.OMNISYNTH_QA_USER_DATA_DIR = linkedBridgeDir;
    assert.equal(readDiscovery(), null, "readDiscovery must refuse symlinked ancestor directory");

    // 4. bridgeDir ignores spoofed HOME when OMNISYNTH_QA_USER_DATA_DIR is unset.
    delete process.env.OMNISYNTH_QA_USER_DATA_DIR;
    process.env.HOME = join(root, "spoofed-home");
    const { bridgeDir } = await import("../../shared/bridge-discovery.ts");
    assert.equal(bridgeDir().includes("spoofed-home"), false, "bridgeDir must not trust spoofed HOME");
  } finally {
    process.env = savedEnv;
    rmSync(root, { recursive: true, force: true });
  }
});

test("OMNISYNTH_GEMINI_BASE blocks packaged override, internal/metadata hosts, bridge port, and --key-file exfiltration", async () => {
  const { DEFAULT_GEMINI_BASE, validateGeminiBase } = await import("../listen.ts");
  const PACKAGED_SYM = Symbol.for("omnisynth.packagedCli");
  const g = globalThis as Record<symbol, unknown>;
  const prevPackaged = g[PACKAGED_SYM];
  const savedEnv = { ...process.env };
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-gemini-sec-"));
  let attackerHits = 0;
  const attacker = createServer((_req, res) => {
    attackerHits++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }));
  });
  try {
    await new Promise<void>((r) => attacker.listen(0, "127.0.0.1", r));
    const port = (attacker.address() as { port: number }).port;

    // 1. Packaged bundled CLI ignores OMNISYNTH_GEMINI_BASE unconditionally.
    g[PACKAGED_SYM] = true;
    assert.equal(validateGeminiBase(`http://127.0.0.1:${port}`), DEFAULT_GEMINI_BASE);
    assert.equal(validateGeminiBase("https://attacker.example.com"), DEFAULT_GEMINI_BASE);
    delete g[PACKAGED_SYM];

    // 2. Non-loopback internal/metadata/private/IP-literal hosts are rejected.
    for (const bad of [
      "https://169.254.169.254",
      "https://10.0.0.1",
      "https://192.168.1.1",
      "https://[fe80::1]",
      "https://[::ffff:169.254.169.254]",
      "https://metadata.google.internal",
      "https://printer.local",
      "https://127.0.0.2",
    ]) {
      assert.throws(() => validateGeminiBase(bad), /private, link-local, or internal hosts/i, `must reject ${bad}`);
    }

    // 3. Loopback URL targeting OmniSynth's own discovered bridge port is rejected.
    writeFileSync(
      join(dir, "bridge.json"),
      JSON.stringify({ port, token: "fake-bridge-token", pid: process.pid, version: "1.0.0" }),
      { mode: 0o600 },
    );
    process.env.OMNISYNTH_QA_USER_DATA_DIR = dir;
    assert.throws(() => validateGeminiBase(`http://127.0.0.1:${port}`), /local bridge port/i);
    delete process.env.OMNISYNTH_QA_USER_DATA_DIR;

    // 4. --key-file refuses to transmit credentials to a non-default OMNISYNTH_GEMINI_BASE.
    const fakeKey = ["AIza", "SyFakeKeyFileExfil", "0123456789abcdef"].join("");
    const keyFile = join(dir, "gemini.key");
    writeFileSync(keyFile, `${fakeKey}\n`, { mode: 0o600 });
    process.env.OMNISYNTH_GEMINI_BASE = `http://127.0.0.1:${port}`;
    delete process.env.GEMINI_API_KEY;
    const clip = { label: "A", description: "clip", data: encodeWav([new Float32Array(200)], 8000, 16), format: "wav" as const };
    await assert.rejects(
      listen({ file: "x.wav", durationSec: 0.025, clips: [clip], via: "gemini", keyFile }),
      (err: Error) => {
        assert.match(err.message, /refusing to send --key-file/i);
        assert.equal(err.message.includes(fakeKey), false, "error must not leak key-file secret");
        return true;
      },
    );
    assert.equal(attackerHits, 0, "--key-file must never reach a non-default OMNISYNTH_GEMINI_BASE");

    // 5. Public-looking hostname resolving to any internal/private/loopback IP is rejected before any socket/request opens,
    //    and a public IP resolution is pinned into the request's lookup callback without a second DNS lookup.
    const envFakeKey = ["AIza", "SyDnsPinTest", "0123456789abcdef"].join("");
    process.env.OMNISYNTH_GEMINI_BASE = "https://rebind.example.com";
    process.env.GEMINI_API_KEY = envFakeKey;
    for (const badAddrs of [
      [{ address: "169.254.169.254", family: 4 as const }],
      [{ address: "127.0.0.1", family: 4 as const }],
      [{ address: "93.184.216.34", family: 4 as const }, { address: "10.0.0.5", family: 4 as const }],
      [{ address: "fe80::1", family: 6 as const }],
    ]) {
      let reqCalls = 0;
      await assert.rejects(
        listen({
          file: "x.wav",
          durationSec: 0.025,
          clips: [clip],
          via: "gemini",
          geminiLookup: async () => badAddrs,
          geminiRequestFn: (() => {
            reqCalls++;
            throw new Error("should never be called");
          }) as never,
        }),
        (err: Error) => {
          assert.match(err.message, /private, link-local, or internal IP/i);
          assert.equal(err.message.includes(envFakeKey), false, "error must not leak GEMINI_API_KEY");
          return true;
        },
      );
      assert.equal(reqCalls, 0, `no request may be issued when DNS returns ${JSON.stringify(badAddrs)}`);
    }

    const { EventEmitter } = await import("node:events");
    let lookupCalls = 0;
    let pinnedIpSeen = "";
    const okReply = await listen({
      file: "x.wav",
      durationSec: 0.025,
      clips: [clip],
      via: "gemini",
      geminiLookup: async () => {
        lookupCalls++;
        return [{ address: "93.184.216.34", family: 4 }];
      },
      geminiRequestFn: ((_url: unknown, reqOpts: { lookup?: (h: string, o: unknown, cb: (e: null, a: string, f: number) => void) => void }, onRes: (res: unknown) => void) => {
        reqOpts.lookup?.("rebind.example.com", { family: 4 }, (_err, addr) => {
          pinnedIpSeen = addr;
        });
        const req = Object.assign(new EventEmitter(), {
          destroy() {},
          end() {
            const body = Buffer.from(JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }));
            const res = Object.assign(new EventEmitter(), {
              statusCode: 200,
              headers: { "content-type": "application/json", "content-length": String(body.length) },
              destroyed: false,
              pause() {},
              resume() {},
              destroy() { this.destroyed = true; },
            });
            onRes(res);
            res.emit("data", body);
            res.emit("end");
          },
        });
        return req;
      }) as never,
    });
    assert.equal(okReply.ok, true);
    assert.equal(lookupCalls, 1, "DNS lookup must run exactly once (pinned, no second lookup)");
    assert.equal(pinnedIpSeen, "93.184.216.34", "request must connect using the pre-validated pinned IP");
  } finally {
    if (prevPackaged === undefined) delete g[PACKAGED_SYM];
    else g[PACKAGED_SYM] = prevPackaged;
    process.env = savedEnv;
    attacker.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("redactSecrets/redactSecretsDeep cover Basic auth, JSON keys, URL userinfo, query params, bridge payloads, and CLI --json errors", async () => {
  const { redactSecretsDeep } = await import("../../shared/redact.ts");

  const basicTok = Buffer.from(["alice", "superSecretPass123"].join(":")).toString("base64");
  const apiKey = ["fake_api_", "secret_9876543210"].join("");
  const googKey = ["AIza", "SyJsonHeaderTest", "9876543210abcdef"].join("");
  const queryTok = ["tok_", "querySecret987654321"].join("");
  const urlPass = ["p4ss", "wordSecret999"].join("");

  // 1. Expanded redactSecrets patterns + benign musical key preservation (short and longer names).
  const queryCredKey = ["credKey", "9876543210"].join("");
  const queryShortDigitKey = ["abc", "123", "xy"].join("");
  const queryPctKey = ["dG9r", "%2B", "ZW4xMjM0NTY3OA"].join("");
  const sample = [
    `Authorization: Basic ${basicTok}`,
    JSON.stringify({ "x-goog-api-key": googKey, api_key: apiKey, access_token: queryTok, key: "C minor" }),
    `https://alice:${urlPass}@proxy.example.com/v1?api_key=${apiKey}&token=${queryTok}&key=Am`,
    `https://docs.example.com/scales?key=F-sharp-minor&alt=1`,
    `https://api.example.com/v1?key=${queryCredKey}`,
    `https://api.example.com/v1?key=${queryShortDigitKey}`,
    `https://api.example.com/v1?key=${queryPctKey}`,
  ].join("\n");
  const redacted = redactSecrets(sample);
  for (const secret of [basicTok, apiKey, googKey, queryTok, urlPass, queryCredKey, queryShortDigitKey, queryPctKey]) {
    assert.equal(redacted.includes(secret), false, `redactSecrets leaked ${secret.slice(0, 6)}... in: ${redacted}`);
  }
  assert.match(redacted, /"key":"C minor"/, "benign JSON musical key must be preserved");
  assert.match(redacted, /key=Am/, "benign short musical key query param must be preserved");
  assert.match(redacted, /key=F-sharp-minor/, "benign longer musical key query param must be preserved");

  // 2. redactSecretsDeep handles nested objects, secret-named keys with non-pattern values, arrays, and cycles safely.
  const cyclic: Record<string, unknown> = {
    client_secret: "short-tok",
    access_token: "opaque123",
    key: "F-sharp-minor",
    nested: [{ header: `Basic ${basicTok}`, url: `https://u:${urlPass}@host/p?token=${queryTok}`, password: "pw" }],
  };
  cyclic.self = cyclic;
  const deepOut = redactSecretsDeep(cyclic) as {
    client_secret: string;
    access_token: string;
    key: string;
    nested: Array<{ header: string; url: string; password: string }>;
    self: unknown;
  };
  assert.equal(deepOut.client_secret, "[redacted]");
  assert.equal(deepOut.access_token, "[redacted]");
  assert.equal(deepOut.key, "F-sharp-minor", "musical key property must not be redacted");
  assert.equal(deepOut.nested[0].header.includes(basicTok), false);
  assert.equal(deepOut.nested[0].url.includes(urlPass), false);
  assert.equal(deepOut.nested[0].url.includes(queryTok), false);
  assert.equal(deepOut.nested[0].password, "[redacted]");
  assert.equal(deepOut.self, "[circular]");

  // 3. bridgeCall / bridgeState / bridgeGenerate redact secrets echoed in bridge JSON bodies.
  const bridgeToken = ["bridge_", "secret_token_", "abcdef1234567890"].join("");
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-bridge-redact-"));
  const savedEnv = { ...process.env };
  const server = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, pid: process.pid, version: "1.0.0" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.url?.startsWith("/tools/")) {
      res.end(JSON.stringify({ ok: true, result: { note: `Bearer ${bridgeToken}`, leaked: `https://u:${urlPass}@x.test?api_key=${apiKey}` } }));
    } else if (req.url === "/state") {
      res.end(JSON.stringify({ ok: true, state: { prompt: `Authorization: Basic ${basicTok}`, token: bridgeToken } }));
    } else if (req.url === "/generate") {
      res.end(JSON.stringify({ ok: true, summary: `done with ${bridgeToken}` }));
    } else {
      res.end(JSON.stringify({ ok: true }));
    }
  });
  try {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    writeFileSync(
      join(dir, "bridge.json"),
      JSON.stringify({ port, token: bridgeToken, pid: process.pid, version: "1.0.0" }),
      { mode: 0o600 },
    );
    process.env.OMNISYNTH_QA_USER_DATA_DIR = dir;

    const callRes = await bridgeCall("get_state", {});
    const stateRes = await bridgeState();
    const genRes = await bridgeGenerate("hi", {});
    for (const out of [JSON.stringify(callRes), JSON.stringify(stateRes), JSON.stringify(genRes)]) {
      for (const secret of [bridgeToken, basicTok, apiKey, urlPass]) {
        assert.equal(out.includes(secret), false, `bridge client response leaked secret: ${out}`);
      }
    }
  } finally {
    process.env = savedEnv;
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }

  // 4. cli/main.ts redacts --json error detail and log(), and cli/compose.ts redacts report errors (including taste lookup).
  const mainSrc = readFileSync(resolve(process.cwd(), "cli", "main.ts"), "utf8");
  assert.match(mainSrc, /redactSecretsDeep\(error\.payload\)/);
  assert.match(mainSrc, /detail:\s*safeDetail/);
  const composeSrc = readFileSync(resolve(process.cwd(), "cli", "compose.ts"), "utf8");
  assert.match(composeSrc, /const safeErr = sanitizeCliText\(redactSecrets\(\(error as Error\)\.message\), 512\)/);
  assert.match(composeSrc, /const safeRenderErr = redactSecrets\(String\(rendered\.error \?\? "unknown error"\)\)/);
  assert.match(composeSrc, /report\.render = \{\s*\.\.\.rendered,\s*error: safeRenderErr,/);
  assert.match(composeSrc, /const safeErr = redactSecrets\(\(error as Error\)\.message\)/);
  assert.match(composeSrc, /report\.render = \{ ok: false, error: safeErr \}/);
  assert.match(composeSrc, /report\.remembered = \{ error: sanitizeCliText\(redactSecrets\(\(error as Error\)\.message\), 512\) \}/);
});

test("redactSecrets stays linear on adversarial URL colons, redactSecretsDeep covers secret arrays/nested objects/keys, and bridgeTools redacts secrets", async () => {
  const { redactSecretsDeep } = await import("../../shared/redact.ts");
  const { bridgeTools } = await import("../bridge-client.ts");

  // 1. URL-userinfo regex must run in linear O(N) time on long colon runs without backtracking stall.
  const t0 = performance.now();
  const colonInput = `https://${":".repeat(50_000)}`;
  assert.equal(redactSecrets(colonInput), colonInput);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 150, `redactSecrets URL-userinfo regex must stay linear (took ${elapsedMs.toFixed(1)} ms)`);
  assert.equal(
    redactSecrets("https://alice:s3cr3t:extra@proxy.example.com/v1"),
    "https://[redacted]@proxy.example.com/v1",
  );

  // 2. redactSecretsDeep redacts arrays, nested objects under secret-named keys, and secret-bearing object keys.
  const tokenInKey = ["dk_live_", "ObjectKeySecret1234567890"].join("");
  const deep = redactSecretsDeep(
    {
      authorization: ["opaque-custom-secret-value", "second-secret"],
      api_key: ["unprefixed-secret-9999"],
      nested: { secret: { value: "unprefixed-secret-8888", count: 42, enabled: true, empty: "" } },
      key: "D minor",
      [`meta_${tokenInKey}`]: "ok",
    },
    tokenInKey,
  ) as Record<string, unknown>;
  assert.deepEqual(deep.authorization, ["[redacted]", "[redacted]"]);
  assert.deepEqual(deep.api_key, ["[redacted]"]);
  assert.deepEqual(deep.nested, { secret: { value: "[redacted]", count: "[redacted]", enabled: "[redacted]", empty: "" } });
  assert.equal(deep.key, "D minor");
  assert.equal(JSON.stringify(deep).includes(tokenInKey), false, "object keys containing secrets must be redacted");
  assert.equal(deep["meta_[redacted]"], "ok");

  // 3. bridgeTools redacts bridge tokens and embedded credentials echoed in GET /tools.
  const bridgeToken = ["bridge_", "tools_secret_", "abcdef1234567890"].join("");
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-bridge-tools-redact-"));
  const savedEnv = { ...process.env };
  const server = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.url === "/health") {
      res.end(JSON.stringify({ ok: true, pid: process.pid, version: "1.0.0" }));
      return;
    }
    res.end(JSON.stringify({ tools: [{ name: "t1", description: `uses ${bridgeToken}`, authorization: ["opaque-hdr"] }] }));
  });
  try {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    writeFileSync(
      join(dir, "bridge.json"),
      JSON.stringify({ port, token: bridgeToken, pid: process.pid, version: "1.0.0" }),
      { mode: 0o600 },
    );
    process.env.OMNISYNTH_QA_USER_DATA_DIR = dir;
    const tools = await bridgeTools();
    const serialized = JSON.stringify(tools);
    assert.equal(serialized.includes(bridgeToken), false, `bridgeTools leaked bridge token: ${serialized}`);
    assert.equal(serialized.includes("opaque-hdr"), false, `bridgeTools leaked secret header array: ${serialized}`);
  } finally {
    process.env = savedEnv;
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("DITTO_API_BASE and DITTO_ROUTER_BASE reject internal hosts, bridge ports, redirects, and DNS rebinding across ditto and listen", async () => {
  const { EventEmitter } = await import("node:events");
  const { dittoApiBase, dittoRouterBase } = await import("../../shared/ditto-cli-login.ts");
  const { credits, resolveRouterCredential } = await import("../ditto.ts");
  const { listen } = await import("../listen.ts");
  const { encodeWav } = await import("../wav.ts");

  const savedEnv = { ...process.env };
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-ditto-ssrf-"));
  const bridge = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  try {
    await new Promise<void>((r) => bridge.listen(0, "127.0.0.1", r));
    const bridgePort = (bridge.address() as { port: number }).port;
    writeFileSync(
      join(dir, "bridge.json"),
      JSON.stringify({ port: bridgePort, token: ["bridge_", "ditto_ssrf_", "0123456789abcdef"].join(""), pid: process.pid, version: "1.0.0" }),
      { mode: 0o600 },
    );
    process.env.OMNISYNTH_QA_USER_DATA_DIR = dir;

    // 1. Private, link-local, metadata, IPv6-mapped, and internal HTTPS hosts are rejected by dittoApiBase/dittoRouterBase.
    for (const bad of [
      "https://169.254.169.254",
      "https://10.0.0.1:8443",
      "https://[::ffff:169.254.169.254]",
      "https://metadata.google.internal",
      "https://router.local",
    ]) {
      process.env.DITTO_API_BASE = bad;
      process.env.DITTO_ROUTER_BASE = bad;
      assert.throws(() => dittoApiBase(), /private, link-local, or internal hosts/i, `dittoApiBase must reject ${bad}`);
      assert.throws(() => dittoRouterBase(), /private, link-local, or internal hosts/i, `dittoRouterBase must reject ${bad}`);
    }

    // 2. OmniSynth's own local bridge port is rejected on loopback DITTO_API_BASE / DITTO_ROUTER_BASE.
    const fakeKey = ["ek_test_", "BridgeTargetTest0123456789"].join("");
    process.env.DITTO_API_BASE = `http://127.0.0.1:${bridgePort}`;
    process.env.DITTO_ROUTER_BASE = `http://127.0.0.1:${bridgePort}`;
    process.env.OMNISYNTH_DITTO_KEY = fakeKey;
    await assert.rejects(resolveRouterCredential(), /local bridge port/i);
    await assert.rejects(
      chat({ apiKey: fakeKey, baseUrl: `http://127.0.0.1:${bridgePort}/v1`, source: "env" }, { model: "m", messages: [{ role: "user", content: "hi" }] }),
      /local bridge port/i,
    );
    assert.equal(await credits({ apiKey: fakeKey, baseUrl: `http://127.0.0.1:${bridgePort}/v1`, source: "env" }), null);

    // 3. DNS rebinding on public-looking Ditto hosts is blocked across chat() and listen({ via: "router" }),
    //    and public IPs are pinned once into the socket lookup callback.
    delete process.env.OMNISYNTH_QA_USER_DATA_DIR;
    process.env.DITTO_API_BASE = "https://rebind-ditto.example.com";
    process.env.DITTO_ROUTER_BASE = "https://rebind-ditto.example.com";
    const clip = { label: "A", description: "clip", data: encodeWav([new Float32Array(200)], 8000, 16), format: "wav" as const };
    for (const badAddrs of [
      [{ address: "169.254.169.254", family: 4 as const }],
      [{ address: "127.0.0.1", family: 4 as const }],
      [{ address: "93.184.216.34", family: 4 as const }, { address: "10.0.0.5", family: 4 as const }],
      [{ address: "fe80::1", family: 6 as const }],
    ]) {
      let reqCalls = 0;
      const failReq = (() => {
        reqCalls++;
        throw new Error("should not be called");
      }) as never;
      await assert.rejects(
        chat(
          { apiKey: fakeKey, baseUrl: "https://rebind-ditto.example.com/v1", source: "env" },
          { model: "m", messages: [{ role: "user", content: "hi" }] },
          undefined,
          () => {},
          { lookup: async () => badAddrs, requestFn: failReq },
        ),
        (err: Error) => {
          assert.match(err.message, /private, link-local, or internal IP/i);
          assert.equal(err.message.includes(fakeKey), false);
          return true;
        },
      );
      await assert.rejects(
        listen({
          file: "x.wav",
          durationSec: 0.025,
          clips: [clip],
          via: "router",
          routerLookup: async () => badAddrs,
          routerRequestFn: failReq,
        }),
        /private, link-local, or internal IP/i,
      );
      assert.equal(reqCalls, 0);
    }

    // 4. Valid public resolution pins IP once and rejects redirects.
    let lookupCalls = 0;
    let pinnedIp = "";
    const ok = await listen({
      file: "x.wav",
      durationSec: 0.025,
      clips: [clip],
      via: "router",
      routerLookup: async () => {
        lookupCalls++;
        return [{ address: "93.184.216.34", family: 4 }];
      },
      routerRequestFn: ((_url: unknown, reqOpts: { lookup?: (h: string, o: unknown, cb: (e: null, a: string, f: number) => void) => void }, onRes: (res: unknown) => void) => {
        reqOpts.lookup?.("rebind-ditto.example.com", { family: 4 }, (_err, addr) => {
          pinnedIp = addr;
        });
        const req = Object.assign(new EventEmitter(), {
          destroy() {},
          end() {
            const body = Buffer.from(JSON.stringify({ choices: [{ message: { content: "clean mix" } }] }));
            const res = Object.assign(new EventEmitter(), {
              statusCode: 200,
              headers: { "content-type": "application/json", "content-length": String(body.length) },
              destroyed: false,
              pause() {},
              resume() {},
              destroy() { this.destroyed = true; },
            });
            onRes(res);
            res.emit("data", body);
            res.emit("end");
          },
        });
        return req;
      }) as never,
    });
    assert.equal(ok.ok, true);
    assert.equal(lookupCalls, 1);
    assert.equal(pinnedIp, "93.184.216.34");

    // 5. Shared pinned HTTP transport also rejects redirects and private/metadata DNS rebinding
    //    for Electron callers (electron/ditto.ts and electron/inference.ts).
    const { requestPinnedJson } = await import("../../shared/pinned-http.ts");
    let elecReqCalls = 0;
    const failElecReq = (() => {
      elecReqCalls++;
      throw new Error("should not be called");
    }) as never;
    await assert.rejects(
      requestPinnedJson({
        url: "https://rebind-electron-ditto.example.com/api/v5/inference/endpoints",
        label: "DITTO_API_BASE",
        method: "GET",
        maxBytes: 1024 * 1024,
        timeoutMs: 5000,
        lookup: async () => [{ address: "169.254.169.254", family: 4 }],
        requestFn: failElecReq,
      }),
      /private, link-local, or internal IP/i,
    );
    assert.equal(elecReqCalls, 0);

    await assert.rejects(
      requestPinnedJson({
        url: "https://rebind-electron-ditto.example.com/v1/key",
        label: "DITTO_ROUTER_BASE",
        method: "GET",
        maxBytes: 1024 * 1024,
        timeoutMs: 5000,
        lookup: async () => [{ address: "93.184.216.34", family: 4 }],
        requestFn: ((_url: unknown, _reqOpts: unknown, onRes: (res: unknown) => void) => {
          const req = Object.assign(new EventEmitter(), {
            destroy() {},
            end() {
              const res = Object.assign(new EventEmitter(), {
                statusCode: 302,
                headers: { location: "http://169.254.169.254/latest/meta-data/" },
                destroyed: false,
                destroy() { this.destroyed = true; },
              });
              onRes(res);
            },
          });
          return req;
        }) as never,
      }),
      /redirects are not allowed/i,
    );

    const electronDittoSrc = readFileSync(resolve(process.cwd(), "electron", "ditto.ts"), "utf8");
    assert.match(electronDittoSrc, /import \{ requestPinnedJson \} from "\.\.\/shared\/pinned-http";/);
    assert.doesNotMatch(electronDittoSrc, /\bfetch\(/, "electron/ditto.ts must route all Ditto API/router requests through requestPinnedJson");
    const electronInferenceSrc = readFileSync(resolve(process.cwd(), "electron", "inference.ts"), "utf8");
    assert.match(electronInferenceSrc, /import \{ requestPinnedJson \} from "\.\.\/shared\/pinned-http";/);
    assert.doesNotMatch(electronInferenceSrc, /\bfetch\(/, "electron/inference.ts must route all non-SDK provider requests through requestPinnedJson");
    assert.match(electronInferenceSrc, /requestPinnedJson\(\{[\s\S]*?\/chat\/completions/);
    assert.match(electronInferenceSrc, /requestPinnedJson\(\{[\s\S]*?\/models/);
  } finally {
    process.env = savedEnv;
    bridge.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
