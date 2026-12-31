/** Recorded takes: mono samples in this computer's browser storage, never in project history or links. */
import { currentStudioTakesOwner, isStudioTakesScoped, mayPersistLocal } from "../lib/site";

export interface Take {
  id: string;
  createdAt: number;
  sampleRate: number;
  samples: Int16Array;
  /** Set in Browser Studio to isolate locally stored voice takes per Ditto account. */
  ownerId?: string;
}

let database: IDBDatabase | undefined;
let opening: Promise<IDBDatabase> | undefined;
const open = () => {
  if (opening) return opening;
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB is unavailable."));
  const attempt = new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open("omnisynth-takes", 1);
    } catch (error) {
      opening = undefined;
      reject(error);
      return;
    }
    request.onupgradeneeded = () => request.result.createObjectStore("takes", { keyPath: "id" });
    request.onsuccess = () => {
      const db = request.result;
      if (opening !== attempt) {
        db.close?.();
        reject(new Error("The takes database open was canceled."));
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

/** Close any open `omnisynth-takes` handle (e.g. on browser-studio leave or database upgrade). */
export function closeTakesDb(): void {
  database?.close?.();
  database = undefined;
  opening = undefined;
}

export async function saveTake(take: Take): Promise<void> {
  if (!mayPersistLocal()) {
    throw new Error("Local persistence is disabled.");
  }
  const scoped = isStudioTakesScoped();
  const owner = scoped ? currentStudioTakesOwner() : null;
  if (scoped && !owner) {
    throw new Error("Sign in to save recordings.");
  }
  const stored: Take = scoped && owner ? { ...take, ownerId: owner } : take;
  const db = await open();
  if (!mayPersistLocal()) {
    throw new Error("Local persistence is disabled.");
  }
  if (scoped && currentStudioTakesOwner() !== owner) {
    throw new Error("Account changed before recording could be saved.");
  }
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("takes", "readwrite");
    tx.objectStore("takes").put(stored);
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("The recording could not be saved. Free some disk space and try again."));
  });
}

export async function readTake(id: string): Promise<Take | undefined> {
  if (!mayPersistLocal()) return undefined;
  const scoped = isStudioTakesScoped();
  const owner = scoped ? currentStudioTakesOwner() : null;
  if (scoped && !owner) return undefined;
  const db = await open();
  if (!mayPersistLocal()) return undefined;
  if (scoped && currentStudioTakesOwner() !== owner) return undefined;
  const result = await new Promise<Take | undefined>((resolve, reject) => {
    const request = db.transaction("takes").objectStore("takes").get(id);
    request.onsuccess = () => resolve(request.result as Take | undefined);
    request.onerror = () => reject(request.error);
  });
  if (!result || !mayPersistLocal()) return undefined;
  if (scoped && (currentStudioTakesOwner() !== owner || result.ownerId !== owner)) return undefined;
  return result;
}

/** Highest level in each of `count` slices, 0..1, for drawing a waveform. */
export function peaks(samples: Int16Array, from: number, to: number, count: number): number[] {
  const size = Math.max(1, (to - from) / count);
  return Array.from({ length: count }, (_, i) => {
    let top = 0;
    const end = Math.min(samples.length, Math.floor(from + (i + 1) * size));
    for (let at = Math.max(0, Math.floor(from + i * size)); at < end; at++) top = Math.max(top, Math.abs(samples[at]));
    return top / 32768;
  });
}
