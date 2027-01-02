/**
 * Redact credentialed URL userinfo (`<scheme>://<userinfo>@<host>`) in strictly
 * linear O(N) time without regex backtracking. Preserves path handles such as
 * `https://omnisynth.app/@handle` (where `/` precedes `@`) and short non-secret
 * SSH usernames such as `ssh://git@github.com/...`.
 */
function redactUrlUserinfo(text: string): string {
  if (!text.includes("://") || !text.includes("@")) return text;
  let out = "";
  let copyFrom = 0;
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const sep = text.indexOf("://", searchFrom);
    if (sep < 0) break;
    searchFrom = sep + 3;
    if (sep === 0) continue;
    let schemePos = sep - 1;
    let hasAlpha = false;
    while (schemePos >= 0) {
      const c = text.charCodeAt(schemePos);
      const isAlpha = (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
      const isSchemeCont = isAlpha || (c >= 0x30 && c <= 0x39) || c === 0x2b || c === 0x2d || c === 0x2e;
      if (!isSchemeCont) break;
      if (isAlpha) hasAlpha = true;
      schemePos--;
    }
    if (!hasAlpha) continue;
    const authStart = sep + 3;
    let p = authStart;
    let lastAtBeforeDelim = -1;
    let lastAtAfterDelim = -1;
    let firstDelim = -1;
    let firstColon = -1;
    let sawDelimAfterAt = false;
    let stoppedAtSlash = false;
    while (p < text.length) {
      const c = text.charCodeAt(p);
      if (c === 0x40 /* @ */) {
        if (firstDelim < 0) {
          lastAtBeforeDelim = p;
        } else if (!sawDelimAfterAt) {
          lastAtAfterDelim = p;
        }
      } else if (c === 0x3a /* : */ && firstColon < 0) {
        firstColon = p;
      } else if (c === 0x3f /* ? */ || c === 0x23 /* # */) {
        if (firstDelim < 0) {
          firstDelim = p;
        } else if (lastAtAfterDelim >= 0) {
          sawDelimAfterAt = true;
        }
      } else if (
        c === 0x2f /* / */ ||
        c === 0x22 /* " */ ||
        c === 0x27 /* ' */ ||
        c === 0x3c /* < */ ||
        c === 0x3e /* > */ ||
        c <= 0x20 ||
        c === 0x7f
      ) {
        if (c === 0x2f /* / */) stoppedAtSlash = true;
        break;
      }
      p++;
    }
    const looksLikeAuthorityHost = (segment: string): boolean => {
      if (!segment) return false;
      if (/^\[[0-9A-Fa-f:.]+\](?::\d{1,5})?$/.test(segment)) return true;
      const colonIdx = segment.indexOf(":");
      const host = colonIdx >= 0 ? segment.slice(0, colonIdx) : segment;
      if (colonIdx >= 0) {
        const port = segment.slice(colonIdx + 1);
        if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) return false;
      }
      if (!/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(host)) return false;
      return host.includes(".") || host.toLowerCase() === "localhost";
    };
    let targetAt = -1;
    if (lastAtBeforeDelim > authStart) {
      const userinfo = text.slice(authStart, lastAtBeforeDelim);
      if (userinfo.includes(":") || userinfo.length >= 8) {
        targetAt = lastAtBeforeDelim;
        // If another `@` appears after `?`/`#` (e.g. `https://user:p@ss?foo@api.example.com/v1`),
        // extend redaction to `lastAtAfterDelim` unless the segment between the two `@`s is an
        // actual host followed by a query/fragment email without a post-`@` path.
        if (lastAtAfterDelim > lastAtBeforeDelim && firstDelim > lastAtBeforeDelim) {
          const betweenAtAndDelim = text.slice(lastAtBeforeDelim + 1, firstDelim);
          const isPreservedQueryOrFrag =
            !stoppedAtSlash &&
            looksLikeAuthorityHost(betweenAtAndDelim) &&
            (text.charCodeAt(firstDelim) === 0x23 /* # */ ||
              text.slice(firstDelim + 1, lastAtAfterDelim).includes("="));
          if (!isPreservedQueryOrFrag) {
            targetAt = lastAtAfterDelim;
          }
        }
      }
    } else if (lastAtAfterDelim > authStart && firstDelim >= 0) {
      // No `@` appeared before `?`/`#`. Redact when it looks like a `user:pass` or single-token
      // credential containing raw `?`/`#` (e.g. `https://user:p#ss@host`, `https://alice.smith:12345#secret@host/v1`,
      // `https://mySuperSecretToken#x@host/v1`), while preserving ordinary `host:port?email=a@b` and `host#email@b`.
      const beforeDelim = text.slice(authStart, firstDelim);
      if (firstColon >= authStart && firstColon < firstDelim) {
        const beforeColon = text.slice(authStart, firstColon);
        const afterColon = text.slice(firstColon + 1, firstDelim);
        const isIpv6Host = /^\[[0-9A-Fa-f:.]+\](?::\d{1,5})?$/.test(beforeDelim);
        const isPort = /^\d{1,5}$/.test(afterColon) && Number(afterColon) <= 65535;
        const isValidHost = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(beforeColon);
        const looksLikeQueryParam =
          text.charCodeAt(firstDelim) === 0x3f /* ? */ &&
          text.slice(firstDelim + 1, lastAtAfterDelim).includes("=");
        const isHostPort =
          !stoppedAtSlash &&
          (isIpv6Host ||
            (isPort &&
              isValidHost &&
              (beforeColon.includes(".") || beforeColon.toLowerCase() === "localhost" || looksLikeQueryParam)));
        if (!isHostPort) {
          targetAt = lastAtAfterDelim;
        }
      } else if (beforeDelim.length >= 8 && !looksLikeAuthorityHost(beforeDelim)) {
        const afterAt = text.slice(lastAtAfterDelim + 1, p);
        const hasQueryParam =
          text.charCodeAt(firstDelim) === 0x3f /* ? */ &&
          text.slice(firstDelim + 1, lastAtAfterDelim).includes("=");
        const singleLabelMatch = /^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)(?::(\d{1,5}))?$/.exec(afterAt);
        const looksLikeSingleLabelHost =
          singleLabelMatch !== null &&
          (singleLabelMatch[2] === undefined || Number(singleLabelMatch[2]) <= 65535);
        if (stoppedAtSlash || looksLikeAuthorityHost(afterAt) || (!hasQueryParam && looksLikeSingleLabelHost)) {
          targetAt = lastAtAfterDelim;
        }
      }
    }
    if (targetAt <= authStart) continue;
    out += text.slice(copyFrom, authStart) + "[redacted]";
    copyFrom = targetAt;
    searchFrom = targetAt + 1;
  }
  return copyFrom === 0 ? text : out + text.slice(copyFrom);
}

const PEM_ARMOR_HEADERS = [
  "proc-type:",
  "dek-info:",
  "version:",
  "comment:",
  "hash:",
  "charset:",
  "messageid:",
] as const;

/**
 * Redact PEM-encoded private key blocks (`-----BEGIN ... PRIVATE KEY-----`) and
 * PGP armored private key blocks (`-----BEGIN PGP PRIVATE KEY BLOCK-----`)
 * in strictly linear O(N) time without regex backtracking, including truncated
 * blocks (with or without RFC 1421 / RFC 4880 armor headers) that lack a closing
 * `-----END ...-----` footer.
 */
function redactPemPrivateKeys(text: string): string {
  if (!text.includes("-----BEGIN ") || !text.includes("PRIVATE KEY")) return text;
  let out = "";
  let copyFrom = 0;
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const start = text.indexOf("-----BEGIN ", searchFrom);
    if (start < 0) break;
    const headerEnd = text.indexOf("-----", start + 11);
    if (headerEnd < 0) break;
    const label = text.slice(start + 11, headerEnd);
    if (!/^[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?$/.test(label)) {
      searchFrom = start + 11;
      continue;
    }
    const afterHeader = headerEnd + 5;
    const nextBegin = text.indexOf("-----BEGIN ", afterHeader);
    const endMarker = `-----END ${label}-----`;
    // Bound the closing footer search strictly to the current block window `[afterHeader, nextBegin)`
    // (+5 bytes for a shared `-----END ...-----BEGIN ...` boundary) so distinct unclosed PEM headers
    // never scan past the next header and total work stays strictly O(N) with O(1) memory.
    let candidateEnd: number;
    if (nextBegin < 0) {
      candidateEnd = text.indexOf(endMarker, afterHeader);
    } else {
      const localEnd = text.slice(afterHeader, Math.min(text.length, nextBegin + 5)).indexOf(endMarker);
      candidateEnd = localEnd >= 0 ? afterHeader + localEnd : -1;
    }
    const endIdx = candidateEnd >= 0 && (nextBegin < 0 || candidateEnd < nextBegin) ? candidateEnd : -1;
    let blockEnd: number;
    if (endIdx >= 0) {
      blockEnd = endIdx + endMarker.length;
      // Preserve a shared `-----` delimiter for the immediately following `-----BEGIN ...` header.
      if (nextBegin >= 0 && blockEnd > nextBegin) {
        blockEnd = nextBegin;
      }
    } else {
      // Truncated private key: skip optional RFC 1421 / RFC 4880 armor header lines
      // (e.g. `Proc-Type:`, `DEK-Info:`, `Version:`), then scrub contiguous base64/PEM/
      // whitespace/escaped-newline payload without consuming a following PEM block or
      // intervening diagnostic text.
      let p = afterHeader;
      const limit = nextBegin >= 0 ? nextBegin : text.length;
      const skipLineBreaksAndSpaces = () => {
        while (p < limit) {
          const c = text.charCodeAt(p);
          if (c === 0x0a || c === 0x0d || c === 0x20 || c === 0x09) {
            p++;
          } else if (
            c === 0x5c &&
            p + 1 < limit &&
            (text.charCodeAt(p + 1) === 0x6e /* n */ || text.charCodeAt(p + 1) === 0x72 /* r */)
          ) {
            p += 2;
          } else {
            break;
          }
        }
      };
      skipLineBreaksAndSpaces();
      while (p < limit) {
        const prefix = text.slice(p, Math.min(limit, p + 12)).toLowerCase();
        if (!PEM_ARMOR_HEADERS.some((h) => prefix.startsWith(h))) break;
        while (p < limit) {
          const c = text.charCodeAt(p);
          if (c === 0x0a || c === 0x0d) break;
          if (
            c === 0x5c &&
            p + 1 < limit &&
            (text.charCodeAt(p + 1) === 0x6e || text.charCodeAt(p + 1) === 0x72)
          ) {
            break;
          }
          p++;
        }
        skipLineBreaksAndSpaces();
      }
      while (p < limit) {
        const c = text.charCodeAt(p);
        if (
          (c >= 0x41 && c <= 0x5a) ||
          (c >= 0x61 && c <= 0x7a) ||
          (c >= 0x30 && c <= 0x39) ||
          c === 0x2b ||
          c === 0x2f ||
          c === 0x3d ||
          c === 0x2d ||
          c === 0x0a ||
          c === 0x0d ||
          c === 0x20 ||
          c === 0x09 ||
          c === 0x5c
        ) {
          p++;
        } else {
          break;
        }
      }
      blockEnd = p;
    }
    out += text.slice(copyFrom, start) + "[redacted]";
    copyFrom = blockEnd;
    searchFrom = blockEnd;
  }
  return copyFrom === 0 ? text : out + text.slice(copyFrom);
}

const SECRET_KV_NAMES =
  "x-goog-api-key|x-api-key|x-auth-token|x-access-token|x-session-token|api[-_]?key|api[-_]?token|access[-_]?token|refresh[-_]?token|auth[-_]?token|id[-_]?token|session[-_]?token|session[-_]?id|oauth[-_]?token|client[-_]?secret|api[-_]?secret|secret[-_]?key|private[-_]?key|proxy[-_]?authorization|set[-_]?cookie|cookie|password|passwd";
const SECRET_KV_DQ_RE = new RegExp(`(["']?)\\b(${SECRET_KV_NAMES})\\1\\s*([:=])\\s*"(?:\\\\.|[^"\\\\\\r\\n]){4,}"`, "gi");
const SECRET_KV_ESCAPED_DQ_RE = new RegExp(
  `(\\\\")\\b(${SECRET_KV_NAMES})\\\\"\\s*([:=])\\s*\\\\"(?:[^"\\\\\\r\\n]|\\\\(?!")){4,}\\\\"`,
  "gi",
);
const SECRET_KV_SQ_RE = new RegExp(`(["']?)\\b(${SECRET_KV_NAMES})\\1\\s*([:=])\\s*'(?:\\\\.|[^'\\\\\\r\\n]){4,}'`, "gi");
const SECRET_KV_UNQUOTED_RE = new RegExp(
  `(["']?)\\b(${SECRET_KV_NAMES})\\1\\s*([:=])\\s*[A-Za-z0-9._~+/:!@$%=-]{8,}`,
  "gi",
);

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
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed) {
      out = out.split(encoded).join("[redacted]");
    }
  }
  out = redactPemPrivateKeys(out);
  out = redactUrlUserinfo(out);
  return out
    .replace(
      /\b((?:Proxy-)?Authorization\\"\s*[:=]\s*\\")((?:Bearer|Basic|Token|Api[-_]?Key|Digest)[ \t]+)(?:[^"\\\r\n]|\\(?!")){4,}\\"/gi,
      '$1$2[redacted]\\"',
    )
    .replace(
      /\b((?:Proxy-)?Authorization["']?\s*[:=]\s*")((?:Bearer|Basic|Token|Api[-_]?Key|Digest)[ \t]+)(?:\\.|[^\s"\\\r\n])(?:\\.|[^"\\\r\n]){3,}"/gi,
      '$1$2[redacted]"',
    )
    .replace(
      /\b((?:Proxy-)?Authorization["']?\s*[:=]\s*')((?:Bearer|Basic|Token|Api[-_]?Key|Digest)[ \t]+)(?:\\.|[^\s'\\\r\n])(?:\\.|[^'\\\r\n]){3,}'/gi,
      "$1$2[redacted]'",
    )
    .replace(/\b((?:Proxy-)?Authorization\s*[:=]\s*Digest[ \t]+)[^\s\r\n}{;][^\r\n}{;]{5,}/gi, "$1[redacted]")
    .replace(
      /\b((?:Proxy-)?Authorization\s*[:=]\s*(?:Bearer|Basic|Token|Api[-_]?Key)\s+)[^\s"',;}{]{6,}/gi,
      "$1[redacted]",
    )
    .replace(/(^|[\r\n])((?:Set-)?Cookie[ \t]*:[ \t]*)[^\r\n]{4,}/gi, "$1$2[redacted]")
    .replace(
      /\b((?:Set-)?Cookie[ \t]*:[ \t]*)(?!\[redacted\])[^=\s"'\r\n;,{}:]+=[^\r\n"'{}]+/gi,
      "$1[redacted]",
    )
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/:=-]{8,}/gi, "$1 [redacted]")
    .replace(/\b(Token|Api[-_]?Key)\s+(?=[A-Za-z0-9._~+/:=-]*[\d_.:/+=])[A-Za-z0-9._~+/:=-]{8,}/gi, "$1 [redacted]")
    .replace(SECRET_KV_ESCAPED_DQ_RE, '$1$2\\"$3\\"[redacted]\\"')
    .replace(SECRET_KV_DQ_RE, '$1$2$1$3 "[redacted]"')
    .replace(SECRET_KV_SQ_RE, "$1$2$1$3 '[redacted]'")
    .replace(SECRET_KV_UNQUOTED_RE, "$1$2$1$3 [redacted]")
    .replace(
      /([?&](?:api[-_]?key|api_token|x-goog-api-key|access_token|refresh_token|auth_token|id_token|session[-_]?id|token|client_secret|secret|password|x-amz-signature|x-amz-security-token|x-amz-credential)=)[^&#\s"'<>]{8,}/gi,
      "$1[redacted]",
    )
    // For bare `key=` and `code=` query params, avoid corrupting musical keys (`?key=Am`, `?key=F-sharp-minor`)
    // or short diagnostic identifiers (`?code=release-2027`): redact only credential-shaped values.
    .replace(
      /([?&]key=)(?:AIza[0-9A-Za-z_-]{16,}|(?=[A-Za-z0-9._~+/=%-]*\d)[A-Za-z0-9._~+/=%-]{8,}|[A-Za-z0-9+/=%]{24,})/gi,
      "$1[redacted]",
    )
    .replace(
      /([?&]code=)(?:(?=[A-Za-z0-9._~+/=%-]*\d)(?=[A-Za-z0-9._~+/=%-]*[A-Za-z])[A-Za-z0-9._~+/=%-]{16,}|[A-Za-z0-9._~+/=%]{24,})/gi,
      "$1[redacted]",
    )
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\b(?:ditto|sk|or|dk|ek|rk|pk)[-_][A-Za-z0-9_-]{12,}\b/g, "[redacted]")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[redacted]")
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, "[redacted]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[redacted]")
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "[redacted]")
    .replace(/\bya29\.[A-Za-z0-9._-]{20,}\b/g, "[redacted]")
    .replace(/\b(?:hf|gsk|r8)_[A-Za-z0-9]{16,}\b/g, "[redacted]")
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[redacted]");
}

const SECRET_OBJECT_KEY_RE =
  /^(?:x[-_]?goog[-_]?api[-_]?key|x[-_]?api[-_]?key|x[-_]?auth[-_]?token|x[-_]?access[-_]?token|x[-_]?session[-_]?token|api[-_]?key|api[-_]?token|access[-_]?token|refresh[-_]?token|auth[-_]?token|id[-_]?token|session[-_]?token|session[-_]?id|oauth[-_]?token|client[-_]?secret|api[-_]?secret|secret[-_]?key|private[-_]?key|proxy[-_]?authorization|authorization|set[-_]?cookie|cookie|password|passwd|secret|token)$/i;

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
