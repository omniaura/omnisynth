import assert from "node:assert/strict";
import { test } from "node:test";
import { instrumentEnum } from "../agent/tools";
import { INSTRUMENT_PRESETS } from "../engine/presets";
import { listLibrary, usePatch } from "./index";
import { KNOWLEDGE } from "./knowledge";
import { instrumentGroups, isRetired, PALETTE, RETIRED } from "./palette";
import { registerLibraryPatches } from "./register";

registerLibraryPatches();
const offered = new Set(PALETTE.map((patch) => patch.id));

test("every built-in sound is offered or has a better one to use instead", () => {
  for (const [id, preset] of Object.entries(INSTRUMENT_PRESETS)) if (!preset.custom) assert.notEqual(offered.has(id), isRetired(id), id);
  for (const [old, better] of Object.entries(RETIRED)) {
    assert.ok(Object.hasOwn(INSTRUMENT_PRESETS, old), `${old} must keep playing in saved songs`);
    assert.ok(offered.has(better), `${old} → ${better}`);
  }
});

test("Producer picks from the good sounds and this song's own", () => {
  INSTRUMENT_PRESETS["my-sound"] = { type: "Synth", options: {}, custom: true };
  try {
    const list = instrumentEnum();
    assert.ok(list.includes("studio-kick-punch") && list.includes("real-grand") && list.includes("my-sound"));
    assert.deepEqual(list.filter(isRetired), []);
  } finally {
    delete INSTRUMENT_PRESETS["my-sound"];
  }
});

test("the library and the producer's notes suggest only good sounds", () => {
  const listed = [...listLibrary("patch").matchAll(/^ {2}(\S+) \[/gm)].map((match) => match[1]);
  assert.deepEqual(listed, PALETTE.map((patch) => patch.id));
  assert.match(listLibrary("patch", "kick-909"), /studio-kick-punch/);
  const notes = KNOWLEDGE.slice(KNOWLEDGE.indexOf("## Sound design shortcuts"));
  for (const id of offered) assert.ok(notes.includes(id), `${id} is not in the notes`);
});

test("the menu has every instrument once, with the older ones last", () => {
  const groups = instrumentGroups();
  assert.deepEqual(groups.flatMap((group) => group.ids).sort(), Object.keys(INSTRUMENT_PRESETS).sort());
  assert.equal(groups.at(-1)!.label, "Older sounds");
  assert.ok(groups.at(-1)!.ids.every(isRetired));
});

test("a finished sound is used by its own name", () => {
  assert.equal(usePatch("studio-supersaw").instrument, "studio-supersaw");
  assert.throws(() => usePatch("studio-supersaw", "mine"), /by its own id/);
});
