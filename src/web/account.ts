import { createSignal } from "solid-js";
import { DittoProfiles } from "@heyditto/sdk/profiles";
import { readBoundedResponseJson } from "../../shared/http";
import { STUDIO_ORIGIN, notifyStudioClear, notifyStudioEnter, notifyStudioLeave, setStudioStorageGate, studio } from "../lib/site";

/**
 * Sign in with Ditto for the browser studio: a public client with PKCE.
 *
 * Tokens stay in this tab's session storage, so a reload keeps them and closing
 * the tab forgets them. The frames that run song code have an origin of their
 * own and cannot read it.
 */

const API = "https://api.heyditto.ai";
const CLIENT = "omnisynth-15ab81";
const CALLBACK = STUDIO_ORIGIN + "/callback";
const SPEND = "credits:spend";
const SCOPES = ["openid", "profile", "artifacts:app", SPEND, "offline_access"];
const NEEDED = "artifacts:app";
const pendingKey = "omnisynth.signin";
const sessionKey = "omnisynth.account";
/** Whose projects and chats this browser holds. */
export const ownerKey = "omnisynth.owner";
/** Cross-tab wipe lock set synchronously before async IndexedDB cleanup begins. */
export const wipingKey = "omnisynth.wiping";
const channelName = "omnisynth.account";
const EARLY_MS = 60_000;

export interface Session { token: string; refresh?: string; expires: number; scope: string; id: string; handle: string | null }
interface Pending { state: string; verifier: string; at: number; back: string }
type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
type BroadcastMessage = { type: "signout" } | { type: "owner"; owner: string } | { type: "pause" } | { type: "resume" };
interface BroadcastChannelLike {
  postMessage(message: BroadcastMessage): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  close(): void;
}
interface StorageEventTargetLike {
  addEventListener(type: "storage", listener: (event: { key: string | null; newValue: string | null }) => void): void;
  removeEventListener(type: "storage", listener: (event: { key: string | null; newValue: string | null }) => void): void;
}
interface PageShowEventTargetLike {
  addEventListener(type: "pageshow", listener: (event: { persisted?: boolean }) => void): void;
  removeEventListener(type: "pageshow", listener: (event: { persisted?: boolean }) => void): void;
}

export class DittoError extends Error {
  constructor(readonly status: number, message = `Ditto request failed (${status})`) { super(message); }
}

/** Validate a persisted session record before trusting any of its fields. */
export function parseStoredSession(raw: unknown): Session | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (
    typeof value.token !== "string" || !/^[!-~]+$/.test(value.token) ||
    typeof value.expires !== "number" || !Number.isFinite(value.expires) ||
    typeof value.scope !== "string" || !value.scope.split(" ").includes(NEEDED) ||
    typeof value.id !== "string" || !value.id ||
    (value.handle !== null && typeof value.handle !== "string") ||
    (value.refresh !== undefined && (typeof value.refresh !== "string" || !value.refresh))
  ) {
    return null;
  }
  return {
    token: value.token,
    ...(value.refresh !== undefined ? { refresh: value.refresh } : {}),
    expires: value.expires,
    scope: value.scope,
    id: value.id,
    handle: value.handle,
  };
}

function readJson<T>(storage: Pick<Storage, "getItem"> | null, key: string): T | null {
  if (!storage) return null;
  try { return JSON.parse(storage.getItem(key) ?? "null") as T | null; } catch { return null; }
}

function storageKeys(storage: StorageLike | null): string[] {
  if (!storage) return [];
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key !== null) keys.push(key);
  }
  return keys;
}

/** True if browser storage holds any `omnisynth.*` entries from an earlier session. */
export function hasStoredWork(storage: StorageLike | null): boolean {
  try {
    return storageKeys(storage).some((key) => key.startsWith("omnisynth."));
  } catch {
    return false;
  }
}

/**
 * Remove all `omnisynth.*` keys from localStorage, explicitly removing `omnisynth.owner`
 * LAST so an interrupted cleanup still identifies leftover data as belonging to a prior account
 * and the cross-tab `storage` event fires only after all other keys are gone.
 */
export function clearStoredWork(storage: StorageLike | null): void {
  if (!storage) return;
  const hadWiping = storage.getItem(wipingKey) !== null;
  const keys = storageKeys(storage).filter((key) => key.startsWith("omnisynth.") && key !== ownerKey && key !== wipingKey);
  for (const key of keys) storage.removeItem(key);
  storage.removeItem(ownerKey);
  if (hadWiping) storage.removeItem(wipingKey);
}

/** Only a path on this site, so a stored value can never send someone elsewhere. */
export const safeBack = (back: unknown): string => {
  if (typeof back !== "string" || /[\x00-\x1f\x7f]/.test(back) || !/^\/(?![/\\])/.test(back)) return "/";
  try {
    const url = new URL(back, STUDIO_ORIGIN);
    if (url.origin !== STUDIO_ORIGIN || !url.pathname.startsWith("/") || url.pathname.startsWith("/callback")) return "/";
    return url.pathname + url.search + url.hash;
  } catch {
    return "/";
  }
};

const MAX_AUTH_RESPONSE_BYTES = 64 * 1024;

async function readAuthObject(response: Response): Promise<Record<string, unknown>> {
  const parsed = await readBoundedResponseJson(response, MAX_AUTH_RESPONSE_BYTES);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Unexpected answer from Ditto.");
  }
  return parsed as Record<string, unknown>;
}

export function buildAuthHeaders(initHeaders: HeadersInit | undefined, token: string): Headers {
  const headers = new Headers(initHeaders);
  headers.set("Authorization", "Bearer " + token);
  return headers;
}

const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));

const AWAY = "Ditto can’t be reached right now. Try again shortly.";
/** Ditto said no, as opposed to being down or busy. */
export const refused = (error: unknown) => error instanceof DittoError && error.status < 500 && error.status !== 429;

/** The only addresses that may see the account's token. */
const DITTO = new Set([API, "https://router.heyditto.ai"]);

function deleteIndexedDb(name: string, errorText: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const failed = () => reject(new Error(errorText));
    // Every open connection closes when it is asked to. One that does not must not pass for done.
    const late = setTimeout(failed, 5000);
    let gone: IDBOpenDBRequest;
    try {
      gone = indexedDB.deleteDatabase(name);
    } catch {
      clearTimeout(late);
      failed();
      return;
    }
    gone.onsuccess = () => { clearTimeout(late); resolve(); };
    gone.onerror = () => { clearTimeout(late); failed(); };
  });
}

function deleteConversationDb(): Promise<void> {
  return deleteIndexedDb("omnisynth-conversation", "The chats in this browser could not be removed. Close other OmniSynth tabs and try again.");
}

function deleteUnfinishedDb(): Promise<void> {
  return deleteIndexedDb("omnisynth-unfinished", "Unfinished recording drafts in this browser could not be removed. Close other OmniSynth tabs and try again.");
}

export interface AccountRuntimeDeps {
  isStudio: boolean;
  localStorage: StorageLike | null;
  sessionStorage: StorageLike | null;
  deleteChats?: () => Promise<void>;
  deleteUnfinished?: () => Promise<void>;
  fetch?: typeof fetch;
  storageEvents?: StorageEventTargetLike | null;
  pageShowEvents?: PageShowEventTargetLike | null;
  createChannel?: () => BroadcastChannelLike | null;
  initialAnswer?: { params: URLSearchParams; pending: Pending | null } | null;
  navigate?: (url: string) => void;
  reload?: () => void;
  onEnter?: () => void;
  onPause?: () => void;
  onLeave?: () => void;
  /** Maximum time a sibling tab stays paused waiting for another tab's sign-out cleanup before recovering. */
  pauseTimeoutMs?: number;
}

const DEFAULT_PAUSE_TIMEOUT_MS = 15_000;

export function createAccountRuntime(deps: AccountRuntimeDeps) {
  let answer = deps.initialAnswer ?? null;
  const doFetch = (): typeof fetch => deps.fetch ?? globalThis.fetch;
  const pauseTimeoutMs = Math.max(10, deps.pauseTimeoutMs ?? DEFAULT_PAUSE_TIMEOUT_MS);

  const readOwner = (): string | null => {
    try { return deps.localStorage?.getItem(ownerKey) ?? null; } catch { return null; }
  };
  const readWipingUntil = (): number | "switch" | null => {
    try {
      const raw = deps.localStorage?.getItem(wipingKey);
      if (raw === null || raw === undefined) return null;
      if (raw === "switch" || raw.startsWith("switch:")) return "switch";
      const until = Number(raw);
      return Number.isFinite(until) ? until : "switch";
    } catch {
      return null;
    }
  };
  const isWiping = (): boolean => {
    const state = readWipingUntil();
    if (state === null) return false;
    return state === "switch" || state > Date.now();
  };

  const storedSession = deps.isStudio ? parseStoredSession(readJson<unknown>(deps.sessionStorage, sessionKey)) : null;
  const initialSession = storedSession && (!deps.isStudio || (readOwner() === storedSession.id && !isWiping())) ? storedSession : null;
  if (deps.isStudio && storedSession && !initialSession) {
    try { deps.sessionStorage?.removeItem(sessionKey); } catch { /* ignore */ }
  }
  const [session, writeSession] = createSignal<Session | null>(initialSession);
  /** Which account this tab belongs to (survives token expiry while working; cleared on sign-out or eviction). */
  let tabOwner: string | null = initialSession?.id ?? null;
  /** True while an OAuth callback `arrive()` is awaiting network or cleanup work. */
  let arriving = false;
  let arrivingOwner: string | null = null;
  let arrivingAborted = false;
  /** True once a session ended by itself, while someone may still be working. */
  const [ended, setEnded] = createSignal(false);
  /** True while signOut() is clearing local data or after this tab signed out / lost ownership. */
  let persistencePaused = false;
  let localSignOutActive = false;
  let signOutAborted = false;
  let persistenceStopped = false;
  let disposed = false;
  let signingOut: Promise<void> | undefined;

  const account = { session, ended, canSpend: () => session()?.scope.split(" ").includes(SPEND) ?? false };

  function keep(next: Session | null) {
    if (next) deps.sessionStorage?.setItem(sessionKey, JSON.stringify(next));
    else deps.sessionStorage?.removeItem(sessionKey);
    writeSession(next);
  }

  const ownsBrowser = (id: string | null): boolean => !deps.isStudio || (id !== null && readOwner() === id && !isWiping());

  function canPersist(): boolean {
    if (!deps.isStudio) return true;
    if (persistencePaused || persistenceStopped) return false;
    return ownsBrowser(tabOwner);
  }

  let channel: BroadcastChannelLike | null = null;
  let pauseTimer: ReturnType<typeof setTimeout> | undefined;
  let signOutHeartbeat: ReturnType<typeof setInterval> | undefined;
  function clearPauseTimer(): void {
    if (pauseTimer !== undefined) {
      clearTimeout(pauseTimer);
      pauseTimer = undefined;
    }
  }
  function clearSignOutHeartbeat(): void {
    if (signOutHeartbeat !== undefined) {
      clearInterval(signOutHeartbeat);
      signOutHeartbeat = undefined;
    }
  }
  function schedulePauseRecovery(delayMs = pauseTimeoutMs): void {
    clearPauseTimer();
    pauseTimer = setTimeout(() => {
      pauseTimer = undefined;
      if (disposed || persistenceStopped || localSignOutActive) return;
      const wiping = readWipingUntil();
      if (wiping === "switch") return;
      if (wiping !== null && wiping > Date.now()) {
        schedulePauseRecovery(Math.min(pauseTimeoutMs, Math.max(1, wiping - Date.now())));
        return;
      }
      const wasPaused = persistencePaused;
      persistencePaused = false;
      if (wasPaused && ownsBrowser(tabOwner)) deps.onEnter?.();
    }, delayMs);
  }
  function pauseForWipe(): void {
    if (persistenceStopped || localSignOutActive) return;
    const wasPaused = persistencePaused;
    persistencePaused = true;
    if (arriving) arrivingAborted = true;
    if (!wasPaused) deps.onPause?.();
    schedulePauseRecovery();
  }
  function resumeFromWipe(): void {
    clearPauseTimer();
    if (persistenceStopped || localSignOutActive) return;
    const wasPaused = persistencePaused;
    persistencePaused = false;
    if (wasPaused && ownsBrowser(tabOwner)) deps.onEnter?.();
  }
  function notifyOtherTabs(message: BroadcastMessage): void {
    try { channel?.postMessage(message); } catch { /* channel unavailable or closed */ }
  }

  function disarmTab(): void {
    clearPauseTimer();
    clearSignOutHeartbeat();
    localSignOutActive = false;
    persistenceStopped = true;
    persistencePaused = false;
    tabOwner = null;
    keep(null);
    setEnded(false);
    deps.onLeave?.();
  }

  function evictTab(): void {
    if (persistenceStopped) return;
    disarmTab();
    deps.navigate?.("/");
  }

  const onStorage = (event: { key: string | null; newValue: string | null }) => {
    if (event.key === wipingKey) {
      if (event.newValue !== null) {
        if (event.newValue === "switch" || event.newValue.startsWith("switch:")) {
          if (localSignOutActive) {
            signOutAborted = true;
            if (tabOwner !== null) evictTab();
            else persistenceStopped = true;
          } else if (arriving && event.newValue !== (arrivingOwner ? `switch:${arrivingOwner}` : "switch")) {
            arrivingAborted = true;
            persistenceStopped = true;
          }
          return;
        }
        if (tabOwner !== null || arriving) pauseForWipe();
      } else {
        resumeFromWipe();
      }
      return;
    }
    if (tabOwner === null && !arriving && !localSignOutActive) return;
    const expectedOwner = tabOwner ?? arrivingOwner;
    // `localStorage.clear()` fires key === null; owner removal/switch fires key === ownerKey.
    if (event.key === null || (event.key === ownerKey && (expectedOwner === null || event.newValue !== expectedOwner))) {
      if (localSignOutActive) signOutAborted = true;
      if (tabOwner !== null) {
        evictTab();
      } else {
        arrivingAborted = true;
        persistenceStopped = true;
      }
    }
  };
  const onChannelMessage = (event: { data: unknown }) => {
    const data = event.data as { type?: unknown; owner?: unknown } | null;
    if (data?.type === "pause") {
      pauseForWipe();
      return;
    }
    if (data?.type === "resume") {
      resumeFromWipe();
      return;
    }
    if (tabOwner === null && !arriving && !localSignOutActive) return;
    const expectedOwner = tabOwner ?? arrivingOwner;
    if (data?.type === "signout" || (data?.type === "owner" && (expectedOwner === null || data.owner !== expectedOwner))) {
      if (localSignOutActive) signOutAborted = true;
      if (tabOwner !== null) {
        evictTab();
      } else {
        arrivingAborted = true;
        persistenceStopped = true;
      }
    }
  };

  const onPageShow = (event: { persisted?: boolean }) => {
    if (!event?.persisted) return;
    if (
      persistenceStopped
      || (!persistencePaused && !ownsBrowser(tabOwner))
      || (persistencePaused && (tabOwner === null || readOwner() !== tabOwner))
    ) {
      disarmTab();
      deps.navigate?.("/");
    }
  };

  if (deps.isStudio) {
    deps.storageEvents?.addEventListener("storage", onStorage);
    deps.pageShowEvents?.addEventListener("pageshow", onPageShow);
    try {
      channel = deps.createChannel?.() ?? null;
      channel?.addEventListener("message", onChannelMessage);
    } catch {
      channel = null;
    }
  }

  async function signIn(back = typeof location !== "undefined" ? location.pathname + location.hash : "/"): Promise<void> {
    const state = random(), verifier = random();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const pending: Pending = { state, verifier, at: Date.now(), back: safeBack(back) };
    deps.sessionStorage?.setItem(pendingKey, JSON.stringify(pending));
    const url = new URL("/authorize", API);
    url.search = new URLSearchParams({
      client_id: CLIENT, redirect_uri: CALLBACK, response_type: "code", scope: SCOPES.join(" "), state,
      code_challenge_method: "S256", code_challenge: encode(new Uint8Array(digest)),
    }).toString();
    location.assign(url);
  }

  /** A renewal may leave the scope out, which means it is still `had`. */
  async function tokens(body: Record<string, string>, had?: string): Promise<Pick<Session, "token" | "refresh" | "expires" | "scope">> {
    const response = await doFetch()(API + "/token", {
      method: "POST", body: new URLSearchParams({ client_id: CLIENT, ...body }),
      credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new DittoError(response.status);
    const grant: Record<string, unknown> = { ...(had === undefined ? {} : { scope: had }), ...(await readAuthObject(response)) };
    if (typeof grant.access_token !== "string" || !/^[!-~]+$/.test(grant.access_token) || !/^bearer$/i.test(String(grant.token_type)) ||
        typeof grant.expires_in !== "number" || !Number.isFinite(grant.expires_in) || !(grant.expires_in > 0) || typeof grant.scope !== "string") throw new Error("Unexpected answer from Ditto.");
    if (!grant.scope.split(" ").includes(NEEDED)) throw new Error("OmniSynth needs permission to keep your songs in Ditto. Sign in again and allow it.");
    return {
      token: grant.access_token, expires: Date.now() + grant.expires_in * 1000, scope: grant.scope,
      ...(typeof grant.refresh_token === "string" && grant.refresh_token ? { refresh: grant.refresh_token } : {}),
    };
  }

  /** Remove songs, chats, unfinished recording drafts and settings kept in this browser. Finished voice takes stay: they exist nowhere else. */
  async function forgetWork(shouldContinue?: () => boolean): Promise<boolean> {
    await (deps.deleteChats ?? deleteConversationDb)();
    if (shouldContinue && !shouldContinue()) return false;
    const clearUnfinished = deps.deleteUnfinished ?? deleteUnfinishedDb;
    await clearUnfinished();
    if (shouldContinue && !shouldContinue()) return false;
    // Last, because this is also how the next sign-in knows whose work was here.
    clearStoredWork(deps.localStorage);
    return true;
  }

  /** Finish a sign-in that just returned to this page. Resolves to whether someone is signed in. */
  async function arrive(): Promise<boolean> {
    const { params, pending } = answer ?? {};
    answer = null;
    if (!params) {
      const current = session();
      if (!current) return false;
      if (deps.isStudio && !ownsBrowser(current.id)) {
        tabOwner = null;
        keep(null);
        return false;
      }
      tabOwner = current.id;
      persistencePaused = false;
      persistenceStopped = false;
      deps.onEnter?.();
      return true;
    }
    if (params.has("error")) {
      const current = session();
      if (deps.isStudio && current && !ownsBrowser(current.id)) {
        tabOwner = null;
        keep(null);
      }
      throw new Error(params.get("error") === "access_denied" ? "Sign-in was cancelled." : "Ditto could not sign you in. Try again.");
    }
    const code = params.get("code"), age = Date.now() - (pending?.at ?? 0);
    if (!pending || !code || params.getAll("code").length !== 1 || params.getAll("state").length !== 1 || params.get("state") !== pending.state ||
        (params.has("iss") && (params.getAll("iss").length !== 1 || params.get("iss") !== API)) || age < 0 || age > 600_000) {
      const current = session();
      if (deps.isStudio && current && !ownsBrowser(current.id)) {
        tabOwner = null;
        keep(null);
      }
      throw new Error("That sign-in expired. Try again.");
    }
    arriving = true;
    arrivingOwner = null;
    arrivingAborted = persistencePaused;
    let switchStarted = false;
    try {
      const grant = await tokens({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, code_verifier: pending.verifier })
        .catch((error) => { throw refused(error) ? new Error("That sign-in expired. Try again.") : error instanceof DittoError ? new Error(AWAY) : error; });
      if (persistenceStopped || persistencePaused || arrivingAborted) {
        tabOwner = null;
        keep(null);
        return false;
      }
      const response = await doFetch()(API + "/userinfo", {
        headers: { Authorization: "Bearer " + grant.token }, credentials: "omit", redirect: "error", cache: "no-store",
        referrerPolicy: "no-referrer", signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new DittoError(response.status);
      const claims = await readAuthObject(response) as { sub?: unknown };
      if (typeof claims.sub !== "string" || !claims.sub) throw new Error("Unexpected answer from Ditto.");
      arrivingOwner = claims.sub;
      // A cross-tab sign-out, pause, or account switch may have occurred while /token or /userinfo was pending.
      if (persistenceStopped || persistencePaused || arrivingAborted) {
        tabOwner = null;
        keep(null);
        return false;
      }
      const owner = readOwner();
      const wiping = isWiping();
      const hadWork = owner !== null || hasStoredWork(deps.localStorage);
      const needsWipe = owner !== claims.sub || wiping;
      // Nobody is signed in until the last person's work is gone.
      if (needsWipe) {
        // Synchronously invalidate `omnisynth.owner` and set `omnisynth.wiping` BEFORE deleting
        // IndexedDB/localStorage so sibling tabs (even without BroadcastChannel) and newly booted
        // or reloaded tabs carrying the prior account's sessionStorage are evicted immediately and
        // cannot recreate `omnisynth-conversation` while async cleanup runs.
        switchStarted = true;
        try {
          deps.localStorage?.setItem(ownerKey, "");
          deps.localStorage?.setItem(wipingKey, `switch:${claims.sub}`);
        } catch { /* ignore */ }
        notifyOtherTabs({ type: "owner", owner: claims.sub });
        const wiped = await forgetWork(() => !persistenceStopped && !persistencePaused && !arrivingAborted);
        // Do not restore ownership if sign-out, pause, or another account switch happened during cleanup.
        if (!wiped || persistenceStopped || persistencePaused || arrivingAborted) {
          tabOwner = null;
          keep(null);
          return false;
        }
        deps.localStorage?.setItem(ownerKey, claims.sub);
        notifyOtherTabs({ type: "owner", owner: claims.sub });
      }
      if (persistenceStopped || persistencePaused || arrivingAborted) {
        tabOwner = null;
        keep(null);
        return false;
      }
      tabOwner = claims.sub;
      persistencePaused = false;
      persistenceStopped = false;
      setEnded(false);
      keep({ ...grant, id: claims.sub, handle: DittoProfiles.fromUserInfo(claims) });
      deps.onEnter?.();
      // If any prior account's work was present in storage (even if `omnisynth.owner` was missing),
      // reload into a clean browsing context so nothing hydrated earlier can survive in memory.
      if (needsWipe && hadWork && deps.reload) {
        deps.reload();
        await new Promise(() => {});
      }
      return true;
    } catch (error) {
      const current = session();
      if (switchStarted || (deps.isStudio && current && !ownsBrowser(current.id))) {
        tabOwner = null;
        keep(null);
        setEnded(false);
      }
      throw error;
    } finally {
      arriving = false;
      arrivingOwner = null;
      arrivingAborted = false;
    }
  }

  let refreshing: Promise<Session | null> | undefined;
  /** Trade the refresh token once, however many requests are waiting. A failed network keeps the session. */
  function renew(old: Session): Promise<Session | null> {
    return refreshing ??= (async () => {
      if (!old.refresh || (deps.isStudio && (persistencePaused || persistenceStopped || !ownsBrowser(old.id)))) return null;
      try {
        const next = { ...old, ...await tokens({ grant_type: "refresh_token", refresh_token: old.refresh }, old.scope) };
        if (session() !== old || (deps.isStudio && (persistencePaused || persistenceStopped || !ownsBrowser(old.id)))) return null;
        keep(next);
        return next;
      } catch (error) {
        if (refused(error)) return null;
        throw new Error(AWAY);
      }
    })().finally(() => { refreshing = undefined; });
  }

  function end(old: Session) {
    if (session() !== old) return;
    keep(null);
    setEnded(true);
  }

  /** Call Ditto as the signed-in person. Any status but 401 is the caller's to handle. */
  async function request(url: string, init: RequestInit = {}, onToken?: (token: string) => void): Promise<Response> {
    if (!DITTO.has(new URL(url).origin)) throw new Error("Only Ditto may be called with this account.");
    if (deps.isStudio && (persistencePaused || persistenceStopped)) {
      throw new DittoError(401, "Your Ditto sign-in has ended. Sign in again to go on.");
    }
    let now = session();
    if (deps.isStudio && now && !ownsBrowser(now.id)) {
      evictTab();
      throw new DittoError(401, "Your Ditto sign-in has ended. Sign in again to go on.");
    }
    // Without a refresh token there is nothing to trade, so this one is used until Ditto refuses it.
    if (now?.refresh && now.expires - Date.now() < EARLY_MS) {
      const next = await renew(now);
      if (deps.isStudio && (persistencePaused || persistenceStopped)) {
        throw new DittoError(401, "Your Ditto sign-in has ended. Sign in again to go on.");
      }
      if (deps.isStudio && !ownsBrowser(now.id)) {
        evictTab();
        throw new DittoError(401, "Your Ditto sign-in has ended. Sign in again to go on.");
      }
      if (!next) end(now);
      now = next;
    }
    const send = (token: string) => {
      if (typeof onToken === "function") onToken(token);
      return doFetch()(url, {
        ...init, headers: buildAuthHeaders(init.headers, token),
        credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      });
    };
    if (now) {
      if (deps.isStudio && (persistencePaused || persistenceStopped)) {
        throw new DittoError(401, "Your Ditto sign-in has ended. Sign in again to go on.");
      }
      if (deps.isStudio && !ownsBrowser(now.id)) {
        evictTab();
        throw new DittoError(401, "Your Ditto sign-in has ended. Sign in again to go on.");
      }
      const response = await send(now.token);
      if (response.status !== 401) return response;
      const next = session() === now ? await renew(now) : session();
      if (deps.isStudio && (persistencePaused || persistenceStopped)) {
        throw new DittoError(401, "Your Ditto sign-in has ended. Sign in again to go on.");
      }
      if (next) {
        if (deps.isStudio && !ownsBrowser(next.id)) {
          evictTab();
          throw new DittoError(401, "Your Ditto sign-in has ended. Sign in again to go on.");
        }
        const again = await send(next.token);
        if (again.status !== 401) return again;
        end(next);
      } else if (deps.isStudio && !ownsBrowser(now.id)) {
        evictTab();
      } else end(now);
    }
    throw new DittoError(401, "Your Ditto sign-in has ended. Sign in again to go on.");
  }

  async function signOut(): Promise<void> {
    return signingOut ??= (async () => {
      localSignOutActive = true;
      signOutAborted = false;
      clearPauseTimer();
      clearSignOutHeartbeat();
      persistencePaused = true;
      // Set a short-lived wipe lease in localStorage BEFORE tearing down IndexedDB so newly
      // booted/reloaded tabs and tabs without BroadcastChannel immediately see the wipe in progress.
      try {
        deps.localStorage?.setItem(wipingKey, String(Date.now() + pauseTimeoutMs));
      } catch { /* ignore */ }
      // Teardown local and sibling tab persistence (close IDB handles, discard active recordings,
      // cancel Producer runs, disconnect autosave) BEFORE deleting IndexedDB and localStorage.
      deps.onPause?.();
      notifyOtherTabs({ type: "pause" });
      signOutHeartbeat = setInterval(() => {
        if (!signOutAborted && !disposed) {
          try {
            deps.localStorage?.setItem(wipingKey, String(Date.now() + pauseTimeoutMs));
          } catch { /* ignore */ }
          notifyOtherTabs({ type: "pause" });
        }
      }, Math.max(5, Math.floor(pauseTimeoutMs / 3)));
      let wiped = false;
      try {
        wiped = await forgetWork(() => !signOutAborted && !disposed);
      } catch (error) {
        localSignOutActive = false;
        persistencePaused = false;
        if (!signOutAborted && !persistenceStopped && !disposed) {
          try { deps.localStorage?.removeItem(wipingKey); } catch { /* ignore */ }
          notifyOtherTabs({ type: "resume" });
          if (ownsBrowser(tabOwner)) deps.onEnter?.();
        }
        throw error;
      } finally {
        localSignOutActive = false;
        clearSignOutHeartbeat();
      }
      if (!wiped || signOutAborted || disposed) return;
      disarmTab();
      notifyOtherTabs({ type: "signout" });
    })().finally(() => { signingOut = undefined; });
  }

  function dispose(): void {
    disposed = true;
    clearPauseTimer();
    clearSignOutHeartbeat();
    deps.storageEvents?.removeEventListener("storage", onStorage);
    deps.pageShowEvents?.removeEventListener("pageshow", onPageShow);
    channel?.removeEventListener("message", onChannelMessage);
    try { channel?.close(); } catch { /* ignore */ }
    channel = null;
  }

  return { account, signIn, arrive, request, signOut, canPersist, dispose };
}

/**
 * Runs before anything reads the address. It takes the sign-in answer out of
 * the address bar and puts back the song link that was open before.
 */
function takeAnswer(): { params: URLSearchParams; pending: Pending | null } | null {
  if (!studio || location.pathname !== "/callback") return null;
  const params = new URLSearchParams(location.search), pending = readJson<Pending>(sessionStorage, pendingKey);
  sessionStorage.removeItem(pendingKey);
  try {
    history.replaceState(null, "", safeBack(pending?.back));
  } catch {
    history.replaceState(null, "", "/");
  }
  return { params, pending };
}

const runtime = createAccountRuntime({
  isStudio: studio,
  localStorage: typeof localStorage !== "undefined" ? localStorage : null,
  sessionStorage: typeof sessionStorage !== "undefined" ? sessionStorage : null,
  storageEvents: typeof window !== "undefined" ? window : null,
  pageShowEvents: typeof window !== "undefined" ? window : null,
  createChannel: () => typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(channelName) : null,
  initialAnswer: takeAnswer(),
  navigate: (url) => { if (typeof location !== "undefined") location.replace(url); },
  reload: () => { if (typeof location !== "undefined") location.reload(); },
  onEnter: notifyStudioEnter,
  onPause: notifyStudioLeave,
  onLeave: () => {
    notifyStudioLeave();
    notifyStudioClear();
    if (typeof document !== "undefined") {
      document.getElementById("root")?.replaceChildren();
    }
  },
});

setStudioStorageGate(runtime.canPersist);

export const account = runtime.account;
export const signIn = runtime.signIn;
export const arrive = runtime.arrive;
export const request = runtime.request;
export const signOut = runtime.signOut;
