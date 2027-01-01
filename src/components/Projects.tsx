import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { bridge } from "../agent/client";
import { fresh, openProject, paste, share } from "../lib/projects";
import { exportSongFile, mayReplaceProject, projectContainsUntrustedCode } from "../lib/songs";
import { saveProjectNow } from "../lib/project-files";
import { autosave } from "../lib/autosave";
import ProjectFiles from "./ProjectFiles";
import Publish from "./Publish";
import { keys } from "../lib/keys";
import DittoFiles from "./DittoFiles";
import Icon from "./Icon";
import Menu, { MenuItem } from "./Menu";
import { isSongPath, maxBytes, readProject, site } from "../../shared/project";
import { strudel } from "../engine/strudel";
import { hasUnreviewedImportedCode } from "../lib/play-guard";
import { store } from "../stores/app";
import { producerUrl } from "../../shared/producer";
import { projectHistory } from "../lib/history";
import { openLanding } from "../lib/landing";
import { exportStems } from "../lib/export-song";
import { mastering } from "../lib/mastering";
import Master from "./Master";
import { errorMessage } from "../../shared/errors";
import { onStudioClear, player, studio, studioLink, webBuild as web } from "../lib/site";

// Retain an interrupted import in the dialog, never in a share field.
// Drop the fragment so pasting the same URL fires hashchange again.
let pendingImport = "";
onStudioClear(() => { pendingImport = ""; });
function clearCredit() {
  store.setEditionProducer("");
  if (!web) return;
  history.replaceState(null, "", studio ? "/" : "/project/");
  document.title = store.songName() + " · OmniSynth";
}
/** The mounted project controls; lets a button elsewhere in the bar start one of their actions. */
let act: ((name: string) => void) | undefined;
export const projectAction = (name: string) => act?.(name);

/** Credits, license and source links the browser studio has to keep in view. */
export function WebNotice() {
  return <Show when={!studio} fallback={
    <Show when={store.editionProducer()}><div class="web-notice"><span>Your copy of a song by <a href={producerUrl(store.editionProducer())} target="_blank" rel="noopener">@{store.editionProducer()}</a></span></div></Show>
  }><div class="web-notice">
    <Show when={store.editionProducer()}><span>Original by <a href={producerUrl(store.editionProducer())}>@{store.editionProducer()}</a></span></Show>
    <span>Play runs project code. Only run music you trust.</span>
    <Show when={studioLink("/")}><button onClick={() => void openInStudio()}>Open in the studio</button></Show>
    <a href="/workstation/NOTICES.txt">Licenses</a>
    <a href="/workstation/source.tar.gz" download="omnisynth-source.tar.gz">Source · AGPLv3</a>
  </div></Show>;
}

/** Carry this song to the signed-in studio, with any changes made here. */
export async function openInStudio(opts?: { toneOnly?: boolean }): Promise<void> {
  try {
    // An untouched song keeps its own address, and with it the credit to whoever made it,
    // unless a Tone-only handoff (from Listen view) needs to strip hidden unreviewed code.
    const hasHiddenUntrustedCode = Boolean(
      opts?.toneOnly && hasUnreviewedImportedCode({ visualsDraft: store.visualsDraft(), isUntrustedStrudelDraft: strudel.isUntrustedDraft() }),
    );
    const link = studioLink(
      projectHistory.canUndo() || !isSongPath(location.pathname) || hasHiddenUntrustedCode
        ? await share(opts)
        : location.href,
    );
    if (link) location.assign(link);
  } catch (error) { store.showToast(errorMessage(error)); }
}

/** Whether the open project is safely in its file. */
export function SaveStatus() {
  const project = () => autosave.current();
  const text = () => ({ new: "", off: "", saving: "Saving…", saved: "Saved", failed: "Not saved" })[project().state];
  return <Show when={!player && text()}>
    <span class="save-status" classList={{ failed: project().state === "failed" }} role="status" data-testid="save-status" data-state={project().state}
      title={project().state === "failed" ? project().error : project().path ?? undefined}>{text()}</span>
  </Show>;
}

export default function Projects(props: { simple?: boolean; empty?: boolean }) {
  let picker!: HTMLInputElement;
  let dialog!: HTMLDialogElement;
  let field!: HTMLTextAreaElement;
  let exporter!: HTMLDialogElement;
  const [exporting, setExporting] = createSignal("");
  async function stems() {
    if (exporting()) return;
    setExportError("");
    setExporting("Making each part… this can take a few minutes.");
    try {
      const path = await exportStems();
      if (path) { exporter.close(); store.showToast(`Saved to ${path}`); }
    } catch (error) { setExportError(errorMessage(error)); }
    finally { setExporting(""); }
  }
  const [exportError, setExportError] = createSignal("");
  const [sharing, setSharing] = createSignal(false);
  const [files, setFiles] = createSignal<"open" | "versions" | null>(null);
  const [publishing, setPublishing] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [message, setMessage] = createSignal("");
  const [error, setError] = createSignal("");
  const replace = () => player ? confirm("Replace this project? You can undo to return to it.") : mayReplaceProject();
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
      if (name === "new" && await replace()) { await fresh(); clearCredit(); }
      if (name === "open") {
        if (player) picker.click();
        else setFiles("open");
      }
      if (name === "save" && !player) {
        const file = await saveProjectNow();
        store.showToast(file ? `Saved to “${file}”` : "Nothing to save yet");
      }
      if (name === "copy") await exportSongFile();
      if (name === "versions") setFiles("versions");
      if (name === "share" && !player) setPublishing(true);
      else if (name === "share" || name === "import") {
        setSharing(name === "share");
        setMessage("");
        field.value = sharing() ? "" : pendingImport;
        if (sharing()) field.value = await share();
        dialog.showModal();
        field.focus();
        field.select();
      }
    });
  }
  function openExport() { setExportError(""); exporter.showModal(); }
  onMount(() => {
    act = action;
    onCleanup(() => { if (act === action) act = undefined; });
    const off = bridge()?.onProjectAction?.(action);
    if (off) onCleanup(off);
    if (!web) return;
    // Opening a portable URL while already at /project/ is a same-document
    // navigation. Don't leave the old project under the newly pasted link.
    const onPortable = () => {
      if (location.pathname !== (studio ? "/" : "/project/") || !location.hash.startsWith("#p=")) return;
      const link = site + "/project/" + location.hash;
      pendingImport = link;
      dialog.close();
      history.replaceState(null, "", location.pathname);
      if (busy() || projectHistory.busy()) {
        setError("Wait for the current project change to finish, then choose Import link to retry.");
        return;
      }
      if (!confirm("Replace this project? You can undo to return to it.")) return;
      void run(async () => { await paste(link); if (pendingImport === link) pendingImport = ""; clearCredit(); });
    };
    window.addEventListener("hashchange", onPortable);
    onCleanup(() => window.removeEventListener("hashchange", onPortable));
    void run(() => openLanding(() => studio ? mayReplaceProject() : !(projectHistory.canUndo() || store.songName() !== "Untitled") || confirm("Replace this project? You can undo to return to it.")));
  });
  return <div class="projects">
    <Show when={props.simple} fallback={
      <Menu label="Project menu" testid="project-menu" trigger={<Icon name="chevron" size={16} />}>
        <MenuItem keys={web ? undefined : keys("N")} onClick={() => action("new")}>New</MenuItem>
        <MenuItem keys={web ? undefined : keys("O")} onClick={() => action("open")}>{player ? "Open" : "Open…"}</MenuItem>
        <MenuItem keys={web ? undefined : keys("Shift+O")} onClick={() => action("import")}>Import link</MenuItem>
        <hr />
        <Show when={!web} fallback={<MenuItem disabled={projectHistory.busy()} onClick={() => action("copy")}>Download project</MenuItem>}>
          <MenuItem onClick={() => action("versions")} testid="versions">Earlier versions…</MenuItem>
          <MenuItem disabled={projectHistory.busy()} onClick={() => action("copy")}>Save a copy…</MenuItem>
        </Show>
        <Show when={window.omnisynth?.artifacts}><DittoFiles /></Show>
        <Show when={!web}>
          <hr />
          <MenuItem disabled={projectHistory.busy()} onClick={openExport} testid="export">Export</MenuItem>
        </Show>
      </Menu>
    }>
      <button onClick={() => action("new")}>New</button>
      <button onClick={() => action("open")}>Open</button>
      <Show when={!web && !props.empty}><button disabled={projectHistory.busy()} onClick={openExport} data-testid="export">Export</button></Show>
      <Show when={!props.empty}><button class="btn-primary" onClick={() => action("share")}>{player ? "Share" : "Publish"}</button></Show>
    </Show>
    <Show when={busy()}><span class="projects-busy">Working…</span></Show>
    <Show when={error()}><button class="error" title="Dismiss" onClick={() => setError("")}>{error()} ×</button></Show>
    <input hidden ref={picker} type="file" accept=".omnisynth,.json" onChange={() => {
      const file = picker.files?.[0];
      picker.value = "";
      if (file && confirm("Replace this project? You can undo to return to it.")) void run(async () => {
        if (file.size > maxBytes) throw Error("Project exceeds 16 MB.");
        // Strip inbound audioTracks so foreign project files cannot rebind local IndexedDB voice takes.
        const { audioTracks: _recorded, ...fileData } = readProject(await file.text());
        if (projectContainsUntrustedCode(fileData)) {
          if (!confirm("This project file contains code. Only open files you trust. Playback and visuals will stay stopped until you run them.")) return;
          store.setVisualsOpen(false);
        }
        await openProject(fileData);
        clearCredit();
      });
    }} />
    <Show when={!player}>
      <ProjectFiles view={files()} close={() => setFiles(null)} />
      <Publish open={publishing()} close={() => setPublishing(false)} />
      <Master open={mastering.open()} close={() => mastering.setOpen(false)} />
    </Show>
    <dialog ref={exporter} onKeyDown={(event) => event.stopPropagation()} onCancel={(event) => { if (exporting()) event.preventDefault(); }}>
      <h2>Export</h2>
      <div class="export-choices">
        <button disabled={Boolean(exporting())} onClick={() => { exporter.close(); mastering.setOpen(true); }} data-testid="export-mix"><strong>Finished song</strong><span>Mastered and ready to release, your voice included. Listen first, and say what you would change.</span></button>
        <button disabled={Boolean(exporting())} onClick={() => void stems()} data-testid="export-stems"><strong>For another music app</strong><span>A folder with every part as its own WAV, plus MIDI. For Logic, Ableton, Studio One and others.</span></button>
      </div>
      <p role="status">{exporting()}</p>
      <Show when={exportError()}><p class="error" role="alert">{exportError()}</p></Show>
      <button disabled={Boolean(exporting())} onClick={() => exporter.close()}>Close</button>
    </dialog>
    <dialog ref={dialog} onClose={() => setSharing(false)} onKeyDown={e => e.stopPropagation()}>
      <h2>{sharing() ? "Share this song" : "Import share link"}</h2>
      <p>{sharing() ? "Anyone with the link can play it in a browser, take it apart and make their own version. The link is a permanent copy and cannot be taken back." :
        "Paste a share.omnisynth.music project link. Only press Play or Run if you trust the code."}</p>
      <textarea aria-label="Project link" ref={field} readOnly={sharing()} placeholder="https://share.omnisynth.music/project/…" />
      <Show when={sharing() && store.song.audioTracks.some((track) => track.clips.length)}><p>Your recorded voice stays on this computer. The link has the beat without it.</p></Show>
      <Show when={sharing() && hasUnreviewedImportedCode({ visualsDraft: store.visualsDraft(), isUntrustedStrudelDraft: strudel.isUntrustedDraft() })}><p>This song includes unreviewed imported visuals or Strudel code.</p></Show>
      <p role="status">{message()}</p>
      <button onClick={() => dialog.close()}>Close</button>
      <button class="btn-primary" disabled={busy()} onClick={() => void run(async () => {
        if (sharing()) {
          if (!field.value) return;
          field.focus();
          field.select();
          try {
            // Electron denies the async clipboard, so desktop copies the selection.
            if (web && navigator.clipboard?.writeText) await navigator.clipboard.writeText(field.value);
            else if (!document.execCommand("copy")) throw new Error("Copy unavailable");
            setMessage("Copied link");
          } catch {
            setMessage("Link selected. Press ⌘C or Ctrl+C to copy it.");
          }
        } else if (await replace()) {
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
