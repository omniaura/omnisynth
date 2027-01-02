import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync, type Stats } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep, win32 as win32Path } from "node:path";
import { resolveAbsoluteEnvDir } from "../shared/ditto-cli-login.ts";

/**
 * Strip API keys, tokens, secrets, passwords, credentialed connection URLs,
 * and runtime injection hooks from environment maps passed to child processes
 * (headless Chromium, ffmpeg, Playwright installer, heyditto) that do not need
 * unrelated inference or cloud credentials.
 */
const SECRET_ENV_RE =
  /(?:^|_)(?:API_?KEYS?|AUTH|AUTH_?TOKENS?|ACCESS_?TOKENS?|SECRETS?|PASS(?:WD|WORD)?S?|PASSPHRASES?|CREDENTIALS?|PRIVATE_?KEYS?|PRIV_?KEYS?|TOKENS?|DITTO_?KEYS?|KEYS?|PAT|JWT|COOKIES?|BEARER|AUTHORIZATION|AUTH_?CONFIG|NETRC|DSN|CONNECTION_?STRING|DATABASE_?URL|REDIS_?URL|MONGO(?:DB)?_?(?:URL|URI)|AMQP_?URL|WEBHOOK_?URL|SESSION_?(?:ID|TOKEN|COOKIE|KEY|SECRET))(?:_|$)|^(?:PGPASSWORD|PGPASSFILE|MYSQL_PWD|CSC_LINK|NPM_CONFIG__AUTH.*)$/i;
const LOADER_ENV_RE =
  /^(?:NODE_(?:OPTIONS|PATH|EXTRA_CA_CERTS|TLS_REJECT_UNAUTHORIZED|REDIRECT_WARNINGS|V8_COVERAGE|COMPILE_CACHE(?:_PORTABLE)?|REPL_EXTERNAL_MODULE|USE_ENV_PROXY|USE_SYSTEM_CA)|BUN_.*|ELECTRON_(?:RUN_AS_NODE|NO_ASAR|DISABLE_SANDBOX|ENABLE_LOGGING|LOG_FILE)|PLAYWRIGHT_(?!BROWSERS_PATH$).+|PW_.*|DYLD_.*|LD_.*|SSLKEYLOGFILE|SSL_CERT_FILE|SSL_CERT_DIR|OPENSSL_(?:CONF(?:_INCLUDE)?|MODULES|ENGINES|DIR)|CURL_CA_BUNDLE|CURL_HOME|CURL_ALL_PROXY|CGI_HTTP_PROXY|WGETRC|NETRC|REQUESTS_CA_BUNDLE|GRPC_DEFAULT_SSL_ROOTS_FILE_PATH|AWS_CA_BUNDLE|AWS_(?:CONFIG_FILE|SHARED_CREDENTIALS_FILE|WEB_IDENTITY_TOKEN_FILE|CONTAINER_AUTHORIZATION_TOKEN_FILE|CONTAINER_CREDENTIALS_(?:FULL|RELATIVE)_URI|EC2_METADATA_SERVICE_ENDPOINT|ENDPOINT_URL_.*)|CLOUDSDK_(?:PYTHON|CONFIG|AUTH_DISABLE_SSL_VALIDATION|CORE_CUSTOM_CA_CERTS_FILE|API_ENDPOINT_OVERRIDES_.*|PROXY_(?:ADDRESS|TYPE|PORT))|DENO_CERT|DENO_TLS_CA_STORE|NPM_CONFIG_.*|YARN_(?:ENABLE_STRICT_SSL|CA_FILE_PATH|HTTP_PROXY|HTTPS_PROXY|NPM_REGISTRY_SERVER|RC_FILENAME)|FTP_PROXY|SOCKS_PROXY|SOCKS5_PROXY|GRPC_PROXY|GLOBAL_AGENT_.*|CHROME_LOG_FILE|FFREPORT|FFMPEG_DATADIR|AVCONV_DATADIR|BASH_ENV|BASHOPTS|BASH_FUNC_.*|CLAUDE_CODE_(?:BASE_URL|SHELL(?:_PREFIX|_LAUNCHER_SCRIPT|_HANDOVER_PATH|_HANDOVER_KEY)?|GIT_BASH_PATH|TMPDIR|EXTRA_BODY|MANAGED_SETTINGS_PATH|PLUGIN_DIRS|PLUGIN_SEED_DIR|PLUGIN_CACHE_DIR|LAUNCH_FOLDER_PLUGINS_TRUSTED|REMOTE_MCP_CONFIG|REMOTE_SETTINGS_PATH|HOST_OWNED_CONFIG_DIR|HOST_CREDS_FILE|HOST_GATEWAY_KEY_HELPER|HOST_AUTH_ENV_VAR|HOST_AUTH_ASK_AT_START|PROVIDER_MANAGED_BY_HOST|ENABLE_PROXY_AUTH_HELPER|DIAGNOSTICS_FILE|CLIENT_CERT|CLIENT_KEY|CERT_STORE|ENABLE_TELEMETRY|USE_BEDROCK|USE_VERTEX|USE_FOUNDRY|USE_ANTHROPIC_AWS|USE_GATEWAY|USE_POWERSHELL_TOOL|ADDITIONAL_DIRECTORIES_CLAUDE_MD|PROCESS_WRAPPER|POLICY_HELPER_(?:PS1_PATH|PSMODULEPATH)|CUSTOM_OAUTH_URL|MODEL_CATALOG_URL|CLIENT_DATA_URL|AUTO_MODE_SERVER|FORCE_SESSION_PERSISTENCE|EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS|(?:API_KEY|OAUTH_TOKEN|WEBSOCKET_AUTH|GATEWAY_TOKEN)_FILE_DESCRIPTOR)|CLAUDE_(?:SETTINGS_PATH|ENV_FILE|DEV_MODS_DIR|SECURESTORAGE_CONFIG_DIR)|CURSOR_(?:CONFIG_DIR|DATA_DIR|AGENT_STORE_DIR|PLUGIN_ROOT|MTLS_CERT_DIR|SANDBOX_POLICY_DIR|LOCAL_AGENT_(?:API_KEY_HELPER|HEADERS|BASE_URL)|BEDROCK_BASE_URL|AGENT_(?:HELPER_BIN|HELPER_DOWNLOAD_BASE_URL|SIGNED_CLI|SIGNED_CLI_DOWNLOAD_BASE|TMUX_PATH|SOCKET|ALLOW_UNSIGNED_COMPUTER_USE)|COMPUTER_USE_(?:BIN|DOWNLOAD_BASE_URL)|CLI_CREPECTL_PATH|RIPGREP_PATH|ASKPASS(?:_SOCKET|_SECRET)?|AUTH_TOKEN_FILE|SERVER_UNVERIFIED_DOWNLOADS|MDM_SIGN_IN_POLICY_JSON)|ANTHROPIC_(?:CONFIG_DIR|CUSTOM_HEADERS|BEDROCK_BASE_URL|BEDROCK_MANTLE_BASE_URL|VERTEX_BASE_URL|FOUNDRY_BASE_URL|FOUNDRY_RESOURCE|AWS_BASE_URL|UNIX_SOCKET|IDENTITY_TOKEN_FILE)|CODEX_(?:SQLITE_HOME|CA_CERTIFICATE|REFRESH_TOKEN_URL_OVERRIDE|EXEC_SERVER_URL|OSS_BASE_URL|URL|MANAGED_PACKAGE_ROOT)|OPENAI_IDENTITY_TOKEN_(?:FILE|SOURCE)|AGY_(?:CA_CERT|DEV_UI_URL)|ANTIGRAVITY_(?:PLUGIN_CLI_CONFIG_DIR|PLUGIN_CLI_TOKEN|EXECUTABLE_DATA_DIR|SIDECAR_APP_DATA_DIR|PERM_GRANTS|SAFECLIS_SOURCE|AGENTAPI_EXE|LS_ADDRESS|CSRF_TOKEN|CONTROL_IN|CONTROL_OUT|CONFIG_REL_DIR)|GOOGLE_CLOUD_UNIVERSE_DOMAIN|GOOGLE_EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES|GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_GENAI_USE_VERTEXAI|GCE_METADATA_(?:ROOT|IP|HOST)|GEMINI_CLI_(?:SYSTEM_SETTINGS_PATH|SYSTEM_DEFAULTS_PATH|TRUSTED_FOLDERS_PATH|IDE_SERVER_PORT|IDE_WORKSPACE_PATH|HOME)|GEMINI_(?:WRITE_)?SYSTEM_MD|OPENCODE_(?:PERMISSION|CONFIG(?:_CONTENT|_DIR|_PROJECT_DISABLE)?|CLI_CONFIG_CONTENT|TUI_CONFIG|INSTALL_DIR|AUTO_SHARE|TEST_HOME|PTY_BIN|PTY_SOCKET_DIR|PTY_HANDOFF|SSH_ASKPASS_(?:PORT|TOKEN)|EDITOR_SSE_PORT|GIT_BASH_PATH|CLAUDE_PATH|RIPGREP_PATH|BROWSER_ALLOW_PRIVATE_LAN|REPO_CLONE_GITHUB_BASE_URL|WEB_DIR|ZED_DB|WORKTREE_(?:BASE|PATH)|DB|FLAGS|DISABLE_CLAUDE_CODE(?:_SKILLS|_PROMPT)?|DISABLE_PROJECT_CONFIG|ENABLE_EXA|DISABLE_DEFAULT_PLUGINS|MODELS_URL|MODELS_PATH|EXPERIMENTAL(?:_.*)?)|OTEL_.*|PSMODULEPATH|PATHEXT|ENV|ZDOTDIR|CDPATH|SHELLOPTS|PS4|PROMPT_COMMAND|FPATH|IFS|PYTHONSTARTUP|PYTHONPATH|PYTHONHOME|PYTHONUSERBASE|PYTHONBREAKPOINT|PYTHONINSPECT|PIP_(?:CONFIG_FILE|CERT|TRUSTED_HOST|INDEX_URL|EXTRA_INDEX_URL|PROXY|FIND_LINKS|CLIENT_CERT)|UV_(?:CONFIG_FILE|INSECURE_HOST|INDEX_URL|EXTRA_INDEX_URL|DEFAULT_INDEX|INDEX|NATIVE_TLS|PYTHON_INSTALL_MIRROR)|PERL5OPT|PERL5LIB|PERLLIB|PERL5DB(?:_CMD)?|RUBYOPT|RUBYLIB|RUBYPATH|DLN_LIBRARY_PATH|BUNDLE_(?:GEMFILE|APP_CONFIG|USER_CONFIG)|GEM_(?:HOME|PATH)|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|IBM_JAVA_OPTIONS|GRADLE_OPTS|MAVEN_OPTS|SBT_OPTS|ANT_OPTS|CLASSPATH|DOTNET_(?:STARTUP_HOOKS|ADDITIONAL_DEPS)|COR_(?:ENABLE_PROFILING|PROFILER(?:_PATH)?)|CORECLR_(?:ENABLE_PROFILING|PROFILER(?:_PATH)?)|PHP_INI_SCAN_DIR|PHP_INI_DIR|PHPRC|RUSTC_(?:WRAPPER|WORKSPACE_WRAPPER)|RUSTFLAGS|RUSTDOCFLAGS|CARGO_(?:HOME|ENCODED_RUSTFLAGS|BUILD_RUSTFLAGS|BUILD_RUSTC(?:_(?:WORKSPACE_)?WRAPPER)?|TARGET_.*_(?:RUNNER|LINKER|RUSTFLAGS)|HTTP_(?:CAINFO|CHECK_REVOKE|PROXY)|REGISTRIES_.*_INDEX)|RUSTUP_HOME|CC|CXX|MAKE|MAKEFLAGS|GNUMAKEFLAGS|MFLAGS|CMAKE_TOOLCHAIN_FILE|GNUPGHOME|GOENV|GOFLAGS|GOTOOLCHAIN|GOPROXY|GOSUMDB|GONOSUMDB|GLIBC_TUNABLES|GTK3?_MODULES|GTK_IM_MODULE_FILE|GDK_PIXBUF_MODULE_FILE|GTK_PATH|GIO_EXTRA_MODULES|QT_PLUGIN_PATH|G_MODULE_PATH|RES_OPTIONS|LOCALDOMAIN|DENO_DIR|EDITOR|VISUAL|BROWSER|PAGER|MANPAGER|LESSOPEN|LESSCLOSE|RSYNC_RSH|GIT_(?:SSH|SSH_COMMAND|EXEC_PATH|TEMPLATE_DIR|CONFIG(?:_.*)?|EXTERNAL_DIFF|ASKPASS|DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PROXY_COMMAND|SSL_CAINFO|SSL_NO_VERIFY|EDITOR|PAGER|SEQUENCE_EDITOR)|SSH_ASKPASS(?:_REQUIRE)?|SSH_AUTH_SOCK|SSH_AGENT_PID|GPG_AGENT_INFO|GCONV_PATH|HOSTALIASES|DOCKER_(?:HOST|CERT_PATH|CONFIG|TLS_VERIFY)|KUBECONFIG)$/i;

/**
 * Accept `PLAYWRIGHT_BROWSERS_PATH` only when it is `"0"` (Playwright's package-local mode)
 * or a traversal-free, non-UNC local absolute directory path.
 */
export function resolvePlaywrightBrowsersPath(
  raw: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed === "0") return "0";
  return resolveAbsoluteEnvDir(trimmed, platform);
}

/**
 * Accept `OMNISYNTH_CHROMIUM` only when it is a traversal-free, non-UNC local absolute path.
 */
export function resolveSafeChromiumPath(
  raw: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (typeof raw !== "string") return undefined;
  return resolveAbsoluteEnvDir(raw.trim(), platform);
}

/** Linear-time detector for `<scheme>://<userinfo>@` substrings (avoids regex backtracking on long values). */
function containsUrlCredentials(value: string): boolean {
  if (!value.includes("://") || !value.includes("@")) return false;
  let searchFrom = 0;
  while (searchFrom < value.length) {
    const sep = value.indexOf("://", searchFrom);
    if (sep < 0) return false;
    searchFrom = sep + 3;
    if (sep === 0) continue;
    let schemePos = sep - 1;
    let hasAlpha = false;
    while (schemePos >= 0) {
      const c = value.charCodeAt(schemePos);
      const isAlpha = (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
      const isSchemeCont = isAlpha || (c >= 0x30 && c <= 0x39) || c === 0x2b || c === 0x2d || c === 0x2e;
      if (!isSchemeCont) break;
      if (isAlpha) hasAlpha = true;
      schemePos--;
    }
    if (!hasAlpha) continue;
    let p = sep + 3;
    let hasUserinfo = false;
    let foundAt = false;
    while (p < value.length) {
      const c = value.charCodeAt(p);
      if (c === 0x40 /* @ */) {
        foundAt = true;
        break;
      }
      if (c === 0x2f /* / */ || c <= 0x20 || c === 0x7f || /\s/.test(value[p])) {
        break;
      }
      hasUserinfo = true;
      p++;
    }
    if (foundAt && hasUserinfo) return true;
  }
  return false;
}

export interface SanitizeEnvOptions {
  /** Optional allowlist for env var names required by a specific subprocess (e.g. `heyditto` needing `DITTO_*`). */
  allowNames?: RegExp;
}

export function sanitizedChildEnv(
  base: NodeJS.ProcessEnv = process.env,
  opts: SanitizeEnvOptions = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (LOADER_ENV_RE.test(k)) continue;
    if (k.toUpperCase() === "PLAYWRIGHT_BROWSERS_PATH") {
      const safePw = resolvePlaywrightBrowsersPath(v);
      if (safePw) out[k] = safePw;
      continue;
    }
    if (opts.allowNames?.test(k)) {
      if (containsUrlCredentials(v)) continue;
      out[k] = v;
      continue;
    }
    if (SECRET_ENV_RE.test(k)) continue;
    if (containsUrlCredentials(v)) continue;
    out[k] = v;
  }
  return out;
}

const PACKAGED_CLI_SYMBOL = Symbol.for("omnisynth.packagedCli");
const TRUSTED_PACKAGED_BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] as const;
const TRUSTED_PACKAGED_REAL_PREFIXES = ["/opt/homebrew/", "/usr/local/", "/usr/bin/", "/bin/"] as const;

/** The account's real home folder: USERPROFILE can be set by the caller. */
function accountHome(): string {
  try {
    return userInfo().homedir || homedir();
  } catch {
    return homedir();
  }
}

/** Where winget, Scoop, npm and manual installs put ffmpeg and heyditto on Windows. */
export function windowsTrustedBinaryDirs(home = accountHome()): { dirs: string[]; realPrefixes: string[] } {
  const local = join(home, "AppData", "Local");
  const scoop = join(home, "scoop");
  const npm = join(home, "AppData", "Roaming", "npm");
  const ffmpeg = "C:\\Program Files\\ffmpeg";
  return {
    dirs: [join(local, "Microsoft", "WinGet", "Links"), join(scoop, "shims"), join(ffmpeg, "bin"), npm],
    realPrefixes: [join(local, "Microsoft", "WinGet"), scoop, ffmpeg, npm],
  };
}

/** Trusted installation directories where Node.js may live on Windows when packaged CLI runs an npm `.cmd` shim. */
export function windowsTrustedNodeDirs(home = accountHome()): { dirs: string[]; realPrefixes: string[] } {
  const base = windowsTrustedBinaryDirs(home);
  const nodejs = "C:\\Program Files\\nodejs";
  const nodejs86 = "C:\\Program Files (x86)\\nodejs";
  return {
    dirs: [nodejs, nodejs86, ...base.dirs],
    realPrefixes: [nodejs, nodejs86, ...base.realPrefixes],
  };
}

const WINDOWS_SYSTEM_ROOT_RE = /^[A-Za-z]:\\Windows$/i;

/**
 * Validate `SystemRoot` before using it to locate `powershell.exe`, `taskkill.exe`, or system `PATH`.
 * Rejects arbitrary directories, UNC/device paths, traversal, symlinks/junctions, and `SUBST` drive
 * redirections (via `realpathSync.native`), falling back to `C:\Windows`.
 */
export function resolveTrustedWindowsSystemRoot(
  rawSystemRoot: string | undefined = process.env.SystemRoot,
  opts: {
    platform?: NodeJS.Platform;
    lstat?: (p: string) => { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean };
    realPathNative?: (p: string) => string;
  } = {},
): string {
  const fallback = "C:\\Windows";
  if (typeof rawSystemRoot !== "string") return fallback;
  const normalized = rawSystemRoot.trim().replace(/[\\/]+$/, "").replace(/\//g, "\\");
  if (!WINDOWS_SYSTEM_ROOT_RE.test(normalized)) return fallback;
  const platform = opts.platform ?? process.platform;
  if (platform !== "win32" && !opts.lstat && !opts.realPathNative) return normalized;
  const doLstat = opts.lstat ?? ((p: string) => lstatSync(p));
  const doReal = opts.realPathNative ?? ((p: string) => (typeof realpathSync.native === "function" ? realpathSync.native(p) : realpathSync(p)));
  try {
    const rootSt = doLstat(normalized);
    if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) return fallback;
    const realRoot = doReal(normalized).replace(/[\\/]+$/, "").replace(/\//g, "\\");
    if (!WINDOWS_SYSTEM_ROOT_RE.test(realRoot)) return fallback;
    const sys32 = win32Path.join(realRoot, "System32");
    const sys32St = doLstat(sys32);
    if (sys32St.isSymbolicLink() || !sys32St.isDirectory()) return fallback;
    for (const marker of ["kernel32.dll", "ntoskrnl.exe"]) {
      const st = doLstat(win32Path.join(sys32, marker));
      if (st.isSymbolicLink() || !st.isFile()) return fallback;
    }
    return realRoot;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") {
      return fallback;
    }
    throw new Error(`Unable to validate Windows SystemRoot "${normalized}": ${String(err)}`);
  }
}

/**
 * Minimal clean Windows environment for spawning system utilities (`powershell.exe`, `taskkill.exe`).
 * Strips secrets, `PSModulePath`, and untrusted `PATH` entries while keeping validated Windows system paths.
 */
export function windowsSystemToolEnv(
  base: NodeJS.ProcessEnv = process.env,
  systemRoot: string = resolveTrustedWindowsSystemRoot(base.SystemRoot),
): Record<string, string> {
  const sys32 = win32Path.join(systemRoot, "System32");
  const psDir = win32Path.join(sys32, "WindowsPowerShell", "v1.0");
  const out: Record<string, string> = {
    SystemRoot: systemRoot,
    windir: systemRoot,
    SystemDrive: systemRoot.slice(0, 2),
    ComSpec: win32Path.join(sys32, "cmd.exe"),
    PATH: `${sys32};${psDir};${systemRoot}`,
  };
  const home = accountHome();
  if (home) {
    out.USERPROFILE = home;
    if (/^[A-Za-z]:[\\/]/.test(home)) {
      out.HOMEDRIVE = home.slice(0, 2);
      out.HOMEPATH = home.slice(2).replace(/\//g, "\\");
    }
  }
  for (const key of ["APPDATA", "LOCALAPPDATA", "TEMP", "TMP"] as const) {
    const raw =
      base[key] ??
      Object.entries(base).find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1];
    const safeVal = resolveAbsoluteEnvDir(raw, "win32");
    if (safeVal) {
      out[key] = safeVal;
    }
  }
  if (home && /^[A-Za-z]:[\\/]/.test(home)) {
    if (!out.APPDATA) out.APPDATA = win32Path.join(home, "AppData", "Roaming");
    if (!out.LOCALAPPDATA) out.LOCALAPPDATA = win32Path.join(home, "AppData", "Local");
    if (!out.TEMP) out.TEMP = win32Path.join(home, "AppData", "Local", "Temp");
    if (!out.TMP) out.TMP = out.TEMP;
  }
  return out;
}

/** True only for explicit, non-UNC, non-drive-relative absolute PATH directories. */
export function isSafeAbsolutePathDir(dir: string, platform: NodeJS.Platform = process.platform): boolean {
  if (!dir || /[\u0000-\u001f\u007f]/.test(dir)) return false;
  if (platform === "win32") {
    if (!/^[a-zA-Z]:[\\/]/.test(dir)) return false;
    if (dir.indexOf(":", 2) >= 0) return false;
    const segments = dir.slice(2).split(/[\\/]/);
    if (segments.some((seg) => seg === "..")) return false;
    return true;
  }
  return dir.startsWith("/") && isAbsolute(dir);
}

function realPathCanonical(p: string): string {
  return process.platform === "win32" && typeof realpathSync.native === "function"
    ? realpathSync.native(p)
    : realpathSync(p);
}

function isPathInsideDir(candidate: string, dir: string, platform: NodeJS.Platform = process.platform): boolean {
  const pathImpl = platform === "win32" ? win32Path : { relative, sep };
  const fold = platform === "win32" || platform === "darwin";
  const c = fold ? candidate.toLowerCase() : candidate;
  const d = fold ? dir.toLowerCase() : dir;
  const rel = pathImpl.relative(d, c);
  return Boolean(rel && rel !== "." && rel !== ".." && !rel.startsWith(`..${pathImpl.sep}`) && !rel.startsWith("../") && !/^[a-zA-Z]:/.test(rel) && !rel.startsWith("/") && !rel.startsWith("\\"));
}

export function isPackagedBundledCli(): boolean {
  return (globalThis as Record<PropertyKey, unknown>)[PACKAGED_CLI_SYMBOL] === true;
}

function isExecutableRegularFile(filePath: string, opts: { rejectGroupWritable?: boolean } = {}): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    // Windows permissions are ACLs; Node reports every file there as mode 0666.
    if (process.platform === "win32") return true;
    const forbiddenBits = opts.rejectGroupWritable ? 0o022 : 0o002;
    return (st.mode & forbiddenBits) === 0;
  } catch {
    return false;
  }
}

const MACOS_OS_SYMLINK_ANCESTORS = new Set(["/tmp", "/var", "/etc"]);

function isSafePosixAncestorDir(st: Stats): boolean {
  if (!st.isDirectory()) return false;
  if (process.platform === "win32") return true;
  if (typeof process.getuid === "function") {
    const uid = process.getuid();
    if (st.uid !== 0 && st.uid !== uid) return false;
  }
  const sticky = (st.mode & 0o1000) !== 0;
  if ((st.mode & 0o002) !== 0 && !sticky) return false;
  const isDarwinPrivilegedAdminGroup = process.platform === "darwin" && (st.gid === 0 || st.gid === 80);
  if ((st.mode & 0o020) !== 0 && !sticky && !isDarwinPrivilegedAdminGroup) return false;
  return true;
}

function hasSafePosixAncestors(dirPath: string): boolean {
  if (process.platform === "win32") return true;
  let cur = dirname(resolve(dirPath));
  for (let depth = 0; depth < 64; depth++) {
    let lst: Stats;
    try {
      lst = lstatSync(cur);
    } catch {
      return false;
    }
    if (lst.isSymbolicLink()) {
      const isMacOsRootLink = process.platform === "darwin" && MACOS_OS_SYMLINK_ANCESTORS.has(cur);
      if (!isMacOsRootLink && typeof process.getuid === "function") {
        const uid = process.getuid();
        if (lst.uid !== 0 && lst.uid !== uid) return false;
      }
      try {
        if (!isSafePosixAncestorDir(statSync(cur))) return false;
      } catch {
        return false;
      }
    } else if (!isSafePosixAncestorDir(lst)) {
      return false;
    }
    const parent = dirname(cur);
    if (parent === cur) return true;
    cur = parent;
  }
  return false;
}

function isTrustedBinaryDirectory(dirPath: string): boolean {
  try {
    const st = statSync(dirPath);
    if (!st.isDirectory()) return false;
    if (process.platform === "win32") return true;
    // Always reject world-writable directories.
    if ((st.mode & 0o002) !== 0) return false;
    // Reject group-writable directories except macOS `wheel` (gid 0) / `admin` (gid 80)
    // directories (standard Apple Silicon Homebrew `/opt/homebrew/bin` is mode 0775 `user:admin`).
    const isDarwinPrivilegedAdminGroup = process.platform === "darwin" && (st.gid === 0 || st.gid === 80);
    if ((st.mode & 0o020) !== 0 && !isDarwinPrivilegedAdminGroup) return false;
    if (typeof process.getuid === "function") {
      const uid = process.getuid();
      if (st.uid !== 0 && st.uid !== uid) return false;
    }
    if (!hasSafePosixAncestors(dirPath)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Locate an executable on PATH purely via filesystem checks (never spawning `/usr/bin/env which`,
 * which can itself be hijacked by an attacker-supplied `which` earlier on `PATH`).
 */
export function findExecutableOnPath(
  name: string,
  pathEnv: string | undefined = process.env.PATH,
  platform: NodeJS.Platform = process.platform,
  opts: { requireSafeDir?: boolean; rejectGroupWritable?: boolean } = {},
): string | null {
  if (!name || /[\/\\\u0000]/.test(name)) return null;
  const pathDelim = platform === "win32" ? ";" : delimiter;
  const dirs = (pathEnv || "").split(pathDelim).filter(Boolean);
  // Only what directCommand can start: an unrelated .bat must not hide a later .exe.
  const exts = platform === "win32" ? [".exe", ".cmd"] : [""];
  for (const dir of dirs) {
    if (!isSafeAbsolutePathDir(dir, platform)) continue;
    if (opts.requireSafeDir && !isTrustedBinaryDirectory(dir)) continue;
    for (const ext of exts) {
      const candidate = join(dir, ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? `${name}${ext}` : name);
      if (!isExecutableRegularFile(candidate, { rejectGroupWritable: opts.rejectGroupWritable })) continue;
      if (opts.requireSafeDir) {
        try {
          const canonical = realPathCanonical(candidate);
          if (!isTrustedBinaryDirectory(dirname(canonical))) continue;
          if (!isExecutableRegularFile(canonical, { rejectGroupWritable: opts.rejectGroupWritable })) continue;
        } catch {
          continue;
        }
      }
      return candidate;
    }
  }
  return null;
}

/**
 * Resolve a helper binary (`ffmpeg`, `heyditto`) safely:
 * - In packaged bundled CLI mode (`OmniSynth.app --omnisynth-cli`), ignore caller env overrides
 *   (`OMNISYNTH_FFMPEG`, `HEYDITTO_BIN`) and untrusted `PATH` directories, accepting only non-world-writable
 *   executables under fixed system/Homebrew directories whose canonical target stays under trusted prefixes.
 * - In standalone Node/Bun CLI mode, honor `envOverride` when set or fall back to `binaryName` (or PATH lookup).
 */
export function resolveTrustedCliBinary(
  binaryName: string,
  envOverrideKey?: string,
  opts: {
    packagedCli?: boolean;
    env?: NodeJS.ProcessEnv;
    trustedDirs?: readonly string[];
    trustedRealPrefixes?: readonly string[];
    requireAbsolute?: boolean;
  } = {},
): string | null {
  const env = opts.env ?? process.env;
  const packaged = opts.packagedCli ?? isPackagedBundledCli();
  if (packaged) {
    const windows = process.platform === "win32" ? windowsTrustedBinaryDirs() : null;
    const dirs = opts.trustedDirs ?? windows?.dirs ?? TRUSTED_PACKAGED_BIN_DIRS;
    const rawRealPrefixes = opts.trustedRealPrefixes ?? windows?.realPrefixes ?? TRUSTED_PACKAGED_REAL_PREFIXES;
    const names = windows ? [`${binaryName}.exe`, `${binaryName}.cmd`] : [binaryName];
    const fold = process.platform === "win32" || process.platform === "darwin";
    const realPrefixes = rawRealPrefixes.map((prefix) => {
      let resolved = prefix;
      try {
        resolved = realPathCanonical(prefix);
      } catch {
        /* directory may not exist on this host */
      }
      const norm = fold ? resolved.toLowerCase() : resolved;
      return norm.endsWith(sep) ? norm : `${norm}${sep}`;
    });
    for (const candidate of dirs.flatMap((dir) => names.map((name) => join(dir, name)))) {
      if (!isTrustedBinaryDirectory(dirname(candidate))) continue;
      if (!isExecutableRegularFile(candidate, { rejectGroupWritable: true })) continue;
      let canonical: string;
      try {
        canonical = realPathCanonical(candidate);
      } catch {
        continue;
      }
      if (!isTrustedBinaryDirectory(dirname(canonical))) continue;
      if (!isExecutableRegularFile(canonical, { rejectGroupWritable: true })) continue;
      const normCanon = fold ? canonical.toLowerCase() : canonical;
      if (realPrefixes.some((normalized) => normCanon.startsWith(normalized))) return candidate;
    }
    return null;
  }
  const override = envOverrideKey ? env[envOverrideKey] : undefined;
  if (override && override.trim()) return override.trim();
  // Windows only starts .exe files by bare name, so find npm's .cmd launchers first.
  if (process.platform === "win32") return findExecutableOnPath(binaryName, env.PATH) ?? (opts.requireAbsolute ? null : binaryName);
  if (opts.requireAbsolute) return findExecutableOnPath(binaryName, env.PATH);
  return binaryName;
}

export interface DirectCommandOptions {
  packagedCli?: boolean;
  trustedNodeDirs?: readonly string[];
  trustedNodeRealPrefixes?: readonly string[];
  platform?: NodeJS.Platform;
}

function extractCmdShimTarget(text: string): string | null {
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^(?:@?rem(?:\s|$)|::)/i.test(trimmed)) continue;
    const match = /"%(?:~dp0|dp0%)[\\/]*([^"%\r\n]+\.(?:exe|[cm]?js))"\s+%\*/i.exec(trimmed);
    if (match?.[1]) return match[1];
  }
  return null;
}

function resolveTrustedNodeBinary(
  dir: string,
  pathEnv: string | undefined,
  opts: DirectCommandOptions,
): string | null {
  const packaged = opts.packagedCli ?? isPackagedBundledCli();
  const beside = join(dir, "node.exe");
  if (isTrustedBinaryDirectory(dir) && isExecutableRegularFile(beside, { rejectGroupWritable: true })) {
    try {
      const canonDir = realPathCanonical(dir);
      const canonBeside = realPathCanonical(beside);
      if (
        isTrustedBinaryDirectory(dirname(canonBeside)) &&
        isExecutableRegularFile(canonBeside, { rejectGroupWritable: true }) &&
        isPathInsideDir(canonBeside, canonDir)
      ) {
        return canonBeside;
      }
    } catch {
      /* ignore invalid beside node.exe */
    }
  }
  if (packaged) {
    const trusted = windowsTrustedNodeDirs();
    const dirs = opts.trustedNodeDirs ?? trusted.dirs;
    const rawRealPrefixes = opts.trustedNodeRealPrefixes ?? trusted.realPrefixes;
    const fold = (opts.platform ?? process.platform) === "win32" || process.platform === "darwin";
    const realPrefixes = rawRealPrefixes.map((prefix) => {
      let resolved = prefix;
      try {
        resolved = realPathCanonical(prefix);
      } catch {
        /* directory may not exist on this host */
      }
      const norm = fold ? resolved.toLowerCase() : resolved;
      return norm.endsWith(sep) ? norm : `${norm}${sep}`;
    });
    for (const candidateDir of dirs) {
      const candidate = join(candidateDir, "node.exe");
      if (!isTrustedBinaryDirectory(candidateDir)) continue;
      if (!isExecutableRegularFile(candidate, { rejectGroupWritable: true })) continue;
      let canonical: string;
      try {
        canonical = realPathCanonical(candidate);
      } catch {
        continue;
      }
      if (!isTrustedBinaryDirectory(dirname(canonical))) continue;
      if (!isExecutableRegularFile(canonical, { rejectGroupWritable: true })) continue;
      const normCanon = fold ? canonical.toLowerCase() : canonical;
      if (realPrefixes.some((prefix) => normCanon.startsWith(prefix))) return canonical;
    }
    return null;
  }
  return findExecutableOnPath("node.exe", pathEnv, opts.platform ?? process.platform, {
    requireSafeDir: true,
    rejectGroupWritable: true,
  });
}

/**
 * The program and arguments to start for `file`. Node refuses to run .cmd files
 * without a shell, and a shell would reinterpret prompts and paths, so npm, pnpm
 * and Yarn launchers are read for the script or .exe they start.
 */
export function directCommand(
  file: string,
  args: readonly string[],
  pathEnv: string | undefined = process.env.PATH,
  opts: DirectCommandOptions = {},
): { file: string; args: string[] } {
  if (!/\.(?:cmd|bat)$/i.test(file)) return { file, args: [...args] };
  const head = Buffer.alloc(16 * 1024);
  const openFlags = constants.O_RDONLY | (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0);
  const fd = openSync(file, openFlags);
  let text: string;
  try {
    if (!fstatSync(fd).isFile()) {
      throw new Error(`${file} is not a regular launcher file.`);
    }
    text = head.toString("utf8", 0, readSync(fd, head, 0, head.length, 0));
  } finally {
    closeSync(fd);
  }
  const target = extractCmdShimTarget(text);
  if (!target) throw new Error(`${file} is not a launcher OmniSynth can read. Choose the program's .exe instead.`);
  if (/[\u0000-\u001f\u007f:]/.test(target) || /^[\\/]/.test(target)) {
    throw new Error(`${file} points to an unsafe launcher target. Choose the program's .exe instead.`);
  }
  const targetSegments = target.split(/[\\/]/);
  if (targetSegments.some((seg) => seg === "..")) {
    throw new Error(`${file} points outside its launcher directory. Choose the program's .exe instead.`);
  }
  const dir = resolve(dirname(file));
  const program = resolve(dir, target.replace(/\\/g, "/"));
  if (!isPathInsideDir(program, dir)) {
    throw new Error(`${file} points outside its launcher directory. Choose the program's .exe instead.`);
  }
  // When the resolved target exists on disk, ensure it is a regular file and that symlinks
  // cannot redirect execution outside the launcher's canonical directory.
  let canonicalProgram = program;
  let targetExists = false;
  try {
    const st = statSync(program);
    targetExists = true;
    if (!st.isFile()) {
      throw new Error(`${file} points to a non-regular launcher target.`);
    }
    const canonDir = realPathCanonical(dir);
    canonicalProgram = realPathCanonical(program);
    if (!isPathInsideDir(canonicalProgram, canonDir)) {
      throw new Error(`${file} points outside its launcher directory. Choose the program's .exe instead.`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
  }
  if (/\.exe$/i.test(program)) {
    if (targetExists && !isExecutableRegularFile(canonicalProgram, { rejectGroupWritable: true })) {
      throw new Error(`${file} points to an untrusted executable target.`);
    }
    return { file: targetExists ? canonicalProgram : program, args: [...args] };
  }
  const node = resolveTrustedNodeBinary(dir, pathEnv, opts);
  if (!node) throw new Error(`${file} needs Node.js, which was not found in a trusted directory.`);
  return { file: node, args: [targetExists ? canonicalProgram : program, ...args] };
}
