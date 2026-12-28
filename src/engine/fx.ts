import type { EffectConfig } from "./presets.ts";

/**
 * What an effects chain is and how it may be changed, without any audio. The
 * engine, the producer's tools, the CLI and the interface all go through here.
 *
 * A track plays its instrument's own effects and then the track's. Both are one
 * chain, numbered from 0 (`<track>.fx.<index>`), and `own` is where the track's
 * part starts. Changing an instrument's effect changes it for that track only.
 */

export interface FxSetting {
  min: number;
  max: number;
  value: number;
  /** Also takes note lengths such as "8n." */
  notes?: true;
  /** Whole numbers only. */
  whole?: true;
  /** Changing it rebuilds the effect, so controls should wait until the value is settled. */
  heavy?: true;
}
export interface FxType {
  label: string;
  settings: Record<string, FxSetting>;
  choices?: Record<string, readonly (string | number)[]>;
}

const s = (value: number, min: number, max: number, extra: Partial<FxSetting> = {}): FxSetting => ({ value, min, max, ...extra });
const wet = (value = 1) => ({ wet: s(value, 0, 1) });

/** Every effect with its settings: range and starting value. */
export const FX_TYPES: Record<string, FxType> = {
  reverb: { label: "Reverb", settings: { decay: s(2.5, 0.01, 30, { heavy: true }), preDelay: s(0.01, 0, 2, { heavy: true }), ...wet(0.3) } },
  freeverb: { label: "Room reverb", settings: { roomSize: s(0.7, 0, 0.99), dampening: s(3000, 20, 20000, { heavy: true }), ...wet() } },
  delay: { label: "Delay", settings: { delayTime: s(0.25, 0, 2, { notes: true }), feedback: s(0.3, 0, 0.95), ...wet() } },
  pingpong: { label: "Ping-pong delay", settings: { delayTime: s(0.25, 0, 2, { notes: true }), feedback: s(0.3, 0, 0.95), ...wet() } },
  chorus: { label: "Chorus", settings: { frequency: s(1.5, 0.01, 40), delayTime: s(3.5, 0, 20), depth: s(0.7, 0, 1), ...wet() } },
  vibrato: { label: "Vibrato", settings: { frequency: s(5, 0.01, 40), depth: s(0.1, 0, 1), ...wet() } },
  distortion: { label: "Distortion", settings: { distortion: s(0.4, 0, 1, { heavy: true }), ...wet() } },
  saturation: { label: "Saturation", settings: { order: s(3, 1, 100, { whole: true, heavy: true }), ...wet(0.3) } },
  phaser: { label: "Phaser", settings: { frequency: s(0.5, 0.01, 40), octaves: s(3, 0, 8), baseFrequency: s(350, 20, 20000), ...wet() } },
  tremolo: { label: "Tremolo", settings: { frequency: s(9, 0.01, 40), depth: s(0.75, 0, 1), ...wet() } },
  bitcrusher: { label: "Bitcrusher", settings: { bits: s(4, 1, 16, { whole: true }), ...wet() } },
  autofilter: { label: "Auto filter", settings: { frequency: s(2, 0.01, 40, { notes: true }), baseFrequency: s(200, 20, 20000), octaves: s(4, 0, 8), depth: s(1, 0, 1), ...wet() } },
  autopanner: { label: "Auto pan", settings: { frequency: s(2, 0.01, 40, { notes: true }), depth: s(1, 0, 1), ...wet() } },
  autowah: { label: "Auto wah", settings: { baseFrequency: s(100, 20, 20000), octaves: s(6, 0, 8), sensitivity: s(0, -40, 0), ...wet() } },
  stereowidener: { label: "Stereo width", settings: { width: s(0.75, 0, 1), ...wet() } },
  pitchshift: { label: "Pitch shift", settings: { pitch: s(0, -48, 48), windowSize: s(0.1, 0.03, 0.1), feedback: s(0, 0, 0.95), ...wet() } },
  eq: { label: "EQ", settings: { low: s(0, -24, 24), mid: s(0, -24, 24), high: s(0, -24, 24), lowFrequency: s(250, 20, 5000), highFrequency: s(2500, 500, 20000) } },
  compressor: { label: "Compressor", settings: { threshold: s(-24, -60, 0), ratio: s(4, 1, 20), attack: s(0.003, 0, 1), release: s(0.25, 0.01, 5), knee: s(30, 0, 40) } },
  limiter: { label: "Limiter", settings: { threshold: s(-1, -60, 0) } },
  gate: { label: "Gate", settings: { threshold: s(-40, -100, 0), smoothing: s(0.1, 0.001, 1, { heavy: true }) } },
  filter: {
    label: "Filter",
    settings: { frequency: s(800, 20, 20000), Q: s(1, 0.1, 24) },
    choices: { filterType: ["lowpass", "highpass", "bandpass", "lowshelf", "highshelf", "notch", "allpass", "peaking"], rolloff: [-12, -24, -48, -96] },
  },
  gain: { label: "Gain", settings: { gain: s(1, 0, 2) } },
};
const ALIASES: Record<string, string> = { feedbackdelay: "delay", chebyshev: "saturation", eq3: "eq" };

export const MAX_FX_PER_CHAIN = 32;

export function fxType(type: unknown): string | null {
  if (typeof type !== "string") return null;
  const key = type.trim().toLowerCase();
  const name = Object.hasOwn(ALIASES, key) ? ALIASES[key] : key;
  return Object.hasOwn(FX_TYPES, name) ? name : null;
}

export const isBypassed = (fx: EffectConfig): boolean => fx.bypass === true;

const NOTE_LENGTH = /^\d+(?:\.\d+)?(?:n\.?|t|m|s|hz)$/i;

/** Read one setting, or say what would have been valid. */
function readSetting(type: string, name: string, value: unknown): number | string {
  const spec = FX_TYPES[type];
  if (spec.choices && Object.hasOwn(spec.choices, name)) {
    const options = spec.choices[name];
    const found = options.find((option) => String(option) === String(value));
    if (found === undefined) throw new Error(`${type} ${name} must be one of ${options.join(", ")}`);
    return found;
  }
  if (!Object.hasOwn(spec.settings, name)) {
    throw new Error(`${type} has no setting "${name.slice(0, 64)}". Settings: ${[...Object.keys(spec.settings), ...Object.keys(spec.choices ?? {})].join(", ")}`);
  }
  const { min, max, notes, whole } = spec.settings[name];
  if (typeof value === "string" && notes && value.length <= 16 && NOTE_LENGTH.test(value.trim())) return value.trim();
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${type} ${name} must be a number from ${min} to ${max}${notes ? ' or a note length like "8n."' : ""}`);
  const clamped = Math.max(min, Math.min(max, value));
  return whole ? Math.round(clamped) : clamped;
}

function readSettings(type: string, input: unknown): Record<string, number | string> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("settings must be an object");
  return Object.fromEntries(Object.entries(input).map(([name, value]) => [name, readSetting(type, name, value)]));
}

export function readEffect(input: unknown): EffectConfig {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error('effect must be an object with a "type"');
  const { type, bypass, ...settings } = input as Record<string, unknown>;
  const name = fxType(type);
  if (!name) throw new Error(`unknown effect "${String(type).slice(0, 64)}". Effects: ${Object.keys(FX_TYPES).join(", ")}`);
  if (bypass !== undefined && typeof bypass !== "boolean") throw new Error("bypass must be true or false");
  return { type: name, ...readSettings(name, settings), ...(bypass ? { bypass: true } : {}) };
}

export type FxEdit =
  | { action: "add"; effect: unknown; index?: number }
  | { action: "remove"; index: number }
  | { action: "move"; index: number; to: number }
  | { action: "bypass"; index: number; bypass?: boolean }
  | { action: "set"; index: number; settings: unknown }
  | { action: "replace"; index: number; effect: unknown }
  | { action: "clear" }
  | { action: "reset" };
export const FX_ACTIONS = ["add", "remove", "move", "bypass", "set", "replace", "clear", "reset"] as const;

/** One place in a chain. `from` is where the effect was before the edit, or null when it is new. */
export interface FxSlot { config: EffectConfig; from: number | null }
export interface FxPlan { slots: FxSlot[]; own: number }

/** Work out the chain after an edit. Throws with a usable message and changes nothing. */
export function planFxEdit(chain: readonly EffectConfig[], own: number, edit: FxEdit, original: readonly EffectConfig[] = []): FxPlan {
  const slots: FxSlot[] = chain.map((config, from) => ({ config, from }));
  const at = (value: unknown, max = slots.length - 1, name = "index"): number => {
    if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > max) {
      throw new Error(max < 0 ? "this chain has no effects" : `${name} must be a whole number from 0 to ${max}`);
    }
    return value as number;
  };
  const insert = (index: number, slot: FxSlot) => {
    slots.splice(index, 0, slot);
    // Something placed before one of the instrument's effects joins the instrument's part.
    if (index < own) own++;
  };
  const take = (index: number): FxSlot => {
    if (index < own) own--;
    return slots.splice(index, 1)[0];
  };
  switch (edit.action) {
    case "add":
      insert(edit.index === undefined ? slots.length : at(edit.index, slots.length), { config: readEffect(edit.effect), from: null });
      break;
    case "remove":
      take(at(edit.index));
      break;
    case "move": {
      const index = at(edit.index);
      const to = at(edit.to, slots.length - 1, "to");
      if (index !== to) insert(to, take(index));
      break;
    }
    case "bypass": {
      const slot = slots[at(edit.index)];
      if (edit.bypass !== undefined && typeof edit.bypass !== "boolean") throw new Error("bypass must be true or false");
      const { bypass: was, ...config } = slot.config;
      slot.config = (edit.bypass ?? was !== true) ? { ...config, type: config.type as string, bypass: true } : { ...config, type: config.type as string };
      break;
    }
    case "set": {
      const slot = slots[at(edit.index)];
      const type = fxType(slot.config.type);
      if (!type) throw new Error(`effect ${edit.index} has an unknown type`);
      slot.config = { ...slot.config, ...readSettings(type, edit.settings) };
      break;
    }
    case "replace":
      slots[at(edit.index)] = { config: readEffect(edit.effect), from: null };
      break;
    case "clear":
      slots.length = 0;
      own = 0;
      break;
    case "reset":
      slots.splice(0, slots.length, ...original.map((config) => ({ config, from: null })));
      own = original.length;
      break;
    default:
      throw new Error(`action must be one of ${FX_ACTIONS.join(", ")}`);
  }
  if (own > MAX_FX_PER_CHAIN || slots.length - own > MAX_FX_PER_CHAIN) throw new Error(`fx chain exceeds maximum of ${MAX_FX_PER_CHAIN} effects`);
  return { slots, own };
}

/** Follow `<target>.fx.<index>` through an edit: the new path, or null when that effect is gone. */
export function movedFxPath(path: string, target: string, moved: ReadonlyMap<number, number>): string | null {
  const prefix = `${target}.fx.`;
  if (!path.startsWith(prefix)) return path;
  const [index, ...rest] = path.slice(prefix.length).split(".");
  const to = moved.get(Number(index));
  return to === undefined ? null : [`${prefix}${to}`, ...rest].join(".");
}

/** One line a person or a model can read back. */
export function describeChain(chain: readonly EffectConfig[]): string {
  return chain.map((fx, i) => `${i}:${fx.type}${isBypassed(fx) ? " (bypassed)" : ""}`).join(" > ") || "none";
}
