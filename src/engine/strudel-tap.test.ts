// Safari plays sound from the sandboxed Strudel frame only after a tap inside it, and "self" in the
// frame's own policy matches nothing there. Run with `bun run test:engine`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { needsTap } from "./strudel";

const read = (path: string) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");

test("the frame's button appears only when a waiting song stays silent", () => {
  let tap = needsTap("suspended", true, null, 1000);
  assert.deepEqual(tap, { since: 1000, show: false }, "other browsers start within a moment");
  tap = needsTap("suspended", true, tap.since, 1800);
  assert.equal(tap.show, true);
  assert.deepEqual(needsTap("running", true, tap.since, 1900), { since: null, show: false });
  assert.deepEqual(needsTap("suspended", false, 1000, 9000), { since: null, show: false }, "nothing is waiting to play");
});

test("the frame has the button, and stays isolated from the page", () => {
  assert.match(read("strudel/index.html"), /<button id="start-sound"/);
  assert.match(read("strudel/main.ts"), /getElementById\("start-sound"\)/);
  assert.match(read("src/engine/strudel.ts"), /if \(!web\) frame\.sandbox\.add\("allow-same-origin"\)/);
});

test("both web frames name the site for their scripts, not only 'self'", () => {
  for (const config of ["vite.strudel.config.ts", "vite.hydra.config.ts"]) {
    assert.match(read(config), /script-src 'self' https:\/\/share\.omnisynth\.music\/workstation\/ /, config);
  }
});
