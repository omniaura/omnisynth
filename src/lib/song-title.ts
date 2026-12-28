import { store } from "../stores/app";
import { projectHistory } from "./history";

const MAX_TITLE_CHARS = 80;

/** Added to a turn while the song has no title. Text-only prompts have no brief to take one from. */
export const TITLE_NOTE = "This song has no title yet. If the artist is asking for music, call set_song_title once, early, with an evocative original title of two to four words that suits it. If they gave a title, use theirs. Do not title a song just to answer a question.";

const WRAPPED = /^(?:"([^"]*)"|'([^']*)'|“([^“”]*)”|‘([^‘’]*)’|\*\*(.+)\*\*|__(.+)__|\*([^*]+)\*|_([^_]+)_)$/;

/** Remove quotes and Markdown emphasis that wrap the whole title, in any order: **"Title"**. */
function unwrap(text: string): string {
  for (let layer = 0; layer < 4; layer++) {
    const inner = WRAPPED.exec(text)?.slice(1).find((part) => part !== undefined);
    if (inner === undefined) break;
    text = inner.trim();
  }
  return text;
}

/** A model's title as one plain line: no control or direction characters, no wrapping quotes. */
export function cleanTitle(value: unknown): string {
  if (typeof value !== "string") return "";
  let line = value.slice(0, 1000)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  line = unwrap(line).replace(/^["“]+(?=[^"”]*$)/, "").trim();
  const title = Array.from(line).slice(0, MAX_TITLE_CHARS).join("").trim();
  return /^untitled$/i.test(title) ? "" : title;
}

/** The artist has the title field open; writing to it would discard what they are typing. */
const editingTitle = () => typeof document !== "undefined" && (document.activeElement?.classList?.contains("song-name") === true || document.activeElement?.classList?.contains("listen-title") === true);

/** Title a song nobody has named. Returns false, changing nothing, when someone has. */
export function autoTitle(value: unknown, placeholder = false): boolean {
  const title = cleanTitle(value);
  if (!title || !store.needsTitle() || editingTitle() || projectHistory.busy()) return false;
  store.setSongName(title, true, placeholder);
  return true;
}

/** The set_song_title tool, shared by the producer, installed agents and `omnisynth call`. */
export function titleSong(args: Record<string, unknown>): string {
  const title = cleanTitle(args.title);
  if (!title) return "Error: title must be a short name for the song.";
  if (projectHistory.busy()) return "Error: Wait for the current project change to finish.";
  if (editingTitle()) return "Error: the artist is naming the song now. Leave the title to them.";
  if (args.replace === true) store.setSongName(title);
  else if (!autoTitle(title)) {
    return `Error: the song is already titled "${store.songName()}". Pass replace=true only if the artist asked to rename it.`;
  }
  return `Song titled "${title}".`;
}
