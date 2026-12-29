import { test } from "node:test";
import assert from "node:assert/strict";
import { piWorkspaceState } from "../src/main/pi-workspaces";
import { validateSaved } from "../src/shared/persistence";
test("cutover omits old conversation tabs and browser bindings while retaining Pi tabs, files, focus and workspace preferences", () => {
  const state = validateSaved({
    version: 4,
    navigationMode: "sidebar",
    sidebarWidth: 300,
    expandedWorkspaceIds: ["one"],
    theme: "aurora",
    activeWorkspaceId: "one",
    workspaces: [
      {
        id: "one",
        title: "Personal",
        icon: "home",
        layoutMode: "full",
        focusIndex: 2,
        windows: [
          {
            id: "old",
            kind: "thread",
            workspaceId: "one",
            refId: "legacy",
            title: "Old",
            url: "",
            pinned: true,
          },
          {
            id: "pi",
            kind: "thread",
            workspaceId: "one",
            refId: "current",
            title: "Current",
            url: "",
            pinned: false,
          },
          {
            id: "browser",
            kind: "web",
            workspaceId: "one",
            title: "Page",
            url: "https://example.com",
            pinned: true,
            browserThreadId: "legacy",
            chatOpen: true,
          },
          {
            id: "file",
            kind: "document",
            workspaceId: "one",
            title: "Notes",
            refId: "notes.txt",
            url: "notes.txt",
            pinned: false,
          },
        ],
      },
    ],
  });
  const original = structuredClone(state);
  const next = piWorkspaceState(
    state,
    (ws, id) => ws === "one" && id === "current",
  )!;
  assert.deepEqual(state, original);
  assert.deepEqual(
    next.workspaces[0].windows.map((w) => w.id),
    ["browser", "pi", "file"],
  );
  assert.equal(
    next.workspaces[0].windows[next.workspaces[0].focusIndex].id,
    "browser",
  );
  assert.equal(next.workspaces[0].windows[0].browserThreadId, undefined);
  assert.equal(next.workspaces[0].windows[0].chatOpen, false);
  assert.equal(next.sidebarWidth, 300);
  assert.equal(next.theme, "aurora");
  assert.equal(
    piWorkspaceState(null, () => false),
    null,
  );
});
