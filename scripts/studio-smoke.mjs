// Uses the browser studio the way someone with only a browser would: from a shared song, through sign-in,
// to a song of their own that is still there tomorrow. Ditto is a stand-in here; nothing leaves this computer.
// Needs `VITE_WEB_STUDIO=on bun run build:web`. Usage: node scripts/studio-smoke.mjs [output folder]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium } from "playwright-core";
import { projectLink } from "../shared/project.ts";

const out = process.argv[2] || ".tmp/studio-qa";
mkdirSync(out, { recursive: true });
const APP = "https://app.omnisynth.music", SHARE = "https://share.omnisynth.music";
const beat = (marks) => [...marks].map((mark) => mark === "x" ? { hit: true, velocity: 0.8 } : { rest: true });
const song = {
  version: 3, visuals: "osc(7, 0.1).out()", name: "Rainy day", timestamp: 0, bpm: 78, timeSignature: [4, 4], key: "D", scale: "dorian", customPatches: [], masterFx: [], modulations: [], sections: [], arrangement: [],
  tracks: [["kick", "Soft drum", "real-kick", "x.......x.x....."], ["snare", "Snappy drum", "real-snare", "....x.......x..."]].map(([id, name, instrument, marks]) =>
    ({ id, name, instrument, volume: -8, pan: 0, muted: false, solo: false, rules: [], seed: beat(marks), pattern: { subdivision: "16n", notes: beat(marks) } })),
};

// ---- the web host, with the headers the real one must send
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".txt": "text/plain", ".json": "application/json" };
const pageCsp = (connect) => `default-src 'self'; script-src 'self' blob:; connect-src 'self' data: blob: ${connect}; style-src 'self' 'unsafe-inline'; media-src 'self' blob: data:; img-src 'self' blob: data:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`;
const CONNECT = {
  [SHARE]: "https://api.heyditto.ai/app-artifacts/v1/shares/ https://api.heyditto.ai/app-artifacts/v1/profiles/",
  [APP]: "https://api.heyditto.ai/token https://api.heyditto.ai/userinfo https://api.heyditto.ai/app-artifacts/v1/ https://router.heyditto.ai/v1/ https://share.omnisynth.music/sets/",
};
const frameCsp = (origin) => `sandbox allow-scripts; default-src 'none'; script-src ${origin}/workstation/ 'unsafe-eval' blob:; style-src 'unsafe-inline'; connect-src data: blob:; media-src data: blob:; img-src data: blob:; worker-src blob:; frame-ancestors ${origin}; object-src 'none'; base-uri 'none'; form-action 'none'`;
function host(route) {
  const url = new URL(route.request().url()), path = url.pathname;
  const file = path.startsWith("/workstation/") ? join("dist-web", path.slice(13)) : join("dist-web", "index.html");
  if (path.includes("..") || !existsSync(file) || statSync(file).isDirectory()) return route.fulfill({ status: 404, body: "" });
  const frame = /^\/workstation\/(?:hydra|strudel)\//.test(path);
  return route.fulfill({
    status: 200, body: readFileSync(file), contentType: types[extname(file)] ?? "application/octet-stream",
    headers: { "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", ...(frame ? { "content-security-policy": frameCsp(url.origin), "access-control-allow-origin": "*" } : { "content-security-policy": pageCsp(CONNECT[url.origin]) }) },
  });
}

// ---- Ditto
const ditto = { files: new Map(), access: new Set(), refresh: new Map(), asked: 0, codes: new Map(), spend: true, who: "alice", tokens: 0, grants: [], prompts: [], limit: false };
const mint = (scope) => { const n = ++ditto.tokens; ditto.access.add(`access-${n}`); ditto.refresh.set(`refresh-${n}`, scope); return { access_token: `access-${n}`, refresh_token: `refresh-${n}`, token_type: "Bearer", expires_in: 3600, scope }; };
const summary = (id, data) => { const file = ditto.files.get(id); return { id, title: file.title, format: file.format, revision: file.revision, updatedAt: new Date(1767225600000 + 1000 * file.revision).toISOString(), ...(file.shareId ? { shareId: file.shareId, handle: ditto.who } : {}), ...(data ? { data: file.data } : {}) }; };
async function api(route) {
  const request = route.request(), url = new URL(request.url()), method = request.method();
  const cors = { "access-control-allow-origin": request.headers().origin === SHARE ? SHARE : APP, "access-control-allow-headers": "content-type, authorization", "access-control-allow-methods": "GET, POST, PUT, DELETE" };
  const answer = (body, status = 200) => route.fulfill({ status, headers: cors, contentType: "application/json", body: status === 204 ? "" : JSON.stringify(body) });
  if (method === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  if (url.pathname === "/authorize") {
    const get = (name) => url.searchParams.get(name);
    assert.equal(get("redirect_uri"), APP + "/callback");
    assert.equal(get("code_challenge_method"), "S256");
    const code = `code-${++ditto.asked}`;
    ditto.codes.set(code, { challenge: get("code_challenge"), scope: get("scope").split(" ").filter((scope) => ditto.spend || scope !== "credits:spend").join(" ") });
    const back = `${get("redirect_uri")}?${new URLSearchParams({ code, state: get("state"), iss: "https://api.heyditto.ai" })}`;
    // Someone saying yes at once. A plain redirect would leave the stand-ins and go to the network.
    return route.fulfill({ status: 200, contentType: "text/html", body: `<script>location.replace(${JSON.stringify(back)})</script>` });
  }
  if (url.pathname === "/token") {
    const form = new URLSearchParams(request.postData());
    ditto.grants.push(form.get("grant_type"));
    // Codes and refresh tokens work once, and a renewal never allows more than the sign-in did.
    if (form.get("grant_type") === "refresh_token") {
      const scope = ditto.refresh.get(form.get("refresh_token"));
      ditto.refresh.delete(form.get("refresh_token"));
      // The scope is left out, as the standard allows when it has not changed.
      return scope ? answer({ ...mint(scope), scope: undefined }) : answer({ error: "invalid_grant" }, 400);
    }
    const code = ditto.codes.get(form.get("code"));
    ditto.codes.delete(form.get("code"));
    if (!code) return answer({ error: "invalid_grant" }, 400);
    assert.equal(createHash("sha256").update(form.get("code_verifier")).digest("base64url"), code.challenge, "the verifier belongs to the request");
    return answer(mint(code.scope));
  }
  const share = /^\/app-artifacts\/v1\/shares\/([\w-]+)$/.exec(url.pathname)?.[1];
  if (share && method === "GET") {
    const [id] = [...ditto.files].find(([, file]) => file.shareId === share) ?? [];
    return id ? answer({ ...summary(id, true), clientId: "omnisynth-15ab81" }) : answer({}, 404);
  }
  if (!ditto.access.has(request.headers().authorization?.replace("Bearer ", ""))) return answer({}, 401);
  if (url.pathname === "/userinfo") return answer({ sub: `user-${ditto.who}`, preferred_username: ditto.who });
  if (url.pathname === "/v1/chat/completions") {
    const body = request.postDataJSON();
    ditto.prompts.push(body);
    if (ditto.limit) return answer({ error: { code: "app_spend_not_authorized", message: "limit" } }, 402);
    const call = (name, args) => answer({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: `call-${ditto.prompts.length}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] });
    return body.messages.at(-1).role === "tool" ? call("done", { summary: "Faster now." }) : call("set_bpm", { bpm: 132 });
  }
  if (url.pathname === "/v1/models") return answer({ data: [] });
  const id = /\/files\/([\w-]+)$/.exec(url.pathname)?.[1];
  if (method === "GET") return id ? ditto.files.has(id) ? answer(summary(id, true)) : answer({}, 404) : answer({ items: [...ditto.files.keys()].map((key) => summary(key)) });
  const body = method === "DELETE" ? {} : request.postDataJSON();
  if (method === "POST") {
    const made = `file-${ditto.files.size + 1}`;
    ditto.files.set(made, { title: body.title, format: body.format, data: body.data, revision: 1, ...(url.pathname.endsWith("/shares") ? { shareId: `page-${ditto.files.size + 1}` } : {}) });
    return answer(summary(made));
  }
  const file = ditto.files.get(id);
  if (!file || file.shareId) return answer({}, 404);
  if (body.ifRevision !== file.revision) return answer({}, 409);
  ditto.files.set(id, { ...file, title: body.title, data: body.data, revision: file.revision + 1 });
  return answer(summary(id));
}

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required", "--force-device-scale-factor=2"], ...(process.env.OMNISYNTH_CHROMIUM ? { executablePath: process.env.OMNISYNTH_CHROMIUM } : { channel: "chrome" }) });
const problems = [];
async function visitor(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 850 }, deviceScaleFactor: options.isMobile ? 2 : undefined, ...options });
  await context.route("**/*", (route) => route.abort());
  for (const origin of [APP, SHARE]) await context.route(`${origin}/**`, host);
  await context.route(/^https:\/\/(api|router)\.heyditto\.ai\//, api);
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => { if (/Content Security Policy|CORS/i.test(message.text())) problems.push(message.text()); });
  page.on("dialog", (dialog) => void dialog.accept());
  return page;
}
const saved = (page) => page.locator('[data-testid="save-status"][data-state="saved"]').waitFor({ timeout: 8000 });
const until = async (what, check) => { for (let i = 0; i < 80; i++) { if (check()) return; await new Promise((done) => setTimeout(done, 100)); } assert.fail(what); };
const name = (page) => page.getByTestId("song-name").inputValue();
const drafts = () => [...ditto.files.values()].filter((file) => !file.shareId);

try {
  // ---- from a shared song to one's own
  const page = await visitor();
  await page.goto(await projectLink(song));
  await page.getByTestId("listen-play").click();
  await page.getByTestId("make-yours").click();
  await page.getByRole("button", { name: "Faster" }).click();
  await page.getByTestId("open-studio").click();
  await page.waitForURL(`${APP}/**`);
  await page.getByRole("heading", { name: "Make this song yours" }).waitFor();
  assert.equal(await page.getByTestId("transport").count(), 0, "no studio before signing in");
  await page.screenshot({ path: join(out, "1-sign-in.png") });
  await page.getByTestId("signin-go").click();
  await page.getByTestId("transport").waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid="song-name"]')?.value === "My Rainy day");
  assert.equal(page.url(), APP + "/", "neither the code nor the shared song stays in the address");
  assert.equal(drafts().length, 0, "a song that was only opened is not saved");
  await page.getByTestId("song-name").fill("Sunny day");
  await page.getByTestId("song-name").press("Enter");
  await saved(page);
  assert.deepEqual(drafts().map((file) => [file.title, file.data.bpm, file.data.tracks.length]), [["Sunny day", 84, 2]]);
  await page.screenshot({ path: join(out, "2-studio.png") });
  console.log("PASS a shared song opens in the studio after sign-in and saves as a copy");

  // ---- it is still there
  await page.reload();
  await page.getByTestId("transport").waitFor();
  assert.equal(await name(page), "Sunny day");
  await saved(page);
  assert.equal(drafts().length, 1, "a reload makes no copy");
  assert.notEqual(await page.evaluate(() => localStorage.getItem("omnisynth.visuals")), song.visuals, "someone else's visuals wait for Run after a reload");
  assert.equal(drafts()[0].data.visuals, song.visuals, "but they stay in the song");

  // ---- Producer
  await page.getByTestId("prompt").fill("Make it faster");
  await page.getByTestId("generate").click();
  await until("Producer changes the song", () => drafts()[0].data.bpm === 132);
  assert.ok(ditto.prompts.every((prompt) => prompt.model === "anthropic/claude-sonnet-5.5"), "a model with a set price");
  await page.getByText("Faster now.").first().waitFor();
  await page.screenshot({ path: join(out, "3-producer.png") });
  ditto.limit = true;
  await page.getByTestId("prompt").fill("More");
  await page.getByTestId("generate").click();
  await page.getByTestId("conversation").getByText("daily amount").waitFor();
  ditto.limit = false;
  console.log("PASS Producer edits the song with the account's credits, and says when the limit is reached");

  // ---- both song engines run in their own frames here
  await page.getByTestId("play").click();
  await page.getByRole("button", { name: /^(Stop|Pause)$/ }).first().click();
  await page.getByTestId("song-setup").click();
  await page.getByTestId("music-engine").selectOption("strudel");
  await page.keyboard.press("Escape");
  // It plays a song written as code, which only its own frame may run.
  await page.getByTestId("prism").click();
  await page.getByTestId("strudel-evaluate").click();
  await page.locator('[data-testid="play"].playing').waitFor({ timeout: 20_000 });
  await page.getByTestId("play").click();
  assert.equal(await page.locator("iframe").evaluateAll((frames) => frames.every((frame) => { try { return !frame.contentDocument; } catch { return true; } })), true, "song code cannot reach the page");
  await page.getByTestId("song-setup").click();
  await page.getByTestId("music-engine").selectOption("tone");
  await page.keyboard.press("Escape");
  console.log("PASS Tone and Strudel both play");

  // ---- publish, then another song and back
  await page.getByRole("button", { name: "Publish" }).click();
  await page.getByTestId("publish-send").click();
  await page.getByTestId("publish").getByLabel("Project link").waitFor();
  assert.match(await page.getByTestId("publish").getByLabel("Project link").inputValue(), /\/p\/page-/);
  await page.getByTestId("publish").getByRole("button", { name: "Close" }).click();
  await page.getByTestId("project-menu").click();
  await page.getByText("New", { exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="song-name"]')?.value === "Untitled");
  await page.getByTestId("project-menu").click();
  await page.getByText("Open…", { exact: true }).click();
  const list = page.getByTestId("project-files");
  await list.getByText("Sunny day").waitFor();
  assert.equal(await list.getByRole("listitem").count(), 1, "the published page is not a second song");
  await page.screenshot({ path: join(out, "4-open.png") });
  await list.getByText("Sunny day").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="song-name"]')?.value === "Sunny day");
  console.log("PASS publishing, starting over and coming back");

  // ---- someone else opens the published page straight in the studio
  const friend = await visitor({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const published = [...ditto.files.values()].find((file) => file.shareId).shareId;
  ditto.spend = false;
  await friend.goto(`${APP}/p/${published}`);
  await friend.screenshot({ path: join(out, "5-phone-sign-in.png") });
  await friend.getByTestId("signin-go").tap();
  await friend.getByText("Your copy of a song by").waitFor();
  assert.ok(await friend.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the studio fits a phone");
  await friend.screenshot({ path: join(out, "6-phone-studio.png") });
  await friend.getByTestId("toggle-composer").tap();
  await friend.getByTestId("producer-pick").tap();
  await friend.getByTestId("allow-spending").waitFor();
  await friend.screenshot({ path: join(out, "7-phone-settings.png") });
  await friend.context().close();
  ditto.spend = true;
  console.log("PASS a published song opens as a copy on a phone, and Producer asks before it can spend");

  // ---- an hour later
  ditto.access.clear();
  await page.getByTestId("song-name").fill("Evening");
  await page.getByTestId("song-name").press("Enter");
  await until("the sign-in renews itself", () => drafts()[0].title === "Evening");
  assert.equal(ditto.grants.at(-1), "refresh_token");
  // ---- and once Ditto says no
  ditto.access.clear();
  ditto.refresh.clear();
  await page.getByTestId("song-name").fill("Night");
  await page.getByTestId("song-name").press("Enter");
  await page.getByTestId("session-ended").waitFor();
  await page.screenshot({ path: join(out, "8-ended.png") });
  await page.getByTestId("session-ended").getByRole("button").click();
  await until("work done while signed out is saved after signing in", () => drafts()[0].title === "Night");
  await page.waitForFunction(() => document.querySelector('[data-testid="song-name"]')?.value === "Night");
  assert.equal(drafts().length, 1);
  console.log("PASS a sign-in renews itself, and one that ends loses nothing");

  // ---- someone else signs in on the same computer
  await saved(page);
  ditto.access.clear();
  ditto.refresh.clear();
  ditto.who = "bob";
  await page.reload();
  await page.getByTestId("session-ended").getByRole("button").click();
  await page.waitForFunction(() => localStorage.getItem("omnisynth.owner") === "user-bob" && document.querySelector('[data-testid="song-name"]')?.value === "Untitled");
  assert.equal(await page.getByText("Make it faster").count(), 0, "no chat of the person before");
  const chatsKept = () => page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open("omnisynth-conversation");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const stores = [...open.result.objectStoreNames];
      if (!stores.length) { open.result.close(); return resolve(0); }
      const count = open.result.transaction(stores).objectStore(stores[0]).count();
      count.onsuccess = () => { open.result.close(); resolve(count.result); };
    };
  }));
  assert.equal(await chatsKept(), 0, "nor in the browser's storage");
  console.log("PASS another account finds none of the last one's work");

  // ---- signed out from another tab while this one is still working
  await page.evaluate(() => new Promise((resolve, reject) => {
    const gone = indexedDB.deleteDatabase("omnisynth-conversation");
    gone.onsuccess = resolve;
    gone.onerror = reject;
  }));
  await page.getByTestId("prompt").fill("One more");
  await page.getByTestId("generate").click();
  await page.getByText("could not be saved").first().waitFor();
  assert.ok(!(await page.evaluate(() => indexedDB.databases())).some((kept) => kept.name === "omnisynth-conversation"), "removed chats do not come back");

  // ---- leaving
  await page.getByTestId("more-menu").click();
  await page.getByTestId("settings").click();
  await page.screenshot({ path: join(out, "9-settings.png") });
  await page.getByTestId("sign-out").click();
  await page.getByRole("heading", { name: "Make music in your browser" }).waitFor();
  assert.deepEqual(await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]), [], "nothing of the account stays");
  await page.goto(`${APP}/callback?code=stolen&state=guess`);
  await page.getByText("That sign-in expired").waitFor();
  await page.goto(`${SHARE}/project/`);
  await page.waitForURL(`${APP}/`);
  assert.deepEqual(problems, []);
  console.log("PASS signing out clears the browser, and a forged answer is refused");
} finally { await browser.close(); }
