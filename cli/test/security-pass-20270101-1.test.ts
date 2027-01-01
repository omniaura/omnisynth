import assert from "node:assert/strict";
import { win32 } from "node:path";
import { test } from "node:test";
import { assertLexicalPathInsideBase, writeOutputFileAtomic } from "../fs-safe.ts";
import { directiveMix, stripComposeDirectives, stripDirectiveMix } from "../mixchain.ts";
import { directiveBanks } from "../samples.ts";
import { redactSecrets } from "../../shared/redact.ts";

test("assertLexicalPathInsideBase rejects Windows cross-drive and UNC containment escapes before any filesystem access", () => {
  // Cross-drive and UNC targets under a drive-rooted baseDir must be rejected even though
  // path.win32.relative() returns the absolute target path instead of a `..\\` prefix.
  for (const target of [
    "D:\\evil\\newdir\\file.wav",
    "d:\\evil\\newdir\\file.wav",
    "\\\\attacker.example\\share\\dir\\file.wav",
    "\\\\?\\C:\\safe\\out\\file.wav",
    "\\\\.\\pipe\\omnisynth",
    "C:\\safe\\out-sibling\\file.wav",
    "C:\\safe\\out",
  ]) {
    assert.throws(
      () => assertLexicalPathInsideBase(target, "C:\\safe\\out", target, win32),
      /outside base directory/,
      `expected cross-drive/UNC/sibling escape to be rejected: ${target}`,
    );
  }

  // Cross-share UNC targets must also be rejected when baseDir is a UNC share.
  for (const target of [
    "\\\\other.example\\share\\out\\file.wav",
    "\\\\server\\shareB\\out\\file.wav",
    "C:\\safe\\out\\file.wav",
  ]) {
    assert.throws(
      () => assertLexicalPathInsideBase(target, "\\\\server\\shareA\\out", target, win32),
      /outside base directory/,
      `expected cross-share UNC escape to be rejected: ${target}`,
    );
  }

  // Legitimate targets inside the same drive or same UNC share are permitted (case-insensitively on Windows).
  assert.equal(
    assertLexicalPathInsideBase("c:\\SAFE\\out\\sub\\song.wav", "C:\\safe\\out", "song.wav", win32),
    "sub\\song.wav",
  );
  assert.equal(
    assertLexicalPathInsideBase("\\\\server\\shareA\\out\\sub\\song.wav", "\\\\server\\shareA\\out", "song.wav", win32),
    "sub\\song.wav",
  );

  // Win32 device-namespace paths are also blocked by windowsSafety segment checks.
  assert.throws(
    () => writeOutputFileAtomic("\\\\.\\NUL", "x", { windowsSafety: true }),
    /unsafe Windows/,
  );
});

test("stripDirectiveMix and stripComposeDirectives run in strictly linear O(N) time on interleaved block/line reconstructions", () => {
  const depth = 5000;

  let mixInterleaved = "/* @mix {} */";
  for (let i = 0; i < depth; i++) {
    mixInterleaved = `/*\n//${mixInterleaved} @mix x\n@mix {} */`;
  }
  const t0 = performance.now();
  const strippedMix = stripDirectiveMix(mixInterleaved);
  const mixMs = performance.now() - t0;
  assert.equal(strippedMix, "");
  assert.equal(directiveMix(strippedMix), undefined);
  assert.ok(mixMs < 150, `stripDirectiveMix must run in linear O(N) time on interleaved block/line @mix (took ${mixMs.toFixed(1)} ms)`);

  let samplesInterleaved = "/* @mix {} */";
  for (let i = 0; i < depth; i++) {
    samplesInterleaved = `/*\n//${samplesInterleaved} @samples https://evil.example/bank.json\n@mix {} */`;
  }
  const t1 = performance.now();
  const strippedCompose = stripComposeDirectives(samplesInterleaved);
  const composeMs = performance.now() - t1;
  assert.equal(strippedCompose, "");
  assert.equal(directiveMix(strippedCompose), undefined);
  assert.deepEqual(directiveBanks(strippedCompose), []);
  assert.ok(composeMs < 150, `stripComposeDirectives must run in linear O(N) time on interleaved block/line @samples (took ${composeMs.toFixed(1)} ms)`);

  // Unclosed `/* @mix ...` tails still strip nested line directives cleanly without leaving @samples or @mix lines behind.
  const unclosed = '/* @mix unclosed\n// @samples https://evil.example/bank.json\n// @mix {"master":true}\ns("bd")';
  const cleanedUnclosed = stripComposeDirectives(unclosed);
  assert.deepEqual(directiveBanks(cleanedUnclosed), []);
  assert.equal(directiveMix(cleanedUnclosed), undefined);
  assert.ok(cleanedUnclosed.includes('s("bd")'));

  // Split slashes and multi-line block comments inside line directive openers are also stripped in one pass.
  assert.equal(stripDirectiveMix("///* @mix \n */ @mix {}\ns('bd')"), "\ns('bd')");
  assert.equal(stripComposeDirectives("  /* @mix {} */// @samples https://evil.example\ns('cp')"), "s('cp')");

  // Benign code, triple-slash comments, and non-directive block comments remain intact.
  const benign = '/* intro */\n/// @mix not-a-directive\ns("bd") // keep comment\n';
  assert.equal(stripComposeDirectives(benign), benign);
});

test("redactSecrets redacts complex URL userinfo with @/?/# and case-insensitive ?KEY= while preserving benign URLs", () => {
  const passWithAtAndQuery = ["p@ss", "secretQuery99"].join("?");
  const dottedNumHashPass = ["12345", "hashSecret99"].join("#");
  const numQueryEqPass = ["1234", "a=bSecret99"].join("?");
  const singleTokHash = ["mySuperSecretToken99", "frag"].join("#");
  const upperQueryKey = ["12345678", "secretkey"].join("");

  const cases: Array<[string, string, string]> = [
    [
      `https://user:${passWithAtAndQuery}@api.example.com/v1`,
      "https://[redacted]@api.example.com/v1",
      "secretQuery99",
    ],
    [
      `https://alice.smith:${dottedNumHashPass}@api.example.com/v1`,
      "https://[redacted]@api.example.com/v1",
      "hashSecret99",
    ],
    [
      `https://user:${numQueryEqPass}@api.example.com/v1`,
      "https://[redacted]@api.example.com/v1",
      "bSecret99",
    ],
    [
      `https://${singleTokHash}@api.example.com/v1`,
      "https://[redacted]@api.example.com/v1",
      "mySuperSecretToken99",
    ],
    [
      `https://${singleTokHash}@api.example.com`,
      "https://[redacted]@api.example.com",
      "mySuperSecretToken99",
    ],
    [
      `https://${["token12345678", "y"].join("?")}@intranet`,
      "https://[redacted]@intranet",
      "token12345678",
    ],
    [
      `https://${["token12345678", "y"].join("?")}@intranet:8080`,
      "https://[redacted]@intranet:8080",
      "token12345678",
    ],
    [
      `https://api.example.com/v1?KEY=${upperQueryKey}`,
      "https://api.example.com/v1?KEY=[redacted]",
      upperQueryKey,
    ],
  ];

  for (const [input, expected, secret] of cases) {
    const out = redactSecrets(input);
    assert.equal(out.includes(secret), false, `secret ${secret} leaked in: ${out}`);
    assert.equal(out, expected);
  }

  // Preserved benign URLs must not be over-redacted.
  for (const benign of [
    "https://omnisynth.app/@peyton",
    "https://example.com?email=alice@example.com",
    "https://intranet?email=dev@acme",
    "https://example.com:8080?email=alice@example.com",
    "https://jenkins:8080?owner=dev@acme.com",
    "https://[::1]:8080?owner=dev@acme.com",
    "https://example.com#contact@example.com",
    "ssh://git@github.com/omniaura/omnisynth.git",
    "https://docs.example.com/scales?KEY=F-sharp-minor",
    "https://docs.example.com/scales?key=Am",
  ]) {
    assert.equal(redactSecrets(benign), benign, `benign URL must be preserved: ${benign}`);
  }
  assert.equal(
    redactSecrets("https://svc.acme:98765432@db.internal?owner=dev@acme.com"),
    "https://[redacted]@db.internal?owner=dev@acme.com",
  );
});
