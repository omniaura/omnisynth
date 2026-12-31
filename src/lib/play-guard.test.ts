import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hasUnreviewedImportedCode, shouldRevealUntrustedStrudel } from "./play-guard";

test("shouldRevealUntrustedStrudel blocks hidden untrusted Strudel playback in Simple mode and Visualizer view", () => {
  assert.equal(shouldRevealUntrustedStrudel({ selected: "strudel", isUntrustedDraft: true, mode: "simple" }), true);
  assert.equal(shouldRevealUntrustedStrudel({ selected: "strudel", isUntrustedDraft: true, mode: "simple", view: "studio" }), true);
  assert.equal(shouldRevealUntrustedStrudel({ selected: "strudel", isUntrustedDraft: true, mode: "studio", view: "visualizer" }), true);
  assert.equal(shouldRevealUntrustedStrudel({ selected: "strudel", isUntrustedDraft: true, mode: "studio", view: "studio" }), false);
  assert.equal(shouldRevealUntrustedStrudel({ selected: "strudel", isUntrustedDraft: true, mode: "studio" }), false);
  assert.equal(shouldRevealUntrustedStrudel({ selected: "strudel", isUntrustedDraft: false, mode: "simple", view: "visualizer" }), false);
  assert.equal(shouldRevealUntrustedStrudel({ selected: "tone", isUntrustedDraft: true, mode: "simple", view: "visualizer" }), false);

  assert.equal(hasUnreviewedImportedCode({ visualsDraft: null, isUntrustedStrudelDraft: false }), false);
  assert.equal(hasUnreviewedImportedCode({ visualsDraft: "osc().out()", isUntrustedStrudelDraft: false }), true);
  assert.equal(hasUnreviewedImportedCode({ visualsDraft: null, isUntrustedStrudelDraft: true }), true);
  assert.equal(hasUnreviewedImportedCode({ visualsDraft: "osc().out()", isUntrustedStrudelDraft: true }), true);

  const playSrc = readFileSync(join(process.cwd(), "src", "components", "Play.tsx"), "utf8");
  const transportSrc = readFileSync(join(process.cwd(), "src", "lib", "transport.ts"), "utf8");
  const listenSrc = readFileSync(join(process.cwd(), "src", "components", "Listen.tsx"), "utf8");
  const projectsSrc = readFileSync(join(process.cwd(), "src", "components", "Projects.tsx"), "utf8");
  const publishSrc = readFileSync(join(process.cwd(), "src", "components", "Publish.tsx"), "utf8");
  const toolsSrc = readFileSync(join(process.cwd(), "src", "agent", "tools.ts"), "utf8");
  const orchestrateSrc = readFileSync(join(process.cwd(), "src", "agent", "orchestrate.ts"), "utf8");

  assert.match(playSrc, /shouldRevealUntrustedStrudel\(\{[^}]*view:\s*store\.view\(\)/, "Play.tsx must pass view to shouldRevealUntrustedStrudel");
  assert.match(transportSrc, /shouldRevealUntrustedStrudel\(\{[^}]*view:\s*store\.view\(\)/, "togglePlay must pass view to shouldRevealUntrustedStrudel");
  assert.match(transportSrc, /store\.setView\("studio"\)/, "togglePlay must switch back to studio view before revealing untrusted Strudel code");
  assert.match(listenSrc, /openInStudio\(\{\s*toneOnly:\s*true\s*\}\)/, "Listen.tsx must strip hidden untrusted code when opening in studio");
  assert.match(listenSrc, /strudel\.selected\(\)\s*===\s*"strudel"/, "Listen.tsx toggle must refuse to play Strudel directly");
  assert.match(projectsSrc, /hasUnreviewedImportedCode/, "Projects.tsx must use hasUnreviewedImportedCode for openInStudio and Share warnings");
  assert.doesNotMatch(projectsSrc, /strudel\.selected\(\)\s*===\s*"tone"\s*&&\s*strudel\.isUntrustedDraft\(\)/, "Share dialog must warn for any untrusted Strudel draft regardless of selected engine");
  assert.match(publishSrc, /hasUnreviewedImportedCode/, "Publish dialog must use hasUnreviewedImportedCode for unreviewed imported visuals or Strudel code");
  assert.doesNotMatch(publishSrc, /strudel\.selected\(\)\s*===\s*"tone"\s*&&\s*strudel\.isUntrustedDraft\(\)/, "Publish dialog must warn for any untrusted Strudel draft regardless of selected engine");
  assert.match(
    toolsSrc,
    /name === "select_music_engine"[\s\S]*?args\.engine === "strudel" && strudel\.isUntrustedDraft\(\)/,
    "select_music_engine must refuse switching to an untrusted Strudel draft",
  );
  assert.match(
    toolsSrc,
    /case "set_view":[\s\S]*?view === "visualizer" && strudel\.selected\(\) === "strudel" && strudel\.isUntrustedDraft\(\)/,
    "set_view must refuse hiding an untrusted Strudel draft behind visualizer view",
  );
  assert.match(orchestrateSrc, /EXTERNAL_JOB_BLOCKED_TOOLS\s*=\s*new Set\(\[[\s\S]*?"set_view"/, "external jobs must block set_view");
});
