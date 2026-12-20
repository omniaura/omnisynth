import { bridge } from "../agent/client";
import { Show, createSignal, onCleanup, onMount } from "solid-js";
import { engine } from "../engine/engine";
import { store } from "../stores/app";
import { strudel } from "../engine/strudel";
import { NOTE_NAMES, SCALE_NAMES } from "../engine/presets";
import { exportSongFile, importSongFile, saveSong } from "../lib/songs";

import DittoFiles from "./DittoFiles";
import TempoControl from "./TempoControl";
import { projectHistory } from "../lib/history";
import { editTone } from "../lib/tone-history";

const Icon = {
  play: () => (
    <svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18">
      <path d="M8 5v14l11-7z" />
    </svg>
  ),
  stop: () => (
    <svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18">
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  ),
  gear: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18">
      <circle cx="12" cy="12" r="3" />
      <path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
    </svg>
  ),
};

export default function Transport(props: { onToggleView: () => void }) {
  const [update, setUpdate] = createSignal("");
  onMount(() => {
    const unsubscribe = bridge()?.updates.subscribe((text) => setUpdate(text));
    if (unsubscribe) onCleanup(unsubscribe);
  });
  const song = store.song;
  const provider = () => store.providers().find((p) => p.id === store.settings.orchestrateProvider);

  async function toggle(): Promise<void> {
    if (song.isPlaying || strudel.status().playing) await strudel.stop();
    else await strudel.play();
  }

  return (
    <header class="transport" data-testid="transport">
      <div class="transport-left">
        <div class="brand">
          <span class="brand-mark" />
          <span class="brand-name">OmniSynth</span>
        </div>
        <input
          class="song-name"
          disabled={projectHistory.busy()}
          value={store.songName()}
          onChange={(e) => store.setSongName(e.currentTarget.value)}
          aria-label="Song name"
          data-testid="song-name"
        />
      </div>

      <div class="transport-center">
        <select aria-label="Music engine" value={strudel.selected()} disabled={projectHistory.busy()} onChange={(event) => {
          const select = event.currentTarget;
          void strudel.select(select.value as "tone" | "strudel").catch((error) => {
            select.value = strudel.selected();
            store.showToast(error.message);
          });
        }} data-testid="music-engine">
          <option value="tone">Tone DAW</option><option value="strudel">Strudel</option>
        </select>
        <button class={`btn-play ${song.isPlaying || strudel.status().playing ? "playing" : ""}`} onClick={() => void toggle().catch((error) => store.showToast(error.message))} title={song.isPlaying || strudel.status().playing ? "Stop (Space)" : "Play (Space)"} data-testid="play">
          {song.isPlaying || strudel.status().playing ? <Icon.stop /> : <Icon.play />}
        </button>
        <TempoControl />
        <Show when={strudel.selected() === "tone"}>
        <label class="field">
          <span>Key</span>
          <select disabled={strudel.selected() === "strudel" || projectHistory.busy()} value={song.key} onChange={(e) => editTone(() => engine.setKey(e.currentTarget.value, song.scale))} data-testid="key">
            {NOTE_NAMES.map((n) => (
              <option value={n}>{n}</option>
            ))}
          </select>
          <select disabled={strudel.selected() === "strudel" || projectHistory.busy()} value={song.scale} onChange={(e) => editTone(() => engine.setKey(song.key, e.currentTarget.value))} data-testid="scale">
            {SCALE_NAMES.map((s) => (
              <option value={s}>{s}</option>
            ))}
          </select>
        </label>
        <label class="field">
          <span>Sig</span>
          <select disabled={strudel.selected() === "strudel" || projectHistory.busy()} value={`${song.timeSignature[0]}/${song.timeSignature[1]}`} onChange={(e) => {
            const [b, u] = e.currentTarget.value.split("/").map(Number);
            editTone(() => engine.setTimeSignature(b, u));
          }}>
            {!['4/4', '3/4', '6/8', '7/8', '5/4'].includes(`${song.timeSignature[0]}/${song.timeSignature[1]}`) && (
              <option value={`${song.timeSignature[0]}/${song.timeSignature[1]}`}>
                {`${song.timeSignature[0]}/${song.timeSignature[1]}`}
              </option>
            )}
            {["4/4", "3/4", "6/8", "7/8", "5/4"].map((s) => (
              <option value={s}>{s}</option>
            ))}
          </select>
        </label>
        </Show>
        <Show when={strudel.selected() === "tone" && song.currentSection}>
          <span class="section-pill" data-testid="current-section">
            ▸ {song.currentSection}
          </span>
        </Show>
      </div>

      <div class="transport-right">
        <Show when={window.omnisynth?.artifacts}><DittoFiles /></Show>
        <button class="btn-ghost" disabled={!projectHistory.canUndo()} onClick={() => void projectHistory.undo().catch((error) => store.showToast(error.message))} aria-label="Undo" title="Undo" data-testid="undo">↶</button>
        <button class="btn-ghost" disabled={!projectHistory.canRedo()} onClick={() => void projectHistory.redo().catch((error) => store.showToast(error.message))} aria-label="Redo" title="Redo" data-testid="redo">↷</button>
        <button class="btn-ghost" disabled={projectHistory.busy()} onClick={() => { try { saveSong(store.songName() || "Untitled"); } catch { store.showToast("Could not save song (storage unavailable or full)"); } }} title="Save to library">
          Save
        </button>
        <button class="btn-ghost" onClick={() => void exportSongFile().catch((error) => store.showToast(`Export failed: ${error instanceof Error ? error.message : String(error)}`))} title="Export .omnisynth.json">
          Export
        </button>
        <button class="btn-ghost" disabled={projectHistory.busy()} onClick={() => void importSongFile()} title="Import song file">
          Import
        </button>
        <button class={`btn-ghost ${store.visualsOpen() ? "active" : ""}`} onClick={() => store.setVisualsOpen(!store.visualsOpen())} title="Visuals code">
          Visuals
        </button>
        <button class="btn-ghost" onClick={props.onToggleView} title="Full-screen visualizer (F)" data-testid="visualizer">
          ⛶
        </button>
        <button class={`btn-ghost ${store.composerOpen() ? "active" : ""}`} onClick={() => store.setComposerOpen(!store.composerOpen())} title="Toggle composer">
          Composer
        </button>
        <Show when={update() && update() !== "Check for Updates…"}>
          <button class="btn-ghost small" onClick={() => bridge()?.updates.check()}>{update()}</button>
        </Show>
        <button class={`provider-pill ${provider()?.authenticated ? "ok" : "warn"}`} onClick={() => store.setSettingsOpen(true)} title="Inference settings" data-testid="provider-pill">
          <span class="dot" />
          <span class="pill-label">{provider()?.authenticated ? provider()!.label : "Connect inference"}</span>
        </button>
        <button class="btn-icon" onClick={() => store.setSettingsOpen(true)} title="Settings" data-testid="settings">
          <Icon.gear />
        </button>
      </div>
    </header>
  );
}
