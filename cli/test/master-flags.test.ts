import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

    if (process.platform !== "win32") {
      const tone = Float32Array.from({ length: 24000 }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.25);
      const toneWav = join(dir, "tone.wav");
      writeFileSync(toneWav, encodeWav([tone], 48000, 16));
      const stemsIn = join(dir, "stems-in");
      const victimDir = join(dir, "victim");
      const symlinkOut = join(dir, "stems-out-link");
      mkdirSync(stemsIn);
      mkdirSync(victimDir);
      writeFileSync(join(stemsIn, "drums.wav"), encodeWav([tone], 48000, 16));
      symlinkSync(victimDir, symlinkOut);
      const run = spawnSync(
        "node",
        ["cli/omnisynth.mjs", "master", toneWav, "--out", join(dir, "m-sym.wav"), "--stems-in", stemsIn, "--stems-out", symlinkOut],
        { encoding: "utf8" },
      );
      assert.notEqual(run.status, 0);
      assert.match(run.stderr, /--stems-out must be a real directory/);
      assert.deepEqual(readdirSync(victimDir), [], "symlinked --stems-out must not write into the symlink target");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
