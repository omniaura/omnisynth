import { createRouter, ROUTER_BASE } from "@heyditto/sdk";
import { errorMessage } from "../shared/errors";
import { readBoundedResponseText } from "../shared/http";
import type { ChatRequest, ChatResponse, ModelInfo, ProviderId } from "../shared/ipc";
import { requestPinnedJson } from "../shared/pinned-http";
import { redactSecrets } from "../shared/redact";
import { buildBoundedChatBody, isBlockedLoopbackPortUrl } from "./ipc-guard";
import { resolveProvider } from "./providers";

/**
 * OpenAI-compatible chat proxy. Runs in the main process so keys stay out of
 * the renderer and CORS never applies. Every provider we support (Ditto
 * Router, OpenRouter, Ollama, coding-agent gateways) speaks /v1/chat/completions.
 */

const MAX_INFLIGHT_CHATS = 64;
const MAX_MODELS_LIST = 4096;
const MAX_CHAT_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_MODELS_RESPONSE_BYTES = 8 * 1024 * 1024;

const inflight = new Map<string | symbol, AbortController>();

export function cancelChat(requestId: string): void {
  inflight.get(requestId)?.abort();
  inflight.delete(requestId);
}

function toPinnedResponse(res: { status: number; text: string }): Response {
  const nullBody = res.status === 204 || res.status === 205 || res.status === 304;
  return new Response(nullBody ? null : res.text, { status: res.status });
}

function createPinnedFetchTransport(
  label: string,
  maxBytes: number,
  timeoutMs: number,
  blockedPorts?: ReadonlyArray<number | null | undefined>,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const rawHeaders = init?.headers;
    const headers: Record<string, string> = {};
    if (rawHeaders instanceof Headers) {
      rawHeaders.forEach((value, key) => {
        headers[key] = value;
      });
    } else if (Array.isArray(rawHeaders)) {
      for (const [key, value] of rawHeaders) headers[key] = value;
    } else if (rawHeaders && typeof rawHeaders === "object") {
      for (const [key, value] of Object.entries(rawHeaders)) {
        if (typeof value === "string") headers[key] = value;
      }
    }
    const pinned = await requestPinnedJson({
      url,
      label,
      method: init?.method ?? "GET",
      headers,
      body: typeof init?.body === "string" ? init.body : undefined,
      maxBytes,
      timeoutMs,
      signal: init?.signal ?? undefined,
      blockedLoopbackPorts: blockedPorts,
    });
    return toPinnedResponse(pinned);
  }) as typeof fetch;
}

async function post(
  id: ProviderId,
  provider: Awaited<ReturnType<typeof resolveProvider>>,
  serializedBody: string,
  signal: AbortSignal,
  blockedPorts?: ReadonlyArray<number | null | undefined>,
): Promise<Response> {
  const timeoutSignal = AbortSignal.any([signal, AbortSignal.timeout(10 * 60 * 1000)]);
  try {
    if (id === "ditto" && provider.baseUrl === ROUTER_BASE) {
      const pinnedTransport = createPinnedFetchTransport(
        "DITTO_ROUTER_BASE",
        MAX_CHAT_RESPONSE_BYTES,
        10 * 60 * 1000,
        blockedPorts,
      );
      return await createRouter(provider.apiKey ?? "", pinnedTransport).postSerialized(serializedBody, timeoutSignal);
    }
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
      ...(provider.headers ?? {}),
    };
    let label = `${id} provider base URL`;
    if (id === "ditto") label = "DITTO_ROUTER_BASE";
    const pinned = await requestPinnedJson({
      url: `${provider.baseUrl}/chat/completions`,
      label,
      method: "POST",
      headers,
      body: serializedBody,
      maxBytes: MAX_CHAT_RESPONSE_BYTES,
      timeoutMs: 10 * 60 * 1000,
      signal: timeoutSignal,
      blockedLoopbackPorts: blockedPorts,
    });
    return toPinnedResponse(pinned);
  } catch (err) {
    const wrapped = new Error(redactSecrets(errorMessage(err), provider.apiKey));
    if (err instanceof Error && err.name) wrapped.name = err.name;
    throw wrapped;
  }
}

async function readRedactedResponseText(res: Response, maxBytes: number, secret?: string): Promise<string> {
  try {
    return await readBoundedResponseText(res, maxBytes);
  } catch (err) {
    const wrapped = new Error(redactSecrets(errorMessage(err), secret));
    if (err instanceof Error && err.name) wrapped.name = err.name;
    throw wrapped;
  }
}

export interface InferenceRequestOptions {
  blockedPorts?: ReadonlyArray<number | null | undefined>;
}

export async function chat(req: ChatRequest, opts?: InferenceRequestOptions): Promise<ChatResponse> {
  const { body, serialized } = buildBoundedChatBody(req);
  const controller = new AbortController();
  const inflightKey: string | symbol = req.requestId || Symbol("anon-chat");
  const existing = req.requestId ? inflight.get(req.requestId) : undefined;
  if (existing) existing.abort();
  else if (inflight.size >= MAX_INFLIGHT_CHATS) throw new Error("too many concurrent inference requests");
  inflight.set(inflightKey, controller);
  let provider: Awaited<ReturnType<typeof resolveProvider>>;
  try {
    provider = await resolveProvider(req.provider);
    if (opts?.blockedPorts?.length && isBlockedLoopbackPortUrl(provider.baseUrl, opts.blockedPorts)) {
      throw new Error("Inference provider URL cannot target OmniSynth's own local bridge or QA debugging port.");
    }
  } catch (error) {
    if (inflight.get(inflightKey) === controller) inflight.delete(inflightKey);
    throw error;
  }

  try {
    let res = await post(req.provider, provider, serialized, controller.signal, opts?.blockedPorts);
    let text = await readRedactedResponseText(res, MAX_CHAT_RESPONSE_BYTES, provider.apiKey);
    // Retry once without sampling params when the model rejects them.
    if (res.status === 400 && /(?:temperature|top_p).{0,80}(?:unsupported|not supported|does not support|not allowed|unrecognized|unknown)|(?:unsupported|not supported|does not support|not allowed|unrecognized|unknown).{0,80}(?:temperature|top_p)/i.test(text) && "temperature" in body) {
      delete body.temperature;
      delete body.top_p;
      res = await post(req.provider, provider, JSON.stringify(body), controller.signal, opts?.blockedPorts);
      text = await readRedactedResponseText(res, MAX_CHAT_RESPONSE_BYTES, provider.apiKey);
    }
    if (!res.ok) {
      let detail = text;
      try {
        const parsed = JSON.parse(text) as { error?: { message?: unknown } | unknown; message?: unknown };
        const errMsg =
          typeof parsed.error === "string"
            ? parsed.error
            : parsed.error && typeof parsed.error === "object" && typeof (parsed.error as { message?: unknown }).message === "string"
              ? ((parsed.error as { message: string }).message)
              : undefined;
        const msg = typeof parsed.message === "string" ? parsed.message : undefined;
        detail = errMsg || msg || text;
      } catch {
        /* raw */
      }
      throw new Error(`${req.provider} ${req.model}: HTTP ${res.status} - ${redactSecrets(detail, provider.apiKey).slice(0, 500)}`);
    }
    let data: {
      id?: string;
      model?: string;
      choices?: Array<{ message: ChatResponse["message"]; finish_reason?: string }>;
      usage?: ChatResponse["usage"];
    };
    try {
      data = JSON.parse(text) as typeof data;
    } catch {
      throw new Error(`${req.provider} ${req.model}: invalid JSON response (HTTP ${res.status}) - ${redactSecrets(text, provider.apiKey).slice(0, 300)}`);
    }
    const choice = data.choices?.[0];
    if (!choice?.message) throw new Error(`${req.provider} returned no choices`);
    return { id: data.id, model: data.model, message: choice.message, finish_reason: choice.finish_reason, usage: data.usage };
  } finally {
    if (inflight.get(inflightKey) === controller) inflight.delete(inflightKey);
  }
}

export async function listModels(providerId: ProviderId, opts?: InferenceRequestOptions): Promise<ModelInfo[]> {
  const provider = await resolveProvider(providerId);
  if (opts?.blockedPorts?.length && isBlockedLoopbackPortUrl(provider.baseUrl, opts.blockedPorts)) {
    throw new Error("Inference provider URL cannot target OmniSynth's own local bridge or QA debugging port.");
  }
  let res: Response;
  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
      ...(provider.headers ?? {}),
    };
    let label = `${providerId} provider base URL`;
    if (providerId === "ditto") label = "DITTO_ROUTER_BASE";
    const pinned = await requestPinnedJson({
      url: `${provider.baseUrl}/models`,
      label,
      method: "GET",
      headers,
      maxBytes: MAX_MODELS_RESPONSE_BYTES,
      timeoutMs: 10_000,
      blockedLoopbackPorts: opts?.blockedPorts,
    });
    res = toPinnedResponse(pinned);
  } catch (err) {
    throw new Error(`${providerId} /models failed: ${redactSecrets(errorMessage(err), provider.apiKey)}`);
  }
  if (!res.ok) throw new Error(`${providerId} /models: HTTP ${res.status}`);
  const text = await readRedactedResponseText(res, MAX_MODELS_RESPONSE_BYTES, provider.apiKey);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${providerId} /models returned invalid JSON (HTTP ${res.status}): ${redactSecrets(text, provider.apiKey).slice(0, 200)}`);
  }
  const rawList = data && typeof data === "object" && !Array.isArray(data) ? (data as { data?: unknown }).data : undefined;
  if (!Array.isArray(rawList)) return [];
  const models: ModelInfo[] = [];
  for (const item of rawList) {
    if (models.length >= MAX_MODELS_LIST) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as { id?: unknown; name?: unknown; architecture?: { input_modalities?: unknown } };
    if (typeof rec.id !== "string" || !rec.id.trim()) continue;
    const mods = Array.isArray(rec.architecture?.input_modalities)
      ? rec.architecture!.input_modalities.filter((x): x is string => typeof x === "string")
      : undefined;
    models.push({
      id: rec.id,
      name: typeof rec.name === "string" ? rec.name : undefined,
      inputModalities: mods,
    });
  }
  return models;
}
