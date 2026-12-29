import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { useOS } from "../src/renderer/src/os/store";
import { serializeState, validateSaved } from "../src/shared/persistence";

const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));

test("Settings is transient app state, preserving workspace layout, focus and tab order", () => {
  const s = useOS.getState();
  s.open("https://example.com");
  s.open("about:blank");
  s.chooseView("full");
  const workspaces = useOS.getState().workspaces;
  const saved = serializeState(useOS.getState());
  s.openSettings("intelligence");
  assert.equal(useOS.getState().settingsOpen, true);
  assert.equal(useOS.getState().workspaces, workspaces);
  assert.deepEqual(serializeState(useOS.getState()), saved);
  s.closeSettings();
  s.openSettings();
  assert.equal(useOS.getState().settingsSection, "intelligence");
  assert.equal(useOS.getState().workspaces, workspaces);
  s.hydrate(saved);
  assert.equal(useOS.getState().settingsOpen, false);
  s.open("", "hq", "system");
  assert.equal(useOS.getState().settingsOpen, true);
  assert.equal(useOS.getState().workspaces[0].windows.length, 2);
});

test("legacy Settings tabs migrate away while valid view focus and app preferences survive", () => {
  const s = useOS.getState();
  const a = s.open("https://a.example"),
    b = s.open("https://b.example");
  s.setTheme("daylight");
  s.setSearchEngine("google");
  const saved = serializeState(useOS.getState());
  const legacy = {
    id: "settings-old",
    kind: "system" as const,
    workspaceId: "hq",
    url: "",
    title: "Settings",
    pinned: true,
  };
  saved.workspaces[0].windows.splice(1, 0, legacy);
  for (const [focus, expected] of [
    [0, a],
    [1, b],
    [2, b],
  ] as const) {
    saved.workspaces[0].focusIndex = focus;
    const restored = validateSaved(saved),
      ws = restored.workspaces[0];
    assert.equal(ws.windows.length, 2);
    assert.equal(ws.windows[ws.focusIndex].id, expected);
    assert.equal(restored.theme, "daylight");
    assert.equal(restored.searchEngine, "google");
  }
  saved.workspaces[0].windows = [legacy];
  saved.workspaces[0].focusIndex = 0;
  const empty = validateSaved(saved).workspaces[0];
  assert.equal(empty.windows.length, 0);
  assert.equal(empty.focusIndex, -1);
  assert.equal(empty.layoutMode, "half");
});
