/**
 * `omnisynth describe`: a short, deterministic text summary of a piece of
 * audio. No model involved. Tempo and key estimates, sections found from
 * energy and spectral novelty, and which instrument families are present in
 * each section, estimated from band energies and transients. Good enough for
 * an agent to sanity-check an arrangement ("the drop starts at 1:13 and the
 * bass is missing in the intro"), not a transcription.
 */
import { basename } from "node:path";
import { round } from "./dsp.ts";
import { estimateKey, estimateTempo } from "./music-features.ts";
import { lowHitPitches } from "./mixcheck.ts";
import { BANDS, butterworth, detectOnsets, filtered, formatTime, loudnessStats, mono, powDb, rmsEnvelope, sparkline, spectralFrames } from "./spectrum.ts";

export type Presence = "none" | "low" | "present" | "strong";

export interface Section {
  index: number;
  label: string;
  start: number;
  end: number;
  /** Short-term loudness, LUFS-ish (K-weighted not applied; RMS dBFS). */
  levelDb: number;
  energy: "quiet" | "medium" | "full";
  families: Record<string, Presence>;
}

export interface DescribeReport {
  ok: true;
  file: string;
  durationSec: number;
  /** Null when there is no clear pulse (music-features). */
  bpm: number | null;
  bpmConfidence: number;
  /** Null when there is no clear key. */
  key: string | null;
  keyConfidence: number;
  lufs: number;
  sections: Section[];
  energySparkline: string;
  summary: string;
}

const FAMILIES = ["kick", "snare/clap", "hats/cymbals", "bass", "chords/pads", "lead/melody", "noise/texture"] as const;

interface WindowFeatures {
  t: number;
  bandDb: number[];
  rmsDb: number;
  kickRate: number;
  snareRate: number;
  hatRate: number;
  flat: number;
  sustainedLow: number;
  tonalMid: number;
  tonalHigh: number;
}

function onsetTimes(x: Float32Array, sr: number, lo: number, hi: number, winMs: number): number[] {
  const f = filtered(x, [...(lo > 0 ? butterworth("highpass", lo, sr, 4) : []), ...(hi > 0 ? butterworth("lowpass", hi, sr, 4) : [])]);
  return detectOnsets(f, sr, { minRiseDb: 9, floorMs: 30, refractoryMs: 60, relMinDb: -30, winMs }).map((o) => o.t);
}

function maxVal(values: number[], fallback = -Infinity): number {
  let best = fallback;
  for (let i = 0; i < values.length; i++) if (values[i] > best) best = values[i];
  return best;
}

function countRateInRange(sorted: number[], a: number, b: number): number {
  if (!(b > a) || !sorted.length) return 0;
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < a) lo = mid + 1;
    else hi = mid;
  }
  const first = lo;
  hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < b) lo = mid + 1;
    else hi = mid;
  }
  return (lo - first) / (b - a);
}

export function describePcm(channels: Float32Array[], sampleRate: number, file = ""): DescribeReport {
  const sr = sampleRate;
  if (!Number.isFinite(sr) || sr <= 0) throw new Error(`describePcm: invalid sample rate ${sr}`);
  const m = mono(channels);
  const dur = m.length / sr;
  const tempo = estimateTempo(channels, sr);
  const key = estimateKey(channels, sr);
  const loud = loudnessStats(channels, sr);
  const sp = spectralFrames([m], sr, { columns: true });
  const win = 1; // seconds per feature window
  const nWin = Math.max(1, Math.ceil(dur / win));
  // Onset streams per family band.
  // Kicks: low hits at the most common low pitch (a kick repeats its pitch; bass notes move).
  const hits = lowHitPitches(m, sr);
  const hist = new Map<number, number>();
  for (const h of hits) hist.set(Math.round(h.semitone), (hist.get(Math.round(h.semitone)) ?? 0) + 1);
  const mode = [...hist.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const kicks = mode === undefined ? [] : hits.filter((h) => Math.abs(h.semitone - mode) <= 1.5).map((h) => h.t);
  // 10 ms windows: crackle and hiss pops average out, drum hits do not.
  const snares = onsetTimes(m, sr, 1000, 5000, 10);
  const hats = onsetTimes(m, sr, 6000, 0, 10);
  const env = rmsEnvelope(filtered(m, butterworth("lowpass", 250, sr, 4)), sr, 10, 30);
  const lowFloor = (a: number, b: number) => {
    // 20th percentile of the low-band envelope: sustained bass rather than kick hits.
    const v = Array.from(env.subarray(Math.floor(a * 100), Math.min(env.length, Math.floor(b * 100)))).sort((p, q) => p - q);
    return v.length ? v[Math.floor(v.length * 0.2)] : 0;
  };
  const feats: WindowFeatures[] = [];
  for (let w = 0; w < nWin; w++) {
    const a = w * win;
    const b = Math.min(dur, a + win);
    const f0 = Math.min(Math.floor(a / sp.hopSec), Math.max(0, sp.frames - 1));
    const f1 = Math.max(f0 + 1, Math.floor(b / sp.hopSec));
    const band = new Array(BANDS.length).fill(0);
    let flatNum = 0;
    let flatDen = 0;
    let tonalMid = 0;
    let tonalHigh = 0;
    let frames = 0;
    for (let f = f0; f < Math.min(f1, sp.frames); f++) {
      frames++;
      for (let k = 0; k < BANDS.length; k++) band[k] += sp.band[f][k];
      const col = sp.columns![f];
      // Flatness 2–10 kHz (noise) and peakiness 250 Hz–2 kHz / 2–5 kHz (tonal content).
      const fl = (lo: number, hi: number) => {
        // Clamp to the bins that exist (a 32 kHz file has nothing above 16 kHz).
        const k0 = Math.min(col.length, Math.round(lo / sp.binHz));
        const k1 = Math.min(col.length, Math.round(hi / sp.binHz));
        if (k1 <= k0) return { flat: 0, e: 0 };
        let e = 0;
        let lg = 0;
        for (let k = k0; k < k1; k++) {
          const p = col[k] + 1e-14;
          e += p;
          lg += Math.log(p);
        }
        return { flat: Math.exp(lg / (k1 - k0)) / (e / (k1 - k0)), e };
      };
      const hiF = fl(2000, 10000);
      flatNum += hiF.flat * hiF.e;
      flatDen += hiF.e;
      const mid = fl(250, 2000);
      tonalMid += (1 - Math.min(1, mid.flat * 10)) * mid.e;
      const top = fl(1000, 5000);
      tonalHigh += (1 - Math.min(1, top.flat * 10)) * top.e;
    }
    const bandDb = band.map((p) => powDb(p / Math.max(1, frames)));
    const count = (ts: number[]) => countRateInRange(ts, a, b);
    const rms = rmsEnvelope(m.subarray(Math.floor(a * sr), Math.floor(b * sr)), sr, 1000 * (b - a), 1000 * (b - a))[0] ?? 0;
    feats.push({
      t: a,
      bandDb,
      rmsDb: rms > 0 ? 20 * Math.log10(rms) : -120,
      kickRate: count(kicks),
      snareRate: count(snares),
      hatRate: count(hats),
      flat: flatDen > 0 ? flatNum / flatDen : 0,
      sustainedLow: lowFloor(a, b),
      tonalMid: powDb(tonalMid / Math.max(1, frames)),
      tonalHigh: powDb(tonalHigh / Math.max(1, frames)),
    });
  }
  // Novelty: distance between the mean feature vectors of the 4 s before and after each point.
  const vec = (f: WindowFeatures) => [...f.bandDb.map((v) => Math.max(-80, v) / 10), Math.max(-80, f.rmsDb) / 6, Math.min(8, f.kickRate), Math.min(8, f.snareRate), Math.min(12, f.hatRate) / 2];
  const V = feats.map(vec);
  const span = Math.min(4, Math.floor(nWin / 4));
  const novelty = V.map((_, i) => {
    if (i < span || i > V.length - span) return 0;
    let d = 0;
    for (let k = 0; k < V[0].length; k++) {
      let before = 0;
      let after = 0;
      for (let j = 1; j <= span; j++) {
        before += V[i - j][k];
        after += V[i + j - 1][k];
      }
      d += ((after - before) / span) ** 2;
    }
    return Math.sqrt(d);
  });
  const sorted = [...novelty].filter((v) => v > 0).sort((a, b) => a - b);
  const thr = sorted.length ? Math.max(sorted[Math.floor(sorted.length * 0.85)], (sorted[sorted.length - 1] ?? 0) * 0.35) : Infinity;
  const bounds = [0];
  for (let i = 1; i < novelty.length - 1; i++) {
    if (novelty[i] >= thr && novelty[i] >= novelty[i - 1] && novelty[i] >= novelty[i + 1] && i - bounds[bounds.length - 1] >= 6) bounds.push(i);
  }
  bounds.push(nWin);
  // Sections and their families.
    const maxRms = maxVal(feats.map((f) => f.rmsDb), -90);
    const maxLow = maxVal(feats.map((f) => f.sustainedLow), 1e-9);
    const maxMid = maxVal(feats.map((f) => f.tonalMid));
    const maxHigh = maxVal(feats.map((f) => f.tonalHigh));
    const sections: Section[] = [];
    const signatures: number[][] = [];
    for (let s = 0; s < bounds.length - 1; s++) {
      const ws = feats.slice(bounds[s], bounds[s + 1]);
      const mean = (g: (f: WindowFeatures) => number) => ws.reduce((a, f) => a + g(f), 0) / Math.max(1, ws.length);
      const level = mean((f) => f.rmsDb);
      const rate = (r: number, hi: number): Presence => (r < 0.15 ? "none" : r < hi * 0.4 ? "low" : r < hi ? "present" : "strong");
      const rel = (db: number, max: number): Presence => (db < -90 ? "none" : db < Math.max(max, -90) - 30 ? "none" : db < Math.max(max, -90) - 18 ? "low" : db < Math.max(max, -90) - 8 ? "present" : "strong");
    const families: Record<string, Presence> = {
      kick: rate(mean((f) => f.kickRate), 2),
      "snare/clap": rate(mean((f) => f.snareRate), 2),
      "hats/cymbals": rate(mean((f) => f.hatRate), 4),
      bass: rel(20 * Math.log10(Math.max(1e-9, mean((f) => f.sustainedLow))), 20 * Math.log10(maxLow)),
      "chords/pads": rel(mean((f) => f.tonalMid), maxMid),
      "lead/melody": rel(mean((f) => f.tonalHigh), maxHigh),
      "noise/texture": mean((f) => f.flat) > 0.35 ? (level < maxRms - 20 ? "strong" : "present") : mean((f) => f.flat) > 0.2 ? "low" : "none",
    };
    signatures.push(vec({ ...ws[0], bandDb: BANDS.map((_, k) => mean((f) => f.bandDb[k])), rmsDb: level, kickRate: mean((f) => f.kickRate), snareRate: mean((f) => f.snareRate), hatRate: mean((f) => f.hatRate) }));
    sections.push({ index: s, label: "", start: round(bounds[s] * win, 1), end: round(Math.min(dur, bounds[s + 1] * win), 1), levelDb: round(level, 1), energy: level > maxRms - 4 ? "full" : level > maxRms - 12 ? "medium" : "quiet", families });
  }
  // Letters: sections whose signatures are close share a letter (A, B, A').
  const letters: string[] = [];
  const seen: Array<{ letter: string; sig: number[]; count: number }> = [];
  for (const sig of signatures) {
    const match = seen.find((p) => Math.sqrt(p.sig.reduce((a, v, k) => a + (v - sig[k]) ** 2, 0)) < 1.6);
    if (match) {
      match.count++;
      letters.push(`${match.letter}${"'".repeat(match.count - 1)}`);
    } else {
      const letter = seen.length < 26 ? String.fromCharCode(65 + seen.length) : `S${seen.length + 1}`;
      seen.push({ letter, sig, count: 1 });
      letters.push(letter);
    }
  }
  sections.forEach((s, i) => (s.label = letters[i]));
  const sparkVals = feats.map((f) => f.rmsDb);
  const summaryParts = [`${formatTime(dur)} long`, tempo.bpm ? `≈${tempo.bpm} bpm${tempo.confidence < 0.15 ? " (low confidence)" : ""}` : "no clear tempo", key.key ? `≈${key.key}${key.confidence < 0.15 ? " (low confidence)" : ""}` : "no clear key", `${sections.length} section${sections.length === 1 ? "" : "s"} (${letters.join(" ")})`];
  const full = sections.filter((s) => s.energy === "full");
  if (full.length) summaryParts.push(`loudest from ${formatTime(full[0].start)}`);
  return {
    ok: true,
    file,
    durationSec: round(dur, 2),
    bpm: tempo.bpm,
    bpmConfidence: tempo.confidence,
    key: key.key,
    keyConfidence: key.confidence,
    lufs: loud.integratedLufs,
    sections,
    energySparkline: sparkline(sparkVals, maxVal(sparkVals, -120) - 30, maxVal(sparkVals, -120)),
    summary: summaryParts.join(", "),
  };
}

export function formatDescribe(r: DescribeReport): string {
  const short: Record<Presence, string> = { none: "·", low: "low", present: "yes", strong: "STRONG" };
  const L = [`${basename(r.file)}: ${r.summary}`, `  ${r.lufs} LUFS · key confidence ${r.keyConfidence} · tempo confidence ${r.bpmConfidence}`, `  energy per second: ${r.energySparkline}`, "", "sections (families: kick, snare/clap, hats/cymbals, bass, chords/pads, lead/melody, noise/texture; estimated from bands and transients):"];
  for (const s of r.sections) {
    const fam = FAMILIES.map((f) => `${f} ${short[s.families[f]]}`).join(", ");
    L.push(`  ${s.label.padEnd(4)} ${formatTime(s.start)}–${formatTime(s.end)}  ${s.energy.padEnd(6)} ${String(s.levelDb).padStart(6)} dB  ${fam}`);
  }
  return L.join("\n");
}
