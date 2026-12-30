import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("master bounds --settings JSON/files/FIFOs and enforces --voice count, cumulative PCM budget, and inline/equals parsing", () => {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-master-sec-"));
  try {
    const wav = join(dir, "mix.wav");
    writeFileSync(wav, encodeWav([new Float32Array(4800).fill(0.1)], 48000, 16));
    const song = join(dir, "song.omnisynth");
    writeFileSync(song, JSON.stringify({ version: 3, bpm: 120, tracks: [] }));
    const run = (args: string[], extraEnv?: Record<string, string>) =>
      spawnSync("node", ["cli/omnisynth.mjs", "master", ...args], {
        encoding: "utf8",
        timeout: 15_000,
        env: { ...process.env, ...extraEnv },
      });

    // 1. Oversized inline --settings JSON (> 256 KiB) is rejected.
    const bigJson = `{"pad":"${"a".repeat(260 * 1024)}"}`;
    const rInline = run([wav, "--plan", "--settings", bigJson]);
    assert.notEqual(rInline.status, 0);
    assert.match(rInline.stderr, /--settings JSON is too large/);

    // 2. Oversized --settings file (> 256 KiB) is rejected.
    const bigFile = join(dir, "big.json");
    writeFileSync(bigFile, bigJson);
    const rBigFile = run([wav, "--plan", "--settings", bigFile]);
    assert.notEqual(rBigFile.status, 0);
    assert.match(rBigFile.stderr, /--settings file is too large/);

    // 3. Non-regular --settings file (directory or POSIX FIFO) is rejected without blocking.
    const rDir = run([wav, "--plan", "--settings", dir]);
    assert.notEqual(rDir.status, 0);
    assert.match(rDir.stderr, /--settings expects JSON or a file/);

    if (process.platform !== "win32") {
      const fifo = join(dir, "settings.fifo");
      const mk = spawnSync("mkfifo", [fifo], { encoding: "utf8" });
      if (mk.status === 0) {
        const rFifo = run([wav, "--plan", "--settings", fifo]);
        assert.notEqual(rFifo.status, 0);
        assert.equal(rFifo.signal, null, "FIFO --settings must fail immediately instead of timing out");
        assert.match(rFifo.stderr, /--settings expects JSON or a file/);
      }
    }

    // 4. Excessive --voice count (> 16) is rejected before decoding.
    const voice48 = join(dir, "v48.wav");
    writeFileSync(voice48, encodeWav([new Float32Array(48000).fill(0.1)], 48000, 16));
    const tooManyArgs = [song, "--plan"];
    for (let i = 0; i < 17; i++) tooManyArgs.push(`--voice=v${i}=${voice48}`);
    const rMany = run(tooManyArgs);
    assert.notEqual(rMany.status, 0);
    assert.match(rMany.stderr, /too many --voice recordings/);

    // 5. Cumulative PCM memory budget across multiple --voice files is enforced under OMNISYNTH_MAX_DECODED_BYTES.
    // Each stereo 48000-sample float32 WAV is ~384 KB; 3 voices (~1.15 MB) must fail under a 500 KB cap.
    const stereo48 = join(dir, "stereo48.wav");
    writeFileSync(stereo48, encodeWav([new Float32Array(48000).fill(0.1), new Float32Array(48000).fill(0.1)], 48000, 16));
    const rBudget = run(
      [song, "--out", join(dir, "out.wav"), `--voice=v1=${stereo48}`, `--voice=v2=${stereo48}`, `--voice=v3=${stereo48}`],
      { OMNISYNTH_MAX_DECODED_BYTES: "500000" },
    );
    assert.notEqual(rBudget.status, 0);
    assert.match(rBudget.stderr, /more than this command holds in memory/i);

    // 6. Inline `--voice=-lead=<file>` and paths containing `=` parse without flag injection or `lastIndexOf("=")` breakage.
    const eqDir = join(dir, "a=b");
    mkdirSync(eqDir);
    const eqVoice44 = join(eqDir, "voice=0.wav");
    writeFileSync(eqVoice44, encodeWav([new Float32Array(4410).fill(0.1)], 44100, 16));
    const rDashAndEq = run([song, "--out", join(dir, "out.wav"), `--voice=-lead=${eqVoice44}`]);
    assert.notEqual(rDashAndEq.status, 0);
    // Reaching the 44100 Hz sample-rate check proves parseArgs accepted `-lead=...` and splitVoiceSpec resolved `a=b/voice=0.wav`.
    assert.match(rDashAndEq.stderr, /voice=0\.wav is 44100 Hz/);

    // 7. song-master scratch directory is restricted to owner-only 0o700 on POSIX.
    const songMasterSrc = readFileSync(join(process.cwd(), "cli", "song-master.ts"), "utf8");
    assert.match(songMasterSrc, /chmodSync\(scratch,\s*0o700\)/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
