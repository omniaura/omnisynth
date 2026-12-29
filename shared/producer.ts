import { DittoProfiles } from "@heyditto/sdk/profiles";
import { z } from "zod";
import { readBoundedResponseJson } from "./http.ts";
import { EDITION_HANDLE_RE, fromLink, maxLink, parseProjectLink, site, type PublicFetchResponse } from "./project.ts";

export const MAX_PROFILE_BYTES = 256 * 1024;
const MAX_PROFILE_BIO_CHARS = 4000;
const MAX_PROFILE_LINKS = 200;

const profileSchema = z.object({
  handle: z.string().regex(EDITION_HANDLE_RE),
  bio: z.string().max(MAX_PROFILE_BIO_CHARS).optional(),
  links: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        url: z
          .string()
          .max(maxLink)
          .refine((raw) => {
            const url = URL.parse(raw);
            return !!url && url.protocol === "https:" && !url.username && !url.password && !raw.includes("\\");
          }),
      }),
    )
    .max(MAX_PROFILE_LINKS),
});

export function producerUrl(handle: string) {
  return site + "/@" + DittoProfiles.handle(handle);
}

export type Feature = { title: string; bpm: number; url: string };

export async function producer(input: string, opts?: { fetchResponse?: PublicFetchResponse }) {
  const expected = DittoProfiles.handle(input);
  const profileUrl = "https://api.heyditto.ai/app-artifacts/v1/profiles/" + expected;
  let rawProfile: unknown;
  if (opts?.fetchResponse) {
    const res = await opts.fetchResponse(profileUrl, {
      maxBytes: MAX_PROFILE_BYTES,
      timeoutMs: 15000,
      label: "Ditto profile",
    });
    if (res.status === 404) return null;
    if (res.status < 200 || res.status >= 300) throw new Error("Ditto profile unavailable (" + res.status + ")");
    rawProfile = JSON.parse(res.text) as unknown;
  } else {
    const response = await fetch(profileUrl, {
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Ditto profile unavailable (" + response.status + ")");
    rawProfile = await readBoundedResponseJson(response, MAX_PROFILE_BYTES);
  }
  const parsedProfile = profileSchema.parse(rawProfile);
  if (DittoProfiles.handle(parsedProfile.handle) !== expected) throw new Error("Unexpected creator");
  const profile = { ...parsedProfile, handle: expected };
  const links = new Map<string, string>();
  for (const { url } of profile.links) {
    try {
      const parsed = parseProjectLink(url);
      if (parsed.kind === "edition") links.set(parsed.id, parsed.url);
      if (links.size === 6) break;
    } catch { /* Other links stay on the Ditto profile. */ }
  }
  // Never run a project's code or trust a title/credit typed into a URL.
  // Fetch featured editions sequentially to bound peak memory across up to 6 16 MB projects.
  const items: Array<Feature | null> = [];
  for (const url of links.values()) {
    try {
      let credit: { handle: string; url: string; title?: string } | undefined;
      const project = await fromLink(url, item => { credit = item; }, opts);
      if (!credit?.title || DittoProfiles.handle(credit.handle) !== profile.handle) {
        items.push(null);
      } else {
        items.push({ title: credit.title, bpm: project.bpm, url: credit.url });
      }
    } catch {
      items.push(null);
    }
  }
  const tracks = items.filter((item): item is Feature => item !== null);
  return {
    handle: profile.handle,
    bio: profile.bio,
    url: producerUrl(profile.handle),
    ditto: DittoProfiles.url(profile.handle),
    tracks,
    unavailable: items.length - tracks.length,
  };
}
