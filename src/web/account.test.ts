import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { DittoError, buildAuthHeaders, clearStoredWork, createAccountRuntime, ownerKey, parseStoredSession, refused, request, safeBack, wipingKey } from "./account";
import { createFiles } from "./files";
import { chats } from "../lib/chats";
import { projectHistory } from "../lib/history";
import { createAutosave } from "../lib/autosave";
import { notifyStudioClear, notifyStudioEnter } from "../lib/site";

type StorageEvent = { key: string | null; newValue: string | null };

function createSharedBrowser() {
  const local = new Map<string, string>();
  const storageListeners = new Map<number, Set<(e: StorageEvent) => void>>();
  const channelListeners = new Map<number, Set<(e: { data: unknown }) => void>>();
  let nextTab = 1;

  function makeStorage(tabId: number, backing: Map<string, string>, broadcast: boolean) {
    return {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        backing.set(key, value);
        if (broadcast) {
          for (const [id, set] of storageListeners) {
            if (id !== tabId) for (const fn of [...set]) fn({ key, newValue: value });
          }
        }
      },
      removeItem: (key: string) => {
        const existed = backing.delete(key);
        if (broadcast && existed) {
          for (const [id, set] of storageListeners) {
            if (id !== tabId) for (const fn of [...set]) fn({ key, newValue: null });
          }
        }
      },
      key: (at: number) => [...backing.keys()][at] ?? null,
      get length() { return backing.size; },
    };
  }

  function createTab(opts: {
    sessionInit?: Record<string, string>;
    initialAnswer?: { params: URLSearchParams; pending: { state: string; verifier: string; at: number; back: string } | null } | null;
    fetch?: typeof fetch;
    deleteChats?: () => Promise<void>;
    deleteUnfinished?: () => Promise<void>;
    onEnter?: () => void;
    pauseTimeoutMs?: number;
  } = {}) {
    const tabId = nextTab++;
    const sessionMap = new Map<string, string>(Object.entries(opts.sessionInit ?? {}));
    const sListeners = new Set<(e: StorageEvent) => void>();
    const cListeners = new Set<(e: { data: unknown }) => void>();
    storageListeners.set(tabId, sListeners);
    channelListeners.set(tabId, cListeners);

    const navigated: string[] = [];
    let reloads = 0;
    let leaves = 0;

    const runtime = createAccountRuntime({
      isStudio: true,
      localStorage: makeStorage(tabId, local, true),
      sessionStorage: makeStorage(tabId, sessionMap, false),
      deleteChats: opts.deleteChats ?? (async () => {}),
      deleteUnfinished: opts.deleteUnfinished ?? (async () => {}),
      fetch: opts.fetch,
      storageEvents: {
        addEventListener: (_t, fn) => { sListeners.add(fn); },
        removeEventListener: (_t, fn) => { sListeners.delete(fn); },
      },
      createChannel: () => ({
        postMessage: (data) => {
          for (const [id, set] of channelListeners) {
            if (id !== tabId) for (const fn of [...set]) fn({ data });
          }
        },
        addEventListener: (_t, fn) => { cListeners.add(fn); },
        removeEventListener: (_t, fn) => { cListeners.delete(fn); },
        close: () => { cListeners.clear(); },
      }),
      initialAnswer: opts.initialAnswer ?? null,
      navigate: (url) => { navigated.push(url); },
      reload: () => { reloads++; },
      onLeave: () => { leaves++; },
      onEnter: opts.onEnter,
      pauseTimeoutMs: opts.pauseTimeoutMs,
    });

    return {
      runtime,
      sessionMap,
      navigated,
      reloads: () => reloads,
      leaves: () => leaves,
      dispose: () => {
        runtime.dispose();
        storageListeners.delete(tabId);
        channelListeners.delete(tabId);
      },
    };
  }

  return { local, createTab };
}

function fakeOAuthFetch(sub: string, handle = sub): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/token")) {
      return new Response(JSON.stringify({
        access_token: `tok-${sub}`,
        refresh_token: `ref-${sub}`,
        token_type: "Bearer",
        expires_in: 3600,
        scope: "openid profile artifacts:app credits:spend offline_access",
      }));
    }
    if (url.endsWith("/userinfo")) {
      return new Response(JSON.stringify({ sub, preferred_username: handle }));
    }
    return new Response(JSON.stringify({ ok: true }));
  }) as unknown as typeof fetch;
}

function oauthCallback(state = "state-1") {
  return {
    params: new URLSearchParams({ code: "code-1", state, iss: "https://api.heyditto.ai" }),
    pending: { state, verifier: "verifier-1", at: Date.now(), back: "/" },
  };
}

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

test("parseStoredSession rejects corrupted session records", () => {
  const valid = { token: "tok-123", refresh: "ref-123", expires: Date.now() + 60_000, scope: "artifacts:app", id: "user-a", handle: "alice" };
  assert.deepEqual(parseStoredSession(valid), valid);
  for (const bad of [
    null,
    [],
    "string",
    { ...valid, token: "" },
    { ...valid, token: "bad token\r\n" },
    { ...valid, expires: Number.NaN },
    { ...valid, expires: Number.POSITIVE_INFINITY },
    { ...valid, scope: 42 },
    { ...valid, scope: "" },
    { ...valid, scope: "credits:spend" },
    { ...valid, scope: "openid profile credits:spend" },
    { ...valid, id: "" },
    { ...valid, handle: 123 },
    { ...valid, refresh: "" },
  ]) {
    assert.equal(parseStoredSession(bad), null);
  }
});

test("clearStoredWork removes omnisynth.owner last and keeps it on mid-cleanup failure", () => {
  const removed: string[] = [];
  const data = new Map<string, string>([
    [ownerKey, "user-alice"],
    ["omnisynth.lastSession", "{\"name\":\"Secret\"}"],
    ["omnisynth.visuals", "osc(9).out()"],
    ["other.key", "keep"],
  ]);
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { removed.push(k); data.delete(k); },
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() { return data.size; },
  };
  clearStoredWork(storage);
  assert.equal(removed.at(-1), ownerKey);
  assert.deepEqual([...data.keys()], ["other.key"]);

  // If a prior removal throws, omnisynth.owner must still be intact.
  const partial = new Map<string, string>([
    [ownerKey, "user-alice"],
    ["omnisynth.lastSession", "{}"],
    ["omnisynth.visuals", "osc(9).out()"],
  ]);
  assert.throws(() => clearStoredWork({
    getItem: (k) => partial.get(k) ?? null,
    setItem: (k, v) => { partial.set(k, v); },
    removeItem: (k) => {
      if (k === "omnisynth.visuals") throw new Error("storage busy");
      partial.delete(k);
    },
    key: (i) => [...partial.keys()][i] ?? null,
    get length() { return partial.size; },
  }), /storage busy/);
  assert.equal(partial.get(ownerKey), "user-alice");
});

test("signing out in one tab immediately evicts other open tabs and blocks API/storage access", async () => {
  const browser = createSharedBrowser();
  const aliceSession = JSON.stringify({
    token: "tok-alice",
    refresh: "ref-alice",
    expires: Date.now() + 3_600_000,
    scope: "artifacts:app credits:spend",
    id: "user-alice",
    handle: "alice",
  });
  browser.local.set(ownerKey, "user-alice");
  browser.local.set("omnisynth.lastSession", "{\"name\":\"Alice Song\"}");

  let tab1Fetches = 0;
  const tab1 = browser.createTab({
    sessionInit: { "omnisynth.account": aliceSession },
    fetch: (async () => { tab1Fetches++; return new Response("{}"); }) as unknown as typeof fetch,
  });
  const tab2 = browser.createTab({
    sessionInit: { "omnisynth.account": aliceSession },
  });

  try {
    assert.equal(await tab1.runtime.arrive(), true);
    assert.equal(await tab2.runtime.arrive(), true);
    assert.equal(tab1.runtime.canPersist(), true);

    await tab2.runtime.signOut();

    // Tab 1 must be evicted immediately with sessionStorage cleared and persistence stopped.
    assert.equal(tab1.runtime.account.session(), null);
    assert.equal(tab1.sessionMap.has("omnisynth.account"), false);
    assert.equal(tab1.runtime.canPersist(), false);
    assert.equal(tab1.leaves(), 1);
    assert.deepEqual(tab1.navigated, ["/"]);
    await assert.rejects(tab1.runtime.request("https://api.heyditto.ai/app-artifacts/v1/files"), /sign-in has ended/i);
    assert.equal(tab1Fetches, 0);

    // Reloading another tab that still held Alice's sessionStorage must reject and clear it.
    const tab3 = browser.createTab({ sessionInit: { "omnisynth.account": aliceSession } });
    try {
      assert.equal(await tab3.runtime.arrive(), false);
      assert.equal(tab3.sessionMap.has("omnisynth.account"), false);
      assert.equal(tab3.runtime.account.session(), null);
    } finally {
      tab3.dispose();
    }
  } finally {
    tab1.dispose();
    tab2.dispose();
  }
});

test("switching accounts in one tab evicts another tab, while same-user sign-in keeps it alive", async () => {
  const browser = createSharedBrowser();
  const aliceSession = JSON.stringify({
    token: "tok-alice",
    expires: Date.now() + 3_600_000,
    scope: "artifacts:app credits:spend",
    id: "user-alice",
    handle: "alice",
  });
  browser.local.set(ownerKey, "user-alice");

  const tab1 = browser.createTab({ sessionInit: { "omnisynth.account": aliceSession } });
  const tabSameUser = browser.createTab({
    initialAnswer: oauthCallback("state-same"),
    fetch: fakeOAuthFetch("user-alice", "alice"),
  });
  try {
    assert.equal(await tab1.runtime.arrive(), true);
    assert.equal(await tabSameUser.runtime.arrive(), true);
    assert.equal(tab1.leaves(), 0);
    assert.equal(tab1.runtime.canPersist(), true);

    // Now Bob signs in on Tab 3 -> Tab 1 and Tab 2 (Alice) must be evicted immediately.
    const tabBob = browser.createTab({
      initialAnswer: oauthCallback("state-bob"),
      fetch: fakeOAuthFetch("user-bob", "bob"),
    });
    try {
      // `arrive()` triggers reload because owner switched from Alice -> Bob; let reload run without hanging.
      const arriving = tabBob.runtime.arrive();
      for (let i = 0; i < 50 && tabBob.reloads() === 0; i++) await new Promise((r) => setTimeout(r, 5));
      assert.equal(tabBob.reloads(), 1);
      assert.equal(browser.local.get(ownerKey), "user-bob");
      assert.equal(tab1.runtime.account.session(), null);
      assert.equal(tab1.runtime.canPersist(), false);
      assert.equal(tab1.leaves(), 1);
      assert.equal(tabSameUser.leaves(), 1);
      void arriving;
    } finally {
      tabBob.dispose();
    }
  } finally {
    tab1.dispose();
    tabSameUser.dispose();
  }
});

test("expired session keeps local persistence for the same user until another tab signs out", async () => {
  const browser = createSharedBrowser();
  const aliceSession = JSON.stringify({
    token: "tok-alice",
    expires: Date.now() + 3_600_000,
    scope: "artifacts:app",
    id: "user-alice",
    handle: "alice",
  });
  browser.local.set(ownerKey, "user-alice");

  const tab1 = browser.createTab({
    sessionInit: { "omnisynth.account": aliceSession },
    fetch: (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch,
  });
  const tab2 = browser.createTab({ sessionInit: { "omnisynth.account": aliceSession } });
  try {
    assert.equal(await tab1.runtime.arrive(), true);
    assert.equal(await tab2.runtime.arrive(), true);

    await assert.rejects(tab1.runtime.request("https://api.heyditto.ai/app-artifacts/v1/files"), /sign-in has ended/i);
    assert.equal(tab1.runtime.account.ended(), true);
    assert.equal(tab1.runtime.canPersist(), true, "same-user expired tab keeps local recovery slot active");

    await tab2.runtime.signOut();
    assert.equal(tab1.runtime.canPersist(), false, "cross-tab sign-out evicts even an expired tab");
    assert.equal(tab1.leaves(), 1);
    assert.deepEqual(tab1.navigated, ["/"]);
  } finally {
    tab1.dispose();
    tab2.dispose();
  }
});

test("arrive() wipes leftover omnisynth.* keys and reloads even when omnisynth.owner is missing", async () => {
  const browser = createSharedBrowser();
  // Simulate leftover keys without omnisynth.owner.
  browser.local.set("omnisynth.visuals", "// stale visuals");
  browser.local.set("omnisynth.strudel.code", "// stale strudel");

  const tab = browser.createTab({
    initialAnswer: oauthCallback("state-carol"),
    fetch: fakeOAuthFetch("user-carol", "carol"),
  });
  try {
    const arriving = tab.runtime.arrive();
    for (let i = 0; i < 50 && tab.reloads() === 0; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(tab.reloads(), 1);
    assert.equal(browser.local.get(ownerKey), "user-carol");
    assert.equal(browser.local.has("omnisynth.visuals"), false);
    assert.equal(browser.local.has("omnisynth.strudel.code"), false);
    void arriving;
  } finally {
    tab.dispose();
  }
});

test("failed forgetWork() during signOut() preserves session state instead of showing signed out", async () => {
  const browser = createSharedBrowser();
  const aliceSession = JSON.stringify({
    token: "tok-alice",
    expires: Date.now() + 3_600_000,
    scope: "artifacts:app",
    id: "user-alice",
    handle: "alice",
  });
  browser.local.set(ownerKey, "user-alice");
  browser.local.set("omnisynth.lastSession", "{\"name\":\"Keep\"}");

  const tab = browser.createTab({
    sessionInit: { "omnisynth.account": aliceSession },
    deleteChats: async () => { throw new Error("The chats in this browser could not be removed."); },
  });
  try {
    assert.equal(await tab.runtime.arrive(), true);
    await assert.rejects(tab.runtime.signOut(), /could not be removed/);
    assert.notEqual(tab.runtime.account.session(), null);
    assert.equal(tab.sessionMap.has("omnisynth.account"), true);
    assert.equal(tab.runtime.canPersist(), true);
    assert.equal(browser.local.get(ownerKey), "user-alice");
    assert.equal(tab.leaves(), 0);
  } finally {
    tab.dispose();
  }
});

test("cross-tab sign-out while arrive() awaits /userinfo or forgetWork() prevents restoring session", async () => {
  // Case 1: another tab signs out while /userinfo is in flight.
  {
    const browser = createSharedBrowser();
    const aliceSession = JSON.stringify({
      token: "tok-alice",
      expires: Date.now() + 3_600_000,
      scope: "artifacts:app",
      id: "user-alice",
      handle: "alice",
    });
    browser.local.set(ownerKey, "user-alice");

    let releaseUserInfo!: () => void;
    const userInfoStarted = new Promise<void>((resolve) => {
      // resolved inside fetch
      void resolve;
    });
    void userInfoStarted;
    let onUserInfo!: () => void;
    const userInfoHit = new Promise<void>((resolve) => { onUserInfo = resolve; });
    const userInfoGate = new Promise<void>((resolve) => { releaseUserInfo = resolve; });

    const tab1 = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
      initialAnswer: oauthCallback("state-race-1"),
      fetch: (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/token")) {
          return new Response(JSON.stringify({
            access_token: "tok-alice-new",
            token_type: "Bearer",
            expires_in: 3600,
            scope: "openid profile artifacts:app",
          }));
        }
        onUserInfo();
        await userInfoGate;
        return new Response(JSON.stringify({ sub: "user-alice", preferred_username: "alice" }));
      }) as unknown as typeof fetch,
    });
    const tab2 = browser.createTab({ sessionInit: { "omnisynth.account": aliceSession } });
    try {
      assert.equal(await tab2.runtime.arrive(), true);
      const arriving = tab1.runtime.arrive();
      await userInfoHit;
      await tab2.runtime.signOut();
      releaseUserInfo();
      assert.equal(await arriving, false);
      assert.equal(tab1.runtime.account.session(), null);
      assert.equal(tab1.runtime.canPersist(), false);
      assert.equal(browser.local.get(ownerKey), undefined);
    } finally {
      tab1.dispose();
      tab2.dispose();
    }
  }

  // Case 2: another tab signs out while forgetWork() is awaiting during account switch.
  {
    const browser = createSharedBrowser();
    const aliceSession = JSON.stringify({
      token: "tok-alice",
      expires: Date.now() + 3_600_000,
      scope: "artifacts:app",
      id: "user-alice",
      handle: "alice",
    });
    browser.local.set(ownerKey, "user-alice");

    let onForget!: () => void;
    let releaseForget!: () => void;
    const forgetHit = new Promise<void>((resolve) => { onForget = resolve; });
    const forgetGate = new Promise<void>((resolve) => { releaseForget = resolve; });

    const tab1 = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
      initialAnswer: oauthCallback("state-race-2"),
      fetch: fakeOAuthFetch("user-bob", "bob"),
      deleteChats: async () => { onForget(); await forgetGate; },
    });
    const tab2 = browser.createTab({ sessionInit: { "omnisynth.account": aliceSession } });
    try {
      assert.equal(await tab2.runtime.arrive(), true);
      const arriving = tab1.runtime.arrive();
      await forgetHit;
      await tab2.runtime.signOut();
      releaseForget();
      assert.equal(await arriving, false);
      assert.equal(tab1.runtime.account.session(), null);
      assert.equal(tab1.runtime.canPersist(), false);
      assert.equal(browser.local.get(ownerKey), undefined);
    } finally {
      tab1.dispose();
      tab2.dispose();
    }
  }
});

test("request() reports every token used via onToken, including refreshed tokens on 401 retry", async () => {
  const browser = createSharedBrowser();
  const aliceSession = JSON.stringify({
    token: "tok-initial",
    refresh: "ref-alice",
    expires: Date.now() + 3_600_000,
    scope: "artifacts:app credits:spend",
    id: "user-alice",
    handle: "alice",
  });
  browser.local.set(ownerKey, "user-alice");

  let routerCalls = 0;
  const tab = browser.createTab({
    sessionInit: { "omnisynth.account": aliceSession },
    fetch: (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/token")) {
        return new Response(JSON.stringify({
          access_token: "tok-refreshed",
          refresh_token: "ref-alice-2",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "artifacts:app credits:spend",
        }));
      }
      routerCalls++;
      return new Response("upstream error", { status: routerCalls === 1 ? 401 : 500 });
    }) as unknown as typeof fetch,
  });
  try {
    assert.equal(await tab.runtime.arrive(), true);
    const seen: string[] = [];
    const res = await tab.runtime.request("https://router.heyditto.ai/v1/chat/completions", { method: "POST" }, (tok) => seen.push(tok));
    assert.equal(res.status, 500);
    assert.deepEqual(seen, ["tok-initial", "tok-refreshed"]);
  } finally {
    tab.dispose();
  }
});

test("signOut() pauses other tabs during forgetWork() and resumes them if cleanup fails; arrive() evicts old-owner tabs before forgetWork()", async () => {
  // 1. signOut() pauses persistence and API requests in other tabs while forgetWork() is awaiting,
  //    and restores them if forgetWork() throws.
  {
    const browser = createSharedBrowser();
    const aliceSession = JSON.stringify({
      token: "tok-alice",
      expires: Date.now() + 3_600_000,
      scope: "artifacts:app",
      id: "user-alice",
      handle: "alice",
    });
    browser.local.set(ownerKey, "user-alice");

    let onForget!: () => void;
    let rejectForget!: (err: Error) => void;
    const forgetHit = new Promise<void>((resolve) => { onForget = resolve; });
    const forgetGate = new Promise<void>((_, reject) => { rejectForget = reject; });

    let tabBFetches = 0;
    const tabA = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
      deleteChats: async () => { onForget(); await forgetGate; },
    });
    const tabB = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
      fetch: (async () => { tabBFetches++; return new Response("{}"); }) as unknown as typeof fetch,
    });
    try {
      assert.equal(await tabA.runtime.arrive(), true);
      assert.equal(await tabB.runtime.arrive(), true);

      const signing = tabA.runtime.signOut();
      await forgetHit;

      // During tabA's forgetWork(), tabB must be paused (cannot persist or call Ditto).
      assert.equal(tabB.runtime.canPersist(), false);
      await assert.rejects(tabB.runtime.request("https://api.heyditto.ai/app-artifacts/v1/files"), /sign-in has ended/i);
      assert.equal(tabBFetches, 0);

      // If forgetWork() fails, both tabs resume cleanly.
      rejectForget(new Error("The chats in this browser could not be removed."));
      await assert.rejects(signing, /could not be removed/);
      assert.equal(tabA.runtime.canPersist(), true);
      assert.equal(tabB.runtime.canPersist(), true);
      const res = await tabB.runtime.request("https://api.heyditto.ai/app-artifacts/v1/files");
      assert.equal(res.status, 200);
      assert.equal(tabBFetches, 1);
    } finally {
      tabA.dispose();
      tabB.dispose();
    }
  }

  // 2. Account switch in arrive() evicts old-owner tabs BEFORE awaiting forgetWork().
  {
    const browser = createSharedBrowser();
    const aliceSession = JSON.stringify({
      token: "tok-alice",
      expires: Date.now() + 3_600_000,
      scope: "artifacts:app",
      id: "user-alice",
      handle: "alice",
    });
    browser.local.set(ownerKey, "user-alice");

    let onForget!: () => void;
    let releaseForget!: () => void;
    const forgetHit = new Promise<void>((resolve) => { onForget = resolve; });
    const forgetGate = new Promise<void>((resolve) => { releaseForget = resolve; });

    let aliceFetches = 0;
    const tabAlice = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
      fetch: (async () => { aliceFetches++; return new Response("{}"); }) as unknown as typeof fetch,
    });
    const tabBob = browser.createTab({
      initialAnswer: oauthCallback("state-bob-early-evict"),
      fetch: fakeOAuthFetch("user-bob", "bob"),
      deleteChats: async () => { onForget(); await forgetGate; },
    });
    try {
      assert.equal(await tabAlice.runtime.arrive(), true);
      const arriving = tabBob.runtime.arrive();
      await forgetHit;

      // Alice's tab must ALREADY be evicted while Bob's forgetWork() is still running.
      assert.equal(tabAlice.runtime.canPersist(), false);
      assert.equal(tabAlice.runtime.account.session(), null);
      assert.equal(tabAlice.leaves(), 1);
      await assert.rejects(tabAlice.runtime.request("https://api.heyditto.ai/app-artifacts/v1/files"), /sign-in has ended/i);
      assert.equal(aliceFetches, 0);

      releaseForget();
      for (let i = 0; i < 50 && tabBob.reloads() === 0; i++) await new Promise((r) => setTimeout(r, 5));
      assert.equal(tabBob.reloads(), 1);
      void arriving;
    } finally {
      tabAlice.dispose();
      tabBob.dispose();
    }
  }

  // 3. If the initiating sign-out tab closes mid-cleanup without sending resume/signout,
  //    other tabs automatically recover after pauseTimeoutMs without needing a reload.
  {
    const browser = createSharedBrowser();
    const aliceSession = JSON.stringify({
      token: "tok-alice",
      expires: Date.now() + 3_600_000,
      scope: "artifacts:app",
      id: "user-alice",
      handle: "alice",
    });
    browser.local.set(ownerKey, "user-alice");

    let onForget!: () => void;
    const forgetHit = new Promise<void>((resolve) => { onForget = resolve; });
    let releaseForget!: () => void;
    const neverFinish = new Promise<void>((resolve) => { releaseForget = resolve; });

    const tabA = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
      deleteChats: async () => { onForget(); await neverFinish; },
      pauseTimeoutMs: 40,
    });
    const tabB = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
      fetch: (async () => new Response("{}")) as unknown as typeof fetch,
      pauseTimeoutMs: 40,
    });
    try {
      assert.equal(await tabA.runtime.arrive(), true);
      assert.equal(await tabB.runtime.arrive(), true);

      void tabA.runtime.signOut();
      await forgetHit;
      assert.equal(tabB.runtime.canPersist(), false, "tabB should pause immediately on sign-out start");

      // Simulate tabA closing mid-cleanup (closes its BroadcastChannel so no heartbeat/resume/signout arrives).
      tabA.dispose();
      await new Promise((r) => setTimeout(r, 70));

      assert.equal(tabB.runtime.canPersist(), true, "tabB must recover automatically after orphaned pause timeout");
      const res = await tabB.runtime.request("https://api.heyditto.ai/app-artifacts/v1/files");
      assert.equal(res.status, 200);
    } finally {
      releaseForget();
      tabA.dispose();
      tabB.dispose();
    }
  }

  // 4. A pending sibling pause recovery timer (or sibling resume) must not unpause a tab
  //    while it is running its own local signOut() cleanup.
  {
    const browser = createSharedBrowser();
    const aliceSession = JSON.stringify({
      token: "tok-alice",
      expires: Date.now() + 3_600_000,
      scope: "artifacts:app",
      id: "user-alice",
      handle: "alice",
    });
    browser.local.set(ownerKey, "user-alice");

    let onForgetA!: () => void;
    const forgetAHit = new Promise<void>((resolve) => { onForgetA = resolve; });
    let rejectForgetA!: (err: Error) => void;
    const gateA = new Promise<void>((_, reject) => { rejectForgetA = reject; });

    let onForgetB!: () => void;
    const forgetBHit = new Promise<void>((resolve) => { onForgetB = resolve; });
    let releaseForgetB!: () => void;
    const gateB = new Promise<void>((resolve) => { releaseForgetB = resolve; });

    const tabA = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
      deleteChats: async () => { onForgetA(); await gateA; },
      pauseTimeoutMs: 30,
    });
    const tabB = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
      deleteChats: async () => { onForgetB(); await gateB; },
      fetch: (async () => new Response("{}")) as unknown as typeof fetch,
      pauseTimeoutMs: 30,
    });
    try {
      assert.equal(await tabA.runtime.arrive(), true);
      assert.equal(await tabB.runtime.arrive(), true);

      // tabA pauses tabB (arming tabB's pauseTimer), then tabB starts its own signOut().
      const signOutA = tabA.runtime.signOut();
      await forgetAHit;
      assert.equal(tabB.runtime.canPersist(), false);

      const signOutB = tabB.runtime.signOut();
      await forgetBHit;

      // tabA fails & broadcasts resume, and tabA disappears so any old pauseTimer expires.
      rejectForgetA(new Error("tabA cleanup failed"));
      await assert.rejects(signOutA, /tabA cleanup failed/);
      tabA.dispose();
      await new Promise((r) => setTimeout(r, 60));

      // tabB is still running its own forgetWork(), so it must stay paused and reject requests.
      assert.equal(tabB.runtime.canPersist(), false);
      await assert.rejects(tabB.runtime.request("https://api.heyditto.ai/app-artifacts/v1/files"), /sign-in has ended/i);

      releaseForgetB();
      await signOutB;
      assert.equal(tabB.runtime.canPersist(), false);
    } finally {
      releaseForgetB?.();
      tabA.dispose();
      tabB.dispose();
    }
  }
});

test("fresh arrive() aborts on cross-tab signout/switch/pause, stale initialSession is purged on owner mismatch, and WEB_STUDIO_CSP omits unused hosts", async () => {
  const oauthCallback = (state: string) => ({
    params: new URLSearchParams(`code=auth-code-1&state=${state}&iss=https%3A%2F%2Fapi.heyditto.ai`),
    pending: { state, verifier: "verifier-1", at: Date.now(), back: "/" },
  });

  // 1. Fresh sign-in tab (tabOwner === null) must abort arrive() when a sibling tab signs out
  //    while /oauth/token or /oauth/userinfo is in flight (no session resurrection).
  {
    const browser = createSharedBrowser();
    const aliceSession = JSON.stringify({
      token: "tok-alice",
      expires: Date.now() + 3_600_000,
      scope: "artifacts:app",
      id: "user-alice",
      handle: "alice",
    });
    browser.local.set(ownerKey, "user-alice");

    let tokenHit!: () => void;
    const tokenReached = new Promise<void>((resolve) => { tokenHit = resolve; });
    let releaseToken!: () => void;
    const tokenGate = new Promise<void>((resolve) => { releaseToken = resolve; });

    const tabAlice = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
    });
    const tabFresh = browser.createTab({
      initialAnswer: oauthCallback("state-fresh-signout"),
      fetch: (async (url: string | URL) => {
        const href = String(url);
        if (href.endsWith("/token")) {
          tokenHit();
          await tokenGate;
          return new Response(JSON.stringify({ access_token: "tok-fresh", token_type: "Bearer", expires_in: 3600, scope: "artifacts:app" }), { status: 200 });
        }
        return new Response(JSON.stringify({ sub: "user-alice", handle: "alice" }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    try {
      assert.equal(await tabAlice.runtime.arrive(), true);
      const arriving = tabFresh.runtime.arrive();
      await tokenReached;

      // Sibling signs out while tabFresh is mid-callback.
      await tabAlice.runtime.signOut();
      releaseToken();

      assert.equal(await arriving, false, "arrive() must abort after cross-tab signout");
      assert.equal(tabFresh.runtime.account.session(), null);
      assert.equal(tabFresh.runtime.canPersist(), false);
      assert.equal(browser.local.get(ownerKey), undefined, "aborted arrive() must not resurrect ownerKey");
    } finally {
      releaseToken?.();
      tabAlice.dispose();
      tabFresh.dispose();
    }
  }

  // 2. Fresh sign-in tab must abort arrive() if another tab switches account during forgetWork().
  {
    const browser = createSharedBrowser();
    browser.local.set(ownerKey, "user-alice");

    let onForget!: () => void;
    const forgetHit = new Promise<void>((resolve) => { onForget = resolve; });
    let releaseForget!: () => void;
    const forgetGate = new Promise<void>((resolve) => { releaseForget = resolve; });

    const tabBob = browser.createTab({
      initialAnswer: oauthCallback("state-bob-race"),
      fetch: (async (url: string | URL) => {
        const href = String(url);
        if (href.endsWith("/token")) {
          return new Response(JSON.stringify({ access_token: "tok-bob", token_type: "Bearer", expires_in: 3600, scope: "artifacts:app" }), { status: 200 });
        }
        return new Response(JSON.stringify({ sub: "user-bob", handle: "bob" }), { status: 200 });
      }) as unknown as typeof fetch,
      deleteChats: async () => { onForget(); await forgetGate; },
    });
    const tabCarol = browser.createTab({
      initialAnswer: oauthCallback("state-carol-wins"),
      fetch: (async (url: string | URL) => {
        const href = String(url);
        if (href.endsWith("/token")) {
          return new Response(JSON.stringify({ access_token: "tok-carol", token_type: "Bearer", expires_in: 3600, scope: "artifacts:app" }), { status: 200 });
        }
        return new Response(JSON.stringify({ sub: "user-carol", handle: "carol" }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    try {
      const bobArriving = tabBob.runtime.arrive();
      await forgetHit;

      // Carol completes sign-in while Bob is still waiting inside forgetWork().
      const carolArriving = tabCarol.runtime.arrive();
      for (let i = 0; i < 50 && tabCarol.reloads() === 0; i++) await new Promise((r) => setTimeout(r, 5));
      assert.equal(tabCarol.reloads(), 1);
      assert.equal(browser.local.get(ownerKey), "user-carol");

      releaseForget();
      assert.equal(await bobArriving, false, "superseded Bob arrive() must abort instead of clobbering Carol");
      assert.equal(tabBob.runtime.account.session(), null);
      assert.equal(browser.local.get(ownerKey), "user-carol");
      void carolArriving;
    } finally {
      releaseForget?.();
      tabBob.dispose();
      tabCarol.dispose();
    }
  }

  // 3. Stale sessionStorage["omnisynth.account"] from an earlier user is cleared immediately
  //    when ownerKey belongs to a different user (so a failed callback surfaces SignIn, not old session).
  {
    const browser = createSharedBrowser();
    const aliceSession = JSON.stringify({
      token: "tok-alice",
      expires: Date.now() + 3_600_000,
      scope: "artifacts:app",
      id: "user-alice",
      handle: "alice",
    });
    browser.local.set(ownerKey, "user-bob");

    const staleTab = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
      initialAnswer: {
        params: new URLSearchParams("error=access_denied&state=s1"),
        pending: { state: "s1", verifier: "v1", at: Date.now(), back: "/" },
      },
    });
    try {
      assert.equal(staleTab.runtime.account.session(), null, "mismatched initialSession must be purged on init");
      assert.equal(staleTab.sessionMap.get("omnisynth.account"), undefined);
      await assert.rejects(() => staleTab.runtime.arrive(), /Sign-in was cancelled/i);
      assert.equal(staleTab.runtime.account.session(), null);
    } finally {
      staleTab.dispose();
    }
  }

  // 4. If forgetWork() throws during a cross-account switch, stale session is cleared so UI shows SignIn.
  {
    const browser = createSharedBrowser();
    const aliceSession = JSON.stringify({
      token: "tok-alice",
      expires: Date.now() + 3_600_000,
      scope: "artifacts:app",
      id: "user-alice",
      handle: "alice",
    });
    browser.local.set(ownerKey, "user-alice");

    const switchTab = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
      initialAnswer: oauthCallback("state-switch-fail"),
      fetch: (async (url: string | URL) => {
        const href = String(url);
        if (href.endsWith("/token")) {
          return new Response(JSON.stringify({ access_token: "tok-bob", token_type: "Bearer", expires_in: 3600, scope: "artifacts:app" }), { status: 200 });
        }
        return new Response(JSON.stringify({ sub: "user-bob", handle: "bob" }), { status: 200 });
      }) as unknown as typeof fetch,
      deleteChats: async () => { throw new Error("IndexedDB quota error"); },
    });
    try {
      await assert.rejects(() => switchTab.runtime.arrive(), /IndexedDB quota error/);
      assert.equal(switchTab.runtime.account.session(), null, "stale Alice session must be cleared after failed cross-account forgetWork()");
    } finally {
      switchTab.dispose();
    }
  }

  // 5. WEB_STUDIO_CSP must not grant connect-src to unused OpenRouter or local Ollama endpoints,
  //    and resumeSession() must re-check mayPersistLocal() after projects.list().
  {
    const viteWebSrc = readFileSync(join(process.cwd(), "vite.web.config.ts"), "utf8");
    assert.equal(viteWebSrc.includes("openrouter.ai"), false, "WEB_STUDIO_CSP must not include unused openrouter.ai");
    assert.equal(viteWebSrc.includes("127.0.0.1:11434"), false, "WEB_STUDIO_CSP must not include unused 127.0.0.1:11434");
    const sessionSrc = readFileSync(join(process.cwd(), "src", "lib", "session.ts"), "utf8");
    assert.match(sessionSrc, /if \(!mayPersistLocal\(\)\) return;/);
  }

  // 6. forgetWork() deletes omnisynth-unfinished IndexedDB on sign-out and cross-account switch,
  //    fails closed if deletion rejects, and AccountSettings blocks sign-out during active recording.
  {
    const browser = createSharedBrowser();
    const aliceSession = JSON.stringify({
      token: "tok-alice",
      expires: Date.now() + 3_600_000,
      scope: "artifacts:app",
      id: "user-alice",
      handle: "alice",
    });
    browser.local.set(ownerKey, "user-alice");

    let unfinishedDeletes = 0;
    const tab = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
      deleteUnfinished: async () => { unfinishedDeletes++; },
    });
    try {
      assert.equal(await tab.runtime.arrive(), true);
      await tab.runtime.signOut();
      assert.equal(unfinishedDeletes, 1, "signOut() must delete omnisynth-unfinished IndexedDB");
    } finally {
      tab.dispose();
    }

    // Failed deleteUnfinished() must fail closed and preserve session state.
    browser.local.set(ownerKey, "user-alice");
    const failTab = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
      deleteUnfinished: async () => { throw new Error("Unfinished DB delete failed"); },
    });
    try {
      assert.equal(await failTab.runtime.arrive(), true);
      await assert.rejects(() => failTab.runtime.signOut(), /Unfinished DB delete failed/);
      assert.notEqual(failTab.runtime.account.session(), null, "failed deleteUnfinished() must not mark session signed out");
      assert.equal(browser.local.get(ownerKey), "user-alice");
    } finally {
      failTab.dispose();
    }

    const accountSettingsSrc = readFileSync(join(process.cwd(), "src", "web", "AccountSettings.tsx"), "utf8");
    assert.match(accountSettingsSrc, /store\.song\.recording/);

    // Supplying custom deleteChats while omitting deleteUnfinished must still delete omnisynth-unfinished.
    const prevIdb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    const deletedDbs: string[] = [];
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value: {
        deleteDatabase: (name: string) => {
          deletedDbs.push(name);
          const req: Record<string, unknown> = {};
          queueMicrotask(() => (req.onsuccess as (() => void) | undefined)?.());
          return req;
        },
      },
    });
    const localMap = new Map<string, string>([[ownerKey, "user-alice"]]);
    const sessionMap = new Map<string, string>([["omnisynth.account", aliceSession]]);
    const mkStore = (m: Map<string, string>) => ({
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => { m.set(k, v); },
      removeItem: (k: string) => { m.delete(k); },
      key: (i: number) => [...m.keys()][i] ?? null,
      get length() { return m.size; },
    });
    let customChatsDeleted = 0;
    const customRuntime = createAccountRuntime({
      isStudio: true,
      localStorage: mkStore(localMap),
      sessionStorage: mkStore(sessionMap),
      deleteChats: async () => { customChatsDeleted++; },
    });
    try {
      assert.equal(await customRuntime.arrive(), true);
      await customRuntime.signOut();
      assert.equal(customChatsDeleted, 1);
      assert.deepEqual(deletedDbs, ["omnisynth-unfinished"], "omitting deleteUnfinished with custom deleteChats must still delete omnisynth-unfinished");
    } finally {
      customRuntime.dispose();
      if (prevIdb) Object.defineProperty(globalThis, "indexedDB", prevIdb);
      else delete (globalThis as { indexedDB?: unknown }).indexedDB;
    }
  }
});

test("rolled-back signOut() invokes onEnter locally and in sibling tabs on resume so reversible persistence hooks recover", async () => {
  const browser = createSharedBrowser();
  const aliceSession = JSON.stringify({
    token: "tok-alice",
    expires: Date.now() + 3_600_000,
    scope: "artifacts:app",
    id: "user-alice",
    handle: "alice",
  });
  browser.local.set(ownerKey, "user-alice");

  let tabAEnters = 0;
  let tabBEnters = 0;
  const tabA = browser.createTab({
    sessionInit: { "omnisynth.account": aliceSession },
    deleteUnfinished: async () => { throw new Error("unfinished delete blocked"); },
    onEnter: () => { tabAEnters++; },
  });
  const tabB = browser.createTab({
    sessionInit: { "omnisynth.account": aliceSession },
    onEnter: () => { tabBEnters++; },
  });
  try {
    assert.equal(await tabA.runtime.arrive(), true);
    assert.equal(await tabB.runtime.arrive(), true);
    const entersBeforeA = tabAEnters;
    const entersBeforeB = tabBEnters;

    await assert.rejects(() => tabA.runtime.signOut(), /unfinished delete blocked/);
    assert.equal(tabAEnters, entersBeforeA + 1, "rolled-back signOut must invoke local onEnter");
    assert.equal(tabBEnters, entersBeforeB + 1, "sibling tab must invoke onEnter on resume");
  } finally {
    tabA.dispose();
    tabB.dispose();
  }
});

test("Pass 97: signOut invokes onPause locally and in sibling tabs before forgetWork, and renew() aborts during sign-out pause", async () => {
  let releaseForget!: () => void;
  const forgetGate = new Promise<void>((resolve) => { releaseForget = resolve; });

  const aliceSession = JSON.stringify({
    token: "tok-alice",
    refresh: "ref-alice",
    expires: Date.now() + 3_600_000,
    scope: "artifacts:app",
    id: "user-alice",
    handle: "alice",
  });

  let releaseRefresh!: () => void;
  const refreshGate = new Promise<void>((resolve) => { releaseRefresh = resolve; });
  let tokenPostCalls = 0;

  const mkStore = (m: Map<string, string>) => ({
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  });

  const listeners = new Set<(event: { data: unknown }) => void>();
  const makeChannel = () => {
    const mine = new Set<(event: { data: unknown }) => void>();
    return {
      postMessage: (data: unknown) => {
        for (const fn of [...listeners]) {
          if (!mine.has(fn)) fn({ data });
        }
      },
      addEventListener: (_: "message", fn: (event: { data: unknown }) => void) => {
        listeners.add(fn);
        mine.add(fn);
      },
      removeEventListener: (_: "message", fn: (event: { data: unknown }) => void) => {
        listeners.delete(fn);
        mine.delete(fn);
      },
      close: () => {
        for (const fn of mine) listeners.delete(fn);
        mine.clear();
      },
    };
  };

  const localMap = new Map<string, string>([[ownerKey, "user-alice"]]);
  const sess1 = new Map<string, string>([["omnisynth.account", aliceSession]]);
  const sess2 = new Map<string, string>([["omnisynth.account", aliceSession]]);
  const order: string[] = [];

  const rt1 = createAccountRuntime({
    isStudio: true,
    localStorage: mkStore(localMap),
    sessionStorage: mkStore(sess1),
    createChannel: makeChannel,
    onPause: () => order.push("rt1:pause"),
    onLeave: () => order.push("rt1:leave"),
    deleteChats: async () => {
      order.push("forgetWork");
      await forgetGate;
    },
    deleteUnfinished: async () => {},
  });
  const rt2 = createAccountRuntime({
    isStudio: true,
    localStorage: mkStore(localMap),
    sessionStorage: mkStore(sess2),
    createChannel: makeChannel,
    onPause: () => order.push("rt2:pause"),
    onLeave: () => order.push("rt2:leave"),
    fetch: (async (url: string | URL) => {
      if (String(url).endsWith("/token")) {
        tokenPostCalls++;
        await refreshGate;
        return new Response(
          JSON.stringify({ access_token: "tok-refreshed", refresh_token: "ref-2", token_type: "Bearer", expires_in: 3600, scope: "artifacts:app" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 401 });
    }) as unknown as typeof fetch,
  });

  try {
    assert.equal(await rt1.arrive(), true);
    assert.equal(await rt2.arrive(), true);

    // Start a request on rt2 that receives 401 and begins a /token refresh.
    const inflightReq = rt2.request("https://api.heyditto.ai/app-artifacts/v1/files");
    for (let i = 0; i < 30 && tokenPostCalls === 0; i++) await new Promise((r) => setTimeout(r, 2));
    assert.equal(tokenPostCalls, 1, "rt2 should have started /token refresh");

    // Now rt1 begins signOut(): both rt1 and rt2 must receive onPause BEFORE forgetWork runs!
    const signingOut = rt1.signOut();
    assert.deepEqual(order.slice(0, 3), ["rt1:pause", "rt2:pause", "forgetWork"]);

    // Let rt2's in-flight /token refresh resolve while paused: renew() must refuse to persist the refreshed token
    // AND the 401 retry path must NOT call end(now) while paused (so a rolled-back sign-out preserves the session).
    releaseRefresh();
    await assert.rejects(() => inflightReq, /sign-in has ended/i);
    assert.equal(sess2.get("omnisynth.account")?.includes("tok-refreshed") ?? false, false, "paused tab must not overwrite session with refreshed token");
    assert.equal(rt2.account.session()?.id, "user-alice", "transient sign-out pause must not erase rt2's session on 401 retry");
    assert.equal(rt2.account.ended(), false, "transient sign-out pause must not mark rt2 as ended");

    // Complete signOut().
    releaseForget();
    await signingOut;
    assert.deepEqual(order, ["rt1:pause", "rt2:pause", "forgetWork", "rt1:leave", "rt2:leave"]);
  } finally {
    rt1.dispose();
    rt2.dispose();
  }
});

test("Pass 97b: sibling signOut rollback after paused 401 refresh preserves the still-valid session on resume", async () => {
  const aliceSession = JSON.stringify({
    token: "tok-alice",
    refresh: "ref-alice",
    expires: Date.now() + 3_600_000,
    scope: "artifacts:app",
    id: "user-alice",
    handle: "alice",
  });
  let rejectForget!: (err: Error) => void;
  const forgetGate = new Promise<void>((_, reject) => { rejectForget = reject; });
  let releaseRefresh!: () => void;
  const refreshGate = new Promise<void>((resolve) => { releaseRefresh = resolve; });
  let tokenPosts = 0;

  const mkStore = (backing: Map<string, string>) => ({
    get length() { return backing.size; },
    key: (i: number) => Array.from(backing.keys())[i] ?? null,
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => { backing.set(k, String(v)); },
    removeItem: (k: string) => { backing.delete(k); },
  });
  const listeners = new Set<(event: { data: unknown }) => void>();
  const makeChannel = () => {
    const mine = new Set<(event: { data: unknown }) => void>();
    return {
      postMessage: (data: unknown) => {
        for (const fn of listeners) if (!mine.has(fn)) fn({ data });
      },
      addEventListener: (_: "message", fn: (event: { data: unknown }) => void) => { listeners.add(fn); mine.add(fn); },
      removeEventListener: (_: "message", fn: (event: { data: unknown }) => void) => { listeners.delete(fn); mine.delete(fn); },
      close: () => { for (const fn of mine) listeners.delete(fn); mine.clear(); },
    };
  };

  const localMap = new Map<string, string>([[ownerKey, "user-alice"]]);
  const sess1 = new Map<string, string>([["omnisynth.account", aliceSession]]);
  const sess2 = new Map<string, string>([["omnisynth.account", aliceSession]]);
  const rt1 = createAccountRuntime({
    isStudio: true,
    localStorage: mkStore(localMap),
    sessionStorage: mkStore(sess1),
    createChannel: makeChannel,
    deleteChats: async () => { await forgetGate; },
    deleteUnfinished: async () => {},
  });
  const rt2 = createAccountRuntime({
    isStudio: true,
    localStorage: mkStore(localMap),
    sessionStorage: mkStore(sess2),
    createChannel: makeChannel,
    fetch: (async (url: string | URL) => {
      if (String(url).endsWith("/token")) {
        tokenPosts++;
        await refreshGate;
        return new Response(
          JSON.stringify({ access_token: "tok-new", refresh_token: "ref-new", token_type: "Bearer", expires_in: 3600, scope: "artifacts:app" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 401 });
    }) as unknown as typeof fetch,
  });

  try {
    assert.equal(await rt1.arrive(), true);
    assert.equal(await rt2.arrive(), true);

    const inflight = rt2.request("https://api.heyditto.ai/app-artifacts/v1/files");
    for (let i = 0; i < 30 && tokenPosts === 0; i++) await new Promise((r) => setTimeout(r, 2));
    assert.equal(tokenPosts, 1);

    const signing = rt1.signOut();
    releaseRefresh();
    await assert.rejects(() => inflight, /sign-in has ended/i);

    // Cleanup fails in rt1 -> rolls back and broadcasts resume to rt2.
    rejectForget(new Error("cleanup failed"));
    await assert.rejects(() => signing, /cleanup failed/);

    assert.equal(rt2.canPersist(), true);
    assert.equal(rt2.account.session()?.id, "user-alice", "rt2 session must survive rolled-back sign-out after paused 401 refresh");
    assert.equal(rt2.account.ended(), false);
    assert.ok(sess2.get("omnisynth.account")?.includes("tok-alice"));
  } finally {
    rt1.dispose();
    rt2.dispose();
  }
});

test("superseded signOut() aborts forgetWork() when another tab signs in as a new account", async () => {
  const browser = createSharedBrowser();
  const aliceSession = JSON.stringify({
    token: "tok-alice",
    expires: Date.now() + 3600_000,
    scope: "openid profile artifacts:app",
    id: "user-alice",
    handle: "alice",
  });
  browser.local.set(ownerKey, "user-alice");
  browser.local.set("omnisynth.song.alice", JSON.stringify({ name: "Alice" }));

  let releaseDeleteChats!: () => void;
  let deleteUnfinishedCalled = false;
  const tab1 = browser.createTab({
    sessionInit: { "omnisynth.account": aliceSession },
    deleteChats: () => new Promise<void>((r) => { releaseDeleteChats = r; }),
    deleteUnfinished: async () => { deleteUnfinishedCalled = true; },
    pauseTimeoutMs: 120,
  });

  let tab2: ReturnType<typeof browser.createTab> | null = null;
  try {
    assert.equal(await tab1.runtime.arrive(), true);
    const signOutPromise = tab1.runtime.signOut();

    // While tab1 is suspended inside deleteChats(), a newly opened tab2 completes OAuth
    // callback sign-in as user-bob before tab1's next heartbeat fires.
    const pending = { state: "st-bob", verifier: "v-bob", at: Date.now(), back: "/" };
    tab2 = browser.createTab({
      initialAnswer: {
        params: new URLSearchParams({ code: "code-bob", state: "st-bob", iss: "https://api.heyditto.ai" }),
        pending,
      },
      fetch: fakeOAuthFetch("user-bob", "bob"),
      pauseTimeoutMs: 120,
    });
    void tab2.runtime.arrive();
    for (let i = 0; i < 40 && tab2.reloads() === 0; i++) await new Promise((r) => setTimeout(r, 2));
    assert.equal(tab2.reloads(), 1, "tab2 should finish switching to Bob and trigger reload");
    browser.local.set("omnisynth.song.bob", JSON.stringify({ name: "Bob" }));

    // Now tab1's slow deleteChats() resolves — tab1 was already superseded by Bob's sign-in.
    releaseDeleteChats();
    await signOutPromise;

    assert.equal(deleteUnfinishedCalled, false, "superseded signOut must not delete unfinished DB after eviction");
    assert.equal(browser.local.get(ownerKey), "user-bob", "superseded signOut must not erase Bob's owner key");
    assert.equal(
      browser.local.get("omnisynth.song.bob"),
      JSON.stringify({ name: "Bob" }),
      "superseded signOut must not erase Bob's localStorage work",
    );
    assert.equal(tab1.runtime.canPersist(), false);
    assert.equal(tab2.runtime.canPersist(), true, "superseded signOut must not evict Bob's active tab");
    assert.equal(tab2.runtime.account.session()?.id, "user-bob");
  } finally {
    tab1.dispose();
    tab2?.dispose();
  }
});

test("superseded signOut() stops heartbeat pause broadcasts and never emits signout or resume after eviction", async () => {
  const mkStore = (backing: Map<string, string>) => ({
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => { backing.set(k, v); },
    removeItem: (k: string) => { backing.delete(k); },
    key: (i: number) => [...backing.keys()][i] ?? null,
    get length() { return backing.size; },
  });
  const local = new Map<string, string>([
    [ownerKey, "user-alice"],
    ["omnisynth.song.alice", "{}"],
  ]);
  const session = new Map<string, string>([
    [
      "omnisynth.account",
      JSON.stringify({
        token: "tok-alice",
        expires: Date.now() + 3600_000,
        scope: "openid profile artifacts:app",
        id: "user-alice",
        handle: "alice",
      }),
    ],
  ]);
  const posted: Array<{ type?: string; owner?: string }> = [];
  let onMsg: ((e: { data: unknown }) => void) | null = null;
  let rejectChats!: (err: Error) => void;
  let enteredAfterEvict = 0;

  const rt = createAccountRuntime({
    isStudio: true,
    localStorage: mkStore(local),
    sessionStorage: mkStore(session),
    createChannel: () => ({
      postMessage: (m) => { posted.push(m); },
      addEventListener: (_t, fn) => { onMsg = fn; },
      removeEventListener: () => {},
      close: () => {},
    }),
    deleteChats: () => new Promise<void>((_res, rej) => { rejectChats = rej; }),
    deleteUnfinished: async () => {},
    onEnter: () => { enteredAfterEvict++; },
    pauseTimeoutMs: 15,
  });

  try {
    const signing = rt.signOut();
    assert.deepEqual(posted, [{ type: "pause" }]);

    // Another tab switches ownership to Bob while signOut() is pending.
    local.set(ownerKey, "user-bob");
    local.set("omnisynth.song.bob", "keep");
    onMsg!({ data: { type: "owner", owner: "user-bob" } });
    const countAtEvict = posted.length;

    // Wait longer than multiple heartbeat intervals (15/3 = 5ms) — no more pauses may be posted.
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(posted.length, countAtEvict, "evicted signOut must stop posting pause heartbeats");

    // Even if deleteChats rejects after eviction, signOut must NOT broadcast resume or call onEnter.
    rejectChats(new Error("idb failed"));
    await assert.rejects(() => signing, /idb failed/);
    assert.equal(posted.length, countAtEvict, "evicted signOut must not post resume or signout");
    assert.equal(enteredAfterEvict, 0);
    assert.equal(local.get(ownerKey), "user-bob");
    assert.equal(local.get("omnisynth.song.bob"), "keep");
  } finally {
    rt.dispose();
  }
});

test("Pass 99: arrive() account switch synchronously locks ownerKey/wipingKey before forgetWork() so reloaded or no-BroadcastChannel tabs cannot leak chats", async () => {
  const browser = createSharedBrowser();
  const aliceSession = JSON.stringify({
    token: "tok-alice",
    expires: Date.now() + 3_600_000,
    scope: "openid profile artifacts:app",
    id: "user-alice",
    handle: "alice",
  });
  browser.local.set(ownerKey, "user-alice");

  const chatsDb: string[] = ["alice-old-turn"];
  let unfinishedHit!: () => void;
  const unfinishedReached = new Promise<void>((r) => { unfinishedHit = r; });
  let releaseUnfinished!: () => void;
  const unfinishedGate = new Promise<void>((r) => { releaseUnfinished = r; });

  // Open an existing Alice tab with BroadcastChannel unavailable (storage events only).
  let noBcStorageListener: ((e: StorageEvent) => void) | null = null;
  let noBcLeaves = 0;
  const noBcSession = new Map<string, string>([["omnisynth.account", aliceSession]]);
  const tabNoBc = createAccountRuntime({
    isStudio: true,
    localStorage: {
      getItem: (k) => browser.local.get(k) ?? null,
      setItem: (k, v) => { browser.local.set(k, v); },
      removeItem: (k) => { browser.local.delete(k); },
      key: (i) => [...browser.local.keys()][i] ?? null,
      get length() { return browser.local.size; },
    },
    sessionStorage: {
      getItem: (k) => noBcSession.get(k) ?? null,
      setItem: (k, v) => { noBcSession.set(k, v); },
      removeItem: (k) => { noBcSession.delete(k); },
      key: (i) => [...noBcSession.keys()][i] ?? null,
      get length() { return noBcSession.size; },
    },
    storageEvents: {
      addEventListener: (_t, fn) => { noBcStorageListener = fn; },
      removeEventListener: () => { noBcStorageListener = null; },
    },
    createChannel: () => null,
    onLeave: () => { noBcLeaves++; },
  });

  const tabBob = browser.createTab({
    initialAnswer: oauthCallback("state-bob-lock"),
    fetch: fakeOAuthFetch("user-bob", "bob"),
    deleteChats: async () => {
      chatsDb.length = 0;
      // Forward the synchronous ownerKey="" storage event to the no-BC tab as real browsers do.
      noBcStorageListener?.({ key: ownerKey, newValue: browser.local.get(ownerKey) ?? null });
    },
    deleteUnfinished: async () => {
      unfinishedHit();
      await unfinishedGate;
    },
  });

  let reloadedAlice: ReturnType<typeof browser.createTab> | null = null;
  let reloadedAliceEnters = 0;
  try {
    assert.equal(await tabNoBc.arrive(), true);
    assert.equal(tabNoBc.canPersist(), true);

    const bobArriving = tabBob.runtime.arrive();
    await unfinishedReached;

    // While deleteUnfinished is still pending (after deleteChats already ran):
    // 1. ownerKey is already invalidated and wipingKey is set.
    assert.equal(browser.local.get(ownerKey), "");
    assert.equal(browser.local.get(wipingKey), "switch:user-bob");
    // 2. Existing no-BroadcastChannel Alice tab is already evicted.
    assert.equal(tabNoBc.canPersist(), false);
    assert.equal(noBcLeaves, 1);
    // 3. A newly booted/reloaded Alice tab carrying sessionStorage cannot resurrect Alice or write chats.
    reloadedAlice = browser.createTab({
      sessionInit: { "omnisynth.account": aliceSession },
      onEnter: () => { reloadedAliceEnters++; },
    });
    assert.equal(reloadedAlice.runtime.account.session(), null);
    assert.equal(reloadedAlice.runtime.canPersist(), false);
    assert.equal(await reloadedAlice.runtime.arrive(), false);
    assert.equal(reloadedAliceEnters, 0);
    if (reloadedAlice.runtime.canPersist()) chatsDb.push("alice-leaked-turn");

    releaseUnfinished();
    for (let i = 0; i < 50 && tabBob.reloads() === 0; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(tabBob.reloads(), 1);
    assert.equal(browser.local.get(ownerKey), "user-bob");
    assert.equal(browser.local.has(wipingKey), false);
    assert.deepEqual(chatsDb, [], "Account B must not inherit Account A chats written during forgetWork");
    void bobArriving;
  } finally {
    releaseUnfinished?.();
    tabNoBc.dispose();
    tabBob.dispose();
    reloadedAlice?.dispose();
  }
});

test("Pass 99: signOut() sets wipingKey lease before forgetWork() so newly reloaded tabs cannot persist chats and rollback clears it", async () => {
  const browser = createSharedBrowser();
  const aliceSession = JSON.stringify({
    token: "tok-alice",
    expires: Date.now() + 3_600_000,
    scope: "openid profile artifacts:app",
    id: "user-alice",
    handle: "alice",
  });
  browser.local.set(ownerKey, "user-alice");

  let unfinishedHit!: () => void;
  const unfinishedReached = new Promise<void>((r) => { unfinishedHit = r; });
  let rejectUnfinished!: (err: Error) => void;
  const unfinishedGate = new Promise<void>((_res, rej) => { rejectUnfinished = rej; });

  const tab1 = browser.createTab({
    sessionInit: { "omnisynth.account": aliceSession },
    deleteUnfinished: async () => {
      unfinishedHit();
      await unfinishedGate;
    },
    pauseTimeoutMs: 120,
  });

  let reloadedAlice: ReturnType<typeof browser.createTab> | null = null;
  try {
    assert.equal(await tab1.runtime.arrive(), true);
    const signing = tab1.runtime.signOut();
    await unfinishedReached;

    assert.ok(browser.local.has(wipingKey), "signOut() must set wipingKey synchronously before forgetWork()");
    // A newly booted/reloaded Alice tab during signOut() must not treat itself as active or persist.
    reloadedAlice = browser.createTab({ sessionInit: { "omnisynth.account": aliceSession } });
    assert.equal(reloadedAlice.runtime.account.session(), null);
    assert.equal(reloadedAlice.runtime.canPersist(), false);
    assert.equal(await reloadedAlice.runtime.arrive(), false);

    // If signOut() fails and rolls back, wipingKey is cleared and tab1 recovers.
    rejectUnfinished(new Error("idb busy"));
    await assert.rejects(() => signing, /idb busy/);
    assert.equal(browser.local.has(wipingKey), false, "rolled-back signOut() must remove wipingKey");
    assert.equal(tab1.runtime.canPersist(), true);
  } finally {
    tab1.dispose();
    reloadedAlice?.dispose();
  }
});

test("Pass 102 (7): bfcache pageshow evicts signed-out studio tabs, AccountSettings uses location.replace, and onStudioClear purges in-memory conversation state", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const { notifyStudioClear, notifyStudioEnter, notifyStudioLeave, onStudioClear } = await import("../lib/site");

  // 1. AccountSettings.tsx uses location.replace("/") rather than location.assign("/") on sign-out.
  const accountSettingsSrc = readFileSync(resolve(process.cwd(), "src", "web", "AccountSettings.tsx"), "utf8");
  assert.match(accountSettingsSrc, /location\.replace\("\/"\)/);
  assert.doesNotMatch(accountSettingsSrc, /location\.assign\("\/"\)/);

  // 2. pageshow with persisted=true evicts a tab that no longer owns the browser, without affecting active tabs.
  const browser = createSharedBrowser();
  const aliceSession = JSON.stringify({
    token: "tok-alice",
    expires: Date.now() + 3_600_000,
    scope: "openid profile artifacts:app",
    id: "user-alice",
    handle: "alice",
  });
  browser.local.set(ownerKey, "user-alice");

  let pageShowListener: ((event: { persisted?: boolean }) => void) | undefined;
  let channelListener: ((event: { data: unknown }) => void) | undefined;
  let leaves = 0;
  const navUrls: string[] = [];
  const sessionMap = new Map<string, string>([["omnisynth.account", aliceSession]]);
  const rt = createAccountRuntime({
    isStudio: true,
    localStorage: {
      getItem: (k) => browser.local.get(k) ?? null,
      setItem: (k, v) => { browser.local.set(k, v); },
      removeItem: (k) => { browser.local.delete(k); },
      key: (i) => [...browser.local.keys()][i] ?? null,
      get length() { return browser.local.size; },
    },
    sessionStorage: {
      getItem: (k) => sessionMap.get(k) ?? null,
      setItem: (k, v) => { sessionMap.set(k, v); },
      removeItem: (k) => { sessionMap.delete(k); },
      key: (i) => [...sessionMap.keys()][i] ?? null,
      get length() { return sessionMap.size; },
    },
    pageShowEvents: {
      addEventListener: (_t, fn) => { pageShowListener = fn; },
      removeEventListener: () => { pageShowListener = undefined; },
    },
    createChannel: () => ({
      postMessage: () => {},
      addEventListener: (_t, fn) => { channelListener = fn; },
      removeEventListener: () => { channelListener = undefined; },
      close: () => {},
    }),
    navigate: (url) => { navUrls.push(url); },
    onLeave: () => { leaves++; },
  });

  try {
    assert.equal(await rt.arrive(), true);
    const firePageShow = (event: { persisted?: boolean }) => {
      assert.ok(pageShowListener, "studio runtime must attach a pageshow listener");
      pageShowListener(event);
    };

    // Active owner restored from bfcache: stays active, no eviction.
    firePageShow({ persisted: true });
    assert.equal(leaves, 0);
    assert.deepEqual(navUrls, []);

    // Recoverable sibling sign-out pause (wipingKey lease active, same owner): bfcache pageshow preserves tab.
    browser.local.set("omnisynth.wiping", `signout:${Date.now()}`);
    channelListener?.({ data: { type: "pause", owner: "user-alice" } });
    firePageShow({ persisted: true });
    assert.equal(leaves, 0, "recoverable pause with matching owner must not evict tab on bfcache pageshow");
    assert.deepEqual(navUrls, []);

    // Resume from recoverable pause clears pause state.
    browser.local.delete("omnisynth.wiping");
    channelListener?.({ data: { type: "resume", owner: "user-alice" } });

    // Non-persisted pageshow after owner cleared: ignored.
    browser.local.delete(ownerKey);
    firePageShow({ persisted: false });
    assert.equal(leaves, 0);
    assert.deepEqual(navUrls, []);

    // Persisted bfcache restoration after owner cleared (e.g. Back button after sign-out): must disarm and redirect to "/".
    firePageShow({ persisted: true });
    assert.equal(leaves, 1);
    assert.equal(rt.account.session(), null);
    assert.equal(rt.canPersist(), false);
    assert.deepEqual(navUrls, ["/"]);
  } finally {
    rt.dispose();
  }
  assert.equal(pageShowListener, undefined, "dispose() must detach pageshow listener");

  // 3. onStudioClear is distinct from reversible notifyStudioLeave and wired into account.ts onLeave + conversation.ts.
  let cleared = 0;
  const unsub = onStudioClear(() => { cleared++; });
  try {
    notifyStudioLeave();
    assert.equal(cleared, 0, "reversible notifyStudioLeave must not trigger onStudioClear");
    notifyStudioClear();
    assert.equal(cleared, 1, "notifyStudioClear must trigger irreversible in-memory state purge");
  } finally {
    unsub();
    notifyStudioEnter();
  }
  const accountSrc = readFileSync(resolve(process.cwd(), "src", "web", "account.ts"), "utf8");
  assert.match(accountSrc, /notifyStudioClear\(\)/);
  const convSrc = readFileSync(resolve(process.cwd(), "src", "lib", "conversation.ts"), "utf8");
  assert.match(convSrc, /onStudioClear\(/);
});

test("Pass 103: safeBack control-char escape, bounded auth JSON, duplicate iss, buildAuthHeaders, Ditto Files path traversal, and complete onStudioClear purge", async () => {
  // 1. safeBack rejects ASCII control chars, protocol-relative/backslash escapes, and /callback variants.
  for (const bad of [
    "/\t/evil.example",
    "/\n/evil.example",
    "/\r/evil.example",
    "/\tcallback?code=1",
    "/\x00/foo",
    "//evil.example",
    "/\\evil.example",
    "/callback?code=1",
    "https://evil.example/",
    null,
  ]) {
    assert.equal(safeBack(bad), "/", `safeBack(${JSON.stringify(bad)}) must fall back to "/"`);
  }
  assert.equal(safeBack("/?p=1#abc"), "/?p=1#abc");
  assert.equal(safeBack("/workstation/#p=abc"), "/workstation/#p=abc");

  // 2. buildAuthHeaders preserves Headers instances/tuples and overwrites lowercase authorization.
  const h1 = buildAuthHeaders(new Headers({ "Content-Type": "application/json", authorization: "Bearer spoofed" }), "real-tok");
  assert.equal(h1.get("Content-Type"), "application/json");
  assert.equal(h1.get("Authorization"), "Bearer real-tok");

  const h2 = buildAuthHeaders({ authorization: "Bearer spoofed", "X-Custom": "1" }, "real-tok-2");
  assert.equal(h2.get("Authorization"), "Bearer real-tok-2");
  assert.equal(h2.get("X-Custom"), "1");

  // 3. arrive() rejects duplicate iss params and oversized (>64 KiB) /token or /userinfo JSON.
  const browser = createSharedBrowser();
  const dupIssTab = browser.createTab({
    initialAnswer: {
      params: new URLSearchParams("code=abc&state=s1&iss=https://api.heyditto.ai&iss=https://evil.example"),
      pending: { state: "s1", verifier: "v1", at: Date.now(), back: "/" },
    },
    fetch: async () => new Response(JSON.stringify({}), { status: 200 }),
  });
  try {
    await assert.rejects(() => dupIssTab.runtime.arrive(), /expired/i);
  } finally {
    dupIssTab.runtime.dispose();
  }

  const bigTokenTab = browser.createTab({
    initialAnswer: {
      params: new URLSearchParams("code=abc&state=s2&iss=https://api.heyditto.ai"),
      pending: { state: "s2", verifier: "v2", at: Date.now(), back: "/" },
    },
    fetch: async () => new Response(JSON.stringify({ access_token: "a".repeat(70_000), token_type: "Bearer", expires_in: 3600, scope: "artifacts:app" }), { status: 200 }),
  });
  try {
    await assert.rejects(() => bigTokenTab.runtime.arrive(), /exceeded maximum size/i);
  } finally {
    bigTokenTab.runtime.dispose();
  }

  // 4. createFiles rejects traversal IDs on artifacts/projects and ignores tampered localStorage records.
  const backing = new Map<string, string>();
  backing.set("omnisynth.file.proj1", JSON.stringify({ file: "../../userinfo", revision: 1 }));
  backing.set("omnisynth.file.proj2", JSON.stringify({ file: "valid_id", revision: 0 }));
  backing.set("omnisynth.page.proj1", JSON.stringify({ shareId: "../evil", handle: "a", title: "t", at: 1, content: "{}" }));
  const storage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => { backing.set(k, v); },
    key: (i: number) => [...backing.keys()][i] ?? null,
    get length() { return backing.size; },
  };
  const requested: Array<{ url: string; method: string }> = [];
  const files = createFiles(
    async (url, init) => {
      requested.push({ url, method: init?.method ?? "GET" });
      return new Response(JSON.stringify({ id: "fresh_1", title: "Song", format: "music.omnisynth.project", revision: 1, data: { version: 3, tracks: [] } }), { status: 200 });
    },
    storage,
    () => true,
  );
  const art = files.artifacts({ signedIn: () => true, handle: () => "alice", signOut() {} });

  for (const badId of ["../shares/victim", "../../userinfo", "a/b", "", "bad id"]) {
    await assert.rejects(() => art.open(badId), /Invalid Ditto file ID/);
    await assert.rejects(() => art.updateShare!(badId, { format: "music.omnisynth.project", title: "t", data: {} }), /Invalid Ditto file ID/);
    await assert.rejects(() => art.revoke(badId), /Invalid Ditto file ID/);
    await assert.rejects(() => files.projects.open(badId), /no longer in the list/);
    await assert.rejects(() => files.projects.save({ id: badId, name: "S", json: JSON.stringify({ version: 3 }), chat: "c" }), /Invalid project ID/);
  }
  assert.equal(requested.length, 0, "rejected IDs must never issue HTTP requests");

  // Tampered omnisynth.file.proj1 (`../../userinfo`) must be ignored; save must POST /files instead of PUT /files/../../userinfo.
  await files.projects.save({ id: "proj1", name: "Song", json: JSON.stringify({ version: 3 }), chat: "c1" });
  assert.deepEqual(requested, [{ url: "https://api.heyditto.ai/app-artifacts/v1/files", method: "POST" }]);

  // Tampered omnisynth.page.proj1 must be ignored by page() and pageIds().
  assert.equal(await files.projects.page("proj1"), null);
  assert.deepEqual(await files.projects.pageIds(), []);

  // 5. notifyStudioClear purges chats, projectHistory, autosave, and store/strudel/engine hooks.
  const chatId = "11111111-1111-4111-8111-111111111111";
  chats.open(chatId);
  chats.nameFirstTurn(chatId, "Private Secret Chat Title");
  assert.equal(chats.book().chats[0]?.title, "Private Secret Chat Title");

  projectHistory.record("before", "after", () => {});
  assert.equal(projectHistory.canUndo(), true);

  const localAutosave = createAutosave();
  localAutosave.opened("song-1", '{"secret":"data"}', { path: "Ditto", fileName: "Secret Song" });
  assert.equal(localAutosave.current().fileName, "Secret Song");
  localAutosave.clear();
  assert.equal(localAutosave.current().fileName, null);
  assert.equal(localAutosave.current().state, "new");

  notifyStudioClear();
  try {
    assert.equal(chats.project(), "legacy");
    assert.equal(chats.book().chats[0]?.title, "Original chat");
    assert.equal(projectHistory.canUndo(), false);
  } finally {
    notifyStudioEnter();
  }

  // Static checks that store, strudel, autosave, and account.ts wire onStudioClear + #root clear.
  const appStoreSrc = readFileSync(resolve(process.cwd(), "src", "stores", "app.ts"), "utf8");
  assert.match(appStoreSrc, /onStudioClear\(/);
  assert.match(appStoreSrc, /engine\.clear\(\{\s*purgeUnsavedTakes:\s*true\s*\}\)/);
  const strudelSrc = readFileSync(resolve(process.cwd(), "src", "engine", "strudel.ts"), "utf8");
  assert.match(strudelSrc, /onStudioClear\([\s\S]*?setUntrustedDraft\(false\)/);
  assert.doesNotMatch(strudelSrc, /onStudioClear\([\s\S]*?\buntrustedDraft\s*=\s*false/);
  const autosaveSrc = readFileSync(resolve(process.cwd(), "src", "lib", "autosave.ts"), "utf8");
  assert.match(autosaveSrc, /onStudioClear\(\(\) => autosave\.clear\(\)\)/);
  const accountSrc2 = readFileSync(resolve(process.cwd(), "src", "web", "account.ts"), "utf8");
  assert.match(accountSrc2, /getElementById\("root"\)\?\.replaceChildren\(\)/);
});
