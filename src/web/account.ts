import { createSignal } from "solid-js";
import { DittoProfiles } from "@heyditto/sdk/profiles";
import { readBoundedResponseJson } from "../../shared/http";
import { STUDIO_ORIGIN, studio } from "../lib/site";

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
const ownerKey = "omnisynth.owner";
const EARLY_MS = 60_000;
const MAX_AUTH_RESPONSE_BYTES = 64 * 1024;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

interface Session { token: string; refresh?: string; expires: number; scope: string; id: string; handle: string | null }
interface Pending { state: string; verifier: string; at: number; back: string }

export class DittoError extends Error {
  constructor(readonly status: number, message = `Ditto request failed (${status})`) { super(message); }
}

function read<T>(key: string): T | null {
  try { return JSON.parse(sessionStorage.getItem(key) ?? "null") as T | null; } catch { return null; }
}

/** Only a path on this site, so a stored value can never send someone elsewhere. */
export function safeBack(back: unknown): string {
  if (typeof back !== "string" || CONTROL_CHARS.test(back) || !/^\/(?![/\\])/.test(back)) return "/";
  try {
    const url = new URL(back, STUDIO_ORIGIN);
    if (url.origin !== STUDIO_ORIGIN || !url.pathname.startsWith("/") || url.pathname.startsWith("/callback")) return "/";
    return url.pathname + url.search + url.hash;
  } catch {
    return "/";
  }
}

/**
 * Runs before anything reads the address. It takes the sign-in answer out of
 * the address bar and puts back the song link that was open before.
 */
function takeAnswer(): { params: URLSearchParams; pending: Pending | null } | null {
  if (!studio || location.pathname !== "/callback") return null;
  const params = new URLSearchParams(location.search), pending = read<Pending>(pendingKey);
  sessionStorage.removeItem(pendingKey);
  try { history.replaceState(null, "", safeBack(pending?.back)); }
  catch { history.replaceState(null, "", "/"); }
  return { params, pending };
}
let answer = takeAnswer();

const [session, writeSession] = createSignal<Session | null>(studio ? read<Session>(sessionKey) : null);
/** True once a session ended by itself, while someone may still be working. */
const [ended, setEnded] = createSignal(false);
export const account = { session, ended, canSpend: () => session()?.scope.split(" ").includes(SPEND) ?? false };

function keep(next: Session | null) {
  if (next) sessionStorage.setItem(sessionKey, JSON.stringify(next));
  else sessionStorage.removeItem(sessionKey);
  writeSession(next);
}

const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));

export async function signIn(back = location.pathname + location.hash): Promise<void> {
  const state = random(), verifier = random();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const pending: Pending = { state, verifier, at: Date.now(), back: safeBack(back) };
  sessionStorage.setItem(pendingKey, JSON.stringify(pending));
  const url = new URL("/authorize", API);
  url.search = new URLSearchParams({
    client_id: CLIENT, redirect_uri: CALLBACK, response_type: "code", scope: SCOPES.join(" "), state,
    code_challenge_method: "S256", code_challenge: encode(new Uint8Array(digest)),
  }).toString();
  location.assign(url);
}

/** A renewal may leave the scope out, which means it is still `had`. */
async function tokens(body: Record<string, string>, had?: string): Promise<Pick<Session, "token" | "refresh" | "expires" | "scope">> {
  const response = await fetch(API + "/token", {
    method: "POST", body: new URLSearchParams({ client_id: CLIENT, ...body }),
    credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new DittoError(response.status);
  const parsed = await readBoundedResponseJson<unknown>(response, MAX_AUTH_RESPONSE_BYTES);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Unexpected answer from Ditto.");
  const grant: Record<string, unknown> = { ...(had === undefined ? {} : { scope: had }), ...parsed as Record<string, unknown> };
  if (typeof grant.access_token !== "string" || !/^[!-~]+$/.test(grant.access_token) || !/^bearer$/i.test(String(grant.token_type)) ||
      typeof grant.expires_in !== "number" || !Number.isFinite(grant.expires_in) || !(grant.expires_in > 0) || typeof grant.scope !== "string") throw new Error("Unexpected answer from Ditto.");
  if (!grant.scope.split(" ").includes(NEEDED)) throw new Error("OmniSynth needs permission to keep your songs in Ditto. Sign in again and allow it.");
  return {
    token: grant.access_token, expires: Date.now() + grant.expires_in * 1000, scope: grant.scope,
    ...(typeof grant.refresh_token === "string" && grant.refresh_token ? { refresh: grant.refresh_token } : {}),
  };
}

/** Finish a sign-in that just returned to this page. Resolves to whether someone is signed in. */
export async function arrive(): Promise<boolean> {
  const { params, pending } = answer ?? {};
  answer = null;
  if (!params) return session() !== null;
  if (params.has("error")) throw new Error(params.get("error") === "access_denied" ? "Sign-in was cancelled." : "Ditto could not sign you in. Try again.");
  const code = params.get("code"), age = Date.now() - (pending?.at ?? 0);
  if (!pending || !code || params.getAll("code").length !== 1 || params.getAll("state").length !== 1 || params.get("state") !== pending.state ||
      params.getAll("iss").length > 1 || (params.has("iss") && params.get("iss") !== API) || age < 0 || age > 600_000) throw new Error("That sign-in expired. Try again.");
  const grant = await tokens({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, code_verifier: pending.verifier })
    .catch((error) => { throw refused(error) ? new Error("That sign-in expired. Try again.") : error instanceof DittoError ? new Error(AWAY) : error; });
  const response = await fetch(API + "/userinfo", {
    headers: { Authorization: "Bearer " + grant.token }, credentials: "omit", redirect: "error", cache: "no-store",
    referrerPolicy: "no-referrer", signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new DittoError(response.status);
  const rawClaims = await readBoundedResponseJson<unknown>(response, MAX_AUTH_RESPONSE_BYTES);
  if (!rawClaims || typeof rawClaims !== "object" || Array.isArray(rawClaims)) throw new Error("Unexpected answer from Ditto.");
  const claims = rawClaims as { sub?: unknown };
  if (typeof claims.sub !== "string" || !claims.sub) throw new Error("Unexpected answer from Ditto.");
  const owner = localStorage.getItem(ownerKey);
  // Nobody is signed in until the last person's work is gone.
  if (owner !== claims.sub) {
    await forgetWork();
    localStorage.setItem(ownerKey, claims.sub);
  }
  keep({ ...grant, id: claims.sub, handle: DittoProfiles.fromUserInfo(claims) });
  // The app has already read the last person's settings and draft. Start again without them.
  if (owner !== null && owner !== claims.sub) { location.reload(); await new Promise(() => {}); }
  return true;
}

const AWAY = "Ditto can’t be reached right now. Try again shortly.";
/** Ditto said no, as opposed to being down or busy. */
export const refused = (error: unknown) => error instanceof DittoError && error.status < 500 && error.status !== 429;

let refreshing: Promise<Session | null> | undefined;
/** Trade the refresh token once, however many requests are waiting. A failed network keeps the session. */
function renew(old: Session): Promise<Session | null> {
  return refreshing ??= (async () => {
    if (!old.refresh) return null;
    try {
      const next = { ...old, ...await tokens({ grant_type: "refresh_token", refresh_token: old.refresh }, old.scope) };
      if (session() !== old) return null;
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

/** The only addresses that may see the account's token. */
const DITTO = new Set([API, "https://router.heyditto.ai"]);

export function buildAuthHeaders(initHeaders: HeadersInit | undefined, token: string): Headers {
  const headers = new Headers(initHeaders);
  headers.set("Authorization", "Bearer " + token);
  return headers;
}

/** Call Ditto as the signed-in person. Any status but 401 is the caller's to handle. */
export async function request(url: string, init: RequestInit = {}): Promise<Response> {
  if (!DITTO.has(new URL(url).origin)) throw new Error("Only Ditto may be called with this account.");
  let now = session();
  // Without a refresh token there is nothing to trade, so this one is used until Ditto refuses it.
  if (now?.refresh && now.expires - Date.now() < EARLY_MS) {
    const next = await renew(now);
    if (!next) end(now);
    now = next;
  }
  const send = (token: string) => {
    const headers = buildAuthHeaders(init.headers, token);
    return fetch(url, {
      ...init, headers,
      credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
    });
  };
  if (now) {
    const response = await send(now.token);
    if (response.status !== 401) return response;
    const next = session() === now ? await renew(now) : session();
    if (next) {
      const again = await send(next.token);
      if (again.status !== 401) return again;
      end(next);
    } else end(now);
  }
  throw new DittoError(401, "Your Ditto sign-in has ended. Sign in again to go on.");
}

/** Remove songs, chats and settings kept in this browser. Voice recordings stay: they exist nowhere else. */
async function forgetWork(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const failed = () => reject(new Error("The chats in this browser could not be removed. Close other OmniSynth tabs and try again."));
    // Every open connection closes when it is asked to. One that does not must not pass for done.
    const late = setTimeout(failed, 5000);
    const gone = indexedDB.deleteDatabase("omnisynth-conversation");
    gone.onsuccess = () => { clearTimeout(late); resolve(); };
    gone.onerror = () => { clearTimeout(late); failed(); };
  });
  // Last, because this is also how the next sign-in knows whose work was here.
  for (const key of Object.keys(localStorage)) if (key.startsWith("omnisynth.")) localStorage.removeItem(key);
}

export async function signOut(): Promise<void> {
  keep(null);
  await forgetWork();
}
