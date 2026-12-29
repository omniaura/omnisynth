/**
 * A producer's read of a finished mix: the few measurements that separate a
 * clear mix from a dull one, and what to change. `mixcheck` is the long report
 * for a person or a careful agent; this is short enough to hand back to the
 * producer in the middle of a run. Same input, same notes.
 */
import { sanitizeCliText } from "../shared/sanitize.ts";
import { round } from "./dsp.ts";
import { loudnessStats, spectralFrames, thirdOctaveLtas, tilt } from "./spectrum.ts";

/** One part as it reaches the master, measured during the same render. */
export interface PartLevel {
  id: string;
  /** Mean power per band: below 20 Hz, 20–250 Hz, 250 Hz–2 kHz, 2–5 kHz, 5 kHz and up. */
  power: [number, number, number, number, number];
  /** Highest sample seen. */
  peak: number;
}

export interface MixIssue {
  id: "silent" | "quiet" | "peaky" | "clipping" | "dull" | "harsh" | "hollow" | "muddy" | "narrow" | "phasey" | "rumble" | "missing-part";
  problem: string;
  fix: string;
}

export interface MixNotes {
  seconds: number;
  lufs: number | null;
  truePeakDb: number | null;
  /** True peak minus loudness: how far the hits stand above the body of the mix. */
  punchDb: number | null;
  /** 5 kHz and up against the 250 Hz–2 kHz body. */
  topDb: number | null;
  presenceDb: number | null;
  /** Side against mid; -60 is mono. */
  widthDb: number | null;
  parts?: Array<{ id: string; levelDb: number | null; topDb: number | null; peakDb: number | null }>;
  issues: MixIssue[];
}

export const MAX_MIX_PARTS = 64;

const db = (power: number): number => (power > 1e-12 ? 10 * Math.log10(power) : -120);
const audibleOf = (part: PartLevel) => part.power[1] + part.power[2] + part.power[3] + part.power[4];
const names = (parts: Array<{ id: string }>) => parts.map((part) => `"${part.id}"`).join(", ");

/** The same advice for Strudel code, which has no parts list and no master chain. */
const STRUDEL_FIX: Record<MixIssue["id"], string> = {
  silent: "check that the arrangement has notes in this range and that gains are above 0",
  clipping: "lower every .gain() by the same factor until the peak is under 0",
  quiet: "raise every .gain() by the same factor",
  peaky: "lower the kick's .gain() a little, shorten its attack layer, then raise every other part",
  dull: "raise .lpf() on the hook, keys and hats, add a quiet high-passed white-noise hat with .hpf(7900), and give the kick and snare a short noise click",
  harsh: "lower the .gain() or .lpf() of the brightest hook or hat",
  hollow: "raise .lpf() or .gain() a little on the hook and keys, so 2–5 kHz comes back",
  muddy: "add .hpf(180) to the keys and hook, so only the bass and kick live below that",
  narrow: "keep kick, snare and bass centred. Play the keys and hook as two copies detuned by .add(note(.08)) and .add(note(-.08)) with .pan(.2) and .pan(.8), and pan the hats per step",
  phasey: "bring the widest .pan() values closer to .5",
  rumble: "add .hpf(30) to the bass and .hpf(150) to the keys and hook",
  "missing-part": "raise that part's .gain()",
};

export function mixNotes(channels: Float32Array[], sampleRate: number, parts: PartLevel[] = [], engine: "tone" | "strudel" = "tone"): MixNotes {
  const seconds = round((channels[0]?.length ?? 0) / sampleRate, 1);
  const loud = loudnessStats(channels, sampleRate);
  if (!Number.isFinite(loud.integratedLufs) || loud.integratedLufs < -60) {
    return {
      seconds, lufs: null, truePeakDb: null, punchDb: null, topDb: null, presenceDb: null, widthDb: null,
      issues: [{ id: "silent", problem: "the render is silent", fix: engine === "strudel" ? STRUDEL_FIX.silent : "check mutes, volumes and that the arrangement has notes" }],
    };
  }
  const frames = spectralFrames(channels, sampleRate, {});
  const between = (lo: number, hi: number) => {
    let sum = 0;
    for (let k = Math.max(0, Math.ceil(lo / frames.binHz)); k < frames.ltas.length && k * frames.binHz < hi; k++) sum += frames.ltas[k];
    return sum;
  };
  const whole = between(0, 20_000) || 1e-12;
  const body = between(250, 2000) || 1e-12;
  // A low sample rate has only part of the top band, or none, which is not the same as a silent one.
  const topDb = sampleRate >= 40_000 ? round(db(between(5000, 20_000) / body), 1) : null;
  const presenceDb = round(db(between(2000, 5000) / body), 1);
  const rumble = between(0, 20) / whole;
  const shape = tilt(thirdOctaveLtas(frames));
  let mid = 0, side = 0;
  const left = channels[0], right = channels[1] ?? channels[0];
  for (let i = 0; i < left.length; i++) {
    mid += (left[i] + right[i]) ** 2;
    side += (left[i] - right[i]) ** 2;
  }
  const widthDb = round(Math.max(-60, Math.min(60, db(side / Math.max(mid, 1e-12)))), 1);

  const loudest = Math.max(1e-12, ...parts.map(audibleOf));
  const measured = parts.slice(0, MAX_MIX_PARTS).map((part) => {
    const audible = audibleOf(part);
    return {
      id: part.id,
      levelDb: audible > 1e-12 ? round(db(audible / loudest), 1) : null,
      topDb: audible > 1e-12 ? round(db(part.power[4] / audible), 1) : null,
      peakDb: part.peak > 1e-6 ? round(20 * Math.log10(part.peak), 1) : null,
    };
  }).sort((a, b) => (b.levelDb ?? -999) - (a.levelDb ?? -999));

  const issues: MixIssue[] = [];
  /** The two parts with the most energy in a band. */
  const strongest = (band: number) => names([...parts].filter((part) => part.power[band] > 0).sort((a, b) => b.power[band] - a.power[band]).slice(0, 2));
  if (loud.truePeakDb > 0) issues.push({ id: "clipping", problem: `peaks reach ${loud.truePeakDb} dBTP and will distort`, fix: "turn the loudest part down, or end the master chain with a limiter at -1" });

  const lift = -15 - loud.integratedLufs;
  if (lift > 2.5) {
    if (loud.plr > 17.5) {
      const spiky = measured.filter((part) => part.peakDb !== null).sort((a, b) => b.peakDb! - a.peakDb!)[0];
      issues.push({
        id: "peaky",
        problem: `quiet (${loud.integratedLufs} LUFS) because short hits stand ${loud.plr} dB above everything else`,
        fix: `${spiky ? `"${spiky.id}" has the highest peaks: lower it 2–4 dB or compress it (ratio 4, attack 0.003). ` : "Lower or compress the drum with the highest peaks. "}Then bring the other parts up and add {"type":"gain","gain":${gainFor(lift)}} on the master just before the final limiter`,
      });
    } else {
      issues.push({
        id: "quiet",
        problem: `quiet (${loud.integratedLufs} LUFS; a finished mix sits near -15)`,
        fix: `on the master, add {"type":"gain","gain":${gainFor(lift)}} just before the final limiter (threshold -1), or raise every part ${Math.min(6, Math.round(lift))} dB`,
      });
    }
  }

  // The body-relative top and the tilt residual must agree, so a sparse or bass-only mix is not called dull.
  if (topDb !== null && topDb < -21 && shape.airDb < 1) {
    const dull = measured.filter((part) => part.levelDb !== null && part.levelDb > -30 && part.topDb !== null && part.topDb < -30).slice(0, 4);
    const bright = measured.filter((part) => part.topDb !== null && part.topDb > -8).slice(0, 3);
    issues.push({
      id: "dull",
      problem: `dull: 5 kHz and up is ${-topDb} dB under the mids (clear mixes are around 12 to 19)`,
      fix: `first remove low-pass filters that are there for tone rather than space, starting with hats, snare and claps. ${bright.length ? `Raise ${names(bright)} 2–4 dB. ` : "No part carries the top: add or brighten hats, a shaker or a ride. "}${dull.length ? `Darkest parts: ${names(dull)}; open one of them up. ` : ""}Only then add master eq high +1 to +2`,
    });
  } else if (shape.harshDb > 3.5 && ((topDb !== null && topDb > -6) || (presenceDb !== null && presenceDb > -13))) {
    issues.push({ id: "harsh", problem: `harsh: 2–5 kHz is ${shape.harshDb} dB over a balanced mix`, fix: `${strongest(3) ? `most of it is ${strongest(3)}: cut` : "on the brightest lead, cut"} its high eq by 2–3 dB. Keep its volume, so the hook stays in front, and do not cut the master` });
  } else if (presenceDb !== null && presenceDb < -25 && topDb !== null && topDb - presenceDb > 10) {
    issues.push({ id: "hollow", problem: `hollow: 2–5 kHz is ${-presenceDb} dB under the mids (clear mixes are around 16 to 20), so the parts lose their detail`, fix: "undo part of the eq or low-pass cuts between 1.5 and 5 kHz on the lead, chords and master, 3 dB at a time" });
  }
  if (shape.mudDb > 4) {
    issues.push({ id: "muddy", problem: `muddy: 200–500 Hz is ${shape.mudDb} dB over a balanced mix`, fix: "high-pass chords, pads and leads near 150–200 Hz, and let only the bass and kick live below that" });
  }

  if (widthDb < -22) {
    issues.push({
      id: "narrow",
      problem: widthDb <= -50 ? "mono: left and right are identical" : `narrow: the sides are ${-widthDb} dB under the centre (clear mixes are around 10 to 18)`,
      fix: "keep kick, snare, bass and lead centred. Pan hats and percussion 0.2–0.4 to opposite sides, and pan the chords, pad and any second melody 0.3–0.5 against each other",
    });
  } else if (widthDb > -1) {
    issues.push({ id: "phasey", problem: "the sides are as loud as the centre, so parts will vanish on a phone", fix: "narrow the widest pad and keep the bass and kick centred" });
  }

  if (rumble > 0.1) {
    const total = parts.reduce((sum, part) => sum + part.power[0], 0);
    const from = parts.filter((part) => part.power[0] > total * 0.2).sort((a, b) => b.power[0] - a.power[0]).slice(0, 3);
    issues.push({
      id: "rumble",
      problem: `${Math.round(rumble * 100)}% of the energy is below 20 Hz, where nobody hears it, and it eats the loudness`,
      fix: `add {"type":"filter","filterType":"highpass","frequency":${from.length ? 100 : 30}} to ${from.length ? names(from) : "the master, first in the chain"}`,
    });
  }

  const lost = measured.filter((part) => part.levelDb !== null && part.levelDb < -42).slice(0, 4);
  if (lost.length) issues.push({ id: "missing-part", problem: `${names(lost)} plays but cannot be heard`, fix: "raise it, or remove it" });

  return {
    seconds, lufs: loud.integratedLufs, truePeakDb: loud.truePeakDb, punchDb: loud.plr, topDb, presenceDb, widthDb,
    ...(measured.length ? { parts: measured } : {}),
    issues: engine === "strudel" ? issues.map((issue) => ({ ...issue, fix: STRUDEL_FIX[issue.id] })) : issues,
  };
}

/** Linear gain for a lift in dB, within what the gain effect accepts. */
function gainFor(lift: number): number {
  return round(Math.max(1.1, Math.min(2, 10 ** (lift / 20))), 2);
}

export function formatMixNotes(notes: MixNotes): string {
  if (notes.lufs === null) return notes.issues.map((issue) => `${issue.problem}: ${issue.fix}`).join("\n");
  return [
    `${notes.lufs} LUFS · peak ${notes.truePeakDb} dBTP · hits ${notes.punchDb} dB over the body · top ${notes.topDb === null ? "not measured" : `${notes.topDb} dB`} · presence ${notes.presenceDb} dB · width ${notes.widthDb} dB`,
    ...(notes.parts ? [`Parts, loudest first (level / share above 5 kHz): ${notes.parts.map((part) => `${part.id} ${part.levelDb ?? "silent"} / ${part.topDb ?? "-"}`).join(", ")}`] : []),
    ...(notes.issues.length ? notes.issues.map((issue, i) => `${i + 1}. ${issue.problem}. Fix: ${issue.fix}.`) : ["Nothing measurable to fix."]),
  ].join("\n");
}

/** Validate part levels that crossed from the render page. */
export function readPartLevels(raw: unknown): PartLevel[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_MIX_PARTS).flatMap((item) => {
    const part = item as Partial<PartLevel> | null;
    if (!part || typeof part.id !== "string" || !Array.isArray(part.power) || part.power.length !== 5) return [];
    const power = part.power.map((value) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0)) as PartLevel["power"];
    return [{ id: sanitizeCliText(part.id, 64), power, peak: typeof part.peak === "number" && Number.isFinite(part.peak) ? Math.max(0, part.peak) : 0 }];
  });
}
