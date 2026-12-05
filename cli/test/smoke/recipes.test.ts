// Every docs/CLI.md cookbook recipe (cli/recipes/*.strudel) and every example
// (cli/examples/*.strudel, the demo tracks) must evaluate,
// load its sounds and produce onsets. Uses the sample cache; the first run
// downloads the banks the recipes name.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { openRenderHost, type RenderHost } from "../../browser.ts";
import { checkStrudel } from "../../render.ts";

const dir = resolve("cli/recipes");
let host: RenderHost;
before(async () => {
  host = await openRenderHost({ seed: 0 });
});
after(async () => {
  await host?.close();
});

const examples = resolve("cli/examples");
const files = [...readdirSync(dir).map((f) => join(dir, f)), ...readdirSync(examples).map((f) => join(examples, f))].filter((f) => f.endsWith(".strudel")).sort();
for (const path of files) {
  const file = path.slice(resolve(".").length + 1);
  test(`recipe ${file}`, async () => {
    const r = await checkStrudel(readFileSync(path, "utf8"), { host, cycles: 32 });
    assert.equal(r.ok, true, `${file}: ${r.errors?.join("; ")}`);
    assert.ok((r.totalEvents ?? 0) > 0, `${file}: no events`);
    assert.deepEqual(r.warnings?.filter((w) => !/cycles have no onsets/.test(w)), [], `${file}: ${r.warnings?.join("; ")}`);
  });
}

test("cookbook in docs/CLI.md embeds every recipe verbatim", () => {
  const doc = readFileSync(resolve("docs/CLI.md"), "utf8");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".strudel"))) {
    const code = readFileSync(join(dir, file), "utf8").trim();
    assert.ok(doc.includes(code), `docs/CLI.md is missing cli/recipes/${file}`);
  }
});
