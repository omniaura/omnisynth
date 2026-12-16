import { app, safeStorage } from "electron";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRegularFileBounded } from "./ipc-guard";

/**
 * Small encrypted key/value store for API keys and the Ditto session.
 * Values are encrypted with the OS keychain via safeStorage when available and
 * written to userData/secrets.json; the renderer never sees raw keys.
 */
type SecretMap = Record<string, string>;

const UNSAFE_SECRET_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_SECRETS_FILE_BYTES = 1024 * 1024;

function filePath(): string {
  return join(app.getPath("userData"), "secrets.json");
}

function readRaw(): Record<string, string> | null {
  try {
    const parsed: unknown = JSON.parse(readRegularFileBounded(filePath(), MAX_SECRETS_FILE_BYTES, { noFollow: true }).toString("utf-8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const out = Object.create(null) as Record<string, string>;
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!UNSAFE_SECRET_KEYS.has(k) && typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return null;
  }
}

function writeRaw(raw: Record<string, string>): void {
  const dir = app.getPath("userData");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* ignore platforms/filesystems that reject chmod */
  }
  const path = filePath();
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(raw, null, 2), { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function load(): SecretMap {
  const raw = readRaw();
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
    const raw = readRaw();
    const value = raw && Object.hasOwn(raw, key) ? raw[key] : undefined;
    return typeof value === "string" && value.startsWith("raw:") ? value.slice(4) : undefined;
  }
}

export function setSecret(key: string, value: string): void {
  if (UNSAFE_SECRET_KEYS.has(key)) throw new Error("invalid secret key");
  const stored = readRaw() ?? Object.create(null) as Record<string, string>;
  const map = load();
  map[key] = value;
  save(map, stored);
}

/**
 * Remove one entry from the stored file without decrypting the others, so
 * sign-out and "clear key" work even when the keychain is unavailable.
 */
export function deleteSecret(key: string): void {
  if (UNSAFE_SECRET_KEYS.has(key)) return;
  const raw = readRaw();
  if (!raw || !Object.hasOwn(raw, key)) return;
  delete raw[key];
  writeRaw(raw);
}
