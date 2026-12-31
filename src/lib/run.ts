import { createRunHandle, orchestrate, DEFAULT_ORCHESTRATE_MODEL, type RunEvent, type RunHandle } from "../agent/orchestrate";
import { attachmentsForProducer, audioIsSendable, hearsAudio, isAudioRejected, perceive, DEFAULT_PERCEIVE_MODEL } from "../agent/perceive";
import { produceWithAgent } from "../agent/agent-run";
import { MixCheck, raiseMaster, type Listener } from "../agent/mix-check";
import { isAgentProviderId } from "../../shared/agents";
import { bridge, detectProviders } from "../agent/client";
import { engine } from "../engine/engine";
import { store } from "../stores/app";
import { DEFAULT_STRUDEL, strudel } from "../engine/strudel";
import { chooseStarter } from "../library/starters";
import { checkableSong, playStarter } from "../agent/tools";
import { toolContext } from "./songs";
import { projectHistory } from "./history";
import { editTone } from "./tone-history";
import { autoTitle, TITLE_NOTE } from "./song-title";
import { chats } from "./chats";
import { conversation } from "./conversation";
import { errorMessage } from "../../shared/errors";
import { onStudioLeave, studio } from "./site";
import type { ProviderId, ProviderInfo } from "../../shared/ipc";

/**
 * Drives one "generate" run: Perceive (optional) → Orchestrate, writing
 * progress into the store. Also owns provider refresh and model defaults.
 */

let activeHandle: RunHandle | null = null;

/**
 * An account the artist connected on purpose comes first, then a plan they
 * already pay for through an installed agent, then whatever else was found.
 */
export function preferredProvider(ready: ProviderInfo[]): ProviderInfo {
  const find = (ids: string[]) => ids.map((id) => ready.find((p) => p.id === id)).find(Boolean);
  const agents = ready.filter((p) => isAgentProviderId(p.id));
  return find(["ditto", "openrouter"])
    ?? agents.find((p) => p.note?.startsWith("Signed in"))
    ?? agents[0]
    ?? find(["claude-code", "codex", "opencode", "ollama", "custom"])
    ?? ready[0];
}

export async function refreshProviders(options?: { preserveSelection?: boolean }): Promise<void> {
  const list = await detectProviders();
  store.setProviders(list);
  if (options?.preserveSelection) return;
  // Until the user picks a provider explicitly, follow a preference order so
  // a better option (Ditto, OpenRouter) wins over whatever happened to be
  // detected first (e.g. Ollama).
  const auth = list.filter((p) => p.authenticated);
  const s = store.settings;
  const valid = (id: string) => auth.some((p) => p.id === id);
  if (!auth.length) return;
  const preferred = preferredProvider(auth);
  if (s.autoProvider) {
    if (s.orchestrateProvider !== preferred.id || s.perceiveProvider !== preferred.id) {
      store.updateSettings({ orchestrateProvider: preferred.id, perceiveProvider: preferred.id, orchestrateModel: "", perceiveModel: "" });
    }
  } else if (!valid(s.orchestrateProvider) || !valid(s.perceiveProvider)) {
    const keepOrchestrate = valid(s.orchestrateProvider);
    const keepPerceive = valid(s.perceiveProvider);
    store.updateSettings({
      orchestrateProvider: keepOrchestrate ? s.orchestrateProvider : preferred.id,
      perceiveProvider: keepPerceive ? s.perceiveProvider : preferred.id,
      orchestrateModel: keepOrchestrate ? s.orchestrateModel : "",
      perceiveModel: keepPerceive ? s.perceiveModel : "",
    });
  }
}

/** Budget tiers: how much the run may spend. The router balance is read live and clamps the tier down. */
const TIERS = {
  frugal: { ditto: { perceive: "z-ai/glm-5.3-flash", orchestrate: "z-ai/glm-5.3-flash" }, openrouter: { perceive: "google/gemini-3.5-flash-lite", orchestrate: "google/gemini-3.5-flash-lite" }, maxTurns: 14 },
  balanced: { ditto: { perceive: "anthropic/claude-sonnet-5.5", orchestrate: "typesafe/jev-router" }, openrouter: { perceive: "google/gemini-3.5-flash-lite", orchestrate: "typesafe/jev-router" }, maxTurns: 40 },
  lavish: { ditto: { perceive: "anthropic/claude-sonnet-5.5", orchestrate: "anthropic/claude-opus-5.5" }, openrouter: { perceive: "google/gemini-3.8-flash", orchestrate: "typesafe/jev-router" }, maxTurns: 60 },
} as const;
type Tier = keyof typeof TIERS;

/** Clamp the chosen tier by what the signed-in Ditto account can actually pay for. */
export function effectiveTier(balance: number | null | undefined): Tier {
  const wanted = store.settings.budget;
  if (balance === null || balance === undefined) return wanted;
  if (balance < 1) return "frugal";
  if (balance < 5 && wanted === "lavish") return "balanced";
  return wanted;
}

export function resolveModel(stage: "perceive" | "orchestrate", tier: Tier = store.settings.budget, attachments = store.attachments()): { provider: string; model: string; maxTurns: number } {
  const s = store.settings;
  const providerId = stage === "perceive" ? s.perceiveProvider : s.orchestrateProvider;
  const explicit = stage === "perceive" ? s.perceiveModel : s.orchestrateModel;
  const safeTier: Tier = Object.hasOwn(TIERS, tier) ? tier : "balanced";
  const info = store.providers().find((p) => p.id === providerId);
  const table = stage === "perceive" ? DEFAULT_PERCEIVE_MODEL : DEFAULT_ORCHESTRATE_MODEL;
  const tierRecord = TIERS[safeTier] as Record<string, { perceive: string; orchestrate: string } | number>;
  const tiered = Object.hasOwn(tierRecord, providerId) ? tierRecord[providerId] : undefined;
  // The studio spends credits as an app, which needs a model with a set price. A router has none.
  const tierModel = !tiered || typeof tiered !== "object" ? "" : studio && tiered[stage] === "typesafe/jev-router" ? "anthropic/claude-sonnet-5.5" : tiered[stage];
  const tableModel = Object.hasOwn(table, providerId) ? table[providerId] : "";
  // OmniSynth provisions passthrough endpoints (electron/ditto.ts). The request model overrides the endpoint default.
  // The studio never sends the sound itself, so any text model can read what it measured.
  if (!studio && stage === "perceive" && providerId === "ditto" && !explicit && attachments.some(a => a.kind === "audio")) {
    return { provider: providerId, model: "google/gemini-3.5-flash-lite", maxTurns: TIERS[safeTier].maxTurns };
  }
  const fallback = tierModel || tableModel || info?.defaultModel || (providerId === "ditto" ? "default" : "");
  return { provider: providerId, model: explicit || fallback, maxTurns: TIERS[safeTier].maxTurns };
}

/** A new project where the person asked for music rather than a question. */
export function wantsStarter(prompt: string): boolean {
  return store.mode() === "simple"
    && engine.tracks.size === 0
    && engine.deck.tracks.length === 0
    && strudel.selected() === "tone"
    && store.visualsDraft() === null
    && !strudel.isUntrustedDraft()
    && !/\?\s*$|^\s*(?:how|what|why|who|when|where|which|is|are|does|do\s+(?:you|i|we|they|he|she|it)\b|explain)\b/i.test(prompt);
}

/** Nothing of the artist's own is in the project yet, so whatever this run makes is a new song. */
export function isBlankProject(): boolean {
  if (engine.deck.tracks.length || store.visualsDraft() !== null || strudel.isUntrustedDraft()) return false;
  return strudel.selected() === "strudel" ? strudel.code().trim() === DEFAULT_STRUDEL.trim() : engine.tracks.size === 0;
}

/**
 * Who listens to the finished mix: the producer's own model when it hears audio,
 * otherwise the model the artist already uses for their attachments. Nobody else gets the song.
 */
export async function mixListener(producer: { provider: string; model: string }, tier: Tier, external = false): Promise<Listener | null> {
  // Another app's job was approved for one provider only and must never trigger automatic mix-check listening.
  if (external) return null;
  const ready = (id: string) => store.providers().some((p) => p.id === id && p.authenticated);
  if (!isAgentProviderId(producer.provider) && await hearsAudio(producer.provider as ProviderId, producer.model)) return { provider: producer.provider as ProviderId, model: producer.model };
  if (store.settings.skipPerceive) return null;
  const provider = store.settings.perceiveProvider;
  if (isAgentProviderId(provider) || !ready(provider)) return null;
  const chosen = store.settings.perceiveModel;
  const model = chosen || (provider === "ditto" || provider === "openrouter" ? (tier === "frugal" ? "google/gemini-3.5-flash-lite" : "google/gemini-4-neon") : "");
  return model && await hearsAudio(provider as ProviderId, model) ? { provider: provider as ProviderId, model } : null;
}

/** "make me a chill beat for a rainy day" → "A chill beat for a rainy day" */
export function titleFrom(prompt: string): string {
  const words = prompt.trim().split("\n")[0].replace(/^(?:hey[, ]+)?(?:can|could|would) you\s+/i, "").replace(/^(?:please\s+)?(?:make|give|create|write|play|build|generate|produce|do)\s+(?:me\s+|us\s+)?/i, "").replace(/[\s.!?]+$/, "");
  const short = words.length > 42 ? `${words.slice(0, 42).replace(/\s+\S*$/, "")}…` : words;
  return short ? short[0].toUpperCase() + short.slice(1) : "Untitled";
}

const STARTER_NOTE = `A placeholder groove began playing the moment the artist pressed Send, only so they had something to hear at once. Its tracks are in the song state. Turn it into what they asked for: change the tempo and key, and replace, rework or remove its parts one at a time so the music never stops. Nothing generic from the placeholder should be left by the end.`;

/** Tools that put music into an empty song. A question never uses them. */
const MUSIC_TOOLS = new Set(["add_track", "set_section_pattern", "evaluate_strudel", "play_studio", "studio_brief", "play_starter"]);

export function cancelRun(): void {
  activeHandle?.cancel();
}

onStudioLeave(() => cancelRun());

export async function runGenerate(input?: {
  prompt: string;
  attachments?: import("../../shared/ipc").Attachment[];
  source?: string;
  approvedProvider?: string;
  approvedPerceiveProvider?: string;
  approvedSkipPerceive?: boolean;
}): Promise<{ status: "complete" | "cancelled" | "error"; summary: string }> {
  if (store.running() !== "idle") return { status: "error", summary: "OmniSynth is already working. Wait or stop the current turn." };
  if (projectHistory.busy()) return { status:"error", summary:"Wait for the project change to finish." };
  const prompt = input?.prompt ?? store.prompt();
  const attachments = input?.attachments ?? store.attachments();
  if (!prompt.trim() && attachments.length === 0) {
    store.showToast("Type a prompt or attach something first");
    return { status: "error", summary: "Type a prompt or attach something first." };
  }
  const thread = chats.selected();
  const revision = store.promptRevision();
  store.setRunning("orchestrating");
  const handle = createRunHandle();
  activeHandle = handle;
  let outcome: "complete" | "cancelled" | "error" = "complete";
  let summary = "";

  try {
    await engine.init();
    if (handle.cancelled) throw new Error("cancelled");
    const approvedProvider = input?.approvedProvider;
    const approvedPerceiveProvider = input?.approvedPerceiveProvider;
    const approvedSkipPerceive = input?.approvedSkipPerceive;
    const assertApprovedProvider = () => {
      if (approvedProvider !== undefined && store.settings.orchestrateProvider !== approvedProvider) {
        throw Error("Selected provider changed after approval; nothing was generated.");
      }
      if (approvedPerceiveProvider !== undefined && store.settings.perceiveProvider !== approvedPerceiveProvider) {
        throw Error("Selected provider changed after approval; nothing was generated.");
      }
      if (approvedSkipPerceive === true && !store.settings.skipPerceive) {
        throw Error("Selected provider changed after approval; nothing was generated.");
      }
    };
    // Looking for AI tools can take seconds. Music does not wait for it.
    const found = refreshProviders(approvedProvider !== undefined ? { preserveSelection: true } : undefined).catch(() => undefined);
    const starting = !input && wantsStarter(prompt);
    const newSong = isBlankProject();
    if (!starting) await found;
    if (handle.cancelled) throw new Error("cancelled");
    assertApprovedProvider();
    if (thread !== chats.selected()) throw Error("Chat changed. Send again in the intended chat.");
    await conversation.begin(prompt, attachments, input ? { external: true, source: input.source } : undefined);
    if (handle.cancelled) throw new Error("cancelled");
    if (!input) {
      if (store.promptRevision() === revision) store.setPrompt("");
      store.setAttachments(store.attachments().filter((attachment) => !attachments.includes(attachment)));
    }
    store.clearLog();
    const isConnected = () => store.providers().some((p) => p.authenticated && p.id === store.settings.orchestrateProvider);
    let note = "";
    let starterError = "";
    // Sound first: something fitting plays straight away, with or without an AI.
    if (starting) {
      // Named before the sounds load, so an early export or save already has its title.
      if (store.needsTitle()) store.setSongName(titleFrom(prompt), true, true);
      const started = await playStarter(prompt, toolContext.setVisuals, !isConnected());
      if (!started.startsWith("Error")) note = STARTER_NOTE;
      else starterError = started.replace(/^Error:\s*(.)/, (_, first: string) => first.toUpperCase());
      if (handle.cancelled) {
        engine.stop();
        throw new Error("cancelled");
      }
    }
    await found;
    if (handle.cancelled) throw new Error("cancelled");
    if (thread !== chats.selected()) throw Error("Chat changed. Send again in the intended chat.");
    assertApprovedProvider();
    const connected = isConnected();
    if (!connected && !input) {
      summary = studio
        ? "Producer needs your permission to use Ditto credits. Open Settings to allow it. Everything else in the studio works without it."
        : note
        ? `Here’s ${chooseStarter(prompt).starter.mood}. Tap a part to take it out or bring it back, and tap the squares to change its rhythm. To shape the song by describing it, choose your AI.`
        : starterError
          ? `${starterError} To change this song by describing it, choose your AI: the Claude, ChatGPT, Gemini or Cursor plan you already have works.`
          : "I can play you something new any time. To change this song by describing it, choose your AI: the Claude, ChatGPT, Gemini or Cursor plan you already have works.";
      store.pushLog({ type: "assistant", text: summary });
      return { status: "complete", summary };
    }
    if (input) store.pushLog({ type: "status", text: `Job from ${(input.source || "another app").slice(0, 80)}` });
    // Credit-aware: read the router balance only when this run can spend Ditto credits.
    const usesDitto =
      store.settings.orchestrateProvider === "ditto" ||
      (!store.settings.skipPerceive &&
        store.settings.perceiveProvider === "ditto" &&
        // It describes attachments, and may listen to the finished mix unless another app sent the job.
        (!input || (!isAgentProviderId(store.settings.orchestrateProvider) && attachments.length > 0)));
    const credits = usesDitto ? ((await bridge()?.ditto.credits().catch(() => null)) ?? null) : null;
    // Only a stage that spends Ditto credits is clamped by the Ditto balance.
    const perceiveTier = effectiveTier(store.settings.perceiveProvider === "ditto" ? credits?.balance : null);
    const tier = effectiveTier(store.settings.orchestrateProvider === "ditto" ? credits?.balance : null);
    if (usesDitto) store.setCredits(credits ?? null);
    if (tier !== store.settings.budget) store.pushLog({ type: "status", text: `Balance ${credits?.balance?.toFixed(2)} ${credits?.currency ?? ""} — running ${tier} instead of ${store.settings.budget}` });

    let brief = input ? null : store.brief();
    // Text chat goes directly to the producer, including ordinary questions.
    // Perception interprets attachments; an existing UI brief remains optional.
    // An installed agent looks at attachments itself.
    const agent = isAgentProviderId(store.settings.orchestrateProvider);
    const wantsPerceive = !agent && !store.settings.skipPerceive && attachments.length > 0;
    assertApprovedProvider();
    const { provider, model, maxTurns } = resolveModel("orchestrate", tier);
    // A producer that can hear gets the recording itself: a brief in between only loses detail.
    const direct = !agent && audioIsSendable(attachments) && await hearsAudio(provider as ProviderId, model);
    if (handle.cancelled) throw new Error("cancelled");
    const audioRefused = () => new Error(`${model || provider} can't use this audio directly. Turn perception back on in Settings, or pick a producer model that accepts audio and attach WAV or MP3.`);
    if (!agent && !direct && !wantsPerceive && attachments.some((a) => a.kind === "audio")) throw audioRefused();
    const describeAttachments = async () => {
      assertApprovedProvider();
      store.setRunning("perceiving");
      const { provider, model } = resolveModel("perceive", perceiveTier, attachments);
      if (!model) throw new Error(`No model selected for ${provider}; pick a perception model in Settings.`);
      store.pushLog({ type: "status", text: `Perceiving with ${model || provider}…` });
      brief = await perceive({ provider: provider as never, model, prompt, attachments, signal: handle });
      if (handle.cancelled) throw new Error("cancelled");
      if (thread !== chats.selected()) throw Error("Chat changed. Send again in the intended chat.");
      if (!input) store.setBrief(brief);
      autoTitle(brief.title);
      store.pushLog({ type: "assistant", text: `Brief: ${brief.title} — ${brief.bpm} BPM, ${brief.key} ${brief.scale}; ${brief.mood.slice(0, 3).join(", ")}` });
      store.setRunning("orchestrating");
    };
    // An earlier brief describes something else.
    if (direct) brief = null;
    else if (wantsPerceive) await describeAttachments();

    assertApprovedProvider();
    if (!model && !agent) throw new Error(`No model selected for ${provider}; pick a producer model in Settings.`);
    if (!agent) store.pushLog({ type: "status", text: `Producing with ${model || provider} (${tier})…` });
    const history = input ? [] : await conversation.context();
    let acted = false;
    let madeMusic = false;
    const onEvent = (event: RunEvent) => {
      if (event.type === "tool_call") acted = true;
      if (event.type === "tool_result" && event.ok && MUSIC_TOOLS.has(event.tool ?? "")) madeMusic = true;
      if (thread === chats.selected()) return store.pushLog(event);
      // A confirmed project tool just changed the active project. Keep its
      // result on the original turn and stop before executing another call.
      conversation.event(event);
      handle.cancel();
      throw Error("cancelled");
    };
    // Read at each attempt: a brief written in between may have titled the song.
    const turnNote = () => [note, store.needsTitle() ? TITLE_NOTE : ""].filter(Boolean).join("\n\n");
    // External jobs block `check_mix` via EXTERNAL_JOB_BLOCKED_TOOLS and must never trigger
    // automatic offline renders or extra multimodal mix-listening calls via `MixCheck.beforeDone()`.
    const mixCheck = input
      ? undefined
      : new MixCheck({
          song: checkableSong, newSong, prompt,
          listener: await mixListener({ provider, model }, perceiveTier, false),
          onStatus: (text) => onEvent({ type: "status", text }),
          onRequest: (id) => { handle.requestId = id; },
          cancelled: () => handle.cancelled,
          raise: (db) => editTone(() => engine.setMasterFx(raiseMaster(engine.exportSong("").masterFx ?? [], db))),
        });
    const shared = { mixCheck, provider: provider as ProviderId, model, prompt, ctx: toolContext, onEvent, handle, history, allowHistory: !input, onMessages: conversation.messages };
    if (agent) summary = await produceWithAgent({ ...shared, note: turnNote(), brief, attachments });
    else {
      const attached = direct ? await attachmentsForProducer(attachments) : undefined;
      if (attached) store.pushLog({ type: "status", text: `${model} is listening to your audio directly…` });
      try {
        summary = await orchestrate({ ...shared, note: turnNote(), brief, attached, maxTurns });
        // Dropped only now, so a failed run leaves the artist's brief alone.
        if (direct && !input) store.setBrief(null);
      } catch (error) {
        // Some accounts and endpoints refuse audio even though the model supports it.
        if (!attached || acted || handle.cancelled || !isAudioRejected(errorMessage(error))) throw error;
        if (!wantsPerceive) throw audioRefused();
        store.pushLog({ type: "status", text: `${model} could not take the audio here. Describing it first instead…` });
        await describeAttachments();
        assertApprovedProvider();
        summary = await orchestrate({ ...shared, note: turnNote(), brief, maxTurns });
      }
    }
    // Last resort when the producer made music without titling it. Still a placeholder, so the next prompt asks again.
    if (madeMusic && thread === chats.selected()) autoTitle(titleFrom(prompt), true);
    if (!store.log().some((event) => (event.type === "done" || event.type === "assistant") && event.text === summary)) store.pushLog({ type: "assistant", text: summary });
    if (usesDitto) void bridge()?.ditto.credits().then((c) => store.setCredits(c)).catch(() => undefined);
    store.setStatus("");
    // The simple view already shows the reply.
    if (store.mode() !== "simple") store.showToast(summary.length > 160 ? `${summary.slice(0, 160)}…` : summary);
  } catch (err) {
    const msg = errorMessage(err);
    outcome = handle.cancelled || msg === "cancelled" ? "cancelled" : "error";
    summary = outcome === "cancelled" ? "Cancelled." : msg;
    if (outcome !== "cancelled") {
      store.pushLog({ type: "error", text: msg });
      if (store.mode() !== "simple") store.showToast(msg.length > 200 ? `${msg.slice(0, 200)}…` : msg);
    } else if (thread === chats.selected()) {
      store.pushLog({ type: "status", text: "Cancelled." });
    }
  } finally {
    await conversation.finish(outcome).catch(() => store.showToast("Chat history could not be saved. Keep this window open."));
    store.setRunning("idle");
    store.setStatus("");
    activeHandle = null;
  }
  return { status: outcome, summary };
}
