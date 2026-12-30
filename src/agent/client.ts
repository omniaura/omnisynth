import { isAgentProviderId } from "../../shared/agents";
import { errorMessage } from "../../shared/errors";
import { readBoundedResponseJson, readBoundedResponseText } from "../../shared/http";
import type { ChatRequest, ChatResponse, ModelInfo, OmniSynthBridge, ProviderId, ProviderInfo } from "../../shared/ipc";
import { redactSecrets } from "../../shared/redact";
import { studio } from "../lib/site";
import { dittoProblem, fitMessages } from "../web/producer";

/**
 * Thin wrapper over the desktop bridge. In Electron every call goes through
 * the main process; in a plain browser (vite dev without electron) we fall
 * back to direct fetch so the UI still works for quick iteration.
 */

export function bridge(): OmniSynthBridge | undefined {
  return window.omnisynth;
}

/** The desktop app's own bridge. In the browser studio, models are called from here. */
function desktop(): OmniSynthBridge | undefined {
  return window.omnisynth?.platform === "web" ? undefined : window.omnisynth;
}

export function isDesktop(): boolean {
  return Boolean(desktop());
}

const BROWSER_BASES: Partial<Record<ProviderId, string>> = {
  openrouter: "https://openrouter.ai/api/v1",
  ditto: "https://router.heyditto.ai/v1",
  ollama: "http://127.0.0.1:11434/v1",
};

/**
 * Browser mode (vite dev without Electron) keeps provider keys in memory only:
 * persistent storage would leave them readable by any script on the origin
 * after the tab closes. Keys stored there by older builds are removed.
 */
const browserKeys = new Map<ProviderId, string>();
try {
  for (const id of Object.keys(BROWSER_BASES)) localStorage.removeItem(`omnisynth.browserKey.${id}`);
} catch {
  /* storage unavailable */
}

/** The browser studio calls Ditto, and only Ditto, with the signed-in account. That replaces a token when it runs out. */
type SignedInSender = (url: string, init: RequestInit, onToken?: (token: string) => void) => Promise<Response>;
let sendToDitto: SignedInSender = (url, init) => fetch(url, init);
let activeDittoToken: () => string = () => "";
export function signedInFetch(request: SignedInSender, token?: () => string): void {
  sendToDitto = request;
  activeDittoToken = token ?? (() => "");
}
const sender = (provider: ProviderId): SignedInSender => studio && provider === "ditto" ? sendToDitto : (url, init) => fetch(url, init);
const activeSecret = (provider: ProviderId): string => (studio && provider === "ditto" ? activeDittoToken() : "") || browserKey(provider);

function trackRequestSecrets(provider: ProviderId, key: string) {
  const used = new Set<string>();
  const record = (secret: string) => { if (secret) used.add(secret); };
  record(key);
  record(activeSecret(provider));
  return {
    record,
    all(): string[] {
      record(browserKey(provider));
      record(activeSecret(provider));
      return [...used];
    },
  };
}

function browserKey(provider: ProviderId): string {
  return browserKeys.get(provider) ?? "";
}

/** Set (or clear, with an empty key) a provider key for this browser-mode session. */
export function setBrowserKey(provider: ProviderId, key: string): void {
  if (key) browserKeys.set(provider, key);
  else browserKeys.delete(provider);
}

export async function detectProviders(): Promise<ProviderInfo[]> {
  const b = bridge();
  if (b) return b.providers.detect();
  return Promise.all((Object.keys(BROWSER_BASES) as ProviderId[]).map(async (id) => {
    let authenticated = Boolean(browserKey(id));
    if (id === "ollama") {
      try {
        const res = await fetch("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(800) });
        authenticated = res.ok;
      } catch {
        authenticated = false;
      }
    }
    return {
      id,
      label: id,
      baseUrl: BROWSER_BASES[id]!,
      authenticated,
      note: "browser mode: key kept for this session only",
    };
  }));
}

const browserInflight = new Map<string, AbortController>();

export async function chat(req: ChatRequest): Promise<ChatResponse> {
  const b = desktop();
  if (b) return b.inference.chat(req);
  const base = Object.hasOwn(BROWSER_BASES, req.provider) ? BROWSER_BASES[req.provider] : undefined;
  if (!base) throw new Error(`provider ${req.provider} unavailable in browser mode`);
  const controller = new AbortController();
  if (req.requestId) browserInflight.set(req.requestId, controller);
  const key = browserKey(req.provider);
  const secrets = trackRequestSecrets(req.provider, key);
  try {
    const signedIn = studio && req.provider === "ditto";
    if (req.provider !== "ollama" && !key && !signedIn) throw new Error(`${req.provider} is not configured: add a key in Settings`);
    const messages = signedIn ? fitMessages(req.messages, req.tools) : req.messages;
    const res = await sender(req.provider)(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(signedIn ? {} : { Authorization: `Bearer ${key || "ollama"}` }) },
      body: JSON.stringify({ model: req.model, messages, tools: req.tools, tool_choice: req.tools ? (req.tool_choice ?? "auto") : undefined, temperature: req.temperature, max_tokens: req.max_tokens, response_format: req.response_format }),
      redirect: "error",
      // Same 10-minute bound as the desktop path, still cancellable.
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60 * 1000)]),
    }, secrets.record);
    const text = await readBoundedResponseText(res);
    const problem = signedIn && !res.ok ? dittoProblem(res.status, text) : null;
    if (problem) throw new Error(problem);
    if (!res.ok) throw new Error(`${req.provider}: HTTP ${res.status} ${redactSecrets(text, ...secrets.all()).slice(0, 500)}`);
    const data = JSON.parse(text) as { choices?: Array<{ message: ChatResponse["message"]; finish_reason?: string }> };
    const choice = data.choices?.[0];
    if (!choice?.message) throw new Error(`${req.provider} returned no choices`);
    return { message: choice.message, finish_reason: choice.finish_reason };
  } catch (err) {
    if (typeof err === "object" && err !== null && "name" in err && err.name === "TimeoutError") {
      throw new Error(`${req.provider}: no response within 10 minutes`);
    }
    if (typeof err === "object" && err !== null && "name" in err && err.name === "AbortError") {
      throw new Error("cancelled");
    }
    throw new Error(redactSecrets(errorMessage(err), ...secrets.all()));
  } finally {
    if (req.requestId && browserInflight.get(req.requestId) === controller) browserInflight.delete(req.requestId);
  }
}

export async function cancelChat(requestId: string): Promise<void> {
  const b = desktop();
  if (b) {
    await b.inference.cancel(requestId);
    return;
  }
  browserInflight.get(requestId)?.abort();
}

export async function listModels(provider: ProviderId): Promise<ModelInfo[]> {
  // An installed agent picks its own default; a name can be typed in Settings.
  if (isAgentProviderId(provider)) return [];
  const b = desktop();
  if (b) return b.inference.models(provider);
  const base = Object.hasOwn(BROWSER_BASES, provider) ? BROWSER_BASES[provider] : undefined;
  if (!base) return [];
  const key = browserKey(provider);
  const secrets = trackRequestSecrets(provider, key);
  let res: Response;
  try {
    res = await sender(provider)(`${base}/models`, { headers: { Accept: "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) }, redirect: "error", signal: AbortSignal.timeout(10000) }, secrets.record);
  } catch (err) {
    throw new Error(`${provider} /models failed: ${redactSecrets(errorMessage(err), ...secrets.all())}`);
  }
  if (!res.ok) throw new Error(`${provider} /models: HTTP ${res.status}`);
  const data = await readBoundedResponseJson<{ data?: Array<{ id: string; name?: string; architecture?: { input_modalities?: unknown } }> }>(res, 8 * 1024 * 1024);
  return (data.data ?? []).map((m) => {
    const mods = m.architecture?.input_modalities;
    return { id: m.id, name: m.name, inputModalities: Array.isArray(mods) ? mods.filter((x): x is string => typeof x === "string") : undefined };
  });
}

export function newRequestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
