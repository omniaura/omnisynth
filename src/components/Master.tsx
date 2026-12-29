import { createEffect, createSignal, For, on, Show } from "solid-js";
import { errorMessage } from "../../shared/errors";
import { defaultMaster, MAX_ASK_CHARS } from "../../shared/mastering";
import { mastering } from "../lib/mastering";
import { store } from "../stores/app";
import "./Master.css";

/** Masters the song, plays it back, and takes feedback until it is right. */
export default function Master(props: { open: boolean; close: () => void }) {
  let dialog!: HTMLDialogElement;
  let player!: HTMLAudioElement;
  const [words, setWords] = createSignal("");
  const [original, setOriginal] = createSignal(false);
  const [error, setError] = createSignal("");
  const state = mastering.state;
  const changed = () => mastering.settings().asks.length > 0 || state().report?.changes.length;

  async function run(wish: Parameters<typeof mastering.start>[0]) {
    if (mastering.busy()) return false;
    setError("");
    player.pause();
    try { await mastering.start(wish); return true; }
    catch (reason) { setError(errorMessage(reason)); return false; }
  }
  async function ask() {
    if (!words().trim()) return;
    if (await run({ words: words() })) setWords("");
  }
  async function save() {
    setError("");
    try {
      const path = await mastering.save();
      if (path) { props.close(); store.showToast(`Saved to ${path}`); }
    } catch (reason) { setError(errorMessage(reason)); }
  }
  createEffect(on(() => props.open, (open) => {
    if (!open) { if (dialog.open) dialog.close(); return; }
    if (!dialog.open) dialog.showModal();
    // Nothing to decide first: the standard master, or the one last asked for, starts by itself.
    if (!mastering.busy() && !mastering.fresh()) void run({});
  }));
  createEffect(on(() => state().after, () => setOriginal(false)));
  // Switching keeps your place in the song, so the two can be compared.
  createEffect(on(() => original() && state().before ? state().before : state().after, (src) => {
    if (!src) return;
    const at = player.currentTime, playing = !player.paused;
    player.src = src;
    player.currentTime = at;
    if (playing) void player.play().catch(() => undefined);
  }));

  return <dialog ref={dialog} class="master" onKeyDown={(event) => event.stopPropagation()} onClose={() => { player.pause(); mastering.cancel(); props.close(); }} data-testid="master">
    <h2>Your finished song</h2>
    <p role="status" data-testid="master-status" data-state={state().phase}>{
      state().phase === "thinking" ? "Working out what to change…"
        : state().phase === "rendering" ? "Mastering… this can take a minute."
          : state().phase === "ready" ? state().reply || (changed() ? "Here it is with your changes." : "Mastered and ready to release.")
            : ""
    }</p>
    <div class="master-result" hidden={!state().after || mastering.busy()}>
      <audio ref={player} controls data-testid="master-player" />
      <Show when={state().before}>
        <div class="master-compare" role="group" aria-label="Compare">
          <button aria-pressed={!original()} onClick={() => setOriginal(false)}>Mastered</button>
          <button aria-pressed={original()} onClick={() => setOriginal(true)} data-testid="master-original">Before</button>
        </div>
      </Show>
      <Show when={state().report}>{(report) => <>
        <ul data-testid="master-changes"><For each={report().changes}>{(line) => <li>{line}</li>}</For></ul>
        <For each={report().warnings}>{(line) => <p class="master-note">{line}</p>}</For>
        <details><summary>{report().lufs} LUFS, peaks at {report().truePeakDb} dB</summary><ul><For each={report().details}>{(line) => <li>{line}</li>}</For></ul></details>
      </>}</Show>
    </div>
    <form onSubmit={(event) => { event.preventDefault(); void ask(); }}>
      <label for="master-words">Want something different?</label>
      <textarea id="master-words" rows={2} maxLength={MAX_ASK_CHARS} value={words()} disabled={mastering.busy()} onInput={(event) => setWords(event.currentTarget.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); void ask(); } }}
        placeholder="Vocals should dominate. Drums need to snap." data-testid="master-words" />
      <button type="submit" disabled={mastering.busy() || !words().trim()} data-testid="master-ask">Change it</button>
      <Show when={changed()}><button type="button" disabled={mastering.busy()} onClick={() => void run({ settings: defaultMaster() })} data-testid="master-reset">Start over</button></Show>
    </form>
    <Show when={error()}><p class="error" role="alert">{error()}</p></Show>
    <div class="master-actions">
      <button onClick={() => dialog.close()}>{mastering.busy() ? "Cancel" : "Close"}</button>
      <button class="btn-primary" disabled={mastering.busy() || !state().after} onClick={() => void save()} data-testid="master-save">Save song</button>
    </div>
  </dialog>;
}
