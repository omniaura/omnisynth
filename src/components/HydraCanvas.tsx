import { Show, onMount, onCleanup, createEffect, createSignal } from "solid-js";
import { engine } from "../engine/engine";
import { store } from "../stores/app";
import { createUnexpectedLoadHandler, strudel } from "../engine/strudel";
import { bridge } from "../agent/client";
import { errorMessage } from "../../shared/errors";

/**
 * Full-window Hydra visuals behind the DAW. Sketches are user- or
 * agent-written code, so they never run in this privileged renderer: they run
 * in an isolated frame (hydra/, served by the bridge asset server) sandboxed
 * to `allow-scripts` only, with an opaque origin and no preload, so a sketch
 * cannot reach window.omnisynth (files, secrets, bridge, Ditto). This
 * component only posts the code and the engine's 4 audio bands (0..1) to that
 * frame and shows the errors it reports.
 */

const CHANNEL = "omnisynth-hydra";
const MIN_FRAME_TOKEN_LEN = 16;
const HYDRA_EVAL_TIMEOUT_MS = 8_000;

export function createHydraMessageReceiver(opts: {
  getFrame: () => { contentWindow: MessageEventSource | null } | undefined;
  getLatestId: () => number;
  onReady: () => void;
  onError: (msg: string | null) => void;
  onResetRequired?: (failed: boolean) => void;
}): (event: MessageEvent) => void {
  let frameToken: string | null = null;
  return (event: MessageEvent) => {
    const frameRef = opts.getFrame();
    // Only this component's own frame; its sandboxed allow-scripts-only origin is opaque ("null").
    if (!frameRef || event.source !== frameRef.contentWindow || event.origin !== "null" || event.data?.channel !== CHANNEL) {
      return;
    }
    const data = event.data as {
      type?: unknown;
      token?: unknown;
      id?: unknown;
      ok?: unknown;
      error?: unknown;
      resetRequired?: unknown;
    };
    if (data.type === "ready") {
      // One-time handshake: ignore duplicate `ready` messages so untrusted sketches cannot trigger re-evaluation storms.
      if (frameToken !== null) return;
      if (typeof data.token !== "string" || data.token.length < MIN_FRAME_TOKEN_LEN) return;
      frameToken = data.token;
      opts.onReady();
      return;
    }
    // Authenticate control messages against the per-frame capability token established before any sketch ran.
    if (frameToken === null || typeof data.token !== "string" || data.token !== frameToken) return;
    // Only the newest evaluation's result is shown.
    if (data.type === "result" && data.id === opts.getLatestId()) {
      opts.onError(data.ok === true ? null : typeof data.error === "string" ? data.error.slice(0, 2000) : "Hydra evaluation failed");
      if (data.resetRequired === true) {
        opts.onResetRequired?.(data.ok !== true);
      }
    }
  };
}

export default function HydraCanvas(props: { onError: (msg: string | null) => void }) {
  const [frameMount, setFrameMount] = createSignal<{ gen: number; url: string } | null>(null);
  let frameRef: HTMLIFrameElement | undefined;
  let detachFrameListeners = () => {};
  let raf = 0;
  let ready = false;
  // Record the sketch code that triggered an unexpected navigation so the replacement frame
  // does not re-run it in an infinite remount loop, while immediately evaluating any newer sketch.
  let blockedVisuals: string | null = null;
  let activeVisualsOnFrame: string | null = null;
  let pendingVisuals: string | null = null;
  let nextID = 0;
  let latestID = 0;
  let evalTimer: ReturnType<typeof setTimeout> | undefined;
  const clearEvalTimer = () => {
    if (evalTimer !== undefined) {
      clearTimeout(evalTimer);
      evalTimer = undefined;
    }
  };
  const fft = [0, 0, 0, 0];
  let level = 0;
  let lastSent = 0;
  const bins = new Uint8Array(256);

  const send = (message: Record<string, unknown>) => {
    // Opaque-origin frame: target "*" but only ever this frame's own window.
    frameRef?.contentWindow?.postMessage({ channel: CHANNEL, ...message }, "*");
  };

  function tickAudio(now: number): void {
    if (strudel.selected() === "strudel") {
      const bands = strudel.status().bands;
      bands.forEach((band, i) => { fft[i] = fft[i] * 0.6 + band * 0.4; });
      level = strudel.status().rms;
    } else {
      const node = engine.analyserNode;
      if (node) {
        node.getByteFrequencyData(bins);
        // Split the spectrum into 4 log-ish bands: bass, low-mid, high-mid, treble.
        const ranges: Array<[number, number]> = [[1, 6], [6, 24], [24, 80], [80, 200]];
        let total = 0;
        ranges.forEach(([lo, hi], i) => {
          let sum = 0;
          for (let k = lo; k < hi; k++) sum += bins[k];
          const v = sum / (hi - lo) / 255;
          fft[i] = fft[i] * 0.6 + v * 0.4;
          total += v;
        });
        level = total / 4;
      }
    }
    engine.setAudioBands(fft);
    // ~30 messages a second is plenty for visuals.
    if (ready && now - lastSent >= 33) {
      lastSent = now;
      send({ type: "audio", fft: [...fft], level });
    }
    raf = requestAnimationFrame(tickAudio);
  }

  function evaluate(code: string): void {
    if (!ready) return;
    clearEvalTimer();
    const id = ++nextID;
    latestID = id;
    pendingVisuals = code;
    const targetFrame = frameRef;
    evalTimer = setTimeout(() => {
      if (latestID !== id || frameRef !== targetFrame) return;
      ready = false;
      // Only blocklist `code` when it timed out on a clean iframe (or after already running on it).
      // If a different prior sketch was active, that prior sketch may have frozen the iframe
      // asynchronously (e.g. inside `update`), so retry `code` once on a fresh iframe first.
      if (activeVisualsOnFrame === null || activeVisualsOnFrame === code) {
        blockedVisuals = code;
        props.onError("Visuals sketch timed out; resetting visuals frame.");
      }
      setFrameMount((prev) => (prev ? { gen: prev.gen + 1, url: prev.url } : prev));
    }, HYDRA_EVAL_TIMEOUT_MS);
    send({ type: "code", id, code });
  }

  function attachFrame(el: HTMLIFrameElement): void {
    detachFrameListeners();
    frameRef = el;
    ready = false;
    activeVisualsOnFrame = null;
    pendingVisuals = null;
    const receive = createHydraMessageReceiver({
      getFrame: () => (frameRef === el ? el : undefined),
      getLatestId: () => latestID,
      onReady: () => {
        if (frameRef !== el) return;
        ready = true;
        const visuals = store.visuals();
        if (visuals !== blockedVisuals) {
          blockedVisuals = null;
          evaluate(visuals);
        }
      },
      onError: (msg) => {
        clearEvalTimer();
        activeVisualsOnFrame = pendingVisuals;
        props.onError(msg);
      },
      onResetRequired: (failed) => {
        if (frameRef !== el) return;
        clearEvalTimer();
        ready = false;
        if (failed) blockedVisuals = pendingVisuals;
        setFrameMount((prev) => (prev ? { gen: prev.gen + 1, url: prev.url } : prev));
      },
    });
    const onUnexpectedLoad = createUnexpectedLoadHandler(() => {
      if (frameRef !== el) return;
      clearEvalTimer();
      ready = false;
      blockedVisuals = store.visuals();
      props.onError("Visuals frame navigated unexpectedly; resetting.");
      setFrameMount((prev) => (prev ? { gen: prev.gen + 1, url: prev.url } : prev));
    });
    window.addEventListener("message", receive);
    el.addEventListener("load", onUnexpectedLoad);
    detachFrameListeners = () => {
      clearEvalTimer();
      window.removeEventListener("message", receive);
      el.removeEventListener("load", onUnexpectedLoad);
    };
  }

  onMount(() => {
    raf = requestAnimationFrame(tickAudio);
    onCleanup(() => {
      detachFrameListeners();
      cancelAnimationFrame(raf);
    });
    void (async () => {
      if (import.meta.env.MODE === "web") {
        setFrameMount({ gen: 1, url: "/workstation/hydra/index.html" });
        return;
      }
      const info = await bridge()?.bridge.info();
      if (!info?.port) throw new Error("Visuals need the OmniSynth desktop bridge.");
      setFrameMount({ gen: 1, url: `http://127.0.0.1:${info.port}/hydra/index.html` });
    })().catch((error) => props.onError(errorMessage(error)));
  });

  createEffect(() => {
    const visuals = store.visuals();
    if (visuals !== blockedVisuals) {
      blockedVisuals = null;
      evaluate(visuals);
    }
  });

  return (
    <Show when={frameMount()} keyed>
      {(mount) => (
        <iframe
          ref={attachFrame}
          src={mount.url}
          class="hydra-canvas"
          title="Visuals"
          // allow-scripts only: an opaque origin with no access to the app, its storage or its preload.
          sandbox="allow-scripts"
          aria-hidden="true"
          tabindex="-1"
        />
      )}
    </Show>
  );
}
