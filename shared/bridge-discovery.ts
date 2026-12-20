import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Where the running app writes its bridge discovery file (bridge.json). Shared
 * by the Electron main process and the `omnisynth` CLI; Node-only.
 */
export function bridgeDir(overrideDir?: string): string {
  const explicit = typeof overrideDir === "string" ? overrideDir.trim() : "";
  if (explicit) return explicit;
  const envDir = process.env.OMNISYNTH_QA_USER_DATA_DIR?.trim();
  if (envDir) return envDir;
  switch (process.platform) {
    case "darwin":
      return join(homedir(), "Library", "Application Support", "OmniSynth");
    case "win32":
      return join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "OmniSynth");
    default:
      return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "omnisynth");
  }
}

export const DISCOVERY_FILE = "bridge.json";

export function discoveryPath(overrideDir?: string): string {
  return join(bridgeDir(overrideDir), DISCOVERY_FILE);
}
