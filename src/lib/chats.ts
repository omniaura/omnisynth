import { createSignal } from "solid-js";
import { mayPersistLocal, onStudioClear } from "./site";

type Chat = { id: string; title: string };
type Book = { selected: string; chats: Chat[] };
const key = (id: string) => "omnisynth.chats." + id;
const valid = (id: unknown): id is string =>
  typeof id === "string" && (id === "legacy" || /^[0-9a-f-]{36}$/.test(id));

function read(id: string): Book {
  try {
    const book = JSON.parse(localStorage.getItem(key(id)) ?? "null");
    if (valid(book?.selected) && Array.isArray(book.chats) &&
        book.chats.every((c: Chat) => valid(c?.id) && typeof c.title === "string") &&
        book.chats.some((c: Chat) => c.id === book.selected)) return book;
  } catch { /* Local storage may be unavailable. */ }
  return { selected:id, chats:[{id, title:id === "legacy" ? "Original chat" : "Chat 1"}] };
}

// Only trusted local session/library records and native file bindings supply
// this identity. Never read it from a project, link, or Producer arguments.
const [project, setProject] = createSignal("legacy");
const [book, setBook] = createSignal<Book>(read("legacy"));
const selected = () => book().selected;
const draftKey = () => selected() === "legacy" ? "omnisynth.prompt" : "omnisynth.prompt." + selected();

function save(next: Book) {
  if (mayPersistLocal() && typeof localStorage !== "undefined") {
    try { localStorage.setItem(key(project()), JSON.stringify(next)); } catch { /* Local storage may be unavailable. */ }
  }
  setBook(next);
}
function select(id?: string) {
  const chats = book().chats;
  if (id === undefined) {
    id = crypto.randomUUID();
    save({ selected:id, chats:[{ id, title:"Chat " + (chats.length + 1) }, ...chats] });
  } else if (chats.some(chat => chat.id === id)) save({ selected:id, chats });
}
function nameFirstTurn(id: string, prompt: string) {
  const title = prompt.trim().replace(/\s+/g, " ").slice(0, 56);
  if (!title) return;
  save({ ...book(), chats:book().chats.map(c => c.id === id ? {...c,title} : c) });
}
function open(id?: string) {
  const next = valid(id) ? id : crypto.randomUUID();
  if (project() === next) return;
  setProject(next);
  setBook(read(next));
}

onStudioClear(() => {
  setProject("legacy");
  setBook({ selected: "legacy", chats: [{ id: "legacy", title: "Original chat" }] });
});

export const chats = { project, selected, book, draftKey, select, open, nameFirstTurn };
