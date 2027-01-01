import { accessSync, constants, existsSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { userInfo } from "node:os";
import { delimiter, join } from "node:path";
import { execFile } from "node:child_process";
import type { InferenceProviderId, ProviderId, ProviderInfo } from "../shared/ipc";
import { isSafeAbsolutePathDir } from "../cli/env";
import { readBoundedResponseJson } from "../shared/http";
import { buildLoginEnvCommand, buildSafeLoginShellEnv, isBlockedLoopbackPortUrl, isQaCredentialsIsolated, isValidProviderId, mergeLoginEnv, parseCodexConfig, parseEnvNullSeparated, readRegularFileBounded, resolveClaudeCodeGateway, resolveCodexEnvKeyName, resolveSafeLoginShell, resolveTrustedUserHome, validateCustomBaseUrl } from "./ipc-guard";
import { getSecret, hasRawSecretEntry, setSecret } from "./secrets";
import { dittoRouterBaseUrl, hasMatchingEndpointKey, readDittoSession, routerKey } from "./ditto";

export const OPENROUTER_URL = "https://openrouter.ai/api/v1";
export const OLLAMA_URL = "http://127.0.0.1:11434/v1";
const MAX_PROVIDER_CONFIG_BYTES = 1024 * 1024;
const MAX_OLLAMA_TAGS_BYTES = 2 * 1024 * 1024;

let blockedLoopbackPortsProvider: () => ReadonlyArray<number | null | undefined> = () => [];

export function setProviderBlockedLoopbackPorts(provider: () => ReadonlyArray<number | null | undefined>): void {
  blockedLoopbackPortsProvider = provider;
}

/** Resolved credentials for a provider: where to send requests and how to sign them. */
export interface ResolvedProvider {
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(
      readRegularFileBounded(path, MAX_PROVIDER_CONFIG_BYTES, { noFollow: true, noFollowAncestors: true }).toString("utf-8"),
    );
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function ownString(obj: Record<string, unknown> | undefined, key: string): string | undefined {
  if (!obj || !Object.hasOwn(obj, key)) return undefined;
  const val = obj[key];
  return typeof val === "string" && val.length > 0 ? val : undefined;
}

function asRecord(val: unknown): Record<string, unknown> | undefined {
  return val && typeof val === "object" && !Array.isArray(val) ? (val as Record<string, unknown>) : undefined;
}

/**
 * Codex's active provider: `base_url`/`env_key` from the `[model_providers.<name>]`
 * table named by top-level `model_provider` (or top-level keys when none is
 * set), so a key is never paired with another provider's host.
 */
function codexConfig(path: string): { baseUrl?: string; envKey?: string; model?: string } {
  try {
    return parseCodexConfig(
      readRegularFileBounded(path, MAX_PROVIDER_CONFIG_BYTES, { noFollow: true, noFollowAncestors: true }).toString("utf-8"),
    );
  } catch {
    return {};
  }
}

/**
 * Is `bin` an executable on the user's login PATH? Scans PATH directly (no
 * child process), so provider detection never blocks the main process on a
 * slow `which`/shell; works without /usr/bin/which.
 */
export function which(bin: string): boolean {
  const exts = process.platform === "win32" ? [".EXE", ".CMD", ".BAT"] : [""];
  for (const dir of (loginEnv().PATH ?? "").split(delimiter)) {
    if (!isSafeAbsolutePathDir(dir, process.platform)) continue;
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
  if (isQaCredentialsIsolated()) return Promise.resolve();
  if (cachedLoginEnv || (process.platform !== "darwin" && process.platform !== "linux")) return Promise.resolve();
  if (warming) return warming;
  // A failing shell profile is retried at most once a minute.
  if (loginEnvFailedAt && Date.now() - loginEnvFailedAt < 60_000) return Promise.resolve();
  return (warming = new Promise<void>((resolve) => {
    let userShell: string | undefined;
    let userHome: string | undefined;
    try {
      const info = userInfo();
      userShell = info.shell ?? undefined;
      userHome = info.homedir || undefined;
    } catch {
      userShell = undefined;
      userHome = undefined;
    }
    // Prefer the OS account's configured login shell over caller-supplied `SHELL` so an env override
    // cannot divert a zsh user into another shell's startup files under signed OmniSynth.app.
    const shell = resolveSafeLoginShell(userShell, process.platform, { userShell: process.env.SHELL });
    const marker = `__OMNISYNTH_ENV_${randomBytes(8).toString("hex")}__`;
    // Uses `/usr/bin/env PATH=/usr/bin:/bin awk` so macOS/Linux and POSIX/csh shells work without PATH hijacking.
    const cmd = buildLoginEnvCommand(marker);
    const safeEnv = buildSafeLoginShellEnv(process.env, { shell, homeDir: userHome });
    execFile(shell, ["-ilc", cmd], { encoding: "utf-8", timeout: 4000, maxBuffer: 2 * 1024 * 1024, env: safeEnv }, (error, out) => {
      if (!error && !cachedLoginEnv) {
        const parsed = parseEnvNullSeparated(out, marker);
        if (!parsed) {
          loginEnvFailedAt = Date.now();
        } else {
          cachedLoginEnv = mergeLoginEnv(process.env, parsed);
        }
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
  if (isQaCredentialsIsolated()) return Object.create(null) as NodeJS.ProcessEnv;
  if (cachedLoginEnv) return cachedLoginEnv;
  const env = Object.assign(Object.create(null), process.env) as NodeJS.ProcessEnv;
  if (process.platform !== "darwin" && process.platform !== "linux") {
    // Windows names it "Path". A copy of process.env loses its case-insensitive lookup.
    const path = process.env.PATH;
    for (const key of Object.keys(env)) if (key.toUpperCase() === "PATH") delete env[key];
    if (path !== undefined) env.PATH = path;
    return (cachedLoginEnv = env);
  }
  // Never spawn the login shell synchronously from provider/IPC paths: start the
  // asynchronous read (cached once it succeeds) and answer with the inherited env.
  void warmLoginEnv();
  return env;
}

function claudeCodeProvider(): ProviderInfo {
  if (isQaCredentialsIsolated()) {
    return { id: "claude-code", label: "Claude Code", baseUrl: "", authenticated: false, note: "external credentials disabled in disposable QA profile" };
  }
  const env = loginEnv();
  const settings = readJson(join(resolveTrustedUserHome(), ".claude", "settings.json"));
  const settingsEnv = asRecord(settings?.env);
  const { baseUrl, token, defaultModel } = resolveClaudeCodeGateway(env, settingsEnv);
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
  let url: string;
  try {
    url = validateCustomBaseUrl(baseUrl);
  } catch (error) {
    return {
      id: "claude-code",
      label: "Claude Code",
      baseUrl: "",
      authenticated: false,
      note: `ANTHROPIC_BASE_URL is not a trusted gateway URL: ${(error as Error).message}`,
    };
  }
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
    defaultModel: defaultModel || "",
  };
}

function codexProvider(): ProviderInfo {
  if (isQaCredentialsIsolated()) {
    return { id: "codex", label: "Codex", baseUrl: "", authenticated: false, note: "external credentials disabled in disposable QA profile" };
  }
  const cfg = join(resolveTrustedUserHome(), ".codex", "config.toml");
  if (!which("codex") && !existsSync(cfg)) {
    return { id: "codex", label: "Codex", baseUrl: "", authenticated: false, note: "codex CLI not found" };
  }
  const { baseUrl, envKey, model } = codexConfig(cfg);
  const envKeyName = resolveCodexEnvKeyName(baseUrl, envKey);
  const env = loginEnv();
  const key = envKeyName && Object.hasOwn(env, envKeyName) ? env[envKeyName] : undefined;
  if (!baseUrl || !key) {
    return { id: "codex", label: "Codex", baseUrl: "", authenticated: false, note: "Codex found but no OpenAI-compatible provider configured" };
  }
  return { id: "codex", label: "Codex's provider", baseUrl, authenticated: true, source: cfg, defaultModel: model };
}

function opencodeProvider(): ProviderInfo {
  if (isQaCredentialsIsolated()) {
    return { id: "opencode", label: "OpenCode", baseUrl: "", authenticated: false, note: "external credentials disabled in disposable QA profile" };
  }
  const auth = readJson(join(resolveTrustedUserHome(), ".local", "share", "opencode", "auth.json"));
  if (!which("opencode") && !auth) {
    return { id: "opencode", label: "OpenCode", baseUrl: "", authenticated: false, note: "opencode CLI not found" };
  }
  const key = ownString(asRecord(auth?.openrouter), "key");
  if (key) {
    return { id: "opencode", label: "OpenCode (OpenRouter key)", baseUrl: OPENROUTER_URL, authenticated: true, source: "~/.local/share/opencode/auth.json" };
  }
  return { id: "opencode", label: "OpenCode", baseUrl: "", authenticated: false, note: "OpenCode found but no OpenAI-compatible key stored" };
}

async function ollamaProvider(): Promise<ProviderInfo> {
  if (isQaCredentialsIsolated()) {
    return { id: "ollama", label: "Ollama (local)", baseUrl: OLLAMA_URL, authenticated: false, note: "Isolated QA profile" };
  }
  const blockedPorts = blockedLoopbackPortsProvider();
  if (blockedPorts.length && isBlockedLoopbackPortUrl(OLLAMA_URL, blockedPorts)) {
    return { id: "ollama", label: "Ollama (local)", baseUrl: OLLAMA_URL, authenticated: false, note: "Ollama port conflicts with OmniSynth local service" };
  }
  try {
    const res = await fetch("http://127.0.0.1:11434/api/tags", { redirect: "error", signal: AbortSignal.timeout(800) });
    if (res.ok) {
      const body = await readBoundedResponseJson<{ models?: Array<{ name: string }> }>(res, MAX_OLLAMA_TAGS_BYTES);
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
  if (hasMatchingEndpointKey(session)) {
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
    note: session.endpointKey
      ? "Stored endpoint key is bound to a different Ditto Router origin"
      : session.loggedIn
        ? "Signed in — create an endpoint to start"
        : "Sign in with Ditto to use your account's inference",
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
  const rawBaseUrl = getSecret("custom.baseUrl");
  if (!rawBaseUrl) {
    return {
      id: "custom",
      label: "Custom OpenAI-compatible",
      baseUrl: "",
      authenticated: false,
      defaultModel: getSecret("custom.model"),
    };
  }
  try {
    const baseUrl = validateCustomBaseUrl(rawBaseUrl);
    return {
      id: "custom",
      label: "Custom OpenAI-compatible",
      baseUrl,
      authenticated: true,
      defaultModel: getSecret("custom.model"),
    };
  } catch (error) {
    return {
      id: "custom",
      label: "Custom OpenAI-compatible",
      baseUrl: "",
      authenticated: false,
      defaultModel: getSecret("custom.model"),
      note: `Stored custom base URL is invalid: ${(error as Error).message}`,
    };
  }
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
  const providers: Record<InferenceProviderId, () => Promise<ProviderInfo>> = {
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
      const apiKey = routerKey(readDittoSession(), env);
      if (!apiKey) {
        throw new Error("Ditto Router credentials do not match the configured DITTO_ROUTER_BASE origin");
      }
      return { baseUrl: info.baseUrl, apiKey };
    }
    case "openrouter":
      return {
        baseUrl: info.baseUrl,
        apiKey: getSecret("openrouter") || env.OPENROUTER_API_KEY,
        headers: { "HTTP-Referer": "https://github.com/omniaura/omnisynth", "X-Title": "OmniSynth" },
      };
    case "claude-code": {
      // Host and token from a single source/read so an edit between detection and resolution cannot pair them wrongly.
      const settings = readJson(join(resolveTrustedUserHome(), ".claude", "settings.json"));
      const settingsEnv = asRecord(settings?.env);
      const { baseUrl, token } = resolveClaudeCodeGateway(env, settingsEnv);
      if (!baseUrl || !token) throw new Error("Claude Code configuration changed while resolving the provider; try again");
      const url = validateCustomBaseUrl(baseUrl);
      if (new URL(url).hostname === "api.anthropic.com") {
        throw new Error("ANTHROPIC_BASE_URL points to Anthropic's native API, not an OpenAI-compatible gateway");
      }
      return { baseUrl: url.endsWith("/v1") ? url : `${url}/v1`, apiKey: token };
    }
    case "codex": {
      // Host and key from one read of the config, so an edit between detection and here cannot pair them wrongly.
      const { baseUrl, envKey } = codexConfig(join(resolveTrustedUserHome(), ".codex", "config.toml"));
      const envKeyName = resolveCodexEnvKeyName(baseUrl, envKey);
      const apiKey = envKeyName && Object.hasOwn(env, envKeyName) ? env[envKeyName] : undefined;
      if (!baseUrl || !apiKey) throw new Error("Codex configuration changed while resolving the provider; try again");
      return { baseUrl, apiKey };
    }
    case "opencode": {
      const auth = readJson(join(resolveTrustedUserHome(), ".local", "share", "opencode", "auth.json"));
      return { baseUrl: info.baseUrl, apiKey: ownString(asRecord(auth?.openrouter), "key") };
    }
    case "ollama":
      return { baseUrl: info.baseUrl, apiKey: "ollama" };
    case "custom": {
      const rawKeyBaseUrl = getSecret("custom.keyBaseUrl");
      if (rawKeyBaseUrl !== undefined) {
        let boundBaseUrl: string | null = null;
        try {
          boundBaseUrl = validateCustomBaseUrl(rawKeyBaseUrl);
        } catch {
          boundBaseUrl = null;
        }
        // Fail closed when `custom.keyBaseUrl` exists and does not match the active custom base URL.
        const apiKey = boundBaseUrl === info.baseUrl ? getSecret("custom.key") : undefined;
        return { baseUrl: info.baseUrl, apiKey };
      }
      // If `custom.keyBaseUrl` exists on disk as an undecryptable entry, fail closed.
      if (hasRawSecretEntry("custom.keyBaseUrl")) {
        return { baseUrl: info.baseUrl, apiKey: undefined };
      }
      // One-time legacy compatibility migration: pre-upgrade installs stored `custom.key` alongside
      // a valid `custom.baseUrl` before `custom.keyBaseUrl` existed. Bind it to `info.baseUrl` once
      // so existing keyed custom endpoints keep working while future base-URL changes remain isolated.
      const legacyKey = getSecret("custom.key");
      if (legacyKey) {
        try {
          setSecret("custom.keyBaseUrl", info.baseUrl);
        } catch {
          /* best-effort migration; safeStorage/disk may be unavailable */
        }
      }
      return { baseUrl: info.baseUrl, apiKey: legacyKey };
    }
  }
}
