import { test } from "node:test";
import assert from "node:assert/strict";
import type { Attachment, ChatMessageContent, ModelInfo } from "../../shared/ipc";
import { buildOrchestrateMessages } from "../agent/orchestrate";
import { attachmentsForProducer, audioIsSendable, hearsAudio, isAudioRejected } from "../agent/perceive";

const file = (kind: Attachment["kind"], mime: string, data = "AAAA"): Attachment => ({ id: mime, kind, name: mime, mime, data, size: 4 });

async function withModels<T>(models: () => Promise<ModelInfo[]>, run: () => Promise<T>): Promise<T> {
  const globals = globalThis as { window?: unknown };
  const before = globals.window;
  globals.window = { ...(before as object | undefined), omnisynth: { inference: { models } } };
  try {
    return await run();
  } finally {
    if (before === undefined) delete globals.window;
    else globals.window = before;
  }
}

test("a Gemini producer hears audio without asking the provider", async () => {
  await withModels(async () => { throw new Error("must not be needed"); }, async () => {
    for (const model of ["google/gemini-4-neon", "gemini-4-neon", "gm/gemini-4-neon", "google/gemini-3.5-flash-lite"]) {
      assert.equal(await hearsAudio("ditto", model), true, model);
    }
    for (const model of ["z-ai/glm-5.3-flash", "typesafe/jev-router", "anthropic/claude-opus-5.5", ""]) {
      assert.equal(await hearsAudio("ditto", model), false, model);
    }
  });
});

test("the provider's model list decides for other models, and beats the name", async () => {
  await withModels(async () => [
    { id: "acme/listener", inputModalities: ["text", "audio"] },
    { id: "acme/omni-text", inputModalities: ["text"] },
    { id: "acme/unlabelled" },
  ], async () => {
    assert.equal(await hearsAudio("openrouter", "acme/listener"), true);
    assert.equal(await hearsAudio("openrouter", "acme/omni-text"), false);
    assert.equal(await hearsAudio("openrouter", "acme/unlabelled"), false);
    assert.equal(await hearsAudio("openrouter", "openai/gpt-audio"), true);
  });
});

test("the browser build keeps the audio flag from the provider's model list", async () => {
  const globals = globalThis as { window?: unknown; fetch: typeof fetch };
  const before = { window: globals.window, fetch: globals.fetch };
  globals.window = {};
  globals.fetch = (async () => Response.json({ data: [{ id: "acme/listener", architecture: { input_modalities: ["text", "audio"] } }] })) as unknown as typeof fetch;
  try {
    assert.equal(await hearsAudio("openrouter", "acme/listener"), true);
  } finally {
    globals.fetch = before.fetch;
    if (before.window === undefined) delete globals.window;
    else globals.window = before.window;
  }
});

test("only WAV and MP3 go direct, and one other format holds the whole message back", () => {
  const wav = file("audio", "audio/wav");
  assert.equal(audioIsSendable([wav, file("audio", "audio/mpeg"), file("image", "image/png")]), true);
  assert.equal(audioIsSendable([wav, file("audio", "audio/ogg")]), false);
  assert.equal(audioIsSendable([file("image", "image/png")]), false);
});

test("a refusal of the audio is told apart from other failures", () => {
  assert.equal(isAudioRejected("ditto m: HTTP 404 - No endpoints found that support input audio"), true);
  assert.equal(isAudioRejected("ditto m: HTTP 413 - too large"), true);
  assert.equal(isAudioRejected("ditto m: HTTP 402 - managed_media_unavailable"), true);
  assert.equal(isAudioRejected("openrouter openai/gpt-audio: HTTP 400 - bad tool schema"), false);
  assert.equal(isAudioRejected("ditto m: HTTP 500 - audio backend down"), false);
});

test("the producer gets the audio beside the request, with the request last and bytes-free", async () => {
  const attached = await attachmentsForProducer([file("audio", "audio/wav"), file("image", "image/png"), file("text", "text/plain", "in F minor")]);
  assert.deepEqual(attached.map((part) => part.type), ["text", "input_audio", "image_url"]);
  assert.match((attached[0] as Extract<ChatMessageContent, { type: "text" }>).text, /in F minor/);
  const messages = buildOrchestrateMessages(null, "make this a drop", [], true, "", attached);
  assert.deepEqual(messages.at(-1), { role: "user", content: "make this a drop" });
  assert.equal(messages.at(-2)?.content, attached);
  assert.equal(buildOrchestrateMessages(null, "", [], true, "", attached).at(-1)?.content, "Work from what I attached.");
  assert.ok(buildOrchestrateMessages(null, "hi", []).every((message) => typeof message.content === "string"));
});
