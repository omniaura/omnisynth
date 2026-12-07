/**
 * Sample-bank presets and the on-disk asset cache used by headless renders.
 * Every HTTP(S) request the render page makes (sample maps, sample audio,
 * General MIDI soundfont data) goes through `cachedFetch`, so a render that
 * has succeeded once re-renders offline and byte-identically.
 */
import { createHash, randomBytes } from "node:crypto";
import type { LookupAddress } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import {
  createBoundedDecompressor,
  createFetchMemoryBudget,
  isInternalHost,
  isInternalIp,
  parseResponseContentEncoding,
  type FetchMemoryBudget,
} from "../shared/net.ts";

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
            throw new Error(`invalid sample bank URL "${name.replace(/\/\/[^/@]+@/, "//[redacted]@")}": embedded credentials are not allowed`);
          }
        }
        out.push(name);
      } else throw new Error(`unknown sample bank "${name}". Presets: ${Object.keys(BANK_PRESETS).join(", ")}; or pass an https:// or github: URL`);
    }
  }
  return [...new Set(out)];
}

export function cacheDir(): string {
  return process.env.OMNISYNTH_CACHE_DIR || join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "omnisynth", "samples");
}

export interface CacheEntry {
  status: number;
  contentType: string;
  body: Buffer;
  /** Release any shared FetchMemoryBudget slot and byte reservation held for this entry (idempotent). */
  release?: () => void;
}

function keyFor(url: string): { dir: string; file: string; meta: string } {
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new PolicyError(`unsupported asset protocol: ${u.protocol}`);
  if (u.username || u.password) throw new PolicyError(`embedded credentials are not allowed in asset URL: ${u.origin}${u.pathname}`);
  const hash = createHash("sha256").update(url).digest("hex").slice(0, 32);
  const root = resolve(cacheDir());
  const hostSegment = u.hostname.toLowerCase().replace(/[^a-z0-9.-]/g, "_").replace(/\.{2,}/g, "_").replace(/^\.+|\.+$/g, "") || "_";
  const dir = resolve(root, hostSegment);
  if (!dir.startsWith(root + sep)) throw new PolicyError(`invalid cache directory for host: ${u.hostname}`);
  return { dir, file: join(dir, hash), meta: join(dir, `${hash}.json`) };
}

/** Maximum size of a cache metadata or negative-cache JSON sidecar (64 KiB). */
const MAX_CACHE_META_BYTES = 64 * 1024;

function isSafeCacheDir(dir: string): boolean {
  try {
    if (!lstatSync(dir).isDirectory()) return false;
    const realRoot = realpathSync(resolve(cacheDir()));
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

export function readCache(url: string, budget?: AssetFetchBudget): CacheEntry | null {
  const { dir, file, meta } = keyFor(url);
  if (!isSafeCacheDir(dir)) return null;
  try {
    const metaBuf = readRegularNoFollow(meta, MAX_CACHE_META_BYTES);
    if (!metaBuf) return null;
    const m = JSON.parse(metaBuf.toString("utf8")) as { status?: unknown; contentType?: unknown };
    if (!m || typeof m !== "object" || typeof m.status !== "number" || !Number.isInteger(m.status) || m.status < 100 || m.status > 599 || typeof m.contentType !== "string") {
      return null;
    }
    if (budget) {
      let fileSize = 0;
      try {
        const st = lstatSync(file);
        if (st.isSymbolicLink() || !st.isFile()) return null;
        fileSize = st.size;
      } catch {
        return null;
      }
      if (fileSize > MAX_ASSET_BYTES) return null;
      if (fileSize > 0 && budget.inFlightBytes() + fileSize > budget.maxInFlightBytes) {
        throw new PolicyError(`aggregate asset memory budget exceeded (${budget.maxInFlightBytes} bytes): ${url}`);
      }
    }
    const body = readRegularNoFollow(file, MAX_ASSET_BYTES);
    if (!body) return null;
    return { status: m.status, contentType: m.contentType, body };
  } catch (err) {
    if (err instanceof PolicyError) throw err;
    return null;
  }
}

function writeCache(url: string, entry: CacheEntry): void {
  const { dir, file, meta } = keyFor(url);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!isSafeCacheDir(dir)) throw new PolicyError("refusing to write sample cache outside cache directory");
  const suffix = `${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const tmp = `${file}.${suffix}`;
  const metaTmp = `${meta}.${suffix}`;
  try {
    writeFileSync(tmp, entry.body, { flag: "wx", mode: 0o600 });
    renameSync(tmp, file);
    writeFileSync(metaTmp, JSON.stringify({ url, status: entry.status, contentType: entry.contentType, fetchedAt: new Date().toISOString(), bytes: entry.body.length }), { flag: "wx", mode: 0o600 });
    renameSync(metaTmp, meta);
  } catch (error) {
    rmSync(tmp, { force: true });
    rmSync(metaTmp, { force: true });
    throw error;
  }
}

function writeNegative(url: string, status: number): void {
  const { dir } = keyFor(url);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!isSafeCacheDir(dir)) throw new PolicyError("refusing to write sample negative cache outside cache directory");
  const target = negativePath(url);
  const tmp = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ url, status, at: new Date().toISOString() }), { flag: "wx", mode: 0o600 });
    renameSync(tmp, target);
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
const configuredNegativeTtlMs = Number(process.env.OMNISYNTH_NEGATIVE_CACHE_SECONDS ?? 86400) * 1000;
const NEGATIVE_TTL_MS = Number.isFinite(configuredNegativeTtlMs) && configuredNegativeTtlMs >= 0
  ? configuredNegativeTtlMs
  : 86400 * 1000;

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
  /** Optional DNS lookup override (for deterministic unit tests). */
  lookup?: (hostname: string) => Promise<LookupAddress[]>;
  /** Optional HTTP/HTTPS request function override (for deterministic unit tests). */
  requestFn?: typeof httpsRequest;
}

function negativePath(url: string): string {
  const { file } = keyFor(url);
  return `${file}.missing.json`;
}

export function readNegative(url: string): { status: number; at: string } | null {
  try {
    const { dir } = keyFor(url);
    if (!isSafeCacheDir(dir)) return null;
    const raw = readRegularNoFollow(negativePath(url), MAX_CACHE_META_BYTES);
    if (!raw) return null;
    const n = JSON.parse(raw.toString("utf8")) as { status?: unknown; at?: unknown };
    if (!n || typeof n !== "object" || typeof n.status !== "number" || typeof n.at !== "string") return null;
    return Date.now() - Date.parse(n.at) < NEGATIVE_TTL_MS ? { status: n.status, at: n.at } : null;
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
  if (list.length < MAX_CACHE_STATS_ENTRIES) list.push(msg);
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
  if (!allowInternal && isInternalIp(bareHost)) {
    return Promise.reject(new PolicyError(`blocked internal IP ${bareHost} for ${url}`));
  }
  const maxBytes = opts.maxBytes ?? MAX_ASSET_BYTES;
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
    let activeDecompressor: ReturnType<typeof createBoundedDecompressor> | undefined;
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
      activeDecompressor?.destroy(err);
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
                  if (isInternalIp(addr.address)) {
                    callback(new PolicyError(`blocked resolved internal IP ${addr.address} for ${hostname}`), "", 4);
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
        const declaredLength = Number(res.headers["content-length"]);
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
          res.destroy();
          done(new PolicyError(`asset exceeds maximum size of ${maxBytes} bytes: ${url}`));
          return;
        }
        if (
          budget &&
          Number.isFinite(declaredLength) &&
          declaredLength > 0 &&
          budget.inFlightBytes() + declaredLength > budget.maxInFlightBytes
        ) {
          res.destroy();
          done(new PolicyError(`aggregate asset memory budget exceeded (${budget.maxInFlightBytes} bytes): ${url}`));
          return;
        }
        const encoding = parseResponseContentEncoding(res.headers["content-encoding"]);
        if (encoding === "unsupported") {
          res.destroy();
          done(new PolicyError(`unsupported or stacked Content-Encoding for ${url}`));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        const onOutputChunk = (chunk: Buffer) => {
          if (settled) return;
          if (total + chunk.length > maxBytes) {
            chunks.length = 0;
            res.destroy();
            activeDecompressor?.destroy();
            done(new PolicyError(`asset exceeds maximum size of ${maxBytes} bytes: ${url}`));
            return;
          }
          if (budget && chunk.length > 0) {
            try {
              budget.reserveBytes(chunk.length);
              reservedBytes += chunk.length;
            } catch (err) {
              chunks.length = 0;
              res.destroy();
              activeDecompressor?.destroy();
              done(new PolicyError(err instanceof Error ? err.message : "aggregate asset memory budget exceeded"));
              return;
            }
          }
          total += chunk.length;
          chunks.push(chunk);
        };
        const onOutputEnd = () => {
          if (settled) return;
          let body: Buffer;
          if (chunks.length === 0) {
            body = Buffer.alloc(0);
          } else if (chunks.length === 1) {
            body = chunks[0];
            chunks.length = 0;
          } else {
            // Account for the transient Buffer.concat allocation copy in the shared aggregate budget.
            if (budget && total > 0) {
              try {
                budget.reserveBytes(total);
                reservedBytes += total;
              } catch (err) {
                chunks.length = 0;
                done(new PolicyError(err instanceof Error ? err.message : "aggregate asset memory budget exceeded"));
                return;
              }
            }
            body = Buffer.concat(chunks, total);
            chunks.length = 0;
            if (budget && total > 0) {
              budget.releaseBytes(total);
              reservedBytes -= total;
            }
          }
          const ct = res.headers["content-type"];
          const ra = res.headers["retry-after"];
          done(null, {
            status,
            contentType: Array.isArray(ct) ? (ct[0] ?? "application/octet-stream") : (ct ?? "application/octet-stream"),
            retryAfter: Array.isArray(ra) ? (ra[0] ?? null) : (ra ?? null),
            body,
            reservedBytes,
          });
        };

        if (encoding === "identity") {
          res.on("data", onOutputChunk);
          res.on("end", onOutputEnd);
          res.on("error", (err) => done(err));
        } else {
          const decompressor = createBoundedDecompressor(encoding, maxBytes);
          activeDecompressor = decompressor;
          let wireTotal = 0;
          let resEnded = false;
          decompressor.on("data", onOutputChunk);
          decompressor.on("end", onOutputEnd);
          decompressor.on("error", (err: NodeJS.ErrnoException) => {
            chunks.length = 0;
            res.destroy();
            if (err?.code === "ERR_BUFFER_TOO_LARGE") {
              done(new PolicyError(`asset exceeds maximum size of ${maxBytes} bytes: ${url}`));
            } else {
              done(err);
            }
          });
          res.on("data", (wireChunk: Buffer) => {
            if (settled) return;
            wireTotal += wireChunk.length;
            if (wireTotal > maxBytes) {
              chunks.length = 0;
              res.destroy();
              decompressor.destroy();
              done(new PolicyError(`asset exceeds maximum size of ${maxBytes} bytes: ${url}`));
              return;
            }
            if (!decompressor.write(wireChunk) && typeof res.pause === "function") {
              res.pause();
              decompressor.once("drain", () => {
                if (!settled && typeof res.resume === "function") res.resume();
              });
            }
          });
          res.on("end", () => {
            resEnded = true;
            if (!settled) decompressor.end();
          });
          res.on("close", () => {
            if (!resEnded && !settled) {
              chunks.length = 0;
              decompressor.destroy();
              done(new Error(`response stream closed prematurely for ${url}`));
            }
          });
          res.on("error", (err) => {
            chunks.length = 0;
            decompressor.destroy();
            done(err);
          });
        }
      },
    );

    const timer = setTimeout(() => {
      const err = new Error(`request timed out after ${timeoutMs} ms: ${url}`);
      err.name = "TimeoutError";
      req.destroy(err);
      activeRes?.destroy(err);
      activeDecompressor?.destroy(err);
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
      cached = readCache(url, budget);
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
    if (budget) releaseSlot = await budget.acquireSlot(opts.signal);
    stats.misses++;
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetchPinnedAsset(url, opts);
        if (res.status >= 200 && res.status < 300) {
          const entry: CacheEntry = {
            status: res.status,
            contentType: res.contentType,
            body: res.body,
            release: makeRelease(res.reservedBytes),
          };
          try {
            writeCache(url, entry);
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
        if (res.status === 404 || res.status === 410) {
          try {
            writeNegative(url, res.status);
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
 * Origins explicitly passed via --samples/--bank that may resolve to internal/LAN IPs.
 * Known public preset hosts (TRUSTED_ASSET_HOSTS) are never exempted from DNS IP checks.
 */
export function userInternalOrigins(userSources: string[] = []): Set<string> {
  const out = new Set<string>();
  for (const source of userSources) {
    const origin = sourceOrigin(source);
    if (!origin) continue;
    const host = URL.parse(origin)?.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "") ?? "";
    if (!TRUSTED_ASSET_HOSTS.includes(host)) out.add(origin);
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

/** Banks named by `// @samples a,b` directive comments in Strudel code. */
export function directiveBanks(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/^\s*\/\/\s*@samples[ \t]+(.+)$/gm)) out.push(...m[1].split(/[,\s]+/).filter(Boolean));
  return out;
}
