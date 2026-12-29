// `omnisynth master song.omnisynth` from file to file, with a recording and feedback. Needs Chromium, no network.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import { loudnessStats } from "../../spectrum.ts";
import { decodeWav, encodeWav } from "../../wav.ts";

const dir = mkdtempSync(join(tmpdir(), "omnisynth-song-master-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const at = (name: string) => join(dir, name);
const run = async (...args: string[]) => JSON.parse((await promisify(execFile)("node", ["cli/omnisynth.mjs", "master", at("song.omnisynth"), "--offline", "--json", "--quiet", ...args], { encoding: "utf8" })).stdout);
const hits = (every: number) => Array.from({ length: 16 }, (_, i) => i % every ? { rest: true } : { hit: true, velocity: 1 });
const track = (id: string, name: string, instrument: string, volume: number, notes: unknown[]) => ({ id, name, instrument, volume, pan: 0, pattern: { subdivision: "16n", notes } });
writeFileSync(at("song.omnisynth"), JSON.stringify({
  version: 3, timestamp: 0, bpm: 120, timeSignature: [4, 4], key: "C", scale: "minor", sections: [], arrangement: [], customPatches: [],
  tracks: [track("kick", "Kick", "kick-909", -5, hits(4)), track("bass", "Bass", "bass-juno-house", -10, Array.from({ length: 16 }, (_, i) => i % 4 === 2 ? { note: "C2", duration: "8n" } : { rest: true }))],
}));
const sung = Float32Array.from({ length: 48000 * 8 }, (_, i) => 0.15 * Math.sin(2 * Math.PI * 620 * i / 48000) * (i % 48000 < 36000 ? 1 : 0));
writeFileSync(at("Lead vocal.wav"), encodeWav([sung, sung], 48000, 24));

/** The sung note against everything else, so that the loudness of the master does not matter. */
const voiceShare = (name: string) => {
  const { channels: [data], sampleRate } = decodeWav(readFileSync(at(name)));
  const frames = sampleRate * 0.7;
  let re = 0, im = 0, all = 0;
  for (let i = 0; i < frames; i++) { all += data[i] ** 2; re += data[i] * Math.cos(2 * Math.PI * 620 * i / sampleRate); im += data[i] * Math.sin(2 * Math.PI * 620 * i / sampleRate); }
  const voice = 2 * (re * re + im * im) / frames;
  return 10 * Math.log10(voice / (all - voice));
};

test("masters a song with its recording, and feedback moves the voice", { timeout: 180000 }, async () => {
  const voice = ["--voice", at("Lead vocal.wav"), "--seconds", "8"];
  const [up, down] = await Promise.all([
    run("--out", at("up.wav"), "--before", at("before.wav"), "--prompt", "I want the vocals to dominate", ...voice),
    run("--out", at("down.wav"), "--prompt", "quiet the vocals and the drums need to snap really bright", ...voice),
  ]);
  for (const name of ["up.wav", "down.wav"]) {
    const { channels, sampleRate } = decodeWav(readFileSync(at(name)));
    assert.equal(channels[0].length, 8 * 48000);
    const { truePeakDb, integratedLufs } = loudnessStats(channels, sampleRate);
    assert.ok(truePeakDb <= -0.95 && integratedLufs > -20, `${name}: ${integratedLufs} LUFS, ${truePeakDb} dBTP`);
  }
  assert.equal(decodeWav(readFileSync(at("before.wav"))).channels[0].length, 8 * 48000);
  assert.ok(voiceShare("up.wav") > voiceShare("down.wav") + 4, `${voiceShare("up.wav")} vs ${voiceShare("down.wav")}`);
  assert.match(up.report.changes.join("\n"), /Vocals/);
  assert.match(down.report.changes.join("\n"), /Drums/);
});
