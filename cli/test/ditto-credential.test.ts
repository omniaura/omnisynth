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

test("an existing OmniSynth endpoint is reused only when it serves the requested model", async () => {
  const env = { ...process.env };
  const realFetch = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-cred-"));
  const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
  try {
    delete process.env.OMNISYNTH_DITTO_KEY;
    process.env.DITTO_API_KEY = ACCOUNT_KEY;
    process.env.XDG_CONFIG_HOME = dir;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ url, body });
      if (url.endsWith("/api/v5/inference/endpoints") && !body) return Response.json({ endpoints: [{ id: "e1", slug: "omnisynth-abcd", name: "OmniSynth", model: "other/model" }] });
      if (url.endsWith("/api/v5/inference/endpoints") && body) return Response.json({ id: "e2", slug: body.slug, name: "OmniSynth", model: body.model });
      if (url.includes("/endpoints/e2/keys")) return Response.json({ key: "ek_for_e2" });
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;
    const cred = await resolveRouterCredential(() => {}, "wanted/model");
    assert.equal(cred.apiKey, "ek_for_e2");
    const created = calls.find((c) => c.url.endsWith("/api/v5/inference/endpoints") && c.body);
    assert.equal(created?.body?.model, "wanted/model", "a new endpoint is created for the requested model");
    assert.ok(!calls.some((c) => c.url.includes("/endpoints/e1/keys")), "the other model's endpoint is not reused");
  } finally {
    globalThis.fetch = realFetch;
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an endpoint whose list entry omits its privacy flags is reused only if this CLI provisioned it", async () => {
  const env = { ...process.env };
  const realFetch = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-cred-"));
  let created = 0;
  let minted = 0;
  const endpoints: Array<Record<string, unknown>> = [{ id: "stranger", slug: "omnisynth-zzzz", name: "OmniSynth", model: "wanted/model" }];
  try {
    delete process.env.OMNISYNTH_DITTO_KEY;
    process.env.DITTO_API_KEY = ACCOUNT_KEY;
    process.env.XDG_CONFIG_HOME = dir;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      if (url.endsWith("/api/v5/inference/endpoints") && !body) return Response.json({ endpoints });
      if (url.endsWith("/api/v5/inference/endpoints") && body) {
        created++;
        // The list will report it without modelMode / recordEnabled.
        endpoints.push({ id: "mine", slug: body.slug, name: "OmniSynth", model: body.model });
        return Response.json({ id: "mine", slug: body.slug, name: "OmniSynth", model: body.model });
      }
      if (url.includes("/endpoints/mine/keys")) {
        minted++;
        return Response.json({ key: "ek_mine", id: "k1" });
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;
    const first = await resolveRouterCredential(() => {}, "wanted/model");
    assert.equal(first.apiKey, "ek_mine", "an unknown endpoint without privacy flags is not assumed private");
    const second = await resolveRouterCredential(() => {}, "wanted/model");
    assert.equal(second.apiKey, "ek_mine");
    assert.equal(created, 1, "the CLI's own endpoint is reused, not re-provisioned");
    assert.equal(minted, 1, "its cached key is reused, not re-minted");
  } finally {
    globalThis.fetch = realFetch;
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  }
});
