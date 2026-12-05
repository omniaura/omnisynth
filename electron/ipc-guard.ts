/**
 * Pure security guards for Electron IPC, navigation, local bridge host/attachment
 * policies, and desktop session network filtering. Kept free of Electron runtime
 * imports so it can be unit-tested directly under Node/Bun.
 */
import { realpathSync } from "node:fs";
import { isIP } from "node:net";
import { basename, resolve, sep } from "node:path";
import type { ProviderId } from "../shared/ipc";

export const VALID_PROVIDER_IDS: ReadonlySet<string> = new Set<ProviderId>([
  "ditto",
  "openrouter",
  "ollama",
  "claude-code",
  "codex",
  "opencode",
  "custom",
]);

/** Providers whose API keys may be stored/cleared from Settings via IPC. */
export const ALLOWED_SECRET_PROVIDERS: ReadonlySet<string> = new Set(["openrouter", "custom"]);

export function isValidProviderId(value: unknown): value is ProviderId {
  return typeof value === "string" && VALID_PROVIDER_IDS.has(value);
}

export function isAllowedSecretProvider(value: unknown): value is "openrouter" | "custom" {
  return typeof value === "string" && ALLOWED_SECRET_PROVIDERS.has(value);
}

/** Validate OMNISYNTH_QA_PORT as a strict TCP port number (1..65535) so commas/wildcards cannot inject remote-allow-origins. */
export function parseQaPort(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? String(port) : null;
}

/** Validate a custom OpenAI-compatible base URL: https anywhere, or http only to loopback, with no embedded credentials. */
export function validateCustomBaseUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw new Error("custom base URL is required");
  const u = URL.parse(raw.trim());
  if (!u) throw new Error("custom base URL is not a valid URL");
  if (u.username || u.password) throw new Error("custom base URL must not contain embedded credentials");
  const host = u.hostname.toLowerCase();
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) {
    throw new Error("custom base URL must use https:// (or http:// on localhost/127.0.0.1/[::1])");
  }
  return u.href.replace(/\/+$/, "");
}

/** Only http(s) URLs may be opened via shell.openExternal or window.open. */
export function isSafeExternalUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const u = URL.parse(raw);
  return Boolean(u && (u.protocol === "https:" || u.protocol === "http:"));
}

/** Strip directory separators, traversal and control characters from a suggested Save As filename. */
export function sanitizeSuggestedFilename(raw: unknown, fallback = "song.omnisynth.json"): string {
  if (typeof raw !== "string") return fallback;
  const base = basename(raw.replaceAll("\\", "/"))
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/^\.+/, "")
    .trim();
  return base || fallback;
}

/** True only for the app's own top-level UI page (exact file:// index.html in production, or DEV_URL origin in dev). */
export function isTrustedAppUrl(frameUrl: string, opts: { appIndexUrl: string; devUrl?: string }): boolean {
  const actual = URL.parse(frameUrl);
  if (!actual) return false;
  if (opts.devUrl) {
    const dev = URL.parse(opts.devUrl);
    return Boolean(dev && (dev.protocol === "http:" || dev.protocol === "https:") && actual.origin === dev.origin);
  }
  const expected = URL.parse(opts.appIndexUrl);
  return Boolean(expected && actual.protocol === "file:" && expected.protocol === "file:" && actual.host === expected.host && actual.pathname === expected.pathname);
}

/** Validate the HTTP Host header on the loopback bridge server to block DNS rebinding. */
export function isAllowedBridgeHost(hostHeader: string | undefined, port: number, opts: { strictLoopbackIp?: boolean } = {}): boolean {
  if (!hostHeader || !Number.isInteger(port) || port <= 0) return false;
  const normalized = hostHeader.trim().toLowerCase();
  if (normalized === `127.0.0.1:${port}`) return true;
  if (!opts.strictLoopbackIp && normalized === `localhost:${port}`) return true;
  return false;
}

const SENSITIVE_HOME_REL_DIRS = [
  ".ssh",
  ".aws",
  ".azure",
  ".gnupg",
  ".kube",
  ".docker",
  ".npm",
  ".cargo",
  ".claude",
  ".codex",
  ".ditto",
  ".t3/userdata",
  ".config/heyditto",
  ".config/omnisynth",
  ".config/gh",
  ".config/gcloud",
  ".config/opencode",
  ".local/share/opencode",
  "Library/Keychains",
  "Library/Cookies",
  "Library/Safari",
  "Library/Messages",
  "Library/Mail",
  "Library/Application Support/Ditto",
  "Library/Application Support/OmniSynth",
  "Library/Application Support/T3 Code",
  "Library/Application Support/Google/Chrome",
  "Library/Application Support/Firefox",
];

const SENSITIVE_XDG_CONFIG_SUBDIRS = ["heyditto", "omnisynth", "gh", "gcloud", "opencode"];
const SENSITIVE_SYSTEM_DIRS = ["/etc", "/private/etc", "/var/db", "/private/var/db"];

const SENSITIVE_BASENAMES = new Set([
  "secrets.json",
  "bridge.json",
  "auth.json",
  "credentials.json",
  "settings.json",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
]);

function isInsideDir(file: string, dir: string): boolean {
  const normFile = process.platform === "darwin" || process.platform === "win32" ? file.toLowerCase() : file;
  const normDir = process.platform === "darwin" || process.platform === "win32" ? dir.toLowerCase() : dir;
  const prefix = normDir.endsWith(sep) ? normDir : `${normDir}${sep}`;
  return normFile === normDir || normFile.startsWith(prefix);
}

export interface BridgeAttachmentPolicyOptions {
  home: string;
  userDataDir?: string;
  bridgeDataDir?: string;
  xdgConfigHome?: string;
  resolveReal?: (p: string) => string;
}

/**
 * Resolve a bridge attachment path (following symlinks) and check it against
 * sensitive/credential locations. Returns either `{ ok: true, realPath }` or
 * `{ ok: false, reason }`.
 */
export function resolveAllowedBridgeAttachmentPath(
  rawPath: unknown,
  opts: BridgeAttachmentPolicyOptions,
): { ok: true; realPath: string } | { ok: false; reason: string } {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    return { ok: false, reason: "attachment path must be a non-empty string" };
  }
  const resolveReal = opts.resolveReal ?? ((p: string) => realpathSync(p));
  let real: string;
  try {
    real = resolveReal(resolve(rawPath));
  } catch {
    return { ok: false, reason: `attachment is not readable: ${basename(rawPath)}` };
  }
  const canonicalDir = (d: string | undefined): string | null => {
    if (!d) return null;
    try {
      return resolveReal(resolve(d));
    } catch {
      return resolve(d);
    }
  };
  for (const dir of [canonicalDir(opts.userDataDir), canonicalDir(opts.bridgeDataDir)]) {
    if (dir && isInsideDir(real, dir)) return { ok: false, reason: "access to OmniSynth application data is blocked" };
  }
  for (const sysDir of SENSITIVE_SYSTEM_DIRS) {
    const blocked = canonicalDir(sysDir) ?? sysDir;
    if (isInsideDir(real, blocked)) return { ok: false, reason: `access to system directory (${sysDir}) is blocked` };
  }
  const home = canonicalDir(opts.home) ?? resolve(opts.home);
  for (const rel of SENSITIVE_HOME_REL_DIRS) {
    const blocked = canonicalDir(resolve(home, rel)) ?? resolve(home, rel);
    if (isInsideDir(real, blocked)) return { ok: false, reason: `access to sensitive directory (~/${rel}) is blocked` };
  }
  const xdgConfig = canonicalDir(opts.xdgConfigHome);
  if (xdgConfig) {
    for (const sub of SENSITIVE_XDG_CONFIG_SUBDIRS) {
      const blocked = canonicalDir(resolve(xdgConfig, sub)) ?? resolve(xdgConfig, sub);
      if (isInsideDir(real, blocked)) return { ok: false, reason: `access to sensitive config directory (${sub}) is blocked` };
    }
  }
  const base = basename(real);
  const lower = base.toLowerCase();
  if (base.startsWith(".")) return { ok: false, reason: `access to hidden dotfiles (${base}) is blocked` };
  if (SENSITIVE_BASENAMES.has(lower)) return { ok: false, reason: `access to sensitive file (${base}) is blocked` };
  return { ok: true, realPath: real };
}

/** Check whether a bridge attachment path is blocked; returns the block reason or null if permitted. */
export function isBlockedBridgeAttachmentPath(rawPath: unknown, opts: BridgeAttachmentPolicyOptions): string | null {
  const res = resolveAllowedBridgeAttachmentPath(rawPath, opts);
  return res.ok ? null : res.reason;
}

function isPublicHttpsHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".home.arpa") || !h.includes(".")) {
    return false;
  }
  if (isIP(h.includes("%") ? h.slice(0, h.indexOf("%")) : h) !== 0) return false;
  if (/^(?:0x[\da-f]+|\d+)(?:\.(?:0x[\da-f]+|\d+))*$/i.test(h) || h.includes(":")) return false;
  return true;
}

/**
 * Filter outbound network requests initiated by the desktop app's /strudel/ iframe
 * (or any unattributed worker): allow GET/HEAD to /strudel/* on the bridge origin
 * and public HTTPS sample hosts; block bridge API routes, non-GET methods,
 * WebSockets, plain HTTP, file://, and internal/IP hosts.
 */
export function isBlockedStrudelFrameRequest(requestUrl: string, method: string, bridgeOrigin: string): boolean {
  const u = URL.parse(requestUrl);
  if (!u) return true;
  if (u.protocol === "data:" || u.protocol === "blob:") return false;
  const upperMethod = method.toUpperCase();
  if (upperMethod !== "GET" && upperMethod !== "HEAD") return true;
  if (bridgeOrigin && u.origin === bridgeOrigin) {
    return !u.pathname.startsWith("/strudel/");
  }
  if (u.protocol !== "https:") return true;
  return !isPublicHttpsHost(u.hostname);
}

export interface DesktopRequestContext {
  url: string;
  method: string;
  resourceType?: string;
  frameUrl?: string;
  parentFrameUrl?: string;
  bridgeOrigin?: string;
  appIndexUrl: string;
  devUrl?: string;
}

/**
 * Session-level outbound request policy for the desktop Electron window.
 * Covers the main frame, subframes (/strudel/ and /hydra/), and any workers/worklets
 * whose `details.frame` may be absent.
 */
export function isBlockedDesktopSessionRequest(ctx: DesktopRequestContext): boolean {
  const u = URL.parse(ctx.url);
  if (!u) return true;
  if (u.protocol === "devtools:" || u.protocol === "chrome-extension:") return false;
  if (ctx.devUrl) {
    const dev = URL.parse(ctx.devUrl);
    const sourceUrl = ctx.resourceType === "mainFrame" ? ctx.url : ctx.frameUrl;
    if (
      dev && sourceUrl &&
      isTrustedAppUrl(sourceUrl, { appIndexUrl: ctx.appIndexUrl, devUrl: ctx.devUrl }) &&
      u.host === dev.host &&
      (u.protocol === "http:" || u.protocol === "https:" || u.protocol === "ws:" || u.protocol === "wss:")
    ) {
      return false;
    }
  }
  if (u.protocol === "data:" || u.protocol === "blob:") return false;

  const appOpts = { appIndexUrl: ctx.appIndexUrl, devUrl: ctx.devUrl };
  const upperMethod = ctx.method.toUpperCase();

  if (ctx.resourceType === "mainFrame") {
    return !isTrustedAppUrl(ctx.url, appOpts);
  }

  const isFromMain = Boolean(ctx.frameUrl && isTrustedAppUrl(ctx.frameUrl, appOpts));
  const isFromHydra = Boolean(ctx.bridgeOrigin && ctx.frameUrl?.startsWith(`${ctx.bridgeOrigin}/hydra/`));

  if (ctx.resourceType === "subFrame") {
    const parentIsMain = isFromMain || Boolean(ctx.parentFrameUrl && isTrustedAppUrl(ctx.parentFrameUrl, appOpts));
    if (!parentIsMain || upperMethod !== "GET" || !ctx.bridgeOrigin || u.origin !== ctx.bridgeOrigin) return true;
    return !(u.pathname.startsWith("/strudel/") || u.pathname.startsWith("/hydra/"));
  }

  if (isFromMain) {
    if (u.protocol === "file:") return false;
    if (upperMethod !== "GET" && upperMethod !== "HEAD") return true;
    if (ctx.bridgeOrigin && u.origin === ctx.bridgeOrigin) {
      return !(u.pathname.startsWith("/strudel/") || u.pathname.startsWith("/hydra/"));
    }
    return u.protocol !== "https:" || !isPublicHttpsHost(u.hostname);
  }

  if (isFromHydra) {
    if (upperMethod !== "GET" && upperMethod !== "HEAD") return true;
    return !(ctx.bridgeOrigin && u.origin === ctx.bridgeOrigin && u.pathname.startsWith("/hydra/"));
  }

  // Strudel iframe, AudioWorklets, and any unattributed Web Worker (frame === null).
  return isBlockedStrudelFrameRequest(ctx.url, ctx.method, ctx.bridgeOrigin ?? "");
}
