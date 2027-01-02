import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import { redactSecrets } from "../../shared/redact.ts";
import { BLOCKED_STRUDEL_GLOBALS, createExactTimeSpanEstimator } from "../../shared/strudel-sandbox.ts";

let bundledStrudelPromise: Promise<any> | null = null;
function loadBundledStrudel() {
  if (!bundledStrudelPromise) {
    bundledStrudelPromise = buildBundledStrudel();
  }
  return bundledStrudelPromise;
}

async function buildBundledStrudel() {
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-pass113-"));
  const outFile = join(dir, "bundle.mjs");
  try {
    await esbuild.build({
      stdin: {
        contents: `
          export * as core from "@strudel/core";
          export * as mini from "@strudel/mini";
          export { default as Fraction } from "fraction.js";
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

function assertBlockedQuickly(label: string, fn: () => unknown, maxMs = 2000): void {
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
  assert.ok(dt < maxMs, `${label}: expected fast rejection (<${maxMs}ms), took ${dt.toFixed(1)}ms`);
}

test("Pass 113 (1): exact BigInt TimeSpan.spanCycles estimator blocks IEEE 754 cancellation and spoofed bounds", async () => {
  const root = process.cwd();
  const strudelMain = readFileSync(join(root, "strudel/main.ts"), "utf8");
  const cliRenderPage = readFileSync(join(root, "cli/render-page/main.ts"), "utf8");
  assert.ok(strudelMain.includes("createExactTimeSpanEstimator"), "strudel/main.ts must use createExactTimeSpanEstimator");
  assert.ok(cliRenderPage.includes("createExactTimeSpanEstimator"), "cli/render-page/main.ts must use createExactTimeSpanEstimator");

  const { core } = await loadBundledStrudel();
  const estimate = createExactTimeSpanEstimator(core.TimeSpan);

  // Float64 cancellation: Number(1e25 + 50000) - Number(1e25) === 0, but exact BigInt span is 50001 cycles.
  const b = core.Fraction(1e25);
  const e = b.add(50_000);
  assert.equal(Number(e.valueOf()) - Number(b.valueOf()), 0);
  const shiftedSpan = new core.TimeSpan(b, e);
  assert.equal(estimate(shiftedSpan, 16_384), Infinity, "shifted float64-cancelled span must exceed cap");
  assert.equal(estimate(shiftedSpan, 60_000), 50_001, "exact BigInt cycle count must be preserved when within cap");

  // Spoofed/getter-based begin/end objects must fail closed.
  const spoofed = { begin: { valueOf: () => 0 }, end: { valueOf: () => 1 } };
  assert.equal(estimate(spoofed, 16_384), Infinity);
  const getterSpan = {};
  Object.defineProperty(getterSpan, "begin", { get: () => core.Fraction(0) });
  Object.defineProperty(getterSpan, "end", { get: () => core.Fraction(1) });
  assert.equal(estimate(getterSpan, 16_384), Infinity);

  // Normal spans estimate accurately.
  assert.equal(estimate(new core.TimeSpan(0, 0), 16_384), 1);
  assert.equal(estimate(new core.TimeSpan(0, 0.5), 16_384), 2);
  assert.equal(estimate(new core.TimeSpan(0, 1), 16_384), 2);
  assert.equal(estimate(new core.TimeSpan(0, 10), 16_384), 11);

  // Core TimeSpan.prototype.spanCycles itself enforces the 250,000 hard cycle cap.
  const hugeSpan = new core.TimeSpan(b, b.add(300_000));
  assertBlockedQuickly("core TimeSpan.spanCycles 300k cycles", () => hugeSpan.spanCycles, 2000);
});

test("Pass 113 (2): Pattern.query() budget hook and bounded stack() block exponential pattern-DAG CPU/OOM DoS", async () => {
  assert.ok(BLOCKED_STRUDEL_GLOBALS.includes("setPatternQueryBudgetHook"));

  const root = process.cwd();
  const strudelMain = readFileSync(join(root, "strudel/main.ts"), "utf8");
  const cliRenderPage = readFileSync(join(root, "cli/render-page/main.ts"), "utf8");
  assert.ok(strudelMain.includes("setPatternQueryBudgetHook"));
  assert.ok(cliRenderPage.includes("setPatternQueryBudgetHook"));

  const { core } = await loadBundledStrudel();

  // Standalone queryArc default op budget blocks 4.29B silence.echo DAG and 16.7M sine.echo DAG quickly.
  const deepSilence = core.cat(
    core.s("bd"),
    core.silence.echo(256, 0, 1).echo(256, 0, 1).echo(256, 0, 1).echo(256, 0, 1),
  );
  assert.equal(deepSilence.queryArc(0, 1).length, 1);
  assertBlockedQuickly("silence.echo(256)^4 cycle 1", () => deepSilence.queryArc(1, 2), 3000);

  const deepSine = core.cat(
    core.s("bd"),
    core.sine.echo(256, 0, 1).echo(256, 0, 1).echo(256, 0, 1),
  );
  assertBlockedQuickly("sine.echo(256)^3 cycle 1", () => deepSine.queryArc(1, 2), 3000);

  // Normal stacked / echoed patterns continue working cleanly (8 onsets across cycle 0).
  const normal = core.stack(core.s("bd"), core.s("cp")).echo(4, 0.125, 0.5);
  assert.equal(normal.queryArc(0, 1).filter((h: { hasOnset(): boolean }) => h.hasOnset()).length, 8);

  // Host hook is one-shot and enforces tight host op budgets when active.
  let remaining: number | null = null;
  let tripped = false;
  core.setPatternQueryBudgetHook((cost: number) => {
    if (remaining === null) return false;
    remaining -= cost;
    if (remaining < 0) {
      tripped = true;
      throw new Error("host query op budget exceeded");
    }
    return true;
  });
  assert.throws(() => core.setPatternQueryBudgetHook(() => false), /already installed/);

  remaining = 500;
  tripped = false;
  assertBlockedQuickly("host budget silence.echo(32)^2", () => {
    const p = core.silence.echo(32, 0, 1).echo(32, 0, 1);
    return p.queryArc(0, 1);
  });
  assert.equal(tripped, true);
  remaining = null;
});

test("Pass 113 (3): @strudel/core bounds stepalt, shrinklist/shrink/grow, and tour", async () => {
  const { core } = await loadBundledStrudel();

  // stepalt coprime lengths LCM = 223,092,870 must reject immediately.
  assertBlockedQuickly("stepalt coprime lengths", () =>
    core.stepalt(
      Array(2).fill("a"),
      Array(3).fill("b"),
      Array(5).fill("c"),
      Array(7).fill("d"),
      Array(11).fill("e"),
      Array(13).fill("f"),
      Array(17).fill("g"),
      Array(19).fill("h"),
      Array(23).fill("i"),
    ),
  );

  // shrink(0) with huge _steps previously bypassed `amountv === 0` (Fraction object !== 0).
  const t0 = performance.now();
  const zeroShrink = core.pure("bd").setSteps(50_000).shrink(0).queryArc(0, 1);
  assert.equal(zeroShrink.length, 1);
  assert.ok(performance.now() - t0 < 1000, "shrink(0) must return immediately");

  // Unbounded shrinklist times (explicit pair or huge _steps) must throw quickly.
  assertBlockedQuickly("shrinklist huge times", () =>
    core.pure("bd").setSteps(4).shrinklist([0.000001, 10_000_000]),
  );
  assertBlockedQuickly("shrink huge steps", () =>
    core.pure("bd").setSteps(50_000).shrink(1).queryArc(0, 1),
  );
  assertBlockedQuickly("tour quadratic blowup", () =>
    core.pure("bd").tour(...Array.from({ length: 40 }, () => core.pure("cp"))),
  );

  // Legitimate musical usages keep working.
  assert.ok(core.stepalt(["bd", "sd"], "hh").queryArc(0, 1).length > 0);
  assert.ok(core.sequence("bd", "cp", "ht", "mt").shrink(1).queryArc(0, 1).length > 0);
  assert.ok(core.sequence("bd", "cp", "ht", "mt").grow(1).queryArc(0, 1).length > 0);
  assert.ok(core.pure("bd").tour("cp", "hh").queryArc(0, 1).length > 0);
});

test("Pass 113 (4): @strudel/mini getLeafLocation is linear and mini2ast/patternifyAST enforce input, node, and depth caps", async () => {
  const { mini } = await loadBundledStrudel();

  // Linear getLeafLocation check: whitespace-padded token highlights match exact offsets without quadratic split("").
  const code = `"  bd   sd  "`;
  const leaves = mini.getLeaves(code, 0, code);
  assert.equal(leaves.length, 2);
  const [bdFrom, bdTo] = mini.getLeafLocation(code, leaves[0], 0);
  const [sdFrom, sdTo] = mini.getLeafLocation(code, leaves[1], 0);
  assert.equal(code.slice(bdFrom, bdTo), "bd");
  assert.equal(code.slice(sdFrom, sdTo), "sd");

  // Input length cap (>32768 chars), deep bracket nesting (>64), AST node cap (>4096), and mini arg count cap (>1024).
  assertBlockedQuickly("mini oversized input >32KB", () => mini.mini("a ".repeat(20_000)));
  assertBlockedQuickly("mini deep bracket nesting", () => mini.mini("[".repeat(100) + "a" + "]".repeat(100)));
  assertBlockedQuickly("mini >4096 AST nodes", () => mini.mini("a ".repeat(3000)));
  assertBlockedQuickly("mini >1024 args", () => mini.mini(...Array(1500).fill("bd")));

  // Normal mini notation works cleanly and fast.
  const t0 = performance.now();
  const pat = mini.m("a ".repeat(1000), 0);
  assert.ok(performance.now() - t0 < 2000, "1000-atom mini parse must stay fast");
  assert.equal(pat.queryArc(0, 1).length, 1000);
  assert.equal(mini.mini("bd [sd cp] <hh oh>").queryArc(0, 1).length, 4);
});

test("Pass 113 (5): fraction.js accelerates Farey search and bounds factorize/pow/rounding/toString/string/magnitude", async () => {
  const root = process.cwd();
  const pkg = JSON.parse(readFileSync(join(root, "node_modules/fraction.js/package.json"), "utf8"));
  assert.equal(pkg.browser, "./dist/fraction.mjs");
  assert.equal(pkg.exports["."].browser, "./dist/fraction.mjs");
  for (const rel of [
    "node_modules/fraction.js/dist/fraction.mjs",
    "node_modules/fraction.js/dist/fraction.js",
    "node_modules/fraction.js/src/fraction.js",
  ]) {
    assert.ok(readFileSync(join(root, rel), "utf8").includes("MAX_FRACTION_MAGNITUDE"), `${rel} missing patch`);
  }

  const { Fraction } = await loadBundledStrudel();

  // O(log N) Farey search: 1000 small-delta calls finish in a few ms instead of ~18 seconds.
  const t0 = performance.now();
  for (let i = 0; i < 1000; i++) {
    const f1 = Fraction(1e-9);
    const f2 = Fraction(1 - 1e-9);
    const f3 = Fraction(0.5 + 1e-9);
    assert.equal(f1.valueOf(), 0);
    assert.equal(f2.valueOf(), 1);
    assert.equal(f3.valueOf(), 0.5);
  }
  assert.ok(performance.now() - t0 < 2000, "1000 Farey boundary calls must complete quickly");

  // Exact rational preservation for musical fractions.
  assert.equal(Fraction(0.1).toFraction(), "1/10");
  assert.equal(Fraction(0.75).toFraction(), "3/4");
  assert.equal(Fraction(1 / 3).toFraction(), "1/3");
  assert.equal(Fraction(27, 8).log(9, 4).toFraction(), "3/2");
  assert.equal(Fraction(2).pow(8).toFraction(), "256");

  // DoS vectors blocked quickly.
  assertBlockedQuickly("Fraction(Infinity)", () => Fraction(Infinity));
  assertBlockedQuickly("Fraction(-Infinity)", () => Fraction(-Infinity));
  assertBlockedQuickly("Fraction 15-digit prime log(2)", () => Fraction(100000000000031n).log(2));
  assertBlockedQuickly("Fraction 15-digit prime rational pow", () => Fraction(100000000000031n).pow(1, 2));
  assertBlockedQuickly("Fraction pow(1e8)", () => Fraction(2).pow(1e8));
  assertBlockedQuickly("Fraction huge base pow(256)", () => Fraction(2n ** 1000n).pow(256));
  assertBlockedQuickly("Fraction ceil(1e7)", () => Fraction(1, 3).ceil(1e7));
  assertBlockedQuickly("Fraction floor(1e7)", () => Fraction(1, 3).floor(1e7));
  assertBlockedQuickly("Fraction round(1e7)", () => Fraction(1, 3).round(1e7));
  assertBlockedQuickly("Fraction toString(1e9)", () => Fraction(1, 7919).toString(1e9));
  assertBlockedQuickly("Fraction toString(-1) infinite loop", () => Fraction(1, 7919).toString(-1));
  assertBlockedQuickly("Fraction oversized decimal string", () => Fraction("0." + "0".repeat(500) + "1"));
  assertBlockedQuickly("Fraction simplify(0)", () => Fraction(1, 7).simplify(0));
  assertBlockedQuickly("Fraction repeated squaring magnitude", () => {
    let f = Fraction(3, 2);
    for (let i = 0; i < 40; i++) f = f.mul(f);
    return f;
  });
});

test("Pass 113 (6): redactPemPrivateKeys runs in linear O(N) time on distinct unclosed PEM headers", () => {
  let adversarial = "";
  for (let i = 0; i < 20_000; i++) {
    adversarial += `-----BEGIN ${i} PRIVATE KEY-----\n`;
  }
  const t0 = performance.now();
  const redacted = redactSecrets(adversarial);
  const dt = performance.now() - t0;
  assert.ok(dt < 1000, `Expected linear O(N) redaction (<1000ms) on 20k distinct unclosed PEM headers, took ${dt.toFixed(1)}ms`);
  assert.ok(!redacted.includes("PRIVATE KEY"), "All unclosed PEM private key headers must be redacted");

  // Complete PEM/PGP blocks, armor headers, and adjacent shared-delimiter blocks remain redacted cleanly.
  const completePem = "before -----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAsecret\n-----END RSA PRIVATE KEY----- after";
  assert.equal(redactSecrets(completePem), "before [redacted] after");

  const sharedBoundary = "-----BEGIN RSA PRIVATE KEY-----\nAAA-----END RSA PRIVATE KEY-----BEGIN EC PRIVATE KEY-----\nBBB-----END EC PRIVATE KEY-----";
  assert.equal(redactSecrets(sharedBoundary), "[redacted][redacted]");

  const sharedCertBoundary = "-----BEGIN RSA PRIVATE KEY-----\nAAA-----END RSA PRIVATE KEY-----BEGIN CERTIFICATE-----\nCERT\n-----END CERTIFICATE-----";
  assert.equal(
    redactSecrets(sharedCertBoundary),
    "[redacted]-----BEGIN CERTIFICATE-----\nCERT\n-----END CERTIFICATE-----",
  );

  const pgpTruncated = "err: -----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG\n\nlQOYBsecretBody";
  assert.equal(redactSecrets(pgpTruncated), "err: [redacted]");
});
