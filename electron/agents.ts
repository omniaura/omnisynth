import { app } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_DRIVERS, agentEndpointAsUrl, agentProviderId, changesExecution, DRIVER_INFO, isAgentEndpointEnvName, isSafeAgentConfigPath, MAX_AGENT_INSTANCES, parseAgentInstance, redactInstance, restoreRedacted, withDefaultInstances,
  type AgentHealth, type AgentInstance, type AgentRunRequest, type AgentStatus,
} from "../shared/agents.ts";
import type { ProviderInfo } from "../shared/ipc";
import { directCommand } from "../cli/env.ts";
import { agentEnvironment, findSafeAgentBinary, removeWorkDir, runAgent, withPrivateTemp } from "./agent-runner.ts";
import { ensurePrivateDirNoFollow, isBlockedLoopbackPortUrl, isQaCredentialsIsolated, resolveTrustedUserHome } from "./ipc-guard";
import { loginEnv, warmLoginEnv } from "./providers";
import { getSecret, setSecret } from "./secrets";

/** Agent provider settings, sign-in detection and runs. Settings live in the encrypted store because they can hold keys. */
const STORE_KEY = "agents.instances";
const HEALTH_TTL_MS = 30_000;

let allowInQa = false;
/** Unpackaged QA only: let a disposable profile use the developer's installed agents. */
export function allowAgentsInQa(): void { allowInQa = true; }
const disabled = () => isQaCredentialsIsolated() && !allowInQa;
const environment = () => isQaCredentialsIsolated() ? process.env : loginEnv();

/**
 * Private `0700` parent directory under `userData` for ephemeral agent working directories,
 * avoiding attacker-controlled `TMPDIR` or world-writable `/tmp` ancestors that ACP agents
 * could walk upward to load project configs or hooks. Fails closed on symlink tampering.
 */
function privateAgentWorkDirBase(): string {
  const base = join(app.getPath("userData"), "agent-runs");
  ensurePrivateDirNoFollow(base);
  return base;
}

function load(): AgentInstance[] {
  const raw = getSecret(STORE_KEY);
  if (!raw) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  // One damaged entry must not hide the others. Keep cross-platform stored records intact so a
  // legacy path is surfaced in Settings (not silently dropped on upgrade) while status(),
  // findBinary(), agentEnvironment(), and startAgent() refuse to run platform-invalid paths.
  return parsed.slice(0, MAX_AGENT_INSTANCES).flatMap((item) => { try { return [parseAgentInstance(item)]; } catch { return []; } });
}

const all = () => withDefaultInstances(load());

/** Resolve to a verified canonical full path so a run never depends on CWD or writable symlink dirs. */
export function findBinary(instance: AgentInstance, env: NodeJS.ProcessEnv): string | null {
  return findSafeAgentBinary(instance, env, resolveTrustedUserHome);
}

const STATUS_COMMAND: Partial<Record<AgentInstance["driver"], { args: string[]; signedOut: RegExp }>> = {
  claudeAgent: { args: ["auth", "status"], signedOut: /"loggedIn"\s*:\s*false/ },
  codex: { args: ["login", "status"], signedOut: /not logged in/i },
  cursor: { args: ["status"], signedOut: /not logged in/i },
};

const completedChecks = new Map<string, { at: number; health: AgentHealth }>();
const inFlightChecks = new Map<string, Promise<AgentHealth>>();
const activeCheckProcs = new Set<{ child: ChildProcess; dir: string; abort: () => void }>();
const MAX_CONCURRENT_HEALTH_CHECKS = 4;
const HEALTH_CHECK_TIMEOUT_MS = 6_000;
const HEALTH_CHECK_MAX_BYTES = 256 * 1024;
let activeHealthCheckSlots = 0;
let probeEpoch = 0;
const healthCheckQueue: Array<() => void> = [];

function withHealthCheckSlot<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      activeHealthCheckSlots++;
      task().then(resolve, reject).finally(() => {
        activeHealthCheckSlots--;
        const next = healthCheckQueue.shift();
        if (next) next();
      });
    };
    if (activeHealthCheckSlots < MAX_CONCURRENT_HEALTH_CHECKS) start();
    else healthCheckQueue.push(start);
  });
}

function invalidateDriverChecks(driver: AgentInstance["driver"]): void {
  const prefix = `${driver}\0`;
  for (const key of completedChecks.keys()) {
    if (key.startsWith(prefix)) completedChecks.delete(key);
  }
}

function killProbeProcess(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) return;
  const signal = (sig: NodeJS.Signals) => {
    try {
      if (process.platform === "win32") child.kill();
      else process.kill(-pid, sig);
    } catch {
      try { child.kill(sig); } catch { /* already exited */ }
    }
  };
  signal("SIGTERM");
  if (process.platform !== "win32") {
    const escalate = setTimeout(() => {
      if (child.exitCode == null && child.signalCode == null) signal("SIGKILL");
    }, 1500);
    escalate.unref();
    const clear = () => clearTimeout(escalate);
    child.once("exit", clear);
    child.once("close", clear);
  }
}

function signedIn(instance: AgentInstance, binary: string, env: NodeJS.ProcessEnv): Promise<AgentHealth> {
  const command = STATUS_COMMAND[instance.driver];
  // A gateway key in the settings means the agent's own sign-in is not used.
  if (!command || instance.environment.length) return Promise.resolve("installed");
  const key = `${instance.driver}\0${binary}\0${instance.config.homePath ?? ""}`;
  const cached = completedChecks.get(key);
  if (cached && Date.now() - cached.at < HEALTH_TTL_MS) return Promise.resolve(cached.health);
  const existing = inFlightChecks.get(key);
  if (existing) return existing;
  const epoch = probeEpoch;
  const health = withHealthCheckSlot(() => new Promise<AgentHealth>((resolve) => {
    if (epoch !== probeEpoch) {
      resolve("installed");
      return;
    }
    let dir = "";
    try {
      dir = mkdtempSync(join(privateAgentWorkDirBase(), "omnisynth-agent-check-"));
      if (process.platform !== "win32") chmodSync(dir, 0o700);
    } catch {
      if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore cleanup errors */ } }
      resolve("installed");
      return;
    }
    let program: { file: string; args: string[] };
    try {
      program = directCommand(binary, command.args, env.PATH);
    } catch {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore cleanup errors */ }
      resolve("installed");
      return;
    }
    let settled = false;
    let outputBytes = 0;
    let stdout = "";
    let stderr = "";
    let child: ChildProcess;
    try {
      child = spawn(program.file, program.args, {
        cwd: dir,
        env: withPrivateTemp(agentEnvironment(env, instance, "", process.platform, blockedLoopbackPortsProvider()), dir),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
      });
    } catch {
      void removeWorkDir(dir);
      resolve("installed");
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: AgentHealth) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      activeCheckProcs.delete(entry);
      void removeWorkDir(dir);
      resolve(result);
    };
    const abort = () => {
      killProbeProcess(child);
      finish("installed");
    };
    const entry = { child, dir, abort };
    activeCheckProcs.add(entry);
    timer = setTimeout(abort, HEALTH_CHECK_TIMEOUT_MS);
    timer.unref();
    const capture = (which: "out" | "err") => (chunk: Buffer) => {
      if (settled) return;
      outputBytes += chunk.byteLength;
      if (outputBytes > HEALTH_CHECK_MAX_BYTES) {
        abort();
        return;
      }
      const text = chunk.toString("utf8");
      if (which === "out") stdout += text;
      else stderr += text;
    };
    child.stdout?.on("data", capture("out"));
    child.stderr?.on("data", capture("err"));
    child.once("error", () => finish("installed"));
    child.once("close", (code, sig) => {
      if (command.signedOut.test(`${stdout}\n${stderr}`)) finish("signin");
      else finish(code === 0 && !sig ? "ready" : "installed");
    });
  })).then((result) => {
    if (inFlightChecks.get(key) === health) inFlightChecks.delete(key);
    if (epoch === probeEpoch) completedChecks.set(key, { at: Date.now(), health: result });
    return result;
  });
  inFlightChecks.set(key, health);
  return health;
}

async function status(instance: AgentInstance, env: NodeJS.ProcessEnv): Promise<AgentStatus> {
  const info = DRIVER_INFO[instance.driver];
  const view = redactInstance(instance);
  if (!instance.enabled) return { ...view, health: "off", note: "Turned off" };
  if (instance.config.homePath && !isSafeAgentConfigPath(instance.config.homePath, process.platform)) {
    return { ...view, health: "missing", note: "Settings folder must be a full path for this computer" };
  }
  const binary = disabled() ? null : findBinary(instance, env);
  if (!binary) return { ...view, health: "missing", note: instance.config.binaryPath ? "Nothing runs at that path" : `Not on this computer yet` };
  const health = await signedIn(instance, binary, env);
  return {
    ...view, health,
    note: health === "signin" ? `Sign in by running “${info.signIn}” in ${process.platform === "win32" ? "a terminal" : "Terminal"}` : health === "ready" ? `Signed in · uses ${info.plan}` : `Installed · uses ${info.plan}`,
  };
}

export async function listAgents(refresh = false): Promise<AgentStatus[]> {
  if (refresh) completedChecks.clear();
  if (!disabled()) await warmLoginEnv();
  const env = environment();
  return Promise.all(all().map((instance) => status(instance, env)));
}

/** Agents as entries in the same provider list as the API-based options. */
export async function agentProviders(): Promise<ProviderInfo[]> {
  return (await listAgents()).filter((agent) => agent.health !== "off").map((agent) => ({
    id: agentProviderId(agent.id), label: agent.displayName, baseUrl: "",
    authenticated: agent.health === "ready" || agent.health === "installed",
    source: DRIVER_INFO[agent.driver].plan, defaultModel: agent.config.model, note: agent.note,
  }));
}

let blockedLoopbackPortsProvider: () => ReadonlyArray<number | null | undefined> = () => [];
/** Register OmniSynth's own local ports (bridge/QA) so custom agent endpoint URLs cannot target them. */
export function setAgentBlockedLoopbackPorts(provider: () => ReadonlyArray<number | null | undefined>): void {
  blockedLoopbackPortsProvider = provider;
}

function assertAgentEndpointsSafe(instance: AgentInstance): void {
  const blocked = blockedLoopbackPortsProvider();
  if (!blocked.length) return;
  for (const { name, value } of instance.environment) {
    if (value && isAgentEndpointEnvName(name) && isBlockedLoopbackPortUrl(agentEndpointAsUrl(value), blocked)) {
      throw new Error(`${name} cannot target OmniSynth's local server port`);
    }
  }
}

let saveQueue: Promise<void> = Promise.resolve();

/** `approve` shows the exact program before OmniSynth will ever run something other than a built-in agent's own command. */
export function saveAgent(raw: unknown, approve: (instance: AgentInstance) => Promise<boolean>): Promise<void> {
  const work = async () => {
    const parsed = parseAgentInstance(raw, process.platform);
    const previous = all().find((instance) => instance.id === parsed.id);
    if (previous && previous.driver !== parsed.driver) throw new Error("That id belongs to another provider");
    const next = restoreRedacted(parsed, previous);
    assertAgentEndpointsSafe(next);
    if (changesExecution(next, previous) && !await approve(next)) throw new Error("Not saved");
    const stored = load().filter((instance) => instance.id !== next.id);
    if (stored.length >= MAX_AGENT_INSTANCES) throw new Error(`OmniSynth keeps at most ${MAX_AGENT_INSTANCES} providers`);
    setSecret(STORE_KEY, JSON.stringify([...stored, next]));
    invalidateDriverChecks(next.driver);
  };
  const next = saveQueue.then(work, work);
  saveQueue = next.catch(() => undefined);
  return next;
}

export function removeAgent(id: string, approve?: (instance: AgentInstance) => Promise<boolean>): Promise<void> {
  const work = async () => {
    const previous = load().find((instance) => instance.id === id);
    if (!previous) return;
    const isBuiltIn = (AGENT_DRIVERS as readonly string[]).includes(id) && id !== "acp";
    if (isBuiltIn && approve) {
      const next = withDefaultInstances(load().filter((instance) => instance.id !== id)).find((instance) => instance.id === id);
      if (next && changesExecution(next, previous) && !await approve(next)) throw new Error("Not saved");
    }
    setSecret(STORE_KEY, JSON.stringify(load().filter((instance) => instance.id !== id)));
    invalidateDriverChecks(previous.driver);
  };
  const next = saveQueue.then(work, work);
  saveQueue = next.catch(() => undefined);
  return next;
}

const running = new Map<string, AbortController>();
export function cancelAgent(runId: string): void { running.get(runId)?.abort(); }
export function cancelAllAgents(): void {
  probeEpoch++;
  completedChecks.clear();
  inFlightChecks.clear();
  for (const controller of running.values()) controller.abort();
  for (const entry of [...activeCheckProcs]) entry.abort();
}

export async function startAgent(request: AgentRunRequest, options: {
  openSession: (runId: string) => { url: string; token: string; close: () => void };
  onText: (text: string) => void;
  askPermission: (instance: AgentInstance, description: string) => Promise<boolean>;
}): Promise<string> {
  if (disabled()) throw new Error("Installed agents are turned off in this disposable QA profile.");
  if (running.size) throw new Error("An agent is already working. Stop it first.");
  const instance = all().find((item) => item.id === request.instanceId && item.enabled);
  if (!instance) throw new Error("That agent is not set up any more. Choose another in Settings.");
  if (instance.config.homePath && !isSafeAgentConfigPath(instance.config.homePath, process.platform)) {
    throw new Error(`${instance.displayName} has a settings folder path that is not valid on this computer. Update it in Settings.`);
  }
  const controller = new AbortController();
  running.set(request.runId, controller);
  let session: ReturnType<typeof options.openSession> | undefined;
  try {
    await warmLoginEnv();
    const env = environment();
    const binary = findBinary(instance, env);
    if (!binary) throw new Error(`${instance.displayName} is not installed on this computer.`);
    session = options.openSession(request.runId);
    assertAgentEndpointsSafe(instance);
    return await runAgent({
      instance, binary, env, mcpUrl: session.url, token: session.token, signal: controller.signal,
      request: { ...request, model: request.model || instance.config.model }, onText: options.onText,
      askPermission: (description) => options.askPermission(instance, description),
      workDirBase: privateAgentWorkDirBase(),
      blockedLoopbackPorts: blockedLoopbackPortsProvider(),
    });
  } catch (error) {
    // A sign-in problem found mid-run should show in Settings straight away.
    invalidateDriverChecks(instance.driver);
    throw error;
  } finally {
    session?.close();
    running.delete(request.runId);
  }
}
