import { drumNote, pitch } from "../../shared/midi";
import type { Step } from "../engine/patterns";
import { wander } from "../library/starters";

/**
 * One-tap changes nobody can get wrong. They keep the song's chords, its quiet
 * bars and how hard it is played, and only change what happens inside them.
 */

export interface RemixTrack { id: string; name: string; instrument: string; isDrum: boolean; volume: number; subdivision: string; notes: Step[] }
export interface RemixSong { bpm: number; timeSignature: [number, number]; tracks: RemixTrack[]; sections: Array<{ id: string; timeSignature?: [number, number]; trackPatterns: Record<string, Step[]> }> }
/** New steps for the loop itself and for every section, by part. */
export interface Remix { base: Record<string, Step[]>; sections: Record<string, Record<string, Step[]>> }

const BAR = 16;
type Role = "low" | "back" | "tick";
type Beat = Record<Role, string>;
/** x is a hit, o a soft one. Slow songs lean back; fast ones keep a pulse to move to. */
const SLOW: Beat[] = [
  { low: "x......x.x......", back: "....x.......x..o", tick: "x.o.x.o.x.o.x.o." },
  { low: "x.....x......x..", back: "........x.......", tick: "xoooxoooxoooxooo" },
  { low: "x.x.......x..x..", back: "....x..o.o..x...", tick: "x.x.xox.x.x.xox." },
  { low: "x..x......x.....", back: "....x.......x...", tick: "x.oxx.oxx.oxx.ox" },
  { low: "x.......x.......", back: "....x..o....x...", tick: "..x...x...x...x." },
];
const FAST: Beat[] = [
  { low: "x...x...x...x...", back: "....x.......x...", tick: "..x...x...x...x." },
  { low: "x...x...x...x.o.", back: "....x.......x..o", tick: "x.oxx.oxx.oxx.ox" },
  { low: "x...x...x...x...", back: "....x..o.o..x...", tick: "xoxoxoxoxoxoxoxo" },
  { low: "x..x..x.x..x..x.", back: "....x.......x...", tick: "x.x.x.x.x.x.x.x." },
  { low: "x...x..xx...x...", back: "....x.......x.oo", tick: "ooxoooxoooxoooxo" },
];
const beatsFor = (song: RemixSong) => song.bpm >= 110 ? FAST : SLOW;
const TUNES = ["x...x...x.x.x...", "x..x..x...x.....", "..x.x...x...x.x.", "x.x...x.....x...", "x.....x.x...x..."];
/** Chords are struck the way hands do it; a tune's rhythm sounds clumsy on them. */
const STABS = ["x..x..x...x..x..", "..x..x....x..x..", "x.....x..x......", "x..x....x..x....", "x..x..x..x..x...", "x.....x...x.x..."];
const SHAPES = [[0, 1, 2, 1], [2, 1, 0, 1], [0, 2, 1, 2], [0, 0, 2, 1], [1, 2, 0, 2], [2, 2, 1, 0]];

export const beatCount = Math.max(SLOW.length, FAST.length);

/** Rain, crashes and anything unfamiliar keep doing what they were doing. */
function role(track: RemixTrack): Role | null {
  if (!track.isDrum) return null;
  const drum = drumNote(track.instrument, track.name);
  if (drum === 36) return "low";
  if (drum === 42) return "tick";
  return /snare|clap|snap/i.test(`${track.instrument} ${track.name}`) ? "back" : null;
}

const MAX_REMIX_CHORD_NOTES = 16;
const MAX_REMIX_BARS_PER_PASS = 512;
const MAX_REMIX_TOTAL_BARS = 2048;
const MAX_REMIX_SECTIONS = 128;
const MAX_REMIX_PASS_STEPS = MAX_REMIX_BARS_PER_PASS * BAR;
const pitches = (step: Step): number[] => {
  if (step.rest || step.note === undefined) return [];
  const list = Array.isArray(step.note) ? step.note : [step.note];
  const limit = Math.min(list.length, MAX_REMIX_CHORD_NOTES);
  const out: number[] = [];
  for (let i = 0; i < limit; i++) {
    const value = pitch(list[i]);
    if (value !== null) out.push(value);
  }
  return out;
};
const stepToneMask = (step: Step): number => {
  if (step.rest || step.note === undefined) return 0;
  const list = Array.isArray(step.note) ? step.note : [step.note];
  const limit = Math.min(list.length, MAX_REMIX_CHORD_NOTES);
  let mask = 0;
  for (let i = 0; i < limit; i++) {
    const value = pitch(list[i]);
    if (value !== null) mask |= 1 << (((value % 12) + 12) % 12);
  }
  return mask;
};
const middle = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
/**
 * Classify a melodic track across the full remixable window (`MAX_REMIX_PASS_STEPS`):
 * - `"chord"` if any step plays multiple notes (short-circuits on first chord)
 * - `"lead"` if it plays single notes above the bass (`average >= 57`)
 * - `"none"` otherwise.
 */
function classifyTrack(track: RemixTrack): "lead" | "chord" | "none" {
  if (track.isDrum) return "none";
  const limit = Math.min(track.notes.length, MAX_REMIX_PASS_STEPS);
  let count = 0;
  let sum = 0;
  for (let i = 0; i < limit; i++) {
    const step = track.notes[i];
    if (!step || step.rest || step.note === undefined) continue;
    const notes = pitches(step);
    if (notes.length > 1) return "chord";
    if (notes.length === 1) {
      count++;
      sum += notes[0];
    }
  }
  return count > 1 && sum / count >= 57 ? "lead" : "none";
}
const isFourFourSong = (song: RemixSong) =>
  song.timeSignature[0] === 4 && song.timeSignature[1] === 4 &&
  song.sections.every((section) => {
    const [beats, unit] = section.timeSignature ?? song.timeSignature;
    return beats === 4 && unit === 4;
  });

const sectionPattern = (section: RemixSong["sections"][number], trackId: string): Step[] | undefined => {
  if (!section.trackPatterns || typeof section.trackPatterns !== "object" || !Object.hasOwn(section.trackPatterns, trackId)) return undefined;
  const raw = section.trackPatterns[trackId];
  return Array.isArray(raw) ? raw : undefined;
};

/** One part carries the new tune: the loudest that can, so it is heard and does not fight another. */
function leads(song: RemixSong): (track: RemixTrack) => boolean {
  if (!isFourFourSong(song)) return () => false;
  let bestLead: RemixTrack | undefined;
  let bestChord: RemixTrack | undefined;
  for (const track of song.tracks) {
    if (track.subdivision !== "16n") continue;
    const kind = classifyTrack(track);
    if (kind === "lead" && (!bestLead || track.volume > bestLead.volume)) bestLead = track;
    else if (kind === "chord" && (!bestChord || track.volume > bestChord.volume)) bestChord = track;
  }
  const id = bestLead?.id ?? bestChord?.id;
  return (track) => track.id === id;
}

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const named = (midi: number) => `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;

export const canChangeBeat = (song: RemixSong) => isFourFourSong(song) && song.tracks.some((track) => track.subdivision === "16n" && role(track) !== null);
export const canChangeTune = (song: RemixSong) => song.tracks.some(leads(song));

const hits = (bar: Step[]) => bar.map((step) => step.rest ? "." : "x").join("");
const bars = (steps: Step[]) => Array.from({ length: Math.ceil(steps.length / BAR) }, (_, index) => Array.from({ length: BAR }, (_, i) => steps[(index * BAR + i) % steps.length]));

/** Run one change over the loop and every section, leaving silent bars silent. */
function over(song: RemixSong, change: (track: RemixTrack, bar: Step[], index: number, patternOf: (track: RemixTrack) => Step[]) => Step[], applies: (track: RemixTrack) => boolean): Remix {
  if (!isFourFourSong(song)) return { base: {}, sections: {} };
  let totalBarBudget = MAX_REMIX_TOTAL_BARS;
  const pass = (patternOf: (track: RemixTrack) => Step[], only: (track: RemixTrack) => boolean) => {
    let barBudget = MAX_REMIX_BARS_PER_PASS;
    return Object.fromEntries(song.tracks.filter((track) => track.subdivision === "16n" && applies(track) && only(track)).map((track) => {
      const steps = patternOf(track);
      return [track.id, bars(steps).flatMap((bar, index) => {
        if (!bar.some((step) => !step.rest) || barBudget <= 0 || totalBarBudget <= 0) return bar;
        barBudget--;
        totalBarBudget--;
        return change(track, bar, index, patternOf);
      })];
    }));
  };
  return {
    base: pass((track) => track.notes, (track) => track.notes.length > 0),
    sections: Object.fromEntries(song.sections.slice(0, MAX_REMIX_SECTIONS).map((section) => [section.id, pass((track) => sectionPattern(section, track.id) ?? track.notes, (track) => Boolean(sectionPattern(section, track.id)?.length))])),
  };
}

export function changeBeat(song: RemixSong, choice: number): Remix {
  const beats = beatsFor(song);
  const beat = beats[((choice % beats.length) + beats.length) % beats.length];
  // Bars that are not the usual beat are fills and build-ups. They are what makes a song lift, so they stay.
  const usual = new Map(song.tracks.map((track) => [track.id, new Set(bars(track.notes).map(hits))]));
  return over(song, (track, bar, index) => {
    if (!usual.get(track.id)!.has(hits(bar))) return bar;
    const level = Math.max(0.3, middle(bar.filter((step) => !step.rest).map((step) => step.velocity ?? 0.8)));
    const swing = middle(bar.filter((step, i) => i % 2 && !step.rest).map((step) => step.nudge ?? 0)) || 0;
    const part = role(track)!;
    // A fast kick is a machine on purpose. Everything else is played by hand.
    const machine = part === "low" && song.bpm >= 110;
    return [...beat[part]].map((mark, i): Step => {
      if (mark === ".") return { rest: true };
      const at = index * BAR + i;
      const accent = (mark === "o" ? 0.5 : i % 8 ? 1 : 1.1) * (part === "tick" && i % 4 === 2 ? 0.8 : 1);
      const strength = level * accent * (machine ? 1 : 1 + wander(track.id, at) * 0.16);
      const nudge = Math.round((i % 2 && swing ? swing : part === "back" ? 5 : 0) + (machine ? 0 : wander(track.id, at + 101) * 7));
      return { hit: true, velocity: Math.round(Math.max(0.08, Math.min(1, strength)) * 100) / 100, ...(nudge ? { nudge } : {}) };
    });
  }, (track) => role(track) !== null);
}

/** `random` returns 0 to 1, so a test can repeat a choice. */
export function changeTune(song: RemixSong, random: () => number): Remix {
  if (!isFourFourSong(song)) return { base: {}, sections: {} };
  const pick = <T,>(items: T[]): T => items[Math.min(items.length - 1, Math.floor(random() * items.length))];
  const plans = new Map(song.tracks.map((track) => [track.id, { rhythm: pick(TUNES), answer: pick(TUNES), stab: pick(STABS), shape: pick(SHAPES) }]));
  const lead = leads(song);
  const melodicTracks = song.tracks.filter((other) => !other.isDrum && other.subdivision === "16n");
  const trackById = new Map(song.tracks.map((item) => [item.id, item]));
  const trackMetaCache = new Map(song.tracks.map((item) => {
    const notes = item.notes;
    const limit = Math.min(notes.length, MAX_REMIX_BARS_PER_PASS * BAR);
    let sum = 0;
    let count = 0;
    let mask = 0;
    for (let i = 0; i < limit; i++) {
      for (const midi of pitches(notes[i])) {
        sum += midi;
        count++;
        mask |= 1 << (((midi % 12) + 12) % 12);
      }
    }
    return [item.id, { count, centre: count ? sum / count : 0, mask }] as const;
  }));
  // Lazily cache 12-bit pitch-class masks per Step[] reference so regex pitch parsing runs at most once per visited step.
  const MASK_COMPUTED = 0x1000;
  const MAX_MASK_ARRAY_STEPS = 65_536;
  const stepMasksCache = new Map<Step[], Uint16Array>();
  const toneMaskAt = (steps: Step[], idx: number): number => {
    if (steps.length <= MAX_MASK_ARRAY_STEPS) {
      let masks = stepMasksCache.get(steps);
      if (!masks) {
        masks = new Uint16Array(steps.length);
        stepMasksCache.set(steps, masks);
      }
      let entry = masks[idx];
      if (!entry) {
        entry = MASK_COMPUTED | stepToneMask(steps[idx]);
        masks[idx] = entry;
      }
      return entry & 0xfff;
    }
    return stepToneMask(steps[idx]);
  };
  // A tune saved for later in the song comes in from the start, so the press is heard at once.
  const early: RemixSong = { ...song, sections: song.sections.slice(0, MAX_REMIX_SECTIONS).map((section) => ({ ...section, trackPatterns: Object.fromEntries(Object.entries(section.trackPatterns).map(([id, steps]) => {
    const track = trackById.get(id);
    return [id, track && lead(track) && Array.isArray(steps) && steps.every((step) => step.rest) ? track.notes : steps];
  })) })) };
  return over(early, (track, bar, index, patternOf) => {
    // Only notes already sounding in this bar, moved next to where the tune sits.
    const meta = trackMetaCache.get(track.id);
    if (!meta || !meta.count) return bar;
    const centre = meta.centre;
    let toneMask = 0;
    for (const other of melodicTracks) {
      const steps = patternOf(other);
      const len = steps.length;
      if (!len) continue;
      const start = (index * BAR) % len;
      for (let i = 0; i < BAR; i++) {
        toneMask |= toneMaskAt(steps, (start + i) % len);
        if (toneMask === 0xfff) break;
      }
      if (toneMask === 0xfff) break;
    }
    if (!toneMask) toneMask = meta.mask;
    const near: number[] = [];
    for (let tone = 0; tone < 12; tone++) {
      if ((toneMask & (1 << tone)) !== 0) {
        near.push(Math.max(0, Math.min(127, Math.round((centre - tone) / 12) * 12 + tone)));
      }
    }
    near.sort((a, b) => a - b);
    if (!near.length) return bar;
    const played = bar.find((step) => !step.rest)!;
    const { rhythm, answer, stab, shape } = plans.get(track.id)!;
    let count = 0;
    // A chord stays the chord it was; only when it is struck changes.
    let chord = played;
    if (pitches(played).length > 1) return [...stab].map((mark, i): Step => {
      if (!bar[i].rest) chord = bar[i];
      const { nudge: _nudge, prob: _prob, cond: _cond, ratchet: _ratchet, ...step } = chord;
      return mark === "." ? { rest: true } : step;
    });
    return [...(index % 2 ? answer : rhythm)].map((mark, i): Step => mark === "." ? { rest: true } : {
      note: named(near[Math.min(near.length - 1, shape[count++ % shape.length] + (index % 4 === 3 ? 1 : 0))]),
      duration: played.duration ?? "8n", velocity: Math.round(Math.min(1, (played.velocity ?? 0.7) * (i ? 0.92 : 1) * (1 + wander(track.id, index * BAR + i) * 0.15)) * 100) / 100, nudge: Math.round(wander(track.id, index * BAR + i + 101) * 8),
    });
  }, lead);
}

/** Whether someone would hear a different rhythm or different notes. */
export function differs(song: RemixSong, remix: Remix): boolean {
  const maxSteps = MAX_REMIX_BARS_PER_PASS * BAR;
  const shape = (steps: Step[], length: number) => {
    const limit = Math.min(length, maxSteps);
    const out: string[] = [];
    for (let i = 0; i < limit; i++) {
      const step = steps[i % steps.length];
      out.push(step.rest ? "" : `${pitches(step)}!`);
    }
    return out.join();
  };
  return song.tracks.some((track) => {
    const next = remix.base[track.id];
    return next && track.notes.length > 0 && shape(next, next.length) !== shape(track.notes, next.length);
  });
}

/** Keep choosing until the result is not what is already playing. */
export function until(song: RemixSong, make: () => Remix): Remix {
  let remix = make();
  for (let tries = 0; tries < 12 && !differs(song, remix); tries++) remix = make();
  return remix;
}
