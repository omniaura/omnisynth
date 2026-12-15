import { test } from "node:test";
import assert from "node:assert/strict";
import { createHistory } from "./history";

test("undo and redo move through grouped changes, skipping no-ops and branching on new edits", async () => {
  const history = createHistory();
  const group = {};
  let value = 0;
  const apply = (next: number) => { value = next; };
  history.record(0, 1, apply, 0, group);
  history.record(1, 2, apply, 0, group);
  history.record(2, 2, apply);
  apply(2);
  await history.undo();
  assert.equal(value, 0);
  assert.equal(history.canUndo(), false);
  await history.redo();
  assert.equal(value, 2);
  await history.undo();
  history.record(0, 3, apply);
  assert.equal(history.canRedo(), false);
});

test("failed and concurrent replays preserve the history cursor", async () => {
  const history = createHistory();
  let attempts = 0;
  history.record(0, 1, async () => {
    if (++attempts === 1) throw new Error("restore failed");
  });
  const first = history.undo();
  await history.undo();
  await assert.rejects(first, /restore failed/);
  assert.equal(attempts, 1);
  assert.equal(history.canUndo(), true);
  await history.undo();
  assert.equal(history.canRedo(), true);
});
