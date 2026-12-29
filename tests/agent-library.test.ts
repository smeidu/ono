import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentLibrary } from "../src/main/agent-library";
import type { UsageEntry } from "../src/shared/agent-library";
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s.split("").reverse().join("")),
  decryptString: (b: Buffer) => b.toString().split("").reverse().join(""),
};
function setup(t: any, usage: UsageEntry[] = [], fetcher?: typeof fetch) {
  const root = mkdtempSync(join(tmpdir(), "ono-library-"));
  const folder = join(root, "files");
  mkdirSync(folder);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const internal = join(root, "internal");
  const ports = {
    storage,
    workspaceFolder: (ws: string) => (ws === "disconnected" ? null : folder),
    usage: () => usage,
    fetch: fetcher,
  };
  return {
    root,
    folder,
    internal,
    ports,
    library: new AgentLibrary(internal, ports),
  };
}

test("global skills work across workspaces; local override and preferences are explicit and isolated", async (t) => {
  const { library, folder, internal } = setup(t);
  library.saveSkill("a", {
    name: "brand",
    scope: "global",
    description: "Brand rules",
    content: "Use blue.",
  });
  assert.equal(existsSync(join(folder, ".ono")), false);
  assert.match(
    readFileSync(
      join(internal, "global", "skills", "brand", "SKILL.md"),
      "utf8",
    ),
    /Use blue/,
  );
  assert.equal(library.skills("b")[0].scope, "global");
  library.saveSkill("a", {
    name: "brand",
    scope: "workspace",
    content: "Use green.",
  });
  const overridden = library.skills("a")[0];
  assert.equal(overridden.overridesGlobal, true);
  assert.match(library.skillContent("a", "brand"), /Use green/);
  await library.handle(
    { op: "skill-preference", name: "brand", pinned: true, disabled: true },
    "a",
  );
  assert.equal(library.skills("a")[0].disabled, true);
  assert.equal(library.skills("b")[0].disabled, false);
  assert.throws(() => library.skillContent("a", "brand"), /disabled/);
  library.deleteSkill("a", { name: "brand", scope: "workspace" });
  assert.equal(library.skills("a")[0].scope, "global");
});

test("skill references are bounded and cannot escape through traversal or symlinks", (t) => {
  const { library, internal, root } = setup(t);
  library.saveSkill("a", {
    name: "brand",
    scope: "global",
    content: "Use [palette](references/palette.md).",
  });
  const dir = join(internal, "global", "skills", "brand", "references");
  mkdirSync(dir);
  writeFileSync(join(dir, "palette.md"), "Blue: #123456");
  assert.match(library.skillContent("a", "brand"), /#123456/);
  rmSync(join(dir, "palette.md"));
  writeFileSync(join(root, "outside.md"), "not allowed");
  symlinkSync(join(root, "outside.md"), join(dir, "palette.md"));
  assert.throws(() => library.skillContent("a", "brand"), /unsafe/);
  library.saveSkill("a", {
    name: "brand",
    scope: "global",
    content: "Use [outside](references/../../outside.md).",
  });
  assert.throws(() => library.skillContent("a", "brand"), /inside/);
  assert.throws(
    () =>
      library.saveSkill("a", {
        name: "../escape",
        scope: "global",
        content: "bad",
      }),
    /name/,
  );
});

test("workspace skill creation requires folder and refuses redirected skills directory", (t) => {
  const { library, folder, root } = setup(t);
  assert.throws(
    () =>
      library.saveSkill("disconnected", {
        name: "draft",
        scope: "workspace",
        content: "Instructions",
      }),
    /Connect/,
  );
  mkdirSync(join(folder, ".ono"));
  symlinkSync(root, join(folder, ".ono", "skills"));
  assert.throws(
    () =>
      library.saveSkill("a", {
        name: "draft",
        scope: "workspace",
        content: "Instructions",
      }),
    /regular directory/,
  );
  assert.equal(existsSync(join(root, "draft")), false);
});

test("agent-created skills stay drafts until explicit user review and save", async (t) => {
  const { library } = setup(t);
  const proposal = await library.executeTool(
    "a",
    "skill_propose",
    {
      name: "summarize",
      description: "Summarize articles",
      content: "Start with the main finding.",
    },
    { plan: false },
  );
  assert.equal(library.skills("a").length, 0);
  const draft = library.snapshot("a").proposals[0];
  assert.equal(draft.scope, "global");
  await library.handle(
    {
      op: "skill-save",
      name: draft.name,
      scope: draft.scope,
      content: "Edited by user",
      proposalId: draft.id,
    },
    "a",
  );
  assert.equal(library.snapshot("a").proposals.length, 0);
  assert.match(library.skillContent("a", "summarize"), /Edited by user/);
  assert.ok(proposal);
  await assert.rejects(
    library.executeTool("a", "skill_propose", {}, { plan: true }),
    /Plan mode/,
  );
});

test("memory is workspace scoped, persists, retrieves within budget and avoids duplicates", (t) => {
  const { library, internal, ports } = setup(t);
  library.rememberConversation("a", "thread1", [
    { role: "user", content: "Our logo is purple" },
    { role: "assistant", content: "I will remember purple" },
  ]);
  library.rememberConversation("a", "thread1", [
    { role: "user", content: "Our logo is purple" },
  ]);
  assert.equal(library.snapshot("a").memories.length, 2);
  assert.equal(library.memoryContext("b", "logo"), "");
  assert.match(library.memoryContext("a", "logo"), /purple/);
  for (let i = 0; i < 40; i++)
    library.rememberSource(
      "a",
      `local:${i}`,
      `large note ${i} ` + "x".repeat(6000),
    );
  assert.ok(library.memoryContext("a", "note").length < 12500);
  const restored = new AgentLibrary(internal, ports);
  assert.equal(restored.snapshot("a").memories.length, 42);
});

test("forget is persistent, does not re-learn full thread history, and global preferences require explicit saving", async (t) => {
  const { library, internal, ports } = setup(t);
  const messages = [{ role: "user", content: "Private workspace note" }];
  library.rememberConversation("a", "thread1", messages);
  const memory = library.snapshot("a").memories[0];
  await library.handle({ op: "memory-forget", id: memory.id }, "a");
  const restored = new AgentLibrary(internal, ports);
  restored.rememberConversation("a", "thread1", messages);
  assert.equal(restored.snapshot("a").memories.length, 0);
  assert.equal(restored.memoryContext("b", "Private"), "");
  await restored.handle(
    { op: "preference-add", text: "Prefer concise answers" },
    "a",
  );
  assert.match(restored.memoryContext("b", "hello"), /concise/);
  const pref = restored.snapshot("b").preferences[0];
  await restored.handle({ op: "preference-delete", id: pref.id }, "b");
  assert.equal(restored.memoryContext("a", "hello"), "");
});

test("disconnect removes source content and derived conversation memory, preserving unrelated notes", async (t) => {
  const { library, internal, ports } = setup(t);
  library.connections.grant("a", {
    provider: "github",
    resource: "owner/repo",
  });
  library.rememberSource("a", "github:owner/repo", "Confidential source");
  library.rememberConversation(
    "a",
    "derived",
    [{ role: "assistant", content: "Derived confidential detail" }],
    ["github:owner/repo"],
  );
  await library.handle(
    { op: "memory-note", text: "Keep this independent note" },
    "a",
  );
  library.connections.revoke("a", "github", "owner/repo");
  assert.equal(library.snapshot("a").memories.length, 1);
  assert.doesNotMatch(
    library.memoryContext("a", "confidential"),
    /Confidential|Derived/,
  );
  const restored = new AgentLibrary(internal, ports);
  restored.rememberConversation("a", "derived", [
    { role: "assistant", content: "Derived confidential detail" },
  ]);
  assert.equal(restored.snapshot("a").memories.length, 1);
  assert.match(restored.memoryContext("a", "independent"), /Keep this/);
});

test("local file and page revocation also excludes derived conversation context", (t) => {
  const { library } = setup(t);
  library.rememberSource("a", "page:window", "Page contents");
  library.rememberConversation(
    "a",
    "derived",
    [{ role: "assistant", content: "Page summary" }],
    ["page:window"],
  );
  library.revokeSource("a", "page:window");
  assert.equal(library.memoryContext("a", "page"), "");
});

test("usage aggregates cost and tokens by provider/workspace with warning-only thresholds", async (t) => {
  const { library } = setup(t, [
    {
      workspaceId: "a",
      threadId: "one",
      provider: "anthropic",
      inputTokens: 10,
      outputTokens: 5,
      cost: 2,
      at: new Date().toISOString(),
    },
    {
      workspaceId: "b",
      threadId: "two",
      provider: "openrouter",
      inputTokens: 20,
      outputTokens: 2,
      cost: null,
      at: new Date().toISOString(),
    },
  ]);
  await library.handle({ op: "budgets", monthly: 1, task: 1 }, "a");
  const usage = library.snapshot("a").usage;
  assert.equal(usage.inputTokens + usage.outputTokens, 37);
  assert.equal(usage.cost, 2);
  assert.equal(usage.byProvider.anthropic.tokens, 15);
  assert.equal(usage.byWorkspace.b.tokens, 22);
  assert.equal(usage.unpriced, 1);
  assert.equal(usage.warnings.length, 2);
  await library.executeTool(
    "a",
    "skill_propose",
    {
      name: "still-runs",
      description: "Budget warnings do not stop work",
      content: "Instructions",
    },
    { plan: false },
  );
  assert.equal(library.snapshot("a").proposals.length, 1);
  await assert.rejects(
    library.handle({ op: "budgets", monthly: -1, task: 1 }, "a"),
    /positive/,
  );
});

test("GitHub agent writes ask for exact review and reject cancellation before dispatch", async (t) => {
  let requests = 0;
  const fetcher: typeof fetch = async () => {
    requests++;
    return new Response(JSON.stringify({ commit: { sha: "abc" } }));
  };
  const { library } = setup(t, [], fetcher);
  library.connections.saveKey("github", "synthetic-test-token-only");
  library.connections.grant("a", {
    provider: "github",
    resource: "owner/repo",
    write: true,
  });
  const input = {
    kind: "file",
    repo: "owner/repo",
    path: "hello.md",
    branch: "main",
    message: "Add hello",
    content: "Exact proposed content",
  };
  await assert.rejects(
    library.executeTool("a", "github_propose_write", input, { plan: true }),
    /Plan mode/,
  );
  assert.equal(requests, 0);
  let alive = true;
  await assert.rejects(
    library.executeTool("a", "github_propose_write", input, {
      plan: false,
      alive: () => alive,
      confirm: async (prompt, options) => {
        assert.match(prompt, /Exact proposed content/);
        assert.deepEqual(options, ["Approve", "Reject"]);
        alive = false;
        return "Approve";
      },
    }),
    /stopped/,
  );
  assert.equal(requests, 0);
  await library.executeTool("a", "github_propose_write", input, {
    plan: false,
    confirm: async () => "Reject",
  });
  assert.equal(requests, 0);
  await library.executeTool("a", "github_propose_write", input, {
    plan: false,
    confirm: async () => "Approve",
  });
  assert.equal(requests, 1);
});

test("canceled connector reads never add source memory", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const fetcher: typeof fetch = async () => {
    await gate;
    return new Response(
      JSON.stringify({
        type: "file",
        encoding: "base64",
        content: Buffer.from("Should not remember").toString("base64"),
        path: "a.txt",
        sha: "a",
      }),
    );
  };
  const { library } = setup(t, [], fetcher);
  library.connections.saveKey("github", "synthetic-test-token");
  library.connections.grant("a", {
    provider: "github",
    resource: "owner/repo",
  });
  const abort = new AbortController();
  const result = library.executeTool(
    "a",
    "connection_read",
    { provider: "github", repo: "owner/repo" },
    { plan: true, signal: abort.signal },
  );
  abort.abort();
  release();
  await assert.rejects(result, /stopped/);
  assert.equal(library.snapshot("a").memories.length, 0);
});

test("importing skill references saves readable files and rejects traversal before writing instructions", (t) => {
  const { library, internal } = setup(t);
  library.saveSkill("a", {
    name: "brand-import",
    scope: "global",
    content: "Use [palette](references/palette.md)",
    references: { "references/palette.md": "Use only #abcdef" },
  });
  assert.match(library.skillContent("a", "brand-import"), /#abcdef/);
  assert.match(
    readFileSync(
      join(
        internal,
        "global",
        "skills",
        "brand-import",
        "references",
        "palette.md",
      ),
      "utf8",
    ),
    /#abcdef/,
  );
  assert.throws(
    () =>
      library.saveSkill("a", {
        name: "bad-import",
        scope: "global",
        content: "Invalid",
        references: { "references/../../escape.md": "No" },
      }),
    /inside references/,
  );
  assert.equal(
    library.skills("a").some((s) => s.id === "bad-import"),
    false,
  );
});

test("GitHub exact review retains full large content without truncation", async (t) => {
  const { library } = setup(t);
  library.connections.grant("a", {
    provider: "github",
    resource: "owner/repo",
    write: true,
  });
  const content = "start " + "x".repeat(99000) + " END-OF-REVIEW";
  await library.executeTool(
    "a",
    "github_propose_write",
    {
      kind: "file",
      repo: "owner/repo",
      path: "large.md",
      branch: "main",
      message: "Large change",
      content,
    },
    {
      plan: false,
      confirm: async (prompt) => {
        assert.ok(prompt.includes(content));
        assert.match(prompt, /END-OF-REVIEW/);
        return "Reject";
      },
    },
  );
  assert.equal(library.snapshot("a").pendingWrites[0].status, "rejected");
});

test("malformed saved library state fails closed without overwriting the original", (t) => {
  const { internal, ports } = setup(t);
  const path = join(internal, "agent-library.json"),
    data = JSON.stringify({
      version: 1,
      workspaces: { a: { memories: null } },
      preferences: [],
      budgets: { monthly: null, task: null },
    });
  writeFileSync(path, data);
  assert.throws(() => new AgentLibrary(internal, ports), /recovery/);
  assert.equal(readFileSync(path, "utf8"), data);
});

test("editing an imported skill updates its visible description without discarding other frontmatter", (t) => {
  const { library } = setup(t);
  library.saveSkill("a", {
    name: "brand",
    scope: "global",
    description: "Updated description",
    content:
      "---\nname: original\ndescription: Original description\nlicense: MIT\n---\n\nInstructions",
  });
  const skill = library.skills("a")[0];
  assert.equal(skill.description, "Updated description");
  assert.match(skill.content, /name: brand/);
  assert.match(skill.content, /license: MIT/);
});

test("workspace deletion removes its library state and grants while preserving global skills and other workspace memory", async (t) => {
  const { library, internal, ports } = setup(t);
  library.saveSkill("a", {
    name: "global",
    scope: "global",
    content: "Shared",
  });
  await library.handle({ op: "memory-note", text: "A note" }, "a");
  await library.handle({ op: "memory-note", text: "B note" }, "b");
  library.connections.grant("a", {
    provider: "github",
    resource: "owner/repo",
  });
  library.forgetWorkspace("a");
  const restored = new AgentLibrary(internal, ports);
  assert.equal(restored.snapshot("a").memories.length, 0);
  assert.equal(restored.connections.listGrants("a").length, 0);
  assert.equal(restored.snapshot("b").memories.length, 1);
  assert.equal(restored.skills("b").length, 1);
});

test("an active chat review cannot also be approved from settings", async (t) => {
  const { library } = setup(t);
  library.connections.grant("a", {
    provider: "github",
    resource: "owner/repo",
    write: true,
  });
  let answer!: (s: string) => void;
  const review = new Promise<string>((resolve) => (answer = resolve));
  const pending = library.executeTool(
    "a",
    "github_propose_write",
    {
      kind: "file",
      repo: "owner/repo",
      path: "a.txt",
      branch: "main",
      message: "Add file",
      content: "Reviewed",
    },
    { plan: false, confirm: () => review },
  );
  const item = library.snapshot("a").pendingWrites[0];
  assert.equal(item.reviewingInChat, true);
  await assert.rejects(
    library.handle({ op: "connection-confirm", id: item.id }, "a"),
    /active review question/,
  );
  answer("Reject");
  await pending;
  assert.equal(library.snapshot("a").pendingWrites[0].reviewingInChat, false);
});

test("effective page/file permission filters exclude direct and derived context while preserving independent notes", async (t) => {
  const { library } = setup(t);
  library.rememberSource("a", "page:article", "PAGE-SECRET");
  library.rememberSource("a", "file:a:folder", "FILE-SECRET");
  library.rememberConversation(
    "a",
    "derived-page",
    [{ role: "assistant", content: "PAGE-DERIVED" }],
    ["page:article"],
  );
  library.rememberConversation(
    "a",
    "derived-file",
    [{ role: "assistant", content: "FILE-DERIVED" }],
    ["file:a:folder"],
  );
  await library.handle({ op: "memory-note", text: "INDEPENDENT-NOTE" }, "a");
  await library.handle(
    { op: "preference-add", text: "EXPLICIT-GLOBAL-PREFERENCE" },
    "a",
  );
  const hidden = library.memoryContext("a", "SECRET", {
    pages: false,
    files: false,
  });
  assert.doesNotMatch(
    hidden,
    /PAGE-SECRET|FILE-SECRET|PAGE-DERIVED|FILE-DERIVED/,
  );
  assert.match(hidden, /INDEPENDENT-NOTE/);
  assert.match(hidden, /EXPLICIT-GLOBAL-PREFERENCE/);
  const files = library.memoryContext("a", "SECRET", {
    pages: false,
    files: true,
  });
  assert.match(files, /FILE-SECRET/);
  assert.match(files, /FILE-DERIVED/);
  assert.doesNotMatch(files, /PAGE-SECRET|PAGE-DERIVED/);
  assert.equal(library.snapshot("a").memories.length, 5);
  assert.match(library.memoryContext("a", "SECRET"), /PAGE-SECRET/);
});

test("memory_recall cannot bypass effective permission filtering", async (t) => {
  const { library } = setup(t);
  library.rememberSource("a", "page:article", "DISABLED-PAGE-CONTENT");
  library.rememberSource("a", "file:a:folder", "DISABLED-FILE-CONTENT");
  const result = await library.executeTool(
    "a",
    "memory_recall",
    { query: "CONTENT" },
    { plan: true, memoryPermissions: { pages: false, files: false } },
  );
  assert.equal("text" in result && result.text, "");
  const allowed = await library.executeTool(
    "a",
    "memory_recall",
    { query: "CONTENT" },
    { plan: true, memoryPermissions: { pages: true, files: false } },
  );
  assert.match(
    String("text" in allowed && allowed.text),
    /DISABLED-PAGE-CONTENT/,
  );
  assert.doesNotMatch(
    String("text" in allowed && allowed.text),
    /DISABLED-FILE-CONTENT/,
  );
});

test("ongoing budget warnings use current month and selected conversation instead of another task's spending", async (t) => {
  const now = new Date().toISOString(),
    old = new Date(Date.now() - 70 * 86400000).toISOString();
  const entries: UsageEntry[] = [
    {
      workspaceId: "a",
      threadId: "current",
      provider: "anthropic",
      inputTokens: 1,
      outputTokens: 1,
      cost: 0.2,
      at: now,
    },
    {
      workspaceId: "a",
      threadId: "current",
      provider: "anthropic",
      inputTokens: 1,
      outputTokens: 1,
      cost: 0.3,
      at: now,
    },
    {
      workspaceId: "b",
      threadId: "other",
      provider: "openrouter",
      inputTokens: 1,
      outputTokens: 1,
      cost: 10,
      at: old,
    },
  ];
  const { library } = setup(t, entries);
  await library.handle({ op: "budgets", monthly: 1, task: 1 }, "a");
  assert.deepEqual(library.budgetWarnings("current"), []);
  assert.equal(library.budgetWarnings("other").length, 1);
  entries.push({
    workspaceId: "a",
    threadId: "current",
    provider: "openrouter",
    inputTokens: 1,
    outputTokens: 1,
    cost: 0.5,
    at: now,
  });
  assert.equal(library.budgetWarnings("current").length, 2);
  assert.equal(library.budgetWarnings("new-thread").length, 1);
  await library.handle({ op: "budgets", monthly: null, task: null }, "a");
  assert.deepEqual(library.budgetWarnings("current"), []);
});

test("memory retrieval propagates original source provenance across conversations so disconnect excludes all derived context", async (t) => {
  const { library } = setup(t);
  library.connections.grant("a", {
    provider: "github",
    resource: "owner/repo",
  });
  library.rememberSource(
    "a",
    "github:owner/repo",
    "CONFIDENTIAL roadmap detail",
  );
  let firstSources: string[] = [];
  assert.match(
    library.memoryContext("a", "roadmap", undefined, (s) => (firstSources = s)),
    /CONFIDENTIAL/,
  );
  assert.deepEqual(firstSources, ["github:owner/repo"]);
  library.rememberConversation(
    "a",
    "derived-one",
    [{ role: "assistant", content: "Roadmap interpretation in a new chat" }],
    firstSources,
  );
  let secondSources: string[] = [];
  await library.executeTool(
    "a",
    "memory_recall",
    { query: "roadmap" },
    { plan: true, onMemorySources: (s) => (secondSources = s) },
  );
  assert.deepEqual(secondSources, ["github:owner/repo"]);
  assert.ok(!secondSources.some((s) => s.startsWith("thread:")));
  library.rememberConversation(
    "a",
    "derived-two",
    [{ role: "assistant", content: "Further roadmap conclusion" }],
    secondSources,
  );
  library.connections.revoke("a", "github", "owner/repo");
  assert.equal(library.memoryContext("a", "roadmap"), "");
  assert.equal(library.snapshot("a").memories.length, 0);
  library.rememberConversation("a", "derived-two", [
    { role: "assistant", content: "Further roadmap conclusion" },
  ]);
  assert.equal(library.snapshot("a").memories.length, 0);
});

test("memory source callbacks include only permitted records actually retrieved within the context limit", (t) => {
  const { library } = setup(t);
  library.rememberSource("a", "page:hidden", "hidden data");
  for (let n = 0; n < 8; n++)
    library.rememberSource(
      "a",
      `file:a:file-${n}`,
      `needle source ${n} ` + "x".repeat(3500),
    );
  let sources: string[] = [];
  const context = library.memoryContext(
    "a",
    "needle",
    { pages: false, files: true },
    (s) => (sources = s),
  );
  assert.ok(sources.length > 0 && sources.length < 8);
  assert.ok(sources.every((s) => s.startsWith("file:")));
  for (const source of sources) assert.ok(context.includes(source));
  assert.doesNotMatch(context, /page:hidden/);
  let excluded: string[] = [];
  assert.equal(
    library.memoryContext(
      "a",
      "needle",
      { pages: false, files: false },
      (s) => (excluded = s),
    ),
    "",
  );
  assert.deepEqual(excluded, []);
});
