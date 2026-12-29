import { bridge } from "../agent/client";
import { Show, createSignal, onCleanup, onMount } from "solid-js";
import { engine } from "../engine/engine";
import { store } from "../stores/app";
import { strudel } from "../engine/strudel";
import { NOTE_NAMES } from "../engine/presets";
import { keys } from "../lib/keys";
import { setShowFeedback } from "../lib/feedback";
import Icon from "./Icon";
import Menu, { MenuItem } from "./Menu";
import Projects, { projectAction, SaveStatus } from "./Projects";
import TempoControl from "./TempoControl";
import TuningControl, { ScaleOptions, tuningSummary } from "./TuningControl";
import { formatClock, formatPlace } from "../../shared/transport";
import { projectHistory } from "../lib/history";
import { attempt, hasPlayhead, isPlaying, moveBars, recorder, stopPlayback, toggleLoop, toggleMetronome, togglePlay, toStart } from "../lib/transport";
import { editTone } from "../lib/tone-history";
import { player, studio, webBuild as web } from "../lib/site";

const METERS = ["4/4", "3/4", "6/8", "7/8", "5/4"];

/** After a mouse click, leave Space and Enter free for the transport. */
function press(event: MouseEvent & { currentTarget: HTMLElement }, action: () => unknown) {
  if (event.detail > 0) event.currentTarget.blur();
  attempt(action);
}

function Control(props: { icon: Parameters<typeof Icon>[0]["name"]; label: string; keys?: string; class?: string; on?: boolean; disabled?: boolean; onClick: () => unknown; testid: string }) {
  return <button class={`btn-icon small ${props.class ?? ""}`} classList={{ active: props.on }} aria-label={props.label} aria-pressed={props.on} title={props.keys ? `${props.label} (${props.keys})` : props.label}
    disabled={props.disabled} onClick={(event) => press(event, props.onClick)} data-testid={props.testid}><Icon name={props.icon} /></button>;
}

/** Bar and beat, and the time from the start of the song. */
function Position() {
  const [text, setText] = createSignal(["1.1", "0:00"], { equals: (a, b) => a[0] === b[0] && a[1] === b[1] });
  onMount(() => {
    let frame = 0;
    const follow = () => {
      setText([formatPlace(engine.place()), formatClock(engine.deck.tempo().seconds(0, engine.deck.position()))]);
      frame = requestAnimationFrame(follow);
    };
    follow();
    onCleanup(() => cancelAnimationFrame(frame));
  });
  return <div class="position" role="timer" aria-label="Playhead" title="Bar and beat, and time" data-testid="position"><strong>{text()[0]}</strong><span>{text()[1]}</span></div>;
}

export default function Transport(props: { onToggleView: () => void }) {
  const [update, setUpdate] = createSignal("");
  onMount(() => {
    const unsubscribe = bridge()?.updates.subscribe((text) => setUpdate(text));
    if (unsubscribe) onCleanup(unsubscribe);
  });
  const song = store.song;

  const recording = () => song.recording !== null;
  const playLabel = () => !isPlaying() ? "Play" : hasPlayhead() ? "Pause" : "Stop";
  const canHideSketches = () => strudel.selected() === "tone" && song.tracks.length + song.audioTracks.length > 0;
  const meter = () => `${song.timeSignature[0]}/${song.timeSignature[1]}`;
  const scaleName = (name: string) => name.replaceAll("_", " ");

  return (
    <header class="transport" data-testid="transport">
      <div class="transport-left">
        <Show when={web}><span class="brand-mark" title="OmniSynth" /></Show>
        <input
          class="song-name"
          disabled={projectHistory.busy()}
          value={store.songName()}
          onChange={(e) => store.setSongName(e.currentTarget.value)}
          aria-label="Song name"
          title={store.songName()}
          data-testid="song-name"
        />
        <Projects />
        <SaveStatus />
      </div>

      <div class="transport-center">
        <Show when={hasPlayhead()}>
          <Control icon="start" label="Back to start" keys="Enter" disabled={recording()} onClick={toStart} testid="to-start" />
          <Control icon="back" label="Back one bar" keys="," class="step-bars" disabled={recording()} onClick={() => moveBars(-1)} testid="back-bar" />
          <Control icon="forward" label="Forward one bar" keys="." class="step-bars" disabled={recording()} onClick={() => moveBars(1)} testid="forward-bar" />
          <Control icon="stop" label="Stop and go back to start" onClick={stopPlayback} testid="stop" />
        </Show>
        <button class={`btn-play ${isPlaying() ? "playing" : ""}`} onClick={(event) => press(event, togglePlay)} aria-label={playLabel()} title={`${playLabel()} (Space)`} data-testid="play">
          <Icon name={!isPlaying() ? "play" : hasPlayhead() ? "pause" : "stop"} size={20} />
        </button>
        <Show when={hasPlayhead()}>
          <Control icon="record" label={recording() ? "Stop recording" : recorder.starting() ? "Opening microphone…" : "Record a voice track"} keys="R" class="btn-record" on={recording()} disabled={recorder.starting() || projectHistory.busy()} onClick={recorder.toggle} testid="record-take" />
          <Control icon="loop" label="Loop" keys="L" on={song.loop?.on ?? false} onClick={toggleLoop} testid="loop" />
          <Control icon="metronome" label="Metronome" keys="K" on={song.metronome} onClick={toggleMetronome} testid="metronome" />
          <Position />
        </Show>
        <TempoControl />
        <Menu label="Key, tuning, time and engine" class="btn-ghost song-setup" testid="song-setup" trigger={<>
          <span>{strudel.selected() === "tone" ? `${song.key} ${scaleName(song.scale)}${tuningSummary() && ` · ${tuningSummary()}`} · ${meter()}` : "Strudel"}</span><Icon name="chevron" size={14} />
        </>}>
          <Show when={strudel.selected() === "tone"}>
            <label class="menu-field"><span>Key</span>
              <select disabled={projectHistory.busy()} value={song.key} onChange={(e) => editTone(() => engine.setKey(e.currentTarget.value, engine.scale))} data-testid="key">
                {NOTE_NAMES.map((n) => <option value={n}>{n}</option>)}
              </select>
            </label>
            <label class="menu-field"><span>Scale</span>
              <select disabled={projectHistory.busy()} value={song.scale} onChange={(e) => editTone(() => engine.setKey(engine.key, e.currentTarget.value))} data-testid="scale">
                <ScaleOptions />
              </select>
            </label>
            <label class="menu-field"><span>Time signature</span>
              <select disabled={projectHistory.busy()} value={meter()} onChange={(e) => {
                const [b, u] = e.currentTarget.value.split("/").map(Number);
                editTone(() => engine.setTimeSignature(b, u));
              }} data-testid="time-signature">
                {!METERS.includes(meter()) && <option value={meter()}>{meter()}</option>}
                {METERS.map((s) => <option value={s}>{s}</option>)}
              </select>
            </label>
            <hr />
            <TuningControl />
            <hr />
          </Show>
          <label class="menu-field"><span>Music engine</span>
            <select aria-label="Music engine" value={strudel.selected()} disabled={projectHistory.busy()} onChange={(event) => {
              const select = event.currentTarget;
              void strudel.select(select.value as "tone" | "strudel").catch((error) => {
                select.value = strudel.selected();
                store.showToast(error.message);
              });
            }} data-testid="music-engine">
              <option value="tone">Tone DAW</option><option value="strudel">Strudel</option>
            </select>
          </label>
        </Menu>
      </div>

      <div class="transport-right">
        <Show when={update() && update() !== "Check for Updates…"}>
          <button class="btn-ghost small update" onClick={() => bridge()?.updates.check()}>{update()}</button>
        </Show>
        <button class="btn-icon" disabled={!projectHistory.canUndo()} onClick={() => void projectHistory.undo().catch((error) => store.showToast(error.message))} aria-label="Undo" title="Undo" data-testid="undo"><Icon name="undo" /></button>
        <button class="btn-icon" disabled={!projectHistory.canRedo()} onClick={() => void projectHistory.redo().catch((error) => store.showToast(error.message))} aria-label="Redo" title="Redo" data-testid="redo"><Icon name="redo" /></button>
        <button class="btn-share" onClick={() => projectAction("share")}>{player ? "Share" : "Publish"}</button>
        <Menu label="View and settings" testid="more-menu" align="end" trigger={<Icon name="more" />}>
          <MenuItem checked={store.visualsOpen()} onClick={() => store.setVisualsOpen(!store.visualsOpen())}>Visuals code</MenuItem>
          <Show when={canHideSketches()}><MenuItem checked={store.sketchesOpen()} onClick={() => store.setSketchesOpen(!store.sketchesOpen())}>Sketches</MenuItem></Show>
          <MenuItem keys="F" onClick={props.onToggleView} testid="visualizer">Full-screen visuals</MenuItem>
          <Show when={!web}><MenuItem title="Just the song and your message" onClick={() => store.setMode("simple")} testid="mode-simple">Simple view</MenuItem></Show>
          <hr />
          <MenuItem onClick={() => setShowFeedback(true)}>Feedback</MenuItem>
          <Show when={studio}>
            <MenuItem onClick={() => window.open("/workstation/NOTICES.txt", "_blank", "noopener")}>Licenses</MenuItem>
            <MenuItem onClick={() => window.open("/workstation/source.tar.gz", "_blank", "noopener")}>Source code (AGPLv3)</MenuItem>
          </Show>
          <Show when={!player}><MenuItem keys={keys(",")} onClick={() => store.setSettingsOpen(true)} testid="settings">Settings</MenuItem></Show>
        </Menu>
        <Show when={!player}>
          <button class="btn-icon" classList={{ active: store.composerOpen() }} aria-pressed={store.composerOpen()} onClick={() => store.setComposerOpen(!store.composerOpen())} aria-label="Producer panel" title={store.composerOpen() ? "Hide Producer" : "Show Producer"} data-testid="toggle-composer"><Icon name="panel" /></button>
        </Show>
      </div>
    </header>
  );
}
