// Unit tests for shared Strudel / Superdough / Soundfonts scope lockdown.
import assert from "node:assert/strict";
import test from "node:test";
import {
  BLOCKED_STRUDEL_GLOBALS,
  BLOCKED_STRUDEL_PATTERN_METHODS,
  lockdownStrudelPatternPrototype,
  lockdownStrudelScope,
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
    assert.equal(desc.value, undefined, `${name} must be undefined on target`);
    assert.equal(desc.writable, false, `${name} must be non-writable on target`);
    assert.equal(desc.configurable, false, `${name} must be non-configurable on target`);
    assert.equal(Object.hasOwn(mirror, name), false, `${name} must be deleted from strudelScope mirror`);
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
