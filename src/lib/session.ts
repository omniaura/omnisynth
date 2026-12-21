import { chats } from "./chats";
import { readProject } from "../../shared/project";
import { strudel } from "../engine/strudel";
import { projectHistory } from "./history";
import { openProject, snapshot } from "./projects";
import { store } from "../stores/app";

const sessionKey = "omnisynth.lastSession";
// There was exactly one pre-upgrade desktop slot and one v1 transcript.
// Only that first slot can claim it, even if recovery is later discarded.
const claimedKey = "omnisynth.originalChatClaimed";
const maxChars = 1_000_000;
const warning = "Session recovery unavailable. Use Save project to keep your work.";

// A single desktop recovery slot, never a write to a user's project file.
// Debounce grouped edits so fader motion and playback don't serialize on every tick.
function watchSession() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let warned = false;
  function remember() {
    clearTimeout(timer);
    timer = undefined;
    // Pending edits were flushed before the exclusive operation. Never
    // overwrite that complete state with a partially imported project.
    if (projectHistory.busy()) return;
    try {
      const json = JSON.stringify({...snapshot(), localChatProject:chats.project()});
      if (json.length > maxChars) throw Error("Session too large");
      localStorage.setItem(sessionKey, json);
      try { localStorage.setItem(claimedKey, "1"); } catch { store.showToast("Session saved, but chat recovery metadata could not be recorded."); }
      warned = false;
    } catch {
      try { localStorage.removeItem(sessionKey); } catch { /* storage unavailable */ }
      if (!warned) store.showToast(warning);
      warned = true;
    }
  }
  projectHistory.onEdit(() => {
    clearTimeout(timer);
    timer = setTimeout(remember, 300);
  }, () => {
    if (timer !== undefined) remember();
  });
  window.addEventListener("beforeunload", remember);
  window.addEventListener("pagehide", remember);
}

export async function resumeSession() {
  let readable = false;
  try {
    const raw = localStorage.getItem(sessionKey);
    const claimed = localStorage.getItem(claimedKey) === "1";
    if (raw === null && claimed) store.changeChat(() => chats.open());
    if (raw !== null) {
      if (raw.length > maxChars) throw Error("Session too large");
      const project = readProject(raw) as ReturnType<typeof readProject> & {localChatProject?: string};
      readable = true;
      if (!project.localChatProject) {
        project.localChatProject = claimed ? crypto.randomUUID() : "legacy";
        const migrated = JSON.stringify(project);
        if (migrated.length > maxChars) throw Error("Session too large");
        localStorage.setItem(sessionKey, migrated);
      }
      // The text editor persists each keystroke. Keep any newer draft after
      // an abrupt exit between an edit and the debounced snapshot.
      const draft = strudel.captureProject();
      if (project.strudel && localStorage.getItem("omnisynth.strudel.code") !== null) project.strudel = draft;
      const activeVisuals = store.visuals();
      await openProject(project, project.localChatProject);
      // Only reuse the visuals already selected by desktop preferences.
      // Unexecuted imports stay staged in the editor.
      store.syncProjectVisuals(
        activeVisuals,
        project.visuals !== undefined && project.visuals !== activeVisuals ? project.visuals : null,
      );
      projectHistory.clear();
      if (!claimed) localStorage.setItem(claimedKey, "1");
    }
  } catch {
    if (readable) {
      // Leave the last good copy for a retry. In particular, don't register
      // an exit handler that would overwrite it with a half-loaded project.
      store.showToast("Recovery paused. Previous session kept for retry. Save new work before quitting.");
      return;
    }
    try { localStorage.removeItem(sessionKey); } catch { /* storage unavailable */ }
    store.showToast("Could not reopen the previous session. Open your saved project to continue.");
  }
  watchSession();
}
