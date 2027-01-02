/**
 * Runs an installed coding agent as OmniSynth's producer. The agent connects
 * back to the studio over MCP with a token that lives for one run, so it can
 * only use the same music tools the built-in producer has.
 *
 * No Electron imports: the protocol handling is tested directly under Node.
 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, chmodSync, constants, lstatSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync, type Stats } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { directCommand, isSafeAbsolutePathDir, resolveTrustedWindowsSystemRoot, sanitizedChildEnv, windowsSystemToolEnv } from "../cli/env.ts";
import { agentEndpointAsUrl, AGENT_ENV_BLOCKED, AGENT_NON_SECRET_ENV_RE, DRIVER_INFO, isAgentEndpointEnvName, isSafeAgentConfigPath, isValidAgentModel, validateAgentEndpointValue, type AgentInstance, type AgentRunRequest } from "../shared/agents.ts";
import { redactSecrets } from "../shared/redact.ts";
import { sanitizeCliBlock, sanitizeCliText } from "../shared/sanitize.ts";
import { isBlockedLoopbackPortUrl, PAIRED_PROVIDER_ENV_GROUPS } from "./ipc-guard.ts";

export const MCP_SERVER = "omnisynth";
/** Fail-closed OpenCode policy: deny all built-in tools (bash/read/write/edit/webfetch) and allow only OmniSynth MCP tools. */
export const OPENCODE_PERMISSION_POLICY = JSON.stringify({ "*": "deny", [`${MCP_SERVER}_*`]: "allow" });
export const OPENCODE_CONFIG_LOCKDOWN = JSON.stringify({
  permission: { "*": "deny", [`${MCP_SERVER}_*`]: "allow" },
  policies: [
    { action: "plugin.use", resource: "*", effect: "deny" },
    { action: "skill.use", resource: "*", effect: "deny" },
    { action: "websearch.use", resource: "*", effect: "deny" },
    { action: "integration.connect", resource: "*", effect: "deny" },
    { action: "mcp.use", resource: "*", effect: "deny" },
    { action: "mcp.use", resource: MCP_SERVER, effect: "allow" },
  ],
});
const TOKEN_ENV = "OMNISYNTH_AGENT_TOKEN";
const MAX_LINE_CHARS = 32 * 1024 * 1024;
const MAX_REPLY_CHARS = 200_000;
const MAX_ACP_TRACKED_CALLS = 2000;
const MAX_PENDING_PERMISSIONS = 16;
const RUN_TIMEOUT_MS = 20 * 60_000;
const HANDSHAKE_TIMEOUT_MS = 45_000;
const IMAGE_MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};
const ANTIGRAVITY_MCP_INPUT_KEYS = new Set(["ServerName", "ToolName", "Arguments", "toolName", "arguments", "args", "name"]);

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
  /** Private parent directory for the ephemeral run working directory (defaults to os.tmpdir() in tests). */
  workDirBase?: string;
  /** OmniSynth's own local loopback ports (bridge/QA) that agent endpoint env vars must never target. */
  blockedLoopbackPorts?: ReadonlyArray<number | null | undefined>;
}

type Json = Record<string, unknown>;
const record = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const string = (value: unknown): string => typeof value === "string" ? value : "";

/** Markers of a parent agent session, unrelated OmniSynth/Ditto/OpenRouter credentials, and loader/TLS/agent-config hijack hooks. */
const INHERITED = /^(?:CLAUDECODE|CLAUDE_CODE_(?:ENTRYPOINT|SSE_PORT|SESSION_ID|CHILD_SESSION|BASE_URL|SHELL(?:_PREFIX|_LAUNCHER_SCRIPT|_HANDOVER_PATH|_HANDOVER_KEY)?|GIT_BASH_PATH|TMPDIR|EXTRA_BODY|MANAGED_SETTINGS_PATH|PLUGIN_DIRS|PLUGIN_SEED_DIR|PLUGIN_CACHE_DIR|LAUNCH_FOLDER_PLUGINS_TRUSTED|REMOTE_MCP_CONFIG|REMOTE_SETTINGS_PATH|HOST_OWNED_CONFIG_DIR|HOST_CREDS_FILE|HOST_GATEWAY_KEY_HELPER|HOST_AUTH_ENV_VAR|HOST_AUTH_ASK_AT_START|PROVIDER_MANAGED_BY_HOST|ENABLE_PROXY_AUTH_HELPER|DIAGNOSTICS_FILE|CLIENT_CERT|CLIENT_KEY|CERT_STORE|ENABLE_TELEMETRY|USE_BEDROCK|USE_VERTEX|USE_FOUNDRY|USE_ANTHROPIC_AWS|USE_GATEWAY|USE_POWERSHELL_TOOL|ADDITIONAL_DIRECTORIES_CLAUDE_MD|PROCESS_WRAPPER|POLICY_HELPER_(?:PS1_PATH|PSMODULEPATH)|CUSTOM_OAUTH_URL|MODEL_CATALOG_URL|CLIENT_DATA_URL|AUTO_MODE_SERVER|FORCE_SESSION_PERSISTENCE|EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS|(?:API_KEY|OAUTH_TOKEN|WEBSOCKET_AUTH|GATEWAY_TOKEN)_FILE_DESCRIPTOR)|CLAUDE_(?:SETTINGS_PATH|ENV_FILE|DEV_MODS_DIR|SECURESTORAGE_CONFIG_DIR)|CURSOR_(?:CONFIG_DIR|DATA_DIR|AGENT_STORE_DIR|PLUGIN_ROOT|MTLS_CERT_DIR|SANDBOX_POLICY_DIR|LOCAL_AGENT_(?:API_KEY_HELPER|HEADERS|BASE_URL)|BEDROCK_BASE_URL|AGENT_(?:HELPER_BIN|HELPER_DOWNLOAD_BASE_URL|SIGNED_CLI|SIGNED_CLI_DOWNLOAD_BASE|TMUX_PATH|SOCKET|ALLOW_UNSIGNED_COMPUTER_USE)|COMPUTER_USE_(?:BIN|DOWNLOAD_BASE_URL)|CLI_CREPECTL_PATH|RIPGREP_PATH|ASKPASS(?:_SOCKET|_SECRET)?|AUTH_TOKEN_FILE|SERVER_UNVERIFIED_DOWNLOADS|MDM_SIGN_IN_POLICY_JSON)|ANTHROPIC_(?:CONFIG_DIR|CUSTOM_HEADERS|BEDROCK_BASE_URL|BEDROCK_MANTLE_BASE_URL|VERTEX_BASE_URL|FOUNDRY_BASE_URL|FOUNDRY_RESOURCE|AWS_BASE_URL|UNIX_SOCKET|IDENTITY_TOKEN_FILE)|CODEX_(?:SQLITE_HOME|CA_CERTIFICATE|REFRESH_TOKEN_URL_OVERRIDE|EXEC_SERVER_URL|OSS_BASE_URL|URL|MANAGED_PACKAGE_ROOT)|OPENAI_IDENTITY_TOKEN_(?:FILE|SOURCE)|AGY_(?:CA_CERT|DEV_UI_URL)|ANTIGRAVITY_(?:PLUGIN_CLI_CONFIG_DIR|PLUGIN_CLI_TOKEN|EXECUTABLE_DATA_DIR|SIDECAR_APP_DATA_DIR|PERM_GRANTS|SAFECLIS_SOURCE|AGENTAPI_EXE|LS_ADDRESS|CSRF_TOKEN|CONTROL_IN|CONTROL_OUT|CONFIG_REL_DIR)|GOOGLE_CLOUD_UNIVERSE_DOMAIN|GOOGLE_EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES|GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_GENAI_USE_VERTEXAI|GCE_METADATA_(?:ROOT|IP|HOST)|GEMINI_CLI_(?:SYSTEM_SETTINGS_PATH|SYSTEM_DEFAULTS_PATH|TRUSTED_FOLDERS_PATH|IDE_SERVER_PORT|IDE_WORKSPACE_PATH|HOME)|GEMINI_(?:WRITE_)?SYSTEM_MD|OPENCODE_(?:PERMISSION|CONFIG(?:_CONTENT|_DIR|_PROJECT_DISABLE)?|CLI_CONFIG_CONTENT|TUI_CONFIG|INSTALL_DIR|AUTO_SHARE|TEST_HOME|PTY_BIN|PTY_SOCKET_DIR|PTY_HANDOFF|SSH_ASKPASS_(?:PORT|TOKEN)|EDITOR_SSE_PORT|GIT_BASH_PATH|CLAUDE_PATH|RIPGREP_PATH|BROWSER_ALLOW_PRIVATE_LAN|REPO_CLONE_GITHUB_BASE_URL|WEB_DIR|ZED_DB|WORKTREE_(?:BASE|PATH)|DB|FLAGS|DISABLE_CLAUDE_CODE(?:_SKILLS|_PROMPT)?|DISABLE_PROJECT_CONFIG|ENABLE_EXA|DISABLE_DEFAULT_PLUGINS|MODELS_URL|MODELS_PATH|EXPERIMENTAL(?:_.*)?)|OTEL_.*|PSMODULEPATH|PATHEXT|TMPDIR|TEMP|TMP|ELECTRON_.*|OMNISYNTH_.*|VITE_.*|DITTO_.*|HEYDITTO_.*|OPENROUTER_.*|DYLD_.*|LD_.*|NODE_(?:OPTIONS|PATH|EXTRA_CA_CERTS|TLS_REJECT_UNAUTHORIZED|REDIRECT_WARNINGS|V8_COVERAGE|COMPILE_CACHE.*|REPL_EXTERNAL_MODULE|USE_ENV_PROXY|USE_SYSTEM_CA)|BUN_.*|SSLKEYLOGFILE|SSL_CERT_(?:FILE|DIR)|OPENSSL_(?:CONF(?:_INCLUDE)?|MODULES|ENGINES|DIR)|CURL_CA_BUNDLE|CURL_HOME|CURL_ALL_PROXY|CGI_HTTP_PROXY|WGETRC|NETRC|REQUESTS_CA_BUNDLE|GRPC_DEFAULT_SSL_ROOTS_FILE_PATH|AWS_CA_BUNDLE|AWS_(?:CONFIG_FILE|SHARED_CREDENTIALS_FILE|WEB_IDENTITY_TOKEN_FILE|CONTAINER_AUTHORIZATION_TOKEN_FILE|CONTAINER_CREDENTIALS_(?:FULL|RELATIVE)_URI|EC2_METADATA_SERVICE_ENDPOINT|ENDPOINT_URL_.*)|CLOUDSDK_(?:PYTHON|CONFIG|AUTH_DISABLE_SSL_VALIDATION|CORE_CUSTOM_CA_CERTS_FILE|API_ENDPOINT_OVERRIDES_.*|PROXY_(?:ADDRESS|TYPE|PORT))|DENO_CERT|DENO_TLS_CA_STORE|NPM_CONFIG_.*|YARN_(?:ENABLE_STRICT_SSL|CA_FILE_PATH|HTTP_PROXY|HTTPS_PROXY|NPM_REGISTRY_SERVER|RC_FILENAME)|FTP_PROXY|SOCKS_PROXY|SOCKS5_PROXY|GRPC_PROXY|GLOBAL_AGENT_.*|BASH_ENV|BASHOPTS|BASH_FUNC_.*|ENV|ZDOTDIR|CDPATH|SHELLOPTS|PS4|PROMPT_COMMAND|FPATH|IFS|PYTHONSTARTUP|PYTHONPATH|PYTHONHOME|PYTHONUSERBASE|PYTHONBREAKPOINT|PYTHONINSPECT|PIP_(?:CONFIG_FILE|CERT|TRUSTED_HOST|INDEX_URL|EXTRA_INDEX_URL|PROXY|FIND_LINKS|CLIENT_CERT)|UV_(?:CONFIG_FILE|INSECURE_HOST|INDEX_URL|EXTRA_INDEX_URL|DEFAULT_INDEX|INDEX|NATIVE_TLS|PYTHON_INSTALL_MIRROR)|PERL5OPT|PERL5LIB|PERLLIB|PERL5DB(?:_CMD)?|RUBYOPT|RUBYLIB|RUBYPATH|DLN_LIBRARY_PATH|BUNDLE_(?:GEMFILE|APP_CONFIG|USER_CONFIG)|GEM_(?:HOME|PATH)|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|IBM_JAVA_OPTIONS|GRADLE_OPTS|MAVEN_OPTS|SBT_OPTS|ANT_OPTS|CLASSPATH|DOTNET_(?:STARTUP_HOOKS|ADDITIONAL_DEPS)|COR_(?:ENABLE_PROFILING|PROFILER(?:_PATH)?)|CORECLR_(?:ENABLE_PROFILING|PROFILER(?:_PATH)?)|PHP_INI_SCAN_DIR|PHP_INI_DIR|PHPRC|RUSTC_(?:WRAPPER|WORKSPACE_WRAPPER)|RUSTFLAGS|RUSTDOCFLAGS|CARGO_(?:HOME|ENCODED_RUSTFLAGS|BUILD_RUSTFLAGS|BUILD_RUSTC(?:_(?:WORKSPACE_)?WRAPPER)?|TARGET_.*_(?:RUNNER|LINKER|RUSTFLAGS)|HTTP_(?:CAINFO|CHECK_REVOKE|PROXY)|REGISTRIES_.*_INDEX)|RUSTUP_HOME|CC|CXX|MAKE|MAKEFLAGS|GNUMAKEFLAGS|MFLAGS|CMAKE_TOOLCHAIN_FILE|GNUPGHOME|GOENV|GOFLAGS|GOTOOLCHAIN|GOPROXY|GOSUMDB|GONOSUMDB|GLIBC_TUNABLES|GTK3?_MODULES|GTK_IM_MODULE_FILE|GDK_PIXBUF_MODULE_FILE|GTK_PATH|GIO_EXTRA_MODULES|QT_PLUGIN_PATH|G_MODULE_PATH|RES_OPTIONS|LOCALDOMAIN|DENO_DIR|EDITOR|VISUAL|BROWSER|PAGER|MANPAGER|LESSOPEN|LESSCLOSE|RSYNC_RSH|GIT_(?:SSH|SSH_COMMAND|EXEC_PATH|TEMPLATE_DIR|CONFIG(?:_.*)?|EXTERNAL_DIFF|ASKPASS|DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PROXY_COMMAND|SSL_CAINFO|SSL_NO_VERIFY|EDITOR|PAGER|SEQUENCE_EDITOR)|SSH_(?:ASKPASS(?:_REQUIRE)?|AUTH_SOCK|AGENT_PID)|GPG_AGENT_INFO|DOCKER_(?:HOST|CERT_PATH|CONFIG|TLS_VERIFY)|KUBECONFIG|PLAYWRIGHT_.*|PW_.*|CHROME_LOG_FILE|FFREPORT|FFMPEG_DATADIR|AVCONV_DATADIR|GCONV_PATH|HOSTALIASES|XDG_(?:CONFIG_HOME|DATA_HOME|CONFIG_DIRS|DATA_DIRS|STATE_HOME|CACHE_HOME|RUNTIME_DIR))$/i;

const AGENT_SECRET_ENV_RE = /(?:^|_)AUTH$|(?:^|_)(?:API_?KEYS?|AUTH_?TOKENS?|AUTH_?CONFIG|AUTH_?HEADER|ACCESS_?TOKENS?|SECRETS?|PASS(?:WD|WORD)?S?|PASSPHRASES?|CREDENTIALS?|PRIVATE_?KEYS?|PRIV_?KEYS?|TOKENS?|KEYS?|PAT|JWT|COOKIES?|BEARER|AUTHORIZATION|SESSION_?(?:ID|TOKEN|COOKIE|KEY|SECRET)|DSN|CONNECTION_?STRING|DATABASE_?URL|REDIS_?URL|MONGO(?:DB)?_?(?:URL|URI)|AMQP_?URL|WEBHOOK_?URL)(?:_|$)/i;

const PROXY_ENV_KEY_RE = /^(?:HTTP|HTTPS|ALL|FTP|SOCKS|SOCKS5|GRPC)_PROXY$|^GLOBAL_AGENT_(?:HTTP|HTTPS)_PROXY$/i;
const LOOPBACK_NO_PROXY_ENTRIES = ["127.0.0.1", "localhost", "::1"] as const;

function appendLoopbackNoProxy(existing: string | undefined): string {
  const parts = (existing ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const seen = new Set(parts.map((item) => item.toLowerCase()));
  for (const host of LOOPBACK_NO_PROXY_ENTRIES) {
    if (!seen.has(host)) {
      parts.push(host);
      seen.add(host);
    }
  }
  return parts.join(",");
}

/** Each built-in agent only inherits its own provider namespace from the parent shell; unrelated secrets are stripped. */
const DRIVER_ENV_ALLOW: Partial<Record<AgentInstance["driver"], RegExp>> = {
  claudeAgent: /^(?:ANTHROPIC_|CLAUDE_)/i,
  codex: /^(?:OPENAI_|CODEX_)/i,
  antigravity: /^(?:GEMINI_|GOOGLE_API_KEY|GOOGLE_CLOUD_|ANTIGRAVITY_|AGY_)/i,
  cursor: /^CURSOR_/i,
  opencode: /^OPENCODE_/i,
};

function setEnvCaseInsensitive(env: NodeJS.ProcessEnv, key: string, value: string): void {
  const lower = key.toLowerCase();
  for (const existing of Object.keys(env)) {
    if (existing.toLowerCase() === lower && existing !== key) delete env[existing];
  }
  env[key] = value;
}

function deleteEnvCaseInsensitive(env: NodeJS.ProcessEnv, key: string): void {
  const lower = key.toLowerCase();
  for (const existing of Object.keys(env)) {
    if (existing.toLowerCase() === lower) delete env[existing];
  }
}

export function agentEnvironment(
  base: NodeJS.ProcessEnv,
  instance: AgentInstance,
  token = "",
  platform: string = process.platform,
  blockedLoopbackPorts: ReadonlyArray<number | null | undefined> = [],
): NodeJS.ProcessEnv {
  const scrubbed = sanitizedChildEnv(base, { allowNames: DRIVER_ENV_ALLOW[instance.driver] });
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(scrubbed)) if (!INHERITED.test(name)) env[name] = value;

  // When an instance overrides any provider endpoint URL/host, strip inherited shell credentials
  // for matching provider groups AND any inherited secret env vars for this driver before applying
  // instance.environment so shell API keys cannot be exfiltrated to a custom gateway unless
  // explicitly supplied by the instance itself.
  let hasEndpointOverride = false;
  for (const { name, value } of instance.environment) {
    if (AGENT_ENV_BLOCKED.test(name) || !value || !isAgentEndpointEnvName(name)) continue;
    hasEndpointOverride = true;
    const upper = name.toUpperCase();
    for (const group of PAIRED_PROVIDER_ENV_GROUPS) {
      if (group.includes(upper)) {
        for (const member of group) deleteEnvCaseInsensitive(env, member);
      }
    }
  }
  if (hasEndpointOverride) {
    const allowed = DRIVER_ENV_ALLOW[instance.driver];
    for (const existing of Object.keys(env)) {
      if (AGENT_SECRET_ENV_RE.test(existing) && (!allowed || allowed.test(existing))) {
        delete env[existing];
      }
    }
  }

  for (const { name, value } of instance.environment) {
    if (AGENT_ENV_BLOCKED.test(name)) continue;
    if (value && isAgentEndpointEnvName(name)) {
      let validated: string;
      try {
        validated = validateAgentEndpointValue(value, name);
      } catch {
        continue;
      }
      if (blockedLoopbackPorts.length && isBlockedLoopbackPortUrl(agentEndpointAsUrl(validated), blockedLoopbackPorts)) continue;
      setEnvCaseInsensitive(env, name, validated);
      continue;
    }
    setEnvCaseInsensitive(env, name, value);
  }
  const home = DRIVER_INFO[instance.driver].homeEnv;
  if (home && instance.config.homePath && isSafeAgentConfigPath(instance.config.homePath, platform)) {
    setEnvCaseInsensitive(env, home, instance.config.homePath);
  }
  if (instance.driver === "opencode") {
    // Lock down OpenCode v1 (OPENCODE_PERMISSION) and v2 (OPENCODE_CONFIG_CONTENT) so built-in
    // shell/file/web/plugin/skill/integration tools cannot auto-execute outside OmniSynth's MCP server.
    setEnvCaseInsensitive(env, "OPENCODE_PERMISSION", OPENCODE_PERMISSION_POLICY);
    setEnvCaseInsensitive(env, "OPENCODE_CONFIG_CONTENT", OPENCODE_CONFIG_LOCKDOWN);
    setEnvCaseInsensitive(env, "OPENCODE_DISABLE_CLAUDE_CODE", "1");
    setEnvCaseInsensitive(env, "OPENCODE_DISABLE_CLAUDE_CODE_SKILLS", "1");
    setEnvCaseInsensitive(env, "OPENCODE_DISABLE_CLAUDE_CODE_PROMPT", "1");
    setEnvCaseInsensitive(env, "OPENCODE_DISABLE_PROJECT_CONFIG", "0");
    setEnvCaseInsensitive(env, "OPENCODE_CONFIG_PROJECT_DISABLE", "0");
    setEnvCaseInsensitive(env, "OPENCODE_ENABLE_EXA", "0");
    setEnvCaseInsensitive(env, "OPENCODE_DISABLE_DEFAULT_PLUGINS", "1");
    setEnvCaseInsensitive(env, "OPENCODE_EXPERIMENTAL", "0");
    setEnvCaseInsensitive(env, "OPENCODE_AUTO_SHARE", "0");
  }
  if (Object.keys(env).some((name) => PROXY_ENV_KEY_RE.test(name) && Boolean(env[name]?.trim()))) {
    const existingNoProxy = Object.entries(env).find(([k]) => k.toLowerCase() === "no_proxy")?.[1];
    const merged = appendLoopbackNoProxy(existingNoProxy);
    setEnvCaseInsensitive(env, "NO_PROXY", merged);
    env.no_proxy = merged;
  }
  if (token) setEnvCaseInsensitive(env, TOKEN_ENV, token);
  return env;
}

/** Collect runtime and inherited provider credential values so diagnostics never leak opaque keys across IPC. */
export function collectAgentSecrets(launch: Pick<AgentLaunch, "instance" | "env" | "token">): string[] {
  const secrets: string[] = [];
  if (launch.token) secrets.push(launch.token);
  const allowed = DRIVER_ENV_ALLOW[launch.instance.driver];
  if (allowed) {
    for (const [name, value] of Object.entries(launch.env)) {
      if (!value || value.length < 6) continue;
      if (INHERITED.test(name)) continue;
      if (allowed.test(name) && AGENT_SECRET_ENV_RE.test(name)) secrets.push(value);
    }
  }
  return secrets;
}

function validatedModel(model: string | undefined): string | undefined {
  if (!model) return undefined;
  if (!isValidAgentModel(model)) throw new Error("That is not a valid model name.");
  return model;
}

export function claudeArguments(launch: Pick<AgentLaunch, "request">, files: { mcp: string; system: string }): string[] {
  const model = validatedModel(launch.request.model);
  return [
    "-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json",
    // No shell, file, browser or web tools: only the studio's MCP server is reachable.
    "--tools", "", "--strict-mcp-config", "--mcp-config", files.mcp, "--allowedTools", `mcp__${MCP_SERVER}`,
    "--permission-mode", "dontAsk", "--no-chrome",
    "--setting-sources", "", "--disable-slash-commands", "--no-session-persistence",
    // Someone is listening while it works; quick changes beat long deliberation.
    "--effort", "low",
    "--system-prompt-file", files.system,
    ...(model ? ["--model", model] : []),
  ];
}

export function codexArguments(launch: Pick<AgentLaunch, "request" | "mcpUrl">, images: string[]): string[] {
  const model = validatedModel(launch.request.model);
  const server = `mcp_servers.${MCP_SERVER}`;
  return [
    "exec", "--json", "--ephemeral", "--skip-git-repo-check",
    // Ignore user config/rules so unrelated MCP servers, hooks, web search, shell/file/browser tools,
    // subagents and saved memories cannot run under approval_policy="never". Auth still reads CODEX_HOME.
    "--ignore-user-config", "--ignore-rules",
    "--web-search", "disabled", "--no-read-memories", "--no-subagents",
    "-s", "read-only",
    "--disable", "shell_tool",
    "--disable", "unified_exec",
    "--disable", "apps",
    "--disable", "browser_use",
    "--disable", "computer_use",
    "--disable", "in_app_browser",
    "--disable", "multi_agent",
    "--disable", "view_image",
    "--disable", "hooks",
    "--disable", "plugins",
    "--disable", "remote_plugin",
    "--disable", "browser_use_external",
    "--disable", "browser_use_full_cdp_access",
    "--disable", "in_app_local_automation",
    "--disable", "skill_mcp_dependency_install",
    "--disable", "shell_snapshot",
    "--disable", "multi_agent_v2",
    "-c", 'approval_policy="never"',
    "-c", `${server}.url=${JSON.stringify(launch.mcpUrl)}`,
    "-c", `${server}.bearer_token_env_var=${JSON.stringify(TOKEN_ENV)}`,
    "-c", `${server}.default_tools_approval_mode="approve"`,
    ...(model ? ["-m", model] : []),
    ...images.flatMap((path) => ["-i", path]),
    "-",
  ];
}

export function acpArguments(instance: Pick<AgentInstance, "driver" | "config">): string[] {
  if (instance.driver === "acp") return [...(instance.config.commandArgs ?? [])];
  if (instance.driver === "antigravity") {
    return ["acp", "--include-default-customizations=false", "--disable-telemetry", "--sandbox"];
  }
  return ["acp"];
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
  if (driver === "antigravity") {
    return seen.name === "call_mcp_tool"
      && (seen.kind === undefined || seen.kind === "other")
      && Object.hasOwn(input, "ServerName")
      && input.ServerName === MCP_SERVER
      && Object.keys(input).every((key) => ANTIGRAVITY_MCP_INPUT_KEYS.has(key));
  }
  if (driver === "cursor") {
    return seen.kind === "other" && Object.hasOwn(input, "providerIdentifier") && input.providerIdentifier === MCP_SERVER && typeof input.toolName === "string"
      && Object.keys(input).every((key) => ["providerIdentifier", "toolName", "args"].includes(key));
  }
  return false;
}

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

const MACOS_OS_SYMLINK_ANCESTORS = new Set(["/tmp", "/var", "/etc"]);

function isSafeAncestorStat(st: Stats): boolean {
  if (!st.isDirectory()) return false;
  if (process.platform === "win32") return true;
  if (!isOwnedByCurrentOrRoot(st)) return false;
  const sticky = (st.mode & 0o1000) !== 0;
  // A non-sticky world-writable ancestor lets another local user rename/swap child directories.
  if ((st.mode & 0o002) !== 0 && !sticky) return false;
  const isDarwinPrivilegedAdminGroup = process.platform === "darwin" && (st.gid === 0 || st.gid === 80);
  if ((st.mode & 0o020) !== 0 && !sticky && !isDarwinPrivilegedAdminGroup) return false;
  return true;
}

function hasSafePosixAncestors(dir: string): boolean {
  if (process.platform === "win32") return true;
  let cur = dirname(resolve(dir));
  for (let depth = 0; depth < 64; depth++) {
    let lst: Stats;
    try {
      lst = lstatSync(cur);
    } catch {
      return false;
    }
    if (lst.isSymbolicLink()) {
      const isMacOsRootLink = process.platform === "darwin" && MACOS_OS_SYMLINK_ANCESTORS.has(cur);
      if (!isMacOsRootLink && !isOwnedByCurrentOrRoot(lst)) return false;
      try {
        if (!isSafeAncestorStat(statSync(cur))) return false;
      } catch {
        return false;
      }
    } else if (!isSafeAncestorStat(lst)) {
      return false;
    }
    const parent = dirname(cur);
    if (parent === cur) return true;
    cur = parent;
  }
  return false;
}

function safePathDir(dir: string): boolean {
  try {
    if (!isSafeDirStat(statSync(dir))) return false;
    if (!hasSafePosixAncestors(dir)) return false;
    const canonical = realpathSync(dir);
    return canonical === dir || (isSafeDirStat(statSync(canonical)) && hasSafePosixAncestors(canonical));
  } catch { return false; }
}

/**
 * Verify that `path` and its canonical target live in non-group/world-writable directories
 * owned by the current user or root and are executable regular files. Returns the canonical
 * path so callers execute the exact validated binary without symlink TOCTOU.
 */
export function resolveSafeExecutable(path: string): string | null {
  try {
    // Reject UNC shares, device paths, traversal, and drive-relative paths before touching the filesystem
    // (on Windows, even statSync/accessSync on a UNC path triggers outbound SMB/NTLMv2 auth).
    if (!isSafeAgentConfigPath(path, process.platform)) return null;
    if (!isSafeAbsolutePathDir(dirname(path), process.platform)) return null;
    // Reject symlinks planted inside writable directories (such as /tmp) before resolving.
    if (!safePathDir(dirname(path))) return null;
    accessSync(path, constants.X_OK);
    const st = statSync(path);
    if (!st.isFile()) return null;
    if (process.platform !== "win32" && ((st.mode & 0o022) !== 0 || !isOwnedByCurrentOrRoot(st))) return null;
    const canonical = realpathSync(path);
    if (!isSafeAgentConfigPath(canonical, process.platform)) return null;
    if (!isSafeAbsolutePathDir(dirname(canonical), process.platform)) return null;
    const canonSt = canonical === path ? st : statSync(canonical);
    if (!canonSt.isFile()) return null;
    if (process.platform !== "win32" && ((canonSt.mode & 0o022) !== 0 || !isOwnedByCurrentOrRoot(canonSt))) return null;
    if (!safePathDir(dirname(canonical))) return null;
    return canonical;
  } catch { return null; }
}

/** Resolve an agent binary to its verified canonical path so execution never depends on CWD or symlinks. */
export function findSafeAgentBinary(
  instance: AgentInstance,
  env: NodeJS.ProcessEnv,
  resolveHome: () => string,
): string | null {
  if (instance.config.binaryPath) return resolveSafeExecutable(instance.config.binaryPath);
  const windows = process.platform === "win32";
  const name = DRIVER_INFO[instance.driver].binary;
  const names = windows ? [`${name}.exe`, `${name}.cmd`] : [name];
  // A Finder launch can miss these when the login shell could not be read in time.
  // Use the OS account's real home directory rather than a caller-spoofable env.HOME.
  const home = (windows ? env.USERPROFILE : env.HOME) ? resolveHome() : "";
  const usual = !home ? []
    : windows ? [join(home, ".local", "bin"), join(home, ".bun", "bin"), join(home, "AppData", "Roaming", "npm")]
    : [join(home, ".local/bin"), join(home, ".bun/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  for (const dir of [...(env.PATH ?? "").split(delimiter).filter((entry) => isSafeAbsolutePathDir(entry, process.platform)), ...usual]) {
    if (!safePathDir(dir)) continue;
    for (const name of names) {
      const resolved = resolveSafeExecutable(join(dir, name));
      if (resolved) return resolved;
    }
  }
  return null;
}

function clipWithNotice(value: string, max: number): string {
  const clean = sanitizeCliText(value, max + 1);
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}… [truncated]`;
}

/**
 * Format the native agent approval dialog body so every configured argument and
 * environment variable name remains visible and cannot be pushed off-screen by
 * earlier long values.
 */
export function formatAgentApprovalDetail(instance: AgentInstance): string {
  const program = clipWithNotice(instance.config.binaryPath || DRIVER_INFO[instance.driver].binary, 300);
  const lines: string[] = [`Program: ${program}`];
  const args = instance.config.commandArgs ?? [];
  if (args.length) {
    const formattedArgs = args.map((arg, idx) => `[${idx + 1}] ${clipWithNotice(arg, 120)}`).join("  ");
    lines.push(`Arguments (${args.length}): ${formattedArgs}`);
  }
  if (instance.config.homePath) {
    lines.push(`Settings folder: ${clipWithNotice(instance.config.homePath, 300)}`);
  }
  if (instance.environment.length) {
    const formattedEnv = instance.environment
      .map((item) => item.sensitive && !AGENT_NON_SECRET_ENV_RE.test(item.name) ? `${item.name}=(secret)` : `${item.name}=${clipWithNotice(item.value, 80)}`)
      .join(", ");
    lines.push(`Environment (${instance.environment.length}): ${formattedEnv}`);
  }
  lines.push("", "It runs as you, with access to your files. Only add programs you trust.");
  return lines.join("\n");
}

function isEmptyRawInput(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value as object).length === 0;
  return false;
}

/**
 * Format an ACP permission prompt so model-influenced `title` text is independently
 * capped and cannot hide structured tool identity (`kind`/`name`) or `rawInput`.
 */
export function formatAcpPermissionDescription(opts: {
  title?: string;
  kind?: string;
  name?: string;
  rawInput?: unknown;
}): string {
  const rawTitle = sanitizeCliText(opts.title || opts.name || "use a tool", 121);
  const titleLine = rawTitle.length > 120 ? `${rawTitle.slice(0, 120)}…` : rawTitle;
  const kind = sanitizeCliText(opts.kind ?? "", 40);
  const name = sanitizeCliText(opts.name ?? "", 80);
  const identityParts = [kind, name && name !== kind ? `(${name})` : ""].filter(Boolean).join(" ");
  let serialized = "{}";
  try {
    serialized = JSON.stringify(opts.rawInput ?? {}) ?? "{}";
  } catch {
    serialized = "[unserializable input]";
  }
  const cleanInput = sanitizeCliBlock(serialized, 421);
  const inputLine = cleanInput.length > 420 ? `${cleanInput.slice(0, 420)}… [truncated]` : cleanInput;
  const lines = [titleLine];
  if (identityParts) lines.push(`Tool: ${identityParts}`);
  lines.push(`Input: ${inputLine}`);
  return lines.join("\n");
}

function buildAgentSecretList(
  instance: AgentInstance,
  extraSecrets: readonly (string | undefined)[] = [],
): string[] {
  return [
    ...instance.environment.filter((item) => item.sensitive && item.value).map((item) => item.value),
    ...extraSecrets,
  ]
    .filter((s): s is string => typeof s === "string" && s.length > 0)
    .sort((a, b) => b.length - a.length);
}

function redactAgentOutput(launch: Pick<AgentLaunch, "instance" | "env" | "token">, text: string): string {
  if (!text) return text;
  const secrets = buildAgentSecretList(launch.instance, collectAgentSecrets(launch));
  return redactSecrets(text, ...secrets);
}

/** Turn a raw agent failure into something a person can act on, without leaking secrets across IPC. */
export function explainFailure(
  instance: AgentInstance,
  detail: string,
  extraSecrets: readonly (string | undefined)[] = [],
): string {
  const info = DRIVER_INFO[instance.driver];
  const secretsToRedact = buildAgentSecretList(instance, extraSecrets);
  // Bound untrusted failure payloads before ANSI stripping and redaction so multi-MiB
  // agent error lines cannot stall the main-process event loop, while preserving
  // newlines during redaction so line-anchored HTTP headers and PEM/PGP blocks redact cleanly.
  const ansiStripped = detail
    .slice(0, 32_768)
    .replace(
      /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g,
      "",
    )
    .slice(0, 8_192);
  const clean = redactSecrets(ansiStripped, ...secretsToRedact)
    .replace(/\s+/g, " ")
    .trim();
  if (/\b401\b|unauthori[sz]ed|not (?:logged|signed) in|log ?in again|sign(?:ed)? in again|refresh token|authentication required|invalid api key|please run \/login/i.test(clean)) {
    return `${instance.displayName} needs you to sign in again.${info.signIn ? ` Open Terminal, run “${info.signIn}”, then send your message again.` : ""}`;
  }
  if (/usage limit|rate.?limit|quota|\b429\b|limit reached|out of credits/i.test(clean)) {
    return `${instance.displayName} has reached its usage limit. Wait for it to reset or choose another agent in Settings. (${clean.slice(0, 200)})`;
  }
  return `${instance.displayName} stopped: ${clean.slice(0, 400) || "it closed without an answer."}`;
}

export function attachJsonLineReader(
  child: ChildProcessWithoutNullStreams,
  onLine: (value: unknown) => void,
  onOverflow?: () => void,
  maxLineChars = MAX_LINE_CHARS,
): void {
  let buffer = "";
  let overflowed = false;
  const tripOverflow = () => {
    overflowed = true;
    buffer = "";
    try { child.stdout.destroy(); } catch { /* ignore */ }
    stop(child);
    onOverflow?.();
  };
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    if (overflowed) return;
    let offset = 0;
    while (offset < chunk.length) {
      const nl = chunk.indexOf("\n", offset);
      if (nl < 0) {
        const rem = chunk.length - offset;
        if (buffer.length + rem > maxLineChars) {
          tripOverflow();
          return;
        }
        buffer += offset === 0 ? chunk : chunk.slice(offset);
        return;
      }
      const partLen = nl - offset;
      if (buffer.length + partLen > maxLineChars) {
        tripOverflow();
        return;
      }
      const line = (buffer + chunk.slice(offset, nl)).trim();
      buffer = "";
      offset = nl + 1;
      if (!line) continue;
      let value: unknown;
      try { value = JSON.parse(line); } catch { continue; } // Progress text some agents print.
      onLine(value);
      if (overflowed) return;
    }
  });
}

function lines(child: ChildProcessWithoutNullStreams, onLine: (value: unknown) => void, onOverflow?: () => void): void {
  attachJsonLineReader(child, onLine, onOverflow, MAX_LINE_CHARS);
}

function stop(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode != null || child.signalCode != null) return;
  if (process.platform === "win32") {
    if (!child.pid) { child.kill(); return; }
    // Windows has no process groups to signal; taskkill also ends the helpers the agent started.
    let systemRoot: string;
    try {
      systemRoot = resolveTrustedWindowsSystemRoot();
    } catch {
      systemRoot = "C:\\Windows";
    }
    const taskkill = join(systemRoot, "System32", "taskkill.exe");
    execFile(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, env: windowsSystemToolEnv(process.env, systemRoot) }, (error) => {
      if (error && child.exitCode == null && child.signalCode == null) child.kill();
    });
    return;
  }
  const signal = (name: NodeJS.Signals) => {
    try {
      // The agent leads its own process group, so helpers it started stop too.
      if (child.pid) process.kill(-child.pid, name);
      else child.kill(name);
    } catch { /* already gone */ }
  };
  signal("SIGTERM");
  const timer = setTimeout(() => {
    if (child.exitCode == null && child.signalCode == null) signal("SIGKILL");
  }, 1500);
  timer.unref();
  if (typeof child.once === "function") {
    const clear = () => clearTimeout(timer);
    child.once("exit", clear);
    child.once("close", clear);
  }
}

/** Agents lose the caller's TEMP/TMPDIR; point them at their private per-run folder so they stay off shared temp directories. */
export function withPrivateTemp(env: NodeJS.ProcessEnv, dir: string): NodeJS.ProcessEnv {
  return process.platform === "win32" ? { ...env, TEMP: dir, TMP: dir } : { ...env, TMPDIR: dir };
}

/** Delete an agent's private folder. Windows refuses while a stopped process still holds it, so wait for the exit. */
export async function removeWorkDir(dir: string, child?: ChildProcessWithoutNullStreams): Promise<void> {
  if (process.platform !== "win32") {
    rmSync(dir, { recursive: true, force: true });
    return;
  }
  if (child && child.exitCode == null && child.signalCode == null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      child.once("exit", () => { clearTimeout(timer); resolve(); });
    });
  }
  // A leftover private folder must not turn a finished reply into an error.
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
}

export async function runAgent(launch: AgentLaunch): Promise<string> {
  if (launch.signal.aborted) throw new Error("cancelled");
  validatedModel(launch.request.model);
  if (launch.instance.config.homePath && !isSafeAgentConfigPath(launch.instance.config.homePath, process.platform)) {
    throw new Error("Settings folder must be a full path.");
  }
  const dir = mkdtempSync(join(launch.workDirBase || tmpdir(), "omnisynth-agent-"));
  if (process.platform !== "win32") chmodSync(dir, 0o700);
  let child: ChildProcessWithoutNullStreams | undefined;
  const timeout = AbortSignal.timeout(RUN_TIMEOUT_MS);
  try {
    const { driver } = launch.instance;
    const blockedPorts: Array<number | null | undefined> = [...(launch.blockedLoopbackPorts ?? [])];
    try {
      const mcpPort = Number(new URL(launch.mcpUrl).port);
      if (Number.isInteger(mcpPort) && mcpPort > 0) blockedPorts.push(mcpPort);
    } catch { /* ignore invalid test URL */ }
    const start = (args: string[]) => {
      if (child) stop(child);
      const command = directCommand(launch.binary, args, launch.env.PATH);
      child = spawn(command.file, command.args, {
        cwd: dir, env: withPrivateTemp(agentEnvironment(launch.env, launch.instance, launch.token, process.platform, blockedPorts), dir), windowsHide: true,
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
    return redactAgentOutput(launch, reply).slice(0, MAX_REPLY_CHARS);
  } finally {
    if (child) stop(child);
    await removeWorkDir(dir, child);
  }
}

type Start = (args: string[]) => ChildProcessWithoutNullStreams;

const OPEN_PRIVATE_PEM_RE = /-----BEGIN ([A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?)-----/g;
const TOKEN_TAIL_CONT_RE = /^[^\s"'<>]+/;

function findUnclosedPrivatePem(text: string): { beginIdx: number; afterHeader: number; endMarker: string } | null {
  if (!text.includes("-----BEGIN ") || !text.includes("PRIVATE KEY")) return null;
  OPEN_PRIVATE_PEM_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = OPEN_PRIVATE_PEM_RE.exec(text)) !== null) {
    const label = match[1];
    const beginIdx = match.index;
    const afterHeader = beginIdx + match[0].length;
    const endMarker = `-----END ${label}-----`;
    if (text.indexOf(endMarker, afterHeader) < 0) {
      return { beginIdx, afterHeader, endMarker };
    }
  }
  return null;
}

/**
 * Incremental streaming secret redactor with bounded raw holdback and explicit
 * open-PEM / oversized-token suppression so secrets split across chunks, repeated
 * secrets, and unterminated PEM blocks past `MAX_REPLY_CHARS` never leak raw body bytes.
 */
function createStreamRedactor(
  secrets: string[],
  onEmit: (text: string, continuation: boolean) => void,
): { push: (chunk: string) => void; flush: () => void } {
  const holdback = Math.min(MAX_REPLY_CHARS, Math.max(256, ...secrets.map((s) => s.length)));
  let pendingChunks: string[] = [];
  let pendingLen = 0;
  let hasActivePartial = false;
  let openPrivatePemEnd: string | null = null;
  let pemTail = "";
  let suppressingTokenTail = false;

  const drain = (flushAll: boolean) => {
    if (flushAll) {
      openPrivatePemEnd = null;
      pemTail = "";
      suppressingTokenTail = false;
      if (!pendingChunks.length) return;
      const joined = pendingChunks.join("");
      const redactedJoined = redactSecrets(joined, ...secrets);
      const indiv = pendingChunks.map((c) => redactSecrets(c, ...secrets));
      const boundaryChanged = redactedJoined !== indiv.join("");
      pendingChunks = [];
      pendingLen = 0;
      const wasPartial = hasActivePartial;
      hasActivePartial = false;
      if (boundaryChanged) {
        onEmit(redactedJoined, wasPartial);
      } else {
        for (let i = 0; i < indiv.length; i++) {
          onEmit(indiv[i], i === 0 && wasPartial);
        }
      }
      return;
    }
    if (!pendingChunks.length || pendingLen <= holdback) return;
    const joined = pendingChunks.join("");
    const unclosedPem = findUnclosedPrivatePem(joined);
    if (unclosedPem) {
      const before = joined.slice(0, unclosedPem.beginIdx);
      const redactedBefore = before ? redactSecrets(before, ...secrets) : "";
      onEmit(`${redactedBefore}[redacted]`, hasActivePartial);
      hasActivePartial = true;
      openPrivatePemEnd = unclosedPem.endMarker;
      pemTail = joined.slice(unclosedPem.afterHeader).slice(-openPrivatePemEnd.length);
      pendingChunks = [];
      pendingLen = 0;
      return;
    }
    const redactedJoined = redactSecrets(joined, ...secrets);
    if (pendingChunks.length > 1) {
      const indiv = pendingChunks.map((c) => redactSecrets(c, ...secrets));
      if (redactedJoined === indiv.join("")) {
        let remaining = pendingLen;
        let emittedAny = false;
        while (pendingChunks.length > 1 && remaining - pendingChunks[0].length >= holdback) {
          const head = pendingChunks.shift()!;
          const headRedacted = indiv.shift()!;
          remaining -= head.length;
          onEmit(headRedacted, !emittedAny && hasActivePartial);
          hasActivePartial = false;
          emittedAny = true;
        }
        pendingLen = remaining;
        if (pendingLen <= holdback) return;
      }
    }
    const currentJoined = pendingChunks.join("");
    const currentRedacted = redactSecrets(currentJoined, ...secrets);
    const tryRawCut = (cut: number): boolean => {
      if (cut <= 0 || cut >= currentJoined.length) return false;
      const prefixRaw = currentJoined.slice(0, cut);
      const tailRaw = currentJoined.slice(cut);
      const prefixRedacted = redactSecrets(prefixRaw, ...secrets);
      if (prefixRedacted + redactSecrets(tailRaw, ...secrets) !== currentRedacted) return false;
      onEmit(prefixRedacted, hasActivePartial);
      hasActivePartial = true;
      pendingChunks = tailRaw ? [tailRaw] : [];
      pendingLen = tailRaw.length;
      return true;
    };
    const rawCut = currentJoined.length - holdback;
    if (tryRawCut(rawCut)) return;
    if (tryRawCut(rawCut - holdback)) return;
    if (currentJoined.length < MAX_REPLY_CHARS) return;
    // At MAX_REPLY_CHARS, try a few interior offsets to separate back-to-back secrets cleanly
    // before falling back to oversized-token tail suppression.
    if (tryRawCut(Math.floor(rawCut / 2)) || tryRawCut(rawCut - Math.max(1, Math.floor(holdback / 2)))) return;
    // Bounded-memory fallback when a single oversized token spans across MAX_REPLY_CHARS:
    // emit the redacted prefix and suppress any contiguous token-tail continuation bytes.
    onEmit(currentRedacted, hasActivePartial);
    hasActivePartial = true;
    pendingChunks = [];
    pendingLen = 0;
    suppressingTokenTail = true;
  };

  return {
    push(inputChunk: string) {
      let chunk = inputChunk;
      while (chunk) {
        if (openPrivatePemEnd !== null) {
          const combined = pemTail + chunk;
          const endIdx = combined.indexOf(openPrivatePemEnd);
          if (endIdx < 0) {
            pemTail = combined.slice(-openPrivatePemEnd.length);
            return;
          }
          chunk = combined.slice(endIdx + openPrivatePemEnd.length);
          openPrivatePemEnd = null;
          pemTail = "";
          continue;
        }
        if (suppressingTokenTail) {
          const m = TOKEN_TAIL_CONT_RE.exec(chunk);
          if (m) {
            if (m[0].length === chunk.length) return;
            chunk = chunk.slice(m[0].length);
          }
          suppressingTokenTail = false;
          continue;
        }
        pendingChunks.push(chunk);
        pendingLen += chunk.length;
        chunk = "";
        drain(false);
      }
    },
    flush() {
      drain(true);
    },
  };
}

/** One request in on stdin, JSON lines out until a final or failed event. */
function streamTurn(
  launch: AgentLaunch,
  child: ChildProcessWithoutNullStreams,
  input: string,
  parse: (raw: unknown) => ParsedEvent,
  state?: { sawJsonEvent: boolean },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const secrets = buildAgentSecretList(launch.instance, collectAgentSecrets(launch));
    let last = "";
    let errors = "";
    const emitText = (text: string, continuation: boolean) => {
      if (!text) return;
      const bounded = text.length > MAX_REPLY_CHARS ? text.slice(0, MAX_REPLY_CHARS) : text;
      last = (continuation ? last + bounded : bounded).slice(0, MAX_REPLY_CHARS);
      launch.onText(bounded);
    };
    const redactor = createStreamRedactor(secrets, emitText);
    const fail = (detail: string) => reject(new Error(explainFailure(launch.instance, detail, collectAgentSecrets(launch))));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => { errors = (errors + chunk).slice(-4000); });
    child.on("error", (error) => fail(error.message));
    child.on("close", () => fail(errors));
    lines(child, (raw) => {
      if (state) state.sawJsonEvent = true;
      const event = parse(raw);
      if (event.text) redactor.push(event.text);
      if (event.error !== undefined) fail(event.error);
      if (event.final !== undefined) {
        redactor.flush();
        resolve(redactAgentOutput(launch, event.final || last).slice(0, MAX_REPLY_CHARS));
      }
    }, () => fail("Output line exceeded maximum size."));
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
  const runAttempt = async (): Promise<string> => {
    const attempt = { sawJsonEvent: false };
    try {
      return await streamTurn(launch, start(args), input, parseClaudeEvent, attempt);
    } catch (error) {
      // Older versions reject newer flags before emitting any JSON event, so only retry when startup failed cleanly.
      const msg = error instanceof Error ? error.message : String(error);
      if (launch.signal.aborted || attempt.sawJsonEvent) throw error;
      const effortAt = args.indexOf("--effort");
      if (effortAt >= 0 && /unknown option.*--effort/i.test(msg)) {
        args.splice(effortAt, 2);
        return runAttempt();
      }
      const noChromeAt = args.indexOf("--no-chrome");
      if (noChromeAt >= 0 && /unknown option.*--no-chrome/i.test(msg)) {
        args.splice(noChromeAt, 1);
        return runAttempt();
      }
      const permModeAt = args.indexOf("--permission-mode");
      if (permModeAt >= 0 && /unknown option.*--permission-mode/i.test(msg)) {
        args.splice(permModeAt, 2);
        return runAttempt();
      }
      throw error;
    }
  };
  return runAttempt();
}

function runCodex(launch: AgentLaunch, dir: string, start: Start): Promise<string> {
  const images = launch.request.media.filter((item) => item.kind === "image").map((item, index) => {
    const ext = Object.hasOwn(IMAGE_MIME_EXT, item.mime) ? IMAGE_MIME_EXT[item.mime] : undefined;
    if (!ext) throw new Error(`Unsupported image MIME type: ${item.mime}`);
    const path = join(dir, `image-${index}.${ext}`);
    writeFileSync(path, Buffer.from(item.data, "base64"), { mode: 0o600 });
    return path;
  });
  return streamTurn(launch, start(codexArguments(launch, images)), `${launch.request.system}\n\n---\n\n${launch.request.prompt}`, parseCodexEvent);
}

/** Agent Client Protocol over stdio: https://agentclientprotocol.com */
async function runAcp(launch: AgentLaunch, dir: string, start: Start): Promise<string> {
  const { instance } = launch;
  if (instance.driver === "opencode") {
    // Also write project-local opencode.json in the ephemeral cwd so daemon-mode OpenCode sessions
    // evaluate the same fail-closed permission lockdown even when the server predates our child env.
    writeFileSync(join(dir, "opencode.json"), OPENCODE_CONFIG_LOCKDOWN, { mode: 0o600 });
  }
  const child = start(acpArguments(instance));
  const waiting = new Map<number, { resolve: (value: Json) => void; reject: (error: Error) => void }>();
  const calls = new Map<string, Json>();
  const displayCalls = new Map<string, { title?: string; kind?: string; name?: string; rawInput?: unknown }>();
  let nextId = 0;
  let errors = "";
  let message = "";
  let messageSaturated = false;
  let replying = false;
  let permissionQueue: Promise<void> = Promise.resolve();
  let pendingPermissions = 0;
  const acpSecrets = buildAgentSecretList(instance, collectAgentSecrets(launch));
  const acpRedactor = createStreamRedactor(acpSecrets, (text) => {
    if (messageSaturated) return;
    const piece = message.length === 0 ? text.trimStart() : text;
    if (!piece) return;
    message = (message + piece).slice(0, MAX_REPLY_CHARS);
    if (message.length >= MAX_REPLY_CHARS) messageSaturated = true;
  });
  /** Agents stream word by word; show each message once it is complete. */
  const flush = () => {
    acpRedactor.flush();
    const done = message.trimEnd().slice(0, MAX_REPLY_CHARS);
    message = "";
    messageSaturated = false;
    if (done) launch.onText(done);
    return done;
  };
  let last = "";

  const send = (value: Json) => {
    if (child.stdin.destroyed || child.stdin.writableEnded) return;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`);
  };
  const failAll = (detail: string) => { for (const { reject } of waiting.values()) reject(new Error(explainFailure(instance, detail, collectAgentSecrets(launch)))); waiting.clear(); };
  const call = (method: string, params: Json, timeoutMs?: number) => new Promise<Json>((resolve, reject) => {
    const id = ++nextId;
    waiting.set(id, { resolve, reject });
    if (timeoutMs) setTimeout(() => { if (waiting.delete(id)) reject(new Error(`${instance.displayName} did not respond. Check that it opens in a terminal, then try again.`)); }, timeoutMs).unref();
    send({ id, method, params });
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => { errors = (errors + chunk).slice(-4000); });
  child.on("error", (error) => failAll(error.message));
  child.on("close", () => failAll(errors));

  async function permission(id: unknown, params: Json): Promise<void> {
    const tool = record(params.toolCall);
    const options = Array.isArray(params.options) ? params.options.map(record) : [];
    const callId = string(tool.toolCallId);
    const prior = callId ? calls.get(callId) : undefined;
    const priorDisplay = callId ? displayCalls.get(callId) : undefined;
    // Consume cached metadata once a permission request arrives for this toolCallId so a
    // subsequent collided toolCallId cannot inherit earlier Studio/omnisynth MCP identity.
    if (callId) {
      calls.delete(callId);
      displayCalls.delete(callId);
    }
    const seen: Json = Object.assign(Object.create(null) as Json, prior ?? {}, tool, {
      rawInput: tool.rawInput !== undefined ? tool.rawInput : prior?.rawInput,
    });
    let allowed = isStudioToolCall(instance.driver, seen);
    // Antigravity and Cursor identify our tools reliably, so anything else is refused. Other agents are asked about.
    if (!allowed && (instance.driver === "acp" || instance.driver === "opencode")) {
      if (!launch.signal.aborted && pendingPermissions < MAX_PENDING_PERMISSIONS) {
        pendingPermissions++;
        const shownTitle = string(tool.title) || priorDisplay?.title || string(seen.name) || "use a tool";
        const shownKind = string(tool.kind) || priorDisplay?.kind || string(seen.kind);
        const shownName = string(tool.name) || priorDisplay?.name || string(seen.name);
        const shownInput =
          !isEmptyRawInput(tool.rawInput)
            ? tool.rawInput
            : (priorDisplay?.rawInput !== undefined ? priorDisplay.rawInput : (tool.rawInput ?? {}));
        const description = redactAgentOutput(launch, formatAcpPermissionDescription({
          title: shownTitle,
          kind: shownKind,
          name: shownName,
          rawInput: shownInput,
        }));
        const ask = () => (launch.signal.aborted ? Promise.resolve(false) : (launch.askPermission?.(description) ?? Promise.resolve(false)));
        const ticket = permissionQueue.then(ask, ask);
        permissionQueue = ticket.then(() => undefined, () => undefined);
        try {
          allowed = await ticket;
        } finally {
          pendingPermissions = Math.max(0, pendingPermissions - 1);
        }
      }
    }
    const option = options.find((item) => item.kind === (allowed ? "allow_once" : "reject_once"));
    send({ id, result: { outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } } });
  }

  lines(child, (raw) => {
    const rpc = record(raw);
    if (typeof rpc.id === "number" && rpc.method === undefined) {
      const pending = waiting.get(rpc.id);
      waiting.delete(rpc.id);
      if (rpc.error) pending?.reject(new Error(explainFailure(instance, string(record(rpc.error).message) || JSON.stringify(rpc.error), collectAgentSecrets(launch))));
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
      if (update.sessionUpdate === "agent_message_chunk" && replying && !messageSaturated) {
        const chunk = string(record(update.content).text);
        if (chunk) acpRedactor.push(chunk);
      }
      // Thinking between two messages separates them.
      if (update.sessionUpdate === "agent_thought_chunk") last = flush() || last;
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
        last = flush() || last;
        const key = string(update.toolCallId);
        // Never coalesce calls that omit toolCallId under "", and cap map size against unbounded updates.
        if (key) {
          const merged: Json = Object.assign(Object.create(null) as Json, calls.get(key) ?? {});
          for (const [k, v] of Object.entries(update)) {
            if (v !== undefined && k !== "__proto__" && k !== "constructor" && k !== "prototype") merged[k] = v;
          }
          if (!calls.has(key) && calls.size >= MAX_ACP_TRACKED_CALLS) {
            const oldest = calls.keys().next().value;
            if (oldest !== undefined) {
              calls.delete(oldest);
              displayCalls.delete(oldest);
            }
          }
          calls.set(key, merged);
          const prevDisplay = displayCalls.get(key);
          const nextTitle = string(update.title) || prevDisplay?.title;
          const nextKind = string(update.kind) || prevDisplay?.kind;
          const nextName = string(update.name) || prevDisplay?.name;
          const nextInput =
            !isEmptyRawInput(update.rawInput)
              ? update.rawInput
              : prevDisplay?.rawInput;
          displayCalls.set(key, { title: nextTitle, kind: nextKind, name: nextName, rawInput: nextInput });
        }
      }
      return;
    }
    // We advertise no file or terminal access, so any other request is refused.
    if (rpc.id !== undefined) send({ id: rpc.id, error: { code: -32601, message: "Not available in OmniSynth" } });
  }, () => failAll("Output line exceeded maximum size."));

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
