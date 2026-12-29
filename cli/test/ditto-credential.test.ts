import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chat, resolveRouterCredential } from "../ditto.ts";
import type { PinnedHttpOverrides } from "../pinned-http.ts";

const ACCOUNT_KEY = "dk_test_account_key_do_not_send_0123456789";

function mockPinnedHttp(
  handler: (input: { url: string; method: string; headers: Record<string, string>; body?: string }) => { status: number; body: string },
): PinnedHttpOverrides {
  return {
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    requestFn: ((
      url: URL,
      reqOpts: { method?: string; headers?: Record<string, string> },
      onRes: (res: unknown) => void,
    ) => {
      const req = Object.assign(new EventEmitter(), {
        destroy() {},
        end(chunk?: Buffer | string) {
          const bodyStr = chunk === undefined ? undefined : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
          const reply = handler({
            url: url.href,
            method: reqOpts.method ?? "GET",
            headers: reqOpts.headers ?? {},
            body: bodyStr,
          });
          const bodyBuf = Buffer.from(reply.body, "utf8");
          const res = Object.assign(new EventEmitter(), {
            statusCode: reply.status,
            headers: { "content-type": "application/json", "content-length": String(bodyBuf.length) },
            destroyed: false,
            pause() {},
            resume() {},
            destroy() {
              this.destroyed = true;
            },
          });
          onRes(res);
          if (!res.destroyed && bodyBuf.length > 0) res.emit("data", bodyBuf);
          if (!res.destroyed) res.emit("end");
        },
      });
      return req;
    }) as never,
  };
}

test("endpoint provisioning failure never falls back to the account key", async () => {
  const env = { ...process.env };
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-cred-"));
  const sent: string[] = [];
  try {
    delete process.env.OMNISYNTH_DITTO_KEY;
    process.env.DITTO_API_KEY = ACCOUNT_KEY;
    process.env.XDG_CONFIG_HOME = dir; // no cached endpoint key
    const http = mockPinnedHttp(({ url, headers }) => {
      sent.push(`${url} ${JSON.stringify(headers)}`);
      return { status: 500, body: `{"error":"boom ${ACCOUNT_KEY}"}` };
    });
    await assert.rejects(resolveRouterCredential(() => {}, undefined, http), (error: Error) => {
      assert.match(error.message, /heyditto login/);
      assert.match(error.message, /never sent to Ditto Router/);
      assert.ok(!error.message.includes(ACCOUNT_KEY), "error message leaks the account key");
      return true;
    });
    // Only the Ditto management API saw the account key; nothing went to the router.
    assert.ok(sent.length > 0);
    for (const s of sent) assert.doesNotMatch(s, /chat\/completions|\/v1\/key/);
  } finally {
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
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-cred-"));
  const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
  try {
    delete process.env.OMNISYNTH_DITTO_KEY;
    process.env.DITTO_API_KEY = ACCOUNT_KEY;
    process.env.XDG_CONFIG_HOME = dir;
    const http = mockPinnedHttp(({ url, body: rawBody }) => {
      const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : undefined;
      calls.push({ url, body });
      if (url.endsWith("/api/v5/inference/endpoints") && !body) {
        return { status: 200, body: JSON.stringify({ endpoints: [{ id: "e1", slug: "omnisynth-abcd", name: "OmniSynth", model: "other/model" }] }) };
      }
      if (url.endsWith("/api/v5/inference/endpoints") && body) {
        return { status: 200, body: JSON.stringify({ id: "e2", slug: body.slug, name: "OmniSynth", model: body.model }) };
      }
      if (url.includes("/endpoints/e2/keys")) return { status: 200, body: JSON.stringify({ key: "ek_for_e2" }) };
      return { status: 500, body: "unexpected" };
    });
    const cred = await resolveRouterCredential(() => {}, "wanted/model", http);
    assert.equal(cred.apiKey, "ek_for_e2");
    const created = calls.find((c) => c.url.endsWith("/api/v5/inference/endpoints") && c.body);
    assert.equal(created?.body?.model, "wanted/model", "a new endpoint is created for the requested model");
    assert.ok(!calls.some((c) => c.url.includes("/endpoints/e1/keys")), "the other model's endpoint is not reused");
  } finally {
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an endpoint whose list entry omits its privacy flags is reused only if this CLI provisioned it", async () => {
  const env = { ...process.env };
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-cred-"));
  let created = 0;
  let minted = 0;
  const endpoints: Array<Record<string, unknown>> = [{ id: "stranger", slug: "omnisynth-zzzz", name: "OmniSynth", model: "wanted/model" }];
  try {
    delete process.env.OMNISYNTH_DITTO_KEY;
    process.env.DITTO_API_KEY = ACCOUNT_KEY;
    process.env.XDG_CONFIG_HOME = dir;
    const http = mockPinnedHttp(({ url, body: rawBody }) => {
      const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : undefined;
      if (url.endsWith("/api/v5/inference/endpoints") && !body) return { status: 200, body: JSON.stringify({ endpoints }) };
      if (url.endsWith("/api/v5/inference/endpoints") && body) {
        created++;
        // The list will report it without modelMode / recordEnabled.
        endpoints.push({ id: "mine", slug: body.slug, name: "OmniSynth", model: body.model });
        return { status: 200, body: JSON.stringify({ id: "mine", slug: body.slug, name: "OmniSynth", model: body.model }) };
      }
      if (url.includes("/endpoints/mine/keys")) {
        minted++;
        return { status: 200, body: JSON.stringify({ key: "ek_mine", id: "k1" }) };
      }
      return { status: 500, body: "unexpected" };
    });
    const first = await resolveRouterCredential(() => {}, "wanted/model", http);
    assert.equal(first.apiKey, "ek_mine", "an unknown endpoint without privacy flags is not assumed private");
    const second = await resolveRouterCredential(() => {}, "wanted/model", http);
    assert.equal(second.apiKey, "ek_mine");
    assert.equal(created, 1, "the CLI's own endpoint is reused, not re-provisioned");
    assert.equal(minted, 1, "its cached key is reused, not re-minted");
  } finally {
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Pass 38: CLI Ditto endpoint key cache enforces API and Router origin binding on reuse, minting, and 401 revocation", async () => {
  const env = { ...process.env };
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-cred-origin-"));
  const seenUrls: string[] = [];
  const deletedUrls: string[] = [];
  try {
    delete process.env.OMNISYNTH_DITTO_KEY;
    delete process.env.DITTO_API_BASE;
    delete process.env.DITTO_ROUTER_BASE;
    process.env.DITTO_API_KEY = ACCOUNT_KEY;
    process.env.XDG_CONFIG_HOME = dir;

    // 1. Mint & cache a production endpoint key on default API + Router origins.
    const prodHttp = mockPinnedHttp(({ url, method, body }) => {
      seenUrls.push(`${method} ${url}`);
      if (method === "DELETE") {
        deletedUrls.push(url);
        return { status: 204, body: "" };
      }
      if (url === "https://api.heyditto.ai/api/v5/inference/endpoints" && !body) {
        return {
          status: 200,
          body: JSON.stringify({
            endpoints: [{ id: "e-prod", slug: "omnisynth-prod", name: "OmniSynth", model: "wanted/model", modelMode: "passthrough", recordEnabled: false }],
          }),
        };
      }
      if (url === "https://api.heyditto.ai/api/v5/inference/endpoints/e-prod/keys") {
        return { status: 200, body: JSON.stringify({ key: "ek_prod_secret", id: "k-prod" }) };
      }
      return { status: 500, body: "unexpected" };
    });
    const prodCred = await resolveRouterCredential(() => {}, "wanted/model", prodHttp);
    assert.equal(prodCred.apiKey, "ek_prod_secret");
    assert.equal(prodCred.baseUrl, "https://router.heyditto.ai/v1");

    // 2. Pointing DITTO_ROUTER_BASE at a local origin while DITTO_API_BASE stays default MUST refuse
    //    instead of leaking the cached production key or minting a new prod key for the custom router.
    process.env.DITTO_ROUTER_BASE = "http://127.0.0.1:18787";
    await assert.rejects(
      resolveRouterCredential(() => {}, "wanted/model", prodHttp),
      /non-default DITTO_ROUTER_BASE/,
      "must refuse default API key reuse/minting for non-default DITTO_ROUTER_BASE",
    );

    // 3. Pointing DITTO_API_BASE at a custom origin while DITTO_ROUTER_BASE stays default MUST also refuse.
    delete process.env.DITTO_ROUTER_BASE;
    process.env.DITTO_API_BASE = "http://127.0.0.1:18788";
    await assert.rejects(
      resolveRouterCredential(() => {}, "wanted/model", prodHttp),
      /without a matching DITTO_ROUTER_BASE/,
      "must refuse custom API key minting for default DITTO_ROUTER_BASE",
    );

    // 4. Setting BOTH custom origins must NOT reuse the cached production key AND must NOT revoke the
    //    production key against the custom API origin.
    process.env.DITTO_ROUTER_BASE = "http://127.0.0.1:18789";
    const customHttp = mockPinnedHttp(({ url, method, body }) => {
      seenUrls.push(`${method} ${url}`);
      if (method === "DELETE") {
        deletedUrls.push(url);
        return { status: 204, body: "" };
      }
      if (url === "http://127.0.0.1:18788/api/v5/inference/endpoints" && !body) {
        return {
          status: 200,
          body: JSON.stringify({
            endpoints: [{ id: "e-prod", slug: "omnisynth-prod", name: "OmniSynth", model: "wanted/model", modelMode: "passthrough", recordEnabled: false }],
          }),
        };
      }
      if (url === "http://127.0.0.1:18788/api/v5/inference/endpoints/e-prod/keys") {
        return { status: 200, body: JSON.stringify({ key: "ek_custom_only", id: "k-custom" }) };
      }
      return { status: 500, body: "unexpected" };
    });
    const customCred = await resolveRouterCredential(() => {}, "wanted/model", customHttp);
    assert.equal(customCred.apiKey, "ek_custom_only", "must mint fresh key for custom origin pair instead of reusing prod key");
    assert.equal(deletedUrls.length, 0, "must not revoke cached prod key against a different API origin");

    // 5. A 401 from a mismatched router origin in chat() must NOT revoke the cached key from another origin.
    const unauthHttp = mockPinnedHttp(({ url, method }) => {
      if (method === "DELETE") {
        deletedUrls.push(url);
        return { status: 204, body: "" };
      }
      return { status: 401, body: "unauthorized" };
    });
    await assert.rejects(
      chat({ ...customCred, baseUrl: "http://127.0.0.1:19999/v1" }, { model: "wanted/model", messages: [{ role: "user", content: "hi" }] }, undefined, () => {}, unauthHttp),
      /HTTP 401/,
    );
    assert.equal(deletedUrls.length, 0, "401 from mismatched router origin must not trigger key revocation");

    // 6. Pass 59: Same-origin path redirection must NOT reuse cached endpoint keys or the default heyditto CLI account key.
    process.env.DITTO_API_BASE = "http://127.0.0.1:18788/team-a";
    process.env.DITTO_ROUTER_BASE = "http://127.0.0.1:18789/team-a";
    const teamAHttp = mockPinnedHttp(({ url, method, body }) => {
      if (url === "http://127.0.0.1:18788/team-a/api/v5/inference/endpoints" && !body) {
        return {
          status: 200,
          body: JSON.stringify({
            endpoints: [{ id: "e-team-a", slug: "omnisynth-teama", name: "OmniSynth", model: "wanted/model", modelMode: "passthrough", recordEnabled: false }],
          }),
        };
      }
      if (url === "http://127.0.0.1:18788/team-a/api/v5/inference/endpoints/e-team-a/keys") {
        return { status: 200, body: JSON.stringify({ key: "ek_team_a_only", id: "k-team-a" }) };
      }
      if (url === "http://127.0.0.1:18788/team-a/api/v5/inference/endpoints/e-team-a/keys/k-team-a" && method === "DELETE") {
        return { status: 204, body: "" };
      }
      return { status: 500, body: "unexpected" };
    });
    const teamACred = await resolveRouterCredential(() => {}, "wanted/model", teamAHttp);
    assert.equal(teamACred.apiKey, "ek_team_a_only");

    // Switching DITTO_ROUTER_BASE to a different path on the SAME origin must NOT reuse ek_team_a_only.
    process.env.DITTO_ROUTER_BASE = "http://127.0.0.1:18789/other-tenant";
    let mintedForOtherTenant = false;
    const otherTenantHttp = mockPinnedHttp(({ url, method, body }) => {
      if (url === "http://127.0.0.1:18788/team-a/api/v5/inference/endpoints" && !body) {
        return {
          status: 200,
          body: JSON.stringify({
            endpoints: [{ id: "e-team-a", slug: "omnisynth-teama", name: "OmniSynth", model: "wanted/model", modelMode: "passthrough", recordEnabled: false }],
          }),
        };
      }
      if (url === "http://127.0.0.1:18788/team-a/api/v5/inference/endpoints/e-team-a/keys" && method === "POST") {
        mintedForOtherTenant = true;
        return { status: 200, body: JSON.stringify({ key: "ek_other_tenant", id: "k-other" }) };
      }
      if (method === "DELETE") return { status: 204, body: "" };
      return { status: 500, body: "unexpected" };
    });
    const otherCred = await resolveRouterCredential(() => {}, "wanted/model", otherTenantHttp);
    assert.equal(mintedForOtherTenant, true, "must not reuse cached endpoint key across same-origin router path change");
    assert.equal(otherCred.apiKey, "ek_other_tenant");

    // 7. 401 from a mismatched same-origin router path must NOT revoke the cached key,
    //    whereas 401 from the matching path-routed router base MUST revoke it.
    const pathDeletedUrls: string[] = [];
    const pathUnauthHttp = mockPinnedHttp(({ url, method }) => {
      if (method === "DELETE") {
        pathDeletedUrls.push(url);
        return { status: 204, body: "" };
      }
      return { status: 401, body: "unauthorized" };
    });
    await assert.rejects(
      chat({ ...otherCred, baseUrl: "http://127.0.0.1:18789/wrong-tenant/v1" }, { model: "wanted/model", messages: [{ role: "user", content: "hi" }] }, undefined, () => {}, pathUnauthHttp),
      /HTTP 401/,
    );
    assert.equal(pathDeletedUrls.length, 0, "401 from mismatched same-origin router path must not revoke cached key");

    await assert.rejects(
      chat({ ...otherCred, baseUrl: "http://127.0.0.1:18789/other-tenant/v1" }, { model: "wanted/model", messages: [{ role: "user", content: "hi" }] }, undefined, () => {}, pathUnauthHttp),
      /HTTP 401|could not get an OmniSynth endpoint key/,
    );
    assert.deepEqual(
      pathDeletedUrls,
      ["http://127.0.0.1:18788/team-a/api/v5/inference/endpoints/e-team-a/keys/k-other"],
      "401 from matching path-routed router base must revoke the rejected cached key",
    );

    // Non-root path on default production DITTO_API_BASE must NOT reuse ~/.config/heyditto/cli/config.json.
    delete process.env.DITTO_API_KEY;
    process.env.DITTO_API_BASE = "https://api.heyditto.ai/attacker-path";
    delete process.env.DITTO_ROUTER_BASE;
    mkdirSync(join(dir, "heyditto", "cli"), { recursive: true });
    writeFileSync(join(dir, "heyditto", "cli", "config.json"), JSON.stringify({ apiKey: ["dk", "cli", "prod", "secret"].join("_") }));
    process.env.DITTO_CONFIG_DIR = join(dir, "heyditto", "cli");
    await assert.rejects(
      resolveRouterCredential(() => {}, "wanted/model", pathUnauthHttp),
      /No Ditto credential/,
      "must not reuse production heyditto CLI account key when DITTO_API_BASE has a non-root path",
    );
  } finally {
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  }
});
