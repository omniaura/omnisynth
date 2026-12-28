import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { FX_NOTES, fxCall, formatFxTypes } from "../fx.ts";
import { FX_ACTIONS, FX_TYPES, planFxEdit, type FxEdit } from "../../src/engine/fx.ts";

const words = (line: string) => line.trim().split(/\s+/);

test("every chain action has a command, and each makes an edit the app accepts", () => {
  const chain = [{ type: "filter" }, { type: "delay" }];
  const commands: Record<string, [string[], string[], number?]> = {
    add: [["bass", "add", "eq"], ["low=3"], 0],
    remove: [["bass", "remove", "1"], []],
    move: [["bass", "move", "1", "0"], []],
    bypass: [["bass", "bypass", "1"], []],
    set: [["bass", "set", "1"], ["wet=0.4", "delayTime=8n."]],
    replace: [["bass", "replace", "eq"], [], 1],
    clear: [["bass", "clear"], []],
    reset: [["bass", "reset"], []],
  };
  assert.deepEqual(Object.keys(commands).sort(), [...FX_ACTIONS].sort());
  for (const [action, input] of Object.entries(commands)) {
    const { tool, args } = fxCall(...input);
    assert.equal(tool, "edit_fx");
    assert.equal(args.action, action);
    assert.equal(args.target, "bass");
    planFxEdit(chain, 0, args as unknown as FxEdit);
  }
  assert.deepEqual(fxCall(["bass", "set", "1"], ["wet=0.4", "delayTime=8n."]).args.settings, { wet: 0.4, delayTime: "8n." });
  assert.equal(fxCall(["bass", "enable", "1"], []).args.bypass, false);
  assert.deepEqual(fxCall(["master"], []), { tool: "get_fx", args: { target: "master" } });
});

test("mistakes are explained", () => {
  assert.throws(() => fxCall([], []), /missing track id/);
  assert.throws(() => fxCall(["bass", "wiggle"], []), /unknown fx action/);
  assert.throws(() => fxCall(["bass", "remove"], []), /needs an index/);
  assert.throws(() => fxCall(["bass", "move", "1"], []), /needs the new index/);
  assert.throws(() => fxCall(["bass", "set", "1"], []), /at least one --set/);
  assert.throws(() => fxCall(["bass", "add", "eq"], ["low"]), /name=value/);
  assert.throws(() => fxCall(["bass", "clear", "1"], []), /unexpected "1"/);
  assert.throws(() => fxCall(["bass", "remove", "1"], [], 2), /does not take --at/);
});

test("help lists the command, working examples and every effect", () => {
  const run = (...args: string[]) => execFileSync(process.execPath, ["cli/omnisynth.mjs", ...args], { encoding: "utf8" });
  assert.match(run("--help"), /\bfx\b/);
  assert.ok(run("fx", "--help").includes(FX_NOTES.split("\n")[1].trim()));
  assert.equal(run("fx", "types").trim(), formatFxTypes());
  for (const type of Object.keys(FX_TYPES)) assert.match(formatFxTypes(), new RegExp(`^${type} `, "m"));
  for (const line of FX_NOTES.split("\n").slice(1).filter((l) => !/ fx types/.test(l))) {
    const [command] = line.split(/ {3,}/).filter(Boolean);
    const args = words(command).slice(2), pairs: string[] = [], rest: string[] = [];
    let at: number | undefined;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--set") pairs.push(args[++i]);
      else if (args[i] === "--at") at = Number(args[++i]);
      else rest.push(args[i]);
    }
    fxCall(rest, pairs, at);
  }
});
