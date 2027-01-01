import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AudioDeck } from "../engine/audio-deck";
import type { SongFile } from "../engine/engine";
import { buildExportParts, exportDurationBeats, validateExportLimits, withEnding } from "./export-song";

const song = (over: object = {}): SongFile => ({
  version: 3, timestamp: 0, bpm: 120, timeSignature: [4, 4], key: "C", scale: "major", customPatches: [], masterFx: [], modulations: [],
  arrangement: ["a", "b"],
  sections: [{ id: "a", name: "A", bars: 1, trackPatterns: { keys: [{ note: "C4", prob: 0.1, cond: "!1:2", ratchet: 3, velocity: 0.5 }] } }, { id: "b", name: "B", bars: 1, bpm: 60, timeSignature: [3, 4], trackPatterns: {} }],
  tracks: [
    { id: "keys", name: "Keys", instrument: "synth", pattern: { subdivision: "8n", notes: [{ rest: true }] } },
    { id: "kick", name: "Kick", instrument: "kick", pattern: { subdivision: "odd", notes: [{ hit: true }] } },
  ], ...over,
}) as unknown as SongFile;

test("the ending lands once on the first beat, at the tempo and meter the song ended in", () => {
  const { arrangement, sections } = withEnding(song(), 7);
  assert.deepEqual(arrangement, ["a", "b", "omnisynth-ending"]);
  const ending = sections.at(-1)!;
  assert.deepEqual([ending.bpm, ending.timeSignature, ending.bars], [60, [3, 4], 2]);
  assert.deepEqual(ending.trackPatterns.keys[0], { note: "C4", velocity: 0.5, duration: "1m" }, "chance and repeats cannot skip it");
  assert.equal(ending.trackPatterns.keys.length, 12);
  assert.equal(ending.trackPatterns.kick.length, 24, "an unknown grid counts as sixteenths, as in the engine");
  for (const steps of Object.values(ending.trackPatterns)) assert.ok(steps.slice(1).every((step) => step.rest));
});

test("a long recording repeats the song before the ending, and a bare loop has none", () => {
  assert.deepEqual(withEnding(song(), 14).arrangement, ["a", "b", "a", "b", "omnisynth-ending"]);
  const loop = song({ arrangement: [], sections: [] });
  assert.equal(withEnding(loop, 16), loop);
});

test("withEnding avoids section ID collisions and caps arrangement length at 256", () => {
  const collided = song({
    arrangement: ["omnisynth-ending"],
    sections: [{ id: "omnisynth-ending", name: "Existing", bars: 1, trackPatterns: { keys: [{ note: "C4" }] } }],
  });
  const res = withEnding(collided, 4);
  assert.equal(res.arrangement.length, 2);
  assert.equal(res.arrangement[0], "omnisynth-ending");
  assert.equal(res.arrangement[1], "omnisynth-ending-2");
  assert.equal(new Set(res.sections.map((s) => s.id)).size, 2, "ending section ID must not collide with existing sections");

  const huge = withEnding(song(), 999_999);
  assert.ok(huge.arrangement.length <= 256, `arrangement length ${huge.arrangement.length} must be <= 256`);
  assert.equal(huge.arrangement.at(-1), "omnisynth-ending");
  // Export duration matches capped arrangement when no longer audio track exists, and preserves audible audio extent when present.
  const cappedBeats = exportDurationBeats(song(), huge, 999_999);
  assert.ok(cappedBeats < 999_999 && cappedBeats > 0, `cappedBeats ${cappedBeats} should reflect capped arrangement`);
  const withVoice = song({ audioTracks: [{ id: "v", name: "Voice", volume: 0, pan: 0, muted: false, solo: false, clips: [{ id: "c1", take: "t1", start: 0, offset: 0, duration: 1500 }] }] });
  const voiceBeats = exportDurationBeats(withVoice, withEnding(withVoice, 999_999), 999_999);
  assert.ok(voiceBeats > cappedBeats, "audible recorded audio extent must be preserved");
});

test("renderer export pre-validates duration/voice limits, avoids 64x mix JSON duplication, and renders voices sequentially", async () => {
  // Duration & sample-rate & aggregate sample validation before OfflineAudioContext allocation.
  assert.doesNotThrow(() => validateExportLimits(60, 4, 48_000));
  assert.throws(() => validateExportLimits(901, 1, 48_000), /15 minutes/);
  assert.throws(() => validateExportLimits(0, 1, 48_000), /15 minutes/);
  assert.throws(() => validateExportLimits(Number.NaN, 1, 48_000), /15 minutes/);
  assert.throws(() => validateExportLimits(10, 1, 4000), /sample rate/);
  assert.throws(() => validateExportLimits(10, 17, 48_000), /Too many parts/);
  // 4 voices × 900s × 48kHz × 2ch = 345.6M samples > 256M cap.
  assert.throws(() => validateExportLimits(900, 4, 48_000), /export size limit/);

  // Mix export must not duplicate the full song JSON per track (at most 1 minimal placeholder entry).
  const manyTracks = Array.from({ length: 64 }, (_, i) => ({
    id: `t${i}`,
    name: `Track ${i}`,
    instrument: "synth",
    pattern: { subdivision: "16n", notes: [{ note: "C4" }] },
  }));
  const multi = song({ tracks: manyTracks });
  const allIds = manyTracks.map((t) => t.id);
  const mixParts = buildExportParts(multi, allIds, "mix");
  assert.equal(mixParts.length, 1);
  assert.equal(mixParts[0].song, '{"version":3,"tracks":[]}');
  assert.deepEqual(buildExportParts(multi, [], "mix"), []);

  const stemParts = buildExportParts(multi, ["t0", "t1"], "stems");
  assert.equal(stemParts.length, 2);
  assert.throws(() => buildExportParts(multi, Array.from({ length: 65 }, (_, i) => `t${i}`), "stems"), /Too many parts/);

  // AudioDeck.render rejects invalid/oversized seconds or sampleRate before touching OfflineAudioContext.
  const deckStub = Object.create(AudioDeck.prototype) as AudioDeck;
  await assert.rejects(() => deckStub.render("v1", 901, 48_000), /15 minutes/);
  await assert.rejects(() => deckStub.render("v1", Number.NaN, 48_000), /15 minutes/);
  await assert.rejects(() => deckStub.render("v1", 10, 500_000), /sample rate/);

  // prepareExport must render voices sequentially instead of Promise.all(voices.map(...)).
  const exportSrc = readFileSync(join(process.cwd(), "src", "lib", "export-song.ts"), "utf8");
  assert.equal(exportSrc.includes("Promise.all(voices.map"), false, "prepareExport must not concurrently render all voices with Promise.all");
  assert.match(exportSrc, /onProjectSwitch\(\(\) => \{ exportGen\+\+; \}\);/);
  assert.match(exportSrc, /onStudioLeave\(\(\) => \{ exportGen\+\+; \}\);/);
  assert.match(exportSrc, /onStudioClear\(\(\) => \{ exportGen\+\+; \}\);/);
  assert.match(exportSrc, /const deckToken = engine\.deck\.snapshotToken\(\);/);
  assert.match(exportSrc, /tempoOf\(songShape\(song\), song\.bpm\)\.seconds\(0, effectiveBeats\)/);
  assert.equal(exportSrc.includes("engine.deck.tempo().seconds("), false, "prepareExport must compute seconds from the snapshotted song, not live deck tempo");
  assert.match(exportSrc, /return \{ source: song, name: initialName,/);
});

test("withEnding bounds malformed timeSignature, extreme BPM, and prototype subdivision keys", () => {
  const crafted = song({
    bpm: 1e-308,
    timeSignature: [4, 1e-308] as [number, number],
    sections: [{ id: "a", name: "A", bars: 1, bpm: 1e-308, timeSignature: [32, 1e-308] as [number, number], trackPatterns: {} }],
    arrangement: ["a"],
    tracks: [
      { id: "keys", name: "Keys", instrument: "synth", pattern: { subdivision: "toString", notes: [{ note: "C4" }] } },
    ],
  });
  const res = withEnding(crafted, 8);
  const ending = res.sections.at(-1)!;
  assert.ok(Number.isFinite(ending.bpm!) && ending.bpm! >= 20 && ending.bpm! <= 300);
  assert.ok(ending.bars >= 1 && ending.bars <= 32);
  assert.deepEqual(ending.timeSignature, [32, 1]);
  assert.ok(ending.trackPatterns.keys.length >= 1 && ending.trackPatterns.keys.length <= 4096);
});
