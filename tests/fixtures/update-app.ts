/** Dedicated signed test app. Never loaded by ONO or used with a real profile. */
import { app, autoUpdater, BrowserWindow } from "electron";
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { join, sep } from "node:path";
import { AppUpdates } from "../../src/main/app-updates";
import { MacUpdateInstaller } from "../../src/main/mac-update-stage";
import { restartForUpdate } from "../../src/main/update-restart";
import { WorkspaceSession } from "../../src/main/workspace-session";
import { validateSaved } from "../../src/shared/persistence";
import {
  UPDATE_FEED,
  UPDATE_ORIGIN,
  type AppUpdateSnapshot,
} from "../../src/shared/app-updates";

declare const __ONO_FIXTURE_ROOT__: string;
declare const __ONO_FIXTURE_BUNDLE__: string;
const root = __ONO_FIXTURE_ROOT__;
assert.ok(
  realpathSync(app.getPath("exe")).startsWith(realpathSync(root) + sep),
);
assert.ok(root.includes("ono-update-transition-"));
app.setName("ONOUpdateFixture");
app.setPath("userData", join(root, "profile"));
app.commandLine.appendSwitch("use-mock-keychain");
app.setActivationPolicy("prohibited");
const record = (name: string, data: unknown) =>
  writeFileSync(join(root, name + ".json"), JSON.stringify(data, null, 2));
record("process-" + app.getVersion(), {
  pid: process.pid,
  executable: app.getPath("exe"),
});
let window: BrowserWindow;
const hidden = () =>
  assert.ok(
    BrowserWindow.getAllWindows().every(
      (w) => !w.isVisible() && !w.isFullScreen() && !w.isFocused(),
    ),
  );
function fail(error: unknown) {
  record("failure", { message: String(error), version: app.getVersion() });
  app.exit(1);
}
app
  .whenReady()
  .then(async () => {
    window = new BrowserWindow({
      width: 640,
      height: 480,
      show: false,
      fullscreenable: false,
    });
    await window.loadURL(
      "data:text/html,<title>Hidden ONO update fixture</title>",
    );
    hidden();
    const session = new WorkspaceSession(join(root, "session"));
    if (app.getVersion() === "1.0.1") {
      const before = JSON.parse(
        readFileSync(join(root, "expected-session.json"), "utf8"),
      );
      assert.deepEqual(session.load().state, before);
      assert.ok(existsSync(join(root, "native-ready.json")));
      record("completed", {
        version: app.getVersion(),
        restoredSession: true,
        hidden: true,
        pid: process.pid,
        executable: app.getPath("exe"),
      });
      setTimeout(() => app.quit(), 300);
      return;
    }
    const state = validateSaved({
      version: 4,
      theme: "eink",
      onboarding: "completed",
      navigationMode: "workspace",
      sidebarWidth: 280,
      expandedWorkspaceIds: ["hq"],
      activeWorkspaceId: "hq",
      workspaces: [
        {
          id: "hq",
          icon: "home",
          title: "Update checkpoint",
          layoutMode: "full",
          focusIndex: 1,
          windows: ["mail", "calendar"].map((id) => ({
            id,
            workspaceId: "hq",
            kind: "web",
            title: id,
            url: "https://example.com/" + id,
            pinned: id === "mail",
          })),
        },
      ],
    });
    record("expected-session", state);
    const release = JSON.parse(
      readFileSync(join(root, "manifest.json"), "utf8"),
    );
    const rejectedRelease = JSON.parse(
      readFileSync(join(root, "rejected-manifest.json"), "utf8"),
    );
    let candidate = "rejected";
    const nativeErrors: string[] = [];
    autoUpdater.on("error", (error) => nativeErrors.push(String(error)));
    const changes: string[] = [];
    const installer = new MacUpdateInstaller(__ONO_FIXTURE_BUNDLE__);
    await assert.rejects(
      installer.stage(join(root, "update.zip"), {
        ...release,
        version: "9.9.9",
      }),
    );
    record("version-rejected", { originalAppPreserved: true });
    const updates = await AppUpdates.create({
      runtime: join(root, "profile"),
      version: app.getVersion(),
      canCheck: true,
      installer,
      fetch: (async (input) => {
        assert.ok(
          [UPDATE_FEED, UPDATE_ORIGIN + release.url].includes(String(input)),
        );
        if (String(input) === UPDATE_FEED)
          return Response.json(
            candidate === "rejected" ? rejectedRelease : release,
          );
        return new Response(
          Readable.toWeb(
            createReadStream(
              join(
                root,
                candidate === "rejected" ? "rejected.zip" : "update.zip",
              ),
            ),
          ) as ReadableStream,
          {
            headers: {
              "content-length": String(
                candidate === "rejected"
                  ? rejectedRelease.bytes
                  : release.bytes,
              ),
            },
          },
        );
      }) as typeof fetch,
      publish: (status: AppUpdateSnapshot) => {
        hidden();
        if (changes.at(-1) !== status.phase) changes.push(status.phase);
        record("phases", changes);
      },
    });
    assert.deepEqual(updates.snapshot().preferences, {
      autoCheck: true,
      autoDownload: true,
    });
    const rejected = await updates.check();
    assert.equal(rejected.phase, "error");
    assert.ok(
      nativeErrors.length,
      "A different signing requirement must be rejected by the native updater",
    );
    assert.equal(
      JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8"))
        .version,
      "1.0.0",
    );
    record("native-rejected", {
      nativeErrors,
      originalAppPreserved: true,
    });
    candidate = "valid";
    const ready = await updates.check();
    if (ready.phase !== "ready") throw Error(JSON.stringify(ready));
    record("native-ready", {
      signatureAccepted: true,
      phases: changes,
      hidden: true,
    });
    await restartForUpdate({
      assertReady: () => updates.assertReady(),
      confirm: async () => true,
      checkpoint: () => session.save(state, session.load().revision),
      flush: async () => {
        window.webContents.session.flushStorageData();
        await window.webContents.session.cookies.flushStore();
      },
      stopWork: () => {},
      install: () => {
        hidden();
        updates.install();
      },
    });
  })
  .catch(fail);
