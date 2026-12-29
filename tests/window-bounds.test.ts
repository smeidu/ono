import test from "node:test";
import assert from "node:assert/strict";
import { restoredWindowBounds } from "../src/main/window-bounds";

test("fullscreen exit retains a resized frame on a small Mac display", () => {
  const resized = { x: 48, y: 69, width: 928, height: 600 };
  assert.deepEqual(
    restoredWindowBounds(resized, { x: 0, y: 31, width: 1024, height: 677 }),
    resized,
  );
});

test("a disconnected large display restores the whole window on the remaining display", () => {
  assert.deepEqual(
    restoredWindowBounds(
      { x: 2800, y: 100, width: 1512, height: 982 },
      { x: 0, y: 31, width: 1024, height: 677 },
    ),
    { x: 0, y: 31, width: 1024, height: 677 },
  );
});

test("a secondary display with negative coordinates preserves the window position", () => {
  const saved = { x: -1500, y: 40, width: 1200, height: 800 };
  assert.deepEqual(
    restoredWindowBounds(saved, { x: -1920, y: 25, width: 1920, height: 1055 }),
    saved,
  );
});

test("restoration keeps the titlebar below the menu bar without resizing a fitting window", () => {
  assert.deepEqual(
    restoredWindowBounds(
      { x: -20, y: 0, width: 900, height: 600 },
      { x: 0, y: 38, width: 1440, height: 862 },
    ),
    { x: 0, y: 38, width: 900, height: 600 },
  );
});
