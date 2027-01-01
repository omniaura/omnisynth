import { createMemo, createSignal, For, Index, onCleanup, onMount, Show } from "solid-js";
import { errorMessage } from "../../shared/errors";
import type { RunEvent } from "../agent/orchestrate";
import { engine, type TrackState } from "../engine/engine";
import { strudel } from "../engine/strudel";
import { chats } from "../lib/chats";
import { conversation } from "../lib/conversation";
import { projectHistory } from "../lib/history";
import { shouldRevealUntrustedStrudel } from "../lib/play-guard";
import { cancelRun, runGenerate } from "../lib/run";
import { editTone } from "../lib/tone-history";
import { STARTERS } from "../library/starters";
import { store } from "../stores/app";
import { attachmentRoom, fileToAttachment } from "./Composer";
import Microphone from "./Microphone";
import Projects, { SaveStatus } from "./Projects";
import Timeline from "./Timeline";
import "./Play.css";

/**
 * The simple view: one question, then a song made of parts you can touch.
 * Everything here edits the same project as the studio.
 */

const COLORS = ["#ff8768", "#ffbc72", "#edda81", "#53d8ae", "#68bafd", "#c89bff", "#ff8fc7", "#9be36d"];
const IDEAS = ["Make it slower", "More energy", "Add a melody", "Make it sadder", "Surprise me"];
const CELLS = 16;

/** What the producer is doing, in words anyone would use. */
export function activity(event: RunEvent | undefined): string {
  if (!event) return "Listening to your idea…";
  switch (event.tool) {
    case "add_track": return event.label ? `Adding ${event.label.toLowerCase()}…` : "Adding a new part…";
    case "remove_track": case "update_track": case "set_section_pattern": case "mutate_pattern": return "Reworking a part…";
    case "create_patch": case "use_patch": case "set_track_fx": case "edit_fx": case "set_param": return "Shaping a sound…";
    case "create_section": case "update_section": case "arrange_parts": case "set_arrangement": case "apply_template": return "Arranging the song…";
    case "set_visuals": return "Painting the visuals…";
    case "set_master_fx": case "add_modulation": case "automate_param": case "set_evolution": return "Adding movement and polish…";
    case "evaluate_strudel": return "Writing the music…";
    default: return "Thinking about the sound…";
  }
}

export function Part(props: { track: TrackState; index: number }) {
  const step = () => store.song.isPlaying ? store.currentStep[props.track.id] ?? -1 : -1;
  const notes = () => props.track.pattern.notes;
  /** The stretch of the pattern being played now. */
  const start = createMemo(() => Math.floor(Math.max(0, step()) / CELLS) * CELLS);
  const cells = () => Math.min(CELLS, notes().length - start());
  const hit = () => step() >= 0 && !props.track.muted && notes()[step()] !== undefined && !notes()[step()].rest;

  function tap(offset: number) {
    if (projectHistory.busy()) return;
    const at = start() + offset;
    const next = notes().map((item) => ({ ...item }));
    const old = next[at];
    if (!old) return;
    if (!old.rest) next[at] = { ...old, rest: true };
    else if (old.hit || old.note !== undefined) next[at] = { ...old, rest: false };
    // Borrow a note this part already plays, so a tapped square always fits the song.
    else next[at] = { ...(notes().find((item) => !item.rest && (item.hit || item.note !== undefined)) ?? (props.track.isDrum ? { hit: true, velocity: 0.8 } : { note: `${store.song.key}3`, duration: "8n", velocity: 0.7 })), rest: false };
    editTone(() => engine.updateTrack(props.track.id, { notes: next }));
  }

  return <li class="part" classList={{ off: props.track.muted, hit: hit() }} style={{ "--part": COLORS[props.index % COLORS.length] }} data-testid={`part-${props.track.id}`}>
    <button class="part-name" aria-pressed={!props.track.muted} disabled={projectHistory.busy()} title={props.track.muted ? "Bring this part back" : "Take this part out"}
      onClick={() => editTone(() => engine.setMute(props.track.id, !props.track.muted))}>
      <span class="part-light" /><strong>{props.track.name}</strong><small>{props.track.muted ? "Off" : "On"}</small>
    </button>
    <div class="part-cells" role="group" aria-label={`${props.track.name} rhythm`}>
      <Index each={Array.from({ length: CELLS })}>{(_, i) => <Show when={i < cells()}>
        <button aria-label={`Beat ${i + 1}`} aria-pressed={!notes()[start() + i]?.rest} classList={{ now: step() === start() + i }} onClick={() => tap(i)} />
      </Show>}</Index>
    </div>
    <label class="part-volume"><span>Volume</span>
      <input type="range" aria-label={`${props.track.name} volume`} min="-36" max="3" step="0.5" value={props.track.volume} disabled={projectHistory.busy()} onInput={(event) => {
        const id = props.track.id;
        const before = engine.trackMixValue(id, "volume");
        const after = event.currentTarget.valueAsNumber;
        const apply = (value: number) => { engine.updateTrack(id, { volume: value }); };
        apply(after);
        projectHistory.record(before, after, apply, event.currentTarget);
      }} />
    </label>
  </li>;
}

export default function Play() {
  const [recording, setRecording] = createSignal(false);
  let input: HTMLTextAreaElement | undefined;
  const song = store.song;
  const working = () => store.running() !== "idle";
  const playing = () => song.isPlaying || strudel.status().playing;
  const code = () => strudel.selected() === "strudel";
  const started = () => song.tracks.length > 0 || song.audioTracks.length > 0 || code() || working();
  const provider = () => store.providers().find((item) => item.id === store.settings.orchestrateProvider && item.authenticated);
  const doing = createMemo(() => activity(store.log().filter((event) => event.type === "tool_call").at(-1)));
  const turn = () => conversation.turns().at(-1);
  /** Until the AI has changed something, what is playing is only the quick version. */
  const placeholder = () => working() && !store.log().some((event) => event.type === "tool_result" && event.ok && /^(?:add_track|update_track|remove_track)$/.test(event.tool ?? ""));
  const reply = () => turn()?.events.filter((event) => event.type === "assistant" || event.type === "done" || event.type === "error").at(-1);

  onMount(() => { void conversation.load(); input?.focus(); });

  function send(text = store.prompt()) {
    if (working() || recording() || projectHistory.busy() || (!text.trim() && !store.attachments().length)) return;
    store.setPrompt(text);
    void runGenerate();
  }
  async function toggle() {
    try {
      if (playing()) {
        await strudel.stop();
        return;
      }
      if (shouldRevealUntrustedStrudel({ selected: strudel.selected(), isUntrustedDraft: strudel.isUntrustedDraft(), mode: store.mode(), view: store.view() })) {
        if (store.view() !== "studio") store.setView("studio");
        if (store.mode() !== "studio") store.setMode("studio");
        store.showToast("Review the imported Strudel code in Studio before playing.");
        return;
      }
      await strudel.play();
    }
    catch (error) { store.showToast(errorMessage(error)); }
  }
  let recordingThread = "";
  onCleanup(() => { recordingThread = ""; setRecording(false); });

  const Prompt = (props: { placeholder: string; action: string }) => <form class="play-prompt" onSubmit={(event) => { event.preventDefault(); send(); }}>
    <For each={store.attachments()}>{(item) => <div class="play-attached"><span>{item.kind === "audio" ? "♫" : "▣"} {item.name}</span>
      <button type="button" aria-label={`Remove ${item.name}`} onClick={() => store.setAttachments(store.attachments().filter((other) => other.id !== item.id))}>×</button></div>}</For>
    <textarea ref={input} rows={1} aria-label="Describe the music" placeholder={props.placeholder} value={store.prompt()} data-testid="play-input"
      onInput={(event) => store.setPrompt(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        if (!event.repeat) send();
      }} />
    <div class="play-actions">
      <Microphone label="Hum it" active={(active) => {
        if (active) recordingThread = chats.selected();
        setRecording(active);
      }} attach={async (file) => {
        const thread = recordingThread || chats.selected();
        const attachment = await fileToAttachment(file, attachmentRoom());
        if (!attachment) throw new Error("That recording is too large to add to this message");
        if (thread !== chats.selected()) return;
        store.setAttachments([...store.attachments(), attachment]);
        input?.focus();
      }} />
      <button type="button" class="play-ai" onClick={() => store.setSettingsOpen(true)} data-testid="play-ai" title="Change which AI makes the music">{provider() ? `with ${provider()!.label}` : "Choose your AI"}</button>
      <Show when={!working()} fallback={<button type="button" class="play-go stop" onClick={cancelRun} data-testid="play-stop-ai">Stop</button>}>
        <button class="play-go" disabled={recording() || (!store.prompt().trim() && !store.attachments().length)} data-testid="play-send">{props.action}</button>
      </Show>
    </div>
  </form>;

  return <div class="play" data-testid="play-view">
    <header class="play-bar">
      <div class="brand"><span class="brand-mark" /><span class="brand-name">OmniSynth</span></div>
      <Show when={started()}>
        <input class="song-name" value={store.songName()} disabled={projectHistory.busy()} aria-label="Song name" onChange={(event) => store.setSongName(event.currentTarget.value)} />
        <SaveStatus />
      </Show>
      <span class="spacer" />
      <Show when={started()}>
        <button class="btn-ghost" disabled={!projectHistory.canUndo()} onClick={() => void projectHistory.undo().catch((error) => store.showToast(errorMessage(error)))}>Undo</button>
      </Show>
      <Projects simple empty={!started()} />
      <button class="btn-ghost" onClick={() => store.setMode("studio")} data-testid="mode-studio" title="Every track, sound and setting">Studio</button>
    </header>

    <Show when={started()} fallback={
      <main class="play-home">
        <h1>What do you want to hear?</h1>
        <Show when={reply()}>{(event) => <p class="play-reply" classList={{ failed: event().type === "error" }} role="status">{event().text}</p>}</Show>
        <Prompt placeholder="A slow song for a rainy day…" action="Make it" />
        <div class="play-moods" role="group" aria-label="Or start with a mood">
          <For each={STARTERS}>{(starter) => <button onClick={() => send(starter.label)} data-testid={`mood-${starter.id}`}>{starter.label}</button>}</For>
        </div>
        <p>You don’t need to know anything about music. Say it how you’d say it to a friend.</p>
      </main>
    }>
      <main class="play-song">
        <div class="play-now">
          <button class="play-toggle" onClick={() => void toggle()} aria-label={playing() ? "Stop" : "Play"} data-testid="play-toggle">{playing() ? "■" : "▶"}</button>
          <Show when={song.arrangement.length > 0 && !code()}>
            <ol class="play-sections" aria-label="Song sections">
              <For each={song.arrangement}>{(id, i) => {
                const section = () => song.sections.find((item) => item.id === id);
                return <li classList={{ now: playing() && song.currentSectionIndex === i() }} style={{ "flex-grow": section()?.bars ?? 4 }}>
                  <button onClick={() => engine.jumpToSection(id)} title={`Go to ${section()?.name ?? id}`}>{section()?.name ?? id}</button></li>;
              }}</For>
            </ol>
          </Show>
        </div>
        <Show when={!code()} fallback={<p class="play-code">This song is written as code. <button onClick={() => store.setMode("studio")}>Open it in Studio</button></p>}>
          <Timeline simple />
          <ul class="play-parts"><For each={song.tracks}>{(track, i) => <Part track={track} index={i()} />}</For></ul>
        </Show>
      </main>
      <footer class="play-talk">
        <Show when={working()} fallback={
          <Show when={reply()}>{(event) => <p class="play-reply" classList={{ failed: event().type === "error" }} role="status" data-testid="play-reply">{event().text}
            <Show when={!provider()}> <button onClick={() => store.setSettingsOpen(true)}>Choose your AI</button></Show></p>}</Show>
        }>
          <p class="play-reply working" role="status" data-testid="play-doing"><span class="spinner" />{placeholder() && provider() ? `Playing a quick version while ${provider()!.label} writes yours…` : doing()}</p>
        </Show>
        <Show when={!working() && provider()}>
          <div class="play-ideas"><For each={IDEAS}>{(idea) => <button onClick={() => send(idea)}>{idea}</button>}</For></div>
        </Show>
        <Prompt placeholder="What should change?" action="Send" />
      </footer>
    </Show>
  </div>;
}
