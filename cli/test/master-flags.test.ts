import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { encodeWav } from "../wav.ts";

test("master refuses options it cannot follow", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-master-flags-"));
  try {
    const wav = join(dir, "mix.wav");
    writeFileSync(wav, encodeWav([new Float32Array(4800).fill(0.1)], 48000, 16));
    const fails = (...args: string[]) => { const run = spawnSync("node", ["cli/omnisynth.mjs", "master", wav, "--out", join(dir, "m.wav"), ...args], { encoding: "utf8" }); assert.notEqual(run.status, 0); return run.stderr; };
    assert.match(fails("--before", join(dir, "b.wav")), /--before needs a song file/);
    assert.match(fails("--fade-out", "1"), /--fade-out needs a song file/);
    assert.match(fails("--prompt", "warmer", "--lufs", "-70"), /--lufs must be between -24 and -8/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
