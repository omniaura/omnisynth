import type { OpenedProject } from "../../shared/ipc";
import { mayPersistLocal, onStudioClear, onStudioLeave, studio, webBuild } from "./site";
import { autosave, contentOf } from "./autosave";
import { chats } from "./chats";
import { isSongPath, readProject } from "../../shared/project";
import { engine, type SongFile } from "../engine/engine";
import { DEFAULT_VISUALS, store } from "../stores/app";
import { bridge } from "../agent/client";
import type { ToolContext } from "../agent/tools";
import { strudel, type StrudelProject } from "../engine/strudel";
import { projectHistory } from "./history";

const MAX_VISUALS_CHARS = 32_000;
const projectSwitchListeners = new Set<() => void>();
let studioGen = 0;
onStudioLeave(() => { studioGen++; });
onStudioClear(() => { studioGen++; });
const studioAborted = (gen: number) => gen !== studioGen || (studio && !mayPersistLocal());

/** Subscribe to project replacement or undo/redo restoration so per-project transient UI/mastering state is cleared. */
export function onProjectSwitch(listener: () => void): () => void {
  projectSwitchListeners.add(listener);
  return () => { projectSwitchListeners.delete(listener); };
}

function notifyProjectSwitch(): void {
  for (const listener of [...projectSwitchListeners]) {
    try { listener(); } catch { /* ignore listener failure during project switch */ }
  }
}

export function isValidSongKey(key: unknown): key is string {
  return typeof key === "string" && key.startsWith("omnisynth.song.") && key.length > "omnisynth.song.".length && key.length <= 256;
}

export function projectContainsUntrustedCode(file: { visuals?: unknown; strudel?: { code?: unknown } } | null | undefined): boolean {
  if (!file || typeof file !== "object") return false;
  const hasVisuals = typeof file.visuals === "string" && file.visuals.trim() !== "" && file.visuals.trim() !== DEFAULT_VISUALS.trim();
  const hasStrudel = typeof file.strudel?.code === "string" && file.strudel.code.trim() !== "";
  return hasVisuals || hasStrudel;
}

type ProjectFile = SongFile & { strudel?: StrudelProject };
export interface ImportProjectOptions {
  /** Trusted local binding only. Never populated from the imported payload. */
  localChatProject?: string;
  fromProducer?: boolean;
  /** Which project this is. Trusted local binding only; without one, the song becomes a new project. */
  projectId?: string;
  /** The file it was read from. */
  file?: { path: string; fileName: string };
  /** The song differs from what its file holds, so it still has to be saved. */
  unsaved?: boolean;
  /** Stage non-default visuals in the editor draft instead of executing them immediately in HydraCanvas. */
  deferVisuals?: boolean;
  /** Prevent history undo/redo from auto-resuming Strudel playback for externally imported projects. */
  noAutoResume?: boolean;
}
export function exportProject(name: string): ProjectFile {
  return { ...engine.exportSong(name, store.visualsDraft() ?? store.visuals()), strudel: strudel.captureProject() };
}
function captureProject(opts: { noAutoResume?: boolean } = {}): string {
  return JSON.stringify({
    localChatProject: chats.project(),
    projectId: autosave.id(),
    tone: engine.captureEditState(),
    name: store.songName(),
    visuals: store.visuals(),
    visualsDraft: store.visualsDraft(),
    strudel: strudel.captureProject(),
    noAutoResume: opts.noAutoResume === true || strudel.isUntrustedDraft(),
  });
}

function clearWebEditionAttribution(songTitle?: string): void {
  store.setEditionProducer("");
  if (!webBuild) return;
  try {
    if (typeof location !== "undefined" && typeof history !== "undefined" && (location.pathname.startsWith("/project/") || isSongPath(location.pathname))) {
      history.replaceState(null, "", "/project/");
    }
    if (typeof document !== "undefined") {
      document.title = (songTitle ?? store.songName()) + " · OmniSynth";
    }
  } catch {
    /* ignore non-browser test environments */
  }
}

// Called under the history lock before changing any music. Only a confirmed
// tool in the active turn can replace the project while Producer is working.
function checkReplacement(next?: string, fromProducer = false) {
  if (!fromProducer && store.running() !== "idle") {
    throw Error("Stop Producer or wait for the current turn before switching projects.");
  }
  if (next !== chats.project() && store.attachments().length &&
      !(typeof confirm === "function" && confirm("Remove unsent attachments and switch projects? Your text draft will be kept."))) {
    throw Error("Project change cancelled. Your attachments are still in this chat.");
  }
}

async function restoreProject(snapshot: string): Promise<void> {
  const gen = studioGen;
  if (studioAborted(gen)) return;
  const value = JSON.parse(snapshot);
  checkReplacement(value.localChatProject);
  const wasPlaying = engine.isPlaying || strudel.status().playing;
  await strudel.stop();
  if (studioAborted(gen)) return;
  await engine.restoreEditState(value.tone);
  if (studioAborted(gen)) {
    engine.clear({ purgeUnsavedTakes: true });
    return;
  }
  await strudel.restoreProject(
    value.noAutoResume === true ? { ...value.strudel, noAutoResume: true } : value.strudel,
  );
  if (studioAborted(gen)) {
    engine.clear({ purgeUnsavedTakes: true });
    void strudel.stop().catch(() => {});
    return;
  }
  store.syncProjectVisuals(value.visuals, typeof value.visualsDraft === "string" ? value.visualsDraft : null);
  store.setSongName(value.name, false);
  store.changeChat(() => chats.open(value.localChatProject));
  autosave.setId(value.projectId);
  clearWebEditionAttribution(value.name);
  notifyProjectSwitch();
  if (studioAborted(gen)) return;
  if (wasPlaying && !value.noAutoResume) await strudel.resumeAfterHistory().catch((error) => store.showToast(error.message));
}

export async function importProject(file: ProjectFile, fallbackName: string, opts: ImportProjectOptions = {}): Promise<string> {
  if (!file || typeof file !== "object" || Array.isArray(file)) {
    throw new Error("song file must be a JSON object");
  }
  if (typeof file.visuals === "string" && file.visuals.length > MAX_VISUALS_CHARS) {
    throw new Error(`visuals sketch exceeds ${MAX_VISUALS_CHARS.toLocaleString()} characters`);
  }
  const name = typeof file.name === "string" && file.name.trim() ? file.name.trim().slice(0, MAX_SONG_NAME_CHARS) : fallbackName;
  return projectHistory.exclusive(async (recordEdit) => {
    const gen = studioGen;
    if (studioAborted(gen)) return name;
    checkReplacement(opts.localChatProject, opts.fromProducer);
    const before = captureProject();
    await strudel.stop();
    if (studioAborted(gen)) return name;
    await engine.importSong(file);
    if (studioAborted(gen)) {
      engine.clear({ purgeUnsavedTakes: true });
      return name;
    }
    const validCode = typeof file.strudel?.code === "string" && file.strudel.code.length <= 32000;
    if (typeof file.strudel?.code === "string" && !validCode) store.showToast(`Strudel code from "${name}" could not be loaded.`);
    const noAutoResume = opts.noAutoResume === true && validCode && file.strudel!.code.trim().length > 0;
    await strudel.restoreProject({
      code: validCode ? file.strudel!.code : "",
      selected: validCode && file.strudel?.selected === true,
      tempo: validCode ? file.strudel?.tempo : undefined,
      noAutoResume,
    });
    if (studioAborted(gen)) {
      engine.clear({ purgeUnsavedTakes: true });
      void strudel.stop().catch(() => {});
      return name;
    }
    if (typeof file.visuals === "string") {
      if (opts.deferVisuals && file.visuals.trim() !== "" && file.visuals.trim() !== DEFAULT_VISUALS.trim()) {
        store.syncProjectVisuals(DEFAULT_VISUALS, file.visuals);
      } else {
        store.syncProjectVisuals(file.visuals, null);
      }
    } else {
      store.syncProjectVisuals(DEFAULT_VISUALS, null);
    }
    store.setSongName(name, false);
    store.changeChat(() => chats.open(opts.localChatProject));
    autosave.opened(opts.projectId ?? crypto.randomUUID(), opts.unsaved ? null : contentOf(exportProject(name)), opts.file);
    clearWebEditionAttribution(name);
    notifyProjectSwitch();
    const after = captureProject({ noAutoResume });
    recordEdit(before, after, restoreProject);
    return name;
  });
}

/** Song persistence: a local library in localStorage plus file export/import through the shell. */

const INDEX_KEY = "omnisynth.songs";
const SONG_KEY_PREFIX = "omnisynth.song.";
const MAX_SONG_SLUG_CHARS = 200;
const MAX_SONG_NAME_CHARS = 200;
const MAX_SAVED_SONGS = 500;
const MAX_COLLISION_SUFFIX = 1000;

export function songKeyBase(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, MAX_SONG_SLUG_CHARS) || "untitled";
  return `${SONG_KEY_PREFIX}${slug}`;
}

export function sanitizeSongIndex(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    // Keep all valid persisted keys readable; saveSong enforces the limit for new entries.
    if (isValidSongKey(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function sanitizeSongFileName(name: string): string {
  const cleaned = String(name || "song")
    .replace(/[\x00-\x1f\x7f\\/:*?"<>|]+/g, "-")
    .replace(/\.\.+/g, ".")
    .replace(/^[.\-\s]+/, "")
    .trim()
    .slice(0, 120);
  return `${cleaned || "song"}.omnisynth.json`;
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
    return sanitizeSongIndex(JSON.parse(localStorage.getItem(INDEX_KEY) ?? "[]"));
  } catch {
    return [];
  }
}

export function findSavedSongKeyByName(name: string): string | null {
  const cleanName = typeof name === "string" ? name.trim().slice(0, MAX_SONG_NAME_CHARS) : "";
  if (!cleanName || typeof localStorage === "undefined") return null;
  const baseKey = songKeyBase(cleanName);
  let key = baseKey;
  for (let suffix = 1; suffix <= MAX_COLLISION_SUFFIX; suffix++) {
    const existing = localStorage.getItem(key);
    if (existing === null) return null;
    try {
      const parsed = JSON.parse(existing) as Partial<SongFile> | null;
      if (parsed && typeof parsed === "object" && parsed.name === cleanName) return key;
    } catch {
      // Ignore malformed entries when checking for overwrites.
    }
    key = `${baseKey}-${suffix}`;
  }
  return null;
}

export function saveSong(name: string): string {
  projectHistory.check();
  if (!mayPersistLocal()) throw new Error("Your Ditto sign-in has ended. Sign in again to save songs.");
  const cleanName = typeof name === "string" ? name.trim().slice(0, MAX_SONG_NAME_CHARS) : "";
  if (!cleanName) throw new Error("song name required");
  const baseKey = songKeyBase(cleanName);
  const file = exportProject(cleanName);
  let key = baseKey;
  let foundSlot = false;
  for (let suffix = 1; suffix <= MAX_COLLISION_SUFFIX; suffix++) {
    const existing = localStorage.getItem(key);
    if (existing === null) {
      foundSlot = true;
      break;
    }
    try {
      const parsed = JSON.parse(existing) as Partial<SongFile> | null;
      if (parsed && typeof parsed === "object" && parsed.name === cleanName) {
        foundSlot = true;
        break;
      }
    } catch {
      // Keep malformed entries rather than replacing them.
    }
    key = `${baseKey}-${suffix}`;
  }
  if (!foundSlot) throw new Error("too many saved songs with the same slug");
  const keys = index();
  if (!keys.includes(key) && keys.length >= MAX_SAVED_SONGS) {
    throw new Error(`song library limit reached (${MAX_SAVED_SONGS} songs)`);
  }
  const stored = strudel.isUntrustedDraft() ? file : { ...file, trustedLocalStrudel: true };
  if (!mayPersistLocal()) throw new Error("Your Ditto sign-in has ended. Sign in again to save songs.");
  localStorage.setItem(key, JSON.stringify({...stored, localChatProject:chats.project()}));
  if (!keys.includes(key)) localStorage.setItem(INDEX_KEY, JSON.stringify([...keys, key]));
  store.setSongName(cleanName);
  return key;
}

export function listSongs(): SavedSong[] {
  return index()
    .map((key) => {
      try {
        const data = JSON.parse(localStorage.getItem(key) ?? "") as Partial<SongFile> | null;
        if (!data || typeof data !== "object" || Array.isArray(data)) return null;
        return {
          key,
          name: typeof data.name === "string" && data.name.trim() ? data.name.slice(0, MAX_SONG_NAME_CHARS) : key,
          bpm: typeof data.bpm === "number" && Number.isFinite(data.bpm) ? data.bpm : 120,
          tracks: Array.isArray(data.tracks) ? data.tracks.length : 0,
          timestamp: typeof data.timestamp === "number" && Number.isFinite(data.timestamp) ? data.timestamp : 0,
        };
      } catch {
        return null;
      }
    })
    .filter((s): s is SavedSong => s !== null)
    .sort((a, b) => b.timestamp - a.timestamp);
}

export async function loadSong(key: string, fromProducer = false): Promise<string> {
  if (!isValidSongKey(key)) throw new Error(`invalid song key "${key}"`);
  const raw = localStorage.getItem(key);
  if (!raw) throw new Error(`song "${key}" not found`);
  const file = JSON.parse(raw) as ProjectFile & { trustedLocalStrudel?: unknown; localChatProject?: string };
  const noAutoResume = file.trustedLocalStrudel !== true;
  const localChatProject = file.localChatProject ?? crypto.randomUUID();
  if (!file.localChatProject && mayPersistLocal() && localStorage.getItem(key) === raw) {
    localStorage.setItem(key, JSON.stringify({...file, localChatProject}));
  }
  const name = await importProject(file, "Untitled", { deferVisuals: true, noAutoResume, localChatProject, fromProducer });
  return `Loaded "${name}" (${Array.isArray(file.tracks) ? file.tracks.length : 0} tracks, ${file.bpm ?? "?"} BPM).`;
}

export function deleteSong(key: string): void {
  if (!isValidSongKey(key) || !mayPersistLocal()) return;
  localStorage.removeItem(key);
  try {
    const raw = JSON.parse(localStorage.getItem(INDEX_KEY) ?? "[]");
    if (Array.isArray(raw)) {
      localStorage.setItem(INDEX_KEY, JSON.stringify(sanitizeSongIndex(raw).filter((k) => k !== key)));
    }
  } catch {
    // Leave a malformed index untouched.
  }
}

// Bind the exact local save, not a title or a field supplied by a stranger.
// Moving a file or replacing its contents starts an independent conversation.
async function fileChatKey(path: string, json: string) {
  const bytes = new TextEncoder().encode(path + "\0" + json);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return "omnisynth.fileChat." + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

/** Save a copy wherever the person chooses. The open project keeps saving to its own file. */
export async function exportSongFile(): Promise<void> {
  const exported = exportProject(store.songName());
  const hadRecordings = Boolean(exported.audioTracks?.some((track) => track.clips.length));
  // Recordings stay in local IndexedDB and must not leak take IDs into saved copies.
  const { audioTracks: _recorded, ...copy } = exported;
  const json = JSON.stringify(copy, null, 2);
  const fileName = sanitizeSongFileName(store.songName()).slice(0, -5);
  const b = bridge();
  if (b) {
    const path = await b.files.saveJson(fileName, json, chats.project(), autosave.id());
    if (path) {
      store.showToast(hadRecordings ? "Copy saved. Your recordings stay in OmniSynth on this computer and are not in the file. Use Export to save them as audio." : `Copy saved to ${path}`);
    }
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

/** Whether another project can take this one's place without losing work. */
export async function mayReplaceProject(): Promise<boolean> {
  await autosave.flush();
  const { state } = autosave.current();
  if (state === "new" || state === "saved") return true;
  return typeof confirm === "function" && confirm(state === "failed"
    ? "This song could not be saved to its file. Replace it anyway? You can undo to return to it."
    : "Replace this project? You can undo to return to it.");
}

/** Open a project file the main process read, and keep saving to it. */
export async function openProjectFile(opened: OpenedProject, fromProducer = false): Promise<string> {
  const { json, path, fileName } = opened;
  const file = readProject(json);
  file.strudel ??= { code: "", selected: false };
  file.visuals ??= DEFAULT_VISUALS;
  // Files saved by earlier versions keep their chats in this list.
  const localChatProject = opened.chat ?? localStorage.getItem(await fileChatKey(path, json)) ?? crypto.randomUUID();
  return importProject(file, "Imported", { deferVisuals: true, noAutoResume: true, localChatProject, projectId: opened.id, file: { path, fileName }, fromProducer });
}

export async function importSongFile(): Promise<boolean> {
  const b = bridge();
  if (!b) {
    store.showToast("Song import is only available in the desktop app");
    return false;
  }
  try {
    // Before the chooser reads anything, so opening the current file again shows its latest edits.
    if (!(await mayReplaceProject())) return false;
    const picked = await b.files.openJson();
    if (!picked) return false;
    const rawFile = readProject(picked.json);
    // OmniSynth knows its own files by their chats. Anything else may come from a stranger,
    // so strip audioTracks to prevent foreign files from resolving local IndexedDB voice takes.
    const file = picked.chat ? rawFile : (() => { const { audioTracks: _recorded, ...rest } = rawFile; return rest; })();
    if (!picked.chat && projectContainsUntrustedCode(file) && typeof confirm === "function" &&
        !confirm("This file contains code. Playback and visuals will stay stopped until you run them. Open it?")) return false;
    // The browser reads a file but cannot save back to it, so the song is a new one.
    const name = picked.path ? await openProjectFile({ ...picked, json: picked.chat ? picked.json : JSON.stringify(file) })
      : await importProject({ ...file, visuals: file.visuals ?? DEFAULT_VISUALS, strudel: file.strudel ?? { code: "", selected: false } }, "Imported", { deferVisuals: true, noAutoResume: true });
    store.showToast(`Opened “${name}”`);
    return true;
  } catch (err) {
    store.showToast(`Could not open the project: ${err instanceof Error ? err.message : String(err)}`);
    return false;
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
