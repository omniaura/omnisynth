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

test("offline briefs, drum grids and clip edits survive a CLI round trip", () => {
  const drums = ["x-----x---x-x---", "----x-------x--x", "x-x-x-x-x-x-x-x-"];
  const clips = [20,31,48,63,27,32,61,18];
  const code = execFileSync(process.execPath, ["cli/omnisynth.mjs", "studio", "--brief", "warm dreamy afterglow full song 118 bpm no hats", "--clips", clips.join(","), "--drums", drums.join(", ")], { encoding: "utf8" });
  assert.deepEqual(readStudio(code), sketch({ style: "afterglow", section: "song", bpm: 118, brightness: 24, variation: 2, mute: ["hats"], clips, drums }));
  assert.match(code, /penv\(17\)/);
  assert.throws(() => sketch({ clips: [64,...clips.slice(1)] }));
  assert.throws(() => sketch({ clips: [] }));
  assert.throws(() => sketch({ style: "gallop", drums }));
  assert.throws(() => sketch({ drums: drums.map(x => x.replace("x","?")) }));
});

test("house briefs respect the selected style and reject unused clip masks", () => {
  const args = ["cli/omnisynth.mjs", "studio", "--brief", "dreamy house 120 bpm"];
  const config = readStudio(execFileSync(process.execPath, args, { encoding: "utf8" }));
  assert.equal(config?.style, "house");
  assert.throws(() => execFileSync(process.execPath, [...args, "--clips", "1,2,3,4,5,6,7,8"], {stdio:"pipe"}), /requires --section song/);
});
