import { createSignal } from "solid-js";

type Entry = {
  undo: () => void | Promise<void>;
  redo: () => void | Promise<void>;
  size: number;
  group?: object;
  time: number;
};

const MAX_ENTRIES = 100;
const MAX_CHARS = 16 * 1024 * 1024;

export function createHistory() {
  const past: Entry[] = [];
  const future: Entry[] = [];
  const [counts, setCounts] = createSignal([0, 0]);
  const [busy, setBusy] = createSignal(false);
  const publish = () => setCounts([past.length, future.length]);
  const check = () => {
    if (busy()) throw new Error("Wait for the current project change to finish.");
  };

  function record<T>(before: T, after: T, apply: (value: T) => void | Promise<void>, size = 0, group?: object): void {
    if (before === after) return;
    const previous = past.at(-1);
    const time = Date.now();
    const entry = { undo: () => apply(before), redo: () => apply(after), size, group, time };
    if (group && previous?.group === group && time - previous.time < 500 && future.length === 0) {
      past[past.length - 1] = { ...entry, undo: previous.undo, size: Math.max(previous.size, entry.size * 2) };
    } else past.push(entry);
    future.length = 0;
    let retained = past.reduce((total, item) => total + item.size, 0);
    while (past.length > 1 && (past.length > MAX_ENTRIES || retained > MAX_CHARS)) retained -= past.shift()!.size;
    publish();
  }

  async function exclusive<T>(work: () => Promise<T>): Promise<T> {
    check();
    setBusy(true);
    try { return await work(); }
    finally { setBusy(false); }
  }

  async function move(from: Entry[], to: Entry[], direction: "undo" | "redo"): Promise<void> {
    if (busy() || from.length === 0) return;
    await exclusive(async () => {
      const entry = from[from.length - 1];
      await entry[direction]();
      from.pop();
      to.push({ ...entry, group: undefined });
      publish();
    });
  }

  return {
    check, exclusive, record, busy,
    canUndo: () => counts()[0] > 0 && !busy(),
    canRedo: () => counts()[1] > 0 && !busy(),
    undo: () => move(past, future, "undo"),
    redo: () => move(future, past, "redo"),
  };
}

export const projectHistory = createHistory();
