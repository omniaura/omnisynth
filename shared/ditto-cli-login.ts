import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The heyditto CLI login (`heyditto login`), read-only. Shared by the Electron
 * main process and the `omnisynth` CLI; Node-only. Never log the key.
 */
export interface HeydittoCliConfig {
  apiKey?: string;
  defaultEndpoint?: string;
}

export function heydittoConfigDir(): string {
  return process.env.DITTO_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "heyditto", "cli");
}

export function readHeydittoCliConfig(): HeydittoCliConfig | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(heydittoConfigDir(), "config.json"), "utf-8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return parsed as HeydittoCliConfig;
  } catch {
    return undefined;
  }
}

export function dittoRouterBase(): string {
  return (process.env.DITTO_ROUTER_BASE || "https://router.heyditto.ai").replace(/\/+$/, "");
}

export function dittoApiBase(): string {
  return (process.env.DITTO_API_BASE || "https://api.heyditto.ai").replace(/\/+$/, "");
}
