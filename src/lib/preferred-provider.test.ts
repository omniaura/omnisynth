import { test } from "node:test";
import assert from "node:assert/strict";
import type { ProviderInfo } from "../../shared/ipc";
import { errorMessage } from "../../shared/errors";
import { agentPrompt } from "../agent/agent-run";
import { hasMusic } from "../agent/tools";
import { DEFAULT_STRUDEL, strudel } from "../engine/strudel";
import { sanitizeSettings, store } from "../stores/app";
import { preferredProvider, refreshProviders, titleFrom, wantsStarter } from "./run";

const provider = (id: string, note = ""): ProviderInfo => ({ id: id as ProviderInfo["id"], label: id, baseUrl: "", authenticated: true, note });

test("a connected account wins, then a signed-in plan, then anything else", () => {
  const claude = provider("agent:claudeAgent", "Installed");
  const cursor = provider("agent:cursor", "Signed in · uses your Cursor plan");
  assert.equal(preferredProvider([provider("ollama"), claude, cursor, provider("ditto")]).id, "ditto");
  assert.equal(preferredProvider([provider("ollama"), claude, cursor]).id, "agent:cursor");
  assert.equal(preferredProvider([provider("claude-code"), claude]).id, "agent:claudeAgent");
  assert.equal(preferredProvider([provider("custom"), provider("ollama")]).id, "ollama");
});

test("an agent gets instructions, chat, song state and the request apart from each other", () => {
  const { system, prompt } = agentPrompt([
    { role: "system", content: "RULES" }, { role: "user", content: "first idea" }, { role: "assistant", content: null, tool_calls: [] },
    { role: "tool", content: "tool noise" }, { role: "assistant", content: "made it" }, { role: "user", content: "SONG STATE" }, { role: "user", content: "slower" },
  ], ["hum.wav: 90 BPM"]);
  assert.equal(system, "RULES");
  assert.ok(!prompt.includes("tool noise"));
  assert.ok(prompt.indexOf("Artist: first idea") < prompt.indexOf("SONG STATE"));
  assert.ok(prompt.includes("hum.wav: 90 BPM"));
  assert.equal(prompt.endsWith("THE ARTIST SAYS\nslower"), true);
});

test("Electron's wrapper is removed from messages people see", () => {
  assert.equal(errorMessage(new Error("Error invoking remote method 'agents:run': Error: Sign in again.")), "Sign in again.");
  assert.equal(errorMessage(new Error("plain")), "plain");
});

test("a song is named after what was asked for", () => {
  assert.equal(titleFrom("make me a chill beat for a rainy day"), "A chill beat for a rainy day");
  assert.equal(titleFrom("Can you please write a sad song?"), "A sad song");
  assert.equal(titleFrom("boss fight"), "Boss fight");
  assert.ok(titleFrom("something ".repeat(20)).length <= 43);
  assert.equal(titleFrom("  "), "Untitled");
});

test("a new install counts as empty even though it comes with a Strudel demo", () => {
  // Other test files share this state, so put it in place rather than assume it.
  const before = strudel.code();
  strudel.setCode(DEFAULT_STRUDEL);
  assert.ok(strudel.code().trim(), "the demo is real code");
  assert.equal(hasMusic(), false);
  strudel.setCode(before);
});

test("a request for music starts playing at once and a question does not", () => {
  store.setMode("simple");
  assert.equal(wantsStarter("chill beat"), true);
  assert.equal(wantsStarter("What can you do?"), false);
  assert.equal(wantsStarter("how do I add drums"), false);
  assert.equal(wantsStarter("Do you like jazz"), false);
  assert.equal(wantsStarter("Do a chill beat for me"), true);
  store.setMode("studio");
  assert.equal(wantsStarter("chill beat"), false, "the studio never adds parts nobody asked for");
});

test("an installed agent never stays selected as another producer's first step", () => {
  const mixed = sanitizeSettings({ perceiveProvider: "agent:claudeAgent", perceiveModel: "x", orchestrateProvider: "openrouter" });
  assert.equal(mixed.perceiveProvider, "openrouter");
  assert.equal(mixed.perceiveModel, "");
  assert.equal(sanitizeSettings({ perceiveProvider: "agent:cursor", orchestrateProvider: "agent:cursor" }).perceiveProvider, "agent:cursor");
});

test("refreshProviders({ preserveSelection: true }) keeps a consent-approved agent even when autoProvider would pick Ditto", async () => {
  const g = globalThis as unknown as { window?: { omnisynth?: { providers?: { detect: () => Promise<ProviderInfo[]> } } } };
  const prevWindow = g.window;
  const prevSettings = { ...store.settings };
  const prevProviders = store.providers();
  const discovered = [
    provider("agent:claudeAgent", "Installed"),
    provider("ditto", "Connected"),
  ];
  g.window = { omnisynth: { providers: { detect: async () => discovered } } };
  try {
    store.updateSettings({
      autoProvider: true,
      orchestrateProvider: "agent:claudeAgent",
      perceiveProvider: "agent:claudeAgent",
    });
    await refreshProviders({ preserveSelection: true });
    assert.equal(store.settings.orchestrateProvider, "agent:claudeAgent");
    assert.equal(store.providers().length, 2);

    // Without preserveSelection, autoProvider updates to the preferred provider (Ditto).
    await refreshProviders();
    assert.equal(store.settings.orchestrateProvider, "ditto");
  } finally {
    g.window = prevWindow;
    store.updateSettings(prevSettings);
    store.setProviders(prevProviders);
  }
});
