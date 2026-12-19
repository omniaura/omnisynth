import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { validateServiceBaseUrl } from "./http.ts";

/**
 * The heyditto CLI login (`heyditto login`), read-only. Shared by the Electron
 * main process and the `omnisynth` CLI; Node-only. Never log the key.
 */
export interface HeydittoCliConfig {
  apiKey?: string;
  defaultEndpoint?: string;
}

const MAX_CLI_CONFIG_BYTES = 64 * 1024;

function trustedUserHome(): string {
  try {
    const info = userInfo();
    if (info && typeof info.homedir === "string" && info.homedir.trim()) return info.homedir;
  } catch {
    /* fallback to os.homedir() */
  }
  return homedir();
}

export function heydittoConfigDir(): string {
  return process.env.DITTO_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || join(trustedUserHome(), ".config"), "heyditto", "cli");
}

export function readHeydittoCliConfig(): HeydittoCliConfig | undefined {
  const file = join(heydittoConfigDir(), "config.json");
  let fd: number | undefined;
  try {
    const pre = lstatSync(file);
    if (pre.isSymbolicLink() || !pre.isFile() || pre.size > MAX_CLI_CONFIG_BYTES) return undefined;
    const flags =
      constants.O_RDONLY |
      (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0) |
      (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0);
    fd = openSync(file, flags);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_CLI_CONFIG_BYTES) return undefined;
    const buf = Buffer.alloc(MAX_CLI_CONFIG_BYTES + 1);
    let total = 0;
    while (total < buf.length) {
      const n = readSync(fd, buf, total, buf.length - total, null);
      if (n <= 0) break;
      total += n;
    }
    if (total > MAX_CLI_CONFIG_BYTES) return undefined;
    const parsed: unknown = JSON.parse(buf.subarray(0, total).toString("utf-8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const rec = parsed as Record<string, unknown>;
    const out: HeydittoCliConfig = {};
    if (Object.hasOwn(rec, "apiKey") && typeof rec.apiKey === "string") {
      const trimmedKey = rec.apiKey.trim();
      if (trimmedKey) out.apiKey = trimmedKey;
    }
    if (Object.hasOwn(rec, "defaultEndpoint") && typeof rec.defaultEndpoint === "string") {
      const trimmedEndpoint = rec.defaultEndpoint.trim();
      if (trimmedEndpoint) out.defaultEndpoint = trimmedEndpoint;
    }
    return out;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore cleanup errors */
      }
    }
  }
}

export function dittoRouterBase(): string {
  return validateServiceBaseUrl(process.env.DITTO_ROUTER_BASE || "https://router.heyditto.ai", "DITTO_ROUTER_BASE");
}

export function dittoApiBase(): string {
  return validateServiceBaseUrl(process.env.DITTO_API_BASE || "https://api.heyditto.ai", "DITTO_API_BASE");
}
