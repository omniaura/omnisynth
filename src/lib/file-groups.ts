import type { ArtifactSummary } from "@heyditto/sdk/artifacts";

// Identical titles don't imply identical contents. Preserve every file and
// share ID, and preserve the server's order within each group.
export function fileGroups(files: ArtifactSummary[]) {
  const groups = new Map<string, ArtifactSummary[]>();
  for (const file of files) {
    const key = JSON.stringify([file.format, file.title]);
    const group = groups.get(key);
    if (group) group.push(file);
    else groups.set(key, [file]);
  }
  return Array.from(groups.values());
}
