import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PATCH_LIBRARY } from "../library/patches";
import { isAllowedSynthType } from "./engine";
import { DRUM_INSTRUMENTS } from "./presets";
import { fitting, isRecordedSound } from "./recordings";
import kit from "./recordings/kit.json";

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

test("recorded instruments are built in, and a patch cannot ask for one", () => {
  const recorded = PATCH_LIBRARY.filter((patch) => patch.type === "Recording");
  assert.deepEqual(recorded.map((patch) => patch.options.sound).sort(), Object.keys(kit).sort());
  for (const patch of recorded) if (patch.id !== "real-piano") assert.ok(DRUM_INSTRUMENTS.has(patch.id), patch.id);
  assert.equal(isAllowedSynthType("Recording"), false);
  assert.equal(isRecordedSound("__proto__"), false);
});
