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

const pitches = (step: Step): number[] => step.rest || step.note === undefined ? [] : (Array.isArray(step.note) ? step.note : [step.note]).map(pitch).filter((value): value is number => value !== null);
const middle = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
/** Parts that carry a tune: one note at a time, above the bass. */
function sings(track: RemixTrack): boolean {
  if (track.isDrum) return false;
  const played = track.notes.map(pitches).filter((notes) => notes.length);
  return played.length > 1 && played.every((notes) => notes.length === 1) && middle(played.flat()) >= 57;
}
/** Parts that play whole chords. They get the new rhythm when nothing in the song carries a tune. */
const strums = (track: RemixTrack) => !track.isDrum && track.notes.some((step) => pitches(step).length > 1);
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
  const loudest = (can: (track: RemixTrack) => boolean) => song.tracks.filter((track) => track.subdivision === "16n" && can(track)).sort((a, b) => b.volume - a.volume)[0]?.id;
  const id = loudest(sings) ?? loudest(strums);
  return (track) => track.id === id;
}

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const named = (midi: number) => `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;

export const canChangeBeat = (song: RemixSong) => isFourFourSong(song) && song.tracks.some((track) => track.subdivision === "16n" && role(track) !== null);
export const canChangeTune = (song: RemixSong) => song.tracks.some(leads(song));

const hits = (bar: Step[]) => bar.map((step) => step.rest ? "." : "x").join("");
const bars = (steps: Step[]) => Array.from({ length: Math.ceil(steps.length / BAR) }, (_, index) => Array.from({ length: BAR }, (_, i) => steps[(index * BAR + i) % steps.length]));
const MAX_REMIX_BARS_PER_PASS = 512;
const MAX_REMIX_SECTIONS = 128;

/** Run one change over the loop and every section, leaving silent bars silent. */
function over(song: RemixSong, change: (track: RemixTrack, bar: Step[], index: number, patternOf: (track: RemixTrack) => Step[]) => Step[], applies: (track: RemixTrack) => boolean): Remix {
  if (!isFourFourSong(song)) return { base: {}, sections: {} };
  const pass = (patternOf: (track: RemixTrack) => Step[], only: (track: RemixTrack) => boolean) => {
    let barBudget = MAX_REMIX_BARS_PER_PASS;
    return Object.fromEntries(song.tracks.filter((track) => track.subdivision === "16n" && applies(track) && only(track)).map((track) => {
      const steps = patternOf(track);
      return [track.id, bars(steps).flatMap((bar, index) => {
        if (!bar.some((step) => !step.rest) || barBudget <= 0) return bar;
        barBudget--;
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
  const trackPitchCache = new Map(song.tracks.map((item) => [item.id, item.notes.flatMap(pitches)]));
  // A tune saved for later in the song comes in from the start, so the press is heard at once.
  const early: RemixSong = { ...song, sections: song.sections.map((section) => ({ ...section, trackPatterns: Object.fromEntries(Object.entries(section.trackPatterns).map(([id, steps]) => {
    const track = trackById.get(id);
    return [id, track && lead(track) && Array.isArray(steps) && steps.every((step) => step.rest) ? track.notes : steps];
  })) })) };
  return over(early, (track, bar, index, patternOf) => {
    // Only notes already sounding in this bar, moved next to where the tune sits.
    const ownPitches = trackPitchCache.get(track.id) ?? [];
    if (!ownPitches.length) return bar;
    const centre = middle(ownPitches);
    const tones = new Set<number>();
    for (const other of melodicTracks) {
      const steps = patternOf(other);
      if (!steps.length) continue;
      for (let i = 0; i < BAR; i++) {
        for (const midi of pitches(steps[(index * BAR + i) % steps.length])) tones.add(midi % 12);
      }
    }
    if (!tones.size) {
      for (const midi of ownPitches) tones.add(midi % 12);
    }
    const near = [...tones].map((tone) => Math.max(0, Math.min(127, Math.round((centre - tone) / 12) * 12 + tone))).sort((a, b) => a - b);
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
  const shape = (steps: Step[]) => steps.map((step) => step.rest ? "" : `${pitches(step)}!`).join();
  return song.tracks.some((track) => {
    const next = remix.base[track.id];
    return next && shape(next) !== shape(Array.from(next, (_, i) => track.notes[i % track.notes.length]));
  });
}

/** Keep choosing until the result is not what is already playing. */
export function until(song: RemixSong, make: () => Remix): Remix {
  let remix = make();
  for (let tries = 0; tries < 12 && !differs(song, remix); tries++) remix = make();
  return remix;
}
