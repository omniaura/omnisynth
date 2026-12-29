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
    // Authorization schemes: Bearer/Basic/ApiKey/Token/Digest (including colon-separated values like `Bearer id:secret`).
    .replace(/\b(Bearer|Basic|ApiKey)\s+[A-Za-z0-9._~+/=:-]{8,}/gi, "$1 [redacted]")
    .replace(/\b(Token)\s+([A-Za-z0-9._~+/=:-]{8,})/gi, (m, scheme: string, val: string) =>
      /[\d_+/:=-]/.test(val) ? `${scheme} [redacted]` : m,
    )
    .replace(/\b(Authorization\s*[:=]\s*(?:Token|ApiKey|Digest)\s+)[^\s"',;}{]{6,}/gi, "$1[redacted]")
    // Escaped JSON key-value pairs inside serialized error strings (e.g. `\"api_key\":\"...\"`).
    .replace(
      /(\\"(?:x-goog-api-key|x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|id[-_]?token|client[-_]?secret|api[-_]?secret|secret[-_]?key|private[-_]?key|authorization|password|passwd|secret|token)\\"\s*:\s*\\")[^\\"\r\n]{6,}(\\")/gi,
      "$1[redacted]$2",
    )
    // Quoted secret values (including special characters such as `!`, `%`, `:`, `@` inside quotes).
    .replace(
      /((["'])\b(?:x-goog-api-key|x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|id[-_]?token|client[-_]?secret|api[-_]?secret|secret[-_]?key|private[-_]?key|authorization|password|passwd|secret|token)\b\2\s*[:=]\s*|\b(?:x-goog-api-key|x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|id[-_]?token|client[-_]?secret|api[-_]?secret|secret[-_]?key|private[-_]?key|authorization|password|passwd|secret|token)\b\s*[:=]\s*)(["'])[^"'\r\n]{6,}\3/gi,
      "$1$3[redacted]$3",
    )
    // Unquoted secret key-value pairs (stop before `&` / `#` so adjacent query params like `&key=Am` stay intact).
    .replace(
      /(\b(?:x-goog-api-key|x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|id[-_]?token|client[-_]?secret|api[-_]?secret|secret[-_]?key|private[-_]?key|authorization|password|passwd)\b\s*[:=]\s*)[^\s"'<>},;&#]{8,}/gi,
      "$1[redacted]",
    )
    .replace(/(\b(?:secret|token)\b\s*[:=]\s*)([^\s"'<>},;&#]{8,})/gi, (m, prefix: string, val: string) =>
      /[\d_+/:=-]/.test(val) ? `${prefix}[redacted]` : m,
    )
    // URL userinfo across any scheme (`https://user:pass@`, `https://:pass@`, `https://token@`, `redis://:pass@`),
    // bounding the scheme prefix to keep matching strictly linear O(N) on long letter runs, and stopping before
    // `/`, `?`, `#` so path `@handle` segments (e.g. `https://share.omnisynth.music/project/@handle/...`) stay intact.
    .replace(/([a-z][a-z0-9+.-]{0,31}:\/\/)([^/\s@"'<>?#]+)@/gi, "$1[redacted]@")
    .replace(/([?&](?:api[-_]?key|access_token|refresh_token|auth_token|id_token|token|client_secret|secret|password|passwd)=)[^&#\s"'<>]{6,}/gi, "$1[redacted]")
    // For bare `key=` query params, avoid corrupting musical keys like `?key=Am` or `?key=F-sharp-minor`:
    // redact only credential-shaped values (known key prefixes, >=8 chars containing a digit, or >=24 unbroken token chars, including percent escapes).
    .replace(/([?&]key=)([A-Za-z0-9._~+/=%-]{8,})/g, (m, prefix: string, val: string) =>
      /^(?:AIza[0-9A-Za-z_-]{16,}|[A-Za-z0-9+/=%]{24,})$/.test(val) || /\d/.test(val)
        ? `${prefix}[redacted]`
        : m,
    )
    // Standard 3-segment base64url JWTs (`{"..."}.{"..."}.<sig>`).
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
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
  const setSafeProp = (obj: Record<string, unknown>, key: string, val: unknown): void => {
    if (key === "__proto__") {
      Object.defineProperty(obj, key, { value: val, writable: true, enumerable: true, configurable: true });
    } else {
      obj[key] = val;
    }
  };
  const walk = (v: unknown, depth: number, insideSecret: boolean): unknown => {
    if (insideSecret) {
      if (typeof v === "string") return v.length > 0 ? "[redacted]" : "";
      if (typeof v === "number" || typeof v === "boolean") return "[redacted]";
    }
    if (typeof v === "string") return redactSecrets(v, ...keys);
    if (v === null || typeof v !== "object") return v;
    if (depth >= MAX_DEPTH) return "[truncated]";
    if (seen.has(v)) return "[circular]";
    seen.add(v);
    try {
      if (Array.isArray(v)) {
        return v.map((item) => walk(item, depth + 1, insideSecret));
      }
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        const safeKey = redactSecrets(k, ...keys);
        const secretChild = insideSecret || SECRET_OBJECT_KEY_RE.test(k);
        setSafeProp(out, safeKey, walk(val, depth + 1, secretChild));
      }
      return out;
    } finally {
      seen.delete(v);
    }
  };
  return walk(value, 0, false) as T;
}
