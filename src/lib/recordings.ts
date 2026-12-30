import { createEffect, createRoot, on } from "solid-js";
import { engine } from "../engine/engine";
import { closeUnfinishedDb, forgetPass, keepPieces, readPieces, unfinishedPasses } from "../engine/unfinished";
import { errorMessage } from "../../shared/errors";
import { store } from "../stores/app";
import { autosave } from "./autosave";
import { projectHistory } from "./history";
import { fileKey, mayPersistLocal, onStudioLeave, studio } from "./site";

/**
 * Keeps a recording safe while it is being made, and puts one that was cut
 * short back into its song: at launch, or whenever that song is opened.
 */
export function keepRecordings(): () => void {
  const { deck } = engine;
  let queue = Promise.resolve();
  let launched = false;
  let lastProject = autosave.id();
  // Passes that threw during this visit to a project (e.g. MAX_AUDIO_TRACKS reached) are not
  // retried on every undo/redo, preventing infinite toast storms while keeping them for the next open.
  const deferred = new Set<string>();

  async function recover(): Promise<void> {
    if (!mayPersistLocal()) return;
    const project = autosave.id();
    if (project !== lastProject) {
      deferred.clear();
      lastProject = project;
    }
    const waiting = (await unfinishedPasses()).filter((pass) => !deck.handles(pass.id) && !deferred.has(pass.id));
    for (const pass of waiting) {
      if (pass.project !== autosave.id()) continue;
      try {
        const blocks = await readPieces(pass.id);
        // Another project may have been opened while the audio was being read.
        if (pass.project !== autosave.id() || projectHistory.busy()) return;
        if (await deck.recover(pass, blocks)) store.showToast(`Your last recording on “${pass.trackName}” was cut short. Everything up to that point is back in the song.`);
      } catch (error) {
        deferred.add(pass.id);
        store.showToast(`Couldn’t bring back an unfinished recording. It is still kept. ${errorMessage(error)}`);
      }
    }
    // In a shared browser it can be from a song of the person before, whose names are not for this one.
    const elsewhere = waiting.filter((pass) => pass.project !== autosave.id() && (!studio || localStorage.getItem(fileKey + pass.project) !== null)).at(-1);
    if (!launched && elsewhere) store.showToast(`A recording from “${elsewhere.projectName}” was cut short. Open that song to get it back.`);
    launched = true;
  }
  const check = () => { queue = queue.then(recover).catch((error) => store.showToast(`Couldn’t bring back an unfinished recording. It is still kept. ${errorMessage(error)}`)); };

  deck.keeper = {
    project: () => ({ id: autosave.id(), name: store.songName() }),
    write: (pass, blocks) => (mayPersistLocal() ? keepPieces(pass, blocks) : Promise.resolve()),
    // Left behind, it would only be looked at again next time.
    forget: (id) => { if (mayPersistLocal()) void forgetPass(id).catch(() => {}); },
    interrupted: check,
  };
  const closing = () => { if (mayPersistLocal()) deck.closing(); };
  window.addEventListener("beforeunload", closing);
  window.addEventListener("pagehide", closing);
  const stopOnLeave = onStudioLeave(() => {
    deck.keeper = null;
    deck.discardRecording();
    window.removeEventListener("beforeunload", closing);
    window.removeEventListener("pagehide", closing);
    closeUnfinishedDb();
  });
  // Opening, undo and redo all end here.
  const dispose = createRoot((dispose) => {
    createEffect(on([autosave.id, projectHistory.busy], ([, busy]) => { if (!busy) check(); }));
    return dispose;
  });
  return () => {
    stopOnLeave();
    dispose();
    deck.keeper = null;
    window.removeEventListener("beforeunload", closing);
    window.removeEventListener("pagehide", closing);
  };
}
