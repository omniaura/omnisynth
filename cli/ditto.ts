/**
 * Ditto integration for the CLI: Ditto Router inference on the heyditto CLI
 * login (same credential the desktop app reads, see electron/ditto.ts), and
 * Ditto memories through the `heyditto` binary (search for taste, save for
 * --remember). Keys are never printed.
 */
import { execFile } from "node:child_process";
import { directCommand, isPackagedBundledCli, resolveTrustedCliBinary, sanitizedChildEnv } from "./env.ts";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, existsSync, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { dittoApiBase, dittoRouterBase, hasUnsafeSymlinkAncestor, readHeydittoCliConfig, resolveAbsoluteEnvDir, resolveTrustedHomeDir } from "../shared/ditto-cli-login.ts";
import { assertMatchingDittoOrigins, assertSafePathSegment, DEFAULT_DITTO_API_ORIGIN, DEFAULT_DITTO_ROUTER_ORIGIN, validateDittoExternalUrl, validateServiceBaseUrl } from "../shared/http.ts";
import { redactSecrets } from "../shared/redact.ts";
import { sanitizeCliText } from "../shared/sanitize.ts";
import { requestPinnedJson, validateCliServiceBaseUrl, type PinnedHttpOverrides } from "./pinned-http.ts";

export const DEFAULT_COMPOSE_MODEL = "anthropic/claude-sonnet-5.5";

export interface RouterCredential {
  baseUrl: string;
  apiKey: string;
  source: string;
  /** Endpoint the key belongs to (passthrough, recording off), when known. */
  endpoint?: { id: string; slug: string };
  warning?: string;
}

interface CachedEndpointKey {
  endpointId: string;
  slug: string;
  key: string;
  /** Server id of the cached endpoint key, so a replaced key can be revoked. */
  keyId?: string;
  accountFingerprint: string;
  /** Model the endpoint serves; a key is reused only for the same model. */
  model?: string;
  /** Issuing Ditto API origin that minted this endpoint key. */
  apiOrigin?: string;
  /** Target Ditto Router origin this endpoint key is bound to. */
  routerOrigin?: string;
}

interface EndpointCacheFile {
  accountFingerprint: string;
  byModel: Record<string, CachedEndpointKey>;
}

function endpointCachePath(): string {
  const xdgConfig = !isPackagedBundledCli() ? resolveAbsoluteEnvDir(process.env.XDG_CONFIG_HOME) : undefined;
  const configBase = xdgConfig ?? join(resolveTrustedHomeDir(), ".config");
  return join(configBase, "omnisynth", "cli-endpoint.json");
}

function assertSafeEndpointCacheAncestors(filePath: string, opts: { createDir?: boolean } = {}): void {
  if (hasUnsafeSymlinkAncestor(filePath, { allowMissing: opts.createDir })) {
    throw new Error("refusing to access OmniSynth CLI endpoint cache through a symbolic link");
  }
  const dir = dirname(filePath);
  if (opts.createDir) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (hasUnsafeSymlinkAncestor(filePath)) {
      throw new Error("refusing to access OmniSynth CLI endpoint cache through a symbolic link");
    }
    if (process.platform !== "win32") {
      let dirFd: number | undefined;
      try {
        const flags =
          constants.O_RDONLY |
          (typeof constants.O_DIRECTORY === "number" ? constants.O_DIRECTORY : 0) |
          (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);
        dirFd = openSync(dir, flags);
        const st = fstatSync(dirFd);
        if (!st.isDirectory()) {
          throw new Error("refusing to access OmniSynth CLI endpoint cache through a symbolic link");
        }
        if ((st.mode & 0o077) !== 0) fchmodSync(dirFd, 0o700);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "ELOOP" || code === "ENOTDIR" || (err as Error).message.includes("symbolic link")) {
          throw new Error("refusing to access OmniSynth CLI endpoint cache through a symbolic link");
        }
        throw err;
      } finally {
        if (dirFd !== undefined) {
          try { closeSync(dirFd); } catch { /* ignore */ }
        }
      }
    }
  }
}

/** A non-reversible SHA-256 tag so a cached endpoint key is dropped when the Ditto login changes. */
function fingerprint(accountKey: string): string {
  return createHash("sha256").update(accountKey).digest("hex").slice(0, 32);
}

/** Legacy 32-bit FNV-1a tag recognized only when upgrading/revoking an existing cache file. */
function legacyFingerprint(accountKey: string): string {
  let h = 2166136261;
  for (let i = 0; i < accountKey.length; i++) h = Math.imul(h ^ accountKey.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16);
}

function sameAccountFingerprint(storedFp: string | undefined, accountKey: string, fp: string): boolean {
  if (!storedFp) return false;
  return storedFp === fp || storedFp === legacyFingerprint(accountKey);
}

const MAX_ENDPOINT_CACHE_BYTES = 1024 * 1024;
const UNSAFE_MODEL_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

function isSafeModelKey(key: unknown): key is string {
  return typeof key === "string" && key.length > 0 && key.length <= 256 && !UNSAFE_MODEL_KEYS.has(key);
}

function emptyByModel(): Record<string, CachedEndpointKey> {
  return Object.create(null) as Record<string, CachedEndpointKey>;
}

function readBoundedNoFollowUtf8(path: string, maxBytes: number): string | null {
  try {
    if (hasUnsafeSymlinkAncestor(path)) return null;
    if (lstatSync(path).isSymbolicLink()) return null;
  } catch {
    return null;
  }
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) return null;
    const chunks: Buffer[] = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(Math.min(65536, maxBytes + 1));
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) return null;
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return Buffer.concat(chunks, total).toString("utf8");
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

function readEndpointCache(accountKey: string, fp: string): EndpointCacheFile {
  const byModel = emptyByModel();
  try {
    const text = readBoundedNoFollowUtf8(endpointCachePath(), MAX_ENDPOINT_CACHE_BYTES);
    if (!text) return { accountFingerprint: fp, byModel };
    const raw = JSON.parse(text) as Partial<EndpointCacheFile & CachedEndpointKey>;
    if (raw && typeof raw.byModel === "object" && raw.byModel !== null && !Array.isArray(raw.byModel) && sameAccountFingerprint(raw.accountFingerprint, accountKey, fp)) {
      for (const [k, v] of Object.entries(raw.byModel)) {
        if (isSafeModelKey(k) && v && typeof v === "object" && typeof v.endpointId === "string" && typeof v.key === "string") {
          byModel[k] = v;
        }
      }
      return { accountFingerprint: fp, byModel };
    }
    if (raw?.endpointId && raw.key && isSafeModelKey(raw.model) && sameAccountFingerprint(raw.accountFingerprint, accountKey, fp)) {
      byModel[raw.model] = raw as CachedEndpointKey;
      return { accountFingerprint: fp, byModel };
    }
  } catch {
    /* none cached */
  }
  return { accountFingerprint: fp, byModel };
}

const CACHE_LOCK_TIMEOUT_MS = 3000;
const CACHE_LOCK_STALE_MS = 30_000;
const SLEEP_BUF = typeof SharedArrayBuffer === "function" ? new Int32Array(new SharedArrayBuffer(4)) : null;

function sleepSync(ms: number): void {
  if (SLEEP_BUF) {
    Atomics.wait(SLEEP_BUF, 0, 0, ms);
    return;
  }
  const end = Date.now() + ms;
  while (Date.now() < end) {
    /* fallback */
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isStaleLockDir(lockDir: string, staleMs: number): boolean {
  const st = lstatSync(lockDir);
  const age = Date.now() - st.mtimeMs;
  if (age <= staleMs) return false;
  if (!st.isDirectory()) return true;
  // Always check the owner PID; a live process may be suspended while holding the lock.
  try {
    const owner = readBoundedNoFollowUtf8(join(lockDir, "owner"), 1024)?.trim() ?? "";
    const pid = Number(owner.split(":")[0]);
    if (isProcessAlive(pid)) return false;
  } catch {
    /* missing/unreadable owner file on an aged lock: treat as stale */
  }
  return true;
}

function tryCreateLockDir(dir: string, ownerToken: string): boolean {
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
  try {
    writeFileSync(join(dir, "owner"), ownerToken, { mode: 0o600, flag: "wx" });
    return true;
  } catch (err) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function releaseLockDir(dir: string, ownerToken: string): void {
  try {
    if (lstatSync(dir).isDirectory() && readBoundedNoFollowUtf8(join(dir, "owner"), 1024)?.trim() === ownerToken) {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    /* ignore cleanup errors */
  }
}

/** @internal Exported for concurrency regression tests. */
export function withEndpointCacheLock<T>(
  path: string,
  fn: () => T,
  opts: { staleMs?: number; timeoutMs?: number; onBeforeReclaim?: () => void } = {},
): T {
  const staleMs = Math.max(opts.staleMs ?? CACHE_LOCK_STALE_MS, 100);
  const timeoutMs = opts.timeoutMs ?? CACHE_LOCK_TIMEOUT_MS;
  assertSafeEndpointCacheAncestors(path, { createDir: true });
  const lockDir = `${path}.lock`;
  const reclaimDir = `${path}.lock.reclaim`;
  const ownerToken = `${process.pid}:${randomBytes(8).toString("hex")}`;
  const deadline = Date.now() + timeoutMs;
  let acquired = false;
  while (!acquired) {
    if (tryCreateLockDir(lockDir, ownerToken)) {
      acquired = true;
      break;
    }
    let looksStale = false;
    try {
      looksStale = isStaleLockDir(lockDir, staleMs);
    } catch {
      /* lock vanished between EEXIST and stat */
      if (Date.now() >= deadline) {
        throw new Error("timed out waiting for OmniSynth CLI endpoint cache lock");
      }
      sleepSync(10);
      continue;
    }
    if (looksStale) {
      opts.onBeforeReclaim?.();
      // Serialize stale-lock recovery behind reclaimDir and re-verify staleness inside it so a
      // waiter paused after the initial stale check can never remove a freshly acquired lock.
      const reclaimToken = `${process.pid}:${randomBytes(8).toString("hex")}`;
      if (tryCreateLockDir(reclaimDir, reclaimToken)) {
        try {
          let stillStale = false;
          try {
            stillStale = isStaleLockDir(lockDir, staleMs);
          } catch {
            stillStale = false;
          }
          if (stillStale) {
            assertSafeEndpointCacheAncestors(path);
            rmSync(lockDir, { recursive: true, force: true });
            if (tryCreateLockDir(lockDir, ownerToken)) {
              acquired = true;
            }
          }
        } finally {
          releaseLockDir(reclaimDir, reclaimToken);
        }
        if (acquired) break;
        // Re-check timeout before retrying if another process already holds a fresh lock.
      } else {
        try {
          if (isStaleLockDir(reclaimDir, staleMs)) {
            assertSafeEndpointCacheAncestors(path);
            rmSync(reclaimDir, { recursive: true, force: true });
          }
        } catch {
          /* ignore */
        }
      }
    }
    if (Date.now() >= deadline) {
      throw new Error("timed out waiting for OmniSynth CLI endpoint cache lock");
    }
    sleepSync(10);
  }
  try {
    return fn();
  } finally {
    releaseLockDir(lockDir, ownerToken);
  }
}

function writeEndpointCacheAtomic(path: string, content: string): void {
  assertSafeEndpointCacheAncestors(path, { createDir: true });
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const createFlags =
      constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);
    const fd = openSync(tmp, createFlags, 0o600);
    try {
      writeFileSync(fd, content);
      fchmodSync(fd, 0o600);
    } finally {
      closeSync(fd);
    }
    assertSafeEndpointCacheAncestors(path);
    renameSync(tmp, path);
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function writeEndpointCache(cache: EndpointCacheFile): void {
  writeEndpointCacheAtomic(endpointCachePath(), JSON.stringify(cache, null, 2));
}

function validatedDittoApiBase(): string {
  return validateCliServiceBaseUrl(dittoApiBase(), "DITTO_API_BASE");
}

function validatedDittoRouterBase(): string {
  return validateCliServiceBaseUrl(dittoRouterBase(), "DITTO_ROUTER_BASE");
}

async function revokeEndpointKey(accountKey: string, endpointId: string, keyId: string, log: (m: string) => void, httpOverrides?: PinnedHttpOverrides): Promise<void> {
  try {
    const safeEndpointId = assertSafePathSegment(endpointId, "endpoint ID");
    const safeKeyId = assertSafePathSegment(keyId, "endpoint key ID");
    await management(accountKey, `/api/v5/inference/endpoints/${encodeURIComponent(safeEndpointId)}/keys/${encodeURIComponent(safeKeyId)}`, undefined, "DELETE", httpOverrides);
  } catch (error) {
    log(`could not revoke previous OmniSynth CLI key (${sanitizeCliText(redact((error as Error).message, accountKey), 512)})`);
  }
}

async function management<T>(accountKey: string, path: string, body?: unknown, method?: "GET" | "POST" | "DELETE", httpOverrides?: PinnedHttpOverrides): Promise<T> {
  const verb = method ?? (body === undefined ? "GET" : "POST");
  const apiBase = validatedDittoApiBase();
  let res: { status: number; text: string };
  try {
    res = await requestPinnedJson({
      url: `${apiBase}${path}`,
      label: "DITTO_API_BASE",
      method: verb,
      headers: { Authorization: `Bearer ${accountKey}`, Accept: "application/json", "User-Agent": "omnisynth-cli", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      maxBytes: 4 * 1024 * 1024,
      timeoutMs: 20_000,
      ...httpOverrides,
    });
  } catch (error) {
    throw new Error(`${verb} ${path}: ${redact((error as Error).message, accountKey)}`);
  }
  const text = res.text;
  if (res.status < 200 || res.status >= 300) throw new Error(`${path}: HTTP ${res.status} ${redactSnippet(text, 200, accountKey)}`);
  if (res.status === 204 || !text.trim()) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${path}: invalid JSON response (HTTP ${res.status}) ${redactSnippet(text, 200, accountKey)}`);
  }
}

/**
 * The same endpoint the desktop app provisions (electron/ditto.ts
 * createEndpoint): an `omnisynth-*` endpoint in passthrough mode with memory
 * recall and recording off, so compose prompts are not written into the
 * user's memories. Reuses an existing one; mints a key named for this CLI and
 * caches it (0600) under ~/.config/omnisynth/cli-endpoint.json.
 */
async function ensureEndpointKey(accountKey: string, model: string, log: (m: string) => void, httpOverrides?: PinnedHttpOverrides): Promise<CachedEndpointKey> {
  type Rec = { id: string; slug: string; name: string; model: string; modelMode?: string; recordEnabled?: boolean };
  const apiBase = validatedDittoApiBase();
  const routerBase = validatedDittoRouterBase();
  assertMatchingDittoOrigins(apiBase, routerBase);
  const fp = fingerprint(accountKey);
  const list = await management<{ endpoints?: Rec[] }>(accountKey, "/api/v5/inference/endpoints", undefined, undefined, httpOverrides);
  const endpoints = list.endpoints ?? [];
  const cache = readEndpointCache(accountKey, fp);
  const cached = isSafeModelKey(model) && Object.hasOwn(cache.byModel, model) ? cache.byModel[model] : undefined;
  const cachedApiBase = cached ? (cached.apiOrigin || DEFAULT_DITTO_API_ORIGIN) : undefined;
  const cachedRouterBase = cached ? (cached.routerOrigin || DEFAULT_DITTO_ROUTER_ORIGIN) : undefined;
  const cachedOriginMatches = cached !== undefined && cachedApiBase === apiBase && cachedRouterBase === routerBase;
  const ours = (e: Rec) => cachedOriginMatches && e.id === cached.endpointId && e.slug === cached.slug;
  // Privacy must be known: explicit flags must say passthrough with recording off. A list
  // response that omits them is trusted only for the endpoint this CLI provisioned itself
  // (created with recording off and recorded in the cache), so it is never re-provisioned
  // on every call, and an unknown endpoint is never assumed to be private.
  const privateEndpoint = (e: Rec) =>
    e.slug.startsWith("omnisynth") &&
    e.model === model &&
    (e.modelMode === undefined || e.modelMode === "passthrough") &&
    (e.recordEnabled === undefined || e.recordEnabled === false) &&
    ((e.modelMode !== undefined && e.recordEnabled !== undefined) || ours(e));
  const cachedEndpoint = endpoints.find((e) => ours(e) && privateEndpoint(e));
  if (cached?.key && cached.model === model && cachedOriginMatches && cachedEndpoint) return cached;
  // Only an OmniSynth endpoint configured for this model with memory recording off: requests must not run through another model's endpoint or one that records prompts.
  let endpoint = endpoints.find(privateEndpoint);
  if (!endpoint) {
    const created = await management<Rec | { endpoint: Rec }>(accountKey, "/api/v5/inference/endpoints", {
      name: "OmniSynth",
      slug: `omnisynth-${Math.random().toString(36).slice(2, 6)}`,
      model,
      systemPrompt: "",
      modelMode: "passthrough",
      streamGranularity: "final",
      routingMode: "balanced",
      recallEnabled: false,
      recordEnabled: false,
      memoryDepth: 0,
      tools: [],
      maxToolRounds: 0,
      contextCompaction: "off",
    }, undefined, httpOverrides);
    endpoint = "endpoint" in created ? created.endpoint : created;
    log(`created Ditto endpoint ${sanitizeCliText(String(endpoint.slug ?? ""), 128)} (passthrough, memory recording off) for OmniSynth`);
  }
  const safeEndpointId = assertSafePathSegment(endpoint.id, "endpoint ID");
  const minted = await management<{ key?: string; id?: string }>(accountKey, `/api/v5/inference/endpoints/${encodeURIComponent(safeEndpointId)}/keys`, { name: `OmniSynth CLI on ${hostname().split(".")[0] || "this machine"}` }, undefined, httpOverrides);
  if (!minted.key) throw new Error("endpoint key creation returned no key");
  const entry: CachedEndpointKey = {
    endpointId: endpoint.id,
    slug: endpoint.slug,
    key: minted.key,
    ...(minted.id ? { keyId: minted.id } : {}),
    accountFingerprint: fp,
    model,
    apiOrigin: apiBase,
    routerOrigin: routerBase,
  };
  let cachedNewKey = false;
  try {
    withEndpointCacheLock(endpointCachePath(), () => {
      // Re-read under lock so concurrent CLI runs for other models keep their cached entries.
      const latest = readEndpointCache(accountKey, fp);
      if (isSafeModelKey(model)) latest.byModel[model] = entry;
      writeEndpointCache(latest);
    });
    cachedNewKey = true;
    log(`minted an OmniSynth CLI key on ${sanitizeCliText(String(endpoint.slug ?? ""), 128)}`);
  } catch (error) {
    // Still use the key just minted rather than discarding it for the account key.
    log(`minted an OmniSynth CLI key on ${sanitizeCliText(String(endpoint.slug ?? ""), 128)} but could not cache it (${sanitizeCliText((error as Error).message, 512)}); the next run will mint another`);
  }
  // Best-effort revoke ONLY when replacing an invalid/stale cached key from this same API base and model.
  if (
    cachedNewKey &&
    cached?.endpointId &&
    cached.keyId &&
    cachedApiBase === apiBase &&
    (cached.keyId !== minted.id || cached.endpointId !== endpoint.id)
  ) {
    await revokeEndpointKey(accountKey, cached.endpointId, cached.keyId, log, httpOverrides);
  }
  return entry;
}

/**
 * Credential order: OMNISYNTH_DITTO_KEY (used as is), then the Ditto account
 * from DITTO_API_KEY or the heyditto CLI login, exchanged for an OmniSynth
 * endpoint key (recording off). If that exchange fails the call fails: the
 * account key is never sent to Ditto Router (Router may record account-key
 * requests as memories, and the key is broader than inference).
 */
export async function resolveRouterCredential(
  log: (m: string) => void = () => {},
  model: string = DEFAULT_COMPOSE_MODEL,
  httpOverrides?: PinnedHttpOverrides,
): Promise<RouterCredential> {
  const baseUrl = `${validatedDittoRouterBase()}/v1`;
  const explicit = process.env.OMNISYNTH_DITTO_KEY?.trim();
  if (explicit) return { baseUrl, apiKey: explicit, source: "OMNISYNTH_DITTO_KEY" };
  const envKey = process.env.DITTO_API_KEY?.trim();
  const activeApiBase = validatedDittoApiBase();
  // `~/.config/heyditto/cli/config.json` stores a production account key without issuing-base
  // metadata; only reuse it when talking to the exact default production Ditto API base URL.
  const cliKey = activeApiBase === DEFAULT_DITTO_API_ORIGIN ? readHeydittoCliConfig()?.apiKey : undefined;
  const accountKey = envKey || cliKey;
  const source = envKey ? "DITTO_API_KEY" : "heyditto CLI login";
  if (!accountKey) throw new Error("No Ditto credential. Run `heyditto login` (or set DITTO_API_KEY) to compose on Ditto Router credits.");
  try {
    const e = await ensureEndpointKey(accountKey, model, log, httpOverrides);
    return { baseUrl, apiKey: e.key, source: `${source} → endpoint ${e.slug}`, endpoint: { id: e.endpointId, slug: e.slug } };
  } catch (error) {
    throw new Error(
      `could not get an OmniSynth endpoint key from your Ditto account (${redact((error as Error).message, accountKey)}). ` +
        "The account key is never sent to Ditto Router. Run `heyditto login` again, create an inference endpoint in Ditto, or set OMNISYNTH_DITTO_KEY to an endpoint key.",
    );
  }
}

/** Forget a cached endpoint key (all models, or one specific model after the router rejects it). */
export function dropCachedEndpointKey(model?: string): void {
  try {
    const path = endpointCachePath();
    if (!existsSync(path)) return;
    withEndpointCacheLock(path, () => {
      if (!existsSync(path)) return;
      if (model) {
        try {
          const text = readBoundedNoFollowUtf8(path, MAX_ENDPOINT_CACHE_BYTES);
          const raw = text ? (JSON.parse(text) as Partial<EndpointCacheFile & CachedEndpointKey>) : null;
          if (raw && typeof raw.byModel === "object" && raw.byModel !== null && !Array.isArray(raw.byModel) && raw.accountFingerprint) {
            const nextByModel = emptyByModel();
            for (const [k, v] of Object.entries(raw.byModel)) {
              if (k !== model && isSafeModelKey(k) && v && typeof v === "object") nextByModel[k] = v;
            }
            writeEndpointCache({ accountFingerprint: raw.accountFingerprint, byModel: nextByModel });
            return;
          }
          if (raw && raw.model && raw.model !== model) return;
        } catch {
          /* corrupt cache file: reset below */
        }
      }
      writeEndpointCacheAtomic(path, "{}");
    });
  } catch {
    /* ignore */
  }
}

export interface Credits {
  balance: number | null;
  currency: string;
  topUpUrl?: string;
}

/** Router credit snapshot (GET /v1/key); needs an endpoint key. */
export async function credits(cred: RouterCredential, httpOverrides?: PinnedHttpOverrides): Promise<Credits | null> {
  try {
    const safeBaseUrl = validateCliServiceBaseUrl(cred.baseUrl, "DITTO_ROUTER_BASE");
    const res = await requestPinnedJson({
      url: `${safeBaseUrl}/key`,
      label: "DITTO_ROUTER_BASE",
      method: "GET",
      headers: { Authorization: `Bearer ${cred.apiKey}`, Accept: "application/json" },
      maxBytes: 1 * 1024 * 1024,
      timeoutMs: 8_000,
      ...httpOverrides,
    });
    if (res.status < 200 || res.status >= 300) return null;
    const d = (JSON.parse(res.text) as { data?: Record<string, unknown> }).data ?? {};
    return { balance: typeof d.balance === "number" ? d.balance : null, currency: String(d.currency ?? "USD"), topUpUrl: validateDittoExternalUrl(d.top_up_url, safeBaseUrl) };
  } catch {
    return null;
  }
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}
export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}
export interface ToolDefinition {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}
export interface ChatResult {
  message: ChatMessage;
  finishReason: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  model?: string;
}

/** Redact anything that looks like a bearer key before it reaches stdout/stderr. */
export function redact(text: string, ...keys: Array<string | undefined>): string {
  return redactSecrets(text, ...keys);
}

/** Redact over a wider window BEFORE truncating so credentials straddling the cutoff cannot leak prefixes. */
export function redactSnippet(text: string, maxLen: number, ...keys: Array<string | undefined>): string {
  return redactSecrets(text.slice(0, Math.max(4096, maxLen * 4)), ...keys).slice(0, maxLen);
}

function ambientDittoSecrets(): Array<string | undefined> {
  return [process.env.DITTO_API_KEY?.trim() || undefined, process.env.OMNISYNTH_DITTO_KEY?.trim() || undefined, readHeydittoCliConfig()?.apiKey];
}

export async function chat(
  cred: RouterCredential,
  body: { model: string; messages: ChatMessage[]; tools?: ToolDefinition[]; temperature?: number; max_tokens?: number },
  signal?: AbortSignal,
  log: (m: string) => void = () => {},
  httpOverrides?: PinnedHttpOverrides,
): Promise<ChatResult> {
  let lastError: Error | undefined;
  let credentialRetried = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const safeBaseUrl = validateCliServiceBaseUrl(cred.baseUrl, "DITTO_ROUTER_BASE");
    let res: { status: number; text: string };
    try {
      res = await requestPinnedJson({
        url: `${safeBaseUrl}/chat/completions`,
        label: "DITTO_ROUTER_BASE",
        method: "POST",
        headers: { Authorization: `Bearer ${cred.apiKey}`, "Content-Type": "application/json", Accept: "application/json", "User-Agent": "omnisynth-cli", "X-Title": "OmniSynth CLI" },
        body: JSON.stringify({ ...body, tool_choice: body.tools?.length ? "auto" : undefined }),
        maxBytes: 16 * 1024 * 1024,
        timeoutMs: 240_000,
        signal,
        ...httpOverrides,
      });
    } catch (error) {
      if (signal?.aborted || (error as Error).name === "AbortError" || (error as Error).name === "TimeoutError") {
        const redacted = new Error(redact((error as Error).message || (error as Error).name, cred.apiKey));
        redacted.name = (error as Error).name || "AbortError";
        throw redacted;
      }
      throw new Error(`Ditto Router request failed: ${redact((error as Error).message, cred.apiKey)}`);
    }
    const text = res.text;
    if (res.status === 401 && cred.endpoint) {
      // Best-effort revoke the rejected key only when its cached API and router base URLs match
      // the active Ditto API and rejected router base URLs, preventing cross-origin or cross-path revocation.
      let credRouterBase = "";
      let activeApiBase = "";
      let activeRouterBase = "";
      try {
        credRouterBase = validateServiceBaseUrl(cred.baseUrl, "router base URL").replace(/\/v1$/, "");
        activeApiBase = validatedDittoApiBase();
        activeRouterBase = validatedDittoRouterBase();
      } catch {
        /* ignore invalid URL */
      }
      const envKey = process.env.DITTO_API_KEY?.trim();
      const cliKey = activeApiBase === DEFAULT_DITTO_API_ORIGIN ? readHeydittoCliConfig()?.apiKey : undefined;
      const accountKey = envKey || cliKey;
      if (accountKey && credRouterBase && activeApiBase) {
        const cache = readEndpointCache(accountKey, fingerprint(accountKey));
        const rejected = isSafeModelKey(body.model) && Object.hasOwn(cache.byModel, body.model) ? cache.byModel[body.model] : undefined;
        const rejectedApiBase = rejected ? (rejected.apiOrigin || DEFAULT_DITTO_API_ORIGIN) : undefined;
        const rejectedRouterBase = rejected ? (rejected.routerOrigin || DEFAULT_DITTO_ROUTER_ORIGIN) : undefined;
        if (
          rejected?.key === cred.apiKey &&
          rejected.endpointId &&
          rejected.keyId &&
          rejectedApiBase === activeApiBase &&
          rejectedRouterBase === credRouterBase
        ) {
          await revokeEndpointKey(accountKey, rejected.endpointId, rejected.keyId, log, httpOverrides);
        }
      }
      if (credRouterBase && credRouterBase === activeRouterBase) {
        dropCachedEndpointKey(body.model);
        if (!credentialRetried && attempt < 2) {
          credentialRetried = true;
          Object.assign(cred, await resolveRouterCredential(log, body.model, httpOverrides));
          continue;
        }
      }
    }
    if (res.status < 200 || res.status >= 300) throw new Error(`Ditto Router HTTP ${res.status}: ${redactSnippet(text, 500, cred.apiKey)}`);
    let json: { choices?: Array<{ message: ChatMessage; finish_reason: string }>; usage?: ChatResult["usage"]; model?: string };
    try {
      json = JSON.parse(text) as typeof json;
    } catch {
      throw new Error(`Ditto Router returned invalid JSON (HTTP ${res.status}): ${redactSnippet(text, 300, cred.apiKey)}`);
    }
    const choice = json.choices?.[0];
    if (!choice) throw new Error(`Ditto Router returned no choices: ${redactSnippet(text, 300, cred.apiKey)}`);
    return { message: choice.message, finishReason: choice.finish_reason, usage: json.usage, model: json.model };
  }
  throw lastError ?? new Error("Ditto Router request failed");
}

export function heydittoSubprocessEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env = sanitizedChildEnv(base, { allowNames: /^(?:DITTO|HEYDITTO)_/i });
  if (isPackagedBundledCli()) {
    for (const key of Object.keys(env)) {
      if (
        /^(?:(?:DITTO|HEYDITTO)_.*(?:URL|BASE|HOST|ENDPOINT|DIR|PATH|CONFIG|HOME|PROXY)|XDG_(?:CONFIG|DATA|STATE|CACHE)_HOME|XDG_(?:CONFIG|DATA)_DIRS|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|HOMEDRIVE|HOMEPATH)$/i.test(
          key,
        )
      ) {
        delete env[key];
      }
    }
    const trustedHome = resolveTrustedHomeDir();
    if (trustedHome) {
      if (process.platform === "win32") {
        env.USERPROFILE = trustedHome;
        env.APPDATA = join(trustedHome, "AppData", "Roaming");
        env.LOCALAPPDATA = join(trustedHome, "AppData", "Local");
      } else {
        env.HOME = trustedHome;
      }
    }
  }
  return env;
}

function run(bin: string, args: string[], timeoutMs = 60_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const env = heydittoSubprocessEnv(process.env);
    let command: { file: string; args: string[] };
    try {
      command = directCommand(bin, args);
    } catch (error) {
      resolve({ code: 1, stdout: "", stderr: (error as Error).message });
      return;
    }
    execFile(command.file, command.args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === "number" ? Number((error as { code?: number }).code) : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr || (error ? error.message : "")) });
    });
  });
}

export function heydittoBin(): string {
  const bin = resolveTrustedCliBinary("heyditto", "HEYDITTO_BIN");
  if (!bin) throw new Error("heyditto is not installed in a trusted system directory");
  return bin;
}

export interface TasteMemory {
  id: string;
  title?: string;
  preview?: string;
  timestamp?: string;
  source?: string;
}

/**
 * Music taste from the user's Ditto memories: `heyditto search <queries…>
 * --output json`. (heyditto 3.26 has no `--json` flag; `--output json` is the
 * JSON switch.) Returns de-duplicated memory previews.
 */
export async function searchTaste(queries: string[], limit = 6): Promise<{ memories: TasteMemory[]; command: string }> {
  const args = ["search", "--output", "json", "--limit", String(limit), "--", ...queries];
  const command = `${heydittoBin()} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}`;
  const r = await run(heydittoBin(), args);
  if (r.code !== 0) throw new Error(`heyditto search failed (exit ${r.code}): ${redactSnippet(r.stderr.trim(), 300, ...ambientDittoSecrets())}`);
  const parsed = JSON.parse(r.stdout) as { memories?: TasteMemory[]; results?: Array<{ memories?: TasteMemory[] }> };
  const all = [...(parsed.memories ?? []), ...(parsed.results ?? []).flatMap((x) => x.memories ?? [])];
  const seen = new Set<string>();
  const memories = all.filter((m) => m?.id && !seen.has(m.id) && seen.add(m.id)).map(({ id, title, preview, timestamp, source }) => ({ id, title, preview, timestamp, source }));
  return { memories, command };
}

export const TASTE_QUERIES = ["my music taste favorite artists and genres", "songs and albums I love", "music production style preferences"];

export function tasteToText(memories: TasteMemory[], max = 10): string {
  return memories
    .slice(0, max)
    .map((m) => `- ${m.title ? `${m.title}: ` : ""}${(m.preview ?? "").replace(/\s+/g, " ").slice(0, 280)}`)
    .join("\n");
}

/** Save a memory with `heyditto save … --output json`. */
export async function saveMemory(content: string, opts: { sourceContext?: string; response?: string } = {}): Promise<{ id?: string; raw: unknown }> {
  const args = ["save", "--source", "omnisynth", "--output", "json"];
  if (opts.sourceContext) args.push(`--source-context=${opts.sourceContext}`);
  if (opts.response) args.push(`--response=${opts.response}`);
  args.push("--", content);
  const r = await run(heydittoBin(), args);
  if (r.code !== 0) throw new Error(`heyditto save failed (exit ${r.code}): ${redactSnippet(r.stderr.trim(), 300, ...ambientDittoSecrets())}`);
  let raw: unknown = r.stdout.trim();
  try {
    raw = JSON.parse(r.stdout);
  } catch {
    /* text output */
  }
  const id = typeof raw === "object" && raw ? ((raw as { id?: string; memory?: { id?: string }; pairID?: string }).id ?? (raw as { memory?: { id?: string } }).memory?.id ?? (raw as { pairID?: string }).pairID) : undefined;
  return { id, raw };
}
