import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { execFile } from "node:child_process";
import type { ProviderId, ProviderInfo } from "../shared/ipc";
import { isValidProviderId } from "./ipc-guard";
import { getSecret } from "./secrets";
import { dittoRouterBaseUrl, readDittoSession, routerKey } from "./ditto";

export const OPENROUTER_URL = "https://openrouter.ai/api/v1";
export const OLLAMA_URL = "http://127.0.0.1:11434/v1";

/** Resolved credentials for a provider: where to send requests and how to sign them. */
export interface ResolvedProvider {
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** Reads a TOML-ish `key = "value"` from a small config file without a parser dependency. */
/**
 * Codex's active provider: `base_url`/`env_key` from the `[model_providers.<name>]`
 * table named by top-level `model_provider` (or top-level keys when none is
 * set), so a key is never paired with another provider's host.
 */
function codexConfig(path: string): { baseUrl?: string; envKey?: string; model?: string } {
  let text: string;
  try {
    text = readFileSync(path, "utf-8");
  } catch {
    return {};
  }
  const tables: Array<{ name: string; body: string }> = [];
  let current = { name: "", body: "" };
  // Track multiline strings ("""…""" / '''…''') so a "[table]" line inside one is not taken as a header.
  let inMultiline: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const delims = line.match(/"""|'''/g) ?? [];
    let opened: string | null = inMultiline;
    for (const d of delims) opened = opened === null ? d : opened === d ? null : opened;
    const header = inMultiline === null && /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    inMultiline = opened;
    if (header) {
      tables.push(current);
      current = { name: header[1].trim().replace(/"/g, ""), body: "" };
    } else current.body += line + "\n";
  }
  tables.push(current);
  const get = (body: string | undefined, key: string) => body?.match(new RegExp(`^\\s*${key}\\s*=\\s*(?:"([^"]+)"|'([^']+)')`, "m"))?.slice(1).find((value) => value !== undefined);
  const top = tables[0].body;
  const provider = get(top, "model_provider");
  const scope = provider ? tables.find((t) => t.name === `model_providers.${provider}`)?.body : top;
  return { baseUrl: get(scope, "base_url"), envKey: get(scope, "env_key"), model: get(top, "model") };
}

/**
 * Is `bin` an executable on the user's login PATH? Scans PATH directly (no
 * child process), so provider detection never blocks the main process on a
 * slow `which`/shell; works without /usr/bin/which.
 */
export function which(bin: string): boolean {
  const exts = process.platform === "win32" ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (loginEnv().PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, bin + ext);
      try {
        accessSync(candidate, constants.X_OK);
        if (statSync(candidate).isFile()) return true;
      } catch {
        /* not here */
      }
    }
  }
  return false;
}

/**
 * Read the login-shell environment without blocking (call once at startup);
 * later loginEnv() calls then hit the cache instead of spawning a shell.
 */
let warming: Promise<void> | null = null;
export function warmLoginEnv(): Promise<void> {
  if (cachedLoginEnv || (process.platform !== "darwin" && process.platform !== "linux")) return Promise.resolve();
  if (warming) return warming;
  // A failing shell profile is retried at most once a minute.
  if (loginEnvFailedAt && Date.now() - loginEnvFailedAt < 60_000) return Promise.resolve();
  return (warming = new Promise<void>((resolve) => {
    const shell = process.env.SHELL || "/bin/zsh";
    execFile(shell, ["-ilc", "env"], { encoding: "utf-8", timeout: 4000 }, (error, out) => {
      if (!error && !cachedLoginEnv) {
        const env: NodeJS.ProcessEnv = { ...process.env };
        for (const line of out.split("\n")) {
          const i = line.indexOf("=");
          if (i > 0) env[line.slice(0, i)] = line.slice(i + 1);
        }
        cachedLoginEnv = env;
      } else if (error) loginEnvFailedAt = Date.now();
      warming = null;
      resolve();
    });
  }));
}

let cachedLoginEnv: NodeJS.ProcessEnv | undefined;
let loginEnvFailedAt = 0;
/**
 * A packaged macOS app launched from Finder inherits a minimal environment, so
 * read the user's login shell once to find things like nvm/bun bins and the
 * ANTHROPIC_* variables Claude Code is configured with.
 */
export function loginEnv(): NodeJS.ProcessEnv {
  if (cachedLoginEnv) return cachedLoginEnv;
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (process.platform !== "darwin" && process.platform !== "linux") return (cachedLoginEnv = env);
  // Never spawn the login shell synchronously from provider/IPC paths: start the
  // asynchronous read (cached once it succeeds) and answer with the inherited env.
  void warmLoginEnv();
  return env;
}

function claudeCodeProvider(): ProviderInfo {
  const env = loginEnv();
  const settings = readJson(join(homedir(), ".claude", "settings.json"));
  const settingsEnv = (settings?.env as Record<string, string> | undefined) ?? {};
  const baseUrl = env.ANTHROPIC_BASE_URL || settingsEnv.ANTHROPIC_BASE_URL;
  const token = env.ANTHROPIC_AUTH_TOKEN || settingsEnv.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY;
  // A configured gateway works without the claude CLI; the CLI only refines the note.
  if (!baseUrl || !token) {
    const installed = which("claude");
    return {
      id: "claude-code",
      label: "Claude Code",
      baseUrl: "",
      authenticated: false,
      note: installed
        ? "Claude Code is installed but not configured with an OpenAI-compatible gateway (ANTHROPIC_BASE_URL)"
        : "claude CLI not found",
    };
  }
  const url = baseUrl.replace(/\/+$/, "");
  if (new URL(url).hostname === "api.anthropic.com") {
    return {
      id: "claude-code",
      label: "Claude Code",
      baseUrl: "",
      authenticated: false,
      note: "ANTHROPIC_BASE_URL points to Anthropic's native API, not an OpenAI-compatible gateway",
    };
  }
  return {
    id: "claude-code",
    label: "Claude Code's gateway",
    baseUrl: url.endsWith("/v1") ? url : `${url}/v1`,
    authenticated: true,
    source: "ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN",
    defaultModel: env.ANTHROPIC_MODEL || settingsEnv.ANTHROPIC_MODEL || "",
  };
}

function codexProvider(): ProviderInfo {
  const cfg = join(homedir(), ".codex", "config.toml");
  if (!which("codex") && !existsSync(cfg)) {
    return { id: "codex", label: "Codex", baseUrl: "", authenticated: false, note: "codex CLI not found" };
  }
  const { baseUrl, envKey, model } = codexConfig(cfg);
  const envKeyName = envKey || "OPENAI_API_KEY";
  const key = loginEnv()[envKeyName];
  if (!baseUrl || !key) {
    return { id: "codex", label: "Codex", baseUrl: "", authenticated: false, note: "Codex found but no OpenAI-compatible provider configured" };
  }
  return { id: "codex", label: "Codex's provider", baseUrl: baseUrl.replace(/\/+$/, ""), authenticated: true, source: cfg, defaultModel: model };
}

function opencodeProvider(): ProviderInfo {
  const auth = readJson(join(homedir(), ".local", "share", "opencode", "auth.json"));
  if (!which("opencode") && !auth) {
    return { id: "opencode", label: "OpenCode", baseUrl: "", authenticated: false, note: "opencode CLI not found" };
  }
  const or = auth?.openrouter as { key?: string } | undefined;
  if (or?.key) {
    return { id: "opencode", label: "OpenCode (OpenRouter key)", baseUrl: OPENROUTER_URL, authenticated: true, source: "~/.local/share/opencode/auth.json" };
  }
  return { id: "opencode", label: "OpenCode", baseUrl: "", authenticated: false, note: "OpenCode found but no OpenAI-compatible key stored" };
}

async function ollamaProvider(): Promise<ProviderInfo> {
  try {
    const res = await fetch("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(800) });
    if (res.ok) {
      const body = (await res.json()) as { models?: Array<{ name: string }> };
      // Skip embedding-only models; prefer something that can follow tool-calling prompts.
      const names = (body.models ?? []).map((m) => m.name).filter((n) => !/embed|bge|minilm|nomic/i.test(n));
      const first = names.find((n) => /qwen|llama3|mistral|gemma3|gpt-oss|command/i.test(n)) ?? names[0];
      return { id: "ollama", label: "Ollama (local)", baseUrl: OLLAMA_URL, authenticated: true, source: "localhost:11434", defaultModel: first };
    }
  } catch {
    /* not running */
  }
  return { id: "ollama", label: "Ollama (local)", baseUrl: OLLAMA_URL, authenticated: false, note: which("ollama") ? "Ollama installed but not running" : "Ollama not installed" };
}

function dittoProvider(): ProviderInfo {
  const session = readDittoSession();
  if (session.endpointKey) {
    return {
      id: "ditto",
      label: `Ditto Router (${session.endpoint?.slug ?? "endpoint"})`,
      baseUrl: dittoRouterBaseUrl(),
      authenticated: true,
      source: session.source === "cli" ? "heyditto CLI login" : "Signed in with Ditto",
      defaultModel: session.endpoint?.model,
    };
  }
  // Claude Code pointed at Ditto Router counts as a Ditto credential too.
  const env = loginEnv();
  if (routerKey(session, env)) {
    return {
      id: "ditto",
      label: "Ditto Router (Claude Code key)",
      baseUrl: dittoRouterBaseUrl(),
      authenticated: true,
      source: "ANTHROPIC_AUTH_TOKEN",
      defaultModel: env.ANTHROPIC_MODEL,
    };
  }
  return {
    id: "ditto",
    label: "Ditto Router",
    // Resolved at call time: providers.ts and ditto.ts import each other.
    baseUrl: dittoRouterBaseUrl(),
    authenticated: false,
    note: session.loggedIn ? "Signed in — create an endpoint to start" : "Sign in with Ditto to use your account's inference",
  };
}

function openrouterProvider(): ProviderInfo {
  const key = getSecret("openrouter") || loginEnv().OPENROUTER_API_KEY;
  return {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: OPENROUTER_URL,
    authenticated: Boolean(key),
    source: getSecret("openrouter") ? "stored key" : key ? "OPENROUTER_API_KEY" : undefined,
    defaultModel: "typesafe/jev-router",
    note: key ? undefined : "Add an OpenRouter key to use Jev",
  };
}

function customProvider(): ProviderInfo {
  const baseUrl = getSecret("custom.baseUrl");
  return {
    id: "custom",
    label: "Custom OpenAI-compatible",
    baseUrl: baseUrl ?? "",
    authenticated: Boolean(baseUrl),
    defaultModel: getSecret("custom.model"),
  };
}

/** One provider's failure (e.g. an unreadable stored secret) must not hide the others. */
function safely(id: ProviderId, label: string, detect: () => ProviderInfo): ProviderInfo {
  try {
    return detect();
  } catch (error) {
    return { id, label, baseUrl: "", authenticated: false, note: `could not read its settings: ${(error as Error).message}` };
  }
}

export async function detectProviders(): Promise<ProviderInfo[]> {
  // Shell-only configuration (ANTHROPIC_*, keys exported in a profile) is only visible
  // once the login-shell read finishes; wait for it, bounded by its own 4 s timeout.
  await warmLoginEnv();
  const ollama = await ollamaProvider().catch((error: unknown): ProviderInfo => ({ id: "ollama", label: "Ollama", baseUrl: "", authenticated: false, note: (error as Error).message }));
  return [
    safely("ditto", "Ditto Router", dittoProvider),
    safely("openrouter", "OpenRouter", openrouterProvider),
    safely("claude-code", "Claude Code", claudeCodeProvider),
    safely("codex", "Codex", codexProvider),
    safely("opencode", "OpenCode", opencodeProvider),
    ollama,
    safely("custom", "Custom OpenAI-compatible", customProvider),
  ];
}

export async function resolveProvider(id: ProviderId): Promise<ResolvedProvider> {
  if (!isValidProviderId(id)) throw new Error(`unknown provider "${String(id)}"`);
  const providers: Record<ProviderId, () => Promise<ProviderInfo>> = {
    ditto: async () => dittoProvider(),
    openrouter: async () => openrouterProvider(),
    "claude-code": async () => claudeCodeProvider(),
    codex: async () => codexProvider(),
    opencode: async () => opencodeProvider(),
    ollama: ollamaProvider,
    custom: async () => customProvider(),
  };
  const info = await providers[id]();
  if (!info?.authenticated) throw new Error(`${info?.label ?? id} is not configured: ${info?.note ?? "no credentials"}`);
  const env = loginEnv();
  switch (id) {
    case "ditto": {
      return { baseUrl: info.baseUrl, apiKey: routerKey(readDittoSession(), env) };
    }
    case "openrouter":
      return {
        baseUrl: info.baseUrl,
        apiKey: getSecret("openrouter") || env.OPENROUTER_API_KEY,
        headers: { "HTTP-Referer": "https://github.com/omniaura/omnisynth", "X-Title": "OmniSynth" },
      };
    case "claude-code": {
      // Mirror claudeCodeProvider(): detection accepts a token from ~/.claude/settings.json too.
      const settings = readJson(join(homedir(), ".claude", "settings.json"));
      const settingsEnv = (settings?.env as Record<string, string> | undefined) ?? {};
      return { baseUrl: info.baseUrl, apiKey: env.ANTHROPIC_AUTH_TOKEN || settingsEnv.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY };
    }
    case "codex": {
      // Host and key from one read of the config, so an edit between detection and here cannot pair them wrongly.
      const { baseUrl, envKey } = codexConfig(join(homedir(), ".codex", "config.toml"));
      const apiKey = env[envKey || "OPENAI_API_KEY"];
      if (!baseUrl || !apiKey) throw new Error("Codex configuration changed while resolving the provider; try again");
      return { baseUrl: baseUrl.replace(/\/+$/, ""), apiKey };
    }
    case "opencode": {
      const auth = readJson(join(homedir(), ".local", "share", "opencode", "auth.json"));
      return { baseUrl: info.baseUrl, apiKey: (auth?.openrouter as { key?: string } | undefined)?.key };
    }
    case "ollama":
      return { baseUrl: info.baseUrl, apiKey: "ollama" };
    case "custom":
      return { baseUrl: info.baseUrl, apiKey: getSecret("custom.key") };
  }
}
