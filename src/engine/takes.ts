/** Recorded takes: mono samples in this computer's browser storage, never in project history or links. */

export interface Take {
  id: string;
  createdAt: number;
  sampleRate: number;
  samples: Int16Array;
}

let database: Promise<IDBDatabase> | undefined;
const open = () => database ??= new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open("omnisynth-takes", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("takes", { keyPath: "id" });
  request.onsuccess = () => {
    request.result.onclose = () => { database = undefined; };
    resolve(request.result);
  };
  request.onerror = () => { database = undefined; reject(request.error); };
});

export async function saveTake(take: Take): Promise<void> {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("takes", "readwrite");
    tx.objectStore("takes").put(take);
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("The recording could not be saved. Free some disk space and try again."));
  });
}

export async function readTake(id: string): Promise<Take | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const request = db.transaction("takes").objectStore("takes").get(id);
    request.onsuccess = () => resolve(request.result as Take | undefined);
    request.onerror = () => reject(request.error);
  });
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
