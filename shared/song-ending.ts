import type { SongFile } from "../src/engine/engine.ts";
import { layout } from "./audio-track.ts";
import { songShape } from "./midi.ts";

/** How long the last beat rings out. */
export const RING_SECONDS = 3;
const MAX_ENDING_ARRANGEMENT = 256;
const MAX_ENDING_TRACKS = 64;
const MAX_ENDING_SECTIONS = 64;

/**
 * Lands once more on the song's first beat, which is what follows when it loops,
 * then lets it ring. A song that is one short loop has no ending.
 */
export function withEnding(song: SongFile, beats: number): SongFile {
  if (!song || typeof song !== "object" || !Array.isArray(song.tracks) || !Array.isArray(song.sections) || !Array.isArray(song.arrangement)) {
    return song;
  }
  if (song.tracks.length > MAX_ENDING_TRACKS || song.sections.length > MAX_ENDING_SECTIONS || song.arrangement.length >= MAX_ENDING_ARRANGEMENT) {
    return song;
  }
  const { length } = layout(songShape(song));
  const lastId = song.arrangement.at(-1);
  const last = song.sections.find((section) => section && typeof section === "object" && section.id === lastId);
  if (!last || !length) return song;
  const usedIds = new Set(song.sections.map((section) => (section && typeof section === "object" ? section.id : "")));
  let id = "omnisynth-ending";
  for (let n = 2; usedIds.has(id); n++) id = `omnisynth-ending-${n}`;
  const rawMeter = last.timeSignature ?? song.timeSignature;
  const meterBeats = Array.isArray(rawMeter) && Number.isFinite(rawMeter[0]) && rawMeter[0] > 0 ? Math.max(1, Math.min(32, Math.round(rawMeter[0]))) : 4;
  const rawUnit = Array.isArray(rawMeter) && Number.isFinite(rawMeter[1]) && rawMeter[1] > 0 ? Math.max(1, Math.min(32, Math.round(rawMeter[1]))) : 4;
  const meter: [number, number] = [meterBeats, 2 ** Math.max(0, Math.min(5, Math.round(Math.log2(rawUnit))))];
  const rawBpm = last.bpm ?? song.bpm;
  const bpm = typeof rawBpm === "number" && Number.isFinite(rawBpm) ? Math.max(20, Math.min(300, rawBpm)) : 120;
  const bars = Math.max(1, Math.min(32, Math.ceil((RING_SECONDS + 1) / ((60 / bpm) * meter[0] * (4 / meter[1])))));
  const first = song.sections.find((section) => section && typeof section === "object" && section.id === song.arrangement[0]);
  const steps = { "4n": 1, "8n": 2, "16n": 4, "32n": 8 };
  const landing = (track: SongFile["tracks"][number]) => {
    const firstPattern = first?.trackPatterns && typeof first.trackPatterns === "object" && Object.hasOwn(first.trackPatterns, track.id) ? first.trackPatterns[track.id] : undefined;
    const notes = Array.isArray(firstPattern) ? firstPattern : (Array.isArray(track?.pattern?.notes) ? track.pattern.notes : []);
    const rawStep = notes[0];
    const step = rawStep && typeof rawStep === "object" ? rawStep : { rest: true };
    // It always sounds, whatever chance, repeat or roll that step has.
    const { prob: _prob, cond: _cond, ratchet: _ratchet, ...plain } = step;
    const sub = track?.pattern?.subdivision ?? "16n";
    const perBeat = typeof sub === "string" && Object.hasOwn(steps, sub) ? steps[sub as keyof typeof steps] : 4;
    const count = Math.max(1, Math.min(4096, Math.round(bars * meter[0] * (4 / meter[1]) * perBeat)));
    return Array.from({ length: count }, (_, i) => i ? { rest: true } : plain.note === undefined ? plain : { ...plain, duration: "1m" });
  };
  const maxRepeats = Math.max(1, Math.floor((MAX_ENDING_ARRANGEMENT - 1) / song.arrangement.length));
  const repeats = Math.min(maxRepeats, Math.max(1, Math.round(beats / length)));
  const validTracks = song.tracks.filter((track): track is SongFile["tracks"][number] => Boolean(track && typeof track === "object" && typeof track.id === "string" && track.id));
  return {
    ...song,
    arrangement: [...Array.from({ length: repeats }, () => song.arrangement).flat(), id],
    sections: [...song.sections, { id, name: "Ending", bars, timeSignature: meter, bpm, trackPatterns: Object.fromEntries(validTracks.map((track) => [track.id, landing(track)])) }],
  };
}

const MAX_MASTER_FX_ITEMS = 32;

/**
 * How late the renderer's output is. Web Audio compressors look 6 ms ahead, and
 * the engine always ends in one (its limiter). Live, voices pass through the
 * same chain; here they are added afterwards, so the beat has to line up first.
 */
export function masterLatency(song: { masterFx?: unknown }): number {
  const chain = Array.isArray(song.masterFx)
    ? (song.masterFx as Array<{ type?: unknown; bypass?: unknown } | null>).slice(0, MAX_MASTER_FX_ITEMS)
    : [];
  return 0.006 * (1 + chain.filter((fx) => fx?.bypass !== true && (fx?.type === "compressor" || fx?.type === "limiter")).length);
}
