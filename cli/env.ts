/**
 * Strip API keys, tokens, secrets, passwords, credentialed connection URLs,
 * and runtime injection hooks from environment maps passed to child processes
 * (headless Chromium, ffmpeg, Playwright installer, heyditto) that do not need
 * unrelated inference or cloud credentials.
 */
const SECRET_ENV_RE =
  /(?:^|_)(?:API_?KEYS?|AUTH_?TOKENS?|ACCESS_?TOKENS?|SECRETS?|PASS(?:WD|WORD)?S?|PASSPHRASES?|CREDENTIALS?|PRIVATE_?KEYS?|PRIV_?KEYS?|TOKENS?|DITTO_?KEYS?|KEYS?|PAT|JWT|COOKIES?|BEARER|AUTHORIZATION|AUTH_?CONFIG|NETRC|DSN|CONNECTION_?STRING|DATABASE_?URL|REDIS_?URL|MONGO(?:DB)?_?(?:URL|URI)|AMQP_?URL|SESSION_?(?:ID|TOKEN|COOKIE|KEY|SECRET))(?:_|$)|^(?:PGPASSWORD|PGPASSFILE|MYSQL_PWD|NPM_CONFIG__AUTH.*)$/i;
const LOADER_ENV_RE =
  /^(?:NODE_(?:OPTIONS|PATH|EXTRA_CA_CERTS|TLS_REJECT_UNAUTHORIZED|REDIRECT_WARNINGS|REPL_EXTERNAL_MODULE|USE_ENV_PROXY)|ELECTRON_RUN_AS_NODE|ELECTRON_NO_ASAR|DYLD_.*|LD_.*|SSLKEYLOGFILE|CHROME_LOG_FILE|BASH_ENV|ENV|ZDOTDIR|CDPATH|SSH_AUTH_SOCK|SSH_AGENT_PID|GPG_AGENT_INFO|DOCKER_HOST|DOCKER_CERT_PATH|KUBECONFIG)$/i;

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
      if (c === 0x2f /* / */ || c === 0x3f /* ? */ || c === 0x23 /* # */ || c <= 0x20 || c === 0x7f || /\s/.test(value[p])) {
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
    if (opts.allowNames?.test(k)) {
      out[k] = v;
      continue;
    }
    if (SECRET_ENV_RE.test(k) || LOADER_ENV_RE.test(k)) continue;
    if (containsUrlCredentials(v)) continue;
    out[k] = v;
  }
  return out;
}
