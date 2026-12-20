import assert from "node:assert/strict";
import { test } from "node:test";
import { monitorCurve } from "../../shared/monitor";

test("monitor passes quiet samples unchanged and rolls off hot transients symmetrically", () => {
  const curve = monitorCurve();
  for (let i = 0; i < curve.length; i++) {
    const x = (i - 8192) / 2048;
    if (Math.abs(x) < 0.63) assert.equal(curve[i], x);
    if (i) assert.ok(curve[i] >= curve[i-1]);
    assert.ok(Math.abs(curve[i]) <= 0.89126);
    assert.ok(Math.abs(curve[i] + curve[curve.length-1-i]) < 1e-6);
  }
});
