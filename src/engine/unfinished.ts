import { mayPersistLocal } from "../lib/site";
import { MAX_ASSEMBLED_SAMPLES, type CapturedBlock } from "./recorder";

const MAX_UNFINISHED_PASSES = 32;
const MAX_UNFINISHED_AGE_MS = 30 * 24 * 60 * 60_000;
const MAX_READ_PIECE_SAMPLES = MAX_ASSEMBLED_SAMPLES * 2;

/**
 * Recordings that have not become a take yet, written piece by piece while the
 * performer is still going. A take that ends normally clears its own. Whatever
 * is still here at launch was cut short by a quit or a crash.
 */

export interface UnfinishedPass {
  /** Also the id of the take it becomes, so bringing it back twice cannot add it twice. */
  id: string;
  createdAt: number;
  project: string;
  projectName: string;
  track: string;
  trackName: string;
  /** Song position, in beats, where the pass began. */
  start: number;
  /** Audio-clock time of that position. Infinity until the count-in has been scheduled. */
  musicStart: number;
  sampleRate: number;
  inputLatency: number;
  outputLatency: number;
}

// Apart from the takes themselves, so an older OmniSynth can still open those.
let database: IDBDatabase | undefined;
let opening: Promise<IDBDatabase> | undefined;
const open = () => {
  if (!mayPersistLocal()) return Promise.reject(new Error("Local persistence is disabled."));
  if (opening) return opening;
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB is unavailable."));
  const attempt = new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open("omnisynth-unfinished", 1);
    } catch (error) {
      opening = undefined;
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      request.result.createObjectStore("passes", { keyPath: "id" });
      request.result.createObjectStore("pieces", { autoIncrement: true }).createIndex("pass", "pass");
    };
    request.onsuccess = () => {
      const db = request.result;
      if (opening !== attempt || !mayPersistLocal()) {
        db.close?.();
        if (opening === attempt) opening = undefined;
        reject(new Error("The unfinished database open was canceled."));
        return;
      }
      database = db;
      db.onclose = () => {
        if (database === db) database = undefined;
        if (opening === attempt) opening = undefined;
      };
      db.onversionchange = () => {
        db.close?.();
        if (database === db) database = undefined;
        if (opening === attempt) opening = undefined;
      };
      resolve(db);
    };
    request.onerror = () => {
      if (opening === attempt) opening = undefined;
      reject(request.error);
    };
  });
  opening = attempt;
  return attempt;
};

/** Close any open connection so deleting `omnisynth-unfinished` on sign-out never blocks. */
export function closeUnfinishedDb(): void {
  database?.close?.();
  database = undefined;
  opening = undefined;
}

function put(db: IDBDatabase, pass: UnfinishedPass, blocks: CapturedBlock[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["passes", "pieces"], "readwrite", { durability: "strict" });
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("The recording could not be saved"));
    tx.objectStore("passes").put(pass);
    if (blocks.length) tx.objectStore("pieces").add({ pass: pass.id, blocks });
    // A closing window never gets to finish a transaction by itself.
    tx.commit();
  });
}

/** Once the storage is open the write is sent before this returns, so it also works while the window closes. */
export function keepPieces(pass: UnfinishedPass, blocks: CapturedBlock[]): Promise<void> {
  if (!mayPersistLocal()) return Promise.resolve();
  return database
    ? put(database, pass, blocks)
    : open().then((db) => (mayPersistLocal() ? put(db, pass, blocks) : undefined));
}

const answer = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function unfinishedPasses(): Promise<UnfinishedPass[]> {
  if (!mayPersistLocal()) return [];
  const db = await open();
  if (!mayPersistLocal()) return [];
  const raw = await answer<UnfinishedPass[]>(db.transaction("passes").objectStore("passes").getAll());
  if (!mayPersistLocal()) return [];
  const sorted = raw.filter((pass) => pass && typeof pass === "object" && typeof pass.id === "string")
    .sort((a, b) => (Number.isFinite(a.createdAt) ? a.createdAt : 0) - (Number.isFinite(b.createdAt) ? b.createdAt : 0));
  const cutoff = Date.now() - MAX_UNFINISHED_AGE_MS;
  const expired = sorted.filter((pass) => !Number.isFinite(pass.createdAt) || pass.createdAt < cutoff);
  const kept = sorted.filter((pass) => Number.isFinite(pass.createdAt) && pass.createdAt >= cutoff);
  const overflow = kept.length > MAX_UNFINISHED_PASSES ? kept.slice(0, kept.length - MAX_UNFINISHED_PASSES) : [];
  for (const stale of [...expired, ...overflow]) {
    void forgetPass(stale.id).catch(() => {});
  }
  return overflow.length ? kept.slice(kept.length - MAX_UNFINISHED_PASSES) : kept;
}

export async function readPieces(id: string): Promise<CapturedBlock[]> {
  if (!mayPersistLocal()) return [];
  const db = await open();
  if (!mayPersistLocal()) return [];
  const pieces = await answer<Array<{ blocks?: CapturedBlock[] }>>(db.transaction("pieces").objectStore("pieces").index("pass").getAll(id));
  if (!mayPersistLocal()) return [];
  const out: CapturedBlock[] = [];
  let totalSamples = 0;
  for (const piece of pieces) {
    if (!piece || !Array.isArray(piece.blocks)) continue;
    for (const block of piece.blocks) {
      const len = block && Array.isArray(block.channels) && (block.channels[0] instanceof Float32Array || block.channels[0] instanceof Int16Array)
        ? block.channels[0].length
        : 0;
      if (!len) continue;
      if (totalSamples + len > MAX_READ_PIECE_SAMPLES) return out;
      totalSamples += len;
      out.push(block);
    }
  }
  return out;
}

export async function forgetPass(id: string): Promise<void> {
  if (!mayPersistLocal()) return;
  const db = await open();
  if (!mayPersistLocal()) return;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["passes", "pieces"], "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error);
    tx.objectStore("passes").delete(id);
    const cursor = tx.objectStore("pieces").index("pass").openKeyCursor(id);
    cursor.onsuccess = () => {
      if (!cursor.result) return;
      tx.objectStore("pieces").delete(cursor.result.primaryKey);
      cursor.result.continue();
    };
  });
}
