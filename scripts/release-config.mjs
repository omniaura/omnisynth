import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

function canonicalizePath(targetPath) {
  const abs = resolve(targetPath);
  const missing = [];
  let cur = abs;
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) return abs;
    missing.unshift(cur.slice(parent.endsWith(sep) ? parent.length : parent.length + 1));
    cur = parent;
  }
  const realBase = realpathSync.native(cur);
  return missing.length > 0 ? join(realBase, ...missing) : realBase;
}

export function parsePackageArgs(argv, cwd = process.cwd()) {
  let unsigned = false;
  let directoryOnly = false;
  let stageDir = null;
  let stagedDir = null;
  const repoRoot = canonicalizePath(cwd);
  const rootPrefix = repoRoot.endsWith(sep) ? repoRoot : `${repoRoot}${sep}`;
  const tmpPrefix = join(repoRoot, ".tmp") + sep;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--unsigned") unsigned = true;
    else if (arg === "--dir") directoryOnly = true;
    else if (arg === "--stage") {
      const value = argv[++i];
      if (!value || value.startsWith("-")) throw new Error("--stage requires a directory path.");
      stageDir = resolve(cwd, value);
      const canonicalStageDir = canonicalizePath(stageDir);
      const stagePrefix = canonicalStageDir.endsWith(sep) ? canonicalStageDir : `${canonicalStageDir}${sep}`;
      if (canonicalStageDir === repoRoot || repoRoot.startsWith(stagePrefix) || canonicalStageDir === sep) {
        throw new Error(`--stage directory must not be or enclose the repository root: ${stageDir}`);
      }
      if (canonicalStageDir.startsWith(rootPrefix) && !canonicalStageDir.startsWith(tmpPrefix)) {
        throw new Error(`--stage inside the repository must live under .tmp/: ${stageDir}`);
      }
    } else if (arg === "--staged") {
      const value = argv[++i];
      if (!value || value.startsWith("-")) throw new Error("--staged requires a directory path.");
      stagedDir = resolve(cwd, value);
    } else {
      throw new Error(`Unknown packaging option: ${arg}`);
    }
  }
  if (stageDir && stagedDir) throw new Error("Choose either --stage or --staged, not both.");
  return { unsigned, directoryOnly, stageDir, stagedDir };
}

export function validateStagedSnapshot(snapshotDir, { expectedSha, expectedVersion, unsigned }) {
  const requiredFiles = [
    "package.json",
    "dist/index.html",
    "dist-electron/main.js",
    "omnisynth-cli/cli/omnisynth.mjs",
    "omnisynth-cli/dist-cli/render-page/index.html",
    "license-resources/BUILD_SHA",
    "license-resources/LICENSE",
  ];
  for (const rel of requiredFiles) {
    if (!existsSync(join(snapshotDir, rel))) {
      throw new Error(`Staged package snapshot is missing required file: ${rel}`);
    }
  }
  const stagedSha = readFileSync(join(snapshotDir, "license-resources/BUILD_SHA"), "utf8").trim();
  if (expectedSha && stagedSha !== expectedSha.trim()) {
    throw new Error(`Staged snapshot BUILD_SHA (${stagedSha}) does not match checkout HEAD (${expectedSha.trim()}).`);
  }
  const stagedPkg = JSON.parse(readFileSync(join(snapshotDir, "package.json"), "utf8"));
  if (expectedVersion && stagedPkg.version !== expectedVersion) {
    throw new Error(`Staged snapshot version (${stagedPkg.version}) does not match package.json (${expectedVersion}).`);
  }
  if (stagedPkg.updatesEnabled !== !unsigned) {
    throw new Error(`Staged snapshot updatesEnabled (${String(stagedPkg.updatesEnabled)}) does not match signing mode (unsigned=${unsigned}).`);
  }
  return stagedPkg;
}

export function releaseConfig(env, { unsigned = false } = {}) {
  const config = JSON.parse(readFileSync(new URL("../electron-builder.json", import.meta.url), "utf8"));
  config.electronFuses = {
    ...(config.electronFuses ?? {}),
    // Unsigned arm64 bundles need an ad-hoc signature after flipping fuses; signed builds are signed by electron-builder right afterward.
    resetAdHocDarwinSignature: unsigned,
  };
  if (unsigned) {
    config.mac.identity = null;
    config.mac.notarize = false;
    config.forceCodeSigning = false;
    config.dmg = { sign: false };
  } else {
    if (!(env.CSC_LINK || env.CSC_NAME)) throw new Error("Developer ID signing requires CSC_LINK or CSC_NAME.");
    const apiCredentials = ["APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"];
    if (env.APPLE_ID || env.APPLE_APP_SPECIFIC_PASSWORD) throw new Error("Unset ambient Apple ID credentials; choose an explicit API key or keychain profile.");
    if (env.APPLE_KEYCHAIN_PROFILE) {
      if (apiCredentials.some((name) => env[name])) throw new Error("Choose only one notarization credential: API key or keychain profile.");
    } else {
      for (const name of apiCredentials) {
        if (!env[name]) throw new Error(`Signed release requires ${name}. Alternatively, unset all API credentials and use APPLE_KEYCHAIN_PROFILE.`);
      }
      if (!existsSync(env.APPLE_API_KEY)) throw new Error("APPLE_API_KEY must name a readable .p8 file.");
    }
    config.forceCodeSigning = true;
    config.dmg = { sign: true };
    config.mac.notarize = true;
    if (env.CSC_NAME) config.mac.identity = env.CSC_NAME;
  }
  return config;
}

/** Windows builds carry no certificate yet, so they are always unsigned (docs/MACOS_RELEASE.md, Windows). */
export function windowsConfig() {
  const config = JSON.parse(readFileSync(new URL("../electron-builder.json", import.meta.url), "utf8"));
  config.forceCodeSigning = false;
  config.win.icon = resolve(config.win.icon);
  config.nsis.include = resolve(config.nsis.include);
  return config;
}

// electron-builder's zip/notarization helpers spawn `ditto` by name. The
// @heyditto/cli executable must never shadow Apple's archive utility.
export function packagingEnv(env, unsigned) {
  return {
    ...env,
    PATH: [`/usr/bin`, `/bin`, `/usr/sbin`, `/sbin`, env.PATH].filter(Boolean).join(":"),
    CSC_IDENTITY_AUTO_DISCOVERY: unsigned ? "false" : "true",
  };
}
