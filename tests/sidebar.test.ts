import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useOS } from "../src/renderer/src/os/store";
import { serializeState, validateSaved } from "../src/shared/persistence";
import {
  displayWindows,
  effectiveView,
  sidebarSpace,
} from "../src/shared/navigation";
import { liveState, savedChange } from "../src/shared/workspace-management";
import { WorkspaceSession } from "../src/main/workspace-session";
const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));

test("cross-workspace activation is atomic and disclosure does not alter content", () => {
  const s = useOS.getState();
  const first = s.open("https://example.com/one");
  s.full();
  s.newWorkspace();
  const secondWorkspace = useOS.getState().activeWorkspaceId;
  const second = s.open("https://example.com/two");
  s.chooseView("sidebar");
  const before = useOS.getState();
  s.setWorkspaceExpanded("hq", true);
  s.setWorkspaceExpanded(secondWorkspace, false);
  assert.equal(useOS.getState().workspaces, before.workspaces);
  assert.equal(useOS.getState().activeWorkspaceId, secondWorkspace);
  const observed: string[] = [];
  const off = useOS.subscribe((state) => {
    const ws = state.workspaces.find((w) => w.id === state.activeWorkspaceId)!;
    observed.push(`${ws.id}:${ws.windows[ws.focusIndex]?.id}`);
  });
  s.activateWindow("hq", first);
  off();
  assert.deepEqual(observed, [`hq:${first}`]);
  assert.equal(effectiveView(useOS.getState()), "sidebar");
  assert.equal(useOS.getState().workspaces[0].layoutMode, "full");
  s.activateWindow("hq", second);
  s.switchWorkspace("missing");
  assert.equal(useOS.getState().activeWorkspaceId, "hq");
});

test("Sidebar opens workspace Overview without changing the remembered Tabs layout", () => {
  const s = useOS.getState();
  const first = s.open("https://example.com/one");
  s.open("https://example.com/two");
  s.setSplitWidth(0.4);
  s.chooseView("full");
  const tabs = useOS.getState().workspaces;
  s.chooseView("sidebar");
  assert.equal(effectiveView(useOS.getState()), "sidebar");
  s.full();
  s.chooseView("half");
  assert.equal(effectiveView(useOS.getState()), "sidebar");
  s.switchWorkspace("hq", true);
  assert.equal(effectiveView(useOS.getState()), "overview");
  assert.equal(useOS.getState().workspaces, tabs);
  assert.equal(useOS.getState().workspaces[0].focusIndex, 1);
  s.setWorkspaceExpanded("hq", false);
  assert.equal(effectiveView(useOS.getState()), "overview");
  s.activateWindow("hq", first);
  assert.equal(effectiveView(useOS.getState()), "sidebar");
  s.chooseView("overview");
  assert.equal(effectiveView(useOS.getState()), "overview");
  s.query("one");
  s.overview(first);
  assert.equal(effectiveView(useOS.getState()), "sidebar");
  assert.equal(useOS.getState().workspaces[0].overviewQuery, "");
  s.chooseUIMode("workspace");
  assert.equal(effectiveView(useOS.getState()), "full");
  assert.equal(useOS.getState().workspaces[0].splitWidth, 0.4);
});

test("new views exit Sidebar Overview only when opened in the foreground", () => {
  const s = useOS.getState();
  s.open("https://example.com/one");
  s.chooseUIMode("sidebar");
  s.overview();
  s.open("https://example.com/background", "hq", "web", false);
  assert.equal(effectiveView(useOS.getState()), "overview");
  s.peer("hq", "thread", "background", false);
  assert.equal(effectiveView(useOS.getState()), "overview");
  s.peer("hq", "thread", "foreground", true);
  assert.equal(effectiveView(useOS.getState()), "sidebar");
  s.overview();
  const id = s.open("about:blank");
  assert.equal(effectiveView(useOS.getState()), "sidebar");
  const w = useOS.getState().workspaces[0];
  assert.equal(w.windows[w.focusIndex].id, id);
});

test("Sidebar navigation preserves each workspace's remembered Tabs layout", () => {
  const s = useOS.getState();
  const first = s.open("https://example.com/one");
  const second = s.open("https://example.com/two");
  s.chooseView("full");
  s.overview();
  s.query("one");
  s.chooseUIMode("sidebar");
  s.newWorkspace();
  const other = useOS.getState().activeWorkspaceId;
  const third = s.open("https://example.com/three");
  s.activateWindow("hq", first);
  assert.equal(effectiveView(useOS.getState()), "sidebar");
  assert.equal(useOS.getState().workspaces[0].layoutMode, "overview");
  assert.equal(useOS.getState().workspaces[0].overviewQuery, "one");
  s.switchWorkspace(other);
  assert.equal(useOS.getState().workspaces[0].layoutMode, "overview");
  s.activateWindow("hq", second);
  s.chooseUIMode("workspace");
  assert.equal(effectiveView(useOS.getState()), "overview");
  assert.equal(
    useOS.getState().workspaces[0].windows[
      useOS.getState().workspaces[0].focusIndex
    ].id,
    second,
  );
  s.overview();
  assert.equal(effectiveView(useOS.getState()), "full");
  s.chooseUIMode("sidebar");
  s.activateWindow(other, third);
  s.chooseUIMode("workspace");
  assert.equal(effectiveView(useOS.getState()), "half");
  s.chooseUIMode("sidebar");
  s.close();
  assert.equal(effectiveView(useOS.getState()), "sidebar");
  s.chooseUIMode("workspace");
  assert.equal(effectiveView(useOS.getState()), "half");
});

test("UI mode and remembered Tabs split/full layouts survive restart with focus and order intact", () => {
  for (const layout of ["half", "full"] as const) {
    useOS.setState(initial, true);
    const s = useOS.getState();
    const first = s.open("https://example.com/one");
    const second = s.open("https://example.com/two");
    s.focus(first);
    s.setSplitWidth(0.41);
    s.chooseView(layout);
    s.chooseUIMode("sidebar");
    s.setSidebarWidth(315);
    s.setSidebarDrawer(true);
    const saved = JSON.parse(JSON.stringify(serializeState(useOS.getState())));
    useOS.setState(initial, true);
    useOS.getState().hydrate(saved);
    assert.equal(effectiveView(useOS.getState()), "sidebar");
    assert.equal(useOS.getState().sidebarDrawerOpen, false);
    assert.equal(useOS.getState().sidebarWidth, 315);
    useOS.getState().chooseUIMode("workspace");
    assert.equal(effectiveView(useOS.getState()), layout);
    const restored = useOS.getState().workspaces[0];
    assert.deepEqual(
      restored.windows.map((w) => w.id),
      [first, second],
    );
    assert.equal(restored.windows[restored.focusIndex].id, first);
    assert.equal(restored.splitWidth, 0.41);
    const tabsSave = serializeState(useOS.getState());
    useOS.getState().hydrate(tabsSave);
    assert.equal(useOS.getState().navigationMode, "workspace");
    assert.equal(effectiveView(useOS.getState()), layout);
  }
});

test("Sidebar preference survives restart, deletion and live transaction validation", () => {
  const s = useOS.getState();
  s.open("https://example.com/saved");
  s.pin();
  s.open("https://example.com/transient");
  s.newWorkspace();
  const other = useOS.getState().activeWorkspaceId;
  s.chooseView("sidebar");
  s.setWorkspaceExpanded("hq", true);
  s.setSidebarWidth(330);
  s.overview();
  const saved = serializeState(useOS.getState());
  s.hydrate(saved);
  assert.equal(effectiveView(useOS.getState()), "sidebar");
  assert.equal(saved.version, 4);
  assert.equal(saved.workspaces[0].windows.length, 2);
  assert.equal(useOS.getState().sidebarWidth, 330);
  assert.deepEqual(useOS.getState().expandedWorkspaceIds, ["hq", other]);
  assert.equal(
    liveState({ ...useOS.getState(), version: 3 }).navigationMode,
    "sidebar",
  );
  const deleted = savedChange(saved, {
    action: "delete",
    workspaceId: other,
    confirmationId: "test",
  });
  assert.equal(deleted.navigationMode, "sidebar");
  assert.deepEqual(deleted.expandedWorkspaceIds, ["hq"]);
  for (const version of [1, 2]) {
    const migrated = validateSaved({
      ...saved,
      version,
      workspaces: saved.workspaces.map((w) => ({
        ...w,
        windows: w.windows.filter((x) => x.pinned),
        focusIndex: w.windows.some((x) => x.pinned) ? 0 : -1,
      })),
    });
    assert.equal(migrated.navigationMode, "workspace");
    assert.equal(migrated.sidebarWidth, 280);
  }
  assert.throws(() => validateSaved({ ...saved, version: 5 }));
  assert.throws(() => validateSaved({ ...saved, navigationMode: "future" }));
  assert.equal(
    validateSaved({ ...saved, sidebarWidth: 999 }).sidebarWidth,
    380,
  );
});

test("migration keeps an original v2 backup and new preferences on disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "ono-sidebar-test-"));
  try {
    const s = useOS.getState();
    s.chooseView("sidebar");
    const saved = serializeState(useOS.getState());
    const legacy = JSON.stringify({ ...saved, version: 2 });
    writeFileSync(join(dir, "workspaces-v1.json"), legacy);
    const session = new WorkspaceSession(dir);
    session.save(saved, session.load().revision);
    assert.equal(
      readFileSync(join(dir, "workspaces-v1.json.v2-backup"), "utf8"),
      legacy,
    );
    assert.equal(
      new WorkspaceSession(dir).load().state?.navigationMode,
      "sidebar",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("damaged navigation preferences preserve readable workspaces for explicit recovery", () => {
  const dir = mkdtempSync(join(tmpdir(), "ono-sidebar-recovery-"));
  try {
    const s = useOS.getState();
    s.open("https://example.com/saved");
    s.pin();
    const raw = JSON.stringify({
      ...serializeState(useOS.getState()),
      navigationMode: "unknown",
      expandedWorkspaceIds: "bad",
    });
    writeFileSync(join(dir, "workspaces-v1.json"), raw);
    const session = new WorkspaceSession(dir);
    const loaded = session.load();
    assert.ok(loaded.warning);
    assert.equal(loaded.state?.workspaces[0].windows.length, 1);
    assert.equal(readFileSync(join(dir, "workspaces-v1.json"), "utf8"), raw);
    const recovered = session.recover(loaded.revision);
    assert.equal(recovered.state?.navigationMode, "workspace");
    assert.equal(recovered.state?.workspaces[0].windows.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("window display groups pinned views first and sidebar geometry is bounded", () => {
  const s = useOS.getState();
  const a = s.open("https://a.example"),
    b = s.open("https://b.example");
  s.pin(b);
  const windows = useOS.getState().workspaces[0].windows;
  assert.deepEqual(
    displayWindows(windows).map((w) => w.id),
    [b, a],
  );
  assert.deepEqual(
    windows.map((w) => w.id),
    [b, a],
  );
  assert.equal(sidebarSpace(699, 280), 0);
  assert.equal(sidebarSpace(700, 380), 220);
  assert.equal(sidebarSpace(1200, 380), 380);
  s.chooseView("sidebar");
  s.setWorkspaceExpanded("hq", false);
  s.peer("hq", "thread", "background", false);
  assert.deepEqual(useOS.getState().expandedWorkspaceIds, []);
  assert.equal(
    useOS.getState().workspaces[0].windows[
      useOS.getState().workspaces[0].focusIndex
    ].id,
    b,
  );
});
