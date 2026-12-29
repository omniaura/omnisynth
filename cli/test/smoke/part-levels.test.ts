// Part levels come from the render itself, so no hit may fall between two looks at it.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { openRenderHost, type RenderHost } from "../../browser.ts";
import { loadInput, renderInput } from "../../render.ts";

const dir = mkdtempSync(join(tmpdir(), "omnisynth-parts-"));
let host: RenderHost;
before(async () => { host = await openRenderHost({ seed: 1, offline: true }); });
after(async () => { await host?.close(); rmSync(dir, { recursive: true, force: true }); });

/** One short hit on the third beat, one second in. */
async function peak(name: string, seconds: number, sampleRate: number): Promise<number | null> {
  const file = join(dir, `${name}.omnisynth.json`), rest = { rest: true };
  writeFileSync(file, JSON.stringify({
    version: 3, timestamp: 0, bpm: 120, timeSignature: [4, 4], key: "C", scale: "minor", sections: [], arrangement: [], customPatches: [],
    tracks: [{ id: "early", name: "Early", instrument: "kick", volume: 0, pattern: { subdivision: "4n", notes: [{ hit: true }, rest, rest, rest] } },
      { id: "hit", name: "Hit", instrument: "hihat", volume: 0, pattern: { subdivision: "4n", notes: [rest, rest, { hit: true }, rest] } }],
  }));
  const report = await renderInput(loadInput(file), { out: join(dir, `${name}.wav`), seconds, sampleRate, host, mixNotes: true });
  assert.ok(report.ok, String(report.error));
  const part = report.mixNotes!.parts!.find((item) => item.id === "hit")!;
  return part.peakDb;
}

test("a part that only plays at the very end is measured", { timeout: 120_000 }, async () => {
  assert.ok((await peak("late", 1.09, 48_000) ?? -120) > -20);
});

test("a short hit is measured the same at every sample rate", { timeout: 120_000 }, async () => {
  const usual = (await peak("usual", 2, 48_000))!;
  for (const rate of [96_000, 192_000]) assert.ok(Math.abs((await peak(`at-${rate}`, 2, rate))! - usual) < 3);
});
