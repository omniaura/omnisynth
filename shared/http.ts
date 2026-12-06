/**
 * Shared HTTP validation and bounded response-reading helpers.
 * Runtime-agnostic (works in Electron main, Node CLI, and browser).
 */

export const DEFAULT_MAX_HTTP_RESPONSE_BYTES = 16 * 1024 * 1024;

/**
 * Validate a service base URL: https anywhere, or http only on loopback
 * (localhost / 127.0.0.1 / [::1]), with no embedded credentials, query, or fragment.
 */
export function validateServiceBaseUrl(raw: unknown, label = "base URL"): string {
  if (typeof raw !== "string" || !raw.trim()) throw new Error(`${label} is required`);
  const u = URL.parse(raw.trim());
  if (!u) throw new Error(`${label} is not a valid URL`);
  if (u.username || u.password) throw new Error(`${label} must not contain embedded credentials`);
  if (u.search || u.hash) throw new Error(`${label} must not contain query parameters or fragments`);
  const host = u.hostname.toLowerCase();
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) {
    throw new Error(`${label} must use https:// (or http:// on localhost/127.0.0.1/[::1])`);
  }
  return u.href.replace(/\/+$/, "");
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
