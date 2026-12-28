import * as Tone from "tone";
import { loadWorklet } from "./worklets";

/** How far ahead the limiter looks. Matches the delay of the browser compressor it replaces, so timing is unchanged. */
export const LOOKAHEAD_SECONDS = 0.006;
const RELEASE_SECONDS = 0.12;

/**
 * Gain for a brickwall limiter. It lowers the level smoothly before a peak arrives,
 * so the output never passes the ceiling and never has to be chopped off.
 *
 * Self-contained on purpose: its source also runs inside the audio worklet.
 */
export function createPeakLimiter(sampleRate: number, lookaheadSeconds: number, releaseSeconds: number) {
  const size = Math.max(1, Math.round(sampleRate * lookaheadSeconds));
  const recover = 1 - Math.exp(-1 / (sampleRate * releaseSeconds));
  const delays: Float32Array[] = [];
  // Smallest gain needed by any sample in the window, kept as a monotonic queue.
  const queueGain = new Float64Array(size + 1);
  const queueAt = new Float64Array(size + 1);
  let head = 0;
  let count = 0;
  const box = new Float64Array(size).fill(1);
  let sum = size;
  let envelope = 1;
  let at = 0;
  return {
    process(input: Float32Array[], output: Float32Array[], ceiling: number): void {
      const frames = output[0]?.length ?? 0;
      while (delays.length < output.length) delays.push(new Float32Array(size));
      for (let i = 0; i < frames; i++) {
        let peak = 0;
        for (let c = 0; c < input.length; c++) {
          const level = Math.abs(input[c][i]);
          if (level > peak && level < Infinity) peak = level;
        }
        const needed = peak > ceiling ? ceiling / peak : 1;
        while (count > 0 && queueGain[(head + count - 1) % (size + 1)] >= needed) count--;
        const tail = (head + count) % (size + 1);
        queueGain[tail] = needed;
        queueAt[tail] = at;
        count++;
        if (queueAt[head] <= at - size) { head = (head + 1) % (size + 1); count--; }
        envelope = Math.min(queueGain[head], envelope + (1 - envelope) * recover);
        const slot = at % size;
        sum += envelope - box[slot];
        box[slot] = envelope;
        // Start the running sum afresh each lap so rounding cannot build up.
        if (slot === size - 1) { sum = 0; for (let k = 0; k < size; k++) sum += box[k]; }
        const gain = sum / size;
        // The delay is one sample short of the window, so its newest gain already covers the sample leaving it.
        const read = (at + 1) % size;
        for (let c = 0; c < output.length; c++) {
          const value = input.length ? input[Math.min(c, input.length - 1)][i] : 0;
          delays[c][slot] = Number.isFinite(value) ? value : 0;
          output[c][i] = Math.max(-ceiling, Math.min(ceiling, delays[c][read] * gain));
        }
        at++;
      }
    },
  };
}

const NAME = "omnisynth-peak-limiter";
const WORKLET = `const createPeakLimiter = ${createPeakLimiter.toString()};
registerProcessor("${NAME}", class extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.ceiling = processorOptions.ceiling;
    this.limiter = createPeakLimiter(sampleRate, processorOptions.lookahead, processorOptions.release);
  }
  process(inputs, outputs) {
    this.limiter.process(inputs[0], outputs[0], this.ceiling);
    return true;
  }
});`;

export function loadPeakLimiter(context: Tone.BaseContext): Promise<void> {
  return loadWorklet(context, WORKLET);
}

/** Call loadPeakLimiter first. `ceiling` is in dB. */
export function createPeakLimiterNode(context: Tone.BaseContext, ceiling: number): AudioWorkletNode {
  return context.createAudioWorkletNode(NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    processorOptions: { ceiling: 10 ** (ceiling / 20), lookahead: LOOKAHEAD_SECONDS, release: RELEASE_SECONDS },
  });
}
