import { accessSync, constants, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";

/**
 * Strip API keys, tokens, secrets, passwords, credentialed connection URLs,
 * and runtime injection hooks from environment maps passed to child processes
 * (headless Chromium, ffmpeg, Playwright installer, heyditto) that do not need
 * unrelated inference or cloud credentials.
 */
const SECRET_ENV_RE =
  /(?:^|_)(?:API_?KEYS?|AUTH_?TOKENS?|ACCESS_?TOKENS?|SECRETS?|PASS(?:WD|WORD)?S?|PASSPHRASES?|CREDENTIALS?|PRIVATE_?KEYS?|PRIV_?KEYS?|TOKENS?|DITTO_?KEYS?|KEYS?|PAT|JWT|COOKIES?|BEARER|AUTHORIZATION|AUTH_?CONFIG|NETRC|DSN|CONNECTION_?STRING|DATABASE_?URL|REDIS_?URL|MONGO(?:DB)?_?(?:URL|URI)|AMQP_?URL|SESSION_?(?:ID|TOKEN|COOKIE|KEY|SECRET))(?:_|$)|^(?:PGPASSWORD|PGPASSFILE|MYSQL_PWD|NPM_CONFIG__AUTH.*)$/i;
const LOADER_ENV_RE =
  /^(?:NODE_(?:OPTIONS|PATH|EXTRA_CA_CERTS|TLS_REJECT_UNAUTHORIZED|REDIRECT_WARNINGS|V8_COVERAGE|COMPILE_CACHE(?:_PORTABLE)?|REPL_EXTERNAL_MODULE|USE_ENV_PROXY)|ELECTRON_(?:RUN_AS_NODE|NO_ASAR|DISABLE_SANDBOX|ENABLE_LOGGING|LOG_FILE)|DYLD_.*|LD_.*|SSLKEYLOGFILE|SSL_CERT_FILE|SSL_CERT_DIR|OPENSSL_(?:CONF|MODULES|ENGINES)|CURL_CA_BUNDLE|REQUESTS_CA_BUNDLE|CHROME_LOG_FILE|FFREPORT|FFMPEG_DATADIR|AVCONV_DATADIR|BASH_ENV|BASHOPTS|BASH_FUNC_.*|CLAUDE_CODE_(?:SHELL(?:_PREFIX|_LAUNCHER_SCRIPT)?|TMPDIR|EXTRA_BODY|MANAGED_SETTINGS_PATH|PLUGIN_DIRS|PLUGIN_SEED_DIR|REMOTE_MCP_CONFIG|REMOTE_SETTINGS_PATH|HOST_OWNED_CONFIG_DIR|DIAGNOSTICS_FILE|CLIENT_CERT|CLIENT_KEY|CERT_STORE|ENABLE_TELEMETRY|USE_BEDROCK|USE_VERTEX|USE_FOUNDRY)|CLAUDE_SETTINGS_PATH|CLAUDE_ENV_FILE|ANTHROPIC_(?:CONFIG_DIR|CUSTOM_HEADERS|BEDROCK_BASE_URL|FOUNDRY_BASE_URL|AWS_BASE_URL)|CODEX_(?:SQLITE_HOME|CA_CERTIFICATE|REFRESH_TOKEN_URL_OVERRIDE|EXEC_SERVER_URL|OSS_BASE_URL|URL)|AGY_CA_CERT|ANTIGRAVITY_(?:PLUGIN_CLI_CONFIG_DIR|EXECUTABLE_DATA_DIR|SIDECAR_APP_DATA_DIR)|GOOGLE_EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES|GOOGLE_APPLICATION_CREDENTIALS|OPENCODE_(?:PERMISSION|CONFIG(?:_CONTENT|_DIR)?|DB|FLAGS)|OTEL_.*|ENV|ZDOTDIR|CDPATH|SHELLOPTS|PS4|PROMPT_COMMAND|FPATH|IFS|PYTHONSTARTUP|PYTHONPATH|PYTHONHOME|PYTHONUSERBASE|PERL5OPT|PERL5LIB|PERLLIB|RUBYOPT|RUBYLIB|BUN_OPTIONS|DENO_DIR|GIT_(?:SSH|SSH_COMMAND|EXEC_PATH|TEMPLATE_DIR|CONFIG(?:_.*)?|EXTERNAL_DIFF|ASKPASS|DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)|SSH_ASKPASS|SSH_AUTH_SOCK|SSH_AGENT_PID|GPG_AGENT_INFO|GCONV_PATH|HOSTALIASES|DOCKER_HOST|DOCKER_CERT_PATH|KUBECONFIG)$/i;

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
    if (opts.allowNames?.test(k)) {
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

/** Where winget, Chocolatey, Scoop, npm and manual installs put ffmpeg and heyditto on Windows. */
export function windowsTrustedBinaryDirs(home = accountHome()): { dirs: string[]; realPrefixes: string[] } {
  const local = join(home, "AppData", "Local");
  const scoop = join(home, "scoop");
  const npm = join(home, "AppData", "Roaming", "npm");
  const chocolatey = "C:\\ProgramData\\chocolatey";
  const ffmpeg = "C:\\Program Files\\ffmpeg";
  return {
    dirs: [join(local, "Microsoft", "WinGet", "Links"), join(chocolatey, "bin"), join(scoop, "shims"), join(ffmpeg, "bin"), npm],
    realPrefixes: [join(local, "Microsoft", "WinGet"), chocolatey, scoop, ffmpeg, npm],
  };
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
): string | null {
  if (!name || /[\/\\\u0000]/.test(name)) return null;
  const dirs = (pathEnv || "").split(delimiter).filter(Boolean);
  const exts = platform === "win32" ? (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean) : [""];
  for (const dir of dirs) {
    if (!isAbsolute(dir)) continue;
    for (const ext of exts) {
      const candidate = join(dir, ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? `${name}${ext}` : name);
      if (isExecutableRegularFile(candidate)) return candidate;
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
    const realPrefixes = rawRealPrefixes.map((prefix) => {
      let resolved = prefix;
      try {
        resolved = realpathSync(prefix);
      } catch {
        /* directory may not exist on this host */
      }
      return resolved.endsWith(sep) ? resolved : `${resolved}${sep}`;
    });
    for (const candidate of dirs.flatMap((dir) => names.map((name) => join(dir, name)))) {
      if (!isTrustedBinaryDirectory(dirname(candidate))) continue;
      if (!isExecutableRegularFile(candidate, { rejectGroupWritable: true })) continue;
      let canonical: string;
      try {
        canonical = realpathSync(candidate);
      } catch {
        continue;
      }
      if (!isTrustedBinaryDirectory(dirname(canonical))) continue;
      if (!isExecutableRegularFile(canonical, { rejectGroupWritable: true })) continue;
      if (realPrefixes.some((normalized) => canonical.startsWith(normalized))) return candidate;
    }
    return null;
  }
  const override = envOverrideKey ? env[envOverrideKey] : undefined;
  if (override && override.trim()) return override.trim();
  // Windows only starts .exe files by bare name, so find npm's .cmd launchers first.
  if (process.platform === "win32") {
    const pathDirs = (env.PATH || "").split(delimiter).filter(isAbsolute);
    for (const ext of [".exe", ".cmd"]) {
      for (const dir of pathDirs) {
        const candidate = join(dir, `${binaryName}${ext}`);
        if (isExecutableRegularFile(candidate)) return candidate;
      }
    }
    return findExecutableOnPath(binaryName, env.PATH) ?? (opts.requireAbsolute ? null : binaryName);
  }
  if (opts.requireAbsolute) return findExecutableOnPath(binaryName, env.PATH);
  return binaryName;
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
): { file: string; args: string[] } {
  if (!/\.(?:cmd|bat)$/i.test(file)) return { file, args: [...args] };
  const text = readFileSync(file, "utf8").slice(0, 16 * 1024);
  const target = /"%(?:~dp0|dp0%)[\\/]*([^"%\r\n]+\.(?:exe|[cm]?js))"\s+%\*/i.exec(text)?.[1];
  if (!target) throw new Error(`${file} is not a launcher OmniSynth can read. Choose the program's .exe instead.`);
  const dir = dirname(file);
  const program = resolve(dir, target.replace(/\\/g, "/"));
  if (/\.exe$/i.test(program)) return { file: program, args: [...args] };
  const beside = join(dir, "node.exe");
  const node = isExecutableRegularFile(beside) ? beside : findExecutableOnPath("node.exe", pathEnv);
  if (!node) throw new Error(`${file} needs Node.js, which was not found on PATH.`);
  return { file: node, args: [program, ...args] };
}
