import { AudioDeck, type DeckState } from "./audio-deck";
import { beatsPerBar, layout, PLAY_DELAY_SECONDS, type AudioTrack, type SongShape } from "../../shared/audio-track";
import { barsIn, barStart, fitLoop, placeAt, type Loop, type Place } from "../../shared/transport";
import * as Tone from "tone";
import { parseMaster, type MasterSettings } from "../../shared/mastering.ts";
import { defaultTuning, isDefaultTuning, parseTuning, pitchResolver, type PitchResolver, type Tuning } from "../../shared/tuning.ts";
import { createPeakLimiterNode, loadPeakLimiter } from "./limiter";
import { isRecordedSound, loadPlayed, loadRecording, RecordingSynth, StudioExportBudgetError, type PlayedNote } from "./recordings";
import { restEffect, setResting, wakeSignal } from "./resting";
import { StereoPan } from "./stereo-pan";
import { FX_TYPES, MAX_FX_PER_CHAIN, fxType, isBypassed, movedFxPath, planFxEdit, type FxEdit, type FxPlan, type FxSetting } from "./fx";
import { DRUM_INSTRUMENTS, INSTRUMENT_PRESETS, MEMBRANE_INSTRUMENTS, MONO_TYPES, type EffectConfig, type Patch, type SynthType } from "./presets";
import { MAX_EXPANDED_STEPS, STEPS_PER_BAR, expandToBars, isValidMeter, meterOrThrow, parseSteps, stepFires, stepsPerBar, type Pattern, type Step, type Subdivision } from "./patterns";
import { ModMatrix, type Automation, type Modulation, type ParamHandle } from "./modulation";
import { MAX_EVOLUTION_STEP_BUDGET, applyOp, constrain, parseRules, type EvolveContext, type EvolveRule, type EvolutionStepBudget } from "./evolution";

/**
 * The OmniSynth audio engine: Tone.js transport, tracks (step-sequenced
 * instruments with their own FX chains), master bus FX, sections with their
 * own time signature / tempo, an addressable parameter graph, a mod matrix,
 * bar-synced automation and the evolution engine. UI and agent tools both
 * talk to this class only.
 */

export interface TrackConfig {
  id: string;
  name: string;
  instrument: string;
  /** dB, -60..6 */
  volume: number;
  pan?: number;
  pattern: Pattern;
  /** Track-level FX chain (after the patch's own effects). */
  fx?: EffectConfig[];
  /** This track's version of its patch's effects, once one has been changed here. */
  patchFx?: EffectConfig[];
}

export interface Section {
  id: string;
  name: string;
  bars: number;
  /** Optional per-section meter and tempo; falls back to the song's. */
  timeSignature?: [number, number];
  bpm?: number;
  /** Per-track pattern override for this section (trackId -> steps). */
  trackPatterns: Record<string, Step[]>;
}

type SynthNode = Tone.ToneAudioNode & {
  triggerAttackRelease?: (...args: unknown[]) => unknown;
  get?: () => Record<string, unknown>;
  set?: (opts: Record<string, unknown>) => unknown;
  portamento?: number;
};

interface Track {
  config: TrackConfig;
  synth: SynthNode;
  /** Patch effects followed by track effects. */
  effects: Tone.ToneAudioNode[];
  /** Aggregate effect/reverb resource usage for this track (patch + track FX). */
  fxBudget: FxResourceUsage;
  /** Runtime node per entry of the addressable chain (<track>.fx.<i>); null where an unknown effect was skipped. */
  fxSlots: (Tone.ToneAudioNode | null)[];
  /** How many entries of the addressable chain come from the patch. */
  patchFxCount: number;
  panner: StereoPan;
  channel: Tone.Volume;
  meter: Tone.Meter;
  playbackError: string | null;
  loop: Tone.Loop;
  current: Pattern;
  /** Pattern the track was created with (evolution seed / reset). */
  seed: Step[];
  muted: boolean;
  solo: boolean;
  stepIndex: number;
  /** Transport tick of the step this loop has not played yet. */
  nextTick?: number;
  rules: EvolveRule[];
  isDrum: boolean;
  isMembrane: boolean;
  isMetal: boolean;
  isNoise: boolean;
}

export interface TrackState {
  isDrum: boolean;
  id: string;
  name: string;
  instrument: string;
  volume: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  pattern: Pattern;
  stepCount: number;
  /** Addressable chain (<track>.fx.<index>): the patch's effects, then the track's own. */
  fx: EffectConfig[];
  /** The track's own effects only: what setTrackFx replaces (round-trips; fx would duplicate the patch's). */
  trackFx: EffectConfig[];
  /** Where the track's own effects start in `fx`. */
  patchFxCount: number;
  rules: EvolveRule[];
  modCount: number;
}

export interface SongState extends DeckState {
  bpm: number;
  timeSignature: [number, number];
  key: string;
  scale: string;
  tuning: Tuning;
  isPlaying: boolean;
  /** Bars that repeat while the song plays. Never part of an export. */
  loop: Loop | null;
  /** dB; 0 is the level every song starts at. */
  masterVolume: number;
  tracks: TrackState[];
  sections: Array<{ id: string; name: string; bars: number; timeSignature?: [number, number]; bpm?: number; trackIds: string[] }>;
  arrangement: string[];
  currentSectionIndex: number;
  currentSection: string | null;
  currentBar: number;
  totalBars: number;
  customPatches: Array<{ id: string; type: SynthType; effects: EffectConfig[] }>;
  masterFx: EffectConfig[];
  modulations: Modulation[];
  automations: Automation[];
  macros: Record<string, number>;
}

export interface SongFile {
  version: 3;
  name?: string;
  timestamp: number;
  bpm: number;
  timeSignature: [number, number];
  key: string;
  scale: string;
  /** Absent in standard tuning (12-TET, A4 = 440 Hz), as in every song saved before tunings existed. */
  tuning?: Tuning;
  tracks: Array<TrackConfig & { muted?: boolean; solo?: boolean; rules?: EvolveRule[]; seed?: Step[] }>;
  sections: Section[];
  arrangement: string[];
  customPatches: Array<Patch & { id: string }>;
  masterFx?: EffectConfig[];
  /** dB. Absent at 0, as in every song saved before the master fader existed. */
  masterVolume?: number;
  modulations?: Modulation[];
  automations?: Automation[];
  macros?: Record<string, number>;
  visuals?: string;
  /** Recorded tracks. The audio itself stays on the computer that recorded it. */
  audioTracks?: AudioTrack[];
  /** How the finished song should sound. Absent until someone asks for something. */
  mastering?: MasterSettings;
}

/** One effect as a person or the producer sees it. */
export interface FxView {
  index: number;
  type: string;
  label: string;
  from: "instrument" | "track" | "master";
  bypassed: boolean;
  settings: Array<{ name: string; value: number | string; options?: readonly (string | number)[] } & Partial<Omit<FxSetting, "value">>>;
  /** Ids of modulations and automations moving one of its settings. */
  movedBy: string[];
}

/** What an effects chain hangs between, so tracks and the master share one implementation. */
interface FxHost {
  configs: EffectConfig[];
  nodes: (Tone.ToneAudioNode | null)[];
  own: number;
  original: EffectConfig[];
  head: Tone.ToneAudioNode;
  tail: Tone.ToneAudioNode;
  synthType?: SynthType;
}

/** The effects the sound passes through. A bypassed one is left out entirely, so it costs nothing. */
function inline(configs: readonly EffectConfig[], nodes: readonly (Tone.ToneAudioNode | null)[]): Tone.ToneAudioNode[] {
  return nodes.filter((node, i): node is Tone.ToneAudioNode => node !== null && !isBypassed(configs[i]));
}

/** The effects a track's instrument brings, or the track's own version of them. */
function patchEffects(config: Pick<TrackConfig, "instrument" | "patchFx">): EffectConfig[] {
  return config.patchFx ?? (Object.hasOwn(INSTRUMENT_PRESETS, config.instrument) ? INSTRUMENT_PRESETS[config.instrument].effects : undefined) ?? [];
}

export interface EvolveEvent {
  trackId: string;
  ruleId: string;
  ops: string[];
  bar: number;
}

type Listener<T> = (payload: T) => void;

const PARAM_RANGES: Record<string, [number, number]> = {
  frequency: [20, 20000],
  baseFrequency: [20, 8000],
  Q: [0.1, 24],
  wet: [0, 1],
  feedback: [0, 0.95],
  volume: [-60, 6],
  pan: [-1, 1],
  detune: [-2400, 2400],
  distortion: [0, 1],
  depth: [0, 1],
  bits: [1, 16],
  delayTime: [0, 2],
  harmonicity: [0.1, 16],
  modulationIndex: [0, 100],
  decay: [0.01, 30],
  threshold: [-60, 0],
  ratio: [1, 20],
  knee: [0, 40],
  low: [-24, 24],
  mid: [-24, 24],
  high: [-24, 24],
  attack: [0.001, 8],
  sustain: [0, 1],
  release: [0.001, 12],
  portamento: [0, 1],
  resonance: [50, 8000],
  octaves: [0, 8],
  pitchDecay: [0.001, 1],
  spread: [0, 100],
  count: [1, 8],
  dampening: [100, 10000],
  attackNoise: [0.1, 20],
  bpm: [40, 300],
  gain: [0, 2],
  maxPolyphony: [1, 32],
  order: [1, 100],
  windowSize: [0.03, 0.1],
  roomSize: [0, 0.99],
  pitch: [-48, 48],
  sensitivity: [-40, 0],
  smoothing: [0.001, 1],
  lowFrequency: [20, 5000],
  highFrequency: [500, 20000],
  width: [0, 1],
};

const INTEGER_PARAMS = new Set(["order", "bits", "count", "maxPolyphony"]);

function isReverbNode(node: unknown): boolean {
  return Boolean(node && typeof node === "object" && (node instanceof Tone.Reverb || (node as { name?: unknown }).name === "Reverb"));
}

function isChebyshevNode(node: unknown): boolean {
  return Boolean(node && typeof node === "object" && (node instanceof Tone.Chebyshev || (node as { name?: unknown }).name === "Chebyshev"));
}

function isChorusNode(node: unknown): boolean {
  return Boolean(node && typeof node === "object" && (node instanceof Tone.Chorus || (node as { name?: unknown }).name === "Chorus"));
}

function isTremoloNode(node: unknown): boolean {
  return Boolean(node && typeof node === "object" && (node instanceof Tone.Tremolo || (node as { name?: unknown }).name === "Tremolo"));
}

function isFreeverbNode(node: unknown): boolean {
  return Boolean(node && typeof node === "object" && (node instanceof Tone.Freeverb || (node as { name?: unknown }).name === "Freeverb"));
}

function isPluckSynthNode(node: unknown): boolean {
  return Boolean(node && typeof node === "object" && (node instanceof Tone.PluckSynth || (node as { name?: unknown }).name === "PluckSynth"));
}

function isGateNode(node: unknown): boolean {
  return Boolean(node && typeof node === "object" && (node instanceof Tone.Gate || (node as { name?: unknown }).name === "Gate"));
}

function isAutoWahNode(node: unknown): boolean {
  return Boolean(node && typeof node === "object" && (node instanceof Tone.AutoWah || (node as { name?: unknown }).name === "AutoWah"));
}

function isDistortionNode(node: unknown): boolean {
  return Boolean(node && typeof node === "object" && (node instanceof Tone.Distortion || (node as { name?: unknown }).name === "Distortion"));
}

const SWEEPING = new Set(["Chorus", "Phaser", "Tremolo", "Vibrato", "AutoFilter", "AutoPanner"]);

function rangeFor(name: string, node?: unknown): [number, number] {
  const nodeName = node && typeof node === "object" && typeof (node as { name?: unknown }).name === "string" ? (node as { name: string }).name : "";
  if (name === "resonance" && (nodeName === "PluckSynth" || nodeName === "LowpassCombFilter" || node instanceof Tone.PluckSynth)) {
    return [0, 0.99];
  }
  if (nodeName === "Compressor" || node instanceof Tone.Compressor) {
    if (name === "attack") return [0, 1];
    if (name === "release") return [0.01, 5];
  }
  if (name === "delayTime" && (nodeName === "Chorus" || node instanceof Tone.Chorus)) {
    return [2, 20];
  }
  if (name === "threshold" && (nodeName === "Gate" || node instanceof Tone.Gate)) {
    return [-100, 0];
  }
  return Object.hasOwn(PARAM_RANGES, name) ? PARAM_RANGES[name] : [0, 1];
}

/** Upper bound on section length, so a resize can't expand patterns without limit. */
export const MAX_SECTION_BARS = 256;
const MAX_TRACKS = 64;
const MAX_SECTIONS = 128;
const OUTPUT_WAIT_MS = 1500;
const MAX_ARRANGEMENT = 512;
const MAX_CUSTOM_PATCHES = 128;
/** Engine-wide cap on live Tone effect nodes across all tracks and master bus. */
export const MAX_TOTAL_EFFECTS = 192;
/**
 * A compressor made while audio is already running holds back the first sound it
 * hears, which took the punch out of a song's first kick. Half a second at
 * -120 dB settles it before anything plays.
 */
function wake<T extends Tone.ToneAudioNode>(node: T): T {
  const context = Tone.getContext();
  if (context.isOffline) return node;
  const signal = context.createConstantSource();
  signal.offset.value = 1e-6;
  Tone.connect(signal, node);
  signal.onended = () => signal.disconnect();
  signal.start();
  signal.stop(context.currentTime + 0.5);
  return node;
}

/** Engine-wide cap on live Tone.Reverb nodes (each spawns an OfflineAudioContext IR render). */
export const MAX_TOTAL_REVERBS = 16;
/** Engine-wide cap on cumulative Tone.Reverb (decay + preDelay) IR seconds across all live reverbs. */
export const MAX_TOTAL_REVERB_SECONDS = 96;
/** Engine-wide cap on live Tone AudioWorkletNode instances (Freeverb=8, BitCrusher=1, PluckSynth=1). */
export const MAX_TOTAL_WORKLETS = 64;
/** Engine-wide cap on total expanded section-pattern steps across all sections and tracks. */
export const MAX_TOTAL_SECTION_STEPS = 524_288;
/** Maximum evolution operations executed across all tracks on a single bar boundary. */
export const MAX_EVOLUTION_OPS_PER_BAR = 256;
export const MAX_EVOLUTION_STEPS_PER_SECOND = MAX_EVOLUTION_STEP_BUDGET;
export const MAX_OFFLINE_EVOLUTION_STEP_BUDGET = 8_388_608;
const MAX_MODULATIONS = 128;
const MAX_AUTOMATIONS = 128;
const MAX_MACROS = 128;

export interface FxResourceUsage {
  effects: number;
  reverbs: number;
  reverbSeconds: number;
  worklets: number;
}

const SUPPORTED_EFFECT_TYPES = new Set([
  "reverb",
  "delay",
  "feedbackdelay",
  "pingpong",
  "chorus",
  "distortion",
  "chebyshev",
  "saturation",
  "phaser",
  "tremolo",
  "vibrato",
  "bitcrusher",
  "autofilter",
  "autopanner",
  "autowah",
  "freeverb",
  "stereowidener",
  "pitchshift",
  "eq",
  "eq3",
  "compressor",
  "limiter",
  "gate",
  "filter",
  "gain",
]);

/** Compute live Tone effect node, Reverb IR duration, and AudioWorkletNode budget consumed by an effect chain (plus optional synth type). */
export function fxResourceUsage(chain: readonly EffectConfig[] | undefined, synthType?: SynthType): FxResourceUsage {
  let effects = 0;
  let reverbs = 0;
  let reverbSeconds = 0;
  let worklets = synthType === "PluckSynth" ? 1 : 0;
  if (!Array.isArray(chain)) return { effects, reverbs, reverbSeconds, worklets };
  for (const fx of chain) {
    if (!fx || typeof fx !== "object" || typeof fx.type !== "string") continue;
    const type = fx.type.trim().toLowerCase();
    if (!SUPPORTED_EFFECT_TYPES.has(type)) continue;
    effects++;
    if (type === "reverb") {
      reverbs++;
      reverbSeconds += clampFinite(fx.decay, 2.5, 0.01, 30) + clampFinite(fx.preDelay, 0.01, 0, 2);
    } else if (type === "freeverb") {
      // Tone.Freeverb instantiates 8 LowpassCombFilter -> 8 FeedbackCombFilter AudioWorkletNodes.
      worklets += 8;
    } else if (type === "bitcrusher") {
      worklets += 1;
    }
  }
  return { effects, reverbs, reverbSeconds, worklets };
}

const UNSAFE_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

/** Internal Tone/WebAudio graph properties that must never be traversed or mutated via options or parameter paths. */
const BLOCKED_PARAM_SEGMENTS = new Set([
  "context",
  "rawContext",
  "destination",
  "transport",
  "draw",
  "listener",
  "input",
  "output",
  "onsilence",
  "curve",
  "worklet",
  "disposed",
  "channelCount",
  "channelCountMode",
  "channelInterpretation",
  "numberOfInputs",
  "numberOfOutputs",
  "partialCount",
  "partials",
  "phase",
  "rolloff",
  "exponent",
  "modulationType",
  "baseType",
  "carrierType",
  "maxDelay",
  "lookAhead",
  "blockTime",
  "sampleTime",
  "state",
  "loaded",
  "name",
  "voice",
]);

const BLOCKED_OPTION_KEYS = new Set([
  "context",
  "rawContext",
  "destination",
  "transport",
  "draw",
  "listener",
  "onsilence",
  "voice",
  "worklet",
]);

export const MAX_OSCILLATOR_PARTIALS = 64;
const OSCILLATOR_PARTIAL_TYPE_RE = /^((?:fat|am|fm)?(?:sine|square|sawtooth|triangle))(\d+)$/i;
const SAFE_TONE_TIME_OR_RATE_RE = /^(?:\d+(?:\.\d+)?(?:n\.?|t|m|s|hz|i)?|\d+:\d+(?::\d+(?:\.\d+)?)?)$/i;

/** Clamp Tone.js harmonic-count suffixes on oscillator type strings (e.g. `sawtooth99999999` -> `sawtooth64`). */
export function sanitizeOscillatorType(raw: string): string {
  const m = OSCILLATOR_PARTIAL_TYPE_RE.exec(raw.trim());
  if (!m) return raw;
  const count = Number(m[2]);
  const base = m[1].toLowerCase();
  if (!Number.isFinite(count) || count <= 0) return base;
  return `${base}${Math.min(MAX_OSCILLATOR_PARTIALS, Math.trunc(count))}`;
}

/**
 * Validate and clamp a Tone effect time (seconds) or LFO rate (Hz), handling both numbers
 * and tempo-synced musical strings (e.g. `"8n"`, `"4n."`, `"2m"`, `"2hz"`). Out-of-range
 * strings are clamped to `[minNum, maxNum]` rather than passed through unchecked.
 */
export function resolveClampedEffectTimeOrRate(
  v: unknown,
  fallback: string,
  minNum: number,
  maxNum: number,
  kind: "time" | "rate",
): string | number {
  if (typeof v === "number" && Number.isFinite(v)) return Math.max(minNum, Math.min(maxNum, v));
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed.length > 0 && trimmed.length <= 16 && SAFE_TONE_TIME_OR_RATE_RE.test(trimmed)) {
      try {
        let numeric: number;
        if (kind === "time") {
          numeric = Tone.Time(trimmed).toSeconds();
        } else if (/hz$/i.test(trimmed)) {
          numeric = Number(trimmed.slice(0, -2));
        } else if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
          numeric = Number(trimmed);
        } else {
          const sec = Tone.Time(trimmed).toSeconds();
          numeric = sec > 0 ? 1 / sec : Number.NaN;
        }
        if (Number.isFinite(numeric)) {
          if (numeric < minNum || numeric > maxNum) {
            return Math.max(minNum, Math.min(maxNum, numeric));
          }
          return trimmed;
        }
      } catch {
        /* fall back to safe default */
      }
    }
  }
  return fallback;
}

const FILTER_TYPES = new Set<BiquadFilterType>(["lowpass", "highpass", "bandpass", "lowshelf", "highshelf", "notch", "allpass", "peaking"]);
const FILTER_ROLLOFFS = new Set([-12, -24, -48, -96]);

/** Explicit Tone synth constructor allowlist: never look up arbitrary classes (e.g. Player/Sampler/UserMedia) on Tone. */
const SYNTH_CONSTRUCTORS: Record<Exclude<SynthType, "Recording">, new (opts?: never) => Tone.ToneAudioNode> = {
  Synth: Tone.Synth as unknown as new (opts?: never) => Tone.ToneAudioNode,
  FMSynth: Tone.FMSynth as unknown as new (opts?: never) => Tone.ToneAudioNode,
  AMSynth: Tone.AMSynth as unknown as new (opts?: never) => Tone.ToneAudioNode,
  MonoSynth: Tone.MonoSynth as unknown as new (opts?: never) => Tone.ToneAudioNode,
  DuoSynth: Tone.DuoSynth as unknown as new (opts?: never) => Tone.ToneAudioNode,
  MetalSynth: Tone.MetalSynth as unknown as new (opts?: never) => Tone.ToneAudioNode,
  MembraneSynth: Tone.MembraneSynth as unknown as new (opts?: never) => Tone.ToneAudioNode,
  PluckSynth: Tone.PluckSynth as unknown as new (opts?: never) => Tone.ToneAudioNode,
  NoiseSynth: Tone.NoiseSynth as unknown as new (opts?: never) => Tone.ToneAudioNode,
};

export function isAllowedSynthType(type: unknown): type is Exclude<SynthType, "Recording"> {
  return typeof type === "string" && Object.hasOwn(SYNTH_CONSTRUCTORS, type);
}

export function isSafeEngineKey(key: unknown): key is string {
  return typeof key === "string" && key.length > 0 && key.length <= 128 && !UNSAFE_KEYS.has(key);
}

export function isSafeParamSegment(seg: string): boolean {
  return seg.length > 0 && seg.length <= 64 && !UNSAFE_KEYS.has(seg) && !BLOCKED_PARAM_SEGMENTS.has(seg) && !seg.startsWith("_");
}

function clampFinite(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * Resolve a synth/envelope option time (number or Tone notation string) to a bounded
 * numeric duration in seconds so subsequent transport BPM changes cannot cause it to
 * exceed its cap.
 */
function clampOptionTimeSeconds(v: unknown, fallback: number, min: number, max: number): number {
  if (typeof v === "number" && Number.isFinite(v)) return Math.max(min, Math.min(max, v));
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed.length > 0 && trimmed.length <= 16 && SAFE_TONE_TIME_OR_RATE_RE.test(trimmed)) {
      try {
        const seconds = Tone.Time(trimmed).toSeconds();
        if (Number.isFinite(seconds)) return Math.max(min, Math.min(max, seconds));
      } catch {
        /* fall back to safe numeric default */
      }
    }
  }
  return fallback;
}

function sanitizePlainValue(value: unknown, depth: number, synthType?: SynthType): unknown {
  if (depth > 4) return undefined;
  if (typeof value === "string") return value.slice(0, 256);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value.slice(0, 64)) {
      const clean = sanitizePlainValue(item, depth + 1, synthType);
      if (clean !== undefined) out.push(clean);
    }
    return out;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (count >= 64) break;
      if (!k || k.length > 64 || UNSAFE_KEYS.has(k) || BLOCKED_OPTION_KEYS.has(k) || k.startsWith("_")) continue;
      const clean = sanitizePlainValue(v, depth + 1, synthType);
      if (clean === undefined) continue;
      // Deliberately clamp voice/oscillator/envelope allocation keys at any nesting depth.
      // Never fall through on type mismatch (e.g. numeric strings or 1-element arrays like
      // `count: "500000"` or `partialCount: "50000000"`), because Tone.js coerces them.
      if (k === "count") {
        if (typeof clean === "number") out[k] = Math.max(1, Math.min(8, Math.round(clean)));
      } else if (k === "spread") {
        if (typeof clean === "number") out[k] = Math.max(0, Math.min(100, clean));
      } else if (k === "maxPolyphony") {
        if (typeof clean === "number") out[k] = Math.max(1, Math.min(32, Math.round(clean)));
      } else if (k === "partialCount") {
        if (typeof clean === "number") out[k] = Math.max(0, Math.min(MAX_OSCILLATOR_PARTIALS, Math.round(clean)));
      } else if (k === "type" || k === "modulationType" || k === "baseType" || k === "carrierType") {
        if (typeof clean === "string") out[k] = sanitizeOscillatorType(clean);
      } else if (k === "rolloff") {
        if (typeof clean === "number" && FILTER_ROLLOFFS.has(clean)) out[k] = clean;
      } else if (k === "maxDelay") {
        if (typeof clean === "number") out[k] = Math.max(0, Math.min(2, clean));
      } else if (k === "attackNoise") {
        if (typeof clean === "number") out[k] = Math.max(0.1, Math.min(20, clean));
      } else if (k === "dampening") {
        if (typeof clean === "number") out[k] = Math.max(20, Math.min(20000, clean));
      } else if (k === "resonance") {
        // PluckSynth uses LowpassCombFilter feedback gain (NormalRange 0..1); MetalSynth uses Hz (0..8000).
        if (typeof clean === "number") out[k] = Math.max(0, Math.min(synthType === "PluckSynth" ? 0.99 : 8000, clean));
      } else if (k === "harmonicity") {
        if (typeof clean === "number") out[k] = Math.max(0.1, Math.min(16, clean));
      } else if (k === "modulationIndex") {
        if (typeof clean === "number") out[k] = Math.max(0, Math.min(100, clean));
      } else if (k === "portamento") {
        if (typeof clean === "number" || typeof clean === "string") out[k] = clampOptionTimeSeconds(clean, 0, 0, 1);
      } else if (k === "octaves") {
        if (typeof clean === "number") out[k] = Math.max(0, Math.min(8, clean));
      } else if (k === "pitchDecay") {
        if (typeof clean === "number" || typeof clean === "string") out[k] = clampOptionTimeSeconds(clean, 0.05, 0.001, 1);
      } else if (k === "attack") {
        if (typeof clean === "number" || typeof clean === "string") out[k] = clampOptionTimeSeconds(clean, 0.01, 0.001, 8);
      } else if (k === "decay") {
        if (typeof clean === "number" || typeof clean === "string") out[k] = clampOptionTimeSeconds(clean, 0.2, 0, 30);
      } else if (k === "sustain") {
        if (typeof clean === "number") out[k] = Math.max(0, Math.min(1, clean));
      } else if (k === "release") {
        if (typeof clean === "number" || typeof clean === "string") out[k] = clampOptionTimeSeconds(clean, 0.3, 0.001, 12);
      } else if (k === "fadeIn" || k === "fadeOut") {
        if (typeof clean === "number" || typeof clean === "string") out[k] = clampOptionTimeSeconds(clean, 0, 0, 10);
      } else if (k === "playbackRate") {
        if (typeof clean === "number") out[k] = Math.max(0.01, Math.min(16, clean));
      } else if (k === "Q") {
        if (typeof clean === "number") out[k] = Math.max(0.1, Math.min(24, clean));
      } else {
        out[k] = clean;
      }
      count++;
    }
    // Tone.Oscillator constructs `this._type = this.baseType + options.partialCount` using
    // `this._type.replace(this.partialCount.toString(), "")`, and `set baseType(v)` computes
    // `v + this.partialCount`. Prevent digit concatenation (e.g. "sine64" + 63 -> "sine6463"
    // or `type: "sine64", baseType: "square64"` -> "square6464").
    const typePartialMatch = typeof out.type === "string" ? OSCILLATOR_PARTIAL_TYPE_RE.exec(out.type.trim()) : null;
    const hasActivePartialCount =
      (typeof out.partialCount === "number" && out.partialCount > 0) ||
      (Array.isArray(out.partials) && out.partials.length > 0) ||
      (typePartialMatch !== null && Number(typePartialMatch[2]) > 0);
    if (typeof out.partialCount === "number" && out.partialCount > 0) {
      for (const typeKey of ["type", "modulationType", "carrierType"] as const) {
        if (typeof out[typeKey] === "string") {
          const m = OSCILLATOR_PARTIAL_TYPE_RE.exec((out[typeKey] as string).trim());
          if (m && Number(m[2]) !== out.partialCount) {
            out[typeKey] = `${m[1].toLowerCase()}${out.partialCount}`;
          }
        }
      }
    }
    if (hasActivePartialCount && typeof out.baseType === "string") {
      const m = OSCILLATOR_PARTIAL_TYPE_RE.exec(out.baseType.trim());
      if (m) out.baseType = m[1].toLowerCase();
    }
    return out;
  }
  return undefined;
}

function sanitizePlainOptions(value: unknown, synthType?: SynthType): Record<string, unknown> {
  const clean = sanitizePlainValue(value, 0, synthType);
  return clean && typeof clean === "object" && !Array.isArray(clean) ? (clean as Record<string, unknown>) : {};
}

export function sanitizeFxList(input: unknown): EffectConfig[] {
  if (!Array.isArray(input)) return [];
  const out: EffectConfig[] = [];
  for (const item of input.slice(0, MAX_FX_PER_CHAIN)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      out.push({ type: "__invalid__" } as EffectConfig);
      continue;
    }
    const raw = item as Record<string, unknown>;
    if (typeof raw.type !== "string" || !raw.type.trim()) {
      out.push({ type: "__invalid__" } as EffectConfig);
      continue;
    }
    const clean = sanitizePlainOptions(raw);
    clean.type = raw.type.trim().slice(0, 64);
    out.push(clean as EffectConfig);
  }
  return out;
}

const subdivisionTicks = (subdivision: Subdivision): number => Math.round(Tone.Time(subdivision).toTicks());

/** Output level of a new song. The master fader's 0 dB. */
const MASTER_GAIN = 0.8;
const MAX_MASTER_GAIN = 1.5;

export class AudioEngine {
  /** Pre-shrink section patterns by `${sectionId}\u0000${trackId}`, restored on regrow. */
  private sectionSources = new Map<string, Step[]>();
  private parameterEdits = new Map<string, number>();
  readonly tracks = new Map<string, Track>();
  readonly sections = new Map<string, Section>();
  arrangement: string[] = [];
  /** Export only: playback does not use it. */
  mastering: MasterSettings | null = null;
  currentSectionIndex = 0;
  currentBar = 0;
  /** Notes an offline render refused for lack of audio memory, by track. The song file did nothing wrong, so an export must not hide them. */
  readonly lostNotes = new Map<string, number>();
  totalBars = 0;
  isPlaying = false;
  bpm = 120;
  /** True in an export of a song that never moves a delay time. */
  private delaysStay = false;
  timeSignature: [number, number] = [4, 4];
  key = "C";
  scale = "minor";
  tuning: Tuning = defaultTuning();

  /** Beats into the current bar at which playback starts; set by pausing. */
  private cueOffset = 0;
  /** Times the arrangement has come round, for recordings longer than it. */
  private lap = 0;
  private loopRange: Loop | null = null;
  /** A section or the loop is about to end: the first part to play at or after `tick` moves every part to `bar`, or to the next section. */
  private turn: { tick: number; bar?: number } | null = null;
  private masterGain = MASTER_GAIN;

  private started = false;
  private master!: Tone.Gain;
  private masterFx: Tone.ToneAudioNode[] = [];
  private masterFxBudget: FxResourceUsage = { effects: 0, reverbs: 0, reverbSeconds: 0, worklets: 0 };
  private budgetExcludeTrackIds: Set<string> | null = null;
  /** Runtime node per configured master effect (master.fx.<i>); null where an unknown effect was skipped. */
  private masterFxSlots: (Tone.ToneAudioNode | null)[] = [];
  private masterFxConfig: EffectConfig[] = [];
  /** Last stop before the speakers. Holds every peak under -1 dB, however hot the mix runs. */
  private limiter!: Tone.ToneAudioNode;
  private limiterReady = false;
  analyser: Tone.Analyser | null = null;
  /** Raw Web Audio analyser for visuals (Hydra consumes an AnalyserNode). */
  analyserNode: AnalyserNode | null = null;
  readonly mods: ModMatrix;
  /** Recorded tracks, metronome and microphone. */
  readonly deck: AudioDeck;
  private stepListeners: Listener<{ trackId: string; step: number }>[] = [];
  private changeListeners: Listener<SongState>[] = [];
  private sectionListeners: Listener<{ section: Section | null; index: number }>[] = [];
  private evolveListeners: Listener<EvolveEvent>[] = [];
  private barSteps = 0;
  private changeScheduled = false;
  private evolutionStepTokens = MAX_EVOLUTION_STEP_BUDGET;
  private offlineEvolutionRemaining = MAX_OFFLINE_EVOLUTION_STEP_BUDGET;

  constructor() {
    this.mods = new ModMatrix(
      (path) => this.resolveParam(path),
      (trackId) => this.tracks.get(trackId)?.channel ?? null,
    );
    this.deck = new AudioDeck({
      shape: () => this.shape(),
      bpm: () => this.bpm,
      output: () => this.master,
      level: () => this.masterGain,
      cue: () => this.cue(),
      align: () => { this.cueOffset = 0; },
      arrive: (tick, time) => this.arrive(tick, time),
      sectionIndex: () => this.currentSectionIndex,
      playing: () => this.isPlaying,
      play: async (bars) => { await this.play(bars); return this.startedAt; },
      stop: () => this.stop(),
      otherSolo: () => this.anySynthSolo(),
      changed: () => this.emitChange(),
    });
  }

  private shape(): SongShape {
    return {
      timeSignature: this.timeSignature, arrangement: this.arrangement, sections: [...this.sections.values()],
      loopBeats: Math.max(0, ...[...this.tracks.values()].map((t) => (t.config.pattern.notes.length * subdivisionTicks(t.config.pattern.subdivision ?? "16n")) / Tone.getTransport().PPQ)),
    };
  }

  async init(resume = true): Promise<void> {
    if (resume && (!this.started || Tone.getContext().state !== "running")) {
      // An output that is missing or still connecting can leave this waiting forever.
      // Carry on: the song appears, and sounds as soon as the output is ready.
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Tone.start(), new Promise<void>((done) => { timer = setTimeout(done, OUTPUT_WAIT_MS); })]).finally(() => clearTimeout(timer));
    }
    if (!this.started) await this.prepareLimiter();
    this.prepareGraph();
  }

  private async prepareLimiter(): Promise<void> {
    const context = Tone.getContext();
    try {
      const loading = loadPeakLimiter(context);
      if (context.isOffline) await loading;
      else {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([loading, new Promise((_, fail) => { timer = setTimeout(() => fail(new Error("timed out")), OUTPUT_WAIT_MS); })]).finally(() => clearTimeout(timer));
      }
      this.limiterReady = true;
    } catch (error) {
      console.warn("Peak limiter unavailable, using the basic one:", (error as Error).message);
    }
  }

  // A browser may suspend audio until the first gesture. Opening a link must
  // still populate the editors before that gesture, without starting audio.
  private prepareGraph(): void {
    if (this.started) return;
    if (this.limiterReady) {
      this.limiter = new Tone.Gain();
      const peak = createPeakLimiterNode(Tone.getContext(), -1);
      Tone.connect(this.limiter, peak);
      Tone.connect(peak, Tone.getDestination());
    } else this.limiter = wake(new Tone.Limiter(-1)).toDestination();
    this.master = new Tone.Gain(this.masterGain);
    this.master.connect(this.limiter);
    this.analyser = new Tone.Analyser("fft", 256);
    this.master.connect(this.analyser);
    const ctx = Tone.getContext().rawContext as AudioContext;
    this.analyserNode = ctx.createAnalyser();
    this.analyserNode.fftSize = 512;
    this.analyserNode.smoothingTimeConstant = 0.6;
    Tone.connect(this.master, this.analyserNode);
    Tone.getTransport().bpm.value = this.bpm;
    Tone.getTransport().timeSignature = this.timeSignature;
    this.started = true;
  }

  get ready(): boolean {
    return this.started;
  }

  // --- Events ---
  onStep(cb: Listener<{ trackId: string; step: number }>): () => void {
    this.stepListeners.push(cb);
    return () => (this.stepListeners = this.stepListeners.filter((l) => l !== cb));
  }
  onChange(cb: Listener<SongState>): () => void {
    this.changeListeners.push(cb);
    return () => (this.changeListeners = this.changeListeners.filter((l) => l !== cb));
  }
  onSectionChange(cb: Listener<{ section: Section | null; index: number }>): () => void {
    this.sectionListeners.push(cb);
    return () => (this.sectionListeners = this.sectionListeners.filter((l) => l !== cb));
  }
  onEvolve(cb: Listener<EvolveEvent>): () => void {
    this.evolveListeners.push(cb);
    return () => (this.evolveListeners = this.evolveListeners.filter((l) => l !== cb));
  }
  private emitChange(): void {
    // Coalesce bursts (evolution touching several tracks, bar ticks while the
    // UI is busy) into at most ~20 state snapshots per second.
    if (this.changeScheduled || this.changeListeners.length === 0) return;
    this.changeScheduled = true;
    setTimeout(() => {
      this.changeScheduled = false;
      if (this.changeListeners.length === 0) return;
      const state = this.getState();
      for (const l of this.changeListeners) l(state);
    }, 48);
  }

  /** Live audio bands from the visualizer (0..1), used by `band` mod sources. */
  setAudioBands(bands: number[]): void {
    this.mods.setBands(bands);
  }

  // --- Transport ---
  setBPM(bpm: number, ramp = 0.1): void {
    if (!Number.isFinite(bpm)) return;
    this.bpm = Math.max(40, Math.min(300, bpm));
    if (this.started) Tone.getTransport().bpm.rampTo(this.bpm, Number.isFinite(ramp) && ramp >= 0 ? Math.min(ramp, 30) : 0.1);
    this.emitChange();
  }

  setTimeSignature(beats: number, unit: number): void {
    // An invalid unit (0, 3, NaN…) makes stepsPerBar non-finite and stalls the bar clock.
    this.timeSignature = meterOrThrow([beats, unit]);
    if (this.started) Tone.getTransport().timeSignature = this.timeSignature;
    this.emitChange();
  }

  /** Meter currently in force (section override or song default). */
  activeTimeSignature(): [number, number] {
    return this.getCurrentSection()?.timeSignature ?? this.timeSignature;
  }

  setKey(key: string, scale: string): void {
    const safeKey = typeof key === "string" ? key.trim().slice(0, 32) : "";
    const safeScale = typeof scale === "string" ? scale.trim().slice(0, 32) : "";
    if (!safeKey || !safeScale) throw new Error("key and scale must be non-empty strings (<= 32 chars)");
    this.key = safeKey;
    this.scale = safeScale;
    this.emitChange();
  }

  /** Change the tuning; omitted fields keep their value. Throws on anything out of range. */
  setTuning(change: unknown): Tuning {
    this.tuning = parseTuning(change, this.tuning);
    this.emitChange();
    return this.tuning;
  }

  private pitches?: { key: string; scale: string; tuning: Tuning; resolver: PitchResolver };

  /** Note names as exact frequencies in the song's tuning. Standard tuning keeps the names, so old songs render unchanged. */
  tunedPitch<T extends string | string[]>(note: T): T | number | Array<string | number> {
    if (this.pitches?.key !== this.key || this.pitches.scale !== this.scale || this.pitches.tuning !== this.tuning) {
      this.pitches = { key: this.key, scale: this.scale, tuning: this.tuning, resolver: pitchResolver(this.key, this.scale, this.tuning) };
    }
    const { resolver } = this.pitches;
    if (resolver.standard) return note;
    return Array.isArray(note) ? note.map((name) => resolver.hz(name) ?? name) : resolver.hz(note as string) ?? note;
  }

  /** Audio-clock time at which the current playback began. */
  private startedAt = 0;
  /** Monotonic counter invalidated on stop/clear/importSong so in-flight async play() calls cannot resurrect playback. */
  private playGeneration = 0;

  async play(countInBars = 0): Promise<void> {
    // Asking a playing song to play must not jump back to the start.
    if (this.isPlaying) return;
    const gen = ++this.playGeneration;
    await this.init();
    if (this.playGeneration !== gen) return;
    // Recordings load when a part is added, so this is normally instant. If one is slow, the
    // song starts and that part joins in: silence would be worse.
    const recorded = [...this.tracks.values()].flatMap((t) => {
      const preset = Object.hasOwn(INSTRUMENT_PRESETS, t.config.instrument) ? INSTRUMENT_PRESETS[t.config.instrument] : undefined;
      const sound = preset?.type === "Recording" ? preset.options?.sound : undefined;
      if (!isRecordedSound(sound)) return [];
      return [
        (Tone.getContext().isOffline ? loadPlayed(sound, this.notesPlayed(t)) : loadRecording(sound)).catch((err) => {
          if (Tone.getContext().isOffline && err instanceof StudioExportBudgetError) throw err;
          return undefined;
        }),
      ];
    });
    if (recorded.length) {
      const all = Promise.all(recorded);
      await (Tone.getContext().isOffline ? all : Promise.race([all, new Promise((done) => setTimeout(done, OUTPUT_WAIT_MS))]));
    }
    if (this.playGeneration !== gen) return;
    // Asking a playing song to play must not jump back to the start.
    if (this.isPlaying) return;
    this.begin(countInBars);
  }

  /** Start from the playhead. The transport's tick 0 is the start of the bar it is in. */
  private begin(countInBars = 0): void {
    const loop = this.deck.state().recording || Tone.getContext().isOffline ? null : this.activeLoop();
    const bar = this.songBar();
    if (loop && (bar < loop.start || bar >= loop.end)) this.moveTo(barStart(this.shape(), loop.start));
    // The song may have changed under a waiting playhead.
    const section = this.getCurrentSection();
    if (section) this.currentBar = Math.min(this.currentBar, section.bars - 1);
    const [beats, unit] = this.activeTimeSignature();
    // A shorter bar has no room for the old beat: counting from it would lose the bar line.
    if (this.cueOffset >= beatsPerBar([beats, unit])) this.cueOffset = 0;
    const clock = this.tracks.values().next().value;
    const grid = clock ? subdivisionTicks(clock.config.pattern.subdivision ?? "16n") : 1;
    // Start on a step of the part that counts the bars, so the count stays exact.
    const from = Math.floor(Math.round(this.cueOffset * Tone.getTransport().PPQ) / grid) * grid;
    const startBeat = barStart(this.shape(), this.songBar());
    this.barSteps = 0;
    this.tracks.forEach((t) => {
      const subdivision = t.config.pattern.subdivision ?? "16n";
      const step = subdivisionTicks(subdivision);
      const passed = Math.ceil(from / step);
      t.stepIndex = this.currentBar * stepsPerBar(subdivision, beats, unit) + passed;
      t.nextTick = passed * step;
      if (t === clock) this.barSteps = passed;
      t.loop.start(0);
    });
    this.turn = null;
    this.evolutionStepTokens = MAX_EVOLUTION_STEP_BUDGET;
    this.offlineEvolutionRemaining = MAX_OFFLINE_EVOLUTION_STEP_BUDGET;
    this.applySectionPatterns();
    this.applySectionTransport();
    this.mods.start();
    const first = Tone.now() + PLAY_DELAY_SECONDS;
    this.startedAt = countInBars > 0 ? this.deck.countIn(first, countInBars) : first;
    this.deck.onPlay(startBeat, from);
    if (from > 0) Tone.getTransport().start(this.startedAt, `${from}i`);
    else Tone.getTransport().start(this.startedAt);
    this.isPlaying = true;
    this.emitChange();
  }

  // --- Playhead ---
  /** Bars from the start of the song. */
  private songBar(): number {
    const { sections } = layout(this.shape());
    if (!sections.length) return this.currentBar;
    const before = sections.filter((section) => section.index < this.currentSectionIndex).reduce((total, section) => total + section.bars, 0);
    return this.lap * barsIn(this.shape()) + before + this.currentBar;
  }

  /** The beat a stopped song will start from. */
  private cue(): number {
    return barStart(this.shape(), this.songBar()) + this.cueOffset;
  }

  private moveTo(beat: number): void {
    const place = placeAt(this.shape(), beat);
    this.currentSectionIndex = place.index;
    this.currentBar = place.sectionBar;
    this.lap = place.lap;
    this.cueOffset = place.offset;
    this.barSteps = 0;
  }

  /** Bars in the whole timeline, including a recording that outlasts the arrangement. */
  totalSongBars(): number {
    const shape = this.shape();
    return barsIn(shape) * Math.max(1, Math.round(this.deck.lap() / layout(shape).length));
  }

  /** Where a bar starts and how long it is, in beats. */
  barSpan(bar: number): { start: number; beats: number } {
    const start = barStart(this.shape(), bar);
    return { start, beats: barStart(this.shape(), bar + 1) - start };
  }

  /** Where the playhead is, as a bar and beat. */
  place(): Place { return placeAt(this.shape(), this.deck.position()); }

  /** Move the playhead. A playing song carries on from there. */
  locate(beat: number): void {
    if (!Number.isFinite(beat)) throw new Error("The position must be a number");
    if (this.deck.state().recording) throw new Error("Stop recording first");
    const playing = this.isPlaying;
    this.stop();
    this.moveTo(Math.min(Math.max(0, beat), barStart(this.shape(), this.totalSongBars()) - 0.001));
    this.applySectionPatterns();
    this.applySectionTransport();
    if (playing) this.begin();
    this.notifySection();
    this.emitChange();
  }

  locateBar(bar: number): void {
    if (!Number.isFinite(bar)) throw new Error("The bar must be a number");
    this.locate(barStart(this.shape(), Math.max(0, Math.min(this.totalSongBars() - 1, Math.floor(bar)))));
  }

  /** Stop and keep the playhead. After a take it goes back to where the take began, ready to listen. */
  pause(): void {
    if (!this.isPlaying) return;
    const beat = this.deck.state().recording?.start ?? this.deck.position();
    this.stop();
    this.locate(beat);
  }

  activeLoop(): Loop | null {
    if (!this.loopRange?.on) return null;
    const loop = fitLoop(this.loopRange, this.totalSongBars());
    return loop?.on ? loop : null;
  }

  /** Repeat bars `start` up to `end` (from 0, `end` not included). Without a range, the last one or the current section. */
  setLoop(on: boolean, start?: number, end?: number): Loop {
    const total = this.totalSongBars();
    let range = fitLoop(this.loopRange, total);
    if (start !== undefined || end !== undefined) {
      const from = start ?? range?.start ?? 0, to = end ?? Math.max(range?.end ?? total, from + 1);
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > total) throw new Error(`A loop needs whole bars between 1 and ${total}, ending at or after its first bar`);
      range = { start: from, end: to, on };
    }
    if (!range) {
      const section = this.getCurrentSection();
      const from = section ? this.songBar() - this.currentBar : 0;
      range = { start: from, end: section ? from + section.bars : barsIn(this.shape()), on };
    }
    this.loopRange = { ...range, on };
    this.emitChange();
    return this.loopRange;
  }

  /** Every part asks this before it plays, so they all change section or go back together, whichever comes first. */
  private arrive(tick: number, time: number): void {
    if (!this.turn || tick < this.turn.tick) return;
    const { tick: at, bar } = this.turn;
    this.turn = null;
    const beat = bar === undefined ? null : barStart(this.shape(), bar);
    if (beat !== null) this.moveTo(beat);
    else {
      this.currentBar = 0;
      if (this.currentSectionIndex + 1 >= this.arrangement.length) this.lap = (this.lap + 1) % Math.max(1, Math.round(this.deck.lap() / this.deck.length()));
      this.currentSectionIndex = (this.currentSectionIndex + 1) % Math.max(1, this.arrangement.length);
    }
    const [beats, unit] = this.activeTimeSignature();
    this.tracks.forEach((t) => { t.stepIndex = this.currentBar * stepsPerBar(t.config.pattern.subdivision ?? "16n", beats, unit); });
    this.applySectionPatterns();
    // Already scheduled a step ago, unless an edit since then dropped it.
    this.applySectionTransport(time);
    if (beat !== null) this.deck.onTurn(at, time, beat);
    this.notifySection();
    if (!Tone.getContext().isOffline) this.emitChange();
  }

  // --- Master volume ---
  setMasterVolume(db: number): number {
    this.setParam("master.volume", MASTER_GAIN * 10 ** (clampFinite(db, 0, -60, 6) / 20));
    return this.masterVolume();
  }

  masterVolume(): number { return Math.round(Math.max(-60, 20 * Math.log10(this.masterGain / MASTER_GAIN)) * 1000) / 1000; }

  /** Every note a part has written down, in any section, as its instrument will be asked for it. */
  private *notesPlayed(track: Track): Generator<PlayedNote> {
    const MAX_PLAYED_NOTES_PER_TRACK = 2048;
    const MAX_CHORD_NOTES = 16;
    const patterns = [track.current.notes, track.config.pattern.notes, ...[...this.sections.values()].map((section) => section.trackPatterns[track.config.id])];
    const seen = new Set<string>(), transport = Tone.getTransport();
    // Lengths come out at the current tempo. A slower section holds the same note longer.
    const slowest = Math.min(this.bpm, ...[...this.sections.values()].map((section) => section.bpm ?? this.bpm));
    const safeSlowest = Number.isFinite(slowest) && slowest > 0 ? slowest : 120;
    const rawStretch = transport.bpm.value / safeSlowest;
    const stretch = Number.isFinite(rawStretch) ? Math.max(1, Math.min(8, rawStretch)) : 1;
    let yielded = 0;
    for (const steps of new Set(patterns)) {
      for (const step of steps ?? []) {
        if (yielded >= MAX_PLAYED_NOTES_PER_TRACK) return;
        if (!step || (!step.note && !step.hit)) continue;
        const rawWritten = step.note ?? (track.isDrum ? "C2" : "C3");
        const written = Array.isArray(rawWritten) ? rawWritten.slice(0, MAX_CHORD_NOTES) : rawWritten;
        const rawVel = step.velocity ?? (track.isDrum ? 0.8 : 0.7);
        const velocity = Number.isFinite(rawVel) ? Math.max(0, Math.min(1, rawVel)) : 0.7;
        const ratchet = Math.max(1, Math.min(4, Math.round(step.ratchet ?? 1)));
        const held = ratchet > 1 ? track.config.pattern.subdivision : (step.duration ?? (track.isDrum ? "16n" : "8n"));
        let rawSeconds = 0.25;
        try {
          rawSeconds = typeof held === "number" ? held : Tone.Time(held).toSeconds();
        } catch {
          rawSeconds = 0.25;
        }
        const length = rawSeconds * stretch;
        const seconds = Number.isFinite(length) && length > 0 ? Math.min(30, length) : 0.25;
        const writtenKey = Array.isArray(written) ? written.join(",") : String(written);
        for (let repeat = 0; repeat < ratchet; repeat++) {
          if (yielded >= MAX_PLAYED_NOTES_PER_TRACK) return;
          const key = `${writtenKey}|${velocity}|${repeat}|${seconds}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const tuned = this.tunedPitch(written);
          const list = Array.isArray(tuned) ? tuned.slice(0, MAX_CHORD_NOTES) : [tuned];
          for (const note of list) {
            if (yielded >= MAX_PLAYED_NOTES_PER_TRACK) return;
            yielded++;
            yield { note, velocity: velocity * (1 - repeat * 0.12), seconds };
          }
        }
      }
    }
  }

  stop(): void {
    this.playGeneration++;
    if (!this.started) return;
    const transport = Tone.getTransport();
    transport.stop();
    transport.position = 0;
    // A section change may have scheduled a tempo change ahead; drop it so a restart
    // does not apply the previous section's tempo late (start() re-applies the section).
    transport.bpm.cancelScheduledValues(0);
    transport.bpm.value = this.bpm;
    this.tracks.forEach((t) => {
      t.loop.stop();
      t.stepIndex = 0;
    });
    this.mods.stop();
    this.isPlaying = false;
    this.deck.onStop();
    this.turn = null;
    this.lap = 0;
    this.cueOffset = 0;
    this.currentBar = 0;
    this.barSteps = 0;
    this.evolutionStepTokens = MAX_EVOLUTION_STEP_BUDGET;
    this.offlineEvolutionRemaining = MAX_OFFLINE_EVOLUTION_STEP_BUDGET;
    this.delaysStay = false;
    this.emitChange();
  }

  // --- Patches & effects ---
  private createSynth(instrument: string): SynthNode {
    const preset = Object.hasOwn(INSTRUMENT_PRESETS, instrument) ? INSTRUMENT_PRESETS[instrument] : undefined;
    if (preset?.type === "Recording" && isRecordedSound(preset.options.sound)) return new RecordingSynth(preset.options.sound) as unknown as SynthNode;
    if (!preset || !isAllowedSynthType(preset.type)) {
      console.warn(`Unknown or unsupported instrument "${instrument}", using default synth`);
      return new Tone.PolySynth(Tone.Synth) as unknown as SynthNode;
    }
    const Cls = SYNTH_CONSTRUCTORS[preset.type];
    const safeOpts = sanitizePlainOptions(preset.options, preset.type);
    if (MONO_TYPES.has(preset.type)) return new Cls(safeOpts as never) as unknown as SynthNode;
    const poly = new Tone.PolySynth(Cls as unknown as typeof Tone.Synth, safeOpts as never);
    poly.maxPolyphony = 16;
    return poly as unknown as SynthNode;
  }

  /** A ready effect that spends nothing on knobs nobody is turning (see resting.ts). */
  private createEffect(fx: EffectConfig): Tone.ToneAudioNode | null {
    const node = this.buildEffect(fx);
    return node && restEffect(node);
  }

  /** Room for an echo. Nobody can turn its time up during an export, so there it takes only what it uses. */
  private longestDelay(fx: EffectConfig): number {
    if (!this.delaysStay || !Tone.getContext().isOffline) return 2;
    try {
      const time = Tone.Time(resolveClampedEffectTimeOrRate(fx.delayTime, "8n", 0, 2, "time")).toSeconds();
      return Number.isFinite(time) ? Math.max(0.05, Math.min(2, time * 1.05)) : 2;
    } catch {
      return 2;
    }
  }

  private buildEffect(fx: EffectConfig): Tone.ToneAudioNode | null {
    const wet = (node: { wet?: Tone.Signal<"normalRange"> }) => {
      if (typeof fx.wet === "number" && Number.isFinite(fx.wet) && node.wet) node.wet.value = Math.max(0, Math.min(1, fx.wet));
    };
    const rateOrTime = (v: unknown, fallback: string, minNum: number, maxNum: number, kind: "time" | "rate"): string | number =>
      resolveClampedEffectTimeOrRate(v, fallback, minNum, maxNum, kind);
    switch (String(fx.type).toLowerCase()) {
      case "reverb":
        return new Tone.Reverb({
          decay: clampFinite(fx.decay, 2.5, 0.01, 30),
          preDelay: clampFinite(fx.preDelay, 0.01, 0, 2),
          wet: clampFinite(fx.wet, 0.3, 0, 1),
        });
      case "delay":
      case "feedbackdelay": {
        const n = new Tone.FeedbackDelay({
          delayTime: rateOrTime(fx.delayTime, "8n", 0, 2, "time"),
          feedback: clampFinite(fx.feedback, 0.3, 0, 0.95),
          maxDelay: this.longestDelay(fx),
        });
        wet(n);
        return n;
      }
      case "pingpong": {
        const n = new Tone.PingPongDelay({
          delayTime: rateOrTime(fx.delayTime, "8n", 0, 2, "time"),
          feedback: clampFinite(fx.feedback, 0.3, 0, 0.95),
          maxDelay: this.longestDelay(fx),
        });
        wet(n);
        return n;
      }
      case "chorus": {
        const n = new Tone.Chorus(clampFinite(fx.frequency, 1.5, 0.01, 40), clampFinite(fx.delayTime, 3.5, 0, 20), clampFinite(fx.depth, 0.7, 0, 1)).start();
        wet(n);
        return n;
      }
      case "distortion": {
        const n = new Tone.Distortion(clampFinite(fx.distortion, 0.4, 0, 1));
        wet(n);
        return n;
      }
      case "chebyshev":
      case "saturation": {
        const n = new Tone.Chebyshev(Math.round(clampFinite(fx.order, 3, 1, 100)));
        wet({ wet: n.wet });
        if (fx.wet === undefined) n.wet.value = 0.3;
        return n;
      }
      case "phaser": {
        const n = new Tone.Phaser({
          frequency: clampFinite(fx.frequency, 0.5, 0.01, 40),
          octaves: clampFinite(fx.octaves, 3, 0, 8),
          baseFrequency: clampFinite(fx.baseFrequency, 350, 20, 20000),
        });
        wet(n);
        return n;
      }
      case "tremolo": {
        const n = new Tone.Tremolo(clampFinite(fx.frequency, 9, 0.01, 40), clampFinite(fx.depth, 0.75, 0, 1)).start();
        wet(n);
        return n;
      }
      case "vibrato": {
        const n = new Tone.Vibrato(clampFinite(fx.frequency, 5, 0.01, 40), clampFinite(fx.depth, 0.1, 0, 1));
        wet(n);
        return n;
      }
      case "bitcrusher": {
        const n = new Tone.BitCrusher(Math.round(clampFinite(fx.bits, 4, 1, 16)));
        wet(n);
        return n;
      }
      case "autofilter": {
        const n = new Tone.AutoFilter({
          frequency: rateOrTime(fx.frequency, "4n", 0.01, 40, "rate"),
          baseFrequency: clampFinite(fx.baseFrequency, 200, 20, 20000),
          octaves: clampFinite(fx.octaves, 4, 0, 8),
          depth: clampFinite(fx.depth, 1, 0, 1),
        }).start();
        wet(n);
        return n;
      }
      case "autopanner": {
        const n = new Tone.AutoPanner({ frequency: rateOrTime(fx.frequency, "4n", 0.01, 40, "rate"), depth: clampFinite(fx.depth, 1, 0, 1) }).start();
        wet(n);
        return n;
      }
      case "autowah": {
        const n = new Tone.AutoWah(clampFinite(fx.baseFrequency, 100, 20, 20000), clampFinite(fx.octaves, 6, 0, 8), clampFinite(fx.sensitivity, 0, -40, 0));
        wet(n);
        return n;
      }
      case "freeverb": {
        const n = new Tone.Freeverb(clampFinite(fx.roomSize, 0.7, 0, 0.99), clampFinite(fx.dampening, 3000, 20, 20000));
        wet(n);
        return n;
      }
      case "stereowidener": {
        const n = new Tone.StereoWidener(clampFinite(fx.width, 0.75, 0, 1));
        wet(n);
        return n;
      }
      case "pitchshift": {
        const n = new Tone.PitchShift({
          pitch: clampFinite(fx.pitch, 0, -48, 48),
          windowSize: clampFinite(fx.windowSize, 0.1, 0.03, 0.1),
          feedback: clampFinite(fx.feedback, 0, 0, 0.95),
        });
        wet(n);
        return n;
      }
      case "eq":
      case "eq3":
        return new Tone.EQ3({
          low: clampFinite(fx.low, 0, -24, 24),
          mid: clampFinite(fx.mid, 0, -24, 24),
          high: clampFinite(fx.high, 0, -24, 24),
          lowFrequency: clampFinite(fx.lowFrequency, 250, 20, 5000),
          highFrequency: clampFinite(fx.highFrequency, 2500, 500, 20000),
        });
      case "compressor":
        return wake(new Tone.Compressor({
          threshold: clampFinite(fx.threshold, -24, -60, 0),
          ratio: clampFinite(fx.ratio, 4, 1, 20),
          attack: clampFinite(fx.attack, 0.003, 0, 1),
          release: clampFinite(fx.release, 0.25, 0.01, 5),
          knee: clampFinite(fx.knee, 30, 0, 40),
        }));
      case "limiter":
        return wake(new Tone.Limiter(clampFinite(fx.threshold, -1, -60, 0)));
      case "gate":
        return new Tone.Gate(clampFinite(fx.threshold, -40, -100, 0), clampFinite(fx.smoothing, 0.1, 0.001, 1));
      case "filter": {
        const rawType = typeof fx.filterType === "string" ? fx.filterType : typeof fx.mode === "string" ? fx.mode : "lowpass";
        const type = FILTER_TYPES.has(rawType as BiquadFilterType) ? (rawType as BiquadFilterType) : "lowpass";
        const rawRolloff = typeof fx.rolloff === "number" && FILTER_ROLLOFFS.has(fx.rolloff) ? fx.rolloff : -12;
        return new Tone.Filter({
          frequency: clampFinite(fx.frequency, 800, 20, 20000),
          type,
          Q: clampFinite(fx.Q, 1, 0.1, 24),
          rolloff: rawRolloff as -12 | -24 | -48 | -96,
        });
      }
      case "gain":
        return new Tone.Gain(clampFinite(fx.gain, 1, 0, 2));
      default:
        console.warn(`Unknown effect "${fx.type}" ignored`);
        return null;
    }
  }

  static readonly EFFECT_TYPES = [
    "reverb",
    "freeverb",
    "delay",
    "pingpong",
    "chorus",
    "vibrato",
    "distortion",
    "saturation",
    "phaser",
    "tremolo",
    "bitcrusher",
    "autofilter",
    "autopanner",
    "autowah",
    "stereowidener",
    "pitchshift",
    "eq",
    "compressor",
    "limiter",
    "gate",
    "filter",
    "gain",
  ];

  /** Compute aggregate live effect/reverb/worklet usage across tracks and master, optionally excluding one track or master. */
  private currentEffectUsage(opts: { excludeTrackId?: string; excludeMaster?: boolean; excludeTrackIds?: Set<string> } = {}): FxResourceUsage {
    let effects = opts.excludeMaster ? 0 : this.masterFxBudget.effects;
    let reverbs = opts.excludeMaster ? 0 : this.masterFxBudget.reverbs;
    let reverbSeconds = opts.excludeMaster ? 0 : this.masterFxBudget.reverbSeconds;
    let worklets = opts.excludeMaster ? 0 : this.masterFxBudget.worklets;
    for (const [id, track] of this.tracks) {
      if (id === opts.excludeTrackId || opts.excludeTrackIds?.has(id)) continue;
      const b = track.fxBudget;
      if (!b) continue;
      effects += b.effects;
      reverbs += b.reverbs;
      reverbSeconds += b.reverbSeconds;
      worklets += b.worklets;
    }
    return { effects, reverbs, reverbSeconds, worklets };
  }

  private assertEffectBudget(incoming: FxResourceUsage, opts: { excludeTrackId?: string; excludeMaster?: boolean; excludeTrackIds?: Set<string> } = {}): void {
    const base = this.currentEffectUsage(opts);
    const totalEffects = base.effects + incoming.effects;
    const totalReverbs = base.reverbs + incoming.reverbs;
    const totalReverbSeconds = base.reverbSeconds + incoming.reverbSeconds;
    const totalWorklets = base.worklets + incoming.worklets;
    if (totalEffects > MAX_TOTAL_EFFECTS) {
      throw new Error(`effect limit reached (${totalEffects} > maximum ${MAX_TOTAL_EFFECTS} live effects across song)`);
    }
    if (totalReverbs > MAX_TOTAL_REVERBS) {
      throw new Error(`reverb limit reached (${totalReverbs} > maximum ${MAX_TOTAL_REVERBS} live reverbs across song)`);
    }
    if (totalReverbSeconds > MAX_TOTAL_REVERB_SECONDS) {
      throw new Error(`reverb IR budget exceeded (${Math.round(totalReverbSeconds * 10) / 10}s > maximum ${MAX_TOTAL_REVERB_SECONDS}s across song)`);
    }
    if (totalWorklets > MAX_TOTAL_WORKLETS) {
      throw new Error(`AudioWorklet limit reached (${totalWorklets} > maximum ${MAX_TOTAL_WORKLETS} live worklets across song)`);
    }
  }

  private currentSectionSteps(excludeSectionId?: string): number {
    let total = 0;
    for (const [id, sec] of this.sections) {
      if (id === excludeSectionId) continue;
      for (const steps of Object.values(sec.trackPatterns)) {
        if (Array.isArray(steps)) total += steps.length;
      }
    }
    return total;
  }

  private currentSectionSourceSteps(): number {
    let total = 0;
    for (const steps of this.sectionSources.values()) total += steps.length;
    return total;
  }

  private assertSectionStepBudget(projectedTotal: number): void {
    if (projectedTotal > MAX_TOTAL_SECTION_STEPS) {
      throw new Error(`section pattern budget exceeded (${projectedTotal} > maximum ${MAX_TOTAL_SECTION_STEPS} total steps across all sections)`);
    }
  }

  /** Registers a runtime patch so it can be used as an instrument. */
  createPatch(id: string, patch: Patch): Patch {
    if (!isSafeEngineKey(id)) throw new Error(`invalid patch id "${String(id)}"`);
    if (!patch || typeof patch !== "object" || !isAllowedSynthType(patch.type)) {
      throw new Error(`unsupported synth type "${String(patch?.type)}"`);
    }
    // Builtin and library presets are not session patches: replacing one would mark it
    // custom, and the next song import (which drops custom patches) would delete it.
    const existing = Object.hasOwn(INSTRUMENT_PRESETS, id) ? INSTRUMENT_PRESETS[id] : undefined;
    if (existing && existing.custom !== true) throw new Error(`instrument "${id}" is a built-in or library preset; choose a new id`);
    if (!existing) {
      let customCount = 0;
      for (const p of Object.values(INSTRUMENT_PRESETS)) {
        if (p?.custom === true) customCount++;
      }
      if (customCount >= MAX_CUSTOM_PATCHES) {
        throw new Error(`custom patch limit reached (maximum ${MAX_CUSTOM_PATCHES})`);
      }
    }
    const safeEffects = sanitizeFxList(patch.effects);
    // Redesigning a patch's effects replaces what individual tracks had changed about the old ones.
    const redesigned = JSON.stringify(existing?.effects ?? []) !== JSON.stringify(safeEffects);
    const affectedTracks = [...this.tracks.values()].filter((track) => track.config.instrument === id);
    if (affectedTracks.length > 0) {
      const excludeTrackIds = new Set(affectedTracks.map((t) => t.config.id));
      let incomingEffects = 0;
      let incomingReverbs = 0;
      let incomingReverbSeconds = 0;
      let incomingWorklets = 0;
      for (const track of affectedTracks) {
        const patchUsage = fxResourceUsage(redesigned ? safeEffects : patchEffects(track.config), patch.type);
        const trackUsage = fxResourceUsage(track.config.fx);
        incomingEffects += patchUsage.effects + trackUsage.effects;
        incomingReverbs += patchUsage.reverbs + trackUsage.reverbs;
        incomingReverbSeconds += patchUsage.reverbSeconds + trackUsage.reverbSeconds;
        incomingWorklets += patchUsage.worklets + trackUsage.worklets;
      }
      this.assertEffectBudget(
        { effects: incomingEffects, reverbs: incomingReverbs, reverbSeconds: incomingReverbSeconds, worklets: incomingWorklets },
        { excludeTrackIds },
      );
    }
    const prevPreset = existing;
    INSTRUMENT_PRESETS[id] = {
      type: patch.type,
      options: sanitizePlainOptions(patch.options, patch.type),
      effects: safeEffects,
      custom: true,
      name: typeof patch.name === "string" && patch.name.trim() ? patch.name.trim().slice(0, 128) : id,
    };
    if (affectedTracks.length > 0) {
      const pendingIds = new Set(affectedTracks.map((t) => t.config.id));
      const rebuiltTracks: TrackConfig[] = [];
      this.budgetExcludeTrackIds = pendingIds;
      try {
        for (const track of affectedTracks) {
          this.rebuildTrack(redesigned ? { ...track.config, patchFx: undefined } : track.config);
          pendingIds.delete(track.config.id);
          rebuiltTracks.push(track.config);
        }
      } catch (err) {
        if (prevPreset) INSTRUMENT_PRESETS[id] = prevPreset;
        else delete INSTRUMENT_PRESETS[id];
        const rollbackIds = new Set(rebuiltTracks.map((c) => c.id));
        this.budgetExcludeTrackIds = rollbackIds;
        for (const cfg of rebuiltTracks) {
          try {
            this.rebuildTrack(cfg);
            rollbackIds.delete(cfg.id);
          } catch {
            /* best-effort rollback */
          }
        }
        throw err;
      } finally {
        this.budgetExcludeTrackIds = null;
      }
    }
    this.emitChange();
    return INSTRUMENT_PRESETS[id];
  }

  getPatch(id: string): Patch | undefined {
    return Object.hasOwn(INSTRUMENT_PRESETS, id) ? INSTRUMENT_PRESETS[id] : undefined;
  }

  listInstruments(): string[] {
    return Object.keys(INSTRUMENT_PRESETS);
  }

  setMasterFx(chain: EffectConfig[]): void {
    if (!this.started) throw new Error("engine not started");
    const safeChain = sanitizeFxList(chain);
    const incomingBudget = fxResourceUsage(safeChain);
    this.assertEffectBudget(incomingBudget, { excludeMaster: true });
    const nodes: Tone.ToneAudioNode[] = [];
    const slots: (Tone.ToneAudioNode | null)[] = [];
    try {
      for (const fx of safeChain) {
        const node = this.createEffect(fx);
        slots.push(node);
        if (node) nodes.push(node);
      }
    } catch (err) {
      nodes.forEach((n) => n.dispose());
      throw err;
    }
    this.masterFx.forEach((n) => n.dispose());
    this.master.disconnect();
    const path: Tone.ToneAudioNode[] = [this.master, ...inline(safeChain, slots), this.limiter];
    for (let i = 0; i < path.length - 1; i++) path[i].connect(path[i + 1]);
    this.master.connect(this.analyser!);
    if (this.analyserNode) Tone.connect(this.master, this.analyserNode);
    this.masterFx = nodes;
    this.masterFxBudget = incomingBudget;
    this.masterFxSlots = slots;
    this.masterFxConfig = safeChain;
    for (const path of this.parameterEdits.keys()) if (path.startsWith("master.fx.")) this.parameterEdits.delete(path);
    this.mods.invalidate();
    this.emitChange();
  }

  setTrackFx(id: string, chain: EffectConfig[]): TrackState {
    const track = this.tracks.get(id);
    if (!track) throw new Error(`no track "${id}"`);
    const { configs, own } = this.fxHost(id);
    const next = sanitizeFxList(chain);
    // Effects that did not change keep running, so only what is new is heard to change.
    const slots = [...configs.slice(0, own), ...next].map((config, i) => ({ config, from: i < configs.length && JSON.stringify(config) === JSON.stringify(configs[i]) ? i : null }));
    this.applyFxPlan(id, { slots, own }, true);
    return this.trackState(this.tracks.get(id)!);
  }

  // --- Live chain editing ---
  private fxHost(target: string): FxHost {
    if (!this.started) throw new Error("engine not started");
    if (target === "master") return { configs: this.masterFxConfig, nodes: this.masterFxSlots, own: 0, original: [], head: this.master, tail: this.limiter };
    const track = this.tracks.get(target);
    if (!track) throw new Error(this.deck.tracks.some((item) => item.id === target) ? `"${target}" is a recorded track, and those do not have effects yet` : `no track "${target}"`);
    const preset = Object.hasOwn(INSTRUMENT_PRESETS, track.config.instrument) ? INSTRUMENT_PRESETS[track.config.instrument] : undefined;
    return {
      configs: [...patchEffects(track.config), ...(track.config.fx ?? [])],
      nodes: track.fxSlots, own: track.patchFxCount, original: preset?.effects ?? [], head: track.synth, tail: track.panner, synthType: preset?.type,
    };
  }

  private commitFx(target: string, configs: EffectConfig[], own: number): void {
    if (target === "master") {
      this.masterFxConfig = configs;
      return;
    }
    const track = this.tracks.get(target)!;
    const { patchFx: _was, ...config } = track.config;
    const patch = configs.slice(0, own);
    // Only a track that differs from its instrument carries its own copy.
    const same = JSON.stringify(patch) === JSON.stringify(patchEffects(config));
    track.config = { ...config, fx: configs.slice(own), ...(same ? {} : { patchFx: patch }) };
    track.patchFxCount = own;
  }

  /**
   * Change one thing in a running chain ("master" or a track id). The instrument
   * and every untouched effect keep playing. Returns the ids of modulations and
   * automations dropped because the effect they moved is gone.
   */
  editFx(target: string, edit: FxEdit): string[] {
    const host = this.fxHost(target);
    return this.applyFxPlan(target, planFxEdit(host.configs, host.own, edit, host.original));
  }

  private applyFxPlan(target: string, plan: FxPlan, keepPaths = false): string[] {
    const host = this.fxHost(target);
    const configs = plan.slots.map((slot) => slot.config);
    const budget = fxResourceUsage(configs, host.synthType);
    this.assertEffectBudget(budget, target === "master" ? { excludeMaster: true } : { excludeTrackId: target });
    const made: Tone.ToneAudioNode[] = [];
    const turns: Array<{ index: number; name: string; value: number }> = [];
    const changed: string[] = [];
    const rebuilt = new Set<number>();
    const nodes: (Tone.ToneAudioNode | null)[] = [];
    try {
      plan.slots.forEach(({ config, from }, index) => {
        const old = from === null ? undefined : host.configs[from];
        const node = from === null ? null : host.nodes[from];
        const names = old ? [...new Set([...Object.keys(old), ...Object.keys(config)])].filter((name) => name !== "bypass" && old[name] !== config[name]) : [];
        changed.push(...names.map((name) => `${target}.fx.${index}.${name}`));
        const live = names.map((name) => {
          const value = config[name];
          const handle = node && typeof value === "number" ? this.nodeHandle("", node, [name]) : null;
          return handle && (value as number) >= handle.min && (value as number) <= handle.max ? { index, name, value: value as number } : null;
        });
        // Switching an effect back on starts it fresh: the old one stopped mid-echo.
        const woken = old !== undefined && isBypassed(old) && !isBypassed(config);
        if (node && !woken && live.every((turn) => turn !== null)) {
          turns.push(...live);
          nodes.push(node);
          return;
        }
        const fresh = this.createEffect(config);
        if (fresh) made.push(fresh);
        rebuilt.add(index);
        nodes.push(fresh);
      });
    } catch (err) {
      made.forEach((node) => node.dispose());
      throw err;
    }

    const before = [host.head, ...inline(host.configs, host.nodes), host.tail];
    const after = [host.head, ...inline(configs, nodes), host.tail];
    const joined = (line: Tone.ToneAudioNode[], a: Tone.ToneAudioNode, b: Tone.ToneAudioNode) => line.some((node, i) => node === a && line[i + 1] === b);
    after.slice(0, -1).forEach((node, i) => { if (!joined(before, node, after[i + 1])) node.connect(after[i + 1]); });
    before.slice(0, -1).forEach((node, i) => { if (!joined(after, node, before[i + 1])) node.disconnect(before[i + 1]); });

    if (target === "master") {
      this.masterFx = nodes.filter((node) => node !== null);
      this.masterFxSlots = nodes;
      this.masterFxBudget = budget;
    } else {
      const track = this.tracks.get(target)!;
      track.effects = nodes.filter((node) => node !== null);
      track.fxSlots = nodes;
      track.fxBudget = budget;
    }
    this.commitFx(target, configs, plan.own);

    // Whatever was pointed at an effect follows it to its new place.
    const moved = new Map(plan.slots.flatMap(({ from }, index) => (from === null ? [] : [[from, index] as const])));
    const follow = (path: string) => movedFxPath(path, target, moved);
    const edits = [...this.parameterEdits].flatMap(([path, value]): [string, number][] => {
      const next = follow(path);
      return next === null || changed.includes(next) ? [] : [[next, value]];
    });
    this.parameterEdits = new Map(edits);
    let dropped: string[] = [];
    if (!keepPaths) {
      dropped = this.mods.retarget(follow);
      for (const track of this.tracks.values()) {
        track.rules = track.rules.map((rule) => ({
          ...rule,
          ops: rule.ops.flatMap((op): typeof rule.ops => {
            if (op.type !== "param_walk") return [op];
            const path = follow(op.path);
            return path === null ? [] : [{ ...op, path }];
          }),
        }));
      }
    }
    for (const node of host.nodes) if (node && !nodes.includes(node)) node.dispose();
    this.mods.invalidate();
    for (const { index, name, value } of turns) this.resolveParam(`${target}.fx.${index}.${name}`)?.set(value, 0.03);
    // Finer edits than the chain records (say an inner filter) carry over to a rebuilt effect.
    for (const [path, value] of edits) {
      const [owner, section, index] = path.split(".");
      if (owner === target && section === "fx" && rebuilt.has(Number(index))) this.resolveParam(path)?.set(value, 0);
    }
    this.emitChange();
    return dropped;
  }

  /** A chain with every setting, its range and what is moving it. */
  getFx(target: string): FxView[] {
    const { configs, own } = this.fxHost(target);
    const movers = [...this.mods.list(), ...this.mods.automations.values()];
    return configs.map((config, index) => {
      const type = fxType(config.type);
      const spec = type ? FX_TYPES[type] : null;
      return {
        index,
        type: type ?? String(config.type),
        label: spec?.label ?? String(config.type),
        from: target === "master" ? "master" : index < own ? "instrument" : "track",
        bypassed: isBypassed(config),
        settings: spec ? [
          ...Object.entries(spec.choices ?? {}).map(([name, options]) => ({ name, value: (config[name] ?? (name === "filterType" ? config.mode : undefined) ?? options[0]) as string | number, options })),
          ...Object.entries(spec.settings).map(([name, spec]) => ({ ...spec, name, value: (config[name] ?? spec.value) as string | number })),
        ] : [],
        movedBy: movers.filter((mover) => mover.target.startsWith(`${target}.fx.${index}.`)).map((mover) => mover.id),
      };
    });
  }

  /** Keep a turned knob with the song, so saving and reopening sounds the same. */
  private rememberFxSetting(target: string, index: number, name: string, value: number): void {
    const configs = target === "master" ? this.masterFxConfig : this.fxHost(target).configs;
    const type = fxType(configs[index]?.type);
    if (!type || !Object.hasOwn(FX_TYPES[type].settings, name)) return;
    this.commitFx(target, configs.map((config, i) => (i === index ? { ...config, [name]: value } : config)), target === "master" ? 0 : this.tracks.get(target)!.patchFxCount);
  }

  // --- Parameter graph ---
  /** Resolve "track.synth.filter.frequency", "track.fx.0.wet", "master.fx.1.threshold", "track.volume", "bpm". */
  resolveParam(path: string): ParamHandle | null {
    if (typeof path !== "string" || path.length === 0 || path.length > 200) return null;
    const parts = path.split(".");
    if (parts[0] === "bpm") {
      return { path, get: () => this.bpm, set: (v, r) => this.setBPM(v, r ?? 0.05), min: 40, max: 300, unit: "bpm" };
    }
    if (parts[0] === "master") {
      if (parts[1] === "volume") {
        if (!this.master) return null;
        return this.signalHandle(path, this.master.gain as unknown as Tone.Signal<"number">, 0, MAX_MASTER_GAIN);
      }
      if (parts[1] === "fx") {
        const idx = Number(parts[2]);
        if (!Number.isInteger(idx) || idx < 0) return null;
        const node = this.masterFxSlots[idx];
        if (!node) return null;
        return this.nodeHandle(path, node, parts.slice(3));
      }
      return null;
    }
    const track = this.tracks.get(parts[0]);
    if (!track) return null;
    switch (parts[1]) {
      case "volume":
        return this.signalHandle(path, track.channel.volume as unknown as Tone.Signal<"number">, -60, 6, "dB", (v) => (track.config.volume = v));
      case "pan":
        return this.signalHandle(path, track.panner.pan, -1, 1, undefined, (v) => (track.config.pan = v));
      case "synth":
        return this.nodeHandle(path, track.synth, parts.slice(2));
      case "fx": {
        const idx = Number(parts[2]);
        if (!Number.isInteger(idx) || idx < 0) return null;
        const node = track.fxSlots[idx];
        if (!node) return null;
        return this.nodeHandle(path, node, parts.slice(3));
      }
      default:
        return null;
    }
  }

  private signalHandle(path: string, sig: Tone.Signal<"number">, min: number, max: number, unit?: string, mirror?: (v: number) => void, integer = false): ParamHandle {
    return {
      path,
      signal: sig,
      min,
      max,
      unit,
      wake: () => wakeSignal(sig),
      get: () => sig.value as number,
      set: (v, ramp) => {
        if (!Number.isFinite(v)) return;
        const clamped = Math.max(min, Math.min(max, v));
        const c = integer ? Math.round(clamped) : clamped;
        const smooth = !integer && ramp && Number.isFinite(ramp) && ramp > 0 ? Math.min(ramp, 30) : 0;
        if (setResting(sig, c, smooth)) { /* written straight to the audio parameters */ }
        else if (smooth && typeof sig.rampTo === "function") sig.rampTo(c, smooth);
        else sig.value = c;
        mirror?.(c);
      },
    };
  }

  /** Walks a Tone node by path; Signals/Params get audio-rate handles, option leaves go through node.set(). */
  private nodeHandle(path: string, node: Tone.ToneAudioNode, rest: string[]): ParamHandle | null {
    if (rest.length === 0 || rest.length > 6 || !rest.every(isSafeParamSegment)) return null;
    const leaf = rest[rest.length - 1];
    // Tone.Reverb's decay/preDelay setters synchronously spawn an OfflineAudioContext noise render on every write;
    // Chebyshev.order and Distortion.distortion synchronously rebuild 1024..4096-point WaveShaper curves;
    // Chorus.spread and Tremolo.spread write both LFO `.phase` setters (2x 4096-pt PeriodicWave FFT + ~139k trig ops);
    // Freeverb.dampening (8x), PluckSynth.dampening, Gate.smoothing, and AutoWah.follower rebuild native
    // IIRFilterNodes via OnePoleFilter._createFilter() with graph connect/disconnect + setTimeout churn;
    // FatOscillator.count and PolySynth.maxPolyphony tear down and recreate full voice/oscillator subgraphs.
    // Block these structural/rebuild properties from runtime modulation/automation to prevent 32n-tick CPU/graph DoS.
    if (isReverbNode(node) && rest.length === 1 && (leaf === "decay" || leaf === "preDelay")) return null;
    if (isChebyshevNode(node) && rest.length === 1 && leaf === "order") return null;
    if (isDistortionNode(node) && rest.length === 1 && leaf === "distortion") return null;
    if ((isChorusNode(node) || isTremoloNode(node)) && rest.length === 1 && leaf === "spread") return null;
    if ((isFreeverbNode(node) || isPluckSynthNode(node)) && rest.length === 1 && leaf === "dampening") return null;
    if (isGateNode(node) && rest.length === 1 && leaf === "smoothing") return null;
    if (isAutoWahNode(node) && rest.length === 1 && leaf === "follower") return null;
    if (leaf === "maxPolyphony" || leaf === "count") return null;
    // On these effects "frequency" is how fast they sweep, not a pitch.
    const [min, max] = leaf === "frequency" && rest.length === 1 && SWEEPING.has(node.name) ? [0.01, 40] : rangeFor(leaf, node);
    const integer = INTEGER_PARAMS.has(leaf);
    // 1. Direct object walk for Signals/Params (e.g. filter.frequency, wet, feedback, detune).
    let obj: unknown = node;
    for (const seg of rest) {
      if (obj && typeof obj === "object" && seg in (obj as Record<string, unknown>) && !(seg in Object.prototype)) {
        const next = (obj as Record<string, unknown>)[seg];
        if (next && next === (node as unknown as { context?: unknown }).context) {
          obj = undefined;
          break;
        }
        obj = next;
      } else {
        obj = undefined;
        break;
      }
    }
    if (obj && typeof obj === "object" && "value" in (obj as Record<string, unknown>) && typeof (obj as { value: unknown }).value === "number") {
      return this.signalHandle(path, obj as Tone.Signal<"number">, min, max, undefined, undefined, integer);
    }
    if (typeof obj === "number") {
      // Plain numeric property (e.g. PolySynth maxPolyphony, Chebyshev order); set via node.set when possible.
      const holder = node as unknown as { set?: (o: Record<string, unknown>) => void; get?: () => Record<string, unknown> };
      return {
        path,
        min,
        max,
        get: () => Number(readPath(holder.get ? holder.get() : (node as unknown as Record<string, unknown>), rest) ?? 0),
        set: (v) => {
          if (!Number.isFinite(v)) return;
          const clamped = Math.max(min, Math.min(max, v));
          const c = integer ? Math.round(clamped) : clamped;
          if (holder.set) holder.set(nest(rest, c));
          else writePath(node as unknown as Record<string, unknown>, rest, c);
        },
      };
    }
    // 2. Options path (PolySynth voice options such as envelope.attack, oscillator.spread).
    const holder = node as unknown as { set?: (o: Record<string, unknown>) => void; get?: () => Record<string, unknown> };
    if (holder.get && holder.set) {
      const opts = holder.get();
      const current = readPath(opts, rest);
      if (typeof current === "number") {
        return {
          path,
          min,
          max,
          get: () => Number(readPath(holder.get!(), rest) ?? 0),
          set: (v) => {
            if (!Number.isFinite(v)) return;
            const clamped = Math.max(min, Math.min(max, v));
            const c = integer ? Math.round(clamped) : clamped;
            holder.set!(nest(rest, c));
          },
        };
      }
    }
    return null;
  }

  /** Enumerate addressable parameter paths with current values (for list_params). */
  listParams(trackId?: string): Array<{ path: string; value: number; min: number; max: number }> {
    const out: Array<{ path: string; value: number; min: number; max: number }> = [];
    const push = (path: string) => {
      const h = this.resolveParam(path);
      if (h) out.push({ path, value: round(h.get()), min: h.min, max: h.max });
    };
    const scanNode = (prefix: string, node: Tone.ToneAudioNode, depth = 0) => {
      const holder = node as unknown as { get?: () => Record<string, unknown> };
      const opts = holder.get ? safeGet(holder) : {};
      const walk = (o: Record<string, unknown>, p: string[], d: number) => {
        for (const [k, v] of Object.entries(o)) {
          if (k === "context" || k === "type" || k === "onsilence" || k === "curve") continue;
          if (typeof v === "number") push(`${prefix}.${[...p, k].join(".")}`);
          else if (v && typeof v === "object" && d < 2 && !Array.isArray(v)) walk(v as Record<string, unknown>, [...p, k], d + 1);
        }
      };
      walk(opts, [], depth);
      // Common signals not always in get(): wet, detune, frequency, Q, feedback, delayTime.
      for (const k of ["wet", "detune", "frequency", "Q", "feedback", "delayTime", "depth", "distortion", "threshold", "ratio", "low", "mid", "high", "harmonicity", "modulationIndex", "portamento"]) {
        if (k in (node as unknown as Record<string, unknown>) && !out.some((e) => e.path === `${prefix}.${k}`)) push(`${prefix}.${k}`);
      }
    };
    const ids = trackId ? [trackId] : [...this.tracks.keys()];
    for (const id of ids) {
      const t = this.tracks.get(id);
      if (!t) continue;
      push(`${id}.volume`);
      push(`${id}.pan`);
      scanNode(`${id}.synth`, t.synth);
      t.fxSlots.forEach((fx, i) => fx && scanNode(`${id}.fx.${i}`, fx));
    }
    if (!trackId) {
      push("bpm");
      push("master.volume");
      this.masterFxSlots.forEach((fx, i) => fx && scanNode(`master.fx.${i}`, fx));
    }
    return out;
  }

  setParam(path: string, value: number, ramp = 0.02): number {
    if (!Number.isFinite(value)) throw new Error("parameter value must be a finite number");
    const h = this.resolveParam(path);
    if (!h) throw new Error(`unknown parameter "${path}"`);
    const leaf = path.slice(path.lastIndexOf(".") + 1);
    const clamped = Math.max(h.min, Math.min(h.max, value));
    const c = INTEGER_PARAMS.has(leaf) ? Math.round(clamped) : clamped;
    h.set(c, ramp);
    // Volume, pan and BPM are already mirrored in the song configuration.
    const [target, section, index] = path.split(".");
    if (target === "master" && section === "volume") this.masterGain = c;
    else if (section === "synth") this.parameterEdits.set(path, c);
    else if (section === "fx") {
      // Index aliases address the same node. Store one key for each real parameter.
      const tail = path.slice(target.length + section.length + index.length + 3);
      this.parameterEdits.set(`${target}.fx.${Number(index)}.${tail}`, c);
      if (this.started) this.rememberFxSetting(target, Number(index), tail, c);
    }
    this.emitChange();
    return c;
  }

  getParam(path: string): number {
    const h = this.resolveParam(path);
    if (!h) throw new Error(`unknown parameter "${path}"`);
    return h.get();
  }

  // --- Modulation / automation / macros ---
  addModulation(mod: Modulation): Modulation {
    if (!this.started) throw new Error("engine not started");
    const m = this.mods.add(mod);
    if (this.isPlaying) this.mods.start();
    this.emitChange();
    return m;
  }
  removeModulation(id: string): boolean {
    const ok = this.mods.remove(id);
    this.emitChange();
    return ok;
  }
  addAutomation(a: Automation): void {
    this.mods.addAutomation(a, this.totalBars);
    this.emitChange();
  }
  removeAutomation(id: string): boolean {
    const ok = this.mods.removeAutomation(id);
    this.emitChange();
    return ok;
  }
  setMacro(name: string, value: number): void {
    this.mods.setMacro(name, value);
    this.emitChange();
  }

  // --- Tracks ---
  addTrack(config: TrackConfig): TrackState {
    if (!this.started) throw new Error("engine not started");
    // Modulation targets are paths like bpm, master.volume, <track>.volume: those roots are reserved.
    if (!isSafeEngineKey(config.id) || config.id === "bpm" || config.id === "master") {
      throw new Error(`track id "${String(config.id)}" is invalid or reserved by the parameter graph`);
    }
    if (!this.tracks.has(config.id) && this.tracks.size >= MAX_TRACKS) {
      throw new Error(`track limit reached (maximum ${MAX_TRACKS})`);
    }
    const sub = config.pattern.subdivision;
    if (sub !== undefined && !Object.hasOwn(STEPS_PER_BAR, sub)) throw new Error(`track "${config.id}": subdivision must be one of ${Object.keys(STEPS_PER_BAR).join(", ")}`);
    if (!Array.isArray(config.pattern?.notes) || config.pattern.notes.length > MAX_EXPANDED_STEPS) {
      throw new Error(`track "${config.id}": pattern exceeds maximum length of ${MAX_EXPANDED_STEPS} steps`);
    }
    const safeVolume = clampFinite(config.volume, -8, -60, 6);
    const safePan = clampFinite(config.pan, 0, -1, 1);
    const safeFx = sanitizeFxList(config.fx);
    const { patchFx: rawPatchFx, ...rest } = config;
    const normalizedConfig: TrackConfig = { ...rest, volume: safeVolume, pan: safePan, fx: safeFx, ...(Array.isArray(rawPatchFx) ? { patchFx: sanitizeFxList(rawPatchFx) } : {}) };
    const patchFx = patchEffects(normalizedConfig);
    const existing = this.tracks.get(config.id);
    const seed = existing?.seed ?? config.pattern.notes.map((s) => ({ ...s }));
    const rules = existing?.rules ?? [];
    const existingIndex = existing ? [...this.tracks.keys()].indexOf(config.id) : -1;
    const resume = existing && { stepIndex: existing.stepIndex, nextTick: existing.nextTick, subdivision: existing.config.pattern.subdivision ?? "16n" };
    const preset = Object.hasOwn(INSTRUMENT_PRESETS, config.instrument) ? INSTRUMENT_PRESETS[config.instrument] : undefined;
    const incomingFxBudget = fxResourceUsage([...patchFx, ...safeFx], preset?.type);
    const excludeTrackIds = this.budgetExcludeTrackIds ? new Set(this.budgetExcludeTrackIds) : undefined;
    if (existing && excludeTrackIds) excludeTrackIds.add(config.id);
    this.assertEffectBudget(incomingFxBudget, excludeTrackIds ? { excludeTrackIds } : { excludeTrackId: existing ? config.id : undefined });
    const subdivision = config.pattern.subdivision ?? "16n";
    // Preflight section-pattern expansion budget before creating audio nodes or mutating state.
    if (config.pattern.notes.length > 0 && this.sections.size > 0) {
      let addedSectionSteps = 0;
      this.sections.forEach((section) => {
        if (!section.trackPatterns[config.id]) {
          const [b, u] = section.timeSignature ?? this.timeSignature;
          addedSectionSteps += Math.min(MAX_EXPANDED_STEPS, stepsPerBar(subdivision, b, u) * Math.max(1, Math.min(MAX_SECTION_BARS, Math.floor(section.bars))));
        }
      });
      this.assertSectionStepBudget(this.currentSectionSteps() + addedSectionSteps);
    }
    const synth = this.createSynth(config.instrument);
    const effects: Tone.ToneAudioNode[] = [];
    const fxSlots: (Tone.ToneAudioNode | null)[] = [];
    try {
      for (const fx of patchFx) {
        const node = this.createEffect(fx);
        fxSlots.push(node);
        if (node) effects.push(node);
      }
      for (const fx of safeFx) {
        const node = this.createEffect(fx);
        fxSlots.push(node);
        if (node) effects.push(node);
      }
    } catch (err) {
      effects.forEach((node) => node.dispose());
      synth.dispose();
      throw err;
    }
    if (existing) this.removeTrack(config.id, false, true);
    const panner = new StereoPan(safePan);
    const channel = new Tone.Volume(safeVolume);
    const meter = new Tone.Meter({ normalRange: true, smoothing: 0.3 });
    channel.connect(meter);
    const chain: Tone.ToneAudioNode[] = [synth, ...inline([...patchFx, ...safeFx], fxSlots), panner, channel];
    for (let i = 0; i < chain.length - 1; i++) chain[i].connect(chain[i + 1]);
    channel.connect(this.master);

    const isMembrane = MEMBRANE_INSTRUMENTS.has(config.instrument) || preset?.type === "MembraneSynth";
    const isMetal = preset?.type === "MetalSynth";
    const isNoise = preset?.type === "NoiseSynth";
    const isDrum = DRUM_INSTRUMENTS.has(config.instrument) || isMembrane || isMetal || isNoise;
    const basePortamento = typeof synth.portamento === "number" ? synth.portamento : 0;

    const track: Track = {
      config: normalizedConfig,
      synth,
      effects,
      fxBudget: incomingFxBudget,
      fxSlots,
      patchFxCount: patchFx.length,
      panner,
      channel,
      meter,
      playbackError: null,
      current: config.pattern,
      seed,
      muted: false,
      solo: false,
      stepIndex: 0,
      rules,
      isDrum,
      isMembrane,
      isMetal,
      isNoise,
      loop: null as unknown as Tone.Loop,
    };

    track.loop = new Tone.Loop((time) => {
      // Tone looks ahead, so a tick from before a quick stop can arrive after the
      // restart. Counting it would put this part a step early for the whole song.
      if (!Tone.getContext().isOffline && (!this.isPlaying || time < this.startedAt - 0.005)) return;
      const tick = Math.round(Tone.getTransport().getTicksAtTime(time));
      this.arrive(tick, time);
      track.nextTick = tick + subdivisionTicks(subdivision);
      const steps = track.current.notes;
      if (!steps || steps.length === 0) {
        this.advanceBarClock(track, subdivision, time);
        return;
      }
      const idx = track.stepIndex % steps.length;
      const pass = Math.floor(track.stepIndex / steps.length) + 1;
      const step = steps[idx];
      track.stepIndex++;

      this.advanceBarClock(track, subdivision, time);
      this.scheduleStepDraw(config.id, idx, time);

      if (!step || !stepFires(step, pass)) return;
      if (track.muted) return;
      if (this.anySolo() && !track.solo) return;
      // After a main-thread stall Tone replays every missed tick at once; the
      // audio for those is already in the past, so skip it instead of piling
      // stale events onto the audio thread and stalling again.
      if (time < Tone.now() - 0.08) return;
      const velocity = step.velocity ?? (isDrum ? 0.8 : 0.7);
      const t0 = time + (step.nudge ? Math.max(-0.05, Math.min(0.05, step.nudge / 1000)) : 0);
      const ratchet = Math.max(1, Math.min(4, Math.round(step.ratchet ?? 1)));
      const slot = ratchet > 1 ? Tone.Time(subdivision).toSeconds() : 0;
      if (typeof synth.portamento === "number") synth.portamento = step.slide ?? basePortamento;
      try {
        const note = step.note ? this.tunedPitch(step.note) : undefined;
        for (let r = 0; r < ratchet; r++) {
          const t = t0 + (r * slot) / ratchet;
          const rawDur = ratchet > 1 ? slot / ratchet / 1.2 : (step.duration ?? (isDrum ? "16n" : "8n"));
          const rawDurSec = typeof rawDur === "number" ? rawDur : Tone.Time(rawDur).toSeconds();
          const dur = Number.isFinite(rawDurSec) ? Math.max(0.005, Math.min(30, rawDurSec)) : 0.25;
          const vel = ratchet > 1 ? velocity * (1 - r * 0.12) : velocity;
          if (isDrum) {
            if (!step.hit && !step.note) return;
            if (isMembrane) synth.triggerAttackRelease?.(note ?? "C1", dur, t, vel);
            else if (isMetal || isNoise) {
              const drumDurRaw = ratchet > 1 ? dur : (step.duration ?? (isMetal ? "32n" : "16n"));
              const drumDurSec = typeof drumDurRaw === "number" ? drumDurRaw : Tone.Time(drumDurRaw).toSeconds();
              const drumDur = Number.isFinite(drumDurSec) ? Math.max(0.005, Math.min(30, drumDurSec)) : 0.125;
              // MetalSynth inherits Instrument's pitched signature. NoiseSynth omits the pitch.
              if (isMetal) {
                const pitch = Array.isArray(note) ? note[0] : note;
                synth.triggerAttackRelease?.(pitch ?? 200, drumDur, t, vel);
              } else synth.triggerAttackRelease?.(drumDur, t, vel);
            } else synth.triggerAttackRelease?.(note ?? "C2", dur, t, vel);
          } else if (step.note) {
            synth.triggerAttackRelease?.(note, dur, t, vel);
          } else if (step.hit) {
            synth.triggerAttackRelease?.(this.tunedPitch("C3"), dur, t, vel);
          }
        }
      } catch (err) {
        track.playbackError = (err as Error).message;
        if (/exceeds maximum .*(?:budget|events)/.test(track.playbackError)) this.lostNotes.set(config.id, (this.lostNotes.get(config.id) ?? 0) + 1);
        console.warn(`Track ${config.id} playback error:`, (err as Error).message);
      }
    }, subdivision);

    // A rebuilt track keeps its place: the first track owns the bar clock (advanceBarClock).
    const order = existing ? [...this.tracks.keys()] : null;
    this.tracks.set(config.id, track);
    if (order) {
      const index = existingIndex < 0 ? order.length : existingIndex;
      order.splice(index, 0, config.id);
      const entries = order.map((k) => [k, this.tracks.get(k)!] as const);
      this.tracks.clear();
      for (const [k, v] of entries) this.tracks.set(k, v);
    }
    if (this.isPlaying) this.joinPlayback(track, subdivision, resume);
    this.mods.invalidate();

    this.sections.forEach((section) => {
      if (!section.trackPatterns[config.id]) {
        const [b, u] = section.timeSignature ?? this.timeSignature;
        section.trackPatterns[config.id] = expandToBars(config.pattern.notes, subdivision, section.bars, b, u);
      }
    });
    this.emitChange();
    return this.trackState(track);
  }

  /** Start a loop while the song runs, in phase with the parts already playing. */
  private joinPlayback(track: Track, subdivision: Subdivision, resume?: { stepIndex: number; subdivision: Subdivision; nextTick?: number }): void {
    // Positions are transport ticks: every loop sits on the grid that starts at tick 0, and
    // context time (what nextSubdivision returns) runs ahead of the song by the app's uptime.
    const now = Tone.getTransport().ticks;
    const step = subdivisionTicks(subdivision);
    const [beats, unit] = this.activeTimeSignature();
    const perBar = stepsPerBar(subdivision, beats, unit);
    const ownsClock = this.tracks.keys().next().value === track.config.id;
    let at: number;
    if (resume?.nextTick !== undefined) {
      // A new sound for a playing part carries on from the same moment.
      const scale = perBar / stepsPerBar(resume.subdivision, beats, unit);
      at = Math.ceil(resume.nextTick / step) * step;
      track.stepIndex = Math.ceil(resume.stepIndex * scale);
      if (ownsClock) this.barSteps = Math.ceil(this.barSteps * scale);
    } else {
      // A new part joins at the next bar, in the same bar of the phrase as everything else.
      const clock = ownsClock ? undefined : this.tracks.values().next().value;
      const clockSubdivision = clock?.config.pattern.subdivision ?? "16n";
      const clockPerBar = stepsPerBar(clockSubdivision, beats, unit);
      const left = (clockPerBar - (this.barSteps % clockPerBar)) % clockPerBar;
      at = clock?.nextTick === undefined ? Math.ceil(now / step) * step : clock.nextTick + left * subdivisionTicks(clockSubdivision);
      track.stepIndex = clock?.nextTick === undefined ? 0 : (this.currentBar + (left ? 1 : 0)) * perBar;
      if (ownsClock) this.barSteps = 0;
    }
    // A loop cannot start in the past; step over anything already due so it stays in phase.
    while (at <= now) {
      this.arrive(at, Tone.now());
      at += step;
      track.nextTick = at;
      track.stepIndex++;
      if (ownsClock) this.advanceBarClock(track, subdivision);
    }
    track.nextTick = at;
    track.loop.start(`${at}i`);
  }

  private scheduleStepDraw(trackId: string, step: number, time: number): void {
    if (this.stepListeners.length === 0 || Tone.getContext().isOffline) return;
    Tone.getDraw().schedule(() => {
      for (const l of this.stepListeners) l({ trackId, step });
    }, time);
  }

  /**
   * Only the first track's clock advances the bar counter; bars drive sections, automation and evolution.
   * `time` is the scheduled time of the step that completes the bar, so a section's tempo takes
   * effect one step later, exactly on the next bar line (not during the bar's last step).
   */
  private advanceBarClock(track: Track, subdivision: Subdivision, time?: number): void {
    const first = this.tracks.keys().next().value;
    if (first !== track.config.id) return;
    this.barSteps++;
    const [beats, unit] = this.activeTimeSignature();
    const perBar = stepsPerBar(subdivision, beats, unit);
    if (this.barSteps % perBar !== 0) return;
    this.totalBars++;
    this.currentBar++;
    const section = this.getCurrentSection();
    const loop = Tone.getContext().isOffline || time === undefined || this.deck.state().recording ? null : this.activeLoop();
    const back = loop && ((this.songBar() - 1) % this.totalSongBars()) + 1 === loop.end ? placeAt(this.shape(), barStart(this.shape(), loop.start)) : null;
    const nextSection = back ? this.sections.get(this.arrangement[back.index]) ?? null : section && this.currentBar >= section.bars ? this.sections.get(this.arrangement[(this.currentSectionIndex + 1) % this.arrangement.length]) : section;
    const [nextBeats, nextUnit] = nextSection?.timeSignature ?? this.timeSignature;
    const curSecondsPerBar = (60 / (section?.bpm ?? this.bpm)) * beats * (4 / unit);
    const secondsPerBar = (60 / (nextSection?.bpm ?? this.bpm)) * nextBeats * (4 / nextUnit);
    this.mods.onBar(this.totalBars, secondsPerBar);
    this.mods.setPositions(section ? this.currentBar / section.bars : (this.currentBar % 8) / 8, this.arrangement.length ? this.currentSectionIndex / this.arrangement.length : 0);
    this.runEvolution(curSecondsPerBar);
    // Finer parts still have steps to play before the bar line: `arrive` moves every part there.
    if (back || (section && this.currentBar >= section.bars)) {
      this.turn = { tick: track.nextTick!, bar: back?.bar };
      this.barSteps = 0;
      if (time !== undefined) this.applySectionTransport(time + Tone.Time(subdivision).toSeconds(), nextSection);
    }
    if (!Tone.getContext().isOffline) this.emitChange();
  }

  private anySynthSolo(): boolean {
    for (const t of this.tracks.values()) if (t.solo) return true;
    return false;
  }

  private anySolo(): boolean {
    return this.anySynthSolo() || this.deck.tracks.some((track) => track.solo);
  }

  private rebuildTrack(config: TrackConfig): void {
    const old = this.tracks.get(config.id);
    const muted = old?.muted ?? false;
    const solo = old?.solo ?? false;
    this.addTrack(config);
    const t = this.tracks.get(config.id)!;
    t.muted = muted;
    t.solo = solo;
    this.applySectionPatterns();
  }

  removeTrack(id: string, emit = true, keepMods = false): void {
    const track = this.tracks.get(id);
    if (!track) return;
    track.loop.stop();
    track.loop.dispose();
    track.synth.dispose();
    track.effects.forEach((n) => n.dispose());
    track.panner.dispose();
    track.channel.dispose();
    track.meter.dispose();
    this.tracks.delete(id);
    for (const path of this.parameterEdits.keys()) if (path.startsWith(`${id}.`)) this.parameterEdits.delete(path);
    this.mods.invalidate();
    if (!keepMods) {
      this.sections.forEach((s) => delete s.trackPatterns[id]);
      this.mods.removeForTrack(id);
      // A track recreated with the same id must not inherit the removed one's resize source.
      for (const key of [...this.sectionSources.keys()]) if (key.endsWith(`\u0000${id}`)) this.sectionSources.delete(key);
    }
    if (emit) this.emitChange();
  }

  /** A copy of a part right below it, with its effects, rules and what it plays in every section. */
  duplicateTrack(id: string): TrackState {
    const track = this.tracks.get(id);
    if (!track) throw new Error(`no track "${id}"`);
    const base = id.replace(/-copy(-\d+)?$/, "").slice(0, 48);
    let copy = `${base}-copy`;
    for (let n = 2; this.tracks.has(copy); n++) copy = `${base}-copy-${n}`;
    const patterns = [...this.sections.values()].flatMap((section) => (section.trackPatterns[id] ? [[section, structuredClone(section.trackPatterns[id])] as const] : []));
    this.assertSectionStepBudget(this.currentSectionSteps() + patterns.reduce((total, [, notes]) => total + notes.length, 0));
    this.addTrack({ ...structuredClone(track.config), id: copy, name: `${track.config.name.slice(0, 120)} copy` });
    for (const [section, notes] of patterns) section.trackPatterns[copy] = notes;
    const added = this.tracks.get(copy)!;
    added.seed = structuredClone(track.seed);
    added.rules = track.rules.map((rule) => ({ ...structuredClone(rule), fired: 0 }));
    added.muted = track.muted;
    added.solo = track.solo;
    // Synth settings changed since the part was made live here until it is saved.
    for (const [path, value] of [...this.parameterEdits]) if (path.startsWith(`${id}.`) && this.resolveParam(copy + path.slice(id.length))) this.setParam(copy + path.slice(id.length), value, 0);
    const order = [...this.tracks.keys()].filter((key) => key !== copy);
    order.splice(order.indexOf(id) + 1, 0, copy);
    const entries = order.map((key) => [key, this.tracks.get(key)!] as const);
    this.tracks.clear();
    for (const [key, value] of entries) this.tracks.set(key, value);
    this.applySectionPatterns();
    this.emitChange();
    return this.trackState(added);
  }

  trackMixValue(id: string, parameter: "volume" | "pan"): number {
    return this.tracks.get(id)?.config[parameter] ?? 0;
  }

  updateTrack(id: string, updates: Partial<Omit<TrackConfig, "id">> & { notes?: Step[] }): TrackState {
    const track = this.tracks.get(id);
    if (!track) throw new Error(`no track "${id}"`);
    if (updates.notes !== undefined && (!Array.isArray(updates.notes) || updates.notes.length > MAX_EXPANDED_STEPS)) {
      throw new Error(`track "${id}": pattern exceeds maximum length of ${MAX_EXPANDED_STEPS} steps`);
    }
    if (updates.pattern?.notes !== undefined && (!Array.isArray(updates.pattern.notes) || updates.pattern.notes.length > MAX_EXPANDED_STEPS)) {
      throw new Error(`track "${id}": pattern exceeds maximum length of ${MAX_EXPANDED_STEPS} steps`);
    }
    const currentSection = updates.notes ? this.getCurrentSection() : null;
    if (updates.notes && currentSection) {
      const prevLen = currentSection.trackPatterns[id]?.length ?? 0;
      this.assertSectionStepBudget(this.currentSectionSteps() - prevLen + updates.notes.length);
    }
    const safeVolume = updates.volume !== undefined ? clampFinite(updates.volume, track.config.volume, -60, 6) : track.config.volume;
    const safePan = updates.pan !== undefined ? clampFinite(updates.pan, track.config.pan ?? 0, -1, 1) : track.config.pan;
    const config: TrackConfig = {
      ...track.config,
      ...updates,
      id,
      volume: safeVolume,
      pan: safePan,
      pattern: { ...track.config.pattern, ...(updates.pattern ?? {}) },
    };
    if (updates.instrument && updates.instrument !== track.config.instrument) delete config.patchFx;
    if (updates.notes) config.pattern = { ...config.pattern, notes: updates.notes };

    const needsRebuild =
      (updates.instrument && updates.instrument !== track.config.instrument) || (updates.pattern?.subdivision && updates.pattern.subdivision !== track.config.pattern.subdivision) || updates.fx !== undefined;
    if (needsRebuild) {
      this.rebuildTrack(config);
      const rebuilt = this.tracks.get(id)!;
      if (updates.notes) {
        const section = this.getCurrentSection();
        if (section) {
          const prevLen = section.trackPatterns[id]?.length ?? 0;
          this.assertSectionStepBudget(this.currentSectionSteps() - prevLen + updates.notes.length);
          section.trackPatterns[id] = updates.notes;
        }
        rebuilt.seed = updates.notes.map((s) => ({ ...s }));
      }
      // addTrack starts from the base pattern; restore the playing section's pattern.
      this.applySectionPatterns();
      this.emitChange();
      return this.trackState(rebuilt);
    }
    track.config = config;
    if (updates.notes) {
      track.seed = updates.notes.map((s) => ({ ...s }));
      const section = this.getCurrentSection();
      if (section) section.trackPatterns[id] = updates.notes;
    }
    this.applySectionPatterns();
    if (updates.volume !== undefined) track.channel.volume.rampTo(safeVolume, 0.05);
    if (updates.pan !== undefined && !setResting(track.panner.pan, safePan ?? 0, 0.05)) track.panner.pan.rampTo(safePan ?? 0, 0.05);
    this.emitChange();
    return this.trackState(track);
  }

  setMute(id: string, muted: boolean): void {
    const t = this.tracks.get(id);
    if (!t) return;
    t.muted = muted;
    this.emitChange();
  }
  setSolo(id: string, solo: boolean): void {
    const t = this.tracks.get(id);
    if (!t) return;
    t.solo = solo;
    this.deck.refresh();
    this.emitChange();
  }

  audioStatus(): Record<string, unknown> {
    return {
      context: this.started ? Tone.getContext().state : "uninitialized",
      playing: this.isPlaying,
      tracks: [...this.tracks.values()].map((track) => ({
        id: track.config.id, instrument: track.config.instrument,
        muted: track.muted, solo: track.solo, volume: track.channel.volume.value,
        level: track.meter.getValue(), lastPlaybackError: track.playbackError,
      })),
    };
  }

  private trackState(t: Track): TrackState {
    return {
      isDrum: t.isDrum,
      id: t.config.id,
      name: t.config.name,
      instrument: t.config.instrument,
      volume: t.config.volume,
      pan: t.config.pan ?? 0,
      muted: t.muted,
      solo: t.solo,
      pattern: t.current,
      stepCount: t.current.notes.length,
      // The addressable chain: patch effects first, then track effects (<track>.fx.<index>).
      // Copies, because the UI store merges each update into the objects it was last given.
      fx: [...patchEffects(t.config), ...(t.config.fx ?? [])].map((fx) => ({ ...fx })),
      trackFx: (t.config.fx ?? []).map((fx) => ({ ...fx })),
      patchFxCount: t.patchFxCount,
      // Shallow copies so the UI store sees `fired` counters change.
      rules: t.rules.map((r) => ({ ...r })),
      modCount: this.mods.list().filter((m) => m.target.startsWith(`${t.config.id}.`) || (m.source.type === "follower" && m.source.track === t.config.id)).length,
    };
  }

  // --- Sections / arrangement ---
  createSection(id: string, name: string, bars: number, opts: { timeSignature?: [number, number]; bpm?: number } = {}): Section {
    if (!isSafeEngineKey(id)) throw new Error(`invalid section id "${String(id)}"`);
    if (!this.sections.has(id) && this.sections.size >= MAX_SECTIONS) {
      throw new Error(`section limit reached (maximum ${MAX_SECTIONS})`);
    }
    if (!Number.isFinite(bars) || bars < 1 || bars > MAX_SECTION_BARS) throw new Error(`section bars must be 1..${MAX_SECTION_BARS}`);
    if (opts.bpm !== undefined && (!Number.isFinite(opts.bpm) || opts.bpm < 40 || opts.bpm > 300)) {
      throw new Error("section bpm must be between 40 and 300");
    }
    bars = Math.floor(bars);
    const section: Section = { id, name, bars, timeSignature: opts.timeSignature === undefined ? undefined : meterOrThrow(opts.timeSignature), bpm: opts.bpm, trackPatterns: {} };
    const [b, u] = section.timeSignature ?? this.timeSignature;
    let projectedNewSteps = 0;
    this.tracks.forEach((t) => {
      if (t.config.pattern.notes.length > 0) {
        projectedNewSteps += Math.min(MAX_EXPANDED_STEPS, stepsPerBar(t.config.pattern.subdivision, b, u) * bars);
      }
    });
    this.assertSectionStepBudget(this.currentSectionSteps(id) + projectedNewSteps);
    this.tracks.forEach((t, trackId) => {
      section.trackPatterns[trackId] = expandToBars(t.config.pattern.notes, t.config.pattern.subdivision, bars, b, u);
    });
    this.sections.set(id, section);
    if (this.arrangement.length === 0) this.arrangement.push(id);
    this.emitChange();
    return section;
  }

  updateSection(id: string, updates: { name?: string; bars?: number; timeSignature?: [number, number] | null; bpm?: number | null }): Section {
    const s = this.sections.get(id);
    if (!s) throw new Error(`no section "${id}"`);
    if (updates.bpm !== undefined && updates.bpm !== null && (!Number.isFinite(updates.bpm) || updates.bpm < 40 || updates.bpm > 300)) {
      throw new Error("section bpm must be between 40 and 300");
    }
    const nextBars = updates.bars !== undefined
      ? (() => {
          if (!Number.isFinite(updates.bars) || updates.bars < 1 || updates.bars > MAX_SECTION_BARS) throw new Error(`section bars must be 1..${MAX_SECTION_BARS}`);
          return Math.floor(updates.bars);
        })()
      : s.bars;
    const nextTs = updates.timeSignature !== undefined ? (updates.timeSignature === null ? undefined : meterOrThrow(updates.timeSignature)) : s.timeSignature;
    const resized = updates.bars !== undefined || updates.timeSignature !== undefined;
    if (resized) {
      const [b, u] = nextTs ?? this.timeSignature;
      let projectedSectionSteps = 0;
      this.tracks.forEach((t, trackId) => {
        const notes = s.trackPatterns[trackId] ?? t.config.pattern.notes;
        if (notes.length > 0) {
          projectedSectionSteps += Math.min(MAX_EXPANDED_STEPS, stepsPerBar(t.config.pattern.subdivision, b, u) * nextBars);
        }
      });
      this.assertSectionStepBudget(this.currentSectionSteps(id) + projectedSectionSteps);
    }
    if (updates.name !== undefined) s.name = updates.name;
    s.bars = nextBars;
    s.timeSignature = nextTs;
    if (resized) {
      const [b, u] = s.timeSignature ?? this.timeSignature;
      this.tracks.forEach((t, trackId) => {
        const key = `${id}\u0000${trackId}`;
        const notes = s.trackPatterns[trackId] ?? t.config.pattern.notes;
        // Shrinking keeps the longer original; regrowing restores it while the
        // shorter pattern is still its unedited prefix (any edit invalidates it).
        const kept = this.sectionSources.get(key);
        const source = kept && kept.length > notes.length && notes.every((step, i) => JSON.stringify(step) === JSON.stringify(kept[i])) ? kept : notes;
        const next = expandToBars(source, t.config.pattern.subdivision, s.bars, b, u);
        if (next.length < source.length) {
          const prevKeptLen = kept?.length ?? 0;
          if (this.currentSectionSourceSteps() - prevKeptLen + source.length <= MAX_TOTAL_SECTION_STEPS) {
            this.sectionSources.set(key, source);
          }
        } else {
          this.sectionSources.delete(key);
        }
        s.trackPatterns[trackId] = next;
      });
    }
    if (updates.bpm !== undefined) s.bpm = updates.bpm ?? undefined;
    if (this.getCurrentSection()?.id === id) {
      // Playback reads each track's current pattern: refresh it for the resized section.
      if (resized) this.applySectionPatterns();
      this.applySectionTransport();
    }
    this.emitChange();
    return s;
  }

  removeSection(id: string): void {
    const currentId = this.getCurrentSection()?.id;
    const removedIndex = this.arrangement.indexOf(id);
    this.sections.delete(id);
    for (const key of [...this.sectionSources.keys()]) if (key.startsWith(`${id}\u0000`)) this.sectionSources.delete(key);
    this.arrangement = this.arrangement.filter((s) => s !== id);
    if (currentId === id) {
      this.currentSectionIndex = this.arrangement.length
        ? Math.min(removedIndex, this.arrangement.length - 1)
        : 0;
      this.turn = null;
      this.currentBar = 0;
      this.barSteps = 0;
      this.applySectionPatterns();
      this.applySectionTransport();
      this.notifySection();
    } else if (removedIndex >= 0 && removedIndex < this.currentSectionIndex) {
      this.currentSectionIndex--;
    }
    this.emitChange();
  }

  setSectionPattern(sectionId: string, trackId: string, notes: Step[]): void {
    const section = this.sections.get(sectionId);
    if (!section) throw new Error(`no section "${sectionId}"`);
    if (!this.tracks.has(trackId)) throw new Error(`no track "${trackId}"`);
    if (!Array.isArray(notes) || notes.length > MAX_EXPANDED_STEPS) {
      throw new Error(`section pattern exceeds maximum length of ${MAX_EXPANDED_STEPS} steps`);
    }
    const prevLen = section.trackPatterns[trackId]?.length ?? 0;
    this.assertSectionStepBudget(this.currentSectionSteps() - prevLen + notes.length);
    section.trackPatterns[trackId] = notes;
    if (this.getCurrentSection()?.id === sectionId) this.applySectionPatterns();
    this.emitChange();
  }

  setArrangement(sectionIds: string[]): void {
    if (!Array.isArray(sectionIds)) throw new Error("arrangement must be an array of section ids");
    if (sectionIds.length > MAX_ARRANGEMENT) throw new Error(`arrangement exceeds maximum length of ${MAX_ARRANGEMENT}`);
    const unknown = sectionIds.filter((id) => !this.sections.has(id));
    if (unknown.length) throw new Error(`unknown sections: ${unknown.join(", ")}`);
    // During playback keep the current section (and its bar) when it is still arranged; otherwise start over.
    const currentId = this.isPlaying ? this.getCurrentSection()?.id : undefined;
    this.arrangement = [...sectionIds];
    const kept = currentId === undefined ? -1 : this.arrangement.indexOf(currentId);
    if (kept >= 0) {
      this.currentSectionIndex = kept;
    } else {
      this.currentSectionIndex = 0;
      this.turn = null;
      this.currentBar = 0;
      this.barSteps = 0;
      this.lap = 0;
      this.cueOffset = 0;
      this.applySectionPatterns();
      this.applySectionTransport();
      this.notifySection();
    }
    this.emitChange();
  }

  getCurrentSection(): Section | null {
    if (this.arrangement.length === 0) return null;
    return this.sections.get(this.arrangement[this.currentSectionIndex % this.arrangement.length]) ?? null;
  }

  jumpToSection(idOrIndex: string | number): void {
    if (typeof idOrIndex === "number") {
      const n = Math.max(1, this.arrangement.length);
      this.currentSectionIndex = ((Math.trunc(idOrIndex) % n) + n) % n;
    } else {
      const idx = this.arrangement.indexOf(idOrIndex);
      if (idx < 0) throw new Error(`section "${idOrIndex}" is not in the arrangement`);
      this.currentSectionIndex = idx;
    }
    this.turn = null;
    this.lap = 0;
    this.cueOffset = 0;
    this.currentBar = 0;
    this.barSteps = 0;
    this.evolutionStepTokens = MAX_EVOLUTION_STEP_BUDGET;
    this.offlineEvolutionRemaining = MAX_OFFLINE_EVOLUTION_STEP_BUDGET;
    this.applySectionPatterns();
    this.applySectionTransport();
    this.deck.onJump(this.tracks.values().next().value?.nextTick ?? (this.started ? Tone.getTransport().ticks : 0));
    this.notifySection();
    this.emitChange();
  }

  private applySectionPatterns(): void {
    const section = this.getCurrentSection();
    this.tracks.forEach((track, id) => {
      const notes = section?.trackPatterns[id];
      track.current = notes ? { ...track.config.pattern, notes } : track.config.pattern;
    });
  }

  /** Apply the current section's meter/tempo overrides (or the song defaults), at `at` (the next bar line) when known. */
  private applySectionTransport(at?: number, section = this.getCurrentSection()): void {
    if (!this.started) return;
    const ts = section?.timeSignature ?? this.timeSignature;
    const transport = Tone.getTransport();
    const cur = transport.timeSignature;
    const curArr = Array.isArray(cur) ? cur : [cur, 4];
    if (curArr[0] !== ts[0] || curArr[1] !== ts[1]) transport.timeSignature = ts;
    const bpm = section?.bpm ?? this.bpm;
    if (at !== undefined) transport.bpm.setValueAtTime(bpm, at);
    else if (Math.abs(transport.bpm.value - bpm) > 0.01) transport.bpm.rampTo(bpm, 0.05);
    // A scheduled application lands on a bar line; an immediate one (rename, tempo edit) must not lose bar progress.
    if (at !== undefined) this.barSteps = 0;
  }

  private notifySection(): void {
    const payload = { section: this.getCurrentSection(), index: this.currentSectionIndex };
    for (const l of this.sectionListeners) l(payload);
  }

  // --- Evolution ---
  setEvolution(trackId: string, rules: EvolveRule[]): void {
    const t = this.tracks.get(trackId);
    if (!t) throw new Error(`no track "${trackId}"`);
    // Rules that survive (same id) keep their generation count, so max_generations still holds.
    const previous = new Map(t.rules.map((r) => [r.id, r.fired ?? 0]));
    t.rules = parseRules(rules).map((r) => ({ ...r, fired: previous.get(r.id) ?? 0 }));
    this.emitChange();
  }

  clearEvolution(trackId?: string): void {
    if (trackId) {
      const t = this.tracks.get(trackId);
      if (t) t.rules = [];
    } else this.tracks.forEach((t) => (t.rules = []));
    this.emitChange();
  }

  private evolveContext(t: Track): EvolveContext {
    return { key: this.key, scale: this.scale, isDrum: t.isDrum, seed: t.seed, subdivision: t.config.pattern.subdivision };
  }

  /** Run one rule's ops on a track right now; returns the resulting steps. */
  applyRule(trackId: string, rule: EvolveRule, stepBudget?: EvolutionStepBudget, emit = true): Step[] {
    const t = this.tracks.get(trackId);
    if (!t) throw new Error(`no track "${trackId}"`);
    const budget: EvolutionStepBudget = stepBudget ?? { remaining: MAX_EVOLUTION_STEP_BUDGET };
    const ctx = this.evolveContext(t);
    let steps: Step[] | null = null;
    const applied: string[] = [];
    for (const op of rule.ops) {
      if (budget.remaining <= 0) break;
      if (op.type === "param_walk") {
        budget.remaining = Math.max(0, budget.remaining - 1);
        const h = this.resolveParam(op.path);
        if (h) {
          const step = op.step ?? (h.max - h.min) * 0.05;
          const lo = op.min ?? h.min;
          const hi = op.max ?? h.max;
          const v = Math.max(lo, Math.min(hi, h.get() + (Math.random() * 2 - 1) * step));
          h.set(v, 0.1);
          applied.push(`${op.type}(${op.path}→${round(v)})`);
        }
        continue;
      }
      if (steps === null) {
        const cloneCost = Math.max(1, t.current.notes.length);
        if (budget.remaining < cloneCost) break;
        budget.remaining -= cloneCost;
        steps = t.current.notes.map((s) => ({ ...s }));
      }
      const beforeRemaining = budget.remaining;
      steps = applyOp(steps, op, ctx, budget);
      if (budget.remaining !== beforeRemaining) applied.push(op.type);
    }
    let resultSteps = t.current.notes;
    if (steps !== null) {
      steps = constrain(steps, rule, ctx);
      const section = this.getCurrentSection();
      if (section) {
        const prevLen = section.trackPatterns[trackId]?.length ?? 0;
        this.assertSectionStepBudget(this.currentSectionSteps() - prevLen + steps.length);
        section.trackPatterns[trackId] = steps;
      }
      t.current = { ...t.current, notes: steps };
      t.config.pattern = { ...t.config.pattern, notes: steps };
      resultSteps = steps;
    }
    if (applied.length > 0) {
      rule.fired = (rule.fired ?? 0) + 1;
      const ev: EvolveEvent = { trackId, ruleId: rule.id, ops: applied, bar: this.totalBars };
      for (const l of this.evolveListeners) l(ev);
    }
    if (emit) this.emitChange();
    return resultSteps;
  }

  /** Apply all attached evolution rules on a track under shared op and step-work budgets. */
  applyAllRules(trackId: string): Step[] {
    const t = this.tracks.get(trackId);
    if (!t) throw new Error(`no track "${trackId}"`);
    let opsRun = 0;
    const stepBudget: EvolutionStepBudget = { remaining: MAX_EVOLUTION_STEP_BUDGET };
    let last = t.current.notes;
    let ranAny = false;
    try {
      for (const rule of t.rules) {
        if (opsRun >= MAX_EVOLUTION_OPS_PER_BAR || stepBudget.remaining <= 0) break;
        const ruleOps = Math.max(1, rule.ops.length);
        if (opsRun + ruleOps > MAX_EVOLUTION_OPS_PER_BAR) break;
        opsRun += ruleOps;
        last = this.applyRule(trackId, rule, stepBudget, false);
        ranAny = true;
      }
      return last;
    } finally {
      if (ranAny) this.emitChange();
    }
  }

  /**
   * "Evolve now" from the UI: apply the track's live rule at `index` (the UI holds
   * copies), honouring max_generations and counting the generation like a bar would.
   */
  evolveNow(trackId: string, index: number): Step[] | null {
    const rule = this.tracks.get(trackId)?.rules[index];
    if (!rule) return null;
    if (rule.max_generations !== undefined && (rule.fired ?? 0) >= rule.max_generations) return null;
    try {
      return this.applyRule(trackId, rule);
    } catch (err) {
      // A malformed or stale rule must not throw out of a UI click; same handling as runEvolution.
      console.warn(`evolution ${trackId}/${rule.id}:`, (err as Error).message);
      return null;
    }
  }

  /** Called on every bar boundary, rate-limited by bar duration and capped cumulatively in offline renders. */
  private runEvolution(barSeconds = 1): void {
    const refill = Math.floor(Math.max(0, Number.isFinite(barSeconds) ? barSeconds : 1) * MAX_EVOLUTION_STEPS_PER_SECOND);
    this.evolutionStepTokens = Math.min(MAX_EVOLUTION_STEP_BUDGET, this.evolutionStepTokens + refill);
    const isOffline = Boolean(Tone.getContext().isOffline);
    const available = isOffline
      ? Math.min(this.evolutionStepTokens, this.offlineEvolutionRemaining)
      : this.evolutionStepTokens;
    if (available <= 0) return;
    let opsRun = 0;
    const stepBudget: EvolutionStepBudget = { remaining: available };
    try {
      for (const [id, t] of this.tracks) {
        for (const rule of t.rules) {
          if (opsRun >= MAX_EVOLUTION_OPS_PER_BAR || stepBudget.remaining <= 0) return;
          if (rule.max_generations !== undefined && (rule.fired ?? 0) >= rule.max_generations) continue;
          // `every` counts section-local bars (currentBar restarts with each section).
          if (this.currentBar % rule.every !== 0) continue;
          if ((rule.prob ?? 1) < 1 && Math.random() > (rule.prob ?? 1)) continue;
          const ruleOps = Math.max(1, rule.ops.length);
          if (opsRun + ruleOps > MAX_EVOLUTION_OPS_PER_BAR) return;
          opsRun += ruleOps;
          try {
            this.applyRule(id, rule, stepBudget, false);
          } catch (err) {
            console.warn(`evolution ${id}/${rule.id}:`, (err as Error).message);
          }
        }
      }
    } finally {
      const used = Math.max(0, available - stepBudget.remaining);
      this.evolutionStepTokens = Math.max(0, this.evolutionStepTokens - used);
      if (isOffline) {
        this.offlineEvolutionRemaining = Math.max(0, this.offlineEvolutionRemaining - used);
      }
    }
  }

  // --- Generative one-shots (kept from the first pass) ---
  mutate(trackId: string, mutation: string, params: Record<string, unknown> = {}): Step[] {
    const map: Record<string, () => EvolveRule["ops"][number]> = {
      dropout: () => ({ type: "dropout", probability: num(params.probability, 0.15) }),
      humanize: () => ({ type: "humanize", amount: num(params.amount, 0.12), timing: num(params.timing, 0) }),
      reverse: () => ({ type: "reverse" }),
      rotate: () => ({ type: "rotate", steps: num(params.steps, 1) }),
      euclidean: () => ({ type: "euclid_morph", delta: 0, min: num(params.hits, 5), max: num(params.hits, 5), rotation: num(params.rotation, 0) }),
      density: () => ({ type: "density", density: num(params.density, 0.5) }),
      markov: () => ({ type: "markov", order: num(params.order, 1), temperature: num(params.temperature, 1), length: num(params.length, 0) || undefined }),
      cellular: () => ({ type: "cellular", rule: num(params.rule, 90) }),
      lsystem: () => ({ type: "lsystem", depth: num(params.depth, 2), octave: num(params.octave, 4) }),
      genetic: () => ({ type: "genetic", density: params.density as number | undefined, syncopation: params.syncopation as number | undefined, similarity: params.similarity as number | undefined }),
      transpose: () => ({ type: "transpose_scale", degrees: num(params.degrees, 1) }),
      stutter: () => ({ type: "stutter", probability: num(params.probability, 0.15), max_ratchet: num(params.max_ratchet, 3) }),
      probability: () => ({ type: "probability", prob: params.prob as number | undefined, delta: params.delta as number | undefined }),
      reset: () => ({ type: "reset" }),
    };
    const make = Object.hasOwn(map, mutation) ? map[mutation] : undefined;
    if (!make) throw new Error(`unknown mutation "${mutation}". Known: ${Object.keys(map).join(", ")}`);
    return this.applyRule(trackId, { id: `once-${mutation}`, every: 1, ops: [make()] });
  }

  // --- State / persistence ---
  getState(): SongState {
    const tracks = [...this.tracks.values()].map((t) => this.trackState(t));
    const sections = [...this.sections.values()].map((s) => ({ id: s.id, name: s.name, bars: s.bars, timeSignature: s.timeSignature, bpm: s.bpm, trackIds: Object.keys(s.trackPatterns) }));
    const customPatches = Object.entries(INSTRUMENT_PRESETS)
      .filter(([, p]) => p.custom)
      .map(([id, p]) => ({ id, type: p.type, effects: (p.effects ?? []).map((fx) => ({ ...fx })) }));
    return {
      ...this.deck.state(),
      bpm: this.bpm,
      timeSignature: this.timeSignature,
      key: this.key,
      scale: this.scale,
      tuning: this.tuning,
      isPlaying: this.isPlaying,
      loop: this.loopRange && fitLoop(this.loopRange, this.totalSongBars()),
      masterVolume: this.masterVolume(),
      tracks,
      sections,
      arrangement: [...this.arrangement],
      currentSectionIndex: this.currentSectionIndex,
      currentSection: this.getCurrentSection()?.id ?? null,
      // The count reaches the end of a section a step before the section changes.
      currentBar: Math.min(this.currentBar, (this.getCurrentSection()?.bars ?? Infinity) - 1),
      totalBars: this.totalBars,
      customPatches,
      masterFx: this.masterFxConfig.map((fx) => ({ ...fx })),
      modulations: this.mods.list(),
      automations: [...this.mods.automations.values()],
      macros: Object.fromEntries(this.mods.macros),
    };
  }

  exportSong(name?: string, visuals?: string): SongFile {
    return {
      version: 3,
      name,
      timestamp: Date.now(),
      bpm: this.bpm,
      timeSignature: this.timeSignature,
      key: this.key,
      scale: this.scale,
      ...(isDefaultTuning(this.tuning) ? {} : { tuning: this.tuning }),
      tracks: [...this.tracks.values()].map((t) => ({ ...t.config, muted: t.muted, solo: t.solo, rules: t.rules, seed: t.seed })),
      sections: [...this.sections.values()].map((s) => ({ ...s, trackPatterns: { ...s.trackPatterns } })),
      arrangement: [...this.arrangement],
      customPatches: Object.entries(INSTRUMENT_PRESETS)
        .filter(([, p]) => p.custom)
        .map(([id, p]) => ({ id, ...p })),
      masterFx: this.masterFxConfig,
      ...(this.masterVolume() === 0 ? {} : { masterVolume: this.masterVolume() }),
      modulations: this.mods.list(),
      macros: Object.fromEntries(this.mods.macros),
      visuals,
      automations: [...this.mods.automations.values()],
      ...(this.deck.tracks.length ? { audioTracks: this.deck.state().audioTracks } : {}),
      ...(this.mastering ? { mastering: this.mastering } : {}),
    };
  }

  captureEditState(): string {
    const { timestamp, ...song } = this.exportSong();
    return JSON.stringify({ song, sectionSources: [...this.sectionSources], parameters: [...this.parameterEdits] });
  }

  async restoreEditState(snapshot: string): Promise<void> {
    const { song, sectionSources, parameters } = JSON.parse(snapshot) as {
      song: SongFile;
      sectionSources: [string, Step[]][];
      parameters: [string, number][];
    };
    const playing = this.isPlaying;
    const section = this.getCurrentSection()?.id;
    const at = this.place();
    const loop = this.loopRange;
    await this.importSong(song, true);
    this.loopRange = loop;
    this.sectionSources = new Map(sectionSources);
    for (const [path, value] of parameters) {
      if (this.resolveParam(path)) this.setParam(path, value, 0);
    }
    // Undo keeps the playhead where it is, following its section if that moved.
    const index = section === undefined || this.arrangement[at.index] === section ? at.index : this.arrangement.indexOf(section);
    if (index === at.index) this.locate(barStart(this.shape(), at.bar) + at.offset);
    else if (index >= 0) this.jumpToSection(index);
    if (playing) await this.play();
  }

  async importSong(song: SongFile, restoreHistory = false): Promise<void> {
    if (!song || typeof song !== "object" || Array.isArray(song)) {
      throw new Error("song file must be a JSON object");
    }
    // Parse every track before tearing anything down so a malformed file leaves the current song intact.
    const rawTracks = Array.isArray(song.tracks) ? song.tracks.slice(0, MAX_TRACKS) : [];
    const tracks = rawTracks.map((t) => {
      if (!t || typeof t !== "object" || Array.isArray(t)) throw new Error("song track entry must be an object");
      const { muted, solo, rules, seed, id, name, instrument, volume, pan, fx, patchFx, pattern } = t as Partial<SongFile["tracks"][number]>;
      if (!isSafeEngineKey(id) || id === "bpm" || id === "master") {
        throw new Error(`invalid track id "${String(id)}"`);
      }
      const rawInstrument = typeof instrument === "string" && instrument.trim() ? instrument.trim().slice(0, 128) : "synth";
      const safeInstrument = isSafeEngineKey(rawInstrument) ? rawInstrument : "synth";
      const safeName = typeof name === "string" && name.trim() ? name.trim().slice(0, 128) : id;
      // A song file can carry anything: unknown subdivisions fall back to 16n instead of producing an empty loop.
      const subdivision = pattern?.subdivision && Object.hasOwn(STEPS_PER_BAR, pattern.subdivision) ? pattern.subdivision : "16n";
      const parsedNotes = parseSteps(pattern?.notes ?? []);
      const parsedSeed = seed !== undefined ? parseSteps(seed) : undefined;
      return {
        muted: Boolean(muted),
        solo: Boolean(solo),
        rules,
        seed: parsedSeed,
        config: {
          id,
          name: safeName,
          instrument: safeInstrument,
          volume: clampFinite(volume, -8, -60, 6),
          pan: clampFinite(pan, 0, -1, 1),
          fx: sanitizeFxList(fx),
          ...(Array.isArray(patchFx) ? { patchFx: sanitizeFxList(patchFx) } : {}),
          pattern: { subdivision, notes: parsedNotes },
        },
      };
    });
    // Preflight aggregate effect/reverb/worklet budget across all imported tracks + masterFx before tearing down state.
    const rawPatches = Array.isArray(song.customPatches) ? song.customPatches.slice(0, MAX_CUSTOM_PATCHES) : [];
    const incomingPatchFx = new Map<string, { effects: EffectConfig[]; type: SynthType }>();
    for (const patch of rawPatches) {
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) continue;
      const { id, type, effects } = patch;
      if (!isSafeEngineKey(id) || !isAllowedSynthType(type)) continue;
      if (Object.hasOwn(INSTRUMENT_PRESETS, id) && INSTRUMENT_PRESETS[id].custom !== true) continue;
      incomingPatchFx.set(id, { effects: sanitizeFxList(effects), type });
    }
    const sanitizedMasterFx = sanitizeFxList(song.masterFx);
    const totalImportFx = fxResourceUsage(sanitizedMasterFx);
    for (const { config } of tracks) {
      const customPatch = incomingPatchFx.get(config.instrument);
      const builtinPreset =
        !customPatch && Object.hasOwn(INSTRUMENT_PRESETS, config.instrument) && INSTRUMENT_PRESETS[config.instrument].custom !== true
          ? INSTRUMENT_PRESETS[config.instrument]
          : undefined;
      const patchFx = config.patchFx ?? customPatch?.effects ?? builtinPreset?.effects;
      const synthType = customPatch?.type ?? builtinPreset?.type;
      const u = fxResourceUsage([...(patchFx ?? []), ...(config.fx ?? [])], synthType);
      totalImportFx.effects += u.effects;
      totalImportFx.reverbs += u.reverbs;
      totalImportFx.reverbSeconds += u.reverbSeconds;
      totalImportFx.worklets += u.worklets;
    }
    if (totalImportFx.effects > MAX_TOTAL_EFFECTS) {
      throw new Error(`song exceeds maximum of ${MAX_TOTAL_EFFECTS} live effects (${totalImportFx.effects})`);
    }
    if (totalImportFx.reverbs > MAX_TOTAL_REVERBS) {
      throw new Error(`song exceeds maximum of ${MAX_TOTAL_REVERBS} live reverbs (${totalImportFx.reverbs})`);
    }
    if (totalImportFx.reverbSeconds > MAX_TOTAL_REVERB_SECONDS) {
      throw new Error(`song exceeds maximum reverb IR budget of ${MAX_TOTAL_REVERB_SECONDS}s (${Math.round(totalImportFx.reverbSeconds * 10) / 10}s)`);
    }
    if (totalImportFx.worklets > MAX_TOTAL_WORKLETS) {
      throw new Error(`song exceeds maximum of ${MAX_TOTAL_WORKLETS} live AudioWorklet nodes (${totalImportFx.worklets})`);
    }
    this.playGeneration++;
    await this.init(false);
    this.stop();
    this.mods.clear();
    this.mods.macros.clear();
    [...this.tracks.keys()].forEach((id) => this.removeTrack(id, false));
    this.setMasterFx([]);
    this.loopRange = null;
    this.masterGain = Math.min(MAX_MASTER_GAIN, MASTER_GAIN * 10 ** (clampFinite(song.masterVolume, 0, -60, 6) / 20));
    if (this.master) this.master.gain.value = this.masterGain;
    this.deck.load(song.audioTracks);
    this.mastering = song.mastering === undefined ? null : parseMaster(song.mastering);
    this.sections.clear();
    this.sectionSources.clear();
    this.parameterEdits.clear();
    this.arrangement = [];
    this.currentSectionIndex = 0;
    this.totalBars = 0;
    this.evolutionStepTokens = MAX_EVOLUTION_STEP_BUDGET;
    this.offlineEvolutionRemaining = MAX_OFFLINE_EVOLUTION_STEP_BUDGET;
    this.bpm = clampFinite(song.bpm, 120, 40, 300);
    Tone.getTransport().bpm.value = this.bpm;
    // A song file with a broken meter falls back to 4/4 rather than stalling the bar clock.
    this.timeSignature = isValidMeter(song.timeSignature) ? song.timeSignature : [4, 4];
    Tone.getTransport().timeSignature = this.timeSignature;
    this.key = typeof song.key === "string" && song.key.trim() ? song.key.trim().slice(0, 32) : "C";
    this.scale = typeof song.scale === "string" && song.scale.trim() ? song.scale.trim().slice(0, 32) : "minor";
    try {
      this.tuning = parseTuning(song.tuning);
    } catch (err) {
      console.warn("skip song tuning:", (err as Error).message);
      this.tuning = defaultTuning();
    }
    for (const [id, preset] of Object.entries(INSTRUMENT_PRESETS)) {
      if (preset.custom) delete INSTRUMENT_PRESETS[id];
    }
    for (const patch of rawPatches) {
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) continue;
      const { id, type, options, effects, name } = patch;
      if (!isSafeEngineKey(id) || !isAllowedSynthType(type)) {
        console.warn(`skip invalid custom patch ${String(id)}`);
        continue;
      }
      // Never allow an imported song file to overwrite or hijack a built-in/library preset.
      if (Object.hasOwn(INSTRUMENT_PRESETS, id) && INSTRUMENT_PRESETS[id].custom !== true) {
        console.warn(`skip custom patch overriding built-in preset ${id}`);
        continue;
      }
      INSTRUMENT_PRESETS[id] = {
        type,
        options: sanitizePlainOptions(options, type),
        effects: sanitizeFxList(effects),
        custom: true,
        name: typeof name === "string" && name.trim() ? name.trim().slice(0, 128) : id,
      };
    }
    const boundedAutos = Array.isArray(song.automations) ? song.automations.slice(0, MAX_AUTOMATIONS) : [];
    const boundedMods = Array.isArray(song.modulations) ? song.modulations.slice(0, MAX_MODULATIONS) : [];
    const movesDelayTime =
      boundedAutos.some((a) => a && typeof a === "object" && typeof (a as { target?: unknown }).target === "string" && (a as { target: string }).target.includes("delayTime")) ||
      boundedMods.some((m) => m && typeof m === "object" && typeof (m as { target?: unknown }).target === "string" && (m as { target: string }).target.includes("delayTime")) ||
      tracks.some(({ rules }) => {
        if (!rules) return false;
        if (typeof rules === "string") return (rules as string).length > 65_536 || (rules as string).includes("delayTime");
        if (!Array.isArray(rules)) return false;
        return rules.slice(0, 32).some((rule) =>
          rule && typeof rule === "object" && Array.isArray((rule as { ops?: unknown }).ops) &&
          ((rule as { ops: unknown[] }).ops).slice(0, 32).some((op) =>
            op && typeof op === "object" && typeof (op as { path?: unknown }).path === "string" && (op as { path: string }).path.includes("delayTime"),
          ),
        );
      });
    this.delaysStay = Tone.getContext().isOffline && !movesDelayTime;
    for (const { muted, solo, rules, seed, config } of tracks) {
      try {
        this.addTrack(config);
      } catch (err) {
        console.warn(`skip track ${String(config.id)}:`, (err as Error).message);
        continue;
      }
      const track = this.tracks.get(config.id)!;
      if (muted) track.muted = true;
      if (solo) track.solo = true;
      if (rules) {
        try {
          track.rules = parseRules(rules).map((r, index) => ({ ...r, fired: restoreHistory ? rules[index]?.fired ?? 0 : 0 }));
        } catch (err) {
          console.warn(`skip rules for track ${config.id}:`, (err as Error).message);
        }
      }
      if (seed) track.seed = seed;
    }
    const rawSections = Array.isArray(song.sections) ? song.sections.slice(0, MAX_SECTIONS) : [];
    let importedSectionSteps = 0;
    for (const s of rawSections) {
      if (!s || typeof s !== "object" || Array.isArray(s) || !isSafeEngineKey(s.id)) continue;
      // A section needs a whole, bounded number of bars so the bar clock and pattern expansion stay bounded.
      const bars = Number.isFinite(s.bars) && s.bars >= 1 ? Math.min(MAX_SECTION_BARS, Math.floor(s.bars)) : 4;
      const bpm = typeof s.bpm === "number" && Number.isFinite(s.bpm) ? Math.max(40, Math.min(300, s.bpm)) : undefined;
      const cleanPatterns: Record<string, Step[]> = {};
      if (s.trackPatterns && typeof s.trackPatterns === "object" && !Array.isArray(s.trackPatterns)) {
        let parsedCount = 0;
        for (const [trackId, patternSteps] of Object.entries(s.trackPatterns)) {
          if (!isSafeEngineKey(trackId) || !this.tracks.has(trackId)) continue;
          if (parsedCount >= MAX_TRACKS) break;
          parsedCount++;
          try {
            const remaining = MAX_TOTAL_SECTION_STEPS - importedSectionSteps;
            if (remaining <= 0) {
              console.warn(`skip section ${s.id} pattern for ${trackId}: aggregate section step budget exceeded`);
              continue;
            }
            // Section patterns legitimately expand up to MAX_EXPANDED_STEPS (e.g., 256 bars of 32n = 8192 steps).
            const parsed = parseSteps(patternSteps, Math.min(MAX_EXPANDED_STEPS, remaining));
            cleanPatterns[trackId] = parsed;
            importedSectionSteps += parsed.length;
          } catch (err) {
            console.warn(`skip section ${s.id} pattern for ${trackId}:`, (err as Error).message);
          }
        }
      }
      this.sections.set(s.id, {
        id: s.id,
        name: typeof s.name === "string" && s.name.trim() ? s.name.trim().slice(0, 128) : s.id,
        bars,
        timeSignature: isValidMeter(s.timeSignature) ? s.timeSignature : undefined,
        bpm,
        trackPatterns: cleanPatterns,
      });
    }
    const rawArrangement = Array.isArray(song.arrangement) ? song.arrangement.slice(0, MAX_ARRANGEMENT) : [];
    this.arrangement = rawArrangement.filter((id): id is string => typeof id === "string" && this.sections.has(id));
    this.setMasterFx(sanitizedMasterFx);
    if (song.macros && typeof song.macros === "object" && !Array.isArray(song.macros)) {
      for (const [k, v] of Object.entries(song.macros).slice(0, MAX_MACROS)) {
        if (isSafeEngineKey(k) && typeof v === "number" && Number.isFinite(v)) this.mods.setMacro(k, v);
      }
    }
    const rawMods = Array.isArray(song.modulations) ? song.modulations.slice(0, MAX_MODULATIONS) : [];
    for (const m of rawMods) {
      if (!m || typeof m !== "object" || Array.isArray(m) || !isSafeEngineKey(m.id)) continue;
      try {
        this.mods.add(m);
      } catch (err) {
        console.warn("skip modulation", m.id, (err as Error).message);
      }
    }
    const rawAutos = Array.isArray(song.automations) ? song.automations.slice(0, MAX_AUTOMATIONS) : [];
    for (const automation of rawAutos) {
      if (!automation || typeof automation !== "object" || Array.isArray(automation) || !isSafeEngineKey(automation.id)) continue;
      try {
        this.mods.addAutomation(automation, 0);
      } catch (err) {
        console.warn("skip automation", automation.id, (err as Error).message);
      }
    }
    this.applySectionPatterns();
    this.applySectionTransport();
    this.emitChange();
  }

  clear(options?: { purgeUnsavedTakes?: boolean }): void {
    this.stop();
    this.loopRange = null;
    this.masterGain = MASTER_GAIN;
    if (this.master) this.master.gain.value = MASTER_GAIN;
    if (options?.purgeUnsavedTakes) this.deck.purge();
    else this.deck.load([]);
    this.mastering = null;
    this.mods.clear();
    this.mods.macros.clear();
    [...this.tracks.keys()].forEach((id) => this.removeTrack(id, false));
    if (this.started) this.setMasterFx([]);
    else {
      this.masterFxConfig = [];
      this.masterFxBudget = { effects: 0, reverbs: 0, reverbSeconds: 0, worklets: 0 };
    }
    for (const [id, preset] of Object.entries(INSTRUMENT_PRESETS)) {
      if (preset.custom) delete INSTRUMENT_PRESETS[id];
    }
    this.sections.clear();
    this.sectionSources.clear();
    this.parameterEdits.clear();
    this.arrangement = [];
    this.currentSectionIndex = 0;
    this.totalBars = 0;
    this.evolutionStepTokens = MAX_EVOLUTION_STEP_BUDGET;
    this.offlineEvolutionRemaining = MAX_OFFLINE_EVOLUTION_STEP_BUDGET;
    this.delaysStay = false;
    this.emitChange();
  }

  /** Average level 0..1 from the FFT, for meters. */
  level(): number {
    if (!this.analyser) return 0;
    const values = this.analyser.getValue() as Float32Array;
    let sum = 0;
    for (const v of values) sum += Math.max(0, (v + 100) / 100);
    return Math.min(1, sum / values.length);
  }
}

function num(v: unknown, d: number): number {
  return typeof v === "number" ? v : typeof v === "string" && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : d;
}
function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}
function readPath(obj: unknown, path: string[]): unknown {
  let cur = obj;
  for (const p of path) {
    if (!isSafeParamSegment(p) || !cur || typeof cur !== "object" || p in Object.prototype) return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}
function writePath(obj: Record<string, unknown>, path: string[], value: unknown): void {
  if (path.length === 0 || !path.every(isSafeParamSegment)) return;
  let cur: Record<string, unknown> = obj;
  for (const p of path.slice(0, -1)) {
    if (p in Object.prototype) return;
    const next = cur[p];
    if (!next || typeof next !== "object") return;
    cur = next as Record<string, unknown>;
  }
  const leaf = path[path.length - 1];
  if (leaf in Object.prototype) return;
  cur[leaf] = value;
}
function nest(path: string[], value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (path.length === 0 || !path.every(isSafeParamSegment)) return out;
  let cur = out;
  path.forEach((p, i) => {
    if (i === path.length - 1) cur[p] = value;
    else {
      const child: Record<string, unknown> = {};
      cur[p] = child;
      cur = child;
    }
  });
  return out;
}
function safeGet(holder: { get?: () => Record<string, unknown> }): Record<string, unknown> {
  try {
    return holder.get ? holder.get() : {};
  } catch {
    return {};
  }
}

export const engine = new AudioEngine();
