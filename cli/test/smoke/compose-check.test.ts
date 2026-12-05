// compose's Tone song check accepts long songs and bounds its engine render.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { after, before, test } from "node:test";
import { openRenderHost, type RenderHost } from "../../browser.ts";
import { CHECK_RENDER_SECONDS, checkSongJson } from "../../compose.ts";
import { songLength } from "../../render.ts";
import type { SongFile } from "../../../src/engine/engine.ts";

let host: RenderHost;
before(async () => {
  host = await openRenderHost({ seed: 3, offline: true });
});
after(async () => {
  await host.close();
});

const fixture = JSON.parse(readFileSync(resolve("cli/test/fixtures/meter-tempo-click.omnisynth.json"), "utf8")) as SongFile;

/** The fixture with its first section repeated until the arrangement lasts at least `seconds`. */
function longSong(seconds: number): SongFile {
  const one = songLength({ ...fixture, arrangement: [fixture.arrangement[0]] }).seconds;
  const repeats = Math.ceil(seconds / one);
  return { ...fixture, arrangement: Array.from({ length: repeats }, () => fixture.arrangement[0]) };
}

test("a Tone song longer than 90 s passes the compose check", { timeout: 120_000 }, async () => {
  const song = longSong(120);
  assert.ok(songLength(song).seconds >= 120);
  const r = await checkSongJson(JSON.stringify(song), host, 3);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.ok(Number(r.checkedSeconds) >= 120, "a 2-minute song is rendered in full");
});

test("a very long arrangement passes with the engine render bounded", { timeout: 120_000 }, async () => {
  const song = longSong(400);
  const r = await checkSongJson(JSON.stringify(song), host, 3);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.checkedSeconds, CHECK_RENDER_SECONDS);
  assert.match(String((r.engineWarnings as string[]).at(-1)), /rendered the first 180 s/);
});
