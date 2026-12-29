import assert from "node:assert/strict";
import { test } from "node:test";
import type { SongShape } from "../../shared/audio-track";
import { barsIn, barStart, fitLoop, formatClock, formatPlace, placeAt, tapTempo } from "../../shared/transport";

const plain: SongShape = { timeSignature: [4, 4], arrangement: [], sections: [], loopBeats: 16 };
const mixed: SongShape = {
  timeSignature: [4, 4], arrangement: ["a", "b", "a"], loopBeats: 16,
  sections: [{ id: "a", name: "A", bars: 2 }, { id: "b", name: "B", bars: 3, timeSignature: [7, 8] }],
};

test("every bar maps to a beat and back, across meters and repeats", () => {
  assert.equal(barsIn(plain), 4);
  assert.equal(barsIn(mixed), 7);
  for (const shape of [plain, mixed]) for (let bar = 0; bar < barsIn(shape) * 2 + 1; bar++) {
    const place = placeAt(shape, barStart(shape, bar));
    assert.equal(place.bar, bar);
    assert.ok(place.offset < 1e-6);
  }
  assert.equal(barStart(mixed, 3), 11.5);
  assert.deepEqual(placeAt(mixed, 11.5 + 2), { bar: 3, offset: 2, lap: 0, index: 1, sectionBar: 1 });
  assert.deepEqual(placeAt(mixed, 26.5 + 8), { bar: 9, offset: 0, lap: 1, index: 1, sectionBar: 0 });
  assert.equal(placeAt(plain, Number.NaN).bar, 0);
});

test("a loop shrinks with the song and disappears when none of it is left", () => {
  assert.deepEqual(fitLoop({ start: 2, end: 9, on: true }, 4), { start: 2, end: 4, on: true });
  assert.equal(fitLoop({ start: 4, end: 9, on: true }, 4), null);
});

test("positions read the way musicians count", () => {
  assert.equal(formatPlace(placeAt(plain, 9.5)), "3.2");
  assert.equal(formatClock(75.9), "1:15");
  assert.equal(formatClock(Number.NaN), "0:00");
});

test("tapping sets a tempo from the third tap and starts over after a pause", () => {
  const tap = tapTempo();
  assert.deepEqual([0, 500, 1000, 1500].map(tap), [null, null, 120, 120]);
  assert.deepEqual([5000, 5600, 6200].map(tap), [null, null, 100]);
});
