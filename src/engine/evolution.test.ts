// Run with `bun run test:engine` (bun resolves the engine's extensionless imports).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { applyOp, syncopation, type EvolveContext } from "./evolution";
import { Mutators, isValidMeter, meterOrThrow, parseSteps, type Step } from "./patterns";

const ctx: EvolveContext = { key: "C", scale: "minor", isDrum: false, seed: [], subdivision: "8n" };

describe("lsystem op", () => {
  test("keeps locked steps in place", () => {
    const steps: Step[] = Array.from({ length: 16 }, () => ({ rest: true }));
    steps[3] = { note: "G4", duration: "8n", lock: true };
    steps[15] = { hit: true, duration: "8n", lock: true };
    const out = applyOp(steps, { type: "lsystem" }, ctx);
    assert.ok(out.length >= 16);
    assert.deepEqual(out[3], steps[3]);
    assert.deepEqual(out[15], steps[15]);
  });
});

describe("meter validation", () => {
  test("accepts playable meters", () => {
    for (const m of [[4, 4], [7, 8], [5, 4], [1, 1], [32, 32]]) assert.equal(isValidMeter(m), true);
  });
  test("rejects units and beats that would stall the bar clock", () => {
    for (const m of [[4, 0], [4, 3], [0, 4], [4.5, 4], [Number.NaN, 4], [33, 4], [4], "4/4", null]) assert.equal(isValidMeter(m), false);
    assert.throws(() => meterOrThrow([4, 0]), /unsupported time signature/);
  });
});

describe("rhythm helpers", () => {
  test("unrotated euclidean patterns start on the downbeat", () => {
    const on = (p: Step[]) => p.map((s, i) => (s.rest ? -1 : i)).filter((i) => i >= 0);
    assert.deepEqual(on(Mutators.euclidean(3, 8)), [0, 3, 6]);
    assert.deepEqual(on(Mutators.euclidean(4, 16)), [0, 4, 8, 12]);
  });
  test("syncopation is measured on the pattern's own grid", () => {
    const quarters: Step[] = [{ hit: true }, { hit: true }, { hit: true }, { hit: true }];
    assert.equal(syncopation(quarters, "4n"), 0);
    const offEights: Step[] = [{ rest: true }, { hit: true }, { rest: true }, { hit: true }];
    assert.equal(syncopation(offEights, "8n"), 1);
    assert.equal(syncopation([{ hit: true }, { hit: true }, { hit: true }, { hit: true }], "16n"), 0.5);
  });
});

describe("step field validation", () => {
  test("rejects non-numeric numeric fields and clamps out-of-range ones", () => {
    assert.throws(() => parseSteps([{ note: "C4", ratchet: "x" }]), /ratchet/);
    assert.throws(() => parseSteps([{ note: "C4", velocity: Number.NaN }]), /velocity/);
    const [step] = parseSteps([{ note: "C4", velocity: 1.4, ratchet: 7.6, prob: -1 }]);
    assert.equal(step.velocity, 1);
    assert.equal(step.ratchet, 4);
    assert.equal(step.prob, 0);
  });
});
