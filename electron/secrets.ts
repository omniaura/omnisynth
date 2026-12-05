import { app, safeStorage } from "electron";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Small encrypted key/value store for API keys and the Ditto session.
 * Values are encrypted with the OS keychain via safeStorage when available and
 * written to userData/secrets.json; the renderer never sees raw keys.
 */
type SecretMap = Record<string, string>;

function filePath(): string {
  return join(app.getPath("userData"), "secrets.json");
}

function readRaw(): Record<string, string> | null {
  try {
    return JSON.parse(readFileSync(filePath(), "utf-8")) as Record<string, string>;
  } catch {
    return null;
  }
}

function writeRaw(raw: Record<string, string>): void {
  mkdirSync(app.getPath("userData"), { recursive: true, mode: 0o700 });
  const path = filePath();
  writeFileSync(path, JSON.stringify(raw, null, 2), { mode: 0o600 });
  chmodSync(path, 0o600);
}

function load(): SecretMap {
  const raw = readRaw();
  if (!raw) return {};
  const out: SecretMap = {};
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
  const raw: Record<string, string> = {};
  for (const [k, v] of Object.entries(previous)) {
    if (!Object.hasOwn(map, k) && typeof v === "string" && v.startsWith("enc:")) raw[k] = v;
  }
  for (const [k, v] of Object.entries(map)) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("safeStorage unavailable: refusing to store secrets in plaintext");
    }
    raw[k] = `enc:${safeStorage.encryptString(v).toString("base64")}`;
  }
  writeRaw(raw);
}

export function getSecret(key: string): string | undefined {
  // Only touch the keychain when an encrypted entry exists (load()); probing
  // safeStorage up front can block on a locked keychain. If the store cannot
  // be decrypted, a plaintext entry still answers instead of throwing.
  try {
    return load()[key];
  } catch {
    const value = readRaw()?.[key];
    return typeof value === "string" && value.startsWith("raw:") ? value.slice(4) : undefined;
  }
}

export function setSecret(key: string, value: string): void {
  const stored = readRaw() ?? {};
  const map = load();
  map[key] = value;
  save(map, stored);
}

/**
 * Remove one entry from the stored file without decrypting the others, so
 * sign-out and "clear key" work even when the keychain is unavailable.
 */
export function deleteSecret(key: string): void {
  const raw = readRaw();
  if (!raw || !Object.hasOwn(raw, key)) return;
  delete raw[key];
  writeRaw(raw);
}
