// Unit tests for shared Strudel / Superdough / Soundfonts scope lockdown.
import assert from "node:assert/strict";
import test from "node:test";
import {
  BLOCKED_STRUDEL_GLOBALS,
  BLOCKED_STRUDEL_HAP_KEYS,
  BLOCKED_STRUDEL_PATTERN_METHODS,
  BLOCKED_STRUDEL_WORKLET_PROCESSORS,
  MAX_STRUDEL_ALIASES_PER_BANK,
  MAX_STRUDEL_BUS,
  MAX_STRUDEL_CHANNELS,
  MAX_STRUDEL_DUCK_TARGETS,
  MAX_STRUDEL_FFT,
  MAX_STRUDEL_FX_CHAIN,
  MAX_STRUDEL_MODULATORS_PER_FX,
  MAX_STRUDEL_ORBIT,
  MAX_STRUDEL_SAMPLE_KEYS,
  MAX_STRUDEL_SAMPLE_VARIANTS,
  MAX_STRUDEL_SOUNDMAP_ENTRIES,
  MAX_STRUDEL_SYNTH_PARTIALS,
  MAX_STRUDEL_UNISON,
  MAX_STRUDEL_ZZFX_SECONDS,
  hardenSuperdoughSoundMap,
  lockdownStrudelPatternPrototype,
  lockdownStrudelScope,
  sanitizeStrudelHapValue,
  wrapStrudelAliasBank,
  wrapStrudelSamples,
} from "../../shared/strudel-sandbox.ts";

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
    if (name === "compileKabel") {
      assert.equal(typeof desc.get, "function", `${name} must use silent getter`);
      assert.equal(typeof desc.set, "function", `${name} must use silent no-op setter`);
      target.compileKabel = () => "evil";
      assert.equal(target.compileKabel, undefined, `${name} must remain undefined after assignment`);
      mirror.compileKabel = () => "evil";
      assert.equal(mirror.compileKabel, undefined, `${name} must remain undefined on strudelScope mirror`);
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
  assert.equal(fxList[0].roomsize, 20);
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
