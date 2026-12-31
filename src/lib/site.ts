/**
 * The same web build runs on two addresses. Shared songs open on one, for
 * anyone. The studio is the other: it needs a Ditto sign-in, and nothing else
 * runs on its origin, because that is where the account's tokens are.
 */
export const STUDIO_ORIGIN = "https://app.omnisynth.music";

/** Any browser build, as opposed to the desktop app. */
export const webBuild = import.meta.env?.MODE === "web";
/** The signed-in studio in a browser. */
export const studio = webBuild && location.origin === STUDIO_ORIGIN;
/** The public pages for shared songs, which keep nothing between visits. */
export const player = webBuild && !studio;
/** Set when building the public pages once the studio is up, so no link leads nowhere before that. */
const studioLinks = player && import.meta.env.VITE_WEB_STUDIO === "on";

/** Where the studio keeps which Ditto file a song is. Followed by the song's id. */
export const fileKey = "omnisynth.file.";

let studioStorageGate: () => boolean = () => true;
let studioTakesOwnerProvider: (() => string | null) | null = null;
const studioLeaveListeners = new Set<() => void>();
const studioClearListeners = new Set<() => void>();
const studioEnterListeners = new Set<() => void>();

/** Register the browser-studio account ownership gate for `omnisynth.*` browser storage writes. */
export function setStudioStorageGate(gate: () => boolean): void {
  studioStorageGate = gate;
}

/**
 * Register the active browser-studio account ID provider for scoping recorded voice takes in
 * `omnisynth-takes` IndexedDB so one Ditto account cannot read another account's local takes.
 * Pass `null` to reset to unscoped desktop mode (used in unit tests).
 */
export function setStudioTakesOwner(provider: (() => string | null) | null): void {
  studioTakesOwnerProvider = provider;
}

/** True when voice take reads/writes must be scoped to an authenticated Browser Studio account. */
export const isStudioTakesScoped = (): boolean => studio || studioTakesOwnerProvider !== null;

/** Active Browser Studio account ID for scoping voice takes, or `null` when signed out / unscoped. */
export const currentStudioTakesOwner = (): string | null => {
  const id = studioTakesOwnerProvider?.() ?? null;
  return typeof id === "string" && id.trim() ? id.trim() : null;
};

/** Subscribe to browser-studio sign-out or cross-tab account eviction so local persistence stops immediately. */
export function onStudioLeave(listener: () => void): () => void {
  studioLeaveListeners.add(listener);
  return () => { studioLeaveListeners.delete(listener); };
}

/** Notify local persistence hooks that this browser-studio tab has signed out or lost ownership. */
export function notifyStudioLeave(): void {
  for (const listener of [...studioLeaveListeners]) {
    try { listener(); } catch { /* ignore listener failure during leave */ }
  }
}

/** Subscribe to irreversible browser-studio sign-out or cross-tab eviction so in-memory sensitive state is cleared. */
export function onStudioClear(listener: () => void): () => void {
  studioClearListeners.add(listener);
  return () => { studioClearListeners.delete(listener); };
}

/** Notify hooks to purge in-memory user data after permanent sign-out or cross-tab eviction. */
export function notifyStudioClear(): void {
  for (const listener of [...studioClearListeners]) {
    try { listener(); } catch { /* ignore listener failure during clear */ }
  }
}

/** Subscribe to browser-studio session restoration so reversible persistence hooks can re-arm. */
export function onStudioEnter(listener: () => void): () => void {
  studioEnterListeners.add(listener);
  return () => { studioEnterListeners.delete(listener); };
}

/** Notify local persistence hooks that this browser-studio tab has an active session again. */
export function notifyStudioEnter(): void {
  for (const listener of [...studioEnterListeners]) {
    try { listener(); } catch { /* ignore listener failure during enter */ }
  }
}

/** True when this page is allowed to write `omnisynth.*` keys to localStorage. */
export const mayPersistLocal = (): boolean => !player && studioStorageGate();

/** The same address in the studio, or null where there is no studio to open. */
export function studioLink(link: string | URL): string | null {
  if (!studioLinks) return null;
  const { pathname, hash } = new URL(link, STUDIO_ORIGIN);
  return STUDIO_ORIGIN + pathname + hash;
}
