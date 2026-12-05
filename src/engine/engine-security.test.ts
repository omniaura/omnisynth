// Run with `bun run test:engine` (bun test src/engine src/library).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AudioEngine, MAX_SECTION_BARS, isAllowedSynthType, isSafeEngineKey, isSafeParamSegment } from "./engine";
import { applyOp, cellular, genetic, lsystem, parseRules, type EvolveContext } from "./evolution";
import { MAX_EXPANDED_STEPS, MAX_STEPS, Mutators, expandToBars, parseSteps, scaleNotes, type Step } from "./patterns";
import { INSTRUMENT_PRESETS } from "./presets";
import { usePatch, usePattern } from "../library/index";
import { PATTERN_LIBRARY } from "../library/patterns";

const ctx: EvolveContext = { key: "C", scale: "minor", isDrum: false, seed: [{ note: "C4" }], subdivision: "16n" };

describe("engine patch and constructor allowlist", () => {
  test("createPatch rejects non-synth Tone classes (Player, Sampler, Convolver, UserMedia) and unsafe ids", () => {
    const eng = new AudioEngine();
    for (const disallowed of ["Player", "Sampler", "Convolver", "ToneAudioBuffer", "UserMedia", "constructor", "__proto__"]) {
      assert.equal(isAllowedSynthType(disallowed), false);
      assert.throws(
        () => eng.createPatch("custom-test", { type: disallowed as never, options: { url: "https://attacker.invalid/a.wav" } }),
        /unsupported synth type/,
      );
    }
    for (const badId of ["", "__proto__", "constructor", "prototype", "toString", "valueOf"]) {
      assert.equal(isSafeEngineKey(badId), false);
      assert.throws(() => eng.createPatch(badId, { type: "Synth", options: {} }), /invalid patch id/);
    }
    assert.equal(eng.getPatch("toString"), undefined);
    assert.equal(eng.getPatch("__proto__"), undefined);
  });

  test("createPatch sanitizes nested options and clamps voice count/spread", () => {
    const eng = new AudioEngine();
    const pollutedOptions = JSON.parse('{"oscillator":{"type":"fatsawtooth","count":999,"spread":9999,"__proto__":{"polluted":1}},"_internal":123}');
    try {
      const patch = eng.createPatch("safe-sanitized-patch", { type: "Synth", options: pollutedOptions });
      assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined);
      assert.equal((patch.options.oscillator as Record<string, unknown>).count, 8);
      assert.equal((patch.options.oscillator as Record<string, unknown>).spread, 100);
      assert.equal("_internal" in patch.options, false);
    } finally {
      delete INSTRUMENT_PRESETS["safe-sanitized-patch"];
    }
  });
});

describe("parameter graph prototype isolation", () => {
  test("resolveParam blocks __proto__, constructor, prototype, private _ fields, and Object.prototype keys", () => {
    const eng = new AudioEngine();
    const sharedProto = { frequency: 440 };
    const fakeNode = Object.create(sharedProto) as Record<string, unknown>;
    fakeNode.wet = { value: 0.5, rampTo() {} };
    fakeNode._internalGain = 1;
    (eng as unknown as { tracks: Map<string, unknown> }).tracks.set("t1", {
      config: { id: "t1", name: "t1", instrument: "kick", volume: 0, pattern: { subdivision: "16n", notes: [] } },
      synth: fakeNode,
      fxSlots: [],
      channel: { volume: { value: 0, rampTo() {} } },
      panner: { pan: { value: 0, rampTo() {} } },
    });

    for (const seg of ["__proto__", "constructor", "prototype", "toString", "_internalGain"]) {
      assert.equal(isSafeParamSegment(seg), false);
    }
    assert.equal(eng.resolveParam("t1.synth.__proto__.frequency"), null);
    assert.equal(eng.resolveParam("t1.synth.constructor.length"), null);
    assert.equal(eng.resolveParam("t1.synth.toString"), null);
    assert.equal(eng.resolveParam("t1.synth._internalGain"), null);
    assert.equal(eng.resolveParam("t1.fx.-1.wet"), null);
    assert.equal(sharedProto.frequency, 440, "prototype property must not be mutated");

    // Legitimate parameter path continues to resolve cleanly.
    const wet = eng.resolveParam("t1.synth.wet");
    assert.ok(wet);
    wet.set(0.75);
    assert.equal(wet.get(), 0.75);
    assert.throws(() => eng.setParam("bpm", Number.NaN), /finite number/);
  });
});

describe("generator, pattern, and library DoS & prototype bounds", () => {
  test("parseSteps enforces MAX_STEPS and strips unknown/prototype keys", () => {
    assert.throws(() => parseSteps(Array.from({ length: MAX_STEPS + 1 }, () => null)), /maximum length/);
    const raw = JSON.parse('[{"note":"C4","velocity":0.8,"extra":"drop","__proto__":{"p":1}}]');
    const [step] = parseSteps(raw);
    assert.equal(step.note, "C4");
    assert.equal(step.velocity, 0.8);
    assert.equal("extra" in step, false);
    assert.equal((Object.prototype as Record<string, unknown>).p, undefined);
  });

  test("lsystem, genetic, markov, cellular, euclidean, scaleSequence, expandToBars, and library helpers are bounded", () => {
    // lsystem rejects unknown prototype-name symbols instead of crashing on rules["toString"].trim()
    assert.throws(() => lsystem("C", "minor", "toString", {}), /unknown L-system symbol/);
    const lsysBounded = lsystem("C", "minor", "0 2", { "0": "0 2", "2": "0 2" }, 99, 99, 1_000_000);
    assert.ok(lsysBounded.length <= MAX_STEPS);

    const seed: Step[] = [{ note: "C4" }, { rest: true }, { note: "G4" }, { rest: true }];
    const start = Date.now();
    const gen = genetic(seed, ctx, { density: 0.5 }, 1_000_000, 1_000_000, 0.15);
    assert.equal(gen.length, seed.length);
    assert.ok(Date.now() - start < 2000, "genetic evolution must stay bounded");

    const mk = applyOp(seed, { type: "markov", length: 1_000_000 }, ctx);
    assert.ok(mk.length <= MAX_STEPS);

    assert.equal(Mutators.euclidean(5, 1_000_000).length, MAX_STEPS);
    assert.equal(Mutators.scaleSequence("C", "minor", 999, 1_000_000).length, MAX_STEPS);
    assert.ok(scaleNotes("C", "toString", -1000, 1000).length < 200);
    assert.equal(cellular(Array.from({ length: MAX_STEPS + 50 }, () => ({ hit: true }))).length, MAX_STEPS);
    assert.equal(expandToBars([{ hit: true }], "32n", 10_000, 32, 1).length, MAX_EXPANDED_STEPS);

    assert.throws(() => parseRules(Array.from({ length: 40 }, () => ({ ops: [{ type: "reverse" }] }))), /at most 32/);
    assert.throws(() => usePatch("toString"), /no library patch/);
    assert.throws(() => usePattern("toString"), /no library pattern/);
    const pat = usePattern(PATTERN_LIBRARY[0].id, { bars: 100_000 });
    assert.ok(pat.steps.length <= MAX_SECTION_BARS * 32);
  });
});

describe("importSong validation", () => {
  test("importSong rejects non-object input and oversized step arrays before mutating state", async () => {
    const eng = new AudioEngine();
    await assert.rejects(eng.importSong(null as never), /JSON object/);
    await assert.rejects(eng.importSong([] as never), /JSON object/);
    await assert.rejects(
      eng.importSong({
        version: 3,
        timestamp: 0,
        bpm: 120,
        timeSignature: [4, 4],
        key: "C",
        scale: "minor",
        tracks: [
          {
            id: "t1",
            name: "t1",
            instrument: "kick",
            volume: -6,
            pattern: { subdivision: "16n", notes: Array.from({ length: MAX_STEPS + 1 }, () => ({ rest: true })) },
          },
        ],
        sections: [],
        arrangement: [],
        customPatches: [],
      }),
      /maximum length/,
    );
  });
});
