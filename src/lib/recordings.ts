import { createEffect, createRoot, on } from "solid-js";
import { engine } from "../engine/engine";
import { closeTakesDb } from "../engine/takes";
import { closeUnfinishedDb, forgetPass, keepPieces, readPieces, unfinishedPasses } from "../engine/unfinished";
import { errorMessage } from "../../shared/errors";
import { store } from "../stores/app";
import { autosave } from "./autosave";
import { projectHistory } from "./history";
import { fileKey, mayPersistLocal, onStudioEnter, onStudioLeave, studio } from "./site";

/**
 * Keeps a recording safe while it is being made, and puts one that was cut
 * short back into its song: at launch, or whenever that song is opened.
 */
export function keepRecordings(): () => void {
  const { deck } = engine;
  let queue = Promise.resolve();
  let launched = false;
  let lastProject = autosave.id();
  let armed = false;
  let disposed = false;
  let leaveSeq = 0;
  // Passes that threw during this visit to a project (e.g. MAX_AUDIO_TRACKS reached) are not
  // retried on every undo/redo, preventing infinite toast storms while keeping them for the next open.
  const deferred = new Set<string>();
  const isStale = (seq: number) => disposed || !armed || seq !== leaveSeq || !mayPersistLocal();

  async function recover(): Promise<void> {
    const seq = leaveSeq;
    if (isStale(seq)) return;
    const project = autosave.id();
    if (project !== lastProject) {
      deferred.clear();
      lastProject = project;
    }
    const waiting = (await unfinishedPasses()).filter((pass) => !deck.handles(pass.id) && !deferred.has(pass.id));
    if (isStale(seq)) return;
    for (const pass of waiting) {
      if (isStale(seq)) return;
      if (pass.project !== autosave.id()) continue;
      try {
        const blocks = await readPieces(pass.id);
        // Another project may have been opened or the studio session left while the audio was being read.
        if (isStale(seq) || pass.project !== autosave.id() || projectHistory.busy()) return;
        const recovered = await deck.recover(pass, blocks);
        if (isStale(seq)) return;
        if (recovered) store.showToast(`Your last recording on “${pass.trackName}” was cut short. Everything up to that point is back in the song.`);
      } catch (error) {
        if (isStale(seq)) return;
        deferred.add(pass.id);
        store.showToast(`Couldn’t bring back an unfinished recording. It is still kept. ${errorMessage(error)}`);
      }
    }
    if (isStale(seq)) return;
    // In a shared browser it can be from a song of the person before, whose names are not for this one.
    const elsewhere = waiting.filter((pass) => pass.project !== autosave.id() && (!studio || localStorage.getItem(fileKey + pass.project) !== null)).at(-1);
    if (!launched && elsewhere) store.showToast(`A recording from “${elsewhere.projectName}” was cut short. Open that song to get it back.`);
    launched = true;
  }
  const check = () => {
    const seq = leaveSeq;
    queue = queue.then(recover).catch((error) => {
      if (isStale(seq)) return;
      store.showToast(`Couldn’t bring back an unfinished recording. It is still kept. ${errorMessage(error)}`);
    });
  };

  const keeper = {
    project: () => ({ id: autosave.id(), name: store.songName() }),
    write: (pass: Parameters<typeof keepPieces>[0], blocks: Parameters<typeof keepPieces>[1]) => (mayPersistLocal() ? keepPieces(pass, blocks) : Promise.resolve()),
    // Left behind, it would only be looked at again next time.
    forget: (id: string) => { if (mayPersistLocal()) void forgetPass(id).catch(() => {}); },
    interrupted: check,
  };
  const closing = () => { if (mayPersistLocal()) deck.closing(); };
  const arm = () => {
    if (disposed || armed) return;
    armed = true;
    deck.keeper = keeper;
    window.addEventListener("beforeunload", closing);
    window.addEventListener("pagehide", closing);
  };
  const disarm = (discard: boolean) => {
    if (discard) leaveSeq++;
    armed = false;
    deck.keeper = null;
    if (discard) deck.discardRecording();
    window.removeEventListener("beforeunload", closing);
    window.removeEventListener("pagehide", closing);
    if (discard) {
      closeUnfinishedDb();
      closeTakesDb();
    }
  };

  arm();
  const stopOnLeave = onStudioLeave(() => disarm(true));
  const stopOnEnter = onStudioEnter(() => {
    if (disposed || !mayPersistLocal()) return;
    arm();
    check();
  });
  // Opening, undo and redo all end here.
  const dispose = createRoot((dispose) => {
    createEffect(on([autosave.id, projectHistory.busy], ([, busy]) => {
      if (busy) return;
      if (!armed && mayPersistLocal()) arm();
      check();
    }));
    return dispose;
  });
  return () => {
    disposed = true;
    stopOnLeave();
    stopOnEnter();
    dispose();
    disarm(false);
  };
}
