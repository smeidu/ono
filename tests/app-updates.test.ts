import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  chmod,
  symlink,
  realpath,
  readFile,
  readdir,
  mkdir,
  writeFile,
  rm,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { writableInstallation } from "../src/main/update-location";
import { AppUpdates, type UpdateInstaller } from "../src/main/app-updates";
import { restartForUpdate } from "../src/main/update-restart";
import { WorkspaceSession } from "../src/main/workspace-session";
import { validateSaved } from "../src/shared/persistence";
import {
  UPDATE_FEED,
  UPDATE_ORIGIN,
  UPDATE_BUNDLE,
  UPDATE_TEAM,
  appUpdateRelease,
  compareUpdateVersions,
  validUpdateVersion,
  type AppUpdateRelease,
  type AppUpdateSnapshot,
} from "../src/shared/app-updates";

const zip = Buffer.from(
  "A signed ZIP is validated by Squirrel after this hash check.",
);
const release: AppUpdateRelease = {
  schema: 1,
  channel: "stable",
  platform: "mac",
  arch: "arm64",
  bundleId: UPDATE_BUNDLE,
  teamIdentifier: UPDATE_TEAM,
  minimumMacOS: "26.0",
  version: "1.2.3",
  url: "/downloads/mac/ONO-1.2.3-mac-arm64.zip",
  sha256: createHash("sha256").update(zip).digest("hex"),
  bytes: zip.length,
  sourceCommit: "a".repeat(40),
  releasedAt: "2026-10-25T12:00:00Z",
};
async function fixture(
  t: any,
  options: {
    fetch?: typeof fetch;
    installer?: UpdateInstaller;
    version?: string;
    canCheck?: boolean;
    runtime?: string;
  } = {},
) {
  const runtime =
    options.runtime ?? (await mkdtemp(join(tmpdir(), "ono-update-unit-")));
  if (!options.runtime)
    t.after(() => rm(runtime, { recursive: true, force: true }));
  const requests: string[] = [],
    states: AppUpdateSnapshot[] = [];
  const service = await AppUpdates.create({
    runtime,
    version: options.version ?? "1.2.2",
    canCheck: options.canCheck ?? true,
    installer: options.installer,
    fetch:
      options.fetch ??
      ((async (input) => {
        requests.push(String(input));
        return String(input) === UPDATE_FEED
          ? Response.json(release)
          : new Response(zip);
      }) as typeof fetch),
    publish: (s) => states.push(s),
  });
  t.after(() => service.dispose());
  return { service, requests, states, runtime };
}

test("updates accept only stable same-origin Apple Silicon releases and the expected application/team", () => {
  assert.deepEqual(appUpdateRelease(release), release);
  for (const change of [
    { channel: "preview" },
    { platform: "windows" },
    { arch: "x64" },
    { bundleId: "other.app" },
    { teamIdentifier: "AAAAAAAAAA" },
    { url: "https://evil.test/update.zip" },
    { url: "//evil.test/a.zip" },
    { url: "/downloads/mac/../update.zip" },
    { version: "1.2.3-test.1" },
    { version: "01.2.3" },
    { version: "1.2.3+metadata" },
    { version: "1.2.3/../x" },
    { sha256: "x".repeat(64) },
    { bytes: 2_000_000_001 },
    { bytes: -1 },
    { minimumMacOS: "27.0" },
    { releasedAt: "never" },
    { sourceCommit: "bad" },
  ])
    assert.throws(() => appUpdateRelease({ ...release, ...change }));
  assert.equal(validUpdateVersion("1.2.3-test.01"), false);
  assert.equal(compareUpdateVersions("1.2.3-test.10", "1.2.3-test.9"), 1);
  assert.equal(compareUpdateVersions("1.2.3", "1.2.3-test.9"), 1);
  assert.equal(compareUpdateVersions("1.2.3", "1.2.3"), 0);
  assert.equal(compareUpdateVersions("1.2.3", "1.2.4"), -1);
});

test("update preferences survive relaunch; malformed settings pause automatic traffic", async (t) => {
  const { service, runtime } = await fixture(t);
  assert.deepEqual(service.snapshot().preferences, {
    autoCheck: false,
    autoDownload: false,
  });
  await service.preferences({ autoCheck: false, autoDownload: false });
  const next = await fixture(t, { runtime });
  assert.deepEqual(next.service.snapshot().preferences, {
    autoCheck: false,
    autoDownload: false,
  });
  await writeFile(join(runtime, "app-updates.json"), "bad data");
  const damaged = await fixture(t, { runtime });
  assert.equal(damaged.service.snapshot().preferences.autoCheck, false);
  assert.match(damaged.service.snapshot().message!, /could not be read/);
  assert.equal(
    await readFile(join(runtime, "app-updates.json"), "utf8"),
    "bad data",
  );
  await assert.rejects(
    service.preferences({ autoCheck: "yes" as any, autoDownload: false }),
  );
});

test("missing feed, offline checks, unsupported hosts and older versions leave the installed app alone", async (t) => {
  for (const reply of [
    () => new Response(null, { status: 404 }),
    () => {
      throw Error("offline");
    },
    () => Response.json(release),
  ]) {
    const { service } = await fixture(t, {
      version: "2.0.0",
      fetch: (async () => reply()) as typeof fetch,
    });
    const status = await service.check();
    assert.ok(["idle", "error"].includes(status.phase));
    assert.equal(status.release, undefined);
  }
  const host = await fixture(t, {
    canCheck: false,
    fetch: (async () => {
      assert.fail("must not contact a feed");
    }) as typeof fetch,
  });
  assert.equal((await host.service.check()).phase, "idle");
  const invalid = await fixture(t, {
    fetch: (async () =>
      Response.json({
        ...release,
        url: "https://evil.test/zip",
      })) as typeof fetch,
  });
  assert.equal((await invalid.service.check()).phase, "error");
  assert.equal(invalid.service.snapshot().release, undefined);
});

test("checks and downloads are separate; locally signed installations never prepare a public update", async (t) => {
  let stages = 0;
  const f = await fixture(t, {
    installer: {
      async stage() {
        stages++;
      },
      install() {
        assert.fail("no restart was requested");
      },
    },
  });
  await f.service.preferences({ autoCheck: true, autoDownload: false });
  assert.equal((await f.service.check()).phase, "available");
  assert.deepEqual(f.requests, [UPDATE_FEED]);
  assert.equal(stages, 0);
  const local = await fixture(t);
  assert.equal((await local.service.check()).phase, "available");
  assert.equal(local.requests.length, 1);
  await assert.rejects(local.service.download());
});

test("a verified download reports progress and reaches Ready only after native signature staging", async (t) => {
  let staged = false,
    installed = false;
  const f = await fixture(t, {
    installer: {
      async stage(path, info) {
        assert.equal(f.service.snapshot().phase, "verifying");
        assert.deepEqual(await readFile(path), zip);
        assert.deepEqual(info, release);
        staged = true;
      },
      install() {
        assert.ok(staged);
        installed = true;
      },
    },
  });
  await f.service.preferences({ autoCheck: true, autoDownload: true });
  assert.equal((await f.service.check()).phase, "ready");
  assert.ok(f.states.some((s) => s.progress?.percent === 100));
  assert.equal(installed, false);
  assert.deepEqual(f.requests, [UPDATE_FEED, UPDATE_ORIGIN + release.url]);
  f.service.install();
  assert.equal(installed, true);
  assert.equal(f.service.snapshot().phase, "restarting");
});

test("truncated, corrupt or wrong-size ZIPs never reach the native installer; a retry can recover", async (t) => {
  for (const body of [
    zip.subarray(0, 4),
    Buffer.alloc(zip.length),
    Buffer.alloc(zip.length + 1),
  ]) {
    let bad = true,
      stages = 0;
    const { service, runtime } = await fixture(t, {
      fetch: (async (input) =>
        String(input) === UPDATE_FEED
          ? Response.json(release)
          : new Response(bad ? body : zip)) as typeof fetch,
      installer: {
        async stage() {
          stages++;
        },
        install() {
          assert.fail("no install");
        },
      },
    });
    await service.preferences({ autoCheck: true, autoDownload: true });
    assert.equal((await service.check()).phase, "error");
    assert.equal(stages, 0);
    assert.deepEqual(await readdir(join(runtime, "app-update-cache")), []);
    bad = false;
    assert.equal((await service.download()).phase, "ready");
    assert.equal(stages, 1);
  }
});

test("signature or staging failures preserve the current installation and remove the rejected cache", async (t) => {
  let installed = false;
  const { service, runtime } = await fixture(t, {
    installer: {
      async stage() {
        throw Error("signature rejected");
      },
      install() {
        installed = true;
      },
    },
  });
  await service.preferences({ autoCheck: true, autoDownload: true });
  assert.equal((await service.check()).phase, "error");
  assert.equal(installed, false);
  assert.equal(
    (await readdir(join(runtime, "app-update-cache"))).filter((p) =>
      p.endsWith(".zip"),
    ).length,
    0,
  );
  assert.throws(() => service.install());
});

test("cancelling a partial download retains the available version without staging or leaving partial data", async (t) => {
  let started!: () => void;
  const pulling = new Promise<void>((r) => (started = r));
  const { service, runtime } = await fixture(t, {
    fetch: (async (input, init) => {
      if (String(input) === UPDATE_FEED) return Response.json(release);
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(zip.subarray(0, 4));
            started();
            init!.signal!.addEventListener(
              "abort",
              () => controller.error(new DOMException("Aborted", "AbortError")),
              { once: true },
            );
          },
        }),
      );
    }) as typeof fetch,
    installer: {
      async stage() {
        assert.fail("cancelled downloads cannot stage");
      },
      install() {},
    },
  });
  await service.preferences({ autoCheck: true, autoDownload: false });
  await service.check();
  const download = service.download();
  await pulling;
  service.cancel();
  assert.equal((await download).phase, "available");
  assert.deepEqual(await readdir(join(runtime, "app-update-cache")), []);
});

test("overlapping checks share one transfer and changing preferences during a check is preserved on disk", async (t) => {
  let reply!: (r: Response) => void;
  const pending = new Promise<Response>((r) => (reply = r));
  let checks = 0;
  const f = await fixture(t, {
    fetch: (async () => {
      checks++;
      return pending;
    }) as typeof fetch,
  });
  const first = f.service.check(),
    second = f.service.check();
  assert.equal(first, second);
  await f.service.preferences({ autoCheck: false, autoDownload: false });
  reply(Response.json(release));
  assert.equal((await first).phase, "available");
  assert.equal(checks, 1);
  const saved = JSON.parse(
    await readFile(join(f.runtime, "app-updates.json"), "utf8"),
  );
  assert.equal(saved.autoCheck, false);
  assert.equal(saved.autoDownload, false);
  assert.ok(saved.lastChecked);
});

test("relaunch rechecks a cached ZIP and obtains fresh native signature acceptance", async (t) => {
  let stages = 0;
  const installer = {
    async stage() {
      stages++;
    },
    install() {},
  };
  const f = await fixture(t, { installer });
  await f.service.preferences({ autoCheck: true, autoDownload: true });
  await f.service.check();
  f.service.dispose();
  const next = await fixture(t, { runtime: f.runtime, installer });
  assert.equal((await next.service.check()).phase, "ready");
  assert.equal(stages, 2);
  assert.deepEqual(next.requests, [UPDATE_FEED]);
});

test("restart never installs or stops work after cancellation, failed saving, failed storage flush or an unready installer", async () => {
  for (const failure of ["cancel", "checkpoint", "flush", "not-ready"]) {
    let installed = false,
      stopped = false;
    const action = restartForUpdate({
      assertReady() {
        if (failure === "not-ready") throw Error("not ready");
      },
      async confirm() {
        return failure !== "cancel";
      },
      checkpoint() {
        if (failure === "checkpoint") throw Error("disk is full");
      },
      async flush() {
        if (failure === "flush") throw Error("browser storage unavailable");
      },
      stopWork() {
        stopped = true;
      },
      install() {
        installed = true;
      },
    });
    if (failure === "cancel") assert.equal(await action, false);
    else await assert.rejects(action);
    assert.equal(installed, false);
    assert.equal(stopped, false);
  }
});

test("the update checkpoint restores tab identities, focused workspace/window, pinned windows and layout after disk relaunch", async (t) => {
  const runtime = await mkdtemp(join(tmpdir(), "ono-update-restore-"));
  t.after(() => rm(runtime, { recursive: true, force: true }));
  for (const navigationMode of ["workspace", "sidebar", "canvas", "handsFree"])
    for (const layoutMode of ["full", "half"]) {
      const session = new WorkspaceSession(
        join(runtime, navigationMode + layoutMode),
      );
      const window = (id: string, workspaceId: string) => ({
        id,
        workspaceId,
        kind: "web",
        url: "https://example.com/" + id,
        title: id,
        pinned: id === "mail",
        preferredWidth: 0.8,
      });
      const state = validateSaved({
        version: 4,
        theme: "eink",
        onboarding: "completed",
        navigationMode,
        sidebarWidth: 280,
        expandedWorkspaceIds: ["hq", "work"],
        activeWorkspaceId: "work",
        workspaces: [
          {
            id: "hq",
            title: "Home",
            icon: "home",
            layoutMode: "half",
            focusIndex: 0,
            windows: [window("home", "hq")],
          },
          {
            id: "work",
            title: "Work",
            icon: "home",
            layoutMode,
            focusIndex: 1,
            splitAnchorId: "calendar",
            windows: [window("mail", "work"), window("calendar", "work")],
          },
        ],
      });
      let flushed = false,
        installed = false;
      await restartForUpdate({
        assertReady() {},
        async confirm() {
          return true;
        },
        checkpoint() {
          session.save(state, session.load().revision);
        },
        async flush() {
          flushed = true;
        },
        stopWork() {
          assert.ok(flushed);
        },
        install() {
          assert.ok(flushed);
          installed = true;
        },
      });
      assert.ok(installed);
      assert.deepEqual(
        new WorkspaceSession(join(runtime, navigationMode + layoutMode)).load()
          .state,
        state,
      );
    }
});
test("real HTTP redirects and interrupted responses cannot reach installation; retry completes a verified transfer", async (t) => {
  let mode = "redirect",
    redirected = 0,
    staged = 0;
  const server = createServer((request, response) => {
    if (request.url === "/downloads/mac/update.json") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(release));
    } else if (request.url === "/unexpected") {
      redirected++;
      response.end(zip);
    } else if (mode === "redirect") {
      response.writeHead(302, { location: "/unexpected" });
      response.end();
    } else {
      response.writeHead(200, { "content-length": release.bytes });
      if (mode === "interrupted") {
        response.write(zip.subarray(0, 4));
        setImmediate(() => response.destroy());
      } else response.end(zip);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address() as { port: number };
  const f = await fixture(t, {
    fetch: ((input, init) => {
      assert.ok(String(input).startsWith(UPDATE_ORIGIN + "/"));
      return fetch(
        `http://127.0.0.1:${address.port}${new URL(String(input)).pathname}`,
        init,
      );
    }) as typeof fetch,
    installer: {
      async stage(file) {
        assert.deepEqual(await readFile(file), zip);
        staged++;
      },
      install() {
        assert.fail("no restart was requested");
      },
    },
  });
  await f.service.preferences({ autoCheck: true, autoDownload: true });
  assert.equal((await f.service.check()).phase, "error");
  assert.equal(redirected, 0);
  mode = "interrupted";
  assert.equal((await f.service.check()).phase, "error");
  assert.equal(staged, 0);
  mode = "valid";
  assert.equal((await f.service.check()).phase, "ready");
  assert.equal(staged, 1);
});
test("new eligible installs automatically check and prepare once, without restarting", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let staged = 0;
  const installer = {
    async stage() {
      staged++;
    },
    install() {
      assert.fail("automatic downloads must never force a restart");
    },
  };
  const f = await fixture(t, { installer });
  assert.deepEqual(f.service.snapshot().preferences, {
    autoCheck: true,
    autoDownload: true,
  });
  f.service.start();
  t.mock.timers.tick(9999);
  assert.deepEqual(f.requests, []);
  t.mock.timers.tick(1);
  assert.deepEqual(f.requests, [UPDATE_FEED]);
  assert.equal((await f.service.check()).phase, "ready");
  assert.deepEqual(f.requests, [UPDATE_FEED, UPDATE_ORIGIN + release.url]);
  assert.equal(staged, 1);
});

test("saved opt-outs and unreadable preferences override automatic defaults on eligible installs", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const installer = {
    async stage() {
      assert.fail("downloads are disabled");
    },
    install() {
      assert.fail("unexpected restart");
    },
  };
  const f = await fixture(t, { installer });
  const runtime = f.runtime;
  await f.service.preferences({ autoCheck: true, autoDownload: false });
  const checksOnly = await fixture(t, { runtime, installer });
  assert.equal((await checksOnly.service.check()).phase, "available");
  assert.deepEqual(checksOnly.requests, [UPDATE_FEED]);
  await checksOnly.service.preferences({
    autoCheck: false,
    autoDownload: true,
  });
  for (const damaged of [false, true]) {
    if (damaged) await writeFile(join(runtime, "app-updates.json"), "corrupt");
    const paused = await fixture(t, { runtime, installer });
    assert.deepEqual(paused.service.snapshot().preferences, {
      autoCheck: false,
      autoDownload: false,
    });
    paused.service.start();
    t.mock.timers.tick(5 * 60 * 60 * 1000);
    assert.deepEqual(paused.requests, []);
    if (damaged)
      assert.match(paused.service.snapshot().message!, /could not be read/);
    assert.equal((await paused.service.check()).phase, "available");
    assert.deepEqual(paused.requests, [UPDATE_FEED]);
  }
});

test("manual-only builds start paused and honour changes to check preferences", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const f = await fixture(t);
  f.service.start();
  t.mock.timers.tick(4 * 60 * 60 * 1000);
  assert.equal(f.requests.length, 0);
  await f.service.preferences({ autoCheck: true, autoDownload: false });
  f.service.start();
  t.mock.timers.tick(9999);
  assert.equal(f.requests.length, 0);
  t.mock.timers.tick(1);
  await f.service.check(); // Joins the check that the real startup timer began.
  assert.equal(f.requests.length, 1);
  await f.service.preferences({ autoCheck: false, autoDownload: false });
  t.mock.timers.tick(4 * 60 * 60 * 1000);
  assert.equal(f.requests.length, 1);
});

test("pre-alpha defaults cannot opt a profile in and disabling checks clears automatic downloads", async (t) => {
  const { runtime } = await fixture(t);
  await writeFile(
    join(runtime, "app-updates.json"),
    JSON.stringify({ schema: 1, autoCheck: true, autoDownload: true }),
  );
  const { service } = await fixture(t, { runtime });
  assert.deepEqual(service.snapshot().preferences, {
    autoCheck: false,
    autoDownload: false,
  });
  await service.preferences({ autoCheck: true, autoDownload: true });
  await service.preferences({ autoCheck: false, autoDownload: true });
  assert.deepEqual(
    (await fixture(t, { runtime })).service.snapshot().preferences,
    { autoCheck: false, autoDownload: false },
  );
});
test("Squirrel may only prepare a writable app in a writable Applications directory", async (t) => {
  const home = await realpath((await fixture(t)).runtime);
  const apps = join(home, "Applications"),
    app = join(apps, "ONO.app"),
    exe = join(app, "Contents/MacOS/ONO");
  await mkdir(app, { recursive: true });
  assert.ok(writableInstallation(exe, home));
  assert.ok(writableInstallation(exe, join(home, "other"), apps));
  assert.equal(writableInstallation(exe, join(home, "other")), false);
  await symlink(app, join(apps, "Linked.app"));
  assert.equal(
    writableInstallation(join(apps, "Linked.app/Contents/MacOS/ONO"), home),
    false,
  );
  if (process.getuid?.() !== 0)
    for (const dir of [app, apps]) {
      await chmod(dir, 0o500);
      try {
        assert.equal(writableInstallation(exe, home), false);
      } finally {
        await chmod(dir, 0o700);
      }
    }
});
