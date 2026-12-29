/**
 * DNS-pinned HTTP/HTTPS JSON transport for CLI external service calls
 * (Ditto management API, Ditto Router, and Gemini). Prevents SSRF to private,
 * link-local, or cloud metadata hosts, blocks targeting OmniSynth's own local
 * bridge port, disables proxy env hijacking (`agent: false`), rejects redirects,
 * and enforces bounded decompression.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { validateServiceBaseUrl } from "../shared/http.ts";
import {
  isInternalHost,
  isInternalIp,
  maxWireBytesForEncoding,
  parseResponseContentEncoding,
  readBoundedIncomingBody,
} from "../shared/net.ts";
import { readDiscovery } from "./bridge-client.ts";

export type PinnedLookupFn = (hostname: string, opts: { all: true }) => Promise<LookupAddress[]>;
export type PinnedRequestFn = typeof httpsRequest;

export interface PinnedHttpOverrides {
  lookup?: PinnedLookupFn;
  requestFn?: PinnedRequestFn;
}

function isExplicitLoopbackHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
}

export function isLoopbackLiteralIp(ip: string): boolean {
  const bare = ip.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (bare === "::1" || bare === "0:0:0:0:0:0:0:1") return true;
  if (/^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(bare)) return true;
  if (bare.startsWith("::ffff:127.")) return true;
  return false;
}

/**
 * Validate a CLI service base URL: `https://` on public hosts (never private,
 * link-local, metadata, or internal hosts) or `http(s)://` on explicit loopback
 * excluding OmniSynth's active local bridge port.
 */
export function validateCliServiceBaseUrl(raw: string, label: string): string {
  const normalized = validateServiceBaseUrl(raw, label);
  const u = new URL(normalized);
  const host = u.hostname.toLowerCase();
  const isLoopback = isExplicitLoopbackHost(host);
  if (!isLoopback && isInternalHost(host)) {
    throw new Error(`${label} must not target private, link-local, or internal hosts`);
  }
  if (isLoopback) {
    const effectivePort = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    const bridgePort = readDiscovery()?.port;
    if (bridgePort !== undefined && effectivePort === bridgePort) {
      throw new Error(`${label} must not target OmniSynth's local bridge port`);
    }
  }
  return normalized;
}

/**
 * Resolve and validate the service address(es) once, returning the pinned
 * addresses to pass directly into the socket `lookup` callback (preventing DNS
 * rebinding and private/link-local/loopback SSRF via public-looking hostnames).
 */
export async function resolvePinnedServiceAddresses(
  url: URL,
  label: string,
  lookupFn: PinnedLookupFn = dnsLookup,
): Promise<LookupAddress[]> {
  const host = url.hostname.toLowerCase();
  const bare = host.replace(/^\[|\]$/g, "");
  if (bare === "127.0.0.1") return [{ address: "127.0.0.1", family: 4 }];
  if (bare === "::1") return [{ address: "::1", family: 6 }];
  const addresses = await lookupFn(bare, { all: true });
  if (!addresses.length) {
    throw new Error(`${label} failed to resolve host "${bare}"`);
  }
  if (bare === "localhost") {
    if (addresses.some((a) => !isLoopbackLiteralIp(a.address))) {
      throw new Error(`${label} localhost resolved to a non-loopback IP address`);
    }
    return addresses;
  }
  if (addresses.some((a) => isInternalIp(a.address))) {
    throw new Error(`${label} resolved to a private, link-local, or internal IP address`);
  }
  return addresses;
}

export interface PinnedJsonRequestOptions extends PinnedHttpOverrides {
  url: string;
  label: string;
  method?: "GET" | "POST" | "DELETE";
  headers?: Record<string, string>;
  body?: string;
  maxBytes: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export async function requestPinnedJson(opts: PinnedJsonRequestOptions): Promise<{ status: number; text: string }> {
  const url = new URL(opts.url);
  // Enforce service base rules (scheme, no embedded credentials, no internal host, no local bridge port).
  validateCliServiceBaseUrl(url.origin, opts.label);
  if (url.username || url.password) {
    throw new Error(`${opts.label} must not contain embedded credentials`);
  }
  if (opts.signal?.aborted) {
    const reason = opts.signal.reason;
    if (reason instanceof Error) throw reason;
    const err = new Error(typeof reason === "string" ? reason : "The operation was aborted");
    err.name = "AbortError";
    throw err;
  }

  const pinnedAddresses = await resolvePinnedServiceAddresses(url, opts.label, opts.lookup);
  const reqFn = opts.requestFn ?? (url.protocol === "https:" ? httpsRequest : httpRequest);
  const bodyBuf = opts.body !== undefined ? Buffer.from(opts.body, "utf8") : undefined;
  const headers: Record<string, string> = {
    "Accept-Encoding": "gzip, deflate, br",
    ...(opts.headers ?? {}),
  };
  if (bodyBuf !== undefined) {
    headers["Content-Length"] = String(bodyBuf.byteLength);
  }

  return await new Promise<{ status: number; text: string }>((resolveReq, rejectReq) => {
    let settled = false;
    let activeRes: { destroy: (err?: Error) => void } | undefined;
    let cleanupBody: (() => void) | undefined;
    let reqRef: { destroy: (err?: Error) => void } | undefined;

    const onAbort = () => {
      const reason = opts.signal?.reason;
      const err =
        reason instanceof Error
          ? reason
          : Object.assign(new Error(typeof reason === "string" ? reason : "The operation was aborted"), {
              name: "AbortError",
            });
      reqRef?.destroy(err);
      activeRes?.destroy(err);
      cleanupBody?.();
      done(err);
    };

    const done = (err: Error | null, result?: { status: number; text: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (err) rejectReq(err);
      else resolveReq(result!);
    };

    const req = reqFn(
      url,
      {
        method: opts.method ?? (bodyBuf !== undefined ? "POST" : "GET"),
        agent: false,
        servername: url.protocol === "https:" ? url.hostname.replace(/^\[|\]$/g, "") : undefined,
        headers,
        lookup: (_hostname, options, callback) => {
          const family = typeof options === "object" && options ? options.family : typeof options === "number" ? options : 0;
          const filtered = family === 4 || family === 6 ? pinnedAddresses.filter((a) => a.family === family) : pinnedAddresses;
          const chosen = filtered.length ? filtered : pinnedAddresses;
          if (typeof options === "object" && options?.all) {
            (callback as (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void)(null, chosen);
          } else {
            callback(null, chosen[0].address, chosen[0].family);
          }
        },
      },
      (res) => {
        activeRes = res;
        const status = res.statusCode ?? 0;
        if ((status >= 300 && status < 400) || (status >= 300 && res.headers.location)) {
          res.destroy();
          done(new Error(`${opts.label} redirected (HTTP ${status}); redirects are not allowed`));
          return;
        }
        const encoding = parseResponseContentEncoding(res.headers["content-encoding"]);
        if (encoding === "unsupported") {
          res.destroy();
          done(new Error(`${opts.label} returned unsupported or stacked Content-Encoding`));
          return;
        }
        const declaredLength = Number(res.headers["content-length"]);
        const maxWireBytes = maxWireBytesForEncoding(opts.maxBytes, encoding);
        if (Number.isFinite(declaredLength) && declaredLength > maxWireBytes) {
          res.destroy();
          done(new Error(`API response exceeds maximum size of ${opts.maxBytes} bytes`));
          return;
        }
        readBoundedIncomingBody(res, {
          encoding,
          maxBytes: opts.maxBytes,
          makeSizeError: () => new Error(`API response exceeds maximum size of ${opts.maxBytes} bytes`),
          makeBudgetError: (e) => (e instanceof Error ? e : new Error(String(e))),
          makePrematureCloseError: () => new Error(`${opts.label} response stream closed prematurely`),
          onCleanupHandle: (fn) => {
            cleanupBody = fn;
          },
          onDone: (err, body) => {
            if (err) {
              done(err);
              return;
            }
            done(null, { status, text: body!.toString("utf8") });
          },
        });
      },
    );
    reqRef = req;

    const timer = setTimeout(() => {
      const err = new Error(`${opts.label} request timed out after ${opts.timeoutMs} ms`);
      err.name = "TimeoutError";
      req.destroy(err);
      activeRes?.destroy(err);
      cleanupBody?.();
      done(err);
    }, opts.timeoutMs);

    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbort();
        return;
      }
      opts.signal.addEventListener("abort", onAbort, { once: true });
    }

    req.on("error", (err) => done(err));
    if (bodyBuf !== undefined) req.end(bodyBuf);
    else req.end();
  });
}
