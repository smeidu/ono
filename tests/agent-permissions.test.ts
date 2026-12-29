import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PermissionStore } from "../src/main/agent-permissions";
import {
  DEFAULT_PERMISSIONS,
  NO_PERMISSIONS,
} from "../src/shared/agent-permissions";
import { ContentFolders } from "../src/main/content-folders";

function temporary(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "smeidaios-permissions-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test("permissions persist per workspace, reject stale/forged updates and use new revisions after regrant", (t) => {
  const dir = temporary(t),
    own = (ws: string) => ["a", "b"].includes(ws);
  const store = new PermissionStore(dir, own);
  assert.deepEqual(store.get("a").values, DEFAULT_PERMISSIONS);
  const first = store.set(
    "a",
    { ...DEFAULT_PERMISSIONS, files: "read" },
    "initial",
  );
  assert.deepEqual(store.get("b").values, DEFAULT_PERMISSIONS);
  assert.throws(
    () => store.set("a", DEFAULT_PERMISSIONS, "initial"),
    /changed in another window/,
  );
  const restored = new PermissionStore(dir, own);
  assert.deepEqual(restored.get("a"), first);
  const granted = restored.set("a", DEFAULT_PERMISSIONS, first.revision);
  assert.notEqual(granted.revision, "initial");
  assert.notEqual(granted.revision, first.revision);
  assert.throws(
    () =>
      restored.set(
        "a",
        { ...DEFAULT_PERMISSIONS, execute: true },
        granted.revision,
      ),
    /Invalid/,
  );
  assert.throws(
    () =>
      restored.set(
        "a",
        { ...DEFAULT_PERMISSIONS, pages: "yes" },
        granted.revision,
      ),
    /Invalid/,
  );
  assert.throws(
    () => restored.set("foreign", DEFAULT_PERMISSIONS, "initial"),
    /Unknown project/,
  );
  const copy = restored.get("a");
  copy.values.web = false;
  assert.equal(restored.get("a").values.web, true);
  assert.throws(() => restored.recover("a", granted.revision), /changed/);
});

test("corrupt and future permission settings are preserved with tools off, while manual Files works", (t) => {
  const dir = temporary(t);
  for (const raw of [
    "{broken",
    '{"version":99,"workspaces":{}}',
    '{"version":1,"workspaces":{"a":{"revision":"r","values":{}}}}',
  ]) {
    const file = join(dir, "agent-permissions-v1.json");
    writeFileSync(file, raw);
    const store = new PermissionStore(dir, () => true);
    assert.deepEqual(store.get("a").values, NO_PERMISSIONS);
    assert.match(store.get("a").warning!, /preserved/);
    assert.throws(
      () => store.set("a", DEFAULT_PERMISSIONS, "unavailable"),
      /recovery/,
    );
    assert.equal(readFileSync(file, "utf8"), raw);
    const folders = new ContentFolders(dir, join(dir, "content"), () => true);
    const root = folders.ensure("a");
    folders.write(
      "a",
      root.token,
      `manual-${raw.length}.txt`,
      Buffer.from("Manual editing remains available"),
      null,
    );
  }
});

test("explicit permission recovery backs up the original and keeps every workspace denied until a new grant", (t) => {
  const dir = temporary(t),
    file = join(dir, "agent-permissions-v1.json");
  const raw = '{"version":99,"workspaces":{"a":"future settings"}}';
  writeFileSync(file, raw);
  const store = new PermissionStore(dir, (ws) =>
    ["a", "b", "new"].includes(ws),
  );
  assert.throws(() => store.recover("a", "stale"), /changed/);
  const result = store.recover("a", "unavailable");
  assert.equal(readFileSync(join(dir, result.backupName), "utf8"), raw);
  assert.equal(result.status.warning, undefined);
  assert.deepEqual(result.status.values, NO_PERMISSIONS);
  assert.deepEqual(store.get("b").values, NO_PERMISSIONS);
  store.set("a", DEFAULT_PERMISSIONS, result.status.revision);
  const restored = new PermissionStore(dir, () => true);
  assert.deepEqual(restored.get("a").values, DEFAULT_PERMISSIONS);
  assert.deepEqual(restored.get("b").values, NO_PERMISSIONS);
  assert.deepEqual(restored.get("new").values, NO_PERMISSIONS);
  assert.equal(readFileSync(join(dir, result.backupName), "utf8"), raw);
});

test("failed permission recovery save preserves the original and keeps tools disabled", (t) => {
  const dir = temporary(t),
    file = join(dir, "agent-permissions-v1.json"),
    raw = '{"version":99}';
  writeFileSync(file, raw);
  const store = new PermissionStore(dir, () => true);
  mkdirSync(file + ".tmp");
  assert.throws(() => store.recover("a", "unavailable"));
  assert.equal(readFileSync(file, "utf8"), raw);
  assert.deepEqual(store.get("a").values, NO_PERMISSIONS);
  assert.match(store.get("a").warning!, /preserved/);
});
