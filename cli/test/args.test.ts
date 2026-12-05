import assert from "node:assert/strict";
import { test } from "node:test";
import { ArgError, bpmToCps, list, num, parseArgs, parseMeter, str, type FlagSpecs } from "../args.ts";

const specs: FlagSpecs = {
  out: { type: "string" },
  seconds: { type: "number" },
  normalize: { type: "number" },
  stems: { type: "boolean" },
  samples: { type: "string", multiple: true },
  json: { type: "boolean" },
};

test("positionals, values, = form and booleans", () => {
  const r = parseArgs(["song.strudel", "--out", "a.wav", "--seconds=12.5", "--stems", "--json"], specs);
  assert.deepEqual(r.positionals, ["song.strudel"]);
  assert.equal(str(r.flags, "out"), "a.wav");
  assert.equal(num(r.flags, "seconds"), 12.5);
  assert.equal(r.flags.stems, true);
  assert.equal(r.flags.json, true);
});

test("negative numbers are values, not flags", () => {
  const r = parseArgs(["x", "--normalize", "-14"], specs);
  assert.equal(num(r.flags, "normalize"), -14);
});

test("repeatable flags collect", () => {
  const r = parseArgs(["--samples", "piano", "--samples=dirt"], specs);
  assert.deepEqual(list(r.flags, "samples"), ["piano", "dirt"]);
});

test("--no-flag sets a boolean false", () => {
  assert.equal(parseArgs(["--no-stems"], specs).flags.stems, false);
});

test("errors: unknown flag, missing value, bad number, short options", () => {
  assert.throws(() => parseArgs(["--bogus"], specs), ArgError);
  assert.throws(() => parseArgs(["--out"], specs), /needs a value/);
  assert.throws(() => parseArgs(["--out", "--json"], specs), /needs a value/);
  assert.throws(() => parseArgs(["--out", "-x"], specs), /needs a value/);
  assert.equal(str(parseArgs(["--out", "-"], specs).flags, "out"), "-");
  assert.throws(() => parseArgs(["--seconds", "ten"], specs), /expects a number/);
  assert.throws(() => parseArgs(["-o", "x"], specs), /short option/);
  assert.throws(() => parseArgs(["--stems=maybe"], specs), /boolean/);
});

test("-- ends flag parsing; -h and --help set help", () => {
  assert.deepEqual(parseArgs(["--", "--out"], specs).positionals, ["--out"]);
  assert.equal(parseArgs(["-h"], specs).flags.help, true);
  assert.equal(parseArgs(["--help"], specs).flags.help, true);
});

test("meters", () => {
  assert.deepEqual(parseMeter("7/8"), [7, 8]);
  assert.deepEqual(parseMeter(" 11 / 8 "), [11, 8]);
  assert.throws(() => parseMeter("7:8"), ArgError);
  assert.throws(() => parseMeter("7/6"), ArgError);
});

test("bpm to cps: one cycle is one bar", () => {
  assert.equal(bpmToCps(120), 0.5);
  assert.equal(bpmToCps(86, [4, 4]), 86 / 240);
  assert.ok(Math.abs(bpmToCps(112, [7, 8]) - 112 / 60 / 3.5) < 1e-12);
  assert.ok(Math.abs(bpmToCps(100, [5, 4]) - 100 / 300) < 1e-12);
});
