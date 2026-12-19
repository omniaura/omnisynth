import { test } from "node:test";
import assert from "node:assert/strict";
import { projectLoop, loopSong, LOOP, loopSchema } from "../../shared/loops";
const loop = {
  format: LOOP,
  version: 1,
  bpm: 128,
  bank: "glasshouse-v1",
  rows: { lead: "0100100110100101", bass: "1000010010100101", hat: "1011101010111010", kick: "1000001010000100" },
};
test("the desktop kit round trips the shared web rhythm without project data", () => {
  const song = loopSong(loop, "Local title");
  song.visuals = "private code";
  assert.deepEqual(projectLoop(song), loop);
  song.tracks[0].muted = true;
  assert.equal(projectLoop(song).rows.lead, "0".repeat(16));
  song.tracks[1].solo = true;
  assert.equal(projectLoop(song).rows.kick, "0".repeat(16));
});
test("web imports cannot include executable or additional properties", () => {
  for (const extra of [
    { code: "no" },
    { bpm: 161 },
    { version: 2 },
    { rows: { ...loop.rows, kick: "2".repeat(16) } },
  ]) {
    assert.equal(loopSchema.safeParse({ ...loop, ...extra }).success, false);
  }
});
test("web exports reject a conditional or uncertain rhythm", () => {
  const song = loopSong(loop, "Conditions");
  for (const modifier of [{ prob: 0 }, { prob: 0.5 }, { cond: "1:2" }]) {
    song.tracks[0].pattern.notes[1] = { note: "F4", ...modifier };
    assert.throws(() => projectLoop(song), /conditional or probabilistic/);
  }
  song.tracks[0].pattern.notes[1] = { note: "F4", prob: 1 };
  assert.deepEqual(projectLoop(song), loop);
});
