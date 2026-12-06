import { errorMessage } from "../shared/errors";
import { readBoundedResponseText } from "../shared/http";
import type { ChatRequest, ChatResponse, ModelInfo, ProviderId } from "../shared/ipc";
import { redactSecrets } from "../shared/redact";
import { resolveProvider } from "./providers";

/**
 * OpenAI-compatible chat proxy. Runs in the main process so keys stay out of
 * the renderer and CORS never applies. Every provider we support (Ditto
 * Router, OpenRouter, Ollama, coding-agent gateways) speaks /v1/chat/completions.
 */

const MAX_INFLIGHT_CHATS = 64;
const MAX_CHAT_MESSAGES = 512;
const MAX_CHAT_TOOLS = 256;
const MAX_MODELS_LIST = 4096;
const MAX_CHAT_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_MODELS_RESPONSE_BYTES = 8 * 1024 * 1024;

const inflight = new Map<string, AbortController>();

export function cancelChat(requestId: string): void {
  inflight.get(requestId)?.abort();
  inflight.delete(requestId);
}

async function post(provider: Awaited<ReturnType<typeof resolveProvider>>, body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
  try {
    return await fetch(`${provider.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
        ...(provider.headers ?? {}),
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10 * 60 * 1000)]),
    });
  } catch (err) {
    const wrapped = new Error(redactSecrets(errorMessage(err), provider.apiKey));
    if (err instanceof Error && err.name) wrapped.name = err.name;
    throw wrapped;
  }
}

export async function chat(req: ChatRequest): Promise<ChatResponse> {
  if (typeof req.model !== "string" || !req.model.trim() || req.model.length > 256) throw new Error("inference model is required");
  if (!Array.isArray(req.messages) || req.messages.length > MAX_CHAT_MESSAGES) {
    throw new Error(`inference messages must be an array of at most ${MAX_CHAT_MESSAGES} messages`);
  }
  if (req.requestId !== undefined && (typeof req.requestId !== "string" || req.requestId.length > 256)) {
    throw new Error("inference requestId must be a string up to 256 characters");
  }
  if (req.tools !== undefined && (!Array.isArray(req.tools) || req.tools.length > MAX_CHAT_TOOLS)) {
    throw new Error(`inference tools must be an array of at most ${MAX_CHAT_TOOLS} entries`);
  }
  if (req.temperature !== undefined && (typeof req.temperature !== "number" || !Number.isFinite(req.temperature) || req.temperature < 0 || req.temperature > 2)) {
    throw new Error("inference temperature must be a finite number between 0 and 2");
  }
  if (req.max_tokens !== undefined && (typeof req.max_tokens !== "number" || !Number.isInteger(req.max_tokens) || req.max_tokens < 1 || req.max_tokens > 1_000_000)) {
    throw new Error("inference max_tokens must be a positive integer");
  }
  const controller = new AbortController();
  if (req.requestId) {
    const existing = inflight.get(req.requestId);
    if (existing) existing.abort();
    else if (inflight.size >= MAX_INFLIGHT_CHATS) throw new Error("too many concurrent inference requests");
    inflight.set(req.requestId, controller);
  }
  let provider: Awaited<ReturnType<typeof resolveProvider>>;
  try {
    provider = await resolveProvider(req.provider);
  } catch (error) {
    if (req.requestId && inflight.get(req.requestId) === controller) inflight.delete(req.requestId);
    throw error;
  }

  const body: Record<string, unknown> = {
    model: req.model,
    messages: req.messages,
  };
  // Newer reasoning models reject sampling params; only send when asked for.
  if (req.temperature !== undefined) body.temperature = req.temperature;
  if (req.max_tokens) body.max_tokens = req.max_tokens;
  if (req.tools?.length) {
    body.tools = req.tools;
    body.tool_choice = req.tool_choice ?? "auto";
    body.parallel_tool_calls = true;
  }
  if (req.response_format) body.response_format = req.response_format;

  try {
    let res = await post(provider, body, controller.signal);
    let text = await readBoundedResponseText(res, MAX_CHAT_RESPONSE_BYTES);
    // Retry once without sampling params when the model rejects them.
    if (res.status === 400 && /(?:temperature|top_p).{0,80}(?:unsupported|not supported|does not support|not allowed|unrecognized|unknown)|(?:unsupported|not supported|does not support|not allowed|unrecognized|unknown).{0,80}(?:temperature|top_p)/i.test(text) && "temperature" in body) {
      delete body.temperature;
      delete body.top_p;
      res = await post(provider, body, controller.signal);
      text = await readBoundedResponseText(res, MAX_CHAT_RESPONSE_BYTES);
    }
    if (!res.ok) {
      let detail = text;
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
        detail = (typeof parsed.error === "object" ? parsed.error?.message : parsed.error) || parsed.message || text;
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
    if (req.requestId && inflight.get(req.requestId) === controller) inflight.delete(req.requestId);
  }
}

export async function listModels(providerId: ProviderId): Promise<ModelInfo[]> {
  const provider = await resolveProvider(providerId);
  let res: Response;
  try {
    res = await fetch(`${provider.baseUrl}/models`, {
      headers: { Accept: "application/json", ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}), ...(provider.headers ?? {}) },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    throw new Error(`${providerId} /models failed: ${redactSecrets(errorMessage(err), provider.apiKey)}`);
  }
  if (!res.ok) throw new Error(`${providerId} /models: HTTP ${res.status}`);
  const text = await readBoundedResponseText(res, MAX_MODELS_RESPONSE_BYTES);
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
