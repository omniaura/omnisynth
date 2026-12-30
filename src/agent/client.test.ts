import assert from "node:assert/strict";
import { test } from "node:test";
import { chat, listModels, setBrowserKey } from "./client";

test("chat() redacts the request's original token even when cleared or rotated before the response fails", async () => {
  const realFetch = globalThis.fetch;
  const realWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {};
  const original = "sk-or-v1-" + "originalSecretTokenValue123456";
  const rotated = "sk-or-v1-" + "rotatedSecretTokenValue987654";

  try {
    // Case 1: HTTP error body echoes the original token after the key is cleared mid-flight.
    setBrowserKey("openrouter", original);
    globalThis.fetch = (async () => {
      setBrowserKey("openrouter", "");
      return new Response(`bad request for token ${original}`, { status: 400 });
    }) as unknown as typeof fetch;

    await assert.rejects(
      chat({ provider: "openrouter", model: "test/model", messages: [{ role: "user", content: "hi" }] }),
      (err: Error) => {
        assert.equal(err.message.includes(original), false, `leaked original token: ${err.message}`);
        assert.match(err.message, /HTTP 400/);
        return true;
      },
    );

    // Case 2: fetch throws an error containing the original token after key rotates mid-flight.
    setBrowserKey("openrouter", original);
    globalThis.fetch = (async () => {
      setBrowserKey("openrouter", rotated);
      throw new Error(`network failure while sending ${original} before ${rotated}`);
    }) as unknown as typeof fetch;

    await assert.rejects(
      chat({ provider: "openrouter", model: "test/model", messages: [{ role: "user", content: "hi" }] }),
      (err: Error) => {
        assert.equal(err.message.includes(original), false, `leaked original token: ${err.message}`);
        assert.equal(err.message.includes(rotated), false, `leaked rotated token: ${err.message}`);
        return true;
      },
    );
  } finally {
    setBrowserKey("openrouter", "");
    globalThis.fetch = realFetch;
    if (realWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = realWindow;
  }
});

test("listModels() redacts the request's original token even when cleared mid-flight", async () => {
  const realFetch = globalThis.fetch;
  const realWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {};
  const original = "tok-ditto-" + "modelsOriginalSecretValue123456";

  try {
    setBrowserKey("ditto", original);
    globalThis.fetch = (async () => {
      setBrowserKey("ditto", "");
      throw new Error(`connect error using ${original}`);
    }) as unknown as typeof fetch;

    await assert.rejects(
      listModels("ditto"),
      (err: Error) => {
        assert.equal(err.message.includes(original), false, `leaked original token: ${err.message}`);
        assert.match(err.message, /\/models failed:/);
        return true;
      },
    );
  } finally {
    setBrowserKey("ditto", "");
    globalThis.fetch = realFetch;
    if (realWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = realWindow;
  }
});
