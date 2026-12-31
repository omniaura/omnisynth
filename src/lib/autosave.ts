import { createSignal } from "solid-js";
import type { ProjectSaveRequest, SavedProject } from "../../shared/ipc";
import { errorMessage } from "../../shared/errors";
import { onStudioClear, studio } from "./site";

/** The open project as text, leaving out the time so equal songs compare equal. */
export const contentOf = (project: object) => JSON.stringify({ ...project, timestamp: 0 });

export interface OpenProject {
  id: string;
  /** The file it is saved in, once it has one. */
  path: string | null;
  fileName: string | null;
  /** "new" has nothing to save yet. "off" means this window may not write project files. */
  state: "new" | "saving" | "saved" | "failed" | "off";
  error?: string;
}

interface Known extends Omit<OpenProject, "id"> { content: string | null }

export interface AutosaveHost {
  available(): boolean;
  /** Current project. `content` comes from contentOf. */
  capture(): { name: string; chat: string; content: string; empty: boolean };
  save(request: ProjectSaveRequest): Promise<SavedProject | null>;
  saveNow(request: ProjectSaveRequest): void;
  /** Which project to reopen next time. */
  remember(id: string): void;
  tell(message: string): void;
}

/** Short, because this is what a crash can cost: browser storage reaches the disk seconds later than a file does. */
const QUIET_MS = 400;
/** Someone who never pauses still gets saved this often. */
const LONGEST_MS = 2000;
const RETRY_MS = 15_000;

/**
 * Knows which project is open and keeps its file up to date.
 *
 * The id is part of every project-wide undo step, so undoing New or Open also
 * returns to the right file. Work is captured on this thread once per pause in
 * editing; the file is written in the main process, away from the audio.
 */
export function createAutosave(timing: { quiet?: number; longest?: number; retry?: number } = {}) {
  const { quiet = QUIET_MS, longest = LONGEST_MS, retry = RETRY_MS } = timing;
  const [id, writeId] = createSignal<string>(crypto.randomUUID());
  const [known, setKnown] = createSignal<ReadonlyMap<string, Known>>(new Map());
  let host: AutosaveHost | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let waitingSince = 0;
  /** What each unfinished save holds, so a flush does not send the same song twice. */
  const inFlight = new Map<string, { content: string; done: Promise<void> }>();

  const blank: Known = { path: null, fileName: null, state: "new", content: null };
  const about = (project: string) => known().get(project) ?? blank;
  const note = (project: string, change: Partial<Known>) => setKnown((all) => new Map(all).set(project, { ...(all.get(project) ?? blank), ...change }));

  function cancelTimer() {
    clearTimeout(timer);
    timer = undefined;
    waitingSince = 0;
  }

  function next(): { request: ProjectSaveRequest; content: string } | null {
    if (!host) return null;
    const { name, chat, content, empty } = host.capture();
    const project = id(), before = about(project);
    // An empty project gets a file with its first sound. One that has a file is saved even when emptied.
    if (content === before.content || (empty && !before.fileName)) {
      if (before.state === "saving" && !inFlight.has(project)) note(project, { state: before.fileName ? "saved" : "new" });
      return null;
    }
    // The first match is the project's own field: only the version and an escaped title come before it.
    const json = content.replace('"timestamp":0', `"timestamp":${Date.now()}`);
    return { content, request: { id: project, name, chat, json } };
  }

  async function write({ request, content }: NonNullable<ReturnType<typeof next>>): Promise<void> {
    const activeHost = host;
    if (!activeHost) return;
    const project = request.id;
    const current = () => host === activeHost && inFlight.get(project)?.content === content;
    try {
      const saved = await activeHost.save(request);
      if (!saved || !current()) return;
      const edited = project === id() && timer !== undefined;
      note(project, { path: saved.path, fileName: saved.fileName, content, state: edited ? "saving" : "saved", error: undefined });
      if (saved.forked) activeHost.tell(`Another app changed “${saved.forked}”. Your work now saves to “${saved.fileName}”.`);
    } catch (error) {
      if (!current()) return;
      const reason = errorMessage(error).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");
      if (about(project).state !== "failed") activeHost.tell(`Couldn’t save “${request.name}”. ${reason}`);
      note(project, { state: "failed", error: reason });
      // One timer for whichever project is open when it ends. Another that failed is tried again once it is back.
      retryTimer ??= setTimeout(() => { retryTimer = undefined; if (host === activeHost && about(id()).state === "failed") void flush(); }, retry);
    } finally {
      if (current()) inFlight.delete(project);
    }
  }

  /** Send every edit made so far. Resolves when the file is written, or when it failed. */
  function flush(): Promise<void> {
    cancelTimer();
    if (!host?.available()) return Promise.resolve();
    const pending = inFlight.get(id());
    const save = next();
    if (!save || save.content === pending?.content) return pending?.done ?? Promise.resolve();
    // Placed first, so the save can tell whether a newer one has replaced it.
    const entry = { content: save.content, done: Promise.resolve() };
    inFlight.set(id(), entry);
    entry.done = write(save);
    return entry.done;
  }

  /** Something changed. */
  function touch() {
    if (!host?.available()) return;
    const now = Date.now();
    if (timer === undefined) {
      waitingSince = now;
      if (about(id()).state !== "failed") note(id(), { state: about(id()).fileName ? "saving" : about(id()).state });
    }
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), Math.max(0, Math.min(quiet, waitingSince + longest - now)));
  }

  return {
    id, touch, flush,
    /** Follow undo and redo back to the project they belong to. */
    setId(value: string) { writeId(value); host?.remember(value); if (about(value).state === "failed") touch(); },
    /** Whether the song holds edits that its file does not. */
    ahead: (content: string) => about(id()).content !== content,
    connect(value: AutosaveHost) { host = value; },
    disconnect() {
      cancelTimer();
      clearTimeout(retryTimer);
      retryTimer = undefined;
      inFlight.clear();
      host = undefined;
    },
    clear() {
      cancelTimer();
      clearTimeout(retryTimer);
      retryTimer = undefined;
      inFlight.clear();
      host = undefined;
      setKnown(new Map());
      writeId(crypto.randomUUID());
    },
    /** A project was opened. Until it is edited, `content` is what is already saved elsewhere. */
    opened(project: string, content: string | null, file?: { path: string; fileName: string }) {
      writeId(project);
      note(project, { path: file?.path ?? null, fileName: file?.fileName ?? null, content, state: file ? "saved" : "new", error: undefined });
      host?.remember(project);
    },
    current(): OpenProject {
      const { content: _saved, ...about_ } = about(id());
      return { id: id(), ...about_, ...(host && !host.available() ? { state: "off" as const } : {}) };
    },
    /** The window is closing: write now rather than asking for it. */
    closing() {
      const waiting = timer !== undefined || inFlight.size > 0 || about(id()).state === "failed";
      cancelTimer();
      if (!waiting || !host?.available()) return;
      const save = next();
      if (!save) return;
      host.saveNow(save.request);
    },
  };
}

/** Over the network a save is a whole song, so it waits for a longer pause. The recovery slot covers the gap. */
export const autosave = createAutosave(studio ? { quiet: 1500, longest: 10_000 } : {});
onStudioClear(() => autosave.clear());
