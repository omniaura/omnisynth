import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatMessage } from "../../shared/ipc";
import { dittoProblem, fitMessages } from "./producer";

test("a long session loses its oldest tool results first, and nothing else", () => {
  const tool = (id: string): ChatMessage => ({ role: "tool", tool_call_id: id, name: "get_state", content: "é".repeat(500) });
  const messages: ChatMessage[] = [{ role: "system", content: "s".repeat(500) }, { role: "user", content: "hi" }, tool("1"), tool("2"), tool("3")];
  assert.equal(fitMessages(messages, undefined, 10_000), messages);
  const fitted = fitMessages(messages, undefined, 3000);
  assert.ok(new TextEncoder().encode(JSON.stringify(fitted)).length <= 3000);
  assert.deepEqual(fitted.map((message, i) => message === messages[i]), [true, true, false, true, true]);
  assert.throws(() => fitMessages([{ role: "user", content: "x".repeat(4000) }, tool("1")], undefined, 3000), /too long to send/);
  assert.partialDeepStrictEqual(fitted[2], { role: "tool", tool_call_id: "1" });
});

test("spending refusals say what to do", () => {
  const body = (code: string) => JSON.stringify({ error: { code, message: "x" } });
  assert.ok(dittoProblem(402, body("app_spend_not_authorized"))?.includes("daily amount"));
  assert.ok(dittoProblem(402, body("insufficient_balance"))?.includes("run out"));
  assert.equal(dittoProblem(402, body("resource_allowance_exhausted")), "x");
  assert.equal(dittoProblem(402, body("managed_media_unavailable")), null, "the caller falls back on this code");
  assert.ok(dittoProblem(403, body("insufficient_scope"))?.includes("permission"));
  assert.equal(dittoProblem(500, "<html>"), null);
});
