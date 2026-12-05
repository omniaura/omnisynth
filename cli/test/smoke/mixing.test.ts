// Agentic-mixing loop on the shipped example, end to end through the CLI:
// render --stems → mixcheck --target both --png → phone → master (with stems) → describe.
// Needs Chromium and the example's sample banks (downloaded once, then cached).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { truePeakDb } from "../../spectrum.ts";
import { decodeWav } from "../../wav.ts";

const dir = mkdtempSync(join(tmpdir(), "omnisynth-mixing-smoke-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const bin = resolve(import.meta.dirname, "../../omnisynth.mjs");
const example = resolve(import.meta.dirname, "../../examples/dusty-86.strudel");
const cli = (args: string[]) => JSON.parse(execFileSync(process.execPath, [bin, ...args, "--json", "--quiet"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 900_000 }));

test("render → mixcheck → phone → master → describe on cli/examples/dusty-86", { timeout: 1_200_000 }, () => {
  const mix = join(dir, "dusty.wav");
  // A look-alike file render never wrote must survive stem cleanup.
  const lookalike = join(dir, "dusty.orbit9.wav");
  writeFileSync(lookalike, "not a stem");
  const render = cli(["render", example, "--out", mix, "--cycles", "8", "--stems", "--seed", "1"]);
  assert.ok(existsSync(lookalike));
  assert.equal(render.ok, true);
  assert.ok(render.stems.length >= 1);
  const manifest = JSON.parse(readFileSync(join(dir, "dusty.stems.json"), "utf8"));
  assert.equal(manifest.stems.length, render.stems.length);

  const png = join(dir, "spec.png");
  const mc = cli(["mixcheck", mix, "--stems", dir, "--bpm", "86", "--target", "both", "--png", png]);
  assert.equal(mc.ok, true);
  assert.equal(mc.grid.kind, "bars");
  assert.equal(mc.grid.count, 8);
  assert.ok(mc.stems.length === render.stems.length, "stems come from the manifest");
  assert.ok(mc.stemsMatch.correlation > 0.95);
  assert.equal(typeof mc.scores.phone, "number");
  assert.equal(typeof mc.scores.headphones, "number");
  assert.ok(mc.phone.bands.length === 6);
  assert.deepEqual(readFileSync(png).subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  // Scores do not depend on --stems.
  const bare = cli(["mixcheck", mix, "--bpm", "86"]);
  assert.deepEqual(bare.scores, mc.scores);

  const phone = cli(["phone", mix, "--out", join(dir, "phone.wav")]);
  assert.equal(phone.ok, true);
  assert.ok(phone.bands.find((b: { band: string; kept: number }) => b.band === "low").kept < 0.05);

  const mastered = join(dir, "master.wav");
  const m = cli(["master", mix, "--out", mastered, "--bpm", "86", "--stems-in", dir, "--stems-out", join(dir, "mastered")]);
  assert.equal(m.ok, true);
  assert.ok(m.outputTruePeakDb <= -1);
  const out = decodeWav(new Uint8Array(readFileSync(mastered)));
  assert.ok(truePeakDb(out.channels) <= -1);
  assert.ok(m.mixcheck.after.scores.headphones >= m.mixcheck.before.scores.headphones - 5, "balanced master must not make headphones much worse");
  assert.ok(existsSync(join(dir, "mastered", "dusty.orbit1.wav")));

  // Re-render without --stems: recorded stems and the manifest go, the look-alike stays.
  cli(["render", example, "--out", mix, "--cycles", "2", "--seed", "1"]);
  assert.ok(!existsSync(join(dir, "dusty.orbit1.wav")));
  assert.ok(!existsSync(join(dir, "dusty.stems.json")));
  assert.ok(existsSync(lookalike));

  const d = cli(["describe", mastered]);
  assert.ok(Math.abs(d.bpm - 86) < 3 || Math.abs(d.bpm - 172) < 5, `${d.bpm}`);
  assert.ok(d.sections.length >= 1);
});
