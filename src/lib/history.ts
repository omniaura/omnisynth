import { createSignal } from "solid-js";
import { onStudioClear } from "./site";

type Entry = {
  undo: () => void | Promise<void>;
  redo: () => void | Promise<void>;
  undoChars: number;
  redoChars: number;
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
  let beforeExclusive: (() => void) | undefined;
  let onEdit: (() => void) | undefined;
  let generation = 0;
  const publish = () => {
    setCounts([past.length, future.length]);
    onEdit?.();
  };
  const check = () => {
    if (busy()) throw new Error("Wait for the current project change to finish.");
  };

  function append<T>(before: T, after: T, apply: (value: T) => void | Promise<void>, group?: object): void {
    if (before === after) return;
    const previous = past.at(-1);
    const time = Date.now();
    const entry = {
      undo: () => apply(before),
      redo: () => apply(after),
      undoChars: typeof before === "string" ? before.length : 0,
      redoChars: typeof after === "string" ? after.length : 0,
      group,
      time,
    };
    if (group && previous?.group === group && time - previous.time < 500 && future.length === 0) {
      past[past.length - 1] = { ...entry, undo: previous.undo, undoChars: previous.undoChars };
    } else past.push(entry);
    future.length = 0;
    let retained = past.reduce((total, item) => total + item.undoChars + item.redoChars, 0);
    while (past.length > 1 && (past.length > MAX_ENTRIES || retained > MAX_CHARS)) {
      const discarded = past.shift()!;
      retained -= discarded.undoChars + discarded.redoChars;
    }
    publish();
  }

  const record: typeof append = (...args) => {
    check();
    append(...args);
  };

  async function exclusive<T>(work: (recordEdit: typeof append) => Promise<T>): Promise<T> {
    check();
    const gen = generation;
    beforeExclusive?.();
    let active = true;
    const recordEdit: typeof append = (...args) => {
      if (!active) throw new Error("The project change has already finished.");
      if (gen !== generation) return;
      append(...args);
    };
    setBusy(true);
    try { return await work(recordEdit); }
    finally {
      active = false;
      setBusy(false);
    }
  }

  async function move(from: Entry[], to: Entry[], direction: "undo" | "redo"): Promise<void> {
    if (busy() || from.length === 0) return;
    const gen = generation;
    await exclusive(async () => {
      if (gen !== generation || from.length === 0) return;
      const entry = from[from.length - 1];
      await entry[direction]();
      if (gen !== generation) return;
      from.pop();
      to.push({ ...entry, group: undefined });
      publish();
    });
  }

  return {
    check, exclusive, record, busy,
    onEdit(listener: () => void, flush?: () => void) {
      onEdit = listener;
      beforeExclusive = flush;
    },
    clear() {
      check();
      past.length = future.length = 0;
      publish();
    },
    purge() {
      generation++;
      past.length = future.length = 0;
      setCounts([0, 0]);
    },
    canUndo: () => counts()[0] > 0 && !busy(),
    canRedo: () => counts()[1] > 0 && !busy(),
    undo: () => move(past, future, "undo"),
    redo: () => move(future, past, "redo"),
  };
}

export const projectHistory = createHistory();
onStudioClear(() => projectHistory.purge());
