import { expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PATCH_LIBRARY } from "../library/patches";
import { DRUM_INSTRUMENTS } from "./presets";
import { isAllowedSynthType } from "./engine";
import { fitting, isRecordedSound } from "./recordings";
import kit from "./recordings/kit.json";

const folder = join(import.meta.dir, "recordings");

test("every recording listed ships, and nothing else does", () => {
  const listed = Object.values(kit).flatMap((takes) => takes.map((take) => take.file)).sort();
  expect(readdirSync(folder).filter((file) => file.endsWith(".flac")).sort()).toEqual(listed);
  expect(existsSync(join(folder, "SOURCES.md"))).toBe(true);
});

test("how hard a note is played picks a different recording", () => {
  const files = (velocity: number) => fitting("snare", velocity).map((take) => take.file);
  expect(files(0.2)).toHaveLength(3);
  expect(new Set([...files(0.2), ...files(0.5), ...files(1)]).size).toBe(9);
  expect(files(-1)).toEqual(files(0));
  expect(files(5)).toEqual(files(1));
});

test("piano notes use the closest recorded pitch", () => {
  for (let midi = 28; midi <= 90; midi++) {
    const takes = fitting("piano", 0.7, midi);
    expect(takes).toHaveLength(1);
    if (midi >= 35 && midi <= 83) expect(Math.abs(takes[0].note! - midi)).toBeLessThanOrEqual(2);
  }
});

test("recorded instruments are built in, and a patch cannot ask for one", () => {
  const recorded = PATCH_LIBRARY.filter((patch) => patch.type === "Recording");
  expect(recorded.map((patch) => patch.options.sound).sort()).toEqual(Object.keys(kit).sort());
  for (const patch of recorded) if (patch.id !== "real-piano") expect(DRUM_INSTRUMENTS.has(patch.id)).toBe(true);
  expect(isAllowedSynthType("Recording")).toBe(false);
  expect(isRecordedSound("__proto__")).toBe(false);
});
