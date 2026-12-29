import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";
import { launchOverCdp, WINDOWS_ENV } from "./qa-launch.mjs";
import { chooseEngine, openMenu, openStudio } from "./open-studio.mjs";

const out = resolve(process.argv[2] || ".tmp/conversation-qa");
const executablePath = process.argv[3] ? resolve(process.argv[3]) : undefined;
mkdirSync(out, { recursive: true });
const profile = join(out, "profile");
const env = Object.fromEntries([...WINDOWS_ENV, "PATH", "DISPLAY", "XAUTHORITY", "TMPDIR", "PULSE_SERVER", "ALSA_CONFIG_PATH", "LP_NUM_THREADS"].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
Object.assign(env, { HOME: join(out, "home"), XDG_CONFIG_HOME: join(out, "home/.config"), SHELL: "/bin/sh", OMNISYNTH_QA_USER_DATA_DIR: profile });

function buildOnePixelPng() {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const t = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = deflateSync(Buffer.from([0, 0, 255, 128, 255]));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Windows PowerShell's clipboard needs a single-threaded apartment; values travel in the environment, not the command. */
function windowsClipboard(command, env = {}) {
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", command], { encoding: "utf8", env: { ...process.env, ...env } });
}

function writeClipboardText(text) {
  if (process.platform === "win32") {
    windowsClipboard("Set-Clipboard -Value $env:QA_TEXT", { QA_TEXT: text });
    return;
  }
  if (process.platform === "darwin") {
    execFileSync("/usr/bin/pbcopy", [], { input: text });
    return;
  }
  execFileSync("xclip", ["-selection", "clipboard"], { input: text });
}

function readClipboardText() {
  // The Windows clipboard stores line breaks as CRLF.
  if (process.platform === "win32") return windowsClipboard("Get-Clipboard -Raw").replace(/\r\n/g, "\n").replace(/\n$/, "");
  if (process.platform === "darwin") {
    return execFileSync("/usr/bin/pbpaste", [], { encoding: "utf8" });
  }
  return execFileSync("xclip", ["-selection", "clipboard", "-o"], { encoding: "utf8" });
}

function writeClipboardPng(pngPath) {
  if (process.platform === "win32") {
    windowsClipboard("Add-Type -AssemblyName System.Windows.Forms, System.Drawing; [Windows.Forms.Clipboard]::SetImage([Drawing.Image]::FromFile($env:QA_PNG))", { QA_PNG: pngPath });
    return;
  }
  if (process.platform === "darwin") {
    execFileSync("/usr/bin/osascript", [
      "-e", "on run argv",
      "-e", "set the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)",
      "-e", "end run",
      pngPath,
    ]);
    return;
  }
  execFileSync("xclip", ["-selection", "clipboard", "-t", "image/png", "-i", pngPath]);
}

// Local loopback OpenAI-compatible mock server: tests the real main-process HTTP inference
// transport (including AbortController cancellation) without needing Node Inspector (--inspect).
const qaRequests = [];
let cancelStartedResolve;
const cancelStarted = new Promise((resolve) => { cancelStartedResolve = resolve; });
const pendingCancelResponses = new Set();

const mockServer = createServer((req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    qaRequests.push(request);
    const lastUser = request.messages.findLastIndex((message) => message.role === "user");
    const prompt = request.messages[lastUser].content;
    const current = request.messages.slice(lastUser + 1);
    const last = current.at(-1);
    const respond = (message) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "qa-resp-" + qaRequests.length, model: request.model, choices: [{ message, finish_reason: "stop" }] }));
    };
    const tool = (name, args) => respond({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "qa-" + qaRequests.length, type: "function", function: { name, arguments: JSON.stringify(args) } }],
    });
    if (prompt.startsWith("Cancel")) {
      pendingCancelResponses.add(res);
      res.on("close", () => pendingCancelResponses.delete(res));
      cancelStartedResolve();
      return;
    }
    if (prompt.startsWith("Report bug")) {
      if (last?.name === "open_feedback") respond({ role: "assistant", content: "Review the form." });
      else tool("open_feedback", {});
      return;
    }
    if (prompt.startsWith("Explain")) {
      respond({ role: "assistant", content: " \nCedar stays in C minor with no reverb; the follow-up slowed it to 95 BPM.\n " });
      return;
    }
    if (prompt.startsWith("External") && (!last || last.role !== "tool")) {
      tool("read_conversation_turn", { id: "private-id" });
      return;
    }
    if (last?.name === "read_conversation_turn") {
      tool("open_feedback", {});
      return;
    }
    if (last?.name === "open_feedback") {
      tool("done", { summary: "External job cannot read private conversation." });
      return;
    }
    if (!last || last.role !== "tool") {
      tool("evaluate_strudel", {
        code: prompt.startsWith("Recover")
          ? "stack("
          : `setcpm(${prompt.startsWith("Make") ? 95 : 110}/4); stack(s("sbd*4").gain(0.3), note("c3 eb3 g3 bb3").s("sine").gain(0.1))`,
      });
      return;
    }
    if (last.name === "evaluate_strudel" && last.content.startsWith("Error")) {
      tool("evaluate_strudel", { code: 'setcpm(95/4); note("c3 eb3 g3").s("sine").gain(0.1)' });
      return;
    }
    if (last.name === "evaluate_strudel") {
      tool("strudel_status", {});
      return;
    }
    tool("done", { summary: "Cedar is playing in C minor, without reverb." });
  });
});

await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
const mockPort = mockServer.address().port;
const mockBaseUrl = `http://127.0.0.1:${mockPort}/v1`;

const require = createRequire(import.meta.url);
const launchBinary = executablePath ?? require("electron");
const launchArgs = executablePath ? [] : ["--no-sandbox", "."];
let session;
try {
  session = await launchOverCdp({ executablePath: launchBinary, args: launchArgs, env, timeout: 60000 });
  const { page } = session;
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.getByTestId("app").waitFor({ timeout: 30000 });
  await openStudio(page);
  if (executablePath) {
    const rendererInfo = await page.evaluate(() => window.omnisynth.bridge.info());
    assert.equal(resolve(rendererInfo.appPath), executablePath);
  }
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  const shareDialog = page.locator(".projects dialog[open]");
  await shareDialog.getByText("Get a link without publishing").click();
  await shareDialog.locator("h2").waitFor({ state: "visible" });
  const projectLink = shareDialog.getByLabel("Project link");
  await projectLink.waitFor();
  const link = await projectLink.inputValue();
  assert.ok(link.startsWith("https://share.omnisynth.music/project/#p="));
  await projectLink.evaluate(field => field.setSelectionRange(0, 0));
  await shareDialog.getByRole("button", { name: "Copy link" }).click();
  await shareDialog.getByText("Copied link").waitFor({ timeout: 4000 });
  assert.equal(readClipboardText(), link);
  await shareDialog.getByRole("button", { name: "Close" }).click();

  // Configure the custom loopback provider so all inference traffic hits our deterministic mock server.
  await page.evaluate(async (baseUrl) => {
    await window.omnisynth.providers.setCustom(baseUrl, "qa-model");
    window.__omnisynth.store.updateSettings({
      autoProvider: false,
      orchestrateProvider: "custom",
      perceiveProvider: "custom",
      orchestrateModel: "qa-model",
      perceiveModel: "qa-model",
      skipPerceive: true,
    });
  }, mockBaseUrl);
  await chooseEngine(page, "strudel");
  const draft = page.getByTestId("prompt");
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  await draft.focus();
  writeClipboardText("Paste a melody");
  await draft.press(mod + "+v");
  await draft.press("Shift+Enter");
  assert.equal(await draft.inputValue(), "Paste a melody\n");
  const pastePngPath = join(out, "paste-fixture.png");
  writeFileSync(pastePngPath, buildOnePixelPng());
  writeClipboardPng(pastePngPath);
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
  const followup = qaRequests.find((request) => request.messages.at(-1)?.content === "Make it slower at 95 BPM; keep our earlier constraints.");
  assert.ok(followup.messages.some((message) => message.role === "user" && message.content === "Build Cedar in C minor, no reverb."), "Follow-up lost the previous artist turn");
  assert.ok(followup.messages.some((message) => message.role === "tool" && message.name === "evaluate_strudel"), "Previous tool transcript was not carried forward");
  const beforeQuestion = JSON.parse(await tool("strudel_status"));
  await page.evaluate(() => window.__omnisynth.store.updateSettings({ skipPerceive: false }));
  const beforeQuestionRequests = qaRequests.length;
  await generate("Explain our earlier constraints without changing playback.");
  await page.getByText("Cedar stays in C minor with no reverb; the follow-up slowed it to 95 BPM.", { exact: true }).first().waitFor();
  assert.equal(await page.getByTestId("chat-turn").nth(2).locator(".chat-message.producer").count(), 1, "Whitespace-padded answer appeared twice");
  const questionID = await page.getByTestId("chat-turn").nth(2).getAttribute("data-turn");
  const savedQuestion = JSON.parse(JSON.parse(await page.evaluate((id) => window.__omnisynth.tools("read_conversation_turn", { id }), questionID)).text);
  assert.equal(savedQuestion.messages.filter((message) => message.role === "assistant").length, 1, "Whitespace-padded answer was duplicated in saved context");
  assert.equal(qaRequests.length, beforeQuestionRequests + 1, "A completed question answer was requested again");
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
  await Promise.race([
    cancelStarted,
    new Promise((_, reject) => setTimeout(() => reject(new Error("Cancel fixture did not reach inference.")), 5000)),
  ]);
  assert.ok(await page.getByRole("button", {name:"New chat", exact:true}).isDisabled());
  // The busy-switch check throws before confirm(), so this click opens no dialog.
  await openMenu(page, "project-menu");
  await page.getByRole("button", {name:"New", exact:true}).click();
  await page.getByText(/Stop Producer or wait/).waitFor();
  await page.getByTestId("cancel").click();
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
  const external = qaRequests.find((request) => request.messages.at(-1)?.content === "External song job must not read private conversation.");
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
  await tool("set_song_title", { title: "Cedar Line" });
  assert.equal(await page.getByTestId("song-name").inputValue(), "Cedar Line", "A title set through the bridge did not reach the title field");
  const state = await fetch(base + "/state", { headers }).then((response) => response.json());
  assert.equal(state.title, "Cedar Line");
  assert.ok(state.tracks.some((track) => track.id === "retained"));
  assert.equal(await page.getByTestId("prompt").inputValue(), "Unsent draft survives reload", "A bridge job overwrote an unsent artist draft");
  await page.reload();
  await page.getByTestId("chat-turn").nth(6).waitFor();
  assert.equal(await page.getByTestId("chat-turn").count(), 7);
  assert.equal(await page.getByTestId("music-engine").inputValue(), "strudel");
  assert.equal(await page.getByTestId("prompt").inputValue(), "Unsent draft survives reload");
  await page.getByTestId("conversation").getByText("Build Cedar in C minor, no reverb.", { exact: true }).waitFor();
  await page.getByTestId("composer").screenshot({ path: join(out, "conversation.png") });
  await page.evaluate(async () => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open("omnisynth-conversation", 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const tx = database.transaction("turns", "readwrite");
      for (let i = 0; i < 55; i++) tx.objectStore("turns").put({ thread:document.querySelector('[aria-label="Project chats"]').value, id: "archive-" + i, at: 1000 + i, prompt: "Archived melody number " + i, attachments: [], events: [{ type: "assistant", text: "Kept earlier melody " + i }], messages: [{ role: "user", content: "Archived melody number " + i }, { role: "assistant", content: "Kept earlier melody " + i }], outcome: "complete" });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    database.close();
  });
  const localTool = (name, args) => page.evaluate(({ name, args }) => window.__omnisynth.tools(name, args), { name, args });
  const picker = page.getByLabel("Project chats", {exact:true});
  const firstChat = await picker.inputValue();
  await page.getByRole("button", { name:"New chat", exact:true }).click();
  assert.notEqual(await picker.inputValue(), firstChat);
  assert.equal(await page.getByTestId("prompt").inputValue(), "");
  assert.equal(await page.getByTestId("chat-turn").count(), 0);
  assert.equal(JSON.parse(await localTool("search_conversation_history", {query:"Archived melody"})).matches.length,0);
  assert.match(await localTool("read_conversation_turn", {id:"archive-17"}),/No conversation turn/);
  await page.getByTestId("prompt").fill("Second conversation draft");
  await page.reload();
  await page.getByTestId("prompt").waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid="prompt"]')?.value === "Second conversation draft");
  await picker.selectOption(firstChat);
  assert.equal(await page.getByTestId("prompt").inputValue(),"Unsent draft survives reload");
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
      const request = indexedDB.open("omnisynth-conversation", 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const tx = database.transaction("turns", "readwrite");
      for (let i = 0; i < 200; i++) tx.objectStore("turns").put({ thread:document.querySelector('[aria-label="Project chats"]').value, id: "old-" + i, at: i, prompt: i === 0 ? "Oldest original melody" : "Earlier turn " + i, attachments: [], events: [], messages: [], outcome: "complete" });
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
  assert.equal(readClipboardText(), "OmniSynth feedback\n\nPreserve my swing");
  await form.getByText("Discard").click();
  await openMenu(page, "more-menu");
  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  assert.equal(await message.inputValue(), "");
  await message.press("Escape");
  await form.waitFor({ state: "hidden" });

  assert.match(await localTool("save_song", { name:"Cedar local" }), /^Saved as/);
  const libraryKey = (await localTool("list_songs", {})).match(/Cedar local \[key: ([^\]]+)\]/)?.[1];
  assert.ok(libraryKey);
  writeClipboardPng(pastePngPath);
  await draft.press(mod + "+v");
  const removeImage = page.locator(".attachment.image button");
  await removeImage.waitFor();
  const handleDialog = dialog => dialog.message().includes("unsent attachments") ? dialog.dismiss() : dialog.accept();
  page.on("dialog", handleDialog);
  await openMenu(page, "project-menu");
  await page.getByRole("button", {name:"New", exact:true}).click();
  await page.getByText(/Your attachments are still/).waitFor();
  page.off("dialog", handleDialog);
  assert.equal(await picker.inputValue(), firstChat);
  await removeImage.click();
  // Only a copy that may not write project files asks before New.
  const acceptDialog = dialog => dialog.accept();
  page.on("dialog", acceptDialog);
  await openMenu(page, "project-menu");
  await page.getByRole("button", { name:"New", exact:true }).click();
  await page.waitForFunction(id => document.querySelector('[aria-label="Project chats"]')?.value !== id, firstChat);
  page.off("dialog", acceptDialog);
  assert.equal(await picker.locator("option").count(), 1);
  assert.equal(await page.getByTestId("prompt").inputValue(), "");
  assert.match(await localTool("read_conversation_turn", {id:"archive-17"}), /No conversation turn/);
  await page.getByTestId("prompt").fill("New project draft");
  const newProjectChat = await picker.inputValue();
  await page.reload();
  await page.waitForFunction(id => document.querySelector('[aria-label="Project chats"]')?.value === id, newProjectChat);
  assert.equal(await page.getByTestId("prompt").inputValue(), "New project draft");
  page.once("dialog", dialog => dialog.accept());
  assert.match(await localTool("load_song", {key:libraryKey,confirm:true}), /^Loaded/);
  assert.equal(await picker.inputValue(), firstChat);
  assert.equal(await picker.locator("option").count(), 2);
  assert.match(await localTool("read_conversation_turn", {id:"archive-17"}), /Kept earlier melody 17/);
  assert.doesNotMatch(await localTool("get_project", {}), /localChatProject|Second conversation draft|Archived melody/);
  // Exercise the v1 upgrade in a separate database, leaving the original QA archive intact.
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const open = indexedDB.open.bind(indexedDB);
    const fixture = "qa-conversation-v1";
    const session = JSON.parse(localStorage.getItem("omnisynth.lastSession"));
    delete session.localChatProject;
    delete session.projectId;
    localStorage.removeItem("omnisynth.openProject");
    localStorage.setItem("omnisynth.lastSession", JSON.stringify(session));
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.removeItem("omnisynth.originalChatClaimed");
    const seed = open(fixture, 1);
    seed.onupgradeneeded = () => {
      const turns = seed.result.createObjectStore("turns", {keyPath:"id"});
      turns.createIndex("at", "at");
      turns.put({id:"v1", at:123, prompt:"Original session", attachments:[], events:[], messages:[], outcome:"complete"});
    };
    seed.onsuccess = () => seed.result.close();
    indexedDB.open = (name, ...args) => open(name === "omnisynth-conversation" ? fixture : name, ...args);
  });
  await page.reload();
  await page.getByTestId("conversation").getByText("Original session", {exact:true}).waitFor();
  await page.getByRole("button", {name:"New chat", exact:true}).click();
  assert.match(await localTool("read_conversation_turn", {id:"v1"}), /No conversation turn/);
  await page.reload();
  await page.waitForFunction(() => {
    const session = JSON.parse(localStorage.getItem("omnisynth.lastSession"));
    return session.localChatProject && session.localChatProject !== "legacy" &&
      document.querySelector('[aria-label="Project chats"]')?.value === session.localChatProject;
  });
  assert.equal(await page.getByTestId("chat-turn").count(), 0);
  // Main window must block navigation to untrusted file:// URLs (run last so Playwright's navigation tracker doesn't wait on an aborted load).
  const evilHtml = join(out, "evil-nav.html");
  writeFileSync(evilHtml, "<!doctype html><html><body>evil</body></html>");
  const beforeUrl = page.url();
  await page.evaluate((target) => { window.location.href = target; }, pathToFileURL(evilHtml).href);
  await page.waitForTimeout(200);
  assert.equal(page.url(), beforeUrl, "Main window must block navigation to untrusted file:// URLs");
  assert.deepEqual(errors, []);
  writeFileSync(join(out, "proof.json"), JSON.stringify({ passed: true, checks: ["feedback isolation and copy", "multi-turn context", "tool transcript replay", "question without mutation or auto-play", "syntax recovery", "AbortError cancel", "reload history", "reload draft and engine", "bridge draft preservation", "bridge history privacy", "local chat picker and drafts", "per-project recovery", "library chat restore", "chat search isolation", "v1 migration", "62-turn archive", "older history search", "older message scroll anchor", "Tone preservation", "first valid syntax repair", "single ordinary-question request", "single padded reply in view and history", "overlapping evaluation ownership", "prompt stop", "expired queue does not play", "closed audio context before frame disposal", "isolated visuals frame (no preload, opaque origin, sketch round trip)"], limitations: ["Deterministic model fixture; actual model prompt QA is separate"] }, null, 2));
  console.log("Conversation native smoke passed.");
} catch (error) {
  try { if (session?.page) await session.page.screenshot({ path: join(out, "failure.png") }); } catch {}
  throw error;
} finally {
  for (const res of pendingCancelResponses) { try { res.destroy(); } catch {} }
  await new Promise((resolve) => mockServer.close(() => resolve()));
  if (session) await session.close();
}
