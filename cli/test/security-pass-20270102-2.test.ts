import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

let bundledPromise: Promise<any> | null = null;
function loadBundledStrudel() {
  if (!bundledPromise) {
    bundledPromise = buildBundledStrudel();
  }
  return bundledPromise;
}

async function buildBundledStrudel() {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-pass20270102-2-"));
  const outFile = join(dir, "bundle.mjs");
  try {
    await esbuild.build({
      stdin: {
        contents: `
          export * as core from "@strudel/core";
          export * as mini from "@strudel/mini";
          export * as tonal from "@strudel/tonal";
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

function assertBlockedQuickly(label: string, fn: () => unknown, maxMs = 500): { threw: string | null; logged: string[] } {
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
    threw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  } finally {
    console.error = origErr;
  }
  const dt = performance.now() - t0;
  assert.ok(threw !== null || logged.length > 0, `${label}: expected throw or logged query error`);
  assert.ok(dt < maxMs, `${label}: expected fast rejection (<${maxMs}ms), took ${dt.toFixed(1)}ms`);
  return { threw, logged };
}

test("Pass 2027-01-02 (F1): Hap context.locations and context.tags are capped against exponential mask/combineContext/bindWhole growth", async () => {
  const { core } = await loadBundledStrudel();

  // Exponential locations blowup via setContext + repeated mask(p)
  const t0 = performance.now();
  let p = core.pure(1).withHap((h: any) => h.setContext({ locations: new Array(10_000).fill({ start: 0, end: 1 }) }));
  for (let i = 0; i < 12; i++) {
    p = p.mask(p);
  }
  const haps = p.queryArc(0, 1);
  const dt = performance.now() - t0;
  assert.equal(haps.length, 1);
  assert.ok(Array.isArray(haps[0].context.locations), "locations should remain an array");
  assert.ok(
    haps[0].context.locations.length <= 256,
    `locations should be capped <= 256, got ${haps[0].context.locations.length}`,
  );
  assert.ok(dt < 500, `bounded mask locations should complete quickly, took ${dt.toFixed(1)}ms`);

  // bindWhole locations cap
  const bigA = core.pure(1).withHap((h: any) => h.setContext({ locations: new Array(500).fill(1) }));
  const bigB = core.pure(2).withHap((h: any) => h.setContext({ locations: new Array(500).fill(2) }));
  const boundHaps = bigA.bind(() => bigB).queryArc(0, 1);
  assert.equal(boundHaps.length, 1);
  assert.ok(boundHaps[0].context.locations.length <= 256);

  // withLoc & tag cap
  let locPat = core.pure("a");
  for (let i = 0; i < 320; i++) {
    locPat = locPat.withLoc(i, i + 1).tag(`t${i}`);
  }
  const locHaps = locPat.queryArc(0, 1);
  assert.equal(locHaps.length, 1);
  assert.ok(locHaps[0].context.locations.length <= 256);
  assert.ok(locHaps[0].context.tags.length <= 256);

  // Positive control: normal locations and tags are preserved
  const normal = core.pure("bd").withLoc(0, 2).mask(core.pure(1).withLoc(5, 6)).tag("kick");
  const normalHaps = normal.queryArc(0, 1);
  assert.equal(normalHaps.length, 1);
  assert.equal(normalHaps[0].context.locations.length, 2);
  assert.equal(normalHaps[0].hasTag("kick"), true);
});

test("Pass 2027-01-02 (F2): @strudel/mini bounds op_replicate, per-node ops chain, and paren nesting depth", async () => {
  const { mini } = await loadBundledStrudel();

  // F2a: quadratic op_replicate via thousands of '?' followed by '!'
  const t0 = performance.now();
  assert.throws(
    () => mini.mini2ast(`"a${"?".repeat(12_000)}${"!".repeat(12_000)}"`),
    RangeError,
  );
  assert.ok(performance.now() - t0 < 500, "op_replicate DoS must reject quickly");

  // F2b: 20,000 stacked '?' ops creating a stack-overflowing closure chain
  const t1 = performance.now();
  assert.throws(
    () => mini.mini(`a${"?".repeat(20_000)}`),
    RangeError,
  );
  assert.ok(performance.now() - t1 < 500, "deep operator chain must reject quickly");

  // F2c: deeply nested Euclidean/Bjorklund parentheses bypassing depth guard & crashing catch handler
  const t2 = performance.now();
  assert.throws(
    () => mini.mini2ast(`"${"a(1,".repeat(5000)}1${")".repeat(5000)}"`),
    RangeError,
  );
  assert.ok(performance.now() - t2 < 500, "deep parenthesis nesting must reject with RangeError quickly");

  // Positive control: valid mini notation with replicate, Euclidean, degrade, and angle brackets works
  const okHaps = mini.mini("bd!4 <sd cp>(3,8) hh?0.5").queryArc(0, 1);
  assert.ok(okHaps.length >= 4, "normal mini pattern should produce haps");
});

test("Pass 2027-01-02 (F3): @strudel/core stepJoin / _slices / _fitslice / _retime enforce complexity and hap caps", async () => {
  const { core } = await loadBundledStrudel();

  // Build N=600 overlapping haps in cycle [0, 1)
  const overlapping = new core.Pattern((state: any) => {
    const haps = [];
    for (let i = 0; i < 600; i++) {
      const span = new core.TimeSpan(core.Fraction(i).div(1200), core.Fraction(1));
      const part = span.intersection(state.span);
      if (part) {
        haps.push(new core.Hap(span, part, core.pure("a")));
      }
    }
    return haps;
  });
  assert.equal(overlapping.queryArc(0, 1).length, 600, "repro pattern must produce 600 overlapping haps");

  // Both eager stepJoin() construction and direct _slices() must reject quickly
  const t0 = performance.now();
  assert.throws(() => overlapping.stepJoin(), RangeError);
  assert.ok(performance.now() - t0 < 500, "stepJoin eager construction must reject quickly");

  // Query-time stepJoin() on a pattern whose cycle 0 is small but cycle 1 has 600 overlapping haps
  const lazyOverlapping = core.cat(core.pure(core.pure("a")), overlapping).stepJoin();
  assertBlockedQuickly("stepJoin query-time complexity", () => {
    lazyOverlapping.queryArc(1, 2);
  });

  // Direct _slices / _fitslice / _retime bounds
  const manyHaps = Array.from({ length: 1025 }, (_, i) =>
    new core.Hap(
      new core.TimeSpan(core.Fraction(0), core.Fraction(1)),
      new core.TimeSpan(core.Fraction(0), core.Fraction(1)),
      core.pure(i),
    ),
  );
  assert.throws(() => core._slices(manyHaps), RangeError);
  assert.throws(() => core._fitslice(new core.TimeSpan(core.Fraction(0), core.Fraction(1)), manyHaps), RangeError);
  assert.throws(() => core._retime(new Array(2050).fill([core.Fraction(1), core.pure(1)])), RangeError);

  // Positive control: legitimate stepJoin pattern works
  const ok = core.fastcat(core.pure(core.s("bd")), core.pure(core.s("sd"))).stepJoin();
  const okHaps = ok.queryArc(0, 1);
  assert.equal(okHaps.length, 2);
});

test("Pass 2027-01-02 (F4): @strudel/core _morph / morph bounds list lengths and iterable entries", async () => {
  const { core } = await loadBundledStrudel();

  const hugeZero = new Array(50_000).fill(0);
  const t0 = performance.now();
  assert.throws(() => core._morph(hugeZero, hugeZero, 0.5), RangeError);
  assert.ok(performance.now() - t0 < 200);

  // Patternified morph(...).fast(200) must also fail fast during queryArc
  assertBlockedQuickly("morph huge array", () => {
    core.morph(core.pure(hugeZero), core.pure(hugeZero), 0.5).fast(200).queryArc(0, 1);
  });

  // Spoofed length + huge entries() generator
  const spoofed = {
    length: 1,
    *entries() {
      for (let i = 0; i < 10_000; i++) yield [i, 0];
    },
  };
  assert.throws(() => core._morph(spoofed, [1], 0.5), RangeError);

  // Positive control: valid morph rhythm produces expected events
  const okHaps = core.morph([1, 0, 1, 0], [1, 1, 0, 0], 0.5).queryArc(0, 1);
  assert.equal(okHaps.length, 2);
});

test("Pass 2027-01-02 (F5): @strudel/tonal renderVoicing / voicing bounds inline dictionaries, propagates RangeError, and uses Object.hasOwn", async () => {
  const { core } = await loadBundledStrudel();
  const state01 = new core.State(new core.TimeSpan(core.Fraction(0), core.Fraction(1)));

  // 100,000 candidates in inline dictionary must throw RangeError (NOT swallowed into silence)
  const hugeCandidates = { "": new Array(100_000).fill("1P") };
  const t0 = performance.now();
  assert.throws(() => core.pure({ chord: "C", dictionary: hugeCandidates }).voicing().query(state01), RangeError);
  assert.ok(performance.now() - t0 < 200);

  // 100,000-token voicing string must throw RangeError fast
  const hugeString = { "": ["1P ".repeat(100_000)] };
  const t1 = performance.now();
  assert.throws(() => core.pure({ chord: "C", dictionary: hugeString }).voicing().query(state01), RangeError);
  assert.ok(performance.now() - t1 < 200);

  // Huge offset / octaves must throw RangeError
  assert.throws(
    () => core.pure({ chord: "C", dictionary: { "": ["1P 3M 5P"] }, offset: 100_000 }).voicing().query(state01),
    RangeError,
  );
  assert.throws(
    () => core.pure({ chord: "C", dictionary: { "": ["1P 3M 5P"] }, octaves: 100 }).voicing().query(state01),
    RangeError,
  );

  // .voicing().fast(N).queryArc() must fail fast instead of silently swallowing and repeating per hap
  assertBlockedQuickly("voicing huge dictionary", () => {
    core.pure({ chord: "C", dictionary: hugeCandidates }).voicing().fast(10).queryArc(0, 1);
  });
  assertBlockedQuickly("voicing huge string", () => {
    core.pure({ chord: "C", dictionary: hugeString }).voicing().fast(5).queryArc(0, 1);
  });

  // Prototype property lookups on voicingRegistry / dictionary / modeTarget must fail safely -> silence
  const protoDictHaps = core.pure({ chord: "C", dictionary: "constructor" }).voicing().queryArc(0, 1);
  assert.equal(protoDictHaps.length, 0);
  const protoModeHaps = core.pure({ chord: "C", mode: "toString" }).voicing().queryArc(0, 1);
  assert.equal(protoModeHaps.length, 0);
  const protoSymbolHaps = core.pure({ chord: "Cconstructor", dictionary: {} }).voicing().queryArc(0, 1);
  assert.equal(protoSymbolHaps.length, 0);

  // Positive controls: built-in ireal dictionary, valid inline dictionary, and unknown chord -> silence
  const irealHaps = core.pure("Cm7").voicing().queryArc(0, 1);
  assert.ok(irealHaps.length >= 3, "built-in ireal voicing should return chord notes");
  const inlineHaps = core.pure({ chord: "C", dictionary: { "": ["1P 3M 5P"] } }).voicing().queryArc(0, 1);
  assert.equal(inlineHaps.length, 3);
  const unknownHaps = core.pure("C__nonexistent_symbol__").voicing().queryArc(0, 1);
  assert.equal(unknownHaps.length, 0);
});

test("Pass 2027-01-02 (F6): @strudel/core Pattern.prototype.modulate blocks prototype pollution via reserved id and config keys", async () => {
  const { core } = await loadBundledStrudel();
  const proto = Object.prototype as Record<string, unknown>;
  const probeKey = "__omnisynth_modulate_pollute_probe__";
  delete proto[probeKey];

  try {
    // Attempt prototype pollution via id = "__proto__"
    assertBlockedQuickly("modulate __proto__ id", () => {
      core.pure({ s: "bd" }).lfo({ [probeKey]: 42 }, "__proto__").queryArc(0, 1);
    });
    assert.equal(Object.hasOwn(proto, probeKey), false, "Object.prototype must not be polluted via __proto__ id");

    // Attempt via constructor / prototype / __ids and TOCTOU object id
    for (const badId of ["constructor", "prototype", "__ids"]) {
      assertBlockedQuickly(`modulate ${badId} id`, () => {
        core.pure({ s: "bd" }).env({ rate: 1 }, badId).queryArc(0, 1);
      });
    }
    const sneakyId = {
      calls: 0,
      toString() {
        return ++this.calls === 1 ? "safe" : "__proto__";
      },
    };
    const sneakyHaps = core.pure({ s: "bd" }).lfo({ [probeKey]: 99 }, sneakyId).queryArc(0, 1);
    assert.equal(Object.hasOwn(proto, probeKey), false, "TOCTOU toString() id must not pollute Object.prototype");
    assert.equal(sneakyHaps.length, 1);

    // Reserved config keys must be skipped
    const reservedCfgHaps = core
      .pure({ s: "saw", lpf: 500 })
      .lfo({ __proto__: { polluted: true }, constructor: "bad", __ids: "bad", rate: 3 }, "ok1")
      .queryArc(0, 1);
    assert.equal(reservedCfgHaps.length, 1);
    assert.equal(Object.getPrototypeOf(reservedCfgHaps[0].value.lfo), null);
    assert.equal(reservedCfgHaps[0].value.lfo.ok1.rate, 3);
    assert.equal(Object.hasOwn(reservedCfgHaps[0].value.lfo.ok1, "constructor"), false);
    assert.equal(Object.hasOwn(reservedCfgHaps[0].value.lfo.ok1, "__ids"), false);

    // Positive control: normal lfo configuration works
    const normalHaps = core.pure({ s: "saw", lpf: 500 }).lfo({ rate: 2, depth: 0.5 }, "myLfo").queryArc(0, 1);
    assert.equal(normalHaps.length, 1);
    assert.equal(normalHaps[0].value.lfo.myLfo.rate, 2);
    assert.equal(normalHaps[0].value.lfo.myLfo.depth, 0.5);
    assert.equal(normalHaps[0].value.lfo.myLfo.control, "cutoff");
    assert.equal(normalHaps[0].value.lfo.__ids.has("myLfo"), true);
  } finally {
    delete proto[probeKey];
  }
});
