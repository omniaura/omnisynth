import assert from "node:assert/strict";
import { test } from "node:test";
import { renderStudio, STUDIO_SOUNDS, studioTakes, type StudioName, type StudioSound } from "./studio-sounds";

const RATE = 48_000;
const names = Object.keys(STUDIO_SOUNDS) as StudioName[];
const db = (value: number) => 20 * Math.log10(value + 1e-9);
const rms = (data: Float32Array, from = 0, to = data.length) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += data[i] ** 2;
  return Math.sqrt(sum / Math.max(1, to - from));
};

for (const name of names) test(`${name} is clean, loud enough and ends quietly`, () => {
  const takes = studioTakes(name);
  // The loudest take of the lowest, middle and highest note.
  const loud = takes.filter((take) => take.layer === (STUDIO_SOUNDS[name] as StudioSound).layers - 1);
  for (const take of new Set([loud[0], loud[loud.length >> 1], loud[loud.length - 1]])) {
    const { left, right, loop } = renderStudio(name, take, RATE);
    assert.equal(left.length, right.length);
    let peak = 0, offset = 0;
    for (const side of [left, right]) for (const value of side) {
      if (!Number.isFinite(value)) assert.fail("not a number");
      peak = Math.max(peak, Math.abs(value));
      offset += value / (2 * left.length);
    }
    assert.ok(peak < 0.96 && peak > 0.05, `peak ${peak.toFixed(3)}`);
    assert.ok(Math.abs(offset) < 0.01, `offset ${offset.toFixed(4)}`);
    if (loop) {
      const start = Math.round(loop[0] * RATE), end = Math.round(loop[1] * RATE);
      assert.ok(start > 0 && end <= left.length && end - start > RATE / 5);
      // The jump back is no bigger than the steps the sound takes anyway.
      let step = 0;
      for (let i = start + 1; i < end; i++) step = Math.max(step, Math.abs(left[i] - left[i - 1]));
      assert.ok(Math.abs(left[start] - left[end - 1]) <= step * 1.5, "the loop clicks");
    } else assert.ok(db(rms(left, left.length - 240)) < -50, "cut off before it has rung out");
  }
});

test("the same note is always the same sound", () => {
  const [take] = studioTakes("studio-supersaw");
  assert.deepEqual(renderStudio("studio-supersaw", take, RATE).left, renderStudio("studio-supersaw", take, RATE).left);
});

test("kicks and the low end sit in the middle, and pads are wide", () => {
  const width = (name: StudioName) => {
    const { left, right } = renderStudio(name, studioTakes(name).at(-1)!, RATE);
    return db(rms(left.map((value, i) => (value - right[i]) / 2)) / rms(left.map((value, i) => (value + right[i]) / 2)));
  };
  for (const name of ["studio-kick-punch", "studio-kick-deep", "studio-808", "studio-bass-sub"] as const) assert.ok(width(name) < -40, name);
  for (const name of ["studio-pad-warm", "studio-supersaw", "studio-keys-tines"] as const) assert.ok(width(name) > -15, name);
});
