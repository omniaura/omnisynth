/**
 * Redact API keys, bearer tokens, and common credential patterns from error
 * messages before they reach stderr, logs, IPC replies, or UI toasts.
 * Pure JS (no Node built-ins) so it works identically in CLI, Electron main,
 * and renderer code.
 */
export function redactSecrets(text: string, ...keys: Array<string | undefined>): string {
  let out = text;
  for (const key of keys) {
    if (!key) continue;
    const trimmed = key.trim();
    if (trimmed.length < 4 || trimmed === "ollama") continue;
    out = out.split(trimmed).join("[redacted]");
  }
  return out
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]")
    .replace(
      /(["']?)\b(x-goog-api-key|x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|api[-_]?secret)\1\s*([:=])\s*(["']?)[A-Za-z0-9._~+/=-]{8,}\4/gi,
      "$1$2$1$3 $4[redacted]$4",
    )
    .replace(/(https?:\/\/)([^/\s@"'<>]+):([^/\s@"'<>]+)@/gi, "$1[redacted]@")
    .replace(/([?&](?:api[-_]?key|access_token|refresh_token|auth_token|token|client_secret|secret)=)[^&#\s"'<>]{8,}/gi, "$1[redacted]")
    // For bare `key=` query params, avoid corrupting musical keys like `?key=Am` or `?key=F-sharp-minor`:
    // redact only credential-shaped values (known key prefixes, >=8 chars containing a digit, or >=24 unbroken token chars, including percent escapes).
    .replace(
      /([?&]key=)(?:AIza[0-9A-Za-z_-]{16,}|(?=[A-Za-z0-9._~+/=%-]*\d)[A-Za-z0-9._~+/=%-]{8,}|[A-Za-z0-9+/=%]{24,})/g,
      "$1[redacted]",
    )
    .replace(/\b(?:ditto|sk|or|dk|ek|rk|pk)[-_][A-Za-z0-9_-]{12,}\b/g, "[redacted]")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[redacted]")
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, "[redacted]")
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[redacted]");
}

const SECRET_OBJECT_KEY_RE =
  /^(?:x[-_]?goog[-_]?api[-_]?key|x[-_]?api[-_]?key|api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|id[-_]?token|client[-_]?secret|api[-_]?secret|secret[-_]?key|private[-_]?key|authorization|password|passwd|secret|token)$/i;

/**
 * Recursively redact all string values and secret-named object keys inside a
 * JSON-like payload (arrays and plain objects) while guarding against cycles
 * and excessive nesting depth.
 */
export function redactSecretsDeep<T>(value: T, ...keys: Array<string | undefined>): T {
  const MAX_DEPTH = 32;
  const seen = new WeakSet<object>();
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") return redactSecrets(v, ...keys);
    if (v === null || typeof v !== "object") return v;
    if (depth >= MAX_DEPTH) return "[truncated]";
    if (seen.has(v)) return "[circular]";
    seen.add(v);
    try {
      if (Array.isArray(v)) {
        return v.map((item) => walk(item, depth + 1));
      }
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (SECRET_OBJECT_KEY_RE.test(k) && val !== null && val !== undefined) {
          if (typeof val === "string") {
            out[k] = val.length > 0 ? "[redacted]" : "";
            continue;
          }
          if (typeof val === "number" || typeof val === "boolean") {
            out[k] = "[redacted]";
            continue;
          }
        }
        out[k] = walk(val, depth + 1);
      }
      return out;
    } finally {
      seen.delete(v);
    }
  };
  return walk(value, 0) as T;
}
