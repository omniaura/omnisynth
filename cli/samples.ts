/**
 * Sample-bank presets and the on-disk asset cache used by headless renders.
 * Every HTTP(S) request the render page makes (sample maps, sample audio,
 * General MIDI soundfont data) goes through `cachedFetch`, so a render that
 * has succeeded once re-renders offline and byte-identically.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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
      const preset = BANK_PRESETS[name];
      if (preset) out.push(...preset.sources);
      else if (/^(https?:|github:|alias:)/.test(name)) out.push(name);
      else throw new Error(`unknown sample bank "${name}". Presets: ${Object.keys(BANK_PRESETS).join(", ")}; or pass an https:// or github: URL`);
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
  const hash = createHash("sha256").update(url).digest("hex").slice(0, 32);
  const dir = join(cacheDir(), u.hostname.replace(/[^a-z0-9.-]/gi, "_"));
  return { dir, file: join(dir, hash), meta: join(dir, `${hash}.json`) };
}

export function readCache(url: string): CacheEntry | null {
  const { file, meta } = keyFor(url);
  if (!existsSync(file) || !existsSync(meta)) return null;
  try {
    const m = JSON.parse(readFileSync(meta, "utf8")) as { status: number; contentType: string };
    return { status: m.status, contentType: m.contentType, body: readFileSync(file) };
  } catch {
    return null;
  }
}

function writeCache(url: string, entry: CacheEntry): void {
  const { dir, file, meta } = keyFor(url);
  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, entry.body);
  renameSync(tmp, file);
  const metaTmp = `${meta}.${process.pid}.tmp`;
  writeFileSync(metaTmp, JSON.stringify({ url, status: entry.status, contentType: entry.contentType, fetchedAt: new Date().toISOString(), bytes: entry.body.length }));
  renameSync(metaTmp, meta);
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

function negativePath(url: string): string {
  const { file } = keyFor(url);
  return `${file}.missing.json`;
}

export function readNegative(url: string): { status: number; at: string } | null {
  try {
    const n = JSON.parse(readFileSync(negativePath(url), "utf8")) as { status: number; at: string };
    return Date.now() - Date.parse(n.at) < NEGATIVE_TTL_MS ? n : null;
  } catch {
    return null;
  }
}

/** Fetch through the cache. With `offline`, misses fail instead of touching the network. */
export async function cachedFetch(url: string, offline: boolean, stats: CacheStats): Promise<CacheEntry> {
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
      const res = await fetch(url, { signal: AbortSignal.timeout(30000), redirect: "error", headers: { "User-Agent": "omnisynth-cli" } });
      const body = Buffer.from(await res.arrayBuffer());
      const entry = { status: res.status, contentType: res.headers.get("content-type") ?? "application/octet-stream", body };
      if (res.ok) {
        try {
          writeCache(url, entry);
        } catch (error) {
          stats.cacheWarnings.push(`${url}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      else if (res.status === 429 || res.status >= 500) {
        lastError = new Error(`HTTP ${res.status} for ${url}`);
        if (attempt < 2) {
          const retryAfter = res.headers.get("retry-after");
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
            const { dir } = keyFor(url);
            mkdirSync(dir, { recursive: true });
            writeFileSync(negativePath(url), JSON.stringify({ url, status: res.status, at: new Date().toISOString() }));
          } catch {
            /* best effort */
          }
        }
      }
      return entry;
    } catch (error) {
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
 * (plus hosts the user named with --samples); see urlPolicy().
 */
export const TRUSTED_ASSET_HOSTS = ["raw.githubusercontent.com", "felixroos.github.io", "shabda.ndre.gr", "codeberg.org"];

/** Hostname a sample source fetches from (github: shorthands go to raw.githubusercontent.com). */
export function sourceHost(source: string): string | null {
  const raw = source.replace(/^alias:/, "");
  if (raw.startsWith("github:")) return "raw.githubusercontent.com";
  return URL.parse(raw)?.hostname.toLowerCase() ?? null;
}

/** Loopback, private, link-local, unique-local, `.local`/`.internal` names and every IP literal. */
export function isInternalHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || !h.includes(".")) return true;
  return /^[\d.]+$/.test(h) || h.includes(":");
}

/**
 * URL policy for a render host that runs untrusted (model-written) code:
 * https only, to TRUSTED_ASSET_HOSTS or a host the user passed via --samples.
 * Returns why a URL is blocked, or null when it may be fetched.
 */
export function urlPolicy(userSources: string[] = []): (url: string) => string | null {
  const userHosts = new Set(userSources.map(sourceHost).filter((h): h is string => Boolean(h)));
  return (url) => {
    const u = URL.parse(url);
    if (!u) return "not a URL";
    const host = u.hostname.toLowerCase();
    if (userHosts.has(host)) return null;
    if (u.protocol !== "https:") return "only https asset URLs are allowed for generated code";
    if (isInternalHost(host)) return "internal and IP-literal hosts are blocked for generated code";
    if (!TRUSTED_ASSET_HOSTS.includes(host)) return `host ${host} is not a known sample host; pass it with --samples to allow it`;
    return null;
  };
}

/** Banks named by `// @samples a,b` directive comments in Strudel code. */
export function directiveBanks(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/^\s*\/\/\s*@samples[ \t]+(.+)$/gm)) out.push(...m[1].split(/[,\s]+/).filter(Boolean));
  return out;
}
