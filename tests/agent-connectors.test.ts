import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentConnectors } from "../src/main/agent-connectors";
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s.split("").reverse().join("")),
  decryptString: (b: Buffer) => b.toString().split("").reverse().join(""),
};
function setup(t: any, fetcher: typeof fetch = async () => new Response("{}")) {
  const root = mkdtempSync(join(tmpdir(), "ono-connector-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    connector: new AgentConnectors(root, { storage, fetch: fetcher }),
  };
}
const fileChange = {
  kind: "file",
  repo: "owner/repo",
  path: "notes/hello.md",
  branch: "main",
  message: "Add hello",
  content: "Hello",
};

test("global credentials are encrypted and never returned in settings or service errors", async (t) => {
  const token = "synthetic-secret-test-value";
  const { root, connector } = setup(t, async () => {
    throw new Error(token);
  });
  connector.saveKey("github", token);
  assert.doesNotMatch(
    readFileSync(join(root, "connection-github.bin"), "utf8"),
    new RegExp(token),
  );
  assert.doesNotMatch(JSON.stringify(connector.status()), new RegExp(token));
  await assert.rejects(
    connector.verify("github"),
    (e) => !String(e).includes(token),
  );
  const unavailable = new AgentConnectors(join(root, "other"), {
    storage: { ...storage, isEncryptionAvailable: () => false },
  });
  assert.throws(() => unavailable.saveKey("github", token), /unavailable/);
});

test("GitHub reads are exact repo grants, preserve revision, and do not follow service redirects", async (t) => {
  const requests: { url: string; init?: RequestInit }[] = [];
  const { connector } = setup(t, async (url, init) => {
    requests.push({ url: String(url), init });
    return new Response(
      JSON.stringify({
        type: "file",
        encoding: "base64",
        content: Buffer.from("Hello").toString("base64"),
        path: "notes/hello.md",
        sha: "abc",
      }),
    );
  });
  connector.saveKey("github", "synthetic-test-token");
  connector.grant("a", { provider: "github", resource: "Owner/Repo" });
  const result = await connector.read("a", {
    provider: "github",
    repo: "owner/repo",
    path: "notes/hello.md",
    ref: "feature/test",
  });
  assert.equal(result.sourceId, "github:owner/repo");
  assert.equal("content" in result && result.content, "Hello");
  assert.match(requests[0].url, /ref=feature%2Ftest/);
  assert.equal(requests[0].init?.redirect, "error");
  await assert.rejects(
    connector.read("b", { provider: "github", repo: "owner/repo" }),
    /not granted/,
  );
  await assert.rejects(
    connector.read("a", { provider: "github", repo: "owner/other" }),
    /not granted/,
  );
  await assert.rejects(
    connector.read("a", {
      provider: "github",
      repo: "owner/repo",
      path: "../escape",
    }),
    /Invalid file path/,
  );
  await assert.rejects(
    connector.read("a", {
      provider: "github",
      repo: "owner/repo",
      path: "safe\\escape",
    }),
    /Invalid file path/,
  );
  assert.equal(requests.length, 1);
});

test("Dropbox grants enforce path boundaries and remain read-only", async (t) => {
  let requests = 0;
  const { connector } = setup(t, async () => {
    requests++;
    return new Response(
      JSON.stringify({
        entries: [
          { name: "a.txt", path_display: "/Project/a.txt", ".tag": "file" },
        ],
        has_more: true,
      }),
    );
  });
  connector.saveKey("dropbox", "synthetic-test-token");
  connector.grant("a", {
    provider: "dropbox",
    resource: "/Project",
    write: true,
  });
  assert.equal(connector.listGrants("a")[0].write, false);
  const data = await connector.read("a", {
    provider: "dropbox",
    path: "/project",
  });
  assert.equal(data.sourceId, "dropbox:/Project");
  assert.equal("hasMore" in data && data.hasMore, true);
  await assert.rejects(
    connector.read("a", { provider: "dropbox", path: "/Project-other" }),
    /not granted/,
  );
  await assert.rejects(
    connector.read("a", { provider: "dropbox", path: "/Project/../Other" }),
    /absolute/,
  );
  assert.equal(requests, 1);
});

test("Dropbox text download uses content endpoint and refuses binary content", async (t) => {
  let binary = false;
  const { connector } = setup(t, async (url, init) => {
    assert.equal(url, "https://content.dropboxapi.com/2/files/download");
    assert.equal(
      JSON.parse((init!.headers as any)["Dropbox-API-Arg"]).path,
      "/Project/a.txt",
    );
    return new Response(binary ? "bad\0binary" : "hello");
  });
  connector.saveKey("dropbox", "synthetic-test-token");
  connector.grant("a", { provider: "dropbox", resource: "/Project" });
  const data = await connector.read("a", {
    provider: "dropbox",
    path: "/Project/a.txt",
    download: true,
  });
  assert.equal("content" in data && data.content, "hello");
  binary = true;
  await assert.rejects(
    connector.read("a", {
      provider: "dropbox",
      path: "/Project/a.txt",
      download: true,
    }),
    /text file/,
  );
});

test("preparing writes performs no network call and approval dispatches exact immutable operation only once", async (t) => {
  let requests = 0;
  let sent: any;
  const { connector } = setup(t, async (url, init) => {
    requests++;
    sent = JSON.parse(String(init?.body));
    assert.match(String(url), /repos\/owner\/repo\/contents\/notes\/hello.md$/);
    assert.equal(init?.method, "PUT");
    return new Response(
      JSON.stringify({
        commit: { sha: "commit" },
        content: {
          html_url: "https://github.com/owner/repo/blob/main/notes/hello.md",
        },
      }),
    );
  });
  connector.saveKey("github", "synthetic-test-token");
  connector.grant("a", {
    provider: "github",
    resource: "owner/repo",
    write: true,
  });
  const pending = connector.prepare("a", fileChange);
  (pending.operation as any).content = "tampered outside service";
  assert.equal(requests, 0);
  await assert.rejects(connector.confirm("b", pending.id), /no longer/);
  await connector.confirm("a", pending.id);
  assert.equal(Buffer.from(sent.content, "base64").toString(), "Hello");
  assert.equal(requests, 1);
  await assert.rejects(
    connector.confirm("a", pending.id),
    /cannot be sent again/,
  );
  assert.equal(requests, 1);
});

test("write approvals recheck workspace grants after review and never silently replay uncertain requests", async (t) => {
  let requests = 0;
  const { connector, root } = setup(t, async () => {
    requests++;
    throw new Error("network failure");
  });
  connector.saveKey("github", "synthetic-test-token");
  connector.grant("a", {
    provider: "github",
    resource: "owner/repo",
    write: true,
  });
  const pending = connector.prepare("a", fileChange);
  connector.revoke("a", "github", "owner/repo");
  await assert.rejects(connector.confirm("a", pending.id), /not granted/);
  assert.equal(requests, 0);
  connector.grant("a", {
    provider: "github",
    resource: "owner/repo",
    write: true,
  });
  await assert.rejects(connector.confirm("a", pending.id), /did not complete/);
  assert.equal(requests, 1);
  assert.equal(connector.listPending("a")[0].status, "uncertain");
  const restored = new AgentConnectors(root, {
    storage,
    fetch: async () => {
      requests++;
      return new Response("{}");
    },
  });
  await assert.rejects(
    restored.confirm("a", pending.id),
    /cannot be sent again/,
  );
  assert.equal(requests, 1);
});

test("process recovery marks sending writes uncertain, preserving review details", (t) => {
  const { connector, root } = setup(t);
  connector.grant("a", {
    provider: "github",
    resource: "owner/repo",
    write: true,
  });
  const pending = connector.prepare("a", fileChange);
  const path = join(root, "connections.json");
  const data = JSON.parse(readFileSync(path, "utf8"));
  data.pending[0].status = "sending";
  writeFileSync(path, JSON.stringify(data));
  const restored = new AgentConnectors(root, { storage });
  assert.equal(restored.listPending("a")[0].status, "uncertain");
  assert.deepEqual(restored.listPending("a")[0].operation, pending.operation);
});

test("pull request writes use exact branches and reviews; malformed operations cannot be prepared", async (t) => {
  const { connector } = setup(t, async (url, init) => {
    assert.match(String(url), /\/pulls$/);
    assert.equal(init?.method, "POST");
    assert.deepEqual(JSON.parse(String(init?.body)), {
      title: "My change",
      body: "Reviewed details",
      head: "feature",
      base: "main",
    });
    return new Response(
      JSON.stringify({
        number: 42,
        html_url: "https://github.com/owner/repo/pull/42",
      }),
    );
  });
  connector.saveKey("github", "synthetic-test-token");
  connector.grant("a", {
    provider: "github",
    resource: "owner/repo",
    write: true,
  });
  const pending = connector.prepare("a", {
    kind: "pull-request",
    repo: "owner/repo",
    title: "My change",
    body: "Reviewed details",
    head: "feature",
    base: "main",
  });
  assert.equal((await connector.confirm("a", pending.id)).result?.number, 42);
  assert.throws(
    () => connector.prepare("a", { kind: "merge", repo: "owner/repo" }),
    /Unsupported GitHub/,
  );
  assert.throws(
    () => connector.prepare("a", { ...fileChange, sha: "invalid" }),
    /revision/,
  );
});

test("Dropbox verification sends JSON null and global disconnect removes workspace grants", async (t) => {
  const { connector } = setup(t, async (url, init) => {
    assert.match(String(url), /get_current_account$/);
    assert.equal(init?.method, "POST");
    assert.equal(init?.body, "null");
    return new Response(JSON.stringify({ name: { display_name: "Tester" } }));
  });
  connector.saveKey("dropbox", "synthetic-test-token");
  connector.grant("a", { provider: "dropbox", resource: "/A" });
  connector.grant("b", { provider: "dropbox", resource: "/B" });
  assert.equal((await connector.verify("dropbox")).account, "Tester");
  connector.disconnect("dropbox");
  assert.equal(
    connector.status().find((p) => p.provider === "dropbox")?.configured,
    false,
  );
  assert.deepEqual(connector.listGrants("a"), []);
  assert.deepEqual(connector.listGrants("b"), []);
});

test("file deletion and PR merge require exact revisions and dispatch the reviewed method once", async (t) => {
  const requests: { url: string; init?: RequestInit }[] = [];
  const sha = "a".repeat(40);
  const { connector } = setup(t, async (url, init) => {
    requests.push({ url: String(url), init });
    return new Response(
      JSON.stringify(
        String(url).endsWith("/merge")
          ? { merged: true, sha: "merged-sha" }
          : { commit: { sha: "deleted-sha" } },
      ),
    );
  });
  connector.saveKey("github", "synthetic-test-token");
  connector.grant("a", {
    provider: "github",
    resource: "owner/repo",
    write: true,
  });
  assert.throws(
    () =>
      connector.prepare("a", {
        kind: "delete-file",
        repo: "owner/repo",
        path: "old.md",
        branch: "main",
        message: "Delete old",
      }),
    /revision/,
  );
  const deletion = connector.prepare("a", {
    kind: "delete-file",
    repo: "owner/repo",
    path: "old.md",
    branch: "main",
    message: "Delete old",
    sha,
  });
  await connector.confirm("a", deletion.id);
  assert.equal(requests[0].init?.method, "DELETE");
  assert.deepEqual(JSON.parse(String(requests[0].init?.body)), {
    message: "Delete old",
    branch: "main",
    sha,
  });
  assert.throws(
    () =>
      connector.prepare("a", {
        kind: "merge-pull-request",
        repo: "owner/repo",
        pullNumber: 12,
        sha,
      }),
    /merge method/,
  );
  const merge = connector.prepare("a", {
    kind: "merge-pull-request",
    repo: "owner/repo",
    pullNumber: 12,
    sha,
    mergeMethod: "squash",
  });
  await connector.confirm("a", merge.id);
  assert.match(requests[1].url, /\/pulls\/12\/merge$/);
  assert.deepEqual(JSON.parse(String(requests[1].init?.body)), {
    sha,
    merge_method: "squash",
  });
  await assert.rejects(
    connector.confirm("a", merge.id),
    /cannot be sent again/,
  );
  assert.equal(requests.length, 2);
});

test("pull request reads return current head revision within a granted repository", async (t) => {
  const { connector } = setup(t, async (url) => {
    assert.match(String(url), /\/pulls\/12$/);
    return new Response(
      JSON.stringify({
        title: "Fix",
        head: { sha: "a".repeat(40), ref: "fix" },
        base: { ref: "main" },
        state: "open",
      }),
    );
  });
  connector.saveKey("github", "synthetic-test-token");
  connector.grant("a", { provider: "github", resource: "owner/repo" });
  const result = await connector.read("a", {
    provider: "github",
    repo: "owner/repo",
    pullNumber: 12,
  });
  assert.equal("headSha" in result && result.headSha, "a".repeat(40));
  assert.equal(result.sourceId, "github:owner/repo");
});

test("Stop aborts connector transport and prevents returning data after permissions are revoked", async (t) => {
  const control = new AbortController();
  let requestSignal: AbortSignal | undefined;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const { connector } = setup(t, async (_url, init) => {
    requestSignal = init?.signal ?? undefined;
    await gate;
    return new Response(
      JSON.stringify({
        type: "file",
        encoding: "base64",
        content: "SGVsbG8=",
        path: "a.txt",
        sha: "a",
      }),
    );
  });
  connector.saveKey("github", "synthetic-test-token");
  connector.grant("a", { provider: "github", resource: "owner/repo" });
  const pending = connector.read(
    "a",
    { provider: "github", repo: "owner/repo" },
    { signal: control.signal },
  );
  control.abort();
  assert.equal(requestSignal?.aborted, true);
  release();
  await assert.rejects(pending, /stopped/);
  connector.grant("b", { provider: "github", resource: "owner/repo" });
  const second = connector.read("b", {
    provider: "github",
    repo: "owner/repo",
  });
  connector.revoke("b", "github", "owner/repo");
  await assert.rejects(second, /not granted/);
});

test("connector input identifiers and persisted permissions reject malformed state", (t) => {
  const { connector, root } = setup(t);
  assert.throws(
    () => connector.grant("__proto__", { provider: "github", resource: "a/b" }),
    /identifier/,
  );
  writeFileSync(
    join(root, "connections.json"),
    JSON.stringify({
      version: 1,
      grants: { a: [{ provider: "dropbox", resource: "/safe", write: true }] },
      pending: [],
    }),
  );
  assert.throws(
    () => new AgentConnectors(root, { storage }),
    /saved workspace access/,
  );
});
