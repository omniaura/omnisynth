/**
 * Types shared between the Electron main process, the preload bridge and the
 * renderer. Everything the renderer can ask the desktop shell to do is listed
 * here so both sides type-check against one contract.
 */

import type { AgentProviderId, AgentRunEvent, AgentRunRequest, AgentRunResult, AgentStatus } from "./agents";
import type { MasterSettings } from "./mastering";

/** Providers OmniSynth calls over HTTP. */
export type InferenceProviderId = "ditto" | "openrouter" | "ollama" | "claude-code" | "codex" | "opencode" | "custom";
/** Plus agents installed on this computer, which run as their own process. */
export type ProviderId = InferenceProviderId | AgentProviderId;

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  /** OpenAI-compatible base URL ending in /v1 (or Ollama's /v1 shim). */
  baseUrl: string;
  /** Whether a usable credential is present (env, config file, or stored key). */
  authenticated: boolean;
  /** Where the credential came from, for display. */
  source?: string;
  /** Default model to use when the user has not picked one. */
  defaultModel?: string;
  /** Short explanation when the provider was detected but is unusable. */
  note?: string;
}

export interface ChatMessageContentText {
  type: "text";
  text: string;
}
export interface ChatMessageContentImage {
  type: "image_url";
  image_url: { url: string; detail?: "low" | "high" | "auto" };
}
export interface ChatMessageContentAudio {
  type: "input_audio";
  input_audio: { data: string; format: "wav" | "mp3" };
}
export type ChatMessageContent = ChatMessageContentText | ChatMessageContentImage | ChatMessageContentAudio;

export interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ChatMessageContent[] | null;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ChatToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatRequest {
  provider: ProviderId;
  model: string;
  messages: ChatMessage[];
  tools?: ChatToolDefinition[];
  tool_choice?: "auto" | "required" | "none";
  temperature?: number;
  max_tokens?: number;
  response_format?: { type: "json_object" } | { type: "json_schema"; json_schema: Record<string, unknown> };
  /** Correlates a cancel request with the in-flight call. */
  requestId?: string;
}

export interface ChatResponse {
  id?: string;
  model?: string;
  message: ChatMessage;
  finish_reason?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

export interface ModelInfo {
  id: string;
  name?: string;
  inputModalities?: string[];
}

export interface Attachment {
  id: string;
  kind: "image" | "audio" | "text";
  name: string;
  mime: string;
  /** base64 payload (no data: prefix). Text attachments carry UTF-8 text here instead. */
  data: string;
  size: number;
  path?: string;
}

export interface DittoDeviceCode {
  user_code: string;
  verification_url: string;
}

export interface DittoLoginResult {
  ok: boolean;
  error?: string;
}

export interface DittoEndpoint {
  id: string;
  slug: string;
  name: string;
  model: string;
}

export interface DittoStatus {
  loggedIn: boolean;
  source?: "app" | "cli" | "env" | "ditto-desktop";
  cliInstalled: boolean;
  /** The endpoint powering OmniSynth, if one has been created/selected. */
  endpoint?: DittoEndpoint;
  hasEndpointKey: boolean;
  /** Ditto Desktop on this machine, and whether its linked account is usable here. */
  dittoDesktop: { installed: boolean; linked: boolean; appPath?: string };
}

export interface CreditSnapshot {
  balance: number | null;
  currency: string;
  billingMode?: string;
  label?: string;
  usage?: number;
  reserved?: number;
  limitRemaining?: number | null;
  topUpUrl?: string;
  asOf?: string;
}

export interface BridgeInfo {
  port: number;
  token: string;
  pid: number;
  version: string;
  appPath: string;
  startedAt: string;
  protocol: 1;
}

/** Public subset of BridgeInfo exposed to the renderer (never includes the bearer token). */
export type RendererBridgeInfo = Omit<BridgeInfo, "token">;

/** A request from the bridge (another local app) that the renderer executes. */
export interface BridgeCall {
  id: string;
  kind: "tool" | "generate" | "state" | "tools";
  name?: string;
  args?: unknown;
  /** Set by the main process when the caller is the producer agent for this run. */
  agentRun?: string;
}

export interface BridgeReply {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface BridgeGenerateArgs {
  prompt: string;
  attachments?: Attachment[];
  /** Absolute file paths pending user consent; read by main only after Allow via bridge:readAttachments. */
  attachmentPaths?: string[];
  /** One-time grant id for reading attachmentPaths after the user approves consent. */
  attachmentGrantId?: string;
  mode?: "new" | "iterate";
  source?: string;
}

export interface SongMasterRequest extends Pick<SongExportRequest, "name" | "seconds" | "fade" | "song" | "voices"> {
  settings: MasterSettings;
  /** Also return the song unmastered, equally loud, to compare with. */
  before: boolean;
}

export interface MasteredSong {
  /** WAV files to listen to. */
  audio: Uint8Array;
  before?: Uint8Array;
  report: { lufs: number; truePeakDb: number; changes: string[]; warnings: string[]; vocalBalanceDb?: number; details: string[] };
}

export interface MixCheckRequest {
  /** Project JSON: a Tone song cut to the section to hear, or a project with Strudel selected. */
  song: string;
  engine: "tone" | "strudel";
  seconds: number;
}

export interface MixCheckResult {
  /** Measurements and what to change, as text for the producer. */
  notes: string;
  /** How many measurable problems the notes list. */
  issues: number;
  /** Integrated loudness, or null for silence. */
  lufs: number | null;
  /** The loudest stretch as a base64 mono WAV, for a model that can listen. */
  clip: string;
}

export interface SongExportRequest {
  kind: "mix" | "stems";
  name: string;
  seconds: number;
  /** Seconds over which the end fades to silence. */
  fade: number;
  /** The whole song without recordings, as project JSON. */
  song: string;
  /** Each part on its own, as project JSON. Empty when the song has no parts. */
  parts: Array<{ name: string; song: string }>;
  /** Recorded tracks at 48 kHz, starting with the song. */
  voices: Array<{ name: string; left: Int16Array; right: Int16Array }>;
  midi: Uint8Array;
}

export type ArtifactRequest =
  | {action:"progress"|"begin"|"connect"|"logout"|"status"|"handle"|"list"}
  | {action:"open"|"revoke"|"edition";id:string}
  | {action:"save"|"share";title:string;data:unknown}
  /** With `update`, replaces what that page shows and keeps its link. */
  | {action:"publish";title:string;data:unknown;update?:{shareId:string;revision?:number}};

/** Why a page was left as it is. "changed": someone updated it since the revision given. "gone": this account has no such page now. */
export interface PageKept { kept: "changed" | "gone" }

/** A project is named by id. Only the main process knows or chooses its path. */
export interface ProjectSaveRequest { id: string; name: string; json: string; chat?: string }
/** `forked` names the file another program changed, when the save went to a new file instead. */
export interface SavedProject { path: string; fileName: string; savedAt: number; forked?: string }
export interface OpenedProject { id: string; path: string; fileName: string; json: string; chat?: string }
export interface ProjectListing { id: string; fileName: string; folder: string; modifiedAt: number }
/** Where a project is published. Kept beside the projects, never inside one, so a copied or shared file has no page. */
export interface ProjectPage {
  shareId: string;
  handle: string;
  /** As first published. The link is made from it, so the link stays the same when the song is renamed. */
  title: string;
  at: number;
  /** Counts updates of the page. Absent when the server did not say. */
  revision?: number;
  /** Fingerprint of what was published, to tell whether the song has changed since. */
  content: string;
}
export interface ProjectVersion { version: string; savedAt: number; name: string; tracks: number }

export interface OmniSynthBridge {
  artifacts(request: ArtifactRequest): Promise<unknown>;
  updates: {
    subscribe: (listener: (label: string) => void) => () => void;
    check: () => void;
  };
  /** "web" is the signed-in studio in a browser, which has no files, agents or keys of its own. */
  platform: NodeJS.Platform | "web";
  version: string;
  /** Isolated QA profile only (OMNISYNTH_QA_USER_DATA_DIR): external generate requests are pre-approved. */
  qaAutoConsent: boolean;
  /** Launched for QA automation (QA profile or debugging port): exposes the window.__omnisynth handle. */
  qa: boolean;
  onProjectAction?: (handler: (action: string) => void) => () => void;
  onProjectHistory?: (handler: (direction: "undo" | "redo") => void) => () => void;
  providers: {
    detect(): Promise<ProviderInfo[]>;
    setKey(provider: ProviderId, key: string): Promise<void>;
    clearKey(provider: ProviderId): Promise<void>;
    setCustom(baseUrl: string, model: string): Promise<void>;
  };
  inference: {
    chat(req: ChatRequest): Promise<ChatResponse>;
    cancel(requestId: string): Promise<void>;
    models(provider: ProviderId): Promise<ModelInfo[]>;
  };
  agents: {
    list(refresh?: boolean): Promise<AgentStatus[]>;
    save(instance: unknown): Promise<void>;
    remove(id: string): Promise<void>;
    run(request: AgentRunRequest): Promise<AgentRunResult>;
    cancel(runId: string): Promise<void>;
    onEvent(handler: (event: AgentRunEvent) => void): () => void;
  };
  ditto: {
    status(): Promise<DittoStatus>;
    /** Credit snapshot for the key currently powering inference (null when no Ditto key). */
    credits(): Promise<CreditSnapshot | null>;
    /** Starts the browser device flow; resolves when approved or failed. */
    login(onCode: (code: DittoDeviceCode) => void): Promise<DittoLoginResult>;
    logout(): Promise<void>;
    listEndpoints(): Promise<DittoEndpoint[]>;
    /** Creates (or reuses) an OmniSynth endpoint and mints a key for it. */
    createEndpoint(model?: string): Promise<DittoEndpoint>;
    useEndpoint(id: string): Promise<DittoEndpoint>;
  };
  files: {
    pick(kinds: Array<"image" | "audio" | "text">): Promise<Attachment[]>;
    exportWave(json: string, cycles: number): Promise<boolean>;
    /** Asks where to save, then writes a finished song or a folder of stems and MIDI. Resolves to the path, or null when cancelled. */
    exportSong(request: SongExportRequest): Promise<string | null>;
    /** Masters the song out of earshot. Null when cancelled or when this build may not. */
    masterSong(request: SongMasterRequest): Promise<MasteredSong | null>;
    cancelMaster(): Promise<void>;
    /** Asks where to save the last master. Resolves to the path, or null when cancelled. */
    saveMaster(name: string): Promise<string | null>;
    /** Renders part of the song out of earshot and measures it. Null when this build cannot. */
    checkMix(request: MixCheckRequest): Promise<MixCheckResult | null>;
    /** Asks where to put a copy of the project. The open project stays where it is. */
    saveJson(suggestedName: string, json: string, chat?: string, project?: string): Promise<string | null>;
    openJson(): Promise<OpenedProject | null>;
  };
  /** Project files on this computer. Every call resolves to null where OmniSynth may not touch files. */
  projects: {
    /** Null also means that a newer save of the same project took over. */
    save(request: ProjectSaveRequest): Promise<SavedProject | null>;
    /** Blocks until the file is written. Only for a window that is closing. */
    saveNow(request: ProjectSaveRequest): void;
    list(): Promise<ProjectListing[] | null>;
    open(id: string): Promise<OpenedProject | null>;
    versions(id: string): Promise<ProjectVersion[] | null>;
    version(id: string, version: string): Promise<string | null>;
    page(id: string): Promise<ProjectPage | null>;
    setPage(id: string, page: ProjectPage): Promise<void>;
    /** Every page known to belong to a project on this computer. */
    pageIds(): Promise<string[] | null>;
  };
  shell: {
    openExternal(url: string): Promise<void>;
  };
  bridge: {
    info(): Promise<RendererBridgeInfo | null>;
    /** Read file attachments for an approved external generate request (one-time grant). */
    readGenerateAttachments(grantId: string): Promise<Attachment[]>;
    /** Subscribe to calls from other local apps; the handler's result is sent back. */
    onCall(handler: (call: BridgeCall) => Promise<unknown>): () => void;
    /** omnisynth://generate deep links and other external generate requests. */
    onGenerateRequest(handler: (args: BridgeGenerateArgs) => void): () => void;
  };
}

export const IPC = {
  artifacts: "artifacts:request",
  updateStatus: "updates:status",
  updateCheck: "updates:check",
  providersDetect: "providers:detect",
  providersSetKey: "providers:setKey",
  providersClearKey: "providers:clearKey",
  providersSetCustom: "providers:setCustom",
  agentsList: "agents:list",
  agentsSave: "agents:save",
  agentsRemove: "agents:remove",
  agentsRun: "agents:run",
  agentsCancel: "agents:cancel",
  agentsEvent: "agents:event",
  inferenceChat: "inference:chat",
  inferenceCancel: "inference:cancel",
  inferenceModels: "inference:models",
  dittoStatus: "ditto:status",
  dittoLogin: "ditto:login",
  dittoLoginCode: "ditto:loginCode",
  dittoLogout: "ditto:logout",
  dittoListEndpoints: "ditto:listEndpoints",
  dittoCreateEndpoint: "ditto:createEndpoint",
  dittoUseEndpoint: "ditto:useEndpoint",
  filesPick: "files:pick",
  filesExportWave: "files:exportWave",
  filesExportSong: "files:exportSong",
  filesMasterSong: "files:masterSong",
  filesCancelMaster: "files:cancelMaster",
  filesSaveMaster: "files:saveMaster",
  filesCheckMix: "files:checkMix",
  filesSaveJson: "files:saveJson",
  filesOpenJson: "files:openJson",
  projectsSave: "projects:save",
  projectsSaveNow: "projects:saveNow",
  projectsList: "projects:list",
  projectsOpen: "projects:open",
  projectsVersions: "projects:versions",
  projectsVersion: "projects:version",
  projectsPage: "projects:page",
  projectsSetPage: "projects:setPage",
  projectsPageIds: "projects:pageIds",
  projectAction: "project:action",
  projectHistory: "project:history",
  shellOpenExternal: "shell:openExternal",
  dittoCredits: "ditto:credits",
  bridgeInfo: "bridge:info",
  bridgeReadAttachments: "bridge:readAttachments",
  bridgeCall: "bridge:call",
  bridgeReply: "bridge:reply",
  bridgeGenerateRequest: "bridge:generateRequest",
} as const;
