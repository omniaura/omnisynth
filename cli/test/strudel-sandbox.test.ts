// Unit tests for shared Strudel / Superdough / Soundfonts scope lockdown.
import assert from "node:assert/strict";
import test from "node:test";
import {
  BLOCKED_STRUDEL_GLOBALS,
  BLOCKED_STRUDEL_HAP_KEYS,
  BLOCKED_STRUDEL_PATTERN_METHODS,
  MAX_STRUDEL_SYNTH_PARTIALS,
  MAX_STRUDEL_ZZFX_SECONDS,
  hardenSuperdoughSoundMap,
  lockdownStrudelPatternPrototype,
  lockdownStrudelScope,
  sanitizeStrudelHapValue,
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
    "addVoicings",
    "registerVoicings",
  ]) {
    assert.equal(blocked.has(name), true, `BLOCKED_STRUDEL_GLOBALS must include ${name}`);
  }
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
