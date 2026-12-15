import { createSignal, onMount } from "solid-js";
import { bridge } from "../agent/client";
import { feedback, setShowFeedback } from "../lib/feedback";

export default function Feedback() {
  let dialog!: HTMLDialogElement;
  const [message, setMessage] = createSignal("");
  const [status, setStatus] = createSignal("");
  onMount(() => dialog.showModal());

  function copy() {
    // Electron denies async clipboard permissions. Copy only the selected report
    // during this click, with the temporary selection inside the modal.
    const field = document.createElement("textarea");
    const previous = document.activeElement;
    try {
      field.value = feedback.report(message());
      field.readOnly = true;
      field.style.position = "absolute";
      field.style.opacity = "0";
      dialog.append(field);
      field.select();
      if (!document.execCommand("copy")) throw new Error("Copy unavailable");
      setStatus("Copied. Paste into a new issue and review before posting.");
    } catch {
      setStatus("Copy failed. Select your text and copy it manually.");
    } finally {
      field.remove();
      if (previous instanceof HTMLElement) previous.focus();
    }
  }

  function openIssues() {
    const url = "https://github.com/omniaura/omnisynth/issues/new";
    const desktop = bridge();
    if (desktop) void desktop.shell.openExternal(url).catch(() => setStatus("Could not open GitHub."));
    else window.open(url, "_blank", "noopener,noreferrer");
  }

  return <dialog class="feedback" ref={dialog} aria-labelledby="feedback-title" onKeyDown={e => e.stopPropagation()} onClose={() => setShowFeedback(false)}>
    <h2 id="feedback-title">OmniSynth feedback</h2>
    <label>What happened? What did you expect?
      <textarea autofocus rows="5" maxLength={2000} placeholder="I tapped a swung rhythm, but the beat came back straight."
        onInput={e => { setMessage(e.currentTarget.value); setStatus(""); }} />
    </label>
    <p>Only your text is copied with the app name. GitHub issues are public. Leave out private details.</p>
    <div role="status">{status()}</div>
    <footer>
      <button class="btn-ghost" onClick={() => dialog.close()}>Discard</button>
      <button disabled={!message().trim()} onClick={copy}>Copy report</button>
      <button onClick={openIssues}>Open GitHub</button>
    </footer>
  </dialog>;
}
