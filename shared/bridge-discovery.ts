import { join } from "node:path";
import { resolveTrustedHomeDir } from "./ditto-cli-login.ts";

/**
 * Where the running app writes its bridge discovery file (bridge.json). Shared
 * by the Electron main process and the `omnisynth` CLI; Node-only.
 */
export function bridgeDir(overrideDir?: string): string {
  const explicit = typeof overrideDir === "string" ? overrideDir.trim() : "";
  if (explicit) return explicit;
  const envDir = process.env.OMNISYNTH_QA_USER_DATA_DIR?.trim();
  if (envDir) return envDir;
  const home = resolveTrustedHomeDir();
  switch (process.platform) {
    case "darwin":
      return join(home, "Library", "Application Support", "OmniSynth");
    case "win32":
      return join(home, "AppData", "Roaming", "OmniSynth");
    default:
      return join(home, ".config", "omnisynth");
  }
}

export const DISCOVERY_FILE = "bridge.json";

export function discoveryPath(overrideDir?: string): string {
  return join(bridgeDir(overrideDir), DISCOVERY_FILE);
}
