import { layout } from "../../shared/audio-track";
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
  const seconds = engine.deck.tempo().seconds(0, beats);
  return desktop.files.exportSong({
    kind, name: store.songName(), seconds, song: only(song, parts, false),
    parts: song.tracks.filter((track) => parts.includes(track.id)).map((track) => ({ name: track.name, song: kind === "stems" ? only(song, [track.id], true) : only(song, [], true) })),
    voices: await Promise.all(voices.map(async (id) => ({ name: song.audioTracks!.find((track) => track.id === id)!.name, ...await engine.deck.render(id, seconds, 48000) }))),
    midi: kind === "stems" ? songToMidi(song) : new Uint8Array(),
  });
}
