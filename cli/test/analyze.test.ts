import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { analyzePcm, decodeAudioFile, formatAnalyze, readWavHeader } from "../analyze.ts";
import { formatDescribe } from "../describe.ts";
import { formatPhone } from "../phone.ts";
import { estimateKey, estimateTempo } from "../music-features.ts";
import { encodeWav } from "../wav.ts";

const dir = mkdtempSync(join(tmpdir(), "omnisynth-analyze-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

function wav(seconds: number, channels = 2, sampleRate = 8000): string {
  const c = Float32Array.from({ length: seconds * sampleRate }, (_, i) => 0.3 * Math.sin(i / 3));
  const file = join(dir, `${seconds}s-${channels}ch-${sampleRate}.wav`);
  writeFileSync(file, encodeWav(Array.from({ length: channels }, () => c), sampleRate, 16));
  return file;
}

function withEnv<T>(vars: Record<string, string>, run: () => T): T {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try {
    return run();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("analyze: a direct WAV longer than the limit is cut; an exact fit is not flagged", () => {
  withEnv({ OMNISYNTH_ANALYZE_MAX_SECONDS: "3" }, () => {
    const exact = decodeAudioFile(wav(3));
    assert.equal(exact.truncated, false);
    assert.equal(exact.analyzedSeconds, 3);
    const long = decodeAudioFile(wav(5));
    assert.equal(long.truncated, true);
    assert.equal(long.analyzedSeconds, 3);
    assert.equal(long.channels[0].length, 3 * 8000);
  });
});

test("normalize: never truncates; refuses audio whose decoded float size is over the bound", () => {
  withEnv({ OMNISYNTH_ANALYZE_MAX_SECONDS: "3" }, () => {
    // Longer than the analyze limit is fine for normalize: it decodes everything.
    const full = decodeAudioFile(wav(5), { mode: "normalize" });
    assert.equal(full.truncated, false);
    assert.equal(full.channels[0].length, 5 * 8000);
  });
  // 2 s stereo at 8 kHz = 128000 bytes of float32; mono = 64000.
  withEnv({ OMNISYNTH_MAX_DECODED_BYTES: "100000" }, () => {
    assert.throws(() => decodeAudioFile(wav(2), { mode: "normalize" }), /more than this command holds in memory/);
    // The real channel count is used: the same length in mono fits.
    assert.equal(decodeAudioFile(wav(2, 1), { mode: "normalize" }).channels.length, 1);
  });
});

test("WAVE_FORMAT_EXTENSIBLE PCM is read with its subformat tag", { skip: !hasFfmpeg }, () => {
  const file = join(dir, "ext.wav");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", wav(1, 6, 48000), "-c:a", "pcm_s24le", file]);
  const header = readWavHeader(file);
  assert.equal(header?.format, 1);
  assert.equal(header?.channels, 6);
  assert.equal(decodeAudioFile(file).via, "wav");
});

test("A-law and other non-PCM WAVs go through ffmpeg; truncation comes from samples received", { skip: !hasFfmpeg }, () => {
  const alaw = join(dir, "alaw.wav");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", wav(4, 2, 48000), "-c:a", "pcm_alaw", alaw]);
  assert.equal(readWavHeader(alaw)?.format, 6);
  const whole = decodeAudioFile(alaw);
  assert.equal(whole.via, "ffmpeg");
  assert.equal(whole.truncated, false);
  assert.equal(whole.analyzedSeconds, 4);
  withEnv({ OMNISYNTH_ANALYZE_MAX_SECONDS: "4" }, () => assert.equal(decodeAudioFile(alaw).truncated, false));
  withEnv({ OMNISYNTH_ANALYZE_MAX_SECONDS: "3" }, () => {
    const cut = decodeAudioFile(alaw);
    assert.equal(cut.truncated, true);
    assert.equal(cut.analyzedSeconds, 3);
  });
  withEnv({ OMNISYNTH_MAX_DECODED_BYTES: "100000" }, () => assert.throws(() => decodeAudioFile(alaw, { mode: "normalize" }), /holds in memory/));
});

test("a tiny analyze limit still analyzes at least one second", () => {
  withEnv({ OMNISYNTH_ANALYZE_MAX_SECONDS: "0.0001" }, () => {
    const r = decodeAudioFile(wav(3));
    assert.equal(r.analyzedSeconds, 1);
    assert.equal(r.truncated, true);
  });
});

test("short clips report tempo and key as unavailable (null), not 0 or \"\"", () => {
  const sr = 48000;
  const half = new Float32Array(sr / 2).map((_, i) => Math.sin((2 * Math.PI * 440 * i) / sr) * 0.3);
  assert.equal(estimateTempo([half, half], sr).bpm, null);
  assert.equal(estimateTempo([half, half], sr).alternative, null);
  assert.equal(estimateKey([half, half], sr).key, null);
});

test("a zero-length data chunk followed by LIST is empty; a streamed zero size is not", () => {
  const pcm = encodeWav([new Float32Array(4800).fill(0.25)], 48000, 16);
  // Empty data chunk, then a LIST chunk.
  const list = Buffer.concat([Buffer.from("LIST"), Buffer.from([4, 0, 0, 0]), Buffer.from("INFO")]);
  const head = Buffer.from(pcm.subarray(0, 44));
  head.writeUInt32LE(0, 40);
  const empty = Buffer.concat([head, list]);
  empty.writeUInt32LE(empty.length - 8, 4);
  const emptyFile = join(dir, "empty-data-list.wav");
  writeFileSync(emptyFile, empty);
  assert.equal(readWavHeader(emptyFile)?.frames, 0);
  // Streamed: data size 0 but the samples follow directly.
  const streamed = Buffer.from(pcm);
  streamed.writeUInt32LE(0, 40);
  const streamedFile = join(dir, "streamed-zero.wav");
  writeFileSync(streamedFile, streamed);
  assert.equal(readWavHeader(streamedFile)?.frames, 4800);
  assert.equal(decodeAudioFile(streamedFile).channels[0].length, 4800);
});

test("tempo explains why it is unavailable", () => {
  const sr = 48000;
  const report = (seconds: number) => formatAnalyze(analyzePcm([new Float32Array(sr * seconds)], sr, { file: "x.wav" }));
  assert.match(report(2), /tempo\s+unavailable \(clip shorter than 4 s\)/);
  assert.match(report(6), /tempo\s+unavailable \(no steady onsets to measure\)/);
});

test("CLI audio formatters strip terminal escape sequences and BiDi controls from filenames", () => {
  const evil = "\x1b]52;c;ZGF0YQ==\x07\u202ebass.wav";
  const a = formatAnalyze(analyzePcm([new Float32Array(8000)], 8000, { file: evil }));
  const d = formatDescribe({
    ok: true, file: evil, durationSec: 5, bpm: 120, bpmConfidence: 0.9, key: "C minor", keyConfidence: 0.9,
    lufs: -14, sections: [], energySparkline: "▁", summary: "ok",
  });
  const p = formatPhone({
    ok: true, input: evil, out: evil, profile: "iphone", description: "desc", inputLufs: -14, outputLufs: -14,
    outputTruePeakDb: -1, compressorDb: 0, limiterDb: 0, energyKept: 0.5, bands: [], notes: [],
  });
  for (const out of [a, d, p]) {
    assert.equal(out.includes("\x1b"), false, "ESC must be stripped from CLI formatter output");
    assert.equal(out.includes("\x07"), false, "BEL must be stripped from CLI formatter output");
    assert.equal(out.includes("\u202e"), false, "BiDi override must be stripped from CLI formatter output");
  }
});
