import { WebNotice } from "./components/Projects";
import Studio from "./components/Studio";
import Play from "./components/Play";
import Listen from "./components/Listen";
import { listening } from "./lib/landing";
import { createEffect, Show, createSignal, onCleanup, onMount, untrack } from "solid-js";
import "./App.css";
import HydraCanvas from "./components/HydraCanvas";
import Transport from "./components/Transport";
import TrackList from "./components/TrackList";
import Timeline from "./components/Timeline";
import Arrangement from "./components/Arrangement";
import ModPanel from "./components/ModPanel";
import Composer from "./components/Composer";
import Settings from "./components/Settings";
import Feedback from "./components/Feedback";
import { showFeedback } from "./lib/feedback";
import CodeEditor from "./components/CodeEditor";
import StrudelPanel from "./components/StrudelPanel";
import { strudel } from "./engine/strudel";
import { engine } from "./engine/engine";
import { store } from "./stores/app";
import { refreshProviders } from "./lib/run";
import { installBridgeHandlers } from "./lib/bridge";
import { bridge } from "./agent/client";
import { EVALUATE_KEYS } from "./lib/keys";
import { registerLibraryPatches } from "./library";
import { executeTool } from "./agent/tools";
import { toolContext } from "./lib/songs";
import { projectHistory } from "./lib/history";
import { attempt, hasPlayhead, moveBars, recorder, tap, toggleLoop, toggleMetronome, togglePlay, toStart } from "./lib/transport";
import { editTone } from "./lib/tone-history";
import { errorMessage } from "../shared/errors";
import { autosave } from "./lib/autosave";
import { keepRecordings } from "./lib/recordings";
import { mayPersistLocal, onStudioLeave, player, studio, webBuild } from "./lib/site";
import { SessionNotice } from "./web/AccountSettings";

/** Single keys in the studio, shown in the tooltip of each button. */
const SHORTCUTS: Record<string, () => unknown> = {
  enter: toStart, ",": () => moveBars(-1), ".": () => moveBars(1), r: recorder.toggle, l: toggleLoop, k: toggleMetronome, t: tap,
};

export default function App() {
  const [visualError, setVisualError] = createSignal<string | null>(null);
  const [draft, setDraft] = createSignal(store.visuals());
  const [draftDirty, setDraftDirty] = createSignal(false);
  let draftFromUntrustedImport = false;
  let lastVisualsSyncVersion = untrack(store.visualsSyncVersion);
  const editDraft = (code: string) => {
    projectHistory.check();
    draftFromUntrustedImport = false;
    const before = draft();
    applyDraft(code);
    projectHistory.record(before, code, applyDraft, draftGroup);
  };
  const draftGroup = {};
  const applyDraft = (code: string) => {
    setDraft(code);
    setDraftDirty(code !== store.visuals());
    if (untrack(store.visualsDraft) !== code) store.setVisualsDraft(code === store.visuals() ? null : code);
  };
  const runDraft = () => {
    try {
      draftFromUntrustedImport = false;
      store.setVisuals(draft()); // Also clears the staged draft in the store.
      setDraftDirty(false);
    } catch (err) {
      store.showToast(errorMessage(err));
    }
  };
  // The visuals tool replaces the store value directly without bumping `visualsSyncVersion`.
  // An unchanged draft follows it; manual un-run edits are kept and announced via toast.
  createEffect(() => {
    const v = store.visuals();
    if (untrack(store.visualsSyncVersion) !== lastVisualsSyncVersion) return;
    if (untrack(store.visualsDraft) !== null) return;
    if (!untrack(draftDirty) || draftFromUntrustedImport) {
      draftFromUntrustedImport = false;
      setDraft(v);
      setDraftDirty(false);
    } else if (untrack(draft) !== v) {
      store.showToast("Visuals were updated; your un-run edits are kept in the editor. Run them to replace the update.");
    }
  });
  // Project load, New, Undo, and session recovery atomically reset both active visuals and staged
  // draft so discarded untrusted visuals cannot linger in the editor across project boundaries.
  createEffect(() => {
    const version = store.visualsSyncVersion();
    if (version === lastVisualsSyncVersion) return;
    lastVisualsSyncVersion = version;
    const active = untrack(store.visuals);
    const pendingDraft = untrack(store.visualsDraft);
    if (pendingDraft !== null) {
      draftFromUntrustedImport = true;
      setDraft(pendingDraft);
      setDraftDirty(pendingDraft !== active);
    } else {
      draftFromUntrustedImport = false;
      setDraft(active);
      setDraftDirty(false);
    }
  });
  // Imported projects with untrusted visuals stage their code in visualsDraft without executing
  // it in HydraCanvas until the user explicitly clicks Run.
  createEffect(() => {
    const pendingDraft = store.visualsDraft();
    if (pendingDraft !== null && pendingDraft !== untrack(draft)) {
      draftFromUntrustedImport = true;
      applyDraft(pendingDraft);
    }
  });
  const [cursorHidden, setCursorHidden] = createSignal(false);
  let cursorTimer: ReturnType<typeof setTimeout> | undefined;

  /** Sketches are a way to start, so they step aside once the project has music of its own. */
  const showSketches = () => store.sketchesOpen() || strudel.selected() === "strudel" || !(store.song.tracks.length || store.song.audioTracks.length);

  const toggleView = () => store.setView(store.view() === "visualizer" ? "studio" : "visualizer");

  function hasNativeTextHistory(target: Element | null): boolean {
    return target instanceof HTMLElement && !target.closest(".cm-editor") &&
      (target.isContentEditable || target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLInputElement && /^(text|number|search|email|password|tel|url)$/.test(target.type)));
  }

  function changeHistory(direction: "undo" | "redo"): void {
    void projectHistory[direction]().catch((error) => store.showToast(errorMessage(error)));
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable;
    const shortcut = (e.metaKey || e.ctrlKey) && !e.altKey ? e.key.toLowerCase() : "";
    if (!hasNativeTextHistory(target) && (shortcut === "z" || shortcut === "y")) {
      e.preventDefault();
      changeHistory(shortcut === "y" || e.shiftKey ? "redo" : "undo");
      return;
    }
    if (e.repeat && (e.key === " " || e.key === "f" || e.key === "F")) return;
    if ((typing && e.key !== "Escape") || (store.settingsOpen() && (e.key === " " || e.key === "f" || e.key === "F"))) return;
    if (e.key === " ") {
      // Space on a focused control activates it (keyboard access); elsewhere it toggles the transport.
      if (target.closest("button, a[href], summary, [role='button'], [role='checkbox'], [role='switch'], [role='tab'], [role='menuitem'], [role='option']")) return;
      e.preventDefault();
      attempt(togglePlay);
    }
    if (store.mode() === "studio" && !store.settingsOpen() && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !document.querySelector(":popover-open, dialog[open]")) {
      const action = SHORTCUTS[e.key.toLowerCase()];
      if (action && !(e.key === "Enter" && target.closest("button, a[href], summary, [role]")) && (action === tap || hasPlayhead())) {
        e.preventDefault();
        attempt(action);
      }
    }
    if ((e.key === "f" || e.key === "F") && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      toggleView();
    }
    if (e.key === "Escape") {
      if (store.view() === "visualizer") store.setView("studio");
      store.setSettingsOpen(false);
    }
    if (bridge() && (e.metaKey || e.ctrlKey) && e.key === ",") {
      e.preventDefault();
      store.setSettingsOpen(true);
    }
  }

  function onPointerMove(): void {
    if (store.view() !== "visualizer") return;
    setCursorHidden(false);
    if (cursorTimer) clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => setCursorHidden(true), 2500);
  }

  createEffect(() => {
    if (store.view() !== "visualizer") {
      if (cursorTimer) clearTimeout(cursorTimer);
      cursorTimer = undefined;
      setCursorHidden(false);
    }
  });

  onMount(() => {
    registerLibraryPatches();
    const pendingRecordTimers = new Set<ReturnType<typeof setTimeout>>();
    const pendingRecordResolvers = new Set<() => void>();
    const cancelPendingRecordings = () => {
      for (const timer of pendingRecordTimers) clearTimeout(timer);
      pendingRecordTimers.clear();
      for (const cancel of pendingRecordResolvers) cancel();
      pendingRecordResolvers.clear();
    };
    onCleanup(cancelPendingRecordings);
    onCleanup(onStudioLeave(cancelPendingRecordings));
    engine.deck.onRecorded = (_id, apply) => {
      // Undo or a project change may still be running; the take waits its turn.
      return new Promise<boolean>((resolve, reject) => {
        let done = false;
        const finish = (value: boolean) => {
          if (done) return;
          done = true;
          pendingRecordResolvers.delete(cancel);
          resolve(value);
        };
        const cancel = () => finish(false);
        pendingRecordResolvers.add(cancel);
        const place = () => {
          if (done) return;
          if (!mayPersistLocal()) { finish(false); return; }
          if (projectHistory.busy()) {
            const timer = setTimeout(() => {
              pendingRecordTimers.delete(timer);
              place();
            }, 50);
            pendingRecordTimers.add(timer);
            return;
          }
          try { editTone(apply); } catch (error) {
            if (!done) {
              done = true;
              pendingRecordResolvers.delete(cancel);
              reject(error);
            }
            return;
          }
          // If autosave is off, switched projects, or failed, resolve false immediately so the
          // recovery queue never deadlocks and the unfinished safety copy stays in IndexedDB.
          const project = autosave.id();
          void autosave.flush().then(() => {
            const state = autosave.current().state;
            finish(mayPersistLocal() && autosave.id() === project && state !== "off" && state !== "failed");
          }, () => finish(false));
        };
        place();
      });
    };
    engine.deck.onProblem = store.showToast;
    if (bridge()) onCleanup(keepRecordings());
    const uninstallBridge = installBridgeHandlers();
    onCleanup(uninstallBridge);
    const unsubHistory = bridge()?.onProjectHistory?.((direction) => {
      if (hasNativeTextHistory(document.activeElement)) document.execCommand(direction);
      else changeHistory(direction);
    });
    if (unsubHistory) onCleanup(unsubHistory);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointermove", onPointerMove);
    if (bridge() && bridge()?.platform !== "darwin") document.body.classList.add("no-traffic-lights");
    if (webBuild) document.body.classList.add("web");
    // A phone starts on the song. Producer is one button away there.
    if (player || (studio && innerWidth < 900)) store.setComposerOpen(false);
    if (!player) void refreshProviders().catch((error) => store.showToast(errorMessage(error)));
    // Resume the audio context on first interaction so Play is instant.
    const resume = () => void engine.init().catch((error) => store.showToast(errorMessage(error)));
    window.addEventListener("pointerdown", resume, { once: true });
    onCleanup(() => window.removeEventListener("pointerdown", resume));
    // Debug/QA handle; keep it out of production builds.
    if (import.meta.env.DEV || bridge()?.qa) {
      (window as unknown as { __omnisynth: unknown }).__omnisynth = { engine, store, tools: (name: string, args: Record<string, unknown>) => executeTool(name, args, toolContext) };
    }
  });
  onCleanup(() => {
    document.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("pointermove", onPointerMove);
  });

  return (
    <div class={`app view-${store.view()} ${cursorHidden() && store.view() === "visualizer" ? "cursor-hidden" : ""}`} data-testid="app" data-view={store.view()}>
      {/* The listening page has its own light background, so a phone does not have to draw visuals. */}
      <Show when={!listening()} fallback={<Listen />}>
      <HydraCanvas onError={setVisualError} />
      <Show when={store.view() === "studio"}>
        <Show when={store.mode() === "studio"} fallback={<Play />}>
        <div class="chrome" classList={{ "visuals-open": store.visualsOpen() }}>
          <Transport onToggleView={toggleView} />
          <Show when={webBuild}><WebNotice /></Show>
          <Show when={studio}><SessionNotice /></Show>
          <main class={`workspace ${store.composerOpen() ? "" : "composer-hidden"}`}>
            <div class="center">
              <Show when={showSketches()}><Studio /></Show>
              <Show when={strudel.selected() === "tone"} fallback={<StrudelPanel />}>
              <Timeline />
              <Arrangement />
              <TrackList />
              <ModPanel />
              </Show>
              <Show when={store.visualsOpen()}>
                <section class="panel visuals-panel" data-testid="visuals" ref={(panel) => requestAnimationFrame(() => panel.scrollIntoView({ block: "nearest" }))}>
                  <div class="panel-head">
                    <h2>Visuals</h2>
                    <span class="muted">Hydra · a.fft[0..3], level(), time, bpm</span>
                    <Show when={visualError()}>
                      <span class="error tiny">{visualError()}</span>
                    </Show>
                    <div class="spacer" />
                    <button class="btn-primary small" disabled={projectHistory.busy()} onClick={runDraft}>
                      Run {EVALUATE_KEYS}
                    </button>
                  </div>
                  <div class="visuals-editor">
                    <CodeEditor label="hydra" code={draft} onCodeChange={editDraft} onEvaluate={runDraft} />
                  </div>
                </section>
              </Show>
            </div>
            <Show when={store.composerOpen()}><Composer /></Show>
          </main>
        </div>
        </Show>
      </Show>
      <Show when={store.view() === "visualizer"}>
        <div class="visualizer-overlay" data-testid="visualizer-overlay">
          <button class="visualizer-pill" onClick={() => store.setView("studio")} title="Back to studio (F or Esc)" data-testid="exit-visualizer">
            <span class="dot" classList={{ live: store.song.isPlaying }} />
            {store.songName()} · {store.song.bpm} BPM
            <Show when={store.song.currentSection}>
              <span class="muted"> · {store.song.currentSection}</span>
            </Show>
            <kbd>F</kbd>
          </button>
          <Show when={store.running() !== "idle"}>
            <div class="visualizer-status">
              <span class="spinner" />
              {store.status() || "Working…"}
            </div>
          </Show>
        </div>
      </Show>
      </Show>
      <Settings />
      <Show when={showFeedback()}><Feedback /></Show>
      <Show when={store.toast()}>
        <div class="toast" data-testid="toast">
          {store.toast()}
        </div>
      </Show>
    </div>
  );
}
