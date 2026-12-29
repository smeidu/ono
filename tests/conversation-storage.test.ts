import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  statSync,
  mkdirSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ConversationStorage } from "../src/main/conversation-storage";
import { AgentAttachments } from "../src/main/agent-attachments";
import { ContextStore } from "../src/main/agent-context";
import { AgentRuntime } from "../src/main/agent";
import { ContentFolders } from "../src/main/content-folders";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ono-chat-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const vault = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s: string) => Buffer.from(s).reverse(),
    decryptStringAsync: async (b: Buffer) => ({
      result: Buffer.from(b).reverse().toString(),
      shouldReEncrypt: false,
    }),
  };
  return { root, vault, file: join(root, "conversation-key-v1.bin") };
}
test("a profile reopens records, authenticates the record identity and rejects corruption", async (t) => {
  const { root, vault, file } = fixture(t);
  const a = await ConversationStorage.load(root, vault);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const data = Buffer.from("synthetic private conversation");
  const encrypted = a.seal("thread-a", data);
  assert.ok(!encrypted.includes(data));
  assert.notDeepEqual(a.seal("thread-a", data), encrypted);
  const b = await ConversationStorage.load(root, vault);
  assert.deepEqual(b.read("thread-a", encrypted), data);
  assert.throws(() => b.read("thread-b", encrypted));
  encrypted[encrypted.length - 1] ^= 1;
  assert.throws(() => b.read("thread-a", encrypted));
  assert.throws(() => b.read("thread-a", encrypted.subarray(0, 11)));
});
test("locked, unreadable, missing and linked profile keys are never replaced", async (t) => {
  const { root, vault, file } = fixture(t);
  await assert.rejects(
    ConversationStorage.load(root, {
      ...vault,
      isAsyncEncryptionAvailable: async () => false,
    }),
  );
  await ConversationStorage.load(root, vault);
  const secret = readFileSync(file);
  await assert.rejects(
    ConversationStorage.load(root, {
      ...vault,
      decryptStringAsync: async () => {
        throw Error("locked");
      },
    }),
  );
  assert.deepEqual(readFileSync(file), secret);
  writeFileSync(file, "damaged");
  await assert.rejects(ConversationStorage.load(root, vault));
  assert.equal(readFileSync(file, "utf8"), "damaged");
  unlinkSync(file);
  await assert.rejects(ConversationStorage.load(root, vault));
  writeFileSync(join(root, "other"), secret);
  symlinkSync(join(root, "other"), file);
  await assert.rejects(ConversationStorage.load(root, vault));
});
test("encrypted context copies and attachment contents and names survive reload", async (t) => {
  const { root, vault } = fixture(t);
  const codec = await ConversationStorage.load(root, vault);
  const store = new ContextStore(root, codec);
  store.save("one", "ta", {
    version: 1,
    runId: "ra",
    originWorkspaceId: "one",
    originThreadId: "ta",
    capturedAt: new Date().toISOString(),
    kind: "sample",
    request: "secret prompt",
    selection: null,
    payload: null,
  });
  const moved = store.copy("one", "ta", "two", "tb", ["ra"])!;
  mkdirSync(join(root, moved.path));
  const copy = moved.files!["ra.json"];
  assert.ok(!copy.includes("secret prompt"));
  writeFileSync(join(root, moved.path, "ra.json"), copy);
  const a = new AgentAttachments(root, () => true, codec);
  const file = await a.add(
    "one",
    "private.txt",
    "text/plain",
    Buffer.from("secret-file"),
  );
  const path = join(root, "attachments/one", file.id);
  assert.ok(!readFileSync(join(path, "content")).includes("secret-file"));
  assert.ok(!readFileSync(join(path, "meta.json")).includes("private.txt"));
  const reloaded = await ConversationStorage.load(root, vault);
  assert.equal(
    new AgentAttachments(root, () => true, reloaded).get("one", file.id).text,
    "secret-file",
  );
  assert.equal(
    new ContextStore(root, reloaded).read("two", "tb", "ra").request,
    "secret prompt",
  );
});
test("legacy conversations migrate on save and unreadable conversations are preserved", async (t) => {
  const { root, vault } = fixture(t);
  const codec = await ConversationStorage.load(root, vault);
  const folders = new ContentFolders(root, join(root, "content"), () => true);
  const make = () =>
    new AgentRuntime(
      root,
      folders,
      () => true,
      () => {},
      undefined,
      undefined,
      {},
      codec,
    );
  mkdirSync(join(root, "threads"));
  const file = join(root, "threads", "ta.json");
  writeFileSync(
    file,
    JSON.stringify({
      version: 2,
      id: "ta",
      workspaceId: "one",
      title: "private conversation",
      mode: "live",
      state: "working",
      messages: [{ role: "user", text: "private prompt" }],
      steps: [],
      seq: 0,
    }),
  );
  const first = make();
  assert.equal(first.get("one", "ta").state, "interrupted");
  first.dispose();
  const saved = readFileSync(file);
  assert.ok(!saved.includes("private prompt"));
  const second = make();
  assert.equal(second.get("one", "ta").messages[0].text, "private prompt");
  second.dispose();
  saved[saved.length - 1] ^= 1;
  writeFileSync(file, saved);
  const last = make();
  assert.throws(() => last.get("one", "ta"), /preserved/);
  assert.deepEqual(readFileSync(file), saved);
  last.dispose();
});
