import { batch, createSignal, createRoot } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { Attachment, CreditSnapshot, ProviderId, ProviderInfo } from "../../shared/ipc";
import { isAgentProviderId } from "../../shared/agents";
import { engine, type SongState } from "../engine/engine";
import type { Brief } from "../agent/perceive";
import type { RunEvent } from "../agent/orchestrate";
import { projectHistory } from "../lib/history";
import { chats } from "../lib/chats";
import { conversation } from "../lib/conversation";
import { mayPersistLocal, onStudioClear, player, webBuild } from "../lib/site";

/** Renderer-wide reactive state. Engine state is mirrored here via engine.onChange. */

export const DEFAULT_VISUALS = `// OmniSynth visuals — a.fft[0..3] are audio bands (bass..treble)
osc(8, 0.05, 0.6)
  .color(1.0, 0.2, 0.4)
  .rotate(0.1, 0.02)
  .modulate(noise(2, 0.1), () => 0.1 + a.fft[0] * 0.4)
  .kaleid(3)
  .brightness(() => a.fft[1] * 0.3 - 0.1)
  .out()`;

export interface LogEntry extends RunEvent {
  id: number;
  at: number;
}

export interface Settings {
  perceiveProvider: ProviderId;
  perceiveModel: string;
  orchestrateProvider: ProviderId;
  orchestrateModel: string;
  skipPerceive: boolean;
  /** True until the user picks a provider by hand; auto-selection may then change it. */
  autoProvider: boolean;
  /** How much inference to spend per run; the router balance is the ceiling. */
  budget: "frugal" | "balanced" | "lavish";
}

const VALID_PROVIDERS = new Set<ProviderId>(["ditto", "openrouter", "claude-code", "codex", "opencode", "ollama", "custom"]);
const VALID_BUDGETS = new Set<Settings["budget"]>(["frugal", "balanced", "lavish"]);
const MAX_MODEL_CHARS = 256;

function storageGet(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  if (!mayPersistLocal()) return;
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    /* storage unavailable or quota exceeded */
  }
}

export function sanitizeSettings(raw: unknown): Settings {
  const defaults = defaultSettings();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaults;
  const r = raw as Record<string, unknown>;
  const providerOf = (k: string, fallback: ProviderId): ProviderId => {
    const v = Object.hasOwn(r, k) ? r[k] : undefined;
    return isAgentProviderId(v) || (typeof v === "string" && VALID_PROVIDERS.has(v as ProviderId)) ? (v as ProviderId) : fallback;
  };
  const modelOf = (k: string): string => {
    const v = Object.hasOwn(r, k) ? r[k] : undefined;
    return typeof v === "string" ? v.trim().slice(0, MAX_MODEL_CHARS) : "";
  };
  const boolOf = (k: string, fallback: boolean): boolean => {
    const v = Object.hasOwn(r, k) ? r[k] : undefined;
    return typeof v === "boolean" ? v : fallback;
  };
  const budgetVal = Object.hasOwn(r, "budget") ? r.budget : undefined;
  const budget = typeof budgetVal === "string" && VALID_BUDGETS.has(budgetVal as Settings["budget"]) ? (budgetVal as Settings["budget"]) : defaults.budget;
  const orchestrateProvider = providerOf("orchestrateProvider", defaults.orchestrateProvider);
  const perceiveProvider = providerOf("perceiveProvider", defaults.perceiveProvider);
  // An installed agent reads attachments itself; it cannot serve another producer's first step.
  const strayAgent = isAgentProviderId(perceiveProvider) && !isAgentProviderId(orchestrateProvider);
  return {
    perceiveProvider: strayAgent ? orchestrateProvider : perceiveProvider,
    perceiveModel: strayAgent ? "" : modelOf("perceiveModel"),
    orchestrateProvider,
    orchestrateModel: modelOf("orchestrateModel"),
    skipPerceive: boolOf("skipPerceive", defaults.skipPerceive),
    autoProvider: boolOf("autoProvider", defaults.autoProvider),
    budget,
  };
}

function loadSettings(): Settings {
  try {
    const raw = storageGet("omnisynth.settings");
    if (raw) return sanitizeSettings(JSON.parse(raw));
  } catch {
    /* ignore */
  }
  return defaultSettings();
}

function defaultSettings(): Settings {
  return { perceiveProvider: "ditto", perceiveModel: "", orchestrateProvider: "ditto", orchestrateModel: "", skipPerceive: false, autoProvider: true, budget: "balanced" };
}

export const store = createRoot(() => {
  const [song, setSong] = createStore<SongState>(engine.getState());
  const [currentStep, setCurrentStep] = createStore<Record<string, number>>({});
  const savedVisuals = player ? null : storageGet("omnisynth.visuals");
  const [visuals, setVisualsSignal] = createSignal(savedVisuals !== null && savedVisuals.length <= 32_000 ? savedVisuals : DEFAULT_VISUALS);
  const [visualsDraft, setVisualsDraftSignal] = createSignal<string | null>(null);
  const [visualsSyncVersion, setVisualsSyncVersion] = createSignal(0);
  const [attachments, setAttachments] = createSignal<Attachment[]>([]);
  const [prompt, setPrompt] = createSignal(storageGet(chats.draftKey()) ?? "");
  const [brief, setBrief] = createSignal<Brief | null>(null);
  const [log, setLog] = createSignal<LogEntry[]>([]);
  const [running, setRunning] = createSignal<"idle" | "perceiving" | "orchestrating">("idle");
  const [status, setStatus] = createSignal("");
  const [providers, setProviders] = createSignal<ProviderInfo[]>([]);
  const [settings, setSettingsStore] = createStore<Settings>(loadSettings());
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [visualsOpen, setVisualsOpen] = createSignal(false);
  const [sketchesOpen, setSketchesOpen] = createSignal(false);
  const [composerOpen, setComposerOpen] = createSignal(true);
  const [songName, writeSongName] = createSignal("Untitled");
  /** A placeholder made from the prompt, which a real title may still replace. */
  const [placeholderName, setPlaceholderName] = createSignal<string | null>(null);
  const [editionProducer, setEditionProducer] = createSignal("");
  const [toast, setToast] = createSignal<string | null>(null);
  const [view, setView] = createSignal<"studio" | "visualizer">("studio");
  // New installs open on the simple view. Someone already using the studio keeps it.
  const savedMode = storageGet("omnisynth.mode");
  const [mode, writeMode] = createSignal<"simple" | "studio">(
    webBuild ? "studio" : savedMode === "simple" || savedMode === "studio" ? savedMode : storageGet("omnisynth.settings") ? "studio" : "simple");
  function setMode(value: "simple" | "studio") { writeMode(value); storageSet("omnisynth.mode", value); }
  const [credits, setCredits] = createSignal<CreditSnapshot | null>(null);
  let logId = 0;
  let promptRevision = 0;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  // Playhead updates arrive per step per track (hundreds/s); batch them into one store write per frame.
  const pendingSteps = new Map<string, number>();
  let stepFrame = 0;
  engine.onChange((state) => {
    setSong(reconcile(state));
    // Drop playhead entries for removed tracks (cheap: only when a stale id exists).
    const live = new Set(state.tracks.map((track) => track.id));
    if (Object.keys(currentStep).some((id) => !live.has(id))) {
      setCurrentStep(reconcile(Object.fromEntries(Object.entries(currentStep).filter(([id]) => live.has(id)))));
      for (const id of [...pendingSteps.keys()]) if (!live.has(id)) pendingSteps.delete(id);
    }
  });
  engine.onStep(({ trackId, step }) => {
    pendingSteps.set(trackId, step);
    if (stepFrame) return;
    stepFrame = requestAnimationFrame(() => {
      stepFrame = 0;
      const live = new Set(song.tracks.map((track) => track.id));
      const batch = Object.fromEntries([...pendingSteps].filter(([id]) => live.has(id)));
      pendingSteps.clear();
      setCurrentStep(batch);
    });
  });

  function setSongName(name: string, record = true, placeholder = false): void {
    if (record) projectHistory.check();
    const before = songName();
    const wasPlaceholder = placeholderName() === before;
    writeSongName(name);
    setPlaceholderName(placeholder ? name : null);
    if (record) projectHistory.record(before, name, (value) => setSongName(value, false, value === before ? wasPlaceholder : placeholder));
  }

  function setVisuals(code: string, record = true): void {
    if (record) projectHistory.check();
    const before = visuals();
    if (code.length > 32_000) throw new Error("Visuals code exceeds 32,000 characters.");
    setVisualsDraftSignal(null);
    setVisualsSignal(code);
    if (!player) storageSet("omnisynth.visuals", code);
    if (record) projectHistory.record(before, code, (value) => setVisuals(value, false));
  }

  function setVisualsDraft(code: string | null): void {
    if (code !== null && code.length > 32_000) throw new Error("Visuals code exceeds 32,000 characters.");
    setVisualsDraftSignal(code);
  }

  /** Atomically replace active visuals and staged draft during project load, reset, or history restore. */
  function syncProjectVisuals(activeCode: string, draftCode: string | null): void {
    if (activeCode.length > 32_000) throw new Error("Visuals code exceeds 32,000 characters.");
    if (draftCode !== null && draftCode.length > 32_000) throw new Error("Visuals code exceeds 32,000 characters.");
    batch(() => {
      setVisualsSyncVersion((v) => v + 1);
      setVisualsDraftSignal(draftCode);
      setVisualsSignal(activeCode);
    });
    if (!player) storageSet("omnisynth.visuals", activeCode);
  }

  function updateSettings(patch: Partial<Settings>): void {
    const next = sanitizeSettings({ ...settings, ...patch });
    setSettingsStore(next);
    storageSet("omnisynth.settings", JSON.stringify(next));
  }

  function pushLog(e: RunEvent): void {
    conversation.event(e);
    setLog((l) => [...l.slice(-199), { ...e, id: logId++, at: Date.now() }]);
    if (e.type === "status") setStatus(e.text);
  }

  function showToast(text: string): void {
    setToast(text);
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => setToast(null), 3200);
  }

  function changeChat(change: () => void) {
    const previous = chats.selected();
    change();
    if (previous === chats.selected()) return;
    promptRevision++;
    setPrompt(storageGet(chats.draftKey()) ?? "");
    setAttachments([]);
    setLog([]);
    setBrief(null);
    setStatus("");
    conversation.switchChat();
  }

  function savePrompt(p: string): void {
    promptRevision++;
    setPrompt(p);
    storageSet(chats.draftKey(), p);
  }

  onStudioClear(() => {
    clearTimeout(toastTimer);
    pendingSteps.clear();
    if (stepFrame && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(stepFrame);
      stepFrame = 0;
    }
    engine.clear({ purgeUnsavedTakes: true });
    batch(() => {
      promptRevision++;
      setPrompt("");
      setAttachments([]);
      setBrief(null);
      setLog([]);
      setStatus("");
      setProviders([]);
      setCredits(null);
      setToast(null);
      setEditionProducer("");
      setPlaceholderName(null);
      writeSongName("Untitled");
      setVisualsSignal(DEFAULT_VISUALS);
      setVisualsDraftSignal(null);
      setVisualsSyncVersion((v) => v + 1);
      setCurrentStep(reconcile({}));
    });
  });

  return {
    song,
    currentStep,
    visuals,
    setVisuals,
    visualsDraft,
    setVisualsDraft,
    visualsSyncVersion,
    syncProjectVisuals,
    attachments,
    setAttachments,
    prompt,
    changeChat,
    setPrompt: savePrompt,
    promptRevision: () => promptRevision,
    brief,
    setBrief,
    log,
    pushLog,
    clearLog: () => setLog([]),
    running,
    setRunning,
    status,
    setStatus,
    providers,
    setProviders,
    settings,
    updateSettings,
    settingsOpen,
    setSettingsOpen,
    visualsOpen,
    setVisualsOpen,
    sketchesOpen,
    setSketchesOpen,
    composerOpen,
    setComposerOpen,
    songName,
    setSongName,
    /** Nobody has titled this song yet, so OmniSynth may. */
    needsTitle: () => !songName().trim() || songName() === "Untitled" || songName() === placeholderName(),
    editionProducer,
    setEditionProducer,
    setToneBpm(value: number) {
      engine.setBPM(value);
      // A commit and its Undo can fit inside one 48 ms engine notification.
      // In that case reconciliation sees no change and leaves the typed text.
      setSong("bpm", engine.bpm);
    },
    toast,
    showToast,
    view,
    setView,
    mode,
    setMode,
    credits,
    setCredits,
  };
});

export type Store = typeof store;
