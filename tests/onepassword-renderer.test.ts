import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  operateOnePasswordWindow,
  connectOnePassword,
  openOnePassword,
  useOnePassword,
} from "../src/renderer/src/os/onepassword";
import { useOS } from "../src/renderer/src/os/store";
import { documentGuards } from "../src/renderer/src/os/close";
import {
  resolveGuestKey,
  resolveKey,
  type KeyInput,
} from "../src/shared/keymap";
import type {
  OnePasswordStatus,
  OnePasswordWindowRequest,
} from "../src/shared/onepassword";

const initial = useOS.getState();
const status: OnePasswordStatus = {
  installed: true,
  enabled: true,
  loaded: true,
  busy: false,
  desktopIntegration: false,
  version: "fixture",
};
const request = (
  patch: Partial<OnePasswordWindowRequest>,
): OnePasswordWindowRequest => ({
  requestId: "request",
  workspaceId: "hq",
  action: "create",
  ...patch,
});
beforeEach(() => {
  useOS.setState(initial, true);
  useOnePassword.setState({ status: undefined, error: undefined });
  documentGuards.clear();
  (globalThis as any).window = {
    pagi: { intelligence: async () => true, onePassword: async () => status },
  };
});

test("extension window requests reject unsafe URLs, missing workspaces, agent windows and window overflow", async () => {
  for (const url of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/app.html",
    "data:text/html,hello",
    "https://user:secret@example.com/",
    "about:settings",
    "https://example.com/" + "x".repeat(8200),
  ]) {
    await assert.rejects(
      operateOnePasswordWindow(request({ url })),
      /Unsupported/,
    );
  }
  await assert.rejects(
    operateOnePasswordWindow(request({ workspaceId: "missing" })),
    /project/,
  );
  useOS.getState().peer("hq", "thread", "fixture-thread");
  const thread = useOS
    .getState()
    .workspaces[0].windows.find((item) => item.refId === "fixture-thread")!.id;
  for (const action of ["select", "close"] as const)
    await assert.rejects(
      operateOnePasswordWindow(request({ action, windowId: thread })),
      /browser window/,
    );
  while (useOS.getState().workspaces[0].windows.length < 128)
    useOS.getState().open("about:blank");
  await assert.rejects(
    operateOnePasswordWindow(request({ url: "https://example.com/" })),
    /Close a window/,
  );
});

test("background extension-created tabs preserve current workspace and focus", async () => {
  const first = useOS.getState().open("https://example.com/original");
  useOS.getState().newWorkspace();
  const other = useOS.getState().activeWorkspaceId;
  const foreign = useOS.getState().open("https://example.org/other");
  const created = await operateOnePasswordWindow(
    request({ url: "https://example.com/new", active: false }),
  );
  const state = useOS.getState();
  assert.equal(state.activeWorkspaceId, other);
  assert.equal(
    state.workspaces[1].windows[state.workspaces[1].focusIndex].id,
    foreign,
  );
  assert.equal(
    state.workspaces[0].windows[state.workspaces[0].focusIndex].id,
    first,
  );
  assert.ok(
    state.workspaces[0].windows.some((item) => item.id === created.windowId),
  );
});

test("extension selection reveals the exact browser across all modes and exits Overview", async () => {
  const target = useOS.getState().open("https://example.com/");
  useOS.getState().newWorkspace();
  for (const mode of ["workspace", "sidebar", "canvas", "handsFree"] as const) {
    useOS.getState().chooseUIMode(mode);
    useOS.getState().switchWorkspace(useOS.getState().workspaces[1].id, true);
    await operateOnePasswordWindow(
      request({ action: "select", windowId: target }),
    );
    const state = useOS.getState(),
      workspace = state.workspaces[0];
    assert.equal(state.activeWorkspaceId, "hq");
    assert.equal(state.navigationMode, mode);
    assert.equal(workspace.windows[workspace.focusIndex].id, target);
    assert.notEqual(workspace.layoutMode, "overview");
    assert.equal(state.sidebarPresentation, "focused");
    assert.equal(state.handsFreeOverview, false);
    if (mode === "canvas") assert.equal(state.canvasFocusedId, target);
  }
});

test("extension tab close respects guards and cancels its browser agent normally", async () => {
  const windowId = useOS.getState().open("https://example.com/");
  const calls: unknown[] = [];
  window.pagi.intelligence = async (command: any) => {
    calls.push(command);
    return true;
  };
  documentGuards.set(windowId, async () => false);
  await assert.rejects(
    operateOnePasswordWindow(request({ action: "close", windowId })),
    /kept open/,
  );
  assert.equal(calls.length, 0);
  documentGuards.delete(windowId);
  await operateOnePasswordWindow(request({ action: "close", windowId }));
  assert.deepEqual(calls, [
    { action: "cancel-browser", workspaceId: "hq", browserWindowId: windowId },
  ]);
  assert.equal(useOS.getState().workspaces[0].windows.length, 0);
});

test("renderer executes only claimed main requests and acknowledges the resulting window", async () => {
  let event!: (request: OnePasswordWindowRequest) => void;
  let claimed = "",
    result: any;
  window.pagi.onOnePassword = () => () => {};
  window.pagi.onOnePasswordWindowRequest = (handler) => {
    event = handler;
    return () => {};
  };
  window.pagi.claimOnePasswordWindowRequest = async (id) => {
    claimed = id;
    return request({
      requestId: id,
      url: "https://example.com/actual",
      active: false,
    });
  };
  window.pagi.completeOnePasswordWindowRequest = async (id, value) => {
    result = { id, ...value };
  };
  const dispose = connectOnePassword();
  try {
    event(
      request({
        url: "https://attacker.invalid/ignored",
        workspaceId: "missing",
        requestId: "receipt",
      }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(claimed, "receipt");
    assert.equal(result.id, "receipt");
    assert.equal(useOS.getState().workspaces[0].windows[0].id, result.windowId);
    assert.equal(
      useOS.getState().workspaces[0].windows[0].url,
      "https://example.com/actual",
    );
    window.pagi.claimOnePasswordWindowRequest = async () => null;
    event(request({ requestId: "expired" }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(useOS.getState().workspaces[0].windows.length, 1);
  } finally {
    dispose();
  }
});

test("1Password entry points route to setup until enabled, then retain explicit pane targeting", async () => {
  const commands: unknown[] = [];
  window.pagi.onePassword = async (command) => {
    commands.push(command);
    return status;
  };
  const target = { workspaceId: "hq", windowId: "browser" };
  useOnePassword.setState({ status: { ...status, installed: false } });
  await openOnePassword(target);
  assert.equal(useOS.getState().settingsSection, "passwords");
  assert.equal(commands.length, 0);
  useOnePassword.setState({ status: { ...status, enabled: false } });
  await openOnePassword(target);
  assert.equal(commands.length, 0);
  useOnePassword.setState({ status });
  await openOnePassword(target);
  assert.deepEqual(commands, [{ action: "open", target }]);
  const anchor = { x: 520, y: 30, width: 24, height: 26 };
  await openOnePassword(target, anchor);
  assert.deepEqual(commands[1], { action: "open", target, anchor });
});

test("1Password shortcuts work in shell and guest while preserving cut, address and IME", () => {
  const chord = (key: string, patch: Partial<KeyInput> = {}): KeyInput => ({
    key,
    meta: true,
    shift: true,
    alt: false,
    control: false,
    repeat: false,
    composing: false,
    editable: true,
    type: "keydown",
    ...patch,
  });
  for (const [key, action] of [
    ["x", "onepassword-open"],
    ["l", "onepassword-lock"],
  ]) {
    assert.equal(resolveKey(chord(key)), action);
    assert.equal(resolveGuestKey(chord(key), false, true), action);
    assert.equal(resolveKey(chord(key, { composing: true })), null);
    assert.equal(resolveKey(chord(key, { repeat: true })), null);
  }
  assert.equal(resolveKey(chord("x", { shift: false })), null);
  assert.equal(resolveKey(chord("l", { shift: false })), "url");
});
