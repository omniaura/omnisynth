import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const bun = (globalThis as unknown as {
  Bun: { plugin(options: { name: string; setup(build: { module(name: string, load: () => unknown): void }): void }): void };
}).Bun;
bun.plugin({
  name: "electron-stub-project-wave",
  setup: (build) =>
    build.module("electron", () => ({
      loader: "object",
      exports: {
        app: { getVersion: () => "0", getPath: () => "/tmp", getAppPath: () => process.cwd(), isPackaged: false },
        dialog: {},
        BrowserWindow: class {},
      },
    })),
});

const { masterLatency, parseSongExport } = await import("../../electron/project-wave");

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

test("masterLatency clamps unbounded masterFx chains and exportSong enforces private modes and baseDir", () => {
  const hugeFx = Array.from({ length: 10_000 }, () => ({ type: "limiter" }));
  assert.ok(Math.abs(masterLatency({ masterFx: hugeFx }) - 0.006 * 33) < 1e-9);
  const src = readFileSync(join(process.cwd(), "electron", "project-wave.ts"), "utf8");
  assert.equal(src.includes("0o644"), false, "exportSong must not write world-readable 0644 files");
  assert.match(src, /mkdir\(folder,\s*\{\s*mode:\s*0o700\s*\}\)/);
  assert.match(src, /writeOutputFileAtomic\(join\(folder,\s*`\$\{file\}\.\$\{extension\}`\),\s*bytes,\s*\{\s*mode:\s*0o600,\s*baseDir:\s*folder\s*\}\)/);
});
