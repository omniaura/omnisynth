import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { bridge } from "../agent/client";
import { fresh, openProject, paste, share } from "../lib/projects";
import { exportSongFile, importSongFile } from "../lib/songs";
import { fromLink, maxBytes, readProject, site } from "../../shared/project";
import { store } from "../stores/app";
import { projectHistory } from "../lib/history";

const web = import.meta.env.MODE === "web";
// Studio controls remount after the full-screen visualizer. The landing URL
// belongs to this page load and must never replace a subsequent remix.
let handledLanding = false;
export default function Projects() {
  let picker!: HTMLInputElement;
  let dialog!: HTMLDialogElement;
  let field!: HTMLTextAreaElement;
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
      if (name === "new" && replace()) await fresh();
      if (name === "open") {
        if (web) picker.click();
        else await importSongFile();
      }
      if (name === "save") await exportSongFile();
      if (name === "share" || name === "import") {
        setSharing(name === "share");
        setMessage("");
        field.value = sharing() ? await share() : "";
        dialog.showModal();
        field.focus();
        field.select();
      }
    });
  }
  onMount(() => {
    const off = bridge()?.onProjectAction?.(action);
    if (off) onCleanup(off);
    if (!web || handledLanding) return;
    handledLanding = true;
    if (location.hash || /^\/project\/[^/]/.test(location.pathname)) {
      void run(async () => {
        const file = await fromLink(site + location.pathname + location.hash);
        if ((projectHistory.canUndo() || store.songName() !== "Untitled") && !replace()) return;
        await openProject(file);
        document.title = store.songName() + " · OmniSynth";
      });
    }
  });
  return <div class="projects">
    <button onClick={() => action("new")}>New</button>
    <button onClick={() => action("open")}>Open</button>
    <button onClick={() => action("save")}>Save project</button>
    <button onClick={() => action("import")}>Import link</button>
    <button class="btn-primary" onClick={() => action("share")}>Share</button>
    <Show when={web}>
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
      });
    }} />
    <dialog ref={dialog} onKeyDown={e => e.stopPropagation()}>
      <h2>{sharing() ? "Share editable project" : "Import share link"}</h2>
      <p>{sharing() ? "Anyone with the link gets a permanent copy including both engines and visuals. Paste it in OmniSynth under Import link." :
        "Paste a share.omnisynth.music project link. Only press Play or Run if you trust the code."}</p>
      <textarea aria-label="Project link" ref={field} readOnly={sharing()} placeholder="https://share.omnisynth.music/project/…" />
      <p role="status">{message()}</p>
      <button onClick={() => dialog.close()}>Close</button>
      <button class="btn-primary" disabled={busy()} onClick={() => void run(async () => {
        if (sharing()) {
          field.select();
          await navigator.clipboard.writeText(field.value);
          setMessage("Copied link");
        } else if (replace()) {
          await paste(field.value);
          dialog.close();
        }
      })}>{sharing() ? "Copy link" : "Import project"}</button>
    </dialog>
  </div>;
}
