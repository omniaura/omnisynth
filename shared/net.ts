/**
 * Shared IP-literal and internal-hostname classification helpers used by both
 * the CLI sample fetcher (DNS pinning) and the Electron desktop session
 * request filter (DNS-rebinding SSRF protection).
 */
import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { Transform } from "node:stream";
import {
  createBrotliDecompress,
  createGunzip,
  createInflate,
  createInflateRaw,
  type BrotliDecompress,
  type Gunzip,
  type Inflate,
  type InflateRaw,
} from "node:zlib";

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
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 (6to4 relay anycast, RFC 7526)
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

/** True when an IPv4 or IPv6 literal is strictly loopback (`127.0.0.0/8`, `::1`, or IPv4-mapped/translated/compatible loopback). */
export function isLoopbackIp(raw: string): boolean {
  const ip = raw.trim().replace(/^\[|\]$/g, "");
  const bare = ip.includes("%") ? ip.slice(0, ip.indexOf("%")) : ip;
  const kind = isIP(bare);
  if (kind === 4) {
    const v4 = parseIpv4(bare);
    return v4 !== null && v4[0] === 127;
  }
  if (kind === 6) {
    const w = parseIpv6Words(ip);
    if (!w) return false;
    if (w.slice(0, 7).every((x) => x === 0) && w[7] === 1) return true; // ::1
    // IPv4-mapped (::ffff:0:0/96), IPv4-translated (::ffff:0:0:0/96), IPv4-compatible (::/96)
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && ((w[4] === 0 && (w[5] === 0xffff || w[5] === 0)) || (w[4] === 0xffff && w[5] === 0))) {
      return (w[6] >> 8) === 127;
    }
    return false;
  }
  return false;
}

/** True when an IPv4 or IPv6 literal is loopback or unspecified (including IPv4-mapped/translated/compatible and NAT64). */
export function isLoopbackOrUnspecifiedIp(raw: string): boolean {
  const ip = raw.trim().replace(/^\[|\]$/g, "");
  const bare = ip.includes("%") ? ip.slice(0, ip.indexOf("%")) : ip;
  const kind = isIP(bare);
  const isV4LoopbackOrUnspec = ([a]: [number, number, number, number]): boolean => a === 127 || a === 0;
  if (kind === 4) {
    const v4 = parseIpv4(bare);
    return v4 !== null && isV4LoopbackOrUnspec(v4);
  }
  if (kind === 6) {
    const w = parseIpv6Words(ip);
    if (!w) return false;
    if (w.every((x) => x === 0)) return true; // ::
    if (w.slice(0, 7).every((x) => x === 0) && w[7] === 1) return true; // ::1
    const v4From = (hi: number, lo: number): [number, number, number, number] => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
    // IPv4-mapped (::ffff:0:0/96), IPv4-translated (::ffff:0:0:0/96), IPv4-compatible (::/96)
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && ((w[4] === 0 && (w[5] === 0xffff || w[5] === 0)) || (w[4] === 0xffff && w[5] === 0))) {
      return isV4LoopbackOrUnspec(v4From(w[6], w[7]));
    }
    // NAT64 well-known (64:ff9b::/96) and RFC 8215 local-use (64:ff9b:1::/48, any prefix length)
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) {
      return isV4LoopbackOrUnspec(v4From(w[6], w[7]));
    }
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0x0001) {
      return true;
    }
    // 6to4 (2002::/16) and Teredo (2001:0000::/32, obfuscated client IPv4 in low 32 bits)
    if (w[0] === 0x2002) return isV4LoopbackOrUnspec(v4From(w[1], w[2]));
    if (w[0] === 0x2001 && w[1] === 0x0000) return isV4LoopbackOrUnspec(v4From(w[6] ^ 0xffff, w[7] ^ 0xffff));
    return false;
  }
  return false;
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
    // Fail closed to IANA Global Unicast (2000::/3): blocks unique-local (fc00::/7),
    // link-local (fe80::/10), site-local (fec0::/10), multicast (ff00::/8), discard (100::/64),
    // SRv6 SID (5f00::/16), and all unassigned/reserved IPv6 prefixes.
    if ((w[0] & 0xe000) !== 0x2000) return true;
    // 6to4 (2002::/16)
    if (w[0] === 0x2002) return isInternalIpv4(v4From(w[1], w[2]));
    // Special-use sub-blocks within 2000::/3:
    // Teredo (2001::/32), Benchmarking (2001:2::/48), ORCHID (2001:10::/28),
    // ORCHIDv2 (2001:20::/28), Documentation (2001:db8::/32), RFC 9637 Documentation (3fff::/20)
    if (
      w[0] === 0x2001 &&
      (w[1] === 0x0000 ||
        w[1] === 0x0db8 ||
        (w[1] === 0x0002 && w[2] === 0) ||
        (w[1] & 0xfff0) === 0x0010 ||
        (w[1] & 0xfff0) === 0x0020)
    ) {
      return true;
    }
    if (w[0] === 0x3fff && (w[1] & 0xf000) === 0x0000) return true;
    return false;
  }
  // Fail closed: any non-IP or unrecognized string is not a verified public IP literal.
  return true;
}

/** Loopback, private, link-local, unique-local, `.local`/`.internal` names (with or without trailing dots) and every IP literal. */
export function isInternalHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h === "home.arpa" || h.endsWith(".home.arpa") || !h.includes(".")) return true;
  if (isIP(h.includes("%") ? h.slice(0, h.indexOf("%")) : h) !== 0) return true;
  return /^(?:0x[\da-f]+|\d+)(?:\.(?:0x[\da-f]+|\d+))*$/i.test(h) || h.includes(":");
}

export const DEFAULT_FETCH_MAX_CONCURRENT = 8;
export const DEFAULT_FETCH_MAX_QUEUED = 64;
// 128 MiB aggregate in-flight budget across concurrent host-fetched untrusted assets
// (accommodates one 50 MiB asset + transient concat copy while blocking multi-GiB fan-out OOMs).
export const DEFAULT_FETCH_MAX_INFLIGHT_BYTES = 128 * 1024 * 1024;
/** Default cumulative network-miss request cap for a single CLI render-host session. */
export const DEFAULT_SESSION_MAX_REQUESTS = 512;
/** Default cumulative downloaded/cached byte cap for a single CLI render-host session (256 MiB). */
export const DEFAULT_SESSION_MAX_BYTES = 256 * 1024 * 1024;
/** Default cumulative negative-cache (.missing.json) write cap for a single CLI render-host session. */
export const DEFAULT_SESSION_MAX_NEGATIVE_WRITES = 64;

export interface FetchMemoryBudget {
  readonly maxConcurrent: number;
  readonly maxQueued: number;
  readonly maxInFlightBytes: number;
  readonly maxTotalRequests: number;
  readonly maxTotalBytes: number;
  readonly maxNegativeWrites: number;
  activeRequests(): number;
  queuedRequests(): number;
  inFlightBytes(): number;
  totalRequests(): number;
  totalBytes(): number;
  negativeWrites(): number;
  acquireSlot(signal?: AbortSignal): Promise<() => void>;
  reserveBytes(bytes: number): void;
  releaseBytes(bytes: number): void;
  recordRequest(): void;
  recordTotalBytes(bytes: number): void;
  tryRecordNegativeWrite(): boolean;
}

/**
 * Shared concurrency, queue, and aggregate in-flight byte budget for host-side
 * fetches triggered by untrusted frames (desktop Electron HTTPS handler and
 * CLI Playwright/Electron sample fetchers).
 */
export function createFetchMemoryBudget(opts: {
  maxConcurrent?: number;
  maxQueued?: number;
  maxInFlightBytes?: number;
  maxTotalRequests?: number;
  maxTotalBytes?: number;
  maxNegativeWrites?: number;
} = {}): FetchMemoryBudget {
  const maxConcurrent = Math.max(1, opts.maxConcurrent ?? DEFAULT_FETCH_MAX_CONCURRENT);
  const maxQueued = Math.max(0, opts.maxQueued ?? DEFAULT_FETCH_MAX_QUEUED);
  const maxInFlightBytes = Math.max(1, opts.maxInFlightBytes ?? DEFAULT_FETCH_MAX_INFLIGHT_BYTES);
  const maxTotalRequests = opts.maxTotalRequests === undefined ? Infinity : Math.max(0, Math.floor(opts.maxTotalRequests));
  const maxTotalBytes = opts.maxTotalBytes === undefined ? Infinity : Math.max(0, Math.floor(opts.maxTotalBytes));
  const maxNegativeWrites = opts.maxNegativeWrites === undefined ? Infinity : Math.max(0, Math.floor(opts.maxNegativeWrites));
  let active = 0;
  let inFlight = 0;
  let totalReqs = 0;
  let totalByteCount = 0;
  let negWrites = 0;
  type Waiter = { grant: () => void; cleanup: () => void };
  const queue: Waiter[] = [];

  const makeRelease = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = queue.shift();
      if (next) {
        next.cleanup();
        next.grant();
      } else {
        active = Math.max(0, active - 1);
      }
    };
  };

  return {
    maxConcurrent,
    maxQueued,
    maxInFlightBytes,
    maxTotalRequests,
    maxTotalBytes,
    maxNegativeWrites,
    activeRequests: () => active,
    queuedRequests: () => queue.length,
    inFlightBytes: () => inFlight,
    totalRequests: () => totalReqs,
    totalBytes: () => totalByteCount,
    negativeWrites: () => negWrites,
    acquireSlot(signal?: AbortSignal): Promise<() => void> {
      if (signal?.aborted) return Promise.reject(new Error("request aborted"));
      if (active < maxConcurrent) {
        active++;
        return Promise.resolve(makeRelease());
      }
      if (queue.length >= maxQueued) {
        return Promise.reject(new Error("too many concurrent pinned HTTPS requests"));
      }
      return new Promise<() => void>((resolveSlot, rejectSlot) => {
        const onAbort = () => {
          const idx = queue.indexOf(waiter);
          if (idx >= 0) queue.splice(idx, 1);
          rejectSlot(new Error("request aborted"));
        };
        const waiter: Waiter = {
          cleanup: () => signal?.removeEventListener("abort", onAbort),
          grant: () => resolveSlot(makeRelease()),
        };
        queue.push(waiter);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
    reserveBytes(bytes: number): void {
      if (!Number.isFinite(bytes) || bytes < 0) throw new Error("invalid byte reservation");
      if (bytes === 0) return;
      if (inFlight + bytes > maxInFlightBytes) {
        throw new Error(`aggregate pinned HTTPS memory budget exceeded (${maxInFlightBytes} bytes)`);
      }
      inFlight += bytes;
    },
    releaseBytes(bytes: number): void {
      if (!Number.isFinite(bytes) || bytes <= 0) return;
      inFlight = Math.max(0, inFlight - bytes);
    },
    recordRequest(): void {
      if (totalReqs + 1 > maxTotalRequests) {
        throw new Error(`session asset fetch request limit exceeded (${maxTotalRequests} requests)`);
      }
      totalReqs++;
    },
    recordTotalBytes(bytes: number): void {
      if (!Number.isFinite(bytes) || bytes < 0) throw new Error("invalid byte count");
      if (bytes === 0) return;
      if (totalByteCount + bytes > maxTotalBytes) {
        throw new Error(`session asset fetch byte limit exceeded (${maxTotalBytes} bytes)`);
      }
      totalByteCount += bytes;
    },
    tryRecordNegativeWrite(): boolean {
      if (negWrites + 1 > maxNegativeWrites) return false;
      negWrites++;
      return true;
    },
  };
}

export type SupportedContentEncoding = "identity" | "gzip" | "deflate" | "br";

/**
 * Parse a response `Content-Encoding` header fail-closed: allows `identity` or a
 * single standard encoding (`gzip`/`x-gzip`, `deflate`, `br`), and rejects stacked
 * or unrecognized encodings so servers cannot smuggle decompression bombs.
 */
export function parseResponseContentEncoding(
  raw: string | string[] | undefined,
): SupportedContentEncoding | "unsupported" {
  if (raw === undefined) return "identity";
  const list = Array.isArray(raw) ? raw : [raw];
  const parts: string[] = [];
  for (const item of list) {
    for (const token of item.split(",")) {
      const trimmed = token.trim().toLowerCase();
      if (trimmed) parts.push(trimmed);
    }
  }
  if (parts.length === 0) return "identity";
  if (parts.length > 1) return "unsupported";
  const enc = parts[0];
  if (enc === "identity") return "identity";
  if (enc === "gzip" || enc === "x-gzip") return "gzip";
  if (enc === "deflate") return "deflate";
  if (enc === "br") return "br";
  return "unsupported";
}

/** Fail-closed byte-limit normalization: non-finite or negative values clamp to 0. */
export function normalizeBoundedMaxBytes(maxBytes: number): number {
  return Number.isFinite(maxBytes) ? Math.max(0, Math.floor(maxBytes)) : 0;
}

/** Maximum wire bytes allowed for a response encoding (permits small framing overhead on incompressible compressed payloads). */
export function maxWireBytesForEncoding(maxBytes: number, encoding: SupportedContentEncoding): number {
  const limit = normalizeBoundedMaxBytes(maxBytes);
  if (encoding === "identity") return limit;
  return limit + Math.max(4096, Math.ceil(limit * 0.05));
}

/** True when the first two bytes satisfy RFC 1950 zlib header fields (CM=8, CINFO<=7, FCHECK mod 31 === 0). */
function isLikelyZlibHeader(b0: number, b1: number): boolean {
  return (b0 & 0x0f) === 8 && (b0 >> 4) <= 7 && (((b0 << 8) | b1) % 31) === 0;
}

/**
 * Create a Node zlib streaming decompressor capped at `maxBytes` decompressed output.
 * For `deflate`, inspects the first two bytes to handle both standard RFC 1950 zlib-wrapped
 * streams and legacy RFC 1951 raw DEFLATE streams.
 */
export function createBoundedDecompressor(
  encoding: Exclude<SupportedContentEncoding, "identity">,
  maxBytes: number,
): Transform {
  const limit = normalizeBoundedMaxBytes(maxBytes);
  // Node's zlib enforces `maxOutputLength >= 1`; keep zlib >= 1 and enforce exact `limit`
  // (including `limit === 0`) inside the `data` listener below so `maxBytes <= 0` / `NaN`
  // fails closed with `ERR_BUFFER_TOO_LARGE` rather than throwing `ERR_OUT_OF_RANGE`.
  const opts = { maxOutputLength: Math.max(1, limit) };
  let inner: Gunzip | Inflate | InflateRaw | BrotliDecompress | null =
    encoding === "gzip"
      ? createGunzip(opts)
      : encoding === "br"
        ? createBrotliDecompress(opts)
        : null;
  let head: Buffer = Buffer.alloc(0);
  let emitted = 0;
  let exceeded = false;
  let pendingCb: ((err?: Error | null) => void) | null = null;
  let pendingDrain: (() => void) | null = null;
  let pendingEnd: (() => void) | null = null;
  const settlePending = (err?: Error | null) => {
    if (inner && pendingDrain) {
      inner.removeListener("drain", pendingDrain);
      pendingDrain = null;
    }
    if (inner && pendingEnd) {
      inner.removeListener("end", pendingEnd);
      pendingEnd = null;
    }
    const cb = pendingCb;
    pendingCb = null;
    if (cb) cb(err);
  };
  const makeTooLargeError = () => {
    const err = new RangeError(`Decompressed output exceeded maximum ${limit} bytes`) as RangeError & { code?: string };
    err.code = "ERR_BUFFER_TOO_LARGE";
    return err;
  };
  const attachInner = (stream: Transform, dec: Gunzip | Inflate | InflateRaw | BrotliDecompress) => {
    inner = dec;
    dec.on("data", (chunk: Buffer) => {
      if (exceeded || stream.destroyed) return;
      emitted += chunk.length;
      if (emitted > limit) {
        exceeded = true;
        const err = makeTooLargeError();
        dec.destroy();
        settlePending(err);
        stream.destroy(err);
        return;
      }
      stream.push(chunk);
    });
    dec.on("error", (err) => {
      if (exceeded || stream.destroyed) {
        settlePending();
        return;
      }
      settlePending(err);
      stream.destroy(err);
    });
  };
  const writeToInner = (
    dec: Gunzip | Inflate | InflateRaw | BrotliDecompress,
    data: Buffer,
    cb: (err?: Error | null) => void,
  ) => {
    if (dec.destroyed || dec.readableEnded || dec.writableEnded) {
      cb();
      return;
    }
    pendingCb = cb;
    const ok = dec.write(data);
    if (exceeded || wrapper.destroyed || dec.readableEnded) {
      settlePending();
      return;
    }
    if (ok) {
      settlePending();
    } else if (pendingCb !== null) {
      pendingDrain = () => settlePending();
      dec.once("drain", pendingDrain);
    }
  };
  const wrapper = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      if (exceeded || wrapper.destroyed) {
        cb();
        return;
      }
      if (inner) {
        writeToInner(inner, chunk, cb);
        return;
      }
      head = head.length ? Buffer.concat([head, chunk]) : chunk;
      if (head.length < 2) {
        cb();
        return;
      }
      const useZlib = isLikelyZlibHeader(head[0], head[1]);
      const dec = useZlib ? createInflate(opts) : createInflateRaw(opts);
      attachInner(wrapper, dec);
      const initial = head;
      head = Buffer.alloc(0);
      writeToInner(dec, initial, cb);
    },
    flush(cb) {
      if (exceeded || wrapper.destroyed) {
        cb();
        return;
      }
      if (!inner) {
        if (head.length === 0) {
          cb();
          return;
        }
        const dec = createInflateRaw(opts);
        attachInner(wrapper, dec);
        pendingCb = cb;
        pendingEnd = () => settlePending();
        dec.once("end", pendingEnd);
        const tail = head;
        head = Buffer.alloc(0);
        dec.end(tail);
        if (exceeded || wrapper.destroyed) settlePending();
        return;
      }
      if (inner.readableEnded) {
        cb();
        return;
      }
      pendingCb = cb;
      pendingEnd = () => settlePending();
      inner.once("end", pendingEnd);
      if (!inner.writableEnded) inner.end();
      if (exceeded || wrapper.destroyed || inner.readableEnded) settlePending();
    },
    destroy(err, cb) {
      inner?.destroy();
      settlePending();
      cb(err);
    },
  });
  if (inner) attachInner(wrapper, inner);
  return wrapper;
}

export interface BoundedIncomingBodyOptions {
  encoding: SupportedContentEncoding;
  maxBytes: number;
  budget?: FetchMemoryBudget;
  /** Construct a size-limit error (e.g. PolicyError in CLI or Error in Electron). */
  makeSizeError: () => Error;
  /** Construct an aggregate-budget error. */
  makeBudgetError: (err: unknown) => Error;
  /** Construct a premature-close error. */
  makePrematureCloseError: () => Error;
  /** Register an active teardown callback (invoked on abort/timeout by caller). */
  onCleanupHandle?: (cleanup: () => void) => void;
  /** Called exactly once when reading finishes or fails. On error, all reserved bytes have already been released. */
  onDone: (err: Error | null, body?: Buffer, reservedBytes?: number) => void;
}

/**
 * Read and (when compressed) boundedly decompress an HTTP `IncomingMessage`
 * while enforcing per-response wire/decompressed caps, aggregate `FetchMemoryBudget`
 * accounting (including transient concat copy), backpressure, and lossless
 * rollback-and-replay raw-DEFLATE fallback for legacy `Content-Encoding: deflate`
 * servers whose raw stream accidentally starts with zlib-like header bytes.
 */
export function readBoundedIncomingBody(res: IncomingMessage, opts: BoundedIncomingBodyOptions): void {
  const { encoding, budget } = opts;
  const maxBytes = normalizeBoundedMaxBytes(opts.maxBytes);
  const zlibOpts = { maxOutputLength: Math.max(1, maxBytes) };
  const maxWireBytes = maxWireBytesForEncoding(maxBytes, encoding);
  const maxReplayBytes = Math.min(1024 * 1024, maxWireBytes);

  let settled = false;
  let reservedBytes = 0;
  let chunks: Buffer[] = [];
  let total = 0;
  let activeDecompressor: Gunzip | Inflate | InflateRaw | BrotliDecompress | null = null;
  let replayChunks: Buffer[] = [];
  let replayBytes = 0;
  let replayReservedBytes = 0;
  let replayAvailable = false;
  let attemptedRawFallback = false;
  let resEnded = false;

  const releaseAllReserved = () => {
    if (budget && reservedBytes > 0) {
      budget.releaseBytes(reservedBytes);
      reservedBytes = 0;
    }
  };

  const clearReplayCache = () => {
    replayAvailable = false;
    replayChunks.length = 0;
    replayBytes = 0;
    if (budget && replayReservedBytes > 0) {
      budget.releaseBytes(replayReservedBytes);
      replayReservedBytes = 0;
    }
  };

  const tryRetainReplayChunk = (chunk: Buffer): boolean => {
    if (replayBytes + chunk.length > maxReplayBytes) {
      clearReplayCache();
      return false;
    }
    if (budget && chunk.length > 0) {
      try {
        budget.reserveBytes(chunk.length);
        replayReservedBytes += chunk.length;
      } catch {
        clearReplayCache();
        return false;
      }
    }
    replayChunks.push(chunk);
    replayBytes += chunk.length;
    return true;
  };

  const finish = (err: Error | null, body?: Buffer) => {
    if (settled) return;
    settled = true;
    clearReplayCache();
    // Always tear down an open response stream (e.g. when BrotliDecompress/Inflate emits
    // `end` at the compressed EOF while trailing wire bytes remain) so sockets cannot leak,
    // timeouts are never disarmed early, and trailing traffic cannot bypass `maxWireBytes`.
    if (!resEnded) res.destroy();
    activeDecompressor?.destroy();
    if (err) {
      chunks.length = 0;
      releaseAllReserved();
      opts.onDone(err);
    } else {
      opts.onDone(null, body!, reservedBytes);
    }
  };

  opts.onCleanupHandle?.(() => {
    settled = true;
    chunks.length = 0;
    clearReplayCache();
    if (!resEnded) res.destroy();
    activeDecompressor?.destroy();
    releaseAllReserved();
  });

  const onOutputChunk = (chunk: Buffer) => {
    if (settled) return;
    if (total + chunk.length > maxBytes) {
      chunks.length = 0;
      res.destroy();
      activeDecompressor?.destroy();
      finish(opts.makeSizeError());
      return;
    }
    if (budget && chunk.length > 0) {
      try {
        budget.reserveBytes(chunk.length);
        reservedBytes += chunk.length;
      } catch (err) {
        if (replayReservedBytes > 0) {
          // Drop optional raw-DEFLATE replay cache first so valid zlib streams near the budget ceiling succeed.
          clearReplayCache();
          try {
            budget.reserveBytes(chunk.length);
            reservedBytes += chunk.length;
          } catch (retryErr) {
            chunks.length = 0;
            res.destroy();
            activeDecompressor?.destroy();
            finish(opts.makeBudgetError(retryErr));
            return;
          }
        } else {
          chunks.length = 0;
          res.destroy();
          activeDecompressor?.destroy();
          finish(opts.makeBudgetError(err));
          return;
        }
      }
    }
    total += chunk.length;
    chunks.push(chunk);
  };

  const onOutputEnd = () => {
    if (settled) return;
    clearReplayCache();
    let body: Buffer;
    if (chunks.length === 0) {
      body = Buffer.alloc(0);
    } else if (chunks.length === 1) {
      body = chunks[0];
      chunks.length = 0;
    } else {
      if (budget && total > 0) {
        try {
          budget.reserveBytes(total);
          reservedBytes += total;
        } catch (err) {
          chunks.length = 0;
          if (!resEnded) res.destroy();
          activeDecompressor?.destroy();
          finish(opts.makeBudgetError(err));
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
    finish(null, body);
  };

  if (encoding === "identity") {
    res.on("data", onOutputChunk);
    res.on("end", () => {
      resEnded = true;
      onOutputEnd();
    });
    res.on("close", () => {
      if (!resEnded && !settled) finish(opts.makePrematureCloseError());
    });
    res.on("error", (err) => finish(err));
    return;
  }

  let wireTotal = 0;
  let deflateHead: Buffer = Buffer.alloc(0);

  const attachDecompressor = (dec: Gunzip | Inflate | InflateRaw | BrotliDecompress, canFallbackRaw: boolean) => {
    activeDecompressor = dec;
    dec.on("data", (chunk: Buffer) => {
      if (activeDecompressor !== dec) return;
      onOutputChunk(chunk);
    });
    dec.on("end", () => {
      if (activeDecompressor !== dec) return;
      onOutputEnd();
    });
    dec.on("error", (err: NodeJS.ErrnoException) => {
      if (settled || activeDecompressor !== dec) return;
      if (err?.code === "ERR_BUFFER_TOO_LARGE") {
        res.destroy();
        finish(opts.makeSizeError());
        return;
      }
      if (canFallbackRaw && !attemptedRawFallback && replayAvailable) {
        attemptedRawFallback = true;
        // Roll back any output chunks/budget from the failed zlib-wrapped attempt before replaying raw DEFLATE.
        chunks.length = 0;
        total = 0;
        releaseAllReserved();
        const raw = createInflateRaw(zlibOpts);
        attachDecompressor(raw, false);
        dec.destroy();
        const saved = replayChunks;
        replayChunks = [];
        replayAvailable = false;
        replayBytes = 0;
        try {
          for (let i = 0; i < saved.length; i++) {
            const c = saved[i];
            saved[i] = Buffer.alloc(0);
            if (budget && replayReservedBytes > 0 && c.length > 0) {
              const rel = Math.min(c.length, replayReservedBytes);
              budget.releaseBytes(rel);
              replayReservedBytes -= rel;
            }
            if (settled) return;
            raw.write(c);
          }
        } finally {
          clearReplayCache();
        }
        if (settled) return;
        if (resEnded) {
          raw.end();
        } else if (typeof res.resume === "function") {
          res.resume();
        }
        return;
      }
      res.destroy();
      finish(err);
    });
  };

  if (encoding === "gzip") {
    attachDecompressor(createGunzip(zlibOpts), false);
  } else if (encoding === "br") {
    attachDecompressor(createBrotliDecompress(zlibOpts), false);
  }

  const writeWire = (dec: Gunzip | Inflate | InflateRaw | BrotliDecompress, wireChunk: Buffer) => {
    if (!dec.write(wireChunk) && typeof res.pause === "function") {
      res.pause();
      dec.once("drain", () => {
        if (!settled && activeDecompressor === dec && typeof res.resume === "function") res.resume();
      });
    }
  };

  res.on("data", (wireChunk: Buffer) => {
    if (settled) return;
    wireTotal += wireChunk.length;
    if (wireTotal > maxWireBytes) {
      chunks.length = 0;
      res.destroy();
      activeDecompressor?.destroy();
      finish(opts.makeSizeError());
      return;
    }
    if (!activeDecompressor && encoding === "deflate") {
      deflateHead = deflateHead.length ? Buffer.concat([deflateHead, wireChunk]) : wireChunk;
      if (deflateHead.length < 2) return;
      const useZlib = isLikelyZlibHeader(deflateHead[0], deflateHead[1]);
      if (useZlib) {
        replayAvailable = tryRetainReplayChunk(deflateHead);
        const dec = createInflate(zlibOpts);
        attachDecompressor(dec, true);
        const first = deflateHead;
        deflateHead = Buffer.alloc(0);
        writeWire(dec, first);
      } else {
        const dec = createInflateRaw(zlibOpts);
        attachDecompressor(dec, false);
        const first = deflateHead;
        deflateHead = Buffer.alloc(0);
        writeWire(dec, first);
      }
      return;
    }
    if (replayAvailable) {
      tryRetainReplayChunk(wireChunk);
    }
    if (activeDecompressor) writeWire(activeDecompressor, wireChunk);
  });

  res.on("end", () => {
    resEnded = true;
    if (settled) return;
    if (!activeDecompressor && encoding === "deflate") {
      if (deflateHead.length === 0) {
        finish(null, Buffer.alloc(0));
        return;
      }
      const dec = createInflateRaw(zlibOpts);
      attachDecompressor(dec, false);
      const last = deflateHead;
      deflateHead = Buffer.alloc(0);
      dec.end(last);
      return;
    }
    activeDecompressor?.end();
  });

  res.on("close", () => {
    if (!resEnded && !settled) {
      chunks.length = 0;
      activeDecompressor?.destroy();
      finish(opts.makePrematureCloseError());
    }
  });

  res.on("error", (err) => {
    chunks.length = 0;
    activeDecompressor?.destroy();
    finish(err);
  });
}

export interface BudgetedResponseInput {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  release: () => void;
}

const BUDGETED_RESPONSE_STREAM_CHUNK_BYTES = 64 * 1024;
const budgetedResponseFinalizer =
  typeof FinalizationRegistry === "function"
    ? new FinalizationRegistry<() => void>((cleanup) => {
        cleanup();
      })
    : null;

/**
 * Wrap a buffered host fetch result in a Fetch `Response` whose shared budget
 * reservation (`res.release()`) remains held until the response body is drained,
 * cancelled, aborted, or garbage-collected. Uses `{ highWaterMark: 0 }` so
 * unread responses do not pull or release their reservation prematurely.
 */
export function buildBudgetedResponse(
  res: BudgetedResponseInput,
  method: "GET" | "HEAD" = "GET",
  signal?: AbortSignal,
): Response {
  const nullBody = method === "HEAD" || res.status === 204 || res.status === 205 || res.status === 304;
  if (nullBody || res.body.byteLength === 0) {
    res.release();
    return new Response(null, { status: res.status, headers: res.headers });
  }

  let bodyRef: Buffer | null = res.body;
  let offset = 0;
  let cleaned = false;
  let streamControllerRef: WeakRef<ReadableStreamDefaultController<Uint8Array>> | null = null;
  const finalizerToken = {};

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    signal?.removeEventListener("abort", onAbort);
    budgetedResponseFinalizer?.unregister(finalizerToken);
    streamControllerRef = null;
    bodyRef = null;
    res.release();
  };

  const onAbort = () => {
    const ctrl = streamControllerRef?.deref();
    cleanup();
    if (ctrl) {
      try {
        ctrl.error(new Error("request aborted"));
      } catch {
        /* stream already closed or errored */
      }
    }
  };

  if (signal?.aborted) {
    cleanup();
    throw new Error("request aborted");
  }
  signal?.addEventListener("abort", onAbort, { once: true });

  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        streamControllerRef = typeof WeakRef === "function" ? new WeakRef(controller) : null;
      },
      pull(controller) {
        if (!bodyRef || offset >= bodyRef.byteLength) {
          streamControllerRef = null;
          controller.close();
          cleanup();
          return;
        }
        const end = Math.min(bodyRef.byteLength, offset + BUDGETED_RESPONSE_STREAM_CHUNK_BYTES);
        const chunk = new Uint8Array(bodyRef.buffer as ArrayBuffer, bodyRef.byteOffset + offset, end - offset);
        offset = end;
        controller.enqueue(chunk);
      },
      cancel() {
        streamControllerRef = null;
        cleanup();
      },
    },
    { highWaterMark: 0 },
  );

  try {
    const response = new Response(stream, { status: res.status, headers: res.headers });
    // Watch `stream` (not `response`) so holding only a reader keeps the body alive, while
    // WeakRef avoids retaining `stream` from the FinalizationRegistry heldValue.
    budgetedResponseFinalizer?.register(stream, cleanup, finalizerToken);
    return response;
  } catch (err) {
    cleanup();
    throw err;
  }
}
