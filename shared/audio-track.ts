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

/** The engine waits this long before beat 0. Rendered audio has to drop it to line up with anything else. */
export const PLAY_DELAY_SECONDS = 0.05;

export const MAX_AUDIO_TRACKS = 16;
export const MAX_CLIPS = 200;
export const MAX_TAKE_SECONDS = 15 * 60;
export const MAX_CLIP_START_BEATS = 16_384;
export const EXPORT_RATE = 48_000;
export const MAX_EXPORT_SECONDS = 15 * 60;
export const MAX_EXPORT_PARTS = 64;
export const MAX_EXPORT_VOICES = 16;
export const MAX_SONG_JSON_BYTES = 16 * 1024 * 1024;
export const MAX_TOTAL_SONG_JSON_BYTES = 64 * 1024 * 1024;
export const MAX_TOTAL_VOICE_SAMPLES = 256 * 1024 * 1024;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const RESERVED = new Set(["bpm", "master", "constructor", "prototype", "__proto__"]);

export const isAudioId = (value: unknown): value is string => typeof value === "string" && ID.test(value) && !RESERVED.has(value);

const between = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

/** Read audio tracks from a project. Anything malformed is dropped so the rest of the song still opens. */
export function parseAudioTracks(raw: unknown): AudioTrack[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  // Look past damaged entries, but not without limit.
  return raw.slice(0, 1000).flatMap((item): AudioTrack[] => {
    const track = item && typeof item === "object" ? item as Record<string, unknown> : {};
    if (!isAudioId(track.id) || seen.has(track.id)) return [];
    seen.add(track.id);
    const clips = Array.isArray(track.clips) ? track.clips.slice(0, MAX_CLIPS) : [];
    const seenClips = new Set<string>();
    return [{
      id: track.id,
      name: typeof track.name === "string" && track.name.trim() ? track.name.trim().slice(0, 80) : "Voice",
      volume: between(track.volume, 0, -60, 6), pan: between(track.pan, 0, -1, 1),
      muted: track.muted === true, solo: track.solo === true,
      clips: clips.flatMap((entry): AudioClip[] => {
        const clip = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
        if (!isAudioId(clip.id) || !isAudioId(clip.take) || seenClips.has(clip.id)) return [];
        const duration = between(clip.duration, 0, 0, MAX_TAKE_SECONDS);
        if (!(duration > 0)) return [];
        seenClips.add(clip.id);
        return [{ id: clip.id, take: clip.take, start: between(clip.start, 0, 0, MAX_CLIP_START_BEATS), offset: between(clip.offset, 0, 0, MAX_TAKE_SECONDS), duration }];
      }),
    }];
  }).slice(0, MAX_AUDIO_TRACKS);
}

export interface TimelineSection { index: number; id: string; name: string; start: number; beats: number; bars: number }

export interface SongShape {
  timeSignature: [number, number];
  arrangement: string[];
  sections: Array<{ id: string; name: string; bars: number; timeSignature?: [number, number]; bpm?: number }>;
  /** Longest looping pattern in beats, used when there is no arrangement. */
  loopBeats: number;
}

export const beatsPerBar = ([beats, unit]: [number, number]): number => {
  const safeBeats = Number.isFinite(beats) && beats > 0 ? Math.max(1, Math.min(32, Math.round(beats))) : 4;
  const clampedUnit = Number.isFinite(unit) && unit > 0 ? Math.max(1, Math.min(32, Math.round(unit))) : 4;
  const safeUnit = 2 ** Math.max(0, Math.min(5, Math.round(Math.log2(clampedUnit))));
  return (safeBeats * 4) / safeUnit;
};

export function layout(song: SongShape): { sections: TimelineSection[]; length: number } {
  let start = 0;
  const sections = song.arrangement.flatMap((id, index): TimelineSection[] => {
    const section = song.sections.find((item) => item.id === id);
    if (!section) return [];
    const safeBars = Number.isFinite(section.bars) && section.bars >= 1 ? Math.min(512, Math.floor(section.bars)) : 0;
    if (safeBars <= 0) return [];
    const beats = safeBars * beatsPerBar(section.timeSignature ?? song.timeSignature);
    const placed = { index, id, name: section.name, start, beats, bars: safeBars };
    start += beats;
    return [placed];
  });
  const bar = beatsPerBar(song.timeSignature);
  const loopBeats = Number.isFinite(song.loopBeats) && song.loopBeats > 0 ? Math.min(MAX_CLIP_START_BEATS, song.loopBeats) : 0;
  return { sections, length: start || Math.max(4, Math.ceil(loopBeats / bar)) * bar };
}

/** Converts between recorded seconds and song beats, following sections that set their own tempo. */
export interface Tempo {
  /** Where in the song `seconds` of audio that starts at `start` ends. */
  end(start: number, seconds: number): number;
  /** How long the song takes to get from one beat to another. */
  seconds(from: number, to: number): number;
}

const clampBpm = (value: unknown, fallback = 120): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(20, Math.min(300, value)) : fallback;

export function tempoOf(song: SongShape, bpm: number): Tempo {
  const safeBpm = clampBpm(bpm, 120);
  const { sections, length } = layout(song);
  const spans = sections.length
    ? sections.map((section) => ({ start: section.start, end: section.start + section.beats, bpm: clampBpm(song.sections.find((item) => item.id === section.id)?.bpm, safeBpm) }))
    : [{ start: 0, end: length, bpm: safeBpm }];
  if (spans.every((span) => span.bpm === spans[0].bpm)) {
    const beat = 60 / spans[0].bpm;
    return { end: (start, seconds) => start + seconds / beat, seconds: (from, to) => (to - from) * beat };
  }
  const lap = spans.reduce((total, span) => total + ((span.end - span.start) * 60) / span.bpm, 0);
  /** Seconds from the start of the song; the arrangement repeats. */
  const clock = (beat: number) => {
    const laps = Math.floor(beat / length);
    const inside = beat - laps * length;
    return laps * lap + spans.reduce((total, span) => total + (Math.max(0, Math.min(span.end, inside) - span.start) * 60) / span.bpm, 0);
  };
  const beatAt = (time: number) => {
    const laps = Math.floor(time / lap);
    let left = time - laps * lap;
    for (const span of spans) {
      const lasts = ((span.end - span.start) * 60) / span.bpm;
      if (left < lasts) return laps * length + span.start + (left * span.bpm) / 60;
      left -= lasts;
    }
    return (laps + 1) * length;
  };
  return { end: (start, seconds) => beatAt(clock(start) + seconds), seconds: (from, to) => clock(to) - clock(from) };
}

/** The beat keeps looping under a longer recording; the whole song repeats after a whole number of loops. */
export function lapBeats(length: number, tracks: AudioTrack[], tempo: Tempo): number {
  const safeLength = Number.isFinite(length) && length > 0 ? length : 4;
  const end = Math.max(0, ...tracks.flatMap((track) => track.clips.map((clip) => tempo.end(clip.start, clip.duration))));
  if (!Number.isFinite(end)) return safeLength;
  return Math.max(1, Math.ceil(end / safeLength - 1e-6)) * safeLength;
}

/** Record over what is there: the new clip wins, and older clips keep whatever it does not cover. */
export function placeClip(clips: AudioClip[], clip: AudioClip, tempo: Tempo): AudioClip[] {
  const end = tempo.end(clip.start, clip.duration);
  const used = new Set([clip.id, ...clips.map((item) => item.id)]);
  const tail = (id: string) => { let n = 2; while (used.has(`${id.slice(0, 56)}-${n}`)) n++; const next = `${id.slice(0, 56)}-${n}`; used.add(next); return next; };
  const kept = clips.flatMap((old): AudioClip[] => {
    const oldEnd = tempo.end(old.start, old.duration);
    if (oldEnd <= clip.start || old.start >= end) return [old];
    const pieces: AudioClip[] = [];
    if (old.start < clip.start) pieces.push({ ...old, duration: tempo.seconds(old.start, clip.start) });
    if (oldEnd > end) pieces.push({ ...old, id: old.start < clip.start ? tail(old.id) : old.id, start: end, offset: old.offset + tempo.seconds(old.start, end), duration: tempo.seconds(end, oldEnd) });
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
export function alignTake(options: { captureStart: number; musicStart: number; outputLatency: number; inputLatency: number; startBeat: number; length: number; tempo: Tempo }): Pick<AudioClip, "start" | "offset" | "duration"> | null {
  const offset = options.musicStart + options.outputLatency + options.inputLatency - options.captureStart;
  const skip = Math.max(0, offset);
  const duration = options.length - skip;
  // A capture that began after the music starts that much later in the song.
  const late = Math.max(0, -offset);
  return duration > 0.03 ? { start: options.tempo.end(options.startBeat, late), offset: skip, duration } : null;
}
