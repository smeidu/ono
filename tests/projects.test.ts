import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceSession } from "../src/main/workspace-session";
import { WorkspaceManager } from "../src/main/workspace-manager";
import { ContentFolders } from "../src/main/content-folders";
import { useOS } from "../src/renderer/src/os/store";
import {
  initializePersistence,
  createProject,
  saveCurrent,
} from "../src/renderer/src/os/session";
import { effectiveView } from "../src/shared/navigation";
import { voiceIntent } from "../src/shared/hands-free";
import { setLanguage, t } from "../src/shared/i18n";
import type { AgentRuntime } from "../src/main/agent";

const initial = useOS.getState();
afterEach(() => {
  useOS.setState(initial, true);
  setLanguage("en");
  Reflect.deleteProperty(globalThis, "window");
});
test("project names and navigation work in both languages and legacy commands still work", () => {
  assert.equal(voiceIntent("next project").kind, "step-workspace");
  assert.deepEqual(
    voiceIntent("previous project"),
    voiceIntent("previous workspace"),
  );
  assert.deepEqual(voiceIntent("Öffne Projekt Reise"), {
    kind: "workspace",
    name: "Reise",
  });
  assert.deepEqual(
    voiceIntent("nächstes Projekt"),
    voiceIntent("next workspace"),
  );
  setLanguage("de");
  assert.equal(t("New project"), "Neues Projekt");
  assert.equal(t("Project settings"), "Projekteinstellungen");
  assert.equal(
    t("Name for {0}", "Workspace Research"),
    "Name für Workspace Research",
  );
});
test("the project dialog transaction, navigation and session restore keep browsers and editors in their project", async (ctx) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ono-project-state-")));
  ctx.after(() => rmSync(root, { recursive: true, force: true }));
  const runtime = join(root, "runtime"),
    path = join(root, "notes");
  mkdirSync(path);
  const session = new WorkspaceSession(runtime);
  const folders = new ContentFolders(runtime, join(root, "content"), (id) =>
    session.ids().has(id),
  );
  const manager = new WorkspaceManager(
    session,
    {} as AgentRuntime,
    folders,
    () => {},
  );
  let revision = session.load().revision;
  Object.assign(globalThis, {
    window: {
      pagi: {
        loadState: async () => session.load(),
        saveState: async (value: unknown) => session.save(value, revision),
        workspace: async (
          input: Parameters<typeof manager.createProject>[0],
        ) => {
          const result = manager.createProject(input, revision);
          revision = result.revision;
          return result;
        },
      },
    },
  });
  const unsubscribe = await initializePersistence();
  try {
    const os = useOS.getState();
    os.open("https://example.com");
    const selected = manager.selectProjectFolder(path)!;
    await assert.rejects(createProject("Trip", "Use DKK", "stale"));
    assert.equal(useOS.getState().activeWorkspaceId, "hq");
    assert.equal(useOS.getState().managementBusy, false);
    await createProject("Trip", "Use DKK", selected.token);
    const id = useOS.getState().activeWorkspaceId;
    assert.equal(effectiveView(useOS.getState()), "overview");
    const grant = folders.ensure(id);
    assert.equal(grant.path, path);
    os.setFilesLocation(id, grant.token, "Plans");
    os.peer(id, "files");
    os.peer(id, "document", "Plans/brief.md");
    os.open("https://example.org/travel");
    os.peer(id, "document", "Plans/brief.md");
    os.setProjectInstructions(id, "Use EUR");
    os.updateWorkspace(id, { title: "Itinerary", icon: "files" });
    await saveCurrent();
    const saved = new WorkspaceSession(runtime).load().state!;
    assert.equal(JSON.stringify(saved).includes(grant.token), false);
    os.hydrate(saved);
    const [hq, trip] = useOS.getState().workspaces;
    assert.equal(hq.windows.length, 1);
    assert.equal(hq.instructions, undefined);
    assert.equal(trip.title, "Itinerary");
    assert.equal(trip.instructions, "Use EUR");
    assert.equal(trip.windows.length, 3);
    assert.ok(trip.windows.every((w) => w.workspaceId === id));
    assert.equal(trip.windows[trip.focusIndex].refId, "Plans/brief.md");
    assert.equal(folders.ensure(id).path, path);
  } finally {
    unsubscribe();
  }
});
