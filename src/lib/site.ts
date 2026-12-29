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

/** The same address in the studio, or null where there is no studio to open. */
export function studioLink(link: string | URL): string | null {
  if (!studioLinks) return null;
  const { pathname, hash } = new URL(link, STUDIO_ORIGIN);
  return STUDIO_ORIGIN + pathname + hash;
}
