import { agentInstanceId, isAgentProviderId } from "../../shared/agents";
import type { Attachment, BridgeCall, BridgeGenerateArgs } from "../../shared/ipc";
import { formatGenerateConsent } from "../../shared/consent";
import { parseProjectLink } from "../../shared/project";
import { bridge as desktopBridge } from "../agent/client";
import { agentTools, executeAgentTool, isAgentRun } from "../agent/agent-run";
import { compactState, confirmProjectTool, executeTool, toolDefinitions } from "../agent/tools";
import { engine } from "../engine/engine";
import { DEFAULT_STRUDEL, strudel } from "../engine/strudel";
import { DEFAULT_VISUALS, store } from "../stores/app";
import { describeTarget } from "./project-files";
import { fresh } from "./projects";
import { refreshProviders, runGenerate } from "./run";
import { findSavedSongKeyByName, toolContext } from "./songs";

const privateHistoryTool = (name: string) => name === "search_conversation_history" || name === "read_conversation_turn";

/** Require interactive user confirmation for destructive or external-fetch project actions dispatched via the bridge. */
export function confirmBridgeToolCall(
  name: string,
  args: Record<string, unknown>,
  confirmFn?: (message: string) => boolean,
  target?: string,
): void {
  if (name === "record_audio") {
    if (confirmFn?.("Another app on this computer wants OmniSynth to record from your microphone. Allow it?")) return;
    throw new Error("Declined in OmniSynth: the user did not allow recording.");
  }
  if (name === "list_microphones") {
    if (confirmFn?.("Another app on this computer wants to see which microphones you have connected. Allow it?")) return;
    throw new Error("Declined in OmniSynth: the user did not share the microphone list.");
  }
  if (name === "save_song") {
    if (args.confirm !== true || typeof args.name !== "string" || !args.name.trim()) return;
    const cleanName = args.name.trim().slice(0, 200);
    const existing =
      findSavedSongKeyByName(cleanName) !== null ||
      (typeof localStorage !== "undefined" && toolContext.listSongs().some((s) => s.name === cleanName));
    if (!existing) return;
    if (!confirmProjectTool(name, { ...args, name: cleanName, overwrite: true }, confirmFn, "An external bridge client")) {
      throw new Error("Declined in OmniSynth: the user did not approve this project action.");
    }
    return;
  }
  if (
    name !== "new_project" &&
    name !== "import_project_link" &&
    name !== "load_song" &&
    name !== "open_project" &&
    name !== "restore_project_version" &&
    !(name === "project_link" && args.managed === true)
  ) {
    return;
  }
  if (name === "import_project_link" && args.confirm === true && typeof args.link === "string" && args.link.trim()) {
    // Reject invalid or oversized links before rendering any blocking native confirmation dialog.
    parseProjectLink(args.link);
  }
  if (!confirmProjectTool(name, args, confirmFn, "An external bridge client", target)) {
    throw new Error("Declined in OmniSynth: the user did not approve this project action.");
  }
}

/**
 * Renderer side of the OmniSynth bridge: executes requests that arrive from
 * other local apps (Ditto Desktop) through the main process, and accepts
 * omnisynth://generate deep links.
 */

/**
 * Every externally triggered generation (an authenticated bridge call from
 * another local app, or an omnisynth:// deep link that any web page can open)
 * spends the user's provider credits, so the person at the window approves
 * each one. Only the disposable QA profile pre-approves (bridge.qaAutoConsent).
 */
export function hasExistingSongState(): boolean {
  const engineState = engine.getState();
  const trimmedStrudel = strudel.code().trim();
  return (
    engine.tracks.size > 0 ||
    engine.sections.size > 0 ||
    engineState.audioTracks.length > 0 ||
    engineState.masterFx.length > 0 ||
    engineState.customPatches.length > 0 ||
    strudel.status().playing ||
    strudel.captureProject().tempo != null ||
    (trimmedStrudel !== "" && trimmedStrudel !== DEFAULT_STRUDEL.trim()) ||
    store.visuals().trim() !== DEFAULT_VISUALS.trim() ||
    store.visualsDraft() !== null ||
    store.brief() !== null ||
    store.attachments().length > 0
  );
}

function providerDisplayName(providerId: string): string {
  return store.providers().find((p) => p.id === providerId)?.label || (isAgentProviderId(providerId) ? agentInstanceId(providerId) : providerId);
}

function consent(
  args: BridgeGenerateArgs,
  via: "bridge" | "deep link",
  providerId = store.settings.orchestrateProvider,
  perceiveProviderId = store.settings.perceiveProvider,
  skipPerceive = store.settings.skipPerceive,
): boolean {
  // Disposable QA runs may auto-approve authenticated local bridge calls, never external deep links.
  if (via === "bridge" && desktopBridge()?.qaAutoConsent) return true;
  const isAgent = isAgentProviderId(providerId);
  const agentName = isAgent ? providerDisplayName(providerId) : undefined;
  const providerName = !isAgent ? providerDisplayName(providerId) : undefined;
  const hasAttachments = Boolean(args.attachmentPaths?.length || args.attachments?.length);
  const perceiveProviderName =
    !isAgent && !skipPerceive && hasAttachments && perceiveProviderId && perceiveProviderId !== providerId
      ? providerDisplayName(perceiveProviderId)
      : undefined;
  return window.confirm(
    formatGenerateConsent(
      {
        prompt: args.prompt,
        source: args.source,
        mode: args.mode,
        attachmentPaths: args.attachmentPaths,
        inlineAttachments: args.attachments,
        agentName,
        providerName,
        perceiveProviderName,
      },
      via,
      hasExistingSongState(),
    ),
  );
}

let externalGeneratePending = 0;
const activeStrudelEvals = new Set<Promise<unknown>>();

async function generate(args: BridgeGenerateArgs, via: "bridge" | "deep link"): Promise<{ summary: string; state: Record<string, unknown> }> {
  if (!args || typeof args !== "object" || typeof args.prompt !== "string") {
    throw new Error("A string prompt is required.");
  }
  externalGeneratePending++;
  try {
    await engine.init();
    // Wait for any already-running newest-wins `evaluate_strudel` calls to settle before
    // checking song state, prompting consent, or resetting Strudel/engine state.
    while (activeStrudelEvals.size > 0) {
      await Promise.allSettled([...activeStrudelEvals]);
    }
    if (store.running() !== "idle") throw new Error("OmniSynth is already generating; try again when the current run finishes.");
    if (!args.prompt.trim() && !(args.attachments?.length) && !(args.attachmentPaths?.length)) {
      throw new Error("A prompt or attachment is required.");
    }
    // Refresh detected providers before showing consent so the dialog names the
    // exact provider/agent (and any distinct perception provider) that will run,
    // then pin those choices through execution.
    await refreshProviders().catch(() => undefined);
    if (store.running() !== "idle") throw new Error("OmniSynth is already generating; try again when the current run finishes.");
    const approvedProvider = store.settings.orchestrateProvider;
    const approvedPerceiveProvider = store.settings.perceiveProvider;
    const approvedSkipPerceive = store.settings.skipPerceive;
    if (!consent(args, via, approvedProvider, approvedPerceiveProvider, approvedSkipPerceive)) {
      throw new Error("Declined in OmniSynth: the user did not approve this generation.");
    }
    const expectedAttachmentCount = args.attachmentPaths?.length ?? 0;
    let grantedAttachments: Attachment[] = [];
    if (expectedAttachmentCount > 0) {
      if (!args.attachmentGrantId) {
        throw new Error("Attachment grant is missing for consented files; nothing was generated.");
      }
      const bridge = desktopBridge();
      if (!bridge) throw new Error("Attachment grant could not be read: desktop bridge is unavailable.");
      grantedAttachments = await bridge.bridge.readGenerateAttachments(args.attachmentGrantId);
      if (grantedAttachments.length !== expectedAttachmentCount) {
        throw new Error(`Attachment grant could not be read: got ${grantedAttachments.length} of ${expectedAttachmentCount} consented files.`);
      }
    }
    // Re-check after consent/attachment awaits so an in-progress UI run is never cleared.
    if (store.running() !== "idle") throw new Error("OmniSynth is already generating; try again when the current run finishes.");
    if (
      store.settings.orchestrateProvider !== approvedProvider ||
      store.settings.perceiveProvider !== approvedPerceiveProvider ||
      (approvedSkipPerceive && !store.settings.skipPerceive)
    ) {
      throw new Error("Selected provider changed after approval; nothing was generated.");
    }
    const attachments = [...grantedAttachments, ...(args.attachments ?? [])];
    if (args.mode === "new") {
      await fresh();
      store.setBrief(null);
    }
    const result = await runGenerate({
      prompt: args.prompt,
      attachments,
      source: typeof args.source === "string" ? args.source : undefined,
      approvedProvider,
      approvedPerceiveProvider,
      approvedSkipPerceive,
    });
    if (result.status === "error") throw new Error(result.summary);
    return { summary: result.summary, state: compactState(engine.getState()) };
  } finally {
    externalGeneratePending = Math.max(0, externalGeneratePending - 1);
  }
}

/** Maximum concurrent/queued external `omnisynth://generate` deep-link requests in the renderer. */
export const MAX_QUEUED_DEEP_LINK_GENERATES = 1;
/** Maximum concurrent/queued bridge `generate` requests in the renderer (matches main-process cap). */
export const MAX_QUEUED_BRIDGE_GENERATES = 2;

/** Guard against unbounded deep-link consent dialog queueing on the shared bridge queue. */
export function createDeepLinkQueueGuard(maxQueued = MAX_QUEUED_DEEP_LINK_GENERATES) {
  let pending = 0;
  return {
    tryAcquire(): (() => void) | null {
      if (pending >= maxQueued) return null;
      pending++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        pending = Math.max(0, pending - 1);
      };
    },
    pendingCount: () => pending,
  };
}

/** Bridge edits run one at a time: two calls must not interleave on the shared engine across awaits. */
let bridgeQueue: Promise<unknown> = Promise.resolve();
function serialize<T>(work: () => Promise<T>): Promise<T> {
  const next = bridgeQueue.then(work, work);
  bridgeQueue = next.catch(() => {});
  return next;
}
/** Active producer-agent tool calls serialize independently so external generate jobs cannot deadlock bridgeQueue. */
let agentToolQueue: Promise<unknown> = Promise.resolve();
function serializeAgent<T>(work: () => Promise<T>): Promise<T> {
  const next = agentToolQueue.then(work, work);
  agentToolQueue = next.catch(() => {});
  return next;
}

export function installBridgeHandlers(): () => void {
  const b = desktopBridge();
  if (!b) return () => {};
  const deepLinkGuard = createDeepLinkQueueGuard();
  const bridgeGenerateGuard = createDeepLinkQueueGuard(MAX_QUEUED_BRIDGE_GENERATES);
  const offCall = b.bridge.onCall(async (call: BridgeCall) => {
    switch (call.kind) {
      case "tools":
        if (call.agentRun) return agentTools(call.agentRun).map((t) => ({ name: t.function.name, description: t.function.description, parameters: t.function.parameters }));
        return toolDefinitions().filter((t) => !privateHistoryTool(t.function.name)).map((t) => ({ name: t.function.name, description: t.function.description, parameters: t.function.parameters }));
      case "state":
        await engine.init();
        return compactState(engine.getState());
      case "tool": {
        if (call.agentRun) {
          const runId = call.agentRun;
          if (!isAgentRun(runId)) throw new Error("This session has ended. Stop here.");
          if (call.args !== undefined && call.args !== null && (typeof call.args !== "object" || Array.isArray(call.args))) throw new Error("tool arguments must be a JSON object");
          return serializeAgent(() => executeAgentTool(runId, call.name ?? "", (call.args as Record<string, unknown>) ?? {}));
        }
        if (privateHistoryTool(call.name ?? "")) throw new Error("Conversation history is private to the local Producer chat.");
        if (call.args !== undefined && call.args !== null && (typeof call.args !== "object" || Array.isArray(call.args))) {
          throw new Error("tool arguments must be a JSON object");
        }
        const run = async () => {
          // The Producer (or a pending external generate consent/attachment/reset flow) is
          // editing the same engine; an external tool call mid-flow would race it.
          if (externalGeneratePending > 0 || store.running() !== "idle") {
            throw new Error("OmniSynth is generating; tool calls are accepted when the current run finishes.");
          }
          await engine.init();
          // Re-check after awaiting `engine.init()` so a concurrent `generate()` that started
          // during initialization is never overlapped by an unserialized `evaluate_strudel`.
          if (externalGeneratePending > 0 || store.running() !== "idle") {
            throw new Error("OmniSynth is generating; tool calls are accepted when the current run finishes.");
          }
          const toolName = call.name ?? "";
          const toolArgs = (call.args as Record<string, unknown>) ?? {};
          let target: string | undefined;
          if ((toolName === "open_project" || toolName === "restore_project_version") && toolArgs.confirm === true) {
            const keyField = toolName === "open_project" ? "id" : "version";
            if (typeof toolArgs[keyField] === "string" && toolArgs[keyField].trim()) {
              target = await describeTarget(toolName, toolArgs[keyField]);
            }
          }
          let bridgeProjectActionApproved = false;
          confirmBridgeToolCall(toolName, toolArgs, (prompt) => {
            const approved =
              typeof window !== "undefined" && typeof window.confirm === "function" && window.confirm(prompt) === true;
            bridgeProjectActionApproved = approved;
            return approved;
          }, target);
          const execPromise = executeTool(toolName, toolArgs, {
            ...toolContext,
            confirmProjectTool: () => bridgeProjectActionApproved,
            projectToolActor: "An external bridge client",
          });
          if (call.name === "evaluate_strudel") {
            activeStrudelEvals.add(execPromise);
            try {
              return await execPromise;
            } finally {
              activeStrudelEvals.delete(execPromise);
            }
          }
          return execPromise;
        };
        // evaluate_strudel is newest-wins by design (a later evaluation supersedes an
        // earlier one still running), so it must not wait behind it in the queue.
        const result = await (call.name === "evaluate_strudel" ? run() : serialize(run));
        if (call.name !== "done" && result.startsWith("Error")) throw new Error(result.replace(/^Error:?\s*/, ""));
        store.pushLog({ type: "tool_call", text: `${call.name} (via bridge)`, tool: call.name });
        store.pushLog({ type: "tool_result", text: result.length > 300 ? `${result.slice(0, 300)}…` : result, tool: call.name, ok: true });
        return result;
      }
      case "generate": {
        const args = call.args;
        if (args === null || typeof args !== "object" || Array.isArray(args) || !("prompt" in args) || typeof args.prompt !== "string") {
          throw new Error("generate requires a string prompt");
        }
        if ("attachments" in args && args.attachments !== undefined && !Array.isArray(args.attachments)) {
          throw new Error("generate attachments must be an array");
        }
        const release = bridgeGenerateGuard.tryAcquire();
        if (!release) {
          throw new Error("Another generation request is already queued in OmniSynth.");
        }
        // Serialize external generates on the bridge queue so concurrent bridge/deep-link jobs never race consent or engine.clear().
        return serialize(() => generate(args as BridgeGenerateArgs, "bridge")).finally(release);
      }
      default:
        throw new Error(`unknown bridge call ${(call as { kind: string }).kind}`);
    }
  });
  const offGenerate = b.bridge.onGenerateRequest((args) => {
    const release = deepLinkGuard.tryAcquire();
    if (!release) {
      store.showToast("Another deep-link generation request is already pending in OmniSynth.");
      return;
    }
    store.setComposerOpen(true);
    // Serialize with bridge edits and other external generate requests.
    void serialize(() => generate(args, "deep link"))
      .catch((err) => store.showToast((err as Error).message))
      .finally(release);
  });
  return () => {
    offCall();
    offGenerate();
  };
}
