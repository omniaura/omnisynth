import { createEffect, createSignal, on, Show } from "solid-js";
import { errorMessage } from "../../shared/errors";
import { bridge } from "../agent/client";
import { publish, published, share } from "../lib/projects";
import { store } from "../stores/app";
import "./ProjectFiles.css";

const HOST = "share.omnisynth.music";

/** The one way a song leaves this computer as a page: publish it, then copy its link. */
export default function Publish(props: { open: boolean; close: () => void }) {
  let dialog!: HTMLDialogElement;
  let field: HTMLInputElement | undefined;
  const [last, setLast] = createSignal<Awaited<ReturnType<typeof published>>>(null);
  const [snapshot, setSnapshot] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [message, setMessage] = createSignal("");
  /** Changes when the window closes, so an unfinished sign-in never publishes later. */
  let visit = 0;
  const link = () => snapshot() || last()?.url || "";
  const hasVoice = () => store.song.audioTracks.some((track) => track.clips.length);

  async function run(task: () => Promise<void>) {
    if (busy()) return;
    setBusy(true);
    setMessage("");
    try { await task(); }
    catch (error) {
      const reason = errorMessage(error).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");
      setMessage(reason.includes("(403)") ? "Set a public username in Ditto, then publish again." : reason === "Publication cancelled." ? "" : reason);
    } finally { setBusy(false); }
  }
  createEffect(on(() => props.open, (open) => {
    if (!open) { if (dialog.open) dialog.close(); return; }
    visit++;
    setSnapshot("");
    setLast(null);
    setMessage("");
    if (!dialog.open) dialog.showModal();
    void published().then(setLast, () => {});
  }));

  async function signIn(ticket: number): Promise<boolean> {
    const app = bridge()!;
    const status = await app.artifacts({ action: "status" });
    if (status === true) return true;
    if (status === "disabled") throw new Error("Publishing is turned off in this copy of OmniSynth.");
    await app.artifacts({ action: "begin" });
    setMessage("Approve OmniSynth in your browser, then come back here.");
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 900));
      if (ticket !== visit) return false;
      const progress = await app.artifacts({ action: "progress" });
      if (progress === "connected") return true;
      if (progress !== "waiting") throw new Error("Sign-in ended. Publish again to retry.");
    }
  }
  const send = () => run(async () => {
    const ticket = visit;
    if (!(await signIn(ticket)) || ticket !== visit) return;
    setMessage("");
    await publish();
    setSnapshot("");
    setLast(await published());
    copy("Published. The link is copied.");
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
    <p>{last() && !last()!.changed ? "This song is published. Anyone with the link can play it and make their own version."
      : last() ? "You’ve changed this song since you published it. Publishing again makes a new link. The old link keeps the old version."
      : `Puts the song on ${HOST} under your Ditto name. Anyone with the link can play it and make their own version.`}</p>
    <Show when={hasVoice()}><p>Your recorded voice stays on this computer. The published song has the beat without it.</p></Show>
    <Show when={link()}>
      <div class="publish-link">
        <input ref={field} readOnly aria-label="Project link" value={link()} onFocus={(event) => event.currentTarget.select()} />
        <button onClick={() => copy()}>Copy link</button>
      </div>
    </Show>
    <p role="status">{message()}</p>
    <div class="publish-actions">
      <Show when={!snapshot()}>
        <button class="publish-snapshot" disabled={busy()} title="The link holds the song itself. It needs no account and can't be taken back." onClick={() => void run(async () => {
          setSnapshot(await share());
          setMessage("This link holds the song itself, without your name. It can’t be taken back.");
        })}>Get a link without publishing</button>
      </Show>
      <button onClick={() => props.close()}>Close</button>
      <Show when={!last() || last()!.changed}>
        <button class="btn-primary" disabled={busy()} onClick={() => void send()} data-testid="publish-send">{last() ? "Publish new version" : "Publish"}</button>
      </Show>
    </div>
  </dialog>;
}
