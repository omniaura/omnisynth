/**
 * Recorded audio on the song timeline. Positions are quarter-note beats from
 * the start of the song. A clip points at a take (raw samples kept on this
 * computer) and never contains audio itself.
 */

export interface AudioClip {
  id: string;
  take: string;
  /** Where the clip starts in the song, in beats. */
  start: number;
  /** Where to begin inside the take, in seconds. */
  offset: number;
  /** How much of the take to play, in seconds. */
  duration: number;
}

export interface AudioTrack {
  id: string;
  name: string;
  volume: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  clips: AudioClip[];
}

export const MAX_AUDIO_TRACKS = 16;
export const MAX_CLIPS = 200;
export const MAX_TAKE_SECONDS = 15 * 60;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const RESERVED = new Set(["bpm", "master", "constructor", "prototype", "__proto__"]);

export const isAudioId = (value: unknown): value is string => typeof value === "string" && ID.test(value) && !RESERVED.has(value);

const between = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

/** Read audio tracks from a project. Anything malformed is dropped so the rest of the song still opens. */
export function parseAudioTracks(raw: unknown): AudioTrack[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.slice(0, MAX_AUDIO_TRACKS).flatMap((item): AudioTrack[] => {
    const track = item && typeof item === "object" ? item as Record<string, unknown> : {};
    if (!isAudioId(track.id) || seen.has(track.id)) return [];
    seen.add(track.id);
    const clips = Array.isArray(track.clips) ? track.clips.slice(0, MAX_CLIPS) : [];
    return [{
      id: track.id,
      name: typeof track.name === "string" && track.name.trim() ? track.name.trim().slice(0, 80) : "Voice",
      volume: between(track.volume, 0, -60, 6), pan: between(track.pan, 0, -1, 1),
      muted: track.muted === true, solo: track.solo === true,
      clips: clips.flatMap((entry): AudioClip[] => {
        const clip = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
        if (!isAudioId(clip.id) || !isAudioId(clip.take)) return [];
        const duration = between(clip.duration, 0, 0, MAX_TAKE_SECONDS);
        return duration > 0 ? [{ id: clip.id, take: clip.take, start: between(clip.start, 0, 0, 1e6), offset: between(clip.offset, 0, 0, MAX_TAKE_SECONDS), duration }] : [];
      }),
    }];
  });
}

export interface TimelineSection { index: number; id: string; name: string; start: number; beats: number; bars: number }

export interface SongShape {
  timeSignature: [number, number];
  arrangement: string[];
  sections: Array<{ id: string; name: string; bars: number; timeSignature?: [number, number] }>;
  /** Longest looping pattern in beats, used when there is no arrangement. */
  loopBeats: number;
}

export const beatsPerBar = ([beats, unit]: [number, number]): number => (beats * 4) / unit;

export function layout(song: SongShape): { sections: TimelineSection[]; length: number } {
  let start = 0;
  const sections = song.arrangement.flatMap((id, index): TimelineSection[] => {
    const section = song.sections.find((item) => item.id === id);
    if (!section) return [];
    const beats = section.bars * beatsPerBar(section.timeSignature ?? song.timeSignature);
    const placed = { index, id, name: section.name, start, beats, bars: section.bars };
    start += beats;
    return [placed];
  });
  const bar = beatsPerBar(song.timeSignature);
  return { sections, length: start || Math.max(4, Math.ceil(song.loopBeats / bar)) * bar };
}

/** The beat keeps looping under a longer recording; the whole song repeats after a whole number of loops. */
export function lapBeats(length: number, tracks: AudioTrack[], bpm: number): number {
  const end = Math.max(0, ...tracks.flatMap((track) => track.clips.map((clip) => clip.start + (clip.duration * bpm) / 60)));
  return Math.max(1, Math.ceil(end / length - 1e-6)) * length;
}

/** Record over what is there: the new clip wins, and older clips keep whatever it does not cover. */
export function placeClip(clips: AudioClip[], clip: AudioClip, bpm: number): AudioClip[] {
  const beats = (seconds: number) => (seconds * bpm) / 60;
  const seconds = (length: number) => (length * 60) / bpm;
  const end = clip.start + beats(clip.duration);
  const used = new Set([clip.id, ...clips.map((item) => item.id)]);
  const tail = (id: string) => { let n = 2; while (used.has(`${id.slice(0, 56)}-${n}`)) n++; const next = `${id.slice(0, 56)}-${n}`; used.add(next); return next; };
  const kept = clips.flatMap((old): AudioClip[] => {
    const oldEnd = old.start + beats(old.duration);
    if (oldEnd <= clip.start || old.start >= end) return [old];
    const pieces: AudioClip[] = [];
    if (old.start < clip.start) pieces.push({ ...old, duration: seconds(clip.start - old.start) });
    if (oldEnd > end) pieces.push({ ...old, id: old.start < clip.start ? tail(old.id) : old.id, start: end, offset: old.offset + seconds(end - old.start), duration: seconds(oldEnd - end) });
    // Slivers too short to hear only get in the way.
    return pieces.filter((piece) => piece.duration > 0.03);
  });
  return [...kept, clip].sort((a, b) => a.start - b.start);
}

/**
 * Line a take up with the music. The performer hears a beat `outputLatency`
 * after it is scheduled and the microphone delivers their reply
 * `inputLatency` later, so that much is skipped at the front of the take.
 */
export function alignTake(options: { captureStart: number; musicStart: number; outputLatency: number; inputLatency: number; startBeat: number; length: number; bpm: number }): Pick<AudioClip, "start" | "offset" | "duration"> | null {
  const offset = options.musicStart + options.outputLatency + options.inputLatency - options.captureStart;
  const skip = Math.max(0, offset);
  const duration = options.length - skip;
  // A capture that began after the music starts that much later in the song.
  const late = Math.max(0, -offset);
  return duration > 0.03 ? { start: options.startBeat + (late * options.bpm) / 60, offset: skip, duration } : null;
}
