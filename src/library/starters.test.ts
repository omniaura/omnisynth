import assert from "node:assert/strict";
import { test } from "node:test";
import { INSTRUMENT_PRESETS } from "../engine/presets";
import { registerLibraryPatches } from "./register";
import { chooseStarter, drumArrangement, isBeat, STARTERS, starterSteps } from "./starters";

test("everyday requests land on a fitting groove", () => {
  const expected: Record<string, string> = {
    "make me a chill beat for a rainy day": "rainy",
    "something that sounds like a video game boss fight": "boss",
    "a slow dreamy song for falling asleep": "sleep",
    "happy birthday tune for my mum": "sunny",
    "dark techno": "dark",
    "a hard trap beat": "trap",
    "something to rap over": "trap",
    "a rapid party groove": "dance",
    "sad movie ending": "movie",
    "80s night drive": "drive",
    "PARTY music": "dance",
    "asdf": "rainy",
  };
  for (const [text, id] of Object.entries(expected)) assert.equal(chooseStarter(text).starter.id, id, text);
  assert.equal(chooseStarter("house at 118 bpm").bpm, 118);
  assert.ok(chooseStarter("slow party").bpm < chooseStarter("party").bpm);
  assert.equal(chooseStarter("999 bpm party").bpm, 124);
});

test("every starter uses real sounds and loops in whole bars", () => {
  registerLibraryPatches();
  assert.equal(new Set(STARTERS.map((starter) => starter.id)).size, STARTERS.length);
  for (const starter of STARTERS) {
    assert.ok(starter.words.test(starter.label.toLowerCase()), `${starter.label} finds itself`);
    const lengths = starter.parts.map((part) => {
      assert.ok(Object.hasOwn(INSTRUMENT_PRESETS, part.instrument), `${starter.id}: ${part.instrument}`);
      const steps = starterSteps(starter, part);
      assert.ok(steps.some((step) => !step.rest), `${starter.id}/${part.id} plays something`);
      assert.equal(steps.length % 16, 0, `${starter.id}/${part.id} is ${steps.length} steps`);
      return steps.length;
    });
    const longest = Math.max(...lengths);
    for (const length of lengths) assert.equal(longest % length, 0, `${starter.id} parts line up`);
  }
});

test("the quiet section fills its four bars exactly and builds back up at the end", () => {
  for (const starter of STARTERS) for (const part of starter.parts.filter(isBeat)) {
    const { groove, quiet } = drumArrangement(starter, part);
    const where = `${starter.id}/${part.id}`;
    assert.deepEqual([groove.length, quiet.length], [128, 64], where);
    assert.ok(quiet.slice(0, 32).every((step) => step.rest), `${where} starts quiet`);
    assert.equal(quiet.slice(48).some((step) => step.hit), /snare|clap/.test(part.id), `${where} ends on a fill`);
  }
});
