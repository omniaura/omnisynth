import { createSignal } from "solid-js";
import { bridge } from "../agent/client";
import { engine } from "./engine";

export const DEFAULT_STRUDEL = `setcpm(120/4)
stack(
  s("sbd*4").gain(0.55),
  s("white*8").hpf(6500).decay(0.03).sustain(0).gain(0.12),
  note("<c2 eb2 f2 bb1>").s("sawtooth").lpf(700).decay(0.2).sustain(0).gain(0.2),
  note("c4 [eb4 g4] bb4 g4").s("sine").slow(2).room(0.3).gain(0.2)
)`;
function storageGet(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    /* ignore storage unavailable / quota errors */
  }
}

const [code, setCodeSignal] = createSignal(storageGet("omnisynth.strudel.code") ?? DEFAULT_STRUDEL);
const [selected, setSelected] = createSignal<"tone" | "strudel">(storageGet("omnisynth.music-engine") === "strudel" ? "strudel" : "tone");
const [status, setStatus] = createSignal({ playing: false, error: null as string | null, events: 0, rms: 0, bands: [0, 0, 0, 0], audioContext: "uninitialized" });
let frame: HTMLIFrameElement | null = null;
let ready: Promise<void> | null = null;
let origin = "";
let frameToken: string | null = null;
let nextID = 0;
let revision = 0;
let removeListener = () => {};
const pending = new Map<number, { operation: number; resolve: (state: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();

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
    if (data.type === "reply") {
      opts.onReply(data);
    }
  };
}

function update(value: Record<string, unknown>): void {
  setStatus((previous) => ({
    ...previous,
    playing: typeof value.playing === "boolean" ? value.playing : previous.playing,
    error: value.error === null ? null : typeof value.error === "string" ? value.error.slice(0, 2000) : previous.error,
    events: typeof value.events === "number" && Number.isInteger(value.events) && value.events >= 0 ? value.events : previous.events,
    audioContext: typeof value.audioContext === "string" && ALLOWED_AUDIO_CONTEXT_STATES.has(value.audioContext) ? value.audioContext : previous.audioContext,
    rms: typeof value.rms === "number" && Number.isFinite(value.rms) ? Math.max(0, Math.min(1, value.rms)) : previous.rms,
    bands: Array.isArray(value.bands) && value.bands.length === 4 && value.bands.every((v) => typeof v === "number" && Number.isFinite(v))
      ? value.bands.map((v: number) => Math.max(0, Math.min(1, v))) : previous.bands,
  }));
}

async function initialize(): Promise<void> {
  if (ready) return ready;
  ready = (async () => {
    const info = await bridge()?.bridge.info();
    if (!info?.port) throw new Error("Strudel needs the OmniSynth desktop bridge.");
    const url = `http://127.0.0.1:${info.port}/strudel/index.html`;
    origin = new URL(url).origin;
    frame = document.createElement("iframe");
    frame.title = "Isolated Strudel audio engine";
    frame.sandbox.add("allow-scripts", "allow-same-origin");
    frame.allow = "autoplay";
    frame.style.cssText = "position:fixed;width:1px;height:1px;left:-10000px;border:0";
    frame.setAttribute("aria-hidden", "true");
    const iframe = frame;
    await new Promise<void>((resolve, reject) => {
      let initSettled = false;
      const timer = setTimeout(() => {
        if (initSettled) return;
        initSettled = true;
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
          frameToken = token;
          resolve();
        },
        onInitError: (errMsg) => {
          if (initSettled) return;
          initSettled = true;
          clearTimeout(timer);
          window.removeEventListener("message", receive);
          iframe.removeEventListener("load", onFrameLoad);
          reject(new Error(`Strudel engine failed to initialize: ${errMsg}`));
        },
        onMeter: (data) => {
          if (data.operation === revision) update(data);
        },
        onReply: (data) => {
          const call = typeof data.id === "number" ? pending.get(data.id) : undefined;
          if (!call) return;
          clearTimeout(call.timer);
          pending.delete(data.id as number);
          if (data.state && typeof data.state === "object" && !Array.isArray(data.state) && call.operation === revision) update(data.state as Record<string, unknown>);
          if (data.ok === true) call.resolve(data.state);
          else call.reject(new Error(typeof data.error === "string" ? data.error.slice(0, 2000) : "Strudel evaluation failed."));
        },
      });
      const onFrameLoad = createUnexpectedLoadHandler(() => {
        if (frame !== iframe) return;
        const navErr = new Error("Strudel frame navigated unexpectedly; resetting.");
        if (!initSettled) {
          initSettled = true;
          clearTimeout(timer);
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
  try { await ready; }
  catch (error) { removeListener(); frame?.remove(); frame = null; frameToken = null; ready = null; throw error; }
}

function resetFrame(ownedFrame: HTMLIFrameElement | null, operation: number, reason: Error, immediate = false): void {
  if (!ownedFrame || frame !== ownedFrame || revision !== operation) return;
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
    try { ownedFrame.contentWindow?.postMessage({ channel: "omnisynth-strudel", action: "dispose", operation: Number.MAX_SAFE_INTEGER, id }, ownedOrigin); }
    catch { finish(); }
  }
  frame = null;
  ready = null;
  setStatus((state) => ({ ...state, playing: false, rms: 0, bands: [0, 0, 0, 0] }));
}

async function request(action: "evaluate" | "stop", source?: string, operation = revision): Promise<unknown> {
  await initialize();
  if (operation !== revision) throw new Error("Superseded by a newer transport command.");
  const id = ++nextID;
  const ownedFrame = frame!;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      const error = new Error("Strudel command timed out.");
      // Destroy the current frame's pending queue as well as its audio context.
      // A timed-out older request must not reset a newer operation's frame.
      resetFrame(ownedFrame, operation, error);
      reject(error);
    }, action === "stop" ? 2000 : 15000);
    pending.set(id, { operation, resolve, reject, timer });
    ownedFrame.contentWindow!.postMessage({ channel: "omnisynth-strudel", id, operation, action, code: source }, origin);
  });
}

export function setStrudelCode(value: string): void {
  if (value.length > 32000) throw new Error("Strudel code exceeds 32,000 characters.");
  setCodeSignal(value);
  storageSet("omnisynth.strudel.code", value);
}
export async function stopStrudel(): Promise<void> {
  const ticket = ++revision;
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
  setStrudelCode(value);
  const ticket = ++revision;
  engine.stop();
  setSelected("strudel");
  storageSet("omnisynth.music-engine", "strudel");
  try {
    await initialize();
    if (ticket !== revision) throw new Error("Strudel evaluation was cancelled.");
    await request("evaluate", value, ticket);
    if (ticket !== revision) throw new Error("Strudel evaluation was cancelled.");
    setStatus((state) => ({ ...state, error: null }));
    return JSON.stringify({ engine: "strudel", ...status(), code: code() });
  } catch (value) {
    const error = value instanceof Error ? value : new Error(String(value));
    if (ticket === revision) setStatus((state) => ({ ...state, error: error.message }));
    throw error;
  }
}
export async function selectEngine(value: "tone" | "strudel"): Promise<void> {
  engine.stop();
  const ticket = revision + 1;
  await stopStrudel();
  if (revision === ticket) { setSelected(value); storageSet("omnisynth.music-engine", value); }
}
export async function playSelected(): Promise<void> {
  if (selected() === "strudel") { await evaluateStrudel(); return; }
  const ticket = revision + 1;
  await stopStrudel();
  if (revision !== ticket || selected() !== "tone") return;
  await engine.play();
  if (revision !== ticket || selected() !== "tone") engine.stop();
}
export async function stopAll(): Promise<void> { engine.stop(); await stopStrudel(); }
export const strudel = { code, selected, status, setCode: setStrudelCode, evaluate: evaluateStrudel, stop: stopAll, play: playSelected, select: selectEngine };
