import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readStudio, sketch, studioCode, styles, sections } from "../../shared/studio.ts";

test("CLI sketches reopen with the same mixer settings as the desktop", () => {
  const code = execFileSync(process.execPath, ["cli/omnisynth.mjs", "studio", "gallop", "--section", "drop", "--mute", "keys", "--solo", "bass,hook", "--variation", "2"], { encoding: "utf8" });
  const config = sketch({ style: "gallop", section: "drop", mute: ["keys"], solo: ["bass", "hook"], variation: 2 });
  assert.deepEqual(readStudio(code), config);
  assert.equal(code.trimEnd(), studioCode(config));
  assert.equal(readStudio(code + "// edit"), undefined);
  assert.match(code, /setcpm\(148\/3.5\)/);
  assert.match(code, /gain\(0\)\).orbit\(4\)/);
});

test("all sketches round trip and reject malformed controls", () => {
  for (const style of styles) for (const section of sections) {
    const config = sketch({style, section});
    assert.deepEqual(readStudio(studioCode(config)), config);
  }
  assert.throws(() => studioCode({levels:[45]}));
  assert.throws(() => studioCode({variation: -1}));
  assert.throws(() => studioCode({solo:["fx"]}));
});
