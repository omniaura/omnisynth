import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Step } from "../engine/patterns";
import { computePartPitchRange, MAX_PITCH_RANGE_STEPS, notePitch } from "./timeline-pitch";

test("computePartPitchRange computes exact min/max without V8 spread stack overflow on huge arrangements", () => {
  assert.deepEqual(computePartPitchRange([]), { low: 48, high: 49 });
  assert.deepEqual(computePartPitchRange([{ notes: [{ rest: true }] }]), { low: 48, high: 49 });
  assert.deepEqual(computePartPitchRange([{ notes: [{ note: "C5" }, { note: "G5" }] }]), { low: 48, high: 67 });
  assert.deepEqual(computePartPitchRange([{ notes: [{ note: "C2" }] }]), { low: 24, high: 25 });
  assert.equal(notePitch(["A4", "E5"]), 57);

  // Previously: 32 spans × 4096 steps = 131,072 args into Math.min(...heights, 48) threw RangeError in V8.
  const distinctSpans = Array.from({ length: 64 }, () => ({
    notes: Array.from({ length: 4096 }, (_, i): Step => ({ note: i % 2 === 0 ? "C3" : "C6" })),
  }));
  const started = Date.now();
  const range = computePartPitchRange(distinctSpans);
  assert.deepEqual(range, { low: 36, high: 72 });
  assert.ok(Date.now() - started < 250, "computePartPitchRange must finish quickly on 262k steps");

  // Repeated Step[] references (e.g., 512 arrangement slots pointing at one pattern) are deduplicated.
  const sharedNotes: Step[] = [{ note: "D2" }, { note: "F6" }];
  const repeated = Array.from({ length: 512 }, () => ({ notes: sharedNotes }));
  assert.deepEqual(computePartPitchRange(repeated, MAX_PITCH_RANGE_STEPS), { low: 26, high: 77 });

  const timelineSrc = readFileSync(join(process.cwd(), "src", "components", "Timeline.tsx"), "utf8");
  assert.ok(timelineSrc.includes("computePartPitchRange("), "Timeline.tsx must use computePartPitchRange");
  assert.equal(timelineSrc.includes("Math.min(...heights"), false, "Timeline.tsx must not spread heights into Math.min");
});
