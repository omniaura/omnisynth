import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { _electron as electron } from "playwright-core";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

const out = resolve(process.argv[2] || ".tmp/conversation-qa");
const executablePath = process.argv[3] ? resolve(process.argv[3]) : undefined;
mkdirSync(out, { recursive: true });
const profile = join(out, "profile");
const env = Object.fromEntries(["PATH", "DISPLAY", "XAUTHORITY", "TMPDIR", "PULSE_SERVER", "ALSA_CONFIG_PATH", "LP_NUM_THREADS"].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
Object.assign(env, { HOME: join(out, "home"), XDG_CONFIG_HOME: join(out, "home/.config"), SHELL: "/bin/sh", OMNISYNTH_QA_USER_DATA_DIR: profile });
let app;
try {
  app = await electron.launch({ executablePath, args: executablePath ? ["--no-sandbox"] : ["--no-sandbox", "."], env, timeout: 60000 });
  if (executablePath) {
    const identity = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, executable: process.execPath }));
    assert.equal(identity.packaged, true);
    assert.equal(resolve(identity.executable), executablePath);
  }
  await app.evaluate(async ({ app, ipcMain }) => {
    await app.whenReady();
    globalThis.qaRequests = [];
    ipcMain.removeHandler("inference:chat");
    ipcMain.handle("inference:chat", async (_event, request) => {
      globalThis.qaRequests.push(request);
      const lastUser = request.messages.findLastIndex((message) => message.role === "user");
      const prompt = request.messages[lastUser].content;
      const current = request.messages.slice(lastUser + 1);
      const last = current.at(-1);
      const tool = (name, args) => ({ message: { role: "assistant", content: null, tool_calls: [{ id: "qa-" + globalThis.qaRequests.length, type: "function", function: { name, arguments: JSON.stringify(args) } }] } });
      if (prompt.startsWith("Report bug")) return last?.name === "open_feedback"
        ? { message: { role: "assistant", content: "Review the form." } } : tool("open_feedback", {});
      if (prompt.startsWith("Explain")) return { message: { role: "assistant", content: " \nCedar stays in C minor with no reverb; the follow-up slowed it to 95 BPM.\n " } };
      if (prompt.startsWith("Cancel")) return new Promise((_resolve, reject) => {
        globalThis.qaCancelRelease = () => reject(new Error("The operation was aborted."));
      });
      if (prompt.startsWith("External") && (!last || last.role !== "tool")) return tool("read_conversation_turn", { id: "private-id" });
      if (last?.name === "read_conversation_turn") return tool("open_feedback", {});
      if (last?.name === "open_feedback") return tool("done", { summary: "External job cannot read private conversation." });
      if (!last || last.role !== "tool") return tool("evaluate_strudel", { code: prompt.startsWith("Recover") ? "stack(" : `setcpm(${prompt.startsWith("Make") ? 95 : 110}/4); stack(s("sbd*4").gain(0.3), note("c3 eb3 g3 bb3").s("sine").gain(0.1))` });
      if (last.name === "evaluate_strudel" && last.content.startsWith("Error")) return tool("evaluate_strudel", { code: 'setcpm(95/4); note("c3 eb3 g3").s("sine").gain(0.1)' });
      if (last.name === "evaluate_strudel") return tool("strudel_status", {});
      return tool("done", { summary: "Cedar is playing in C minor, without reverb." });
    });
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.getByTestId("app").waitFor();
  await page.evaluate(() => window.__omnisynth.store.updateSettings({ skipPerceive: true }));
  await page.getByTestId("music-engine").selectOption("strudel");
  const draft = page.getByTestId("prompt");
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  await draft.focus();
  await app.evaluate(({ clipboard }) => clipboard.writeText("Paste a melody"));
  await draft.press(mod + "+v");
  await draft.press("Shift+Enter");
  assert.equal(await draft.inputValue(), "Paste a melody\n");
  await app.evaluate(({ clipboard, nativeImage }) => clipboard.writeImage(nativeImage.createFromBitmap(Buffer.from([0, 255, 128, 255]), { width: 1, height: 1 })));
  await draft.press(mod + "+v");
  await page.locator(".attachment.image button").click({ timeout: 4000 });
  await draft.fill("Unsent draft survives reload");
  // The bridge starts after the window; wait (bounded) for its discovery file.
  let info;
  for (const deadline = Date.now() + 15000; info === undefined; ) {
    try {
      info = JSON.parse(readFileSync(join(profile, "bridge.json"), "utf8"));
    } catch (error) {
      if ((error?.code !== "ENOENT" && !(error instanceof SyntaxError)) || Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  const base = `http://127.0.0.1:${info.port}`;
  const headers = { Authorization: `Bearer ${info.token}`, "Content-Type": "application/json" };
  // Security regression checks: renderer never receives bridge bearer token, spoofed Host is rejected,
  // arbitrary secret keys are rejected over IPC, sensitive bridge attachments return 403, and main window blocks untrusted navigation.
  const rendererBridgeInfo = await page.evaluate(() => window.omnisynth.bridge.info());
  assert.equal(rendererBridgeInfo.port, info.port);
  assert.equal("token" in rendererBridgeInfo, false, "Renderer bridge.info() must not expose the bearer token");
  const spoofedHostStatus = await new Promise((resolveStatus, rejectStatus) => {
    const req = httpRequest({ host: "127.0.0.1", port: info.port, path: "/health", headers: { Host: "evil.example" } }, (res) => {
      res.resume();
      resolveStatus(res.statusCode);
    });
    req.on("error", rejectStatus);
    req.end();
  });
  assert.equal(spoofedHostStatus, 403, "Bridge must reject spoofed Host headers");
  const badSecretResult = await page.evaluate(async () => {
    try {
      await window.omnisynth.providers.setKey("ditto.accountKey", "should-reject");
      return { rejected: false };
    } catch (err) {
      return { rejected: true, message: err instanceof Error ? err.message : String(err) };
    }
  });
  assert.equal(badSecretResult.rejected, true, "IPC providers:setKey must reject non-allowlisted secret keys");
  const tool = async (name, args = {}) => {
    const value = await fetch(base + "/tools/" + name, { method: "POST", headers, body: JSON.stringify(args) }).then((response) => response.json());
    assert.equal(value.ok, true, value.error);
    return value.result;
  };
  const bridgeGenerate = async (prompt) => {
    const value = await fetch(base + "/generate", { method: "POST", headers, body: JSON.stringify({ prompt, mode: "iterate" }), signal: AbortSignal.timeout(30000) }).then((response) => response.json());
    assert.equal(value.ok, true, value.error);
    return value;
  };
  const generate = async (prompt) => {
    await page.getByTestId("prompt").fill(prompt);
    await draft.press(prompt.startsWith("Make") ? mod + "+Enter" : "Enter");
    await page.waitForFunction(() => window.__omnisynth.store.running() === "idle");
  };
  await tool("add_track", { id: "retained", name: "Retained Tone", instrument: "synth", subdivision: "16n", notes: '["C3",null]', volume: -18 });
  await generate("Build Cedar in C minor, no reverb.");
  await generate("Make it slower at 95 BPM; keep our earlier constraints.");
  const requests = await app.evaluate(() => globalThis.qaRequests);
  const followup = requests.find((request) => request.messages.at(-1)?.content === "Make it slower at 95 BPM; keep our earlier constraints.");
  assert.ok(followup.messages.some((message) => message.role === "user" && message.content === "Build Cedar in C minor, no reverb."), "Follow-up lost the previous artist turn");
  assert.ok(followup.messages.some((message) => message.role === "tool" && message.name === "evaluate_strudel"), "Previous tool transcript was not carried forward");
  const beforeQuestion = JSON.parse(await tool("strudel_status"));
  await page.evaluate(() => window.__omnisynth.store.updateSettings({ skipPerceive: false }));
  const beforeQuestionRequests = await app.evaluate(() => globalThis.qaRequests.length);
  await generate("Explain our earlier constraints without changing playback.");
  await page.getByText("Cedar stays in C minor with no reverb; the follow-up slowed it to 95 BPM.", { exact: true }).first().waitFor();
  assert.equal(await page.getByTestId("chat-turn").nth(2).locator(".chat-message.producer").count(), 1, "Whitespace-padded answer appeared twice");
  const questionID = await page.getByTestId("chat-turn").nth(2).getAttribute("data-turn");
  const savedQuestion = JSON.parse(JSON.parse(await page.evaluate((id) => window.__omnisynth.tools("read_conversation_turn", { id }), questionID)).text);
  assert.equal(savedQuestion.messages.filter((message) => message.role === "assistant").length, 1, "Whitespace-padded answer was duplicated in saved context");
  assert.equal(await app.evaluate(() => globalThis.qaRequests.length), beforeQuestionRequests + 1, "A completed question answer was requested again");
  assert.equal(JSON.parse(await tool("strudel_status")).code, beforeQuestion.code);
  await page.evaluate(() => window.__omnisynth.store.updateSettings({ skipPerceive: true }));
  await tool("select_music_engine", { engine: "tone" });
  await generate("Explain our earlier constraints without starting Tone playback.");
  assert.equal(JSON.parse(await tool("get_audio_status")).tone.playing, false);
  await tool("select_music_engine", { engine: "strudel" });
  await generate("Recover from a syntax error and run the repaired pattern.");
  assert.equal(JSON.parse(await tool("strudel_status")).error, null);
  const priorCode = JSON.parse(await tool("strudel_status")).code;
  await page.evaluate(() => {
    globalThis.qaClosedAudio = [];
    window.addEventListener("message", (event) => {
      if (event.data?.channel === "omnisynth-strudel" && event.data.type === "disposed" && event.data.ok) {
        globalThis.qaClosedAudio.push(event.data.audioContext);
      }
    });
  });
  // Visuals isolation: Hydra sketches (user- or agent-written) run in a sandboxed,
  // opaque-origin frame with no preload, so they cannot reach the app's APIs.
  await page.waitForFunction(() => [...document.querySelectorAll("iframe")].some((f) => f.src.includes("/hydra/index.html")), undefined, { timeout: 15000 });
  const sandbox = await page.evaluate(() => [...document.querySelectorAll("iframe")].find((f) => f.src.includes("/hydra/index.html")).getAttribute("sandbox"));
  assert.equal(sandbox, "allow-scripts", "The visuals frame must be sandboxed to allow-scripts only");
  let visualsFrame;
  for (const deadline = Date.now() + 15000; !visualsFrame && Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 100))) {
    visualsFrame = page.frames().find((frame) => frame.url().includes("/hydra/index.html"));
  }
  assert.ok(visualsFrame, "The isolated visuals frame did not load");
  const isolation = await visualsFrame.evaluate(() => {
    let parentReadable = true;
    try { void parent.document.title; } catch { parentReadable = false; }
    return { omnisynth: typeof window.omnisynth, require: typeof globalThis.require, origin: self.origin, parentReadable };
  });
  assert.deepEqual(isolation, { omnisynth: "undefined", require: "undefined", origin: "null", parentReadable: false }, "Visuals frame is not isolated: " + JSON.stringify(isolation));
  await page.evaluate(() => {
    globalThis.qaHydraResults = [];
    window.addEventListener("message", (event) => { if (event.data?.channel === "omnisynth-hydra" && event.data.type === "result") globalThis.qaHydraResults.push(event.data); });
  });
  const hydraResult = async () => {
    await page.waitForFunction(() => globalThis.qaHydraResults.length > 0, undefined, { timeout: 10000 });
    return page.evaluate(() => globalThis.qaHydraResults.pop());
  };
  await tool("set_visuals", { code: "osc(10, 0.1, () => a.fft[0] * 2).rotate(() => time * 0.1).out()" });
  assert.equal((await hydraResult()).ok, true, "A valid sketch failed in the visuals frame");
  await page.evaluate(() => { globalThis.qaHydraResults = []; });
  await tool("set_visuals", { code: "window.omnisynth.files.saveJson('x', '{}')" });
  const blocked = await hydraResult();
  assert.equal(blocked.ok, false, "A sketch reached window.omnisynth");
  const observedAudioFrame = page.frames().find((frame) => frame.url().includes("/strudel/index.html"));
  assert.ok(observedAudioFrame);
  // Desktop /strudel/ frame network isolation: bridge API routes and loopback WebSockets must be blocked.
  const strudelBlocked = await observedAudioFrame.evaluate(async (bridgeOrigin) => {
    let healthBlocked = false;
    try {
      await fetch(`${bridgeOrigin}/health`);
    } catch {
      healthBlocked = true;
    }
    const wsBlocked = await new Promise((resolveWs) => {
      try {
        const ws = new WebSocket(bridgeOrigin.replace("http:", "ws:") + "/health");
        ws.onopen = () => { ws.close(); resolveWs(false); };
        ws.onerror = () => resolveWs(true);
        setTimeout(() => resolveWs(true), 1500);
      } catch {
        resolveWs(true);
      }
    });
    return { healthBlocked, wsBlocked };
  }, base);
  assert.deepEqual(strudelBlocked, { healthBlocked: true, wsBlocked: true }, "Strudel iframe must not reach bridge API or loopback WebSockets");
  const closeLocked = await observedAudioFrame.evaluate(() => {
    const desc = Object.getOwnPropertyDescriptor(AudioContext.prototype, "close");
    return Boolean(desc && desc.writable === false && desc.configurable === false);
  });
  assert.equal(closeLocked, true, "AudioContext.prototype.close must be locked non-writable/non-configurable");
  const rawEvaluate = async (code, expectedStatus = 200) => {
    const response = await fetch(base + "/tools/evaluate_strudel", { method: "POST", headers, body: JSON.stringify({ code }) });
    const result = await response.json();
    assert.equal(response.status, expectedStatus, JSON.stringify(result));
    return result;
  };
  assert.equal((await rawEvaluate("stack(", 400)).ok, false);
  const firstRepair = await rawEvaluate(priorCode);
  assert.equal(firstRepair.ok, true, "First valid replacement retained the previous error: " + firstRepair.error);
  const slowCode = 'await new Promise(resolve => setTimeout(resolve, 350)); note("c3").s("sine").gain(0.08)';
  const slowStart = Date.now();
  const slowResult = await rawEvaluate(slowCode);
  assert.equal(slowResult.ok, true, JSON.stringify(slowResult));
  assert.ok(Date.now() - slowStart >= 300, "Slow evaluation control did not delay");
  const olderEvaluation = rawEvaluate('await new Promise(resolve => setTimeout(resolve, 2000)); note("c3").s("sine").gain(0.08)', 400);
  await page.waitForTimeout(50);
  const newerEvaluation = rawEvaluate('note("f3").s("sine").gain(0.08)');
  const [olderResult, newerResult] = await Promise.all([olderEvaluation, newerEvaluation]);
  assert.equal(olderResult.ok, false, "The earlier evaluation should be superseded");
  assert.equal(newerResult.ok, true, newerResult.error);
  await page.waitForTimeout(150);
  assert.equal(JSON.parse(await tool("strudel_status")).playing, true, "A stale evaluation stopped the newer pattern");
  const stoppedEvaluation = rawEvaluate('await new Promise(resolve => setTimeout(resolve, 3000)); note("c3").s("sine").gain(0.08)', 400);
  await page.waitForTimeout(150);
  const stopStart = Date.now();
  await tool("stop");
  assert.ok(Date.now() - stopStart < 1500, "Stop waited behind a pending evaluation");
  const stoppedResult = await stoppedEvaluation;
  assert.equal(stoppedResult.ok, false);
  assert.match(stoppedResult.error, /[Ss]uperseded/, "Stop reset the frame instead of interrupting playback");
  await page.waitForTimeout(150);
  assert.equal(JSON.parse(await tool("strudel_status")).playing, false, "An evaluation restarted playback after Stop");
  const timedOutOlder = rawEvaluate('await new Promise(resolve => setTimeout(resolve, 17000)); note("c3").s("sine").gain(0.08)', 503);
  await page.waitForTimeout(100);
  const timedOutNewer = rawEvaluate('note("f3").s("sine").gain(0.08)', 503);
  const timedOutResults = await Promise.all([timedOutOlder, timedOutNewer]);
  assert.ok(timedOutResults.every((result) => !result.ok && /timed out/.test(result.error)), JSON.stringify(timedOutResults));
  await page.waitForTimeout(2500);
  assert.equal(JSON.parse(await tool("strudel_status")).playing, false, "A queued evaluation played after its request timed out");
  assert.equal(await page.evaluate(() => globalThis.qaClosedAudio.includes("closed")), true, "The discarded frame did not finish closing its audio context");
  assert.equal(observedAudioFrame.isDetached(), true, "The disposed audio frame was retained");
  await tool("evaluate_strudel", { code: priorCode });
  const cancelled = generate("Cancel this queued edit.");
  await page.getByTestId("cancel").waitFor();
  await app.evaluate(async () => {
    const deadline = Date.now() + 5000;
    while (!globalThis.qaCancelRelease) {
      if (Date.now() > deadline) throw new Error("Cancel fixture did not reach inference.");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  });
  await page.getByTestId("cancel").click();
  await app.evaluate(() => globalThis.qaCancelRelease());
  await cancelled;
  assert.equal(await page.getByTestId("chat-turn").count(), 6);
  await page.getByText("Stopped. Send another message to continue.").waitFor();
  await draft.fill("Unsent draft survives reload");
  const sensitiveGenerate = await fetch(base + "/generate", {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "Read secret", attachments: [{ path: join(profile, "bridge.json") }] }),
  });
  assert.equal(sensitiveGenerate.status, 403, "Bridge /generate must block sensitive application-data attachments");
  await bridgeGenerate("External song job must not read private conversation.");
  const external = (await app.evaluate(() => globalThis.qaRequests)).find((request) => request.messages.at(-1)?.content === "External song job must not read private conversation.");
  assert.ok(!external.tools.some(tool => tool.function.name === "open_feedback"));
  assert.equal(await page.getByRole("dialog", { name: "OmniSynth feedback" }).count(), 0);
  assert.ok(!external.messages.some((message) => message.role === "user" && message.content === "Build Cedar in C minor, no reverb."));
  assert.ok(!external.tools.some((tool) => tool.function.name === "read_conversation_turn" || tool.function.name === "search_conversation_history"));
  const catalog = await fetch(base + "/tools", { headers }).then((response) => response.json());
  assert.ok(!catalog.some((tool) => ["read_conversation_turn", "search_conversation_history"].includes(tool.name)));
  for (const name of ["read_conversation_turn", "search_conversation_history"]) {
    const denied = await fetch(base + "/tools/" + name, { method: "POST", headers, body: JSON.stringify({ query: "Cedar", id: "private-id" }) }).then((response) => response.json());
    assert.equal(denied.ok, false);
  }
  await tool("stop");
  const state = await fetch(base + "/state", { headers }).then((response) => response.json());
  assert.ok(state.tracks.some((track) => track.id === "retained"));
  assert.equal(await page.getByTestId("prompt").inputValue(), "Unsent draft survives reload", "A bridge job overwrote an unsent artist draft");
  await page.reload();
  await page.getByTestId("chat-turn").nth(6).waitFor();
  assert.equal(await page.getByTestId("chat-turn").count(), 7);
  assert.equal(await page.getByTestId("music-engine").inputValue(), "strudel");
  assert.equal(await page.getByTestId("prompt").inputValue(), "Unsent draft survives reload");
  await page.getByText("Build Cedar in C minor, no reverb.", { exact: true }).waitFor();
  await page.getByTestId("composer").screenshot({ path: join(out, "conversation.png") });
  await page.evaluate(async () => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open("omnisynth-conversation", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const tx = database.transaction("turns", "readwrite");
      for (let i = 0; i < 55; i++) tx.objectStore("turns").put({ id: "archive-" + i, at: 1000 + i, prompt: "Archived melody number " + i, attachments: [], events: [{ type: "assistant", text: "Kept earlier melody " + i }], messages: [{ role: "user", content: "Archived melody number " + i }, { role: "assistant", content: "Kept earlier melody " + i }], outcome: "complete" });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    database.close();
  });
  const localTool = (name, args) => page.evaluate(({ name, args }) => window.__omnisynth.tools(name, args), { name, args });
  const found = JSON.parse(await localTool("search_conversation_history", { query: "Archived melody number 17" }));
  assert.equal(found.matches[0].id, "archive-17");
  assert.match(await localTool("read_conversation_turn", { id: found.matches[0].id }), /Kept earlier melody 17/);
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="chat-turn"]').length === 40);
  const earlier = page.getByRole("button", { name: "Earlier messages" });
  await earlier.scrollIntoViewIfNeeded();
  const anchor = page.getByTestId("chat-turn").first();
  const anchorID = await anchor.getAttribute("data-turn");
  const top = (await anchor.boundingBox()).y;
  await earlier.click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="chat-turn"]').length === 62);
  await page.waitForFunction(({ anchorID, top }) => Math.abs(document.querySelector(`[data-turn="${anchorID}"]`).getBoundingClientRect().top - top) < 2, { anchorID, top });
  await page.evaluate(async () => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open("omnisynth-conversation", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const tx = database.transaction("turns", "readwrite");
      for (let i = 0; i < 200; i++) tx.objectStore("turns").put({ id: "old-" + i, at: i, prompt: i === 0 ? "Oldest original melody" : "Earlier turn " + i, attachments: [], events: [], messages: [], outcome: "complete" });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    database.close();
  });
  const firstSearch = JSON.parse(await localTool("search_conversation_history", { query: "Oldest original melody" }));
  assert.equal(firstSearch.matches.length, 0);
  assert.equal(typeof firstSearch.nextBefore, "number");
  const nextSearch = JSON.parse(await localTool("search_conversation_history", { query: "Oldest original melody", before: firstSearch.nextBefore }));
  assert.equal(nextSearch.matches[0].id, "old-0");
  assert.equal(nextSearch.nextBefore, null);
  await draft.fill("Report bug");
  await draft.press("Enter");
  const form = page.getByRole("dialog", { name: "OmniSynth feedback" });
  await form.waitFor();
  const message = form.getByRole("textbox");
  assert.equal(await message.inputValue(), "");
  await message.fill("Preserve my swing");
  await form.getByText("Copy report").click();
  await form.getByText(/Copied\./).waitFor({ timeout: 4000 });
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), "OmniSynth feedback\n\nPreserve my swing");
  await form.getByText("Discard").click();
  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  assert.equal(await message.inputValue(), "");
  await message.press("Escape");
  await form.waitFor({ state: "hidden" });
  // Main window must block navigation to untrusted file:// URLs (run last so Playwright's navigation tracker doesn't wait on an aborted load).
  const evilHtml = join(out, "evil-nav.html");
  writeFileSync(evilHtml, "<!doctype html><html><body>evil</body></html>");
  const beforeUrl = page.url();
  await page.evaluate((target) => { window.location.href = target; }, pathToFileURL(evilHtml).href);
  await page.waitForTimeout(200);
  assert.equal(page.url(), beforeUrl, "Main window must block navigation to untrusted file:// URLs");
  assert.deepEqual(errors, []);
  writeFileSync(join(out, "proof.json"), JSON.stringify({ passed: true, checks: ["feedback isolation and copy", "multi-turn context", "tool transcript replay", "question without mutation or auto-play", "syntax recovery", "AbortError cancel", "reload history", "reload draft and engine", "bridge draft preservation", "bridge history privacy", "62-turn archive", "older history search", "older message scroll anchor", "Tone preservation", "first valid syntax repair", "single ordinary-question request", "single padded reply in view and history", "overlapping evaluation ownership", "prompt stop", "expired queue does not play", "closed audio context before frame disposal", "isolated visuals frame (no preload, opaque origin, sketch round trip)"], limitations: ["Deterministic model fixture; actual model prompt QA is separate"] }, null, 2));
  console.log("Conversation native smoke passed.");
} catch (error) {
  try { await (await app.firstWindow()).screenshot({ path: join(out, "failure.png") }); } catch {}
  throw error;
} finally { if (app) await app.close(); }
