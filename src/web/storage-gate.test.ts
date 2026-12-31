import assert from "node:assert/strict";
import { test } from "node:test";
import { notifyStudioEnter, notifyStudioLeave, setStudioStorageGate } from "../lib/site";

function installMemoryLocalStorage(seed: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(seed));
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    clear: () => { data.clear(); },
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() { return data.size; },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true });
  return {
    data,
    restore: () => {
      if (previous) Object.defineProperty(globalThis, "localStorage", previous);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    },
  };
}

test("losing browser ownership blocks localStorage mutations in songs and transport", async () => {
  const indexKey = "omnisynth.songs";
  const bobSongKey = "omnisynth.song.bob-track";
  const bobSongRaw = JSON.stringify({ name: "Bob Track", bpm: 120, tracks: [], timestamp: 1 });
  const bobIndexRaw = JSON.stringify([bobSongKey]);
  const storage = installMemoryLocalStorage({
    [bobSongKey]: bobSongRaw,
    [indexKey]: bobIndexRaw,
    "omnisynth.microphone": "bob-mic-id",
  });

  // Import after installing localStorage so module-level readers work cleanly in Bun.
  const { saveSong, loadSong, deleteSong } = await import("../lib/songs");
  const { recorder } = await import("../lib/transport");

  try {
    setStudioStorageGate(() => false);

    // Stale tab attempting to save a song must fail without mutating Bob's storage.
    assert.throws(() => saveSong("Alice Stale Track"), /sign-in has ended/i);
    assert.equal(storage.data.get(indexKey), bobIndexRaw);
    assert.equal(storage.data.has("omnisynth.song.alice-stale-track"), false);

    // Stale tab attempting to delete Bob's song must leave Bob's song and index intact.
    deleteSong(bobSongKey);
    assert.equal(storage.data.get(bobSongKey), bobSongRaw);
    assert.equal(storage.data.get(indexKey), bobIndexRaw);

    // Stale tab attempting to load Bob's legacy song (missing localChatProject) must not write metadata back.
    await loadSong(bobSongKey).catch(() => {});
    assert.equal(storage.data.get(bobSongKey), bobSongRaw);

    // Stale tab choosing a microphone must not overwrite Bob's saved device preference.
    recorder.choose("alice-mic-id");
    assert.equal(storage.data.get("omnisynth.microphone"), "bob-mic-id");

    // Once ownership is active again, song index and microphone mutations work on the real keys.
    setStudioStorageGate(() => true);
    const savedKey = saveSong("Bob New Track");
    assert.deepEqual(JSON.parse(storage.data.get(indexKey) ?? "[]"), [bobSongKey, savedKey]);
    deleteSong(savedKey);
    assert.deepEqual(JSON.parse(storage.data.get(indexKey) ?? "[]"), [bobSongKey]);
    recorder.choose("bob-mic-2");
    assert.equal(storage.data.get("omnisynth.microphone"), "bob-mic-2");
  } finally {
    setStudioStorageGate(() => true);
    storage.restore();
  }
});

test("conversation persistence refuses writes when ownership is paused or studio leave fires without an open DB handle, and suppresses expected leave errors in persist()", async () => {
  let idbOpens = 0;
  let releaseFirstTx!: () => void;
  let firstTxStarted!: () => void;
  const firstTxReady = new Promise<void>((r) => { firstTxStarted = r; });
  let txCount = 0;
  let closedCount = 0;
  const prevIdb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const makeOpenReq = () => {
    idbOpens++;
    const req: Record<string, unknown> = {};
    queueMicrotask(() => {
      req.result = {
        close: () => { closedCount++; },
        transaction: (_store: string, mode?: string) => {
          if (mode !== "readwrite") {
            return {
              objectStore: () => ({
                index: () => ({
                  openCursor: () => {
                    const curReq: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      curReq.result = null;
                      (curReq.onsuccess as (() => void) | undefined)?.();
                    });
                    return curReq;
                  },
                }),
              }),
            };
          }
          const idx = ++txCount;
          const tx: Record<string, unknown> = {
            objectStore: () => ({ put: () => {} }),
          };
          if (idx === 1) {
            queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
          } else {
            firstTxStarted();
            void new Promise<void>((r) => { releaseFirstTx = r; }).then(() => {
              (tx.oncomplete as (() => void) | undefined)?.();
            });
          }
          return tx;
        },
      };
      (req.onsuccess as (() => void) | undefined)?.();
    });
    return req;
  };
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    writable: true,
    value: { open: makeOpenReq },
  });
  const storage = installMemoryLocalStorage();
  try {
    const { conversation } = await import("../lib/conversation");
    // 1. Paused studio tab must not open IndexedDB at all.
    setStudioStorageGate(() => false);
    await assert.rejects(() => conversation.begin("private prompt", []), /could not be saved/i);
    assert.equal(idbOpens, 0, "paused studio tab must not open IndexedDB");

    // 2. Active turn queues a follow-up persist write while a prior write is in flight;
    //    firing studio leave must NOT surface an ordinary save-failure error.
    setStudioStorageGate(() => true);
    await conversation.begin("trusted prompt", []);
    assert.equal(idbOpens, 1);
    conversation.event({ type: "assistant", text: "first chunk" });
    await firstTxReady;
    conversation.event({ type: "assistant", text: "queued second chunk" });
    notifyStudioLeave();
    releaseFirstTx();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(closedCount, 1, "open IndexedDB connection must close on studio leave");
    assert.equal(conversation.error(), "", "expected leave rejection in persist() must not surface as a save-failure error");

    // 3. After studio leave, restoring the gate must never allow reopening omnisynth-conversation.
    setStudioStorageGate(() => true);
    await assert.rejects(() => conversation.begin("stale prompt after leave", []), /could not be saved/i);
    assert.equal(idbOpens, 1, "evicted studio tab must never reopen or recreate omnisynth-conversation");
  } finally {
    setStudioStorageGate(() => true);
    storage.restore();
    if (prevIdb) Object.defineProperty(globalThis, "indexedDB", prevIdb);
    else delete (globalThis as { indexedDB?: unknown }).indexedDB;
  }
});

test("keepRecordings gates unfinished IndexedDB writes on mayPersistLocal() and discards active recording on studio leave", async () => {
  let idbOpens = 0;
  let dbClosed = 0;
  const prevIdb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const windowListeners = new Map<string, Set<() => void>>();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      addEventListener: (type: string, fn: () => void) => {
        const set = windowListeners.get(type) ?? new Set();
        set.add(fn);
        windowListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: () => void) => {
        windowListeners.get(type)?.delete(fn);
      },
    },
  });
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    writable: true,
    value: {
      open: () => {
        idbOpens++;
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          req.result = {
            close: () => { dbClosed++; },
            transaction: () => {
              const tx: Record<string, unknown> = {
                commit: () => {},
                objectStore: () => ({
                  put: () => {},
                  add: () => {},
                  delete: () => {},
                  getAll: () => {
                    const r: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      r.result = [];
                      (r.onsuccess as (() => void) | undefined)?.();
                    });
                    return r;
                  },
                }),
              };
              queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
              return tx;
            },
          };
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      },
    },
  });

  const { keepRecordings } = await import("../lib/recordings");
  const { engine } = await import("../engine/engine");
  const origDiscard = engine.deck.discardRecording.bind(engine.deck);
  let discardCalls = 0;
  engine.deck.discardRecording = () => {
    discardCalls++;
    origDiscard();
  };
  const makePass = (id: string) => ({
    id,
    createdAt: Date.now(),
    project: "proj-1",
    projectName: "Song 1",
    track: "t1",
    trackName: "Mic",
    start: 0,
    musicStart: 0,
    sampleRate: 48000,
    inputLatency: 0,
    outputLatency: 0,
  });
  let disposeRecordings: (() => void) | null = null;
  try {
    setStudioStorageGate(() => false);
    disposeRecordings = keepRecordings();
    // Paused tab must not open omnisynth-unfinished during initial recover() or keeper writes.
    await new Promise((r) => setTimeout(r, 10));
    await engine.deck.keeper?.write(makePass("p1"), []);
    assert.equal(idbOpens, 0, "paused studio tab must not open omnisynth-unfinished");

    // Active tab opens omnisynth-unfinished on write, and studio leave detaches keeper,
    // discards active recording, removes unload listeners, and closes the DB handle.
    setStudioStorageGate(() => true);
    await engine.deck.keeper?.write(makePass("p2"), []);
    assert.equal(idbOpens, 1);
    assert.equal(windowListeners.get("beforeunload")?.size, 1);
    assert.equal(windowListeners.get("pagehide")?.size, 1);

    notifyStudioLeave();
    assert.equal(engine.deck.keeper, null, "studio leave must detach deck.keeper");
    assert.equal(discardCalls, 1, "studio leave must discard any in-flight recording");
    assert.equal(dbClosed, 1, "studio leave must close omnisynth-unfinished IndexedDB connection");
    assert.equal(windowListeners.get("beforeunload")?.size ?? 0, 0);
    assert.equal(windowListeners.get("pagehide")?.size ?? 0, 0);

    // Returning to the studio in the same tab restores deck.keeper and unload handlers without duplicating listeners.
    setStudioStorageGate(() => true);
    notifyStudioEnter();
    notifyStudioEnter();
    const getKeeper = () => engine.deck.keeper;
    const restoredKeeper = getKeeper();
    assert.notEqual(restoredKeeper, null, "returning to studio must restore deck.keeper");
    assert.equal(windowListeners.get("beforeunload")?.size, 1, "beforeunload listener must be restored once");
    assert.equal(windowListeners.get("pagehide")?.size, 1, "pagehide listener must be restored once");
    await restoredKeeper!.write(makePass("p3"), []);
    assert.equal(idbOpens, 2, "restored keeper must persist new recording chunks");
  } finally {
    disposeRecordings?.();
    engine.deck.discardRecording = origDiscard;
    engine.deck.keeper = null;
    setStudioStorageGate(() => true);
    if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
    else delete (globalThis as { window?: unknown }).window;
    if (prevIdb) Object.defineProperty(globalThis, "indexedDB", prevIdb);
    else delete (globalThis as { indexedDB?: unknown }).indexedDB;
  }
});

test("closeUnfinishedDb cancels a pending IndexedDB open and closes the late-resolved connection", async () => {
  const prevIdb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  let pendingReq: Record<string, unknown> | null = null;
  let closed = 0;
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    writable: true,
    value: {
      open: () => {
        const req: Record<string, unknown> = {};
        pendingReq = req;
        return req;
      },
    },
  });

  const { closeUnfinishedDb, keepPieces } = await import("../engine/unfinished");
  closeUnfinishedDb();
  try {
    const writePromise = keepPieces({
      id: "p-race",
      createdAt: Date.now(),
      project: "proj-1",
      projectName: "Song 1",
      track: "t1",
      trackName: "Mic",
      start: 0,
      musicStart: 0,
      sampleRate: 48000,
      inputLatency: 0,
      outputLatency: 0,
    }, []);
    assert.notEqual(pendingReq, null, "open() should have issued an IndexedDB open request");

    // Sign-out closes unfinished DB while the open request is still pending.
    closeUnfinishedDb();

    // Late resolution must immediately close the returned DB handle and reject the stale open.
    pendingReq!.result = {
      close: () => { closed++; },
      transaction: () => { throw new Error("canceled DB must never start a transaction"); },
    };
    (pendingReq!.onsuccess as () => void)();

    await assert.rejects(() => writePromise, /canceled/i);
    assert.equal(closed, 1, "late-resolved DB connection must be closed immediately");
  } finally {
    closeUnfinishedDb();
    if (prevIdb) Object.defineProperty(globalThis, "indexedDB", prevIdb);
    else delete (globalThis as { indexedDB?: unknown }).indexedDB;
  }
});

test("conversation persistence recovers after onversionchange + notifyStudioEnter() and resumeSession guards all awaits on leave", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const sessionSrc = readFileSync(join(process.cwd(), "src", "lib", "session.ts"), "utf8");
  assert.match(sessionSrc, /onStudioLeave\(\(\) => \{\s*left = true;/, "resumeSession must subscribe to onStudioLeave before connectAutosave");
  assert.match(sessionSrc, /function watchSession\(slot = true\) \{\s*if \(!mayPersistLocal\(\)\) return;/, "watchSession must refuse to arm after leave");
  assert.ok((sessionSrc.match(/if \(aborted\(\)\) return;/g) ?? []).length >= 5, "resumeSession must re-check leave/ownership after every async boundary");

  const conversationSrc = readFileSync(join(process.cwd(), "src", "lib", "conversation.ts"), "utf8");
  assert.match(conversationSrc, /onStudioEnter\(\(\) => \{\s*if \(mayPersistLocal\(\)\) removed = false;\s*\}\);/, "conversation.ts must reset removed on studio re-enter/rollback");
  assert.match(conversationSrc, /onversionchange\s*=\s*\(\) => \{\s*removed = true;\s*database = undefined;/, "onversionchange must clear cached closed DB promise");
});

test("resumeSession recovers autosave and session watcher after a rolled-back sign-out while keeping permanent leave blocked", async () => {
  const storage = installMemoryLocalStorage();
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const windowListeners = new Map<string, Set<() => void>>();
  const listResolvers: Array<(value: unknown[] | null) => void> = [];
  let saveCalls = 0;

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      addEventListener: (type: string, fn: () => void) => {
        const set = windowListeners.get(type) ?? new Set();
        set.add(fn);
        windowListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: () => void) => {
        windowListeners.get(type)?.delete(fn);
      },
      omnisynth: {
        projects: {
          list: () => new Promise<unknown[] | null>((resolve) => { listResolvers.push(resolve); }),
          open: async () => null,
          save: async () => {
            saveCalls++;
            return { path: "/tmp/song.omnisynth", fileName: "song.omnisynth" };
          },
          saveNow: () => {},
        },
      },
    },
  });

  const { resumeSession } = await import("../lib/session");
  const { autosave } = await import("../lib/autosave");
  const { store } = await import("../stores/app");
  const prevVisuals = store.visuals();

  try {
    setStudioStorageGate(() => true);
    // Make the project non-empty so autosave.flush() actually attempts to write when connected & allowed.
    store.setVisuals("osc(10).out()");

    // 1. Start resumeSession(); while projects.list() is pending, sign-out starts (notifyStudioLeave).
    const firstResume = resumeSession();
    assert.equal(listResolvers.length, 1, "initial resumeSession must call projects.list()");

    setStudioStorageGate(() => false);
    notifyStudioLeave();
    listResolvers.shift()!([]);
    await firstResume;

    assert.equal(windowListeners.get("beforeunload")?.size ?? 0, 0, "aborted resume must not arm unload listener");
    await autosave.flush();
    assert.equal(saveCalls, 0, "aborted resume must leave autosave disconnected");

    // 2. Sign-out rolls back: restoring ownership and firing notifyStudioEnter() restarts resumeSession().
    setStudioStorageGate(() => true);
    notifyStudioEnter();
    assert.equal(listResolvers.length, 1, "rolled-back sign-out must retry resumeSession()");
    listResolvers.shift()!([]);
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(windowListeners.get("beforeunload")?.size, 1, "recovered resume must attach beforeunload listener");
    assert.equal(windowListeners.get("pagehide")?.size, 1, "recovered resume must attach pagehide listener");
    await autosave.flush();
    assert.equal(saveCalls, 1, "recovered resume must reconnect autosave and persist edits");

    // 3. After watchSession() is armed, another reversible leave + rollback re-arms watcher and refreshes mayWrite.
    store.setVisuals("osc(20).out()");
    setStudioStorageGate(() => false);
    notifyStudioLeave();
    assert.equal(windowListeners.get("beforeunload")?.size ?? 0, 0, "leave must disarm beforeunload listener");
    await autosave.flush();
    assert.equal(saveCalls, 1, "leave must disconnect autosave");

    setStudioStorageGate(() => true);
    notifyStudioEnter();
    assert.equal(listResolvers.length, 1, "watchSession recovery must refresh projects.list()");
    listResolvers.shift()!([]);
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(windowListeners.get("beforeunload")?.size, 1, "watchSession recovery must re-attach beforeunload");
    assert.equal(windowListeners.get("pagehide")?.size, 1, "watchSession recovery must re-attach pagehide");
    await autosave.flush();
    assert.equal(saveCalls, 2, "watchSession recovery must reconnect autosave and restore mayWrite");

    // 4. Permanent sign-out/eviction stays blocked while ownership gate is false.
    store.setVisuals("osc(30).out()");
    setStudioStorageGate(() => false);
    notifyStudioLeave();
    notifyStudioEnter();
    assert.equal(listResolvers.length, 0, "evicted tab must not refresh projects.list()");
    assert.equal(windowListeners.get("beforeunload")?.size ?? 0, 0, "evicted tab must keep unload listener disarmed");
    await autosave.flush();
    assert.equal(saveCalls, 2, "evicted tab must keep autosave disconnected");
  } finally {
    store.setVisuals(prevVisuals);
    setStudioStorageGate(() => false);
    notifyStudioLeave();
    setStudioStorageGate(() => true);
    storage.restore();
    if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
    else delete (globalThis as { window?: unknown }).window;
  }
});

test("keepRecordings aborts in-flight recover() across async readPieces when studio leave fires and closeTakesDb handles pending opens", async () => {
  const prevIdb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const windowListeners = new Map<string, Set<() => void>>();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      addEventListener: (type: string, fn: () => void) => {
        const set = windowListeners.get(type) ?? new Set();
        set.add(fn);
        windowListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: () => void) => {
        windowListeners.get(type)?.delete(fn);
      },
    },
  });

  const { autosave } = await import("../lib/autosave");
  const currentProjectId = autosave.id();
  let releasePieces: (() => void) | null = null;
  let takesDbClosed = 0;
  let pendingTakesReq: Record<string, unknown> | null = null;

  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    writable: true,
    value: {
      open: (name: string) => {
        const req: Record<string, unknown> = {};
        if (name === "omnisynth-takes") {
          pendingTakesReq = req;
          return req;
        }
        queueMicrotask(() => {
          req.result = {
            close: () => {},
            transaction: () => ({
              objectStore: (storeName: string) => ({
                getAll: () => {
                  const r: Record<string, unknown> = {};
                  queueMicrotask(() => {
                    r.result = storeName === "passes"
                      ? [{
                          id: "pass-race-1",
                          createdAt: Date.now(),
                          project: currentProjectId,
                          projectName: "Secret Song",
                          track: "t1",
                          trackName: "Secret Vocal",
                          start: 0,
                          musicStart: 0,
                          sampleRate: 48000,
                          inputLatency: 0,
                          outputLatency: 0,
                        }]
                      : [];
                    (r.onsuccess as (() => void) | undefined)?.();
                  });
                  return r;
                },
                index: () => ({
                  getAll: () => {
                    const r: Record<string, unknown> = {};
                    releasePieces = () => {
                      r.result = [{ pass: "pass-race-1", blocks: [{ frame: 0, channels: [new Int16Array([1000, -1000])] }] }];
                      (r.onsuccess as (() => void) | undefined)?.();
                    };
                    return r;
                  },
                }),
              }),
            }),
          };
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      },
    },
  });

  const { keepRecordings } = await import("../lib/recordings");
  const { engine } = await import("../engine/engine");
  const { store } = await import("../stores/app");
  const { closeTakesDb, readTake } = await import("../engine/takes");
  const { closeUnfinishedDb } = await import("../engine/unfinished");

  closeUnfinishedDb();
  closeTakesDb();
  const origRecover = engine.deck.recover.bind(engine.deck);
  const origShowToast = store.showToast;
  let recoverCalls = 0;
  const toasts: string[] = [];
  engine.deck.recover = async () => {
    recoverCalls++;
    return true;
  };
  (store as unknown as { showToast: (msg: string) => void }).showToast = (msg: string) => { toasts.push(msg); };

  let disposeRecordings: (() => void) | null = null;
  try {
    setStudioStorageGate(() => true);
    disposeRecordings = keepRecordings();
    // Trigger recover() directly (Solid createEffect is a no-op under Bun's server bundle).
    engine.deck.keeper?.interrupted();
    // Wait for recover() to reach readPieces(pass.id)
    for (let i = 0; i < 20 && !releasePieces; i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(releasePieces, "recover() should have paused inside readPieces()");

    // Sign out while readPieces() is in flight, then let readPieces() resolve.
    setStudioStorageGate(() => false);
    notifyStudioLeave();
    releasePieces!();
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(recoverCalls, 0, "stale recover() must not invoke deck.recover() after studio leave");
    assert.deepEqual(toasts, [], "stale recover() must not leak track/project names via toast after studio leave");

    // Verify closeTakesDb() cancels a pending omnisynth-takes open and closes late-resolved handles.
    setStudioStorageGate(() => true);
    const takeRead = readTake("take-1");
    assert.notEqual(pendingTakesReq, null, "readTake should issue indexedDB.open('omnisynth-takes')");
    closeTakesDb();
    pendingTakesReq!.result = {
      close: () => { takesDbClosed++; },
      transaction: () => { throw new Error("canceled takes DB must not start a transaction"); },
    };
    (pendingTakesReq!.onsuccess as () => void)();
    await assert.rejects(() => takeRead, /canceled/i);
    assert.equal(takesDbClosed, 1, "late-resolved takes DB connection must be closed immediately");

    // Verify App.tsx cancels pending onRecorded retry timers on studio leave.
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const appSrc = readFileSync(join(process.cwd(), "src", "App.tsx"), "utf8");
    assert.match(appSrc, /onCleanup\(onStudioLeave\(cancelPendingRecordings\)\)/, "App.tsx must cancel pending onRecorded timers on studio leave");
    assert.match(appSrc, /if \(!mayPersistLocal\(\)\) \{ finish\(false\); return; \}/, "App.tsx onRecorded must check mayPersistLocal()");
  } finally {
    disposeRecordings?.();
    engine.deck.recover = origRecover;
    (store as unknown as { showToast: typeof origShowToast }).showToast = origShowToast;
    closeUnfinishedDb();
    closeTakesDb();
    setStudioStorageGate(() => true);
    if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
    else delete (globalThis as { window?: unknown }).window;
    if (prevIdb) Object.defineProperty(globalThis, "indexedDB", prevIdb);
    else delete (globalThis as { indexedDB?: unknown }).indexedDB;
  }
});

test("Pass 97: saveTake/readTake enforce mayPersistLocal and Browser Studio ownerId isolation, and songs.ts strips audioTracks on file export/untrusted import", async () => {
  const { setStudioStorageGate, setStudioTakesOwner } = await import("../lib/site");
  const { closeTakesDb, readTake, saveTake } = await import("../engine/takes");

  const prevIdb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const records = new Map<string, Record<string, unknown>>();
  let openCalls = 0;

  let onBeforeGetResolve: (() => void) | null = null;
  const fakeIdb = {
    open: () => {
      openCalls++;
      const req: Record<string, unknown> = {};
      const db = {
        objectStoreNames: { contains: () => true },
        close: () => {},
        transaction: () => {
          const tx: Record<string, unknown> = {};
          const storeObj = {
            put: (val: Record<string, unknown>) => {
              records.set(String(val.id), val);
              queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
            },
            get: (id: string) => {
              const r: Record<string, unknown> = {};
              queueMicrotask(() => {
                onBeforeGetResolve?.();
                r.result = records.get(id);
                (r.onsuccess as (() => void) | undefined)?.();
              });
              return r;
            },
            delete: (id: string) => {
              records.delete(id);
              queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
            },
          };
          tx.objectStore = () => storeObj;
          return tx;
        },
      };
      queueMicrotask(() => {
        req.result = db;
        (req.onsuccess as (() => void) | undefined)?.();
      });
      return req;
    },
  };
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: fakeIdb });

  let activeOwner: string | null = "user-alice";
  try {
    closeTakesDb();
    setStudioTakesOwner(() => activeOwner);

    // 1. saveTake & readTake refuse when mayPersistLocal() is false without touching IndexedDB.
    setStudioStorageGate(() => false);
    await assert.rejects(
      () => saveTake({ id: "t-blocked", createdAt: Date.now(), sampleRate: 48000, samples: new Int16Array(4) }),
      /Local persistence is disabled/i,
    );
    assert.equal(await readTake("t-blocked"), undefined, "readTake must return undefined when persistence is disabled");
    assert.equal(openCalls, 0);
    assert.equal(records.size, 0);

    // 2. saveTake stamps ownerId for Alice; Alice can read it back, Bob cannot, signed-out cannot, and unscoped legacy takes are hidden from scoped studio accounts.
    setStudioStorageGate(() => true);
    await saveTake({ id: "t-alice", createdAt: Date.now(), sampleRate: 48000, samples: new Int16Array(4) });
    assert.equal(records.get("t-alice")?.ownerId, "user-alice");

    const aliceRead = await readTake("t-alice");
    assert.equal(aliceRead?.id, "t-alice");

    // 2b. Account switch while IndexedDB read is pending must NOT return previous account's take.
    onBeforeGetResolve = () => { activeOwner = "user-bob"; };
    assert.equal(await readTake("t-alice"), undefined, "Account switch mid-read must return undefined");
    onBeforeGetResolve = null;

    // 2c. Persistence gate closing while IndexedDB read is pending must NOT return the take.
    activeOwner = "user-alice";
    onBeforeGetResolve = () => { setStudioStorageGate(() => false); };
    assert.equal(await readTake("t-alice"), undefined, "Closing persistence gate mid-read must return undefined");
    onBeforeGetResolve = null;
    setStudioStorageGate(() => true);

    activeOwner = "user-bob";
    assert.equal(await readTake("t-alice"), undefined, "Account B must not read Account A's voice take");

    // Pre-existing unscoped take (no ownerId) is also invisible to Browser Studio accounts.
    records.set("t-legacy", { id: "t-legacy", createdAt: Date.now(), sampleRate: 48000, samples: new Int16Array(4) });
    assert.equal(await readTake("t-legacy"), undefined, "Unscoped legacy take must not leak to Browser Studio accounts");

    activeOwner = null;
    assert.equal(await readTake("t-alice"), undefined, "Signed-out Browser Studio must not read takes");
    await assert.rejects(
      () => saveTake({ id: "t-signed-out", createdAt: Date.now(), sampleRate: 48000, samples: new Int16Array(4) }),
      /Sign in to save recordings/i,
    );

    // 3. Static verification: host.ts wires setStudioTakesOwner, and songs.ts strips audioTracks on exportSongFile & untrusted importSongFile.
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const hostSrc = readFileSync(join(process.cwd(), "src", "web", "host.ts"), "utf8");
    assert.match(hostSrc, /setStudioTakesOwner\(\(\) => account\.session\(\)\?\.id \?\? null\)/);
    const songsSrc = readFileSync(join(process.cwd(), "src", "lib", "songs.ts"), "utf8");
    assert.match(songsSrc, /const \{ audioTracks: _recorded, \.\.\.copy \} = exported;/);
    assert.match(songsSrc, /const file = picked\.chat \? rawFile : \(\(\) => \{ const \{ audioTracks: _recorded, \.\.\.rest \} = rawFile; return rest; \}\)\(\);/);
  } finally {
    closeTakesDb();
    setStudioTakesOwner(null);
    setStudioStorageGate(() => true);
    if (prevIdb) Object.defineProperty(globalThis, "indexedDB", prevIdb);
    else delete (globalThis as { indexedDB?: unknown }).indexedDB;
  }
});

test("unfinished recording storage gates IndexedDB open/read/write/forget on mayPersistLocal() and avoids post-leave re-open", async () => {
  const {
    closeUnfinishedDb,
    forgetPass,
    keepPieces,
    readPieces,
    unfinishedPasses,
  } = await import("../engine/unfinished");

  let openCalls = 0;
  let closedCalls = 0;
  let getAllDeliver: (() => void) | null = null;
  let openDeliver: (() => void) | null = null;
  let deferOpen = false;
  const fakeDb = {
    close: () => { closedCalls++; },
    transaction: () => ({
      oncomplete: null as null | (() => void),
      onabort: null,
      onerror: null,
      commit() { queueMicrotask(() => { this.oncomplete?.(); }); },
      objectStore: () => ({
        put() {},
        add() {},
        delete() {},
        getAll() {
          const req: Record<string, unknown> = {};
          getAllDeliver = () => {
            req.result = [
              {
                id: "expired-pass",
                createdAt: 0,
                project: "p1",
                projectName: "P1",
                track: "t1",
                trackName: "T1",
                start: 0,
                musicStart: 0,
                sampleRate: 48000,
                inputLatency: 0,
                outputLatency: 0,
              },
            ];
            (req.onsuccess as (() => void) | undefined)?.();
          };
          return req;
        },
        index: () => ({
          getAll() {
            const req: Record<string, unknown> = {};
            queueMicrotask(() => {
              req.result = [];
              (req.onsuccess as (() => void) | undefined)?.();
            });
            return req;
          },
          openKeyCursor() {
            const req: Record<string, unknown> = {};
            queueMicrotask(() => {
              req.result = null;
              (req.onsuccess as (() => void) | undefined)?.();
            });
            return req;
          },
        }),
      }),
    }),
  };

  const prevIdb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    writable: true,
    value: {
      open: () => {
        openCalls++;
        const req: Record<string, unknown> = {};
        const deliver = () => {
          req.result = fakeDb;
          (req.onsuccess as (() => void) | undefined)?.();
        };
        if (deferOpen) openDeliver = deliver;
        else queueMicrotask(deliver);
        return req;
      },
    },
  });

  try {
    closeUnfinishedDb();

    // 1. When persistence is disabled, none of the unfinished helpers may open IndexedDB.
    setStudioStorageGate(() => false);
    await keepPieces(
      {
        id: "blocked",
        createdAt: Date.now(),
        project: "p",
        projectName: "P",
        track: "t",
        trackName: "T",
        start: 0,
        musicStart: 0,
        sampleRate: 48000,
        inputLatency: 0,
        outputLatency: 0,
      },
      [],
    );
    assert.deepEqual(await unfinishedPasses(), []);
    assert.deepEqual(await readPieces("blocked"), []);
    await forgetPass("blocked");
    assert.equal(openCalls, 0, "disabled persistence gate must prevent opening omnisynth-unfinished");

    // 2. If studio leaves while unfinishedPasses() getAll() is in flight with expired passes,
    //    unfinishedPasses() must return [] without spawning forgetPass() or re-opening IndexedDB.
    setStudioStorageGate(() => true);
    const pendingPasses = unfinishedPasses();
    for (let i = 0; i < 20 && !getAllDeliver; i++) await new Promise((r) => setTimeout(r, 1));
    assert.ok(getAllDeliver, "expected getAll request to be in flight");
    assert.equal(openCalls, 1);

    setStudioStorageGate(() => false);
    closeUnfinishedDb();
    (getAllDeliver as () => void)();
    assert.deepEqual(await pendingPasses, []);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(openCalls, 1, "expired stale cleanup must not re-open omnisynth-unfinished after studio leave");

    // 3. If persistence flips off while indexedDB.open() is still pending, onsuccess must close db and reject.
    deferOpen = true;
    openDeliver = null;
    setStudioStorageGate(() => true);
    const pendingOpen = readPieces("in-flight-open");
    assert.equal(openCalls, 2);
    assert.ok(openDeliver);
    setStudioStorageGate(() => false);
    const closedBefore = closedCalls;
    (openDeliver as () => void)();
    await assert.rejects(() => pendingOpen, /canceled/i);
    assert.equal(closedCalls, closedBefore + 1, "canceled open() must immediately close the returned IDB handle");
  } finally {
    closeUnfinishedDb();
    setStudioStorageGate(() => true);
    if (prevIdb) Object.defineProperty(globalThis, "indexedDB", prevIdb);
    else delete (globalThis as { indexedDB?: unknown }).indexedDB;
  }
});
