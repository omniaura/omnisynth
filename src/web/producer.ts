import type { ChatMessage, ChatRequest } from "../../shared/ipc";

/**
 * What changes when Producer spends someone's Ditto credits as an app: Ditto
 * takes at most 256 KiB in a request, and the person set a daily limit.
 */

const MAX_INPUT_BYTES = 240 * 1024;
const DROPPED = "[Left out to keep this request small. Read it again if you need it.]";

/** Shorten a long session from its oldest tool results, which matter least by now. */
export function fitMessages(messages: ChatMessage[], tools?: ChatRequest["tools"], limit = MAX_INPUT_BYTES): ChatMessage[] {
  const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value) ?? "").length;
  let over = size(messages) + size(tools) - limit;
  if (over <= 0) return messages;
  const fitted = messages.map((message) => {
    if (over <= 0 || message.role !== "tool" || typeof message.content !== "string" || message.content.length <= DROPPED.length) return message;
    const short = { ...message, content: DROPPED };
    over -= size(message) - size(short);
    return short;
  });
  if (over > 0) throw new Error("This chat is too long to send. Start a new chat, or attach less text.");
  return fitted;
}

/** Ditto's refusals that someone can do something about, in their words. */
export function dittoProblem(status: number, body: string): string | null {
  let code = "", message = "";
  try {
    const error = (JSON.parse(body) as { error?: { code?: unknown; type?: unknown; message?: unknown } }).error;
    code = String(error?.code ?? error?.type ?? "");
    message = String(error?.message ?? "");
  } catch { /* Not the usual shape. The status says enough. */ }
  if (status === 403 && /scope/.test(code + message)) return "Producer needs your permission to use Ditto credits. Open Settings to allow it.";
  if (status !== 402) return null;
  if (code === "app_spend_not_authorized") return "This would go over the daily amount you let OmniSynth spend. The limit starts again at midnight UTC. Open Settings to raise it, or choose the Frugal budget.";
  if (code === "insufficient_balance") return "Your Ditto credits have run out. Add more at heyditto.ai, then send this again.";
  // Ditto explains these itself. Anything else is not about credits, so the caller gets it as it is.
  return /^(?:resource_allowance_exhausted|org_funding_restricted)$/.test(code) && message ? message : null;
}
