import assert from "node:assert/strict";
import { test } from "node:test";
import { assemble, pack, type CapturedBlock } from "./recorder";

const block = (frame: number, ...levels: number[]): CapturedBlock => ({ frame, channels: levels.map((level) => new Float32Array(128).fill(level)) });

test("a take put together from stored pieces is the take the recorder would have made", () => {
  // The second side is the one in use, a block went missing, and the device changed to one side near the end.
  const blocks = [block(1000, 0, 0.5), block(1128, 0.01, -0.25), block(1512, 0, 2), block(1640, 0.1)];
  const pieces = [...pack(blocks.slice(0, 1)), ...pack(blocks.slice(1))];
  assert.deepEqual(assemble(pieces), assemble(blocks));
  assert.equal(assemble(pieces).length, 768);
  assert.deepEqual(pack(blocks).map((run) => [run.frame, run.channels.length, run.channels[0].length]), [[1000, 2, 256], [1512, 2, 128], [1640, 1, 128]]);
});

test("packing skips empty blocks and stores 16-bit samples", () => {
  assert.deepEqual(pack([]), []);
  assert.deepEqual(pack([{ frame: 0, channels: [] }]), []);
  assert.ok(pack([block(0, 0.5)])[0].channels[0] instanceof Int16Array);
});
