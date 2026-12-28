import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AudioDeck, type DeckHost } from "./audio-deck";
import type { Input } from "./recorder";

function createFakeHost(): DeckHost & { changedCount: number; stoppedCount: number } {
  const host = {
    changedCount: 0,
    stoppedCount: 0,
    shape: () => ({ timeSignature: [4, 4] as [number, number], arrangement: [], sections: [], loopBeats: 16 }),
    bpm: () => 120,
    output: () => ({}) as never,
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
