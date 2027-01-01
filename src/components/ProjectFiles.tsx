import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { errorMessage } from "../../shared/errors";
import type { ProjectListing, ProjectVersion } from "../../shared/ipc";
import { listProjects, listVersions, openListedProject, restoreVersion } from "../lib/project-files";
import { importSongFile, listSongs, loadSong, mayReplaceProject, type SavedSong } from "../lib/songs";
import { projectHistory } from "../lib/history";
import { mayPersistLocal, onStudioClear, onStudioLeave, studio } from "../lib/site";
import { store } from "../stores/app";
import "./ProjectFiles.css";

const when = (time: number) => {
  const date = new Date(time), today = new Date();
  const clock = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === today.toDateString()) return `Today, ${clock}`;
  today.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return `Yesterday, ${clock}`;
  return `${date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}, ${clock}`;
};
const title = (fileName: string) => fileName.replace(/\.omnisynth(?:\.json)?$|\.json$/i, "");
const plain = (reason: unknown) => errorMessage(reason).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");
const parts = (count: number) => count === 1 ? "1 track" : `${count} tracks`;

/** Every saved project, or the earlier versions of the open one. */
export default function ProjectFiles(props: { view: "open" | "versions" | null; close: () => void }) {
  let dialog!: HTMLDialogElement;
  const [projects, setProjects] = createSignal<Array<ProjectListing & { open: boolean }>>([]);
  const [songs, setSongs] = createSignal<SavedSong[]>([]);
  const [versions, setVersions] = createSignal<ProjectVersion[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal("");

  let shown = 0;
  let sessionGen = 0;
  const activeSession = (session: number) => session === sessionGen && (!studio || mayPersistLocal());
  const activeTurn = (turn: number) => turn === shown && (!studio || mayPersistLocal());
  function resetView() {
    sessionGen++;
    shown++;
    if (dialog?.open) dialog.close();
    setProjects([]);
    setSongs([]);
    setVersions([]);
    setBusy(false);
    setLoading(false);
    setError("");
    props.close();
  }
  onCleanup(() => { sessionGen++; shown++; });
  onCleanup(onStudioLeave(resetView));
  onCleanup(onStudioClear(resetView));

  async function run(task: (turn: number, session: number) => Promise<unknown>) {
    if (busy() || projectHistory.busy()) return;
    const turn = shown;
    const session = sessionGen;
    if (!activeTurn(turn)) return;
    setBusy(true);
    setError("");
    try { await task(turn, session); }
    catch (reason) { if (activeTurn(turn)) setError(plain(reason)); }
    finally { if (session === sessionGen) setBusy(false); }
  }
  createEffect(on(() => props.view, (view) => {
    // The menu can switch lists while one is loading. Only the latest may fill the dialog.
    const turn = ++shown;
    if (!view) { sessionGen++; setBusy(false); if (dialog.open) dialog.close(); return; }
    setProjects([]); setSongs([]); setVersions([]);
    if (!dialog.open) dialog.showModal();
    setError("");
    setLoading(true);
    const load = async () => {
      if (view === "versions") {
        const found = await listVersions();
        if (activeTurn(turn)) setVersions(found);
        return;
      }
      setSongs(listSongs());
      const found = await listProjects();
      if (activeTurn(turn)) setProjects(found);
    };
    void load().catch((reason) => { if (activeTurn(turn)) setError(plain(reason)); }).finally(() => { if (turn === shown) setLoading(false); });
  }));
  const replace = (open: () => Promise<unknown>) => run(async (turn, session) => {
    if (!(await mayReplaceProject()) || !activeTurn(turn)) return;
    await open();
    if (activeSession(session)) props.close();
  });

  return <dialog ref={dialog} class="project-files" data-testid="project-files" onClose={() => { if (!dialog.open) props.close(); }} onKeyDown={(event) => event.stopPropagation()}>
    <Show when={props.view === "versions"} fallback={<>
      <h2>Open a project</h2>
      <ul>
        <For each={projects()}>{(item) => <li>
          <button disabled={busy() || item.open} title={`${item.folder}/${item.fileName}`} onClick={() => void replace(() => openListedProject(item.id))}>
            <strong>{title(item.fileName)}</strong><small>{item.open ? "Open now" : when(item.modifiedAt)}</small>
          </button>
        </li>}</For>
        <Show when={songs().length}>
          <li class="project-files-head">Library</li>
          <For each={songs()}>{(song) => <li>
            <button disabled={busy()} onClick={() => void replace(() => loadSong(song.key))}>
              <strong>{song.name}</strong><small>{parts(song.tracks)}{song.timestamp ? ` · ${when(song.timestamp)}` : ""}</small>
            </button>
          </li>}</For>
        </Show>
        <Show when={!loading() && !projects().length && !songs().length}><li class="project-files-empty">Your projects appear here once you make some sound.</li></Show>
      </ul>
    </>}>
      <h2>Earlier versions</h2>
      <p>OmniSynth keeps these while it saves “{store.songName()}”. Going back to one can be undone.</p>
      <ul>
        <For each={versions()}>{(item) => <li>
          <button disabled={busy()} onClick={() => void run(async (_turn, session) => { await restoreVersion(item.version); if (!activeSession(session)) return; props.close(); store.showToast(`Back to the version from ${when(item.savedAt)}`); })}>
            <strong>{when(item.savedAt)}{item.version === "unsaved" ? " · could not be saved to the file" : ""}</strong><small>{item.name} · {parts(item.tracks)}</small>
          </button>
        </li>}</For>
        <Show when={!loading() && !versions().length}><li class="project-files-empty">No earlier versions yet. They build up as you work.</li></Show>
      </ul>
    </Show>
    <Show when={error()}><p class="error" role="alert">{error()}</p></Show>
    <footer>
      <Show when={props.view === "open"}><button disabled={busy()} onClick={() => void run(async (_turn, session) => { if (await importSongFile() && activeSession(session)) props.close(); })}>Choose a file…</button></Show>
      <button onClick={() => props.close()}>Close</button>
    </footer>
  </dialog>;
}
