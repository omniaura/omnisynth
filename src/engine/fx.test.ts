import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AudioEngine } from "./engine";
import { FX_ACTIONS, FX_TYPES, MAX_FX_PER_CHAIN, movedFxPath, planFxEdit, readEffect, type FxEdit } from "./fx";
import { ModMatrix, type ParamHandle } from "./modulation";
import type { EffectConfig } from "./presets";

const chain: EffectConfig[] = [{ type: "filter", frequency: 800 }, { type: "delay", wet: 0.3 }, { type: "eq", low: 2 }];
const types = (edit: FxEdit, own = 1) => {
  const { slots, own: after } = planFxEdit(chain, own, edit, [{ type: "chorus" }]);
  return [slots.map((slot) => slot.config.type).join(" "), after];
};

describe("effects catalog", () => {
  test("offers exactly the effects the engine can build", () => {
    assert.deepEqual(Object.keys(FX_TYPES).sort(), [...AudioEngine.EFFECT_TYPES].sort());
  });
  test("every starting value is one it accepts", () => {
    for (const [type, { settings }] of Object.entries(FX_TYPES)) {
      const values = Object.fromEntries(Object.entries(settings).map(([name, s]) => [name, s.value]));
      assert.deepEqual(readEffect({ type, ...values }), { type, ...values });
    }
  });
  test("clamps numbers, takes note lengths and refuses the rest", () => {
    assert.deepEqual(readEffect({ type: "delay", delayTime: "8n.", feedback: 9 }), { type: "delay", delayTime: "8n.", feedback: 0.95 });
    assert.deepEqual(readEffect({ type: "bitcrusher", bits: 5.4 }), { type: "bitcrusher", bits: 5 });
    assert.throws(() => readEffect({ type: "nope" }), /unknown effect "nope"/);
    assert.throws(() => readEffect({ type: "constructor" }), /unknown effect/);
    assert.throws(() => readEffect({ type: "eq", wet: 1 }), /no setting "wet"/);
    assert.throws(() => readEffect({ type: "delay", wet: "8n" }), /must be a number/);
    assert.throws(() => readEffect({ type: "delay", delayTime: "x".repeat(40) }), /must be a number/);
    assert.throws(() => readEffect({ type: "filter", filterType: "wobbly" }), /must be one of/);
  });
});

describe("chain edits", () => {
  test("add, remove, move, replace, clear and reset", () => {
    assert.deepEqual(types({ action: "add", effect: { type: "gain" } }), ["filter delay eq gain", 1]);
    assert.deepEqual(types({ action: "add", effect: { type: "gain" }, index: 0 }), ["gain filter delay eq", 2]);
    assert.deepEqual(types({ action: "remove", index: 0 }), ["delay eq", 0]);
    assert.deepEqual(types({ action: "move", index: 0, to: 2 }), ["delay eq filter", 0]);
    assert.deepEqual(types({ action: "move", index: 2, to: 0 }), ["eq filter delay", 2]);
    assert.deepEqual(types({ action: "replace", index: 1, effect: { type: "reverb" } }), ["filter reverb eq", 1]);
    assert.deepEqual(types({ action: "clear" }), ["", 0]);
    assert.deepEqual(types({ action: "reset" }), ["chorus", 1]);
  });
  test("bypass switches, and set keeps the other settings", () => {
    const off = planFxEdit(chain, 0, { action: "bypass", index: 1 }).slots[1];
    assert.deepEqual(off, { config: { type: "delay", wet: 0.3, bypass: true }, from: 1 });
    assert.deepEqual(planFxEdit([off.config], 0, { action: "bypass", index: 0 }).slots[0].config, { type: "delay", wet: 0.3 });
    assert.deepEqual(planFxEdit(chain, 0, { action: "set", index: 2, settings: { high: -3 } }).slots[2].config, { type: "eq", low: 2, high: -3 });
  });
  test("refuses bad edits and leaves the chain alone", () => {
    const before = structuredClone(chain);
    assert.throws(() => types({ action: "remove", index: 3 }), /from 0 to 2/);
    assert.throws(() => types({ action: "move", index: 0, to: -1 }), /to must be/);
    assert.throws(() => types({ action: "wiggle" } as unknown as FxEdit), /action must be one of/);
    assert.throws(() => planFxEdit([], 0, { action: "remove", index: 0 }), /no effects/);
    const full = Array.from({ length: MAX_FX_PER_CHAIN }, () => ({ type: "gain" }));
    assert.throws(() => planFxEdit(full, 0, { action: "add", effect: { type: "gain" } }), /exceeds maximum/);
    assert.deepEqual(chain, before);
    assert.equal(FX_ACTIONS.length, 8);
  });
  test("paths follow their effect", () => {
    const moved = new Map([[0, 2], [1, 0]]);
    assert.equal(movedFxPath("bass.fx.0.frequency", "bass", moved), "bass.fx.2.frequency");
    assert.equal(movedFxPath("bass.fx.2.low", "bass", moved), null);
    assert.equal(movedFxPath("bass2.fx.2.low", "bass", moved), "bass2.fx.2.low");
    assert.equal(movedFxPath("bass.volume", "bass", moved), "bass.volume");
  });
});

test("modulations and automations move or go with their effect", () => {
  const handle: ParamHandle = { path: "", min: 0, max: 1, get: () => 0, set: () => {} };
  const mods = new ModMatrix((path) => ({ ...handle, path }), () => null);
  for (const [id, target] of [["a", "bass.fx.0.wet"], ["b", "bass.fx.1.wet"]]) mods.add({ id, target, source: { type: "macro", name: "m" }, depth: 1, offset: 0 });
  assert.deepEqual(mods.retarget((path) => movedFxPath(path, "bass", new Map([[1, 0]]))), ["a"]);
  assert.deepEqual(mods.list().map((m) => [m.id, m.target]), [["b", "bass.fx.0.wet"]]);
});
