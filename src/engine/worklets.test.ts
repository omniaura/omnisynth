import assert from "node:assert/strict";
import { test } from "node:test";
import { errorMessage } from "../../shared/errors";
import { loadWorklet } from "./worklets";

function fakeContext(fail = 0) {
  const added: string[] = [];
  const rawContext = { audioWorklet: { addModule: async (url: string) => { added.push(url); if (added.length <= fail) throw new Error("no"); } } };
  return { context: { rawContext } as never, added };
}

test("every worklet module loads, not only the first one", async () => {
  const { context, added } = fakeContext();
  await Promise.all([loadWorklet(context, "effect"), loadWorklet(context, "recorder"), loadWorklet(context, "effect")]);
  assert.equal(added.length, 2);
});

test("a failed load can be tried again", async () => {
  const { context, added } = fakeContext(1);
  await assert.rejects(loadWorklet(context, "recorder"));
  await loadWorklet(context, "recorder");
  assert.equal(added.length, 2);
});

test("an error with no message still says something", () => {
  assert.equal(errorMessage(new DOMException("", "NotSupportedError")), "NotSupportedError");
});
