import { createHash, randomBytes, randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { open as openFileHandle } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { errorMessage } from "../shared/errors.ts";
import type { OpenedProject, ProjectListing, ProjectPage, ProjectSaveRequest, ProjectVersion, SavedProject } from "../shared/ipc.ts";
import { assertBoundedJsonValue } from "../shared/loops.ts";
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
const MAX_PENDING_SAVE_PROJECTS = 8;
const MAX_PENDING_SAVE_BYTES = 32 * 1024 * 1024;
const MAX_VERSION_META_CACHE = 500;
const MAX_VERSIONS_SCAN_BYTES = 64 * 1024 * 1024;
const MAX_FREE_PATH_ATTEMPTS = 10_000;
const MAX_PROJECT_NAME_CHARS = 4096;
const SHARE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const WINDOWS_RESERVED_BASE_RE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b2\u00b3\u00b9]|lpt[0-9\u00b2\u00b3\u00b9])(?:\.|$)/i;

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const withoutTime = (json: string) => {
  const parsed: unknown = JSON.parse(json);
  assertBoundedJsonValue(parsed, maxBytes);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Expected a project object.");
  const { timestamp: _saved, ...project } = parsed as Record<string, unknown>;
  return JSON.stringify(project);
};
const trackCount = (json: string) => { const project = readProject(json); return project.tracks.length + (project.audioTracks?.length ?? 0); };

/** A song title as a file name that macOS, Windows and Linux all accept. */
export function projectFileBase(title: unknown): string {
  const clean = (typeof title === "string" ? title.slice(0, MAX_PROJECT_NAME_CHARS) : "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u061c\u2028-\u202e\u2066-\u2069]/g, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .trim().replace(/^[.\s]+/, "");
  const base = Array.from(clean).slice(0, 80).join("").replace(/[.\s]+$/, "") || "Untitled";
  return WINDOWS_RESERVED_BASE_RE.test(base) ? base.replace(/^([^.]+)/, "$1 song") : base;
}

function checkPage(value: unknown): ProjectPage {
  const page = value as ProjectPage;
  if (!page || typeof page.shareId !== "string" || !SHARE_ID.test(page.shareId) || typeof page.handle !== "string" || !EDITION_HANDLE_RE.test(page.handle) ||
      typeof page.title !== "string" || page.title.length > MAX_EDITION_TITLE_CHARS || !Number.isFinite(page.at) || typeof page.content !== "string" || page.content.length > 128 ||
      (page.revision !== undefined && (!Number.isSafeInteger(page.revision) || page.revision < 1))) {
    throw new Error("Unknown published page.");
  }
  return { shareId: page.shareId, handle: page.handle, title: page.title, at: page.at, content: page.content, ...(page.revision === undefined ? {} : { revision: page.revision }) };
}

function pathExistsNoFollow(target: string): boolean {
  try {
    lstatSync(target);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

function assertNotSymlinkTarget(target: string): void {
  let st;
  try {
    st = lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (st.isSymbolicLink()) throw new Error(`${basename(target)}: symlinks are not allowed`);
  if (!st.isFile()) throw new Error(`${basename(target)}: not a regular file`);
}

function assertCanonicalParentDir(target: string): void {
  const parent = dirname(target);
  const st = lstatSync(parent);
  if (st.isSymbolicLink()) throw new Error(`${basename(target)}: symlinked ancestor directory is not allowed`);
  if (!st.isDirectory()) throw new Error(`The folder with “${basename(target)}” is not available.`);
  const realParent = realpathSync.native(parent);
  const fold = process.platform === "win32" || process.platform === "darwin";
  const normParent = fold ? parent.toLowerCase() : parent;
  const normReal = fold ? realParent.toLowerCase() : realParent;
  if (normReal !== normParent) {
    throw new Error(`${basename(target)}: symlinked ancestor directory is not allowed`);
  }
}

function assertCanonicalRegularFile(picked: string): string {
  const pre = lstatSync(picked);
  if (pre.isSymbolicLink()) throw new Error(`${basename(picked)}: symlinks are not allowed`);
  if (!pre.isFile()) throw new Error(`${basename(picked)}: not a regular file`);
  const realParent = realpathSync.native(dirname(picked));
  const candidate = join(realParent, basename(picked));
  const mid = lstatSync(candidate);
  if (mid.isSymbolicLink()) throw new Error(`${basename(candidate)}: symlinks are not allowed`);
  if (!mid.isFile()) throw new Error(`${basename(candidate)}: not a regular file`);
  const resolved = realpathSync.native(candidate);
  const fold = process.platform === "win32" || process.platform === "darwin";
  const normParent = fold ? realParent.toLowerCase() : realParent;
  const normResolvedParent = fold ? dirname(resolved).toLowerCase() : dirname(resolved);
  if (normResolvedParent !== normParent) throw new Error(`${basename(picked)}: symlinks are not allowed`);
  const post = lstatSync(resolved);
  if (post.isSymbolicLink()) throw new Error(`${basename(resolved)}: symlinks are not allowed`);
  if (!post.isFile()) throw new Error(`${basename(resolved)}: not a regular file`);
  return resolved;
}

export function createProjectStore(options: { dataDir: string; projectsDir: () => string | undefined; now?: () => number }) {
  const now = options.now ?? Date.now;
  const registry = join(options.dataDir, "project-files.json");
  const records = new Map<string, FileRecord>();
  const latest = new Map<string, number>();
  const pendingById = new Map<
    string,
    {
      request: ProjectSaveRequest;
      bytes: number;
      turn: number;
      resolve: (value: SavedProject | null) => void;
      reject: (reason: unknown) => void;
    }
  >();
  let pendingBytes = 0;
  let activeSaveId: string | null = null;
  let draining = false;
  let sequence = 0;
  const versionMetaCache = new Map<
    string,
    { dev: bigint; ino: bigint; ctimeNs: bigint; mtimeNs: bigint; size: bigint; name: string; tracks: number }
  >();

  try {
    const saved: unknown = JSON.parse(readRegularFileBounded(registry, 4 * 1024 * 1024, { noFollow: true, noFollowAncestors: true }).toString("utf8"));
    if (Array.isArray(saved)) {
      for (const raw of saved) {
        if (records.size >= MAX_RECORDS) break;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const item = raw as Partial<FileRecord>;
        if (typeof item.id !== "string" || !ID.test(item.id) || typeof item.path !== "string" || !item.path || typeof item.hash !== "string") continue;
        records.set(item.id, {
          id: item.id,
          path: item.path,
          auto: item.auto === true,
          chat: typeof item.chat === "string" && CHAT.test(item.chat) ? item.chat : undefined,
          hash: item.hash,
          mtimeMs: typeof item.mtimeMs === "number" && Number.isFinite(item.mtimeMs) && item.mtimeMs >= 0 ? item.mtimeMs : 0,
          size: typeof item.size === "number" && Number.isFinite(item.size) && item.size >= 0 ? item.size : 0,
          tracks: typeof item.tracks === "number" && Number.isSafeInteger(item.tracks) && item.tracks >= 0 ? item.tracks : 0,
          keptAt: 0,
        });
      }
    }
  } catch { /* First launch, or an unreadable list: files are found again when they are opened. */ }

  // By project id and apart from the files: a project can be published before it has one, and moving on to a new file keeps the page.
  const pagesFile = join(options.dataDir, "project-pages.json");
  const pages = new Map<string, ProjectPage>();
  try {
    const saved: unknown = JSON.parse(readRegularFileBounded(pagesFile, 8 * 1024 * 1024, { noFollow: true, noFollowAncestors: true }).toString("utf8"));
    if (Array.isArray(saved)) {
      for (const entry of saved) {
        if (pages.size >= MAX_PAGES) break;
        if (!Array.isArray(entry) || entry.length < 2) continue;
        const [id, page] = entry;
        if (typeof id !== "string" || !ID.test(id)) continue;
        try { pages.set(id, checkPage(page)); } catch { /* Skip corrupted entry without dropping valid pages. */ }
      }
    }
  } catch { /* Nothing published from this computer yet, or an unreadable list. Ditto Files still has every page. */ }
  function writePages() {
    for (const id of [...pages.keys()].slice(0, Math.max(0, pages.size - MAX_PAGES))) pages.delete(id);
    writeOutputFileAtomic(pagesFile, JSON.stringify([...pages]), { mode: 0o600, baseDir: options.dataDir });
  }

  function evictRecords(keep?: Set<string>) {
    if (records.size <= MAX_RECORDS) return;
    // Files that were only listed (no hash) go first: they are found again by listing.
    const oldest = [...records.values()].sort((a, b) => Number(a.hash !== "") - Number(b.hash !== ""));
    let excess = records.size - MAX_RECORDS;
    for (const { id } of oldest) {
      if (excess <= 0) break;
      if (keep?.has(id)) continue;
      records.delete(id);
      excess--;
    }
  }

  function remember(record: FileRecord) {
    records.delete(record.id);
    for (const other of records.values()) if (other.path === record.path) records.delete(other.id);
    records.set(record.id, record);
    evictRecords(new Set([record.id]));
    writeOutputFileAtomic(registry, JSON.stringify([...records.values()]), { mode: 0o600, baseDir: options.dataDir });
  }

  const versionsRoot = () => join(options.dataDir, "project-versions");
  const versionsDir = (id: string) => join(versionsRoot(), id);
  function assertSafeVersionsDir(id: string, create = false): string {
    if (!ID.test(id)) throw new Error("Unknown project.");
    const absData = resolve(options.dataDir);
    const rootDir = versionsRoot();
    const dir = versionsDir(id);
    for (const segment of [rootDir, dir]) {
      const rel = relative(absData, resolve(segment));
      if (!rel || rel === "." || rel === ".." || rel.startsWith(`..${sep}`)) {
        throw new Error("Project versions directory is outside dataDir.");
      }
      let st;
      try {
        st = lstatSync(segment);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          if (!create) throw error;
          mkdirSync(segment, { mode: 0o700 });
          st = lstatSync(segment);
        } else {
          throw error;
        }
      }
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new Error("Project versions directory is invalid.");
      }
    }
    const realData = realpathSync.native(absData);
    const realDir = realpathSync.native(dir);
    const fold = process.platform === "win32" || process.platform === "darwin";
    const normData = fold ? realData.toLowerCase() : realData;
    const normDir = fold ? realDir.toLowerCase() : realDir;
    const prefix = normData.endsWith(sep) ? normData : `${normData}${sep}`;
    if (!normDir.startsWith(prefix)) throw new Error("Project versions directory escaped dataDir.");
    return dir;
  }
  function removeVersionFileSafe(id: string, name: string): void {
    versionMetaCache.delete(`${id}:${name}`);
    try {
      const dir = assertSafeVersionsDir(id, false);
      const target = join(dir, name + EXTENSION);
      const st = lstatSync(target);
      if (st.isFile() && !st.isSymbolicLink()) rmSync(target, { force: true });
    } catch { /* Missing or unsafe: never unlink through a symlink. */ }
  }
  function versionNames(id: string): string[] {
    try {
      const dir = assertSafeVersionsDir(id, false);
      return readdirSync(dir).filter((name) => name.endsWith(EXTENSION)).map((name) => name.slice(0, -EXTENSION.length))
        .filter((name) => VERSION.test(name)).sort((a, b) => Number(b) - Number(a));
    } catch { return []; }
  }
  const readVersionFile = (id: string, version: string) => {
    const dir = assertSafeVersionsDir(id, false);
    return readRegularFileBounded(join(dir, version + EXTENSION), maxBytes, { noFollow: true, noFollowAncestors: true }).toString("utf8");
  };
  function writeVersionFile(id: string, version: string, json: string) {
    versionMetaCache.delete(`${id}:${version}`);
    const dir = assertSafeVersionsDir(id, true);
    writeOutputFileAtomic(join(dir, version + EXTENSION), json, { mode: 0o600, baseDir: options.dataDir });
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
      else removeVersionFileSafe(id, name);
      days.add(day);
    }
  }

  /** What is on disk where we last left the project: nothing, our own file, or someone else's change. */
  function onDisk(record: FileRecord): "missing" | "ours" | "changed" {
    try {
      assertCanonicalParentDir(record.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
      throw error;
    }
    let stat;
    try { stat = lstatSync(record.path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
      throw error;
    }
    if (!stat.isFile()) return "changed";
    if (stat.mtimeMs === record.mtimeMs && stat.size === record.size) return "ours";
    try { return digest(readRegularFileBounded(record.path, maxBytes, { noFollow: true, noFollowAncestors: true }).toString("utf8")) === record.hash ? "ours" : "changed"; }
    catch { return "changed"; }
  }

  function freePath(directory: string, base: string, own?: string): string {
    const fold = process.platform === "win32" || process.platform === "darwin";
    for (let n = 1; n <= MAX_FREE_PATH_ATTEMPTS; n++) {
      const path = join(directory, (n === 1 ? base : `${base} ${n}`) + EXTENSION);
      // Changing only the capitals of a name finds the project's own file on macOS and Windows.
      const isOwn = own !== undefined && (fold ? path.toLowerCase() === own.toLowerCase() : path === own);
      if (!pathExistsNoFollow(path)) return path;
      if (isOwn) {
        try {
          if (lstatSync(path).isFile()) return path;
        } catch { /* Treat as occupied. */ }
      }
    }
    throw new Error("Could not find a free file name for this project.");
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
          withoutTime(readRegularFileBounded(same, maxBytes, { noFollow: true, noFollowAncestors: true }).toString("utf8")) === withoutTime(json)) return same;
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
      try {
        assertCanonicalParentDir(record.path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw new Error(`The folder with “${basename(record.path)}” is not available.`);
        }
        throw error;
      }
      if (state === "ours") {
        if (now() - record.keptAt >= VERSION_EVERY_MS || tracks < known.tracks) {
          keepVersion(request.id, readRegularFileBounded(record.path, maxBytes, { noFollow: true, noFollowAncestors: true }).toString("utf8"));
          record.keptAt = now();
        }
        const base = basename(record.path, EXTENSION), wanted = projectFileBase(request.name);
        if (record.auto && base !== wanted && base.replace(/ \d+$/, "") !== wanted) {
          const next = freePath(dirname(record.path), wanted, record.path);
          assertCanonicalParentDir(record.path);
          assertNotSymlinkTarget(record.path);
          assertNotSymlinkTarget(next);
          renameSync(record.path, next);
          record.path = next;
          remember({ ...known, ...record });
        }
      }
    }
    return { record, forked };
  }

  interface TempIdentity {
    dev: bigint;
    ino: bigint;
  }

  function assertTempIdentity(temporary: string, identity: TempIdentity): void {
    const tempStat = lstatSync(temporary, { bigint: true });
    if (!tempStat.isFile() || tempStat.dev !== identity.dev || tempStat.ino !== identity.ino) {
      throw new Error("Temporary save file was replaced before commit.");
    }
  }

  function removeTempSafe(temporary: string, identity?: TempIdentity): void {
    try {
      if (identity) {
        const tempStat = lstatSync(temporary, { bigint: true });
        if (!tempStat.isFile() || tempStat.dev !== identity.dev || tempStat.ino !== identity.ino) return;
      }
      rmSync(temporary, { force: true });
    } catch { /* Best-effort cleanup of temp file. */ }
  }

  function finish(request: ProjectSaveRequest, tracks: number, prepared: ReturnType<typeof prepare>, temporary: string, identity: TempIdentity): SavedProject {
    const { record, forked } = prepared;
    assertCanonicalParentDir(record.path);
    assertNotSymlinkTarget(record.path);
    assertTempIdentity(temporary, identity);
    renameSync(temporary, record.path);
    const stat = lstatSync(record.path);
    if (!stat.isFile()) throw new Error(`${basename(record.path)}: not a regular file`);
    const { mtimeMs, size } = stat;
    remember({ ...record, id: request.id, chat: request.chat, hash: digest(request.json), mtimeMs, size, tracks });
    removeVersionFileSafe(request.id, UNSAVED);
    cleanupOrphanTemps(dirname(record.path), request.id);
    return { path: record.path, fileName: basename(record.path), savedAt: now(), ...(forked ? { forked } : {}) };
  }

  const isProcessAlive = (pid: number): boolean => {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    if (pid === process.pid) return true;
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  };

  /** Best-effort removal of orphaned temp files left behind by crashed processes for this project id. */
  const cleanupOrphanTemps = (dir: string, id: string): void => {
    const prefix = `.${id}.`;
    const suffix = ".omnisynth-saving";
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    let removed = 0;
    for (const entry of entries) {
      if (removed >= 32) break;
      if (!entry.startsWith(prefix) || !entry.endsWith(suffix)) continue;
      const body = entry.slice(prefix.length, -suffix.length);
      const match = /^(?:now\.)?(\d+)\.[0-9a-f]{16}$/.exec(body);
      if (!match) continue;
      const pid = Number(match[1]);
      if (isProcessAlive(pid)) continue;
      const candidate = join(dir, entry);
      try {
        const st = lstatSync(candidate);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        rmSync(candidate, { force: true });
        removed++;
      } catch {
        /* best-effort cleanup */
      }
    }
  };

  const CREATE = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  const mode = (path: string) => {
    try {
      const st = lstatSync(path);
      return st.isFile() ? (st.mode & 0o666) : 0o600;
    } catch { return 0o600; }
  };
  // Beside the project, because a rename is only atomic on one disk. Unpredictable name + O_EXCL|O_NOFOLLOW prevents pre-creation/swap races.
  const temporaryFor = (path: string, id: string, now = false) => {
    assertCanonicalParentDir(path);
    const nonce = randomBytes(8).toString("hex");
    return join(dirname(path), `.${id}${now ? ".now" : ""}.${process.pid}.${nonce}.omnisynth-saving`);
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
    if (request.name.length > MAX_PROJECT_NAME_CHARS) throw new Error("Project name is too long.");
    if (Buffer.byteLength(request.json) > maxBytes) throw new Error("This song is larger than 16 MB, the most a project file can hold.");
    return { id: request.id, name: request.name, json: request.json, chat: typeof request.chat === "string" && CHAT.test(request.chat) ? request.chat : undefined };
  }

  async function executeSave(request: ProjectSaveRequest, turn: number): Promise<SavedProject | null> {
    const replaced = () => latest.get(request.id) !== turn;
    if (replaced()) return null;
    // Validate before entering rescue() so malformed or non-project payloads are never persisted as unsaved versions.
    const tracks = trackCount(request.json);
    let temporary: string | undefined;
    let tempIdentity: TempIdentity | undefined;
    try {
      let prepared = prepare(request, tracks);
      for (;;) {
        temporary = temporaryFor(prepared.record.path, request.id);
        tempIdentity = undefined;
        const file = await openFileHandle(temporary, CREATE, 0o600);
        try {
          const st = await file.stat({ bigint: true });
          tempIdentity = { dev: st.dev, ino: st.ino };
          await file.writeFile(request.json);
          await file.chmod(mode(prepared.record.path));
          await file.sync();
        } finally { await file.close(); }
        if (replaced()) { removeTempSafe(temporary, tempIdentity); return null; }
        // During the write, another song or program may have put a file there. Decide again; nothing can come between this and the rename.
        prepared = prepare(request, tracks);
        if (dirname(prepared.record.path) === dirname(temporary)) return finish(request, tracks, prepared, temporary, tempIdentity);
        removeTempSafe(temporary, tempIdentity);
      }
    } catch (error) {
      if (temporary) removeTempSafe(temporary, tempIdentity);
      return rescue(request, error);
    }
  }

  async function drainSaves(): Promise<void> {
    try {
      while (pendingById.size > 0) {
        const firstKey = pendingById.keys().next().value;
        if (firstKey === undefined) break;
        const entry = pendingById.get(firstKey)!;
        pendingById.delete(firstKey);
        pendingBytes = Math.max(0, pendingBytes - entry.bytes);
        activeSaveId = entry.request.id;
        try {
          entry.resolve(await executeSave(entry.request, entry.turn));
        } catch (error) {
          entry.reject(error);
        } finally {
          activeSaveId = null;
          if (!pendingById.has(entry.request.id) && latest.get(entry.request.id) === entry.turn) {
            latest.delete(entry.request.id);
          }
        }
      }
    } finally {
      draining = false;
      if (pendingById.size > 0) {
        draining = true;
        void Promise.resolve().then(drainSaves);
      }
    }
  }

  /** Save in the background. A newer save of the same project immediately supersedes one still waiting. */
  function save(value: unknown): Promise<SavedProject | null> {
    const request = check(value);
    const bytes = Buffer.byteLength(request.json);
    const prev = pendingById.get(request.id);
    const nextBytes = pendingBytes - (prev?.bytes ?? 0) + bytes;
    if ((!prev && pendingById.size >= MAX_PENDING_SAVE_PROJECTS) || nextBytes > MAX_PENDING_SAVE_BYTES) {
      throw new Error("Too many saves are waiting.");
    }
    const turn = ++sequence;
    latest.set(request.id, turn);
    if (prev) {
      pendingById.delete(request.id);
      pendingBytes = Math.max(0, pendingBytes - prev.bytes);
      prev.resolve(null);
    }
    return new Promise<SavedProject | null>((resolve, reject) => {
      pendingById.set(request.id, { request, bytes, turn, resolve, reject });
      pendingBytes += bytes;
      if (!draining) {
        draining = true;
        void Promise.resolve().then(drainSaves);
      }
    });
  }

  /** Save before the window closes. Any save still in the background gives way to this one. */
  function saveNow(value: unknown): SavedProject {
    const request = check(value);
    const tracks = trackCount(request.json);
    const prev = pendingById.get(request.id);
    if (prev) {
      pendingById.delete(request.id);
      pendingBytes = Math.max(0, pendingBytes - prev.bytes);
      prev.resolve(null);
    }
    const turn = ++sequence;
    if (activeSaveId === request.id) {
      latest.set(request.id, turn);
    } else {
      latest.delete(request.id);
    }
    let temporary: string | undefined;
    let tempIdentity: TempIdentity | undefined;
    try {
      const prepared = prepare(request, tracks);
      temporary = temporaryFor(prepared.record.path, request.id, true);
      const file = openSync(temporary, CREATE, 0o600);
      try {
        const st = fstatSync(file, { bigint: true });
        tempIdentity = { dev: st.dev, ino: st.ino };
        writeFileSync(file, request.json);
        fchmodSync(file, mode(prepared.record.path));
        fsyncSync(file);
      } finally { closeSync(file); }
      return finish(request, tracks, prepared, temporary, tempIdentity);
    } catch (error) {
      if (temporary) removeTempSafe(temporary, tempIdentity);
      return rescue(request, error);
    }
  }

  /** Open a file the person picked. Its id and chats return only if it is still what OmniSynth last saw. */
  function openPath(picked: string): OpenedProject {
    const path = assertCanonicalRegularFile(picked);
    const json = readRegularFileBounded(path, maxBytes, { noFollow: true, noFollowAncestors: true }).toString("utf8");
    const tracks = trackCount(json);
    const stat = lstatSync(path);
    if (!stat.isFile()) throw new Error(`${basename(path)}: not a regular file`);
    const { mtimeMs, size } = stat;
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
    open(id: unknown): OpenedProject {
      const record = recordFor(id);
      assertCanonicalParentDir(record.path);
      return openPath(record.path);
    },

    /** A copy of the open project was written to a chosen file. Reopening it brings the same chats back. */
    noteCopy(picked: string, chat: unknown, open: unknown) {
      const path = assertCanonicalRegularFile(picked);
      const replaced = [...records.values()].find((item) => item.path === path);
      const own = typeof chat === "string" && CHAT.test(chat) ? chat : undefined;
      const opened = openPath(picked);
      remember({ ...recordFor(opened.id), chat: own });
      // Written over another project's file: that project's page must not pass to this song.
      if (replaced && replaced.id !== open && pages.delete(replaced.id)) writePages();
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
          assertCanonicalParentDir(path);
          const stat = lstatSync(path);
          return stat.isFile() ? [{ path, modifiedAt: stat.mtimeMs, size: stat.size }] : [];
        } catch { return []; }
      }).sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, MAX_LISTED);
      const listedIds = new Set<string>();
      const out = found.map(({ path, modifiedAt, size }) => {
        let record = [...records.values()].find((item) => item.path === path);
        if (!record) {
          // An empty hash matches nothing, so opening it reads the file afresh.
          record = { id: randomUUID(), path, auto: false, hash: "", mtimeMs: 0, size, tracks: 0, keptAt: 0 };
          records.set(record.id, record);
        }
        listedIds.add(record.id);
        return { id: record.id, fileName: basename(path), folder: dirname(path), modifiedAt };
      });
      evictRecords(listedIds);
      return out;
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
      let scannedBytes = 0;
      const add = (dir: string, version: string, savedAt: number) => {
        try {
          const filePath = join(dir, version + EXTENSION);
          const st = lstatSync(filePath, { bigint: true });
          const sizeBytes = Number(st.size);
          if (st.isSymbolicLink() || !st.isFile() || sizeBytes > maxBytes) return;
          const cacheKey = `${id}:${version}`;
          const cached = versionMetaCache.get(cacheKey);
          if (
            cached &&
            cached.dev === st.dev &&
            cached.ino === st.ino &&
            cached.ctimeNs === st.ctimeNs &&
            cached.mtimeNs === st.mtimeNs &&
            cached.size === st.size
          ) {
            found.push({ version, savedAt, name: cached.name, tracks: cached.tracks });
            return;
          }
          if (scannedBytes + sizeBytes > MAX_VERSIONS_SCAN_BYTES) {
            found.push({ version, savedAt, name: "Untitled", tracks: 0 });
            return;
          }
          scannedBytes += sizeBytes;
          const project = readProject(readVersionFile(id, version));
          const name = typeof project.name === "string" ? project.name.slice(0, 200) : "Untitled";
          const tracks = project.tracks.length + (project.audioTracks?.length ?? 0);
          if (versionMetaCache.size >= MAX_VERSION_META_CACHE) {
            const oldestKey = versionMetaCache.keys().next().value;
            if (oldestKey !== undefined) versionMetaCache.delete(oldestKey);
          }
          versionMetaCache.set(cacheKey, {
            dev: st.dev,
            ino: st.ino,
            ctimeNs: st.ctimeNs,
            mtimeNs: st.mtimeNs,
            size: st.size,
            name,
            tracks,
          });
          found.push({ version, savedAt, name, tracks });
        } catch { /* Skip a version that can't be read. */ }
      };
      try {
        const dir = assertSafeVersionsDir(id, false);
        const unsaved = join(dir, UNSAVED + EXTENSION);
        try {
          const st = lstatSync(unsaved);
          if (st.isFile()) add(dir, UNSAVED, st.mtimeMs);
        } catch { /* No unsaved rescue file. */ }
        for (const version of versionNames(id)) add(dir, version, Number(version));
      } catch { /* No valid versions directory yet. */ }
      return found;
    },

    /** Read an earlier version, keeping the current one so going back is also undoable later. */
    version(id: unknown, version: unknown): string {
      if (typeof id !== "string" || !ID.test(id)) throw new Error("Unknown project.");
      if (typeof version !== "string" || (version !== UNSAVED && !VERSION.test(version))) throw new Error("Unknown version.");
      const json = readVersionFile(id, version);
      readProject(json);
      const record = records.get(id);
      if (record) {
        try {
          if (onDisk(record) === "ours") {
            keepVersion(id, readRegularFileBounded(record.path, maxBytes, { noFollow: true, noFollowAncestors: true }).toString("utf8"));
          }
        } catch { /* Skip snapshotting when disk parent is unavailable or symlinked. */ }
      }
      return json;
    },
  };
}
