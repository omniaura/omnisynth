/**
 * Strip API keys, tokens, secrets, passwords, and credentials from environment
 * maps passed to child processes (headless Chromium, ffmpeg) that do not need
 * inference or cloud credentials.
 */
const SECRET_ENV_RE = /(?:^|_)(?:API_?KEYS?|AUTH_?TOKENS?|ACCESS_?TOKENS?|SECRETS?|PASS(?:WD|WORD)?S?|PASSPHRASES?|CREDENTIALS?|PRIVATE_?KEYS?|PRIV_?KEYS?|TOKENS?|DITTO_?KEYS?|KEYS?)(?:_|$)/i;

export function sanitizedChildEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (SECRET_ENV_RE.test(k)) continue;
    out[k] = v;
  }
  return out;
}
