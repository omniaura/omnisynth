import { bridge } from "../agent/client";
import { DEFAULT_STRUDEL } from "../engine/strudel";
import type { OpenedProject } from "../../shared/ipc";
import { autosave, contentOf } from "./autosave";
import { chats } from "./chats";
import { readProject } from "../../shared/project";
import { strudel } from "../engine/strudel";
import { projectHistory } from "./history";
import { openProject, snapshot } from "./projects";
import { openProjectFile } from "./songs";
import { DEFAULT_VISUALS, store } from "../stores/app";
import { mayPersistLocal, onStudioEnter, onStudioLeave } from "./site";

const sessionKey = "omnisynth.lastSession";
// There was exactly one pre-upgrade desktop slot and one v1 transcript.
// Only that first slot can claim it, even if recovery is later discarded.
const claimedKey = "omnisynth.originalChatClaimed";
/** The id of the project to reopen. */
const openKey = "omnisynth.openProject";
const maxChars = 1_000_000;
const warning = "Session recovery unavailable. Use Save a copy to keep your work.";

/** Nothing anyone would miss: no sound, no code and the visuals every project starts with. */
export function isEmptyProject(project: ReturnType<typeof snapshot>): boolean {
  const code = project.strudel?.code.trim() ?? "";
  return !project.tracks.length && !project.audioTracks?.length && !project.sections.length && !project.masterFx?.length &&
    !project.customPatches.length && (!code || code === DEFAULT_STRUDEL.trim()) && (project.visuals ?? DEFAULT_VISUALS).trim() === DEFAULT_VISUALS.trim();
}

function rememberOpen(id: string) {
  if (!mayPersistLocal()) return;
  try { localStorage.setItem(openKey, id); } catch { /* The recovery slot still works. */ }
}

function connectAutosave() {
  // Undefined until the first answer; test copies of the packaged app may not touch files.
  const files = bridge()?.projects;
  autosave.connect({
    available: () => files !== undefined && mayWrite && mayPersistLocal(),
    capture() {
      const project = snapshot();
      return { name: store.songName(), chat: chats.project(), content: contentOf(project), empty: isEmptyProject(project) };
    },
    save: (request) => files!.save(request),
    saveNow: (request) => files!.saveNow(request),
    remember: rememberOpen,
    tell: store.showToast,
  });
}
let mayWrite = false;
let resumeSeq = 0;
let enterRestoreUnsub: (() => void) | undefined;
let stopWatching: (() => void) | undefined;

function clearEnterRestore() {
  enterRestoreUnsub?.();
  enterRestoreUnsub = undefined;
}

// A single desktop recovery slot beside the project's own file. It catches the
// moment between an edit and its save, and songs too new to have a file.
// Debounce grouped edits so fader motion and playback don't serialize on every tick.
function watchSession(slot = true) {
  if (!mayPersistLocal()) return;
  clearEnterRestore();
  stopWatching?.();
  stopWatching = undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let warned = false;
  let disarmed = false;
  function remember() {
    clearTimeout(timer);
    timer = undefined;
    if (!slot || disarmed || !mayPersistLocal()) return;
    // Pending edits were flushed before the exclusive operation. Never
    // overwrite that complete state with a partially imported project.
    if (projectHistory.busy()) return;
    try {
      const project = snapshot();
      const json = JSON.stringify({...project, localChatProject:chats.project(), projectId:autosave.id(), ahead:autosave.ahead(contentOf(project))});
      if (json.length > maxChars) throw Error("Session too large");
      if (disarmed || !mayPersistLocal()) return;
      localStorage.setItem(sessionKey, json);
      try { localStorage.setItem(claimedKey, "1"); } catch { store.showToast("Session saved, but chat recovery metadata could not be recorded."); }
      warned = false;
    } catch {
      if (mayPersistLocal()) {
        try { localStorage.removeItem(sessionKey); } catch { /* storage unavailable */ }
      }
      // A song too big for this slot is still safe in its file, unless that cannot be written.
      if (!warned && ["off", "failed"].includes(autosave.current().state)) {
        store.showToast(warning);
        warned = true;
      }
    }
  }
  projectHistory.onEdit(() => {
    if (disarmed || !mayPersistLocal()) return;
    autosave.touch();
    clearTimeout(timer);
    timer = setTimeout(remember, 300);
  }, () => {
    if (disarmed || !mayPersistLocal()) return;
    if (timer !== undefined) remember();
    void autosave.flush();
  });
  const closing = () => {
    if (disarmed || !mayPersistLocal()) return;
    if (timer !== undefined) remember();
    if (!projectHistory.busy()) autosave.closing();
  };
  window.addEventListener("beforeunload", closing);
  window.addEventListener("pagehide", closing);
  let enterSeq = 0;
  const stopLeave = onStudioLeave(() => {
    enterSeq++;
    disarmed = true;
    mayWrite = false;
    clearTimeout(timer);
    timer = undefined;
    autosave.disconnect();
    window.removeEventListener("beforeunload", closing);
    window.removeEventListener("pagehide", closing);
  });
  const stopEnter = onStudioEnter(() => {
    if (!disarmed || !mayPersistLocal()) return;
    const seq = ++enterSeq;
    disarmed = false;
    window.addEventListener("beforeunload", closing);
    window.addEventListener("pagehide", closing);
    connectAutosave();
    void (bridge()?.projects.list().then((list) => list !== null, () => true) ?? Promise.resolve(false)).then((ok) => {
      if (seq === enterSeq && !disarmed && mayPersistLocal()) mayWrite = ok;
    });
  });
  stopWatching = () => {
    enterSeq++;
    disarmed = true;
    clearTimeout(timer);
    timer = undefined;
    stopLeave();
    stopEnter();
    window.removeEventListener("beforeunload", closing);
    window.removeEventListener("pagehide", closing);
  };
}

// Only reuse the visuals already selected by desktop preferences.
// Unexecuted imports stay staged in the editor.
function restoreVisuals(active: string, saved: string | undefined) {
  store.syncProjectVisuals(active, saved !== undefined && saved !== active ? saved : null);
}

function newer(slot: string | null, file: OpenedProject): boolean {
  try {
    const kept = JSON.parse(slot ?? "null");
    return kept?.projectId === file.id && kept.ahead === true && kept.timestamp > (JSON.parse(file.json).timestamp ?? 0);
  } catch { return false; }
}

export async function resumeSession() {
  const seq = ++resumeSeq;
  clearEnterRestore();
  let readable = false;
  let left = false;
  let watched = false;
  const scheduleEnterRestore = () => {
    if (watched || enterRestoreUnsub) return;
    enterRestoreUnsub = onStudioEnter(() => {
      clearEnterRestore();
      if (mayPersistLocal()) void resumeSession();
    });
  };
  const leaveUnsub = onStudioLeave(() => {
    left = true;
    if (seq === resumeSeq) {
      mayWrite = false;
      autosave.disconnect();
      scheduleEnterRestore();
    }
  });
  const aborted = () => left || seq !== resumeSeq || !mayPersistLocal();
  const startWatch = (slot = true) => {
    watched = true;
    watchSession(slot);
  };
  try {
    const canList = await bridge()?.projects.list().then((list) => list !== null, () => true) ?? false;
    // If browser-studio sign-out/eviction happened before or during `projects.list()`, stop immediately
    // so we never read another account's localStorage slot or open a project in an evicted tab.
    if (aborted()) return;
    mayWrite = canList;
    connectAutosave();
    const last = localStorage.getItem(openKey);
    let file: OpenedProject | null = null;
    try {
      if (last && mayWrite) file = await bridge()!.projects.open(last).catch(() => null);
      if (aborted()) return;
      const slot = localStorage.getItem(sessionKey);
      // The file is the project, even if something else has changed it since. The slot wins only with
      // edits that never reached the file. After a crash it can also be older than the file.
      const raw = file && !newer(slot, file) ? null : slot;
      if (raw === null && file) {
        const activeVisuals = store.visuals();
        readable = true;
        await openProjectFile(file);
        if (aborted()) return;
        restoreVisuals(activeVisuals, snapshot().visuals);
        projectHistory.clear();
        startWatch();
        return;
      }
      const claimed = localStorage.getItem(claimedKey) === "1";
      if (raw === null && claimed) store.changeChat(() => chats.open());
      if (raw !== null) {
        if (raw.length > maxChars) throw Error("Session too large");
        const project = readProject(raw) as ReturnType<typeof readProject> & {localChatProject?: string; projectId?: string; ahead?: boolean};
        readable = true;
        if (!project.localChatProject) {
          project.localChatProject = claimed ? crypto.randomUUID() : "legacy";
          const migrated = JSON.stringify(project);
          if (migrated.length > maxChars) throw Error("Session too large");
          if (mayPersistLocal()) localStorage.setItem(sessionKey, migrated);
        }
        // The text editor persists each keystroke. Keep any newer draft after
        // an abrupt exit between an edit and the debounced snapshot.
        const draft = strudel.captureProject();
        if (project.strudel && localStorage.getItem("omnisynth.strudel.code") !== null) project.strudel = draft;
        const activeVisuals = store.visuals();
        await openProject(project, project.localChatProject, false, project.projectId);
        if (aborted()) return;
        restoreVisuals(activeVisuals, project.visuals);
        projectHistory.clear();
        if (!claimed && mayPersistLocal()) localStorage.setItem(claimedKey, "1");
        // The slot can be ahead of the file, and songs from before autosave have none.
        const mine = file?.id === project.projectId ? file : null;
        // A shared song that was only listened to still needs none.
        const untouched = !mine && project.projectId !== undefined && project.ahead === false;
        autosave.opened(autosave.id(), mine ? contentOf(readProject(mine.json)) : untouched ? contentOf(snapshot()) : null, mine ?? undefined);
        autosave.touch();
      }
    } catch {
      if (aborted()) return;
      if (readable) {
        // Leave the last good copy for a retry: whatever half-loaded is a new
        // project, which saves to a file of its own and stays out of the slot.
        autosave.opened(crypto.randomUUID(), null);
        // The next launch tries the project itself again.
        if (mayPersistLocal()) {
          try { if (last) localStorage.setItem(openKey, last); else localStorage.removeItem(openKey); } catch { /* Its recovery slot is still there. */ }
        }
        store.showToast("Couldn’t reopen the last project. It is kept as it was, and new work saves separately.");
        startWatch(false);
        return;
      }
      if (mayPersistLocal()) {
        try { localStorage.removeItem(sessionKey); } catch { /* storage unavailable */ }
      }
      store.showToast("Could not reopen the previous session. Choose Open to find your saved projects.");
    }
    if (aborted()) return;
    startWatch();
  } finally {
    leaveUnsub?.();
    if (seq === resumeSeq && aborted()) {
      mayWrite = false;
      autosave.disconnect();
      scheduleEnterRestore();
    }
  }
}
