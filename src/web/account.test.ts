import assert from "node:assert/strict";
import { test } from "node:test";
import { request } from "./account";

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
