import { test } from "node:test";
import assert from "node:assert/strict";
import { projectLoop, loopSong, LOOP, loopSchema, privateProjectData } from "../../shared/loops";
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

test("private project saves match local JSON when optional tempo is absent", () => {
  const project = {
    ...loopSong(loop, "新しい歌"),
    strudel: { code: 's("sbd*4")', tempo: undefined },
    visuals: "osc().out()",
  };
  const saved = privateProjectData(project);
  assert.deepEqual(saved, JSON.parse(JSON.stringify(project)));
  assert.equal(Object.hasOwn(saved.strudel, "tempo"), false);
  assert.equal(Object.hasOwn(project.strudel, "tempo"), true);
  assert.equal(privateProjectData({ version: 3, strudel: { tempo: 112 } }).strudel.tempo, 112);
  assert.throws(() => privateProjectData({ version: 2 }), /Unsupported/);
  assert.throws(() => privateProjectData({ version: 3, code: "歌".repeat(350000) }), /1 MB/);
});

test("privateProjectData rejects DAG amplification, cycles, arrays, non-own version, and toJSON traps before JSON.stringify", () => {
  // Exponential binary DAG: ~1 KB in memory, >2 GiB serialized; must fail fast before JSON.stringify.
  let dag: Record<string, unknown> = { s: "A".repeat(64) };
  for (let i = 0; i < 25; i++) dag = { l: dag, r: dag };
  dag.version = 3;
  const t0 = Date.now();
  assert.throws(() => privateProjectData(dag), /1 MB/);
  assert.ok(Date.now() - t0 < 1000, "DAG amplification must be rejected rapidly before stringify");

  // Control characters amplify 6x in JSON ("\u0000")
  assert.throws(() => privateProjectData({ version: 3, pad: "\x00".repeat(200_000) }), /1 MB/);

  // TypedArrays and non-plain objects must be rejected immediately without Object.entries() heap amplification
  const tTyped = Date.now();
  assert.throws(() => privateProjectData({ version: 3, buf: new Uint8Array(2_000_000) }), /Unsupported/);
  assert.ok(Date.now() - tTyped < 100, "TypedArray must fail fast without enumerating elements");
  assert.throws(() => privateProjectData({ version: 3, map: new Map([["a", 1]]) }), /Unsupported/);

  // Circular reference
  const cyclic: Record<string, unknown> = { version: 3 };
  cyclic.self = cyclic;
  assert.throws(() => privateProjectData(cyclic), /Unsupported/);

  // Array with mutated version property & inherited version prototype
  const arr = Object.assign([], { version: 3 });
  assert.throws(() => privateProjectData(arr), /Unsupported/);
  const inherited = Object.create({ version: 3 });
  assert.throws(() => privateProjectData(inherited), /Unsupported/);

  // Custom toJSON trap
  assert.throws(
    () => privateProjectData({ version: 3, evil: { toJSON: () => "X".repeat(2_000_000) } }),
    /Unsupported/,
  );

  // projectLoop tolerates non-string track.instrument gracefully
  const song = loopSong(loop, "Safe");
  (song.tracks[0] as unknown as { instrument: unknown }).instrument = 12345;
  assert.doesNotThrow(() => projectLoop(song));

  // privateProjectData strips local-only audioTracks (voice track names / IndexedDB take UUIDs)
  const withVoice = {
    ...loopSong(loop, "With Voice"),
    audioTracks: [{ id: "t1", name: "Secret Vocal", clips: [{ id: "c1", takeId: "take-uuid-123" }] }],
  };
  const sanitized = privateProjectData(withVoice) as Record<string, unknown>;
  assert.equal(Object.hasOwn(sanitized, "audioTracks"), false);
  assert.equal(Object.hasOwn(withVoice, "audioTracks"), true, "input object must not be mutated");
});
