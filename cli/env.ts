/**
 * Strip API keys, tokens, secrets, passwords, credentialed connection URLs,
 * and runtime injection hooks from environment maps passed to child processes
 * (headless Chromium, ffmpeg, Playwright installer, heyditto) that do not need
 * unrelated inference or cloud credentials.
 */
const SECRET_ENV_RE =
  /(?:^|_)(?:API_?KEYS?|AUTH_?TOKENS?|ACCESS_?TOKENS?|SECRETS?|PASS(?:WD|WORD)?S?|PASSPHRASES?|CREDENTIALS?|PRIVATE_?KEYS?|PRIV_?KEYS?|TOKENS?|DITTO_?KEYS?|KEYS?|PAT|JWT|COOKIES?|BEARER|AUTHORIZATION|AUTH_?CONFIG|NETRC|DSN|CONNECTION_?STRING|DATABASE_?URL|REDIS_?URL|MONGO(?:DB)?_?(?:URL|URI)|AMQP_?URL|SESSION_?(?:ID|TOKEN|COOKIE|KEY|SECRET))(?:_|$)|^(?:PGPASSWORD|PGPASSFILE|MYSQL_PWD|NPM_CONFIG__AUTH.*)$/i;
const LOADER_ENV_RE = /^(?:NODE_OPTIONS|ELECTRON_RUN_AS_NODE|DYLD_INSERT_LIBRARIES|LD_PRELOAD)$/i;
const URL_CREDENTIAL_RE = /[a-z][a-z0-9+.-]*:\/\/(?:[^/\s:@]*:[^/\s@]*|[^/:\s@]+)@/i;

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
    if (URL_CREDENTIAL_RE.test(v)) continue;
    out[k] = v;
  }
  return out;
}
