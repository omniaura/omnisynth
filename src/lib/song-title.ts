import { store } from "../stores/app";
import { projectHistory } from "./history";

const MAX_TITLE_CHARS = 80;

/** Added to a turn while the song has no title. Text-only prompts have no brief to take one from. */
export const TITLE_NOTE = "This song has no title yet. If the artist is asking for music, call set_song_title once, early, with an evocative original title of two to four words that suits it. If they gave a title, use theirs. Do not title a song just to answer a question.";

/** A model's title as one plain line: no control or direction characters, no wrapping quotes. */
export function cleanTitle(value: unknown): string {
  if (typeof value !== "string") return "";
  const line = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(["'“‘*_]+)(.*?)["'”’*_]+$/, "$2")
    .trim();
  const title = Array.from(line).slice(0, MAX_TITLE_CHARS).join("").trim();
  return /^untitled$/i.test(title) ? "" : title;
}

/** The artist has the title field open; writing to it would discard what they are typing. */
const editingTitle = () => typeof document !== "undefined" && document.activeElement?.classList?.contains("song-name") === true;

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
  if (args.replace === true) {
    if (editingTitle()) return "Error: the artist is naming the song now. Leave the title to them.";
    store.setSongName(title);
  }
  else if (!autoTitle(title)) {
    return store.needsTitle()
      ? projectHistory.busy()
        ? "Error: Wait for the current project change to finish."
        : "Error: the artist is naming the song now. Leave the title to them."
      : `Error: the song is already titled "${store.songName()}". Pass replace=true only if the artist asked to rename it.`;
  }
  return `Song titled "${title}".`;
}
