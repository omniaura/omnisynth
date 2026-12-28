import * as Tone from "tone";
import kit from "./recordings/kit.json";

/**
 * Instruments made of real recordings: a drum kit, hand percussion and an
 * upright piano. The files ship with the app, so they work offline, and are in
 * the public domain (see recordings/SOURCES.md).
 */

export type RecordedSound = keyof typeof kit;
interface Take { file: string; layer: number; note?: number }

const takes = kit as Record<RecordedSound, Take[]>;
export const isRecordedSound = (value: unknown): value is RecordedSound => typeof value === "string" && Object.hasOwn(takes, value);

const MAX_VOICES = 32;
const LAP = 0.005;
/** How long a note keeps ringing after its key is let go. */
const DAMP = 0.22;

const buffers = new Map<string, AudioBuffer>();
const loading = new Map<RecordedSound, Promise<void>>();

function files(): Record<string, () => Promise<unknown>> {
  // Vite turns this into one small chunk per file. Test runners without Vite have no sound to load.
  try { return import.meta.glob("./recordings/*.flac", { query: "?inline", import: "default" }); }
  catch { return {}; }
}
const sources = files();

async function decode(file: string): Promise<void> {
  const source = sources[`./recordings/${file}`];
  if (buffers.has(file) || !source) return;
  const text = await source() as string;
  const binary = atob(text.slice(text.indexOf(",") + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  buffers.set(file, await Tone.getContext().rawContext.decodeAudioData(bytes.buffer) as unknown as AudioBuffer);
}

export function loadRecording(sound: RecordedSound): Promise<void> {
  const started = loading.get(sound);
  if (started) return started;
  const work = Promise.all(takes[sound].map((take) => decode(take.file))).then(() => undefined);
  loading.set(sound, work);
  // A failed load can be tried again the next time the sound is used.
  work.catch(() => loading.delete(sound));
  return work;
}

/** The takes that fit a note: nearest pitch, then how hard it was played. */
export function fitting(sound: RecordedSound, velocity: number, midi?: number): Take[] {
  let options = takes[sound];
  if (midi !== undefined && options[0].note !== undefined) {
    const nearest = options.reduce((best, take) => Math.abs(take.note! - midi) < Math.abs(best - midi) ? take.note! : best, options[0].note);
    options = options.filter((take) => take.note === nearest);
  }
  const layers = Math.max(...options.map((take) => take.layer)) + 1;
  const layer = Math.min(layers - 1, Math.floor(Math.max(0, Math.min(1, velocity)) * layers));
  return options.filter((take) => take.layer === layer);
}

export class RecordingSynth extends Tone.ToneAudioNode {
  readonly name = "RecordingSynth";
  readonly input = undefined;
  readonly output = new Tone.Gain(1);
  private voices: Array<{ source: AudioBufferSourceNode; gain: GainNode }> = [];
  private turn = 0;

  constructor(private readonly sound: RecordedSound) {
    super();
    void loadRecording(sound).catch(() => undefined);
  }

  triggerAttackRelease(notes: string | string[] | number, duration: Tone.Unit.Time, time?: Tone.Unit.Time, velocity = 0.8): this {
    const at = this.toSeconds(time), length = this.toSeconds(duration);
    for (const note of Array.isArray(notes) ? notes : [notes]) this.play(note, length, at, velocity);
    return this;
  }

  private play(note: string | number, length: number, at: number, velocity: number): void {
    const pitched = takes[this.sound][0].note !== undefined;
    const midi = pitched ? Tone.Frequency(note).toMidi() : undefined;
    const options = fitting(this.sound, velocity, midi);
    // Take turns, so a repeated hit is never the same recording twice in a row.
    const take = options[this.turn++ % options.length];
    const buffer = buffers.get(take.file);
    if (!buffer) return;
    const context = Tone.getContext().rawContext as unknown as AudioContext;
    const source = context.createBufferSource(), gain = context.createGain();
    source.buffer = buffer;
    if (midi !== undefined) source.playbackRate.value = 2 ** ((midi - take.note!) / 12);
    const level = Math.max(0, Math.min(1, velocity)) ** 1.4;
    gain.gain.setValueAtTime(level, at);
    if (pitched) {
      gain.gain.setValueAtTime(level, at + Math.max(LAP, length));
      gain.gain.setTargetAtTime(0, at + Math.max(LAP, length), DAMP / 3);
    }
    source.connect(gain);
    Tone.connect(gain as unknown as AudioNode, this.output);
    const voice = { source, gain };
    this.voices.push(voice);
    source.onended = () => { gain.disconnect(); this.voices = this.voices.filter((item) => item !== voice); };
    source.start(at);
    if (pitched) source.stop(at + length + DAMP * 2);
    if (this.voices.length > MAX_VOICES) this.quiet(this.voices.shift()!, at);
  }

  private quiet(voice: { source: AudioBufferSourceNode; gain: GainNode }, at: number): void {
    try { voice.gain.gain.setTargetAtTime(0, at, LAP); voice.source.stop(at + LAP * 6); } catch { /* already finished */ }
  }

  dispose(): this {
    for (const { source, gain } of this.voices) { try { source.stop(); } catch { /* not started */ } gain.disconnect(); }
    this.voices = [];
    this.output.dispose();
    super.dispose();
    return this;
  }
}
