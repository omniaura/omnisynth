import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { redactSecrets } from "../../shared/redact.ts";
import { decodeAudioFile } from "../analyze.ts";
import { chat, redact, resolveRouterCredential, saveMemory, searchTaste } from "../ditto.ts";
import { sanitizedChildEnv } from "../env.ts";
import { encodeClip, listen } from "../listen.ts";
import { stemPaths } from "../mixcheck.ts";
import { encodeWav } from "../wav.ts";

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
    assert.equal(statSync(cacheFile).mode & 0o777, 0o600);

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

    assert.throws(() => decodeAudioFile(dummyInput));
    const analyzeArgs = readFileSync(argsOut, "utf8").trim().split("\n");
    const analyzeEnv = readFileSync(envOut, "utf8");
    const wlIdx = analyzeArgs.indexOf("-protocol_whitelist");
    assert.ok(wlIdx >= 0 && analyzeArgs[wlIdx + 1] === "file", `analyze ffmpeg must pass -protocol_whitelist file: ${JSON.stringify(analyzeArgs)}`);
    for (const key of ["DITTO_API_KEY=", "GEMINI_API_KEY=", "AWS_SECRET_ACCESS_KEY=", "GOOGLE_APPLICATION_CREDENTIALS="]) {
      assert.equal(analyzeEnv.includes(key), false, `analyze ffmpeg must not inherit ${key}`);
    }

    // Also verify listen's encodeClip strips secrets and passes -protocol_whitelist file.
    encodeClip([new Float32Array(100)], 8000);
    const listenArgs = readFileSync(argsOut, "utf8").trim().split("\n");
    const listenEnv = readFileSync(envOut, "utf8");
    const lwlIdx = listenArgs.indexOf("-protocol_whitelist");
    assert.ok(lwlIdx >= 0 && listenArgs[lwlIdx + 1] === "file", `listen ffmpeg must pass -protocol_whitelist file: ${JSON.stringify(listenArgs)}`);
    assert.equal(listenEnv.includes("GEMINI_API_KEY="), false);
    assert.equal(listenEnv.includes("DITTO_API_KEY="), false);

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
    const mockBin = join(dir, "mock-heyditto.mjs");
    const argvFile = join(dir, "argv.json");
    writeFileSync(
      mockBin,
      `#!${process.execPath}\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)));\nprocess.stdout.write(JSON.stringify({ memories: [], id: "m1" }));\n`,
    );
    chmodSync(mockBin, 0o755);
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
