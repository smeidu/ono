import test from "node:test";
import assert from "node:assert/strict";
import { onePasswordPopupBounds } from "../src/shared/onepassword-popup";

test("popup aligns to the clicked pane's toolbar and accounts for shell zoom", () => {
  const bounds = { x: -1400, y: 60, width: 1300, height: 900 };
  const screen = { x: -1500, y: 25, width: 1500, height: 975 };
  const result = onePasswordPopupBounds(bounds, screen, 1.25, {
    x: 500,
    y: 40,
    width: 24,
    height: 26,
  });
  assert.deepEqual(result, { x: -1145, y: 149, width: 400, height: 600 });
});

test("popup stays inside the visible host when near an edge, small or using a stale anchor", () => {
  const screen = { x: 0, y: 25, width: 1000, height: 775 };
  for (const anchor of [
    undefined,
    { x: NaN, y: 0, width: 10, height: 10 },
    { x: 9999, y: -99, width: 1, height: 1 },
    { x: 250, y: 90, width: 24, height: 26 },
  ]) {
    const result = onePasswordPopupBounds(
      { x: 700, y: 670, width: 320, height: 180 },
      screen,
      1,
      anchor,
    );
    assert.ok(result.x >= 708 && result.y >= 678);
    assert.ok(
      result.x + result.width <= 992 && result.y + result.height <= 792,
    );
    assert.ok(result.width > 0 && result.height > 0);
  }
});
