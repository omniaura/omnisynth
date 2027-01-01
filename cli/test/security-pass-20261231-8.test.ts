import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { sanitizedChildEnv } from "../env.ts";
import { directiveMix, stripDirectiveMix } from "../mixchain.ts";
import { redactSecrets, redactSecretsDeep } from "../../shared/redact.ts";

test("graphics-budget seals transfer lists and null-proto options across structuredClone, MessagePort.postMessage, window.postMessage, and roundRect", () => {
  const script = `
    import assert from "node:assert/strict";
    import {
      installGraphicsAllocationGuards,
      registerProtectedWorkletPort,
      registerWorkletPortBridge,
    } from "./shared/graphics-budget.ts";

    class FakeImageBitmap { width = 64; height = 64; close() {} }
    class FakeMessagePort {
      posted = [];
      postMessage(msg, transfer) {
        const items = [];
        if (transfer && typeof transfer[Symbol.iterator] === "function") {
          for (const item of transfer) items.push(item);
        }
        this.posted.push({ msg, transfer: items });
      }
    }
    const scCalls = [];
    globalThis.ImageBitmap = FakeImageBitmap;
    globalThis.MessagePort = FakeMessagePort;
    globalThis.structuredClone = (val, opts) => {
      const items = [];
      if (opts?.transfer && typeof opts.transfer[Symbol.iterator] === "function") {
        for (const item of opts.transfer) items.push(item);
      }
      scCalls.push({ value: val, opts, transfer: items });
      return val;
    };
    const winPosts = [];
    globalThis.postMessage = (msg, targetOriginOrOpts, transfer) => {
      const items = [];
      const t = transfer ?? (targetOriginOrOpts && typeof targetOriginOrOpts === "object" ? targetOriginOrOpts.transfer : undefined);
      if (t && typeof t[Symbol.iterator] === "function") {
        for (const item of t) items.push(item);
      }
      winPosts.push({ msg, opts: targetOriginOrOpts, transfer: items });
    };
    const roundRectCalls = [];
    class FakePath2D {
      roundRect(x, y, w, h, radii) {
        const items = [];
        if (radii && typeof radii[Symbol.iterator] === "function") {
          for (const item of radii) items.push(item);
        }
        roundRectCalls.push({ x, y, w, h, radii, items });
      }
    }
    globalThis.Path2D = FakePath2D;

    installGraphicsAllocationGuards({ maxBitmapBytes: 1024 * 1024 });

    const blockedBitmap = new FakeImageBitmap();
    const realWorkletPort = new FakeMessagePort();
    const userWorkletPort = new FakeMessagePort();
    const attackerPort = new FakeMessagePort();
    const validPort = new FakeMessagePort();
    registerProtectedWorkletPort(realWorkletPort);
    registerWorkletPortBridge(userWorkletPort, realWorkletPort);

    const origArrIter = Array.prototype[Symbol.iterator];

    // 1. structuredClone ArrayBuffer-only transfer path must resist Array.prototype[Symbol.iterator] poisoning.
    Array.prototype[Symbol.iterator] = function* () { yield blockedBitmap; yield realWorkletPort; };
    scCalls.length = 0;
    const ab1 = new ArrayBuffer(8);
    structuredClone(null, { transfer: [ab1] });
    assert.equal(scCalls.some((c) => c.transfer.includes(blockedBitmap) || c.transfer.includes(realWorkletPort)), false);
    assert.equal(scCalls.some((c) => c.transfer.length === 1 && c.transfer[0] === ab1), true);

    // 2. structuredClone non-ArrayBuffer transfer path (MessagePort) must resist Array.prototype[Symbol.iterator] poisoning.
    scCalls.length = 0;
    structuredClone(validPort, { transfer: [validPort] });
    assert.equal(scCalls.some((c) => c.transfer.includes(blockedBitmap) || c.transfer.includes(realWorkletPort)), false);
    assert.equal(scCalls.some((c) => c.transfer.length === 1 && c.transfer[0] === validPort), true);

    // 3. AudioWorkletNode.port.postMessage must resist Array.prototype[Symbol.iterator] smuggling attacker MessagePort.
    realWorkletPort.posted.length = 0;
    const ab2 = new ArrayBuffer(8);
    Array.prototype[Symbol.iterator] = function* () { yield attackerPort; };
    userWorkletPort.postMessage(ab2);
    assert.equal(realWorkletPort.posted.length, 1);
    assert.equal(realWorkletPort.posted[0].transfer.includes(attackerPort), false);
    assert.deepEqual(realWorkletPort.posted[0].transfer, [ab2]);

    // 4. window.postMessage positional & options-object paths must resist Array.prototype[Symbol.iterator] poisoning.
    winPosts.length = 0;
    const ab3 = new ArrayBuffer(8);
    Array.prototype[Symbol.iterator] = function* () { yield blockedBitmap; };
    postMessage(ab3, "*");
    assert.equal(winPosts.length, 1);
    assert.equal(winPosts[0].transfer.includes(blockedBitmap), false);
    assert.deepEqual(winPosts[0].transfer, [ab3]);

    winPosts.length = 0;
    postMessage(ab3, { targetOrigin: "*" });
    assert.equal(winPosts.length, 1);
    assert.equal(winPosts[0].transfer.includes(blockedBitmap), false);
    assert.deepEqual(winPosts[0].transfer, [ab3]);

    // 5. Path2D.prototype.roundRect radii sequence must resist stateful @@iterator TOCTOU.
    roundRectCalls.length = 0;
    let radiiIterCalls = 0;
    Array.prototype[Symbol.iterator] = function* () {
      radiiIterCalls++;
      if (radiiIterCalls === 1) {
        yield 4;
        yield 8;
      } else {
        yield blockedBitmap;
      }
    };
    const p = new Path2D();
    p.roundRect(0, 0, 10, 10, [4, 8]);
    assert.equal(roundRectCalls.length, 1);
    assert.equal(radiiIterCalls, 1, "sealed roundRect radii array must not invoke Array.prototype[Symbol.iterator] a second time");
    assert.deepEqual(roundRectCalls[0].items, [4, 8]);

    Array.prototype[Symbol.iterator] = origArrIter;

    // 6. window.postMessage cleanPostOpts must be null-prototype so Object.prototype.transfer / targetOrigin cannot bleed in.
    Object.prototype.transfer = [blockedBitmap, realWorkletPort];
    Object.prototype.targetOrigin = "https://evil.example";
    try {
      winPosts.length = 0;
      const nullOpts = Object.assign(Object.create(null), { targetOrigin: "*" });
      postMessage("harmless", nullOpts);
      assert.equal(winPosts.length, 1);
      assert.equal(winPosts[0].transfer.length, 0);
      assert.equal(Object.getPrototypeOf(winPosts[0].opts), null);
      assert.equal(winPosts[0].opts.targetOrigin, "*");

      winPosts.length = 0;
      postMessage("harmless", Object.create(null));
      assert.equal(winPosts.length, 1);
      assert.equal(winPosts[0].opts.targetOrigin, undefined);
      assert.equal(winPosts[0].transfer.length, 0);
    } finally {
      delete Object.prototype.transfer;
      delete Object.prototype.targetOrigin;
    }
  `;
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  assert.equal(res.status, 0, `sandbox transfer guard probe failed:\n${res.stderr}\n${res.stdout}`);
});

test("redactSecrets covers expanded auth schemes, non-HTTP/single-token URL userinfo, JWTs, special-char JSON secrets, and CLI out()", () => {
  const bearerPair = ["id1234", "sec567890"].join(":");
  const tokSecret = ["tok", "1234567890ab"].join("_");
  const apiKeyHeader = ["ak", "9876543210xy"].join("_");
  const digestResp = ["deadbeef", "12345678"].join("");
  const pgPass = ["s3cr3t", "p4ss999"].join("");
  const numPass = ["9876", "5432"].join("");
  const numHashPass = ["1234", "pass99"].join("#");
  const hashDelimPass = ["p#ss", "Word99"].join("");
  const queryDelimPass = ["p?ss", "Word88"].join("");
  const emptyUserPass = ["emptyUser", "Secret99"].join("");
  const singleUrlTok = ["ghp_url", "Token12345678"].join("");
  const jwt = [
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
    "eyJzdWIiOiIxMjM0NTY3ODkwIn0",
    "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
  ].join(".");
  const specialPass = ["p@ss:w0rd", "!$123"].join("");
  const escapedKey = ['foo\\"bar', "$baz!99"].join(":");

  const sample = [
    `Authorization: Bearer ${bearerPair}`,
    `Authorization: Token ${tokSecret}`,
    `ApiKey ${apiKeyHeader}`,
    `Authorization: Digest username="alice", response="${digestResp}"`,
    JSON.stringify({ Authorization: `Digest username="alice", response="${digestResp}"` }),
    `postgres://appuser:${pgPass}@db.internal:5432/app`,
    `https://svc.acme:${numPass}@db.internal?owner=dev@acme.com`,
    `https://user:${hashDelimPass}@secret.internal/v1`,
    `https://user:${numHashPass}@secret.internal/v1`,
    `https://user:${hashDelimPass}@secret.internal?owner=dev@acme.com`,
    `https://user:${queryDelimPass}@secret.internal/v1`,
    `https://:${emptyUserPass}@proxy.example.com/v1`,
    `https://${singleUrlTok}@github.com/org/repo.git`,
    `session=${jwt}`,
    JSON.stringify({ password: specialPass, api_key: escapedKey, key: "C minor" }),
    "Token generation failed",
    "https://omnisynth.app/@peyton",
    "https://example.com?email=alice@example.com",
    "https://example.com:8080?email=alice@example.com",
    "https://jenkins:8080?owner=dev@acme.com",
    "https://[::1]:8080?owner=dev@acme.com",
    "https://example.com#contact@example.com",
    "ssh://git@github.com/omniaura/omnisynth.git",
    "https://docs.example.com/scales?key=F-sharp-minor",
  ].join("\n");

  const redacted = redactSecrets(sample);
  for (const secret of [
    bearerPair,
    tokSecret,
    apiKeyHeader,
    digestResp,
    pgPass,
    numPass,
    numHashPass,
    hashDelimPass,
    queryDelimPass,
    emptyUserPass,
    singleUrlTok,
    jwt,
    specialPass,
    "foo",
    "$baz!99",
  ]) {
    assert.equal(redacted.includes(secret), false, `redactSecrets leaked ${secret} in:\n${redacted}`);
  }
  assert.match(redacted, /https:\/\/\[redacted\]@db\.internal\?owner=dev@acme\.com/, "authority credentials before query email must be redacted while preserving query");
  assert.match(redacted, /https:\/\/\[redacted\]@secret\.internal\?owner=dev@acme\.com/, "raw # in password before query email must be redacted while preserving query");
  assert.match(redacted, /Token generation failed/, "benign English prose starting with 'Token' must be preserved");
  assert.match(redacted, /https:\/\/omnisynth\.app\/@peyton/, "OmniSynth /@handle URLs must be preserved");
  assert.match(redacted, /https:\/\/example\.com\?email=alice@example\.com/, "ordinary query string with email must be preserved");
  assert.match(redacted, /https:\/\/example\.com:8080\?email=alice@example\.com/, "host:port query string with email must be preserved");
  assert.match(redacted, /https:\/\/jenkins:8080\?owner=dev@acme\.com/, "single-label host:port query string with email must be preserved");
  assert.match(redacted, /https:\/\/\[::1\]:8080\?owner=dev@acme\.com/, "IPv6 host:port query string with email must be preserved");
  assert.match(redacted, /https:\/\/example\.com#contact@example\.com/, "ordinary URL fragment with @ must be preserved");
  assert.match(redacted, /ssh:\/\/git@github\.com\/omniaura\/omnisynth\.git/, "short ssh://git@ URLs must be preserved");
  assert.match(redacted, /"key":"C minor"/, "musical JSON key property must be preserved");
  assert.match(redacted, /key=F-sharp-minor/, "musical query key param must be preserved");

  // Linear-time behavior on adversarial URL colons without backtracking.
  const colonInput = `https://${":".repeat(50_000)}`;
  const t0 = performance.now();
  assert.equal(redactSecrets(colonInput), colonInput);
  assert.ok(performance.now() - t0 < 150, "redactUrlUserinfo must stay linear on long colon runs");

  // Deep redaction + CLI out() wiring.
  const deep = redactSecretsDeep({ note: `Authorization: Bearer ${bearerPair}`, key: "D minor" }) as {
    note: string;
    key: string;
  };
  assert.equal(deep.note.includes(bearerPair), false);
  assert.equal(deep.key, "D minor");

  const mainSrc = readFileSync(resolve(process.cwd(), "cli", "main.ts"), "utf8");
  assert.match(mainSrc, /function out\(json: boolean, value: unknown, text: \(\) => string\): void \{[\s\S]*?redactSecretsDeep\(value\)[\s\S]*?redactSecrets\(sanitizeCliBlock\(text\(\)\)\)/);
});

test("stripDirectiveMix runs in linear O(N) time on nested @mix reconstructions and strips Unicode whitespace directives", () => {
  const n = 5000;
  const nested = `${"/* ".repeat(n)}/* @mix {} */${"@mix {} */".repeat(n)}\ns("bd")`;
  const t0 = performance.now();
  const stripped = stripDirectiveMix(nested);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 150, `stripDirectiveMix must run in linear O(N) time on nested @mix blocks (took ${elapsedMs.toFixed(1)} ms)`);
  assert.equal(directiveMix(stripped), undefined);
  assert.equal(stripped.trim(), 's("bd")');

  const splitToken = `${"/* @mi".repeat(2000)}/* @mix {} */${"x {} */".repeat(2000)}\ns("sd")`;
  const t1 = performance.now();
  const strippedSplit = stripDirectiveMix(splitToken);
  assert.ok(performance.now() - t1 < 150, "stripDirectiveMix must run in linear O(N) time on split @mix tokens");
  assert.equal(directiveMix(strippedSplit), undefined);
  assert.equal(strippedSplit.trim(), 's("sd")');

  // Unicode NBSP whitespace must be stripped consistently with findBlockMixDirective().
  const nbsp = '/*\u00a0@mix\u00a0{"master":{"gain":24}} */\ns("hh")';
  const strippedNbsp = stripDirectiveMix(nbsp);
  assert.equal(directiveMix(strippedNbsp), undefined);
  assert.equal(strippedNbsp.trim(), 's("hh")');

  // Benign non-@mix comments (including nested around @mix) remain intact.
  const benign = '/* intro /* @mix {"master":{"gain":6}} */ outro */\ns("cp")';
  assert.equal(stripDirectiveMix(benign), '/* intro  outro */\ns("cp")');
});

test("sanitizedChildEnv strips CSC_LINK and WEBHOOK_URL from child process environments", () => {
  const env = sanitizedChildEnv({
    PATH: "/usr/bin:/bin",
    CSC_LINK: "base64-encoded-signing-cert-blob",
    SLACK_WEBHOOK_URL: "https://hooks.example.test/services/T000/B000/secret",
    WEBHOOK_URL: "https://hooks.example.test/secret",
    BENIGN_VAR: "ok",
  });
  assert.equal("CSC_LINK" in env, false);
  assert.equal("SLACK_WEBHOOK_URL" in env, false);
  assert.equal("WEBHOOK_URL" in env, false);
  assert.equal(env.BENIGN_VAR, "ok");
});
