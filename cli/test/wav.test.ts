import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeWav, encodeWav } from "../wav.ts";

const tone = (frames: number, sr: number, f = 440, amp = 0.5) => Float32Array.from({ length: frames }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / sr));

test("16-bit header fields", () => {
  const bytes = encodeWav([tone(100, 48000), tone(100, 48000)], 48000, 16);
  const v = new DataView(bytes.buffer);
  const tag = (o: number) => String.fromCharCode(...bytes.subarray(o, o + 4));
  assert.equal(tag(0), "RIFF");
  assert.equal(tag(8), "WAVE");
  assert.equal(tag(12), "fmt ");
  assert.equal(v.getUint16(20, true), 1);
  assert.equal(v.getUint16(22, true), 2);
  assert.equal(v.getUint32(24, true), 48000);
  assert.equal(v.getUint32(28, true), 48000 * 4);
  assert.equal(v.getUint16(32, true), 4);
  assert.equal(v.getUint16(34, true), 16);
  assert.equal(tag(36), "data");
  assert.equal(v.getUint32(40, true), 400);
  assert.equal(v.getUint32(4, true), 36 + 400);
  assert.equal(bytes.length, 444);
});

for (const depth of [16, 24, 32] as const) {
  test(`${depth}-bit round trip`, () => {
    const l = tone(4410, 44100, 440, 0.7);
    const r = tone(4410, 44100, 660, -0.3);
    const d = decodeWav(encodeWav([l, r], 44100, depth));
    assert.equal(d.sampleRate, 44100);
    assert.equal(d.bitDepth, depth);
    assert.equal(d.float, depth === 32);
    assert.equal(d.channels.length, 2);
    assert.equal(d.channels[0].length, 4410);
    // encode scales positives by 2^(n-1)-1 and decode divides by 2^(n-1), so allow 2 LSB.
    const tol = depth === 16 ? 2 / 32768 : depth === 24 ? 2 / 8388608 : 1e-7;
    for (let i = 0; i < 4410; i++) {
      assert.ok(Math.abs(d.channels[0][i] - l[i]) <= tol, `L ${i}`);
      assert.ok(Math.abs(d.channels[1][i] - r[i]) <= tol, `R ${i}`);
    }
  });
}

test("clips out-of-range and non-finite samples", () => {
  const d = decodeWav(encodeWav([Float32Array.from([2, -2, NaN, Infinity])], 8000, 16));
  assert.ok(Math.abs(d.channels[0][0] - 32767 / 32768) < 1e-9);
  assert.equal(d.channels[0][1], -1);
  assert.equal(d.channels[0][2], 0);
  assert.equal(d.channels[0][3], 0);
});

test("encoding is deterministic", () => {
  const a = encodeWav([tone(1000, 48000)], 48000, 24);
  const b = encodeWav([tone(1000, 48000)], 48000, 24);
  assert.deepEqual(a, b);
});

test("rejects bad input", () => {
  assert.throws(() => encodeWav([], 48000));
  assert.throws(() => encodeWav([new Float32Array(2), new Float32Array(3)], 48000));
  assert.throws(() => decodeWav(new Uint8Array(20)), /RIFF/);
});
