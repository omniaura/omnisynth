import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve, sep } from "node:path";
import { validateServiceBaseUrl } from "./http.ts";
import { isInternalHost } from "./net.ts";

/**
 * The heyditto CLI login (`heyditto login`), read-only. Shared by the Electron
 * main process and the `omnisynth` CLI; Node-only. Never log the key.
 */
export interface HeydittoCliConfig {
  apiKey?: string;
  defaultEndpoint?: string;
}

const MAX_CLI_CONFIG_BYTES = 64 * 1024;
const PACKAGED_CLI_SYMBOL = Symbol.for("omnisynth.packagedCli");
const DEFAULT_DITTO_ROUTER_BASE = "https://router.heyditto.ai";
const DEFAULT_DITTO_API_BASE = "https://api.heyditto.ai";

function isPackagedBundledCli(): boolean {
  return Boolean((globalThis as Record<PropertyKey, unknown>)[PACKAGED_CLI_SYMBOL]);
}

export function resolveTrustedHomeDir(): string {
  try {
    const osHome = userInfo().homedir;
    if (osHome && osHome.trim()) return osHome;
  } catch {
    /* fallback when OS account lookup is unavailable */
  }
  return homedir();
}

export function hasUnsafeSymlinkAncestor(filePath: string, opts: { allowMissing?: boolean } = {}): boolean {
  const abs = resolve(filePath);
  const parts = abs.split(sep);
  let cur = abs.startsWith(sep) ? sep : parts[0] || "";
  for (let i = 1; i < parts.length - 1; i++) {
    const seg = parts[i];
    if (!seg) continue;
    cur = cur === sep ? `${sep}${seg}` : `${cur}${sep}${seg}`;
    if (process.platform === "darwin" && (cur === "/tmp" || cur === "/var" || cur === "/etc")) {
      continue;
    }
    try {
      const st = lstatSync(cur);
      if (st.isSymbolicLink() || !st.isDirectory()) return true;
    } catch (err) {
      if (opts.allowMissing && (err as NodeJS.ErrnoException)?.code === "ENOENT") {
        break;
      }
      return true;
    }
  }
  return false;
}

/**
 * Return `value` only when it is a non-empty, control-char-free absolute directory path
 * without UNC/device prefixes (`//`, `\\`) or `..` traversal segments. Per the XDG Base
 * Directory Specification, relative XDG paths must be ignored rather than redirecting
 * config/cache state into the current working directory.
 */
export function resolveAbsoluteEnvDir(
  value: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (typeof value !== "string" || !value || /[\u0000-\u001f\u007f]/.test(value)) return undefined;
  if (/^[/\\]{2}|^\\/.test(value)) return undefined;
  const isWinAbs = /^[A-Za-z]:[\\/]/.test(value);
  const isPosixAbs = value.startsWith("/");
  if (platform === "win32" ? !isWinAbs : !isPosixAbs) return undefined;
  const rest = isWinAbs ? value.slice(2) : value;
  for (const seg of rest.split(/[\\/]/)) {
    if (seg === "..") return undefined;
    if (platform === "win32") {
      // Win32 path normalization strips trailing spaces/dots, turning `.. `, `...`, or `.. .` into traversal.
      const trimmed = seg.replace(/[ .]+$/, "");
      if (seg.replace(/ +$/, "") === ".." || (seg.length >= 2 && trimmed === "" && seg.includes(".."))) {
        return undefined;
      }
    }
  }
  return value;
}

export function heydittoConfigDir(): string {
  if (isPackagedBundledCli()) {
    return join(resolveTrustedHomeDir(), ".config", "heyditto", "cli");
  }
  const explicit = resolveAbsoluteEnvDir(process.env.DITTO_CONFIG_DIR);
  if (explicit) return explicit;
  const xdgConfig = resolveAbsoluteEnvDir(process.env.XDG_CONFIG_HOME);
  return join(xdgConfig || join(resolveTrustedHomeDir(), ".config"), "heyditto", "cli");
}

export function readHeydittoCliConfig(): HeydittoCliConfig | undefined {
  const file = join(heydittoConfigDir(), "config.json");
  let fd: number | undefined;
  try {
    if (hasUnsafeSymlinkAncestor(file)) return undefined;
    const pre = lstatSync(file);
    if (pre.isSymbolicLink() || !pre.isFile() || pre.size > MAX_CLI_CONFIG_BYTES) return undefined;
    const flags =
      constants.O_RDONLY |
      (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0) |
      (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0);
    fd = openSync(file, flags);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_CLI_CONFIG_BYTES) return undefined;
    if (hasUnsafeSymlinkAncestor(file)) return undefined;
    const post = lstatSync(file);
    if (post.isSymbolicLink() || !post.isFile() || post.dev !== st.dev || post.ino !== st.ino) return undefined;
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

function validateDittoServiceBase(raw: string, label: string): string {
  const normalized = validateServiceBaseUrl(raw, label);
  const u = new URL(normalized);
  const host = u.hostname.toLowerCase();
  const isExplicitLoopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  if (!isExplicitLoopback && isInternalHost(host)) {
    throw new Error(`${label} must not target private, link-local, or internal hosts`);
  }
  return normalized;
}

export function dittoRouterBase(): string {
  if (isPackagedBundledCli()) return DEFAULT_DITTO_ROUTER_BASE;
  return validateDittoServiceBase(process.env.DITTO_ROUTER_BASE || DEFAULT_DITTO_ROUTER_BASE, "DITTO_ROUTER_BASE");
}

export function dittoApiBase(): string {
  if (isPackagedBundledCli()) return DEFAULT_DITTO_API_BASE;
  return validateDittoServiceBase(process.env.DITTO_API_BASE || DEFAULT_DITTO_API_BASE, "DITTO_API_BASE");
}
