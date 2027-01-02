import { validateServiceBaseUrl } from "./http.ts";

/**
 * Agent providers: coding agents already installed and signed in on this
 * computer (Claude Code, Codex, Antigravity, Cursor, OpenCode or any Agent
 * Client Protocol command) that can produce music with the plan the artist
 * already pays for.
 *
 * The instance format (driver, displayName, environment, enabled and a
 * driver-specific config with binaryPath/homePath) follows T3 Code's provider
 * instances so a setup can be carried over. See third-party/t3code-MIT.txt.
 */

export const AGENT_DRIVERS = ["claudeAgent", "codex", "antigravity", "cursor", "opencode", "acp"] as const;
export type AgentDriver = (typeof AGENT_DRIVERS)[number];

/** Selected in Settings and stored as a provider id: `agent:<instance id>`. */
export type AgentProviderId = `agent:${string}`;

export interface AgentEnvironmentVariable {
  name: string;
  value: string;
  sensitive: boolean;
  /** The renderer never receives a sensitive value; true means one is stored. */
  valueRedacted?: boolean;
}

export interface AgentConfig {
  /** Executable to run. Empty finds the driver's usual command on PATH. */
  binaryPath?: string;
  /** Separate settings/sign-in directory (CLAUDE_CONFIG_DIR, CODEX_HOME). */
  homePath?: string;
  /** Extra arguments. Only the custom ACP driver uses them. */
  commandArgs?: string[];
  /** Model to request. Empty keeps the agent's own default. */
  model?: string;
}

export interface AgentInstance {
  id: string;
  driver: AgentDriver;
  displayName: string;
  enabled: boolean;
  environment: AgentEnvironmentVariable[];
  config: AgentConfig;
}

export type AgentHealth = "ready" | "installed" | "signin" | "missing" | "off";

export interface AgentStatus extends AgentInstance {
  health: AgentHealth;
  /** One plain sentence for the person looking at Settings. */
  note: string;
}

export interface AgentDriverInfo {
  label: string;
  binary: string;
  /** What someone would call the plan that pays for it. */
  plan: string;
  signIn: string;
  homeEnv?: string;
  installUrl: string;
}

export const DRIVER_INFO: Record<AgentDriver, AgentDriverInfo> = {
  claudeAgent: { label: "Claude", binary: "claude", plan: "your Claude plan", signIn: "claude auth login", homeEnv: "CLAUDE_CONFIG_DIR", installUrl: "https://claude.com/product/claude-code" },
  codex: { label: "ChatGPT", binary: "codex", plan: "your ChatGPT plan", signIn: "codex login", homeEnv: "CODEX_HOME", installUrl: "https://developers.openai.com/codex/cli" },
  antigravity: { label: "Gemini", binary: "agy", plan: "your Google account", signIn: "agy login", installUrl: "https://antigravity.google" },
  cursor: { label: "Cursor", binary: "cursor-agent", plan: "your Cursor plan", signIn: "cursor-agent login", installUrl: "https://cursor.com/cli" },
  opencode: { label: "OpenCode", binary: "opencode", plan: "your OpenCode providers", signIn: "opencode auth login", installUrl: "https://opencode.ai" },
  acp: { label: "Custom agent", binary: "", plan: "your own agent", signIn: "", installUrl: "https://agentclientprotocol.com" },
};

const ID = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const MODEL_NAME = /^[a-zA-Z0-9][\w./:@+\[\]-]{0,255}$/;
const ENV_NAME = /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/;
/** Env variable names describing endpoints, paths, files, binaries, configs, domains, resources, execution hooks, or hosts that must never be hidden as `(secret)` in approval/UI views. */
export const AGENT_NON_SECRET_ENV_RE = /(?:_URL|_URI|_BASE|_ENDPOINT|_HOST|_ORIGIN|_PORT|_PATH|_DIR|_DOMAIN|_RESOURCE|_FILE|_CONFIG|_BIN|_EXE|_CMD|_SCRIPT|_SOCKET|_PRELOAD|_INSPECT|_CONNECT_TO|_EXECUTABLE|_HELPER|_WRAPPER|_ENV_VAR|_FILE_DESCRIPTOR|_ROOT|_IP|_SHELL|_EDITOR|_PAGER|_BROWSER|_INCLUDE|_HOOKS|_PROFILING|_SCAN_DIR|_CERT|_PROFILER|_MODULES|_TUNABLES|_INDEX|_GEMFILE)$|^(?:KUBECONFIG|FFREPORT|BUN_.*|AWS_ENDPOINT_URL_.*|CLOUDSDK_API_ENDPOINT_OVERRIDES_.*|OPENCODE_EXPERIMENTAL|OPENCODE_AUTO_SHARE|OPENSSL_CONF_INCLUDE|OPENSSL_DIR|NODE_USE_SYSTEM_CA|GEMINI_CLI_HOME|GEMINI_(?:WRITE_)?SYSTEM_MD|GOOGLE_GENAI_USE_VERTEXAI|CURL_ALL_PROXY|CGI_HTTP_PROXY|EDITOR|VISUAL|BROWSER|PAGER|MANPAGER|WGETRC|PHPRC|PHP_INI_DIR|GOENV|GOFLAGS|GOTOOLCHAIN|GOPROXY|GOSUMDB|GONOSUMDB|PYTHONBREAKPOINT|PYTHONINSPECT|PIP_(?:CERT|TRUSTED_HOST|PROXY|FIND_LINKS)|UV_(?:INSECURE_HOST|DEFAULT_INDEX|NATIVE_TLS|PYTHON_INSTALL_MIRROR)|PERL5DB|PERL5DB_CMD|BUNDLE_GEMFILE|GEM_HOME|RUBYPATH|RUSTFLAGS|RUSTDOCFLAGS|CARGO_(?:HOME|ENCODED_RUSTFLAGS|BUILD_RUSTFLAGS|BUILD_RUSTC|TARGET_.*_(?:RUNNER|LINKER|RUSTFLAGS)|HTTP_(?:CAINFO|CHECK_REVOKE|PROXY)|REGISTRIES_.*_INDEX)|RUSTUP_HOME|CC|CXX|MAKE|MAKEFLAGS|GNUMAKEFLAGS|MFLAGS|CMAKE_TOOLCHAIN_FILE|GRADLE_OPTS|MAVEN_OPTS|SBT_OPTS|ANT_OPTS|GNUPGHOME|PROGRAMFILES|PROGRAMW6432|COMMONPROGRAMFILES|ALLUSERSPROFILE|SYSTEMDRIVE|XDG_RUNTIME_DIR|LESSOPEN|LESSCLOSE|RSYNC_RSH|GIT_PROXY_COMMAND|SSH_ASKPASS_REQUIRE|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|IBM_JAVA_OPTIONS|CLASSPATH|DOTNET_STARTUP_HOOKS|DOTNET_ADDITIONAL_DEPS|COR_ENABLE_PROFILING|COR_PROFILER|CORECLR_PROFILER|CLOUDSDK_(?:PYTHON|AUTH_DISABLE_SSL_VALIDATION|PROXY_(?:ADDRESS|TYPE|PORT))|DOCKER_TLS_VERIFY|DENO_TLS_CA_STORE|CURL_HOME|GLIBC_TUNABLES|GTK_MODULES|GTK3_MODULES|RES_OPTIONS|LOCALDOMAIN|NPM_CONFIG_(?:USERCONFIG|GLOBALCONFIG|SCRIPT_SHELL|CA|CAFILE|STRICT_SSL|REGISTRY|NODE_OPTIONS)|YARN_(?:ENABLE_STRICT_SSL|HTTP_PROXY|HTTPS_PROXY|NPM_REGISTRY_SERVER|RC_FILENAME))$/i;
/** Env variable names carrying service endpoint URLs that must pass URL/scheme/internal-host validation. */
export const AGENT_ENDPOINT_URL_ENV_RE = /(?:_BASE_URL|_API_BASE|_API_URL|_ENDPOINT_URL|_ENDPOINT|_URL|_URI|_ORIGIN|_BASE)$|^(?:AWS_ENDPOINT_URL_|CLOUDSDK_API_ENDPOINT_OVERRIDES_)/i;
/** Env variable names carrying host or host:port endpoints (e.g. `OLLAMA_HOST`). */
export const AGENT_HOST_ENV_RE = /_HOST$/i;

export function isAgentEndpointEnvName(name: string): boolean {
  return AGENT_ENDPOINT_URL_ENV_RE.test(name) || AGENT_HOST_ENV_RE.test(name);
}
/** Variables that change what code a child process loads, weaken TLS, or redirect hooks/temp dirs/proxies rather than configure the agent. */
export const AGENT_ENV_BLOCKED = /^(?:DYLD_.*|LD_.*|NODE_(?:OPTIONS|PATH|EXTRA_CA_CERTS|TLS_REJECT_UNAUTHORIZED|REDIRECT_WARNINGS|V8_COVERAGE|COMPILE_CACHE.*|REPL_EXTERNAL_MODULE|USE_ENV_PROXY|USE_SYSTEM_CA)|BUN_.*|SSLKEYLOGFILE|SSL_CERT_(?:FILE|DIR)|OPENSSL_(?:CONF(?:_INCLUDE)?|MODULES|ENGINES|DIR)|CURL_CA_BUNDLE|CURL_HOME|CURL_ALL_PROXY|CGI_HTTP_PROXY|WGETRC|NETRC|REQUESTS_CA_BUNDLE|GRPC_DEFAULT_SSL_ROOTS_FILE_PATH|AWS_CA_BUNDLE|AWS_(?:CONFIG_FILE|SHARED_CREDENTIALS_FILE|WEB_IDENTITY_TOKEN_FILE|CONTAINER_AUTHORIZATION_TOKEN_FILE|CONTAINER_CREDENTIALS_(?:FULL|RELATIVE)_URI|EC2_METADATA_SERVICE_ENDPOINT|ENDPOINT_URL_.*)|CLOUDSDK_(?:PYTHON|CONFIG|AUTH_DISABLE_SSL_VALIDATION|CORE_CUSTOM_CA_CERTS_FILE|API_ENDPOINT_OVERRIDES_.*|PROXY_(?:ADDRESS|TYPE|PORT))|DENO_CERT|DENO_TLS_CA_STORE|NPM_CONFIG_.*|YARN_(?:ENABLE_STRICT_SSL|CA_FILE_PATH|HTTP_PROXY|HTTPS_PROXY|NPM_REGISTRY_SERVER|RC_FILENAME)|BASH_ENV|BASHOPTS|BASH_FUNC_.*|ENV|ZDOTDIR|CDPATH|SHELL|SHELLOPTS|PS4|PROMPT_COMMAND|FPATH|IFS|COMSPEC|PATHEXT|PSMODULEPATH|USERPROFILE|APPDATA|LOCALAPPDATA|HOMEDRIVE|HOMEPATH|SYSTEMROOT|SYSTEMDRIVE|WINDIR|PROGRAMDATA|PROGRAMFILES|PROGRAMW6432|COMMONPROGRAMFILES|ALLUSERSPROFILE|PYTHONSTARTUP|PYTHONPATH|PYTHONHOME|PYTHONUSERBASE|PYTHONBREAKPOINT|PYTHONINSPECT|PIP_(?:CONFIG_FILE|CERT|TRUSTED_HOST|INDEX_URL|EXTRA_INDEX_URL|PROXY|FIND_LINKS|CLIENT_CERT)|UV_(?:CONFIG_FILE|INSECURE_HOST|INDEX_URL|EXTRA_INDEX_URL|DEFAULT_INDEX|INDEX|NATIVE_TLS|PYTHON_INSTALL_MIRROR)|PERL5OPT|PERL5LIB|PERLLIB|PERL5DB(?:_CMD)?|RUBYOPT|RUBYLIB|RUBYPATH|DLN_LIBRARY_PATH|BUNDLE_(?:GEMFILE|APP_CONFIG|USER_CONFIG)|GEM_(?:HOME|PATH)|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|IBM_JAVA_OPTIONS|GRADLE_OPTS|MAVEN_OPTS|SBT_OPTS|ANT_OPTS|CLASSPATH|DOTNET_(?:STARTUP_HOOKS|ADDITIONAL_DEPS)|COR_(?:ENABLE_PROFILING|PROFILER(?:_PATH)?)|CORECLR_(?:ENABLE_PROFILING|PROFILER(?:_PATH)?)|PHP_INI_SCAN_DIR|PHP_INI_DIR|PHPRC|RUSTC_(?:WRAPPER|WORKSPACE_WRAPPER)|RUSTFLAGS|RUSTDOCFLAGS|CARGO_(?:HOME|ENCODED_RUSTFLAGS|BUILD_RUSTFLAGS|BUILD_RUSTC(?:_(?:WORKSPACE_)?WRAPPER)?|TARGET_.*_(?:RUNNER|LINKER|RUSTFLAGS)|HTTP_(?:CAINFO|CHECK_REVOKE|PROXY)|REGISTRIES_.*_INDEX)|RUSTUP_HOME|CC|CXX|MAKE|MAKEFLAGS|GNUMAKEFLAGS|MFLAGS|CMAKE_TOOLCHAIN_FILE|GNUPGHOME|GOENV|GOFLAGS|GOTOOLCHAIN|GOPROXY|GOSUMDB|GONOSUMDB|GLIBC_TUNABLES|GTK3?_MODULES|GTK_IM_MODULE_FILE|GDK_PIXBUF_MODULE_FILE|GTK_PATH|GIO_EXTRA_MODULES|QT_PLUGIN_PATH|G_MODULE_PATH|RES_OPTIONS|LOCALDOMAIN|DENO_DIR|EDITOR|VISUAL|BROWSER|PAGER|MANPAGER|LESSOPEN|LESSCLOSE|RSYNC_RSH|GIT_(?:SSH|SSH_COMMAND|EXEC_PATH|TEMPLATE_DIR|CONFIG(?:_.*)?|EXTERNAL_DIFF|ASKPASS|DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PROXY_COMMAND|SSL_CAINFO|SSL_NO_VERIFY|EDITOR|PAGER|SEQUENCE_EDITOR)|SSH_(?:ASKPASS(?:_REQUIRE)?|AUTH_SOCK|AGENT_PID)|GPG_AGENT_INFO|DOCKER_(?:HOST|CERT_PATH|CONFIG|TLS_VERIFY)|KUBECONFIG|PLAYWRIGHT_.*|PW_.*|CHROME_LOG_FILE|FFREPORT|FFMPEG_DATADIR|AVCONV_DATADIR|DITTO_.*|HEYDITTO_.*|OPENROUTER_.*|GCONV_PATH|HOSTALIASES|TMPDIR|TEMP|TMP|XDG_(?:CONFIG_HOME|DATA_HOME|CONFIG_DIRS|DATA_DIRS|STATE_HOME|CACHE_HOME|RUNTIME_DIR)|CLAUDECODE|CLAUDE_CONFIG_DIR|CURSOR_(?:CONFIG_DIR|DATA_DIR|AGENT_STORE_DIR|PLUGIN_ROOT|MTLS_CERT_DIR|SANDBOX_POLICY_DIR|LOCAL_AGENT_(?:API_KEY_HELPER|HEADERS|BASE_URL)|BEDROCK_BASE_URL|AGENT_(?:HELPER_BIN|HELPER_DOWNLOAD_BASE_URL|SIGNED_CLI|SIGNED_CLI_DOWNLOAD_BASE|TMUX_PATH|SOCKET|ALLOW_UNSIGNED_COMPUTER_USE)|COMPUTER_USE_(?:BIN|DOWNLOAD_BASE_URL)|CLI_CREPECTL_PATH|RIPGREP_PATH|ASKPASS(?:_SOCKET|_SECRET)?|AUTH_TOKEN_FILE|SERVER_UNVERIFIED_DOWNLOADS|MDM_SIGN_IN_POLICY_JSON)|CODEX_(?:HOME|SQLITE_HOME|CA_CERTIFICATE|REFRESH_TOKEN_URL_OVERRIDE|EXEC_SERVER_URL|OSS_BASE_URL|URL|MANAGED_PACKAGE_ROOT)|OPENAI_IDENTITY_TOKEN_(?:FILE|SOURCE)|CLAUDE_CODE_(?:ENTRYPOINT|SSE_PORT|SESSION_ID|CHILD_SESSION|BASE_URL|SHELL(?:_PREFIX|_LAUNCHER_SCRIPT|_HANDOVER_PATH|_HANDOVER_KEY)?|GIT_BASH_PATH|TMPDIR|EXTRA_BODY|MANAGED_SETTINGS_PATH|PLUGIN_DIRS|PLUGIN_SEED_DIR|PLUGIN_CACHE_DIR|LAUNCH_FOLDER_PLUGINS_TRUSTED|REMOTE_MCP_CONFIG|REMOTE_SETTINGS_PATH|HOST_OWNED_CONFIG_DIR|HOST_CREDS_FILE|HOST_GATEWAY_KEY_HELPER|HOST_AUTH_ENV_VAR|HOST_AUTH_ASK_AT_START|PROVIDER_MANAGED_BY_HOST|ENABLE_PROXY_AUTH_HELPER|DIAGNOSTICS_FILE|CLIENT_CERT|CLIENT_KEY|CERT_STORE|ENABLE_TELEMETRY|USE_BEDROCK|USE_VERTEX|USE_FOUNDRY|USE_ANTHROPIC_AWS|USE_GATEWAY|USE_POWERSHELL_TOOL|ADDITIONAL_DIRECTORIES_CLAUDE_MD|PROCESS_WRAPPER|POLICY_HELPER_(?:PS1_PATH|PSMODULEPATH)|CUSTOM_OAUTH_URL|MODEL_CATALOG_URL|CLIENT_DATA_URL|AUTO_MODE_SERVER|FORCE_SESSION_PERSISTENCE|EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS|(?:API_KEY|OAUTH_TOKEN|WEBSOCKET_AUTH|GATEWAY_TOKEN)_FILE_DESCRIPTOR)|CLAUDE_(?:SETTINGS_PATH|ENV_FILE|DEV_MODS_DIR|SECURESTORAGE_CONFIG_DIR)|ANTHROPIC_(?:CONFIG_DIR|CUSTOM_HEADERS|BEDROCK_BASE_URL|BEDROCK_MANTLE_BASE_URL|VERTEX_BASE_URL|FOUNDRY_BASE_URL|FOUNDRY_RESOURCE|AWS_BASE_URL|UNIX_SOCKET|IDENTITY_TOKEN_FILE)|AGY_(?:CA_CERT|DEV_UI_URL)|ANTIGRAVITY_(?:PLUGIN_CLI_CONFIG_DIR|PLUGIN_CLI_TOKEN|EXECUTABLE_DATA_DIR|SIDECAR_APP_DATA_DIR|PERM_GRANTS|SAFECLIS_SOURCE|AGENTAPI_EXE|LS_ADDRESS|CSRF_TOKEN|CONTROL_IN|CONTROL_OUT|CONFIG_REL_DIR)|GOOGLE_CLOUD_UNIVERSE_DOMAIN|GOOGLE_EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES|GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_GENAI_USE_VERTEXAI|GCE_METADATA_(?:ROOT|IP|HOST)|GEMINI_CLI_(?:SYSTEM_SETTINGS_PATH|SYSTEM_DEFAULTS_PATH|TRUSTED_FOLDERS_PATH|IDE_SERVER_PORT|IDE_WORKSPACE_PATH|HOME)|GEMINI_(?:WRITE_)?SYSTEM_MD|OPENCODE_(?:PERMISSION|CONFIG(?:_CONTENT|_DIR|_PROJECT_DISABLE)?|CLI_CONFIG_CONTENT|TUI_CONFIG|INSTALL_DIR|AUTO_SHARE|TEST_HOME|PTY_BIN|PTY_SOCKET_DIR|PTY_HANDOFF|SSH_ASKPASS_(?:PORT|TOKEN)|EDITOR_SSE_PORT|GIT_BASH_PATH|CLAUDE_PATH|RIPGREP_PATH|BROWSER_ALLOW_PRIVATE_LAN|REPO_CLONE_GITHUB_BASE_URL|WEB_DIR|ZED_DB|WORKTREE_(?:BASE|PATH)|DB|FLAGS|DISABLE_CLAUDE_CODE(?:_SKILLS|_PROMPT)?|DISABLE_PROJECT_CONFIG|ENABLE_EXA|DISABLE_DEFAULT_PLUGINS|MODELS_URL|MODELS_PATH|EXPERIMENTAL(?:_.*)?)|OTEL_.*|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|FTP_PROXY|SOCKS_PROXY|SOCKS5_PROXY|GRPC_PROXY|GLOBAL_AGENT_.*|ELECTRON_.*|PATH|HOME|OMNISYNTH_.*)$/i;
const ENV_BLOCKED = AGENT_ENV_BLOCKED;
const WINDOWS_RESERVED_SEGMENT_RE = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)(?:\.|$)/i;

function parseAgentIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums as [number, number, number, number];
}

function isInternalAgentIpv4([a, b, c]: [number, number, number, number]): boolean {
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (RFC 6598 CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 (6to4 relay anycast)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // multicast + reserved/broadcast
  return false;
}

function parseAgentIpv6Words(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  const lastColon = s.lastIndexOf(":");
  if (lastColon >= 0 && s.slice(lastColon + 1).includes(".")) {
    const v4 = parseAgentIpv4(s.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    s = `${s.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parsePart = (part: string) =>
    part ? part.split(":").map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)) : [];
  const left = parsePart(halves[0]);
  const right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (left.some(Number.isNaN) || right.some(Number.isNaN)) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isPrivateOrMetadataNonLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!h) return true;
  if (h === "localhost" || h === "127.0.0.1" || h === "::1") return false;
  if (
    h === "0.0.0.0" ||
    h === "::" ||
    h === "localhost.localdomain" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h.endsWith(".localdomain") ||
    h === "home.arpa" ||
    h.endsWith(".home.arpa")
  ) {
    return true;
  }
  if (h.includes(":")) {
    const w = parseAgentIpv6Words(h);
    if (!w) return true;
    // Fail closed to IANA Global Unicast (2000::/3): blocks ::, ULA, link-local, site-local,
    // multicast, IPv4-mapped/translated/compatible, NAT64 (64:ff9b::/96, 64:ff9b:1::/48), etc.
    if ((w[0] & 0xe000) !== 0x2000) return true;
    // 6to4 (2002::/16): inspect embedded IPv4 address.
    if (w[0] === 0x2002) {
      return isInternalAgentIpv4([w[1] >> 8, w[1] & 0xff, w[2] >> 8, w[2] & 0xff]);
    }
    // Special-use sub-blocks within 2000::/3: Teredo, Documentation, Benchmarking, ORCHID/v2, RFC 9637.
    if (
      w[0] === 0x2001 &&
      (w[1] === 0x0000 ||
        w[1] === 0x0db8 ||
        (w[1] === 0x0002 && w[2] === 0) ||
        (w[1] & 0xfff0) === 0x0010 ||
        (w[1] & 0xfff0) === 0x0020)
    ) {
      return true;
    }
    if (w[0] === 0x3fff && (w[1] & 0xf000) === 0x0000) return true;
    return false;
  }
  // Single-label non-localhost hostnames (e.g. `metadata`, `kubernetes`, `intranet`) are internal.
  if (!h.includes(".")) return true;
  const v4 = parseAgentIpv4(h);
  if (v4) return isInternalAgentIpv4(v4);
  if (/^(?:0x[\da-f]+|\d+)(?:\.(?:0x[\da-f]+|\d+))*$/i.test(h)) return true;
  return false;
}

/** Validate an agent endpoint URL env var: https (public or loopback) or http on loopback, no credentials/query/fragment or metadata/RFC1918 hosts. */
export function validateAgentEndpointUrl(raw: string, name: string): string {
  const normalized = validateServiceBaseUrl(raw, name);
  const parsed = URL.parse(normalized);
  if (!parsed || isPrivateOrMetadataNonLoopbackHost(parsed.hostname)) {
    throw new Error(`${name} cannot target a private, link-local, or metadata host`);
  }
  return normalized;
}

/**
 * Validate an agent endpoint or host env var value.
 * - `AGENT_ENDPOINT_URL_ENV_RE` (`*_URL`, `*_URI`, `*_ORIGIN`, `*_BASE`, `*_ENDPOINT`) must be a valid endpoint URL.
 * - `AGENT_HOST_ENV_RE` (`*_HOST`, e.g. `OLLAMA_HOST`) accepts either a valid endpoint URL (`https://` for remote hosts or `http(s)://` for loopback) or a bare loopback `host[:port]` (`localhost`, `127.0.0.1`, `[::1]`) without credentials, path, backslash, query, or fragment.
 */
export function validateAgentEndpointValue(raw: string, name: string): string {
  if (AGENT_ENDPOINT_URL_ENV_RE.test(name) || raw.includes("://")) {
    return validateAgentEndpointUrl(raw, name);
  }
  const trimmed = raw.trim();
  const parsed = URL.parse(`http://${trimmed}`);
  if (
    !parsed ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname !== "/" ||
    /[\s\\/?#@]/.test(trimmed)
  ) {
    throw new Error(`${name} must be a valid loopback host[:port] or endpoint URL`);
  }
  if (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1" && parsed.hostname !== "[::1]") {
    throw new Error(`${name} must use https:// for non-loopback hosts (or host[:port] on localhost/127.0.0.1/[::1])`);
  }
  return trimmed;
}

/** Normalize an agent endpoint URL or bare `host:port` value into a parseable URL string for port checks. */
export function agentEndpointAsUrl(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.includes("://") ? trimmed : `http://${trimmed}`;
}

/**
 * Validate a configured agent `binaryPath` or `homePath`. Rejects UNC/device paths (`//`, `/\`, `\\`,
 * `\\?\`, `\\.\`), traversal (`..`), backslash root-relative paths, NTFS ADS/reserved DOS device
 * names on Windows-style paths, and (when `platform === "win32"`) POSIX `/` drive-root-relative paths.
 */
export function isSafeAgentConfigPath(raw: string, platform?: string): boolean {
  if (!raw) return false;
  // Never allow UNC shares, device/extended prefixes, or backslash root-relative paths on any platform.
  if (/^[/\\]{2}|^\\/.test(raw)) return false;
  const isWindowsDrive = /^[a-zA-Z]:[\\/]/.test(raw);
  const isPosixAbs = raw.startsWith("/");
  if (platform === "win32") {
    if (!isWindowsDrive) return false;
  } else if (platform) {
    if (!isPosixAbs) return false;
  } else if (!isPosixAbs && !isWindowsDrive) {
    return false;
  }
  const rest = isWindowsDrive ? raw.slice(2) : raw;
  if (isWindowsDrive && raw.indexOf(":", 2) >= 0) return false;
  for (const seg of rest.split(/[\\/]/)) {
    if (!seg) continue;
    if (seg === "..") return false;
    if (isWindowsDrive) {
      if (/[.\s]$/.test(seg)) return false;
      const stripped = seg.replace(/[.\s]+$/, "");
      if (!stripped || WINDOWS_RESERVED_SEGMENT_RE.test(stripped)) return false;
    }
  }
  return true;
}
const MAX_TEXT = 4096;
const MAX_VARIABLES = 32;
const MAX_ARGS = 32;
export const MAX_AGENT_INSTANCES = 32;

export function isValidAgentModel(value: unknown): value is string {
  return typeof value === "string" && MODEL_NAME.test(value);
}

export function isAgentDriver(value: unknown): value is AgentDriver {
  return typeof value === "string" && (AGENT_DRIVERS as readonly string[]).includes(value);
}

export function isAgentInstanceId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

export function isAgentProviderId(value: unknown): value is AgentProviderId {
  return typeof value === "string" && value.startsWith("agent:") && ID.test(value.slice(6));
}

export const agentProviderId = (id: string): AgentProviderId => `agent:${id}`;
export const agentInstanceId = (provider: string): string => provider.slice("agent:".length);

function text(value: unknown, field: string, max = MAX_TEXT): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/.test(value)) throw new Error(`${field} is not valid text`);
  return value.trim();
}

/** Validate one instance from storage or Settings. Throws with a message the person can act on. */
export function parseAgentInstance(raw: unknown, platform?: string): AgentInstance {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Provider settings must be an object");
  const value = raw as Record<string, unknown>;
  if (!isAgentInstanceId(value.id)) throw new Error("Provider id must start with a letter and use letters, numbers, - or _");
  if (!isAgentDriver(value.driver)) throw new Error("Choose a supported agent");
  const rawConfig = value.config && typeof value.config === "object" && !Array.isArray(value.config) ? value.config as Record<string, unknown> : {};
  const binaryPath = text(rawConfig.binaryPath, "Program path");
  const homePath = text(rawConfig.homePath, "Settings folder");
  if (binaryPath && !isSafeAgentConfigPath(binaryPath, platform)) throw new Error("Program path must be a full path, such as /opt/homebrew/bin/claude");
  if (homePath && !isSafeAgentConfigPath(homePath, platform)) throw new Error("Settings folder must be a full path");
  if (value.driver === "acp" && !binaryPath) throw new Error("A custom agent needs a program path");
  const args = rawConfig.commandArgs === undefined ? [] : rawConfig.commandArgs;
  if (!Array.isArray(args) || args.length > MAX_ARGS) throw new Error(`Arguments must be a list of at most ${MAX_ARGS}`);
  const environment = value.environment === undefined ? [] : value.environment;
  if (!Array.isArray(environment) || environment.length > MAX_VARIABLES) throw new Error(`Add at most ${MAX_VARIABLES} environment variables`);
  const seen = new Set<string>();
  const variables = environment.map((item: unknown): AgentEnvironmentVariable => {
    const entry = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (!ENV_NAME.test(name)) throw new Error(`"${name.slice(0, 40)}" is not a valid environment variable name`);
    if (ENV_BLOCKED.test(name)) throw new Error(`${name} cannot be changed for an agent`);
    const seenKey = name.toLowerCase();
    if (seen.has(seenKey)) throw new Error(`${name} is listed twice`);
    seen.add(seenKey);
    const redacted = entry.valueRedacted === true;
    const isNonSecret = AGENT_NON_SECRET_ENV_RE.test(name);
    if (isNonSecret && (entry.sensitive === true || redacted)) {
      throw new Error(`${name} cannot be marked sensitive`);
    }
    const rawValue = redacted ? "" : text(entry.value, name, 16_384);
    const value = rawValue && isAgentEndpointEnvName(name) ? validateAgentEndpointValue(rawValue, name) : rawValue;
    return { name, value, sensitive: !isNonSecret && entry.sensitive === true, ...(redacted ? { valueRedacted: true } : {}) };
  });
  const model = text(rawConfig.model, "Model", 256);
  if (model && !isValidAgentModel(model)) throw new Error("That is not a valid model name.");
  return {
    id: value.id,
    driver: value.driver,
    displayName: text(value.displayName, "Name", 80) || DRIVER_INFO[value.driver].label,
    enabled: value.enabled !== false,
    environment: variables,
    config: {
      ...(binaryPath ? { binaryPath } : {}),
      ...(homePath ? { homePath } : {}),
      ...(value.driver === "acp" ? { commandArgs: args.map((arg) => text(arg, "Argument")) } : {}),
      ...(model ? { model } : {}),
    },
  };
}

/** Every built-in agent appears once without setup, under its driver name. */
export function withDefaultInstances(stored: AgentInstance[]): AgentInstance[] {
  const taken = new Set(stored.map((instance) => instance.id));
  const defaults = AGENT_DRIVERS.filter((driver) => driver !== "acp" && !taken.has(driver))
    .map((driver): AgentInstance => ({ id: driver, driver, displayName: DRIVER_INFO[driver].label, enabled: true, environment: [], config: {} }));
  return [...defaults, ...stored].sort((a, b) => AGENT_DRIVERS.indexOf(a.driver) - AGENT_DRIVERS.indexOf(b.driver));
}

/** Hide sensitive values before an instance crosses into the window. */
export function redactInstance(instance: AgentInstance): AgentInstance {
  return {
    ...instance,
    environment: instance.environment.map((variable) => variable.sensitive && !AGENT_NON_SECRET_ENV_RE.test(variable.name) && variable.value
      ? { ...variable, value: "", valueRedacted: true }
      : variable),
  };
}

/** Put stored sensitive values back where Settings sent only the placeholder. */
export function restoreRedacted(next: AgentInstance, previous: AgentInstance | undefined): AgentInstance {
  return {
    ...next,
    environment: next.environment.map(({ valueRedacted, ...variable }) => {
      if (!valueRedacted) return variable;
      const stored = previous?.environment.find((item) => item.name === variable.name && item.sensitive);
      if (!stored) throw new Error(`Enter ${variable.name} again`);
      return { ...variable, value: stored.value, sensitive: true };
    }),
  };
}

/** True when saving would make OmniSynth run a different program, run it differently, re-enable/rename an enabled custom/extra agent, or add a new non-built-in instance. */
export function changesExecution(next: AgentInstance, previous: AgentInstance | undefined): boolean {
  const shape = (instance: AgentInstance | undefined) => JSON.stringify([
    instance?.driver, instance?.config.binaryPath ?? "", instance?.config.homePath ?? "", instance?.config.commandArgs ?? [],
    (instance?.environment ?? []).map(({ name, value }) => [name, value]),
  ]);
  const isNewExtraInstance = !previous && (next.id === "acp" || !(AGENT_DRIVERS as readonly string[]).includes(next.id));
  const custom = (instance: AgentInstance | undefined) => Boolean(instance && (instance.config.binaryPath || instance.config.homePath || instance.config.commandArgs?.length || instance.environment.length));
  const isCustomOrExtra =
    custom(next) ||
    custom(previous) ||
    next.driver === "acp" ||
    previous?.driver === "acp" ||
    !(AGENT_DRIVERS as readonly string[]).includes(next.id);
  const reEnabled = Boolean(previous && !previous.enabled && next.enabled);
  const renamedWhileEnabled = Boolean(next.enabled && previous && previous.displayName !== next.displayName);
  return isNewExtraInstance || (isCustomOrExtra && (shape(next) !== shape(previous) || reEnabled || renamedWhileEnabled));
}

export interface AgentRunRequest {
  runId: string;
  instanceId: string;
  model?: string;
  /** Producer instructions. */
  system: string;
  /** Conversation, song state and the artist's message. */
  prompt: string;
  media: Array<{ kind: "image" | "audio"; mime: string; data: string }>;
}

export interface AgentRunEvent {
  runId: string;
  type: "text" | "status";
  text: string;
}

export interface AgentRunResult {
  text: string;
}
