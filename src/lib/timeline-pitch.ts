import type { Step } from "../engine/patterns";

export const MAX_PITCH_RANGE_STEPS = 8192;

/** Parse a step's primary note name into a MIDI pitch number, defaulting to 48 (C3). */
export function notePitch(note: unknown): number {
  const name = Array.isArray(note) ? note[0] : note;
  const match = typeof name === "string" ? /^([A-G])([#b]?)(-?\d)/.exec(name) : null;
  return match
    ? Number(match[3]) * 12 + "C D EF G A B".indexOf(match[1]) + (match[2] === "#" ? 1 : match[2] === "b" ? -1 : 0)
    : 48;
}

/**
 * Compute the vertical pitch range for a timeline lane without allocating intermediate
 * arrays or spreading large lists into `Math.min`/`Math.max` (which throws `RangeError`
 * in V8 once argument counts exceed ~65k). Repeated `Step[]` references are deduplicated
 * and scanning is bounded by `maxSteps`.
 */
export function computePartPitchRange(
  spans: ReadonlyArray<{ notes: readonly Step[] }>,
  maxSteps = MAX_PITCH_RANGE_STEPS,
): { low: number; high: number } {
  let low = 48;
  let high = Number.NEGATIVE_INFINITY;
  let scanned = 0;
  const seen = new Set<readonly Step[]>();
  for (const span of spans) {
    if (scanned >= maxSteps) break;
    const notes = span.notes;
    if (!notes.length || seen.has(notes)) continue;
    seen.add(notes);
    for (let i = 0; i < notes.length && scanned < maxSteps; i++) {
      scanned++;
      const step = notes[i];
      if (!step || step.rest) continue;
      const p = notePitch(step.note);
      if (p < low) low = p;
      if (p > high) high = p;
    }
  }
  return { low, high: Math.max(high, low + 1) };
}
