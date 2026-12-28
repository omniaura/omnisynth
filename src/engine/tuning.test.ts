import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import * as Tone from "tone";
import { SCALES, defaultTuning, inspectTuning, parseTuning, pitchResolver, pitchTable, retuneSong, strudelTuning, type Tuning } from "../../shared/tuning";
import { executeTool, toolDefinitions } from "../agent/tools";
import { usePattern } from "../library";
import { PATTERN_LIBRARY } from "../library/patterns";
import { AudioEngine, engine, type SongFile } from "./engine";
import { Mutators, scaleNotes } from "./patterns";
import { SCALE_INTERVALS, SCALE_NAMES } from "./presets";

const near = (actual: number | undefined, expected: number, message?: string) => assert.ok(Math.abs((actual ?? NaN) - expected) < 1e-6, `${message ?? ""} ${actual} vs ${expected}`);
const hz = (key: string, scale: string, note: string, tuning: unknown = undefined) => pitchResolver(key, scale, parseTuning(tuning)).hz(note);
const D4 = 440 * 2 ** (-7 / 12);
const ctx = { setVisuals() {}, getVisuals: () => "", setView() {}, saveSong: () => "", listSongs: () => [], loadSong: async () => "" };
const song = (over: object = {}): SongFile => ({
  version: 3, timestamp: 0, bpm: 120, timeSignature: [4, 4], key: "D", scale: "minor", sections: [], arrangement: [], customPatches: [], tracks: [], ...over,
}) as SongFile;

describe("scales", () => {
  test("the original scales keep their names, order and notes", () => {
    const original: Record<string, number[]> = {
      major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10],
      lydian: [0, 2, 4, 6, 7, 9, 11], mixolydian: [0, 2, 4, 5, 7, 9, 10], pentatonic: [0, 2, 4, 7, 9], "minor-pentatonic": [0, 3, 5, 7, 10],
      blues: [0, 3, 5, 6, 7, 10], harmonic_minor: [0, 2, 3, 5, 7, 8, 11], whole_tone: [0, 2, 4, 6, 8, 10],
    };
    assert.deepEqual(SCALE_NAMES.slice(0, 11), Object.keys(original));
    for (const [name, intervals] of Object.entries(original)) {
      assert.deepEqual(SCALE_INTERVALS[name], intervals);
      assert.equal(pitchResolver("F#", name, defaultTuning()).standard, true, `${name} must not change an old song`);
    }
    assert.equal(pitchResolver("C", "a scale from the future", defaultTuning()).standard, true);
  });

  test("every microtonal scale plays the exact cents asked for", () => {
    const expected: Record<string, number[]> = {
      maqam_bayati: [0, 150, 300, 500, 700, 800, 1000], maqam_rast: [0, 200, 350, 500, 700, 900, 1050], maqam_saba: [0, 150, 300, 400, 700, 800, 1000],
      maqam_sikah: [0, 150, 350, 550, 700, 850, 1050], dastgah_shur: [0, 140, 300, 500, 700, 800, 1000], pelog: [0, 120, 270, 540, 670, 785, 960],
      slendro: [0, 240, 480, 720, 960], raga_yaman_ji: [0, 204, 386, 590, 702, 884, 1088], raga_bhairav_ji: [0, 112, 386, 498, 702, 814, 1088],
      raga_darbari_ji: [0, 204, 294, 498, 702, 792, 996], thai_7tet: [0, 171.4, 342.9, 514.3, 685.7, 857.1, 1028.6],
    };
    assert.deepEqual(SCALES.filter((s) => s.cents).map((s) => s.id), Object.keys(expected));
    for (const [name, cents] of Object.entries(expected)) {
      const report = inspectTuning("D", name, defaultTuning());
      assert.deepEqual(report.degrees.map((d) => d.cents), cents, name);
      scaleNotes("D", name, 4, 4).forEach((note, i) => near(hz("D", name, note), D4 * 2 ** (cents[i] / 1200), `${name} ${note}`));
    }
  });

  test("every scale is written with distinct rising names and works in the generators", () => {
    for (const { id, intervals } of SCALES) {
      assert.ok(intervals[0] === 0 && intervals.every((n, i) => Number.isInteger(n) && n < 12 && (i === 0 || n > intervals[i - 1])), id);
      const notes = scaleNotes("Eb", id, 3, 4);
      assert.equal(Mutators.transposeScale([{ note: notes[0] }], 1, "Eb", id)[0].note, notes[1]);
      for (const role of ["bass", "chords"]) {
        const pattern = PATTERN_LIBRARY.find((p) => p.role === role)!;
        assert.ok(usePattern(pattern.id, { key: "Eb", scale: id }).steps.some((s) => s.note), `${id} ${role}`);
      }
    }
  });
});

describe("tunings", () => {
  test("names move to the nearest pitch of the system, from the tonic", () => {
    near(hz("C", "major", "G4", "19-edo"), 440 * 2 ** (-9 / 12) * 2 ** (11 / 19), "19-edo fifth");
    near(hz("C", "major", "E4", "just_intonation"), 440 * 2 ** (-9 / 12) * 1.25, "just third");
    near(hz("C", "major", "B4", "5-edo"), 440 * 2 ** (3 / 12), "a name can round up to the octave");
    near(hz("A", "minor", "A4", { a4Hz: 432 }), 432);
    near(hz("D", "maqam_bayati", "E3"), (D4 / 2) * 2 ** (150 / 1200), "below the reference octave");
    near(hz("D", "maqam_bayati", "E4", { system: "19-edo" }), D4 * 2 ** (150 / 1200), "a microtonal scale keeps its cents");
    near(hz("D", "maqam_bayati", "Fb4"), D4 * 2 ** (150 / 1200), "enharmonic spelling");
    near(hz("C", "minor", "Cb4"), 440 * 2 ** (-10 / 12), "Cb4 is the B below");
    for (let i = 0; i < 12; i++) assert.equal(pitchTable("minor", parseTuning("24-edo"))[i], i * 100);
  });

  test("a cent list longer than twelve plays its pitch nearest to each name", () => {
    const table = pitchTable("maqam_bayati", parseTuning({ cents: [0, 55, 110, 205, 310, 395, 505, 610, 705, 790, 815, 905, 1010, 1105] }));
    assert.deepEqual(table, [0, 110, 205, 310, 395, 505, 610, 705, 790, 905, 1010, 1105]);
  });

  test("a custom cent list overrides the scale and gives each pitch a name", () => {
    const tuning = parseTuning({ cents: [0, 50, 100, 350, 700] });
    const table = pitchTable("maqam_bayati", tuning);
    assert.deepEqual([table[0], table[1], table[2], table[4], table[7]], [0, 50, 100, 350, 700]);
    const dense = pitchTable("minor", parseTuning({ cents: Array.from({ length: 12 }, (_, i) => 1100 + i) .map((c, i) => (i ? c : 0)) }));
    assert.deepEqual(dense.slice(1), Array.from({ length: 11 }, (_, i) => 1101 + i));
  });

  test("changes keep what they leave out and named divisions stay named", () => {
    assert.deepEqual(parseTuning({ a4Hz: 442 }, parseTuning("19-edo")), { system: "19-edo", a4Hz: 442 });
    assert.deepEqual(parseTuning({ edo: 24 }), { system: "24-edo", a4Hz: 440 });
    assert.deepEqual(parseTuning("17-edo"), { system: "custom", edo: 17, a4Hz: 440 });
    assert.deepEqual(parseTuning({ system: "31-edo" }, parseTuning({ edo: 17, a4Hz: 432 })), { system: "31-edo", a4Hz: 432 });
    assert.deepEqual(parseTuning({ cents: "[0, 150, 300]", system: null, edo: null }).cents, [0, 150, 300]);
  });

  test("hostile and out-of-range values are refused quickly", () => {
    const bad: unknown[] = [
      { a4Hz: 414.9 }, { a4Hz: 466.1 }, { a4Hz: NaN }, { a4Hz: Infinity }, { a4Hz: "1e9" }, { a4Hz: {} }, { edo: 1 }, { edo: 97 }, { edo: 12.5 }, { edo: true },
      { cents: [] }, { cents: [0] }, { cents: [10, 20] }, { cents: [0, 200, 100] }, { cents: [0, 100, 100] }, { cents: [0, 1200] }, { cents: [0, NaN] },
      { cents: Array.from({ length: 129 }, (_, i) => i) }, { cents: new Array(1e9) }, { cents: "0,".repeat(1e6) }, { cents: { length: 3 } },
      { edo: 19, cents: [0, 100] }, { system: "24-edo", edo: 19 }, { system: "custom" }, { system: "toString" }, { system: "__proto__" }, { system: "x".repeat(1e6) },
      { system: 7 }, { a4: 432 }, JSON.parse('{"__proto__": {"a4Hz": 1}}'), 5, true, ["24-edo"], "999-edo",
    ];
    const started = performance.now();
    for (const value of bad) {
      assert.throws(() => parseTuning(value), (error: Error) => error.message.length < 400);
    }
    assert.ok(performance.now() - started < 500);
    assert.equal(({} as Record<string, unknown>).a4Hz, undefined);
  });
});

describe("Tone engine", () => {
  test("tracks play exact frequencies, and standard songs still play note names", () => {
    const eng = new AudioEngine();
    eng.setKey("D", "minor");
    assert.equal(eng.tunedPitch("E4"), "E4");
    const chord = ["D4", "F4"];
    assert.equal(eng.tunedPitch(chord), chord);
    eng.setKey("D", "maqam_bayati");
    near(eng.tunedPitch("E4") as number, D4 * 2 ** (150 / 1200));
    const [root, third] = eng.tunedPitch(["D4", "F4"]) as number[];
    near(root, D4);
    near(third, D4 * 2 ** (300 / 1200));
    eng.setKey("D", "dorian");
    eng.setTuning("31-edo");
    near(eng.tunedPitch("A4") as number, D4 * 2 ** (18 / 31));
    assert.equal(eng.tunedPitch("not a note"), "not a note");
    assert.throws(() => eng.setTuning({ a4Hz: 500 }), /between 415 and 466/);
    assert.equal(eng.tuning.system, "31-edo", "a refused change leaves the tuning alone");
  });

  test("the sequencer hands the tuned pitch to the synth", () => {
    const source = readFileSync("src/engine/engine.ts", "utf8");
    assert.doesNotMatch(source, /triggerAttackRelease\?\.\(step\.note/);
    // Tone synths accept Hz as numbers.
    near(Tone.Frequency(320.2437).toFrequency(), 320.2437);
  });

  test("tuning survives export, import, undo snapshots and a reset", async () => {
    const eng = new AudioEngine();
    assert.equal("tuning" in eng.exportSong(), false, "standard songs are saved as before");
    const tunings: Tuning[] = [parseTuning("22-shruti"), parseTuning({ edo: 17, a4Hz: 432 }), parseTuning({ cents: [0, 150.5, 700] })];
    for (const tuning of tunings) {
      eng.setTuning(tuning);
      const saved = JSON.parse(JSON.stringify(eng.exportSong())) as SongFile;
      assert.deepEqual(saved.tuning, tuning);
      assert.deepEqual((JSON.parse(eng.captureEditState()) as { song: SongFile }).song.tuning, tuning);
      assert.deepEqual(retuneSong(saved, {}), saved, "the CLI rewrites a song without changing it");
      assert.equal(retuneSong(saved, { tuning: { system: "12-tet", a4Hz: 440 } }).tuning, undefined);
    }
    assert.deepEqual(parseTuning(song().tuning), defaultTuning(), "songs without the field are 12-TET at 440");
  });
});

describe("UI, Producer and CLI parity", () => {
  // No audio device in the test runner; the tools only need the engine's state.
  const init = engine.init;
  before(() => { engine.init = async () => {}; });
  after(() => { engine.init = init; });
  const cli = (...args: string[]) => JSON.parse(execFileSync("node", ["cli/omnisynth.mjs", ...args, "--json"], { encoding: "utf8" })) as Record<string, unknown>;

  test("the bridge tools and the CLI report the same scales and pitches", async () => {
    const before = engine.exportSong();
    try {
      assert.deepEqual(JSON.parse(await executeTool("list_scales", { filter: "maqam" }, ctx)), cli("scales", "--filter", "maqam"));
      assert.match(await executeTool("set_key", { key: "D", scale: "maqam_rast" }, ctx), /D maqam_rast/);
      assert.match(await executeTool("set_tuning", { system: "24-edo", a4Hz: 442 }, ctx), /24-edo, A4 = 442 Hz/);
      const live = JSON.parse(await executeTool("inspect_tuning", {}, ctx));
      assert.deepEqual(live, cli("tuning", "--key", "D", "--scale", "maqam_rast", "--tuning", "24-edo", "--a4", "442"));
      assert.deepEqual(live, inspectTuning(engine.key, engine.scale, engine.tuning), "the panel shows this report");
      const preview = JSON.parse(await executeTool("inspect_tuning", { key: "C", scale: "major", cents: [0, 200, 390, 700], a4Hz: 440 }, ctx));
      assert.deepEqual(preview, cli("tuning", "--key", "C", "--scale", "major", "--cents", "0,200,390,700"));
      assert.equal(engine.tuning.system, "24-edo", "a preview changes nothing");
      const state = JSON.parse(await executeTool("get_state", {}, ctx));
      assert.equal(state.tuning, "24-edo, A4 = 442 Hz");
    } finally {
      engine.setKey(before.key, before.scale);
      engine.setTuning(defaultTuning());
    }
  });

  test("the tools refuse bad input", async () => {
    assert.match(await executeTool("set_tuning", {}, ctx), /^Error/);
    await assert.rejects(() => executeTool("set_tuning", { a4Hz: 1000 }, ctx), /between 415 and 466/);
    await assert.rejects(() => executeTool("set_tuning", { cents: Array(5000).fill(0) }, ctx), /2 to 128/);
    await assert.rejects(() => executeTool("inspect_tuning", { scale: "__proto__" }, ctx), /scale must be one of/);
    await assert.rejects(() => executeTool("inspect_tuning", { key: "H".repeat(1e5) }, ctx), /key must be one of/);
    await assert.rejects(() => executeTool("list_scales", { filter: "x".repeat(65) }, ctx), /maximum length/);
    assert.deepEqual(engine.tuning, defaultTuning());
    const names = toolDefinitions().map((tool) => tool.function.name);
    for (const name of ["set_key", "set_tuning", "inspect_tuning", "list_scales"]) assert.ok(names.includes(name));
  });

  test("the panel edits through the shared engine call with undo", () => {
    const panel = readFileSync("src/components/TuningControl.tsx", "utf8");
    assert.match(panel, /editTone\(\(\) => engine\.setTuning\(\{ \[field\]: value \}\)\)/);
    for (const field of ["system", "a4Hz", "edo", "cents"]) assert.ok(panel.includes(`change("${field}",`), field);
    assert.match(readFileSync("src/components/Transport.tsx", "utf8"), /<ScaleOptions \/>[\s\S]*<TuningControl \/>/);
  });
});

test("Strudel helpers match the Tone engine", () => {
  const spec = strudelTuning(["D4", "maqam_bayati"]);
  SCALE_INTERVALS.maqam_bayati.forEach((_, degree) => near(spec.degreeHz(degree), hz("D", "maqam_bayati", scaleNotes("D", "maqam_bayati", 4, 4)[degree])!));
  near(spec.degreeHz(7), D4 * 2, "the next octave");
  near(spec.degreeHz(-1), (D4 / 2) * 2 ** (1000 / 1200), "below the tonic");
  near(strudelTuning("C:dorian:19-edo:432").noteHz("g4"), hz("C", "dorian", "G4", { system: "19-edo", a4Hz: 432 })!);
  near(strudelTuning({ tonic: "C", scale: "major", cents: [0, 390, 700] }).noteHz("e4"), 440 * 2 ** (-9 / 12) * 2 ** (390 / 1200));
  assert.ok(Number.isFinite(spec.degreeHz(1e300)) && spec.degreeHz(1e300) <= 22050);
  for (const bad of ["", "H:major", "D:nope", "D:major:nope", "D:major:12-tet:900", "a:b:c:d:e", null, 5, [], {}]) assert.throws(() => strudelTuning(bad));
});
