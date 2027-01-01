/**
 * Client for the running desktop app's local bridge (docs/DITTO_DESKTOP.md).
 * Reads the discovery file, checks /health, and calls the authenticated
 * routes. The bearer token is read from the 0600 discovery file and never
 * printed.
 */
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { discoveryPath } from "../shared/bridge-discovery.ts";
import { hasUnsafeSymlinkAncestor, resolveAbsoluteEnvDir, resolveTrustedHomeDir } from "../shared/ditto-cli-login.ts";
import { assertSafePathSegment } from "../shared/http.ts";
import { redactSecrets, redactSecretsDeep } from "../shared/redact.ts";

const MAX_DISCOVERY_BYTES = 64 * 1024;
const MAX_BRIDGE_HEALTH_BYTES = 1 * 1024 * 1024;
const MAX_BRIDGE_RESPONSE_BYTES = 16 * 1024 * 1024;

export interface Discovery {
  port: number;
  token: string;
  pid: number;
  version: string;
  appPath?: string;
  startedAt?: string;
  protocol?: number;
}

export interface BridgeStatus {
  discoveryFile: string;
  discovered: boolean;
  running: boolean;
  stale?: boolean;
  port?: number;
  pid?: number;
  version?: string;
  startedAt?: string;
  protocol?: number;
  health?: Record<string, unknown>;
  error?: string;
  installedApp?: string | null;
}

function installedApp(): string | null {
  const home = resolveTrustedHomeDir();
  const candidates = process.platform === "darwin"
    ? ["/Applications/OmniSynth.app", join(home, "Applications", "OmniSynth.app")]
    : process.platform === "win32"
      ? [join(resolveAbsoluteEnvDir(process.env.LOCALAPPDATA, "win32") || join(home, "AppData", "Local"), "Programs", "omnisynth", "OmniSynth.exe")]
      : [];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function isValidBridgePort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535;
}

/**
 * Direct loopback HTTP request via `node:http` with `agent: false` so local bridge
 * bearer tokens can never be redirected or exfiltrated via `HTTP_PROXY` / `NODE_USE_ENV_PROXY`.
 */
function requestLocalBridge(opts: {
  port: number;
  method: "GET" | "POST";
  path: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  maxBytes: number;
}): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const bodyBuf = opts.body === undefined ? undefined : Buffer.from(opts.body, "utf8");
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (bodyBuf !== undefined) {
      headers["Content-Length"] = String(bodyBuf.byteLength);
    }
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port: opts.port,
        family: 4,
        method: opts.method,
        path: opts.path,
        headers,
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          finish(() => reject(new Error(`Unexpected redirect (HTTP ${status}) from local bridge`)));
          return;
        }
        const contentLen = Number(res.headers["content-length"]);
        if (Number.isFinite(contentLen) && contentLen > opts.maxBytes) {
          res.destroy();
          finish(() => reject(new Error(`Bridge response exceeded ${opts.maxBytes} bytes`)));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer | string) => {
          const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
          total += buf.byteLength;
          if (total > opts.maxBytes) {
            res.destroy();
            finish(() => reject(new Error(`Bridge response exceeded ${opts.maxBytes} bytes`)));
            return;
          }
          chunks.push(buf);
        });
        res.on("end", () => {
          finish(() => resolve({ status, text: Buffer.concat(chunks, total).toString("utf8") }));
        });
        res.on("error", (err) => finish(() => reject(err)));
      },
    );
    const timer = setTimeout(() => {
      req.destroy(new Error(`Bridge request timed out after ${opts.timeoutMs} ms`));
    }, opts.timeoutMs);
    timer.unref?.();
    req.on("error", (err) => finish(() => reject(err)));
    if (bodyBuf !== undefined) req.write(bodyBuf);
    req.end();
  });
}

export function readDiscovery(overrideDir?: string): Discovery | null {
  const path = discoveryPath(overrideDir);
  let fd: number | undefined;
  try {
    if (hasUnsafeSymlinkAncestor(path)) return null;
    const pre = lstatSync(path);
    if (pre.isSymbolicLink() || !pre.isFile() || pre.size > MAX_DISCOVERY_BYTES) return null;
    const flags =
      constants.O_RDONLY |
      (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0) |
      (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0);
    fd = openSync(path, flags);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_DISCOVERY_BYTES) return null;
    if (hasUnsafeSymlinkAncestor(path)) return null;
    const buf = Buffer.allocUnsafe(MAX_DISCOVERY_BYTES + 1);
    let total = 0;
    while (total < buf.length) {
      const n = readSync(fd, buf, total, buf.length - total, null);
      if (n <= 0) break;
      total += n;
    }
    if (total > MAX_DISCOVERY_BYTES) return null;
    const raw: unknown = JSON.parse(buf.subarray(0, total).toString("utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const d = raw as Discovery;
    const validPid = typeof d.pid === "number" && Number.isInteger(d.pid) && d.pid > 0;
    const validVersion =
      typeof d.version === "string" &&
      d.version.trim().length > 0 &&
      d.version.length <= 128 &&
      !/[\r\n]/.test(d.version);
    return isValidBridgePort(d.port) &&
      typeof d.token === "string" &&
      d.token.trim().length > 0 &&
      !/[\r\n]/.test(d.token) &&
      validPid &&
      validVersion
      ? d
      : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Best-effort close; do not let cleanup errors escape readDiscovery.
      }
    }
  }
}

export async function bridgeStatus(): Promise<BridgeStatus> {
  const file = discoveryPath();
  const d = readDiscovery();
  const home = (process.platform === "win32" ? process.env.USERPROFILE : process.env.HOME)?.replace(/[/\\]+$/, "");
  const displayFile = home && (file === home || file.startsWith(`${home}/`) || file.startsWith(`${home}\\`)) ? `~${file.slice(home.length)}` : file;
  const base: BridgeStatus = { discoveryFile: displayFile, discovered: Boolean(d), running: false, installedApp: installedApp() };
  if (!d) return { ...base, error: "OmniSynth is not running (no bridge discovery file)." };
  const info = { port: d.port, pid: d.pid, version: d.version, startedAt: d.startedAt, protocol: d.protocol };
  try {
    // `/health` is unauthenticated; never send the bearer token before verifying pid and version.
    const res = await requestLocalBridge({
      port: d.port,
      method: "GET",
      path: "/health",
      timeoutMs: 5000,
      maxBytes: MAX_BRIDGE_HEALTH_BYTES,
    });
    const rawHealth: unknown = JSON.parse(res.text);
    const health = rawHealth && typeof rawHealth === "object" && !Array.isArray(rawHealth) ? (rawHealth as Record<string, unknown>) : {};
    // A bridge that is shutting down still answers /health but without its version.
    const ok = res.status >= 200 && res.status < 300;
    const running = ok && health.ok === true && health.pid === d.pid && typeof health.version === "string" && health.version === d.version;
    const safeHealth = running ? (redactSecretsDeep(health, d.token) as Record<string, unknown>) : undefined;
    return {
      ...base,
      ...info,
      running,
      ...(safeHealth ? { health: safeHealth } : {}),
      ...(running ? {} : { stale: true, error: `bridge health check failed on port ${d.port} (HTTP ${res.status}); expected pid ${d.pid} with ok=true.` }),
    };
  } catch (error) {
    return { ...base, ...info, stale: true, error: `discovery file is stale (no /health on port ${d.port}): ${redactSecrets((error as Error).message, d.token)}` };
  }
}

async function verifyBridgeHealth(d: Discovery): Promise<void> {
  const redact = (text: string) => redactSecrets(text, d.token);
  let res: { status: number; text: string };
  try {
    res = await requestLocalBridge({
      port: d.port,
      method: "GET",
      path: "/health",
      timeoutMs: 5000,
      maxBytes: MAX_BRIDGE_HEALTH_BYTES,
    });
  } catch (error) {
    throw new Error(`OmniSynth bridge on port ${d.port} did not answer /health (${redact((error as Error).message)}); the app may have quit.`);
  }
  let rawHealth: unknown;
  try {
    rawHealth = JSON.parse(res.text);
  } catch {
    rawHealth = {};
  }
  const health = rawHealth && typeof rawHealth === "object" && !Array.isArray(rawHealth) ? (rawHealth as Record<string, unknown>) : {};
  const ok = res.status >= 200 && res.status < 300;
  const verified = ok && health.ok === true && health.pid === d.pid && typeof health.version === "string" && health.version === d.version;
  if (!verified) {
    throw new Error(`OmniSynth bridge health check failed on port ${d.port} (HTTP ${res.status}); refusing to send credentials to an unverified listener.`);
  }
}

async function authed<T>(method: "GET" | "POST", path: string, body?: unknown, timeoutMs = 120_000): Promise<{ status: number; body: T; redact: (text: string) => string; redactDeep: <V>(v: V) => V }> {
  const d = readDiscovery();
  if (!d) throw new Error("OmniSynth is not running (no bridge discovery file). Open the app first.");
  await verifyBridgeHealth(d);
  const redact = (text: string) => redactSecrets(text, d.token);
  const redactDeep = <V>(v: V): V => redactSecretsDeep(v, d.token);
  let res: { status: number; text: string };
  try {
    res = await requestLocalBridge({
      port: d.port,
      method,
      path,
      headers: { Authorization: `Bearer ${d.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      timeoutMs,
      maxBytes: MAX_BRIDGE_RESPONSE_BYTES,
    });
  } catch (error) {
    throw new Error(`OmniSynth bridge on port ${d.port} did not answer (${redact((error as Error).message)}); the app may have quit.`);
  }
  const text = res.text;
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, body: parsed as T, redact, redactDeep };
}

export async function bridgeTools(): Promise<Array<{ name: string; description: string; parameters?: unknown }>> {
  const r = await authed<Array<{ name: string; description: string; parameters?: unknown }> | { tools?: Array<{ name: string; description: string }> }>("GET", "/tools");
  if (r.status !== 200) throw new Error(`GET /tools: HTTP ${r.status} ${r.redact(JSON.stringify(r.body).slice(0, 4096)).slice(0, 300)}`);
  const list = Array.isArray(r.body) ? r.body : r.body && typeof r.body === "object" && Array.isArray(r.body.tools) ? r.body.tools : [];
  return r.redactDeep(list);
}

export async function bridgeCall(tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const safeTool = assertSafePathSegment(tool, "tool name");
  const r = await authed<{ ok: boolean; result?: unknown; error?: string }>("POST", `/tools/${encodeURIComponent(safeTool)}`, args);
  if (typeof r.body !== "object" || r.body === null || Array.isArray(r.body)) return { ok: false, error: `HTTP ${r.status}: ${r.redact(String(r.body).slice(0, 4096)).slice(0, 300)}` };
  return r.redactDeep(r.body);
}

export async function bridgeState(): Promise<unknown> {
  const r = await authed("GET", "/state");
  if (r.status !== 200) throw new Error(`GET /state: HTTP ${r.status} ${r.redact(JSON.stringify(r.body).slice(0, 4096)).slice(0, 300)}`);
  return r.redactDeep(r.body);
}

export async function bridgeGenerate(prompt: string, opts: { attachments?: string[]; mode?: "new" | "iterate"; wait?: boolean }): Promise<{ ok: boolean; summary?: string; error?: string; accepted?: boolean }> {
  const r = await authed<{ ok: boolean; summary?: string; error?: string; accepted?: boolean }>(
    "POST",
    "/generate",
    { prompt, attachments: (opts.attachments ?? []).map((path) => ({ path })), mode: opts.mode ?? "new", source: "omnisynth-cli", wait: opts.wait !== false },
    16 * 60_000,
  );
  if (typeof r.body !== "object" || !r.body || Array.isArray(r.body)) return { ok: false, error: `HTTP ${r.status}: ${r.redact(String(r.body ?? "").slice(0, 4096)).slice(0, 300)}` };
  return r.redactDeep(r.body);
}
