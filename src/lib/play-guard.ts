/**
 * Simple mode and fullscreen Visualizer view hide Strudel source code.
 * Refuse to auto-evaluate an unreviewed imported Strudel draft (Play button or
 * Spacebar) until the user is in Studio view where the source is visible.
 */
export function shouldRevealUntrustedStrudel(opts: {
  selected: "tone" | "strudel";
  isUntrustedDraft: boolean;
  mode: "simple" | "studio";
  view?: "studio" | "visualizer";
}): boolean {
  return (
    opts.selected === "strudel" &&
    opts.isUntrustedDraft &&
    (opts.mode !== "studio" || (opts.view !== undefined && opts.view !== "studio"))
  );
}

/**
 * Whether the current song still carries unreviewed imported Hydra visuals or
 * Strudel code, regardless of which music engine is currently selected.
 */
export function hasUnreviewedImportedCode(opts: {
  visualsDraft: string | null;
  isUntrustedStrudelDraft: boolean;
}): boolean {
  return opts.visualsDraft !== null || opts.isUntrustedStrudelDraft;
}
