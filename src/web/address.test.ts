import assert from "node:assert/strict";
import { test } from "node:test";
import { webAddress } from "./address";

test("only ordinary web addresses open in a new tab", () => {
  assert.equal(webAddress("https://heyditto.ai/a?b=1"), "https://heyditto.ai/a?b=1");
  for (const url of ["javascript:alert(1)", " javascript:alert(1)", "data:text/html,x", "blob:https://app.omnisynth.music/1", "file:///etc/passwd", "https://user:pass@example.com/", "nonsense"])
    assert.equal(webAddress(url), null, url);
});
