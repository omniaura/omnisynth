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

  test("Pass 41: rejects Infinity/out-of-range BPMs and scans adversarial nested JS in linear time", () => {
    assert.equal(declaredBpm(`setcpm(${"9".repeat(309)}/4)`), undefined);
    assert.equal(declaredBpm("setcpm(9999/4)"), undefined);
    assert.equal(declaredBpm("setcpm(10/4)"), undefined);
    assert.equal(declaredBpm("const BPM = 152 + 1; setcpm(BPM/4)"), undefined);
    const adversarial = "setcpm(120/4);if(0){" + "[a=".repeat(7990) + "1" + "]".repeat(7990) + "}";
    const t0 = performance.now();
    assert.equal(declaredBpm(adversarial), 120);
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 2000, `declaredBpm must scan 32 KB adversarial JS in linear time (took ${elapsedMs.toFixed(1)} ms)`);
  });

  test("Pass 42: declaredBpm scans repeated ASI var/let/const declarations in O(N) time", () => {
    const multiDecl = "const x = 1\nconst BPM = 136\nsetcpm(BPM / 4)";
    assert.equal(declaredBpm(multiDecl), 136);
    const repeatedLet = "let,".repeat(5330) + "s ".repeat(5330) + "setcpm(120/4)";
    const t0 = performance.now();
    assert.equal(declaredBpm(repeatedLet), 120);
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 100, `declaredBpm must not be quadratic on repeated let/var declarations (took ${elapsedMs.toFixed(1)} ms)`);
  });
});
