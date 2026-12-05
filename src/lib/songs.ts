import { engine, type SongFile } from "../engine/engine";
import { store } from "../stores/app";
import { bridge } from "../agent/client";
import type { ToolContext } from "../agent/tools";
import { strudel } from "../engine/strudel";

const MAX_VISUALS_CHARS = 32_000;

export function isValidSongKey(key: unknown): key is string {
  return typeof key === "string" && key.startsWith("omnisynth.song.") && key.length > "omnisynth.song.".length && key.length <= 256;
}

type ProjectFile = SongFile & { strudel?: { code: string; selected: boolean } };
function exportProject(name: string): ProjectFile {
  return { ...engine.exportSong(name, store.visuals()), strudel: { code: strudel.code(), selected: strudel.selected() === "strudel" } };
}
async function importProject(file: ProjectFile): Promise<void> {
  if (!file || typeof file !== "object" || Array.isArray(file)) {
    throw new Error("song file must be a JSON object");
  }
  if (typeof file.visuals === "string" && file.visuals.length > MAX_VISUALS_CHARS) {
    throw new Error(`visuals sketch exceeds ${MAX_VISUALS_CHARS.toLocaleString()} characters`);
  }
  await strudel.stop();
  await engine.importSong(file);
  if (file.strudel && typeof file.strudel === "object" && typeof file.strudel.code === "string") {
    try {
      strudel.setCode(file.strudel.code);
    } catch {
      const label = typeof file.name === "string" ? file.name : "project";
      store.showToast(`Strudel code from "${label}" could not be loaded.`);
    }
  }
  await strudel.select(file.strudel && typeof file.strudel === "object" && file.strudel.selected === true ? "strudel" : "tone");
}

/** Song persistence: a local library in localStorage plus file export/import through the shell. */

const INDEX_KEY = "omnisynth.songs";
const SONG_KEY_PREFIX = "omnisynth.song.";
const MAX_SONG_SLUG_CHARS = 200;

export function songKeyBase(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, MAX_SONG_SLUG_CHARS) || "untitled";
  return `${SONG_KEY_PREFIX}${slug}`;
}

export interface SavedSong {
  key: string;
  name: string;
  bpm: number;
  tracks: number;
  timestamp: number;
}

function index(): string[] {
  try {
    return JSON.parse(localStorage.getItem(INDEX_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}

export function saveSong(name: string): string {
  const baseKey = songKeyBase(name);
  const file = exportProject(name);
  let key = baseKey;
  for (let suffix = 1; ; suffix++) {
    const existing = localStorage.getItem(key);
    if (existing === null) break;
    try {
      if ((JSON.parse(existing) as SongFile).name === name) break;
    } catch {
      // Keep malformed entries rather than replacing them.
    }
    key = `${baseKey}-${suffix}`;
  }
  localStorage.setItem(key, JSON.stringify(file));
  const keys = index();
  if (!keys.includes(key)) localStorage.setItem(INDEX_KEY, JSON.stringify([...keys, key]));
  store.setSongName(name);
  return key;
}

export function listSongs(): SavedSong[] {
  return index()
    .map((key) => {
      try {
        const data = JSON.parse(localStorage.getItem(key) ?? "") as SongFile;
        return { key, name: data.name ?? key, bpm: data.bpm, tracks: data.tracks?.length ?? 0, timestamp: data.timestamp };
      } catch {
        return null;
      }
    })
    .filter((s): s is SavedSong => s !== null)
    .sort((a, b) => b.timestamp - a.timestamp);
}

export async function loadSong(key: string): Promise<string> {
  if (!isValidSongKey(key)) throw new Error(`invalid song key "${key}"`);
  const raw = localStorage.getItem(key);
  if (!raw) throw new Error(`song "${key}" not found`);
  const file = JSON.parse(raw) as ProjectFile;
  await importProject(file);
  if (typeof file.visuals === "string") store.setVisuals(file.visuals);
  const name = typeof file.name === "string" && file.name.trim() ? file.name : "Untitled";
  store.setSongName(name);
  return `Loaded "${name}" (${Array.isArray(file.tracks) ? file.tracks.length : 0} tracks, ${file.bpm ?? "?"} BPM).`;
}

export function deleteSong(key: string): void {
  if (!isValidSongKey(key)) return;
  localStorage.removeItem(key);
  localStorage.setItem(INDEX_KEY, JSON.stringify(index().filter((k) => k !== key)));
}

export async function exportSongFile(): Promise<void> {
  const file = exportProject(store.songName());
  const json = JSON.stringify(file, null, 2);
  const fileName = `${(store.songName() || "song").replace(/[\\/:]/g, "-")}.omnisynth.json`;
  const b = bridge();
  if (b) {
    const path = await b.files.saveJson(fileName, json);
    if (path) store.showToast(`Exported to ${path}`);
    return;
  }
  const blob = new Blob([json], { type: "application/json" });
  const a = document.createElement("a");
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export async function importSongFile(): Promise<void> {
  const b = bridge();
  if (!b) {
    store.showToast("Song import is only available in the desktop app");
    return;
  }
  try {
    const json = await b.files.openJson();
    if (!json) return;
    const file = JSON.parse(json) as ProjectFile;
    await importProject(file);
    if (typeof file.visuals === "string") store.setVisuals(file.visuals);
    const name = typeof file.name === "string" && file.name.trim() ? file.name : "Imported";
    store.setSongName(name);
    store.showToast(`Imported "${name}"`);
  } catch (err) {
    store.showToast(`Could not import song file: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export const toolContext: ToolContext = {
  setVisuals: (code) => store.setVisuals(code),
  getVisuals: () => store.visuals(),
  setView: (view) => store.setView(view),
  saveSong,
  listSongs: () => listSongs().map((s) => ({ name: s.name, key: s.key, bpm: s.bpm, tracks: s.tracks })),
  loadSong,
};
