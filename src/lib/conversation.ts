import { chats } from "./chats";
import { mayPersistLocal, onStudioClear, onStudioEnter, onStudioLeave } from "./site";
import { createRoot, createSignal } from "solid-js";
import type { ChatMessage, Attachment } from "../../shared/ipc";
import type { RunEvent } from "../agent/orchestrate";

/** Tool calls/results kept per turn (the newest); replies are always kept. */
const MAX_TOOL_EVENTS = 400;
const isToolEvent = (event: RunEvent) => event.type === "tool_call" || event.type === "tool_result";

export interface ConversationTurn {
  id: string;
  thread: string;
  at: number;
  prompt: string;
  attachments: Array<Pick<Attachment, "name" | "kind">>;
  events: RunEvent[];
  messages: ChatMessage[];
  outcome: "running" | "complete" | "cancelled" | "error";
  /** True for prompts initiated over the local bridge or omnisynth:// deep links. */
  external?: boolean;
  /** Optional origin label for external bridge/deep-link runs. */
  source?: string;
}

class PersistenceStoppedError extends Error {
  constructor() {
    super("The chats in this browser were removed. Reload to go on.");
  }
}

let database: Promise<IDBDatabase> | undefined;
let openedDb: IDBDatabase | undefined;
/** Someone signed out. A turn that is still running here must not bring its chat back. */
let removed = false;
onStudioLeave(() => {
  removed = true;
  database = undefined;
  try { openedDb?.close(); } catch { /* ignore */ }
  openedDb = undefined;
});
onStudioEnter(() => {
  if (mayPersistLocal()) removed = false;
});
function db(): Promise<IDBDatabase> {
  if (removed || !mayPersistLocal()) return Promise.reject(new PersistenceStoppedError());
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB is unavailable."));
  return database ??= new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open("omnisynth-conversation", 2);
    } catch (err) {
      database = undefined;
      reject(err);
      return;
    }
    request.onupgradeneeded = (event) => {
      const turns = event.oldVersion === 0
        ? request.result.createObjectStore("turns", { keyPath: "id" })
        : request.transaction!.objectStore("turns");
      turns.createIndex("threadAt", ["thread", "at"]);
      if (event.oldVersion === 1) {
        const cursor = turns.openCursor();
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row) return;
          row.update({...row.value, thread:"legacy"});
          row.continue();
        };
      }
    };
    request.onsuccess = () => {
      if (removed || !mayPersistLocal()) {
        try { request.result.close(); } catch { /* ignore */ }
        database = undefined;
        reject(new PersistenceStoppedError());
        return;
      }
      openedDb = request.result;
      // Someone is signing out, here or in another tab. An open connection would hold up the deletion.
      request.result.onversionchange = () => {
        removed = true;
        database = undefined;
        openedDb = undefined;
        request.result.close();
      };
      resolve(request.result);
    };
    request.onerror = () => { database = undefined; reject(request.error); };
  });
}

async function write(turn: ConversationTurn): Promise<void> {
  if (removed || !mayPersistLocal()) {
    throw new PersistenceStoppedError();
  }
  const database = await db();
  if (removed || !mayPersistLocal()) {
    throw new PersistenceStoppedError();
  }
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction("turns", "readwrite");
    tx.objectStore("turns").put(turn);
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("Conversation could not be saved"));
  });
}

function threadRange(id: string, before: number) {
  return IDBKeyRange.bound([id, -Infinity], [id, before], false, true);
}

async function recent(before = Infinity, limit = 40, id = chats.selected()): Promise<ConversationTurn[]> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("turns");
    const request = tx.objectStore("turns").index("threadAt").openCursor(threadRange(id, before), "prev");
    const result: ConversationTurn[] = [];
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor || result.length >= limit) { resolve(result.reverse()); return; }
      result.push(cursor.value as ConversationTurn);
      cursor.continue();
    };
    request.onerror = () => reject(request.error);
  });
}

/** Keep complete tool-call/result batches when constructing a bounded model window. */
export function completeMessages(messages: ChatMessage[]): ChatMessage[] {
  const result = messages.map((message) => ({ ...message }));
  for (let i = result.length - 1; i >= 0; i--) {
    const rawCalls = Array.isArray(result[i].tool_calls) ? result[i].tool_calls! : [];
    const calls = rawCalls.filter((call) => Boolean(call) && typeof call === "object" && typeof call.id === "string" && call.id.length > 0);
    if (result[i].tool_calls !== undefined) {
      if (calls.length) result[i].tool_calls = calls;
      else delete result[i].tool_calls;
    }
    const answered = new Set<string | undefined>();
    for (let j = i + 1; j < result.length && result[j].role === "tool"; j++) answered.add(result[j].tool_call_id);
    const missing: ChatMessage[] = calls.filter((call) => !answered.has(call.id)).map((call) => ({ role: "tool", tool_call_id: call.id, name: typeof call.function?.name === "string" && call.function.name ? call.function.name : "unknown", content: "Not executed: the previous turn stopped before this call ran." }));
    if (missing.length) result.splice(i + 1, 0, ...missing);
  }
  return result;
}

export const conversation = createRoot(() => {
  const [turns, setTurns] = createSignal<ConversationTurn[]>([]);
  const [hasOlder, setHasOlder] = createSignal(false);
  const [error, setError] = createSignal("");
  let active: ConversationTurn | undefined;
  let writes = Promise.resolve();
  let generation = 0;
  let loaded: Promise<void> | undefined;

  /** The turn whose next write is already queued; that write snapshots its latest state. */
  let queued: ConversationTurn | undefined;

  onStudioClear(() => {
    generation++;
    active = undefined;
    queued = undefined;
    loaded = undefined;
    setTurns([]);
    setHasOlder(false);
    setError("");
  });

  function persist(): void {
    if (!active) return;
    const turn = active;
    // The view only needs new array identities; events and messages are replaced, never mutated.
    const view = { ...turn, events: [...turn.events], messages: [...turn.messages] };
    setTurns((all) => all.map((t) => t.id === view.id ? view : t));
    // Coalesce storage: one queued write per turn clones the turn when it runs, so a burst
    // of checkpoints costs one full-turn copy instead of one per event.
    if (removed || !mayPersistLocal()) return;
    if (queued === turn) return;
    queued = turn;
    writes = writes.catch(() => undefined).then(() => {
      if (queued === turn) queued = undefined;
      return write(structuredClone(turn));
    });
    void writes.catch((err) => {
      if (err instanceof PersistenceStoppedError || removed || !mayPersistLocal()) return;
      setError("Chat history could not be saved. Keep this window open and export your song.");
    });
  }

  function load(): Promise<void> {
    const ticket = generation;
    return loaded ??= recent().then((all) => {
      if (ticket !== generation) return;
      // An interrupted turn stays visible; it is never resumed automatically.
      setTurns(all.map((turn) => turn.outcome === "running" ? { ...turn, outcome: "cancelled" as const } : turn));
      setHasOlder(all.length === 40);
    }).catch((err) => {
      if (ticket !== generation) return;
      loaded = undefined;
      if (err instanceof PersistenceStoppedError || removed || !mayPersistLocal()) return;
      setError("Chat history could not be opened. Retry by reopening OmniSynth.");
    });
  }

  function switchChat() {
    generation++;
    loaded = undefined;
    setTurns([]);
    setHasOlder(false);
    setError("");
    if (typeof indexedDB !== "undefined") void load();
  }

  async function older(): Promise<void> {
    const ticket = generation;
    const first = turns()[0];
    if (!first) return;
    const all = await recent(first.at).catch((cause) => {
      if (ticket !== generation) return [];
      setError("Earlier messages could not be loaded. Try Earlier messages again.");
      throw cause;
    });
    if (ticket !== generation) return;
    setError((current) => current === "Earlier messages could not be loaded. Try Earlier messages again." ? "" : current);
    setTurns((current) => [...all, ...current]);
    setHasOlder(all.length === 40);
  }

  async function begin(prompt: string, attachments: Attachment[], opts?: { external?: boolean; source?: string }): Promise<void> {
    const ticket = generation;
    await load();
    if (ticket !== generation) throw Error("Chat changed. Try sending again.");
    const turn: ConversationTurn = {
      id: crypto.randomUUID(), thread:chats.selected(),
      at: Math.max(Date.now(), (turns().at(-1)?.at ?? 0) + 1),
      prompt,
      attachments: attachments.map(({ name, kind }) => ({ name, kind })),
      events: [],
      messages: [{ role: "user", content: prompt }],
      outcome: "running",
      ...(opts?.external ? { external: true } : {}),
      ...(opts?.source ? { source: opts.source.slice(0, 80) } : {}),
    };
    // Save the artist's input before any inference or clearing the draft.
    await write(turn).catch((cause) => {
      setError("Your message could not be saved. Free some storage and try again; your draft is still here.");
      throw new Error("Your message could not be saved. Free some storage and try again; your draft is still here.", { cause });
    });
    if (ticket !== generation) {
      turn.outcome = "cancelled";
      await write(turn).catch(() => undefined);
      throw Error("Chat changed. Message saved in the previous chat.");
    }
    if (!turns().length && !opts?.external) {
      try { chats.nameFirstTurn(turn.thread, prompt); } catch { /* Turn is safely in IndexedDB. */ }
    }
    active = turn;
    setError("");
    setTurns((all) => [...all, turn]);
  }

  function event(event: RunEvent): void {
    // Status lines only drive the live status bar; nothing reads them from history.
    if (!active || event.type === "status") return;
    // Strip raw unbounded tool arguments before persisting into IndexedDB.
    const stored: RunEvent = {
      type: event.type,
      text: event.text,
      ...(event.tool !== undefined ? { tool: event.tool } : {}),
      ...(event.ok !== undefined ? { ok: event.ok } : {}),
    };
    const events = [...active.events, stored];
    // Bound a turn's stored history: keep every reply, drop the oldest tool activity.
    let excess = events.filter(isToolEvent).length - MAX_TOOL_EVENTS;
    active.events = excess > 0 ? events.filter((e) => !(isToolEvent(e) && excess-- > 0)) : events;
    persist();
  }

  function messages(messages: ChatMessage[]): void {
    if (!active) return;
    active.messages = completeMessages(messages);
    persist();
  }

  async function finish(outcome: ConversationTurn["outcome"]): Promise<void> {
    if (!active) return;
    const summary = active.events.filter((event) => event.type === "done" || event.type === "assistant").at(-1)?.text;
    const lastContent = active.messages.at(-1)?.content;
    const lastText = typeof lastContent === "string" ? lastContent : Array.isArray(lastContent) ? lastContent.map((part) => typeof part === "object" && part !== null && "text" in part && typeof part.text === "string" ? part.text : "").join("") : null;
    if (outcome === "complete" && summary && lastText !== summary) active.messages = [...active.messages, { role: "assistant", content: summary }];
    active.outcome = outcome;
    persist();
    active = undefined;
    await writes;
  }

  async function context(): Promise<ChatMessage[]> {
    const all = await recent(Infinity, 12, active?.thread ?? chats.selected()).catch(() => {
      setError((current) => current || "Recent conversation history could not be loaded; continuing without it.");
      return [];
    });
    // Exclude the active turn AND external bridge/deep-link turns so untrusted external prompts
    // that ran with allowHistory: false are never replayed as trusted user turns in later local chats.
    const groups = all.filter((turn) => turn.id !== active?.id && !turn.external).map((turn) => {
      const messages = completeMessages(turn.messages.map((message) => ({ ...message, content: message.role === "tool" && typeof message.content === "string" && message.content.length > 4000 ? message.content.slice(0, 4000) + "\n[Long result retained in local history.]" : message.content })));
      if (JSON.stringify(messages).length <= 30000) return messages;
      const response = turn.events.filter((event) => event.type === "done" || event.type === "assistant").map((event) => event.text).join("\n");
      return [{ role: "user", content: turn.prompt.slice(0, 10000) }, { role: "assistant", content: response.slice(-10000) || "This earlier turn's full tool transcript is available with read_conversation_turn: " + turn.id }] as ChatMessage[];
    });
    const kept: ChatMessage[][] = [];
    let size = 0;
    for (const group of groups.reverse()) {
      const length = JSON.stringify(group).length;
      if (size + length > 64000) break;
      kept.unshift(group);
      size += length;
    }
    return kept.flat();
  }

  async function search(query: string, before = Infinity): Promise<string> {
    if (typeof query !== "string") return "Provide a few words from the earlier conversation.";
    const words = query.trim().slice(0, 500).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 16);
    if (!words.length) return "Provide a few words from the earlier conversation.";
    const database = await db();
    const thread = active?.thread ?? chats.selected();
    const found = await new Promise<{ matches: ConversationTurn[]; nextBefore: number | null }>((resolve, reject) => {
      const request = database.transaction("turns").objectStore("turns").index("threadAt").openCursor(threadRange(thread, before), "prev");
      const matches: ConversationTurn[] = [];
      let scanned = 0, lastAt = 0;
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) { resolve({ matches, nextBefore: null }); return; }
        if ((matches.length >= 8 || scanned >= 200) && cursor.value.at !== lastAt) { resolve({ matches, nextBefore: lastAt }); return; }
        const turn = cursor.value as ConversationTurn;
        scanned++;
        lastAt = turn.at;
        const text = JSON.stringify([turn.prompt, turn.messages]).toLowerCase();
        if (turn.id !== active?.id && !turn.external && words.every((word) => text.includes(word))) matches.push(turn);
        cursor.continue();
      };
      request.onerror = () => reject(request.error);
    });
    return JSON.stringify({ matches: found.matches.map((turn) => ({ id: turn.id, prompt: turn.prompt.slice(0, 4000), response: turn.events.filter((event) => event.type === "assistant" || event.type === "done").map((event) => event.text).join("\n").slice(-4000) })), nextBefore: found.nextBefore });
  }

  async function read(id: string, offset = 0): Promise<string> {
    if (typeof id !== "string" || !id || id.length > 128) return "No conversation turn with that id.";
    const database = await db();
    const turn = await new Promise<ConversationTurn | undefined>((resolve, reject) => {
      const request = database.transaction("turns").objectStore("turns").get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!turn || turn.thread !== (active?.thread ?? chats.selected()) || turn.external) return "No conversation turn with that id.";
    const full = JSON.stringify({ prompt: turn.prompt, messages: turn.messages, outcome: turn.outcome });
    let start = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
    if (start > 0 && start < full.length && full.charCodeAt(start - 1) >= 0xd800 && full.charCodeAt(start - 1) <= 0xdbff && full.charCodeAt(start) >= 0xdc00 && full.charCodeAt(start) <= 0xdfff) start++;
    let end = Math.min(start + 12000, full.length);
    while (end > start && end < full.length && full.charCodeAt(end - 1) >= 0xd800 && full.charCodeAt(end - 1) <= 0xdbff && full.charCodeAt(end) >= 0xdc00 && full.charCodeAt(end) <= 0xdfff) end--;
    return JSON.stringify({ id, text: full.slice(start, end), nextOffset: end < full.length ? end : null });
  }

  return { switchChat, turns, hasOlder, error, load, older, begin, event, messages, finish, context, search, read };
});
