/**
 * Sample-bank presets and the on-disk asset cache used by headless renders.
 * Every HTTP(S) request the render page makes (sample maps, sample audio,
 * General MIDI soundfont data) goes through `cachedFetch`, so a render that
 * has succeeded once re-renders offline and byte-identically.
 */
import { createHash, randomBytes } from "node:crypto";
import type { LookupAddress } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { join, resolve, sep } from "node:path";
import { hasUnsafeSymlinkAncestor, resolveAbsoluteEnvDir, resolveTrustedHomeDir } from "../shared/ditto-cli-login.ts";
import {
  createFetchMemoryBudget,
  isInternalHost,
  isInternalIp,
  maxWireBytesForEncoding,
  parseResponseContentEncoding,
  readBoundedIncomingBody,
  type FetchMemoryBudget,
} from "../shared/net.ts";
import { sanitizeCliText } from "../shared/sanitize.ts";
import { isPackagedBundledCli } from "./env.ts";

export { isInternalHost, isInternalIp };
export type AssetFetchBudget = FetchMemoryBudget;
export const createAssetFetchBudget = createFetchMemoryBudget;
export const MAX_CACHE_STATS_ENTRIES = 500;

const DOUGH = "https://raw.githubusercontent.com/felixroos/dough-samples/main";

export interface BankPreset {
  /** Sources passed to Strudel's samples(); `alias:` entries go to aliasBank(). */
  sources: string[];
  description: string;
  license: string;
}

/** Banks the strudel.cc REPL loads, by short name. Licenses are recorded in docs/CLI.md. */
export const BANK_PRESETS: Record<string, BankPreset> = {
  "tidal-drum-machines": {
    sources: [`${DOUGH}/tidal-drum-machines.json`, "alias:https://raw.githubusercontent.com/todepond/samples/main/tidal-drum-machines-alias.json"],
    description: "Classic drum machines (RolandTR808, RolandTR909, LinnDrum, AkaiMPC60, …); use .bank('RolandTR808') or the tr808 alias",
    license: "see ritchse/geikha tidal-drum-machines (no license file; distributed for TidalCycles/Strudel use)",
  },
  piano: { sources: [`${DOUGH}/piano.json`], description: "Salamander Grand Piano (s('piano'))", license: "CC-BY 3.0, Alexander Holm" },
  vcsl: { sources: [`${DOUGH}/vcsl.json`], description: "Versilian Community Sample Library: orchestral, percussion, world", license: "CC0 1.0" },
  emusp12: { sources: [`${DOUGH}/EmuSP12.json`], description: "E-mu SP-12 drum kit (.bank('EmuSP12'))", license: "see felixroos/dough-samples (vintage sampler kit, no license file)" },
  "dirt-lite": { sources: [`${DOUGH}/Dirt-Samples.json`], description: "Small subset of the Dirt-Samples (the strudel.cc default)", license: "see tidalcycles/Dirt-Samples (no license file; collected for TidalCycles use)" },
  dirt: { sources: ["github:tidalcycles/dirt-samples"], description: "Full Dirt-Samples: breaks (breaks125, amencutup), bd, sn, hh, crackle, jazz, …", license: "see tidalcycles/Dirt-Samples (no license file; collected for TidalCycles use)" },
  mridangam: { sources: [`${DOUGH}/mridangam.json`], description: "Mridangam strokes", license: "CC-BY-SA 4.0, Arthur Carabott; performer Harishankar V Menon" },
  "uzu-drumkit": { sources: ["github:tidalcycles/uzu-drumkit"], description: "Minimal electronic drum kit made for Strudel", license: "Unlicense" },
};

/** The full strudel.cc default set. */
BANK_PRESETS.default = {
  sources: [...new Set(["tidal-drum-machines", "piano", "dirt-lite", "emusp12", "vcsl", "mridangam"].flatMap((k) => BANK_PRESETS[k].sources))],
  description: "Everything the strudel.cc REPL preloads",
  license: "union of the banks above",
};

export function resolveBanks(names: string[]): string[] {
  const out: string[] = [];
  for (const raw of names) {
    for (const name of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
      const preset = Object.hasOwn(BANK_PRESETS, name) ? BANK_PRESETS[name] : undefined;
      if (preset) out.push(...preset.sources);
      else if (/^(?:alias:)?(?:https?:\/\/|github:)/.test(name)) {
        const rawUrl = name.replace(/^alias:/, "");
        if (/^https?:\/\//.test(rawUrl)) {
          const parsed = URL.parse(rawUrl);
          if (!parsed || parsed.username || parsed.password) {
            const safeDisplay = parsed ? `${parsed.origin}${parsed.pathname}` : name.replace(/\/\/[^/]+@/, "//[redacted]@");
            throw new Error(`invalid sample bank URL "${safeDisplay}": embedded credentials are not allowed`);
          }
        }
        out.push(name);
      } else throw new Error(`unknown sample bank "${name}". Presets: ${Object.keys(BANK_PRESETS).join(", ")}; or pass an https:// or github: URL`);
    }
  }
  return [...new Set(out)];
}

export function cacheDir(): string {
  if (!isPackagedBundledCli()) {
    const explicit = resolveAbsoluteEnvDir(process.env.OMNISYNTH_CACHE_DIR);
    if (explicit) return explicit;
  }
  const xdgCache = !isPackagedBundledCli() ? resolveAbsoluteEnvDir(process.env.XDG_CACHE_HOME) : undefined;
  const cacheBase = xdgCache ?? join(resolveTrustedHomeDir(), ".cache");
  return join(cacheBase, "omnisynth", "samples");
}

export interface CacheEntry {
  status: number;
  contentType: string;
  body: Buffer;
  /** Release any shared FetchMemoryBudget slot and byte reservation held for this entry (idempotent). */
  release?: () => void;
}

const WINDOWS_RESERVED_HOST_RE = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)(?:\.|$)/i;

export function cacheKeyForUrl(url: string): { dir: string; file: string; meta: string } {
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new PolicyError(`unsupported asset protocol: ${u.protocol}`);
  if (u.username || u.password) throw new PolicyError(`embedded credentials are not allowed in asset URL: ${u.origin}${u.pathname}`);
  const hash = createHash("sha256").update(url).digest("hex").slice(0, 32);
  const root = resolve(cacheDir());
  const rawHostSegment = u.hostname.toLowerCase().replace(/[^a-z0-9.-]/g, "_").replace(/\.{2,}/g, "_").replace(/^\.+|\.+$/g, "") || "_";
  const hostSegment = WINDOWS_RESERVED_HOST_RE.test(rawHostSegment) ? `_${rawHostSegment}` : rawHostSegment;
  const dir = resolve(root, hostSegment);
  if (!dir.startsWith(root + sep)) throw new PolicyError(`invalid cache directory for host: ${u.hostname}`);
  return { dir, file: join(dir, hash), meta: join(dir, `${hash}.json`) };
}

const keyFor = cacheKeyForUrl;

/** Maximum size of a cache metadata or negative-cache JSON sidecar (64 KiB). */
const MAX_CACHE_META_BYTES = 64 * 1024;

function isSafeCacheDir(dir: string): boolean {
  try {
    if (hasUnsafeSymlinkAncestor(join(dir, "_"))) return false;
    const root = resolve(cacheDir());
    const rootSt = lstatSync(root);
    if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) return false;
    const dirSt = lstatSync(dir);
    if (dirSt.isSymbolicLink() || !dirSt.isDirectory()) return false;
    const realRoot = realpathSync(root);
    const realDir = realpathSync(dir);
    return realDir.startsWith(realRoot + sep);
  } catch {
    return false;
  }
}

function readRegularNoFollow(file: string, maxBytes: number): Buffer | null {
  try {
    if (lstatSync(file).isSymbolicLink()) return null;
  } catch {
    return null;
  }
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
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
    return Buffer.concat(chunks, total);
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

function normalizeAssetMaxBytes(maxBytes?: number): number {
  return typeof maxBytes === "number" && Number.isFinite(maxBytes)
    ? Math.min(MAX_ASSET_BYTES, Math.max(0, Math.floor(maxBytes)))
    : MAX_ASSET_BYTES;
}

export function readCache(url: string, budget?: AssetFetchBudget, maxBytes = MAX_ASSET_BYTES): CacheEntry | null {
  const limit = normalizeAssetMaxBytes(maxBytes);
  const { dir, file, meta } = keyFor(url);
  if (!isSafeCacheDir(dir)) return null;
  try {
    const metaBuf = readRegularNoFollow(meta, MAX_CACHE_META_BYTES);
    if (!metaBuf) return null;
    const m = JSON.parse(metaBuf.toString("utf8")) as { status?: unknown; contentType?: unknown };
    if (!m || typeof m !== "object" || typeof m.status !== "number" || !Number.isInteger(m.status) || m.status < 100 || m.status > 599 || typeof m.contentType !== "string") {
      return null;
    }
    let fileSize = 0;
    try {
      const st = lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile()) return null;
      fileSize = st.size;
    } catch {
      return null;
    }
    if (fileSize > limit) {
      if (limit < MAX_ASSET_BYTES) {
        throw new PolicyError(`cached asset exceeds maximum size (${limit} bytes): ${url}`);
      }
      return null;
    }
    if (budget && fileSize > 0 && budget.inFlightBytes() + fileSize > budget.maxInFlightBytes) {
      throw new PolicyError(`aggregate asset memory budget exceeded (${budget.maxInFlightBytes} bytes): ${url}`);
    }
    const body = readRegularNoFollow(file, limit);
    if (!body) return null;
    if (body.byteLength > limit) {
      throw new PolicyError(`cached asset exceeds maximum size (${limit} bytes): ${url}`);
    }
    return { status: m.status, contentType: m.contentType, body };
  } catch (err) {
    if (err instanceof PolicyError) throw err;
    return null;
  }
}

/** Maximum cumulative size of the on-disk sample cache directory (2 GiB) before new cache writes are skipped. */
export const MAX_DISK_CACHE_BYTES = 2 * 1024 * 1024 * 1024;
const diskCacheBytesByRoot = new Map<string, number>();

function measureDiskCacheBytes(root: string): number {
  if (hasUnsafeSymlinkAncestor(join(root, "_"))) return 0;
  let total = 0;
  let hostDirs: string[];
  try {
    hostDirs = readdirSync(root);
  } catch {
    return 0;
  }
  for (const host of hostDirs) {
    const dir = join(root, host);
    let entries: string[];
    try {
      const dst = lstatSync(dir);
      if (!dst.isDirectory() || dst.isSymbolicLink()) continue;
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      try {
        const st = lstatSync(join(dir, name));
        if (st.isFile() && !st.isSymbolicLink()) total += st.size;
      } catch {
        /* ignore transient entry */
      }
    }
  }
  return total;
}

function getOrMeasureDiskCacheBytes(root: string): number {
  const existing = diskCacheBytesByRoot.get(root);
  if (existing !== undefined) return existing;
  const measured = measureDiskCacheBytes(root);
  diskCacheBytesByRoot.set(root, measured);
  return measured;
}

function writeCache(url: string, entry: CacheEntry, maxDiskCacheBytes = MAX_DISK_CACHE_BYTES): void {
  const { dir, file, meta } = keyFor(url);
  const root = resolve(cacheDir());
  const metaJson = JSON.stringify({ url, status: entry.status, contentType: entry.contentType, fetchedAt: new Date().toISOString(), bytes: entry.body.length });
  const writeBytes = entry.body.length + Buffer.byteLength(metaJson, "utf8");
  let currentDiskBytes = getOrMeasureDiskCacheBytes(root);
  if (currentDiskBytes + writeBytes > maxDiskCacheBytes) {
    currentDiskBytes = measureDiskCacheBytes(root);
    diskCacheBytesByRoot.set(root, currentDiskBytes);
    if (currentDiskBytes + writeBytes > maxDiskCacheBytes) {
      throw new PolicyError(`sample disk cache quota exceeded (${maxDiskCacheBytes} bytes); skipping cache write`);
    }
  }
  if (hasUnsafeSymlinkAncestor(join(dir, "_"), { allowMissing: true })) {
    throw new PolicyError("refusing to write sample cache through a symbolic link");
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!isSafeCacheDir(dir)) throw new PolicyError("refusing to write sample cache outside cache directory");
  const suffix = `${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const tmp = `${file}.${suffix}`;
  const metaTmp = `${meta}.${suffix}`;
  try {
    writeFileSync(tmp, entry.body, { flag: "wx", mode: 0o600 });
    renameSync(tmp, file);
    writeFileSync(metaTmp, metaJson, { flag: "wx", mode: 0o600 });
    renameSync(metaTmp, meta);
    diskCacheBytesByRoot.set(root, currentDiskBytes + writeBytes);
  } catch (error) {
    rmSync(tmp, { force: true });
    rmSync(metaTmp, { force: true });
    diskCacheBytesByRoot.set(root, measureDiskCacheBytes(root));
    throw error;
  }
}

function writeNegative(url: string, status: number, maxDiskCacheBytes = MAX_DISK_CACHE_BYTES): void {
  const { dir } = keyFor(url);
  const root = resolve(cacheDir());
  const payload = JSON.stringify({ url, status, at: new Date().toISOString() });
  const writeBytes = Buffer.byteLength(payload, "utf8");
  let currentDiskBytes = getOrMeasureDiskCacheBytes(root);
  if (currentDiskBytes + writeBytes > maxDiskCacheBytes) {
    currentDiskBytes = measureDiskCacheBytes(root);
    diskCacheBytesByRoot.set(root, currentDiskBytes);
    if (currentDiskBytes + writeBytes > maxDiskCacheBytes) return;
  }
  if (hasUnsafeSymlinkAncestor(join(dir, "_"), { allowMissing: true })) {
    throw new PolicyError("refusing to write sample negative cache through a symbolic link");
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!isSafeCacheDir(dir)) throw new PolicyError("refusing to write sample negative cache outside cache directory");
  const target = negativePath(url);
  const tmp = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, payload, { flag: "wx", mode: 0o600 });
    renameSync(tmp, target);
    diskCacheBytesByRoot.set(root, currentDiskBytes + writeBytes);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

export interface CacheStats {
  hits: number;
  misses: number;
  failures: string[];
  /** Fetched fine but could not be written to the cache (offline re-renders will miss it). */
  cacheWarnings: string[];
}

/** 404/410 answers are remembered for a day, so a broken sample is not re-downloaded on every render. */
const DEFAULT_NEGATIVE_TTL_MS = 86400 * 1000;
const MAX_NEGATIVE_TTL_MS = 7 * 86400 * 1000;
function negativeTtlMs(): number {
  if (isPackagedBundledCli()) return DEFAULT_NEGATIVE_TTL_MS;
  const raw = process.env.OMNISYNTH_NEGATIVE_CACHE_SECONDS;
  if (raw === undefined || raw === "") return DEFAULT_NEGATIVE_TTL_MS;
  const ms = Number(raw) * 1000;
  return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, MAX_NEGATIVE_TTL_MS) : DEFAULT_NEGATIVE_TTL_MS;
}

/** Maximum size of a single fetched sample/soundfont asset (50 MiB). */
export const MAX_ASSET_BYTES = 50 * 1024 * 1024;

export class PolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyError";
  }
}

export interface CachedFetchOptions {
  /** Allow connecting to private/loopback/link-local IPs (only for explicit user --samples origins). */
  allowInternal?: boolean;
  /** Override maximum asset response size in bytes (default MAX_ASSET_BYTES). */
  maxBytes?: number;
  /** Override per-attempt timeout in milliseconds (default 30_000). */
  timeoutMs?: number;
  /** Optional shared concurrency and aggregate in-flight memory budget across concurrent fetches. */
  budget?: AssetFetchBudget;
  /** Optional AbortSignal to cancel queued or in-flight fetches. */
  signal?: AbortSignal;
  /** Optional override for global sample disk cache quota in bytes (default MAX_DISK_CACHE_BYTES). */
  maxDiskCacheBytes?: number;
  /** Optional DNS lookup override (for deterministic unit tests). */
  lookup?: (hostname: string) => Promise<LookupAddress[]>;
  /** Optional HTTP/HTTPS request function override (for deterministic unit tests). */
  requestFn?: typeof httpsRequest;
}

function negativePath(url: string): string {
  const { file } = keyFor(url);
  return `${file}.missing.json`;
}

const NEGATIVE_ISO_AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export function readNegative(url: string): { status: number; at: string } | null {
  try {
    const { dir } = keyFor(url);
    if (!isSafeCacheDir(dir)) return null;
    const raw = readRegularNoFollow(negativePath(url), MAX_CACHE_META_BYTES);
    if (!raw) return null;
    const n = JSON.parse(raw.toString("utf8")) as { status?: unknown; at?: unknown };
    if (!n || typeof n !== "object" || (n.status !== 404 && n.status !== 410) || typeof n.at !== "string") return null;
    if (!NEGATIVE_ISO_AT_RE.test(n.at)) return null;
    const age = Date.now() - Date.parse(n.at);
    return Number.isFinite(age) && age >= 0 && age < negativeTtlMs() ? { status: n.status, at: n.at } : null;
  } catch {
    return null;
  }
}

interface HttpFetchResult {
  status: number;
  contentType: string;
  retryAfter: string | null;
  body: Buffer;
  reservedBytes: number;
}

function recordStat(list: string[], msg: string): void {
  if (list.length < MAX_CACHE_STATS_ENTRIES) list.push(sanitizeCliText(msg, 512));
}

/**
 * Fetch one HTTP(S) asset with DNS IP validation pinned into the socket lookup
 * (blocking DNS rebinding to loopback/private/link-local/IPv6-mapped IPv4),
 * zero redirect following, fresh non-pooled connections (`agent: false`), and
 * strict per-response and optional aggregate in-flight byte caps.
 */
function fetchPinnedAsset(url: string, opts: CachedFetchOptions): Promise<HttpFetchResult> {
  const u = URL.parse(url);
  if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) {
    return Promise.reject(new PolicyError(`unsupported asset URL: ${url}`));
  }
  if (u.username || u.password) {
    return Promise.reject(new PolicyError(`embedded credentials are not allowed in asset URL: ${u.origin}${u.pathname}`));
  }
  const allowInternal = Boolean(opts.allowInternal);
  const bareHost = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const sniHost = bareHost.replace(/\.+$/, "");
  if (!allowInternal) {
    if (isIP(bareHost) !== 0 && isInternalIp(bareHost)) {
      return Promise.reject(new PolicyError(`blocked internal IP ${bareHost} for ${url}`));
    }
    if (isInternalHost(sniHost)) {
      return Promise.reject(new PolicyError(`blocked internal host ${sniHost || bareHost} for ${url}`));
    }
  }
  const maxBytes = normalizeAssetMaxBytes(opts.maxBytes);
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const budget = opts.budget;
  const resolveAddresses = opts.lookup ?? ((hostname: string) => dnsLookup(hostname, { all: true, verbatim: true }));
  const isHttps = u.protocol === "https:";
  const requestFn = opts.requestFn ?? (isHttps ? httpsRequest : httpRequest);

  return new Promise<HttpFetchResult>((resolveReq, rejectReq) => {
    if (opts.signal?.aborted) {
      rejectReq(new PolicyError("request aborted"));
      return;
    }
    let settled = false;
    let activeRes: IncomingMessage | undefined;
    let cleanupBody: (() => void) | undefined;
    let reservedBytes = 0;
    const releaseHopBytes = () => {
      if (budget && reservedBytes > 0) {
        budget.releaseBytes(reservedBytes);
        reservedBytes = 0;
      }
    };
    const onAbort = () => {
      const err = new PolicyError("request aborted");
      req.destroy(err);
      activeRes?.destroy(err);
      cleanupBody?.();
      done(err);
    };
    const done = (err: Error | null, value?: HttpFetchResult) => {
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

    const req = requestFn(
      u,
      {
        method: "GET",
        agent: false,
        headers: { "User-Agent": "omnisynth-cli", "Accept-Encoding": "identity" },
        ...(isHttps && sniHost && isIP(sniHost) === 0 ? { servername: sniHost } : {}),
        lookup: (hostname, options, callback) => {
          resolveAddresses(hostname)
            .then((addresses) => {
              if (!addresses.length) {
                callback(Object.assign(new Error(`DNS lookup returned no addresses for ${hostname}`), { code: "ENOTFOUND" }), "", 4);
                return;
              }
              if (!allowInternal) {
                for (const addr of addresses) {
                  if (!addr || typeof addr.address !== "string" || !addr.address.trim() || isInternalIp(addr.address)) {
                    callback(new PolicyError(`blocked resolved internal IP ${String(addr?.address ?? "")} for ${hostname}`), "", 4);
                    return;
                  }
                }
              }
              const family = typeof options === "object" && options ? options.family : typeof options === "number" ? options : 0;
              const filtered = family === 4 || family === 6 ? addresses.filter((a) => a.family === family) : addresses;
              const chosen = filtered.length ? filtered : addresses;
              if (typeof options === "object" && options?.all) {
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
        if ([301, 302, 303, 307, 308].includes(status) || (status >= 300 && status < 400 && res.headers.location)) {
          res.destroy();
          done(new PolicyError(`redirects are not allowed for ${url} (HTTP ${status})`));
          return;
        }
        const encoding = parseResponseContentEncoding(res.headers["content-encoding"]);
        if (encoding === "unsupported") {
          res.destroy();
          done(new PolicyError(`unsupported or stacked Content-Encoding for ${url}`));
          return;
        }
        const declaredLength = Number(res.headers["content-length"]);
        const maxWireBytes = maxWireBytesForEncoding(maxBytes, encoding);
        if (Number.isFinite(declaredLength) && declaredLength > maxWireBytes) {
          res.destroy();
          done(new PolicyError(`asset exceeds maximum size of ${maxBytes} bytes: ${url}`));
          return;
        }
        if (
          encoding === "identity" &&
          budget &&
          Number.isFinite(declaredLength) &&
          declaredLength > 0 &&
          budget.inFlightBytes() + declaredLength > budget.maxInFlightBytes
        ) {
          res.destroy();
          done(new PolicyError(`aggregate asset memory budget exceeded (${budget.maxInFlightBytes} bytes): ${url}`));
          return;
        }
        readBoundedIncomingBody(res, {
          encoding,
          maxBytes,
          budget,
          makeSizeError: () => new PolicyError(`asset exceeds maximum size of ${maxBytes} bytes: ${url}`),
          makeBudgetError: (err) =>
            new PolicyError(err instanceof Error ? err.message : "aggregate asset memory budget exceeded"),
          makePrematureCloseError: () => new Error(`response stream closed prematurely for ${url}`),
          onCleanupHandle: (fn) => {
            cleanupBody = fn;
          },
          onDone: (err, body, bodyReserved) => {
            if (err) {
              done(err);
              return;
            }
            reservedBytes = bodyReserved ?? 0;
            const ct = res.headers["content-type"];
            const ra = res.headers["retry-after"];
            done(null, {
              status,
              contentType: Array.isArray(ct) ? (ct[0] ?? "application/octet-stream") : (ct ?? "application/octet-stream"),
              retryAfter: Array.isArray(ra) ? (ra[0] ?? null) : (ra ?? null),
              body: body!,
              reservedBytes,
            });
          },
        });
      },
    );

    const timer = setTimeout(() => {
      const err = new Error(`request timed out after ${timeoutMs} ms: ${url}`);
      err.name = "TimeoutError";
      req.destroy(err);
      activeRes?.destroy(err);
      cleanupBody?.();
      done(err);
    }, timeoutMs);

    opts.signal?.addEventListener("abort", onAbort, { once: true });
    req.on("error", (err) => done(err));
    req.end();
  });
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new PolicyError("request aborted"));
  return new Promise<void>((resolveSleep, rejectSleep) => {
    const onAbort = () => {
      clearTimeout(timer);
      rejectSleep(new PolicyError("request aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolveSleep();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Fetch through the cache. With `offline`, misses fail instead of touching the network. */
export async function cachedFetch(url: string, offline: boolean, stats: CacheStats, opts: CachedFetchOptions = {}): Promise<CacheEntry> {
  const budget = opts.budget;
  let releaseSlot = () => {};
  let transferred = false;
  const makeRelease = (bytes: number): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (budget && bytes > 0) budget.releaseBytes(bytes);
      releaseSlot();
    };
  };
  try {
    let cached: CacheEntry | null = null;
    try {
      cached = readCache(url, budget, opts.maxBytes ?? MAX_ASSET_BYTES);
    } catch (err) {
      if (err instanceof PolicyError) {
        recordStat(stats.failures, `${url} (${err.message})`);
        throw err;
      }
    }
    if (cached) {
      stats.hits++;
      const bytes = cached.body.byteLength;
      if (budget && bytes > 0) {
        try {
          budget.reserveBytes(bytes);
        } catch (err) {
          recordStat(stats.failures, `${url} (${err instanceof Error ? err.message : String(err)})`);
          throw new PolicyError(err instanceof Error ? err.message : "aggregate asset memory budget exceeded");
        }
      }
      transferred = true;
      return { ...cached, release: makeRelease(bytes) };
    }
    const missing = readNegative(url);
    if (missing) {
      recordStat(stats.failures, `${url} (HTTP ${missing.status}, cached as missing since ${missing.at})`);
      transferred = true;
      return { status: missing.status, contentType: "text/plain", body: Buffer.alloc(0), release: makeRelease(0) };
    }
    if (offline) {
      recordStat(stats.failures, url);
      throw new Error(`offline and not cached: ${url}`);
    }
    // Acquire a network concurrency slot only after cache, negative-cache, and offline checks so
    // cached responses are never blocked by an active or saturated network fetch queue.
    if (budget) {
      releaseSlot = await budget.acquireSlot(opts.signal);
      try {
        budget.recordRequest();
      } catch (err) {
        const msg = err instanceof Error ? err.message : "session asset fetch request limit exceeded";
        recordStat(stats.failures, `${url} (${msg})`);
        throw new PolicyError(msg);
      }
    }
    stats.misses++;
    let lastError: unknown;
    const diskQuota = opts.maxDiskCacheBytes ?? MAX_DISK_CACHE_BYTES;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetchPinnedAsset(url, opts);
        if (budget && res.body.byteLength > 0) {
          try {
            budget.recordTotalBytes(res.body.byteLength);
          } catch (err) {
            if (res.reservedBytes > 0) budget.releaseBytes(res.reservedBytes);
            const msg = err instanceof Error ? err.message : "session asset fetch byte limit exceeded";
            recordStat(stats.failures, `${url} (${msg})`);
            throw new PolicyError(msg);
          }
        }
        if (res.status >= 200 && res.status < 300) {
          const entry: CacheEntry = {
            status: res.status,
            contentType: res.contentType,
            body: res.body,
            release: makeRelease(res.reservedBytes),
          };
          try {
            writeCache(url, entry, diskQuota);
          } catch (error) {
            recordStat(stats.cacheWarnings, `${url}: ${error instanceof Error ? error.message : String(error)}`);
          }
          transferred = true;
          return entry;
        }
        if (res.status === 429 || res.status >= 500) {
          if (budget && res.reservedBytes > 0) budget.releaseBytes(res.reservedBytes);
          lastError = new Error(`HTTP ${res.status} for ${url}`);
          if (attempt < 2) {
            const retryAfter = res.retryAfter;
            const retryAfterSeconds = retryAfter === null ? NaN : Number(retryAfter);
            const retryAfterDate = retryAfter === null || Number.isFinite(retryAfterSeconds) ? NaN : Date.parse(retryAfter);
            const delayMs = Math.min(
              Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0
                ? retryAfterSeconds * 1000
                : Number.isFinite(retryAfterDate) && retryAfterDate > Date.now()
                  ? retryAfterDate - Date.now()
                  : 500 * (attempt + 1),
              5000,
            );
            await sleepAbortable(delayMs, opts.signal);
          }
          continue;
        }
        recordStat(stats.failures, `${url} (HTTP ${res.status})`);
        if ((res.status === 404 || res.status === 410) && (!budget || budget.tryRecordNegativeWrite())) {
          try {
            writeNegative(url, res.status, diskQuota);
          } catch {
            /* best effort */
          }
        }
        transferred = true;
        return {
          status: res.status,
          contentType: res.contentType,
          body: res.body,
          release: makeRelease(res.reservedBytes),
        };
      } catch (error) {
        if (error instanceof PolicyError) {
          recordStat(stats.failures, `${url} (${error.message})`);
          throw error;
        }
        lastError = error;
        if (attempt < 2) await sleepAbortable(500 * (attempt + 1), opts.signal);
      }
    }
    recordStat(stats.failures, url);
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  } finally {
    if (!transferred) releaseSlot();
  }
}

/**
 * Hosts the bank presets and Strudel's soundfont/sample loaders fetch from.
 * `compose` runs model-written code, so its render host only reaches these
 * (plus origins the user named with --samples); see urlPolicy().
 */
export const TRUSTED_ASSET_HOSTS = ["raw.githubusercontent.com", "felixroos.github.io", "shabda.ndre.gr", "codeberg.org"];

/** Hostname a sample source fetches from (github: shorthands go to raw.githubusercontent.com). */
export function sourceHost(source: string): string | null {
  const raw = source.replace(/^alias:/, "");
  if (raw.startsWith("github:")) return "raw.githubusercontent.com";
  return URL.parse(raw)?.hostname.toLowerCase() ?? null;
}

/** Normalized origin (scheme + host + port) a sample source fetches from, or null. */
export function sourceOrigin(source: string): string | null {
  const raw = source.replace(/^alias:/, "");
  if (raw.startsWith("github:")) return "https://raw.githubusercontent.com";
  const u = URL.parse(raw);
  if (!u || (u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return null;
  return u.origin.toLowerCase();
}

/** Plain-HTTP origins explicitly opted in via --samples/--bank (for render-page CSP). */
export function userHttpOrigins(userSources: string[] = []): string[] {
  return [...new Set(userSources.map(sourceOrigin).filter((o): o is string => Boolean(o && o.startsWith("http://"))))];
}

/**
 * Origins explicitly passed via --samples/--bank that target an internal/LAN/loopback
 * host or IP literal (e.g. `http://127.0.0.1:8080`, `http://192.168.1.20:8000`, `*.local`).
 * Public domain names (even custom ones passed via --samples) are never exempted from
 * DNS-pinned `isInternalIp()` SSRF checks, preventing DNS rebinding to loopback/metadata IPs.
 */
export function userInternalOrigins(userSources: string[] = []): Set<string> {
  const out = new Set<string>();
  for (const source of userSources) {
    const origin = sourceOrigin(source);
    if (!origin) continue;
    const host = URL.parse(origin)?.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "") ?? "";
    if (!TRUSTED_ASSET_HOSTS.includes(host) && isInternalHost(host)) out.add(origin);
  }
  return out;
}

/**
 * URL policy for a render host that runs untrusted (model-written) code:
 * https only, to TRUSTED_ASSET_HOSTS or an exact origin the user passed via --samples.
 * Returns why a URL is blocked, or null when it may be fetched.
 */
export function urlPolicy(userSources: string[] = []): (url: string) => string | null {
  const userOrigins = new Set(userSources.map(sourceOrigin).filter((o): o is string => Boolean(o)));
  return (url) => {
    const u = URL.parse(url);
    if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) return "not an http(s) URL";
    if (u.username || u.password) return "asset URLs must not contain embedded credentials";
    if (userOrigins.has(u.origin.toLowerCase())) return null;
    if (u.protocol !== "https:") return "only https asset URLs are allowed for generated code";
    const host = u.hostname.toLowerCase().replace(/\.+$/, "");
    if (isInternalHost(host)) return "internal and IP-literal hosts are blocked for generated code";
    if (!TRUSTED_ASSET_HOSTS.includes(host)) return `host ${host} is not a known sample host; pass it with --samples to allow it`;
    return null;
  };
}

/**
 * Default SSRF-safe URL policy for `render`, `check` and `sounds`:
 * blocks non-https schemes and internal/loopback/IP-literal hosts unless the
 * user explicitly passed that exact origin via --samples/--bank.
 */
export function renderUrlPolicy(userSources: string[] = []): (url: string) => string | null {
  const userOrigins = new Set(userSources.map(sourceOrigin).filter((o): o is string => Boolean(o)));
  return (url) => {
    const u = URL.parse(url);
    if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) return "not an http(s) URL";
    if (u.username || u.password) return "asset URLs must not contain embedded credentials";
    if (userOrigins.has(u.origin.toLowerCase())) return null;
    if (u.protocol !== "https:") return "only https asset URLs are allowed (pass --samples to allow an http origin)";
    const host = u.hostname.toLowerCase().replace(/\.+$/, "");
    if (isInternalHost(host)) return "internal and IP-literal hosts are blocked (pass --samples to allow a local sample server)";
    return null;
  };
}

const DIRECTIVE_SAMPLES_RE = /^[ \t]*\/\/[ \t]*@samples[ \t]+(.+)$/gm;
const DIRECTIVE_BANK_TOKEN_RE = /[^,\s]+/g;
export const MAX_DIRECTIVE_BANKS = 64;

/** Banks named by `// @samples a,b` directive comments in Strudel code. */
export function directiveBanks(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(DIRECTIVE_SAMPLES_RE)) {
    DIRECTIVE_BANK_TOKEN_RE.lastIndex = 0;
    let tok: RegExpExecArray | null;
    while (out.length < MAX_DIRECTIVE_BANKS && (tok = DIRECTIVE_BANK_TOKEN_RE.exec(m[1])) !== null) {
      out.push(tok[0]);
    }
    if (out.length >= MAX_DIRECTIVE_BANKS) break;
  }
  return out;
}

/** Strip `// @samples ...` directive lines so model-written code cannot inject arbitrary sample URLs. */
export function stripDirectiveBanks(code: string): string {
  return code.replace(/^[ \t]*\/\/[ \t]*@samples[ \t]+[^\r\n\u2028\u2029]*(?:\r?\n|[\u2028\u2029]|$)/gm, "");
}
