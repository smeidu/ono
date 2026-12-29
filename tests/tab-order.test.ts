import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { useOS } from "../src/renderer/src/os/store";
import { displayWindows } from "../src/shared/navigation";
import { serializeState } from "../src/shared/persistence";

const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));

function openTabs() {
  const s = useOS.getState();
  return ["a", "b", "c", "d"].map((name) => s.open(`https://${name}.example`));
}
function activeWorkspace() {
  const s = useOS.getState();
  return s.workspaces.find((w) => w.id === s.activeWorkspaceId)!;
}
function order() {
  return activeWorkspace().windows.map((w) => w.id);
}
function focused() {
  const workspace = activeWorkspace();
  return workspace.windows[workspace.focusIndex]?.id;
}

test("reordering tabs moves in either direction and reaches the first and last positions", () => {
  const [a, b, c, d] = openTabs();
  const s = useOS.getState();
  const originalWindows = activeWorkspace().windows;
  s.reorderWindow("hq", a, c, "after");
  assert.deepEqual(order(), [b, c, a, d]);
  assert.deepEqual(
    originalWindows.map((w) => w.id),
    [a, b, c, d],
  );
  s.reorderWindow("hq", a, b, "before");
  assert.deepEqual(order(), [a, b, c, d]);
  s.reorderWindow("hq", a, d, "after");
  assert.deepEqual(order(), [b, c, d, a]);
  s.reorderWindow("hq", a, c, "before");
  assert.deepEqual(order(), [b, a, c, d]);
  assert.equal(focused(), d);
});

test("reordering preserves focus by identity, presentation, and other workspaces", () => {
  const [a, b, c, d] = openTabs();
  const s = useOS.getState();
  s.newWorkspace();
  const otherId = useOS.getState().activeWorkspaceId;
  s.open("https://other.example");
  s.switchWorkspace("hq");
  s.focus(b);
  s.overview();
  s.query("example");
  const other = useOS.getState().workspaces.find((w) => w.id === otherId);
  const revision = useOS.getState().navigationRevision;
  s.reorderWindow("hq", b, d, "after");
  assert.deepEqual(order(), [a, c, d, b]);
  assert.equal(focused(), b);
  s.reorderWindow("hq", d, a, "before");
  assert.deepEqual(order(), [d, a, c, b]);
  assert.equal(focused(), b);
  s.reorderWindow("hq", b, a, "before");
  assert.deepEqual(order(), [d, b, a, c]);
  assert.equal(focused(), b);
  assert.equal(activeWorkspace().layoutMode, "overview");
  assert.equal(activeWorkspace().overviewQuery, "example");
  assert.equal(useOS.getState().navigationRevision, revision);
  assert.equal(
    useOS.getState().workspaces.find((w) => w.id === otherId),
    other,
  );
});

test("invalid, stale, adjacent, and busy tab reorder requests leave state untouched", () => {
  const [a, b] = openTabs();
  const s = useOS.getState();
  s.newWorkspace();
  const other = useOS.getState().activeWorkspaceId;
  const foreign = s.open("https://foreign.example");
  const secondForeign = s.open("https://foreign-2.example");
  s.switchWorkspace("hq");
  const before = useOS.getState();
  for (const [workspaceId, source, target, placement] of [
    ["hq", a, a, "before"],
    ["hq", "missing", b, "after"],
    ["hq", a, "missing", "before"],
    ["hq", a, foreign, "after"],
    ["hq", foreign, a, "before"],
    ["missing", a, b, "after"],
    [other, foreign, secondForeign, "after"],
    ["hq", a, b, "before"],
    ["hq", b, a, "after"],
  ] as const) {
    s.reorderWindow(workspaceId, source, target, placement);
    assert.equal(useOS.getState(), before);
  }
  useOS.setState({ managementBusy: true });
  const busy = useOS.getState();
  s.reorderWindow("hq", a, b, "after");
  assert.equal(useOS.getState(), busy);
});

test("pinning groups every view type first and reorder stays within groups", () => {
  const [a, b, c, d] = openTabs();
  const s = useOS.getState();
  s.pin(b);
  s.pin(d);
  assert.deepEqual(order(), [b, d, a, c]);
  assert.equal(focused(), d);
  s.peer("hq", "thread", "agent-thread");
  const agent = activeWorkspace().windows.find((w) => w.kind === "thread")!;
  s.pin(agent.id);
  assert.deepEqual(order(), [b, d, agent.id, a, c]);
  s.reorderWindow("hq", d, b, "before");
  assert.deepEqual(order(), [d, b, agent.id, a, c]);
  s.reorderWindow("hq", c, a, "before");
  assert.deepEqual(order(), [d, b, agent.id, c, a]);
  const before = useOS.getState();
  s.reorderWindow("hq", c, b, "before");
  assert.equal(useOS.getState(), before);
  s.pin(b);
  const expected = [d, agent.id, b, c, a];
  assert.deepEqual(order(), expected);
  const saved = JSON.parse(JSON.stringify(serializeState(useOS.getState())));
  useOS.setState(initial, true);
  useOS.getState().hydrate(saved);
  assert.deepEqual(order(), expected);
  assert.equal(focused(), agent.id);
  assert.deepEqual(
    displayWindows(activeWorkspace().windows).map((w) => w.id),
    expected,
  );
});

test("new tabs and restored legacy order retain pinned grouping and focused identity", () => {
  const [a, b, c, d] = openTabs(),
    s = useOS.getState();
  s.pin(c);
  s.focus(c);
  const next = s.open("https://new.example");
  assert.deepEqual(order(), [c, next, a, b, d]);
  assert.equal(focused(), next);
  const saved = serializeState(useOS.getState());
  const w = saved.workspaces[0];
  w.windows = [w.windows[1], w.windows[2], w.windows[0], ...w.windows.slice(3)];
  w.focusIndex = 0;
  s.hydrate(saved);
  assert.deepEqual(order(), [c, next, a, b, d]);
  assert.equal(focused(), next);
});

test("keyboard traversal wraps in both directions in pinned-first order and stays scoped", () => {
  const [a, b, c, d] = openTabs(),
    s = useOS.getState();
  s.pin(c);
  for (const mode of ["workspace", "sidebar"] as const) {
    s.chooseUIMode(mode);
    s.focus(d);
    s.step(1);
    assert.equal(focused(), c);
    s.step(-1);
    assert.equal(focused(), d);
    s.step(5);
    assert.equal(focused(), c);
    s.step(1);
    assert.equal(focused(), a);
    s.step(1);
    assert.equal(focused(), b);
  }
  s.newWorkspace();
  s.step(-1);
  assert.equal(activeWorkspace().focusIndex, -1);
  const only = s.open("about:blank");
  s.step(1);
  assert.equal(focused(), only);
  s.step(-1);
  assert.equal(focused(), only);
});

test("reopening pinned peer views restores group membership without taking focus from the restored view", () => {
  const s = useOS.getState();
  s.open("https://background.example");
  for (const kind of ["thread", "files", "document", "artifact"] as const) {
    s.peer(
      "hq",
      kind,
      kind === "files"
        ? undefined
        : kind === "document"
          ? "notes.md"
          : "reference",
    );
    const item = activeWorkspace().windows[activeWorkspace().focusIndex];
    if (!item.pinned) s.pin(item.id);
    s.close(item.id);
    s.reopen();
    const restored = activeWorkspace().windows[activeWorkspace().focusIndex];
    assert.equal(restored.kind, kind);
    assert.equal(restored.pinned, true);
    assert.ok(
      activeWorkspace().focusIndex <
        activeWorkspace().windows.filter((w) => w.pinned).length,
    );
  }
});
