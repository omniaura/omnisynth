// Safari plays sound from the sandboxed Strudel frame only after a tap inside it, and "self" in the
// frame's own policy matches nothing there. Run with `bun run test:engine`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  TAP_WAIT_TIMEOUT_MS,
  createStrudelMessageReceiver,
  needsTap,
  tapTimerDelay,
} from "./strudel";

const read = (path: string) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");

test("the frame's button appears only when a waiting song stays silent", () => {
  let tap = needsTap("suspended", true, null, 1000);
  assert.deepEqual(tap, { since: 1000, show: false }, "other browsers start within a moment");
  tap = needsTap("suspended", true, tap.since, 1800);
  assert.equal(tap.show, true);
  assert.deepEqual(needsTap("running", true, tap.since, 1900), { since: null, show: false });
  assert.deepEqual(needsTap("suspended", false, 1000, 9000), { since: null, show: false }, "nothing is waiting to play");
});

test("tap overlay uses a bounded timeout ceiling and restores normal command timeout on hide", () => {
  assert.ok(Number.isFinite(TAP_WAIT_TIMEOUT_MS) && TAP_WAIT_TIMEOUT_MS >= 30_000 && TAP_WAIT_TIMEOUT_MS <= 300_000);
  assert.equal(tapTimerDelay(true, 15_000), TAP_WAIT_TIMEOUT_MS);
  assert.equal(tapTimerDelay(true, TAP_WAIT_TIMEOUT_MS + 5_000), TAP_WAIT_TIMEOUT_MS + 5_000);
  assert.equal(tapTimerDelay(false, 15_000), 15_000);
  assert.equal(tapTimerDelay(false, 2_000), 2_000);
});

test("tap-resumed control messages require authenticated source, origin, and one-time token", () => {
  const frameWindow = { id: "strudel-frame" } as unknown as MessageEventSource;
  const attackerWindow = { id: "attacker" } as unknown as MessageEventSource;
  const validToken = "0123456789abcdef0123456789abcdef";
  const tapEvents: Record<string, unknown>[] = [];
  let readyToken = "";

  const receive = createStrudelMessageReceiver({
    getSource: () => frameWindow,
    expectedOrigin: "null",
    onReady: (token) => {
      readyToken = token;
    },
    onInitError: () => {
      throw new Error("unexpected init error");
    },
    onMeter: () => {},
    onReply: () => {},
    onTapResumed: (data) => {
      tapEvents.push(data);
    },
  });

  // Pre-ready tap-resumed must be ignored.
  receive({
    source: frameWindow,
    origin: "null",
    data: { channel: "omnisynth-strudel", type: "tap-resumed", token: validToken, id: 1, operation: 1, state: { audioContext: "running" } },
  } as MessageEvent);
  assert.equal(tapEvents.length, 0);

  // Complete one-time bootstrap handshake.
  receive({
    source: frameWindow,
    origin: "null",
    data: { channel: "omnisynth-strudel", type: "ready", token: validToken },
  } as MessageEvent);
  assert.equal(readyToken, validToken);

  // Forged token, wrong source, wrong origin, or wrong channel must be rejected.
  receive({
    source: frameWindow,
    origin: "null",
    data: { channel: "omnisynth-strudel", type: "tap-resumed", token: "forged-token-000000", id: 1, operation: 1, state: { audioContext: "running" } },
  } as MessageEvent);
  receive({
    source: attackerWindow,
    origin: "null",
    data: { channel: "omnisynth-strudel", type: "tap-resumed", token: validToken, id: 1, operation: 1, state: { audioContext: "running" } },
  } as MessageEvent);
  receive({
    source: frameWindow,
    origin: "https://evil.example",
    data: { channel: "omnisynth-strudel", type: "tap-resumed", token: validToken, id: 1, operation: 1, state: { audioContext: "running" } },
  } as MessageEvent);
  receive({
    source: frameWindow,
    origin: "null",
    data: { channel: "other-channel", type: "tap-resumed", token: validToken, id: 1, operation: 1, state: { audioContext: "running" } },
  } as MessageEvent);
  assert.equal(tapEvents.length, 0);

  // Authenticated tap-resumed is delivered.
  receive({
    source: frameWindow,
    origin: "null",
    data: { channel: "omnisynth-strudel", type: "tap-resumed", token: validToken, id: 7, operation: 3, state: { audioContext: "running" } },
  } as MessageEvent);
  assert.equal(tapEvents.length, 1);
  assert.equal(tapEvents[0].id, 7);
  assert.equal(tapEvents[0].operation, 3);
});

test("the frame has the button, isolates it, and awaits host tap-ack before untrusted evaluation", () => {
  const html = read("strudel/index.html");
  const frameSrc = read("strudel/main.ts");
  const hostSrc = read("src/engine/strudel.ts");

  assert.match(html, /<button id="start-sound"/);
  assert.match(frameSrc, /getElementById\("start-sound"\)/);
  assert.match(frameSrc, /scopedListeners\.addHostListener\(startSoundButton,\s*"click"/);
  assert.match(frameSrc, /if \(!startSoundActive \|\| !isTrustedEvent\(event\) \|\| !_AudioContextResume\) return;/);
  assert.match(frameSrc, /if \(!IS_WEB_MODE\)\s*\{\s*detachStartSoundButton\(\);/s);
  assert.match(frameSrc, /if \(action === "tap-ack"\)/);
  assert.match(frameSrc, /cancelPendingTapWait\(/);

  // Ordering invariant: untrusted evaluate(code, false) must never run before tap-resumed + tap-ack completes.
  const tapResumedIdx = frameSrc.indexOf('type: "tap-resumed"');
  const awaitAckIdx = frameSrc.indexOf("await ackPromise;");
  const evalCallIdx = frameSrc.indexOf("const evalPromise = evaluate(code, false);");
  assert.ok(tapResumedIdx > 0 && awaitAckIdx > tapResumedIdx && evalCallIdx > awaitAckIdx,
    "strudel/main.ts must send tap-resumed and await tap-ack before running untrusted evaluate(code, false)");

  assert.match(hostSrc, /if \(!web\) frame\.sandbox\.add\("allow-same-origin"\)/);
  assert.match(hostSrc, /call\.timer = setTimeout\(call\.expire,\s*tapTimerDelay\(show,\s*call\.limit\)\)/);
  assert.doesNotMatch(hostSrc, /if \(!show\) call\.timer = setTimeout/);
  assert.match(hostSrc, /onTapResumed:\s*\(data\)\s*=>/);
  assert.match(hostSrc, /action:\s*"tap-ack"/);
  assert.match(hostSrc, /ownedFrame\.style\.cssText = FRAME_HIDDEN;\s*ownedFrame\.setAttribute\("aria-hidden",\s*"true"\);/);
});

test("both web frames name the site for their scripts, not only 'self'", () => {
  for (const config of ["vite.strudel.config.ts", "vite.hydra.config.ts"]) {
    assert.match(read(config), /script-src 'self' https:\/\/share\.omnisynth\.music\/workstation\/ /, config);
  }
});
