import { engine } from "../engine/engine";
import type { Step } from "../engine/patterns";
import type { EffectConfig } from "../engine/presets";
import { useProgression, usePattern } from "./index";
import type { Voicing } from "./theory";

/**
 * Starter grooves: complete, editable loops built offline from the library.
 * They play the moment someone asks for music, so there is sound while an AI
 * producer works and something to enjoy when none is connected.
 */

/** Drums name a library grid. Tonal parts give a 16-step rhythm that follows the chords. */
type Part =
  | { id: string; name: string; instrument: string; volume: number; drum: string; soft?: number }
  | { id: string; name: string; instrument: string; volume: number; tones: "bass" | "chord" | "melody"; rhythm: string; length?: string; octave?: number; voicing?: Voicing; soft?: number; fx?: EffectConfig[]; /** Saved for after the opening section, so the song goes somewhere. */ later?: boolean }
  /** One hit where the song opens and where it returns, or one held through every bar. */
  | { id: string; name: string; instrument: string; volume: number; once: "section" | "bar"; soft?: number };

export interface Starter {
  id: string;
  /** What someone taps. */
  label: string;
  /** What we say is playing. */
  mood: string;
  words: RegExp;
  bpm: number;
  key: string;
  progression: string;
  mode?: string;
  /** Milliseconds the off-beat sixteenths lean back, so it feels played rather than typed. */
  swing?: number;
  parts: Part[];
  visuals: string;
}

/** Bright enough to read as the song's own light behind the parts, and driven by its bass and mids. */
const visuals = (a: string, b: string, speed: number, shape: string) => `osc(7, ${speed}, 0.6)
  .color(${a})
  .add(noise(1.8, ${speed * 2}).color(${b}), 0.9)
  .modulate(noise(1.6, 0.08), () => 0.15 + a.fft[0] * 0.5)
  ${shape}
  .saturate(1.5)
  .brightness(() => 0.04 + a.fft[0] * 0.2 + a.fft[1] * 0.2)
  .out()`;

export const STARTERS: Starter[] = [
  {
    id: "rainy", label: "Rainy day", mood: "a slow, cozy rainy-day beat", words: /rain|chill|lo-?fi|study|cozy|cosy|relax|coffee|calm|mellow|sunday|jazz/, bpm: 78, key: "D", progression: "i7-IV-dorian", swing: 24,
    parts: [
      { id: "kick", name: "Soft drum", instrument: "real-kick", volume: -4, drum: "breaks-kick-funk", soft: 0.6 },
      { id: "snare", name: "Snappy drum", instrument: "real-snare", volume: -2, drum: "breaks-snare-24-ghost", soft: 0.65 },
      { id: "hats", name: "Shaker", instrument: "real-shaker", volume: -2, drum: "deep-house-perc-shaker" },
      { id: "bass", name: "Warm bass", instrument: "real-upright-bass", volume: -4, tones: "bass", octave: 2, rhythm: "x.....x...x....." , length: "8n" },
      { id: "keys", name: "Piano", instrument: "real-piano", volume: 0, tones: "chord", rhythm: "x.........x.....", length: "2n", voicing: "root", soft: 0.55 },
      { id: "melody", name: "Little bells", instrument: "real-vibraphone", volume: -7, tones: "melody", rhythm: "....x..x....x...", length: "4n" },
      { id: "tune", name: "Piano tune", instrument: "real-piano", volume: 1, tones: "melody", rhythm: "x..x..x.....x...", length: "4n", octave: 5, soft: 0.6, later: true },
      { id: "rain", name: "Rain", instrument: "texture-rain", volume: -15, once: "bar" },
    ],
    visuals: visuals("0.1, 0.25, 0.45", "0.35, 0.3, 0.55", 0.02, ".rotate(0.6, 0.01)"),
  },
  {
    id: "dance", label: "Dance floor", mood: "an upbeat dance-floor groove", words: /danc|party|club|house|disco|edm|rave|energetic|upbeat|workout|gym|festival/, bpm: 124, key: "A", progression: "i-VI-III-VII", swing: 8,
    parts: [
      { id: "kick", name: "Deep drum", instrument: "studio-kick-punch", volume: -7, drum: "techno-kick-4x4-rumble" },
      { id: "clap", name: "Claps", instrument: "studio-clap", volume: -8, drum: "house-clap-24" },
      { id: "hats", name: "Ticking cymbal", instrument: "studio-hat", volume: -10, drum: "house-hat-16ths" },
      { id: "openhat", name: "Splashy cymbal", instrument: "studio-open-hat", volume: -12, drum: "house-hat-offbeat-open" },
      { id: "bass", name: "Bouncy bass", instrument: "studio-bass-pluck", volume: -6, tones: "bass", rhythm: "..x...x...x..xx.", length: "16n" },
      { id: "chords", name: "Piano chords", instrument: "real-grand", volume: -3, tones: "chord", rhythm: "x..x..x...x..x..", length: "8n", voicing: "stab", soft: 0.85 },
      { id: "crash", name: "Cymbal crash", instrument: "studio-crash", volume: -14, once: "section" },
    ],
    visuals: visuals("0.9, 0.2, 0.5", "0.1, 0.7, 0.8", 0.09, ".kaleid(4)"),
  },
  {
    id: "boss", label: "Boss fight", mood: "a tense boss-fight theme", words: /boss|fight|battle|game|epic|war|chase|action|villain|intense|aggressive|metal/, bpm: 150, key: "E", progression: "andalusian",
    parts: [
      { id: "kick", name: "Pounding drum", instrument: "studio-kick-hard", volume: -8, drum: "breaks-kick-funk" },
      { id: "snare", name: "Big snappy drum", instrument: "studio-snare-fat", volume: -8, drum: "house-clap-24" },
      { id: "ride", name: "Cymbals", instrument: "studio-open-hat", volume: -20, drum: "house-hat-offbeat-open" },
      { id: "bass", name: "Growling bass", instrument: "studio-bass-reese", volume: -9, tones: "bass", rhythm: "x.xxx.xxx.xxx.x.", length: "16n" },
      { id: "chords", name: "Dark brass", instrument: "real-brass-section", volume: -6, tones: "chord", rhythm: "x..x..x.........", length: "8n", voicing: "root" },
      { id: "lead", name: "Hero tune", instrument: "studio-lead-ember", volume: -6, tones: "melody", rhythm: "x.....x...x.....", length: "4n", octave: 4 },
      { id: "strings", name: "Dark strings", instrument: "real-strings", volume: -11, tones: "chord", rhythm: "x...............", length: "1m", voicing: "spread", fx: [{ type: "filter", frequency: 90, Q: 0.3, filterType: "highpass" }] },
      { id: "crash", name: "Cymbal crash", instrument: "studio-crash", volume: -12, once: "section" },
    ],
    visuals: visuals("0.9, 0.1, 0.05", "0.4, 0.05, 0.2", 0.12, ".pixelate(() => 90 + a.fft[0] * 160, 70)"),
  },
  {
    id: "sleep", label: "Falling asleep", mood: "a soft drift to fall asleep to", words: /sleep|dream|lullaby|ambient|meditat|peace|float|space|soft|gentle|baby|spa|yoga/, bpm: 60, key: "C", progression: "I-V-vi-IV",
    parts: [
      { id: "pad", name: "Warm air", instrument: "studio-pad-warm", volume: -6, tones: "chord", rhythm: "x...............", length: "1m", voicing: "root", octave: 3, fx: [{ type: "chorus", frequency: 0.3, depth: 0.3, wet: 0.35 }, { type: "reverb", decay: 5, wet: 0.45 }] },
      { id: "bass", name: "Low hum", instrument: "studio-bass-sub", volume: -14, tones: "bass", octave: 2, rhythm: "x...............", length: "1m" },
      { id: "bells", name: "Tiny bells", instrument: "studio-bell-glass", volume: -14, tones: "melody", rhythm: "..x.....x....x..", length: "2n", octave: 4, fx: [{ type: "filter", frequency: 1800, Q: 0.3, filterType: "lowpass" }] },
      { id: "keys", name: "Music box", instrument: "studio-keys-tines", volume: -8, tones: "melody", rhythm: "x...x...x...x...", length: "4n", octave: 4, soft: 0.8, fx: [{ type: "filter", frequency: 1600, Q: 0.3, filterType: "lowpass" }] },
      { id: "rain", name: "Soft rain", instrument: "texture-rain", volume: -25, once: "bar" },
    ],
    visuals: visuals("0.15, 0.2, 0.5", "0.5, 0.35, 0.65", 0.01, ".rotate(0.1, 0.01)"),
  },
  {
    id: "drive", label: "Night drive", mood: "a neon night drive", words: /drive|driving|night|neon|80s|eighties|retro|synthwave|car|city|cruis/, bpm: 98, key: "F#", progression: "i-VI-III-VII",
    parts: [
      { id: "kick", name: "Deep drum", instrument: "studio-kick-punch", volume: -6, drum: "techno-kick-4x4-rumble" },
      { id: "snare", name: "Big snappy drum", instrument: "studio-snare-fat", volume: -8, drum: "house-clap-24" },
      { id: "hats", name: "Ticking cymbal", instrument: "studio-hat", volume: -12, drum: "techno-hat-16-roll" },
      { id: "bass", name: "Pulsing bass", instrument: "studio-bass-round", volume: -7, tones: "bass", rhythm: "x.x.x.x.x.x.x.x.", length: "16n" },
      { id: "pad", name: "Glowing strings", instrument: "studio-pad-warm", volume: -10, tones: "chord", rhythm: "x...............", length: "1m", voicing: "spread", fx: [{ type: "filter", frequency: 90, Q: 0.3, filterType: "highpass" }] },
      { id: "lead", name: "Neon tune", instrument: "studio-lead-ember", volume: -7, tones: "melody", rhythm: "x.....x...x.x...", length: "8n" },
      { id: "crash", name: "Cymbal crash", instrument: "studio-crash", volume: -14, once: "section" },
    ],
    visuals: visuals("0.9, 0.2, 0.7", "0.15, 0.2, 0.8", 0.05, ".rotate(1.2, 0.03)"),
  },
  {
    id: "sunny", label: "Sunny morning", mood: "a bright, sunny tune", words: /sun|happy|summer|beach|joy|fun|cute|bright|birthday|pop|cheer|morning|love|holiday/, bpm: 108, key: "G", progression: "I-V-vi-IV", swing: 12,
    parts: [
      { id: "kick", name: "Deep drum", instrument: "real-kick", volume: -9, drum: "breaks-kick-funk" },
      { id: "clap", name: "Claps", instrument: "real-claps", volume: -10, drum: "house-clap-24" },
      { id: "shaker", name: "Shaker", instrument: "real-shaker", volume: -9, drum: "deep-house-perc-shaker" },
      { id: "bass", name: "Round bass", instrument: "real-electric-bass", volume: -8, tones: "bass", rhythm: "x..x..x.x..x..x.", length: "16n" },
      { id: "pluck", name: "Plucked strings", instrument: "real-nylon-guitar", volume: -8, tones: "melody", rhythm: "x.xx.xx.x.xx.x.x", length: "8n" },
      { id: "keys", name: "Piano", instrument: "real-grand", volume: -8, tones: "chord", rhythm: "x.......x..x....", length: "4n", voicing: "root" },
      { id: "tune", name: "Happy tune", instrument: "real-electric-guitar", volume: -7, tones: "melody", rhythm: "x..x..x.x.x...x.", length: "8n", octave: 5, later: true },
      { id: "tambourine", name: "Tambourine", instrument: "real-tambourine", volume: -15, drum: "house-hat-offbeat-open", soft: 0.8 },
      { id: "crash", name: "Cymbal crash", instrument: "studio-crash", volume: -16, once: "section" },
    ],
    visuals: visuals("1, 0.6, 0.2", "0.9, 0.35, 0.45", 0.04, ".kaleid(6)"),
  },
  {
    id: "movie", label: "Movie scene", mood: "a big, emotional movie scene", words: /movie|film|cinema|sad|emotion|orchestr|dramatic|story|heart|cry|wedding|lonely|melanchol/, bpm: 72, key: "D", progression: "i-iv-VII-III",
    parts: [
      { id: "drums", name: "Distant drums", instrument: "tom-808", volume: -8, drum: "euclid-bossa-5-16" },
      { id: "strings", name: "Strings", instrument: "real-strings", volume: -6, tones: "chord", rhythm: "x...............", length: "1m", voicing: "spread", fx: [{ type: "filter", frequency: 90, Q: 0.3, filterType: "highpass" }, { type: "filter", frequency: 4500, Q: 0.3, filterType: "lowpass" }] },
      { id: "choir", name: "Glass choir", instrument: "studio-pad-choir", volume: -11, tones: "chord", rhythm: "x.......x.......", length: "2n", voicing: "stab" },
      { id: "bass", name: "Deep bass", instrument: "studio-bass-sub", volume: -11, tones: "bass", octave: 2, rhythm: "x.......x.......", length: "2n" },
      { id: "keys", name: "Piano", instrument: "real-grand", volume: -3, tones: "melody", rhythm: "x.x.x.x.x.x.x.x.", length: "4n" },
    ],
    visuals: visuals("0.6, 0.4, 0.2", "0.15, 0.2, 0.35", 0.015, ".rotate(0.2, 0.015)"),
  },
  {
    id: "dark", label: "Underground", mood: "a dark, late-night pulse", words: /dark|techno|underground|scary|horror|creepy|spooky|evil|industrial|hypno/, bpm: 130, key: "F", progression: "i-VII-VI-VII",
    parts: [
      { id: "kick", name: "Deep drum", instrument: "kick-rumble", volume: -9, drum: "techno-kick-4x4-rumble" },
      { id: "clap", name: "Clap", instrument: "studio-clap", volume: -8, drum: "techno-clap-sparse" },
      { id: "hats", name: "Ticking cymbal", instrument: "studio-hat", volume: -8, drum: "techno-hat-16-roll" },
      { id: "perc", name: "Metal taps", instrument: "real-rim", volume: -9, drum: "techno-perc-3-step" },
      { id: "bass", name: "Squelchy bass", instrument: "bass-303", volume: -8, tones: "bass", rhythm: "..x.x.xx..x.xx.x", length: "16n" },
      { id: "stab", name: "Echo chords", instrument: "studio-chord-stab", volume: -3, tones: "chord", rhythm: "...x.......x....", length: "8n", voicing: "stab" },
      { id: "crash", name: "Cymbal crash", instrument: "studio-crash", volume: -11, once: "section" },
    ],
    visuals: visuals("0.2, 0.25, 0.3", "0.35, 0.05, 0.1", 0.06, ".posterize(5, 0.7)"),
  },
  {
    id: "trap", label: "Trap beat", mood: "a dark, spacious trap beat", words: /\btrap|\brap(?:s|per|ping)?\b|hip-?hop|\b808|drill|\brage\b|plugg/, bpm: 140, key: "F#", progression: "VI-VII-i-VI",
    parts: [
      { id: "kick", name: "Tight drum", instrument: "studio-kick-trap", volume: -8, drum: "trap-kick" },
      { id: "snare", name: "Sharp snappy drum", instrument: "studio-snare-trap", volume: -10, drum: "trap-snare-3" },
      { id: "hats", name: "Ticking cymbal", instrument: "studio-hat-trap", volume: -17, drum: "trap-hat-rolls" },
      { id: "bass", name: "Deep 808", instrument: "studio-808", volume: -6, tones: "bass", octave: 1, rhythm: "x......x..x.....", length: "4n" },
      { id: "melody", name: "Cold bells", instrument: "studio-bell-dark", volume: -8, tones: "melody", rhythm: "x..x..x.....x...", length: "4n", octave: 5 },
      { id: "choir", name: "Dark air", instrument: "studio-pad-dusk", volume: -14, tones: "chord", rhythm: "x...............", length: "1m", voicing: "root", later: true },
      { id: "crash", name: "Cymbal crash", instrument: "studio-crash", volume: -19, once: "section" },
    ],
    visuals: visuals("0.45, 0.1, 0.6", "0.1, 0.15, 0.4", 0.03, ".kaleid(3)"),
  },
];

const DEFAULT = STARTERS[0];
const count = (text: string, words: RegExp) => [...text.matchAll(new RegExp(words.source, "g"))].length;

/** The starter whose words appear most, plus an explicit tempo if one was asked for. */
export function chooseStarter(text: string): { starter: Starter; bpm: number } {
  const brief = text.toLowerCase().slice(0, 2000);
  const exact = STARTERS.find((starter) => starter.id === brief.trim());
  let starter = exact ?? DEFAULT;
  let best = exact ? Infinity : 0;
  for (const candidate of STARTERS) {
    const score = count(brief, candidate.words);
    if (score > best) { best = score; starter = candidate; }
  }
  const asked = Number(brief.match(/\b(\d{2,3})\s*bpm\b/)?.[1]);
  const feel = /\b(?:slow|slower|sleepy)\b/.test(brief) ? 0.9 : /\b(?:fast|faster|quick)\b/.test(brief) ? 1.12 : 1;
  return { starter, bpm: asked >= 40 && asked <= 300 ? asked : Math.round(starter.bpm * feel) };
}

/** Rising then falling through the chord, so a melody stays in key without sounding like a scale. */
const CONTOUR = [0, 2, 1, 3, 2, 4, 1, 3];

export function starterSteps(starter: Starter, part: Part): Step[] {
  const machine = part.id === "kick" && starter.bpm >= 118;
  return partSteps(starter, part).map((step, i) => {
    if (step.rest) return step;
    const swing = i % 2 ? starter.swing ?? 0 : 0;
    // A dance kick is a machine on purpose. Everything else is played: no two hits
    // have quite the same strength or moment, the same way every time.
    if (machine) return swing ? { ...step, nudge: swing } : step;
    const drift = wander(part.id, i), lean = /snare|clap/.test(part.id) ? 5 : 0;
    const accent = /hat|shaker/.test(part.id) ? [1, 0.55, 0.8, 0.5][i % 4] : 1;
    return { ...step, velocity: Math.round(Math.max(0.08, Math.min(1, (step.velocity ?? 0.75) * accent * (part.soft ?? 1) * (1 + drift * 0.18))) * 100) / 100, nudge: Math.round(swing + lean + wander(part.id, i + 101) * 6) };
  });
}

/** A repeatable value between -1 and 1 for one step of one part. */
export function wander(part: string, step: number): number {
  let hash = 2166136261;
  for (const char of `${part}:${step}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return ((hash >>> 0) % 2001) / 1000 - 1;
}

function partSteps(starter: Starter, part: Part): Step[] {
  if ("once" in part) return Array.from({ length: part.once === "bar" ? 16 : 128 }, (_, i): Step => i ? { rest: true } : { hit: true, velocity: 0.7, ...(part.once === "bar" ? { duration: "1m" } : {}) });
  if ("drum" in part) return usePattern(part.drum).steps;
  const harmony = useProgression(starter.progression, { key: starter.key, mode: starter.mode, voicing: part.voicing ?? "root", octave: part.tones === "melody" ? part.octave ?? 4 : part.tones === "chord" ? part.octave ?? 3 : 3, bassOctave: part.tones === "bass" ? part.octave ?? 1 : 1 });
  const barsPerChord = Math.max(1, harmony.beatsPerChord / 4);
  let hit = 0;
  return harmony.chords.flatMap((chord) => Array.from({ length: barsPerChord }, (_, bar) => [...part.rhythm].map((mark, i): Step => {
    if (mark !== "x") return { rest: true };
    const velocity = i === 0 ? 0.85 : i % 4 === 0 ? 0.75 : 0.62;
    if (part.tones === "bass") return { note: chord.bass, duration: part.length ?? "8n", velocity };
    if (part.tones === "chord") return { note: chord.notes, duration: part.length ?? "4n", velocity: velocity * 0.9 };
    // The second bar of a longer chord answers the first from a different place in the contour.
    return { note: chord.notes[CONTOUR[(hit++ + bar * 3) % CONTOUR.length] % chord.notes.length], duration: part.length ?? "8n", velocity };
  })).flat());
}

export const isBeat = (part: Part) => "drum" in part && /kick|snare|clap|drums/.test(part.id);

const rest = (): Step[] => Array.from({ length: 16 }, () => ({ rest: true }));

/** A drum part over the eight-bar groove and the four quiet bars after it. */
export function drumArrangement(starter: Starter, part: Part): { groove: Step[]; quiet: Step[] } {
  const bar = starterSteps(starter, part).slice(0, 16);
  const backbeat = /snare|clap/.test(part.id);
  // The groove ends on a fill, and the breather builds back up instead of just stopping.
  const gentle = starter.bpm < 100;
  const hits = (pattern: string, from: number, to: number): Step[] => [...pattern].map((mark, i) => {
    if (mark === "." ) return { rest: true };
    const level = from + (to - from) * (i / pattern.length) - (mark === "o" ? 0.22 : 0);
    return { hit: true, velocity: Math.round(Math.max(0.1, level + wander(part.id, i + 300) * 0.05) * 100) / 100, nudge: Math.round((i % 2 ? starter.swing ?? 0 : 0) + (/snare|clap/.test(part.id) ? 5 : 0) + wander(part.id, i + 400) * 8) };
  });
  const fill = backbeat ? [...bar.slice(0, 10), ...hits(gentle ? "..o.xo" : "o.xoxx", 0.45, gentle ? 0.5 : 0.8)] : /kick/.test(part.id) ? bar.map((step, i) => i > 11 ? { rest: true } : step) : bar;
  const build = !backbeat ? [...rest(), ...rest()] : gentle ? [...rest(), ...hits("........o..o.xox", 0.3, 0.5)] : hits("x...x...x...x...x.o.x.o.xoxoxxxx", 0.25, 0.95);
  const whole = starterSteps(starter, part);
  return {
    groove: Array.from({ length: 128 }, (_, i) => i < 112 ? whole[i % whole.length] : fill[i - 112]),
    quiet: [...rest(), ...rest(), ...build],
  };
}

/**
 * Where a part sits between the speakers. Kick, snare, claps, bass and the tune
 * hold the centre; everything else leaves it to them.
 */
const PLACE: Record<string, number> = { hats: 0.28, openhat: -0.3, ride: 0.3, perc: -0.4, shaker: -0.35, tambourine: 0.4, crash: -0.2, bells: 0.4, pluck: 0.35, chords: -0.35, stab: -0.35, keys: -0.25, melody: 0.35, pad: -0.2, strings: -0.3, choir: 0.35 };

/**
 * Build a starter in the current project. Call inside one undoable edit.
 * `arrange` turns the loop into a short song; a producer about to rework it gets the bare loop.
 */
export function buildStarter(starter: Starter, bpm: number, arrange: boolean): string[] {
  engine.setBPM(bpm);
  engine.setTimeSignature(4, 4);
  engine.setKey(starter.key, starter.progression.startsWith("I-") ? "major" : starter.id === "rainy" ? "dorian" : "minor");
  for (const part of starter.parts) {
    engine.addTrack({ id: part.id, name: part.name, instrument: part.instrument, volume: part.volume, pan: PLACE[part.id] ?? 0, ...("fx" in part ? { fx: part.fx } : {}), pattern: { subdivision: "16n", notes: starterSteps(starter, part) } });
  }
  // Hold the parts together and bring them up to the level of a finished song. Only the hushed ones are darkened.
  const hushed = starter.id === "rainy" || starter.id === "sleep";
  engine.setMasterFx([
    { type: "eq", low: 1, mid: -1, high: hushed ? -2.5 : 0.5 },
    { type: "compressor", threshold: -20, ratio: 2.5, attack: 0.02, release: 0.2 },
    { type: "gain", gain: 2 },
    { type: "limiter", threshold: -1 },
  ]);
  if (arrange && starter.parts.some(isBeat)) {
    engine.createSection("groove", "Groove", 8);
    engine.createSection("break", "Breather", 4);
    engine.createSection("return", "Bring it back", 8);
    for (const part of starter.parts) {
      if ("once" in part && part.once === "section") engine.setSectionPattern("break", part.id, rest());
      if ("later" in part && part.later) engine.setSectionPattern("groove", part.id, rest());
      // The breather loses the bass and the ticking too, so the return feels bigger.
      if (part.id === "bass") engine.setSectionPattern("break", part.id, rest());
      else if ("drum" in part && !isBeat(part)) engine.setSectionPattern("break", part.id, [...rest(), ...rest(), ...starterSteps(starter, part).slice(0, 16), ...starterSteps(starter, part).slice(0, 16)]);
      if (!isBeat(part)) continue;
      const { groove, quiet } = drumArrangement(starter, part);
      engine.setSectionPattern("groove", part.id, groove);
      engine.setSectionPattern("break", part.id, quiet);
    }
    engine.setArrangement(["groove", "break", "return"]);
  } else if (arrange) {
    engine.createSection("drift", "Drift", 16);
    engine.setArrangement(["drift"]);
  }
  return starter.parts.map((part) => part.id);
}
