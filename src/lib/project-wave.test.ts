import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const bun = (globalThis as unknown as {
  Bun: { plugin(options: { name: string; setup(build: { module(name: string, load: () => unknown): void }): void }): void };
}).Bun;
let userData = "/tmp";
bun.plugin({
  name: "electron-stub-project-wave",
  setup: (build) =>
    build.module("electron", () => ({
      loader: "object",
      exports: {
        app: { getVersion: () => "0", getPath: () => userData, getAppPath: () => process.cwd(), isPackaged: false },
        dialog: {},
        BrowserWindow: class {},
      },
    })),
});

const { assertExportBudget, assertNothingLost, checkMix, exportProjectWave, soundsMissing, fitAudioFrames, masterLatency, parseSongExport, stripProjectWaveLocalTracks } = await import("../../electron/project-wave");

const VALID_SONG = JSON.stringify({ version: 3, tracks: [] });
const VALID_MIDI = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 1, 0xe0]);

test("parseSongExport validates MIDI header for stems and rejects non-MIDI bytes", () => {
  const validStems = parseSongExport({
    kind: "stems",
    seconds: 4,
    name: "Song",
    song: VALID_SONG,
    parts: [],
    voices: [],
    midi: VALID_MIDI,
  });
  assert.equal(validStems.kind, "stems");

  const validMix = parseSongExport({
    kind: "mix",
    seconds: 4,
    name: "Song",
    song: VALID_SONG,
    parts: [],
    voices: [],
    midi: new Uint8Array(),
  });
  assert.equal(validMix.kind, "mix");

  assert.throws(
    () => parseSongExport({ kind: "stems", seconds: 4, name: "Song", song: VALID_SONG, parts: [], voices: [], midi: new Uint8Array() }),
    /MIDI file could not be read/,
  );
  assert.throws(
    () => parseSongExport({ kind: "stems", seconds: 4, name: "Song", song: VALID_SONG, parts: [], voices: [], midi: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]) }),
    /MIDI file could not be read/,
  );
  assert.throws(
    () => parseSongExport({ kind: "mix", seconds: 4, name: "Song", song: VALID_SONG, parts: [], voices: [], midi: new Uint8Array([1, 2, 3, 4]) }),
    /MIDI file could not be read/,
  );
});

test("parseSongExport enforces aggregate JSON and voice sample budgets across parts and voices", () => {
  // 5 parts × ~14 MiB JSON exceeds the 64 MiB aggregate budget even though each part is < 16 MiB.
  const bigSong = JSON.stringify({ version: 3, tracks: [], pad: "x".repeat(14 * 1024 * 1024) });
  assert.throws(
    () =>
      parseSongExport({
        kind: "stems",
        seconds: 4,
        name: "Big",
        song: VALID_SONG,
        parts: Array.from({ length: 5 }, (_, i) => ({ name: `P${i}`, song: bigSong })),
        voices: [],
        midi: VALID_MIDI,
      }),
    /Total export project payload is too large/,
  );

  // 8 voices × 20M stereo samples (= 320M samples total) exceeds the 256M sample cap even though each voice fits a 15-min song.
  const bigChannel = new Int16Array(20_000_000);
  assert.throws(
    () =>
      parseSongExport({
        kind: "mix",
        seconds: 900,
        name: "Voices",
        song: VALID_SONG,
        parts: [],
        voices: Array.from({ length: 8 }, (_, i) => ({ name: `V${i}`, left: bigChannel, right: bigChannel })),
        midi: new Uint8Array(),
      }),
    /Recorded voices exceed the export size limit/,
  );
});

test("masterLatency clamps unbounded masterFx chains and exportSong enforces private modes, baseDir, and post-render deadlines", () => {
  const hugeFx = Array.from({ length: 10_000 }, () => ({ type: "limiter" }));
  assert.ok(Math.abs(masterLatency({ masterFx: hugeFx }) - 0.006 * 33) < 1e-9);
  // A bypassed effect is not in the signal path, so it adds no delay.
  assert.equal(masterLatency({ masterFx: [{ type: "limiter", bypass: true }] }), 0.006);

  // Post-render deadline enforcement: assertExportBudget rejects expired deadlines and
  // fitAudioFrames aborts mid-buffer when the clock crosses the deadline.
  assert.equal(assertExportBudget(1_500, 1_000), 500);
  assert.throws(() => assertExportBudget(1_000, 1_000), /Export timed out/);
  assert.throws(() => assertExportBudget(1_000, 1_001), /Export timed out/);

  let ticks = 0;
  const fakeClock = () => (++ticks <= 2 ? 900 : 1_005);
  const longVoice = new Int16Array(300_000);
  assert.throws(
    () => fitAudioFrames([longVoice, longVoice], longVoice.length, 0.05, 1_000, fakeClock),
    /Export timed out/,
  );

  const src = readFileSync(join(process.cwd(), "electron", "project-wave.ts"), "utf8");
  assert.equal(src.includes("0o644"), false, "exportSong must not write world-readable 0644 files");
  assert.match(src, /prepareSafeOutputDir\(chosen,\s*"export folder"\)/);
  assert.match(src, /createUniqueAnchoredSubdir\(chosenAnchor,\s*`\$\{name\} stems`,\s*\{[\s\S]*?mode:\s*0o700/);
  assert.match(src, /writeOutputFileAtomic\(join\(folder,\s*`\$\{file\}\.\$\{extension\}`\),\s*bytes,\s*\{\s*mode:\s*0o600,\s*baseDir:\s*folder,\s*baseAnchor:\s*folderAnchor,?\s*\}\)/);
  assert.match(src, /normalizeForExport\(mix,\s*EXPORT_RATE,\s*-14,\s*-1\);\s*assertExportBudget\(deadline\);/);
  assert.match(src, /writeOutputFileAtomic\(join\(folder,\s*`\$\{file\}\.\$\{extension\}`\),\s*bytes,\s*\{\s*mode:\s*0o600,\s*baseDir:\s*folder,\s*baseAnchor:\s*folderAnchor,?\s*\}\);\s*assertExportBudget\(deadline\);/);
});

test("an export with missing notes stops and names the parts", () => {
  const song = { tracks: [{ id: "a", name: "Piano" }, { id: "b" }] };
  assert.doesNotThrow(() => assertNothingLost({}, song));
  assert.doesNotThrow(() => assertNothingLost({ cache: { failures: [] } }, song));
  assert.throws(() => assertNothingLost({ cache: { failures: ["https://example.test/kick.wav"] } }, song), /could not be loaded.*Nothing was saved/);
  assert.throws(() => assertNothingLost({ skippedVoices: 7, dropped: [{ sound: "a" }, { sound: "b" }] }, song), /7 notes would be missing \(Piano, b\)\. Nothing was saved/);
});

test("a mix with a silent sound is not judged", () => {
  assert.equal(soundsMissing({}), false);
  assert.equal(soundsMissing({ dropped: [], cache: { failures: [] } }), false);
  for (const report of [{ skippedVoices: 1 }, { dropped: [{ sound: "bd" }] }, { cache: { failures: ["x"] } }]) assert.equal(soundsMissing(report), true);
});

test("a mix check that cannot make its folder leaves the next one free to run", async () => {
  userData = join(process.cwd(), "package.json");
  try {
    const attempt = () => checkMix({} as never, { song: VALID_SONG, engine: "tone", seconds: 4 }).then(() => "", String);
    const first = await attempt();
    assert.notEqual(first, "");
    assert.doesNotMatch(first, /Another export/);
    assert.equal(await attempt(), first);
  } finally { userData = "/tmp"; }
});

test("parseSongExport, checkMix, and exportProjectWave reject projects exceeding 64 tracks", async () => {
  const tooManyTracks = JSON.stringify({
    version: 3,
    tracks: Array.from({ length: 65 }, (_, i) => ({ id: `t${i}` })),
  });
  assert.throws(
    () =>
      parseSongExport({
        kind: "mix",
        seconds: 4,
        name: "Huge",
        song: tooManyTracks,
        parts: [],
        voices: [],
        midi: new Uint8Array(),
      }),
    /at most 64 tracks/,
  );
  await assert.rejects(
    () => checkMix({} as never, { song: tooManyTracks, engine: "tone", seconds: 4 }),
    /at most 64 tracks/,
  );
  await assert.rejects(
    () => exportProjectWave({} as never, tooManyTracks, 4),
    /at most 64 tracks/,
  );
});

test("stripProjectWaveLocalTracks removes local audioTracks metadata and IndexedDB take IDs", () => {
  const raw = JSON.stringify({
    version: 3,
    name: "Demo",
    tracks: [],
    audioTracks: [
      { id: "v1", name: "Private Voice Memo", clips: [{ id: "c1", take: "take-secret-123", start: 0, length: 4 }] },
    ],
  });
  const stripped = JSON.parse(stripProjectWaveLocalTracks(raw)) as Record<string, unknown>;
  assert.equal(Object.hasOwn(stripped, "audioTracks"), false);
  assert.equal(stripped.name, "Demo");

  const withoutAudio = JSON.stringify({ version: 3, name: "Clean", tracks: [] });
  assert.equal(stripProjectWaveLocalTracks(withoutAudio), withoutAudio);
});
