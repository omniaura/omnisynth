import { drumNote, pitch } from "../../shared/midi";
import type { Step } from "../engine/patterns";

/**
 * One-tap changes nobody can get wrong. They keep the song's chords, its quiet
 * bars and how hard it is played, and only change what happens inside them.
 */

export interface RemixTrack { id: string; name: string; instrument: string; isDrum: boolean; subdivision: string; notes: Step[] }
export interface RemixSong { timeSignature: [number, number]; tracks: RemixTrack[]; sections: Array<{ id: string; timeSignature?: [number, number]; trackPatterns: Record<string, Step[]> }> }
/** New steps for the loop itself and for every section, by part. */
export interface Remix { base: Record<string, Step[]>; sections: Record<string, Record<string, Step[]>> }

const BAR = 16;
type Role = "low" | "back" | "tick";
/** x is a hit, o a soft one. Every rhythm works at any speed. */
const BEATS: Array<Record<Role, string>> = [
  { low: "x...x...x...x...", back: "....x.......x...", tick: "..x...x...x...x." },
  { low: "x......x.x......", back: "....x.......x..o", tick: "x.o.x.o.x.o.x.o." },
  { low: "x.....x......x..", back: "........x.......", tick: "xoooxoooxoooxooo" },
  { low: "x...x...x...x...", back: "...x..x....x..x.", tick: "x.x.x.x.x.x.x.x." },
  { low: "x.x.......x..x..", back: "....x..o.o..x...", tick: "x.x.xox.x.x.xox." },
  { low: "x..x..x...x..x..", back: "....x.......x...", tick: "x.xox.xox.xox.xo" },
];
const TUNES = ["x...x...x.x.x...", "x..x..x...x.....", "..x.x...x...x.x.", "x.x...x.....x...", "x.....x.x...x..."];
const SHAPES = [[0, 1, 2, 1], [2, 1, 0, 1], [0, 2, 1, 2], [0, 0, 2, 1], [1, 2, 0, 2], [2, 2, 1, 0]];

export const beatCount = BEATS.length;

function role(track: RemixTrack): Role | null {
  if (!track.isDrum) return null;
  const drum = drumNote(track.instrument, track.name);
  return drum === 36 ? "low" : [37, 38, 39].includes(drum) ? "back" : drum === 42 ? "tick" : null;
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
const leads = (song: RemixSong) => song.tracks.some((track) => sings(track) && regular(song, track)) ? sings : strums;
const regular = (song: RemixSong, track: RemixTrack) => track.subdivision === "16n" && [song.timeSignature, ...song.sections.map((section) => section.timeSignature ?? song.timeSignature)].every(([beats, unit]) => beats === 4 && unit === 4);

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const named = (midi: number) => `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;

export const canChangeBeat = (song: RemixSong) => song.tracks.some((track) => role(track) && regular(song, track));
export const canChangeTune = (song: RemixSong) => song.tracks.some((track) => leads(song)(track) && regular(song, track));

/** Run one change over the loop and every section, leaving silent bars silent. */
function over(song: RemixSong, change: (track: RemixTrack, bar: Step[], index: number, patternOf: (track: RemixTrack) => Step[]) => Step[], applies: (track: RemixTrack) => boolean): Remix {
  const pass = (patternOf: (track: RemixTrack) => Step[], only: (track: RemixTrack) => boolean) => Object.fromEntries(song.tracks.filter((track) => applies(track) && regular(song, track) && only(track)).map((track) => {
    const steps = patternOf(track);
    return [track.id, Array.from({ length: Math.ceil(steps.length / BAR) }, (_, index) => {
      const bar = Array.from({ length: BAR }, (_, i) => steps[(index * BAR + i) % steps.length]);
      return bar.some((step) => !step.rest) ? change(track, bar, index, patternOf) : bar;
    }).flat()];
  }));
  return {
    base: pass((track) => track.notes, (track) => track.notes.length > 0),
    sections: Object.fromEntries(song.sections.map((section) => [section.id, pass((track) => section.trackPatterns[track.id] ?? track.notes, (track) => Boolean(section.trackPatterns[track.id]?.length))])),
  };
}

export function changeBeat(song: RemixSong, choice: number): Remix {
  const beat = BEATS[((choice % BEATS.length) + BEATS.length) % BEATS.length];
  return over(song, (track, bar) => {
    const hits = bar.filter((step) => !step.rest);
    const level = Math.max(0.3, middle(hits.map((step) => step.velocity ?? 0.8)));
    const swing = middle(bar.filter((step, i) => i % 2 && !step.rest).map((step) => step.nudge ?? 0)) || 0;
    return [...beat[role(track)!]].map((mark, i): Step => mark === "." ? { rest: true }
      : { hit: true, velocity: Math.round(Math.min(1, level * (mark === "o" ? 0.5 : i % 8 ? 1 : 1.1)) * 100) / 100, ...(i % 2 && swing ? { nudge: Math.round(swing) } : {}) });
  }, (track) => role(track) !== null);
}

/** `random` returns 0 to 1, so a test can repeat a choice. */
export function changeTune(song: RemixSong, random: () => number): Remix {
  const pick = <T,>(items: T[]): T => items[Math.min(items.length - 1, Math.floor(random() * items.length))];
  const plans = new Map(song.tracks.map((track) => [track.id, { rhythm: pick(TUNES), answer: pick(TUNES), shape: pick(SHAPES) }]));
  return over(song, (track, bar, index, patternOf) => {
    // Only notes already sounding in this bar, moved next to where the tune sits.
    const centre = middle(track.notes.flatMap(pitches));
    const heard = song.tracks.filter((other) => !other.isDrum && regular(song, other)).flatMap((other) => {
      const steps = patternOf(other);
      return steps.length ? Array.from({ length: BAR }, (_, i) => pitches(steps[(index * BAR + i) % steps.length])).flat() : [];
    });
    const near = [...new Set(heard.map((midi) => midi % 12))].map((tone) => Math.round((centre - tone) / 12) * 12 + tone).sort((a, b) => a - b);
    const played = bar.find((step) => !step.rest)!;
    const { rhythm, answer, shape } = plans.get(track.id)!;
    let count = 0;
    // A chord stays the chord it was; only when it is struck changes.
    let chord = played;
    if (pitches(played).length > 1) return [...(index % 2 ? answer : rhythm)].map((mark, i): Step => {
      if (!bar[i].rest) chord = bar[i];
      const { nudge: _nudge, prob: _prob, cond: _cond, ratchet: _ratchet, ...step } = chord;
      return mark === "." ? { rest: true } : step;
    });
    return [...(index % 2 ? answer : rhythm)].map((mark, i): Step => mark === "." ? { rest: true } : {
      note: named(near[Math.min(near.length - 1, shape[count++ % shape.length] + (index % 4 === 3 ? 1 : 0))]),
      duration: played.duration ?? "8n", velocity: Math.round((played.velocity ?? 0.7) * (i ? 0.92 : 1) * 100) / 100,
    });
  }, leads(song));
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
