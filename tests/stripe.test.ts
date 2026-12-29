import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cycleStripeWidth,
  nudgeStripeWidth,
  stripeMap,
} from "../src/shared/stripe";
import { resolveKey, type KeyInput } from "../src/shared/keymap";
import { useOS } from "../src/renderer/src/os/store";

test("stripe map scales the full sequence and clips its viewport to actual content", () => {
  const initial = useOS.getState();
  try {
    for (let i = 0; i < 6; i++)
      useOS.getState().open(`https://fixture-${i}.example`);
    const state = useOS.getState(),
      ws = state.workspaces.find((w) => w.id === state.activeWorkspaceId)!;
    const widths = [0.8, 0.5, 1 / 3, 0.8, 0.5, 0.8];
    ws.windows.forEach((w, i) => state.setWindowWidth(w.id, widths[i]));
    for (let focusIndex = 0; focusIndex < 6; focusIndex++) {
      const workspace = { ...useOS.getState().workspaces[0], focusIndex };
      const map = stripeMap(workspace, 1280);
      assert.equal(map.tiles.length, 6);
      assert.equal(map.tiles.filter((t) => t.selected).length, 1);
      assert.equal(map.tiles[focusIndex].selected, true);
      assert.ok(
        map.viewport.x >= 0 && map.viewport.x + map.viewport.width <= 1.000001,
      );
      const selected = map.tiles[focusIndex];
      assert.ok(selected.x < map.viewport.x + map.viewport.width);
      assert.ok(selected.x + selected.width > map.viewport.x);
      for (let i = 1; i < map.tiles.length; i++)
        assert.ok(map.tiles[i].x > map.tiles[i - 1].x + map.tiles[i - 1].width);
    }
  } finally {
    useOS.setState(initial, true);
  }
});
test("width presets cycle from custom values and nudges respect existing limits", () => {
  assert.equal(cycleStripeWidth(0.5), 2 / 3);
  assert.equal(cycleStripeWidth(0.71), 0.8);
  assert.equal(cycleStripeWidth(0.8), 1 / 3);
  assert.equal(cycleStripeWidth(0.5, -1), 1 / 3);
  assert.equal(nudgeStripeWidth(0.78, 1), 0.8);
  assert.equal(nudgeStripeWidth(0.31, -1), 0.3);
});
test("stripe shortcuts preserve native editing and recognize Option-modified R", () => {
  const key = (key: string, rest: Partial<KeyInput> = {}): KeyInput => ({
    key,
    meta: true,
    alt: true,
    control: false,
    shift: false,
    repeat: false,
    composing: false,
    editable: true,
    type: "keydown",
    ...rest,
  });
  assert.equal(resolveKey(key("®", { code: "KeyR" })), "stripe:cycle-width");
  assert.equal(
    resolveKey(key("ArrowRight", { shift: true })),
    "stripe:move-right",
  );
  assert.equal(
    resolveKey(key("ArrowLeft", { shift: true })),
    "stripe:move-left",
  );
  assert.equal(resolveKey(key("ArrowUp", { shift: true })), "stripe:wider");
  assert.equal(
    resolveKey(key("ArrowDown", { shift: true })),
    "stripe:narrower",
  );
  assert.equal(resolveKey(key("r", { alt: false })), "reload");
  assert.equal(
    resolveKey(key("ArrowRight", { meta: false, shift: true })),
    null,
  );
  assert.equal(resolveKey(key("r", { composing: true })), null);
  assert.equal(resolveKey(key("r", { repeat: true })), null);
});
