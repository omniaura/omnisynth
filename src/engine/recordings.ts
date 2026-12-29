import * as Tone from "tone";
import kit from "./recordings/kit.json";
import { renderAside } from "./studio-render";
import { isStudioName, renderStudio, STUDIO_SOUNDS, studioTakes, type Rendered, type StudioName, type StudioSound, type StudioTake } from "./studio-sounds";

/**
 * Instruments played from memory: real recordings (drums, pianos, guitars,
 * strings, winds) and the studio sounds, which are rendered here once instead of
 * loaded. The recordings ship with the app, so they work offline, and are in the
 * public domain (see recordings/SOURCES.md).
 */

export type RecordedSound = keyof typeof kit | StudioName;
/** `loop` is the stretch, in seconds, that repeats while a note is held. */
interface Take { file: string; layer: number; note?: number; loop?: number[]; studio?: StudioTake }

const takes = {
  ...kit,
  ...Object.fromEntries((Object.keys(STUDIO_SOUNDS) as StudioName[]).map((name) => [name, studioTakes(name).map((studio) => ({
    file: `${name}/${studio.note ?? "hit"}/${studio.layer}/${studio.take}`, layer: studio.layer, note: studio.note, studio,
  }))])),
} as Record<RecordedSound, Take[]>;

interface Manner {
  /** One note at a time, and a step's slide bends into it from the last one. */
  mono?: boolean;
  /** Seconds a note keeps ringing after it is let go. */
  release?: number;
}
const MANNERS: Partial<Record<RecordedSound, Manner>> = {
  "electric-bass": { mono: true, release: 0.09 },
  "upright-bass": { mono: true, release: 0.14 },
  grand: { release: 0.3 },
  "nylon-guitar": { release: 0.35 },
  "electric-guitar": { release: 0.25 },
  vibraphone: { release: 0.8 },
  strings: { release: 0.45 },
  "brass-section": { release: 0.2 },
  flute: { release: 0.16 },
  saxophone: { release: 0.14 },
};
export function mannerOf(sound: RecordedSound): Manner {
  if (!isStudioName(sound)) return MANNERS[sound] ?? {};
  const { mono, release } = STUDIO_SOUNDS[sound] as StudioSound;
  return { mono, release };
}

export const isRecordedSound = (value: unknown): value is RecordedSound => typeof value === "string" && Object.hasOwn(takes, value);

const MAX_VOICES = 32;
const MAX_LIVE_VOICES = 128;
const MAX_OFFLINE_VOICES = 24_000;
export const MAX_GLOBAL_LIVE_VOICES = 512;
export const MAX_GLOBAL_OFFLINE_VOICES = 24_000;
const MAX_CHORD_NOTES = 16;
const MAX_NOTE_LENGTH_SECONDS = 30;
const MIN_PLAYBACK_RATE = 0.0625;
const MAX_PLAYBACK_RATE = 16;
const LAP = 0.005;
/** How long a note keeps ringing after its key is let go, unless its sound says otherwise. */
const DAMP = 0.22;
/** Studio sounds nobody is playing are forgotten beyond this, oldest first. They take a moment to make again. */
export const MAX_STUDIO_BYTES = 256 * 1024 * 1024;

export class StudioExportBudgetError extends Error {
  constructor(message = "This song uses too many studio instrument notes to render; simplify the pattern or split the export.") {
    super(message);
    this.name = "StudioExportBudgetError";
  }
}

interface RecordingVoice {
  source: AudioBufferSourceNode;
  gain: GainNode;
  contextKey: object;
  liveEntry?: { drop: () => void };
}

/** Shared per-AudioContext/OfflineAudioContext voice accounting across all RecordingSynth instances. */
const contextVoiceCounts = new WeakMap<object, number>();
const liveContextVoices = new WeakMap<object, Set<{ drop: () => void }>>();

export function getRecordingContextVoiceCount(key: object): number {
  return contextVoiceCounts.get(key) ?? 0;
}

function incrementContextVoiceCount(key: object): void {
  contextVoiceCounts.set(key, (contextVoiceCounts.get(key) ?? 0) + 1);
}

function decrementContextVoiceCount(key: object): void {
  const next = (contextVoiceCounts.get(key) ?? 0) - 1;
  if (next > 0) contextVoiceCounts.set(key, next);
  else contextVoiceCounts.delete(key);
}

/**
 * Enforce global per-context voice limits across all `RecordingSynth` instances and
 * register a newly created voice. Offline contexts fail closed at `MAX_GLOBAL_OFFLINE_VOICES`;
 * live contexts voice-steal the oldest active voice across instances at `MAX_GLOBAL_LIVE_VOICES`.
 */
export function claimRecordingVoiceSlot(
  contextKey: object,
  isOffline: boolean,
  onDrop: () => void,
): { drop: () => void } | undefined {
  if (isOffline) {
    if (getRecordingContextVoiceCount(contextKey) >= MAX_GLOBAL_OFFLINE_VOICES) {
      throw new Error("This song has too many recorded-instrument notes to render; simplify the pattern or split the export.");
    }
    incrementContextVoiceCount(contextKey);
    return undefined;
  }
  let liveSet = liveContextVoices.get(contextKey);
  if (!liveSet) {
    liveSet = new Set();
    liveContextVoices.set(contextKey, liveSet);
  }
  while (liveSet.size >= MAX_GLOBAL_LIVE_VOICES) {
    const oldest = liveSet.values().next().value;
    if (!oldest) break;
    liveSet.delete(oldest);
    oldest.drop();
  }
  const entry = { drop: onDrop };
  liveSet.add(entry);
  incrementContextVoiceCount(contextKey);
  return entry;
}

export function releaseRecordingVoiceSlot(contextKey: object, liveEntry?: { drop: () => void }): void {
  decrementContextVoiceCount(contextKey);
  if (liveEntry) liveContextVoices.get(contextKey)?.delete(liveEntry);
}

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

/** How many instruments hold each studio sound right now, and what each one takes up. */
const holders = new Map<string, number>();
const studioBytes = new Map<string, number>();
const studioLoadAborts = new Map<string, AbortController>();
export const getStudioBytes = (): number => [...studioBytes.values()].reduce((sum, bytes) => sum + bytes, 0);

function evictStudioSound(key: string): void {
  const active = studioLoadAborts.get(key);
  if (active) {
    studioLoadAborts.delete(key);
    active.abort();
  }
  const sepIdx = key.indexOf(":");
  const sound = key.slice(sepIdx + 1) as RecordedSound;
  const rate = key.slice(0, sepIdx);
  for (const take of takes[sound]) buffers.delete(`${rate}:${take.file}`);
  studioBytes.delete(key);
  loading.delete(key);
}

function forgetOldStudioSounds(targetBytes = MAX_STUDIO_BYTES, skipKey?: string): void {
  for (const key of studioBytes.keys()) {
    if (getStudioBytes() <= targetBytes) return;
    if (key === skipKey || holders.get(key)) continue;
    evictStudioSound(key);
  }
}

/** Studio notes made for an export, which may stop where the song stops using them. Kept for each export, so live playing never gets a short one and one export leaves nothing behind for the next. */
const exportCuts = new WeakMap<object, Map<string, { buffer: AudioBuffer; whole: boolean }>>();
/** Total PCM bytes allocated in `exportCuts` per offline export context (bounded by `MAX_STUDIO_BYTES`). */
const exportCutBytes = new WeakMap<object, number>();
export const getExportStudioBytes = (context: object): number => exportCutBytes.get(context) ?? 0;

/** The first `seconds` of a rendered note, or all of it. A sound with no width needs only one channel. */
function toBuffer(rendered: Rendered, seconds = Infinity): AudioBuffer {
  const context = Tone.getContext();
  const safeRate = Number.isFinite(context.sampleRate) ? Math.max(8_000, Math.min(192_000, Math.round(context.sampleRate))) : 48_000;
  const end = Math.max(1, Math.min(rendered.left.length, Math.ceil(seconds * safeRate)));
  const left = rendered.left.subarray(0, end), right = rendered.right.subarray(0, end);
  const centred = left.every((value, i) => value === right[i]);
  const buffer = context.createBuffer(centred ? 1 : 2, left.length, safeRate) as unknown as AudioBuffer;
  buffer.getChannelData(0).set(left);
  if (!centred) buffer.getChannelData(1).set(right);
  return buffer;
}

/** A note as the engine will ask for it. */
export interface PlayedNote { note: string | number; velocity: number; seconds: number }

const midiOf = (note: string | number): number =>
  // Keep the fraction: tuned notes arrive in Hz and may sit between two semitones.
  typeof note === "number" ? 69 + 12 * Math.log2(note / 440) : Tone.Frequency(note).toMidi();

const speedOf = (take: Take, midi: number): number => {
  const rate = 2 ** ((midi - take.note!) / 12);
  return Math.max(MIN_PLAYBACK_RATE, Math.min(MAX_PLAYBACK_RATE, Number.isFinite(rate) ? rate : 1));
};

/** How much of a take a note gets through: its length, the release after it, and all of it faster when tuned up. */
const reach = (sound: RecordedSound, seconds: number, speed: number): number =>
  (Math.max(LAP, seconds) + (mannerOf(sound).release ?? DAMP) * 2) * speed + LAP;

/** A studio note for an export, at least `seconds` long. */
function cut(sound: StudioName, take: Take, seconds: number, maxBytes = MAX_STUDIO_BYTES): AudioBuffer {
  const context = Tone.getContext(), key = take.file;
  const budget = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.min(MAX_STUDIO_BYTES, Math.floor(maxBytes)) : MAX_STUDIO_BYTES;
  const safeSeconds = seconds === Infinity
    ? Infinity
    : Number.isFinite(seconds) && seconds > 0
      ? Math.min(MAX_NOTE_LENGTH_SECONDS * MAX_PLAYBACK_RATE, seconds)
      : 0.25;
  const cuts = exportCuts.get(context) ?? new Map<string, { buffer: AudioBuffer; whole: boolean }>();
  exportCuts.set(context, cuts);
  const had = cuts.get(key);
  if (had && (had.whole || had.buffer.duration >= safeSeconds)) return had.buffer;
  const currentTotal = exportCutBytes.get(context) ?? 0;
  const prevBytes = had ? had.buffer.length * had.buffer.numberOfChannels * 4 : 0;
  if (currentTotal - prevBytes >= budget) {
    throw new StudioExportBudgetError();
  }
  const safeRate = Number.isFinite(context.sampleRate) ? Math.max(8_000, Math.min(192_000, Math.round(context.sampleRate))) : 48_000;
  const rendered = renderStudio(sound, take.studio!, safeRate);
  take.loop = rendered.loop;
  // A note that reaches the part that repeats needs everything up to the end of it.
  const whole = safeSeconds >= (rendered.loop?.[1] ?? rendered.left.length / safeRate);
  const targetSeconds = whole ? Infinity : safeSeconds;
  const end = Math.max(1, Math.min(rendered.left.length, Math.ceil(targetSeconds * safeRate)));
  const left = rendered.left.subarray(0, end), right = rendered.right.subarray(0, end);
  const channels = left.every((value, i) => value === right[i]) ? 1 : 2;
  const nextBytes = end * channels * 4;
  const updatedTotal = currentTotal - prevBytes + nextBytes;
  if (updatedTotal > budget) {
    throw new StudioExportBudgetError();
  }
  const buffer = toBuffer(rendered, targetSeconds);
  cuts.set(key, { buffer, whole });
  exportCutBytes.set(context, updatedTotal);
  return buffer;
}

/**
 * Only what a song plays, for an export: every note of every instrument at every
 * strength, to its very end, would use up the memory an export is allowed.
 */
export async function loadPlayed(sound: RecordedSound, notes: Iterable<PlayedNote>, maxBytes = MAX_STUDIO_BYTES): Promise<void> {
  const needed = new Map<Take, number>();
  const pitched = takes[sound][0].note !== undefined;
  for (const { note, velocity, seconds } of notes) {
    let midi: number | undefined;
    if (pitched) {
      try { midi = midiOf(note); } catch { continue; }
      if (!Number.isFinite(midi) || midi < 0 || midi > 127) continue;
    }
    const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? Math.min(MAX_NOTE_LENGTH_SECONDS, seconds) : 0.25;
    for (const take of fitting(sound, velocity, midi)) {
      needed.set(take, Math.max(needed.get(take) ?? 0, midi === undefined ? Infinity : reach(sound, safeSeconds, speedOf(take, midi))));
    }
  }
  for (const [take, seconds] of needed) {
    if (take.studio) cut(sound as StudioName, take, seconds, maxBytes);
    else await decode(take.file);
  }
}

async function renderSound(sound: StudioName, key: string, maxBytes = MAX_STUDIO_BYTES, requireHolder = false): Promise<void> {
  const rawRate = Tone.getContext().sampleRate;
  const rate = Number.isFinite(rawRate) && rawRate > 0 ? Math.max(8_000, Math.min(192_000, Math.round(rawRate))) : 48_000;
  const budget = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.min(MAX_STUDIO_BYTES, Math.floor(maxBytes)) : MAX_STUDIO_BYTES;
  const controller = new AbortController();
  studioLoadAborts.set(key, controller);
  const isCurrent = () => !controller.signal.aborted && studioLoadAborts.get(key) === controller;
  let bytes = 0;
  try {
    // Loudest first: until the softer versions are ready (or if the shared live budget is reached), these stand in.
    for (const take of [...takes[sound]].sort((a, b) => b.layer - a.layer)) {
      if (!isCurrent()) return;
      if (requireHolder && !(holders.get(key) ?? 0)) {
        evictStudioSound(key);
        return;
      }
      forgetOldStudioSounds(budget, key);
      if (!isCurrent()) return;
      if (getStudioBytes() >= budget) break;
      const rendered = await renderAside(sound, take.studio!, rate, controller.signal);
      if (!isCurrent()) return;
      if (requireHolder && !(holders.get(key) ?? 0)) {
        evictStudioSound(key);
        return;
      }
      const buffer = toBuffer(rendered);
      const nextBytes = buffer.length * buffer.numberOfChannels * 4;
      forgetOldStudioSounds(Math.max(0, budget - nextBytes), key);
      if (!isCurrent()) return;
      if (getStudioBytes() + nextBytes > budget) break;
      take.loop = rendered.loop;
      buffers.set(`${rate}:${take.file}`, buffer);
      bytes += nextBytes;
      studioBytes.set(key, bytes);
    }
    if (!isCurrent()) return;
    if (bytes > 0) {
      studioBytes.set(key, bytes);
      forgetOldStudioSounds(budget, key);
    } else {
      studioBytes.delete(key);
      loading.delete(key);
    }
  } catch (error) {
    // Nothing would ever clear a half-made sound away; never touch newer state if already evicted/superseded.
    const wasAborted = controller.signal.aborted;
    if (studioLoadAborts.get(key) === controller) evictStudioSound(key);
    if (wasAborted) return;
    throw error;
  } finally {
    if (studioLoadAborts.get(key) === controller) studioLoadAborts.delete(key);
  }
}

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

export function loadRecording(sound: RecordedSound, opts?: { maxBytes?: number; requireHolder?: boolean }): Promise<void> {
  const key = bufferKey(sound);
  const started = loading.get(key);
  if (started) return started;
  const work = isStudioName(sound)
    ? Promise.resolve().then(() => renderSound(sound, key, opts?.maxBytes ?? MAX_STUDIO_BYTES, opts?.requireHolder ?? false))
    : Promise.all(takes[sound].map((take) => decode(take.file))).then(() => undefined);
  loading.set(key, work);
  // A failed load can be tried again the next time the sound is used.
  work.catch(() => loading.delete(key));
  return work;
}

/** The takes that fit a note: how hard it was played, then nearest pitch. */
export function fitting(sound: RecordedSound, velocity: number, midi?: number): Take[] {
  const safeVelocity = Number.isFinite(velocity) ? Math.max(0, Math.min(1, velocity)) : 0.8;
  const layers = Math.max(...takes[sound].map((take) => take.layer)) + 1;
  const layer = Math.min(layers - 1, Math.floor(safeVelocity * layers));
  const options = takes[sound].filter((take) => take.layer === layer);
  if (midi === undefined || !Number.isFinite(midi) || options[0].note === undefined) return options;
  const nearest = options.reduce((best, take) => Math.abs(take.note! - midi) < Math.abs(best - midi) ? take.note! : best, options[0].note);
  return options.filter((take) => take.note === nearest);
}

export class RecordingSynth extends Tone.ToneAudioNode {
  readonly name = "RecordingSynth";
  readonly input = undefined;
  readonly output = new Tone.Gain(1);
  private voices: RecordingVoice[] = [];
  /** Tracks every live and fading voice until onended so dispose() never leaks shifted nodes. */
  private allVoices = new Set<RecordingVoice>();
  private turn = 0;
  /** Seconds the next note takes to bend up or down from the last one. The engine sets it from a step's slide. */
  portamento = 0;
  private lastMidi: number | undefined;
  private readonly holding: string;

  constructor(private readonly sound: RecordedSound) {
    super();
    this.holding = bufferKey(sound);
    holders.set(this.holding, (holders.get(this.holding) ?? 0) + 1);
    // An export loads its notes once it knows them (see loadPlayed).
    if (!Tone.getContext().isOffline) void loadRecording(sound, { requireHolder: true }).catch(() => undefined);
  }

  triggerAttackRelease(notes: string | number | Array<string | number>, duration: Tone.Unit.Time, time?: Tone.Unit.Time, velocity = 0.8): this {
    const rawAt = this.toSeconds(time), rawLength = this.toSeconds(duration);
    const at = Number.isFinite(rawAt) ? Math.max(0, rawAt) : 0;
    const length = Number.isFinite(rawLength) ? Math.max(0, Math.min(MAX_NOTE_LENGTH_SECONDS, rawLength)) : 0.25;
    // A one-note instrument given a chord plays its root.
    const list = Array.isArray(notes) ? notes.slice(0, mannerOf(this.sound).mono ? 1 : MAX_CHORD_NOTES) : [notes];
    for (const note of list) this.play(note, length, at, velocity);
    return this;
  }

  private play(note: string | number, length: number, at: number, velocity: number): void {
    const pitched = takes[this.sound][0].note !== undefined;
    let midi: number | undefined;
    if (pitched) {
      try { midi = midiOf(note); } catch { return; }
      if (!Number.isFinite(midi) || midi < 0 || midi > 127) return;
    }
    const { mono, release = DAMP } = mannerOf(this.sound);
    const options = fitting(this.sound, velocity, midi);
    if (!options.length) return;
    // Take turns, so a repeated hit is never the same recording twice in a row.
    let take = options[this.turn++ % options.length];
    const toneContext = Tone.getContext();
    let buffer: AudioBuffer | undefined;
    if (take.studio && toneContext.isOffline) {
      // Also covers a note the song did not have written down: it is made here.
      const speed = midi === undefined ? 1 : Math.max(speedOf(take, midi), this.portamento > 0 && this.lastMidi !== undefined ? speedOf(take, this.lastMidi) : 0);
      buffer = cut(this.sound as StudioName, take, midi === undefined ? Infinity : reach(this.sound, length, speed));
    } else {
      if (!buffers.has(bufferKey(take.file))) take = this.standIn(take, midi);
      buffer = buffers.get(bufferKey(take.file));
    }
    if (!buffer) return;
    const context = toneContext.rawContext as unknown as AudioContext;
    const contextKey: object = (context as unknown as object) ?? (toneContext as unknown as object);
    if (toneContext.isOffline) {
      if (this.allVoices.size >= MAX_OFFLINE_VOICES || getRecordingContextVoiceCount(contextKey) >= MAX_GLOBAL_OFFLINE_VOICES) {
        throw new Error("This song has too many recorded-instrument notes to render; simplify the pattern or split the export.");
      }
    } else if (this.allVoices.size >= MAX_LIVE_VOICES) {
      const oldest = this.allVoices.values().next().value;
      if (oldest) this.drop(oldest);
    }
    const source = context.createBufferSource(), gain = context.createGain();
    source.buffer = buffer;
    // A take cut short for an export ends before the part that repeats.
    if (take.loop && buffer.duration >= take.loop[1] - 0.001) {
      source.loop = true;
      [source.loopStart, source.loopEnd] = take.loop;
    }
    if (midi !== undefined) {
      const speed = (note: number) => speedOf(take, note);
      source.playbackRate.value = speed(midi);
      const slide = Number.isFinite(this.portamento) ? Math.min(1, this.portamento) : 0;
      if (mono && slide > 0 && this.lastMidi !== undefined && this.lastMidi !== midi) {
        source.playbackRate.setValueAtTime(speed(this.lastMidi), at);
        source.playbackRate.exponentialRampToValueAtTime(speed(midi), at + slide);
      }
      this.lastMidi = midi;
    }
    if (mono) for (const voice of this.voices.splice(0)) this.quiet(voice, at);
    const safeVelocity = Number.isFinite(velocity) ? Math.max(0, Math.min(1, velocity)) : 0.8;
    const level = safeVelocity ** 1.4;
    gain.gain.setValueAtTime(level, at);
    if (pitched) {
      gain.gain.setValueAtTime(level, at + Math.max(LAP, length));
      gain.gain.setTargetAtTime(0, at + Math.max(LAP, length), release / 3);
    }
    source.connect(gain);
    Tone.connect(gain as unknown as AudioNode, this.output);
    const voice: RecordingVoice = { source, gain, contextKey };
    voice.liveEntry = claimRecordingVoiceSlot(contextKey, toneContext.isOffline, () => this.drop(voice));
    this.voices.push(voice);
    this.allVoices.add(voice);
    source.onended = () => {
      try { gain.disconnect(); } catch { /* already disconnected */ }
      this.releaseVoiceTracking(voice);
      const index = this.voices.indexOf(voice);
      if (index >= 0) this.voices.splice(index, 1);
    };
    try {
      source.start(at);
      if (pitched) source.stop(at + length + release * 2);
    } catch {
      this.drop(voice);
      return;
    }
    if (this.voices.length > MAX_VOICES) this.quiet(this.voices.shift()!, at);
  }

  /** Something to play when a recording is not ready: a song that changes itself can ask an export for one it did not expect. */
  private standIn(take: Take, midi?: number): Take {
    const ready = takes[this.sound].filter((other) => buffers.has(bufferKey(other.file)));
    // While a sound is still being made, a note may borrow its loud version, but not a distant pitch.
    const near = Tone.getContext().isOffline || midi === undefined ? ready : ready.filter((other) => other.note === take.note);
    return near.reduce((best, other) => Math.abs((other.note ?? 0) - (midi ?? 0)) < Math.abs((best.note ?? 0) - (midi ?? 0)) ? other : best, near[0] ?? take);
  }

  private releaseVoiceTracking(voice: RecordingVoice): void {
    if (this.allVoices.delete(voice) && voice.contextKey) {
      releaseRecordingVoiceSlot(voice.contextKey, voice.liveEntry);
    }
  }

  private drop(voice: RecordingVoice): void {
    try { voice.source.stop(); } catch { /* already finished */ }
    try { voice.gain.disconnect(); } catch { /* already disconnected */ }
    this.releaseVoiceTracking(voice);
    const index = this.voices.indexOf(voice);
    if (index >= 0) this.voices.splice(index, 1);
  }

  private quiet(voice: RecordingVoice, at: number): void {
    // Whatever its own ending had planned no longer applies.
    try { voice.gain.gain.cancelScheduledValues(at); voice.gain.gain.setTargetAtTime(0, at, LAP); voice.source.stop(at + LAP * 6); } catch { /* already finished */ }
  }

  dispose(): this {
    for (const voice of [...this.allVoices]) {
      try { voice.source.stop(); } catch { /* not started */ }
      try { voice.gain.disconnect(); } catch { /* already disconnected */ }
      this.releaseVoiceTracking(voice);
    }
    this.voices = [];
    this.allVoices.clear();
    const left = (holders.get(this.holding) ?? 0) - 1;
    if (left > 0) holders.set(this.holding, left);
    else {
      holders.delete(this.holding);
      studioLoadAborts.get(this.holding)?.abort();
    }
    this.output.dispose();
    super.dispose();
    return this;
  }
}
