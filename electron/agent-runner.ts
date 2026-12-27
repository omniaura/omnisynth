/**
 * Runs an installed coding agent as OmniSynth's producer. The agent connects
 * back to the studio over MCP with a token that lives for one run, so it can
 * only use the same music tools the built-in producer has.
 *
 * No Electron imports: the protocol handling is tested directly under Node.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DRIVER_INFO, type AgentInstance, type AgentRunRequest } from "../shared/agents.ts";

export const MCP_SERVER = "omnisynth";
const TOKEN_ENV = "OMNISYNTH_AGENT_TOKEN";
const MAX_LINE_CHARS = 32 * 1024 * 1024;
const MAX_REPLY_CHARS = 200_000;
const RUN_TIMEOUT_MS = 20 * 60_000;
const HANDSHAKE_TIMEOUT_MS = 45_000;

export interface AgentLaunch {
  instance: AgentInstance;
  /** Resolved executable. */
  binary: string;
  env: NodeJS.ProcessEnv;
  mcpUrl: string;
  token: string;
  request: AgentRunRequest;
  signal: AbortSignal;
  onText: (text: string) => void;
  onStatus?: (text: string) => void;
  /** Asked only when an agent wants something other than a studio tool and we cannot refuse it outright. */
  askPermission?: (description: string) => Promise<boolean>;
}

type Json = Record<string, unknown>;
const record = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const string = (value: unknown): string => typeof value === "string" ? value : "";

/** Markers of a parent agent session; inherited, they make a nested agent refuse to start or misreport itself. */
const INHERITED = /^(?:CLAUDECODE|CLAUDE_CODE_(?:ENTRYPOINT|SSE_PORT|SESSION_ID|CHILD_SESSION)|ELECTRON_RUN_AS_NODE|OMNISYNTH_.*|VITE_.*)$/;

export function agentEnvironment(base: NodeJS.ProcessEnv, instance: AgentInstance, token = ""): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) if (value !== undefined && !INHERITED.test(name)) env[name] = value;
  const home = DRIVER_INFO[instance.driver].homeEnv;
  if (home && instance.config.homePath) env[home] = instance.config.homePath;
  for (const { name, value } of instance.environment) env[name] = value;
  if (token) env[TOKEN_ENV] = token;
  return env;
}

export function claudeArguments(launch: Pick<AgentLaunch, "request">, files: { mcp: string; system: string }): string[] {
  return [
    "-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json",
    // No shell, file or web tools: only the studio's MCP server is reachable.
    "--tools", "", "--strict-mcp-config", "--mcp-config", files.mcp, "--allowedTools", `mcp__${MCP_SERVER}`,
    "--setting-sources", "", "--disable-slash-commands", "--no-session-persistence",
    // Someone is listening while it works; quick changes beat long deliberation.
    "--effort", "low",
    "--system-prompt-file", files.system,
    ...(launch.request.model ? ["--model", launch.request.model] : []),
  ];
}

export function codexArguments(launch: Pick<AgentLaunch, "request" | "mcpUrl">, images: string[]): string[] {
  const server = `mcp_servers.${MCP_SERVER}`;
  return [
    "exec", "--json", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "--disable", "shell_tool",
    "-c", 'approval_policy="never"',
    "-c", `${server}.url=${JSON.stringify(launch.mcpUrl)}`,
    "-c", `${server}.bearer_token_env_var=${JSON.stringify(TOKEN_ENV)}`,
    "-c", `${server}.default_tools_approval_mode="approve"`,
    ...(launch.request.model ? ["-m", launch.request.model] : []),
    ...images.flatMap((path) => ["-i", path]),
    "-",
  ];
}

/** `{ text }` to show, `{ error }` to fail, `{ final }` when the turn is over. */
export interface ParsedEvent { text?: string; error?: string; final?: string }

export function parseClaudeEvent(raw: unknown): ParsedEvent {
  const event = record(raw);
  if (event.type === "assistant") {
    const content = record(event.message).content;
    const text = Array.isArray(content) ? content.map(record).filter((part) => part.type === "text").map((part) => string(part.text)).join("") : "";
    return text ? { text } : {};
  }
  if (event.type === "result") return event.is_error === true ? { error: string(event.result) || "Claude could not finish this turn." } : { final: string(event.result) };
  return {};
}

export function parseCodexEvent(raw: unknown): ParsedEvent {
  const event = record(raw);
  if (event.type === "item.completed") {
    const item = record(event.item);
    return item.type === "agent_message" ? { text: string(item.text) } : {};
  }
  if (event.type === "turn.completed") return { final: "" };
  if (event.type === "turn.failed") return { error: string(record(event.error).message) || "Codex could not finish this turn." };
  return {};
}

/**
 * Whether an ACP permission request is for one of our own tools. Titles are
 * model-influenced text (a shell command can contain "omnisynth"), so only
 * structured fields the agent itself fills in count. `seen` is the merged
 * history of this tool call: Cursor names the server in an earlier update.
 */
export function isStudioToolCall(driver: AgentInstance["driver"], seen: Json): boolean {
  const input = record(seen.rawInput);
  if (driver === "antigravity") return seen.name === "call_mcp_tool" && input.ServerName === MCP_SERVER;
  if (driver === "cursor") {
    return seen.kind === "other" && input.providerIdentifier === MCP_SERVER && typeof input.toolName === "string"
      && Object.keys(input).every((key) => ["providerIdentifier", "toolName", "args"].includes(key));
  }
  return false;
}

/** Turn a raw agent failure into something a person can act on. */
export function explainFailure(instance: AgentInstance, detail: string): string {
  const info = DRIVER_INFO[instance.driver];
  const clean = detail.replace(/\u001b\[[0-9;]*m/g, "").replace(/\s+/g, " ").trim();
  if (/\b401\b|unauthori[sz]ed|not (?:logged|signed) in|log ?in again|sign(?:ed)? in again|refresh token|authentication required|invalid api key|please run \/login/i.test(clean)) {
    return `${instance.displayName} needs you to sign in again.${info.signIn ? ` Open Terminal, run “${info.signIn}”, then send your message again.` : ""}`;
  }
  if (/usage limit|rate.?limit|quota|\b429\b|limit reached|out of credits/i.test(clean)) {
    return `${instance.displayName} has reached its usage limit. Wait for it to reset or choose another agent in Settings. (${clean.slice(0, 200)})`;
  }
  return `${instance.displayName} stopped: ${clean.slice(0, 400) || "it closed without an answer."}`;
}

function lines(child: ChildProcessWithoutNullStreams, onLine: (value: unknown) => void): void {
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line) continue;
      let value: unknown;
      try { value = JSON.parse(line); } catch { continue; } // Progress text some agents print.
      onLine(value);
    }
    if (buffer.length > MAX_LINE_CHARS) stop(child);
  });
}

function stop(child: ChildProcessWithoutNullStreams): void {
  const signal = (name: NodeJS.Signals) => {
    try {
      // The agent leads its own process group, so helpers it started stop too.
      if (child.pid && process.platform !== "win32") process.kill(-child.pid, name);
      else child.kill(name);
    } catch { /* already gone */ }
  };
  signal("SIGTERM");
  setTimeout(() => signal("SIGKILL"), 1500).unref();
}

export async function runAgent(launch: AgentLaunch): Promise<string> {
  if (launch.signal.aborted) throw new Error("cancelled");
  const dir = mkdtempSync(join(tmpdir(), "omnisynth-agent-"));
  let child: ChildProcessWithoutNullStreams | undefined;
  const timeout = AbortSignal.timeout(RUN_TIMEOUT_MS);
  try {
    const { driver } = launch.instance;
    const start = (args: string[]) => {
      child = spawn(launch.binary, args, {
        cwd: dir, env: agentEnvironment(launch.env, launch.instance, launch.token),
        stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32",
      });
      child.stdin.on("error", () => { /* reported by the exit handler */ });
      return child;
    };
    const work = driver === "claudeAgent" ? runClaude(launch, dir, start)
      : driver === "codex" ? runCodex(launch, dir, start)
      : runAcp(launch, dir, start);
    const reply = await Promise.race([work, new Promise<never>((_, reject) => {
      launch.signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
      timeout.addEventListener("abort", () => reject(new Error(`${launch.instance.displayName} took longer than 20 minutes, so it was stopped.`)), { once: true });
    })]);
    return reply.slice(0, MAX_REPLY_CHARS);
  } finally {
    if (child) stop(child);
    rmSync(dir, { recursive: true, force: true });
  }
}

type Start = (args: string[]) => ChildProcessWithoutNullStreams;

/** One request in on stdin, JSON lines out until a final or failed event. */
function streamTurn(launch: AgentLaunch, child: ChildProcessWithoutNullStreams, input: string, parse: (raw: unknown) => ParsedEvent): Promise<string> {
  return new Promise((resolve, reject) => {
    let last = "";
    let errors = "";
    const fail = (detail: string) => reject(new Error(explainFailure(launch.instance, detail)));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => { errors = (errors + chunk).slice(-4000); });
    child.on("error", (error) => fail(error.message));
    child.on("close", () => fail(errors));
    lines(child, (raw) => {
      const event = parse(raw);
      if (event.text) { last = event.text; launch.onText(event.text); }
      if (event.error !== undefined) fail(event.error);
      if (event.final !== undefined) resolve(event.final || last);
    });
    child.stdin.end(input);
  });
}

async function runClaude(launch: AgentLaunch, dir: string, start: Start): Promise<string> {
  const mcp = join(dir, "mcp.json");
  const system = join(dir, "system.md");
  // Claude Code expands the variable itself, so the token never touches disk or the process list.
  writeFileSync(mcp, JSON.stringify({ mcpServers: { [MCP_SERVER]: { type: "http", url: launch.mcpUrl, headers: { Authorization: `Bearer \${${TOKEN_ENV}}` } } } }), { mode: 0o600 });
  writeFileSync(system, launch.request.system, { mode: 0o600 });
  const content = [
    ...launch.request.media.filter((item) => item.kind === "image").map((item) => ({ type: "image", source: { type: "base64", media_type: item.mime, data: item.data } })),
    { type: "text", text: launch.request.prompt },
  ];
  const args = claudeArguments(launch, { mcp, system });
  const input = `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`;
  return streamTurn(launch, start(args), input, parseClaudeEvent).catch((error: Error) => {
    // Older versions reject the option before doing anything, so it is safe to run again without it.
    if (launch.signal.aborted || !/unknown option.*--effort/i.test(error.message)) throw error;
    args.splice(args.indexOf("--effort"), 2);
    return streamTurn(launch, start(args), input, parseClaudeEvent);
  });
}

function runCodex(launch: AgentLaunch, dir: string, start: Start): Promise<string> {
  const images = launch.request.media.filter((item) => item.kind === "image").map((item, index) => {
    const path = join(dir, `image-${index}.${item.mime.split("/")[1] === "jpeg" ? "jpg" : item.mime.split("/")[1]}`);
    writeFileSync(path, Buffer.from(item.data, "base64"), { mode: 0o600 });
    return path;
  });
  return streamTurn(launch, start(codexArguments(launch, images)), `${launch.request.system}\n\n---\n\n${launch.request.prompt}`, parseCodexEvent);
}

/** Agent Client Protocol over stdio: https://agentclientprotocol.com */
async function runAcp(launch: AgentLaunch, dir: string, start: Start): Promise<string> {
  const { instance } = launch;
  const child = start(instance.driver === "acp" ? instance.config.commandArgs ?? [] : ["acp"]);
  const waiting = new Map<number, { resolve: (value: Json) => void; reject: (error: Error) => void }>();
  const calls = new Map<string, Json>();
  let nextId = 0;
  let errors = "";
  let message = "";
  let replying = false;
  /** Agents stream word by word; show each message once it is complete. */
  const flush = () => { if (message.trim()) launch.onText(message.trim()); const done = message.trim(); message = ""; return done; };
  let last = "";

  const send = (value: Json) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`);
  const failAll = (detail: string) => { for (const { reject } of waiting.values()) reject(new Error(explainFailure(instance, detail))); waiting.clear(); };
  const call = (method: string, params: Json, timeoutMs?: number) => new Promise<Json>((resolve, reject) => {
    const id = ++nextId;
    waiting.set(id, { resolve, reject });
    if (timeoutMs) setTimeout(() => { if (waiting.delete(id)) reject(new Error(`${instance.displayName} did not respond. Check that it opens in Terminal, then try again.`)); }, timeoutMs).unref();
    send({ id, method, params });
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => { errors = (errors + chunk).slice(-4000); });
  child.on("error", (error) => failAll(error.message));
  child.on("close", () => failAll(errors));

  async function permission(id: unknown, params: Json): Promise<void> {
    const tool = record(params.toolCall);
    const options = Array.isArray(params.options) ? params.options.map(record) : [];
    const seen = { ...calls.get(string(tool.toolCallId)), ...tool, rawInput: tool.rawInput ?? calls.get(string(tool.toolCallId))?.rawInput };
    let allowed = isStudioToolCall(instance.driver, seen);
    // Antigravity and Cursor identify our tools reliably, so anything else is refused. Other agents are asked about.
    if (!allowed && (instance.driver === "acp" || instance.driver === "opencode")) {
      allowed = await launch.askPermission?.(`${string(tool.title) || "use a tool"}\n${JSON.stringify(tool.rawInput ?? {})}`.slice(0, 600)) ?? false;
    }
    const option = options.find((item) => item.kind === (allowed ? "allow_once" : "reject_once"));
    send({ id, result: { outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } } });
  }

  lines(child, (raw) => {
    const rpc = record(raw);
    if (typeof rpc.id === "number" && rpc.method === undefined) {
      const pending = waiting.get(rpc.id);
      waiting.delete(rpc.id);
      if (rpc.error) pending?.reject(new Error(explainFailure(instance, string(record(rpc.error).message) || JSON.stringify(rpc.error))));
      else pending?.resolve(record(rpc.result));
      return;
    }
    const params = record(rpc.params);
    if (rpc.method === "session/request_permission") {
      void permission(rpc.id, params).catch(() => send({ id: rpc.id, result: { outcome: { outcome: "cancelled" } } }));
      return;
    }
    if (rpc.method === "session/update") {
      const update = record(params.update);
      if (update.sessionUpdate === "agent_message_chunk" && replying) message += string(record(update.content).text);
      // Thinking between two messages separates them.
      if (update.sessionUpdate === "agent_thought_chunk") last = flush() || last;
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
        last = flush() || last;
        const key = string(update.toolCallId);
        // Merge, but never let a later update blank out the identity seen earlier.
        calls.set(key, { ...calls.get(key), ...Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined)) });
      }
      return;
    }
    // We advertise no file or terminal access, so any other request is refused.
    if (rpc.id !== undefined) send({ id: rpc.id, error: { code: -32601, message: "Not available in OmniSynth" } });
  });

  const ready = await call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "omnisynth", version: "1" } }, HANDSHAKE_TIMEOUT_MS);
  const capabilities = record(ready.agentCapabilities);
  if (record(capabilities.mcpCapabilities).http !== true) throw new Error(`${instance.displayName} cannot connect to OmniSynth's tools (it lacks HTTP MCP support). Update it or choose another agent.`);
  const session = await call("session/new", { cwd: dir, mcpServers: [{ type: "http", name: MCP_SERVER, url: launch.mcpUrl, headers: [{ name: "Authorization", value: `Bearer ${launch.token}` }] }] }, HANDSHAKE_TIMEOUT_MS);
  if (launch.request.model) await call("session/set_model", { sessionId: session.sessionId, modelId: launch.request.model }, HANDSHAKE_TIMEOUT_MS);
  const accepts = record(capabilities.promptCapabilities);
  const media = launch.request.media.filter((item) => accepts[item.kind] === true).map((item) => ({ type: item.kind, data: item.data, mimeType: item.mime }));
  replying = true;
  const result = await call("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: `${launch.request.system}\n\n---\n\n${launch.request.prompt}` }, ...media] });
  last = flush() || last;
  if (result.stopReason === "refusal") throw new Error(`${instance.displayName} declined this request.`);
  return last;
}
