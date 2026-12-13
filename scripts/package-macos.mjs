import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { parsePackageArgs, releaseConfig, packagingEnv, validateStagedSnapshot } from "./release-config.mjs";
import { withCleanup } from "./with-cleanup.mjs";
import { prepareSource } from "./prepare-source.mjs";
import { buildCli } from "./build-cli.mjs";

if (process.platform !== "darwin") throw new Error("macOS packaging must run on a Mac.");
const { unsigned, directoryOnly, stageDir, stagedDir } = parsePackageArgs(process.argv.slice(2));
const sourceSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
const pkg = JSON.parse(readFileSync("package.json", "utf8"));

async function stageSnapshot(snapshot) {
  mkdirSync(snapshot, { recursive: true });
  const resources = join(snapshot, "license-resources");
  prepareSource(resources);
  writeFileSync(join(resources, "BUILD_SHA"), sourceSha);
  // The `omnisynth` CLI ships inside app.asar (covered by ElectronAsarIntegrity):
  // precompiled JS plus the render page, run by the app's own Electron through
  // Resources/bin/omnisynth.
  const cli = join(snapshot, "omnisynth-cli");
  await buildCli({ out: cli });
  for (const dir of ["dist", "dist-electron"]) cpSync(dir, join(snapshot, dir), { recursive: true });
  const metadata = Object.fromEntries(["name", "productName", "version", "description", "type", "main", "license"].map((key) => [key, pkg[key]]));
  writeFileSync(join(snapshot, "package.json"), JSON.stringify({ ...metadata, updatesEnabled: !unsigned, private: true, dependencies: {} }, null, 2));
}

if (stageDir) {
  // Stage build and licensing inputs in a secret-free step before signing credentials enter the environment.
  // Never recursively delete a caller-supplied path; refuse to overwrite any existing file or directory.
  mkdirSync(dirname(stageDir), { recursive: true });
  mkdirSync(stageDir);
  await stageSnapshot(stageDir);
  console.log(`OmniSynth package snapshot staged at ${stageDir} (unsigned=${unsigned}).`);
  process.exit(0);
}

const config = releaseConfig(process.env, { unsigned });
// Check the environment inherited by builder, after overriding ambient CLI
// shadowing. Rejecting the caller's PATH would defeat this compatibility fix.
Object.assign(process.env, packagingEnv(process.env, unsigned));
if (execFileSync("/usr/bin/which", ["ditto"], { encoding: "utf8" }).trim() !== "/usr/bin/ditto") {
  throw new Error("Apple's /usr/bin/ditto must be the archive utility.");
}
// Package only the compiled app, with no workspace dependencies or credentials.
// Vite bundles both main/preload dependencies; Electron is provided by builder.
let snapshot;
let ownsSnapshot = false;
if (stagedDir) {
  validateStagedSnapshot(stagedDir, { expectedSha: sourceSha, expectedVersion: pkg.version, unsigned });
  snapshot = stagedDir;
} else {
  mkdirSync(".tmp", { recursive: true });
  snapshot = mkdtempSync(resolve(".tmp/omnisynth-package-"));
  ownsSnapshot = true;
}
await withCleanup(async () => {
  if (!stagedDir) await stageSnapshot(snapshot);
  const resources = join(snapshot, "license-resources");
  config.directories = { app: snapshot, output: resolve(directoryOnly ? "release/dir" : "release"), buildResources: resolve("build") };
  config.mac.icon = resolve(config.mac.icon);
  config.mac.entitlements = resolve(config.mac.entitlements);
  config.mac.entitlementsInherit = resolve(config.mac.entitlementsInherit);
  config.extraResources = [
    { from: resources, to: "licensing" },
    { from: resolve("build/bin/omnisynth"), to: "bin/omnisynth" },
  ];
  const { build, Platform, Arch } = await import("electron-builder");
  const targets = directoryOnly ? ["dir"] : ["dmg", "zip"];
  console.log(`OmniSynth release: signing=${!unsigned} notarization=${!unsigned}`);
  await build({ config, targets: Platform.MAC.createTarget(targets, Arch.arm64), publish: "never" });
  if (!unsigned && targets.includes("dmg")) {
    // Builder notarizes and staples the app before making the ZIP. The DMG
    // also needs its own ticket so Gatekeeper can assess it offline.
    const dmg = join(config.directories.output, `OmniSynth-${pkg.version}-mac-arm64.dmg`);
    const credentials = process.env.APPLE_KEYCHAIN_PROFILE
      ? ["--keychain-profile", process.env.APPLE_KEYCHAIN_PROFILE,
        ...(process.env.APPLE_KEYCHAIN ? ["--keychain", process.env.APPLE_KEYCHAIN] : [])]
      : ["--key", process.env.APPLE_API_KEY, "--key-id", process.env.APPLE_API_KEY_ID,
        "--issuer", process.env.APPLE_API_ISSUER];
    const result = JSON.parse(execFileSync("/usr/bin/xcrun", [
      "notarytool", "submit", dmg, ...credentials, "--wait", "--output-format", "json",
    ], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }));
    if (result.status !== "Accepted") {
      throw new Error(`DMG notarization returned ${result.status} (submission ${result.id}).`);
    }
    execFileSync("/usr/bin/xcrun", ["stapler", "staple", dmg], { stdio: "inherit" });
  }
}, ownsSnapshot ? [() => rmSync(snapshot, { recursive: true, force: true })] : []);
