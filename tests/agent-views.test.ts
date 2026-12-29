import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { useOS } from "../src/renderer/src/os/store";
import { serializeState, validateSaved } from "../src/shared/persistence";
import { conversationResults } from "../src/renderer/src/components/AgentWorkbench";

const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));

test("Workbench preference belongs to one agent and survives restart and reopening", () => {
  const store = useOS.getState();
  store.peer("hq", "thread", "one");
  const one = useOS.getState().workspaces[0].windows.at(-1)!.id;
  store.peer("hq", "thread", "two");
  const two = useOS.getState().workspaces[0].windows.at(-1)!.id;
  store.update(one, { agentView: "workbench" });
  const saved = serializeState(useOS.getState());
  store.hydrate(validateSaved(saved));
  const windows = () => useOS.getState().workspaces[0].windows;
  assert.equal(
    windows().find((window) => window.id === one)?.agentView,
    "workbench",
  );
  assert.equal(
    windows().find((window) => window.id === two)?.agentView,
    undefined,
  );
  store.close(one);
  store.reopen();
  assert.equal(
    windows().find((window) => window.refId === "one")?.agentView,
    "workbench",
  );
});

test("transient Studio and unknown view preferences are never restored", () => {
  const store = useOS.getState();
  store.peer("hq", "thread", "one");
  store.open("https://example.com");
  const saved = serializeState(useOS.getState());
  for (const value of ["studio", "unknown", true, {}, null]) {
    const input = structuredClone(saved);
    for (const window of input.workspaces[0].windows)
      (window as any).agentView = value;
    assert.ok(
      validateSaved(input).workspaces[0].windows.every(
        (window) => !window.agentView,
      ),
    );
  }
  (saved.workspaces[0].windows[1] as any).agentView = "workbench";
  assert.equal(
    validateSaved(saved).workspaces[0].windows[1].agentView,
    undefined,
  );
});

test("Workbench collects saved conversation results once, using the latest names", () => {
  assert.deepEqual(
    conversationResults({
      messages: [
        {
          results: [
            "site/index.html",
            { path: "notes.md", name: "Notes" },
            null,
          ],
        },
        {
          results: [
            { path: "site/index.html", name: "Homepage", kind: "website" },
          ],
        },
      ],
      results: [{ path: "notes.md", name: "Updated notes" }, { invalid: true }],
    }),
    [
      { path: "site/index.html", name: "Homepage", kind: "website" },
      { path: "notes.md", name: "Updated notes" },
    ],
  );
  assert.deepEqual(conversationResults(null), []);
});
