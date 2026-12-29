import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { useOS } from "../src/renderer/src/os/store";
import { geometry } from "../src/shared/geometry";
import { serializeState, validateSaved } from "../src/shared/persistence";

const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));
const active = () => {
  const s = useOS.getState();
  return s.workspaces.find((w) => w.id === s.activeWorkspaceId)!;
};
const shape = () => {
  const w = active();
  return geometry(
    1512,
    w.windows.length,
    w.focusIndex,
    false,
    w.splitWidth,
    w.windows.findIndex((item) => item.id === w.splitAnchorId),
  );
};
function tabs() {
  const s = useOS.getState();
  const ids = Array.from({ length: 5 }, (_, i) =>
    s.open(`https://page-${i}.example`),
  );
  s.focus(ids[0]);
  return ids;
}

test("clicking either member of a split pair changes focus without moving any window", () => {
  const ids = tabs(),
    s = useOS.getState();
  const before = ids.map((_, i) => shape().x(i));
  for (const id of [ids[1], ids[0], ids[1]]) {
    s.focus(id);
    assert.equal(active().windows[active().focusIndex].id, id);
    assert.deepEqual(
      ids.map((_, i) => shape().x(i)),
      before,
    );
  }
  s.activateWindow("hq", ids[0]);
  s.activateWindow("hq", ids[1]);
  assert.deepEqual(
    ids.map((_, i) => shape().x(i)),
    before,
  );
});

test("offscreen selection reveals a new pair and keyboard traversal still moves the strip", () => {
  const ids = tabs(),
    s = useOS.getState();
  s.focus(ids[1]);
  assert.equal(shape().anchor, 0);
  s.step(1);
  assert.equal(active().focusIndex, 2);
  assert.equal(shape().anchor, 2);
  s.step(-1);
  assert.equal(shape().anchor, 1);
  s.focus(ids[4]);
  assert.equal(shape().anchor, 3);
  s.focus(ids[3]);
  assert.equal(shape().anchor, 3);
});

test("split pair survives layout changes, workspace switching, resize and session restoration", () => {
  const ids = tabs(),
    s = useOS.getState();
  s.focus(ids[1]);
  s.full();
  s.full();
  s.setSplitWidth(0.4);
  s.newWorkspace();
  s.switchWorkspace("hq");
  assert.equal(shape().anchor, 0);
  const saved = serializeState(useOS.getState());
  useOS.setState(initial, true);
  useOS.getState().hydrate(JSON.parse(JSON.stringify(saved)));
  assert.equal(shape().anchor, 0);
  assert.equal(active().focusIndex, 1);
  assert.equal(active().splitWidth, 0.4);
});

test("stale or legacy anchors fall back without preventing session recovery", () => {
  const ids = tabs();
  useOS.getState().focus(ids[1]);
  const saved = serializeState(useOS.getState());
  for (const anchor of [undefined, "missing", 4]) {
    const copy = structuredClone(saved);
    Object.assign(copy.workspaces[0], { splitAnchorId: anchor });
    const restored = validateSaved(copy);
    assert.equal(restored.workspaces[0].splitAnchorId, undefined);
    useOS.getState().hydrate(restored);
    assert.equal(shape().anchor, 1);
  }
});

test("closing and reordering tabs keep a valid pair containing focus", () => {
  const ids = tabs(),
    s = useOS.getState();
  s.focus(ids[3]);
  s.focus(ids[4]);
  s.close(ids[0]);
  assert.equal(shape().anchor, 2);
  assert.equal(active().windows[shape().anchor].id, ids[3]);
  s.reorderWindow("hq", ids[1], ids[3], "after");
  assert.ok(
    active().focusIndex >= shape().anchor &&
      active().focusIndex <= shape().anchor + 1,
  );
  s.close(ids[3]);
  assert.ok(
    active().focusIndex >= shape().anchor &&
      active().focusIndex <= shape().anchor + 1,
  );
});

test("opening a selected tab reveals it while a background tab preserves the split anchor", () => {
  const ids = tabs(),
    s = useOS.getState();
  s.focus(ids[1]);
  s.open("https://background.example", "hq", "web", false);
  assert.equal(shape().anchor, 0);
  assert.equal(active().windows[active().focusIndex].id, ids[1]);
  const opened = s.open("https://foreground.example");
  assert.equal(active().windows[active().focusIndex].id, opened);
  assert.equal(shape().anchor, active().focusIndex);
});
