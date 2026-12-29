import type { OpenedProject, ProjectListing, ProjectVersion } from "../../shared/ipc";
import { readProject } from "../../shared/project";
import { bridge } from "../agent/client";
import { DEFAULT_VISUALS, store } from "../stores/app";
import { autosave } from "./autosave";
import { chats } from "./chats";
import { published } from "./projects";
import { importProject, openProjectFile } from "./songs";

/** Which project is open, what else is saved, and earlier versions. Shared by the window, the Producer and `omnisynth call`. */

const unavailable = () => new Error("Project files are only available in the desktop app.");
function files() {
  const api = bridge()?.projects;
  if (!api) throw unavailable();
  return api;
}

export async function projectStatus() {
  await autosave.flush();
  const { id: _id, ...file } = autosave.current();
  const link = await published();
  return { title: store.songName(), ...file, published: link && { url: link.url, changedSince: link.changed } };
}

/** Write any waiting edit now. Resolves to the file name, or null when there is nothing to save yet. */
export async function saveProjectNow(): Promise<string | null> {
  await autosave.flush();
  const { state, error, fileName } = autosave.current();
  if (state === "off") throw unavailable();
  if (state === "failed") throw new Error(error ?? "The project could not be saved.");
  return fileName;
}

export async function listProjects(): Promise<Array<ProjectListing & { open: boolean }>> {
  await autosave.flush();
  const list = await files().list();
  if (!list) throw unavailable();
  return list.map((item) => ({ ...item, open: item.id === autosave.id() }));
}

export async function openListedProject(id: string, fromProducer = false): Promise<string> {
  // First the open project's own edits, in case it is the one being opened again.
  await autosave.flush();
  const opened: OpenedProject | null = await files().open(id);
  if (!opened) throw unavailable();
  return openProjectFile(opened, fromProducer);
}

export async function listVersions(): Promise<ProjectVersion[]> {
  const list = await files().versions(autosave.id());
  if (!list) throw unavailable();
  return list;
}

/** Put an earlier version in place of the current song. Undo returns to it, and it becomes a version too. */
export async function restoreVersion(version: string, fromProducer = false): Promise<string> {
  await autosave.flush();
  const { id, path, fileName, state, error } = autosave.current();
  if (state === "failed" && version !== "unsaved") throw new Error(`The current song must be saved first. ${error ?? ""}`.trim());
  const json = await files().version(id, version);
  if (json === null) throw unavailable();
  if (id !== autosave.id()) throw new Error("Another project was opened. Nothing was changed.");
  const file = readProject(json);
  return importProject({ ...file, visuals: file.visuals ?? DEFAULT_VISUALS, strudel: file.strudel ?? { code: "", selected: false } }, "Untitled", {
    deferVisuals: true, noAutoResume: true, localChatProject: chats.project(), projectId: id, fromProducer, unsaved: true,
    ...(path && fileName ? { file: { path, fileName } } : {}),
  });
}

const MAX_PROJECT_TARGET_ID_CHARS = 128;

/** What a caller is about to put in place of the current song, in the words a person knows it by. */
export async function describeTarget(tool: string, id: string): Promise<string> {
  if (typeof id !== "string" || !id.trim() || id.length > MAX_PROJECT_TARGET_ID_CHARS) {
    throw new Error(tool === "open_project" ? "That project is no longer in the list." : "That version is no longer in the list.");
  }
  if (tool === "open_project") {
    const found = (await listProjects()).find((item) => item.id === id);
    if (!found) throw new Error("That project is no longer in the list.");
    return `“${found.fileName}” from ${found.folder}`;
  }
  const found = (await listVersions()).find((item) => item.version === id);
  if (!found) throw new Error("That version is no longer in the list.");
  return `the version of “${found.name}” from ${new Date(found.savedAt).toLocaleString()} (${found.tracks} tracks)`;
}

export async function runProjectFileTool(name: string, args: Record<string, unknown>, fromProducer: boolean): Promise<string> {
  switch (name) {
    case "project_status": return JSON.stringify(await projectStatus());
    case "save_project": {
      const file = await saveProjectNow();
      return file ? `Saved to "${file}".` : "Nothing to save yet. The project gets a file with its first sound.";
    }
    case "list_projects": {
      const list = await listProjects();
      return list.length ? list.map((item) => `${item.fileName} [id: ${item.id}] ${new Date(item.modifiedAt).toISOString()}${item.open ? " (open)" : ""}`).join("\n") : "No saved projects.";
    }
    case "open_project": return `Opened "${await openListedProject(String(args.id), fromProducer)}".`;
    case "list_project_versions": {
      const list = await listVersions();
      return list.length ? list.map((item) => `${item.version} ${new Date(item.savedAt).toISOString()} "${item.name}", ${item.tracks} tracks`).join("\n") : "No earlier versions yet.";
    }
    case "restore_project_version": return `Restored "${await restoreVersion(String(args.version), fromProducer)}". Undo returns to the song as it was.`;
    default: throw new Error(`unknown project tool ${name}`);
  }
}
