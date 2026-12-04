/**
 * Client for the running desktop app's local bridge (docs/DITTO_DESKTOP.md).
 * Reads the discovery file, checks /health, and calls the authenticated
 * routes. The bearer token is read from the 0600 discovery file and never
 * printed.
 */
import { existsSync, readFileSync } from "node:fs";
import { discoveryPath } from "../shared/bridge-discovery.ts";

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

export function readDiscovery(): Discovery | null {
  const path = discoveryPath();
  if (!existsSync(path)) return null;
  try {
    const d = JSON.parse(readFileSync(path, "utf8")) as Discovery;
    return Number.isInteger(d.port) && typeof d.token === "string" ? d : null;
  } catch {
    return null;
  }
}

export async function bridgeStatus(): Promise<BridgeStatus> {
  const file = discoveryPath();
  const d = readDiscovery();
  const base: BridgeStatus = { discoveryFile: file.replace(process.env.HOME ?? "\u0000", "~"), discovered: Boolean(d), running: false, installedApp: installedApp() };
  if (!d) return { ...base, error: "OmniSynth is not running (no bridge discovery file)." };
  const info = { port: d.port, pid: d.pid, version: d.version, startedAt: d.startedAt, protocol: d.protocol };
  try {
    const res = await fetch(`http://127.0.0.1:${d.port}/health`, { headers: { Authorization: `Bearer ${d.token}` }, signal: AbortSignal.timeout(2000) });
    const health = (await res.json()) as Record<string, unknown>;
    // A bridge that is shutting down still answers /health but without its version.
    const running = res.ok && health.ok === true && health.pid === d.pid && typeof health.version === "string" && health.version === d.version;
    return { ...base, ...info, running, health, ...(running ? {} : { stale: true, error: `bridge health check failed on port ${d.port} (HTTP ${res.status}); expected pid ${d.pid} with ok=true.` }) };
  } catch (error) {
    return { ...base, ...info, stale: true, error: `discovery file is stale (no /health on port ${d.port}): ${(error as Error).message}` };
  }
}

async function authed<T>(method: "GET" | "POST", path: string, body?: unknown, timeoutMs = 120_000): Promise<{ status: number; body: T }> {
  const d = readDiscovery();
  if (!d) throw new Error("OmniSynth is not running (no bridge discovery file). Open the app first.");
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${d.port}${path}`, {
      method,
      headers: { Authorization: `Bearer ${d.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`OmniSynth bridge on port ${d.port} did not answer (${(error as Error).message}); the app may have quit.`);
  }
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, body: parsed as T };
}

export async function bridgeTools(): Promise<Array<{ name: string; description: string; parameters?: unknown }>> {
  const r = await authed<Array<{ name: string; description: string; parameters?: unknown }> | { tools?: Array<{ name: string; description: string }> }>("GET", "/tools");
  if (r.status !== 200) throw new Error(`GET /tools: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return Array.isArray(r.body) ? r.body : (r.body.tools ?? []);
}

export async function bridgeCall(tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const r = await authed<{ ok: boolean; result?: unknown; error?: string }>("POST", `/tools/${encodeURIComponent(tool)}`, args);
  if (typeof r.body !== "object" || r.body === null) return { ok: false, error: `HTTP ${r.status}: ${String(r.body).slice(0, 300)}` };
  return r.body;
}

export async function bridgeState(): Promise<unknown> {
  const r = await authed("GET", "/state");
  if (r.status !== 200) throw new Error(`GET /state: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body;
}

export async function bridgeGenerate(prompt: string, opts: { attachments?: string[]; mode?: "new" | "iterate"; wait?: boolean }): Promise<{ ok: boolean; summary?: string; error?: string; accepted?: boolean }> {
  const r = await authed<{ ok: boolean; summary?: string; error?: string; accepted?: boolean }>(
    "POST",
    "/generate",
    { prompt, attachments: (opts.attachments ?? []).map((path) => ({ path })), mode: opts.mode ?? "new", source: "omnisynth-cli", wait: opts.wait !== false },
    16 * 60_000,
  );
  return typeof r.body === "object" && r.body ? r.body : { ok: false, error: `HTTP ${r.status}` };
}
