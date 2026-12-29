import { ArtifactJournal } from "../src/main/artifact-journal";
import { defaultOperations, renderBanner } from "../src/main/banner";
import { ProviderSettings } from "../src/main/provider-settings";
import type { PiRunner } from "../src/main/pi-protocol";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  existsSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { WorkspaceSession } from "../src/main/workspace-session";
import { WorkspaceManager } from "../src/main/workspace-manager";
import { ContentFolders, digest } from "../src/main/content-folders";
import { AgentRuntime } from "../src/main/agent";
import { validateSaved, serializeState } from "../src/shared/persistence";
import {
  changeWorkspaces,
  liveState,
  type WorkspaceChange,
} from "../src/shared/workspace-management";
import { NO_PERMISSIONS } from "../src/shared/agent-permissions";

const descriptor = (ids = ["a", "b", "c"]) =>
  validateSaved({
    version: 2,
    theme: "neutral",
    activeWorkspaceId: ids[0],
    workspaces: ids.map((id) => ({
      id,
      title: `Workspace ${id}`,
      icon: "home",
      layoutMode: "half",
      focusIndex: 0,
      windows: [
        {
          id: `${id}-page`,
          workspaceId: id,
          kind: "web",
          url: "http://local/article",
          title: "Local article",
          pinned: true,
        },
      ],
    })),
  });
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  return {
    promise: new Promise<T>((r) => (resolve = r)),
    resolve: (v: T) => resolve(v),
  };
};
async function until(check: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("Condition timed out");
}
async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "smeidaios-workspaces-")),
    internal = join(root, "runtime");
  const session = new WorkspaceSession(internal);
  let state = descriptor();
  session.save(state, session.load().revision);
  const own = (id: string) => session.ids().has(id);
  const folders = new ContentFolders(internal, join(root, "content"), own);
  for (const id of session.ids()) folders.ensure(id);
  const bytes = await sharp({
    create: { width: 800, height: 400, channels: 3, background: "#556677" },
  })
    .png()
    .toBuffer();
  const page = {
    workspaceId: "a",
    windowId: "a-page",
    navigationId: "nav",
    title: "Local article",
    url: "http://local/article",
    text: "Captured source",
    images: [
      {
        id: "hero",
        url: "http://local/hero.png",
        alt: "Hero",
        width: 800,
        height: 400,
      },
    ],
  };
  const hooks: { run: PiRunner } = { run: async () => {} };
  t.mock.method(
    ProviderSettings.prototype,
    "status",
    function (this: ProviderSettings) {
      return { ...this.selection(), secureStorage: false };
    },
  );
  const events: any[] = [];
  const agent = new AgentRuntime(
    internal,
    folders,
    own,
    (e) => events.push(structuredClone(e)),
    (r, s, on) => hooks.run(r, s, on),
    undefined,
    {
      projectInstructions: (id) =>
        session.load().state?.workspaces.find((w) => w.id === id)?.instructions,
    },
  );
  agent.selectProvider("anthropic", "claude-sonnet-5");
  agent.saveKey("workspace-fixture-session-key", true, "anthropic");
  const manager = new WorkspaceManager(session, agent, folders, () => {});
  t.after(() => {
    agent.cancelAll();
    rmSync(root, { recursive: true, force: true });
  });
  const save = () =>
    session.save(serializeState(state), session.load().revision);
  const apply = (change: WorkspaceChange) => {
    const result = manager.apply(change, state, session.load().revision);
    state = changeWorkspaces(
      state,
      change,
      "moved" in result ? result.moved : undefined,
    );
    return result;
  };
  const deletion = (workspaceId = "a"): WorkspaceChange => ({
    action: "delete",
    workspaceId,
    confirmationId: manager.prepareDelete(workspaceId, session.load().revision)
      .confirmationId,
  });
  const addRevision = async (thread: ReturnType<typeof agent.get>) => {
    const prior = thread.artifactId
      ? agent.artifact("a", thread.artifactId)
      : {
          version: 1,
          id: `artifact-${thread.id}`,
          workspaceId: "a",
          source: {
            sha256: digest(bytes),
            format: "png",
            kind: "bundled-sample",
            title: "Local article",
          },
          revisions: [],
        };
    const { png } = await renderBanner(bytes, defaultOperations);
    new ArtifactJournal(internal, folders).commit({
      manifest: prior,
      threadId: thread.id,
      runId: `run-${prior.revisions.length}`,
      token: folders.info("a")!.token,
      source: bytes,
      png,
      op: defaultOperations,
      alive: () => {},
      attach: (id) => {
        thread.artifactId = id;
      },
    });
    thread.state = "done";
    writeFileSync(
      join(internal, "threads", thread.id + ".json"),
      JSON.stringify(thread),
    );
  };
  const banner = async () => {
    const { threadId } = agent.createThread("a");
    const thread = agent.get("a", threadId);
    thread.source = page;
    await addRevision(thread);
    state.workspaces[0].windows.push(
      {
        id: "agent-window",
        workspaceId: "a",
        kind: "thread",
        refId: threadId,
        title: "Banner agent",
        pinned: true,
        url: "",
      },
      {
        id: "banner-window",
        workspaceId: "a",
        kind: "artifact",
        refId: thread.artifactId,
        title: "Banner",
        pinned: true,
        url: "",
      },
    );
    save();
    return thread;
  };
  return {
    root,
    internal,
    session,
    folders,
    agent,
    manager,
    hooks,
    events,
    page,
    bytes,
    get state() {
      return state;
    },
    save,
    apply,
    deletion,
    banner,
    addRevision,
  };
}

test("deletion cancels Pi work, preserves exports and other workspaces, rejects stale saves and never resurrects after restart", async (t) => {
  const f = await fixture(t),
    thread = await f.banner(),
    grant = f.folders.info("a")!;
  const exportNames = readdirSync(grant.path),
    oldState = structuredClone(f.state),
    oldRevision = f.session.load().revision;
  const wait = deferred<{ bytes: Buffer; mime: string }>();
  let signal: AbortSignal | undefined;
  f.hooks.run = async (_r, s) => {
    signal = s;
    await wait.promise;
  };
  const run = await f.agent.start({
    workspaceId: "a",
    threadId: f.agent.createThread("a").threadId,
    text: "Wait for my next request",
  });
  await until(() => !!signal);
  f.apply(f.deletion());
  assert.equal(signal!.aborted, true);
  assert.deepEqual(
    f.state.workspaces.map((w) => w.id),
    ["b", "c"],
  );
  assert.equal(f.state.activeWorkspaceId, "b");
  assert.throws(() => f.agent.get("a", thread.id), /Unknown project/);
  assert.throws(() => f.agent.createThread("a"), /Unknown project/);
  assert.throws(
    () => f.session.save(oldState, oldRevision),
    /Workspaces changed/,
  );
  assert.throws(
    () => f.session.save(oldState, f.session.load().revision),
    /deleted workspace/,
  );
  assert.deepEqual(readdirSync(grant.path), exportNames);
  assert.equal(
    existsSync(join(f.internal, "threads", thread.id + ".json")),
    false,
  );
  assert.equal(
    existsSync(join(f.internal, "artifacts", thread.artifactId!)),
    false,
  );
  const count = f.events.length;
  wait.resolve({ bytes: f.bytes, mime: "image/png" });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.events.length, count);
  assert.equal(
    existsSync(join(f.internal, "threads", run.threadId + ".json")),
    false,
  );
  assert.deepEqual([...new WorkspaceSession(f.internal).ids()], ["b", "c"]);
  assert.equal(
    JSON.parse(readFileSync(join(f.internal, "folders.json"), "utf8")).roots.a,
    undefined,
  );
  f.folders.attach("b", grant.path); // Deleted grant no longer reserves the preserved folder.
});

test("delete confirmation is scoped, single-use and required; the final workspace remains", async (t) => {
  const f = await fixture(t),
    before = readFileSync(join(f.internal, "workspaces-v1.json"));
  const pending = f.deletion();
  assert.deepEqual(
    readFileSync(join(f.internal, "workspaces-v1.json")),
    before,
  );
  assert.throws(
    () => f.apply({ ...pending, workspaceId: "b" }),
    /confirmation/,
  );
  assert.throws(() => f.apply(pending), /confirmation/);
  f.apply(f.deletion("a"));
  f.apply(f.deletion("b"));
  assert.throws(() => f.deletion("c"), /last project/);
  assert.deepEqual([...f.session.ids()], ["c"]);
});

test("save failure rolls back deleted records and grants, with active work already stopped", async (t) => {
  const f = await fixture(t),
    thread = await f.banner(),
    original = f.agent.preview("a", thread.artifactId!);
  const grant = f.folders.info("a");
  mkdirSync(join(f.internal, "workspaces-v1.json.tmp"));
  assert.throws(() => f.apply(f.deletion()));
  assert.equal(f.agent.preview("a", thread.artifactId!), original);
  assert.equal(f.session.ids().has("a"), true);
  assert.deepEqual(f.folders.info("a"), grant);
  assert.equal(existsSync(join(f.internal, "workspace-transaction")), false);
});

test("idle thread move copies every image revision, keeps source copies and destination access, clears executable context and survives restart", async (t) => {
  const f = await fixture(t),
    thread = await f.banner();
  await f.addRevision(thread);
  f.agent.setPermissions(
    "b",
    NO_PERMISSIONS,
    f.agent.permissions("b").revision,
  );
  const permissions = f.agent.permissions("b"),
    old = f.agent.artifact("a", thread.artifactId!),
    oldPreview = f.agent.preview("a", old.id);
  const eventCount = f.events.length;
  const result = f.apply({
    action: "move",
    workspaceId: "a",
    windowId: "agent-window",
    destinationId: "b",
  });
  assert.ok("moved" in result);
  const moved = result.moved!,
    next = f.agent.get("b", moved.refId!);
  assert.notEqual(next.id, thread.id);
  assert.equal(next.source, null);
  assert.equal(next.sourceFile, undefined);
  assert.equal(next.runId, undefined);
  assert.deepEqual(next.messages, thread.messages);
  assert.equal(next.movedFrom?.sourceTitle, "Local article");
  assert.notEqual(next.artifactId, old.id);
  const a = f.agent.artifact("b", next.artifactId!);
  assert.equal(a.revisions.length, 2);
  assert.ok(
    a.revisions.every(
      (r: any) => !r.exported && !old.revisions.some((p: any) => p.id === r.id),
    ),
  );
  assert.equal(f.agent.preview("b", a.id), oldPreview);
  assert.equal(f.agent.preview("a", old.id), oldPreview);
  assert.deepEqual(f.agent.permissions("b"), permissions);
  assert.equal(f.events.length, eventCount);
  assert.equal(f.state.activeWorkspaceId, "a");
  assert.deepEqual(readdirSync(f.folders.info("b")!.path), []);
  const restored = new AgentRuntime(
    f.internal,
    f.folders,
    (id) => f.session.ids().has(id),
    () => assert.fail("No replay"),
  );
  assert.equal(restored.get("b", next.id).artifactId, a.id);
  assert.equal(restored.preview("b", a.id), oldPreview);
});

test("failed move leaves source graph and both workspace tracks intact", async (t) => {
  const f = await fixture(t),
    thread = await f.banner();
  const old = readFileSync(join(f.internal, "workspaces-v1.json")),
    threads = readdirSync(join(f.internal, "threads")),
    artifacts = readdirSync(join(f.internal, "artifacts"));
  mkdirSync(join(f.internal, "workspaces-v1.json.tmp"));
  assert.throws(() =>
    f.apply({
      action: "move",
      workspaceId: "a",
      windowId: "agent-window",
      destinationId: "b",
    }),
  );
  assert.deepEqual(readFileSync(join(f.internal, "workspaces-v1.json")), old);
  assert.deepEqual(readdirSync(join(f.internal, "threads")), threads);
  assert.deepEqual(readdirSync(join(f.internal, "artifacts")), artifacts);
  assert.equal(f.agent.get("a", thread.id).workspaceId, "a");
});

test("forged references, foreign targets, folder-bound windows and routine ownership changes are rejected", async (t) => {
  const f = await fixture(t);
  assert.throws(
    () =>
      f.apply({
        action: "move",
        workspaceId: "a",
        windowId: "b-page",
        destinationId: "b",
      }),
    /no longer exists/,
  );
  assert.throws(
    () =>
      f.apply({
        action: "move",
        workspaceId: "a",
        windowId: "a-page",
        destinationId: "unknown",
      }),
    /Invalid destination/,
  );
  const fake = structuredClone(f.state);
  fake.workspaces[0].windows[0].kind = "thread";
  fake.workspaces[0].windows[0].refId = "forged";
  assert.throws(
    () =>
      f.manager.apply(
        {
          action: "move",
          workspaceId: "a",
          windowId: "a-page",
          destinationId: "b",
        },
        fake,
        f.session.load().revision,
      ),
    /Thread does not belong/,
  );
  fake.workspaces[0].windows[0].kind = "files";
  assert.throws(
    () =>
      f.manager.apply(
        {
          action: "move",
          workspaceId: "a",
          windowId: "a-page",
          destinationId: "b",
        },
        fake,
        f.session.load().revision,
      ),
    /stays in its project/,
  );
  const rawMove = changeWorkspaces(
    f.state,
    {
      action: "move",
      workspaceId: "a",
      windowId: "a-page",
      destinationId: "b",
    },
    { ...f.state.workspaces[0].windows[0], workspaceId: "b" },
  );
  assert.throws(
    () => f.session.save(serializeState(rawMove), f.session.load().revision),
    /Use Move/,
  );
  const rawDelete = {
    ...f.state,
    workspaces: f.state.workspaces.slice(1),
    activeWorkspaceId: "b",
  };
  assert.throws(
    () => f.session.save(rawDelete, f.session.load().revision),
    /Use Delete/,
  );
  assert.throws(
    () =>
      liveState({
        ...fake,
        workspaces: [
          {
            ...fake.workspaces[0],
            windows: [{ ...fake.workspaces[0].windows[0], workspaceId: "b" }],
          },
        ],
      }),
    /Invalid saved tab/,
  );
});

test("missing PNG and original source keep metadata and earlier revisions readable; explicit matching export restoration preserves damaged bytes", async (t) => {
  const f = await fixture(t),
    thread = await f.banner();
  await f.addRevision(thread);
  const a = f.agent.artifact("a", thread.artifactId!),
    dir = join(f.internal, "artifacts", a.id),
    r = a.revisions.at(-1);
  const originalPreview = f.agent.preview("a", a.id);
  unlinkSync(join(dir, r.id + ".png"));
  unlinkSync(join(dir, "source.bin"));
  const view = f.agent.artifactView("a", a.id);
  assert.equal(view.revisions.length, 2);
  assert.match(view.previewError, /unavailable/);
  assert.match(view.beforeError, /unavailable/);
  assert.ok(f.agent.artifactView("a", a.id, a.revisions[0].id).preview);
  assert.equal(
    f.agent.restoreArtifactPNG("a", a.id, r.id).preview,
    originalPreview,
  );
  writeFileSync(join(dir, r.id + ".png"), "damaged image");
  f.agent.restoreArtifactPNG("a", a.id, r.id);
  const backup = readdirSync(dir).find((n) =>
    n.startsWith(r.id + ".png.damaged-"),
  )!;
  assert.equal(readFileSync(join(dir, backup), "utf8"), "damaged image");
  assert.equal(existsSync(join(dir, "source.bin")), false);
  writeFileSync(
    join(f.folders.info("a")!.path, r.filename),
    "unrelated user file",
  );
  assert.throws(
    () => f.agent.restoreArtifactPNG("a", a.id, r.id),
    /does not match/,
  );
  assert.equal(f.agent.preview("a", a.id), originalPreview);
  assert.throws(() => f.agent.restoreArtifactPNG("b", a.id, r.id), /ownership/);
});

test("damaged sessions preserve originals, expose valid workspaces, and recover only after an exact backup", async (t) => {
  const f = await fixture(t),
    path = join(f.internal, "workspaces-v1.json");
  const raw = descriptor();
  (raw.workspaces[1] as any).windows[0].workspaceId = "a";
  writeFileSync(path, JSON.stringify(raw));
  let session = new WorkspaceSession(f.internal);
  assert.deepEqual([...session.ids()], ["a", "c"]);
  assert.ok(session.load().warning);
  const original = readFileSync(path);
  assert.throws(
    () => session.save(descriptor(), session.load().revision),
    /needs recovery/,
  );
  assert.deepEqual(readFileSync(path), original);
  const recovered = session.recover(session.load().revision);
  assert.deepEqual(
    readFileSync(join(f.internal, recovered.backupName)),
    original,
  );
  assert.equal(session.load().warning, undefined);
  assert.deepEqual([...new WorkspaceSession(f.internal).ids()], ["a", "c"]);
  for (const content of ["{broken json"]) {
    writeFileSync(path, content);
    session = new WorkspaceSession(f.internal);
    assert.equal(session.load().state, null);
    assert.ok(session.load().warning);
    const result = session.recover(session.load().revision);
    assert.equal(
      readFileSync(join(f.internal, result.backupName), "utf8"),
      content,
    );
    assert.equal(result.state!.workspaces.length, 1);
    assert.notEqual(result.state!.workspaces[0].id, "hq");
  }
});

test("failed session recovery preserves the original and remains read-only", async (t) => {
  const f = await fixture(t),
    path = join(f.internal, "workspaces-v1.json");
  writeFileSync(path, "{original damaged session");
  const session = new WorkspaceSession(f.internal);
  mkdirSync(path + ".tmp");
  assert.throws(() => session.recover(session.load().revision));
  assert.equal(readFileSync(path, "utf8"), "{original damaged session");
  assert.ok(session.load().warning);
  assert.ok(
    readdirSync(f.internal).some((n) => n.startsWith("workspaces-backup-")),
  );
});

test("restart rolls back a staged move before the session commit and completes cleanup after it", async (t) => {
  const f = await fixture(t),
    tx = join(f.internal, "workspace-transaction"),
    path = join(f.internal, "workspaces-v1.json");
  for (const committed of [false, true]) {
    mkdirSync(join(tx, "old"), { recursive: true });
    writeFileSync(
      join(f.internal, "threads", "source.json"),
      "original source",
    );
    renameSync(
      join(f.internal, "threads", "source.json"),
      join(tx, "old", "0"),
    );
    writeFileSync(join(f.internal, "threads", "copy.json"), "copied content");
    writeFileSync(
      join(tx, "journal.json"),
      JSON.stringify({
        version: 1,
        revision: "commit-marker",
        entries: [
          { path: "threads/source.json", existed: true },
          { path: "threads/copy.json", existed: false },
        ],
      }),
    );
    if (committed) {
      const value = JSON.parse(readFileSync(path, "utf8"));
      value.workspaceMutation.revision = "commit-marker";
      writeFileSync(path, JSON.stringify(value));
    }
    const session = new WorkspaceSession(f.internal);
    assert.equal(session.load().warning, undefined);
    assert.equal(
      existsSync(join(f.internal, "threads", "source.json")),
      !committed,
    );
    assert.equal(
      existsSync(join(f.internal, "threads", "copy.json")),
      committed,
    );
    assert.equal(existsSync(tx), false);
  }
});

test("unknown transaction journal is preserved and cannot be reset through session recovery", async (t) => {
  const f = await fixture(t),
    tx = join(f.internal, "workspace-transaction");
  mkdirSync(tx);
  const raw = JSON.stringify({ version: 900, entries: [] });
  writeFileSync(join(tx, "journal.json"), raw);
  const session = new WorkspaceSession(f.internal);
  assert.equal(session.recovery()?.recoverable, false);
  assert.throws(
    () => session.save(f.state, session.load().revision),
    /needs storage recovery/,
  );
  assert.throws(() => session.recover(session.load().revision), /Review/);
  assert.equal(readFileSync(join(tx, "journal.json"), "utf8"), raw);
});

test("moving an unpinned browser restores it with its destination ownership protected", async (t) => {
  const f = await fixture(t);
  f.state.workspaces[0].windows[0].pinned = false;
  f.save();
  const old = structuredClone(f.state);
  f.apply({
    action: "move",
    workspaceId: "a",
    windowId: "a-page",
    destinationId: "b",
  });
  old.workspaces[0].windows[0].pinned = true;
  assert.throws(
    () => f.session.save(serializeState(old), f.session.load().revision),
    /Use Move/,
  );
  const restarted = new WorkspaceSession(f.internal);
  assert.throws(
    () => restarted.save(serializeState(old), restarted.load().revision),
    /Use Move/,
  );
  assert.equal(
    restarted
      .load()
      .state!.workspaces.some(
        (w) =>
          w.id === "b" && w.windows.some((x) => x.id === "a-page" && !x.pinned),
      ),
    true,
  );
});

test("failure to save a cancellation still aborts work and allows later deletion and quit without a retained run", async (t) => {
  const f = await fixture(t),
    wait = deferred<{ bytes: Buffer; mime: string }>();
  let signal: AbortSignal | undefined;
  f.hooks.run = async (_r, s) => {
    signal = s;
    await wait.promise;
  };
  const run = await f.agent.start({
    workspaceId: "a",
    threadId: f.agent.createThread("a").threadId,
    text: "Wait for my next request",
  });
  await until(() => !!signal);
  // Make the conversation directory unavailable independent of how each
  // atomic write names its temporary file.
  const threads = join(f.internal, "threads");
  const staging = threads + "-offline";
  renameSync(threads, staging);
  assert.throws(() => f.apply(f.deletion()));
  assert.equal(signal!.aborted, true);
  assert.equal(f.session.ids().has("a"), true);
  renameSync(staging, threads);
  f.apply(f.deletion());
  assert.doesNotThrow(() => f.agent.cancelAll());
  wait.resolve({ bytes: f.bytes, mime: "image/png" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    existsSync(join(f.internal, "threads", run.threadId + ".json")),
    false,
  );
});

test("unreadable conversation stays preserved while valid threads load; restoring a supported record permits explicit retry without replay", async (t) => {
  const f = await fixture(t),
    broken = f.agent.createThread("a"),
    good = f.agent.createThread("b");
  const file = join(f.internal, "threads", broken.threadId + ".json"),
    original = readFileSync(file),
    future = JSON.stringify({
      ...JSON.parse(original.toString()),
      version: 900,
    });
  writeFileSync(file, future);
  const agent = new AgentRuntime(
    f.internal,
    f.folders,
    (id) => f.session.ids().has(id),
    () => assert.fail("No replay"),
  );
  assert.equal(agent.get("b", good.threadId).state, "idle");
  assert.throws(
    () => agent.get("a", broken.threadId),
    /original file is preserved/,
  );
  assert.equal(readFileSync(file, "utf8"), future);
  writeFileSync(file, original);
  assert.equal(agent.get("a", broken.threadId).state, "idle");
  assert.deepEqual(readFileSync(file), original);
});

test("deleting a workspace with attachments succeeds when its content folder is missing", async (t) => {
  const f = await fixture(t);
  const folder = f.folders.info("a")!.path;
  const attachments = join(f.internal, "attachments", "a");
  const otherAttachments = join(f.internal, "attachments", "b");
  mkdirSync(attachments, { recursive: true });
  mkdirSync(otherAttachments, { recursive: true });
  writeFileSync(join(attachments, "upload.bin"), "workspace attachment");
  writeFileSync(join(otherAttachments, "keep.bin"), "other workspace");
  rmSync(folder, { recursive: true });
  f.apply(f.deletion());
  assert.equal(
    existsSync(folder),
    false,
    "Deletion must not recreate a missing content folder",
  );
  assert.equal(existsSync(attachments), false);
  assert.equal(
    readFileSync(join(otherAttachments, "keep.bin"), "utf8"),
    "other workspace",
  );
  assert.deepEqual([...new WorkspaceSession(f.internal).ids()], ["b", "c"]);
  assert.equal(
    JSON.parse(readFileSync(join(f.internal, "folders.json"), "utf8")).roots.a,
    undefined,
  );
});

test("attachment cleanup rolls back on save failure and permits a fresh deletion retry", async (t) => {
  const f = await fixture(t);
  const attachments = join(f.internal, "attachments", "a");
  mkdirSync(attachments, { recursive: true });
  writeFileSync(join(attachments, "upload.bin"), "preserve until committed");
  const blocked = join(f.internal, "workspaces-v1.json.tmp");
  mkdirSync(blocked);
  assert.throws(() => f.apply(f.deletion()));
  assert.equal(
    readFileSync(join(attachments, "upload.bin"), "utf8"),
    "preserve until committed",
  );
  assert.equal(f.session.ids().has("a"), true);
  assert.equal(existsSync(join(f.internal, "workspace-transaction")), false);
  rmSync(blocked, { recursive: true });
  f.apply(f.deletion());
  assert.equal(existsSync(attachments), false);
  assert.equal(f.session.ids().has("a"), false);
});

test("project creation commits one selected root, scoped instructions and the session together", async (t) => {
  const { root, internal, manager, session, folders, agent } = await fixture(t);
  const path = join(root, "Trip");
  mkdirSync(path);
  writeFileSync(join(path, "notes.md"), "untouched");
  const rev = session.load().revision;
  const pick = manager.selectProjectFolder(path)!;
  assert.equal(session.ids().size, 3);
  assert.throws(() =>
    manager.createProject({ title: "Trip", folderToken: "unknown" }, rev),
  );
  const result = manager.createProject(
    {
      title: "  Copenhagen ",
      instructions: "Use DKK",
      folderToken: pick.token,
    },
    rev,
  );
  const id = result.state!.activeWorkspaceId;
  assert.equal(folders.ensure(id).owned, false);
  assert.equal(folders.info(id)?.path, pick.path);
  assert.equal(readFileSync(join(path, "notes.md"), "utf8"), "untouched");
  assert.equal(
    new WorkspaceSession(internal).load().state!.workspaces.at(-1)?.title,
    "Copenhagen",
  );
  assert.equal(
    new ContentFolders(internal, join(root, "content"), (id) =>
      session.ids().has(id),
    ).info(id)?.path,
    pick.path,
  );
  const context = (ws: string) =>
    agent.contextPreview(ws, agent.createThread(ws).threadId).payload.data;
  assert.equal(context(id).projectInstructions, "Use DKK");
  assert.equal(context("a").projectInstructions, undefined);
  assert.throws(() => manager.selectProjectFolder(path), /overlap/);
  assert.throws(() =>
    manager.createProject(
      { title: "Reuse", folderToken: pick.token },
      result.revision,
    ),
  );
  assert.equal(readdirSync(join(root, "content")).length, 3);
});

test("cancelled and replaced folder choices leave no project, default creation gets its own directory", async (t) => {
  const { root, manager, session, folders } = await fixture(t);
  const path = join(root, "Source");
  mkdirSync(path);
  const rev = session.load().revision;
  const create = (folderToken?: string) =>
    manager.createProject({ title: "Design", folderToken }, rev);
  const cancelled = manager.selectProjectFolder(path)!;
  manager.selectProjectFolder();
  assert.throws(() => create(cancelled.token));
  const changed = manager.selectProjectFolder(path)!;
  renameSync(path, path + "-old");
  mkdirSync(path);
  assert.throws(() => create(changed.token));
  assert.throws(() => manager.createProject({ title: " " }, rev));
  assert.throws(() =>
    manager.createProject(
      { title: "Test", instructions: "a".repeat(2001) },
      rev,
    ),
  );
  assert.equal(session.ids().size, 3);
  const id = create().state!.activeWorkspaceId;
  assert.equal(folders.info(id)?.owned, true);
  assert.equal(folders.info(id)?.path.split("/").pop(), "Design");
  assert.throws(() => create());
  assert.throws(
    () =>
      folders.addProject("failed", "Test", undefined, () => {
        throw Error("disk full");
      }),
    /disk full/,
  );
  assert.equal(existsSync(join(root, "content", "Test")), false);
});

test("the project file access choice commits with the folder, survives restart and stays local", async (t) => {
  const { agent, manager, session, internal } = await fixture(t);
  const revision = session.load().revision;
  const before = agent.permissions("a");
  assert.throws(() =>
    manager.createProject(
      { title: "Reject", files: "invalid" as never },
      revision,
    ),
  );
  assert.equal(session.ids().size, 3);
  const created = manager.createProject(
    { title: "Read only", files: "read" },
    revision,
  );
  const id = created.state!.activeWorkspaceId;
  assert.equal(agent.permissions(id).values.files, "read");
  assert.deepEqual(agent.permissions("a"), before);
  const { PermissionStore } = await import("../src/main/agent-permissions");
  const restored = new PermissionStore(internal, (ws) => session.ids().has(ws));
  assert.deepEqual(restored.get(id), agent.permissions(id));
});
