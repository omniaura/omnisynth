import type { SongFile } from "../engine/engine";
import { STEPS_PER_BAR } from "../engine/patterns";

/**
 * Reads the notes of a finished arrangement for the faults that make a song sound
 * amateur however good its sounds are: too much at once, nothing ever leaving, and
 * a big moment that comes back unchanged. It costs nothing, so it always runs.
 */

/** Parts that carry a rhythm. A held pad or one crash is not in the way of anything. */
const MAX_BUSY = 8;
const MAX_PITCHED_HITS = 30;
const MAX_DRUM_HITS = 40;
const MAX_WRITING_LABEL = 48;
const MAX_SERIALIZED_STEPS_TOTAL = 65_536;
const MAX_SAME_NOTES_COMPARE_STEPS = 4_096;
const UNSAFE_LABEL_RE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u061c\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g;

/** Strip line breaks, control chars, and BiDi overrides from song metadata before embedding in feedback. */
function safeLabel(raw: unknown, fallback: string): string {
  const cleaned = typeof raw === "string"
    ? raw.replace(UNSAFE_LABEL_RE, " ").replace(/\s+/g, " ").trim().slice(0, MAX_WRITING_LABEL).trim()
    : "";
  return cleaned || fallback;
}

interface AnalyzedPattern {
  length: number;
  weight: number;
  pitched: boolean;
  hasPlaying: boolean;
  /** Memoized serialized steps, or null when step serialization exceeded the global check budget. */
  steps: string[] | null;
}

interface PartLoad { id: string; name: string; hits: number; pitched: boolean; steps: string[] | null }

/** The same music, even when one section writes the loop out for longer than the other. */
function sameNotes(a: PartLoad[], b: PartLoad[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const part = a[i];
    const other = b[i];
    if (part.id !== other.id) return false;
    if (part.steps === other.steps) {
      if (part.steps === null) return false;
      continue;
    }
    if (!part.steps || !other.steps || !part.steps.length || !other.steps.length) return false;
    const len = Math.max(part.steps.length, other.steps.length);
    if (len > MAX_SAME_NOTES_COMPARE_STEPS) return false;
    for (let n = 0; n < len; n++) {
      if (part.steps[n % part.steps.length] !== other.steps[n % other.steps.length]) return false;
    }
  }
  return true;
}

function analyzePattern(
  steps: SongFile["tracks"][number]["pattern"]["notes"],
  cache: Map<object, AnalyzedPattern>,
  budget: { remainingSerializedSteps: number },
): AnalyzedPattern {
  const cached = cache.get(steps);
  if (cached) return cached;
  let weight = 0;
  let pitched = false;
  let hasPlaying = false;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (!step || step.rest || (!step.hit && !step.note)) continue;
    hasPlaying = true;
    if (step.note) pitched = true;
    weight += step.prob ?? 1;
  }
  let serialized: string[] | null = null;
  if (hasPlaying && steps.length <= MAX_SAME_NOTES_COMPARE_STEPS && budget.remainingSerializedSteps >= steps.length) {
    budget.remainingSerializedSteps -= steps.length;
    serialized = steps.map((step) => JSON.stringify(step));
  }
  const analyzed: AnalyzedPattern = { length: steps.length, weight, pitched, hasPlaying, steps: serialized };
  cache.set(steps, analyzed);
  return analyzed;
}

function loads(
  song: SongFile,
  section: SongFile["sections"][number],
  cache: Map<object, AnalyzedPattern>,
  budget: { remainingSerializedSteps: number },
): PartLoad[] {
  const [beats, unit] = section.timeSignature ?? song.timeSignature;
  return song.tracks.flatMap((track) => {
    if (track.muted) return [];
    const own = Object.hasOwn(section.trackPatterns ?? {}, track.id) ? section.trackPatterns[track.id] : undefined;
    const rawSteps = own ?? track.pattern.notes;
    if (!Array.isArray(rawSteps) || !rawSteps.length) return [];
    const analyzed = analyzePattern(rawSteps, cache, budget);
    if (!analyzed.hasPlaying) return [];
    const perBar = STEPS_PER_BAR[track.pattern.subdivision] * beats / unit;
    // A pattern shorter than a bar repeats to fill it. A roll is one gesture, not many notes, so it counts once.
    const hits = analyzed.weight * perBar / analyzed.length;
    return [{ id: track.id, name: safeLabel(track.name || track.id, "track"), hits, pitched: analyzed.pitched, steps: analyzed.steps }];
  });
}

export function writingIssues(song: SongFile): string[] {
  const order = [...new Set(song.arrangement)].flatMap((id) => song.sections.find((section) => section.id === id) ?? []);
  if (!order.length) return [];
  const patternCache = new Map<object, AnalyzedPattern>();
  const budget = { remainingSerializedSteps: MAX_SERIALIZED_STEPS_TOTAL };
  const read = order.map((section) => {
    const parts = loads(song, section, patternCache, budget);
    return { section, parts, busy: parts.filter((part) => part.hits > 1) };
  });
  const peak = Math.max(...read.map(({ busy }) => busy.length));
  const full = read.filter(({ busy }) => busy.length === peak).at(-1)!;
  const issues: string[] = [];
  const names = (parts: PartLoad[]) => parts.map((part) => `${part.name} (${Math.round(part.hits)} a bar)`).join(", ");
  const busiest = (pitched: boolean) => full.parts.filter((part) => part.pitched === pitched).sort((a, b) => b.hits - a.hits).slice(0, 3);
  const total = (pitched: boolean) => full.parts.reduce((sum, part) => sum + (part.pitched === pitched ? part.hits : 0), 0);

  const sectionName = (section: SongFile["sections"][number]) => safeLabel(section.name || section.id, "section");
  if (peak > MAX_BUSY) issues.push(`Crowded: ${peak} rhythmic parts play at once in ${sectionName(full.section)}. Keep the six or seven that matter; rest the others there with arrange_parts, or give them another section.`);
  if (total(true) > MAX_PITCHED_HITS) issues.push(`Too many notes: ${Math.round(total(true))} pitched hits a bar in ${sectionName(full.section)}, most from ${names(busiest(true))}. Thin the busiest to under 8, with a gap where the hook speaks.`);
  if (total(false) > MAX_DRUM_HITS) issues.push(`Busy drums: ${Math.round(total(false))} hits a bar in ${sectionName(full.section)}, most from ${names(busiest(false))}. Keep one fast part and rest or halve the others.`);
  if (order.length > 2 && peak > 3) {
    // Intros and endings are always thin. What counts is whether the middle ever empties out.
    const middle = read.length > 3 ? read.slice(1, -1) : read;
    const calm = Math.min(...middle.map(({ busy }) => busy.length));
    if (calm > peak * 0.5) issues.push(`Little contrast: between the opening and the ending, the emptiest section still has ${calm} of the ${peak} rhythmic parts. Strip one to one or two parts just before the fullest one (arrange_parts).`);
    if (read[0].busy.length === peak) issues.push(`${sectionName(read[0].section)} opens with everything already playing. Start with one or two parts and bring the rest in.`);
    const copies = read.filter((other, i) => i > 0 && other !== full && sameNotes(other.parts, read[i - 1].parts)).map(({ section }) => sectionName(section));
    if (copies.length) issues.push(`No change going into ${copies.join(" and ")}: the same notes as the section before. Take parts out there with arrange_parts.`);
    const same = read.find((other) => other !== full && other.busy.length === peak && sameNotes(other.parts, full.parts));
    if (same) issues.push(`${sectionName(full.section)} repeats ${sectionName(same.section)} note for note. Bring the hook back changed: an octave up, a few steps late, or with a short answer in its gaps.`);
  }
  return issues;
}
