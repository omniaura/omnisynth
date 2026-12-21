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

test("Studio voice flags and keywords make the same editable score", async () => {
  const { reshape } = await import("../../shared/voices.ts");
  const cli = (...args: string[]) => execFileSync(process.execPath, ["cli/omnisynth.mjs", "studio", ...args], { encoding: "utf8" }).trimEnd();
  const knobs = ["--weight", "66", "--strike", "0", "--reply", "70"];
  const code = cli("afterglow", "--bass", "reese", "--keys", "tines", "--hook", "ember", ...knobs);
  assert.equal(code, cli("--brief", "full afterglow reese tines ember", ...knobs));
  const config = readStudio(code)!;
  assert.equal(config.strike, 0);
  assert.equal(config.weight, 66);
  assert.equal(config.keys, "tines");
  assert.equal(code.match(/late\(3\/16\)/g)?.length, 1);
  const original = sketch({ style:"afterglow" });
  const reset = ["bass","keys","hook"].reduce((s, part) => reshape(s, {part, patch:"original"}), config);
  assert.equal(studioCode(reset), studioCode(original));
  assert.throws(() => reshape(config, {part:"bass", width:100}));
  assert.throws(() => sketch({hook:"sine"}));
  assert.throws(() => sketch({bite:-1}));
  assert.throws(() => sketch({width:101}));
  assert.throws(() => sketch({echo:NaN}));
  assert.throws(() => sketch({reply:Infinity}));
  assert.equal(sketch({bloom:0}).keys, "velvet");
});

test("continuous modulation is optional and independent of the sub", () => {
  const voices = {bass:"coil", keys:"halo", hook:"alloy"};
  const dry = studioCode(sketch(voices));
  assert.equal(studioCode(sketch({...voices,pulse:0,drift:0,sweep:0})),dry);
  assert.doesNotMatch(dry,/lpsync|pulse|drift|sweep/);
  const moving = sketch({...voices,pulse:100,drift:60,sweep:80});
  const code = studioCode(moving);
  assert.deepEqual(readStudio(code),moving);
  for (const rate of [8,.5,3]) assert.ok(code.includes(".lpsync("+rate+").lpdepth("));
  assert.throws(()=>sketch({...voices,pulse:101}));
});

test("only graph budget errors trigger a Studio retry", async () => {
  const { studioGraphExhausted } = await import("../render.ts");
  const log = (label:string) => "skipped a sine event at 63.57s: " + label + " exceeds maximum audio sample budget (32000000 samples).";
  assert.ok(studioGraphExhausted(log("AudioWorkletNode")));
  assert.ok(studioGraphExhausted(log("AudioParam.setValueAtTime")));
  assert.ok(!studioGraphExhausted(log("decoded WAV")));
});

test("recovered windows prime slow feedback and release tails before the splice", async () => {
  const { extraStudioHistory } = await import("../render.ts");
  for (const bpm of [40,86,126,300]) {
    const history = extraStudioHistory(bpm,48000) / 48000 + 4;
    assert.ok(history >= 16 * 45/bpm + 3 * 60/bpm);
    assert.ok(history > .16 + 2.5 * 60/bpm);
  }
});
