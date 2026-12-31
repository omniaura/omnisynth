import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { parseSafeBase64Attachment, sanitizeSuggestedFilename } from "../../electron/ipc-guard.ts";
import { wrapStrudelSamples } from "../../shared/strudel-sandbox.ts";

test("Pass 20261230-8: wrapStrudelSamples enforces allowedSameOriginPrefix and baseHref policy on note-map entries", async () => {
  const registered: unknown[] = [];
  const wrapped = wrapStrudelSamples(
    (map: unknown) => {
      registered.push(map);
      return Promise.resolve();
    },
    {
      baseHref: "http://127.0.0.1:4321/strudel/index.html",
      allowedSameOriginPrefix: "/strudel/",
    },
  );

  // Disallowed same-origin note-map entries (relative, absolute, protocol-relative, traversal, array, remote-base) must be rejected.
  for (const [label, sampleMap, baseUrl] of [
    ["root-relative note entry", { probe: { c3: "/health" } }, undefined],
    ["absolute same-origin note entry", { probe: { c3: "http://127.0.0.1:4321/hydra/index.html" } }, undefined],
    ["protocol-relative same-origin note entry", { probe: { c3: "//127.0.0.1:4321/health" } }, undefined],
    ["nested _base traversal note entry", { probe: { _base: "/strudel/", c3: "../hydra/index.html" } }, undefined],
    ["array traversal note entry", { probe: { c3: ["../health"] } }, undefined],
    ["absolute same-origin note entry with remote baseUrl", { probe: { c3: "http://127.0.0.1:4321/health" } }, "https://cdn.example/bank/"],
    ["credentialed HTTPS note entry", { probe: { c3: "https://user:pass@cdn.example/c3.wav" } }, undefined],
  ] as const) {
    assert.throws(
      () => wrapped(sampleMap, baseUrl),
      /outside the allowed asset path|embedded credentials/i,
      `expected wrapStrudelSamples to reject ${label}`,
    );
  }
  assert.equal(registered.length, 0, "no rejected note-map entries may reach rawSamples");

  // Remote JSON manifest containing a disallowed same-origin note-map entry must also be rejected.
  const server = createServer((_req, res) => {
    const port = (server.address() as AddressInfo).port;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ probe: { c3: `http://127.0.0.1:${port}/hydra/index.html` } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const wrappedRemote = wrapStrudelSamples(
      (map: unknown) => {
        registered.push(map);
        return Promise.resolve();
      },
      {
        baseHref: `http://127.0.0.1:${port}/strudel/index.html`,
        allowedSameOriginPrefix: "/strudel/",
        fetchRemoteSampleMapJson: true,
      },
    );
    await assert.rejects(
      () => wrappedRemote(`http://127.0.0.1:${port}/strudel/bank/strudel.json`),
      /outside the allowed asset path/i,
    );
    assert.equal(registered.length, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // Legitimate same-origin /strudel/ and external HTTPS note-map entries remain allowed.
  await wrapped({
    piano: { _base: "/strudel/samples/", c3: "c3.wav", d3: ["d3-1.wav", "d3-2.wav"] },
    rhodes: { c4: "https://cdn.example/rhodes/c4.wav" },
  });
  assert.equal(registered.length, 1);
});

test("Pass 20261230-8: parseSafeBase64Attachment bounds raw length before normalization and electron/main.ts enforces budget + agentsList cooldown", () => {
  // Huge whitespace-padded string exceeding maxDecodedBytes budget must be rejected immediately.
  const hugeWhitespace = " ".repeat(1_000_000) + "AAAA";
  assert.equal(parseSafeBase64Attachment(hugeWhitespace, 1024), null);
  assert.equal(parseSafeBase64Attachment("AAAA", 0), null);
  assert.equal(parseSafeBase64Attachment("AAAA", -5), null);
  assert.equal(parseSafeBase64Attachment("SGVsbG8=", 4), null, "5 decoded bytes must fail a 4-byte budget");
  assert.deepEqual(parseSafeBase64Attachment("SGVsbG8=", 5), { data: "SGVsbG8=", bytes: 5 });

  // Valid RFC 2045 MIME line-wrapped base64 within budget stays accepted.
  const rawBytes = Buffer.alloc(1024, 0x41);
  const b64 = rawBytes.toString("base64");
  const wrapped76 = b64.replace(/.{1,76}/g, "$&\r\n");
  assert.deepEqual(parseSafeBase64Attachment(wrapped76, 1024), { data: b64, bytes: 1024 });

  const mainSrc = readFileSync(join(process.cwd(), "electron", "main.ts"), "utf8");
  assert.match(
    mainSrc,
    /if \(bytes >= MAX_TOTAL_ATTACHMENT_BYTES\) return \[\];[\s\S]*?parseSafeBase64Attachment\(entry\.data,\s*MAX_TOTAL_ATTACHMENT_BYTES - bytes\)/,
    "parseAgentRun must short-circuit and pass remaining decoded-byte budget to parseSafeBase64Attachment",
  );
  assert.match(
    mainSrc,
    /lastAgentListRefreshAt[\s\S]*?ipcMain\.handle\(IPC\.agentsList/,
    "IPC.agentsList must enforce a refresh cooldown",
  );
});

test("Pass 20261230-8: project-wave passes maxLength directly to sanitizeSuggestedFilename without post-slicing", () => {
  const waveSrc = readFileSync(join(process.cwd(), "electron", "project-wave.ts"), "utf8");
  assert.doesNotMatch(
    waveSrc,
    /sanitizeSuggestedFilename\([^)]*\)\.slice\(/,
    "electron/project-wave.ts must pass maxLength to sanitizeSuggestedFilename instead of post-slicing",
  );

  // Verify sanitizeSuggestedFilename(..., "Song", 80) prevents trailing dots/spaces, DOS reserved names, and split surrogates.
  const conDots = sanitizeSuggestedFilename("CON" + ".".repeat(77) + "x", "Song", 80);
  assert.ok(!conDots.endsWith("."), `trailing dot must be stripped: ${JSON.stringify(conDots)}`);
  assert.match(conDots, /^CON file$/);

  const nulSpaces = sanitizeSuggestedFilename("NUL" + " ".repeat(77) + "x", "Song", 80);
  assert.ok(!nulSpaces.endsWith(" "), `trailing space must be stripped: ${JSON.stringify(nulSpaces)}`);
  assert.match(nulSpaces, /^NUL file$/);

  const emoji = sanitizeSuggestedFilename("a".repeat(79) + "🎵", "Song", 80);
  assert.equal(Array.from(emoji).length, 80);
  assert.ok(emoji.endsWith("🎵"), "surrogate pair must stay intact at the 80-codepoint boundary");
});
