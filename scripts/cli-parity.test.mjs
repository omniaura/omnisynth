import assert from "node:assert/strict";
import { test } from "node:test";
import { comparePcm, decodePcm16 } from "./cli-parity.mjs";

function wav(samples, { channels = 2, sampleRate = 48000, bits = 16, format = 1 } = {}) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => data.writeInt16LE(s, i * 2));
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(format, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(bits, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return new Uint8Array(Buffer.concat([header, data]));
}

test("decodes 16-bit PCM and reports the largest sample difference in LSB", () => {
  const a = decodePcm16(wav([0, 1, -32768, 32767]));
  const b = decodePcm16(wav([0, 2, -32768, 32766]));
  assert.deepEqual([...a.samples], [0, 1, -32768, 32767]);
  const r = comparePcm(a, b);
  assert.equal(r.maxAbsDiffLsb, 1);
  assert.equal(r.differingSamples, 2);
  assert.equal(r.frames, 2);
});

test("a difference above 1 LSB is reported as such", () => {
  const r = comparePcm(decodePcm16(wav([100, 100])), decodePcm16(wav([100, 103])));
  assert.equal(r.maxAbsDiffLsb, 3);
});

test("refuses mismatched shapes and non-PCM16 input", () => {
  assert.throws(() => comparePcm(decodePcm16(wav([1, 2])), decodePcm16(wav([1, 2, 3, 4]))), /length differs/);
  assert.throws(() => comparePcm(decodePcm16(wav([1, 2])), decodePcm16(wav([1, 2], { sampleRate: 44100 }))), /sampleRate differs/);
  assert.throws(() => decodePcm16(wav([1, 2], { format: 3, bits: 32 })), /expected 16-bit PCM/);
  assert.throws(() => decodePcm16(new Uint8Array(12)), /RIFF/);
});
