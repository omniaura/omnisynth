// Keep registration independent of the browser audio engine for Node validation.
import { INSTRUMENT_PRESETS } from "../engine/presets.ts";
import { PATCH_LIBRARY } from "./patches.ts";

export function registerLibraryPatches(): void {
  for (const p of PATCH_LIBRARY) {
    if (!Object.hasOwn(INSTRUMENT_PRESETS, p.id)) INSTRUMENT_PRESETS[p.id] = { type: p.type, options: p.options, effects: p.effects, name: p.id, custom: false };
  }
}
