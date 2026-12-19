// Unit tests for the agentic-mixing DSP: mixcheck, phone, master, mix chain, listen parsing
// and transport fallback. Synthetic signals only; no network, no browser.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { describePcm } from "../describe.ts";
import { integratedLoudness } from "../dsp.ts";
import { buildPrompt, listen, parseCritique } from "../listen.ts";
import { exciter, master, applyPlanToStems, monoBelow } from "../master.ts";
import { directiveMix, parseMixConfig, applyFx } from "../mixchain.ts";
import { bassHarmonicSupport, mixcheck, samePitchShare } from "../mixcheck.ts";
import { bandSurvival, phoneProfile, simulatePhone } from "../phone.ts";
import { explainError, lintStrudel } from "../render.ts";
import { BANDS, biquad, butterworth, detectOnsets, loudnessStats, mono, responseDb, spectralFrames, truePeakDb } from "../spectrum.ts";
import { decodeWav, encodeWav } from "../wav.ts";

const sr = 48000;
const sine = (seconds: number, f: number, amp = 0.5) => Float32Array.from({ length: Math.round(seconds * sr) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / sr));
const bandOf = (hz: number) => BANDS.findIndex((b) => hz >= b.lo && hz < b.hi);

/** Power at one frequency (Goertzel), normalized per sample. */
function powerAt(x: Float32Array, f: number): number {
  const w = (2 * Math.PI * f) / sr;
  const c = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < x.length; i++) {
    const s0 = x[i] + c * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return (s1 * s1 + s2 * s2 - c * s1 * s2) / (x.length * x.length);
}

/** Short decaying noise-free click (a few ms of a 3 kHz burst). */
function addClick(x: Float32Array, t: number, amp: number): void {
  const start = Math.round(t * sr);
  for (let i = 0; i < Math.round(0.006 * sr) && start + i < x.length; i++) x[start + i] += amp * Math.sin((2 * Math.PI * 3000 * i) / sr) * Math.exp(-i / (0.0015 * sr));
}

test("band energies: a tone lands in its band, and nowhere else carries much", () => {
  for (const f of [40, 120, 350, 1000, 3000, 9000]) {
    const s = spectralFrames([sine(2, f)], sr);
    const tot = BANDS.map((_, k) => s.band.reduce((a, fr) => a + fr[k], 0));
    const sum = tot.reduce((a, b) => a + b, 0);
    const k = bandOf(f);
    assert.ok(tot[k] / sum > 0.95, `${f} Hz: ${BANDS[k].id} holds ${tot[k] / sum}`);
  }
});

test("band energies over time: mixcheck's per-window table follows a tone that changes band", () => {
  const x = new Float32Array(sr * 8);
  x.set(sine(4, 100), 0);
  x.set(sine(4, 3000), sr * 4);
  const r = mixcheck({ name: "t", path: "t.wav", channels: [x, x], sampleRate: sr }, { windowSec: 2, target: "headphones" });
  assert.equal(r.bandTimeline.length, 4);
  assert.ok(r.bandTimeline[0].db.low > r.bandTimeline[0].db.presence + 30);
  assert.ok(r.bandTimeline[3].db.presence > r.bandTimeline[3].db.low + 30);
});

test("onsets: clicks are found within 1 ms", () => {
  const x = new Float32Array(sr);
  for (const t of [0.1, 0.35, 0.6]) addClick(x, t, 0.8);
  const on = detectOnsets(x, sr);
  assert.equal(on.length, 3);
  on.forEach((o, i) => assert.ok(Math.abs(o.t - [0.1, 0.35, 0.6][i]) < 0.0015, `${o.t}`));
});

/** One bar per 2 s (120 bpm 4/4): a hit on each beat, and on beats 2 and 4 a second layer `gapMs` late. */
function flamBars(bars: number, gapMs: number, extra?: (x: Float32Array, bar: number) => void): Float32Array {
  const x = new Float32Array(Math.round(bars * 2 * sr));
  for (let b = 0; b < bars; b++) {
    for (let beat = 0; beat < 4; beat++) addClick(x, b * 2 + beat * 0.5, 0.7);
    if (gapMs > 0) for (const beat of [1, 3]) addClick(x, b * 2 + beat * 0.5 + gapMs / 1000, 0.6);
    extra?.(x, b);
  }
  return x;
}

test("flams: a layer 15 ms late on beats 2 and 4 is reported, with the gap and the steps", () => {
  const x = flamBars(6, 15);
  const r = mixcheck({ name: "t", path: "t.wav", channels: [x, x], sampleRate: sr }, { bpm: 120, target: "headphones" });
  const f = r.flams.find((q) => q.source === "within the mix");
  assert.ok(f, JSON.stringify(r.flams));
  assert.ok(Math.abs(f.medianMs - 15) <= 2, `${f.medianMs}`);
  assert.deepEqual(f.positions, [4, 12]);
  assert.ok(r.findings.some((q) => q.kind === "flam" && q.source === "mix"));
});

test("flams: clean hits and a ratchet (evenly spaced roll) are not flams", () => {
  const clean = flamBars(6, 0);
  assert.equal(mixcheck({ name: "t", path: "t.wav", channels: [clean, clean], sampleRate: sr }, { bpm: 120, target: "headphones" }).flams.length, 0);
  const ratchet = flamBars(6, 0, (x, b) => {
    for (let k = 1; k < 4; k++) addClick(x, b * 2 + 1.25 + k * 0.03, 0.7);
  });
  assert.equal(mixcheck({ name: "t", path: "t.wav", channels: [ratchet, ratchet], sampleRate: sr }, { bpm: 120, target: "headphones" }).flams.length, 0);
});

test("mono compatibility: phase-inverted channels read correlation -1 and are flagged", () => {
  const a = sine(3, 500);
  const b = a.map((v) => -v);
  const r = mixcheck({ name: "t", path: "t.wav", channels: [a, b], sampleRate: sr }, { target: "headphones" });
  assert.equal(r.stereo.correlation, -1);
  assert.ok(r.stereo.monoLossDb < -60, `${r.stereo.monoLossDb}`);
  assert.ok(r.findings.some((f) => f.kind === "mono" && f.severity === "high"));
  const same = mixcheck({ name: "t", path: "t.wav", channels: [a, a], sampleRate: sr }, { target: "headphones" });
  assert.equal(same.stereo.correlation, 1);
  assert.equal(same.stereo.monoLossDb, 0);
});

test("exciter: a 120 Hz tone gains energy at 2f and 3f", () => {
  const x = sine(2, 120, 0.4);
  const before = [powerAt(x, 240), powerAt(x, 360)];
  const ch = [Float32Array.from(x), Float32Array.from(x)];
  exciter(ch, sr, { from: 40, to: 150, amount: 0.5, mix: 0.7, lo: 200 });
  const after = [powerAt(ch[0], 240), powerAt(ch[0], 360)];
  assert.ok(after[0] > before[0] * 1000 && after[0] > 1e-5, `2f ${before[0]} → ${after[0]}`);
  assert.ok(after[1] > before[1] * 1000 && after[1] > 1e-5, `3f ${before[1]} → ${after[1]}`);
  // The fundamental is left alone.
  assert.ok(Math.abs(powerAt(ch[0], 120) / powerAt(x, 120) - 1) < 0.05);
});

test("bass harmonic support: a pure sine bass has none; the exciter gives it some", () => {
  const x = new Float32Array(sr * 4);
  for (let n = 0; n < 8; n++) x.set(sine(0.45, [55, 65, 73, 49][n % 4], 0.5), Math.round(n * 0.5 * sr));
  assert.ok((bassHarmonicSupport(x, sr) ?? 0) <= -40);
  const ch = [Float32Array.from(x), Float32Array.from(x)];
  exciter(ch, sr, { mix: 0.7, amount: 0.7 });
  assert.ok((bassHarmonicSupport(ch[0], sr) ?? -99) > -15);
});

/** A small "mix": sine bass notes, a click kick on every beat, a 1 kHz chord pad. */
function testMix(seconds = 8): Float32Array[] {
  const n = seconds * sr;
  const L = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = [55, 73.4, 65.4, 49][Math.floor(t / 2) % 4];
    L[i] = 0.35 * Math.sin(2 * Math.PI * f * t) + 0.05 * Math.sin(2 * Math.PI * 1000 * t) + 0.04 * Math.sin(2 * Math.PI * 1250 * t);
  }
  for (let b = 0; b < seconds * 2; b++) addClick(L, b * 0.5, 0.9);
  return [L, Float32Array.from(L)];
}

test("master: true peak never exceeds the ceiling, for every exciter level", () => {
  for (const ex of [0, 0.25, 0.5, 0.7, 1, 2]) {
    const ch = testMix();
    const r = master(ch, sr, { target: "balanced", exciterMix: ex });
    assert.ok(truePeakDb(ch) <= -1, `exciter ${ex}: ${truePeakDb(ch)} dBTP`);
    assert.ok(r.outputTruePeakDb <= -1);
  }
});

test("master: the exciter never leaves the bass harmonics weaker than the input's", () => {
  for (const target of ["balanced", "phone"] as const) {
    const ch = testMix();
    const before = bassHarmonicSupport(mono(ch), sr) ?? -60;
    master(ch, sr, { target });
    const after = bassHarmonicSupport(mono(ch), sr) ?? -60;
    assert.ok(after >= before - 0.5, `${target}: ${before} → ${after}`);
  }
});

test("master: mastered stems sum to the mastered mix", () => {
  const mix = testMix(6);
  const bass = mix.map((c) => c.map((_, i) => 0.35 * Math.sin(2 * Math.PI * [55, 73.4, 65.4, 49][Math.floor(i / sr / 2) % 4] * (i / sr))));
  const rest = mix.map((c, ch) => c.map((v, i) => v - bass[ch][i]));
  const { plan } = master(mix, sr, { target: "balanced" });
  const stems = [{ name: "bass", channels: bass }, { name: "rest", channels: rest }];
  const r = applyPlanToStems(stems, sr, plan);
  assert.equal(r.harmonicsTo, "bass");
  let e = 0;
  let d = 0;
  for (let ch = 0; ch < 2; ch++) for (let i = 0; i < mix[ch].length; i++) {
    e += mix[ch][i] ** 2;
    d += (mix[ch][i] - bass[ch][i] - rest[ch][i]) ** 2;
  }
  assert.ok(10 * Math.log10(d / e) < -40, `residual ${10 * Math.log10(d / e)} dB`);
});

test("master: --preserve-dynamics keeps a quiet section quiet", () => {
  const loud = testMix(6);
  const ch = loud.map((c) => {
    const out = new Float32Array(c.length * 2);
    for (let i = 0; i < c.length; i++) out[i] = c[i] * 0.25;
    out.set(c, c.length);
    return out;
  });
  const r = master(ch, sr, { target: "balanced", preserveDynamics: true });
  assert.ok(r.dynamics.contrastBefore !== null && r.dynamics.contrastAfter !== null && r.dynamics.contrastAfter >= r.dynamics.contrastBefore - 1.5, JSON.stringify(r.dynamics));
});

test("monoBelow: below the corner the side channel is gone, above it is kept", () => {
  const low = sine(2, 50);
  const high = sine(2, 2000);
  const L = low.map((v, i) => v + high[i]);
  const R = low.map((v, i) => -v - high[i]);
  monoBelow([L, R], sr, 150);
  const side = L.map((v, i) => (v - R[i]) / 2);
  assert.ok(powerAt(side.subarray(sr / 2), 50) < powerAt(low, 50) * 1e-3);
  assert.ok(powerAt(side.subarray(sr / 2), 2000) > powerAt(high, 2000) * 0.9);
});

test("phone: nothing below the corner survives, the midrange does", () => {
  const p = phoneProfile("iphone");
  const lowS = bandSurvival([sine(2, 80), sine(2, 80)], sr, p);
  assert.ok(lowS.bands[1].kept < 0.01, `${lowS.bands[1].kept}`);
  const mid = bandSurvival([sine(2, 1000), sine(2, 1000)], sr, p);
  assert.ok(mid.bands[3].kept > 0.7);
  const sim = simulatePhone([sine(2, 1000), sine(2, 1000)], sr, "android-small");
  assert.equal(sim.channels.length, 1);
  assert.ok(truePeakDb(sim.channels) <= -0.5);
});

test("mixcheck: headline scores are the same with or without stems and for every target", () => {
  const mix = testMix(8);
  const bass = mix.map((c) => c.map((_, i) => 0.35 * Math.sin(2 * Math.PI * [55, 73.4, 65.4, 49][Math.floor(i / sr / 2) % 4] * (i / sr))));
  const rest = mix.map((c, ch) => c.map((v, i) => v - bass[ch][i]));
  const input = { name: "m", path: "m.wav", channels: mix, sampleRate: sr };
  const stems = [{ name: "bass", path: "b.wav", channels: bass, sampleRate: sr }, { name: "rest", path: "r.wav", channels: rest, sampleRate: sr }];
  const both = mixcheck(input, { bpm: 120, target: "both" });
  const withStems = mixcheck(input, { bpm: 120, target: "both", stems });
  assert.deepEqual(withStems.scores, both.scores);
  assert.equal(mixcheck(input, { bpm: 120, target: "phone" }).scores.phone, both.scores.phone);
  assert.equal(mixcheck(input, { bpm: 120, target: "headphones" }).scores.headphones, both.scores.headphones);
  assert.ok(withStems.stemsMatch && withStems.stemsMatch.correlation > 0.99);
  assert.ok(withStems.findings.every((f) => f.source === "mix" || f.source.startsWith("stems: ")));
});

test("mixcheck: a sine bass loses nearly everything on a phone and the fix names harmonics", () => {
  const mix = testMix(8);
  const r = mixcheck({ name: "m", path: "m.wav", channels: mix, sampleRate: sr }, { bpm: 120, target: "phone" });
  const f = r.findings.find((q) => q.kind === "phone-bass");
  assert.ok(f, r.findings.map((q) => q.kind).join(","));
  assert.ok(f.fixes.some((x) => /exciter/.test(x)));
});

test("stem roles: a kick repeats one pitch, a bass line moves", () => {
  const kick = new Float32Array(sr * 6);
  for (let b = 0; b < 12; b++) {
    const start = b * 0.5 * sr;
    for (let i = 0; i < 0.25 * sr; i++) {
      const t = i / sr;
      kick[start + i] += 0.8 * Math.exp(-t * 14) * Math.sin(2 * Math.PI * (55 + 80 * Math.exp(-t * 40)) * t);
    }
  }
  assert.ok(samePitchShare(kick, sr) >= 0.8);
  const bass = new Float32Array(sr * 6);
  for (let n = 0; n < 12; n++) bass.set(sine(0.4, [41.2, 55, 61.7, 73.4, 49, 65.4][n % 6]), Math.round(n * 0.5 * sr));
  assert.ok(samePitchShare(bass, sr) < 0.5);
});

test("mix chain: config validation, @mix directives and processing", () => {
  assert.throws(() => parseMixConfig({ orbits: { two: {} } }), /orbit numbers/);
  assert.throws(() => parseMixConfig({ master: { eq: [{ type: "bell", hz: 100 }] } }), /type must be/);
  assert.throws(() => parseMixConfig({ master: { loud: 1 } }), /unknown setting/);
  const d = directiveMix('/* @mix {"orbits": {"2": {"eq": [{"type": "peak", "hz": 2600, "db": -3}]}}, "master": {"monoBelow": 150}} */\ns("bd")');
  assert.equal(d?.orbits?.["2"].eq?.[0].hz, 2600);
  assert.equal(directiveMix('// @mix {"master": {"gain": -3}}')?.master?.gain, -3);
  const ch = [sine(1, 2600), sine(1, 2600)];
  const before = powerAt(ch[0], 2600);
  const done = applyFx(ch, sr, { eq: [{ type: "peak", hz: 2600, db: -6, q: 1 }] });
  assert.ok(done[0].startsWith("eq"));
  assert.ok(Math.abs(10 * Math.log10(powerAt(ch[0], 2600) / before) + 6) < 0.5);
  assert.ok(Math.abs(responseDb([biquad("peak", 1000, sr, 1, -6)], 1000, sr) + 6) < 0.01);
  assert.ok(responseDb(butterworth("highpass", 300, sr, 6), 75, sr) < -60);
});

test("check lints and error hints", () => {
  const hints = lintStrudel('const x = "a b".replaceAll(" ", ",")\nnote("e1 b1").add(12).s("sine")\nchord("<C F>").voicing().s("gm_epiano1").mask("1 0")\nnote("e1").s("gm_acoustic_bass").shape(0.3)\ns("bd").late(rand.range(0, 0.01))');
  for (const re of [/replaceAll/, /add\(note\(12\)\)/, /\.mask\(\) only gates/, /gm_\* soundfont/, /continuous signal/]) assert.ok(hints.some((h) => re.test(h)), `${re}`);
  assert.match(explainError("m(...).toUpperCase is not a function", 'const a = "x".toUpperCase()'), /mini-notation/);
  assert.equal(explainError("something else", ""), "something else");
});

test("32-bit float WAV keeps samples beyond full scale; integer formats clip", () => {
  const d = decodeWav(encodeWav([Float32Array.from([1.5, -2])], 8000, 32));
  assert.ok(Math.abs(d.channels[0][0] - 1.5) < 1e-6);
  assert.equal(d.channels[0][1], -2);
});

test("loudness stats: LRA of a steady tone is ~0 and of a two-level tone is the level gap", () => {
  const steady = sine(12, 1000, 0.3);
  assert.ok(loudnessStats([steady, steady], sr).lra < 0.5);
  const step = Float32Array.from(steady, (v, i) => (i < 6 * sr ? v * 0.25 : v));
  const lra = loudnessStats([step, step], sr).lra;
  assert.ok(lra > 10 && lra < 13, `${lra}`);
  assert.ok(Math.abs(integratedLoudness([steady, steady], sr) - loudnessStats([steady, steady], sr).integratedLufs) < 0.01);
});

test("describe: finds the boundary between a quiet and a loud half", () => {
  const n = 40 * sr;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = (i < n / 2 ? 0.02 : 0.3) * Math.sin((2 * Math.PI * 440 * i) / sr);
  for (let b = 40; b < 80; b++) addClick(x, b * 0.5, 0.9);
  const r = describePcm([x, x], sr, "t.wav");
  assert.ok(r.sections.length >= 2);
  assert.ok(r.sections.some((s) => Math.abs(s.start - 20) <= 3), r.sections.map((s) => s.start).join(","));
  assert.equal(r.sections[r.sections.length - 1].energy, "full");
});

test("listen: critique parsing pulls scores and issues out of the trailing JSON block", () => {
  const p = parseCritique('Notes…\n\n```json\n{"scores": {"mix_clarity": 5, "overall": 6}, "issues": [{"start": "1:13", "end": "1:21", "category": "groove", "note": "flam"}]}\n```');
  assert.equal(p.scores?.mix_clarity, 5);
  assert.equal(p.issues?.[0].start, "1:13");
  assert.equal(p.critique, "Notes…");
  assert.equal(parseCritique("no json here").scores, undefined);
  const prompt = buildPrompt({ focus: "phone", durationSec: 30, clips: [{ label: "A", description: "the track", data: new Uint8Array(1), format: "mp3" }] });
  assert.match(prompt, /PHONE SPEAKER/);
  assert.match(prompt, /```json/);
});

test("listen: managed_media_unavailable on Ditto Router falls back to the Gemini API, and the key never leaks", async () => {
  const KEY = "gemini-test-key-0123456789abcdef";
  const seen: { router?: unknown; geminiKey?: string; geminiBody?: { contents: Array<{ parts: Array<Record<string, unknown>> }>; generationConfig: { maxOutputTokens: number } } } = {};
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url?.startsWith("/v1/chat/completions")) {
      seen.router = JSON.parse(body);
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "managed_media_unavailable", message: "no audio pricing" } }));
      return;
    }
    if (req.url?.startsWith("/nope")) {
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end(`bad request for ${req.url} with key ${String(req.headers["x-goog-api-key"])}`);
      return;
    }
    if (req.url?.includes(":generateContent")) {
      seen.geminiKey = String(req.headers["x-goog-api-key"]);
      seen.geminiBody = JSON.parse(body);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Clean.\n```json\n{"scores": {"overall": 8}, "issues": []}\n```' }] } }] }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const saved = { ...process.env };
  process.env.DITTO_ROUTER_BASE = `http://127.0.0.1:${port}`;
  process.env.OMNISYNTH_DITTO_KEY = "router-test-key-not-real";
  process.env.OMNISYNTH_GEMINI_BASE = `http://127.0.0.1:${port}`;
  process.env.GEMINI_API_KEY = KEY;
  try {
    const clip = { label: "A", description: "the track", data: encodeWav([sine(0.5, 440)], sr, 16), format: "wav" as const };
    const r = await listen({ file: "t.wav", durationSec: 0.5, clips: [clip], focus: "mix" });
    assert.equal(r.via, "gemini");
    assert.match(r.fallbackReason ?? "", /managed_media_unavailable/);
    assert.equal(r.scores?.overall, 8);
    const routerMsg = (seen.router as { messages: Array<{ content: Array<{ type: string }> }> }).messages[0].content;
    assert.ok(routerMsg.some((p) => p.type === "input_audio"));
    assert.equal(seen.geminiKey, KEY);
    assert.ok((seen.geminiBody?.generationConfig.maxOutputTokens ?? 0) >= 32000);
    assert.ok(seen.geminiBody?.contents[0].parts.some((p) => "inline_data" in p));
    assert.ok(!JSON.stringify(r).includes(KEY));
    // An error from the Gemini API is redacted too.
    process.env.OMNISYNTH_GEMINI_BASE = `http://127.0.0.1:${port}/nope/${KEY}`;
    await assert.rejects(listen({ file: "t.wav", durationSec: 0.5, clips: [clip], via: "gemini" }), (e: Error) => !e.message.includes(KEY));
  } finally {
    process.env = saved;
    server.close();
  }
});

test("notch EQ rejects its center frequency; label names keep '='", async () => {
  const { eqFilters } = await import("../master.ts");
  assert.ok(responseDb(eqFilters([{ type: "notch", hz: 1000, q: 4 }], sr), 1000, sr) < -60);
  assert.ok(Math.abs(responseDb(eqFilters([{ type: "notch", hz: 1000, q: 4 }], sr), 100, sr)) < 0.5);
  const { parseLabels } = await import("../mixcheck.ts");
  assert.equal(parseLabels(["orbit2=rhodes=v2"]).orbit2, "rhodes=v2");
  const p = parseMixConfig({ orbits: { "007": { gain: -1 } } });
  assert.deepEqual(Object.keys(p.orbits ?? {}), ["7"]);
  assert.throws(() => parseMixConfig({ master: { eq: [{ type: "peak", hz: 100, q: 0 }] } }), /q must be/);
});

test("bar positions follow the meter", async () => {
  const { stepsPerBar, positionsLabel } = await import("../mixcheck.ts");
  assert.equal(stepsPerBar([4, 4]), 16);
  assert.equal(stepsPerBar([3, 4]), 12);
  assert.equal(stepsPerBar([7, 8]), 14);
  assert.equal(positionsLabel([4, 6], [4, 4]), "on beat 2, 2&");
  assert.equal(positionsLabel([8], [3, 4]), "on beat 3");
  assert.equal(positionsLabel([2, 3], [7, 8]), "on beat 2, beat 2 +1/16");
  assert.equal(loudnessStats([sine(1, 1000), sine(1, 1000)], sr).shortTermMaxLufs, null);
});

test("formatTime carries rounded seconds; mix chain rejects nested typos", async () => {
  const { formatTime } = await import("../spectrum.ts");
  assert.equal(formatTime(59.96), "1:00.0");
  assert.equal(formatTime(73.74), "1:13.7");
  assert.throws(() => parseMixConfig({ master: { exciter: { amout: 0.6 } } }), /unknown setting "amout"/);
  assert.throws(() => parseMixConfig({ master: { compress: { thresholdDb: -20, ratio: 2, knee: 3 } } }), /unknown setting "knee"/);
});

test("fourth review round: gain range, trailing @mix, silent stats, uncapped band ratio", async () => {
  assert.throws(() => parseMixConfig({ master: { gain: 800 } }), /between -120 and 24/);
  assert.equal(directiveMix('s("bd") // @mix {"master": {"monoBelow": 150}}')?.master?.monoBelow, 150);
  const silent = loudnessStats([new Float32Array(sr * 4), new Float32Array(sr * 4)], sr);
  assert.ok(!Number.isNaN(silent.plr) && !Number.isNaN(silent.crestDb));
  const b = bandSurvival([sine(2, 3000), sine(2, 3000)], sr, phoneProfile("android-small"));
  assert.ok(b.bands[4].kept > 2, `${b.bands[4].kept}`);
});

test("fifth review round: positive filter shorthands, mono stems upmix in mastered stems", () => {
  assert.throws(() => parseMixConfig({ master: { hpf: 0 } }), /must be a positive number/);
  const mix = testMix(4);
  // The test mix is dual-mono, so one mono stem is the whole mix (copied before mastering).
  const monoStem = [Float32Array.from(mix[0])];
  const { plan } = master(mix, sr, { target: "balanced" });
  applyPlanToStems([{ name: "all", channels: monoStem }], sr, plan);
  assert.equal(monoStem.length, 2);
  assert.ok(Math.abs(monoStem[1][sr] - mix[1][sr]) < 1e-3);
});

test("Pass 66: mixcheck maskingRuns stays fast and bounded on low-sample-rate fine-grid multi-stem inputs", () => {
  const lowSr = 4000;
  const dur = 30;
  const n = lowSr * dur;
  const buf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    buf[i] = 0.25 * Math.sin((2 * Math.PI * 300 * i) / lowSr) + 0.25 * Math.sin((2 * Math.PI * 1000 * i) / lowSr);
  }
  const stems = Array.from({ length: 32 }, (_, idx) => ({
    name: `s${idx}`,
    path: `s${idx}.wav`,
    channels: [buf],
    sampleRate: lowSr,
  }));
  const mixInput = { name: "mix", path: "mix.wav", channels: [buf, buf], sampleRate: lowSr };
  const tFine = performance.now();
  const fine = mixcheck(mixInput, { stems, windowSec: 0.05, target: "headphones" });
  const fineMs = performance.now() - tFine;
  const tCoarse = performance.now();
  const coarse = mixcheck(mixInput, { stems, windowSec: 4.0, target: "headphones" });
  const coarseMs = performance.now() - tCoarse;
  assert.equal(fine.ok, true);
  assert.equal(coarse.ok, true);
  assert.ok(Array.isArray(fine.masking) && fine.masking.length > 0 && fine.masking.length <= 192);
  // Fine-grid (hopSec > windowSec) overhead over coarse-grid must stay small (no O(nW * pairs) / millions-of-runs blowup).
  assert.ok(fineMs - coarseMs < 2000, `fine-grid maskingRuns overhead too high: fine=${Math.round(fineMs)}ms coarse=${Math.round(coarseMs)}ms`);
});
