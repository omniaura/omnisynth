import assert from "node:assert/strict";
import { test } from "node:test";
import type { SongFile } from "../engine/engine";
import { exportDurationBeats, withEnding } from "./export-song";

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
