import assert from "node:assert/strict";
import { test } from "node:test";
import { applyFades, integratedLoudness, limit, loudnessWeights, normalizeLoudness, samplePeak, toDb } from "../dsp.ts";
import { MAX_TRUE_PEAK_SAMPLES, truePeakDb } from "../spectrum.ts";
import { analyzePcm } from "../analyze.ts";
import { chordSymbols, directiveMeter, secondsPerBar, songLength, withSongTempo } from "../render.ts";
import { directiveBanks, resolveBanks } from "../samples.ts";
import type { SongFile } from "../../src/engine/engine.ts";

const sr = 48000;
const sine = (seconds: number, amp: number, f = 997) => Float32Array.from({ length: Math.round(seconds * sr) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / sr));

test("BS.1770: a 0 dBFS 997 Hz sine in one channel reads -3.01 LUFS, in both 0 LUFS", () => {
  const left = integratedLoudness([sine(5, 1), new Float32Array(5 * sr)], sr);
  assert.ok(Math.abs(left - -3.01) < 0.02, `got ${left}`);
  const both = integratedLoudness([sine(5, 1), sine(5, 1)], sr);
  assert.ok(Math.abs(both) < 0.02, `got ${both}`);
});

test("BS.1770: -20 dBFS sine reads 20 LU lower; silence is -Infinity", () => {
  const a = Math.pow(10, -20 / 20);
  const lufs = integratedLoudness([sine(5, a), sine(5, a)], sr);
  assert.ok(Math.abs(lufs - -20) < 0.02, `got ${lufs}`);
  const at44 = integratedLoudness([Float32Array.from({ length: 5 * 44100 }, (_, i) => a * Math.sin((2 * Math.PI * 997 * i) / 44100)), new Float32Array(5 * 44100)], 44100);
  assert.ok(Math.abs(at44 - -23.01) < 0.05, `44.1 kHz got ${at44}`);
  assert.equal(integratedLoudness([new Float32Array(sr * 2), new Float32Array(sr * 2)], sr), -Infinity);
});

test("normalize to -14 LUFS with a -1 dBFS ceiling", () => {
  const ch = [sine(6, 0.05), sine(6, 0.05)];
  const r = normalizeLoudness(ch, sr, -14, -1);
  assert.ok(Math.abs(r.outputLufs - -14) < 0.3, JSON.stringify(r));
  assert.ok(toDb(samplePeak(ch)) <= -1 + 1e-6);
});

test("limiter keeps peaks under the ceiling", () => {
  const ch = [sine(1, 1.8), sine(1, 1.8)];
  limit(ch, sr, -1);
  assert.ok(toDb(samplePeak(ch)) <= -1 + 1e-6);
});

test("fades start and end at zero", () => {
  const ch = [new Float32Array(sr).fill(1)];
  applyFades(ch, sr, 0.5, 0.5);
  assert.equal(ch[0][0], 0);
  assert.ok(Math.abs(ch[0][sr - 1]) < 1e-9);
  assert.equal(ch[0][sr / 2], 1);
});

test("analyze: duration, silence detection, energy curve", () => {
  const quiet = sine(2, 0.01);
  const loud = sine(2, 0.5);
  const l = new Float32Array(sr * 4);
  l.set(quiet, 0);
  l.set(loud, sr * 2);
  const r = analyzePcm([l, l], sr, { windowSec: 2 });
  assert.equal(r.durationSec, 4);
  assert.equal(r.silent, false);
  assert.equal(r.energy.length, 2);
  assert.ok(r.energy[0].energy < 0.1 && r.energy[1].energy === 1);
  assert.equal(analyzePcm([new Float32Array(sr), new Float32Array(sr)], sr).silent, true);
});

test("song timeline honors per-section meter and tempo", () => {
  const song = {
    version: 3, timestamp: 0, bpm: 112, timeSignature: [7, 8], key: "D", scale: "dorian", tracks: [], customPatches: [],
    sections: [
      { id: "a", name: "A", bars: 4, trackPatterns: {} },
      { id: "b", name: "B", bars: 2, timeSignature: [5, 4], trackPatterns: {} },
      { id: "c", name: "C", bars: 2, timeSignature: [11, 8], bpm: 140, trackPatterns: {} },
    ],
    arrangement: ["a", "b", "c"],
  } as unknown as SongFile;
  const l = songLength(song);
  const expected = 4 * secondsPerBar(112, [7, 8]) + 2 * secondsPerBar(112, [5, 4]) + 2 * secondsPerBar(140, [11, 8]);
  assert.ok(Math.abs(l.seconds - expected) < 1e-9);
  assert.equal(l.bars, 8);
  assert.deepEqual(l.sections.map((s) => s.meter), [[7, 8], [5, 4], [11, 8]]);
  const faster = withSongTempo(song, 224);
  assert.equal(faster.sections[2].bpm, 280);
  assert.ok(Math.abs(songLength(faster).seconds - expected / 2) < 1e-9);
});

test("sample bank presets and directives", () => {
  assert.deepEqual(directiveBanks("// @samples piano, dirt\nsetcpm(30)"), ["piano", "dirt"]);
  assert.ok(resolveBanks(["piano"])[0].endsWith("/piano.json"));
  assert.ok(resolveBanks(["tidal-drum-machines"]).some((s) => s.startsWith("alias:")));
  assert.deepEqual(resolveBanks(["github:user/repo"]), ["github:user/repo"]);
  assert.throws(() => resolveBanks(["nope"]), /unknown sample bank/);
});

test("chord symbols are collected from literals and constants; @meter directives parse", () => {
  const code = `const prog = "<Ab^9 Fm9 [Db^9 Eb13sus]>"\nchord(prog).voicing()\nchord("<B7sus4 C9sus4>")\nnote("c3 e3")`;
  assert.deepEqual(chordSymbols(code).sort(), ["Ab^9", "B7sus4", "C9sus4", "Db^9", "Eb13sus", "Fm9"]);
  assert.deepEqual(directiveMeter("// @meter 11/8\nsetcpm(24)"), [11, 8]);
  assert.equal(directiveMeter("setcpm(24)"), undefined);
});

test("loudness weights multichannel layouts per BS.1770 (LFE excluded, surrounds +1.5 dB)", () => {
  const sr = 48000;
  const tone = (amp: number) => Float32Array.from({ length: sr * 2 }, (_, i) => amp * Math.sin((2 * Math.PI * 1000 * i) / sr));
  const silent = () => new Float32Array(sr * 2);
  const front = integratedLoudness([tone(0.25), tone(0.25)], sr);
  const withLfe = integratedLoudness([tone(0.25), tone(0.25), silent(), tone(0.9), silent(), silent()], sr);
  assert.ok(Math.abs(withLfe - front) < 0.01, `LFE changed loudness: ${front} vs ${withLfe}`);
  const quadSurroundOnly = integratedLoudness([silent(), silent(), tone(0.25), tone(0.25)], sr);
  assert.ok(Math.abs(quadSurroundOnly - front - 10 * Math.log10(1.41)) < 0.01, `${quadSurroundOnly} vs ${front}`);
  assert.deepEqual(loudnessWeights(2), [1, 1]);
});

test("normalize reports silent input explicitly so callers can refuse it", () => {
  const silent = [new Float32Array(48000), new Float32Array(48000)];
  const r = normalizeLoudness(silent, 48000, -14);
  assert.equal(r.silent, true);
  assert.equal(r.gainDb, 0);
  const tone = [Float32Array.from({ length: 48000 }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 440 * i) / 48000))];
  assert.equal(normalizeLoudness(tone, 48000, -14).silent, false);
});

test("Pass 61: truePeakDb enforces sample-count cap and stays fast on constant-amplitude square waves", () => {
  // Reject oversized sample totals before allocating/scanning.
  const hugeStub = { length: MAX_TRUE_PEAK_SAMPLES + 1 } as unknown as Float32Array;
  assert.throws(() => truePeakDb([hugeStub]), /exceeds maximum/);

  // 2M samples of full-scale 1 kHz square wave (48 samples/period -> 24-sample plateaus) should complete quickly and accurately.
  const sq = new Float32Array(2_000_000);
  for (let i = 0; i < sq.length; i++) sq[i] = (i % 48) < 24 ? 1 : -1;
  const started = performance.now();
  const tp = truePeakDb([sq]);
  const elapsedMs = performance.now() - started;
  assert.ok(Number.isFinite(tp) && tp > 0 && tp < 3, `unexpected square-wave true peak: ${tp}`);
  assert.ok(elapsedMs < 1500, `truePeakDb took too long on dense square wave: ${elapsedMs.toFixed(1)}ms`);
});

test("normalized exports protect intersample peaks and apply the same trim to stems", async () => {
  const { normalizeForExport } = await import("../master.ts");
  // Quarter-rate sine offset by 45 degrees hides its crests between samples.
  const dry = Float32Array.from({ length: sr }, (_, i) => i < sr / 8 ? (i % 4 < 2 ? 0.75 : -0.75) : 0);
  const channels = [dry.slice(), dry.map(v => v * 0.5)];
  const envelope = new Float32Array(sr).fill(1);
  const report = normalizeForExport(channels, sr, -2, -1, envelope);
  assert.ok(truePeakDb(channels) <= -1);
  assert.ok(report.truePeakTrimDb > 0);
  assert.equal(report.outputTruePeakDb, truePeakDb(channels));
  assert.equal(report.outputLufs, Number(integratedLoudness(channels, sr).toFixed(2)));
  for (let i = 0; i < sr; i++) {
    assert.ok(Math.abs(dry[i] * envelope[i] - channels[0][i]) < 1e-6);
    assert.equal(channels[1][i], channels[0][i] * 0.5);
  }
  const quiet = [sine(1, 0.1)];
  assert.equal(normalizeForExport(quiet, sr, -20).truePeakTrimDb, 0);
  assert.equal(normalizeForExport([new Float32Array(sr)], sr, -14).silent, true);
});
