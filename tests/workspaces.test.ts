import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { useOS } from "../src/renderer/src/os/store";
import { serializeState, validateSaved } from "../src/shared/persistence";
const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));
test("workspace identity edits persist without changing other workspaces or windows", () => {
  const s = useOS.getState();
  s.open("https://example.com");
  s.pin();
  s.newWorkspace();
  const before = useOS.getState();
  s.updateWorkspace("hq", { title: "  Research  ", icon: "globe" });
  const after = useOS.getState();
  assert.equal(after.workspaces[0].title, "Research");
  assert.equal(after.workspaces[0].icon, "globe");
  assert.equal(after.workspaces[0].windows, before.workspaces[0].windows);
  assert.equal(after.workspaces[1], before.workspaces[1]);
  assert.equal(after.activeWorkspaceId, before.activeWorkspaceId);
  const restored = validateSaved(serializeState(after));
  assert.equal(restored.workspaces[0].title, "Research");
  assert.equal(restored.workspaces[0].icon, "globe");
  s.updateWorkspace("hq", { title: "  ", icon: "home" });
  s.updateWorkspace("hq", { title: "x".repeat(121), icon: "home" });
  assert.equal(useOS.getState().workspaces[0].title, "Research");
});
test("switching preserves independent workspace focus, layout and window ownership", () => {
  let s = useOS.getState();
  s.open("https://example.com/a");
  s.open("https://example.com/b");
  s.full();
  const hq = useOS.getState().workspaces[0];
  s.newWorkspace();
  const second = useOS.getState().activeWorkspaceId;
  s.open("https://example.com/c");
  s.switchWorkspace("hq");
  const state = useOS.getState();
  assert.equal(state.workspaces[0].focusIndex, hq.focusIndex);
  assert.equal(state.workspaces[0].layoutMode, "full");
  assert.equal(state.workspaces[1].windows[0].workspaceId, second);
  assert.equal(
    new Set(state.workspaces.flatMap((w) => w.windows.map((x) => x.id))).size,
    3,
  );
});
test("backgrounds stay with their workspace through switching, restart and removal", () => {
  const s = useOS.getState();
  const first = { assetId: "a".repeat(64), name: "Mountains.jpg" };
  const second = { assetId: "b".repeat(64), name: "Sea.png" };
  s.setWorkspaceBackground("hq", first);
  s.newWorkspace();
  const otherId = useOS.getState().activeWorkspaceId;
  const other = useOS.getState().workspaces[1];
  assert.equal(other.background, undefined);
  s.setWorkspaceBackground(otherId, second);
  s.switchWorkspace("hq");
  s.updateWorkspace("hq", { title: "Research", icon: "globe" });
  const saved = JSON.parse(JSON.stringify(serializeState(useOS.getState())));
  useOS.setState(initial, true);
  s.hydrate(saved);
  assert.deepEqual(
    useOS.getState().workspaces.map((w) => w.background),
    [first, second],
  );
  const before = useOS.getState();
  s.setWorkspaceBackground("hq");
  const after = useOS.getState();
  assert.equal(after.workspaces[0].background, undefined);
  assert.equal(after.workspaces[1], before.workspaces[1]);
  assert.equal(after.workspaces[0].windows, before.workspaces[0].windows);
  assert.equal(after.activeWorkspaceId, "hq");
  assert.equal(
    validateSaved(serializeState(after)).workspaces[0].background,
    undefined,
  );
  assert.equal(
    validateSaved(saved).workspaces[0].background?.assetId,
    first.assetId,
  );
});
test("old saves need no background and invalid image references cannot enter persistence", () => {
  const saved = serializeState(useOS.getState());
  for (const version of [1, 2]) {
    assert.equal(
      validateSaved({ ...saved, version }).workspaces[0].background,
      undefined,
    );
  }
  for (const background of [
    { assetId: "../../private", name: "bad" },
    { assetId: "https://example.com/image.png", name: "bad" },
    { assetId: "a".repeat(64), name: "" },
    { assetId: "a".repeat(64), name: "x".repeat(256) },
    { assetId: "a".repeat(64), name: "bad\nname" },
  ]) {
    const bad = structuredClone(saved);
    bad.workspaces[0].background = background;
    assert.throws(() => validateSaved(bad));
    useOS.getState().setWorkspaceBackground("hq", background);
    assert.equal(useOS.getState().workspaces[0].background, undefined);
  }
});
test("closing nonfocused windows preserves focus identity and empty workspaces normalize", () => {
  const s = useOS.getState();
  s.open("https://example.com/a");
  s.open("https://example.com/b");
  const ws = useOS.getState().workspaces[0],
    focused = ws.windows[1].id;
  s.close(ws.windows[0].id);
  assert.equal(useOS.getState().workspaces[0].windows[0].id, focused);
  s.full();
  s.close();
  assert.equal(useOS.getState().workspaces[0].focusIndex, -1);
  assert.equal(useOS.getState().workspaces[0].layoutMode, "half");
  assert.equal(useOS.getState().workspaces.length, 1);
});
test("reopen is scoped to workspace and preserves pinned-first order", () => {
  const s = useOS.getState();
  s.open("https://example.com/a");
  s.open("https://example.com/b");
  const order = useOS.getState().workspaces[0].windows.map((w) => w.id);
  s.pin();
  assert.deepEqual(
    useOS.getState().workspaces[0].windows.map((w) => w.id),
    [...order].reverse(),
  );
  s.close();
  s.newWorkspace();
  s.reopen();
  assert.equal(useOS.getState().workspaces[1].windows.length, 0);
  s.switchWorkspace("hq");
  s.reopen();
  assert.equal(useOS.getState().workspaces[0].windows.length, 2);
  assert.equal(useOS.getState().workspaces[0].windows[0].pinned, true);
  assert.equal(
    serializeState(useOS.getState()).workspaces[0].windows.length,
    2,
  );
});
