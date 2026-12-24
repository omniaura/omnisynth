import { DittoProfiles } from "@heyditto/sdk/profiles";
import { fromLink, parseProjectLink, site } from "./project.ts";

export function producerUrl(handle: string) {
  return site + "/@" + DittoProfiles.handle(handle);
}

export type Feature = { title: string; bpm: number; url: string };

export async function producer(input: string) {
  const profile = await DittoProfiles.get(input);
  if (!profile) return null;
  const links = new Map<string, string>();
  for (const { url } of profile.links) {
    try {
      const parsed = parseProjectLink(url);
      if (parsed.kind === "edition") links.set(parsed.id, parsed.url);
      if (links.size === 6) break;
    } catch { /* Other links stay on the Ditto profile. */ }
  }
  // Never run a project's code or trust a title/credit typed into a URL.
  const items = await Promise.all([...links.values()].map(async (url): Promise<Feature | null> => {
    try {
      let credit: {handle:string; url:string; title?:string} | undefined;
      const project = await fromLink(url, item => { credit = item; });
      if (!credit?.title || DittoProfiles.handle(credit.handle) !== profile.handle) return null;
      return { title:credit.title, bpm:project.bpm, url:credit.url };
    } catch { return null; }
  }));
  const tracks = items.filter((item): item is Feature => item !== null);
  return { handle:profile.handle, bio:profile.bio, url:producerUrl(profile.handle),
    ditto:DittoProfiles.url(profile.handle), tracks, unavailable:items.length - tracks.length };
}
