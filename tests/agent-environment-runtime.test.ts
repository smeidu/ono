import sharp from "sharp";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AgentRuntime } from "../src/main/agent";
import { AgentLibrary } from "../src/main/agent-library";
import { ContentFolders } from "../src/main/content-folders";
import { ProviderSettings } from "../src/main/provider-settings";
import type { PiRequest, PiRunner } from "../src/main/pi-protocol";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { validWorkspaceTasks } from "../src/shared/workspace-agent";
import type { AgentEnvironment } from "../src/main/agent-environment";
import { WebsiteStyles } from "../src/main/website-styles";
import { setLanguage } from "../src/shared/i18n";

type Handler = Parameters<PiRunner>[2];
const assistant = (text = "Completed."): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text }],
  api: "anthropic-messages",
  provider: "anthropic",
  model: "claude-sonnet-5",
  timestamp: Date.now(),
  stopReason: "stop",
  usage: {
    input: 10,
    output: 5,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 15,
    cost: {
      input: 0.001,
      output: 0.002,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0.003,
    },
  },
});
const message = (on: Handler, m: Message) =>
  on({ type: "message", message: m });
async function tool(on: Handler, name: string, args: unknown, id = "call") {
  const call = {
    ...assistant(),
    content: [{ type: "toolCall" as const, id, name, arguments: args as any }],
    stopReason: "toolUse" as const,
  };
  await message(on, call);
  const result = await on({ type: "tool", callId: id, name, args });
  await message(on, {
    role: "toolResult",
    toolCallId: id,
    toolName: name,
    content: [{ type: "text", text: JSON.stringify(result) }],
    isError: !!(result as any)?.error,
    timestamp: Date.now(),
  });
  return result;
}
async function until(check: () => boolean, description = "runtime condition") {
  for (let i = 0; i < 600; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 3));
  }
  throw new Error(`Timed out waiting for ${description}`);
}
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}
test("website styling runs in Workspace Agent with scoped tools, saved results and a serial queue", async (t) => {
  let styles: WebsiteStyles, folders: ContentFolders;
  const environment: AgentEnvironment = {
    browser: {
      owns: (ws: string, id: string) => ws === "one" && id === "page",
    } as any,
    websiteStyles: {
      inspect: async (ws, token, windowId, origin, signal) => {
        signal.throwIfAborted();
        return {
          file: styles.read(ws, token, origin),
          windowId,
          navigationId: "nav",
          currentCSS: null,
          sample: { samples: [{ selector: "body" }] },
        };
      },
      save: (inspection, css, alive) =>
        styles.save(inspection.file, css, alive),
    },
  };
  const f = fixture(t, environment);
  folders = f.folders;
  styles = new WebsiteStyles(folders, f.internal, () => {});
  const id = f.agent.workspaceAgent("one").threadId;
  const first = gate();
  let calls = 0;
  f.setRunner(async (request, signal, on) => {
    assert.deepEqual(request.tools.map((tool) => tool.name).sort(), [
      "website_style_inspect",
      "website_style_save",
    ]);
    if (++calls === 1) await first.promise;
    const wrong: any = await tool(
      on,
      "website_style_inspect",
      { windowId: "other", expectedOrigin: "https://example.test" },
      `wrong-${calls}`,
    );
    assert.ok(wrong.error);
    await tool(
      on,
      "website_style_inspect",
      { windowId: "page", expectedOrigin: "https://example.test" },
      `inspect-${calls}`,
    );
    const saved: any = await tool(
      on,
      "website_style_save",
      { css: "body{color:#111;background-color:#f5f5f3}" },
      `save-${calls}`,
    );
    assert.match(saved.path, /^e-ink\//);
    await message(on, assistant("Saved the website style."));
  });
  const payload = {
    websiteStyle: { windowId: "page", origin: "https://example.test" },
  };
  await f.start("Create the website style", id, "one", f.agent, payload);
  f.agent.queueAction(
    "one",
    id,
    "queue-add",
    payload,
    "Improve that website style",
  );
  first.resolve();
  await until(
    () =>
      f.agent.get("one", id).tasks?.length === 2 &&
      f.agent.get("one", id).state === "done",
  );
  assert.equal(calls, 2);
  assert.equal(styles.status("one", "https://example.test").enabled, true);
  assert.equal(
    f.agent
      .get("one", id)
      .messages.filter((m) =>
        m.results?.some((r) => r.path.startsWith("e-ink/")),
      ).length,
    2,
  );
  f.agent.configureThread("one", id, true);
  await assert.rejects(
    f.start("Create a style", id, "one", f.agent, payload),
    /Execute mode/,
  );
  await assert.rejects(
    f.start("Create a style", f.id, "one", f.agent, payload),
    /website in this workspace/,
  );
});
test("cancelled website generation cannot save late CSS", async (t) => {
  let styles: WebsiteStyles;
  const pause = gate();
  let inspected = false,
    late: any;
  const f = fixture(t, {
    browser: { owns: () => true } as any,
    websiteStyles: {
      inspect: async (ws, token, windowId, origin) => ({
        file: styles.read(ws, token, origin),
        windowId,
        navigationId: "nav",
        sample: {},
        currentCSS: null,
      }),
      save: (inspection, css, alive) =>
        styles.save(inspection.file, css, alive),
    },
  });
  styles = new WebsiteStyles(f.folders, f.internal, () => {});
  const id = f.agent.workspaceAgent("one").threadId;
  f.setRunner(async (_request, _signal, on) => {
    await tool(
      on,
      "website_style_inspect",
      { windowId: "page", expectedOrigin: "https://example.test" },
      "inspect",
    );
    inspected = true;
    await pause.promise;
    try {
      late = await tool(
        on,
        "website_style_save",
        { css: "body{color:black}" },
        "save",
      );
    } catch (error) {
      late = error;
    }
  });
  await f.start("Style this website", id, "one", f.agent, {
    websiteStyle: { windowId: "page", origin: "https://example.test" },
  });
  await until(() => inspected);
  f.agent.cancel("one", id);
  pause.resolve();
  await until(() => late !== undefined);
  assert.equal(styles.status("one", "https://example.test").available, false);
});
function fixture(t: TestContext, environment: AgentEnvironment = {}) {
  t.mock.method(
    ProviderSettings.prototype,
    "status",
    function (this: ProviderSettings) {
      return {
        ...this.selection(),
        secureStorage: false,
        providers: {
          anthropic: {
            configured: true,
            sessionOnly: true,
            model: "claude-sonnet-5",
          },
          openrouter: {
            configured: false,
            sessionOnly: false,
            model: "x-ai/grok-4.6",
          },
          openai: { configured: false, sessionOnly: false, model: "gpt-5" },
        },
      };
    },
  );
  const dir = mkdtempSync(join(tmpdir(), "ono-environment-runtime-")),
    internal = join(dir, "internal"),
    owns = (ws: string) => ["one", "two"].includes(ws),
    folders = new ContentFolders(internal, join(dir, "files"), owns),
    roots = { one: folders.ensure("one"), two: folders.ensure("two") };
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString(),
  };
  let activeRunner: PiRunner = async (_request, _signal, on) => {
    await message(on, assistant());
  };
  const requests: PiRequest[] = [],
    agents: AgentRuntime[] = [];
  let windowsOpen = true;
  const library = new AgentLibrary(internal, {
    storage,
    workspaceFolder: (ws) => folders.info(ws)?.path ?? null,
  });
  function make() {
    const agent = new AgentRuntime(
      internal,
      folders,
      owns,
      () => {},
      async (request, signal, on) => {
        requests.push(
          structuredClone({ ...request, key: "redacted-test-key" }),
        );
        if (request.prompt !== undefined)
          await message(on, {
            role: "user",
            content: request.prompt,
            timestamp: Date.now(),
          });
        await activeRunner(request, signal, on);
      },
      () => windowsOpen,
      { library, ...environment },
    );
    agent.selectProvider("anthropic", "claude-sonnet-5");
    agent.saveKey("synthetic-session-only-key", true, "anthropic");
    agents.push(agent);
    return agent;
  }
  const agent = make(),
    id = agent.createThread("one").threadId;
  t.after(() => {
    for (const a of agents) a.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    internal,
    folders,
    roots,
    library,
    agent,
    id,
    requests,
    make,
    setRunner: (runner: PiRunner) => (activeRunner = runner),
    setWindowsOpen: (open: boolean) => (windowsOpen = open),
    start: (
      text = "Start",
      threadId = id,
      workspaceId = "one",
      a = agent,
      payload?: any,
    ) => a.start({ workspaceId, threadId, text, payload }),
    settled: async (threadId = id, workspaceId = "one", a = agent) => {
      await until(
        () =>
          !["working", "blocked", "waiting"].includes(
            a.get(workspaceId, threadId).state,
          ),
      );
      return a.get(workspaceId, threadId);
    },
  };
}

test("queued messages run sequentially after success and preserve edited order", async (t) => {
  const f = fixture(t),
    first = gate();
  f.setRunner(async (r, _s, on) => {
    if (r.prompt === "First") await first.promise;
    await message(on, assistant(`Finished ${r.prompt}`));
  });
  await f.start("First");
  await until(() => f.requests.length === 1);
  f.agent.queueAction("one", f.id, "queue-add", {}, "Second");
  f.agent.queueAction("one", f.id, "queue-add", {}, "Third");
  const second = f.agent.get("one", f.id).queue![0];
  f.agent.queueAction("one", f.id, "queue-edit", {
    id: second.id,
    text: "Second edited",
  });
  assert.equal(f.requests.length, 1);
  first.resolve();
  await until(
    () =>
      f.requests.length === 3 &&
      f.agent.get("one", f.id).state === "done" &&
      f.agent.get("one", f.id).queue!.length === 0,
    "all queued work",
  );
  assert.deepEqual(
    f.requests.map((r) => r.prompt),
    ["First", "Second edited", "Third"],
  );
});

test("Stop preserves streamed output, holds queue, and late completion cannot start queued work", async (t) => {
  const f = fixture(t),
    first = gate();
  f.setRunner(async (_r, _s, on) => {
    await on({ type: "text", text: "Partial work" });
    await first.promise;
    await message(on, assistant("Late result"));
  });
  await f.start("First");
  await until(() => !!f.agent.get("one", f.id).liveText);
  f.agent.queueAction("one", f.id, "queue-add", {}, "Queued later");
  f.agent.cancel("one", f.id);
  first.resolve();
  await new Promise((r) => setTimeout(r, 15));
  const thread = f.agent.get("one", f.id);
  assert.equal(thread.state, "cancelled");
  assert.equal(thread.queue![0].state, "held");
  assert.equal(f.requests.length, 1);
  assert.ok(
    thread.messages.some(
      (m) => m.text.includes("Partial work") && m.text.includes("Stopped"),
    ),
  );
  assert.equal(
    thread.messages.some((m) => m.text === "Late result"),
    false,
  );
  f.setRunner(async (_r, _s, on) => {
    await message(on, assistant());
  });
  f.agent.queueAction("one", f.id, "queue-run", {});
  await until(
    () => f.requests.length === 2 && f.agent.get("one", f.id).state === "done",
  );
  assert.equal(f.requests[1].prompt, "Queued later");
});

test("restart holds queued work until explicit run and never runs it without its window", async (t) => {
  const f = fixture(t);
  f.agent.queueAction("one", f.id, "queue-add", {}, "Persisted request");
  const path = join(f.internal, "threads", `${f.id}.json`),
    saved = JSON.parse(readFileSync(path, "utf8"));
  saved.queue[0].state = "queued";
  writeFileSync(path, JSON.stringify(saved));
  const restored = f.make();
  assert.equal(restored.get("one", f.id).queue![0].state, "held");
  assert.equal(f.requests.length, 0);
  f.setWindowsOpen(false);
  restored.queueAction("one", f.id, "queue-run", {});
  await new Promise((r) => setTimeout(r, 12));
  assert.equal(f.requests.length, 0);
  f.setWindowsOpen(true);
  restored.queueAction("one", f.id, "queue-run", {});
  await f.settled(f.id, "one", restored);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].prompt, "Persisted request");
});

test("failed active request holds remaining queued notes instead of sending them", async (t) => {
  const f = fixture(t),
    ready = gate();
  f.setRunner(async () => {
    await ready.promise;
    throw new Error("Simulated provider interruption");
  });
  await f.start();
  await until(() => f.requests.length === 1);
  f.agent.queueAction("one", f.id, "queue-add", {}, "Must wait");
  ready.resolve();
  const thread = await f.settled();
  assert.equal(thread.state, "interrupted");
  assert.equal(thread.queue![0].state, "held");
  assert.equal(f.requests.length, 1);
});

test("skill instructions enter the request only after explicit choice and remain absent when declined", async (t) => {
  const f = fixture(t);
  f.library.saveSkill("one", {
    name: "brand",
    scope: "global",
    description: "Design brand colors",
    content: "SECRET-SKILL-INSTRUCTION: Use indigo.",
  });
  await f.library.handle(
    { op: "skill-preference", name: "brand", pinned: true, disabled: false },
    "one",
  );
  await f.start("Write a greeting");
  await until(() => f.agent.get("one", f.id).state === "blocked");
  assert.equal(f.requests.length, 0);
  let block = f.agent.get("one", f.id).block!;
  assert.deepEqual(block.options, ["brand", "Continue without a skill"]);
  f.agent.resume("one", f.id, block.id, "Continue without a skill");
  await f.settled();
  assert.doesNotMatch(f.requests[0].instructions, /SECRET-SKILL-INSTRUCTION/);
  await f.start("Write another greeting");
  await until(() => f.agent.get("one", f.id).state === "blocked");
  block = f.agent.get("one", f.id).block!;
  f.agent.resume("one", f.id, block.id, "brand");
  await f.settled();
  assert.match(f.requests[1].instructions, /SECRET-SKILL-INSTRUCTION/);
  assert.ok(f.agent.get("one", f.id).steps.includes("Using skill · brand"));
});

test("stopping while waiting for a skill choice never calls a provider", async (t) => {
  const f = fixture(t);
  f.library.saveSkill("one", {
    name: "brand",
    scope: "global",
    description: "Brand",
    content: "Use indigo",
  });
  await f.start("Hello", f.id, "one", f.agent, { skills: ["brand"] });
  await until(() => f.agent.get("one", f.id).state === "blocked");
  f.agent.cancel("one", f.id);
  await new Promise((r) => setTimeout(r, 12));
  assert.equal(f.requests.length, 0);
  assert.equal(f.agent.get("one", f.id).state, "cancelled");
});

test("branch and edit preserve the original history and discard later responses and execution receipts", async (t) => {
  const f = fixture(t);
  f.setRunner(async (r, _s, on) => {
    await message(on, assistant(`Answer to ${r.prompt}`));
  });
  await f.start("First question");
  await f.settled();
  await f.start("Later question");
  await f.settled();
  const original = structuredClone(f.agent.get("one", f.id).messages);
  const branch = f.agent.branchThread("one", f.id, { messageIndex: 1 });
  const branched = f.agent.get("one", branch.threadId);
  assert.deepEqual(branched.messages, original.slice(0, 2));
  assert.deepEqual(branched.pi!.actions, {});
  assert.ok(!JSON.stringify(branched.pi!.messages).includes("Later question"));
  const edit = f.agent.branchThread("one", f.id, {
    messageIndex: 0,
    text: "Edited first question",
  });
  assert.equal(edit.request, "Edited first question");
  await f.start(edit.request, edit.threadId);
  await f.settled(edit.threadId);
  assert.deepEqual(f.agent.get("one", f.id).messages, original);
  const request = f.requests.at(-1)!;
  assert.equal(request.prompt, "Edited first question");
  assert.ok(!JSON.stringify(request.messages).includes("Later question"));
});

test("retry branches at the latest user request without retaining the answer being retried", async (t) => {
  const f = fixture(t);
  await f.start("Original prompt");
  await f.settled();
  const original = structuredClone(f.agent.get("one", f.id).messages);
  const branch = f.agent.branchThread("one", f.id, {
    messageIndex: 1,
    retry: true,
  });
  assert.equal(branch.request, "Original prompt");
  assert.equal(f.agent.get("one", branch.threadId).messages.length, 0);
  await f.start(branch.request, branch.threadId);
  await f.settled(branch.threadId);
  assert.deepEqual(f.agent.get("one", f.id).messages, original);
  assert.equal(
    JSON.stringify(f.requests.at(-1)!.messages).includes("Completed."),
    false,
  );
});

test("continuation summaries include the question behind answers, disable all tools, and reset context to the summary", async (t) => {
  const f = fixture(t);
  f.setRunner(async (_r, _s, on) => {
    const result = await tool(on, "request_input", {
      prompt: "Which launch region should we use?",
      options: ["Europe", "Americas"],
      allowCustom: false,
    });
    assert.deepEqual(result, { answer: "Europe" });
    await message(on, assistant("Launch decision recorded."));
  });
  await f.start("Plan the launch");
  await until(() => f.agent.get("one", f.id).state === "blocked");
  const block = f.agent.get("one", f.id).block!;
  f.agent.resume("one", f.id, block.id, "Europe");
  await f.settled();
  const branch = f.agent.branchThread("one", f.id, {}, true);
  f.setRunner(async (request, _s, on) => {
    assert.deepEqual(request.tools, []);
    assert.match(
      JSON.stringify(request.messages),
      /Which launch region should we use\?/,
    );
    assert.match(JSON.stringify(request.messages), /Europe/);
    await message(on, assistant("Continue the launch plan for Europe."));
  });
  await f.start(branch.request, branch.threadId);
  const saved = await f.settled(branch.threadId);
  assert.equal(saved.state, "done");
  assert.equal(saved.pendingSummary, false);
  assert.equal(!!saved.plan, false);
  assert.deepEqual(saved.messages, [
    { role: "assistant", text: "Continue the launch plan for Europe." },
  ]);
  assert.deepEqual(saved.pi!.actions, {});
  assert.equal(saved.pi!.messages.length, 1);
  assert.doesNotMatch(
    JSON.stringify(saved.pi!.messages),
    /Which launch region/,
  );
});

test("revoking file/page access removes source-derived memory and prevents its use in a fresh request", async (t) => {
  const f = fixture(t),
    fileSource = `file:one:${f.roots.one.token}`;
  f.library.rememberSource("one", fileSource, "FILE-PRIVATE-DETAIL");
  f.library.rememberSource("one", "page:browser-a", "PAGE-PRIVATE-DETAIL");
  f.library.rememberConversation(
    "one",
    f.id,
    [{ role: "assistant", content: "DERIVED-PRIVATE-DETAIL" }],
    [fileSource, "page:browser-a"],
  );
  f.agent.get("one", f.id).memorySources = [fileSource, "page:browser-a"];
  const p = f.agent.permissions("one");
  f.agent.setPermissions(
    "one",
    { ...p.values, files: "none", pages: false },
    p.revision,
  );
  const next = f.agent.createThread("one").threadId;
  await f.start("What do you remember?", next);
  await f.settled(next);
  assert.doesNotMatch(
    f.requests.at(-1)!.instructions,
    /FILE-PRIVATE|PAGE-PRIVATE|DERIVED-PRIVATE/,
  );
});

test("global connection disconnect resets private provider context and derived memories in every workspace", async (t) => {
  const f = fixture(t);
  f.library.connections.grant("one", {
    provider: "github",
    resource: "owner/repo",
  });
  f.library.connections.grant("two", {
    provider: "github",
    resource: "owner/repo",
  });
  await f.start("First workspace");
  await f.settled();
  const id2 = f.agent.createThread("two").threadId;
  await f.start("Second workspace", id2, "two");
  await f.settled(id2, "two");
  for (const [ws, id] of [
    ["one", f.id],
    ["two", id2],
  ]) {
    f.agent.get(ws, id).memorySources = ["github:owner/repo"];
    f.library.rememberConversation(
      ws,
      id,
      [{ role: "assistant", content: `PRIVATE-${ws}` }],
      ["github:owner/repo"],
    );
  }
  await f.agent.libraryHandle("one", {
    op: "connection-disconnect",
    provider: "github",
  });
  assert.equal(f.agent.get("one", f.id).pi, undefined);
  assert.equal(f.agent.get("two", id2).pi, undefined);
  assert.doesNotMatch(f.library.memoryContext("one", "PRIVATE"), /PRIVATE-one/);
  assert.doesNotMatch(f.library.memoryContext("two", "PRIVATE"), /PRIVATE-two/);
});

test("warning budget changes do not cancel an active request", async (t) => {
  const f = fixture(t),
    ready = gate();
  f.setRunner(async (_r, _s, on) => {
    await ready.promise;
    await message(on, assistant());
  });
  await f.start();
  await until(() => f.requests.length === 1);
  await f.agent.libraryHandle("one", {
    op: "budgets",
    monthly: 0.01,
    task: 0.01,
  });
  assert.equal(f.agent.get("one", f.id).state, "working");
  ready.resolve();
  assert.equal((await f.settled()).state, "done");
});

test("branching or summarizing retained history cannot reintroduce a revoked source into provider context", async (t) => {
  const f = fixture(t);
  f.setRunner(async (_r, _s, on) => {
    await message(on, assistant("REVOKED-SOURCE-DETAIL"));
  });
  await f.start("Read the workspace context");
  await f.settled();
  const source = `file:one:${f.roots.one.token}`;
  f.agent.get("one", f.id).memorySources = [source];
  f.agent.revokeSource("one", source);
  f.setRunner(async () => {});
  for (const summary of [false, true]) {
    let branch: ReturnType<AgentRuntime["branchThread"]> | undefined;
    try {
      branch = f.agent.branchThread("one", f.id, {}, summary);
    } catch (error) {
      assert.match(String(error), /source|context|access|disconnect/i);
      continue;
    }
    await f.start(branch.request ?? "Continue here", branch.threadId);
    await f.settled(branch.threadId);
    const request = f.requests.at(-1)!;
    assert.doesNotMatch(
      JSON.stringify({
        instructions: request.instructions,
        messages: request.messages,
        prompt: request.prompt,
      }),
      /REVOKED-SOURCE-DETAIL/,
    );
  }
});

test("source access revocation while choosing a skill cancels the question and prevents provider startup", async (t) => {
  const f = fixture(t);
  f.library.saveSkill("one", {
    name: "brand",
    scope: "global",
    description: "Brand",
    content: "Use indigo.",
  });
  await f.start("Hello", f.id, "one", f.agent, { skills: ["brand"] });
  await until(() => f.agent.get("one", f.id).state === "blocked");
  const oldBlock = f.agent.get("one", f.id).block!;
  const p = f.agent.permissions("one");
  f.agent.setPermissions("one", { ...p.values, files: "none" }, p.revision);
  assert.equal(f.agent.get("one", f.id).state, "cancelled");
  assert.throws(
    () => f.agent.resume("one", f.id, oldBlock.id, "brand"),
    /no longer active/,
  );
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(f.requests.length, 0);
});

test("queued attachment requests are recorded durably even when the provider key is unavailable", async (t) => {
  const f = fixture(t);
  const attachment = await f.agent.attachments.add(
    "one",
    "notes.txt",
    "text/plain",
    Buffer.from("Attachment survives queue"),
  );
  f.agent.queueAction(
    "one",
    f.id,
    "queue-add",
    { attachments: [attachment.id] },
    "Read this",
  );
  const key = f.agent.get("one", f.id).queue![0].id;
  f.agent.get("one", f.id).selection = {
    provider: "openrouter",
    model: "x-ai/grok-4.6",
  };
  f.agent.queueAction("one", f.id, "queue-run", {});
  await f.settled();
  const thread = f.agent.get("one", f.id);
  assert.equal(thread.state, "interrupted");
  assert.equal(f.requests.length, 0);
  assert.ok(
    thread.messages.some((m) => m.role === "user" && m.text === "Read this"),
  );
  assert.equal(thread.attachmentIds?.[0], attachment.id);
  assert.equal(
    thread.queue?.some((q) => q.id === key),
    false,
  );
});

test("explicitly selected skills are approved as a set and both instructions reach the provider", async (t) => {
  const f = fixture(t);
  for (const name of ["brand", "writing"])
    f.library.saveSkill("one", {
      name,
      scope: "global",
      description: `${name} guidance`,
      content: `${name.toUpperCase()}-SKILL-CONTENT`,
    });
  await f.start("Prepare a page", f.id, "one", f.agent, {
    skills: ["brand", "writing"],
  });
  await until(() => f.agent.get("one", f.id).state === "blocked");
  assert.equal(f.requests.length, 0);
  const block = f.agent.get("one", f.id).block!;
  assert.deepEqual(block.options, [
    "Use selected skills",
    "Continue without a skill",
  ]);
  assert.match(block.prompt, /brand/);
  assert.match(block.prompt, /writing/);
  f.agent.resume("one", f.id, block.id, "Use selected skills");
  await f.settled();
  assert.match(f.requests[0].instructions, /BRAND-SKILL-CONTENT/);
  assert.match(f.requests[0].instructions, /WRITING-SKILL-CONTENT/);
});

test("a queued draft remains held when an attachment becomes unavailable before startup", async (t) => {
  const f = fixture(t);
  const attachment = await f.agent.attachments.add(
    "one",
    "draft.txt",
    "text/plain",
    Buffer.from("Temporary attachment"),
  );
  f.agent.queueAction(
    "one",
    f.id,
    "queue-add",
    { attachments: [attachment.id] },
    "Read attachment",
  );
  const queued = f.agent.get("one", f.id).queue![0].id;
  rmSync(join(f.internal, "attachments", "one", attachment.id), {
    recursive: true,
  });
  f.agent.queueAction("one", f.id, "queue-run", {});
  await until(() => f.agent.get("one", f.id).queue?.[0]?.state === "held");
  assert.equal(f.requests.length, 0);
  assert.equal(f.agent.get("one", f.id).queue![0].id, queued);
  assert.equal(f.agent.get("one", f.id).queue![0].text, "Read attachment");
});

test("corrupt permissions and global recovery cannot resend retained file/page context through memory or branching", async (t) => {
  const f = fixture(t);
  f.library.rememberSource(
    "one",
    `file:one:${f.roots.one.token}`,
    "PRIVATE-FILE-SOURCE",
  );
  f.library.rememberSource("two", "page:old-page", "PRIVATE-PAGE-SOURCE");
  f.setRunner(async (_r, _s, on) => {
    await message(on, assistant("PRIVATE-FILE-SOURCE"));
  });
  await f.start("Read this source");
  await f.settled();
  writeFileSync(join(f.internal, "agent-permissions-v1.json"), "corrupt");
  const restored = f.make();
  const fresh = restored.createThread("one").threadId;
  f.setRunner(async (request, _signal, on) => {
    assert.doesNotMatch(request.instructions, /PRIVATE-FILE-SOURCE/);
    const memory = await tool(
      on,
      "memory_recall",
      { query: "PRIVATE-FILE-SOURCE" },
      "recall-filter",
    );
    assert.doesNotMatch(JSON.stringify(memory), /PRIVATE-FILE-SOURCE/);
    await message(on, assistant("No source is available."));
  });
  await f.start("Recall the workspace", fresh, "one", restored);
  await f.settled(fresh, "one", restored);
  assert.throws(
    () => restored.branchThread("one", f.id, {}, true),
    /source|context|access/i,
  );
  const second = restored.createThread("two").threadId;
  restored.recoverPermissions("one", restored.permissions("one").revision);
  assert.equal(restored.get("one", f.id).pi, undefined);
  assert.equal(restored.get("two", second).pi, undefined);
  assert.doesNotMatch(
    f.library.memoryContext("one", "PRIVATE"),
    /PRIVATE-FILE-SOURCE/,
  );
  assert.doesNotMatch(
    f.library.memoryContext("two", "PRIVATE", { pages: false, files: false }),
    /PRIVATE-PAGE-SOURCE/,
  );
});

test("adding permissions refreshes the current session without restoring removed context", async (t) => {
  const f = fixture(t);
  await f.start("Hello");
  await f.settled();
  const before = f.agent.permissions("one");
  f.agent.setPermissions(
    "one",
    { ...before.values, files: "read" },
    before.revision,
  );
  f.setRunner(async (request, _signal, on) => {
    assert.ok(request.messages.length > 0);
    assert.equal(
      request.tools.some((t) => t.name === "file_write"),
      false,
    );
    await message(on, assistant());
  });
  await f.start("Continue read-only");
  assert.equal((await f.settled()).state, "done");
});

test("branch and summary inherit original text and image attachment content, not only their filenames", async (t) => {
  const f = fixture(t);
  const file = await f.agent.attachments.add(
    "one",
    "details.txt",
    "text/plain",
    Buffer.from("ATTACHED-CONTEXT-731"),
  );
  const image = await f.agent.attachments.add(
    "one",
    "pixel.png",
    "image/png",
    await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer(),
  );
  await f.start("Read these attachments", f.id, "one", f.agent, {
    attachments: [file.id, image.id],
  });
  await f.settled();
  for (const summary of [false, true]) {
    const branch = f.agent.branchThread("one", f.id, {}, summary);
    const inherited = f.agent.get("one", branch.threadId).pi!.messages;
    assert.match(JSON.stringify(inherited), /ATTACHED-CONTEXT-731/);
    assert.ok(
      inherited.some(
        (m) =>
          Array.isArray(m.content) &&
          m.content.some(
            (c) => c.type === "image" && c.mimeType === "image/png",
          ),
      ),
    );
    assert.equal(
      Object.keys(f.agent.get("one", branch.threadId).pi!.actions).length,
      0,
    );
  }
});

test("completed image generation records its charge when the destination changes before saving", async (t) => {
  const f = fixture(t);
  t.mock.method(f.agent.images, "status", () => ({
    enabled: true,
    model: "image-model",
    provider: "openrouter",
  }));
  t.mock.method(f.agent.images, "generate", async () => {
    f.folders.write(
      "one",
      f.roots.one.token,
      "race.png",
      Buffer.from("User's existing file"),
      null,
    );
    return {
      png: Buffer.from("generated bytes"),
      provider: "openrouter",
      model: "image-model",
      cost: 0.025,
    };
  });
  f.setRunner(async (_request, _signal, on) => {
    const result = await tool(
      on,
      "image_generate",
      { path: "race.png", prompt: "Create a blue robot" },
      "generated-image",
    );
    assert.ok((result as any).error);
    await message(
      on,
      assistant("The destination changed; your file was preserved."),
    );
  });
  await f.start("Create an image");
  await f.settled();
  assert.equal(
    f.folders.read("one", f.roots.one.token, "race.png").bytes.toString(),
    "User's existing file",
  );
  assert.ok(
    f.agent.usageEntries().some((e) => e.threadId === f.id && e.cost === 0.025),
  );
});

test("source removal preserves unrelated chat preferences and future new memories without relearning old source details", async (t) => {
  const f = fixture(t);
  await f.start("I prefer a neutral theme.");
  await f.settled();
  assert.equal(
    f.agent
      .get("one", f.id)
      .memorySources?.some((s) => s.startsWith("file:")) ?? false,
    false,
  );
  const source = `file:one:${f.roots.one.token}`;
  f.library.rememberSource("one", source, "OLD-FILE-CONTEXT");
  f.setRunner(async (_request, _signal, on) => {
    await message(on, assistant("OLD-FILE-CONTEXT"));
  });
  await f.start("Explain the file context");
  await f.settled();
  f.agent.revokeSource("one", source);
  assert.match(f.library.memoryContext("one", "neutral"), /neutral/);
  assert.doesNotMatch(
    f.library.memoryContext("one", "OLD-FILE-CONTEXT"),
    /OLD-FILE-CONTEXT/,
  );
  f.setRunner(async (_r, _s, on) => {
    await message(on, assistant("Understood."));
  });
  await f.start("NEW-INDEPENDENT-PREFERENCE");
  await f.settled();
  assert.match(
    f.library.memoryContext("one", "NEW-INDEPENDENT"),
    /NEW-INDEPENDENT/,
  );
  assert.doesNotMatch(
    f.library.memoryContext("one", "OLD-FILE-CONTEXT"),
    /OLD-FILE-CONTEXT/,
  );
});

test("Workspace Agent identity is stable per workspace, survives restart, and cannot move", async (t) => {
  const f = fixture(t);
  const first = f.agent.workspaceAgent("one").threadId;
  assert.equal(f.agent.workspaceAgent("one").threadId, first);
  assert.notEqual(f.agent.workspaceAgent("two").threadId, first);
  await f.start("Keep this decision", first);
  await f.settled(first);
  const restored = f.make();
  assert.equal(restored.workspaceAgent("one").threadId, first);
  assert.equal(restored.view("one", first).title, "Project Agent");
  assert.equal(restored.view("one", first).tasks?.[0].status, "completed");
  assert.throws(() => restored.get("two", first), /belong/);
  assert.throws(
    () =>
      restored.planMove("one", "two", {
        id: "view",
        workspaceId: "one",
        kind: "thread",
        refId: first,
        url: "",
        title: "Project Agent",
        pinned: false,
      }),
    /stays in its project/,
  );
});

test("Workspace Agent executes queued tasks serially and keeps distinct saved results", async (t) => {
  const f = fixture(t),
    id = f.agent.workspaceAgent("one").threadId,
    first = gate();
  let calls = 0,
    active = 0,
    max = 0;
  f.setRunner(async (_request, _signal, on) => {
    active++;
    max = Math.max(max, active);
    const current = ++calls;
    if (current === 1) await first.promise;
    await message(on, assistant(`Result ${current}`));
    active--;
  });
  await f.start("First task", id);
  f.agent.queueAction("one", id, "queue-add", {}, "Second task");
  assert.equal(calls, 1);
  first.resolve();
  await until(
    () =>
      f.agent.get("one", id).tasks?.length === 2 &&
      f.agent.get("one", id).state === "done",
  );
  const result = f.agent.view("one", id);
  assert.equal(max, 1);
  assert.deepEqual(
    result.tasks?.map((x) => [x.request, x.status]),
    [
      ["First task", "completed"],
      ["Second task", "completed"],
    ],
  );
  assert.ok(validWorkspaceTasks(result.tasks));
  for (const [i, task] of result.tasks!.entries()) {
    const text = result.messages
      .slice(task.startMessage, task.endMessage)
      .map((x) => x.text)
      .join("\n");
    assert.match(text, new RegExp(`Result ${i + 1}`));
    assert.doesNotMatch(text, new RegExp(`Result ${i === 0 ? 2 : 1}`));
  }
  assert.equal(f.agent.list("one").filter((t) => t.workspaceAgent).length, 1);
});

test("stopping Workspace Agent holds queued tasks and rejects late completion", async (t) => {
  const f = fixture(t),
    id = f.agent.workspaceAgent("one").threadId,
    pending = gate();
  let calls = 0;
  f.setRunner(async (_request, _signal, on) => {
    calls++;
    await pending.promise;
    await message(on, assistant("Late answer"));
  });
  await f.start("Stop this", id);
  f.agent.queueAction("one", id, "queue-add", {}, "Held task");
  f.agent.cancel("one", id);
  pending.resolve();
  await new Promise((r) => setTimeout(r, 30));
  const stopped = f.agent.view("one", id);
  assert.equal(stopped.tasks?.[0].status, "stopped");
  assert.equal(stopped.queue?.[0].state, "held");
  assert.equal(calls, 1);
  assert.ok(!stopped.messages.some((x) => x.text.includes("Late answer")));
});

test("Workspace Agent crash recovery preserves task identity and never runs the queue automatically", async (t) => {
  const f = fixture(t),
    id = f.agent.workspaceAgent("one").threadId,
    pending = gate();
  f.setRunner(async (_r, _s, on) => {
    await pending.promise;
    await message(on, assistant());
  });
  await f.start("Interrupted work", id);
  f.agent.queueAction("one", id, "queue-add", {}, "Do later");
  const path = join(f.internal, "threads", id + ".json"),
    crash = readFileSync(path);
  const originalId = f.agent.view("one", id).tasks![0].id;
  f.agent.dispose();
  pending.resolve();
  await new Promise((r) => setTimeout(r, 20));
  writeFileSync(path, crash);
  const restored = f.make(),
    state = restored.view("one", id);
  assert.equal(state.tasks?.[0].id, originalId);
  assert.equal(state.tasks?.[0].status, "interrupted");
  assert.equal(state.queue?.[0].state, "held");
  assert.equal(restored.hasActivePi(), false);
});

test("Workspace Agent rejects unknown or changed owners without replacing saved tasks", async (t) => {
  const f = fixture(t),
    id = f.agent.workspaceAgent("one").threadId;
  assert.throws(() => f.agent.workspaceAgent("missing"), /Unknown project/);
  assert.throws(
    () =>
      f.agent.queueAction(
        "one",
        id,
        "queue-add",
        { sourceWindowId: "foreign" },
        "Read this",
      ),
    /no longer belongs/,
  );
  assert.equal(f.agent.view("one", id).tasks?.length, 0);
  assert.equal(validWorkspaceTasks([{ id: "broken" }]), false);
});

function workspacePage() {
  const page = {
    workspaceId: "one",
    windowId: "page-one",
    navigationId: "nav-one",
    title: "Attached article",
    url: "https://example.com/article",
    text: "WORKSPACE-ATTACHED-PAGE",
    images: [],
  };
  let open = true;
  const browser: NonNullable<AgentEnvironment["browser"]> = {
    owns: (ws, id) => ws === "one" && (!id || (id === page.windowId && open)),
    readPage: async () => ({ ...page }),
    navigate: async () => {
      throw Error("Not used by this fixture");
    },
    windowRequest: async () => ({ windows: [] }),
  };
  return {
    page,
    browser,
    close: () => {
      open = false;
    },
  };
}

test("Workspace Agent attaches a queued page to its own task and rejects stale URLs before provider dispatch", async (t) => {
  const p = workspacePage(),
    f = fixture(t, { browser: p.browser });
  const id = f.agent.workspaceAgent("one").threadId;
  f.agent.queueAction(
    "one",
    id,
    "queue-add",
    {
      sourceWindowId: p.page.windowId,
      sourceUrl: p.page.url,
    },
    "Read this article",
  );
  f.agent.queueAction("one", id, "queue-run", {});
  await f.settled(id);
  const first = f.agent.view("one", id).tasks![0];
  assert.equal(first.source?.url, p.page.url);
  assert.equal(first.source?.navigationId, p.page.navigationId);
  assert.match(f.requests[0].instructions, /WORKSPACE-ATTACHED-PAGE/);
  const savedEnd = first.endMessage;
  f.agent.queueAction(
    "one",
    id,
    "queue-add",
    {
      sourceWindowId: p.page.windowId,
      sourceUrl: p.page.url,
    },
    "Read the same article later",
  );
  p.page.url = "https://example.com/changed";
  f.agent.queueAction("one", id, "queue-run", {});
  await f.settled(id);
  const result = f.agent.view("one", id);
  assert.equal(f.requests.length, 1);
  assert.equal(result.tasks![0].endMessage, savedEnd);
  assert.equal(result.tasks![1].status, "interrupted");
  assert.match(result.messages.at(-1)!.text, /attached page changed/i);
  await f.agent.resumePi("one", id);
  await f.settled(id);
  assert.equal(f.requests.length, 1);
  assert.equal(f.agent.view("one", id).tasks!.length, 2);
});

test("a closed queued source stays held without modifying the previous Workspace Agent result", async (t) => {
  const p = workspacePage(),
    f = fixture(t, { browser: p.browser });
  const id = f.agent.workspaceAgent("one").threadId;
  await f.start("First completed task", id);
  await f.settled(id);
  const first = structuredClone(f.agent.view("one", id).tasks![0]);
  f.agent.queueAction(
    "one",
    id,
    "queue-add",
    {
      sourceWindowId: p.page.windowId,
      sourceUrl: p.page.url,
    },
    "Read when ready",
  );
  p.close();
  f.agent.queueAction("one", id, "queue-run", {});
  await until(() => f.agent.view("one", id).queue?.[0].state === "held");
  assert.deepEqual(f.agent.view("one", id).tasks![0], first);
  assert.equal(f.requests.length, 1);
});

test("revoking access stops Workspace Agent work and holds later tasks", async (t) => {
  const f = fixture(t),
    id = f.agent.workspaceAgent("one").threadId,
    pending = gate();
  f.setRunner(async (_r, _s, on) => {
    await pending.promise;
    await message(on, assistant("Must not publish after revocation"));
  });
  await f.start("Read workspace files", id);
  f.agent.queueAction("one", id, "queue-add", {}, "Next task");
  const p = f.agent.permissions("one");
  f.agent.setPermissions("one", { ...p.values, files: "none" }, p.revision);
  pending.resolve();
  await new Promise((r) => setTimeout(r, 30));
  const result = f.agent.view("one", id);
  assert.equal(result.tasks![0].status, "stopped");
  assert.equal(result.queue![0].state, "held");
  assert.ok(!result.messages.some((m) => m.text.includes("Must not publish")));
});

test("explicit Workspace Agent recovery resumes the saved task instead of duplicating it", async (t) => {
  const f = fixture(t),
    id = f.agent.workspaceAgent("one").threadId;
  f.setRunner(async () => {
    throw Error("Synthetic provider interruption");
  });
  await f.start("Complete this task", id);
  await f.settled(id);
  const taskId = f.agent.view("one", id).tasks![0].id;
  f.setRunner(async (_r, _s, on) => {
    await message(on, assistant("Recovered result"));
  });
  await f.agent.resumePi("one", id);
  await f.settled(id);
  const tasks = f.agent.view("one", id).tasks!;
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, taskId);
  assert.equal(tasks[0].status, "completed");
});

test("German skill approvals keep the original authorization values and skill names", async (t) => {
  setLanguage("de");
  t.after(() => setLanguage("en"));
  const f = fixture(t);
  f.library.saveSkill("one", {
    name: "writing",
    scope: "global",
    description: "Writing guidance",
    content: "ORIGINAL-WRITING-INSTRUCTIONS",
  });
  await f.start("Write a page", f.id, "one", f.agent, { skills: ["writing"] });
  await until(() => !!f.agent.get("one", f.id).block);
  const block = f.agent.get("one", f.id).block!;
  assert.match(block.prompt, /ausgewählten Skills/);
  assert.match(block.prompt, /writing/);
  assert.deepEqual(block.options, [
    "Ausgewählte Skills verwenden",
    "Ohne Skill fortfahren",
  ]);
  assert.throws(() =>
    f.agent.resume("one", f.id, block.id, "Use selected skills"),
  );
  f.agent.resume("one", f.id, block.id, "Ausgewählte Skills verwenden");
  await f.settled();
  assert.match(f.requests[0].instructions, /ORIGINAL-WRITING-INSTRUCTIONS/);
});

test("German coding approval can be declined without dispatching the command", async (t) => {
  setLanguage("de");
  t.after(() => setLanguage("en"));
  const f = fixture(t);
  const permissions = f.agent.permissions("one");
  f.agent.setPermissions(
    "one",
    { ...permissions.values, coding: true },
    permissions.revision,
  );
  let denied = false;
  f.setRunner(async (_request, _signal, on) => {
    const result: any = await tool(on, "coding_run", {
      program: "node",
      args: ["install"],
    });
    denied = result.denied === true;
    await message(on, assistant("No install was run."));
  });
  await f.start("Check approval");
  await until(() => !!f.agent.get("one", f.id).block);
  const block = f.agent.get("one", f.id).block!;
  assert.match(
    block.prompt,
    /Abhängigkeiten installieren oder veröffentlichen/,
  );
  assert.deepEqual(block.options, ["Befehl genehmigen", "Abbrechen"]);
  f.agent.resume("one", f.id, block.id, "Abbrechen");
  await f.settled();
  assert.ok(denied);
});

test("workspace coding tools require explicit access, run through Pi and enforce command approval", async (t) => {
  const f = fixture(t);
  f.setRunner(async (request, _signal, on) => {
    assert.ok(!request.tools.some((tool) => tool.name === "coding_run"));
    await message(on, assistant("Coding is off."));
  });
  await f.start();
  await f.settled();
  const p = f.agent.permissions("one");
  f.agent.setPermissions("one", { ...p.values, coding: true }, p.revision);
  const id = f.agent.createThread("one").threadId;
  f.setRunner(async (request, _signal, on) => {
    assert.ok(request.tools.some((tool) => tool.name === "coding_run"));
    const write: any = await tool(
      on,
      "file_write",
      {
        path: "check.cjs",
        text: "console.log('Pi coding test passed')",
        expectedHash: null,
      },
      "write-code",
    );
    assert.ok(!write.error, JSON.stringify(write));
    const started: any = await tool(
      on,
      "coding_run",
      { program: "node", args: ["check.cjs"] },
      "run-code",
    );
    assert.ok(!started.error, JSON.stringify(started));
    let result = started;
    for (let i = 0; i < 5 && result.state === "running"; i++)
      result = await tool(on, "coding_poll", { id: started.id }, `poll-${i}`);
    assert.equal(result.state, "done", JSON.stringify(result));
    assert.match(result.output, /Pi coding test passed/);
    const denied: any = await tool(
      on,
      "coding_run",
      { program: "node", args: ["install"] },
      "approve-command",
    );
    assert.equal(denied.denied, true);
    await message(
      on,
      assistant("Built and tested; installation was declined."),
    );
  });
  await f.start("Write and run a small check", id);
  await until(() => !!f.agent.get("one", id).block, "command approval");
  const block = f.agent.get("one", id).block!;
  assert.match(block.prompt, /Install/);
  f.agent.resume("one", id, block.id, "Cancel");
  const finished = await f.settled(id);
  assert.equal(finished.state, "done");
  assert.match(
    readFileSync(join(f.roots.one.path, "check.cjs"), "utf8"),
    /Pi coding/,
  );
  f.agent.configureThread("one", id, true);
  const planId = f.agent.createThread("one").threadId;
  f.agent.configureThread("one", planId, true);
  f.setRunner(async (request, _s, on) => {
    assert.ok(!request.tools.some((tool) => tool.name.startsWith("coding_")));
    await message(on, assistant("Read only plan."));
  });
  await f.start("Plan only", planId);
  await f.settled(planId);
});
