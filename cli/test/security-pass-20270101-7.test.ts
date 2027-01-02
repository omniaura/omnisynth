import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import { explainFailure } from "../../electron/agent-runner.ts";
import { redactSecrets } from "../../shared/redact.ts";
import { BLOCKED_STRUDEL_GLOBALS } from "../../shared/strudel-sandbox.ts";

let bundledStrudelPromise: Promise<any> | null = null;
function loadBundledStrudel() {
  if (!bundledStrudelPromise) {
    bundledStrudelPromise = buildBundledStrudel();
  }
  return bundledStrudelPromise;
}

async function buildBundledStrudel() {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-pass112-"));
  const outFile = join(dir, "bundle.mjs");
  try {
    await esbuild.build({
      stdin: {
        contents: `
          export * as core from "@strudel/core";
          export * as mini from "@strudel/mini";
          export * as tonal from "@strudel/tonal";
          export * as webaudio from "@strudel/webaudio";
          export * as superdough from "superdough";
          export * as soundfonts from "@strudel/soundfonts";
          export * as web from "@strudel/web/web.mjs";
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

function assertBlockedQuickly(label: string, fn: () => unknown): void {
  const origErr = console.error;
  const logged: string[] = [];
  console.error = (...args: unknown[]) => {
    logged.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "));
  };
  const t0 = performance.now();
  let threw: string | null = null;
  try {
    fn();
  } catch (err) {
    threw = err instanceof Error ? err.message : String(err);
  } finally {
    console.error = origErr;
  }
  const dt = performance.now() - t0;
  assert.ok(threw !== null || logged.length > 0, `${label}: expected throw or logged query error`);
  assert.ok(dt < 250, `${label}: expected fast rejection (<250ms), took ${dt.toFixed(1)}ms`);
}

test("Pass 112 (1): @strudel/tonal dist/index.mjs and @strudel/web Vite alias enforce scaleOffset and scale-cache bounds", async () => {
  const root = process.cwd();
  const viteStrudel = readFileSync(join(root, "vite.strudel.config.ts"), "utf8");
  const viteMain = readFileSync(join(root, "vite.config.ts"), "utf8");
  assert.match(viteStrudel, /"@strudel\/web"\s*:\s*resolve\(__dirname,\s*"node_modules\/@strudel\/web\/web\.mjs"\)/);
  assert.match(viteMain, /"@strudel\/web"\s*:\s*resolve\(__dirname,\s*"node_modules\/@strudel\/web\/web\.mjs"\)/);

  const tonalDist = readFileSync(join(root, "node_modules/@strudel/tonal/dist/index.mjs"), "utf8");
  assert.ok(tonalDist.includes("MAX_SCALE_OFFSET_STEPS"), "@strudel/tonal/dist/index.mjs must include MAX_SCALE_OFFSET_STEPS");

  const { core, tonal, web } = await loadBundledStrudel();
  assertBlockedQuickly("tonal scaleTranspose(Infinity)", () =>
    core.note("c3").scale("c:major").scaleTranspose(Infinity).queryArc(0, 1),
  );
  assertBlockedQuickly("web.mjs scaleTranspose(50_000_000)", () =>
    web.note("c3").scale("c:major").scaleTranspose(50_000_000).queryArc(0, 1),
  );
  assertBlockedQuickly("tonal oversized scale name", () =>
    core.note("c3").scale(`c:${"major".repeat(40)}`).scaleTranspose(1).queryArc(0, 1),
  );

  // Legitimate scale transposition continues to work and resetVoicings clears caches without throwing.
  const valid = core.note("c3").scale("c:major").scaleTranspose(2).queryArc(0, 1);
  assert.equal(valid.length, 1);
  assert.equal(valid[0].value.note, "E3");
  assert.doesNotThrow(() => tonal.resetVoicings());
});

test("Pass 112 (2): @strudel/core combinators and @strudel/mini operators enforce linear plyWith and bounded counts (including cycle-1 slowcat)", async () => {
  const { core, mini } = await loadBundledStrudel();

  assertBlockedQuickly("core plyWith(30000)", () => core.s("bd").plyWith(30000, (x: unknown) => x).queryArc(0, 1 / 32));
  assertBlockedQuickly("core slowcat(1, 50000000) euclid on cycle 1", () =>
    core.s("bd").euclid(core.slowcat(1, 50_000_000), core.slowcat(4, 50_000_000)).queryArc(1, 2),
  );
  assertBlockedQuickly("core euclidish(1, 50000000)", () => core.s("bd").euclidish(1, 50_000_000, 0.5).queryArc(0, 1));
  assertBlockedQuickly("core echoWith(50000)", () => core.s("bd").echoWith(50000, 0.1, (x: unknown) => x).queryArc(0, 1));
  assertBlockedQuickly("core plyForEach(50000)", () => core.s("bd").plyForEach(50000, (x: unknown) => x).queryArc(0, 1));
  assertBlockedQuickly("core applyN(50000)", () => core.s("bd").applyN(50000, (x: unknown) => x).queryArc(0, 1));
  assertBlockedQuickly("core iter(50000)", () => core.s("bd").iter(50000).queryArc(0, 1));
  assertBlockedQuickly("core iterBack(50000)", () => core.s("bd").iterBack(50000).queryArc(0, 1));
  assertBlockedQuickly("core chunk(50000)", () => core.s("bd").chunk(50000, (x: unknown) => x).queryArc(0, 1));
  assertBlockedQuickly("core chunkInto(50000)", () => core.s("bd").chunkInto(50000, (x: unknown) => x).queryArc(0, 1));
  assertBlockedQuickly("core every(50000)", () => core.s("bd").every(50000, (x: unknown) => x).queryArc(0, 1));
  assertBlockedQuickly("core lastOf(50000)", () => core.s("bd").lastOf(50000, (x: unknown) => x).queryArc(0, 1));
  assertBlockedQuickly("core chop(50000)", () => core.s("bd").chop(50000).queryArc(0, 1));
  assertBlockedQuickly("core striate(50000)", () => core.s("bd").striate(50000).queryArc(0, 1));
  assertBlockedQuickly("core shuffle(50000)", () => core.s("bd").shuffle(50000).queryArc(0, 1));
  assertBlockedQuickly("core scramble(50000)", () => core.s("bd").scramble(50000).queryArc(0, 1));
  assertBlockedQuickly("core binaryNL(1, 50000)", () => core.binaryNL(1, 50000).queryArc(0, 1));
  assertBlockedQuickly("core randL(50000)", () => core.randL(50000).queryArc(0, 1));
  assertBlockedQuickly("core listRange(0, 50000)", () => core.listRange(0, 50000));
  assertBlockedQuickly("mini range <0 0>..<1 10000000> on cycle 1", () =>
    mini.mini("<0 0>..<1 10000000>").queryArc(1, 2),
  );
  assertBlockedQuickly("mini replicate bd!5000000", () => mini.mini("bd!5000000").queryArc(0, 1));

  // Verify normal musical patterns continue to work cleanly and plyWith stays linear.
  const t0 = performance.now();
  const plyHaps = core.s("bd").plyWith(64, (x: unknown) => x).queryArc(0, 1);
  assert.equal(plyHaps.length, 64);
  assert.ok(performance.now() - t0 < 250, "plyWith(64) must execute linearly");
  assert.equal(core.s("bd").euclid(3, 8).queryArc(0, 1).length, 3);
  assert.equal(mini.mini("<0>..<3>").queryArc(0, 1).length, 4);
  assert.equal(mini.mini("bd!4").queryArc(0, 1).length, 4);
});

test("Pass 112 (3): @tonaljs/pitch-interval (5.0.2 & 6.1.2) and @tonaljs/pitch-note (5.0.3 & 6.1.2) reject overlong strings and bound caches", async () => {
  const root = process.cwd();
  const [interval5, interval6, note5, note6] = await Promise.all([
    import(pathToFileURL(join(root, "node_modules/@tonaljs/pitch-interval/dist/index.mjs")).href),
    import(pathToFileURL(join(root, "node_modules/@tonaljs/note/node_modules/@tonaljs/pitch-interval/dist/index.mjs")).href),
    import(pathToFileURL(join(root, "node_modules/@tonaljs/core/node_modules/@tonaljs/pitch-note/dist/index.mjs")).href),
    import(pathToFileURL(join(root, "node_modules/@tonaljs/pitch-note/dist/index.mjs")).href),
  ]);

  // Valid parsing preserved across all 4 copies
  assert.equal(interval5.interval("5P").semitones, 7);
  assert.equal(interval6.interval("5P").semitones, 7);
  assert.equal(note5.note("C#4").midi, 61);
  assert.equal(note6.note("C#4").midi, 61);

  // Overlong strings and excessive accidentals return empty immediately without caching
  assert.equal(interval5.interval("x".repeat(64)).empty, true);
  assert.equal(interval6.interval("x".repeat(64)).empty, true);
  assert.equal(note5.note("c" + "#".repeat(40)).empty, true);
  assert.equal(note6.note("c" + "#".repeat(40)).empty, true);

  // Verify bounded cache constants exist across both ESM and CJS builds of all 4 packages
  for (const rel of [
    "node_modules/@tonaljs/pitch-interval/dist/index.mjs",
    "node_modules/@tonaljs/pitch-interval/dist/index.js",
    "node_modules/@tonaljs/note/node_modules/@tonaljs/pitch-interval/dist/index.mjs",
    "node_modules/@tonaljs/note/node_modules/@tonaljs/pitch-interval/dist/index.js",
  ]) {
    assert.ok(readFileSync(join(root, rel), "utf8").includes("MAX_INTERVAL_CACHE_ENTRIES"), `${rel} missing cache cap`);
  }
  for (const rel of [
    "node_modules/@tonaljs/core/node_modules/@tonaljs/pitch-note/dist/index.mjs",
    "node_modules/@tonaljs/core/node_modules/@tonaljs/pitch-note/dist/index.js",
    "node_modules/@tonaljs/pitch-note/dist/index.mjs",
    "node_modules/@tonaljs/pitch-note/dist/index.js",
  ]) {
    assert.ok(readFileSync(join(root, rel), "utf8").includes("MAX_NOTE_CACHE_ENTRIES"), `${rel} missing cache cap`);
  }
});

test("Pass 112 (4): superdough & @strudel/soundfonts evict failed promises, propagate decode rejections, deduplicate fractional pitches by zone, and lock reset helpers", async () => {
  assert.ok(BLOCKED_STRUDEL_GLOBALS.includes("resetSamplerCaches"));
  assert.ok(BLOCKED_STRUDEL_GLOBALS.includes("resetSoundfontCaches"));

  const root = process.cwd();
  assert.ok(readFileSync(join(root, "strudel/main.ts"), "utf8").includes("resetSamplerCaches"));
  const cliRenderPage = readFileSync(join(root, "cli/render-page/main.ts"), "utf8");
  assert.ok(cliRenderPage.includes("resetSamplerCaches"));
  assert.ok(cliRenderPage.includes("resetSoundfontCaches"));

  const { superdough, soundfonts } = await loadBundledStrudel();
  const origFetch = globalThis.fetch;
  try {
    // 1. superdough loadBuffer evicts rejected promises so subsequent retries succeed
    let sampleFetches = 0;
    globalThis.fetch = (async () => {
      sampleFetches++;
      if (sampleFetches === 1) throw new Error("transient network error");
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(16),
      };
    }) as unknown as typeof fetch;
    const fakeAc = {
      decodeAudioData: async () => ({ duration: 0.1, length: 4410, sampleRate: 44100, numberOfChannels: 1 }),
    };
    await assert.rejects(
      () => superdough.loadBuffer("https://example.test/kick.wav", fakeAc, "bd", 0),
      /transient network error/,
    );
    const loaded = await superdough.loadBuffer("https://example.test/kick.wav", fakeAc, "bd", 0);
    assert.equal(loaded.length, 4410);
    assert.equal(sampleFetches, 2);

    // Cached hit does not re-fetch; resetSamplerCaches() clears cache and forces reload
    await superdough.loadBuffer("https://example.test/kick.wav", fakeAc, "bd", 0);
    assert.equal(sampleFetches, 2);
    superdough.resetSamplerCaches();
    await superdough.loadBuffer("https://example.test/kick.wav", fakeAc, "bd", 0);
    assert.equal(sampleFetches, 3);

    // 2. @strudel/soundfonts propagates decodeAudioData rejections (no hang), evicts failed cache entries,
    //    and keys bufferCache by zone index so fractional pitches share one decoded AudioBuffer.
    let decodeCalls = 0;
    let rejectDecode = true;
    const sfAc = {
      decodeAudioData: (_ab: ArrayBuffer, onSuccess?: (b: unknown) => void, onError?: (e: unknown) => void) => {
        decodeCalls++;
        if (rejectDecode) {
          const e = new Error("audio budget exceeded");
          if (typeof onError === "function") onError(e);
          return Promise.reject(e);
        }
        const decoded = { duration: 1, length: 44100, sampleRate: 44100, numberOfChannels: 1 };
        if (typeof onSuccess === "function") onSuccess(decoded);
        return Promise.resolve(decoded);
      },
      createBufferSource: () => ({
        buffer: null,
        playbackRate: { value: 1 },
        loop: false,
        loopStart: 0,
        loopEnd: 0,
        connect() {},
      }),
    };
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      text: async () =>
        'var _tone_test={zones:[{keyRangeLow:0,keyRangeHigh:127,originalPitch:6000,coarseTune:0,fineTune:0,sampleRate:44100,loopStart:0,loopEnd:0,file:"AAAA"}]}',
    })) as unknown as typeof fetch;

    await assert.rejects(
      () => soundfonts.getFontBufferSource("test_piano", { note: 60 }, sfAc),
      /audio budget exceeded/,
    );
    rejectDecode = false;
    await soundfonts.getFontBufferSource("test_piano", { note: 60.0001 }, sfAc);
    await soundfonts.getFontBufferSource("test_piano", { note: 60.0002 }, sfAc);
    await soundfonts.getFontBufferSource("test_piano", { note: 60.0003 }, sfAc);
    assert.equal(decodeCalls, 2, "fractional pitches in the same zone must reuse one decoded buffer after eviction");

    soundfonts.resetSoundfontCaches();
    await soundfonts.getFontBufferSource("test_piano", { note: 60.0001 }, sfAc);
    assert.equal(decodeCalls, 3, "resetSoundfontCaches() must clear soundfont buffer cache");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Pass 112 (5): redactSecrets() inline Cookie regex is linear-time and main-process callers pre-slice oversized error text", () => {
  // Adversarial inline Set-Cookie payload that previously triggered ~3.5s quadratic backtracking
  const redosPayload = `err ${"Set-Cookie:a-".repeat(15_000)}`;
  const t0 = performance.now();
  redactSecrets(redosPayload);
  const redactMs = performance.now() - t0;
  assert.ok(redactMs < 200, `redactSecrets inline Cookie ReDoS took ${redactMs.toFixed(1)}ms (expected <200ms)`);

  const t1 = performance.now();
  explainFailure(
    {
      id: "pass112-test",
      driver: "claudeAgent",
      displayName: "Claude",
      enabled: true,
      config: {},
      environment: [],
    },
    redosPayload,
  );
  const explainMs = performance.now() - t1;
  assert.ok(explainMs < 200, `explainFailure inline Cookie ReDoS took ${explainMs.toFixed(1)}ms (expected <200ms)`);

  // Inline Cookie and Set-Cookie redaction still works for genuine secrets
  const token = ["session", "abc", "123456789"].join("_");
  const redacted = redactSecrets(`error header Set-Cookie: sid=${token}; HttpOnly, Cookie: auth=${token}`);
  assert.ok(!redacted.includes(token), "inline Cookie/Set-Cookie secret must remain redacted");
  assert.ok(redacted.includes("[redacted]"));

  // Static check: multi-MiB callers pre-slice before redactSecrets()
  const root = process.cwd();
  const inferenceSrc = readFileSync(join(root, "electron/inference.ts"), "utf8");
  const dittoSrc = readFileSync(join(root, "electron/ditto.ts"), "utf8");
  const agentRunnerSrc = readFileSync(join(root, "electron/agent-runner.ts"), "utf8");
  assert.match(inferenceSrc, /redactSecrets\(text\.slice\(0,\s*4096\)/);
  assert.match(dittoSrc, /redactSecrets\(detail\.slice\(0,\s*4096\)/);
  assert.match(dittoSrc, /redactSecrets\(text\.slice\(0,\s*4096\)/);
  assert.match(agentRunnerSrc, /detail\s*\.slice\(0,\s*32_768\)/);
});
