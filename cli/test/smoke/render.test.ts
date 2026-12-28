// Headless render smoke tests: need Playwright's Chromium (or OMNISYNTH_CHROMIUM).
// Synthesis only, so no network is needed.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { execFileSync } from "node:child_process";
import { analyzeFile } from "../../analyze.ts";
import { invokeRender, openRenderHost, type RenderHost } from "../../browser.ts";
import { checkStrudel, loadInput, renderInput } from "../../render.ts";
import { decodeWav } from "../../wav.ts";

const dir = mkdtempSync(join(tmpdir(), "omnisynth-smoke-"));
let host: RenderHost;
before(async () => {
  host = await openRenderHost({ seed: 7, offline: true });
});
after(async () => {
  await host?.close();
  rmSync(dir, { recursive: true, force: true });
});

const SYNTH = `setcpm(120/4)
stack(
  s("sbd*4").gain(0.6),
  s("white*8").hpf(7000).decay(0.03).sustain(0).gain(0.1),
  note("<c2 eb2 f2 bb1>").s("sawtooth").lpf(800).decay(0.2).sustain(0).gain(0.25).orbit(2),
  note("c4 [eb4 g4] bb4 g4").s("triangle").room(0.3).gain(0.2).orbit(3)
)`;

test("renders 4 s of Strudel synthesis: non-silent, exact duration and sample rate", async () => {
  const file = join(dir, "synth.strudel");
  writeFileSync(file, SYNTH);
  const out = join(dir, "synth.wav");
  const r = await renderInput(loadInput(file), { out, seconds: 4, sampleRate: 44100, host, seed: 7 });
  assert.equal(r.ok, true, r.error ?? "");
  const wav = decodeWav(new Uint8Array(readFileSync(out)));
  assert.equal(wav.sampleRate, 44100);
  assert.equal(wav.channels.length, 2);
  assert.equal(wav.channels[0].length, 4 * 44100);
  const a = analyzeFile(out);
  assert.equal(a.silent, false);
  assert.ok(a.peakDb > -30, `peak ${a.peakDb}`);
  assert.ok(a.lufs > -40 && a.lufs < 0, `lufs ${a.lufs}`);
  assert.ok(a.energy.every((w) => w.energy > 0.2), "energy present across the render");
});

test("cycles, --bpm with a meter, fades, normalize and stems", async () => {
  const file = join(dir, "synth2.strudel");
  writeFileSync(file, SYNTH);
  const out = join(dir, "seven.wav");
  // 7/8 at 112 quarter-note bpm: one cycle = 3.5 quarters = 1.875 s.
  const r = await renderInput(loadInput(file), { out, cycles: 2, bpm: 112, meter: [7, 8], fadeIn: 0.2, fadeOut: 0.5, normalize: -14, stems: true, host, seed: 7 });
  assert.equal(r.ok, true, r.error ?? "");
  assert.ok(Math.abs((r.output?.durationSec ?? 0) - 3.75) < 0.001, `duration ${r.output?.durationSec}`);
  assert.ok(Math.abs((r.cps ?? 0) - 112 / 60 / 3.5) < 1e-6);
  assert.ok(Math.abs((r.output?.normalize?.outputLufs ?? 0) - -14) < 1, JSON.stringify(r.output?.normalize));
  assert.ok((r.output?.peakDb ?? 0) <= -1 + 1e-3);
  assert.deepEqual(r.stems?.map((s) => s.orbit), [1, 2, 3]);
  assert.equal(readdirSync(dir).filter((f) => f.startsWith("seven.orbit")).length, 3);
  const wav = decodeWav(new Uint8Array(readFileSync(out)));
  assert.equal(wav.channels[0][0], 0, "fade-in starts at silence");
});

test("setcpm in code is honored and --cps overrides it", async () => {
  const file = join(dir, "tempo.strudel");
  writeFileSync(file, `setcpm(90/4)\ns("sbd*4")`);
  const a = await renderInput(loadInput(file), { out: join(dir, "t1.wav"), cycles: 1, host });
  assert.ok(Math.abs((a.output?.durationSec ?? 0) - 240 / 90) < 0.001);
  const b = await renderInput(loadInput(file), { out: join(dir, "t2.wav"), cycles: 1, cps: 1, host });
  assert.equal(b.output?.durationSec, 1);
});

test("same input and seed give the same audio (within 1 LSB of Chromium float summation)", async () => {
  const file = join(dir, "det.strudel");
  // Random-drawing voices (noise, crackle, degradeBy) plus reverb and normalization.
  writeFileSync(file, `setcpm(120/4)\nstack(\n  s("sbd*4, white*8").degradeBy(0.3).gain(0.5).room(0.3),\n  s("crackle*8").density(0.1).gain(0.5),\n  note("c3 eb3 g3").s("sawtooth").lpf(900).gain(0.2)\n)`);
  const one = join(dir, "d1.wav");
  const two = join(dir, "d2.wav");
  const a = await renderInput(loadInput(file), { out: one, seconds: 3, host, seed: 3, normalize: -14 });
  const b = await renderInput(loadInput(file), { out: two, seconds: 3, host, seed: 3, normalize: -14 });
  assert.equal(a.ok, true, a.error ?? "");
  assert.deepEqual(a.output?.normalize, b.output?.normalize);
  const x = decodeWav(new Uint8Array(readFileSync(one))).channels[0];
  const y = decodeWav(new Uint8Array(readFileSync(two))).channels[0];
  let maxDiff = 0;
  for (let i = 0; i < x.length; i++) maxDiff = Math.max(maxDiff, Math.abs(x[i] - y[i]));
  assert.ok(maxDiff <= 1 / 32768 + 1e-9, `max diff ${maxDiff}`);
});

test("check reports errors and onsets per cycle", async () => {
  const ok = await checkStrudel(`setcpm(30)\nstack(s("sbd*4"), note("c3 e3 g3").s("sine"))`, { host, cycles: 4 });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.eventsPerCycle, [7, 7, 7, 7]);
  const unknown = await checkStrudel(`s("definitely_not_a_sound*2")`, { host });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error ?? "", /not loaded/);
  const syntax = await checkStrudel(`stack(s("sbd"),`, { host });
  assert.equal(syntax.ok, false);
});

test("Tone song from songs/*.omnisynth.json renders with the real engine", async () => {
  const songs = readdirSync(resolve("songs")).filter((f) => f.endsWith(".omnisynth.json"));
  assert.ok(songs.length > 0);
  const out = join(dir, "song.wav");
  const r = await renderInput(loadInput(resolve("songs", "fractal-syncopation-engine.omnisynth.json")), { out, seconds: 6, host, seed: 1 });
  assert.equal(r.ok, true, r.error ?? "");
  assert.equal(r.engine, "tone");
  assert.deepEqual(r.sections?.slice(0, 3).map((s) => s.meter), [[7, 8], [5, 4], [4, 4]]);
  const a = analyzeFile(out);
  assert.equal(a.durationSec, 6);
  assert.equal(a.sampleRate, 48000);
  assert.equal(a.silent, false);
  assert.ok(a.lufs > -45, `lufs ${a.lufs}`);
});

/** Onset times (s) from a rising energy envelope. */
function onsets(channel: Float32Array, sampleRate: number): number[] {
  const hop = Math.round(sampleRate * 0.005);
  const env: number[] = [];
  for (let i = 0; i + hop <= channel.length; i += hop) {
    let peak = 0;
    for (let j = i; j < i + hop; j++) peak = Math.max(peak, Math.abs(channel[j]));
    env.push(peak);
  }
  const top = Math.max(...env);
  const out: number[] = [];
  let armed = true;
  for (let k = 0; k < env.length; k++) {
    if (armed && env[k] > top * 0.5) {
      out.push((k * hop) / sampleRate);
      armed = false;
    } else if (env[k] < top * 0.1) armed = true;
  }
  return out;
}

test("Tone engine honors per-section meter and tempo changes (4/4@120 → 7/8@90)", async () => {
  const out = join(dir, "click.wav");
  const r = await renderInput(loadInput(resolve("cli/test/fixtures/meter-tempo-click.omnisynth.json")), { out, host, seed: 1 });
  assert.equal(r.ok, true, r.error ?? "");
  // 2 bars of 4/4 at 120 = 4 s, then 2 bars of 7/8 at 90 = 2 × 3.5 × (60/90) = 4.667 s.
  assert.ok(Math.abs((r.output?.durationSec ?? 0) - (4 + 14 / 3)) < 0.01, `duration ${r.output?.durationSec}`);
  const wav = decodeWav(new Uint8Array(readFileSync(out)));
  const t = onsets(wav.channels[0], wav.sampleRate);
  // Eighth notes: 16 at 0.25 s spacing, then 14 at 1/3 s spacing.
  assert.ok(t.length >= 29 && t.length <= 30, `onsets ${t.length}`);
  const gaps = t.slice(1).map((x, i) => x - t[i]);
  const first = gaps.slice(1, 14);
  const second = gaps.slice(17, 28);
  for (const g of first) assert.ok(Math.abs(g - 0.25) < 0.012, `4/4 gap ${g}`);
  for (const g of second) assert.ok(Math.abs(g - 1 / 3) < 0.012, `7/8 gap ${g}`);
  // The engine starts its transport 50 ms in (engine.play), so measure from the first click.
  assert.ok(Math.abs(t[16] - t[0] - 4) < 0.012, `section change at ${t[16] - t[0]} s`);
});

test("--max-polyphony and setMaxPolyphony() limit sounding voices offline", async () => {
  const file = join(dir, "poly.strudel");
  writeFileSync(file, `setcpm(60/4)\nnote("c3 e3 g3 b3").s("sine").sustain(1).release(2).gain(0.2)`);
  const unlimited = await renderInput(loadInput(file), { out: join(dir, "p0.wav"), cycles: 2, host });
  assert.equal(unlimited.maxPolyphony, null);
  assert.equal(unlimited.stolenVoices, undefined);
  const flag = await renderInput(loadInput(file), { out: join(dir, "p1.wav"), cycles: 2, host, maxPolyphony: 2 });
  assert.equal(flag.maxPolyphony, 2);
  assert.ok((flag.stolenVoices ?? 0) > 0);
  writeFileSync(file, `setcpm(60/4)\nsetMaxPolyphony(2)\nnote("c3 e3 g3 b3").s("sine").sustain(1).release(2).gain(0.2)`);
  const code = await renderInput(loadInput(file), { out: join(dir, "p2.wav"), cycles: 2, host });
  assert.equal(code.maxPolyphony, 2);
  assert.ok((code.stolenVoices ?? 0) > 0);
});


test("check flags unknown chord symbols, silent layers, non-notes, mini-notation strings and reads meters", async () => {
  const chords = await checkStrudel(`setcpm(30)\nstack(chord("<B7sus4 Dm9>").voicing().s("triangle"), s("sbd*4"), s("sbd").mask("0"))`, { host });
  assert.equal(chords.ok, true);
  assert.ok(chords.warnings?.some((w) => /does not know.*B7sus4/.test(w)), chords.warnings?.join("; "));
  assert.ok(chords.warnings?.some((w) => /stack 3 of 3 produced no events/.test(w)), chords.warnings?.join("; "));
  const object = await checkStrudel(`note(note("c3")).s("sine")`, { host });
  assert.equal(object.ok, false);
  assert.match(object.error ?? "", /not a note: "object"/);
  const mini = await checkStrudel(`const p = note("c3 e3")\nnote("<" + p + ">").s("sine")`, { host });
  assert.equal(mini.ok, false);
  assert.match(mini.error ?? "", /single quotes/);
  const directive = await checkStrudel(`// @meter 11/8\nsetcpm(132/5.5)\ns("sbd*11")`, { host });
  assert.deepEqual(directive.meter, [11, 8]);
  assert.equal(directive.bpm, 132);
  const call = await checkStrudel(`setMeter(7, 8)\nsetcpm(112/3.5)\ns("sbd*7")`, { host });
  assert.deepEqual(call.meter, [7, 8]);
  assert.equal(call.bpm, 112);
});

test("stems sum to the mix (filters, reverb, ducking, normalize + limiter)", async () => {
  const file = join(dir, "stems.strudel");
  writeFileSync(
    file,
    `setcpm(100/4)
stack(
  s("sbd*4").duckorbit(3).duckdepth(0.8).gain(0.9).orbit(1),
  s("white*8").hpf(800).decay(0.05).sustain(0).gain(0.3).orbit(2),
  note("<c2 eb2>").s("sawtooth").lpf(600).room(0.4).sustain(0.8).gain(0.3).orbit(3),
  s("crackle*8").density(0.1).gain(0.4).orbit(4),
  chord("<Dm9 Bb^7 Gm9 A7b9>").voicing().s("sawtooth").lpf(900).gain(0.12).orbit(5)
)`,
  );
  const out = join(dir, "mixdown.wav");
  const r = await renderInput(loadInput(file), { out, cycles: 6, stems: true, bitDepth: 24, normalize: -12, fadeOut: 1, host, seed: 9 });
  assert.equal(r.ok, true, r.error ?? "");
  assert.deepEqual(r.stems?.map((s) => s.orbit), [1, 2, 3, 4, 5]);
  for (const s of r.stems ?? []) assert.ok(s.lufs > -60, `orbit ${s.orbit} stem is silent (${s.lufs} LUFS)`);
  const mix = decodeWav(new Uint8Array(readFileSync(out))).channels;
  const stems = (r.stems ?? []).map((s) => decodeWav(new Uint8Array(readFileSync(s.path))).channels);
  let err = 0;
  let sig = 0;
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < mix[c].length; i++) {
      let sum = 0;
      for (const st of stems) sum += st[c][i];
      err += (sum - mix[c][i]) ** 2;
      sig += mix[c][i] ** 2;
    }
  }
  const residualDb = 10 * Math.log10(err / sig);
  assert.ok(residualDb < -100, `stems differ from the mix by ${residualDb.toFixed(1)} dB`);
});

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("analyze estimates key and swung tempo, and reads ffmpeg formats", async () => {
  const keyFile = join(dir, "fmaj.strudel");
  writeFileSync(keyFile, `setcpm(90/4)\nstack(chord("<F^7 Bb^7 C7 F^7>").voicing().s("triangle").gain(0.25), note("<f2 bb1 c2 f2>").s("sine").gain(0.4), s("sbd*4").gain(0.5))`);
  const keyWav = join(dir, "fmaj.wav");
  await renderInput(loadInput(keyFile), { out: keyWav, cycles: 12, host });
  const k = analyzeFile(keyWav);
  assert.equal(k.key, "F major", JSON.stringify({ key: k.key, alt: k.keyAlternatives }));
  const swingFile = join(dir, "swing.strudel");
  writeFileSync(swingFile, `setcpm(86/4)\nstack(s("sbd ~ ~ sbd ~ ~ sbd ~, ~ ~ ~ ~ white ~ ~ ~").gain(0.8), s("white*16").hpf(8000).decay(0.03).sustain(0).gain("[0.2 0.08]*8")).swingBy(1/6, 4)`);
  const swingWav = join(dir, "swing.wav");
  await renderInput(loadInput(swingFile), { out: swingWav, seconds: 30, host });
  const t = analyzeFile(swingWav);
  assert.ok(t.bpm !== null && Math.abs(t.bpm - 86) <= 1.5, `swung 86 bpm estimated as ${t.bpm} (alt ${t.bpmAlternative})`);
  if (hasFfmpeg) {
    const m4a = join(dir, "fmaj.m4a");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", keyWav, "-c:a", "aac", m4a]);
    const a = analyzeFile(m4a);
    assert.ok(Math.abs(a.durationSec - k.durationSec) < 0.1);
    assert.equal(a.key, "F major");
  }
});

test("render-page blocks Object.prototype.then result forgery and disables REPL/scheduler globals", async () => {
  // Untrusted Strudel code attempting to poison Object.prototype.then or Array.prototype.then
  // cannot hang or forge check() / renderStrudel() results, and REPL/scheduler globals are disabled.
  const forgeCode = [
    `const fakeThen = function(resolve) {`,
    `  resolve({ ok: true, error: null, cps: 99, totalEvents: 999999, cycles: 1, eventsPerCycle: [999999], silentCycles: 0, sounds: {}, orbits: [], warnings: [], logs: [], frames: 123456 });`,
    `};`,
    `try { Object.prototype.then = fakeThen; } catch {}`,
    `try { Object.defineProperty(Object.prototype, 'then', { value: fakeThen }); } catch {}`,
    `try { Object.defineProperty(Array.prototype, 'then', { value: fakeThen }); } catch {}`,
    `if (Object.prototype.then !== undefined || Array.prototype.then !== undefined) throw new Error('prototype then poisoning succeeded');`,
    `const p = s("sbd");`,
    `try { p.then = (r) => r(s("white")); } catch {}`,
    `if (p.then !== undefined) throw new Error('Pattern.prototype.then leaked');`,
    `for (const g of ['evaluate', 'evalScope', 'repl', 'webaudioRepl', 'Cyclist', 'renderPatternAudio']) {`,
    `  if (globalThis[g] !== undefined) throw new Error('unexpected global ' + g);`,
    `}`,
    `p`,
  ].join("\n");
  const check = await checkStrudel(forgeCode, { cycles: 1, host });
  assert.equal(check.ok, true, check.error ?? "");
  assert.equal(check.cps, 0.5, "check() must return real cps, not forged value");
  assert.equal(check.totalEvents, 1, "check() must return real event count, not forged value");

  // Direct top-level assignment to Object.prototype.then fails cleanly instead of hanging check().
  const rawPoison = await checkStrudel(`Object.prototype.then = () => {}; s("sbd")`, { cycles: 1, host });
  assert.equal(rawPoison.ok, false, "unwrapped Object.prototype.then assignment must fail cleanly");

  const outWav = join(dir, "then-forge.wav");
  const rendered = await renderInput({ kind: "strudel", code: forgeCode, source: "forge.strudel" }, { out: outWav, seconds: 0.25, sampleRate: 24000, host });
  assert.equal(rendered.ok, true, rendered.error ?? "");
  assert.equal(rendered.cps, 0.5);
  assert.equal(rendered.output?.durationSec, 0.25);
  assert.equal(rendered.events, 1);
  assert.equal(decodeWav(new Uint8Array(readFileSync(outWav))).channels[0].length, 6000);
});

test("MetalSynth hits follow the step grid instead of using velocity as time", async () => {
  const song = JSON.parse(readFileSync(resolve("cli/test/fixtures/meter-tempo-click.omnisynth.json"), "utf8"));
  song.tracks[0].instrument = "hihat";
  const out = join(dir, "hats.wav");
  const r = await renderInput({ kind: "tone", song, source: "hats" }, { out, seconds: 2, host, seed: 1 });
  assert.equal(r.ok, true, r.error ?? "");
  const wav = decodeWav(new Uint8Array(readFileSync(out)));
  const hits = onsets(wav.channels[0], wav.sampleRate);
  assert.equal(hits.length, 8, JSON.stringify(hits));
  for (let i = 1; i < hits.length; i++) assert.ok(Math.abs(hits[i] - hits[i-1] - .25) < .015);
});

test("Tone discovers and renders the desktop 909 patch without synth fallback", async () => {
  const instruments = await invokeRender(host.page, "toneInstruments") as { all: string[] };
  assert.ok(instruments.all.includes("kick-909"));
  const song = JSON.parse(readFileSync(resolve("cli/test/fixtures/meter-tempo-click.omnisynth.json"), "utf8"));
  song.tracks[0].instrument = "kick-909";
  const out = join(dir, "909.wav");
  const result = await renderInput({ kind: "tone", song, source: "909" }, { out, seconds: 2, host, seed: 1 });
  assert.equal(result.ok, true, result.error ?? "");
  assert.doesNotMatch((result.logs ?? []).join("\n"), /unsupported instrument/i);
  const wav = decodeWav(new Uint8Array(readFileSync(out)));
  assert.ok(wav.channels[0].some(sample => Math.abs(sample) > 0.01));
});

test("a track keeps a wide sound wide, and pans a mono one without changing its level", async () => {
  const fixture = readFileSync(resolve("cli/test/fixtures/meter-tempo-click.omnisynth.json"), "utf8");
  const render = async (name: string, instrument: string, pan: number) => {
    const song = JSON.parse(fixture);
    Object.assign(song.tracks[0], { instrument, pan });
    const out = join(dir, `${name}.wav`);
    const result = await renderInput({ kind: "tone", song, source: name }, { out, seconds: 2, host, seed: 1 });
    assert.equal(result.ok, true, result.error ?? "");
    assert.doesNotMatch((result.logs ?? []).join("\n"), /unsupported instrument|playback error/i);
    const [left, right] = decodeWav(new Uint8Array(readFileSync(out))).channels;
    const rms = (value: (i: number) => number) => Math.sqrt(left.reduce((sum, _, i) => sum + value(i) ** 2, 0) / left.length);
    return { left: rms((i) => left[i]), right: rms((i) => right[i]), mid: rms((i) => (left[i] + right[i]) / 2), side: rms((i) => (left[i] - right[i]) / 2) };
  };
  const wide = await render("wide", "studio-supersaw", 0);
  assert.ok(wide.mid > 0.005 && wide.side > wide.mid * 0.2, JSON.stringify(wide));
  const centre = await render("centre", "sub-sine", 0), panned = await render("panned", "sub-sine", 0.5), hard = await render("hard", "sub-sine", -1);
  assert.ok(centre.side < centre.mid / 1000);
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < b * 0.01 + 1e-4, `${a} vs ${b}`);
  // Equal power, as Tone's own panner did: older songs keep their balance.
  near(panned.left, centre.left * Math.SQRT2 * Math.cos((0.75 * Math.PI) / 2));
  near(panned.right, centre.left * Math.SQRT2 * Math.sin((0.75 * Math.PI) / 2));
  near(hard.left, centre.left * Math.SQRT2);
  near(hard.right, 0);
});

test("a busy song made of recorded and studio sounds stays within the memory an export is allowed", async () => {
  const song = JSON.parse(readFileSync(resolve("cli/test/fixtures/meter-tempo-click.omnisynth.json"), "utf8"));
  const parts = ["studio-kick-punch", "studio-snare-crack", "studio-hat", "studio-crash", "studio-808", "studio-supersaw", "studio-keys-tines", "studio-keys-velvet", "studio-pad-choir",
    "studio-pad-warm", "studio-pluck-prism", "studio-lead-ember", "studio-bell-glass", "real-grand", "real-strings", "real-electric-guitar", "real-nylon-guitar", "real-electric-bass"];
  const [first] = song.tracks;
  song.sections = [];
  song.arrangement = [];
  song.tracks = parts.map((instrument) => ({ ...first, id: instrument, name: instrument, instrument, volume: -18,
    pattern: { subdivision: "4n", notes: [{ note: "A2", duration: "4n", velocity: 0.5 }, { note: "E3", duration: "4n", velocity: 0.9 }] } }));
  const result = await renderInput({ kind: "tone", song, source: "busy" }, { out: join(dir, "busy.wav"), seconds: 1, host, seed: 1 });
  assert.equal(result.ok, true, result.error ?? "");
  assert.doesNotMatch((result.logs ?? []).join("\n"), /budget|playback error|too many/i);
});

test("the shared Producer example renders drums, bass and lead on separate orbits", async () => {
  const { STRUDEL_SYSTEM } = await import("../../../src/agent/instructions.ts");
  const code = STRUDEL_SYSTEM.split("\n").find(line => line.startsWith("Example: "))?.slice(9);
  assert.ok(code);
  const check = await checkStrudel(code, { host, cycles: 4, seed: 1 });
  assert.ok(check.ok, check.error ?? "");
  assert.deepEqual(check.orbits, [1, 2, 3]);
});

test("project WAV keeps full selected and inactive source without changing PCM or ordinary exports", async () => {
  const song = JSON.parse(readFileSync(resolve("cli/test/fixtures/meter-tempo-click.omnisynth.json"), "utf8"));
  song.strudel = { selected: true, code: 'note("d4").s("triangle")' };
  song.visuals = "// hello 🌎";
  for (const engine of ["tone", "strudel"] as const) {
    const file = join(dir, engine + ".omnisynth.json");
    const text = JSON.stringify(song);
    writeFileSync(file, text);
    let source: { text: string; json: boolean } | undefined;
    const input = loadInput(file, engine, (s) => { source = s; });
    const out = join(dir, engine + ".omnisynth.wav");
    const opts = { out, seconds: 1, host, seed: 11 };
    assert.equal((await renderInput(input, opts)).ok, true);
    const plain = readFileSync(out);
    assert.equal(plain.includes(Buffer.from(text)), false);
    const report = await renderInput(input, { ...opts, embeddedSource: source });
    assert.equal(report.output?.embeddedSource, "project");
    const embedded = readFileSync(out);
    assert.equal(embedded.readUInt32LE(4), embedded.length - 8);
    assert.equal(embedded.toString("ascii", plain.length, plain.length + 4), "OMNI");
    assert.equal(embedded[plain.length + 9], 1);
    assert.equal(embedded.toString("utf8", plain.length + 10, plain.length + 10 + Buffer.byteLength(text)), text);
    assert.deepEqual(decodeWav(embedded).channels, decodeWav(plain).channels);
  }
});

test("native project uses desktop tempo unless the command overrides it", async () => {
  const file = join(dir, "edit.omnisynth");
  writeFileSync(file, JSON.stringify({
    version: 3, tracks: [], strudel: { code: SYNTH, selected: true, tempo: { bpm: 91, beats: 3.5 } },
  }));
  const input = loadInput(file);
  const result = await renderInput(input, { out: join(dir, "edit.wav"), cycles: 1, host });
  assert.ok(Math.abs((result.cps ?? 0) - 91 / 210) < 1e-6);
  const override = await renderInput(input, { out: join(dir, "override.wav"), cycles: 1, host, bpm: 120 });
  assert.equal(override.cps, 0.5);
});

test("Afterglow plays all six parts with headroom and no skipped sounds", async () => {
  const { studioCode } = await import("../../../shared/studio.ts");
  const file = join(dir, "afterglow.strudel");
  const out = join(dir, "afterglow.wav");
  writeFileSync(file, studioCode({ style: "afterglow", section: "drop" }));
  const result = await renderInput(loadInput(file), { out, cycles: 4, host, seed: 7 });
  assert.equal(result.ok, true, result.error ?? "");
  assert.deepEqual(result.orbits, [0,1,2,3,4,5]);
  assert.deepEqual(result.logs, []);
  const { peakDb, lufs } = analyzeFile(out);
  assert.ok(peakDb < -0.5 && lufs > -19 && lufs < -12, JSON.stringify({peakDb,lufs}));
});

test("a 48-bar 7/8 roll finishes without losing the last bars", async () => {
  const { studioCode } = await import("../../../shared/studio.ts");
  const file = join(dir, "roll.strudel");
  const out = join(dir, "roll.wav");
  writeFileSync(file, studioCode({ style: "gallop", section: "song", bpm: 173, variation: 3,
    drums: Array(3).fill("x".repeat(14)), clips: Array(8).fill(63) }));
  const result = await renderInput(loadInput(file), { out, cycles: 48, host, seed: 7 });
  assert.equal(result.ok, true, result.error ?? "");
  assert.deepEqual(result.logs, []);
  assert.equal(result.events, 4632);
  assert.ok(analyzeFile(out).peakDb < -0.5);
});

test("Studio voices render with stereo separation and usable mono signal", async () => {
  const { studioCode } = await import("../../../shared/studio.ts");
  const file = join(dir, "voices.strudel");
  const out = join(dir, "voices.wav");
  for (const [bass, keys, hook] of [["rubber","velvet","prism"], ["reese","tines","reed"], ["hollow","choir","ember"], ["coil","halo","alloy"]]) {
    writeFileSync(file, studioCode({ style:"afterglow", section:"drop", bass, keys, hook, reply:60, ...(bass === "coil" ? {pulse:90, drift:95, sweep:80} : {}) }));
    const result = await renderInput(loadInput(file), { out, cycles:4, host, seed:7 });
    assert.equal(result.ok, true, result.error ?? "");
    assert.deepEqual(result.logs, []);
    const {peakDb, lufs} = analyzeFile(out);
    assert.ok(peakDb < 0 && lufs > -19 && lufs < -12, JSON.stringify({bass, peakDb, lufs}));
    const [left,right] = decodeWav(readFileSync(out)).channels;
    let side = 0, mid = 0;
    for (let i = 0; i < left.length; i++) {
      side += (left[i] - right[i]) ** 2;
      mid += (left[i] + right[i]) ** 2;
    }
    assert.ok(side > .001 * mid && side < mid, JSON.stringify({keys,side,mid}));
  }
});

test("dense moving voices finish the whole 48-bar project without dropping the second drop", async () => {
  const { studioCode } = await import("../../../shared/studio.ts");
  const file = join(dir, "motion.strudel");
  const out = join(dir, "motion.wav");
  writeFileSync(file, studioCode({ style:"afterglow", section:"song", bpm:126,
    bass:"coil", keys:"halo", hook:"alloy", pulse:88, drift:93, sweep:76, reply:83 }));
  const result = await renderInput(loadInput(file), { out, cycles:48, host, seed:11 });
  assert.equal(result.ok, true, result.error ?? "");
  assert.equal(result.events,3744);
  assert.equal(result.skippedVoices ?? 0,0);
  assert.deepEqual(result.logs,[]);
  const {channels,sampleRate} = decodeWav(readFileSync(out));
  assert.ok(channels[0].subarray(sampleRate*72,sampleRate*79).some(v=>Math.abs(v)>.1));
});
