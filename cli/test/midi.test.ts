import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { drumNote, durationBeats, pitch, songToMidi, type MidiSong } from "../../shared/midi.ts";

/** A small independent reader, so the writer is checked against the file format rather than itself. */
function read(file: Uint8Array) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const tag = (at: number) => String.fromCharCode(...file.subarray(at, at + 4));
  assert.equal(tag(0), "MThd");
  const count = view.getUint16(10), ppq = view.getUint16(12);
  const tracks = [];
  let at = 14;
  for (let t = 0; t < count; t++) {
    assert.equal(tag(at), "MTrk");
    const end = at + 8 + view.getUint32(at + 4);
    at += 8;
    const vary = () => { let value = 0, byte; do { byte = file[at++]; value = (value << 7) | (byte & 127); } while (byte & 128); return value; };
    let now = 0;
    const events: Array<{ at: number; kind: string; data: number[] }> = [];
    while (at < end) {
      now += vary();
      const status = file[at++];
      if (status === 0xff) { const type = file[at++], size = vary(); events.push({ at: now / ppq, kind: `meta${type}`, data: [...file.subarray(at, at + size)] }); at += size; }
      else { events.push({ at: now / ppq, kind: (status & 0xf0) === 0x90 ? "on" : "off", data: [status & 15, file[at++], file[at++]] }); }
    }
    assert.equal(at, end, "track length is exact");
    assert.equal(events.at(-1)!.kind, "meta47");
    tracks.push(events);
  }
  assert.equal(at, file.length);
  return tracks;
}

const hit = (velocity = 0.8) => ({ hit: true, velocity }), rest = { rest: true };
const song = (over: Partial<MidiSong> = {}): MidiSong => ({
  name: "Test", bpm: 120, timeSignature: [4, 4], arrangement: [], sections: [],
  tracks: [
    { id: "kick", name: "Kick", instrument: "kick-909", pattern: { subdivision: "4n", notes: [hit(1), hit(), hit(), hit()] } },
    { id: "keys", name: "Keys", instrument: "keys-rhodes", pattern: { subdivision: "4n", notes: [{ note: ["C4", "E4"], duration: "2n" }, rest, rest, rest] } },
  ], ...over,
});

test("notes, names, tempo and drums land where a DAW expects them", () => {
  const [conductor, kick, keys] = read(songToMidi(song()));
  assert.deepEqual(conductor.find((e) => e.kind === "meta81")!.data, [0x07, 0xa1, 0x20], "500000 microseconds per beat");
  assert.deepEqual(conductor.find((e) => e.kind === "meta88")!.data.slice(0, 2), [4, 2]);
  assert.equal(String.fromCharCode(...kick[0].data), "Kick");
  const hits = kick.filter((e) => e.kind === "on");
  assert.deepEqual(hits.slice(0, 5).map((e) => e.at), [0, 1, 2, 3, 4]);
  assert.deepEqual(hits[0].data, [9, 36, 127]);
  const chord = keys.filter((e) => e.data[1] === 60 && e.at < 4);
  assert.deepEqual(chord.map((e) => [e.kind, e.at]), [["on", 0], ["off", 2]]);
  assert.equal(keys.find((e) => e.kind === "on")!.data[0], 0);
});

test("sections change tempo, meter, patterns and leave breaks empty", () => {
  const [conductor, kick] = read(songToMidi(song({
    arrangement: ["a", "b"],
    sections: [
      { id: "a", name: "Verse", bars: 1, trackPatterns: {} },
      { id: "b", name: "Break", bars: 2, timeSignature: [3, 4], bpm: 60, trackPatterns: { kick: [rest], keys: [rest] } },
    ],
  })));
  assert.deepEqual(conductor.filter((e) => e.kind === "meta6").map((e) => [String.fromCharCode(...e.data), e.at]), [["Verse", 0], ["Break", 4]]);
  assert.deepEqual(conductor.filter((e) => e.kind === "meta81").map((e) => e.at), [0, 4]);
  assert.equal(kick.filter((e) => e.kind === "on").length, 4);
  assert.equal(kick.at(-1)!.at, 10, "every track ends with the song");
});

test("a long recording repeats the beat underneath it", () => {
  const take = { id: "voice", clips: [{ id: "c", take: "t", start: 0, offset: 0, duration: 10 }] };
  const base = read(songToMidi(song()))[1].filter((e) => e.kind === "on").length;
  assert.equal(read(songToMidi(song({ audioTracks: [take] })))[1].filter((e) => e.kind === "on").length, base * 2);
});

test("rolls, chance, repeats and swing are written as played", () => {
  const notes = [{ hit: true, ratchet: 2 }, { hit: true, prob: 0.2 }, { hit: true, cond: "2:2" }, { hit: true, nudge: 50 }];
  const [, kick] = read(songToMidi(song({ tracks: [{ id: "k", name: "Kick", instrument: "kick", pattern: { subdivision: "4n", notes } }] })));
  assert.deepEqual(kick.filter((e) => e.kind === "on" && e.at < 8).map((e) => Math.round(e.at * 100) / 100), [0, 0.5, 3.1, 4, 4.5, 6, 7.1]);
});

test("note names, lengths and drum choices", () => {
  assert.deepEqual(["C4", "A4", "Bb3", "F#-1", "H4", "C12"].map(pitch), [60, 69, 58, 6, null, null]);
  assert.deepEqual(["8n", "8n.", "8t", "2m", "0.5", "junk", undefined].map((value) => durationBeats(value, 9, 4, 120)), [0.5, 0.75, 1 / 3, 8, 1, 9, 9]);
  assert.deepEqual([drumNote("snare-909", "x"), drumNote("custom", "Dusty Hats"), drumNote("hat-open-909", "Hats"), drumNote("?", "?")], [38, 42, 46, 37]);
});

test("the midi command reads projects with custom sounds, and older ones that list built-in sounds as custom", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-midi-"));
  try {
    const input = join(dir, "old.omnisynth.json"), output = join(dir, "old.mid");
    const { tracks, ...rest } = song();
    writeFileSync(input, JSON.stringify({
      version: 3, ...rest, tracks: [...tracks, { ...tracks[0], id: "mine", instrument: "my-sound" }],
      customPatches: [{ id: "kick-909", type: "MembraneSynth", options: {} }, { id: "my-sound", type: "Synth", options: {} }],
    }));
    const run = spawnSync(process.execPath, ["cli/omnisynth.mjs", "midi", input, "--out", output], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(read(readFileSync(output)).length, 4);
    // Built-in preset FX budgets (e.g. >16 reverb-bearing presets) must not reject structurally valid MIDI export.
    const manyReverbTracks = Array.from({ length: 18 }, (_, i) => ({
      id: `piano-${i}`,
      name: `Piano ${i}`,
      instrument: "keys-m1-piano",
      pattern: { subdivision: "4n", notes: [{ note: "C4" }] },
    }));
    writeFileSync(input, JSON.stringify({ version: 3, ...rest, tracks: manyReverbTracks }));
    const reverbRun = spawnSync(process.execPath, ["cli/omnisynth.mjs", "midi", input, "--out", output], { encoding: "utf8" });
    assert.equal(reverbRun.status, 0, reverbRun.stderr);
    assert.equal(read(readFileSync(output)).length, 19);
    // A song without tracks is refused with a reason, not a crash.
    for (const [bad, reason] of [
      [{}, /no tracks array/],
      [{ tracks: [] }, /tracks must be a non-empty array/],
      [{ tracks, bpm: 0 }, /bpm must be/],
      [{ tracks: [{ ...tracks[0], id: "__proto__" }] }, /id is required/],
    ] as const) {
      writeFileSync(input, JSON.stringify({ version: 3, ...rest, ...bad, arrangement: ["a"], sections: [{ id: "a", name: "A", bars: 1, trackPatterns: {} }] }));
      const broken = spawnSync(process.execPath, ["cli/omnisynth.mjs", "midi", input, "--out", output], { encoding: "utf8" });
      assert.equal(broken.status, 1);
      assert.match(broken.stderr, reason);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("songToMidi bounds examined steps/chord notes, guards prototype lookups, and sanitizes invalid numeric fields", () => {
  // 1. CPU DoS regression: huge invalid chord arrays must hit the examined-step budget immediately instead of burning CPU.
  const badChord = Array.from({ length: 5000 }, () => "INVALID");
  const dosSong = song({
    arrangement: ["a"],
    sections: [{ id: "a", name: "A", bars: 256, trackPatterns: {} }],
    tracks: Array.from({ length: 8 }, (_, idx) => ({
      id: `t${idx}`,
      name: `T${idx}`,
      instrument: "keys-rhodes",
      pattern: { subdivision: "32n", notes: [{ note: badChord }] },
    })),
  });
  const started = Date.now();
  assert.throws(() => songToMidi(dosSong), /too complex to export as MIDI/);
  assert.ok(Date.now() - started < 1000, "CPU budget must reject oversized invalid note patterns quickly");

  // 2. Prototype-chain track IDs, subdivisions, missing trackPatterns, and NaN/zero numeric values must not crash or corrupt MIDI.
  const hostile = {
    name: 123 as unknown as string,
    bpm: 0,
    timeSignature: [0, 0] as [number, number],
    arrangement: ["s1"],
    sections: [{ id: "s1", name: "S1", bars: 1, bpm: Number.NaN, timeSignature: [0, 0] as [number, number] }] as unknown as MidiSong["sections"],
    tracks: [
      {
        id: "toString",
        name: null as unknown as string,
        instrument: undefined as unknown as string,
        pattern: {
          subdivision: "toString",
          notes: [
            { note: "C4", nudge: Number.NaN, ratchet: Number.POSITIVE_INFINITY, velocity: Number.NaN, cond: "1:0" },
            { note: [123 as unknown as string, "E4"], duration: "0n" },
          ],
        },
      },
    ],
  };
  const midi = songToMidi(hostile);
  const parsed = read(midi);
  assert.equal(parsed.length, 2);

  // 3. Oversized track count is rejected cleanly.
  assert.throws(
    () => songToMidi(song({ tracks: Array.from({ length: 129 }, (_, i) => ({ id: `t${i}`, name: `T${i}`, instrument: "kick-909", pattern: { subdivision: "4n", notes: [hit()] } })) })),
    /too many tracks/,
  );

  // 4. Fractional section bars (< 1) with an audioTrack clip must not hang the conductor lap loop.
  const startedFrac = Date.now();
  const fracMidi = songToMidi(song({
    arrangement: ["tiny"],
    sections: [{ id: "tiny", name: "Tiny", bars: 1e-9, trackPatterns: {} }],
    audioTracks: [{ id: "voice", clips: [{ id: "c1", take: "t1", start: 0, offset: 0, duration: 2 }] }],
  }));
  assert.ok(read(fracMidi).length >= 2);
  assert.ok(Date.now() - startedFrac < 1000, "fractional bars must not cause unbounded conductor loop");

  // 5. Valid short arrangement (< 0.25 beats, e.g., 1 bar of 1/32 = 0.125 beats) still repeats across an audio clip.
  const shortMeterMidi = songToMidi(song({
    timeSignature: [1, 32],
    arrangement: ["pulse"],
    sections: [{ id: "pulse", name: "Pulse", bars: 1, timeSignature: [1, 32], trackPatterns: {} }],
    tracks: [{ id: "kick", name: "Kick", instrument: "kick-909", pattern: { subdivision: "32n", notes: [hit()] } }],
    audioTracks: [{ id: "voice", clips: [{ id: "c1", take: "t1", start: 0, offset: 0, duration: 0.5 }] }],
  }));
  const [, shortKick] = read(shortMeterMidi);
  assert.ok(shortKick.filter((e) => e.kind === "on").length >= 4, "short valid 1/32 arrangement must repeat across audio clip");

  // 6. Algorithmic DoS regression: repeating a section with large trackPatterns must pre-sanitize once
  //    (not re-run safeNotes per span/lap) and empty/non-object patterns must still consume examined-step budget.
  const largeValidNotes = Array.from({ length: 32_768 }, (_, i) => (i === 0 ? hit() : { rest: true }));
  const repeatedLargeSong = song({
    timeSignature: [1, 32],
    arrangement: Array.from({ length: 512 }, () => "s0"),
    sections: [{
      id: "s0",
      name: "S0",
      bars: 1,
      timeSignature: [1, 32],
      trackPatterns: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`t${i}`, largeValidNotes])),
    }],
    tracks: Array.from({ length: 16 }, (_, i) => ({
      id: `t${i}`,
      name: `T${i}`,
      instrument: "kick-909",
      pattern: { subdivision: "4n", notes: [hit()] },
    })),
  });
  const tLargeStart = Date.now();
  const largeMidi = songToMidi(repeatedLargeSong);
  assert.equal(read(largeMidi).length, 17);
  assert.ok(Date.now() - tLargeStart < 1500, "pre-sanitized repeated large sections must export quickly without O(spans*steps) scans");

  // Non-object steps that filter down to empty arrays must still charge the examined budget across laps/spans.
  const nonObjNotes = Array.from({ length: 8_192 }, () => 0 as unknown as { hit: boolean });
  const emptySpinSong = song({
    timeSignature: [1, 32],
    arrangement: Array.from({ length: 64 }, () => "s0"),
    sections: [{
      id: "s0",
      name: "S0",
      bars: 1,
      timeSignature: [1, 32],
      trackPatterns: Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`t${i}`, nonObjNotes])),
    }],
    tracks: Array.from({ length: 64 }, (_, i) => ({
      id: `t${i}`,
      name: `T${i}`,
      instrument: "kick-909",
      pattern: { subdivision: "4n", notes: [] },
    })),
    audioTracks: [{ id: "voice", clips: [{ id: "c1", take: "t1", start: 0, offset: 0, duration: 900 }] }],
  });
  const tSpinStart = Date.now();
  assert.throws(() => songToMidi(emptySpinSong), /too complex to export as MIDI/);
  assert.ok(Date.now() - tSpinStart < 1500, "empty filtered patterns must hit examined-step budget immediately");

  // Oversized single track pattern (> 32,768 steps) must be rejected cleanly.
  assert.throws(
    () => songToMidi(song({
      tracks: [{ id: "big", name: "Big", instrument: "kick-909", pattern: { subdivision: "4n", notes: Array.from({ length: 32_769 }, () => ({ rest: true })) } }],
    })),
    /too complex to export as MIDI/,
  );
});
