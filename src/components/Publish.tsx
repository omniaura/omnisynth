import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { errorMessage } from "../../shared/errors";
import { bridge } from "../agent/client";
import { PAGE_CHANGED, PAGE_GONE, publish, published, share, type FoundPage } from "../lib/projects";
import { onProjectSwitch } from "../lib/songs";
import { strudel } from "../engine/strudel";
import { hasUnreviewedImportedCode } from "../lib/play-guard";
import { store } from "../stores/app";
import { mayPersistLocal, onStudioClear, onStudioLeave, studio } from "../lib/site";
import "./ProjectFiles.css";

const HOST = "share.omnisynth.music";

/** The one way a song leaves this computer as a page: publish it, then copy its link. */
export default function Publish(props: { open: boolean; close: () => void }) {
  let dialog!: HTMLDialogElement;
  let field: HTMLInputElement | undefined;
  const [last, setLast] = createSignal<Awaited<ReturnType<typeof published>>>(null);
  const [snapshot, setSnapshot] = createSignal("");
  const [choices, setChoices] = createSignal<FoundPage[]>([]);
  /** Why the last try left the page alone. */
  const [kept, setKept] = createSignal<"changed" | "gone" | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [message, setMessage] = createSignal("");
  /** Changes when the window closes, so an unfinished sign-in never publishes later. */
  let visit = 0;
  const activeVisit = (ticket: number) => ticket === visit && (!studio || mayPersistLocal());
  function resetDialog() {
    visit++;
    if (dialog?.open) dialog.close();
    setSnapshot("");
    setLast(null);
    setChoices([]);
    setKept(null);
    setBusy(false);
    setMessage("");
    props.close();
  }
  onCleanup(() => { visit++; });
  onCleanup(onProjectSwitch(resetDialog));
  onCleanup(onStudioLeave(resetDialog));
  onCleanup(onStudioClear(resetDialog));
  const link = () => snapshot() || last()?.url || "";
  const hasVoice = () => store.song.audioTracks.some((track) => track.clips.length);
  const hasUnreviewedCode = () => hasUnreviewedImportedCode({ visualsDraft: store.visualsDraft(), isUntrustedStrudelDraft: strudel.isUntrustedDraft() });

  async function run(task: (ticket: number) => Promise<void>) {
    if (busy()) return;
    const ticket = visit;
    if (!activeVisit(ticket)) return;
    setBusy(true);
    setMessage("");
    try { await task(ticket); }
    catch (error) {
      if (!activeVisit(ticket)) return;
      const reason = errorMessage(error).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");
      setMessage(reason.includes("(403)") ? "Set a public username in Ditto, then publish again." : reason === "Publication cancelled." ? "" : reason);
    } finally { if (ticket === visit) setBusy(false); }
  }
  createEffect(on(() => props.open, (open) => {
    if (!open) { visit++; if (dialog.open) dialog.close(); return; }
    const ticket = ++visit;
    setSnapshot("");
    setLast(null);
    setChoices([]);
    setKept(null);
    setMessage("");
    if (!dialog.open) dialog.showModal();
    void published().then((info) => { if (activeVisit(ticket)) setLast(info); }, () => {});
  }));

  async function signIn(ticket: number): Promise<boolean> {
    const app = bridge()!;
    const status = await app.artifacts({ action: "status" });
    if (!activeVisit(ticket)) return false;
    if (status === true) return true;
    if (status === "disabled") throw new Error("Publishing is turned off in this copy of OmniSynth.");
    await app.artifacts({ action: "begin" });
    if (!activeVisit(ticket)) return false;
    setMessage("Approve OmniSynth in your browser, then come back here.");
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 900));
      if (!activeVisit(ticket)) return false;
      const progress = await app.artifacts({ action: "progress" });
      if (!activeVisit(ticket)) return false;
      if (progress === "connected") return true;
      if (progress !== "waiting") throw new Error("Sign-in ended. Publish again to retry.");
    }
  }
  const send = (to?: string) => run(async (ticket) => {
    if (!(await signIn(ticket)) || !activeVisit(ticket)) return;
    setMessage("");
    const result = await publish(to);
    if (!activeVisit(ticket)) return;
    setChoices("choose" in result ? result.choose : []);
    setKept("kept" in result ? result.kept : null);
    if (!("url" in result)) return;
    setSnapshot("");
    const latest = await published();
    if (!activeVisit(ticket)) return;
    setLast(latest);
    copy(result.updated ? "Updated. The link is the same, and it is copied." : "Published. The link is copied.");
  });
  function copy(done = "Copied link") {
    field?.focus();
    field?.select();
    // Electron denies async clipboard writes, so copy the selection.
    let copied = false;
    try { copied = document.execCommand("copy"); } catch { /* The link stays selected. */ }
    setMessage(copied ? done : "Link selected. Press ⌘C or Ctrl+C to copy it.");
  }
  function closed() {
    if (dialog.open) return; // Opened again before this event arrived.
    visit++;
    if (busy()) void bridge()?.artifacts({ action: "progress" }).then((progress) => { if (progress === "waiting") void bridge()?.artifacts({ action: "logout" }); }).catch(() => {});
    props.close();
  }

  return <dialog ref={dialog} data-testid="publish" onClose={closed} onKeyDown={(event) => event.stopPropagation()}>
    <h2>Publish “{store.songName()}”</h2>
    <p>{choices().length ? "You already published a song with this title. Update that page and keep its link, or make a new page?"
      : kept() ? kept() === "gone" ? PAGE_GONE : PAGE_CHANGED
      : last() && !last()!.changed ? "This song is published. Anyone with the link can play it and make their own version."
      : last() ? "You’ve changed this song since you published it. Updating the page keeps its link, and everyone who opens it hears the new version."
      : `Puts the song on ${HOST} under your Ditto name. Anyone with the link can play it and make their own version.`}</p>
    <Show when={hasVoice()}><p>Your recorded voice stays {studio ? "in this browser" : "on this computer"}. The published song has the beat without it.</p></Show>
    <Show when={hasUnreviewedCode()}><p>This song includes unreviewed imported visuals or Strudel code.</p></Show>
    <Show when={choices().length}>
      <ul class="publish-choices">
        <For each={choices()}>{(page) => <li>
          <span title={page.url}>…/{page.shareId}<Show when={page.updatedAt && Date.parse(page.updatedAt)}>{(time) => <small>{new Date(time()).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</small>}</Show></span>
          <button classList={{ "btn-primary": choices().length === 1 }} disabled={busy()} onClick={() => void send(page.shareId)}>Update this page</button>
        </li>}</For>
      </ul>
    </Show>
    <Show when={link() && kept() !== "gone"}>
      <div class="publish-link">
        <input ref={field} readOnly aria-label="Project link" value={link()} onFocus={(event) => event.currentTarget.select()} />
        <button onClick={() => copy()}>Copy link</button>
      </div>
    </Show>
    <p role="status">{message()}</p>
    <div class="publish-actions">
      <Show when={!snapshot()}>
        <button class="publish-snapshot" disabled={busy()} title="The link holds the song itself. It needs no account and can't be taken back." onClick={() => void run(async (ticket) => {
          const url = await share();
          if (!activeVisit(ticket)) return;
          setSnapshot(url);
          setMessage("This link holds the song itself, without your name. It can’t be taken back.");
        })}>Get a link without publishing</button>
      </Show>
      <button onClick={() => props.close()}>Close</button>
      <Show when={choices().length || kept() === "gone"}>
        <button classList={{ "btn-primary": !choices().length }} disabled={busy()} onClick={() => void send("new")} data-testid="publish-new">Make a new page</button>
      </Show>
      <Show when={kept() === "changed" && last()}>
        <button class="btn-primary" disabled={busy()} onClick={() => void send(last()!.shareId)} data-testid="publish-replace">Replace it anyway</button>
      </Show>
      <Show when={!choices().length && !kept() && (!last() || last()!.changed)}>
        <button class="btn-primary" disabled={busy()} onClick={() => void send()} data-testid="publish-send">{last() ? "Update page" : "Publish"}</button>
      </Show>
    </div>
  </dialog>;
}
