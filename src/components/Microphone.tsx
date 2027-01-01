import { createSignal, onCleanup, Show } from "solid-js";
import { voiceFile } from "../lib/microphone";
import { onStudioLeave } from "../lib/site";
import { store } from "../stores/app";

export default function Microphone(props: { label?: string; active: (value: boolean) => void; attach: (file: File) => Promise<void> }) {
  const [phase, setPhase] = createSignal<"idle" | "request" | "record" | "encode">("idle");
  const [seconds, setSeconds] = createSignal(0);
  let cancel: (() => void) | undefined;
  let finish: (() => void) | undefined;
  onCleanup(() => cancel?.());
  onCleanup(onStudioLeave(() => cancel?.()));

  async function start() {
    if (phase() !== "idle") return;
    let discarded = false;
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    const release = () => {
      clearInterval(timer);
      stream?.getTracks().forEach(track => track.stop());
    };
    const reset = () => {
      discarded = true;
      release();
      cancel = finish = undefined;
      props.active(false);
      setPhase("idle");
    };
    const fail = (error: unknown) => {
      if (discarded) return;
      reset();
      store.showToast(`Could not record. Check microphone access and try again. ${String(error)}`);
    };
    cancel = reset;
    props.active(true);
    setPhase("request");
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      if (discarded) return release();
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = e => chunks.push(e.data);
      recorder.onerror = () => fail("Recording interrupted");
      recorder.onstop = async () => {
        release();
        if (discarded) return;
        setPhase("encode");
        try {
          const file = await voiceFile(new Blob(chunks, { type: recorder.mimeType }));
          if (!discarded) await props.attach(file);
          if (!discarded) reset();
        } catch (error) { fail(error); }
      };
      finish = () => {
        if (recorder.state !== "inactive") recorder.stop();
        release();
      };
      const startedAt = Date.now();
      recorder.start();
      setPhase("record");
      setSeconds(0);
      timer = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - startedAt) / 1000);
        setSeconds(Math.min(60, elapsed));
        if (elapsed >= 60) finish?.();
      }, 250);
    } catch (error) { fail(error); }
  }

  return <Show when={phase() !== "idle"} fallback={
    <button class="attach-btn" data-testid="record" title="Hum or tap for up to 60 seconds. Review before sending." onClick={() => void start()}>{props.label ?? "Record"}</button>
  }>
    <Show when={phase() === "record"} fallback={<span role="status">{phase() === "request" ? "Waiting for mic…" : "Preparing audio…"}</span>}>
      <button class="btn-danger" data-testid="record-stop" onClick={() => finish?.()}>Stop · {seconds()}s</button>
    </Show>
    <button class="btn-ghost small" onClick={() => cancel?.()}>Discard</button>
  </Show>;
}
