import type { CapturedBlock } from "./recorder";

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
const open = () => opening ??= new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open("omnisynth-unfinished", 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore("passes", { keyPath: "id" });
    request.result.createObjectStore("pieces", { autoIncrement: true }).createIndex("pass", "pass");
  };
  request.onsuccess = () => {
    database = request.result;
    database.onclose = () => { database = opening = undefined; };
    resolve(database);
  };
  request.onerror = () => { opening = undefined; reject(request.error); };
});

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
  return database ? put(database, pass, blocks) : open().then((db) => put(db, pass, blocks));
}

const answer = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function unfinishedPasses(): Promise<UnfinishedPass[]> {
  const passes = await answer<UnfinishedPass[]>((await open()).transaction("passes").objectStore("passes").getAll());
  return passes.sort((a, b) => a.createdAt - b.createdAt);
}

export async function readPieces(id: string): Promise<CapturedBlock[]> {
  const pieces = await answer<Array<{ blocks: CapturedBlock[] }>>((await open()).transaction("pieces").objectStore("pieces").index("pass").getAll(id));
  return pieces.flatMap((piece) => piece.blocks);
}

export async function forgetPass(id: string): Promise<void> {
  const db = await open();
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
