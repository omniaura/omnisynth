import { layout, lapBeats, parseAudioTracks, tempoOf, type SongShape } from "./audio-track.ts";

/** Standard MIDI File export: one track per part, with the song's tempo, meter and section names. */

const PPQ = 480;
const STEP_BEATS: Record<string, number> = { "4n": 1, "8n": 0.5, "16n": 0.25, "32n": 0.125 };
const NOTES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const MAX_BEATS = 4096;
const MAX_NOTES = 200_000;
const MAX_TRACKS = 128;
const MAX_SECTIONS = 256;
const MAX_ARRANGEMENT = 1024;
const MAX_CHORD_NOTES = 32;
const MAX_EXAMINED_STEPS = 400_000;
const MAX_PATTERN_STEPS = 32_768;
const MAX_TOTAL_SCAN_STEPS = 1_000_000;
const MAX_CONDUCTOR_EVENTS = 50_000;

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

const safeString = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const stepBeatsOf = (subdivision: unknown): number =>
  typeof subdivision === "string" && Object.hasOwn(STEP_BEATS, subdivision) ? STEP_BEATS[subdivision] : 0.25;
const clampBpm = (value: unknown, fallback = 120): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(20, Math.min(300, value)) : fallback;
function safeMeter(value: unknown, fallback: [number, number] = [4, 4]): [number, number] {
  if (!Array.isArray(value) || value.length < 2) return fallback;
  const beats = Number(value[0]);
  const rawUnit = Number(value[1]);
  if (!Number.isFinite(beats) || beats <= 0 || !Number.isFinite(rawUnit) || rawUnit <= 0) return fallback;
  const clampedBeats = Math.max(1, Math.min(32, Math.round(beats)));
  const clampedUnit = Math.max(1, Math.min(32, Math.round(rawUnit)));
  const unit = 2 ** Math.max(0, Math.min(5, Math.round(Math.log2(clampedUnit))));
  return [clampedBeats, unit];
}
function safeNotes(raw: unknown, scanBudget?: { remaining: number }): MidiStep[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length > MAX_PATTERN_STEPS) {
    throw new Error("This song is too complex to export as MIDI");
  }
  if (scanBudget) {
    scanBudget.remaining -= raw.length;
    if (scanBudget.remaining < 0) {
      throw new Error("This song is too complex to export as MIDI");
    }
  }
  return raw.filter((step): step is MidiStep => Boolean(step && typeof step === "object" && !Array.isArray(step)));
}
function sanitizeSectionPatterns(
  patterns: unknown,
  allowedTrackIds: Set<string>,
  scanBudget: { remaining: number },
): Map<string, MidiStep[]> | undefined {
  if (!patterns || typeof patterns !== "object" || Array.isArray(patterns)) {
    return undefined;
  }
  const map = new Map<string, MidiStep[]>();
  for (const trackId of allowedTrackIds) {
    if (!trackId || !Object.hasOwn(patterns, trackId)) continue;
    const raw = (patterns as Record<string, unknown>)[trackId];
    if (Array.isArray(raw)) {
      map.set(trackId, safeNotes(raw, scanBudget));
    }
  }
  return map;
}

export function pitch(name: string): number | null {
  if (typeof name !== "string") return null;
  const match = /^([A-G])(##|bb|#|b)?(-?\d{1,2})$/.exec(name);
  if (!match) return null;
  const shift = { "##": 2, bb: -2, "#": 1, b: -1 }[match[2]] ?? 0;
  const value = (Number(match[3]) + 1) * 12 + NOTES[match[1]] + shift;
  return value >= 0 && value <= 127 ? value : null;
}

/** General MIDI drum for a part, judged by its sound and then its name. */
export function drumNote(instrument: string, name: string): number {
  const table: Array<[RegExp, number]> = [[/kick|bass ?drum|stomp/, 36], [/snare/, 38], [/clap|snap/, 39], [/rim|stick/, 37], [/open|splash/, 46], [/hat|shaker/, 42], [/ride/, 51], [/crash|cymbal/, 49], [/\btom/, 45]];
  for (const text of [safeString(instrument).toLowerCase(), safeString(name).toLowerCase()]) for (const [words, note] of table) if (words.test(text)) return note;
  return 37;
}

/** Tone.js note lengths in beats: "8n", dotted "8n.", triplet "8t", bars "2m", or seconds. */
export function durationBeats(value: string | undefined, fallback: number, bar: number, bpm: number): number {
  if (typeof value !== "string") return fallback;
  const match = /^(\d+(?:\.\d+)?)(n\.|n|t|m)?$/.exec(value);
  if (!match) return fallback;
  const size = Number(match[1]);
  if (!Number.isFinite(size) || !(size > 0)) return fallback;
  let beats: number;
  if (match[2] === "m") beats = size * bar;
  else if (!match[2]) beats = (size * bpm) / 60;
  else beats = (4 / size) * (match[2] === "n." ? 1.5 : match[2] === "t" ? 2 / 3 : 1);
  return Number.isFinite(beats) && beats > 0 ? Math.min(MAX_BEATS, beats) : fallback;
}

const fires = (step: MidiStep, pass: number): boolean => {
  if (step.rest || (typeof step.prob === "number" && Number.isFinite(step.prob) && step.prob < 0.5)) return false;
  const match = typeof step.cond === "string" ? /^(!)?(\d+):(\d+)$/.exec(step.cond) : null;
  if (!match) return true;
  const period = Number(match[3]);
  if (!Number.isFinite(period) || period <= 0) return false;
  const on = (pass - 1) % period === Number(match[2]) - 1;
  return match[1] ? !on : on;
};

function variable(value: number): number[] {
  const n = Number.isFinite(value) && value > 0 ? Math.floor(value) >>> 0 : 0;
  const bytes = [n & 0x7f];
  for (let rest = n >>> 7; rest; rest >>>= 7) bytes.unshift((rest & 0x7f) | 0x80);
  return bytes;
}
const text = (kind: number, value: string) => { const bytes = [...new TextEncoder().encode(safeString(value).slice(0, 120))]; return [0xff, kind, ...variable(bytes.length), ...bytes]; };

interface Event { at: number; order: number; bytes: number[] }
function chunk(events: Event[], end: number): number[] {
  const body: number[] = [];
  let last = 0;
  for (const event of events.sort((a, b) => a.at - b.at || a.order - b.order)) {
    const at = Number.isFinite(event.at) && event.at > 0 ? Math.floor(event.at) : 0;
    const delta = Math.max(0, at - last);
    for (const byte of variable(delta)) body.push(byte);
    for (const byte of event.bytes) body.push(byte);
    last = Math.max(last, at);
  }
  body.push(...variable(Math.max(0, end - last)), 0xff, 0x2f, 0);
  const size = body.length;
  return [0x4d, 0x54, 0x72, 0x6b, size >>> 24, (size >>> 16) & 255, (size >>> 8) & 255, size & 255].concat(body);
}

/** Song length in beats, long enough for every recorded take. */
export function songBeats(song: MidiSong): number {
  const shape = songShape(song);
  const beats = lapBeats(layout(shape).length, parseAudioTracks(song.audioTracks), tempoOf(shape, clampBpm(song.bpm, 120)));
  if (beats > MAX_BEATS) throw new Error("This song is too long to export");
  return beats;
}

export function songShape(song: MidiSong): SongShape {
  const tracks = Array.isArray(song.tracks) ? song.tracks.slice(0, MAX_TRACKS) : [];
  const sections = Array.isArray(song.sections) ? song.sections.slice(0, MAX_SECTIONS) : [];
  const arrangement = Array.isArray(song.arrangement) ? song.arrangement.slice(0, MAX_ARRANGEMENT) : [];
  return {
    timeSignature: safeMeter(song.timeSignature),
    arrangement,
    sections: sections.map((section) => ({
      id: safeString(section?.id),
      name: safeString(section?.name),
      bars: typeof section?.bars === "number" ? section.bars : 0,
      ...(section?.timeSignature !== undefined ? { timeSignature: safeMeter(section.timeSignature, safeMeter(song.timeSignature)) } : {}),
      ...(section?.bpm !== undefined ? { bpm: clampBpm(section.bpm, clampBpm(song.bpm, 120)) } : {}),
    })),
    loopBeats: Math.max(
      0,
      ...tracks.map((track) => {
        const raw = track?.pattern?.notes;
        const len = Array.isArray(raw) ? Math.min(raw.length, MAX_PATTERN_STEPS) : 0;
        let valid = 0;
        if (Array.isArray(raw)) {
          for (let i = 0; i < len; i++) {
            const step = raw[i];
            if (step && typeof step === "object" && !Array.isArray(step)) valid++;
          }
        }
        return valid * stepBeatsOf(track?.pattern?.subdivision);
      }),
    ),
  };
}

export function songToMidi(song: MidiSong): Uint8Array {
  const tracks = Array.isArray(song.tracks) ? song.tracks : [];
  const rawSections = Array.isArray(song.sections) ? song.sections : [];
  const arrangement = Array.isArray(song.arrangement) ? song.arrangement : [];
  if (tracks.length > MAX_TRACKS) throw new Error(`This song has too many tracks to export (maximum ${MAX_TRACKS})`);
  if (rawSections.length > MAX_SECTIONS) throw new Error(`This song has too many sections to export (maximum ${MAX_SECTIONS})`);
  if (arrangement.length > MAX_ARRANGEMENT) throw new Error(`This song's arrangement is too long to export (maximum ${MAX_ARRANGEMENT})`);

  const baseBpm = clampBpm(song.bpm, 120);
  const baseMeter = safeMeter(song.timeSignature, [4, 4]);
  const scanBudget = { remaining: MAX_TOTAL_SCAN_STEPS };
  const trackIds = new Set(tracks.map((track) => safeString(track?.id)).filter(Boolean));
  const baseNotesList = tracks.map((track) => safeNotes(track?.pattern?.notes, scanBudget));
  const sectionPatternsBySection = new Map<unknown, Map<string, MidiStep[]> | undefined>();
  for (const section of rawSections) {
    if (section && !sectionPatternsBySection.has(section)) {
      sectionPatternsBySection.set(section, sanitizeSectionPatterns(section.trackPatterns, trackIds, scanBudget));
    }
  }
  const shape = songShape(song);
  const { sections, length } = layout(shape);
  const total = songBeats(song);
  const spans = sections.length
    ? sections.map((placed) => {
        const section = rawSections.find((item) => item?.id === placed.id);
        return {
          ...placed,
          name: safeString(placed.name),
          meter: safeMeter(section?.timeSignature, baseMeter),
          bpm: clampBpm(section?.bpm, baseBpm),
          patterns: section ? sectionPatternsBySection.get(section) : undefined,
        };
      })
    : [{ start: 0, beats: length, name: "", meter: baseMeter, bpm: baseBpm, patterns: undefined as Map<string, MidiStep[]> | undefined }];
  const tick = (beat: number) => (Number.isFinite(beat) ? Math.max(0, Math.round(beat * PPQ)) : 0);
  const end = tick(total);

  const conductor: Event[] = [{ at: 0, order: 0, bytes: text(3, safeString(song.name, "OmniSynth")) }];
  const safeLength = Number.isFinite(length) && length > 0 ? length : 4;
  let shown = "";
  let conductorSteps = MAX_CONDUCTOR_EVENTS;
  for (let lap = 0; lap < total - 1e-6; lap += safeLength) {
    for (const span of spans) {
      if (conductorSteps-- <= 0) throw new Error("This song is too complex to export as MIDI");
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
  let examined = MAX_EXAMINED_STEPS;
  let nextChannel = 0;
  const parts = tracks.map((track, trackIndex) => {
    const trackId = safeString(track?.id);
    const trackName = safeString(track?.name, "Track");
    const trackInstrument = safeString(track?.instrument);
    const baseNotes = baseNotesList[trackIndex];
    const steps = (notes: MidiStep[]) => notes.some((step) => !step.rest && step.note !== undefined);
    const drum =
      !steps(baseNotes) &&
      !rawSections.some((section) => {
        const sectionNotes = sectionPatternsBySection.get(section)?.get(trackId);
        return sectionNotes ? steps(sectionNotes) : false;
      });
    // Channel 10 is for drums; pitched parts share the other fifteen.
    const channel = drum ? 9 : [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15][nextChannel++ % 15];
    const events: Event[] = [{ at: 0, order: 0, bytes: text(3, trackName) }];
    const size = stepBeatsOf(track?.pattern?.subdivision);
    for (let lap = 0; lap < total - 1e-6; lap += safeLength) {
      for (const span of spans) {
        if (examined-- <= 0) throw new Error("This song is too complex to export as MIDI");
        const notes = span.patterns?.get(trackId) ?? baseNotes;
        if (!notes.length) continue;
        const bar = (span.meter[0] * 4) / span.meter[1];
        for (let i = 0; i * size < span.beats - 1e-6; i++) {
          if (i > 0 && examined-- <= 0) throw new Error("This song is too complex to export as MIDI");
          const step = notes[i % notes.length];
          if (!step || !fires(step, Math.floor(i / notes.length) + 1)) continue;
          const nudgeMs = typeof step.nudge === "number" && Number.isFinite(step.nudge) ? Math.max(-500, Math.min(500, step.nudge)) : 0;
          const start = lap + span.start + i * size + (nudgeMs / 1000) * (span.bpm / 60);
          const times = typeof step.ratchet === "number" && Number.isFinite(step.ratchet) ? Math.max(1, Math.min(4, Math.round(step.ratchet))) : 1;
          let pitches: number[];
          if (drum) {
            pitches = [drumNote(trackInstrument, trackName)];
          } else {
            const rawList = Array.isArray(step.note) ? step.note.slice(0, MAX_CHORD_NOTES) : [step.note ?? "C3"];
            examined -= Math.max(0, rawList.length - 1);
            if (examined < 0) throw new Error("This song is too complex to export as MIDI");
            pitches = rawList.map((n) => pitch(n as string)).filter((value): value is number => value !== null);
          }
          const lasts = times > 1 ? (size / times) * 0.9 : drum ? size : durationBeats(step.duration, size, bar, span.bpm);
          const rawVel = typeof step.velocity === "number" && Number.isFinite(step.velocity) ? step.velocity : 0.8;
          const velocity = Math.max(1, Math.min(127, Math.round(rawVel * 127)));
          for (let n = 0; n < times; n++) for (const note of pitches) {
            const raw = start + (n * size) / times;
            if (!Number.isFinite(raw) || raw >= total) continue;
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
