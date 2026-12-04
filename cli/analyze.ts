/**
 * `omnisynth analyze`: measurements an agent can use as a listening proxy.
 * Tempo/key/brightness come from the app's own analysis (src/lib/audio-analysis.ts).
 */
import { readFileSync } from "node:fs";
import { analyzeChannels } from "../src/lib/audio-analysis.ts";
import { integratedLoudness, rmsDb, round, samplePeak, toDb } from "./dsp.ts";
import { decodeWav } from "./wav.ts";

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
  key: string;
  brightnessHz: number;
  bassRatio: number;
  windowSec: number;
  energy: EnergyWindow[];
  energySparkline: string;
  /** Leading/trailing silence below -60 dBFS, seconds. */
  leadingSilenceSec: number;
  trailingSilenceSec: number;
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
    bpm: features?.bpm ?? 0,
    bpmConfidence: features?.bpmConfidence ?? 0,
    key: features ? `${features.key} ${features.scale}` : "",
    brightnessHz: features?.brightnessHz ?? 0,
    bassRatio: features?.bassRatio ?? 0,
    windowSec,
    energy,
    energySparkline: energy.map((w) => BARS[Math.min(8, Math.round(w.energy * 8))]).join(""),
    leadingSilenceSec: round(lead / sampleRate, 3),
    trailingSilenceSec: round(trail / sampleRate, 3),
  };
}

export function analyzeFile(file: string, windowSec = 2): AnalyzeReport {
  const wav = decodeWav(new Uint8Array(readFileSync(file)));
  return analyzePcm(wav.channels, wav.sampleRate, { file, bitDepth: wav.bitDepth, windowSec });
}

export function formatAnalyze(r: AnalyzeReport): string {
  const lines = [
    `${r.file}`,
    `  duration     ${r.durationSec}s @ ${r.sampleRate} Hz, ${r.channels} ch, ${r.bitDepth}-bit`,
    `  loudness     ${r.lufs} LUFS integrated, RMS ${r.rmsDb} dBFS, peak ${r.peakDb} dBFS${r.clippedFraction > 0 ? `, clipped ${(r.clippedFraction * 100).toFixed(3)}%` : ""}`,
    `  tempo/key    ≈${r.bpm} BPM (confidence ${r.bpmConfidence}), ≈${r.key}`,
    `  timbre       brightness ${r.brightnessHz} Hz, bass share ${Math.round(r.bassRatio * 100)}%`,
    `  silence      ${r.silent ? "SILENT" : `lead ${r.leadingSilenceSec}s, tail ${r.trailingSilenceSec}s`}`,
    `  energy/${r.windowSec}s   ${r.energySparkline}`,
    ...r.energy.map((w) => `    ${String(w.start).padStart(6)}–${String(w.end).padEnd(6)} ${String(w.rmsDb).padStart(6)} dB RMS  ${String(w.peakDb).padStart(6)} dB peak  ${"#".repeat(Math.round(w.energy * 30))}`),
  ];
  return lines.join("\n");
}
