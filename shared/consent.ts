/** Build the user-facing confirmation message for externally triggered generations, explicitly listing all attachments. */
export function formatGenerateConsent(
  args: {
    prompt: string;
    source?: string;
    mode?: "new" | "iterate";
    attachmentPaths?: string[];
    inlineAttachments?: Array<{ name: string; kind: string }>;
  },
  via: "bridge" | "deep link",
  hasTracks: boolean,
): string {
  const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ");
  const source =
    typeof args.source === "string" && args.source.trim()
      ? `${clean(args.source.trim().slice(0, 60))} (${via})`
      : via === "bridge"
        ? "Another app on this Mac (bridge)"
        : "A link (omnisynth://)";
  const fullPrompt = clean(args.prompt.trim());
  const prompt = fullPrompt.length > 300 ? `${fullPrompt.slice(0, 300)}… (${fullPrompt.length} chars total)` : fullPrompt || "(attachments only)";
  const files: string[] = [
    ...(args.attachmentPaths ?? []).map((p) => `  • ${clean(p)}`),
    ...(args.inlineAttachments ?? []).map((a) => `  • ${clean(a.name?.trim() || "attachment")} (${clean(a.kind?.trim() || "file")}, inline)`),
  ];
  const filesBlock = files.length
    ? `\n\nFiles that will be read and sent to your AI provider (${files.length}):\n${files.slice(0, 10).join("\n")}${files.length > 10 ? `\n  … and ${files.length - 10} more` : ""}`
    : "";
  const replaces = args.mode === "new" && hasTracks ? "\n\nThis starts a new song and discards the current one." : "";
  return `${source} asks OmniSynth to generate music with your AI provider. This may use credits.\n\nPrompt: "${prompt}"${filesBlock}${replaces}\n\nAllow?`;
}
