import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { errorMessage } from "../../shared/errors";
import { engine } from "../engine/engine";
import { strudel } from "../engine/strudel";
import { projectHistory } from "../lib/history";
import { openLanding, setListening } from "../lib/landing";
import { share } from "../lib/projects";
import { editTone } from "../lib/tone-history";
import { store } from "../stores/app";
import { Part } from "./Play";
import "./Listen.css";

/**
 * What a friend sees when they open a shared song, usually on a phone: press
 * play, take it apart, make it theirs and send that back.
 */
export default function Listen() {
  const [state, setState] = createSignal<"opening" | "ready" | "failed">("opening");
  const [problem, setProblem] = createSignal("");
  const [heard, setHeard] = createSignal(false);
  const [remix, setRemix] = createSignal(false);
  const [starting, setStarting] = createSignal(false);
  const [sent, setSent] = createSignal("");
  const song = store.song;
  let page: HTMLElement | undefined;
  const fail = (error: unknown) => store.showToast(errorMessage(error));

  onMount(() => {
    // Another link opened in the same tab only changes the part after the #.
    const another = () => { if (location.hash.startsWith("#p=")) location.reload(); };
    window.addEventListener("hashchange", another);
    onCleanup(() => window.removeEventListener("hashchange", another));
    void openLanding(() => true).then(() => setState("ready"), (error) => { setProblem(errorMessage(error)); setState("failed"); });
  });

  async function toggle() {
    if (starting()) return;
    setStarting(true);
    try {
      // Without this an iPhone on silent plays nothing at all.
      const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
      if (session) session.type = "playback";
      if (song.isPlaying) await strudel.stop();
      else { await strudel.play(); setHeard(true); }
    } catch (error) { fail(error); }
    finally { setStarting(false); }
  }

  function makeYours() {
    setRemix(true);
    page?.scrollTo({ top: 0 });
    if (!store.songName().startsWith("My ")) store.setSongName(`My ${store.songName()}`.slice(0, 80));
    if (!song.isPlaying) void toggle();
  }

  async function send() {
    try {
      const url = await share();
      const message = { title: store.songName(), text: "I made this. Tap to play, then make yours.", url };
      if (navigator.share) { await navigator.share(message); setSent("Sent!"); }
      else { await navigator.clipboard.writeText(url); setSent("Link copied. Paste it to a friend."); }
    } catch (error) {
      if ((error as Error).name !== "AbortError") fail(error);
    }
  }

  return <div class="listen" classList={{ remix: remix(), playing: song.isPlaying }} data-testid="listen">
    <header>
      <a href="https://omnisynth.music/" target="_blank" rel="noopener"><span class="brand-mark" />OmniSynth</a>
      <Show when={remix()}><button disabled={!projectHistory.canUndo()} onClick={() => void projectHistory.undo().catch(fail)}>Undo</button></Show>
    </header>
    <Show when={state() !== "failed"} fallback={<main><h1>This song didn’t open</h1><p role="alert">{problem()}</p>
      <button class="listen-main" onClick={() => location.reload()}>Try again</button></main>}>
      <main ref={page}>
        <Show when={remix()} fallback={<h1>{state() === "ready" ? store.songName() : "Opening the song…"}</h1>}>
          <input class="listen-title" aria-label="Name your version" value={store.songName()} onChange={(event) => store.setSongName(event.currentTarget.value)} />
        </Show>
        <Show when={state() === "ready"}>
          <p>{remix() ? "Tap the squares to change the rhythm. It’s yours now." : store.editionProducer() ? `By @${store.editionProducer()}` : "A friend sent you a song."}</p>
          <button class="listen-play" onClick={() => void toggle()} aria-label={song.isPlaying ? "Stop" : "Play"} data-testid="listen-play">
            <span aria-hidden="true">{song.isPlaying ? "■" : "▶"}</span>
          </button>
          <Show when={song.arrangement.length > 1}>
            <ol class="listen-sections" aria-hidden="true"><For each={song.arrangement}>{(id, i) =>
              <li classList={{ now: song.isPlaying && song.currentSectionIndex === i() }} style={{ "flex-grow": song.sections.find((item) => item.id === id)?.bars ?? 4 }} />}</For></ol>
          </Show>
          <Show when={!remix()}><p class="listen-hint" role="status">{heard() ? "Tap a part to take it out or bring it back." : "Tap to play"}</p></Show>
          <Show when={remix()}>
            <div class="listen-speed" role="group" aria-label="Speed">
              <button onClick={() => editTone(() => engine.setBPM(Math.max(40, Math.round(engine.bpm * 0.94))))}>Slower</button>
              <button onClick={() => editTone(() => engine.setBPM(Math.min(220, Math.round(engine.bpm * 1.06))))}>Faster</button>
            </div>
          </Show>
          <ul class="play-parts"><For each={song.tracks}>{(track, i) => <Part track={track} index={i()} />}</For></ul>
          <Show when={remix()}>
            <p class="listen-more">Want to sing over it, or describe a change and hear it? <a href="https://omnisynth.music/" target="_blank" rel="noopener">Get the free Mac app</a>
              {" "}or <button onClick={() => setListening(false)}>open the full studio here</button>.</p>
          </Show>
        </Show>
        <p class="listen-legal"><a href="/workstation/NOTICES.txt">Licenses</a> · <a href="/workstation/source.tar.gz">Source (AGPLv3)</a></p>
      </main>
      <Show when={state() === "ready"}>
        <footer>
          <Show when={sent()}><p role="status">{sent()}</p></Show>
          <Show when={remix()} fallback={<button class="listen-main" onClick={makeYours} data-testid="make-yours">Make yours</button>}>
            <button class="listen-main" onClick={() => void send()} data-testid="send-yours">Send yours to a friend</button>
          </Show>
        </footer>
      </Show>
    </Show>
  </div>;
}
