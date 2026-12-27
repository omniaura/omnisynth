import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { bridge } from "../agent/client";
import { fresh, openProject, paste, publish, share } from "../lib/projects";
import { exportSongFile, importSongFile } from "../lib/songs";
import { fromLink, maxBytes, readProject, site } from "../../shared/project";
import { store } from "../stores/app";
import { producerUrl } from "../../shared/producer";
import { projectHistory } from "../lib/history";
import { exportSongAs } from "../lib/export-song";
import { errorMessage } from "../../shared/errors";

const web = import.meta.env.MODE === "web";
// Studio controls remount after the full-screen visualizer. The landing URL
// belongs to this page load and must never replace a subsequent remix.
let handledLanding = false;
// Retain an interrupted import in the dialog, never in a share field.
// Drop the fragment so pasting the same URL fires hashchange again.
let pendingImport = "";
function clearCredit() {
  store.setEditionProducer("");
  if (!web) return;
  history.replaceState(null, "", "/project/");
  document.title = store.songName() + " · OmniSynth";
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
  onMount(() => {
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
    if (handledLanding) return;
    handledLanding = true;
    if (location.hash || /^\/project\/[^/]/.test(location.pathname)) {
      void run(async () => {
        let edition: {handle:string; url:string} | undefined;
        const file = await fromLink(site + location.pathname + location.hash, info => { edition = info; });
        if ((projectHistory.canUndo() || store.songName() !== "Untitled") && !replace()) return;
        await openProject(file);
        if (edition) {
          store.setEditionProducer(edition.handle);
          history.replaceState(null, "", new URL(edition.url).pathname);
        }
        document.title = store.songName() + " · OmniSynth";
      });
    }
  });
  return <div class="projects">
    <button onClick={() => action("new")}>New</button>
    <button onClick={() => action("open")}>Open</button>
    <Show when={!props.simple}>
      <button onClick={() => action("save")}>Save project</button>
      <button onClick={() => action("import")}>Import link</button>
    </Show>
    <Show when={!web && !props.empty}><button disabled={projectHistory.busy()} onClick={() => { setExportError(""); exporter.showModal(); }} data-testid="export">Export</button></Show>
    <Show when={!props.empty}><button class="btn-primary" onClick={() => action("share")}>Share</button></Show>
    <Show when={!web && !props.simple}><button style={{ "margin-left": "auto" }} onClick={() => store.setMode("simple")} data-testid="mode-simple" title="Just the song and your message">Simple view</button></Show>
    <Show when={web}>
      <Show when={store.editionProducer()}><span>Original by <a href={producerUrl(store.editionProducer())}>@{store.editionProducer()}</a></span></Show>
      <span>Play runs project code. Only run music you trust.</span>
      <a href="/workstation/NOTICES.txt">Licenses</a>
      <a href="/workstation/source.tar.gz" download="omnisynth-source.tar.gz">Source · AGPLv3</a>
    </Show>
    <Show when={busy()}>Working…</Show>
    <Show when={error()}><button class="error" onClick={() => setError("")}>{error()} ×</button></Show>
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
        <button disabled={Boolean(exporting())} onClick={() => void exportAs("mix")} data-testid="export-mix"><strong>Finished song</strong><span>One WAV with everything you hear, your voice included. Ready to post.</span></button>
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
      <Show when={sharing() && store.song.audioTracks.some((track) => track.clips.length)}><p>Your recorded voice stays on this Mac. The link has the beat without it.</p></Show>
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
