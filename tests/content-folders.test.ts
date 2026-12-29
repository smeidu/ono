import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
  rmSync,
  realpathSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  ContentFolders,
  workspaceFolderName,
} from "../src/main/content-folders";
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "pagi-files-"));
  const f = new ContentFolders(
    join(dir, "internal"),
    join(dir, "content"),
    (id) => ["a", "b"].includes(id),
  );
  return { dir, f, g: f.ensure("a") };
}
test("app-created workspace folders follow titles without losing grants, files or colliding with other folders", () => {
  const dir = mkdtempSync(join(tmpdir(), "ono-folder-names-"));
  let title = "Design studio",
    busy = false;
  try {
    const internal = join(dir, "internal"),
      base = join(dir, "content");
    const f = new ContentFolders(
      internal,
      base,
      () => true,
      () => title,
      () => !busy,
    );
    const first = f.ensure("a");
    assert.equal(first.path, join(realpathSync(base), "Design studio"));
    f.write(
      "a",
      first.token,
      "notes.txt",
      Buffer.from("Keep this document"),
      null,
    );
    mkdirSync(join(base, "Reading room"));
    writeFileSync(join(base, "Reading room", "unrelated.txt"), "Unrelated");
    title = "Reading room";
    busy = true;
    assert.equal(f.ensure("a").path, first.path);
    busy = false;
    const renamed = f.ensure("a");
    assert.equal(renamed.path, join(realpathSync(base), "Reading room (2)"));
    assert.equal(renamed.token, first.token);
    assert.equal(
      f.read("a", first.token, "notes.txt").bytes.toString(),
      "Keep this document",
    );
    assert.equal(
      readFileSync(join(base, "Reading room", "unrelated.txt"), "utf8"),
      "Unrelated",
    );
    assert.equal(
      new ContentFolders(
        internal,
        base,
        () => true,
        () => title,
      ).ensure("a").path,
      renamed.path,
    );
    const external = join(dir, "My own folder");
    mkdirSync(external);
    const connected = f.attach("b", external);
    title = "Renamed workspace";
    assert.equal(f.ensure("b").path, connected.path);
    assert.equal(
      workspaceFolderName("../../   Research / 2026:"),
      "Research 2026",
    );
    assert.equal(workspaceFolderName("..."), "Workspace");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("interrupted managed-folder rename recovers either filesystem side by identity", () => {
  for (const moved of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), "ono-folder-recover-"));
    try {
      const internal = join(dir, "internal"),
        base = join(dir, "content");
      const f = new ContentFolders(internal, base, () => true);
      const g = f.ensure("a"),
        next = join(realpathSync(base), "Next");
      writeFileSync(join(g.path, "notes.txt"), "Saved");
      const registry = JSON.parse(
        readFileSync(join(internal, "folders.json"), "utf8"),
      );
      registry.roots.a = { ...g, path: next, previousPath: g.path };
      writeFileSync(join(internal, "folders.json"), JSON.stringify(registry));
      if (moved) renameSync(g.path, next);
      const reopened = new ContentFolders(internal, base, () => true);
      assert.equal(reopened.info("a")!.path, moved ? next : g.path);
      assert.equal(
        reopened.read("a", g.token, "notes.txt").bytes.toString(),
        "Saved",
      );
      assert.equal(reopened.info("a")!.previousPath, undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
test("scoped files reject traversal, symlink escape, foreign roots and revoked tokens", () => {
  const { dir, f, g } = setup();
  try {
    const outside = join(dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "private.txt"), "unrelated fixture");
    symlinkSync(outside, join(g.path, "escape"));
    symlinkSync(join(outside, "missing"), join(g.path, "dangling"));
    for (const p of [
      "../outside/private.txt",
      "/etc/passwd",
      "escape/private.txt",
      "dangling",
      "a/../../x",
    ]) {
      assert.throws(() => f.write("a", g.token, p, Buffer.from("bad"), null));
    }
    assert.equal(
      readFileSync(join(outside, "private.txt"), "utf8"),
      "unrelated fixture",
    );
    assert.throws(() => f.read("b", g.token, "x"));
    f.ensure("b");
    assert.throws(() => f.attach("b", g.path));
    f.disconnect("a");
    assert.throws(() =>
      f.write("a", g.token, "new.txt", Buffer.from("bad"), null),
    );
    assert.throws(() => f.ensure("a"));
    assert.equal(f.list("b", f.info("b")!.token).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("atomic edits detect conflicts and restore previous contents without deleting current revision", () => {
  const { dir, f, g } = setup();
  try {
    const first = f.write("a", g.token, "notes.md", Buffer.from("first"), null);
    assert.throws(() =>
      f.write("a", g.token, "notes.md", Buffer.from("bad"), null),
    );
    const second = f.write(
      "a",
      g.token,
      "notes.md",
      Buffer.from("second"),
      first.hash,
    );
    assert.equal(f.read("a", g.token, "notes.md").bytes.toString(), "second");
    const revisions = f.revisions("a", g.token, "notes.md");
    assert.equal(revisions.length, 1);
    f.restore("a", g.token, "notes.md", revisions[0].id, second.hash);
    assert.equal(f.read("a", g.token, "notes.md").bytes.toString(), "first");
    assert.equal(f.revisions("a", g.token, "notes.md").length, 2);
    assert.throws(() =>
      f.write("a", g.token, "cancelled.txt", Buffer.from("no"), null, () => {
        throw new Error("cancelled");
      }),
    );
    assert.equal(
      f
        .list("a", g.token)
        .some((x) => x.name.includes("cancelled") || x.name.includes(".tmp")),
      false,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("folder listing includes all entries and file metadata without following links", () => {
  const { dir, f, g } = setup();
  try {
    for (let i = 0; i < 205; i++)
      writeFileSync(join(g.path, `file-${i}.md`), "hello");
    mkdirSync(join(g.path, "nested"));
    symlinkSync(join(dir, "missing"), join(g.path, "link"));
    const entries = f.list("a", g.token);
    assert.equal(entries.length, 207);
    const file = entries.find((e) => e.name === "file-0.md")!;
    assert.equal(file.size, 5);
    assert.ok(Number.isFinite(Date.parse(file.modified)));
    assert.ok(Number.isFinite(Date.parse(file.created)));
    assert.equal(entries.find((e) => e.name === "link")?.kind, "link");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a product rename preserves existing folder grants while new workspaces use the new default", () => {
  const dir = mkdtempSync(join(tmpdir(), "ono-folder-rename-"));
  const internal = join(dir, "profile");
  const allowed = (id: string) =>
    ["existing", "disconnected", "new"].includes(id);
  try {
    const before = new ContentFolders(
      internal,
      join(dir, "smeidu-ono"),
      allowed,
    );
    const grant = before.ensure("existing");
    before.write(
      "existing",
      grant.token,
      "keep.md",
      Buffer.from("Saved before rename"),
      null,
    );
    before.ensure("disconnected");
    before.disconnect("disconnected");

    const after = new ContentFolders(internal, join(dir, "ONO"), allowed);
    assert.deepEqual(after.ensure("existing"), grant);
    assert.equal(
      after.read("existing", grant.token, "keep.md").bytes.toString(),
      "Saved before rename",
    );
    assert.throws(() => after.ensure("disconnected"), /disconnected/);
    const added = after.ensure("new");
    assert.equal(added.path, realpathSync(join(dir, "ONO", "new")));
    assert.equal(
      readFileSync(join(grant.path, "keep.md"), "utf8"),
      "Saved before rename",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("missing and replaced roots retain their location and can be explicitly recovered", () => {
  const { dir, f, g } = setup();
  try {
    rmSync(g.path, { recursive: true });
    assert.deepEqual(f.status("a"), { path: g.path, issue: "missing" });
    mkdirSync(g.path);
    // Replacement identity must not silently inherit access.
    const replacement = join(dir, "replacement");
    mkdirSync(replacement);
    const attached = f.attach("a", replacement);
    assert.deepEqual(f.status("a"), {
      path: realpathSync(replacement),
      issue: null,
    });
    assert.notEqual(attached.token, g.token);
    rmSync(replacement, { recursive: true });
    const fresh = f.create("a");
    assert.equal(f.status("a").issue, null);
    assert.notEqual(fresh.token, attached.token);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Project Files moves and renames files and folders with revision history and without replacing existing entries", () => {
  const { dir, f, g } = setup();
  const id = (name: string, folder = "") =>
    f.list("a", g.token, folder, true).find((e) => e.name === name)!.identity!;
  try {
    const first = f.write("a", g.token, "draft.md", Buffer.from("one"), null);
    f.write("a", g.token, "draft.md", Buffer.from("two"), first.hash);
    f.mkdir("a", g.token, "ideas");
    f.mkdir("a", g.token, "taken");
    f.write("a", g.token, "taken.md", Buffer.from("keep"), null);
    const original = id("draft.md");
    assert.ok(original);
    assert.equal(
      f.list("a", g.token).some((e) => e.identity),
      false,
    );
    assert.equal(
      f.move("a", g.token, "draft.md", original, "taken.md").conflict,
      true,
    );
    assert.equal(
      f.move("a", g.token, "ideas", id("ideas"), "taken").conflict,
      true,
    );
    assert.throws(() =>
      f.move("a", g.token, "ideas", id("ideas"), "ideas/self"),
    );
    assert.equal(
      f.move("a", g.token, "draft.md", original, "notes.md").history,
      true,
    );
    assert.equal(
      f.move("a", g.token, "notes.md", id("notes.md"), "ideas/notes.md").path,
      "ideas/notes.md",
    );
    f.move("a", g.token, "ideas", id("ideas"), "archive");
    assert.equal(
      f.read("a", g.token, "archive/notes.md").bytes.toString(),
      "two",
    );
    assert.equal(f.read("a", g.token, "taken.md").bytes.toString(), "keep");
    assert.equal(f.revisions("a", g.token, "draft.md").length, 0);
    assert.equal(f.revisions("a", g.token, "archive/notes.md").length, 1);
    assert.equal(
      f.checkedEntry(
        "a",
        g.token,
        "archive/notes.md",
        id("notes.md", "archive"),
      ),
      join(g.path, "archive", "notes.md"),
    );
    // Simulate the confirmed move to Trash without modifying the user's Trash.
    renameSync(join(g.path, "archive"), join(dir, "test-trash"));
    assert.equal(f.relocateRevisions("a", "archive"), true);
    f.mkdir("a", g.token, "archive");
    assert.equal(f.revisions("a", g.token, "archive/notes.md").length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Project Files rejects stale selections, roots, traversal, links and invalid Finder breadcrumb levels", () => {
  const { dir, f, g } = setup();
  try {
    f.mkdir("a", g.token, "plans/sub");
    f.write("a", g.token, "draft.md", Buffer.from("one"), null);
    const id = f
      .list("a", g.token, "", true)
      .find((e) => e.name === "draft.md")!.identity!;
    symlinkSync(dir, join(g.path, "outside"));
    symlinkSync(join(dir, "gone"), join(g.path, "dangling"));
    for (const dest of [
      "",
      "../escaped",
      "/tmp/file",
      "outside/file",
      "dangling",
      "plans/../escaped",
      ".pagi-internal",
      "plans//empty",
      "missing/foo",
    ]) {
      assert.throws(() => f.move("a", g.token, "draft.md", id, dest));
    }
    assert.throws(() => f.checkedEntry("a", g.token, "", id));
    assert.throws(() => f.checkedEntry("a", "other", "draft.md", id));
    assert.throws(() => f.checkedEntry("a", g.token, "outside", id));
    assert.throws(() => f.checkedEntry("a", g.token, "plans", id));
    assert.equal(
      f.finderDirectory("a", g.token, "plans/sub", 0),
      join(g.path, "plans/sub"),
    );
    assert.equal(f.finderDirectory("a", g.token, "plans/sub", 2), g.path);
    assert.equal(f.finderDirectory("a", g.token, "", 1), join(g.path, ".."));
    for (const level of [-1, 0.5, NaN, Number.MAX_SAFE_INTEGER])
      assert.throws(() => f.finderDirectory("a", g.token, "", level));
    for (const name of ["draft.md", "outside", "..", "/"])
      assert.throws(() => f.finderDirectory("a", g.token, name, 0));
    renameSync(join(g.path, "draft.md"), join(g.path, "old.md"));
    writeFileSync(join(g.path, "draft.md"), "replacement");
    assert.throws(() => f.checkedEntry("a", g.token, "draft.md", id));
    assert.throws(() => f.move("a", g.token, "draft.md", id, "other.md"));
    assert.equal(readFileSync(join(g.path, "draft.md"), "utf8"), "replacement");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
