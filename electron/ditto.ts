import type { CreditSnapshot, DittoDeviceCode, DittoEndpoint, DittoStatus } from "../shared/ipc";
import { clampDeviceLoginTiming, isPrivateOmnisynthEndpoint, isQaCredentialsIsolated, selectPrivateOmnisynthEndpoint, validateCustomBaseUrl, validateDeviceVerificationUrl, validateDittoExternalUrl } from "./ipc-guard";
import { which } from "./providers";
import { getSecret, hasRawSecretEntry, updateSecrets } from "./secrets";
import { detectDittoDesktop } from "./ditto-desktop";
import { dittoApiBase, dittoRouterBase, readHeydittoCliConfig, type HeydittoCliConfig } from "../shared/ditto-cli-login";
import { errorMessage } from "../shared/errors";
import { assertMatchingDittoOrigins, assertSafePathSegment, DEFAULT_DITTO_API_ORIGIN, DEFAULT_DITTO_ROUTER_ORIGIN } from "../shared/http";
import { requestPinnedJson, validatePinnedServiceBaseUrl } from "../shared/pinned-http";
import { redactSecrets } from "../shared/redact";

/**
 * "Sign in with Ditto": the same browser device flow the heyditto CLI uses,
 * plus endpoint/key provisioning against the Ditto management API, so the app
 * can route inference through the user's own Ditto Router endpoint.
 */

const DEVICE_CLIENT = "omnisynth";
const ENDPOINT_SLUG_PREFIX = "omnisynth";
/** Model the OmniSynth endpoint is pinned to by default; passthrough mode lets the app pick per stage. */
export const DEFAULT_ENDPOINT_MODEL = "anthropic/claude-sonnet-5.5";
const MAX_DITTO_API_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_CREDIT_RESPONSE_BYTES = 1 * 1024 * 1024;

const SECRET_ACCOUNT_KEY = "ditto.accountKey";
/** Management API origin that issued the stored account key (prevents sending prod keys to overridden DITTO_API_BASE). */
const SECRET_ACCOUNT_API_ORIGIN = "ditto.accountApiOrigin";
const SECRET_ENDPOINT_KEY = "ditto.endpointKey";
const SECRET_ENDPOINT = "ditto.endpoint";
/** Server id of the stored endpoint key, so a replaced or signed-out key can be revoked. */
const SECRET_ENDPOINT_KEY_ID = "ditto.endpointKeyId";
/** Management API origin that issued the stored endpoint key (binds revocation to the issuing host). */
const SECRET_ENDPOINT_API_ORIGIN = "ditto.endpointApiOrigin";
/** Ditto Router origin the stored endpoint key is authorized for (prevents cross-host bearer leakage). */
const SECRET_ENDPOINT_ROUTER_ORIGIN = "ditto.endpointRouterOrigin";
/** Bumped by logout and by each new login, so a stale device-login poll can't store credentials. */
let loginGeneration = 0;
let blockedLoopbackPortsProvider: (() => ReadonlyArray<number | null | undefined>) | null = null;

export interface DittoRequestOptions {
  blockedPorts?: ReadonlyArray<number | null | undefined>;
}

/** Register live local ports (bridge + QA CDP) that Ditto HTTP requests must never target. */
export function setDittoBlockedLoopbackPorts(
  provider: (() => ReadonlyArray<number | null | undefined>) | null,
): void {
  blockedLoopbackPortsProvider = provider;
}

function resolveBlockedLoopbackPorts(
  explicit?: ReadonlyArray<number | null | undefined>,
): ReadonlyArray<number | null | undefined> | undefined {
  const fromProvider = blockedLoopbackPortsProvider?.() ?? [];
  if (!explicit?.length && !fromProvider.length) return undefined;
  return [...fromProvider, ...(explicit ?? [])];
}

export function dittoRouterBaseUrl(): string {
  return `${dittoRouterBase()}/v1`;
}

interface Session {
  loggedIn: boolean;
  source?: "app" | "cli" | "env" | "ditto-desktop";
  accountKey?: string;
  /** Management API host the account key belongs to (Ditto Desktop accounts may use another one). */
  apiBaseUrl?: string;
  endpointKey?: string;
  endpoint?: DittoEndpoint;
  endpointApiOrigin?: string;
  endpointRouterOrigin?: string;
  endpointApiOriginUnreadable?: boolean;
  endpointRouterOriginUnreadable?: boolean;
}

/**
 * Read a stored origin-binding secret fail-closed: if the key is absent from disk (legacy pre-metadata
 * store), fall back to `legacyDefault`; if the key exists on disk (`hasRawSecretEntry`) but failed to
 * decrypt or `safeStorage` is locked, return `null` so credentials never fail open to default hosts.
 */
function readBoundOriginSecret(key: string, legacyDefault: string): string | null {
  const value = getSecret(key);
  if (value !== undefined) return value;
  if (hasRawSecretEntry(key)) return null;
  return legacyDefault;
}

/** A linked account's API host, accepted only over https (or http to explicit loopback), never private/internal hosts or blocked ports. */
function trustedApiBase(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    return validatePinnedServiceBaseUrl(raw, "Ditto Desktop apiBaseUrl", {
      blockedLoopbackPorts: resolveBlockedLoopbackPorts(),
    });
  } catch {
    return undefined;
  }
}

function cliConfig(): HeydittoCliConfig | undefined {
  return readHeydittoCliConfig();
}

/** The account credential: app login, then DITTO_API_KEY, then the heyditto CLI, then Ditto Desktop's linked account. */
export function readDittoSession(): Session {
  const endpointKey = getSecret(SECRET_ENDPOINT_KEY);
  const endpointRaw = getSecret(SECRET_ENDPOINT);
  const endpointApiOrigin = getSecret(SECRET_ENDPOINT_API_ORIGIN);
  const endpointApiOriginUnreadable = endpointApiOrigin === undefined && hasRawSecretEntry(SECRET_ENDPOINT_API_ORIGIN);
  const endpointRouterOrigin = getSecret(SECRET_ENDPOINT_ROUTER_ORIGIN);
  const endpointRouterOriginUnreadable =
    endpointRouterOrigin === undefined && hasRawSecretEntry(SECRET_ENDPOINT_ROUTER_ORIGIN);
  let endpoint: DittoEndpoint | undefined;
  if (endpointRaw) {
    try {
      endpoint = JSON.parse(endpointRaw) as DittoEndpoint;
    } catch {
      endpoint = undefined;
    }
  }
  const epFields = {
    endpointKey,
    endpoint,
    endpointApiOrigin,
    endpointRouterOrigin,
    endpointApiOriginUnreadable,
    endpointRouterOriginUnreadable,
  };
  let activeApiBase: string | null = null;
  try {
    activeApiBase = dittoApiBase();
  } catch {
    activeApiBase = null;
  }
  const appKey = getSecret(SECRET_ACCOUNT_KEY);
  if (appKey) {
    // Bind stored app account keys to the exact normalized management API base URL (origin + path)
    // that issued them (legacy entries without recorded metadata remain pinned to the default root;
    // unreadable metadata fails closed).
    const boundAccountBase = readBoundOriginSecret(SECRET_ACCOUNT_API_ORIGIN, DEFAULT_DITTO_API_ORIGIN);
    if (activeApiBase && boundAccountBase !== null && boundAccountBase === activeApiBase) {
      return { loggedIn: true, source: "app", accountKey: appKey, apiBaseUrl: activeApiBase, ...epFields };
    }
  }
  if (isQaCredentialsIsolated()) {
    return { loggedIn: false, ...epFields };
  }
  const envKey = process.env.DITTO_API_KEY?.trim();
  if (envKey) return { loggedIn: true, source: "env", accountKey: envKey, ...epFields };
  const cli = cliConfig();
  if (cli?.apiKey && activeApiBase === DEFAULT_DITTO_API_ORIGIN) {
    return { loggedIn: true, source: "cli", accountKey: cli.apiKey, apiBaseUrl: DEFAULT_DITTO_API_ORIGIN, ...epFields };
  }
  const desktop = detectDittoDesktop();
  if (desktop?.account) {
    // Send this key only to the host it was issued for; never to the default API.
    const apiBaseUrl = trustedApiBase(desktop.account.apiBaseUrl);
    if (apiBaseUrl) return { loggedIn: true, source: "ditto-desktop", accountKey: desktop.account.apiKey, apiBaseUrl, ...epFields };
  }
  return { loggedIn: false, ...epFields };
}

export function cliInstalled(): boolean {
  // Finder-launched apps inherit a minimal PATH; look where the user's shell would (PATH scan, no subprocess).
  return which("heyditto");
}

export function hasMatchingEndpointKey(session: Session): boolean {
  if (!session.endpointKey || session.endpointRouterOriginUnreadable) return false;
  try {
    const activeRouterBase = dittoRouterBase();
    const boundRouterBase = session.endpointRouterOrigin ?? DEFAULT_DITTO_ROUTER_ORIGIN;
    return boundRouterBase === activeRouterBase;
  } catch {
    return false;
  }
}

export function dittoStatus(): DittoStatus {
  const s = readDittoSession();
  const desktop = isQaCredentialsIsolated() ? null : detectDittoDesktop();
  return {
    loggedIn: s.loggedIn,
    source: s.source,
    cliInstalled: cliInstalled(),
    endpoint: s.endpoint,
    hasEndpointKey: hasMatchingEndpointKey(s),
    dittoDesktop: desktop ? { installed: true, linked: Boolean(desktop.account), appPath: desktop.appPath } : { installed: false, linked: false },
  };
}

/**
 * The key that may be sent to Ditto Router: the minted endpoint key, or a
 * Claude Code token already configured for the router. Never an account key:
 * account keys (and Ditto Desktop's, which is bound to its issuing host) only
 * go to the account API through api().
 */
export function routerKey(session: Session, env: NodeJS.ProcessEnv): string | undefined {
  let activeRouterBase: string;
  try {
    activeRouterBase = dittoRouterBase();
  } catch {
    return undefined;
  }
  if (session.endpointKey && !session.endpointRouterOriginUnreadable) {
    // Bind stored endpoint keys to the exact normalized router base URL (origin + path) they were
    // provisioned for (legacy entries without recorded metadata remain pinned to the default root;
    // unreadable metadata fails closed).
    const boundRouterBase = session.endpointRouterOrigin ?? DEFAULT_DITTO_ROUTER_ORIGIN;
    if (boundRouterBase === activeRouterBase) return session.endpointKey;
  }
  // Exact normalized base-URL match (allowing only optional trailing `/v1` on ANTHROPIC_BASE_URL):
  // prevents leaking a Claude Code token across different origins OR different path-routed tenants
  // on the same origin when DITTO_ROUTER_BASE differs.
  try {
    const validatedBase = validateCustomBaseUrl(env.ANTHROPIC_BASE_URL);
    const token = env.ANTHROPIC_AUTH_TOKEN?.trim();
    const matchesRouter = validatedBase === activeRouterBase || validatedBase === `${activeRouterBase}/v1`;
    return matchesRouter && token ? token : undefined;
  } catch {
    return undefined;
  }
}

/** GET /v1/key on the router: the credit snapshot for whichever key powers inference. */
export async function creditSnapshot(key: string, opts?: DittoRequestOptions): Promise<CreditSnapshot> {
  const session = readDittoSession();
  if (session.accountKey && key === session.accountKey && session.endpointKey !== key) throw new Error("refusing to send an account key to the router");
  const routerBase = dittoRouterBase();
  let res: { status: number; text: string };
  try {
    res = await requestPinnedJson({
      url: `${routerBase}/v1/key`,
      label: "DITTO_ROUTER_BASE",
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      maxBytes: MAX_CREDIT_RESPONSE_BYTES,
      timeoutMs: 8000,
      blockedLoopbackPorts: resolveBlockedLoopbackPorts(opts?.blockedPorts),
    });
  } catch (err) {
    throw new Error(`router /v1/key failed: ${redactSecrets(errorMessage(err), key)}`);
  }
  if (res.status < 200 || res.status >= 300) throw new Error(`router /v1/key: HTTP ${res.status}`);
  const text = res.text;
  let body: { data?: Record<string, unknown> };
  try {
    body = JSON.parse(text) as { data?: Record<string, unknown> };
  } catch {
    throw new Error(`router /v1/key returned invalid JSON: ${redactSecrets(text, key).slice(0, 200)}`);
  }
  const d = body.data ?? {};
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  return {
    balance: num(d.balance),
    currency: String(d.currency ?? "USD"),
    billingMode: d.billing_mode as string | undefined,
    label: d.label as string | undefined,
    usage: num(d.usage) ?? undefined,
    reserved: num(d.reserved) ?? undefined,
    limitRemaining: num(d.limit_remaining),
    topUpUrl: validateDittoExternalUrl(d.top_up_url, routerBase),
    asOf: d.as_of as string | undefined,
  };
}

const TRANSIENT_NETWORK_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "ENOTFOUND",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_SOCKET",
]);

function isTransientDevicePollError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (!(error instanceof Error)) return false;
  if (error.name === "TimeoutError" || /failed: HTTP (429|5\d\d)\b/.test(error.message)) return true;
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === "string" && TRANSIENT_NETWORK_CODES.has(code);
}

async function api<T>(
  path: string,
  init: {
    method?: string;
    body?: unknown;
    auth?: boolean;
    session?: Session;
    blockedPorts?: ReadonlyArray<number | null | undefined>;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "omnisynth-desktop" };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  let base: string;
  let activeKey: string | undefined;
  if (init.auth !== false) {
    // A captured session lets an in-flight action clean up after a sign-out cleared the stored one.
    const session = init.session ?? readDittoSession();
    if (!session.accountKey) throw new Error("Not signed in with Ditto");
    activeKey = session.accountKey;
    headers.Authorization = `Bearer ${session.accountKey}`;
    base = session.apiBaseUrl ?? dittoApiBase();
  } else {
    base = dittoApiBase();
  }
  let res: { status: number; text: string };
  try {
    res = await requestPinnedJson({
      url: `${base}${path}`,
      label: "DITTO_API_BASE",
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      maxBytes: MAX_DITTO_API_RESPONSE_BYTES,
      // A stalled management call must fail promptly instead of hanging login or endpoint actions.
      timeoutMs: 20_000,
      blockedLoopbackPorts: resolveBlockedLoopbackPorts(init.blockedPorts),
    });
  } catch (err) {
    if (!activeKey) throw err;
    const wrapped = new Error(`${init.method ?? "GET"} ${path} failed: ${redactSecrets(errorMessage(err), activeKey)}`);
    if (err instanceof Error && err.name) wrapped.name = err.name;
    const code = (err as NodeJS.ErrnoException)?.code;
    if (typeof code === "string") (wrapped as NodeJS.ErrnoException).code = code;
    throw wrapped;
  }
  if (res.status < 200 || res.status >= 300) {
    const text = res.text;
    let detail = text;
    try {
      const parsed = JSON.parse(text) as { message?: unknown; error?: { message?: unknown } | unknown };
      const errMsg =
        typeof parsed.error === "string"
          ? parsed.error
          : parsed.error && typeof parsed.error === "object" && typeof (parsed.error as { message?: unknown }).message === "string"
            ? ((parsed.error as { message: string }).message)
            : undefined;
      const msg = typeof parsed.message === "string" ? parsed.message : undefined;
      detail = errMsg || msg || text;
    } catch {
      /* raw */
    }
    const safeDetail = detail ? redactSecrets(detail, activeKey).slice(0, 300) : "";
    throw new Error(`${init.method ?? "GET"} ${path} failed: HTTP ${res.status}${safeDetail ? ` - ${safeDetail}` : ""}`);
  }
  if (res.status === 204) return undefined as T;
  const text = res.text;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${init.method ?? "GET"} ${path} returned invalid JSON (HTTP ${res.status}): ${redactSecrets(text, activeKey).slice(0, 200)}`);
  }
}

interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_url: string;
  verification_uri_complete?: string;
  expires_in?: number;
  interval?: number;
}
interface DeviceTokenResponse {
  status: "ok" | "pending" | "slow_down" | "denied" | "expired";
  accessToken?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs the device flow; `onCode` receives the code + URL to show/open, resolves once the key is minted. */
export async function deviceLogin(onCode: (code: DittoDeviceCode) => void): Promise<void> {
  const generation = ++loginGeneration;
  const code = await api<DeviceCodeResponse>("/api/v2/mcp/device-code", {
    method: "POST",
    auth: false,
    body: { client: DEVICE_CLIENT, intent: "login" },
  });
  if (generation !== loginGeneration) throw new Error("login was cancelled");
  if (!code.device_code || !code.user_code || !code.verification_url) {
    throw new Error("device login is not available on this API");
  }
  const sep = code.verification_url.includes("?") ? "&" : "?";
  const candidateUrl = code.verification_uri_complete || `${code.verification_url}${sep}code=${encodeURIComponent(code.user_code)}`;
  const url = validateDeviceVerificationUrl(candidateUrl, dittoApiBase());
  onCode({ user_code: code.user_code, verification_url: url });

  const timing = clampDeviceLoginTiming(code.expires_in, code.interval);
  const deadline = Date.now() + timing.expiresInSec * 1000;
  let interval = timing.intervalMs;
  let wait = 1000;
  while (Date.now() < deadline) {
    if (generation !== loginGeneration) throw new Error("login was cancelled");
    await sleep(wait);
    if (generation !== loginGeneration) throw new Error("login was cancelled");
    wait = interval;
    let result: DeviceTokenResponse;
    try {
      result = await api<DeviceTokenResponse>("/api/v2/mcp/device-token", {
        method: "POST",
        auth: false,
        body: { device_code: code.device_code, grant_type: "urn:ietf:params:oauth:grant-type:device_code" },
      });
    } catch (error) {
      // A dropped connection, a stalled request (20 s timeout), a rate limit or a 5xx is transient: keep polling until the deadline.
      if (isTransientDevicePollError(error)) continue;
      throw error;
    }
    switch (result.status) {
      case "ok": {
        if (!result.accessToken) throw new Error("login succeeded but no key was returned");
        // Signed out (or a newer login started) while this one was polling: drop the result.
        if (generation !== loginGeneration) throw new Error("login was cancelled");
        // Snapshot the previous endpoint key BEFORE overwriting secrets and advance `loginGeneration`
        // atomically with the commit so any `mintKey()` started during polling under the prior account
        // sees a mismatched generation, revokes its newly minted key, and cannot overwrite the new session.
        const pendingRevocation = snapshotStoredKeyRevocation();
        loginGeneration++;
        updateSecrets({
          del: [
            SECRET_ENDPOINT_KEY,
            SECRET_ENDPOINT_KEY_ID,
            SECRET_ENDPOINT,
            SECRET_ENDPOINT_API_ORIGIN,
            SECRET_ENDPOINT_ROUTER_ORIGIN,
          ],
          set: {
            [SECRET_ACCOUNT_KEY]: result.accessToken,
            [SECRET_ACCOUNT_API_ORIGIN]: dittoApiBase(),
          },
        });
        await revokeKeySnapshot(pendingRevocation);
        return;
      }
      case "slow_down":
        interval = Math.min(60_000, interval + 5000);
        wait = interval;
        break;
      case "denied":
        throw new Error("login was denied in the browser");
      case "expired":
        throw new Error("the login code expired before it was approved");
      default:
        break;
    }
  }
  throw new Error("timed out waiting for browser approval");
}

interface StoredKeyRevocationSnapshot {
  keyId: string;
  rawEndpoint: string;
  storedApiBase: string;
  session: ReturnType<typeof readDittoSession>;
}

/** Snapshot the currently stored endpoint key metadata synchronously prior to clearing secrets. */
function snapshotStoredKeyRevocation(): StoredKeyRevocationSnapshot | null {
  const keyId = getSecret(SECRET_ENDPOINT_KEY_ID);
  const rawEndpoint = getSecret(SECRET_ENDPOINT);
  const storedApiBase = readBoundOriginSecret(SECRET_ENDPOINT_API_ORIGIN, DEFAULT_DITTO_API_ORIGIN);
  if (!keyId || !rawEndpoint || !storedApiBase) return null;
  try {
    const session = readDittoSession();
    return { keyId, rawEndpoint, storedApiBase, session };
  } catch (error) {
    console.warn("[omnisynth] could not snapshot the previous endpoint key for revocation:", errorMessage(error));
    return null;
  }
}

/** Revoke a snapshotted endpoint key on the server (best effort; needs the account key for the same API origin). */
async function revokeKeySnapshot(snapshot: StoredKeyRevocationSnapshot | null): Promise<void> {
  if (!snapshot) return;
  const { keyId, rawEndpoint, storedApiBase, session } = snapshot;
  try {
    const activeApiBase = session.apiBaseUrl ?? dittoApiBase();
    if (storedApiBase !== activeApiBase) {
      console.warn("[omnisynth] skipping previous endpoint key revocation: active Ditto API base differs from the issuing base");
      return;
    }
    const endpoint = JSON.parse(rawEndpoint) as DittoEndpoint;
    const safeEndpointId = assertSafePathSegment(endpoint.id, "endpoint ID");
    const safeKeyId = assertSafePathSegment(keyId, "endpoint key ID");
    await api(`/api/v5/inference/endpoints/${encodeURIComponent(safeEndpointId)}/keys/${encodeURIComponent(safeKeyId)}`, {
      method: "DELETE",
      session,
    });
  } catch (error) {
    console.warn("[omnisynth] could not revoke the previous endpoint key:", errorMessage(error));
  }
}

export async function logout(): Promise<void> {
  // Bump generation and wipe local credentials synchronously BEFORE awaiting the remote
  // DELETE revocation so no concurrent `mintKey()` can read the old account key, capture
  // the post-logout generation, and resurrect a live endpoint key after logout completes.
  loginGeneration++;
  const pendingRevocation = snapshotStoredKeyRevocation();
  updateSecrets({
    del: [
      SECRET_ACCOUNT_KEY,
      SECRET_ACCOUNT_API_ORIGIN,
      SECRET_ENDPOINT_KEY,
      SECRET_ENDPOINT_KEY_ID,
      SECRET_ENDPOINT,
      SECRET_ENDPOINT_API_ORIGIN,
      SECRET_ENDPOINT_ROUTER_ORIGIN,
    ],
  });
  await revokeKeySnapshot(pendingRevocation);
}

interface EndpointRecord {
  id: string;
  slug: string;
  name: string;
  model: string;
  modelMode?: string;
  recordEnabled?: boolean;
}

async function fetchEndpointRecords(session?: Session): Promise<EndpointRecord[]> {
  const res = await api<{ endpoints?: EndpointRecord[] }>("/api/v5/inference/endpoints", session ? { session } : {});
  return res.endpoints ?? [];
}

export async function listEndpoints(): Promise<DittoEndpoint[]> {
  return (await fetchEndpointRecords()).map(({ id, slug, name, model }) => ({ id, slug, name, model }));
}

async function mintKey(endpoint: DittoEndpoint, capturedSession?: Session, capturedGeneration?: number): Promise<void> {
  const generation = capturedGeneration ?? loginGeneration;
  const session = capturedSession ?? readDittoSession();
  if (generation !== loginGeneration) {
    throw new Error("signed out while the endpoint key was being created");
  }
  const issuingApiBase = session.apiBaseUrl ?? dittoApiBase();
  const targetRouterBase = dittoRouterBase();
  assertMatchingDittoOrigins(issuingApiBase, targetRouterBase);
  const safeEndpointId = assertSafePathSegment(endpoint.id, "endpoint ID");
  const key = await api<{ key?: string; id?: string }>(`/api/v5/inference/endpoints/${encodeURIComponent(safeEndpointId)}/keys`, {
    method: "POST",
    body: { name: `OmniSynth on ${process.env.HOSTNAME || "this computer"}` },
    session,
  });
  if (!key.key) throw new Error("key creation succeeded but no plaintext key was returned");
  // Signed out (or signed in again) while the key was being created: never store it, and revoke it.
  if (generation !== loginGeneration) {
    if (key.id) {
      try {
        const safeNewKeyId = assertSafePathSegment(key.id, "endpoint key ID");
        await api(`/api/v5/inference/endpoints/${encodeURIComponent(safeEndpointId)}/keys/${encodeURIComponent(safeNewKeyId)}`, { method: "DELETE", session });
      } catch (error: unknown) {
        console.warn("[omnisynth] could not revoke a key minted during sign-out:", errorMessage(error));
      }
    }
    throw new Error("signed out while the endpoint key was being created");
  }
  const previousKeyId = getSecret(SECRET_ENDPOINT_KEY_ID);
  const previousEndpointRaw = getSecret(SECRET_ENDPOINT);
  const previousApiBase = readBoundOriginSecret(SECRET_ENDPOINT_API_ORIGIN, DEFAULT_DITTO_API_ORIGIN);
  const safeNewKeyId = key.id ? assertSafePathSegment(key.id, "endpoint key ID") : undefined;
  try {
    const toSet: Record<string, string> = {
      [SECRET_ENDPOINT_KEY]: key.key,
      [SECRET_ENDPOINT]: JSON.stringify(endpoint),
      [SECRET_ENDPOINT_API_ORIGIN]: issuingApiBase,
      [SECRET_ENDPOINT_ROUTER_ORIGIN]: targetRouterBase,
    };
    if (safeNewKeyId) toSet[SECRET_ENDPOINT_KEY_ID] = safeNewKeyId;
    updateSecrets({
      set: toSet,
      del: safeNewKeyId ? [] : [SECRET_ENDPOINT_KEY_ID],
    });
  } catch (error) {
    // Atomic commit failed before replacing the previous credential; revoke the newly minted key.
    if (safeNewKeyId) {
      try {
        await api(`/api/v5/inference/endpoints/${encodeURIComponent(safeEndpointId)}/keys/${encodeURIComponent(safeNewKeyId)}`, { method: "DELETE", session });
      } catch (revokeError: unknown) {
        console.warn("[omnisynth] could not revoke an endpoint key that failed to store:", errorMessage(revokeError));
      }
    }
    throw error;
  }
  if (previousKeyId && previousEndpointRaw && previousApiBase !== null && previousApiBase === issuingApiBase) {
    try {
      const previousEndpoint = JSON.parse(previousEndpointRaw) as DittoEndpoint;
      const safePrevEndpointId = assertSafePathSegment(previousEndpoint.id, "endpoint ID");
      const safePrevKeyId = assertSafePathSegment(previousKeyId, "endpoint key ID");
      // The session captured for the mint: the previous key belongs to that account and host.
      await api(`/api/v5/inference/endpoints/${encodeURIComponent(safePrevEndpointId)}/keys/${encodeURIComponent(safePrevKeyId)}`, { method: "DELETE", session });
    } catch (error) {
      console.warn("[omnisynth] could not revoke the previous endpoint key:", errorMessage(error));
    }
  }
}

/** Reuses an existing private omnisynth-* endpoint (passthrough, recording off) when present, otherwise creates one; always mints a fresh key for this install. */
export async function createEndpoint(model = DEFAULT_ENDPOINT_MODEL): Promise<DittoEndpoint> {
  const generation = loginGeneration;
  const session = readDittoSession();
  const issuingApiBase = session.apiBaseUrl ?? dittoApiBase();
  const targetRouterBase = dittoRouterBase();
  assertMatchingDittoOrigins(issuingApiBase, targetRouterBase);
  const owned =
    !session.endpointApiOriginUnreadable &&
    (session.endpointApiOrigin ?? DEFAULT_DITTO_API_ORIGIN) === issuingApiBase
      ? session.endpoint
      : undefined;
  const records = await fetchEndpointRecords(session);
  if (generation !== loginGeneration) throw new Error("signed out while provisioning endpoint");
  const matched = selectPrivateOmnisynthEndpoint(records, model, owned);
  let endpoint: DittoEndpoint | undefined = matched ? { id: matched.id, slug: matched.slug, name: matched.name, model: matched.model } : undefined;
  if (!endpoint) {
    const created = await api<EndpointRecord | { endpoint: EndpointRecord }>("/api/v5/inference/endpoints", {
      method: "POST",
      session,
      body: {
        name: "OmniSynth",
        slug: `${ENDPOINT_SLUG_PREFIX}-${Math.random().toString(36).slice(2, 6)}`,
        model,
        systemPrompt: "",
        // The app sends its own system prompt and tools; keep the endpoint a plain gateway.
        modelMode: "passthrough",
        streamGranularity: "final",
        routingMode: "balanced",
        recallEnabled: false,
        recordEnabled: false,
        memoryDepth: 0,
        tools: [],
        maxToolRounds: 0,
        contextCompaction: "off",
      },
    });
    if (generation !== loginGeneration) throw new Error("signed out while provisioning endpoint");
    const rec = "endpoint" in created ? created.endpoint : created;
    endpoint = { id: rec.id, slug: rec.slug, name: rec.name, model: rec.model };
  }
  await mintKey(endpoint, session, generation);
  return endpoint;
}

export async function useEndpoint(id: string): Promise<DittoEndpoint> {
  const generation = loginGeneration;
  const session = readDittoSession();
  const issuingApiBase = session.apiBaseUrl ?? dittoApiBase();
  const targetRouterBase = dittoRouterBase();
  assertMatchingDittoOrigins(issuingApiBase, targetRouterBase);
  const rec = (await fetchEndpointRecords(session)).find((e) => e.id === id || e.slug === id);
  if (generation !== loginGeneration) throw new Error("signed out while provisioning endpoint");
  if (!rec) throw new Error(`no endpoint "${id}"`);
  const owned =
    !session.endpointApiOriginUnreadable &&
    (session.endpointApiOrigin ?? DEFAULT_DITTO_API_ORIGIN) === issuingApiBase
      ? session.endpoint
      : undefined;
  if (!isPrivateOmnisynthEndpoint(rec, owned)) {
    throw new Error(`endpoint "${rec.slug || rec.id}" cannot be used by OmniSynth: requires passthrough mode with recording disabled`);
  }
  const endpoint: DittoEndpoint = { id: rec.id, slug: rec.slug, name: rec.name, model: rec.model };
  await mintKey(endpoint, session, generation);
  return endpoint;
}
