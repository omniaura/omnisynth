import { app } from "electron";
import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_DRIVERS, agentProviderId, changesExecution, DRIVER_INFO, isSafeAgentConfigPath, MAX_AGENT_INSTANCES, parseAgentInstance, redactInstance, restoreRedacted, withDefaultInstances,
  type AgentHealth, type AgentInstance, type AgentRunRequest, type AgentStatus,
} from "../shared/agents.ts";
import type { ProviderInfo } from "../shared/ipc";
import { directCommand } from "../cli/env.ts";
import { agentEnvironment, findSafeAgentBinary, removeWorkDir, runAgent, withPrivateTemp } from "./agent-runner.ts";
import { ensurePrivateDirNoFollow, isQaCredentialsIsolated, resolveTrustedUserHome } from "./ipc-guard";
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

const checks = new Map<string, { at: number; health: Promise<AgentHealth> }>();

function signedIn(instance: AgentInstance, binary: string, env: NodeJS.ProcessEnv): Promise<AgentHealth> {
  const command = STATUS_COMMAND[instance.driver];
  // A gateway key in the settings means the agent's own sign-in is not used.
  if (!command || instance.environment.length) return Promise.resolve("installed");
  const cached = checks.get(instance.id);
  if (cached && Date.now() - cached.at < HEALTH_TTL_MS) return cached.health;
  const health = new Promise<AgentHealth>((resolve) => {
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
    execFile(program.file, program.args, { cwd: dir, env: withPrivateTemp(agentEnvironment(env, instance), dir), windowsHide: true, timeout: 6000, maxBuffer: 256 * 1024 }, (error, stdout, stderr) => {
      void removeWorkDir(dir);
      if (command.signedOut.test(`${stdout}\n${stderr}`)) resolve("signin");
      else resolve(error ? "installed" : "ready");
    });
  });
  checks.set(instance.id, { at: Date.now(), health });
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
  if (refresh) checks.clear();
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

let saveQueue: Promise<void> = Promise.resolve();

/** `approve` shows the exact program before OmniSynth will ever run something other than a built-in agent's own command. */
export function saveAgent(raw: unknown, approve: (instance: AgentInstance) => Promise<boolean>): Promise<void> {
  const work = async () => {
    const parsed = parseAgentInstance(raw, process.platform);
    const previous = all().find((instance) => instance.id === parsed.id);
    if (previous && previous.driver !== parsed.driver) throw new Error("That id belongs to another provider");
    const next = restoreRedacted(parsed, previous);
    if (changesExecution(next, previous) && !await approve(next)) throw new Error("Not saved");
    const stored = load().filter((instance) => instance.id !== next.id);
    if (stored.length >= MAX_AGENT_INSTANCES) throw new Error(`OmniSynth keeps at most ${MAX_AGENT_INSTANCES} providers`);
    setSecret(STORE_KEY, JSON.stringify([...stored, next]));
    checks.delete(next.id);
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
    checks.delete(id);
  };
  const next = saveQueue.then(work, work);
  saveQueue = next.catch(() => undefined);
  return next;
}

const running = new Map<string, AbortController>();
export function cancelAgent(runId: string): void { running.get(runId)?.abort(); }
export function cancelAllAgents(): void { for (const controller of running.values()) controller.abort(); }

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
    return await runAgent({
      instance, binary, env, mcpUrl: session.url, token: session.token, signal: controller.signal,
      request: { ...request, model: request.model || instance.config.model }, onText: options.onText,
      askPermission: (description) => options.askPermission(instance, description),
      workDirBase: privateAgentWorkDirBase(),
    });
  } catch (error) {
    // A sign-in problem found mid-run should show in Settings straight away.
    checks.delete(instance.id);
    throw error;
  } finally {
    session?.close();
    running.delete(request.runId);
  }
}
