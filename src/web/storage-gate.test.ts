import assert from "node:assert/strict";
import { test } from "node:test";
import { notifyStudioLeave, setStudioStorageGate } from "../lib/site";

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

test("conversation persistence refuses writes when ownership is paused or studio leave fires without an open DB handle", async () => {
  let idbOpens = 0;
  const prevIdb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    writable: true,
    value: {
      open: () => {
        idbOpens++;
        throw new Error("indexedDB.open must not be called when persistence is gated or after leave");
      },
    },
  });
  const storage = installMemoryLocalStorage();
  try {
    const { conversation } = await import("../lib/conversation");
    setStudioStorageGate(() => false);
    await assert.rejects(() => conversation.begin("private prompt", []), /could not be saved/i);
    assert.equal(idbOpens, 0, "paused studio tab must not open IndexedDB");

    // Once studio leave fires, even restoring the gate must not allow recreating the conversation DB.
    notifyStudioLeave();
    setStudioStorageGate(() => true);
    await assert.rejects(() => conversation.begin("stale prompt after leave", []), /could not be saved/i);
    assert.equal(idbOpens, 0, "evicted studio tab must never reopen or recreate omnisynth-conversation");
  } finally {
    setStudioStorageGate(() => true);
    storage.restore();
    if (prevIdb) Object.defineProperty(globalThis, "indexedDB", prevIdb);
    else delete (globalThis as { indexedDB?: unknown }).indexedDB;
  }
});
