import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { useOS } from "../src/renderer/src/os/store";
import {
  serializeState,
  validateSaved,
  matchesOverview,
} from "../src/shared/persistence";
const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));
test("restart restores pinned and unpinned sites in track order and retains independent workspace identity/layout", () => {
  const s = useOS.getState();
  s.open("https://example.com/a");
  s.pin();
  s.open("https://example.com/transient");
  s.open("https://example.org/c");
  s.pin();
  s.full();
  s.overview();
  s.query("ignored query");
  useOS.setState((v) => ({
    workspaces: v.workspaces.map((w) => ({
      ...w,
      title: "Research",
      icon: "🔬",
    })),
  }));
  s.newWorkspace();
  const second = useOS.getState().activeWorkspaceId;
  s.open("https://example.net/second");
  s.pin();
  const saved = JSON.parse(JSON.stringify(serializeState(useOS.getState())));
  useOS.setState(initial, true);
  useOS.getState().hydrate(saved);
  const restored = useOS.getState();
  assert.equal(restored.activeWorkspaceId, second);
  assert.equal(restored.workspaces[0].title, "Research");
  assert.equal(restored.workspaces[0].icon, "🔬");
  assert.deepEqual(
    restored.workspaces[0].windows.map((w) => w.url),
    [
      "https://example.com/a",
      "https://example.org/c",
      "https://example.com/transient",
    ],
  );
  assert.equal(restored.workspaces[0].layoutMode, "full");
  assert.equal(restored.workspaces[0].focusIndex, 1);
  assert.equal(restored.workspaces[0].overviewQuery, "");
  assert.equal(restored.workspaces[1].windows[0].workspaceId, second);
  restored.switchWorkspace("hq");
  restored.pin();
  assert.equal(
    serializeState(useOS.getState()).workspaces[0].windows.length,
    3,
  );
});
test("malformed and future persistence cannot cross ownership or restore executable URLs", () => {
  const s = useOS.getState();
  s.open("https://example.com");
  s.pin();
  const good = serializeState(useOS.getState());
  for (const mutate of [
    (x: any) => (x.version = 5),
    (x: any) => (x.workspaces[0].windows[0].workspaceId = "elsewhere"),
    (x: any) => (x.workspaces[0].windows[0].url = "javascript:alert(1)"),
    (x: any) => (x.workspaces[0].focusIndex = 99),
    (x: any) => x.workspaces.push(x.workspaces[0]),
    (x: any) => (x.activeWorkspaceId = "missing"),
    (x: any) => (x.workspaces[0].windows[0].kind = "agent"),
  ]) {
    const bad = structuredClone(good);
    mutate(bad);
    assert.throws(() => validateSaved(bad));
  }
  const extras = { ...good, unexpected: "ignored" };
  assert.equal("unexpected" in validateSaved(extras), false);
});
test("Overview preserves order under filtering/pinning, restores full, and stays workspace-scoped", () => {
  const s = useOS.getState();
  s.open("https://alpha.example");
  s.open("https://beta.example");
  const ids = useOS.getState().workspaces[0].windows.map((w) => w.id);
  s.full();
  s.overview();
  s.query("ALPHA");
  s.pin(ids[0]);
  let w = useOS.getState().workspaces[0];
  assert.deepEqual(
    w.windows.map((x) => x.id),
    ids,
  );
  assert.equal(w.focusIndex, 1);
  assert.deepEqual(
    w.windows.map((x) => matchesOverview(x, w.overviewQuery)),
    [true, false],
  );
  s.overview(ids[0]);
  w = useOS.getState().workspaces[0];
  assert.equal(w.layoutMode, "full");
  assert.equal(w.focusIndex, 0);
  assert.equal(w.overviewQuery, "");
  s.overview();
  s.newWorkspace();
  s.close(ids[0]);
  assert.equal(useOS.getState().workspaces[0].windows.length, 2);
  s.switchWorkspace("hq");
  assert.equal(useOS.getState().workspaces[0].layoutMode, "full");
});
test("closing every Overview tile remains usable and exits to empty half layout", () => {
  const s = useOS.getState();
  s.open("https://example.com");
  s.full();
  s.overview();
  s.close();
  assert.equal(useOS.getState().workspaces[0].layoutMode, "overview");
  s.overview();
  assert.equal(useOS.getState().workspaces[0].layoutMode, "half");
  assert.equal(useOS.getState().workspaces[0].focusIndex, -1);
});

test("split width is remembered per workspace and old saves use the wider default", () => {
  const s = useOS.getState();
  s.setSplitWidth(0.4);
  s.newWorkspace();
  s.setSplitWidth(0.51);
  const saved = serializeState(useOS.getState());
  s.hydrate(saved);
  assert.deepEqual(
    useOS.getState().workspaces.map((w) => w.splitWidth),
    [0.4, 0.51],
  );
  delete saved.workspaces[0].splitWidth;
  saved.workspaces[1].splitWidth = NaN;
  assert.deepEqual(
    validateSaved(saved).workspaces.map((w) => w.splitWidth),
    [0.5, 0.5],
  );
});

test("only the exact blank browser page joins the existing HTTP URL allowlist", async () => {
  const { websiteURL } = await import("../src/shared/persistence");
  assert.equal(websiteURL("about:blank"), true);
  for (const url of [
    "about:config",
    "about:blank?script=1",
    "javascript:alert(1)",
    "file:///tmp/private",
    "data:text/html,hi",
  ])
    assert.equal(websiteURL(url), false);
});
