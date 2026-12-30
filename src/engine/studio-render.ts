import { renderStudio, type Rendered, type StudioName, type StudioTake } from "./studio-sounds";
import type { StudioJob } from "./studio-worker";

/**
 * Makes studio sounds away from the main thread, so adding a part never holds up
 * the song that is playing. Where a worker cannot run, they are made right here.
 */
interface Waiting { resolve: (sound: Rendered) => void; reject: (error: Error) => void }
const MAX_PENDING_JOBS = 128;
const MAX_ABANDONED_JOBS = 16;
const MAX_WORKER_RETRIES = 3;
let worker: Promise<Worker | null> | undefined;
let activeWorker: Worker | null = null;
let workerFailures = 0;
let inFlight = 0;
const waiting = new Map<number, Waiting>();
let next = 0;

function resetWorker(target: Worker): void {
  if (activeWorker === target) {
    activeWorker = null;
    worker = undefined;
    inFlight = 0;
  }
  try {
    target.terminate();
  } catch {
    /* ignore */
  }
}

async function open(): Promise<Worker | null> {
  if (typeof Worker === "undefined" || workerFailures >= MAX_WORKER_RETRIES) return null;
  try {
    const { default: StudioWorker } = await import("./studio-worker?worker&inline");
    const made = new StudioWorker();
    activeWorker = made;
    inFlight = 0;
    made.onmessage = ({ data }: MessageEvent<{ id: number; sound?: Rendered; error?: string }>) => {
      if (activeWorker === made) inFlight = Math.max(0, inFlight - 1);
      const job = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.sound) job?.resolve(data.sound);
      else job?.reject(new Error(data.error ?? "the sound could not be made"));
    };
    made.onerror = () => {
      workerFailures++;
      resetWorker(made);
      for (const job of waiting.values()) job.reject(new Error("the sound worker stopped"));
      waiting.clear();
    };
    return made;
  } catch {
    workerFailures++;
    return null;
  }
}

export async function renderAside(name: StudioName, take: StudioTake, rate: number, signal?: AbortSignal): Promise<Rendered> {
  if (signal?.aborted) throw new Error("aborted");
  let made = await (worker ??= open());
  if (signal?.aborted) throw new Error("aborted");
  if (made && inFlight >= MAX_PENDING_JOBS && waiting.size === 0) {
    // All queued worker jobs were abandoned by aborted callers; recycle the worker so
    // orphaned synthesis cannot starve legitimate renders.
    resetWorker(made);
    made = await (worker ??= open());
    if (signal?.aborted) throw new Error("aborted");
  }
  if (made) {
    if (inFlight >= MAX_PENDING_JOBS) {
      throw new Error("the sound renderer is busy");
    }
    try {
      return await new Promise<Rendered>((resolve, reject) => {
        if (activeWorker !== made) {
          reject(new Error("the sound worker stopped"));
          return;
        }
        const id = next++;
        const onAbort = () => {
          waiting.delete(id);
          if (activeWorker === made && waiting.size === 0 && inFlight >= MAX_ABANDONED_JOBS) {
            resetWorker(made);
          }
          reject(new Error("aborted"));
        };
        if (signal) signal.addEventListener("abort", onAbort, { once: true });
        waiting.set(id, {
          resolve: (sound) => {
            signal?.removeEventListener("abort", onAbort);
            resolve(sound);
          },
          reject: (error) => {
            signal?.removeEventListener("abort", onAbort);
            reject(error);
          },
        });
        const job: StudioJob = { id, name, take, rate };
        inFlight++;
        try {
          made.postMessage(job);
        } catch (postError) {
          inFlight = Math.max(0, inFlight - 1);
          waiting.delete(id);
          signal?.removeEventListener("abort", onAbort);
          reject(postError instanceof Error ? postError : new Error(String(postError)));
        }
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      /* made here instead */
    }
  }
  // Let the interface and the song's clock run between notes.
  await new Promise((done) => setTimeout(done, 0));
  if (signal?.aborted) throw new Error("aborted");
  return renderStudio(name, take, rate);
}
