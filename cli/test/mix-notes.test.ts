import assert from "node:assert/strict";
import { test } from "node:test";
import { formatMixNotes, mixNotes, readPartLevels, type PartLevel } from "../mix-notes.ts";

const RATE = 48_000;
const LENGTH = RATE * 6;

/** Repeatable noise in a band, made from sines so its spectrum is known. */
function tones(lo: number, hi: number, level: number, seed = 1): Float32Array {
  const out = new Float32Array(LENGTH);
  const count = 24;
  for (let n = 0; n < count; n++) {
    const hz = lo * (hi / lo) ** (n / (count - 1));
    const phase = (n * 2.399 * seed) % 6.283;
    for (let i = 0; i < LENGTH; i++) out[i] += Math.sin(6.283185307 * hz * i / RATE + phase);
  }
  for (let i = 0; i < LENGTH; i++) out[i] *= level / Math.sqrt(count);
  return out;
}
const mix = (...layers: Float32Array[]) => Float32Array.from({ length: LENGTH }, (_, i) => layers.reduce((sum, layer) => sum + layer[i], 0));
const low = tones(50, 250, 0.2), body = tones(250, 2000, 0.09), presence = tones(2000, 5000, 0.013), air = tones(5000, 16_000, 0.013);
const wide = tones(300, 9000, 0.02, 3);
const ids = (channels: Float32Array[], parts?: PartLevel[]) => mixNotes(channels, RATE, parts).issues.map((issue) => issue.id);
const good = [mix(low, body, presence, air, wide), mix(low, body, presence, air, wide.map((value) => -value))];

test("a loud, bright, wide mix has nothing to fix", () => {
  const notes = mixNotes(good, RATE);
  assert.deepEqual(notes.issues, [], JSON.stringify(notes));
  assert.match(formatMixNotes(notes), /Nothing measurable to fix/);
});

test("each fault is named on its own", () => {
  assert.deepEqual(ids(good.map((channel) => channel.map((value) => value * 0.35))), ["quiet"]);
  const same = mix(low, body, presence, air);
  assert.deepEqual(ids([same, same]), ["narrow"]);
  // Clear of the 2 and 5 kHz edges, so nothing spills into the empty band.
  const scooped = [0.02, -0.02].map((side) => mix(low, tones(250, 1500, 0.09), tones(6000, 16_000, 0.015), tones(6000, 9000, side, 3)));
  assert.ok(ids(scooped).includes("hollow"));
  const biting = tones(2000, 5000, 0.08);
  assert.ok(ids(good.map((channel) => mix(channel, biting))).includes("harsh"));
  assert.ok(ids(good.map((_, side) => mix(low, body, tones(300, 2000, side ? -0.02 : 0.02, 3)))).includes("dull"));
  assert.ok(ids(good.map((channel) => channel.map((value, i) => value + 0.3 * Math.sin(6.283 * 4 * i / RATE)))).includes("rumble"));
  assert.ok(ids(good.map((channel) => channel.map((value) => value * 4))).includes("clipping"));
  assert.deepEqual(ids([new Float32Array(LENGTH), new Float32Array(LENGTH)]), ["silent"]);
});

test("advice names the part that causes the problem", () => {
  const parts: PartLevel[] = [
    { id: "pad", power: [5, 1, 1, 0, 0], peak: 0.3 },
    { id: "hats", power: [0, 0, 0.01, 0.05, 0.2], peak: 0.2 },
    { id: "ghost", power: [0, 0, 0.000001, 0, 0], peak: 0.001 },
  ];
  const rumble = good.map((channel) => channel.map((value, i) => value + 0.3 * Math.sin(6.283 * 4 * i / RATE)));
  const notes = mixNotes(rumble, RATE, parts);
  assert.match(notes.issues.find((issue) => issue.id === "rumble")!.fix, /"pad"/);
  assert.match(notes.issues.find((issue) => issue.id === "missing-part")!.problem, /"ghost"/);
  assert.deepEqual(notes.parts!.map((part) => part.id), ["pad", "hats", "ghost"]);
  assert.doesNotMatch(mixNotes(rumble, RATE, [], "strudel").issues.map((issue) => issue.fix).join(), /"type":/, "Strudel code gets Strudel advice");
});

test("part levels from the render page are checked before use", () => {
  assert.deepEqual(readPartLevels("no"), []);
  assert.deepEqual(readPartLevels([null, { id: 1 }, { id: "a", power: [1, 2] }]), []);
  assert.deepEqual(readPartLevels([{ id: "a", power: [1, NaN, -3, 2, 1], peak: Infinity }]), [{ id: "a", power: [1, 0, 0, 2, 1], peak: 0 }]);
});

test("a part name cannot carry terminal codes", () => {
  assert.equal(readPartLevels([{ id: "a\u001b[2Jb", power: [0, 0, 0, 0, 0], peak: 0 }])[0].id.includes("\u001b"), false);
});

test("a sample rate with only part of the top band does not judge it", () => {
  assert.equal(mixNotes([body, body], 11_025).topDb, null);
  assert.notEqual(mixNotes([body, body], 44_100).topDb, null);
});

test("a sample rate with no top band says so instead of calling the mix dull", () => {
  const notes = mixNotes([body, body], 8000);
  assert.equal(notes.topDb, null);
  assert.ok(!notes.issues.some((issue) => issue.id === "dull"));
  assert.match(formatMixNotes(notes), /top not measured/);
});
