import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { launchOverCdp, WINDOWS_ENV } from "./qa-launch.mjs";
import { checkTempoHistory } from "./tempo-history-qa.mjs";
import { withCleanup } from "./with-cleanup.mjs";
import { chooseEngine, findFrame, openMenu, openStudio } from "./open-studio.mjs";

const executablePath = process.argv[2];
if (!executablePath) throw new Error("Usage: node scripts/package-smoke.mjs /path/to/OmniSynth.app/Contents/MacOS/OmniSynth");
mkdirSync(".tmp", { recursive: true });
// A report or screenshot from an earlier run must never stand in for this one.
for (const stale of ["release/package-qa.json", "release/package-qa.png", "release/package-qa-failure.png"]) rmSync(stale, { force: true });
const root = mkdtempSync(resolve(".tmp/package-qa-"));
const home = join(root, "home");
const profile = join(home, "Library", "Application Support", "OmniSynth");
const ditto = join(home, "Library", "Application Support", "Ditto");
mkdirSync(profile, { recursive: true });
mkdirSync(ditto, { recursive: true });
const sentinel = join(ditto, "coexistence.json");
writeFileSync(sentinel, '{"preserve":"Ditto fixture"}');
// No real home, agent logins, env credentials, login-shell config or user data.
const env = Object.fromEntries([...WINDOWS_ENV, "PATH", "DISPLAY", "XAUTHORITY", "TMPDIR"].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
Object.assign(env, { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), SHELL: "/bin/sh", OMNISYNTH_QA_USER_DATA_DIR: profile });
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
let session;
await withCleanup(async () => {
try {
  session = await launchOverCdp({ executablePath: resolve(executablePath), env, timeout: 60000 });
  const { page } = session;
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.getByTestId("app").waitFor({ timeout: 30000 });
  assert.ok(await page.getByTestId("play-view").isVisible(), "A new install opens on the simple view");
  await openStudio(page);
  const appVersion = await page.evaluate(() => window.omnisynth.version);
  const appTitle = await page.title();
  assert.equal(appVersion, pkg.version);
  assert.match(appTitle, /OmniSynth/);
  await openMenu(page, "more-menu");
  await page.getByTestId("settings").click();
  await page.getByTestId("settings-modal").waitFor();
  await page.getByTestId("settings-close").click();
  await page.getByTestId("add-track").click();
  await page.getByTestId("track-track-1").waitFor();
  for (const i of [0, 4, 8, 12]) await page.getByTestId("track-track-1").locator(".step").nth(i).click();
  await page.getByTestId("play").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="play"]')?.classList.contains("playing"));
  await page.getByTestId("play").click();
  const info = await page.evaluate(() => window.omnisynth.bridge.info());
  assert.ok(info?.port);
  assert.equal("token" in info, false, "Renderer bridge.info() must not expose the bearer token");
  assert.equal(info.appPath, resolve(executablePath));
  const discovery = JSON.parse(readFileSync(join(profile, "bridge.json"), "utf8"));
  assert.equal(discovery.port, info.port);
  assert.ok(typeof discovery.token === "string" && discovery.token.length > 16);
  const base = `http://127.0.0.1:${info.port}`;
  const health = await (await fetch(`${base}/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.version, pkg.version);
  const identity = { name: "OmniSynth", version: appVersion, userData: "isolated QA profile", packaged: true };
  assert.equal((await fetch(`${base}/tools`)).status, 401);
  assert.equal((await fetch(`${base}/tools`, { headers: { Authorization: `Bearer ${discovery.token}`, Origin: "https://example.invalid" } })).status, 403);
  const state = await (await fetch(`${base}/state`, { headers: { Authorization: `Bearer ${discovery.token}` } })).json();
  assert.ok(state.tracks.some((track) => track.id === "track-1"));
  const tool = async (name, args = {}) => {
    const response = await fetch(`${base}/tools/${name}`, { method: "POST", headers: { Authorization: `Bearer ${discovery.token}`, "Content-Type": "application/json" }, body: JSON.stringify(args) });
    return response.json();
  };
  await chooseEngine(page, "strudel");
  assert.equal((await tool("evaluate_strudel", { code: "stack(" })).ok, false);
  const evaluated = await tool("evaluate_strudel", { code: 'setcpm(30); note("c3 eb3 g3 bb3").s("sine").gain(0.2)' });
  assert.equal(evaluated.ok, true, evaluated.error);
  assert.equal(JSON.parse(evaluated.result).playing, true);
  // The tool replies over HTTP, so it can overtake the browser's own report that the frame loaded.
  const audioFrame = await findFrame(page, "/strudel/index.html");
  assert.ok(audioFrame, `Packaged Strudel frame did not load; frames: ${page.frames().map((frame) => frame.url()).join(", ")}`);
  assert.equal(await audioFrame.evaluate(() => typeof window.omnisynth), "undefined");
  const strudelState = await (await fetch(`${base}/state`, { headers: { Authorization: `Bearer ${discovery.token}` } })).json();
  assert.equal(strudelState.musicEngine, "strudel");
  assert.ok(strudelState.tracks.some((track) => track.id === "track-1"));
  assert.equal((await tool("stop")).ok, true);
  await checkTempoHistory(page, tool);
  mkdirSync("release", { recursive: true });
  await page.screenshot({ path: "release/package-qa.png" });
  await page.evaluate(() => localStorage.setItem("omnisynth.release-qa", "profile persists"));
  await page.reload();
  await page.getByTestId("app").waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("omnisynth.release-qa")), "profile persists");
  // Text typed while the old project is still closing is discarded, so wait for that to finish.
  const newProject = async () => {
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page.locator(".projects").getByText("Working…").waitFor({ state: "hidden" });
    // The old song's view, prompt included, is replaced a moment later. Only a song can be exported.
    await page.getByTestId("export").waitFor({ state: "detached" });
  };
  // The first thing a new person does, with no AI connected: ask for music and touch it.
  await openMenu(page, "more-menu");
  await page.getByTestId("mode-simple").click();
  page.once("dialog", (dialog) => void dialog.accept());
  await newProject();
  await page.getByTestId("play-input").fill("music for a party");
  await page.getByTestId("play-input").press("Enter");
  await page.getByTestId("part-kick").waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid="play-toggle"]')?.getAttribute("aria-label") === "Stop");
  const kick = page.getByTestId("part-kick").locator(".part-name");
  await kick.click();
  await page.waitForFunction(() => document.querySelector('[data-testid="part-kick"] .part-name')?.getAttribute("aria-pressed") === "false");
  await page.getByTestId("play-reply").filter({ hasText: "choose your AI" }).waitFor();
  await page.screenshot({ path: "release/package-simple.png" });
  await page.getByTestId("play-toggle").click();
  // The same request while the sound output never becomes ready, as with a missing or connecting device.
  await page.addInitScript(() => {
    AudioContext.prototype.resume = () => new Promise(() => {});
    Object.defineProperty(AudioContext.prototype, "state", { get: () => "suspended" });
  });
  await page.reload();
  await page.getByTestId("part-kick").waitFor();
  page.once("dialog", (dialog) => void dialog.accept());
  await newProject();
  await page.getByTestId("part-kick").waitFor({ state: "detached" });
  await page.getByTestId("play-input").fill("music for a party");
  await page.getByTestId("play-input").press("Enter");
  await page.getByTestId("part-kick").waitFor({ timeout: 15000 });
  assert.equal(readFileSync(sentinel, "utf8"), '{"preserve":"Ditto fixture"}');
  assert.deepEqual(errors, []);
  mkdirSync("release", { recursive: true });
  writeFileSync("release/package-qa.json", JSON.stringify({ identity, checks: ["packaged identity", "settings", "track edit", "play/stop UI", "bridge auth", "bridge state", "tempo typing and dragging", "Strudel scheduler tempo", "project undo/redo", "profile reload", "simple view plays with no AI", "Ditto fixture untouched"], limitations: ["No production credentials or inference", "No audio-output assertion", "No simultaneous live Ditto process or real keychain encryption assertion"] }, null, 2));
  console.log("Packaged OmniSynth smoke passed (isolated profile; Ditto fixture preserved).");
} catch (error) {
  try {
    mkdirSync("release", { recursive: true });
    if (session?.page) {
      // Hosted runs keep only the log, so say what was on screen.
      console.error("On screen:", (await session.page.locator("body").innerText({ timeout: 3000 })).replace(/\s+/g, " ").slice(0, 1500));
      await session.page.screenshot({ path: "release/package-qa-failure.png" });
    }
  } catch { /* Screenshot failure must not hide the original UI assertion. */ }
  throw error;
}
}, [
  async () => { if (session) await session.close(); },
  () => { assert.equal(existsSync(join(profile, "bridge.json")), false, "Bridge discovery file was not cleaned up on quit."); },
]);
