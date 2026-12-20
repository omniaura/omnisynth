import { test } from "node:test";
import assert from "node:assert/strict";
import { fromLink, projectLink, readProject, site, type Project } from "../../shared/project";

const song: Project = {
  name: "夜 · sunrise", version: 3, timestamp: 123, bpm: 127, timeSignature: [7,8], key: "C", scale: "minor",
  tracks: [], sections: [], arrangement: [], customPatches: [], macros: { lift: 0.2 },
  visuals: "osc().out()", strudel: { code: 's("sine")', selected: true, tempo: { bpm: 128, beats: 3.5 } },
};
test("editable project shares round trip through the CLI and browser codec", async () => {
  const link = await projectLink(song);
  assert.equal(new URL(link).pathname, "/project/");
  assert.deepEqual(await fromLink(link), song);
  assert.deepEqual(readProject(JSON.stringify(song)), song);
});
test("refuse unrelated hosts, query redirects, malformed or oversized projects", async () => {
  for (const value of [site + ".example/project/song", site + "/project/song?url=x", site + "/project/#p=broken", "x".repeat(48001)]) {
    await assert.rejects(fromLink(value));
  }
  assert.throws(() => readProject('{"version":4}'));
  assert.throws(() => readProject(JSON.stringify({...song, visuals:"a".repeat(32001)})));
});
