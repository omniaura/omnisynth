/**
 * `omnisynth analyze`: measurements an agent can use as a listening proxy.
 * Tempo/key/brightness come from the app's own analysis (src/lib/audio-analysis.ts).
 */
import { execFileSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeChannels } from "../src/lib/audio-analysis.ts";
import { integratedLoudness, rmsDb, round, samplePeak, toDb } from "./dsp.ts";
import { estimateKey, estimateTempo } from "./music-features.ts";
import { decodeWav, type DecodedWav } from "./wav.ts";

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
  bpm: number;
  bpmConfidence: number;
  /** Second-best tempo (often the half/double or the 3/2 swing alias). */
  bpmAlternative: number;
  key: string;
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
  /** Set when the input was longer than analyze decodes (OMNISYNTH_ANALYZE_MAX_SECONDS, ~1.5 GiB of audio). */
  truncatedAtSec?: number;
}

const BARS = " ▁▂▃▄▅▆▇█";

export function analyzePcm(channels: Float32Array[], sampleRate: number, opts: { file?: string; bitDepth?: number; windowSec?: number } = {}): AnalyzeReport {
  const frames = channels[0]?.length ?? 0;
  const windowSec = opts.windowSec ?? 2;
  const win = Math.max(1, Math.round(windowSec * sampleRate));
  const energy: EnergyWindow[] = [];
  for (let start = 0; start < frames; start += win) {
    const end = Math.min(frames, start + win);
    let peak = 0;
    for (const c of channels) for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(c[i]));
    energy.push({ start: round(start / sampleRate, 2), end: round(end / sampleRate, 2), rmsDb: round(rmsDb(channels, start, end), 1), peakDb: round(toDb(peak), 1), energy: 0 });
  }
  const linear = energy.map((w) => (Number.isFinite(w.rmsDb) ? Math.pow(10, w.rmsDb / 20) : 0));
  const loudest = Math.max(1e-9, ...linear);
  energy.forEach((w, i) => (w.energy = round(linear[i] / loudest, 2)));
  const peak = samplePeak(channels);
  const clipLevel = Math.pow(10, -0.1 / 20);
  let clipped = 0;
  for (const c of channels) for (let i = 0; i < c.length; i++) if (Math.abs(c[i]) >= clipLevel) clipped++;
  const threshold = Math.pow(10, -60 / 20);
  const loudAt = (i: number) => channels.some((c) => Math.abs(c[i]) > threshold);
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
    peakDb: round(toDb(peak)),
    lufs: round(integratedLoudness(channels, sampleRate)),
    rmsDb: round(rmsDb(channels)),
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

/** Longest stretch analyze decodes (memory bound); override with OMNISYNTH_ANALYZE_MAX_SECONDS. */
export function maxAnalyzeSeconds(): number {
  const v = Number(process.env.OMNISYNTH_ANALYZE_MAX_SECONDS);
  return Number.isFinite(v) && v > 0 ? v : 3600;
}
/** Decoded float audio held in memory at most (stereo float32); longer input is analyzed up to this. */
const MAX_DECODED_BYTES = 1.5 * 1024 ** 3;

/** Sample rate and duration of the first audio stream, from ffprobe. Throws when they cannot be read. */
function probe(file: string): { sampleRate: number; duration: number | null } {
  let out: string;
  try {
    out = execFileSync(process.env.OMNISYNTH_FFPROBE || "ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=sample_rate:format=duration", "-of", "json", file], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  } catch (error) {
    const missing = (error as { code?: string }).code === "ENOENT";
    throw new Error(`cannot read ${file}: ${missing ? "ffprobe is not installed (needed for non-WAV input)" : "ffprobe could not read it"}`);
  }
  const info = JSON.parse(out) as { streams?: Array<{ sample_rate?: string }>; format?: { duration?: string } };
  const sampleRate = Number(info.streams?.[0]?.sample_rate);
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error(`cannot read ${file}: no audio stream with a sample rate`);
  const duration = Number(info.format?.duration);
  return { sampleRate, duration: Number.isFinite(duration) && duration > 0 ? duration : null };
}

/** WAV header facts without decoding samples: lets the size gate use the decoded (float32) size. */
function wavInfo(file: string): { sampleRate: number; channels: number; frames: number } | null {
  const fd = openSync(file, "r");
  try {
    const head = new Uint8Array(1 << 20);
    const n = readSync(fd, head, 0, head.length, 0);
    const bytes = head.subarray(0, n);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
    if (n < 12 || (tag(0) !== "RIFF" && tag(0) !== "RF64") || tag(8) !== "WAVE") return null;
    let offset = 12;
    let channels = 0;
    let sampleRate = 0;
    let bitDepth = 0;
    let rf64Data: number | undefined;
    while (offset + 8 <= n) {
      const id = tag(offset);
      const size = view.getUint32(offset + 4, true);
      const body = offset + 8;
      if (id === "fmt " && body + 16 <= n) {
        channels = view.getUint16(body + 2, true);
        sampleRate = view.getUint32(body + 4, true);
        bitDepth = view.getUint16(body + 14, true);
      } else if (id === "ds64" && body + 16 <= n) {
        rf64Data = view.getUint32(body + 8, true) + view.getUint32(body + 12, true) * 2 ** 32;
      } else if (id === "data") {
        const total = statSync(file).size - body;
        const dataBytes = Math.min(size === 0xffffffff ? (rf64Data ?? total) : size, total);
        if (!channels || !sampleRate || !bitDepth) return null;
        return { sampleRate, channels, frames: Math.floor(dataBytes / ((bitDepth / 8) * channels)) };
      }
      offset = body + size + (size % 2);
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

export interface DecodeOptions {
  /** Analyze may look at a prefix of long input; normalize must not (default true). */
  allowTruncate?: boolean;
}

/**
 * Decode WAV directly; anything else (mp3, m4a, mp4, flac, ogg, aiff, …), and
 * WAVs whose decoded float32 samples exceed the memory bound, through ffmpeg
 * to 32-bit float WAV at the source sample rate (first audio stream). At most
 * maxAnalyzeSeconds() and ~1.5 GiB of decoded audio are held; longer input is
 * cut to that prefix with `truncatedAtSec` set, or refused when
 * `allowTruncate` is false.
 */
export function decodeAudioFile(file: string, opts: DecodeOptions = {}): DecodedWav & { via: "wav" | "ffmpeg"; truncatedAtSec?: number } {
  const allowTruncate = opts.allowTruncate !== false;
  const limit = maxAnalyzeSeconds();
  const tooLong = (seconds: number, sampleRate: number) =>
    new Error(`${file} is ${Math.round(seconds)} s at ${sampleRate} Hz, more than fits in memory for this command (${Math.floor(Math.min(limit, MAX_DECODED_BYTES / (sampleRate * 2 * 4)))} s); split it first, e.g. ffmpeg -i in -f segment -segment_time 1800 part%02d.wav`);
  const info = wavInfo(file);
  if (info) {
    const capFrames = Math.floor(Math.min(limit * info.sampleRate, MAX_DECODED_BYTES / (Math.max(2, info.channels) * 4)));
    const decodedBytes = info.frames * info.channels * 4;
    if (info.frames > capFrames && !allowTruncate) throw tooLong(info.frames / info.sampleRate, info.sampleRate);
    if (decodedBytes <= MAX_DECODED_BYTES && statSync(file).size <= MAX_DECODED_BYTES * 2) {
      const wav = decodeWav(new Uint8Array(readFileSync(file)));
      if (wav.channels[0].length > capFrames) return { ...wav, channels: wav.channels.map((c) => c.slice(0, capFrames)), via: "wav", truncatedAtSec: round(capFrames / wav.sampleRate, 3) };
      return { ...wav, via: "wav" };
    }
  }
  // Decode to a temporary file (not a pipe), capped by duration so memory stays bounded.
  const { sampleRate, duration } = probe(file);
  const cap = Math.min(limit, Math.floor(MAX_DECODED_BYTES / (sampleRate * 2 * 4)));
  const truncated = duration !== null && duration > cap + 0.05;
  if (truncated && !allowTruncate) throw tooLong(duration!, sampleRate);
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-decode-"));
  const tmp = join(dir, "audio.wav");
  try {
    execFileSync(process.env.OMNISYNTH_FFMPEG || "ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", file, "-map", "0:a:0", "-t", String(cap), "-ac", "2", "-ar", String(sampleRate), "-c:a", "pcm_f32le", "-rf64", "auto", tmp], {
      stdio: ["ignore", "ignore", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
    const out = readFileSync(tmp);
    const decoded = decodeWav(fixStreamedWav(new Uint8Array(out.buffer, out.byteOffset, out.byteLength)));
    // Without a container duration, reaching the cap exactly is the only evidence of more input.
    const hitCap = truncated || (duration === null && decoded.channels[0].length >= Math.floor(cap * decoded.sampleRate));
    if (hitCap && !allowTruncate) throw tooLong(decoded.channels[0].length / decoded.sampleRate, decoded.sampleRate);
    return { ...decoded, via: "ffmpeg", ...(hitCap ? { truncatedAtSec: cap } : {}) };
  } catch (ffmpegError) {
    if ((ffmpegError as Error).message?.includes("more than fits in memory")) throw ffmpegError;
    const detail = (ffmpegError as { code?: string }).code === "ENOENT" ? "ffmpeg is not installed" : String((ffmpegError as { stderr?: Buffer }).stderr ?? (ffmpegError as Error).message).trim().split("\n").slice(-1)[0];
    throw new Error(`cannot decode ${file}: ffmpeg failed: ${detail}`);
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
      if (size === 0xffffffff || size === 0 || size > actual) view.setUint32(offset + 4, Math.min(actual, 0xfffffffe), true);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  return bytes;
}

export function analyzeFile(file: string, windowSec = 2): AnalyzeReport {
  const audio = decodeAudioFile(file);
  const report = analyzePcm(audio.channels, audio.sampleRate, { file, bitDepth: audio.bitDepth, windowSec });
  return audio.truncatedAtSec ? { ...report, truncatedAtSec: audio.truncatedAtSec } : report;
}

export function formatAnalyze(r: AnalyzeReport): string {
  const lines = [
    `${r.file}`,
    `  duration     ${r.durationSec}s @ ${r.sampleRate} Hz, ${r.channels} ch, ${r.bitDepth}-bit${r.truncatedAtSec ? ` (input is longer; analyzed the first ${r.truncatedAtSec}s)` : ""}`,
    `  loudness     ${r.lufs} LUFS integrated, RMS ${r.rmsDb} dBFS, peak ${r.peakDb} dBFS${r.clippedFraction > 0 ? `, clipped ${(r.clippedFraction * 100).toFixed(3)}%` : ""}`,
    `  tempo        ≈${r.bpm} BPM (confidence ${r.bpmConfidence}${r.bpmConfidence < 0.15 ? ", low: treat as a guess" : ""}; alternative ${r.bpmAlternative})`,
    `  key          ≈${r.key} (confidence ${r.keyConfidence}${r.keyConfidence < 0.15 ? ", low" : ""}; also ${r.keyAlternatives.join(", ")})`,
    `  timbre       brightness ${r.brightnessHz} Hz, bass share ${Math.round(r.bassRatio * 100)}%`,
    `  silence      ${r.silent ? "SILENT" : `lead ${r.leadingSilenceSec}s, tail ${r.trailingSilenceSec}s`}`,
    `  energy/${r.windowSec}s   ${r.energySparkline}`,
    ...r.energy.map((w) => `    ${String(w.start).padStart(6)}–${String(w.end).padEnd(6)} ${String(w.rmsDb).padStart(6)} dB RMS  ${String(w.peakDb).padStart(6)} dB peak  ${"#".repeat(Math.round(w.energy * 30))}`),
  ];
  return lines.join("\n");
}
