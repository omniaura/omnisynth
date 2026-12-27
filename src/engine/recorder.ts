import type * as Tone from "tone";
import { MAX_TAKE_SECONDS } from "../../shared/audio-track";

/** Raw microphone capture on the music's own audio clock, so a take can be placed to the sample. */

const WORKLET = `registerProcessor("omnisynth-capture", class extends AudioWorkletProcessor {
  process(inputs) {
    const channels = inputs[0];
    if (channels.length) this.port.postMessage({ frame: currentFrame, channels: channels.map((c) => c.slice()) });
    return true;
  }
});`;

export interface InputDevice { id: string; label: string }

export interface Capture {
  /** Audio-clock time of the first captured sample. */
  start: number;
  sampleRate: number;
  samples: Int16Array;
  inputLatency: number;
  /** The take hit the length limit. */
  truncated: boolean;
}

export interface Input {
  label: string;
  /** Current level, 0..1. */
  level(): number;
  record(): void;
  finish(): Capture | null;
  monitor(on: boolean): void;
  close(): void;
}

const loaded = new WeakSet<object>();

export interface CapturedBlock { frame: number; channels: Float32Array[] }

/**
 * Join captured blocks into one take. The browser skips blocks when a device
 * hiccups, so each is placed by its own timestamp and gaps stay silent;
 * joining them end to end would pull the rest of the performance early.
 */
export function assemble(blocks: CapturedBlock[]): Int16Array {
  if (!blocks.length) return new Int16Array(0);
  const first = blocks[0].frame;
  // Wireless receivers often put each transmitter on its own side; keep the side being used.
  const energy = [0, 0];
  for (const { channels } of blocks) channels.slice(0, 2).forEach((channel, side) => { for (const value of channel) energy[side] += value * value; });
  const side = energy[1] > energy[0] * 1.5 ? 1 : 0;
  const samples = new Int16Array(blocks.reduce((end, { frame, channels }) => Math.max(end, frame - first + channels[0].length), 0));
  for (const { frame, channels } of blocks) {
    let at = frame - first;
    for (const value of channels[side] ?? channels[0]) samples[at++] = Math.round(Math.max(-1, Math.min(1, value)) * 32767);
  }
  return samples;
}

/** Names appear only after the person has allowed the microphone once. */
export async function listInputs(): Promise<InputDevice[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((device) => device.kind === "audioinput" && device.deviceId !== "default" && device.deviceId !== "communications")
    .map((device, i) => ({ id: device.deviceId, label: device.label || `Microphone ${i + 1}` }));
}

export async function openInput(context: Tone.BaseContext, deviceId: string | undefined, onLost: () => void): Promise<Input> {
  const stream = await navigator.mediaDevices.getUserMedia({
    // Processing meant for calls would gate, pump and delay a performance.
    audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), channelCount: { ideal: 2 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const [track] = stream.getAudioTracks();
  const stopStream = () => stream.getTracks().forEach((item) => item.stop());
  try {
    if (!loaded.has(context)) {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
      try { await context.addAudioWorkletModule(url); loaded.add(context); } finally { URL.revokeObjectURL(url); }
    }
    const source = context.createMediaStreamSource(stream);
    const node = context.createAudioWorkletNode("omnisynth-capture", { numberOfOutputs: 0, channelCountMode: "max" });
    const through = context.createGain();
    through.gain.value = 0;
    source.connect(node);
    source.connect(through);
    through.connect(context.rawContext.destination as unknown as AudioNode);
    let level = 0;
    let recording = false;
    let blocks: CapturedBlock[] = [];
    let truncated = false;
    node.port.onmessage = ({ data }: MessageEvent<CapturedBlock>) => {
      let top = 0;
      for (const channel of data.channels) for (const value of channel) top = Math.max(top, Math.abs(value));
      level = Math.max(top, level * 0.92);
      if (!recording) return;
      if (blocks.length && data.frame - blocks[0].frame > MAX_TAKE_SECONDS * context.sampleRate) { truncated = true; return; }
      blocks.push(data);
    };
    track.addEventListener("ended", onLost);
    return {
      label: track.label || "Microphone",
      level: () => level,
      record() { blocks = []; truncated = false; recording = true; },
      finish() {
        recording = false;
        if (!blocks.length) return null;
        const start = blocks[0].frame / context.sampleRate;
        const samples = assemble(blocks);
        blocks = [];
        return { start, sampleRate: context.sampleRate, samples, inputLatency: (track.getSettings() as { latency?: number }).latency ?? 0, truncated };
      },
      monitor(on) { through.gain.setTargetAtTime(on ? 1 : 0, context.currentTime, 0.01); },
      close() {
        track.removeEventListener("ended", onLost);
        node.port.onmessage = null;
        recording = false;
        blocks = [];
        source.disconnect();
        through.disconnect();
        stopStream();
      },
    };
  } catch (error) {
    stopStream();
    throw error;
  }
}
