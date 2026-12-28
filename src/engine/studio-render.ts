import { renderStudio, type Rendered, type StudioName, type StudioTake } from "./studio-sounds";
import type { StudioJob } from "./studio-worker";

/**
 * Makes studio sounds away from the main thread, so adding a part never holds up
 * the song that is playing. Where a worker cannot run, they are made right here.
 */
interface Waiting { resolve: (sound: Rendered) => void; reject: (error: Error) => void }
let worker: Promise<Worker | null> | undefined;
const waiting = new Map<number, Waiting>();
let next = 0;

async function open(): Promise<Worker | null> {
  if (typeof Worker === "undefined") return null;
  try {
    const { default: StudioWorker } = await import("./studio-worker?worker&inline");
    const made = new StudioWorker();
    made.onmessage = ({ data }: MessageEvent<{ id: number; sound?: Rendered; error?: string }>) => {
      const job = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.sound) job?.resolve(data.sound);
      else job?.reject(new Error(data.error ?? "the sound could not be made"));
    };
    made.onerror = () => {
      worker = Promise.resolve(null);
      made.terminate();
      for (const job of waiting.values()) job.reject(new Error("the sound worker stopped"));
      waiting.clear();
    };
    return made;
  } catch {
    return null;
  }
}

export async function renderAside(name: StudioName, take: StudioTake, rate: number): Promise<Rendered> {
  const made = await (worker ??= open());
  if (made) {
    try {
      return await new Promise<Rendered>((resolve, reject) => {
        const job: StudioJob = { id: next++, name, take, rate };
        waiting.set(job.id, { resolve, reject });
        made.postMessage(job);
      });
    } catch { /* made here instead */ }
  }
  // Let the interface and the song's clock run between notes.
  await new Promise((done) => setTimeout(done, 0));
  return renderStudio(name, take, rate);
}
