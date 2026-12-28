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
const MAX_LIVE_VOICES = 128;
const MAX_OFFLINE_VOICES = 24_000;
const MAX_CHORD_NOTES = 16;
const MAX_NOTE_LENGTH_SECONDS = 30;
const MIN_PLAYBACK_RATE = 0.0625;
const MAX_PLAYBACK_RATE = 16;
const LAP = 0.005;
/** How long a note keeps ringing after its key is let go. */
const DAMP = 0.22;

const buffers = new Map<string, AudioBuffer>();
const loading = new Map<string, Promise<void>>();

function bufferKey(file: string): string {
  const rate = Tone.getContext().sampleRate;
  return `${Number.isFinite(rate) && rate > 0 ? rate : 48000}:${file}`;
}

function files(): Record<string, () => Promise<unknown>> {
  // Vite turns this into one small chunk per file. Test runners without Vite have no sound to load.
  try { return import.meta.glob("./recordings/*.flac", { query: "?inline", import: "default" }); }
  catch { return {}; }
}
const sources = files();

async function decode(file: string): Promise<void> {
  const key = bufferKey(file);
  const source = sources[`./recordings/${file}`];
  if (buffers.has(key) || !source) return;
  const text = await source() as string;
  const binary = atob(text.slice(text.indexOf(",") + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  buffers.set(key, await Tone.getContext().rawContext.decodeAudioData(bytes.buffer) as unknown as AudioBuffer);
}

export function loadRecording(sound: RecordedSound): Promise<void> {
  const key = bufferKey(sound);
  const started = loading.get(key);
  if (started) return started;
  const work = Promise.all(takes[sound].map((take) => decode(take.file))).then(() => undefined);
  loading.set(key, work);
  // A failed load can be tried again the next time the sound is used.
  work.catch(() => loading.delete(key));
  return work;
}

/** The takes that fit a note: nearest pitch, then how hard it was played. */
export function fitting(sound: RecordedSound, velocity: number, midi?: number): Take[] {
  let options = takes[sound];
  if (midi !== undefined && Number.isFinite(midi) && options[0].note !== undefined) {
    const nearest = options.reduce((best, take) => Math.abs(take.note! - midi) < Math.abs(best - midi) ? take.note! : best, options[0].note);
    options = options.filter((take) => take.note === nearest);
  }
  const safeVelocity = Number.isFinite(velocity) ? Math.max(0, Math.min(1, velocity)) : 0.8;
  const layers = Math.max(...options.map((take) => take.layer)) + 1;
  const layer = Math.min(layers - 1, Math.floor(safeVelocity * layers));
  return options.filter((take) => take.layer === layer);
}

export class RecordingSynth extends Tone.ToneAudioNode {
  readonly name = "RecordingSynth";
  readonly input = undefined;
  readonly output = new Tone.Gain(1);
  private voices: Array<{ source: AudioBufferSourceNode; gain: GainNode }> = [];
  /** Tracks every live and fading voice until onended so dispose() never leaks shifted nodes. */
  private allVoices = new Set<{ source: AudioBufferSourceNode; gain: GainNode }>();
  private turn = 0;

  constructor(private readonly sound: RecordedSound) {
    super();
    void loadRecording(sound).catch(() => undefined);
  }

  triggerAttackRelease(notes: string | string[] | number, duration: Tone.Unit.Time, time?: Tone.Unit.Time, velocity = 0.8): this {
    const rawAt = this.toSeconds(time), rawLength = this.toSeconds(duration);
    const at = Number.isFinite(rawAt) ? Math.max(0, rawAt) : 0;
    const length = Number.isFinite(rawLength) ? Math.max(0, Math.min(MAX_NOTE_LENGTH_SECONDS, rawLength)) : 0.25;
    const list = Array.isArray(notes) ? notes.slice(0, MAX_CHORD_NOTES) : [notes];
    for (const note of list) this.play(note, length, at, velocity);
    return this;
  }

  private play(note: string | number, length: number, at: number, velocity: number): void {
    const pitched = takes[this.sound][0].note !== undefined;
    let midi: number | undefined;
    if (pitched) {
      midi = Tone.Frequency(note).toMidi();
      if (!Number.isFinite(midi) || midi < 0 || midi > 127) return;
    }
    const options = fitting(this.sound, velocity, midi);
    if (!options.length) return;
    // Take turns, so a repeated hit is never the same recording twice in a row.
    const take = options[this.turn++ % options.length];
    const buffer = buffers.get(bufferKey(take.file));
    if (!buffer) return;
    const toneContext = Tone.getContext();
    if (toneContext.isOffline) {
      if (this.allVoices.size >= MAX_OFFLINE_VOICES) throw new Error("This song has too many recorded-instrument notes to render; simplify the pattern or split the export.");
    } else if (this.allVoices.size >= MAX_LIVE_VOICES) {
      const oldest = this.allVoices.values().next().value;
      if (oldest) this.drop(oldest);
    }
    const context = toneContext.rawContext as unknown as AudioContext;
    const source = context.createBufferSource(), gain = context.createGain();
    source.buffer = buffer;
    if (midi !== undefined) {
      const rate = 2 ** ((midi - take.note!) / 12);
      source.playbackRate.value = Math.max(MIN_PLAYBACK_RATE, Math.min(MAX_PLAYBACK_RATE, Number.isFinite(rate) ? rate : 1));
    }
    const safeVelocity = Number.isFinite(velocity) ? Math.max(0, Math.min(1, velocity)) : 0.8;
    const level = safeVelocity ** 1.4;
    gain.gain.setValueAtTime(level, at);
    if (pitched) {
      gain.gain.setValueAtTime(level, at + Math.max(LAP, length));
      gain.gain.setTargetAtTime(0, at + Math.max(LAP, length), DAMP / 3);
    }
    source.connect(gain);
    Tone.connect(gain as unknown as AudioNode, this.output);
    const voice = { source, gain };
    this.voices.push(voice);
    this.allVoices.add(voice);
    source.onended = () => {
      try { gain.disconnect(); } catch { /* already disconnected */ }
      this.allVoices.delete(voice);
      const index = this.voices.indexOf(voice);
      if (index >= 0) this.voices.splice(index, 1);
    };
    source.start(at);
    if (pitched) source.stop(at + length + DAMP * 2);
    if (this.voices.length > MAX_VOICES) this.quiet(this.voices.shift()!, at);
  }

  private drop(voice: { source: AudioBufferSourceNode; gain: GainNode }): void {
    try { voice.source.stop(); } catch { /* already finished */ }
    try { voice.gain.disconnect(); } catch { /* already disconnected */ }
    this.allVoices.delete(voice);
    const index = this.voices.indexOf(voice);
    if (index >= 0) this.voices.splice(index, 1);
  }

  private quiet(voice: { source: AudioBufferSourceNode; gain: GainNode }, at: number): void {
    try { voice.gain.gain.setTargetAtTime(0, at, LAP); voice.source.stop(at + LAP * 6); } catch { /* already finished */ }
  }

  dispose(): this {
    for (const { source, gain } of this.allVoices) {
      try { source.stop(); } catch { /* not started */ }
      try { gain.disconnect(); } catch { /* already disconnected */ }
    }
    this.voices = [];
    this.allVoices.clear();
    this.output.dispose();
    super.dispose();
    return this;
  }
}
