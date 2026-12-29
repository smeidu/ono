import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  symlinkSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ContextStore } from "../src/main/agent-context";
import type { RequestContext } from "../src/shared/agent-context";

const snapshot = (): RequestContext => ({
  version: 1,
  runId: "run-a",
  originWorkspaceId: "one",
  originThreadId: "thread-a",
  capturedAt: new Date().toISOString(),
  request: "Read my file",
  kind: "live",
  selection: { provider: "anthropic", model: "claude-sonnet-5" },
  payload: {
    instructions: "Only permitted files",
    data: {},
    messages: [{ role: "user", content: "Read my file" }],
    tools: [],
  },
});
function fixture(t: any) {
  const root = mkdtempSync(join(tmpdir(), "ono-context-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new ContextStore(root);
  store.save("one", "thread-a", snapshot());
  return { root, store, file: join(root, "contexts/thread-a/run-a.json") };
}
test("request context is immutable, independently read and scoped to its workspace", (t) => {
  const f = fixture(t);
  const copy = f.store.read("one", "thread-a", "run-a");
  copy.payload!.messages[0].content = "changed";
  assert.equal(
    f.store.read("one", "thread-a", "run-a").payload!.messages[0].content,
    "Read my file",
  );
  assert.throws(() => f.store.read("other", "thread-a", "run-a"), /preserved/);
  assert.throws(
    () => f.store.save("one", "thread-a", snapshot()),
    /already saved/,
  );
});
test("damaged and unknown context is preserved without reconstruction", (t) => {
  const f = fixture(t);
  const raw = '{"version":999}';
  writeFileSync(f.file, raw);
  assert.throws(() => f.store.read("one", "thread-a", "run-a"), /preserved/);
  assert.equal(readFileSync(f.file, "utf8"), raw);
  assert.throws(() => f.store.read("one", "thread-a", "missing"), /preserved/);
});
test("context copy changes ownership but retains original provenance", (t) => {
  const f = fixture(t);
  const change = f.store.copy("one", "thread-a", "two", "thread-b", ["run-a"])!;
  mkdirSync(join(f.root, change.path), { recursive: true });
  for (const [name, bytes] of Object.entries(change.files!))
    writeFileSync(join(f.root, change.path, name), bytes);
  const copied = f.store.read("two", "thread-b", "run-a");
  assert.equal(copied.originWorkspaceId, "one");
  assert.equal(copied.originThreadId, "thread-a");
  assert.throws(() => f.store.read("one", "thread-b", "run-a"), /preserved/);
  assert.ok(f.store.read("one", "thread-a", "run-a"));
});
test("context refuses symlink redirection and oversized data", (t) => {
  const f = fixture(t);
  const outside = join(f.root, "outside");
  mkdirSync(outside);
  symlinkSync(outside, join(f.root, "contexts/linked"));
  assert.throws(() => f.store.save("one", "linked", snapshot()), /Linked/);
  assert.equal(existsSync(join(outside, "run-a.json")), false);
  const large = snapshot();
  large.runId = "large";
  large.payload!.instructions = "x".repeat(2_000_000);
  assert.throws(() => f.store.save("one", "thread-a", large), /too large/);
});
