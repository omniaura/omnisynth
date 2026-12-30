/**
 * `omnisynth analyze`: measurements an agent can use as a listening proxy.
 * Tempo/key/brightness come from the app's own analysis (src/lib/audio-analysis.ts).
 */
import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { analyzeChannels } from "../src/lib/audio-analysis.ts";
import { sanitizeCliText } from "../shared/sanitize.ts";
import { clampFiniteSample, integratedLoudness, rmsDb, round, samplePeak, toDb } from "./dsp.ts";
import { directCommand, isPackagedBundledCli, resolveTrustedCliBinary, sanitizedChildEnv } from "./env.ts";
import { estimateKey, estimateTempo } from "./music-features.ts";
import { decodeWav, MAX_WAV_CHANNELS, MAX_WAV_SAMPLE_RATE, MIN_WAV_SAMPLE_RATE, type DecodedWav } from "./wav.ts";

export interface EnergyWindow {
  start: number;
  end: number;
  rmsDb: number;
  peakDb: number;
  /** 0..1 relative to the loudest window. */
  energy: number;
}

export interface AnalyzeReport {
  file: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
  bitDepth: number;
  peakDb: number;
  /** BS.1770-4 integrated loudness. */
  lufs: number;
  rmsDb: number;
  /** Fraction of samples at or above -0.1 dBFS. */
  clippedFraction: number;
  silent: boolean;
  /** null: no estimate (clip shorter than 4 s, or no detectable onsets, e.g. silence). */
  bpm: number | null;
  bpmConfidence: number;
  /** Second-best tempo (often the half/double or the 3/2 swing alias); null with bpm. */
  bpmAlternative: number | null;
  /** null: the clip is too short to estimate (< 1 s). */
  key: string | null;
  keyConfidence: number;
  keyAlternatives: string[];
  brightnessHz: number;
  bassRatio: number;
  windowSec: number;
  energy: EnergyWindow[];
  energySparkline: string;
  /** Leading/trailing silence below -60 dBFS, seconds. */
  leadingSilenceSec: number;
  trailingSilenceSec: number;
  /** Seconds actually analyzed (from the samples decoded). */
  analyzedSeconds?: number;
  /** True when the input was longer than analyze decodes (OMNISYNTH_ANALYZE_MAX_SECONDS). */
  truncated?: boolean;
  /** "wav" (decoded directly) or "ffmpeg" (resampled to 48 kHz stereo for analysis). */
  decodedVia?: "wav" | "ffmpeg";
}

const BARS = " ▁▂▃▄▅▆▇█";
const MAX_ANALYZE_WINDOWS = 50_000;

export function analyzePcm(channels: Float32Array[], sampleRate: number, opts: { file?: string; bitDepth?: number; windowSec?: number } = {}): AnalyzeReport {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || sampleRate > MAX_WAV_SAMPLE_RATE) {
    throw new Error(`invalid sample rate: ${sampleRate}`);
  }
  const frames = channels[0]?.length ?? 0;
  const requestedWindowSec = opts.windowSec ?? 2;
  const windowSec = Number.isFinite(requestedWindowSec) ? Math.max(0.01, requestedWindowSec) : 2;
  const win = Math.max(1, Math.round(windowSec * sampleRate));
  const windowCount = frames === 0 ? 0 : Math.ceil(frames / win);
  if (windowCount > MAX_ANALYZE_WINDOWS) {
    throw new Error(`analysis window count (${windowCount}) exceeds maximum of ${MAX_ANALYZE_WINDOWS} windows (increase windowSec)`);
  }
  const energy: EnergyWindow[] = [];
  for (let start = 0; start < frames; start += win) {
    const end = Math.min(frames, start + win);
    let peak = 0;
    for (const c of channels) {
      for (let i = start; i < end; i++) {
        const s = c[i];
        if (!Number.isFinite(s)) continue;
        const a = Math.abs(clampFiniteSample(s));
        if (a > peak) peak = a;
      }
    }
    energy.push({ start: round(start / sampleRate, 2), end: round(end / sampleRate, 2), rmsDb: round(rmsDb(channels, start, end), 1), peakDb: round(toDb(peak), 1), energy: 0 });
  }
  const linear = energy.map((w) => (Number.isFinite(w.rmsDb) ? Math.pow(10, w.rmsDb / 20) : 0));
  let loudest = 1e-9;
  for (const v of linear) if (v > loudest) loudest = v;
  energy.forEach((w, i) => (w.energy = round(linear[i] / loudest, 2)));
  const peak = samplePeak(channels);
  const clipLevel = Math.pow(10, -0.1 / 20);
  let clipped = 0;
  for (const c of channels) for (let i = 0; i < c.length; i++) if (Math.abs(c[i]) >= clipLevel) clipped++;
  const threshold = Math.pow(10, -60 / 20);
  const loudAt = (i: number) => {
    for (const c of channels) if (Math.abs(c[i]) > threshold) return true;
    return false;
  };
  let lead = 0;
  while (lead < frames && !loudAt(lead)) lead++;
  let trail = 0;
  while (trail < frames - lead && !loudAt(frames - 1 - trail)) trail++;
  const features = frames > sampleRate ? analyzeChannels(channels, sampleRate) : null;
  const tempo = estimateTempo(channels, sampleRate);
  const key = estimateKey(channels, sampleRate);
  return {
    file: opts.file ?? "",
    durationSec: round(frames / sampleRate, 3),
    sampleRate,
    channels: channels.length,
    bitDepth: opts.bitDepth ?? 32,
    peakDb: round(Math.max(-180, toDb(peak))),
    lufs: round(Math.max(-180, integratedLoudness(channels, sampleRate))),
    rmsDb: round(Math.max(-180, rmsDb(channels))),
    clippedFraction: round(clipped / Math.max(1, frames * channels.length), 6),
    silent: peak < threshold,
    bpm: tempo.bpm,
    bpmConfidence: tempo.confidence,
    bpmAlternative: tempo.alternative,
    key: key.key,
    keyConfidence: key.confidence,
    keyAlternatives: key.alternatives,
    brightnessHz: features?.brightnessHz ?? 0,
    bassRatio: features?.bassRatio ?? 0,
    windowSec,
    energy,
    energySparkline: energy.map((w) => BARS[Math.min(8, Math.round(w.energy * 8))]).join(""),
    leadingSilenceSec: round(lead / sampleRate, 3),
    trailingSilenceSec: round(trail / sampleRate, 3),
  };
}

const DEFAULT_MAX_ANALYZE_SECONDS = 3600;
const MAX_ANALYZE_SECONDS_CEILING = 4 * 3600;
const DEFAULT_MAX_DECODED_BYTES = 1.5 * 1024 ** 3;

/** Longest stretch analyze decodes; override with OMNISYNTH_ANALYZE_MAX_SECONDS (ignored in packaged CLI mode, capped at 4h). */
export function maxAnalyzeSeconds(): number {
  if (isPackagedBundledCli()) return DEFAULT_MAX_ANALYZE_SECONDS;
  const v = Number(process.env.OMNISYNTH_ANALYZE_MAX_SECONDS);
  // At least one second, so a tiny setting cannot yield an empty analysis, and never unbounded.
  return Number.isFinite(v) && v > 0 ? Math.min(MAX_ANALYZE_SECONDS_CEILING, Math.max(1, v)) : DEFAULT_MAX_ANALYZE_SECONDS;
}
/** Decoded float32 audio held in memory at most (OMNISYNTH_MAX_DECODED_BYTES can tighten for tests; ignored in packaged CLI mode). */
export function maxDecodedBytes(): number {
  if (isPackagedBundledCli()) return DEFAULT_MAX_DECODED_BYTES;
  const v = Number(process.env.OMNISYNTH_MAX_DECODED_BYTES);
  return Number.isFinite(v) && v > 0 ? Math.min(DEFAULT_MAX_DECODED_BYTES, v) : DEFAULT_MAX_DECODED_BYTES;
}

/** Byte size of decoded float32 channel buffers currently held in memory. */
export function decodedPcmBytes(channels: Float32Array[]): number {
  return channels.reduce((sum, c) => sum + c.byteLength, 0);
}
/** analyze resamples ffmpeg-decoded input to this rate, so its size bound needs no probing. */
const ANALYSIS_RATE = 48000;

export interface WavHeader {
  /** Format tag; for WAVE_FORMAT_EXTENSIBLE, the subformat's tag. */
  format: number;
  sampleRate: number;
  channels: number;
  bitDepth: number;
  frames: number;
}

function openRegularFile(file: string): { fd: number; size: number } {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EISDIR") throw new Error(`${file}: not a regular file`);
    throw err;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${file}: not a regular file`);
    return { fd, size: st.size };
  } catch (err) {
    closeSync(fd);
    throw err;
  }
}

function readBoundedFile(file: string, maxBytes: number, onTooLarge: (bytes: number) => Error): Buffer {
  const { fd, size } = openRegularFile(file);
  try {
    if (size > maxBytes) throw onTooLarge(size);
    const chunks: Buffer[] = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(Math.min(65536, Math.max(1, maxBytes + 1)));
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) throw onTooLarge(total);
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return Buffer.concat(chunks, total);
  } finally {
    closeSync(fd);
  }
}

/** WAV header facts without decoding samples. Null when the file is not RIFF/RF64 WAVE. */
export function readWavHeader(file: string): WavHeader | null {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EISDIR") return null;
    throw err;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return null;
    const head = new Uint8Array(1 << 20);
    const n = readSync(fd, head, 0, head.length, 0);
    const bytes = head.subarray(0, n);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
    if (n < 12 || (tag(0) !== "RIFF" && tag(0) !== "RF64") || tag(8) !== "WAVE") return null;
    let offset = 12;
    let fmt: Omit<WavHeader, "frames"> | null = null;
    let rf64Data: number | undefined;
    while (offset + 8 <= n) {
      const id = tag(offset);
      const size = view.getUint32(offset + 4, true);
      const body = offset + 8;
      if (id === "fmt " && body + 16 <= n) {
        let format = view.getUint16(body, true);
        if (format === 0xfffe && size >= 40 && body + 26 <= n) format = view.getUint16(body + 24, true);
        fmt = { format, channels: view.getUint16(body + 2, true), sampleRate: view.getUint32(body + 4, true), bitDepth: view.getUint16(body + 14, true) };
      } else if (id === "ds64" && body + 16 <= n) {
        rf64Data = view.getUint32(body + 8, true) + view.getUint32(body + 12, true) * 2 ** 32;
      } else if (id === "data") {
        if (!fmt || !fmt.channels || !fmt.bitDepth) return null;
        const available = st.size - body;
        // A zero size is a streamed (unpatched) header only when audio follows; a genuinely
        // empty data chunk is followed by further RIFF chunks (LIST, cue …) or nothing.
        const nextIsChunk = size === 0 && body + 8 <= n && /^[A-Za-z0-9 _-]{4}$/.test(tag(body)) && body + 8 + view.getUint32(body + 4, true) <= st.size;
        const streamed = size === 0xffffffff || (size === 0 && available > 0 && !nextIsChunk);
        const dataBytes = Math.min(streamed ? (rf64Data ?? available) : size, available);
        return { ...fmt, frames: Math.floor(dataBytes / ((fmt.bitDepth / 8) * fmt.channels)) };
      }
      offset = body + size + (size % 2);
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

export interface DecodeOptions {
  /**
   * "analyze" (default): decode at most maxAnalyzeSeconds() and report truncation from the
   * samples received. "normalize": decode everything or refuse; never a prefix.
   */
  mode?: "analyze" | "normalize";
  /** Optional tighter float32 byte cap (e.g. remaining aggregate budget across mix + stems). */
  maxBytes?: number;
}

export type DecodedAudio = DecodedWav & { via: "wav" | "ffmpeg"; analyzedSeconds: number; truncated: boolean };

function tooLarge(file: string, bytes: number, limitBytes = maxDecodedBytes()): Error {
  return new Error(`${file} decodes to ${(bytes / 1024 ** 3).toFixed(2)} GiB of float audio, more than this command holds in memory (${(limitBytes / 1024 ** 3).toFixed(2)} GiB); split it first, e.g. ffmpeg -i in -f segment -segment_time 1800 part%02d.wav`);
}

/**
 * Self-contained media demuxers allowed when decoding untrusted audio via ffmpeg.
 * Explicitly excludes playlist, virtual, network, and image-sequence demuxers
 * (e.g. `hls`, `concat`, `dash`, `webm_dash_manifest`, `sdp`, `sbg`, `image2`)
 * so a crafted input file cannot instruct ffmpeg to read other local files.
 */
export const FFMPEG_ALLOWED_INPUT_FORMATS =
  "wav,w64,mp3,flac,ogg,mov,matroska,aiff,caf,asf,asf_o,aac,ac3,eac3,dts,dtshd,wv,ape,mpc,mpc8,tta,tak,alaw,mulaw,au,ircam,paf,pvf,voc,sox,amr,gsm,g722,g723_1,g726,g729,mlp,truehd,opus,adts,latm,loas,mpeg,mpegts,flv,avi,shn,dsf,dsdiff,oma";

const DEFAULT_FFMPEG_TIMEOUT_MS = 300_000;
const MIN_FFMPEG_TIMEOUT_MS = 1_000;
const MAX_FFMPEG_TIMEOUT_MS = 600_000;

function ffmpegTimeoutMs(): number {
  if (isPackagedBundledCli()) return DEFAULT_FFMPEG_TIMEOUT_MS;
  const raw = process.env.OMNISYNTH_FFMPEG_TIMEOUT_MS;
  if (!raw) return DEFAULT_FFMPEG_TIMEOUT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_FFMPEG_TIMEOUT_MS;
  return Math.max(MIN_FFMPEG_TIMEOUT_MS, Math.min(MAX_FFMPEG_TIMEOUT_MS, Math.floor(n)));
}

function runFfmpeg(file: string, args: string[], tmp: string): void {
  const timeout = ffmpegTimeoutMs();
  const ffmpegBin = resolveTrustedCliBinary("ffmpeg", "OMNISYNTH_FFMPEG");
  if (!ffmpegBin) {
    throw new Error(`cannot decode ${file}: ffmpeg is not installed in a trusted system directory`);
  }
  try {
    const cmd = directCommand(ffmpegBin, [
      "-v", "error", "-nostdin", "-y", "-protocol_whitelist", "file", "-format_whitelist", FFMPEG_ALLOWED_INPUT_FORMATS,
      "-i", resolve(file), "-map", "0:a:0", "-map_metadata", "-1", ...args, "-c:a", "pcm_f32le", "-rf64", "auto", tmp,
    ]);
    execFileSync(
      cmd.file,
      cmd.args,
      { stdio: ["ignore", "ignore", "pipe"], maxBuffer: 64 * 1024 * 1024, timeout, killSignal: "SIGKILL", env: sanitizedChildEnv() },
    );
  } catch (error) {
    const err = error as { code?: string; killed?: boolean; signal?: string; stderr?: Buffer; message?: string };
    const detail =
      err.code === "ENOENT"
        ? "ffmpeg is not installed"
        : err.code === "ETIMEDOUT"
          ? `ffmpeg timed out after ${timeout} ms`
          : String(err.stderr ?? err.message ?? error).trim().split("\n").slice(-1)[0];
    throw new Error(`cannot decode ${file}: ffmpeg failed: ${detail}`);
  }
}

/**
 * Decode audio for analyze or normalize.
 *
 * WAVs in PCM or IEEE float (format 1 or 3, including EXTENSIBLE subformats)
 * decode directly; anything else (A-law, µ-law, ADPCM, mp3, m4a, mp4, flac, …)
 * goes through ffmpeg. The decoded float32 size (frames × real channel count × 4)
 * is bounded by maxDecodedBytes(); while decoding, the encoded input is also
 * held (no extra copy), so peak memory is the encoded size plus that bound.
 *
 * analyze: ffmpeg input is resampled to 48 kHz stereo and decoded with `-t` one
 * frame past maxAnalyzeSeconds(); a direct WAV longer than that is cut. Whether
 * the input was longer comes from the samples received, never from metadata.
 * normalize: decode everything at the source rate, or refuse when it is too large.
 */
export function decodeAudioFile(file: string, opts: DecodeOptions = {}): DecodedAudio {
  const { fd: probeFd } = openRegularFile(file);
  closeSync(probeFd);
  const mode = opts.mode ?? "analyze";
  const byteLimit =
    opts.maxBytes !== undefined && Number.isFinite(opts.maxBytes)
      ? Math.min(maxDecodedBytes(), Math.max(0, Math.floor(opts.maxBytes)))
      : maxDecodedBytes();
  if (mode === "normalize" && byteLimit <= 0) {
    throw new Error(`${file}: decoded-PCM budget exhausted (0 bytes available); split the input or increase the available budget`);
  }
  const limitSeconds = maxAnalyzeSeconds();
  const header = readWavHeader(file);
  if (header) {
    if (header.channels > MAX_WAV_CHANNELS) {
      throw new Error(`${file}: unsupported WAV channel count ${header.channels} (maximum ${MAX_WAV_CHANNELS})`);
    }
    if (header.sampleRate < MIN_WAV_SAMPLE_RATE || header.sampleRate > MAX_WAV_SAMPLE_RATE) {
      throw new Error(`${file}: unsupported WAV sample rate ${header.sampleRate} Hz (supported ${MIN_WAV_SAMPLE_RATE}..${MAX_WAV_SAMPLE_RATE} Hz)`);
    }
  }
  // Only depths decodeWav handles go direct; anything else (e.g. 12- or 20-bit PCM) falls back to ffmpeg.
  const directDepth = header && ((header.format === 1 && [8, 16, 24, 32].includes(header.bitDepth)) || (header.format === 3 && [32, 64].includes(header.bitDepth)));
  if (header && directDepth) {
    const decodedBytes = header.frames * header.channels * 4;
    if (mode === "normalize" && decodedBytes > byteLimit) throw tooLarge(file, decodedBytes, byteLimit);
    if (mode === "analyze" && byteLimit <= 0) throw tooLarge(file, Math.max(decodedBytes, 1), byteLimit);
    if (decodedBytes <= byteLimit) {
      // Bound raw file size tightly against declared PCM payload + metadata overhead so a crafted
      // WAV with a tiny `data` chunk and gigabytes of trailing data cannot bypass maxDecodedBytes().
      const expectedPcmBytes = header.frames * header.channels * (header.bitDepth / 8);
      const maxMetadataOverhead = Math.min(byteLimit, 16 * 1024 * 1024) + 65536;
      const maxRawWavBytes = Math.min(expectedPcmBytes + maxMetadataOverhead, byteLimit * 2 + maxMetadataOverhead, 3 * 1024 ** 3);
      const raw = readBoundedFile(file, maxRawWavBytes, (bytes) => tooLarge(file, bytes, byteLimit));
      // Patch a streamed (unknown-size) header the same way the ffmpeg path does.
      const wav = decodeWav(fixStreamedWav(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)), byteLimit);
      const frames = wav.channels[0]?.length ?? 0;
      const capFrames = Math.floor(limitSeconds * wav.sampleRate);
      if (mode === "analyze" && frames > capFrames) {
        return { ...wav, channels: wav.channels.map((c) => c.subarray(0, capFrames)), via: "wav", analyzedSeconds: round(capFrames / wav.sampleRate, 3), truncated: true };
      }
      return { ...wav, via: "wav", analyzedSeconds: round(frames / wav.sampleRate, 3), truncated: false };
    }
    // Too large to decode whole: analyze takes the ffmpeg path below (bounded by -t).
  }
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-decode-"));
  const tmp = join(dir, "audio.wav");
  try {
    if (mode === "normalize") {
      if (byteLimit <= 0) throw new Error(`${file}: decoded-PCM budget exhausted (0 bytes available); split the input or increase the available budget`);
      // -fs stops ffmpeg once the output passes the bound, so an oversized input never
      // fills the disk; reaching the limit means the audio is too large.
      const limitBytes = byteLimit + 4096;
      runFfmpeg(file, ["-fs", String(limitBytes)], tmp);
      const produced = readWavHeader(tmp);
      if (!produced) throw new Error(`cannot decode ${file}: ffmpeg produced no audio`);
      // Exact decoded size from what ffmpeg produced (float32, real channel count).
      const bytes = produced.frames * produced.channels * 4;
      if (bytes > byteLimit || statSync(tmp).size >= limitBytes) throw tooLarge(file, Math.max(bytes, statSync(tmp).size), byteLimit);
      const out = readBoundedFile(tmp, byteLimit + 65536, (sz) => tooLarge(file, sz, byteLimit));
      const wav = decodeWav(fixStreamedWav(new Uint8Array(out.buffer, out.byteOffset, out.byteLength)), byteLimit);
      return { ...wav, via: "ffmpeg", analyzedSeconds: round(wav.channels[0].length / wav.sampleRate, 3), truncated: false };
    }
    const maxFrames = Math.floor(byteLimit / (2 * 4));
    if (maxFrames < 2) throw tooLarge(file, 2 * 2 * 4, byteLimit);
    const capFrames = Math.min(Math.floor(limitSeconds * ANALYSIS_RATE), maxFrames - 1);
    // One frame more than we keep: receiving it is the evidence that the input is longer.
    runFfmpeg(file, ["-ac", "2", "-ar", String(ANALYSIS_RATE), "-t", ((capFrames + 1) / ANALYSIS_RATE).toFixed(6), "-fs", String(byteLimit + 65536)], tmp);
    const out = readBoundedFile(tmp, byteLimit + 65536, (sz) => tooLarge(file, sz, byteLimit));
    const wav = decodeWav(fixStreamedWav(new Uint8Array(out.buffer, out.byteOffset, out.byteLength)), byteLimit);
    const frames = wav.channels[0]?.length ?? 0;
    const truncated = frames > capFrames;
    const channels = truncated ? wav.channels.map((c) => c.subarray(0, capFrames)) : wav.channels;
    return { ...wav, channels, via: "ffmpeg", analyzedSeconds: round(channels[0].length / wav.sampleRate, 3), truncated };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function fixStreamedWav(bytes: Uint8Array): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rf64 = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === "RF64";
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    const size = view.getUint32(offset + 4, true);
    if (id === "data") {
      const actual = bytes.length - offset - 8;
      // Keep the RF64 sentinel (the real size is in ds64); otherwise patch an unknown size.
      if (rf64 && size === 0xffffffff) break;
      // A zero size followed by another RIFF chunk is a genuinely empty data chunk, not a streamed one.
      const body = offset + 8;
      const nextIsChunk = size === 0 && body + 8 <= bytes.length && /^[A-Za-z0-9 _-]{4}$/.test(String.fromCharCode(bytes[body], bytes[body + 1], bytes[body + 2], bytes[body + 3])) && body + 8 + view.getUint32(body + 4, true) <= bytes.length;
      if (size === 0xffffffff || (size === 0 && !nextIsChunk) || size > actual) view.setUint32(offset + 4, Math.min(actual, 0xfffffffe), true);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  return bytes;
}

export function analyzeFile(file: string, windowSec = 2): AnalyzeReport {
  const audio = decodeAudioFile(file);
  const report = analyzePcm(audio.channels, audio.sampleRate, { file, bitDepth: audio.bitDepth, windowSec });
  return { ...report, analyzedSeconds: audio.analyzedSeconds, truncated: audio.truncated, decodedVia: audio.via };
}

export function formatAnalyze(r: AnalyzeReport): string {
  const lines = [
    `${sanitizeCliText(r.file, 512)}`,
    `  duration     ${r.durationSec}s @ ${r.sampleRate} Hz, ${r.channels} ch, ${r.bitDepth}-bit${r.truncated ? ` (input is longer; analyzed the first ${r.analyzedSeconds}s)` : ""}${r.decodedVia === "ffmpeg" ? " via ffmpeg" : ""}`,
    `  loudness     ${r.lufs} LUFS integrated, RMS ${r.rmsDb} dBFS, peak ${r.peakDb} dBFS${r.clippedFraction > 0 ? `, clipped ${(r.clippedFraction * 100).toFixed(3)}%` : ""}`,
    r.bpm === null ? `  tempo        unavailable (${r.durationSec < 4 ? "clip shorter than 4 s" : "no steady onsets to measure"})` : `  tempo        ≈${r.bpm} BPM (confidence ${r.bpmConfidence}${r.bpmConfidence < 0.15 ? ", low: treat as a guess" : ""}; alternative ${r.bpmAlternative})`,
    r.key === null ? `  key          unavailable (clip shorter than 1 s)` : `  key          ≈${r.key} (confidence ${r.keyConfidence}${r.keyConfidence < 0.15 ? ", low" : ""}; also ${r.keyAlternatives.join(", ")})`,
    `  timbre       brightness ${r.brightnessHz} Hz, bass share ${Math.round(r.bassRatio * 100)}%`,
    `  silence      ${r.silent ? "SILENT" : `lead ${r.leadingSilenceSec}s, tail ${r.trailingSilenceSec}s`}`,
    `  energy/${r.windowSec}s   ${r.energySparkline}`,
    ...r.energy.map((w) => `    ${String(w.start).padStart(6)}–${String(w.end).padEnd(6)} ${String(w.rmsDb).padStart(6)} dB RMS  ${String(w.peakDb).padStart(6)} dB peak  ${"#".repeat(Math.round(w.energy * 30))}`),
  ];
  return lines.join("\n");
}
