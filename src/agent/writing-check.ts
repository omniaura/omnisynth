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
const UNSAFE_LABEL_RE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u061c\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g;

/** Strip line breaks, control chars, and BiDi overrides from song metadata before embedding in feedback. */
function safeLabel(raw: unknown, fallback: string): string {
  const cleaned = typeof raw === "string"
    ? raw.replace(UNSAFE_LABEL_RE, " ").replace(/\s+/g, " ").trim().slice(0, MAX_WRITING_LABEL).trim()
    : "";
  return cleaned || fallback;
}

interface PartLoad { id: string; name: string; hits: number; pitched: boolean; steps: string[] }

/** The same music, even when one section writes the loop out for longer than the other. */
function sameNotes(a: PartLoad[], b: PartLoad[]): boolean {
  return a.length === b.length && a.every((part, i) => {
    const other = b[i];
    return part.id === other.id && Array.from({ length: Math.max(part.steps.length, other.steps.length) }, (_, n) => n)
      .every((n) => part.steps[n % part.steps.length] === other.steps[n % other.steps.length]);
  });
}

function loads(song: SongFile, section: SongFile["sections"][number]): PartLoad[] {
  const [beats, unit] = section.timeSignature ?? song.timeSignature;
  return song.tracks.flatMap((track) => {
    if (track.muted) return [];
    const own = Object.hasOwn(section.trackPatterns ?? {}, track.id) ? section.trackPatterns[track.id] : undefined;
    const steps = own ?? track.pattern.notes;
    const playing = steps.filter((step) => !step.rest && (step.hit || step.note));
    if (!playing.length) return [];
    const perBar = STEPS_PER_BAR[track.pattern.subdivision] * beats / unit;
    // A pattern shorter than a bar repeats to fill it. A roll is one gesture, not many notes, so it counts once.
    const hits = playing.reduce((sum, step) => sum + (step.prob ?? 1), 0) * perBar / steps.length;
    return [{ id: track.id, name: safeLabel(track.name || track.id, "track"), hits, pitched: playing.some((step) => step.note), steps: steps.map((step) => JSON.stringify(step)) }];
  });
}

export function writingIssues(song: SongFile): string[] {
  const order = [...new Set(song.arrangement)].flatMap((id) => song.sections.find((section) => section.id === id) ?? []);
  if (!order.length) return [];
  const read = order.map((section) => {
    const parts = loads(song, section);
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
