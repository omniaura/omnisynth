import { layout, lapBeats, parseAudioTracks, tempoOf, type SongShape } from "./audio-track.ts";

/** Standard MIDI File export: one track per part, with the song's tempo, meter and section names. */

const PPQ = 480;
const STEP_BEATS: Record<string, number> = { "4n": 1, "8n": 0.5, "16n": 0.25, "32n": 0.125 };
const NOTES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const MAX_BEATS = 4096;
const MAX_NOTES = 200_000;

export interface MidiStep { note?: string | string[]; hit?: boolean; rest?: boolean; duration?: string; velocity?: number; prob?: number; ratchet?: number; nudge?: number; cond?: string }
export interface MidiSong {
  name?: string;
  bpm: number;
  timeSignature: [number, number];
  arrangement: string[];
  sections: Array<{ id: string; name: string; bars: number; timeSignature?: [number, number]; bpm?: number; trackPatterns: Record<string, MidiStep[]> }>;
  tracks: Array<{ id: string; name: string; instrument: string; muted?: boolean; pattern: { subdivision: string; notes: MidiStep[] } }>;
  audioTracks?: unknown;
}

export function pitch(name: string): number | null {
  const match = /^([A-G])(##|bb|#|b)?(-?\d{1,2})$/.exec(name);
  if (!match) return null;
  const shift = { "##": 2, bb: -2, "#": 1, b: -1 }[match[2]] ?? 0;
  const value = (Number(match[3]) + 1) * 12 + NOTES[match[1]] + shift;
  return value >= 0 && value <= 127 ? value : null;
}

/** General MIDI drum for a part, judged by its sound and then its name. */
export function drumNote(instrument: string, name: string): number {
  const table: Array<[RegExp, number]> = [[/kick|bass ?drum|stomp/, 36], [/snare/, 38], [/clap|snap/, 39], [/rim|stick/, 37], [/open|splash/, 46], [/hat|shaker/, 42], [/ride/, 51], [/crash|cymbal/, 49], [/\btom/, 45]];
  for (const text of [instrument.toLowerCase(), name.toLowerCase()]) for (const [words, note] of table) if (words.test(text)) return note;
  return 37;
}

/** Tone.js note lengths in beats: "8n", dotted "8n.", triplet "8t", bars "2m", or seconds. */
export function durationBeats(value: string | undefined, fallback: number, bar: number, bpm: number): number {
  const match = /^(\d+(?:\.\d+)?)(n\.|n|t|m)?$/.exec(value ?? "");
  if (!match) return fallback;
  const size = Number(match[1]);
  if (!(size > 0)) return fallback;
  if (match[2] === "m") return size * bar;
  if (!match[2]) return (size * bpm) / 60;
  return (4 / size) * (match[2] === "n." ? 1.5 : match[2] === "t" ? 2 / 3 : 1);
}

const fires = (step: MidiStep, pass: number): boolean => {
  if (step.rest || (step.prob !== undefined && step.prob < 0.5)) return false;
  const match = /^(!)?(\d+):(\d+)$/.exec(step.cond ?? "");
  if (!match) return true;
  const on = (pass - 1) % Number(match[3]) === Number(match[2]) - 1;
  return match[1] ? !on : on;
};

function variable(value: number): number[] {
  const bytes = [value & 0x7f];
  for (let rest = value >>> 7; rest; rest >>>= 7) bytes.unshift((rest & 0x7f) | 0x80);
  return bytes;
}
const text = (kind: number, value: string) => { const bytes = [...new TextEncoder().encode(value.slice(0, 120))]; return [0xff, kind, ...variable(bytes.length), ...bytes]; };

interface Event { at: number; order: number; bytes: number[] }
function chunk(events: Event[], end: number): number[] {
  const body: number[] = [];
  let last = 0;
  for (const event of events.sort((a, b) => a.at - b.at || a.order - b.order)) {
    for (const byte of variable(event.at - last)) body.push(byte);
    for (const byte of event.bytes) body.push(byte);
    last = event.at;
  }
  body.push(...variable(Math.max(0, end - last)), 0xff, 0x2f, 0);
  const size = body.length;
  return [0x4d, 0x54, 0x72, 0x6b, size >>> 24, (size >>> 16) & 255, (size >>> 8) & 255, size & 255].concat(body);
}

/** Song length in beats, long enough for every recorded take. */
export function songBeats(song: MidiSong): number {
  const shape = songShape(song);
  const beats = lapBeats(layout(shape).length, parseAudioTracks(song.audioTracks), tempoOf(shape, song.bpm));
  if (beats > MAX_BEATS) throw new Error("This song is too long for one MIDI file");
  return beats;
}

export function songShape(song: MidiSong): SongShape {
  return {
    timeSignature: song.timeSignature, arrangement: song.arrangement, sections: song.sections,
    loopBeats: Math.max(0, ...song.tracks.map((track) => track.pattern.notes.length * (STEP_BEATS[track.pattern.subdivision] ?? 0.25))),
  };
}

export function songToMidi(song: MidiSong): Uint8Array {
  const { sections, length } = layout(songShape(song));
  const total = songBeats(song);
  const spans = sections.length
    ? sections.map((placed) => { const section = song.sections.find((item) => item.id === placed.id)!; return { ...placed, meter: section.timeSignature ?? song.timeSignature, bpm: section.bpm ?? song.bpm, patterns: section.trackPatterns }; })
    : [{ start: 0, beats: length, name: "", meter: song.timeSignature, bpm: song.bpm, patterns: {} as Record<string, MidiStep[]> }];
  const tick = (beat: number) => Math.max(0, Math.round(beat * PPQ));
  const end = tick(total);

  const conductor: Event[] = [{ at: 0, order: 0, bytes: text(3, song.name ?? "OmniSynth") }];
  let shown = "";
  for (let lap = 0; lap < total - 1e-6; lap += length) {
    for (const span of spans) {
      const at = tick(lap + span.start);
      const micros = Math.round(60_000_000 / span.bpm);
      const key = `${span.bpm}/${span.meter}`;
      if (key !== shown) {
        conductor.push({ at, order: 1, bytes: [0xff, 0x51, 3, (micros >>> 16) & 255, (micros >>> 8) & 255, micros & 255] });
        conductor.push({ at, order: 2, bytes: [0xff, 0x58, 4, span.meter[0], Math.round(Math.log2(span.meter[1])), 24, 8] });
        shown = key;
      }
      if (span.name) conductor.push({ at, order: 3, bytes: text(6, span.name) });
    }
  }

  let budget = MAX_NOTES;
  let nextChannel = 0;
  const parts = song.tracks.map((track) => {
    const steps = (notes: MidiStep[]) => notes.some((step) => !step.rest && step.note !== undefined);
    const drum = !steps(track.pattern.notes) && !song.sections.some((section) => steps(section.trackPatterns[track.id] ?? []));
    // Channel 10 is for drums; pitched parts share the other fifteen.
    const channel = drum ? 9 : [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15][nextChannel++ % 15];
    const events: Event[] = [{ at: 0, order: 0, bytes: text(3, track.name) }];
    const size = STEP_BEATS[track.pattern.subdivision] ?? 0.25;
    for (let lap = 0; lap < total - 1e-6; lap += length) {
      for (const span of spans) {
        const notes = span.patterns[track.id] ?? track.pattern.notes;
        if (!notes.length) continue;
        const bar = (span.meter[0] * 4) / span.meter[1];
        for (let i = 0; i * size < span.beats - 1e-6; i++) {
          const step = notes[i % notes.length];
          if (!step || !fires(step, Math.floor(i / notes.length) + 1)) continue;
          const start = lap + span.start + i * size + ((step.nudge ?? 0) / 1000) * (span.bpm / 60);
          const times = Math.max(1, Math.min(4, Math.round(step.ratchet ?? 1)));
          const pitches = drum ? [drumNote(track.instrument, track.name)] : (Array.isArray(step.note) ? step.note : [step.note ?? "C3"]).map(pitch).filter((value): value is number => value !== null);
          const lasts = times > 1 ? (size / times) * 0.9 : drum ? size : durationBeats(step.duration, size, bar, span.bpm);
          const velocity = Math.max(1, Math.min(127, Math.round((step.velocity ?? 0.8) * 127)));
          for (let n = 0; n < times; n++) for (const note of pitches) {
            const raw = start + (n * size) / times;
            if (raw >= total) continue;
            if (budget-- <= 0) throw new Error("This song has too many notes for one MIDI file");
            const at = tick(raw);
            events.push({ at, order: 2, bytes: [0x90 | channel, note, velocity] });
            // Notes end before the next one at the same time begins, so repeats are not swallowed.
            events.push({ at: Math.max(at + 1, Math.min(end, tick(start + (n * size) / times + lasts))), order: 1, bytes: [0x80 | channel, note, 0] });
          }
        }
      }
    }
    return chunk(events, end);
  });
  const header = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, ((parts.length + 1) >>> 8) & 255, (parts.length + 1) & 255, PPQ >>> 8, PPQ & 255];
  const all = [header, chunk(conductor, end), ...parts];
  const file = new Uint8Array(all.reduce((size, bytes) => size + bytes.length, 0));
  let offset = 0;
  for (const bytes of all) { file.set(bytes, offset); offset += bytes.length; }
  return file;
}
