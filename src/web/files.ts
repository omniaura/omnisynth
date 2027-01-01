import { fileKey, mayPersistLocal } from "../lib/site";
import type { ArtifactClient } from "../../electron/artifacts-controller";
import type { OpenedProject, ProjectListing, ProjectPage, ProjectSaveRequest, SavedProject } from "../../shared/ipc";
import { PROJECT, privateProjectData } from "../../shared/loops";
import { maxBytes, readPublicEdition } from "../../shared/project";
import { readBoundedResponseJson } from "../../shared/http";
import { DittoError } from "./account";

/**
 * Songs in the signed-in Ditto account, in the shape the studio already uses
 * for files on a computer. A song keeps one file, saved over as it changes.
 */

const BASE = "https://api.heyditto.ai/app-artifacts/v1";
const MAX_LIST_BYTES = 2 * 1024 * 1024;
/** Browsers let a closing page send this much. */
const MAX_CLOSING_BYTES = 60_000;
/** One entry for each song, so that two tabs never write over each other's. */
const pageKey = "omnisynth.page.";
const FOLDER = "Ditto";

/** A file in the account: its latest known revision, and the chats kept in this browser for it. */
interface Kept { file: string; revision: number; chat?: string }
interface Summary { id: string; title: string; format: string; revision?: number; updatedAt?: string; shareId?: string; handle?: string; data?: unknown }
export type Send = (url: string, init?: RequestInit) => Promise<Response>;
type Store = Pick<Storage, "getItem" | "setItem" | "key" | "length">;

const validId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
const requireId = (id: unknown, message = "Invalid Ditto file ID."): string => {
  if (!validId(id)) throw new Error(message);
  return id;
};
const validRevision = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
function parseKept(value: unknown): Kept | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (!validId(raw.file) || !validRevision(raw.revision)) return undefined;
  if (raw.chat !== undefined && typeof raw.chat !== "string") return undefined;
  return {
    file: raw.file,
    revision: raw.revision,
    ...(raw.chat !== undefined ? { chat: raw.chat } : {}),
  };
}
function parsePage(value: unknown): ProjectPage | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (
    !validId(raw.shareId) ||
    typeof raw.handle !== "string" || !raw.handle ||
    typeof raw.title !== "string" ||
    typeof raw.at !== "number" || !Number.isFinite(raw.at) ||
    typeof raw.content !== "string" ||
    (raw.revision !== undefined && !validRevision(raw.revision))
  ) {
    return null;
  }
  return {
    shareId: raw.shareId,
    handle: raw.handle,
    title: raw.title,
    at: raw.at,
    content: raw.content,
    ...(raw.revision !== undefined ? { revision: raw.revision } : {}),
  };
}
function summary(value: unknown): Summary {
  const item = value as Summary | null;
  if (!item || !validId(item.id) || typeof item.title !== "string" || typeof item.format !== "string") throw new Error("Unexpected answer from Ditto.");
  return item;
}
/** What Ditto accepts as a title: something, up to 80 characters. */
const titled = (name: string) => name.replace(/[\0\r\n]+/g, " ").trim().slice(0, 80).trim() || "Untitled";

export function createFiles(send: Send, storage: Store, mayPersist: () => boolean = mayPersistLocal) {
  const read = <T extends object>(key: string): T | undefined => {
    try {
      const value = JSON.parse(storage.getItem(key) ?? "null");
      return value && typeof value === "object" ? value : undefined;
    } catch { return undefined; }
  };
  const put = (key: string, value: unknown) => {
    if (!mayPersist()) return;
    try { storage.setItem(key, JSON.stringify(value)); } catch { /* A later listing finds the file again. */ }
  };
  const ids = (prefix: string) => Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? "")
    .filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
  const kept = (id: string) => (validId(id) ? parseKept(read<Kept>(fileKey + id)) : undefined);
  /** Answers can arrive out of order, so a file's revision only ever goes up. */
  const keep = (id: string, file: string, revision: number, chat?: string) => {
    if (!validId(id) || !validId(file) || !validRevision(revision)) return;
    const before = kept(id);
    put(fileKey + id, { file, revision: before?.file === file ? Math.max(before.revision, revision) : revision, ...(chat ? { chat } : {}) } satisfies Kept);
  };

  async function call(path: string, init: RequestInit & { json?: unknown } = {}, limit = maxBytes): Promise<unknown> {
    const { json, ...rest } = init;
    const response = await send(BASE + path, {
      signal: AbortSignal.timeout(30_000), ...rest,
      ...(json === undefined ? {} : { body: JSON.stringify(json), headers: { "Content-Type": "application/json" } }),
    });
    if (!response.ok) throw new DittoError(response.status, `Ditto Files request failed (${response.status})`);
    return response.status === 204 ? undefined : readBoundedResponseJson(response, limit);
  }

  async function list(): Promise<Summary[]> {
    const { items } = await call("/files", {}, MAX_LIST_BYTES) as { items?: unknown };
    if (!Array.isArray(items)) throw new Error("Unexpected answer from Ditto.");
    return items.map(summary);
  }

  /** The studio's id for a file. One first seen here goes by its own, which is the same in every tab. */
  function localId(file: string, revision: number): string {
    const found = ids(fileKey).find((id) => kept(id)?.file === file);
    if (!found) keep(file, file, revision);
    return found ?? file;
  }

  async function write({ id, name, json, chat }: ProjectSaveRequest): Promise<SavedProject> {
    const projectId = requireId(id, "Invalid project ID.");
    const body = { title: titled(name), format: PROJECT, data: privateProjectData(JSON.parse(json)) };
    const known = kept(projectId);
    let saved: Summary | undefined, forked = false;
    if (known) {
      try { saved = summary(await call("/files/" + known.file, { method: "PUT", json: { ...body, ifRevision: known.revision } })); }
      catch (error) {
        // Changed in another tab or on another computer: keep both. Deleted: make it again.
        if (!(error instanceof DittoError) || (error.status !== 409 && error.status !== 404)) throw error;
        forked = error.status === 409;
      }
    }
    saved ??= summary(await call("/files", { method: "POST", json: body }));
    // Saving over a file raises its revision by one, should an answer ever leave it out.
    keep(projectId, saved.id, saved.revision ?? (saved.id === known?.file ? known.revision + 1 : 1), chat);
    return { path: FOLDER, fileName: body.title, savedAt: Date.now(), ...(forked ? { forked: body.title } : {}) };
  }

  /** One request at a time for each song, so a slow save never lands on top of a newer one. */
  const queues = new Map<string, { done: Promise<unknown>; latest: ProjectSaveRequest }>();
  function queue<T>(latest: ProjectSaveRequest, done: Promise<T>): Promise<T> {
    const entry = { done, latest };
    queues.set(latest.id, entry);
    const finish = () => { if (queues.get(latest.id) === entry) queues.delete(latest.id); };
    done.then(finish, finish);
    return done;
  }
  function save(request: ProjectSaveRequest): Promise<SavedProject | null> {
    const before = queues.get(request.id)?.done;
    return queue(request, (async () => {
      await before?.catch(() => {});
      // A newer save of the same song took over while this one waited.
      return queues.get(request.id)?.latest === request ? write(request) : null;
    })());
  }

  const projects = {
    save,
    /** A closing page gets one small request. Anything else is in the recovery slot for next time. */
    saveNow(request: ProjectSaveRequest) {
      if (!validId(request.id)) return;
      const known = kept(request.id);
      // Racing a save already on its way would make two versions of the song. This one follows it if the
      // page lives on, on a phone that only changed apps.
      if (queues.has(request.id)) { void save(request).catch(() => {}); return; }
      if (!known) return;
      try {
        const json = { title: titled(request.name), format: PROJECT, data: privateProjectData(JSON.parse(request.json)), ifRevision: known.revision };
        if (new TextEncoder().encode(JSON.stringify(json)).length > MAX_CLOSING_BYTES) return;
        // If the page lives on, the next save needs this revision.
        void queue(request, call("/files/" + known.file, { method: "PUT", json, keepalive: true }).then((value) => {
          keep(request.id, known.file, summary(value).revision ?? known.revision + 1, request.chat ?? known.chat);
        })).catch(() => {});
      } catch { /* The recovery slot has it. */ }
    },
    async list(): Promise<ProjectListing[]> {
      return (await list()).filter((item) => item.format === PROJECT && !item.shareId)
        .map((item) => ({ id: localId(item.id, item.revision ?? 1), fileName: item.title, folder: FOLDER, modifiedAt: Date.parse(item.updatedAt ?? "") || 0 }))
        .sort((a, b) => b.modifiedAt - a.modifiedAt);
    },
    /** Takes the studio's id, or the file's own. */
    async open(id: string): Promise<OpenedProject | null> {
      if (!validId(id)) throw new Error("That project is no longer in the list.");
      const known = kept(id);
      const item = summary(await call("/files/" + (known?.file ?? id)).catch((error) => {
        throw error instanceof DittoError && error.status === 404 ? new Error("That project is no longer in your Ditto account.") : error;
      }));
      if (item.format !== PROJECT) throw new Error("Unsupported file.");
      const local = known ? id : localId(item.id, item.revision ?? 1), chat = kept(local)?.chat;
      keep(local, item.id, item.revision ?? 1, chat);
      // Strip any inbound audioTracks so remote cloud projects cannot rebind local IndexedDB voice takes.
      const inbound = item.data && typeof item.data === "object" && !Array.isArray(item.data)
        ? (() => { const { audioTracks: _recorded, ...rest } = item.data as Record<string, unknown>; return rest; })()
        : item.data;
      return { id: local, path: FOLDER, fileName: item.title, json: JSON.stringify(inbound), ...(chat ? { chat } : {}) };
    },
    versions: async () => [],
    version: async () => null,
    page: async (id: string): Promise<ProjectPage | null> => (validId(id) ? parsePage(read<ProjectPage>(pageKey + id)) : null),
    async setPage(id: string, page: ProjectPage) {
      const projectId = requireId(id, "Invalid project ID.");
      const safePage = parsePage(page);
      if (!safePage) throw new Error("Invalid published page metadata.");
      put(pageKey + projectId, safePage);
    },
    pageIds: async () => ids(pageKey).flatMap((id) => parsePage(read<ProjectPage>(pageKey + id))?.shareId ?? []),
  };

  /** The account's files and links, for publishing and for Ditto Files. */
  const artifacts = (session: { signedIn(): boolean; handle(): string | null; signOut(): void }): ArtifactClient => ({
    get signedIn() { return session.signedIn(); },
    beginSignIn() { throw new Error("Sign in from the studio’s first page."); },
    finishSignIn() { throw new Error("Sign in from the studio’s first page."); },
    signOut: session.signOut,
    myHandle: async () => session.handle(),
    list,
    open: async (id) => summary(await call("/files/" + requireId(id))),
    save: async (input) => summary(await call("/files", { method: "POST", json: input })),
    share: async (input) => summary(await call("/shares", { method: "POST", json: { ...input, visibility: "unlisted", allowRemix: true } })),
    updateShare: async (id, input) => summary(await call("/shares/" + requireId(id), { method: "PUT", json: input })),
    readEdition: readPublicEdition,
    revoke: async (id) => { await call("/shares/" + requireId(id), { method: "DELETE" }); },
  });

  return { projects, artifacts };
}
