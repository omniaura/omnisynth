import { test } from "node:test";
import assert from "node:assert/strict";
import { createHistory } from "./history";

test("undo and redo move through grouped changes, skipping no-ops and branching on new edits", async () => {
  const history = createHistory();
  const group = {};
  let value = 0;
  const apply = (next: number) => { value = next; };
  history.record(0, 1, apply, group);
  history.record(1, 2, apply, group);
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

test("history rejects an unrelated edit while a replay is awaiting restoration", async () => {
  const history = createHistory();
  let value = 1;
  let finish!: () => void;
  const delay = new Promise<void>((resolve) => { finish = resolve; });
  history.record(0, 1, async (next) => { await delay; value = next; });
  const undo = history.undo();
  assert.throws(() => {
    history.check();
    value = 2;
    history.record(1, 2, (next) => { value = next; });
  }, /current project change/);
  assert.throws(() => history.record(1, 2, () => {}), /current project change/);
  assert.equal(value, 1);
  finish();
  await undo;
  assert.equal(value, 0);
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), true);
  await history.redo();
  assert.equal(value, 1);
});

test("grouped history counts the first and last snapshots against the storage budget", async () => {
  const history = createHistory();
  const group = {};
  const large = "a".repeat(10 * 1024 * 1024);
  const latest = "b".repeat(7 * 1024 * 1024);
  let value = latest;
  const apply = (next: string) => { value = next; };
  history.record("older", large, apply);
  history.record(large, "", apply, group);
  history.record("", latest, apply, group);
  await history.undo();
  assert.equal(value, large);
  assert.equal(history.canUndo(), false);
});

test("session checkpoints follow edits, undo and redo and reset after startup", async () => {
  const history = createHistory();
  let count = 0;
  history.onEdit(() => count++);
  history.record(1, 1, () => {});
  assert.equal(count, 0);
  history.record(1, 2, () => {});
  await history.undo();
  await history.redo();
  assert.equal(count, 3);
  history.clear();
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
});

test("pending session changes flush before an async project replacement begins", async () => {
  const history = createHistory();
  const events: string[] = [];
  history.onEdit(() => events.push("edited"), () => events.push(history.busy() ? "busy" : "flush"));
  history.record(1, 2, () => {});
  await history.exclusive(async () => { events.push("import"); });
  assert.deepEqual(events, ["edited", "flush", "import"]);
});

test("purge invalidates in-flight async undo, redo, and exclusive edits", async () => {
  const history = createHistory();
  let edits = 0;
  history.onEdit(() => { edits++; });

  // 1. In-flight async undo invalidated by purge()
  let finishUndo!: () => void;
  const undoGate = new Promise<void>((resolve) => { finishUndo = resolve; });
  history.record("before", "after", async () => { await undoGate; });
  assert.equal(history.canUndo(), true);
  edits = 0;

  const pendingUndo = history.undo();
  history.purge();
  finishUndo();
  await pendingUndo;

  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
  assert.equal(edits, 0, "purged undo must not publish or trigger onEdit");

  // 2. In-flight async redo invalidated by purge()
  let blockRedo = false;
  let finishRedo!: () => void;
  const redoGate = new Promise<void>((resolve) => { finishRedo = resolve; });
  history.record("v1", "v2", async () => { if (blockRedo) await redoGate; });
  await history.undo();
  assert.equal(history.canRedo(), true);
  blockRedo = true;
  edits = 0;

  const pendingRedo = history.redo();
  history.purge();
  finishRedo();
  await pendingRedo;

  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
  assert.equal(edits, 0, "purged redo must not publish or trigger onEdit");

  // 3. In-flight async exclusive() recordEdit invalidated by purge()
  let finishExclusive!: () => void;
  const exclusiveGate = new Promise<void>((resolve) => { finishExclusive = resolve; });
  edits = 0;

  const pendingExclusive = history.exclusive(async (recordEdit) => {
    await exclusiveGate;
    recordEdit("old-user-before", "old-user-after", () => {});
  });
  history.purge();
  finishExclusive();
  await pendingExclusive;

  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
  assert.equal(edits, 0, "purged exclusive recordEdit must not append or trigger onEdit");
});
