import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ArtifactJournal } from "../src/main/artifact-journal";
import { ContentFolders, digest } from "../src/main/content-folders";
import { defaultOperations } from "../src/main/banner";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "smeidaios-journal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const internal = join(root, "internal");
  const folders = new ContentFolders(
    internal,
    join(root, "content"),
    (id) => id === "hq",
  );
  const grant = folders.ensure("hq");
  const journal = new ArtifactJournal(internal, folders);
  const source = Buffer.from("immutable-source"),
    png = Buffer.from("completed-output");
  const dir = join(internal, "artifacts", "artifact-a");
  const pendingPath = join(dir, "pending.json"),
    manifestPath = join(dir, "manifest.json");
  const input = {
    manifest: {
      version: 1,
      id: "artifact-a",
      workspaceId: "hq",
      source: { sha256: digest(source), format: "png" },
      revisions: [],
    },
    threadId: "thread-a",
    runId: "run-a",
    token: grant.token,
    source,
    png,
    op: defaultOperations,
    alive: () => {},
    attach: () => {
      throw new Error("Conversation save interrupted");
    },
  };
  assert.throws(() => journal.commit(input), /history needs recovery/);
  const pending = JSON.parse(readFileSync(pendingPath, "utf8"));
  return {
    root,
    internal,
    folders,
    journal,
    dir,
    grant,
    pendingPath,
    manifestPath,
    pending,
    source,
    png,
    input,
  };
}

test("completed export recovers its conversation link exactly once, without another write", (t) => {
  const f = fixture(t);
  let links = 0,
    writes = 0;
  f.folders.write = () => {
    writes++;
    throw new Error("Recovery must not export");
  };
  const recover = () =>
    f.journal.recover((id, a, check) => {
      assert.equal(id, "thread-a");
      assert.equal(a.workspaceId, "hq");
      if (!check) {
        links++;
        assert.equal(a.revisions.at(-1).exported, true);
      }
      return true;
    });
  recover();
  recover();
  assert.equal(links, 1);
  assert.equal(writes, 0);
  assert.equal(existsSync(f.pendingPath), false);
  assert.deepEqual(readFileSync(join(f.dir, "source.bin")), f.source);
  assert.equal(
    JSON.parse(readFileSync(f.manifestPath, "utf8")).revisions.length,
    1,
  );
});

test("crash before export recovers a preview and explicit save; conflicting user files are preserved", (t) => {
  const f = fixture(t);
  const revision = f.pending.manifest.revisions[0];
  // Recreate the exact durable state before the PNG/manifest rename.
  unlinkSync(join(f.grant.path, revision.filename));
  unlinkSync(f.manifestPath);
  let recovered: any;
  f.journal.recover((_id, a, check) => {
    if (!check) recovered = a;
    return true;
  });
  assert.equal(recovered.revisions[0].exported, false);
  assert.equal(readdirSync(f.grant.path).length, 0);
  writeFileSync(join(f.grant.path, revision.filename), "User's later file");
  const saved = f.journal.export("hq", recovered);
  assert.notEqual(saved.filename, revision.filename);
  assert.equal(
    readFileSync(join(f.grant.path, revision.filename), "utf8"),
    "User's later file",
  );
  assert.deepEqual(readFileSync(join(f.grant.path, saved.filename)), f.png);
  const count = readdirSync(f.grant.path).length;
  f.journal.export("hq", JSON.parse(readFileSync(f.manifestPath, "utf8")));
  assert.equal(readdirSync(f.grant.path).length, count);
});

test("disconnected-folder recovery stays internal and can save after a folder is reconnected", (t) => {
  const f = fixture(t);
  f.folders.disconnect("hq");
  let recovered: any;
  f.journal.recover((_id, a, check) => {
    if (!check) recovered = a;
    return true;
  });
  assert.equal(recovered.revisions[0].exported, false);
  assert.throws(() => f.journal.export("hq", recovered), /Connect a folder/);
  f.folders.attach("hq", f.grant.path);
  const count = readdirSync(f.grant.path).length;
  f.journal.export("hq", recovered);
  assert.equal(readdirSync(f.grant.path).length, count);
});

test("recovery preserves damaged, unknown and foreign journals instead of replacing history", (t) => {
  const f = fixture(t),
    original = readFileSync(f.manifestPath);
  f.journal.recover(() => false);
  assert.ok(existsSync(f.pendingPath));
  assert.deepEqual(readFileSync(f.manifestPath), original);
  writeFileSync(f.pendingPath, JSON.stringify({ ...f.pending, version: 900 }));
  f.journal.recover(() => assert.fail("Future journal must not load"));
  assert.deepEqual(readFileSync(f.manifestPath), original);
  writeFileSync(f.pendingPath, JSON.stringify(f.pending));
  writeFileSync(join(f.dir, "source.bin"), "corrupted-source");
  f.journal.recover(() => assert.fail("Damaged source must not load"));
  assert.deepEqual(readFileSync(f.manifestPath), original);
  assert.equal(
    readFileSync(join(f.dir, "source.bin"), "utf8"),
    "corrupted-source",
  );
  assert.ok(existsSync(f.pendingPath));
});

test("an unfinished journal cannot be overwritten by another revision", (t) => {
  const f = fixture(t),
    pending = readFileSync(f.pendingPath);
  assert.throws(
    () =>
      f.journal.commit({
        ...f.input,
        manifest: JSON.parse(readFileSync(f.manifestPath, "utf8")),
      }),
    /previous banner save needs recovery/,
  );
  assert.deepEqual(readFileSync(f.pendingPath), pending);
});
