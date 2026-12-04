import { test } from "node:test";
import assert from "node:assert/strict";
import { BANK_PRESETS, TRUSTED_ASSET_HOSTS, isInternalHost, sourceHost, urlPolicy } from "../samples.ts";

test("every preset source fetches from a trusted host", () => {
  for (const preset of Object.values(BANK_PRESETS)) {
    for (const source of preset.sources) assert.ok(TRUSTED_ASSET_HOSTS.includes(sourceHost(source)!), source);
  }
});

test("generated code cannot reach internal, IP-literal, plain-http or unknown hosts", () => {
  const allow = urlPolicy();
  assert.equal(allow("https://raw.githubusercontent.com/felixroos/dough-samples/main/piano.json"), null);
  assert.equal(allow("https://felixroos.github.io/webaudiofontdata/sound/0000_JCLive_sf2_file.js"), null);
  for (const url of [
    "http://127.0.0.1:8080/x.json",
    "https://127.0.0.1/x.json",
    "https://169.254.169.254/latest/meta-data/",
    "https://[::1]/x",
    "https://10.0.0.5/x",
    "https://localhost/x",
    "https://printer.local/x",
    "https://intranet/x",
    "http://raw.githubusercontent.com/x.json",
    "https://evil.example.com/x.json",
  ]) assert.ok(allow(url), url);
});

test("hosts the user passed with --samples are allowed, whatever their scheme", () => {
  const allow = urlPolicy(["http://192.168.1.20:8000/strudel.json", "github:tidalcycles/dirt-samples"]);
  assert.equal(allow("http://192.168.1.20:8000/kick.wav"), null);
  assert.ok(allow("http://192.168.1.21/kick.wav"));
  assert.equal(isInternalHost("raw.githubusercontent.com"), false);
});
