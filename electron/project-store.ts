import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fchmodSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open as openFileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { errorMessage } from "../shared/errors.ts";
import type { OpenedProject, ProjectListing, ProjectPage, ProjectSaveRequest, ProjectVersion, SavedProject } from "../shared/ipc.ts";
import { EDITION_HANDLE_RE, MAX_EDITION_TITLE_CHARS, maxBytes, readProject } from "../shared/project.ts";
import { writeOutputFileAtomic } from "../cli/fs-safe.ts";
import { readRegularFileBounded } from "./ipc-guard.ts";

/**
 * Which file each open project is, and every write to one.
 *
 * The renderer names a project by id only. A path enters this file from a native
 * file dialog, or because the store created it in the projects folder.
 */

/** Where a project lives and what OmniSynth last wrote or read there. */
interface FileRecord {
  id: string;
  path: string;
  /** OmniSynth chose this name, so the file follows the song's title. */
  auto: boolean;
  /** The local Producer chats that belong to the project. */
  chat?: string;
  hash: string;
  mtimeMs: number;
  size: number;
  tracks: number;
  /** When the file was last copied to its earlier versions. */
  keptAt: number;
}

const ID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/;
const CHAT = /^(?:legacy|[0-9a-f-]{36})$/;
const VERSION = /^\d{10,16}$/;
/** The latest work of a project whose own file could not be written. */
const UNSAVED = "unsaved";
const EXTENSION = ".omnisynth";
const VERSION_EVERY_MS = 5 * 60_000;
const RECENT_VERSIONS = 20;
const MAX_VERSIONS = 60;
const MAX_RECORDS = 1000;
const MAX_LISTED = 500;
const MAX_PAGES = 5000;
const SHARE_ID = /^[A-Za-z0-9_-]{1,128}$/;

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const withoutTime = (json: string) => { const { timestamp: _saved, ...project } = JSON.parse(json); return JSON.stringify(project); };
const trackCount = (json: string) => { const project = readProject(json); return project.tracks.length + (project.audioTracks?.length ?? 0); };

/** A song title as a file name that macOS, Windows and Linux all accept. */
export function projectFileBase(title: unknown): string {
  const clean = (typeof title === "string" ? title : "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u061c\u2028-\u202e\u2066-\u2069]/g, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .trim().replace(/^[.\s]+/, "");
  const base = Array.from(clean).slice(0, 80).join("").replace(/[.\s]+$/, "") || "Untitled";
  return /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(base) ? `${base} song` : base;
}

function checkPage(value: unknown): ProjectPage {
  const page = value as ProjectPage;
  if (!page || typeof page.shareId !== "string" || !SHARE_ID.test(page.shareId) || typeof page.handle !== "string" || !EDITION_HANDLE_RE.test(page.handle) ||
      typeof page.title !== "string" || page.title.length > MAX_EDITION_TITLE_CHARS || !Number.isFinite(page.at) || typeof page.content !== "string" || page.content.length > 128 ||
      (page.revision !== undefined && !Number.isSafeInteger(page.revision))) {
    throw new Error("Unknown published page.");
  }
  return { shareId: page.shareId, handle: page.handle, title: page.title, at: page.at, content: page.content, ...(page.revision === undefined ? {} : { revision: page.revision }) };
}

export function createProjectStore(options: { dataDir: string; projectsDir: () => string | undefined; now?: () => number }) {
  const now = options.now ?? Date.now;
  const registry = join(options.dataDir, "project-files.json");
  const records = new Map<string, FileRecord>();
  const latest = new Map<string, number>();
  let sequence = 0;
  let queue: Promise<unknown> = Promise.resolve();

  try {
    const saved = JSON.parse(readRegularFileBounded(registry, 4 * 1024 * 1024).toString("utf8")) as FileRecord[];
    for (const item of saved) {
      if (ID.test(item?.id) && typeof item.path === "string" && typeof item.hash === "string") records.set(item.id, { ...item, keptAt: 0 });
    }
  } catch { /* First launch, or an unreadable list: files are found again when they are opened. */ }

  // By project id and apart from the files: a project can be published before it has one, and moving on to a new file keeps the page.
  const pagesFile = join(options.dataDir, "project-pages.json");
  const pages = new Map<string, ProjectPage>();
  try {
    const saved = JSON.parse(readRegularFileBounded(pagesFile, 8 * 1024 * 1024).toString("utf8")) as Array<[string, unknown]>;
    for (const [id, page] of saved) if (ID.test(id)) pages.set(id, checkPage(page));
  } catch { /* Nothing published from this computer yet, or an unreadable list. Ditto Files still has every page. */ }
  function writePages() {
    for (const id of [...pages.keys()].slice(0, Math.max(0, pages.size - MAX_PAGES))) pages.delete(id);
    writeOutputFileAtomic(pagesFile, JSON.stringify([...pages]), { mode: 0o600 });
  }

  function remember(record: FileRecord) {
    records.delete(record.id);
    for (const other of records.values()) if (other.path === record.path) records.delete(other.id);
    records.set(record.id, record);
    // Files that were only listed (no hash) go first: they are found again by listing.
    const oldest = [...records.values()].sort((a, b) => Number(a.hash !== "") - Number(b.hash !== ""));
    for (const { id } of oldest.slice(0, Math.max(0, records.size - MAX_RECORDS))) if (id !== record.id) records.delete(id);
    writeOutputFileAtomic(registry, JSON.stringify([...records.values()]), { mode: 0o600 });
  }

  const versionsDir = (id: string) => join(options.dataDir, "project-versions", id);
  function versionNames(id: string): string[] {
    try {
      return readdirSync(versionsDir(id)).filter((name) => name.endsWith(EXTENSION)).map((name) => name.slice(0, -EXTENSION.length))
        .filter((name) => VERSION.test(name)).sort((a, b) => Number(b) - Number(a));
    } catch { return []; }
  }
  const readVersionFile = (id: string, version: string) => readRegularFileBounded(join(versionsDir(id), version + EXTENSION), maxBytes, { noFollow: true }).toString("utf8");
  function writeVersionFile(id: string, version: string, json: string) {
    mkdirSync(versionsDir(id), { recursive: true, mode: 0o700 });
    writeOutputFileAtomic(join(versionsDir(id), version + EXTENSION), json, { mode: 0o600 });
  }

  function keepVersion(id: string, json: string) {
    const names = versionNames(id);
    if (names[0]) {
      try { if (withoutTime(readVersionFile(id, names[0])) === withoutTime(json)) return; } catch { /* Unreadable: keep this one too. */ }
    }
    writeVersionFile(id, String(Math.max(now(), Number(names[0] ?? 0) + 1)), json);
    // The newest ones all stay. Further back, one a day is enough.
    const days = new Set<string>();
    let kept = 0;
    for (const [index, name] of versionNames(id).entries()) {
      const day = new Date(Number(name)).toDateString();
      if (index < RECENT_VERSIONS || (!days.has(day) && kept < MAX_VERSIONS)) kept++;
      else rmSync(join(versionsDir(id), name + EXTENSION), { force: true });
      days.add(day);
    }
  }

  /** What is on disk where we last left the project: nothing, our own file, or someone else's change. */
  function onDisk(record: FileRecord): "missing" | "ours" | "changed" {
    let stat;
    try { stat = lstatSync(record.path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
      throw error;
    }
    if (!stat.isFile()) return "changed";
    if (stat.mtimeMs === record.mtimeMs && stat.size === record.size) return "ours";
    try { return digest(readRegularFileBounded(record.path, maxBytes, { noFollow: true }).toString("utf8")) === record.hash ? "ours" : "changed"; }
    catch { return "changed"; }
  }

  function freePath(directory: string, base: string, own?: string): string {
    for (let n = 1; ; n++) {
      const path = join(directory, (n === 1 ? base : `${base} ${n}`) + EXTENSION);
      // Changing only the capitals of a name finds the project's own file on macOS and Windows.
      if (!existsSync(path) || path.toLowerCase() === own?.toLowerCase()) return path;
    }
  }

  /** Under its real name. A linked folder or a Windows short name would make each song look like two. */
  function projectsFolder(): string | undefined {
    const directory = options.projectsDir();
    if (!directory) return undefined;
    try { return realpathSync.native(directory); } catch { return undefined; }
  }

  function newPath(title: string, json: string): string {
    const directory = projectsFolder();
    if (!directory) throw new Error("OmniSynth can’t reach your Music folder.");
    const base = projectFileBase(title);
    const same = join(directory, base + EXTENSION);
    // The song may already have been saved there by hand. Carry on in that file.
    try {
      if (![...records.values()].some((item) => item.path === same) &&
          withoutTime(readRegularFileBounded(same, maxBytes, { noFollow: true }).toString("utf8")) === withoutTime(json)) return same;
    } catch { /* No such file, or not this song. */ }
    return freePath(directory, base);
  }

  /** Decide where this save goes and protect what is there. The write itself comes after. */
  function prepare(request: ProjectSaveRequest, tracks: number) {
    const known = records.get(request.id);
    const state = known && onDisk(known);
    let forked: string | undefined;
    let record: Pick<FileRecord, "path" | "auto" | "keptAt">;
    if (!known || state === "changed") {
      // Never write over another program's change. Both copies stay.
      forked = known && basename(known.path);
      record = { path: newPath(request.name, request.json), auto: true, keptAt: 0 };
    } else {
      record = { path: known.path, auto: known.auto, keptAt: known.keptAt };
      if (!existsSync(dirname(record.path))) throw new Error(`The folder with “${basename(record.path)}” is not available.`);
      if (state === "ours") {
        if (now() - record.keptAt >= VERSION_EVERY_MS || tracks < known.tracks) {
          keepVersion(request.id, readRegularFileBounded(record.path, maxBytes, { noFollow: true }).toString("utf8"));
          record.keptAt = now();
        }
        const base = basename(record.path, EXTENSION), wanted = projectFileBase(request.name);
        if (record.auto && base !== wanted && base.replace(/ \d+$/, "") !== wanted) {
          const next = freePath(dirname(record.path), wanted, record.path);
          renameSync(record.path, next);
          record.path = next;
          remember({ ...known, ...record });
        }
      }
    }
    return { record, forked };
  }

  function finish(request: ProjectSaveRequest, tracks: number, prepared: ReturnType<typeof prepare>, temporary: string): SavedProject {
    const { record, forked } = prepared;
    renameSync(temporary, record.path);
    const { mtimeMs, size } = statSync(record.path);
    remember({ ...record, id: request.id, chat: request.chat, hash: digest(request.json), mtimeMs, size, tracks });
    rmSync(join(versionsDir(request.id), UNSAVED + EXTENSION), { force: true });
    return { path: record.path, fileName: basename(record.path), savedAt: now(), ...(forked ? { forked } : {}) };
  }

  const CREATE = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  const mode = (path: string) => { try { return statSync(path).mode & 0o777; } catch { return 0o600; } };
  // Beside the project, because a rename is only atomic on one disk. One fixed name, so a crash leaves at most one behind.
  const temporaryFor = (path: string, id: string, now = false) => {
    const temporary = join(dirname(path), `.${id}${now ? ".now" : ""}.omnisynth-saving`);
    rmSync(temporary, { force: true });
    return temporary;
  };

  /** The project's own file is out of reach, so keep the work beside its versions. */
  function rescue(request: ProjectSaveRequest, error: unknown): never {
    try { writeVersionFile(request.id, UNSAVED, request.json); } catch { /* The first error says more. */ }
    throw error instanceof Error ? error : new Error(errorMessage(error));
  }

  function check(value: unknown): ProjectSaveRequest {
    const request = value as ProjectSaveRequest;
    if (!request || typeof request.id !== "string" || !ID.test(request.id)) throw new Error("Unknown project.");
    if (typeof request.name !== "string" || typeof request.json !== "string") throw new Error("A project needs a name and its song.");
    if (Buffer.byteLength(request.json) > maxBytes) throw new Error("This song is larger than 16 MB, the most a project file can hold.");
    return { id: request.id, name: request.name, json: request.json, chat: typeof request.chat === "string" && CHAT.test(request.chat) ? request.chat : undefined };
  }

  /** Save in the background. A newer save of the same project replaces one that has not finished. */
  function save(value: unknown): Promise<SavedProject | null> {
    const request = check(value);
    const turn = ++sequence;
    latest.set(request.id, turn);
    const work = async (): Promise<SavedProject | null> => {
      const replaced = () => latest.get(request.id) !== turn;
      if (replaced()) return null;
      let temporary: string | undefined;
      try {
        const tracks = trackCount(request.json);
        let prepared = prepare(request, tracks);
        for (;;) {
          temporary = temporaryFor(prepared.record.path, request.id);
          const file = await openFileHandle(temporary, CREATE, 0o600);
          try {
            await file.writeFile(request.json);
            await file.chmod(mode(prepared.record.path));
            await file.sync();
          } finally { await file.close(); }
          if (replaced()) { rmSync(temporary, { force: true }); return null; }
          // During the write, another song or program may have put a file there. Decide again; nothing can come between this and the rename.
          prepared = prepare(request, tracks);
          if (dirname(prepared.record.path) === dirname(temporary)) return finish(request, tracks, prepared, temporary);
          rmSync(temporary, { force: true });
        }
      } catch (error) {
        if (temporary) rmSync(temporary, { force: true });
        return rescue(request, error);
      }
    };
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  }

  /** Save before the window closes. Any save still in the background gives way to this one. */
  function saveNow(value: unknown): SavedProject {
    const request = check(value);
    latest.set(request.id, ++sequence);
    let temporary: string | undefined;
    try {
      const tracks = trackCount(request.json);
      const prepared = prepare(request, tracks);
      temporary = temporaryFor(prepared.record.path, request.id, true);
      const file = openSync(temporary, CREATE, 0o600);
      try { writeFileSync(file, request.json); fchmodSync(file, mode(prepared.record.path)); fsyncSync(file); } finally { closeSync(file); }
      return finish(request, tracks, prepared, temporary);
    } catch (error) {
      if (temporary) rmSync(temporary, { force: true });
      return rescue(request, error);
    }
  }

  /** Open a file the person picked. Its id and chats return only if it is still what OmniSynth last saw. */
  function openPath(picked: string): OpenedProject {
    const path = realpathSync.native(picked);
    const json = readRegularFileBounded(path, maxBytes).toString("utf8");
    const tracks = trackCount(json);
    const { mtimeMs, size } = statSync(path);
    const known = [...records.values()].find((item) => item.path === path);
    const hash = digest(json);
    const same = known?.hash === hash;
    const record: FileRecord = {
      id: known?.id ?? randomUUID(), path, auto: known?.auto ?? false, chat: same ? known.chat : undefined,
      hash, mtimeMs, size, tracks, keptAt: 0,
    };
    remember(record);
    return { id: record.id, path, fileName: basename(path), json, ...(record.chat ? { chat: record.chat } : {}) };
  }

  function recordFor(id: unknown): FileRecord {
    const record = typeof id === "string" ? records.get(id) : undefined;
    if (!record) throw new Error("That project is no longer in the list.");
    return record;
  }

  return {
    save,
    saveNow,
    openPath,
    open: (id: unknown): OpenedProject => openPath(recordFor(id).path),

    /** A copy was written to a chosen file. Reopening it brings the same chats back. */
    noteCopy(picked: string, chat: unknown) {
      const path = realpathSync.native(picked);
      const replaced = [...records.values()].find((item) => item.path === path);
      const own = typeof chat === "string" && CHAT.test(chat) ? chat : undefined;
      const opened = openPath(picked);
      remember({ ...recordFor(opened.id), chat: own });
      // Written over another project's file: that project's page must not pass to this song.
      if (replaced && (replaced.chat !== own || replaced.hash !== recordFor(opened.id).hash) && pages.delete(replaced.id)) writePages();
    },

    /** Projects in the projects folder and any opened from elsewhere, newest first. */
    list(): ProjectListing[] {
      const paths = new Set([...records.values()].map((record) => record.path));
      try {
        const root = projectsFolder();
        if (root) for (const name of readdirSync(root)) if (/\.omnisynth(?:\.json)?$/i.test(name) && !name.startsWith(".")) paths.add(join(root, name));
      } catch { /* The folder went away; the others still show. */ }
      const found = [...paths].flatMap((path) => {
        try {
          const stat = lstatSync(path);
          return stat.isFile() ? [{ path, modifiedAt: stat.mtimeMs, size: stat.size }] : [];
        } catch { return []; }
      }).sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, MAX_LISTED);
      return found.map(({ path, modifiedAt, size }) => {
        let record = [...records.values()].find((item) => item.path === path);
        if (!record) {
          // An empty hash matches nothing, so opening it reads the file afresh.
          record = { id: randomUUID(), path, auto: false, hash: "", mtimeMs: 0, size, tracks: 0, keptAt: 0 };
          records.set(record.id, record);
        }
        return { id: record.id, fileName: basename(path), folder: dirname(path), modifiedAt };
      });
    },

    page(id: unknown): ProjectPage | null {
      if (typeof id !== "string" || !ID.test(id)) throw new Error("Unknown project.");
      return pages.get(id) ?? null;
    },

    setPage(id: unknown, page: unknown) {
      if (typeof id !== "string" || !ID.test(id)) throw new Error("Unknown project.");
      const checked = checkPage(page);
      pages.delete(id);
      pages.set(id, checked);
      writePages();
    },

    pageIds: () => [...pages.values()].map((page) => page.shareId),

    /** The page was taken down. */
    forgetPage(shareId: string) {
      const gone = [...pages].filter(([, page]) => page.shareId === shareId);
      for (const [id] of gone) pages.delete(id);
      if (gone.length) writePages();
    },

    versions(id: unknown): ProjectVersion[] {
      if (typeof id !== "string" || !ID.test(id)) throw new Error("Unknown project.");
      const found: ProjectVersion[] = [];
      const add = (version: string, savedAt: number) => {
        try {
          const project = readProject(readVersionFile(id, version));
          found.push({ version, savedAt, name: typeof project.name === "string" ? project.name.slice(0, 200) : "Untitled", tracks: project.tracks.length + (project.audioTracks?.length ?? 0) });
        } catch { /* Skip a version that can't be read. */ }
      };
      const unsaved = join(versionsDir(id), UNSAVED + EXTENSION);
      if (existsSync(unsaved)) add(UNSAVED, statSync(unsaved).mtimeMs);
      for (const version of versionNames(id)) add(version, Number(version));
      return found;
    },

    /** Read an earlier version, keeping the current one so going back is also undoable later. */
    version(id: unknown, version: unknown): string {
      if (typeof id !== "string" || !ID.test(id)) throw new Error("Unknown project.");
      if (typeof version !== "string" || (version !== UNSAVED && !VERSION.test(version))) throw new Error("Unknown version.");
      const json = readVersionFile(id, version);
      const record = records.get(id);
      if (record && onDisk(record) === "ours") keepVersion(id, readRegularFileBounded(record.path, maxBytes, { noFollow: true }).toString("utf8"));
      return json;
    },
  };
}
