import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { useOS } from "../src/renderer/src/os/store";
import { serializeState } from "../src/shared/persistence";
import { threadEventReceiver } from "../src/renderer/src/os/thread-events";

const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));
const event = (sequence: number, state: string, extra: any = {}) => ({
  workspaceId: "hq",
  threadId: "agent",
  runId: "run-1",
  sequence,
  thread: { workspaceId: "hq", id: "agent", title: "Agent", state, ...extra },
});
const windows = () =>
  useOS.getState().workspaces.find((w) => w.id === "hq")!.windows;

test("delayed thread events cannot reopen a closed conversation or create its result", () => {
  const receive = threadEventReceiver();
  receive(event(1, "working"));
  useOS.getState().close(windows()[0].id);
  receive(event(2, "done", { artifactId: "banner" }));
  assert.deepEqual(windows(), []);
  useOS.getState().reopen();
  receive({ ...event(3, "working"), runId: "run-2" });
  assert.equal(windows().length, 1);
  assert.equal(windows()[0].attention, undefined);
});

test("out-of-order and ended-run events cannot change attention or revive a result", () => {
  const receive = threadEventReceiver();
  receive(event(3, "cancelled"));
  receive(event(2, "done", { artifactId: "old-banner" }));
  receive(event(4, "done", { artifactId: "old-banner" }));
  assert.equal(windows().length, 1);
  assert.equal(windows()[0].attention, undefined);
  receive({ ...event(5, "failed"), runId: "run-2" });
  assert.equal(windows()[0].attention, "blocked");
});

test("closed browsers and closed artifacts stay closed when completion arrives", () => {
  const receive = threadEventReceiver();
  const s = useOS.getState();
  const browser = s.open("https://example.com");
  s.close(browser);
  receive(event(1, "done", { browserWindowId: browser, artifactId: "orphan" }));
  assert.deepEqual(windows(), []);
  s.peer("hq", "artifact", "banner");
  s.close(windows()[0].id);
  receive({ ...event(2, "done", { artifactId: "banner" }), runId: "run-2" });
  assert.equal(windows().filter((w) => w.kind === "artifact").length, 0);
  s.peer("hq", "artifact", "banner");
  assert.equal(windows().filter((w) => w.kind === "artifact").length, 1);
});

test("background completion stays in its workspace and rejects mismatched ownership", () => {
  const receive = threadEventReceiver();
  useOS.getState().newWorkspace();
  const active = useOS.getState().activeWorkspaceId;
  receive(event(1, "done", { artifactId: "banner" }));
  assert.equal(useOS.getState().activeWorkspaceId, active);
  assert.equal(windows().length, 2);
  receive({ ...event(2, "failed"), workspaceId: active });
  assert.equal(
    useOS.getState().workspaces.find((w) => w.id === active)!.windows.length,
    0,
  );
});

test("banner conversation attention survives its original browser closing without reopening closed surfaces", () => {
  const receive = threadEventReceiver();
  const s = useOS.getState();
  const browser = s.open("https://example.com/article");
  s.close(browser);
  s.peer("hq", "thread", "agent");
  const conversation = windows()[0];
  receive(
    event(1, "blocked", { browserWindowId: browser, artifactId: "banner" }),
  );
  assert.equal(windows()[0].attention, "blocked");
  receive(event(2, "done", { browserWindowId: browser, artifactId: "banner" }));
  assert.equal(
    windows().find((w) => w.id === conversation.id)?.attention,
    "done",
  );
  assert.equal(windows().filter((w) => w.kind === "artifact").length, 1);
  assert.equal(
    windows().some((w) => w.id === browser),
    false,
  );
  for (const item of windows()) s.close(item.id);
  receive({
    ...event(3, "done", { browserWindowId: browser, artifactId: "banner" }),
    runId: "run-2",
  });
  assert.deepEqual(windows(), []);
});

test("terminal queue and configuration updates keep state while late result events stay rejected", () => {
  const receive = threadEventReceiver();
  receive(event(10, "cancelled"));
  receive(
    event(11, "cancelled", {
      title: "Queued draft preserved",
      queue: [{ id: "q1", text: "Later", state: "held" }],
    }),
  );
  assert.equal(windows()[0].title, "Queued draft preserved");
  receive(event(12, "done", { artifactId: "late-result" }));
  assert.equal(windows().length, 1);
  assert.equal(windows()[0].attention, undefined);
  receive({ ...event(13, "working"), runId: "new-request" });
  assert.equal(windows()[0].title, "Agent");
});

test("first background-created conversation has a valid selection before its foreground handoff", () => {
  const receive = threadEventReceiver();
  receive(event(1, "idle"));
  const saved = serializeState(useOS.getState());
  assert.equal(saved.workspaces.find((w) => w.id === "hq")!.focusIndex, 0);
  assert.equal(saved.workspaces.find((w) => w.id === "hq")!.windows.length, 1);
});
