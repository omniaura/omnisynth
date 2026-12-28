import { execFile } from "node:child_process";
import { accessSync, constants, realpathSync, statSync, type Stats } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import {
  AGENT_DRIVERS, agentProviderId, changesExecution, DRIVER_INFO, MAX_AGENT_INSTANCES, parseAgentInstance, redactInstance, restoreRedacted, withDefaultInstances,
  type AgentHealth, type AgentInstance, type AgentRunRequest, type AgentStatus,
} from "../shared/agents.ts";
import type { ProviderInfo } from "../shared/ipc";
import { agentEnvironment, runAgent } from "./agent-runner.ts";
import { isQaCredentialsIsolated, resolveTrustedUserHome } from "./ipc-guard";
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

function load(): AgentInstance[] {
  const raw = getSecret(STORE_KEY);
  if (!raw) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  // One damaged entry must not hide the others.
  return parsed.slice(0, MAX_AGENT_INSTANCES).flatMap((item) => { try { return [parseAgentInstance(item)]; } catch { return []; } });
}

const all = () => withDefaultInstances(load());

function isOwnedByCurrentOrRoot(st: Stats): boolean {
  if (process.platform === "win32" || typeof process.getuid !== "function") return true;
  const uid = process.getuid();
  return st.uid === 0 || st.uid === uid;
}

function isSafeDirStat(st: Stats): boolean {
  if (!st.isDirectory()) return false;
  if (process.platform === "win32") return true;
  if ((st.mode & 0o002) !== 0) return false;
  const isDarwinPrivilegedAdminGroup = process.platform === "darwin" && (st.gid === 0 || st.gid === 80);
  if ((st.mode & 0o020) !== 0 && !isDarwinPrivilegedAdminGroup) return false;
  return isOwnedByCurrentOrRoot(st);
}

function safePathDir(dir: string): boolean {
  try {
    if (!isSafeDirStat(statSync(dir))) return false;
    const canonical = realpathSync(dir);
    return canonical === dir || isSafeDirStat(statSync(canonical));
  } catch { return false; }
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    const st = statSync(path);
    if (!st.isFile()) return false;
    if (process.platform !== "win32" && ((st.mode & 0o022) !== 0 || !isOwnedByCurrentOrRoot(st))) return false;
    const canonical = realpathSync(path);
    const canonSt = canonical === path ? st : statSync(canonical);
    if (!canonSt.isFile()) return false;
    if (process.platform !== "win32" && ((canonSt.mode & 0o022) !== 0 || !isOwnedByCurrentOrRoot(canonSt))) return false;
    return safePathDir(dirname(canonical));
  } catch { return false; }
}

/** Resolve to a full path so a run never depends on the working directory. */
export function findBinary(instance: AgentInstance, env: NodeJS.ProcessEnv): string | null {
  if (instance.config.binaryPath) return executable(instance.config.binaryPath) ? instance.config.binaryPath : null;
  const names = process.platform === "win32" ? [`${DRIVER_INFO[instance.driver].binary}.exe`] : [DRIVER_INFO[instance.driver].binary];
  // A Finder launch can miss these when the login shell could not be read in time.
  // Use the OS account's real home directory rather than a caller-spoofable env.HOME.
  const home = env.HOME ? resolveTrustedUserHome() : "";
  const usual = home ? [join(home, ".local/bin"), join(home, ".bun/bin"), "/opt/homebrew/bin", "/usr/local/bin"] : [];
  for (const dir of [...(env.PATH ?? "").split(delimiter).filter((entry) => entry.startsWith("/") || /^[a-zA-Z]:/.test(entry)), ...usual]) {
    if (!safePathDir(dir)) continue;
    for (const name of names) if (executable(join(dir, name))) return join(dir, name);
  }
  return null;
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
    execFile(binary, command.args, { cwd: tmpdir(), env: agentEnvironment(env, instance), timeout: 6000, maxBuffer: 256 * 1024 }, (error, stdout, stderr) => {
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
  const binary = disabled() ? null : findBinary(instance, env);
  if (!binary) return { ...view, health: "missing", note: instance.config.binaryPath ? "Nothing runs at that path" : `Not on this computer yet` };
  const health = await signedIn(instance, binary, env);
  return {
    ...view, health,
    note: health === "signin" ? `Sign in by running “${info.signIn}” in Terminal` : health === "ready" ? `Signed in · uses ${info.plan}` : `Installed · uses ${info.plan}`,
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
    const parsed = parseAgentInstance(raw);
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
