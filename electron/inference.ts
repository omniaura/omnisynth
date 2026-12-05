import type { ChatRequest, ChatResponse, ModelInfo, ProviderId } from "../shared/ipc";
import { redactSecrets } from "../shared/redact";
import { resolveProvider } from "./providers";

/**
 * OpenAI-compatible chat proxy. Runs in the main process so keys stay out of
 * the renderer and CORS never applies. Every provider we support (Ditto
 * Router, OpenRouter, Ollama, coding-agent gateways) speaks /v1/chat/completions.
 */

const inflight = new Map<string, AbortController>();

export function cancelChat(requestId: string): void {
  inflight.get(requestId)?.abort();
  inflight.delete(requestId);
}

function post(provider: Awaited<ReturnType<typeof resolveProvider>>, body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
  return fetch(`${provider.baseUrl}/chat/completions`, {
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
}

export async function chat(req: ChatRequest): Promise<ChatResponse> {
  const controller = new AbortController();
  if (req.requestId) inflight.set(req.requestId, controller);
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
    let text = await res.text();
    // Retry once without sampling params when the model rejects them.
    if (res.status === 400 && /(?:temperature|top_p).{0,80}(?:unsupported|not supported|does not support|not allowed|unrecognized|unknown)|(?:unsupported|not supported|does not support|not allowed|unrecognized|unknown).{0,80}(?:temperature|top_p)/i.test(text) && "temperature" in body) {
      delete body.temperature;
      delete body.top_p;
      res = await post(provider, body, controller.signal);
      text = await res.text();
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
    const data = JSON.parse(text) as {
      id?: string;
      model?: string;
      choices?: Array<{ message: ChatResponse["message"]; finish_reason?: string }>;
      usage?: ChatResponse["usage"];
    };
    const choice = data.choices?.[0];
    if (!choice?.message) throw new Error(`${req.provider} returned no choices`);
    return { id: data.id, model: data.model, message: choice.message, finish_reason: choice.finish_reason, usage: data.usage };
  } finally {
    if (req.requestId && inflight.get(req.requestId) === controller) inflight.delete(req.requestId);
  }
}

export async function listModels(providerId: ProviderId): Promise<ModelInfo[]> {
  const provider = await resolveProvider(providerId);
  const res = await fetch(`${provider.baseUrl}/models`, {
    headers: { Accept: "application/json", ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}), ...(provider.headers ?? {}) },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`${providerId} /models: HTTP ${res.status}`);
  const data = (await res.json()) as { data?: Array<{ id: string; name?: string; architecture?: { input_modalities?: string[] } }> };
  return (data.data ?? []).map((m) => ({ id: m.id, name: m.name, inputModalities: m.architecture?.input_modalities }));
}
