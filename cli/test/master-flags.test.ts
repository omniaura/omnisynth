import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { prepareSafeOutputDir, writeOutputFileAtomic } from "../fs-safe.ts";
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

      // Swapping an already-validated output directory with a symlink or different directory
      // before writing must be detected by the directory anchor so no write escapes.
      const swapOut = join(dir, "swap-out");
      const swapBackup = join(dir, "swap-out-backup");
      const swapVictim = join(dir, "swap-victim");
      mkdirSync(swapVictim);
      const anchor = prepareSafeOutputDir(swapOut, "--stems-out");
      renameSync(swapOut, swapBackup);
      symlinkSync(swapVictim, swapOut);
      assert.throws(
        () => writeOutputFileAtomic(resolve(anchor.realDir, "drums.wav"), new Uint8Array([1, 2, 3]), { baseDir: anchor.realDir, baseAnchor: anchor }),
        /real directory|replaced after validation/,
      );
      assert.deepEqual(readdirSync(swapVictim), [], "swapped symlink must not receive any stem writes");

      // Replacing with a distinct real directory (new inode) at the same path must also fail.
      rmSync(swapOut);
      mkdirSync(swapOut);
      assert.throws(
        () => writeOutputFileAtomic(resolve(anchor.realDir, "bass.wav"), new Uint8Array([1, 2, 3]), { baseDir: anchor.realDir, baseAnchor: anchor }),
        /replaced after validation/,
      );
      assert.deepEqual(readdirSync(swapOut), [], "replaced directory must not receive any stem writes");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
