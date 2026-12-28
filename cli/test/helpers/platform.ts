import assert from "node:assert/strict";
import { chmodSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const WINDOWS = process.platform === "win32";

if (WINDOWS) {
  // Windows names it `Path`, which `process.env.PATH` finds only until a test replaces process.env with a copy.
  const path = process.env.PATH;
  delete process.env.PATH;
  process.env.PATH = path;
}

/** Windows protects files with ACLs inherited from the user's profile; Node always reports mode 0666 there. */
export function assertMode(path: string, mode: number, message?: string): void {
  const st = statSync(path);
  if (!WINDOWS) assert.equal(st.mode & 0o777, mode, message);
}

/**
 * A stand-in program that runs `source` with Node, so tests cover the real spawn.
 * Windows gets the .cmd launcher that npm writes, because it ignores `#!` lines.
 */
export function fakeProgram(dir: string, name: string, source: string, ext: "cjs" | "mjs" = "cjs"): string {
  const script = join(dir, `${name}.${ext}`);
  writeFileSync(script, `#!${process.execPath}\n${source}`);
  chmodSync(script, 0o755);
  if (!WINDOWS) return script;
  const launcher = join(dir, `${name}.cmd`);
  writeFileSync(launcher, `@ECHO off\r\nnode  "%~dp0\\${name}.${ext}" %*\r\n`);
  return launcher;
}
