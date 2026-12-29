// A rendered song must change section where the app does: on the bar line, whatever the first track's step length.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { openRenderHost, type RenderHost } from "../../browser.ts";
import { loadInput, renderInput } from "../../render.ts";
import { decodeWav } from "../../wav.ts";

const dir = mkdtempSync(join(tmpdir(), "omnisynth-section-"));
let host: RenderHost;
before(async () => { host = await openRenderHost({ seed: 1, offline: true }); });
after(async () => { await host?.close(); rmSync(dir, { recursive: true, force: true }); });

const rests = (count: number) => Array.from({ length: count }, () => ({ rest: true }));
const hit = { note: "A3", duration: "32n" };
/** Two bars at 120 BPM. The fast part plays beat 4 of the first bar and beat 2 of the second. */
const song = {
  version: 3, timestamp: 0, bpm: 120, timeSignature: [4, 4], key: "C", scale: "minor", customPatches: [],
  tracks: [
    { id: "slow", name: "Slow", instrument: "sub-bass", volume: -14, pattern: { subdivision: "4n", notes: rests(4) } },
    { id: "fast", name: "Fast", instrument: "sub-bass", volume: -14, pattern: { subdivision: "16n", notes: rests(16) } },
  ],
  sections: [
    { id: "a", name: "A", bars: 1, trackPatterns: { slow: rests(4), fast: [...rests(12), hit, ...rests(3)] } },
    { id: "b", name: "B", bars: 1, trackPatterns: { slow: rests(4), fast: [...rests(4), hit, ...rests(11)] } },
  ],
  arrangement: ["a", "b"],
};

test("a rendered song keeps every part in its section until the bar line", { timeout: 120_000 }, async () => {
  const file = join(dir, "song.omnisynth.json"), out = join(dir, "song.wav");
  writeFileSync(file, JSON.stringify(song));
  await renderInput(loadInput(file), { out, seconds: 4, host });
  const { channels: [x], sampleRate } = decodeWav(new Uint8Array(readFileSync(out)));
  const peak = x.reduce((top, value) => Math.max(top, Math.abs(value)), 0);
  assert.ok(peak > 0.001, "the song is audible");
  const starts: number[] = [];
  let last = -Infinity;
  x.forEach((value, i) => {
    if (Math.abs(value) < peak / 5) return;
    if (i - last > sampleRate / 10) starts.push(i / sampleRate);
    last = i;
  });
  // Beat 4 of the first bar, then beat 2 of the second. The output chain adds about 0.06 seconds.
  assert.equal(starts.length, 2, `two notes, at ${starts}`);
  [1.5, 2.5].forEach((at, i) => assert.ok(Math.abs(starts[i] - at) < 0.1, `note ${i} starts at ${starts[i]}, not ${at}`));
});
