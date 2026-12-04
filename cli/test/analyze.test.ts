import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { decodeAudioFile } from "../analyze.ts";
import { encodeWav } from "../wav.ts";

const dir = mkdtempSync(join(tmpdir(), "omnisynth-analyze-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function wav(seconds: number): string {
  const sr = 8000;
  const c = Float32Array.from({ length: seconds * sr }, (_, i) => 0.3 * Math.sin(i / 3));
  const file = join(dir, `${seconds}s.wav`);
  writeFileSync(file, encodeWav([c, c], sr, 16));
  return file;
}

test("decode caps long input for analysis, refuses it when truncation is not allowed, and never flags an exact fit", () => {
  const previous = process.env.OMNISYNTH_ANALYZE_MAX_SECONDS;
  process.env.OMNISYNTH_ANALYZE_MAX_SECONDS = "3";
  try {
    const exact = decodeAudioFile(wav(3));
    assert.equal(exact.truncatedAtSec, undefined);
    assert.equal(exact.channels[0].length, 3 * 8000);
    const long = decodeAudioFile(wav(5));
    assert.equal(long.truncatedAtSec, 3);
    assert.equal(long.channels[0].length, 3 * 8000);
    assert.throws(() => decodeAudioFile(wav(5), { allowTruncate: false }), /more than fits in memory/);
    assert.doesNotThrow(() => decodeAudioFile(wav(3), { allowTruncate: false }));
  } finally {
    if (previous === undefined) delete process.env.OMNISYNTH_ANALYZE_MAX_SECONDS;
    else process.env.OMNISYNTH_ANALYZE_MAX_SECONDS = previous;
  }
});
