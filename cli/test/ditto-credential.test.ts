import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveRouterCredential } from "../ditto.ts";

const ACCOUNT_KEY = "dk_test_account_key_do_not_send_0123456789";

test("endpoint provisioning failure never falls back to the account key", async () => {
  const env = { ...process.env };
  const realFetch = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-cred-"));
  const sent: string[] = [];
  try {
    delete process.env.OMNISYNTH_DITTO_KEY;
    process.env.DITTO_API_KEY = ACCOUNT_KEY;
    process.env.XDG_CONFIG_HOME = dir; // no cached endpoint key
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      sent.push(`${String(input instanceof Request ? input.url : input)} ${JSON.stringify(init?.headers ?? {})}`);
      return new Response(`{"error":"boom ${ACCOUNT_KEY}"}`, { status: 500 });
    }) as typeof fetch;
    await assert.rejects(resolveRouterCredential(), (error: Error) => {
      assert.match(error.message, /heyditto login/);
      assert.match(error.message, /never sent to Ditto Router/);
      assert.ok(!error.message.includes(ACCOUNT_KEY), "error message leaks the account key");
      return true;
    });
    // Only the Ditto management API saw the account key; nothing went to the router.
    assert.ok(sent.length > 0);
    for (const s of sent) assert.doesNotMatch(s, /chat\/completions|\/v1\/key/);
  } finally {
    globalThis.fetch = realFetch;
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an explicit endpoint key is used as is", async () => {
  const env = { ...process.env };
  try {
    process.env.OMNISYNTH_DITTO_KEY = "ek_explicit";
    const cred = await resolveRouterCredential();
    assert.equal(cred.apiKey, "ek_explicit");
    assert.equal(cred.source, "OMNISYNTH_DITTO_KEY");
  } finally {
    process.env = env;
  }
});
