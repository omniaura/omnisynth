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

interface CacheEntry {
  status: number;
  contentType: string;
  body: Buffer;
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

export function readCache(url: string): CacheEntry | null {
  const { dir, file, meta } = keyFor(url);
  if (!isSafeCacheDir(dir)) return null;
  try {
    const metaBuf = readRegularNoFollow(meta, MAX_CACHE_META_BYTES);
    if (!metaBuf) return null;
    const m = JSON.parse(metaBuf.toString("utf8")) as { status?: unknown; contentType?: unknown };
    if (!m || typeof m !== "object" || typeof m.status !== "number" || !Number.isInteger(m.status) || m.status < 100 || m.status > 599 || typeof m.contentType !== "string") {
      return null;
    }
    const body = readRegularNoFollow(file, MAX_ASSET_BYTES);
    if (!body) return null;
    return { status: m.status, contentType: m.contentType, body };
  } catch {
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
  /** Optional DNS lookup override (for deterministic unit tests). */
  lookup?: (hostname: string) => Promise<LookupAddress[]>;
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
}

/**
 * Fetch one HTTP(S) asset with DNS IP validation pinned into the socket lookup
 * (blocking DNS rebinding to loopback/private/link-local/IPv6-mapped IPv4),
 * zero redirect following, and a strict byte cap on the response body.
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
  const resolveAddresses = opts.lookup ?? ((hostname: string) => dnsLookup(hostname, { all: true, verbatim: true }));
  const isHttps = u.protocol === "https:";
  const requestFn = isHttps ? httpsRequest : httpRequest;

  return new Promise<HttpFetchResult>((resolveReq, rejectReq) => {
    let settled = false;
    let activeRes: IncomingMessage | undefined;
    const done = (err: Error | null, value?: HttpFetchResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) rejectReq(err);
      else resolveReq(value!);
    };

    const req = requestFn(
      u,
      {
        method: "GET",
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
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            chunks.length = 0;
            res.destroy();
            done(new PolicyError(`asset exceeds maximum size of ${maxBytes} bytes: ${url}`));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const ct = res.headers["content-type"];
          const ra = res.headers["retry-after"];
          done(null, {
            status,
            contentType: Array.isArray(ct) ? (ct[0] ?? "application/octet-stream") : (ct ?? "application/octet-stream"),
            retryAfter: Array.isArray(ra) ? (ra[0] ?? null) : (ra ?? null),
            body: Buffer.concat(chunks, total),
          });
        });
        res.on("error", (err) => done(err));
      },
    );

    const timer = setTimeout(() => {
      const err = new Error(`request timed out after ${timeoutMs} ms: ${url}`);
      err.name = "TimeoutError";
      req.destroy(err);
      activeRes?.destroy(err);
      done(err);
    }, timeoutMs);

    req.on("error", (err) => done(err));
    req.end();
  });
}

/** Fetch through the cache. With `offline`, misses fail instead of touching the network. */
export async function cachedFetch(url: string, offline: boolean, stats: CacheStats, opts: CachedFetchOptions = {}): Promise<CacheEntry> {
  const cached = readCache(url);
  if (cached) {
    stats.hits++;
    return cached;
  }
  const missing = readNegative(url);
  if (missing) {
    stats.failures.push(`${url} (HTTP ${missing.status}, cached as missing since ${missing.at})`);
    return { status: missing.status, contentType: "text/plain", body: Buffer.alloc(0) };
  }
  if (offline) {
    stats.failures.push(url);
    throw new Error(`offline and not cached: ${url}`);
  }
  stats.misses++;
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetchPinnedAsset(url, opts);
      const entry = { status: res.status, contentType: res.contentType, body: res.body };
      if (res.status >= 200 && res.status < 300) {
        try {
          writeCache(url, entry);
        } catch (error) {
          stats.cacheWarnings.push(`${url}: ${error instanceof Error ? error.message : String(error)}`);
        }
      } else if (res.status === 429 || res.status >= 500) {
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
          await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
        }
        continue;
      } else {
        stats.failures.push(`${url} (HTTP ${res.status})`);
        if (res.status === 404 || res.status === 410) {
          try {
            writeNegative(url, res.status);
          } catch {
            /* best effort */
          }
        }
      }
      return entry;
    } catch (error) {
      if (error instanceof PolicyError) {
        stats.failures.push(`${url} (${error.message})`);
        throw error;
      }
      lastError = error;
      if (attempt < 2) await new Promise<void>((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  stats.failures.push(url);
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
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

function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums as [number, number, number, number];
}

function isInternalIpv4([a, b, c]: [number, number, number, number]): boolean {
  if (a === 0) return true; // 0.0.0.0/8 ("this" network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (RFC 6598 CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIpv6Words(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  const lastColon = s.lastIndexOf(":");
  if (lastColon >= 0 && s.slice(lastColon + 1).includes(".")) {
    const v4 = parseIpv4(s.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    s = `${s.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parsePart = (part: string) => (part ? part.split(":").map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)) : []);
  const left = parsePart(halves[0]);
  const right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (left.some(Number.isNaN) || right.some(Number.isNaN)) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/** True when an IPv4 or IPv6 literal is loopback, private, link-local, unique-local, multicast or reserved (including IPv4-mapped/NAT64/6to4 IPv6). */
export function isInternalIp(raw: string): boolean {
  const ip = raw.trim().replace(/^\[|\]$/g, "");
  const bare = ip.includes("%") ? ip.slice(0, ip.indexOf("%")) : ip;
  const kind = isIP(bare);
  if (kind === 4) {
    const v4 = parseIpv4(bare);
    return !v4 || isInternalIpv4(v4);
  }
  if (kind === 6) {
    const w = parseIpv6Words(ip);
    if (!w) return true;
    if (w.every((x) => x === 0)) return true; // ::
    if (w.slice(0, 7).every((x) => x === 0) && w[7] === 1) return true; // ::1
    const v4From = (hi: number, lo: number): [number, number, number, number] => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
    // IPv4-mapped (::ffff:0:0/96), IPv4-translated (::ffff:0:0:0/96), IPv4-compatible (::/96)
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && ((w[4] === 0 && (w[5] === 0xffff || w[5] === 0)) || (w[4] === 0xffff && w[5] === 0))) {
      return isInternalIpv4(v4From(w[6], w[7]));
    }
    // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48)
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) return isInternalIpv4(v4From(w[6], w[7]));
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0x0001) return true;
    // 6to4 (2002::/16)
    if (w[0] === 0x2002) return isInternalIpv4(v4From(w[1], w[2]));
    // Teredo (2001::/32), Discard (100::/64), Benchmarking (2001:2::/48), Documentation (2001:db8::/32)
    if (w[0] === 0x2001 && (w[1] === 0x0000 || w[1] === 0x0db8 || (w[1] === 0x0002 && w[2] === 0))) return true;
    if (w[0] === 0x0100 && w[1] === 0 && w[2] === 0 && w[3] === 0) return true;
    // Unique local (fc00::/7), link-local (fe80::/10), deprecated site-local (fec0::/10), multicast (ff00::/8)
    if ((w[0] & 0xfe00) === 0xfc00 || (w[0] & 0xffc0) === 0xfe80 || (w[0] & 0xffc0) === 0xfec0 || (w[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  return false;
}

/** Loopback, private, link-local, unique-local, `.local`/`.internal` names (with or without trailing dots) and every IP literal. */
export function isInternalHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".home.arpa") || !h.includes(".")) return true;
  if (isIP(h.includes("%") ? h.slice(0, h.indexOf("%")) : h) !== 0) return true;
  return /^(?:0x[\da-f]+|\d+)(?:\.(?:0x[\da-f]+|\d+))*$/i.test(h) || h.includes(":");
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
