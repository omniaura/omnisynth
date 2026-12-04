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

test("RF64: data size comes from ds64 and trailing chunks are not audio", () => {
  const pcm = encodeWav([tone(1000, 8000)], 8000, 16);
  const fmt = pcm.subarray(12, 36);
  const data = pcm.subarray(44);
  const ds64 = new Uint8Array(8 + 28);
  const dv = new DataView(ds64.buffer);
  ds64.set([0x64, 0x73, 0x36, 0x34]);
  dv.setUint32(4, 28, true);
  dv.setUint32(8 + 8, data.length, true);
  const trailing = new Uint8Array([0x4c, 0x49, 0x53, 0x54, 4, 0, 0, 0, 1, 2, 3, 4]);
  const out = new Uint8Array(12 + ds64.length + fmt.length + 8 + data.length + trailing.length);
  const v = new DataView(out.buffer);
  out.set([0x52, 0x46, 0x36, 0x34]);
  v.setUint32(4, 0xffffffff, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8);
  let o = 12;
  out.set(ds64, o);
  o += ds64.length;
  out.set(fmt, o);
  o += fmt.length;
  out.set([0x64, 0x61, 0x74, 0x61], o);
  v.setUint32(o + 4, 0xffffffff, true);
  out.set(data, o + 8);
  out.set(trailing, o + 8 + data.length);
  const d = decodeWav(out);
  assert.equal(d.channels[0].length, 1000);
});
