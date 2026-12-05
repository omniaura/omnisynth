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
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]")
    .replace(/\b(x-goog-api-key|x-api-key|api[-_]?key)\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{8,}["']?/gi, "$1: [redacted]")
    .replace(/\b(?:ditto|sk|or|dk|ek|rk|pk)[-_][A-Za-z0-9_-]{12,}\b/g, "[redacted]")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[redacted]")
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, "[redacted]")
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[redacted]");
}
