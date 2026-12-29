import type * as Tone from "tone";
import { MAX_TAKE_SECONDS } from "../../shared/audio-track";
import { loadWorklet } from "./worklets";

/** Raw microphone capture on the music's own audio clock, so a take can be placed to the sample. */

const WORKLET = `registerProcessor("omnisynth-capture", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.stopped = false;
    this.port.onmessage = () => { this.stopped = true; };
  }
  process(inputs) {
    if (this.stopped) return false;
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
  /** What was captured since the last call, compact enough to store every second. Leaves the recording alone. */
  drain(): Drained;
  monitor(on: boolean): void;
  close(): void;
}

export interface CapturedBlock { frame: number; channels: Array<Float32Array | Int16Array> }
export interface Drained { sampleRate: number; inputLatency: number; blocks: CapturedBlock[] }

const toSample = (channel: Float32Array | Int16Array, i: number) =>
  channel instanceof Int16Array ? channel[i] : Math.round(Math.max(-1, Math.min(1, channel[i])) * 32767);

const isSampleBuffer = (channel: unknown): channel is Float32Array | Int16Array =>
  (channel instanceof Float32Array || channel instanceof Int16Array) && channel.length > 0;

function validBlocks(blocks: unknown): CapturedBlock[] {
  if (!Array.isArray(blocks)) return [];
  const out: CapturedBlock[] = [];
  for (const item of blocks) {
    if (!item || typeof item !== "object") continue;
    const { frame, channels } = item as Partial<CapturedBlock>;
    if (typeof frame !== "number" || !Number.isFinite(frame) || !Array.isArray(channels) || !isSampleBuffer(channels[0])) continue;
    const cleanChannels = isSampleBuffer(channels[1]) ? [channels[0], channels[1]] : [channels[0]];
    out.push({ frame, channels: cleanChannels });
  }
  return out;
}

export function firstValidFrame(blocks: unknown): number | null {
  const valid = validBlocks(blocks);
  return valid.length ? valid[0].frame : null;
}

export const MAX_ASSEMBLED_SAMPLES = MAX_TAKE_SECONDS * 192_000;

/**
 * Join captured blocks into one take. The browser skips blocks when a device
 * hiccups, so each is placed by its own timestamp and gaps stay silent;
 * joining them end to end would pull the rest of the performance early.
 */
export function assemble(blocks: CapturedBlock[], maxSamples = MAX_ASSEMBLED_SAMPLES): Int16Array {
  const valid = validBlocks(blocks);
  if (!valid.length) return new Int16Array(0);
  const limit = Number.isFinite(maxSamples) && maxSamples > 0 ? Math.min(MAX_ASSEMBLED_SAMPLES, Math.floor(maxSamples)) : MAX_ASSEMBLED_SAMPLES;
  const first = valid[0].frame;
  // Wireless receivers often put each transmitter on its own side; keep the side being used.
  const energy = [0, 0];
  for (const { channels } of valid) channels.slice(0, 2).forEach((channel, side) => { for (const value of channel) energy[side] += value * value; });
  const side = energy[1] > energy[0] * 1.5 ? 1 : 0;
  let total = 0;
  for (const { frame, channels } of valid) {
    const start = Math.floor(frame - first);
    if (start < 0 || start >= limit) continue;
    total = Math.max(total, Math.min(limit, start + channels[0].length));
  }
  const samples = new Int16Array(total);
  for (const { frame, channels } of valid) {
    const start = Math.floor(frame - first);
    if (start < 0 || start >= total) continue;
    const channel = channels[side] ?? channels[0];
    const end = Math.min(total - start, channel.length);
    for (let i = 0; i < end; i++) samples[start + i] = toSample(channel, i);
  }
  return samples;
}

/** Join neighbouring blocks into 16-bit runs. Gaps stay between runs, so `assemble` gives the same take from either. */
export function pack(blocks: CapturedBlock[]): CapturedBlock[] {
  const runs: CapturedBlock[][] = [];
  let next = NaN, sides = 0;
  for (const block of blocks) {
    if (!block.channels[0]?.length) continue;
    const count = Math.min(2, block.channels.length);
    if (block.frame !== next || count !== sides) runs.push([]);
    runs.at(-1)!.push(block);
    next = block.frame + block.channels[0].length;
    sides = count;
  }
  return runs.map((run) => ({
    frame: run[0].frame,
    channels: run[0].channels.slice(0, 2).map((_, side) => {
      const samples = new Int16Array(run.reduce((total, block) => total + block.channels[0].length, 0));
      let at = 0;
      for (const { channels } of run) {
        const channel = channels[side];
        for (let i = 0; i < channel.length; i++) samples[at + i] = toSample(channel, i);
        at += channel.length;
      }
      return samples;
    }),
  }));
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
    await loadWorklet(context, WORKLET);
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
    let drained = 0;
    const inputLatency = () => (track.getSettings() as { latency?: number }).latency ?? 0;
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
      record() { blocks = []; drained = 0; truncated = false; recording = true; },
      finish() {
        recording = false;
        if (!blocks.length) return null;
        const start = blocks[0].frame / context.sampleRate;
        const samples = assemble(blocks, MAX_TAKE_SECONDS * context.sampleRate);
        blocks = [];
        return { start, sampleRate: context.sampleRate, samples, inputLatency: inputLatency(), truncated };
      },
      drain() {
        const fresh = pack(blocks.slice(drained));
        // Compact drained 128-sample Float32 chunks into packed 16-bit runs so long recordings do not retain hundreds of thousands of raw chunks in RAM.
        blocks.splice(drained, blocks.length - drained, ...fresh);
        drained = blocks.length;
        return { sampleRate: context.sampleRate, inputLatency: inputLatency(), blocks: fresh };
      },
      monitor(on) { through.gain.setTargetAtTime(on ? 1 : 0, context.currentTime, 0.01); },
      close() {
        track.removeEventListener("ended", onLost);
        node.port.onmessage = null;
        try { node.port.postMessage("stop"); } catch { /* port already closed */ }
        try { node.port.close(); } catch { /* ignore */ }
        recording = false;
        blocks = [];
        source.disconnect();
        node.disconnect();
        through.disconnect();
        stopStream();
      },
    };
  } catch (error) {
    stopStream();
    throw error;
  }
}
