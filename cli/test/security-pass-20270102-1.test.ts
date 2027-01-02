import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import * as esbuild from "esbuild";
import { agentEnvironment, runAgent } from "../../electron/agent-runner.ts";
import { findFatalPackagedEnvVars, SCRUBBED_PACKAGED_ENV_VARS } from "../../electron/ipc-guard.ts";
import { sanitizedChildEnv } from "../../cli/env.ts";
import {
  AGENT_ENV_BLOCKED,
  AGENT_NON_SECRET_ENV_RE,
  changesExecution,
  parseAgentInstance,
} from "../../shared/agents.ts";
import { estimateEncodedAudioSamples } from "../../shared/audio-budget.ts";
import { BLOCKED_STRUDEL_PATTERN_METHODS } from "../../shared/strudel-sandbox.ts";
import { fakeProgram } from "./helpers/platform.ts";

let bundledPromise: Promise<any> | null = null;
function loadBundledStrudelPackages() {
  if (!bundledPromise) bundledPromise = buildBundledStrudelPackages();
  return bundledPromise;
}

async function buildBundledStrudelPackages() {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-sec-20270102-"));
  const outFile = join(dir, "bundle.mjs");
  try {
    await esbuild.build({
      stdin: {
        contents: `
          export * as core from "@strudel/core";
          export * as transpiler from "@strudel/transpiler";
          export * as tonal from "@strudel/tonal";
          export { default as chordVoicings } from "chord-voicings";
          export { note as pitchNote, tokenizeNote } from "@tonaljs/pitch-note";
        `,
        resolveDir: process.cwd(),
      },
      bundle: true,
      format: "esm",
      outfile: outFile,
      platform: "browser",
    });
    const g = globalThis as Record<string, unknown>;
    const hadWindow = "window" in g;
    const prevWindow = g.window;
    const hadDocument = "document" in g;
    const prevDocument = g.document;
    const hadAdd = "addEventListener" in g;
    const prevAdd = g.addEventListener;
    const hadRemove = "removeEventListener" in g;
    const prevRemove = g.removeEventListener;
    g.window = globalThis;
    g.addEventListener = () => {};
    g.removeEventListener = () => {};
    g.document = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
    try {
      return await import(pathToFileURL(outFile).href);
    } finally {
      if (hadWindow) g.window = prevWindow;
      else delete g.window;
      if (hadDocument) g.document = prevDocument;
      else delete g.document;
      if (hadAdd) g.addEventListener = prevAdd;
      else delete g.addEventListener;
      if (hadRemove) g.removeEventListener = prevRemove;
      else delete g.removeEventListener;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function makeBox(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + body.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, out.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function buildFixedStszAacMp4(sampleCount: number, fixedSize: number, payloadByte = 0xe0): Uint8Array {
  const ftyp = makeBox("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]));
  const mdhdBody = new Uint8Array(24);
  const mdhdDv = new DataView(mdhdBody.buffer);
  mdhdDv.setUint32(12, 48_000, false); // timescale
  mdhdDv.setUint32(16, 48_000, false); // duration = 1s
  const mdhd = makeBox("mdhd", mdhdBody);

  // Valid AAC-LC esds (aot=2, srIdx=3 => 48kHz, chCfg=2 => stereo) so track is classified as AAC (`isAac = true`).
  const decSpec = new Uint8Array([0x05, 0x02, 0x11, 0x90]);
  const decCfg = concatBytes(new Uint8Array([0x04, 13 + decSpec.length, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), decSpec);
  const esDescr = concatBytes(new Uint8Array([0x03, 3 + decCfg.length, 0, 1, 0]), decCfg);
  const esds = makeBox("esds", concatBytes(new Uint8Array(4), esDescr));

  const mp4aHeader = new Uint8Array(28);
  const mp4aDv = new DataView(mp4aHeader.buffer);
  mp4aDv.setUint16(16, 2, false); // channels
  mp4aDv.setUint16(18, 16, false);
  mp4aDv.setUint32(24, 48_000 << 16, false); // sample rate 16.16
  const mp4a = makeBox("mp4a", concatBytes(mp4aHeader, esds));
  const stsdHeader = new Uint8Array(8);
  new DataView(stsdHeader.buffer).setUint32(4, 1, false);
  const stsd = makeBox("stsd", concatBytes(stsdHeader, mp4a));

  const stszBody = new Uint8Array(12);
  const stszDv = new DataView(stszBody.buffer);
  stszDv.setUint32(4, fixedSize, false);
  stszDv.setUint32(8, sampleCount, false);
  const stsz = makeBox("stsz", stszBody);

  const stscBody = new Uint8Array(20);
  const stscDv = new DataView(stscBody.buffer);
  stscDv.setUint32(4, 1, false); // entry_count = 1
  stscDv.setUint32(8, 1, false); // first_chunk = 1
  stscDv.setUint32(12, sampleCount, false); // samples_per_chunk
  stscDv.setUint32(16, 1, false); // sample_desc_index = 1
  const stsc = makeBox("stsc", stscBody);

  const mdatPayload = new Uint8Array(sampleCount * fixedSize);
  mdatPayload.fill(payloadByte);
  const mdat = makeBox("mdat", mdatPayload);

  const stcoBody = new Uint8Array(12);
  const stcoDv = new DataView(stcoBody.buffer);
  stcoDv.setUint32(4, 1, false); // entry_count = 1
  stcoDv.setUint32(8, ftyp.length + 8, false); // chunk_offset points to mdat payload
  const stco = makeBox("stco", stcoBody);

  const stbl = makeBox("stbl", concatBytes(stsd, stsz, stsc, stco));
  const minf = makeBox("minf", stbl);
  const mdia = makeBox("mdia", concatBytes(mdhd, minf));
  const trak = makeBox("trak", mdia);
  const moov = makeBox("moov", trak);
  return concatBytes(ftyp, mdat, moov);
}

test("Pass 20270102-1 (1): @strudel/transpiler rejects nested, excessive, and oversized K(...) expansions", async () => {
  const { transpiler } = await loadBundledStrudelPackages();

  const nested = "K(".repeat(20) + '"a"' + ")".repeat(20);
  const t0 = performance.now();
  assert.throws(() => transpiler.transpiler(nested), /Nested K\(\.\.\.\)/i);
  assert.ok(performance.now() - t0 < 3000, "nested K(...) must reject quickly");

  const manyCalls = Array.from({ length: 65 }, () => 'K("a")').join(";\n");
  assert.throws(() => transpiler.transpiler(manyCalls), /Too many K\(\.\.\.\)/i);

  const oversized = `K(${Array.from({ length: 2500 }, () => "sin(440)").join("+")})`;
  assert.throws(() => transpiler.transpiler(oversized), /maximum generated length/i);

  // Legitimate single K(...) and standard Strudel patterns still transpile cleanly.
  const okSingle = transpiler.transpiler("K(sin(440))");
  assert.ok(typeof okSingle.output === "string" && okSingle.output.length > 0);
  const okMini = transpiler.transpiler('note("c4 e4 g4").s("piano")');
  assert.ok(typeof okMini.output === "string" && okMini.output.includes("note"));
});

test("Pass 20270102-1 (2-5): @strudel/core bounds drawLine, multiplicative joins, defragmentHaps, and makes collect O(N)", async () => {
  const { core } = await loadBundledStrudelPackages();

  // (2) drawLine slot/char/cycle caps
  const primeStack = core.stack(
    core.pure("a").fast(23),
    core.pure("b").fast(29),
    core.pure("c").fast(31),
  );
  const tDraw = performance.now();
  assert.throws(() => primeStack.drawLine(), /limit|exceeds/i);
  assert.ok(performance.now() - tDraw < 2000);
  // Huge char request is clamped to MAX_DRAWLINE_CHARS / MAX_DRAWLINE_CYCLES (never allocates 100k chars).
  const clampedLine = core.drawLine(core.pure("a"), 100_000);
  assert.ok(clampedLine.length <= 4096, `drawLine(100_000) must clamp output, got ${clampedLine.length}`);
  // Valid small drawLine still works.
  const smallLine = core.drawLine(core.pure("a").fast(4), 8);
  assert.equal(typeof smallLine, "string");
  assert.ok(smallLine.length <= 16);

  // (3) Multiplicative hap explosion in bindWhole / appLeft / appRight / appBoth / resetJoin / squeezeJoin
  const assertQueryBlocked = (label: string, fn: () => unknown) => {
    const origErr = console.error;
    const origLog = console.log;
    const logged: string[] = [];
    const capture = (...args: unknown[]) => {
      logged.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "));
    };
    console.error = capture;
    console.log = capture;
    const t0 = performance.now();
    let threw: string | null = null;
    let res: unknown;
    try {
      res = fn();
    } catch (err) {
      threw = err instanceof Error ? err.message : String(err);
    } finally {
      console.error = origErr;
      console.log = origLog;
    }
    const dt = performance.now() - t0;
    assert.ok(
      threw !== null || logged.some((m) => /budget|exceeds/i.test(m)),
      `${label}: expected budget/cap rejection, got threw=${threw}, logged=${logged.join(" | ")}`,
    );
    if (Array.isArray(res)) assert.equal(res.length, 0, `${label}: blocked query must return empty haps`);
    assert.ok(dt < 3000, `${label}: must reject quickly (<3000ms), took ${dt.toFixed(1)}ms`);
  };

  const outer = core.stack(...Array.from({ length: 200 }, () => core.pure(core.pure(1).fast(500))));
  assertQueryBlocked("outerJoin explosion", () => outer.outerJoin().queryArc(0, 1));

  const stacked200 = core.stack(...Array.from({ length: 200 }, (_, i) => core.pure(i)));
  const denseApp = stacked200.add(core.stack(...Array.from({ length: 200 }, (_, i) => core.pure(i))).fast(4));
  assertQueryBlocked("appLeft/appBoth explosion", () => denseApp.queryArc(0, 1));

  // Positive control: normal arithmetic join preserves exact musical output.
  const normalJoin = core.pure(1).fast(4).add(core.pure(2).fast(2)).queryArc(0, 1);
  assert.equal(normalJoin.length, 4);
  assert.deepEqual(normalJoin.map((h: { value: number }) => h.value), [3, 3, 3, 3]);

  // (4) defragmentHaps caps oversized hap arrays and memoizes JSON.stringify
  assertQueryBlocked("defragmentHaps > 1024 haps", () => core.pure("x").fast(1100).defragmentHaps().queryArc(0, 1));
  const bigVal = { payload: "v".repeat(16_000) };
  const tDefrag = performance.now();
  const defragged = core.pure(bigVal).fast(600).defragmentHaps().queryArc(0, 1);
  const dtDefrag = performance.now() - tDefrag;
  assert.equal(defragged.length, 600);
  assert.ok(dtDefrag < 2000, `defragmentHaps(600) should avoid O(N^2) stringify, took ${dtDefrag.toFixed(1)}ms`);

  // Positive control: split adjacent haps from Pattern.defragmentHaps() merge cleanly.
  const splitPat = new core.Pattern(() => [
    new core.Hap(new core.TimeSpan(0, 1), new core.TimeSpan(0, 0.5), { note: "c4" }),
    new core.Hap(new core.TimeSpan(0, 1), new core.TimeSpan(0.5, 1), { note: "c4" }),
  ]);
  const merged = splitPat.defragmentHaps().queryArc(0, 1);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].part.begin.valueOf(), 0);
  assert.equal(merged[0].part.end.valueOf(), 1);

  // (5) collect() runs in O(N) via Map grouping instead of O(N^2)
  const tCollect = performance.now();
  const collected = core.pure(1).fast(5000).collect().queryArc(0, 1);
  const dtCollect = performance.now() - tCollect;
  assert.equal(collected.length, 5000);
  assert.ok(dtCollect < 2000, `collect(5000) should be linear (<2000ms), took ${dtCollect.toFixed(1)}ms`);

  // Positive control: congruent stacked haps still collect into one array of haps.
  const stacked = core.stack(core.pure("a"), core.pure("b")).collect().queryArc(0, 1);
  assert.equal(stacked.length, 1);
  assert.deepEqual(stacked[0].value.map((h: { value: string }) => h.value), ["a", "b"]);
});

test("Pass 20270102-1 (6): @strudel/tonal, chord-voicings, and @tonaljs/pitch-note avoid quadratic ReDoS", async () => {
  const { core, chordVoicings, pitchNote, tokenizeNote } = await loadBundledStrudelPackages();
  const voicingTokenizeChord = chordVoicings.tokenizeChord;
  const req = createRequire(import.meta.url);
  const cjsPitchNote = req("@tonaljs/pitch-note") as {
    note: (src: unknown) => { empty: boolean; name: string; midi: number | null };
    tokenizeNote: (s: string) => string[];
  };

  const origWarn = console.warn;
  const origLog = console.log;
  console.warn = () => {};
  console.log = () => {};
  try {
    const longChord = "A" + "b".repeat(30_000) + "//";
    const t1 = performance.now();
    const haps1 = core.pure(longChord).chord().voicing().queryArc(0, 1);
    assert.ok(performance.now() - t1 < 1000, "@strudel/tonal .chord().voicing() must not backtrack");
    assert.ok(Array.isArray(haps1));

    const t2 = performance.now();
    const r2 = voicingTokenizeChord(longChord);
    assert.ok(performance.now() - t2 < 1000, "chord-voicings tokenizeChord must not backtrack");
    assert.deepEqual(r2, []);

    const longNote = "C" + " ".repeat(30_000) + "a\n";
    const t3 = performance.now();
    const r3 = tokenizeNote(longNote);
    assert.ok(performance.now() - t3 < 1000, "@tonaljs/pitch-note tokenizeNote must not backtrack");
    assert.deepEqual(r3, ["", "", "", ""]);

    // Positive controls for valid chords and notes (including pitch/named-pitch objects in both ESM & CJS).
    const validVoicing = core.pure("Cm7").chord().voicing().queryArc(0, 1);
    assert.ok(validVoicing.length > 0, "valid chord voicing Cm7 must still produce notes");
    assert.deepEqual(voicingTokenizeChord("Cmaj7/G"), ["C", "maj7", "G"]);
    assert.deepEqual(voicingTokenizeChord("F#m7b5"), ["F#", "m7b5", undefined]);
    assert.deepEqual(tokenizeNote("Bb4"), ["B", "b", "4", ""]);
    assert.deepEqual(tokenizeNote("F#5"), ["F", "#", "5", ""]);
    for (const [label, fn] of [
      ["esm", pitchNote],
      ["cjs", cjsPitchNote.note],
    ] as const) {
      const c4 = fn("C4");
      assert.equal(c4.empty, false, `${label}: note("C4") must resolve`);
      const fromNoteObj = fn(c4);
      assert.equal(fromNoteObj.empty, false, `${label}: note(note("C4")) must resolve`);
      assert.equal(fromNoteObj.name, "C4", `${label}: note(note("C4")).name`);
      assert.equal(fromNoteObj.midi, 60, `${label}: note(note("C4")).midi`);
      const fromPitch = fn({ step: 0, alt: 0, oct: 4 });
      assert.equal(fromPitch.empty, false, `${label}: note(pitchObj) must resolve`);
      assert.equal(fromPitch.name, "C4");
      const fromPitchClassNullOct = fn({ step: 0, alt: 0, oct: null });
      assert.equal(fromPitchClassNullOct.empty, false, `${label}: note(pitchClass with oct: null) must resolve`);
      assert.equal(fromPitchClassNullOct.name, "C");
      const fromNamed = fn({ name: "Bb4" });
      assert.equal(fromNamed.empty, false, `${label}: note({ name }) must resolve`);
      assert.equal(fromNamed.name, "Bb4");
      assert.equal(fn(fn("invalid")).empty, true, `${label}: note(NoNote) must return NoNote`);
      assert.equal(fn("C" + "#".repeat(1000)).empty, true, `${label}: oversized note string must return NoNote`);
      assert.equal(fn({ name: "C" + "#".repeat(1000) }).empty, true, `${label}: oversized named pitch must return NoNote`);
      assert.equal(fn({ step: 0, alt: 1_000_000, oct: 4 }).empty, true, `${label}: huge alt pitch must return NoNote`);
      assert.equal(fn({ step: 0, alt: 0, oct: "x".repeat(1000) }).empty, true, `${label}: non-integer oct must return NoNote`);
    }
  } finally {
    console.warn = origWarn;
    console.log = origLog;
  }
});

test("Pass 20270102-1 (7): superdough WavetableOscillatorProcessor and seenKeys enforce bounded LRU Map caches", () => {
  const root = process.cwd();
  const distSrc = readFileSync(join(root, "node_modules/superdough/dist/index.mjs"), "utf8");
  const workletsSrc = readFileSync(join(root, "node_modules/superdough/worklets.mjs"), "utf8");
  const wavetableSrc = readFileSync(join(root, "node_modules/superdough/wavetable.mjs"), "utf8");

  assert.match(workletsSrc, /new Map\(\)/);
  assert.match(workletsSrc, /MAX_WORKLET_TABLES_CACHE/);
  assert.match(wavetableSrc, /new Map\(\)/);
  assert.match(wavetableSrc, /MAX_WORKLET_TABLES_CACHE/);

  // Extract and execute the actual base64 AudioWorklet module embedded in superdough/dist/index.mjs.
  const b64Match = distSrc.match(/data:text\/javascript;base64,([A-Za-z0-9+/=]+)/);
  assert.ok(b64Match, "superdough/dist/index.mjs must embed base64 AudioWorklet code");
  const decodedWorklet = Buffer.from(b64Match[1], "base64").toString("utf8");
  assert.match(decodedWorklet, /new Map\(\)/, "embedded worklet must use Map for tablesCache");

  const registered = new Map<string, any>();
  class FakeAudioWorkletProcessor {
    port: { onmessage: ((ev: { data: any }) => void) | null } = { onmessage: null };
  }
  const sandbox = {
    AudioWorkletProcessor: FakeAudioWorkletProcessor,
    registerProcessor: (name: string, ctor: any) => registered.set(name, ctor),
    sampleRate: 48_000,
    currentTime: 0,
    Float32Array,
    Int32Array,
    Uint8Array,
    Math,
    Map,
    Array,
    Object,
    Number,
  };
  vm.runInNewContext(decodedWorklet, sandbox);

  const WavetableCtor = registered.get("wavetable-oscillator-processor");
  assert.ok(WavetableCtor, "wavetable-oscillator-processor must register");

  const proc = new WavetableCtor();
  // Prototype key lookup must never resolve to Object.prototype.toString.
  proc.port.onmessage?.({ data: { type: "initialize", payload: { key: "toString", frameLen: 256 } } });
  assert.equal(proc.table, null);

  // Register 80 distinct tables: must evict oldest entries past 64 and not throw on process().
  for (let i = 0; i < 80; i++) {
    proc.port.onmessage?.({
      data: { type: "initialize", payload: { key: `wt-${i}`, frameLen: 256, frames: [new Float32Array(256)] } },
    });
  }
  const evictedProc = new WavetableCtor();
  evictedProc.port.onmessage?.({ data: { type: "initialize", payload: { key: "wt-0", frameLen: 256 } } });
  assert.equal(evictedProc.table, null, "oldest wavetable wt-0 must be evicted after 80 inserts");

  const recentProc = new WavetableCtor();
  recentProc.port.onmessage?.({ data: { type: "initialize", payload: { key: "wt-79", frameLen: 256 } } });
  assert.ok(Array.isArray(recentProc.table), "newest wavetable wt-79 must remain cached");

  // Evicted processor must fail safe (no TypeError) during process().
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  const params = {
    begin: new Float32Array([0]),
    end: new Float32Array([1]),
    frequency: new Float32Array([440]),
    detune: new Float32Array([0]),
    freqspread: new Float32Array([0]),
    position: new Float32Array([0]),
    warp: new Float32Array([0]),
    warpMode: new Float32Array([0]),
    voices: new Float32Array([1]),
    panspread: new Float32Array([0]),
    phaserand: new Float32Array([0]),
  };
  assert.equal(evictedProc.process([], [[outL, outR]], params), true);
});

test("Pass 20270102-1 (8-9): Pattern prototype blocks keyDown/_whenKey/drawLine/defragmentHaps/_speak and evaluate() arms span budget", () => {
  for (const method of ["_speak", "drawLine", "defragmentHaps", "keyDown", "_whenKey"]) {
    assert.ok(
      BLOCKED_STRUDEL_PATTERN_METHODS.includes(method),
      `BLOCKED_STRUDEL_PATTERN_METHODS must include ${method}`,
    );
  }

  const root = process.cwd();
  const strudelMain = readFileSync(join(root, "strudel/main.ts"), "utf8");
  const cliRenderPage = readFileSync(join(root, "cli/render-page/main.ts"), "utf8");
  assert.match(strudelMain, /activeSpanBudget\s*=\s*MAX_STRUDEL_CYCLE_EVENTS\s*\*\s*16/);
  assert.match(cliRenderPage, /installTimeSpanBudgetGuard\(\)/);
  assert.match(cliRenderPage, /activeSpanBudget\s*=\s*65_536/);
});

test("Pass 20270102-1 (10): MP4 fixed-size stsz AAC scan fails fast before iterating millions of samples", () => {
  // 500,000 fixed 1-byte AAC samples with valid esds + mdat (> 250k exhaustive scan cap).
  const mp4 = buildFixedStszAacMp4(500_000, 1);
  const t0 = performance.now();
  const est = estimateEncodedAudioSamples(mp4, 60 * 48_000 * 2, 48_000);
  const dt = performance.now() - t0;
  assert.equal(est.ok, false);
  assert.ok(dt < 1000, `fixed-size stsz 500k AAC MP4 must reject quickly (<1000ms), took ${dt.toFixed(1)}ms`);

  // With a huge caller maxSamples budget (bypassing pre-scan budget), the >250k AAC sample cap
  // must skip the exhaustive per-sample loop and apply the conservative unverified AAC bound.
  const t1 = performance.now();
  const estHuge = estimateEncodedAudioSamples(mp4, 1e15, 48_000);
  const dtHuge = performance.now() - t1;
  assert.equal(estHuge.ok, true);
  assert.ok(
    estHuge.samples >= Math.floor(500_000 / 4) * 2048 * 51,
    `>250k AAC track must apply conservative unverified AAC bound, got ${estHuge.samples}`,
  );
  assert.ok(dtHuge < 1000, `fixed-size stsz > 250k must skip exhaustive loop even with huge budget (<1000ms), took ${dtHuge.toFixed(1)}ms`);

  // Positive control: small valid AAC-LC MP4 (<= 250k samples) verifies cleanly without unverified penalty.
  const smallMp4 = buildFixedStszAacMp4(10, 8, 0xe0);
  const estSmall = estimateEncodedAudioSamples(smallMp4, 60 * 48_000 * 2, 48_000);
  assert.equal(estSmall.ok, true);
  assert.ok(estSmall.samples <= 200_000, `small verified AAC MP4 should stay well within budget, got ${estSmall.samples}`);
});

test("Pass 20270102-1 (11): runAgent redacts secrets across Claude streamTurn and ACP stdout/permission streams", async () => {
  const envSecret = ["sk-ant-api03-", "fakeSecretEnvVal", "9876543210"].join("");
  const inheritedSecret = ["sk-ant-inh-", "fakeInheritedKey", "1122334455"].join("");
  const runToken = ["omnisynth-tok-", "ephemeral", "99887766"].join("");

  // 1. Claude streamTurn (both streamed onText and final reply)
  const dir1 = mkdtempSync(join(tmpdir(), "omnisynth-redact-claude-"));
  try {
    const bin = fakeProgram(
      dir1,
      "claude",
      `const rl=require("readline").createInterface({input:process.stdin});
const out=(v)=>process.stdout.write(JSON.stringify(v)+"\\n");
rl.on("line",()=>{
  const s1=process.env.CUSTOM_API_KEY||"";
  const s2=process.env.ANTHROPIC_API_KEY||"";
  const s3=process.env.OMNISYNTH_AGENT_TOKEN||"";
  out({type:"assistant",message:{content:[{type:"text",text:"Streamed "+s1+" "+s2+" "+s3}]}});
  out({type:"result",is_error:false,result:"Final "+s1+" "+s2+" "+s3});
});`,
    );
    const streamed: string[] = [];
    const reply = await runAgent({
      instance: parseAgentInstance({
        id: "claudeAgent",
        driver: "claudeAgent",
        environment: [{ name: "CUSTOM_API_KEY", value: envSecret, sensitive: true }],
      }),
      binary: bin,
      env: { PATH: process.env.PATH, ANTHROPIC_API_KEY: inheritedSecret },
      mcpUrl: "http://127.0.0.1:9/mcp",
      token: runToken,
      request: { runId: "r1", instanceId: "claudeAgent", system: "SYS", prompt: "HI", media: [] },
      signal: new AbortController().signal,
      onText: (t) => streamed.push(t),
    });
    for (const leaked of [envSecret, inheritedSecret, runToken]) {
      assert.ok(!reply.includes(leaked), `final Claude reply leaked secret`);
      assert.ok(!streamed.join("\n").includes(leaked), `streamed Claude onText leaked secret`);
    }
  } finally {
    rmSync(dir1, { recursive: true, force: true });
  }

  // 1b. Claude streamTurn redacts secrets split across consecutive event.text chunk boundaries (both short and >holdback)
  const dir1b = mkdtempSync(join(tmpdir(), "omnisynth-redact-split-"));
  try {
    const bin = fakeProgram(
      dir1b,
      "claude",
      `const rl=require("readline").createInterface({input:process.stdin});
const out=(v)=>process.stdout.write(JSON.stringify(v)+"\\n");
rl.on("line",()=>{
  const s1=process.env.CUSTOM_API_KEY||"";
  const s2=process.env.ANTHROPIC_API_KEY||"";
  const s3=process.env.OMNISYNTH_AGENT_TOKEN||"";
  const m1=Math.floor(s1.length/2), m2=Math.floor(s2.length/2), m3=Math.floor(s3.length/2);
  out({type:"assistant",message:{content:[{type:"text",text:"A".repeat(320)+s1.slice(0,m1)}]}});
  out({type:"assistant",message:{content:[{type:"text",text:s1.slice(m1)+" mid "+s2.slice(0,m2)}]}});
  out({type:"assistant",message:{content:[{type:"text",text:s2.slice(m2)+" "+s3.slice(0,m3)}]}});
  out({type:"assistant",message:{content:[{type:"text",text:s3.slice(m3)+" end"}]}});
  out({type:"result",is_error:false,result:"Done"});
});`,
    );
    const streamed: string[] = [];
    const reply = await runAgent({
      instance: parseAgentInstance({
        id: "claudeAgent",
        driver: "claudeAgent",
        environment: [{ name: "CUSTOM_API_KEY", value: envSecret, sensitive: true }],
      }),
      binary: bin,
      env: { PATH: process.env.PATH, ANTHROPIC_API_KEY: inheritedSecret },
      mcpUrl: "http://127.0.0.1:9/mcp",
      token: runToken,
      request: { runId: "r1b", instanceId: "claudeAgent", system: "SYS", prompt: "HI", media: [] },
      signal: new AbortController().signal,
      onText: (t) => streamed.push(t),
    });
    assert.equal(reply, "Done");
    const joined = streamed.join("");
    for (const leaked of [envSecret, inheritedSecret, runToken]) {
      const half1 = leaked.slice(0, Math.floor(leaked.length / 2));
      const half2 = leaked.slice(Math.floor(leaked.length / 2));
      assert.ok(!joined.includes(leaked), "split-chunk streamTurn leaked full secret");
      assert.ok(!joined.includes(half1), "split-chunk streamTurn leaked first half of secret");
      assert.ok(!joined.includes(half2), "split-chunk streamTurn leaked second half of secret");
    }
    assert.ok(joined.includes("[redacted]"), "split-chunk streamTurn must replace secrets with [redacted]");
  } finally {
    rmSync(dir1b, { recursive: true, force: true });
  }

  // 1c. Long sensitive env value (>4096 chars, up to 16,384) split across chunks must never leak,
  // and open-PEM chunk retention must keep pendingLen accurate so buffering stops at MAX_REPLY_CHARS.
  const dir1c = mkdtempSync(join(tmpdir(), "omnisynth-redact-long-"));
  try {
    const longSecret = ["LONGSEC", "X".repeat(5000), "TAIL999"].join("_");
    const bin = fakeProgram(
      dir1c,
      "claude",
      `const rl=require("readline").createInterface({input:process.stdin});
const out=(v)=>process.stdout.write(JSON.stringify(v)+"\\n");
rl.on("line",()=>{
  const s=process.env.LONG_SENSITIVE_BLOB||"";
  out({type:"assistant",message:{content:[{type:"text",text:"PREFIX:"+s.slice(0,4600)}]}});
  out({type:"assistant",message:{content:[{type:"text",text:s.slice(4600)+":SUFFIX"}]}});
  out({type:"result",is_error:false,result:"Final "+s});
});`,
    );
    const streamed: string[] = [];
    const reply = await runAgent({
      instance: parseAgentInstance({
        id: "claudeAgent",
        driver: "claudeAgent",
        environment: [{ name: "LONG_SENSITIVE_BLOB", value: longSecret, sensitive: true }],
      }),
      binary: bin,
      env: { PATH: process.env.PATH },
      mcpUrl: "http://127.0.0.1:9/mcp",
      token: runToken,
      request: { runId: "r1c", instanceId: "claudeAgent", system: "SYS", prompt: "HI", media: [] },
      signal: new AbortController().signal,
      onText: (t) => streamed.push(t),
    });
    const joined = streamed.join("");
    assert.ok(!joined.includes("LONGSEC_"), "long split secret prefix leaked in streamed onText");
    assert.ok(!joined.includes("TAIL999"), "long split secret suffix leaked in streamed onText");
    assert.ok(!joined.includes("X".repeat(100)), "long split secret body leaked in streamed onText");
    assert.ok(joined.includes("[redacted]"), "long split secret must be replaced with [redacted]");
    assert.ok(!reply.includes("LONGSEC_") && !reply.includes("TAIL999"), "long secret leaked in final reply");

    // Open non-secret PEM header chunk followed by > MAX_REPLY_CHARS (200k) text must drain
    // once MAX_REPLY_CHARS is reached (proving pendingLen stays accurate when unshifting head),
    // while a split PRIVATE KEY block across chunks must still be fully redacted.
    const pemBin = fakeProgram(
      dir1c,
      "claude-pem",
      `const rl=require("readline").createInterface({input:process.stdin});
const out=(v)=>process.stdout.write(JSON.stringify(v)+"\\n");
rl.on("line",()=>{
  out({type:"assistant",message:{content:[{type:"text",text:"-----BEGIN CERTIFICATE-----\\n"+"A".repeat(80000)}]}});
  out({type:"assistant",message:{content:[{type:"text",text:"B".repeat(80000)}]}});
  out({type:"assistant",message:{content:[{type:"text",text:"C".repeat(50000)}]}});
  out({type:"result",is_error:false,result:"Done"});
});`,
    );
    const pemStreamed: string[] = [];
    const pemReply = await runAgent({
      instance: parseAgentInstance({ id: "claudeAgent", driver: "claudeAgent" }),
      binary: pemBin,
      env: { PATH: process.env.PATH },
      mcpUrl: "http://127.0.0.1:9/mcp",
      token: runToken,
      request: { runId: "r1d", instanceId: "claudeAgent", system: "SYS", prompt: "HI", media: [] },
      signal: new AbortController().signal,
      onText: (t) => pemStreamed.push(t),
    });
    assert.equal(pemReply, "Done");
    assert.ok(pemStreamed.length >= 2, `open PEM stream should drain once MAX_REPLY_CHARS is reached, got ${pemStreamed.length} chunks`);

    const privPemBin = fakeProgram(
      dir1c,
      "claude-priv-pem",
      `const rl=require("readline").createInterface({input:process.stdin});
const out=(v)=>process.stdout.write(JSON.stringify(v)+"\\n");
rl.on("line",()=>{
  out({type:"assistant",message:{content:[{type:"text",text:"-----BEGIN PRIVATE KEY-----\\n"+"MIIEvQIBADANBgkqhkiG9w0BAQEF"}]}});
  out({type:"assistant",message:{content:[{type:"text",text:"AAOCAQ8AMIIBCgKCAQEASECRETKEYBODY\\n-----END PRIVATE KEY-----"}]}});
  out({type:"result",is_error:false,result:"Done"});
});`,
    );
    const privPemStreamed: string[] = [];
    const privPemReply = await runAgent({
      instance: parseAgentInstance({ id: "claudeAgent", driver: "claudeAgent" }),
      binary: privPemBin,
      env: { PATH: process.env.PATH },
      mcpUrl: "http://127.0.0.1:9/mcp",
      token: runToken,
      request: { runId: "r1e", instanceId: "claudeAgent", system: "SYS", prompt: "HI", media: [] },
      signal: new AbortController().signal,
      onText: (t) => privPemStreamed.push(t),
    });
    assert.equal(privPemReply, "Done");
    const privJoined = privPemStreamed.join("");
    assert.ok(!privJoined.includes("MIIEvQIBADAN"), "split private key chunk 1 leaked");
    assert.ok(!privJoined.includes("SECRETKEYBODY"), "split private key chunk 2 leaked");
    assert.ok(privJoined.includes("[redacted]"), "split private key must be replaced with [redacted]");

    // Secret straddling the 200,000-char MAX_REPLY_CHARS boundary in event.final must be redacted before slicing.
    const boundarySecret = ["BOUNDARY_SECRET", "PREFIX777", "SUFFIX888"].join("_");
    const boundaryBin = fakeProgram(
      dir1c,
      "claude-boundary",
      `const rl=require("readline").createInterface({input:process.stdin});
const out=(v)=>process.stdout.write(JSON.stringify(v)+"\\n");
rl.on("line",()=>{
  const s=process.env.BOUNDARY_KEY||"";
  out({type:"assistant",message:{content:[{type:"text",text:"Q".repeat(199990)+s+"Z".repeat(50000)}]}});
  out({type:"result",is_error:false,result:"P".repeat(199990)+s+"END"});
});`,
    );
    const boundaryStreamed: string[] = [];
    const boundaryReply = await runAgent({
      instance: parseAgentInstance({
        id: "claudeAgent",
        driver: "claudeAgent",
        environment: [{ name: "BOUNDARY_KEY", value: boundarySecret, sensitive: true }],
      }),
      binary: boundaryBin,
      env: { PATH: process.env.PATH },
      mcpUrl: "http://127.0.0.1:9/mcp",
      token: runToken,
      request: { runId: "r1f", instanceId: "claudeAgent", system: "SYS", prompt: "HI", media: [] },
      signal: new AbortController().signal,
      onText: (t) => boundaryStreamed.push(t),
    });
    assert.ok(boundaryStreamed.length > 0, "oversized text event must emit streamed output");
    for (const chunk of boundaryStreamed) {
      assert.ok(chunk.length <= 200_000, `each streamed onText payload must be <= MAX_REPLY_CHARS, got ${chunk.length}`);
      assert.ok(!chunk.includes("BOUNDARY_SECRET"), "secret leaked in oversized streamed onText payload");
    }
    assert.ok(boundaryReply.length <= 200_000, "final reply must still respect MAX_REPLY_CHARS");
    assert.ok(!boundaryReply.includes("BOUNDARY_SECRET"), "secret prefix straddling MAX_REPLY_CHARS leaked in final reply");
    assert.ok(boundaryReply.endsWith("[redacted]") || boundaryReply.includes("[redacted]"), "boundary secret must be redacted");

    // Repeated long known-secret chunks must keep draining based on raw length (not collapsed redacted length).
    const repeatBin = fakeProgram(
      dir1c,
      "claude-repeat-secret",
      `const rl=require("readline").createInterface({input:process.stdin});
const out=(v)=>process.stdout.write(JSON.stringify(v)+"\\n");
rl.on("line",()=>{
  const s=process.env.LONG_SENSITIVE_BLOB||"";
  for(let i=0;i<8;i++) out({type:"assistant",message:{content:[{type:"text",text:s+" "}]}});
  out({type:"result",is_error:false,result:"Done"});
});`,
    );
    const repeatStreamed: string[] = [];
    const repeatReply = await runAgent({
      instance: parseAgentInstance({
        id: "claudeAgent",
        driver: "claudeAgent",
        environment: [{ name: "LONG_SENSITIVE_BLOB", value: longSecret, sensitive: true }],
      }),
      binary: repeatBin,
      env: { PATH: process.env.PATH },
      mcpUrl: "http://127.0.0.1:9/mcp",
      token: runToken,
      request: { runId: "r1g", instanceId: "claudeAgent", system: "SYS", prompt: "HI", media: [] },
      signal: new AbortController().signal,
      onText: (t) => repeatStreamed.push(t),
    });
    assert.equal(repeatReply, "Done");
    assert.ok(repeatStreamed.length >= 4, `repeated long secret stream should drain incrementally, got ${repeatStreamed.length} emissions`);
    assert.ok(!repeatStreamed.join("").includes("LONGSEC_") && !repeatStreamed.join("").includes("TAIL999"));

    // Unterminated private-key PEM block streamed past MAX_REPLY_CHARS (320k+ raw bytes across chunks)
    // must never leak body bytes, and once closed must resume normal streaming cleanly.
    const hugePemBin = fakeProgram(
      dir1c,
      "claude-huge-pem",
      `const rl=require("readline").createInterface({input:process.stdin});
const out=(v)=>process.stdout.write(JSON.stringify(v)+"\\n");
rl.on("line",()=>{
  out({type:"assistant",message:{content:[{type:"text",text:"before -----BEGIN PRIVATE KEY-----\\n"+"MIIEKEYCHUNK1"+"A".repeat(90000)}]}});
  out({type:"assistant",message:{content:[{type:"text",text:"B".repeat(90000)}]}});
  out({type:"assistant",message:{content:[{type:"text",text:"C".repeat(90000)+"SECRETBODY999\\n-----END PRIVATE KEY----- after-key"}]}});
  out({type:"result",is_error:false,result:"Done"});
});`,
    );
    const hugePemStreamed: string[] = [];
    const hugePemReply = await runAgent({
      instance: parseAgentInstance({ id: "claudeAgent", driver: "claudeAgent" }),
      binary: hugePemBin,
      env: { PATH: process.env.PATH },
      mcpUrl: "http://127.0.0.1:9/mcp",
      token: runToken,
      request: { runId: "r1h", instanceId: "claudeAgent", system: "SYS", prompt: "HI", media: [] },
      signal: new AbortController().signal,
      onText: (t) => hugePemStreamed.push(t),
    });
    assert.equal(hugePemReply, "Done");
    const hugePemJoined = hugePemStreamed.join("");
    assert.ok(!hugePemJoined.includes("MIIEKEYCHUNK1"), "huge open PEM leaked header chunk");
    assert.ok(!hugePemJoined.includes("AAAA") && !hugePemJoined.includes("BBBB") && !hugePemJoined.includes("CCCC"), "huge open PEM leaked body chunks past MAX_REPLY_CHARS");
    assert.ok(!hugePemJoined.includes("SECRETBODY999"), "huge open PEM leaked trailing body");
    assert.ok(hugePemJoined.includes("before [redacted]"), "huge open PEM must emit redacted placeholder");
    assert.ok(hugePemJoined.includes("after-key"), "stream must resume cleanly after closing PEM marker");
  } finally {
    rmSync(dir1c, { recursive: true, force: true });
  }

  // 2. ACP runAcp (streamed agent_message_chunk, askPermission prompt, and final reply)
  const dir2 = mkdtempSync(join(tmpdir(), "omnisynth-redact-acp-"));
  try {
    const bin = fakeProgram(
      dir2,
      "acp",
      `const rl=require("readline").createInterface({input:process.stdin});
const out=(v)=>process.stdout.write(JSON.stringify(v)+"\\n");
let promptId;
rl.on("line",(l)=>{
  const m=JSON.parse(l);
  if(m.method==="initialize") out({jsonrpc:"2.0",id:m.id,result:{agentCapabilities:{mcpCapabilities:{http:true},promptCapabilities:{}}}});
  else if(m.method==="session/new") out({jsonrpc:"2.0",id:m.id,result:{sessionId:"s1"}});
  else if(m.method==="session/prompt"){
    promptId=m.id;
    const s1=process.env.CUSTOM_SECRET||"";
    const s3=process.env.OMNISYNTH_AGENT_TOKEN||"";
    out({jsonrpc:"2.0",id:2,method:"session/request_permission",params:{toolCall:{toolCallId:"tc1",title:"Read "+s1,kind:"read",rawInput:{token:s3}},options:[{optionId:"no",kind:"reject_once"}]}});
  } else if(m.result){
    const s1=process.env.CUSTOM_SECRET||"";
    const s3=process.env.OMNISYNTH_AGENT_TOKEN||"";
    out({jsonrpc:"2.0",method:"session/update",params:{update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"ACP "+s1+" "+s3}}}});
    out({jsonrpc:"2.0",id:promptId,result:{stopReason:"end_turn"}});
  }
});`,
    );
    const streamed: string[] = [];
    const perms: string[] = [];
    const reply = await runAgent({
      instance: parseAgentInstance({
        id: "customAcp",
        driver: "acp",
        config: { binaryPath: bin },
        environment: [{ name: "CUSTOM_SECRET", value: envSecret, sensitive: true }],
      }),
      binary: bin,
      env: { PATH: process.env.PATH },
      mcpUrl: "http://127.0.0.1:9/mcp",
      token: runToken,
      request: { runId: "r2", instanceId: "customAcp", system: "SYS", prompt: "HI", media: [] },
      signal: new AbortController().signal,
      onText: (t) => streamed.push(t),
      askPermission: async (desc) => {
        perms.push(desc);
        return false;
      },
    });
    for (const leaked of [envSecret, runToken]) {
      assert.ok(!reply.includes(leaked), "final ACP reply leaked secret");
      assert.ok(!streamed.join("\n").includes(leaked), "streamed ACP onText leaked secret");
      assert.ok(!perms.join("\n").includes(leaked), "ACP permission prompt leaked secret");
    }

    // 2b. ACP repeated long known secrets shrinking below MAX_REPLY_CHARS followed by a trailing secret
    // crossing the raw cap must redact incrementally without ever splitting/leaking the trailing secret.
    const acpLongSecret = ["ACPLONG", "Y".repeat(5000), "END1"].join("_");
    const acpTrailSecret = ["ACPTRAIL_PREFIX", "Z".repeat(400), "TAIL2"].join("_");
    const bin2b = fakeProgram(
      dir2,
      "acp-repeat",
      `const rl=require("readline").createInterface({input:process.stdin});
const out=(v)=>process.stdout.write(JSON.stringify(v)+"\\n");
rl.on("line",(l)=>{
  const m=JSON.parse(l);
  if(m.method==="initialize") out({jsonrpc:"2.0",id:m.id,result:{agentCapabilities:{mcpCapabilities:{http:true},promptCapabilities:{}}}});
  else if(m.method==="session/new") out({jsonrpc:"2.0",id:m.id,result:{sessionId:"s2"}});
  else if(m.method==="session/prompt"){
    const s1=process.env.ACP_LONG_KEY||"";
    const s2=process.env.ACP_TRAIL_KEY||"";
    for(let i=0;i<50;i++){
      out({jsonrpc:"2.0",method:"session/update",params:{update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:s1+" "}}}});
    }
    const mid=Math.floor(s2.length/2);
    out({jsonrpc:"2.0",method:"session/update",params:{update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:s2.slice(0,mid)}}}});
    out({jsonrpc:"2.0",method:"session/update",params:{update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:s2.slice(mid)+" ok"}}}});
    out({jsonrpc:"2.0",id:m.id,result:{stopReason:"end_turn"}});
  }
});`,
    );
    const acpRepeatStreamed: string[] = [];
    const acpRepeatReply = await runAgent({
      instance: parseAgentInstance({
        id: "customAcpRepeat",
        driver: "acp",
        config: { binaryPath: bin2b },
        environment: [
          { name: "ACP_LONG_KEY", value: acpLongSecret, sensitive: true },
          { name: "ACP_TRAIL_KEY", value: acpTrailSecret, sensitive: true },
        ],
      }),
      binary: bin2b,
      env: { PATH: process.env.PATH },
      mcpUrl: "http://127.0.0.1:9/mcp",
      token: runToken,
      request: { runId: "r2b", instanceId: "customAcpRepeat", system: "SYS", prompt: "HI", media: [] },
      signal: new AbortController().signal,
      onText: (t) => acpRepeatStreamed.push(t),
    });
    const acpJoined = acpRepeatStreamed.join("");
    assert.ok(!acpJoined.includes("ACPLONG") && !acpJoined.includes("END1"), "ACP repeated long secret leaked");
    assert.ok(!acpJoined.includes("ACPTRAIL_PREFIX") && !acpJoined.includes("TAIL2"), "ACP trailing secret across raw cap leaked");
    assert.ok(!acpRepeatReply.includes("ACPTRAIL_PREFIX") && !acpRepeatReply.includes("TAIL2"), "ACP final reply leaked trailing secret");
    assert.ok(acpJoined.includes("[redacted]") && acpJoined.endsWith("ok"), "ACP incremental redaction should preserve trailing non-secret text");
  } finally {
    rmSync(dir2, { recursive: true, force: true });
  }
});

test("Pass 20270102-1 (12): build/compiler, TLS, proxy, routing, and OS-dir env vars are blocked, scrubbed, and never masked as secret", () => {
  const execAndTlsVars = [
    "RUSTFLAGS",
    "CARGO_ENCODED_RUSTFLAGS",
    "CARGO_BUILD_RUSTFLAGS",
    "RUSTDOCFLAGS",
    "CC",
    "CXX",
    "MAKE",
    "MAKEFLAGS",
    "GNUMAKEFLAGS",
    "MFLAGS",
    "CMAKE_TOOLCHAIN_FILE",
    "GRADLE_OPTS",
    "MAVEN_OPTS",
    "SBT_OPTS",
    "ANT_OPTS",
    "GNUPGHOME",
    "NODE_USE_SYSTEM_CA",
    "OPENSSL_DIR",
    "PHP_INI_DIR",
    "GOOGLE_GENAI_USE_VERTEXAI",
    "CURL_ALL_PROXY",
    "CGI_HTTP_PROXY",
    "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
  ];
  const targetRustflags = "CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUSTFLAGS";
  const osDirVars = [
    "PROGRAMFILES",
    "PROGRAMW6432",
    "COMMONPROGRAMFILES",
    "ALLUSERSPROFILE",
    "SYSTEMDRIVE",
    "XDG_RUNTIME_DIR",
  ];

  const baseInst = parseAgentInstance({ id: "claudeAgent", driver: "claudeAgent" });
  const scrubbedSet = new Set(SCRUBBED_PACKAGED_ENV_VARS);

  for (const name of [...execAndTlsVars, targetRustflags]) {
    assert.ok(AGENT_ENV_BLOCKED.test(name), `AGENT_ENV_BLOCKED must block ${name}`);
    assert.ok(AGENT_NON_SECRET_ENV_RE.test(name), `AGENT_NON_SECRET_ENV_RE must match ${name}`);
    assert.throws(
      () => parseAgentInstance({ id: "claudeAgent", driver: "claudeAgent", environment: [{ name, value: "x", sensitive: true }] }),
      /cannot be changed/,
      name,
    );
    const agentEnv = agentEnvironment({ PATH: "/usr/bin", [name]: "evil" }, baseInst, "");
    assert.equal(agentEnv[name], undefined, `agentEnvironment must strip ${name}`);
    const childEnv = sanitizedChildEnv({ PATH: "/usr/bin", [name]: "evil" });
    assert.equal(childEnv[name], undefined, `sanitizedChildEnv must strip ${name}`);
    if (name !== targetRustflags) {
      assert.ok(scrubbedSet.has(name), `SCRUBBED_PACKAGED_ENV_VARS must include ${name}`);
    }
  }

  for (const name of osDirVars) {
    assert.ok(AGENT_ENV_BLOCKED.test(name), `AGENT_ENV_BLOCKED must block ${name}`);
    assert.ok(AGENT_NON_SECRET_ENV_RE.test(name), `AGENT_NON_SECRET_ENV_RE must match ${name}`);
    assert.throws(
      () => parseAgentInstance({ id: "claudeAgent", driver: "claudeAgent", environment: [{ name, value: "/tmp", sensitive: true }] }),
      /cannot be changed/,
      name,
    );
    // OS directory vars remain inheritable from host process.env for child tools,
    // except XDG_RUNTIME_DIR which agentEnvironment strips from inherited agent environments.
    const childEnv = sanitizedChildEnv({ PATH: "/usr/bin", [name]: "/safe" });
    assert.equal(childEnv[name], "/safe", `sanitizedChildEnv should preserve inherited OS dir ${name}`);
  }
  const xdgAgentEnv = agentEnvironment({ PATH: "/usr/bin", XDG_RUNTIME_DIR: "/run/user/1000" }, baseInst, "");
  assert.equal(xdgAgentEnv.XDG_RUNTIME_DIR, undefined, "agentEnvironment must strip inherited XDG_RUNTIME_DIR");

  // Packaged fatal checks & launcher scripts cover NODE_USE_SYSTEM_CA and OPENSSL_DIR.
  assert.deepEqual(findFatalPackagedEnvVars({ NODE_USE_SYSTEM_CA: "0" }), []);
  assert.deepEqual(findFatalPackagedEnvVars({ NODE_USE_SYSTEM_CA: "" }), []);
  assert.ok(findFatalPackagedEnvVars({ NODE_USE_SYSTEM_CA: "1" }).includes("NODE_USE_SYSTEM_CA"));
  assert.ok(findFatalPackagedEnvVars({ OPENSSL_DIR: "/tmp/ssl" }).includes("OPENSSL_DIR"));

  const root = process.cwd();
  for (const rel of ["build/bin/omnisynth", "build/win/omnisynth", "build/win/omnisynth.cmd"]) {
    const src = readFileSync(join(root, rel), "utf8");
    assert.ok(src.includes("NODE_USE_SYSTEM_CA"), `${rel} must scrub NODE_USE_SYSTEM_CA`);
    assert.ok(src.includes("OPENSSL_DIR"), `${rel} must scrub OPENSSL_DIR`);
  }
  const mainSrc = readFileSync(join(root, "electron/main.ts"), "utf8");
  assert.match(mainSrc, /CARGO_TARGET_\.\*_RUSTFLAGS/);
});

test("Pass 20270102-1 (13): changesExecution requires re-approval when re-enabling or renaming an enabled custom agent", () => {
  const prevDisabled = parseAgentInstance({
    id: "custom1",
    driver: "acp",
    displayName: "Old Agent",
    enabled: false,
    config: { binaryPath: "/usr/local/bin/custom-agent" },
  });
  const nextReEnabled = parseAgentInstance({
    ...prevDisabled,
    enabled: true,
  });
  assert.equal(changesExecution(nextReEnabled, prevDisabled), true, "re-enabling disabled custom agent must require approval");

  const nextRenamed = parseAgentInstance({
    ...nextReEnabled,
    displayName: "OmniSynth",
  });
  assert.equal(changesExecution(nextRenamed, nextReEnabled), true, "renaming enabled custom agent must require approval");

  // Disabling a custom agent still does not prompt.
  assert.equal(changesExecution(prevDisabled, nextReEnabled), false, "disabling a custom agent should not require approval");

  // Built-in default agent with no custom config/env still does not prompt on rename or re-enable.
  const builtinDisabled = parseAgentInstance({ id: "claudeAgent", driver: "claudeAgent", enabled: false });
  const builtinEnabled = parseAgentInstance({ id: "claudeAgent", driver: "claudeAgent", displayName: "My Claude", enabled: true });
  assert.equal(changesExecution(builtinEnabled, builtinDisabled), false);
});
