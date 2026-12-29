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
const mapKey = "omnisynth.files", pagesKey = "omnisynth.pages";
const FOLDER = "Ditto";

/** A file in the account: its latest known revision, and the chats kept in this browser for it. */
interface Kept { file: string; revision: number; chat?: string }
interface Summary { id: string; title: string; format: string; revision?: number; updatedAt?: string; shareId?: string; handle?: string; data?: unknown }
export type Send = (url: string, init?: RequestInit) => Promise<Response>;
type Store = Pick<Storage, "getItem" | "setItem">;

const validId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
function summary(value: unknown): Summary {
  const item = value as Summary | null;
  if (!item || !validId(item.id) || typeof item.title !== "string" || typeof item.format !== "string") throw new Error("Unexpected answer from Ditto.");
  return item;
}
/** What Ditto accepts as a title: something, up to 80 characters. */
const titled = (name: string) => name.replace(/[\0\r\n]+/g, " ").trim().slice(0, 80).trim() || "Untitled";

export function createFiles(send: Send, storage: Store) {
  const load = <T>(key: string): Record<string, T> => {
    try {
      const value = JSON.parse(storage.getItem(key) ?? "{}");
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch { return {}; }
  };
  const put = (key: string, id: string, value: unknown) => {
    try { storage.setItem(key, JSON.stringify({ ...load(key), [id]: value })); } catch { /* A later listing finds the file again. */ }
  };
  const kept = (id: string): Kept | undefined => {
    const all = load<Kept>(mapKey);
    return Object.hasOwn(all, id) ? all[id] : undefined;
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

  /** The studio's id for a file, made when the file is first seen here. */
  function localId(file: string, revision: number): string {
    const found = Object.entries(load<Kept>(mapKey)).find(([, item]) => item.file === file);
    if (found) return found[0];
    const id = crypto.randomUUID();
    put(mapKey, id, { file, revision } satisfies Kept);
    return id;
  }

  async function write({ id, name, json, chat }: ProjectSaveRequest): Promise<SavedProject> {
    const body = { title: titled(name), format: PROJECT, data: privateProjectData(JSON.parse(json)) };
    const known = kept(id);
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
    put(mapKey, id, { file: saved.id, revision: saved.revision ?? 1, ...(chat ? { chat } : {}) } satisfies Kept);
    return { path: FOLDER, fileName: body.title, savedAt: Date.now(), ...(forked ? { forked: body.title } : {}) };
  }

  /** One request at a time for each song, so a slow save never lands on top of a newer one. */
  const queues = new Map<string, { done: Promise<unknown>; latest: ProjectSaveRequest }>();
  function save(request: ProjectSaveRequest): Promise<SavedProject | null> {
    const before = queues.get(request.id)?.done;
    const done = (async () => {
      await before?.catch(() => {});
      // A newer save of the same song took over while this one waited.
      return queues.get(request.id)?.latest === request ? write(request) : null;
    })();
    queues.set(request.id, { done, latest: request });
    return done;
  }

  const projects = {
    save,
    /** A closing page gets one small request. Anything larger is in the recovery slot for next time. */
    saveNow(request: ProjectSaveRequest) {
      const known = kept(request.id);
      if (!known) return;
      try {
        const json = { title: titled(request.name), format: PROJECT, data: privateProjectData(JSON.parse(request.json)), ifRevision: known.revision };
        if (new TextEncoder().encode(JSON.stringify(json)).length > MAX_CLOSING_BYTES) return;
        // The page may live on, on a phone that only changed apps. Then the next save needs this revision.
        const done = call("/files/" + known.file, { method: "PUT", json, keepalive: true }).then((value) => {
          const saved = summary(value);
          put(mapKey, request.id, { ...known, revision: saved.revision ?? known.revision });
        });
        queues.set(request.id, { done, latest: request });
        void done.catch(() => {});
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
      put(mapKey, local, { file: item.id, revision: item.revision ?? 1, ...(chat ? { chat } : {}) } satisfies Kept);
      return { id: local, path: FOLDER, fileName: item.title, json: JSON.stringify(item.data), ...(chat ? { chat } : {}) };
    },
    versions: async () => [],
    version: async () => null,
    async page(id: string): Promise<ProjectPage | null> {
      const all = load<ProjectPage>(pagesKey);
      return Object.hasOwn(all, id) ? all[id] : null;
    },
    async setPage(id: string, page: ProjectPage) { put(pagesKey, id, page); },
    pageIds: async () => Object.values(load<ProjectPage>(pagesKey)).map((page) => page.shareId),
  };

  /** The account's files and links, for publishing and for Ditto Files. */
  const artifacts = (session: { signedIn(): boolean; handle(): string | null; signOut(): void }): ArtifactClient => ({
    get signedIn() { return session.signedIn(); },
    beginSignIn() { throw new Error("Sign in from the studio’s first page."); },
    finishSignIn() { throw new Error("Sign in from the studio’s first page."); },
    signOut: session.signOut,
    myHandle: async () => session.handle(),
    list,
    open: async (id) => summary(await call("/files/" + id)),
    save: async (input) => summary(await call("/files", { method: "POST", json: input })),
    share: async (input) => summary(await call("/shares", { method: "POST", json: { ...input, visibility: "unlisted", allowRemix: true } })),
    updateShare: async (id, input) => summary(await call("/shares/" + id, { method: "PUT", json: input })),
    readEdition: readPublicEdition,
    revoke: async (id) => { await call("/shares/" + id, { method: "DELETE" }); },
  });

  return { projects, artifacts };
}
