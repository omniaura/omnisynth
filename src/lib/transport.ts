import { createSignal } from "solid-js";
import { errorMessage } from "../../shared/errors";
import { tapTempo } from "../../shared/transport";
import { engine } from "../engine/engine";
import { listInputs, type InputDevice } from "../engine/recorder";
import { strudel } from "../engine/strudel";
import { store } from "../stores/app";
import { projectHistory } from "./history";
import { shouldRevealUntrustedStrudel } from "./play-guard";
import { mayPersistLocal, onStudioClear, onStudioLeave } from "./site";
import { editTone } from "./tone-history";

/** What the transport buttons, the keyboard and the tools do. */

export const isPlaying = (): boolean => store.song.isPlaying || strudel.status().playing;
/** Strudel code always runs from its start: it has no playhead to move. */
export const hasPlayhead = (): boolean => strudel.selected() === "tone";

const report = (error: unknown) => store.showToast(errorMessage(error));

/** Run a transport action from a button or a key, and say what went wrong if it fails. */
export function attempt(action: () => unknown): void {
  void (async () => action())().catch(report);
}

export async function togglePlay(): Promise<void> {
  if (engine.isPlaying || strudel.status().playing) return strudel.pause();
  if (shouldRevealUntrustedStrudel({ selected: strudel.selected(), isUntrustedDraft: strudel.isUntrustedDraft(), mode: store.mode(), view: store.view() })) {
    if (store.view() !== "studio") store.setView("studio");
    if (store.mode() !== "studio") store.setMode("studio");
    store.showToast("Review the imported Strudel code in Studio before playing.");
    return;
  }
  return strudel.play();
}

/** Stop, and go back to the start of the song, or of the loop when it is on. */
export async function stopPlayback(): Promise<void> {
  await strudel.stop();
  if (hasPlayhead()) engine.locateBar(engine.activeLoop()?.start ?? 0);
}

export const toStart = (): void => engine.locateBar(engine.activeLoop()?.start ?? 0);
export function moveBars(bars: number): void {
  const { bar, offset } = engine.place();
  // Back goes to the start of this bar first, unless the playhead is already there. A playing song
  // has always moved on a little, so just after the bar line counts, or Back could never get past it.
  engine.locateBar(bar + bars + (bars < 0 && offset > (engine.isPlaying ? 0.5 : 1e-6) ? 1 : 0));
}
export const toggleLoop = (): void => { engine.setLoop(!store.song.loop?.on); };
export const toggleMetronome = (): void => engine.deck.setMetronome(!store.song.metronome);

// --- Tempo ---
export function commitTempo(bpm: number, group?: object): Promise<void> | void {
  if (strudel.selected() === "strudel") return strudel.setTempo(bpm);
  const previous = engine.bpm;
  store.setToneBpm(bpm);
  projectHistory.record(previous, engine.bpm, store.setToneBpm, group);
}

const tapped = tapTempo();
/** Taps close together are one undo step. */
const taps = {};
export function tap(): void {
  const bpm = tapped(performance.now());
  if (bpm !== null && !projectHistory.busy() && !strudel.evaluating()) attempt(() => commitTempo(bpm, taps));
}

// --- Recording ---
const deviceKey = "omnisynth.microphone";
function remembered(): string { try { return localStorage.getItem(deviceKey) ?? ""; } catch { return ""; } }

const [inputs, setInputs] = createSignal<InputDevice[]>([]);
const [device, setDevice] = createSignal(remembered());
const [armed, setArmed] = createSignal("");
const [starting, setStarting] = createSignal(false);
let sessionGen = 0;

onStudioLeave(() => {
  sessionGen++;
  setStarting(false);
});

onStudioClear(() => {
  sessionGen++;
  setInputs([]);
  setDevice("");
  setArmed("");
  setStarting(false);
});

export const recorder = {
  inputs, device, starting, arm: setArmed,
  /** The recorded track the next take goes onto. */
  target: () => store.song.audioTracks.find((track) => track.id === armed()) ?? store.song.audioTracks[0],
  refresh(): void {
    const gen = sessionGen;
    void listInputs().then((list) => {
      if (gen === sessionGen) setInputs(list);
    }).catch(() => undefined);
  },
  choose(id: string): void {
    setDevice(id);
    if (mayPersistLocal()) {
      try { localStorage.setItem(deviceKey, id); } catch { /* remembered for this session only */ }
    }
    void engine.deck.setMonitor(false);
  },
  async toggle(): Promise<void> {
    if (store.song.recording) return strudel.pause();
    if (starting() || projectHistory.busy() || !mayPersistLocal()) return;
    const gen = sessionGen;
    setStarting(true);
    try {
      if (!hasPlayhead()) await strudel.select("tone");
      if (gen !== sessionGen || !mayPersistLocal() || projectHistory.busy()) return;
      await engine.init();
      if (gen !== sessionGen || !mayPersistLocal() || projectHistory.busy()) return;
      const before = recorder.target()?.id;
      const id = before ?? editTone(() => engine.deck.add()).id;
      setArmed(id);
      const known = inputs().some((input) => input.id === device());
      try { await engine.deck.record(id, { device: known ? device() : "", countIn: 1 }); }
      catch (error) {
        // Do not leave an empty track behind when the microphone could not be used.
        if (!before && gen === sessionGen && mayPersistLocal()) await projectHistory.undo();
        throw error;
      }
      if (gen !== sessionGen || !mayPersistLocal()) {
        engine.deck.discardRecording();
        return;
      }
      // Names are only available once the microphone has been allowed.
      const list = await listInputs();
      if (gen === sessionGen && mayPersistLocal()) setInputs(list);
    } catch (error) {
      if (gen !== sessionGen) return;
      const name = error instanceof DOMException ? error.name : "";
      store.showToast(name === "NotAllowedError" ? "OmniSynth can’t use the microphone. Allow it in System Settings → Privacy & Security → Microphone."
        : name === "NotFoundError" || name === "OverconstrainedError" ? "No microphone found. Connect one and try again." : errorMessage(error));
    } finally { if (gen === sessionGen) setStarting(false); }
  },
};
