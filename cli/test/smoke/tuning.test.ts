// The Tone engine and the Strudel helpers must sound the same exact pitch.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { SongFile } from "../../../src/engine/engine.ts";
import { pitchResolver, parseTuning, type TuningChange } from "../../../shared/tuning.ts";
import { openRenderHost, type RenderHost } from "../../browser.ts";
import { checkStrudel, renderInput } from "../../render.ts";
import { decodeWav } from "../../wav.ts";

const dir = mkdtempSync(join(tmpdir(), "omnisynth-tuned-"));
let host: RenderHost;
before(async () => { host = await openRenderHost({ seed: 1, offline: true }); });
after(async () => { await host?.close(); rmSync(dir, { recursive: true, force: true }); });

/** Frequency of a steady sine from its upward zero crossings. */
function pitch(file: string): number {
  const { channels: [x], sampleRate } = decodeWav(new Uint8Array(readFileSync(file)));
  const crossings: number[] = [];
  for (let i = Math.floor(0.3 * sampleRate); i < 1.3 * sampleRate; i++) if (x[i] < 0 && x[i + 1] >= 0) crossings.push(i - x[i] / (x[i + 1] - x[i]));
  return ((crossings.length - 1) * sampleRate) / (crossings.at(-1)! - crossings[0]);
}
const cents = (a: number, b: number) => 1200 * Math.log2(a / b);
const song = (note: string): SongFile => ({
  version: 3, timestamp: 0, bpm: 120, timeSignature: [4, 4], key: "C", scale: "minor", sections: [], arrangement: [], customPatches: [],
  tracks: [{ id: "tone", name: "Tone", instrument: "sub-bass", volume: -6, pattern: { subdivision: "4n", notes: [{ note, duration: "1m" }, { rest: true }, { rest: true }, { rest: true }] } }],
});

const cases: Array<{ name: string; note: string; retune?: TuningChange; strudel: string; expected: number }> = [
  { name: "standard", note: "E4", strudel: 'note("e4")', expected: pitchResolver("C", "minor", parseTuning(undefined)).hz("E4")! },
  { name: "bayati", note: "E4", retune: { key: "D", scale: "maqam_bayati" }, strudel: 'n("1").microscale("D4:maqam_bayati")', expected: 440 * 2 ** (-7 / 12) * 2 ** (150 / 1200) },
  { name: "edo", note: "G4", retune: { key: "C", scale: "dorian", tuning: { system: "19-edo", a4Hz: 432 } }, strudel: 'note("g4").retune("C:dorian:19-edo:432")', expected: 432 * 2 ** (-9 / 12) * 2 ** (11 / 19) },
  { name: "custom", note: "E4", retune: { key: "C", scale: "major", tuning: { cents: [0, 390, 700] } }, strudel: "note('e4').retune({ tonic: 'C', scale: 'major', cents: [0, 390, 700] })", expected: 440 * 2 ** (-9 / 12) * 2 ** (390 / 1200) },
];

for (const c of cases) {
  test(`${c.name}: Tone and Strudel render the exact pitch`, async () => {
    const tone = join(dir, `${c.name}-tone.wav`);
    const strudel = join(dir, `${c.name}-strudel.wav`);
    const a = await renderInput({ kind: "tone", song: song(c.note), source: "t" }, { out: tone, seconds: 1.6, retune: c.retune, host });
    const b = await renderInput({ kind: "strudel", code: `setcps(0.5)\n${c.strudel}.s("sine")`, source: "s" }, { out: strudel, seconds: 1.6, host });
    assert.ok(a.ok && b.ok, `${a.error} ${b.error}`);
    for (const file of [tone, strudel]) assert.ok(Math.abs(cents(pitch(file), c.expected)) < 0.5, `${file}: ${pitch(file)} vs ${c.expected}`);
  });
}

test("Strudel reports a bad scale instead of playing something else", async () => {
  const bad = await checkStrudel('n("0 1").microscale("D4:maqam_nope").s("sine")', { cycles: 1, host });
  // Like Strudel's own scale(): a bad name in a pattern string is silent and logged.
  assert.deepEqual(bad.eventsPerCycle, [0]);
  assert.match(bad.logs?.join() ?? "", /scale must be one of/);
  const thrown = await checkStrudel("n('0').microscale({ tonic: 'D', scale: 'pelog', a4Hz: 900 }).s('sine')", { cycles: 1, host });
  assert.equal(thrown.ok, false);
  assert.match(thrown.error ?? "", /between 415 and 466/);
  const patterned = await checkStrudel('n("0 1 2 3").microscale("<D4:pelog D4:slendro>").s("sine")', { cycles: 2, host });
  assert.equal(patterned.ok, true, patterned.error ?? "");
  assert.deepEqual(patterned.eventsPerCycle, [4, 4]);
});
