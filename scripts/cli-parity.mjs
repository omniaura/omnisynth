#!/usr/bin/env node
// Packaged-vs-checkout parity: the installed CLI (Homebrew tarball or the
// app's bundled copy) must produce the same audio as the checkout CLI.
//
// The packaged copy runs from a scratch directory outside the checkout with a
// minimal environment (PATH=/usr/bin:/bin, so no Bun, npm or Node on PATH; the
// CLI is started with this Node's absolute path, as the Homebrew wrapper does).
// It must report a prebuilt render page that lives outside the checkout, pass
// `check`, render the fixture, and `analyze` the result. The checkout CLI then
// renders the same fixture with the same flags, and the 16-bit PCM of the two
// WAVs is compared sample by sample: max |diff| must be <= 1 LSB, the bound in
// docs/CLI.md "Determinism".
//
//   node scripts/build-cli.mjs --tarball && node scripts/cli-parity.mjs
//   node scripts/cli-parity.mjs --bin /opt/homebrew/bin/omnisynth   # an installed omnisynth
//
// Flags: --tarball FILE (default release/omnisynth-cli-<version>.tar.gz),
// --bin PATH (use an installed launcher instead of a tarball), --fixture FILE
// (default cli/test/fixtures/parity.strudel), --seconds N (default 4),
// --seed N (default 7), --keep (keep the scratch directory), --json.
// Chromium is shared, not duplicated: both runs use the same Playwright cache
// (PLAYWRIGHT_BROWSERS_PATH when set) or OMNISYNTH_CHROMIUM.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Decode a 16-bit PCM WAV into interleaved Int16 samples. */
export function decodePcm16(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a RIFF/WAVE file");
  let fmt = null;
  for (let o = 12; o + 8 <= bytes.length; ) {
    const id = tag(o);
    const size = view.getUint32(o + 4, true);
    const body = o + 8;
    if (id === "fmt ") {
      fmt = { format: view.getUint16(body, true), channels: view.getUint16(body + 2, true), sampleRate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) };
    } else if (id === "data") {
      if (!fmt) throw new Error("data chunk before fmt chunk");
      if (fmt.format !== 1 || fmt.bits !== 16) throw new Error(`expected 16-bit PCM, got format ${fmt.format} at ${fmt.bits} bits`);
      const end = Math.min(body + size, bytes.length);
      const samples = new Int16Array((end - body) >> 1);
      for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(body + 2 * i, true);
      return { ...fmt, samples };
    }
    o = body + size + (size & 1);
  }
  throw new Error("no data chunk");
}

/** Sample-by-sample comparison of two decoded PCM16 WAVs, in LSB. */
export function comparePcm(a, b) {
  for (const key of ["sampleRate", "channels"]) {
    if (a[key] !== b[key]) throw new Error(`${key} differs: ${a[key]} vs ${b[key]}`);
  }
  if (a.samples.length !== b.samples.length) throw new Error(`length differs: ${a.samples.length} vs ${b.samples.length} samples`);
  let maxAbsDiffLsb = 0;
  let differingSamples = 0;
  for (let i = 0; i < a.samples.length; i++) {
    const d = Math.abs(a.samples[i] - b.samples[i]);
    if (d) differingSamples++;
    if (d > maxAbsDiffLsb) maxAbsDiffLsb = d;
  }
  return { samples: a.samples.length, frames: a.samples.length / a.channels, sampleRate: a.sampleRate, channels: a.channels, maxAbsDiffLsb, differingSamples };
}

function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 << 20, ...opts });
  if (r.status !== 0) {
    throw new Error(`${[cmd, ...args].join(" ")} exited ${r.status ?? r.signal}\n${r.stderr ?? ""}${r.stdout ?? ""}`);
  }
  return r.stdout;
}

/** Environment for the packaged run: nothing from the developer's shell but HOME, TMPDIR and the shared-Chromium knobs. */
function cleanEnv() {
  const env = { PATH: "/usr/bin:/bin", TMPDIR: tmpdir() };
  if (process.env.HOME !== undefined) env.HOME = process.env.HOME;
  for (const key of ["PLAYWRIGHT_BROWSERS_PATH", "OMNISYNTH_CHROMIUM", "OMNISYNTH_NO_BROWSER_DOWNLOAD", "XDG_CACHE_HOME", "LANG"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

async function main() {
  const { values } = parseArgs({
    options: {
      tarball: { type: "string" },
      bin: { type: "string" },
      fixture: { type: "string" },
      seconds: { type: "string", default: "4" },
      seed: { type: "string", default: "7" },
      keep: { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
  const fixture = resolve(values.fixture ?? join(ROOT, "cli", "test", "fixtures", "parity.strudel"));
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "omnisynth-parity-")));
  const log = (m) => process.stderr.write(m + "\n");
  try {
    // 1. The packaged CLI, outside the checkout.
    let packaged;
    if (values.bin) {
      packaged = [resolve(values.bin)];
    } else {
      const tarball = resolve(values.tarball ?? join(ROOT, "release", `omnisynth-cli-${version}.tar.gz`));
      if (!existsSync(tarball)) throw new Error(`${tarball} is missing; run node scripts/build-cli.mjs --tarball`);
      const unpack = join(scratch, "pkg");
      mkdirSync(unpack);
      execFileSync("tar", ["-xzf", tarball, "-C", unpack]);
      packaged = [process.execPath, join(unpack, `omnisynth-cli-${version}`, "cli", "omnisynth.mjs")];
    }
    const work = join(scratch, "work");
    mkdirSync(work);
    const pkgRun = (...args) => run(packaged[0], [...packaged.slice(1), ...args], { cwd: work, env: cleanEnv() });

    const doctor = JSON.parse(pkgRun("doctor", "--json"));
    if (doctor.install === "source") throw new Error("packaged CLI reports a source install");
    if (!doctor.renderPage?.built) throw new Error(`packaged render page is not prebuilt: ${doctor.renderPage?.path}`);
    if (!relative(ROOT, doctor.renderPage.path).startsWith("..")) throw new Error(`packaged render page resolves inside the checkout: ${doctor.renderPage.path}`);
    log(`packaged: omnisynth ${pkgRun("--version").trim()} (${doctor.install}) on ${doctor.runtime.name} ${doctor.runtime.version}, render page ${doctor.renderPage.path}`);

    const renderArgs = (out) => ["render", fixture, "--seconds", values.seconds, "--seed", values.seed, "--sample-rate", "48000", "--bit-depth", "16", "--out", out, "--quiet"];
    const check = JSON.parse(pkgRun("check", fixture, "--json"));
    if (!check.ok) throw new Error(`packaged check failed: ${check.error ?? JSON.stringify(check.errors)}`);
    const packagedWav = join(work, "packaged.wav");
    pkgRun(...renderArgs(packagedWav));
    const analysis = JSON.parse(pkgRun("analyze", packagedWav, "--json"));
    if (analysis.silent) throw new Error("packaged render is silent");

    // 2. The checkout CLI, same flags.
    const checkoutWav = join(work, "checkout.wav");
    run(process.execPath, [join(ROOT, "cli", "omnisynth.mjs"), ...renderArgs(checkoutWav)], { cwd: ROOT, env: cleanEnv() });

    // 3. PCM comparison.
    const a = readFileSync(packagedWav);
    const b = readFileSync(checkoutWav);
    const result = {
      ok: false,
      fixture: relative(ROOT, fixture),
      seed: Number(values.seed),
      seconds: Number(values.seconds),
      byteIdentical: a.equals(b),
      ...comparePcm(decodePcm16(new Uint8Array(a)), decodePcm16(new Uint8Array(b))),
      packaged: { lufs: analysis.lufs, peakDb: analysis.peakDb, events: check.totalEvents },
    };
    result.ok = result.maxAbsDiffLsb <= 1;
    if (values.json) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    else {
      log(
        `parity ${result.ok ? "ok" : "FAILED"}: ${result.frames} frames x ${result.channels} ch @ ${result.sampleRate} Hz, ` +
          `max |diff| ${result.maxAbsDiffLsb} LSB, ${result.differingSamples} differing samples, byte-identical ${result.byteIdentical}`,
      );
    }
    if (!result.ok) process.exitCode = 1;
  } finally {
    if (values.keep) log(`kept ${scratch}`);
    else rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
