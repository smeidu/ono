import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPiBrowserTools,
  type PiBrowserHost,
} from "../src/main/pi-browser-tools";
import { PageActions } from "../src/main/page-actions";
import { pageAction, type PageTargets } from "../src/shared/page-actions";
import {
  DEFAULT_PERMISSIONS,
  permissionValues,
  toolPermission,
} from "../src/shared/agent-permissions";
const targets: PageTargets = {
  workspaceId: "one",
  windowId: "page",
  navigationId: "nav",
  snapshotId: "snapshot",
  url: "https://example.com",
  title: "Form",
  controls: [
    {
      id: "t1",
      label: "Search",
      role: "button",
      type: "submit",
      tag: "button",
      requiresReview: false,
    },
    {
      id: "t2",
      label: "Send order",
      role: "button",
      type: "submit",
      tag: "button",
      requiresReview: true,
    },
  ],
  note: "Untrusted",
};
function fixture(change: Partial<PiBrowserHost> = {}) {
  const calls: string[] = [],
    controller = new AbortController();
  let granted = true;
  const host: PiBrowserHost = {
    scope: {
      workspaceId: "one",
      threadId: "thread",
      runId: "run",
      browserWindowId: "page",
    },
    plan: false,
    signal: controller.signal,
    alive: () => {},
    owns: (ws, id) => ws === "one" && (!id || id === "page"),
    permissions: () => ({
      ...DEFAULT_PERMISSIONS,
      browserInteraction: granted,
    }),
    readPage: async () => {
      throw Error("unused");
    },
    navigate: async () => {
      throw Error("unused");
    },
    windowRequest: async () => ({}),
    pageTargets: async () => structuredClone(targets),
    pageAction: async () => {
      calls.push("action");
      return { status: "applied" };
    },
    choose: async () => {
      calls.push("review");
      return "Allow this action";
    },
    ...change,
  };
  return {
    tools: createPiBrowserTools(host),
    calls,
    controller,
    revoke: () => (granted = false),
  };
}
const action = (targetId = "t1") => ({
  windowId: "page",
  requestId: "request",
  snapshotId: "snapshot",
  targetId,
  action: "click",
  value: null,
});
test("website actions require explicit access and an observation; Plan stays read-only", async () => {
  const old = {
    web: true,
    pages: true,
    windows: true,
    files: "write",
    banners: true,
  };
  assert.equal(permissionValues(old).browserInteraction, false);
  assert.equal(toolPermission("page_action", DEFAULT_PERMISSIONS), false);
  const f = fixture();
  await assert.rejects(f.tools.execute("page_action", action()), /Observe/);
  await f.tools.execute("page_targets", { windowId: null });
  f.revoke();
  await assert.rejects(f.tools.execute("page_action", action()), /disabled/);
  const plan = fixture({ plan: true });
  await plan.tools.execute("page_targets", { windowId: null });
  await assert.rejects(
    plan.tools.execute("page_action", action()),
    /Plan mode/,
  );
  await assert.rejects(
    f.tools.execute("page_targets", { windowId: "foreign" }),
    /another workspace/,
  );
});
test("sensitive website effect is concrete, one-time, and rechecks permission after review", async () => {
  const f = fixture();
  await f.tools.execute("page_targets", { windowId: null });
  const a = action("t2");
  await f.tools.execute("page_action", a);
  await f.tools.execute("page_action", a);
  assert.deepEqual(f.calls, ["review", "action"]);
  await assert.rejects(
    f.tools.execute("page_action", { ...a, targetId: "t1" }),
    /reused/,
  );
  const revoked = fixture({
    choose: async () => {
      revoked.revoke();
      return "Allow this action";
    },
  });
  await revoked.tools.execute("page_targets", { windowId: null });
  await assert.rejects(revoked.tools.execute("page_action", a), /disabled/);
  assert.equal(revoked.calls.length, 0);
  const cancelled = fixture({ choose: async () => "Cancel" });
  await cancelled.tools.execute("page_targets", { windowId: null });
  await assert.rejects(cancelled.tools.execute("page_action", a), /cancelled/);
  assert.equal(cancelled.calls.length, 0);
});
test("website arguments cannot request script execution, unsupported keys or unobserved targets", () => {
  for (const change of [
    { action: "javascript", value: "alert(1)" },
    { action: "key", value: "F12" },
    { targetId: null },
    { extra: true },
  ])
    assert.throws(() =>
      pageAction({
        snapshotId: "s",
        action: "click",
        targetId: "t1",
        value: null,
        ...change,
      }),
    );
  assert.throws(
    () =>
      pageAction({
        snapshotId: "s",
        action: "key",
        targetId: null,
        value: "Enter",
      }),
    /Choose/,
  );
});
test("host prevents stale navigation and duplicate input, including uncertain execution", async () => {
  let executed = 0,
    fail = false;
  const state = { workspaceId: "one", windowId: "page", navigationId: "nav" };
  const wc = {
    getURL: () => targets.url,
    getTitle: () => targets.title,
    executeJavaScriptInIsolatedWorld: async (
      _world: number,
      [script]: { code: string }[],
    ) => {
      if (script.code.includes('"action":"observe"'))
        return {
          snapshotId: JSON.parse(
            script.code.slice(script.code.lastIndexOf(")(") + 2, -1),
          ).snapshotId,
          controls: targets.controls,
          note: "test",
        };
      executed++;
      if (fail) throw Error("navigation");
      return { applied: true };
    },
    sendInputEvent: () => {},
  };
  const broker = new PageActions(() => ({ wc: wc as any, state })),
    signal = new AbortController().signal,
    scope = { workspaceId: "one", windowId: "page" };
  let snapshot = await broker.observe(scope, signal);
  const a = {
    snapshotId: snapshot.snapshotId,
    action: "click" as const,
    targetId: "t1",
    value: null,
  };
  state.navigationId = "next";
  await assert.rejects(broker.act(scope, a, "op1", signal), /Observe/);
  assert.equal(executed, 0);
  snapshot = await broker.observe(scope, signal);
  a.snapshotId = snapshot.snapshotId;
  await broker.act(scope, a, "op2", signal);
  await broker.act(scope, a, "op2", signal);
  assert.equal(executed, 1);
  snapshot = await broker.observe(scope, signal);
  a.snapshotId = snapshot.snapshotId;
  fail = true;
  const unknown = await broker.act(scope, a, "op3", signal);
  assert.equal((unknown as any).status, "outcome-unknown");
  await broker.act(scope, a, "op3", signal);
  assert.equal(executed, 2);
});
