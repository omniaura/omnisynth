/**
 * Client for the running desktop app's local bridge (docs/DITTO_DESKTOP.md).
 * Reads the discovery file, checks /health, and calls the authenticated
 * routes. The bearer token is read from the 0600 discovery file and never
 * printed.
 */
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { discoveryPath } from "../shared/bridge-discovery.ts";
import { readBoundedResponseJson, readBoundedResponseText } from "../shared/http.ts";
import { redactSecrets } from "../shared/redact.ts";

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
  const candidates = process.platform === "darwin" ? ["/Applications/OmniSynth.app", `${process.env.HOME}/Applications/OmniSynth.app`] : [];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function isValidBridgePort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function readDiscovery(): Discovery | null {
  const path = discoveryPath();
  let fd: number | undefined;
  try {
    const pre = lstatSync(path);
    if (pre.isSymbolicLink() || !pre.isFile() || pre.size > MAX_DISCOVERY_BYTES) return null;
    const flags =
      constants.O_RDONLY |
      (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0) |
      (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0);
    fd = openSync(path, flags);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_DISCOVERY_BYTES) return null;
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
    return isValidBridgePort(d.port) && typeof d.token === "string" && d.token.trim().length > 0 && !/[\r\n]/.test(d.token) ? d : null;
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
  const home = process.env.HOME?.replace(/[/\\]+$/, "");
  const displayFile = home && (file === home || file.startsWith(`${home}/`) || file.startsWith(`${home}\\`)) ? `~${file.slice(home.length)}` : file;
  const base: BridgeStatus = { discoveryFile: displayFile, discovered: Boolean(d), running: false, installedApp: installedApp() };
  if (!d) return { ...base, error: "OmniSynth is not running (no bridge discovery file)." };
  const info = { port: d.port, pid: d.pid, version: d.version, startedAt: d.startedAt, protocol: d.protocol };
  try {
    const res = await fetch(`http://127.0.0.1:${d.port}/health`, {
      headers: { Authorization: `Bearer ${d.token}` },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    const rawHealth: unknown = await readBoundedResponseJson(res, MAX_BRIDGE_HEALTH_BYTES);
    const health = rawHealth && typeof rawHealth === "object" && !Array.isArray(rawHealth) ? (rawHealth as Record<string, unknown>) : {};
    // A bridge that is shutting down still answers /health but without its version.
    const running = res.ok && health.ok === true && health.pid === d.pid && typeof health.version === "string" && health.version === d.version;
    return { ...base, ...info, running, health, ...(running ? {} : { stale: true, error: `bridge health check failed on port ${d.port} (HTTP ${res.status}); expected pid ${d.pid} with ok=true.` }) };
  } catch (error) {
    return { ...base, ...info, stale: true, error: `discovery file is stale (no /health on port ${d.port}): ${redactSecrets((error as Error).message, d.token)}` };
  }
}

async function authed<T>(method: "GET" | "POST", path: string, body?: unknown, timeoutMs = 120_000): Promise<{ status: number; body: T; redact: (text: string) => string }> {
  const d = readDiscovery();
  if (!d) throw new Error("OmniSynth is not running (no bridge discovery file). Open the app first.");
  const redact = (text: string) => redactSecrets(text, d.token);
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${d.port}${path}`, {
      method,
      headers: { Authorization: `Bearer ${d.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`OmniSynth bridge on port ${d.port} did not answer (${redact((error as Error).message)}); the app may have quit.`);
  }
  const text = await readBoundedResponseText(res, MAX_BRIDGE_RESPONSE_BYTES);
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, body: parsed as T, redact };
}

export async function bridgeTools(): Promise<Array<{ name: string; description: string; parameters?: unknown }>> {
  const r = await authed<Array<{ name: string; description: string; parameters?: unknown }> | { tools?: Array<{ name: string; description: string }> }>("GET", "/tools");
  if (r.status !== 200) throw new Error(`GET /tools: HTTP ${r.status} ${r.redact(JSON.stringify(r.body).slice(0, 4096)).slice(0, 300)}`);
  return Array.isArray(r.body) ? r.body : r.body && typeof r.body === "object" && Array.isArray(r.body.tools) ? r.body.tools : [];
}

export async function bridgeCall(tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const r = await authed<{ ok: boolean; result?: unknown; error?: string }>("POST", `/tools/${encodeURIComponent(tool)}`, args);
  if (typeof r.body !== "object" || r.body === null || Array.isArray(r.body)) return { ok: false, error: `HTTP ${r.status}: ${r.redact(String(r.body).slice(0, 4096)).slice(0, 300)}` };
  if (typeof r.body.error === "string") return { ...r.body, error: r.redact(r.body.error) };
  return r.body;
}

export async function bridgeState(): Promise<unknown> {
  const r = await authed("GET", "/state");
  if (r.status !== 200) throw new Error(`GET /state: HTTP ${r.status} ${r.redact(JSON.stringify(r.body).slice(0, 4096)).slice(0, 300)}`);
  return r.body;
}

export async function bridgeGenerate(prompt: string, opts: { attachments?: string[]; mode?: "new" | "iterate"; wait?: boolean }): Promise<{ ok: boolean; summary?: string; error?: string; accepted?: boolean }> {
  const r = await authed<{ ok: boolean; summary?: string; error?: string; accepted?: boolean }>(
    "POST",
    "/generate",
    { prompt, attachments: (opts.attachments ?? []).map((path) => ({ path })), mode: opts.mode ?? "new", source: "omnisynth-cli", wait: opts.wait !== false },
    16 * 60_000,
  );
  if (typeof r.body !== "object" || !r.body || Array.isArray(r.body)) return { ok: false, error: `HTTP ${r.status}: ${r.redact(String(r.body ?? "").slice(0, 4096)).slice(0, 300)}` };
  if (typeof r.body.error === "string") return { ...r.body, error: r.redact(r.body.error) };
  return r.body;
}
