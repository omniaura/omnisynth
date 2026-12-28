import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { bridge } from "../agent/client";
import { fresh, openProject, paste, publish, share } from "../lib/projects";
import { exportSongFile, importSongFile, saveSong } from "../lib/songs";
import { keys } from "../lib/keys";
import DittoFiles from "./DittoFiles";
import Icon from "./Icon";
import Menu, { MenuItem } from "./Menu";
import { maxBytes, readProject, site } from "../../shared/project";
import { store } from "../stores/app";
import { producerUrl } from "../../shared/producer";
import { projectHistory } from "../lib/history";
import { openLanding } from "../lib/landing";
import { exportSongAs } from "../lib/export-song";
import { errorMessage } from "../../shared/errors";

const web = import.meta.env.MODE === "web";
// Retain an interrupted import in the dialog, never in a share field.
// Drop the fragment so pasting the same URL fires hashchange again.
let pendingImport = "";
function clearCredit() {
  store.setEditionProducer("");
  if (!web) return;
  history.replaceState(null, "", "/project/");
  document.title = store.songName() + " · OmniSynth";
}
/** The mounted project controls; lets a button elsewhere in the bar start one of their actions. */
let act: ((name: string) => void) | undefined;
export const projectAction = (name: string) => act?.(name);

/** Credits, license and source links the browser studio has to keep in view. */
export function WebNotice() {
  return <div class="web-notice">
    <Show when={store.editionProducer()}><span>Original by <a href={producerUrl(store.editionProducer())}>@{store.editionProducer()}</a></span></Show>
    <span>Play runs project code. Only run music you trust.</span>
    <a href="/workstation/NOTICES.txt">Licenses</a>
    <a href="/workstation/source.tar.gz" download="omnisynth-source.tar.gz">Source · AGPLv3</a>
  </div>;
}

export default function Projects(props: { simple?: boolean; empty?: boolean }) {
  let picker!: HTMLInputElement;
  let dialog!: HTMLDialogElement;
  let field!: HTMLTextAreaElement;
  let exporter!: HTMLDialogElement;
  const [exporting, setExporting] = createSignal("");
  async function exportAs(kind: "mix" | "stems") {
    if (exporting()) return;
    setExporting(kind === "mix" ? "Making your song… this can take a minute." : "Making each part… this can take a few minutes.");
    try {
      const path = await exportSongAs(kind);
      if (path) { exporter.close(); store.showToast(`Saved to ${path}`); }
    } catch (error) { setExportError(errorMessage(error)); }
    finally { setExporting(""); }
  }
  const [exportError, setExportError] = createSignal("");
  const [sharing, setSharing] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [message, setMessage] = createSignal("");
  const [error, setError] = createSignal("");
  const replace = () => confirm("Replace this project? You can undo to return to it.");
  async function run(task: () => Promise<unknown>) {
    if (busy() || projectHistory.busy()) return;
    setBusy(true);
    setError("");
    try { await task(); }
    catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (dialog.open) setMessage(reason);
      else setError(reason);
    } finally { setBusy(false); }
  }
  function action(name: string) {
    void run(async () => {
      if (name === "new" && store.running() !== "idle") {
        throw Error("Stop Producer or wait for the current turn before switching projects.");
      }
      if (name === "new" && replace()) { await fresh(); clearCredit(); }
      if (name === "open") {
        if (web) picker.click();
        else await importSongFile();
      }
      if (name === "save") await exportSongFile();
      if (name === "share" || name === "import") {
        setSharing(name === "share");
        setMessage("");
        field.value = sharing() ? "" : pendingImport;
        if (sharing()) {
          try { field.value = await share(); }
          catch (error) {
            if (web) throw error;
            setMessage(error instanceof Error ? error.message : String(error));
          }
        }
        dialog.showModal();
        field.focus();
        field.select();
      }
    });
  }
  function openExport() { setExportError(""); exporter.showModal(); }
  function saveToLibrary() {
    const name = store.songName() || "Untitled";
    try { saveSong(name); store.showToast(`Saved “${name}” to your library`); }
    catch { store.showToast("Could not save song (storage unavailable or full)"); }
  }
  onMount(() => {
    act = action;
    onCleanup(() => { if (act === action) act = undefined; });
    const off = bridge()?.onProjectAction?.(action);
    if (off) onCleanup(off);
    if (!web) return;
    // Opening a portable URL while already at /project/ is a same-document
    // navigation. Don't leave the old project under the newly pasted link.
    const onPortable = () => {
      if (location.pathname !== "/project/" || !location.hash.startsWith("#p=")) return;
      const link = site + location.pathname + location.hash;
      pendingImport = link;
      dialog.close();
      history.replaceState(null, "", "/project/");
      if (busy() || projectHistory.busy()) {
        setError("Wait for the current project change to finish, then choose Import link to retry.");
        return;
      }
      if (!replace()) return;
      void run(async () => { await paste(link); if (pendingImport === link) pendingImport = ""; clearCredit(); });
    };
    window.addEventListener("hashchange", onPortable);
    onCleanup(() => window.removeEventListener("hashchange", onPortable));
    void run(() => openLanding(() => !(projectHistory.canUndo() || store.songName() !== "Untitled") || replace()));
  });
  return <div class="projects">
    <Show when={props.simple} fallback={
      <Menu label="Project menu" testid="project-menu" trigger={<Icon name="chevron" size={16} />}>
        <MenuItem keys={web ? undefined : keys("N")} onClick={() => action("new")}>New</MenuItem>
        <MenuItem keys={web ? undefined : keys("O")} onClick={() => action("open")}>Open</MenuItem>
        <MenuItem keys={web ? undefined : keys("Shift+O")} onClick={() => action("import")}>Import link</MenuItem>
        <hr />
        <MenuItem keys={web ? undefined : keys("S")} onClick={() => action("save")}>Save project</MenuItem>
        <MenuItem disabled={projectHistory.busy()} onClick={saveToLibrary}>Save to library</MenuItem>
        <Show when={window.omnisynth?.artifacts}><DittoFiles /></Show>
        <Show when={!props.empty}><MenuItem onClick={() => action("share")}>Share</MenuItem></Show>
        <Show when={!web}>
          <hr />
          <MenuItem disabled={projectHistory.busy()} onClick={openExport} testid="export">Export</MenuItem>
        </Show>
      </Menu>
    }>
      <button onClick={() => action("new")}>New</button>
      <button onClick={() => action("open")}>Open</button>
      <Show when={!web && !props.empty}><button disabled={projectHistory.busy()} onClick={openExport} data-testid="export">Export</button></Show>
      <Show when={!props.empty}><button class="btn-primary" onClick={() => action("share")}>Share</button></Show>
    </Show>
    <Show when={busy()}><span class="projects-busy">Working…</span></Show>
    <Show when={error()}><button class="error" title="Dismiss" onClick={() => setError("")}>{error()} ×</button></Show>
    <input hidden ref={picker} type="file" accept=".omnisynth,.json" onChange={() => {
      const file = picker.files?.[0];
      picker.value = "";
      if (file && replace()) void run(async () => {
        if (file.size > maxBytes) throw Error("Project exceeds 16 MB.");
        await openProject(readProject(await file.text()));
        clearCredit();
      });
    }} />
    <dialog ref={exporter} onKeyDown={(event) => event.stopPropagation()} onCancel={(event) => { if (exporting()) event.preventDefault(); }}>
      <h2>Export</h2>
      <div class="export-choices">
        <button disabled={Boolean(exporting())} onClick={() => void exportAs("mix")} data-testid="export-mix"><strong>Finished song</strong><span>One audio file (WAV) with everything you hear, your voice included.</span></button>
        <button disabled={Boolean(exporting())} onClick={() => void exportAs("stems")} data-testid="export-stems"><strong>For another music app</strong><span>A folder with every part as its own WAV, plus MIDI. For Logic, Ableton, Studio One and others.</span></button>
      </div>
      <p role="status">{exporting()}</p>
      <Show when={exportError()}><p class="error" role="alert">{exportError()}</p></Show>
      <button disabled={Boolean(exporting())} onClick={() => exporter.close()}>Close</button>
    </dialog>
    <dialog ref={dialog} onKeyDown={e => e.stopPropagation()}>
      <h2>{sharing() ? "Share this song" : "Import share link"}</h2>
      <p>{sharing() ? "Anyone with the link can play it in a browser, take it apart and make their own version. The link is a permanent copy and cannot be taken back." :
        "Paste a share.omnisynth.music project link. Only press Play or Run if you trust the code."}</p>
      <textarea aria-label="Project link" ref={field} readOnly={sharing()} placeholder="https://share.omnisynth.music/project/…" />
      <Show when={sharing() && store.song.audioTracks.some((track) => track.clips.length)}><p>Your recorded voice stays on this computer. The link has the beat without it.</p></Show>
      <p role="status">{message()}</p>
      <Show when={sharing() && !web}>
        <button disabled={busy()} onClick={() => void run(async () => {
          field.value = await publish();
          field.select();
          setMessage("Unlisted link created. Add it to your public Ditto profile to feature this project. Revoke in Ditto Files.");
        })}>Publish with Ditto</button>
      </Show>
      <button onClick={() => dialog.close()}>Close</button>
      <button class="btn-primary" disabled={busy()} onClick={() => void run(async () => {
        if (sharing()) {
          if (!field.value) return;
          // Electron denies async clipboard writes. Copy the selection during the click.
          field.focus();
          field.select();
          try {
            if (web && navigator.clipboard?.writeText) await navigator.clipboard.writeText(field.value);
            else if (!document.execCommand("copy")) throw new Error("Copy unavailable");
            setMessage("Copied link");
          } catch {
            setMessage("Link selected. Press ⌘C or Ctrl+C to copy it.");
          }
        } else if (replace()) {
          const link = field.value;
          await paste(link);
          if (pendingImport === link) pendingImport = "";
          clearCredit();
          dialog.close();
        }
      })}>{sharing() ? "Copy link" : "Import project"}</button>
    </dialog>
  </div>;
}
