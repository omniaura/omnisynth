// Run with `bun run test:engine` (bun test src/engine src/library).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as Tone from "tone";
import {
  AudioEngine,
  MAX_EVOLUTION_OPS_PER_BAR,
  MAX_OSCILLATOR_PARTIALS,
  MAX_SECTION_BARS,
  MAX_TOTAL_EFFECTS,
  MAX_TOTAL_REVERBS,
  MAX_TOTAL_REVERB_SECONDS,
  MAX_TOTAL_SECTION_STEPS,
  fxResourceUsage,
  isAllowedSynthType,
  isSafeEngineKey,
  isSafeParamSegment,
  resolveClampedEffectTimeOrRate,
  sanitizeFxList,
  sanitizeOscillatorType,
} from "./engine";
import { MAX_EVOLUTION_STEP_BUDGET, applyOp, cellular, genetic, lsystem, parseRules, type EvolveContext, type EvolutionStepBudget } from "./evolution";
import { ModMatrix } from "./modulation";
import { MAX_EXPANDED_STEPS, MAX_STEPS, MarkovChain, Mutators, expandToBars, parseSteps, scaleNotes, type Step } from "./patterns";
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
    const pollutedOptions = JSON.parse(
      '{"oscillator":{"type":"fatsawtooth99999999","count":999,"spread":9999,"partialCount":500000000,"__proto__":{"polluted":1}},"modulation":{"type":"sawtooth123456","partialCount":999999},"context":{"evil":1},"onsilence":"bad","voice":"Player","attackNoise":999999,"delayTime":8,"dampening":15000,"_internal":123}',
    );
    try {
      const patch = eng.createPatch("safe-sanitized-patch", { type: "Synth", options: pollutedOptions });
      assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined);
      const osc = patch.options.oscillator as Record<string, unknown>;
      const mod = patch.options.modulation as Record<string, unknown>;
      assert.equal(osc.count, 8);
      assert.equal(osc.spread, 100);
      assert.equal(osc.partialCount, MAX_OSCILLATOR_PARTIALS);
      assert.equal(osc.type, `fatsawtooth${MAX_OSCILLATOR_PARTIALS}`);
      assert.equal(mod.partialCount, MAX_OSCILLATOR_PARTIALS);
      assert.equal(mod.type, `sawtooth${MAX_OSCILLATOR_PARTIALS}`);
      assert.equal(patch.options.attackNoise, 20);
      assert.equal(patch.options.delayTime, 8, "chorus delayTime in ms must not be truncated by global sanitizer");
      assert.equal(patch.options.dampening, 15000, "freeverb dampening up to 20000 Hz must be preserved");
      assert.equal("context" in patch.options, false);
      assert.equal("onsilence" in patch.options, false);
      assert.equal("voice" in patch.options, false);
      assert.equal("_internal" in patch.options, false);
      assert.equal(sanitizeOscillatorType("sawtooth999999"), `sawtooth${MAX_OSCILLATOR_PARTIALS}`);
      assert.equal(sanitizeOscillatorType("triangle0"), "triangle");
      assert.equal(sanitizeOscillatorType("fatsawtooth"), "fatsawtooth");
      assert.equal(sanitizeOscillatorType("sawtooth16"), "sawtooth16");

      // modulationType / baseType / carrierType harmonic suffixes, fadeIn/fadeOut, and string envelope times must also clamp.
      const prevContext = Tone.getContext();
      const fakeTransport = { bpm: { value: 120 }, timeSignature: 4 };
      Tone.setContext({ transport: fakeTransport } as unknown as Tone.BaseContext);
      const fmPatch = eng.createPatch("safe-fm-modtype", {
        type: "Synth",
        options: {
          oscillator: {
            type: "fmsine",
            modulationType: "sawtooth99999999",
            baseType: "square99999999",
            carrierType: "triangle99999999",
          },
          portamento: "2n",
          noise: { type: "white", fadeIn: 9999, fadeOut: "1000s" },
          envelope: { attack: "4m", decay: "99999", release: "10000s", sustain: 0.5 },
        },
      });
      try {
        const fmOsc = fmPatch.options.oscillator as Record<string, unknown>;
        const fmNoise = fmPatch.options.noise as Record<string, unknown>;
        const fmEnv = fmPatch.options.envelope as Record<string, unknown>;
        assert.equal(fmOsc.modulationType, `sawtooth${MAX_OSCILLATOR_PARTIALS}`);
        assert.equal(fmOsc.baseType, `square${MAX_OSCILLATOR_PARTIALS}`);
        assert.equal(fmOsc.carrierType, `triangle${MAX_OSCILLATOR_PARTIALS}`);
        assert.equal(fmNoise.fadeIn, 10);
        assert.equal(fmNoise.fadeOut, 10);
        // Notation strings must resolve to bounded numeric seconds so lowering BPM (e.g. 120 -> 40) cannot exceed caps.
        fakeTransport.bpm.value = 40;
        assert.equal(typeof fmPatch.options.portamento, "number");
        assert.ok((fmPatch.options.portamento as number) <= 1);
        assert.equal(typeof fmEnv.attack, "number");
        assert.equal(fmEnv.attack, 8);
        assert.equal(fmEnv.decay, 30);
        assert.equal(fmEnv.release, 12);
      } finally {
        Tone.setContext(prevContext);
        delete INSTRUMENT_PRESETS["safe-fm-modtype"];
      }

      // Type-confused numeric strings / arrays must never fall through unclamped to Tone.js constructors.
      const typeConfused = eng.createPatch("safe-type-confused", {
        type: "Synth",
        options: {
          oscillator: {
            type: ["fatsawtooth99999999"],
            modulationType: ["sawtooth99999999"],
            baseType: 12345,
            carrierType: { bad: true },
            count: "500000",
            partialCount: "50000000",
            spread: [99999],
          },
          maxPolyphony: "100000",
          maxDelay: "999",
          attackNoise: [9999],
          dampening: "999999",
          resonance: "999999",
          harmonicity: "999",
          modulationIndex: "99999",
          octaves: "999",
          portamento: ["9999"],
          pitchDecay: ["9999"],
          envelope: {
            attack: ["999999"],
            decay: ["999999"],
            sustain: "999",
            release: ["999999"],
          },
          noise: {
            fadeIn: ["9999"],
            fadeOut: ["9999"],
          },
        },
      });
      try {
        const tcOsc = typeConfused.options.oscillator as Record<string, unknown>;
        const tcEnv = typeConfused.options.envelope as Record<string, unknown>;
        const tcNoise = typeConfused.options.noise as Record<string, unknown>;
        for (const k of ["type", "modulationType", "baseType", "carrierType", "count", "partialCount", "spread"]) {
          assert.equal(Object.hasOwn(tcOsc, k), false, `type-confused oscillator.${k} must be dropped`);
        }
        for (const k of ["maxPolyphony", "maxDelay", "attackNoise", "dampening", "resonance", "harmonicity", "modulationIndex", "octaves", "portamento", "pitchDecay"]) {
          assert.equal(Object.hasOwn(typeConfused.options, k), false, `type-confused ${k} must be dropped`);
        }
        for (const k of ["attack", "decay", "sustain", "release"]) {
          assert.equal(Object.hasOwn(tcEnv, k), false, `type-confused envelope.${k} must be dropped`);
        }
        for (const k of ["fadeIn", "fadeOut"]) {
          assert.equal(Object.hasOwn(tcNoise, k), false, `type-confused noise.${k} must be dropped`);
        }
      } finally {
        delete INSTRUMENT_PRESETS["safe-type-confused"];
      }
    } finally {
      delete INSTRUMENT_PRESETS["safe-sanitized-patch"];
    }
  });

  test("resolveClampedEffectTimeOrRate clamps out-of-range numeric and musical strings", () => {
    const prevContext = Tone.getContext();
    Tone.setContext({ transport: { bpm: { value: 120 }, timeSignature: 4 } } as unknown as Tone.BaseContext);
    try {
      // Valid in-range musical strings are preserved for tempo sync.
      assert.equal(resolveClampedEffectTimeOrRate("8n", "8n", 0, 2, "time"), "8n");
      assert.equal(resolveClampedEffectTimeOrRate("4n.", "8n", 0, 2, "time"), "4n.");
      assert.equal(resolveClampedEffectTimeOrRate("0:1:0", "8n", 0, 2, "time"), "0:1:0");
      assert.equal(resolveClampedEffectTimeOrRate("4n", "4n", 0.01, 40, "rate"), "4n");
      assert.equal(resolveClampedEffectTimeOrRate("2hz", "4n", 0.01, 40, "rate"), "2hz");
      // Out-of-range delay strings (e.g. 99999m or 1000s) are clamped to maxNum (2s).
      assert.equal(resolveClampedEffectTimeOrRate("99999m", "8n", 0, 2, "time"), 2);
      assert.equal(resolveClampedEffectTimeOrRate("1000s", "8n", 0, 2, "time"), 2);
      assert.equal(resolveClampedEffectTimeOrRate("100000", "8n", 0, 2, "time"), 2);
      // Out-of-range LFO rate strings are clamped to [0.01, 40] Hz.
      assert.equal(resolveClampedEffectTimeOrRate("99999hz", "4n", 0.01, 40, "rate"), 40);
      assert.equal(resolveClampedEffectTimeOrRate("0.0001hz", "4n", 0.01, 40, "rate"), 0.01);
      // Unsupported/malformed strings (Tone.js v15 parses "4n+8n" via parseFloat as 4s) fall back safely.
      assert.equal(resolveClampedEffectTimeOrRate("4n+8n", "8n", 0, 2, "time"), "8n");
      assert.equal(resolveClampedEffectTimeOrRate("not-a-time", "8n", 0, 2, "time"), "8n");
      assert.equal(resolveClampedEffectTimeOrRate("1e9", "8n", 0, 2, "time"), "8n");
      assert.equal(resolveClampedEffectTimeOrRate("99999999999999999m", "8n", 0, 2, "time"), "8n");
    } finally {
      Tone.setContext(prevContext);
    }
  });
});

describe("parameter graph prototype isolation", () => {
  test("resolveParam blocks __proto__, constructor, prototype, private _ fields, Object.prototype keys, and internal Tone context/graph fields", () => {
    const eng = new AudioEngine();
    const sharedProto = { frequency: 440 };
    const fakeCtx = {
      lookAhead: 0.1,
      destination: { volume: { value: 0, rampTo() {} } },
      transport: { bpm: { value: 120, rampTo() {} } },
      rawContext: { destination: { channelCount: 2 } },
    };
    const fakeNode = Object.create(sharedProto) as Record<string, unknown>;
    fakeNode.wet = { value: 0.5, rampTo() {} };
    fakeNode._internalGain = 1;
    fakeNode.context = fakeCtx;
    fakeNode.output = { gain: { value: 1, rampTo() {} } };
    fakeNode.partialCount = 4;
    (eng as unknown as { tracks: Map<string, unknown> }).tracks.set("t1", {
      config: { id: "t1", name: "t1", instrument: "kick", volume: 0, pattern: { subdivision: "16n", notes: [] } },
      synth: fakeNode,
      fxSlots: [],
      channel: { volume: { value: 0, rampTo() {} } },
      panner: { pan: { value: 0, rampTo() {} } },
    });

    for (const seg of ["__proto__", "constructor", "prototype", "toString", "_internalGain", "context", "rawContext", "destination", "transport", "output", "input", "partialCount", "modulationType", "baseType", "carrierType", "maxDelay", "lookAhead"]) {
      assert.equal(isSafeParamSegment(seg), false);
    }
    assert.equal(eng.resolveParam("t1.synth.__proto__.frequency"), null);
    assert.equal(eng.resolveParam("t1.synth.constructor.length"), null);
    assert.equal(eng.resolveParam("t1.synth.toString"), null);
    assert.equal(eng.resolveParam("t1.synth._internalGain"), null);
    assert.equal(eng.resolveParam("t1.synth.context.lookAhead"), null);
    assert.equal(eng.resolveParam("t1.synth.context.destination.volume"), null);
    assert.equal(eng.resolveParam("t1.synth.context.transport.bpm"), null);
    assert.equal(eng.resolveParam("t1.synth.context.rawContext.destination.channelCount"), null);
    assert.equal(eng.resolveParam("t1.synth.output.gain"), null);
    assert.equal(eng.resolveParam("t1.synth.partialCount"), null);
    assert.equal(eng.resolveParam("t1.fx.-1.wet"), null);
    assert.equal(sharedProto.frequency, 440, "prototype property must not be mutated");
    assert.equal(fakeCtx.lookAhead, 0.1, "context property must not be mutated");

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

    // Unsafe/reserved/oversized track IDs reject during preflight before mutating engine state.
    for (const badId of ["__proto__", "bpm", "master", "x".repeat(129)]) {
      await assert.rejects(
        eng.importSong({
          version: 3,
          timestamp: 0,
          bpm: 120,
          timeSignature: [4, 4],
          key: "C",
          scale: "minor",
          tracks: [{ id: badId, name: "bad", instrument: "kick", volume: -6, pattern: { subdivision: "16n", notes: [{ hit: true }] } }],
          sections: [],
          arrangement: [],
          customPatches: [],
        }),
        /invalid track id/,
      );
    }
  });

  test("importSong rejects malicious customPatches (Player/__proto__/toString/builtin overwrite) and round-trips 256-bar 32n sections (8192 steps)", async () => {
    const prevContext = Tone.getContext();
    const fakeTransport = {
      bpm: { value: 120, rampTo() {}, cancelScheduledValues() {}, setValueAtTime() {} },
      timeSignature: [4, 4],
      stop() {},
      position: 0,
    };
    Tone.setContext({ transport: fakeTransport, state: "running" } as unknown as Tone.BaseContext);
    const originalKick = INSTRUMENT_PRESETS.kick;
    const eng = new AudioEngine();
    (eng as unknown as { init: () => Promise<void> }).init = async () => {
      (eng as unknown as { started: boolean }).started = true;
    };
    (eng as unknown as { setMasterFx: () => void }).setMasterFx = () => {};
    (eng as unknown as { addTrack: (cfg: import("./engine").TrackConfig) => unknown }).addTrack = (cfg) => {
      (eng.tracks as unknown as Map<string, unknown>).set(cfg.id, {
        config: cfg,
        current: cfg.pattern,
        seed: cfg.pattern.notes,
        muted: false,
        solo: false,
        rules: [],
        fxSlots: [],
        effects: [],
        synth: { dispose() {} },
        loop: { stop() {}, dispose() {} },
        panner: { pan: { value: cfg.pan ?? 0, rampTo(v: number) { this.value = v; } }, dispose() {} },
        channel: { volume: { value: cfg.volume, rampTo(v: number) { this.value = v; } }, dispose() {} },
        meter: { dispose() {} },
      });
    };

    try {
      const maliciousPatches = JSON.parse(
        JSON.stringify([
          { id: "evil-player", type: "Player", options: { url: "https://attacker.invalid/a.wav" } },
          { id: "__proto__", type: "Synth", options: { polluted: true } },
          { id: "toString", type: "Synth", options: {} },
          { id: "kick", type: "Synth", options: { oscillator: { type: "square" } } },
          { id: "valid-custom-import", type: "Synth", options: { oscillator: { type: "fatsawtooth", count: 99 } } },
        ]),
      );

      // Build an 8192-step section pattern (256 bars * 32n in 4/4) with a custom edit on the final step.
      const expanded = expandToBars([{ hit: true }], "32n", MAX_SECTION_BARS, 4, 4);
      assert.equal(expanded.length, 8192);
      expanded[8191] = { hit: true, velocity: 0.42 };

      await eng.importSong({
        version: 3,
        timestamp: 0,
        bpm: Number.NaN,
        timeSignature: [4, 4],
        key: "C",
        scale: "minor",
        tracks: [{ id: "hats", name: "Hats", instrument: "hihat", volume: -6, pattern: { subdivision: "32n", notes: [{ hit: true }] } }],
        sections: [{ id: "drop", name: "Drop", bars: MAX_SECTION_BARS, trackPatterns: { hats: expanded } }],
        arrangement: ["drop"],
        customPatches: maliciousPatches,
      });

      assert.equal(eng.bpm, 120, "NaN bpm must fall back to 120");
      assert.equal(Object.hasOwn(INSTRUMENT_PRESETS, "evil-player"), false, "disallowed Tone.Player patch must be skipped");
      assert.equal(Object.hasOwn(INSTRUMENT_PRESETS, "toString"), false, "unsafe patch id toString must be skipped");
      assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined, "__proto__ patch must not pollute prototype");
      assert.equal(INSTRUMENT_PRESETS.kick, originalKick, "built-in preset kick must not be overwritten");
      assert.equal(Object.hasOwn(INSTRUMENT_PRESETS, "valid-custom-import"), true, "valid custom patch must load");
      assert.equal((INSTRUMENT_PRESETS["valid-custom-import"].options.oscillator as Record<string, unknown>).count, 8);

      // Verify the 8192-step 256-bar 32n section round-trips without being dropped.
      const exported = eng.exportSong("Long Section");
      assert.equal(exported.sections[0].trackPatterns.hats.length, 8192);
      await eng.importSong(exported);
      const reloaded = eng.sections.get("drop")?.trackPatterns.hats;
      assert.equal(reloaded?.length, 8192, "256-bar 32n section pattern must round-trip intact");
      assert.equal(reloaded?.[8191]?.velocity, 0.42, "per-section edit at step 8191 must be preserved");

      // updateTrack clamps non-finite/out-of-range volume and pan.
      const updated = eng.updateTrack("hats", { volume: Number.POSITIVE_INFINITY, pan: Number.NaN });
      assert.equal(updated.volume, -6);
      assert.equal(updated.pan, 0);
      const clamped = eng.updateTrack("hats", { volume: 99, pan: -5 });
      assert.equal(clamped.volume, 6);
      assert.equal(clamped.pan, -1);
    } finally {
      delete INSTRUMENT_PRESETS["valid-custom-import"];
      Tone.setContext(prevContext);
    }
  });

  test("sanitizeFxList preserves slot alignment across malformed entries, parseRules preserves max_generations: 0, and ModMatrix caps automations", () => {
    const chain = sanitizeFxList([null, { type: "" }, { type: "reverb", decay: 2 }, { type: "filter", frequency: 900 }]);
    assert.equal(chain.length, 4);
    assert.equal(chain[0].type, "__invalid__");
    assert.equal(chain[1].type, "__invalid__");
    assert.equal(chain[2].type, "reverb");
    assert.equal(chain[3].type, "filter");

    const [zeroRule] = parseRules([{ ops: [{ type: "reverse" }], max_generations: 0 }]);
    assert.equal(zeroRule.max_generations, 0);

    const mods = new ModMatrix(
      () => ({ path: "bpm", min: 40, max: 300, get: () => 120, set: () => {} }),
      () => null,
    );
    for (let i = 0; i < 128; i++) {
      mods.addAutomation({ id: `a-${i}`, target: "bpm", from: 100, to: 120, bars: 4 }, 0);
    }
    // Updating an existing automation id succeeds; adding a 129th distinct id rejects.
    mods.addAutomation({ id: "a-0", target: "bpm", from: 110, to: 130, bars: 2 }, 0);
    assert.throws(() => mods.addAutomation({ id: "a-overflow", target: "bpm", from: 100, to: 120, bars: 4 }, 0), /automation limit/);
  });

  test("song key generation bounds long/empty names and collisions so save/load/delete stay consistent", async () => {
    const prevStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const map = new Map<string, string>();
    const stubStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
      key: (i: number) => [...map.keys()][i] ?? null,
      get length() {
        return map.size;
      },
    };
    Object.defineProperty(globalThis, "localStorage", { value: stubStorage, configurable: true, writable: true });
    try {
      const { isValidSongKey, songKeyBase, deleteSong, loadSong } = await import("../lib/songs");
      const longKey = songKeyBase("a".repeat(300));
      assert.ok(isValidSongKey(longKey), `long song key must be valid: len=${longKey.length}`);
      assert.ok(isValidSongKey(`${longKey}-42`), "collision-suffixed long key must stay valid");
      const emptyKey = songKeyBase("!!!");
      assert.ok(isValidSongKey(emptyKey), "punctuation-only song name must produce valid key");
      assert.equal(isValidSongKey("omnisynth.settings"), false);
      assert.equal(isValidSongKey("omnisynth.song."), false);
      await assert.rejects(loadSong("omnisynth.settings"), /invalid song key/);
      stubStorage.setItem("omnisynth.settings", '{"budget":"balanced"}');
      deleteSong("omnisynth.settings");
      assert.equal(stubStorage.getItem("omnisynth.settings"), '{"budget":"balanced"}', "deleteSong must ignore non-song keys");
    } finally {
      if (prevStorageDesc) Object.defineProperty(globalThis, "localStorage", prevStorageDesc);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  test("ModMatrix and AudioEngine enforce modulation, macro, section, and arrangement bounds & safe keys", () => {
    const mods = new ModMatrix(
      () => ({ path: "bpm", min: 40, max: 300, get: () => 120, set: () => {} }),
      () => null,
    );
    // Unsafe mod/automation/macro IDs and invalid numeric parameters are rejected.
    for (const badId of ["", "__proto__", "toString", "constructor"]) {
      assert.throws(() => mods.add({ id: badId, source: { type: "bar" }, target: "bpm", depth: 10, offset: 120 }), /invalid modulation id/);
      assert.throws(() => mods.addAutomation({ id: badId, target: "bpm", from: 100, to: 120, bars: 4 }, 0), /invalid automation id/);
      assert.throws(() => mods.setMacro(badId, 0.5), /invalid macro name/);
    }
    assert.throws(() => mods.add({ id: "m1", source: { type: "bar" }, target: "bpm", depth: Number.NaN, offset: 120 }), /finite numbers/);
    assert.throws(() => mods.add({ id: "m1", source: { type: "bar" }, target: "bpm", depth: 10, offset: 120, curve: -1 }), /curve must be/);
    assert.throws(() => mods.add({ id: "m1", source: { type: "lfo", rate: 1e9 }, target: "bpm", depth: 10, offset: 120 }), /positive rate/);
    const prevContext = Tone.getContext();
    Tone.setContext({ transport: { bpm: { value: 120 }, timeSignature: [4, 4] } } as unknown as Tone.BaseContext);
    try {
      assert.throws(() => mods.add({ id: "m1", source: { type: "lfo", rate: "0.0001" }, target: "bpm", depth: 10, offset: 120 }), /positive rate/);
      assert.throws(() => mods.add({ id: "m1", source: { type: "lfo", rate: "10000hz" }, target: "bpm", depth: 10, offset: 120 }), /positive rate/);
      mods.add({ id: "m-valid-str", source: { type: "lfo", rate: "4n" }, target: "bpm", depth: 10, offset: 120 });
      mods.remove("m-valid-str");
    } finally {
      Tone.setContext(prevContext);
    }

    for (let i = 0; i < 128; i++) {
      mods.add({ id: `m-${i}`, source: { type: "bar" }, target: "bpm", depth: 10, offset: 120 });
      mods.setMacro(`mac-${i}`, 0.5);
    }
    // Updating existing IDs succeeds; adding a 129th distinct ID rejects.
    mods.add({ id: "m-0", source: { type: "bar" }, target: "bpm", depth: 20, offset: 120 });
    mods.setMacro("mac-0", 0.75);
    assert.throws(() => mods.add({ id: "m-overflow", source: { type: "bar" }, target: "bpm", depth: 10, offset: 120 }), /modulation limit/);
    assert.throws(() => mods.setMacro("mac-overflow", 0.5), /macro limit/);

    // AudioEngine section & arrangement bounds + safe IDs + bpm range.
    const eng = new AudioEngine();
    for (const badId of ["", "__proto__", "toString", "constructor"]) {
      assert.throws(() => eng.createSection(badId, "Bad", 4), /invalid section id/);
    }
    assert.throws(() => eng.createSection("s-bad-bpm", "Bad BPM", 4, { bpm: 0 }), /section bpm must be between 40 and 300/);
    assert.throws(() => eng.createSection("s-bad-bpm2", "Bad BPM", 4, { bpm: 999 }), /section bpm must be between 40 and 300/);
    for (let i = 0; i < 128; i++) {
      eng.createSection(`sec-${i}`, `Section ${i}`, 4);
    }
    assert.throws(() => eng.createSection("sec-overflow", "Overflow", 4), /section limit/);
    assert.throws(() => eng.updateSection("sec-0", { bpm: 5 }), /section bpm must be between 40 and 300/);
    assert.throws(() => eng.setArrangement(Array.from({ length: 513 }, () => "sec-0")), /arrangement exceeds maximum/);

    // AudioEngine.mutate must use own-property lookup and reject Object.prototype method names.
    (eng.tracks as unknown as Map<string, unknown>).set("m-track", {
      config: { id: "m-track", name: "m-track", instrument: "kick", volume: 0, pattern: { subdivision: "16n", notes: [{ note: "C4" }] } },
      current: { subdivision: "16n", notes: [{ note: "C4" }] },
      seed: [{ note: "C4" }],
      rules: [],
      isDrum: false,
    });
    for (const protoKey of ["toString", "valueOf", "constructor", "__proto__", "hasOwnProperty"]) {
      assert.throws(() => eng.mutate("m-track", protoKey), /unknown mutation/);
    }
  });

  test("genetic, densityMorph, lsystem, MarkovChain, parseSteps, and createPatch enforce runtime CPU/memory and option bounds", () => {
    // 1. Large-pattern genetic() & densityMorph() must stay bounded and fast (no O(N^2) splice stall or 70M-object blowup).
    const bigSteps: Step[] = Array.from({ length: MAX_EXPANDED_STEPS }, (_, i) =>
      i % 2 === 0 ? { note: "C3", duration: "16n", velocity: 0.8 } : { rest: true },
    );
    const tMorph = performance.now();
    const morphed = Mutators.densityMorph(bigSteps, 0.9, { note: "C3", duration: "16n" });
    assert.equal(morphed.length, MAX_EXPANDED_STEPS);
    assert.ok(performance.now() - tMorph < 1000, "densityMorph on MAX_EXPANDED_STEPS must run in linear time");

    const tGen = performance.now();
    const evolved = genetic(bigSteps, { ...ctx, seed: bigSteps }, { density: 0.6, syncopation: 0.4, similarity: 0.8 }, 50, 64, 0.5);
    assert.equal(evolved.length, MAX_EXPANDED_STEPS);
    assert.ok(performance.now() - tGen < 2000, "genetic() on MAX_EXPANDED_STEPS must stay within step budget");

    // 2. lsystem() bounds multi-MB rule values before regex/splitting and rejects oversized rule maps.
    const hugeRule = "0 ".repeat(300_000);
    const tLs = performance.now();
    const lsSteps = lsystem("C", "minor", "0 0 0 0", { "0": hugeRule }, 6, 4, 64);
    assert.equal(lsSteps.length, 64);
    assert.ok(performance.now() - tLs < 1000, "lsystem() must slice and cache huge rule strings");
    const tooManyRules = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`r${i}`, "0 1"]));
    assert.throws(() => lsystem("C", "minor", "r0", tooManyRules, 2, 4, 16), /at most 64 L-system rules/);

    // 3. MarkovChain.generate() hoists transition keys outside the loop (O(N) instead of O(N^2)).
    const chain = new MarkovChain(1);
    const uniqueSteps: Step[] = Array.from({ length: 2048 }, (_, i) => ({ note: `N${i}` }));
    chain.train(uniqueSteps);
    const tMk = performance.now();
    const generated = chain.generate([{ note: "MISSING" }], 2048, 1);
    assert.equal(generated.length, 2048);
    assert.ok(performance.now() - tMk < 1000, "MarkovChain.generate() must not copy keys on every miss");

    // 4. parseSteps() bounds note and duration string lengths (including shorthand string steps).
    assert.throws(() => parseSteps([{ note: "C".repeat(64) }]), /note must be/);
    assert.throws(() => parseSteps([{ note: ["C4", "D".repeat(64)] }]), /note must be/);
    assert.throws(() => parseSteps([{ note: "C4", duration: "8".repeat(32) }]), /duration must be/);
    assert.throws(() => parseSteps(["C".repeat(64)]), /note must be/);

    // 5. createPatch() clamps PluckSynth resonance to NormalRange (0..0.99), restricts rolloff, and enforces MAX_CUSTOM_PATCHES.
    const eng = new AudioEngine();
    const createdIds: string[] = [];
    try {
      const pluck = eng.createPatch("test-pluck-res", {
        type: "PluckSynth",
        options: { resonance: 5000, dampening: 4000 },
      });
      createdIds.push("test-pluck-res");
      assert.equal(pluck.options?.resonance, 0.99, "PluckSynth resonance must clamp to NormalRange <= 0.99");

      const metal = eng.createPatch("test-metal-res", {
        type: "MetalSynth",
        options: { resonance: 5000 },
      });
      createdIds.push("test-metal-res");
      assert.equal(metal.options?.resonance, 5000, "MetalSynth resonance keeps Hz range up to 8000");

      const mono = eng.createPatch("test-mono-rolloff", {
        type: "MonoSynth",
        options: { filter: { rolloff: -999, type: "lowpass" } },
      });
      createdIds.push("test-mono-rolloff");
      assert.equal((mono.options?.filter as Record<string, unknown>)?.rolloff, undefined, "invalid filter rolloff must be dropped");

      const monoOk = eng.createPatch("test-mono-rolloff", {
        type: "MonoSynth",
        options: { filter: { rolloff: -24, type: "lowpass" } },
      });
      assert.equal((monoOk.options?.filter as Record<string, unknown>)?.rolloff, -24, "valid filter rolloff must be preserved");

      // Fill remaining custom patch slots up to 128, verify updating succeeds, and adding a 129th rejects.
      let existingCustom = Object.values(INSTRUMENT_PRESETS).filter((p) => p?.custom === true).length;
      let idx = 0;
      while (existingCustom < 128) {
        const id = `test-cap-patch-${idx++}`;
        eng.createPatch(id, { type: "Synth", options: {} });
        createdIds.push(id);
        existingCustom++;
      }
      // Updating an existing custom patch at the cap still succeeds.
      eng.createPatch("test-pluck-res", { type: "PluckSynth", options: { resonance: 0.8 } });
      assert.throws(() => eng.createPatch("test-cap-overflow", { type: "Synth", options: {} }), /custom patch limit/);
    } finally {
      for (const id of createdIds) delete INSTRUMENT_PRESETS[id];
    }
  });

  test("resolveParam/setParam enforce node-aware PluckSynth resonance, block Reverb IR regeneration params, and clamp/round PitchShift/Chebyshev/Freeverb/Compressor", () => {
    const eng = new AudioEngine();
    const sets: Array<{ node: string; payload: Record<string, unknown> }> = [];
    const makeNode = (name: string, props: Record<string, unknown>) => ({
      name,
      ...props,
      get: () => ({ ...props }),
      set: (payload: Record<string, unknown>) => {
        sets.push({ node: name, payload });
        Object.assign(props, payload);
      },
    });

    const pluckSynth = makeNode("PluckSynth", { resonance: 0.7, dampening: 4000 });
    const metalSynth = makeNode("MetalSynth", { resonance: 4000 });
    const reverbFx = makeNode("Reverb", { decay: 2.5, preDelay: 0.01, wet: { value: 0.3 } });
    const pitchShiftFx = makeNode("PitchShift", { windowSize: 0.1, pitch: 0, wet: { value: 0.5 } });
    const chebyFx = makeNode("Chebyshev", { order: 3, wet: { value: 0.3 } });
    const freeverbFx = makeNode("Freeverb", { roomSize: { value: 0.7 }, wet: { value: 0.3 } });
    const compFx = makeNode("Compressor", { attack: { value: 0.003 }, release: { value: 0.25 } });
    const chorusFx = makeNode("Chorus", { delayTime: 3.5, wet: { value: 0.4 } });

    (eng.tracks as unknown as Map<string, unknown>).set("pluck", {
      synth: pluckSynth,
      fxSlots: [reverbFx, pitchShiftFx, chebyFx, freeverbFx, compFx, chorusFx],
      channel: { volume: { value: 0 } },
      panner: { pan: { value: 0 } },
      config: { id: "pluck", volume: 0, pan: 0 },
    });
    (eng.tracks as unknown as Map<string, unknown>).set("metal", {
      synth: metalSynth,
      fxSlots: [],
      channel: { volume: { value: 0 } },
      panner: { pan: { value: 0 } },
      config: { id: "metal", volume: 0, pan: 0 },
    });

    // 1. PluckSynth resonance clamps to NormalRange [0, 0.99] instead of MetalSynth's [50, 8000].
    const pluckResHandle = eng.resolveParam("pluck.synth.resonance");
    assert.ok(pluckResHandle);
    assert.equal(pluckResHandle!.min, 0);
    assert.equal(pluckResHandle!.max, 0.99);
    assert.equal(eng.setParam("pluck.synth.resonance", 8000), 0.99);
    assert.equal(eng.setParam("pluck.synth.resonance", 0.5), 0.5);

    const metalResHandle = eng.resolveParam("metal.synth.resonance");
    assert.ok(metalResHandle);
    assert.equal(metalResHandle!.min, 50);
    assert.equal(metalResHandle!.max, 8000);

    // 2. Tone.Reverb decay & preDelay are blocked from runtime modulation/setParam; wet stays modulatable.
    assert.equal(eng.resolveParam("pluck.fx.0.decay"), null, "Reverb.decay must be blocked to prevent OfflineAudioContext regeneration DoS");
    assert.equal(eng.resolveParam("pluck.fx.0.preDelay"), null, "Reverb.preDelay must be blocked to prevent OfflineAudioContext regeneration DoS");
    assert.ok(eng.resolveParam("pluck.fx.0.wet"), "Reverb.wet must remain modulatable");

    // 3. PitchShift.windowSize clamps to [0.03, 0.1] so 0 cannot trigger 1.2 / 0 === Infinity.
    assert.equal(eng.setParam("pluck.fx.1.windowSize", 0), 0.03);
    assert.equal(eng.setParam("pluck.fx.1.windowSize", 10), 0.1);

    // 4. Chebyshev.order is blocked from runtime modulation/setParam (rebuilds 4096-point WaveShaper curve synchronously); wet stays modulatable.
    assert.equal(eng.resolveParam("pluck.fx.2.order"), null, "Chebyshev.order must be blocked to prevent 32n-tick CPU DoS");
    assert.ok(eng.resolveParam("pluck.fx.2.wet"), "Chebyshev.wet must remain modulatable");

    // 5. Freeverb.roomSize <= 0.99, Compressor attack <= 1 / release <= 5, Chorus delayTime in [2, 20].
    assert.equal(eng.setParam("pluck.fx.3.roomSize", 1.5), 0.99);
    assert.equal(eng.setParam("pluck.fx.4.attack", 5), 1);
    assert.equal(eng.setParam("pluck.fx.4.release", 12), 5);
    assert.equal(eng.setParam("pluck.fx.5.delayTime", 0), 2);
    assert.equal(eng.setParam("pluck.fx.5.delayTime", 50), 20);
  });

  test("importSong ignores unknown section trackPatterns keys and bounds parsed section patterns", async () => {
    const eng = new AudioEngine();
    // Stub init() and addTrack() so importSong can be exercised in pure Node/Bun without Web Audio.
    (eng as unknown as { init: () => Promise<void> }).init = async () => {};
    (eng as unknown as { stop: () => void }).stop = () => {};
    (eng as unknown as { setMasterFx: () => void }).setMasterFx = () => {};
    (eng as unknown as { addTrack: (cfg: { id: string }) => void }).addTrack = (cfg) => {
      (eng.tracks as unknown as Map<string, unknown>).set(cfg.id, { config: cfg, muted: false, solo: false });
    };
    const prevContext = Tone.getContext();
    Tone.setContext({ transport: { bpm: { value: 120 }, timeSignature: [4, 4] } } as unknown as Tone.BaseContext);
    try {
      const floodedPatterns: Record<string, Array<{ note: string }>> = {
        lead: [{ note: "C4" }],
      };
      for (let i = 0; i < 500; i++) {
        floodedPatterns[`ghost_${i}`] = [{ note: "C4" }];
      }
      await eng.importSong({
        version: 3,
        name: "bounded-sections",
        timestamp: 0,
        bpm: 120,
        timeSignature: [4, 4],
        key: "C",
        scale: "minor",
        tracks: [
          {
            id: "lead",
            name: "Lead",
            instrument: "synth",
            volume: -6,
            pan: 0,
            pattern: { subdivision: "16n", notes: [{ note: "C4" }] },
            fx: [],
          },
        ],
        sections: [
          {
            id: "sec1",
            name: "Section 1",
            bars: 4,
            trackPatterns: floodedPatterns,
          },
        ],
        arrangement: ["sec1"],
        customPatches: [],
        masterFx: [],
      });
      const sec = eng.sections.get("sec1");
      assert.ok(sec);
      assert.deepEqual(Object.keys(sec!.trackPatterns), ["lead"]);
    } finally {
      Tone.setContext(prevContext);
    }
  });

  test("AudioEngine enforces aggregate effect, reverb, reverb-IR-seconds, and section-step caps", async () => {
    // 1. fxResourceUsage counts only live supported effects and clamps reverb IR durations.
    const u = fxResourceUsage([
      { type: "reverb", decay: 999, preDelay: 99 },
      { type: "__invalid__" },
      { type: "filter", frequency: 800 },
    ]);
    assert.equal(u.effects, 2);
    assert.equal(u.reverbs, 1);
    assert.equal(u.reverbSeconds, 32);

    const eng = new AudioEngine();
    const baseTrack = (id: string, fx: Array<{ type: string; decay?: number; preDelay?: number }>) => ({
      id,
      name: id,
      instrument: "kick",
      volume: -6,
      pan: 0,
      pattern: { subdivision: "16n" as const, notes: [{ hit: true }] },
      fx,
    });
    const baseSong = (tracks: ReturnType<typeof baseTrack>[], masterFx: Array<{ type: string; decay?: number; preDelay?: number }> = []) => ({
      version: 3 as const,
      timestamp: 0,
      bpm: 120,
      timeSignature: [4, 4] as [number, number],
      key: "C",
      scale: "minor",
      tracks,
      sections: [],
      arrangement: [],
      customPatches: [],
      masterFx,
    });

    // 2. importSong preflight rejects excessive live reverbs, reverb IR seconds, and total effects before mutating state.
    await assert.rejects(
      eng.importSong(baseSong([baseTrack("t1", Array.from({ length: MAX_TOTAL_REVERBS + 1 }, () => ({ type: "reverb", decay: 0.5 })))])),
      /maximum of 16 live reverbs/,
    );
    await assert.rejects(
      eng.importSong(baseSong([baseTrack("t1", Array.from({ length: 4 }, () => ({ type: "reverb", decay: 30, preDelay: 2 })))])),
      /reverb IR budget/,
    );
    await assert.rejects(
      eng.importSong(
        baseSong(
          Array.from({ length: 7 }, (_, i) =>
            baseTrack(`t${i}`, Array.from({ length: 28 }, () => ({ type: "filter" }))),
          ),
        ),
      ),
      /maximum of 192 live effects/,
    );

    // 3. setMasterFx rejects exceeding aggregate reverb/effect limits when existing tracks already consume budget.
    (eng as unknown as { started: boolean }).started = true;
    (eng.tracks as unknown as Map<string, unknown>).set("existing", {
      config: baseTrack("existing", []),
      current: { subdivision: "16n", notes: [{ hit: true }] },
      seed: [{ hit: true }],
      muted: false,
      solo: false,
      rules: [],
      fxBudget: { effects: MAX_TOTAL_EFFECTS - 1, reverbs: MAX_TOTAL_REVERBS, reverbSeconds: MAX_TOTAL_REVERB_SECONDS - 1 },
      fxSlots: [],
      effects: [],
    });
    assert.throws(() => eng.setMasterFx([{ type: "reverb", decay: 0.5 }]), /reverb limit/);
    assert.throws(() => eng.setMasterFx([{ type: "filter" }, { type: "filter" }]), /effect limit/);

    // 4. createSection and setSectionPattern enforce MAX_TOTAL_SECTION_STEPS across sections and tracks.
    const engSec = new AudioEngine();
    for (let i = 0; i < 64; i++) {
      (engSec.tracks as unknown as Map<string, unknown>).set(`tr${i}`, {
        config: { id: `tr${i}`, name: `tr${i}`, instrument: "kick", volume: 0, pattern: { subdivision: "32n", notes: [{ hit: true }] } },
        current: { subdivision: "32n", notes: [{ hit: true }] },
        seed: [{ hit: true }],
        muted: false,
        solo: false,
        rules: [],
        fxSlots: [],
        effects: [],
        fxBudget: { effects: 0, reverbs: 0, reverbSeconds: 0 },
      });
    }
    // 64 tracks * 256 bars * 32 steps/bar = 524,288 fits exactly once; a second section must reject.
    engSec.createSection("s1", "S1", MAX_SECTION_BARS);
    assert.throws(() => engSec.createSection("s2", "S2", 1), /section pattern budget exceeded/);
    assert.equal(engSec.sections.has("s2"), false);
    assert.ok(MAX_TOTAL_SECTION_STEPS === 524_288);
    // clear() on an uninitialized AudioEngine must succeed without throwing "engine not started".
    assert.doesNotThrow(() => new AudioEngine().clear());

    // 5. importSong clears prior masterFxBudget before adding incoming tracks so a valid song near the cap is not skipped.
    const prevContext = Tone.getContext();
    Tone.setContext({
      transport: { bpm: { value: 120, rampTo() {}, cancelScheduledValues() {}, setValueAtTime() {} }, timeSignature: [4, 4], stop() {}, position: 0 },
      state: "running",
    } as unknown as Tone.BaseContext);
    try {
      const engImp = new AudioEngine();
      (engImp as unknown as { init: () => Promise<void> }).init = async () => {
        (engImp as unknown as { started: boolean }).started = true;
      };
      (engImp as unknown as { masterFxBudget: { effects: number; reverbs: number; reverbSeconds: number } }).masterFxBudget = {
        effects: 20,
        reverbs: 4,
        reverbSeconds: 20,
      };
      (engImp as unknown as { setMasterFx: (chain: Array<{ type: string }>) => void }).setMasterFx = (chain) => {
        const u = fxResourceUsage(chain as never);
        (engImp as unknown as { assertEffectBudget: (u: unknown, opts: unknown) => void }).assertEffectBudget(u, { excludeMaster: true });
        (engImp as unknown as { masterFxBudget: typeof u }).masterFxBudget = u;
      };
      (engImp as unknown as { addTrack: (cfg: import("./engine").TrackConfig) => void }).addTrack = (cfg) => {
        const u = fxResourceUsage(cfg.fx);
        (engImp as unknown as { assertEffectBudget: (u: unknown, opts: unknown) => void }).assertEffectBudget(u, {});
        (engImp.tracks as unknown as Map<string, unknown>).set(cfg.id, {
          config: cfg,
          current: cfg.pattern,
          seed: cfg.pattern.notes,
          muted: false,
          solo: false,
          rules: [],
          fxSlots: [],
          effects: [],
          fxBudget: u,
          loop: { stop() {}, dispose() {} },
          synth: { dispose() {} },
          panner: { dispose() {} },
          channel: { dispose() {} },
          meter: { dispose() {} },
        });
      };
      // 6 tracks * 30 filters = 180 effects + 0 masterFx fits 192, whereas 180 + stale 20 = 200 would fail if masterFx wasn't cleared first.
      await engImp.importSong(
        baseSong(
          Array.from({ length: 6 }, (_, i) => baseTrack(`n${i}`, Array.from({ length: 30 }, () => ({ type: "filter" })))),
          [],
        ),
      );
      assert.equal(engImp.tracks.size, 6, "importSong must clear prior masterFxBudget before adding tracks");
    } finally {
      Tone.setContext(prevContext);
    }

    // 6. createPatch reducing a shared patch across multiple tracks succeeds against stale sibling budgets and rolls back on rebuild failure.
    const engPatch = new AudioEngine();
    (engPatch as unknown as { started: boolean }).started = true;
    const sharedId = "test-shared-budget-patch";
    try {
      const initialPatch = engPatch.createPatch(sharedId, {
        type: "Synth",
        options: {},
        effects: Array.from({ length: 10 }, () => ({ type: "filter" })),
      });
      const makeMockTrack = (id: string, instrument: string, effectsCount: number) => ({
        config: { id, name: id, instrument, volume: 0, pan: 0, pattern: { subdivision: "16n" as const, notes: [{ hit: true }] }, fx: [] },
        current: { subdivision: "16n", notes: [{ hit: true }] },
        seed: [{ hit: true }],
        muted: false,
        solo: false,
        rules: [],
        fxSlots: [],
        effects: [],
        fxBudget: { effects: effectsCount, reverbs: 0, reverbSeconds: 0 },
        loop: { start() {}, stop() {}, dispose() {} },
      });
      // Other tracks hold 180 effects; two sibling tracks carry stale 10-effect budgets.
      // Reducing patch from 10 -> 5 yields final 180 + 5 + 5 = 190 <= 192, even though intermediate 180 + 10 + 5 = 195 > 192.
      (engPatch.tracks as unknown as Map<string, unknown>).set("other", makeMockTrack("other", "kick", 180));
      (engPatch.tracks as unknown as Map<string, unknown>).set("s1", makeMockTrack("s1", sharedId, 10));
      (engPatch.tracks as unknown as Map<string, unknown>).set("s2", makeMockTrack("s2", sharedId, 10));
      let failRebuild = false;
      (engPatch as unknown as { addTrack: (cfg: import("./engine").TrackConfig) => void }).addTrack = (cfg) => {
        if (failRebuild && cfg.id === "s2") throw new Error("simulated rebuild failure");
        const presetFx = INSTRUMENT_PRESETS[cfg.instrument]?.effects ?? [];
        const incoming = fxResourceUsage([...presetFx, ...(cfg.fx ?? [])]);
        const excl = (engPatch as unknown as { budgetExcludeTrackIds: Set<string> | null }).budgetExcludeTrackIds;
        const excludeTrackIds = excl ? new Set(excl) : new Set([cfg.id]);
        excludeTrackIds.add(cfg.id);
        (engPatch as unknown as { assertEffectBudget: (u: unknown, o: unknown) => void }).assertEffectBudget(incoming, { excludeTrackIds });
        const cur = engPatch.tracks.get(cfg.id) as unknown as { fxBudget: typeof incoming };
        cur.fxBudget = incoming;
      };
      engPatch.createPatch(sharedId, {
        type: "Synth",
        options: {},
        effects: Array.from({ length: 5 }, () => ({ type: "filter" })),
      });
      assert.equal((engPatch.tracks.get("s1") as unknown as { fxBudget: { effects: number } }).fxBudget.effects, 5);
      assert.equal((engPatch.tracks.get("s2") as unknown as { fxBudget: { effects: number } }).fxBudget.effects, 5);
      assert.equal(INSTRUMENT_PRESETS[sharedId].effects?.length, 5);

      // Failed rebuild restores previous preset and already-rebuilt sibling budget.
      failRebuild = true;
      assert.throws(
        () =>
          engPatch.createPatch(sharedId, {
            type: "Synth",
            options: {},
            effects: Array.from({ length: 3 }, () => ({ type: "filter" })),
          }),
        /simulated rebuild failure/,
      );
      assert.equal(INSTRUMENT_PRESETS[sharedId].effects?.length, 5, "failed patch rebuild must restore previous preset");
      assert.equal((engPatch.tracks.get("s1") as unknown as { fxBudget: { effects: number } }).fxBudget.effects, 5, "failed patch rebuild must roll back s1");
      assert.equal(initialPatch.type, "Synth");
    } finally {
      delete INSTRUMENT_PRESETS[sharedId];
    }
  });

  test("MarkovChain, genetic(), parseRules(), runEvolution(), oscillator partialCount/baseType, and ModMatrix sources enforce bounds", () => {
    // 1. MarkovChain.generate() runs in O(N + M * uniqueStates) rather than O(N * M) on skewed inputs.
    const skewed = Array.from({ length: 16_384 }, () => ({ note: "C4" }));
    const chain = new MarkovChain(1);
    chain.train(skewed);
    const tMk = performance.now();
    const outMk = chain.generate([{ note: "C4" }], 4096, 1);
    assert.equal(outMk.length, 4096);
    assert.ok(performance.now() - tMk < 250, "MarkovChain.generate() on skewed 16k input must not stall");
    assert.equal(chain.generate([{ note: "C4" }], Number.NaN, Number.NaN).length, 0);
    assert.equal(chain.generate([{ note: "C4" }], 16, Number.NaN).length, 16);

    // 2. genetic() accounts for ctx.seed.length in its step budget when similarity is set.
    const hugeSeed: Step[] = Array.from({ length: 32_768 }, () => ({ note: "C4" }));
    const tGen = performance.now();
    const evolved = genetic([{ note: "C4" }], { ...ctx, seed: hugeSeed }, { similarity: 0.5 }, 50, 64, 0.2);
    assert.equal(evolved.length, 1);
    assert.ok(performance.now() - tGen < 250, "genetic() must account for ctx.seed.length in MAX_GENETIC_STEP_BUDGET");

    // 3. parseRules() rejects unknown op types and oversized lsystem rules, and non-finite mutator inputs stay safe.
    assert.throws(() => parseRules([{ ops: [{ type: "not_an_op" as never }] }]), /unknown evolve op/);
    assert.throws(
      () =>
        parseRules([
          {
            ops: [
              {
                type: "lsystem",
                axiom: "0",
                rules: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`k${i}`, "0"])),
              },
            ],
          },
        ]),
      /at most 64 L-system rules/,
    );
    assert.equal(Mutators.rotate([{ note: "C4" }, { note: "D4" }], Number.NaN).length, 2);
    assert.equal(Mutators.dropout([{ note: "C4" }], Number.NaN).length, 1);
    const humanized = Mutators.humanize([{ note: "C4", velocity: 0.8 }], Number.NaN, Number.POSITIVE_INFINITY)[0];
    assert.ok(Number.isFinite(humanized.velocity) && humanized.velocity! >= 0.2 && humanized.velocity! <= 1.0);
    assert.equal(humanized.nudge, undefined);
    assert.equal(Mutators.transposeScale([{ note: "C4" }], Number.NaN, "C", "minor")[0].note, "C4");
    assert.equal(Mutators.stutter([{ note: "C4" }], Number.NaN, Number.NaN).length, 1);
    assert.equal(Mutators.scaleSequence("C", "minor", 4, 8, { stepSize: Number.NaN, restProbability: Number.NaN, velocityRange: [Number.NaN, Number.NaN] }).length, 8);

    // 4. runEvolution() caps aggregate evolution ops strictly at MAX_EVOLUTION_OPS_PER_BAR without overshooting.
    const engEv = new AudioEngine();
    let appliedOps = 0;
    let appliedRules = 0;
    (engEv as unknown as { applyRule: (_id: string, rule: { ops: unknown[] }) => void }).applyRule = (_id, rule) => {
      appliedRules++;
      appliedOps += Math.max(1, rule.ops.length);
    };
    // 15 rules * 17 ops = 255 ops, followed by a 2-op rule (255 + 2 = 257 > 256) which must not run.
    const rulesNearCap = parseRules([
      ...Array.from({ length: 15 }, () => ({ every: 1, ops: Array.from({ length: 17 }, () => ({ type: "reverse" as const })) })),
      { every: 1, ops: [{ type: "reverse" as const }, { type: "reverse" as const }] },
    ]);
    (engEv.tracks as unknown as Map<string, unknown>).set("e1", {
      config: { id: "e1", name: "e1", instrument: "kick", volume: 0, pattern: { subdivision: "16n", notes: [{ hit: true }] } },
      current: { subdivision: "16n", notes: [{ hit: true }] },
      seed: [{ hit: true }],
      muted: false,
      solo: false,
      rules: rulesNearCap,
      isDrum: true,
    });
    (engEv as unknown as { runEvolution: () => void }).runEvolution();
    assert.equal(appliedRules, 15);
    assert.equal(appliedOps, 255);
    assert.ok(appliedOps <= MAX_EVOLUTION_OPS_PER_BAR);

    // 5. Oscillator type/partialCount/baseType alignment prevents Tone digit concatenation (e.g. sine64 + 63 -> sine6463) and clamps playbackRate/Q.
    const engPatch = new AudioEngine();
    try {
      const p1 = engPatch.createPatch("test-osc-concat", {
        type: "Synth",
        options: {
          oscillator: { type: "sine64", partialCount: 63, baseType: "square64" },
          filter: { Q: 99999 },
          playbackRate: 99999,
        },
      });
      const o1 = p1.options.oscillator as Record<string, unknown>;
      assert.equal(o1.type, "sine63");
      assert.equal(o1.partialCount, 63);
      assert.equal(o1.baseType, "square");
      assert.equal((p1.options.filter as Record<string, unknown>).Q, 24);
      assert.equal(p1.options.playbackRate, 16);

      const p2 = engPatch.createPatch("test-osc-basetype-concat", {
        type: "Synth",
        options: { oscillator: { type: "fmsine64", baseType: "sawtooth64" } },
      });
      const o2 = p2.options.oscillator as Record<string, unknown>;
      assert.equal(o2.type, "fmsine64");
      assert.equal(o2.baseType, "sawtooth");

      // Pass 73: `partials` array also activates `partialCount` in Tone.Oscillator, so `baseType`
      // numeric suffixes must be stripped to prevent `"square64" + "64" -> "square6464"`.
      const p3 = engPatch.createPatch("test-osc-partials-basetype", {
        type: "Synth",
        options: {
          oscillator: {
            partials: Array.from({ length: 64 }, () => 1),
            baseType: "square64",
          },
        },
      });
      const o3 = p3.options.oscillator as Record<string, unknown>;
      assert.equal(o3.baseType, "square");
    } finally {
      delete INSTRUMENT_PRESETS["test-osc-concat"];
      delete INSTRUMENT_PRESETS["test-osc-basetype-concat"];
      delete INSTRUMENT_PRESETS["test-osc-partials-basetype"];
    }

    // 6. ModMatrix.add() rejects overlong LFO rate strings, out-of-range random.smooth, and unsafe follower/macro keys.
    const mods = new ModMatrix(
      () => ({ path: "bpm", min: 40, max: 300, get: () => 120, set: () => {} }),
      () => null,
    );
    assert.throws(() => mods.add({ id: "m-long", source: { type: "lfo", rate: "4n".repeat(20) }, target: "bpm", depth: 10, offset: 120 }), /positive rate/);
    assert.throws(() => mods.add({ id: "m-smooth-hi", source: { type: "random", rate: 2, smooth: 1 }, target: "bpm", depth: 10, offset: 120 }), /smooth must be a finite number/);
    assert.throws(() => mods.add({ id: "m-smooth-nan", source: { type: "random", rate: 2, smooth: Number.NaN }, target: "bpm", depth: 10, offset: 120 }), /smooth must be a finite number/);
    assert.throws(() => mods.add({ id: "m-fol", source: { type: "follower", track: "__proto__" }, target: "bpm", depth: 10, offset: 120 }), /valid track id/);
    assert.throws(() => mods.add({ id: "m-mac", source: { type: "macro", name: "constructor" }, target: "bpm", depth: 10, offset: 120 }), /valid name/);
  });

  test("AudioEngine skips Tone.getDraw().schedule() when stepListeners is empty or context is offline", () => {
    const engine = new AudioEngine();
    const prevContext = Tone.getContext();
    let scheduleCalls = 0;
    const scheduledFns: Array<() => void> = [];
    const fakeDraw = {
      schedule(fn: () => void) {
        scheduleCalls++;
        scheduledFns.push(fn);
      },
      cancel() {},
    };
    const fakeCtx = { draw: fakeDraw, isOffline: false };
    Tone.setContext(fakeCtx as unknown as Tone.BaseContext);
    try {
      const invokeDraw = (engine as unknown as { scheduleStepDraw: (id: string, step: number, time: number) => void }).scheduleStepDraw.bind(engine);
      // 1. With no stepListeners registered, stepping must not schedule any Draw callbacks.
      for (let i = 0; i < 16; i++) invokeDraw("draw-test-track", i, i * 0.025);
      assert.equal(scheduleCalls, 0, "Tone.getDraw().schedule must not be called when stepListeners is empty");

      // 2. Even with a stepListener registered, offline contexts must not schedule Draw callbacks.
      const seen: Array<{ trackId: string; step: number }> = [];
      const unsub = engine.onStep((ev) => seen.push(ev));
      try {
        fakeCtx.isOffline = true;
        for (let i = 0; i < 16; i++) invokeDraw("draw-test-track", i, i * 0.025);
        assert.equal(scheduleCalls, 0, "Tone.getDraw().schedule must not be called during offline renders");

        // 3. When online with a listener, Draw scheduling still fires normally.
        fakeCtx.isOffline = false;
        invokeDraw("draw-test-track", 3, 1.0);
        assert.equal(scheduleCalls, 1, "Tone.getDraw().schedule should run when online with active stepListeners");
        scheduledFns[0]();
        assert.deepEqual(seen, [{ trackId: "draw-test-track", step: 3 }]);
      } finally {
        unsub();
      }
    } finally {
      Tone.setContext(prevContext);
    }
  });

  test("AudioEngine.applyRule() and updateTrack() enforce MAX_TOTAL_SECTION_STEPS and shared evolution step budget", () => {
    const engine = new AudioEngine();
    const internal = engine as unknown as {
      tracks: Map<string, { config: { id: string; instrument: string; volume: number; pan: number; fx: unknown[]; pattern: { notes: Step[]; subdivision: "16n" } }; current: { notes: Step[]; subdivision: "16n" }; seed: Step[]; rules: unknown[]; isDrum: boolean; channel: { volume: { rampTo: () => void } }; panner: { pan: { rampTo: () => void } }; loop: { stop: () => void; dispose: () => void }; synth: { dispose: () => void }; effects: unknown[]; meter: { dispose: () => void }; muted: boolean; solo: boolean; stepIndex: number }>;
      sections: Map<string, { id: string; name: string; bars: number; trackPatterns: Record<string, Step[]> }>;
      arrangement: string[];
      currentSectionIndex: number;
      currentSectionSteps: () => number;
      runEvolution: () => void;
    };

    const seed2: Step[] = [{ note: "C4" }, { note: "E4" }];
    const mkFakeTrack = (id: string, notes: Step[], rules: unknown[] = []) => ({
      config: { id, instrument: "lead", volume: -6, pan: 0, fx: [], pattern: { notes: [...notes], subdivision: "16n" as const } },
      current: { notes: [...notes], subdivision: "16n" as const },
      seed: [...notes],
      rules,
      isDrum: false,
      channel: { volume: { rampTo() {} } },
      panner: { pan: { rampTo() {} } },
      loop: { stop() {}, dispose() {} },
      synth: { dispose() {} },
      effects: [],
      meter: { dispose() {} },
      muted: false,
      solo: false,
      stepIndex: 0,
    });

    // 1. Pre-fill existing sections right below MAX_TOTAL_SECTION_STEPS (leaving 1000 steps of headroom).
    const fillerCount = 16;
    const fillerSteps = Math.floor((MAX_TOTAL_SECTION_STEPS - 1000) / fillerCount);
    const bigArr = Array.from({ length: fillerSteps }, () => ({ note: "C4" }) as Step);
    for (let i = 0; i < fillerCount; i++) {
      const sid = `sec-fill-${i}`;
      internal.sections.set(sid, { id: sid, name: sid, bars: 1, trackPatterns: { "t-0": bigArr } });
      internal.arrangement.push(sid);
    }
    const activeSecId = "sec-active";
    internal.sections.set(activeSecId, { id: activeSecId, name: activeSecId, bars: 1, trackPatterns: {} });
    internal.arrangement.push(activeSecId);
    internal.currentSectionIndex = internal.arrangement.length - 1;
    internal.tracks.set("t-0", mkFakeTrack("t-0", seed2));

    // (a) updateTrack({ notes }) exceeding MAX_TOTAL_SECTION_STEPS must throw and leave section untouched.
    assert.throws(
      () => engine.updateTrack("t-0", { notes: Array.from({ length: 2048 }, () => ({ note: "C4" })) }),
      /section pattern budget exceeded/,
    );
    assert.equal(internal.sections.get(activeSecId)?.trackPatterns["t-0"], undefined);

    // (b) applyRule() with a markov length growth exceeding MAX_TOTAL_SECTION_STEPS must throw atomically.
    assert.throws(
      () =>
        engine.applyRule("t-0", {
          id: "grow",
          every: 1,
          ops: [{ type: "markov", order: 1, length: 4096 }],
        }),
      /section pattern budget exceeded/,
    );
    assert.equal(internal.sections.get(activeSecId)?.trackPatterns["t-0"], undefined);
    assert.ok(internal.currentSectionSteps() <= MAX_TOTAL_SECTION_STEPS);

    // 2. Shared evolution step budget bounds stacked genetic ops across applyAllRules() and runEvolution().
    const engine2 = new AudioEngine();
    const internal2 = engine2 as unknown as typeof internal;
    const longPattern: Step[] = Array.from({ length: 4096 }, (_, i) => (i % 2 === 0 ? { note: "C4" } : { rest: true }));
    const heavyOps = Array.from({ length: 32 }, () => ({
      type: "genetic" as const,
      density: 0.5,
      syncopation: 0.5,
      similarity: 0.5,
      generations: 6,
      population: 12,
    }));
    const heavyRules = Array.from({ length: 8 }, (_, i) => ({ id: `r-${i}`, every: 1, ops: heavyOps }));
    internal2.tracks.set("t-heavy", mkFakeTrack("t-heavy", longPattern, heavyRules));
    const t0 = performance.now();
    engine2.applyAllRules("t-heavy");
    const elapsedAll = performance.now() - t0;
    assert.ok(elapsedAll < 500, `applyAllRules() with 256 stacked genetic ops must stay bounded (took ${elapsedAll.toFixed(1)} ms)`);

    // Direct budget test: once exhausted, subsequent genetic() calls return steps immediately.
    const budget: EvolutionStepBudget = { remaining: MAX_EVOLUTION_STEP_BUDGET };
    const ctx: EvolveContext = { key: "C", scale: "minor", isDrum: false, seed: longPattern, subdivision: "16n" };
    genetic(longPattern, ctx, { density: 0.5, syncopation: 0.5, similarity: 0.5 }, 6, 12, 0.15, budget);
    assert.ok(budget.remaining < MAX_EVOLUTION_STEP_BUDGET, "genetic() must deduct work from shared budget");
    const drained: EvolutionStepBudget = { remaining: 0 };
    const unchanged = genetic(longPattern, ctx, { density: 0.5 }, 6, 12, 0.15, drained);
    assert.equal(unchanged, longPattern, "genetic() must short-circuit when shared step budget is exhausted");

    // A rule skipped because the remaining shared budget is too small for its genetic op must not
    // advance rule.fired or emit a false EvolveEvent.
    const events: unknown[] = [];
    const unsubEvolve = engine2.onEvolve((ev) => events.push(ev));
    try {
      const skippedRule: { id: string; every: number; max_generations: number; fired?: number; ops: Array<{ type: "genetic"; density: number; generations: number; population: number }> } = {
        id: "r-skip",
        every: 1,
        max_generations: 1,
        ops: [{ type: "genetic", density: 0.5, generations: 2, population: 4 }],
      };
      const tinyBudget: EvolutionStepBudget = { remaining: 100 };
      engine2.applyRule("t-heavy", skippedRule, tinyBudget);
      assert.equal(skippedRule.fired ?? 0, 0, "budget-skipped rule must not increment fired");
      assert.equal(events.length, 0, "budget-skipped rule must not emit EvolveEvent");
    } finally {
      unsubEvolve();
    }

    // 3. `param_walk`-only rules must NOT clone/constrain the 32,768-step track pattern on every firing.
    const bigSteps: Step[] = Array.from({ length: 16_384 }, (_, i) => (i % 2 === 0 ? { note: "C4" } : { rest: true }));
    const pwTrack = mkFakeTrack("t-pw", bigSteps, []);
    internal2.tracks.set("t-pw", pwTrack);
    const pwRule = { id: "r-pw", every: 1, ops: [{ type: "param_walk" as const, path: "t-pw.volume", step: 0.1 }] };
    const pwBudget: EvolutionStepBudget = { remaining: 100 };
    const beforeNotesRef = pwTrack.current.notes;
    engine2.applyRule("t-pw", pwRule, pwBudget, false);
    assert.equal(pwTrack.current.notes, beforeNotesRef, "param_walk-only rule must not clone pattern array");
    assert.equal(pwBudget.remaining, 99, "param_walk deducts 1 budget unit without cloning");

    // 4. Bar-clock evolution rate-limits rapid short bars (e.g. 1/32 @ 300 BPM = 0.025 s/bar = 40 bars/sec)
    // and enforces a cumulative offline step budget across bars.
    const engine3 = new AudioEngine();
    const internal3 = engine3 as unknown as typeof internal & {
      runEvolution: (barSeconds?: number) => void;
      currentBar: number;
      evolutionStepTokens: number;
      offlineEvolutionRemaining: number;
    };
    const fastPattern: Step[] = Array.from({ length: 8192 }, (_, i) => (i % 2 === 0 ? { note: "C4" } : { rest: true }));
    const fastRules = [
      {
        id: "r-fast",
        every: 1,
        ops: [{ type: "genetic" as const, density: 0.5, syncopation: 0.5, similarity: 0.5, generations: 20, population: 32 }],
      },
    ];
    internal3.tracks.set("t-fast", mkFakeTrack("t-fast", fastPattern, fastRules));
    internal3.currentBar = 1;
    // Drain initial burst, then simulate 200 rapid 0.025 s bars (5 seconds of song time at 1/32 @ 300 BPM).
    internal3.evolutionStepTokens = 0;
    let totalFired = 0;
    const unsubFast = engine3.onEvolve(() => totalFired++);
    try {
      const tFast0 = performance.now();
      for (let bar = 1; bar <= 200; bar++) {
        internal3.currentBar = bar;
        internal3.runEvolution(0.025);
      }
      const fastMs = performance.now() - tFast0;
      assert.ok(fastMs < 1000, `200 rapid 0.025s bars of heavy genetic evolution must stay bounded (took ${fastMs.toFixed(1)} ms)`);
      assert.ok(totalFired < 100, `rapid 0.025s bars must be rate-limited by song time (fired ${totalFired} times out of 200 bars)`);
    } finally {
      unsubFast();
    }
  });

  test("blocks Chebyshev.order, FatOscillator.count, and maxPolyphony from runtime modulation and runs MarkovChain.generate in O(N log M)", () => {
    const engine = new AudioEngine();
    const internal = engine as unknown as {
      nodeHandle: (path: string, node: Tone.ToneAudioNode, rest: string[]) => unknown;
    };
    const fakeCheby = {
      name: "Chebyshev",
      order: 4,
      wet: { value: 0.5 },
      get: () => ({ order: 4, wet: 0.5 }),
      set: () => {},
    } as unknown as Tone.ToneAudioNode;
    assert.equal(internal.nodeHandle("master.fx.0.order", fakeCheby, ["order"]), null, "Chebyshev.order must not be modulatable at 32n rate");
    assert.notEqual(internal.nodeHandle("master.fx.0.wet", fakeCheby, ["wet"]), null, "Chebyshev.wet remains modulatable");
    const fakeSynth = {
      maxPolyphony: 8,
      oscillator: { count: 4 },
      modulation: { count: 4 },
      get: () => ({ maxPolyphony: 8, oscillator: { count: 4 }, modulation: { count: 4 } }),
      set: () => {},
    } as unknown as Tone.ToneAudioNode;
    assert.equal(internal.nodeHandle("t.synth.maxPolyphony", fakeSynth, ["maxPolyphony"]), null);
    assert.equal(internal.nodeHandle("t.synth.oscillator.count", fakeSynth, ["oscillator", "count"]), null);
    assert.equal(internal.nodeHandle("t.synth.modulation.count", fakeSynth, ["modulation", "count"]), null);

    // High-fanout MarkovChain (2048 distinct transitions from C4): CDF caching keeps 4096 steps fast.
    const highFanoutSeed: Step[] = [];
    for (let i = 0; i < 2048; i++) {
      highFanoutSeed.push({ note: "C4" }, { note: `N${i}` });
    }
    const chain = new MarkovChain(1);
    chain.train(highFanoutSeed);
    const t0 = performance.now();
    for (let r = 0; r < 16; r++) {
      const out = chain.generate(highFanoutSeed, 4096, 0.7);
      assert.equal(out.length, 4096);
    }
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 500, `16 high-fanout Markov generations must stay fast with CDF caching (took ${elapsedMs.toFixed(1)} ms)`);
  });

  test("Pass 36: lsystem charges EvolutionStepBudget & caps rule/axiom sizes, and blocks oscillator.phase/filter.rolloff/exponent from modulation", () => {
    // 1. parseRules rejects oversized lsystem axioms, individual rules, and aggregate rule chars.
    assert.throws(
      () => parseRules([{ id: "r1", every: 1, ops: [{ type: "lsystem", axiom: "0 ".repeat(400) }] }]),
      /L-system axiom exceeds/,
    );
    assert.throws(
      () => parseRules([{ id: "r1", every: 1, ops: [{ type: "lsystem", rules: { "0": "0 ".repeat(200) } }] }]),
      /exceeds 256 characters/,
    );
    const aggregateRules: Record<string, string> = {};
    for (let i = 0; i < 16; i++) aggregateRules[String(i)] = "0 ".repeat(100); // 16 * 200 = 3200 > 2048
    assert.throws(
      () => parseRules([{ id: "r1", every: 1, ops: [{ type: "lsystem", rules: aggregateRules }] }]),
      /exceed 2048 total characters/,
    );

    // 2. applyOp("lsystem") on a 1-step track deducts real tokenization + rewrite work from EvolutionStepBudget
    //    and terminates quickly even across 256 stacked depth=6 ops.
    const ctx: EvolveContext = { key: "C", scale: "minor", isDrum: false, seed: [{ note: "C4" }], subdivision: "32n" };
    const oneStep: Step[] = [{ note: "C4" }];
    const budget: EvolutionStepBudget = { remaining: 5000 };
    const heavyOp = {
      type: "lsystem" as const,
      axiom: "0 0 0 0",
      rules: { "0": "0 0 0 0 0 0 0 0" },
      depth: 6,
    };
    const t0 = performance.now();
    for (let i = 0; i < 256; i++) {
      applyOp(oneStep, heavyOp, ctx, budget);
    }
    const elapsedMs = performance.now() - t0;
    assert.equal(budget.remaining, 0, "lsystem must charge rewrite symbol work against EvolutionStepBudget (not just steps.length = 1)");
    assert.ok(elapsedMs < 200, `256 stacked lsystem ops under budget must complete rapidly (took ${elapsedMs.toFixed(1)} ms)`);
    // Direct lsystem() calls hitting the aggregate 2048-char rule cap preserve unexpanded symbols instead of erasing them.
    const capRules: Record<string, string> = {};
    for (let i = 0; i < 8; i++) capRules[String(i)] = "0 ".repeat(128); // 8 * 256 = 2048 chars
    capRules["."] = ". 0";
    const capSteps = lsystem("C", "minor", "0 1 2 3 4 5 6 7 .", capRules, 1, 4, 2000);
    assert.ok(capSteps.some((s) => s.rest), "rule truncated at aggregate char cap must preserve symbol as identity instead of erasing it");

    // 3. BLOCKED_PARAM_SEGMENTS blocks oscillator.phase, filter.rolloff, and exponent from runtime modulation,
    //    and ModMatrix.step() isolates a throwing handle.set() so later modulations still run.
    const engine = new AudioEngine();
    const internal = engine as unknown as {
      nodeHandle: (path: string, node: Tone.ToneAudioNode, rest: string[]) => unknown;
    };
    const fakeNode = {
      oscillator: { phase: 0 },
      filter: { rolloff: -12 },
      exponent: 2,
      get: () => ({ oscillator: { phase: 0 }, filter: { rolloff: -12 }, exponent: 2 }),
      set: () => {},
    } as unknown as Tone.ToneAudioNode;
    assert.equal(internal.nodeHandle("t.synth.oscillator.phase", fakeNode, ["oscillator", "phase"]), null);
    assert.equal(internal.nodeHandle("t.synth.filter.rolloff", fakeNode, ["filter", "rolloff"]), null);
    assert.equal(internal.nodeHandle("t.fx.0.rolloff", fakeNode, ["rolloff"]), null);
    assert.equal(internal.nodeHandle("t.synth.exponent", fakeNode, ["exponent"]), null);

    let secondModSet = false;
    const matrix = new ModMatrix(
      (target) => {
        if (target === "bad.param") {
          return {
            path: target,
            min: 0,
            max: 1,
            get: () => 0,
            set: () => {
              throw new Error("rolloff can only be -12, -24, -48, -96");
            },
          };
        }
        if (target === "good.param") {
          return {
            path: target,
            min: 0,
            max: 1,
            get: () => 0,
            set: () => {
              secondModSet = true;
            },
          };
        }
        return null;
      },
      () => null,
    );
    matrix.setMacro("a", 0.5);
    matrix.add({ id: "m1", source: { type: "macro", name: "a" }, target: "bad.param", depth: 0.5, offset: 0.5 });
    matrix.add({ id: "m2", source: { type: "macro", name: "a" }, target: "good.param", depth: 0.5, offset: 0.5 });
    assert.doesNotThrow(() => {
      (matrix as unknown as { step: (t: number) => void }).step(Tone.now() + 1);
    }, "ModMatrix.step must catch handle.set errors without aborting remaining modulations");
    assert.equal(secondModSet, true, "remaining modulations after a throwing handle must still execute");
  });

  test("Pass 37: AudioEngine.nodeHandle blocks Chorus.spread and Tremolo.spread while preserving FatOscillator.spread", () => {
    const engine = new AudioEngine();
    const internal = engine as unknown as {
      nodeHandle: (path: string, node: Tone.ToneAudioNode, rest: string[]) => { get: () => number; set: (v: number) => void } | null;
    };
    const fakeChorus = {
      name: "Chorus",
      spread: 180,
      wet: { value: 0.5 },
      get: () => ({ spread: 180, wet: 0.5 }),
      set: () => {},
    } as unknown as Tone.ToneAudioNode;
    const fakeTremolo = {
      name: "Tremolo",
      spread: 180,
      wet: { value: 0.5 },
      get: () => ({ spread: 180, wet: 0.5 }),
      set: () => {},
    } as unknown as Tone.ToneAudioNode;
    const fakeSynth = {
      name: "PolySynth",
      oscillator: { spread: 20 },
      get: () => ({ oscillator: { spread: 20 } }),
      set: () => {},
    } as unknown as Tone.ToneAudioNode;

    assert.equal(internal.nodeHandle("master.fx.0.spread", fakeChorus, ["spread"]), null, "Chorus.spread must be blocked");
    assert.equal(internal.nodeHandle("t1.fx.0.spread", fakeTremolo, ["spread"]), null, "Tremolo.spread must be blocked");
    assert.notEqual(internal.nodeHandle("master.fx.0.wet", fakeChorus, ["wet"]), null, "Chorus.wet must remain addressable");
    assert.notEqual(
      internal.nodeHandle("t1.synth.oscillator.spread", fakeSynth, ["oscillator", "spread"]),
      null,
      "FatOscillator oscillator.spread must remain addressable",
    );
  });

  test("Pass 38: blocks OnePoleFilter/WaveShaper rebuild params from runtime modulation and enforces MAX_TOTAL_WORKLETS across Freeverb/BitCrusher/PluckSynth", async () => {
    const { fxResourceUsage, MAX_TOTAL_WORKLETS } = await import("./engine.ts");
    const engine = new AudioEngine();
    const internal = engine as unknown as {
      nodeHandle: (path: string, node: Tone.ToneAudioNode, rest: string[]) => { get: () => number; set: (v: number) => void } | null;
    };
    const mk = (name: string, props: Record<string, unknown>) =>
      ({ name, ...props, get: () => props, set: () => {} }) as unknown as Tone.ToneAudioNode;

    assert.equal(internal.nodeHandle("master.fx.0.dampening", mk("Freeverb", { dampening: 3000, roomSize: { value: 0.7 } }), ["dampening"]), null, "Freeverb.dampening must be blocked");
    assert.notEqual(internal.nodeHandle("master.fx.0.roomSize", mk("Freeverb", { dampening: 3000, roomSize: { value: 0.7 } }), ["roomSize"]), null, "Freeverb.roomSize signal remains addressable");
    assert.equal(internal.nodeHandle("t1.synth.dampening", mk("PluckSynth", { dampening: 4000, resonance: 0.9 }), ["dampening"]), null, "PluckSynth.dampening must be blocked");
    assert.equal(internal.nodeHandle("master.fx.0.smoothing", mk("Gate", { smoothing: 0.1, threshold: -40 }), ["smoothing"]), null, "Gate.smoothing must be blocked");
    assert.equal(internal.nodeHandle("master.fx.0.follower", mk("AutoWah", { follower: 0.2, sensitivity: 0 }), ["follower"]), null, "AutoWah.follower must be blocked");
    assert.equal(internal.nodeHandle("master.fx.0.distortion", mk("Distortion", { distortion: 0.4, wet: { value: 0.5 } }), ["distortion"]), null, "Distortion.distortion must be blocked");
    assert.notEqual(internal.nodeHandle("master.fx.0.wet", mk("Distortion", { distortion: 0.4, wet: { value: 0.5 } }), ["wet"]), null, "Distortion.wet signal remains addressable");

    // Freeverb charges 8 AudioWorkletNodes, BitCrusher charges 1, PluckSynth charges 1.
    const u = fxResourceUsage([{ type: "freeverb" }, { type: "bitcrusher" }], "PluckSynth");
    assert.equal(u.worklets, 10);

    // 9 Freeverbs = 72 worklets > MAX_TOTAL_WORKLETS (64) must be rejected by importSong and validateSong.
    const nineFreeverbs = Array.from({ length: 9 }, () => ({ type: "freeverb" }));
    const overWorkletSong = {
      version: 3,
      name: "Worklet Flood",
      timestamp: Date.now(),
      bpm: 120,
      timeSignature: [4, 4] as [number, number],
      key: "C",
      scale: "minor",
      tracks: [
        {
          id: "t1",
          name: "T1",
          instrument: "lead",
          volume: -6,
          pan: 0,
          pattern: { subdivision: "16n" as const, notes: [{ note: "C4", duration: "16n", velocity: 0.8 }] },
          fx: nineFreeverbs,
          muted: false,
          rules: [],
        },
      ],
      masterFx: [],
      sections: [],
      arrangement: [],
      modulations: [],
      macros: {},
    };
    await assert.rejects(
      () => engine.importSong(overWorkletSong as never),
      new RegExp(`maximum of ${MAX_TOTAL_WORKLETS} live AudioWorklet nodes`),
      "importSong must reject songs exceeding MAX_TOTAL_WORKLETS",
    );

    const { validateSong } = await import("../../cli/render.ts");
    const vRes = validateSong(overWorkletSong as never, ["lead", "pluck"]);
    assert.equal(vRes.ok, false, "validateSong must reject songs exceeding MAX_TOTAL_WORKLETS");
    assert.ok(vRes.errors.some((e) => e.includes("AudioWorklet")), `expected AudioWorklet error, got: ${vRes.errors.join("; ")}`);
  });

  test("Pass 41: parseSteps bounds step.duration and ModMatrix.add normalizes parsed mod.source", async () => {
    const { ModMatrix } = await import("./modulation.ts");
    for (const badDur of ["99999999999999m", "64m", "1e9", "0hz", "31s", "0", "foo"]) {
      assert.throws(
        () => parseSteps([{ note: "C4", duration: badDur }]),
        /invalid or out of range/,
        `parseSteps must reject step duration "${badDur}"`,
      );
    }
    const okSteps = parseSteps([
      { note: "C4", duration: "16n" },
      { note: "D4", duration: "4n." },
      { note: "E4", duration: "2m" },
      { note: "F4", duration: "0.5s" },
    ]);
    assert.equal(okSteps.length, 4);

    // ModMatrix.add must use the parsed ModSource (not discard it) so JSON-string follower sources still validate tracks.
    let targetVal = 0;
    const matrix = new ModMatrix(
      (path: string) => ({ path, get: () => targetVal, set: (v: number) => { targetVal = v; }, min: 0, max: 1 }),
      () => null,
    );
    assert.throws(
      () =>
        matrix.add({
          id: "m1",
          source: JSON.stringify({ type: "follower", track: "nonexistent" }) as never,
          target: "t1.volume",
          depth: 0.5,
          offset: 0,
        }),
      /follower: unknown track "nonexistent"/,
    );
  });

  test("Pass 78: importSong strips extra track keys, sanitizes instrument/name, guards INSTRUMENT_PRESETS, and external imports defer visuals + disable redo auto-play", async () => {
    const prevContext = Tone.getContext();
    const fakeTransport = { bpm: { value: 120 }, timeSignature: [4, 4], stop() {}, position: 0 };
    Tone.setContext({ transport: fakeTransport, state: "running" } as unknown as Tone.BaseContext);
    try {
      const engine = new AudioEngine();
      (engine as unknown as { init: () => Promise<void> }).init = async () => {
        (engine as unknown as { started: boolean }).started = true;
      };
      (engine as unknown as { stop: () => void }).stop = () => {};
      (engine as unknown as { setMasterFx: () => void }).setMasterFx = () => {};
      (engine as unknown as { addTrack: (cfg: import("./engine").TrackConfig) => unknown }).addTrack = (cfg) => {
        (engine.tracks as unknown as Map<string, unknown>).set(cfg.id, {
          config: cfg,
          current: cfg.pattern,
          seed: cfg.pattern.notes,
          muted: false,
          solo: false,
          rules: [],
          fxSlots: [],
          isDrum: false,
          dispose() {},
        });
      };
      await engine.importSong({
        version: 3,
        name: "Sanitized",
        timestamp: 0,
        bpm: 120,
        timeSignature: [4, 4],
        key: "C",
        scale: "minor",
        customPatches: [],
        sections: [],
        arrangement: [],
        tracks: [
          {
            id: "t1",
            name: "N".repeat(500),
            instrument: "toString",
            volume: -6,
            pan: 0,
            pattern: { subdivision: "16n", notes: [{ note: "C4" }] },
            extraJunk: "should-be-stripped",
          } as never,
          {
            id: "t2",
            name: 42,
            instrument: { bad: true },
            volume: -6,
            pan: 0,
            pattern: { subdivision: "16n", notes: [{ note: "E4" }] },
          } as never,
        ],
      });
      const state = engine.getState();
      const t1 = state.tracks.find((t) => t.id === "t1")!;
      const t2 = state.tracks.find((t) => t.id === "t2")!;
      assert.equal(t1.name.length, 128);
      assert.deepEqual(t1.fx, [], "trackState must not read inherited Object.prototype properties from INSTRUMENT_PRESETS");
      assert.equal(t2.name, "t2");
      assert.equal(t2.instrument, "synth");
      const exported = engine.exportSong("Sanitized");
      assert.equal(Object.hasOwn(exported.tracks[0], "extraJunk"), false, "importSong must strip arbitrary extra track properties");
    } finally {
      Tone.setContext(prevContext);
    }

    // Verify external import paths (DittoFiles.tsx and songs.ts importSongFile) gate code behind
    // confirmation, stage visuals in visualsDraft instead of auto-executing HydraCanvas, and disable
    // history-redo auto-resume for untrusted Strudel code.
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const dittoFilesSrc = readFileSync(resolve(process.cwd(), "src/components/DittoFiles.tsx"), "utf8");
    const songsSrc = readFileSync(resolve(process.cwd(), "src/lib/songs.ts"), "utf8");
    const appSrc = readFileSync(resolve(process.cwd(), "src/App.tsx"), "utf8");
    assert.match(dittoFilesSrc, /projectContainsUntrustedCode\(data\)/);
    assert.match(dittoFilesSrc, /importProject\(data, file\.title, \{ deferVisuals: true, noAutoResume: true \}\)/);
    assert.match(dittoFilesSrc, /state === "disabled"/);
    assert.match(songsSrc, /export function exportProject\(name: string\): ProjectFile \{\s*return \{ \.\.\.engine\.exportSong\(name, store\.visualsDraft\(\) \?\? store\.visuals\(\)\), strudel: strudel\.captureProject\(\) \};/);
    assert.match(songsSrc, /projectContainsUntrustedCode\(file\)/);
    assert.match(songsSrc, /importProject\(file, "Imported", \{ deferVisuals: true, noAutoResume: true, localChatProject, projectId: opened\.id/);
    assert.match(songsSrc, /store\.syncProjectVisuals\(DEFAULT_VISUALS,\s*file\.visuals\)/);
    assert.match(songsSrc, /if \(wasPlaying && !value\.noAutoResume\)/);
    assert.match(appSrc, /const pendingDraft = store\.visualsDraft\(\);/);
  });

  test("untrusted imported Strudel draft does not auto-execute on Undo after subsequent Studio/evaluateStrudel and persists across restarts", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const strudelSrc = readFileSync(resolve(process.cwd(), "src/engine/strudel.ts"), "utf8");
    const songsSrc = readFileSync(resolve(process.cwd(), "src/lib/songs.ts"), "utf8");
    assert.match(strudelSrc, /const UNTRUSTED_DRAFT_KEY = "omnisynth\.strudel\.untrusted";/);
    assert.match(strudelSrc, /const \[untrustedDraft, setUntrustedDraftSignal\] = createSignal\(storageGet\(UNTRUSTED_DRAFT_KEY\) === "1"\);/);
    assert.match(strudelSrc, /function setUntrustedDraft\(value: boolean\): void/);
    assert.match(strudelSrc, /function captureHistorySnapshot\(\): StrudelHistorySnapshot/);
    assert.match(strudelSrc, /const blockAutoResume = value\.noAutoResume === true;/);
    assert.match(strudelSrc, /if \(changedEngine \|\| \(replay && \(blockAutoResume \|\| evaluating\(\)\)\)\)/);
    assert.match(strudelSrc, /if \(replay && wasPlaying && !blockAutoResume\)/);
    assert.match(songsSrc, /const noAutoResume = opts\.noAutoResume === true && validCode && file\.strudel!\.code\.trim\(\)\.length > 0;/);
    assert.match(songsSrc, /noAutoResume: opts\.noAutoResume === true \|\| strudel\.isUntrustedDraft\(\)/);
  });

  test("importSong rejects prototype-key track.instrument values and play() guards INSTRUMENT_PRESETS with Object.hasOwn", async () => {
    const prevContext = Tone.getContext();
    Tone.setContext({
      transport: {
        bpm: { value: 120, rampTo() {}, cancelScheduledValues() {}, setValueAtTime() {} },
        timeSignature: [4, 4],
        stop() {},
        start() {},
        position: 0,
      },
      state: "running",
    } as unknown as Tone.BaseContext);
    const eng = new AudioEngine();
    (eng as unknown as { init: () => Promise<void> }).init = async () => {
      (eng as unknown as { started: boolean }).started = true;
    };
    (eng as unknown as { setMasterFx: () => void }).setMasterFx = () => {};
    (eng as unknown as { addTrack: (cfg: import("./engine").TrackConfig) => void }).addTrack = (cfg) => {
      (eng.tracks as unknown as Map<string, unknown>).set(cfg.id, {
        config: cfg,
        current: cfg.pattern,
        seed: cfg.pattern.notes,
        muted: false,
        solo: false,
        rules: [],
        fxSlots: [],
        effects: [],
        synth: { dispose() {} },
        loop: { start() {}, stop() {}, dispose() {} },
        panner: { pan: { value: 0 }, dispose() {} },
        channel: { volume: { value: 0 }, dispose() {} },
        meter: { dispose() {} },
      });
    };
    try {
      await eng.importSong({
        version: 3,
        timestamp: 0,
        bpm: 120,
        timeSignature: [4, 4],
        key: "C",
        scale: "minor",
        tracks: [
          { id: "t1", name: "T1", instrument: "toString", volume: -6, pattern: { subdivision: "16n", notes: [{ note: "C4" }] } },
          { id: "t2", name: "T2", instrument: "constructor", volume: -6, pattern: { subdivision: "16n", notes: [{ note: "C4" }] } },
          { id: "t3", name: "T3", instrument: "__proto__", volume: -6, pattern: { subdivision: "16n", notes: [{ note: "C4" }] } },
        ],
        sections: [],
        arrangement: [],
        customPatches: [],
      });
      for (const id of ["t1", "t2", "t3"]) {
        assert.equal(eng.tracks.get(id)?.config.instrument, "synth", `${id} must sanitize prototype-key instrument to synth`);
      }
      // Even if a track config is mutated in memory to "toString", play()'s recording preload must not throw.
      eng.tracks.get("t1")!.config.instrument = "toString";
      const engineSrc = (await import("node:fs")).readFileSync((await import("node:path")).resolve(process.cwd(), "src/engine/engine.ts"), "utf8");
      assert.match(engineSrc, /Object\.hasOwn\(INSTRUMENT_PRESETS,\s*t\.config\.instrument\)/);
    } finally {
      Tone.setContext(prevContext);
    }
  });

  test("createPatch preflight accounts for per-track patchFx overrides when patch effects are unchanged", () => {
    const eng = new AudioEngine();
    (eng as unknown as { started: boolean }).started = true;
    const pid = "test-patchfx-preflight-budget";
    try {
      eng.createPatch(pid, { type: "Synth", options: {}, effects: [] });
      const heavyPatchFx = Array.from({ length: 4 }, () => ({ type: "freeverb" }));
      const makeTrack = (id: string) => ({
        config: {
          id,
          name: id,
          instrument: pid,
          volume: 0,
          pan: 0,
          pattern: { subdivision: "16n" as const, notes: [{ hit: true }] },
          fx: [],
          patchFx: heavyPatchFx,
        },
        current: { subdivision: "16n", notes: [{ hit: true }] },
        seed: [{ hit: true }],
        muted: false,
        solo: false,
        rules: [],
        fxSlots: [],
        effects: [],
        fxBudget: fxResourceUsage(heavyPatchFx, "Synth"),
        loop: { start() {}, stop() {}, dispose() {} },
      });
      // Two tracks each carry 4 freeverbs via patchFx (32 + 32 = 64 worklets, at MAX_TOTAL_WORKLETS).
      (eng.tracks as unknown as Map<string, unknown>).set("s1", makeTrack("s1"));
      (eng.tracks as unknown as Map<string, unknown>).set("s2", makeTrack("s2"));
      let rebuildCalls = 0;
      (eng as unknown as { addTrack: (cfg: import("./engine").TrackConfig) => void }).addTrack = () => {
        rebuildCalls++;
      };
      // Changing type from Synth -> PluckSynth without redesigning effects preserves per-track patchFx,
      // which would total 66 worklets > 64. Preflight must reject before mutating preset or rebuilding any track.
      assert.throws(
        () => eng.createPatch(pid, { type: "PluckSynth", options: {}, effects: [] }),
        /AudioWorklet limit reached/,
      );
      assert.equal(rebuildCalls, 0, "over-budget createPatch must reject in preflight without rebuilding tracks");
      assert.equal(INSTRUMENT_PRESETS[pid].type, "Synth", "over-budget createPatch must not mutate INSTRUMENT_PRESETS");
    } finally {
      delete INSTRUMENT_PRESETS[pid];
    }
  });

  test("notesPlayed caps chord width and total notes, survives bad durations, and clear() resets delaysStay", () => {
    const prevContext = Tone.getContext();
    const fakeCtx = {
      isOffline: true,
      sampleRate: 48_000,
      transport: { bpm: { value: 120 }, timeSignature: 4 },
    };
    Tone.setContext(fakeCtx as unknown as Tone.BaseContext);
    try {
      const eng = new AudioEngine();
      const hugeChord = Array.from({ length: 100 }, (_, i) => `C${(i % 6) + 2}`);
      const fakeTrack = {
        config: {
          id: "pad",
          name: "Pad",
          instrument: "studio-pad-warm",
          volume: -6,
          pattern: {
            subdivision: "16n" as const,
            notes: [
              { note: "C4", duration: "NOT_A_VALID_TONE_DURATION" as never, velocity: 0.8 },
              { note: hugeChord, duration: "8n", velocity: 0.9 },
            ],
          },
        },
        current: {
          subdivision: "16n" as const,
          notes: [
            { note: "C4", duration: "NOT_A_VALID_TONE_DURATION" as never, velocity: 0.8 },
            { note: hugeChord, duration: "8n", velocity: 0.9 },
          ],
        },
        isDrum: false,
      };
      const played = [...(eng as unknown as { notesPlayed: (t: unknown) => Iterable<{ note: unknown; velocity: number; seconds: number }> }).notesPlayed(fakeTrack)];
      assert.equal(played.length, 17, "bad duration falls back and 100-note chord is capped at 16 notes");
      assert.ok(played.every((n) => Number.isFinite(n.seconds) && n.seconds > 0));

      // delaysStay must reset on clear() and longestDelay must return 2 outside offline contexts.
      (eng as unknown as { delaysStay: boolean }).delaysStay = true;
      fakeCtx.isOffline = false;
      assert.equal((eng as unknown as { longestDelay: (fx: { type: string; delayTime: string }) => number }).longestDelay({ type: "delay", delayTime: "16n" }), 2);
      eng.clear();
      assert.equal((eng as unknown as { delaysStay: boolean }).delaysStay, false);
    } finally {
      Tone.setContext(prevContext);
    }
  });
});
