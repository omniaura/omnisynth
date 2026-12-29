import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { shouldRevealUntrustedStrudel } from "./play-guard";

test("shouldRevealUntrustedStrudel blocks hidden untrusted Strudel playback in Simple view", () => {
  assert.equal(shouldRevealUntrustedStrudel({ selected: "strudel", isUntrustedDraft: true, mode: "simple" }), true);
  assert.equal(shouldRevealUntrustedStrudel({ selected: "strudel", isUntrustedDraft: true, mode: "studio" }), false);
  assert.equal(shouldRevealUntrustedStrudel({ selected: "strudel", isUntrustedDraft: false, mode: "simple" }), false);
  assert.equal(shouldRevealUntrustedStrudel({ selected: "tone", isUntrustedDraft: true, mode: "simple" }), false);

  const playSrc = readFileSync(join(process.cwd(), "src", "components", "Play.tsx"), "utf8");
  const transportSrc = readFileSync(join(process.cwd(), "src", "lib", "transport.ts"), "utf8");
  assert.ok(playSrc.includes("shouldRevealUntrustedStrudel("), "Play.tsx must guard untrusted Strudel playback");
  assert.ok(transportSrc.includes("shouldRevealUntrustedStrudel("), "the shared play action (Space and the Play button) must guard untrusted Strudel playback");
});
