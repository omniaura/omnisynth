// Grade generated files independently of model choice or inference billing.
// Run with a packaged CLI on PATH. Never override a candidate's tempo.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const files = process.argv.slice(2);
if (!files.length) throw Error("Usage: node scripts/studio-eval.mjs take1.strudel [take2.strudel ...]");
const dir = mkdtempSync(resolve("studio-eval-"));
console.log("Listening files and results", dir);
const run = (...args) => JSON.parse(execFileSync("omnisynth", [...args, "--json", "--quiet"],
  { encoding: "utf8", timeout: 300000, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }));
const results = [];
for (const [index, file] of files.entries()) {
  const take = String(index + 1);
  const output = join(dir, take + ".wav");
  try {
    const source = resolve(file);
    const options = ["--cycles", "32", "--seed", "0", "--offline"];
    const check = run("check", source, ...options);
    if (!check.ok) throw Error(check.error || "Check failed");
    run("render", source, ...options, "--out", output);
    const audio = run("analyze", output);
    const mix = run("mixcheck", output, "--cps", String(check.cps));
    const gates = {
      tempo: Math.abs(check.cps - 148 / 210) < 0.0001,
      duration: Math.abs(audio.durationSec - 32 * 210 / 148) < .01,
      sixOrbits: check.orbits.length === 6,
      audible: !audio.silent && audio.lufs != null,
      clean: audio.clippedFraction === 0 && mix.loudness.truePeakDb <= -1,
    };
    results.push({ take, file, gates, cps: check.cps, onsets: check.eventsPerCycle, orbits: check.orbits,
      lufs: audio.lufs, peak: mix.loudness.truePeakDb, translation: mix.scores });
    if (!Object.values(gates).every(Boolean)) process.exitCode = 1;
  } catch (error) {
    results.push({ take, file, error: error.code || error.status || "evaluation failed" });
    process.exitCode = 1;
  }
  console.log(take, results.at(-1).gates ?? "failed");
  writeFileSync(join(dir, "results.json"), JSON.stringify(results, null, 2));
}
