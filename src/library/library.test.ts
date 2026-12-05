// Run with `bun run test:engine` (bun test src/engine src/library).
import assert from "node:assert/strict";
import { test } from "node:test";
import { INSTRUMENT_PRESETS } from "../engine/presets";
import { engine } from "../engine/engine";
import { registerLibraryPatches, usePatch } from "./index";
import { PATCH_LIBRARY } from "./patches";

test("use_patch with the default id uses the registered library preset", () => {
  registerLibraryPatches();
  const id = PATCH_LIBRARY[0].id;
  assert.equal(INSTRUMENT_PRESETS[id]?.custom, false);
  const original = engine.createPatch.bind(engine);
  let created = 0;
  engine.createPatch = ((...args: Parameters<typeof original>) => {
    created++;
    return original(...args);
  }) as typeof engine.createPatch;
  try {
    assert.deepEqual(usePatch(id).instrument, id);
    assert.equal(created, 0, "a registered library preset is used as-is, not re-created");
  } finally {
    engine.createPatch = original;
  }
});
