import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useOS } from "../src/renderer/src/os/store";
import {
  serializeState,
  SESSION_VERSION,
  validateSaved,
} from "../src/shared/persistence";
import { WorkspaceSession } from "../src/main/workspace-session";

const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));

test("disk restart retains every tab kind, pin state, order, focus and workspace, without resurrecting closed tabs", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ono-session-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const s = useOS.getState();
  const pinned = s.open("https://example.com/pinned");
  s.pin(pinned);
  const unpinned = s.open("https://example.com/current");
  s.update(unpinned, { browserThreadId: "browser-chat", chatOpen: true });
  s.open("about:blank");
  s.peer("hq", "thread", "conversation");
  s.peer("hq", "files");
  s.peer("hq", "document", "notes/draft.md");
  const document = useOS.getState().workspaces[0].windows.at(-1)!;
  s.update(document.id, { documentMode: "edit" });
  s.peer("hq", "artifact", "banner");
  for (const tab of useOS.getState().workspaces[0].windows)
    if (tab.id !== pinned) s.update(tab.id, { pinned: false });
  s.focus(unpinned);
  s.full();
  s.setSplitWidth(0.42);
  s.newWorkspace();
  const other = useOS.getState().activeWorkspaceId;
  const closed = s.open("https://example.com/closed");
  s.close(closed);
  s.newWorkspace();
  const active = useOS.getState().activeWorkspaceId;
  s.open("about:blank");
  s.chooseView("sidebar");
  s.setSidebarWidth(340);
  const expected = serializeState(useOS.getState());
  const session = new WorkspaceSession(dir);
  session.save(expected, session.load().revision);
  useOS.setState(initial, true);
  const restarted = new WorkspaceSession(dir).load();
  assert.equal(restarted.warning, undefined);
  s.hydrate(restarted.state);
  assert.deepEqual(serializeState(useOS.getState()), expected);
  const restored = useOS.getState();
  assert.equal(restored.activeWorkspaceId, active);
  assert.equal(restored.workspaces[0].windows.length, 7);
  const focused =
    restored.workspaces[0].windows[restored.workspaces[0].focusIndex];
  assert.equal(focused.id, unpinned);
  assert.equal(focused.pinned, false);
  assert.equal(focused.browserThreadId, "browser-chat");
  assert.equal(restored.workspaces[0].layoutMode, "full");
  assert.equal(
    restored.workspaces.find((w) => w.id === other)!.windows.length,
    0,
  );
  assert.equal(restored.closed.length, 0);
});

test("v1–v3 sessions migrate with exact original backups and stable ownership metadata", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ono-session-migrate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const s = useOS.getState();
  s.open("https://example.com");
  s.pin();
  const saved = serializeState(useOS.getState());
  const windowId = saved.workspaces[0].windows[0].id;
  for (const version of [1, 2, 3]) {
    const raw = JSON.stringify({
      ...saved,
      version,
      workspaceMutation: {
        version: 1,
        revision: "existing-revision",
        deleted: ["deleted-workspace"],
        moved: { [windowId]: "hq" },
      },
    });
    const file = join(dir, "workspaces-v1.json");
    writeFileSync(file, raw);
    const session = new WorkspaceSession(dir),
      loaded = session.load();
    assert.equal(loaded.warning, undefined);
    assert.equal(loaded.state!.version, SESSION_VERSION);
    assert.equal(loaded.revision, "existing-revision");
    session.save(loaded.state, loaded.revision);
    assert.equal(readFileSync(file + `.v${version}-backup`, "utf8"), raw);
    assert.deepEqual(
      JSON.parse(readFileSync(file, "utf8")).workspaceMutation,
      JSON.parse(raw).workspaceMutation,
    );
    assert.equal(new WorkspaceSession(dir).load().warning, undefined);
  }
});

test("a newer session asks for the latest app and cannot be reset as damaged data", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ono-session-future-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "workspaces-v1.json");
  const raw = JSON.stringify({
    ...serializeState(useOS.getState()),
    version: SESSION_VERSION + 1,
  });
  writeFileSync(file, raw);
  const session = new WorkspaceSession(dir),
    loaded = session.load();
  assert.match(loaded.warning!, /newer version/);
  assert.equal(loaded.recovery!.recoverable, false);
  assert.throws(() => session.recover(loaded.revision));
  assert.throws(() =>
    session.save(serializeState(useOS.getState()), loaded.revision),
  );
  assert.equal(readFileSync(file, "utf8"), raw);
});

test("unsupported live browser addresses retain a blank tab while saved executable URLs are rejected", () => {
  const s = useOS.getState();
  s.open("javascript:alert(1)");
  const saved = serializeState(useOS.getState());
  assert.equal(saved.workspaces[0].windows[0].url, "about:blank");
  assert.equal(saved.workspaces[0].windows[0].pinned, false);
  saved.workspaces[0].windows[0].url = "file:///private/data";
  assert.throws(() => validateSaved(saved));
});
