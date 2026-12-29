import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { AgentWindowBroker } from "../src/main/agent-window-broker";
import {
  windowOperation,
  type AgentWindowRequest,
  type WindowOperation,
} from "../src/shared/agent-windows";
import { operateAgentWindow } from "../src/renderer/src/os/agent-windows";
import { documentGuards } from "../src/renderer/src/os/close";
import { useOS } from "../src/renderer/src/os/store";
const initial = useOS.getState();
beforeEach(() => {
  useOS.setState(initial, true);
  documentGuards.clear();
});
const scope = { workspaceId: "hq", threadId: "agent" };
const request = (operation: WindowOperation): AgentWindowRequest => ({
  ...scope,
  requestId: "request",
  operation,
});

test("window tool arguments reject foreign scope, arbitrary protocols and unsupported operations", () => {
  assert.deepEqual(
    windowOperation("window_open", { url: null, focus: false }),
    { action: "open", url: "about:blank", focus: false },
  );
  for (const url of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://user:secret@example.com",
    "about:settings",
  ])
    assert.throws(() => windowOperation("window_open", { url, focus: false }));
  assert.throws(() =>
    windowOperation("windows_list", { workspaceId: "other" }),
  );
  assert.throws(() =>
    windowOperation("window_control", { windowId: "window", action: "move" }),
  );
});

test("window requests can be claimed once, and cancellation or revoked ownership invalidates delayed requests", async () => {
  let incoming!: AgentWindowRequest,
    own = true;
  const broker = new AgentWindowBroker(
    (r) => {
      incoming = r;
    },
    () => own,
    1000,
  );
  const c = new AbortController();
  const pending = broker.request(scope, { action: "list" }, c.signal);
  const rejected = assert.rejects(pending, /Cancelled/);
  c.abort();
  assert.equal(broker.claim(incoming.requestId), null);
  await rejected;
  const next = broker.request(
    scope,
    { action: "list" },
    new AbortController().signal,
  );
  assert.ok(broker.claim(incoming.requestId));
  assert.equal(broker.claim(incoming.requestId), null);
  broker.complete(incoming.requestId, { value: { windows: [] } });
  assert.deepEqual(await next, { windows: [] });
  assert.equal(broker.active(incoming.requestId), false);
  own = false;
  await assert.rejects(
    broker.request(scope, { action: "list" }, c.signal),
    /Cancelled/,
  );
  await assert.rejects(
    broker.request(scope, { action: "list" }, new AbortController().signal),
    /Unknown project/,
  );
});

test("agent windows preserve focus and workspace ownership; list strips URL secrets", async () => {
  const s = useOS.getState();
  const first = s.open("https://example.com/page?token=private#secret");
  s.newWorkspace();
  const other = useOS.getState().activeWorkspaceId;
  const foreign = s.open("https://example.com/private");
  const opened = await operateAgentWindow(
    request({ action: "open", url: "about:blank", focus: false }),
    async () => true,
  );
  assert.ok(typeof opened.windowId === "string");
  assert.equal(useOS.getState().activeWorkspaceId, other);
  let ws = useOS.getState().workspaces[0];
  assert.equal(ws.windows[ws.focusIndex].id, first);
  assert.equal(
    ws.windows.find((w) => w.id === opened.windowId)?.workspaceId,
    "hq",
  );
  await operateAgentWindow(
    request({ action: "pin", windowId: opened.windowId }),
    async () => true,
  );
  await operateAgentWindow(
    request({ action: "focus", windowId: opened.windowId }),
    async () => true,
  );
  ws = useOS.getState().workspaces[0];
  assert.equal(ws.windows[ws.focusIndex].pinned, true);
  assert.equal(useOS.getState().activeWorkspaceId, other);
  const listed = await operateAgentWindow(
    request({ action: "list" }),
    async () => true,
  );
  assert.ok("windows" in listed);
  assert.equal(
    listed.windows!.find((w) => w.windowId === first)!.url,
    "https://example.com/page",
  );
  assert.ok(!JSON.stringify(listed).includes("private"));
  await assert.rejects(
    operateAgentWindow(
      request({ action: "close", windowId: foreign }),
      async () => true,
    ),
    /another project/,
  );
  const before = useOS.getState();
  await assert.rejects(
    operateAgentWindow(
      request({ action: "open", url: "about:blank", focus: false }),
      async () => false,
    ),
    /Cancelled/,
  );
  assert.equal(useOS.getState(), before);
});

test("agent close preserves document save choices and rechecks cancellation after a pending choice", async (t) => {
  const original = globalThis.window;
  (globalThis as any).window = { pagi: { intelligence: async () => {} } };
  t.after(() => {
    (globalThis as any).window = original;
  });
  useOS.getState().peer("hq", "document", "draft.md");
  const item = useOS.getState().workspaces[0].windows[0];
  let active = true;
  documentGuards.set(item.id, async () => {
    active = false;
    return true;
  });
  const result = await operateAgentWindow(
    request({ action: "close", windowId: item.id }),
    async () => active,
  );
  assert.ok("closed" in result);
  assert.equal(result.closed, false);
  assert.ok(
    useOS.getState().workspaces[0].windows.some((w) => w.id === item.id),
  );
  useOS.getState().newWorkspace();
  const selected = useOS.getState().activeWorkspaceId;
  documentGuards.set(item.id, async (options) => {
    assert.equal(options?.allowFocus, false);
    return false;
  });
  await operateAgentWindow(
    request({ action: "close", windowId: item.id }),
    async () => true,
  );
  assert.equal(useOS.getState().activeWorkspaceId, selected);
  documentGuards.set(item.id, async () => true);
  const closed = await operateAgentWindow(
    request({ action: "close", windowId: item.id }),
    async () => true,
  );
  assert.ok("closed" in closed);
  assert.equal(closed.closed, true);
  useOS.getState().peer("hq", "thread", "agent");
  const own = useOS.getState().workspaces[0].windows[0];
  await assert.rejects(
    operateAgentWindow(
      request({ action: "close", windowId: own.id }),
      async () => true,
    ),
    /current run/,
  );
});

test("Canvas tool arguments reject forged scopes, unsafe geometry and unknown relationships", () => {
  const args = {
    requestId: "move-1",
    windowId: "one",
    revision: 0,
    x: 20,
    y: -100,
    width: 720,
    height: 500,
  };
  assert.equal(
    windowOperation("canvas_arrange", args).action,
    "canvas-arrange",
  );
  for (const patch of [
    { x: NaN },
    { height: 0 },
    { width: 1e9 },
    { revision: -1 },
    { workspaceId: "other" },
    { actor: "owner" },
  ])
    assert.throws(() =>
      windowOperation("canvas_arrange", { ...args, ...patch }),
    );
  assert.throws(() =>
    windowOperation("canvas_connect", {
      requestId: "line",
      windowId: "one",
      targetId: "two",
      kind: "execute",
      label: "",
    }),
  );
  assert.throws(() =>
    windowOperation("canvas_connect", {
      requestId: "line",
      windowId: "one",
      targetId: "one",
      kind: "source-for",
      label: "",
    }),
  );
});

test("Canvas edits are scoped, revision checked, idempotent and preserve human placement", async () => {
  const s = useOS.getState(),
    a = s.open("https://example.com/a"),
    b = s.open("https://example.com/b");
  s.chooseUIMode("canvas");
  const op: WindowOperation = {
    action: "canvas-arrange",
    commandId: "arrange-1",
    windowId: a,
    revision: 0,
    x: 200,
    y: 100,
    width: 800,
    height: 500,
  };
  const first = await operateAgentWindow(request(op), async () => true);
  assert.deepEqual(
    await operateAgentWindow(request(op), async () => true),
    first,
  );
  assert.equal(
    useOS.getState().workspaces[0].canvas!.placements[a].revision,
    1,
  );
  await assert.rejects(
    operateAgentWindow(request({ ...op, x: 999 }), async () => true),
    /different Canvas edit/,
  );
  await assert.rejects(
    operateAgentWindow(
      request({ ...op, commandId: "stale" }),
      async () => true,
    ),
    /layout changed/,
  );
  const p = useOS.getState().workspaces[0].canvas!.placements[a];
  s.setCanvasPlacement("hq", a, { ...p, userPositioned: true }, p.revision);
  await assert.rejects(
    operateAgentWindow(
      request({ ...op, commandId: "human", revision: 2 }),
      async () => true,
    ),
    /user placed/,
  );
  const line: WindowOperation = {
    action: "canvas-connect",
    commandId: "connect-1",
    windowId: a,
    targetId: b,
    kind: "source-for",
    label: "Source",
  };
  const connected = await operateAgentWindow(request(line), async () => true);
  assert.deepEqual(
    await operateAgentWindow(request(line), async () => true),
    connected,
  );
  assert.equal(useOS.getState().workspaces[0].canvas!.relationships.length, 1);
  await assert.rejects(
    operateAgentWindow(
      request({ ...line, commandId: "cross", targetId: "elsewhere" }),
      async () => true,
    ),
    /this project/,
  );
  await assert.rejects(
    operateAgentWindow(
      request({ ...line, commandId: "stopped" }),
      async () => false,
    ),
    /Cancelled/,
  );
  const camera = useOS.getState().workspaces[0].canvas!.camera;
  const opened = await operateAgentWindow(
    request({ action: "open", url: "https://example.com/c", focus: true }),
    async () => true,
  );
  assert.equal(useOS.getState().canvasFocusedId, null);
  assert.deepEqual(useOS.getState().workspaces[0].canvas!.camera, camera);
  assert.ok(useOS.getState().workspaces[0].canvas!.placements[opened.windowId]);
});
