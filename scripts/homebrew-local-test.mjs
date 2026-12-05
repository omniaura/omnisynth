#!/usr/bin/env node
// Install the locally built CLI tarball through Homebrew exactly as the tap
// formula would, without publishing anything: a scratch tap pointing at
// release/omnisynth-cli-<version>.tar.gz, then install, `brew test`,
// `brew audit --strict`, `brew style` (formula and cask), a short render, and
// uninstall + untap. Run `node scripts/build-cli.mjs --tarball` first.
//
//   node scripts/homebrew-local-test.mjs [--keep] [--no-render]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { renderHomebrew } from "./homebrew-formula.mjs";

const keep = process.argv.includes("--keep");
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const tarball = resolve(`release/omnisynth-cli-${version}.tar.gz`);
if (!existsSync(tarball)) throw new Error(`${tarball} is missing; run node scripts/build-cli.mjs --tarball`);
const sha256 = createHash("sha256").update(readFileSync(tarball)).digest("hex");
const env = { ...process.env, HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_ENV_HINTS: "1", HOMEBREW_DEVELOPER: "1" };
const brew = (...args) => {
  console.log(`$ brew ${args.join(" ")}`);
  execFileSync("brew", args, { stdio: "inherit", env });
};
const tap = `omniaura/omnisynth-local-${process.pid}`;
const formula = `${tap}/omnisynth`;
const cask = `${tap}/omnisynth-app`;
const tapDir = join(execFileSync("brew", ["--repository"], { encoding: "utf8", env }).trim(), "Library", "Taps", "omniaura", `homebrew-omnisynth-local-${process.pid}`);
const installed = execFileSync("brew", ["list", "--formula", "--full-name"], { encoding: "utf8", env });
if (installed.trim().split("\n").some((name) => name.split("/").at(-1) === "omnisynth")) {
  throw new Error("Run the Homebrew QA on a runner without an existing omnisynth formula.");
}
brew("tap-new", "--no-git", tap);
let operationError;
let operationFailed = false;
try {
  mkdirSync(join(tapDir, "Formula"), { recursive: true });
  mkdirSync(join(tapDir, "Casks"), { recursive: true });
  writeFileSync(join(tapDir, "Formula", "omnisynth.rb"), renderHomebrew("formula", { version, sha256, url: pathToFileURL(tarball).href }));
  writeFileSync(join(tapDir, "Casks", "omnisynth-app.rb"), renderHomebrew("cask", { version, sha256: "0".repeat(64) }));
  brew("trust", "--formula", formula);
  brew("trust", "--cask", cask);
  brew("info", "--cask", cask);
  brew("install", "--build-from-source", formula);
  brew("test", formula);
  brew("audit", "--strict", formula);
  brew("style", tap);
  if (!process.argv.includes("--no-render")) {
    const bin = join(execFileSync("brew", ["--prefix"], { encoding: "utf8", env }).trim(), "bin", "omnisynth");
    execFileSync(bin, ["doctor"], { stdio: "inherit" });
    execFileSync(bin, ["render", resolve("cli/examples/fusion-7-8.strudel"), "--seconds", "8", "--out", resolve(".tmp/brew-render.wav")], { stdio: "inherit" });
  }
} catch (error) {
  operationFailed = true;
  operationError = error;
}
if (!keep) {
  try {
    brew("uninstall", "--formula", formula);
  } catch {
    /* not installed */
  }
  try {
    brew("untrust", "--formula", formula);
    brew("untrust", "--cask", cask);
    brew("untap", tap);
  } catch (error) {
    if (!operationFailed) throw error;
    console.error("Failed to untap after the test already failed:", error);
  }
}
if (operationFailed) throw operationError;
