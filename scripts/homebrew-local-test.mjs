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
import { renderHomebrew } from "./homebrew-formula.mjs";

const keep = process.argv.includes("--keep");
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const tarball = resolve(`release/omnisynth-cli-${version}.tar.gz`);
if (!existsSync(tarball)) throw new Error(`${tarball} is missing; run node scripts/build-cli.mjs --tarball`);
const sha256 = createHash("sha256").update(readFileSync(tarball)).digest("hex");
const env = { ...process.env, HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_INSTALL_FROM_API: "1", HOMEBREW_NO_ENV_HINTS: "1", HOMEBREW_DEVELOPER: "1" };
const brew = (...args) => {
  console.log(`$ brew ${args.join(" ")}`);
  execFileSync("brew", args, { stdio: "inherit", env });
};
const TAP = "omniaura/omnisynth-local";
const tapDir = join(execFileSync("brew", ["--repository"], { encoding: "utf8", env }).trim(), "Library", "Taps", "omniaura", "homebrew-omnisynth-local");
if (!existsSync(tapDir)) brew("tap-new", "--no-git", TAP);
mkdirSync(join(tapDir, "Formula"), { recursive: true });
mkdirSync(join(tapDir, "Casks"), { recursive: true });
writeFileSync(join(tapDir, "Formula", "omnisynth.rb"), renderHomebrew("formula", { version, sha256, url: `file://${tarball.split("/").map(encodeURIComponent).join("/")}` }));
writeFileSync(join(tapDir, "Casks", "omnisynth-app.rb"), renderHomebrew("cask", { version, sha256: "0".repeat(64) }));
let operationError;
let operationFailed = false;
try {
  brew("install", "--build-from-source", `${TAP}/omnisynth`);
  brew("test", `${TAP}/omnisynth`);
  brew("audit", "--strict", `${TAP}/omnisynth`);
  brew("style", TAP);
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
    brew("uninstall", `${TAP}/omnisynth`);
  } catch {
    /* not installed */
  }
  try {
    brew("untap", TAP);
  } catch (error) {
    if (!operationFailed) throw error;
    console.error("Failed to untap after the test already failed:", error);
  }
}
if (operationFailed) throw operationError;
