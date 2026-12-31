import type { SongFile } from "../src/engine/engine";
import type { StrudelProject } from "../src/engine/strudel";
import { readBoundedResponseJson } from "./http.ts";
import { measureJsonBounds } from "./loops.ts";

export type Project = SongFile & { strudel?: StrudelProject };
export const site = "https://share.omnisynth.music";
export const maxBytes = 16 * 1024 * 1024;
export const maxLink = 48000;
export const MAX_EDITION_TITLE_CHARS = 256;
export const EDITION_HANDLE_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

export type ParsedProjectLink =
  | { kind: "edition"; id: string; url: string }
  | { kind: "hosted"; id: string; url: string }
  | { kind: "encoded"; encoded: string; url: string };

export function parseProjectLink(input: string): ParsedProjectLink {
  const link = input.trim();
  if (link.length > maxLink) throw Error("Link too long.");
  // Older links also carry a handle and title. They keep working.
  const edition = /^https:\/\/share\.omnisynth\.music\/(?:p|project\/@[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}\/[a-z0-9-]{1,80})\/([A-Za-z0-9_-]{1,128})\/?$/.exec(link);
  if (edition) return { kind: "edition", id: edition[1], url: link };
  const hosted = /^https:\/\/share\.omnisynth\.music\/project\/([a-z0-9-]{1,80})\/?$/.exec(link);
  if (hosted) return { kind: "hosted", id: hosted[1], url: link };
  const encoded = /^https:\/\/share\.omnisynth\.music\/project\/#p=([a-zA-Z0-9_-]+)$/.exec(link)?.[1];
  if (encoded) return { kind: "encoded", encoded, url: link };
  throw Error("Paste an OmniSynth project link from share.omnisynth.music.");
}

export function readProject(json: string): Project {
  if (new TextEncoder().encode(json).length > maxBytes) throw Error("Project exceeds 16 MB.");
  const file = JSON.parse(json);
  const measured = measureJsonBounds(file, maxBytes);
  if (measured === "too-large") throw Error("Project exceeds 16 MB.");
  if (measured === "too-complex") throw Error("Project exceeds maximum JSON complexity.");
  if (measured === "unsupported") throw Error("Expected an OmniSynth v3 project.");
  if (file?.version !== 3 || !Array.isArray(file.tracks) || !Array.isArray(file.sections) ||
      !Array.isArray(file.arrangement) || !Number.isFinite(file.bpm) ||
      (file.visuals !== undefined && (typeof file.visuals !== "string" || file.visuals.length > 32000)) ||
      (file.strudel !== undefined && (typeof file.strudel?.code !== "string" ||
        file.strudel.code.length > 32000 || typeof file.strudel.selected !== "boolean"))) {
    throw Error("Expected an OmniSynth v3 project.");
  }
  return file;
}

async function collect(stream: ReadableStream<Uint8Array>, limit: number) {
  const reader = stream.getReader();
  let total = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    total += result.value.length;
    if (total > limit) {
      void reader.cancel();
      throw Error("Project too large for this format. Use a .omnisynth file.");
    }
    chunks.push(result.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

export async function projectLink(project: Project) {
  const json = JSON.stringify(project);
  readProject(json);
  const data = await collect(new Blob([json]).stream().pipeThrough(new CompressionStream("gzip")), maxLink);
  const link = site + "/project/#p=" + btoa(String.fromCharCode(...data))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  if (link.length > maxLink) throw Error("Link too large. Send the .omnisynth file instead.");
  return link;
}

/** A published song's link. Only the ID finds the song, so nothing else is in it. */
export function editionLink(id: string) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw Error("Invalid share ID.");
  return site + "/p/" + id;
}

/** Whether a web address belongs to one song, by share ID or name. */
export const isSongPath = (path: string) => /^\/(?:p|project)\/[^/]/.test(path);

/** Recordings stay on the computer that made them, so inbound share links must never reference local takes. */
function stripRemoteAudioTracks(project: Project): Project {
  if (project.audioTracks === undefined) return project;
  const { audioTracks: _recorded, ...rest } = project;
  return rest;
}

/**
 * Strip unreviewed Hydra visuals and inactive Strudel code when sharing a Tone-only remix
 * from the mobile listening view, which never displays or runs code editors.
 */
export function sanitizeToneShareProject(project: Project, defaultVisuals: string): Project {
  const clean = stripRemoteAudioTracks(project);
  return {
    ...clean,
    visuals: defaultVisuals,
    strudel: { code: "", selected: false },
  };
}

type Attribution = { handle: string; url: string; title: string };
export type PublicFetchResponse = (url: string, opts: { maxBytes: number; timeoutMs: number }) => Promise<Response>;

export async function fromLink(
  input: string,
  onEdition?: (info: Attribution) => void,
  opts?: { fetchResponse?: PublicFetchResponse },
): Promise<Project> {
  const parsed = parseProjectLink(input);
  if (parsed.kind === "edition") {
    // Only the opaque ID is authoritative. Never use a path label as a credit.
    const doc = typeof window !== "undefined" && window.omnisynth
      ? await window.omnisynth.artifacts({ action:"edition", id: parsed.id })
      : await readPublicEdition(parsed.id, opts);
    const item = doc as { clientId?: string; handle?: string; format?: string; title?: string; data?: unknown };
    if (item?.clientId !== "omnisynth-15ab81" || item.format !== "music.omnisynth.project" ||
        typeof item.title !== "string" || item.title.length === 0 || item.title.length > MAX_EDITION_TITLE_CHARS ||
        typeof item.handle !== "string" || !EDITION_HANDLE_RE.test(item.handle))
      throw Error("Expected an OmniSynth project edition.");
    const measured = measureJsonBounds(doc, maxBytes);
    if (measured === "too-large") throw Error("Project edition exceeds 16 MB.");
    if (measured === "too-complex") throw Error("Project edition exceeds maximum JSON complexity.");
    if (measured === "unsupported") throw Error("Expected an OmniSynth project edition.");
    const project = stripRemoteAudioTracks(readProject(JSON.stringify(item.data)));
    onEdition?.({handle:item.handle, title:item.title, url:editionLink(parsed.id)});
    return project;
  }
  if (parsed.kind === "hosted") {
    const hostedUrl = site + "/sets/" + parsed.id + ".omnisynth";
    const response = opts?.fetchResponse
      ? await opts.fetchResponse(hostedUrl, { maxBytes, timeoutMs: 15000 })
      : await fetch(hostedUrl, {
          credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(15000),
        });
    if (!response.ok || !response.body) throw Error("Could not load shared project.");
    const raw = new TextDecoder().decode(await collect(response.body, maxBytes));
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      throw Error("Expected an OmniSynth project.");
    }
    const measured = measureJsonBounds(decoded, maxBytes);
    if (measured === "too-large") throw Error("Project exceeds 16 MB.");
    if (measured === "too-complex") throw Error("Project exceeds maximum JSON complexity.");
    if (measured === "unsupported") throw Error("Expected an OmniSynth project.");
    return stripRemoteAudioTracks(readProject(raw));
  }
  const bytes = Uint8Array.from(atob(parsed.encoded.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return stripRemoteAudioTracks(readProject(new TextDecoder().decode(await collect(stream, maxBytes))));
}

export async function readPublicEdition(id: string, opts?: { fetchResponse?: PublicFetchResponse }) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw Error("Invalid share ID.");
  const editionUrl = "https://api.heyditto.ai/app-artifacts/v1/shares/" + id;
  const response = opts?.fetchResponse
    ? await opts.fetchResponse(editionUrl, { maxBytes, timeoutMs: 15000 })
    : await fetch(editionUrl, {
        credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(15000),
      });
  if (!response.ok) throw Error("Project unavailable. The producer may have revoked the link.");
  return await readBoundedResponseJson(response, maxBytes);
}
