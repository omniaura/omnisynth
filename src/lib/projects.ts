import { editionLink, fromLink, projectLink, sanitizeToneShareProject, type Project } from "../../shared/project";
import type { PageKept, ProjectPage } from "../../shared/ipc";
import { PROJECT } from "../../shared/loops";
import { autosave, contentOf } from "./autosave";
import { importProject, exportProject } from "./songs";
import { mayPersistLocal, studio } from "./site";
import { DEFAULT_VISUALS, store } from "../stores/app";

export const snapshot = () => exportProject(store.songName());
/** Recordings stay on this computer, so a link must not point at sound nobody else has. */
function shareable(opts?: { toneOnly?: boolean }) {
  const { audioTracks: _recorded, ...project } = snapshot();
  return opts?.toneOnly ? sanitizeToneShareProject(project, DEFAULT_VISUALS) : project;
}
export const share = (opts?: { toneOnly?: boolean }) => projectLink(shareable(opts));
async function fingerprint(): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(contentOf(shareable())));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
/** Where this project is published, and whether it has changed since. */
export async function published(): Promise<{ url: string; shareId: string; at: number; changed: boolean } | null> {
  const page = await window.omnisynth?.projects?.page(autosave.id());
  if (!page) return null;
  return { url: editionLink(page.shareId), shareId: page.shareId, at: page.at, changed: page.content !== await fingerprint() };
}

export interface FoundPage { shareId: string; url: string; updatedAt?: string }
export type PublishResult = { url: string; updated: boolean } | { choose: FoundPage[] } | PageKept;
type Listed = { title?: unknown; format?: unknown; shareId?: unknown; handle?: unknown; updatedAt?: unknown };

/** Pages with this song's title that no project here claims: published before OmniSynth kept track, or on another computer. */
async function unclaimed(title: string): Promise<FoundPage[]> {
  const files = window.omnisynth!;
  const claimed = new Set(await files.projects?.pageIds() ?? []);
  const list = await files.artifacts({ action: "list" }) as Listed[] | undefined;
  return (Array.isArray(list) ? list : []).flatMap((item) =>
    item.format === PROJECT && typeof item.shareId === "string" && !claimed.has(item.shareId) && typeof item.handle === "string" &&
      typeof item.title === "string" && item.title.trim().toLowerCase() === title.toLowerCase()
      ? [{ shareId: item.shareId, url: editionLink(item.shareId), ...(typeof item.updatedAt === "string" ? { updatedAt: item.updatedAt } : {}) }] : []);
}

/**
 * Publish the open song. A song that has a page updates it and keeps its link.
 * `to` picks another page, replacing whatever it shows now, or "new" for a new one.
 */
export async function publish(to?: string): Promise<PublishResult> {
  if (!window.omnisynth) throw Error("Publish from desktop OmniSynth with Ditto Files connected.");
  const { artifacts, projects } = window.omnisynth;
  const id = autosave.id(), data = shareable();
  const checkCurrent = () => {
    if (autosave.id() !== id || (studio && !mayPersistLocal())) throw Error("Publication cancelled.");
  };
  checkCurrent();
  const content = await fingerprint();
  checkCurrent();
  const title = (store.songName().trim() || "Untitled").slice(0, 80);
  const page = await projects?.page(id) ?? null;
  checkCurrent();
  let update: { shareId: string; revision?: number } | undefined;
  let link: Pick<ProjectPage, "handle" | "title"> | null = null;
  if (to === undefined && page) {
    update = { shareId: page.shareId, ...(page.revision === undefined ? {} : { revision: page.revision }) };
    link = page;
  } else if (to !== "new") {
    const found = await unclaimed(title);
    checkCurrent();
    if (to === undefined) { if (found.length) return { choose: found }; }
    else if (page?.shareId === to || found.some((item) => item.shareId === to)) {
      update = { shareId: to };
      link = page?.shareId === to ? page : null;
    } else throw Error("That page isn’t one of this song’s. Leave the page out to see which ones it can update.");
  }
  const item = await artifacts({ action: "publish", title, data, ...(update ? { update } : {}) }) as
    { handle?: string; title: string; shareId: string; revision?: number } | PageKept | undefined;
  checkCurrent();
  if (!item) throw Error("Publication cancelled.");
  if ("kept" in item) return item;
  const handle = link?.handle ?? item.handle, name = link?.title ?? item.title;
  if (!handle || !item.shareId) throw Error("Check Ditto Files for the published edition.");
  await projects?.setPage(id, { shareId: item.shareId, handle, title: name, at: Date.now(), content, ...(item.revision === undefined ? {} : { revision: item.revision }) })
    .catch(() => { /* The link still works and stays listed in Ditto Files. */ });
  return { url: editionLink(item.shareId), updated: update !== undefined };
}

/** Publish for a caller without a window: every choice becomes an argument for the next call. */
export async function publishTool(page?: string): Promise<string> {
  const result = await publish(page);
  if ("url" in result) return result.url;
  if ("choose" in result) {
    return `Error: You already published a song with this title. Ask the user which they want, then pass page:"<id>" to update that page and keep its link, or page:"new" to make another.\n${result.choose.map((item) => `${item.shareId} ${item.url}${item.updatedAt ? ` updated ${item.updatedAt}` : ""}`).join("\n")}`;
  }
  if (result.kept === "gone") return `Error: ${PAGE_GONE} Pass page:"new" to publish this song on a new page with a new link.`;
  return `Error: ${PAGE_CHANGED} Pass page:"${(await published())?.shareId}" to replace it anyway.`;
}
export const PAGE_GONE = "This song’s page can’t be updated. It may have been taken down, or it belongs to a different Ditto account than the one signed in.";
export const PAGE_CHANGED = "This song’s page was updated from somewhere else since you last published it here.";

export function fresh(fromProducer = false) {
  return openProject({
    version: 3, timestamp: Date.now(), name: "Untitled", bpm: 120,
    timeSignature: [4, 4], key: "C", scale: "minor", tracks: [], sections: [],
    arrangement: [], customPatches: [], visuals: DEFAULT_VISUALS,
    strudel: { code: "", selected: false },
  }, undefined, fromProducer);
}

export async function openProject(project: Project, localChatProject?: string, fromProducer = false, projectId?: string) {
  return importProject({ ...project, visuals: project.visuals ?? DEFAULT_VISUALS,
    strudel: project.strudel ?? { code: "", selected: false } },
    "Untitled", { deferVisuals: true, noAutoResume: true, localChatProject, fromProducer, projectId });
}

export async function paste(link: string, fromProducer = false) {
  let credit = "";
  const project = await fromLink(link, item => { credit = item.handle; });
  const result = await openProject(project, undefined, fromProducer);
  if (credit) store.showToast("Imported from @" + credit);
  return result;
}
