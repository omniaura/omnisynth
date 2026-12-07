/**
 * Pure security guards for Electron IPC, navigation, local bridge host/attachment
 * policies, and desktop session network filtering. Kept free of Electron runtime
 * imports so it can be unit-tested directly under Node/Bun.
 */
import type { LookupAddress } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { basename, isAbsolute, resolve, sep } from "node:path";
import type { ChatRequest, ProviderId } from "../shared/ipc";
import { validateDeviceVerificationUrl, validateDittoExternalUrl, validateServiceBaseUrl } from "../shared/http.ts";
import { isInternalHost, isInternalIp } from "../shared/net.ts";

export { isInternalIp, validateDeviceVerificationUrl, validateDittoExternalUrl };

export const MAX_CHAT_MESSAGES = 512;
export const MAX_CHAT_TOOLS = 256;
export const MAX_SECRET_VALUE_CHARS = 8192;
export const MAX_IPC_IDENTIFIER_CHARS = 256;
export const MAX_BRIDGE_PROMPT_CHARS = 64_000;
export const MAX_BRIDGE_ATTACHMENT_ID_CHARS = 64;
export const MAX_BRIDGE_INLINE_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_BRIDGE_TOTAL_INLINE_BYTES = 60 * 1024 * 1024;
// 80 MiB accommodates a 50 MiB base64 audio/image attachment (~67 MiB) plus messages and tool schemas.
export const MAX_CHAT_REQUEST_BYTES = 80 * 1024 * 1024;

/** Compute the real decoded byte length of an inline bridge attachment (never trusting client-supplied `size`). */
export function computeInlineAttachmentBytes(kind: "image" | "audio" | "text", data: string): number {
  if (kind === "text") return Buffer.byteLength(data, "utf8");
  const stripped = data.replace(/\s+/g, "");
  const padding = stripped.endsWith("==") ? 2 : stripped.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((stripped.length * 3) / 4) - padding);
}

/**
 * Charge the exact JSON-escaped UTF-8 byte length of a JS string (including enclosing quotes)
 * against `budget`, stopping early as soon as `budget.remaining < 0` so control-character or
 * multibyte payloads cannot amplify pre-stringify allocations.
 */
function consumeJsonStringBytes(str: string, budget: { remaining: number }): boolean {
  budget.remaining -= 2; // opening and closing quotes
  if (budget.remaining < 0) return true;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    let cost: number;
    if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) {
      cost = 2; // \", \\, \b, \t, \n, \f, \r
    } else if (code < 0x20) {
      cost = 6; // \u00xx
    } else if (code < 0x80) {
      cost = 1;
    } else if (code < 0x800) {
      cost = 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          cost = 4; // valid UTF-16 surrogate pair -> 4-byte UTF-8 sequence
          i++;
        } else {
          cost = 6; // lone high surrogate -> \udxxx
        }
      } else {
        cost = 6; // trailing lone high surrogate -> \udxxx
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      cost = 6; // lone low surrogate -> \udxxx
    } else {
      cost = 3; // 3-byte UTF-8 BMP character
    }
    budget.remaining -= cost;
    if (budget.remaining < 0) return true;
  }
  return false;
}

function estimateJsonSizeExceeded(value: unknown, budget: { remaining: number }, depth = 0): boolean {
  if (depth > 32) return true;
  if (value === null || value === undefined) {
    budget.remaining -= 4;
    return budget.remaining < 0;
  }
  const t = typeof value;
  if (t === "string") {
    return consumeJsonStringBytes(value as string, budget);
  }
  if (t === "number") {
    budget.remaining -= String(value).length;
    return budget.remaining < 0;
  }
  if (t === "boolean") {
    budget.remaining -= value ? 4 : 5;
    return budget.remaining < 0;
  }
  if (Array.isArray(value)) {
    budget.remaining -= 2;
    if (budget.remaining < 0) return true;
    for (let i = 0; i < value.length; i++) {
      if (i > 0) {
        budget.remaining -= 1; // comma
        if (budget.remaining < 0) return true;
      }
      if (estimateJsonSizeExceeded(value[i], budget, depth + 1)) return true;
    }
    return false;
  }
  if (t === "object") {
    budget.remaining -= 2;
    if (budget.remaining < 0) return true;
    let first = true;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      if (!first) {
        budget.remaining -= 1; // comma
        if (budget.remaining < 0) return true;
      }
      first = false;
      if (consumeJsonStringBytes(k, budget)) return true;
      budget.remaining -= 1; // colon
      if (budget.remaining < 0) return true;
      if (estimateJsonSizeExceeded(v, budget, depth + 1)) return true;
    }
    return false;
  }
  return false;
}

/**
 * Validate an IPC inference chat request and serialize its JSON body within a hard byte cap.
 * Rejects malformed message/tool entries and oversized payloads before JSON.stringify allocates.
 */
export function buildBoundedChatBody(
  req: ChatRequest,
  maxBytes = MAX_CHAT_REQUEST_BYTES,
): { body: Record<string, unknown>; serialized: string } {
  if (typeof req.model !== "string" || !req.model.trim() || req.model.length > 256) {
    throw new Error("inference model is required");
  }
  if (!Array.isArray(req.messages) || req.messages.length > MAX_CHAT_MESSAGES) {
    throw new Error(`inference messages must be an array of at most ${MAX_CHAT_MESSAGES} messages`);
  }
  for (let i = 0; i < req.messages.length; i++) {
    const m = req.messages[i] as unknown;
    if (!m || typeof m !== "object" || Array.isArray(m)) {
      throw new Error(`inference messages[${i}] must be an object`);
    }
    const role = (m as { role?: unknown }).role;
    if (typeof role !== "string" || !role.trim() || role.length > 64) {
      throw new Error(`inference messages[${i}].role must be a non-empty string`);
    }
  }
  if (req.requestId !== undefined && (typeof req.requestId !== "string" || req.requestId.length > 256)) {
    throw new Error("inference requestId must be a string up to 256 characters");
  }
  if (req.tools !== undefined) {
    if (!Array.isArray(req.tools) || req.tools.length > MAX_CHAT_TOOLS) {
      throw new Error(`inference tools must be an array of at most ${MAX_CHAT_TOOLS} entries`);
    }
    for (let i = 0; i < req.tools.length; i++) {
      const tool = req.tools[i] as unknown;
      if (!tool || typeof tool !== "object" || Array.isArray(tool)) {
        throw new Error(`inference tools[${i}] must be an object`);
      }
    }
  }
  if (req.temperature !== undefined && (typeof req.temperature !== "number" || !Number.isFinite(req.temperature) || req.temperature < 0 || req.temperature > 2)) {
    throw new Error("inference temperature must be a finite number between 0 and 2");
  }
  if (req.max_tokens !== undefined && (typeof req.max_tokens !== "number" || !Number.isInteger(req.max_tokens) || req.max_tokens < 1 || req.max_tokens > 1_000_000)) {
    throw new Error("inference max_tokens must be a positive integer");
  }
  const body: Record<string, unknown> = {
    model: req.model,
    messages: req.messages,
  };
  if (req.temperature !== undefined) body.temperature = req.temperature;
  if (req.max_tokens) body.max_tokens = req.max_tokens;
  if (req.tools?.length) {
    body.tools = req.tools;
    body.tool_choice = req.tool_choice ?? "auto";
    body.parallel_tool_calls = true;
  }
  if (req.response_format) body.response_format = req.response_format;
  if (estimateJsonSizeExceeded(body, { remaining: maxBytes })) {
    throw new Error(`inference request exceeds maximum payload size of ${Math.round(maxBytes / (1024 * 1024))} MiB`);
  }
  const serialized = JSON.stringify(body);
  if (Buffer.byteLength(serialized, "utf8") > maxBytes) {
    throw new Error(`inference request exceeds maximum payload size of ${Math.round(maxBytes / (1024 * 1024))} MiB`);
  }
  return { body, serialized };
}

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

/** Validate an OpenAI-compatible or Ditto API base URL: https anywhere, or http only to loopback, with no embedded credentials or query/fragment. */
export function validateCustomBaseUrl(raw: unknown): string {
  return validateServiceBaseUrl(raw, "custom base URL");
}

export const MAX_DEEP_LINK_URL_BYTES = 16 * 1024;
export const MAX_DEEP_LINK_PROMPT_CHARS = 4000;
export const MAX_DEEP_LINK_SOURCE_CHARS = 120;
export const MAX_PENDING_GENERATE = 16;

export interface ParsedGenerateDeepLink {
  prompt: string;
  mode?: "new" | "iterate";
  source: string;
}

/** Parse and bound an `omnisynth://generate` deep link, rejecting oversized or malformed URLs. */
export function parseGenerateDeepLink(raw: unknown, protocol = "omnisynth"): ParsedGenerateDeepLink | null {
  if (typeof raw !== "string" || !raw || Buffer.byteLength(raw, "utf8") > MAX_DEEP_LINK_URL_BYTES) return null;
  const u = URL.parse(raw);
  if (!u || u.protocol !== `${protocol}:`) return null;
  const action = u.hostname || u.pathname.replace(/^\/+/, "");
  if (action !== "generate") return null;
  const prompt = (u.searchParams.get("prompt") ?? "").slice(0, MAX_DEEP_LINK_PROMPT_CHARS);
  const rawMode = u.searchParams.get("mode");
  const mode = rawMode === "iterate" ? ("iterate" as const) : rawMode === "new" ? ("new" as const) : undefined;
  const rawSource = (u.searchParams.get("source") ?? "deep-link")
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ")
    .trim()
    .slice(0, MAX_DEEP_LINK_SOURCE_CHARS);
  return { prompt, mode, source: rawSource || "deep-link" };
}

export class FileTooLargeError extends Error {
  readonly actualBytes: number;
  readonly maxBytes: number;
  constructor(filePath: string, actualBytes: number, maxBytes: number) {
    super(`${basename(filePath)} exceeds maximum size of ${maxBytes} bytes`);
    this.name = "FileTooLargeError";
    this.actualBytes = actualBytes;
    this.maxBytes = maxBytes;
  }
}

export interface DittoEndpointCandidate {
  id: string;
  slug: string;
  name: string;
  model: string;
  modelMode?: string;
  recordEnabled?: boolean;
}

/**
 * Select a reusable OmniSynth Ditto endpoint only when privacy guarantees hold:
 * `omnisynth*` slug, matching model, passthrough mode, and memory recording off.
 * Endpoints omitting `modelMode`/`recordEnabled` are accepted only when they match
 * the endpoint previously provisioned by this app.
 */
export function selectPrivateOmnisynthEndpoint<T extends DittoEndpointCandidate>(
  endpoints: T[],
  model: string,
  ownedEndpoint?: { id?: string; slug?: string },
): T | undefined {
  return endpoints.find((e) => {
    if (!e || typeof e.slug !== "string" || !e.slug.startsWith("omnisynth") || e.model !== model) return false;
    const ours = Boolean(ownedEndpoint && ownedEndpoint.id && e.id === ownedEndpoint.id && e.slug === ownedEndpoint.slug);
    const modeOk = e.modelMode === "passthrough" || (e.modelMode === undefined && ours);
    const recordOk = e.recordEnabled === false || (e.recordEnabled === undefined && ours);
    return modeOk && recordOk;
  });
}

/** Clamp device-login polling timeout (30..1800 s) and interval (2..30 s) from API responses. */
export function clampDeviceLoginTiming(expiresIn: unknown, interval: unknown): { expiresInSec: number; intervalMs: number } {
  const rawExp = typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 600;
  const rawInt = typeof interval === "number" && Number.isFinite(interval) && interval > 0 ? interval : 5;
  return {
    expiresInSec: Math.max(30, Math.min(1800, rawExp)),
    intervalMs: Math.max(2, Math.min(30, rawInt)) * 1000,
  };
}

/**
 * Safely read a regular file up to `maxBytes` without blocking on FIFOs/devices
 * or falling prey to a stat->read TOCTOU swap/growth race.
 * Pass `{ noFollow: true }` to refuse symlinks (`lstatSync` + `O_NOFOLLOW`).
 */
export function readRegularFileBounded(filePath: string, maxBytes: number, opts: { noFollow?: boolean } = {}): Buffer {
  const pre = opts.noFollow ? lstatSync(filePath) : statSync(filePath);
  if (opts.noFollow && pre.isSymbolicLink()) throw new Error(`${basename(filePath)}: symlinks are not allowed`);
  if (!pre.isFile()) throw new Error(`${basename(filePath)}: not a regular file`);
  if (pre.size > maxBytes) throw new FileTooLargeError(filePath, pre.size, maxBytes);
  const flags =
    constants.O_RDONLY |
    (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0) |
    (opts.noFollow && typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);
  const fd = openSync(filePath, flags);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${basename(filePath)}: not a regular file`);
    if (st.size > maxBytes) throw new FileTooLargeError(filePath, st.size, maxBytes);
    const chunks: Buffer[] = [];
    let total = 0;
    const chunkSize = Math.min(64 * 1024, Math.max(1024, maxBytes + 1));
    for (;;) {
      const remaining = maxBytes + 1 - total;
      const toRead = Math.min(chunkSize, remaining);
      const buf = Buffer.allocUnsafe(toRead);
      const n = readSync(fd, buf, 0, toRead, null);
      if (n <= 0) break;
      total += n;
      if (total > maxBytes) throw new FileTooLargeError(filePath, total, maxBytes);
      chunks.push(n === toRead ? buf : buf.subarray(0, n));
    }
    return Buffer.concat(chunks, total);
  } finally {
    closeSync(fd);
  }
}

function advanceTomlMultiline(line: string, state: '"""' | "'''" | null): '"""' | "'''" | null {
  let i = 0;
  while (i < line.length) {
    if (state !== null) {
      if (line.startsWith(state, i)) {
        if (state === '"""') {
          let backslashes = 0;
          for (let j = i - 1; j >= 0 && line[j] === "\\"; j--) backslashes++;
          if (backslashes % 2 === 1) {
            i += 1;
            continue;
          }
        }
        state = null;
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }
    const ch = line[i];
    if (ch === "#") break;
    if (line.startsWith('"""', i)) {
      state = '"""';
      i += 3;
      continue;
    }
    if (line.startsWith("'''", i)) {
      state = "'''";
      i += 3;
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < line.length && line[i] !== '"') {
        i += line[i] === "\\" ? 2 : 1;
      }
      i += 1;
      continue;
    }
    if (ch === "'") {
      i += 1;
      while (i < line.length && line[i] !== "'") i += 1;
      i += 1;
      continue;
    }
    i += 1;
  }
  return state;
}

const UNSAFE_ENV_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Parse Codex's TOML config (`~/.codex/config.toml`) safely without a parser dependency:
 * skips multiline string contents so embedded lines cannot spoof `base_url`/`env_key`,
 * isolates `[[array_of_tables]]` blocks, validates `base_url` via `validateCustomBaseUrl`,
 * and fails closed if an explicit `env_key` or `model_provider` is invalid.
 */
export function parseCodexConfig(text: string): { baseUrl?: string; envKey?: string; model?: string } {
  const tables = new Map<string, Map<string, string | null>>();
  let current = new Map<string, string | null>();
  tables.set("", current);
  let inMultiline: '"""' | "'''" | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (inMultiline !== null) {
      inMultiline = advanceTomlMultiline(line, inMultiline);
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (/^\s*\[\[[^\]]+\]\]\s*(?:#.*)?$/.test(line)) {
      // Array-of-tables entries do not belong to the preceding [table].
      current = new Map<string, string | null>();
      continue;
    }
    const header = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      const name = header[1].trim().replace(/["']/g, "").replace(/\s*\.\s*/g, ".");
      current = tables.get(name) ?? new Map<string, string | null>();
      tables.set(name, current);
      continue;
    }
    const kv = /^\s*([A-Za-z0-9_-]+)\s*=\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)')\s*(?:#.*)?$/.exec(line);
    if (kv) {
      const key = kv[1];
      const val = kv[2] ?? kv[3] ?? "";
      if (!current.has(key)) current.set(key, val);
      continue;
    }
    // Record non-string/multiline assignments as invalid (null) so explicit invalid values fail closed.
    const anyAssign = /^\s*([A-Za-z0-9_-]+)\s*=/.exec(line);
    if (anyAssign && !current.has(anyAssign[1])) {
      const closedMultiline = /^\s*[A-Za-z0-9_-]+\s*=\s*(?:"""([^"\\\r\n]*)"""|'''([^'\r\n]*)''')\s*(?:#.*)?$/.exec(line);
      if (closedMultiline) {
        current.set(anyAssign[1], closedMultiline[1] ?? closedMultiline[2] ?? "");
        continue;
      } else {
        current.set(anyAssign[1], null);
      }
    }
    inMultiline = advanceTomlMultiline(line, inMultiline);
  }
  const top = tables.get("")!;
  const rawModel = top.get("model");
  const model = typeof rawModel === "string" && rawModel.length > 0 ? rawModel : undefined;
  const hasProvider = top.has("model_provider");
  const provider = top.get("model_provider");
  if (hasProvider && (typeof provider !== "string" || !provider)) {
    return { model };
  }
  const scope = hasProvider ? tables.get(`model_providers.${provider}`) : top;
  if (!scope) return { model };

  const hasEnvKey = scope.has("env_key");
  const rawEnvKey = scope.get("env_key");
  if (hasEnvKey && (typeof rawEnvKey !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(rawEnvKey) || UNSAFE_ENV_KEYS.has(rawEnvKey))) {
    // Never fall back to OPENAI_API_KEY when a provider explicitly configured an invalid env_key.
    return { model };
  }
  const envKey = typeof rawEnvKey === "string" ? rawEnvKey : undefined;

  const rawBaseUrl = scope.get("base_url");
  let baseUrl: string | undefined;
  if (typeof rawBaseUrl === "string" && rawBaseUrl) {
    try {
      baseUrl = validateCustomBaseUrl(rawBaseUrl);
    } catch {
      baseUrl = undefined;
    }
  }
  return { baseUrl, envKey, model };
}

/**
 * Build a portable shell command that emits marker-framed, NUL-separated `KEY=VALUE`
 * entries via `/usr/bin/env awk` (works on macOS BSD awk and Linux gawk/mawk without `env -0`,
 * works in both POSIX and csh-family shells without the `command` builtin, and bypasses
 * interactive shell functions that might shadow `awk`, `printf`, or `env`).
 */
export function buildLoginEnvCommand(marker: string): string {
  if (!/^[A-Za-z0-9_]+$/.test(marker)) throw new Error("invalid login-env framing marker");
  return `/usr/bin/env awk -v m='${marker}' 'BEGIN{printf "%s%c",m,0; for(k in ENVIRON) printf "%s=%s%c",k,ENVIRON[k],0; printf "%s%c",m,0}'`;
}

/**
 * Parse NUL-separated `KEY=VALUE` output so multiline variable values cannot forge new env keys.
 * When `marker` is provided, extracts only the slice framed by exact `<marker>\0` start and end
 * sentinels and returns `null` if framing is missing or ambiguous so callers do not cache partial reads.
 */
export function parseEnvNullSeparated(raw: string): Record<string, string>;
export function parseEnvNullSeparated(raw: string, marker: string): Record<string, string> | null;
export function parseEnvNullSeparated(raw: string, marker?: string): Record<string, string> | null {
  let content = raw;
  if (marker !== undefined) {
    const parts = raw.split(`${marker}\0`);
    if (parts.length !== 3) return null;
    content = parts[1];
  }
  const out = Object.create(null) as Record<string, string>;
  for (const entry of content.split("\0")) {
    if (!entry) continue;
    const eq = entry.indexOf("=");
    if (eq <= 0) continue;
    const key = entry.slice(0, eq);
    if (UNSAFE_ENV_KEYS.has(key) || /[\u0000-\u001f\u007f]/.test(key)) continue;
    out[key] = entry.slice(eq + 1);
  }
  return out;
}

/** Validate SHELL is an absolute path to an executable file before spawning it for login-env discovery. */
export function resolveSafeLoginShell(rawShell: unknown, platform: NodeJS.Platform = process.platform): string {
  const fallback = platform === "darwin" ? "/bin/zsh" : "/bin/sh";
  if (typeof rawShell !== "string" || !rawShell.trim() || /[\u0000-\u001f\u007f]/.test(rawShell)) return fallback;
  const candidate = rawShell.trim();
  if (!isAbsolute(candidate)) return fallback;
  try {
    accessSync(candidate, constants.X_OK);
    return statSync(candidate).isFile() ? candidate : fallback;
  } catch {
    return fallback;
  }
}

/** Only credential-free http(s) URLs may be opened via shell.openExternal or window.open. */
export function isSafeExternalUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const u = URL.parse(raw);
  return Boolean(u && (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password);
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
  ".config/1Password",
  ".config/google-chrome",
  ".config/chromium",
  ".config/BraveSoftware",
  ".password-store",
  ".mozilla",
  ".local/share/opencode",
  "Library/Keychains",
  "Library/Cookies",
  "Library/Safari",
  "Library/Messages",
  "Library/Mail",
  "Library/Group Containers",
  "Library/Application Support/Ditto",
  "Library/Application Support/OmniSynth",
  "Library/Application Support/T3 Code",
  "Library/Application Support/Google/Chrome",
  "Library/Application Support/Firefox",
  "Library/Application Support/1Password",
  "Library/Application Support/Bitwarden",
  "Library/Application Support/BraveSoftware",
  "Library/Application Support/Arc",
  "Library/Application Support/Microsoft Edge",
];

const SENSITIVE_XDG_CONFIG_SUBDIRS = ["heyditto", "omnisynth", "gh", "gcloud", "opencode", "1Password"];
const SENSITIVE_SYSTEM_DIRS = ["/etc", "/private/etc", "/var/db", "/private/var/db", "/dev", "/private/var/run", "/var/run", "/run", "/proc", "/sys"];

const SENSITIVE_BASENAMES = new Set([
  "secrets.json",
  "bridge.json",
  "auth.json",
  "credentials.json",
  "settings.json",
  "cookies",
  "login data",
  "key4.db",
  "logins.json",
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
  isRegularFile?: (p: string) => boolean;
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
  const checkRegular = opts.isRegularFile ?? ((p: string) => statSync(p).isFile());
  let regular = false;
  try {
    regular = checkRegular(real);
  } catch {
    regular = false;
  }
  if (!regular) return { ok: false, reason: `attachment must be a regular file (${base})` };
  return { ok: true, realPath: real };
}

/** Check whether a bridge attachment path is blocked; returns the block reason or null if permitted. */
export function isBlockedBridgeAttachmentPath(rawPath: unknown, opts: BridgeAttachmentPolicyOptions): string | null {
  const res = resolveAllowedBridgeAttachmentPath(rawPath, opts);
  return res.ok ? null : res.reason;
}

function isPublicHttpsHost(hostname: string): boolean {
  return !isInternalHost(hostname);
}

/**
 * Filter outbound network requests initiated by the desktop app's /strudel/ iframe
 * (or any unattributed worker): allow GET/HEAD to /strudel/* on the bridge origin
 * and public HTTPS sample hosts; block bridge API routes, non-GET methods,
 * WebSockets, plain HTTP, file://, and internal/IP hosts.
 */
export function isBlockedStrudelFrameRequest(requestUrl: string, method: string, bridgeOrigin: string): boolean {
  const u = URL.parse(requestUrl);
  if (!u || u.username || u.password) return true;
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
  if (!u || u.username || u.password) return true;
  const appOpts = { appIndexUrl: ctx.appIndexUrl, devUrl: ctx.devUrl };
  const isFromHydra = Boolean(ctx.bridgeOrigin && ctx.frameUrl?.startsWith(`${ctx.bridgeOrigin}/hydra/`));
  const isFromStrudel = Boolean(ctx.bridgeOrigin && ctx.frameUrl?.startsWith(`${ctx.bridgeOrigin}/strudel/`));
  // Never exempt untrusted /hydra/, /strudel/, or blob: worker contexts for devtools:// or chrome-extension:// URLs.
  if (!isFromHydra && !isFromStrudel && !ctx.frameUrl?.startsWith("blob:") && (u.protocol === "devtools:" || u.protocol === "chrome-extension:")) return false;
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
  const upperMethod = ctx.method.toUpperCase();

  // Enforce mainFrame and subFrame navigation policies BEFORE data:/blob: subresource rules
  // so no frame (especially the zero-network /hydra/ sandbox) can navigate to data:text/html
  // or cross into /strudel/ to escape its HTTP CSP.
  if (ctx.resourceType === "mainFrame") {
    return !isTrustedAppUrl(ctx.url, appOpts);
  }

  const isFromMain = Boolean(ctx.frameUrl && isTrustedAppUrl(ctx.frameUrl, appOpts));

  if (ctx.resourceType === "subFrame") {
    if (isFromHydra || isFromStrudel) return true;
    const parentIsMain = isFromMain || Boolean(ctx.parentFrameUrl && isTrustedAppUrl(ctx.parentFrameUrl, appOpts));
    if (!parentIsMain || upperMethod !== "GET" || !ctx.bridgeOrigin || u.origin !== ctx.bridgeOrigin) return true;
    return !(u.pathname.startsWith("/strudel/") || u.pathname.startsWith("/hydra/"));
  }

  if (u.protocol === "data:" || u.protocol === "blob:") return false;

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

  // Strudel iframe, AudioWorklets, and unattributed Web Workers (frame === null / blob: worker).
  // Fail closed on unexpected non-empty frame URLs (e.g., data:, about:blank, or third-party origins).
  if (!isFromStrudel && ctx.frameUrl && !ctx.frameUrl.startsWith("blob:")) return true;
  return isBlockedStrudelFrameRequest(ctx.url, ctx.method, ctx.bridgeOrigin ?? "");
}

export const MAX_DESKTOP_HTTPS_BYTES = 50 * 1024 * 1024;
export const MAX_DESKTOP_HTTPS_CONCURRENT = 8;
export const MAX_DESKTOP_HTTPS_QUEUED = 64;
// 128 MiB aggregate in-flight budget across all concurrent pinned HTTPS responses
// (accommodates one 50 MiB asset + concat copy while blocking multi-GiB fan-out OOMs).
export const MAX_DESKTOP_HTTPS_INFLIGHT_BYTES = 128 * 1024 * 1024;
export const TRUSTED_APP_HTTPS_HOSTS: ReadonlySet<string> = new Set([
  "fonts.googleapis.com",
  "fonts.gstatic.com",
]);

export interface PinnedHttpsBudget {
  readonly maxConcurrent: number;
  readonly maxQueued: number;
  readonly maxInFlightBytes: number;
  activeRequests(): number;
  queuedRequests(): number;
  inFlightBytes(): number;
  acquireSlot(signal?: AbortSignal): Promise<() => void>;
  reserveBytes(bytes: number): void;
  releaseBytes(bytes: number): void;
}

/**
 * Shared concurrency, queue, and aggregate in-flight byte budget for desktop
 * connection-pinned HTTPS requests so an untrusted frame cannot OOM the Electron
 * main process by issuing many concurrent large fetches.
 */
export function createPinnedHttpsBudget(opts: {
  maxConcurrent?: number;
  maxQueued?: number;
  maxInFlightBytes?: number;
} = {}): PinnedHttpsBudget {
  const maxConcurrent = Math.max(1, opts.maxConcurrent ?? MAX_DESKTOP_HTTPS_CONCURRENT);
  const maxQueued = Math.max(0, opts.maxQueued ?? MAX_DESKTOP_HTTPS_QUEUED);
  const maxInFlightBytes = Math.max(1, opts.maxInFlightBytes ?? MAX_DESKTOP_HTTPS_INFLIGHT_BYTES);
  let active = 0;
  let inFlight = 0;
  type Waiter = { grant: () => void; cleanup: () => void };
  const queue: Waiter[] = [];

  const makeRelease = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = queue.shift();
      if (next) {
        next.cleanup();
        next.grant();
      } else {
        active = Math.max(0, active - 1);
      }
    };
  };

  return {
    maxConcurrent,
    maxQueued,
    maxInFlightBytes,
    activeRequests: () => active,
    queuedRequests: () => queue.length,
    inFlightBytes: () => inFlight,
    acquireSlot(signal?: AbortSignal): Promise<() => void> {
      if (signal?.aborted) return Promise.reject(new Error("request aborted"));
      if (active < maxConcurrent) {
        active++;
        return Promise.resolve(makeRelease());
      }
      if (queue.length >= maxQueued) {
        return Promise.reject(new Error("too many concurrent pinned HTTPS requests"));
      }
      return new Promise<() => void>((resolveSlot, rejectSlot) => {
        const onAbort = () => {
          const idx = queue.indexOf(waiter);
          if (idx >= 0) queue.splice(idx, 1);
          rejectSlot(new Error("request aborted"));
        };
        const waiter: Waiter = {
          cleanup: () => signal?.removeEventListener("abort", onAbort),
          grant: () => resolveSlot(makeRelease()),
        };
        queue.push(waiter);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
    reserveBytes(bytes: number): void {
      if (!Number.isFinite(bytes) || bytes < 0) throw new Error("invalid byte reservation");
      if (bytes === 0) return;
      if (inFlight + bytes > maxInFlightBytes) {
        throw new Error(`aggregate pinned HTTPS memory budget exceeded (${maxInFlightBytes} bytes)`);
      }
      inFlight += bytes;
    },
    releaseBytes(bytes: number): void {
      if (!Number.isFinite(bytes) || bytes <= 0) return;
      inFlight = Math.max(0, inFlight - bytes);
    },
  };
}

export interface DesktopHttpsRequestContext {
  url: string;
  method: string;
  mode?: string;
  destination?: string;
  origin?: string | null;
  referrer?: string;
  bridgeOrigin?: string;
  appIndexUrl: string;
  devUrl?: string;
}

/**
 * Decide how the desktop Electron `https` protocol handler handles an outbound request:
 * - `"passthrough"`: trusted app frame requests (fixed Google Fonts CDN or trusted app referrer)
 *   bypass custom DNS pinning so system proxies and VPNs keep working.
 * - `"pinned"`: untrusted `/strudel/` or unattributed public HTTPS requests are fetched through
 *   `fetchPinnedPublicHttps` so DNS validation is bound to the actual socket connection.
 * - `"block"`: disallowed methods, navigations, `/hydra/` requests, embedded credentials, or internal hosts.
 */
export function classifyDesktopHttpsRequest(ctx: DesktopHttpsRequestContext): "passthrough" | "pinned" | "block" {
  const u = URL.parse(ctx.url);
  if (!u || u.protocol !== "https:" || u.username || u.password) return "block";
  const upperMethod = ctx.method.toUpperCase();
  if (upperMethod !== "GET" && upperMethod !== "HEAD") return "block";
  if (ctx.mode === "navigate" || ctx.destination === "document" || ctx.destination === "iframe") return "block";

  const bridgeOrigin = ctx.bridgeOrigin ?? "";
  const ref = ctx.referrer ?? "";
  const originHeader = ctx.origin ?? "";
  if (bridgeOrigin && ref.startsWith(`${bridgeOrigin}/hydra/`)) return "block";

  const fromBridge = Boolean(
    bridgeOrigin && (originHeader === bridgeOrigin || ref.startsWith(`${bridgeOrigin}/`)),
  );
  const appOpts = { appIndexUrl: ctx.appIndexUrl, devUrl: ctx.devUrl };
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");

  if (!fromBridge) {
    if (ctx.devUrl) {
      const dev = URL.parse(ctx.devUrl);
      if (dev && dev.protocol === "https:" && u.host === dev.host) return "passthrough";
    }
    if (ref && isTrustedAppUrl(ref, appOpts)) {
      return isInternalHost(host) ? "block" : "passthrough";
    }
    if (TRUSTED_APP_HTTPS_HOSTS.has(host)) return "passthrough";
  }

  if (isInternalHost(host)) return "block";
  return "pinned";
}

export interface PinnedHttpsFetchOptions {
  method?: "GET" | "HEAD";
  headers?: Record<string, string>;
  maxBytes?: number;
  maxRedirects?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Shared concurrency and aggregate in-flight byte budget across concurrent requests. */
  budget?: PinnedHttpsBudget;
  /** Optional DNS lookup override for deterministic unit tests. */
  lookup?: (hostname: string) => Promise<LookupAddress[]>;
  /** Optional HTTPS request function override for deterministic unit tests. */
  requestFn?: typeof httpsRequest;
}

export interface PinnedHttpsFetchResult {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  /** Release the shared budget slot and response byte reservation (idempotent; call in `finally`). */
  release: () => void;
}

const FORWARDED_DESKTOP_REQ_HEADERS = ["accept", "range", "if-none-match", "if-modified-since", "origin"] as const;
const FORWARDED_DESKTOP_RES_HEADERS = [
  "content-type",
  "content-encoding",
  "access-control-allow-origin",
  "access-control-expose-headers",
  "cache-control",
  "etag",
  "last-modified",
  "content-range",
  "accept-ranges",
] as const;

function sanitizePinnedRequestHeaders(raw?: Record<string, string>, crossOriginRedirect = false): Record<string, string> {
  const out: Record<string, string> = {
    "User-Agent": "OmniSynth",
    "Accept-Encoding": "identity",
  };
  if (!raw) return out;
  for (const key of FORWARDED_DESKTOP_REQ_HEADERS) {
    if (crossOriginRedirect && (key === "if-none-match" || key === "if-modified-since" || key === "origin")) continue;
    const val = raw[key];
    if (typeof val === "string" && val.length > 0 && val.length <= 2048 && !/[\r\n\u0000]/.test(val)) {
      out[key] = val;
    }
  }
  return out;
}

function fetchSinglePinnedHttpsHop(
  targetUrl: URL,
  method: "GET" | "HEAD",
  headers: Record<string, string>,
  opts: {
    maxBytes: number;
    timeoutMs: number;
    signal?: AbortSignal;
    budget?: PinnedHttpsBudget;
    lookup: (hostname: string) => Promise<LookupAddress[]>;
    requestFn: typeof httpsRequest;
  },
): Promise<{ status: number; location: string | null; headers: Record<string, string>; body: Buffer; reservedBytes: number }> {
  if (targetUrl.protocol !== "https:" || targetUrl.username || targetUrl.password) {
    return Promise.reject(new Error(`blocked non-HTTPS or credentialed URL: ${targetUrl.origin}${targetUrl.pathname}`));
  }
  const bareHost = targetUrl.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const sniHost = bareHost.replace(/\.+$/, "");
  if (!sniHost || isInternalHost(sniHost)) {
    return Promise.reject(new Error(`blocked internal or IP-literal host: ${bareHost}`));
  }

  return new Promise((resolveReq, rejectReq) => {
    if (opts.signal?.aborted) {
      rejectReq(new Error("request aborted"));
      return;
    }
    let settled = false;
    let activeRes: IncomingMessage | undefined;
    let reservedBytes = 0;
    const releaseHopBytes = () => {
      if (opts.budget && reservedBytes > 0) {
        opts.budget.releaseBytes(reservedBytes);
        reservedBytes = 0;
      }
    };
    const onAbort = () => {
      const err = new Error("request aborted");
      req.destroy(err);
      activeRes?.destroy(err);
      done(err);
    };
    const done = (
      err: Error | null,
      value?: { status: number; location: string | null; headers: Record<string, string>; body: Buffer; reservedBytes: number },
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (err) {
        releaseHopBytes();
        rejectReq(err);
      } else {
        resolveReq(value!);
      }
    };

    const req = opts.requestFn(
      targetUrl,
      {
        method,
        agent: false,
        headers,
        ...(sniHost && isIP(sniHost) === 0 ? { servername: sniHost } : {}),
        lookup: (_hostname, lookupOpts, callback) => {
          opts
            .lookup(sniHost)
            .then((addresses) => {
              if (!Array.isArray(addresses) || addresses.length === 0) {
                callback(Object.assign(new Error(`DNS lookup returned no addresses for ${sniHost}`), { code: "ENOTFOUND" }), "", 4);
                return;
              }
              for (const addr of addresses) {
                if (!addr || typeof addr.address !== "string" || !addr.address.trim() || isInternalIp(addr.address)) {
                  callback(new Error(`blocked resolved internal IP ${String(addr?.address)} for ${sniHost}`), "", 4);
                  return;
                }
              }
              const family = typeof lookupOpts === "object" && lookupOpts ? lookupOpts.family : typeof lookupOpts === "number" ? lookupOpts : 0;
              const filtered = family === 4 || family === 6 ? addresses.filter((a) => a.family === family) : addresses;
              const chosen = filtered.length ? filtered : addresses;
              if (typeof lookupOpts === "object" && lookupOpts?.all) {
                (callback as (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void)(null, chosen);
              } else {
                callback(null, chosen[0].address, chosen[0].family);
              }
            })
            .catch((err) => callback(err as NodeJS.ErrnoException, "", 4));
        },
      },
      (res) => {
        activeRes = res;
        const status = res.statusCode ?? 0;
        const rawLoc = res.headers.location;
        const location = typeof rawLoc === "string" ? rawLoc : Array.isArray(rawLoc) ? (rawLoc[0] ?? null) : null;
        if (status >= 300 && status < 400 && location) {
          res.destroy();
          releaseHopBytes();
          done(null, { status, location, headers: {}, body: Buffer.alloc(0), reservedBytes: 0 });
          return;
        }
        const declaredLen = Number(res.headers["content-length"]);
        if (Number.isFinite(declaredLen) && declaredLen > opts.maxBytes) {
          res.destroy();
          done(new Error(`response exceeds maximum size of ${opts.maxBytes} bytes`));
          return;
        }
        if (
          opts.budget &&
          Number.isFinite(declaredLen) &&
          declaredLen > 0 &&
          opts.budget.inFlightBytes() + declaredLen > opts.budget.maxInFlightBytes
        ) {
          res.destroy();
          done(new Error(`aggregate pinned HTTPS memory budget exceeded (${opts.budget.maxInFlightBytes} bytes)`));
          return;
        }
        const outHeaders: Record<string, string> = { "x-content-type-options": "nosniff" };
        for (const h of FORWARDED_DESKTOP_RES_HEADERS) {
          const val = res.headers[h];
          const str = Array.isArray(val) ? val[0] : val;
          if (typeof str === "string" && str.length > 0) outHeaders[h] = str;
        }
        if (!outHeaders["content-type"]) outHeaders["content-type"] = "application/octet-stream";

        if (method === "HEAD") {
          res.resume();
          res.once("end", () => done(null, { status, location: null, headers: outHeaders, body: Buffer.alloc(0), reservedBytes: 0 }));
          res.once("error", (err) => done(err));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          if (settled) return;
          if (total + chunk.length > opts.maxBytes) {
            chunks.length = 0;
            res.destroy();
            done(new Error(`response exceeds maximum size of ${opts.maxBytes} bytes`));
            return;
          }
          if (opts.budget && chunk.length > 0) {
            try {
              opts.budget.reserveBytes(chunk.length);
              reservedBytes += chunk.length;
            } catch (err) {
              chunks.length = 0;
              res.destroy();
              done(err instanceof Error ? err : new Error("aggregate pinned HTTPS memory budget exceeded"));
              return;
            }
          }
          total += chunk.length;
          chunks.push(chunk);
        });
        res.on("end", () => {
          if (settled) return;
          let body: Buffer;
          if (chunks.length === 0) {
            body = Buffer.alloc(0);
          } else if (chunks.length === 1) {
            body = chunks[0];
            chunks.length = 0;
          } else {
            // Account for the transient Buffer.concat allocation copy in the shared aggregate budget.
            if (opts.budget && total > 0) {
              try {
                opts.budget.reserveBytes(total);
                reservedBytes += total;
              } catch (err) {
                chunks.length = 0;
                done(err instanceof Error ? err : new Error("aggregate pinned HTTPS memory budget exceeded"));
                return;
              }
            }
            body = Buffer.concat(chunks, total);
            chunks.length = 0;
            if (opts.budget && total > 0) {
              opts.budget.releaseBytes(total);
              reservedBytes -= total;
            }
          }
          done(null, { status, location: null, headers: outHeaders, body, reservedBytes });
        });
        res.on("error", (err) => done(err));
      },
    );

    const timer = setTimeout(() => {
      const err = new Error(`request timed out after ${opts.timeoutMs} ms`);
      err.name = "TimeoutError";
      req.destroy(err);
      activeRes?.destroy(err);
      done(err);
    }, opts.timeoutMs);

    opts.signal?.addEventListener("abort", onAbort, { once: true });
    req.on("error", (err) => done(err));
    req.end();
  });
}

/**
 * Perform a connection-pinned public HTTPS fetch for untrusted desktop frame requests:
 * validates every resolved IP inside Node's socket `lookup` callback (eliminating TOCTOU DNS
 * rebinding between check and connect), preserves TLS `servername` (SNI + cert verification),
 * re-validates every redirect hop, and enforces per-response and optional aggregate memory caps.
 */
export async function fetchPinnedPublicHttps(url: string, opts: PinnedHttpsFetchOptions = {}): Promise<PinnedHttpsFetchResult> {
  const initial = URL.parse(url);
  if (!initial) throw new Error(`invalid URL: ${url}`);
  const maxBytes = opts.maxBytes ?? MAX_DESKTOP_HTTPS_BYTES;
  const maxRedirects = opts.maxRedirects ?? 5;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const budget = opts.budget;
  const lookup = opts.lookup ?? ((hostname: string) => dnsLookup(hostname, { all: true, verbatim: true }));
  const requestFn = opts.requestFn ?? httpsRequest;

  const releaseSlot = budget ? await budget.acquireSlot(opts.signal) : () => {};
  try {
    let current = initial;
    let method: "GET" | "HEAD" = opts.method === "HEAD" ? "HEAD" : "GET";
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const reqHeaders = sanitizePinnedRequestHeaders(opts.headers, hop > 0 && current.origin !== initial.origin);
      const res = await fetchSinglePinnedHttpsHop(current, method, reqHeaders, {
        maxBytes,
        timeoutMs,
        signal: opts.signal,
        budget,
        lookup,
        requestFn,
      });
      if ([301, 302, 303, 307, 308].includes(res.status) && res.location) {
        if (budget && res.reservedBytes > 0) budget.releaseBytes(res.reservedBytes);
        if (hop === maxRedirects) throw new Error("too many redirects");
        const next = URL.parse(res.location, current.href);
        if (!next) throw new Error("invalid redirect target");
        if (res.status === 303 && method !== "HEAD") method = "GET";
        current = next;
        continue;
      }
      if (res.status < 200 || res.status > 599) {
        if (budget && res.reservedBytes > 0) budget.releaseBytes(res.reservedBytes);
        throw new Error(`unexpected HTTP status ${res.status}`);
      }
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        if (budget && res.reservedBytes > 0) budget.releaseBytes(res.reservedBytes);
        releaseSlot();
      };
      return { status: res.status, headers: res.headers, body: res.body, release };
    }
    throw new Error("too many redirects");
  } catch (err) {
    releaseSlot();
    throw err;
  }
}

const PINNED_RESPONSE_STREAM_CHUNK_BYTES = 64 * 1024;
const pinnedResponseFinalizer =
  typeof FinalizationRegistry === "function"
    ? new FinalizationRegistry<() => void>((cleanup) => {
        cleanup();
      })
    : null;

/**
 * Wrap a fetched pinned HTTPS result in a Fetch `Response` whose shared budget
 * reservation (`res.release()`) remains held until the response body is actually
 * drained, cancelled, aborted, or garbage-collected. Uses `{ highWaterMark: 0 }`
 * so unread responses do not pull or release their reservation prematurely.
 */
export function buildBudgetedHttpsResponse(
  res: PinnedHttpsFetchResult,
  method: "GET" | "HEAD" = "GET",
  signal?: AbortSignal,
): Response {
  const nullBody = method === "HEAD" || res.status === 204 || res.status === 205 || res.status === 304;
  if (nullBody || res.body.byteLength === 0) {
    res.release();
    return new Response(null, { status: res.status, headers: res.headers });
  }

  let bodyRef: Buffer | null = res.body;
  let offset = 0;
  let cleaned = false;
  let streamControllerRef: WeakRef<ReadableStreamDefaultController<Uint8Array>> | null = null;
  const finalizerToken = {};

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    signal?.removeEventListener("abort", onAbort);
    pinnedResponseFinalizer?.unregister(finalizerToken);
    streamControllerRef = null;
    bodyRef = null;
    res.release();
  };

  const onAbort = () => {
    const ctrl = streamControllerRef?.deref();
    cleanup();
    if (ctrl) {
      try {
        ctrl.error(new Error("request aborted"));
      } catch {
        /* stream already closed or errored */
      }
    }
  };

  if (signal?.aborted) {
    cleanup();
    throw new Error("request aborted");
  }
  signal?.addEventListener("abort", onAbort, { once: true });

  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        streamControllerRef = typeof WeakRef === "function" ? new WeakRef(controller) : null;
      },
      pull(controller) {
        if (!bodyRef || offset >= bodyRef.byteLength) {
          streamControllerRef = null;
          controller.close();
          cleanup();
          return;
        }
        const end = Math.min(bodyRef.byteLength, offset + PINNED_RESPONSE_STREAM_CHUNK_BYTES);
        const chunk = new Uint8Array(bodyRef.buffer as ArrayBuffer, bodyRef.byteOffset + offset, end - offset);
        offset = end;
        controller.enqueue(chunk);
      },
      cancel() {
        streamControllerRef = null;
        cleanup();
      },
    },
    { highWaterMark: 0 },
  );

  try {
    const response = new Response(stream, { status: res.status, headers: res.headers });
    // Watch `stream` (not `response`) so holding only a reader keeps the body alive, while
    // WeakRef avoids retaining `stream` from the FinalizationRegistry heldValue.
    pinnedResponseFinalizer?.register(stream, cleanup, finalizerToken);
    return response;
  } catch (err) {
    cleanup();
    throw err;
  }
}

export interface DesktopFrameNavigationContext {
  url: string;
  isMainFrame: boolean;
  frameUrl?: string;
  parentFrameUrl?: string;
  bridgeOrigin?: string;
  appIndexUrl: string;
  devUrl?: string;
}

/**
 * Policy for Electron's `will-frame-navigate` event on the desktop window.
 * Allows main-frame navigation only to trusted app URLs, and subframe navigation
 * only for initial loads of /strudel/* or /hydra/* directly owned by the main frame.
 */
export function isAllowedDesktopFrameNavigation(ctx: DesktopFrameNavigationContext): boolean {
  const appOpts = { appIndexUrl: ctx.appIndexUrl, devUrl: ctx.devUrl };
  if (ctx.isMainFrame) return isTrustedAppUrl(ctx.url, appOpts);
  const u = URL.parse(ctx.url);
  if (!u || u.username || u.password) return false;
  // Never let an already-loaded /hydra/ or /strudel/ iframe navigate itself to another URL.
  if (ctx.bridgeOrigin && (ctx.frameUrl?.startsWith(`${ctx.bridgeOrigin}/hydra/`) || ctx.frameUrl?.startsWith(`${ctx.bridgeOrigin}/strudel/`))) {
    return false;
  }
  const isFromMain = Boolean(ctx.frameUrl && isTrustedAppUrl(ctx.frameUrl, appOpts));
  const parentIsMain = isFromMain || Boolean(ctx.parentFrameUrl && isTrustedAppUrl(ctx.parentFrameUrl, appOpts));
  if (!parentIsMain || !ctx.bridgeOrigin || u.origin !== ctx.bridgeOrigin) return false;
  return u.pathname.startsWith("/strudel/") || u.pathname.startsWith("/hydra/");
}

/**
 * Policy for Electron's `setWindowOpenHandler` on the desktop window:
 * only allow opening credential-free http(s) URLs externally when the popup
 * did not originate from an untrusted subframe (/strudel/ or /hydra/) or other
 * non-app referrer.
 */
export function isAllowedDesktopWindowOpen(
  url: unknown,
  referrerUrl: string | undefined,
  opts: { bridgeOrigin?: string; appIndexUrl: string; devUrl?: string },
): boolean {
  if (!isSafeExternalUrl(url)) return false;
  if (!referrerUrl) return false;
  if (opts.bridgeOrigin && (referrerUrl.startsWith(`${opts.bridgeOrigin}/strudel/`) || referrerUrl.startsWith(`${opts.bridgeOrigin}/hydra/`))) {
    return false;
  }
  if (!isTrustedAppUrl(referrerUrl, { appIndexUrl: opts.appIndexUrl, devUrl: opts.devUrl })) {
    return false;
  }
  return true;
}
