import type { SongFile } from "../src/engine/engine";
import type { StrudelProject } from "../src/engine/strudel";

export type Project = SongFile & { strudel?: StrudelProject };
export const site = "https://share.omnisynth.music";
export const maxBytes = 16 * 1024 * 1024;
export const maxLink = 48000;

export type ParsedProjectLink =
  | { kind: "hosted"; id: string; url: string }
  | { kind: "encoded"; encoded: string; url: string };

export function parseProjectLink(input: string): ParsedProjectLink {
  const link = input.trim();
  if (link.length > maxLink) throw Error("Link too long.");
  const hosted = /^https:\/\/share\.omnisynth\.music\/project\/([a-z0-9-]{1,80})\/?$/.exec(link);
  if (hosted) return { kind: "hosted", id: hosted[1], url: link };
  const encoded = /^https:\/\/share\.omnisynth\.music\/project\/#p=([a-zA-Z0-9_-]+)$/.exec(link)?.[1];
  if (encoded) return { kind: "encoded", encoded, url: link };
  throw Error("Paste an OmniSynth project link from share.omnisynth.music.");
}

export function readProject(json: string): Project {
  if (new TextEncoder().encode(json).length > maxBytes) throw Error("Project exceeds 16 MB.");
  const file = JSON.parse(json);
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

export async function fromLink(input: string): Promise<Project> {
  const parsed = parseProjectLink(input);
  if (parsed.kind === "hosted") {
    const response = await fetch(site + "/sets/" + parsed.id + ".omnisynth", {
      credentials: "omit", redirect: "error", signal: AbortSignal.timeout(15000),
    });
    if (!response.ok || !response.body) throw Error("Could not load shared project.");
    return readProject(new TextDecoder().decode(await collect(response.body, maxBytes)));
  }
  const bytes = Uint8Array.from(atob(parsed.encoded.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return readProject(new TextDecoder().decode(await collect(stream, maxBytes)));
}
