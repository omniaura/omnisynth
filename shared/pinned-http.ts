/**
 * Shared connection-pinned HTTP/HTTPS JSON transport for external service calls
 * across both the Electron main process (`electron/ditto.ts`, `electron/inference.ts`)
 * and the CLI (`cli/ditto.ts`, `cli/listen.ts`).
 *
 * Prevents SSRF to private, link-local, or cloud metadata hosts, blocks targeting
 * OmniSynth's own local bridge/QA ports, disables proxy env hijacking (`agent: false`),
 * rejects redirects, enforces bounded decompression, and pins the validated IP address
 * directly into Node's socket `lookup` callback so DNS rebinding cannot occur between
 * validation and connection.
 */
import type { LookupAddress } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { validateServiceBaseUrl } from "./http.ts";
import {
  isInternalHost,
  isInternalIp,
  isLoopbackIp,
  maxWireBytesForEncoding,
  parseResponseContentEncoding,
  readBoundedIncomingBody,
} from "./net.ts";

export type PinnedLookupFn = (hostname: string, opts: { all: true }) => Promise<LookupAddress[]>;
export type PinnedRequestFn = typeof httpsRequest;

export interface PinnedHttpOverrides {
  lookup?: PinnedLookupFn;
  requestFn?: PinnedRequestFn;
}

export interface ServiceBaseValidationOptions {
  blockedLoopbackPorts?: ReadonlyArray<number | null | undefined>;
}

function isExplicitLoopbackHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
}

export function isLoopbackLiteralIp(ip: string): boolean {
  return isLoopbackIp(ip);
}

/**
 * Validate a service base URL: `https://` on public hosts (never private,
 * link-local, metadata, or internal hosts) or `http(s)://` on explicit loopback
 * excluding any blocked local OmniSynth bridge/QA ports.
 */
export function validatePinnedServiceBaseUrl(
  raw: string,
  label: string,
  opts?: ServiceBaseValidationOptions,
): string {
  const normalized = validateServiceBaseUrl(raw, label);
  const u = new URL(normalized);
  const host = u.hostname.toLowerCase();
  const isLoopback = isExplicitLoopbackHost(host);
  if (!isLoopback && isInternalHost(host)) {
    throw new Error(`${label} must not target private, link-local, or internal hosts`);
  }
  if (isLoopback && opts?.blockedLoopbackPorts?.length) {
    const effectivePort = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    for (const blockedPort of opts.blockedLoopbackPorts) {
      if (typeof blockedPort === "number" && Number.isInteger(blockedPort) && effectivePort === blockedPort) {
        throw new Error(`${label} must not target OmniSynth's local bridge port`);
      }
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
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  maxBytes: number;
  timeoutMs: number;
  signal?: AbortSignal;
  blockedLoopbackPorts?: ReadonlyArray<number | null | undefined>;
}

export async function requestPinnedJson(opts: PinnedJsonRequestOptions): Promise<{ status: number; text: string }> {
  const url = new URL(opts.url);
  // Enforce service base rules (scheme, no embedded credentials, no internal host, no blocked local ports).
  validatePinnedServiceBaseUrl(url.origin, opts.label, { blockedLoopbackPorts: opts.blockedLoopbackPorts });
  if (url.username || url.password) {
    throw new Error(`${opts.label} must not contain embedded credentials`);
  }
  const deadline = Date.now() + opts.timeoutMs;
  const makeAbortError = (): Error => {
    const reason = opts.signal?.reason;
    if (reason instanceof Error) return reason;
    return Object.assign(new Error(typeof reason === "string" ? reason : "The operation was aborted"), {
      name: "AbortError",
    });
  };
  const makeTimeoutError = (): Error => {
    const err = new Error(`${opts.label} request timed out after ${opts.timeoutMs} ms`);
    err.name = "TimeoutError";
    return err;
  };
  if (opts.signal?.aborted) {
    throw makeAbortError();
  }

  const pinnedAddresses = await new Promise<LookupAddress[]>((resolveDns, rejectDns) => {
    let settled = false;
    const onAbort = () => finish(makeAbortError());
    const finish = (err: Error | null, addresses?: LookupAddress[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(dnsTimer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (err) rejectDns(err);
      else resolveDns(addresses!);
    };
    const dnsTimer = setTimeout(() => finish(makeTimeoutError()), Math.max(0, opts.timeoutMs));
    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbort();
        return;
      }
      opts.signal.addEventListener("abort", onAbort, { once: true });
    }
    resolvePinnedServiceAddresses(url, opts.label, opts.lookup).then(
      (addresses) => finish(null, addresses),
      (err) => finish(err instanceof Error ? err : new Error(String(err))),
    );
  });
  if (opts.signal?.aborted) {
    throw makeAbortError();
  }
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) {
    throw makeTimeoutError();
  }
  const reqFn = opts.requestFn ?? (url.protocol === "https:" ? httpsRequest : httpRequest);
  const bodyBuf = opts.body !== undefined ? Buffer.from(opts.body, "utf8") : undefined;
  const headers: Record<string, string> = {
    "Accept-Encoding": "gzip, deflate, br",
    ...(opts.headers ?? {}),
  };
  if (bodyBuf !== undefined) {
    headers["Content-Length"] = String(bodyBuf.byteLength);
  }
  const bareHost = url.hostname.replace(/^\[|\]$/g, "");

  return await new Promise<{ status: number; text: string }>((resolveReq, rejectReq) => {
    let settled = false;
    let activeRes: { destroy: (err?: Error) => void } | undefined;
    let cleanupBody: (() => void) | undefined;
    let reqRef: { destroy: (err?: Error) => void } | undefined;

    const onAbort = () => {
      const err = makeAbortError();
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
        ...(url.protocol === "https:" && bareHost && isIP(bareHost) === 0 ? { servername: bareHost } : {}),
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
      const err = makeTimeoutError();
      req.destroy(err);
      activeRes?.destroy(err);
      cleanupBody?.();
      done(err);
    }, remainingMs);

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
