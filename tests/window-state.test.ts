import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  nativeWindowState,
  readWindowState,
  writeWindowState,
} from "../src/main/window-state";
const state = {
  version: 1 as const,
  bounds: { x: -1200, y: 38, width: 1100, height: 800 },
  maximized: true,
  fullscreen: true,
};
test("native frame and presentation survive disk restart independently of workspace storage", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ono-frame-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(readWindowState(dir), null);
  assert.equal(writeWindowState(dir, state), true);
  assert.deepEqual(readWindowState(dir), state);
  writeFileSync(join(dir, "workspaces-v1.json"), "damaged workspace data");
  assert.deepEqual(readWindowState(dir), state);
  writeFileSync(join(dir, "main-window-v1.json"), "damaged frame");
  assert.equal(readWindowState(dir), null);
});
test("invalid native frames fall back safely and preference write failures do not throw", () => {
  for (const bad of [
    null,
    {},
    { ...state, version: 2 },
    { ...state, maximized: "yes" },
    { ...state, bounds: { ...state.bounds, width: NaN } },
    { ...state, bounds: { ...state.bounds, x: Infinity } },
    { ...state, bounds: { ...state.bounds, width: -1 } },
  ])
    assert.equal(nativeWindowState(bad), null);
  assert.equal(
    writeWindowState("/this/ono-test-path-does-not-exist", state),
    false,
  );
});
