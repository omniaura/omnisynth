// The audio side of mastering a song, on made-up signals. No browser needed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultMaster } from "../../shared/mastering.ts";
import { finishMix, hitLift, vocalBalance } from "../song-master.ts";
import { loudnessStats } from "../spectrum.ts";

const RATE = 48000;
const stereo = (seconds: number, at: (t: number) => number) => {
  const data = Float32Array.from({ length: seconds * RATE }, (_, i) => at(i / RATE));
  return [data, data.slice()];
};
const rms = (data: Float32Array, from: number, to: number) => Math.sqrt(data.subarray(from * RATE, to * RATE).reduce((sum, v) => sum + v * v, 0) / ((to - from) * RATE));
const db = (ratio: number) => 20 * Math.log10(ratio);
/** A body under a click, twice a second, over a pad. */
const beat = (t: number) => { const p = t % 0.5; return Math.sin(2 * Math.PI * 180 * p) * Math.exp(-p * 12) * 0.5; };
const music = (t: number) => beat(t) + 0.06 * Math.sin(2 * Math.PI * 330 * t) + 0.04 * Math.sin(2 * Math.PI * 1500 * t);

test("sharpening lifts the start of a hit and leaves its body and silence alone", () => {
  const drums = stereo(2, beat);
  const added = hitLift(drums, RATE, 1);
  const gained = (from: number, to: number) => { const sum = drums[0].map((v, i) => v + added[0][i]); return db(rms(sum, from, to) / rms(drums[0], from, to)); };
  assert.ok(gained(0.501, 0.511) > 2, `start of the hit +${gained(0.501, 0.511)} dB`);
  assert.ok(gained(0.7, 0.9) < 0.5, `body +${gained(0.7, 0.9)} dB`);
  assert.ok(hitLift(drums, RATE, 0)[0].every((v) => v === 0), "none asked, none added");
  assert.ok(hitLift(stereo(1, () => 0), RATE, 1)[0].every((v) => v === 0));
  assert.ok(added.every((channel) => channel.every(Number.isFinite)));
});

test("vocals are measured against the music only while someone sings", () => {
  const sung = (gain: number) => stereo(8, (t) => t < 3.2 ? gain * Math.sin(2 * Math.PI * 440 * t) : 0);
  const bed = stereo(8, (t) => 0.1 * Math.sin(2 * Math.PI * 880 * t) * (t < 3.2 ? 1 : 5));
  assert.ok(Math.abs(vocalBalance(sung(0.1), bed, RATE)! ) < 1, "equal levels, although the music is louder later");
  assert.ok(Math.abs(vocalBalance(sung(0.05), bed, RATE)! + 6) < 1);
  assert.equal(vocalBalance(sung(0), bed, RATE), null, "nobody sings");
});

test("a standard master reaches streaming loudness under its ceiling, and requests move it", () => {
  const make = (change: object) => {
    const audio = stereo(12, music);
    const report = finishMix(audio, RATE, { ...defaultMaster(), ...change });
    const measured = loudnessStats(audio, RATE);
    assert.ok(Math.abs(measured.integratedLufs - report.lufs) < 0.2, `reports what is in the file: ${report.lufs} vs ${measured.integratedLufs}`);
    assert.ok(measured.truePeakDb <= -0.95, `peak ${measured.truePeakDb}`);
    return { audio, report };
  };
  const plain = make({}), quiet = make({ lufs: -20 }), loud = make({ lufs: -11 });
  assert.ok(quiet.report.lufs < plain.report.lufs - 2 && loud.report.lufs > plain.report.lufs + 1, `${quiet.report.lufs} < ${plain.report.lufs} < ${loud.report.lufs}`);
  const share = ([data]: Float32Array[]) => { let low = 0, all = 0, y = 0; for (const v of data) { y += (v - y) * 0.02; low += y * y; all += v * v; } return low / all; };
  assert.ok(share(make({ low: 5 }).audio) > share(plain.audio), "warmer has more low end");
});
