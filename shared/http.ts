/**
 * Shared HTTP validation and bounded response-reading helpers.
 * Runtime-agnostic (works in Electron main, Node CLI, and browser).
 */

export const DEFAULT_MAX_HTTP_RESPONSE_BYTES = 16 * 1024 * 1024;
export const DEFAULT_DITTO_API_ORIGIN = "https://api.heyditto.ai";
export const DEFAULT_DITTO_ROUTER_ORIGIN = "https://router.heyditto.ai";

/**
 * Validate a service base URL: https anywhere, or http only on loopback
 * (localhost / 127.0.0.1 / [::1]), with no embedded credentials, query, or fragment.
 */
export function validateServiceBaseUrl(raw: unknown, label = "base URL"): string {
  if (typeof raw !== "string" || !raw.trim()) throw new Error(`${label} is required`);
  const u = URL.parse(raw.trim());
  if (!u) throw new Error(`${label} is not a valid URL`);
  if (u.username || u.password) throw new Error(`${label} must not contain embedded credentials`);
  if (u.search || u.hash || u.href.includes("?") || u.href.includes("#")) {
    throw new Error(`${label} must not contain query parameters or fragments`);
  }
  const host = u.hostname.toLowerCase();
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) {
    throw new Error(`${label} must use https:// (or http:// on localhost/127.0.0.1/[::1])`);
  }
  return u.href.replace(/\/+$/, "");
}

/** Return true iff `raw` is a valid credential-free http(s) URL targeting a loopback host. */
export function isLoopbackServiceUrl(raw: unknown): boolean {
  if (typeof raw !== "string" || !raw.trim()) return false;
  const u = URL.parse(raw.trim());
  if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) return false;
  if (u.username || u.password || u.search || u.hash || u.href.includes("?") || u.href.includes("#")) return false;
  const host = u.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

const MAX_PATH_SEGMENT_CHARS = 256;

/**
 * Validate an API path segment (such as an endpoint or key ID) before URL interpolation.
 * Rejects RFC 3986 dot segments (`"."` / `".."`), which `encodeURIComponent` leaves unescaped
 * and `fetch()` normalizes upward (e.g. `DELETE .../keys/..` -> `DELETE .../endpoints/<id>`),
 * as well as path separators, percent escapes, query/fragment delimiters, whitespace, and control chars.
 */
export function assertSafePathSegment(raw: unknown, label = "identifier"): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_PATH_SEGMENT_CHARS) {
    throw new Error(`Invalid ${label}`);
  }
  if (raw !== raw.trim() || raw === "." || raw === "..") {
    throw new Error(`Invalid ${label}`);
  }
  if (/[\/\\?#%\s\u0000-\u001f\u007f-\u009f]/.test(raw)) {
    throw new Error(`Invalid ${label}`);
  }
  return raw;
}

function isDittoHostedDomain(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "heyditto.ai" || h.endsWith(".heyditto.ai");
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
}

/**
 * Validate that a Ditto management API base/origin and a target Ditto Router base/origin
 * belong to a matching trust boundary before minting, reusing, or transmitting endpoint keys:
 * - Default production API (`https://api.heyditto.ai`) pairs ONLY with default production Router (`https://router.heyditto.ai`).
 * - Non-default `https://*.heyditto.ai` API (default port) pairs ONLY with a non-default `https://*.heyditto.ai` Router (default port).
 * - Loopback `http://` API pairs ONLY with a loopback `http://` Router; loopback `https://` pairs ONLY with loopback `https://`.
 * - Self-hosted/custom non-`heyditto.ai` `https://` API pairs ONLY with the exact same `https://` origin.
 */
export function assertMatchingDittoOrigins(issuingApiBase: string, targetRouterBase: string): void {
  const api = URL.parse(issuingApiBase);
  const router = URL.parse(targetRouterBase);
  if (!api || !router) {
    throw new Error("Invalid Ditto API or Router base URL.");
  }
  const apiOrigin = api.origin;
  const routerOrigin = router.origin;
  const apiBase = api.href.replace(/\/+$/, "");
  const routerBase = router.href.replace(/\/+$/, "");
  if (apiOrigin === DEFAULT_DITTO_API_ORIGIN) {
    if (apiBase !== DEFAULT_DITTO_API_ORIGIN || routerBase !== DEFAULT_DITTO_ROUTER_ORIGIN) {
      throw new Error(
        "Refusing to use or mint a default Ditto API endpoint key for a non-default DITTO_ROUTER_BASE. Set matching DITTO_API_BASE or OMNISYNTH_DITTO_KEY.",
      );
    }
    return;
  }
  if (routerOrigin === DEFAULT_DITTO_ROUTER_ORIGIN) {
    throw new Error(
      "Refusing to mint an endpoint key on a non-default DITTO_API_BASE without a matching DITTO_ROUTER_BASE.",
    );
  }
  const apiIsLoopback = isLoopbackHost(api.hostname);
  const routerIsLoopback = isLoopbackHost(router.hostname);
  if (api.protocol === "http:") {
    if (apiIsLoopback && router.protocol === "http:" && routerIsLoopback) return;
    throw new Error(
      "Refusing to pair a loopback HTTP Ditto API with a non-loopback or mismatched DITTO_ROUTER_BASE.",
    );
  }
  if (api.protocol === "https:") {
    if (router.protocol !== "https:") {
      throw new Error(
        "Refusing to mint an endpoint key on an HTTPS Ditto API for a non-HTTPS DITTO_ROUTER_BASE.",
      );
    }
    if (isDittoHostedDomain(api.hostname) && api.port === "") {
      if (isDittoHostedDomain(router.hostname) && router.port === "") return;
      throw new Error(
        "Refusing to mint an endpoint key on a heyditto.ai API for a non-heyditto.ai DITTO_ROUTER_BASE.",
      );
    }
    if (apiIsLoopback) {
      if (routerIsLoopback) return;
      throw new Error(
        "Refusing to pair a loopback HTTPS Ditto API with a non-loopback DITTO_ROUTER_BASE.",
      );
    }
    if (routerOrigin === apiOrigin) return;
    throw new Error(
      "Refusing to mint an endpoint key on a custom Ditto API host for a mismatched DITTO_ROUTER_BASE origin.",
    );
  }
  throw new Error("Unsupported Ditto API or Router URL scheme.");
}

/** Validate a Ditto device-login verification URL before surfacing it to UI or shell.openExternal. */
export function validateDeviceVerificationUrl(raw: unknown, apiBase: string): string {
  if (typeof raw !== "string" || !raw.trim()) throw new Error("device login returned an empty verification URL");
  const u = URL.parse(raw.trim());
  if (!u) throw new Error("device login returned an invalid verification URL");
  if (u.username || u.password) throw new Error("device login verification URL must not contain embedded credentials");
  const api = URL.parse(apiBase);
  if (!api) throw new Error("device login API base URL is invalid");
  const host = u.hostname.toLowerCase();
  const apiHost = api.hostname.toLowerCase();
  const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  const apiIsLoopback = apiHost === "localhost" || apiHost === "127.0.0.1" || apiHost === "[::1]";
  if (api.protocol === "https:") {
    if (u.protocol !== "https:") throw new Error("device login verification URL must use https://");
    if (isDittoHostedDomain(apiHost)) {
      if (isDittoHostedDomain(host) && u.port === "") return u.href;
      throw new Error("device login verification URL must be hosted on heyditto.ai");
    }
    if (u.origin === api.origin) return u.href;
    throw new Error("device login verification URL must match the configured API origin");
  }
  if (api.protocol === "http:" && apiIsLoopback && u.protocol === "http:" && isLoopback) return u.href;
  throw new Error("device login verification URL must use https://");
}

/** Validate an optional Ditto external link (e.g. router `top_up_url`) against the same host allowlist; returns undefined if absent or untrusted. */
export function validateDittoExternalUrl(raw: unknown, apiBase: string): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    return validateDeviceVerificationUrl(raw, apiBase);
  } catch {
    return undefined;
  }
}

/** Read an HTTP response body as UTF-8 text while enforcing a hard byte limit. */
export async function readBoundedResponseText(res: Response, maxBytes = DEFAULT_MAX_HTTP_RESPONSE_BYTES): Promise<string> {
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : DEFAULT_MAX_HTTP_RESPONSE_BYTES;
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    try {
      await res.body?.cancel();
    } catch {
      /* ignore */
    }
    throw new Error(`HTTP response exceeded maximum size of ${limit} bytes`);
  }
  if (!res.body) {
    const text = await res.text();
    if (new TextEncoder().encode(text).byteLength > limit) {
      throw new Error(`HTTP response exceeded maximum size of ${limit} bytes`);
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new Error(`HTTP response exceeded maximum size of ${limit} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(merged);
}

/** Read and JSON-parse an HTTP response body while enforcing a hard byte limit. */
export async function readBoundedResponseJson<T = unknown>(res: Response, maxBytes = DEFAULT_MAX_HTTP_RESPONSE_BYTES): Promise<T> {
  const text = await readBoundedResponseText(res, maxBytes);
  return JSON.parse(text) as T;
}
