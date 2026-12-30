import assert from "node:assert/strict";
import { test } from "node:test";
import { DittoError, clearStoredWork, createAccountRuntime, ownerKey, parseStoredSession, refused, request } from "./account";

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
