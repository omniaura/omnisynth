import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { errorMessage } from "../../shared/errors";
import { engine } from "../engine/engine";
import { strudel } from "../engine/strudel";
import { projectHistory } from "../lib/history";
import { openLanding, setListening } from "../lib/landing";
import { share } from "../lib/projects";
import { beatCount, canChangeBeat, canChangeTune, changeBeat, changeTune, until, type Remix, type RemixSong } from "../lib/remix";
import { editTone } from "../lib/tone-history";
import { store } from "../stores/app";
import { studioLink } from "../lib/site";
import { openInStudio } from "./Projects";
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
  const [byHand, setByHand] = createSignal(false);
  const song = store.song;
  const playing = () => song.isPlaying || strudel.status().playing;
  let page: HTMLElement | undefined;
  let beat = Math.floor(Math.random() * beatCount);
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
      if (playing()) await strudel.stop();
      else if (strudel.selected() === "strudel") { setListening(false); return; }
      else { await strudel.play(); setHeard(true); }
    } catch (error) { fail(error); }
    finally { setStarting(false); }
  }

  function makeYours() {
    setRemix(true);
    page?.scrollTo({ top: 0 });
    if (!store.songName().startsWith("My ")) store.setSongName(`My ${store.songName()}`.slice(0, 80));
    if (!playing()) void toggle();
  }

  const remixable = createMemo((): RemixSong => {
    void song.sections.length;
    return {
      bpm: song.bpm, timeSignature: song.timeSignature, sections: [...engine.sections.values()],
      // The part's own loop, not what the section playing now has made of it: that may be silence.
      tracks: song.tracks.map((track) => {
        const { pattern } = engine.tracks.get(track.id)?.config ?? track;
        return { id: track.id, name: track.name, instrument: track.instrument, isDrum: track.isDrum, volume: track.volume, subdivision: pattern.subdivision ?? "16n", notes: pattern.notes };
      }),
    };
  });
  const allowBeat = createMemo(() => canChangeBeat(remixable()));
  const allowTune = createMemo(() => canChangeTune(remixable()));
  function change(make: (from: RemixSong) => Remix) {
    try {
      const { base, sections } = make(remixable());
      editTone(() => {
        for (const [id, notes] of Object.entries(base)) engine.updateTrack(id, { notes });
        for (const [section, parts] of Object.entries(sections)) for (const [id, notes] of Object.entries(parts)) engine.setSectionPattern(section, id, notes);
      });
      if (!playing()) void toggle();
    } catch (error) { fail(error); }
  }
  const speed = (by: number) => editTone(() => engine.setBPM(Math.max(40, Math.min(220, Math.round(engine.bpm * by)))));

  async function send() {
    try {
      const url = await share({ toneOnly: true });
      const message = { title: store.songName(), text: `I made “${store.songName()}”. Tap to play it, then make yours.`, url };
      if (navigator.share) { await navigator.share(message); setSent("Sent!"); }
      else { await navigator.clipboard.writeText(url); setSent("Link copied. Paste it to a friend."); }
    } catch (error) {
      if ((error as Error).name !== "AbortError") fail(error);
    }
  }

  const PlayButton = () => <button class="listen-play" onClick={() => void toggle()} aria-label={playing() ? "Stop" : "Play"} data-testid="listen-play">
    <span aria-hidden="true">{playing() ? "■" : "▶"}</span>
  </button>;

  return <div class="listen" classList={{ remix: remix(), "by-hand": byHand(), playing: playing() }} data-testid="listen">
    <Show when={state() !== "failed"} fallback={<main><h1>This song didn’t open</h1><p role="alert">{problem()}</p>
      <button class="listen-main" onClick={() => location.reload()}>Try again</button></main>}>
      <header>
        <Show when={remix()} fallback={<h1>{state() === "ready" ? store.songName() : "Opening the song…"}</h1>}>
          <label class="listen-name"><input class="listen-title" aria-label="Name your version" value={store.songName()} onChange={(event) => store.setSongName(event.currentTarget.value.trim() || "My song")} /><span aria-hidden="true">✎</span></label>
        </Show>
        <Show when={state() === "ready" && !remix()}><p>{store.editionProducer() ? `By @${store.editionProducer()}` : "A friend sent you a song"}</p></Show>
      </header>
      <main ref={page}>
        <Show when={state() === "ready"}>
          <Show when={!remix()}><PlayButton /></Show>
          <Show when={song.arrangement.length > 1 && (heard() || remix())}>
            <ol class="listen-sections" aria-hidden="true"><For each={song.arrangement}>{(id, i) =>
              <li classList={{ now: playing() && song.currentSectionIndex === i() }} style={{ "flex-grow": song.sections.find((item) => item.id === id)?.bars ?? 4 }} />}</For></ol>
          </Show>
          <Show when={remix()}>
            <div class="listen-change" role="group" aria-label="Change the song">
              <Show when={allowBeat()}><button onClick={() => change((from) => until(from, () => changeBeat(from, ++beat)))} data-testid="new-beat"><span aria-hidden="true">🥁</span>Different beat</button></Show>
              <Show when={allowTune()}><button onClick={() => change((from) => until(from, () => changeTune(from, Math.random)))} data-testid="new-tune"><span aria-hidden="true">🎵</span>New tune</button></Show>
              <button onClick={() => speed(0.92)}><span aria-hidden="true">🐢</span>Slower</button>
              <button onClick={() => speed(1.08)}><span aria-hidden="true">🐇</span>Faster</button>
            </div>
            <button class="listen-undo" disabled={!projectHistory.canUndo()} onClick={() => void projectHistory.undo().catch(fail)}>Undo the last change</button>
          </Show>
          <p class="listen-hint" role="status">{byHand() ? "Tap a square to add or remove a sound. They play left to right, then the row below." : remix() ? "Keep pressing until you like it. You can’t break it." : heard() ? "Tap a part to take it out or bring it back" : "Tap to play"}</p>
          <Show when={heard() || remix()}><ul class="play-parts"><For each={song.tracks}>{(track, i) => <Part track={track} index={i()} />}</For></ul></Show>
          <Show when={remix()}>
            <button class="listen-hand" aria-expanded={byHand()} onClick={() => setByHand(!byHand())}>{byHand() ? "Hide the squares" : "Change it by hand"}</button>
            <p class="listen-more">Want to sing over it? <a href="https://omnisynth.music/" target="_blank" rel="noopener">Get the free desktop app</a>
              {" "}or <button onClick={() => studioLink("/") ? void openInStudio({ toneOnly: true }) : setListening(false)} data-testid="open-studio">{studioLink("/") ? "open it in the studio" : "open the full studio here"}</button>.</p>
          </Show>
        </Show>
        <p class="listen-legal" classList={{ alone: !heard() && !remix() }}>Made with <a href="https://omnisynth.music/" target="_blank" rel="noopener">OmniSynth</a><br />
          <a href="/workstation/NOTICES.txt">Licenses</a> · <a href="/workstation/source.tar.gz">Source code</a></p>
      </main>
      <Show when={heard() || remix()}>
        <footer>
          <Show when={sent()}><p role="status">{sent()}</p></Show>
          <Show when={remix()} fallback={<button class="listen-main" onClick={makeYours} data-testid="make-yours">Make yours</button>}>
            <div class="listen-bar"><PlayButton />
              <button class="listen-main" onClick={() => void send()} data-testid="send-yours">Send yours to a friend</button></div>
          </Show>
        </footer>
      </Show>
    </Show>
  </div>;
}
