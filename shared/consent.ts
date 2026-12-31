/** Build the user-facing confirmation message for externally triggered generations, explicitly listing all attachments. */
export function formatGenerateConsent(
  args: {
    prompt: string;
    source?: string;
    mode?: "new" | "iterate";
    attachmentPaths?: string[];
    inlineAttachments?: Array<{ name: string; kind: string }>;
    /** Set when the active producer is an installed local coding agent rather than a cloud API provider. */
    agentName?: string;
    /** Display name of the active cloud/local API producer provider when not running an installed agent. */
    providerName?: string;
    /** Display name of a distinct perception provider that may receive attachments when it differs from the producer provider. */
    perceiveProviderName?: string;
  },
  via: "bridge" | "deep link",
  hasTracks: boolean,
): string {
  const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, " ");
  const clipMiddle = (s: string, max: number) => {
    if (s.length <= max) return s;
    const head = Math.floor((max - 1) * 0.45);
    const tail = max - 1 - head;
    return `${s.slice(0, head)}…${s.slice(-tail)}`;
  };
  const source =
    typeof args.source === "string" && args.source.trim()
      ? `${clean(args.source.trim().slice(0, 60))} (${via})`
      : via === "bridge"
        ? "Another app on this computer (bridge)"
        : "A link (omnisynth://)";
  const agentName = typeof args.agentName === "string" && args.agentName.trim() ? clean(args.agentName.trim().slice(0, 80)) : "";
  const providerName = typeof args.providerName === "string" && args.providerName.trim() ? clean(args.providerName.trim().slice(0, 80)) : "";
  const perceiveProviderName =
    typeof args.perceiveProviderName === "string" && args.perceiveProviderName.trim()
      ? clean(args.perceiveProviderName.trim().slice(0, 80))
      : "";
  const fullPrompt = clean(args.prompt.trim());
  const prompt =
    fullPrompt.length > 300
      ? `${fullPrompt.slice(0, 300)}… (${fullPrompt.length} chars total) [${fullPrompt.length - 300} chars not shown]`
      : fullPrompt || "(attachments only)";
  const uniquePaths = [...new Set(args.attachmentPaths ?? [])];
  const files: string[] = [
    ...uniquePaths.map((p) => `  • ${clipMiddle(clean(p), 140)}`),
    ...(args.inlineAttachments ?? []).map((a) => `  • ${clipMiddle(clean(a.name?.trim() || "attachment"), 80)} (${clean((a.kind?.trim() || "file").slice(0, 24))}, inline)`),
  ];
  const separatePerceive = !agentName && files.length > 0 && perceiveProviderName && perceiveProviderName !== providerName;
  const recipient = agentName
    ? `the local agent ${agentName}`
    : providerName
      ? separatePerceive
        ? `${providerName} and ${perceiveProviderName}`
        : providerName
      : separatePerceive
        ? `your AI provider and ${perceiveProviderName}`
        : "your AI provider";
  const filesBlock = files.length
    ? `\n\nFiles that will be read and sent to ${recipient} (${files.length}):\n${files.join("\n")}`
    : "";
  const replaces = args.mode === "new" && hasTracks ? "\n\nThis starts a new song and discards the current one." : "";
  const action = agentName
    ? `generate music by running the local agent ${agentName} on this computer. This may use your agent plan or credits.`
    : providerName
      ? separatePerceive
        ? `generate music with ${providerName} (using ${perceiveProviderName} to analyze attachments). This may use credits.`
        : `generate music with ${providerName}. This may use credits.`
      : separatePerceive
        ? `generate music with your AI provider (using ${perceiveProviderName} to analyze attachments). This may use credits.`
        : "generate music with your AI provider. This may use credits.";
  return `${source} asks OmniSynth to ${action}${replaces}\n\nPrompt: "${prompt}"${filesBlock}\n\nAllow?`;
}
