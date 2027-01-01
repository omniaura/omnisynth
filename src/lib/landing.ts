import { createSignal } from "solid-js";
import { fromLink, isSongPath, site } from "../../shared/project";
import { strudel } from "../engine/strudel";
import { store } from "../stores/app";
import { mayPersistLocal, onStudioClear, onStudioLeave, studio, webBuild as web } from "./site";
import { openProject } from "./projects";

/** A song someone opened from a link. It is read once per page load, wherever it ends up showing. */
const arrived = web && (location.hash.startsWith("#p=") || isSongPath(location.pathname));
let handled = !arrived;
let landingGen = 0;
onStudioLeave(() => { landingGen++; });
onStudioClear(() => { landingGen++; });

/** Showing the page made for listening instead of the studio. */
export const [listening, setListening] = createSignal(arrived && !studio);

export async function openLanding(mayReplace: () => boolean | Promise<boolean>): Promise<void> {
  if (handled) return;
  handled = true;
  const gen = landingGen;
  const alive = () => gen === landingGen && (!studio || mayPersistLocal());
  if (!alive()) return;
  let edition: { handle: string; url: string } | undefined;
  const file = await fromLink(site + location.pathname + location.hash, (info) => { edition = info; });
  if (!alive()) return;
  if (!(await mayReplace()) || !alive()) return;
  await openProject(file);
  if (!alive()) return;
  if (edition) {
    store.setEditionProducer(edition.handle);
    if (!studio) history.replaceState(null, "", new URL(edition.url).pathname);
  }
  // This is their own copy now. The song's address would bring the original back over it on a reload.
  if (studio) {
    history.replaceState(null, "", "/");
    // Someone else's visuals wait for Run after a reload, like those in an opened file.
    if (mayPersistLocal()) localStorage.removeItem("omnisynth.visuals");
  }
  document.title = store.songName() + " · OmniSynth";
  // A song written as code runs that code when played, so it opens where the code can be read first.
  if (strudel.selected() === "strudel") setListening(false);
}
