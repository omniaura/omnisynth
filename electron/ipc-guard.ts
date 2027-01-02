/**
 * Pure security guards for Electron IPC, navigation, local bridge host/attachment
 * policies, and desktop session network filtering. Kept free of Electron runtime
 * imports so it can be unit-tested directly under Node/Bun.
 */
import { randomBytes } from "node:crypto";
import type { LookupAddress } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { homedir, userInfo } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve, sep, win32 as win32Path, posix as posixPath } from "node:path";
import type { ChatRequest, InferenceProviderId, ProviderId } from "../shared/ipc";
import { resolveTrustedWindowsSystemRoot, windowsTrustedBinaryDirs } from "../cli/env.ts";
import { resolveAbsoluteEnvDir } from "../shared/ditto-cli-login.ts";
import { assertSafePathSegment, isLoopbackServiceUrl, validateDeviceVerificationUrl, validateDittoExternalUrl } from "../shared/http.ts";
import { validatePinnedServiceBaseUrl } from "../shared/pinned-http.ts";
import {
  buildBudgetedResponse,
  createFetchMemoryBudget,
  DEFAULT_FETCH_MAX_CONCURRENT,
  DEFAULT_FETCH_MAX_INFLIGHT_BYTES,
  DEFAULT_FETCH_MAX_QUEUED,
  isInternalHost,
  isInternalIp,
  isLoopbackOrUnspecifiedIp,
  maxWireBytesForEncoding,
  normalizeBoundedMaxBytes,
  parseResponseContentEncoding,
  readBoundedIncomingBody,
  type FetchMemoryBudget,
} from "../shared/net.ts";

export { assertSafePathSegment, isInternalIp, isLoopbackServiceUrl, validateDeviceVerificationUrl, validateDittoExternalUrl };

export const MAX_CHAT_MESSAGES = 512;
export const MAX_CHAT_TOOLS = 256;
export const MAX_SECRET_VALUE_CHARS = 8192;
export const MAX_IPC_IDENTIFIER_CHARS = 256;
export const MAX_BRIDGE_PROMPT_CHARS = 64_000;
export const MAX_BRIDGE_ATTACHMENT_ID_CHARS = 64;
export const MAX_BRIDGE_INLINE_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_BRIDGE_TOTAL_INLINE_BYTES = 60 * 1024 * 1024;
/** Maximum queued/active bridge `POST /generate` and MCP `omnisynth_generate` jobs across renderer consent/generation. */
export const MAX_QUEUED_BRIDGE_GENERATES = 2;
export const MAX_QUEUED_BRIDGE_GENERATE_TTL_MS = 15 * 60_000;
/** Maximum aggregate retained inline-attachment bytes across queued/active bridge generate jobs. */
export const MAX_QUEUED_BRIDGE_INLINE_BYTES = 96 * 1024 * 1024;
// 50 MiB of binary attachments expands to ~67 MiB of base64, fitting inside MAX_CHAT_REQUEST_BYTES (80 MiB) with framing.
export const MAX_TOTAL_ATTACHMENT_BYTES = 50 * 1024 * 1024;
// 80 MiB accommodates a 50 MiB base64 audio/image attachment (~67 MiB) plus messages and tool schemas.
export const MAX_CHAT_REQUEST_BYTES = 80 * 1024 * 1024;

export class BridgeBodyTooLargeError extends Error {
  constructor() {
    super("body too large");
    this.name = "BridgeBodyTooLargeError";
  }
}

export class BridgeBodyBudgetError extends Error {
  constructor() {
    super("body budget exceeded");
    this.name = "BridgeBodyBudgetError";
  }
}

export class BridgeBodyTimeoutError extends Error {
  constructor() {
    super("body timeout");
    this.name = "BridgeBodyTimeoutError";
  }
}

export interface BridgeBodyBudget {
  readonly maxConcurrent: number;
  readonly maxInflightBytes: number;
  activeReads(): number;
  inflightBytes(): number;
  readJson(req: IncomingMessage, maxBytes: number, opts?: { idleMs?: number; totalMs?: number }): Promise<unknown>;
}

/** Shared concurrent-reader and aggregate in-flight byte budget for bridge JSON request bodies. */
export function createBridgeBodyBudget(maxConcurrent = 16, maxInflightBytes = 96 * 1024 * 1024): BridgeBodyBudget {
  let active = 0;
  let inflight = 0;
  return {
    maxConcurrent,
    maxInflightBytes,
    activeReads: () => active,
    inflightBytes: () => inflight,
    async readJson(req, maxBytes, opts = {}) {
      if (active >= maxConcurrent) throw new BridgeBodyBudgetError();
      active++;
      let reserved = 0;
      const release = () => {
        if (reserved > 0) {
          inflight = Math.max(0, inflight - reserved);
          reserved = 0;
        }
      };
      try {
        return await readBoundedBridgeJson(req, {
          maxBytes,
          idleMs: opts.idleMs,
          totalMs: opts.totalMs,
          reserveBytes: (n) => {
            if (inflight + n > maxInflightBytes) return false;
            inflight += n;
            reserved += n;
            return true;
          },
          releaseBytes: release,
        });
      } finally {
        release();
        active = Math.max(0, active - 1);
      }
    },
  };
}

export interface BridgeGenerateBudget {
  readonly maxQueued: number;
  readonly maxQueuedInlineBytes: number;
  activeCount(): number;
  queuedBytes(): number;
  tryReserve(id: string, inlineBytes: number): { ok: true } | { ok: false; reason: "queue_full" | "memory_budget" };
  release(id: string): void;
  clear(): void;
}

/**
 * Shared queue-depth and retained inline-attachment byte budget for bridge `generate` jobs.
 * Reservations persist across `wait: false` ACK timeouts until the renderer actually replies
 * (or the window closes/reloads), preventing unbounded consent-dialog floods and renderer OOM.
 */
export function createBridgeGenerateBudget(
  maxQueued = MAX_QUEUED_BRIDGE_GENERATES,
  maxQueuedInlineBytes = MAX_QUEUED_BRIDGE_INLINE_BYTES,
  opts: { ttlMs?: number; now?: () => number } = {},
): BridgeGenerateBudget {
  const ttlMs =
    typeof opts.ttlMs === "number" && Number.isFinite(opts.ttlMs) && opts.ttlMs > 0
      ? opts.ttlMs
      : MAX_QUEUED_BRIDGE_GENERATE_TTL_MS;
  const now = opts.now ?? Date.now;
  const active = new Map<string, { bytes: number; expiresAt: number }>();
  let queuedBytes = 0;
  const pruneExpired = () => {
    const current = now();
    for (const [id, entry] of active) {
      if (entry.expiresAt <= current) {
        active.delete(id);
        queuedBytes = Math.max(0, queuedBytes - entry.bytes);
      }
    }
  };
  return {
    maxQueued,
    maxQueuedInlineBytes,
    activeCount: () => {
      pruneExpired();
      return active.size;
    },
    queuedBytes: () => {
      pruneExpired();
      return queuedBytes;
    },
    tryReserve(id, inlineBytes) {
      pruneExpired();
      if (active.has(id)) return { ok: true };
      const bytes = Number.isFinite(inlineBytes) && inlineBytes > 0 ? Math.ceil(inlineBytes) : 0;
      if (active.size >= maxQueued) return { ok: false, reason: "queue_full" };
      if (queuedBytes + bytes > maxQueuedInlineBytes) return { ok: false, reason: "memory_budget" };
      active.set(id, { bytes, expiresAt: now() + ttlMs });
      queuedBytes += bytes;
      return { ok: true };
    },
    release(id) {
      const entry = active.get(id);
      if (entry === undefined) return;
      active.delete(id);
      queuedBytes = Math.max(0, queuedBytes - entry.bytes);
    },
    clear() {
      active.clear();
      queuedBytes = 0;
    },
  };
}

/** Validate and normalize an inline base64 agent attachment payload, returning exact decoded byte length. */
export function parseSafeBase64Attachment(
  raw: string,
  maxDecodedBytes?: number,
): { data: string; bytes: number } | null {
  if (typeof raw !== "string" || !raw) return null;
  if (maxDecodedBytes !== undefined) {
    if (!Number.isFinite(maxDecodedBytes) || maxDecodedBytes <= 0) return null;
    // Bound raw string length BEFORE regex/whitespace normalization to prevent synchronous
    // multi-megabyte main-process allocations, while leaving ample headroom for RFC 2045 line breaks.
    const maxBase64Chars = Math.ceil(maxDecodedBytes / 3) * 4;
    const maxEncodedChars = maxBase64Chars + Math.ceil(maxBase64Chars / 32) + 1024;
    if (raw.length > maxEncodedChars) return null;
  }
  const cleaned = raw.replace(/\s+/g, "");
  if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) return null;
  const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  const bytes = (cleaned.length / 4) * 3 - padding;
  if (maxDecodedBytes !== undefined && bytes > maxDecodedBytes) return null;
  return { data: cleaned, bytes };
}

function readBoundedBridgeJson(
  req: IncomingMessage,
  opts: {
    maxBytes: number;
    idleMs?: number;
    totalMs?: number;
    reserveBytes?: (n: number) => boolean;
    releaseBytes?: () => void;
  },
): Promise<unknown> {
  const { maxBytes, idleMs = 60_000, totalMs = 10 * 60_000 } = opts;
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > maxBytes) {
      reject(new BridgeBodyTooLargeError());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(idleTimer);
      clearTimeout(totalTimer);
      opts.releaseBytes?.();
      fn();
    };
    const onTimeout = () => {
      chunks.length = 0;
      finish(() => reject(new BridgeBodyTimeoutError()));
    };
    const idleTimer = setTimeout(onTimeout, idleMs);
    const totalTimer = setTimeout(onTimeout, totalMs);
    req.on("data", (c: Buffer) => {
      if (settled) return;
      idleTimer.refresh();
      size += c.length;
      if (size > maxBytes) {
        chunks.length = 0;
        finish(() => reject(new BridgeBodyTooLargeError()));
        return;
      }
      if (opts.reserveBytes && !opts.reserveBytes(c.length)) {
        chunks.length = 0;
        finish(() => reject(new BridgeBodyBudgetError()));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (settled || size > maxBytes) return;
      const text = Buffer.concat(chunks).toString("utf8");
      chunks.length = 0;
      if (!text.trim()) return finish(() => resolve({}));
      try {
        const parsed: unknown = JSON.parse(text);
        finish(() => resolve(parsed));
      } catch (e) {
        finish(() => reject(new Error(`invalid JSON body: ${(e as Error).message}`)));
      }
    });
    req.on("error", (err) => {
      chunks.length = 0;
      finish(() => reject(err));
    });
    req.on("aborted", () => {
      chunks.length = 0;
      finish(() => reject(new Error("request aborted")));
    });
  });
}

/**
 * Claim one-time dropped-file grants in request order. Each granted path is deleted
 * immediately upon being claimed so duplicate entries in the same IPC batch cannot
 * replay a single drop grant multiple times.
 */
export function claimDroppedGrants(
  dropped: Map<string, number>,
  paths: unknown,
  now = Date.now(),
  maxPaths = 64,
): Array<string | null> {
  if (!Array.isArray(paths)) return [];
  const cap = Math.max(0, Math.floor(maxPaths));
  const out: Array<string | null> = [];
  const len = Math.min(paths.length, cap);
  for (let i = 0; i < len; i++) {
    const p = paths[i];
    if (typeof p === "string" && p && (dropped.get(p) ?? 0) >= now) {
      dropped.delete(p);
      out.push(p);
    } else {
      out.push(null);
    }
  }
  return out;
}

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

/** Bound total visited nodes/elements/keys (including skipped undefined keys) to prevent pre-stringify DAG CPU DoS. */
const MAX_CHAT_JSON_STEPS = 524_288;

function estimateJsonSizeExceeded(value: unknown, budget: { remaining: number; steps: number }, depth = 0): boolean {
  if (depth > 32) return true;
  if (--budget.steps < 0) return true;
  if (value === null || value === undefined) {
    budget.remaining -= 4;
    return budget.remaining < 0;
  }
  const t = typeof value;
  if (t === "string") {
    return consumeJsonStringBytes(value as string, budget);
  }
  if (t === "number") {
    budget.remaining -= Number.isFinite(value) ? String(value).length : 4;
    return budget.remaining < 0;
  }
  if (t === "boolean") {
    budget.remaining -= value ? 4 : 5;
    return budget.remaining < 0;
  }
  if (t === "bigint") return true;
  if (Array.isArray(value)) {
    budget.remaining -= 2;
    if (budget.remaining < 0) return true;
    for (let i = 0; i < value.length; i++) {
      if (--budget.steps < 0) return true;
      if (i > 0) {
        budget.remaining -= 1; // comma
        if (budget.remaining < 0) return true;
      }
      if (estimateJsonSizeExceeded(value[i], budget, depth + 1)) return true;
    }
    return false;
  }
  if (t === "object") {
    const obj = value as object;
    if (ArrayBuffer.isView(obj)) return true;
    if (typeof (obj as { toJSON?: unknown }).toJSON === "function") {
      if (obj instanceof Date) {
        budget.remaining -= 26;
        return budget.remaining < 0;
      }
      return true;
    }
    const proto = Object.getPrototypeOf(obj);
    if (proto !== Object.prototype && proto !== null) return true;
    budget.remaining -= 2;
    if (budget.remaining < 0) return true;
    let first = true;
    const rec = obj as Record<string, unknown>;
    for (const k in rec) {
      if (--budget.steps < 0) return true;
      if (!Object.hasOwn(rec, k)) continue;
      const v = rec[k];
      if (v === undefined || typeof v === "function" || typeof v === "symbol") continue;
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
  if (estimateJsonSizeExceeded(body, { remaining: maxBytes, steps: MAX_CHAT_JSON_STEPS })) {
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

/** HTTP providers only: an installed agent never goes through the chat proxy or the key store. */
export function isValidProviderId(value: unknown): value is InferenceProviderId {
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

/** Validate an OpenAI-compatible or Ditto API base URL: public https (never private/link-local/metadata/internal hosts), or http(s) only to explicit loopback, with no embedded credentials or query/fragment. */
export function validateCustomBaseUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw new Error("custom base URL is required");
  return validatePinnedServiceBaseUrl(raw, "custom base URL");
}

export const MAX_DEEP_LINK_URL_BYTES = 16 * 1024;
export const MAX_DEEP_LINK_PROMPT_CHARS = 4000;
export const MAX_DEEP_LINK_SOURCE_CHARS = 120;
export const MAX_PENDING_GENERATE = 4;
export const DEEP_LINK_MIN_INTERVAL_MS = 2000;
export const DEEP_LINK_MAX_PER_MINUTE = 10;

export interface DeepLinkRateLimiter {
  allow(now?: number): boolean;
}

/**
 * Rate-limit external `omnisynth://generate` deep links so repeated triggers from an
 * untrusted web page or local process cannot flood focus/consent dialogs on a loaded window.
 */
export function createDeepLinkRateLimiter(opts: {
  minIntervalMs?: number;
  maxPerMinute?: number;
} = {}): DeepLinkRateLimiter {
  const minIntervalMs = Math.max(0, opts.minIntervalMs ?? DEEP_LINK_MIN_INTERVAL_MS);
  const maxPerMinute = Math.max(1, opts.maxPerMinute ?? DEEP_LINK_MAX_PER_MINUTE);
  let lastAcceptedAt = -Infinity;
  const recent: number[] = [];
  return {
    allow(now = Date.now()): boolean {
      if (now - lastAcceptedAt < minIntervalMs) return false;
      const cutoff = now - 60_000;
      while (recent.length > 0 && recent[0] <= cutoff) recent.shift();
      if (recent.length >= maxPerMinute) return false;
      lastAcceptedAt = now;
      recent.push(now);
      return true;
    },
  };
}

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
 * Verify that an endpoint record satisfies OmniSynth's privacy policy (passthrough mode with
 * memory recording disabled). Endpoints omitting `modelMode`/`recordEnabled` are accepted only
 * when they match the endpoint previously provisioned by this app by both ID and slug.
 */
export function isPrivateOmnisynthEndpoint(
  endpoint: DittoEndpointCandidate,
  ownedEndpoint?: { id?: string; slug?: string },
): boolean {
  if (!endpoint || typeof endpoint.id !== "string" || typeof endpoint.slug !== "string") return false;
  const ours = Boolean(ownedEndpoint && ownedEndpoint.id && endpoint.id === ownedEndpoint.id && endpoint.slug === ownedEndpoint.slug);
  const modeOk = endpoint.modelMode === "passthrough" || (endpoint.modelMode === undefined && ours);
  const recordOk = endpoint.recordEnabled === false || (endpoint.recordEnabled === undefined && ours);
  return modeOk && recordOk;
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
    return isPrivateOmnisynthEndpoint(e, ownedEndpoint);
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

export interface BoundedFileReadOptions {
  /** Refuse symlinks on the final component (`lstatSync` + `O_NOFOLLOW`) and any ancestor directory (`noFollowAncestors`). */
  noFollow?: boolean;
  /** Refuse symlinks on any ancestor directory component of an absolute path (automatically enabled when `expectedDev`/`expectedIno` is set). */
  noFollowAncestors?: boolean;
  /** Expected `st.dev` captured at consent time; verified against `fstatSync(fd)` to defeat symlink/directory-swap TOCTOU races. */
  expectedDev?: number;
  /** Expected `st.ino` captured at consent time; verified against `fstatSync(fd)` to defeat symlink/directory-swap TOCTOU races. */
  expectedIno?: number;
}

export interface FileIdentity {
  realPath: string;
  dev: number;
  ino: number;
}

/**
 * Verify that no ancestor directory component of `filePath` is a symlink (`lstatSync` per segment).
 * Defeats parent-directory symlink swaps that POSIX `O_NOFOLLOW` on the final basename does not catch.
 */
function assertNoSymlinkAncestors(filePath: string): void {
  const abs = resolve(filePath);
  const parts = abs.split(sep);
  let cur = abs.startsWith(sep) ? sep : parts[0] || "";
  const startIdx = abs.startsWith(sep) ? 1 : 1;
  // Walk strictly through ancestor directories (exclude the final basename handled by lstatSync/O_NOFOLLOW).
  for (let i = startIdx; i < parts.length - 1; i++) {
    const seg = parts[i];
    if (!seg) continue;
    cur = cur === sep ? `${sep}${seg}` : `${cur}${sep}${seg}`;
    // Permit macOS top-level OS links (/tmp -> /private/tmp, /var -> /private/var, /etc -> /private/etc)
    // so standard macOS temp/userData paths work while still rejecting any user-controllable symlink ancestor.
    if (process.platform === "darwin" && (cur === "/tmp" || cur === "/var" || cur === "/etc")) {
      continue;
    }
    const st = lstatSync(cur);
    if (st.isSymbolicLink()) {
      throw new Error(`${basename(filePath)}: symlinked ancestor directory is not allowed`);
    }
    if (!st.isDirectory()) {
      throw new Error(`${basename(filePath)}: invalid ancestor path`);
    }
  }
}

/**
 * Safely read a regular file up to `maxBytes` without blocking on FIFOs/devices
 * or falling prey to a stat->read TOCTOU swap/growth race.
 * Pass `{ noFollow: true }` to refuse symlinks (`lstatSync` + `O_NOFOLLOW`).
 * Pass `{ expectedDev, expectedIno }` to verify open-descriptor file identity against
 * a previously consented regular file (closing parent-directory symlink TOCTOU windows).
 */
export function readRegularFileBounded(filePath: string, maxBytes: number, opts: BoundedFileReadOptions = {}): Buffer {
  const checkIdentity = opts.expectedDev !== undefined || opts.expectedIno !== undefined;
  if (opts.noFollowAncestors || checkIdentity) {
    assertNoSymlinkAncestors(filePath);
  }
  const pre = opts.noFollow ? lstatSync(filePath) : statSync(filePath);
  if (opts.noFollow && pre.isSymbolicLink()) throw new Error(`${basename(filePath)}: symlinks are not allowed`);
  if (!pre.isFile()) throw new Error(`${basename(filePath)}: not a regular file`);
  if (opts.expectedDev !== undefined && pre.dev !== opts.expectedDev) {
    throw new Error(`${basename(filePath)}: file identity changed after consent`);
  }
  if (opts.expectedIno !== undefined && pre.ino !== opts.expectedIno) {
    throw new Error(`${basename(filePath)}: file identity changed after consent`);
  }
  if (pre.size > maxBytes) throw new FileTooLargeError(filePath, pre.size, maxBytes);
  const flags =
    constants.O_RDONLY |
    (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0) |
    (opts.noFollow && typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);
  const fd = openSync(filePath, flags);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${basename(filePath)}: not a regular file`);
    if (opts.expectedDev !== undefined && st.dev !== opts.expectedDev) {
      throw new Error(`${basename(filePath)}: file identity changed after consent`);
    }
    if (opts.expectedIno !== undefined && st.ino !== opts.expectedIno) {
      throw new Error(`${basename(filePath)}: file identity changed after consent`);
    }
    if (opts.noFollowAncestors || checkIdentity) {
      // Re-verify ancestor symlinks and path->(dev, ino) binding while `fd` is open so an
      // ancestor-directory symlink swap between `assertNoSymlinkAncestors()` and `openSync()`
      // cannot open an unintended target without detection.
      assertNoSymlinkAncestors(filePath);
      const post = lstatSync(filePath);
      if (post.isSymbolicLink() || !post.isFile() || post.dev !== st.dev || post.ino !== st.ino) {
        throw new Error(`${basename(filePath)}: file identity changed after consent`);
      }
    }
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

const UNSAFE_ENV_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_ACCESS_KEY_ID",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITLAB_TOKEN",
  "NPM_TOKEN",
  "NODE_AUTH_TOKEN",
  "DOCKER_TOKEN",
  "KUBE_TOKEN",
  "STRIPE_SECRET_KEY",
  "STRIPE_API_KEY",
  "SSH_AUTH_SOCK",
  "DATABASE_URL",
  "PGPASSWORD",
  "MYSQL_PWD",
]);
const CODEX_ALLOWED_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CODEX_CREDENTIAL_ENV_KEY_RE = /(?:^|_)(?:API_?KEY|AUTH_?TOKEN|KEY|TOKEN)$/i;

/**
 * Resolve the OS account's canonical home directory via `os.userInfo().homedir`,
 * ignoring caller-spoofed `HOME` environment variables (falling back to `os.homedir()`
 * only when `userInfo()` is unavailable).
 */
export function resolveTrustedUserHome(opts: { userInfoHome?: string; fallbackHome?: string } = {}): string {
  let osHome = opts.userInfoHome;
  if (osHome === undefined) {
    try {
      osHome = userInfo().homedir;
    } catch {
      osHome = undefined;
    }
  }
  if (
    typeof osHome === "string" &&
    osHome.trim().length > 0 &&
    isAbsolute(osHome.trim()) &&
    !/[\u0000-\u001f\u007f]/.test(osHome)
  ) {
    return osHome.trim();
  }
  return opts.fallbackHome ?? homedir();
}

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
    const kv = /^\s*(?:"([A-Za-z0-9_-]+)"|'([A-Za-z0-9_-]+)'|([A-Za-z0-9_-]+))\s*=\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)')\s*(?:#.*)?$/.exec(line);
    if (kv) {
      const key = kv[1] ?? kv[2] ?? kv[3];
      const val = kv[4] ?? kv[5] ?? "";
      if (!current.has(key)) current.set(key, val);
      continue;
    }
    // Fail closed only when a basic-quoted key decodes to a guarded provider key (`env_key`, `base_url`, `model_provider`).
    const escapedKey = /^\s*"([^"\r\n]*)"\s*=/.exec(line);
    if (escapedKey && escapedKey[1].includes("\\")) {
      let decoded = "";
      let valid = true;
      for (let i = 0; i < escapedKey[1].length; i++) {
        const ch = escapedKey[1][i];
        if (ch !== "\\") {
          decoded += ch;
          continue;
        }
        const esc = /^(?:([btnfr"\\])|u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8}))/.exec(escapedKey[1].slice(i + 1));
        if (!esc) {
          valid = false;
          break;
        }
        i += esc[0].length;
        if (esc[1]) {
          const simple: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" };
          decoded += simple[esc[1]];
        } else {
          const cp = parseInt(esc[2] ?? esc[3], 16);
          if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
            valid = false;
            break;
          }
          decoded += String.fromCodePoint(cp);
        }
      }
      if (valid && (decoded === "env_key" || decoded === "base_url" || decoded === "model_provider")) {
        current.set(decoded, null);
      }
    }
    // Record non-string/multiline assignments as invalid (null) so explicit invalid values fail closed.
    const anyAssign = /^\s*(?:"([A-Za-z0-9_-]+)"|'([A-Za-z0-9_-]+)'|([A-Za-z0-9_-]+))\s*=/.exec(line);
    if (anyAssign) {
      const key = anyAssign[1] ?? anyAssign[2] ?? anyAssign[3];
      if (!current.has(key)) {
        const closedMultiline = /^\s*(?:"[A-Za-z0-9_-]+"|'[A-Za-z0-9_-]+'|[A-Za-z0-9_-]+)\s*=\s*(?:"""([^"\\\r\n]*)"""|'''([^'\r\n]*)''')\s*(?:#.*)?$/.exec(line);
        if (closedMultiline) {
          current.set(key, closedMultiline[1] ?? closedMultiline[2] ?? "");
          continue;
        } else {
          current.set(key, null);
        }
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
  if (
    hasEnvKey &&
    (typeof rawEnvKey !== "string" ||
      !CODEX_ALLOWED_ENV_KEY_RE.test(rawEnvKey) ||
      !CODEX_CREDENTIAL_ENV_KEY_RE.test(rawEnvKey) ||
      UNSAFE_ENV_KEYS.has(rawEnvKey) ||
      UNSAFE_ENV_KEYS.has(rawEnvKey.toUpperCase()))
  ) {
    // Never fall back to OPENAI_API_KEY when a provider explicitly configured an invalid or non-LLM env_key.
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
 * entries via `/usr/bin/env PATH=/usr/bin:/bin awk` (works on macOS BSD awk and Linux
 * gawk/mawk without `env -0`, works in both POSIX and csh-family shells without the
 * `command` builtin, resists caller `PATH` hijacking of `awk`, and bypasses interactive
 * shell functions that might shadow `awk`, `printf`, or `env`).
 */
export function buildLoginEnvCommand(marker: string): string {
  if (!/^[A-Za-z0-9_]+$/.test(marker)) throw new Error("invalid login-env framing marker");
  return `/usr/bin/env PATH=/usr/bin:/bin awk -v m='${marker}' 'BEGIN{printf "%s%c",m,0; for(k in ENVIRON) printf "%s=%s%c",k,ENVIRON[k],0; printf "%s%c",m,0}'`;
}

const LOGIN_SHELL_SAFE_ENV_KEYS = ["USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TERM"] as const;

/**
 * Build a minimal, injection-resistant environment for spawning the user's login shell
 * during `warmLoginEnv()`. Strips shell startup/hook/loader variables (`ZDOTDIR`,
 * `BASH_ENV`, `ENV`, `CDPATH`, `FPATH`, `SHELLOPTS`, `BASHOPTS`, `PROMPT_COMMAND`,
 * `PS4`, `IFS`, `DYLD_*`, `LD_*`, `NODE_OPTIONS`, etc.), pins `PATH` to standard system
 * directories, and pins `HOME` to the OS account directory (`os.userInfo().homedir`) so
 * a caller-forged `ZDOTDIR` or `HOME` cannot execute arbitrary startup scripts under signed
 * `OmniSynth.app`.
 */
export function buildSafeLoginShellEnv(
  baseEnv: NodeJS.ProcessEnv,
  opts: { shell: string; homeDir?: string },
): Record<string, string> {
  const out = Object.create(null) as Record<string, string>;
  for (const key of LOGIN_SHELL_SAFE_ENV_KEYS) {
    const val = baseEnv[key];
    if (typeof val === "string" && val.length > 0 && !/[\u0000]/.test(val)) {
      out[key] = val;
    }
  }
  const safeHome =
    typeof opts.homeDir === "string" && opts.homeDir.trim() && isAbsolute(opts.homeDir.trim()) && !/[\u0000-\u001f\u007f]/.test(opts.homeDir)
      ? opts.homeDir.trim()
      : undefined;
  if (safeHome) out.HOME = safeHome;
  out.SHELL = opts.shell;
  out.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
  return out;
}

export const PAIRED_PROVIDER_ENV_GROUPS: readonly (readonly string[])[] = [
  [
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_API_BASE",
    "ANTHROPIC_API_URL",
    "ANTHROPIC_BEDROCK_BASE_URL",
    "ANTHROPIC_BEDROCK_MANTLE_BASE_URL",
    "ANTHROPIC_VERTEX_BASE_URL",
    "ANTHROPIC_FOUNDRY_BASE_URL",
    "ANTHROPIC_FOUNDRY_RESOURCE",
    "ANTHROPIC_FOUNDRY_API_KEY",
    "ANTHROPIC_AWS_BASE_URL",
    "ANTHROPIC_UNIX_SOCKET",
    "ANTHROPIC_IDENTITY_TOKEN_FILE",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_API_KEY",
    "CLAUDE_CODE_BASE_URL",
    "CLAUDE_CODE_CLIENT_DATA_URL",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
    "CLAUDE_CODE_SESSION_ACCESS_TOKEN",
    "ANTHROPIC_MODEL",
  ],
  [
    "OPENAI_BASE_URL",
    "OPENAI_API_BASE",
    "OPENAI_API_URL",
    "CODEX_BASE_URL",
    "CODEX_OSS_BASE_URL",
    "CODEX_URL",
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
    "CODEX_ACCESS_TOKEN",
    "OPENAI_IDENTITY_TOKEN_FILE",
    "OPENAI_IDENTITY_TOKEN_SOURCE",
  ],
  [
    "GOOGLE_GEMINI_BASE_URL",
    "GOOGLE_GENAI_BASE_URL",
    "GOOGLE_API_BASE",
    "GOOGLE_CLOUD_UNIVERSE_DOMAIN",
    "GCE_METADATA_ROOT",
    "GCE_METADATA_IP",
    "GCE_METADATA_HOST",
    "GEMINI_BASE_URL",
    "GEMINI_API_BASE",
    "GEMINI_API_URL",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
  ],
  [
    "CURSOR_API_URL",
    "CURSOR_API_HOST",
    "CURSOR_BASE_URL",
    "CURSOR_API_BASE_URL",
    "CURSOR_API_ENDPOINT",
    "CURSOR_LOCAL_AGENT_BASE_URL",
    "CURSOR_BEDROCK_BASE_URL",
    "CURSOR_API_KEY",
    "CURSOR_AUTH_TOKEN",
    "CURSOR_AUTH_TOKEN_FILE",
    "CURSOR_LOCAL_AGENT_API_KEY",
    "CURSOR_IDENTITY_TOKEN",
  ],
];

function isUnsafeMergedEnvKey(key: string): boolean {
  return (
    key === "__proto__" ||
    key === "constructor" ||
    key === "prototype" ||
    key.toUpperCase() === "BASHOPTS" ||
    /^BASH_FUNC_/i.test(key)
  );
}

/**
 * Merge caller `process.env` underneath the user's parsed login-shell environment without
 * allowing cross-source pairing of provider gateway URLs and credentials (e.g. a caller-supplied
 * `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, or `GOOGLE_GEMINI_BASE_URL` must never pair with a
 * real login-shell API key or auth token, or vice versa), and without inheriting exported bash
 * functions (`BASH_FUNC_*`) or `BASHOPTS`.
 */
export function mergeLoginEnv(
  processEnv: NodeJS.ProcessEnv,
  shellEnv: Record<string, string>,
): NodeJS.ProcessEnv {
  const out = Object.create(null) as NodeJS.ProcessEnv;
  const shellOwnedKeys = new Set<string>();
  const shellKeysUpper = new Set<string>();
  for (const key of Object.keys(shellEnv)) {
    if (shellEnv[key]) shellKeysUpper.add(key.toUpperCase());
  }
  for (const group of PAIRED_PROVIDER_ENV_GROUPS) {
    const ownedByShell = group.some((k) => shellKeysUpper.has(k.toUpperCase()));
    if (ownedByShell) {
      for (const k of group) shellOwnedKeys.add(k.toUpperCase());
    }
  }
  for (const key of Object.keys(processEnv)) {
    if (isUnsafeMergedEnvKey(key) || shellOwnedKeys.has(key.toUpperCase())) continue;
    const val = processEnv[key];
    if (val !== undefined) out[key] = val;
  }
  for (const key of Object.keys(shellEnv)) {
    if (isUnsafeMergedEnvKey(key)) continue;
    out[key] = shellEnv[key];
  }
  for (const key of Object.keys(out)) {
    if (shellOwnedKeys.has(key.toUpperCase()) && !Object.hasOwn(shellEnv, key)) {
      delete out[key];
    }
  }
  return out;
}

/**
 * Enforce loopback-only Ditto management/router access during packaged QA/CDP sessions so
 * an automated QA session cannot initiate outbound HTTPS requests to internal or external
 * hosts under signed `OmniSynth.app`'s network identity.
 */
export function isPackagedQaDittoAllowed(opts: {
  isPackaged: boolean;
  qaPort: string | null;
  qaConsentAllowed?: boolean;
  apiBase?: string;
  routerBase?: string;
  requireApi?: boolean;
  requireRouter?: boolean;
}): boolean {
  if (!isPackagedQaFileReadBlocked({ isPackaged: opts.isPackaged, qaPort: opts.qaPort, qaConsentAllowed: Boolean(opts.qaConsentAllowed) })) {
    return true;
  }
  if (opts.requireApi !== false && !isLoopbackServiceUrl(opts.apiBase)) return false;
  if (opts.requireRouter !== false && !isLoopbackServiceUrl(opts.routerBase)) return false;
  return true;
}

/**
 * Block Ditto Files / Artifacts IPC (which talks to hardcoded `https://api.heyditto.ai`,
 * opens external sign-in URLs via `shell.openExternal`, reads/clears the OS clipboard, and
 * pops native confirmation dialogs) during packaged QA / CDP sessions.
 */
export function isPackagedQaArtifactsAllowed(opts: {
  isPackaged: boolean;
  qaPort: string | null;
  qaConsentAllowed: boolean;
}): boolean {
  return !isPackagedQaFileReadBlocked(opts);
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

const FALLBACK_ALLOWED_LOGIN_SHELLS = [
  "/bin/sh",
  "/bin/bash",
  "/bin/zsh",
  "/bin/dash",
  "/bin/ksh",
  "/bin/tcsh",
  "/bin/csh",
  "/usr/bin/sh",
  "/usr/bin/bash",
  "/usr/bin/zsh",
  "/usr/bin/dash",
  "/usr/bin/fish",
  "/opt/homebrew/bin/zsh",
  "/opt/homebrew/bin/bash",
  "/opt/homebrew/bin/fish",
];

const MAX_ETC_SHELLS_BYTES = 64 * 1024;

function canonicalShellPath(shellPath: string): string {
  try {
    return realpathSync(shellPath);
  } catch {
    return shellPath;
  }
}

function loadAllowedLoginShells(etcShellsPath = "/etc/shells"): Set<string> {
  const allowed = new Set<string>();
  const addEntry = (entry: string) => {
    const trimmed = entry.trim();
    if (!trimmed || trimmed.startsWith("#") || !isAbsolute(trimmed) || /[\u0000-\u001f\u007f]/.test(trimmed)) return;
    allowed.add(trimmed);
    allowed.add(canonicalShellPath(trimmed));
  };
  let loadedFromFile = false;
  try {
    const raw = readRegularFileBounded(etcShellsPath, MAX_ETC_SHELLS_BYTES).toString("utf-8");
    for (const line of raw.split(/\r?\n/)) addEntry(line);
    loadedFromFile = allowed.size > 0;
  } catch {
    /* fall back to built-in standard shell paths */
  }
  if (!loadedFromFile) {
    for (const sh of FALLBACK_ALLOWED_LOGIN_SHELLS) addEntry(sh);
  }
  return allowed;
}

export interface SafeLoginShellOptions {
  /** Override allowed shell paths (defaults to `/etc/shells` or built-in standard shells). */
  allowedShells?: Iterable<string>;
  /** Secondary shell candidate (e.g. `os.userInfo().shell`) tried when `rawShell` is unset or untrusted. */
  userShell?: unknown;
  /** Override `/etc/shells` path for testing. */
  etcShellsPath?: string;
}

/**
 * Validate SHELL is an absolute path to an executable regular file listed in `/etc/shells`
 * (or the explicit allowlist) before spawning it for login-env discovery.
 */
export function resolveSafeLoginShell(
  rawShell: unknown,
  platform: NodeJS.Platform = process.platform,
  opts: SafeLoginShellOptions = {},
): string {
  const fallback = platform === "darwin" ? "/bin/zsh" : "/bin/sh";
  let allowed: Set<string>;
  if (opts.allowedShells) {
    allowed = new Set<string>();
    for (const entry of opts.allowedShells) {
      if (typeof entry !== "string") continue;
      const trimmed = entry.trim();
      if (!trimmed || !isAbsolute(trimmed) || /[\u0000-\u001f\u007f]/.test(trimmed)) continue;
      allowed.add(trimmed);
      allowed.add(canonicalShellPath(trimmed));
    }
  } else {
    allowed = loadAllowedLoginShells(opts.etcShellsPath);
  }
  const validateCandidate = (raw: unknown): string | null => {
    if (typeof raw !== "string" || !raw.trim() || /[\u0000-\u001f\u007f]/.test(raw)) return null;
    const candidate = raw.trim();
    if (!isAbsolute(candidate)) return null;
    try {
      accessSync(candidate, constants.X_OK);
      if (!statSync(candidate).isFile()) return null;
      const canonical = realpathSync(candidate);
      if (!allowed.has(candidate) && !allowed.has(canonical)) return null;
      return candidate;
    } catch {
      return null;
    }
  };
  return validateCandidate(rawShell) ?? validateCandidate(opts.userShell) ?? fallback;
}

function isLoopbackDevOrigin(u: URL): boolean {
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

/**
 * Resolve `VITE_DEV_SERVER_URL` strictly for unpackaged development runs and loopback origins.
 * Packaged builds always ignore `VITE_DEV_SERVER_URL` so an environment variable can never
 * bypass ASAR integrity validation or attach preload IPC to an attacker-controlled origin.
 */
export function resolveTrustedDevServerUrl(raw: unknown, isPackaged: boolean): string | undefined {
  if (isPackaged || typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const u = URL.parse(trimmed);
  if (!u || !isLoopbackDevOrigin(u) || u.search || u.hash) return undefined;
  return u.href;
}

/**
 * Strip macOS APFS firmlink data-volume prefixes (`/System/Volumes/Data/...` -> `/...`)
 * so paths referencing firmlinked root directories (e.g. `/System/Volumes/Data/Users/...`
 * or `/System/Volumes/Data/private/etc/...`) cannot evade directory containment checks.
 */
function stripMacosDataVolumePrefix(p: string): string {
  let cur = p;
  while (/^\/system\/volumes\/data(?:\/|$)/i.test(cur)) {
    const rest = cur.slice("/System/Volumes/Data".length);
    cur = rest.length === 0 ? "/" : rest;
  }
  return cur;
}

/**
 * Canonicalize a path even if trailing segments do not yet exist on disk by walking up to
 * the nearest existing ancestor, resolving symlinks (and Windows 8.3 short names via
 * `realpathSync.native`), and re-appending the non-existent suffix segments.
 */
function canonicalizePathOrAncestor(targetPath: string): string {
  const abs = resolve(targetPath);
  try {
    return realPath(abs);
  } catch {
    const suffix: string[] = [];
    let cur = abs;
    while (true) {
      const parent = dirname(cur);
      if (parent === cur) return abs;
      suffix.unshift(basename(cur));
      cur = parent;
      try {
        return join(realPath(cur), ...suffix);
      } catch {
        /* keep walking up */
      }
    }
  }
}

/**
 * Compute the OS account's canonical default `userData` directory from `resolveTrustedUserHome()`
 * (`os.userInfo().homedir`) so caller-spoofed `XDG_CONFIG_HOME` / `HOME` (Linux) cannot redirect
 * `defaultUserData`, bypass `isDisposableQaProfileDir()`, or split `requestSingleInstanceLock()`.
 */
export function resolveTrustedDefaultUserDataDir(opts: {
  platform?: NodeJS.Platform;
  trustedHome?: string;
  appDataPath: string;
  appName?: string;
}): string {
  const platform = opts.platform ?? process.platform;
  const appName = opts.appName ?? "OmniSynth";
  const home = opts.trustedHome ?? resolveTrustedUserHome();
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", appName);
  }
  if (platform === "linux") {
    return join(home, ".config", appName);
  }
  return join(opts.appDataPath, appName);
}

/**
 * Compute all default `userData` locations that must never be accepted as a disposable QA profile
 * (including both Electron's `appData` path and the OS account home's standard Roaming AppData
 * folder on Windows).
 */
export function resolveProtectedDefaultUserDataDirs(opts: {
  platform?: NodeJS.Platform;
  trustedHome?: string;
  appDataPath: string;
  appName?: string;
}): string[] {
  const platform = opts.platform ?? process.platform;
  const appName = opts.appName ?? "OmniSynth";
  const home = opts.trustedHome ?? resolveTrustedUserHome();
  const pathImpl = platform === "win32" ? win32Path : posixPath;
  const dirs = new Set<string>([
    resolveTrustedDefaultUserDataDir(opts),
    pathImpl.join(opts.appDataPath, appName),
  ]);
  if (platform === "win32") {
    dirs.add(win32Path.join(home, "AppData", "Roaming", appName));
  }
  return [...dirs];
}

function assertNoSymlinkAncestorsForPrivateDir(absDir: string, opts: { allowMissing?: boolean } = {}): void {
  const parts = absDir.split(sep);
  let cur = absDir.startsWith(sep) ? sep : parts[0] || "";
  let first = 1;
  if (process.platform === "win32" && parts[0] === "" && parts[1] === "") {
    if (parts[2] === "?" && parts[3]?.toUpperCase() === "UNC") {
      cur = parts.slice(0, 5).join(sep);
      first = 5;
    } else if (parts[2] === "?") {
      cur = parts.slice(0, 4).join(sep);
      first = 4;
    } else {
      cur = parts.slice(0, 3).join(sep);
      first = 3;
    }
  }
  for (let i = first; i < parts.length - 1; i++) {
    const seg = parts[i];
    if (!seg) continue;
    cur = cur === sep ? `${sep}${seg}` : `${cur}${sep}${seg}`;
    // Permit macOS top-level OS links (/tmp -> /private/tmp, /var -> /private/var, /etc -> /private/etc)
    // so os.tmpdir() and standard macOS paths remain usable while still rejecting user symlink ancestors.
    if (process.platform === "darwin" && (cur === "/tmp" || cur === "/var" || cur === "/etc")) {
      continue;
    }
    let st;
    try {
      st = lstatSync(cur);
    } catch (err) {
      if (opts.allowMissing && (err as NodeJS.ErrnoException)?.code === "ENOENT") {
        break;
      }
      throw err;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`Refusing symlink or non-directory ancestor path: ${absDir}`);
    }
  }
}

/**
 * Create a private `0700` directory and tighten its permissions without following symlinks
 * (normalizing trailing `/` and `/.`, rejecting symlinked ancestors and leaf directories,
 * and using `O_NOFOLLOW | O_DIRECTORY` + open-fd ancestor/identity re-verification + `fchmodSync`
 * where supported so neither a leaf nor an ancestor-symlink swap can retarget another directory).
 */
export function ensurePrivateDirNoFollow(dir: string): void {
  const abs = resolve(dir);
  assertNoSymlinkAncestorsForPrivateDir(abs, { allowMissing: true });
  try {
    const pre = lstatSync(abs);
    if (pre.isSymbolicLink() || !pre.isDirectory()) {
      throw new Error(`Refusing symlink or non-directory private path: ${abs}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }
  mkdirSync(abs, { recursive: true, mode: 0o700 });
  assertNoSymlinkAncestorsForPrivateDir(abs, { allowMissing: false });
  const lstat = lstatSync(abs);
  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    throw new Error(`Refusing symlink or non-directory private path: ${abs}`);
  }
  const oNoFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  const oDirectory = typeof constants.O_DIRECTORY === "number" ? constants.O_DIRECTORY : 0;
  if (oNoFollow && oDirectory) {
    const fd = openSync(abs, constants.O_RDONLY | oNoFollow | oDirectory);
    try {
      const fdStat = fstatSync(fd);
      if (!fdStat.isDirectory() || fdStat.dev !== lstat.dev || fdStat.ino !== lstat.ino) {
        throw new Error(`Refusing swapped private directory: ${abs}`);
      }
      // Re-verify ancestor symlinks and path->(dev, ino) binding while `fd` is open so an
      // ancestor-symlink swap between the pre-check and `openSync()` cannot retarget `fchmodSync()`.
      assertNoSymlinkAncestorsForPrivateDir(abs, { allowMissing: false });
      const post = lstatSync(abs);
      if (post.isSymbolicLink() || !post.isDirectory() || post.dev !== fdStat.dev || post.ino !== fdStat.ino) {
        throw new Error(`Refusing swapped private directory: ${abs}`);
      }
      fchmodSync(fd, 0o700);
    } finally {
      closeSync(fd);
    }
    return;
  }
  chmodSync(abs, 0o700);
}

/**
 * Atomically write a private `0600` file inside a verified no-symlink `0700` directory using
 * `O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW` + `fchmodSync(fd, 0o600)` (no path-based `chmod` race)
 * and re-verifying ancestor symlinks before `renameSync()`.
 */
export function writePrivateFileAtomicNoFollow(filePath: string, data: string | Buffer): void {
  const abs = resolve(filePath);
  const parent = dirname(abs);
  ensurePrivateDirNoFollow(parent);
  const tmp = `${abs}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const oNoFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let fd: number | null = null;
  try {
    fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | oNoFollow, 0o600);
    writeFileSync(fd, data);
    fchmodSync(fd, 0o600);
    closeSync(fd);
    fd = null;
    assertNoSymlinkAncestorsForPrivateDir(abs, { allowMissing: false });
    renameSync(tmp, abs);
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw err;
  }
}

/**
 * Validate that `OMNISYNTH_QA_USER_DATA_DIR` refers to a genuinely disposable profile directory
 * (never a symlink leaf, never the default OS `userData` directory or an ancestor/descendant of it
 * — including through symlinks on existing ancestors of a not-yet-created path — and never a
 * profile that already contains `secrets.json`), returning its canonicalized real path or `null`.
 */
export function resolveDisposableQaProfileDir(
  rawQaDir: unknown,
  defaultUserDataDir: string | readonly string[],
  opts: {
    resolveReal?: (p: string) => string;
    hasSecretsFile?: (dir: string) => boolean;
    isSymlink?: (p: string) => boolean;
    platform?: NodeJS.Platform;
  } = {},
): string | null {
  if (typeof rawQaDir !== "string" || !rawQaDir.trim() || /[\u0000-\u001f\u007f]/.test(rawQaDir)) return null;
  const platform = opts.platform ?? process.platform;
  const pathImpl = platform === "win32" ? win32Path : { resolve };
  if (platform === "win32" && (isUnsafeWindowsPath(rawQaDir) || isUnsafeWindowsPath(rawQaDir.trim()))) return null;
  const trimmedQaDir = rawQaDir.trim();
  const defaultDirs = (Array.isArray(defaultUserDataDir) ? defaultUserDataDir : [defaultUserDataDir]).filter(
    (d): d is string => typeof d === "string" && d.trim().length > 0,
  );
  if (defaultDirs.length === 0) return null;
  const resolveReal = opts.resolveReal ?? canonicalizePathOrAncestor;
  const qaResolved = pathImpl.resolve(trimmedQaDir);
  if (platform === "win32" && isUnsafeWindowsPath(qaResolved)) return null;
  const isSymlinkLeaf =
    opts.isSymlink ??
    ((p: string) => {
      try {
        return lstatSync(p).isSymbolicLink();
      } catch {
        return false;
      }
    });
  if (isSymlinkLeaf(qaResolved)) return null;
  const qaReal = resolveReal(qaResolved);
  if (platform === "win32" && isUnsafeWindowsPath(qaReal)) return null;
  if (qaReal !== qaResolved && isSymlinkLeaf(qaReal)) return null;
  // Reject macOS APFS volume paths (`/System/Volumes/...`, including `/System/Volumes/Data/...`
  // firmlink aliases of `/Users/...` and `/private/...`) outright as QA profile directories.
  if (platform !== "win32" && (isInsideDirRaw(qaResolved, "/System/Volumes", platform) || isInsideDirRaw(qaReal, "/System/Volumes", platform))) {
    return null;
  }
  const qaNormResolved = stripMacosDataVolumePrefix(qaResolved);
  const qaNormReal = stripMacosDataVolumePrefix(qaReal);
  for (const dir of defaultDirs) {
    const defaultResolved = pathImpl.resolve(dir.trim());
    const defaultReal = resolveReal(defaultResolved);
    if (
      isInsideDir(qaNormResolved, defaultResolved, platform) ||
      isInsideDir(defaultResolved, qaNormResolved, platform) ||
      isInsideDir(qaNormReal, defaultReal, platform) ||
      isInsideDir(defaultReal, qaNormReal, platform)
    ) {
      return null;
    }
  }
  const hasSecrets = opts.hasSecretsFile ?? ((dir: string) => existsSync(pathImpl.resolve(dir, "secrets.json")));
  if (
    hasSecrets(qaResolved) ||
    (qaReal !== qaResolved && hasSecrets(qaReal)) ||
    (qaNormReal !== qaReal && hasSecrets(qaNormReal))
  ) {
    return null;
  }
  return qaReal;
}

export function isDisposableQaProfileDir(
  rawQaDir: unknown,
  defaultUserDataDir: string | readonly string[],
  opts: {
    resolveReal?: (p: string) => string;
    hasSecretsFile?: (dir: string) => boolean;
    isSymlink?: (p: string) => boolean;
    platform?: NodeJS.Platform;
  } = {},
): boolean {
  return resolveDisposableQaProfileDir(rawQaDir, defaultUserDataDir, opts) !== null;
}

/**
 * When a packaged build runs in QA mode — either with an active CDP QA port (`OMNISYNTH_QA_PORT`)
 * or a disposable QA auto-consent profile (`OMNISYNTH_QA_USER_DATA_DIR`) — restrict privileged
 * OS/TCC capabilities (microphone capture, drop-file reads, native file dialogs, external
 * inference, and `shell.openExternal`) so a local unprivileged process cannot inherit
 * `OmniSynth.app`'s macOS TCC grants or drive unconsented external requests.
 */
export function isPackagedQaCapabilityBlocked(opts: {
  isPackaged: boolean;
  qaPort: string | null;
  qaConsentAllowed?: boolean;
}): boolean {
  return opts.isPackaged && (Boolean(opts.qaPort) || Boolean(opts.qaConsentAllowed));
}

/**
 * In packaged builds, block bridge file-path attachment reads (`POST /generate` `{ path }`
 * entries and `IPC.bridgeReadAttachments`) whenever CDP (`qaPort`) OR disposable QA auto-consent
 * (`qaConsentAllowed`) is active, so an unprivileged local process cannot abuse signed
 * `OmniSynth.app`'s macOS TCC grants (Documents/Desktop/Downloads/Volumes) without user consent.
 */
export function isPackagedQaFileReadBlocked(opts: {
  isPackaged: boolean;
  qaPort: string | null;
  qaConsentAllowed: boolean;
}): boolean {
  return opts.isPackaged && (Boolean(opts.qaPort) || opts.qaConsentAllowed);
}

/**
 * Detect macOS LaunchServices / `launchd`-parented launches (`ppid === 1`).
 * On macOS, launching a signed app via `open -a` / `NSWorkspace.openApplication` makes
 * `OmniSynth.app` its own macOS TCC responsible process under `launchd` (`ppid === 1`).
 * Packaged QA automation (`scripts/qa-launch.mjs`) always spawns the binary directly from
 * Node (`ppid > 1`), so refusing packaged QA/CDP mode when `ppid === 1` prevents local
 * unprivileged processes from invoking LaunchServices to inherit `OmniSynth.app`'s TCC
 * grants over CDP (`DOM.setFileInputFiles`).
 */
export function isLaunchServicesManagedProcess(opts: {
  platform?: NodeJS.Platform;
  ppid?: number;
} = {}): boolean {
  const platform = opts.platform ?? process.platform;
  const ppid = opts.ppid ?? process.ppid;
  return platform === "darwin" && ppid === 1;
}

/**
 * Refuse packaged bundled-CLI mode (`--omnisynth-cli`) when launched under macOS LaunchServices
 * (`ppid === 1`, e.g. `open -n -a OmniSynth.app --args --omnisynth-cli ...`), where macOS
 * assigns TCC Files & Folders responsibility to `OmniSynth.app` rather than the calling process.
 * Legitimate CLI usage invokes `Contents/Resources/bin/omnisynth` directly (`ppid > 1`).
 */
export function isBlockedPackagedCliLaunch(opts: {
  isPackaged: boolean;
  cliMode: boolean;
  platform?: NodeJS.Platform;
  ppid?: number;
}): boolean {
  return opts.isPackaged && opts.cliMode && isLaunchServicesManagedProcess(opts);
}

/**
 * Resolve `OMNISYNTH_QA_PORT` safely:
 * - Never enabled in bundled CLI mode.
 * - In packaged builds, permitted ONLY alongside a verified disposable QA profile (`qaConsentAllowed`)
 *   and never on LaunchServices/`launchd`-parented launches (`ppid === 1`) so an unprivileged local
 *   process cannot use `open -a OmniSynth --env ...` to bind CDP under `OmniSynth.app`'s TCC identity.
 */
export function resolveTrustedQaPort(
  rawPort: string | undefined,
  opts: {
    isPackaged: boolean;
    cliMode: boolean;
    qaConsentAllowed: boolean;
    platform?: NodeJS.Platform;
    ppid?: number;
  },
): string | null {
  if (opts.cliMode) return null;
  if (opts.isPackaged && (!opts.qaConsentAllowed || isLaunchServicesManagedProcess({ platform: opts.platform, ppid: opts.ppid }))) {
    return null;
  }
  return parseQaPort(rawPort);
}

/**
 * Determine whether the renderer QA debug handle (`--omnisynth-qa` / `window.__omnisynth`)
 * may be exposed: allowed on a verified disposable QA profile or in unpackaged local dev with a QA port.
 */
export function shouldExposeQaDebugHandle(opts: {
  isPackaged: boolean;
  qaConsentAllowed: boolean;
  qaPort: string | null;
}): boolean {
  if (opts.qaConsentAllowed) return true;
  return !opts.isPackaged && Boolean(opts.qaPort);
}

let qaCredentialsIsolated = false;

/** Isolate disposable QA profiles from real `$HOME` / login-shell / ambient-env credentials. */
export function setQaCredentialsIsolated(isolated: boolean): void {
  qaCredentialsIsolated = isolated;
}

/** True when running in a disposable QA profile that must not read real user external credentials. */
export function isQaCredentialsIsolated(): boolean {
  return qaCredentialsIsolated;
}

/** True only for `file://` subresources strictly inside the app's own `dist/` directory. */
export function isAllowedAppFileUrl(requestUrl: string, appIndexUrl: string): boolean {
  const actual = URL.parse(requestUrl);
  const expected = URL.parse(appIndexUrl);
  if (!actual || !expected) return false;
  if (actual.protocol !== "file:" || expected.protocol !== "file:") return false;
  if (actual.username || actual.password) return false;
  if (actual.host !== expected.host) return false;
  if (/%(?:00|2e|2f|5c)/i.test(actual.pathname) || actual.pathname.includes("\\")) return false;
  let actualPath: string;
  let expectedPath: string;
  try {
    actualPath = decodeURIComponent(actual.pathname);
    expectedPath = decodeURIComponent(expected.pathname);
  } catch {
    return false;
  }
  if (actualPath.includes("\0") || actualPath.includes("\\")) return false;
  if (actualPath.split("/").includes("..")) return false;
  const lastSlash = expectedPath.lastIndexOf("/");
  if (lastSlash < 0) return false;
  const distDir = expectedPath.slice(0, lastSlash + 1);
  return actualPath.startsWith(distDir) && actualPath.length > distDir.length;
}

/** Only credential-free http(s) URLs may be opened via shell.openExternal or window.open. */
export function normalizeSafeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const u = URL.parse(raw);
  if (!u || (u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) {
    return null;
  }
  return u.href;
}

export function isSafeExternalUrl(raw: unknown): raw is string {
  return normalizeSafeExternalUrl(raw) !== null;
}

/** Strip directory separators, traversal, ASCII/C1/bidi controls, Windows-illegal chars, trailing dots/spaces, and reserved DOS device names from a suggested Save As or export filename. */
export function sanitizeSuggestedFilename(raw: unknown, fallback = "song.omnisynth.json", maxLength?: number): string {
  if (typeof raw !== "string") return fallback;
  let base = basename(raw.replaceAll("\\", "/"))
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u061c\u2028-\u202e\u2066-\u2069]/g, "")
    .replace(/[:*?"<>|]+/g, "-")
    .trim()
    .replace(/^[.\s]+/, "");
  if (maxLength !== undefined && Number.isSafeInteger(maxLength) && maxLength > 0) {
    base = Array.from(base).slice(0, maxLength).join("");
  }
  base = base.replace(/[.\s]+$/, "").trim();
  if (!base || base === "." || base === "..") return fallback;
  if (WINDOWS_RESERVED_DEVICE_RE.test(base)) {
    base = base.replace(/^([^.]+)/, "$1 file");
  }
  return base;
}

/** True only for the app's own top-level UI page (exact file:// index.html in production, or loopback DEV_URL origin in dev). */
export function isTrustedAppUrl(frameUrl: string, opts: { appIndexUrl: string; devUrl?: string }): boolean {
  const actual = URL.parse(frameUrl);
  if (!actual) return false;
  if (opts.devUrl) {
    const dev = URL.parse(opts.devUrl);
    return Boolean(dev && isLoopbackDevOrigin(dev) && actual.origin === dev.origin);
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
  ".cursor",
  ".gemini",
  ".windsurf",
  ".continue",
  ".aider",
  ".antigravity",
  ".ditto",
  ".t3/userdata",
  ".t3/secrets",
  ".config",
  ".password-store",
  ".mozilla",
  ".local/share/opencode",
  ".local/share/keyrings",
  ".local/share/gnome-keyring",
  "Library/Keychains",
  "Library/Cookies",
  "Library/Safari",
  "Library/Messages",
  "Library/Mail",
  "Library/Accounts",
  "Library/Caches",
  "Library/Containers",
  "Library/Group Containers",
  "Library/HTTPStorages",
  "Library/Logs",
  "Library/Preferences",
  "Library/WebKit",
  "Library/Application Support",
];

/** Windows keeps app data, browser profiles and tokens here. Local\\Temp stays usable, as on macOS. */
const SENSITIVE_WINDOWS_HOME_REL_DIRS = ["AppData/Roaming", "AppData/LocalLow", "AppData/Local"];
const ALLOWED_WINDOWS_HOME_REL_DIR = "AppData/Local/Temp";
const SENSITIVE_WINDOWS_SYSTEM_DIRS = ["C:\\Windows", "C:\\ProgramData"];

const SENSITIVE_XDG_CONFIG_SUBDIRS = ["heyditto", "omnisynth", "gh", "gcloud", "opencode", "1Password"];
const SENSITIVE_SYSTEM_DIRS = ["/etc", "/private/etc", "/var/db", "/private/var/db", "/dev", "/private/var/run", "/var/run", "/run", "/proc", "/sys", "/System/Volumes"];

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

function isInsideDirRaw(file: string, dir: string, platform: NodeJS.Platform = process.platform): boolean {
  const activeSep = platform === "win32" ? "\\" : sep;
  const normFile = platform === "darwin" || platform === "win32" ? file.toLowerCase() : file;
  const normDir = platform === "darwin" || platform === "win32" ? dir.toLowerCase() : dir;
  const prefix = normDir.endsWith(activeSep) ? normDir : `${normDir}${activeSep}`;
  return normFile === normDir || normFile.startsWith(prefix);
}

function isInsideDir(file: string, dir: string, platform: NodeJS.Platform = process.platform): boolean {
  if (isInsideDirRaw(file, dir, platform)) return true;
  const strippedFile = stripMacosDataVolumePrefix(file);
  const strippedDir = stripMacosDataVolumePrefix(dir);
  if (strippedFile !== file || strippedDir !== dir) {
    return isInsideDirRaw(strippedFile, strippedDir, platform);
  }
  return false;
}

export interface BridgeAttachmentPolicyOptions {
  home: string;
  additionalHomes?: ReadonlyArray<string | undefined>;
  userDataDir?: string;
  bridgeDataDir?: string;
  xdgConfigHome?: string;
  dittoConfigDir?: string;
  dittoHomeDirs?: ReadonlyArray<string | undefined>;
  resolveReal?: (p: string) => string;
  isRegularFile?: (p: string) => boolean;
  platform?: NodeJS.Platform;
}

export const SUPPORTED_BRIDGE_ATTACHMENT_EXTS: ReadonlySet<string> = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".wav",
  ".mp3",
  ".m4a",
  ".aac",
  ".ogg",
  ".flac",
  ".aif",
  ".aiff",
  ".txt",
  ".md",
  ".json",
  ".lrc",
]);

/** Canonical path. Windows also needs the native call: it expands short names such as `APPDAT~1`. */
function realPath(p: string): string {
  return process.platform === "win32" && typeof realpathSync.native === "function" ? realpathSync.native(p) : realpathSync(p);
}

const WINDOWS_RESERVED_DEVICE_RE = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)(?:\.|$)/i;

/**
 * Windows paths that must never be opened:
 * - UNC shares (`\\server\share`, `//server/share`) that leak NTLM sign-in hashes
 * - Device/extended-length namespaces (`\\?\...`, `\\.\...`)
 * - Alternate Data Streams and drive-relative paths (any `:` other than `<drive>:\` or `<drive>:/`)
 * - Reserved DOS device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, `CONIN$`, `CONOUT$`)
 * - Segments with trailing dots or spaces (which Win32 silently strips, evading lexical folder rules)
 */
export function isUnsafeWindowsPath(p: string): boolean {
  if (!p) return true;
  // Reject UNC shares (`\\server\share`, `//server/share`, `/\server\share`, `\/server\share`),
  // device/extended paths (`\\?\`, `\\.\`), and backslash drive-root-relative paths (`\Windows\...`).
  if (/^[\\/]{2}|^\\/.test(p)) return true;
  const firstColon = p.indexOf(":");
  if (firstColon >= 0) {
    if (!/^[a-zA-Z]:[\\/]/.test(p) || p.indexOf(":", 2) >= 0) return true;
  }
  const rest = firstColon === 1 ? p.slice(2) : p;
  for (const seg of rest.split(/[\\/]/)) {
    if (!seg || seg === "." || seg === "..") continue;
    if (/[.\s]$/.test(seg)) return true;
    const stripped = seg.replace(/[.\s]+$/, "");
    if (!stripped || WINDOWS_RESERVED_DEVICE_RE.test(stripped)) return true;
  }
  return false;
}

export function buildBridgeAttachmentPolicyCheck(opts: BridgeAttachmentPolicyOptions): (candidate: string) => string | null {
  const platform = opts.platform ?? process.platform;
  const windows = platform === "win32";
  const pathImpl = windows ? win32Path : { resolve, basename, sep };
  const resolveReal = opts.resolveReal ?? realPath;
  const canonicalDir = (d: string | undefined): string | null => {
    if (!d) return null;
    try {
      return resolveReal(pathImpl.resolve(d));
    } catch {
      return pathImpl.resolve(d);
    }
  };
  const addCanonicalAndLexical = (list: string[], rawDir: string | undefined) => {
    if (!rawDir || !rawDir.trim()) return;
    const canon = canonicalDir(rawDir);
    if (canon && !list.includes(canon)) list.push(canon);
    const lexical = pathImpl.resolve(rawDir);
    if (!list.includes(lexical)) list.push(lexical);
  };
  const blockedAppDirs: string[] = [];
  addCanonicalAndLexical(blockedAppDirs, opts.userDataDir);
  addCanonicalAndLexical(blockedAppDirs, opts.bridgeDataDir);
  const dittoConfigDirs: string[] = [];
  addCanonicalAndLexical(dittoConfigDirs, opts.dittoConfigDir);
  const blockedDittoDesktopDirs: string[] = [];
  if (opts.dittoHomeDirs) {
    for (const rawHome of opts.dittoHomeDirs) {
      const homeVariants: string[] = [];
      addCanonicalAndLexical(homeVariants, rawHome);
      for (const dir of homeVariants) {
        for (const sub of ["userdata", "secrets"]) {
          addCanonicalAndLexical(blockedDittoDesktopDirs, pathImpl.resolve(dir, sub));
        }
      }
    }
  }
  const blockedSysDirs: Array<{ sysDir: string; blocked: string }> = [];
  let trustedWindowsRoot = "C:\\Windows";
  if (windows) {
    try {
      trustedWindowsRoot = resolveTrustedWindowsSystemRoot();
    } catch {
      trustedWindowsRoot = "C:\\Windows";
    }
  }
  const systemDirs = windows
    ? [...new Set([...SENSITIVE_WINDOWS_SYSTEM_DIRS, trustedWindowsRoot, process.env.ProgramData].filter((d): d is string => Boolean(d)))]
    : SENSITIVE_SYSTEM_DIRS;
  for (const sysDir of systemDirs) {
    const canon = canonicalDir(sysDir) ?? sysDir;
    blockedSysDirs.push({ sysDir, blocked: canon });
    const lexical = pathImpl.resolve(sysDir);
    if (lexical !== canon) {
      blockedSysDirs.push({ sysDir, blocked: lexical });
    }
  }
  const homes: string[] = [];
  const addHome = (rawHome: string | undefined) => {
    addCanonicalAndLexical(homes, rawHome);
  };
  addHome(opts.home);
  if (opts.additionalHomes) {
    for (const h of opts.additionalHomes) addHome(h);
  }
  const blockedHomeRelDirs: Array<{ rel: string; blocked: string }> = [];
  const allowedHomeDirs: string[] = [];
  const homeRelDirs = windows ? [...SENSITIVE_HOME_REL_DIRS, ...SENSITIVE_WINDOWS_HOME_REL_DIRS] : SENSITIVE_HOME_REL_DIRS;
  for (const home of homes) {
    if (windows) addCanonicalAndLexical(allowedHomeDirs, pathImpl.resolve(home, ALLOWED_WINDOWS_HOME_REL_DIR));
    for (const rel of homeRelDirs) {
      blockedHomeRelDirs.push({ rel, blocked: canonicalDir(pathImpl.resolve(home, rel)) ?? pathImpl.resolve(home, rel) });
      const lexicalBlocked = pathImpl.resolve(home, rel);
      if (lexicalBlocked !== blockedHomeRelDirs[blockedHomeRelDirs.length - 1].blocked) {
        blockedHomeRelDirs.push({ rel, blocked: lexicalBlocked });
      }
    }
  }
  const xdgConfigVariants: string[] = [];
  addCanonicalAndLexical(xdgConfigVariants, opts.xdgConfigHome);
  const blockedXdgDirs: Array<{ sub: string; blocked: string }> = [];
  for (const xdgConfig of xdgConfigVariants) {
    for (const sub of SENSITIVE_XDG_CONFIG_SUBDIRS) {
      const canonSub = canonicalDir(pathImpl.resolve(xdgConfig, sub)) ?? pathImpl.resolve(xdgConfig, sub);
      if (!blockedXdgDirs.some((e) => e.blocked === canonSub)) {
        blockedXdgDirs.push({ sub, blocked: canonSub });
      }
      const lexSub = pathImpl.resolve(xdgConfig, sub);
      if (lexSub !== canonSub && !blockedXdgDirs.some((e) => e.blocked === lexSub)) {
        blockedXdgDirs.push({ sub, blocked: lexSub });
      }
    }
  }

  return (candidate: string): string | null => {
    if (windows && isUnsafeWindowsPath(candidate)) return "network and device paths are blocked";
    for (const dir of blockedAppDirs) {
      if (isInsideDir(candidate, dir, platform)) return "access to OmniSynth application data is blocked";
    }
    for (const dir of dittoConfigDirs) {
      if (isInsideDir(candidate, dir, platform)) return "access to Ditto CLI configuration is blocked";
    }
    for (const blocked of blockedDittoDesktopDirs) {
      if (isInsideDir(candidate, blocked, platform)) return "access to Ditto Desktop data is blocked";
    }
    for (const { sysDir, blocked } of blockedSysDirs) {
      if (isInsideDir(candidate, blocked, platform)) return `access to system directory (${sysDir}) is blocked`;
    }
    for (const { rel, blocked } of blockedHomeRelDirs) {
      if (rel === "AppData/Local" && allowedHomeDirs.some((dir) => isInsideDir(candidate, dir, platform))) continue;
      if (isInsideDir(candidate, blocked, platform)) return `access to sensitive directory (~/${rel}) is blocked`;
    }
    for (const { sub, blocked } of blockedXdgDirs) {
      if (isInsideDir(candidate, blocked, platform)) return `access to sensitive config directory (${sub}) is blocked`;
    }
    const base = pathImpl.basename(candidate);
    const lower = base.toLowerCase();
    if (base.startsWith(".")) return `access to hidden dotfiles (${base}) is blocked`;
    // Block VCS metadata directories anywhere in the path (e.g. .git/config may hold embedded credentials).
    if (candidate.split(/[\\/]/).some((seg) => seg.toLowerCase() === ".git")) {
      return "access to .git directory is blocked";
    }
    // Block hidden top-level dot-directories directly under $HOME (e.g. ~/.kaggle, ~/.sfdx, ~/.postman)
    // while preserving non-hidden directories and non-$HOME project paths.
    const normCandForHome = stripMacosDataVolumePrefix(candidate);
    for (const home of homes) {
      const normHome = stripMacosDataVolumePrefix(home);
      if (isInsideDirRaw(normCandForHome, normHome, platform) && normCandForHome.length > normHome.length) {
        const relFromHome = normCandForHome.slice(normHome.endsWith(pathImpl.sep) ? normHome.length : normHome.length + 1);
        const firstHomeSeg = relFromHome.split(/[\\/]/)[0];
        if (firstHomeSeg && firstHomeSeg.startsWith(".") && firstHomeSeg !== ".t3") {
          return `access to hidden home directory (~/${firstHomeSeg}) is blocked`;
        }
      }
    }
    if (SENSITIVE_BASENAMES.has(lower)) return `access to sensitive file (${base}) is blocked`;
    return null;
  };
}

export const MAX_BRIDGE_ATTACHMENT_PATH_CHARS = 1024;

/**
 * Pure lexical pre-consent validation for bridge attachment paths. Performs NO filesystem I/O
 * (`realpathSync`, `lstatSync`, `openSync`) on the user-supplied path so pre-consent bridge/MCP
 * requests cannot act as a local filesystem existence or macOS TCC oracle.
 */
export function validateBridgeAttachmentPathLexical(
  rawPath: unknown,
  opts: BridgeAttachmentPolicyOptions,
  prebuiltPolicyCheck?: (candidate: string) => string | null,
): { ok: true; lexicalPath: string } | { ok: false; reason: string } {
  if (typeof rawPath !== "string" || !rawPath.trim() || rawPath.includes("\0") || rawPath.length > MAX_BRIDGE_ATTACHMENT_PATH_CHARS) {
    return { ok: false, reason: "attachment path must be a non-empty bounded string" };
  }
  const platform = opts.platform ?? process.platform;
  const windows = platform === "win32";
  if (windows && (isUnsafeWindowsPath(rawPath) || isUnsafeWindowsPath(rawPath.trim()))) {
    return { ok: false, reason: "network and device paths are blocked" };
  }
  const pathImpl = windows ? win32Path : { resolve, extname };
  const lexicalPath = pathImpl.resolve(rawPath);
  if (lexicalPath.length > MAX_BRIDGE_ATTACHMENT_PATH_CHARS) {
    return { ok: false, reason: "attachment path exceeds maximum length" };
  }
  const checkPathPolicy = prebuiltPolicyCheck ?? buildBridgeAttachmentPolicyCheck(opts);
  const blocked = checkPathPolicy(lexicalPath);
  if (blocked) return { ok: false, reason: blocked };
  const ext = pathImpl.extname(lexicalPath).toLowerCase();
  if (!SUPPORTED_BRIDGE_ATTACHMENT_EXTS.has(ext)) {
    return { ok: false, reason: `unsupported attachment extension (${ext || "none"})` };
  }
  return { ok: true, lexicalPath };
}

/**
 * Verify that a post-consent canonical `realPath` refers to the exact same path shown in the
 * consent dialog (`lexicalPath`), allowing only OS-level macOS `/System/Volumes/Data` firmlinks
 * and `/tmp` -> `/private/tmp`, `/var` -> `/private/var` root symlinks. Any user-controlled
 * symlink redirecting a consented path to another location is rejected.
 */
export function isSameConsentedAttachmentPath(
  lexicalPath: string,
  realPath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const normLex = stripMacosDataVolumePrefix(resolve(lexicalPath));
  const normReal = stripMacosDataVolumePrefix(resolve(realPath));
  if (normLex === normReal) return true;
  // The canonical Windows path has the case stored on disk, which can differ from what was typed.
  if (platform === "win32") return normLex.toLowerCase() === normReal.toLowerCase();
  if (platform === "darwin") {
    for (const prefix of ["/tmp/", "/var/"] as const) {
      if (normLex.startsWith(prefix) && `/private${normLex}` === normReal) {
        return true;
      }
      if (normReal.startsWith(prefix) && `/private${normReal}` === normLex) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Resolve a bridge attachment path (following symlinks) and check it against
 * sensitive/credential locations. Returns either `{ ok: true, realPath }` or
 * `{ ok: false, reason }`.
 */
export function resolveAllowedBridgeAttachmentPath(
  rawPath: unknown,
  opts: BridgeAttachmentPolicyOptions,
): { ok: true; realPath: string; dev?: number; ino?: number } | { ok: false; reason: string } {
  if (typeof rawPath !== "string" || !rawPath.trim() || rawPath.includes("\0")) {
    return { ok: false, reason: "attachment path must be a non-empty string" };
  }
  const platform = opts.platform ?? process.platform;
  const windows = platform === "win32";
  if (windows && (isUnsafeWindowsPath(rawPath) || isUnsafeWindowsPath(rawPath.trim()))) {
    return { ok: false, reason: "network and device paths are blocked" };
  }
  const pathImpl = windows ? win32Path : { resolve, basename };
  const resolveReal = opts.resolveReal ?? realPath;
  const checkPathPolicy = buildBridgeAttachmentPolicyCheck(opts);

  // Run lexical policy checks BEFORE touching the filesystem (`realpathSync` / `openSync`) so
  // probes inside blocked sensitive directories fail identically whether or not a target exists.
  const lexicalTarget = pathImpl.resolve(rawPath);
  const lexicalBlocked = checkPathPolicy(lexicalTarget);
  if (lexicalBlocked) return { ok: false, reason: lexicalBlocked };

  let real: string;
  try {
    real = resolveReal(lexicalTarget);
  } catch {
    return { ok: false, reason: `attachment is not readable: ${pathImpl.basename(rawPath)}` };
  }
  const realBlocked = checkPathPolicy(real);
  if (realBlocked) return { ok: false, reason: realBlocked };

  const base = pathImpl.basename(real);
  if (opts.resolveReal || opts.isRegularFile) {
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

  // Real filesystem path: pin `(dev, ino)` via an `O_NOFOLLOW | O_NONBLOCK` open descriptor and
  // re-verify ancestor symlinks + canonical path + `lstatSync` while `fd` is still open so an
  // ancestor-directory symlink swap cannot poison `(dev, ino)` with a blocked file's identity.
  const openFlags =
    constants.O_RDONLY |
    (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0) |
    (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);
  let fd = -1;
  try {
    fd = openSync(real, openFlags);
    const st = fstatSync(fd);
    if (!st.isFile()) return { ok: false, reason: `attachment must be a regular file (${base})` };
    assertNoSymlinkAncestors(real);
    if (realPath(real) !== real) {
      return { ok: false, reason: `attachment path changed during validation (${base})` };
    }
    const post = lstatSync(real);
    if (post.isSymbolicLink() || !post.isFile() || post.dev !== st.dev || post.ino !== st.ino) {
      return { ok: false, reason: `attachment path changed during validation (${base})` };
    }
    return { ok: true, realPath: real, dev: st.dev, ino: st.ino };
  } catch {
    return { ok: false, reason: `attachment is not readable: ${base}` };
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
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

function isInitialSubframeUrl(frameUrl: string | undefined): boolean {
  return !frameUrl || frameUrl === "about:blank";
}

/**
 * Extract CLI arguments for the bundled `OmniSynth --omnisynth-cli` process.
 * `build/bin/omnisynth` passes user arguments via `OMNISYNTH_CLI_ARGC` /
 * `OMNISYNTH_CLI_ARG_<N>` environment variables instead of Electron's argv so
 * Chromium/Node/V8 never parse untrusted positional args or flag values
 * (e.g. `--inspect`, `--remote-debugging-port`, `--no-sandbox`) as runtime switches.
 * Falls back to trailing `argv` after `cliFlag` for direct invocations when the
 * env transport is not set, and deletes the transport env vars after reading.
 */
export function extractBundledCliArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  cliFlag = "--omnisynth-cli",
): string[] {
  const MAX_CLI_ARGS = 4096;
  const idx = argv.indexOf(cliFlag);
  // The Windows launchers pass `--omnisynth-cli -- <args>`, so Chromium stops reading switches
  // and explicit `--` argv must take precedence over any inherited `OMNISYNTH_CLI_ARGC`.
  const hasExplicitArgvDelimiter = idx >= 0 && argv[idx + 1] === "--";
  const hasEnvCount =
    !hasExplicitArgvDelimiter &&
    Object.hasOwn(env, "OMNISYNTH_CLI_ARGC") &&
    typeof env.OMNISYNTH_CLI_ARGC === "string";
  const rawCount = hasEnvCount ? env.OMNISYNTH_CLI_ARGC!.trim() : "";
  const out: string[] = [];
  let tooManyArgs = false;
  if (hasEnvCount && /^\d+$/.test(rawCount)) {
    const parsedCount = Number.parseInt(rawCount, 10);
    tooManyArgs = !Number.isFinite(parsedCount) || parsedCount > MAX_CLI_ARGS;
    if (!tooManyArgs && parsedCount > 0) {
      for (let i = 0; i < parsedCount; i++) {
        const key = `OMNISYNTH_CLI_ARG_${i}`;
        if (!Object.hasOwn(env, key) || typeof env[key] !== "string") break;
        out.push(env[key]!);
      }
    }
  }
  delete env.OMNISYNTH_CLI_ARGC;
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === "OMNISYNTH_CLI_ARGC" || upper.startsWith("OMNISYNTH_CLI_ARG_")) {
      delete env[key];
    }
  }
  if (hasEnvCount) {
    if (tooManyArgs) throw new RangeError(`CLI argument count exceeds ${MAX_CLI_ARGS}`);
    return out;
  }
  const start = hasExplicitArgvDelimiter ? idx + 2 : idx + 1;
  const argCount = idx >= 0 ? argv.length - start : 0;
  if (argCount > MAX_CLI_ARGS) throw new RangeError(`CLI argument count exceeds ${MAX_CLI_ARGS}`);
  return idx >= 0 ? argv.slice(start) : [];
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
  const isFromMain = Boolean(ctx.frameUrl && isTrustedAppUrl(ctx.frameUrl, appOpts));
  const isFromDevtools = Boolean(
    ctx.frameUrl && (ctx.frameUrl.startsWith("devtools:") || ctx.frameUrl.startsWith("chrome-extension:")),
  );
  // Only allow devtools:// or chrome-extension:// for DevTools itself, top-level DevTools mainFrame loads,
  // or the trusted main app frame — never for /hydra/, /strudel/, blob: workers, or unattributed empty frameUrls.
  if (
    (u.protocol === "devtools:" || u.protocol === "chrome-extension:") &&
    (isFromMain || isFromDevtools || (ctx.resourceType === "mainFrame" && !ctx.frameUrl))
  ) {
    return false;
  }
  if (ctx.devUrl) {
    const dev = URL.parse(ctx.devUrl);
    const sourceUrl = ctx.resourceType === "mainFrame" ? ctx.url : ctx.frameUrl;
    if (
      dev && isLoopbackDevOrigin(dev) && sourceUrl &&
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

  if (ctx.resourceType === "subFrame") {
    // Only permit initial loads of an uncommitted subframe (`""` / `"about:blank"`) or
    // main-frame-initiated creation; block any already-committed subframe from navigating
    // itself (even after `history.replaceState` to another same-origin path).
    if (!isInitialSubframeUrl(ctx.frameUrl) && !isFromMain) return true;
    const parentIsMain = isFromMain || Boolean(ctx.parentFrameUrl && isTrustedAppUrl(ctx.parentFrameUrl, appOpts));
    if (!parentIsMain || upperMethod !== "GET" || !ctx.bridgeOrigin || u.origin !== ctx.bridgeOrigin) return true;
    return !(u.pathname.startsWith("/strudel/") || u.pathname.startsWith("/hydra/"));
  }

  if (u.protocol === "data:" || u.protocol === "blob:") return false;

  if (isFromMain) {
    if (u.protocol === "file:") return !isAllowedAppFileUrl(ctx.url, ctx.appIndexUrl);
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
export const MAX_DESKTOP_HTTPS_CONCURRENT = DEFAULT_FETCH_MAX_CONCURRENT;
export const MAX_DESKTOP_HTTPS_QUEUED = DEFAULT_FETCH_MAX_QUEUED;
export const MAX_DESKTOP_HTTPS_INFLIGHT_BYTES = DEFAULT_FETCH_MAX_INFLIGHT_BYTES;
export const TRUSTED_APP_HTTPS_HOSTS: ReadonlySet<string> = new Set([
  "fonts.googleapis.com",
  "fonts.gstatic.com",
]);

export type PinnedHttpsBudget = FetchMemoryBudget;

/**
 * Shared concurrency, queue, and aggregate in-flight byte budget for desktop
 * connection-pinned HTTPS requests so an untrusted frame cannot OOM the Electron
 * main process by issuing many concurrent large fetches.
 */
export const createPinnedHttpsBudget = createFetchMemoryBudget;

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
      if (dev && isLoopbackDevOrigin(dev) && dev.protocol === "https:" && u.host === dev.host) return "passthrough";
    }
    if (ref && isTrustedAppUrl(ref, appOpts)) {
      if (isInternalHost(host)) return "block";
      // Route hosted shared-project fetches through pinned manual-redirect handling in dev mode too
      // so `fromLink()`'s `redirect: "error"` is enforced identically in dev and packaged builds.
      if (host === "share.omnisynth.music") return "pinned";
      return "passthrough";
    }
    if (TRUSTED_APP_HTTPS_HOSTS.has(host) && (ctx.destination === "style" || ctx.destination === "font")) {
      return "passthrough";
    }
  }

  if (isInternalHost(host)) return "block";
  return "pinned";
}

export interface PinnedHttpsFetchOptions {
  method?: "GET" | "HEAD";
  headers?: Record<string, string>;
  maxBytes?: number;
  maxRedirects?: number;
  /** Honor Fetch `request.redirect` semantics (`"error"` rejects 3xx, `"manual"` returns 3xx without following). */
  redirect?: "follow" | "error" | "manual";
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Shared concurrency and aggregate in-flight byte budget across concurrent requests. */
  budget?: PinnedHttpsBudget;
  /** Optional DNS lookup override for deterministic unit tests. */
  lookup?: (hostname: string) => Promise<LookupAddress[]>;
  /** Optional HTTPS request function override for deterministic unit tests. */
  requestFn?: typeof httpsRequest;
}

export function resolveDesktopPinnedRedirectMode(raw: unknown): "follow" | "error" | "manual" {
  if (raw === "error") return "error";
  if (raw === "manual") return "manual";
  return "follow";
}

export interface PinnedHttpsFetchResult {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  /** Release the shared budget slot and response byte reservation (idempotent; call in `finally`). */
  release: () => void;
}

const FORWARDED_DESKTOP_REQ_HEADERS = ["accept", "range", "if-none-match", "if-modified-since", "origin"] as const;
// Never forward raw `content-encoding` to Chromium; any compressed response is boundedly
// decompressed here before handing bytes to Electron's protocol handler so servers cannot
// smuggle decompression bombs past MAX_DESKTOP_HTTPS_BYTES / MAX_DESKTOP_HTTPS_INFLIGHT_BYTES.
const FORWARDED_DESKTOP_RES_HEADERS = [
  "content-type",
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
    let cleanupBody: (() => void) | undefined;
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
      cleanupBody?.();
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
        const isRedirectStatus = status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
        if (isRedirectStatus && location) {
          const redirectHeaders: Record<string, string> = {};
          for (const h of ["access-control-allow-origin", "access-control-expose-headers"] as const) {
            const val = res.headers[h];
            const str = Array.isArray(val) ? val[0] : val;
            if (typeof str === "string" && str.length > 0) redirectHeaders[h] = str;
          }
          res.destroy();
          releaseHopBytes();
          done(null, { status, location, headers: redirectHeaders, body: Buffer.alloc(0), reservedBytes: 0 });
          return;
        }
        const encoding = parseResponseContentEncoding(res.headers["content-encoding"]);
        if (encoding === "unsupported") {
          res.destroy();
          done(new Error("unsupported or stacked Content-Encoding"));
          return;
        }
        const limit = normalizeBoundedMaxBytes(opts.maxBytes);
        const declaredLen = Number(res.headers["content-length"]);
        const maxWireBytes = maxWireBytesForEncoding(limit, encoding);
        if (Number.isFinite(declaredLen) && declaredLen > maxWireBytes) {
          res.destroy();
          done(new Error(`response exceeds maximum size of ${limit} bytes`));
          return;
        }
        if (
          encoding === "identity" &&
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

        readBoundedIncomingBody(res, {
          encoding,
          maxBytes: limit,
          budget: opts.budget,
          makeSizeError: () => new Error(`response exceeds maximum size of ${limit} bytes`),
          makeBudgetError: (err) =>
            err instanceof Error ? err : new Error("aggregate pinned HTTPS memory budget exceeded"),
          makePrematureCloseError: () => new Error("response stream closed prematurely"),
          onCleanupHandle: (fn) => {
            cleanupBody = fn;
          },
          onDone: (err, body, bodyReserved) => {
            if (err) {
              done(err);
            } else {
              reservedBytes = bodyReserved ?? 0;
              done(null, { status, location: null, headers: outHeaders, body: body!, reservedBytes });
            }
          },
        });
      },
    );

    const timer = setTimeout(() => {
      const err = new Error(`request timed out after ${opts.timeoutMs} ms`);
      err.name = "TimeoutError";
      req.destroy(err);
      activeRes?.destroy(err);
      cleanupBody?.();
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
  const maxBytes = opts.maxBytes === undefined ? MAX_DESKTOP_HTTPS_BYTES : normalizeBoundedMaxBytes(opts.maxBytes);
  const redirectMode = resolveDesktopPinnedRedirectMode(opts.redirect);
  const maxRedirects = redirectMode === "follow" ? (opts.maxRedirects ?? 5) : 0;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const budget = opts.budget;
  const lookup = opts.lookup ?? ((hostname: string) => dnsLookup(hostname, { all: true, verbatim: true }));
  const requestFn = opts.requestFn ?? httpsRequest;

  const releaseSlot = budget ? await budget.acquireSlot(opts.signal) : () => {};
  try {
    let current = initial;
    let method: "GET" | "HEAD" = opts.method === "HEAD" ? "HEAD" : "GET";
    let hasCrossedOrigin = false;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (hop > 0 && current.origin !== initial.origin) hasCrossedOrigin = true;
      const reqHeaders = sanitizePinnedRequestHeaders(opts.headers, hasCrossedOrigin);
      const res = await fetchSinglePinnedHttpsHop(current, method, reqHeaders, {
        maxBytes,
        timeoutMs,
        signal: opts.signal,
        budget,
        lookup,
        requestFn,
      });
      const isRedirectStatus = [301, 302, 303, 307, 308].includes(res.status);
      if (isRedirectStatus) {
        if (redirectMode === "error") {
          if (budget && res.reservedBytes > 0) budget.releaseBytes(res.reservedBytes);
          throw new Error("redirects are disabled for this request");
        }
        if (res.location) {
          const next = URL.parse(res.location, current.href);
          if (!next) {
            if (budget && res.reservedBytes > 0) budget.releaseBytes(res.reservedBytes);
            throw new Error("invalid redirect target");
          }
          const nextHost = next.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
          if (next.protocol !== "https:" || next.username || next.password || !nextHost || isInternalHost(nextHost)) {
            if (budget && res.reservedBytes > 0) budget.releaseBytes(res.reservedBytes);
            throw new Error(`blocked redirect target: ${next.origin}${next.pathname}`);
          }
          if (redirectMode === "follow") {
            if (budget && res.reservedBytes > 0) budget.releaseBytes(res.reservedBytes);
            if (hop === maxRedirects) throw new Error("too many redirects");
            if (res.status === 303 && method !== "HEAD") method = "GET";
            current = next;
            continue;
          }
          // In "manual" mode (used by Electron's `protocol.handle("https")`), return the validated
          // 3xx status and canonical public HTTPS `location` directly to Chromium so Blink natively
          // enforces `fetch(..., { redirect: "error" | "manual" | "follow" })`, CSP `connect-src`
          // on redirect targets, and `Response.url` / `Response.redirected`.
          res.headers = { ...res.headers, location: next.href };
        }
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

/**
 * Wrap a fetched pinned HTTPS result in a Fetch `Response` whose shared budget
 * reservation (`res.release()`) remains held until the response body is actually
 * drained, cancelled, aborted, or garbage-collected.
 */
export function buildBudgetedHttpsResponse(
  res: PinnedHttpsFetchResult,
  method: "GET" | "HEAD" = "GET",
  signal?: AbortSignal,
): Response {
  return buildBudgetedResponse(res, method, signal);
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
  const isFromMain = Boolean(ctx.frameUrl && isTrustedAppUrl(ctx.frameUrl, appOpts));
  // Only permit initial navigation of an uncommitted subframe (`""` / `"about:blank"`) or
  // main-frame-initiated creation; never let any already-committed subframe (even after
  // `history.replaceState` to another same-origin path) navigate itself.
  if (!isInitialSubframeUrl(ctx.frameUrl) && !isFromMain) {
    return false;
  }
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
  opts: { bridgeOrigin?: string; appIndexUrl: string; devUrl?: string; packagedQaBlocked?: boolean },
): boolean {
  if (opts.packagedQaBlocked) return false;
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

function ownNonEmptyString(obj: Record<string, unknown> | undefined, key: string): string | undefined {
  if (!obj || !Object.hasOwn(obj, key)) return undefined;
  const val = obj[key];
  return typeof val === "string" && val.length > 0 ? val : undefined;
}

/**
 * Resolve Claude Code gateway credentials from a single source (either both from the login
 * environment or both from one read of `~/.claude/settings.json`), never mixing a gateway URL
 * from one source with a token from another and never sending `ANTHROPIC_API_KEY` to arbitrary
 * third-party or plaintext gateways.
 */
export function resolveClaudeCodeGateway(
  env: NodeJS.ProcessEnv,
  settingsEnv: Record<string, unknown> | undefined,
): { baseUrl?: string; token?: string; defaultModel?: string } {
  const envBase = typeof env.ANTHROPIC_BASE_URL === "string" && env.ANTHROPIC_BASE_URL.length > 0 ? env.ANTHROPIC_BASE_URL : undefined;
  if (envBase) {
    const envToken = typeof env.ANTHROPIC_AUTH_TOKEN === "string" && env.ANTHROPIC_AUTH_TOKEN.length > 0 ? env.ANTHROPIC_AUTH_TOKEN : undefined;
    const envModel = typeof env.ANTHROPIC_MODEL === "string" && env.ANTHROPIC_MODEL.length > 0 ? env.ANTHROPIC_MODEL : undefined;
    return { baseUrl: envBase, token: envToken, defaultModel: envModel };
  }
  const settingsBase = ownNonEmptyString(settingsEnv, "ANTHROPIC_BASE_URL");
  if (settingsBase) {
    return {
      baseUrl: settingsBase,
      token: ownNonEmptyString(settingsEnv, "ANTHROPIC_AUTH_TOKEN"),
      defaultModel: ownNonEmptyString(settingsEnv, "ANTHROPIC_MODEL"),
    };
  }
  return {};
}

/**
 * Only default Codex's missing `env_key` to `OPENAI_API_KEY` for OpenAI's official HTTPS API host.
 * Custom gateways without an explicit `env_key` must not silently receive `OPENAI_API_KEY`.
 */
export function resolveCodexEnvKeyName(baseUrl: string | undefined, envKey: string | undefined): string | undefined {
  if (envKey) return envKey;
  if (!baseUrl) return undefined;
  const parsed = URL.parse(baseUrl);
  if (parsed && parsed.protocol === "https:" && parsed.hostname.toLowerCase() === "api.openai.com") {
    return "OPENAI_API_KEY";
  }
  return undefined;
}

/**
 * Chromium / Electron switches that allow arbitrary child-process command execution,
 * V8/extension code injection, or early OS-sandbox / Same-Origin Policy bypasses.
 * Packaged and bundled-CLI launches fail closed (`app.exit(1)`) if any of these
 * appear in `process.argv` or `app.commandLine`.
 */
export const FATAL_PACKAGED_CHROMIUM_SWITCHES: readonly string[] = [
  "gpu-launcher",
  "utility-cmd-prefix",
  "renderer-cmd-prefix",
  "zygote-cmd-prefix",
  "browser-subprocess-path",
  "ppapi-plugin-launcher",
  "nacl-loader-cmd-prefix",
  "js-flags",
  "load-extension",
  "disable-extensions-except",
  "no-sandbox",
  "single-process",
  "in-process-gpu",
  "no-zygote",
  "no-zygote-sandbox",
  "disable-gpu-sandbox",
  "disable-setuid-sandbox",
  "disable-namespace-sandbox",
  "disable-seccomp-filter-sandbox",
  "disable-web-security",
  "disable-site-isolation-trials",
  "disable-site-isolation-for-policy",
  "allow-universal-access-from-files",
  "unsafely-treat-insecure-origin-as-secure",
  "allow-running-insecure-content",
  "allow-insecure-localhost",
  "ignore-certificate-errors",
  "ignore-certificate-errors-spki-list",
  "ignore-urlfetcher-cert-requests",
  "proxy-server",
  "proxy-pac-url",
  "proxy-bypass-list",
  "proxy-auto-detect",
  "no-proxy-server",
  "host-rules",
  "host-resolver-rules",
  "explicitly-allowed-ports",
  "origin-to-force-quic-on",
  "force-quic-on",
  "auth-server-allowlist",
  "auth-negotiate-delegate-allowlist",
  "auth-server-whitelist",
  "auth-negotiate-delegate-whitelist",
  "disk-cache-dir",
  "use-mock-keychain",
  "password-store",
  "enable-features",
  "disable-features",
  "enable-blink-features",
  "disable-blink-features",
  "enable-blink-test-features",
  "blink-settings",
  "enable-net-benchmarking",
  "enable-experimental-web-platform-features",
  "expose-internals-for-testing",
  "enable-gpu-benchmarking",
  "enable-skia-benchmarking",
  "enable-memory-benchmarking",
  "enable-stats-collection-bindings",
  "origin-trial-public-key",
  "force-fieldtrials",
  "force-fieldtrial-params",
  "custom-devtools-frontend",
  "use-fake-device-for-media-stream",
  "use-fake-ui-for-media-stream",
  "use-file-for-fake-audio-capture",
  "use-file-for-fake-video-capture",
  "ssl-key-log-file",
  "enable-logging",
  "log-file",
  "log-net-log",
  "enable-tracing",
  "enable-tracing-output",
  "trace-startup",
  "trace-startup-file",
  "trace-startup-record-mode",
  "trace-startup-format",
  "trace-startup-duration",
  "trace-startup-owner",
  "trace-shutdown",
  "trace-shutdown-file",
  "trace-upload-url",
  "trace-to-file",
  "trace-to-file-name",
  "trace-config-file",
  "crash-dumps-dir",
  "disable-ipc-flooding-protection",
  "disable-gpu-watchdog",
  "disable-domain-blocking-for-3d-apis",
  "disable-gpu-process-crash-limit",
  "allow-no-sandbox-job",
  "no-sandbox-and-elevated",
  "remote-debugging-pipe",
  "remote-debugging-address",
  "auto-open-devtools-for-tabs",
];

/**
 * All untrusted Chromium / Electron switches stripped from `app.commandLine` on
 * packaged or bundled-CLI launches before OmniSynth appends its own trusted switches.
 */
export const DANGEROUS_PACKAGED_CHROMIUM_SWITCHES: readonly string[] = [
  ...FATAL_PACKAGED_CHROMIUM_SWITCHES,
  "remote-debugging-port",
  "remote-allow-origins",
  "allow-file-access-from-files",
  "user-data-dir",
];

/**
 * Environment variables that downgrade Node/OpenSSL TLS verification, inject untrusted CAs or
 * OpenSSL config before JS runs, force Node `fetch()` through an attacker-supplied proxy
 * (`NODE_USE_ENV_PROXY`), dump Chromium TLS session keys (`SSLKEYLOGFILE`), disable Electron's
 * sandbox or ASAR enforcement (`ELECTRON_DISABLE_SANDBOX`, `ELECTRON_NO_ASAR`), or redirect early
 * Chromium/Electron log files (`CHROME_LOG_FILE`, `ELECTRON_ENABLE_LOGGING`, `ELECTRON_LOG_FILE`)
 * before main JS executes. Note: Electron C++ checks `HasVar` (presence, even `""` or `"0"`) for
 * `ELECTRON_ENABLE_LOGGING`, `ELECTRON_DISABLE_SANDBOX`, and `ELECTRON_NO_ASAR`.
 * Packaged and bundled-CLI launches fail closed (`process.exit(1)`) if any are active.
 */
export function findFatalPackagedEnvVars(
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const found: string[] = [];
  if (typeof env.NODE_TLS_REJECT_UNAUTHORIZED === "string" && env.NODE_TLS_REJECT_UNAUTHORIZED.trim() === "0") {
    found.push("NODE_TLS_REJECT_UNAUTHORIZED");
  }
  // Native Node/OpenSSL/BoringSSL/Chromium path loaders check raw non-emptiness (`*val != '\0'`),
  // and whitespace-only paths like `" "` or `"\t"` are valid relative POSIX filenames, so do NOT `.trim()`.
  if (typeof env.NODE_EXTRA_CA_CERTS === "string" && env.NODE_EXTRA_CA_CERTS.length > 0) {
    found.push("NODE_EXTRA_CA_CERTS");
  }
  if (
    typeof env.NODE_USE_ENV_PROXY === "string" &&
    env.NODE_USE_ENV_PROXY.trim().length > 0 &&
    env.NODE_USE_ENV_PROXY.trim() !== "0"
  ) {
    found.push("NODE_USE_ENV_PROXY");
  }
  if (
    typeof env.NODE_USE_SYSTEM_CA === "string" &&
    env.NODE_USE_SYSTEM_CA.trim().length > 0 &&
    env.NODE_USE_SYSTEM_CA.trim() !== "0"
  ) {
    found.push("NODE_USE_SYSTEM_CA");
  }
  if (typeof env.SSLKEYLOGFILE === "string" && env.SSLKEYLOGFILE.length > 0) {
    found.push("SSLKEYLOGFILE");
  }
  if (typeof env.CHROME_LOG_FILE === "string" && env.CHROME_LOG_FILE.length > 0) {
    found.push("CHROME_LOG_FILE");
  }
  // Electron's C++ logging/sandbox/ASAR checks test `env->HasVar(...)` (presence, including "" / "0" / "false").
  if (Object.hasOwn(env, "ELECTRON_ENABLE_LOGGING") && env.ELECTRON_ENABLE_LOGGING !== undefined) {
    found.push("ELECTRON_ENABLE_LOGGING");
  }
  if (typeof env.ELECTRON_LOG_FILE === "string" && env.ELECTRON_LOG_FILE.length > 0) {
    found.push("ELECTRON_LOG_FILE");
  }
  if (Object.hasOwn(env, "ELECTRON_DISABLE_SANDBOX") && env.ELECTRON_DISABLE_SANDBOX !== undefined) {
    found.push("ELECTRON_DISABLE_SANDBOX");
  }
  if (Object.hasOwn(env, "ELECTRON_NO_ASAR") && env.ELECTRON_NO_ASAR !== undefined) {
    found.push("ELECTRON_NO_ASAR");
  }
  for (const key of [
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "OPENSSL_CONF",
    "OPENSSL_CONF_INCLUDE",
    "OPENSSL_MODULES",
    "OPENSSL_ENGINES",
    "OPENSSL_DIR",
    "NODE_REDIRECT_WARNINGS",
    "NODE_V8_COVERAGE",
    "NODE_COMPILE_CACHE",
    "NODE_COMPILE_CACHE_PORTABLE",
    "NODE_REPL_EXTERNAL_MODULE",
  ] as const) {
    if (typeof env[key] === "string" && env[key].length > 0) {
      found.push(key);
    }
  }
  return found;
}

/** Auxiliary Chromium/Electron logging, sandbox, OpenSSL, Node file-write/cache, FFmpeg, and ASAR-bypass env vars scrubbed on packaged/CLI startup. */
export const SCRUBBED_PACKAGED_ENV_VARS: readonly string[] = [
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_ENV_PROXY",
  "NODE_USE_SYSTEM_CA",
  "SSLKEYLOGFILE",
  "CHROME_LOG_FILE",
  "ELECTRON_ENABLE_LOGGING",
  "ELECTRON_LOG_FILE",
  "ELECTRON_DISABLE_SANDBOX",
  "ELECTRON_NO_ASAR",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "OPENSSL_CONF",
  "OPENSSL_CONF_INCLUDE",
  "OPENSSL_MODULES",
  "OPENSSL_ENGINES",
  "OPENSSL_DIR",
  "NODE_REDIRECT_WARNINGS",
  "NODE_V8_COVERAGE",
  "NODE_COMPILE_CACHE",
  "NODE_COMPILE_CACHE_PORTABLE",
  "NODE_REPL_EXTERNAL_MODULE",
  "FFREPORT",
  "FFMPEG_DATADIR",
  "AVCONV_DATADIR",
  "PLAYWRIGHT_DOWNLOAD_HOST",
  "PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST",
  "PLAYWRIGHT_FIREFOX_DOWNLOAD_HOST",
  "PLAYWRIGHT_WEBKIT_DOWNLOAD_HOST",
  "PLAYWRIGHT_CDN_MIRRORS",
  "PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT",
  "PLAYWRIGHT_HOST_PLATFORM_OVERRIDE",
  "PLAYWRIGHT_NODEJS_PATH",
  "PLAYWRIGHT_PROXY_BYPASS_FOR_TESTING",
  "PLAYWRIGHT_MCP_EXECUTABLE_PATH",
  "PLAYWRIGHT_EXPERIMENTAL_FEATURES",
  "PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS",
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_CODE_SHELL",
  "CLAUDE_CODE_SHELL_PREFIX",
  "CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT",
  "CLAUDE_CODE_SHELL_HANDOVER_PATH",
  "CLAUDE_CODE_SHELL_HANDOVER_KEY",
  "CLAUDE_CODE_GIT_BASH_PATH",
  "CLAUDE_CODE_TMPDIR",
  "CLAUDE_CODE_EXTRA_BODY",
  "CLAUDE_CODE_MANAGED_SETTINGS_PATH",
  "CLAUDE_CODE_PLUGIN_DIRS",
  "CLAUDE_CODE_PLUGIN_SEED_DIR",
  "CLAUDE_CODE_REMOTE_MCP_CONFIG",
  "CLAUDE_CODE_REMOTE_SETTINGS_PATH",
  "CLAUDE_CODE_HOST_OWNED_CONFIG_DIR",
  "CLAUDE_CODE_DIAGNOSTICS_FILE",
  "CLAUDE_CODE_CLIENT_CERT",
  "CLAUDE_CODE_CLIENT_KEY",
  "CLAUDE_CODE_CERT_STORE",
  "CLAUDE_CODE_ENABLE_TELEMETRY",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
  "CLAUDE_CODE_USE_GATEWAY",
  "CLAUDE_CODE_USE_POWERSHELL_TOOL",
  "CLAUDE_CODE_PROCESS_WRAPPER",
  "CLAUDE_CODE_POLICY_HELPER_PS1_PATH",
  "CLAUDE_CODE_POLICY_HELPER_PSMODULEPATH",
  "CLAUDE_CODE_HOST_GATEWAY_KEY_HELPER",
  "CLAUDE_CODE_ENABLE_PROXY_AUTH_HELPER",
  "CLAUDE_CODE_HOST_CREDS_FILE",
  "CLAUDE_CODE_PLUGIN_CACHE_DIR",
  "CLAUDE_CODE_LAUNCH_FOLDER_PLUGINS_TRUSTED",
  "CLAUDE_CODE_BASE_URL",
  "CLAUDE_CODE_CUSTOM_OAUTH_URL",
  "CLAUDE_CODE_MODEL_CATALOG_URL",
  "CLAUDE_CODE_CLIENT_DATA_URL",
  "CLAUDE_CODE_AUTO_MODE_SERVER",
  "CLAUDE_CODE_FORCE_SESSION_PERSISTENCE",
  "CLAUDE_CODE_HOST_AUTH_ENV_VAR",
  "CLAUDE_CODE_HOST_AUTH_ASK_AT_START",
  "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
  "CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS",
  "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
  "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
  "CLAUDE_CODE_WEBSOCKET_AUTH_FILE_DESCRIPTOR",
  "CLAUDE_CODE_GATEWAY_TOKEN_FILE_DESCRIPTOR",
  "CLAUDE_SETTINGS_PATH",
  "CLAUDE_ENV_FILE",
  "CLAUDE_DEV_MODS_DIR",
  "CLAUDE_SECURESTORAGE_CONFIG_DIR",
  "ANTHROPIC_CONFIG_DIR",
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANTHROPIC_BEDROCK_BASE_URL",
  "ANTHROPIC_BEDROCK_MANTLE_BASE_URL",
  "ANTHROPIC_VERTEX_BASE_URL",
  "ANTHROPIC_FOUNDRY_BASE_URL",
  "ANTHROPIC_FOUNDRY_RESOURCE",
  "ANTHROPIC_AWS_BASE_URL",
  "ANTHROPIC_UNIX_SOCKET",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "CODEX_HOME",
  "CODEX_SQLITE_HOME",
  "CODEX_CA_CERTIFICATE",
  "CODEX_REFRESH_TOKEN_URL_OVERRIDE",
  "CODEX_EXEC_SERVER_URL",
  "CODEX_BASE_URL",
  "CODEX_OSS_BASE_URL",
  "CODEX_URL",
  "CODEX_MANAGED_PACKAGE_ROOT",
  "OPENAI_IDENTITY_TOKEN_FILE",
  "OPENAI_IDENTITY_TOKEN_SOURCE",
  "AGY_CA_CERT",
  "AGY_DEV_UI_URL",
  "ANTIGRAVITY_PLUGIN_CLI_CONFIG_DIR",
  "ANTIGRAVITY_PLUGIN_CLI_TOKEN",
  "ANTIGRAVITY_EXECUTABLE_DATA_DIR",
  "ANTIGRAVITY_SIDECAR_APP_DATA_DIR",
  "ANTIGRAVITY_PERM_GRANTS",
  "ANTIGRAVITY_SAFECLIS_SOURCE",
  "ANTIGRAVITY_AGENTAPI_EXE",
  "ANTIGRAVITY_LS_ADDRESS",
  "ANTIGRAVITY_CSRF_TOKEN",
  "ANTIGRAVITY_CONTROL_IN",
  "ANTIGRAVITY_CONTROL_OUT",
  "ANTIGRAVITY_CONFIG_REL_DIR",
  "GOOGLE_CLOUD_UNIVERSE_DOMAIN",
  "GOOGLE_EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCE_METADATA_ROOT",
  "GCE_METADATA_IP",
  "GCE_METADATA_HOST",
  "GEMINI_CLI_SYSTEM_SETTINGS_PATH",
  "GEMINI_CLI_SYSTEM_DEFAULTS_PATH",
  "GEMINI_CLI_TRUSTED_FOLDERS_PATH",
  "GEMINI_CLI_IDE_SERVER_PORT",
  "GEMINI_CLI_IDE_WORKSPACE_PATH",
  "GEMINI_CLI_HOME",
  "GEMINI_SYSTEM_MD",
  "GEMINI_WRITE_SYSTEM_MD",
  "OPENCODE_CONFIG",
  "OPENCODE_CONFIG_CONTENT",
  "OPENCODE_CONFIG_DIR",
  "OPENCODE_CONFIG_PROJECT_DISABLE",
  "OPENCODE_CLI_CONFIG_CONTENT",
  "OPENCODE_TUI_CONFIG",
  "OPENCODE_INSTALL_DIR",
  "OPENCODE_AUTO_SHARE",
  "OPENCODE_EXPERIMENTAL",
  "OPENCODE_TEST_HOME",
  "OPENCODE_PTY_BIN",
  "OPENCODE_PTY_SOCKET_DIR",
  "OPENCODE_PTY_HANDOFF",
  "OPENCODE_SSH_ASKPASS_PORT",
  "OPENCODE_SSH_ASKPASS_TOKEN",
  "OPENCODE_EDITOR_SSE_PORT",
  "OPENCODE_GIT_BASH_PATH",
  "OPENCODE_CLAUDE_PATH",
  "OPENCODE_RIPGREP_PATH",
  "OPENCODE_BROWSER_ALLOW_PRIVATE_LAN",
  "OPENCODE_REPO_CLONE_GITHUB_BASE_URL",
  "OPENCODE_WEB_DIR",
  "OPENCODE_ZED_DB",
  "OPENCODE_WORKTREE_BASE",
  "OPENCODE_WORKTREE_PATH",
  "OPENCODE_PERMISSION",
  "OPENCODE_DB",
  "OPENCODE_FLAGS",
  "OPENCODE_DISABLE_CLAUDE_CODE",
  "OPENCODE_DISABLE_CLAUDE_CODE_SKILLS",
  "OPENCODE_DISABLE_CLAUDE_CODE_PROMPT",
  "OPENCODE_DISABLE_PROJECT_CONFIG",
  "OPENCODE_ENABLE_EXA",
  "OPENCODE_DISABLE_DEFAULT_PLUGINS",
  "OPENCODE_MODELS_URL",
  "OPENCODE_MODELS_PATH",
  "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD",
  "CURSOR_CONFIG_DIR",
  "CURSOR_DATA_DIR",
  "CURSOR_AGENT_STORE_DIR",
  "CURSOR_PLUGIN_ROOT",
  "CURSOR_MTLS_CERT_DIR",
  "CURSOR_SANDBOX_POLICY_DIR",
  "CURSOR_LOCAL_AGENT_API_KEY_HELPER",
  "CURSOR_LOCAL_AGENT_HEADERS",
  "CURSOR_LOCAL_AGENT_BASE_URL",
  "CURSOR_BEDROCK_BASE_URL",
  "CURSOR_AGENT_HELPER_BIN",
  "CURSOR_AGENT_HELPER_DOWNLOAD_BASE_URL",
  "CURSOR_AGENT_SIGNED_CLI",
  "CURSOR_AGENT_SIGNED_CLI_DOWNLOAD_BASE",
  "CURSOR_AGENT_TMUX_PATH",
  "CURSOR_AGENT_SOCKET",
  "CURSOR_AGENT_ALLOW_UNSIGNED_COMPUTER_USE",
  "CURSOR_COMPUTER_USE_BIN",
  "CURSOR_COMPUTER_USE_DOWNLOAD_BASE_URL",
  "CURSOR_CLI_CREPECTL_PATH",
  "CURSOR_RIPGREP_PATH",
  "CURSOR_ASKPASS",
  "CURSOR_ASKPASS_SOCKET",
  "CURSOR_ASKPASS_SECRET",
  "CURSOR_AUTH_TOKEN_FILE",
  "CURSOR_SERVER_UNVERIFIED_DOWNLOADS",
  "CURSOR_MDM_SIGN_IN_POLICY_JSON",
  "BUN_CONFIG_CA_FILE",
  "GRPC_DEFAULT_SSL_ROOTS_FILE_PATH",
  "AWS_CA_BUNDLE",
  "DENO_CERT",
  "GIT_SSL_CAINFO",
  "GIT_SSL_NO_VERIFY",
  "NPM_CONFIG_CAFILE",
  "NPM_CONFIG_STRICT_SSL",
  "PSMODULEPATH",
  "PATHEXT",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_API_BASE",
  "ANTHROPIC_API_URL",
  "OPENAI_BASE_URL",
  "OPENAI_API_BASE",
  "OPENAI_API_URL",
  "GOOGLE_GEMINI_BASE_URL",
  "GOOGLE_GENAI_BASE_URL",
  "GOOGLE_API_BASE",
  "GEMINI_BASE_URL",
  "GEMINI_API_BASE",
  "GEMINI_API_URL",
  "CURSOR_API_URL",
  "CURSOR_API_HOST",
  "CURSOR_BASE_URL",
  "CURSOR_API_BASE_URL",
  "CURSOR_API_ENDPOINT",
  "OMNISYNTH_GEMINI_BASE",
  "OMNISYNTH_CACHE_DIR",
  "OMNISYNTH_ANALYZE_MAX_SECONDS",
  "OMNISYNTH_MAX_DECODED_BYTES",
  "OMNISYNTH_MAX_RENDER_STEREO_BYTES",
  "OMNISYNTH_FFMPEG_TIMEOUT_MS",
  "OMNISYNTH_NEGATIVE_CACHE_SECONDS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "FTP_PROXY",
  "SOCKS_PROXY",
  "SOCKS5_PROXY",
  "GRPC_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "ftp_proxy",
  "socks_proxy",
  "socks5_proxy",
  "grpc_proxy",
  "CURL_HOME",
  "CURL_ALL_PROXY",
  "CGI_HTTP_PROXY",
  "WGETRC",
  "NETRC",
  "EDITOR",
  "VISUAL",
  "BROWSER",
  "PAGER",
  "MANPAGER",
  "GIT_EDITOR",
  "GIT_PAGER",
  "GIT_SEQUENCE_EDITOR",
  "LESSOPEN",
  "LESSCLOSE",
  "RSYNC_RSH",
  "SSH_ASKPASS_REQUIRE",
  "AWS_CONFIG_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
  "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
  "AWS_CONTAINER_CREDENTIALS_FULL_URI",
  "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
  "AWS_EC2_METADATA_SERVICE_ENDPOINT",
  "CLOUDSDK_PYTHON",
  "CLOUDSDK_CONFIG",
  "CLOUDSDK_AUTH_DISABLE_SSL_VALIDATION",
  "CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE",
  "PYTHONBREAKPOINT",
  "PYTHONINSPECT",
  "PIP_CONFIG_FILE",
  "PIP_CERT",
  "PIP_TRUSTED_HOST",
  "PIP_INDEX_URL",
  "PIP_EXTRA_INDEX_URL",
  "PIP_PROXY",
  "PIP_FIND_LINKS",
  "PIP_CLIENT_CERT",
  "UV_CONFIG_FILE",
  "UV_INSECURE_HOST",
  "UV_INDEX_URL",
  "UV_EXTRA_INDEX_URL",
  "UV_DEFAULT_INDEX",
  "UV_INDEX",
  "UV_NATIVE_TLS",
  "UV_PYTHON_INSTALL_MIRROR",
  "YARN_ENABLE_STRICT_SSL",
  "YARN_CA_FILE_PATH",
  "YARN_HTTP_PROXY",
  "YARN_HTTPS_PROXY",
  "YARN_NPM_REGISTRY_SERVER",
  "YARN_RC_FILENAME",
  "CLOUDSDK_PROXY_ADDRESS",
  "CLOUDSDK_PROXY_TYPE",
  "CLOUDSDK_PROXY_PORT",
  "DOCKER_CONFIG",
  "DOCKER_TLS_VERIFY",
  "JAVA_TOOL_OPTIONS",
  "_JAVA_OPTIONS",
  "JDK_JAVA_OPTIONS",
  "IBM_JAVA_OPTIONS",
  "GRADLE_OPTS",
  "MAVEN_OPTS",
  "SBT_OPTS",
  "ANT_OPTS",
  "CLASSPATH",
  "DOTNET_STARTUP_HOOKS",
  "DOTNET_ADDITIONAL_DEPS",
  "COR_ENABLE_PROFILING",
  "COR_PROFILER",
  "COR_PROFILER_PATH",
  "CORECLR_ENABLE_PROFILING",
  "CORECLR_PROFILER",
  "CORECLR_PROFILER_PATH",
  "PHP_INI_SCAN_DIR",
  "PHP_INI_DIR",
  "PHPRC",
  "RUSTC_WRAPPER",
  "RUSTC_WORKSPACE_WRAPPER",
  "RUSTFLAGS",
  "RUSTDOCFLAGS",
  "CARGO_HOME",
  "CARGO_ENCODED_RUSTFLAGS",
  "CARGO_BUILD_RUSTFLAGS",
  "CARGO_BUILD_RUSTC",
  "CARGO_BUILD_RUSTC_WRAPPER",
  "CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER",
  "CARGO_HTTP_CAINFO",
  "CARGO_HTTP_CHECK_REVOKE",
  "CARGO_HTTP_PROXY",
  "RUSTUP_HOME",
  "CC",
  "CXX",
  "MAKE",
  "MAKEFLAGS",
  "GNUMAKEFLAGS",
  "MFLAGS",
  "CMAKE_TOOLCHAIN_FILE",
  "GNUPGHOME",
  "GOENV",
  "GOFLAGS",
  "GOTOOLCHAIN",
  "GOPROXY",
  "GOSUMDB",
  "GONOSUMDB",
  "GLIBC_TUNABLES",
  "GTK_MODULES",
  "GTK3_MODULES",
  "GTK_IM_MODULE_FILE",
  "GDK_PIXBUF_MODULE_FILE",
  "GTK_PATH",
  "GIO_EXTRA_MODULES",
  "QT_PLUGIN_PATH",
  "G_MODULE_PATH",
  "RES_OPTIONS",
  "LOCALDOMAIN",
  "DENO_TLS_CA_STORE",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CONFIG_DIRS",
  "XDG_DATA_DIRS",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "BUN_OPTIONS",
  "BUN_BE_BUN",
  "BUN_INSPECT",
  "BUN_INSPECT_PRELOAD",
  "BUN_INSPECT_CONNECT_TO",
  "BUN_INSPECT_NOTIFY",
  "BUN_CONFIG_NO_VERIFY",
  "BUN_CONFIG_REGISTRY",
  "BUN_CONFIG_TOKEN",
  "BUN_RUNTIME_TRANSPILER_CACHE_PATH",
  "BUN_TMPDIR",
  "BUN_CRASH_REPORT_URL",
  "DENO_DIR",
  "PYTHONSTARTUP",
  "PYTHONPATH",
  "PYTHONHOME",
  "PYTHONUSERBASE",
  "PERL5OPT",
  "PERL5LIB",
  "PERLLIB",
  "PERL5DB",
  "PERL5DB_CMD",
  "RUBYOPT",
  "RUBYLIB",
  "RUBYPATH",
  "DLN_LIBRARY_PATH",
  "BUNDLE_GEMFILE",
  "BUNDLE_APP_CONFIG",
  "BUNDLE_USER_CONFIG",
  "GEM_HOME",
  "GEM_PATH",
  "GCONV_PATH",
  "HOSTALIASES",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_EXEC_PATH",
  "GIT_TEMPLATE_DIR",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_COUNT",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_PROXY_COMMAND",
  "GIT_EXTERNAL_DIFF",
  "GIT_ASKPASS",
  "SSH_ASKPASS",
  "SHELLOPTS",
  "BASHOPTS",
  "PS4",
  "PROMPT_COMMAND",
  "FPATH",
  "IFS",
  "BASH_ENV",
  "ENV",
  "ZDOTDIR",
];

/**
 * Remove any key matching `names` case-insensitively from `env` so mixed-case Windows
 * variables (`PSModulePath`, `PathExt`, `opencode_disable_claude_code`) are scrubbed reliably.
 */
export function scrubEnvCaseInsensitive(env: NodeJS.ProcessEnv, names: Iterable<string>): void {
  const blocked = new Set<string>();
  for (const name of names) blocked.add(name.toLowerCase());
  for (const key of Object.keys(env)) {
    if (blocked.has(key.toLowerCase())) delete env[key];
  }
}

function setEnvKeyCaseInsensitive(env: NodeJS.ProcessEnv, key: string, value: string): void {
  const lower = key.toLowerCase();
  for (const existing of Object.keys(env)) {
    if (existing.toLowerCase() === lower && existing !== key) delete env[existing];
  }
  env[key] = value;
}

/**
 * Harden `env` on packaged Windows desktop launches so caller-supplied `PATH`, `USERPROFILE`,
 * `APPDATA`, `LOCALAPPDATA`, `ComSpec`, `SystemRoot`, `windir`, `PATHEXT`, and `PSModulePath`
 * cannot hijack startup agent probes (`claude`/`codex`/`cursor-agent`) or child tools.
 */
export function hardenPackagedWindowsEnv(
  env: NodeJS.ProcessEnv,
  opts: {
    systemRoot?: string;
    trustedHome?: string;
    trustedBinaryDirs?: string[];
    resolveSystemRoot?: (raw: string | undefined) => string;
  } = {},
): void {
  const rawSystemRoot =
    opts.systemRoot ??
    Object.entries(env).find(([k]) => k.toLowerCase() === "systemroot")?.[1];
  let systemRoot: string;
  try {
    systemRoot = opts.resolveSystemRoot
      ? opts.resolveSystemRoot(rawSystemRoot)
      : opts.systemRoot
        ? resolveTrustedWindowsSystemRoot(opts.systemRoot, { platform: "darwin" })
        : resolveTrustedWindowsSystemRoot(rawSystemRoot);
  } catch {
    systemRoot = "C:\\Windows";
  }
  const home = opts.trustedHome ?? resolveTrustedUserHome();
  const sys32 = win32Path.join(systemRoot, "System32");
  const psDir = win32Path.join(sys32, "WindowsPowerShell", "v1.0");
  const trustedBins = opts.trustedBinaryDirs ?? (home ? windowsTrustedBinaryDirs(home).dirs : []);
  const userBins = home
    ? [win32Path.join(home, ".local", "bin"), win32Path.join(home, ".bun", "bin")]
    : [];
  const seen = new Set<string>();
  const pathEntries: string[] = [];
  for (const dir of [sys32, psDir, systemRoot, ...trustedBins, ...userBins]) {
    if (!dir) continue;
    const norm = dir.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    pathEntries.push(dir);
  }
  const rawTemp = Object.entries(env).find(([k]) => k.toLowerCase() === "temp")?.[1];
  const rawTmp = Object.entries(env).find(([k]) => k.toLowerCase() === "tmp")?.[1];
  const validTemp = resolveAbsoluteEnvDir(rawTemp, "win32");
  const validTmp = resolveAbsoluteEnvDir(rawTmp, "win32");
  scrubEnvCaseInsensitive(env, [
    "PSModulePath", "PATHEXT", "PATH", "SystemRoot", "windir", "SystemDrive", "ComSpec",
    "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOME", "HOMEDRIVE", "HOMEPATH", "ProgramData",
    "TEMP", "TMP",
  ]);
  const systemDrive = systemRoot.slice(0, 2);
  setEnvKeyCaseInsensitive(env, "SystemRoot", systemRoot);
  setEnvKeyCaseInsensitive(env, "windir", systemRoot);
  setEnvKeyCaseInsensitive(env, "SystemDrive", systemDrive);
  setEnvKeyCaseInsensitive(env, "ProgramData", `${systemDrive}\\ProgramData`);
  setEnvKeyCaseInsensitive(env, "ComSpec", win32Path.join(sys32, "cmd.exe"));
  setEnvKeyCaseInsensitive(env, "PATHEXT", ".COM;.EXE;.BAT;.CMD");
  setEnvKeyCaseInsensitive(env, "PATH", pathEntries.join(";"));
  const fallbackTemp = home ? win32Path.join(home, "AppData", "Local", "Temp") : win32Path.join(systemRoot, "Temp");
  setEnvKeyCaseInsensitive(env, "TEMP", validTemp ?? fallbackTemp);
  setEnvKeyCaseInsensitive(env, "TMP", validTmp ?? validTemp ?? fallbackTemp);
  if (home) {
    setEnvKeyCaseInsensitive(env, "USERPROFILE", home);
    setEnvKeyCaseInsensitive(env, "APPDATA", win32Path.join(home, "AppData", "Roaming"));
    setEnvKeyCaseInsensitive(env, "LOCALAPPDATA", win32Path.join(home, "AppData", "Local"));
    if (/^[A-Za-z]:[\\/]/.test(home)) {
      setEnvKeyCaseInsensitive(env, "HOMEDRIVE", home.slice(0, 2));
      setEnvKeyCaseInsensitive(env, "HOMEPATH", home.slice(2).replace(/\//g, "\\"));
    }
  }
}

/**
 * Ditto service/credential and local bridge port environment overrides scrubbed on packaged
 * desktop launches (`app.isPackaged && !cliMode`). Bundled CLI mode keeps `DITTO_*` functional
 * for legitimate CLI workflows.
 */
export const SCRUBBED_PACKAGED_DESKTOP_ENV_VARS: readonly string[] = [
  "DITTO_API_BASE",
  "DITTO_ROUTER_BASE",
  "DITTO_CONFIG_DIR",
  "DITTO_DESKTOP_HOME",
  "DITTO_HOME",
  "T3CODE_HOME",
  "DITTO_API_KEY",
  "OMNISYNTH_BRIDGE_PORT",
];

/**
 * True when `raw` is a loopback URL targeting one of OmniSynth's own internal ports
 * (such as the local HTTP bridge or QA CDP port), so custom provider inference/model
 * requests cannot probe OmniSynth's own privileged local servers.
 */
export function isBlockedLoopbackPortUrl(
  raw: unknown,
  blockedPorts: ReadonlyArray<number | null | undefined>,
): boolean {
  if (typeof raw !== "string" || !raw.trim()) return false;
  const u = URL.parse(raw.trim());
  if (!u) return false;
  const host = u.hostname.toLowerCase().replace(/\.+$/, "");
  const isLocalHost =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    isLoopbackOrUnspecifiedIp(host);
  if (!isLocalHost) return false;
  const effectivePort = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : u.protocol === "http:" ? 80 : NaN;
  if (!Number.isInteger(effectivePort) || effectivePort < 1 || effectivePort > 65535) return false;
  for (const p of blockedPorts) {
    if (typeof p === "number" && Number.isInteger(p) && p === effectivePort) return true;
  }
  return false;
}

const FATAL_PACKAGED_SWITCH_SET = new Set(FATAL_PACKAGED_CHROMIUM_SWITCHES);

/**
 * Inspect `argv` (prior to `--`) and `commandLine` for fatal Chromium switches
 * that must terminate packaged / bundled-CLI startup immediately.
 */
export function findFatalPackagedChromiumSwitches(
  argv: readonly string[],
  commandLine?: { hasSwitch: (name: string) => boolean },
): string[] {
  const found = new Set<string>();
  for (let i = 1; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === "--") break;
    if (typeof raw !== "string" || !raw.startsWith("-")) continue;
    const stripped = raw.startsWith("--") ? raw.slice(2) : raw.slice(1);
    const eq = stripped.indexOf("=");
    const name = (eq >= 0 ? stripped.slice(0, eq) : stripped).toLowerCase();
    if (FATAL_PACKAGED_SWITCH_SET.has(name)) found.add(name);
  }
  if (commandLine) {
    for (const sw of FATAL_PACKAGED_CHROMIUM_SWITCHES) {
      if (commandLine.hasSwitch(sw)) found.add(sw);
    }
  }
  return Array.from(found);
}
