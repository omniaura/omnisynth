import { editionLink, fromLink, projectLink, sanitizeToneShareProject, type Project } from "../../shared/project";
import { autosave, contentOf } from "./autosave";
import { importProject, exportProject } from "./songs";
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
/** Where this project was last published, and whether it has changed since. */
export async function published(): Promise<{ url: string; at: number; changed: boolean } | null> {
  const page = await window.omnisynth?.projects?.page(autosave.id());
  if (!page) return null;
  return { url: editionLink(page.handle, page.title, page.shareId), at: page.at, changed: page.content !== await fingerprint() };
}

export async function publish() {
  if (!window.omnisynth) throw Error("Publish from desktop OmniSynth with Ditto Files connected.");
  const id = autosave.id(), data = shareable(), content = await fingerprint();
  const item = await window.omnisynth.artifacts({action:"publish", title:(store.songName().trim() || "Untitled").slice(0,80), data}) as
    {handle:string; title:string; shareId:string} | undefined;
  if (!item) throw Error("Publication cancelled.");
  if (!item.handle || !item.shareId) throw Error("Check Ditto Files for the published edition.");
  const url = editionLink(item.handle,item.title,item.shareId);
  await window.omnisynth.projects?.setPage(id, { shareId: item.shareId, handle: item.handle, title: item.title, at: Date.now(), content })
    .catch(() => { /* The link still works and stays listed in Ditto Files. */ });
  return url;
}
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
