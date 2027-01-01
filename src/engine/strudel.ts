import { reshape } from "../../shared/voices";
import { readStudio, sketch, studioCode, gains, type Sketch } from "../../shared/studio";
import { createMemo, createRoot, createSignal } from "solid-js";
import { bridge } from "../agent/client";
import { engine } from "./engine";
import { projectHistory } from "../lib/history";
import { mayPersistLocal, onStudioClear, onStudioLeave, player } from "../lib/site";
import { beatsPerCycle, declaredBpm, DEFAULT_BEATS_PER_CYCLE } from "./strudel-tempo";

export const DEFAULT_STRUDEL = `setcpm(120/4)
stack(
  s("sbd*4").gain(0.55),
  s("white*8").hpf(6500).decay(0.03).sustain(0).gain(0.12),
  note("<c2 eb2 f2 bb1>").s("sawtooth").lpf(700).decay(0.2).sustain(0).gain(0.2),
  note("c4 [eb4 g4] bb4 g4").s("sine").slow(2).room(0.3).gain(0.2)
)`;
function storageGet(key: string): string | null {
  if (player) return null;
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  if (!mayPersistLocal()) return;
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    /* ignore storage unavailable / quota errors */
  }
}

function storageRemove(key: string): void {
  if (!mayPersistLocal()) return;
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(key);
  } catch {
    /* ignore storage unavailable errors */
  }
}

const UNTRUSTED_DRAFT_KEY = "omnisynth.strudel.untrusted";

const savedStrudelCode = storageGet("omnisynth.strudel.code");
const [code, setCodeSignal] = createSignal(savedStrudelCode ?? DEFAULT_STRUDEL);
const codeBpm = createRoot(() => createMemo(() => declaredBpm(code())));
const [selected, setSelected] = createSignal<"tone" | "strudel">(storageGet("omnisynth.music-engine") === "strudel" ? "strudel" : "tone");
type TempoOverride = { bpm: number; beats: number };
export type StrudelProject = { code: string; selected: boolean; tempo?: TempoOverride };

function readTempo(value: unknown): TempoOverride | undefined {
  if (!value || typeof value !== "object") return;
  const { bpm, beats } = value as Partial<TempoOverride>;
  if (typeof bpm === "number" && bpm >= 40 && bpm <= 300 && typeof beats === "number" && beats >= 0.5 && beats <= 32) return { bpm, beats };
}

const savedTempo = () => {
  try {
    const saved = JSON.parse(storageGet("omnisynth.strudel.tempo") ?? "null");
    if (saved?.code === code()) return readTempo(saved.tempo);
  } catch { /* Invalid local preference. */ }
};
const [override, setOverride] = createSignal<TempoOverride | undefined>(savedTempo());
const [sourceTempo, setSourceTempo] = createSignal<{ code: string; bpm: number; beats: number }>();
const [evaluating, setEvaluating] = createSignal(false);
// True while the active Strudel draft originated from an unexecuted external import
// (Ditto Files, local `.omnisynth`, or share link), preventing Undo/Redo from auto-running it.
// Persisted alongside `omnisynth.strudel.code` so large/unrecoverable sessions cannot drop it on restart.
// Stored as a SolidJS signal so Publish and Share warnings update reactively across project imports.
const [untrustedDraft, setUntrustedDraftSignal] = createSignal(storageGet(UNTRUSTED_DRAFT_KEY) === "1");
function setUntrustedDraft(value: boolean): void {
  setUntrustedDraftSignal(value);
  if (value) storageSet(UNTRUSTED_DRAFT_KEY, "1");
  else storageRemove(UNTRUSTED_DRAFT_KEY);
}
const [status, setStatus] = createSignal({ cycle: 0, meters: [] as number[], playing: false, error: null as string | null, events: 0, cps: 0.5, rms: 0, bands: [0, 0, 0, 0], audioContext: "uninitialized" });
let frame: HTMLIFrameElement | null = null;
let ready: Promise<void> | null = null;
let cancelInit: ((reason: Error) => void) | null = null;
let origin = "";
let frameToken: string | null = null;
let nextID = 0;
let revision = 0;
let removeListener = () => {};
const pending = new Map<number, { operation: number; resolve: (state: unknown) => void; reject: (error: Error) => void; expire: () => void; limit: number; timer: ReturnType<typeof setTimeout> }>();

const MIN_FRAME_TOKEN_LEN = 16;
const ALLOWED_AUDIO_CONTEXT_STATES = new Set(["uninitialized", "suspended", "running", "closed"]);

export function createUnexpectedLoadHandler(onUnexpectedLoad: () => void): () => void {
  let loadCount = 0;
  let triggered = false;
  return () => {
    loadCount++;
    if (loadCount <= 1 || triggered) return;
    triggered = true;
    onUnexpectedLoad();
  };
}

export function createStrudelMessageReceiver(opts: {
  getSource: () => MessageEventSource | null;
  expectedOrigin: string;
  onReady: (token: string) => void;
  onInitError: (errorMessage: string) => void;
  onMeter: (data: Record<string, unknown>) => void;
  onReply: (data: Record<string, unknown>) => void;
  onTapResumed?: (data: Record<string, unknown>) => void;
}): (event: MessageEvent) => void {
  let boundToken: string | null = null;
  let settled = false;
  return (event: MessageEvent) => {
    if (event.source !== opts.getSource() || event.origin !== opts.expectedOrigin || event.data?.channel !== "omnisynth-strudel") {
      return;
    }
    const data = event.data as Record<string, unknown>;
    if (data.type === "ready") {
      // Strictly one-time bootstrap handshake; never rebind an existing iframe's token.
      if (settled) return;
      if (typeof data.token !== "string" || data.token.length < MIN_FRAME_TOKEN_LEN) return;
      settled = true;
      boundToken = data.token;
      opts.onReady(data.token);
      return;
    }
    if (data.type === "init-error") {
      // Ignore post-ready `init-error` messages so untrusted Strudel code cannot detach the parent listener.
      if (settled) return;
      settled = true;
      opts.onInitError(typeof data.error === "string" ? data.error.slice(0, 2000) : "unknown error");
      return;
    }
    if (!settled || boundToken === null || typeof data.token !== "string" || data.token !== boundToken) {
      return;
    }
    if (data.type === "meter") {
      opts.onMeter(data);
      return;
    }
    if (data.type === "tap-resumed") {
      opts.onTapResumed?.(data);
      return;
    }
    if (data.type === "reply") {
      opts.onReply(data);
    }
  };
}

function update(value: Record<string, unknown>): void {
  setStatus((previous) => ({
    ...previous,
    cycle: typeof value.cycle === "number" && Number.isFinite(value.cycle) ? Math.max(0, value.cycle) : previous.cycle,
    meters: value.playing === false ? [] : value.meters === undefined ? previous.meters :
      Array.isArray(value.meters) && value.meters.length === 6 && value.meters.every(x => Number.isFinite(x) && x >= 0) ? value.meters : [],
    playing: typeof value.playing === "boolean" ? value.playing : previous.playing,
    cps: typeof value.cps === "number" && value.cps >= 1 / 60 && value.cps <= 32 ? value.cps : previous.cps,
    error: value.error === null ? null : typeof value.error === "string" ? value.error.slice(0, 2000) : previous.error,
    events: typeof value.events === "number" && Number.isInteger(value.events) && value.events >= 0 ? value.events : previous.events,
    audioContext: typeof value.audioContext === "string" && ALLOWED_AUDIO_CONTEXT_STATES.has(value.audioContext) ? value.audioContext : previous.audioContext,
    rms: typeof value.rms === "number" && Number.isFinite(value.rms) ? Math.max(0, Math.min(1, value.rms)) : previous.rms,
    bands: Array.isArray(value.bands) && value.bands.length === 4 && value.bands.every((v) => typeof v === "number" && Number.isFinite(v))
      ? value.bands.map((v: number) => Math.max(0, Math.min(1, v))) : previous.bands,
  }));
}

const FRAME_HIDDEN = "position:fixed;width:1px;height:1px;left:-10000px;border:0";
const FRAME_TAP = "position:fixed;z-index:60;left:50%;top:50%;transform:translate(-50%,-50%);width:min(320px,86vw);height:120px;border:0;border-radius:14px;box-shadow:0 0 0 100vmax rgb(0 0 0 / 55%)";
const TAP_AFTER_MS = 700;
export const TAP_WAIT_TIMEOUT_MS = 120_000;
let suspendedSince: number | null = null;
/** A frame that has played needs no tap, so a song cannot bring it into view by suspending its own sound. */
let heard: HTMLIFrameElement | null = null;

/** Safari keeps the frame silent until a tap inside it, so bring its button into view while it waits. */
export function needsTap(audioContext: unknown, waiting: boolean, since: number | null, now: number): { since: number | null; show: boolean } {
  if (audioContext !== "suspended" || !waiting) return { since: null, show: false };
  const start = since ?? now;
  return { since: start, show: now - start >= TAP_AFTER_MS };
}

/** Keep a bounded timeout while waiting for a user tap, then restore the command's normal timeout once hidden. */
export function tapTimerDelay(show: boolean, limit: number): number {
  return show ? Math.max(limit, TAP_WAIT_TIMEOUT_MS) : limit;
}

function showTap(show: boolean): void {
  if (!frame || show === !frame.hasAttribute("aria-hidden")) return;
  frame.style.cssText = show ? FRAME_TAP : FRAME_HIDDEN;
  if (show) frame.removeAttribute("aria-hidden");
  else frame.setAttribute("aria-hidden", "true");
  // Waiting for a person gets a bounded grace window rather than disarming timeouts indefinitely,
  // and the normal command timeout starts again as soon as the tap overlay hides.
  for (const call of pending.values()) {
    clearTimeout(call.timer);
    call.timer = setTimeout(call.expire, tapTimerDelay(show, call.limit));
  }
}

function isStudioSessionPaused(): boolean {
  return !player && !mayPersistLocal();
}

async function initialize(): Promise<void> {
  if (isStudioSessionPaused()) throw new Error("Studio session is paused.");
  if (ready) return ready;
  const bootState: { iframe: HTMLIFrameElement | null; cancel: ((reason: Error) => void) | null } = {
    iframe: null,
    cancel: null,
  };
  let bootPromise: Promise<void> | null = null;
  bootPromise = (async () => {
    const info = await bridge()?.bridge.info();
    if (ready !== bootPromise || isStudioSessionPaused()) {
      throw new Error("Strudel initialization was cancelled.");
    }
    const web = import.meta.env.MODE === "web";
    if (!web && !info?.port) throw new Error("Strudel needs the OmniSynth desktop bridge.");
    const url = web ? "/workstation/strudel/index.html" : `http://127.0.0.1:${info!.port}/strudel/index.html`;
    origin = web ? "null" : new URL(url).origin;
    frame = document.createElement("iframe");
    frame.title = "Isolated Strudel audio engine";
    frame.sandbox.add("allow-scripts");
    if (!web) frame.sandbox.add("allow-same-origin");
    frame.allow = "autoplay";
    frame.style.cssText = FRAME_HIDDEN;
    frame.setAttribute("aria-hidden", "true");
    const iframe = frame;
    bootState.iframe = iframe;
    await new Promise<void>((resolve, reject) => {
      let initSettled = false;
      const clearInitCancel = () => {
        if (cancelInit === bootState.cancel) cancelInit = null;
      };
      const timer = setTimeout(() => {
        if (initSettled) return;
        initSettled = true;
        clearInitCancel();
        window.removeEventListener("message", receive);
        iframe.removeEventListener("load", onFrameLoad);
        reject(new Error("Strudel engine did not initialize."));
      }, 15000);
      const receive = createStrudelMessageReceiver({
        getSource: () => iframe.contentWindow,
        expectedOrigin: origin,
        onReady: (token) => {
          if (initSettled) return;
          initSettled = true;
          clearTimeout(timer);
          clearInitCancel();
          frameToken = token;
          resolve();
        },
        onInitError: (errMsg) => {
          if (initSettled) return;
          initSettled = true;
          clearTimeout(timer);
          clearInitCancel();
          window.removeEventListener("message", receive);
          iframe.removeEventListener("load", onFrameLoad);
          reject(new Error(`Strudel engine failed to initialize: ${errMsg}`));
        },
        onMeter: (data) => {
          if (data.operation !== revision || isStudioSessionPaused()) return;
          update(data);
          if (!web) return;
          if (data.audioContext === "running") heard = iframe;
          const tap = needsTap(data.audioContext, evaluating() && pending.size > 0 && heard !== iframe, suspendedSince, Date.now());
          suspendedSince = tap.since;
          showTap(tap.show);
        },
        onTapResumed: (data) => {
          if (!web || frame !== iframe || data.operation !== revision || isStudioSessionPaused()) return;
          if (typeof data.id !== "number" || !Number.isSafeInteger(data.id)) return;
          const call = pending.get(data.id);
          if (!call || call.operation !== revision) return;
          const frameState =
            data.state && typeof data.state === "object" && !Array.isArray(data.state)
              ? (data.state as Record<string, unknown>)
              : null;
          if (frameState?.audioContext !== "running") return;
          update(frameState);
          heard = iframe;
          suspendedSince = null;
          showTap(false);
          try {
            iframe.contentWindow?.postMessage(
              { channel: "omnisynth-strudel", action: "tap-ack", id: data.id, operation: data.operation },
              origin === "null" ? "*" : origin,
            );
          } catch {
            /* ignore closed frame */
          }
        },
        onReply: (data) => {
          const call = typeof data.id === "number" ? pending.get(data.id) : undefined;
          if (!call) return;
          clearTimeout(call.timer);
          pending.delete(data.id as number);
          const replyState =
            data.state && typeof data.state === "object" && !Array.isArray(data.state)
              ? (data.state as Record<string, unknown>)
              : null;
          if (replyState && call.operation === revision) {
            update(replyState);
            if (web && replyState.audioContext === "running") heard = iframe;
          }
          if (pending.size === 0 || call.operation === revision) {
            suspendedSince = null;
            showTap(false);
          }
          if (data.ok === true) {
            call.resolve(data.state);
          } else {
            const errMsg = typeof data.error === "string" ? data.error.slice(0, 2000) : "Strudel evaluation failed.";
            const err = new Error(errMsg) as Error & { resetRequired?: boolean };
            if (data.resetRequired === true && call.operation === revision) {
              err.resetRequired = true;
              resetFrame(iframe, call.operation, err);
            }
            call.reject(err);
          }
        },
      });
      const onFrameLoad = createUnexpectedLoadHandler(() => {
        if (frame !== iframe) return;
        const navErr = new Error("Strudel frame navigated unexpectedly; resetting.");
        if (!initSettled) {
          initSettled = true;
          clearTimeout(timer);
          clearInitCancel();
          window.removeEventListener("message", receive);
          iframe.removeEventListener("load", onFrameLoad);
          reject(navErr);
          return;
        }
        // Never rebind the channel token after an unexpected reload/navigation: under the frame CSP
        // (`script-src ... blob:`) with `allow-same-origin`, untrusted code could navigate to a
        // same-origin `blob:` HTML document and post a forged `ready`. Tear down the iframe
        // immediately and reject pending calls so the next command creates a fresh iframe from the
        // parent-controlled `src` with a new one-time handshake.
        resetFrame(iframe, revision, navErr, true);
      });
      bootState.cancel = (reason: Error) => {
        if (initSettled) return;
        initSettled = true;
        clearTimeout(timer);
        clearInitCancel();
        window.removeEventListener("message", receive);
        iframe.removeEventListener("load", onFrameLoad);
        reject(reason);
      };
      cancelInit = bootState.cancel;
      iframe.addEventListener("load", onFrameLoad);
      window.addEventListener("message", receive);
      removeListener = () => {
        window.removeEventListener("message", receive);
        iframe.removeEventListener("load", onFrameLoad);
      };
      iframe.src = url;
      document.body.append(iframe);
    });
  })();
  ready = bootPromise;
  try { await bootPromise; }
  catch (error) {
    if (cancelInit === bootState.cancel) cancelInit = null;
    if (bootState.iframe && frame === bootState.iframe) {
      removeListener();
      if (heard === bootState.iframe) heard = null;
      bootState.iframe.remove();
      frame = null;
      frameToken = null;
    } else if (bootState.iframe) {
      bootState.iframe.remove();
    }
    if (ready === bootPromise) {
      suspendedSince = null;
      ready = null;
    }
    throw error;
  }
}

function resetFrame(ownedFrame: HTMLIFrameElement | null, operation: number, reason: Error, immediate = false): void {
  if (!ownedFrame || frame !== ownedFrame || revision !== operation) return;
  const abortInit = cancelInit;
  cancelInit = null;
  abortInit?.(reason);
  suspendedSince = null;
  if (heard === ownedFrame) heard = null;
  ownedFrame.style.cssText = FRAME_HIDDEN;
  ownedFrame.setAttribute("aria-hidden", "true");
  for (const call of pending.values()) {
    clearTimeout(call.timer);
    call.reject(reason);
  }
  pending.clear();
  removeListener();
  const ownedOrigin = origin;
  const ownedToken = frameToken;
  frameToken = null;
  if (immediate) {
    ownedFrame.remove();
  } else {
    const id = ++nextID;
    let removed = false;
    const finish = () => {
      if (removed) return;
      removed = true;
      clearTimeout(timer);
      window.removeEventListener("message", receive);
      ownedFrame.remove();
    };
    const receive = (event: MessageEvent) => {
      if (
        event.source === ownedFrame.contentWindow &&
        event.origin === ownedOrigin &&
        event.data?.channel === "omnisynth-strudel" &&
        ownedToken !== null &&
        event.data.token === ownedToken &&
        event.data.type === "disposed" &&
        event.data.id === id
      ) {
        finish();
      }
    };
    const timer = setTimeout(finish, 1000);
    window.addEventListener("message", receive);
    try { ownedFrame.contentWindow?.postMessage({ channel: "omnisynth-strudel", action: "dispose", operation: Number.MAX_SAFE_INTEGER, id }, ownedOrigin === "null" ? "*" : ownedOrigin); }
    catch { finish(); }
  }
  frame = null;
  ready = null;
  setStatus((state) => ({ ...state, playing: false, rms: 0, bands: [0, 0, 0, 0] }));
}

async function request(
  action: "evaluate" | "stop" | "tempo" | "mix",
  source?: string,
  operation = revision,
  cps?: number | null,
  allowBudgetReset?: boolean,
  mix?: number[],
): Promise<unknown> {
  await initialize();
  if (operation !== revision) throw new Error("Superseded by a newer transport command.");
  const id = ++nextID;
  const ownedFrame = frame!;
  return new Promise((resolve, reject) => {
    const limit = action === "stop" ? 2000 : 15000;
    const expire = () => {
      pending.delete(id);
      const error = new Error("Strudel command timed out.");
      // Destroy the current frame's pending queue as well as its audio context.
      // A timed-out older request must not reset a newer operation's frame.
      resetFrame(ownedFrame, operation, error);
      reject(error);
    };
    pending.set(id, { operation, resolve, reject, expire, limit, timer: setTimeout(expire, limit) });
    ownedFrame.contentWindow!.postMessage(
      { channel: "omnisynth-strudel", id, operation, action, code: source, cps, allowBudgetReset, mix },
      origin === "null" ? "*" : origin,
    );
  });
}

function writeOverride(value: TempoOverride | undefined): void {
  setOverride(value);
  storageSet("omnisynth.strudel.tempo", value ? JSON.stringify({ code: code(), tempo: value }) : "");
}

function writeCode(value: string): void {
  if (value.length > 32000) throw new Error("Strudel code exceeds 32,000 characters.");
  if (value === code()) return;
  setCodeSignal(value);
  storageSet("omnisynth.strudel.code", value);
  writeOverride(undefined);
}

function writeSelection(value: "tone" | "strudel"): void {
  setSelected(value);
  storageSet("omnisynth.music-engine", value);
}

type StrudelHistorySnapshot = StrudelProject & { noAutoResume?: boolean };

function captureProject(): StrudelProject {
  return { code: code(), selected: selected() === "strudel", tempo: override() };
}

function captureHistorySnapshot(): StrudelHistorySnapshot {
  return untrustedDraft() ? { ...captureProject(), noAutoResume: true } : captureProject();
}

export function setStrudelCode(value: string, group?: object): void {
  projectHistory.check();
  const before = captureHistorySnapshot();
  writeCode(value);
  recordProject(before, group);
}

function recordProject(before: StrudelHistorySnapshot, group?: object, replay = false): void {
  const previous = JSON.stringify(before);
  const next = JSON.stringify(captureHistorySnapshot());
  projectHistory.record(previous, next, (snapshot) => restoreProject(JSON.parse(snapshot), replay), group);
}

async function restoreProject(value: StrudelHistorySnapshot, replay = false): Promise<void> {
  const wasPlaying = engine.isPlaying || status().playing;
  const session = replay && !value.noAutoResume && !untrustedDraft() && value.selected && status().playing && !evaluating() && readStudio(value.code);
  if (session && runningScore === dryScore(session) && JSON.stringify(value.tempo) === JSON.stringify(override())) {
    writeCode(value.code);
    writeOverride(readTempo(value.tempo));
    await request("mix", undefined, revision, undefined, undefined, gains(session));
    return;
  }
  const changedEngine = value.selected !== (selected() === "strudel");
  const blockAutoResume = value.noAutoResume === true;
  writeCode(value.code);
  writeOverride(readTempo(value.tempo));
  setUntrustedDraft(blockAutoResume);
  if (changedEngine || (replay && (blockAutoResume || evaluating()))) {
    engine.stop();
    await stopStrudel();
    writeSelection(value.selected ? "strudel" : "tone");
  }
  if (replay && wasPlaying && !blockAutoResume) {
    // A draft can be invalid. Restoring its text still succeeds and the panel reports the evaluation error.
    await resumeAfterHistory().catch(() => {});
  }
}

function getTempo(): number {
  const source = sourceTempo();
  const relevant = source && (status().playing || source.code === code());
  if (status().playing && relevant) return status().cps * source.beats * 60;
  return override()?.bpm ?? (relevant ? source.bpm : codeBpm() ?? 120);
}

async function applyTempo(value: TempoOverride | undefined): Promise<void> {
  if (status().playing) {
    const cps = value ? value.bpm / (60 * value.beats) : null;
    await request("tempo", undefined, revision, cps);
  }
  writeOverride(value);
}

export async function setStrudelTempo(bpm: number): Promise<void> {
  if (isStudioSessionPaused()) throw new Error("Studio session is paused.");
  if (!Number.isFinite(bpm) || bpm < 40 || bpm > 300) throw new Error("BPM must be between 40 and 300.");
  if (evaluating()) throw new Error("Wait for Strudel to finish evaluating before adjusting tempo.");
  await projectHistory.exclusive(async (recordEdit) => {
    if (selected() !== "strudel" || Math.abs(bpm - getTempo()) < 0.00001) return;
    const before = override();
    const source = sourceTempo();
    const draftBeats = readStudio(code())?.style === "gallop" ? 3.5 : DEFAULT_BEATS_PER_CYCLE;
    const after = { bpm, beats: source && (status().playing || source.code === code()) ? source.beats : draftBeats };
    await applyTempo(after);
    recordEdit(before, after, applyTempo);
  });
}

export async function stopStrudel(): Promise<void> {
  const ticket = ++revision;
  setEvaluating(false);
  suspendedSince = null;
  showTap(false);
  const ownedFrame = frame;
  if (frame) {
    try { await request("stop", undefined, ticket); }
    catch {
      resetFrame(ownedFrame, ticket, new Error("Strudel frame was reset."));
    }
  }
  if (revision === ticket) setStatus((state) => ({ ...state, playing: false, rms: 0, bands: [0, 0, 0, 0] }));
}
export async function evaluateStrudel(value = code()): Promise<string> {
  if (isStudioSessionPaused()) throw new Error("Studio session is paused.");
  projectHistory.check();
  const before = captureHistorySnapshot();
  writeCode(value);
  writeSelection("strudel");
  setUntrustedDraft(false);
  recordProject(before, undefined, true);
  return runCode();
}

// Live playback uses unity stems. The exported score always includes the mix
// so the file remains playable without the studio, including in the offline CLI.
function dryScore(s: Sketch) {
  return studioCode({ ...s, levels: s.levels.map(() => 100), mute: [], solo: [] });
}
let runningScore = "";

export async function shapeStudio(change: Record<string, unknown>) {
  if (isStudioSessionPaused()) throw new Error("Studio session is paused.");
  projectHistory.check();
  const current = readStudio(code());
  if (!current || selected() !== "strudel" || evaluating()) throw Error("Select a Studio sketch first.");
  const next = studioCode({ ...reshape(current, change), bpm: override()?.bpm ?? current.bpm });
  if (next !== code()) {
    if (status().playing) await evaluateStrudel(next);
    else setStrudelCode(next);
  }
  return readStudio(next);
}

export function mixStudio(change: Pick<Partial<Sketch>, "levels" | "mute" | "solo">, group?: object) {
  if (isStudioSessionPaused()) return Promise.reject(new Error("Studio session is paused."));
  projectHistory.check();
  const current = readStudio(code());
  if (!current || selected() !== "strudel" || evaluating()) throw Error("Select a Studio sketch first.");
  const next = sketch({ ...current, levels: change.levels ?? current.levels,
    mute: change.mute ?? current.mute, solo: change.solo ?? current.solo });
  if (status().playing && runningScore !== dryScore(next)) throw Error("Evaluate the edited score before mixing.");
  const before = captureHistorySnapshot();
  writeCode(studioCode(next));
  writeOverride(before.tempo);
  recordProject(before, group, true);
  return status().playing ? request("mix", undefined, revision, undefined, undefined, gains(next)) : Promise.resolve();
}

async function runCode(): Promise<string> {
  if (isStudioSessionPaused()) throw new Error("Studio session is paused.");
  const value = code();
  const session = readStudio(value);
  const source = session ? dryScore(session) : value;
  const mix = session ? gains(session) : undefined;
  const tempo = override();
  const ticket = ++revision;
  engine.stop();
  suspendedSince = null;
  showTap(false);
  setEvaluating(true);
  try {
    await initialize();
    if (ticket !== revision) throw new Error("Strudel evaluation was cancelled.");
    let reply: { sourceCps?: number };
    try {
      reply = await request("evaluate", source, ticket, tempo ? tempo.bpm / (60 * tempo.beats) : undefined, true, mix) as { sourceCps?: number };
    } catch (firstErr) {
      const flagged = firstErr as (Error & { resetRequired?: boolean }) | null;
      // If a *previous* timed-out evaluation wedged the old iframe (`evalInFlight > 0`), or
      // retained module-global audio caches pushed the iframe near capacity (`frame reset required`),
      // `onReply` has already torn down that iframe; transparently retry once on a clean frame.
      if (
        ticket === revision &&
        flagged?.resetRequired === true &&
        (flagged.message.includes("Previous pattern evaluation timed out") ||
          flagged.message.includes("frame reset required"))
      ) {
        await initialize();
        if (ticket !== revision) throw new Error("Strudel evaluation was cancelled.");
        reply = await request("evaluate", source, ticket, tempo ? tempo.bpm / (60 * tempo.beats) : undefined, false, mix) as { sourceCps?: number };
      } else {
        throw firstErr;
      }
    }
    if (ticket !== revision) throw new Error("Strudel evaluation was cancelled.");
    runningScore = source;
    const cps = reply?.sourceCps;
    if (typeof cps === "number" && cps >= 1 / 60 && cps <= 32) {
      const beats = tempo?.beats ?? beatsPerCycle(value, cps, value === code() ? codeBpm() : undefined);
      setSourceTempo({ code: value, bpm: 60 * cps * beats, beats });
    }
    setStatus((state) => ({ ...state, error: null }));
    return JSON.stringify({ engine: "strudel", ...status(), code: code() });
  } catch (value) {
    const error = value instanceof Error ? value : new Error(String(value));
    if (ticket === revision) setStatus((state) => ({ ...state, error: error.message }));
    throw error;
  } finally {
    if (ticket === revision) {
      suspendedSince = null;
      showTap(false);
      setEvaluating(false);
    }
  }
}
export async function selectEngine(value: "tone" | "strudel"): Promise<void> {
  if (isStudioSessionPaused()) return;
  projectHistory.check();
  const before = captureHistorySnapshot();
  engine.stop();
  const ticket = revision + 1;
  await stopStrudel();
  if (revision !== ticket) return;
  projectHistory.check();
  writeSelection(value);
  recordProject({ ...captureHistorySnapshot(), selected: before.selected });
}
export async function playSelected(): Promise<void> {
  projectHistory.check();
  if (selected() === "strudel") await evaluateStrudel();
  else await playTone();
}

async function playTone(): Promise<void> {
  const ticket = revision + 1;
  await stopStrudel();
  if (revision !== ticket || selected() !== "tone") return;
  await engine.play();
  if (revision !== ticket || selected() !== "tone") engine.stop();
}
async function resumeAfterHistory(): Promise<void> {
  if (selected() === "strudel") await runCode();
  else await playTone();
}

export async function stopAll(): Promise<void> { engine.stop(); await stopStrudel(); }
/** Tone keeps its playhead. Strudel code has none, so it stops. */
export async function pauseAll(): Promise<void> { engine.pause(); await stopStrudel(); }
export async function resetStrudelDraft(): Promise<void> {
  projectHistory.check();
  await stopStrudel();
  projectHistory.check();
  const before = captureHistorySnapshot();
  writeCode(DEFAULT_STRUDEL);
  writeOverride(undefined);
  setSourceTempo(undefined);
  setUntrustedDraft(false);
  recordProject(before);
}
export const strudel = { code, selected, status, captureProject, restoreProject, resumeAfterHistory, getTempo, setTempo: setStrudelTempo, evaluating, setCode: setStrudelCode, evaluate: evaluateStrudel, stop: stopAll, pause: pauseAll, reset: resetStrudelDraft, play: playSelected, select: selectEngine, isUntrustedDraft: untrustedDraft };

function cancelStrudelBootstrap(err: Error): void {
  const abortInit = cancelInit;
  cancelInit = null;
  abortInit?.(err);
  if (!frame) {
    for (const call of pending.values()) {
      clearTimeout(call.timer);
      call.reject(err);
    }
    pending.clear();
    removeListener();
    frameToken = null;
    ready = null;
  }
}

onStudioLeave(() => {
  const err = new Error("Studio session paused.");
  runningScore = "";
  suspendedSince = null;
  showTap(false);
  setEvaluating(false);
  cancelStrudelBootstrap(err);
  if (frame) {
    resetFrame(frame, revision, err, true);
  }
  revision++;
  setStatus((state) => ({ ...state, playing: false, rms: 0, bands: [0, 0, 0, 0] }));
});

onStudioClear(() => {
  const err = new Error("Studio session cleared.");
  runningScore = "";
  suspendedSince = null;
  showTap(false);
  setEvaluating(false);
  cancelStrudelBootstrap(err);
  if (frame) {
    resetFrame(frame, revision, err, true);
  }
  revision++;
  setSelected("tone");
  setCodeSignal(DEFAULT_STRUDEL);
  setOverride(undefined);
  setSourceTempo(undefined);
  setUntrustedDraft(false);
  setStatus({ cycle: 0, meters: [], playing: false, error: null, events: 0, cps: 0.5, rms: 0, bands: [0, 0, 0, 0], audioContext: "uninitialized" });
});
