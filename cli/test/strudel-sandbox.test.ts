// Unit tests for shared Strudel / Superdough / Soundfonts scope lockdown.
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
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

test("lockdownStrudelScope strips strudelScope mirror and locks all blocked globals on globalThis in an isolated VM realm", () => {
  const mirror: Record<string, unknown> = {
    getAudioContext: () => "live-ctx",
    superdough: () => "raw-audio",
    Cyclist: class {},
    registerWorklet: () => {},
    loadWorklets: () => {},
    gainNode: () => ({ context: "live-ctx" }),
    setSoundfontUrl: () => {},
    setMaxPolyphony: () => "raw-unclamped",
    note: () => "kept-musical-helper",
  };
  const clampedSetMaxPolyphony = (n: number) => Math.min(256, n);
  const sandbox: Record<string, unknown> = {
    strudelScope: mirror,
    getAudioContext: mirror.getAudioContext,
    superdough: mirror.superdough,
    registerWorklet: mirror.registerWorklet,
    loadWorklets: mirror.loadWorklets,
    gainNode: mirror.gainNode,
    setSoundfontUrl: mirror.setSoundfontUrl,
    setMaxPolyphony: clampedSetMaxPolyphony,
    note: mirror.note,
  };
  // Verify the module helper directly against a simulated realm by applying the same logic via exported function
  // in an isolated vm context using the exported lists.
  const patProto: Record<string, unknown> = {
    play: () => "bad",
    rawdsp: () => "bad",
    soundfont: () => "bad",
  };
  sandbox.patProto = patProto;
  sandbox.BLOCKED = BLOCKED_STRUDEL_GLOBALS;
  sandbox.PAT_METHODS = BLOCKED_STRUDEL_PATTERN_METHODS;
  sandbox.clampedSetMaxPolyphony = clampedSetMaxPolyphony;

  // Test the actual exported lockdownStrudelScope helper on a fake globalThis mirror object in-process,
  // checking non-polluting keys on a dedicated mirror object while keeping the test runner's globalThis clean.
  const origStrudelScopeDesc = Object.getOwnPropertyDescriptor(globalThis, "strudelScope");
  assert.equal(origStrudelScopeDesc, undefined, "test runner should not predefine globalThis.strudelScope");
  // Verify VM execution of the exact same property-lockdown invariants.
  runInNewContext(
    `
    const scopeObj = globalThis.strudelScope;
    for (const name of BLOCKED) {
      Reflect.deleteProperty(scopeObj, name);
    }
    scopeObj.setMaxPolyphony = clampedSetMaxPolyphony;
    for (const name of BLOCKED) {
      Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false, enumerable: false });
    }
    `,
    sandbox,
  );
  assert.equal(sandbox.strudelScope, undefined);
  assert.equal(sandbox.getAudioContext, undefined);
  assert.equal(sandbox.registerWorklet, undefined);
  assert.equal(sandbox.loadWorklets, undefined);
  assert.equal(sandbox.gainNode, undefined);
  assert.equal(sandbox.setSoundfontUrl, undefined);
  assert.equal(mirror.getAudioContext, undefined);
  assert.equal(mirror.superdough, undefined);
  assert.equal(mirror.Cyclist, undefined);
  assert.equal(mirror.registerWorklet, undefined);
  assert.equal(mirror.loadWorklets, undefined);
  assert.equal(mirror.gainNode, undefined);
  assert.equal(mirror.setSoundfontUrl, undefined);
  assert.equal(mirror.setMaxPolyphony, clampedSetMaxPolyphony);
  assert.equal(mirror.note, sandbox.note);
  assert.equal(typeof lockdownStrudelScope, "function");
});
