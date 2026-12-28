import { test } from "node:test";
import assert from "node:assert/strict";
import { alignTake, beatsPerBar, lapBeats, layout, parseAudioTracks, placeClip, tempoOf, type AudioClip, type AudioTrack } from "../../shared/audio-track";
import { peaks } from "../engine/takes";
import { engine } from "../engine/engine";
import { hasExistingSongState } from "./bridge";
import { assemble } from "../engine/recorder";

const clip = (id: string, start: number, duration: number, offset = 0): AudioClip => ({ id, take: "t", start, offset, duration });
const track = (clips: AudioClip[]): AudioTrack => ({ id: "voice", name: "Voice", volume: 0, pan: 0, muted: false, solo: false, clips });

const at120 = tempoOf({ timeSignature: [4, 4], arrangement: [], sections: [], loopBeats: 0 }, 120);

test("sections sit end to end, including odd meters, and loops fill whole bars", () => {
  const sections = [{ id: "a", name: "A", bars: 4 }, { id: "b", name: "B", bars: 2, timeSignature: [7, 8] as [number, number] }];
  const song = layout({ timeSignature: [4, 4], arrangement: ["a", "b", "a"], sections, loopBeats: 0 });
  assert.deepEqual(song.sections.map((s) => [s.start, s.beats]), [[0, 16], [16, 7], [23, 16]]);
  assert.equal(song.length, 39);
  assert.equal(layout({ timeSignature: [3, 4], arrangement: [], sections: [], loopBeats: 13 }).length, 15);
});

test("a long verse repeats the beat a whole number of times", () => {
  assert.equal(lapBeats(16, [], at120), 16);
  assert.equal(lapBeats(16, [track([clip("a", 0, 8)])], at120), 16, "exactly one loop");
  assert.equal(lapBeats(16, [track([clip("a", 4, 20)])], at120), 48);
});

test("recording over a take keeps what the new one does not cover", () => {
  // At 120 BPM one second is two beats.
  const old = clip("old", 0, 10, 1);
  const [before, fresh, after] = placeClip([old], clip("new", 4, 3), at120);
  assert.deepEqual([before.start, before.duration, before.offset], [0, 2, 1]);
  assert.equal(fresh.id, "new");
  assert.deepEqual([after.start, after.offset, after.duration], [10, 6, 5]);
  assert.notEqual(after.id, before.id);
  const ids = placeClip([old, clip("old-2", 100, 1)], clip("new", 4, 3), at120).map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, "clip ids stay unique");
  assert.deepEqual(placeClip([old], clip("new", 0, 12), at120).map((c) => c.id), ["new"]);
  assert.deepEqual(placeClip([old], clip("new", 20, 1), at120).map((c) => c.id), ["old", "new"]);
});

test("speaker and microphone delay are removed from a take", () => {
  // Capture began one second before the music; a clap on beat zero lands 1.03 s into the take.
  const placed = alignTake({ captureStart: 5, musicStart: 6, outputLatency: 0.02, inputLatency: 0.01, startBeat: 0, length: 9.03, tempo: at120 })!;
  assert.ok(Math.abs(placed.offset - 1.03) < 1e-9);
  assert.ok(Math.abs(placed.duration - 8) < 1e-9);
  assert.equal(alignTake({ captureStart: 5, musicStart: 6, outputLatency: 0, inputLatency: 0, startBeat: 0, length: 0.5, tempo: at120 }), null, "stopped during the count-in");
  assert.deepEqual(alignTake({ captureStart: 6.5, musicStart: 6, outputLatency: 0, inputLatency: 0, startBeat: 4, length: 3, tempo: at120 }), { start: 5, offset: 0, duration: 3 }, "a late capture starts later in the song");
});

test("a damaged audio track does not stop a project opening", () => {
  assert.deepEqual(parseAudioTracks("x"), []);
  const [only, ...rest] = parseAudioTracks([null, { id: "__proto__" }, { id: "master" }, { id: "v", volume: 99, pan: "x", clips: [{ id: "c", take: "t", duration: 2, start: -5 }, { id: "d", take: "../x", duration: 1 }] }, { id: "v" }]);
  assert.equal(rest.length, 0);
  assert.deepEqual(only, { id: "v", name: "Voice", volume: 6, pan: 0, muted: false, solo: false, clips: [{ id: "c", take: "t", start: 0, offset: 0, duration: 2 }] });
});

test("a waveform shows where the sound is", () => {
  const samples = new Int16Array(1000);
  samples.fill(16384, 500, 1000);
  assert.deepEqual(peaks(samples, 0, 1000, 2), [0, 0.5]);
});

test("a microphone hiccup leaves silence instead of pulling the take early", () => {
  const block = (frame: number, left: number, right?: number) => ({ frame, channels: [new Float32Array(4).fill(left), ...(right === undefined ? [] : [new Float32Array(4).fill(right)])] });
  const take = assemble([block(100, 0.5), block(112, 1)]);
  assert.equal(take.length, 16);
  assert.deepEqual([take[3], take[4], take[11], take[12]], [16384, 0, 0, 32767]);
  assert.equal(assemble([block(0, 0, 0.5)])[0], 16384, "a wireless mic on the right side is kept");
  assert.equal(assemble([]).length, 0);
});

test("takes follow sections that change tempo", () => {
  // Four beats at 120 (2 s), then four at 60 (4 s), then the song repeats.
  const sections = [{ id: "a", name: "A", bars: 1 }, { id: "b", name: "B", bars: 1, bpm: 60 }];
  const tempo = tempoOf({ timeSignature: [4, 4], arrangement: ["a", "b"], sections, loopBeats: 0 }, 120);
  assert.equal(tempo.end(0, 3), 5, "two seconds at 120, one at 60");
  assert.equal(tempo.seconds(0, 5), 3);
  assert.equal(tempo.end(4, 4), 8);
  assert.equal(tempo.end(0, 7), 10, "into the second time around");
  assert.equal(tempo.seconds(4, 10), 5);
  const [before, , after] = placeClip([clip("old", 0, 6)], clip("new", 2, 2), tempo);
  assert.deepEqual([before.duration, after.start, after.offset, after.duration], [1, 5, 3, 3]);
  assert.equal(lapBeats(8, [track([clip("a", 0, 6.5)])], tempo), 16);
});

test("damaged entries do not hide the tracks after them", () => {
  assert.deepEqual(parseAudioTracks([...Array.from({ length: 20 }, () => null), { id: "voice" }]).map((item) => item.id), ["voice"]);
  assert.equal(parseAudioTracks(Array.from({ length: 30 }, (_, i) => ({ id: `v${i}` }))).length, 16);
});

test("a song that is only a recording is not treated as empty", () => {
  const before = engine.deck.tracks;
  try {
    engine.deck.tracks = parseAudioTracks([{ id: "voice" }]);
    assert.equal(hasExistingSongState(), true);
  } finally { engine.deck.tracks = before; }
});

test("audio track parsing caps clip start beats and deduplicates clip ids per track", () => {
  const [t] = parseAudioTracks([{
    id: "voice",
    clips: [
      { id: "c1", take: "t1", start: 999_999, duration: 4 },
      { id: "c1", take: "t2", start: 8, duration: 2 },
    ],
  }]);
  assert.equal(t.clips.length, 1, "duplicate clip ids must be dropped");
  assert.equal(t.clips[0].start, 16_384, "clip start beats must be capped");
});

test("layout, tempoOf, and lapBeats handle zero, negative, and non-finite inputs safely", () => {
  const badLayout = layout({
    timeSignature: [0, 0],
    arrangement: ["a"],
    sections: [{ id: "a", name: "A", bars: 0, timeSignature: [-4, 0] as [number, number] }],
    loopBeats: -10,
  });
  assert.ok(Number.isFinite(badLayout.length) && badLayout.length > 0);
  const badTempo = tempoOf({ timeSignature: [0, 0], arrangement: ["a"], sections: [{ id: "a", name: "A", bars: -1, bpm: 0 }], loopBeats: 0 }, Number.NaN);
  assert.ok(Number.isFinite(badTempo.end(0, 4)) && badTempo.end(0, 4) > 0);
  assert.ok(Number.isFinite(badTempo.seconds(0, 8)) && badTempo.seconds(0, 8) > 0);
  assert.ok(Number.isFinite(lapBeats(0, [track([clip("a", 0, 4)])], badTempo)));
  assert.ok(Number.isFinite(lapBeats(Number.NaN, [], badTempo)));

  // Fractional bars < 1 must not produce microscopic sub-beat section lengths.
  const fracLayout = layout({
    timeSignature: [4, 4],
    arrangement: ["tiny"],
    sections: [{ id: "tiny", name: "Tiny", bars: 1e-9 }],
    loopBeats: 0,
  });
  assert.equal(fracLayout.sections.length, 0);
  assert.equal(fracLayout.length, 16);

  // Tiny fractional denominators in timeSignature[1] must clamp to valid meter units (>= 1, power of 2).
  assert.equal(beatsPerBar([4, 1e-308]), 16);
  assert.equal(beatsPerBar([4, 0.001]), 16);
  assert.equal(beatsPerBar([999, 1e-308]), 128);
  assert.equal(beatsPerBar([0.001, 4]), 1);
  assert.equal(beatsPerBar([7, 8]), 3.5);
});

test("assemble bounds sample allocation and ignores empty or negative-offset blocks", () => {
  const block = (frame: number, sample: number) => ({ frame, channels: [new Float32Array(4).fill(sample)] });
  // Huge frame jump must be clipped to maxSamples rather than allocating gigabytes.
  const capped = assemble([block(0, 0.5), block(100_000_000, 1)], 1024);
  assert.equal(capped.length, 4);
  const clamped = assemble([block(0, 0.5), block(100, 0.25)], 64);
  assert.equal(clamped.length, 4);
  assert.equal(assemble([block(10, 0.5), block(2, 0.5)]).length, 4, "out-of-order negative-offset block is skipped");
  assert.equal(assemble([{ frame: 0, channels: [] }]).length, 0);
});
