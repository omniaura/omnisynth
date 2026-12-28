import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { sanitizeComposedToneSong } from "../compose.ts";
import { validateSong } from "../render.ts";
import type { SongFile } from "../../src/engine/engine.ts";

const dir = mkdtempSync(join(tmpdir(), "omnisynth-tuning-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const cli = (...args: string[]) => new Promise<{ code: number; out: string; err: string }>((done) => {
  execFile(process.execPath, ["cli/omnisynth.mjs", ...args], { encoding: "utf8" }, (error, out, err) => done({ code: error ? Number(error.code) : 0, out, err }));
});
const song = {
  version: 3, name: "Old song", timestamp: 1, bpm: 100, timeSignature: [4, 4], key: "D", scale: "minor", sections: [], arrangement: [], customPatches: [],
  visuals: "osc().out()", strudel: { code: "note('c3')", selected: true },
  tracks: [{ id: "lead", name: "Lead", instrument: "synth", volume: -8, pattern: { subdivision: "4n", notes: [{ note: "E4" }] } }],
};
const file = join(dir, "song.omnisynth");
writeFileSync(file, JSON.stringify(song));

test("tuning shows exact cents and Hz, and help has examples", async () => {
  const [text, help, list] = await Promise.all([cli("tuning", "--key", "D", "--scale", "maqam_bayati"), cli("tuning", "--help"), cli("scales", "--json")]);
  assert.equal(text.code, 0, text.err);
  assert.match(text.out, /2\s+E4\s+150\.0\s+-50\.0\s+320\.24/);
  assert.match(help.out, /omnisynth tuning --key D --scale maqam_bayati/);
  assert.match(help.out, /omnisynth call set_tuning/);
  const catalog = JSON.parse(list.out);
  assert.equal(catalog.scales.length, 37);
  assert.equal(catalog.tunings.length, 8);
});

test("retuning a song file keeps everything else and goes back to standard", async () => {
  const tuned = join(dir, "tuned.omnisynth");
  const made = await cli("tuning", file, "--scale", "raga_yaman_ji", "--tuning", "22-shruti", "--a4", "432", "--out", tuned);
  assert.equal(made.code, 0, made.err);
  assert.deepEqual(JSON.parse(readFileSync(tuned, "utf8")), { ...song, scale: "raga_yaman_ji", tuning: { system: "22-shruti", a4Hz: 432 } });
  const seen = await cli("tuning", tuned, "--json");
  assert.equal(JSON.parse(seen.out).tuning.system, "22-shruti");
  const back = join(dir, "back.omnisynth");
  await cli("tuning", tuned, "--scale", "minor", "--tuning", "12-tet", "--a4", "440", "--out", back);
  assert.deepEqual(JSON.parse(readFileSync(back, "utf8")), song);
});

test("bad tuning flags are usage errors", async () => {
  const strudel = join(dir, "a.strudel");
  writeFileSync(strudel, "note('c3')");
  const cases: Array<[string[], RegExp]> = [
    [["tuning", "--a4", "500"], /between 415 and 466/],
    [["tuning", "--edo", "1"], /edo must be/],
    [["tuning", "--cents", "0,300,200"], /must rise/],
    [["tuning", "--scale", "nope"], /scale must be one of/],
    [["tuning", "--key", "H"], /key must be one of/],
    [["tuning", "--tuning", "24-edo", "--edo", "19"], /leave out system/],
    [["tuning", "--out", join(dir, "x")], /needs a song file/],
    [["render", strudel, "--out", join(dir, "x.wav"), "--tuning", "19-edo"], /microscale/],
  ];
  const results = await Promise.all(cases.map(([args]) => cli(...args)));
  results.forEach((r, i) => {
    assert.equal(r.code, 2, cases[i][0].join(" "));
    assert.match(r.err, cases[i][1]);
  });
});

test("MIDI export says when it cannot carry the tuning", async () => {
  const tuned = join(dir, "midi.omnisynth");
  writeFileSync(tuned, JSON.stringify({ ...song, scale: "pelog" }));
  const [plain, warned] = await Promise.all([cli("midi", file, "--out", join(dir, "a.mid"), "--json"), cli("midi", tuned, "--out", join(dir, "b.mid"), "--json")]);
  assert.equal(JSON.parse(plain.out).warning, undefined);
  assert.match(JSON.parse(warned.out).warning, /note names only/);
});

test("song checks and composed songs carry a valid tuning only", () => {
  const typed = song as unknown as SongFile;
  assert.equal(validateSong(typed, ["synth"]).ok, true);
  assert.equal(validateSong({ ...typed, tuning: { system: "31-edo", a4Hz: 440 } }, ["synth"]).ok, true);
  assert.match(validateSong({ ...typed, tuning: { system: "31-edo", a4Hz: 9999 } }, ["synth"]).errors.join(), /tuning: a4Hz/);
  assert.deepEqual(sanitizeComposedToneSong({ ...song, tuning: { system: "5-edo", a4Hz: 440 } }).tuning, { system: "5-edo", a4Hz: 440 });
});
