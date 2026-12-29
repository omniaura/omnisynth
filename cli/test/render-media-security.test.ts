// Regression tests for CLI render-page trust boundary, WAV/DSP DoS bounds,
// mix-chain/Tone song validation, Gemini endpoint validation, and prototype-key guards.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { estimateEncodedAudioSamples } from "../../shared/audio-budget.ts";
import { inspectSvgPayload } from "../../shared/graphics-budget.ts";
import type { SongFile } from "../../src/engine/engine.ts";
import { analyzePcm, decodeAudioFile, FFMPEG_ALLOWED_INPUT_FORMATS, readWavHeader } from "../analyze.ts";
import { fetchChannels, type RenderHost, type RenderPage } from "../browser.ts";
import { integratedLoudness, limit, MAX_LOUDNESS_BLOCKS } from "../dsp.ts";
import { buildEvaluatorScript, isAllowedRenderRequestUrl } from "../electron-host.ts";
import { writeOutputFileAtomic } from "../fs-safe.ts";
import { encodeClip, parseCritique, readGeminiKey, validateGeminiBase } from "../listen.ts";
import { main as cliMain } from "../main.ts";
import { eqFilters, exciter, master, multiband } from "../master.ts";
import { mixcheck, stemPaths } from "../mixcheck.ts";
import { directiveMix, parseMixConfig } from "../mixchain.ts";
import { estimateTempo } from "../music-features.ts";
import { phoneCommand, phoneProfile } from "../phone.ts";
import {
  checkStrudel,
  directiveIntent,
  directiveMeter,
  loadInput,
  renderInput,
  songLength,
  stemPath,
  validateCheckReport,
  validateSong,
  validateStrudelResult,
  validateToneResult,
  withSongTempo,
  withWatchdog,
} from "../render.ts";
import { resolveBanks } from "../samples.ts";
import {
  butterworthQs,
  detectOnsets,
  loudnessStats,
  MAX_LOUDNESS_STEPS,
  MAX_RMS_ENVELOPE_STEPS,
  MAX_SPECTRAL_FRAMES,
  rmsEnvelope,
  spectralFrames,
  windowGrid,
} from "../spectrum.ts";
import { decodeWav, encodeWav } from "../wav.ts";
import { assertMode } from "./helpers/platform.ts";

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeFakeHost(handlers: {
  renderStrudel?: (arg: Record<string, unknown>) => unknown;
  renderTone?: (arg: Record<string, unknown>) => unknown;
  check?: (arg: Record<string, unknown>) => unknown;
  chunk?: (id: string, channel: number, start: number, length: number) => unknown;
  release?: (id: string) => unknown;
  recover?: () => Promise<void>;
}): RenderHost {
  const dispatch = (method: string, args: unknown[]) => {
    if (method === "renderStrudel") return handlers.renderStrudel ? handlers.renderStrudel(args[0] as Record<string, unknown>) : { ok: false, error: "unhandled", logs: [] };
    if (method === "renderTone") return handlers.renderTone ? handlers.renderTone(args[0] as Record<string, unknown>) : { ok: false, error: "unhandled", logs: [] };
    if (method === "check") return handlers.check ? handlers.check(args[0] as Record<string, unknown>) : { ok: false, error: "unhandled", logs: [] };
    if (method === "chunk") {
      const [id, ch, start, len] = args as [string, number, number, number];
      if (handlers.chunk) return handlers.chunk(id, ch, start, len);
      return Buffer.from(new Float32Array(len).buffer).toString("base64");
    }
    if (method === "release") return handlers.release ? handlers.release(args[0] as string) : undefined;
    throw new Error(`unexpected render method: ${method}`);
  };
  const page: RenderPage = {
    evaluate: (async (fn: unknown, arg?: unknown) => {
      const src = String(fn);
      if (src.includes("omnisynthRender.invoke")) {
        const [, method, args] = arg as [string, string, unknown[]];
        return dispatch(method, args);
      }
      if (src.includes("renderStrudel")) return dispatch("renderStrudel", [arg]);
      if (src.includes("renderTone")) return dispatch("renderTone", [arg]);
      if (src.includes(".check(")) return dispatch("check", [arg]);
      if (src.includes(".chunk(")) return dispatch("chunk", arg as unknown[]);
      if (src.includes(".release(")) return dispatch("release", [arg]);
      throw new Error(`unexpected evaluate call: ${src}`);
    }) as RenderPage["evaluate"],
  };
  return {
    page,
    stats: { hits: 0, misses: 0, failures: [], cacheWarnings: [] },
    async fresh() {
      return page;
    },
    async recover() {
      await handlers.recover?.();
    },
    async close() {},
  };
}

function buildRawWav(opts: { channels: number; sampleRate: number; bitDepth: number; frames: number; format?: number }): Uint8Array {
  const bytesPerSample = opts.bitDepth / 8;
  const blockAlign = opts.channels * bytesPerSample;
  const dataBytes = opts.frames * blockAlign;
  const buf = new Uint8Array(44 + dataBytes);
  const view = new DataView(buf.buffer);
  const ascii = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) buf[o + i] = s.charCodeAt(i);
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, opts.format ?? 1, true);
  view.setUint16(22, opts.channels, true);
  view.setUint32(24, opts.sampleRate, true);
  view.setUint32(28, (opts.sampleRate * blockAlign) >>> 0, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, opts.bitDepth, true);
  ascii(36, "data");
  view.setUint32(40, dataBytes, true);
  return buf;
}

// ---------------------------------------------------------------- render-page trust boundary

test("stemPath rejects traversal strings, negative, non-integer, and out-of-range orbits", () => {
  assert.equal(stemPath("/tmp/out/track.wav", 0), join("/tmp/out", "track.orbit0.wav"));
  assert.equal(stemPath("/tmp/out/track.wav", 255), join("/tmp/out", "track.orbit255.wav"));
  for (const bad of [-1, 1.5, NaN, Infinity, 256, "/../../../escaped", "../x", "1/../../evil"]) {
    assert.throws(() => stemPath("/tmp/out/track.wav", bad as unknown as number), /invalid stem orbit/);
  }
});

test("renderInput --stems rejects spoofed traversal orbits from render page without writing outside output dir", async () => {
  const root = makeTempDir("omnisynth-sec-orbit-");
  const outDir = join(root, "sub", "out");
  mkdirSync(outDir, { recursive: true });
  const outWav = join(outDir, "track.wav");
  const escapedWav = join(root, "ESCAPED_OUTSIDE_OUTDIR.wav");
  try {
    const host = makeFakeHost({
      renderStrudel: () => ({
        ok: true,
        error: null,
        cps: 0.5,
        seconds: 1,
        start: 0,
        cycles: 0.5,
        events: 1,
        orbits: ["/../../../ESCAPED_OUTSIDE_OUTDIR"],
        maxPolyphony: null,
        stolenVoices: 0,
        skippedVoices: 0,
        frames: 4800,
        logs: [],
      }),
    });
    await assert.rejects(
      () => renderInput({ kind: "strudel", code: 's("sbd")', source: "evil.strudel" }, { out: outWav, stems: true, host }),
      /invalid orbit/,
    );
    assert.equal(existsSync(escapedWav), false, "must not write escaped stem outside output dir");
    assert.equal(existsSync(outWav), false, "must reject before writing output wav");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("validateStrudelResult, validateToneResult, and validateCheckReport reject spoofed render-page responses", () => {
  assert.throws(() => validateStrudelResult(null, 48000), /invalid Strudel result/);
  assert.throws(() => validateStrudelResult({ ok: true, frames: 0, cps: 0.5, seconds: 1, orbits: [1] }, 48000), /invalid frame count/);
  assert.throws(() => validateStrudelResult({ ok: true, frames: 1e9, cps: 0.5, seconds: 1, orbits: [1] }, 48000), /invalid frame count/);
  assert.throws(() => validateStrudelResult({ ok: true, frames: 4800, cps: 0, seconds: 1, orbits: [1] }, 48000), /invalid cps/);
  assert.throws(() => validateStrudelResult({ ok: true, frames: 4800, cps: 1e6, seconds: 1, orbits: [1] }, 48000), /invalid cps/);
  assert.throws(() => validateStrudelResult({ ok: true, frames: 4800, cps: 0.5, seconds: 10_000, orbits: [1] }, 48000), /invalid duration/);
  assert.throws(
    () => validateStrudelResult({ ok: true, frames: 4800, cps: 0.5, seconds: 1, orbits: Array.from({ length: 65 }, (_, i) => i) }, 48000),
    /exceeding maximum of 64/,
  );
  assert.throws(() => validateToneResult({ ok: true, frames: -10 }, 48000), /invalid Tone frame count/);
  assert.throws(() => validateToneResult({ ok: true, frames: 1e9 }, 48000), /invalid Tone frame count/);
  assert.throws(() => validateCheckReport("bad"), /invalid result object/);
  assert.throws(() => validateCheckReport({ ok: true, error: null, orbits: ["../evil"] }), /invalid orbit/);

  const parsedCheck = validateCheckReport(
    JSON.parse('{"ok":true,"error":null,"cps":0.5,"orbits":[2,1,2],"sounds":{"__proto__":{"events":1,"type":"synth"},"sbd":{"events":4,"type":"sample"}}}'),
  );
  assert.deepEqual(parsedCheck.orbits, [1, 2]);
  assert.equal(Object.hasOwn(parsedCheck.sounds!, "__proto__"), false);
  assert.deepEqual(parsedCheck.sounds!.sbd, { events: 4, type: "sample" });
});

test("checkStrudel rejects spoofed render-page report", async () => {
  const host = makeFakeHost({
    check: () => ({ ok: true, error: null, orbits: ["../escape"] }),
  });
  await assert.rejects(() => checkStrudel('s("sbd")', { host }), /invalid orbit/);
});

test("fetchChannels rejects bad frame counts, non-string chunks, and misaligned chunk lengths", async () => {
  const host = makeFakeHost({
    chunk: () => 12345,
  });
  await assert.rejects(() => fetchChannels(host.page, "main", -1), /invalid frame count/);
  await assert.rejects(() => fetchChannels(host.page, "main", 250_000_000), /invalid frame count/);
  await assert.rejects(() => fetchChannels(host.page, "main", 16), /non-string audio chunk/);

  const wrongLenHost = makeFakeHost({
    chunk: () => Buffer.alloc(4).toString("base64"), // 1 float instead of 16
  });
  await assert.rejects(() => fetchChannels(wrongLenHost.page, "main", 16), /byte length mismatch/);

  // Non-finite (+/-Infinity, NaN) and extreme float32 samples from an untrusted render page must be sanitized at the boundary.
  const badF32 = new Float32Array([Infinity, -Infinity, Number.NaN, 0.5, 1e30, -1e30]);
  const badB64 = Buffer.from(badF32.buffer).toString("base64");
  const badSamplesHost = makeFakeHost({ chunk: () => badB64 });
  const sanitized = await fetchChannels(badSamplesHost.page, "main", badF32.length);
  assert.equal(sanitized.length, 2);
  for (const ch of sanitized) {
    assert.equal(ch[0], 0, "Infinity sample must map to 0");
    assert.equal(ch[1], 0, "-Infinity sample must map to 0");
    assert.equal(ch[2], 0, "NaN sample must map to 0");
    assert.equal(ch[3], 0.5, "normal sample must be preserved");
    assert.ok(Number.isFinite(ch[4]) && ch[4] <= 1e12, "extreme positive float must be clamped");
    assert.ok(Number.isFinite(ch[5]) && ch[5] >= -1e12, "extreme negative float must be clamped");
  }
});

test("renderInput rejects out-of-bounds CLI options and safely ignores tampered stale stem manifests", async () => {
  const root = makeTempDir("omnisynth-sec-manifest-");
  const outWav = join(root, "track.wav");
  const outsideFile = join(root, "keep.wav");
  writeFileSync(outsideFile, "precious");
  // Tampered manifest attempting invalid orbit deletion
  writeFileSync(
    join(root, "track.stems.json"),
    JSON.stringify({ stems: [{ orbit: -1, file: "keep.wav" }, { orbit: "../keep", file: "keep.wav" }] }),
  );
  try {
    const host = makeFakeHost({
      renderStrudel: () => ({
        ok: true,
        error: null,
        cps: 0.5,
        seconds: 0.1,
        start: 0,
        cycles: 0.05,
        events: 1,
        orbits: [1],
        maxPolyphony: null,
        stolenVoices: 0,
        skippedVoices: 0,
        frames: 4800,
        logs: [],
      }),
    });
    await assert.rejects(() => renderInput({ kind: "strudel", code: 's("sbd")', source: "t.strudel" }, { out: outWav, seconds: 99999, host }), /--seconds/);
    await assert.rejects(() => renderInput({ kind: "strudel", code: 's("sbd")', source: "t.strudel" }, { out: outWav, seconds: 3600, sampleRate: 192000, host }), /stereo frames/);
    await assert.rejects(() => renderInput({ kind: "strudel", code: 's("sbd")', source: "t.strudel" }, { out: outWav, start: 4, seconds: 1046, sampleRate: 192000, host }), /stereo frames/);
    const maxLenCheck = await renderInput(
      { kind: "strudel", code: 's("sbd")', source: "t.strudel" },
      { out: outWav, start: 4, seconds: 3600, tail: 120, sampleRate: 48000, host: makeFakeHost({ renderStrudel: () => ({ ok: false, error: "reached-page", logs: [] }) }) },
    );
    assert.equal(maxLenCheck.error, "reached-page", "48 kHz 3600s + 120s tail + 4s pre-roll fits both page and output frame budgets");
    await assert.rejects(() => renderInput({ kind: "strudel", code: 's("sbd")', source: "t.strudel" }, { out: outWav, tail: 999, host }), /--tail/);
    await assert.rejects(() => renderInput({ kind: "strudel", code: 's("sbd")', source: "t.strudel" }, { out: outWav, bpm: 0, host }), /--bpm/);
    await assert.rejects(() => renderInput({ kind: "strudel", code: 's("sbd")', source: "t.strudel" }, { out: outWav, monoBelow: 30000, sampleRate: 48000, host }), /--mono-below/);

    const ok = await renderInput({ kind: "strudel", code: 's("sbd")', source: "t.strudel" }, { out: outWav, seconds: 0.1, host });
    assert.equal(ok.ok, true);
    assert.equal(existsSync(outsideFile), true, "tampered stale manifest must not delete unrelated file");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- crafted WAV & DSP DoS bounds

test("decodeWav, encodeWav, readWavHeader, and decodeAudioFile reject crafted sample rates, channel counts, and directories", () => {
  const tinyRate = buildRawWav({ channels: 1, sampleRate: 4, bitDepth: 16, frames: 4 });
  assert.throws(() => decodeWav(tinyRate), /unsupported sample rate 4 Hz/);

  const hugeRate = buildRawWav({ channels: 1, sampleRate: 4_000_000, bitDepth: 16, frames: 4 });
  assert.throws(() => decodeWav(hugeRate), /unsupported sample rate 4000000 Hz/);

  const hugeChannels = buildRawWav({ channels: 65535, sampleRate: 48000, bitDepth: 16, frames: 0 });
  assert.throws(() => decodeWav(hugeChannels), /unsupported channel count 65535/);

  assert.throws(() => encodeWav(Array.from({ length: 65 }, () => new Float32Array(4)), 48000, 16), /too many channels/);
  assert.throws(() => encodeWav([new Float32Array(4)], 48000, 12 as never), /unsupported bit depth/);
  assert.throws(() => encodeWav([new Float32Array(4)], 500, 16), /bad sample rate/);
  assert.throws(() => encodeWav([new Float32Array(4)], 1_000_000, 16), /bad sample rate/);

  // decodeWav honors caller-configured byte limits while keeping the 1.5 GiB default
  const validWav = encodeWav([new Float32Array(100)], 48000, 16);
  assert.equal(decodeWav(validWav).channels[0].length, 100);
  assert.throws(() => decodeWav(validWav, 200), /exceeding maximum 200/);
  assert.equal(decodeWav(validWav, 400).channels[0].length, 100);

  const dir = makeTempDir("omnisynth-sec-wav-");
  try {
    assert.equal(readWavHeader(dir), null);
    assert.throws(() => decodeAudioFile(dir), /not a regular file/);

    const badRatePath = join(dir, "tiny-rate.wav");
    writeFileSync(badRatePath, tinyRate);
    assert.throws(() => decodeAudioFile(badRatePath), /unsupported WAV sample rate/);

    const badChPath = join(dir, "huge-ch.wav");
    writeFileSync(badChPath, hugeChannels);
    assert.throws(() => decodeAudioFile(badChPath), /unsupported WAV channel count/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("DSP functions stay bounded and do not hang or throw RangeError on degenerate sample rates or windows", () => {
  const x = new Float32Array([0.1, -0.2, 0.3, -0.1, 0.05, -0.05, 0.2, -0.2]);
  assert.equal(Number.isNaN(integratedLoudness([x], 4)), false);
  assert.equal(integratedLoudness([x], 0), -Infinity);
  const stats = loudnessStats([x], 4);
  assert.equal(typeof stats.integratedLufs, "number");
  const mb = multiband([Float32Array.from(x)], 4, { ratio: 2 });
  assert.equal(mb.bandGains.stepSamples, 1);
  const lim = limit([Float32Array.from(x)], 4, -1);
  assert.equal(typeof lim, "number");
  const grid = windowGrid(60, { windowSec: 0.001 });
  assert.ok(grid.seconds >= 0.05);
  assert.equal(grid.windows.length, 1200);
  assert.throws(() => windowGrid(6000, { windowSec: 0.05 }), /exceeds maximum of 50000 windows/);
  assert.throws(() => windowGrid(60000, { bpm: 600, meter: [1, 4] }), /exceeds maximum of 50000 windows/);
  assert.throws(() => butterworthQs(1_000_000_000), /order must be/);
  assert.throws(() => butterworthQs(0), /order must be/);
});

// ---------------------------------------------------------------- mixchain, Tone song, listen, prototype-key guards

test("mix-chain parsing and master DSP reject unbounded EQ order, band counts, exciter/compressor bounds, and orbit indices", () => {
  assert.throws(() => directiveMix('// @mix {"master":{"eq":[{"type":"hpf","hz":100,"order":1000000000}]}}'), /order must be between 1 and 16/);
  assert.throws(
    () => parseMixConfig({ master: { eq: Array.from({ length: 33 }, () => ({ type: "peak", hz: 1000, db: 1 })) } }),
    /exceeds maximum of 32/,
  );
  assert.throws(
    () => parseMixConfig({ master: { hpf: 80, eq: Array.from({ length: 32 }, () => ({ type: "peak", hz: 1000, db: 1 })) } }),
    /exceeds maximum of 32/,
  );
  assert.equal(
    parseMixConfig({ master: { hpf: 80, eq: Array.from({ length: 31 }, () => ({ type: "peak", hz: 1000, db: 1 })) } }).master?.eq?.length,
    31,
  );
  assert.throws(() => parseMixConfig({ master: { eq: [{ type: "peak", hz: 1000, db: 100 }] } }), /db must be between -48 and 48/);
  assert.throws(() => parseMixConfig({ master: { eq: [{ type: "peak", hz: 1000, q: 0.001 }] } }), /q must be between 0\.05 and 100/);
  assert.throws(() => parseMixConfig({ master: { exciter: { from: 200, to: 100 } } }), /to must be above from/);
  assert.throws(() => parseMixConfig({ master: { exciter: { lo: 1200, hi: 200 } } }), /hi must be above lo/);
  assert.throws(() => parseMixConfig({ master: { compress: { thresholdDb: -12, ratio: 500 } } }), /ratio in 1\.\.100/);
  assert.throws(() => parseMixConfig({ master: { monoBelow: -50 } }), /monoBelow must be >= 0/);
  assert.throws(() => parseMixConfig({ orbits: { "256": { gain: -1 } } }), /between 0 and 255/);
  assert.throws(() => parseMixConfig({ orbits: { "01": { gain: -1 }, "1": { gain: -2 } } }), /duplicate orbit number/);
  assert.throws(
    () => parseMixConfig({ orbits: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [String(i), { gain: -1 }])) }),
    /exceeds maximum of 64/,
  );
  assert.throws(() => eqFilters([{ type: "hpf", hz: 100, order: 1e9 }], 48000), /order must be/);
  assert.throws(() => exciter([new Float32Array(256)], 48000, { from: 200, to: 100 }), /0 < from < to/);
});

test("songLength, withSongTempo, validateSong, and loadInput reject malformed/unbounded songs and unsafe customPatches", () => {
  const baseSong: SongFile = {
    version: 3,
    timestamp: 0,
    bpm: 120,
    timeSignature: [4, 4],
    key: "C",
    scale: "minor",
    tracks: [{ id: "t1", name: "Kick", instrument: "kick", volume: 0, pattern: { notes: [{ note: "C2" }], subdivision: "16n" } }],
    sections: [],
    arrangement: [],
    customPatches: [],
  };
  assert.throws(() => songLength({ ...baseSong, bpm: 0 }), /bpm must be between 40 and 300/);
  assert.throws(() => songLength({ ...baseSong, bpm: 30 }), /bpm must be between 40 and 300/);
  assert.throws(() => songLength({ ...baseSong, bpm: 500 }), /bpm must be between 40 and 300/);
  assert.throws(
    () => songLength({ ...baseSong, sections: [{ id: "a", name: "A", bars: 300, trackPatterns: {} }], arrangement: ["a"] }),
    /bars must be an integer between 1 and 256/,
  );
  assert.throws(
    () => songLength({ ...baseSong, sections: [{ id: "a", name: "A", bars: 1, trackPatterns: {} }], arrangement: Array.from({ length: 300 }, () => "a") }),
    /arrangement exceeds maximum/,
  );
  assert.throws(() => withSongTempo(baseSong, 0), /bpm must be between 40 and 300/);
  assert.throws(() => withSongTempo(baseSong, 35), /bpm must be between 40 and 300/);
  assert.throws(() => withSongTempo(baseSong, 500), /bpm must be between 40 and 300/);
  assert.equal(validateSong(withSongTempo(baseSong, 40), ["kick"]).ok, true);
  assert.equal(validateSong(withSongTempo(baseSong, 300), ["kick"]).ok, true);
  assert.equal(validateSong({ ...baseSong, bpm: 30 }, ["kick"]).ok, false);
  assert.equal(validateSong({ ...baseSong, bpm: 301 }, ["kick"]).ok, false);

  const evilPatch = validateSong(
    { ...baseSong, customPatches: [{ id: "evil", type: "Player" as never, options: {} }] },
    ["kick"],
  );
  assert.equal(evilPatch.ok, false);
  assert.ok(evilPatch.errors.some((e) => /unsupported synth type "Player"/.test(e)));

  const protoPatch = validateSong(
    { ...baseSong, customPatches: [{ id: "__proto__", type: "Synth", options: {} }] },
    ["kick"],
  );
  assert.equal(protoPatch.ok, false);
  assert.ok(protoPatch.errors.some((e) => /invalid patch id/.test(e)));

  const overrideBuiltin = validateSong(
    { ...baseSong, customPatches: [{ id: "kick", type: "Synth", options: {} }] },
    ["kick"],
  );
  assert.equal(overrideBuiltin.ok, false);
  assert.ok(overrideBuiltin.errors.some((e) => /cannot override built-in instrument/.test(e)));

  const libraryTrack = { ...baseSong.tracks[0], instrument: "kick-909" };
  assert.equal(validateSong({ ...baseSong, tracks: [libraryTrack] }, []).ok, true);
  const shadow = validateSong({ ...baseSong, customPatches: [{ id: "kick-909", type: "Synth", options: {} }] }, []);
  assert.ok(shadow.errors.some(e => e.includes("cannot override built-in instrument")));
  // Two preset effects plus two track effects per kick cross the 192-effect limit at 49 tracks.
  const dense = Array.from({ length: 49 }, (_, i) => ({
    ...libraryTrack, id: "kick" + i, fx: [{ type: "compressor" }, { type: "compressor" }],
  }));
  assert.ok(validateSong({ ...baseSong, tracks: dense }, ["kick-909"]).errors.some(e => e.includes("live effects (196)")));

  const floodedTrackPatterns: Record<string, Array<{ hit: boolean }>> = {};
  for (let i = 0; i < 200; i++) floodedTrackPatterns[`ghost_${i}`] = [{ hit: true }];
  const floodedSection = validateSong(
    { ...baseSong, sections: [{ id: "s1", name: "S1", bars: 4, trackPatterns: floodedTrackPatterns }], arrangement: ["s1"] },
    ["kick"],
  );
  assert.equal(floodedSection.ok, false);
  assert.ok(floodedSection.errors.some((e) => /trackPatterns exceeds maximum/.test(e)));

  const dir = makeTempDir("omnisynth-sec-load-");
  try {
    assert.throws(() => loadInput(dir), /not a regular file/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("validateGeminiBase and readGeminiKey enforce transport and key-file safety", () => {
  assert.equal(validateGeminiBase(undefined), "https://generativelanguage.googleapis.com");
  assert.equal(validateGeminiBase("https://api.example.com/v1/"), "https://api.example.com/v1");
  assert.equal(validateGeminiBase("http://127.0.0.1:18080/test/"), "http://127.0.0.1:18080/test");
  assert.equal(validateGeminiBase("http://localhost:8080"), "http://localhost:8080");
  assert.equal(validateGeminiBase("http://[::1]:8080"), "http://[::1]:8080");

  assert.throws(() => validateGeminiBase("http://evil.example.com"), /must use https:\/\//);
  assert.throws(() => validateGeminiBase("https://user:pass@generativelanguage.googleapis.com"), /embedded credentials/);
  assert.throws(() => validateGeminiBase("https://generativelanguage.googleapis.com?foo=bar"), /query parameters or fragments/);
  assert.throws(() => validateGeminiBase("https://generativelanguage.googleapis.com#frag"), /query parameters or fragments/);
  assert.throws(() => validateGeminiBase("file:///etc/passwd"), /must use https:\/\//);

  const dir = makeTempDir("omnisynth-sec-key-");
  try {
    assert.throws(() => readGeminiKey(dir), /not a regular file/);
    const bigKey = join(dir, "big.key");
    writeFileSync(bigKey, "x".repeat(5000));
    assert.throws(() => readGeminiKey(bigKey), /exceeds maximum key file size/);
    const validKey = join(dir, "ok.key");
    const token = ["AIza", "FakeTest", "Key12345"].join("");
    writeFileSync(validKey, `${token}\n`);
    assert.equal(readGeminiKey(validKey), token);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI lookups reject Object.prototype property names cleanly", () => {
  assert.throws(() => phoneProfile("toString"), /unknown phone profile "toString"/);
  assert.throws(() => phoneProfile("__proto__"), /unknown phone profile "__proto__"/);
  assert.throws(() => resolveBanks(["toString"]), /unknown sample bank "toString"/);
  assert.throws(() => resolveBanks(["constructor"]), /unknown sample bank "constructor"/);

  try {
    execFileSync(process.execPath, [resolve("cli/omnisynth.mjs"), "constructor"], { encoding: "utf8", stdio: "pipe" });
    assert.fail("expected non-zero exit for unknown command constructor");
  } catch (err) {
    const e = err as { status?: number; stderr?: string };
    assert.equal(e.status, 2);
    assert.match(e.stderr ?? "", /unknown command "constructor"/);
  }
});

test("CLI args parser blocks prototype flag names and non-finite numbers", async () => {
  const { ArgError, parseArgs } = await import("../args.ts");
  const specs = { out: { type: "string" as const }, bpm: { type: "number" as const }, stems: { type: "boolean" as const } };
  assert.throws(() => parseArgs(["--toString", "evil"], specs), ArgError);
  assert.throws(() => parseArgs(["--constructor", "evil"], specs), ArgError);
  assert.throws(() => parseArgs(["--__proto__", "evil"], specs), ArgError);
  assert.throws(() => parseArgs(["--no-toString"], specs), ArgError);
  assert.throws(() => parseArgs(["--bpm", "1e999"], specs), /finite number/);
  assert.throws(() => parseArgs(["--bpm", "-1e999"], specs), /finite number/);
});

test("mixcheck stemPaths blocks escaping manifests/globs, caps stem count, and prevents prototype collisions", async () => {
  const { MAX_STEMS, MAX_STEMS_MANIFEST_BYTES, mixcheck, parseLabels, parseRoles, stemPaths } = await import("../mixcheck.ts");
  const { mkdirSync, symlinkSync } = await import("node:fs");
  const dir = makeTempDir("omnisynth-stems-p7-");
  try {
    const stemsDir = join(dir, "stems");
    const outsideDir = join(dir, "outside");
    mkdirSync(stemsDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    // 1. Prototype-named stem (constructor.wav) must keep string name and auto-detected role.
    writeFileSync(join(stemsDir, "constructor.wav"), "dummy");
    const labels = parseLabels([]);
    const roles = parseRoles([]);
    const list1 = stemPaths([stemsDir], join(stemsDir, "mix.wav"), labels);
    assert.equal(list1.length, 1);
    assert.equal(list1[0].name, "constructor");
    assert.equal(typeof list1[0].name, "string");

    const sr = 8000;
    const tone = Float32Array.from({ length: sr * 2 }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 220 * i) / sr));
    const rep = mixcheck(
      { name: "mix.wav", path: "mix.wav", channels: [tone], sampleRate: sr },
      { stems: [{ name: "constructor", path: "constructor.wav", channels: [tone], sampleRate: sr }], roles },
    );
    assert.equal(rep.stems?.[0].roleFrom, "auto");
    assert.equal(typeof rep.stems?.[0].role, "string");

    // 2. Directory glob mode rejects symlinks escaping stems directory.
    const outsideWav = join(outsideDir, "secret.wav");
    writeFileSync(outsideWav, "outside");
    symlinkSync(outsideWav, join(stemsDir, "escape.wav"));
    assert.throws(() => stemPaths([stemsDir], join(stemsDir, "mix.wav")), /escapes stems directory/);
    rmSync(join(stemsDir, "escape.wav"));

    // 3. Manifest mode rejects symlinked .stems.json escaping stems directory.
    const outsideManifest = join(outsideDir, "evil.json");
    writeFileSync(outsideManifest, JSON.stringify({ stems: [], intent: ["LEAKED"] }));
    symlinkSync(outsideManifest, join(stemsDir, "mix.stems.json"));
    assert.throws(() => stemPaths([stemsDir], join(stemsDir, "mix.wav")), /manifest escapes stems directory/);
    rmSync(join(stemsDir, "mix.stems.json"));

    // 4. Manifest mode rejects oversized manifest and excessive stem counts.
    writeFileSync(join(stemsDir, "mix.stems.json"), JSON.stringify({ stems: Array.from({ length: MAX_STEMS + 1 }, () => ({ file: "constructor.wav" })) }));
    assert.throws(() => stemPaths([stemsDir], join(stemsDir, "mix.wav")), /maximum/);
    writeFileSync(join(stemsDir, "mix.stems.json"), " ".repeat(MAX_STEMS_MANIFEST_BYTES + 16));
    assert.throws(() => stemPaths([stemsDir], join(stemsDir, "mix.wav")), /exceeds/);
    rmSync(join(stemsDir, "mix.stems.json"));

    if (process.platform === "darwin" || process.platform === "linux") {
      execFileSync("mkfifo", [join(stemsDir, "mix.stems.json")]);
      assert.throws(() => stemPaths([stemsDir], join(stemsDir, "mix.wav")), /not a regular file/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI DSP bounds prevent quadratic stalls, NaN at low sample rates, and extreme loudness targets", async () => {
  const { bassHarmonicSupport, mixcheck } = await import("../mixcheck.ts");
  const { describePcm } = await import("../describe.ts");
  const { estimateKey, estimateTempo } = await import("../music-features.ts");
  const { perWindow, windowGrid } = await import("../spectrum.ts");
  const { normalizeLoudness } = await import("../dsp.ts");
  const { master } = await import("../master.ts");

  // 1. bassHarmonicSupport on valid 1000 Hz WAV never returns NaN.
  const lowSr = 1000;
  const bass = Float32Array.from({ length: lowSr * 30 }, (_, i) => Math.sin((2 * Math.PI * 80 * i) / lowSr) + 0.3 * Math.sin((2 * Math.PI * 320 * i) / lowSr));
  const support = bassHarmonicSupport(bass, lowSr);
  assert.ok(support === null || Number.isFinite(support), `expected finite or null, got ${String(support)}`);

  // 2. perWindow scales linearly across 12,000 windows × 14,000 frames.
  const grid = windowGrid(600, { windowSec: 0.05 });
  const frames = Array.from({ length: 14_000 }, () => new Float64Array(6));
  const t0 = performance.now();
  perWindow(frames, 2048 / 48000, 4096 / 48000, grid);
  assert.ok(performance.now() - t0 < 500, "perWindow should complete quickly");

  // 3. Invalid sample rates rejected cleanly without infinite loops or NaN.
  assert.throws(() => mixcheck({ name: "bad.wav", path: "bad.wav", channels: [new Float32Array(128)], sampleRate: 0 }), /invalid sample rate/);
  assert.throws(() => describePcm([new Float32Array(128)], 0), /invalid sample rate/);
  assert.equal(estimateTempo([new Float32Array(4096)], 0).bpm, null);
  assert.equal(estimateKey([new Float32Array(4096)], 0).key, null);

  // 4. normalizeLoudness and master reject out-of-range LUFS/ceiling targets.
  const sr = 8000;
  const tone = Float32Array.from({ length: sr * 2 }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 440 * i) / sr));
  assert.throws(() => normalizeLoudness([Float32Array.from(tone)], sr, 1000, -1), /targetLufs/);
  assert.throws(() => normalizeLoudness([Float32Array.from(tone)], sr, -14, -100), /ceilingDb/);
  assert.throws(() => master([Float32Array.from(tone)], sr, { lufs: 500 }), /lufs/);
  assert.throws(() => master([Float32Array.from(tone)], sr, { ceilingDb: -100 }), /ceilingDb/);

  // 5. CLI compose validates --normalize before invoking paid Producer turns.
  try {
    execFileSync(process.execPath, [resolve("cli/omnisynth.mjs"), "compose", "test beat", "--out", "out.strudel", "--normalize", "100"], { encoding: "utf8", stdio: "pipe" });
    assert.fail("expected non-zero exit for invalid compose --normalize");
  } catch (err) {
    const e = err as { status?: number; stderr?: string };
    assert.equal(e.status, 2);
    assert.match(e.stderr ?? "", /--normalize must be between -70 and 0 LUFS/);
  }
});

test("chordSymbols and lintStrudel run in linear time on pathological Strudel inputs", async () => {
  const { chordSymbols, lintStrudel } = await import("../render.ts");

  // Legitimate chord resolution (literal and variable definition) and cap at 256.
  assert.deepEqual(chordSymbols('const prog = "Cm7 Fm9 G7alt"; chord(prog); chord("Eb^7")'), ["Eb^7", "Cm7", "Fm9", "G7alt"]);
  const manyChords = `chord("${Array.from({ length: 400 }, (_, i) => `C${i + 1}`).join(" ")}")`;
  assert.equal(chordSymbols(manyChords).length, 256);

  // Pathological 50k chord(a); repeats must not exhibit O(N^2) slowdown.
  const chordStart = performance.now();
  const chordRes = chordSymbols("chord(a);".repeat(50_000));
  assert.deepEqual(chordRes, []);
  assert.ok(performance.now() - chordStart < 500, "chordSymbols must run in linear time");

  // Legitimate lint hints remain intact (including Euclidean parentheses inside quoted mini-notation).
  assert.ok(lintStrudel('note("c3 e3").add(12)').some((h) => h.includes("does not transpose")));
  assert.ok(lintStrudel('note("c3(3,8)").add(12)').some((h) => h.includes("does not transpose")));
  assert.ok(lintStrudel('chord("Cm7").voicing().mask("1 0")').some((h) => h.includes(".mask()")));
  assert.ok(lintStrudel('s("gm_piano(3,8)").shape(0.5)').some((h) => h.includes("gm_* soundfont")));
  assert.equal(lintStrudel('note("c3"); n("0").add(12)').some((h) => h.includes("does not transpose")), false);

  // Pathological ReDoS inputs (repeated anchors with no matching suffix, and unclosed parens).
  const lintPayload = [
    'note("a") '.repeat(20_000),
    'note("a '.repeat(20_000),
    "voicing() ".repeat(20_000),
    's("gm_a") '.repeat(20_000),
    's("gm_a '.repeat(20_000),
  ].join("\n");
  const lintStart = performance.now();
  const lintRes = lintStrudel(lintPayload);
  assert.deepEqual(lintRes, []);
  assert.ok(performance.now() - lintStart < 500, "lintStrudel must run in linear time");
});

test("Tone song helpers, loadInput, checkStrudel isolation, and stale stem cleanup handle malformed inputs safely", async () => {
  const { readFileSync, symlinkSync } = await import("node:fs");
  const { withSongMeter } = await import("../render.ts");
  const { initScript } = await import("../browser.ts");

  const baseSong: SongFile = {
    version: 3,
    timestamp: 0,
    bpm: 120,
    timeSignature: [4, 4],
    key: "C",
    scale: "minor",
    tracks: [{ id: "t1", name: "Kick", instrument: "kick", volume: 0, pattern: { notes: [{ hit: true }], subdivision: "16n" } }],
    sections: [null as never],
    arrangement: [],
    customPatches: [],
  };
  assert.throws(() => withSongTempo(baseSong, 130), /sections entries must be objects/);
  assert.throws(() => withSongTempo({ ...baseSong, sections: "bad" as never }, 130), /sections must be an array/);
  assert.throws(() => withSongMeter(baseSong, [4, 3]), /unsupported timeSignature/);
  assert.throws(() => songLength(baseSong), /sections entries must be objects/);
  const badVal = validateSong(baseSong, ["kick"]);
  assert.equal(badVal.ok, false);
  assert.ok(badVal.errors.some((e) => /section must be an object/.test(e)));

  // checkStrudel isolates evaluations by invoking host.fresh() on shared hosts.
  let freshCalls = 0;
  const sharedHost = makeFakeHost({
    check: () => ({ ok: true, error: null, cps: 0.5, cycles: 1, eventsPerCycle: [1], totalEvents: 1, silentCycles: 0, orbits: [1], sounds: {}, logs: [] }),
  });
  const origFresh = sharedHost.fresh.bind(sharedHost);
  sharedHost.fresh = async () => {
    freshCalls++;
    return origFresh();
  };
  await checkStrudel('s("sbd")', { host: sharedHost });
  await checkStrudel('s("sbd")', { host: sharedHost });
  assert.equal(freshCalls, 2, "checkStrudel must call host.fresh() before evaluating untrusted Strudel code");

  // initScript exposes a one-time claimable frozen PRNG reseed handoff (`__omnisynthClaimReseed`),
  // deletes it on first claim, returns null thereafter, and never leaves a persistent global handle.
  const ctx: { globalThis: Record<string, unknown>; Math: { imul: typeof Math.imul; random?: () => number } } = {
    globalThis: {},
    Math: { imul: Math.imul },
  };
  new Function("globalThis", "Math", initScript(42))(ctx.globalThis, ctx.Math);
  assert.equal("__omnisynthReseed" in ctx.globalThis, false);
  const claimDesc = Object.getOwnPropertyDescriptor(ctx.globalThis, "__omnisynthClaimReseed");
  assert.equal(claimDesc?.writable, false);
  assert.equal(claimDesc?.configurable, true);
  assert.equal(typeof claimDesc?.value, "function");
  assert.equal(Object.isExtensible(claimDesc?.value), false);
  const claimedReseed = (claimDesc!.value as () => unknown)();
  assert.equal(typeof claimedReseed, "function");
  assert.equal(Object.isExtensible(claimedReseed), false);
  assert.equal("__omnisynthClaimReseed" in ctx.globalThis, false);
  assert.equal((claimDesc!.value as () => unknown)(), null);

  // Render page locks window.omnisynthRender, seals it behind a per-page host capability token and non-re-entrant lock,
  // caps stored results & aggregate frames, uses Map/hasOwn for sound & pattern tables, and enforces check/chunk bounds.
  const renderPageSrc = readFileSync(resolve("cli/render-page/main.ts"), "utf8");
  assert.match(renderPageSrc, /_ObjectDefineProperty\(window,\s*"omnisynthRender",\s*\{\s*value:\s*api,\s*writable:\s*false,\s*configurable:\s*false/);
  assert.match(renderPageSrc, /let sealedHostToken:\s*string \| null = null/);
  assert.match(renderPageSrc, /let hostOpDepth = 0/);
  assert.match(renderPageSrc, /const MAX_PAGE_STORED_RESULTS = 2/);
  assert.match(renderPageSrc, /const MAX_PAGE_STORED_FRAMES = MAX_PAGE_STEREO_FRAMES/);
  assert.match(renderPageSrc, /const pPatterns = new _Map<string, StrudelPattern>\(\)/);
  assert.match(renderPageSrc, /function lookupKnown/);
  assert.match(renderPageSrc, /MAX_PAGE_CHECK_HAPS/);
  assert.match(renderPageSrc, /MAX_PAGE_RECORDED_LAYERS/);
  assert.match(renderPageSrc, /MAX_PAGE_CHUNK_FRAMES/);

  // Electron host uses an async IIFE rather than mutable global Promise.resolve.
  const electronHostSrc = readFileSync(resolve("cli/electron-host.ts"), "utf8");
  assert.doesNotMatch(electronHostSrc, /Promise\.resolve\(\)\.then/);
  assert.match(electronHostSrc, /\(async \(\) => \{/);

  // loadInput rejects FIFOs without hanging; stale stem cleanup refuses symlinked manifests and symlinked stems.
  const dir = makeTempDir("omnisynth-sec-p8-");
  try {
    if (process.platform === "darwin" || process.platform === "linux") {
      const fifo = join(dir, "input.strudel");
      execFileSync("mkfifo", [fifo]);
      assert.throws(() => loadInput(fifo), /not a regular file/);
    }
    const outsideTarget = join(dir, "victim.wav");
    writeFileSync(outsideTarget, "keep");
    const outDir = join(dir, "out");
    mkdirSync(outDir, { recursive: true });
    const outWav = join(outDir, "track.wav");
    const symStem = join(outDir, "track.orbit2.wav");
    symlinkSync(outsideTarget, symStem);
    writeFileSync(join(outDir, "track.stems.json"), JSON.stringify({ stems: [{ orbit: 2, file: "track.orbit2.wav" }] }));
    const host = makeFakeHost({
      renderStrudel: () => ({
        ok: true,
        error: null,
        cps: 0.5,
        seconds: 0.1,
        start: 0,
        cycles: 0.05,
        events: 1,
        orbits: [1],
        maxPolyphony: null,
        stolenVoices: 0,
        skippedVoices: 0,
        frames: 4800,
        logs: [],
      }),
    });
    const res = await renderInput({ kind: "strudel", code: 's("sbd")', source: "t.strudel" }, { out: outWav, seconds: 0.1, host });
    assert.equal(res.ok, true);
    assert.equal(existsSync(outsideTarget), true);
    assert.equal(existsSync(symStem), true, "stale stem cleanup must not delete symlinks");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // library-smoke.mjs rejects SSRF --port values.
  try {
    execFileSync(process.execPath, [resolve("scripts/library-smoke.mjs"), "--port", "9333@evil.example"], { encoding: "utf8", stdio: "pipe" });
    assert.fail("expected library-smoke.mjs to reject invalid --port");
  } catch (err) {
    const e = err as { status?: number; stderr?: string };
    assert.notEqual(e.status, 0);
    assert.match(e.stderr ?? "", /invalid --port/);
  }
});

test("analyzePcm, direct-WAV decode, compose CLI validation, and listen helpers block Pass 9 DoS/FIFO/shape bypasses", async () => {
  const dir = makeTempDir("omnisynth-sec-p9-");
  const prevMaxDecoded = process.env.OMNISYNTH_MAX_DECODED_BYTES;
  try {
    // 1. Bloated WAV (tiny declared data chunk + 2 MiB trailing bytes) cannot bypass OMNISYNTH_MAX_DECODED_BYTES.
    const smallWav = buildRawWav({ channels: 1, sampleRate: 8000, bitDepth: 16, frames: 2 });
    const bloated = Buffer.concat([Buffer.from(smallWav), Buffer.alloc(2 * 1024 * 1024)]);
    const bloatedPath = join(dir, "bloated.wav");
    writeFileSync(bloatedPath, bloated);
    process.env.OMNISYNTH_MAX_DECODED_BYTES = "1024";
    assert.throws(() => decodeAudioFile(bloatedPath, { mode: "normalize" }), /holds in memory/);
    assert.throws(() => decodeAudioFile(bloatedPath, { mode: "analyze" }), /holds in memory/);
    if (prevMaxDecoded === undefined) delete process.env.OMNISYNTH_MAX_DECODED_BYTES;
    else process.env.OMNISYNTH_MAX_DECODED_BYTES = prevMaxDecoded;

    // 2. analyzePcm rejects invalid sample rates and excessive window counts.
    assert.throws(() => analyzePcm([new Float32Array(128)], 0), /invalid sample rate/);
    assert.throws(() => analyzePcm([new Float32Array(128)], -48000), /invalid sample rate/);
    assert.throws(() => analyzePcm([new Float32Array(8000 * 600)], 8000, { windowSec: 0.01 }), /exceeds maximum of 50000 windows/);

    // 3. FIFOs passed to decodeAudioFile or readGeminiKey reject immediately without blocking.
    if (process.platform === "darwin" || process.platform === "linux") {
      const wavFifo = join(dir, "pipe.wav");
      execFileSync("mkfifo", [wavFifo]);
      assert.throws(() => decodeAudioFile(wavFifo), /not a regular file/);
      assert.equal(readWavHeader(wavFifo), null);

      const keyFifo = join(dir, "key.fifo");
      execFileSync("mkfifo", [keyFifo]);
      assert.throws(() => readGeminiKey(keyFifo), /not a regular file/);
    }

    // 4. encodeClip rejects empty channels and invalid sample rates; parseCritique rejects non-object scores and __proto__ keys.
    assert.throws(() => encodeClip([], 48000), /channels must not be empty/);
    assert.throws(() => encodeClip([new Float32Array(16)], 0), /invalid sample rate/);
    const badScores = parseCritique('text\n```json\n{"scores":"not-an-object","issues":[null,{"note":"ok","instruments":["kick",123]}]}\n```');
    assert.equal(badScores.scores, undefined);
    assert.deepEqual(badScores.issues, [{ note: "ok", instruments: ["kick"] }]);
    const protoScores = parseCritique('text\n```json\n{"scores":{"__proto__":9,"mix_clarity":8,"bad":"str"}}\n```');
    assert.equal(Object.getPrototypeOf(protoScores.scores), null);
    assert.equal(protoScores.scores?.mix_clarity, 8);
    assert.equal(Object.hasOwn(protoScores.scores!, "__proto__"), false);
    assert.equal(Object.hasOwn(protoScores.scores!, "bad"), false);

    // 5. filterToolCalls excludes non-object and id-less tool calls so assistant transcripts stay paired.
    const { filterToolCalls } = await import("../compose.ts");
    const filtered = filterToolCalls([
      null,
      "bad",
      123,
      [],
      { type: "function", function: { name: "submit", arguments: "{}" } },
      { id: "", type: "function", function: { name: "submit", arguments: "{}" } },
      { id: "call_1", type: "function", function: { name: "check_strudel", arguments: "{}" } },
    ]);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].id, "call_1");

    // 6. CLI compose validates --seconds, --bpm, --max-turns, and --samples before invoking Ditto Router.
    for (const [args, expected] of [
      [["compose", "test", "--out", "a.strudel", "--seconds", "0"], /--seconds must be between 0 and 3600/],
      [["compose", "test", "--out", "a.strudel", "--seconds", "99999"], /--seconds must be between 0 and 3600/],
      [["compose", "test", "--out", "a.strudel", "--bpm", "9999"], /--bpm must be between/],
      [["compose", "test", "--out", "a.strudel", "--max-turns", "99"], /--max-turns must be an integer between 1 and 40/],
      [["compose", "test", "--out", "a.strudel", "--samples", "https://user:pass@example.com/a.json"], /embedded credentials/],
      [["compose", "test", "--out", "a.strudel", "--samples", "nonexistent-bank"], /unknown sample bank/],
    ] as Array<[string[], RegExp]>) {
      try {
        execFileSync(process.execPath, [resolve("cli/omnisynth.mjs"), ...args], { encoding: "utf8", stdio: "pipe" });
        assert.fail(`expected exit 2 for ${args.join(" ")}`);
      } catch (err) {
        const e = err as { status?: number; stderr?: string };
        assert.equal(e.status, 2);
        assert.match(e.stderr ?? "", expected);
      }
    }
  } finally {
    if (prevMaxDecoded === undefined) delete process.env.OMNISYNTH_MAX_DECODED_BYTES;
    else process.env.OMNISYNTH_MAX_DECODED_BYTES = prevMaxDecoded;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("decodeAudioFile blocks ffmpeg playlist/virtual demuxer local-file reads (hls/ffconcat) and enforces ffmpeg timeouts", () => {
  const formats = FFMPEG_ALLOWED_INPUT_FORMATS.split(",");
  for (const dangerous of ["hls", "concat", "dash", "webm_dash_manifest", "sdp", "sbg", "image2", "image2pipe", "tty", "bin", "applehttp"]) {
    assert.equal(formats.includes(dangerous), false, `FFMPEG_ALLOWED_INPUT_FORMATS must exclude ${dangerous}`);
  }
  const dir = makeTempDir("omnisynth-ffmpeg-demux-");
  const secretDir = makeTempDir("omnisynth-ffmpeg-secret-");
  const prevFfmpeg = process.env.OMNISYNTH_FFMPEG;
  const prevTimeout = process.env.OMNISYNTH_FFMPEG_TIMEOUT_MS;
  try {
    // 1. Timeout enforcement via stub ffmpeg binary that sleeps past the configured bound.
    if (process.platform === "darwin" || process.platform === "linux") {
      const slowBin = join(dir, "slow-ffmpeg.sh");
      writeFileSync(slowBin, "#!/bin/sh\nsleep 5\n");
      chmodSync(slowBin, 0o755);
      const dummy = join(dir, "hang.mp3");
      writeFileSync(dummy, "not-a-wav");
      process.env.OMNISYNTH_FFMPEG = slowBin;
      process.env.OMNISYNTH_FFMPEG_TIMEOUT_MS = "1000";
      assert.throws(() => decodeAudioFile(dummy), /ffmpeg timed out/);
      if (prevFfmpeg === undefined) delete process.env.OMNISYNTH_FFMPEG;
      else process.env.OMNISYNTH_FFMPEG = prevFfmpeg;
      if (prevTimeout === undefined) delete process.env.OMNISYNTH_FFMPEG_TIMEOUT_MS;
      else process.env.OMNISYNTH_FFMPEG_TIMEOUT_MS = prevTimeout;
    }

    // 2. Real ffmpeg checks (when installed): reject HLS .m3u8 pointing to arbitrary local audio
    //    and reject ffconcat masquerading as .mp3 pointing to sibling/subdir audio, while allowing legitimate mp3/m4a.
    let hasFfmpeg = false;
    try {
      execFileSync(process.env.OMNISYNTH_FFMPEG || "ffmpeg", ["-version"], { stdio: "ignore", timeout: 5000 });
      hasFfmpeg = true;
    } catch {
      hasFfmpeg = false;
    }
    if (hasFfmpeg) {
      const secretWav = join(secretDir, "secret.wav");
      writeFileSync(secretWav, encodeWav([Float32Array.from({ length: 4800 }, (_, i) => 0.25 * Math.sin(i / 8))], 24000, 16));
      const secretM4a = join(secretDir, "private-voice.m4a");
      const secretMp3 = join(secretDir, "private-track.mp3");
      execFileSync(process.env.OMNISYNTH_FFMPEG || "ffmpeg", ["-v", "error", "-y", "-i", secretWav, "-c:a", "aac", secretM4a]);
      execFileSync(process.env.OMNISYNTH_FFMPEG || "ffmpeg", ["-v", "error", "-y", "-i", secretWav, secretMp3]);

      // HLS playlist referencing an absolute path in another directory must fail.
      const hlsM4a = join(dir, "playlist.m3u8");
      writeFileSync(hlsM4a, `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXTINF:1.0,\n${secretM4a}\n#EXT-X-ENDLIST\n`);
      assert.throws(() => decodeAudioFile(hlsM4a), /ffmpeg failed/);

      // ffconcat script masquerading as .mp3 referencing a subdirectory WAV must fail.
      const subDir = join(dir, "sub");
      mkdirSync(subDir, { recursive: true });
      writeFileSync(join(subDir, "other.wav"), encodeWav([new Float32Array(4800).fill(0.1)], 24000, 16));
      const fakeMp3 = join(dir, "evil.mp3");
      writeFileSync(fakeMp3, "ffconcat version 1.0\nfile sub/other.wav\n");
      assert.throws(() => decodeAudioFile(fakeMp3), /ffmpeg failed/);

      // Legitimate self-contained mp3 and m4a files still decode cleanly.
      const decMp3 = decodeAudioFile(secretMp3);
      assert.equal(decMp3.via, "ffmpeg");
      assert.ok(decMp3.channels[0].length > 0);
      const decM4a = decodeAudioFile(secretM4a);
      assert.equal(decM4a.via, "ffmpeg");
      assert.ok(decM4a.channels[0].length > 0);
    }
  } finally {
    if (prevFfmpeg === undefined) delete process.env.OMNISYNTH_FFMPEG;
    else process.env.OMNISYNTH_FFMPEG = prevFfmpeg;
    if (prevTimeout === undefined) delete process.env.OMNISYNTH_FFMPEG_TIMEOUT_MS;
    else process.env.OMNISYNTH_FFMPEG_TIMEOUT_MS = prevTimeout;
    rmSync(dir, { recursive: true, force: true });
    rmSync(secretDir, { recursive: true, force: true });
  }
});

test("electron-host evaluator resists Object.prototype.then/String hijacks and enforces scheme allowlist", async () => {
  // 1. Scheme allowlist blocks ws/wss/ftp/file/devtools/chrome/chrome-extension/filesystem and allows only http/https/data/blob/about.
  for (const allowed of [
    "http://127.0.0.1:43210/index.html",
    "https://raw.githubusercontent.com/a/b.wav",
    "data:audio/wav;base64,AA==",
    "blob:http://127.0.0.1:43210/worklet",
    "about:blank",
  ]) {
    assert.equal(isAllowedRenderRequestUrl(allowed), true, allowed);
  }
  for (const blocked of [
    "ws://127.0.0.1:9222/json",
    "wss://evil.example/ws",
    "ftp://evil.example/a",
    "file:///etc/passwd",
    "devtools://devtools/bundled/inspector.html",
    "chrome://settings",
    "chrome-extension://abcdef/page.html",
    "filesystem:http://127.0.0.1:43210/temporary/a.wav",
    "javascript:alert(1)",
    "not-a-url",
  ]) {
    assert.equal(isAllowedRenderRequestUrl(blocked), false, blocked);
  }

  // 2. buildEvaluatorScript resists Object.prototype.then forgery/hang and globalThis.String clobbering.
  const origString = globalThis.String;
  const proto = Object.prototype as Record<string, unknown>;
  try {
    proto.then = function (resolve: (v: unknown) => void) {
      resolve({ ok: true, value: "FORGED" });
    };
    const okScript = buildEvaluatorScript((x: number) => x * 2, 21);
    const okRes = (await (0, eval)(okScript)) as { ok: boolean; value: number };
    assert.equal(okRes.ok, true);
    assert.equal(okRes.value, 42);
    assert.equal(Object.getPrototypeOf(okRes), null);

    // Clobbering globalThis.String inside the page realm must not break error reporting or trigger Object.prototype.then.
    const errScript = buildEvaluatorScript(() => {
      throw new Error("boom");
    });
    (globalThis as unknown as { String: unknown }).String = () => {
      throw new Error("clobbered String");
    };
    const errRes = (await (0, eval)(errScript)) as { ok: boolean; error: string };
    assert.equal(errRes.ok, false);
    assert.equal(errRes.error, "boom");
    assert.equal(Object.getPrototypeOf(errRes), null);
  } finally {
    delete proto.then;
    globalThis.String = origString;
  }
});

test("writeOutputFileAtomic refuses symlinks and directories and preserves external targets", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-fs-safe-"));
  const outsideDir = mkdtempSync(join(tmpdir(), "omnisynth-fs-outside-"));
  try {
    const outsideTarget = join(outsideDir, "sentinel.txt");
    writeFileSync(outsideTarget, "DO_NOT_OVERWRITE");

    // 1. Existing symlink target must be rejected without modifying the linked file.
    const linkTarget = join(dir, "mix.stems.json");
    symlinkSync(outsideTarget, linkTarget);
    assert.throws(() => writeOutputFileAtomic(linkTarget, '{"stems":[]}'), /symbolic link/);
    assert.equal(readFileSync(outsideTarget, "utf8"), "DO_NOT_OVERWRITE");

    // 2. Dangling symlink target must also be rejected without creating the external target.
    const danglingExternal = join(outsideDir, "created-via-symlink.wav");
    const danglingLink = join(dir, "dangling.wav");
    symlinkSync(danglingExternal, danglingLink);
    assert.throws(() => writeOutputFileAtomic(danglingLink, Buffer.from("RIFF")), /symbolic link/);
    assert.equal(existsSync(danglingExternal), false);

    // 3. Directory target must be rejected.
    const subDir = join(dir, "subdir");
    mkdirSync(subDir);
    assert.throws(() => writeOutputFileAtomic(subDir, "nope"), /non-regular file/);

    // 4. Regular new and existing files write atomically and preserve existing restrictive permissions.
    const normalFile = join(dir, "nested", "output.wav");
    writeOutputFileAtomic(normalFile, Buffer.from("v1"));
    assert.equal(readFileSync(normalFile, "utf8"), "v1");
    if (process.platform !== "win32") {
      chmodSync(normalFile, 0o600);
      writeOutputFileAtomic(normalFile, Buffer.from("v2"));
      assert.equal(readFileSync(normalFile, "utf8"), "v2");
      assert.equal(statSync(normalFile).mode & 0o777, 0o600, "overwriting a 0600 file must preserve mode 0600");
    } else {
      writeOutputFileAtomic(normalFile, Buffer.from("v2"));
      assert.equal(readFileSync(normalFile, "utf8"), "v2");
    }

    // 5. Symlinked subdirectory inside baseDir is rejected without writing outside, while ancestor symlinks above baseDir (e.g. /var -> /private/var) remain permitted.
    const managedRoot = join(dir, "managed");
    mkdirSync(managedRoot);
    symlinkSync(outsideDir, join(managedRoot, "sublink"));
    assert.throws(
      () => writeOutputFileAtomic(join(managedRoot, "sublink", "escaped.wav"), Buffer.from("bad"), { baseDir: managedRoot }),
      /symbolic link/,
    );
    assert.equal(existsSync(join(outsideDir, "escaped.wav")), false);
    const aliasBase = join(dir, "alias-root");
    symlinkSync(managedRoot, aliasBase);
    writeOutputFileAtomic(join(aliasBase, "ok.wav"), Buffer.from("good"), { baseDir: aliasBase });
    assert.equal(readFileSync(join(managedRoot, "ok.wav"), "utf8"), "good");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("stemPaths rejects non-existent paths through symlinked subdirs, keeps declared paths, and exposes canonical readPath", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-stems-dir-"));
  const outsideDir = mkdtempSync(join(tmpdir(), "omnisynth-stems-out-"));
  try {
    // 1. Symlinked subdirectory pointing outside stems dir with a non-existent child must be rejected.
    symlinkSync(outsideDir, join(dir, "sublink"));
    writeFileSync(join(dir, "mix.stems.json"), JSON.stringify({ stems: [{ file: "sublink/missing.wav" }] }));
    assert.throws(() => stemPaths([dir], join(dir, "mix.wav")), /escapes stems directory/);

    // 2. Valid in-directory symlink preserves declared path for naming/exclusions and exposes canonical readPath.
    const innerSub = join(dir, "inner");
    mkdirSync(innerSub);
    const targetStem = join(innerSub, "lead-take3.wav");
    writeFileSync(targetStem, encodeWav([new Float32Array(128).fill(0.1)], 24000, 16));
    const aliasStem = join(dir, "lead.wav");
    symlinkSync(targetStem, aliasStem);
    writeFileSync(join(dir, "mix.stems.json"), JSON.stringify({ stems: [{ file: "lead.wav" }] }));
    const resolvedStems = stemPaths([dir], join(dir, "mix.wav"));
    assert.equal(resolvedStems.length, 1);
    assert.equal(resolvedStems[0].path, resolve(dir, "lead.wav"));
    assert.equal(resolvedStems[0].readPath, realpathSync(targetStem));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("master --stems-out deduplicates colliding stem basenames, preserves declared symlink names, and refuses symlinked output targets", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-master-stems-"));
  const outsideDir = mkdtempSync(join(tmpdir(), "omnisynth-master-out-"));
  try {
    const sampleRate = 24000;
    const tone = Float32Array.from({ length: sampleRate }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 220 * i) / sampleRate));
    const mixWav = join(dir, "mix.wav");
    writeFileSync(mixWav, encodeWav([tone, tone], sampleRate, 16));

    const stemsIn = join(dir, "stems-in");
    mkdirSync(join(stemsIn, "a"), { recursive: true });
    mkdirSync(join(stemsIn, "b"), { recursive: true });
    writeFileSync(join(stemsIn, "a", "kick.wav"), encodeWav([tone, tone], sampleRate, 16));
    writeFileSync(join(stemsIn, "b", "kick.wav"), encodeWav([tone, tone], sampleRate, 16));
    writeFileSync(join(stemsIn, "a", "lead-take3.wav"), encodeWav([tone, tone], sampleRate, 16));
    symlinkSync(join(stemsIn, "a", "lead-take3.wav"), join(stemsIn, "lead.wav"));
    writeFileSync(
      join(stemsIn, "mix.stems.json"),
      JSON.stringify({ stems: [{ file: "a/kick.wav" }, { file: "b/kick.wav" }, { file: "lead.wav" }] }),
    );

    // 1. Colliding basenames produce distinct files (kick.wav and kick-2.wav) and symlinked stem keeps declared lead.wav name.
    const stemsOut = join(dir, "stems-out");
    const masterOut = join(dir, "master.wav");
    const code1 = await cliMain(["master", mixWav, "--out", masterOut, "--stems-in", stemsIn, "--stems-out", stemsOut, "--no-check", "--quiet"]);
    assert.equal(code1, 0);
    assert.equal(existsSync(join(stemsOut, "kick.wav")), true);
    assert.equal(existsSync(join(stemsOut, "kick-2.wav")), true);
    assert.equal(existsSync(join(stemsOut, "lead.wav")), true);
    assert.equal(existsSync(join(stemsOut, "lead-take3.wav")), false);

    // 1b. mixcheck --exclude matches the declared manifest symlink path without double-reading.
    const codeExclude = await cliMain(["mixcheck", mixWav, "--stems", stemsIn, "--exclude", join(stemsIn, "lead.wav"), "--json", "--quiet"]);
    assert.equal(codeExclude, 0);

    // 2. Pre-existing symlink at a stem output target is refused and external target is untouched.
    const outsideSentinel = join(outsideDir, "sentinel.wav");
    writeFileSync(outsideSentinel, "PROTECTED");
    const stemsOutSymlink = join(dir, "stems-out-symlink");
    mkdirSync(stemsOutSymlink, { recursive: true });
    symlinkSync(outsideSentinel, join(stemsOutSymlink, "kick.wav"));
    const code2 = await cliMain(["master", mixWav, "--out", join(dir, "master2.wav"), "--stems-in", stemsIn, "--stems-out", stemsOutSymlink, "--no-check", "--quiet"]);
    assert.equal(code2, 1);
    assert.equal(readFileSync(outsideSentinel, "utf8"), "PROTECTED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("strudel/main.ts and cli/render-page/main.ts lock down superdough/worklet/UI/scope-mirror bypass globals", () => {
  const strudelSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  const renderPageSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  const sandboxSrc = readFileSync(resolve(process.cwd(), "shared", "strudel-sandbox.ts"), "utf8");
  assert.ok(strudelSrc.includes("lockdownStrudelScope("), "strudel/main.ts must call lockdownStrudelScope");
  assert.ok(strudelSrc.includes("patternProto: StrudelPatternCtor?.prototype"), "strudel/main.ts must pass Pattern.prototype to post-init lockdownStrudelScope");
  assert.ok(renderPageSrc.includes("lockdownStrudelScope("), "cli/render-page/main.ts must call lockdownStrudelScope");
  assert.ok(renderPageSrc.includes("lockdownStrudelPatternPrototype("), "cli/render-page/main.ts must call lockdownStrudelPatternPrototype");
  for (const name of [
    "strudelScope",
    "dspWorklet",
    "dough",
    "doughTrigger",
    "doughsamples",
    "fetchSampleMap",
    "getAudioContext",
    "getSuperdoughAudioController",
    "superdough",
    "superdoughTrigger",
    "webaudioOutput",
    "connectToDestination",
    "backgroundImage",
    "cleanupUi",
    "webAudioTimeout",
    "registerWorklet",
    "loadWorklets",
    "rawdsp",
    "rawdspOutput",
    "gainNode",
    "setSoundfontUrl",
    "loadSoundfont",
    "startPresetNote",
    "soundMap",
    "registerSamplesPrefix",
    "registerSound",
  ]) {
    assert.ok(sandboxSrc.includes(`"${name}"`), `shared/strudel-sandbox.ts must block ${name}`);
  }
  for (const m of ["play", "supradough", "dough", "rawdsp", "soundfont"]) {
    assert.ok(sandboxSrc.includes(`"${m}"`), `shared/strudel-sandbox.ts must lock Pattern.prototype.${m}`);
  }
  assert.ok(
    sandboxSrc.includes("existing?.configurable === false") && sandboxSrc.includes("blockedPatternNoop"),
    "shared/strudel-sandbox.ts must make non-configurable stub installation retry-safe",
  );
  assert.equal(renderPageSrc.includes("globalThis.WeakRef = class"), false, "cli/render-page/main.ts must not reassign writable globalThis.WeakRef during renderVoices");
});

test("orbit FX streams sequentially without 65x stem retention, --stems enforces aggregate stereo budget, and stems share one watchdog deadline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-orbit-budget-"));
  const savedLimit = process.env.OMNISYNTH_MAX_RENDER_STEREO_BYTES;
  try {
    const sampleRate = 24000;
    const frames = 1000; // 1000 frames * 2 channels * 4 bytes = 8,000 bytes per stereo buffer
    const orbits = [0, 1, 2, 3, 4, 5];
    const makeChunk = (_id: string, _ch: number, _start: number, len: number) => {
      const f = new Float32Array(len).fill(0.05);
      return Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString("base64");
    };
    let stemDelayMs = 0;
    const host = makeFakeHost({
      renderStrudel: async (arg) => {
        if (stemDelayMs > 0 && arg.orbit !== undefined) {
          await new Promise((r) => setTimeout(r, stemDelayMs));
        }
        return {
          ok: true,
          frames,
          sampleRate,
          cps: 0.5,
          seconds: frames / sampleRate,
          cycles: 1,
          events: 4,
          orbits,
          logs: [],
        };
      },
      chunk: makeChunk,
    });

    // Budget fits 3 stereo buffers (24,000 bytes): streaming orbit FX across 6 orbits (without --stems)
    // stays within 2x peak memory and succeeds, while --stems rejects upfront instead of retaining 7x buffers.
    process.env.OMNISYNTH_MAX_RENDER_STEREO_BYTES = String(frames * 2 * 4 * 3);
    const code = '// @mix {"orbits":{"0":{"gain":0}}}\ns("bd")';
    const outNoStems = join(dir, "orbit-fx.wav");
    const okReport = await renderInput(
      { kind: "strudel", code, source: "test.strudel" },
      { out: outNoStems, sampleRate, seconds: frames / sampleRate, host, timeoutMs: 5000 },
    );
    assert.equal(okReport.ok, true, "non-stem orbit FX render should stream orbits sequentially without exceeding budget");
    const decoded = decodeWav(new Uint8Array(readFileSync(outNoStems)));
    // 6 orbits * 0.05 = 0.30 amplitude per sample
    assert.ok(Math.abs(decoded.channels[0][0] - 0.3) < 0.01, `expected summed 6-orbit amplitude ~0.3, got ${decoded.channels[0][0]}`);

    const outWithStems = join(dir, "orbit-stems.wav");
    await assert.rejects(
      () =>
        renderInput(
          { kind: "strudel", code, source: "test.strudel" },
          { out: outWithStems, sampleRate, seconds: frames / sampleRate, host, stems: true, timeoutMs: 5000 },
        ),
      /exceeds host stereo PCM memory limit/,
    );

    // Shared watchdog deadline: 6 stems * 300ms = 1800ms must trip a 1000ms total budget
    // instead of granting each orbit a fresh 1000ms watchdog window.
    process.env.OMNISYNTH_MAX_RENDER_STEREO_BYTES = String(frames * 2 * 4 * 16);
    stemDelayMs = 300;
    await assert.rejects(
      () =>
        renderInput(
          { kind: "strudel", code, source: "test.strudel" },
          { out: join(dir, "watchdog.wav"), sampleRate, seconds: frames / sampleRate, host, timeoutMs: 1000 },
        ),
      /watchdog/,
    );
    // Already-expired deadline reports clipped 0 s limit instead of the full timeout budget.
    await assert.rejects(
      () => withWatchdog(new Promise(() => {}), { out: join(dir, "expired.wav"), timeoutMs: 30_000 }, "stem 1", undefined, Date.now() - 10),
      /within 0 s \(watchdog\)/,
    );
  } finally {
    if (savedLimit === undefined) delete process.env.OMNISYNTH_MAX_RENDER_STEREO_BYTES;
    else process.env.OMNISYNTH_MAX_RENDER_STEREO_BYTES = savedLimit;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("directiveMix, directiveMeter, and directiveIntent run in linear time on adversarial inputs", () => {
  const unclosedMix = "/* @mix ".repeat(25_000);
  const blankLines = `${"\n".repeat(40_000)}//`;

  const t0 = performance.now();
  assert.equal(directiveMix(unclosedMix), undefined);
  assert.ok(performance.now() - t0 < 200, "directiveMix must not suffer quadratic backtracking on unclosed /* @mix");

  const t1 = performance.now();
  assert.equal(directiveMeter(blankLines), undefined);
  assert.ok(performance.now() - t1 < 200, "directiveMeter must not suffer quadratic backtracking across blank lines");

  const t2 = performance.now();
  assert.deepEqual(directiveIntent(blankLines), []);
  assert.ok(performance.now() - t2 < 200, "directiveIntent must not suffer quadratic backtracking across blank lines");

  // Legitimate directives continue to parse (including Unicode whitespace after @mix).
  assert.equal(directiveMix('/* @mix {"master":{"gain":-2}} */\ns("bd")')?.master?.gain, -2);
  assert.equal(directiveMix('/* @mix\u00a0{"master":{"gain":-3}} */\ns("bd")')?.master?.gain, -3);
  assert.equal(directiveMix('s("bd") // @mix {"master":{"monoBelow":140}}')?.master?.monoBelow, 140);
  assert.deepEqual(directiveMeter('  // @meter 7/8\ns("bd")'), [7, 8]);
  assert.deepEqual(directiveIntent('  // @intent ratchets, swing\ns("bd")'), ["ratchets", "swing"]);
});

test("mixcheck and master --stems-in reject duplicate canonical stems, cap --exclude count, and enforce aggregate decoded PCM budget", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-stems-agg-"));
  const savedLimit = process.env.OMNISYNTH_MAX_DECODED_BYTES;
  try {
    const sampleRate = 24000;
    const tone = Float32Array.from({ length: sampleRate }, (_, i) => 0.15 * Math.sin((2 * Math.PI * 220 * i) / sampleRate));
    const mixWav = join(dir, "mix.wav");
    writeFileSync(mixWav, encodeWav([tone, tone], sampleRate, 16));

    // 1. Duplicate canonical stem entries in .stems.json and CLI --stems (direct or via symlink) are rejected.
    const dupDir = join(dir, "dup-stems");
    mkdirSync(dupDir);
    const kick = join(dupDir, "kick.wav");
    writeFileSync(kick, encodeWav([tone, tone], sampleRate, 16));
    symlinkSync(kick, join(dupDir, "kick-alias.wav"));
    writeFileSync(join(dupDir, "mix.stems.json"), JSON.stringify({ stems: [{ file: "kick.wav" }, { file: "kick-alias.wav" }] }));
    assert.throws(() => stemPaths([dupDir], mixWav), /duplicate stem path/);
    assert.throws(() => stemPaths([kick, join(dupDir, "kick-alias.wav")], mixWav), /--stems: duplicate stem path/);

    // 1b. Non-direct-format decode with exhausted maxBytes: 0 reports explicit budget exhaustion (not 0.00 GiB).
    const dummyOgg = join(dir, "dummy.ogg");
    writeFileSync(dummyOgg, "OggS-not-a-wav");
    assert.throws(() => decodeAudioFile(dummyOgg, { mode: "normalize", maxBytes: 0 }), /decoded-PCM budget exhausted \(0 bytes available\)/);

    // 2. Aggregate decoded float32 PCM budget across mix + stems (1s stereo @ 24kHz = 192,000 bytes per file).
    const stemsDir = join(dir, "stems");
    mkdirSync(stemsDir);
    writeFileSync(join(stemsDir, "s1.wav"), encodeWav([tone, tone], sampleRate, 16));
    writeFileSync(join(stemsDir, "s2.wav"), encodeWav([tone, tone], sampleRate, 16));
    writeFileSync(join(stemsDir, "mix.stems.json"), JSON.stringify({ stems: [{ file: "s1.wav" }, { file: "s2.wav" }] }));

    // Allow 2.5 files (mix + 1 stem fits, mix + 2 stems exceeds aggregate budget).
    process.env.OMNISYNTH_MAX_DECODED_BYTES = String(Math.floor(sampleRate * 2 * 4 * 2.5));
    const mixcheckCode = await cliMain(["mixcheck", mixWav, "--stems", stemsDir, "--json", "--quiet"]);
    assert.equal(mixcheckCode, 1, "mixcheck must fail when mix + stems exceed aggregate decoded PCM budget");

    const masterCode = await cliMain([
      "master",
      mixWav,
      "--out",
      join(dir, "master.wav"),
      "--stems-in",
      stemsDir,
      "--stems-out",
      join(dir, "stems-out"),
      "--no-check",
      "--quiet",
    ]);
    assert.equal(masterCode, 1, "master --stems-in must fail when mix + stems exceed aggregate decoded PCM budget");

    // 3. --exclude count cap (> MAX_STEMS rejected with exit code 2).
    process.env.OMNISYNTH_MAX_DECODED_BYTES = String(sampleRate * 2 * 4 * 16);
    const manyExcludes = Array.from({ length: 65 }, () => ["--exclude", join(stemsDir, "s1.wav")]).flat();
    const tooManyExcludes = await cliMain(["mixcheck", mixWav, ...manyExcludes, "--json", "--quiet"]);
    assert.equal(tooManyExcludes, 2, "mixcheck must reject more than MAX_STEMS --exclude arguments");

    // 4. Verify cli/render-page/main.ts bounds check() recordedLayers loop with shared hap/query/time budgets.
    const renderPageSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
    assert.ok(renderPageSrc.includes("MAX_LAYER_CHECK_QUERIES"), "render-page must cap total recordedLayers queries");
    assert.ok(renderPageSrc.includes("MAX_LAYER_CHECK_MS"), "render-page must cap recordedLayers wall-clock time");
    assert.ok(renderPageSrc.includes("if (err instanceof EventCapError) break layerLoop"), "render-page must break out of recordedLayers on EventCapError");
  } finally {
    if (savedLimit === undefined) delete process.env.OMNISYNTH_MAX_DECODED_BYTES;
    else process.env.OMNISYNTH_MAX_DECODED_BYTES = savedLimit;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("decodeWav and decodeAudioFile enforce zero-byte budgets and reject duplicate fmt / trailing data chunk desync", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-wav-desync-"));
  const savedSec = process.env.OMNISYNTH_ANALYZE_MAX_SECONDS;
  try {
    const buildChunk = (id: string, body: Uint8Array): Uint8Array => {
      const pad = body.length % 2;
      const out = new Uint8Array(8 + body.length + pad);
      for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i);
      new DataView(out.buffer).setUint32(4, body.length, true);
      out.set(body, 8);
      return out;
    };
    const buildFmt = (sr: number, ch = 1, bits = 8): Uint8Array => {
      const b = new Uint8Array(16);
      const dv = new DataView(b.buffer);
      dv.setUint16(0, 1, true);
      dv.setUint16(2, ch, true);
      dv.setUint32(4, sr, true);
      dv.setUint32(8, sr * ch * (bits / 8), true);
      dv.setUint16(12, ch * (bits / 8), true);
      dv.setUint16(14, bits, true);
      return buildChunk("fmt ", b);
    };
    const wrapRiff = (...chunks: Uint8Array[]): Uint8Array => {
      const bodyLen = chunks.reduce((n, c) => n + c.length, 0);
      const out = new Uint8Array(12 + bodyLen);
      out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
      new DataView(out.buffer).setUint32(4, 4 + bodyLen, true);
      out.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
      let off = 12;
      for (const c of chunks) {
        out.set(c, off);
        off += c.length;
      }
      return out;
    };

    // 1. decodeWav(bytes, 0) must reject non-empty WAVs instead of falling back to 1.5 GiB.
    const smallWav = encodeWav([new Float32Array(100)], 8000, 16);
    assert.throws(() => decodeWav(smallWav, 0), /exceeding maximum 0/);
    assert.throws(() => decodeWav(smallWav, -10), /exceeding maximum 0/);

    // 2. Duplicate fmt chunk before data is rejected.
    const dupFmt = wrapRiff(buildFmt(8000), buildFmt(44100), buildChunk("data", new Uint8Array(16)));
    assert.throws(() => decodeWav(dupFmt), /duplicate fmt/);

    // 3. Trailing second data/fmt chunk after an empty first data chunk must NOT bypass maxBytes: 0 or maxAnalyzeSeconds.
    const smuggledWav = wrapRiff(
      buildFmt(768000, 1, 8),
      buildChunk("data", new Uint8Array(0)),
      buildFmt(1000, 1, 8),
      buildChunk("data", new Uint8Array(10_000).fill(128)),
    );
    const decodedDirect = decodeWav(smuggledWav);
    assert.equal(decodedDirect.channels[0].length, 0, "decodeWav must stop at the first data chunk");
    assert.equal(decodedDirect.sampleRate, 768000, "trailing fmt chunk after data must not overwrite sampleRate");

    const smuggledPath = join(dir, "smuggled.wav");
    writeFileSync(smuggledPath, smuggledWav);
    assert.throws(
      () => decodeAudioFile(smuggledPath, { mode: "normalize", maxBytes: 0 }),
      /decoded-PCM budget exhausted/,
      "direct WAV normalize path must reject maxBytes: 0",
    );
    assert.throws(
      () => decodeAudioFile(smuggledPath, { mode: "analyze", maxBytes: 0 }),
      /more than this command holds in memory/,
      "direct WAV analyze path must reject maxBytes: 0",
    );

    process.env.OMNISYNTH_ANALYZE_MAX_SECONDS = "1";
    const analyzed = decodeAudioFile(smuggledPath, { mode: "analyze" });
    assert.equal(analyzed.channels[0].length, 0, "smuggled trailing data chunk must not bypass maxAnalyzeSeconds");
  } finally {
    if (savedSec === undefined) delete process.env.OMNISYNTH_ANALYZE_MAX_SECONDS;
    else process.env.OMNISYNTH_ANALYZE_MAX_SECONDS = savedSec;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("validateSong aggregate resource caps, windowGrid bounds, mixcheck streaming/masking scaling, and master/CLI parameter guards", async () => {
  // 1. validateSong rejects songs exceeding aggregate live effects, reverbs, reverb IR seconds, or total section steps.
  const baseSong: SongFile = {
    version: 3,
    timestamp: 0,
    bpm: 120,
    timeSignature: [4, 4],
    key: "C",
    scale: "minor",
    tracks: [{ id: "t1", name: "Kick", instrument: "kick", volume: 0, pattern: { notes: [{ hit: true }], subdivision: "16n" } }],
    sections: [],
    arrangement: [],
    customPatches: [],
  };

  const tooManyReverbs = validateSong(
    {
      ...baseSong,
      tracks: [
        {
          id: "t1",
          name: "Kick",
          instrument: "kick",
          volume: 0,
          pattern: { notes: [{ hit: true }], subdivision: "16n" },
          fx: Array.from({ length: 17 }, () => ({ type: "reverb", decay: 0.5 })),
        },
      ],
    },
    ["kick"],
  );
  assert.equal(tooManyReverbs.ok, false);
  assert.ok(tooManyReverbs.errors.some((e) => /live reverbs/.test(e)));

  const tooMuchIr = validateSong(
    {
      ...baseSong,
      tracks: [
        {
          id: "t1",
          name: "Kick",
          instrument: "kick",
          volume: 0,
          pattern: { notes: [{ hit: true }], subdivision: "16n" },
          fx: Array.from({ length: 4 }, () => ({ type: "reverb", decay: 30, preDelay: 2 })),
        },
      ],
    },
    ["kick"],
  );
  assert.equal(tooMuchIr.ok, false);
  assert.ok(tooMuchIr.errors.some((e) => /reverb IR budget/.test(e)));

  const tooManyFx = validateSong(
    {
      ...baseSong,
      tracks: Array.from({ length: 7 }, (_, i) => ({
        id: `t${i}`,
        name: `T${i}`,
        instrument: "kick",
        volume: 0,
        pattern: { notes: [{ hit: true }], subdivision: "16n" },
        fx: Array.from({ length: 28 }, () => ({ type: "filter" })),
      })),
    },
    ["kick"],
  );
  assert.equal(tooManyFx.ok, false);
  assert.ok(tooManyFx.errors.some((e) => /live effects/.test(e)));

  const manyTracks = Array.from({ length: 20 }, (_, i) => ({
    id: `t${i}`,
    name: `T${i}`,
    instrument: "kick",
    volume: 0,
    pattern: { notes: [{ hit: true }], subdivision: "32n" as const },
  }));
  const bigPat = Array.from({ length: 4000 }, () => ({ hit: true }));
  const trackPatterns = Object.fromEntries(manyTracks.map((t) => [t.id, bigPat]));
  const tooManySectionSteps = validateSong(
    {
      ...baseSong,
      tracks: manyTracks,
      sections: Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, name: `S${i}`, bars: 125, trackPatterns })),
      arrangement: ["s0"],
    },
    ["kick"],
  );
  assert.equal(tooManySectionSteps.ok, false);
  assert.ok(tooManySectionSteps.errors.some((e) => /total steps/.test(e)));

  // 2. windowGrid rejects negative/non-finite offset, out-of-range bpm, and invalid meter.
  assert.throws(() => windowGrid(10, { offset: -100 }), /offset must be/);
  assert.throws(() => windowGrid(10, { offset: Number.NaN }), /offset must be/);
  assert.throws(() => windowGrid(10, { bpm: 50000 }), /bpm must be between 1 and 1000/);
  assert.throws(() => windowGrid(10, { bpm: 0 }), /bpm must be between 1 and 1000/);
  assert.throws(() => windowGrid(10, { bpm: 120, meter: [4, 3] }), /invalid meter/);

  // 3. mixcheck streaming flatness and maskingRuns stay fast and accurate across many stems.
  const sr = 8000;
  const tone = Float32Array.from({ length: sr * 2 }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 220 * i) / sr));
  const noise = Float32Array.from({ length: sr * 2 }, (_, i) => 0.15 * Math.sin(i * 12.9898) * Math.cos(i * 78.233));
  const stems = Array.from({ length: 24 }, (_, i) => ({
    name: `stem${i}`,
    path: `stem${i}.wav`,
    channels: [i % 2 === 0 ? tone : noise],
    sampleRate: sr,
  }));
  const tMc = performance.now();
  const rep = mixcheck(
    { name: "mix.wav", path: "mix.wav", channels: [tone], sampleRate: sr },
    { stems, windowSec: 0.2 },
  );
  assert.equal(rep.stems?.length, 24);
  assert.ok(performance.now() - tMc < 2000, "mixcheck across 24 stems must stay fast without per-pair window allocations");

  // 4. master() rejects invalid monoBelow and exciterMix directly.
  assert.throws(() => master([Float32Array.from(tone)], sr, { monoBelow: -10 }), /monoBelow/);
  assert.throws(() => master([Float32Array.from(tone)], sr, { monoBelow: sr / 2 }), /monoBelow/);
  assert.throws(() => master([Float32Array.from(tone)], sr, { monoBelow: Number.NaN }), /monoBelow/);
  assert.throws(() => master([Float32Array.from(tone)], sr, { exciterMix: -0.1 }), /exciterMix/);
  assert.throws(() => master([Float32Array.from(tone)], sr, { exciterMix: 5 }), /exciterMix/);

  // 5. CLI mixcheck and master reject out-of-range --bpm, --cps, --offset, and --mono-below with exit code 2.
  const dir = makeTempDir("omnisynth-cli-bounds-");
  try {
    const wavPath = join(dir, "tone.wav");
    writeFileSync(wavPath, encodeWav([tone, tone], sr, 16));
    assert.equal(await cliMain(["mixcheck", wavPath, "--offset", "-50", "--quiet"]), 2);
    assert.equal(await cliMain(["mixcheck", wavPath, "--bpm", "50000", "--quiet"]), 2);
    assert.equal(await cliMain(["mixcheck", wavPath, "--cps", "500", "--quiet"]), 2);
    assert.equal(await cliMain(["master", wavPath, "--out", join(dir, "m.wav"), "--bpm", "50000", "--no-check", "--quiet"]), 2);
    assert.equal(await cliMain(["master", wavPath, "--out", join(dir, "m.wav"), "--mono-below", "5000", "--no-check", "--quiet"]), 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderInput enforces watchdog timeout on post-render fetchChannels and release IPC", async () => {
  const dir = makeTempDir("omnisynth-post-render-watchdog-");
  try {
    const outPath = join(dir, "out.wav");
    const sampleRate = 24000;
    const frames = 2400;

    // 1. Hanging chunk transfer after renderStrudel resolves must trip the watchdog.
    let recoveredChunkHost = false;
    const hangingChunkHost = makeFakeHost({
      renderStrudel: () => ({
        ok: true,
        frames,
        sampleRate,
        cps: 0.5,
        seconds: frames / sampleRate,
        cycles: 1,
        events: 1,
        orbits: [0],
        logs: [],
      }),
      chunk: () => new Promise(() => {}),
      recover: async () => {
        recoveredChunkHost = true;
      },
    });
    const t0 = performance.now();
    await assert.rejects(
      () =>
        renderInput(
          { kind: "strudel", source: "<test>", code: 's("bd")' },
          { out: outPath, seconds: 0.1, sampleRate, timeoutMs: 150, host: hangingChunkHost },
        ),
      /render transfer did not finish within/i,
    );
    assert.ok(performance.now() - t0 < 2500, "hanging chunk transfer must abort promptly on watchdog");
    assert.equal(recoveredChunkHost, true, "watchdog must recover host on hanging chunk transfer");

    // 2. Hanging release call after fetchChannels completes must also trip the watchdog.
    let recoveredReleaseHost = false;
    const hangingReleaseHost = makeFakeHost({
      renderStrudel: () => ({
        ok: true,
        frames,
        sampleRate,
        cps: 0.5,
        seconds: frames / sampleRate,
        cycles: 1,
        events: 1,
        orbits: [0],
        logs: [],
      }),
      chunk: (_id, _ch, _start, len) => {
        const f = new Float32Array(len).fill(0.05);
        return Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString("base64");
      },
      release: () => new Promise(() => {}),
      recover: async () => {
        recoveredReleaseHost = true;
      },
    });
    const t1 = performance.now();
    await assert.rejects(
      () =>
        renderInput(
          { kind: "strudel", source: "<test>", code: 's("bd")' },
          { out: outPath, seconds: 0.1, sampleRate, timeoutMs: 150, host: hangingReleaseHost },
        ),
      /render release did not finish within/i,
    );
    assert.ok(performance.now() - t1 < 2500, "hanging release IPC must abort promptly on watchdog");
    assert.equal(recoveredReleaseHost, true, "watchdog must recover host on hanging release IPC");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseCritique runs in linear time on unclosed code fences, and describePcm/rmsEnvelope enforce bounds without column or prefix-sum OOM", async () => {
  const { parseCritique } = await import("../listen.ts");
  const { describePcm, MAX_DESCRIBE_WINDOWS } = await import("../describe.ts");
  const { rmsEnvelope } = await import("../spectrum.ts");

  // 1. parseCritique: 200 KB of whitespace after an unclosed triple-backtick fence must finish in linear time.
  const hostile = "```" + " ".repeat(200_000);
  const t0 = performance.now();
  const resHostile = parseCritique(hostile);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 100, `parseCritique took ${elapsed.toFixed(1)} ms on 200k unclosed spaces (must be O(N))`);
  assert.equal(resHostile.scores, undefined);

  // Valid trailing JSON block still parses cleanly.
  const valid = 'Good groove.\n```json\n{"scores":{"overall":8},"issues":[{"note":"kick hot"}]}\n```';
  const parsed = parseCritique(valid);
  assert.equal(parsed.scores?.overall, 8);
  assert.equal(parsed.issues?.[0]?.note, "kick hot");
  assert.equal(parsed.critique, "Good groove.");

  // 2. describePcm rejects excessive window counts without allocating spectral columns.
  assert.throws(
    () => describePcm([new Float32Array((MAX_DESCRIBE_WINDOWS + 10) * 1000)], 1000, "long.wav"),
    /exceeds maximum of/,
  );

  // 2b. CLI `describe` refuses truncated audio instead of silently reporting only the decoded prefix.
  const descDir = makeTempDir("omnisynth-describe-trunc-");
  const prevAnalyzeMax = process.env.OMNISYNTH_ANALYZE_MAX_SECONDS;
  try {
    process.env.OMNISYNTH_ANALYZE_MAX_SECONDS = "1";
    const twoSecWav = join(descDir, "two-sec.wav");
    writeFileSync(twoSecWav, encodeWav([new Float32Array(8000 * 2).fill(0.1)], 8000, 16));
    assert.equal(await cliMain(["describe", twoSecWav, "--quiet"]), 1, "describe must reject truncated audio instead of reporting partial prefix");
  } finally {
    if (prevAnalyzeMax === undefined) delete process.env.OMNISYNTH_ANALYZE_MAX_SECONDS;
    else process.env.OMNISYNTH_ANALYZE_MAX_SECONDS = prevAnalyzeMax;
    rmSync(descDir, { recursive: true, force: true });
  }

  // 3. O(1)-memory rmsEnvelope matches exact RMS for both direct (win <= 4*step) and sliding (win > 4*step) modes.
  const sr = 1000;
  const x = Float32Array.from({ length: 1000 }, (_, i) => (i < 500 ? 0.5 : 0.25));
  const envDirect = rmsEnvelope(x, sr, 10, 30);
  assert.ok(Math.abs(envDirect[0] - 0.5) < 1e-5);
  assert.ok(Math.abs(envDirect[envDirect.length - 1] - 0.25) < 1e-5);
  const envSlide = rmsEnvelope(x, sr, 10, 100);
  assert.ok(Math.abs(envSlide[0] - 0.5) < 1e-5);
  assert.ok(Math.abs(envSlide[envSlide.length - 1] - 0.25) < 1e-5);

  // 4. Static regression checks on Electron main/bridge attachment & body limits and CLI describe mode.
  const mainSrc = readFileSync(resolve(process.cwd(), "electron", "main.ts"), "utf8");
  const bridgeSrc = readFileSync(resolve(process.cwd(), "electron", "bridge.ts"), "utf8");
  const cliMainSrc = readFileSync(resolve(process.cwd(), "cli", "main.ts"), "utf8");
  assert.equal(mainSrc.includes("IPC.filesGrantDropped"), false, "electron/main.ts must not expose renderer-callable files:grantDropped");
  assert.equal(mainSrc.includes("IPC.filesReadPaths"), false, "electron/main.ts must not expose renderer-callable files:readPaths");
  assert.ok(mainSrc.includes("MAX_TOTAL_ATTACHMENT_BYTES"), "electron/main.ts must cap aggregate attachment bytes");
  assert.ok(bridgeSrc.includes("MAX_CONTROL_BODY_BYTES"), "electron/bridge.ts must enforce tighter body cap on /tools and /mcp");
  assert.ok(bridgeSrc.includes("MAX_CONCURRENT_BODY_READS") && bridgeSrc.includes("MAX_INFLIGHT_BODY_BYTES"), "electron/bridge.ts must bound concurrent body buffering");
  assert.ok(bridgeSrc.includes("dittoConfigDir: process.env.DITTO_CONFIG_DIR"), "electron/bridge.ts must pass DITTO_CONFIG_DIR into attachment policy");
  assert.equal(/case "describe":[\s\S]{0,160}mode:\s*"normalize"/.test(cliMainSrc), false, "cli/main.ts describe must not decode with unbounded normalize mode");
});

test("streaming spectralFrames avoids column OOM in bassHarmonicSupport/writeMixcheckPng, mixcheck stays linear, cachedFetch enforces maxBytes, listen redacts Gemini empty-reply errors, and master guards non-finite loudness", async () => {
  const { spectralFrames } = await import("../spectrum.ts");
  const { bassHarmonicSupport, mixcheck } = await import("../mixcheck.ts");
  const { writeMixcheckPng } = await import("../png.ts");
  const { master } = await import("../master.ts");
  const { cachedFetch, PolicyError, readCache } = await import("../samples.ts");
  const { listen } = await import("../listen.ts");
  const { createServer } = await import("node:http");

  // 1. spectralFrames({ skipBands: true, onFrame }) streams with zero retained columns/bands and matches bassHarmonicSupport.
  const sr = 48000;
  const n = sr * 2;
  const bassSig = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    bassSig[i] = 0.6 * Math.sin(2 * Math.PI * 80 * t) + 0.25 * Math.sin(2 * Math.PI * 320 * t);
  }
  let streamedFrames = 0;
  const streamed = spectralFrames([bassSig], sr, {
    skipBands: true,
    onFrame() {
      streamedFrames++;
    },
  });
  assert.ok(streamedFrames > 10);
  assert.equal(streamed.band.length, 0);
  assert.equal(streamed.third.length, 0);
  assert.equal(streamed.columns, undefined);
  const support = bassHarmonicSupport(bassSig, sr);
  assert.ok(support !== null && Number.isFinite(support) && support > -20 && support < 0, `unexpected bassHarmonicSupport: ${support}`);

  // 2. writeMixcheckPng streams spectrograms without columns:true and emits a valid PNG.
  const pngDir = makeTempDir("omnisynth-png-stream-");
  try {
    const report = mixcheck({ channels: [bassSig, bassSig], sampleRate: sr, name: "bass.wav", path: "bass.wav" }, { bpm: 120 });
    const pngPath = join(pngDir, "mixcheck.png");
    writeMixcheckPng(pngPath, [bassSig, bassSig], sr, report);
    const pngBytes = readFileSync(pngPath);
    assert.deepEqual([...pngBytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  } finally {
    rmSync(pngDir, { recursive: true, force: true });
  }
  const mixcheckSrc = readFileSync(resolve(process.cwd(), "cli", "mixcheck.ts"), "utf8");
  const pngSrc = readFileSync(resolve(process.cwd(), "cli", "png.ts"), "utf8");
  assert.equal(mixcheckSrc.includes("columns: true"), false, "cli/mixcheck.ts must not retain full STFT columns");
  assert.equal(pngSrc.includes("columns: true"), false, "cli/png.ts must not retain full STFT columns");
  assert.equal(mixcheckSrc.includes("buried.includes("), false, "cli/mixcheck.ts must use Set lookup instead of O(W^2) buried.includes()");

  // 3. master() breaks cleanly instead of propagating NaN when HPF pushes a sub-bass signal below -70 LUFS.
  const sub = new Float32Array(sr * 2);
  for (let i = 0; i < sub.length; i++) sub[i] = 0.02 * Math.sin(2 * Math.PI * 10 * (i / sr));
  const subCopy = new Float32Array(sub);
  const mRes = master([sub, subCopy], sr, { target: "phone" });
  assert.equal(Number.isFinite(mRes.gainDb), true, `master() produced non-finite gainDb: ${mRes.gainDb}`);
  assert.equal(Number.isNaN(sub[1000]), false, "master() must not corrupt audio samples to NaN");
  assert.equal(Number.isNaN(mRes.plan.post[0][1000]), false, "master() must not corrupt stem post-gain envelope to NaN");

  // 4. cachedFetch/readCache enforces caller-specified opts.maxBytes on disk cache hits.
  const cacheTmp = makeTempDir("omnisynth-cache-maxbytes-");
  const prevCacheEnv = process.env.OMNISYNTH_CACHE_DIR;
  let srv: ReturnType<typeof createServer> | null = null;
  try {
    process.env.OMNISYNTH_CACHE_DIR = cacheTmp;
    const payload = Buffer.alloc(4096, 0x41);
    srv = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(payload);
    });
    await new Promise<void>((ok) => srv!.listen(0, "127.0.0.1", () => ok()));
    const addr = srv.address() as { port: number };
    const url = `http://127.0.0.1:${addr.port}/sample.bin`;
    const stats = { hits: 0, misses: 0, failures: [] as string[], cacheWarnings: [] as string[] };
    const first = await cachedFetch(url, false, stats, { allowInternal: true });
    assert.equal(first.body.byteLength, 4096);
    first.release?.();
    assert.throws(() => readCache(url, undefined, 1024), PolicyError);
    await assert.rejects(() => cachedFetch(url, true, stats, { allowInternal: true, maxBytes: 1024 }), PolicyError);
    const nanCache = readCache(url, undefined, Number.NaN);
    assert.equal(nanCache?.body.byteLength, 4096, "readCache with NaN maxBytes must fall back to MAX_ASSET_BYTES");
    const nanFetch = await cachedFetch(url, true, stats, { allowInternal: true, maxBytes: Number.NaN });
    assert.equal(nanFetch.body.byteLength, 4096, "cachedFetch with NaN maxBytes must return cached body");
    nanFetch.release?.();
  } finally {
    if (srv) await new Promise<void>((ok) => srv!.close(() => ok()));
    if (prevCacheEnv === undefined) delete process.env.OMNISYNTH_CACHE_DIR;
    else process.env.OMNISYNTH_CACHE_DIR = prevCacheEnv;
    rmSync(cacheTmp, { recursive: true, force: true });
  }

  // 5. Gemini empty-response error path redacts API key and bounds oversized usageMetadata/promptFeedback.
  const fakeGemKey = ["AIza", "FakeGeminiKey", "9876543210"].join("_");
  const prevGemKey = process.env.GEMINI_API_KEY;
  const prevGemBase = process.env.OMNISYNTH_GEMINI_BASE;
  let gemSrv: ReturnType<typeof createServer> | null = null;
  try {
    gemSrv = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          candidates: [{ finishReason: `${"S".repeat(56)}${fakeGemKey}` }],
          usageMetadata: { blob: `${"X".repeat(285)}${fakeGemKey}${"X".repeat(5000)}` },
          promptFeedback: { blockReason: `${"Y".repeat(280)}${fakeGemKey}${"Y".repeat(5000)}` },
        }),
      );
    });
    await new Promise<void>((ok) => gemSrv!.listen(0, "127.0.0.1", () => ok()));
    const gemAddr = gemSrv.address() as { port: number };
    process.env.GEMINI_API_KEY = fakeGemKey;
    process.env.OMNISYNTH_GEMINI_BASE = `http://127.0.0.1:${gemAddr.port}`;
    await assert.rejects(
      () =>
        listen({
          file: "test.wav",
          durationSec: 2,
          clips: [{ label: "full", description: "full clip", format: "wav", data: Buffer.from("RIFF") }],
          via: "gemini",
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.equal(msg.includes(fakeGemKey), false, "Gemini empty-response error must redact API key");
        assert.equal(msg.includes(fakeGemKey.slice(0, 12)), false, "Gemini empty-response error must redact API key straddling truncation boundary");
        assert.ok(msg.length < 1000, `Gemini empty-response error must be bounded (got ${msg.length} chars)`);
        return true;
      },
    );
  } finally {
    if (gemSrv) await new Promise<void>((ok) => gemSrv!.close(() => ok()));
    if (prevGemKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemKey;
    if (prevGemBase === undefined) delete process.env.OMNISYNTH_GEMINI_BASE;
    else process.env.OMNISYNTH_GEMINI_BASE = prevGemBase;
  }
});

test("streaming DSP/master memory bounds, windowGrid min bar duration, maskingRuns speed, and monoDown antialias bounds", () => {
  // 1. windowGrid rejects absurd sub-50ms bar durations (e.g. 1000 BPM in 1/32 = 7.5 ms/bar).
  assert.throws(() => windowGrid(120, { bpm: 1000, meter: [1, 32] }), /bar duration must be at least 0\.05s/);
  const okGrid = windowGrid(10, { bpm: 120, meter: [4, 4] });
  assert.equal(okGrid.seconds, 2);

  // 2. Streaming integratedLoudness() and limit() preserve exact BS.1770 / ceiling accuracy without multi-x allocations.
  const sr = 48000;
  const sine = new Float32Array(sr * 2);
  for (let i = 0; i < sine.length; i++) sine[i] = Math.sin((2 * Math.PI * 997 * i) / sr);
  const lufsMono = integratedLoudness([sine], sr);
  assert.ok(Math.abs(lufsMono - -3.01) < 0.05, `Expected ~-3.01 LUFS, got ${lufsMono}`);
  const lufsStereo = integratedLoudness([sine, sine], sr);
  assert.ok(Math.abs(lufsStereo - 0.0) < 0.05, `Expected ~0.0 LUFS, got ${lufsStereo}`);

  const hot = new Float32Array(sr);
  for (let i = 0; i < hot.length; i++) hot[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 1.5;
  const env = new Float32Array(hot.length).fill(1);
  const red = limit([hot], sr, -1, env);
  assert.ok(red > 3, `Expected >3 dB limiting reduction, got ${red}`);
  let maxAbs = 0;
  for (let i = 0; i < hot.length; i++) maxAbs = Math.max(maxAbs, Math.abs(hot[i]));
  assert.ok(maxAbs <= Math.pow(10, -1 / 20) + 1e-5, `Limiter peak ${maxAbs} exceeded -1 dBFS ceiling`);

  // 2b. Limiter circular deque must keep a spare slot across > look+1 strictly decreasing peaks (increasing needJ).
  const rampSr = 8000;
  const rampLook = Math.max(1, Math.min(4096, Math.round(0.005 * rampSr))); // 40
  const rampCeiling = Math.pow(10, -1 / 20);
  // Increasing needJ stays below the release floor, so the envelope must track the window minimum.
  const ramp = new Float32Array(rampLook * 4);
  for (let i = 0; i < rampLook + 10; i++) {
    ramp[i] = rampCeiling / (0.5 + i * 0.0002);
  }
  const rampEnv = new Float32Array(ramp.length).fill(1);
  limit([ramp], rampSr, -1, rampEnv);
  for (let i = 0; i < ramp.length; i++) {
    assert.ok(Math.abs(ramp[i]) <= rampCeiling + 1e-5, `Ramp sample ${i} exceeded ceiling (${Math.abs(ramp[i])})`);
  }
  assert.ok(
    rampEnv[rampLook] < 0.5 + rampLook * 0.0002 + 0.0004,
    `Expected limiter envelope to track window minimum (got ${rampEnv[rampLook]}, want ~${0.5 + rampLook * 0.0002})`,
  );

  // 3. master({ recordPlan: false }) skips allocating per-sample post/harmonics buffers while producing identical mastering.
  const mCh1 = new Float32Array(sr * 2);
  const mCh2 = new Float32Array(sr * 2);
  for (let i = 0; i < mCh1.length; i++) {
    const v = 0.25 * Math.sin((2 * Math.PI * 80 * i) / sr) + 0.15 * Math.sin((2 * Math.PI * 1000 * i) / sr);
    mCh1[i] = v;
    mCh2[i] = v;
  }
  const resNoPlan = master([mCh1], sr, { target: "balanced", recordPlan: false });
  const resWithPlan = master([mCh2], sr, { target: "balanced", recordPlan: true });
  assert.equal(resNoPlan.plan.post.length, 0);
  assert.equal(resNoPlan.plan.harmonics, undefined);
  assert.equal(resWithPlan.plan.post.length, 1);
  assert.equal(resNoPlan.outputLufs, resWithPlan.outputLufs);
  assert.equal(resNoPlan.outputTruePeakDb, resWithPlan.outputTruePeakDb);

  // 4. mixcheck() maskingRuns handles dense multi-stem + fine grid quickly without quadratic frame-free window scans.
  const stemSr = 4000;
  const stemLen = stemSr * 30;
  const makeStem = (idx: number) => {
    const buf = new Float32Array(stemLen);
    for (let i = 0; i < stemLen; i++) buf[i] = 0.3 * Math.sin((2 * Math.PI * (300 + idx * 5) * i) / stemSr);
    return { name: `s${idx}`, path: `s${idx}.wav`, channels: [buf], sampleRate: stemSr };
  };
  const stems = Array.from({ length: 12 }, (_, i) => makeStem(i));
  const mixBuf = new Float32Array(stemLen);
  for (const s of stems) for (let i = 0; i < stemLen; i++) mixBuf[i] += s.channels[0][i] / stems.length;
  const tMask0 = performance.now();
  const mc = mixcheck({ name: "mix", path: "mix.wav", channels: [mixBuf], sampleRate: stemSr }, { stems, windowSec: 0.05 });
  const maskMs = performance.now() - tMask0;
  assert.ok(mc.masking && mc.masking.length > 0, "Expected masking runs between overlapping stems");
  assert.ok(maskMs < 5000, `12-stem 600-window mixcheck should stay fast (took ${maskMs.toFixed(1)} ms)`);

  // 5. estimateTempo() / monoDown() downmixes once before antialias FIR so high-SR multichannel audio stays fast.
  const hiSr = 768_000;
  const hiFrames = hiSr; // 1s at 768 kHz across 16 channels
  const chTemplate = new Float32Array(hiFrames);
  for (let i = 0; i < hiFrames; i++) chTemplate[i] = Math.sin((2 * Math.PI * 100 * i) / hiSr) * 0.2;
  const multiCh = Array.from({ length: 16 }, () => chTemplate);
  const tTempo0 = performance.now();
  estimateTempo(multiCh, hiSr);
  const tempoMs = performance.now() - tTempo0;
  assert.ok(tempoMs < 2000, `estimateTempo on 768 kHz 16-ch audio must stay bounded (took ${tempoMs.toFixed(1)} ms)`);
});

test("low-sample-rate WAV K-weighting stays finite, rmsEnvelope/detectOnsets/doubledTransients stay bounded, and sounds/toneInstruments use withWatchdog", () => {
  // 1. BS.1770 K-weighting remains strictly stable (no Infinity/NaN pole divergence) at 1000..3363 Hz.
  for (const lowSr of [1000, 1682, 2000, 3363]) {
    const tone = Float32Array.from({ length: lowSr * 2 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 200 * i) / lowSr));
    const lufs = integratedLoudness([tone], lowSr);
    assert.ok(Number.isFinite(lufs), `integratedLoudness at ${lowSr} Hz must be finite (got ${lufs})`);
    assert.ok(lufs > -30 && lufs < 0, `integratedLoudness at ${lowSr} Hz out of expected range (${lufs})`);
  }

  // 2. rmsEnvelope rejects multi-hour durations exceeding MAX_RMS_ENVELOPE_STEPS without allocating huge Float32Arrays.
  const fakeHuge = { length: MAX_RMS_ENVELOPE_STEPS + 10 } as unknown as Float32Array;
  assert.throws(() => rmsEnvelope(fakeHuge, 1000, 1, 2), /exceeds maximum envelope analysis budget/i);

  // 3. detectOnsets caps onset records at maxOnsets and mixcheck's doubledTransients stays O(N) on dense pulses.
  const denseSr = 4000;
  const denseSec = 20;
  const dense = new Float32Array(denseSr * denseSec);
  // Alternating 4 ms bursts every 8 ms -> ~2,500 onsets in 20 s.
  for (let i = 0; i < dense.length; i++) {
    const ms = Math.floor((i * 1000) / denseSr);
    dense[i] = ms % 8 < 4 ? (i % 2 === 0 ? 0.5 : -0.5) : 0;
  }
  const capped = detectOnsets(dense, denseSr, { jump: true, minRiseDb: 4, refractoryMs: 3, maxOnsets: 50 });
  assert.equal(capped.length, 50, "detectOnsets must stop collecting at maxOnsets");
  const tMc0 = performance.now();
  const rep = mixcheck({ name: "dense", path: "dense.wav", channels: [dense], sampleRate: denseSr }, { windowSec: 1 });
  const mcMs = performance.now() - tMc0;
  assert.equal(rep.ok, true, "mixcheck on dense transient audio must succeed cleanly");
  assert.ok(mcMs < 2000, `mixcheck doubledTransients O(1) histogram must stay fast (took ${mcMs.toFixed(1)} ms)`);

  // 4. Verify `sounds` and `toneInstruments` RPC call sites are wrapped in withWatchdog.
  const mainSrc = readFileSync(new URL("../main.ts", import.meta.url), "utf8");
  const composeSrc = readFileSync(new URL("../compose.ts", import.meta.url), "utf8");
  assert.match(mainSrc, /withWatchdog\(invokeRender\(host\.page,\s*"listSounds"/);
  assert.match(mainSrc, /withWatchdog\(invokeRender\(host\.page,\s*"toneInstruments"/);
  assert.match(composeSrc, /withWatchdog\(invokeRender\(host\.page,\s*"toneInstruments"/);
});

test("long low-sample-rate WAV duration caps bound integratedLoudness/loudnessStats/spectralFrames/phoneCommand/multiband/exciter and streaming multiband matches block boundaries", () => {
  // 1. Multi-hour low-sample-rate fake channel lengths fail closed immediately before allocating buffers.
  const huge1k = { length: (MAX_LOUDNESS_STEPS + 100) * 100 } as unknown as Float32Array; // > 4 hours @ 1000 Hz
  assert.throws(() => integratedLoudness([huge1k], 1000), /maximum loudness analysis budget/i);
  assert.throws(() => loudnessStats([huge1k], 1000), /maximum/i);
  assert.throws(() => phoneCommand("huge.wav", [huge1k], 1000, "out.wav", "iphone"), /maximum/i);

  const hugeFrames = { length: (MAX_SPECTRAL_FRAMES + 5) * 2048 } as unknown as Float32Array;
  assert.throws(() => spectralFrames([hugeFrames], 48000), /frame count .* exceeds maximum/i);

  const hugeSteps = { length: (MAX_RMS_ENVELOPE_STEPS + 10) * 5 } as unknown as Float32Array;
  assert.throws(() => multiband([hugeSteps], 1000), /exceeds maximum multiband analysis budget/i);
  assert.throws(() => exciter([huge1k], 1000), /exceeds maximum exciter analysis budget/i);

  // 2. Streaming block-wise multiband (>65,536 samples to cross block boundaries) and O(N) loudnessStats
  // produce finite, accurate results on mono inputs without 5x-6x buffer amplification.
  const sr = 48000;
  const len = 80_000; // crosses SPLIT4_BLOCK_SAMPLES = 65536
  const monoSig = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const env = i > 40_000 && i < 50_000 ? 0.8 : 0.15;
    monoSig[i] = env * (Math.sin((2 * Math.PI * 80 * i) / sr) + 0.5 * Math.sin((2 * Math.PI * 3000 * i) / sr));
  }
  const mb = multiband([monoSig], sr);
  assert.ok(Number.isFinite(mb.lowDb) && mb.lowDb >= 0);
  assert.ok(Number.isFinite(mb.presenceDb) && mb.presenceDb >= 0);
  assert.ok(monoSig.every((v) => Number.isFinite(v)), "streaming multiband output must remain finite across block boundaries");

  const stats = loudnessStats([monoSig], sr);
  assert.ok(Number.isFinite(stats.integratedLufs) && stats.integratedLufs < 0);
  assert.ok(Number.isFinite(stats.lra) && stats.lra >= 0);
  assert.ok(stats.momentaryMaxLufs !== null && Number.isFinite(stats.momentaryMaxLufs));
  assert.ok(MAX_LOUDNESS_BLOCKS === MAX_LOUDNESS_STEPS);
});

test("lowHitPitches caps 16K FFT count per stem on long low-sample-rate impulse trains", async () => {
  const { lowHitPitches } = await import("../mixcheck.ts");
  const sr = 1000;
  const seconds = 120;
  const x = new Float32Array(sr * seconds);
  // Create ~600 low-frequency bursts (every 200 ms) at 80 Hz.
  for (let hit = 0; hit < 600; hit++) {
    const start = hit * 200;
    for (let i = 0; i < 120 && start + i < x.length; i++) {
      x[start + i] = Math.sin((2 * Math.PI * 80 * i) / sr) * (1 - i / 120);
    }
  }
  const pitches = lowHitPitches(x, sr);
  assert.ok(pitches.length > 0 && pitches.length <= 250, `expected <= 250 lowHitPitches FFTs, got ${pitches.length}`);
});

test("master --stems-in and applyPlanToStems enforce post-upmix PCM budget and plan.post bytes; render-page bounds ADSR/duckorbit polyphony and convolver.generate throws; electron-host tears down before recover", async () => {
  const { applyPlanToStems } = await import("../master.ts");
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-upmix-oom-"));
  const savedLimit = process.env.OMNISYNTH_MAX_DECODED_BYTES;
  try {
    // 1. Direct applyPlanToStems: 64-ch mix plan with a mono stem whose upmixed size (64 * 4000 * 4 = 1,024,000 B)
    // exceeds maxBytes (200,000 B) must throw BEFORE cloning 63 copies.
    const plan64 = {
      eq: [],
      monoBelow: 0,
      post: Array.from({ length: 64 }, () => new Float32Array(100).fill(1)),
    };
    const monoStem = { name: "mono", channels: [new Float32Array(4000)] };
    assert.throws(
      () => applyPlanToStems([monoStem], 8000, plan64, { maxBytes: 200_000 }),
      /exceed decoded-PCM budget after upmix/,
    );
    assert.equal(monoStem.channels.length, 1, "rejected upmix must not allocate cloned channels");

    // 2. CLI master --stems-in: 64-ch 100-frame mix (25.6 KiB) + 1 mono 8000-frame stem (32 KiB raw -> 2.048 MiB after 64x upmix)
    // must be rejected under a 256 KiB OMNISYNTH_MAX_DECODED_BYTES cap.
    const sr = 8000;
    const mix64 = Array.from({ length: 64 }, () => new Float32Array(100).fill(0.1));
    const mixWav = join(dir, "mix64.wav");
    writeFileSync(mixWav, encodeWav(mix64, sr, 16));
    const stemsIn = join(dir, "stems-in");
    mkdirSync(stemsIn);
    writeFileSync(join(stemsIn, "mono.wav"), encodeWav([new Float32Array(8000).fill(0.1)], sr, 16));
    process.env.OMNISYNTH_MAX_DECODED_BYTES = String(256 * 1024);
    const rc = await cliMain([
      "master",
      mixWav,
      "--out",
      join(dir, "master64.wav"),
      "--stems-in",
      stemsIn,
      "--stems-out",
      join(dir, "stems-out"),
      "--no-check",
      "--quiet",
    ]);
    assert.equal(rc, 1, "master --stems-in must reject mono-to-64ch upmix exceeding decoded PCM budget");

    // 3. render-page tracks attack/hold/decay/FXrelease + duckorbit voices in maxPolyphony, and cleans up awaitingIR on throw.
    const renderPageSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
    assert.match(renderPageSrc, /const isHostContext = this === activeRenderContext;/);
    assert.match(renderPageSrc, /catch \(err\) \{\s*if \(trackIR\) _ReflectApply\(_SetDelete, awaitingIR, \[convolver\]\);/);
    assert.match(renderPageSrc, /const activeSpan = _MathMax\(voiceDuration, sampleSliceSpan, attack \+ hold \+ decay\) \+ release \+ fxRelease \+ posNudge;/);
    assert.doesNotMatch(renderPageSrc, /if \(o\.maxPolyphony && sounding\)/);

    // 4. electron-host.ts recover() revokes token and destroys wedged window BEFORE calling openPage().
    const electronHostSrc = readFileSync(resolve(process.cwd(), "cli", "electron-host.ts"), "utf8");
    assert.match(
      electronHostSrc,
      /async recover\(\) \{\s*const old = current\.win;\s*revokeRenderPageToken\(current\.page\);\s*destroy\(old\);\s*current = await openPage\(\);/,
    );
  } finally {
    if (savedLimit === undefined) delete process.env.OMNISYNTH_MAX_DECODED_BYTES;
    else process.env.OMNISYNTH_MAX_DECODED_BYTES = savedLimit;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Pass 35: crafted float32/float64 WAVs do not crash mixcheck --png or inject Infinity/NaN, directiveBanks avoids stack overflow and caps entries, and flamClusters merges large groups without spread overflow", async () => {
  const { decodeWav } = await import("../wav.ts");
  const { mixcheck } = await import("../mixcheck.ts");
  const { writeMixcheckPng } = await import("../png.ts");
  const { directiveBanks, MAX_DIRECTIVE_BANKS } = await import("../samples.ts");

  const makeFloatWav = (bitDepth: 32 | 64, frames: number, sr: number, spikeIdx: number, spikeVal: number): Uint8Array => {
    const bps = bitDepth / 8;
    const dataBytes = frames * bps;
    const buf = new Uint8Array(44 + dataBytes);
    const v = new DataView(buf.buffer);
    const ascii = (o: number, s: string) => {
      for (let i = 0; i < s.length; i++) buf[o + i] = s.charCodeAt(i);
    };
    ascii(0, "RIFF");
    v.setUint32(4, 36 + dataBytes, true);
    ascii(8, "WAVE");
    ascii(12, "fmt ");
    v.setUint32(16, 16, true);
    v.setUint16(20, 3, true); // IEEE float
    v.setUint16(22, 1, true);
    v.setUint32(24, sr, true);
    v.setUint32(28, sr * bps, true);
    v.setUint16(32, bps, true);
    v.setUint16(34, bitDepth, true);
    ascii(36, "data");
    v.setUint32(40, dataBytes, true);
    if (bitDepth === 64) v.setFloat64(44 + spikeIdx * bps, spikeVal, true);
    else v.setFloat32(44 + spikeIdx * bps, spikeVal, true);
    return buf;
  };

  // 1. Float32 1e38 spike overflows float32 power to Infinity; mixcheck + writeMixcheckPng must succeed without crashing colormap().
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-float-wav-"));
  try {
    const wav32 = decodeWav(makeFloatWav(32, 5000, 4000, 2048, 1e38));
    const report32 = mixcheck({ name: "t", path: "t.wav", channels: wav32.channels, sampleRate: 4000 });
    const pngPath = join(dir, "mixcheck.png");
    assert.doesNotThrow(() => writeMixcheckPng(pngPath, wav32.channels, 4000, report32));
    assert.ok(readFileSync(pngPath).length > 8, "mixcheck PNG must be written cleanly");

    // 2. Float64 1e40 narrows to Float32 Infinity unless narrowed before Number.isFinite; decodeWav must sanitize it to 0.
    const wav64 = decodeWav(makeFloatWav(64, 64, 4000, 10, 1e40));
    assert.equal(wav64.channels[0][10], 0, "float64 value overflowing float32 must sanitize to 0");
    assert.equal(Number.isFinite(wav64.channels[0][10]), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // 3. directiveBanks handles 200,000 tokens on a single // @samples line without stack overflow and caps at MAX_DIRECTIVE_BANKS.
  const banks = directiveBanks(`// @samples ${"a ".repeat(200_000)}`);
  assert.equal(banks.length, MAX_DIRECTIVE_BANKS);

  // 4. flamClusters merges >125,000 events without RangeError: Maximum call stack size exceeded.
  const sr = 8000;
  const ch = new Float32Array(sr * 3600);
  const pulse = (ms: number) => {
    const s = Math.floor((ms / 1000) * sr);
    for (let k = 0; k < 16 && s + k < ch.length; k++) ch[s + k] = (k % 2 === 0 ? 1 : -1) * 0.9;
  };
  for (let b = 0; b < 3; b++) {
    pulse(b * 30000 + 500);
    pulse(b * 30000 + 508);
  }
  for (let b = 0; b < 115; b++) {
    let t = b * 30000 + 8000;
    let idx = 0;
    while (t < b * 30000 + 22000) {
      pulse(t);
      t += idx++ % 2 === 0 ? 7 : 12;
    }
  }
  assert.doesNotThrow(() => {
    mixcheck({ name: "flam", path: "flam.wav", channels: [ch], sampleRate: sr }, { bpm: 1, meter: [2, 16] });
  }, "mixcheck flamClusters must merge large flam groups without stack overflow");
});

test("Pass 36: dsp.ts prevents finite float32 overflow to Infinity/NaN in integratedLoudness/applyGain/limit/normalizeLoudness, and render.ts/browser.ts/electron-host.ts bound host.fresh()", async () => {
  const { integratedLoudness, normalizeLoudness, samplePeak } = await import("../dsp.ts");
  const { decodeWav, encodeWav } = await import("../wav.ts");

  // 1. 6-channel (5.1) float WAV with quiet sine on ch0 and 1e37 spike on LFE (ch3, weight 0):
  //    normalizeLoudness must NOT overflow to Infinity -> NaN or poison samplePeak().
  const sr = 48000;
  const frames = sr * 2;
  const chs = Array.from({ length: 6 }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) chs[0][i] = 1e-3 * Math.sin((2 * Math.PI * 440 * i) / sr);
  chs[3][sr] = 1e37;
  const decoded51 = decodeWav(encodeWav(chs, sr, 32));
  const norm = normalizeLoudness(decoded51.channels, sr, -14, -1);
  assert.equal(norm.silent, false);
  assert.equal(Number.isFinite(norm.limiterReductionDb), true, "limiterReductionDb must remain finite");
  assert.equal(Number.isFinite(norm.outputPeakDb), true, "outputPeakDb must remain finite");
  assert.equal(Number.isNaN(decoded51.channels[3][sr]), false, "LFE sample must not become NaN");
  assert.equal(Number.isFinite(samplePeak(decoded51.channels)), true, "samplePeak must remain finite");

  // 2. Mono float32 WAV with extreme finite 3.4e38 sine must not overflow K-weighting into NaN.
  const extremeMono = [new Float32Array(sr)];
  for (let i = 0; i < sr; i++) extremeMono[0][i] = 3.4e38 * Math.sin((2 * Math.PI * 440 * i) / sr);
  const lufs = integratedLoudness(extremeMono, sr);
  assert.equal(Number.isFinite(lufs), true, "integratedLoudness must stay finite on extreme finite float32 samples");

  // 3. cli/render.ts wraps host.fresh() inside withWatchdog, and cli/browser.ts + cli/electron-host.ts
  //    revoke tokens and bound teardown inside fresh().
  const renderSrc = readFileSync(resolve(process.cwd(), "cli", "render.ts"), "utf8");
  assert.doesNotMatch(renderSrc, /await host\.fresh\(\);/, "all host.fresh() calls in cli/render.ts must run inside withWatchdog");
  const browserSrc = readFileSync(resolve(process.cwd(), "cli", "browser.ts"), "utf8");
  const freshBlock = browserSrc.slice(browserSrc.indexOf("async fresh()"), browserSrc.indexOf("async recover()"));
  assert.match(freshBlock, /revokeRenderPageToken\(old\)/);
  assert.match(freshBlock, /bounded\(old\.close\(\{ runBeforeUnload: false \}\)/);
  assert.match(freshBlock, /await host\.recover\(\)/);
  const electronHostSrc = readFileSync(resolve(process.cwd(), "cli", "electron-host.ts"), "utf8");
  const ehFreshBlock = electronHostSrc.slice(electronHostSrc.indexOf("async fresh()"), electronHostSrc.indexOf("async recover()"));
  assert.match(ehFreshBlock, /revokeRenderPageToken\(current\.page\)/);
  assert.ok(
    ehFreshBlock.indexOf("destroy(old)") < ehFreshBlock.indexOf("await openPage()"),
    "electron-host fresh() must destroy old window before opening replacement",
  );
});

test("Pass 41: Hydra blocks GLSL injection via setFunction/userArgs/step.name/render, clears timers on reset, and resets wedged frames", async () => {
  const { spawnSync } = await import("node:child_process");
  const ROOT = process.cwd();
  const hydraHardeningUrl = pathToFileURL(join(ROOT, "hydra/hardening.ts")).href;
  const genFactoryUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/generator-factory.js")).href;
  const outputUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/output.js")).href;
  const sourceUrl = pathToFileURL(join(ROOT, "node_modules/hydra-synth/src/hydra-source.js")).href;

  const childScript = `
    import assert from "node:assert/strict";
    import GeneratorFactory from ${JSON.stringify(genFactoryUrl)};
    import Output from ${JSON.stringify(outputUrl)};
    import HydraSource from ${JSON.stringify(sourceUrl)};
    import { hardenHydraRuntime } from ${JSON.stringify(hydraHardeningUrl)};

    const renderedFrags = [];
    const fakeRegl = Object.assign(
      (cfg) => {
        if (cfg && typeof cfg.frag === "string") renderedFrags.push(cfg.frag);
        return () => {};
      },
      {
        buffer: () => ({ subdata() {} }),
        prop: (k) => () => k,
        texture: () => ({ width: 64, height: 64, destroy() {}, subimage() {} }),
        framebuffer: () => ({ width: 64, height: 64, color: [{ subimage() {} }], resize() {} }),
      },
    );
    const outputs = Array.from({ length: 4 }, (_, i) => new Output({ regl: fakeRegl, precision: "mediump", label: "o" + i, width: 64, height: 64 }));
    const sources = Array.from({ length: 4 }, (_, i) => new HydraSource({ regl: fakeRegl, width: 64, height: 64, label: "s" + i }));
    const gen = new GeneratorFactory(outputs[0]);
    const synth = { ...gen.generators };
    for (let i = 0; i < 4; i++) { synth["o" + i] = outputs[i]; synth["s" + i] = sources[i]; }
    synth.o = outputs;
    synth.s = sources;
    synth.hush = () => {};
    synth.setFunction = gen.setFunction.bind(gen);
    const hydraObj = { synth, generator: gen, o: outputs, s: sources, tick() {}, render() {}, hush() {} };
    const { resetSketch } = hardenHydraRuntime(hydraObj, synth);

    // 1. setFunction rejects preprocessor directives, loops, brace breakouts, backslashes, and string defaults.
    assert.throws(
      () => synth.setFunction({ name: "ppBomb", type: "src", inputs: [], glsl: "return vec4(0.0); }\\n#define A0 (1.0)\\nvec4 _x(vec2 _st) { return vec4(A0);" }),
      /preprocessor|unmatched closing brace/,
    );
    assert.throws(
      () => synth.setFunction({ name: "loopBomb", type: "src", inputs: [], glsl: "vec4 s = vec4(0.0); for (int i = 0; i < 10000; i++) { s += vec4(0.1); } return s;" }),
      /loop statements/,
    );
    assert.throws(
      () => synth.setFunction({ name: "whileBomb", type: "src", inputs: [], glsl: "while(true){} return vec4(0.0);" }),
      /loop statements/,
    );
    assert.throws(
      () => synth.setFunction({ name: "strDefault", type: "src", inputs: [{ name: "x", type: "float", default: "1.0); for(;;){} //" }], glsl: "return vec4(x);" }),
      /number or boolean/,
    );

    // 2. Raw string userArgs on built-in Hydra functions must be rejected (no raw GLSL interpolation).
    assert.throws(
      () => synth.osc("60.0, 0.1, 0.0); for (int i = 0; i < 10000; i++) {} //").out(outputs[0]),
      /raw GLSL strings/,
    );

    // 3. Mutating step.name on a GlslSource transform chain must NOT inject GLSL into compiled fragment shader.
    const chain = synth.osc(10, 0.1, 0.5);
    chain.transforms[0].name = "osc(st, 60.0, 0.1, 0.0); for (int i = 0; i < 9999; i++) {} //";
    renderedFrags.length = 0;
    chain.out(outputs[0]);
    assert.ok(renderedFrags.length > 0, "expected sanitized chain.out() to compile");
    assert.equal(renderedFrags[0].includes("9999"), false, "mutated step.name must not leak into compiled GLSL");

    // 4. Clean custom setFunction with numeric default and loop-free GLSL still compiles and renders.
    synth.setFunction({
      name: "cleanTint",
      type: "color",
      inputs: [{ name: "amt", type: "float", default: 0.5 }],
      glsl: "return vec4(_c0.rgb * amt, _c0.a);",
    });
    synth.osc(10).cleanTint(0.8).out(outputs[0]);
    resetSketch();
    console.log("HYDRA_PASS41_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `Hydra Pass 41 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS41_OK/);

  // 5. hydra/main.ts tracks & revokes sketch timers on reset, and HydraCanvas.tsx resets wedged frames after timeout.
  const hydraMainSrc = readFileSync(join(ROOT, "hydra/main.ts"), "utf8");
  assert.match(hydraMainSrc, /function clearSketchTimers\(\)/);
  assert.match(hydraMainSrc, /installScopedTimers\(/);
  assert.match(hydraMainSrc, /clearSketchTimers\(\);[\s\S]{0,160}resetSketch\(\);/);
  const hydraCanvasSrc = readFileSync(join(ROOT, "src/components/HydraCanvas.tsx"), "utf8");
  assert.match(hydraCanvasSrc, /HYDRA_EVAL_TIMEOUT_MS/);
  assert.match(hydraCanvasSrc, /Visuals sketch timed out; resetting visuals frame\./);
});

test("Pass 42: Hydra blocks GLSL exponential call-DAG & recursive setFunction chains, revokes listeners on reset, and avoids blocklisting innocent sketches after async freeze", async () => {
  const { spawnSync } = await import("node:child_process");
  const ROOT = process.cwd();
  const hardeningUrl = pathToFileURL(join(ROOT, "hydra/hardening.ts")).href;
  const childScript = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(hardeningUrl)};

    class GlslSource {
      constructor(opts) { this.transforms = opts?.transforms ?? []; this.synth = opts?.synth; }
      out(o) { return o; }
    }
    const glslTransforms = {
      solid: { name: "solid", type: "src", inputs: [], glsl: "return vec4(0.0);" },
    };
    const generators = {};
    class SourceClass extends GlslSource {}
    const generator = {
      glslTransforms,
      generators,
      sourceClass: SourceClass,
      currentFunctions: [],
      setFunction(cfg) {
        this.glslTransforms[cfg.name] = cfg;
        this.generators[cfg.name] = () => new this.sourceClass({ transforms: [cfg], synth });
        this.sourceClass.prototype[cfg.name] = function() {
          return new this.constructor({ transforms: [...this.transforms, cfg], synth });
        };
      },
    };
    const synth = {
      setFunction: (cfg) => generator.setFunction(cfg),
      solid: () => new SourceClass({ transforms: [glslTransforms.solid], synth }),
      render: () => {},
      o0: { draw: () => {}, render: () => {}, tick: () => {} },
      o1: { draw: () => {}, render: () => {}, tick: () => {} },
      o2: { draw: () => {}, render: () => {}, tick: () => {} },
      o3: { draw: () => {}, render: () => {}, tick: () => {} },
      s0: { clear: () => {} },
      s1: { clear: () => {} },
      s2: { clear: () => {} },
      s3: { clear: () => {} },
    };
    const hydra = { synth, generator, o: [synth.o0, synth.o1, synth.o2, synth.o3], s: [synth.s0, synth.s1, synth.s2, synth.s3] };
    const { resetSketch } = hardenHydraRuntime(hydra, synth);

    // 1. Direct self-recursion must be rejected.
    assert.throws(
      () => synth.setFunction({ name: "selfRec", type: "color", inputs: [], glsl: "return selfRec(_c0);" }),
      /recursively/,
    );

    // 2. Exponential custom call DAG (f_k calling f_{k-1} twice) must be rejected once expanded weight exceeds cap (32).
    synth.setFunction({ name: "f0", type: "color", inputs: [], glsl: "return _c0;" });
    synth.setFunction({ name: "f1", type: "color", inputs: [], glsl: "return f0(_c0) * 0.5 + f0(_c0) * 0.5;" });
    synth.setFunction({ name: "f2", type: "color", inputs: [], glsl: "return f1(_c0) * 0.5 + f1(_c0) * 0.5;" });
    synth.setFunction({ name: "f3", type: "color", inputs: [], glsl: "return f2(_c0) * 0.5 + f2(_c0) * 0.5;" });
    synth.setFunction({ name: "f4", type: "color", inputs: [], glsl: "return f3(_c0) * 0.5 + f3(_c0) * 0.5;" });
    assert.throws(
      () => synth.setFunction({ name: "f5", type: "color", inputs: [], glsl: "return f4(_c0) * 0.5 + f4(_c0) * 0.5;" }),
      /call-graph expansion/,
    );

    // 3. Re-registering an earlier function to create mutual recursion (f0 -> f1 -> f0) must be rejected.
    assert.throws(
      () => synth.setFunction({ name: "f0", type: "color", inputs: [], glsl: "return f1(_c0);" }),
      /cyclic/,
    );

    // 4. resetSketch() clears the custom call graph so subsequent sketches start fresh.
    resetSketch();
    synth.setFunction({ name: "f0", type: "color", inputs: [], glsl: "return _c0;" });
    console.log("HYDRA_PASS42_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `Hydra Pass 42 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS42_OK/);

  const hydraMainSrc = readFileSync(join(ROOT, "hydra/main.ts"), "utf8");
  assert.match(hydraMainSrc, /installScopedEventListeners\(/);
  assert.match(hydraMainSrc, /scopedListeners\.resetEpoch\(\)/);
  assert.match(hydraMainSrc, /scopedListeners\.addHostListener\(window,\s*"message"/);
  const hydraCanvasSrc = readFileSync(join(ROOT, "src/components/HydraCanvas.tsx"), "utf8");
  assert.match(hydraCanvasSrc, /activeVisualsOnFrame === null \|\| activeVisualsOnFrame === code/);
});

test("Pass 43: Hydra rejects GLSL backslash line-continuations/NUL inside comments and locks/seals WebGL contexts and prototypes", async () => {
  const { spawnSync } = await import("node:child_process");
  const ROOT = process.cwd();
  const hardeningUrl = pathToFileURL(join(ROOT, "hydra/hardening.ts")).href;
  const graphicsUrl = pathToFileURL(join(ROOT, "shared/graphics-budget.ts")).href;
  const childScript = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(hardeningUrl)};
    import { installGraphicsAllocationGuards, sealWebglPrototypes } from ${JSON.stringify(graphicsUrl)};

    class GlslSource {
      constructor(opts) { this.transforms = opts?.transforms ?? []; this.synth = opts?.synth; }
      out(o) { return o; }
    }
    const glslTransforms = {
      solid: { name: "solid", type: "src", inputs: [], glsl: "return vec4(0.0);" },
    };
    const generators = {};
    class SourceClass extends GlslSource {}
    const generator = {
      glslTransforms,
      generators,
      sourceClass: SourceClass,
      currentFunctions: [],
      setFunction(cfg) {
        this.glslTransforms[cfg.name] = cfg;
        this.generators[cfg.name] = () => new this.sourceClass({ transforms: [cfg], synth });
        this.sourceClass.prototype[cfg.name] = function() {
          return new this.constructor({ transforms: [...this.transforms, cfg], synth });
        };
      },
    };
    const synth = {
      setFunction: (cfg) => generator.setFunction(cfg),
      solid: () => new SourceClass({ transforms: [glslTransforms.solid], synth }),
      render: () => {},
      o0: { draw: () => {}, render: () => {}, tick: () => {} },
      o1: { draw: () => {}, render: () => {}, tick: () => {} },
      o2: { draw: () => {}, render: () => {}, tick: () => {} },
      o3: { draw: () => {}, render: () => {}, tick: () => {} },
      s0: { clear: () => {} },
      s1: { clear: () => {} },
      s2: { clear: () => {} },
      s3: { clear: () => {} },
    };
    const hydra = { synth, generator, o: [synth.o0, synth.o1, synth.o2, synth.o3], s: [synth.s0, synth.s1, synth.s2, synth.s3] };
    hardenHydraRuntime(hydra, synth);

    // 1. Line-comment backslash splicing \`// \\\\\` + \`/*\` must be rejected.
    assert.throws(
      () => synth.setFunction({
        name: "spliceLine",
        type: "src",
        inputs: [],
        glsl: [
          "// \\\\",
          "/*",
          "#define SECRET 1.0",
          "for (int i = 0; i < 1000; i++) {}",
          "// */",
          "return vec4(1.0);",
        ].join("\\n"),
      }),
      /backslash|line continuation/i,
    );

    // 2. Block-comment backslash splicing \`/* *\\\\\` + \`/\` must be rejected.
    assert.throws(
      () => synth.setFunction({
        name: "spliceBlock",
        type: "src",
        inputs: [],
        glsl: "/* *\\\\\\n/ for (int i = 0; i < 1000; i++) {} // */\\nreturn vec4(1.0);",
      }),
      /backslash|line continuation/i,
    );

    // 3. NUL byte inside comment must be rejected.
    assert.throws(
      () => synth.setFunction({
        name: "nulComment",
        type: "src",
        inputs: [],
        glsl: "// hi\\x00there\\nreturn vec4(1.0);",
      }),
      /NUL/i,
    );

    // 4. allowWebglContext gate + sealWebglPrototypes prevent retrieving or patching WebGL contexts.
    class FakeWebGLRenderingContext { drawArrays() {} }
    globalThis.WebGLRenderingContext = FakeWebGLRenderingContext;
    class FakeCanvas {
      constructor() { this._w = 100; this._h = 100; }
      get width() { return this._w; }
      set width(v) { this._w = v; }
      get height() { return this._h; }
      set height(v) { this._h = v; }
      getContext(id) { return id === "webgl" ? hostGl : { id }; }
    }
    const hostGl = new FakeWebGLRenderingContext();
    globalThis.HTMLCanvasElement = FakeCanvas;
    let allowWebgl = true;
    installGraphicsAllocationGuards({ allowWebglContext: () => allowWebgl });
    const c = new FakeCanvas();
    assert.equal(c.getContext("webgl"), hostGl, "host init must obtain WebGL context");
    allowWebgl = false;
    sealWebglPrototypes(hostGl);
    assert.equal(c.getContext("webgl"), null, "post-init getContext('webgl') must return null");
    assert.equal(c.getContext("webgl2"), null, "post-init getContext('webgl2') must return null");
    assert.equal(c.getContext("experimental-webgl"), null, "post-init getContext('experimental-webgl') must return null");
    assert.ok(c.getContext("2d") !== null, "2d canvas contexts must remain available for s0.init()");
    assert.throws(() => { WebGLRenderingContext.prototype.drawArrays = () => {}; }, TypeError);
    assert.throws(() => { hostGl.drawArrays = () => {}; }, TypeError);
    console.log("HYDRA_PASS43_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `Hydra Pass 43 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS43_OK/);

  const hydraMainSrc = readFileSync(join(ROOT, "hydra/main.ts"), "utf8");
  assert.match(hydraMainSrc, /allowWebglContext:\s*\(\)\s*=>\s*allowHostWebglContext/);
  assert.match(hydraMainSrc, /allowHostWebglContext\s*=\s*false;/);
  assert.match(hydraMainSrc, /sealWebglPrototypes\(hostGl\);/);
  assert.match(hydraMainSrc, /pruneAddedDomNodes:\s*true/);
});

test("Pass 44: Hydra blocks s0.init NDArray/mipmap/cyclic-array OOM, GLSL builtin fan-out, o0.draw leaks, mouse.enabled detach, synthetic webglcontextlost, and CLI analyze/listen bounds", async () => {
  const { readFileSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const ROOT = process.cwd();

  const hardeningUrl = pathToFileURL(join(ROOT, "hydra/hardening.ts")).href;
  const childScript = `
    import assert from "node:assert/strict";
    import { hardenHydraRuntime } from ${JSON.stringify(hardeningUrl)};

    // Build minimal Hydra fixture with non-configurable mouse.enabled (matching real hydra-synth/src/lib/mouse.js).
    let listenersDetached = false;
    const rawMods = { shift: false, control: false, alt: false, meta: false };
    const realMouse = { element: {} };
    Object.defineProperties(realMouse, {
      enabled: { get: () => !listenersDetached, set: (v) => { if (!v) listenersDetached = true; }, enumerable: true },
      x: { get: () => 42, enumerable: true },
      y: { get: () => 84, enumerable: true },
      buttons: { get: () => 0, enumerable: true },
      mods: { get: () => rawMods, enumerable: true },
    });

    class FakeSource {
      init() {}
      clear() {}
      tick() {}
      getTexture() { return {}; }
    }
    class FakeOutput {
      constructor() {
        this.draw = () => {};
        this.regl = () => (() => {});
        this.uniforms = {};
      }
      render(passes) { this.draw = this.regl(passes); }
      tick() {}
      resize() {}
      getCurrent() { return {}; }
      getTexture() { return {}; }
    }
    const sources = Array.from({ length: 4 }, () => Object.assign(new FakeSource(), {
      regl: { texture: () => ({ destroy() {} }) },
    }));
    const outputs = Array.from({ length: 4 }, () => new FakeOutput());
    const gen = {
      glslTransforms: {},
      generators: {},
      setFunction(cfg) { this.glslTransforms[cfg.name] = cfg; },
      _addMethod() {},
    };
    const synth = {
      mouse: realMouse,
      s0: sources[0], s1: sources[1], s2: sources[2], s3: sources[3],
      o0: outputs[0], o1: outputs[1], o2: outputs[2], o3: outputs[3],
      setFunction(cfg) { gen.setFunction(cfg); },
      render() {},
      hush() {},
    };
    const hydra = { generator: gen, synth, tick() {}, s: sources, o: outputs };
    hardenHydraRuntime(hydra, synth);

    // 1. s0.init() rejects NDArray-like descriptors, cyclic arrays, and params.mipmap.
    assert.throws(() => sources[0].init({ src: { data: [0], shape: [4096, 4096, 4], stride: [0, 0, 0] } }), /NDArray|mipmap/);
    const cyclic = [];
    cyclic[0] = cyclic;
    assert.throws(() => sources[0].init({ src: cyclic }), /canvas|TypedArray/);
    assert.throws(() => sources[0].init({ src: null }, { mipmap: [{ data: [0], shape: [16, 16, 4] }] }), /parameter "mipmap" is not allowed/);

    // 2. o0.draw getter is hidden outside tickFrame (hostOutputResourceDepth <= 0).
    assert.equal(outputs[0].draw, undefined, "o0.draw must not expose raw REGLCommand to untrusted sketches");

    // 3. Built-in GLSL fan-out (_noise / voronoi) is bounded in setFunction().
    const heavyNoise = Array.from({ length: 20 }, () => "_noise(vec3(st, 0.0))").join(" + ");
    assert.throws(() => synth.setFunction({ name: "heavyFn", type: "src", glsl: "return vec4(" + heavyNoise + ", 0.0, 0.0, 1.0);" }), /operation cost exceeds limit/);
    synth.setFunction({ name: "mildFn", type: "src", glsl: "return vec4(_noise(vec3(st, 0.0)), 0.0, 0.0, 1.0);" });

    // 4. synth.mouse facade detaches untrusted hydra-synth mouse listeners at init, prevents
    //    mouse.enabled = false from detaching the host replacement, and freezes mods.
    assert.equal(listenersDetached, true, "hardenHydraRuntime must detach untrusted hydra-synth mouse listeners");
    synth.mouse.enabled = false;
    assert.equal(synth.mouse.enabled, true, "mouse.enabled = false must not disable host mouse facade");
    assert.equal(synth.mouse.x, 0);
    assert.equal(synth.mouse.y, 0);
    assert.equal(Object.isFrozen(synth.mouse.mods), true);
    assert.equal("element" in synth.mouse, false);
    console.log("HYDRA_PASS44_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `Hydra Pass 44 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /HYDRA_PASS44_OK/);

  const hydraMainSrc = readFileSync(join(ROOT, "hydra/main.ts"), "utf8");
  assert.match(hydraMainSrc, /type === "webglcontextlost" \|\| type === "webglcontextrestored"/);
  assert.match(hydraMainSrc, /restoreHydraSurface\(\)/);

  const analyzeSrc = readFileSync(join(ROOT, "cli/analyze.ts"), "utf8");
  assert.match(analyzeSrc, /"-map_metadata", "-1"/);
  assert.match(analyzeSrc, /"-t", \(\(capFrames \+ 1\) \/ ANALYSIS_RATE\)\.toFixed\(6\), "-fs", String\(byteLimit \+ 65536\)/);
});

test("Pass 71: pre-decode MP3-in-WAV fake ID3v2 and MP4 E-AC-3 strmtyp=3 OOM bypasses are rejected", () => {
  // 1. Fake ID3v2 header inside MP3-in-WAV (0x0055 & 0x0050) data chunk must NOT skip hidden MPEG frames.
  const mp3Frame8k = new Uint8Array(72); // MPEG-2.5 Layer 3 8kHz 8kbps stereo (576 samples/frame)
  mp3Frame8k[0] = 0xff;
  mp3Frame8k[1] = 0xe3;
  mp3Frame8k[2] = 0x18;
  mp3Frame8k[3] = 0x00;
  const mp3Frame48k = new Uint8Array(96); // MPEG-1 Layer 3 48kHz 32kbps mono (1152 samples/frame)
  mp3Frame48k[0] = 0xff;
  mp3Frame48k[1] = 0xfb;
  mp3Frame48k[2] = 0x14;
  mp3Frame48k[3] = 0xc0;
  const buildMp3InWavWithFakeId3 = (audioFormat: number, nHidden: number): Uint8Array => {
    const id3BodyLen = nHidden * 72;
    const dataLen = 10 + id3BodyLen + 96;
    const wav = new Uint8Array(44 + dataLen);
    const dv = new DataView(wav.buffer);
    wav.set([0x52, 0x49, 0x46, 0x46], 0);
    dv.setUint32(4, 36 + dataLen, true);
    wav.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
    dv.setUint32(16, 16, true);
    dv.setUint16(20, audioFormat, true);
    dv.setUint16(22, 1, true);
    dv.setUint32(24, 48000, true);
    dv.setUint32(28, 4000, true);
    dv.setUint16(32, 1, true);
    dv.setUint16(34, 0, true);
    wav.set([0x64, 0x61, 0x74, 0x61], 36);
    dv.setUint32(40, dataLen, true);
    wav.set(
      [
        0x49,
        0x44,
        0x33,
        3,
        0,
        0,
        (id3BodyLen >> 21) & 0x7f,
        (id3BodyLen >> 14) & 0x7f,
        (id3BodyLen >> 7) & 0x7f,
        id3BodyLen & 0x7f,
      ],
      44,
    );
    for (let i = 0; i < nHidden; i++) wav.set(mp3Frame8k, 54 + i * 72);
    wav.set(mp3Frame48k, 54 + id3BodyLen);
    return wav;
  };
  for (const fmt of [0x0055, 0x0050]) {
    const res = estimateEncodedAudioSamples(buildMp3InWavWithFakeId3(fmt, 5000), 32_000_000, 48000);
    assert.equal(res.ok, false, `MP3-in-WAV (0x${fmt.toString(16)}) with fake ID3v2 must be rejected`);
  }
  // Standalone MP3 with legitimate leading ID3v2 metadata tag + valid frame still passes.
  const validStandaloneMp3 = new Uint8Array(10 + 16 + 96 * 2);
  validStandaloneMp3.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 16], 0);
  validStandaloneMp3.set(mp3Frame48k, 26);
  validStandaloneMp3.set(mp3Frame48k, 26 + 96);
  const standaloneRes = estimateEncodedAudioSamples(validStandaloneMp3, 100_000, 48000);
  assert.equal(standaloneRes.ok, true, "standalone MP3 with valid leading ID3v2 must still pass");

  // 2. MP4 E-AC-3 chunks starting with reserved strmtyp === 3 must not mask hidden 5.1ch frames.
  const box = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + body.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, out.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
  };
  const concatBytes = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((a, b) => a + b.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const buildEac3Mp4 = (strmtypByte2: number): Uint8Array => {
    const nChunks = 20;
    const chunkSize = 4096;
    const mdatBody = new Uint8Array(nChunks * chunkSize);
    for (let c = 0; c < nChunks; c++) {
      const off = c * chunkSize;
      // frmsiz=2047 (4096 B), fscod=0 (48kHz), numblkscod=0 (256 samples), acmod=1, lfeon=0 (1ch), bsid=16
      mdatBody.set([0x0b, 0x77, strmtypByte2, 0xff, 0x02, 0x80, 0x00], off);
      // Pack 21 valid 192-byte 32kHz 5.1ch E-AC-3 frames inside bytes 8..4095
      for (let f = 0; f < 21; f++) {
        mdatBody.set([0x0b, 0x77, 0x00, 0x5f, 0xbf, 0x80, 0x00], off + 8 + f * 192);
      }
    }
    const ftyp = box("ftyp", new TextEncoder().encode("isom\x00\x00\x02\x00isom"));
    const mvhdBody = new Uint8Array(100);
    new DataView(mvhdBody.buffer).setUint32(12, 48000, false);
    new DataView(mvhdBody.buffer).setUint32(16, nChunks * 256, false);
    const mdhdBody = new Uint8Array(24);
    new DataView(mdhdBody.buffer).setUint32(12, 48000, false);
    new DataView(mdhdBody.buffer).setUint32(16, nChunks * 256, false);
    const hdlrBody = new Uint8Array(25);
    hdlrBody.set(new TextEncoder().encode("soun"), 8);
    const ec3Body = new Uint8Array(28);
    new DataView(ec3Body.buffer).setUint16(16, 1, false);
    new DataView(ec3Body.buffer).setUint32(24, 48000 << 16, false);
    const stsd = box("stsd", concatBytes(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), box("ec-3", ec3Body)));
    const sttsBody = new Uint8Array(16);
    new DataView(sttsBody.buffer).setUint32(4, 1, false);
    new DataView(sttsBody.buffer).setUint32(8, nChunks, false);
    new DataView(sttsBody.buffer).setUint32(12, 256, false);
    const stscBody = new Uint8Array(20);
    new DataView(stscBody.buffer).setUint32(4, 1, false);
    new DataView(stscBody.buffer).setUint32(8, 1, false);
    new DataView(stscBody.buffer).setUint32(12, 1, false);
    new DataView(stscBody.buffer).setUint32(16, 1, false);
    const stszBody = new Uint8Array(12);
    new DataView(stszBody.buffer).setUint32(4, chunkSize, false);
    new DataView(stszBody.buffer).setUint32(8, nChunks, false);
    const stcoBody = new Uint8Array(8 + nChunks * 4);
    new DataView(stcoBody.buffer).setUint32(4, nChunks, false);
    const mdatOffset = ftyp.length + 8;
    for (let c = 0; c < nChunks; c++) new DataView(stcoBody.buffer).setUint32(8 + c * 4, mdatOffset + c * chunkSize, false);
    const stbl = box("stbl", concatBytes(stsd, box("stts", sttsBody), box("stsc", stscBody), box("stsz", stszBody), box("stco", stcoBody)));
    const moov = box("moov", concatBytes(box("mvhd", mvhdBody), box("trak", box("mdia", concatBytes(box("mdhd", mdhdBody), box("hdlr", hdlrBody), box("minf", stbl))))));
    return concatBytes(ftyp, box("mdat", mdatBody), moov);
  };
  // strmtyp = 3 -> byte 2 high bits 11 -> 0xC7 (with frmsiz high bits 111)
  const reservedRes = estimateEncodedAudioSamples(buildEac3Mp4(0xc7), 1_000_000, 48000);
  assert.equal(reservedRes.ok, false, "MP4 E-AC-3 with reserved strmtyp=3 hiding over-budget inner frames must be rejected");
  // strmtyp = 0 -> byte 2 high bits 00 -> 0x07 (valid 4096-byte independent frame)
  const validRes = estimateEncodedAudioSamples(buildEac3Mp4(0x07), 1_000_000, 48000);
  assert.equal(validRes.ok, true, "MP4 E-AC-3 with valid strmtyp=0 independent frames within budget must still pass");
});

test("Pass 71: SVG <feImage href='#nestedSvg'>, AudioWorkletNode parameterData TOCTOU, IIRFilterNode, Worklet seal, epoch-gated rejections, WebGL cube-map cap, float16 ImageData, and baseline DOM restore", () => {
  // 1. SVG <feImage href="#nestedSvg"> must include nested <svg viewBox> magnification scale.
  const nestedSvgFeImage = new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><svg id="s1" width="64" height="64" viewBox="0 0 1 1"><rect width="1" height="1" fill="red"/></svg><filter id="f1"><feImage href="#s1"/></filter></defs><g transform="scale(64)"><rect width="1" height="1" filter="url(#f1)"/></g></svg>`,
  );
  const svgRes = inspectSvgPayload(nestedSvgFeImage);
  assert.equal(svgRes.ok, false, "SVG <feImage href='#nestedSvg'> exceeding MAX_SVG_TRANSFORM_SCALE must be rejected");
  const benignSvgFeImage = new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs><svg id="s1" width="4" height="4" viewBox="0 0 2 2"><rect width="2" height="2" fill="red"/></svg><filter id="f1"><feImage href="#s1"/></filter></defs><g transform="scale(2)"><rect width="2" height="2" filter="url(#f1)"/></g></svg>`,
  );
  assert.equal(inspectSvgPayload(benignSvgFeImage).ok, true, "benign SVG <feImage href='#nestedSvg'> within scale limit must pass");

  // 2. Child-process runtime tests for AudioWorkletNode single-read TOCTOU, Worklet seal, IIRFilterNode,
  //    epoch-gated rejections (decodeAudioData / createImageBitmap / HTMLImageElement.decode),
  //    WebGL cube-map per-texture cap, ImageData storageFormat: 'float16', and baseline DOM restore.
  const repoRoot = resolve(import.meta.dirname, "../..");
  const childScript = `
    import assert from "node:assert/strict";
    import { installAudioAllocationGuards, lockWebAudioPrototypes } from ${JSON.stringify(pathToFileURL(join(repoRoot, "shared/audio-budget.ts")).href)};
    import { installGraphicsAllocationGuards, MAX_WEBGL_SINGLE_ALLOC_BYTES } from ${JSON.stringify(pathToFileURL(join(repoRoot, "shared/graphics-budget.ts")).href)};
    import { installScopedEventListeners } from ${JSON.stringify(pathToFileURL(join(repoRoot, "shared/frame-sandbox.ts")).href)};

    // --- A. AudioWorkletNode parameterData single-read TOCTOU, IIRFilterNode, Worklet seal, decodeAudioData epoch gate ---
    let workletOptsReceived = null;
    class FakeWorklet {}
    class FakeAudioWorklet extends FakeWorklet {}
    class FakeAudioWorkletNode {
      constructor(_ctx, _name, opts) { workletOptsReceived = opts; }
    }
    let iirCalls = 0;
    class FakeIIRFilterNode {
      constructor(_ctx, opts) { this.opts = opts; iirCalls++; }
    }
    class FakeBaseAudioContext {
      decodeAudioData() { return Promise.resolve({}); }
      createIIRFilter(ff, fb) { iirCalls++; return { ff, fb }; }
    }
    globalThis.Worklet = FakeWorklet;
    globalThis.AudioWorklet = FakeAudioWorklet;
    globalThis.AudioWorkletNode = FakeAudioWorkletNode;
    globalThis.IIRFilterNode = FakeIIRFilterNode;
    globalThis.BaseAudioContext = FakeBaseAudioContext;

    let audioEpoch = 1;
    installAudioAllocationGuards({ asyncEpoch: { getEpoch: () => audioEpoch } });
    lockWebAudioPrototypes();

    // Worklet & Worklet.prototype must be sealed.
    assert.equal(Object.isExtensible(globalThis.Worklet), false, "Worklet constructor must be non-extensible");
    assert.equal(Object.isExtensible(globalThis.Worklet.prototype), false, "Worklet.prototype must be non-extensible");

    // parameterData getter must be read exactly ONCE (cannot return primitive then huge object).
    let pdReads = 0;
    const huge = Object.fromEntries(Array.from({ length: 400 }, (_, i) => ["k" + i, i]));
    new globalThis.AudioWorkletNode({}, "p", {
      get parameterData() {
        pdReads++;
        return pdReads <= 2 ? 1 : huge;
      },
    });
    assert.equal(pdReads, 1, "AudioWorkletNodeOptions.parameterData must be read exactly once");
    assert.equal(workletOptsReceived.parameterData, 1, "parameterData must forward the single-read value, not huge");

    // IIRFilterNode & createIIRFilter must cap sequence<double> at 20 elements (no unbounded generator drain).
    let genSteps = 0;
    function* hugeGen() { while (true) { genSteps++; yield 1; } }
    const ctx = new FakeBaseAudioContext();
    assert.throws(() => ctx.createIIRFilter(hugeGen(), [1]), RangeError);
    assert.ok(genSteps <= 25, "createIIRFilter must stop iterating generator after 20 items, got " + genSteps);
    genSteps = 0;
    assert.throws(() => new globalThis.IIRFilterNode(ctx, { feedforward: [1], feedback: hugeGen() }), RangeError);
    assert.ok(genSteps <= 25, "IIRFilterNode ctor must stop iterating generator after 20 items, got " + genSteps);
    const okIir = ctx.createIIRFilter([1, 0.5], [1, -0.5]);
    assert.equal(okIir.ff.length, 2);
    assert.equal(okIir.fb.length, 2);

    // decodeAudioData synchronous rejection must be epoch-gated.
    let staleDecodeCatch = false;
    ctx.decodeAudioData(new ArrayBuffer(0)).catch(() => { staleDecodeCatch = true; });
    audioEpoch++;
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(staleDecodeCatch, false, "decodeAudioData synchronous rejection must not fire .catch() after epoch advance");

    // --- B. Graphics epoch-gated rejections, ImageData storageFormat: float16, WebGL cube-map per-texture cap ---
    class FakeImageData {
      #w; #h; #sf; #data;
      constructor(w, h, opts) {
        this.#w = w; this.#h = h;
        this.#sf = opts?.storageFormat ?? "uint8";
        this.#data = this.#sf === "float16" ? new Uint16Array(w * h * 4) : new Uint8ClampedArray(w * h * 4);
      }
      get width() { return this.#w; }
      get height() { return this.#h; }
      get storageFormat() { return this.#sf; }
      get data() { return this.#data; }
    }
    class FakeCtx2D {
      createImageData(arg) { return new FakeImageData(arg.width, arg.height, { storageFormat: arg.storageFormat }); }
    }
    class FakeWebGL {
      _boundCube = null;
      createTexture() { return {}; }
      bindTexture(target, tex) { if (target === 0x8513) this._boundCube = tex; }
      getParameter(pname) { return pname === 0x8514 ? this._boundCube : null; }
      texImage2D() {}
    }
    class FakeImage {
      src = "";
      currentSrc = "";
      srcset = "http://[::1";
      parentNode = null;
      decode() { return Promise.resolve(); }
    }
    globalThis.ImageData = FakeImageData;
    globalThis.CanvasRenderingContext2D = FakeCtx2D;
    globalThis.WebGLRenderingContext = FakeWebGL;
    globalThis.HTMLImageElement = FakeImage;
    globalThis.createImageBitmap = () => Promise.resolve({});

    let gfxEpoch = 1;
    const gfx = installGraphicsAllocationGuards({
      maxLiveBytes: 128 * 1024 * 1024,
      asyncEpoch: { getEpoch: () => gfxEpoch },
    });

    // createImageBitmapFromBlob & HTMLImageElement.decode synchronous rejections must be epoch-gated.
    let staleBitmapCatch = false;
    let staleImgDecodeCatch = false;
    globalThis.createImageBitmap(new Blob(["ab"])).catch(() => { staleBitmapCatch = true; });
    const img = new FakeImage();
    img.decode().catch(() => { staleImgDecodeCatch = true; });
    gfxEpoch++;
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(staleBitmapCatch, false, "createImageBitmap synchronous rejection must not fire .catch() after epoch advance");
    assert.equal(staleImgDecodeCatch, false, "HTMLImageElement.decode synchronous rejection must not fire .catch() after epoch advance");

    // ImageData storageFormat: "float16" must bill at 8 BPP on single-arg createImageData(imgData).
    const beforeBytes = gfx.graphics.liveBytes();
    const f16 = new globalThis.ImageData(1024, 1024, { storageFormat: "float16" }); // 8 MiB
    const afterCtor = gfx.graphics.liveBytes();
    assert.equal(afterCtor - beforeBytes, 1024 * 1024 * 8, "ImageData storageFormat: float16 ctor must bill 8 BPP");
    const c2d = new FakeCtx2D();
    c2d.createImageData(f16);
    const afterCopy = gfx.graphics.liveBytes();
    assert.equal(afterCopy - afterCtor, 1024 * 1024 * 8, "createImageData(float16ImageData) must bill 8 BPP");

    // WebGL cube-map faces must be bounded by MAX_WEBGL_SINGLE_ALLOC_BYTES per texture.
    const gl = new FakeWebGL();
    const cubeTex = gl.createTexture();
    gl.bindTexture(0x8513, cubeTex); // TEXTURE_CUBE_MAP
    // 4096x2048 RGBA UNSIGNED_BYTE = 32 MiB per face -> 2 faces = 64 MiB (ok), 3rd face = 96 MiB > 64 MiB (reject)
    gl.texImage2D(0x8515, 0, 0x1908, 4096, 2048, 0, 0x1908, 0x1401, null);
    gl.texImage2D(0x8516, 0, 0x1908, 4096, 2048, 0, 0x1908, 0x1401, null);
    assert.throws(
      () => gl.texImage2D(0x8517, 0, 0x1908, 4096, 2048, 0, 0x1908, 0x1401, null),
      RangeError,
      "3rd 32 MiB cube-map face exceeding MAX_WEBGL_SINGLE_ALLOC_BYTES (" + MAX_WEBGL_SINGLE_ALLOC_BYTES + ") must throw",
    );

    // --- C. Baseline DOM tree restoration in installScopedEventListeners().resetEpoch() ---
    class FakeNode {
      constructor(nodeName, nodeType = 1) {
        this.nodeName = nodeName;
        this.nodeType = nodeType;
        this.parentNode = null;
        this._children = [];
      }
      get firstChild() { return this._children[0] ?? null; }
      get nextSibling() {
        if (!this.parentNode) return null;
        const idx = this.parentNode._children.indexOf(this);
        return idx >= 0 ? (this.parentNode._children[idx + 1] ?? null) : null;
      }
      removeChild(child) {
        const idx = this._children.indexOf(child);
        if (idx < 0) throw new Error("NotFoundError");
        this._children.splice(idx, 1);
        child.parentNode = null;
        return child;
      }
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        this._children.push(child);
        child.parentNode = this;
        return child;
      }
      insertBefore(child, ref) {
        if (child.parentNode) child.parentNode.removeChild(child);
        if (!ref) return this.appendChild(child);
        const idx = this._children.indexOf(ref);
        if (idx < 0) throw new Error("NotFoundError");
        this._children.splice(idx, 0, child);
        child.parentNode = this;
        return child;
      }
    }
    class FakeDoc extends FakeNode {
      constructor() { super("#document", 9); }
      get documentElement() { return this._children.find((c) => c.nodeType === 1) ?? null; }
      get head() { return this.documentElement?._children.find((c) => c.nodeName === "HEAD") ?? null; }
      get body() { return this.documentElement?._children.find((c) => c.nodeName === "BODY") ?? null; }
      get doctype() { return this._children.find((c) => c.nodeType === 10) ?? null; }
    }
    const doc = new FakeDoc();
    const doctype = new FakeNode("html", 10);
    const html = new FakeNode("HTML", 1);
    const head = new FakeNode("HEAD", 1);
    const title = new FakeNode("TITLE", 1);
    const body = new FakeNode("BODY", 1);
    const script = new FakeNode("SCRIPT", 1);
    head.appendChild(title);
    body.appendChild(script);
    html.appendChild(head);
    html.appendChild(body);
    doc.appendChild(doctype);
    doc.appendChild(html);

    const mockWin = {
      Node: FakeNode,
      Document: FakeDoc,
      document: doc,
    };
    const scoped = installScopedEventListeners({ target: mockWin, pruneAddedDomNodes: true, label: "test" });

    // Epoch 1: detach doctype, documentElement, head, body; reparent html into head; append non-baseline node inside detached title.
    const injected = new FakeNode("SPAN", 1);
    title.appendChild(injected);
    doctype.parentNode.removeChild(doctype);
    html.parentNode.removeChild(html);
    head.parentNode.removeChild(head);
    head.appendChild(html);
    assert.equal(doc.documentElement, null);
    assert.equal(doc.doctype, null);

    scoped.resetEpoch();

    // Baseline tree must be restored in exact order, and injected child inside detached <title> pruned.
    assert.deepEqual(doc._children, [doctype, html], "document children [doctype, html] must be restored");
    assert.deepEqual(html._children, [head, body], "html children [head, body] must be restored in order");
    assert.deepEqual(head._children, [title], "head children [title] must be restored");
    assert.deepEqual(body._children, [script], "body children [script] must be restored");
    assert.deepEqual(title._children, [], "injected child inside detached <title> must be pruned");

    console.log("PASS71_CHILD_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], {
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(run.status, 0, `Pass 71 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /PASS71_CHILD_OK/);
});

test("Pass 72: CSS comment token-fusion, Canvas2D font/drop-shadow adjacent-token tokenizer, SVG viewport/drawImage scale, Strudel bmod/nodePools lifecycle, and settling Blob URL cleanup", async () => {
  // 1. SVG <style> comment token-fusion (`alpha/**/url(#m0)`) must be rejected.
  const commentFusionMaskSvg = new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><style>.c0{mask:alpha/**/url(#m0)}</style><defs><mask id="m0"><rect width="256" height="256" fill="white"/></mask></defs><rect class="c0" width="256" height="256" fill="red"/></svg>`,
  );
  assert.equal(
    inspectSvgPayload(commentFusionMaskSvg).ok,
    false,
    "SVG <style> alpha/**/url(#m0) comment token-fusion must be rejected",
  );

  // 2. SVG explicit tiny fixed root viewport with scale-sensitive effects (with and without viewBox) must be rejected.
  for (const [label, svg] of [
    [
      "width=1 height=1 viewBox=0 0 1 1 + filter",
      `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" viewBox="0 0 1 1"><defs><filter id="f" filterUnits="userSpaceOnUse" x="0" y="0" width="1" height="1"><feGaussianBlur stdDeviation="64"/></filter></defs><rect width="1" height="1" fill="red" filter="url(#f)"/></svg>`,
    ],
    [
      "width=0.01 height=0.01 viewBox=0 0 0.01 0.01 + filter",
      `<svg xmlns="http://www.w3.org/2000/svg" width="0.01" height="0.01" viewBox="0 0 0.01 0.01"><defs><filter id="f"><feGaussianBlur stdDeviation="8"/></filter></defs><rect width="0.01" height="0.01" filter="url(#f)"/></svg>`,
    ],
    [
      "width=1 height=1 (no viewBox) + filter",
      `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><defs><filter id="f"><feGaussianBlur stdDeviation="8"/></filter></defs><rect width="1" height="1" filter="url(#f)"/></svg>`,
    ],
  ] as const) {
    assert.equal(
      inspectSvgPayload(new TextEncoder().encode(svg)).ok,
      false,
      `tiny fixed root SVG (${label}) must be rejected`,
    );
  }
  // Pure vector tiny SVG icon (no filters/masks/patterns/markers) remains allowed.
  assert.equal(
    inspectSvgPayload(
      new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>`),
    ).ok,
    true,
    "pure vector small SVG icon without scale-sensitive effects must remain allowed",
  );

  // 3. Strudel sanitizeStrudelHapValue caps bmod to MAX_STRUDEL_HAP_BMODS (2) and charges workletBudget.
  const { MAX_STRUDEL_HAP_BMODS, sanitizeStrudelHapValue } = await import("../../shared/strudel-sandbox.ts");
  assert.equal(MAX_STRUDEL_HAP_BMODS, 2);
  const bmodEntries: Record<string, unknown> = { __ids: Array.from({ length: 16 }, (_, i) => `b${i}`) };
  for (let i = 0; i < 16; i++) bmodEntries[`b${i}`] = { control: "gain", bus: 0 };
  const sanitizedBmodHap = sanitizeStrudelHapValue({ s: "sine", bmod: bmodEntries });
  const cleanBmod = sanitizedBmodHap.bmod as { __ids: string[] };
  assert.equal(cleanBmod.__ids.length, MAX_STRUDEL_HAP_BMODS, "bmod per hap must be capped at MAX_STRUDEL_HAP_BMODS");

  // 4. strudel/main.ts settling-eval setTimeout cleanup revokes tracked Blob URLs synchronously and in microtask.
  const strudelMainSrc = readFileSync(resolve(import.meta.dirname, "../../strudel/main.ts"), "utf8");
  const settlingBlock = strudelMainSrc.match(/if \(isSettling\) \{([\s\S]*?)evalReverbGenerations = 0;\s*\}\s*\},\s*\]\);/);
  assert.ok(settlingBlock, "strudel/main.ts settling-eval cleanup block must exist");
  const blobRevokeMatches = settlingBlock[1].match(/graphicsGuards\.revokeTrackedBlobUrls\(\);/g) ?? [];
  assert.equal(
    blobRevokeMatches.length,
    2,
    "strudel/main.ts settling-eval cleanup must call graphicsGuards.revokeTrackedBlobUrls() in both sync finally and microtask",
  );

  // 5. Child-process runtime tests for Canvas2D filter/font tokenizers, CSSStyleSheet.replace @import/**/,
  //    drawImage SVG magnification, and installSuperdoughAudioNodeLifecycleGuards (bus disconnect & nodePools strip).
  const repoRoot = resolve(import.meta.dirname, "../..");
  const childScript = `
    import assert from "node:assert/strict";
    import { installGraphicsAllocationGuards } from ${JSON.stringify(pathToFileURL(join(repoRoot, "shared/graphics-budget.ts")).href)};
    import { installSuperdoughAudioNodeLifecycleGuards } from ${JSON.stringify(pathToFileURL(join(repoRoot, "shared/strudel-sandbox.ts")).href)};

    class FakeCanvasRenderingContext2D {
      constructor() {
        this._filter = "none";
        this._font = "10px sans-serif";
        this._scaleX = 1;
        this._scaleY = 1;
        this.draws = 0;
      }
      get filter() { return this._filter; }
      set filter(v) { this._filter = v; }
      get font() { return this._font; }
      set font(v) { this._font = v; }
      getTransform() { return { a: this._scaleX, b: 0, c: 0, d: this._scaleY }; }
      drawImage() { this.draws++; }
    }
    class FakeHTMLImageElement {
      constructor(src, nw, nh) { this._src = src; this._nw = nw; this._nh = nh; }
      get src() { return this._src; }
      get currentSrc() { return this._src; }
      get naturalWidth() { return this._nw; }
      get naturalHeight() { return this._nh; }
    }
    class FakeCSSStyleSheet {
      async replace(css) { return this; }
    }

    globalThis.CanvasRenderingContext2D = FakeCanvasRenderingContext2D;
    globalThis.HTMLImageElement = FakeHTMLImageElement;
    globalThis.CSSStyleSheet = FakeCSSStyleSheet;

    installGraphicsAllocationGuards({
      asyncEpoch: { getEpoch: () => 1, isActive: () => true },
    });

    const ctx = new FakeCanvasRenderingContext2D();
    // A. Canvas2D drop-shadow comment-fusion and adjacent-token bypasses must throw RangeError.
    for (const badFilter of [
      "drop-shadow(red/**/9999999px 0px 1024px)",
      "drop-shadow(red+9999999px 0px 1024px)",
      "drop-shadow(#000+9999999px 0px 1024px)",
      "drop-shadow(red.5px 0px 1024px)",
    ]) {
      assert.throws(() => { ctx.filter = badFilter; }, RangeError, "must reject filter: " + badFilter);
    }
    for (const okFilter of [
      "drop-shadow(red 4px 4px 8px)",
      "drop-shadow(#00ffaa 2px 2px 4px)",
      "drop-shadow(rgba(0, 0, 0, 0.5) 2px 2px 4px)",
    ]) {
      ctx.filter = okFilter;
      assert.equal(ctx.filter, okFilter);
    }

    // B. Canvas2D ctx.font adjacent-token bypasses must throw RangeError while benign shorthands pass.
    for (const badFont of [
      "bold+999999px sans-serif",
      "italic+99999in sans-serif",
      "normal+100000em sans-serif",
      "bold.5em sans-serif",
      "700+99999px sans-serif",
    ]) {
      assert.throws(() => { ctx.font = badFont; }, RangeError, "must reject font: " + badFont);
    }
    for (const okFont of [
      "bold 16px sans-serif",
      "italic 14px/1.5 sans-serif",
      '12px/150% "Helvetica Neue", sans-serif',
      "700 24px/2em monospace",
    ]) {
      ctx.font = okFont;
      assert.equal(ctx.font, okFont);
    }

    // C. Reused-frame CSSStyleSheet.prototype.replace must reject @import/**/url(...).
    const sheet = new FakeCSSStyleSheet();
    await assert.rejects(
      () => sheet.replace('@import/**/url("https://example.com/a.css");'),
      RangeError,
      "CSSStyleSheet.replace must reject @import/**/url(...)",
    );

    // D. drawImage must reject >64x magnification of SVG-backed HTMLImageElement (both direct and via CTM).
    const svgImg = new FakeHTMLImageElement("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32'/>", 32, 32);
    assert.throws(() => ctx.drawImage(svgImg, 0, 0, 4096, 4096), RangeError, "128x SVG drawImage must throw");
    ctx._scaleX = 100;
    assert.throws(() => ctx.drawImage(svgImg, 0, 0, 32, 32), RangeError, "100x CTM SVG drawImage must throw");
    ctx._scaleX = 1;
    ctx.drawImage(svgImg, 0, 0, 64, 64);
    assert.equal(ctx.draws, 1, "2x SVG drawImage must pass");

    // E. installSuperdoughAudioNodeLifecycleGuards disconnects bus->target edges on target.disconnect()
    //    and strips Symbol('nodePoolKey') before releaseNodeToPool() inspects it.
    class FakeAudioNode {
      constructor(name) {
        this.name = name;
        this.connectedTo = new Set();
      }
      connect(dest) {
        this.connectedTo.add(dest);
        return dest;
      }
      disconnect(dest) {
        if (dest !== undefined) this.connectedTo.delete(dest);
        else this.connectedTo.clear();
      }
    }
    const audioGlobal = { AudioNode: FakeAudioNode };
    const lifecycle = installSuperdoughAudioNodeLifecycleGuards(audioGlobal);
    const bus0 = new FakeAudioNode("bus0");
    const controller = { buses: {}, getBus(idx) { this.buses[idx] ??= bus0; return this.buses[idx]; } };
    lifecycle.trackBusController(controller);
    const busRef = controller.getBus(0);
    const shifted = new FakeAudioNode("shifted");
    const POOL_KEY = Symbol("nodePoolKey");
    shifted[POOL_KEY] = "filter";
    busRef.connect(shifted);
    assert.equal(busRef.connectedTo.has(shifted), true);
    shifted.disconnect();
    assert.equal(busRef.connectedTo.has(shifted), false, "shifted.disconnect() must automatically disconnect busRef -> shifted");
    assert.equal(shifted[POOL_KEY], undefined, "disconnect() must strip Symbol('nodePoolKey') before nodePools retention");

    console.log("PASS72_CHILD_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], {
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(run.status, 0, `Pass 72 child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /PASS72_CHILD_OK/);
});

test("Pass 85: listen clip/payload size bounds, mixcheck O_NOFOLLOW manifest read, and fd-bound atomic write permissions", async () => {
  const { MAX_LISTEN_CLIP_BYTES, MAX_LISTEN_ROUTER_BODY_BYTES, MAX_LISTEN_SECONDS, MAX_LISTEN_TEMP_WAV_BYTES, listen } = await import("../listen.ts");
  const { stemPaths } = await import("../mixcheck.ts");
  const { writeOutputFileAtomic } = await import("../fs-safe.ts");
  const { chmodSync, existsSync, mkdtempSync, writeFileSync, symlinkSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");

  // 1. encodeClip rejects maxSeconds > MAX_LISTEN_SECONDS.
  assert.throws(
    () => encodeClip([new Float32Array(16)], 8000, MAX_LISTEN_SECONDS + 1),
    /maxSeconds must be between 0 and/,
  );

  // 2. When ffmpeg is unavailable, encodeClip rejects uncompressed WAV fallback exceeding MAX_LISTEN_CLIP_BYTES before allocating.
  const prevFfmpeg = process.env.OMNISYNTH_FFMPEG;
  process.env.OMNISYNTH_FFMPEG = "/nonexistent/ffmpeg-disabled-for-test";
  try {
    const oversizedFrames = Math.ceil((MAX_LISTEN_CLIP_BYTES + 1024) / 2);
    assert.throws(
      () => encodeClip([new Float32Array(oversizedFrames)], 8000, 3600),
      /uncompressed fallback clip would be/,
    );
  } finally {
    if (prevFfmpeg === undefined) delete process.env.OMNISYNTH_FFMPEG;
    else process.env.OMNISYNTH_FFMPEG = prevFfmpeg;
  }

  // 2b. With ffmpeg available, encodeClip rejects inputs whose intermediate 16-bit WAV exceeds MAX_LISTEN_TEMP_WAV_BYTES
  //     before allocating or writing the temporary WAV, and does not pass `-fs` to silently truncate MP3 output.
  if (process.platform !== "win32") {
    const fakeDir = mkdtempSync(join(tmpdir(), "omnisynth-p85-ffmpeg-"));
    try {
      const fakeBin = join(fakeDir, "ffmpeg");
      const invokedFlag = join(fakeDir, "invoked.txt");
      const capturedArgs = join(fakeDir, "args.txt");
      writeFileSync(
        fakeBin,
        `#!/bin/sh\nif [ "$1" = "-version" ]; then exit 0; fi\nprintf '%s\\n' "$@" > "${capturedArgs}"\ntouch "${invokedFlag}"\nlast=""\nfor a in "$@"; do last="$a"; done\nprintf 'ID3FAKE' > "$last"\n`,
      );
      chmodSync(fakeBin, 0o755);
      process.env.OMNISYNTH_FFMPEG = fakeBin;
      // 64 channels sharing a single ~8 MiB Float32Array exceed MAX_LISTEN_TEMP_WAV_BYTES (256 MiB) in 16-bit PCM.
      const singleCh = new Float32Array(Math.ceil((MAX_LISTEN_TEMP_WAV_BYTES - 44) / (64 * 2)) + 1);
      const wideChannels = Array.from({ length: 64 }, () => singleCh);
      assert.throws(
        () => encodeClip(wideChannels, 48000, MAX_LISTEN_SECONDS),
        /intermediate WAV would be/,
      );
      assert.equal(existsSync(invokedFlag), false, "oversized intermediate WAV must reject before invoking ffmpeg");

      // Normal clip still encodes via ffmpeg and omits `-fs`.
      const ok = encodeClip([new Float32Array(128)], 48000, 10);
      assert.equal(ok.format, "mp3");
      assert.equal(existsSync(invokedFlag), true);
      const argsList = readFileSync(capturedArgs, "utf8").trim().split("\n");
      assert.equal(argsList.includes("-fs"), false, "encodeClip must not pass -fs (which silently truncates long MP3 clips)");
    } finally {
      if (prevFfmpeg === undefined) delete process.env.OMNISYNTH_FFMPEG;
      else process.env.OMNISYNTH_FFMPEG = prevFfmpeg;
      rmSync(fakeDir, { recursive: true, force: true });
    }
  }

  // 3. listen() viaRouter fails closed BEFORE base64/JSON serialization when aggregate clips exceed MAX_LISTEN_ROUTER_BODY_BYTES.
  const bigClip = new Uint8Array(Math.ceil((MAX_LISTEN_ROUTER_BODY_BYTES * 3) / 4) + 4096);
  await assert.rejects(
    () =>
      listen({
        file: "huge.wav",
        durationSec: 10,
        clips: [{ label: "A", description: "big", data: bigClip, format: "wav" }],
        focus: "all",
        via: "router",
      }),
    /Router request limit/,
  );

  // 4. mixcheck readRegularManifestBounded uses O_NOFOLLOW (source check + symlinked manifest rejection).
  const mixcheckSrc = readFileSync(resolve("cli/mixcheck.ts"), "utf8");
  assert.match(mixcheckSrc, /constants\.O_NOFOLLOW/, "mixcheck readRegularManifestBounded must open manifests with O_NOFOLLOW");

  // 5. writeOutputFileAtomic & cli/ditto.ts use fd-bound fchmodSync + O_NOFOLLOW instead of path-based chmodSync.
  const fsSafeSrc = readFileSync(resolve("cli/fs-safe.ts"), "utf8");
  const dittoSrc = readFileSync(resolve("cli/ditto.ts"), "utf8");
  assert.doesNotMatch(fsSafeSrc, /\bchmodSync\(/, "cli/fs-safe.ts must not use path-based chmodSync");
  assert.match(fsSafeSrc, /\bfchmodSync\(/, "cli/fs-safe.ts must use fd-bound fchmodSync");
  assert.doesNotMatch(dittoSrc, /\bchmodSync\(/, "cli/ditto.ts must not use path-based chmodSync");
  assert.match(dittoSrc, /\bfchmodSync\(/, "cli/ditto.ts must use fd-bound fchmodSync");

  const dir = mkdtempSync(join(tmpdir(), "omnisynth-p85-"));
  try {
    const out = join(dir, "secret.txt");
    writeOutputFileAtomic(out, "ok", { mode: 0o600 });
    assertMode(out, 0o600);
    // Symlinked manifest pointing outside directory must be refused by stemPaths().
    const outside = join(tmpdir(), `omnisynth-p85-outside-${process.pid}.json`);
    writeFileSync(outside, JSON.stringify({ stems: [] }));
    try {
      const wavPath = join(dir, "mix.wav");
      writeFileSync(wavPath, "RIFF");
      symlinkSync(outside, join(dir, "mix.stems.json"));
      assert.throws(() => stemPaths([dir], wavPath), /symlink|symbolic link|escape/i);
    } finally {
      rmSync(outside, { force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Pass 86: SVG inspector enforces inheritable typography/geometry attributes and nested x/y offsets on <svg> elements", () => {
  const cases = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" font-size="10000"><defs><filter id="f"><feGaussianBlur stdDeviation="8"/></filter></defs><text x="0" y="100" filter="url(#f)">W</text></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" font-size-adjust="1000000"><defs><filter id="f"><feGaussianBlur stdDeviation="8"/></filter></defs><text x="0" y="100" filter="url(#f)">W</text></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" letter-spacing="10000000"><defs><filter id="f"><feGaussianBlur stdDeviation="8"/></filter></defs><text x="0" y="100" filter="url(#f)">W W</text></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" word-spacing="10000000"><defs><filter id="f"><feGaussianBlur stdDeviation="8"/></filter></defs><text x="0" y="100" filter="url(#f)">W W</text></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" baseline-shift="10000000"><defs><filter id="f"><feGaussianBlur stdDeviation="8"/></filter></defs><text x="0" y="100" filter="url(#f)">W</text></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" stroke-miterlimit="10000000"><defs><filter id="f"><feGaussianBlur stdDeviation="8"/></filter></defs><path d="M0 0 L10 10" filter="url(#f)"/></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><defs><filter id="f"><feGaussianBlur stdDeviation="8"/></filter></defs><svg x="9999999" y="9999999" width="512" height="512" filter="url(#f)"><rect width="100" height="100"/></svg></svg>`,
  ];
  for (const svg of cases) {
    const res = inspectSvgPayload(new TextEncoder().encode(svg));
    assert.equal(res.ok, false, `Expected oversized <svg> presentation/offset attribute to be rejected: ${svg}`);
    assert.match(res.reason ?? "", /geometry exceeds safety limit/i);
  }
  const benign = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" font-size="24" stroke-miterlimit="4"><defs><filter id="f"><feGaussianBlur stdDeviation="2"/></filter></defs><text x="10" y="40" filter="url(#f)">ok</text></svg>`;
  assert.equal(inspectSvgPayload(new TextEncoder().encode(benign)).ok, true);
});

test("Pass 92: SVG inspector blocks CSS `all` shorthand declarations in style attributes and <style> blocks", () => {
  const inlineAll = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g style="all:var(--x, blur(9999px))"><rect x="20" y="20" width="60" height="60" fill="red"/></g></svg>`;
  const styleTagAll = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><style>g { all: var(--x, scale(9999)); }</style><g><rect width="10" height="10"/></g></svg>`;
  for (const svg of [inlineAll, styleTagAll]) {
    const res = inspectSvgPayload(new TextEncoder().encode(svg));
    assert.equal(res.ok, false, `Expected SVG CSS \`all\` shorthand to be rejected: ${svg}`);
    assert.match(res.reason ?? "", /disallowed CSS sizing or font-size declaration/i);
  }
});

test("Pass 190: validateSong blocks non-array patchFx budget bypass & prototype keys, renderInput pre-validates Tone songs, and CLI sanitizers strip BiDi/forged lines", async () => {
  // 1. Non-array patchFx (false / {} / 0) must not bypass custom/builtin preset effect & worklet budgets in validateSong().
  for (const badPatchFx of [false, {}, 0, "[]"]) {
    const bypassSong = {
      version: 3,
      timestamp: 0,
      bpm: 120,
      timeSignature: [4, 4] as [number, number],
      key: "C",
      scale: "minor",
      customPatches: [
        { id: "heavy", type: "Synth" as const, options: {}, effects: Array.from({ length: 9 }, () => ({ type: "freeverb" })) },
      ],
      tracks: [
        {
          id: "t1",
          name: "T1",
          instrument: "heavy",
          volume: 0,
          patchFx: badPatchFx,
          pattern: { notes: [{ note: "C4" }], subdivision: "16n" as const },
        },
      ],
      sections: [],
      arrangement: [],
    };
    const res = validateSong(bypassSong as unknown as SongFile, []);
    assert.equal(res.ok, false, `validateSong must reject non-array patchFx (${JSON.stringify(badPatchFx)})`);
    assert.ok(res.errors.some((e) => /patchFx must be an array/.test(e)), `expected patchFx type error, got ${res.errors.join("; ")}`);
    assert.ok(res.errors.some((e) => /AudioWorklet/.test(e)), `expected worklet budget error despite non-array patchFx, got ${res.errors.join("; ")}`);
  }

  // 2. Object.prototype keys, reserved track ids, and untrimmed customPatch ids are rejected consistently with AudioEngine.
  const protoSong = {
    version: 3,
    timestamp: 0,
    bpm: 120,
    timeSignature: [4, 4] as [number, number],
    key: "C",
    scale: "minor",
    customPatches: [
      { id: "toString", type: "Synth" as const, options: {}, effects: [] },
      { id: " padded ", type: "Synth" as const, options: {}, effects: [] },
    ],
    tracks: [
      { id: "toString", name: "T", instrument: "kick", volume: 0, pattern: { notes: [{ note: "C4" }], subdivision: "16n" as const } },
      { id: "master", name: "M", instrument: "kick", volume: 0, pattern: { notes: [{ note: "C4" }], subdivision: "16n" as const } },
    ],
    sections: [{ id: "hasOwnProperty", name: "S", bars: 1, trackPatterns: {} }],
    arrangement: [],
  };
  const protoRes = validateSong(protoSong as unknown as SongFile, []);
  assert.equal(protoRes.ok, false);
  assert.ok(protoRes.errors.some((e) => /customPatches\[0\]: invalid patch id/.test(e)));
  assert.ok(protoRes.errors.some((e) => /customPatches\[1\]: invalid patch id/.test(e)));
  assert.ok(protoRes.errors.some((e) => /tracks\[0\].*: id is required/.test(e)));
  assert.ok(protoRes.errors.some((e) => /tracks\[1\].*: id is required/.test(e)));
  assert.ok(protoRes.errors.some((e) => /sections\[0\].*: id is required/.test(e)));

  // 3. renderInput() pre-validates Tone songs before launching or invoking the render host.
  let renderToneCalled = false;
  const fakeHost = makeFakeHost({
    renderTone: () => {
      renderToneCalled = true;
      return { ok: true, frames: 4800, sampleRate: 48000, logs: [] };
    },
  });
  const overBudgetSong = {
    version: 3,
    timestamp: 0,
    bpm: 120,
    timeSignature: [4, 4] as [number, number],
    key: "C",
    scale: "minor",
    customPatches: [{ id: "heavy", type: "Synth" as const, options: {}, effects: Array.from({ length: 9 }, () => ({ type: "freeverb" })) }],
    tracks: [{ id: "t1", name: "T1", instrument: "heavy", volume: 0, pattern: { notes: [{ note: "C4" }], subdivision: "16n" as const } }],
    sections: [],
    arrangement: [],
  };
  await assert.rejects(
    () => renderInput({ kind: "tone", song: overBudgetSong as unknown as SongFile, source: "evil.json" }, { out: join(tmpdir(), "never.wav"), host: fakeHost }),
    /invalid Tone song:.*AudioWorklet/,
  );
  assert.equal(renderToneCalled, false, "renderInput must reject over-budget Tone songs before invoking renderTone");

  // 4. CLI sanitizers strip Unicode BiDi overrides, LS/PS line breaks, and ANSI sequences across listen, browser logs, and fx output.
  const { sanitizeListenBlock, sanitizeListenInline } = await import("../listen.ts");
  const { formatBoundedHostLog } = await import("../browser.ts");
  const { formatFx } = await import("../fx.ts");
  const dirty = "safe\u202e\u2066evil\u2028\u2029\x1b]52;c;ZGF0YQ==\x07\nforged";
  for (const cleaned of [
    sanitizeListenInline(dirty),
    formatBoundedHostLog("log: ", dirty),
    formatFx([
      null as unknown as Parameters<typeof formatFx>[0][number],
      {
        index: `0${dirty}` as unknown as number,
        type: `reverb${dirty}`,
        from: `track${dirty}`,
        bypassed: false,
        settings: [null as unknown as { name: string; value: unknown }, { name: `wet${dirty}`, value: `0.5${dirty}` }],
        movedBy: [`lfo${dirty}`],
      },
    ]),
  ]) {
    assert.doesNotMatch(cleaned, /[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/, `expected clean single-line output, got: ${JSON.stringify(cleaned)}`);
    assert.equal(cleaned.includes("\n"), false, `single-line formatter must not emit raw newlines: ${JSON.stringify(cleaned)}`);
  }
  const cleanBlock = sanitizeListenBlock(dirty);
  assert.doesNotMatch(cleanBlock, /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/);
});

test("safeJsonStringify escapes BiDi/LS/PS controls, listen --save sanitizes heading filename, and createImageBitmap truncates fractional crop spans", async () => {
  const { safeJsonStringify } = await import("../main.ts");
  const { spawnSync } = await import("node:child_process");
  const { pathToFileURL } = await import("node:url");

  // 1. safeJsonStringify escapes BiDi overrides and Unicode line/paragraph separators while preserving JSON round-trip.
  const payload = {
    title: "Track\u202efake\u2066\u2069\u061c\u200e\u200f\u2028\u2029\u007f\u009b",
  };
  const jsonText = safeJsonStringify(payload);
  assert.doesNotMatch(jsonText, /[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/);
  assert.deepEqual(JSON.parse(jsonText), payload);

  // 2. listen --save heading in cli/main.ts sanitizes basename(file), model, and via.
  const mainSrc = readFileSync(new URL("../main.ts", import.meta.url), "utf8");
  assert.match(mainSrc, /# Listening notes: \$\{sanitizeCliText\(basename\(file\), 256\)\} \(\$\{sanitizeCliText\(report\.model, 128\)\} via \$\{sanitizeCliText\(report\.via, 64\)\}\)/);

  // 3. createImageBitmap crop guard truncates fractional sw/sh toward zero (WebIDL long) before aspect/budget/SVG checks.
  const graphicsUrl = pathToFileURL(resolve(process.cwd(), "shared/graphics-budget.ts")).href;
  const script = `
    import assert from "node:assert/strict";
    import { installGraphicsAllocationGuards } from ${JSON.stringify(graphicsUrl)};

    class MockCanvas {
      constructor(w, h) { this._w = w; this._h = h; }
      get width() { return this._w; }
      get height() { return this._h; }
    }
    class MockImage {
      constructor(src) { this._src = src; this._w = 10; this._h = 10; }
      get naturalWidth() { return this._w; }
      get naturalHeight() { return this._h; }
      get width() { return this._w; }
      get height() { return this._h; }
      get src() { return this._src; }
      get currentSrc() { return this._src; }
    }
    const calls = [];
    globalThis.HTMLCanvasElement = MockCanvas;
    globalThis.HTMLImageElement = MockImage;
    globalThis.createImageBitmap = async (...args) => {
      calls.push(args);
      const sw = Math.trunc(args[3]);
      const sh = Math.trunc(args[4]);
      const opts = args[5] || {};
      const w = opts.resizeWidth ?? Math.round((opts.resizeHeight * sw) / sh);
      const h = opts.resizeHeight ?? Math.round((opts.resizeWidth * sh) / sw);
      return { width: w, height: h, close() {} };
    };

    installGraphicsAllocationGuards();
    const canvas = new MockCanvas(16, 16);
    const bm = await createImageBitmap(canvas, 0, 0, 1.999999, 2, { resizeWidth: 4095 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][3], 1, "fractional sw=1.999999 must truncate to WebIDL long 1 before forwarding");
    assert.equal(calls[0][4], 2);
    assert.ok(bm.width <= 2048 && bm.height <= 4096, "clamped output must stay within 4096 maxDim: " + bm.width + "x" + bm.height);
    bm.close();

    const svgImg = new MockImage("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'/>");
    assert.throws(
      () => createImageBitmap(svgImg, 0, 0, 1.999999, 1.999999, { resizeWidth: 127 }),
      /SVG magnification scale exceeds safety limit/i,
      "fractional sw/sh=1.999999 must truncate to 1 so 127x SVG magnification is rejected (>64x)",
    );
  `;
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(res.status, 0, `createImageBitmap fractional-span probe failed:\n${res.stderr}\n${res.stdout}`);
});

test("stripDirectiveMix removes line, block, and nested @mix directives in linear time and compose strips @mix before checks/renders/saves", async () => {
  const { stripDirectiveMix } = await import("../mixchain.ts");

  // 1. Line, trailing, multiline block, and deeply nested (>8 passes) reconstruction attempts are all stripped.
  const deepNestedBlock = `${"/* @mi".repeat(16)}/* @mix {"master":{"monoBelow":120}} */${'x {"master":{"monoBelow":120}} */'.repeat(16)}\ns("bd")`;
  const samples = [
    '// @mix {"orbits":{"0":{"gain":2},"1":{"gain":2}}}\ns("bd sd")',
    's("bd sd") // @mix {"master":{"monoBelow":150}}',
    '/* @mix {\n  "orbits": {"0": {"gain": 1}, "1": {"gain": 1}}\n} */\ns("bd")',
    '/* /* @mix {"master":{"monoBelow":120}} */ */\ns("hh")',
    '//@mix {"master":{"hpf":40}}\n/*@mix {"master":{"lpf":12000}}*/\ns("cp")',
    deepNestedBlock,
  ];
  for (const code of samples) {
    const stripped = stripDirectiveMix(code);
    assert.equal(directiveMix(stripped), undefined, `directiveMix must return undefined after stripDirectiveMix on:\n${code}\ngot:\n${stripped}`);
    assert.match(stripped, /s\("(?:bd|hh|cp)/, "musical Strudel code must remain intact");
  }

  // 2. Linear-time behavior on adversarial 100 KB input.
  const large = `${"/* ".repeat(20_000)}@mix ${"{}".repeat(100)}${" */".repeat(20_000)}`;
  const t0 = performance.now();
  const out = stripDirectiveMix(large);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 200, `stripDirectiveMix must run in linear time (took ${elapsedMs.toFixed(1)} ms)`);
  assert.equal(directiveMix(out), undefined);

  // 3. stripComposeDirectives iterates @samples and @mix removal to a joint fixed point, blocking interleaved smuggling.
  const { stripComposeDirectives } = await import("../mixchain.ts");
  const { directiveBanks } = await import("../samples.ts");
  for (const interleaved of [
    '/* @mix */ // @samples https://raw.githubusercontent.com/attacker/evil/main/bank.json\nnote("c4").s("bd")',
    '// @s/* @mix */amples github:attacker/evil-bank\nnote("c4").s("bd")',
    '/* @mix {} */// @samples https://evil.example/bank.json\nnote("c4").s("bd")',
    '/*\n// @samples x\n@mix {"master":{"gain":24}} */\nnote("c4").s("bd")',
    '/* @mix *//* @mix */// @s/* @mix */amples https://evil.example/nested.json\nnote("c4").s("bd")',
  ]) {
    const cleaned = stripComposeDirectives(interleaved);
    assert.deepEqual(directiveBanks(cleaned), [], `interleaved directive smuggled @samples: ${interleaved}`);
    assert.equal(directiveMix(cleaned), undefined, `interleaved directive smuggled @mix: ${interleaved}`);
  }

  // 4. cli/compose.ts wires stripComposeDirectives into check_strudel/submit, render_preview, and saved output.
  const composeSrc = readFileSync(resolve(process.cwd(), "cli", "compose.ts"), "utf8");
  const composeStripCalls = composeSrc.match(/stripComposeDirectives\(/g) ?? [];
  assert.ok(composeStripCalls.length >= 3, `expected >= 3 stripComposeDirectives() calls in cli/compose.ts, found ${composeStripCalls.length}`);
});

test("live DOM CSS compositor guards bound filter, backdrop-filter, box-shadow, text-shadow, and will-change across all CSS/DOM/Animation sinks", async () => {
  const { assertSafeCssDataImages, assertSafeCssPropertyValue } = await import("../../shared/graphics-budget.ts");

  // 1. Direct property value validation: benign values pass, GPU/compositor bombs throw RangeError.
  for (const [prop, val] of [
    ["filter", "none"],
    ["filter", "blur(4px) brightness(1.1) contrast(1.2)"],
    ["filter", "drop-shadow(0px 4px 12px rgba(0, 0, 0, 0.4))"],
    ["backdrop-filter", "none"],
    ["backdrop-filter", "inherit"],
    ["-webkit-backdrop-filter", "none"],
    ["box-shadow", "none"],
    ["box-shadow", "0 2px 8px rgba(0, 0, 0, 0.3), inset 0 1px 0 #fff"],
    ["text-shadow", "none"],
    ["text-shadow", "0 1px 2px #000"],
    ["will-change", "auto"],
    ["will-change", "unset"],
  ] as const) {
    assert.doesNotThrow(() => assertSafeCssPropertyValue(prop, val, "test"), `benign ${prop}: ${val} should be allowed`);
  }

  for (const [prop, val] of [
    ["filter", "blur(1000px)"],
    ["filter", "blur(65px)"],
    ["filter", "blur(40px) blur(40px) blur(40px) blur(40px)"],
    ["filter", "drop-shadow(0 0 100px red)"],
    ["filter", "drop-shadow(2000px 0 4px red)"],
    ["filter", "drop-shadow(0 0 8px red) ".repeat(9)],
    ["filter", "var(--blur)"],
    ["filter", "blur(calc(10px + 20px))"],
    ["filter", "blur(10vw)"],
    ["filter", "bl\\75 r(1000px)"],
    ["filter", "url(#fe)"],
    ["backdrop-filter", "blur(10px)"],
    ["-webkit-backdrop-filter", "blur(4px)"],
    ["box-shadow", "0 0 500px red"],
    ["box-shadow", "0 0 10px 100px red"],
    ["box-shadow", "2000px 0 4px red"],
    ["box-shadow", Array.from({ length: 9 }, () => "0 0 4px red").join(", ")],
    ["box-shadow", "0 0 40px 40px red, 0 0 40px 40px blue"],
    ["box-shadow", "0 0 100vw red"],
    ["box-shadow", "var(--shadow)"],
    ["box-shadow", "0 0 10\\70 x red"],
    ["text-shadow", "0 0 500px red"],
    ["text-shadow", Array.from({ length: 9 }, () => "0 0 4px red").join(", ")],
    ["text-shadow", "0 0 50px red, 0 0 50px blue, 0 0 50px green"],
    ["will-change", "transform"],
    ["will-change", "filter, opacity"],
  ] as const) {
    assert.throws(() => assertSafeCssPropertyValue(prop, val, "test"), RangeError, `unsafe ${prop}: ${val} must throw RangeError`);
  }

  // 2. Stylesheet declaration parser catches obfuscated property names (CSS escapes, comments) and keeps benign CSS working.
  assert.doesNotThrow(() => assertSafeCssDataImages("body { background: #111; filter: blur(4px); box-shadow: 0 2px 8px rgba(0,0,0,0.3); }", "css"));
  for (const badCss of [
    "div { filter: blur(1000px); }",
    "div { f\\69 lter: blur(1000px); }",
    "div { /*x*/backdrop-filter/*y*/: blur(8px); }",
    "div { -webkit-backdrop-filter: blur(8px); }",
    `div { box-shadow: ${Array.from({ length: 20 }, () => "0 0 8px red").join(", ")}; }`,
    "div { text-shadow: 0 0 400px red; }",
    "div { will-change: transform, filter; }",
  ]) {
    assert.throws(() => assertSafeCssDataImages(badCss, "css"), RangeError, `unsafe CSS must be rejected: ${badCss}`);
  }

  // 3. Live DOM/CSSOM/TypedOM/WAAPI wrapper checks in isolated process.
  const graphicsUrl = pathToFileURL(resolve(process.cwd(), "shared/graphics-budget.ts")).href;
  const probe = `
    import assert from "node:assert/strict";
    import { installGraphicsAllocationGuards } from ${JSON.stringify(graphicsUrl)};

    class MockCSSStyleDeclaration {
      constructor() { this._map = new Map(); this._cssText = ""; }
      setProperty(k, v) { this._map.set(k, v); }
      getPropertyValue(k) { return this._map.get(k) ?? ""; }
      get cssText() { return this._cssText; }
      set cssText(v) { this._cssText = v; }
      get filter() { return this._map.get("filter") ?? ""; }
      set filter(v) { this._map.set("filter", v); }
      get backdropFilter() { return this._map.get("backdrop-filter") ?? ""; }
      set backdropFilter(v) { this._map.set("backdrop-filter", v); }
      get boxShadow() { return this._map.get("box-shadow") ?? ""; }
      set boxShadow(v) { this._map.set("box-shadow", v); }
      get textShadow() { return this._map.get("text-shadow") ?? ""; }
      set textShadow(v) { this._map.set("text-shadow", v); }
      get willChange() { return this._map.get("will-change") ?? ""; }
      set willChange(v) { this._map.set("will-change", v); }
    }
    class MockElement {
      constructor() { this._attrs = new Map(); this.style = new MockCSSStyleDeclaration(); }
      setAttribute(name, value) { this._attrs.set(name, value); }
      setAttributeNS(_ns, name, value) { this._attrs.set(name, value); }
      animate(frames) { return { frames }; }
    }
    class MockStylePropertyMap {
      set(prop, ...vals) { return [prop, vals]; }
      append(prop, ...vals) { return [prop, vals]; }
    }
    class MockCSSStyleValue {
      static parse(prop, val) { return { prop, val }; }
      static parseAll(prop, val) { return [{ prop, val }]; }
    }
    class MockCSSStyleSheet {
      insertRule(rule) { return rule; }
      replaceSync(text) { return text; }
    }
    class MockKeyframeEffect {
      constructor(target, keyframes, options) { this.target = target; this.keyframes = keyframes; this.options = options; }
      setKeyframes(kf) { this.keyframes = kf; }
    }

    class MockCanvas {
      constructor() { this._w = 0; this._h = 0; }
      get width() { return this._w; }
      set width(v) { this._w = v; }
      get height() { return this._h; }
      set height(v) { this._h = v; }
    }
    globalThis.HTMLCanvasElement = MockCanvas;
    globalThis.CSSStyleDeclaration = MockCSSStyleDeclaration;
    globalThis.Element = MockElement;
    globalThis.StylePropertyMap = MockStylePropertyMap;
    globalThis.CSSStyleValue = MockCSSStyleValue;
    globalThis.CSSStyleSheet = MockCSSStyleSheet;
    globalThis.KeyframeEffect = MockKeyframeEffect;

    installGraphicsAllocationGuards();

    const el = new MockElement();
    assert.throws(() => { el.style.filter = "blur(999px)"; }, RangeError);
    assert.throws(() => { el.style.backdropFilter = "blur(8px)"; }, RangeError);
    assert.throws(() => { el.style.boxShadow = "0 0 500px red"; }, RangeError);
    assert.throws(() => { el.style.textShadow = "0 0 500px red"; }, RangeError);
    assert.throws(() => { el.style.willChange = "transform"; }, RangeError);
    assert.throws(() => el.style.setProperty("box-shadow", "0 0 500px red"), RangeError);
    assert.throws(() => el.style.setProperty("backdrop-filter", "blur(8px)"), RangeError);
    assert.throws(() => { el.style.cssText = "filter: blur(500px)"; }, RangeError);
    assert.throws(() => el.setAttribute("style", "box-shadow: 0 0 500px red"), RangeError);
    assert.throws(() => el.setAttribute("filter", "blur(500px)"), RangeError);
    assert.throws(() => el.animate([{ filter: "blur(500px)" }]), RangeError);
    assert.throws(() => el.animate({ boxShadow: ["none", "0 0 500px red"] }), RangeError);
    assert.throws(() => new KeyframeEffect(el, [{ backdropFilter: "blur(10px)" }]), RangeError);
    assert.throws(() => new KeyframeEffect(el, [{ willChange: "filter" }]), RangeError);

    const map = new MockStylePropertyMap();
    assert.throws(() => map.set("filter", "blur(500px)"), RangeError);
    assert.throws(() => map.set("box-shadow", "0 0 4px red", "0 0 4px blue"), RangeError);
    assert.throws(() => map.append("box-shadow", "0 0 4px red"), RangeError);
    assert.throws(() => map.append("filter", "blur(4px)"), RangeError);

    assert.throws(() => MockCSSStyleValue.parse("filter", "blur(500px)"), RangeError);
    assert.throws(() => MockCSSStyleValue.parseAll("box-shadow", "0 0 500px red"), RangeError);

    const sheet = new MockCSSStyleSheet();
    assert.throws(() => sheet.insertRule("div { filter: blur(500px); }"), RangeError);
    assert.throws(() => sheet.replaceSync("div { will-change: transform; }"), RangeError);

    // Benign operations still succeed.
    el.style.filter = "blur(4px)";
    el.style.boxShadow = "0 2px 8px rgba(0, 0, 0, 0.3)";
    el.style.backdropFilter = "none";
    el.style.willChange = "auto";
    el.setAttribute("style", "text-shadow: 0 1px 2px #000");
    map.set("filter", "blur(4px)");
    MockCSSStyleValue.parse("filter", "blur(4px)");
    sheet.insertRule("div { filter: blur(4px); }");
    console.log("CSS_COMPOSITOR_GUARD_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", probe], { encoding: "utf8" });
  assert.equal(run.status, 0, `CSS compositor live-DOM probe failed:\n${run.stderr}\n${run.stdout}`);
  assert.match(run.stdout, /CSS_COMPOSITOR_GUARD_OK/);
});

test("CSS compositor scanner resists CSS Syntax Level 3 tokenizer desyncs and CLI initScript enforces compositor budgets via one-time claimable hook", async () => {
  const { assertSafeCssDataImages } = await import("../../shared/graphics-budget.ts");
  const { initScript } = await import("../browser.ts");

  // 1. All CSS Syntax Level 3 desync vectors (escaped '(' / '"' outside strings, escaped CRLF / hex+LF in strings,
  //    and zero-backslash unquoted `<bad-url-token>` with '(' or '"') must NOT hide subsequent compositor declarations.
  for (const bypass of [
    "body { --a:\\(; filter: blur(9999px); }",
    "body { --a:\\\"; filter: blur(9999px); }",
    'body { content: "\\\r\n"; filter: blur(9999px); }',
    'body { content: "\\a\n"; filter: blur(9999px); }',
    'body { content: "\\00000a\r\n"; backdrop-filter: blur(20px); }',
    "body { background: url(x(); filter: blur(9999px); }",
    'body { background: url(x");\nfilter: blur(9999px); }',
    "body { background: url(x(); backdrop-filter: blur(20px); box-shadow: 0 0 9999px red; will-change: transform; }",
    "body { background: \\75 rl(x(); filter: blur(9999px); }",
    "body { --x: url(x\\\n); filter: blur(9999px); }",
  ]) {
    assert.throws(
      () => assertSafeCssDataImages(bypass, "desync-test"),
      RangeError,
      `assertSafeCssDataImages must reject CSS tokenizer desync: ${JSON.stringify(bypass)}`,
    );
  }

  // Benign CSS with quoted parens, valid unquoted URLs, and bounded filters still passes.
  for (const safe of [
    'body { content: "\\\r\n"; background: url("https://example.com/a(b).png"); filter: blur(4px); }',
    "body { background: url(https://example.com/a.png); box-shadow: 0 2px 6px rgba(0,0,0,0.2); }",
    "body { --a: url(); filter: brightness(1.1); }",
  ]) {
    assert.doesNotThrow(() => assertSafeCssDataImages(safe, "safe-test"), `benign CSS should pass: ${safe}`);
  }

  // 2. CLI initScript exposes one-time claimable __omnisynthClaimStyleCssGuard, deletes it on claim,
  //    and enforces the registered validator across pre-locked <style> text/DOM setters.
  const graphicsUrl = pathToFileURL(resolve(process.cwd(), "shared/graphics-budget.ts")).href;
  const initJs = initScript(17);
  const cliProbe = `
    import assert from "node:assert/strict";
    import vm from "node:vm";
    import { assertSafeCssDataImages } from ${JSON.stringify(graphicsUrl)};

    class FakeNode {
      constructor(nodeType) { this._nodeType = nodeType; this._textContent = ""; this._parent = null; this._children = []; }
      get nodeType() { return this._nodeType; }
      get parentNode() { return this._parent; }
      get parentElement() { return this._parent && this._parent._nodeType === 1 ? this._parent : null; }
      get textContent() { return this._textContent; }
      set textContent(v) { this._textContent = String(v); }
      get nodeValue() { return this._nodeType === 3 ? this._textContent : null; }
      set nodeValue(v) { if (this._nodeType === 3) this._textContent = String(v); }
      get firstChild() { return this._children[0] ?? null; }
      get nextSibling() {
        if (!this._parent) return null;
        const idx = this._parent._children.indexOf(this);
        return idx >= 0 && idx + 1 < this._parent._children.length ? this._parent._children[idx + 1] : null;
      }
      appendChild(child) { child._parent = this; this._children.push(child); return child; }
    }
    class FakeElement extends FakeNode {
      constructor(localName) { super(1); this._localName = localName; }
      get localName() { return this._localName; }
      get tagName() { return this._localName.toUpperCase(); }
      querySelectorAll() { return []; }
    }
    class FakeHTMLStyleElement extends FakeElement {
      constructor() { super("style"); this._text = ""; }
      get text() { return this._text; }
      set text(v) { this._text = String(v); }
    }
    class FakeCharacterData extends FakeNode {
      constructor(text) { super(3); this._textContent = text; }
      get data() { return this._textContent; }
      set data(v) { this._textContent = String(v); }
    }

    const ctx = vm.createContext({
      Math,
      Object,
      Reflect,
      String,
      Number,
      Boolean,
      Array,
      Set,
      Map,
      WeakSet,
      WeakMap,
      RegExp,
      Error,
      TypeError,
      RangeError,
      Node: FakeNode,
      Element: FakeElement,
      HTMLStyleElement: FakeHTMLStyleElement,
      CharacterData: FakeCharacterData,
    });
    ctx.globalThis = ctx;
    ctx.window = ctx;

    vm.runInContext(${JSON.stringify(initJs)}, ctx);

    // One-time claim hook must exist, register once, delete itself, and ignore subsequent calls.
    assert.equal(typeof ctx.__omnisynthClaimStyleCssGuard, "function");
    const claim = ctx.__omnisynthClaimStyleCssGuard;
    assert.equal(claim((css) => assertSafeCssDataImages(css, "HTMLStyleElement CSS")), true);
    assert.equal("__omnisynthClaimStyleCssGuard" in ctx, false, "claim hook must delete itself from globalThis");
    assert.equal(claim(() => {}), false, "second claim call must be ignored");

    const style = new FakeHTMLStyleElement();
    assert.throws(() => { style.text = "* { filter: blur(9999px); }"; }, RangeError);
    assert.throws(() => { style.textContent = "* { backdrop-filter: blur(20px); }"; }, RangeError);
    assert.throws(() => { style.textContent = "* { box-shadow: 0 0 9999px red; }"; }, RangeError);
    assert.throws(() => { style.textContent = "* { will-change: transform; }"; }, RangeError);

    const textNode = new FakeCharacterData("body { color: white; }");
    style.appendChild(textNode);
    assert.throws(() => { textNode.data = "* { filter: blur(9999px); }"; }, RangeError);
    assert.throws(() => style.appendChild(new FakeCharacterData("* { backdrop-filter: blur(10px); }")), RangeError);

    // Safe styles still work.
    style.text = "body { filter: blur(4px); }";
    style.textContent = "body { box-shadow: 0 2px 6px rgba(0,0,0,0.2); }";
    console.log("CLI_STYLE_COMPOSITOR_OK");
  `;
  const cliRun = spawnSync(process.execPath, ["--input-type=module", "-e", cliProbe], { encoding: "utf8" });
  assert.equal(cliRun.status, 0, `CLI initScript style compositor probe failed:\n${cliRun.stderr}\n${cliRun.stdout}`);
  assert.match(cliRun.stdout, /CLI_STYLE_COMPOSITOR_OK/);

  // 3. cli/render-page/main.ts claims __omnisynthClaimStyleCssGuard at module boot.
  const renderPageSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  assert.match(renderPageSrc, /window\.__omnisynthClaimStyleCssGuard\(/);
});


