import { existsSync, readFileSync } from "node:fs";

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

// electron-builder's zip/notarization helpers spawn `ditto` by name. The
// @heyditto/cli executable must never shadow Apple's archive utility.
export function packagingEnv(env, unsigned) {
  return {
    ...env,
    PATH: [`/usr/bin`, `/bin`, `/usr/sbin`, `/sbin`, env.PATH].filter(Boolean).join(":"),
    CSC_IDENTITY_AUTO_DISCOVERY: unsigned ? "false" : "true",
  };
}
