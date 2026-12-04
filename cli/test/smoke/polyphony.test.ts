// Regression: offline renders with more than 128 voices must not lose level.
// Superdough steals voices against a live clock; offline every note used to be
// scheduled before rendering, so past 128 notes each new note ramped an older
// sample voice's gain to 0 from t=0 and kicks sank 10-15 dB over a long render.
// Uses the TR-808 bank from the sample cache (downloaded on first run).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { openRenderHost, type RenderHost } from "../../browser.ts";
import { loadInput, renderInput } from "../../render.ts";
import { decodeWav } from "../../wav.ts";

const dir = mkdtempSync(join(tmpdir(), "omnisynth-poly-"));
let host: RenderHost;
before(async () => {
  host = await openRenderHost({ seed: 0 });
});
after(async () => {
  await host?.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Per-bar peak (dB) of a one-pole 150 Hz low-pass of the mono mix: tracks the kick, ignores hats. */
function lowBandBarPeaks(channels: Float32Array[], sampleRate: number, secondsPerBar: number): number[] {
  const a = Math.exp((-2 * Math.PI * 150) / sampleRate);
  let y = 0;
  const per = Math.round(secondsPerBar * sampleRate);
  const peaks: number[] = [];
  for (let start = 0; start + per <= channels[0].length; start += per) {
    let p = 0;
    for (let i = start; i < start + per; i++) {
      y = (1 - a) * ((channels[0][i] + channels[1][i]) / 2) + a * y;
      p = Math.max(p, Math.abs(y));
    }
    peaks.push(20 * Math.log10(Math.max(p, 1e-9)));
  }
  return peaks;
}

test("sample kick level stays constant (±0.5 dB) across 28 bars with dense hats (>1000 voices)", async () => {
  const file = join(dir, "dense.strudel");
  writeFileSync(file, `// @samples tidal-drum-machines\nsetcpm(120/4)\nstack(s("bd*4").bank("RolandTR808").gain(0.9), s("hh*32").bank("RolandTR808").gain(0.3))`);
  const out = join(dir, "dense.wav");
  const r = await renderInput(loadInput(file), { out, cycles: 28, host, seed: 2 });
  assert.equal(r.ok, true, r.error ?? "");
  assert.ok((r.events ?? 0) > 1000);
  const wav = decodeWav(new Uint8Array(readFileSync(out)));
  const peaks = lowBandBarPeaks(wav.channels, wav.sampleRate, 2);
  assert.equal(peaks.length, 28);
  const spread = Math.max(...peaks) - Math.min(...peaks);
  assert.ok(spread <= 0.5, `kick level spread ${spread.toFixed(2)} dB: ${peaks.map((p) => p.toFixed(1)).join(" ")}`);
});

test("soundfont zones that do not decode fall back to another font variant instead of hanging", async () => {
  const file = join(dir, "vib.strudel");
  writeFileSync(file, `setcpm(30)\nnote("c4 d6 g6").s("gm_vibraphone")`);
  const r = await renderInput(loadInput(file), { out: join(dir, "vib.wav"), cycles: 1, host, timeoutMs: 60000 });
  assert.equal(r.ok, true, r.error ?? "");
  assert.ok(r.logs?.some((l) => /d6 does not decode in font 0; played from font variant/.test(l)), r.logs?.join("; "));
  assert.equal(r.skippedVoices, undefined);
  assert.ok((r.output?.peakDb ?? -99) > -40);
});
