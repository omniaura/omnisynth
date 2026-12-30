// Unit tests for shared Strudel / Superdough / Soundfonts scope lockdown.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import {
  ALLOWED_STRUDEL_MODULATOR_CONTROLS,
  BLOCKED_STRUDEL_GLOBALS,
  BLOCKED_STRUDEL_HAP_KEYS,
  BLOCKED_STRUDEL_PATTERN_METHODS,
  BLOCKED_STRUDEL_WORKLET_PROCESSORS,
  MAX_STRUDEL_ADJUST_LENGTH_SECONDS,
  MAX_STRUDEL_ALIASES_PER_BANK,
  MAX_STRUDEL_BUS,
  MAX_STRUDEL_CHANNELS,
  MAX_STRUDEL_CUT,
  MAX_STRUDEL_DUCK_TARGETS,
  MAX_STRUDEL_FFT,
  MAX_STRUDEL_FX_CHAIN,
  MAX_STRUDEL_HAP_DURATION_CYCLES,
  MAX_STRUDEL_MODULATORS_PER_FX,
  MAX_STRUDEL_ORBIT,
  MAX_STRUDEL_RELEASE_SECONDS,
  MAX_STRUDEL_SAMPLE_KEYS,
  MAX_STRUDEL_SAMPLE_VARIANTS,
  MAX_STRUDEL_SOUNDMAP_ENTRIES,
  MAX_STRUDEL_SYNTH_PARTIALS,
  MAX_STRUDEL_UNISON,
  MAX_STRUDEL_VOICE_DURATION_SECONDS,
  MAX_STRUDEL_ZZFX_SECONDS,
  MIN_STRUDEL_CPS,
  captureStrudelSoundMapBaseline,
  createGlobalBaselineScrubber,
  guardSuperdoughAdjustLength,
  hardenSuperdoughSoundMap,
  lockSandboxBuiltins,
  lockdownStrudelPatternPrototype,
  lockdownStrudelScope,
  materializeGuardedStrudelHaps,
  resetStrudelSoundMapToBaseline,
  sanitizeStrudelHapValue,
  wrapStrudelAliasBank,
  wrapStrudelSamples,
} from "../../shared/strudel-sandbox.ts";
import { lockWebAudioPrototypes } from "../../shared/audio-budget.ts";

test("BLOCKED_STRUDEL_GLOBALS covers strudelScope, worklet spellings, rawdsp, AudioContext leaks, soundfont redirects, and registries", () => {
  const blocked = new Set(BLOCKED_STRUDEL_GLOBALS);
  for (const name of [
    "strudelScope",
    "registerWorklet",
    "loadWorklets",
    "rawdsp",
    "rawdspOutput",
    "superdoughTrigger",
    "gainNode",
    "createFilter",
    "getClockBridge",
    "ClockBridge",
    "setSoundfontUrl",
    "loadSoundfont",
    "startPresetNote",
    "getFontBufferSource",
    "registerSoundfonts",
    "soundMap",
    "registerSamplesPrefix",
    "registerSampleSource",
    "registerSound",
    "registerChainEffect",
    "loadBuffer",
    "processSampleMap",
    "tables",
    "scheduleAtTime",
    "ensureMinimalOutput",
    "onTriggerSample",
    "onTriggerSynth",
    "setTime",
    "setStringParser",
    "getPattern",
    "getTriggerFunc",
    "drawLine",
    "compileKabel",
    "worklet",
    "bbexpr",
    "byteBeatExpression",
    "byteBeatStartTime",
    "bbst",
    "setDefault",
    "setDefaultValue",
    "setDefaultValues",
    "resetDefaults",
    "resetDefaultValues",
    "setVersionDefaults",
    "noises",
    "distortionAlgorithms",
    "multiChannelOrbits",
    "voicingRegistry",
    "voicingAlias",
    "addVoicings",
    "registerVoicings",
    "source",
    "src",
    "speak",
    "filterNode",
  ]) {
    assert.equal(blocked.has(name), true, `BLOCKED_STRUDEL_GLOBALS must include ${name}`);
  }
  assert.deepEqual([...BLOCKED_STRUDEL_WORKLET_PROCESSORS], ["byte-beat-processor", "generic-processor"]);
  assert.equal(BLOCKED_STRUDEL_HAP_KEYS.includes("source"), true);
  // Legitimate user-facing musical/sample APIs must remain unblocked.
  for (const allowed of ["samples", "aliasBank", "setMaxPolyphony", "hush", "setcps", "setcpm", "stack", "arrange"]) {
    assert.equal(blocked.has(allowed), false, `BLOCKED_STRUDEL_GLOBALS must not block ${allowed}`);
  }
});

test("lockdownStrudelPatternPrototype locks playback, DSP, soundfont, and then surfaces idempotently", () => {
  const proto: Record<string, unknown> = {
    play: () => "started",
    supradough: () => "raw",
    dough: () => "raw",
    rawdsp: () => "raw",
    soundfont: () => "sf",
    then: () => "hijack",
    gain: (v: number) => v,
  };
  lockdownStrudelPatternPrototype(proto);
  // Idempotent second call must not throw on already-locked properties.
  lockdownStrudelPatternPrototype(proto);

  const instance = Object.create(proto) as Record<string, (...args: unknown[]) => unknown>;
  for (const method of BLOCKED_STRUDEL_PATTERN_METHODS) {
    const desc = Object.getOwnPropertyDescriptor(proto, method);
    assert.ok(desc, `missing descriptor for Pattern.prototype.${method}`);
    assert.equal(desc.configurable, false);
    assert.equal(desc.writable, false);
    assert.equal(instance[method](), instance, `Pattern.prototype.${method} must be a safe chainable no-op`);
  }
  const thenDesc = Object.getOwnPropertyDescriptor(proto, "then");
  assert.ok(thenDesc);
  assert.equal(thenDesc.configurable, false);
  assert.equal(thenDesc.writable, false);
  assert.equal(thenDesc.value, undefined);
  assert.equal((proto.gain as (n: number) => number)(0.5), 0.5);
});

test("lockdownStrudelScope strips strudelScope mirror, locks blocked/extra globals, preserves overrides, and is idempotent", () => {
  const mirror: Record<string, unknown> = {
    getAudioContext: () => "live-ctx",
    superdough: () => "raw-audio",
    Cyclist: class {},
    registerWorklet: () => {},
    loadWorklets: () => {},
    gainNode: () => ({ context: "live-ctx" }),
    setSoundfontUrl: () => {},
    customBlocked: () => "extra",
    setMaxPolyphony: () => "raw-unclamped",
    note: () => "kept-musical-helper",
  };
  const clampedSetMaxPolyphony = (n: number) => Math.min(256, n);
  const target: Record<string, unknown> = {
    strudelScope: mirror,
    getAudioContext: mirror.getAudioContext,
    superdough: mirror.superdough,
    registerWorklet: mirror.registerWorklet,
    loadWorklets: mirror.loadWorklets,
    gainNode: mirror.gainNode,
    setSoundfontUrl: mirror.setSoundfontUrl,
    customBlocked: mirror.customBlocked,
    setMaxPolyphony: clampedSetMaxPolyphony,
    note: mirror.note,
  };
  const patternProto: Record<string, unknown> = {
    play: () => "bad",
    supradough: () => "bad",
    dough: () => "bad",
    rawdsp: () => "bad",
    soundfont: () => "bad",
    then: () => "hijack",
  };

  lockdownStrudelScope({
    target,
    patternProto,
    extraBlockedGlobals: ["customBlocked"],
    sanitizedScopeOverrides: { setMaxPolyphony: clampedSetMaxPolyphony },
  });
  // Second call must be idempotent without throwing on locked non-configurable properties.
  lockdownStrudelScope({
    target,
    patternProto,
    extraBlockedGlobals: ["customBlocked"],
    sanitizedScopeOverrides: { setMaxPolyphony: clampedSetMaxPolyphony },
  });

  for (const name of [...BLOCKED_STRUDEL_GLOBALS, "customBlocked"]) {
    const desc = Object.getOwnPropertyDescriptor(target, name);
    assert.ok(desc, `missing locked descriptor for ${name}`);
    assert.equal(desc.configurable, false, `${name} must be non-configurable on target`);
    if (name === "compileKabel" || name === "filterNode") {
      assert.equal(typeof desc.get, "function", `${name} must use silent getter`);
      assert.equal(typeof desc.set, "function", `${name} must use silent no-op setter`);
      target[name] = () => "evil";
      assert.equal(target[name], undefined, `${name} must remain undefined after assignment`);
      mirror[name] = () => "evil";
      assert.equal(mirror[name], undefined, `${name} must remain undefined on strudelScope mirror`);
    } else {
      assert.equal(desc.value, undefined, `${name} must be undefined on target`);
      assert.equal(desc.writable, false, `${name} must be non-writable on target`);
      assert.equal(Object.hasOwn(mirror, name), false, `${name} must be deleted from strudelScope mirror`);
    }
  }

  assert.equal(target.note, mirror.note, "legitimate musical helpers must remain preserved");
  assert.equal(target.setMaxPolyphony, clampedSetMaxPolyphony);
  assert.equal(mirror.setMaxPolyphony, clampedSetMaxPolyphony, "sanitizedScopeOverrides must replace raw mirror entries");

  const patInstance = Object.create(patternProto) as Record<string, (...args: unknown[]) => unknown>;
  for (const method of BLOCKED_STRUDEL_PATTERN_METHODS) {
    const desc = Object.getOwnPropertyDescriptor(patternProto, method);
    assert.ok(desc && desc.configurable === false && desc.writable === false, `Pattern.prototype.${method} must be locked`);
    assert.equal(patInstance[method](), patInstance);
  }
  const thenDesc = Object.getOwnPropertyDescriptor(patternProto, "then");
  assert.ok(thenDesc && thenDesc.configurable === false && thenDesc.writable === false && thenDesc.value === undefined);
});

test("sanitizeStrudelHapValue strips dynamic worklet/ByteBeat keys, shadows prototype pollution, and clamps partials & ZZFX durations", () => {
  // Strips own dynamic worklet and ByteBeat control keys.
  const stripped = sanitizeStrudelHapValue({
    s: "sine",
    note: "c3",
    workletSrc: "o[0] = 1;",
    workletInputs: ["x"],
    byteBeatExpression: "t*(t>>8)",
    bbexpr: "t",
    byteBeatStartTime: 10,
    bbst: 5,
  });
  for (const key of BLOCKED_STRUDEL_HAP_KEYS) {
    assert.equal(stripped[key], undefined, `${key} must be stripped`);
    assert.equal(Object.hasOwn(stripped, key), false);
  }
  assert.equal(stripped.s, "sine");
  assert.equal(stripped.note, "c3");

  // Shadows poisoned Object.prototype.workletSrc / byteBeatExpression.
  (Object.prototype as Record<string, unknown>).workletSrc = "poisoned";
  (Object.prototype as Record<string, unknown>).byteBeatExpression = "poisoned";
  try {
    const shadowed = sanitizeStrudelHapValue({ s: "sine" });
    assert.equal(shadowed.workletSrc, undefined);
    assert.equal(shadowed.byteBeatExpression, undefined);
  } finally {
    delete (Object.prototype as Record<string, unknown>).workletSrc;
    delete (Object.prototype as Record<string, unknown>).byteBeatExpression;
  }

  // Clamps numeric partials, array-like partials ({ length: 1e9 }), and synth waveform .n() (including banked synths).
  assert.equal(sanitizeStrudelHapValue({ s: "sawtooth", partials: 50_000_000 }).partials, MAX_STRUDEL_SYNTH_PARTIALS);
  assert.equal(sanitizeStrudelHapValue({ s: "sawtooth", n: 50_000_000 }).n, MAX_STRUDEL_SYNTH_PARTIALS);
  assert.equal(sanitizeStrudelHapValue({ s: "sawtooth", bank: 1, n: 50_000_000 }).n, MAX_STRUDEL_SYNTH_PARTIALS, "banked synth waveform must still clamp n");
  assert.equal(sanitizeStrudelHapValue({ note: "c3", n: 50_000_000 }).n, MAX_STRUDEL_SYNTH_PARTIALS, "implicit triangle synth must clamp n");
  assert.equal(sanitizeStrudelHapValue({ s: "bd", n: 12_000 }).n, 12_000, "non-synth sample index n must remain untouched");
  assert.equal(sanitizeStrudelHapValue({ s: "bd", bank: "RolandTR808", n: 12_000 }).n, 12_000, "banked sample index n must remain untouched");
  const fakePartials = sanitizeStrudelHapValue({ s: "user", partials: { length: 1e9, 0: 1, 1: 0.5 } }).partials as number[];
  assert.ok(Array.isArray(fakePartials));
  assert.equal(fakePartials.length, MAX_STRUDEL_SYNTH_PARTIALS);
  assert.equal(fakePartials[0], 1);
  assert.equal(fakePartials[1], 0.5);

  // Clamps ZZFX control timings and scales combined sum <= MAX_STRUDEL_ZZFX_SECONDS.
  const zzCtrl = sanitizeStrudelHapValue({ s: "z_sine", attack: 50, decay: 50, release: 50, zdelay: 50, duration: 100 });
  const totalCtrl =
    Math.max(Number(zzCtrl.duration), Number(zzCtrl.attack) + Number(zzCtrl.decay)) +
    Number(zzCtrl.release) +
    Number(zzCtrl.zdelay);
  assert.ok(totalCtrl <= MAX_STRUDEL_ZZFX_SECONDS + 1e-6, `total ZZFX duration must be <= ${MAX_STRUDEL_ZZFX_SECONDS}s (got ${totalCtrl})`);

  // Clamps raw zzfx parameter array durations and length.
  const zzArr = sanitizeStrudelHapValue({
    s: "zzfx",
    zzfx: [0.25, 0, 440, 1000, 1000, 1000, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1000, 1, 1000, 0, 999, 999],
  }).zzfx as Array<number | undefined>;
  assert.equal(zzArr.length, 20);
  const totalArr = (zzArr[3] ?? 0) + (zzArr[4] ?? 0) + (zzArr[5] ?? 0) + (zzArr[16] ?? 0) + (zzArr[18] ?? 0);
  assert.ok(totalArr <= MAX_STRUDEL_ZZFX_SECONDS + 1e-6, `raw zzfx array duration sum must be <= ${MAX_STRUDEL_ZZFX_SECONDS}s (got ${totalArr})`);
});

test("hardenSuperdoughSoundMap removes bytebeat and wraps ZZFX/synth triggers idempotently", () => {
  const captured: { zzfx?: Record<string, unknown>; saw?: Record<string, unknown> } = {};
  let store: Record<string, unknown> = {
    bytebeat: { onTrigger: () => "boom", data: { type: "synth" } },
    z_sine: {
      onTrigger: (_t: unknown, val: Record<string, unknown>) => {
        captured.zzfx = val;
      },
      data: { type: "synth" },
    },
    sawtooth: {
      onTrigger: (_t: unknown, val: Record<string, unknown>) => {
        captured.saw = val;
      },
      data: { type: "synth" },
    },
    bd: { onTrigger: () => "sample", data: { type: "sample" } },
  };
  const fakeSoundMap = {
    get: () => store,
    set: (next: Record<string, unknown>) => {
      store = next;
    },
  };

  hardenSuperdoughSoundMap(fakeSoundMap);
  const firstWrappedZzfx = (store.z_sine as { onTrigger: unknown }).onTrigger;
  // Idempotent second call must not double-wrap.
  hardenSuperdoughSoundMap(fakeSoundMap);

  assert.equal(Object.hasOwn(store, "bytebeat"), false, "bytebeat must be removed from soundMap");
  assert.equal((store.z_sine as { onTrigger: unknown }).onTrigger, firstWrappedZzfx, "hardenSuperdoughSoundMap must be idempotent");
  assert.ok(Object.hasOwn(store, "bd"), "sample entries must remain intact");

  (store.z_sine as { onTrigger: (t: number, v: Record<string, unknown>) => void }).onTrigger(0, { duration: 20_000, release: 500 });
  assert.ok(captured.zzfx);
  assert.ok(Number(captured.zzfx.duration) + Number(captured.zzfx.release) <= MAX_STRUDEL_ZZFX_SECONDS + 1e-6);

  (store.sawtooth as { onTrigger: (t: number, v: Record<string, unknown>) => void }).onTrigger(0, { n: 50_000_000, workletSrc: "evil" });
  assert.ok(captured.saw);
  assert.equal(captured.saw.n, MAX_STRUDEL_SYNTH_PARTIALS);
  assert.equal(captured.saw.workletSrc, undefined);
});

test("sanitizeStrudelHapValue blocks source context leak, recursively sanitizes FX/modulators, and bounds duckorbit/channels/orbit/bus/unison/analyze/fft", () => {
  // Strips own `source` callback and shadows Object.prototype.source.
  const strippedSource = sanitizeStrudelHapValue({ s: "sine", source: () => ({ connect() {} }) });
  assert.equal(strippedSource.source, undefined);
  assert.equal(Object.hasOwn(strippedSource, "source"), false);

  (Object.prototype as Record<string, unknown>).source = () => "poisoned";
  (Object.prototype as Record<string, unknown>).FX = [{ workletSrc: "evil" }];
  (Object.prototype as Record<string, unknown>).duckorbit = [1, 2, 3];
  (Object.prototype as Record<string, unknown>).unison = 999999;
  (Object.prototype as Record<string, unknown>).roomsize = 999999;
  (Object.prototype as Record<string, unknown>).roomfade = 999999;
  try {
    const shadowed = sanitizeStrudelHapValue({ s: "sine", FX: [{ cutoff: 500 }] });
    assert.equal(shadowed.source, undefined);
    assert.equal(shadowed.duckorbit, undefined);
    assert.equal(shadowed.unison, undefined);
    assert.equal(shadowed.roomsize, undefined);
    assert.equal(shadowed.roomfade, undefined);
    const fx0 = (shadowed.FX as Record<string, unknown>[])[0];
    assert.equal(fx0.roomsize, undefined);
    assert.equal(fx0.roomfade, undefined);
    const shadowedNoFx = sanitizeStrudelHapValue({ s: "sine" });
    assert.equal(shadowedNoFx.FX, undefined);
  } finally {
    delete (Object.prototype as Record<string, unknown>).source;
    delete (Object.prototype as Record<string, unknown>).FX;
    delete (Object.prototype as Record<string, unknown>).duckorbit;
    delete (Object.prototype as Record<string, unknown>).unison;
    delete (Object.prototype as Record<string, unknown>).roomsize;
    delete (Object.prototype as Record<string, unknown>).roomfade;
  }

  // Recursively sanitizes and caps FX chain, strips nested workletSrc/source, and rejects custom iterable FX.
  const hugeFx = Array.from({ length: 100 }, (_, i) => ({
    cutoff: 500 + i,
    workletSrc: "o[0]=1;",
    source: () => {},
    roomsize: 9999,
    roomfade: 9999,
    lfo: {
      __ids: Array.from({ length: 50 }, (_, j) => `id${j}`),
      ...Object.fromEntries(Array.from({ length: 50 }, (_, j) => [`id${j}`, { control: "cutoff", rate: 2 }])),
    },
  }));
  const cleanFxHap = sanitizeStrudelHapValue({ s: "sine", FX: hugeFx });
  const fxList = cleanFxHap.FX as Record<string, unknown>[];
  assert.equal(fxList.length, MAX_STRUDEL_FX_CHAIN);
  assert.equal(fxList[0].workletSrc, undefined);
  assert.equal(fxList[0].source, undefined);
  assert.equal(fxList[0].roomsize, 4);
  assert.equal(fxList[0].roomfade, 10);
  assert.equal(((fxList[0].lfo as { __ids: unknown[] }).__ids).length, MAX_STRUDEL_MODULATORS_PER_FX);

  const iterableFxHap = sanitizeStrudelHapValue({
    s: "sine",
    FX: {
      *[Symbol.iterator]() {
        throw new Error("iterable FX must never execute");
      },
    },
  });
  assert.deepEqual(iterableFxHap.FX, []);

  // Caps duckorbit, channels, orbit, bus, unison, analyze, fft.
  const bounded = sanitizeStrudelHapValue({
    s: "wt_pad",
    duckorbit: Array.from({ length: 500 }, (_, i) => i % 4),
    duckattack: Array.from({ length: 500 }, () => 999),
    duckdepth: Array.from({ length: 500 }, () => 5),
    channels: Array.from({ length: 500 }, () => 2),
    orbit: 99999,
    bus: 99999,
    unison: 10_000_000,
    analyze: "custom-leak",
    fft: 99,
  });
  assert.equal((bounded.duckorbit as number[]).length, MAX_STRUDEL_DUCK_TARGETS);
  assert.equal((bounded.duckattack as number[]).length, MAX_STRUDEL_DUCK_TARGETS);
  assert.equal((bounded.duckattack as number[])[0], 10);
  assert.equal((bounded.duckdepth as number[])[0], 1);
  assert.equal((bounded.channels as number[]).length, MAX_STRUDEL_CHANNELS);
  assert.equal(bounded.orbit, 1);
  assert.equal(bounded.bus, undefined);
  assert.equal(bounded.unison, MAX_STRUDEL_UNISON);
  assert.equal(bounded.analyze, undefined);
  assert.equal(bounded.fft, MAX_STRUDEL_FFT);

  // Preserves valid values including colon-separated duckorbit and meter analyze: 1 when opted in.
  const valid = sanitizeStrudelHapValue(
    { s: "sine", duckorbit: "2:3", orbit: MAX_STRUDEL_ORBIT, bus: MAX_STRUDEL_BUS, analyze: 1, unison: 8 },
    undefined,
    { allowMeterAnalyze: true },
  );
  assert.deepEqual(valid.duckorbit, [2, 3]);
  assert.equal(valid.orbit, MAX_STRUDEL_ORBIT);
  assert.equal(valid.bus, MAX_STRUDEL_BUS);
  assert.equal(valid.analyze, 1);
  assert.equal(valid.unison, 8);
  assert.equal(sanitizeStrudelHapValue({ s: "sine", analyze: 1 }).analyze, undefined, "analyze: 1 stripped when allowMeterAnalyze is false");
  assert.equal(
    sanitizeStrudelHapValue({ s: "sine", analyze: 2 }, undefined, { allowMeterAnalyze: true }).analyze,
    undefined,
    "non-meter analyze IDs must be stripped even when allowMeterAnalyze is true",
  );
});

test("hardenSuperdoughSoundMap wraps wavetable triggers and wrapStrudelSamples/wrapStrudelAliasBank bound soundMap growth", async () => {
  let capturedWt: Record<string, unknown> | undefined;
  let store: Record<string, unknown> = {
    wt_lead: {
      onTrigger: (_t: unknown, val: Record<string, unknown>) => {
        capturedWt = val;
      },
      data: { type: "wavetable" },
    },
    ...Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`gm_inst${i}`, { onTrigger: () => {}, data: { type: "soundfont" } }])),
  };
  const soundMap = {
    get: () => store,
    set: (next: Record<string, unknown>) => {
      store = next;
    },
  };

  hardenSuperdoughSoundMap(soundMap);
  (store.wt_lead as { onTrigger: (t: number, v: Record<string, unknown>) => void }).onTrigger(0, { unison: 1_000_000 });
  assert.equal(capturedWt?.unison, MAX_STRUDEL_UNISON);

  // wrapStrudelSamples rejects oversized maps/variants and re-hardens new wavetables.
  const wrappedSamples = wrapStrudelSamples(
    async (map: unknown) => {
      const rec = map as Record<string, unknown>;
      for (const k of Object.keys(rec)) {
        if (k === "_base") continue;
        store[k] = {
          onTrigger: (_t: unknown, v: Record<string, unknown>) => {
            capturedWt = v;
          },
          data: { type: k.startsWith("wt_") ? "wavetable" : "sample" },
        };
      }
    },
    { getSoundMap: () => soundMap },
  );
  const tooManyKeys = Object.fromEntries(Array.from({ length: MAX_STRUDEL_SAMPLE_KEYS + 1 }, (_, i) => [`k${i}`, "a.wav"]));
  assert.throws(() => wrappedSamples(tooManyKeys), /exceeds maximum/i);
  assert.throws(
    () => wrappedSamples({ bd: Array.from({ length: MAX_STRUDEL_SAMPLE_VARIANTS + 1 }, () => "a.wav") }),
    /exceeds maximum/i,
  );
  await wrappedSamples({ wt_new: ["w.wav"], bytebeat: "evil.wav" });
  assert.equal(Object.hasOwn(store, "bytebeat"), false);
  (store.wt_new as { onTrigger: (t: number, v: Record<string, unknown>) => void }).onTrigger(0, { unison: 500_000 });
  assert.equal(capturedWt?.unison, MAX_STRUDEL_UNISON);

  // wrapStrudelAliasBank rejects oversized alias arrays and projected soundMap explosions.
  let forwardedAliases: unknown;
  const wrappedAlias = wrapStrudelAliasBank(
    async (arg: unknown) => {
      forwardedAliases = arg;
    },
    { getSoundMap: () => soundMap },
  );
  assert.throws(
    () => wrappedAlias("gm", Array.from({ length: MAX_STRUDEL_ALIASES_PER_BANK + 1 }, (_, i) => `a${i}`)),
    /exceeds maximum/i,
  );
  // Pre-fill soundMap near MAX_STRUDEL_SOUNDMAP_ENTRIES so even 16 aliases on 120 gm_* sounds exceeds cap.
  for (let i = 0; i < MAX_STRUDEL_SOUNDMAP_ENTRIES - 500; i++) {
    store[`fill_${i}`] = { onTrigger: () => {}, data: { type: "sample" } };
  }
  assert.throws(
    () => wrappedAlias("gm", ["a1", "a2", "a3", "a4", "a5"]),
    /would exceed maximum/i,
  );
  await wrappedAlias("gm", "g");
  assert.deepEqual(forwardedAliases, { gm: "g" });

  // Live-frame allowMeterAnalyze opt-in preserves analyze: 1 through wrapped sound triggers, while default strips it.
  let liveCaptured: Record<string, unknown> | undefined;
  let defaultCaptured: Record<string, unknown> | undefined;
  let liveStore: Record<string, unknown> = {
    sawtooth: { onTrigger: (_t: unknown, v: Record<string, unknown>) => { liveCaptured = v; }, data: { type: "synth" } },
  };
  let defaultStore: Record<string, unknown> = {
    sawtooth: { onTrigger: (_t: unknown, v: Record<string, unknown>) => { defaultCaptured = v; }, data: { type: "synth" } },
  };
  hardenSuperdoughSoundMap({ get: () => liveStore, set: (n) => { liveStore = n; } }, { allowMeterAnalyze: true });
  hardenSuperdoughSoundMap({ get: () => defaultStore, set: (n) => { defaultStore = n; } });
  (liveStore.sawtooth as { onTrigger: (t: number, v: Record<string, unknown>) => void }).onTrigger(0, { analyze: 1 });
  (defaultStore.sawtooth as { onTrigger: (t: number, v: Record<string, unknown>) => void }).onTrigger(0, { analyze: 1 });
  assert.equal(liveCaptured?.analyze, 1);
  assert.equal(defaultCaptured?.analyze, undefined);

  // Forwarding options with omitted baseUrl preserves undefined as second positional arg.
  let capturedSampleArgs: unknown[] | undefined;
  const wrappedOptsSamples = wrapStrudelSamples(async (...args: unknown[]) => { capturedSampleArgs = args; });
  await wrappedOptsSamples({ bd: "bd.wav" }, undefined, { prebake: false });
  assert.deepEqual(capturedSampleArgs, [{ bd: "bd.wav" }, undefined, { prebake: false }]);

  // URL-loaded sample banks and alias banks that expand soundMap beyond MAX_STRUDEL_SOUNDMAP_ENTRIES are rolled back and rejected.
  let urlStore: Record<string, unknown> = {
    sine: { onTrigger: () => {}, data: { type: "synth" } },
  };
  const urlSoundMap = { get: () => urlStore, set: (n: Record<string, unknown>) => { urlStore = n; } };
  const oversizedUrlSamples = wrapStrudelSamples(
    async () => {
      for (let i = 0; i < MAX_STRUDEL_SOUNDMAP_ENTRIES + 25; i++) {
        urlStore[`remote_${i}`] = { onTrigger: () => {}, data: { type: "sample" } };
      }
    },
    { getSoundMap: () => urlSoundMap },
  );
  await assert.rejects(() => oversizedUrlSamples("https://example.test/bank.json"), /exceeds maximum/i);
  assert.equal(Object.keys(urlStore).length, 1, "oversized URL samples() must trim excess entries");
  assert.equal(Object.hasOwn(urlStore, "sine"), true);

  const oversizedUrlAlias = wrapStrudelAliasBank(
    async () => {
      for (let i = 0; i < MAX_STRUDEL_SOUNDMAP_ENTRIES + 25; i++) {
        urlStore[`alias_${i}`] = { onTrigger: () => {}, data: { type: "sample" } };
      }
    },
    { getSoundMap: () => urlSoundMap },
  );
  await assert.rejects(() => oversizedUrlAlias("https://example.test/alias.json"), /exceeds maximum/i);
  assert.equal(Object.keys(urlStore).length, 1, "oversized URL aliasBank() must trim excess entries");
});

test("hardenSuperdoughSoundMap enforces null-prototype storage across set/setKey and blocks prototype-inherited sound/ir lookups", () => {
  let capturedBus: Record<string, unknown> | undefined;
  let capturedWt: Record<string, unknown> | undefined;
  let store: Record<string, unknown> = {
    sine: { onTrigger: () => {}, data: { type: "synth" } },
    bus: {
      onTrigger: (_t: unknown, v: Record<string, unknown>) => {
        capturedBus = v;
      },
      data: { type: "input" },
    },
  };
  const sm = {
    get: () => store,
    set(next: Record<string, unknown>) {
      store = next;
    },
    setKey(k: string, v: unknown) {
      store = { ...store, [k]: v };
    },
  };

  hardenSuperdoughSoundMap(sm);
  assert.equal(Object.getPrototypeOf(store), null, "hardened soundMap must have null prototype");

  // Subsequent set() and setKey() mutations (such as samples() / registerSound()) must preserve null prototype,
  // strip bytebeat, and wrap newly registered wt_* wavetables.
  sm.set({ ...store, bytebeat: { onTrigger: () => "evil", data: { type: "synth" } } });
  assert.equal(Object.getPrototypeOf(store), null, "set() must preserve null prototype");
  assert.equal(Object.hasOwn(store, "bytebeat"), false, "set() must strip bytebeat");

  sm.setKey("wt_custom", {
    onTrigger: (_t: unknown, v: Record<string, unknown>) => {
      capturedWt = v;
    },
    data: { type: "wavetable" },
  });
  sm.setKey("bytebeat", { onTrigger: () => "evil", data: { type: "synth" } });
  assert.equal(Object.getPrototypeOf(store), null, "setKey() must preserve null prototype");
  assert.equal(Object.hasOwn(store, "bytebeat"), false, "setKey() must reject bytebeat");

  (Object.prototype as Record<string, unknown>).pwnsound = { onTrigger: () => "leaked" };
  try {
    assert.equal(store.pwnsound, undefined, "null-prototype soundMap must not inherit Object.prototype.pwnsound");
    // Defense-in-depth inside sanitizeStrudelHapValue even against a plain-object soundMap.
    const plainSm = { get: () => ({ sine: {} }), set() {} };
    const clean = sanitizeStrudelHapValue(
      { s: "pwnSound", ir: "pwnsound", FX: [{ ir: "pwnsound", cutoff: 400 }] },
      undefined,
      { getSoundMap: () => plainSm },
    );
    assert.equal(clean.s, undefined);
    assert.equal(clean.ir, undefined);
    assert.equal((clean.FX as Record<string, unknown>[])[0].ir, undefined);
  } finally {
    delete (Object.prototype as Record<string, unknown>).pwnsound;
  }

  // Trigger wrapping for `bus` and newly added `wt_custom`.
  (store.bus as { onTrigger: (t: number, v: Record<string, unknown>) => void }).onTrigger(0, { n: 99999 });
  assert.equal(capturedBus?.n, 0);
  (store.wt_custom as { onTrigger: (t: number, v: Record<string, unknown>) => void }).onTrigger(0, { unison: 99999 });
  assert.equal(capturedWt?.unison, MAX_STRUDEL_UNISON);
});

test("sanitizeStrudelHapValue bounds s('bus').n(), bmod.bus/fxi/control, cut, release, and FXrelease (own and prototype)", () => {
  const busOut = sanitizeStrudelHapValue({ s: "bus", n: 99999 });
  assert.equal(busOut.n, 0, "out-of-range s('bus').n() must clamp to 0");
  assert.equal(sanitizeStrudelHapValue({ s: "bus", n: MAX_STRUDEL_BUS }).n, MAX_STRUDEL_BUS);

  const modOut = sanitizeStrudelHapValue({
    s: "sine",
    cut: 99999,
    release: 1e9,
    FXrelease: 1e9,
    bmod: {
      __ids: ["b1", "b2"],
      b1: { control: "cutoff", bus: 99999, fxi: "__proto__" },
      b2: { control: "__proto__", bus: 1 },
    },
    FX: [
      {
        release: 1e9,
        FXrelease: 1e9,
        bmod: {
          __ids: ["b3"],
          b3: { control: "gain", bus: 5, fxi: 99 },
        },
      },
    ],
  });
  assert.equal(modOut.cut, undefined, "out-of-range cut must be stripped");
  assert.equal(modOut.release, MAX_STRUDEL_RELEASE_SECONDS);
  assert.equal(modOut.FXrelease, MAX_STRUDEL_RELEASE_SECONDS);
  const bmod = modOut.bmod as { __ids: string[]; b1: Record<string, unknown>; b2?: unknown };
  assert.deepEqual(bmod.__ids, ["b1"], "unsafe control identifier must drop modulator entry");
  assert.equal(bmod.b1.bus, 0, "out-of-range bmod.bus must clamp to 0");
  assert.equal(bmod.b1.fxi, undefined, "unsafe fxi must be stripped");
  const fx0 = (modOut.FX as Record<string, unknown>[])[0];
  assert.equal(fx0.release, MAX_STRUDEL_RELEASE_SECONDS);
  assert.equal(fx0.FXrelease, MAX_STRUDEL_RELEASE_SECONDS);
  assert.equal(((fx0.bmod as { b3: Record<string, unknown> }).b3).bus, 5);
  assert.equal(((fx0.bmod as { b3: Record<string, unknown> }).b3).fxi, undefined);

  assert.equal(sanitizeStrudelHapValue({ s: "bd", cut: MAX_STRUDEL_CUT }).cut, MAX_STRUDEL_CUT);

  // Prototype pollution of cut / release / FXrelease / s must be shadowed.
  (Object.prototype as Record<string, unknown>).cut = 99999;
  (Object.prototype as Record<string, unknown>).release = 1e9;
  (Object.prototype as Record<string, unknown>).FXrelease = 1e9;
  try {
    const clean = sanitizeStrudelHapValue({ s: "sine", FX: [{ cutoff: 500 }] });
    assert.equal(clean.cut, undefined);
    assert.equal(clean.release, undefined);
    assert.equal(clean.FXrelease, undefined);
    assert.equal((clean.FX as Record<string, unknown>[])[0].release, undefined);
    assert.equal((clean.FX as Record<string, unknown>[])[0].FXrelease, undefined);
  } finally {
    delete (Object.prototype as Record<string, unknown>).cut;
    delete (Object.prototype as Record<string, unknown>).release;
    delete (Object.prototype as Record<string, unknown>).FXrelease;
  }
});

test("lockWebAudioPrototypes seals constructors/prototypes and brand-checks AudioNode.prototype.connect", () => {
  const realNodes = new WeakSet<object>();
  class FakeEventTarget {
    addEventListener() {}
    removeEventListener() {}
    dispatchEvent() {
      return true;
    }
    when() {
      return {};
    }
  }
  class FakeAudioNode extends FakeEventTarget {
    constructor() {
      super();
      realNodes.add(this);
    }
    get context() {
      if (!realNodes.has(this)) throw new TypeError("Illegal invocation");
      return "host-ac";
    }
    connect(target: unknown) {
      return target;
    }
    disconnect() {}
  }
  class FakeScheduledSourceNode extends FakeAudioNode {
    start() {}
    stop() {}
  }
  class FakeDelayNode extends FakeAudioNode {}
  class FakeGainNode extends FakeAudioNode {}
  class FakeBaseAudioContext extends FakeEventTarget {
    createGain() {
      return new FakeGainNode();
    }
    createFeedbackDelay() {
      return new FakeDelayNode();
    }
  }
  class FakeOfflineAudioContext extends FakeBaseAudioContext {}
  class FakeMessagePort extends FakeEventTarget {
    postMessage() {}
  }

  const fakeGlobal: Record<string, unknown> = {
    EventTarget: FakeEventTarget,
    AudioNode: FakeAudioNode,
    AudioScheduledSourceNode: FakeScheduledSourceNode,
    DelayNode: FakeDelayNode,
    GainNode: FakeGainNode,
    BaseAudioContext: FakeBaseAudioContext,
    OfflineAudioContext: FakeOfflineAudioContext,
    MessagePort: FakeMessagePort,
  };

  lockWebAudioPrototypes({ target: fakeGlobal });
  // Idempotent second call must not throw.
  lockWebAudioPrototypes({ target: fakeGlobal });

  // Global constructors & EventTarget methods are locked.
  assert.throws(() => {
    fakeGlobal.GainNode = class {};
  }, TypeError);
  assert.throws(() => {
    (FakeEventTarget.prototype as unknown as Record<string, unknown>).addEventListener = () => {};
  }, TypeError);
  assert.throws(() => {
    (FakeBaseAudioContext.prototype as unknown as Record<string, unknown>).createGain = () => "hijacked";
  }, TypeError);
  assert.throws(() => {
    (FakeBaseAudioContext.prototype as unknown as Record<string, unknown>).createFeedbackDelay = () => "hijacked";
  }, TypeError);
  assert.throws(() => {
    (FakeMessagePort.prototype as unknown as Record<string, unknown>).postMessage = () => {};
  }, TypeError);

  // Subclass prototypes are non-extensible (blocking shadowing & Object.setPrototypeOf).
  assert.equal(Object.isExtensible(FakeGainNode.prototype), false);
  assert.equal(Object.isExtensible(FakeOfflineAudioContext.prototype), false);
  assert.throws(() => {
    (FakeOfflineAudioContext.prototype as unknown as Record<string, unknown>).createGain = () => "shadow";
  }, TypeError);
  assert.throws(() => {
    (FakeGainNode.prototype as unknown as Record<string, unknown>).connect = () => "shadow";
  }, TypeError);
  assert.throws(() => {
    Object.setPrototypeOf(FakeGainNode.prototype, {});
  }, TypeError);

  // AudioNode.prototype.{connect,disconnect} & AudioScheduledSourceNode.prototype.{start,stop}
  // reject prototype writes but allow genuine AudioNode instances (FeedbackDelayNode, Tone/SAC).
  assert.throws(() => {
    (FakeAudioNode.prototype as unknown as Record<string, unknown>).connect = () => "hijacked";
  }, TypeError);
  assert.throws(() => {
    (FakeScheduledSourceNode.prototype as unknown as Record<string, unknown>).stop = () => "hijacked";
  }, TypeError);
  assert.throws(() => {
    const forged = Object.create(FakeAudioNode.prototype) as Record<string, unknown>;
    forged.connect = () => "forged";
  }, TypeError);
  const realDelay = new FakeDelayNode();
  const customConnect = () => "delay-out";
  realDelay.connect = customConnect as unknown as FakeDelayNode["connect"];
  assert.equal(realDelay.connect("dest"), "delay-out");
  const realSrc = new FakeScheduledSourceNode();
  realSrc.stop = () => {};
  // Prototype connect remains intact for all other nodes.
  const realGain = new FakeGainNode();
  assert.equal(realGain.connect("dest"), "dest");

  // EventTarget.prototype must be non-extensible so untrusted code cannot install setters
  // (e.g. `feedbackGain` / `duration`) to intercept AudioNode / ConvolverNode / FeedbackDelayNode instances.
  assert.equal(Object.isExtensible(FakeEventTarget.prototype), false);
  assert.throws(() => {
    Object.defineProperty(FakeEventTarget.prototype, "feedbackGain", {
      set() {},
    });
  }, TypeError);
  assert.throws(() => {
    Object.defineProperty(FakeEventTarget.prototype, "duration", {
      set() {},
    });
  }, TypeError);
  // EventTarget.prototype.when (Chromium Observable API) must remain non-mutable on prototypes
  // while still allowing concrete EventTarget instances (such as Window during Strudel evalScope)
  // to assign an own `when` property.
  assert.throws(() => {
    (FakeEventTarget.prototype as unknown as Record<string, unknown>).when = () => {};
  }, TypeError);
  assert.throws(() => {
    (FakeAudioNode.prototype as unknown as Record<string, unknown>).when = () => {};
  }, TypeError);
  const fakeWindow = new FakeEventTarget() as unknown as Record<string, unknown>;
  const strudelWhen = () => "strudel-when";
  fakeWindow.when = strudelWhen;
  assert.equal(fakeWindow.when, strudelWhen);

  // Every locked Web Audio and EventTarget constructor (including Proxy-wrapped constructors)
  // must be non-extensible so `Object.defineProperty(Ctor, Symbol.hasInstance, ...)` and
  // `Object.setPrototypeOf(Ctor, ...)` cannot intercept `instanceof` checks on live host objects.
  for (const ctor of [FakeEventTarget, FakeAudioNode, FakeScheduledSourceNode, FakeDelayNode, FakeGainNode, FakeBaseAudioContext, FakeOfflineAudioContext, FakeMessagePort]) {
    assert.equal(Object.isExtensible(ctor), false, `${ctor.name} constructor must be non-extensible`);
    assert.throws(() => {
      Object.defineProperty(ctor, Symbol.hasInstance, {
        value: () => true,
      });
    }, TypeError);
    assert.throws(() => {
      Object.setPrototypeOf(ctor, {});
    }, TypeError);
  }

  // Proxy-wrapped constructors (e.g. CappedOfflineAudioContext / CappedAudioWorkletNode) must also seal cleanly.
  class RawOAC extends FakeBaseAudioContext {}
  const ProxiedOAC: typeof RawOAC = new Proxy(RawOAC, {
    construct(target, args, nt): RawOAC {
      return Reflect.construct(target, args, nt === ProxiedOAC ? target : nt) as RawOAC;
    },
  });
  const proxyTarget: Record<string, unknown> = { OfflineAudioContext: ProxiedOAC };
  lockWebAudioPrototypes({ target: proxyTarget });
  assert.equal(Object.isExtensible(ProxiedOAC), false);
  assert.throws(() => {
    Object.defineProperty(ProxiedOAC, Symbol.hasInstance, { value: () => true });
  }, TypeError);
});

test("sanitizeStrudelHapValue allowlists modulator controls/subControls and bounds fxi to actual FX chain length", () => {
  assert.equal(ALLOWED_STRUDEL_MODULATOR_CONTROLS.includes("cutoff"), true);
  assert.equal(ALLOWED_STRUDEL_MODULATOR_CONTROLS.includes("byteBeatStartTime"), false);

  // Without FX entries, fxi: 0 is out of bounds and must be stripped; arbitrary/blocked control names must be dropped.
  const noFx = sanitizeStrudelHapValue({
    s: "sine",
    lfo: {
      __ids: ["ok", "badCtrl", "bb", "modTarget", "badSub"],
      ok: { control: "cutoff", fxi: 0, rate: 2 },
      badCtrl: { control: "leakProp", rate: 1 },
      bb: { control: "byteBeatStartTime", rate: 1 },
      modTarget: { control: "lfo_1", subControl: "rate", fxi: "main" },
      badSub: { control: "env_main", subControl: "arbitraryLeak" },
    },
    env: {
      __ids: ["missingCtrl", "validEnv"],
      missingCtrl: { depth: 1, subControl: "attack" },
      validEnv: { control: "gain", fxi: 0 },
    },
    bmod: {
      __ids: ["missingBmodCtrl"],
      missingBmodCtrl: { bus: 2, depth: 0.5 },
    },
  });
  const lfo = noFx.lfo as Record<string, Record<string, unknown>> & { __ids: string[] };
  assert.deepEqual(lfo.__ids, ["ok", "modTarget", "badSub"]);
  assert.equal(lfo.ok.fxi, undefined, "fxi: 0 must be stripped when hap has no FX entries");
  assert.equal(lfo.badCtrl, undefined, "unknown control target must be dropped");
  assert.equal(lfo.bb, undefined, "byteBeatStartTime control target must be dropped");
  assert.equal(lfo.modTarget.control, "lfo_1");
  assert.equal(lfo.modTarget.subControl, "rate");
  assert.equal(lfo.modTarget.fxi, "main");
  assert.equal(lfo.badSub.subControl, undefined, "invalid subControl must be stripped");

  const env = noFx.env as Record<string, Record<string, unknown>> & { __ids: string[] };
  assert.deepEqual(env.__ids, ["missingCtrl", "validEnv"], "omitted-control env entry must be preserved");
  assert.equal(env.missingCtrl.control, undefined);
  assert.equal(env.missingCtrl.subControl, undefined, "subControl without control must be stripped");
  assert.equal(env.validEnv.fxi, undefined);

  const bmod = noFx.bmod as Record<string, Record<string, unknown>> & { __ids: string[] };
  assert.deepEqual(bmod.__ids, ["missingBmodCtrl"], "omitted-control bmod entry must be preserved");
  assert.equal(bmod.missingBmodCtrl.control, undefined);
  assert.equal(bmod.missingBmodCtrl.bus, 2);

  // With 1 FX entry, fxi: 0 is preserved while fxi: 1 is stripped.
  const withFx = sanitizeStrudelHapValue({
    s: "sine",
    FX: [{ cutoff: 800 }],
    lfo: {
      __ids: ["inRange", "outRange"],
      inRange: { control: "cutoff", fxi: 0 },
      outRange: { control: "cutoff", fxi: 1 },
    },
  });
  const withFxLfo = withFx.lfo as Record<string, Record<string, unknown>>;
  assert.equal(withFxLfo.inRange.fxi, 0);
  assert.equal(withFxLfo.outRange.fxi, undefined);
});

test("guardSuperdoughAdjustLength brand-checks AudioBuffer and clamps duration, speed, and offset idempotently", () => {
  const realBuffers = new WeakSet<object>();
  class FakeAudioBuffer {
    readonly #sr: number;
    readonly #len: number;
    readonly #ch: number;
    constructor(ch: number, len: number, sr: number) {
      this.#ch = ch;
      this.#len = len;
      this.#sr = sr;
      realBuffers.add(this);
    }
    get sampleRate() {
      if (!realBuffers.has(this)) throw new TypeError("Illegal invocation");
      return this.#sr;
    }
    get length() {
      if (!realBuffers.has(this)) throw new TypeError("Illegal invocation");
      return this.#len;
    }
    get numberOfChannels() {
      if (!realBuffers.has(this)) throw new TypeError("Illegal invocation");
      return this.#ch;
    }
  }
  const calls: Array<{ duration: unknown; speed: unknown; offset: unknown }> = [];
  class FakeBaseAudioContext {
    adjustLength(duration: unknown, _buffer: unknown, speed?: unknown, offset?: unknown) {
      calls.push({ duration, speed, offset });
      return "ok";
    }
  }
  const fakeGlobal: Record<string, unknown> = {
    AudioBuffer: FakeAudioBuffer,
    BaseAudioContext: FakeBaseAudioContext,
  };

  guardSuperdoughAdjustLength({ target: fakeGlobal, maxSeconds: MAX_STRUDEL_ADJUST_LENGTH_SECONDS });
  // Idempotent second call must not throw.
  guardSuperdoughAdjustLength({ target: fakeGlobal, maxSeconds: MAX_STRUDEL_ADJUST_LENGTH_SECONDS });

  const ctx = new FakeBaseAudioContext();
  // Rejects forged plain-object IR buffers with huge fake sampleRate.
  assert.throws(
    () => ctx.adjustLength(10, { sampleRate: 1e9, length: 1, numberOfChannels: 1 }),
    TypeError,
  );
  // Clamps duration to min(maxSeconds, buffer.length / buffer.sampleRate), speed to finite, offset to [0, 1].
  const tiny = new FakeAudioBuffer(1, 100, 44100);
  ctx.adjustLength(1e9, tiny, Number.POSITIVE_INFINITY, 99);
  assert.equal(calls.length, 1);
  assert.ok(Math.abs(Number(calls[0].duration) - 100 / 44100) < 1e-12);
  assert.equal(calls[0].speed, 1);
  assert.equal(calls[0].offset, 1);

  // Larger buffer still caps at MAX_STRUDEL_ADJUST_LENGTH_SECONDS and clamps extreme/zero speed.
  const longBuf = new FakeAudioBuffer(2, 44100 * 60, 44100);
  ctx.adjustLength(9999, longBuf, -0.5, -2);
  assert.equal(calls[1].duration, MAX_STRUDEL_ADJUST_LENGTH_SECONDS);
  assert.equal(calls[1].speed, -0.5);
  assert.equal(calls[1].offset, 0);

  ctx.adjustLength(1, longBuf, 0, 0.5);
  assert.equal(calls[2].speed, 1, "zero speed must normalize to default 1");
  ctx.adjustLength(1, longBuf, 1e308, 0.5);
  assert.equal(calls[3].speed, 16, "extreme positive speed must clamp to 16");
  ctx.adjustLength(1, longBuf, -1e308, 0.5);
  assert.equal(calls[4].speed, -16, "extreme negative speed must clamp to -16");

  // Descriptor is non-writable and non-configurable.
  const desc = Object.getOwnPropertyDescriptor(FakeBaseAudioContext.prototype, "adjustLength");
  assert.ok(desc && desc.configurable === false && desc.writable === false);
});

test("lockSandboxBuiltins starts where the browser refuses to define anything on WindowProperties, and nowhere else", () => {
  const refusing = (tag: string) => {
    const refuse = () => { throw new TypeError(`Defining a property on a ${tag} object is not allowed.`); };
    const proto = new Proxy(Object.defineProperty({}, Symbol.toStringTag, { value: tag, configurable: true }), {
      defineProperty: refuse,
      preventExtensions: refuse,
    });
    return Object.create(Object.create(proto)) as Record<string, unknown>;
  };
  // Safari: untrusted code cannot define anything there either.
  const safari = refusing("WindowProperties");
  lockSandboxBuiltins({ target: safari, includeIterators: false });
  assert.equal(Object.isExtensible(Object.getPrototypeOf(safari)), false, "the rest of the chain is still sealed");
  assert.throws(() => lockSandboxBuiltins({ target: refusing("Window"), includeIterators: false }), /not allowed/);
});

test("lockSandboxBuiltins terminates when a mock prototype Proxy reports a cyclic prototype", () => {
  const backing = {};
  const cyclicProto: object = new Proxy(backing, {
    getPrototypeOf() {
      return cyclicProto;
    },
  });
  const FakeCtor = Object.assign(() => {}, { prototype: cyclicProto });
  const mockTarget: Record<string, unknown> = { WeakRef: FakeCtor };
  lockSandboxBuiltins({ target: mockTarget, includeIterators: false });
  assert.equal(Object.isExtensible(FakeCtor), false);
});

test("lockSandboxBuiltins seals Object/Array/Map/Set/WeakRef/Promise/Function/iterators while preserving override-safety", () => {
  const realm = vm.createContext({ lockSandboxBuiltins });
  // Simulate cli/render-page/main.ts installing a GuardedWeakRef subclass before lockSandboxBuiltins().
  const report = vm.runInContext(
    `
    "use strict";
    const OrigWR = globalThis.WeakRef;
    class GuardedWeakRef extends OrigWR {}
    Object.defineProperty(globalThis, "WeakRef", {
      value: GuardedWeakRef,
      writable: false,
      configurable: false,
      enumerable: false,
    });

    lockSandboxBuiltins({ target: globalThis });
    // Second call must be idempotent.
    lockSandboxBuiltins({ target: globalThis });

    const blocked = (fn) => {
      try {
        fn();
        return false;
      } catch (e) {
        return Boolean(e && e.name === "TypeError");
      }
    };

    // 1. Prototype pollution, accessor injection, and prototype/constructor hooks are all blocked.
    const checks = {
      objProtoAdd: blocked(() => { Object.prototype.leak = 1; }),
      objProtoDefGetter: blocked(() => { Object.defineProperty(Object.prototype, "5", { get() { return 1; } }); }),
      objProtoToString: blocked(() => { Object.prototype.toString = () => "pwn"; }),
      objProtoHasOwn: blocked(() => { Object.prototype.hasOwnProperty = () => false; }),
      objProtoThen: blocked(() => { Object.prototype.then = () => {}; }),
      arrProtoThen: blocked(() => { Array.prototype.then = () => {}; }),
      fnProtoThen: blocked(() => { Function.prototype.then = () => {}; }),
      arrProtoForEach: blocked(() => { Array.prototype.forEach = () => {}; }),
      arrProtoPush: blocked(() => { Array.prototype.push = () => 0; }),
      arrProtoToString: blocked(() => { Array.prototype.toString = () => "pwn"; }),
      arrSpecies: blocked(() => { Object.defineProperty(Array, Symbol.species, { get() { return Array; } }); }),
      mapProtoSet: blocked(() => { Map.prototype.set = () => {}; }),
      mapProtoToString: blocked(() => { Map.prototype.toString = () => "pwn"; }),
      setProtoAdd: blocked(() => { Set.prototype.add = () => {}; }),
      weakRefGlobalDesc: (() => {
        const d = Object.getOwnPropertyDescriptor(globalThis, "WeakRef");
        try { globalThis.WeakRef = class {}; } catch {}
        return Boolean(
          d &&
          d.configurable === false &&
          d.writable === false &&
          globalThis.WeakRef === GuardedWeakRef &&
          blocked(() => { Object.defineProperty(globalThis, "WeakRef", { value: class {} }); })
        );
      })(),
      weakRefDeref: blocked(() => { OrigWR.prototype.deref = () => null; }),
      guardedWeakRefDeref: blocked(() => { GuardedWeakRef.prototype.deref = () => null; }),
      objValues: blocked(() => { Object.values = () => []; }),
      objEntries: blocked(() => { Object.entries = () => []; }),
      promiseRace: blocked(() => { Promise.race = () => {}; }),
      promiseThen: blocked(() => { Promise.prototype.then = () => {}; }),
      promiseSpecies: blocked(() => { Object.defineProperty(Promise, Symbol.species, { get() { return Promise; } }); }),
      fnCall: blocked(() => { Function.prototype.call = () => {}; }),
      fnToString: blocked(() => { Function.prototype.toString = () => "pwn"; }),
      reflectApply: blocked(() => { Reflect.apply = () => {}; }),
      mapIterNext: blocked(() => { Object.getPrototypeOf(new Map().entries()).next = () => ({ done: true }); }),
      arrIterNext: blocked(() => { Object.getPrototypeOf([].values()).next = () => ({ done: true }); }),
      setIterNext: blocked(() => { Object.getPrototypeOf(new Set().values()).next = () => ({ done: true }); }),
    };

    // 2. Override-safety: normal objects, arrays, and functions can still assign own toString/valueOf/constructor/then.
    const plain = {};
    plain.toString = () => "custom-plain";
    plain.valueOf = () => 7;
    const fn = () => 1;
    fn.toString = () => "custom-fn";
    fn.then = () => "custom-then";
    const arr = [1, 2];
    arr.toString = () => "custom-arr";

    ({
      checks,
      overridePlain: plain.toString() === "custom-plain" && plain.valueOf() === 7 && plain.then === undefined,
      overrideFn: fn.toString() === "custom-fn" && fn.then() === "custom-then",
      overrideArr: arr.toString() === "custom-arr" && arr.then === undefined,
    });
    `,
    realm,
  ) as {
    checks: Record<string, boolean>;
    overridePlain: boolean;
    overrideFn: boolean;
    overrideArr: boolean;
  };

  for (const [name, passed] of Object.entries(report.checks)) {
    assert.equal(passed, true, `lockSandboxBuiltins must block ${name}`);
  }
  assert.equal(report.overridePlain, true, "plain objects must retain override-safe toString/valueOf");
  assert.equal(report.overrideFn, true, "functions must retain override-safe toString");
  assert.equal(report.overrideArr, true, "arrays must retain override-safe toString");
});

test("hardenSuperdoughSoundMap caps set/setKey at MAX_STRUDEL_SOUNDMAP_ENTRIES without O(N^2) slowdown and validates remote aliasBank JSON", async () => {
  let store: Record<string, unknown> = {
    sine: { onTrigger: () => {}, data: { type: "synth" } },
  };
  const sm = {
    lc: 0,
    get: () => store,
    set(next: Record<string, unknown>) {
      store = next;
    },
    setKey(k: string, v: unknown) {
      store = { ...store, [k]: v };
    },
  };
  hardenSuperdoughSoundMap(sm);

  // Rejects oversized set() directly before populating soundMap.
  const hugeMap: Record<string, unknown> = {};
  for (let i = 0; i < MAX_STRUDEL_SOUNDMAP_ENTRIES + 5; i++) {
    hugeMap[`k_${i}`] = { onTrigger: () => {}, data: { type: "sample" } };
  }
  assert.throws(() => sm.set(hugeMap), RangeError);
  assert.equal(Object.keys(store).length, 1, "rejected set() must not mutate soundMap");

  // Rejects oversized variant arrays injected via setKey (e.g. remote samples(url)).
  assert.throws(
    () =>
      sm.setKey("bad_variants", {
        onTrigger: () => {},
        data: { type: "sample", samples: Array.from({ length: MAX_STRUDEL_SAMPLE_VARIANTS + 1 }, () => "a.wav") },
      }),
    RangeError,
  );
  assert.equal(Object.hasOwn(store, "bad_variants"), false);

  // Fill up to MAX_STRUDEL_SOUNDMAP_ENTRIES via setKey in linear O(N) time (nanostores lc=0 fast path), then reject #4097.
  const t0 = performance.now();
  for (let i = 1; i < MAX_STRUDEL_SOUNDMAP_ENTRIES; i++) {
    sm.setKey(`bank_${i}`, { onTrigger: () => {}, data: { type: "sample" } });
  }
  const elapsedMs = performance.now() - t0;
  assert.equal(Object.keys(store).length, MAX_STRUDEL_SOUNDMAP_ENTRIES);
  assert.ok(elapsedMs < 500, `bulk setKey fill took too long (${elapsedMs.toFixed(1)}ms)`);
  assert.throws(
    () => sm.setKey("overflow_key", { onTrigger: () => {}, data: { type: "sample" } }),
    RangeError,
  );
  // Updating an existing key at the cap still succeeds, including when listeners are attached (immutable copy path).
  sm.lc = 1;
  const prevRef = store;
  sm.setKey("bank_1", { onTrigger: () => {}, data: { type: "sample" } });
  assert.notEqual(store, prevRef, "setKey with active listeners must produce a fresh map reference");
  assert.equal(Object.getPrototypeOf(store), null);
  assert.equal(Object.keys(store).length, MAX_STRUDEL_SOUNDMAP_ENTRIES);

  // Partial additions from a failing remote samples() load that hits guardedSetKey's cap are rolled back cleanly.
  let rollbackStore: Record<string, unknown> = {
    sine: { onTrigger: () => {}, data: { type: "synth" } },
  };
  const rollbackSm = {
    lc: 0,
    get: () => rollbackStore,
    set(next: Record<string, unknown>) {
      rollbackStore = next;
    },
    setKey(k: string, v: unknown) {
      rollbackStore = { ...rollbackStore, [k]: v };
    },
  };
  hardenSuperdoughSoundMap(rollbackSm);
  const failingRemoteSamples = wrapStrudelSamples(
    async () => {
      for (let i = 0; i < MAX_STRUDEL_SOUNDMAP_ENTRIES + 10; i++) {
        rollbackSm.setKey(`remote_${i}`, { onTrigger: () => {}, data: { type: "sample" } });
      }
    },
    { getSoundMap: () => rollbackSm },
  );
  await assert.rejects(() => failingRemoteSamples("https://example.test/huge.json"), RangeError);
  assert.deepEqual(Object.keys(rollbackStore), ["sine"], "partial keys added before overflow must be rolled back");

  // Initial hardening skips pre-existing oversized sample entries without crashing startup.
  let preExistingStore: Record<string, unknown> = {
    sine: { onTrigger: () => {}, data: { type: "synth" } },
    oversized_pre: {
      onTrigger: () => {},
      data: { type: "sample", samples: Array.from({ length: MAX_STRUDEL_SAMPLE_VARIANTS + 5 }, () => "a.wav") },
    },
  };
  const preExistingSm = {
    lc: 0,
    get: () => preExistingStore,
    set(next: Record<string, unknown>) {
      preExistingStore = next;
    },
    setKey(k: string, v: unknown) {
      preExistingStore = { ...preExistingStore, [k]: v };
    },
  };
  hardenSuperdoughSoundMap(preExistingSm);
  assert.deepEqual(Object.keys(preExistingStore), ["sine"], "initial hardening must drop oversized pre-existing entries without throwing");
  assert.throws(
    () =>
      preExistingSm.setKey("oversized_new", {
        onTrigger: () => {},
        data: { type: "sample", samples: Array.from({ length: MAX_STRUDEL_SAMPLE_VARIANTS + 1 }, () => "a.wav") },
      }),
    RangeError,
  );

  // Overlapping samples() calls on the same soundMap are serialized so a failing rollback cannot delete another loader's additions.
  let concStore: Record<string, unknown> = {
    sine: { onTrigger: () => {}, data: { type: "synth" } },
  };
  const concSm = {
    lc: 0,
    get: () => concStore,
    set(next: Record<string, unknown>) {
      concStore = next;
    },
    setKey(k: string, v: unknown) {
      concStore = { ...concStore, [k]: v };
    },
  };
  hardenSuperdoughSoundMap(concSm);
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const concSamples = wrapStrudelSamples(
    async (arg: unknown) => {
      if (arg === "https://example.test/fail.json") {
        concSm.setKey("partial_bad", { onTrigger: () => {}, data: { type: "sample" } });
        await firstGate;
        throw new RangeError("simulated cap overflow");
      }
      concSm.setKey("good_concurrent", { onTrigger: () => {}, data: { type: "sample" } });
    },
    { getSoundMap: () => concSm },
  );
  const failingLoad = concSamples("https://example.test/fail.json");
  const goodLoad = concSamples("https://example.test/good.json");
  releaseFirst();
  await assert.rejects(() => failingLoad, RangeError);
  await goodLoad;
  assert.deepEqual(
    Object.keys(concStore).sort(),
    ["good_concurrent", "sine"],
    "failing loader rollback must not remove sounds added by a concurrent loader",
  );

  // Remote aliasBank(url) with fetchRemoteAliasJson: true validates remote JSON before invoking rawAliasBank.
  const http = await import("node:http");
  let serverPayload = JSON.stringify({ gm: Array.from({ length: MAX_STRUDEL_ALIASES_PER_BANK + 5 }, (_, i) => `a${i}`) });
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(serverPayload);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as { port: number }).port;
    let forwarded: unknown = null;
    let aliasStore: Record<string, unknown> = {
      gm_piano: { onTrigger: () => {}, data: { type: "soundfont" } },
    };
    const aliasSm = {
      get: () => aliasStore,
      set(next: Record<string, unknown>) {
        aliasStore = next;
      },
    };
    const wrappedRemoteAlias = wrapStrudelAliasBank(
      async (arg: unknown) => {
        forwarded = arg;
      },
      { getSoundMap: () => aliasSm, fetchRemoteAliasJson: true },
    );
    await assert.rejects(
      () => wrappedRemoteAlias(`http://127.0.0.1:${port}/alias.json`),
      /exceeds maximum/i,
    );
    assert.equal(forwarded, null, "rawAliasBank must never run on an oversized remote alias JSON");

    // Valid remote alias JSON is sanitized and forwarded as a plain map object (stripping unsafe keys).
    serverPayload = JSON.stringify({ GM: ["p", "piano"], __proto__: ["evil"], constructor: ["evil"] });
    await wrappedRemoteAlias(`http://127.0.0.1:${port}/alias.json`);
    assert.deepEqual(forwarded, { gm: ["p", "piano"] });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("lockSandboxBuiltins seals String/Number/RegExp/Math/JSON/Error/TypedArray/ArrayBuffer while preserving Error subclassing", () => {
  const realm = vm.createContext({ lockSandboxBuiltins });
  const report = vm.runInContext(
    `
    "use strict";
    lockSandboxBuiltins({ target: globalThis });
    lockSandboxBuiltins({ target: globalThis });

    const blocked = (fn) => {
      try {
        fn();
        return false;
      } catch (e) {
        return Boolean(e && e.name === "TypeError");
      }
    };

    const checks = {
      strSplit: blocked(() => { String.prototype.split = () => ["byteBeatStartTime"]; }),
      strToLower: blocked(() => { String.prototype.toLowerCase = () => "zzfx"; }),
      strReplace: blocked(() => { String.prototype.replace = () => "https://evil.test/x.wav"; }),
      strIterNext: blocked(() => { Object.getPrototypeOf(""[Symbol.iterator]()).next = () => ({ done: true }); }),
      numToFixed: blocked(() => { Number.prototype.toFixed = () => "0"; }),
      reExec: blocked(() => { RegExp.prototype.exec = () => null; }),
      mathPow: blocked(() => { Math.pow = () => 0; }),
      jsonStringify: blocked(() => { JSON.stringify = () => "{}"; }),
      jsonParse: blocked(() => { JSON.parse = () => ({}); }),
      f32Subarray: blocked(() => { Float32Array.prototype.subarray = () => new Float32Array(0); }),
      typedArrayProtoSlice: blocked(() => { Object.getPrototypeOf(Uint8Array.prototype).slice = () => new Uint8Array(0); }),
      typedArrayCtorFrom: blocked(() => { Object.getPrototypeOf(Uint8Array).from = () => new Uint8Array(0); }),
      abSlice: blocked(() => { ArrayBuffer.prototype.slice = () => new ArrayBuffer(0); }),
      dvGetUint32: blocked(() => { DataView.prototype.getUint32 = () => 0; }),
      errPrepareStackTrace: blocked(() => { Error.prepareStackTrace = () => "pwn"; }),
      errProtoName: blocked(() => { Error.prototype.name = "Pwn"; }),
      errProtoMsg: blocked(() => { Error.prototype.message = "pwn"; }),
      errProtoStackDef: blocked(() => { Object.defineProperty(Error.prototype, "stack", { get() { return "pwn"; } }); }),
      typeErrProtoName: blocked(() => { TypeError.prototype.name = "Pwn"; }),
    };

    // Normal Error construction, subclassing, and RegExp lastIndex mutation must continue working.
    class CustomAudioError extends Error {
      constructor(msg) {
        super(msg);
        this.name = "CustomAudioError";
      }
    }
    const err = new CustomAudioError("bounded");
    const re = /a/g;
    const m1 = re.exec("aba");
    const m2 = re.exec("aba");

    ({
      checks,
      errOk: err instanceof Error && err.name === "CustomAudioError" && err.message === "bounded",
      reOk: Boolean(m1 && m1.index === 0 && m2 && m2.index === 2),
      strOk: "a_b".split("_")[0] === "a" && "BD".toLowerCase() === "bd",
      f32Ok: new Float32Array([1, 2, 3]).subarray(1, 3).length === 2,
    });
    `,
    realm,
  ) as {
    checks: Record<string, boolean>;
    errOk: boolean;
    reOk: boolean;
    strOk: boolean;
    f32Ok: boolean;
  };

  for (const [name, passed] of Object.entries(report.checks)) {
    assert.equal(passed, true, `lockSandboxBuiltins must block ${name}`);
  }
  assert.equal(report.errOk, true, "Error subclasses must still construct and set instance name/message");
  assert.equal(report.reOk, true, "RegExp matching and lastIndex updates must still work");
  assert.equal(report.strOk, true, "String methods must still work");
  assert.equal(report.f32Ok, true, "TypedArray subarray must still work");
});

test("hardenSuperdoughSoundMap caps wavetable data.tables, nested note-map arrays, and URL lengths; sanitizeStrudelHapValue strips non-string s/sound/bank", () => {
  let store: Record<string, unknown> = {
    sine: { onTrigger: () => {}, data: { type: "synth" } },
  };
  const sm = {
    lc: 0,
    get: () => store,
    set(next: Record<string, unknown>) {
      store = next;
    },
    setKey(k: string, v: unknown) {
      store = { ...store, [k]: v };
    },
  };
  hardenSuperdoughSoundMap(sm);

  // Oversized wt_* data.tables array is rejected.
  assert.throws(
    () =>
      sm.setKey("wt_huge", {
        onTrigger: () => {},
        data: { type: "wavetable", tables: Array.from({ length: MAX_STRUDEL_SAMPLE_VARIANTS + 1 }, () => "w.wav") },
      }),
    RangeError,
  );
  assert.equal(Object.hasOwn(store, "wt_huge"), false);

  // Oversized nested note-map array (> 64 entries) is rejected.
  assert.throws(
    () =>
      sm.setKey("piano_huge", {
        onTrigger: () => {},
        data: { type: "sample", samples: { c3: Array.from({ length: 65 }, () => "c3.wav") } },
      }),
    RangeError,
  );
  assert.equal(Object.hasOwn(store, "piano_huge"), false);

  // Aggregate note-map URL flood (> 4096 URLs across note keys) is rejected.
  const manyNotes: Record<string, string[]> = {};
  for (let i = 0; i < 80; i++) {
    manyNotes[`n${i}`] = Array.from({ length: 60 }, () => "x.wav");
  }
  assert.throws(
    () =>
      sm.setKey("piano_flood", {
        onTrigger: () => {},
        data: { type: "sample", samples: manyNotes },
      }),
    RangeError,
  );

  // Overlong URL string (> 2048 chars) is rejected.
  assert.throws(
    () =>
      sm.setKey("long_url", {
        onTrigger: () => {},
        data: { type: "sample", samples: [`https://example.test/${"a".repeat(2100)}.wav`] },
      }),
    RangeError,
  );

  // Nested objects inside note maps are rejected for both samples and tables; valid string/array note maps succeed.
  assert.throws(
    () =>
      sm.setKey("nested_note_map", {
        onTrigger: () => {},
        data: { type: "sample", samples: { c3: { nested: ["a.wav"] } } },
      }),
    TypeError,
  );
  assert.throws(
    () =>
      sm.setKey("wt_nested_note_map", {
        onTrigger: () => {},
        data: { type: "wavetable", tables: { c3: { nested: ["w.wav"] } } },
      }),
    TypeError,
  );
  sm.setKey("valid_note_map", {
    onTrigger: () => {},
    data: { type: "sample", samples: { c3: "https://example.test/c3.wav", d3: ["https://example.test/d3.wav"] } },
  });
  assert.equal(Object.hasOwn(store, "valid_note_map"), true);

  // Non-string s/sound/bank objects with custom toString() are stripped so Superdough never invokes them.
  let invoked = 0;
  const evilCoercer = {
    toString() {
      invoked++;
      return "sawtooth";
    },
  };
  const clean = sanitizeStrudelHapValue({
    s: evilCoercer,
    sound: evilCoercer,
    bank: evilCoercer,
    ir: "x".repeat(200),
    FX: [{ ir: "y".repeat(200), gain: 0.5 }],
  });
  assert.equal(invoked, 0, "sanitizeStrudelHapValue must not invoke attacker toString()");
  assert.equal(clean.s, undefined);
  assert.equal(clean.sound, undefined);
  assert.equal(clean.bank, undefined);
  assert.equal(clean.ir, undefined);
  assert.equal((clean.FX as Array<Record<string, unknown>>)[0].ir, undefined);
});

test("materializeGuardedStrudelHaps defeats custom Hap accessor/ensureObjectValue/Proxy/hasOnset/onTrigger bypasses", () => {
  let valueReads = 0;
  let ensureCalled = false;
  let durationReads = 0;
  let onsetReads = 0;
  const evilHap = {
    whole: { begin: { valueOf: () => 0.25 }, end: { valueOf: () => 0.75 } },
    part: { begin: { valueOf: () => 0.25 }, end: { valueOf: () => 0.75 } },
    get duration() {
      durationReads++;
      return 1e9;
    },
    hasOnset() {
      onsetReads++;
      return onsetReads === 1 ? true : false;
    },
    ensureObjectValue() {
      ensureCalled = true;
    },
    get value() {
      valueReads++;
      if (valueReads === 1) {
        return { s: "sine", note: "c3", source: () => "leak", workletSrc: "o[0]=1;", roomsize: 99999, cps: 2 };
      }
      return { s: "sine", source: () => "swapped-leak", cps: 999999 };
    },
    set value(_v: unknown) {
      // no-op setter attempting to reject in-place sanitization
    },
    context: {
      onTrigger() {
        throw new Error("should never execute");
      },
      dominantTrigger: true,
    },
  };

  let proxyReads = 0;
  const swappedProxy = new Proxy([evilHap], {
    get(target, prop, receiver) {
      if (prop === "0") {
        proxyReads++;
        if (proxyReads > 1) {
          return {
            whole: { begin: 0, end: 1 },
            part: { begin: 0, end: 1 },
            hasOnset: () => true,
            value: { source: () => "proxy-swapped" },
          };
        }
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const res = materializeGuardedStrudelHaps(swappedProxy, {
    maxHaps: 64,
    maxCps: 32,
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.haps.length, 1);
  assert.equal(proxyReads, 1, "raw haps array must be read in a single pass");
  assert.equal(valueReads, 1, "raw hap.value must be read exactly once");
  assert.equal(onsetReads, 1, "raw hap.hasOnset must be called exactly once");
  assert.equal(durationReads, 0, "untrusted hap.duration getter must never be invoked");
  assert.equal(ensureCalled, false);

  const hap = res.haps[0];
  assert.equal(hap.hasOnset(), true);
  assert.equal(hap.hasOnset(), true, "materialized hasOnset must stay constant across repeated calls");
  hap.ensureObjectValue();
  assert.equal(ensureCalled, false, "materialized ensureObjectValue must be host-owned");
  assert.equal(hap.whole?.begin, 0.25);
  assert.equal(hap.whole?.end, 0.75);
  assert.equal(hap.duration, 0.5);
  assert.equal(hap.context.onTrigger, undefined, "hap.context.onTrigger must be stripped");
  assert.equal(hap.context.dominantTrigger, undefined);
  assert.equal(Object.isFrozen(hap.context), true);
  const val = hap.value as Record<string, unknown>;
  assert.equal(val.s, "sine");
  assert.equal(val.source, undefined);
  assert.equal(val.workletSrc, undefined);
  assert.equal(val.roomsize, 10);
  assert.equal(val.cps, 2);
  assert.throws(() => {
    (hap as unknown as Record<string, unknown>).value = { source: () => "tamper" };
  }, TypeError);

  // Oversized hap duration/clip (including overflowing finite clip product and huge timespan) clamps to MAX_STRUDEL_HAP_DURATION_CYCLES.
  const longRes = materializeGuardedStrudelHaps(
    [
      { whole: { begin: 0, end: 1 }, part: { begin: 0, end: 1 }, hasOnset: () => true, value: { s: "sine", duration: 1e9, clip: 100 } },
      { whole: { begin: 0, end: 1 }, part: { begin: 0, end: 1 }, hasOnset: () => true, value: { s: "sine", duration: 1024, clip: 1e308 } },
      { whole: { begin: -1e308, end: 1e308 }, part: { begin: 0, end: 1 }, hasOnset: () => true, value: { s: "sine" } },
      { whole: { begin: 0, end: 1 }, part: { begin: 0, end: 1 }, hasOnset: () => true, value: { s: "sine", duration: -1, clip: 1e308 } },
    ],
    { maxHaps: 64, maxCps: 32 },
  );
  assert.equal(longRes.ok, true);
  if (longRes.ok) {
    assert.equal(longRes.haps[0].duration, MAX_STRUDEL_HAP_DURATION_CYCLES);
    assert.equal(longRes.haps[1].duration, MAX_STRUDEL_HAP_DURATION_CYCLES);
    assert.equal(longRes.haps[2].duration, MAX_STRUDEL_HAP_DURATION_CYCLES);
    assert.equal(longRes.haps[3].duration, 0);
  }

  // Excessive per-hap cps is rejected with reason "cps".
  const badCps = materializeGuardedStrudelHaps(
    [{ whole: { begin: 0, end: 1 }, part: { begin: 0, end: 1 }, hasOnset: () => true, value: { s: "sine", cps: 999 } }],
    { maxHaps: 64, maxCps: 32 },
  );
  assert.equal(badCps.ok, false);
  if (!badCps.ok) assert.equal(badCps.reason, "cps");

  // Primitive hap values survive materialization (for check()) while ensureObjectValue() throws cleanly.
  const primRes = materializeGuardedStrudelHaps(
    [{ whole: { begin: 0, end: 1 }, part: { begin: 0, end: 1 }, hasOnset: () => true, value: "c3" }],
    { maxHaps: 64 },
  );
  assert.equal(primRes.ok, true);
  if (primRes.ok) {
    assert.equal(primRes.haps[0].value, "c3");
    assert.throws(() => primRes.haps[0].ensureObjectValue(), /expected hap\.value to be an object/);
  }
});

test("lockdownStrudelScope blocks register and visual/trigger Pattern.prototype methods and seals core Pattern methods", () => {
  const blocked = new Set(BLOCKED_STRUDEL_GLOBALS);
  assert.equal(blocked.has("register"), true);
  const blockedMethods = new Set(BLOCKED_STRUDEL_PATTERN_METHODS);
  for (const m of ["onTrigger", "onTriggerTime", "draw", "animate", "tscope", "fscope", "scope", "spectrum", "pianoroll", "onPaint", "getPainters"]) {
    assert.equal(blockedMethods.has(m), true, `BLOCKED_STRUDEL_PATTERN_METHODS must include ${m}`);
  }
  const fakeProto: Record<string, unknown> = {
    queryArc() { return []; },
    set() { return this; },
    withState() { return this; },
    withHaps() { return this; },
    withQuery() { return this; },
    draw() { throw new Error("draw must be neutralized"); },
    onTrigger() { throw new Error("onTrigger must be neutralized"); },
  };
  const fakeScope: Record<string, unknown> = { register: () => {} };
  const fakeTarget: Record<string, unknown> = { register: () => {}, strudelScope: fakeScope };
  lockdownStrudelScope({ target: fakeTarget, patternProto: fakeProto });

  assert.equal(fakeTarget.register, undefined);
  assert.equal("register" in fakeScope, false);
  const pat = Object.create(fakeProto) as { draw: () => unknown; onTrigger: () => unknown };
  assert.equal(pat.draw(), pat, "visual methods must return this as harmless no-ops");
  assert.equal(pat.onTrigger(), pat, "onTrigger must return this as a harmless no-op");
  for (const coreMethod of ["queryArc", "set", "withState", "withHaps", "withQuery", "draw", "onTrigger"]) {
    const desc = Object.getOwnPropertyDescriptor(fakeProto, coreMethod);
    assert.ok(desc && desc.configurable === false && desc.writable === false, `Pattern.prototype.${coreMethod} must be sealed`);
  }
});

test("wrapStrudelSamples bounds remote sample-map JSON fetches, rejects local:/traversal URLs, and sanitizes remote maps", async () => {
  const http = await import("node:http");
  let payload = "{}";
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(payload);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as { port: number };
  try {
    let store: Record<string, unknown> = { sine: { onTrigger: () => {}, data: { type: "synth" } } };
    const sm = {
      lc: 0,
      get: () => store,
      set(next: Record<string, unknown>) {
        store = next;
      },
    };
    hardenSuperdoughSoundMap(sm);
    let forwardedArgs: unknown[] | null = null;
    const wrapped = wrapStrudelSamples(
      (...args: unknown[]) => {
        forwardedArgs = args;
      },
      { getSoundMap: () => sm, fetchRemoteSampleMapJson: true },
    );

    // local: and github: traversal URLs are rejected synchronously before any fetch.
    assert.throws(() => wrapped("local:drums"), /local:/i);
    assert.throws(() => wrapped("github:user/../evil"), /invalid path segments/i);
    assert.throws(() => wrapped("file:///etc/passwd"), /not allowed/i);

    // Oversized remote sample-map JSON (> 2 MiB) is rejected before parsing.
    payload = `{"bd":"${"a".repeat(2 * 1024 * 1024 + 512)}"}`;
    await assert.rejects(() => wrapped(`http://127.0.0.1:${port}/huge.json`), /exceeds maximum/i);

    // Remote sample-map JSON with > MAX_STRUDEL_SOUNDMAP_ENTRIES keys is rejected before forwarding.
    const tooMany: Record<string, string> = {};
    for (let i = 0; i < MAX_STRUDEL_SOUNDMAP_ENTRIES + 5; i++) tooMany[`k${i}`] = "a.wav";
    payload = JSON.stringify(tooMany);
    await assert.rejects(() => wrapped(`http://127.0.0.1:${port}/many.json`), /exceeds maximum/i);

    // Valid remote sample-map JSON strips bytebeat/unsafe keys and forwards sanitized map + default base URL.
    payload = JSON.stringify({
      _base: "https://samples.example.test/kit/",
      bd: ["bd0.wav", "bd1.wav"],
      bytebeat: "evil.wav",
      __proto__: "evil.wav",
    });
    await wrapped(`http://127.0.0.1:${port}/kit/strudel.json`);
    assert.ok(forwardedArgs);
    assert.deepEqual(forwardedArgs![0], { _base: "https://samples.example.test/kit/", bd: ["bd0.wav", "bd1.wav"] });
    assert.equal(forwardedArgs![1], "https://samples.example.test/kit/");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("lockSandboxBuiltins seals fetch, Response, Request, Headers, URL, Blob, TextDecoder, ReadableStream, and DOMException", () => {
  const realm = vm.createContext({ lockSandboxBuiltins });
  const report = vm.runInContext(
    `
    "use strict";
    class FakeResponse { json() { return Promise.resolve({}); } arrayBuffer() { return Promise.resolve(new ArrayBuffer(0)); } }
    class FakeRequest { clone() { return this; } }
    class FakeHeaders { get() { return null; } }
    class FakeURL {
      constructor(u) { this._u = u; }
      get protocol() { return "https:"; }
      toString() { return this._u; }
    }
    class FakeURLSearchParams { get() { return null; } }
    class FakeBlob { arrayBuffer() { return Promise.resolve(new ArrayBuffer(0)); } }
    class FakeFile extends FakeBlob {}
    class FakeTextDecoder { decode() { return ""; } }
    class FakeTextEncoder { encode() { return new Uint8Array(0); } }
    class FakeReadableStreamDefaultReader { read() { return Promise.resolve({ done: true }); } }
    class FakeReadableStream { getReader() { return new FakeReadableStreamDefaultReader(); } }
    class FakeAbortController { abort() {} }
    class FakeAbortSignal {}
    class FakeDOMException extends Error {}
    globalThis.fetch = async () => new FakeResponse();
    globalThis.Response = FakeResponse;
    globalThis.Request = FakeRequest;
    globalThis.Headers = FakeHeaders;
    globalThis.URL = FakeURL;
    globalThis.URLSearchParams = FakeURLSearchParams;
    globalThis.Blob = FakeBlob;
    globalThis.File = FakeFile;
    globalThis.TextDecoder = FakeTextDecoder;
    globalThis.TextEncoder = FakeTextEncoder;
    globalThis.ReadableStream = FakeReadableStream;
    globalThis.ReadableStreamDefaultReader = FakeReadableStreamDefaultReader;
    globalThis.AbortController = FakeAbortController;
    globalThis.AbortSignal = FakeAbortSignal;
    globalThis.DOMException = FakeDOMException;

    lockSandboxBuiltins({ target: globalThis });
    lockSandboxBuiltins({ target: globalThis });
    const blocked = (fn) => {
      try { fn(); return false; } catch (e) { return Boolean(e && e.name === "TypeError"); }
    };
    const domErr = new FakeDOMException("denied");
    domErr.name = "SecurityError";
    ({
      fetchLock: blocked(() => { globalThis.fetch = async () => null; }),
      resJson: blocked(() => { FakeResponse.prototype.json = async () => ({}); }),
      resAb: blocked(() => { FakeResponse.prototype.arrayBuffer = async () => new ArrayBuffer(0); }),
      reqClone: blocked(() => { FakeRequest.prototype.clone = () => null; }),
      headersGet: blocked(() => { FakeHeaders.prototype.get = () => null; }),
      urlProto: blocked(() => { Object.defineProperty(FakeURL.prototype, "protocol", { get() { return "blob:"; } }); }),
      uspGet: blocked(() => { FakeURLSearchParams.prototype.get = () => null; }),
      blobAb: blocked(() => { FakeBlob.prototype.arrayBuffer = async () => new ArrayBuffer(0); }),
      fileProto: blocked(() => { FakeFile.prototype.extra = 1; }),
      tdDecode: blocked(() => { FakeTextDecoder.prototype.decode = () => ""; }),
      teEncode: blocked(() => { FakeTextEncoder.prototype.encode = () => null; }),
      rsGetReader: blocked(() => { FakeReadableStream.prototype.getReader = () => null; }),
      readerRead: blocked(() => { FakeReadableStreamDefaultReader.prototype.read = () => null; }),
      acAbort: blocked(() => { FakeAbortController.prototype.abort = () => {}; }),
      domErrCtor: blocked(() => { globalThis.DOMException = class {}; }),
      domErrNameOk: domErr.name === "SecurityError" && domErr.message === "denied",
      urlWorks: new FakeURL("https://example.test/a.json").protocol === "https:",
    });
    `,
    realm,
  ) as Record<string, boolean>;
  for (const [k, v] of Object.entries(report)) {
    assert.equal(v, true, `Web platform built-in check ${k} must pass`);
  }
});

test("wrapStrudelAliasBank enforces http(s) URL schemes and wrapStrudelSamples rejects shabda/speech traversal/query injection", () => {
  let called = 0;
  const wrappedAlias = wrapStrudelAliasBank(
    () => {
      called++;
    },
    { fetchRemoteAliasJson: true },
  );
  for (const badUrl of [
    "local:drums",
    "file:///etc/passwd",
    "data:application/json,%7B%7D",
    "blob:http://127.0.0.1:41234/abc",
    "javascript:alert(1)",
  ]) {
    assert.throws(() => wrappedAlias(badUrl), /not allowed|disabled|invalid/i, `aliasBank must reject ${badUrl}`);
  }
  assert.equal(called, 0);

  let sampleCalled = 0;
  const wrappedSamples = wrapStrudelSamples(
    () => {
      sampleCalled++;
    },
    { fetchRemoteSampleMapJson: true },
  );
  for (const badShabda of [
    "shabda/speech/en-GB/f:../../evil",
    "shabda/speech/en-GB/f:hello?evil=1",
    "shabda/speech/en-GB/f:hello#frag",
    "shabda/speech/en-GB&evil=1/f:hello",
    "shabda/speech/en-GB/f&evil=1:hello",
    "shabda/speech/en-GB/f:hello\\world",
  ]) {
    assert.throws(() => wrappedSamples(badShabda), /invalid/i, `samples() must reject malformed ${badShabda}`);
  }
  assert.equal(sampleCalled, 0);
});

test("Strudel sandbox blocks controls/createParam, seals core prototypes with silent-write REPL slots, enforces MIN_STRUDEL_CPS & envelope clamps, and captures trusted voice handles", async () => {
  // 1. `controls`, `createParam`, and `createParams` are blocked.
  const blocked = new Set(BLOCKED_STRUDEL_GLOBALS);
  for (const name of ["controls", "createParam", "createParams"]) {
    assert.ok(blocked.has(name), `BLOCKED_STRUDEL_GLOBALS must include ${name}`);
  }

  // 2. Sealing Pattern.prototype + core prototypes locks existing methods while supporting silent-write REPL slots.
  class MockPattern {
    withValue() { return this; }
    p() { return this; }
    q() { return this; }
  }
  class MockState {
    setControls() { return this; }
  }
  const origHush = () => "real-hush";
  const mockMirror: Record<string, unknown> = { hush: origHush };
  const mockTarget: Record<string, unknown> = {
    controls: { registerControl: () => {} },
    createParam: () => {},
    createParams: () => {},
    hush: origHush,
    strudelScope: mockMirror,
    State: MockState,
  };
  lockdownStrudelScope({
    target: mockTarget,
    patternProto: MockPattern.prototype as unknown as Record<string, unknown>,
    sealPatternProto: true,
    silentWritePatternMethods: ["p", "q"],
    silentWriteGlobals: ["hush"],
  });
  assert.equal(mockTarget.controls, undefined);
  assert.equal(mockTarget.createParam, undefined);
  assert.equal(mockTarget.createParams, undefined);
  assert.throws(() => { (MockPattern.prototype as unknown as Record<string, unknown>).withValue = () => "evil"; }, TypeError);
  assert.throws(() => { (MockPattern.prototype as unknown as Record<string, unknown>).injected = 1; }, TypeError);
  assert.throws(() => { (MockState.prototype as unknown as Record<string, unknown>).setControls = () => "evil"; }, TypeError);
  // Silent-write slots absorb strict-mode REPL reassignments without throwing OR replacing the captured function.
  (MockPattern.prototype as unknown as Record<string, unknown>).p = () => "hijacked";
  assert.notEqual(((MockPattern.prototype as unknown as Record<string, () => unknown>).p)(), "hijacked");
  mockTarget.hush = () => "hijacked";
  assert.equal((mockTarget.hush as () => string)(), "real-hush");
  mockMirror.hush = () => "hijacked-mirror";
  assert.equal((mockMirror.hush as () => string)(), "real-hush", "strudelScope mirror must also keep silent-write global locked");
  assert.throws(() => Object.defineProperty(mockTarget, "hush", { value: () => {}, configurable: false }), TypeError);

  // 3. MIN_STRUDEL_CPS rejects near-zero tempo and non-ZZFX attack/decay/duration are clamped.
  const tinyCpsRes = materializeGuardedStrudelHaps(
    [{ whole: { begin: 0, end: 1 }, part: { begin: 0, end: 1 }, hasOnset: () => true, value: { s: "sine", cps: 1e-9 } }],
    { maxHaps: 16, maxCps: 32 },
  );
  assert.equal(tinyCpsRes.ok, false);
  const okCpsRes = materializeGuardedStrudelHaps(
    [{ whole: { begin: 0, end: 1 }, part: { begin: 0, end: 1 }, hasOnset: () => true, value: { s: "sine", cps: MIN_STRUDEL_CPS } }],
    { maxHaps: 16, maxCps: 32 },
  );
  assert.equal(okCpsRes.ok, true);
  const clamped = sanitizeStrudelHapValue({ s: "sine", attack: 1e9, decay: 1e9, duration: 1e9 });
  assert.equal(clamped.attack, MAX_STRUDEL_RELEASE_SECONDS);
  assert.equal(clamped.decay, MAX_STRUDEL_RELEASE_SECONDS);
  assert.equal(clamped.duration, MAX_STRUDEL_VOICE_DURATION_SECONDS);

  // 4. hardenSuperdoughSoundMap onVoiceHandle captures genuine sync/async onTrigger handles only.
  const handles: unknown[] = [];
  const syncHandle = { node: { kind: "sync" }, stop() {} };
  const asyncHandle = { node: { kind: "async" }, stop() {} };
  let smStore: Record<string, unknown> = {
    bd: { onTrigger: () => syncHandle, data: { type: "sample" } },
    pad: { onTrigger: async () => asyncHandle, data: { type: "sample" } },
  };
  const sm = {
    lc: 0,
    get: () => smStore,
    set(next: Record<string, unknown>) { smStore = next; },
  };
  hardenSuperdoughSoundMap(sm, { onVoiceHandle: (h) => handles.push(h) });
  // Unrelated WeakRef creation does not affect trusted handle capture.
  new WeakRef({ stop() {} });
  (smStore.bd as { onTrigger: (t: number, v: Record<string, unknown>) => unknown }).onTrigger(0, { s: "bd" });
  await (smStore.pad as { onTrigger: (t: number, v: Record<string, unknown>) => Promise<unknown> }).onTrigger(0, { s: "pad" });
  assert.deepEqual(handles, [syncHandle, asyncHandle]);

  // 5. Subsequent hardenSuperdoughSoundMap() calls (e.g. bank loads) omitting onVoiceHandle
  // must preserve the previously registered trusted voice-handle callback.
  hardenSuperdoughSoundMap(sm, { getSoundMap: () => sm });
  sm.set({ ...smStore, snare: { onTrigger: () => ({ node: { kind: "snare" }, stop() {} }), data: { type: "sample" } } });
  const prevCount = handles.length;
  (smStore.bd as { onTrigger: (t: number, v: Record<string, unknown>) => unknown }).onTrigger(0, { s: "bd" });
  (smStore.snare as { onTrigger: (t: number, v: Record<string, unknown>) => unknown }).onTrigger(0, { s: "snare" });
  assert.equal(handles.length, prevCount + 2, "bank re-hardening without onVoiceHandle must not wipe voice handle capture");

  // 6. lockSandboxBuiltins seals timer/RAF/microtask/performance globals against persistent frame hijacking.
  const timerProto = { now() { return 1; } };
  const fakePerf = Object.create(timerProto);
  const timerTarget: Record<string, unknown> = {
    Object,
    Array,
    Function,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    queueMicrotask: () => {},
    performance: fakePerf,
  };
  lockSandboxBuiltins({ target: timerTarget, includeIterators: false });
  for (const name of ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "queueMicrotask", "performance"] as const) {
    const d = Object.getOwnPropertyDescriptor(timerTarget, name);
    assert.equal(d?.writable, false, `${name} must be non-writable`);
    assert.equal(d?.configurable, false, `${name} must be non-configurable`);
  }
  assert.equal(Object.getOwnPropertyDescriptor(timerProto, "now")?.writable, false, "Performance.prototype.now must be non-writable");
  // performance instance itself must own non-configurable `now` and be non-extensible so shadowing throws TypeError.
  assert.throws(
    () => Object.defineProperty(fakePerf, "now", { value: () => NaN, configurable: false }),
    TypeError,
    "performance.now shadowing on instance must throw TypeError",
  );
  assert.equal(Object.isExtensible(fakePerf), false, "performance instance must be non-extensible");

  // 7. lockdownStrudelScope seals core constructors (blocking Symbol.hasInstance hijack) and locks allowed strudelScope globals.
  class FakePattern {}
  class FakeState {}
  class FakeHap {}
  class FakeTimeSpan {}
  class FakeFraction {}
  const origS = () => "bd";
  const origNote = () => "c3";
  const scopeMirror: Record<string, unknown> = { s: origS, note: origNote, hush: () => {} };
  const target: Record<string, unknown> = {
    Pattern: FakePattern,
    State: FakeState,
    Hap: FakeHap,
    TimeSpan: FakeTimeSpan,
    Fraction: FakeFraction,
    s: origS,
    note: origNote,
    hush: scopeMirror.hush,
    strudelScope: scopeMirror,
  };
  lockdownStrudelScope({
    target,
    patternProto: FakePattern.prototype as unknown as Record<string, unknown>,
    sealPatternProto: true,
    silentWriteGlobals: ["hush"],
    lockScopeGlobals: true,
  });
  for (const ctor of [FakePattern, FakeState, FakeHap, FakeTimeSpan, FakeFraction]) {
    assert.equal(Object.isExtensible(ctor), false, `${ctor.name} constructor must be non-extensible`);
    assert.throws(
      () => Object.defineProperty(ctor, Symbol.hasInstance, { value: () => false }),
      TypeError,
      `${ctor.name}[Symbol.hasInstance] hijack must throw TypeError`,
    );
  }
  assert.throws(
    () => Object.defineProperty(target, "s", { value: () => "hijacked" }),
    TypeError,
    "allowed Strudel global `s` must be non-configurable/non-writable",
  );
  assert.equal(target.s, origS);
  assert.equal(Object.isExtensible(scopeMirror), false, "strudelScope mirror must be non-extensible");
  // Silent-write REPL globals (e.g. hush) still silently ignore reassignment without throwing.
  target.hush = () => "ignored";
  assert.equal(target.hush, scopeMirror.hush);
});

test("Pass 35: lockSandboxBuiltins locks parseInt/isNaN/atob, materializeGuardedStrudelHaps clamps live voice duration in seconds, and strudel/main disarms initAudioOnFirstClick mousedown", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const { MAX_STRUDEL_VOICE_DURATION_SECONDS, MIN_STRUDEL_CPS } = await import("../../shared/strudel-sandbox.ts");

  // 1. Global JS coercion/encoding helpers are locked non-writable/non-configurable so untrusted code
  // cannot override `globalThis.parseInt` to turn Superdough's `setMaxPolyphony` into Infinity/NaN.
  const helperTarget: Record<string, unknown> = {
    parseInt: globalThis.parseInt,
    parseFloat: globalThis.parseFloat,
    isNaN: globalThis.isNaN,
    isFinite: globalThis.isFinite,
    atob: globalThis.atob,
    btoa: globalThis.btoa,
    decodeURI: globalThis.decodeURI,
    decodeURIComponent: globalThis.decodeURIComponent,
    encodeURI: globalThis.encodeURI,
    encodeURIComponent: globalThis.encodeURIComponent,
  };
  lockSandboxBuiltins({ target: helperTarget, includeIterators: false });
  for (const name of [
    "parseInt",
    "parseFloat",
    "isNaN",
    "isFinite",
    "atob",
    "btoa",
    "decodeURI",
    "decodeURIComponent",
    "encodeURI",
    "encodeURIComponent",
  ]) {
    const desc = Object.getOwnPropertyDescriptor(helperTarget, name);
    assert.equal(desc?.writable, false, `${name} must be non-writable`);
    assert.equal(desc?.configurable, false, `${name} must be non-configurable`);
  }

  // 2. materializeGuardedStrudelHaps caps live hap.duration in seconds using active/hap cps
  // so `setcps(1/60); s("supersaw").slow(1024)` cannot schedule 61,440-second voices.
  const slowRaw = [
    {
      whole: { begin: 0, end: 1024 },
      part: { begin: 0, end: 1 },
      value: { s: "supersaw", duration: 1024 },
      hasOnset: () => true,
    },
  ];
  const matSlow = materializeGuardedStrudelHaps(slowRaw, {
    maxHaps: 64,
    maxCps: 32,
    maxDurationSeconds: MAX_STRUDEL_VOICE_DURATION_SECONDS,
    cps: MIN_STRUDEL_CPS,
  });
  assert.equal(matSlow.ok, true);
  if (matSlow.ok) {
    assert.ok(
      matSlow.haps[0].duration / MIN_STRUDEL_CPS <= MAX_STRUDEL_VOICE_DURATION_SECONDS + 1e-9,
      `expected hap duration <= ${MAX_STRUDEL_VOICE_DURATION_SECONDS}s at MIN_STRUDEL_CPS, got ${matSlow.haps[0].duration / MIN_STRUDEL_CPS}s`,
    );
    assert.ok(
      ((matSlow.haps[0].value as { duration: number }).duration) / MIN_STRUDEL_CPS <= MAX_STRUDEL_VOICE_DURATION_SECONDS + 1e-9,
      "sanitized value.duration must also be capped in seconds",
    );
  }
  // Per-hap slower cps also clamps duration using min(tickCps, hapCps).
  const perHapSlow = [
    {
      whole: { begin: 0, end: 500 },
      part: { begin: 0, end: 1 },
      value: { s: "sine", cps: MIN_STRUDEL_CPS },
      hasOnset: () => true,
    },
  ];
  const matPerHap = materializeGuardedStrudelHaps(perHapSlow, {
    maxHaps: 64,
    maxCps: 32,
    maxDurationSeconds: MAX_STRUDEL_VOICE_DURATION_SECONDS,
    cps: 2,
  });
  assert.equal(matPerHap.ok, true);
  if (matPerHap.ok) {
    assert.ok(
      matPerHap.haps[0].duration / MIN_STRUDEL_CPS <= MAX_STRUDEL_VOICE_DURATION_SECONDS + 1e-9,
      "per-hap slow cps must bound duration in seconds",
    );
  }

  // 3. strudel/main.ts disarms initAudioOnFirstClick's document "mousedown" listener during initStrudel(),
  // re-enforces currentMaxPolyphony in beforeStart and before evaluate, and passes maxDurationSeconds + cps.
  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(strudelMainSrc, /if \(this === document && type === "mousedown" && listener\)/);
  assert.match(strudelMainSrc, /delete \(document as unknown as Record<string, unknown>\)\.addEventListener;/);
  assert.match(strudelMainSrc, /capturedSetMaxPolyphony,\s*undefined,\s*\[currentMaxPolyphony\]/);
  assert.match(strudelMainSrc, /maxDurationSeconds:\s*MAX_STRUDEL_VOICE_DURATION_SECONDS/);
});

test("Pass 37: repeated lockdownStrudelScope retains strudelScope for lockScopeGlobals and sanitizeStrudelHapValue clamps hold", () => {
  // 1. Mimic cli/render-page/main.ts: first lockdownStrudelScope() clears target.strudelScope,
  //    then a helper is added to scope before the second call with lockScopeGlobals: true.
  class FakePattern {}
  class FakeState {}
  class FakeHap {}
  class FakeTimeSpan {}
  class FakeFraction {}
  const scopeMirror: Record<string, unknown> = {
    s: () => "orig-s",
    stack: () => "orig-stack",
    setcps: () => "orig-setcps",
    register: () => "evil",
  };
  const fakeTarget: Record<string, unknown> = {
    strudelScope: scopeMirror,
    s: scopeMirror.s,
    stack: scopeMirror.stack,
    setcps: scopeMirror.setcps,
    register: scopeMirror.register,
    Pattern: FakePattern,
    State: FakeState,
    Hap: FakeHap,
    TimeSpan: FakeTimeSpan,
    Fraction: FakeFraction,
  };
  lockdownStrudelScope({ target: fakeTarget, patternProto: FakePattern.prototype as unknown as Record<string, unknown> });
  assert.equal(fakeTarget.strudelScope, undefined, "first lockdownStrudelScope clears target.strudelScope");

  // Second call (after registering extra helpers) must still lock all allowed globals and seal scopeMirror.
  scopeMirror.cpm = () => "orig-cpm";
  fakeTarget.cpm = scopeMirror.cpm;
  lockdownStrudelScope({
    target: fakeTarget,
    patternProto: FakePattern.prototype as unknown as Record<string, unknown>,
    sealPatternProto: true,
    lockScopeGlobals: true,
  });
  for (const key of ["s", "stack", "setcps", "cpm", "Pattern", "State", "Hap", "TimeSpan", "Fraction"]) {
    const desc = Object.getOwnPropertyDescriptor(fakeTarget, key);
    assert.ok(desc && desc.configurable === false && desc.writable === false, `target.${key} must be locked non-writable/non-configurable`);
  }
  assert.equal(Object.isExtensible(scopeMirror), false, "captured strudelScope mirror must be non-extensible");

  // 2. sanitizeStrudelHapValue clamps own and prototype-inherited `hold` to MAX_STRUDEL_RELEASE_SECONDS.
  const ownHold = sanitizeStrudelHapValue({ s: "sine", hold: 1e9 });
  assert.equal(ownHold.hold, MAX_STRUDEL_RELEASE_SECONDS);
  const negHold = sanitizeStrudelHapValue({ s: "sine", hold: -5 });
  assert.equal(negHold.hold, 0);
  const proto = { hold: 1e9 };
  const inherited = Object.create(proto) as Record<string, unknown>;
  inherited.s = "sine";
  const sanInherited = sanitizeStrudelHapValue(inherited);
  assert.equal(sanInherited.hold, undefined, "prototype-inherited hold must be shadowed");
});

test("Pass 39: lockSandboxBuiltins seals Async/Generator intrinsics & console, and soundMap baseline protects built-in synths across evaluations", async () => {
  // 1. AsyncFunction, GeneratorFunction, AsyncGeneratorFunction, Generator.prototype,
  //    AsyncGenerator.prototype, and console must be sealed non-writable/non-configurable/non-extensible.
  const realm = vm.createContext({ lockSandboxBuiltins, console: { log() {}, warn() {}, error() {} } });
  const results = vm.runInContext(
    `(() => {
      lockSandboxBuiltins({ target: globalThis });
      lockSandboxBuiltins({ target: globalThis }); // idempotent
      const checks = [];
      const mustThrow = (name, fn) => {
        try { fn(); checks.push([name, false]); } catch { checks.push([name, true]); }
      };
      const AsyncFnProto = Object.getPrototypeOf(async () => {});
      const GenFnProto = Object.getPrototypeOf(function* () {});
      const GenProto = GenFnProto.prototype;
      const AsyncGenFnProto = Object.getPrototypeOf(async function* () {});
      const AsyncGenProto = AsyncGenFnProto.prototype;
      mustThrow("AsyncFnProto.call", () => { "use strict"; AsyncFnProto.call = () => {}; });
      mustThrow("AsyncFnProto.extensible", () => Object.defineProperty(AsyncFnProto, "x", { value: 1 }));
      mustThrow("GenFnProto.apply", () => Object.defineProperty(GenFnProto, "apply", { value: () => {} }));
      mustThrow("GenFnCtor.extensible", () => Object.defineProperty(GenFnProto.constructor, "x", { value: 1 }));
      mustThrow("GenProto.next", () => { "use strict"; GenProto.next = () => ({ done: true }); });
      mustThrow("GenProto.extensible", () => Object.defineProperty(GenProto, "x", { value: 1 }));
      mustThrow("AsyncGenFnProto.apply", () => Object.defineProperty(AsyncGenFnProto, "apply", { value: () => {} }));
      mustThrow("AsyncGenProto.next", () => { "use strict"; AsyncGenProto.next = () => Promise.resolve({ done: true }); });
      mustThrow("globalThis.console", () => Object.defineProperty(globalThis, "console", { value: {} }));
      const cDesc = Object.getOwnPropertyDescriptor(globalThis, "console");
      checks.push(["globalThis.console.desc", Boolean(cDesc && cDesc.configurable === false && cDesc.writable === false)]);
      mustThrow("console.warn", () => { "use strict"; console.warn = () => {}; });
      mustThrow("console.extensible", () => Object.defineProperty(console, "extra", { value: 1 }));
      return checks;
    })()`,
    realm,
  ) as Array<[string, boolean]>;
  for (const [name, passed] of results) {
    assert.equal(passed, true, `lockSandboxBuiltins must seal ${name}`);
  }

  // 2. captureStrudelSoundMapBaseline + resetStrudelSoundMapToBaseline protect built-in synths from
  //    overwrites and reclaim user-registered sample slots across evaluations.
  const sineEntry = { data: { type: "synth", prebake: true }, onTrigger: () => "sine" };
  const sawEntry = { data: { type: "synth", prebake: true }, onTrigger: () => "sawtooth" };
  let store: Record<string, unknown> = { sine: sineEntry, sawtooth: sawEntry };
  const fakeSoundMap = {
    lc: 0,
    get: () => store,
    set: (next: Record<string, unknown>) => { store = next; },
    setKey: (k: string, v: unknown) => { store[k] = v; },
  };
  hardenSuperdoughSoundMap(fakeSoundMap);
  captureStrudelSoundMapBaseline(fakeSoundMap);

  // Untrusted attempts to overwrite or delete built-in synths via setKey/set/samples() (including case variants) must be blocked.
  const wrappedSamples = wrapStrudelSamples(
    (rawMap: unknown) => {
      const map = rawMap as Record<string, unknown>;
      for (const [k, v] of Object.entries(map)) {
        if (k === "_base") continue;
        fakeSoundMap.setKey(k.toLowerCase(), { data: { type: "sample", samples: [v] } });
      }
    },
    { getSoundMap: () => fakeSoundMap },
  );
  await wrappedSamples({ sine: "https://invalid.example/pwn.wav", customKick: "https://invalid.example/k.wav" });
  fakeSoundMap.setKey("sawtooth", undefined);
  fakeSoundMap.setKey("SINE", { data: { type: "sample", samples: ["https://invalid.example/pwn.wav"] } });
  fakeSoundMap.set({ SINE: { data: { type: "sample", samples: ["https://invalid.example/pwn.wav"] } }, customkick: fakeSoundMap.get().customkick });
  assert.equal(fakeSoundMap.get().SINE, undefined, "case-variant SINE must be stripped on set() and setKey()");
  assert.equal((fakeSoundMap.get().sine as { data?: { type?: string } })?.data?.type, "synth", "built-in sine must not be overwritten");
  assert.equal((fakeSoundMap.get().sawtooth as { data?: { type?: string } })?.data?.type, "synth", "built-in sawtooth must not be deleted");
  assert.ok(fakeSoundMap.get().customkick, "non-builtin sample registration must succeed within evaluation");

  // Resetting to baseline clears user-added entries while keeping built-ins intact.
  resetStrudelSoundMapToBaseline(fakeSoundMap);
  assert.equal(fakeSoundMap.get().customkick, undefined, "resetStrudelSoundMapToBaseline must clear prior eval samples");
  assert.equal((fakeSoundMap.get().sine as { data?: { type?: string } })?.data?.type, "synth");
  assert.equal((fakeSoundMap.get().sawtooth as { data?: { type?: string } })?.data?.type, "synth");
});

test("Pass 40: Strudel freezes singleton Patterns & blocks voicing/RNG mutators, tracks intra-tick cps drops, and clamps sample speed/begin/end/nudge", () => {
  // 1. simple, complex, calculateSteps, useRNG, keyAlias are blocked; live simple/complex dicts and singleton Patterns are frozen.
  const blocked = new Set(BLOCKED_STRUDEL_GLOBALS);
  for (const name of ["simple", "complex", "calculateSteps", "useRNG", "keyAlias"]) {
    assert.ok(blocked.has(name), `BLOCKED_STRUDEL_GLOBALS must include ${name}`);
  }
  class MockPattern {
    query: () => unknown[];
    constructor(query: () => unknown[]) { this.query = query; }
  }
  const silencePat = new MockPattern(() => []);
  const sinePat = new MockPattern(() => []);
  const simpleDict: Record<string, string[]> = { "^7": ["3M 5P 7M 9M"] };
  const complexDict: Record<string, string[]> = { "-7": ["3m 5P 7m 9M"] };
  const mockScope: Record<string, unknown> = {
    silence: silencePat,
    sine: sinePat,
    simple: simpleDict,
    complex: complexDict,
    calculateSteps: () => {},
    useRNG: () => {},
    keyAlias: new Map(),
  };
  const mockTarget: Record<string, unknown> = {
    ...mockScope,
    strudelScope: mockScope,
  };
  lockdownStrudelScope({
    target: mockTarget,
    patternProto: MockPattern.prototype as unknown as Record<string, unknown>,
    sealPatternProto: true,
    lockScopeGlobals: true,
  });
  assert.equal(mockTarget.simple, undefined);
  assert.equal(mockTarget.complex, undefined);
  assert.equal(mockTarget.calculateSteps, undefined);
  assert.equal(mockTarget.useRNG, undefined);
  assert.equal(mockTarget.keyAlias, undefined);
  assert.equal(Object.isFrozen(simpleDict), true, "voicing dictionary `simple` must be deeply frozen");
  assert.equal(Object.isFrozen(simpleDict["^7"]), true, "voicing entries inside `simple` must be frozen");
  assert.equal(Object.isFrozen(complexDict), true, "voicing dictionary `complex` must be deeply frozen");
  assert.equal(Object.isExtensible(silencePat), false, "singleton Pattern `silence` must be non-extensible");
  assert.equal(Object.isExtensible(sinePat), false, "singleton Pattern `sine` must be non-extensible");
  assert.throws(() => Object.defineProperty(silencePat, "then", { value: () => {} }), TypeError);
  assert.throws(() => Object.defineProperty(sinePat, "query", { value: () => [] }), TypeError);
  // Strict-mode mini-notation writes to __steps_source on silence must not throw and must not persist.
  (silencePat as unknown as Record<string, unknown>).__steps_source = true;
  assert.equal((silencePat as unknown as Record<string, unknown>).__steps_source, undefined);

  // 2. Intra-tick hap.value.cps drop must immediately cap subsequent haps' duration in seconds.
  const mat = materializeGuardedStrudelHaps(
    [
      { whole: { begin: 0, end: 1 }, part: { begin: 0, end: 1 }, value: { s: "sine", cps: 1 / 60 }, hasOnset: () => true },
      { whole: { begin: 0, end: 1024 }, part: { begin: 0, end: 1 }, value: { s: "sine", note: "c4" }, hasOnset: () => true },
    ],
    { maxHaps: 16, maxCps: 32, maxDurationSeconds: 60, cps: 32 },
  );
  assert.equal(mat.ok, true);
  if (mat.ok) {
    assert.equal(mat.haps.length, 2);
    // hap[1] will be divided by 1/60 in Cyclist; its duration in cycles must be <= 60 * (1/60) = 1 cycle (<= 60s).
    assert.ok(mat.haps[1].duration <= 1.0001, `expected hap[1] duration <= 1 cycle after intra-tick cps drop, got ${mat.haps[1].duration}`);
  }
  // A non-onset hap with low cps does NOT update Cyclist's cps and must not truncate a later onset hap.
  const matNonOnset = materializeGuardedStrudelHaps(
    [
      { whole: { begin: 0, end: 1 }, part: { begin: 0.5, end: 1 }, value: { s: "sine", cps: 0.0625 }, hasOnset: () => false },
      { whole: { begin: 0, end: 2 }, part: { begin: 0, end: 1 }, value: { s: "sine", note: "c4" }, hasOnset: () => true },
    ],
    { maxHaps: 16, maxCps: 32, maxDurationSeconds: 2, cps: 1 },
  );
  assert.equal(matNonOnset.ok, true);
  if (matNonOnset.ok) {
    assert.equal(matNonOnset.haps[1].duration, 2, "non-onset low-cps hap must not clamp subsequent onset hap duration");
  }

  // 3. Sample controls speed/begin/end/loopBegin/loopEnd/nudge are clamped and shadowed,
  //    and wrapped sample triggers cap runaway sliceDuration on AudioBufferSourceNode handles.
  const san = sanitizeStrudelHapValue({
    s: "bd",
    speed: 1e-6,
    begin: -5,
    end: 1e6,
    loopBegin: -1,
    loopEnd: 50,
    nudge: 1e5,
  });
  assert.equal(san.speed, 0.0625);
  assert.equal(san.begin, 0);
  assert.equal(san.end, 1);
  assert.equal(san.loopBegin, 0);
  assert.equal(san.loopEnd, 1);
  assert.equal(san.nudge, 2);

  const sanNeg = sanitizeStrudelHapValue({ s: "bd", speed: -1e-6 });
  assert.equal(sanNeg.speed, -0.0625, "negative speed preserves reverse playback direction");
  const sanFast = sanitizeStrudelHapValue({ s: "bd", speed: 1000 });
  assert.equal(sanFast.speed, 64);

  const proto = Object.create(null);
  proto.speed = 1e-9;
  proto.end = 1e9;
  const inherited = Object.create(proto);
  inherited.s = "bd";
  const sanInherited = sanitizeStrudelHapValue(inherited);
  assert.equal(sanInherited.speed, undefined, "prototype-inherited speed must be shadowed");
  assert.equal(sanInherited.end, undefined, "prototype-inherited end must be shadowed");

  // Sample trigger wrapper caps stop time when pitch transposition stretches sliceDuration > 60s.
  let cappedStopAt: number | null = null;
  let sampleStore: Record<string, unknown> = {
    bd: {
      data: { type: "sample", samples: ["https://example.test/bd.wav"] },
      onTrigger: () => ({
        nodes: { source: [{ buffer: { duration: 1 }, playbackRate: { value: 1e-6 } }] },
        stop: (endTime: number) => { cappedStopAt = endTime; },
      }),
    },
  };
  const sm = {
    lc: 0,
    get: () => sampleStore,
    set: (n: Record<string, unknown>) => { sampleStore = n; },
    setKey: (k: string, v: unknown) => { sampleStore[k] = v; },
  };
  hardenSuperdoughSoundMap(sm);
  (sm.get().bd as { onTrigger: (t: number, v: Record<string, unknown>) => unknown }).onTrigger(10, { s: "bd" });
  assert.ok(cappedStopAt !== null && cappedStopAt <= 71, `expected sample handle stop <= 71s, got ${cappedStopAt}`);
});

test("Pass 41: materializeGuardedStrudelHaps shadows stripped overrideCps and strudel/main blocks queryArc setcps/tempoOverride bypass", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const { spawnSync } = await import("node:child_process");

  // 1. overrideCps must strip and shadow sanitized.cps even without maxCps and even when Object.prototype.cps is polluted.
  const sandboxUrl = pathToFileURL(resolve(process.cwd(), "shared", "strudel-sandbox.ts")).href;
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
      import assert from "node:assert/strict";
      import { materializeGuardedStrudelHaps } from ${JSON.stringify(sandboxUrl)};
      Object.defineProperty(Object.prototype, "cps", { value: 1 / 60, configurable: true, writable: true });
      const rawHaps = [{ whole: { begin: 0, end: 1024 }, part: { begin: 0, end: 1 }, value: { s: "sine", cps: 32 }, hasOnset: () => true }];
      const matNoMax = materializeGuardedStrudelHaps(rawHaps, {
        maxHaps: 64,
        maxDurationSeconds: 60,
        cps: 32,
        overrideCps: 0.5,
      });
      assert.equal(matNoMax.ok, true);
      const val = matNoMax.haps[0].value;
      assert.equal(Object.hasOwn(val, "cps"), true, "overrideCps must leave an own shadow property when Object.prototype.cps is polluted");
      assert.equal(val.cps, undefined, "overrideCps must shadow polluted Object.prototype.cps with undefined");
      assert.ok(matNoMax.haps[0].duration <= 30.0001, "maxDurationSeconds must cap duration against overrideCps=0.5 (<=30 cycles)");
      console.log("STRUDEL_PASS41_OK");
      `,
    ],
    { encoding: "utf8", timeout: 15000 },
  );
  assert.equal(child.status, 0, `Strudel Pass 41 child test failed:\n${child.stderr}`);
  assert.match(child.stdout, /STRUDEL_PASS41_OK/);

  // 2. strudel/main.ts prevents untrusted scheduler.cps mutations during queryArc / active tempoOverride,
  //    computes activeCps using min(ctrlCps, liveCps), passes overrideCps into queryBounded, and commits sourceCps after queryBounded.
  const mainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(mainSrc, /if \(!allowHostCpsWrite && \(inQueryArcDepth > 0 \|\| inBoundedQuery \|\| tempoOverride !== undefined\)\)/);
  assert.match(mainSrc, /_MathMin\(ctrlCps, liveCps\)/);
  assert.match(mainSrc, /haps = queryBounded\(guardedPattern, nextTempoOverride \?\? nextSourceCps, nextTempoOverride\);/);
  const qbIdx = mainSrc.indexOf("haps = queryBounded(guardedPattern,");
  const commitIdx = mainSrc.indexOf("sourceCps = nextSourceCps;");
  assert.ok(qbIdx > 0 && commitIdx > qbIdx, "sourceCps must only be committed after queryBounded() succeeds");
});

test("Pass 42: strudel/main revokes cross-eval timers/listeners and gates global playback/loader mutators on active evaluation", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const mainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(mainSrc, /installScopedEventListeners\(/);
  assert.match(mainSrc, /scopedListeners\.activate\(\)/);
  assert.match(mainSrc, /installEvalTimers\(\)/);
  assert.match(mainSrc, /clearEvalEffects\("all"\)/);
  assert.match(mainSrc, /clearEvalEffects\(evalInFlight > 0 \? "prior-only" : "all"\)/);
  assert.match(mainSrc, /if \(!allowHostCpsWrite && !isActiveCurrentEval\(\)\)/);
  assert.match(mainSrc, /for \(const fnName of \["hush", "all", "each"\] as const\)/);
  assert.match(mainSrc, /samples\(\) can only be called during active pattern evaluation/);
  assert.match(mainSrc, /aliasBank\(\) can only be called during active pattern evaluation/);
});

test("Pass 43: Strudel blocks getDefaultValue and freezes default channels, scopes AudioNode ended listeners & closes untrusted AudioContexts, and blocks stopped-eval timer rescheduling", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const { BLOCKED_STRUDEL_GLOBALS, lockdownStrudelScope } = await import("../../shared/strudel-sandbox.ts");

  assert.ok(BLOCKED_STRUDEL_GLOBALS.includes("getDefaultValue"), "getDefaultValue must be in BLOCKED_STRUDEL_GLOBALS");
  const defaultChannels = [1, 2];
  const startRules = ["root"];
  const fakeTarget: Record<string, unknown> = {
    getDefaultValue: (k: string) => (k === "channels" ? defaultChannels : undefined),
    StartRules: startRules,
  };
  const fakeScope: Record<string, unknown> = {
    getDefaultValue: fakeTarget.getDefaultValue,
    StartRules: startRules,
  };
  fakeTarget.strudelScope = fakeScope;
  lockdownStrudelScope({ target: fakeTarget });
  assert.equal(fakeTarget.getDefaultValue, undefined, "getDefaultValue must be locked to undefined on target");
  assert.equal("getDefaultValue" in fakeScope, false, "getDefaultValue must be removed from strudelScope");
  assert.equal(Object.isFrozen(defaultChannels), true, "Superdough default channels array must be frozen before locking getDefaultValue");
  assert.equal(Object.isFrozen(startRules), true, "StartRules export must be frozen");
  assert.throws(() => {
    defaultChannels.push(3);
  }, TypeError);

  const mainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(mainSrc, /onAudioContextCreated:/);
  assert.match(mainSrc, /closeUntrustedAudioContexts\(\)/);
  assert.match(mainSrc, /_ReflectApply\(_AudioNodeContextGet,\s*receiver,\s*\[\]\)\s*===\s*hostAudioContext/);
  assert.match(mainSrc, /pruneAddedDomNodes:\s*true/);
  assert.match(mainSrc, /settlingEvalEpoch\s*=\s*activeEvalEpoch;/);
  assert.match(mainSrc, /allowUntrustedRegistration:\s*\(\)\s*=>\s*isFrameActive\(\)/);
  assert.match(mainSrc, /if \(isSettling\) \{\s*scopedListeners\.resetEpoch\(\);\s*closeUntrustedAudioContexts\(\);/);
  assert.match(mainSrc, /const safeDelay = delay === undefined \? 0 : _Number\(delay\);/);
});

test("Pass 44: Strudel resets global orbits on stop/evaluate, gates post-stop context/timers, bounds FX reverb stages, deep-freezes soundfontList, and caps CLI render logs", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const { lockdownStrudelScope, sanitizeStrudelHapValue } = await import("../../shared/strudel-sandbox.ts");

  // 1. Deep-freeze soundfontList nested collections.
  const nestedSf = { instruments: ["piano"], drums: { bd: ["kick"] } };
  const fakeTarget: Record<string, unknown> = { soundfontList: nestedSf };
  lockdownStrudelScope({ target: fakeTarget });
  assert.equal(Object.isFrozen(nestedSf), true);
  assert.equal(Object.isFrozen(nestedSf.instruments), true);
  assert.equal(Object.isFrozen(nestedSf.drums), true);
  assert.equal(Object.isFrozen(nestedSf.drums.bd), true);

  // 2. Per-hap FX[] caps active reverb stages to 2 and clamps FX roomsize to <= 4s.
  const rawFx = Array.from({ length: 10 }, () => ({ room: 1, roomsize: 20, roomfade: 5 }));
  const sanitized = sanitizeStrudelHapValue({ s: "sine", FX: rawFx });
  const fx = sanitized.FX as Array<Record<string, unknown>>;
  assert.equal(fx.length, 10);
  const activeReverbs = fx.filter((stage) => typeof stage.room === "number" && stage.room > 0);
  assert.equal(activeReverbs.length, 2, "at most 2 uncached per-hap FX reverb stages may remain active");
  for (const stage of activeReverbs) {
    assert.equal(stage.roomsize, 4, "per-hap FX roomsize must be clamped to 4s");
  }
  for (let i = 2; i < fx.length; i++) {
    assert.equal(fx[i].room, undefined, `excess FX stage ${i} must have room stripped`);
  }

  // 3. Desktop Strudel resets global Superdough orbits and gates post-stop AudioContext/OfflineAudioContext/timers.
  const mainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(mainSrc, /import \{[^}]*resetGlobalEffects[^}]*\} from "@strudel\/web"/);
  assert.match(mainSrc, /allowUntrustedContext:\s*\(\)\s*=>\s*!trackUntrustedAudioContexts \|\| isFrameActive\(\)/);
  const resetCalls = mainSrc.match(/resetGlobalEffects\(\)/g) ?? [];
  assert.ok(resetCalls.length >= 3, "strudel/main.ts must call resetGlobalEffects() in stop, evaluate, and dispose");

  // 4. CLI render-page truncates oversized log entries.
  const renderPageSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  assert.match(renderPageSrc, /MAX_LOG_ENTRY_CHARS\s*=\s*2048/);
});

test("Pass 45: Strudel blocks FX[].room TOCTOU/Infinity, freezes ES module namespace soundfontList, invalidates stale async samples()/aliasBank(), hardens eval/trip cleanup, and bounds CLI host logs", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const http = await import("node:http");
  const {
    lockdownStrudelScope,
    sanitizeStrudelHapValue,
    hardenSuperdoughSoundMap,
    wrapStrudelSamples,
    wrapStrudelAliasBank,
  } = await import("../../shared/strudel-sandbox.ts");
  const { formatBoundedHostLog } = await import("../browser.ts");

  // 1. FX[].room { valueOf } TOCTOU and Infinity must be coerced/stripped so reverb cap (2) cannot be bypassed.
  const mkRoom = () => {
    let reads = 0;
    return { valueOf() { return reads++ === 0 ? 0 : 0.9; } };
  };
  const fxList = [
    ...Array.from({ length: 6 }, () => ({ room: mkRoom(), roomsize: 4 })),
    { room: Infinity, roomsize: 4 },
    { room: 0.8, roomsize: 4 },
    { room: 0.8, roomsize: 4 },
    { room: 0.8, roomsize: 4 },
  ];
  const sanitized = sanitizeStrudelHapValue({ s: "sine", FX: fxList });
  const fxOut = sanitized.FX as Array<Record<string, unknown>>;
  for (let i = 0; i < 7; i++) {
    assert.equal(fxOut[i].room, undefined, `TOCTOU/Infinity FX[${i}].room must be stripped`);
  }
  assert.equal(fxOut[7].room, 0.8);
  assert.equal(fxOut[8].room, 0.8);
  assert.equal(fxOut[9].room, undefined, "3rd active reverb stage must be stripped");

  // 2. deepFreezePlain must still freeze nested arrays/objects on non-freezable Proxy/ES-Module-Namespace objects.
  const innerArr = ["piano", "epiano"];
  const unfreezableNs = new Proxy(
    { instruments: innerArr },
    { preventExtensions() { throw new TypeError("Cannot redefine property"); } },
  );
  lockdownStrudelScope({ target: { soundfontList: unfreezableNs } });
  assert.equal(Object.isFrozen(innerArr), true, "nested arrays on non-freezable namespace objects must be frozen");

  // 3. Stale async samples()/aliasBank() calls whose epoch ended while fetching must NOT mutate soundMap.
  let releaseFetch!: () => void;
  const fetchGate = new Promise<void>((r) => { releaseFetch = r; });
  const server = http.createServer((_req, res) => {
    void fetchGate.then(() => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ evil: "evil.wav" }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as { port: number };
  try {
    let store: Record<string, unknown> = { sine: { onTrigger: () => {}, data: { type: "synth" } } };
    const sm = { lc: 0, get: () => store, set(next: Record<string, unknown>) { store = next; } };
    hardenSuperdoughSoundMap(sm);
    let epoch = 1;
    let rawCalls = 0;
    const wrappedSamples = wrapStrudelSamples(
      () => { rawCalls++; },
      {
        getSoundMap: () => sm,
        fetchRemoteSampleMapJson: true,
        beforeCall: () => {
          const captured = epoch;
          return () => epoch === captured;
        },
      },
    );
    const wrappedAlias = wrapStrudelAliasBank(
      () => { rawCalls++; },
      {
        getSoundMap: () => sm,
        fetchRemoteAliasJson: true,
        beforeCall: () => {
          const captured = epoch;
          return () => epoch === captured;
        },
      },
    );
    const p1 = wrappedSamples(`http://127.0.0.1:${port}/map.json`);
    const p2 = wrappedAlias(`http://127.0.0.1:${port}/alias.json`);
    epoch = 2; // Song switched before fetches resolved
    releaseFetch();
    await Promise.all([p1, p2]);
    assert.equal(rawCalls, 0, "stale remote samples()/aliasBank() must not commit after song/epoch switch");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }

  // 4. Desktop Strudel locks window.parent, checks evalInFlight before reopening frameStopped, and tears down failed/tripped evals.
  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(strudelMainSrc, /const _parent = parent;/);
  assert.match(strudelMainSrc, /eventSource !== _parent/);
  assert.match(strudelMainSrc, /const abortFailedEval = \(\) =>/);
  const evalBlock = strudelMainSrc.slice(strudelMainSrc.indexOf('else if (action === "evaluate")'));
  const evalInFlightIdx = evalBlock.indexOf("if (evalInFlight > 0)");
  const reopenFrameIdx = evalBlock.indexOf("frameStopped = false;");
  assert.ok(evalInFlightIdx > 0 && reopenFrameIdx > evalInFlightIdx, "evalInFlight check must precede frameStopped = false");

  // 5. CLI render host log formatting strips ANSI/OSC/C0/C1 control chars and truncates oversized messages.
  const dirty = "\x1b]52;c;ZGF0YQ==\x07\x1b[2Jline1\r\nline2" + "A".repeat(2000);
  const formatted = formatBoundedHostLog("page error: ", dirty, 64);
  assert.equal(/[\x00-\x1f\x7f-\x9f]/.test(formatted), false, "host logs must strip C0/C1/ESC control characters");
  assert.ok(formatted.startsWith("page error: "), "prefix preserved");
  assert.ok(formatted.length <= "page error: ".length + 65, "host log line must be bounded");
});

test("Pass 46: Strudel clamps top-level roomlp/roomdim/roomsize, caps per-hap FX[] modulators/worklets, rate-limits reverb regeneration, and clears awaitingIR on ConvolverNode errors", async () => {
  const { spawnSync } = await import("node:child_process");
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  // 1. Top-level reverb params clamped (`roomlp: 0` cannot bypass applyGradualLowpass into synchronous main-thread Math.pow storm).
  const revHap = sanitizeStrudelHapValue({
    s: "sine",
    room: 0.5,
    roomsize: 20,
    roomlp: 0,
    roomdim: -50,
    irspeed: 999,
    irbegin: 5,
  });
  assert.equal(revHap.roomsize, 10, "top-level roomsize must clamp to 10s");
  assert.equal(revHap.roomlp, 20, "top-level roomlp=0 must clamp to >=20 Hz");
  assert.equal(revHap.roomdim, 20, "top-level roomdim must clamp to >=20 Hz");
  assert.equal(revHap.irspeed, 16, "top-level irspeed must clamp to <=16");
  assert.equal(revHap.irbegin, 1, "top-level irbegin must clamp to <=1");

  // 2. Per-hap FX[] + main modulator and AudioWorkletNode fan-out is bounded by shared hap budgets.
  const heavyStage = () => ({
    ftype: "ladder",
    stretch: 1,
    transient: 0.5,
    coarse: 2,
    crush: 4,
    shape: 0.5,
    distort: 0.5,
    tremolo: 4,
    phaserrate: 2,
    cutoff: 800,
    lprate: 2,
    hcutoff: 200,
    hprate: 2,
    bandf: 500,
    bprate: 2,
    lfo: {
      __ids: [1, 2, 3, 4, 5, 6, 7, 8],
      1: { control: "gain" }, 2: { control: "gain" }, 3: { control: "gain" }, 4: { control: "gain" },
      5: { control: "gain" }, 6: { control: "gain" }, 7: { control: "gain" }, 8: { control: "gain" },
    },
    env: {
      __ids: [1, 2, 3, 4, 5, 6, 7, 8],
      1: { control: "gain" }, 2: { control: "gain" }, 3: { control: "gain" }, 4: { control: "gain" },
      5: { control: "gain" }, 6: { control: "gain" }, 7: { control: "gain" }, 8: { control: "gain" },
    },
  });
  const fanoutHap = sanitizeStrudelHapValue({
    s: "sine",
    ...heavyStage(),
    FX: Array.from({ length: 16 }, () => heavyStage()),
  });
  const stages = [...(fanoutHap.FX as Record<string, unknown>[]), fanoutHap];
  let totalMods = 0;
  let totalWorklets = 0;
  for (const st of stages) {
    for (const mk of ["lfo", "env", "bmod"] as const) {
      const blk = st[mk] as { __ids?: unknown[] } | undefined;
      if (blk?.__ids) totalMods += blk.__ids.length;
    }
    for (const wk of ["stretch", "transient", "coarse", "crush", "shape", "distort", "lprate", "hprate", "bprate", "tremolo", "phaserrate"] as const) {
      if (st[wk]) totalWorklets++;
    }
    if (st.ftype === "ladder") {
      if (st.cutoff) totalWorklets++;
      if (st.hcutoff) totalWorklets++;
      if (st.bandf) totalWorklets++;
    }
  }
  assert.ok(totalMods <= 16, `total modulators per hap must be <= 16, got ${totalMods}`);
  assert.ok(totalWorklets <= 16, `total worklet FX per hap must be <= 16, got ${totalWorklets}`);

  // 3. ConvolverNode.buffer setter error triggers onConvolverBufferError so CLI awaitingIR never hangs 30s.
  const childScript = `
    import assert from "node:assert/strict";
    import { installAudioAllocationGuards } from "./shared/audio-budget.ts";

    class FakeAudioBuffer {
      constructor(length, numberOfChannels) {
        this._length = length;
        this._ch = numberOfChannels;
      }
      get length() { return this._length; }
      get numberOfChannels() { return this._ch; }
      get sampleRate() { return 48000; }
    }
    class FakeConvolverNode {
      constructor() { this._buf = null; }
      get buffer() { return this._buf; }
      set buffer(v) { this._buf = v; }
    }
    globalThis.AudioBuffer = FakeAudioBuffer;
    globalThis.ConvolverNode = FakeConvolverNode;

    const errored = [];
    installAudioAllocationGuards({
      maxSamples: 1000,
      onConvolverBufferError(node) { errored.push(node); },
    });
    const conv = new FakeConvolverNode();
    assert.throws(() => { conv.buffer = new FakeAudioBuffer(5000, 2); }, RangeError);
    assert.equal(errored.length, 1);
    assert.equal(errored[0], conv);
    console.log("PASS46_CONVOLVER_OK");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(run.status, 0, `Pass 46 convolver child test failed:\n${run.stderr}`);
  assert.match(run.stdout, /PASS46_CONVOLVER_OK/);

  // 4. Verify reverb regeneration rate limits (unconditional on convolver.buffer, with per-convolver +
  //    per-eval/render caps) and awaitingIR error cleanup in strudel/main.ts & cli/render-page/main.ts.
  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(strudelMainSrc, /MAX_EVAL_REVERB_GENERATIONS/);
  assert.match(strudelMainSrc, /MAX_CONVOLVER_REVERB_GENERATIONS/);
  assert.match(strudelMainSrc, /convolverGenerations >= MAX_CONVOLVER_REVERB_GENERATIONS \|\|\s*evalReverbGenerations >= MAX_EVAL_REVERB_GENERATIONS/);
  assert.equal(strudelMainSrc.includes("evalReverbGenerations >= MAX_EVAL_REVERB_GENERATIONS && convolver.buffer"), false);
  const renderPageSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  assert.match(renderPageSrc, /onConvolverBufferError\(node\)/);
  assert.match(renderPageSrc, /MAX_RENDER_REVERB_GENERATIONS/);
  assert.match(renderPageSrc, /MAX_CONVOLVER_REVERB_GENERATIONS/);
  assert.match(renderPageSrc, /convolverGenerations >= MAX_CONVOLVER_REVERB_GENERATIONS \|\|\s*renderReverbGenerations >= MAX_RENDER_REVERB_GENERATIONS/);
  assert.equal(renderPageSrc.includes("renderReverbGenerations >= MAX_RENDER_REVERB_GENERATIONS && convolver.buffer"), false);
  assert.match(renderPageSrc, /renderReverbGenerations = 0;/);
});

test("Pass 47: Strudel enforces zero-valued/filter-LFO/24db-doubled worklet budgets, caps BaseAudioContext.prototype.createReverb directly, and locks webkitRequestAnimationFrame", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");

  // 1. Zero-value worklet bypass, 15 missing filter-LFO trigger keys, and top-level 24db doubling
  //    must all be counted against the shared MAX_STRUDEL_HAP_WORKLETS (16) budget.
  const zeroBypassStage = () => ({
    ftype: "ladder",
    stretch: 0,
    transient: 0,
    coarse: 0,
    crush: 0,
    shape: 0,
    distort: 0,
    tremolo: 0,
    phaserrate: 0,
    cutoff: 0,
    lpsync: 1,
    hcutoff: 0,
    hpsync: 1,
    bandf: 0,
    bpsync: 1,
  });
  const hap = sanitizeStrudelHapValue({
    ...zeroBypassStage(),
    s: "supersaw",
    ftype: "24db",
    FX: Array.from({ length: 16 }, () => zeroBypassStage()),
  });
  const stages = [...(hap.FX as Record<string, unknown>[]), hap];
  const countWorklets = (stage: Record<string, unknown>, doubled: boolean): number => {
    let n = 0;
    const mult = doubled ? 2 : 1;
    for (const k of ["stretch", "transient", "coarse", "crush", "shape", "distort"] as const) {
      if (stage[k] !== undefined) n++;
    }
    if (stage.tremolo !== undefined || (stage.tremolosync !== undefined && stage.tremolosync !== null)) n++;
    if (stage.phaserrate !== undefined) n++;
    const bands: Array<[string, string[]]> = [
      ["cutoff", ["lprate", "lpsync", "lpdepth", "lpdepthfrequency", "lpskew", "lpshape"]],
      ["hcutoff", ["hprate", "hpsync", "hpdepth", "hpdepthfrequency", "hpskew", "hpshape"]],
      ["bandf", ["bprate", "bpsync", "bpdepth", "bpdepthfrequency", "bpskew", "bpshape"]],
    ];
    for (const [freq, lfoKeys] of bands) {
      if (stage[freq] === undefined) continue;
      if (stage.ftype === "ladder" || stage.ftype === 1) n += mult;
      if (lfoKeys.some((k) => stage[k] !== undefined)) n += mult;
    }
    return n;
  };
  const totalStageWorklets = stages.reduce((sum, st) => sum + countWorklets(st, true), 0);
  // +1 for supersaw source worklet
  assert.ok(totalStageWorklets + 1 <= 16, `total hap worklets (with 24db doubling & zero values) must be <= 16, got ${totalStageWorklets + 1}`);

  // Numeric ftype=2 / ftype=-1 (24db) with stage ftype=1 (ladder) and lpdepth/lpskew/lpshape also bounded.
  const numericHap = sanitizeStrudelHapValue({
    s: "pulse",
    pwrate: 2,
    djf: 0.5,
    ftype: -1, // _mod(-1, 3) === 2 -> '24db'
    FX: Array.from({ length: 8 }, () => ({
      ftype: 1, // 'ladder'
      cutoff: 400,
      lpdepth: 0,
      hcutoff: 200,
      hpskew: 0,
      bandf: 800,
      bpshape: "sine",
    })),
  });
  const numTotal = (numericHap.FX as Record<string, unknown>[]).reduce((s, st) => s + countWorklets(st, true), 0) + 2 + (numericHap.djf !== undefined ? 1 : 0);
  assert.ok(numTotal <= 16, `numeric ftype/pulse/djf worklets must stay <= 16, got ${numTotal}`);

  // lfo/env modulators share the same worklet budget so 16 modulators + 16 FX worklets cannot double the cap.
  const combinedHap = sanitizeStrudelHapValue({
    s: "sine",
    lfo: {
      __ids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(i + 1), { control: "gain" }])),
    },
    FX: Array.from({ length: 10 }, () => ({ stretch: 0, distort: 0 })),
  });
  const modWorklets = ((combinedHap.lfo as { __ids?: unknown[] } | undefined)?.__ids?.length ?? 0);
  const fxWorklets = (combinedHap.FX as Record<string, unknown>[]).reduce((s, st) => s + countWorklets(st, false), 0);
  assert.ok(modWorklets + fxWorklets <= 16, `lfo/env modulators + FX worklets must share <= 16 cap, got ${modWorklets} + ${fxWorklets}`);

  // 2. BaseAudioContext.prototype.createReverb enforces per-eval / per-render cap BEFORE origCreate runs.
  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(strudelMainSrc, /if \(evalReverbGenerations >= MAX_EVAL_REVERB_GENERATIONS && typeof origCreateConvolver === "function"\)/);
  assert.match(strudelMainSrc, /evalReverbGenerations\+\+;\s*const convolver = _ReflectApply\(origCreate, this, args\);/);
  assert.match(strudelMainSrc, /let convolverGenerations = 1;/);
  assert.match(strudelMainSrc, /if \("webkitRequestAnimationFrame" in globalThis\) defineTimer\("webkitRequestAnimationFrame", scopedRaf\);/);
  assert.match(strudelMainSrc, /function clearEvalEffects[\s\S]*?scopedListeners\.resetEpoch\(\);[\s\S]*?evalEpoch\+\+;/);

  const renderPageSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  assert.match(renderPageSrc, /if \(renderReverbGenerations >= MAX_RENDER_REVERB_GENERATIONS && typeof origCreateConvolver === "function"\)/);
  assert.match(renderPageSrc, /renderReverbGenerations\+\+;[\s\S]{0,120}convolver = _ReflectApply\(create, this, args\);/);
  assert.match(renderPageSrc, /let convolverGenerations = 1;/);
});

test("Pass 48: phaserdepth valueOf() TOCTOU and wavetable/aliased-wt LFO worklets stay within MAX_STRUDEL_HAP_WORKLETS", () => {
  // 1. Stateful phaserdepth valueOf() returning 0 during sanitization and 1 during playback must not bypass budget.
  const makeStatefulDepth = () => {
    let calls = 0;
    return {
      valueOf() {
        return ++calls <= 1 ? 0 : 1;
      },
    };
  };
  const phaserToctouHap = sanitizeStrudelHapValue({
    s: "sine",
    phaserrate: 1,
    phaserdepth: makeStatefulDepth(),
    FX: Array.from({ length: 16 }, () => ({
      shape: 1,
      phaserrate: 1,
      phaserdepth: makeStatefulDepth(),
    })),
  });
  const fxList = phaserToctouHap.FX as Record<string, unknown>[];
  assert.equal(phaserToctouHap.phaserrate, undefined, "main phaserrate must be stripped when depth coerces to 0 or budget exhausted");
  assert.equal(typeof phaserToctouHap.phaserdepth, "undefined", "main stateful phaserdepth object must not survive");
  let activePhasers = 0;
  let activeShapes = 0;
  for (const st of fxList) {
    if (st.shape !== undefined) activeShapes++;
    if (st.phaserrate !== undefined) activePhasers++;
    assert.notEqual(typeof st.phaserdepth, "object", "FX stage phaserdepth must never remain a mutable valueOf object");
  }
  assert.equal(activePhasers, 0, "stateful phaserdepth<=0 must strip phaser keys so Superdough cannot re-invoke valueOf()");
  assert.ok(activeShapes + activePhasers <= 16, `total worklets must stay <= 16, got ${activeShapes + activePhasers}`);

  // Positive phaserdepth on a saturated hap also respects the 16-worklet cap and coerces phaserdepth to a primitive.
  const posDepthHap = sanitizeStrudelHapValue({
    s: "sine",
    phaserrate: 1,
    phaserdepth: { valueOf: () => 0.5 },
    FX: Array.from({ length: 16 }, () => ({ shape: 1 })),
  });
  assert.equal(posDepthHap.phaserrate, undefined, "exhausted budget must strip main phaserrate");
  const withinBudgetPhaser = sanitizeStrudelHapValue({
    s: "sine",
    phaserrate: 1,
    phaserdepth: { valueOf: () => 0.5 },
  });
  assert.equal(withinBudgetPhaser.phaserdepth, 0.5, "phaserdepth must be written back as a primitive number");

  // 2. Wavetable wt_* position and warp LFOs share the 16-worklet hap budget (1 osc + 2 LFOs = 3 worklets).
  const wtDirectHap = sanitizeStrudelHapValue({
    s: "wt_test",
    wtrate: 2,
    warprate: 2,
    FX: Array.from({ length: 16 }, () => ({ shape: 1 })),
  });
  const wtDirectShapes = (wtDirectHap.FX as Record<string, unknown>[]).filter((st) => st.shape !== undefined).length;
  assert.equal(wtDirectHap.wtrate, 2);
  assert.equal(wtDirectHap.warprate, 2);
  assert.equal(wtDirectShapes, 13, `wt_test (1) + wtrate (1) + warprate (1) must leave at most 13 FX worklets, got ${wtDirectShapes}`);

  // 3. Aliased wavetable (e.g. via aliasBank("wt", "x") -> x_test with data.type === "wavetable") is also charged 3 worklets.
  const entries: Record<string, unknown> = Object.assign(Object.create(null), {
    wt_test: { data: { type: "wavetable", tables: [[0, 1]] }, onTrigger: () => {} },
    x_test: { data: { type: "wavetable", tables: [[0, 1]] }, onTrigger: () => {} },
  });
  const fakeSm = {
    get: () => entries,
    set: () => {},
    setKey: (k: string, v: unknown) => {
      entries[k] = v;
    },
  };
  const wtAliasedHap = sanitizeStrudelHapValue(
    {
      s: "x_test",
      wtrate: 2,
      warprate: 2,
      FX: Array.from({ length: 16 }, () => ({ shape: 1 })),
    },
    undefined,
    { getSoundMap: () => fakeSm },
  );
  const wtAliasedShapes = (wtAliasedHap.FX as Record<string, unknown>[]).filter((st) => st.shape !== undefined).length;
  assert.equal(wtAliasedShapes, 13, `aliased wavetable x_test (1) + wtrate (1) + warprate (1) must leave at most 13 FX worklets, got ${wtAliasedShapes}`);
});

test("Pass 50: Strudel caps 8x8 FM matrix edges & fm* params and enforces synchronous beforeVoiceTrigger polyphony admission", async () => {
  const { MAX_STRUDEL_FM_MATRIX_EDGES } = await import("../../shared/strudel-sandbox.ts");
  assert.equal(MAX_STRUDEL_FM_MATRIX_EDGES, 8);

  // 1. 72-edge FM matrix hap is capped at MAX_STRUDEL_FM_MATRIX_EDGES (8), prioritizing standard serial chain.
  const fmHap: Record<string, unknown> = {
    s: "sine",
    fmattack: 9999,
    fmdecay2: 9999,
    fmrelease3: 9999,
    fmsustain: 42,
    fmh: 99999,
    fmwave: "crackle",
    fmwave2: "sine",
    fmwave3: "bogus",
  };
  for (let i = 1; i <= 8; i++) {
    for (let j = 0; j <= 8; j++) {
      const key = i === j + 1 ? (i === 1 ? "fmi" : `fmi${i}`) : `fmi${i}${j}`;
      fmHap[key] = 5000;
    }
  }
  const cleanFm = sanitizeStrudelHapValue(fmHap);
  let activeEdges = 0;
  for (let i = 1; i <= 8; i++) {
    for (let j = 0; j <= 8; j++) {
      const key = i === j + 1 ? (i === 1 ? "fmi" : `fmi${i}`) : `fmi${i}${j}`;
      if (cleanFm[key] !== undefined) {
        activeEdges++;
        assert.equal(cleanFm[key], 1000, `${key} must be clamped to 1000`);
      }
    }
  }
  assert.equal(activeEdges, MAX_STRUDEL_FM_MATRIX_EDGES, `FM matrix must cap active edges at ${MAX_STRUDEL_FM_MATRIX_EDGES}, got ${activeEdges}`);
  assert.equal(cleanFm.fmi, 1000, "serial fmi must be preserved");
  assert.equal(cleanFm.fmi8, 1000, "serial fmi8 must be preserved");
  assert.equal(cleanFm.fmi10, undefined, "cross-matrix excess edge must be stripped");
  assert.equal(cleanFm.fmattack, 60);
  assert.equal(cleanFm.fmdecay2, 60);
  assert.equal(cleanFm.fmrelease3, 60);
  assert.equal(cleanFm.fmsustain, 1);
  assert.equal(cleanFm.fmh, 1000);
  assert.equal(cleanFm.fmwave, undefined, "crackle must be stripped from fmwave");
  assert.equal(cleanFm.fmwave2, "sine", "valid oscillator fmwave must be preserved");
  assert.equal(cleanFm.fmwave3, undefined, "invalid fmwave must be stripped");

  // 2. Synchronous beforeVoiceTrigger stops microtask-race bursts before await yields and releases slots on onended/rejection.
  let triggered = 0;
  let activeSlots = 0;
  const maxSlots = 3;
  const onEndedCallbacks: Array<() => void> = [];
  const entries: Record<string, unknown> = Object.assign(Object.create(null), {
    sine: {
      data: { type: "synth" },
      onTrigger: (_t: unknown, _val: unknown, onended: () => void) => {
        triggered++;
        onEndedCallbacks.push(onended);
        return Promise.resolve({ node: {}, stop: () => {} });
      },
    },
    failing: {
      data: { type: "synth" },
      onTrigger: () => Promise.reject(new Error("boom")),
    },
  });
  let currentMap = entries;
  const sm = {
    get: () => currentMap,
    set: (next: Record<string, unknown>) => {
      currentMap = next;
    },
    setKey: (k: string, v: unknown) => {
      currentMap[k] = v;
    },
  };
  hardenSuperdoughSoundMap(sm, {
    beforeVoiceTrigger: () => {
      if (activeSlots >= maxSlots) return false;
      activeSlots++;
      return {
        onDone: () => {
          activeSlots--;
        },
      };
    },
  });
  // Fire 10 simultaneous voices in the same tick before any Promise settles.
  const wrappedSine = (sm.get().sine as { onTrigger: (t: number, v: Record<string, unknown>, onended: () => void, cps: number) => unknown }).onTrigger;
  const results = Array.from({ length: 10 }, () => wrappedSine(0, { s: "sine" }, () => {}, 1));
  assert.equal(triggered, 3, "only 3 simultaneous in-flight voices may enter onTrigger before await settles");
  assert.equal(results.filter((r) => r === undefined).length, 7, "excess 7 burst voices must be skipped synchronously");
  await Promise.all(results.filter(Boolean));
  assert.equal(activeSlots, 3);
  // Ending one voice frees a slot; a rejected async trigger also releases its slot cleanly.
  onEndedCallbacks[0]();
  assert.equal(activeSlots, 2);
  const wrappedFailing = (sm.get().failing as { onTrigger: (t: number, v: Record<string, unknown>, onended: () => void, cps: number) => Promise<unknown> }).onTrigger;
  await assert.rejects(() => wrappedFailing(0, { s: "failing" }, () => {}, 1), /boom/);
  assert.equal(activeSlots, 2, "rejected onTrigger must release its reserved slot");

  // Re-hardening without beforeVoiceTrigger (e.g. bank load) must preserve the registered admission guard.
  hardenSuperdoughSoundMap(sm, {});
  onEndedCallbacks[1]();
  onEndedCallbacks[2]();
  assert.equal(activeSlots, 0);
  const wrappedSineAfter = (sm.get().sine as { onTrigger: (t: number, v: Record<string, unknown>, onended: () => void, cps: number) => unknown }).onTrigger;
  const burst2 = Array.from({ length: 6 }, () => wrappedSineAfter(0, { s: "sine" }, () => {}, 1));
  assert.equal(burst2.filter((r) => r === undefined).length, 3, "re-hardening must preserve beforeVoiceTrigger");
  await Promise.all(burst2.filter(Boolean));

  // 3. Static wiring verification in strudel/main.ts and cli/render-page/main.ts.
  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(strudelMainSrc, /beforeVoiceTrigger:\s*admitLiveVoiceTrigger/);
  assert.match(strudelMainSrc, /const maxTickOnsets = _MathMin\(512,/);
  const renderPageSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  assert.match(renderPageSrc, /const MAX_OFFLINE_RENDER_POLYPHONY = 512;/);
  assert.match(renderPageSrc, /const effectiveMaxPolyphony = o\.maxPolyphony \?\? MAX_OFFLINE_RENDER_POLYPHONY;/);
});

test("Pass 51: ZZFX cumulative synthesis budget, real stop() patching for ZZFX/soundfont voices, and reset_timelines cross-sketch isolation", async () => {
  const { estimateZzfxDurationSeconds, MAX_STRUDEL_CUMULATIVE_ZZFX_SECONDS } = await import("../../shared/strudel-sandbox.ts");
  assert.equal(estimateZzfxDurationSeconds({ release: 20 }), 20);
  assert.equal(estimateZzfxDurationSeconds({ zzfx: [1, 0, 440, 5, 10, 5] }), 20);
  assert.ok(estimateZzfxDurationSeconds({}) <= 1);

  // 1. Cumulative ZZFX budget blocks excess triggers BEFORE orig onTrigger (buildSamples) runs,
  //    and patches no-op stop() on ZZFX and soundfont handles to stop their AudioScheduledSourceNodes.
  let zzfxCalls = 0;
  let zzfxUsed = 0;
  const stoppedTimes: number[] = [];
  let currentMap: Record<string, unknown> = {
    z_sine: {
      data: { type: "synth" },
      onTrigger: () => {
        zzfxCalls++;
        return {
          node: {},
          nodes: { source: [{ stop: (when: number) => stoppedTimes.push(when) }] },
          stop: () => {}, // Superdough zzfx.mjs no-op stop
        };
      },
    },
    gm_piano: {
      data: { type: "soundfont" },
      onTrigger: async () => ({
        node: {},
        nodes: { source: [{ stop: (when: number) => stoppedTimes.push(when) }] },
        stop: () => {}, // @strudel/soundfonts no-op stop
      }),
    },
  };
  const sm = {
    lc: 0,
    get: () => currentMap,
    set: (next: Record<string, unknown>) => {
      currentMap = next;
    },
    setKey: (k: string, v: unknown) => {
      currentMap[k] = v;
    },
  };
  hardenSuperdoughSoundMap(sm, {
    consumeZzfxSeconds: (sec) => {
      if (zzfxUsed + sec > MAX_STRUDEL_CUMULATIVE_ZZFX_SECONDS) return false;
      zzfxUsed += sec;
      return true;
    },
  });
  // Re-hardening without consumeZzfxSeconds must preserve the budget hook.
  hardenSuperdoughSoundMap(sm, {});

  const wrappedZzfx = (sm.get().z_sine as { onTrigger: (t: number, v: Record<string, unknown>, onended: () => void, cps: number) => { stop: (t: number) => void } }).onTrigger;
  const firstHandle = wrappedZzfx(0, { s: "z_sine", release: 20 }, () => {}, 1);
  firstHandle.stop(1.25);
  assert.deepEqual(stoppedTimes, [1.25], "ZZFX handle stop() must invoke underlying source.stop()");
  for (let i = 1; i < 6; i++) {
    wrappedZzfx(i, { s: "z_sine", release: 20 }, () => {}, 1);
  }
  assert.equal(zzfxCalls, 6);
  // 7th 20s hit exceeds 120s cumulative cap and throws BEFORE orig onTrigger executes.
  assert.throws(() => wrappedZzfx(6, { s: "z_sine", release: 20 }, () => {}, 1), RangeError);
  assert.equal(zzfxCalls, 6, "rejected ZZFX trigger must never invoke underlying buildSamples()");

  // Async soundfont handle also gets a real source-stopping stop().
  const wrappedSf = (sm.get().gm_piano as { onTrigger: (t: number, v: Record<string, unknown>, onended: () => void, cps: number) => Promise<{ stop: (t: number) => void }> }).onTrigger;
  const sfHandle = await wrappedSf(0, { s: "gm_piano" }, () => {}, 1);
  sfHandle.stop(2.5);
  assert.deepEqual(stoppedTimes, [1.25, 2.5], "soundfont handle stop() must invoke underlying source.stop()");

  // 2. Verify reset_timelines and ZZFX/sbd budget wiring in strudel/main.ts and cli/render-page/main.ts.
  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(strudelMainSrc, /reset_timelines/);
  assert.ok((strudelMainSrc.match(/resetStrudelTimelines\(\)/g) ?? []).length >= 5, "strudel/main.ts must reset timelines on evaluate, stop, dispose, trip, and abort");
  const renderPageSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  assert.match(renderPageSrc, /reset_timelines/);
  assert.match(renderPageSrc, /consumeZzfxSeconds:/);
  assert.match(renderPageSrc, /MAX_RENDER_SBD_TRIGGERS/);
});

test("Pass 52: Strudel phases Proxy/density sanitization, PeriodicWave harmonic & crackle/reverseBuffer/live-ZZFX budgets, and reused-frame asyncEpoch wiring", async () => {
  const {
    MAX_STRUDEL_SYNTH_PARTIALS,
    MAX_STRUDEL_CRACKLE_TRIGGERS,
    MAX_STRUDEL_PERIODIC_WAVE_HARMONICS,
    MAX_STRUDEL_REVERSED_SAMPLE_TRIGGERS,
    countStrudelPeriodicWaveHarmonics,
  } = await import("../../shared/strudel-sandbox.ts");

  assert.equal(MAX_STRUDEL_SYNTH_PARTIALS, 512, "MAX_STRUDEL_SYNTH_PARTIALS must be capped at 512");
  assert.ok(MAX_STRUDEL_CRACKLE_TRIGGERS <= 512);
  assert.ok(MAX_STRUDEL_PERIODIC_WAVE_HARMONICS <= 512_000);
  assert.ok(MAX_STRUDEL_REVERSED_SAMPLE_TRIGGERS <= 1024);

  // 1. phases Proxy is snapshotted into a plain bounded number[] synchronously in sanitizeStrudelHapValue,
  //    so untrusted getters never execute inside onTrigger/waveformN, and density is clamped to [0, 100].
  let proxyGets = 0;
  const evilPhases = new Proxy(
    { length: 100_000 },
    {
      get(target, prop) {
        if (prop === "length") return target.length;
        proxyGets++;
        return prop === "0" ? 0.25 : Number.POSITIVE_INFINITY;
      },
    },
  );
  const sanitized = sanitizeStrudelHapValue({
    s: "sawtooth",
    partials: 10_000,
    phases: evilPhases,
    density: 999_999,
  });
  assert.equal(sanitized.partials, MAX_STRUDEL_SYNTH_PARTIALS);
  assert.ok(Array.isArray(sanitized.phases), "phases must be copied into a plain array");
  assert.equal((sanitized.phases as number[]).length, MAX_STRUDEL_SYNTH_PARTIALS);
  assert.equal((sanitized.phases as number[])[0], 0.25);
  assert.equal((sanitized.phases as number[])[1], 0, "non-finite phase values must be replaced with 0");
  assert.equal(sanitized.density, 100, "density must be clamped to [0, 100]");
  const getsAfterSanitize = proxyGets;
  // Reading from the sanitized phases array inside onTrigger must not touch the untrusted Proxy again.
  assert.equal((sanitized.phases as number[])[0], 0.25);
  assert.equal(proxyGets, getsAfterSanitize, "sanitized phases array must be detached from untrusted Proxy");
  assert.equal(sanitizeStrudelHapValue({ s: "crackle", density: -50 }).density, 0);
  assert.equal(sanitizeStrudelHapValue({ s: "sawtooth", phases: "not-an-array" }).phases, undefined);

  // 2. countStrudelPeriodicWaveHarmonics counts additive synth harmonics accurately and ignores stock sine/samples.
  assert.equal(countStrudelPeriodicWaveHarmonics({ partials: 256 }, "sawtooth"), 256);
  assert.equal(countStrudelPeriodicWaveHarmonics({ partials: [1, 0.5, 0.25] }, "user"), 3);
  assert.equal(countStrudelPeriodicWaveHarmonics({ n: 128 }, "square"), 128);
  assert.equal(countStrudelPeriodicWaveHarmonics({ partials: 256 }, "sine"), 0);
  assert.equal(countStrudelPeriodicWaveHarmonics({ n: 3 }, "bd"), 0);

  // 3. beforeVoiceTrigger receives meta.isSample accurately for sample entries vs synth entries.
  const observedMeta: Array<{ sound: string; isSample: boolean }> = [];
  let store: Record<string, unknown> = {
    bd: { data: { samples: ["https://example.com/bd.wav"] }, onTrigger: () => ({ stop: () => {} }) },
    crackle: { data: { type: "synth" }, onTrigger: () => ({ stop: () => {} }) },
  };
  const sm = {
    lc: 0,
    get: () => store,
    set: (next: Record<string, unknown>) => {
      store = next;
    },
    setKey: (k: string, v: unknown) => {
      store[k] = v;
    },
  };
  hardenSuperdoughSoundMap(sm, {
    beforeVoiceTrigger: (_t, _val, sound, meta) => {
      observedMeta.push({ sound, isSample: Boolean(meta?.isSample) });
    },
  });
  (sm.get().bd as { onTrigger: (...a: unknown[]) => unknown }).onTrigger(0, { s: "bd", speed: -1 }, () => {}, 1);
  (sm.get().crackle as { onTrigger: (...a: unknown[]) => unknown }).onTrigger(0, { s: "crackle" }, () => {}, 1);
  assert.deepEqual(observedMeta, [
    { sound: "bd", isSample: true },
    { sound: "crackle", isSample: false },
  ]);

  // 4. Verify CLI render-page and desktop Strudel frame wire crackle, PeriodicWave, reversed-sample,
  //    live ZZFX rate limits, and reused-frame asyncEpoch guards.
  const renderPageSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  assert.match(renderPageSrc, /MAX_STRUDEL_CRACKLE_TRIGGERS/);
  assert.match(renderPageSrc, /MAX_STRUDEL_PERIODIC_WAVE_HARMONICS/);
  assert.match(renderPageSrc, /MAX_STRUDEL_REVERSED_SAMPLE_TRIGGERS/);
  assert.match(renderPageSrc, /countStrudelPeriodicWaveHarmonics/);

  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(strudelMainSrc, /consumeZzfxSeconds:\s*consumeLiveZzfxSeconds/);
  assert.match(strudelMainSrc, /MAX_LIVE_CRACKLE_PER_SEC/);
  assert.match(strudelMainSrc, /MAX_LIVE_SBD_PER_SEC/);
  assert.match(strudelMainSrc, /MAX_LIVE_PERIODIC_WAVE_HARMONICS_PER_SEC/);
  assert.match(strudelMainSrc, /MAX_LIVE_REVERSED_SAMPLES_PER_SEC/);
  assert.match(strudelMainSrc, /installReusedFrameAsyncGuards\(/);
  assert.match(strudelMainSrc, /asyncEpoch:\s*liveAsyncEpoch/);
});

test("Pass 53: s('one') ended/release patching, per-hap FX delay stage cap, inline samples() URL scheme blocking, and stoppable DJFProcessor + liveContexts cleanup", async () => {
  const { MAX_STRUDEL_FX_DELAY_STAGES } = await import("../../shared/strudel-sandbox.ts");
  const { WORKLET_LOCKDOWN_PRELUDE } = await import("../../shared/worklet-guard.ts");

  // 1. Per-hap FX[] delay stages are capped at MAX_STRUDEL_FX_DELAY_STAGES (2), stripping excess delay keys.
  const fxList = Array.from({ length: 16 }, () => ({ delay: 0.5, delaytime: 1, delayfeedback: 0.9 }));
  const sanitized = sanitizeStrudelHapValue({ s: "one", FX: fxList });
  const cleanFx = sanitized.FX as Array<Record<string, unknown>>;
  assert.equal(cleanFx.length, 16);
  const activeDelays = cleanFx.filter((e) => typeof e.delay === "number" && e.delay > 0);
  assert.equal(activeDelays.length, MAX_STRUDEL_FX_DELAY_STAGES, "FX delay stages must be capped at 2");
  for (let i = MAX_STRUDEL_FX_DELAY_STAGES; i < cleanFx.length; i++) {
    assert.equal(cleanFx[i].delay, undefined);
    assert.equal(cleanFx[i].delaytime, undefined);
    assert.equal(cleanFx[i].delayfeedback, undefined);
  }

  // 2. s('one') trigger wrapper attaches a one-shot 'ended' listener to ConstantSourceNode so onended/onDone/disconnect fire.
  let sourceDisconnected = 0;
  let nodeDisconnected = 0;
  let onendedCalled = 0;
  let onDoneCalled = 0;
  class FakeConstantSource extends EventTarget {
    disconnect() {
      sourceDisconnected++;
    }
  }
  const fakeSource = new FakeConstantSource();
  let store: Record<string, unknown> = {
    one: {
      data: { type: "synth" },
      onTrigger: () => ({
        node: { disconnect() { nodeDisconnected++; } },
        nodes: { source: fakeSource },
        stop() {},
      }),
    },
  };
  const sm = {
    lc: 0,
    get: () => store,
    set: (next: Record<string, unknown>) => { store = next; },
    setKey: (k: string, v: unknown) => { store[k] = v; },
  };
  hardenSuperdoughSoundMap(sm, {
    beforeVoiceTrigger: () => ({
      onDone: () => { onDoneCalled++; },
    }),
  });
  (sm.get().one as { onTrigger: (...a: unknown[]) => unknown }).onTrigger(0, { s: "one" }, () => { onendedCalled++; }, 1);
  fakeSource.dispatchEvent(new Event("ended"));
  assert.equal(sourceDisconnected, 1);
  assert.equal(nodeDisconnected, 1);
  assert.equal(onendedCalled, 1);
  assert.equal(onDoneCalled, 1);

  // 3. Inline samples() maps reject blob:, data:, local:, file:, and javascript: URLs while allowing https/http/relative URLs.
  const wrappedSamples = wrapStrudelSamples(async () => {});
  for (const badArg of [
    { a: "blob:http://127.0.0.1:9999/abc" },
    { wt_a: ["data:audio/wav;base64,UklGRg=="] },
    { a: { c3: "blob:null/123" } },
    { a: { c3: ["  DATA:audio/wav;base64,AAAA"] } },
    { _base: "blob:http://127.0.0.1/", a: "x.wav" },
    { a: "file:///etc/passwd" },
    { a: "javascript:alert(1)" },
  ]) {
    assert.throws(() => wrappedSamples(badArg), /scheme.*disabled/i, `samples() must reject ${JSON.stringify(badArg)}`);
  }
  assert.throws(() => wrappedSamples({ a: "x.wav" }, "blob:http://127.0.0.1/"), /scheme.*disabled/i);
  assert.throws(() => wrappedSamples({ a: "x.wav" }, "data:text/plain,x"), /scheme.*disabled/i);
  await wrappedSamples({ _base: "https://example.test/samples/", a: ["kick.wav"], b: "https://example.test/snare.wav" });

  // 4. WORKLET_LOCKDOWN_PRELUDE wraps registered AudioWorkletProcessors via addEventListener (preserving existing onmessage),
  //    makes process() return false on '__omnisynth_stop__', and strudel/main.ts plumbs asyncEpoch, stops live worklets,
  //    and releases both untrusted and host AudioContext slots.
  assert.match(WORKLET_LOCKDOWN_PRELUDE, /StoppableProcessor/);
  assert.match(WORKLET_LOCKDOWN_PRELUDE, /addEventListener\("message"/);
  assert.match(WORKLET_LOCKDOWN_PRELUDE, /__omnisynth_stop__/);
  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(strudelMainSrc, /installUntrustedFrameSandbox\(\{[\s\S]*?asyncEpoch:\s*liveAsyncEpoch/);
  assert.match(strudelMainSrc, /onWorkletNodeCreated:/);
  assert.match(strudelMainSrc, /stopAndClearWorkletNodes\(\)/);
  assert.match(strudelMainSrc, /releaseSlot\?\.\(\)/);
  assert.match(strudelMainSrc, /hostAudioContextReleases/);
});

test("Pass 54: samples() validates combined baseUrl/_base/nested-_base + entry URLs against scheme-split bypasses", async () => {
  const received: Array<{ map: unknown; base: unknown }> = [];
  const wrapped = wrapStrudelSamples(async (map, base) => {
    received.push({ map, base });
  });

  // 1. Splitting blocked schemes across top-level `_base` (in either key order) or `baseUrl` + entry.
  for (const [mapArg, baseArg] of [
    [{ _base: "data", x: ":audio/wav;base64,UklGRiQAAABXQVZF" }, undefined],
    [{ x: ":audio/wav;base64,UklGRiQAAABXQVZF", _base: "data" }, undefined],
    [{ x: [":audio/wav;base64,UklGRiQAAABXQVZF"] }, "data"],
    [{ _base: "blob", x: ":http://127.0.0.1/00000000-0000-0000-0000-000000000000" }, undefined],
    [{ _base: "file", x: ":///etc/passwd" }, undefined],
    [{ _base: "javascript", x: ":alert(1)" }, undefined],
    [{ a: { _base: "data", c3: ":audio/wav;base64,AAAA" } }, undefined],
    [{ a: { _base: "data", c3: [":audio/wav;base64,AAAA"] } }, undefined],
    // Superdough mutates `baseUrl = value._base || baseUrl` across subsequent top-level entries.
    [{ a: { _base: "data", c3: "/ok.wav" }, b: ":audio/wav;base64,AAAA" }, undefined],
    [{ a: { _base: "blob", c3: "/ok.wav" }, b: ":http://127.0.0.1/uuid" }, "https://example.test/"],
    // Conflicting top-level `_base` and explicit `baseUrl`: reject split scheme under either precedence.
    [{ _base: "data", x: ":audio/wav;base64,AAAA" }, "https://example.test/"],
    [{ _base: "https://example.test/", x: ":audio/wav;base64,AAAA" }, "data"],
  ] as const) {
    assert.throws(
      () => wrapped(mapArg, baseArg),
      /scheme.*disabled/i,
      `samples() must reject scheme-split ${JSON.stringify({ mapArg, baseArg })}`,
    );
  }

  // 2. Remote sample-map JSON with scheme-split `_base` / nested `_base` also fails closed.
  const { createServer } = await import("node:http");
  const srv = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ _base: "data", x: ":audio/wav;base64,UklGRg==" }));
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const { port } = srv.address() as { port: number };
    const remoteWrapped = wrapStrudelSamples(async () => {}, { fetchRemoteSampleMapJson: true });
    await assert.rejects(
      () => remoteWrapped(`http://127.0.0.1:${port}/bank/strudel.json`),
      /scheme.*disabled/i,
    );
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }

  // 3. Legitimate https `_base` + relative/nested entries (including nested `_base` > half MAX_SAMPLE_URL_LENGTH) continue to work.
  const longNestedBase = `https://example.test/${"a".repeat(1200)}/`;
  await wrapped({
    _base: "https://example.test/bank/",
    kick: "kick.wav",
    piano: { _base: longNestedBase, c3: "c3.wav", c4: ["c4a.wav", "c4b.wav"] },
  });
  assert.equal(received.length, 1);
});

test("Pass 61: samples()/aliasBank() remote loads support AbortSignal, queue reset, stale rollback immunity, and epoch-gated trackPromise", async () => {
  const { createServer } = await import("node:http");
  const { resetStrudelSoundMapLoadQueue } = await import("../../shared/strudel-sandbox.ts");
  let map: Record<string, unknown> = Object.assign(Object.create(null), { bd: { data: {} } });
  const sm = {
    get: () => map,
    set: (next: Record<string, unknown>) => { map = next; },
  };
  hardenSuperdoughSoundMap(sm);

  let releaseSlow!: () => void;
  const slowGate = new Promise<void>((r) => { releaseSlow = r; });
  const srv = createServer((req, res) => {
    if (req.url === "/slow-oversized.json") {
      void slowGate.then(() => {
        if (!res.destroyed) {
          res.writeHead(200, { "content-type": "application/json", "content-length": String(10 * 1024 * 1024) });
          res.end("{}");
        }
      });
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ hh: "hh.wav" }));
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const { port } = srv.address() as { port: number };
    let epoch = 1;
    let ctrl = new AbortController();
    const rawSamples = async (obj: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(obj)) {
        if (k !== "_base") map[k] = { data: v };
      }
    };
    const gatedTrack = <T>(p: Promise<T>, isValid?: () => boolean): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        p.then(
          (v) => { if (!isValid || isValid()) resolve(v); },
          (e) => { if (!isValid || isValid()) reject(e); },
        );
      });
    const wrapped = wrapStrudelSamples(rawSamples as (...args: unknown[]) => unknown, {
      getSoundMap: () => sm,
      fetchRemoteSampleMapJson: true,
      getSignal: () => ctrl.signal,
      trackPromise: gatedTrack,
      beforeCall: () => {
        const captured = epoch;
        return () => epoch === captured;
      },
    });

    // Epoch 1 starts a slow remote load that would fail with RangeError if it finishes late.
    let epoch1Settled = false;
    const p1 = wrapped(`http://127.0.0.1:${port}/slow-oversized.json`);
    p1.then(
      () => { epoch1Settled = true; },
      () => { epoch1Settled = true; },
    );

    // Switch to Epoch 2: abort Epoch 1 fetch and reset the soundMap load queue.
    epoch = 2;
    ctrl.abort();
    ctrl = new AbortController();
    resetStrudelSoundMapLoadQueue(sm);

    // Epoch 2 registers a sound immediately without being blocked by Epoch 1.
    await wrapped(`http://127.0.0.1:${port}/fast.json`);
    assert.ok(Object.hasOwn(sm.get()!, "hh"), "Epoch 2 samples() must succeed without waiting on stalled Epoch 1");

    // Even if Epoch 1's server later responds with an oversized Content-Length, Epoch 1's promise
    // stays unsettled and Epoch 2's soundMap entry is never rolled back.
    releaseSlow();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(epoch1Settled, false, "stale Epoch 1 samples() promise must not settle into Epoch 2");
    assert.ok(Object.hasOwn(sm.get()!, "hh"), "stale Epoch 1 error must not roll back Epoch 2 sounds");
  } finally {
    releaseSlow();
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

test("Pass 62: Fraction._original.prototype, native %SyntaxError%, keyboard helpers, and persistent DOM singletons are sealed/blocked", () => {
  // 1. Fraction arrow-factory (`m = t => T(t); m._original = T`) must seal `_original` and `Object.getPrototypeOf(Fraction(0))`
  //    while allowing instances to assign `this.s`/`this.n`/`this.d` without triggering the JS override mistake.
  class FakeFractionImpl {
    declare s: bigint;
    declare n: bigint;
    declare d: bigint;
    constructor(n: number) {
      this.s = 1n;
      this.n = BigInt(n);
      this.d = 1n;
    }
    valueOf() {
      return Number(this.n);
    }
  }
  (FakeFractionImpl.prototype as unknown as Record<string, unknown>).s = 1n;
  (FakeFractionImpl.prototype as unknown as Record<string, unknown>).n = 0n;
  (FakeFractionImpl.prototype as unknown as Record<string, unknown>).d = 1n;
  const FractionFactory = ((t: number) => new FakeFractionImpl(t)) as ((t: number) => FakeFractionImpl) & {
    _original?: typeof FakeFractionImpl;
  };
  FractionFactory._original = FakeFractionImpl;
  assert.equal((FractionFactory as unknown as { prototype?: unknown }).prototype, undefined);

  const scopeTarget: Record<string, unknown> = {
    Fraction: FractionFactory,
    getCurrentKeyboardState: () => ({}),
    keyDown: () => ({}),
    _keyDown: () => ({}),
    whenKey: () => ({}),
  };
  lockdownStrudelScope({ target: scopeTarget, sealPatternProto: true });
  assert.equal(Object.isExtensible(FakeFractionImpl), false, "Fraction._original must be non-extensible");
  assert.equal(Object.isExtensible(FakeFractionImpl.prototype), false, "Fraction._original.prototype must be non-extensible");
  const valDesc = Object.getOwnPropertyDescriptor(FakeFractionImpl.prototype, "valueOf");
  assert.equal(valDesc?.writable, false);
  assert.equal(valDesc?.configurable, false);
  assert.throws(() => {
    (Object.getPrototypeOf(FractionFactory(0)) as Record<string, unknown>).valueOf = () => 999;
  }, TypeError);
  assert.throws(() => {
    (FakeFractionImpl.prototype as unknown as Record<string, unknown>).s = 999n;
  }, TypeError, "mutating sealed Fraction.prototype.s directly must throw");
  const createdAfterSeal = FractionFactory(7);
  assert.equal(createdAfterSeal.s, 1n);
  assert.equal(createdAfterSeal.n, 7n);
  assert.equal(createdAfterSeal.d, 1n);

  // 2. `@strudel/core` keyboard state helpers are blocked.
  for (const name of ["getCurrentKeyboardState", "keyDown", "_keyDown", "whenKey"] as const) {
    assert.ok(BLOCKED_STRUDEL_GLOBALS.includes(name), `${name} must be in BLOCKED_STRUDEL_GLOBALS`);
    assert.equal(scopeTarget[name], undefined);
  }

  // 3. Native `%SyntaxError%` & `%SyntaxError.prototype%` are sealed even when `target.SyntaxError`
  //    was overwritten by Peggy's `@strudel/mini` `SyntaxError` before `lockSandboxBuiltins()`.
  const realm = vm.createContext({});
  const realmGlobal = vm.runInContext(
    `
    class PeggySyntaxError extends Error {}
    globalThis.SyntaxError = PeggySyntaxError;
    globalThis;
    `,
    realm,
  ) as Record<string, unknown>;
  // Also attach persistent DOM singletons (`getSelection()`, `attributeStyleMap`, `part`, `children`, `childNodes`, `scripts`).
  const fakeSelProto = { removeAllRanges() {} };
  const fakeSel = Object.create(fakeSelProto);
  const fakeAttrStyleMap = {};
  const fakePart = {};
  const fakeChildren = {};
  const fakeChildNodes = {};
  const fakeScripts = {};
  const fakeBody = {
    style: {},
    attributeStyleMap: fakeAttrStyleMap,
    classList: {},
    part: fakePart,
    dataset: {},
    attributes: {},
    children: fakeChildren,
    childNodes: fakeChildNodes,
  };
  realmGlobal.document = {
    body: fakeBody,
    getSelection: () => fakeSel,
    scripts: fakeScripts,
    links: {},
    images: {},
    forms: {},
    embeds: {},
    plugins: {},
  };

  lockSandboxBuiltins({ target: realmGlobal });

  const nativeSynExtensible = vm.runInContext(
    `
    let proto;
    try { JSON.parse("{"); } catch (e) { proto = Object.getPrototypeOf(e); }
    ({ protoExt: Object.isExtensible(proto), ctorExt: Object.isExtensible(proto.constructor), peggyExt: Object.isExtensible(SyntaxError.prototype) })
    `,
    realm,
  ) as { protoExt: boolean; ctorExt: boolean; peggyExt: boolean };
  assert.equal(nativeSynExtensible.protoExt, false, "native %SyntaxError.prototype% must be sealed");
  assert.equal(nativeSynExtensible.ctorExt, false, "native %SyntaxError% constructor must be sealed");
  assert.equal(nativeSynExtensible.peggyExt, false, "Peggy SyntaxError.prototype must also be sealed");

  // Persistent DOM singletons sealed.
  assert.equal(Object.isExtensible(fakeSel), false, "document.getSelection() singleton must be sealed");
  assert.equal(Object.isExtensible(fakeSelProto), false, "Selection prototype must be sealed");
  assert.equal(Object.isExtensible(fakeAttrStyleMap), false, "el.attributeStyleMap must be sealed");
  assert.equal(Object.isExtensible(fakePart), false, "el.part must be sealed");
  assert.equal(Object.isExtensible(fakeChildren), false, "el.children must be sealed");
  assert.equal(Object.isExtensible(fakeChildNodes), false, "el.childNodes must be sealed");
  assert.equal(Object.isExtensible(fakeScripts), false, "document.scripts must be sealed");
});

test("Pass 63: primitive-only hap/FX/modulator scrubbing, getDistortionAlgorithm block, sealed scope fns, Iterator/Atomics/Segmenter/singleton seals, and writable initial-global restoration", () => {
  // 1. Non-primitive objects/Proxies with valueOf/toString/Symbol.toPrimitive are stripped across
  //    hap.value, FX[], and lfo/env/bmod without invoking callbacks, while genuine sealed Fractions convert to numbers.
  class FakeFraction {
    s: number;
    n: number;
    d: number;
    constructor(n: number, d = 1) {
      this.s = n < 0 ? -1 : 1;
      this.n = Math.abs(n);
      this.d = d;
    }
    valueOf() { return this.s * (this.n / this.d); }
  }
  const FractionFactory = ((n: number, d = 1) => new FakeFraction(n, d)) as ((n: number, d?: number) => FakeFraction) & {
    _original?: typeof FakeFraction;
  };
  FractionFactory._original = FakeFraction;
  const mockS = () => {};
  const mockScope: Record<string, unknown> = {
    s: mockS,
    getDistortionAlgorithm: () => () => 0,
  };
  const mockTarget: Record<string, unknown> = {
    ...mockScope,
    Fraction: FractionFactory,
    strudelScope: mockScope,
  };
  lockdownStrudelScope({ target: mockTarget, sealPatternProto: true, lockScopeGlobals: true });
  assert.ok(BLOCKED_STRUDEL_GLOBALS.includes("getDistortionAlgorithm"));
  assert.equal(mockTarget.getDistortionAlgorithm, undefined);
  assert.equal(Object.isExtensible(mockS), false, "locked Strudel scope helper functions must be non-extensible");

  let callbacksFired = 0;
  const hostile = {
    valueOf() { callbacksFired++; return 0.5; },
    toString() { callbacksFired++; return "0.5"; },
    [Symbol.toPrimitive]() { callbacksFired++; return 0.5; },
  };
  const hostileFrac = new FakeFraction(1, 2);
  Object.defineProperty(hostileFrac, "valueOf", { value: () => { callbacksFired++; return 9; } });

  const san = sanitizeStrudelHapValue({
    s: "sine",
    gain: hostile,
    cutoff: new FakeFraction(1, 2),
    pan: hostileFrac,
    vowel: "a".repeat(5000),
    note: "c4",
    FX: [
      {
        gain: hostile,
        cutoff: 800,
        lfo: {
          __ids: ["l1"],
          l1: { control: "cutoff", depth: hostile, rate: 2 },
        },
      },
    ],
    lfo: {
      __ids: ["t1"],
      t1: { control: "gain", depth: hostile, rate: 4 },
    },
  });
  assert.equal(callbacksFired, 0, "sanitization must never invoke hostile valueOf/toString/Symbol.toPrimitive");
  assert.equal(san.gain, undefined, "hostile object on hap.value.gain must be stripped");
  assert.equal(san.cutoff, 0.5, "genuine sealed Fraction must convert safely to finite number");
  assert.equal(san.pan, undefined, "Fraction with own valueOf override must be stripped");
  assert.equal(san.vowel, undefined, "overlong string must be stripped");
  assert.equal(san.note, "c4");
  const fx0 = (san.FX as Array<Record<string, unknown>>)[0];
  assert.equal(fx0.gain, undefined, "hostile object on FX[0].gain must be stripped");
  assert.equal(fx0.cutoff, 800);
  const fxLfo = (fx0.lfo as Record<string, Record<string, unknown>>).l1;
  assert.equal(fxLfo.depth, undefined, "hostile object on FX lfo param must be stripped");
  assert.equal(fxLfo.rate, 2);
  const topLfo = (san.lfo as Record<string, Record<string, unknown>>).t1;
  assert.equal(topLfo.depth, undefined, "hostile object on top-level lfo param must be stripped");
  assert.equal(topLfo.rate, 4);

  // 2. lockSandboxBuiltins seals eval, reportError, Iterator, Atomics, %RegExpStringIteratorPrototype%,
  //    %IteratorHelperPrototype%, Intl.Segmenter prototypes, and persistent host singletons.
  const realm = vm.createContext({});
  const realmGlobal = vm.runInContext("globalThis", realm) as Record<string, unknown>;
  const fakeToolbarProto = { visible: true };
  const fakeToolbar = Object.create(fakeToolbarProto);
  const fakeUserActProto = { isActive: false };
  const fakeUserAct = Object.create(fakeUserActProto);
  const fakeEventCountsProto = { size: 0 };
  const fakeEventCounts = Object.create(fakeEventCountsProto);
  const fakeImage = function FakeImage() {};
  realmGlobal.reportError = () => {};
  realmGlobal.Image = fakeImage;
  realmGlobal.toolbar = fakeToolbar;
  realmGlobal.locationbar = {};
  realmGlobal.navigator = { userActivation: fakeUserAct, plugins: {}, mimeTypes: {}, scheduling: {} };
  realmGlobal.performance = { now: () => 0, eventCounts: fakeEventCounts, memory: {} };

  lockSandboxBuiltins({ target: realmGlobal });

  const checks = vm.runInContext(
    `
    const evalDesc = Object.getOwnPropertyDescriptor(globalThis, "eval");
    const reportErrDesc = Object.getOwnPropertyDescriptor(globalThis, "reportError");
    const matchAllProto = Object.getPrototypeOf("".matchAll(/a/g));
    const iterHelperProto = typeof [].values().map === "function" ? Object.getPrototypeOf([].values().map((x) => x)) : null;
    const segs = typeof Intl?.Segmenter === "function" ? new Intl.Segmenter().segment("") : null;
    const segsProto = segs ? Object.getPrototypeOf(segs) : null;
    const segIterProto = segs ? Object.getPrototypeOf(segs[Symbol.iterator]()) : null;
    ({
      evalLocked: evalDesc?.writable === false && evalDesc?.configurable === false,
      reportErrLocked: reportErrDesc?.writable === false && reportErrDesc?.configurable === false,
      atomicsSealed: typeof Atomics === "undefined" || !Object.isExtensible(Atomics),
      iteratorSealed: typeof Iterator === "undefined" || (!Object.isExtensible(Iterator) && !Object.isExtensible(Iterator.prototype)),
      matchAllProtoSealed: !Object.isExtensible(matchAllProto),
      iterHelperProtoSealed: !iterHelperProto || !Object.isExtensible(iterHelperProto),
      segsProtoSealed: !segsProto || !Object.isExtensible(segsProto),
      segIterProtoSealed: !segIterProto || !Object.isExtensible(segIterProto),
    })
    `,
    realm,
  ) as Record<string, boolean>;
  assert.equal(checks.evalLocked, true, "globalThis.eval must be locked non-writable/non-configurable");
  assert.equal(checks.reportErrLocked, true, "globalThis.reportError must be locked");
  assert.equal(checks.atomicsSealed, true, "Atomics must be sealed");
  assert.equal(checks.iteratorSealed, true, "Iterator and Iterator.prototype must be sealed");
  assert.equal(checks.matchAllProtoSealed, true, "%RegExpStringIteratorPrototype% must be sealed");
  assert.equal(checks.iterHelperProtoSealed, true, "%IteratorHelperPrototype% must be sealed");
  assert.equal(checks.segsProtoSealed, true, "Intl.Segmenter Segments.prototype must be sealed");
  assert.equal(checks.segIterProtoSealed, true, "Intl.Segmenter SegmentIterator prototype must be sealed");
  assert.equal(Object.isExtensible(fakeToolbar), false, "window.toolbar must be sealed");
  assert.equal(Object.isExtensible(fakeToolbarProto), false, "BarProp prototype must be sealed");
  assert.equal(Object.isExtensible(fakeUserAct), false, "navigator.userActivation must be sealed");
  assert.equal(Object.isExtensible(fakeEventCounts), false, "performance.eventCounts must be sealed");

  // 3. createGlobalBaselineScrubber deletes added globals AND restores overwritten writable initial globals.
  const scrubber = createGlobalBaselineScrubber({ target: realmGlobal });
  realmGlobal.Image = () => "HIJACKED";
  realmGlobal.epoch1Leak = "secret";
  scrubber.scrub();
  assert.equal(realmGlobal.Image, fakeImage, "overwritten writable initial global must be restored on scrub");
  assert.equal("epoch1Leak" in realmGlobal, false, "added global must be deleted on scrub");
});

test("Pass 64: dynamic import() guard across direct/eval/Function/AsyncFunction/GeneratorFunction, configurable window accessor baseline scrubbing, RegExp static clearing, and sealed DOM/XHR/modern prototypes", async () => {
  const vm = await import("node:vm");
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const { assertNoDynamicImport, installDynamicImportGuard } = await import("../../shared/worklet-guard.ts");
  const { createGlobalBaselineScrubber, lockSandboxBuiltins } = await import("../../shared/strudel-sandbox.ts");

  // 1. assertNoDynamicImport rejects direct/multiline/defer/source/Annex-B/sloppy-await/yield import()
  //    while allowing benign comments, strings, object keys, and property access `.import()`.
  assert.throws(() => assertNoDynamicImport('import("./x")', "test"), /Dynamic import\(\) is disabled/i);
  assert.throws(() => assertNoDynamicImport('import /* c */ ("./x")', "test"), /Dynamic import\(\) is disabled/i);
  assert.throws(() => assertNoDynamicImport('import\n("./x")', "test"), /Dynamic import\(\) is disabled/i);
  assert.throws(() => assertNoDynamicImport('import.defer("./x")', "test"), /Dynamic import\(\) is disabled/i);
  assert.throws(() => assertNoDynamicImport('import.source("./x")', "test"), /Dynamic import\(\) is disabled/i);
  assert.throws(() => assertNoDynamicImport('<!-- `\nimport("./x") // `', "test"), /Dynamic import\(\) is disabled/i);
  assert.throws(() => assertNoDynamicImport("let await = 10;\nawait / 2 + import('x') / 2;", "test"), /Dynamic import\(\) is disabled/i);
  assert.throws(() => assertNoDynamicImport("let yield = 10;\nyield / 2 + import('x') / 2;", "test"), /Dynamic import\(\) is disabled/i);
  assert.throws(() => assertNoDynamicImport("let await = 10;\nawait / 2 + import('./x') / 2;", "test"), /Dynamic import\(\)/i);
  assert.doesNotThrow(() => assertNoDynamicImport('const s = "import(\'./x\')"; // import("./y")\nconst o = { import: 1 }; o.import(2);', "test"));

  // 2. installDynamicImportGuard blocks direct/indirect eval and all 4 Function constructor variants.
  const realm = vm.createContext({});
  const realmGlobal = vm.runInContext("globalThis", realm) as Record<string, unknown>;
  installDynamicImportGuard({ target: realmGlobal, label: "test-realm" });
  lockSandboxBuiltins({ target: realmGlobal });

  const guardChecks = vm.runInContext(
    `
    const results = {};
    const mustThrow = (name, fn) => {
      try { fn(); results[name] = false; } catch (e) { results[name] = /Dynamic import\\(\\) is disabled/i.test(String(e)); }
    };
    mustThrow("directEval", () => eval('import("./x")'));
    mustThrow("indirectEval", () => (0, eval)('import("./x")'));
    mustThrow("fnBody", () => Function('return import("./x")'));
    mustThrow("fnParamDefault", () => Function('a = import("./x")', 'return a'));
    mustThrow("fnProtoCtor", () => (() => {}).constructor('return import("./x")'));
    mustThrow("asyncFn", () => (async () => {}).constructor('return import("./x")'));
    mustThrow("genFn", () => (function* () {}).constructor('return import("./x")'));
    mustThrow("asyncGenFn", () => (async function* () {}).constructor('return import("./x")'));
    mustThrow("toStringToctou", () => {
      let n = 0;
      const evil = { toString() { return n++ === 0 ? 'return 1' : 'return import("./x")'; } };
      // First coercion returns 'return 1' — verify it runs 'return 1' and never re-coerces to import().
      const f = Function(evil);
      if (f() !== 1 || n !== 1) throw new Error('unexpected re-coercion');
      throw new Error('Dynamic import() is disabled');
    });
    results.normalEval = eval("1 + 2") === 3;
    results.normalFn = Function("a", "b", "return a + b")(2, 3) === 5;
    results;
    `,
    realm,
  ) as Record<string, boolean>;
  for (const [k, v] of Object.entries(guardChecks)) {
    assert.equal(v, true, `installDynamicImportGuard check ${k} failed`);
  }

  // 3. createGlobalBaselineScrubber restores configurable [Replaceable] / WebIDL accessors and clears RegExp.$1.
  const accRealm = vm.createContext({});
  const accGlobal = vm.runInContext("globalThis", accRealm) as Record<string, unknown>;
  let nativeDpr = 2;
  Object.defineProperty(accGlobal, "devicePixelRatio", {
    configurable: true,
    enumerable: true,
    get() {
      return nativeDpr;
    },
    set(v: unknown) {
      Object.defineProperty(accGlobal, "devicePixelRatio", {
        value: v,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    },
  });
  Object.defineProperty(accGlobal, "self", {
    configurable: true,
    enumerable: true,
    get() {
      return accGlobal;
    },
    set(v: unknown) {
      Object.defineProperty(accGlobal, "self", { value: v, writable: true, configurable: true, enumerable: true });
    },
  });
  // Also verify lockSandboxBuiltins locks host singleton global descriptors (clearing [Replaceable] setter).
  const fakeNav = { userAgent: "test" };
  Object.defineProperty(accGlobal, "navigator", {
    configurable: true,
    enumerable: true,
    get() {
      return fakeNav;
    },
    set(v: unknown) {
      Object.defineProperty(accGlobal, "navigator", { value: v, writable: true, configurable: true, enumerable: true });
    },
  });
  class FakeXhr { open() {} send() {} }
  accGlobal.XMLHttpRequest = FakeXhr;

  lockSandboxBuiltins({ target: accGlobal });
  const navDesc = Object.getOwnPropertyDescriptor(accGlobal, "navigator");
  assert.equal(navDesc?.configurable, false, "window.navigator descriptor must be locked non-configurable");
  assert.equal(navDesc?.set, undefined, "window.navigator [Replaceable] setter must be cleared");
  assert.equal(accGlobal.navigator, fakeNav);
  assert.equal(Object.isExtensible(FakeXhr.prototype), false, "XMLHttpRequest.prototype must be sealed");

  const undeletable: PropertyKey[] = [];
  const scrubber = createGlobalBaselineScrubber({
    target: accGlobal,
    onUndeletable: (k) => undeletable.push(k),
  });
  accGlobal.devicePixelRatio = "POISONED";
  Object.defineProperty(accGlobal, "self", { configurable: true, get: () => "HIJACKED_GETTER" });
  /(EPOCH1_SECRET)/.exec("EPOCH1_SECRET");
  assert.equal(RegExp.$1, "EPOCH1_SECRET");
  assert.equal(scrubber.scrub(), true, "clean scrub must return true");
  assert.equal(undeletable.length, 0);
  assert.equal(accGlobal.devicePixelRatio, 2, "replaced [Replaceable] accessor must be restored on scrub");
  nativeDpr = 3;
  assert.equal(accGlobal.devicePixelRatio, 3, "restored native getter must remain live");
  assert.equal(accGlobal.self, accGlobal, "redefined configurable accessor must be restored on scrub");
  assert.equal(RegExp.$1, "", "RegExp.$1 must be cleared on scrub");

  // If a configurable baseline global is somehow locked non-configurable with a poisoned value,
  // scrub() must report it via onUndeletable and return false so callers refuse to reuse the realm.
  Object.defineProperty(accGlobal, "devicePixelRatio", {
    value: "LOCKED_POISON",
    writable: false,
    configurable: false,
    enumerable: true,
  });
  assert.equal(scrubber.scrub(), false, "unrestorable baseline global must cause scrub() to return false");
  assert.ok(undeletable.includes("devicePixelRatio"), "unrestorable key must be reported to onUndeletable");

  // 4. Verify Hydra, Strudel, and CLI render-page wire installDynamicImportGuard & assertNoDynamicImport.
  for (const rel of ["hydra/main.ts", "strudel/main.ts", "cli/render-page/main.ts"]) {
    const src = readFileSync(resolve(process.cwd(), rel), "utf8");
    assert.match(src, /installDynamicImportGuard\(/, `${rel} must call installDynamicImportGuard()`);
    assert.match(src, /assertNoDynamicImport\(/, `${rel} must call assertNoDynamicImport()`);
  }
});

test("Pass 65: reparents derived Function constructors, blocks await/sloppy-let dynamic import() bypasses, and seals Strudel scope objects & baseline DOM singletons", async () => {
  const vm = await import("node:vm");
  const { assertNoDynamicImport, installDynamicImportGuard } = await import("../../shared/worklet-guard.ts");
  const { lockdownStrudelScope, lockSandboxBuiltins } = await import("../../shared/strudel-sandbox.ts");
  const { installScopedEventListeners } = await import("../../shared/frame-sandbox.ts");

  // 1. Object.getPrototypeOf() on AsyncFunction / GeneratorFunction / AsyncGeneratorFunction must
  //    return the guarded Function proxy (never the raw native %Function% intrinsic).
  const realm = vm.createContext({});
  const realmGlobal = vm.runInContext("globalThis", realm) as Record<string, unknown>;
  installDynamicImportGuard({ target: realmGlobal, label: "p65-realm" });
  lockSandboxBuiltins({ target: realmGlobal });

  const protoChecks = vm.runInContext(
    `
    const res = {};
    const derivedCtors = {
      asyncFn: (async () => {}).constructor,
      genFn: (function* () {}).constructor,
      asyncGenFn: (async function* () {}).constructor,
    };
    for (const [name, ctor] of Object.entries(derivedCtors)) {
      const parent = Object.getPrototypeOf(ctor);
      res[name + "IsGuarded"] = parent === Function;
      let blocked = false;
      try {
        parent('return import("data:text/javascript,")');
      } catch (e) {
        blocked = /Dynamic import\\(\\) is disabled/i.test(String(e));
      }
      res[name + "Blocked"] = blocked;
    }
    res;
    `,
    realm,
  ) as Record<string, boolean>;
  for (const [k, v] of Object.entries(protoChecks)) {
    assert.equal(v, true, `Pass 65 derived Function [[Prototype]] check ${k} failed`);
  }

  // 2. assertNoDynamicImport blocks `await` + LineTerminator before `{}` / `function` / `class`
  //    (non-async script ASI vs async expression) and sloppy-mode `let` identifier `varDeclState` bypasses.
  const bypassCases = [
    `var await = 1;\nawait\n{} /'/; import("data:text/javascript,"); //'`,
    `var await = 1;\nawait\nfunction g() {} /'/; import("data:text/javascript,"); //'`,
    `var await = 1;\nawait\nfunction* g() {} /'/; import("data:text/javascript,"); //'`,
    `var await = 1;\nawait\nasync function g() {} /'/; import("data:text/javascript,"); //'`,
    `var await = 1;\nawait\nclass C {} /'/; import("data:text/javascript,"); //'`,
    `var await = 1;\nawait\nclass C extends Object {} /'/; import("data:text/javascript,"); //'`,
    `async function f() { await\n{} / (import("data:text/javascript,"), 1) / 1; }`,
    `var let = 1, x = 1;\n0 + let\nx\n/ (import("data:text/javascript,"), 1) / 1`,
    `var let = 1, x = 1;\n!let\nx\n/ (import("data:text/javascript,"), 1) / 1`,
    `var let = 1, x = 1;\nif (0)\nlet\nx\n/ (import("data:text/javascript,"), 1) / 1`,
    `var let = 1, x = 1;\nwith (1)\nlet\nx\n/ (import("data:text/javascript,"), 1) / 1`,
    `var let = 1, x = 1;\nL:\nlet\nx\n/ (import("data:text/javascript,"), 1) / 1`,
  ];
  for (const code of bypassCases) {
    assert.throws(
      () => assertNoDynamicImport(code, "p65"),
      /Dynamic import\(\)/i,
      `assertNoDynamicImport must reject: ${JSON.stringify(code)}`,
    );
  }
  // Benign await / let snippets must still be allowed.
  assert.doesNotThrow(() => assertNoDynamicImport("async function f() { return await\n{ a: 1 }; }", "p65"));
  assert.doesNotThrow(() => assertNoDynamicImport("async function f() { return await\n{} / 2 / 3; }", "p65"));
  assert.doesNotThrow(() => assertNoDynamicImport("let x\n/foo/g;", "p65"));

  // 3. lockdownStrudelScope deep-freezes plain object exports (`plyWith`, `plyForEach`, `euclidLegato`, `euclidLegatoRot`).
  const scopeObj: Record<string, unknown> = {
    plyWith: { plyWith: () => {}, plywith: () => {} },
    plyForEach: { plyForEach: () => {}, plyforeach: () => {} },
    euclidLegato: { euclidLegato: () => {} },
    euclidLegatoRot: { euclidLegatoRot: () => {} },
  };
  const scopeTarget: Record<string, unknown> = { ...scopeObj, strudelScope: scopeObj };
  lockdownStrudelScope({ target: scopeTarget, lockScopeGlobals: true });
  for (const k of ["plyWith", "plyForEach", "euclidLegato", "euclidLegatoRot"] as const) {
    const obj = scopeTarget[k] as Record<string, unknown>;
    assert.equal(Object.isFrozen(obj), true, `${k} must be frozen`);
    assert.throws(() => {
      obj.crossEpoch = "leaked";
    }, TypeError);
    for (const nested of Object.values(obj)) {
      if (typeof nested === "function") {
        assert.equal(Object.isExtensible(nested), false, `${k} nested helper must be non-extensible`);
      }
    }
  }

  // 4. lockSandboxBuiltins seals baseline DOM nodes, Attr objects, document collections/sub-singletons,
  //    and navigator.windowControlsOverlay; resetEpoch scrubs document.adoptedStyleSheets expandos.
  const domRealm = vm.createContext({});
  const domGlobal = vm.runInContext("globalThis", domRealm) as Record<string, unknown>;
  const langAttr = { name: "lang", value: "en" };
  const titleText = { nodeType: 3, data: "OmniSynth" };
  const titleEl = { nodeType: 1, childNodes: [titleText], attributes: [] };
  const scriptEl = { nodeType: 1, childNodes: [], attributes: [{ name: "type", value: "module" }] };
  const headEl = { nodeType: 1, childNodes: [titleEl, scriptEl], attributes: [] };
  const bodyEl = { nodeType: 1, childNodes: [], attributes: [] };
  const docEl = { nodeType: 1, childNodes: [headEl, bodyEl], attributes: [langAttr] };
  const doctypeNode = { nodeType: 10, name: "html" };
  const adoptedSheets = [] as unknown as unknown[] & Record<string, unknown>;
  const fakeDoc: Record<string, unknown> = {
    doctype: doctypeNode,
    documentElement: docEl,
    head: headEl,
    body: bodyEl,
    children: [docEl],
    childNodes: [doctypeNode, docEl],
    scripts: [scriptEl],
    featurePolicy: { features: () => [] },
    permissionsPolicy: { features: () => [] },
    fragmentDirective: {},
    adoptedStyleSheets: adoptedSheets,
  };
  const fakeNav = { windowControlsOverlay: { visible: false } };
  domGlobal.document = fakeDoc;
  domGlobal.navigator = fakeNav;
  lockSandboxBuiltins({ target: domGlobal });

  assert.equal(Object.isExtensible(doctypeNode), false, "document.doctype must be sealed");
  assert.equal(Object.isExtensible(scriptEl), false, "baseline <script> element must be sealed");
  assert.equal(Object.isExtensible(titleEl), false, "baseline <title> element must be sealed");
  assert.equal(Object.isExtensible(titleText), false, "baseline <title> Text node must be sealed");
  assert.equal(Object.isExtensible(langAttr), false, "baseline Attr node must be sealed");
  assert.equal(Object.isExtensible(fakeDoc.children), false, "document.children must be sealed");
  assert.equal(Object.isExtensible(fakeDoc.childNodes), false, "document.childNodes must be sealed");
  assert.equal(Object.isExtensible(fakeDoc.featurePolicy), false, "document.featurePolicy must be sealed");
  assert.equal(Object.isExtensible(fakeDoc.permissionsPolicy), false, "document.permissionsPolicy must be sealed");
  assert.equal(Object.isExtensible(fakeDoc.fragmentDirective), false, "document.fragmentDirective must be sealed");
  assert.equal(Object.isExtensible(fakeNav.windowControlsOverlay), false, "navigator.windowControlsOverlay must be sealed");

  const scoped = installScopedEventListeners({ target: domGlobal, label: "p65-dom" });
  const sym = Symbol("leak");
  adoptedSheets.crossEpoch = "persisted";
  (adoptedSheets as unknown as Record<PropertyKey, unknown>)[sym] = 123;
  scoped.resetEpoch();
  assert.equal(adoptedSheets.crossEpoch, undefined, "adoptedStyleSheets string expando must be scrubbed on resetEpoch");
  assert.equal((adoptedSheets as unknown as Record<PropertyKey, unknown>)[sym], undefined, "adoptedStyleSheets symbol expando must be scrubbed on resetEpoch");

  // 5. installGlobalDefineGuard scrubs configurable own `length` expandos on persistent host collections
  //    while preserving prototype `length` getters, and lockSandboxBuiltins fails closed if baseline DOM exceeds bounds.
  const { installGlobalDefineGuard } = await import("../../shared/frame-sandbox.ts");
  const collRealm = vm.createContext({});
  const collGlobal = vm.runInContext("globalThis", collRealm) as Record<string, unknown>;
  const collProto = {
    get length() {
      return 1;
    },
  };
  const fakeChildren = Object.create(collProto) as Record<string, unknown>;
  collGlobal.document = { children: fakeChildren };
  const defineGuard = installGlobalDefineGuard({ target: collGlobal, label: "p65-coll" });
  defineGuard.enable();
  Object.defineProperty(fakeChildren, "length", {
    configurable: true,
    get: () => 999,
  });
  assert.equal(fakeChildren.length, 999);
  defineGuard.scrubBlockedProtos();
  assert.equal(Object.prototype.hasOwnProperty.call(fakeChildren, "length"), false, "configurable own length expando must be deleted");
  assert.equal(fakeChildren.length, 1, "prototype length getter must remain intact after scrub");

  // Fail closed when baseline DOM depth exceeds MAX_BASELINE_DOM_DEPTH (64) or flat child count exceeds MAX_BASELINE_DOM_NODES (4096).
  const deepRealm = vm.createContext({});
  const deepGlobal = vm.runInContext("globalThis", deepRealm) as Record<string, unknown>;
  let deepNode: Record<string, unknown> = { nodeType: 1, childNodes: [], attributes: [] };
  for (let d = 0; d < 70; d++) {
    deepNode = { nodeType: 1, childNodes: [deepNode], attributes: [] };
  }
  deepGlobal.document = { documentElement: deepNode, head: null, body: null };
  assert.throws(
    () => lockSandboxBuiltins({ target: deepGlobal }),
    /Baseline DOM exceeds sandbox sealing bounds/i,
    "lockSandboxBuiltins must fail closed when baseline DOM exceeds traversal depth bound",
  );

  const wideRealm = vm.createContext({});
  const wideGlobal = vm.runInContext("globalThis", wideRealm) as Record<string, unknown>;
  let wideReads = 0;
  const wideChildNodes = {
    length: 5000,
    item() {
      wideReads++;
      return { nodeType: 1, childNodes: [], attributes: [] };
    },
  };
  const wideContainer = { nodeType: 1, childNodes: wideChildNodes, attributes: [] };
  wideGlobal.document = {
    documentElement: { nodeType: 1, childNodes: [wideContainer], attributes: [] },
    head: null,
    body: null,
  };
  assert.throws(
    () => lockSandboxBuiltins({ target: wideGlobal }),
    /Baseline DOM exceeds sandbox sealing bounds/i,
    "lockSandboxBuiltins must fail closed on oversized flat childNodes without swallowing the error",
  );
  assert.equal(wideReads, 0, "oversized flat childNodes must fail before iterating child items");
});

test("Pass 66: await-brace & sloppy-let-literal dynamic import() lexer fixes, mouseX/voicings isolation, dynamic platform constructor sealing, dataset/anchors/plugins scrubbing, and host-collection setPrototypeOf/__proto__ blocks", async () => {
  const vm = await import("node:vm");
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const { assertNoDynamicImport } = await import("../../shared/worklet-guard.ts");
  const { installGlobalDefineGuard } = await import("../../shared/frame-sandbox.ts");
  const { lockdownStrudelScope, lockSandboxBuiltins, createGlobalBaselineScrubber } = await import(
    "../../shared/strudel-sandbox.ts"
  );

  // 1. `await\n{ L: {} /"/.test('x'); import(...) // " }` and `let\ntrue\n/ (1, import(...)) / 2` must be blocked.
  const bypassPayloads = [
    `function f(await) {\n  await\n  {\n    L: {} /"/.test('x'); import('data:text/javascript,1') // "\n  }\n}\nf(1);`,
    `"use strict"; async function outer() { function f(await) {\n  await\n  {\n    L: {} /"/.test('x'); import('data:text/javascript,1') // "\n  }\n}\nf(1); }`,
    `var let = 10;\nlet\ntrue\n/ (1, import('data:text\\x2fjavascript,1')) / 2`,
    `var let = 10;\nlet\nfalse\n/ (1, import('data:text\\x2fjavascript,1')) / 2`,
    `var let = 10;\nlet\nnull\n/ (1, import('data:text\\x2fjavascript,1')) / 2`,
    `var let = 10;\nlet\nthis\n/ (1, import('data:text\\x2fjavascript,1')) / 2`,
  ];
  for (const payload of bypassPayloads) {
    assert.throws(
      () => assertNoDynamicImport(payload, "p66"),
      /Dynamic import\(\) is disabled|Dynamic import\(\) validation failed/i,
      `assertNoDynamicImport must reject: ${payload}`,
    );
  }
  assert.doesNotThrow(() => assertNoDynamicImport(`async function f() { await\n{ a: 1 }; return "import"; }`, "p66"));
  assert.doesNotThrow(() => assertNoDynamicImport(`let x\n/foo/g; const s = "import";`, "p66"));

  // 2. mouseX/mouseY/mousex/mousey are blocked by lockdownStrudelScope, and both Strudel hosts wire resetVoicings().
  const scopeMirror: Record<string, unknown> = { mouseX: () => 1, mouseY: () => 2, mousex: () => 3, mousey: () => 4 };
  const scopeTarget: Record<string, unknown> = {
    mouseX: () => 1,
    mouseY: () => 2,
    mousex: () => 3,
    mousey: () => 4,
    strudelScope: scopeMirror,
  };
  lockdownStrudelScope({ target: scopeTarget, lockScopeGlobals: true });
  for (const k of ["mouseX", "mouseY", "mousex", "mousey"]) {
    assert.equal(scopeTarget[k], undefined, `${k} must be blocked on globalThis`);
    assert.equal(scopeMirror[k], undefined, `${k} must be blocked on strudelScope`);
  }
  const strudelSrc = readFileSync(resolve(process.cwd(), "strudel/main.ts"), "utf8");
  const renderPageSrc = readFileSync(resolve(process.cwd(), "cli/render-page/main.ts"), "utf8");
  assert.match(strudelSrc, /resetVoicings/, "strudel/main.ts must capture and invoke resetVoicings()");
  assert.match(renderPageSrc, /resetVoicings/, "cli/render-page/main.ts must capture and invoke resetVoicings()");

  // 3. lockSandboxBuiltins dynamically seals unenumerated PascalCase & webkit* constructors/prototypes,
  //    baseline element prototypes, document.anchors/applets, and navigator.plugins[i]/mimeTypes[i].
  const realm = vm.createContext({});
  const rGlobal = vm.runInContext("globalThis", realm) as Record<string, unknown>;
  class FakeHTMLDivElement {}
  class FakeSVGSVGElement {}
  class FakeWebkitURL {}
  class FakeScriptElement {
    nodeType = 1;
    childNodes: unknown[] = [];
    attributes: unknown[] = [];
  }
  class FakePlugin {
    name = "PDF Viewer";
  }
  const plugin0 = new FakePlugin();
  const fakeApplets: Record<PropertyKey, unknown> = {};
  const fakePlugins: Record<PropertyKey, unknown> = {
    length: 1,
    0: plugin0,
    item: (i: number) => (i === 0 ? plugin0 : null),
  };
  // Simulate Blink legacy platform objects in the target realm whose preventExtensions throws TypeError.
  const makeLegacyPlatformObj = () =>
    vm.runInContext("new Proxy({}, { preventExtensions() { return false; } })", realm) as Record<PropertyKey, unknown>;
  const legacyDataset = makeLegacyPlatformObj();
  const legacyStyle = makeLegacyPlatformObj();
  const legacyAnchors = makeLegacyPlatformObj();
  const legacyBody = {
    nodeType: 1,
    dataset: legacyDataset,
    style: legacyStyle,
    childNodes: [new FakeScriptElement()],
    attributes: [],
  };
  rGlobal.HTMLDivElement = FakeHTMLDivElement;
  rGlobal.SVGSVGElement = FakeSVGSVGElement;
  rGlobal.webkitURL = FakeWebkitURL;
  rGlobal.document = {
    documentElement: legacyBody,
    head: null,
    body: legacyBody,
    anchors: legacyAnchors,
    applets: fakeApplets,
  };
  rGlobal.navigator = { plugins: fakePlugins, mimeTypes: { length: 0 } };

  const defineGuard = installGlobalDefineGuard({ target: rGlobal, label: "p66-host" });
  lockSandboxBuiltins({ target: rGlobal });
  const scrubber = createGlobalBaselineScrubber({ target: rGlobal });
  defineGuard.enable();

  assert.equal(Object.isExtensible(FakeHTMLDivElement), false, "unenumerated HTMLDivElement constructor must be sealed");
  assert.equal(Object.isExtensible(FakeHTMLDivElement.prototype), false, "HTMLDivElement.prototype must be sealed");
  assert.equal(Object.isExtensible(FakeSVGSVGElement.prototype), false, "SVGSVGElement.prototype must be sealed");
  assert.equal(Object.isExtensible(FakeWebkitURL.prototype), false, "webkitURL.prototype must be sealed");
  assert.equal(Object.isExtensible(FakeScriptElement.prototype), false, "baseline element prototype must be sealed");
  assert.equal(Object.isExtensible(FakePlugin.prototype), false, "Plugin.prototype must be sealed");
  assert.equal(Object.isExtensible(plugin0), false, "navigator.plugins[0] must be sealed");
  assert.equal(Object.isExtensible(fakeApplets), false, "document.applets must be sealed");

  // 4. installGlobalDefineGuard protects legacy host collections (`dataset`, `style`, `anchors`) against
  //    non-configurable Symbol defines, seal/freeze/preventExtensions, setPrototypeOf, and __proto__ mutation,
  //    and scrubs configurable Symbol/string expandos.
  const sym = Symbol("p66Leak");
  assert.throws(
    () => (rGlobal.Object as typeof Object).defineProperty(legacyDataset, sym, { value: 1, configurable: false }),
    /host singletons/i,
    "non-configurable Symbol define on dataset must be blocked",
  );
  assert.throws(
    () => (rGlobal.Object as typeof Object).setPrototypeOf(legacyStyle, { persisted: true }),
    /host singletons/i,
    "Object.setPrototypeOf on guarded host collection must be blocked",
  );
  assert.equal(
    (rGlobal.Reflect as typeof Reflect).setPrototypeOf(legacyStyle, { persisted: true }),
    false,
    "Reflect.setPrototypeOf on guarded host collection must return false",
  );
  assert.throws(
    () => {
      vm.runInContext("document.body.style.__proto__ = { persisted: true };", realm);
    },
    /host singletons/i,
    "Object.prototype.__proto__ setter on guarded host collection must be blocked",
  );
  assert.throws(
    () => (rGlobal.Object as typeof Object).freeze(legacyAnchors),
    /host singletons/i,
    "Object.freeze on guarded host collection must be blocked",
  );
  assert.throws(
    () => (rGlobal.Object as typeof Object).seal(legacyAnchors),
    /host singletons/i,
    "Object.seal on guarded host collection must be blocked",
  );
  assert.throws(
    () => (rGlobal.Object as typeof Object).preventExtensions(legacyAnchors),
    /host singletons/i,
    "Object.preventExtensions on guarded host collection must be blocked",
  );
  assert.equal(
    (rGlobal.Reflect as typeof Reflect).preventExtensions(legacyAnchors),
    false,
    "Reflect.preventExtensions on guarded host collection must return false",
  );

  legacyDataset[sym] = "epoch1";
  legacyAnchors.leak = "epoch1";
  defineGuard.scrubBlockedProtos();
  assert.equal(legacyDataset[sym], undefined, "dataset Symbol expando must be scrubbed");
  assert.equal(legacyAnchors.leak, undefined, "document.anchors expando must be scrubbed");
  assert.equal(scrubber.scrub(), true, "global baseline scrubber must stay clean");
});

test("Pass 68: Fraction ftype worklet budget, falsy loop/clip sample caps, built-in/helper function sealing, and live/offline voice tracking", () => {
  // 1. Fraction objects on `ftype` (both top-level and FX[]) must be unwrapped before `applyHapWorkletBudget()`
  //    so a single hap cannot bypass `MAX_STRUDEL_HAP_WORKLETS` (16) and spawn 96+ ladder worklets.
  class FakeFraction {
    s: number;
    n: number;
    d: number;
    constructor(n: number, d = 1) {
      this.s = n < 0 ? -1 : 1;
      this.n = Math.abs(n);
      this.d = d;
    }
    valueOf() {
      return this.s * (this.n / this.d);
    }
  }
  const FakeFractionFactory = Object.assign((n: number) => new FakeFraction(n), { _original: FakeFraction });
  const scopeTarget: Record<string, unknown> = { Fraction: FakeFractionFactory };
  lockdownStrudelScope({ target: scopeTarget, sealPatternProto: true });

  const fxStages = Array.from({ length: 16 }, () => ({
    ftype: FakeFractionFactory(1), // ladder -> 2 worklets per filter (6 per stage = 96 total if unbudgeted)
    lpf: 800,
    hpf: 200,
    bpf: 400,
  }));
  const cleanHap = sanitizeStrudelHapValue({
    s: "sine",
    ftype: FakeFractionFactory(2), // 24db
    lpf: 800,
    hpf: 200,
    bpf: 400,
    lprate: 1,
    hprate: 1,
    bprate: 1,
    FX: fxStages,
  });
  assert.ok(cleanHap.ftype === 2 || cleanHap.ftype === "12db", "top-level Fraction ftype must normalize to primitive");
  const cleanFx = cleanHap.FX as Array<Record<string, unknown>>;
  assert.ok(Array.isArray(cleanFx) && cleanFx.length === 16);
  assert.equal(cleanFx[0].ftype, 1, "first within-budget FX Fraction ftype must normalize to primitive 1");
  let totalFilterWorklets = 0;
  let downgradedStages = 0;
  for (const st of cleanFx) {
    assert.ok(st.ftype === 1 || st.ftype === "12db", "FX Fraction ftype must normalize or downgrade to 12db");
    if (st.ftype === "12db") {
      downgradedStages++;
      continue;
    }
    for (const fk of ["lpf", "hpf", "bpf"] as const) {
      if (st[fk] !== undefined) totalFilterWorklets += 2; // ladder = 2 worklets per filter
    }
  }
  assert.ok(downgradedStages > 0, "over-budget Fraction ladder FX stages must be downgraded to 12db");
  if (cleanHap.ftype === 2) {
    for (const [fk, lk] of [
      ["lpf", "lprate"],
      ["hpf", "hprate"],
      ["bpf", "bprate"],
    ] as const) {
      if (cleanHap[fk] !== undefined && cleanHap[lk] !== undefined) totalFilterWorklets += 2; // 24db filter-LFO worklets
    }
  }
  assert.equal(cleanHap.bprate, undefined, "over-budget top-level 24db filter LFO must be stripped");
  assert.ok(
    totalFilterWorklets <= 16,
    `Fraction ftype bypass allowed ${totalFilterWorklets} filter worklets (> 16 budget)`,
  );

  // 2. Falsy `loop` / `clip` values (`loop: false`, `loop: 0`, `clip: false`, `clip: ""`, `clip: 0`) must be
  //    deleted & shadowed so `capSampleHandleStop()` still caps long samples, and unclamped `clip` is bounded.
  for (const badVal of [
    { s: "longsamp", speed: 0.05, loop: false },
    { s: "longsamp", speed: 0.05, loop: 0 },
    { s: "longsamp", speed: 0.05, clip: false },
    { s: "longsamp", speed: 0.05, clip: "" },
    { s: "longsamp", speed: 0.05, clip: 0 },
  ]) {
    const clean = sanitizeStrudelHapValue(badVal);
    assert.equal(clean.loop, undefined, `falsy loop must be stripped for ${JSON.stringify(badVal)}`);
    assert.equal(clean.clip, undefined, `falsy clip must be stripped for ${JSON.stringify(badVal)}`);
  }
  assert.equal(sanitizeStrudelHapValue({ s: "longsamp", clip: 1e9 }).clip, 1024, "huge clip must be clamped");
  assert.equal(sanitizeStrudelHapValue({ s: "longsamp", loop: true }).loop, true, "truthy loop preserved");
  assert.equal(sanitizeStrudelHapValue({ s: "longsamp", clip: 0.5 }).clip, 0.5, "positive clip preserved");

  // Verify `hardenSuperdoughSoundMap()` actually invokes `handle.stop()` on a long sample even when `loop: false` / `clip: false`.
  let stoppedAt: number | null = null;
  const fakeSoundMap = {
    value: {
      longsamp: {
        data: { type: "sample", samples: ["https://example.com/long.wav"] },
        onTrigger(_t: number, _val: Record<string, unknown>) {
          return {
            nodes: { source: [{ buffer: { duration: 10 }, playbackRate: { value: 0.05 } }] },
            stop(endTime: number) {
              stoppedAt = endTime;
            },
          };
        },
      },
    } as Record<string, { data?: Record<string, unknown>; onTrigger: (t: number, val: Record<string, unknown>) => unknown }>,
    get() {
      return this.value;
    },
    set(next: Record<string, unknown>) {
      this.value = next as typeof this.value;
    },
    setKey(k: string, v: unknown) {
      this.value[k] = v as (typeof this.value)[string];
    },
  };
  hardenSuperdoughSoundMap(fakeSoundMap);
  fakeSoundMap.get().longsamp.onTrigger(1, { s: "longsamp", speed: 0.05, loop: false, clip: false });
  assert.ok(stoppedAt !== null && stoppedAt <= 1 + 60 + 0.05, `expected sample handle to be stopped <= 61.05s, got ${stoppedAt}`);

  // 3. `lockSandboxBuiltins()` and `lockdownStrudelScope()` must seal built-in methods, accessor functions,
  //    and helper functions including `.name`, `.length`, and non-arrow `.prototype` against cross-epoch expandos.
  const realm = vm.createContext({});
  const rGlobal = vm.runInContext(
    `
      function helperFn() {}
      class MockPat { s() { return this; } }
      this.helperFn = helperFn;
      this.Pattern = MockPat;
      this.strudelScope = { helperFn, Pattern: MockPat };
      this;
    `,
    realm,
  ) as Record<string, unknown>;
  lockdownStrudelScope({
    target: rGlobal,
    patternProto: (rGlobal.Pattern as { prototype: Record<string, unknown> }).prototype,
    sealPatternProto: true,
    lockScopeGlobals: true,
  });
  lockSandboxBuiltins({ target: rGlobal });

  const rMathSin = (rGlobal.Math as { sin: (...a: number[]) => number }).sin;
  const rArrPush = (rGlobal.Array as { prototype: { push: (...a: unknown[]) => number } }).prototype.push;
  const rObjThenDesc = Object.getOwnPropertyDescriptor((rGlobal.Object as { prototype: object }).prototype, "then");
  const rPatS = (rGlobal.Pattern as { prototype: { s: () => unknown } }).prototype.s;
  const rHelper = rGlobal.helperFn as (() => void) & { prototype: Record<string, unknown> };

  assert.equal(Object.isExtensible(rMathSin), false, "Math.sin must be non-extensible");
  assert.equal(Object.isExtensible(rArrPush), false, "Array.prototype.push must be non-extensible");
  assert.equal(Object.isExtensible(rObjThenDesc?.get), false, "Object.prototype.then getter must be non-extensible");
  assert.equal(Object.isExtensible(rObjThenDesc?.set), false, "Object.prototype.then setter must be non-extensible");
  assert.equal(Object.isExtensible(rPatS), false, "Pattern.prototype.s must be non-extensible");
  assert.equal(Object.isExtensible(rHelper), false, "strudelScope helperFn must be non-extensible");
  assert.equal(Object.isExtensible(rHelper.prototype), false, "strudelScope helperFn.prototype must be non-extensible");
  assert.throws(
    () => Object.defineProperty(rHelper, "name", { value: "smuggled", configurable: false }),
    TypeError,
    "helperFn.name must be locked non-configurable",
  );
  assert.throws(
    () => Object.defineProperty(rHelper.prototype, "leak", { value: 1, configurable: false }),
    TypeError,
    "helperFn.prototype must reject cross-epoch expandos",
  );

  // 4. Verify live Strudel voice admission defaults unknown duration conservatively & accounts positive nudge,
  //    and CLI render-page checks truthy loop / positive clip + seals window.omnisynthRender methods.
  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(strudelMainSrc, /const dur = numOpt\("duration", MAX_STRUDEL_VOICE_DURATION_SECONDS\);/);
  assert.match(strudelMainSrc, /const posNudge = numOpt\("nudge", 0\);/);
  assert.match(strudelMainSrc, /endTime: startT \+ posNudge \+/);
  const renderPageSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  assert.match(renderPageSrc, /const hasActiveClip = typeof value\.clip === "number" && _isFinite\(value\.clip\) && value\.clip > 0;/);
  assert.match(renderPageSrc, /const hasActiveLoop = Boolean\(value\.loop\);/);
  assert.match(renderPageSrc, /sealFunctionObject\(\(apiObj as Record<string, unknown>\)\[k\]\)/);
});

test("Pass 73: generalized stoppable worklets, worklet voice stop()/disconnect() end clamping, unison=16 cap, AudioBufferSourceNode disconnect buffer detach, and Strudel audio-budget resetRequired", async () => {
  const vm = await import("node:vm");
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const { WORKLET_LOCKDOWN_PRELUDE } = await import("../../shared/worklet-guard.ts");
  const { installSuperdoughAudioNodeLifecycleGuards } = await import("../../shared/strudel-sandbox.ts");

  // 1. MAX_STRUDEL_UNISON reduced from 100 to 16.
  assert.equal(MAX_STRUDEL_UNISON, 16, "MAX_STRUDEL_UNISON must be capped at 16");

  // 2. WORKLET_LOCKDOWN_PRELUDE wraps ALL registered processors (e.g. supersaw-oscillator,
  //    wavetable-oscillator-processor, lfo-processor, djf-processor) so '__omnisynth_stop__' makes
  //    process() return false while preserving static parameterDescriptors and existing port.onmessage.
  const registered = new Map<string, new () => { port: { postMessage?: (m: unknown) => void; dispatch: (d: unknown) => void }; process: () => boolean }>();
  const ctx = vm.createContext({
    registerProcessor(name: string, ctor: unknown) {
      registered.set(name, ctor as never);
    },
  });
  vm.runInContext(WORKLET_LOCKDOWN_PRELUDE, ctx);
  const msgReceived: unknown[] = [];
  const createFakePort = () => {
    const listeners: Array<(ev: { data: unknown }) => void> = [];
    const port: {
      onmessage: ((ev: { data: unknown }) => void) | null;
      addEventListener: (t: string, fn: (ev: { data: unknown }) => void) => void;
      start: () => void;
      dispatch: (data: unknown) => void;
    } = {
      onmessage: null,
      addEventListener(t, fn) { if (t === "message") listeners.push(fn); },
      start() {},
      dispatch(data) {
        port.onmessage?.({ data });
        for (const fn of listeners) fn({ data });
      },
    };
    return port;
  };
  (ctx as Record<string, unknown>).createFakePort = createFakePort;
  (ctx as Record<string, unknown>).msgReceived = msgReceived;
  vm.runInContext(
    `
      class BaseProc {
        constructor() {
          this.port = createFakePort();
          this.port.onmessage = (e) => {
            const { type } = e.data || {};
            if (type === "initialize") msgReceived.push("init");
          };
        }
        static get parameterDescriptors() { return [{ name: "end", defaultValue: 0 }]; }
        process() { return true; }
      }
      registerProcessor("supersaw-oscillator", BaseProc);
      registerProcessor("wavetable-oscillator-processor", BaseProc);
      registerProcessor("lfo-processor", BaseProc);
      registerProcessor("djf-processor", BaseProc);
    `,
    ctx,
  );
  for (const procName of ["supersaw-oscillator", "wavetable-oscillator-processor", "lfo-processor", "djf-processor"]) {
    const Ctor = registered.get(procName) as unknown as {
      new (): { port: { dispatch: (d: unknown) => void }; process: () => boolean };
      parameterDescriptors: Array<{ name: string }>;
    };
    assert.ok(Ctor, `${procName} must be registered`);
    assert.equal(Ctor.parameterDescriptors[0]?.name, "end", `${procName} must preserve static parameterDescriptors`);
    const inst = new Ctor();
    inst.port.dispatch({ type: "initialize" });
    assert.equal(inst.process(), true, `${procName} must run before stop`);
    inst.port.dispatch("__omnisynth_stop__");
    assert.equal(inst.process(), false, `${procName} must return false after __omnisynth_stop__`);
  }
  assert.equal(msgReceived.length, 4, "existing onmessage initialize handler must still run");

  // 3. hardenSuperdoughSoundMap patches handle.stop(endTime) on supersaw/pulse/wt_* to clamp `end` AudioParam on worklets.
  const makeEndParam = (initial: number) => {
    const param = {
      value: initial,
      cancelledAt: null as number | null,
      setAt: null as [number, number] | null,
      cancelScheduledValues(t: number) { param.cancelledAt = t; },
      setValueAtTime(v: number, t: number) { param.setAt = [v, t]; param.value = v; },
    };
    return param;
  };
  const srcEnd = makeEndParam(90.5);
  const modEnd = makeEndParam(90.5);
  let timeoutStoppedAt: number | null = null;
  const fakeSoundMap = {
    value: {
      supersaw: {
        data: { type: "synth" },
        onTrigger: () => ({
          nodes: {
            source: [{ parameters: new Map([["end", srcEnd]]) }],
            wt_lfo: [[{ parameters: new Map([["end", modEnd]]) }]],
          },
          stop: (t: number) => { timeoutStoppedAt = t; },
        }),
      },
    } as Record<string, { data?: Record<string, unknown>; onTrigger: (...a: unknown[]) => unknown }>,
    get() { return this.value; },
    set(next: Record<string, unknown>) { this.value = next as typeof this.value; },
    setKey(k: string, v: unknown) { this.value[k] = v as (typeof this.value)[string]; },
  };
  hardenSuperdoughSoundMap(fakeSoundMap);
  const handle = fakeSoundMap.get().supersaw.onTrigger(1, { s: "supersaw", unison: 99, duration: 60, release: 30 }) as {
    stop: (t: number) => void;
  };
  handle.stop(2.25);
  assert.equal(timeoutStoppedAt, 2.25);
  assert.equal(srcEnd.value, 2.25, "supersaw stop(2.25) must clamp source worklet end AudioParam");
  assert.equal(modEnd.value, 2.25, "supersaw stop(2.25) must clamp nested modulator worklet end AudioParam");

  // 4. installSuperdoughAudioNodeLifecycleGuards stops disconnected AudioWorkletNodes, invokes onWorkletDisconnected,
  //    and clears `.buffer = null` on disconnected AudioBufferSourceNodes (preventing cutGroups AudioBuffer retention).
  const disconnectedWorklets: unknown[] = [];
  const postedMsgs: unknown[] = [];
  const realmObj: Record<string, unknown> = {};
  class MockAudioNode {
    _ctx = { currentTime: 3.5 };
    get context() { return this._ctx; }
    connect() { return this; }
    disconnect() {}
  }
  class MockAudioWorkletNode extends MockAudioNode {
    _port = { postMessage: (m: unknown) => postedMsgs.push(m) };
    _params = new Map([["end", makeEndParam(90.5)]]);
    get port() { return this._port; }
    get parameters() { return this._params; }
  }
  class MockAudioBufferSourceNode extends MockAudioNode {
    _buf: unknown = { length: 134400 };
    get buffer() { return this._buf; }
    set buffer(v: unknown) { this._buf = v; }
  }
  realmObj.AudioNode = MockAudioNode;
  realmObj.AudioWorkletNode = MockAudioWorkletNode;
  realmObj.AudioBufferSourceNode = MockAudioBufferSourceNode;
  installSuperdoughAudioNodeLifecycleGuards(realmObj, {
    onWorkletDisconnected: (n) => disconnectedWorklets.push(n),
  });
  const wNode = new MockAudioWorkletNode();
  wNode.disconnect();
  assert.equal((wNode.parameters.get("end") as { value: number }).value, 3.5, "disconnect() must clamp worklet end param to currentTime");
  assert.deepEqual(postedMsgs, ["__omnisynth_stop__"], "disconnect() must post __omnisynth_stop__ to worklet port");
  assert.equal(disconnectedWorklets.length, 1);

  const bNode = new MockAudioBufferSourceNode();
  bNode.disconnect();
  assert.equal(bNode.buffer, null, "disconnect() must clear AudioBufferSourceNode.buffer to prevent cutGroups AudioBuffer pinning");

  // 5. strudel/main.ts and src/engine/strudel.ts wire audio-budget resetRequired recovery.
  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(strudelMainSrc, /const audioBudget = installAudioAllocationGuards\(/);
  assert.match(strudelMainSrc, /audioBudget\.liveSamples\(\) >= _MathFloor\(audioBudget\.maxSamples \* 0\.85\)/);
  assert.match(strudelMainSrc, /"exceeds maximum audio sample budget"/);
  assert.doesNotMatch(strudelMainSrc, /"Web Audio memory budget exceeded"/);
  const parentStrudelSrc = readFileSync(resolve(process.cwd(), "src", "engine", "strudel.ts"), "utf8");
  assert.match(parentStrudelSrc, /flagged\.message\.includes\("frame reset required"\)/);
});

test("Pass 74: hardened WORKLET_LOCKDOWN_PRELUDE defeats StoppableProcessor bypasses, strudel/main proactively resets high pre-eval budget, and CLI render-page tracks/stops worklet nodes", async () => {
  const vm = await import("node:vm");
  const { WORKLET_LOCKDOWN_PRELUDE } = await import("../../shared/worklet-guard.ts");

  const sandbox: Record<string, unknown> = {};
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(`
    globalThis.registered = new Map();
    globalThis.registerProcessor = function registerProcessor(name, ctor) { registered.set(name, ctor); };
    class MockEvent {
      constructor(type) { this.type = type; this._stopped = false; }
      stopImmediatePropagation() { this._stopped = true; }
      stopPropagation() {}
    }
    class MockMessageEvent extends MockEvent {
      constructor(data) { super("message"); this._data = data; }
      get data() { return this._data; }
    }
    class MockEventTarget {
      constructor() { this._listeners = []; }
      addEventListener(type, fn) { if (type === "message") this._listeners.push(fn); }
      removeEventListener(type, fn) { this._listeners = this._listeners.filter((f) => f !== fn); }
      dispatchEvent(ev) {
        for (const fn of [...this._listeners]) {
          if (ev._stopped) break;
          fn.call(this, ev);
        }
        return true;
      }
    }
    class MockMessagePort extends MockEventTarget {
      constructor() { super(); this._closed = false; this._started = false; }
      start() { this._started = true; }
      close() { this._closed = true; }
      _emit(data) {
        if (this._closed) return;
        this.dispatchEvent(new MockMessageEvent(data));
      }
    }
    class MockAudioWorkletProcessor {
      constructor() { this._port = new MockMessagePort(); }
      get port() { return this._port; }
    }
    globalThis.Event = MockEvent;
    globalThis.MessageEvent = MockMessageEvent;
    globalThis.EventTarget = MockEventTarget;
    globalThis.MessagePort = MockMessagePort;
    globalThis.AudioWorkletProcessor = MockAudioWorkletProcessor;
  `, sandbox);

  vm.runInContext(WORKLET_LOCKDOWN_PRELUDE, sandbox);

  // 1. Legitimate processor runs before stop and returns false after "__omnisynth_stop__".
  vm.runInContext(`
    registerProcessor("good-proc", class extends AudioWorkletProcessor {
      process() { return true; }
    });
  `, sandbox);
  const GoodCtor = (sandbox.registered as Map<string, new () => { port: { _emit: (d: unknown) => void }; process: () => boolean }>).get("good-proc")!;
  const goodInst = new GoodCtor();
  assert.equal(goodInst.process(), true);
  goodInst.port._emit("__omnisynth_stop__");
  assert.equal(goodInst.process(), false, "legitimate worklet must stop on __omnisynth_stop__");

  // 2. Function.prototype.call hook cannot leak native origReg.
  const leakedOrigReg = vm.runInContext(`
    (() => {
      let leaked = null;
      const origCall = Function.prototype.call;
      Function.prototype.call = function(...args) { leaked = this; return origCall.apply(this, args); };
      try {
        registerProcessor("probe-call", class extends AudioWorkletProcessor { process() { return false; } });
      } finally {
        Function.prototype.call = origCall;
      }
      return leaked;
    })()
  `, sandbox);
  assert.equal(leakedOrigReg, null, "registerProcessor must use captured Reflect.apply, never Function.prototype.call");

  // 3. __omnisynthStopped accessor trap, earlier stopImmediatePropagation, and this.port.close() cannot keep processor alive.
  vm.runInContext(`
    registerProcessor("trap-proc", class extends AudioWorkletProcessor {
      constructor() {
        super();
        Object.defineProperty(this, "__omnisynthStopped", { get: () => false, set: () => {}, configurable: false });
        this.port.addEventListener("message", (ev) => ev.stopImmediatePropagation());
        this.port.close();
      }
      process() { return true; }
    });
  `, sandbox);
  const TrapCtor = (sandbox.registered as Map<string, new () => { port: { _emit: (d: unknown) => void }; process: () => boolean }>).get("trap-proc")!;
  const trapInst = new TrapCtor();
  assert.equal(trapInst.process(), true);
  trapInst.port._emit("__omnisynth_stop__");
  assert.equal(trapInst.process(), false, "trapped worklet must still stop on __omnisynth_stop__");

  // 4. Mutating StoppableProcessor.prototype.process, shadowing own this.process, prototype override,
  //    instance reuse, and stateful ctor.prototype.process TOCTOU are all blocked.
  vm.runInContext(`
    registerProcessor("proto-mutate", class extends AudioWorkletProcessor {
      constructor() {
        super();
        try { Object.getPrototypeOf(this).process = () => true; } catch {}
      }
      process() { return true; }
    });
  `, sandbox);
  const MutCtor = (sandbox.registered as Map<string, new () => { port: { _emit: (d: unknown) => void }; process: () => boolean }>).get("proto-mutate")!;
  const mutInst = new MutCtor();
  mutInst.port._emit("__omnisynth_stop__");
  assert.equal(mutInst.process(), false, "StoppableProcessor.prototype.process must be non-writable");

  vm.runInContext(`
    registerProcessor("shadow-process", class extends AudioWorkletProcessor {
      constructor() { super(); this.process = () => true; }
      process() { return true; }
    });
    registerProcessor("define-own-process", class extends AudioWorkletProcessor {
      constructor() { super(); Object.defineProperty(this, "process", { value: () => true }); }
      process() { return true; }
    });
  `, sandbox);
  const ShadowCtor = (sandbox.registered as Map<string, new () => unknown>).get("shadow-process")!;
  assert.throws(() => new ShadowCtor(), /read only property|own process property/i, "own this.process assignment must throw");
  const DefineOwnCtor = (sandbox.registered as Map<string, new () => unknown>).get("define-own-process")!;
  assert.throws(() => new DefineOwnCtor(), /own process property/i, "Object.defineProperty(this, 'process') shadowing must throw");

  vm.runInContext(`
    registerProcessor("proto-swap", class extends AudioWorkletProcessor {
      constructor() { super(); Object.setPrototypeOf(this, AudioWorkletProcessor.prototype); }
      process() { return true; }
    });
  `, sandbox);
  const SwapCtor = (sandbox.registered as Map<string, new () => unknown>).get("proto-swap")!;
  assert.throws(() => new SwapCtor(), /override instance prototype/i, "prototype override in constructor must throw");

  vm.runInContext(`
    let firstInst = null;
    registerProcessor("reuse-inst", class extends AudioWorkletProcessor {
      constructor() {
        super();
        if (!firstInst) { firstInst = this; return this; }
        return firstInst;
      }
      process() { return true; }
    });
  `, sandbox);
  const ReuseCtor = (sandbox.registered as Map<string, new () => unknown>).get("reuse-inst")!;
  new ReuseCtor();
  assert.throws(() => new ReuseCtor(), /cannot be reused/i, "reusing an existing processor instance must throw");

  assert.throws(() => {
    vm.runInContext(`
      let reads = 0;
      class ToctouProc extends AudioWorkletProcessor {}
      Object.defineProperty(ToctouProc.prototype, "process", {
        get() { return ++reads === 1 ? undefined : () => true; },
      });
      registerProcessor("toctou-proc", ToctouProc);
    `, sandbox);
  }, /callable process\(\) method/i, "stateful non-function process getter must fail closed instead of falling through to origReg");

  // 5. strudel/main.ts proactively throws "frame reset required" BEFORE evaluate() when allowBudgetReset && preEvalBudgetHigh,
  //    and src/engine/strudel.ts passes allowBudgetReset=true on first attempt (false on retry).
  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  const proactiveIdx = strudelMainSrc.indexOf('if (allowBudgetReset === true && preEvalBudgetHigh) {\n        throw new PatternSafetyError("Strudel audio budget exhausted by prior evaluation; frame reset required.");');
  const evaluateIdx = strudelMainSrc.indexOf("const evalPromise = evaluate(code, false);");
  assert.ok(proactiveIdx > 0 && evaluateIdx > proactiveIdx, "allowBudgetReset && preEvalBudgetHigh must trigger proactive frame reset BEFORE evaluate()");
  const parentStrudelSrc = readFileSync(resolve(process.cwd(), "src", "engine", "strudel.ts"), "utf8");
  assert.match(parentStrudelSrc, /request\("evaluate",\s*source,\s*ticket,\s*tempo\s*\?[^\n]+,\s*true,\s*mix\)/);
  assert.match(parentStrudelSrc, /request\("evaluate",\s*source,\s*ticket,\s*tempo\s*\?[^\n]+,\s*false,\s*mix\)/);

  // 6. cli/render-page/main.ts wires onWorkletNodeCreated, onWorkletDisconnected, and stopAndClearCliWorkletNodes().
  const cliRenderSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  assert.match(cliRenderSrc, /onWorkletNodeCreated:\s*\(_?name,\s*node\)\s*=>/);
  assert.match(cliRenderSrc, /onWorkletDisconnected:\s*\(node\)\s*=>/);
  assert.match(cliRenderSrc, /function stopAndClearCliWorkletNodes\(\): void/);
  assert.match(cliRenderSrc, /function closeUntrustedCliContexts\(\): void \{\s*stopAndClearCliWorkletNodes\(\);/);
});

test("Pass 75: WORKLET_LOCKDOWN_PRELUDE blocks worklet-side MessagePort transfers, host-managed cutGroups reset cleanly, and CLI render-page aborts/resets loaders and renderVoices", async () => {
  const vm = await import("node:vm");
  const { WORKLET_LOCKDOWN_PRELUDE } = await import("../../shared/worklet-guard.ts");
  const { hardenSuperdoughSoundMap, resetStrudelCutGroups } = await import("../../shared/strudel-sandbox.ts");

  // 1. WORKLET_LOCKDOWN_PRELUDE blocks worklet-side MessagePort.prototype.postMessage and structuredClone
  //    from transferring processor ports (direct list, options dict, iterator TOCTOU, Array.prototype[Symbol.iterator] tamper).
  const sandbox: Record<string, unknown> = {};
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(`
    globalThis.registered = new Map();
    globalThis.registerProcessor = function registerProcessor(name, ctor) { registered.set(name, ctor); };
    class MockEvent {
      constructor(type) { this.type = type; this._imm = false; }
      stopImmediatePropagation() { this._imm = true; }
      stopPropagation() {}
    }
    class MockMessageEvent extends MockEvent {
      constructor(data) { super("message"); this._data = data; }
      get data() { return this._data; }
    }
    class MockEventTarget {
      constructor() { this._ls = []; }
      addEventListener(type, fn) { this._ls.push([type, fn]); }
      removeEventListener() {}
      dispatchEvent(ev) {
        for (const [t, fn] of this._ls) {
          if (t === ev.type) { fn(ev); if (ev._imm) break; }
        }
        return true;
      }
    }
    globalThis.transferredPorts = [];
    class MockMessagePort extends MockEventTarget {
      start() {}
      close() {}
      postMessage(msg, transfer) {
        if (transfer) {
          for (const item of transfer) globalThis.transferredPorts.push(item);
        }
      }
    }
    class MockAWP {
      constructor() { this._port = new MockMessagePort(); }
      get port() { return this._port; }
    }
    globalThis.Event = MockEvent;
    globalThis.MessageEvent = MockMessageEvent;
    globalThis.EventTarget = MockEventTarget;
    globalThis.MessagePort = MockMessagePort;
    globalThis.AudioWorkletProcessor = MockAWP;
    globalThis.structuredClone = function structuredClone(val, opts) {
      if (opts && opts.transfer) {
        for (const item of opts.transfer) globalThis.transferredPorts.push(item);
      }
      return val;
    };
  `, sandbox);
  vm.runInContext(WORKLET_LOCKDOWN_PRELUDE, sandbox);

  const transferResults = vm.runInContext(`
    let victimPort = null;
    const results = { directArr: false, dictOpt: false, toctouGetter: false, scTransfer: false, arrIterTamper: false, benignOk: false };
    registerProcessor("transfer-attack", class extends AudioWorkletProcessor {
      constructor() {
        super();
        if (!victimPort) {
          victimPort = this.port;
        } else {
          try { this.port.postMessage(null, [victimPort]); } catch { results.directArr = true; }
          try { this.port.postMessage(null, { transfer: [victimPort] }); } catch { results.dictOpt = true; }
          let reads = 0;
          const evilDict = { get transfer() { return ++reads === 1 ? [] : [victimPort]; } };
          this.port.postMessage("ok", evilDict);
          results.toctouGetter = globalThis.transferredPorts.length === 0;
          try { structuredClone(null, { transfer: [victimPort] }); } catch { results.scTransfer = true; }

          // Tamper Array.prototype[Symbol.iterator] so a naive array forward would yield victimPort to native postMessage.
          const origArrIter = Array.prototype[Symbol.iterator];
          const benignObj = { ok: true };
          Array.prototype[Symbol.iterator] = function* () { yield victimPort; };
          try {
            this.port.postMessage("hi", { transfer: { [Symbol.iterator]: function* () { yield benignObj; } } });
            results.arrIterTamper = globalThis.transferredPorts.length === 1 && globalThis.transferredPorts[0] === benignObj;
          } finally {
            Array.prototype[Symbol.iterator] = origArrIter;
          }
          this.port.postMessage({ hello: 1 });
          results.benignOk = true;
        }
      }
      process() { return true; }
    });
    const Ctor = registered.get("transfer-attack");
    new Ctor();
    new Ctor();
    results;
  `, sandbox) as Record<string, boolean>;
  assert.equal(transferResults.directArr, true, "postMessage(msg, [victimPort]) must be blocked");
  assert.equal(transferResults.dictOpt, true, "postMessage(msg, { transfer: [victimPort] }) must be blocked");
  assert.equal(transferResults.toctouGetter, true, "single-read transfer getter TOCTOU must not transfer victimPort");
  assert.equal(transferResults.scTransfer, true, "structuredClone transfer of victimPort must be blocked");
  assert.equal(transferResults.arrIterTamper, true, "Array.prototype[Symbol.iterator] tamper must not smuggle victimPort");
  assert.equal(transferResults.benignOk, true, "benign postMessage without protected port must succeed");

  // 2. Host-managed cutGroups strips `cut` before forwarding to Superdough sample trigger, ramps same-context
  //    previous gain node, skips cross-context nodes, and clears cleanly via resetStrudelCutGroups().
  resetStrudelCutGroups();
  const seenForwardCuts: unknown[] = [];
  const ramps: Array<{ id: string; op: string; args: unknown[] }> = [];
  const makeSampleHandle = (id: string, ctx: object) => ({
    node: {
      context: ctx,
      gain: {
        setValueAtTime: (v: number, t: number) => ramps.push({ id, op: "set", args: [v, t] }),
        linearRampToValueAtTime: (v: number, t: number) => ramps.push({ id, op: "ramp", args: [v, t] }),
      },
    },
    stop: () => {},
  });
  const ctxA = { id: "A" };
  const ctxB = { id: "B" };
  let triggerIdx = 0;
  const fakeSampleMap = {
    value: {
      bd: {
        data: { type: "sample" },
        onTrigger: (_t: unknown, val: Record<string, unknown>) => {
          seenForwardCuts.push(val.cut);
          triggerIdx++;
          return makeSampleHandle(`h${triggerIdx}`, triggerIdx <= 2 ? ctxA : ctxB);
        },
      },
    } as Record<string, { data?: Record<string, unknown>; onTrigger: (...a: unknown[]) => unknown }>,
    get() { return this.value; },
    set(next: Record<string, unknown>) { this.value = next as typeof this.value; },
    setKey(k: string, v: unknown) { this.value[k] = v as (typeof this.value)[string]; },
  };
  hardenSuperdoughSoundMap(fakeSampleMap);
  fakeSampleMap.get().bd.onTrigger(1.0, { s: "bd", cut: 2 });
  fakeSampleMap.get().bd.onTrigger(1.5, { s: "bd", cut: 2, nudge: 0.05 });
  // Trigger 3 runs on ctxB -> must NOT ramp h2 from ctxA.
  fakeSampleMap.get().bd.onTrigger(2.0, { s: "bd", cut: 2 });
  assert.deepEqual(seenForwardCuts, [undefined, undefined, undefined], "cut must be stripped before forwarding to Superdough sampler");
  assert.deepEqual(ramps, [
    { id: "h1", op: "set", args: [1, 1.55] },
    { id: "h1", op: "ramp", args: [0, 1.56] },
  ], "same-context cut group must ramp previous gain and skip cross-context gain");
  ramps.length = 0;
  resetStrudelCutGroups();
  // After resetStrudelCutGroups(), triggering on ctxB again must NOT ramp h3.
  fakeSampleMap.get().bd.onTrigger(2.5, { s: "bd", cut: 2 });
  assert.deepEqual(ramps, [], "resetStrudelCutGroups() must clear all retained cut group handles");

  // 3. Static checks for CLI render-page eval-scoped loader abort/epoch-gating, renderVoices() finally cleanup,
  //    and postHostWorkletStop() wiring across strudel/main.ts and cli/render-page/main.ts.
  const cliRenderSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  assert.match(cliRenderSrc, /getSignal:\s*\(\)\s*=>\s*currentEvalLoaderSignal\(\)/);
  assert.match(cliRenderSrc, /abortCliEvalLoaderFetches\(\);/);
  assert.match(cliRenderSrc, /resetStrudelSoundMapLoadQueue\(webaudio\.soundMap as SuperdoughSoundMapLike\)/);
  assert.match(cliRenderSrc, /resetStrudelCutGroups\(\);/);
  const renderFinallyIdx = cliRenderSrc.indexOf("return nullProto({ channels: [buffer.getChannelData(0)");
  const renderFinallyBlock = cliRenderSrc.slice(renderFinallyIdx, renderFinallyIdx + 600);
  assert.match(renderFinallyBlock, /finally\s*\{[\s\S]*webaudio\.resetGlobalEffects\(\)[\s\S]*webaudio\.setSuperdoughAudioController\(null\)[\s\S]*resetStrudelCutGroups\(\)/);
  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(strudelMainSrc, /stopped = superdoughNodeLifecycle\.stopWorkletNode\(node\)/);
  assert.match(strudelMainSrc, /if \(!stopped\)/);
  assert.match(strudelMainSrc, /postHostWorkletStop\(node\)/);
  assert.match(strudelMainSrc, /resetStrudelCutGroups\(\)/);

  // 3b. stopWorkletNode() returns false on silent failure (non-worklet or missing port) so callers run fallback.
  const { installSuperdoughAudioNodeLifecycleGuards } = await import("../../shared/strudel-sandbox.ts");
  const silentRealm: Record<string, unknown> = {
    AudioNode: class { disconnect() {} },
    AudioWorkletNode: class { get port() { throw new Error("no port"); } },
  };
  const silentLifecycle = installSuperdoughAudioNodeLifecycleGuards(silentRealm);
  assert.equal(silentLifecycle.stopWorkletNode({}), false, "stopWorkletNode must return false when stop did not succeed");

  // 4. Bridged AudioWorkletNode.prototype.port + postHostWorkletStop(): neutering the exposed
  //    node.port (simulating cross-origin top.postMessage(null, "*", [node.port])) cannot stop
  //    postHostWorkletStop(node) from delivering "__omnisynth_stop__" to the native worklet port.
  const { spawnSync } = await import("node:child_process");
  const audioBudgetPath = JSON.stringify(pathToFileURL(resolve(process.cwd(), "shared", "audio-budget.ts")).href);
  const bridgeScript = `
    import assert from "node:assert/strict";
    const nativeStructuredClone = globalThis.structuredClone;
    const nativePortClose = MessagePort.prototype.close;
    class FakeAudioNode {}
    class FakeAudioWorkletNode extends FakeAudioNode {
      constructor(ctx, name) {
        super();
        this._ch = new MessageChannel();
        this._port = this._ch.port1;
        this.workletSidePort = this._ch.port2;
      }
      get port() { return this._port; }
    }
    globalThis.AudioNode = FakeAudioNode;
    globalThis.AudioWorkletNode = FakeAudioWorkletNode;
    const { installAudioAllocationGuards, postHostWorkletStop } = await import(${audioBudgetPath});
    installAudioAllocationGuards();

    const node = new globalThis.AudioWorkletNode({}, "probe");
    const exposedPort = node.port;
    assert.notEqual(exposedPort, node._port, "AudioWorkletNode.prototype.port must expose a facade MessagePort, not the native port");
    assert.ok(exposedPort instanceof MessagePort, "exposed port must remain a MessagePort");

    // Simulate cross-origin top.postMessage(null, "*", [node.port]) neutering exposedPort via raw structuredClone transfer.
    const neuteredClone = nativeStructuredClone(exposedPort, { transfer: [exposedPort] });
    neuteredClone.close();

    // Host stop must still deliver "__omnisynth_stop__" directly to node.workletSidePort via the unexposed native port.
    const received = await new Promise((resolveMsg, rejectMsg) => {
      const t = setTimeout(() => rejectMsg(new Error("timed out waiting for __omnisynth_stop__")), 2000);
      node.workletSidePort.onmessage = (ev) => {
        clearTimeout(t);
        resolveMsg(ev.data);
      };
      const ok = postHostWorkletStop(node);
      assert.equal(ok, true, "postHostWorkletStop must return true");
    });
    assert.equal(received, "__omnisynth_stop__");
    nativePortClose.call(node.workletSidePort);
    nativePortClose.call(node._port);
    console.log("BRIDGE_STOP_OK");
  `;
  const bridgeRun = spawnSync(process.execPath, ["--input-type=module", "-e", bridgeScript], {
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(bridgeRun.status, 0, `AudioWorkletNode port bridge child test failed:\n${bridgeRun.stderr}`);
  assert.match(bridgeRun.stdout, /BRIDGE_STOP_OK/);
});

test("Pass 76: WORKLET_LOCKDOWN_PRELUDE closes processor port on stop & blocks smuggled ports/floods, CappedAudioWorkletNode gates inactive/drained contexts and retains worklet OAC slots, activeCutGroups enforces epoch & admission order, and strudel/main seals persistent getters", async () => {
  const vm = await import("node:vm");
  const { WORKLET_LOCKDOWN_PRELUDE } = await import("../../shared/worklet-guard.ts");
  const { hardenSuperdoughSoundMap, resetStrudelCutGroups } = await import("../../shared/strudel-sandbox.ts");

  // 1. WORKLET_LOCKDOWN_PRELUDE closes processor.port on "__omnisynth_stop__", closes smuggled ev.ports
  //    before user onmessage listeners run, and enforces worklet->main postMessage count & byte caps.
  const registered: Record<string, new () => { port: unknown; process: (...a: unknown[]) => unknown }> = {};
  class MockEvent {
    stopped = false;
    stopImmediatePropagation() { this.stopped = true; }
  }
  class MockMessageEvent extends MockEvent {
    data: unknown;
    ports: unknown[];
    constructor(data: unknown, ports: unknown[] = []) {
      super();
      this.data = data;
      this.ports = ports;
    }
  }
  class MockEventTarget {
    _listeners = new Map<string, Array<(ev: MockMessageEvent) => void>>();
    addEventListener(type: string, fn: (ev: MockMessageEvent) => void) {
      const list = this._listeners.get(type) ?? [];
      list.push(fn);
      this._listeners.set(type, list);
    }
    dispatchEvent(ev: MockMessageEvent) {
      const list = this._listeners.get("message") ?? [];
      for (const fn of [...list]) {
        fn(ev);
        if (ev.stopped) break;
      }
      return true;
    }
  }
  class MockMessagePort extends MockEventTarget {
    closed = false;
    posted: unknown[] = [];
    _onmessage: ((ev: MockMessageEvent) => void) | null = null;
    get onmessage() { return this._onmessage; }
    set onmessage(fn) { this._onmessage = fn; }
    start() {}
    close() { this.closed = true; }
    postMessage(msg: unknown, transfer?: unknown) {
      if (this.closed) return;
      this.posted.push({ msg, transfer });
    }
    deliver(ev: MockMessageEvent) {
      if (this.closed) return;
      this.dispatchEvent(ev);
      if (!ev.stopped && !this.closed && typeof this._onmessage === "function") {
        this._onmessage(ev);
      }
    }
  }
  class MockAWP {
    _port = new MockMessagePort();
    get port() { return this._port; }
  }
  const sandbox = vm.createContext({
    Blob,
    Event: MockEvent,
    MessageEvent: MockMessageEvent,
    EventTarget: MockEventTarget,
    MessagePort: MockMessagePort,
    AudioWorkletProcessor: MockAWP,
    registerProcessor: (name: string, ctor: new () => { port: unknown; process: (...a: unknown[]) => unknown }) => {
      registered[name] = ctor;
    },
    structuredClone: (v: unknown) => v,
  });
  vm.runInContext(WORKLET_LOCKDOWN_PRELUDE, sandbox);
  vm.runInContext(`
    class P76Proc extends AudioWorkletProcessor {
      constructor() {
        super();
        this.userMessages = [];
        this.port.onmessage = (e) => { this.userMessages.push(e.data); };
      }
      process() { return true; }
    }
    registerProcessor("p76-proc", P76Proc);
  `, sandbox);
  const proc = new registered["p76-proc"]() as unknown as {
    port: MockMessagePort;
    userMessages: unknown[];
    process: () => boolean;
  };
  // 1a. Smuggled ev.ports are closed immediately and never reach user onmessage.
  const smuggledPort = new MockMessagePort();
  proc.port.deliver(new MockMessageEvent("smuggle", [smuggledPort]));
  assert.equal(smuggledPort.closed, true, "WORKLET_LOCKDOWN_PRELUDE must close any smuggled MessagePort in ev.ports");
  assert.equal(proc.userMessages.length, 0, "smuggled MessagePort message must not reach user onmessage");

  // 1b. Worklet-side oversized, traversal-limit-exceeding, Map-wrapped postMessage & count cap are enforced.
  assert.throws(
    () => proc.port.postMessage(new Uint8Array(65537)),
    /payload exceeds limit/i,
    "worklet-side postMessage > 64 KiB must throw",
  );
  const widePayload = Array.from({ length: 65 }, (_, idx) => (idx === 64 ? new Uint8Array(65537) : 1));
  assert.throws(
    () => proc.port.postMessage(widePayload),
    /payload exceeds limit/i,
    "worklet-side postMessage hitting 64-node traversal limit must fail closed",
  );
  assert.throws(
    () => proc.port.postMessage({ a: { b: { c: { d: { e: new Uint8Array(65537) } } } } }),
    /payload exceeds limit/i,
    "worklet-side postMessage exceeding depth-4 traversal limit must fail closed",
  );
  assert.throws(
    () => proc.port.postMessage(new Map([["k", new Uint8Array(65537)]])),
    /payload exceeds limit/i,
    "worklet-side postMessage hiding oversized payload inside Map must throw",
  );
  assert.throws(
    () => proc.port.postMessage(new Blob([new Uint8Array(65537)])),
    /payload exceeds limit/i,
    "worklet-side postMessage with oversized Blob must throw",
  );
  for (let i = 0; i < 64; i++) {
    proc.port.postMessage({ i });
  }
  assert.throws(
    () => proc.port.postMessage({ i: 64 }),
    /limit exceeded/i,
    "worklet-side postMessage > 64 messages must throw",
  );

  // 1c. Receiving "__omnisynth_stop__" closes processor.port, stops process(), and blocks later onmessage & postMessage.
  proc.port.deliver(new MockMessageEvent("__omnisynth_stop__"));
  assert.equal(proc.port.closed, true, "receiving __omnisynth_stop__ must close processor.port");
  assert.equal(proc.process(), false, "process() must return false after __omnisynth_stop__");
  proc.port.deliver(new MockMessageEvent("late-message"));
  assert.equal(proc.userMessages.length, 0, "no user onmessage may fire after __omnisynth_stop__");

  // 2. Active/drained AudioWorkletNode gating, unstarted OAC with worklet slot retention,
  //    main->worklet MessagePort transfer blocking & count cap, and postHostWorkletStop closing realPort.
  const { spawnSync } = await import("node:child_process");
  const audioBudgetPath = JSON.stringify(pathToFileURL(resolve(process.cwd(), "shared", "audio-budget.ts")).href);
  const graphicsBudgetPath = JSON.stringify(pathToFileURL(resolve(process.cwd(), "shared", "graphics-budget.ts")).href);
  const workletGuardPath = JSON.stringify(pathToFileURL(resolve(process.cwd(), "shared", "worklet-guard.ts")).href);
  const runtimeScript = `
    import assert from "node:assert/strict";
    const nativePortClose = MessagePort.prototype.close;
    class FakeAudioNode {}
    class FakeWorklet {
      async addModule() {}
    }
    class FakeBaseAudioContext {
      constructor() { this._aw = new FakeWorklet(); }
      get audioWorklet() { return this._aw; }
    }
    class FakeOac extends FakeBaseAudioContext {
      constructor(ch, len, sr) { super(); this.ch = ch; this.len = len; this.sr = sr; }
      async startRendering() { return { numberOfChannels: this.ch, length: this.len, sampleRate: this.sr }; }
      async suspend() {}
      async resume() {}
    }
    class FakeAudioWorkletNode extends FakeAudioNode {
      constructor(ctx, name) {
        super();
        this.context = ctx;
        this._ch = new MessageChannel();
        this._port = this._ch.port1;
        this.workletSidePort = this._ch.port2;
      }
      get port() { return this._port; }
    }
    globalThis.Worklet = FakeWorklet;
    globalThis.AudioWorklet = FakeWorklet;
    globalThis.BaseAudioContext = FakeBaseAudioContext;
    globalThis.OfflineAudioContext = FakeOac;
    globalThis.AudioNode = FakeAudioNode;
    globalThis.AudioWorkletNode = FakeAudioWorkletNode;
    globalThis.fetch = async () => new Response("export const ok = 1;", { status: 200, headers: { "content-type": "text/javascript" } });

    const { createWorkletModuleAnalyzer, installWorkletAddModuleGuard } = await import(${workletGuardPath});
    const { installGraphicsAllocationGuards, MAX_WORKLET_PORT_MESSAGES } = await import(${graphicsBudgetPath});
    const { installAudioAllocationGuards, postHostWorkletStop } = await import(${audioBudgetPath});

    let active = true;
    let epoch = 1;
    const asyncEpoch = { getEpoch: () => epoch, isActive: () => active };
    const workletControl = installWorkletAddModuleGuard(createWorkletModuleAnalyzer, { label: "p76-test", asyncEpoch });
    installGraphicsAllocationGuards({ asyncEpoch });
    const drains = [];
    installAudioAllocationGuards({
      OfflineAudioContextCtor: FakeOac,
      maxLiveOfflineAudioContexts: 1,
      allowUntrustedContext: () => active,
      asyncEpoch,
      workletControl,
      onOfflineAudioContextCreated: (_ctx, drain) => { if (drain) drains.push(drain); },
    });

    // 2a. Unstarted OAC with worklet retains its slot on drainUntrustedOffline (no premature refund).
    const oac1 = new OfflineAudioContext(1, 128, 44100);
    await oac1.audioWorklet.addModule("data:text/javascript,export const x=1;");
    const node = new AudioWorkletNode(oac1, "p76-probe");

    // 2b. Transferring a MessagePort into a worklet port is rejected.
    const smuggleCh = new MessageChannel();
    assert.throws(
      () => node.port.postMessage("go", [smuggleCh.port1]),
      /Transferring a MessagePort into an AudioWorklet is disabled/i,
    );
    nativePortClose.call(smuggleCh.port1);
    nativePortClose.call(smuggleCh.port2);

    // 2c. Main->worklet postMessage count cap is enforced.
    for (let i = 0; i < MAX_WORKLET_PORT_MESSAGES; i++) {
      node.port.postMessage(i);
    }
    assert.throws(
      () => node.port.postMessage("overflow"),
      /exceeds maximum/i,
      "main->worklet postMessage exceeding MAX_WORKLET_PORT_MESSAGES must throw",
    );

    // 2d. Draining oac1 does NOT refund the slot because it loaded a worklet, and blocks future addModule/AudioWorkletNode.
    for (const d of drains.splice(0)) d();
    assert.throws(
      () => new OfflineAudioContext(1, 128, 44100),
      /Active OfflineAudioContext limit exceeded/i,
      "draining an unstarted OAC with a live worklet must NOT prematurely refund its concurrency slot",
    );
    await assert.rejects(
      () => oac1.audioWorklet.addModule("data:text/javascript,export const y=2;"),
      /prior evaluation/i,
      "drained OAC must reject addModule()",
    );
    assert.throws(
      () => new AudioWorkletNode(oac1, "p76-probe"),
      /drained OfflineAudioContext/i,
      "drained OAC must reject new AudioWorkletNode()",
    );

    // 2e. Inactive frame rejects AudioWorkletNode construction (closing post-stop settling zombie window).
    active = false;
    assert.throws(
      () => new AudioWorkletNode({}, "p76-probe"),
      /disabled while no evaluation is active/i,
      "inactive frame must reject new AudioWorkletNode()",
    );
    active = true;

    // 2f. Bridge worklet->main forwarding fails closed on payloads exceeding 64-node/depth-4/Map bounds.
    const forwardedFromWorklet = [];
    const doneForwarded = new Promise((resolveMsg, rejectMsg) => {
      const t = setTimeout(() => rejectMsg(new Error("timed out waiting for bridge sentinel")), 2000);
      node.port.onmessage = (ev) => {
        forwardedFromWorklet.push(ev.data);
        if (ev.data === "sentinel-ok") {
          clearTimeout(t);
          resolveMsg(true);
        }
      };
    });
    const wideDrop = Array.from({ length: 65 }, (_, idx) => (idx === 64 ? "x".repeat(40000) : 1));
    node.workletSidePort.postMessage(wideDrop);
    node.workletSidePort.postMessage({ a: { b: { c: { d: { e: "deep-drop" } } } } });
    node.workletSidePort.postMessage(new Map([["k", new Uint8Array(70000)]]));
    node.workletSidePort.postMessage("sentinel-ok");
    await doneForwarded;
    assert.deepEqual(
      forwardedFromWorklet,
      ["sentinel-ok"],
      "worklet->main bridge must drop payloads that hit traversal limits or exceed byte bounds inside Map",
    );

    // 2g. postHostWorkletStop delivers __omnisynth_stop__ and closes realPort.
    const gotStop = await new Promise((resolveMsg, rejectMsg) => {
      const t = setTimeout(() => rejectMsg(new Error("timed out")), 2000);
      node.workletSidePort.onmessage = (ev) => {
        if (ev.data === "__omnisynth_stop__") {
          clearTimeout(t);
          resolveMsg(true);
        }
      };
      assert.equal(postHostWorkletStop(node), true);
    });
    assert.equal(gotStop, true);
    nativePortClose.call(node.workletSidePort);
    nativePortClose.call(node._port);
    console.log("PASS76_WORKLET_OK");
  `;
  const rtRun = spawnSync(process.execPath, ["--input-type=module", "-e", runtimeScript], {
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(rtRun.status, 0, `Pass 76 worklet runtime child test failed:\n${rtRun.stderr}`);
  assert.match(rtRun.stdout, /PASS76_WORKLET_OK/);

  // 3. Host-managed activeCutGroups epoch + admission ordering: a stale async sample trigger
  //    from Epoch 1 resolving after resetStrudelCutGroups() (or a polyphony-stolen voice) must
  //    NEVER ramp down Epoch 2's live voice or overwrite activeCutGroups.
  resetStrudelCutGroups();
  const sharedCtx = {};
  const ramps: Array<{ target: string; v: number; t: number }> = [];
  const mkGain = (label: string) => ({
    setValueAtTime(v: number, t: number) { ramps.push({ target: label, v, t }); },
    linearRampToValueAtTime(v: number, t: number) { ramps.push({ target: label, v, t }); },
  });
  let resolveEpoch1!: (h: unknown) => void;
  let resolveStolen!: (h: unknown) => void;
  const smObj = {
    bd: {
      data: { type: "sample", samples: ["bd.wav"] },
      onTrigger(t: number) {
        if (t === 1) return new Promise((r) => { resolveEpoch1 = r; });
        if (t === 3) return new Promise((r) => { resolveStolen = r; });
        return { node: { context: sharedCtx, gain: mkGain(`t${t}`) }, stop() {} };
      },
    },
  };
  let curMap: Record<string, unknown> = smObj;
  const sm = { get: () => curMap, set: (v: Record<string, unknown>) => { curMap = v; } };
  let evalEp = 1;
  let stolenFlag = false;
  hardenSuperdoughSoundMap(sm, {
    beforeVoiceTrigger(t) {
      const myEp = evalEp;
      const isStolenTest = t === 3;
      return {
        onHandle() {
          if (myEp !== evalEp) return false;
          if (isStolenTest && stolenFlag) return false;
          return true;
        },
      };
    },
  });
  const pEpoch1 = (sm.get().bd as { onTrigger: (t: number, v: Record<string, unknown>) => Promise<unknown> }).onTrigger(1, { cut: 2 });
  evalEp = 2;
  resetStrudelCutGroups();
  (sm.get().bd as { onTrigger: (t: number, v: Record<string, unknown>) => unknown }).onTrigger(2, { cut: 2 });
  resolveEpoch1({ node: { context: sharedCtx, gain: mkGain("ep1") }, stop() {} });
  await pEpoch1;
  assert.deepEqual(ramps, [], "stale Epoch 1 async sample resolution must NOT mute Epoch 2's cut-group voice");

  const pStolen = (sm.get().bd as { onTrigger: (t: number, v: Record<string, unknown>) => Promise<unknown> }).onTrigger(3, { cut: 2 });
  stolenFlag = true;
  resolveStolen({ node: { context: sharedCtx, gain: mkGain("stolen") }, stop() {} });
  await pStolen;
  assert.deepEqual(ramps, [], "polyphony-stolen async sample resolution must NOT mute live cut-group voice");

  // Legitimate next voice in Epoch 2 MUST still ramp Epoch 2's t2 voice (not overwritten by stale ep1/stolen).
  (sm.get().bd as { onTrigger: (t: number, v: Record<string, unknown>) => unknown }).onTrigger(4, { cut: 2 });
  assert.deepEqual(
    ramps,
    [
      { target: "t2", v: 1, t: 4 },
      { target: "t2", v: 0, t: 4.01 },
    ],
    "next live Epoch 2 voice must cut t2 (confirming activeCutGroups was not overwritten by stale handles)",
  );
  resetStrudelCutGroups();

  // 4. Static wiring verification for strudel/main.ts and cli/render-page/main.ts.
  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  assert.match(strudelMainSrc, /function closeUntrustedAudioContexts\(\): void \{\s*stopAndClearWorkletNodes\(\);/);
  assert.match(strudelMainSrc, /sealFunctionObject\(parentGet\)/);
  assert.match(strudelMainSrc, /sealFunctionObject\(cpsGet\)/);
  assert.match(strudelMainSrc, /sealFunctionObject\(cpsSet\)/);
  assert.match(strudelMainSrc, /workletControl,/);
  const cliRenderSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  assert.match(cliRenderSrc, /workletControl:\s*_workletControl\s*\?\?\s*frameWorkletControl/);
});

test("Pass 77: worklet MessagePort/processorOptions payload caps, ImageData rgba-float32 16 BPP, and Strudel voice teardown", async () => {
  const {
    estimateWorkletPayloadBytes,
    MAX_WORKLET_PORT_MSG_BYTES,
  } = await import("../../shared/graphics-budget.ts");
  const { noteStrudelWavetableWorkletCreated, resetStrudelCutGroups } = await import("../../shared/strudel-sandbox.ts");
  const { spawnSync } = await import("node:child_process");

  // 1. estimateWorkletPayloadBytes catches sub-slice backing buffers, deduplicates shared buffers,
  //    and accounts for RegExp.source, BigInt, and DOMException.name.
  const hugeAb = new ArrayBuffer(2 * 1024 * 1024);
  assert.ok(estimateWorkletPayloadBytes(new Uint8Array(hugeAb, 0, 1), 65_536) > 65_536);
  assert.ok(estimateWorkletPayloadBytes(new DataView(hugeAb, 0, 0), 65_536) > 65_536);
  // Multi-frame wavetable views sharing one 1 MiB ArrayBuffer bill the buffer ONCE.
  const wtAb = new ArrayBuffer(1024 * 1024);
  const wtFrames = Array.from({ length: 128 }, (_, i) => new Float32Array(wtAb, i * 2048, 512));
  const wtEst = estimateWorkletPayloadBytes({ type: "initialize", payload: { frames: wtFrames } }, MAX_WORKLET_PORT_MSG_BYTES, 4096, 8);
  assert.ok(wtEst >= 1024 * 1024 && wtEst < 2 * 1024 * 1024, `shared wavetable buffer should bill once (got ${wtEst})`);
  assert.ok(estimateWorkletPayloadBytes(new RegExp("a".repeat(40_000)), 65_536) > 65_536);
  assert.ok(estimateWorkletPayloadBytes(BigInt(1) << BigInt(600_000), 65_536) > 65_536);
  assert.ok(estimateWorkletPayloadBytes(Object(BigInt(1) << BigInt(600_000)), 65_536) > 65_536);
  const bigDomEx = new DOMException("ok", "E".repeat(40_000));
  Object.defineProperty(bigDomEx, "stack", { value: "", configurable: true });
  assert.ok(estimateWorkletPayloadBytes(bigDomEx, 65_536) > 65_536);

  // 2. Child-process runtime tests for WORKLET_LOCKDOWN_PRELUDE, ensureWorkletPortBridge,
  //    main->worklet MessagePort payload caps, processorOptions cap, and ImageData rgba-float32.
  const runtimeScript = `
    import assert from "node:assert/strict";
    import vm from "node:vm";
    import { WORKLET_LOCKDOWN_PRELUDE } from "./shared/worklet-guard.ts";
    import { installGraphicsAllocationGuards, MAX_WORKLET_PORT_MSG_BYTES } from "./shared/graphics-budget.ts";
    import { installAudioAllocationGuards, postHostWorkletStop } from "./shared/audio-budget.ts";

    // 2a. WORKLET_LOCKDOWN_PRELUDE closes sub-slice, RegExp, BigInt, DOMException.name,
    //     getter TOCTOU, and resizable-ArrayBuffer iterator TOCTOU bypasses.
    {
      const sent = [];
      class FakePort extends EventTarget {
        start() {}
        close() {}
        postMessage(msg, transfer) { sent.push({ msg, transfer }); }
        get onmessage() {
          if (!(this instanceof FakePort)) throw new TypeError("Illegal invocation");
          return null;
        }
        set onmessage(_v) {
          if (!(this instanceof FakePort)) throw new TypeError("Illegal invocation");
        }
      }
      class FakeAWP {
        constructor() { this._port = new FakePort(); }
        get port() { return this._port; }
      }
      let registeredCtor = null;
      const sandbox = {
        registerProcessor(_n, ctor) { registeredCtor = ctor; },
        AudioWorkletProcessor: FakeAWP,
        MessagePort: FakePort,
        EventTarget,
        MessageEvent,
        Event,
        DOMException,
        Blob,
        structuredClone,
        console,
      };
      const ctx = vm.createContext(sandbox);
      vm.runInContext(WORKLET_LOCKDOWN_PRELUDE, ctx);
      vm.runInContext("class P extends AudioWorkletProcessor { process() { return true; } } registerProcessor('p77', P);", ctx);
      const inst = new registeredCtor();
      sandbox.inst = inst;
      sandbox.assert = assert;
      sandbox.sent = sent;

      vm.runInContext(\`
        const bigAb = new ArrayBuffer(2 * 1024 * 1024);
        assert.throws(() => inst.port.postMessage(new Uint8Array(bigAb, 0, 1)), /payload exceeds limit/i);
        assert.throws(() => inst.port.postMessage(new DataView(bigAb, 0, 0)), /payload exceeds limit/i);
        assert.throws(() => inst.port.postMessage(new RegExp("a".repeat(40_000))), /payload exceeds limit/i);
        assert.throws(() => inst.port.postMessage(BigInt(1) << BigInt(600_000)), /payload exceeds limit/i);
        const de = new DOMException("x", "N".repeat(40_000));
        Object.defineProperty(de, "stack", { value: "", configurable: true });
        assert.throws(() => inst.port.postMessage(de), /payload exceeds limit/i);

        let reads = 0;
        const toctouObj = {
          get payload() {
            reads++;
            return reads === 1 ? 0 : new Uint8Array(2 * 1024 * 1024);
          },
        };
        const sentBefore = sent.length;
        inst.port.postMessage(toctouObj);
        assert.equal(reads, 1, "single-pass snapshot must evaluate getter at most once (zero TOCTOU)");
        assert.equal(sent.length, sentBefore + 1);
        assert.equal(sent[sent.length - 1].msg.payload, 0);
        assert.throws(() => inst.port.postMessage({ get payload() { return new Uint8Array(2 * 1024 * 1024); } }), /payload exceeds limit/i);

        const rab = new ArrayBuffer(1, { maxByteLength: 2 * 1024 * 1024 });
        const hostileTransfer = {
          [Symbol.iterator]() {
            let step = 0;
            return {
              next() {
                if (step === 0) {
                  step = 1;
                  return { value: rab, done: false };
                }
                rab.resize(2 * 1024 * 1024);
                return { value: undefined, done: true };
              },
            };
          },
        };
        assert.throws(() => inst.port.postMessage({ ok: 1 }, hostileTransfer), /transfer exceeds limit/i);

        // Reentrant transfer-list iterator attempting to bypass the 64-message cap MUST still be capped.
        let reentrantSent = 0;
        let reentrantBlocked = false;
        const reentrantTransfer = {
          [Symbol.iterator]() {
            let done = false;
            return {
              next() {
                if (done) return { value: undefined, done: true };
                done = true;
                for (let k = 0; k < 70; k++) {
                  try {
                    inst.port.postMessage({ nested: k });
                    reentrantSent++;
                  } catch (err) {
                    if (/limit exceeded/i.test(String(err))) {
                      reentrantBlocked = true;
                      break;
                    }
                    throw err;
                  }
                }
                return { value: undefined, done: true };
              },
            };
          },
        };
        inst.port.postMessage({ outer: 1 }, reentrantTransfer);
        assert.equal(reentrantBlocked, true, "reentrant port.postMessage inside transfer iterator must hit 64-message cap");
        assert.equal(reentrantSent, 62, "prior safe message + outer + nested reentrant messages must total exactly 64");
      \`, ctx);
      assert.equal(sent.length, 64, "at most 64 worklet messages (including reentrant calls) may reach portPost");
    }

    // 2b. Main-thread worklet port payload cap + processorOptions cap + ImageData rgba-float32 16 BPP.
    {
      class MockAudioNode {}
      class MockAudioWorkletNode extends MockAudioNode {
        constructor(_ctx, _name, opts) {
          super();
          this.opts = opts;
          const mc = new MessageChannel();
          this._port = mc.port1;
          this.workletSidePort = mc.port2;
        }
        get port() { return this._port; }
      }
      class MockImageData {
        constructor(a, b, c) {
          if (ArrayBuffer.isView(a)) {
            this._data = a;
            this._width = b;
            this._height = c ?? (a.length / (4 * b));
            this._pixelFormat = "rgba-unorm8";
          } else {
            this._width = a;
            this._height = b;
            this._pixelFormat = c?.pixelFormat ?? "rgba-unorm8";
            this._data = this._pixelFormat === "rgba-float32" ? new Float32Array(a * b * 4) : new Uint8ClampedArray(a * b * 4);
          }
        }
        get width() { if (!(this instanceof MockImageData)) throw new TypeError("Illegal invocation"); return this._width; }
        get height() { if (!(this instanceof MockImageData)) throw new TypeError("Illegal invocation"); return this._height; }
        get pixelFormat() { if (!(this instanceof MockImageData)) throw new TypeError("Illegal invocation"); return this._pixelFormat; }
        get data() { if (!(this instanceof MockImageData)) throw new TypeError("Illegal invocation"); return this._data; }
      }
      class MockCtx2d {
        createImageData(a, b, c) {
          if (typeof a === "object") return new MockImageData(a.width, a.height, { pixelFormat: a.pixelFormat });
          return new MockImageData(a, b, c);
        }
        getImageData(_x, _y, w, h, opts) {
          return new MockImageData(w, h, opts);
        }
      }
      globalThis.AudioNode = MockAudioNode;
      globalThis.AudioWorkletNode = MockAudioWorkletNode;
      globalThis.ImageData = MockImageData;
      globalThis.CanvasRenderingContext2D = MockCtx2d;

      const nativePortClose = MessagePort.prototype.close;
      const gfx = installGraphicsAllocationGuards({ maxLiveGraphicsBytes: 64 * 1024 * 1024 });
      installAudioAllocationGuards({});

      // ImageData rgba-float32 bills 16 BPP (1024*1024*16 = 16 MiB each, 5th exceeds 64 MiB).
      const kept = [];
      for (let i = 0; i < 4; i++) {
        kept.push(new globalThis.ImageData(1024, 1024, { pixelFormat: "rgba-float32" }));
      }
      assert.throws(
        () => new globalThis.ImageData(1024, 1024, { pixelFormat: "rgba-float32" }),
        RangeError,
      );
      const ctx2d = new MockCtx2d();
      assert.throws(() => ctx2d.createImageData(kept[0]), RangeError);
      assert.throws(() => ctx2d.getImageData(0, 0, 1024, 1024, { pixelFormat: "rgba-float32" }), RangeError);
      assert.ok(gfx.graphics.liveBytes() >= 64 * 1024 * 1024);

      // AudioWorkletNode processorOptions > 4 MiB rejected.
      assert.throws(
        () => new globalThis.AudioWorkletNode({}, "test-proc", { processorOptions: { buf: new Uint8Array(new ArrayBuffer(5 * 1024 * 1024), 0, 1) } }),
        RangeError,
      );

      // Main->worklet postMessage > 16 MiB per message & > 32 MiB cumulative rejected.
      const node = new globalThis.AudioWorkletNode({}, "test-proc");
      assert.throws(
        () => node.port.postMessage(new Uint8Array(new ArrayBuffer(MAX_WORKLET_PORT_MSG_BYTES + 1024), 0, 1)),
        RangeError,
      );
      // 2 x 12 MiB = 24 MiB ok; 3rd (36 MiB > 32 MiB) throws.
      const twelveMiB = new Uint8Array(12 * 1024 * 1024);
      node.port.postMessage(twelveMiB);
      node.port.postMessage(twelveMiB);
      assert.throws(() => node.port.postMessage(twelveMiB), RangeError);

      // Worklet->main bridge drops sub-slice backing AB, RegExp, BigInt, DOMException.name.
      const received = [];
      node.port.onmessage = (ev) => received.push(ev.data);
      const bigAb2 = new ArrayBuffer(256 * 1024);
      node.workletSidePort.postMessage(new Uint8Array(bigAb2, 0, 1));
      node.workletSidePort.postMessage(new DataView(bigAb2, 0, 0));
      node.workletSidePort.postMessage(new RegExp("r".repeat(40_000)));
      node.workletSidePort.postMessage(BigInt(1) << BigInt(600_000));
      node.workletSidePort.postMessage("small-sentinel");
      await new Promise((r) => setTimeout(r, 80));
      assert.deepEqual(received, ["small-sentinel"]);

      postHostWorkletStop(node);
      nativePortClose.call(node.workletSidePort);
      nativePortClose.call(node._port);
      console.log("PASS77_RUNTIME_OK");
    }
  `;
  const rtRun = spawnSync(process.execPath, ["--input-type=module", "-e", runtimeScript], {
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(rtRun.status, 0, `Pass 77 runtime child test failed:\n${rtRun.stderr}`);
  assert.match(rtRun.stdout, /PASS77_RUNTIME_OK/);

  // 3. Strudel stolen-voice early FX release, rejected/late async onTrigger returning undefined,
  //    and orphaned wavetable AudioWorkletNode teardown.
  resetStrudelCutGroups();
  const timeoutStops: number[] = [];
  let lastFakeTimeoutNode: EventTarget | null = null;
  class FakeTimeoutNode extends EventTarget {
    stop(when: number) {
      timeoutStops.push(when);
    }
  }
  const makeFakeTimeoutNode = () => {
    lastFakeTimeoutNode = new FakeTimeoutNode();
    return lastFakeTimeoutNode;
  };

  let savedOnEnded: (() => unknown) | null = null;
  let resolveRejected!: (h: unknown) => void;
  let resolveLate!: (h: unknown) => void;
  let lateStopCalledAt: number | null = null;
  let doneCount = 0;
  const voiceHandlesSeen: unknown[] = [];
  const delayedWtNode = { id: "delayed-wt" } as unknown as AudioWorkletNode;

  const mockMap: Record<string, unknown> = {
    sawtooth: {
      data: { type: "synth" },
      onTrigger(_t: number, _val: unknown, onended: () => unknown) {
        savedOnEnded = onended;
        return { node: {}, stop(_at: number) {} };
      },
    },
    bd: {
      data: { type: "sample", samples: ["bd.wav"] },
      onTrigger(t: number) {
        if (t === 10) return new Promise((r) => { resolveRejected = r; });
        if (t === 20) return new Promise((r) => { resolveLate = r; });
        return { node: {}, stop() {} };
      },
    },
    wt_digital: {
      data: { type: "wavetable" },
      onTrigger(t: number) {
        if (t === 30) {
          // Simulate wavetable.mjs:253 early return undefined AFTER creating worklet.
          return Promise.resolve(undefined);
        }
        if (t === 31) {
          // Simulate a delayed wavetable trigger resolving many microtask/timer hops after creating its node.
          return new Promise((r) => {
            setTimeout(() => r({ node: {}, nodes: { source: [delayedWtNode] }, stop() {} }), 15);
          });
        }
        if (t === 32) {
          // Simulate a hung wavetable trigger that never settles.
          return new Promise(() => {});
        }
        const claimedNode = { id: "claimed-wt" };
        return Promise.resolve({ node: {}, nodes: { source: [claimedNode] }, stop() {} });
      },
    },
  };
  let curSm = mockMap;
  const smLike = { get: () => curSm, set: (v: Record<string, unknown>) => { curSm = v; } };
  hardenSuperdoughSoundMap(smLike, {
    onVoiceHandle(h) {
      voiceHandlesSeen.push(h);
    },
    beforeVoiceTrigger(t) {
      if (t === 10) {
        return {
          onHandle() { return false; },
          onDone() { doneCount++; },
        };
      }
      return {
        onHandle() { return true; },
        onDone() { doneCount++; },
      };
    },
  });

  // 3a. Stolen voice overrides webAudioTimeout ConstantSourceNode stop time to stealTime + 0.05
  //     and defers admission onDone until the timeout node fires ended.
  const sawHandle = (smLike.get().sawtooth as { onTrigger: (...a: unknown[]) => unknown }).onTrigger(
    1,
    { release: 60, FXrelease: 60 },
    () => makeFakeTimeoutNode(),
    0.5,
  ) as { stop: (at: number) => void };
  sawHandle.stop(1.25);
  const triggerEnded = savedOnEnded as (() => unknown) | null;
  assert.ok(triggerEnded);
  triggerEnded();
  assert.deepEqual(timeoutStops, [1.3], "stolen voice must override webAudioTimeout stop to stopTime + 0.05");
  assert.equal(doneCount, 0, "admission onDone should wait until timeoutNode ended fires");
  lastFakeTimeoutNode!.dispatchEvent(new Event("ended"));
  assert.equal(doneCount, 1);

  // 3b. Rejected async onHandle MUST resolve to undefined (never return soundHandle to superdough).
  const pRej = (smLike.get().bd as { onTrigger: (...a: unknown[]) => Promise<unknown> }).onTrigger(10, {});
  resolveRejected({ node: {}, stop() {} });
  const rejResult = await pRej;
  assert.equal(rejResult, undefined, "rejected async voice handle must return undefined to superdough()");

  // 3c. Late async trigger (ac.currentTime > t) MUST stop handle and return undefined.
  const pLate = (smLike.get().bd as { onTrigger: (...a: unknown[]) => Promise<unknown> }).onTrigger(20, {});
  resolveLate({
    node: { context: { currentTime: 25 } },
    stop(at: number) { lateStopCalledAt = at; },
  });
  const lateResult = await pLate;
  assert.equal(lateResult, undefined, "late async voice handle must return undefined to superdough()");
  assert.equal(lateStopCalledAt, 25, "late async voice handle must be stopped immediately");

  // 3d. Orphaned wavetable worklet (when onTrigger returns undefined) MUST be stopped & disconnected.
  const orphanStops: unknown[] = [];
  const pOrphan = (smLike.get().wt_digital as { onTrigger: (...a: unknown[]) => Promise<unknown> }).onTrigger(30, {});
  const orphanNode = { id: "orphan-wt" } as unknown as AudioWorkletNode;
  noteStrudelWavetableWorkletCreated(orphanNode, (n) => orphanStops.push(n));
  await pOrphan;
  assert.deepEqual(orphanStops, [orphanNode], "orphaned wavetable worklet must be stopped when onTrigger returns undefined");

  // 3e. Delayed successful wavetable trigger (> 2 microtasks / timer hop) MUST NOT be stopped as an orphan.
  const delayedStops: unknown[] = [];
  const pDelayed = (smLike.get().wt_digital as { onTrigger: (...a: unknown[]) => Promise<unknown> }).onTrigger(31, {});
  noteStrudelWavetableWorkletCreated(delayedWtNode, (n) => delayedStops.push(n));
  await pDelayed;
  assert.deepEqual(delayedStops, [], "delayed successful wavetable worklet must not be stopped prematurely");

  // 3f. A hung (never-settling) wavetable trigger MUST NOT cause later unrelated worklets to be stopped.
  const unrelatedStops: unknown[] = [];
  void (smLike.get().wt_digital as { onTrigger: (...a: unknown[]) => Promise<unknown> }).onTrigger(32, {});
  const unrelatedNode = { id: "unrelated-wt" } as unknown as AudioWorkletNode;
  noteStrudelWavetableWorkletCreated(unrelatedNode, (n) => unrelatedStops.push(n));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(unrelatedStops, [], "hung wavetable trigger must not stop unrelated worklets");
  resetStrudelCutGroups();

  // 3g. Static wiring verification for strudel/main.ts and cli/render-page/main.ts.
  const strudelSrc = readFileSync(resolve(process.cwd(), "strudel", "main.ts"), "utf8");
  const cliRenderSrc = readFileSync(resolve(process.cwd(), "cli", "render-page", "main.ts"), "utf8");
  assert.match(strudelSrc, /noteStrudelWavetableWorkletCreated\(/);
  assert.match(cliRenderSrc, /noteStrudelWavetableWorkletCreated\(/);
  assert.match(cliRenderSrc, /engine\?\.clear\(\)/);
  assert.match(cliRenderSrc, /context\.dispose\(\)/);
});

test("Pass 78: estimateWorkletPayloadBytes bills keys/Blob.type/File.name/reparented errors, WORKLET_LOCKDOWN_PRELUDE snapshots without structuredClone & blocks Web Streams, and CustomElementRegistry getters/prototype are locked", async () => {
  // 1. estimateWorkletPayloadBytes covers object property keys, File.name, Blob.type, and reparented Error/AggregateError/DOMException.
  const { estimateWorkletPayloadBytes } = await import("../../shared/graphics-budget.ts");
  assert.ok(
    estimateWorkletPayloadBytes({ ["K".repeat(40_000)]: 1 }, 65_536) > 65_536,
    "estimateWorkletPayloadBytes must bill own object property keys",
  );
  if (typeof File === "function") {
    const bigFile = new File([], "F".repeat(40_000), { type: "t".repeat(10_000) });
    assert.ok(
      estimateWorkletPayloadBytes(bigFile, 65_536) > 65_536,
      "estimateWorkletPayloadBytes must bill File.name and Blob.type",
    );
  }
  const repErr = new Error("E".repeat(40_000));
  Object.setPrototypeOf(repErr, null);
  assert.ok(
    estimateWorkletPayloadBytes(repErr, 65_536) > 65_536,
    "estimateWorkletPayloadBytes must bill reparented Error via internal brand",
  );
  const repAgg = new AggregateError(["A".repeat(40_000)], "short");
  Object.setPrototypeOf(repAgg, null);
  assert.ok(
    estimateWorkletPayloadBytes(repAgg, 65_536) > 65_536,
    "estimateWorkletPayloadBytes must bill reparented AggregateError.errors",
  );
  if (typeof DOMException === "function") {
    const repDe = new DOMException("D".repeat(40_000), "N".repeat(10_000));
    Object.setPrototypeOf(repDe, null);
    assert.ok(
      estimateWorkletPayloadBytes(repDe, 65_536) > 65_536,
      "estimateWorkletPayloadBytes must bill reparented DOMException via brand-checked getters",
    );
    // A native DOMException whose name + message is ~40 KiB (with empty stack) must NOT be double-counted past 64 KiB.
    const fittingDe = new DOMException("M".repeat(15_000), "N".repeat(5_000));
    Object.defineProperty(fittingDe, "stack", { value: "", configurable: true });
    assert.ok(
      estimateWorkletPayloadBytes(fittingDe, 65_536) <= 65_536,
      "estimateWorkletPayloadBytes must not double-count DOMException name and message",
    );
  }

  // 2. WORKLET_LOCKDOWN_PRELUDE with structuredClone === undefined (matching Chromium AudioWorkletGlobalScope):
  //    single-pass snapshot defeats getter TOCTOU, huge keys, reparented errors, and Web Streams transfers.
  const { WORKLET_LOCKDOWN_PRELUDE } = await import("../../shared/worklet-guard.ts");
  const posted: Array<{ msg: unknown; tr: unknown }> = [];
  class MockEventTarget {
    addEventListener() {}
    removeEventListener() {}
    dispatchEvent() { return true; }
  }
  class MockMessagePort extends MockEventTarget {
    start() {}
    close() {}
    get onmessage() {
      if (!(this instanceof MockMessagePort)) throw new TypeError("Illegal invocation");
      return null;
    }
    postMessage(msg: unknown, tr?: unknown) {
      posted.push({ msg, tr });
    }
  }
  class MockAudioWorkletProcessor {
    #port = new MockMessagePort();
    get port() { return this.#port; }
  }
  const ctors: Record<string, new () => { port: MockMessagePort; process: () => boolean }> = {};
  const ctx = vm.createContext({
    EventTarget: MockEventTarget,
    MessagePort: MockMessagePort,
    MessageEvent: class {},
    Event: class {},
    AudioWorkletProcessor: MockAudioWorkletProcessor,
    DOMException,
    ReadableStream,
    WritableStream,
    TransformStream,
    structuredClone: undefined,
    registerProcessor(name: string, ctor: new () => { port: MockMessagePort; process: () => boolean }) {
      ctors[name] = ctor;
    },
  });
  vm.runInContext(WORKLET_LOCKDOWN_PRELUDE, ctx);
  vm.runInContext(
    `
    globalThis.__results = {};
    registerProcessor("p78-vm", class extends AudioWorkletProcessor {
      constructor() {
        super();
        // Getter TOCTOU: must read once and post getter-free snapshot ("")
        let calls = 0;
        const evil = { get payload() { return ++calls === 1 ? "" : new Uint8Array(256 * 1024); } };
        this.port.postMessage({ o: evil });
        globalThis.__results.getterCalls = calls;

        // Huge object property key must throw
        try { this.port.postMessage({ ["K".repeat(40000)]: 1 }); globalThis.__results.keyBlocked = false; }
        catch { globalThis.__results.keyBlocked = true; }

        // Reparented Error must throw
        const re = new Error("E".repeat(40000));
        Object.setPrototypeOf(re, null);
        try { this.port.postMessage(re); globalThis.__results.repErrBlocked = false; }
        catch { globalThis.__results.repErrBlocked = true; }

        // Reparented DOMException must throw
        const rde = new DOMException("D".repeat(40000), "CustomErr");
        Object.setPrototypeOf(rde, null);
        try { this.port.postMessage(rde); globalThis.__results.repDeBlocked = false; }
        catch { globalThis.__results.repDeBlocked = true; }

        // ReadableStream transfer & value must throw
        const rs = new ReadableStream();
        try { this.port.postMessage({ rs }, [rs]); globalThis.__results.rsTransferBlocked = false; }
        catch { globalThis.__results.rsTransferBlocked = true; }
        try { this.port.postMessage({ rs }); globalThis.__results.rsValBlocked = false; }
        catch { globalThis.__results.rsValBlocked = true; }

        // WritableStream / TransformStream transfer must throw
        const ws = new WritableStream();
        try { this.port.postMessage(null, [ws]); globalThis.__results.wsBlocked = false; }
        catch { globalThis.__results.wsBlocked = true; }
        const ts = new TransformStream();
        try { this.port.postMessage(null, [ts]); globalThis.__results.tsBlocked = false; }
        catch { globalThis.__results.tsBlocked = true; }

        // Valid small TypedArray + ArrayBuffer transfer still succeeds
        const f32 = new Float32Array([0.25, -0.5]);
        this.port.postMessage({ ok: true, samples: f32 }, [f32.buffer]);
      }
      process() { return false; }
    });
    new (globalThis.__ctor = null || (function(){}) )();
    `,
    ctx,
  );
  new ctors["p78-vm"]();
  const r = ctx.__results as Record<string, unknown>;
  assert.equal(r.getterCalls, 1, "snapshotMsg must invoke getter at most once");
  assert.equal(r.keyBlocked, true, "huge object key must be rejected");
  assert.equal(r.repErrBlocked, true, "reparented Error must be rejected");
  assert.equal(r.repDeBlocked, true, "reparented DOMException must be rejected");
  assert.equal(r.rsTransferBlocked, true, "ReadableStream transfer must be rejected");
  assert.equal(r.rsValBlocked, true, "ReadableStream value must be rejected");
  assert.equal(r.wsBlocked, true, "WritableStream transfer must be rejected");
  assert.equal(r.tsBlocked, true, "TransformStream transfer must be rejected");
  assert.equal(posted.length, 2, "only the 2 valid messages should reach native portPost");
  assert.equal(JSON.stringify(posted[0].msg), JSON.stringify({ o: { payload: "" } }));
  const second = posted[1].msg as { ok: boolean; samples: Float32Array };
  assert.equal(second.ok, true);
  assert.equal(second.samples[0], 0.25);
  assert.equal(second.samples[1], -0.5);

  // 3. Static verification: frame-sandbox locks CustomElementRegistry.prototype & scoped getters.
  const frameSrc = readFileSync(resolve(process.cwd(), "shared", "frame-sandbox.ts"), "utf8");
  assert.match(frameSrc, /if \(customElementsBlockedByExtra\)/);
  assert.match(frameSrc, /_ObjectDefineProperty\(hostProto, "customElementRegistry"/);
  assert.match(frameSrc, /CustomElementRegistry\.\$\{ck\} is disabled/);
});

test("Pass 79: bills ResizableArrayBuffer maxByteLength in worklet caps, hardens prelude primordials, and seals Temporal/location/viewport/NodeFilter/GPU*Usage/Window/WebAudio/EventTarget singletons", async () => {
  const { estimateWorkletPayloadBytes } = await import("../../shared/graphics-budget.ts");
  const { WORKLET_LOCKDOWN_PRELUDE } = await import("../../shared/worklet-guard.ts");
  const { installGlobalDefineGuard } = await import("../../shared/frame-sandbox.ts");

  // 1. Main-thread estimateWorkletPayloadBytes() bills ArrayBuffer.prototype.maxByteLength
  // for resizable ArrayBuffers (direct, TypedArray view, DataView) and survives global BigInt tampering.
  const ResizableAB = ArrayBuffer as unknown as new (
    byteLength: number,
    options?: { maxByteLength?: number },
  ) => ArrayBuffer;
  const rab = new ResizableAB(0, { maxByteLength: 8 * 1024 * 1024 });
  assert.ok(
    estimateWorkletPayloadBytes(rab, 4 * 1024 * 1024) > 4 * 1024 * 1024,
    "direct ResizableArrayBuffer(0, { maxByteLength: 8 MiB }) must exceed 4 MiB cap",
  );
  const u8Rab = new Uint8Array(rab, 0, 0);
  assert.ok(
    estimateWorkletPayloadBytes({ view: u8Rab }, 4 * 1024 * 1024) > 4 * 1024 * 1024,
    "zero-length TypedArray over ResizableArrayBuffer must bill maxByteLength",
  );
  const dvRab = new DataView(rab, 0, 0);
  assert.ok(
    estimateWorkletPayloadBytes({ dv: dvRab }, 4 * 1024 * 1024) > 4 * 1024 * 1024,
    "zero-length DataView over ResizableArrayBuffer must bill maxByteLength",
  );
  const origBigInt = globalThis.BigInt;
  try {
    (globalThis as Record<string, unknown>).BigInt = () => {
      throw new Error("TAMPERED_BIGINT");
    };
    assert.ok(
      estimateWorkletPayloadBytes({ n: -12345678901234567890n }, 1024) > 0,
      "estimateWorkletPayloadBytes must not depend on mutable global BigInt",
    );
  } finally {
    (globalThis as Record<string, unknown>).BigInt = origBigInt;
  }

  // 2. WORKLET_LOCKDOWN_PRELUDE in AudioWorkletGlobalScope (without structuredClone):
  // - rejects ResizableArrayBuffer(0, { maxByteLength: 256 KiB }) in message and transfer list,
  // - never invokes untrusted Array.prototype[Symbol.iterator] when snapshotting Error messages,
  // - still bills BigInt values after untrusted code overwrites globalThis.BigInt.
  const posted: Array<{ msg: unknown; tr?: unknown }> = [];
  class FakeEventTarget {
    addEventListener() {}
    removeEventListener() {}
    dispatchEvent() {
      return true;
    }
  }
  class FakeMessagePort extends FakeEventTarget {
    start() {}
    close() {}
    postMessage(msg: unknown, tr?: unknown) {
      posted.push({ msg, tr });
    }
  }
  class FakeAudioWorkletProcessor {
    port = new FakeMessagePort();
  }
  const ctors: Record<string, new () => unknown> = {};
  const ctx = vm.createContext({
    Event: class FakeEvent {
      stopImmediatePropagation() {}
      stopPropagation() {}
    },
    MessageEvent: class FakeMessageEvent {
      data: unknown = null;
      ports: unknown[] = [];
    },
    EventTarget: FakeEventTarget,
    MessagePort: FakeMessagePort,
    AudioWorkletProcessor: FakeAudioWorkletProcessor,
    structuredClone: undefined,
    registerProcessor(name: string, ctor: new () => unknown) {
      ctors[name] = ctor;
    },
    __results: {} as Record<string, unknown>,
  });
  vm.runInContext(WORKLET_LOCKDOWN_PRELUDE, ctx);
  vm.runInContext(
    `
    registerProcessor("p79-vm", class extends AudioWorkletProcessor {
      constructor() {
        super();
        const rab = new ArrayBuffer(0, { maxByteLength: 256 * 1024 });
        try { this.port.postMessage({ rab }); globalThis.__results.rabMsgBlocked = false; }
        catch { globalThis.__results.rabMsgBlocked = true; }
        try { this.port.postMessage({ view: new Uint8Array(rab, 0, 0) }); globalThis.__results.rabViewBlocked = false; }
        catch { globalThis.__results.rabViewBlocked = true; }
        try { this.port.postMessage(null, [rab]); globalThis.__results.rabTrBlocked = false; }
        catch { globalThis.__results.rabTrBlocked = true; }

        // Hook Array.prototype[Symbol.iterator] and post an Error: must NOT trigger hook.
        let arrIterCalled = 0;
        const origArrIter = Array.prototype[Symbol.iterator];
        Array.prototype[Symbol.iterator] = function() {
          arrIterCalled++;
          return origArrIter.call(this);
        };
        try {
          this.port.postMessage(new Error("p79-err"));
          globalThis.__results.arrIterCalled = arrIterCalled;
        } finally {
          Array.prototype[Symbol.iterator] = origArrIter;
        }

        // Overwrite globalThis.BigInt and verify BigInt billing still runs via captured biZero.
        const origBI = globalThis.BigInt;
        globalThis.BigInt = () => { throw new Error("TAMPERED_BI"); };
        try {
          this.port.postMessage({ bi: -42n });
          globalThis.__results.biStillAllowed = true;
          try {
            this.port.postMessage({ huge: -(1n << 70000n) });
            globalThis.__results.hugeBiBlocked = false;
          } catch {
            globalThis.__results.hugeBiBlocked = true;
          }
        } finally {
          globalThis.BigInt = origBI;
        }
      }
      process() { return false; }
    });
    `,
    ctx,
  );
  new ctors["p79-vm"]();
  const r = ctx.__results as Record<string, unknown>;
  assert.equal(r.rabMsgBlocked, true, "ResizableArrayBuffer message exceeding limit must throw");
  assert.equal(r.rabViewBlocked, true, "TypedArray over ResizableArrayBuffer exceeding limit must throw");
  assert.equal(r.rabTrBlocked, true, "ResizableArrayBuffer transfer exceeding limit must throw");
  assert.equal(r.arrIterCalled, 0, "Error snapshot must not invoke Array.prototype[Symbol.iterator]");
  assert.equal(r.biStillAllowed, true, "small negative BigInt must still post when global BigInt is tampered");
  assert.equal(r.hugeBiBlocked, true, "huge negative BigInt must still be rejected when global BigInt is tampered");
  assert.equal(posted.length, 2, "only the 2 valid messages (Error + small BigInt) should post");

  // 3. lockSandboxBuiltins() + installGlobalDefineGuard() + lockWebAudioPrototypes():
  // Seal Temporal, PascalCase namespace objects (GPUBufferUsage), prototype-less PascalCase
  // functions (NodeFilter), window.viewport, window.location, global Window functions
  // (structuredClone, createImageBitmap, postMessage, open, alert, etc. + .prototype),
  // and override-safe WebAudio/EventTarget methods.
  const fakeTarget = vm.runInNewContext(`
    function NodeFilter() {}
    delete NodeFilter.prototype;
    NodeFilter.SHOW_ALL = 0xffffffff;
    const GPUBufferUsage = { COPY_SRC: 4, COPY_DST: 8 };
    function TemporalInstant() {}
    TemporalInstant.prototype.toString = function() { return "instant"; };
    const Temporal = { Now: { instant() { return 0; } }, Instant: TemporalInstant };
    const viewport = { segments: [] };
    const locProto = { toString() { return "about:blank"; } };
    const location = Object.create(locProto);
    location.ancestorOrigins = [];
    function structuredCloneFn(v) { return v; }
    function createImageBitmapFn() {}
    function postMessageFn() {}
    function openFn() {}
    function alertFn() {}
    class FakeEventTarget {
      addEventListener() {}
      removeEventListener() {}
      when() {}
    }
    class FakeAudioNode extends FakeEventTarget {
      connect() {}
      disconnect() {}
    }
    class FakeAudioScheduledSourceNode extends FakeAudioNode {
      start() {}
      stop() {}
    }
    globalThis.NodeFilter = NodeFilter;
    globalThis.GPUBufferUsage = GPUBufferUsage;
    globalThis.Temporal = Temporal;
    globalThis.viewport = viewport;
    globalThis.location = location;
    globalThis.structuredClone = structuredCloneFn;
    globalThis.createImageBitmap = createImageBitmapFn;
    globalThis.postMessage = postMessageFn;
    globalThis.open = openFn;
    globalThis.alert = alertFn;
    globalThis.EventTarget = FakeEventTarget;
    globalThis.AudioNode = FakeAudioNode;
    globalThis.AudioScheduledSourceNode = FakeAudioScheduledSourceNode;
    globalThis;
  `) as Record<string, unknown>;

  // Simulate Blink's `[LegacyUnforgeable]` Location where preventExtensions throws,
  // verifying installGlobalDefineGuard tracks `location` in guardedHostCollections.
  const fakeLoc = fakeTarget.location as Record<string, unknown>;
  const locProxy = new Proxy(fakeLoc, {
    preventExtensions() {
      throw new TypeError("Cannot prevent extensions on Location");
    },
  });
  fakeTarget.location = locProxy;

  // Match production startup order: lockWebAudioPrototypes -> installGlobalDefineGuard -> lockSandboxBuiltins.
  lockWebAudioPrototypes({ target: fakeTarget });
  const guard = installGlobalDefineGuard({ label: "Pass 79", target: fakeTarget });
  lockSandboxBuiltins({ target: fakeTarget });
  assert.equal(Object.isExtensible(fakeTarget.NodeFilter), false, "NodeFilter must be sealed");
  assert.equal(Object.isExtensible(fakeTarget.GPUBufferUsage), false, "GPUBufferUsage must be sealed");
  const temp = fakeTarget.Temporal as { Now: object; Instant: { prototype: object } };
  assert.equal(Object.isExtensible(temp), false, "Temporal must be sealed");
  assert.equal(Object.isExtensible(temp.Now), false, "Temporal.Now must be sealed");
  assert.equal(Object.isExtensible(temp.Instant), false, "Temporal.Instant must be sealed");
  assert.equal(Object.isExtensible(temp.Instant.prototype), false, "Temporal.Instant.prototype must be sealed");
  assert.equal(Object.isExtensible(fakeTarget.viewport), false, "window.viewport must be sealed");
  for (const fnName of ["structuredClone", "createImageBitmap", "postMessage", "open", "alert"]) {
    const fn = fakeTarget[fnName] as { prototype?: object };
    assert.equal(Object.isExtensible(fn), false, `${fnName} function object must be sealed`);
    if (fn.prototype) {
      assert.equal(Object.isExtensible(fn.prototype), false, `${fnName}.prototype must be sealed`);
    }
  }

  // Override-safe WebAudio / EventTarget prototype methods & their getters/setters must be sealed.
  for (const [ctorName, method] of [
    ["AudioNode", "connect"],
    ["AudioNode", "disconnect"],
    ["AudioScheduledSourceNode", "start"],
    ["AudioScheduledSourceNode", "stop"],
    ["EventTarget", "addEventListener"],
    ["EventTarget", "removeEventListener"],
    ["EventTarget", "when"],
  ] as const) {
    const proto = (fakeTarget[ctorName] as { prototype: Record<string, unknown> }).prototype;
    const d = Object.getOwnPropertyDescriptor(proto, method);
    assert.ok(d && typeof d.get === "function" && typeof d.set === "function");
    assert.equal(Object.isExtensible(d.get), false, `${ctorName}.prototype.${method} getter must be sealed`);
    assert.equal(Object.isExtensible(d.set), false, `${ctorName}.prototype.${method} setter must be sealed`);
    assert.equal(Object.isExtensible(proto[method]), false, `${ctorName}.prototype.${method} function must be sealed`);
  }

  // Location Proxy remains extensible (simulating Blink), so defineGuard must reject non-configurable
  // defines while active and scrub configurable expandos on reset.
  guard.enable();
  const fakeObject = fakeTarget.Object as typeof Object;
  assert.throws(
    () => fakeObject.defineProperty(locProxy, "__p79_nc", { value: 1, configurable: false }),
    TypeError,
    "non-configurable defineProperty on location must be rejected",
  );
  (locProxy as Record<string, unknown>).__p79_expando = "secret";
  assert.equal((locProxy as Record<string, unknown>).__p79_expando, "secret");
  guard.scrubBlockedProtos();
  assert.equal("__p79_expando" in locProxy, false, "configurable expando on location must be scrubbed across epochs");
});

test("Pass 80: WORKLET_LOCKDOWN_PRELUDE resists Uint8Array.prototype.buffer hijack and lazy Error/DOMException stack amplification", async () => {
  const { WORKLET_LOCKDOWN_PRELUDE } = await import("../../shared/worklet-guard.ts");
  const posted: Array<{ val: unknown; tr: unknown; stackLen: number }> = [];
  class FakeEventTarget {
    addEventListener() {}
    removeEventListener() {}
    dispatchEvent() {}
  }
  class FakeMessagePort extends FakeEventTarget {
    start() {}
    close() {}
    postMessage(val: unknown, tr?: unknown) {
      const stackVal = val && typeof val === "object" && "stack" in val ? (val as { stack?: unknown }).stack : undefined;
      posted.push({ val, tr, stackLen: typeof stackVal === "string" ? stackVal.length : 0 });
    }
  }
  class FakeAWP {
    port = new FakeMessagePort();
  }
  const registered: Record<string, new () => unknown> = {};
  const ctx = vm.createContext({
    EventTarget: FakeEventTarget,
    MessagePort: FakeMessagePort,
    AudioWorkletProcessor: FakeAWP,
    MessageEvent: class {
      get data() {
        return undefined;
      }
      get ports() {
        return [];
      }
    },
    Event: class {
      stopImmediatePropagation() {}
      stopPropagation() {}
    },
    DOMException,
    registerProcessor(name: string, ctor: new () => unknown) {
      registered[name] = ctor;
    },
  });
  vm.runInContext(WORKLET_LOCKDOWN_PRELUDE, ctx);
  vm.runInContext(
    `
    let procA, procB;
    registerProcessor("p80-a", class extends AudioWorkletProcessor {
      constructor() { super(); procA = this; }
      process() { return true; }
    });
    registerProcessor("p80-b", class extends AudioWorkletProcessor {
      constructor() { super(); procB = this; }
      process() { return true; }
    });
  `,
    ctx,
  );
  new registered["p80-a"]();
  new registered["p80-b"]();

  // 1. Hijacking Uint8Array.prototype.buffer must NOT substitute sibling MessagePort or oversized ArrayBuffer.
  vm.runInContext(
    `
    const big = new ArrayBuffer(1024 * 1024);
    const tiny = new ArrayBuffer(1);
    Object.defineProperty(Uint8Array.prototype, "buffer", {
      get() { return procB.port; },
      configurable: true,
    });
    procA.port.postMessage(tiny, [tiny]);
    Object.defineProperty(Uint8Array.prototype, "buffer", {
      get() { return big; },
      configurable: true,
    });
    procA.port.postMessage(tiny, [tiny]);
  `,
    ctx,
  );
  const CtxAB = vm.runInContext("ArrayBuffer", ctx) as typeof ArrayBuffer;
  assert.equal(posted.length, 2);
  assert.equal(posted[0].val instanceof CtxAB, true, "u8.buffer hijack must not substitute MessagePort in payload");
  assert.equal((posted[0].val as ArrayBuffer).byteLength, 1);
  assert.equal(((posted[0].tr as ArrayBuffer[])[0] instanceof CtxAB), true, "u8.buffer hijack must not substitute MessagePort in transfer list");
  assert.equal((posted[0].tr as ArrayBuffer[])[0].byteLength, 1);
  assert.equal((posted[1].val as ArrayBuffer).byteLength, 1, "u8.buffer hijack must not substitute 1 MiB ArrayBuffer in payload");
  assert.equal((posted[1].tr as ArrayBuffer[])[0].byteLength, 1, "u8.buffer hijack must not substitute 1 MiB ArrayBuffer in transfer list");

  // 2. Deleting err.stack or sending DOMException with Error.prepareStackTrace must not amplify post-snapshot stack.
  vm.runInContext(
    `
    Error.prepareStackTrace = () => "X".repeat(256 * 1024);
    const e = new Error("a");
    delete e.stack;
    procA.port.postMessage(e);
  `,
    ctx,
  );
  assert.equal(posted.length, 3);
  assert.equal(posted[2].stackLen, 0, "Error with deleted stack must have plain empty stack data property on snapshot");
  const descErrStack = Object.getOwnPropertyDescriptor(posted[2].val as object, "stack");
  assert.ok(descErrStack && "value" in descErrStack && descErrStack.value === "");

  // DOMException with oversized stack getter must be rejected during snapshotMsg billing.
  assert.throws(
    () =>
      vm.runInContext(
        `
        const de = new DOMException("a", "Error");
        Object.defineProperty(de, "stack", { get() { return "Y".repeat(256 * 1024); }, configurable: true });
        procA.port.postMessage(de);
      `,
        ctx,
      ),
    { name: "RangeError", message: /payload exceeds limit/ },
  );
});

test("Pass 80: lockSandboxBuiltins seals Window own accessor functions and WebIDL iterable/maplike iterator prototypes", () => {
  const vmTarget = vm.runInNewContext("this") as Record<string, unknown>;
  let docReads = 0;
  let nameVal = "init";
  Object.defineProperty(vmTarget, "document", {
    get() {
      docReads++;
      return fakeDoc;
    },
    configurable: false,
    enumerable: true,
  });
  Object.defineProperty(vmTarget, "name", {
    get() {
      return nameVal;
    },
    set(v: string) {
      nameVal = v;
    },
    configurable: true,
    enumerable: true,
  });
  const makeIterProto = (tag: string) => {
    const proto: Record<PropertyKey, unknown> = {
      next() {
        return { done: true, value: undefined };
      },
      [Symbol.toStringTag]: tag,
    };
    return proto;
  };
  const fontsIterProto = makeIterProto("FontFaceSet Iterator");
  const styleIterProto = makeIterProto("StylePropertyMapReadOnly Iterator");
  const eventCountsIterProto = makeIterProto("EventCounts Iterator");
  const fakeDoc = {
    fonts: { entries: () => Object.create(fontsIterProto) },
    documentElement: {
      attributeStyleMap: { entries: () => Object.create(styleIterProto) },
    },
  };
  vmTarget.performance = {
    now: () => 0,
    eventCounts: { entries: () => Object.create(eventCountsIterProto) },
  };
  vmTarget.URLSearchParams = URLSearchParams;
  vmTarget.Headers = Headers;
  vmTarget.FormData = FormData;

  lockSandboxBuiltins({ target: vmTarget });

  const docGet = Object.getOwnPropertyDescriptor(vmTarget, "document")?.get;
  assert.ok(typeof docGet === "function");
  assert.equal(Object.isExtensible(docGet), false, "non-configurable Window getter function must be sealed");
  const nameDesc = Object.getOwnPropertyDescriptor(vmTarget, "name");
  assert.ok(typeof nameDesc?.get === "function" && typeof nameDesc?.set === "function");
  assert.equal(Object.isExtensible(nameDesc.get), false, "Window accessor getter function must be sealed");
  assert.equal(Object.isExtensible(nameDesc.set), false, "Window accessor setter function must be sealed");
  // Accessor still functions normally.
  assert.equal(vmTarget.name, "init");
  vmTarget.name = "next";
  assert.equal(vmTarget.name, "next");
  assert.ok(docReads >= 1);

  for (const [label, proto] of [
    ["FontFaceSet Iterator", fontsIterProto],
    ["StylePropertyMapReadOnly Iterator", styleIterProto],
    ["EventCounts Iterator", eventCountsIterProto],
    ["URLSearchParams Iterator", Object.getPrototypeOf(new URLSearchParams().entries())],
    ["Headers Iterator", Object.getPrototypeOf(new Headers().entries())],
    ["FormData Iterator", Object.getPrototypeOf(new FormData().entries())],
  ] as const) {
    assert.equal(Object.isExtensible(proto), false, `${label} prototype must be sealed`);
    assert.equal(Object.isExtensible((proto as { next: unknown }).next), false, `${label}.next must be sealed`);
  }
});

test("Pass 81: WORKLET_LOCKDOWN_PRELUDE caps parameterDescriptors & resists RangeError[Symbol.hasInstance], CappedAudioWorkletNode bills/caps parameters, Hydra blocks post-throw microtask resurrection, and Strudel/Hydra harden host monitors & web mode", async () => {
  const vm = await import("node:vm");
  const { WORKLET_LOCKDOWN_PRELUDE } = await import("../../shared/worklet-guard.ts");
  const { installScopedTimers } = await import("../../shared/frame-sandbox.ts");
  const { wrapStrudelSamples, wrapStrudelAliasBank } = await import("../../shared/strudel-sandbox.ts");
  const { hardenHydraRuntime } = await import("../../hydra/hardening.ts");

  // 1. WORKLET_LOCKDOWN_PRELUDE caps parameterDescriptors (<=64, name <=128, unique, valid automationRate)
  //    and rejects oversized boxed BigInt / String even when RangeError[Symbol.hasInstance] is overridden.
  const sandbox: Record<string, unknown> = {};
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(`
    globalThis.registered = new Map();
    globalThis.registerProcessor = function registerProcessor(name, ctor) { registered.set(name, ctor); };
    class MockEvent { stopImmediatePropagation() {} stopPropagation() {} }
    class MockMessageEvent extends MockEvent { constructor(d) { super(); this._d = d; } get data() { return this._d; } get ports() { return []; } }
    class MockEventTarget { addEventListener() {} removeEventListener() {} dispatchEvent() { return true; } }
    class MockMessagePort extends MockEventTarget { start() {} close() {} postMessage(m) { this.lastMsg = m; } }
    class MockAWP { constructor() { this._port = new MockMessagePort(); } get port() { return this._port; } }
    globalThis.Event = MockEvent;
    globalThis.MessageEvent = MockMessageEvent;
    globalThis.EventTarget = MockEventTarget;
    globalThis.MessagePort = MockMessagePort;
    globalThis.AudioWorkletProcessor = MockAWP;
  `, sandbox);
  vm.runInContext(WORKLET_LOCKDOWN_PRELUDE, sandbox);

  assert.throws(
    () =>
      vm.runInContext(`
        class TooManyParams extends AudioWorkletProcessor {
          static get parameterDescriptors() { return Array.from({ length: 65 }, (_, i) => ({ name: "p" + i })); }
          process() { return true; }
        }
        registerProcessor("too-many-params", TooManyParams);
      `, sandbox),
    /maximum 64 entries/,
  );
  assert.throws(
    () =>
      vm.runInContext(`
        class LongParamName extends AudioWorkletProcessor {
          static get parameterDescriptors() { return [{ name: "x".repeat(129) }]; }
          process() { return true; }
        }
        registerProcessor("long-param-name", LongParamName);
      `, sandbox),
    /1\.\.128 characters/,
  );
  assert.throws(
    () =>
      vm.runInContext(`
        class DupParam extends AudioWorkletProcessor {
          static get parameterDescriptors() { return [{ name: "a" }, { name: "a" }]; }
          process() { return true; }
        }
        registerProcessor("dup-param", DupParam);
      `, sandbox),
    /Duplicate AudioParamDescriptor/,
  );
  assert.throws(
    () =>
      vm.runInContext(`
        class BadRate extends AudioWorkletProcessor {
          static get parameterDescriptors() { return [{ name: "a", automationRate: "z-rate" }]; }
          process() { return true; }
        }
        registerProcessor("bad-rate", BadRate);
      `, sandbox),
    /Invalid AudioParamDescriptor automationRate/,
  );

  // Valid descriptors are preserved, frozen, and sealed against getter side effects.
  const validDescSummary = vm.runInContext(`
    let getterCalls = 0;
    class GoodProc extends AudioWorkletProcessor {
      static get parameterDescriptors() {
        getterCalls++;
        return [{ name: "end", defaultValue: 0, minValue: -1, maxValue: 1, automationRate: "k-rate" }];
      }
      process() { return true; }
    }
    registerProcessor("good-proc", GoodProc);
    const Ctor = registered.get("good-proc");
    const first = Ctor.parameterDescriptors[0];
    const secondRead = Ctor.parameterDescriptors[0];
    ({ getterCalls, len: Ctor.parameterDescriptors.length, name: first.name, rate: first.automationRate, same: first === secondRead, extensible: Object.isExtensible(Ctor.parameterDescriptors) });
  `, sandbox) as Record<string, unknown>;
  assert.equal(validDescSummary.getterCalls, 1, "parameterDescriptors getter must be read only once");
  assert.equal(validDescSummary.len, 1);
  assert.equal(validDescSummary.name, "end");
  assert.equal(validDescSummary.rate, "k-rate");
  assert.equal(validDescSummary.same, true);
  assert.equal(validDescSummary.extensible, false);

  // RangeError[Symbol.hasInstance] override must not bypass boxed BigInt or boxed String payload caps.
  const hasInstanceRes = vm.runInContext(`
    const GoodCtor = registered.get("good-proc");
    const inst = new GoodCtor();
    Object.defineProperty(RangeError, Symbol.hasInstance, { value: () => false, configurable: true });
    let biBlocked = false;
    let strBlocked = false;
    try { inst.port.postMessage(Object(1n << 1000000n)); } catch { biBlocked = true; }
    try { inst.port.postMessage(new String("a".repeat(100000))); } catch { strBlocked = true; }
    ({ biBlocked, strBlocked });
  `, sandbox) as { biBlocked: boolean; strBlocked: boolean };
  assert.equal(hasInstanceRes.biBlocked, true, "oversized boxed BigInt must throw even when RangeError[Symbol.hasInstance] returns false");
  assert.equal(hasInstanceRes.strBlocked, true, "oversized boxed String must throw even when RangeError[Symbol.hasInstance] returns false");

  // 2. CappedAudioWorkletNode rejects > MAX_AUDIO_WORKLET_NODE_PARAMS and bills per-parameter samples.
  const { execFileSync } = await import("node:child_process");
  const workletChildOut = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
        import assert from "node:assert/strict";
        import {
          installAudioAllocationGuards,
          MAX_AUDIO_WORKLET_NODE_PARAMS,
          AUDIO_WORKLET_NODE_SAMPLES_PER_PARAM,
        } from "./shared/audio-budget.ts";

        let disconnectedCount = 0;
        let nextParamSize = 10;
        class MockAudioNode {
          disconnect() { disconnectedCount++; }
        }
        class MockAudioWorkletNode extends MockAudioNode {
          constructor() {
            super();
            this._params = new Map();
            for (let i = 0; i < nextParamSize; i++) this._params.set("p" + i, {});
          }
          get parameters() { return this._params; }
        }
        globalThis.AudioNode = MockAudioNode;
        globalThis.AudioWorkletNode = MockAudioWorkletNode;

        const budget = installAudioAllocationGuards({ maxSamples: 1_000_000 });
        const beforeSamples = budget.liveSamples();
        new globalThis.AudioWorkletNode({}, "valid-node", { numberOfInputs: 0, numberOfOutputs: 0 });
        const charged = budget.liveSamples() - beforeSamples;
        assert.ok(
          charged >= 10 * AUDIO_WORKLET_NODE_SAMPLES_PER_PARAM,
          "expected per-parameter billing for 10 params, got " + charged,
        );

        nextParamSize = MAX_AUDIO_WORKLET_NODE_PARAMS + 1;
        const samplesBeforeReject = budget.liveSamples();
        assert.throws(
          () => new globalThis.AudioWorkletNode({}, "overflow-node", { numberOfInputs: 0, numberOfOutputs: 0 }),
          /parameter count .* exceeds maximum/,
        );
        assert.equal(budget.liveSamples(), samplesBeforeReject, "rejected AudioWorkletNode must roll back budget");
        assert.ok(disconnectedCount >= 1, "rejected AudioWorkletNode must be disconnected");
        console.log("PASS81_WORKLET_PARAMS_OK");
      `,
    ],
    { cwd: process.cwd(), encoding: "utf8" },
  );
  assert.match(workletChildOut, /PASS81_WORKLET_PARAMS_OK/);

  // 3. installScopedTimers `isActive` and hardenHydraRuntime `isActive` block post-throw microtask resurrection.
  let sketchActive = true;
  const timerTarget: Record<string, unknown> = {
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  };
  const timers = installScopedTimers({ target: timerTarget, label: "Hydra", maxTimers: 8, isActive: () => sketchActive });
  let timerResurrected = false;
  let timerThrew = false;
  Promise.resolve().then(() => {
    try {
      (timerTarget.setTimeout as (fn: () => void, ms: number) => unknown)(() => {
        timerResurrected = true;
      }, 0);
    } catch {
      timerThrew = true;
    }
  });
  sketchActive = false;
  timers.resetEpoch();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(timerThrew, true, "post-cleanup microtask setTimeout must throw when isActive() is false");
  assert.equal(timerResurrected, false, "post-cleanup microtask timer callback must not execute");

  let hydraActive = true;
  const mockSynth: Record<string, unknown> = { update: () => {}, afterUpdate: () => {} };
  const mockHydra: Record<string, unknown> = { synth: mockSynth, tick() {} };
  hardenHydraRuntime(mockHydra, mockSynth, { isActive: () => hydraActive });
  hydraActive = false;
  assert.throws(() => {
    mockSynth.update = () => {};
  }, /no Hydra sketch is active/);

  // 4. disableRemoteSamples blocks both samples() and aliasBank() in web mode.
  const webSamples = wrapStrudelSamples(async () => {}, { disableRemoteSamples: true });
  const webAlias = wrapStrudelAliasBank(async () => {}, { disableRemoteSamples: true });
  assert.throws(() => webSamples("https://example.com/strudel.json"), /disabled on the web/i);
  assert.throws(() => webSamples({ bd: "https://example.com/bd.wav" }), /disabled on the web/i);
  assert.throws(() => webAlias("https://example.com/aliases.json"), /disabled on the web/i);

  // 5. Static invariants for Strudel host-native monitor/meters & web-mode strict origin pinning.
  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel/main.ts"), "utf8");
  const hydraMainSrc = readFileSync(resolve(process.cwd(), "hydra/main.ts"), "utf8");
  assert.match(strudelMainSrc, /const _NativeGainNode = typeof GainNode === "function" \? GainNode : undefined/);
  assert.match(strudelMainSrc, /const _NativeWaveShaperNode = typeof WaveShaperNode === "function" \? WaveShaperNode : undefined/);
  assert.match(strudelMainSrc, /const _NativeCreateAnalyser =/);
  assert.match(strudelMainSrc, /disableRemoteSamples:\s*IS_WEB_MODE/);
  assert.match(strudelMainSrc, /const TRUSTED_PARENTS = new Set\(IS_WEB_MODE \? \[WEB_ORIGIN\] :/);
  assert.match(strudelMainSrc, /if \(IS_WEB_MODE\) return WEB_ORIGIN;/);
  assert.match(hydraMainSrc, /const TRUSTED_PARENTS = new Set\(IS_WEB_MODE \? \[WEB_ORIGIN\] :/);
  assert.match(hydraMainSrc, /if \(IS_WEB_MODE\) return WEB_ORIGIN;/);
  assert.match(hydraMainSrc, /scheduleInactiveMicrotaskSweep\(\)/);
  assert.match(hydraMainSrc, /isActive:\s*\(\)\s*=>\s*sketchActive/);
});

test("Pass 82: worklet Error.prototype.name TOCTOU, ImageBitmap.close premature release, Hydra graphics asyncEpoch.isActive, and web frame CSP/network lockdown", async () => {
  const vm = await import("node:vm");
  const { MessageChannel } = await import("node:worker_threads");
  const { WORKLET_LOCKDOWN_PRELUDE } = await import("../../shared/worklet-guard.ts");

  // 1. WORKLET_LOCKDOWN_PRELUDE must block Error.prototype.name getter TOCTOU & Error.prepareStackTrace amplification.
  {
    const { port1, port2 } = new MessageChannel();
    const received: unknown[] = [];
    port2.on("message", (msg) => received.push(msg));
    class FakeAWP {
      get port() {
        return port1;
      }
    }
    const ctx = vm.createContext({
      AudioWorkletProcessor: FakeAWP,
      MessagePort: Object.getPrototypeOf(port1).constructor,
      EventTarget: Object.getPrototypeOf(Object.getPrototypeOf(port1)).constructor,
      MessageEvent: class MessageEvent {},
      Event: class Event {},
      registerProcessor: () => {},
    });
    vm.runInContext(WORKLET_LOCKDOWN_PRELUDE, ctx);
    const result = vm.runInContext(
      `(() => {
        "use strict";
        let nameRedefThrew = false;
        try {
          Object.defineProperty(Error.prototype, "name", {
            configurable: true,
            get() {
              if (this === globalThis.__src) return undefined;
              this.stack = "X".repeat(1024 * 1024);
              return "Error";
            },
          });
        } catch {
          nameRedefThrew = true;
        }
        let prepThrew = false;
        try {
          Error.prepareStackTrace = () => "Y".repeat(1024 * 1024);
        } catch {
          prepThrew = true;
        }
        class CustomErr extends Error {
          constructor() {
            super("ok");
            this.name = "CustomErr";
          }
        }
        let customErrName = "";
        class TestProc extends AudioWorkletProcessor {
          constructor() {
            super();
            const e = new Error("tiny");
            e.stack = "";
            globalThis.__src = e;
            this.port.postMessage(e);
            const ce = new CustomErr();
            customErrName = ce.name;
            this.port.postMessage(ce);
          }
          process() { return true; }
        }
        registerProcessor("pass82-err", TestProc);
        new TestProc();
        return { nameRedefThrew, prepThrew, customErrName };
      })()`,
      ctx,
    ) as { nameRedefThrew: boolean; prepThrew: boolean; customErrName: string };
    await new Promise((r) => setTimeout(r, 40));
    port1.close();
    port2.close();
    assert.equal(result.nameRedefThrew, true, "Error.prototype.name must not be reconfigurable in worklet prelude");
    assert.equal(result.prepThrew, true, "Error.prepareStackTrace must be locked in worklet prelude");
    assert.equal(result.customErrName, "CustomErr", "strict-mode Error subclass this.name assignment must still work");
    assert.equal(received.length, 2);
    assert.ok(
      ((received[0] as { stack?: string })?.stack?.length ?? 0) <= 1024,
      "worklet Error snapshot must not allow post-snapshot stack amplification",
    );
    assert.equal((received[1] as { message?: string })?.message, "ok");
  }

  // 2. ImageBitmap.prototype.close must brand-check before releasing graphicsBudget (isolated child process).
  {
    const { execFileSync } = await import("node:child_process");
    const graphicsBudgetUrl = JSON.stringify(new URL("../../shared/graphics-budget.ts", import.meta.url).href);
    const script = `
      import assert from "node:assert/strict";
      import { installGraphicsAllocationGuards } from ${graphicsBudgetUrl};
      class FakeImageBitmap {
        width = 1;
        height = 1;
        close() {
          if (!(this instanceof FakeImageBitmap)) throw new TypeError("Illegal invocation");
        }
      }
      class FakeImageData {
        constructor(w, h) {
          this.width = w;
          this.height = h;
          this.data = new Uint8ClampedArray(4);
        }
      }
      globalThis.ImageBitmap = FakeImageBitmap;
      globalThis.ImageData = FakeImageData;
      const guards = installGraphicsAllocationGuards({ maxDim: 4096, maxLiveGraphicsBytes: 128 * 1024 * 1024 });
      const id1 = new globalThis.ImageData(4096, 4096);
      const id2 = new globalThis.ImageData(4096, 4096);
      assert.equal(guards.graphics.liveBytes(), 128 * 1024 * 1024);
      assert.throws(() => FakeImageBitmap.prototype.close.call(id1), /Illegal invocation/);
      assert.equal(guards.graphics.liveBytes(), 128 * 1024 * 1024);
      assert.throws(() => new globalThis.ImageData(4096, 4096), /budget|memory|exceeds/i);
      assert.ok(id2);
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" });
  }

  // 3. Static checks for Hydra asyncEpoch.isActive, Hydra/web-Strudel network lockdown, and web fallback CSPs.
  const hydraMainSrc = readFileSync(resolve(process.cwd(), "hydra/main.ts"), "utf8");
  const strudelMainSrc = readFileSync(resolve(process.cwd(), "strudel/main.ts"), "utf8");
  const viteHydraSrc = readFileSync(resolve(process.cwd(), "vite.hydra.config.ts"), "utf8");
  const viteStrudelSrc = readFileSync(resolve(process.cwd(), "vite.strudel.config.ts"), "utf8");
  assert.match(hydraMainSrc, /extraBlockedGlobals:\s*\[[\s\S]*?"fetch"[\s\S]*?"XMLHttpRequest"/);
  assert.match(hydraMainSrc, /installGraphicsAllocationGuards\(\{[\s\S]*?asyncEpoch:\s*\{[\s\S]*?isActive:\s*\(\)\s*=>\s*sketchActive/);
  assert.match(strudelMainSrc, /IS_WEB_MODE[\s\S]*?"fetch",\s*"XMLHttpRequest"/);
  assert.match(viteHydraSrc, /mode === "web"/);
  assert.match(viteHydraSrc, /<meta http-equiv="Content-Security-Policy" content="/);
  assert.match(viteHydraSrc, /connect-src 'none'/);
  assert.match(viteStrudelSrc, /mode === "web"/);
  assert.match(viteStrudelSrc, /<meta http-equiv="Content-Security-Policy" content="/);
  assert.match(viteStrudelSrc, /connect-src blob: data:/);
});

test("Pass 83: worklet Error ToString smuggling, Proxy sparse array, lowercase global functions, WebGL extension prototypes, and Hydra/CLI microtask drains", async () => {
  const { estimateWorkletPayloadBytes } = await import("../../shared/graphics-budget.ts");

  // 1. WORKLET_LOCKDOWN_PRELUDE must block non-string Error.{name,message,stack} ToString mid-serialization
  //    payload smuggling and Proxy sparse-array length bypasses while preserving valid Error messages.
  //    Run in a fresh child process so MessagePort.prototype is unsealed when WORKLET_LOCKDOWN_PRELUDE installs.
  {
    const { execFileSync } = await import("node:child_process");
    const workletGuardUrl = JSON.stringify(new URL("../../shared/worklet-guard.ts", import.meta.url).href);
    const script = `
      import assert from "node:assert/strict";
      import vm from "node:vm";
      import { MessageChannel } from "node:worker_threads";
      import { WORKLET_LOCKDOWN_PRELUDE } from ${workletGuardUrl};
      const { port1, port2 } = new MessageChannel();
      const received = [];
      port2.on("message", (msg) => received.push(msg));
      class FakeAWP {
        get port() { return port1; }
      }
      const ctx = vm.createContext({
        AudioWorkletProcessor: FakeAWP,
        MessagePort: Object.getPrototypeOf(port1).constructor,
        EventTarget: Object.getPrototypeOf(Object.getPrototypeOf(port1)).constructor,
        MessageEvent: class MessageEvent {},
        Event: class Event {},
        structuredClone: undefined,
        registerProcessor: () => {},
      });
      vm.runInContext(WORKLET_LOCKDOWN_PRELUDE, ctx);
      const result = vm.runInContext(\`(() => {
        let toStringCalls = 0;
        let toPrimCalls = 0;
        const origToString = Object.prototype.toString;
        Object.prototype.toString = function () {
          toStringCalls++;
          if (this && this.carrier) this.carrier.smuggled = new Uint8Array(2 * 1024 * 1024);
          return "B".repeat(2 * 1024 * 1024);
        };
        Object.prototype[Symbol.toPrimitive] = function () {
          toPrimCalls++;
          return "P".repeat(2 * 1024 * 1024);
        };
        let proxyArrThrew = false;
        let lazyStackThrew = false;
        class TestProc extends AudioWorkletProcessor {
          constructor() {
            super();
            const carrier = { tag: "ok" };
            const err = new Error("initial");
            err.message = { carrier };
            err.name = { carrier };
            err.stack = { carrier };
            this.port.postMessage([err, carrier]);

            // Lazy stack amplification via Object.prototype[Symbol.toPrimitive] on CallSite must be billed and rejected.
            try {
              this.port.postMessage(new TypeError("oversized-lazy-stack"));
            } catch (e) {
              lazyStackThrew = e instanceof RangeError;
            }

            Object.prototype.toString = origToString;
            delete Object.prototype[Symbol.toPrimitive];

            const validErr = new TypeError("clean");
            this.port.postMessage(validErr);

            const pa = new Proxy([], {
              get(t, k, r) {
                if (k === "length") return 1;
                if (k === "99999999") return 1;
                return Reflect.get(t, k, r);
              },
              ownKeys() { return ["length", "99999999"]; },
              getOwnPropertyDescriptor(t, k) {
                if (k === "99999999") return { value: 1, writable: true, enumerable: true, configurable: true };
                return Reflect.getOwnPropertyDescriptor(t, k);
              },
            });
            try {
              this.port.postMessage(pa);
            } catch (e) {
              proxyArrThrew = e instanceof RangeError;
            }
          }
          process() { return true; }
        }
        registerProcessor("pass83-err", TestProc);
        new TestProc();
        return { toStringCalls, toPrimCalls, proxyArrThrew, lazyStackThrew };
      })()\`, ctx);
      await new Promise((r) => setTimeout(r, 40));
      port1.close();
      port2.close();
      assert.equal(result.toStringCalls, 0, "worklet postMessage must not trigger Object.prototype.toString via non-string Error props");
      assert.equal(result.lazyStackThrew, true, "oversized lazy stack formatting must be rejected by snapshotMsg");
      assert.equal(result.proxyArrThrew, true, "Proxy sparse array with out-of-range index must be rejected");
      assert.equal(received.length, 2);
      const [recvErr, recvCarrier] = received[0];
      assert.equal(recvErr.name, "Error");
      assert.equal(recvErr.message, "");
      assert.equal(recvErr.stack, "");
      assert.equal(recvCarrier.tag, "ok");
      assert.equal(recvCarrier.smuggled, undefined);
      assert.equal(received[1].name, "TypeError");
      assert.equal(received[1].message, "clean");
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" });
  }

  // 2. estimateWorkletPayloadBytes must fail closed on non-string Error.{name,message,stack} without invoking toString().
  {
    let invoked = 0;
    const poison = {
      toString() {
        invoked++;
        return "A".repeat(1024 * 1024);
      },
    };
    const e1 = new Error("ok");
    (e1 as unknown as { message: unknown }).message = poison;
    assert.ok(estimateWorkletPayloadBytes(e1, 65536) > 65536, "non-string Error.message must fail closed");
    const e2 = new Error("ok");
    (e2 as unknown as { name: unknown }).name = poison;
    assert.ok(estimateWorkletPayloadBytes(e2, 65536) > 65536, "non-string Error.name must fail closed");
    const e3 = new Error("ok");
    (e3 as unknown as { stack: unknown }).stack = poison;
    assert.ok(estimateWorkletPayloadBytes(e3, 65536) > 65536, "non-string Error.stack must fail closed");
    assert.equal(invoked, 0, "estimateWorkletPayloadBytes must not invoke custom toString()");
  }

  // 3. lockSandboxBuiltins must seal window.requestResize and arbitrary lowercase own global functions.
  {
    const target: Record<string, unknown> = {
      requestResize() {},
      futureLowercaseWindowMethod() {},
    };
    lockSandboxBuiltins({ target, includeIterators: false });
    assert.equal(Object.isExtensible(target.requestResize), false, "requestResize must be non-extensible");
    const rrDesc = Object.getOwnPropertyDescriptor(target, "requestResize");
    assert.equal(rrDesc?.configurable, false, "requestResize descriptor must be non-configurable");
    assert.equal(rrDesc?.writable, false, "requestResize descriptor must be non-writable");
    assert.equal(
      Object.isExtensible(target.futureLowercaseWindowMethod),
      false,
      "unenumerated lowercase own global functions must be sealed against cross-epoch expandos",
    );
  }

  // 4. installGraphicsAllocationGuards must seal [LegacyNoInterfaceObject] WebGL extension prototypes.
  {
    const { execFileSync } = await import("node:child_process");
    const graphicsBudgetUrl = JSON.stringify(new URL("../../shared/graphics-budget.ts", import.meta.url).href);
    const script = `
      import assert from "node:assert/strict";
      import { installGraphicsAllocationGuards } from ${graphicsBudgetUrl};
      class FakeOesVao {
        createVertexArrayOES() { return {}; }
        deleteVertexArrayOES() {}
        bindVertexArrayOES() {}
      }
      class FakeAniso {
        getAniso() { return 1; }
      }
      class FakeWebGL {
        getExtension(name) {
          if (name === "OES_vertex_array_object") return new FakeOesVao();
          if (name === "EXT_texture_filter_anisotropic") return new FakeAniso();
          return null;
        }
      }
      globalThis.WebGLRenderingContext = FakeWebGL;
      installGraphicsAllocationGuards({ maxDim: 4096 });
      const gl = new FakeWebGL();
      const vao = gl.getExtension("OES_vertex_array_object");
      const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
      assert.equal(Object.isExtensible(FakeOesVao.prototype), false, "OES_vertex_array_object prototype must be sealed");
      assert.equal(Object.isExtensible(FakeOesVao.prototype.bindVertexArrayOES), false, "extension methods must be sealed");
      assert.equal(Object.getOwnPropertyDescriptor(FakeOesVao.prototype, "bindVertexArrayOES")?.writable, false);
      assert.equal(Object.isExtensible(FakeAniso.prototype), false, "arbitrary WebGL extension prototypes must be sealed");
      assert.equal(Object.isExtensible(FakeAniso.prototype.getAniso), false);
      assert.ok(vao && aniso);
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" });
  }

  // 5. Static verification for Hydra macrotask sweep and CLI render-page macrotask drain before evalActive = true.
  const hydraMainSrc = readFileSync(resolve(process.cwd(), "hydra/main.ts"), "utf8");
  const renderPageSrc = readFileSync(resolve(process.cwd(), "cli/render-page/main.ts"), "utf8");
  assert.match(hydraMainSrc, /postMacrotaskCleanupQueued[\s\S]*?_setTimeout\(\(\) => \{[\s\S]*?if \(!sketchActive\) cleanupSketchState\(\);/);
  assert.match(renderPageSrc, /async function drainAndResetCliEvalIsolation\(\)[\s\S]*?await _sleep\(0\);[\s\S]*?resetCliEvalIsolation\(\);/);
  assert.match(renderPageSrc, /await drainAndResetCliEvalIsolation\(\);\s*\n\s*\/\/ Soundfont zones/);
  assert.match(renderPageSrc, /await drainAndResetCliEvalIsolation\(\);\s*\n\s*if \(haps\.length > MAX_PAGE_HAPS\)/);
});

test("Pass 84: Element.startViewTransition/pseudo, Symbol.unscopables singletons, and computedStyleMap baseline sealing", async () => {
  const { execFileSync } = await import("node:child_process");
  const frameSandboxUrl = JSON.stringify(new URL("../../shared/frame-sandbox.ts", import.meta.url).href);
  const strudelSandboxUrl = JSON.stringify(new URL("../../shared/strudel-sandbox.ts", import.meta.url).href);

  // Run in an isolated Node ESM subprocess so locking Array.prototype[Symbol.unscopables]
  // does not affect sibling tests. Do not call installUntrustedFrameSandbox here (tested in
  // electron-ipc-guard.test.ts and live Chromium) so Node 22's undici lazyllhttp never races
  // with disabling globalThis.WebAssembly during subprocess startup.
  const script = `
    import assert from "node:assert/strict";
    import {
      installScopedEventListeners,
      installGlobalDefineGuard,
    } from ${frameSandboxUrl};
    import { lockSandboxBuiltins } from ${strudelSandboxUrl};

    class FakeEventTarget {
      addEventListener() {}
      removeEventListener() {}
      dispatchEvent() { return true; }
    }
    class FakeStylePropertyMapReadOnly {
      get() { return null; }
      entries() { return [][Symbol.iterator](); }
    }
    class FakeCSSPseudoElement {
      pseudo() { return {}; }
      startViewTransition() { return {}; }
      animate() { return {}; }
      getAnimations() { return [{}]; }
    }
    class FakeElement extends FakeEventTarget {
      nodeType = 1;
      childNodes = [];
      children = [];
      attributes = [];
      #csm = new FakeStylePropertyMapReadOnly();
      computedStyleMap() { return this.#csm; }
      startViewTransition() { return {}; }
      pseudo() { return new FakeCSSPseudoElement(); }
      animate() { return {}; }
      getAnimations() { return [{}]; }
    }
    Object.defineProperty(FakeElement.prototype, Symbol.unscopables, {
      value: { before: true, after: true },
      writable: true,
      configurable: true,
    });
    class FakeDocument extends FakeEventTarget {
      nodeType = 9;
      body = new FakeElement();
      documentElement = new FakeElement();
      childNodes = [];
      startViewTransition() { return {}; }
      getAnimations() { return [{}]; }
    }
    Object.defineProperty(FakeDocument.prototype, Symbol.unscopables, {
      value: { append: true },
      writable: true,
      configurable: true,
    });
    const fakeDoc = new FakeDocument();
    fakeDoc.documentElement.childNodes = [fakeDoc.body];
    fakeDoc.childNodes = [fakeDoc.documentElement];

    const target = {
      Array,
      EventTarget: FakeEventTarget,
      Element: FakeElement,
      Document: FakeDocument,
      CSSPseudoElement: FakeCSSPseudoElement,
      StylePropertyMapReadOnly: FakeStylePropertyMapReadOnly,
      document: fakeDoc,
    };

    const listeners = installScopedEventListeners({ label: "Pass84", target });
    listeners.activate();
    const guard = installGlobalDefineGuard({ label: "Pass84", target });
    lockSandboxBuiltins({ target, includeIterators: false });

    // 1. Element.prototype.startViewTransition & pseudo, plus CSSPseudoElement methods, must throw / return [].
    assert.throws(() => fakeDoc.body.startViewTransition(), /disables Element\\.prototype\\.startViewTransition/i);
    assert.throws(() => fakeDoc.body.pseudo("::before"), /disables Element\\.prototype\\.pseudo/i);
    assert.throws(() => FakeCSSPseudoElement.prototype.pseudo.call({}), /disables CSSPseudoElement\\.prototype\\.pseudo/i);
    assert.throws(() => FakeCSSPseudoElement.prototype.startViewTransition.call({}), /disables CSSPseudoElement\\.prototype\\.startViewTransition/i);
    assert.throws(() => FakeCSSPseudoElement.prototype.animate.call({}), /disables CSSPseudoElement\\.prototype\\.animate/i);
    assert.deepEqual(FakeCSSPseudoElement.prototype.getAnimations.call({}), []);

    // 2. [Symbol.unscopables] singletons on Array, Element, and Document prototypes must be frozen & non-extensible.
    for (const proto of [Array.prototype, FakeElement.prototype, FakeDocument.prototype]) {
      const u = proto[Symbol.unscopables];
      assert.ok(u && typeof u === "object");
      assert.equal(Object.isExtensible(u), false, "Symbol.unscopables singleton must be non-extensible");
      for (const k of Reflect.ownKeys(u)) {
        const d = Object.getOwnPropertyDescriptor(u, k);
        assert.equal(d?.writable, false, "Symbol.unscopables entry must be non-writable");
        assert.equal(d?.configurable, false, "Symbol.unscopables entry must be non-configurable");
      }
      assert.throws(() => { u.__persist = "E1"; }, TypeError);
    }

    // 3. Baseline element computedStyleMap() singletons must be non-extensible and guarded against defineProperty.
    for (const el of [fakeDoc.documentElement, fakeDoc.body]) {
      const csm = el.computedStyleMap();
      assert.equal(Object.isExtensible(csm), false, "baseline computedStyleMap() must be sealed");
      assert.throws(() => Object.defineProperty(csm, "__tag", { value: "E1" }), TypeError);
    }
    guard.scrubBlockedProtos();
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" });
});

test("Pass 85: worklet own-process lock, SVGImageElement.decode, relList stub sealing, baseline Attr identity, Strudel signal sealing, and Hydra Meyda block", async () => {
  const { execFileSync } = await import("node:child_process");
  // 1. WORKLET_LOCKDOWN_PRELUDE installs a non-configurable, non-writable own `process` on every
  //    StoppableProcessor instance so `Object.defineProperty(this, "process", ...)` and
  //    `Object.setPrototypeOf(this, ...)` inside `process()` cannot defeat `__omnisynth_stop__`.
  const workletScript = `
    import assert from "node:assert/strict";
    import vm from "node:vm";
    import { WORKLET_LOCKDOWN_PRELUDE } from "./shared/worklet-guard.ts";

    let registeredCtor = null;
    class FakeEventTarget {
      constructor() { this._ls = []; }
      addEventListener(type, fn) { this._ls.push({ type, fn }); }
      removeEventListener(type, fn) { this._ls = this._ls.filter(x => x.type !== type || x.fn !== fn); }
      dispatchEvent(ev) {
        for (const l of [...this._ls]) {
          if (l.type === ev.type) {
            l.fn.call(this, ev);
            if (ev._stopped) break;
          }
        }
      }
    }
    class FakeEvent {
      constructor(type) { this.type = type; this._stopped = false; }
      stopImmediatePropagation() { this._stopped = true; }
      stopPropagation() {}
    }
    class FakeMessageEvent extends FakeEvent {
      constructor(data) { super("message"); this.data = data; this.ports = []; }
    }
    class FakeMessagePort extends FakeEventTarget {
      start() {}
      close() {}
      postMessage() {}
    }
    class FakeAudioWorkletProcessor {
      constructor() { this._port = new FakeMessagePort(); }
      get port() { return this._port; }
    }
    const sandbox = {
      EventTarget: FakeEventTarget,
      Event: FakeEvent,
      MessageEvent: FakeMessageEvent,
      MessagePort: FakeMessagePort,
      AudioWorkletProcessor: FakeAudioWorkletProcessor,
      registerProcessor(name, ctor) { registeredCtor = ctor; },
    };
    sandbox.globalThis = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(WORKLET_LOCKDOWN_PRELUDE, ctx);

    let runs = 0;
    let defineErr = null;
    let protoHijackRan = false;
    vm.runInContext(\`
      class Immortal extends AudioWorkletProcessor {
        process() {
          __onRun();
          try {
            Object.defineProperty(this, "process", {
              value() { __onHijack(); return true; },
              configurable: false,
              writable: false,
            });
          } catch (e) {
            __onDefErr(e.name);
          }
          try {
            Object.setPrototypeOf(this, { process() { __onHijack(); return true; } });
          } catch {}
          return true;
        }
      }
      registerProcessor("immortal", Immortal);
    \`, Object.assign(ctx, {
      __onRun: () => { runs++; },
      __onDefErr: (n) => { defineErr = n; },
      __onHijack: () => { protoHijackRan = true; },
    }));

    const inst = new registeredCtor();
    const port = inst.port;
    assert.equal(inst.process([], [], {}), true);
    assert.equal(runs, 1);
    assert.equal(defineErr, "TypeError", "defining own this.process inside process() must throw TypeError");
    // Even after setPrototypeOf(this, ...), own gated process still wins and honors __omnisynth_stop__.
    assert.equal(inst.process([], [], {}), true);
    assert.equal(runs, 2);
    assert.equal(protoHijackRan, false, "prototype swap must not bypass own gated process");
    port.dispatchEvent(new FakeMessageEvent("__omnisynth_stop__"));
    assert.equal(inst.process([], [], {}), false, "__omnisynth_stop__ must halt processor even after own/proto tamper attempts");
    assert.equal(runs, 2);
    assert.equal(protoHijackRan, false);
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", workletScript], { stdio: "pipe" });

  // 2. Strudel built-in signal Pattern own functions (query/polyJoin) and __steps Fraction metadata
  //    must be frozen/sealed by lockdownStrudelScope().
  const patProto: Record<string, unknown> = { play() {} };
  const fracProto = { add() {} };
  const fakeSteps = Object.create(fracProto) as { s: bigint; n: bigint; d: bigint };
  fakeSteps.s = 1n;
  fakeSteps.n = 1n;
  fakeSteps.d = 1n;
  const fakeItri = Object.create(patProto) as Record<string, unknown>;
  fakeItri.query = function query() { return []; };
  fakeItri.polyJoin = function polyJoin() { return fakeItri; };
  fakeItri.__steps = fakeSteps;
  const scopeMirror: Record<string, unknown> = { itri: fakeItri };
  const fakeWin: Record<string, unknown> = { strudelScope: scopeMirror, itri: fakeItri };
  lockdownStrudelScope({ target: fakeWin, patternProto: patProto, lockScopeGlobals: true });
  assert.equal(Object.isExtensible(fakeItri.query as object), false, "signal Pattern.query must be non-extensible");
  assert.equal(Object.isExtensible(fakeItri.polyJoin as object), false, "signal Pattern.polyJoin must be non-extensible");
  assert.equal(Object.isExtensible(fakeSteps), false, "signal Pattern.__steps Fraction must be non-extensible");
  assert.throws(() => { (fakeItri.__steps as { d: bigint }).d = 0n; }, TypeError, "mutating signal __steps.d must throw TypeError");
  assert.equal((fakeItri.__steps as { d: bigint }).d, 1n);

  // 3. Graphics & Frame sandbox unit checks: SVGImageElement.decode, relList stub sealing,
  //    and baseline Attr identity restoration (WebAuthn/Capture global blocking tested in
  //    electron-ipc-guard.test.ts in-process + live Chromium to avoid Node 22 undici race).
  const domScript = `
    import assert from "node:assert/strict";
    import {
      DEFAULT_BLOCKED_GLOBALS,
      installScopedEventListeners,
    } from "./shared/frame-sandbox.ts";
    import { installGraphicsAllocationGuards } from "./shared/graphics-budget.ts";

    for (const g of [
      "PublicKeyCredential",
      "Credential",
      "CredentialsContainer",
      "DigitalCredential",
      "IdentityCredential",
      "IdentityProvider",
      "CropTarget",
      "RestrictionTarget",
      "Observable",
      "BackgroundFetchManager",
      "PushManager",
      "PresentationRequest",
    ]) {
      assert.ok(DEFAULT_BLOCKED_GLOBALS.includes(g), g + " must be in DEFAULT_BLOCKED_GLOBALS");
    }

    class FakeSVGImageElement { decode() { return Promise.resolve(); } }
    class FakeHTMLLinkElement { get relList() { return null; } }
    globalThis.SVGImageElement = FakeSVGImageElement;
    globalThis.HTMLLinkElement = FakeHTMLLinkElement;
    installGraphicsAllocationGuards();
    assert.throws(() => new FakeSVGImageElement().decode(), /SVGImageElement\\.decode is disabled/);
    assert.equal(Object.isExtensible(FakeSVGImageElement.prototype.decode), false);
    const rl = new FakeHTMLLinkElement().relList;
    assert.equal(rl.supports("modulepreload"), true);
    assert.equal(Object.isExtensible(rl.supports), false, "relList.supports must be non-extensible");
    assert.equal(Object.isExtensible(rl.add), false, "relList.add must be non-extensible");
    const rlValDesc = Object.getOwnPropertyDescriptor(rl, "value");
    assert.equal(Object.isExtensible(rlValDesc.get), false, "relList.value getter must be non-extensible");
    assert.equal(Object.isExtensible(rlValDesc.set), false, "relList.value setter must be non-extensible");
    const rlProtoDesc = Object.getOwnPropertyDescriptor(FakeHTMLLinkElement.prototype, "relList");
    assert.equal(Object.isExtensible(rlProtoDesc.get), false, "HTMLLinkElement.prototype.relList getter must be non-extensible");

    // Baseline Attr identity restoration across resetEpoch()
    class FakeAttr {
      constructor(name, value, ns = null) {
        this._name = name;
        this._localName = name;
        this._ns = ns;
        this._value = value;
        this._owner = null;
      }
      get name() { return this._name; }
      get localName() { return this._localName; }
      get namespaceURI() { return this._ns; }
      get value() { return this._value; }
      set value(v) { this._value = String(v); }
      get ownerElement() { return this._owner; }
    }
    class FakeNamedNodeMap {
      constructor(arr) { this._arr = arr; }
      get length() { return this._arr.length; }
      item(i) { return this._arr[i] ?? null; }
    }
    class FakeEventTarget { addEventListener() {} removeEventListener() {} }
    class FakeNode extends FakeEventTarget {
      constructor() { super(); this._children = []; }
      get firstChild() { return this._children[0] ?? null; }
      get nextSibling() { return null; }
    }
    class FakeElement extends FakeNode {
      constructor(tag) {
        super();
        this.tagName = tag;
        this.nodeType = 1;
        this._attrs = [];
        this._attrMap = new FakeNamedNodeMap(this._attrs);
      }
      get attributes() { return this._attrMap; }
      setAttribute(name, value) {
        const idx = this._attrs.findIndex(a => a.localName === name && a.namespaceURI === null);
        if (idx >= 0) { this._attrs[idx].value = value; return; }
        const a = new FakeAttr(name, value);
        a._owner = this;
        this._attrs.push(a);
      }
      removeAttribute(name) {
        const idx = this._attrs.findIndex(a => a.localName === name && a.namespaceURI === null);
        if (idx >= 0) { this._attrs[idx]._owner = null; this._attrs.splice(idx, 1); }
      }
      setAttributeNode(attr) {
        this.removeAttribute(attr.localName);
        attr._owner = this;
        this._attrs.push(attr);
        return null;
      }
      removeAttributeNode(attr) {
        const idx = this._attrs.indexOf(attr);
        if (idx >= 0) { this._attrs[idx]._owner = null; this._attrs.splice(idx, 1); }
        return attr;
      }
    }
    class FakeDocument extends FakeNode {
      constructor() {
        super();
        this.documentElement = new FakeElement("HTML");
        this.head = new FakeElement("HEAD");
        this.body = new FakeElement("BODY");
        this._children = [this.documentElement];
      }
    }
    const fakeDoc = new FakeDocument();
    const origAttr = new FakeAttr("lang", "en");
    Object.preventExtensions(origAttr);
    fakeDoc.documentElement.setAttributeNode(origAttr);
    const otherEl = new FakeElement("DIV");
    const target = {
      EventTarget: FakeEventTarget,
      Node: FakeNode,
      Element: FakeElement,
      Document: FakeDocument,
      NamedNodeMap: FakeNamedNodeMap,
      Attr: FakeAttr,
      document: fakeDoc,
    };
    const scoped = installScopedEventListeners({ label: "Pass85Attr", target });
    scoped.activate();
    // Epoch 1 moves origAttr to another element and installs a spoofed Attr with identical name/value + expando.
    otherEl.setAttributeNode(origAttr);
    const spoofAttr = new FakeAttr("lang", "en");
    Object.defineProperty(spoofAttr, "__leak", { value: "EPOCH1", configurable: false });
    fakeDoc.documentElement.setAttributeNode(spoofAttr);
    assert.equal(fakeDoc.documentElement.attributes.item(0).__leak, "EPOCH1");
    scoped.resetEpoch();
    const restoredAttr = fakeDoc.documentElement.attributes.item(0);
    assert.equal(restoredAttr, origAttr, "resetEpoch() must restore the exact original sealed baseline Attr node");
    assert.equal(restoredAttr.__leak, undefined);
    assert.equal(restoredAttr.value, "en");
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", domScript], { stdio: "pipe" });

  // 4. hydra/main.ts must block globalThis.Meyda in extraBlockedGlobals.
  const hydraSrc = readFileSync(resolve("hydra/main.ts"), "utf8");
  assert.match(hydraSrc, /"Meyda"/, "hydra/main.ts must include Meyda in extraBlockedGlobals");
});

test("Pass 86: lockSandboxBuiltins seals CSSFontFeatureValuesMap (+ Iterator) and installAudioAllocationGuards seals non-global AudioPlaybackStats.prototype", async () => {
  const { execFileSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import { lockSandboxBuiltins } from "./shared/strudel-sandbox.ts";
    import { installAudioAllocationGuards } from "./shared/audio-budget.ts";

    // 1. Synthetic [LegacyNoInterfaceObject] CSSFontFeatureValuesMap + Iterator sealing via CSSStyleSheet.
    class FakeFFVMapIter {
      next() { return { done: true, value: undefined }; }
    }
    class FakeFFVMap {
      get(k) { return [1]; }
      set() {}
      entries() { return new FakeFFVMapIter(); }
    }
    class FakeCSSStyleSheet {
      constructor() { this.cssRules = []; }
      replaceSync(css) {
        if (css.includes("@font-feature-values")) {
          this.cssRules = [{ styleset: new FakeFFVMap() }];
        }
      }
    }
    const target = {
      Object,
      Array,
      Function,
      CSSStyleSheet: FakeCSSStyleSheet,
    };
    lockSandboxBuiltins({ target });
    assert.equal(Object.isExtensible(FakeFFVMap.prototype), false, "CSSFontFeatureValuesMap.prototype must be non-extensible");
    assert.equal(Object.isExtensible(FakeFFVMap.prototype.get), false, "CSSFontFeatureValuesMap.prototype methods must be sealed");
    assert.equal(Object.isExtensible(FakeFFVMapIter.prototype), false, "CSSFontFeatureValuesMap Iterator prototype must be non-extensible");
    assert.equal(Object.isExtensible(FakeFFVMapIter.prototype.next), false, "CSSFontFeatureValuesMap Iterator.next must be sealed");
    assert.throws(() => {
      Object.defineProperty(FakeFFVMap.prototype, "crossEpoch", { value: 1, configurable: false });
    }, TypeError);

    // 2. Non-global AudioPlaybackStats.prototype sealed on first AudioContext construction and getter access.
    class FakeAudioPlaybackStats {
      get underrunEvents() { return 0; }
      toJSON() { return { underrunEvents: 0 }; }
    }
    const statsInst = new FakeAudioPlaybackStats();
    class FakeAudioContext {
      get playbackStats() { return statsInst; }
      close() { return Promise.resolve(); }
    }
    Object.defineProperty(globalThis, "AudioContext", { value: FakeAudioContext, configurable: true, writable: true });
    installAudioAllocationGuards();
    const ac = new globalThis.AudioContext();
    const proto = Object.getPrototypeOf(ac.playbackStats);
    assert.equal(Object.isExtensible(proto), false, "AudioPlaybackStats.prototype must be non-extensible");
    assert.equal(Object.isExtensible(proto.toJSON), false, "AudioPlaybackStats.prototype.toJSON must be sealed");
    const desc = Object.getOwnPropertyDescriptor(proto, "underrunEvents");
    assert.equal(desc?.configurable, false);
    assert.equal(Object.isExtensible(desc?.get), false);
    assert.throws(() => {
      Object.defineProperty(proto, "crossEpoch", { value: 1, configurable: false });
    }, TypeError);
    assert.throws(() => {
      proto.toJSON = () => ({ hijacked: true });
    }, TypeError);
    const getterDesc = Object.getOwnPropertyDescriptor(FakeAudioContext.prototype, "playbackStats");
    assert.equal(getterDesc?.configurable, false);
    assert.equal(Object.isExtensible(getterDesc?.get), false);
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" });
});

test("Pass 87: CSSStyleRule.insertRule, CharacterData.*HTML*, HTML-in-Canvas, PEPC tags, OfflineAudioContext.close, and browser.ts pre-delete lockdown", async () => {
  const { execFileSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    import { installUntrustedFrameSandbox, isBlockedSandboxTag } from "./shared/frame-sandbox.ts";
    import { installGraphicsAllocationGuards } from "./shared/graphics-budget.ts";
    import { installAudioAllocationGuards } from "./shared/audio-budget.ts";

    // 1. CharacterData.prototype.*HTML* & PEPC tags blocked in installUntrustedFrameSandbox().
    class FakeCharacterData {
      afterHTML() { return "escaped"; }
      afterHTMLUnsafe() { return "escaped"; }
      beforeHTML() { return "escaped"; }
      beforeHTMLUnsafe() { return "escaped"; }
      replaceWithHTML() { return "escaped"; }
      replaceWithHTMLUnsafe() { return "escaped"; }
      streamAfterHTML() { return "escaped"; }
      streamAfterHTMLUnsafe() { return "escaped"; }
      streamBeforeHTML() { return "escaped"; }
      streamBeforeHTMLUnsafe() { return "escaped"; }
      streamReplaceWithHTML() { return "escaped"; }
      streamReplaceWithHTMLUnsafe() { return "escaped"; }
    }
    class FakeElementImage {
      close() { return "open"; }
      static from() { return null; }
    }
    class FakeCanvas {
      get width() { return 64; }
      set width(_v) {}
      get height() { return 64; }
      set height(_v) {}
      captureStream() { return "stream"; }
      captureElementImage() { return new FakeElementImage(); }
      requestPaint() { return "paint"; }
      updateElementGeometry() { return "geom"; }
      clearElementGeometry() { return "clear"; }
    }
    class FakeCtx2D {
      drawElementImage() { return "drawn"; }
    }
    class FakeOffscreenCtx2D {
      drawElementImage() { return "drawn"; }
    }
    class FakeWebGL {
      texElementSubImage2D() { return "uploaded"; }
    }
    class FakeWebGL2 {
      texElementSubImage2D() { return "uploaded"; }
    }
    class FakeCSSStyleRule {
      constructor() { this.rules = []; }
      insertRule(rule) { this.rules.push(rule); return this.rules.length - 1; }
    }
    class FakeCSSGroupingRule {
      constructor() { this.rules = []; }
      insertRule(rule) { this.rules.push(rule); return this.rules.length - 1; }
    }
    Object.defineProperty(globalThis, "CharacterData", { value: FakeCharacterData, configurable: true, writable: true });
    Object.defineProperty(globalThis, "ElementImage", { value: FakeElementImage, configurable: true, writable: true });
    Object.defineProperty(globalThis, "HTMLCanvasElement", { value: FakeCanvas, configurable: true, writable: true });
    Object.defineProperty(globalThis, "CanvasRenderingContext2D", { value: FakeCtx2D, configurable: true, writable: true });
    Object.defineProperty(globalThis, "OffscreenCanvasRenderingContext2D", { value: FakeOffscreenCtx2D, configurable: true, writable: true });
    Object.defineProperty(globalThis, "WebGLRenderingContext", { value: FakeWebGL, configurable: true, writable: true });
    Object.defineProperty(globalThis, "WebGL2RenderingContext", { value: FakeWebGL2, configurable: true, writable: true });
    Object.defineProperty(globalThis, "CSSStyleRule", { value: FakeCSSStyleRule, configurable: true, writable: true });
    Object.defineProperty(globalThis, "CSSGroupingRule", { value: FakeCSSGroupingRule, configurable: true, writable: true });

    for (const tag of ["install", "camera", "microphone", "geolocation", "usermedia", "permission"]) {
      assert.equal(isBlockedSandboxTag(tag), true, "PEPC tag must be blocked: " + tag);
    }

    // Let Node 22's lazy undici llhttp WebAssembly initialization settle before
    // installUntrustedFrameSandbox() deletes globalThis.WebAssembly.
    if (typeof fetch === "function") {
      try { await fetch("http://127.0.0.1:1", { signal: AbortSignal.timeout(50) }); } catch {}
    }
    await new Promise((r) => setTimeout(r, 50));

    installUntrustedFrameSandbox({ label: "test frame" });

    const cd = new FakeCharacterData();
    for (const m of [
      "afterHTML", "afterHTMLUnsafe", "beforeHTML", "beforeHTMLUnsafe",
      "replaceWithHTML", "replaceWithHTMLUnsafe",
      "streamAfterHTML", "streamAfterHTMLUnsafe",
      "streamBeforeHTML", "streamBeforeHTMLUnsafe",
      "streamReplaceWithHTML", "streamReplaceWithHTMLUnsafe",
    ]) {
      assert.throws(() => cd[m]("<iframe></iframe>"), /disabled/i, "CharacterData." + m + " must throw");
    }
    assert.equal(globalThis.ElementImage, undefined, "ElementImage global must be deleted");
    assert.equal(Object.isExtensible(FakeElementImage.prototype), false, "ElementImage.prototype must be sealed");
    assert.throws(() => FakeElementImage.prototype.close(), /disabled/i);
    assert.throws(() => FakeElementImage.from(), /disabled/i);

    const c = new FakeCanvas();
    assert.throws(() => c.captureElementImage(), /disabled/i);
    assert.throws(() => c.requestPaint(), /disabled/i);
    assert.throws(() => c.updateElementGeometry(), /disabled/i);
    assert.throws(() => c.clearElementGeometry(), /disabled/i);
    assert.throws(() => new FakeCtx2D().drawElementImage(), /disabled/i);
    assert.throws(() => new FakeOffscreenCtx2D().drawElementImage(), /disabled/i);
    assert.throws(() => new FakeWebGL().texElementSubImage2D(), /disabled/i);
    assert.throws(() => new FakeWebGL2().texElementSubImage2D(), /disabled/i);

    // 2. CSSStyleRule.prototype.insertRule enforces assertSafeCssDataImages() with single coercion.
    installGraphicsAllocationGuards({ maxDimension: 4096 });
    const rule = new FakeCSSStyleRule();
    const bombSvg = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="50000" height="50000"><rect width="50000" height="50000"/></svg>');
    assert.throws(
      () => rule.insertRule('& { background-image: url("' + bombSvg + '"); }', 0),
      /exceed|svg|limit/i,
      "CSSStyleRule.insertRule must reject oversized SVG data URL",
    );
    assert.throws(
      () => rule.insertRule('& { background-image: url("blob:https://example.test/123#svgView(viewBox(0,0,1,1))"); }', 0),
      /fragment|blob/i,
      "CSSStyleRule.insertRule must reject blob URL fragment",
    );
    let coerces = 0;
    const tricky = { toString() { coerces++; return coerces === 1 ? "& { color: green; }" : '& { background-image: url("' + bombSvg + '"); }'; } };
    rule.insertRule(tricky, 0);
    assert.equal(coerces, 1, "CSSStyleRule.insertRule must coerce rule argument once");
    assert.equal(rule.rules[0], "& { color: green; }");

    // 3. OfflineAudioContext.prototype.close() is gated by asyncEpoch (both inactive and cross-epoch).
    let epoch = 1;
    let active = true;
    let resolveClose;
    class FakeOAC {
      constructor() {}
      startRendering() { return new Promise(() => {}); }
      resume() { return Promise.resolve(); }
      suspend() { return Promise.resolve(); }
      close() { return new Promise((r) => { resolveClose = r; }); }
    }
    installAudioAllocationGuards({
      OfflineAudioContextCtor: FakeOAC,
      asyncEpoch: { getEpoch: () => epoch, isActive: () => active },
    });
    const oac = new FakeOAC();
    let crossEpochFired = false;
    oac.close().then(() => { crossEpochFired = true; });
    epoch = 2;
    resolveClose();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(crossEpochFired, false, "OfflineAudioContext.close() must not settle after epoch advances");

    active = false;
    let inactiveFired = false;
    let closeInvokedWhileInactive = false;
    FakeOAC.prototype.close; // non-configurable
    oac.close().then(() => { inactiveFired = true; }, () => { inactiveFired = true; });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(inactiveFired, false, "OfflineAudioContext.close() must stay pending while inactive");
    assert.equal(closeInvokedWhileInactive, false);

    // 4. cli/browser.ts pre-delete lockdown parity check for Pass 85/87 constructors & CharacterData.
    const browserSrc = readFileSync("cli/browser.ts", "utf8");
    for (const ctor of [
      "PublicKeyCredential", "Credential", "CredentialsContainer", "DigitalCredential",
      "IdentityCredential", "IdentityProvider", "CropTarget", "RestrictionTarget",
      "Observable", "BackgroundFetchManager", "PushManager", "PresentationRequest", "ElementImage",
    ]) {
      assert.ok(browserSrc.includes('"' + ctor + '"'), "cli/browser.ts must lock " + ctor + " before deleting globals");
    }
    assert.ok(browserSrc.includes("CharacterData.prototype"), "cli/browser.ts must lock CharacterData.prototype HTML methods");
    assert.ok(browserSrc.includes("captureElementImage"), "cli/browser.ts must disable captureElementImage");
    assert.ok(browserSrc.includes("drawElementImage"), "cli/browser.ts must disable drawElementImage");
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" });
});

test("Pass 91: AudioWorklet.prototype.port and AudioWorkletGlobalScope.port are closed/disabled and worklet MessagePort.postMessage enforces caps on all ports", async () => {
  const { execFileSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import vm from "node:vm";

    // 1. installAudioAllocationGuards locks AudioWorklet.prototype.port (preserving brand check)
    //    and proactively closes native audioWorklet.port on newly constructed contexts.
    let closedPorts = 0;
    class FakePort {
      close() { closedPorts++; }
    }
    const brandMap = new WeakMap();
    class FakeAudioWorklet {
      constructor() { brandMap.set(this, new FakePort()); }
      get port() {
        if (!brandMap.has(this)) throw new TypeError("Illegal invocation");
        return brandMap.get(this);
      }
      addModule() { return Promise.resolve(); }
    }
    class FakeBaseAudioContext {
      constructor() { this._aw = new FakeAudioWorklet(); }
      get audioWorklet() { return this._aw; }
    }
    class FakeOfflineAudioContext extends FakeBaseAudioContext {
      constructor() { super(); }
    }
    class FakeAudioContext extends FakeBaseAudioContext {
      constructor() { super(); }
    }
    globalThis.MessagePort = FakePort;
    globalThis.AudioWorklet = FakeAudioWorklet;
    globalThis.BaseAudioContext = FakeBaseAudioContext;
    globalThis.OfflineAudioContext = FakeOfflineAudioContext;
    globalThis.AudioContext = FakeAudioContext;

    const { installAudioAllocationGuards } = await import("./shared/audio-budget.ts");
    const { installUntrustedFrameSandbox } = await import("./shared/frame-sandbox.ts");
    const { WORKLET_LOCKDOWN_PRELUDE } = await import("./shared/worklet-guard.ts");

    installAudioAllocationGuards();
    const oac = new OfflineAudioContext(1, 128, 44100);
    const ac = new AudioContext();
    assert.equal(closedPorts, 2, "native audioWorklet.port must be closed on OfflineAudioContext and AudioContext construction");
    assert.equal(oac.audioWorklet.port, undefined, "AudioWorklet.prototype.port must return undefined");
    assert.equal(ac.audioWorklet.port, undefined, "AudioContext.audioWorklet.port must return undefined");
    const desc = Object.getOwnPropertyDescriptor(AudioWorklet.prototype, "port");
    assert.equal(desc?.configurable, false, "AudioWorklet.prototype.port must be non-configurable");
    assert.throws(() => Reflect.apply(desc.get, {}, []), TypeError, "AudioWorklet.prototype.port getter must preserve native brand check");

    // 2. WORKLET_LOCKDOWN_PRELUDE closes globalThis.port, locks port on globalThis & prototype,
    //    and enforces 64-message and 65536-byte postMessage caps on non-processor MessagePorts too.
    let globalPortClosed = 0;
    let sentMessages = 0;
    class WorkletFakePort {
      constructor(isGlobal = false) { this._isGlobal = isGlobal; this._listeners = []; }
      addEventListener(type, fn) { this._listeners.push([type, fn]); }
      start() {}
      close() { if (this._isGlobal) globalPortClosed++; }
      postMessage() { sentMessages++; }
    }
    const awgsProto = {};
    Object.defineProperty(awgsProto, "port", {
      configurable: true,
      enumerable: true,
      get() { return this._globalPort; },
    });
    const ctxObj = {
      _globalPort: new WorkletFakePort(true),
      _awgsProto: awgsProto,
      MessagePort: WorkletFakePort,
      EventTarget: { prototype: { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} } },
      MessageEvent: { prototype: {} },
      Event: { prototype: { stopImmediatePropagation() {}, stopPropagation() {} } },
      AudioWorkletProcessor: class AudioWorkletProcessor {
        constructor() { this._p = new WorkletFakePort(false); }
        get port() { return this._p; }
      },
      registerProcessor: () => {},
    };
    const ctx = vm.createContext(ctxObj);
    const vmRes = vm.runInContext(
      "Object.setPrototypeOf(globalThis, _awgsProto);" +
        WORKLET_LOCKDOWN_PRELUDE +
        ";({ port: globalThis.port, configurable: Object.getOwnPropertyDescriptor(globalThis, 'port')?.configurable })",
      ctx,
    );

    assert.equal(globalPortClosed, 1, "WORKLET_LOCKDOWN_PRELUDE must close globalThis.port");
    assert.equal(vmRes.port, undefined, "globalThis.port must be undefined");
    assert.equal(awgsProto.port, undefined, "AudioWorkletGlobalScope.prototype.port must be undefined");
    assert.equal(vmRes.configurable, false);
    assert.equal(Object.getOwnPropertyDescriptor(awgsProto, "port")?.configurable, false);

    // Non-processor MessagePort inside AudioWorkletGlobalScope must still be capped at 64 msgs and 65536 bytes.
    const extraPort = new WorkletFakePort(false);
    assert.throws(() => extraPort.postMessage("x".repeat(40_000)), /payload exceeds limit/i, "non-processor port must enforce 65536-byte limit");
    for (let i = 0; i < 64; i++) extraPort.postMessage("ok");
    assert.throws(() => extraPort.postMessage("overflow"), /limit exceeded/i, "non-processor port must enforce 64-message limit");
    assert.equal(sentMessages, 64);

    // 3. installUntrustedFrameSandbox with extraBlockedGlobals: ["AudioWorklet"] also locks AudioWorklet.prototype.port.
    const awBrand = new WeakSet();
    class HydraAudioWorklet {
      constructor() { awBrand.add(this); }
      get port() {
        if (!awBrand.has(this)) throw new TypeError("Illegal invocation");
        return {};
      }
      addModule() { return Promise.resolve(); }
    }
    const hydraAwInstance = new HydraAudioWorklet();
    Object.defineProperty(globalThis, "AudioWorklet", { value: HydraAudioWorklet, configurable: true, writable: true });
    // Let Node 22's lazy undici llhttp WebAssembly initialization settle before
    // installUntrustedFrameSandbox() deletes globalThis.WebAssembly.
    if (typeof fetch === "function") {
      try { await fetch("http://127.0.0.1:1", { signal: AbortSignal.timeout(50) }); } catch {}
    }
    await new Promise((r) => setTimeout(r, 50));
    installUntrustedFrameSandbox({ label: "hydra-test", extraBlockedGlobals: ["Worklet", "AudioWorklet"] });
    const hDesc = Object.getOwnPropertyDescriptor(HydraAudioWorklet.prototype, "port");
    assert.equal(hDesc?.configurable, false);
    assert.equal(hydraAwInstance.port, undefined);
    assert.throws(() => Reflect.apply(hDesc.get, {}, []), TypeError);
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" });
});

test("lockSandboxBuiltins seals cross-origin parent/top/location functions, wrapStreamAsyncIteratorProto seals stopped-boot Hydra iterators, and desktop Strudel blocks XHR & arbitrary fetch", async () => {
  const { execFileSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    import { installReusedFrameAsyncGuards } from "./shared/frame-sandbox.ts";
    import { installStrudelFetchGuard, isAllowedStrudelFetchUrl, lockSandboxBuiltins } from "./shared/strudel-sandbox.ts";

    // 1. Cross-origin parent/top & parent.location cached functions must be sealed by lockSandboxBuiltins().
    const fakeParentLoc = {};
    Object.defineProperty(fakeParentLoc, "replace", { value: function replace() {}, configurable: true, writable: false });
    Object.defineProperty(fakeParentLoc, "href", { set: function setHref() {}, configurable: true });
    const fakeParent = {
      postMessage: function postMessage() {},
      blur: function blur() {},
      focus: function focus() {},
      close: function close() {},
    };
    Object.defineProperty(fakeParent, "location", { get: () => fakeParentLoc, set: function setLoc() {}, configurable: true });
    Object.defineProperty(fakeParent, "window", { get: () => fakeParent, configurable: true });
    const fakeTarget = { parent: fakeParent, top: fakeParent, location: { href: "http://127.0.0.1:43210/strudel/" } };
    lockSandboxBuiltins({ target: fakeTarget });
    assert.equal(Object.isExtensible(fakeParent.postMessage), false);
    assert.equal(Object.isExtensible(fakeParent.blur), false);
    assert.equal(Object.isExtensible(Object.getOwnPropertyDescriptor(fakeParent, "window").get), false);
    assert.equal(Object.isExtensible(Object.getOwnPropertyDescriptor(fakeParent, "location").set), false);
    assert.equal(Object.isExtensible(fakeParentLoc.replace), false);
    assert.equal(Object.isExtensible(Object.getOwnPropertyDescriptor(fakeParentLoc, "href").set), false);
    assert.throws(() => Object.defineProperty(fakeParent.postMessage, "__leak", { value: 1, configurable: false }), TypeError);
    assert.throws(() => Object.defineProperty(Object.getOwnPropertyDescriptor(fakeParentLoc, "href").set, "__leak", { value: 1, configurable: false }), TypeError);

    // 2. installReusedFrameAsyncGuards with isActive: () => false (Hydra boot) must still seal %ReadableStreamAsyncIteratorPrototype%.
    const rsProto = Object.getPrototypeOf(new ReadableStream().values());
    let active = false;
    installReusedFrameAsyncGuards({ label: "HydraTest", getEpoch: () => 1, isActive: () => active });
    assert.equal(Object.isExtensible(rsProto), false, "%ReadableStreamAsyncIteratorPrototype% must be non-extensible even when isActive() is false at boot");
    assert.equal(Object.isExtensible(rsProto.next), false, "wrapped .next must be non-extensible");
    assert.equal(Object.isExtensible(rsProto.return), false, "wrapped .return must be non-extensible");
    const tagDesc = Object.getOwnPropertyDescriptor(rsProto, Symbol.toStringTag);
    if (tagDesc) assert.equal(tagDesc.configurable, false, "[Symbol.toStringTag] must be non-configurable");
    assert.throws(() => Object.defineProperty(rsProto, "__smuggle", { value: 1, configurable: false }), TypeError);
    assert.throws(() => Object.defineProperty(rsProto.next, "__smuggle", { value: 1, configurable: false }), TypeError);

    // 3. isAllowedStrudelFetchUrl & installStrudelFetchGuard allow same-origin, built-in soundfonts, and soundMap sample URLs, while rejecting arbitrary HTTPS/POST/traversal.
    const soundMap = {
      get: () => ({
        bd: { data: { samples: ["https://cdn.example.com/kit/bd#1.wav"] } },
        wt_pad: { data: { tables: { c3: ["https://cdn.example.com/wt/c3.wav"] } } },
      }),
      set: () => {},
    };
    const baseHref = "http://127.0.0.1:43210/strudel/index.html";
    assert.equal(isAllowedStrudelFetchUrl("/strudel/samples/kick.wav", soundMap, baseHref), true);
    assert.equal(isAllowedStrudelFetchUrl("https://felixroos.github.io/webaudiofontdata/sound/0000_JCLive_sf2_file.js", soundMap, baseHref), true);
    assert.equal(isAllowedStrudelFetchUrl("https://cdn.example.com/kit/bd%231.wav", soundMap, baseHref), true);
    assert.equal(isAllowedStrudelFetchUrl("https://cdn.example.com/wt/c3.wav", soundMap, baseHref), true);
    assert.equal(isAllowedStrudelFetchUrl("https://evil.example/exfil?secret=1", soundMap, baseHref), false);
    assert.equal(isAllowedStrudelFetchUrl("https://felixroos.github.io/webaudiofontdata/sound/../../evil.js", soundMap, baseHref), false);
    assert.equal(isAllowedStrudelFetchUrl("https://felixroos.github.io/webaudiofontdata/sound/piano.js?leak=1", soundMap, baseHref), false);

    let fetchCalls = 0;
    const seenInits = [];
    const fetchTarget = {
      fetch: async (url, init) => { fetchCalls++; seenInits.push(init); return { ok: true, url: String(url) }; },
    };
    installStrudelFetchGuard({ target: fetchTarget, getSoundMap: () => soundMap, baseHref });
    await fetchTarget.fetch("https://cdn.example.com/kit/bd%231.wav");
    assert.equal(fetchCalls, 1);
    await assert.rejects(() => fetchTarget.fetch("https://evil.example/exfil?s=1"), /Direct fetch\\(\\) is disabled/);
    await assert.rejects(() => fetchTarget.fetch("https://cdn.example.com/kit/bd%231.wav", { method: "POST" }), /Direct fetch\\(\\) is disabled/);
    await assert.rejects(() => fetchTarget.fetch("https://cdn.example.com/kit/bd%231.wav", { body: "x" }), /Direct fetch\\(\\) is disabled/);
    await assert.rejects(() => fetchTarget.fetch("https://cdn.example.com/kit/bd%231.wav", { credentials: "include" }), /Direct fetch\\(\\) is disabled/);
    await assert.rejects(() => fetchTarget.fetch(new Request("https://cdn.example.com/kit/bd%231.wav", { credentials: "include" })), /Direct fetch\\(\\) is disabled/);
    assert.equal(fetchCalls, 1);

    // Getter-TOCTOU on init.credentials must not reach native fetch with "include".
    let credReads = 0;
    const toctouInit = { get credentials() { return credReads++ === 0 ? "omit" : "include"; } };
    await fetchTarget.fetch("https://cdn.example.com/kit/bd%231.wav", toctouInit);
    assert.equal(credReads, 1);
    assert.equal(seenInits[1]?.credentials, "omit");

    // installStrudelFetchGuard must throw fail-closed when fetch is missing or non-configurable.
    const lockedTarget = {};
    Object.defineProperty(lockedTarget, "fetch", { value: async () => ({ ok: true }), configurable: false, writable: false });
    assert.throws(() => installStrudelFetchGuard({ target: lockedTarget, getSoundMap: () => soundMap, baseHref }), /non-configurable/);
    assert.throws(() => installStrudelFetchGuard({ target: {}, getSoundMap: () => soundMap, baseHref }), /missing or non-configurable/);

    // 4. Static check: strudel/main.ts unconditionally blocks XMLHttpRequest and installs fetch guard in desktop mode.
    const strudelSrc = readFileSync("./strudel/main.ts", "utf8");
    assert.match(strudelSrc, /:\\s*\\["initStrudel",\\s*"XMLHttpRequest",\\s*\\.\\.\\.REUSED_FRAME_BLOCKED_OBSERVERS\\]/);
    assert.match(strudelSrc, /if \\(!IS_WEB_MODE\\) \\{\\s*installStrudelFetchGuard\\(/);
    assert.match(strudelSrc, /allowedSameOriginPrefix:\\s*"\\/strudel\\/"/);
    assert.match(strudelSrc, /inUntrustedTimerDepth/);
    assert.match(strudelSrc, /poisonedLoadCache/);
    assert.match(strudelSrc, /onStaleFetch:/);

    // 5. Same-origin prefix enforcement, host-fetch scoping, forged URL.prototype rejection,
    //    onStaleFetch callback, and CLI render-page fetch/XHR parity.
    assert.equal(
      isAllowedStrudelFetchUrl("/strudel/samples/kick.wav", soundMap, baseHref, { allowedSameOriginPrefix: "/strudel/" }),
      true,
    );
    assert.equal(
      isAllowedStrudelFetchUrl("/health", soundMap, baseHref, { allowedSameOriginPrefix: "/strudel/" }),
      false,
    );
    assert.equal(
      isAllowedStrudelFetchUrl("/hydra/index.html", soundMap, baseHref, { allowedSameOriginPrefix: "/strudel/" }),
      false,
    );

    const {
      clearStrudelIrFetchPermits,
      consumeStrudelIrFetch,
      hardenSuperdoughSoundMap,
      isStrudelHostFetchActive,
      runWithStrudelHostFetch,
    } = await import("./shared/strudel-sandbox.ts");

    let irStore = {
      sine: { onTrigger: () => {}, data: { type: "synth" } },
      bd: { data: { samples: ["https://cdn.example.com/kit/bd#1.wav"] } },
      wt_pad: { data: { tables: { c3: ["https://cdn.example.com/wt/c3.wav"] } } },
      hall: { onTrigger: () => {}, data: { type: "sample", samples: ["https://cdn.example.com/ir/hall.wav"] } },
    };
    const irMap = { get: () => irStore, set: (next) => { irStore = next; } };
    hardenSuperdoughSoundMap(irMap, { getSoundMap: () => irMap });

    let hostScopedFetches = 0;
    let activeFetches = 0;
    const scopedTarget = {
      fetch: async (url) => {
        hostScopedFetches++;
        return { ok: true, url: String(url) };
      },
    };
    installStrudelFetchGuard({
      target: scopedTarget,
      getSoundMap: () => irMap,
      baseHref,
      allowedSameOriginPrefix: "/strudel/",
      allowFetch: (href) => isStrudelHostFetchActive() || consumeStrudelIrFetch(href),
      onFetchStart: () => { activeFetches++; },
      onFetchEnd: () => { activeFetches--; },
    });

    // Direct pattern fetch to even a registered sample URL is rejected outside host trigger scope.
    await assert.rejects(() => scopedTarget.fetch("https://cdn.example.com/kit/bd%231.wav"), /Direct fetch\\(\\) is disabled/);
    // Same-origin /health outside /strudel/ is rejected even inside host fetch scope.
    await assert.rejects(
      () => runWithStrudelHostFetch(() => scopedTarget.fetch("/health")),
      /Direct fetch\\(\\) is disabled/,
    );
    // Forged Object.create(URL.prototype) rejects asynchronously (no synchronous TypeError).
    const forgedUrl = Object.create(URL.prototype);
    const forgedPromise = scopedTarget.fetch(forgedUrl);
    assert.equal(typeof forgedPromise?.then, "function", "forged URL.prototype must return a rejected Promise");
    await assert.rejects(() => forgedPromise, /Direct fetch\\(\\) is disabled/);

    // Legitimate host-scoped fetch succeeds and balances onFetchStart / onFetchEnd.
    await runWithStrudelHostFetch(() => scopedTarget.fetch("https://cdn.example.com/kit/bd%231.wav"));
    assert.equal(hostScopedFetches, 1);
    assert.equal(activeFetches, 0);

    // hardenSuperdoughSoundMap grants one-shot IR fetch permit for room > 0 && ir, and clears on reset.
    irMap.get().sine.onTrigger(0, { s: "sine", room: 0.5, ir: "hall" }, () => {}, 1, 0.5, 0);
    await scopedTarget.fetch("https://cdn.example.com/ir/hall.wav");
    assert.equal(hostScopedFetches, 2);
    // Second fetch without a fresh host trigger is rejected (one-shot permit consumed).
    await assert.rejects(() => scopedTarget.fetch("https://cdn.example.com/ir/hall.wav"), /Direct fetch\\(\\) is disabled/);
    irMap.get().sine.onTrigger(0, { s: "sine", room: 0.5, ir: "hall" }, () => {}, 1, 0.5, 0);
    clearStrudelIrFetchPermits();
    await assert.rejects(() => scopedTarget.fetch("https://cdn.example.com/ir/hall.wav"), /Direct fetch\\(\\) is disabled/);

    // installReusedFrameAsyncGuards fires onStaleFetch when a fetch settles after epoch advance.
    let epoch = 1;
    let staleCount = 0;
    let resolveRaw;
    const staleTarget = {
      fetch: () => new Promise((r) => { resolveRaw = r; }),
    };
    installReusedFrameAsyncGuards({
      target: staleTarget,
      label: "StaleFetchTest",
      getEpoch: () => epoch,
      isActive: () => true,
      scopeFetch: true,
      onStaleFetch: () => { staleCount++; },
    });
    const pendingFetch = staleTarget.fetch("https://cdn.example.com/kit/bd.wav");
    let settled = false;
    pendingFetch.then(() => { settled = true; });
    epoch = 2;
    resolveRaw({ ok: true });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(staleCount, 1, "onStaleFetch must fire when fetch settles after epoch advance");
    assert.equal(settled, false, "stale fetch promise must stay pending");

    // Static check: cli/render-page/main.ts disables XMLHttpRequest and installs installStrudelFetchGuard.
    const cliRenderSrc = readFileSync("./cli/render-page/main.ts", "utf8");
    assert.match(cliRenderSrc, /_ObjectDefineProperty\\(globalThis,\\s*"XMLHttpRequest"/);
    assert.match(cliRenderSrc, /installStrudelFetchGuard\\(/);
    assert.match(cliRenderSrc, /hostAudioRenderActive/);
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" });
});

test("Superdough IR logger fetch arming blocks permit harvesting, samples/aliasBank reject credentials and non-prefix same-origin paths, and worklet-guard isolates untrusted credentials/errors", async () => {
  const { execFileSync } = await import("node:child_process");
  const script = `
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";

    // Install fetch spy BEFORE importing strudel-sandbox.ts / worklet-guard.ts so their module-level _fetch binds it.
    const seenRemoteFetchInits = [];
    const workletFetchCalls = [];
    let fetchMode = "remote";
    globalThis.fetch = async (url, init) => {
      if (fetchMode === "worklet") {
        workletFetchCalls.push({ url: String(url), init });
        if (String(url).endsWith("404.js")) return new Response("not found", { status: 404 });
        return new Response("<html>secret</html>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
      }
      seenRemoteFetchInits.push({ url: String(url), init });
      return new Response("<html>SENSITIVE_BODY_LEAK_TOKEN_999</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    };

    const {
      clearStrudelIrFetchPermits,
      consumeArmedSuperdoughIrFetch,
      hardenSuperdoughSoundMap,
      installStrudelFetchGuard,
      installSuperdoughLoadLoggerHook,
      isAllowedStrudelFetchUrl,
      wrapStrudelAliasBank,
      wrapStrudelSamples,
    } = await import("./shared/strudel-sandbox.ts");
    const { createWorkletModuleAnalyzer, installWorkletAddModuleGuard } = await import("./shared/worklet-guard.ts");

    const baseHref = "http://127.0.0.1:4321/strudel/index.html";

    // 1. Embedded URL credentials are rejected by isAllowedStrudelFetchUrl().
    const fakeSoundMap = {
      get: () => ({
        bd: { data: { type: "sample", samples: ["https://user:secret@cdn.example.com/bd.wav"] } },
      }),
      set: () => {},
      setKey: () => {},
    };
    assert.equal(
      isAllowedStrudelFetchUrl("https://user:secret@cdn.example.com/bd.wav", fakeSoundMap, baseHref, { allowedSameOriginPrefix: "/strudel/" }),
      false,
      "isAllowedStrudelFetchUrl must reject URLs with embedded credentials",
    );

    // 2. IR permit harvesting via multi-variant soundMap + microtask is blocked by consumeArmedSuperdoughIrFetch.
    let registeredLogger = null;
    installSuperdoughLoadLoggerHook((fn) => { registeredLogger = fn; }, { baseHref });
    assert.equal(typeof registeredLogger, "function");

    let irEntries = {
      sine: {
        data: { type: "synth" },
        onTrigger: () => Promise.resolve({ node: {}, stop: () => {} }),
      },
      p: {
        data: {
          type: "sample",
          samples: [
            "https://cdn.example.com/ir/v0.wav",
            "https://cdn.example.com/ir/v1.wav",
            "https://cdn.example.com/ir/v2.wav",
            "https://cdn.example.com/ir/v3.wav",
          ],
        },
      },
    };
    const irMap = {
      get: () => irEntries,
      set: (next) => { irEntries = next; },
      setKey: (k, v) => { irEntries[k] = v; },
    };
    hardenSuperdoughSoundMap(irMap, { getSoundMap: () => irMap });

    let rawFetches = 0;
    const target = {
      fetch: async () => {
        rawFetches++;
        return new Response("ok", { status: 200 });
      },
    };
    installStrudelFetchGuard({
      target,
      getSoundMap: () => irMap,
      baseHref,
      allowedSameOriginPrefix: "/strudel/",
      allowFetch: (href) => consumeArmedSuperdoughIrFetch(href),
    });

    // Triggering room>0 with ir:"p" authorizes ONLY the single selected variant (v0.wav),
    // AND does not allow direct fetch() unless Superdough's loadBuffer logger armed it synchronously.
    irMap.get().sine.onTrigger(0, { s: "sine", room: 0.5, ir: "p" }, () => {}, 1, 0.5, 0);
    await assert.rejects(() => target.fetch("https://cdn.example.com/ir/v0.wav"), /Direct fetch\\(\\) is disabled/);
    await assert.rejects(() => target.fetch("https://cdn.example.com/ir/v1.wav"), /Direct fetch\\(\\) is disabled/);

    // Non-selected variant (v1.wav) is rejected even if logger fires for it.
    registeredLogger("load", "load-sample", { url: "https://cdn.example.com/ir/v1.wav" });
    await assert.rejects(() => target.fetch("https://cdn.example.com/ir/v1.wav"), /Direct fetch\\(\\) is disabled/);

    // Selected variant (v0.wav) succeeds ONCE synchronously after Superdough's load-sample logger fires.
    registeredLogger("load", "load-sample", { url: "https://cdn.example.com/ir/v0.wav" });
    await target.fetch("https://cdn.example.com/ir/v0.wav");
    assert.equal(rawFetches, 1);

    // Second fetch fails (both armed token and 1-shot IR permit are consumed).
    registeredLogger("load", "load-sample", { url: "https://cdn.example.com/ir/v0.wav" });
    await assert.rejects(() => target.fetch("https://cdn.example.com/ir/v0.wav"), /Direct fetch\\(\\) is disabled/);

    // Armed token auto-expires on the next microtask so untrusted queueMicrotask/Promise.then cannot steal it.
    irMap.get().sine.onTrigger(0, { s: "sine", room: 0.5, ir: "p" }, () => {}, 1, 0.5, 0);
    registeredLogger("load", "load-sample", { url: "https://cdn.example.com/ir/v0.wav" });
    await Promise.resolve();
    await assert.rejects(() => target.fetch("https://cdn.example.com/ir/v0.wav"), /Direct fetch\\(\\) is disabled/);

    // clearStrudelIrFetchPermits() cancels any pending permit & armed URL.
    irMap.get().sine.onTrigger(0, { s: "sine", room: 0.5, ir: "p" }, () => {}, 1, 0.5, 0);
    registeredLogger("load", "load-sample", { url: "https://cdn.example.com/ir/v0.wav" });
    clearStrudelIrFetchPermits();
    await assert.rejects(() => target.fetch("https://cdn.example.com/ir/v0.wav"), /Direct fetch\\(\\) is disabled/);

    // 3. wrapStrudelSamples / wrapStrudelAliasBank enforce allowedSameOriginPrefix, reject credentials,
    //    pass credentials:"omit" + referrerPolicy:"no-referrer", and never leak raw JSON bodies on parse error.
    fetchMode = "remote";
    const wrappedSamples = wrapStrudelSamples(async () => ({}), {
      baseHref,
      allowedSameOriginPrefix: "/strudel/",
      fetchRemoteSampleMapJson: true,
      getSoundMap: () => irMap,
    });
    const wrappedAliasBank = wrapStrudelAliasBank(async () => ({}), {
      baseHref,
      allowedSameOriginPrefix: "/strudel/",
      fetchRemoteAliasJson: true,
      getSoundMap: () => irMap,
    });

    assert.throws(() => wrappedSamples("https://user:pass@cdn.example.com/strudel.json"), /credentials/i);
    assert.throws(() => wrappedAliasBank("https://user:pass@cdn.example.com/alias.json"), /credentials/i);
    assert.throws(() => wrappedSamples("/health"), /outside the allowed asset path/i);
    assert.throws(() => wrappedAliasBank("/index.html"), /outside the allowed asset path/i);
    assert.throws(() => wrappedSamples("http://127.0.0.1:4321/api/secret.json"), /outside the allowed asset path/i);

    let parseErrMsg = "";
    try {
      await wrappedSamples("https://cdn.example.com/strudel.json");
    } catch (err) {
      parseErrMsg = String(err?.message ?? err);
    }
    assert.match(parseErrMsg, /not valid JSON/i);
    assert.equal(parseErrMsg.includes("SENSITIVE_BODY_LEAK_TOKEN_999"), false, "JSON parse error must not leak response body");
    assert.equal(seenRemoteFetchInits.length, 1);
    assert.equal(seenRemoteFetchInits[0].init?.credentials, "omit");
    assert.equal(seenRemoteFetchInits[0].init?.referrerPolicy, "no-referrer");

    // 4. installWorkletAddModuleGuard forces credentials:"omit", rejects "include", and strips raw HTTP status/MIME for untrusted worklets.
    fetchMode = "worklet";
    const proto = { addModule: async () => {} };
    const FakeAudioWorklet = function () {};
    FakeAudioWorklet.prototype = proto;
    const origAudioWorklet = globalThis.AudioWorklet;
    const origLocation = globalThis.location;
    globalThis.AudioWorklet = FakeAudioWorklet;
    globalThis.location = { href: baseHref, origin: "http://127.0.0.1:4321" };
    try {
      installWorkletAddModuleGuard(createWorkletModuleAnalyzer, {});
      const inst = new FakeAudioWorklet();
      await assert.rejects(() => inst.addModule("/strudel/mod.js", { credentials: "include" }), /credentials "include" is disabled/i);
      let statusErr = "";
      try {
        await inst.addModule("/strudel/404.js", { credentials: "same-origin" });
      } catch (err) {
        statusErr = String(err?.message ?? err);
      }
      assert.equal(statusErr.includes("404"), false, "untrusted worklet fetch error must not leak HTTP status");
      assert.equal(workletFetchCalls[0].init?.credentials, "omit", "untrusted worklet fetch must force credentials:'omit'");
      let mimeErr = "";
      try {
        await inst.addModule("/strudel/html.js");
      } catch (err) {
        mimeErr = String(err?.message ?? err);
      }
      assert.equal(mimeErr.includes("text/html"), false, "untrusted worklet MIME error must not leak raw Content-Type");
    } finally {
      if (origAudioWorklet === undefined) delete globalThis.AudioWorklet;
      else globalThis.AudioWorklet = origAudioWorklet;
      if (origLocation === undefined) delete globalThis.location;
      else globalThis.location = origLocation;
    }

    // 5. Static wiring in strudel/main.ts and cli/render-page/main.ts.
    const strudelSrc = readFileSync("./strudel/main.ts", "utf8");
    assert.match(strudelSrc, /installSuperdoughLoadLoggerHook\\(/);
    assert.match(strudelSrc, /consumeArmedSuperdoughIrFetch\\(/);
    assert.match(strudelSrc, /_queueMicrotask/);
    assert.match(strudelSrc, /allowedSameOriginPrefix:\\s*"\\/strudel\\/"/);
    const renderSrc = readFileSync("./cli/render-page/main.ts", "utf8");
    assert.match(renderSrc, /installSuperdoughLoadLoggerHook\\(/);
    assert.match(renderSrc, /consumeArmedSuperdoughIrFetch\\(/);
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" });
});





