import { beatsPerBar, layout, type SongShape } from "./audio-track.ts";

/** Where things are in a song, counted in bars from 0. Shared by the engine, the ruler and the tools. */

export interface Loop { start: number; /** The first bar after the loop. */ end: number; on: boolean }

export interface Place {
  /** Bar from the start of the song. Keeps counting when a recording outlasts the arrangement. */
  bar: number;
  /** Quarter-note beats into that bar. */
  offset: number;
  /** Times the arrangement has already been played through to get here. */
  lap: number;
  /** Position in the arrangement, and the bar inside that section. Without sections, `sectionBar` is `bar`. */
  index: number;
  sectionBar: number;
}

const NEAR = 1e-6;

/** Bars in one pass of the arrangement, or of the looping pattern. */
export function barsIn(shape: SongShape): number {
  const { sections, length } = layout(shape);
  return sections.length ? sections.reduce((total, section) => total + section.bars, 0) : Math.max(1, Math.round(length / beatsPerBar(shape.timeSignature)));
}

export function placeAt(shape: SongShape, beat: number): Place {
  const { sections, length } = layout(shape);
  const at = Number.isFinite(beat) ? Math.max(0, beat) : 0;
  const lap = Math.floor((at + NEAR) / length);
  const inside = Math.max(0, at - lap * length);
  let before = lap * barsIn(shape);
  if (!sections.length) {
    const size = beatsPerBar(shape.timeSignature);
    const bar = Math.floor((inside + NEAR) / size);
    return { bar: before + bar, offset: Math.max(0, inside - bar * size), lap, index: 0, sectionBar: before + bar };
  }
  let found = sections[0];
  for (const section of sections) {
    if (section.start > inside + NEAR) break;
    if (section !== sections[0]) before += found.bars;
    found = section;
  }
  const size = found.beats / found.bars;
  const bar = Math.min(found.bars - 1, Math.floor((inside - found.start + NEAR) / size));
  return { bar: before + bar, offset: Math.max(0, inside - found.start - bar * size), lap, index: found.index, sectionBar: bar };
}

/** The beat a bar starts on. */
export function barStart(shape: SongShape, bar: number): number {
  const { sections, length } = layout(shape);
  const total = barsIn(shape);
  const lap = Math.floor(bar / total);
  let left = bar - lap * total;
  if (!sections.length) return lap * length + left * beatsPerBar(shape.timeSignature);
  for (const section of sections) {
    if (left < section.bars) return lap * length + section.start + (left * section.beats) / section.bars;
    left -= section.bars;
  }
  return (lap + 1) * length;
}

/** A loop that fits a song of `total` bars, or null when nothing of it is left. */
export function fitLoop(loop: Loop | null, total: number): Loop | null {
  if (!loop || loop.start >= total) return null;
  return { ...loop, end: Math.min(loop.end, total) };
}

/** Musicians count from 1: bar 3, beat 2 is "3.2". */
export const formatPlace = (place: Place): string => `${place.bar + 1}.${Math.floor(place.offset + NEAR) + 1}`;

export function formatClock(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds + NEAR)) : 0;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** Works out a tempo from taps. A pause of two seconds starts over. */
export function tapTempo(): (now: number) => number | null {
  let taps: number[] = [];
  return (now) => {
    if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
    taps = [...taps, now].slice(-9);
    // Two taps are too few to tell a tempo from a double click.
    if (taps.length < 3) return null;
    const bpm = (60_000 * (taps.length - 1)) / (now - taps[0]);
    return Number.isFinite(bpm) ? Math.max(40, Math.min(300, Math.round(bpm))) : null;
  };
}
