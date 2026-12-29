// The master fader is saved with the song, so the CLI must render it the way the app plays it.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { SongFile } from "../../../src/engine/engine.ts";
import { openRenderHost, type RenderHost } from "../../browser.ts";
import { loadInput, renderInput } from "../../render.ts";
import { decodeWav } from "../../wav.ts";

const dir = mkdtempSync(join(tmpdir(), "omnisynth-master-"));
let host: RenderHost;
before(async () => { host = await openRenderHost({ seed: 1, offline: true }); });
after(async () => { await host?.close(); rmSync(dir, { recursive: true, force: true }); });

const song = (masterVolume?: unknown) => ({
  version: 3, timestamp: 0, bpm: 120, timeSignature: [4, 4], key: "C", scale: "minor", sections: [], arrangement: [], customPatches: [],
  ...(masterVolume === undefined ? {} : { masterVolume }),
  tracks: [{ id: "tone", name: "Tone", instrument: "sub-bass", volume: -14, pattern: { subdivision: "4n", notes: [{ note: "A3", duration: "1m" }, { rest: true }, { rest: true }, { rest: true }] } }],
}) as unknown as SongFile;

async function level(name: string, masterVolume?: unknown): Promise<number> {
  const file = join(dir, `${name}.omnisynth.json`), out = join(dir, `${name}.wav`);
  writeFileSync(file, JSON.stringify(song(masterVolume)));
  await renderInput(loadInput(file), { out, seconds: 1.5, host });
  const { channels: [x], sampleRate } = decodeWav(new Uint8Array(readFileSync(out)));
  const part = x.slice(Math.floor(0.5 * sampleRate), sampleRate);
  return 20 * Math.log10(Math.sqrt(part.reduce((total, value) => total + value * value, 0) / part.length));
}

test("a rendered song follows the master fader, and ignores a broken one", { timeout: 120_000 }, async () => {
  const normal = await level("normal");
  assert.ok(normal > -50, `the song is audible (${normal} dB)`);
  assert.ok(Math.abs((await level("quiet", -9)) - normal + 9) < 0.1);
  assert.ok(Math.abs((await level("broken", "loud")) - normal) < 0.01);
});
