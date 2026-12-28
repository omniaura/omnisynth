import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { availableVersion, nextVersion, feed } from "./semantic-release.mjs";
import { createDownloadUpdates, createUpdates, isNewerVersion, MAX_UPDATE_FEED_BYTES, readWindowsUpdateFeed } from "../electron/updates.ts";

test("highest change since last release wins, including unclassified patches", () => {
  const next = (...messages) => nextVersion("0.2.9", "0.2.3", messages);
  for (const change of ["fix(security): bounds", "security: patch", "update dependencies"]) {
    assert.equal(next(change), "0.2.10");
  }
  assert.equal(next("feat(app): updates", "fix: crash"), "0.3.0");
  assert.equal(next("feat: new", "fix!: remove"), "1.0.0");
  assert.equal(next("refactor: api\n\nBREAKING CHANGE: remove"), "1.0.0");
  assert.equal(nextVersion("0.2.2", "0.5.0", ["fix: patch"]), "0.5.0");
  assert.throws(() => nextVersion("0.2.2-beta", "0.2.3", []));
});

test("static Mac feed pins the signed ZIP to the published tag", () => {
  const data = feed("0.3.0", "digest", 42, "date");
  const entry = data.releases.find(r => r.version === data.currentRelease);
  assert.equal(entry.updateTo.url, "https://github.com/omniaura/omnisynth/releases/download/v0.3.0/OmniSynth-0.3.0-mac-arm64.zip");
  assert.equal(entry.updateTo.sha256, "digest");
});

test("checks serialize, recover, and restart only on explicit choice", async () => {
  const updater = new EventEmitter();
  let checks = 0, installs = 0, choice = 1;
  updater.setFeedURL = config => assert.equal(config.serverType, "json");
  updater.checkForUpdates = () => checks++;
  updater.quitAndInstall = () => installs++;
  const labels = [], dialogs = [];
  const check = createUpdates(updater, "0.3.0", label => labels.push(label), async options => {
    dialogs.push(options);
    return choice;
  });
  check();
  updater.emit("error", Error("offline"));
  assert.equal(dialogs.length, 0);
  check();
  check(true);
  updater.emit("update-not-available");
  assert.equal(dialogs.length, 1);
  check();
  updater.emit("update-available");
  check();
  updater.emit("update-downloaded", {}, "", "0.3.1");
  await new Promise(setImmediate);
  assert.match(labels.at(-1), /0\.3\.1/);
  check();
  assert.equal(installs, 0);
  choice = 0;
  check(true);
  await new Promise(setImmediate);
  assert.equal(installs, 1);
  assert.equal(checks, 3);
});

test("a rejected dialog never restarts and the menu can retry", async () => {
  const updater = new EventEmitter();
  let attempts = 0, installs = 0;
  updater.quitAndInstall = () => installs++;
  const check = createUpdates(updater, "0.3.0", () => {}, async () => {
    if (++attempts === 1) throw Error("closing");
    return 0;
  });
  updater.emit("update-downloaded", {}, "", "0.3.1");
  await new Promise(setImmediate);
  assert.equal(installs, 0);
  check(true);
  await new Promise(setImmediate);
  assert.equal(installs, 1);
});

test("interrupted releases reserve versions without reusing tags or drafts", () => {
  assert.equal(availableVersion("0.3.0", ["v0.2.2"]), "0.3.0");
  assert.equal(availableVersion("0.3.0", ["v0.3.0", "v0.3.1", "v0.3.1"]), "0.3.2");
  assert.throws(() => availableVersion("0.3.0-beta", []));
  assert.throws(() => availableVersion("0.3.9007199254740991", ["v0.3.9007199254740991"]));
});

test("Pass 41: rapid manual update checks do not stack concurrent finish dialogs", async () => {
  const updater = new EventEmitter();
  updater.setFeedURL = () => {};
  updater.checkForUpdates = () => {
    updater.emit("update-not-available");
  };
  let openDialogs = 0;
  let resolveDialog;
  const check = createUpdates(updater, "0.4.2", () => {}, () => {
    openDialogs++;
    return new Promise((resolve) => { resolveDialog = resolve; });
  });
  check(true);
  check(true);
  check(true);
  assert.equal(openDialogs, 1, "concurrent manual update checks must not stack OS dialogs");
  resolveDialog(0);
  await new Promise(setImmediate);
  check(true);
  assert.equal(openDialogs, 2, "manual check after dismissing previous dialog must still work");
  resolveDialog(0);
});

test("Windows offers the download, never installs, and stays quiet in the background", async () => {
  assert.equal(isNewerVersion("0.10.0", "0.9.9"), true);
  for (const next of ["0.9.9", "0.9.8", "0.10.0-beta", "https://evil.example", undefined]) assert.equal(isNewerVersion(next, "0.9.9"), false);
  let feed = async () => ({ version: "0.4.0" }), choice = 1;
  const labels = [], dialogs = [], opened = [];
  const check = createDownloadUpdates(() => feed(), "0.3.0", label => labels.push(label), async options => { dialogs.push(options); return choice; }, async url => { opened.push(url); });
  await check();
  assert.equal(labels.at(-1), "Download OmniSynth 0.4.0…");
  assert.equal(dialogs.length, 0);
  await check(true);
  assert.equal(opened.length, 0);
  choice = 0;
  await check(true);
  assert.deepEqual(opened, ["https://github.com/omniaura/omnisynth/releases/latest/download/OmniSynth-windows-x64.exe"]);
  feed = async () => { throw Error("offline"); };
  await check();
  assert.equal(dialogs.length, 2);
  assert.equal(labels.at(-1), "Check for Updates…");
  await check(true);
  assert.match(dialogs.at(-1).message, /Couldn’t check/);
});

test("readWindowsUpdateFeed enforces HTTPS final URL and response size bounds", async () => {
  const okRes = new Response(JSON.stringify({ version: "0.23.0" }), { status: 200 });
  Object.defineProperty(okRes, "url", { value: "https://objects.githubusercontent.com/windows-x64.json" });
  assert.deepEqual(await readWindowsUpdateFeed(okRes), { version: "0.23.0" });

  const httpRes = new Response(JSON.stringify({ version: "0.23.0" }), { status: 200 });
  Object.defineProperty(httpRes, "url", { value: "http://downgraded.example/windows-x64.json" });
  await assert.rejects(() => readWindowsUpdateFeed(httpRes), /non-HTTPS/);

  const hugeRes = new Response(`{"version":"0.23.0","pad":"${"a".repeat(MAX_UPDATE_FEED_BYTES + 128)}"}`, { status: 200 });
  Object.defineProperty(hugeRes, "url", { value: "https://objects.githubusercontent.com/windows-x64.json" });
  await assert.rejects(() => readWindowsUpdateFeed(hugeRes), /exceeded maximum size/);
});
