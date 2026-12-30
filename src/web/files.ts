import { fileKey } from "../lib/site";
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
function requireId(id: unknown, message = "Invalid Ditto Files identifier."): string {
  if (!validId(id)) throw new Error(message);
  return id;
}
function summary(value: unknown): Summary {
  const item = value as Summary | null;
  if (!item || !validId(item.id) || typeof item.title !== "string" || typeof item.format !== "string") throw new Error("Unexpected answer from Ditto.");
  return item;
}
/** What Ditto accepts as a title: something, up to 80 characters. */
const titled = (name: string) => name.replace(/[\0\r\n]+/g, " ").trim().slice(0, 80).trim() || "Untitled";

export function createFiles(send: Send, storage: Store) {
  const read = <T extends object>(key: string): T | undefined => {
    try {
      const value = JSON.parse(storage.getItem(key) ?? "null");
      return value && typeof value === "object" ? value : undefined;
    } catch { return undefined; }
  };
  const put = (key: string, value: unknown) => {
    try { storage.setItem(key, JSON.stringify(value)); } catch { /* A later listing finds the file again. */ }
  };
  const ids = (prefix: string) => Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? "")
    .filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
  const kept = (id: string): Kept | undefined => {
    const value = read<Partial<Kept>>(fileKey + id);
    if (!value || !validId(value.file) || typeof value.revision !== "number" || !Number.isSafeInteger(value.revision) || value.revision < 1) return undefined;
    return { file: value.file, revision: value.revision, ...(typeof value.chat === "string" ? { chat: value.chat } : {}) };
  };
  /** Answers can arrive out of order, so a file's revision only ever goes up. */
  const keep = (id: string, file: string, revision: number, chat?: string) => {
    requireId(file);
    const safeRevision = typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 1 ? revision : 1;
    const before = kept(id);
    put(fileKey + id, { file, revision: before?.file === file ? Math.max(before.revision, safeRevision) : safeRevision, ...(chat ? { chat } : {}) } satisfies Kept);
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
    const body = { title: titled(name), format: PROJECT, data: privateProjectData(JSON.parse(json)) };
    const known = kept(id);
    let saved: Summary | undefined, forked = false;
    if (known) {
      try { saved = summary(await call("/files/" + requireId(known.file), { method: "PUT", json: { ...body, ifRevision: known.revision } })); }
      catch (error) {
        // Changed in another tab or on another computer: keep both. Deleted: make it again.
        if (!(error instanceof DittoError) || (error.status !== 409 && error.status !== 404)) throw error;
        forked = error.status === 409;
      }
    }
    saved ??= summary(await call("/files", { method: "POST", json: body }));
    // Saving over a file raises its revision by one, should an answer ever leave it out.
    keep(id, saved.id, saved.revision ?? (saved.id === known?.file ? known.revision + 1 : 1), chat);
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
      const known = kept(request.id);
      // Racing a save already on its way would make two versions of the song. This one follows it if the
      // page lives on, on a phone that only changed apps.
      if (queues.has(request.id)) { void save(request).catch(() => {}); return; }
      if (!known) return;
      try {
        const json = { title: titled(request.name), format: PROJECT, data: privateProjectData(JSON.parse(request.json)), ifRevision: known.revision };
        if (new TextEncoder().encode(JSON.stringify(json)).length > MAX_CLOSING_BYTES) return;
        // If the page lives on, the next save needs this revision.
        void queue(request, call("/files/" + requireId(known.file), { method: "PUT", json, keepalive: true }).then((value) => {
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
      const item = summary(await call("/files/" + requireId(known?.file ?? id, "That project is no longer in the list.")).catch((error) => {
        throw error instanceof DittoError && error.status === 404 ? new Error("That project is no longer in your Ditto account.") : error;
      }));
      if (item.format !== PROJECT) throw new Error("Unsupported file.");
      const local = known ? id : localId(item.id, item.revision ?? 1), chat = kept(local)?.chat;
      keep(local, item.id, item.revision ?? 1, chat);
      return { id: local, path: FOLDER, fileName: item.title, json: JSON.stringify(item.data), ...(chat ? { chat } : {}) };
    },
    versions: async () => [],
    version: async () => null,
    page: async (id: string): Promise<ProjectPage | null> => {
      const stored = read<Partial<ProjectPage>>(pageKey + id);
      if (!stored || !validId(stored.shareId) || typeof stored.handle !== "string" || typeof stored.title !== "string" ||
          typeof stored.at !== "number" || !Number.isFinite(stored.at) || typeof stored.content !== "string" ||
          (stored.revision !== undefined && (typeof stored.revision !== "number" || !Number.isSafeInteger(stored.revision) || stored.revision < 1))) return null;
      return stored as ProjectPage;
    },
    async setPage(id: string, page: ProjectPage) {
      requireId(page.shareId);
      put(pageKey + id, page);
    },
    pageIds: async () => ids(pageKey).flatMap((id) => {
      const shareId = read<Partial<ProjectPage>>(pageKey + id)?.shareId;
      return validId(shareId) ? [shareId] : [];
    }),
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
