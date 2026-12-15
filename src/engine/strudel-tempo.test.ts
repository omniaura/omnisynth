import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { beatsPerCycle, declaredBpm } from "./strudel-tempo";

describe("Strudel beat display", () => {
  test("preserves the evaluated relationship between BPM and the 7/8 cycle", () => {
    const source = "// const BPM = 999\nconst BPM = 152\nsetcpm((BPM*2)/7)\nnote('c3')";
    assert.equal(declaredBpm(source), 152);
    assert.ok(Math.abs(beatsPerCycle(source, (152 * 2) / 7 / 60) - 3.5) < 1e-8);
  });

  test("the last scheduler tempo wins, including an opaque expression", () => {
    assert.equal(declaredBpm("const BPM = 120; setcpm(BPM / 4); setcpm(150 / 3);"), 150);
    assert.equal(declaredBpm("setcpm(150 / 3); setcps(0.7);"), undefined);
  });

  test("reads documented setcpm(BPM / beats) and falls back for cycles-only code", () => {
    assert.equal(declaredBpm("setcpm(95 / 4); note('c3')"), 95);
    assert.equal(beatsPerCycle("setcpm(95 / 4)", 95 / 4 / 60), 4);
    assert.equal(declaredBpm("note('setcpm(90/3)')"), undefined);
    assert.equal(beatsPerCycle("setcpm(30)", 0.5), 4);
  });
});
