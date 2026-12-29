import { test } from "node:test";
import assert from "node:assert/strict";
import { browserCommand } from "../src/shared/browser-agent";
import { serializeState } from "../src/shared/persistence";
import { useOS } from "../src/renderer/src/os/store";

test("browser command recognition leaves questions to the agent and accepts only website addresses", () => {
  assert.deepEqual(browserCommand("go back"), { action: "back" });
  assert.deepEqual(browserCommand("Go forward."), { action: "forward" });
  assert.deepEqual(browserCommand("open example.com/path?q=test"), {
    action: "navigate",
    url: "https://example.com/path?q=test",
  });
  for (const text of [
    "What does example.com say?",
    "file:///private/document.txt",
    "open https://user:password@example.com",
    "javascript:alert(1)",
  ])
    assert.equal(browserCommand(text), null);
});

test("browser chat binding survives saving, closing and reopening without changing window ownership", () => {
  useOS.setState({
    workspaces: [
      {
        id: "hq",
        title: "HQ",
        windows: [],
        focusIndex: -1,
        layoutMode: "half",
        priorLayout: "half",
        overviewQuery: "",
        selection: [],
      },
    ],
    activeWorkspaceId: "hq",
    closed: [],
  });
  const os = useOS.getState();
  os.open("https://example.com");
  const item = useOS.getState().workspaces[0].windows[0];
  os.update(item.id, {
    pinned: true,
    browserThreadId: "conversation-1",
    chatOpen: true,
  });
  const saved = serializeState(useOS.getState());
  os.hydrate(saved);
  os.close(item.id);
  os.reopen();
  const restored = useOS.getState().workspaces[0].windows[0];
  assert.equal(restored.id, item.id);
  assert.equal(restored.browserThreadId, "conversation-1");
  assert.equal(restored.chatOpen, true);
  assert.equal(restored.workspaceId, "hq");
});
