/**
 * Scales and tuning, shared by the Tone engine, the Strudel hosts, the CLI,
 * the desktop UI and the Producer bridge. Pure and dependency-free so every
 * one of them resolves the same note to the same frequency.
 *
 * Songs keep ordinary note names ("E4"). A tuning decides what each of the
 * twelve names above the tonic sounds like, in cents:
 *
 *   hz = tonicHz * 2 ** (cents / 1200)
 *
 * tonicHz is the tonic's 12-TET pitch under the reference A4. The cents come
 * from the first of these that applies:
 *   1. a custom cent list of up to twelve pitches, each on its nearest free name;
 *   2. the exact cents of a microtonal scale, for the names in that scale;
 *   3. the tuning system's pitch nearest to the name.
 */

export type ScaleGroup = "western" | "jazz" | "world" | "microtonal";

export interface ScaleInfo {
  id: string;
  label: string;
  group: ScaleGroup;
  /** Semitones above the tonic of the note names the scale is written with. */
  intervals: number[];
  /** Exact cents above the tonic, for scales 12-TET cannot play. */
  cents?: number[];
}

export interface TuningInfo {
  id: string;
  label: string;
  /** Equal divisions of the octave. */
  edo?: number;
  /** Cents above the tonic, for unequal systems. */
  cents?: number[];
}

/** What a song stores. `cents` and `edo` appear only when `system` is "custom". */
export interface Tuning {
  system: string;
  cents?: number[];
  edo?: number;
  a4Hz: number;
}

export const CUSTOM_TUNING = "custom";
export const DEFAULT_A4_HZ = 440;
export const MIN_A4_HZ = 415;
export const MAX_A4_HZ = 466;
export const MIN_EDO = 2;
export const MAX_EDO = 96;
export const MAX_TUNING_CENTS = 128;
const MAX_CENTS_TEXT = 4096;
const MAX_TOKEN = 32;
const MIN_HZ = 1;
const MAX_HZ = 22050;

const NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** The note name each pitch is written with: its nearest semitone, moved only when that name is taken. */
function nominal(cents: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < cents.length; i++) {
    const nearest = Math.round(cents[i] / 100);
    out.push(i === 0 ? nearest : Math.max(nearest, out[i - 1] + 1));
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.min(out[i], 12 - (out.length - i));
  return out;
}

const scale = (id: string, label: string, group: ScaleGroup, intervals: number[]): ScaleInfo => ({ id, label, group, intervals });
const micro = (id: string, label: string, cents: number[]): ScaleInfo => ({ id, label, group: "microtonal", intervals: nominal(cents), cents });

/** The first eleven are the original scales; saved songs refer to them by id. */
export const SCALES: readonly ScaleInfo[] = [
  scale("major", "Major", "western", [0, 2, 4, 5, 7, 9, 11]),
  scale("minor", "Minor", "western", [0, 2, 3, 5, 7, 8, 10]),
  scale("dorian", "Dorian", "western", [0, 2, 3, 5, 7, 9, 10]),
  scale("phrygian", "Phrygian", "western", [0, 1, 3, 5, 7, 8, 10]),
  scale("lydian", "Lydian", "western", [0, 2, 4, 6, 7, 9, 11]),
  scale("mixolydian", "Mixolydian", "western", [0, 2, 4, 5, 7, 9, 10]),
  scale("pentatonic", "Pentatonic", "western", [0, 2, 4, 7, 9]),
  scale("minor-pentatonic", "Minor pentatonic", "western", [0, 3, 5, 7, 10]),
  scale("blues", "Blues", "western", [0, 3, 5, 6, 7, 10]),
  scale("harmonic_minor", "Harmonic minor", "western", [0, 2, 3, 5, 7, 8, 11]),
  scale("whole_tone", "Whole tone", "western", [0, 2, 4, 6, 8, 10]),

  scale("melodic_minor", "Melodic minor", "jazz", [0, 2, 3, 5, 7, 9, 11]),
  scale("lydian_dominant", "Lydian dominant", "jazz", [0, 2, 4, 6, 7, 9, 10]),
  scale("altered", "Altered", "jazz", [0, 1, 3, 4, 6, 8, 10]),
  scale("half_whole_diminished", "Half-whole diminished", "jazz", [0, 1, 3, 4, 6, 7, 9, 10]),

  scale("hirajoshi", "Hirajoshi (Japan)", "world", [0, 2, 3, 7, 8]),
  scale("in_sen", "In-sen (Japan)", "world", [0, 1, 5, 7, 10]),
  scale("yo", "Yo (Japan)", "world", [0, 2, 5, 7, 9]),
  scale("bhairav", "Bhairav (India)", "world", [0, 1, 4, 5, 7, 8, 11]),
  scale("kafi", "Kafi (India)", "world", [0, 2, 3, 5, 7, 9, 10]),
  scale("kalyan", "Kalyan (India)", "world", [0, 2, 4, 6, 7, 9, 11]),
  scale("hijaz", "Hijaz (Middle East)", "world", [0, 1, 4, 5, 7, 8, 10]),
  scale("hungarian_minor", "Hungarian minor", "world", [0, 2, 3, 6, 7, 8, 11]),
  scale("phrygian_dominant", "Phrygian dominant", "world", [0, 1, 4, 5, 7, 8, 10]),
  scale("tizita", "Tizita (Ethiopia)", "world", [0, 2, 4, 7, 9]),
  scale("anchihoye", "Anchihoye (Ethiopia)", "world", [0, 1, 5, 6, 9]),

  micro("maqam_bayati", "Maqam Bayati", [0, 150, 300, 500, 700, 800, 1000]),
  micro("maqam_rast", "Maqam Rast", [0, 200, 350, 500, 700, 900, 1050]),
  micro("maqam_saba", "Maqam Saba", [0, 150, 300, 400, 700, 800, 1000]),
  micro("maqam_sikah", "Maqam Sikah", [0, 150, 350, 550, 700, 850, 1050]),
  micro("dastgah_shur", "Dastgah Shur (Iran)", [0, 140, 300, 500, 700, 800, 1000]),
  micro("pelog", "Pelog (Gamelan)", [0, 120, 270, 540, 670, 785, 960]),
  micro("slendro", "Slendro (Gamelan)", [0, 240, 480, 720, 960]),
  micro("raga_yaman_ji", "Raga Yaman, just", [0, 204, 386, 590, 702, 884, 1088]),
  micro("raga_bhairav_ji", "Raga Bhairav, just", [0, 112, 386, 498, 702, 814, 1088]),
  micro("raga_darbari_ji", "Raga Darbari, just", [0, 204, 294, 498, 702, 792, 996]),
  micro("thai_7tet", "Thai seven-tone", [0, 171.4, 342.9, 514.3, 685.7, 857.1, 1028.6]),
];

export const SCALE_GROUPS: ReadonlyArray<{ id: ScaleGroup; label: string }> = [
  { id: "western", label: "Western" },
  { id: "jazz", label: "Jazz fusion" },
  { id: "world", label: "World (12 notes)" },
  { id: "microtonal", label: "Microtonal" },
];

const ratio = (n: number, d: number) => 1200 * Math.log2(n / d);

export const TUNINGS: readonly TuningInfo[] = [
  { id: "12-tet", label: "12-TET (standard)", edo: 12 },
  { id: "24-edo", label: "24-EDO (quarter tones)", edo: 24 },
  { id: "19-edo", label: "19-EDO", edo: 19 },
  { id: "31-edo", label: "31-EDO", edo: 31 },
  { id: "5-edo", label: "5-EDO", edo: 5 },
  { id: "7-edo", label: "7-EDO (Thai)", edo: 7 },
  {
    id: "just_intonation", label: "Just intonation",
    cents: [0, ratio(16, 15), ratio(9, 8), ratio(6, 5), ratio(5, 4), ratio(4, 3), ratio(45, 32), ratio(3, 2), ratio(8, 5), ratio(5, 3), ratio(9, 5), ratio(15, 8)],
  },
  {
    id: "22-shruti", label: "22 shruti (India)",
    cents: [
      0, ratio(256, 243), ratio(16, 15), ratio(10, 9), ratio(9, 8), ratio(32, 27), ratio(6, 5), ratio(5, 4), ratio(81, 64), ratio(4, 3), ratio(27, 20),
      ratio(45, 32), ratio(729, 512), ratio(3, 2), ratio(128, 81), ratio(8, 5), ratio(5, 3), ratio(27, 16), ratio(16, 9), ratio(9, 5), ratio(15, 8), ratio(243, 128),
    ],
  },
];

export const SCALE_INTERVALS: Record<string, number[]> = Object.fromEntries(SCALES.map((s) => [s.id, s.intervals]));
export const SCALE_NAMES: string[] = SCALES.map((s) => s.id);
export const TUNING_NAMES: string[] = TUNINGS.map((t) => t.id);

export function scaleInfo(id: unknown): ScaleInfo | undefined {
  return SCALES.find((s) => s.id === id);
}

function tuningInfo(id: unknown): TuningInfo | undefined {
  return TUNINGS.find((t) => t.id === id);
}

/** A bounded, single-line rendering of untrusted input for an error message. */
function shown(value: unknown): string {
  const text = typeof value === "string" ? value : typeof value === "number" ? String(value) : typeof value;
  return JSON.stringify(text.slice(0, 40));
}

function finite(value: unknown, field: string): number {
  const text = typeof value === "string" && value.length <= MAX_TOKEN ? value.trim() : "";
  const n = typeof value === "number" ? value : text ? Number(text) : NaN;
  if (!Number.isFinite(n)) throw new Error(`${field} must be a number, got ${shown(value)}`);
  return n;
}

/** A cent list from an array, a JSON array or "0, 150, 300". */
function parseCents(input: unknown): number[] {
  let raw: unknown = input;
  if (typeof input === "string") {
    if (input.length > MAX_CENTS_TEXT) throw new Error(`cents exceeds maximum length of ${MAX_CENTS_TEXT} characters`);
    raw = input.trim().replace(/^\[|\]$/g, "").split(",");
  }
  if (!Array.isArray(raw)) throw new Error("cents must be a list of numbers, e.g. [0, 150, 300, 500, 700, 800, 1000]");
  if (raw.length < 2 || raw.length > MAX_TUNING_CENTS) throw new Error(`cents must list 2 to ${MAX_TUNING_CENTS} pitches`);
  const out: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const value = finite(raw[i], `cents[${i}]`);
    if (i === 0 && value !== 0) throw new Error("cents must start at 0, the tonic");
    if (i > 0 && value <= out[i - 1]) throw new Error("cents must rise from one pitch to the next");
    if (value >= 1200) throw new Error("cents must stay below 1200, the octave");
    out.push(value);
  }
  return out;
}

function parseEdo(input: unknown): Pick<Tuning, "system" | "edo"> {
  const edo = finite(input, "edo");
  if (!Number.isInteger(edo) || edo < MIN_EDO || edo > MAX_EDO) throw new Error(`edo must be a whole number from ${MIN_EDO} to ${MAX_EDO}`);
  const named = TUNINGS.find((t) => t.edo === edo);
  return named ? { system: named.id } : { system: CUSTOM_TUNING, edo };
}

export function defaultTuning(): Tuning {
  return { system: TUNINGS[0].id, a4Hz: DEFAULT_A4_HZ };
}

const FIELDS = ["system", "cents", "edo", "a4Hz"];

/**
 * Strictly validate a tuning, or a change to `base`. Accepts a system name
 * ("24-edo", or any "17-edo") or an object with system, cents, edo and a4Hz;
 * omitted fields keep `base`.
 */
export function parseTuning(input: unknown, base: Tuning = defaultTuning()): Tuning {
  if (input === undefined || input === null) return copy(base);
  const src = (typeof input === "string" ? { system: input } : input) as Record<string, unknown>;
  if (typeof src !== "object" || Array.isArray(src)) throw new Error("tuning must be a system name or an object");
  const get = (field: string): unknown => (Object.hasOwn(src, field) && src[field] !== null ? src[field] : undefined);
  for (const field of Object.keys(src).slice(0, 64)) if (!FIELDS.includes(field)) throw new Error(`unknown tuning field ${shown(field)}; use ${FIELDS.join(", ")}`);

  const a4Hz = get("a4Hz") === undefined ? base.a4Hz : finite(get("a4Hz"), "a4Hz");
  if (a4Hz < MIN_A4_HZ || a4Hz > MAX_A4_HZ) throw new Error(`a4Hz must be between ${MIN_A4_HZ} and ${MAX_A4_HZ}`);

  const cents = get("cents");
  const edo = get("edo");
  const rawSystem = get("system");
  if (rawSystem !== undefined && (typeof rawSystem !== "string" || rawSystem.length > MAX_TOKEN)) throw new Error("tuning system must be a short name");
  const system = typeof rawSystem === "string" ? rawSystem.trim().toLowerCase() : undefined;
  if (cents !== undefined || edo !== undefined) {
    if (cents !== undefined && edo !== undefined) throw new Error("give cents or edo, not both");
    if (system !== undefined && system !== CUSTOM_TUNING) throw new Error(`cents and edo define a custom tuning; leave out system ${shown(system)}`);
    return cents !== undefined ? { system: CUSTOM_TUNING, cents: parseCents(cents), a4Hz } : { ...parseEdo(edo), a4Hz };
  }
  if (system === undefined) return { ...copy(base), a4Hz };
  if (system === CUSTOM_TUNING) {
    if (base.system !== CUSTOM_TUNING) throw new Error("a custom tuning needs cents or edo");
    return { ...copy(base), a4Hz };
  }
  if (tuningInfo(system)) return { system, a4Hz };
  const equal = /^(\d{1,3})-edo$/.exec(system);
  if (equal) return { ...parseEdo(equal[1]), a4Hz };
  throw new Error(`unknown tuning ${shown(system)}; use ${TUNING_NAMES.join(", ")}, or a custom edo or cents`);
}

function copy(tuning: Tuning): Tuning {
  return { ...tuning, ...(tuning.cents ? { cents: [...tuning.cents] } : {}) };
}

export function isDefaultTuning(tuning: Tuning): boolean {
  return tuning.system === TUNINGS[0].id && tuning.a4Hz === DEFAULT_A4_HZ;
}

export function requireScale(id: unknown): string {
  if (typeof id !== "string" || !scaleInfo(id)) throw new Error(`scale must be one of ${SCALE_NAMES.join(", ")}`);
  return id;
}

/** Pitch class of a key such as "D", "Eb minor" or "F#m"; undefined when it is not one. */
function keyClass(key: unknown): number | undefined {
  if (typeof key !== "string" || key.length > MAX_TOKEN) return undefined;
  const match = /^([A-G])([#b]?)\s*(?:major|minor|maj|min|m)?$/i.exec(key.trim());
  if (!match) return undefined;
  return (LETTERS[match[1].toUpperCase()] + (match[2] === "#" ? 1 : match[2] ? 11 : 0)) % 12;
}

export function requireKey(key: unknown): string {
  const pc = keyClass(key);
  if (pc === undefined) throw new Error(`key must be one of ${NAMES.join(", ")}`);
  return NAMES[pc];
}

/** MIDI number of a note name; undefined for anything else. */
function noteMidi(note: string): number | undefined {
  const match = /^([A-Ga-g])(#{1,2}|b{1,2}|x)?(-?\d{1,2})$/.exec(note);
  if (!match) return undefined;
  const mark = match[2] ?? "";
  const shift = mark === "x" ? 2 : mark.length * (mark[0] === "b" ? -1 : 1);
  return (Number(match[3]) + 1) * 12 + LETTERS[match[1].toUpperCase()] + shift;
}

/** Cents of every pitch in one octave of a tuning. */
export function tuningSteps(tuning: Tuning): number[] {
  const source = tuning.system === CUSTOM_TUNING ? tuning : tuningInfo(tuning.system);
  if (source?.cents) return [...source.cents];
  const edo = source?.edo ?? 12;
  return Array.from({ length: edo }, (_, i) => (i * 1200) / edo);
}

/** Cents above the tonic for each of the twelve note names. */
export function pitchTable(scaleId: string, tuning: Tuning): number[] {
  const steps = tuningSteps(tuning);
  const table = Array.from({ length: 12 }, (_, semitone) => {
    let best = 1200;
    // Ties go to the higher pitch, as they do when a pitch is given a name.
    for (let i = steps.length - 1; i >= 0; i--) if (Math.abs(steps[i] - semitone * 100) < Math.abs(best - semitone * 100)) best = steps[i];
    return best;
  });
  const exact = tuning.cents ?? scaleInfo(scaleId)?.cents;
  if (exact && exact.length <= 12) nominal(exact).forEach((semitone, i) => { table[semitone] = exact[i]; });
  return table;
}

export interface PitchResolver {
  /** True when every note keeps its ordinary 12-TET, A440 frequency. */
  standard: boolean;
  /** Frequency of a note name; undefined when it is not one. */
  hz(note: string): number | undefined;
  /** Frequency of a (possibly fractional) MIDI number. */
  midiHz(midi: number): number;
}

export function pitchResolver(key: string, scaleId: string, tuning: Tuning): PitchResolver {
  const tonic = keyClass(key) ?? 0;
  const table = pitchTable(scaleId, tuning);
  const midiHz = (midi: number): number => {
    const whole = Math.round(midi);
    const semitone = (((whole - tonic) % 12) + 12) % 12;
    const tonicHz = tuning.a4Hz * 2 ** ((whole - semitone - 69) / 12);
    return tonicHz * 2 ** ((table[semitone] + (midi - whole) * 100) / 1200);
  };
  return {
    standard: tuning.a4Hz === DEFAULT_A4_HZ && table.every((cents, i) => cents === i * 100),
    midiHz,
    hz: (note) => {
      const midi = noteMidi(note);
      return midi === undefined ? undefined : midiHz(midi);
    },
  };
}

export interface PitchInfo { note: string; cents: number; hz: number; offset: number }
export interface TuningReport {
  key: string;
  scale: string;
  tuning: Tuning;
  tonicHz: number;
  /** Where the scale's pitches come from. */
  source: "custom cents" | "scale cents" | "tuning system";
  /** The scale from the tonic in octave 4. `offset` is cents away from 12-TET. */
  degrees: Array<PitchInfo & { degree: number }>;
  /** All twelve note names from the tonic. */
  notes: PitchInfo[];
}

const round = (value: number, places: number): number => Math.round(value * 10 ** places) / 10 ** places;

/** What the current key, scale and tuning sound like. The UI, CLI and bridge all show this. */
export function inspectTuning(key: string, scaleId: string, tuning: Tuning): TuningReport {
  const tonic = keyClass(key) ?? 0;
  const info = scaleInfo(scaleId) ?? scaleInfo("minor")!;
  const table = pitchTable(info.id, tuning);
  const resolver = pitchResolver(key, info.id, tuning);
  const notes = table.map((cents, semitone): PitchInfo => ({
    note: `${NAMES[(tonic + semitone) % 12]}${4 + Math.floor((tonic + semitone) / 12)}`,
    cents: round(cents, 3),
    hz: round(resolver.midiHz(60 + tonic + semitone), 6),
    offset: round(cents - semitone * 100, 3),
  }));
  return {
    key: NAMES[tonic],
    scale: info.id,
    tuning: copy(tuning),
    tonicHz: notes[0].hz,
    source: tuning.cents ? "custom cents" : info.cents ? "scale cents" : "tuning system",
    degrees: info.intervals.map((semitone, i) => ({ degree: i + 1, ...notes[semitone] })),
    notes,
  };
}

export function tuningLabel(tuning: Tuning): string {
  const name = tuning.cents ? `custom, ${tuning.cents.length} pitches` : tuning.edo ? `${tuning.edo}-edo` : tuning.system;
  return `${name}, A4 = ${tuning.a4Hz} Hz`;
}

export function formatTuning(report: TuningReport): string {
  const cell = (value: number, places: number, width: number) => value.toFixed(places).padStart(width);
  return [
    `${report.key} ${report.scale} · ${tuningLabel(report.tuning)} · pitches from ${report.source}`,
    "  degree  note      cents    vs 12-TET          Hz",
    ...report.degrees.map((d) => `  ${String(d.degree).padStart(6)}  ${d.note.padEnd(4)} ${cell(d.cents, 1, 10)} ${`${d.offset > 0 ? "+" : ""}${d.offset.toFixed(1)}`.padStart(12)} ${cell(d.hz, 3, 11)}`),
  ].join("\n");
}

/** Every scale and tuning, optionally narrowed by a word. */
export function scaleCatalog(filter = ""): { scales: ScaleInfo[]; tunings: TuningInfo[] } {
  const word = filter.trim().toLowerCase().slice(0, 64);
  const match = (item: { id: string; label: string; group?: string }) => !word || `${item.id} ${item.label} ${item.group ?? ""}`.toLowerCase().includes(word);
  return { scales: SCALES.filter(match), tunings: TUNINGS.filter(match) };
}

export interface TuningChange { key?: unknown; scale?: unknown; tuning?: unknown }

/** A copy of a song with another key, scale or tuning. Standard tuning is stored as no field at all. */
export function retuneSong<T extends { key?: string; scale?: string; tuning?: Tuning }>(song: T, change: TuningChange): T {
  const { tuning: saved, ...rest } = song;
  const tuning = parseTuning(change.tuning, parseTuning(saved));
  return {
    ...rest,
    ...(change.key === undefined ? {} : { key: requireKey(change.key) }),
    ...(change.scale === undefined ? {} : { scale: requireScale(change.scale) }),
    ...(isDefaultTuning(tuning) ? {} : { tuning }),
  } as T;
}

// --- Strudel ---

interface StrudelSpec { degreeHz(degree: number): number; noteHz(note: unknown): number | undefined }

const audible = (hz: number): number => Math.max(MIN_HZ, Math.min(MAX_HZ, hz));

/**
 * Read "D4:maqam_bayati", "D:dorian:19-edo" or "C:major:12-tet:432" (tonic,
 * scale, tuning, A4), or an object with tonic, scale and the tuning fields.
 */
export function strudelTuning(spec: unknown): StrudelSpec {
  let tonic: unknown;
  let scaleId: unknown;
  let tuning: unknown;
  if (spec && typeof spec === "object" && !Array.isArray(spec)) {
    const { tonic: t, scale: s, ...rest } = spec as Record<string, unknown>;
    [tonic, scaleId, tuning] = [t, s, rest];
  } else {
    const parts: unknown[] = Array.isArray(spec) ? spec : typeof spec === "string" && spec.length <= 128 ? spec.split(":") : [];
    if (!parts.length || parts.length > 4) throw new Error('expected "tonic:scale:tuning:a4", e.g. "D4:maqam_bayati" or "C:dorian:19-edo:432"');
    const system = parts[2] === undefined || parts[2] === "" ? undefined : parts[2];
    [tonic, scaleId, tuning] = [parts[0], parts[1], { system, a4Hz: parts[3] }];
  }
  const root = typeof tonic === "string" ? /^([A-Ga-g][#b]?)(-?\d)?$/.exec(tonic.trim()) : null;
  if (!root) throw new Error(`tonic must be a note such as D or D4, got ${shown(tonic)}`);
  const id = requireScale(scaleId ?? "major");
  const resolver = pitchResolver(root[1], id, parseTuning(tuning));
  const intervals = scaleInfo(id)!.intervals;
  // Octave 3 when none is given, like Strudel's own scale().
  const base = noteMidi(`${root[1]}${root[2] ?? 3}`)!;
  return {
    degreeHz: (degree) => {
      const step = Math.max(-256, Math.min(256, Math.floor(degree)));
      const octave = Math.floor(step / intervals.length);
      return audible(resolver.midiHz(base + octave * 12 + intervals[step - octave * intervals.length]));
    },
    noteHz: (note) => {
      const text = typeof note === "string" && note.length <= MAX_TOKEN ? note.trim() : undefined;
      const midi = typeof note === "number" ? note : text === undefined ? undefined : /^[A-Ga-g](?:#{1,2}|b{1,2}|x)?$/.test(text) ? noteMidi(`${text}3`) : noteMidi(text);
      return midi === undefined || !Number.isFinite(midi) ? undefined : audible(resolver.midiHz(midi));
    },
  };
}

type StrudelLikePattern = { fmap(fn: (value: unknown) => unknown): unknown };
type StrudelRegister = (name: string, fn: (spec: unknown, pattern: StrudelLikePattern) => unknown, patternify: boolean, preserveSteps: boolean) => unknown;

/**
 * Add two pattern methods. Call before the Strudel scope is locked.
 *   n("0 1 2").microscale("D4:maqam_bayati")      scale degrees to exact pitches
 *   note("d4 e4 f4").retune("D:maqam_bayati")     note names, as the Tone engine plays them
 */
export function installStrudelTuning(register: StrudelRegister): void {
  const asObject = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
  register("microscale", (spec, pattern) => {
    const pitch = strudelTuning(spec);
    return pattern.fmap((value) => {
      const event = asObject(value);
      const degree = Number(event ? event.n : value);
      if (!Number.isFinite(degree)) throw new Error('microscale() needs scale degrees, e.g. n("0 2 4").microscale("D4:maqam_bayati")');
      const { n: _n, note: _note, ...rest } = event ?? {};
      return { ...rest, freq: pitch.degreeHz(degree) };
    });
  }, true, true);
  register("retune", (spec, pattern) => {
    const pitch = strudelTuning(spec);
    return pattern.fmap((value) => {
      const event = asObject(value);
      const freq = pitch.noteHz(event ? event.note : value);
      if (freq === undefined) throw new Error('retune() needs notes, e.g. note("d4 e4 f4").retune("D:maqam_bayati")');
      const { note: _note, ...rest } = event ?? {};
      return { ...rest, freq };
    });
  }, true, true);
}
