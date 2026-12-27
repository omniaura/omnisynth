/**
 * Pure sanitization helpers shared across Electron main, renderer UI, and agent layers.
 */

export const SAFE_IMAGE_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

const SAFE_AUDIO_MIME_RE = /^audio\/[a-z0-9.+-]{1,40}$/;
const SAFE_TEXT_MIMES: ReadonlySet<string> = new Set(["text/plain", "text/markdown", "application/json"]);

/** Normalize a MIME type to its base type/subtype and allow only safe raster image formats (no SVG/HTML). */
export function sanitizeImageMime(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const base = raw.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  return SAFE_IMAGE_MIMES.has(base) ? base : null;
}

/** Validate and normalize an attachment MIME type by kind; returns null when an image or audio MIME is unsafe/unsupported. */
export function sanitizeAttachmentMime(kind: "image" | "audio" | "text", raw: unknown): string | null {
  if (kind === "image") return sanitizeImageMime(raw);
  const base = typeof raw === "string" ? (raw.trim().toLowerCase().split(";")[0]?.trim() ?? "") : "";
  if (kind === "audio") {
    return SAFE_AUDIO_MIME_RE.test(base) ? base : null;
  }
  return SAFE_TEXT_MIMES.has(base) ? base : "text/plain";
}

const SAFE_HEX_COLOR = /^#(?:[\da-fA-F]{3}|[\da-fA-F]{4}|[\da-fA-F]{6}|[\da-fA-F]{8})$/;
const SAFE_FUNC_COLOR =
  /^(?:rgb|hsl)a?\(\s*(?:\d+(?:\.\d+)?|\.\d+)(?:%|deg|rad|grad|turn)?(?:\s*[,/]\s*|\s+)(?:\d+(?:\.\d+)?|\.\d+)%?(?:\s*[,/]\s*|\s+)(?:\d+(?:\.\d+)?|\.\d+)%?(?:\s*[,/]\s*(?:\d+(?:\.\d+)?|\.\d+)%?)?\s*\)$/i;

/** True only for literal CSS color values (hex, rgb/rgba, hsl/hsla) — rejects url(), var(), or property injection. */
export function isSafeCssColor(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const s = raw.trim();
  if (s.length === 0 || s.length > 64) return false;
  return SAFE_HEX_COLOR.test(s) || SAFE_FUNC_COLOR.test(s);
}

const CLI_BIDI_CONTROL_RE = /[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g;

/** Strip C0/C1/BiDi terminal control characters and collapse CR/LF/LS/PS so untrusted outputs cannot forge terminal lines or reorder text. */
export function sanitizeCliText(value: string, maxChars = 4000): string {
  return value
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "")
    .replace(CLI_BIDI_CONTROL_RE, "")
    .slice(0, maxChars);
}

/** Strip C0/C1/BiDi terminal control characters while preserving multi-line LF/tab formatting for CLI stdout reports. */
export function sanitizeCliBlock(value: string, maxChars?: number): string {
  const cleaned = value
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "")
    .replace(CLI_BIDI_CONTROL_RE, "");
  return maxChars !== undefined ? cleaned.slice(0, maxChars) : cleaned;
}
