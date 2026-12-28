import {
  EXPORT_RATE,
  layout,
  MAX_EXPORT_PARTS,
  MAX_EXPORT_SECONDS,
  MAX_EXPORT_VOICES,
  MAX_SONG_JSON_BYTES,
  MAX_TOTAL_SONG_JSON_BYTES,
  MAX_TOTAL_VOICE_SAMPLES,
  tempoOf,
} from "../../shared/audio-track";
import { songBeats, songShape, songToMidi } from "../../shared/midi";
import { bridge } from "../agent/client";
import { engine, type SongFile } from "../engine/engine";
import { strudel } from "../engine/strudel";
import { store } from "../stores/app";
import { exportProject } from "./songs";

/** Turns the open song into a finished WAV, or stems and MIDI for another DAW. */

/** What each part should sound like in the export: soloing anything silences the rest, recordings included. */
export function audible(song: SongFile): { parts: string[]; voices: string[] } {
  const recorded = song.audioTracks ?? [];
  const solo = song.tracks.some((track) => track.solo) || recorded.some((track) => track.solo);
  const on = (track: { muted?: boolean; solo?: boolean }) => !track.muted && (!solo || Boolean(track.solo));
  return { parts: song.tracks.filter(on).map((track) => track.id), voices: recorded.filter((track) => on(track) && track.clips.length).map((track) => track.id) };
}

function only(song: SongFile, ids: string[], stem: boolean): string {
  const { audioTracks: _recorded, ...rest } = song;
  return JSON.stringify({
    ...rest,
    // Stems leave the shared polish off, so the next DAW's mix starts clean.
    ...(stem ? { masterFx: [] } : {}),
    tracks: song.tracks.map((track) => ({ ...track, solo: false, muted: !ids.includes(track.id) })),
  });
}

const RING_SECONDS = 3;
const MAX_ENDING_ARRANGEMENT = 256;

/**
 * Lands once more on the song's first beat, which is what follows when it loops,
 * then lets it ring. A song that is one short loop has no ending.
 */
export function withEnding(song: SongFile, beats: number): SongFile {
  const { length } = layout(songShape(song));
  const last = song.sections.find((section) => section.id === song.arrangement.at(-1));
  if (!last || !length || song.arrangement.length >= MAX_ENDING_ARRANGEMENT) return song;
  const usedIds = new Set(song.sections.map((section) => section.id));
  let id = "omnisynth-ending";
  for (let n = 2; usedIds.has(id); n++) id = `omnisynth-ending-${n}`;
  const rawMeter = last.timeSignature ?? song.timeSignature;
  const meterBeats = Array.isArray(rawMeter) && Number.isFinite(rawMeter[0]) && rawMeter[0] > 0 ? Math.max(1, Math.min(32, Math.round(rawMeter[0]))) : 4;
  const rawUnit = Array.isArray(rawMeter) && Number.isFinite(rawMeter[1]) && rawMeter[1] > 0 ? Math.max(1, Math.min(32, Math.round(rawMeter[1]))) : 4;
  const meter: [number, number] = [meterBeats, 2 ** Math.max(0, Math.min(5, Math.round(Math.log2(rawUnit))))];
  const rawBpm = last.bpm ?? song.bpm;
  const bpm = typeof rawBpm === "number" && Number.isFinite(rawBpm) ? Math.max(20, Math.min(300, rawBpm)) : 120;
  const bars = Math.max(1, Math.min(32, Math.ceil((RING_SECONDS + 1) / ((60 / bpm) * meter[0] * (4 / meter[1])))));
  const first = song.sections.find((section) => section.id === song.arrangement[0]);
  const steps = { "4n": 1, "8n": 2, "16n": 4, "32n": 8 };
  const landing = (track: SongFile["tracks"][number]) => {
    const firstPattern = first?.trackPatterns && Object.hasOwn(first.trackPatterns, track.id) ? first.trackPatterns[track.id] : undefined;
    const step = (firstPattern ?? track.pattern.notes)[0] ?? { rest: true };
    // It always sounds, whatever chance, repeat or roll that step has.
    const { prob: _prob, cond: _cond, ratchet: _ratchet, ...plain } = step;
    const perBeat = Object.hasOwn(steps, track.pattern.subdivision ?? "16n") ? steps[track.pattern.subdivision ?? "16n"] : 4;
    const count = Math.max(1, Math.min(4096, Math.round(bars * meter[0] * (4 / meter[1]) * perBeat)));
    return Array.from({ length: count }, (_, i) => i ? { rest: true } : plain.note === undefined ? plain : { ...plain, duration: "1m" });
  };
  const maxRepeats = Math.max(1, Math.floor((MAX_ENDING_ARRANGEMENT - 1) / song.arrangement.length));
  const repeats = Math.min(maxRepeats, Math.max(1, Math.round(beats / length)));
  return {
    ...song,
    arrangement: [...Array.from({ length: repeats }, () => song.arrangement).flat(), id],
    sections: [...song.sections, { id, name: "Ending", bars, timeSignature: meter, bpm, trackPatterns: Object.fromEntries(song.tracks.map((track) => [track.id, landing(track)])) }],
  };
}

/**
 * Effective export beat length after `withEnding` caps repeated arrangements,
 * while preserving the full extent of any audible recorded audio tracks.
 */
export function exportDurationBeats(song: SongFile, ending: SongFile, requestedBeats: number): number {
  if (ending === song || !song.arrangement.length) return requestedBeats;
  const { length } = layout(songShape(song));
  if (!length) return requestedBeats;
  const repeats = Math.max(1, Math.floor((ending.arrangement.length - 1) / song.arrangement.length));
  const arrangedBeats = repeats * length;
  let audioExtent = 0;
  const { voices } = audible(song);
  if (voices.length && song.audioTracks?.length) {
    const voiceSet = new Set(voices);
    const tempo = tempoOf(songShape(song), song.bpm);
    for (const track of song.audioTracks) {
      if (!voiceSet.has(track.id)) continue;
      for (const clip of track.clips) {
        const end = tempo.end(clip.start, clip.duration);
        if (Number.isFinite(end) && end > audioExtent) audioExtent = end;
      }
    }
  }
  return Math.max(Math.min(requestedBeats, arrangedBeats), Math.min(requestedBeats, audioExtent));
}

const utf8ByteLength = (text: string): number => new TextEncoder().encode(text).byteLength;
const MINIMAL_MIX_PART_SONG = '{"version":3,"tracks":[]}';

/** Pre-validate renderer export bounds before allocating OfflineAudioContext buffers or IPC payloads. */
export function validateExportLimits(seconds: number, voiceCount: number, sampleRate = EXPORT_RATE): void {
  if (!Number.isFinite(seconds) || !(seconds > 0) || seconds > MAX_EXPORT_SECONDS) {
    throw new Error("Songs up to 15 minutes can be exported.");
  }
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
    throw new Error("Unsupported export sample rate.");
  }
  if (!Number.isInteger(voiceCount) || voiceCount < 0 || voiceCount > MAX_EXPORT_VOICES) {
    throw new Error("Too many parts to export.");
  }
  const perVoiceSamples = Math.max(1, Math.round(seconds * sampleRate)) * 2;
  if (voiceCount * perVoiceSamples > MAX_TOTAL_VOICE_SAMPLES) {
    throw new Error("Recorded voices exceed the export size limit.");
  }
}

/** Build the per-part export descriptors without duplicating the full song JSON 64× for a mix export. */
export function buildExportParts(
  ending: SongFile,
  partIds: string[],
  kind: "mix" | "stems",
): Array<{ name: string; song: string }> {
  if (partIds.length > MAX_EXPORT_PARTS) throw new Error("Too many parts to export.");
  if (kind === "mix") {
    return partIds.length ? [{ name: "Mix", song: MINIMAL_MIX_PART_SONG }] : [];
  }
  const active = new Set(partIds);
  return ending.tracks
    .filter((track) => active.has(track.id))
    .map((track) => ({ name: track.name, song: only(ending, [track.id], true) }));
}

export async function exportSongAs(kind: "mix" | "stems"): Promise<string | null> {
  const desktop = bridge();
  if (!desktop) throw new Error("Export needs the OmniSynth desktop app.");
  if (strudel.selected() === "strudel") throw new Error("Songs written in Strudel export from Ditto Files → Export an audio mix.");
  if (engine.deck.state().recording) throw new Error("Stop recording first.");
  const song = exportProject(store.songName());
  const { parts, voices } = audible(song);
  if (!parts.length && !voices.length) throw new Error("There is nothing to export yet. Add a part or turn one on.");
  await strudel.stop();
  // A song without sections is one short loop; give it a few times around.
  const loop = layout(songShape(song)).length;
  const beats = song.arrangement.length || voices.length ? songBeats(song) : loop * Math.max(1, Math.ceil(64 / loop));
  const ending = withEnding(song, beats);
  const effectiveBeats = exportDurationBeats(song, ending, beats);
  const seconds = engine.deck.tempo().seconds(0, effectiveBeats) + (ending === song ? 0 : RING_SECONDS);
  validateExportLimits(seconds, voices.length, EXPORT_RATE);
  const songJson = only(ending, parts, false);
  const songBytes = utf8ByteLength(songJson);
  if (songBytes > MAX_SONG_JSON_BYTES) throw new Error("Expected a project up to 16 MiB.");
  const exportParts = buildExportParts(ending, parts, kind);
  let totalJsonBytes = songBytes;
  for (const part of exportParts) {
    const bytes = utf8ByteLength(part.song);
    if (bytes > MAX_SONG_JSON_BYTES) throw new Error("Expected a project up to 16 MiB.");
    totalJsonBytes += bytes;
    if (totalJsonBytes > MAX_TOTAL_SONG_JSON_BYTES) throw new Error("Total export project payload is too large.");
  }
  // Render recorded voices sequentially so only one OfflineAudioContext allocates buffers at a time.
  const renderedVoices: Array<{ name: string; left: Int16Array; right: Int16Array }> = [];
  let totalVoiceSamples = 0;
  for (const id of voices) {
    const track = song.audioTracks!.find((item) => item.id === id)!;
    const rendered = await engine.deck.render(id, seconds, EXPORT_RATE);
    totalVoiceSamples += rendered.left.length + rendered.right.length;
    if (totalVoiceSamples > MAX_TOTAL_VOICE_SAMPLES) throw new Error("Recorded voices exceed the export size limit.");
    renderedVoices.push({ name: track.name, ...rendered });
  }
  return desktop.files.exportSong({
    kind, name: store.songName(), seconds, fade: ending === song ? 0.05 : 1, song: songJson,
    parts: exportParts,
    voices: renderedVoices,
    midi: kind === "stems" ? songToMidi(song) : new Uint8Array(),
  });
}
