import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import * as Tone from "tone";
import { AudioDeck, isValidStoredTake, type DeckHost, type RecordingKeeper } from "./audio-deck";
import { closeTakesDb } from "./takes";
import type { CapturedBlock, Input } from "./recorder";
import type { UnfinishedPass } from "./unfinished";

// Enough storage to accept a take.
(globalThis as { indexedDB?: unknown }).indexedDB = {
  open: () => {
    const transaction = () => {
      const tx: Record<string, unknown> = { objectStore: () => ({ put: () => setTimeout(() => (tx.oncomplete as () => void)()) }) };
      return tx;
    };
    const request: Record<string, unknown> = { result: { transaction, close: () => {} } };
    setTimeout(() => (request.onsuccess as () => void)());
    return request;
  },
};

function createFakeHost(): DeckHost & { changedCount: number; stoppedCount: number } {
  const host = {
    changedCount: 0,
    stoppedCount: 0,
    shape: () => ({ timeSignature: [4, 4] as [number, number], arrangement: [], sections: [], loopBeats: 16 }),
    bpm: () => 120,
    output: () => ({}) as never,
    level: () => 0.8,
    cue: () => 0,
    align: () => {},
    arrive: () => {},
    sectionIndex: () => 0,
    playing: () => false,
    play: async () => 0,
    stop: () => { host.stoppedCount++; },
    otherSolo: () => false,
    changed: () => { host.changedCount++; },
  };
  return host;
}

function createFakeInput() {
  const state = {
    monitorCalls: [] as boolean[],
    closed: 0,
    recorded: 0,
  };
  const handle: Input = {
    label: "Test Mic",
    level: () => 0,
    record: () => { state.recorded++; },
    finish: () => null,
    drain: () => ({ sampleRate: 48_000, inputLatency: 0, blocks: [] }),
    monitor: (on: boolean) => { state.monitorCalls.push(on); },
    close: () => { state.closed++; },
  };
  return { handle, state };
}

test("AudioDeck.setMonitor(false) while openMicrophone is pending cancels monitoring and closes the late-resolved mic", async () => {
  const host = createFakeHost();
  const mic = createFakeInput();
  let resolveOpen!: (input: Input) => void;
  const deck = new AudioDeck(host, {
    openInput: () => new Promise<Input>((resolve) => { resolveOpen = resolve; }),
  });

  const enablePromise = deck.setMonitor(true, "mic-1");
  assert.equal(deck.state().monitoring, true);

  await deck.setMonitor(false);
  assert.equal(deck.state().monitoring, false);

  resolveOpen(mic.handle);
  await enablePromise;

  assert.equal(deck.state().monitoring, false);
  assert.deepEqual(mic.state.monitorCalls, [false]);
  assert.equal(mic.state.closed, 1);
});

test("AudioDeck.setMonitor(true) resets monitoring to false if opening the microphone fails", async () => {
  const host = createFakeHost();
  const mic = createFakeInput();
  let attempt = 0;
  const deck = new AudioDeck(host, {
    openInput: async () => {
      attempt++;
      if (attempt === 1) throw new Error("permission denied");
      return mic.handle;
    },
  });

  await assert.rejects(() => deck.setMonitor(true), /permission denied/);
  assert.equal(deck.state().monitoring, false);

  // Subsequent recording must not unexpectedly turn on speaker monitoring.
  const track = deck.add("Voice");
  await deck.record(track.id, { countIn: 0 });
  assert.deepEqual(mic.state.monitorCalls, [false]);
});

test("AudioDeck.load() disables active monitoring and closes the microphone", async () => {
  const host = createFakeHost();
  const mic = createFakeInput();
  const deck = new AudioDeck(host, {
    openInput: async () => mic.handle,
  });

  await deck.setMonitor(true);
  assert.equal(deck.state().monitoring, true);
  assert.deepEqual(mic.state.monitorCalls, [true]);

  deck.load([]);
  assert.equal(deck.state().monitoring, false);
  assert.deepEqual(mic.state.monitorCalls, [true, false]);
  assert.equal(mic.state.closed, 1);
});

test("AudioDeck.load() while setMonitor(true) is pending closes the late-resolved microphone", async () => {
  const host = createFakeHost();
  const mic = createFakeInput();
  let resolveOpen!: (input: Input) => void;
  let markStarted!: () => void;
  const openStarted = new Promise<void>((resolve) => { markStarted = resolve; });
  const deck = new AudioDeck(host, {
    openInput: () => new Promise<Input>((resolve) => {
      resolveOpen = resolve;
      markStarted();
    }),
  });

  const enablePromise = deck.setMonitor(true);
  await openStarted;
  deck.load([]);
  assert.equal(deck.state().monitoring, false);

  resolveOpen(mic.handle);
  await enablePromise;

  assert.equal(deck.state().monitoring, false);
  assert.deepEqual(mic.state.monitorCalls, [false]);
  assert.equal(mic.state.closed, 1);
});

test("AudioDeck microphone disconnect updates DeckState.monitoring and closes the handle", async () => {
  const host = createFakeHost();
  const mic = createFakeInput();
  let triggerLost!: () => void;
  const deck = new AudioDeck(host, {
    openInput: async (_device, onEnded) => {
      triggerLost = onEnded;
      return mic.handle;
    },
  });

  await deck.setMonitor(true);
  assert.equal(deck.state().monitoring, true);
  const beforeChanges = host.changedCount;

  triggerLost();
  assert.equal(deck.state().monitoring, false);
  assert.equal(mic.state.closed, 1);
  assert.ok(host.changedCount > beforeChanges);
});

test("Timeline binds Hear myself to song.monitoring and tears down monitoring on unmount or simple view", () => {
  const src = readFileSync(join(process.cwd(), "src", "components", "Timeline.tsx"), "utf8");
  assert.ok(src.includes("song.monitoring"));
  assert.match(src, /onCleanup\(\(\) => \{[\s\S]*?engine\.deck\.setMonitor\(false\)/);
  assert.match(src, /if \(props\.simple && song\.monitoring\)\s*void engine\.deck\.setMonitor\(false\)/);
});

test("AudioDeck.load() while record() is awaiting openMicrophone cancels start and closes the late-resolved mic", async () => {
  const host = createFakeHost();
  const mic = createFakeInput();
  let resolveOpen!: (input: Input) => void;
  let markStarted!: () => void;
  const openStarted = new Promise<void>((resolve) => { markStarted = resolve; });
  const deck = new AudioDeck(host, {
    openInput: () => new Promise<Input>((resolve) => {
      resolveOpen = resolve;
      markStarted();
    }),
  });
  const track = deck.add("Voice");

  const recPromise = deck.record(track.id, { countIn: 0 });
  await openStarted;
  // Concurrent record() and remove() on the pending track must be rejected.
  await assert.rejects(() => deck.record(track.id, { countIn: 0 }), /already recording/i);
  assert.throws(() => deck.remove(track.id), /stop recording first/i);

  // Switching projects while mic permission is pending must cancel the recording start.
  deck.load([]);
  resolveOpen(mic.handle);
  await recPromise;

  assert.equal(deck.state().recording, null);
  assert.equal(mic.state.recorded, 0);
  assert.equal(mic.state.closed, 1);
  assert.deepEqual(mic.state.monitorCalls, [false]);
});

test("AudioDeck.finish() ignores a deferred onRecorded apply callback if load() switched projects", async () => {
  const host = createFakeHost();
  const deferredCallbacks: Array<() => void> = [];
  const mic = createFakeInput();
  mic.handle.finish = () => ({
    sampleRate: 48_000,
    start: 0,
    inputLatency: 0,
    samples: new Int16Array(48_000).fill(8192),
    truncated: false,
  });
  const ctx = Tone.getContext() as unknown as { createBuffer: (c: number, len: number, sr: number) => unknown };
  const origCreateBuffer = ctx.createBuffer;
  ctx.createBuffer = (_c: number, len: number) => {
    const data = new Float32Array(len);
    return { getChannelData: () => data };
  };
  try {
    const deck = new AudioDeck(host, {
      openInput: async () => mic.handle,
    });
    deck.onRecorded = (_trackId, apply) => { deferredCallbacks.push(apply); };
    const track = deck.add("Voice");
    await deck.record(track.id, { countIn: 0 });
    deck.onStop();
    // Allow finish()'s async saveTake() fallback to run and invoke onRecorded.
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(deferredCallbacks.length, 1);

    // Switch to another project that happens to have a track with the same ID.
    deck.load([{ id: track.id, name: "New Project Voice", volume: 0, pan: 0, muted: false, solo: false, clips: [] }]);
    // Deferred retry fires after project switch; must not mutate the new project's track.
    deferredCallbacks[0]();
    assert.equal(deck.tracks[0].clips.length, 0);
  } finally {
    ctx.createBuffer = origCreateBuffer;
  }
});

/** Two seconds of sound that began half a second before the music. */
const pieces: CapturedBlock[] = [{ frame: 0, channels: [new Int16Array(96_000).fill(8192)] }];
const cutShort: UnfinishedPass = {
  id: "take-cut", createdAt: 1, project: "song", projectName: "Song", track: "voice", trackName: "Lead vocal",
  start: 8, musicStart: 0.5, sampleRate: 48_000, inputLatency: 0, outputLatency: 0,
};
function createFakeKeeper() {
  const log = { written: [] as Array<{ pass: UnfinishedPass; blocks: CapturedBlock[] }>, forgotten: [] as string[], interrupted: 0 };
  const keeper: RecordingKeeper = {
    project: () => ({ id: "song", name: "Song" }),
    write: async (pass, blocks) => { log.written.push({ pass, blocks }); },
    forget: (id) => { log.forgotten.push(id); },
    interrupted: () => { log.interrupted++; },
  };
  return { keeper, log };
}
async function withBuffers(work: () => Promise<void>) {
  const ctx = Tone.getContext() as unknown as { createBuffer: unknown };
  const original = ctx.createBuffer;
  ctx.createBuffer = (_c: number, length: number) => ({ getChannelData: () => new Float32Array(length) });
  try { await work(); } finally { ctx.createBuffer = original; }
}

test("closing in the middle of a recording stores the last piece and where it belongs", async () => {
  const mic = createFakeInput();
  mic.handle.drain = () => ({ sampleRate: 48_000, inputLatency: 0.01, blocks: pieces });
  const { keeper, log } = createFakeKeeper();
  const host = createFakeHost();
  host.play = async () => 3;
  const deck = new AudioDeck(host, { openInput: async () => mic.handle });
  deck.keeper = keeper;
  const track = deck.add("Voice");
  deck.closing();
  assert.equal(log.written.length, 0, "nothing to keep when nothing is recording");
  await deck.record(track.id, { countIn: 1 });
  deck.closing();
  const [{ pass, blocks }] = log.written;
  assert.deepEqual([pass.project, pass.track, pass.trackName, pass.musicStart, pass.inputLatency], ["song", track.id, "Voice", 3, 0.01]);
  assert.equal(blocks, pieces);
  assert.ok(deck.handles(pass.id), "a recording still going is not one to bring back");
  assert.deepEqual(log.forgotten, []);
  deck.onStop();
  assert.deepEqual(log.forgotten, [pass.id], "a recording that captured nothing leaves nothing behind");
});

test("a recording that was cut short comes back once, in time with the song", () => withBuffers(async () => {
  const { keeper, log } = createFakeKeeper();
  const deck = new AudioDeck(createFakeHost());
  deck.keeper = keeper;
  // Its track was added moments before the crash and never reached the file.
  assert.equal(await deck.recover(cutShort, pieces), true);
  assert.deepEqual([deck.tracks[0].id, deck.tracks[0].name], ["voice", "Lead vocal"]);
  const [clip] = deck.tracks[0].clips;
  assert.deepEqual([clip.take, clip.start, clip.offset, clip.duration], ["take-cut", 8, 0.5, 1.5]);
  assert.deepEqual(log.forgotten, ["take-cut"]);
  assert.ok(deck.handles("take-cut"), "undoing it does not bring it back again");
}));

test("a recording cut short during the count-in adds nothing", async () => {
  const { keeper, log } = createFakeKeeper();
  const deck = new AudioDeck(createFakeHost());
  deck.keeper = keeper;
  assert.equal(await deck.recover({ ...cutShort, musicStart: Infinity }, pieces), false);
  assert.equal(deck.tracks.length, 0);
  assert.deepEqual(log.forgotten, ["take-cut"]);
});

test("the stored recording stays until the song that holds the take is saved", () => withBuffers(async () => {
  const { keeper, log } = createFakeKeeper();
  const deck = new AudioDeck(createFakeHost());
  deck.keeper = keeper;
  deck.onRecorded = async (_id, apply) => { apply(); return false; };
  assert.equal(await deck.recover(cutShort, pieces), true);
  assert.deepEqual(log.forgotten, []);
}));

test("a take whose song was replaced waits for that song instead of being dropped", () => withBuffers(async () => {
  const { keeper, log } = createFakeKeeper();
  const deck = new AudioDeck(createFakeHost());
  deck.keeper = keeper;
  const done = deck.recover(cutShort, pieces);
  deck.load([]);
  assert.equal(await done, false);
  assert.deepEqual([log.forgotten, log.interrupted, deck.handles("take-cut")], [[], 1, false]);
}));

test("a recording that could not be brought back is tried again later", () => withBuffers(async () => {
  const { keeper, log } = createFakeKeeper();
  const deck = new AudioDeck(createFakeHost());
  deck.keeper = keeper;
  const place = deck.onRecorded;
  deck.onRecorded = () => Promise.reject(new Error("busy"));
  await assert.rejects(deck.recover(cutShort, pieces), /busy/);
  assert.deepEqual([deck.handles("take-cut"), log.forgotten], [false, []]);
  deck.onRecorded = place;
  assert.equal(await deck.recover(cutShort, pieces), true);
  assert.equal(deck.tracks[0].clips.length, 1);
}));

test("a finished take that cannot be placed says so and stays stored", () => withBuffers(async () => {
  const mic = createFakeInput();
  mic.handle.finish = () => ({ sampleRate: 48_000, start: 0, inputLatency: 0, samples: new Int16Array(48_000).fill(8192), truncated: false });
  const { keeper, log } = createFakeKeeper();
  const deck = new AudioDeck(createFakeHost(), { openInput: async () => mic.handle });
  const problems: string[] = [];
  deck.keeper = keeper;
  deck.onProblem = (message) => problems.push(message);
  deck.onRecorded = () => Promise.reject(new Error("no room"));
  await deck.record(deck.add("Voice").id, { countIn: 0 });
  deck.onStop();
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.match(problems.join(), /could not be added.*next time the song opens.*no room/);
  assert.deepEqual(log.forgotten, []);
}));

test("a crash right after the count-in still leaves a take that can be placed", async () => {
  const mic = createFakeInput();
  mic.handle.drain = () => ({ sampleRate: 48_000, inputLatency: 0, blocks: [] });
  const { keeper, log } = createFakeKeeper();
  const host = createFakeHost();
  host.play = async () => 3;
  const deck = new AudioDeck(host, { openInput: async () => mic.handle });
  deck.keeper = keeper;
  await deck.record(deck.add("Voice").id, { countIn: 1 });
  assert.equal(log.written.at(-1)?.pass.musicStart, 3);
  deck.onStop();
});

test("deleting the track while its take is being saved keeps the stored recording", () => withBuffers(async () => {
  const mic = createFakeInput();
  mic.handle.finish = () => ({ sampleRate: 48_000, start: 0, inputLatency: 0, samples: new Int16Array(48_000).fill(8192), truncated: false });
  const { keeper, log } = createFakeKeeper();
  const deck = new AudioDeck(createFakeHost(), { openInput: async () => mic.handle });
  deck.keeper = keeper;
  const track = deck.add("Voice");
  deck.onRecorded = async (_id, apply) => { deck.remove(track.id); apply(); return true; };
  await deck.record(track.id, { countIn: 0 });
  deck.onStop();
  for (let n = 0; n < 50 && !log.interrupted; n++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual([log.forgotten, log.interrupted], [[], 1]);
}));

test("security: corrupt UnfinishedPass records are forgotten without throwing and leading bad blocks do not discard valid audio", () => withBuffers(async () => {
  const { keeper, log } = createFakeKeeper();
  const deck = new AudioDeck(createFakeHost());
  deck.keeper = keeper;

  // Invalid sampleRate, track id, and take id are rejected cleanly and forgotten instead of causing an infinite retry loop.
  for (const bad of [
    { ...cutShort, id: "take-bad-sr", sampleRate: Number.NaN },
    { ...cutShort, id: "take-low-sr", sampleRate: 100 },
    { ...cutShort, id: "take-high-sr", sampleRate: 999_999 },
    { ...cutShort, id: "take-bad-track", track: "../evil" },
    { ...cutShort, id: "bad id with spaces" },
  ]) {
    assert.equal(await deck.recover(bad, pieces), false);
    assert.ok(log.forgotten.includes(bad.id), `corrupt pass ${bad.id} must be forgotten`);
  }

  // Leading malformed block must not prevent recovering valid subsequent blocks.
  const mixed = [
    { frame: Number.NaN, channels: [new Int16Array(128)] },
    ...pieces,
  ];
  assert.equal(await deck.recover({ ...cutShort, id: "take-mixed" }, mixed), true);
  assert.equal(deck.tracks[0].clips.length, 1);

  // Oversized stored takes (> MAX_TAKE_SECONDS * sampleRate) must be rejected before keep()/AudioBuffer allocation.
  assert.equal(isValidStoredTake({ id: "take-ok", createdAt: 1, sampleRate: 8_000, samples: new Int16Array(8_000) }), true);
  assert.equal(isValidStoredTake({ id: "take-huge", createdAt: 1, sampleRate: 8_000, samples: new Int16Array(900 * 8_000 + 1) }), false);
  assert.equal(isValidStoredTake({ id: "take-empty", createdAt: 1, sampleRate: 48_000, samples: new Int16Array(0) }), false);

  // Verify App.tsx does not spin an unbounded retry timer on failed autosave and recordings.ts isolates per-pass failures.
  const appSrc = readFileSync(join(process.cwd(), "src", "App.tsx"), "utf8");
  assert.equal(/setTimeout\(settled,\s*2000\)/.test(appSrc), false, "onRecorded must not spin an infinite 2s timer when autosave fails");
  const recLibSrc = readFileSync(join(process.cwd(), "src", "lib", "recordings.ts"), "utf8");
  assert.match(recLibSrc, /deferred\.add\(pass\.id\)/, "keepRecordings must isolate failing passes so other passes still recover");
}));

test("AudioDeck.discardRecording cancels pending openMicrophone start, stops playback, and disables monitoring", async () => {
  // 1. Pending openMicrophone() during record() must not start recording or remain open after discardRecording().
  {
    const host = createFakeHost();
    const mic = createFakeInput();
    let resolveOpen!: (input: Input) => void;
    let markStarted!: () => void;
    const openStarted = new Promise<void>((resolve) => { markStarted = resolve; });
    const deck = new AudioDeck(host, {
      openInput: () => new Promise<Input>((resolve) => {
        resolveOpen = resolve;
        markStarted();
      }),
    });
    const track = deck.add("Voice");

    const recPromise = deck.record(track.id, { countIn: 1 });
    await openStarted;
    deck.discardRecording();
    assert.equal(host.stoppedCount, 1, "discardRecording must stop the host");

    resolveOpen(mic.handle);
    await recPromise;

    assert.equal(deck.state().recording, null, "late-resolved mic must not start recording after discard");
    assert.equal(deck.state().monitoring, false, "monitoring must be false after discard");
    assert.equal(mic.state.recorded, 0, "late-resolved mic must never call input.record()");
    assert.equal(mic.state.closed, 1, "late-resolved mic must be closed after discard");
  }

  // 2. Active count-in/playback with monitoring enabled must stop host, disable monitoring, and close mic.
  {
    const host = createFakeHost();
    let resolvePlay!: (musicStart: number) => void;
    host.play = () => new Promise<number>((resolve) => { resolvePlay = resolve; });
    const mic = createFakeInput();
    const deck = new AudioDeck(host, { openInput: async () => mic.handle });
    const track = deck.add("Voice");

    await deck.setMonitor(true);
    assert.equal(deck.state().monitoring, true);

    const recPromise = deck.record(track.id, { countIn: 1 });
    await new Promise((r) => setTimeout(r, 5));
    assert.notEqual(deck.state().recording, null, "recording pass should be active during count-in");

    deck.discardRecording();
    assert.equal(deck.state().recording, null);
    assert.equal(deck.state().monitoring, false, "discardRecording must reset monitoring to false");
    assert.equal(host.stoppedCount, 1, "discardRecording must stop active count-in/playback");
    assert.equal(mic.state.closed, 1, "discardRecording must close the microphone");

    resolvePlay(1.0);
    await recPromise;
    assert.equal(deck.state().recording, null);
    assert.equal(deck.tracks[0].clips.length, 0, "discarded recording must not save a clip");
  }

  // 3. discardRecording() called after finish() cleared this.pass (while settle()/saveTake is in flight)
  //    must still bump generation so settle() never mutates tracks or invokes onRecorded after sign-out.
  {
    const host = createFakeHost();
    const mic = createFakeInput();
    mic.handle.finish = () => ({
      sampleRate: 48_000,
      start: 0,
      inputLatency: 0,
      samples: new Int16Array(48_000).fill(4096),
      truncated: false,
    });
    const ctx = Tone.getContext() as unknown as { createBuffer: (c: number, len: number, sr: number) => unknown };
    const origCreateBuffer = ctx.createBuffer;
    ctx.createBuffer = (_c: number, len: number) => {
      const data = new Float32Array(len);
      return { getChannelData: () => data };
    };
    try {
      let onRecordedCalls = 0;
      const problems: string[] = [];
      const deck = new AudioDeck(host, { openInput: async () => mic.handle });
      deck.onRecorded = (_trackId, apply) => {
        onRecordedCalls++;
        apply();
      };
      deck.onProblem = (msg) => problems.push(msg);
      const track = deck.add("Voice");
      await deck.record(track.id, { countIn: 0 });
      // Stop recording: finish() clears this.pass synchronously and starts awaiting saveTake().
      deck.onStop();
      assert.equal(deck.state().recording, null, "this.pass must already be cleared before discardRecording()");

      // Sign-out / leave fires discardRecording() while this.pass is already null and saveTake() is in flight.
      deck.discardRecording();
      await new Promise((r) => setTimeout(r, 25));

      assert.equal(onRecordedCalls, 0, "in-flight settle() must not invoke onRecorded after discardRecording()");
      assert.equal(deck.tracks[0].clips.length, 0, "in-flight settle() must not mutate tracks after discardRecording()");
      assert.deepEqual(problems, [], "discardRecording() must not surface song-changed problem toasts");
    } finally {
      ctx.createBuffer = origCreateBuffer;
    }
  }
});

test("AudioDeck.purge() clears unsaved voice takes and handled pass IDs that load([]) preserves", async () => {
  const host = createFakeHost();
  const mic = createFakeInput();
  const samples = new Int16Array(4_800).fill(2048);
  mic.handle.finish = () => ({
    sampleRate: 48_000,
    start: 0,
    inputLatency: 0,
    samples,
    truncated: false,
  });

  const ctx = Tone.getContext() as unknown as { createBuffer: (c: number, len: number, sr: number) => unknown };
  const origCreateBuffer = ctx.createBuffer;
  const origIdb = (globalThis as { indexedDB?: unknown }).indexedDB;
  ctx.createBuffer = (_c: number, len: number) => {
    const data = new Float32Array(len);
    return { getChannelData: () => data, duration: len / 48_000, sampleRate: 48_000, length: len };
  };
  // Force saveTake() to fail so the recorded clip is kept in memory as an unsaved take.
  closeTakesDb();
  (globalThis as { indexedDB?: unknown }).indexedDB = {
    open: () => {
      const req: Record<string, unknown> = { error: new Error("quota exceeded") };
      setTimeout(() => (req.onerror as () => void)());
      return req;
    },
  };
  try {
    const deck = new AudioDeck(host, { openInput: async () => mic.handle });
    const track = deck.add("Voice");
    await deck.record(track.id, { countIn: 0 });
    deck.onStop();
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(deck.tracks[0].clips.length, 1, "clip should be placed in memory even when saveTake fails");
    const takeId = deck.tracks[0].clips[0].take;
    const priv = deck as unknown as {
      takes: Map<string, unknown>;
      unsaved: Set<string>;
      missing: Set<string>;
      handled: Set<string>;
    };
    priv.handled.add("pass-1");
    assert.equal(priv.takes.has(takeId), true);
    assert.equal(priv.unsaved.has(takeId), true);
    assert.equal(deck.handles("pass-1"), true);

    // Normal load([]) keeps unsaved takes for undo/redo.
    deck.load([]);
    assert.equal(priv.takes.has(takeId), true, "load([]) preserves unsaved takes for undo/redo");
    assert.equal(priv.unsaved.has(takeId), true);

    // purge() (called on irreversible studio sign-out/eviction) wipes all unsaved takes and pass IDs.
    deck.purge();
    assert.equal(priv.takes.size, 0, "purge() must clear takes map including unsaved takes");
    assert.equal(priv.unsaved.size, 0, "purge() must clear unsaved set");
    assert.equal(priv.missing.size, 0, "purge() must clear missing set");
    assert.equal(priv.handled.size, 0, "purge() must clear handled pass IDs");
    assert.equal(deck.handles("pass-1"), false);
  } finally {
    closeTakesDb();
    ctx.createBuffer = origCreateBuffer;
    (globalThis as { indexedDB?: unknown }).indexedDB = origIdb;
  }
});

test("AudioDeck.purge() forgets the active recording pass from keeper so recovery cannot resurrect it", async () => {
  const host = createFakeHost();
  const mic = createFakeInput();
  const written: string[] = [];
  const forgotten: string[] = [];
  const deck = new AudioDeck(host, { openInput: async () => mic.handle });
  deck.keeper = {
    project: () => ({ id: "proj-1", name: "Song" }),
    write: async (pass) => { written.push(pass.id); },
    forget: (id) => { forgotten.push(id); },
    interrupted: () => {},
  };
  const track = deck.add("Voice");
  await deck.record(track.id, { countIn: 0 });
  const activePassId = (deck as unknown as { pass: { id: string } | null }).pass?.id;
  assert.ok(activePassId, "recording should have an active pass");
  // Simulate persisted recovery chunks written before sign-out/eviction.
  deck.closing();
  assert.ok(written.includes(activePassId), "closing() should write active pass pieces to keeper");

  deck.purge();
  assert.equal(deck.state().recording, null, "purge() must end active recording");
  assert.deepEqual(forgotten, [activePassId], "purge() must forget the active recording pass from keeper");
});

test("AudioDeck.prepare() discards stale in-flight readTake() results after purge() and project-switch load()", async () => {
  const ctx = Tone.getContext() as unknown as { createBuffer: (c: number, len: number, sr: number) => unknown };
  const origCreateBuffer = ctx.createBuffer;
  const origIdb = (globalThis as { indexedDB?: unknown }).indexedDB;
  ctx.createBuffer = (_c: number, len: number, sr: number) => {
    const data = new Float32Array(len);
    return { getChannelData: () => data, duration: len / sr, sampleRate: sr, length: len };
  };

  let pendingGets: Array<{ id: string; resolve: (val: unknown) => void }> = [];
  closeTakesDb();
  (globalThis as { indexedDB?: unknown }).indexedDB = {
    open: () => {
      const transaction = () => ({
        objectStore: () => ({
          get: (id: string) => {
            const req: Record<string, unknown> = {};
            pendingGets.push({
              id,
              resolve: (val: unknown) => {
                req.result = val;
                (req.onsuccess as (() => void) | undefined)?.();
              },
            });
            return req;
          },
        }),
      });
      const request: Record<string, unknown> = { result: { transaction, close: () => {} } };
      queueMicrotask(() => (request.onsuccess as () => void)());
      return request;
    },
  };

  try {
    const clip1 = { id: "c1", take: "take-a1", start: 0, offset: 0, duration: 1 };
    const clip2 = { id: "c2", take: "take-a2", start: 1, offset: 0, duration: 1 };
    const songATracks = [{ id: "at1", name: "Voice A", volume: 0, pan: 0, muted: false, solo: false, clips: [clip1, clip2] }];

    // Case 1: purge() (sign-out/eviction) while readTake("take-a1") is in-flight.
    {
      pendingGets = [];
      const host = createFakeHost();
      const deck = new AudioDeck(host);
      deck.load(songATracks);
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(pendingGets.length, 1, "prepare() should be awaiting readTake('take-a1')");
      assert.equal(pendingGets[0].id, "take-a1");

      const changedBefore = host.changedCount;
      deck.purge();
      const changedAfterPurge = host.changedCount;
      assert.ok(changedAfterPurge > changedBefore);

      pendingGets[0].resolve({
        id: "take-a1",
        createdAt: Date.now(),
        sampleRate: 44_100,
        samples: new Int16Array(4_410).fill(4096),
      });
      await new Promise((r) => setTimeout(r, 15));

      assert.equal(deck.waveform(clip1, 4), null, "stale prepare() must not re-insert take-a1 after purge()");
      assert.equal(deck.isMissing(clip1), false, "stale prepare() must not populate missing with take-a1 after purge()");
      assert.equal(deck.isMissing(clip2), false, "stale prepare() must not iterate to take-a2 after purge()");
      assert.equal(pendingGets.length, 1, "stale prepare() must not issue readTake('take-a2') after purge()");
      assert.equal(host.changedCount, changedAfterPurge, "stale prepare() must not emit host.changed() after purge()");
    }

    // Case 2: load([]) (project switch / undo) while readTake("take-a1") is in-flight.
    {
      pendingGets = [];
      const host = createFakeHost();
      const deck = new AudioDeck(host);
      deck.load(songATracks);
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(pendingGets.length, 1);

      deck.load([]);
      const changedAfterSwitch = host.changedCount;

      pendingGets[0].resolve({
        id: "take-a1",
        createdAt: Date.now(),
        sampleRate: 44_100,
        samples: new Int16Array(4_410).fill(4096),
      });
      await new Promise((r) => setTimeout(r, 15));

      assert.equal(deck.waveform(clip1, 4), null, "stale prepare() must not re-insert Song A take after switching to Song B");
      assert.equal(deck.isMissing(clip2), false, "stale prepare() must not mark Song A takes missing on Song B");
      assert.equal(pendingGets.length, 1, "stale prepare() must stop before fetching Song A's second take");
      assert.equal(host.changedCount, changedAfterSwitch, "stale prepare() must not emit host.changed() after project switch");
    }
  } finally {
    closeTakesDb();
    ctx.createBuffer = origCreateBuffer;
    (globalThis as { indexedDB?: unknown }).indexedDB = origIdb;
  }
});

test("AudioDeck.settle() suppresses unsaved retention and error toasts when saveTake() rejects after purge()", async () => {
  const host = createFakeHost();
  const mic = createFakeInput();
  mic.handle.finish = () => ({
    sampleRate: 48_000,
    start: 0,
    inputLatency: 0,
    samples: new Int16Array(4_800).fill(4096),
    truncated: false,
  });
  const ctx = Tone.getContext() as unknown as { createBuffer: (c: number, len: number, sr: number) => unknown };
  const origCreateBuffer = ctx.createBuffer;
  const origIdb = (globalThis as { indexedDB?: unknown }).indexedDB;
  ctx.createBuffer = (_c: number, len: number, sr: number) => {
    const data = new Float32Array(len);
    return { getChannelData: () => data, duration: len / sr, sampleRate: sr, length: len };
  };

  let failPut!: () => void;
  closeTakesDb();
  (globalThis as { indexedDB?: unknown }).indexedDB = {
    open: () => {
      const transaction = () => {
        const tx: Record<string, unknown> = {
          error: new Error("aborted during sign-out"),
          objectStore: () => ({
            put: () => {
              failPut = () => (tx.onabort as (() => void) | undefined)?.();
            },
          }),
        };
        return tx;
      };
      const request: Record<string, unknown> = { result: { transaction, close: () => {} } };
      queueMicrotask(() => (request.onsuccess as () => void)());
      return request;
    },
  };

  try {
    const problems: string[] = [];
    const deck = new AudioDeck(host, { openInput: async () => mic.handle });
    deck.onProblem = (msg) => problems.push(msg);
    const track = deck.add("Voice");
    await deck.record(track.id, { countIn: 0 });
    deck.onStop();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(failPut, "saveTake() transaction should be pending");

    // Sign-out/eviction purges deck while saveTake() is in flight, then the IDB transaction aborts.
    deck.purge();
    failPut();
    await new Promise((r) => setTimeout(r, 15));

    const priv = deck as unknown as { takes: Map<string, unknown>; unsaved: Set<string>; handled: Set<string> };
    assert.equal(priv.takes.size, 0, "aborted saveTake after purge() must not leave take in memory");
    assert.equal(priv.unsaved.size, 0, "aborted saveTake after purge() must not repopulate unsaved set");
    assert.equal(priv.handled.size, 0, "aborted saveTake after purge() must clear handled pass ID");
    assert.deepEqual(problems, [], "aborted saveTake after purge() must not emit error toasts");
  } finally {
    closeTakesDb();
    ctx.createBuffer = origCreateBuffer;
    (globalThis as { indexedDB?: unknown }).indexedDB = origIdb;
  }
});

test("AudioDeck.render() rejects if load() or purge() mutates the deck while OfflineAudioContext.startRendering() is pending", async () => {
  const origOffline = (globalThis as { OfflineAudioContext?: unknown }).OfflineAudioContext;
  let resolveRender!: (buf: { getChannelData: (ch: number) => Float32Array }) => void;

  class FakeOfflineAudioContext {
    destination = {};
    createStereoPanner() {
      return { pan: { value: 0 }, connect() { return this; } };
    }
    createGain() {
      return {
        gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {} },
        connect() { return this; },
      };
    }
    createBufferSource() {
      return { buffer: null, connect() {}, start() {} };
    }
    startRendering() {
      return new Promise<{ getChannelData: (ch: number) => Float32Array }>((resolve) => {
        resolveRender = resolve;
      });
    }
  }
  (globalThis as { OfflineAudioContext?: unknown }).OfflineAudioContext = FakeOfflineAudioContext;

  try {
    for (const action of ["load", "purge"] as const) {
      const host = createFakeHost();
      const deck = new AudioDeck(host);
      const track = deck.add("Voice");

      const renderPromise = deck.render(track.id, 1, 48_000);
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(resolveRender, `OfflineAudioContext.startRendering() should be pending (${action})`);

      if (action === "load") deck.load([]);
      else deck.purge();

      resolveRender({ getChannelData: () => new Float32Array(48_000) });
      await assert.rejects(renderPromise, /The song changed during export\./);
    }
  } finally {
    (globalThis as { OfflineAudioContext?: unknown }).OfflineAudioContext = origOffline;
  }
});

test("AudioEngine.play() cancels when stop(), clear(), or importSong() runs while init() is pending", async () => {
  const { AudioEngine } = await import("./engine");

  for (const action of ["stop", "clear", "importSong"] as const) {
    const eng = Object.create(AudioEngine.prototype) as InstanceType<typeof AudioEngine>;
    const priv = eng as unknown as {
      started: boolean;
      isPlaying: boolean;
      playGeneration: number;
      tracks: Map<string, unknown>;
      loopRange: unknown;
      masterGain: number;
      master: unknown;
      mastering: unknown;
      masterFxConfig: unknown[];
      masterFxBudget: Record<string, number>;
      mods: { clear: () => void; macros: Map<string, number>; stop: () => void };
      deck: { purge: () => void; load: (raw: unknown) => void; onStop: () => void };
      init: (startAudio?: boolean) => Promise<void>;
      begin: (countInBars?: number) => void;
      emitChange: () => void;
    };
    let resolveInit!: () => void;
    let beginCalls = 0;
    priv.started = false;
    priv.isPlaying = false;
    priv.playGeneration = 0;
    priv.tracks = new Map();
    priv.loopRange = null;
    priv.masterGain = 0.5;
    priv.master = null;
    priv.mastering = null;
    priv.masterFxConfig = [];
    priv.masterFxBudget = { effects: 0, reverbs: 0, reverbSeconds: 0, worklets: 0 };
    priv.mods = { clear() {}, macros: new Map(), stop() {} };
    priv.deck = { purge() {}, load() {}, onStop() {} };
    priv.emitChange = () => {};
    priv.init = () => new Promise<void>((resolve) => { resolveInit = resolve; });
    priv.begin = () => {
      beginCalls++;
      priv.isPlaying = true;
    };

    const playPromise = eng.play(1);
    assert.ok(resolveInit, `play() should be awaiting init() (${action})`);

    if (action === "stop") {
      eng.stop();
      resolveInit();
    } else if (action === "clear") {
      // Simulate clear() invalidating playGeneration via stop() before init() resolves.
      eng.stop();
      priv.deck.purge();
      resolveInit();
    } else {
      // Simulate importSong() bumping playGeneration before awaiting init(false).
      priv.playGeneration++;
      resolveInit();
    }

    await playPromise;
    assert.equal(beginCalls, 0, `begin() must not execute after ${action}() cancels an in-flight play()`);
    assert.equal(priv.isPlaying, false, `isPlaying must remain false after ${action}() cancels play()`);
  }
});

test("AudioDeck.record() does not stop subsequent playback when a discarded pass settles late, and snapshotToken() advances on mutations", async () => {
  const host = createFakeHost();
  const mic = createFakeInput();
  let resolvePlay!: (musicStart: number) => void;
  let playing = false;
  let stopCalls = 0;
  host.playing = () => playing;
  host.stop = () => {
    stopCalls++;
    playing = false;
  };
  host.play = () => new Promise<number>((resolve) => {
    resolvePlay = (t) => {
      resolve(t);
    };
  });

  const deck = new AudioDeck(host, { openInput: async () => mic.handle });
  const t0 = deck.snapshotToken();
  const track = deck.add("Voice");

  const recPromise = deck.record(track.id, { countIn: 1 });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(resolvePlay, "record() should be awaiting host.play()");

  deck.discardRecording();
  const t1 = deck.snapshotToken();
  assert.notEqual(t1, t0, "discardRecording() must advance snapshotToken()");
  assert.equal(stopCalls, 1, "discardRecording() must stop playback once");

  // Simulate new playback starting after discardRecording() while the discarded pass's play() is still pending.
  playing = true;
  resolvePlay(1.25);
  await recPromise;
  assert.equal(playing, true, "stale discarded record() settlement must not stop subsequent playback");
  assert.equal(stopCalls, 1, "stale discarded record() settlement must not invoke host.stop() again");

  deck.load([]);
  const t2 = deck.snapshotToken();
  assert.notEqual(t2, t1, "load() must advance snapshotToken()");
  deck.purge();
  const t3 = deck.snapshotToken();
  assert.notEqual(t3, t2, "purge() must advance snapshotToken()");
});

test("transport.ts and Timeline.tsx cancel pending recording/monitor/voice-track starts on studio leave, clear, or unmount", () => {
  const transportSrc = readFileSync(join(process.cwd(), "src", "lib", "transport.ts"), "utf8");
  assert.match(transportSrc, /onStudioLeave\(\(\) => \{\s*sessionGen\+\+;\s*setStarting\(false\);/);
  assert.match(transportSrc, /onStudioClear\(\(\) => \{\s*sessionGen\+\+;/);
  assert.match(transportSrc, /if \(gen !== sessionGen \|\| !mayPersistLocal\(\) \|\| projectHistory\.busy\(\)\) return;/);
  assert.match(transportSrc, /if \(gen !== sessionGen \|\| !mayPersistLocal\(\)\) \{\s*engine\.deck\.discardRecording\(\);\s*return;\s*\}/);

  const timelineSrc = readFileSync(join(process.cwd(), "src", "components", "Timeline.tsx"), "utf8");
  assert.match(timelineSrc, /const stopLeave = onStudioLeave\(cancelPending\);/);
  assert.match(timelineSrc, /const stopClear = onStudioClear\(cancelPending\);/);
  assert.match(timelineSrc, /if \(disposed \|\| props\.simple \|\| seq !== monitorSeq \|\| !mayPersistLocal\(\)\) return;/);
  assert.match(timelineSrc, /if \(disposed \|\| props\.simple \|\| seq !== trackAddSeq \|\| projectHistory\.busy\(\) \|\| !mayPersistLocal\(\)\) return;/);
});
