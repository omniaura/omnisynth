import * as Tone from "tone";
import {
  alignTake,
  beatsPerBar,
  isAudioId,
  lapBeats,
  layout,
  MAX_AUDIO_TRACKS,
  MAX_CLIPS,
  MAX_EXPORT_SECONDS,
  MAX_TAKE_SECONDS,
  MAX_TOTAL_VOICE_SAMPLES,
  parseAudioTracks,
  placeClip,
  tempoOf,
  type AudioClip,
  type AudioTrack,
  type SongShape,
  type Tempo,
} from "../../shared/audio-track";
import { errorMessage } from "../../shared/errors";
import { assemble, firstValidFrame, openInput, type Capture, type CapturedBlock, type Input } from "./recorder";
import { peaks, readTake, saveTake, type Take } from "./takes";
import type { UnfinishedPass } from "./unfinished";

/** Voice and other recorded tracks: playback in time with the song, the metronome, and recording. */

export interface DeckHost {
  shape(): SongShape;
  bpm(): number;
  output(): Tone.Gain;
  /** The master fader as a plain gain, for exports. */
  level(): number;
  /** The beat a stopped song will start from. */
  cue(): number;
  /** Move a waiting playhead back to its bar line. */
  align(): void;
  /** Called on each beat before anything sounds, so a loop can go back first. */
  arrive(tick: number, time: number): void;
  sectionIndex(): number;
  playing(): boolean;
  play(countInBars: number): Promise<number>;
  stop(): void;
  otherSolo(): boolean;
  changed(): void;
}

export interface DeckState {
  audioTracks: AudioTrack[];
  metronome: boolean;
  monitoring: boolean;
  recording: { track: string; start: number } | null;
}

export interface RecordingKeeper {
  project(): { id: string; name: string };
  write(pass: UnfinishedPass, blocks: CapturedBlock[]): Promise<void>;
  /** The take is safe, or there was nothing in it. */
  forget(id: string): void;
  /** A finished recording could not go into the song that is open. */
  interrupted(): void;
}

interface Pass extends Omit<UnfinishedPass, "sampleRate" | "inputLatency" | "outputLatency"> {
  generation: number;
  discardGeneration: number;
  timer?: ReturnType<typeof setInterval>;
  keeping?: "off";
}

interface Strip { gate: Tone.Gain; channel: Tone.Channel }

const newId = (prefix: string) => {
  let token: string;
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    token = crypto.randomUUID().replaceAll("-", "").slice(0, 24);
  } else {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return `${prefix}-${token}`;
};
const FADE = 0.005;
const MAX_UNSAVED_TAKES = 16;
const MAX_UNSAVED_TAKE_BYTES = 128 * 1024 * 1024;
const MIN_SAMPLE_RATE = 8_000;
const MAX_SAMPLE_RATE = 192_000;
/** The most of a take that a crash can cost. */
const KEEP_EVERY_MS = 1000;

const isValidSampleRate = (rate: unknown): rate is number =>
  typeof rate === "number" && Number.isFinite(rate) && rate >= MIN_SAMPLE_RATE && rate <= MAX_SAMPLE_RATE;

export function isValidStoredTake(take: unknown): take is Take {
  if (!take || typeof take !== "object") return false;
  const t = take as Partial<Take>;
  return (
    isValidSampleRate(t.sampleRate) &&
    t.samples instanceof Int16Array &&
    t.samples.length > 0 &&
    t.samples.length <= MAX_TAKE_SECONDS * t.sampleRate
  );
}

function isValidUnfinishedPass(pass: unknown): pass is UnfinishedPass {
  if (!pass || typeof pass !== "object") return false;
  const p = pass as Partial<UnfinishedPass>;
  return (
    isAudioId(p.id) &&
    isAudioId(p.track) &&
    typeof p.trackName === "string" &&
    typeof p.start === "number" && Number.isFinite(p.start) && p.start >= 0 &&
    typeof p.musicStart === "number" && (Number.isFinite(p.musicStart) || p.musicStart === Infinity) &&
    isValidSampleRate(p.sampleRate) &&
    typeof p.inputLatency === "number" && Number.isFinite(p.inputLatency) &&
    typeof p.outputLatency === "number" && Number.isFinite(p.outputLatency)
  );
}

/** Tone wraps the browser context and leaves out the speaker delay it reports. */
export function nativeContext(): AudioContext {
  const raw = Tone.getContext().rawContext as unknown as AudioContext & { _nativeAudioContext?: AudioContext; _nativeContext?: AudioContext };
  return raw._nativeAudioContext ?? raw._nativeContext ?? raw;
}

const outputLatency = () => { const context = nativeContext(); return (context.outputLatency || 0) + (context.baseLatency || 0); };

const takeOf = (id: string, { sampleRate, samples }: Capture): Take => ({ id, createdAt: Date.now(), sampleRate, samples });

export class AudioDeck {
  tracks: AudioTrack[] = [];
  metronome = false;
  private host: DeckHost;
  private strips = new Map<string, Strip>();
  private takes = new Map<string, { buffer: AudioBuffer; samples: Int16Array }>();
  /** Takes whose IndexedDB save failed; retained across undo/redo until evicted by cap or session end. */
  private unsaved = new Set<string>();
  private missing = new Set<string>();
  private sources = new Set<AudioBufferSourceNode>();
  private click: Tone.Synth | null = null;
  private pulse: number | null = null;
  /** Transport tick of beat 0 of the song. Jumping to a section moves it. */
  private origin = 0;
  /** Where beat 0 was before the last loop back, which is scheduled slightly before it is heard. */
  private before: { until: number; origin: number } | null = null;
  /** A transport tick on which the metronome falls. */
  private anchor = 0;
  private entry: number | null = null;
  private catchUp = false;
  private startBeat = 0;
  /** The playhead has jumped since playback began. */
  private moved = false;
  private monitoring = false;
  private monitorSeq = 0;
  private input: { device: string; handle: Input } | null = null;
  private opening: Promise<unknown> = Promise.resolve();
  private readonly openInputFn: (device: string | undefined, onEnded: () => void) => Promise<Input>;
  /** Changes when another project is loaded, so a late take never lands in the wrong song. */
  private generation = 0;
  /** Changes when discardRecording() aborts in-flight captures (e.g. sign-out/eviction). */
  private discardGeneration = 0;
  private startingTrack: string | null = null;
  private recordSeq = 0;
  private pass: Pass | null = null;
  private handled = new Set<string>();

  constructor(host: DeckHost, options?: { openInput?: (device: string | undefined, onEnded: () => void) => Promise<Input> }) {
    this.host = host;
    this.openInputFn = options?.openInput ?? ((device, onEnded) => openInput(Tone.getContext(), device, onEnded));
  }

  state(): DeckState {
    return { audioTracks: this.tracks.map((track) => ({ ...track, clips: track.clips.map((clip) => ({ ...clip })) })), metronome: this.metronome, monitoring: this.monitoring, recording: this.pass && { track: this.pass.track, start: this.pass.start } };
  }

  /** Opaque monotonic token invalidated whenever tracks are reloaded, purged, or discarded. */
  snapshotToken(): string {
    return `${this.generation}:${this.discardGeneration}`;
  }

  // --- Tracks ---
  add(name = "Voice", id?: string): AudioTrack {
    if (this.tracks.length >= MAX_AUDIO_TRACKS) throw new Error(`A song can have ${MAX_AUDIO_TRACKS} recorded tracks`);
    let next = id ?? "voice";
    if (!isAudioId(next)) throw new Error("Track id must use letters, numbers, - or _");
    if (id && this.tracks.some((track) => track.id === id)) throw new Error(`"${id}" already exists`);
    for (let n = 2; this.tracks.some((track) => track.id === next); n++) next = `voice-${n}`;
    const track: AudioTrack = { id: next, name: name.trim().slice(0, 80) || "Voice", volume: 0, pan: 0, muted: false, solo: false, clips: [] };
    this.tracks = [...this.tracks, track];
    this.refresh();
    return track;
  }

  update(id: string, change: Partial<Omit<AudioTrack, "id">>): void {
    if (!this.tracks.some((track) => track.id === id)) throw new Error(`no recorded track "${id}"`);
    const [clean] = parseAudioTracks([{ ...this.tracks.find((track) => track.id === id), ...change, id }]);
    const clips = change.clips !== undefined;
    this.tracks = this.tracks.map((track) => track.id === id ? clean : track);
    if (clips) this.reschedule();
    this.refresh();
  }

  remove(id: string): void {
    if (this.pass?.track === id || this.startingTrack === id) throw new Error("Stop recording first");
    this.tracks = this.tracks.filter((track) => track.id !== id);
    this.reschedule();
    this.refresh();
  }

  /** Replace everything, for opening a project and for undo. */
  load(raw: unknown): void {
    this.silence();
    this.monitorSeq++;
    this.monitoring = false;
    this.recordSeq++;
    this.startingTrack = null;
    this.generation++;
    this.input?.handle.monitor(false);
    if (this.pass) void this.finish();
    else this.closeMicrophone();
    this.tracks = parseAudioTracks(raw);
    const activeTakes = new Set(this.tracks.flatMap((track) => track.clips.map((clip) => clip.take)));
    this.missing.clear();
    for (const id of this.takes.keys()) {
      if (!activeTakes.has(id) && !this.unsaved.has(id)) this.takes.delete(id);
    }
    this.refresh();
    void this.prepare();
  }

  /** Apply mute, solo, volume and pan. Called again when a synth track's solo changes. */
  refresh(): void {
    const solo = this.host.otherSolo() || this.tracks.some((track) => track.solo);
    for (const [id, strip] of this.strips) {
      if (this.tracks.some((track) => track.id === id)) continue;
      strip.gate.dispose();
      strip.channel.dispose();
      this.strips.delete(id);
    }
    for (const track of this.tracks) {
      const strip = this.strips.get(track.id);
      if (!strip) continue;
      strip.gate.gain.rampTo(track.muted || (solo && !track.solo) ? 0 : 1, 0.02);
      strip.channel.volume.rampTo(track.volume, 0.02);
      strip.channel.pan.rampTo(track.pan, 0.02);
    }
    this.host.changed();
  }

  private strip(track: AudioTrack): Strip {
    const existing = this.strips.get(track.id);
    if (existing) return existing;
    const channel = new Tone.Channel(track.volume, track.pan).connect(this.host.output());
    const solo = this.host.otherSolo() || this.tracks.some((item) => item.solo);
    const gate = new Tone.Gain(track.muted || (solo && !track.solo) ? 0 : 1).connect(channel);
    const strip = { gate, channel };
    this.strips.set(track.id, strip);
    return strip;
  }

  // --- Takes ---
  private keep(take: Take): void {
    const buffer = Tone.getContext().createBuffer(1, take.samples.length, take.sampleRate) as AudioBuffer;
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = take.samples[i] / 32768;
    this.takes.set(take.id, { buffer, samples: take.samples });
  }

  private async prepare(): Promise<void> {
    const generation = this.generation;
    const discardGeneration = this.discardGeneration;
    const wanted = new Set(this.tracks.flatMap((track) => track.clips.map((clip) => clip.take)));
    let loaded = false;
    for (const id of wanted) {
      if (this.generation !== generation || this.discardGeneration !== discardGeneration) return;
      if (this.takes.has(id) || this.missing.has(id)) continue;
      const take = await readTake(id).catch(() => undefined);
      if (this.generation !== generation || this.discardGeneration !== discardGeneration) return;
      if (isValidStoredTake(take)) {
        try {
          this.keep(take);
          loaded = true;
        } catch {
          this.missing.add(id);
        }
      } else {
        this.missing.add(id);
      }
    }
    if (this.generation !== generation || this.discardGeneration !== discardGeneration) return;
    if (loaded && this.host.playing()) this.reschedule();
    this.host.changed();
  }

  /** The recording is on another computer or was cleared from this one. */
  isMissing(clip: AudioClip): boolean { return this.missing.has(clip.take); }

  waveform(clip: AudioClip, count: number): number[] | null {
    const take = this.takes.get(clip.take);
    if (!take) return null;
    const rate = take.buffer.sampleRate;
    return peaks(take.samples, clip.offset * rate, (clip.offset + clip.duration) * rate, count);
  }

  // --- Export ---
  /** One recorded track exactly as it plays, from the start of the song. */
  async render(id: string, seconds: number, sampleRate: number): Promise<{ left: Int16Array; right: Int16Array }> {
    if (!Number.isFinite(seconds) || !(seconds > 0) || seconds > MAX_EXPORT_SECONDS) {
      throw new Error("Songs up to 15 minutes can be exported.");
    }
    if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
      throw new Error("Unsupported export sample rate.");
    }
    const frames = Math.max(1, Math.round(seconds * sampleRate));
    if (frames * 2 > MAX_TOTAL_VOICE_SAMPLES) {
      throw new Error("Recorded voices exceed the export size limit.");
    }
    const generation = this.generation;
    const discardGeneration = this.discardGeneration;
    await this.prepare();
    if (this.generation !== generation || this.discardGeneration !== discardGeneration) {
      throw new Error("The song changed during export.");
    }
    const track = this.tracks.find((item) => item.id === id);
    if (!track) throw new Error(`no recorded track "${id}"`);
    if (track.clips.some((clip) => !this.takes.has(clip.take))) throw new Error(`“${track.name}” has a recording that is not on this computer.`);
    const tempo = this.tempo();
    const context = new OfflineAudioContext(2, frames, sampleRate);
    const pan = context.createStereoPanner();
    pan.pan.value = track.pan;
    const gain = context.createGain();
    // The song's own output level, so the balance matches what was heard.
    gain.gain.value = 10 ** (track.volume / 20) * this.host.level();
    gain.connect(pan).connect(context.destination);
    // Once only: an export is one pass of the song, and what follows it is the ending.
    for (const clip of track.clips) this.voice(context, gain, clip, tempo.seconds(0, clip.start), 0);
    const buffer = await context.startRendering();
    if (this.generation !== generation || this.discardGeneration !== discardGeneration) {
      throw new Error("The song changed during export.");
    }
    const whole = (channel: Float32Array) => Int16Array.from(channel, (value) => Math.round(Math.max(-1, Math.min(1, value)) * 32767));
    return { left: whole(buffer.getChannelData(0)), right: whole(buffer.getChannelData(1)) };
  }

  // --- Playback ---
  length(): number { return layout(this.host.shape()).length; }
  lap(): number { return lapBeats(this.length(), this.tracks, this.tempo()); }
  tempo(): Tempo { return tempoOf(this.host.shape(), this.host.bpm()); }

  private sectionStart(): number {
    return layout(this.host.shape()).sections.find((section) => section.index === this.host.sectionIndex())?.start ?? 0;
  }

  /** Song position in beats, wrapped to where the song repeats. While recording it keeps counting. */
  position(): number {
    if (!this.host.playing()) return this.host.cue();
    const transport = Tone.getTransport();
    if (transport.state !== "started") return this.startBeat;
    const ticks = transport.getTicksAtTime(Tone.getContext().currentTime);
    if (this.before && ticks >= this.before.until) this.before = null;
    const beat = (ticks - (this.before ? this.before.origin : this.origin)) / transport.PPQ;
    // The count-in, or the moment before the first beat is heard.
    if (!this.before && beat < this.startBeat && !this.moved) return this.startBeat;
    if (beat < 0) return this.startBeat;
    return this.pass ? beat : beat % this.lap();
  }

  /** The song starts `from` ticks into the bar that begins on `bar` beats. */
  onPlay(bar = 0, from = 0): void {
    const transport = Tone.getTransport();
    this.origin = Math.round(-bar * transport.PPQ);
    this.startBeat = bar + from / transport.PPQ;
    this.moved = false;
    this.before = null;
    this.catchUp = true;
    this.pulseFrom(0);
    const into = from % transport.PPQ;
    // Between two beats: pick up recordings now, not at the next beat.
    if (into) this.entry = transport.scheduleOnce((time) => { this.entry = null; this.beat(time, 1 - into / transport.PPQ); }, `${from}i`);
  }

  private pulseFrom(tick: number): void {
    const transport = Tone.getTransport();
    if (this.pulse !== null) transport.clear(this.pulse);
    this.anchor = tick;
    this.pulse = transport.scheduleRepeat((time) => this.beat(time), "4n", tick ? `${tick}i` : 0);
  }

  /** A loop went back to `beat` at `tick`, which is heard at `time`. */
  onTurn(tick: number, time: number, beat: number): void {
    const { PPQ } = Tone.getTransport();
    this.before = { until: tick, origin: this.origin };
    this.origin = Math.round(tick - beat * PPQ);
    this.moved = true;
    this.silence(time);
    this.catchUp = true;
    // A loop of an odd number of eighths ends between two beats. Count from its start again.
    if ((tick - this.anchor) % PPQ) {
      this.pulseFrom(tick + PPQ);
      this.beat(time);
    }
  }

  onJump(nextTick: number): void {
    if (!this.host.playing()) return;
    this.moved = true;
    this.before = null;
    this.origin = Math.round(nextTick - this.sectionStart() * Tone.getTransport().PPQ);
    this.reschedule();
  }

  onStop(): void {
    this.silence();
    if (this.pulse !== null) Tone.getTransport().clear(this.pulse);
    if (this.entry !== null) Tone.getTransport().clear(this.entry);
    this.pulse = this.entry = null;
    if (this.pass) void this.finish();
    // Count-in clicks are already queued on the click itself.
    this.click?.dispose();
    this.click = null;
  }

  private silence(time?: number): void {
    for (const source of this.sources) { try { source.stop(time); } catch { /* not started */ } }
    this.sources.clear();
  }

  /** Clips moved: stop what is sounding and pick up from the next beat. */
  private reschedule(): void {
    this.silence();
    this.catchUp = true;
  }

  /** `span` is how much of a beat is left to schedule. */
  private beat(time: number, span = 1): void {
    const transport = Tone.getTransport();
    const tick = Math.round(transport.getTicksAtTime(time));
    this.host.arrive(tick, time);
    const absolute = (tick - this.origin) / transport.PPQ;
    if (absolute < 0) return;
    const lap = this.pass ? Infinity : this.lap();
    const beat = lap === Infinity ? absolute : absolute % lap;
    const seconds = 60 / transport.bpm.value;
    const tempo = this.catchUp ? this.tempo() : null;
    if (span === 1 && (this.metronome || this.pass)) this.tick(time, absolute);
    for (const track of this.tracks) {
      // The part being recorded over stays quiet so the performer hears only themselves.
      if (track.id === this.pass?.track) continue;
      for (const clip of track.clips) {
        const ahead = clip.start - beat;
        if (ahead >= 0 && ahead < span) this.start(track, clip, time + ahead * seconds, 0);
        else if (tempo && ahead < 0) {
          const skip = tempo.seconds(clip.start, beat);
          if (skip < clip.duration) this.start(track, clip, time, skip);
        }
      }
    }
    this.catchUp = false;
  }

  private start(track: AudioTrack, clip: AudioClip, time: number, skip: number): void {
    const context = Tone.getContext().rawContext as unknown as AudioContext;
    const edge = context.createGain();
    const source = this.voice(context, edge, clip, time, skip);
    if (!source) return;
    Tone.connect(edge as unknown as AudioNode, this.strip(track).gate);
    this.sources.add(source);
    source.onended = () => { this.sources.delete(source); edge.disconnect(); };
  }

  /** Schedule one clip into `output`. Playback and export share this, so they cannot drift apart. */
  private voice(context: BaseAudioContext, output: AudioNode, clip: AudioClip, time: number, skip: number): AudioBufferSourceNode | null {
    const take = this.takes.get(clip.take);
    const length = Math.min(clip.duration - skip, (take?.buffer.duration ?? 0) - clip.offset - skip);
    if (!take || length <= 0) return null;
    const source = context.createBufferSource();
    const fade = context.createGain();
    source.buffer = take.buffer;
    // Tiny fades keep cuts from clicking.
    fade.gain.setValueAtTime(0, time);
    fade.gain.linearRampToValueAtTime(1, time + FADE);
    fade.gain.setValueAtTime(1, Math.max(time + FADE, time + length - FADE));
    fade.gain.linearRampToValueAtTime(0, time + length);
    source.connect(fade);
    fade.connect(output);
    source.start(time, clip.offset + skip, length);
    return source;
  }

  // --- Metronome ---
  setMetronome(on: boolean): void { this.metronome = on; this.host.changed(); }

  private tick(time: number, beat: number): void {
    const shape = this.host.shape();
    const { sections, length } = layout(shape);
    const at = beat % length;
    const section = sections.find((item) => at >= item.start && at < item.start + item.beats);
    const meter = shape.sections.find((item) => item.id === section?.id)?.timeSignature ?? shape.timeSignature;
    this.playClick(time, Math.abs((at - (section?.start ?? 0)) % beatsPerBar(meter)) < 0.01);
  }

  private playClick(time: number, accent: boolean): void {
    // Straight to the speakers: a click must never end up in the mix.
    this.click ??= new Tone.Synth({ volume: -14, oscillator: { type: "square" }, envelope: { attack: 0.001, decay: 0.03, sustain: 0, release: 0.02 } }).toDestination();
    this.click.triggerAttackRelease(accent ? "C6" : "G5", 0.03, time);
  }

  countIn(first: number, bars: number): number {
    const shape = this.host.shape();
    const section = shape.sections.find((item) => item.id === shape.arrangement[this.host.sectionIndex()]);
    const beat = 60 / (section?.bpm ?? this.host.bpm());
    const perBar = beatsPerBar(section?.timeSignature ?? shape.timeSignature);
    const count = Math.round(bars * perBar);
    for (let i = 0; i < count; i++) this.playClick(first + i * beat, i % Math.round(perBar) === 0);
    return first + count * beat;
  }

  // --- Recording ---
  /** Opens run one at a time, so two requests can never leave a microphone on with nothing holding it. */
  openMicrophone(device = ""): Promise<Input> {
    const next = this.opening.then(async () => {
      if (this.pass) throw new Error("Stop recording before changing the microphone");
      if (this.input?.device === device) return this.input.handle;
      this.closeMicrophone();
      const handle: Input = await this.openInputFn(device || undefined, () => this.lost(handle));
      this.input = { device, handle };
      return handle;
    });
    this.opening = next.catch(() => undefined);
    return next;
  }

  private lost(handle: Input): void {
    if (this.input?.handle !== handle) return;
    this.monitorSeq++;
    this.monitoring = false;
    this.recordSeq++;
    this.startingTrack = null;
    if (this.pass) {
      // Stopping finishes the take first: what was captured before the dropout is kept.
      this.host.stop();
      this.onProblem("The microphone disconnected. Everything up to that point was kept.");
    } else {
      this.closeMicrophone();
      this.host.changed();
    }
  }

  closeMicrophone(): void {
    if (this.pass) return;
    this.input?.handle.close();
    this.input = null;
  }

  /** Hear the microphone through the speakers. The microphone stays open while this is on. */
  async setMonitor(on: boolean, device = ""): Promise<void> {
    const seq = ++this.monitorSeq;
    if (!on) {
      this.monitoring = false;
      this.input?.handle.monitor(false);
      this.closeMicrophone();
      this.host.changed();
      return;
    }
    this.monitoring = true;
    this.host.changed();
    let handle: Input;
    try {
      handle = await this.openMicrophone(device);
    } catch (error) {
      if (this.monitorSeq === seq) {
        this.monitoring = false;
        this.host.changed();
      }
      throw error;
    }
    if (!this.monitoring) {
      handle.monitor(false);
      if (this.input?.handle === handle) this.closeMicrophone();
      return;
    }
    if (this.monitorSeq !== seq) return;
    handle.monitor(true);
    this.host.changed();
  }

  level(): number { return this.input?.handle.level() ?? 0; }

  /** Count in, play the song and record onto a track until the song is stopped. */
  async record(id: string, options: { device?: string; countIn?: number } = {}): Promise<void> {
    if (this.pass || this.startingTrack !== null) throw new Error("Already recording");
    const track = this.tracks.find((item) => item.id === id);
    if (!track) throw new Error(`no recorded track "${id}"`);
    // A take can add two clips by splitting an old one. Refuse up front rather than drop an earlier take later.
    if (track.clips.length > MAX_CLIPS - 2) throw new Error("This track is full. Add another voice track and record there.");
    const generation = this.generation;
    const discardGeneration = this.discardGeneration;
    const seq = ++this.recordSeq;
    this.startingTrack = id;
    let input: Input;
    try {
      input = await this.openMicrophone(options.device);
    } catch (error) {
      if (this.recordSeq === seq && this.startingTrack === id) this.startingTrack = null;
      throw error;
    }
    const cancelled =
      this.recordSeq !== seq ||
      this.generation !== generation ||
      this.startingTrack !== id ||
      this.pass !== null;
    if (this.recordSeq === seq && this.startingTrack === id) this.startingTrack = null;
    if (cancelled) {
      if (!this.monitoring) {
        input.monitor(false);
        if (this.input?.handle === input) this.closeMicrophone();
      }
      return;
    }
    const currentTrack = this.tracks.find((item) => item.id === id);
    if (!currentTrack) {
      if (!this.monitoring) {
        input.monitor(false);
        if (this.input?.handle === input) this.closeMicrophone();
      }
      throw new Error(`no recorded track "${id}"`);
    }
    if (currentTrack.clips.length > MAX_CLIPS - 2) {
      if (!this.monitoring) {
        input.monitor(false);
        if (this.input?.handle === input) this.closeMicrophone();
      }
      throw new Error("This track is full. Add another voice track and record there.");
    }
    input.monitor(this.monitoring);
    if (this.host.playing()) this.host.stop();
    // The count-in leads to a bar line.
    this.host.align();
    input.record();
    const project = this.keeper?.project();
    const pass: Pass = {
      id: newId("take"), createdAt: Date.now(), project: project?.id ?? "", projectName: project?.name ?? "",
      track: id, trackName: currentTrack.name, start: this.host.cue(), musicStart: Infinity, generation, discardGeneration,
    };
    this.pass = pass;
    this.handled.add(pass.id);
    if (this.keeper) pass.timer = setInterval(() => this.keepPieces(pass), KEEP_EVERY_MS);
    try {
      const musicStart = await this.host.play(options.countIn ?? 1);
      // The microphone may have disconnected or recording may have been discarded while the song was starting.
      if (this.pass !== pass) {
        if (!this.pass && this.host.playing()) this.host.stop();
        return;
      }
      pass.musicStart = musicStart;
      // Without this the pieces kept so far could not be placed.
      this.keepPieces(pass, true);
    } catch (error) {
      if (this.pass !== pass) return;
      clearInterval(pass.timer);
      input.finish();
      this.pass = null;
      this.keeper?.forget(pass.id);
      if (!this.monitoring) this.closeMicrophone();
      throw error;
    }
    this.host.changed();
  }

  /**
   * Called with the finished clip so the caller can make it one undo step.
   * Resolves once the song that holds it is saved, or with false if that failed.
   */
  onRecorded: (id: string, apply: () => void) => void | Promise<boolean> = (_id, apply) => apply();
  onProblem: (message: string) => void = () => {};
  /** Stores the recording as it happens, so that quitting or a crash does not cost the take. */
  keeper: RecordingKeeper | null = null;

  /** Send what was captured since the last time. Small and off the audio thread, so the music never waits for it. */
  private keepPieces(pass: Pass, moved = false): void {
    if (!this.keeper || !this.input || pass.keeping === "off") return;
    const { blocks, sampleRate, inputLatency } = this.input.handle.drain();
    if (!blocks.length && !moved) return;
    const { generation: _generation, discardGeneration: _discardGeneration, timer: _timer, keeping: _keeping, ...about } = pass;
    this.keeper.write({ ...about, sampleRate, inputLatency, outputLatency: outputLatency() }, blocks).catch(() => {
      // The recording itself carries on; without every piece the stored copy is no use.
      if (pass.keeping === "off") return;
      pass.keeping = "off";
      this.onProblem("Could not keep a safety copy of this recording. Stop it before you close OmniSynth.");
    });
  }

  /** The window is closing, possibly in the middle of a take. */
  closing(): void { if (this.pass) this.keepPieces(this.pass); }

  /** Abort an active recording immediately without persisting unfinished pieces or saving a take (e.g. sign-out/eviction). */
  discardRecording(): void {
    const pass = this.pass;
    if (pass) {
      clearInterval(pass.timer);
      pass.keeping = "off";
      this.pass = null;
    }
    this.generation++;
    this.discardGeneration++;
    this.monitorSeq++;
    this.monitoring = false;
    this.recordSeq++;
    this.startingTrack = null;
    this.host.stop();
    this.input?.handle.monitor(false);
    this.input?.handle.finish();
    this.closeMicrophone();
    if (pass) this.keeper?.forget(pass.id);
    this.host.changed();
  }

  /** Discard any active recording (forgetting any persisted keeper pass) and purge all in-memory takes and pass IDs on studio sign-out/eviction. */
  purge(): void {
    this.discardRecording();
    this.takes.clear();
    this.unsaved.clear();
    this.missing.clear();
    this.handled.clear();
    this.load([]);
  }

  /** Whether this session already took care of a stored recording, or still is. */
  handles(id: string): boolean { return this.handled.has(id); }

  /** Turn a recording that was cut short into a take, where it would have been. False when it held nothing. */
  async recover(pass: UnfinishedPass, blocks: CapturedBlock[]): Promise<boolean> {
    if (!isValidUnfinishedPass(pass)) {
      if (pass && typeof pass === "object" && typeof (pass as { id?: unknown }).id === "string") {
        this.keeper?.forget((pass as { id: string }).id);
      }
      return false;
    }
    this.handled.add(pass.id);
    try { return await this.bringBack(pass, blocks); }
    catch (error) {
      // It is still stored, so the next time its song opens is another chance.
      this.handled.delete(pass.id);
      throw error;
    }
  }

  private async bringBack(pass: UnfinishedPass, blocks: CapturedBlock[]): Promise<boolean> {
    const generation = this.generation;
    const discardGeneration = this.discardGeneration;
    const firstFrame = firstValidFrame(blocks);
    const assembled = assemble(blocks, MAX_TAKE_SECONDS * pass.sampleRate);
    const existing = await readTake(pass.id).catch(() => undefined);
    if (discardGeneration !== this.discardGeneration) {
      this.handled.delete(pass.id);
      return false;
    }
    if (generation !== this.generation) {
      this.handled.delete(pass.id);
      this.keeper?.interrupted();
      return false;
    }
    const existingValid = isValidStoredTake(existing) ? existing : undefined;
    // Never overwrite a longer complete take already persisted in omnisynth-takes with partial recovery pieces.
    const preferExisting = Boolean(existingValid && existingValid.samples.length > assembled.length);
    const samples = preferExisting ? existingValid!.samples : assembled;
    const sampleRate = preferExisting ? existingValid!.sampleRate : pass.sampleRate;
    const start = firstFrame !== null ? firstFrame / pass.sampleRate : (preferExisting ? pass.musicStart : NaN);
    const capture = samples.length > 0 && Number.isFinite(start)
      ? { start, sampleRate, samples, inputLatency: pass.inputLatency, truncated: false }
      : undefined;
    if (this.tracks.some((track) => track.clips.some((clip) => clip.take === pass.id))) {
      // The song was saved with it, but closing may have come before the audio was.
      if (capture && !existingValid) await saveTake(takeOf(pass.id, capture));
      if (discardGeneration !== this.discardGeneration) {
        this.handled.delete(pass.id);
        return false;
      }
      if (generation !== this.generation) {
        this.handled.delete(pass.id);
        this.keeper?.interrupted();
        return false;
      }
      this.missing.delete(pass.id);
      await this.prepare();
      if (discardGeneration !== this.discardGeneration) {
        this.handled.delete(pass.id);
        return false;
      }
      if (generation !== this.generation) {
        this.handled.delete(pass.id);
        this.keeper?.interrupted();
        return false;
      }
      this.keeper?.forget(pass.id);
      return false;
    }
    if (!capture) { this.keeper?.forget(pass.id); return false; }
    return this.settle({ ...pass, generation, discardGeneration }, capture, pass.outputLatency, true);
  }

  private async finish(): Promise<void> {
    const pass = this.pass;
    if (pass) {
      clearInterval(pass.timer);
      this.keepPieces(pass);
    }
    this.pass = null;
    const capture = this.input?.handle.finish();
    // The microphone is only on while it is being used.
    if (!this.monitoring) this.closeMicrophone();
    this.host.changed();
    if (!pass) return;
    if (!capture) { this.keeper?.forget(pass.id); return; }
    if (capture.truncated) this.onProblem("This take reached the 15-minute limit. The rest was not recorded.");
    try { await this.settle(pass, capture, outputLatency()); }
    catch (error) { this.onProblem(`The take could not be added to the song. ${this.keeper ? "OmniSynth tries again the next time the song opens. " : ""}${errorMessage(error)}`); this.handled.delete(pass.id); }
  }

  /** Save a take and put it in the song. */
  private async settle(pass: Pick<Pass, "id" | "track" | "trackName" | "start" | "musicStart" | "generation" | "discardGeneration">, capture: Capture, latency: number, recovered = false): Promise<boolean> {
    const placed = alignTake({
      captureStart: capture.start, musicStart: pass.musicStart, startBeat: pass.start, tempo: this.tempo(),
      outputLatency: latency, inputLatency: capture.inputLatency,
      length: capture.samples.length / capture.sampleRate,
    });
    if (!placed) {
      this.keeper?.forget(pass.id);
      if (!recovered) this.onProblem("Stopped before the song began, so nothing was recorded.");
      return false;
    }
    if (pass.discardGeneration !== this.discardGeneration) {
      this.handled.delete(pass.id);
      return false;
    }
    if (pass.generation !== this.generation) {
      if (!this.keeper) {
        this.onProblem("The song changed while recording, so the take was not added to it.");
        return false;
      }
      this.handled.delete(pass.id);
      this.onProblem("The song changed while recording. The take will be there when you open that song again.");
      this.keeper.interrupted();
      return false;
    }
    const take = takeOf(pass.id, capture);
    this.keep(take);
    let stored = true;
    try { await saveTake(take); }
    catch {
      stored = false;
      if (pass.discardGeneration !== this.discardGeneration) {
        const referenced = this.tracks.some((t) => t.clips.some((c) => c.take === take.id));
        if (!referenced) {
          this.takes.delete(take.id);
          this.unsaved.delete(take.id);
        }
        this.handled.delete(pass.id);
        return false;
      }
      if (pass.generation === this.generation) {
        const unsavedBytes = () => {
          let total = 0;
          for (const id of this.unsaved) {
            const entry = this.takes.get(id);
            if (entry) total += entry.samples.byteLength * 3; // Int16Array + decoded Float32 AudioBuffer
          }
          return total;
        };
        const newBytes = take.samples.byteLength * 3;
        while (this.unsaved.size >= MAX_UNSAVED_TAKES || (this.unsaved.size > 0 && unsavedBytes() + newBytes > MAX_UNSAVED_TAKE_BYTES)) {
          const oldest = this.unsaved.values().next().value;
          if (oldest === undefined) break;
          this.unsaved.delete(oldest);
          const referenced = this.tracks.some((t) => t.clips.some((c) => c.take === oldest));
          if (!referenced) this.takes.delete(oldest);
        }
        this.unsaved.add(take.id);
        this.onProblem("This take could not be saved to disk. It will be lost when OmniSynth closes.");
      }
    }
    let added = false;
    let saved: boolean | void = false;
    const clip = { id: newId("clip"), take: take.id, ...placed };
    if (pass.generation === this.generation && pass.discardGeneration === this.discardGeneration) {
      saved = await this.onRecorded(pass.track, () => {
        // Re-check generation in case onRecorded deferred execution past a project switch/undo/sign-out.
        if (pass.generation !== this.generation || pass.discardGeneration !== this.discardGeneration) return;
        // Read the track again: it may have been edited while the take was being saved.
        let track = this.tracks.find((item) => item.id === pass.track);
        if (!track && recovered) track = this.add(pass.trackName, pass.track);
        // Deleted meanwhile. The stored copy brings the track back with the take.
        if (!track) return;
        this.update(track.id, { clips: placeClip(track.clips, clip, this.tempo()) });
        added = true;
      });
    }
    if (added) { if (stored && saved !== false) this.keeper?.forget(pass.id); return true; }
    if (pass.generation !== this.generation || pass.discardGeneration !== this.discardGeneration) {
      const referenced = this.tracks.some((t) => t.clips.some((c) => c.take === take.id));
      if (!referenced) {
        this.takes.delete(take.id);
        this.unsaved.delete(take.id);
      }
    }
    if (pass.discardGeneration !== this.discardGeneration) {
      this.handled.delete(pass.id);
      return false;
    }
    if (!this.keeper) { this.onProblem("The song changed while recording, so the take was not added to it."); return false; }
    // The stored copy goes back into its song the next time that is open, which may be right now.
    this.handled.delete(pass.id);
    this.onProblem("The song changed while recording. The take will be there when you open that song again.");
    this.keeper.interrupted();
    return false;
  }
}
