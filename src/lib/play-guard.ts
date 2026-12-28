/**
 * Simple view hides Strudel source code behind a placeholder message.
 * Refuse to auto-evaluate an unreviewed imported Strudel draft from Simple view
 * (Play button or Spacebar) until the user has switched to Studio to inspect it.
 */
export function shouldRevealUntrustedStrudel(opts: {
  selected: "tone" | "strudel";
  isUntrustedDraft: boolean;
  mode: "simple" | "studio";
}): boolean {
  return opts.selected === "strudel" && opts.isUntrustedDraft && opts.mode !== "studio";
}
