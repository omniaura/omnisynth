import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildAuthHeaders, DittoError, refused, request, safeBack } from "./account";

test("the account's token is only ever sent to Ditto", async () => {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response(); }) as unknown as typeof fetch;
  try {
    for (const url of ["https://openrouter.ai/api/v1/models", "http://127.0.0.1:11434/v1/models", "https://api.heyditto.ai.evil.example/token"])
      await assert.rejects(request(url), /Only Ditto/);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = real; }
});

test("a Ditto outage is not taken for an ended sign-in", () => {
  assert.deepEqual([400, 401, 429, 500, 503].map((status) => refused(new DittoError(status))), [true, true, false, false, false]);
  assert.equal(refused(new TypeError("offline")), false);
});

test("safeBack rejects control characters, tab/newline origin escapes, and callback paths", () => {
  assert.equal(safeBack("/project/#p=abc"), "/project/#p=abc");
  assert.equal(safeBack("/studio?a=1#b"), "/studio?a=1#b");
  for (const bad of [
    "/\t/evil.example",
    "/\n/evil.example",
    "/\r/evil.example",
    "/\x00/evil.example",
    "/\tcallback?code=1",
    "/callback",
    "/callback?code=1",
    "/callback/extra",
    "/foo/../callback",
    "//evil.example",
    "/\\evil.example",
    "https://evil.example/x",
    "",
    null,
    42,
  ]) {
    assert.equal(safeBack(bad), "/", `expected safeBack(${JSON.stringify(bad)}) to return "/"`);
  }
});

test("buildAuthHeaders preserves Headers instances and overrides lowercase authorization headers", () => {
  const fromHeaders = buildAuthHeaders(new Headers({ "Content-Type": "application/json", authorization: "Bearer spoofed" }), "real-tok");
  assert.equal(fromHeaders.get("content-type"), "application/json");
  assert.equal(fromHeaders.get("authorization"), "Bearer real-tok");

  const fromRecord = buildAuthHeaders({ authorization: "Bearer spoofed", "X-Test": "1" }, "real-tok");
  assert.equal(fromRecord.get("x-test"), "1");
  assert.equal(fromRecord.get("authorization"), "Bearer real-tok");

  const fromTuples = buildAuthHeaders([["Content-Type", "application/json"], ["authorization", "Bearer spoofed"]], "real-tok");
  assert.equal(fromTuples.get("content-type"), "application/json");
  assert.equal(fromTuples.get("authorization"), "Bearer real-tok");

  const src = readFileSync(join(process.cwd(), "src", "web", "account.ts"), "utf8");
  assert.match(src, /readBoundedResponseJson<unknown>\(response,\s*MAX_AUTH_RESPONSE_BYTES\)/);
  assert.match(src, /params\.getAll\("iss"\)\.length > 1/);
  assert.match(src, /try \{ history\.replaceState\(null, "", safeBack\(pending\?\.back\)\); \}\s*catch \{ history\.replaceState\(null, "", "\/"\); \}/);
});
