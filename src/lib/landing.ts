import { createSignal } from "solid-js";
import { fromLink, site } from "../../shared/project";
import { strudel } from "../engine/strudel";
import { store } from "../stores/app";
import { openProject } from "./projects";

/** A song someone opened from a link. It is read once per page load, wherever it ends up showing. */
const web = import.meta.env.MODE === "web";
const arrived = web && (location.hash.startsWith("#p=") || /^\/project\/[^/]/.test(location.pathname));
let handled = !arrived;

/** Showing the page made for listening instead of the studio. */
export const [listening, setListening] = createSignal(arrived);

export async function openLanding(mayReplace: () => boolean): Promise<void> {
  if (handled) return;
  handled = true;
  let edition: { handle: string; url: string } | undefined;
  const file = await fromLink(site + location.pathname + location.hash, (info) => { edition = info; });
  if (!mayReplace()) return;
  await openProject(file);
  if (edition) {
    store.setEditionProducer(edition.handle);
    history.replaceState(null, "", new URL(edition.url).pathname);
  }
  document.title = store.songName() + " · OmniSynth";
  // A song written as code runs that code when played, so it opens where the code can be read first.
  if (strudel.selected() === "strudel") setListening(false);
}
