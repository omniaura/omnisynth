import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as Tone from "tone";
import { PATCH_LIBRARY } from "../library/patches";
import { isAllowedSynthType } from "./engine";
import { DRUM_INSTRUMENTS } from "./presets";
import {
  claimRecordingVoiceSlot,
  fitting,
  getExportStudioBytes,
  getRecordingContextVoiceCount,
  getStudioBytes,
  isRecordedSound,
  loadPlayed,
  loadRecording,
  MAX_GLOBAL_LIVE_VOICES,
  MAX_GLOBAL_OFFLINE_VOICES,
  RecordingSynth,
  releaseRecordingVoiceSlot,
  StudioExportBudgetError,
  type RecordedSound,
} from "./recordings";
import kit from "./recordings/kit.json";
import { STUDIO_SOUNDS } from "./studio-sounds";

const folder = join(dirname(fileURLToPath(import.meta.url)), "recordings");

test("every recording listed ships, and nothing else does", () => {
  const listed = Object.values(kit).flatMap((takes) => takes.map((take) => take.file)).sort();
  assert.deepEqual(readdirSync(folder).filter((file) => file.endsWith(".flac")).sort(), listed);
  assert.ok(existsSync(join(folder, "SOURCES.md")));
});

test("how hard a note is played picks a different recording", () => {
  const files = (velocity: number) => fitting("snare", velocity).map((take) => take.file);
  assert.equal(files(0.2).length, 3);
  assert.equal(new Set([...files(0.2), ...files(0.5), ...files(1)]).size, 9);
  assert.deepEqual(files(-1), files(0));
  assert.deepEqual(files(5), files(1));
});

test("piano notes use the closest recorded pitch", () => {
  for (let midi = 28; midi <= 90; midi++) {
    const takes = fitting("piano", 0.7, midi);
    assert.equal(takes.length, 1);
    if (midi >= 35 && midi <= 83) assert.ok(Math.abs(takes[0].note! - midi) <= 2);
  }
});

test("instruments with loud and soft recordings answer velocity on every note, and stay near their recorded pitch", () => {
  for (const [sound, low, high] of [["grand", 30, 90], ["electric-bass", 28, 56], ["studio-808", 24, 49]] as const) {
    for (let midi = low; midi <= high; midi++) {
      const soft = fitting(sound, 0.2, midi), loud = fitting(sound, 1, midi);
      assert.notEqual(soft[0].file, loud[0].file, `${sound} ${midi}`);
      for (const take of [...soft, ...loud]) assert.ok(Math.abs(take.note! - midi) <= 4, `${sound} ${midi} plays ${take.note}`);
    }
  }
});

test("held recordings loop inside their own length", () => {
  for (const [sound, takes] of Object.entries(kit)) for (const take of takes as { loop?: number[] }[]) {
    if (take.loop) assert.ok(take.loop[0] > 0 && take.loop[1] - take.loop[0] > 0.2, sound);
  }
});

test("recorded instruments are built in, and a patch cannot ask for one", () => {
  const recorded = PATCH_LIBRARY.filter((patch) => patch.type === "Recording");
  assert.deepEqual(recorded.map((patch) => patch.options.sound).sort(), [...Object.keys(kit), ...Object.keys(STUDIO_SOUNDS)].sort());
  // A drum has no notes to choose; everything else does.
  for (const patch of recorded) assert.equal(DRUM_INSTRUMENTS.has(patch.id), fitting(patch.options.sound as RecordedSound, 0.8)[0].note === undefined, patch.id);
  assert.equal(isAllowedSynthType("Recording"), false);
  assert.equal(isRecordedSound("__proto__"), false);
});

test("fitting handles NaN velocity/midi and RecordingSynth bounds chords, playbackRate, and disposes shifted voices", () => {
  assert.ok(fitting("snare", Number.NaN).length > 0, "NaN velocity must fall back to default velocity");
  assert.ok(fitting("piano", Number.POSITIVE_INFINITY, Number.NaN).length > 0, "NaN midi must not produce empty takes");

  // Exercise RecordingSynth bounds and dispose cleanup with a lightweight stubbed Tone context.
  const prevContext = Tone.getContext();
  const createdSources: Array<{ stopped: boolean; playbackRate: { value: number }; startedAt: number | null; onended?: () => void }> = [];
  const createdGains: Array<{ disconnected: boolean }> = [];
  const fakeRawContext = {
    createBufferSource() {
      const src = {
        buffer: null as unknown,
        playbackRate: { value: 1 },
        stopped: false,
        startedAt: null as number | null,
        onended: undefined as (() => void) | undefined,
        connect() {},
        start(when?: number) { this.startedAt = when ?? 0; },
        stop() { this.stopped = true; },
      };
      createdSources.push(src);
      return src;
    },
    createGain() {
      const gain = {
        disconnected: false,
        gain: { setValueAtTime() {}, setTargetAtTime() {} },
        connect() {},
        disconnect() { this.disconnected = true; },
      };
      createdGains.push(gain);
      return gain;
    },
  };
  const fakeContext = {
    sampleRate: 48000,
    isOffline: false,
    rawContext: fakeRawContext,
    transport: { bpm: { value: 120 }, timeSignature: 4 },
    createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {}, dispose() {} }; },
  };
  Tone.setContext(fakeContext as unknown as Tone.BaseContext);
  try {
    // Construct a prototype-backed RecordingSynth instance so we can exercise triggerAttackRelease/dispose in Node/Bun without Web Audio globals.
    const synth = Object.create(RecordingSynth.prototype) as RecordingSynth;
    Object.assign(synth, {
      sound: "piano",
      voices: [],
      allVoices: new Set(),
      turn: 0,
      output: { dispose() {} },
      toSeconds: (v: unknown) => (typeof v === "number" ? v : Number.NaN),
    });
    // Should not throw on huge chord array, NaN time/duration, or invalid MIDI notes.
    synth.triggerAttackRelease(Array.from({ length: 100 }, () => "C4"), Number.NaN, -5, Number.NaN);
    synth.triggerAttackRelease(["C-99", "C999"], 99999, Number.NaN, 0.8);
    // Inject shifted/fading voices directly into allVoices and verify dispose() stops and disconnects every one.
    const s1 = fakeRawContext.createBufferSource();
    const g1 = fakeRawContext.createGain();
    const s2 = fakeRawContext.createBufferSource();
    const g2 = fakeRawContext.createGain();
    const allVoices = (synth as unknown as { allVoices: Set<{ source: unknown; gain: unknown }> }).allVoices;
    allVoices.add({ source: s1, gain: g1 });
    allVoices.add({ source: s2, gain: g2 });
    // Avoid super.dispose() touching Tone's real context graph on our lightweight prototype stub.
    const origSuperDispose = Tone.ToneAudioNode.prototype.dispose;
    Tone.ToneAudioNode.prototype.dispose = function () { return this; };
    try {
      synth.dispose();
    } finally {
      Tone.ToneAudioNode.prototype.dispose = origSuperDispose;
    }
    assert.equal(s1.stopped && s2.stopped, true, "dispose() must stop all live and shifted fading voices");
    assert.equal(g1.disconnected && g2.disconnected, true, "dispose() must disconnect all gains");
    assert.equal(allVoices.size, 0);
  } finally {
    Tone.setContext(prevContext);
  }
});

test("RecordingSynth enforces global per-context offline and live voice ceilings across instances", () => {
  // 1. Offline context ceiling is shared across all tracks/instances (not multiplied by 64 tracks).
  const offlineCtxA = {};
  const offlineCtxB = {};
  for (let i = 0; i < MAX_GLOBAL_OFFLINE_VOICES; i++) {
    claimRecordingVoiceSlot(offlineCtxA, true, () => {});
  }
  assert.equal(getRecordingContextVoiceCount(offlineCtxA), MAX_GLOBAL_OFFLINE_VOICES);
  assert.throws(
    () => claimRecordingVoiceSlot(offlineCtxA, true, () => {}),
    /too many recorded-instrument notes/,
  );
  // A distinct OfflineAudioContext has its own independent budget.
  assert.doesNotThrow(() => claimRecordingVoiceSlot(offlineCtxB, true, () => {}));
  assert.equal(getRecordingContextVoiceCount(offlineCtxB), 1);
  releaseRecordingVoiceSlot(offlineCtxB);
  assert.equal(getRecordingContextVoiceCount(offlineCtxB), 0);

  // 2. Live context voice-steals the oldest voice globally across instances at MAX_GLOBAL_LIVE_VOICES.
  const liveCtx = {};
  let stolen = 0;
  const active: Array<{ entry: { drop: () => void } | undefined; released: boolean }> = [];
  for (let i = 0; i < MAX_GLOBAL_LIVE_VOICES + 25; i++) {
    const rec = { entry: undefined as { drop: () => void } | undefined, released: false };
    rec.entry = claimRecordingVoiceSlot(liveCtx, false, () => {
      if (!rec.released) {
        rec.released = true;
        stolen++;
        releaseRecordingVoiceSlot(liveCtx, rec.entry);
      }
    });
    active.push(rec);
  }
  assert.equal(stolen, 25);
  assert.equal(getRecordingContextVoiceCount(liveCtx), MAX_GLOBAL_LIVE_VOICES);

  // Releasing all remaining entries cleanly drops the count back to 0 without underflow.
  for (const rec of active) {
    if (!rec.released) {
      rec.released = true;
      releaseRecordingVoiceSlot(liveCtx, rec.entry);
    }
  }
  assert.equal(getRecordingContextVoiceCount(liveCtx), 0);
});

test("an export makes only the studio notes a song plays, only as far as it plays them", async () => {
  const made: { numberOfChannels: number; length: number }[] = [];
  const prevContext = Tone.getContext();
  Tone.setContext({
    sampleRate: 48000,
    isOffline: true,
    transport: { bpm: { value: 120 }, timeSignature: 4 },
    createBuffer(numberOfChannels: number, length: number) {
      const data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
      made.push({ numberOfChannels, length });
      return { numberOfChannels, length, duration: length / 48000, getChannelData: (i: number) => data[i] };
    },
  } as unknown as Tone.BaseContext);
  try {
    await loadPlayed("studio-pad-warm", [{ note: "C4", velocity: 0.8, seconds: 0.2 }, { note: "C4", velocity: 0.8, seconds: 0.1 }]);
    assert.equal(made.length, 1, "one note at one strength is one take");
    const short = made[0].length;
    await loadPlayed("studio-pad-warm", [{ note: "C4", velocity: 0.8, seconds: 0.1 }]);
    assert.equal(made.length, 1, "a note that is long enough is not made again");
    await loadPlayed("studio-pad-warm", [{ note: "C4", velocity: 0.8, seconds: 20 }]);
    assert.ok(made[1].length > short, "a longer note is made again, up to the end of the part that repeats");
    await loadPlayed("studio-kick-punch", [{ note: "C2", velocity: 1, seconds: 0.1 }]);
    assert.equal(made.at(-1)!.numberOfChannels, 1, "a sound with no width takes one channel");
  } finally {
    Tone.setContext(prevContext);
  }
});

test("security: offline studio export cuts enforce per-context byte budget and tolerate invalid notes/sample rates", async () => {
  const prevContext = Tone.getContext();
  const fakeCtx = {
    sampleRate: 48_000,
    isOffline: true,
    transport: { bpm: { value: 120 }, timeSignature: 4 },
    createBuffer(numberOfChannels: number, length: number, rate: number) {
      const data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
      return { numberOfChannels, length, duration: length / rate, getChannelData: (i: number) => data[i] };
    },
  };
  Tone.setContext(fakeCtx as unknown as Tone.BaseContext);
  try {
    // Invalid notes/velocities are skipped without aborting valid notes in the same batch.
    await loadPlayed("studio-pad-warm", [
      { note: "NOT_A_NOTE", velocity: 0.8, seconds: 0.2 },
      { note: "C999", velocity: Number.NaN, seconds: -5 },
      { note: "C4", velocity: 0.8, seconds: 0.1 },
    ]);
    assert.ok(getExportStudioBytes(fakeCtx) > 0);

    // Exceeding the per-context offline studio byte budget throws StudioExportBudgetError.
    await assert.rejects(
      loadPlayed(
        "studio-pad-glass",
        [
          { note: "C3", velocity: 1, seconds: 20 },
          { note: "C5", velocity: 1, seconds: 20 },
        ],
        128 * 1024,
      ),
      (err) => err instanceof StudioExportBudgetError,
    );
  } finally {
    Tone.setContext(prevContext);
  }
});

test("security: live loadRecording enforces studio byte budget and aborts immediately when unheld", async () => {
  const prevContext = Tone.getContext();
  const fakeCtx = {
    sampleRate: 48_000,
    isOffline: false,
    transport: { bpm: { value: 120 }, timeSignature: 4 },
    createBuffer(numberOfChannels: number, length: number, rate: number) {
      const data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
      return { numberOfChannels, length, duration: length / rate, getChannelData: (i: number) => data[i] };
    },
  };
  Tone.setContext(fakeCtx as unknown as Tone.BaseContext);
  try {
    // Loading with requireHolder when nobody holds the sound aborts immediately without consuming memory.
    const before = getStudioBytes();
    await loadRecording("studio-bell-dark", { requireHolder: true, maxBytes: 1024 * 1024 });
    assert.equal(getStudioBytes(), before, "unheld studio sound must abort rendering immediately");

    // Incremental live budget prevents exceeding the specified ceiling even across multiple studio sounds,
    // including concurrent unheld renders where one sound evicts another mid-flight.
    const cap = 512 * 1024;
    await Promise.all([
      loadRecording("studio-kick-punch", { maxBytes: cap }),
      loadRecording("studio-pad-warm", { maxBytes: cap }),
      loadRecording("studio-bell-dark", { maxBytes: cap }),
    ]);
    assert.ok(getStudioBytes() <= cap, `live studio bytes (${getStudioBytes()}) must not exceed cap (${cap})`);

    // Non-abort render/buffer errors must propagate to callers instead of being swallowed by eviction abort.
    const failingCtx = {
      sampleRate: 44_100,
      isOffline: false,
      transport: { bpm: { value: 120 }, timeSignature: 4 },
      createBuffer() {
        throw new Error("simulated AudioBuffer allocation failure");
      },
    };
    Tone.setContext(failingCtx as unknown as Tone.BaseContext);
    await assert.rejects(
      loadRecording("studio-kick-punch", { maxBytes: cap }),
      /simulated AudioBuffer allocation failure/,
    );
  } finally {
    Tone.setContext(prevContext);
  }
});
