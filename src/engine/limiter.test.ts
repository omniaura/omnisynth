import assert from "node:assert/strict";
import { test } from "node:test";
import { createPeakLimiter } from "./limiter";

const RATE = 48000;
const CEILING = 10 ** (-1 / 20);

/** Run mono or stereo audio through the limiter in 128-sample blocks, as the audio thread does. */
function run(channels: Float32Array[], ceiling = CEILING): Float32Array[] {
  const limiter = createPeakLimiter(RATE, 0.006, 0.12);
  const out = [new Float32Array(channels[0].length), new Float32Array(channels[0].length)];
  for (let at = 0; at + 128 <= channels[0].length; at += 128) limiter.process(channels.map((c) => c.subarray(at, at + 128)), out.map((c) => c.subarray(at, at + 128)), ceiling);
  return out;
}
const delay = Math.round(RATE * 0.006) - 1;
const make = (length: number, value: (i: number) => number) => Float32Array.from({ length }, (_, i) => value(i));

test("a mix far over full scale never passes the ceiling, and is turned down rather than chopped flat", () => {
  const loud = make(128 * 400, (i) => 1.85 * Math.sin((2 * Math.PI * 55 * i) / RATE) * (i % 9600 < 4800 ? 1 : 0.2) + 0.3 * Math.sin((2 * Math.PI * 3100 * i) / RATE));
  const [left] = run([loud]);
  let atCeiling = 0;
  const chopped = loud.filter((value) => Math.abs(value) > CEILING).length;
  for (const value of left) { assert.ok(Math.abs(value) <= CEILING + 1e-6); if (Math.abs(value) > CEILING - 1e-6) atCeiling++; }
  // Chopping would leave every one of those samples flat at the ceiling. A limiter only touches it at each peak.
  assert.ok(chopped > left.length * 0.1 && atCeiling < chopped * 0.02, `${atCeiling} of ${chopped} samples sit on the ceiling`);
});

test("audio under the ceiling passes through unchanged, only delayed", () => {
  const quiet = make(128 * 40, (i) => 0.8 * Math.sin(i / 20));
  const [left, right] = run([quiet]);
  for (let i = delay; i < left.length; i++) assert.ok(Math.abs(left[i] - quiet[i - delay]) < 1e-6);
  assert.deepEqual(left, right, "a mono input reaches both speakers");
});

test("both sides are turned down together, so the stereo image holds still", () => {
  const left = make(128 * 40, (i) => 2 * Math.sin(i / 30));
  const right = left.map((value) => value * 0.25);
  const out = run([left, right]);
  for (let i = 0; i < out[0].length; i++) assert.ok(Math.abs(out[1][i] - out[0][i] * 0.25) < 1e-6);
});

test("a broken sample does not silence or blow up what follows", () => {
  const input = make(128 * 40, (i) => (i === 500 ? Number.NaN : i === 700 ? Infinity : 0.5));
  const [left] = run([input]);
  assert.ok(left.every((value) => Number.isFinite(value)));
  assert.ok(Math.abs(left[left.length - 1] - 0.5) < 1e-6);
});
