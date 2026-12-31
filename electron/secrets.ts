import { app, safeStorage } from "electron";
import { join } from "node:path";
import { FileTooLargeError, isQaCredentialsIsolated, readRegularFileBounded, writePrivateFileAtomicNoFollow } from "./ipc-guard";

/**
 * Small encrypted key/value store for API keys and the Ditto session.
 * Values are encrypted with the OS keychain via safeStorage when available and
 * written to userData/secrets.json; the renderer never sees raw keys.
 */
type SecretMap = Record<string, string>;

const UNSAFE_SECRET_KEYS = new Set(["__proto__", "constructor", "prototype"]);
export const MAX_SECRETS_FILE_BYTES = 1024 * 1024;

function filePath(): string {
  return join(app.getPath("userData"), "secrets.json");
}

function readRaw(opts: { throwOnTooLarge?: boolean; strict?: boolean } = {}): Record<string, string> | null {
  try {
    const parsed: unknown = JSON.parse(
      readRegularFileBounded(filePath(), MAX_SECRETS_FILE_BYTES, { noFollow: true, noFollowAncestors: true }).toString("utf-8"),
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      if (opts.strict) throw new Error("Stored settings and secrets file is corrupted.");
      return null;
    }
    const out = Object.create(null) as Record<string, string>;
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!UNSAFE_SECRET_KEYS.has(k) && typeof v === "string") out[k] = v;
    }
    return out;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    if ((opts.throwOnTooLarge || opts.strict) && err instanceof FileTooLargeError) {
      throw new Error("Stored settings and secrets file exceeds the 1 MiB storage limit.");
    }
    if (opts.strict) {
      throw err instanceof Error ? err : new Error(String(err));
    }
    return null;
  }
}

function writeRaw(raw: Record<string, string>): void {
  const serialized = JSON.stringify(raw, null, 2);
  if (Buffer.byteLength(serialized, "utf-8") > MAX_SECRETS_FILE_BYTES) {
    throw new Error("Stored settings and secrets exceed the 1 MiB storage limit.");
  }
  writePrivateFileAtomicNoFollow(filePath(), serialized);
}

function load(rawOverride?: Record<string, string> | null): SecretMap {
  const raw = rawOverride === undefined ? readRaw() : rawOverride;
  const out = Object.create(null) as SecretMap;
  if (!raw) return out;
  let hasLegacyPlaintext = false;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string") continue;
    if (v.startsWith("enc:")) {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error("safeStorage unavailable: stored secrets cannot be decrypted");
      }
      try {
        out[k] = safeStorage.decryptString(Buffer.from(v.slice(4), "base64"));
      } catch {
        // This entry cannot be recovered with the current keychain; allow the remaining store to load.
      }
    } else if (v.startsWith("raw:")) {
      // Disposable QA profiles must never honor legacy plaintext secrets dropped into the QA dir.
      if (isQaCredentialsIsolated()) continue;
      out[k] = v.slice(4);
      hasLegacyPlaintext = true;
    }
  }
  if (hasLegacyPlaintext && safeStorage.isEncryptionAvailable()) {
    try {
      save(out, raw);
    } catch {
      /* best-effort automatic migration from legacy plaintext to OS keychain encryption */
    }
  }
  return out;
}

/**
 * Encrypt and write `map`. Encrypted entries in `previous` that load() could
 * not decrypt (so are missing from `map`) are carried over unchanged instead
 * of being deleted by the rewrite.
 */
function save(map: SecretMap, previous: Record<string, string> = {}): void {
  const raw = Object.create(null) as Record<string, string>;
  for (const [k, v] of Object.entries(previous)) {
    if (!UNSAFE_SECRET_KEYS.has(k) && !Object.hasOwn(map, k) && typeof v === "string" && v.startsWith("enc:")) raw[k] = v;
  }
  for (const [k, v] of Object.entries(map)) {
    if (UNSAFE_SECRET_KEYS.has(k)) continue;
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("safeStorage unavailable: refusing to store secrets in plaintext");
    }
    raw[k] = `enc:${safeStorage.encryptString(v).toString("base64")}`;
  }
  writeRaw(raw);
}

export function getSecret(key: string): string | undefined {
  if (UNSAFE_SECRET_KEYS.has(key)) return undefined;
  // Only touch the keychain when an encrypted entry exists (load()); probing
  // safeStorage up front can block on a locked keychain. If the store cannot
  // be decrypted, a plaintext entry still answers instead of throwing.
  try {
    const loaded = load();
    return Object.hasOwn(loaded, key) ? loaded[key] : undefined;
  } catch {
    if (isQaCredentialsIsolated()) return undefined;
    const raw = readRaw();
    const value = raw && Object.hasOwn(raw, key) ? raw[key] : undefined;
    return typeof value === "string" && value.startsWith("raw:") ? value.slice(4) : undefined;
  }
}

export function hasRawSecretEntry(key: string): boolean {
  if (UNSAFE_SECRET_KEYS.has(key)) return false;
  const raw = readRaw();
  return Boolean(raw && Object.hasOwn(raw, key));
}

export function setSecret(key: string, value: string): void {
  updateSecrets({ set: { [key]: value } });
}

/**
 * Atomically apply a batch of secret updates and deletions in a single `secrets.json`
 * atomic rename so multi-key credential writes (such as an API key + its bound origin)
 * never persist in a half-written state across crashes or write errors.
 * When `set` is empty, removals operate on raw entries without touching the keychain so
 * sign-out and clearing keys still work when the keychain is unavailable.
 */
export function updateSecrets(ops: { set?: Record<string, string>; del?: readonly string[] }): void {
  const toSet = ops.set ? Object.entries(ops.set) : [];
  const toDel = ops.del ?? [];
  for (const [k] of toSet) {
    if (UNSAFE_SECRET_KEYS.has(k)) throw new Error("invalid secret key");
  }
  if (toSet.length === 0) {
    if (toDel.length === 0) return;
    const raw = readRaw({ strict: true });
    if (!raw) return;
    let changed = false;
    for (const k of toDel) {
      if (UNSAFE_SECRET_KEYS.has(k)) continue;
      if (Object.hasOwn(raw, k)) {
        delete raw[k];
        changed = true;
      }
    }
    if (changed) writeRaw(raw);
    return;
  }
  const existing = readRaw({ strict: true });
  const stored = existing ?? (Object.create(null) as Record<string, string>);
  const map = load(existing);
  for (const k of toDel) {
    if (UNSAFE_SECRET_KEYS.has(k)) continue;
    delete map[k];
    delete stored[k];
  }
  for (const [k, v] of toSet) {
    map[k] = v;
  }
  save(map, stored);
}

/**
 * Remove one entry from the stored file without decrypting the others, so
 * sign-out and "clear key" work even when the keychain is unavailable.
 */
export function deleteSecret(key: string): void {
  updateSecrets({ del: [key] });
}
