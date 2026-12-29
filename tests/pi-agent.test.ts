import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AgentRuntime } from "../src/main/agent";
import { ContentFolders } from "../src/main/content-folders";
import { ProviderSettings } from "../src/main/provider-settings";
import {
  piMessage,
  type PiRunner,
  type PiRequest,
} from "../src/main/pi-protocol";
import { piContextMessages, piConversation } from "../src/main/pi-session";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";

type Handler = Parameters<PiRunner>[2];
const response = (
  content: AssistantMessage["content"] = [{ type: "text", text: "Completed." }],
): AssistantMessage => ({
  role: "assistant",
  content,
  api: "anthropic-messages",
  provider: "anthropic",
  model: "claude-sonnet-5",
  timestamp: Date.now(),
  stopReason: content.some((c) => c.type === "toolCall") ? "toolUse" : "stop",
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
const checkpoint = (on: Handler, message: Message) =>
  on({ type: "message", message });
async function tool(
  on: Handler,
  name: string,
  args: unknown,
  id = "tool-1",
  resultCheckpoint = true,
) {
  await checkpoint(
    on,
    response([{ type: "toolCall", id, name, arguments: args as any }]),
  );
  const result = await on({ type: "tool", callId: id, name, args });
  if (resultCheckpoint)
    await checkpoint(on, {
      role: "toolResult",
      toolCallId: id,
      toolName: name,
      content: [{ type: "text", text: JSON.stringify(result) }],
      isError: !!(result as any)?.error,
      timestamp: Date.now(),
    });
  return result;
}
async function until(check: () => boolean) {
  for (let i = 0; i < 500; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 4));
  }
  throw new Error("Pi test did not settle");
}
function fixture(t: TestContext) {
  t.mock.method(
    ProviderSettings.prototype,
    "status",
    function (this: ProviderSettings) {
      return {
        ...this.selection(),
        secureStorage: false,
        providers: {
          anthropic: { configured: true },
          openrouter: { configured: true },
        },
      };
    },
  );
  const dir = mkdtempSync(join(tmpdir(), "ono-pi-app-")),
    internal = join(dir, "internal");
  const folders = new ContentFolders(
    internal,
    join(dir, "files"),
    (ws) => ws === "one",
  );
  const root = folders.ensure("one");
  let run: PiRunner = async (_r, _s, on) => {
    await checkpoint(on, response());
  };
  let open = true;
  const requests: PiRequest[] = [],
    events: any[] = [];
  const agents: AgentRuntime[] = [];
  const make = () => {
    const agent = new AgentRuntime(
      internal,
      folders,
      (ws) => ws === "one",
      (e) => events.push(structuredClone(e)),
      async (r, s, on) => {
        requests.push(r);
        if (r.prompt !== undefined)
          await checkpoint(on, {
            role: "user",
            content: r.prompt,
            timestamp: Date.now(),
          });
        await run(r, s, on);
      },
      () => open,
    );
    agent.selectProvider("anthropic", "claude-sonnet-5");
    agent.saveKey("test-session-only-key", true, "anthropic");
    agents.push(agent);
    return agent;
  };
  const agent = make(),
    id = agent.createThread("one").threadId;
  t.after(() => {
    agents.forEach((a) => a.cancelAll());
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    internal,
    folders,
    root,
    agent,
    id,
    make,
    requests,
    events,
    setRun: (r: PiRunner) => {
      run = r;
    },
    close: () => {
      open = false;
    },
    start: (a = agent, text = "Create a file") =>
      a.start({ workspaceId: "one", threadId: id, mode: "live", text }),
    settle: async (a = agent) => {
      await until(
        () =>
          !["working", "blocked", "waiting"].includes(a.get("one", id).state),
      );
      return a.get("one", id);
    },
  };
}
test("Pi is the only runtime, survives reload, and keeps credentials out of public/persisted data", async (t) => {
  const f = fixture(t);
  assert.equal(f.agent.get("one", f.id).version, 2);
  assert.equal("runtime" in f.agent.view("one", f.id), false);
  await f.start();
  await f.settle();
  assert.ok(f.make().get("one", f.id).pi);
  assert.equal("pi" in f.agent.view("one", f.id), false);
  assert.equal(
    JSON.stringify(f.events).includes("test-session-only-key"),
    false,
  );
  assert.equal(
    readFileSync(join(f.internal, "threads", f.id + ".json"), "utf8").includes(
      "test-session-only-key",
    ),
    false,
  );
});
test("Pi routes exact file writes and hash revisions through existing app tools and reports usage", async (t) => {
  const f = fixture(t);
  f.setRun(async (_r, _s, on) => {
    await tool(
      on,
      "file_write",
      { path: "hello.txt", text: "hello", expectedHash: null },
      "create",
    );
    await checkpoint(on, response());
  });
  await f.start();
  assert.equal((await f.settle()).state, "done");
  f.setRun(async (request, _s, on) => {
    assert.ok(request.messages.some((m) => m.role === "toolResult"));
    const read = (await tool(
      on,
      "file_read",
      { path: "hello.txt" },
      "read",
    )) as any;
    await tool(
      on,
      "file_write",
      { path: "hello.txt", text: "updated", expectedHash: read.hash },
      "update",
    );
    await checkpoint(on, response());
  });
  await f.start(f.agent, "Revise it");
  const saved = await f.settle();
  assert.equal(saved.state, "done");
  assert.equal(readFileSync(join(f.root.path, "hello.txt"), "utf8"), "updated");
  assert.ok(saved.usage!.estimatedCost > 0);
  assert.ok(saved.steps.includes("Saving the project document"));
});
test("Plan and read-only permissions withhold writes, including a forged worker call", async (t) => {
  const f = fixture(t);
  f.agent.configureThread("one", f.id, true);
  f.setRun(async (request, _s, on) => {
    assert.equal(
      request.tools.some((x) => x.name === "file_write"),
      false,
    );
    await tool(on, "file_write", {
      path: "forbidden.txt",
      text: "no",
      expectedHash: null,
    });
  });
  await f.start();
  assert.equal((await f.settle()).state, "interrupted");
  assert.equal(existsSync(join(f.root.path, "forbidden.txt")), false);
  assert.equal(f.agent.access("one", f.id).filesWrite, false);
});
test("Stop preserves partial text and rejects late writes even when the runner ignores abort", async (t) => {
  const f = fixture(t);
  let release!: () => void, late: Promise<unknown> | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.setRun(async (_r, signal, on) => {
    await on({ type: "text", text: "Partial answer" });
    await gate;
    assert.equal(signal.aborted, true);
    late = tool(on, "file_write", {
      path: "late.txt",
      text: "no",
      expectedHash: null,
    });
    await assert.rejects(late, /Cancelled/);
  });
  await f.start();
  await until(() => !!f.agent.get("one", f.id).liveText);
  f.agent.cancel("one", f.id);
  release();
  await until(() => !!late);
  assert.equal(f.agent.get("one", f.id).state, "cancelled");
  assert.match(
    f.agent.get("one", f.id).messages.at(-2)!.text,
    /Partial answer/,
  );
  assert.equal(existsSync(join(f.root.path, "late.txt")), false);
});
test("grant changes stop Pi and prevent reuse of previously granted context", async (t) => {
  const f = fixture(t);
  f.setRun(async (_r, _s, on) => {
    const before = f.agent.permissions("one");
    f.agent.setPermissions(
      "one",
      { ...before.values, files: "none" },
      before.revision,
    );
    await assert.rejects(
      tool(on, "file_read", { path: "private.txt" }),
      /Cancelled/,
    );
  });
  await f.start();
  assert.equal((await f.settle()).state, "cancelled");
  f.setRun(async (request, _signal, on) => {
    assert.equal(request.messages.length, 0);
    assert.equal(
      request.tools.some((t) => ["file_read", "file_write"].includes(t.name)),
      false,
    );
    await checkpoint(on, response());
  });
  await f.start();
  assert.equal((await f.settle()).state, "done");
});
test("Pi keeps its window model when the global default changes", async (t) => {
  const f = fixture(t);
  await f.start();
  await f.settle();
  f.agent.selectProvider("openrouter", "x-ai/grok-4.6");
  await f.start();
  await f.settle();
  assert.equal(f.requests.at(-1)!.selection.provider, "anthropic");
  f.close();
  await assert.rejects(f.start(), /associated agent window/);
});
test("read-only grants allow Pi reads but never expose file writes", async (t) => {
  const f = fixture(t);
  const before = f.agent.permissions("one");
  f.agent.setPermissions(
    "one",
    { ...before.values, files: "read" },
    before.revision,
  );
  f.setRun(async (request, _s, on) => {
    assert.ok(request.tools.some((tool) => tool.name === "file_read"));
    assert.equal(
      request.tools.some((tool) => tool.name === "file_write"),
      false,
    );
    await checkpoint(on, response());
  });
  await f.start();
  assert.equal((await f.settle()).state, "done");
});
test("a stopped task without a provider checkpoint can explicitly retry its original request", async (t) => {
  const f = fixture(t);
  await f.start();
  await f.settle();
  const path = join(f.internal, "threads", f.id + ".json");
  const saved = JSON.parse(readFileSync(path, "utf8"));
  saved.state = "interrupted";
  saved.pi.messages = [];
  saved.pi.actions = {};
  writeFileSync(path, JSON.stringify(saved));
  const reloaded = f.make();
  f.setRun(async (request, _s, on) => {
    assert.equal(request.prompt, "Create a file");
    await checkpoint(on, response());
  });
  await reloaded.resumePi("one", f.id);
  assert.equal((await f.settle(reloaded)).state, "done");
});
test("resume after a worker crash uses the saved tool receipt without repeating the write", async (t) => {
  const f = fixture(t);
  let writes = 0;
  const original = f.folders.write.bind(f.folders);
  t.mock.method(f.folders, "write", (...args: Parameters<typeof original>) => {
    writes++;
    return original(...args);
  });
  f.setRun(async (_r, _s, on) => {
    await tool(
      on,
      "file_write",
      { path: "once.txt", text: "once", expectedHash: null },
      "once",
      false,
    );
    throw new Error("Worker exited");
  });
  await f.start();
  assert.equal((await f.settle()).state, "interrupted");
  const reloaded = f.make();
  f.setRun(async (request, _s, on) => {
    assert.equal(request.prompt, undefined);
    const result = request.messages.at(-1)!;
    assert.equal(result.role, "toolResult");
    assert.equal((result as any).isError, false);
    await checkpoint(on, response());
  });
  await reloaded.resumePi("one", f.id);
  assert.equal((await f.settle(reloaded)).state, "done");
  assert.equal(writes, 1);
});
test("an unsent follow-up survives interruption after an earlier completed response", async (t) => {
  const f = fixture(t);
  await f.start();
  await f.settle();
  const path = join(f.internal, "threads", f.id + ".json");
  const saved = JSON.parse(readFileSync(path, "utf8"));
  saved.state = "interrupted";
  saved.lastRequest = "This follow-up has not reached Pi yet";
  saved.pi.pendingPrompt = saved.lastRequest;
  saved.messages.push({ role: "user", text: saved.lastRequest });
  writeFileSync(path, JSON.stringify(saved));
  const reloaded = f.make();
  f.setRun(async (request, _s, on) => {
    assert.equal(request.prompt, saved.lastRequest);
    assert.equal(request.messages.at(-1)?.role, "assistant");
    await checkpoint(on, response());
  });
  await reloaded.resumePi("one", f.id);
  const result = await f.settle(reloaded);
  assert.equal(result.state, "done");
  assert.equal(result.pi!.pendingPrompt, undefined);
});
for (const conflict of [false, true])
  test(`restart reconciles an uncertain write${conflict ? " and preserves a subsequent user edit" : " from its content hash"}`, async (t) => {
    const f = fixture(t);
    f.setRun(async (_r, _s, on) => {
      await tool(
        on,
        "file_write",
        { path: "once.txt", text: "once", expectedHash: null },
        "once",
        false,
      );
      throw new Error("Worker exited");
    });
    await f.start();
    await f.settle();
    const path = join(f.internal, "threads", f.id + ".json");
    const saved = JSON.parse(readFileSync(path, "utf8"));
    saved.pi.actions.once.state = "intent";
    delete saved.pi.actions.once.result;
    writeFileSync(path, JSON.stringify(saved));
    if (conflict) writeFileSync(join(f.root.path, "once.txt"), "user edit");
    const reloaded = f.make();
    f.setRun(async (request, _s, on) => {
      assert.match(JSON.stringify(request.messages.at(-1)), /recovered/);
      await checkpoint(on, response());
    });
    await reloaded.resumePi("one", f.id);
    const result = await f.settle(reloaded);
    assert.equal(result.state, conflict ? "interrupted" : "done");
    assert.equal(
      readFileSync(join(f.root.path, "once.txt"), "utf8"),
      conflict ? "user edit" : "once",
    );
    if (conflict) assert.match(result.messages.at(-1)!.text, /file changed/);
  });
test("required questions pause Pi and accept only the current one-use answer", async (t) => {
  const f = fixture(t);
  f.setRun(async (_r, _s, on) => {
    const result = await tool(
      on,
      "request_input",
      { prompt: "Which title?" },
      "question",
    );
    assert.deepEqual(result, { answer: "My title" });
    await checkpoint(on, response());
  });
  await f.start();
  await until(() => f.agent.get("one", f.id).state === "blocked");
  const id = f.agent.get("one", f.id).block!.id;
  f.agent.resume("one", f.id, id, "My title");
  assert.throws(
    () => f.agent.resume("one", f.id, id, "Again"),
    /no longer active/,
  );
  assert.equal((await f.settle()).state, "done");
});

test("legacy conversations are ignored without changing their saved bytes or workspace content", async (t) => {
  const f = fixture(t);
  const path = join(f.internal, "threads/legacy.json");
  const raw = JSON.stringify({
    ...f.agent.get("one", f.id),
    id: "legacy",
    version: 1,
    runtime: "standard",
    messages: [{ role: "user", text: "Old context must not be sent" }],
  });
  writeFileSync(path, raw);
  writeFileSync(join(f.root.path, "keep.txt"), "keep");
  const reloaded = f.make();
  assert.equal(reloaded.keepThreadWindow("one", "legacy"), false);
  assert.equal(
    reloaded.list("one").some((x) => x.id === "legacy"),
    false,
  );
  assert.throws(() => reloaded.get("one", "legacy"), /preserved/);
  await f.start(reloaded);
  await f.settle(reloaded);
  assert.equal(
    JSON.stringify(f.requests).includes("Old context must not be sent"),
    false,
  );
  assert.equal(readFileSync(path, "utf8"), raw);
  assert.equal(readFileSync(join(f.root.path, "keep.txt"), "utf8"), "keep");
});
test("restoration keeps unloaded and damaged Pi windows available for normal recovery", (t) => {
  const f = fixture(t);
  const saved = { ...f.agent.get("one", f.id), id: "unloaded" };
  writeFileSync(
    join(f.internal, "threads/unloaded.json"),
    JSON.stringify(saved),
  );
  assert.equal(f.agent.keepThreadWindow("one", "unloaded"), true);
  assert.equal(f.agent.get("one", "unloaded").id, "unloaded");
  writeFileSync(join(f.internal, "threads/damaged.json"), "{broken");
  assert.equal(f.agent.keepThreadWindow("one", "damaged"), true);
  assert.throws(() => f.agent.get("one", "damaged"), /preserved/);
  assert.equal(f.agent.keepThreadWindow("one", "missing"), true);
  assert.throws(() => f.agent.get("one", "missing"));
  assert.equal(f.agent.keepThreadWindow("one", "../escape"), false);
  assert.equal(f.agent.keepThreadWindow("two", "unloaded"), false);
});
test("missing browser adapters, invalid artifacts and Sample mode reject before any provider request", async (t) => {
  const f = fixture(t);
  for (const extra of [
    { browserWindowId: "page" },
    { sourceWindowId: "page" },
    { artifactId: "image" },
    { mode: "sample" },
  ])
    await assert.rejects(
      f.agent.start({
        workspaceId: "one",
        threadId: f.id,
        text: "Inspect this",
        ...extra,
      }),
      /not available|Browser tools are not connected|Banner history is unavailable/,
    );
  await assert.rejects(
    f.agent.start({ workspaceId: "one", text: "Hello" }),
    /Open an Agent Window/,
  );
  assert.equal(f.requests.length, 0);
  assert.equal(f.agent.get("one", f.id).messages.length, 0);
});
test("a legacy speech key does not enable billed OpenAI agent access or trigger provider substitution", async (t) => {
  const f = fixture(t);
  writeFileSync(
    join(f.internal, "intelligence.json"),
    JSON.stringify({
      version: 1,
      provider: "openai",
      models: { openai: "gpt-5.6-luna" },
    }),
  );
  const preserved = Buffer.from("opaque-existing-key");
  writeFileSync(join(f.internal, "secrets.bin"), preserved);
  // Construct directly so the fixture does not deliberately select Anthropic.
  const agent = new AgentRuntime(
    f.internal,
    f.folders,
    (ws) => ws === "one",
    () => {},
    async () => assert.fail("No provider fallback"),
  );
  await assert.rejects(
    agent.start({
      workspaceId: "one",
      threadId: agent.createThread("one").threadId,
      text: "Hello",
    }),
    /Connect an OpenAI API key/,
  );
  assert.equal(agent.speechConfigured(), true);
  assert.deepEqual(readFileSync(join(f.internal, "secrets.bin")), preserved);
});
test("Plan cannot be changed during a run and required answers still obey input limits", async (t) => {
  const f = fixture(t);
  f.setRun(async (_r, _s, on) => {
    await tool(on, "request_input", { prompt: "Name?" });
    await checkpoint(on, response());
  });
  await f.start();
  await until(() => f.agent.get("one", f.id).state === "blocked");
  assert.throws(
    () => f.agent.configureThread("one", f.id, true),
    /Finish or stop/,
  );
  const id = f.agent.get("one", f.id).block!.id;
  assert.throws(() => f.agent.resume("one", f.id, id, " "), /Enter a request/);
  assert.throws(
    () => f.agent.resume("one", f.id, id, "x".repeat(8001)),
    /8,000/,
  );
  f.agent.resume("one", f.id, id, "Valid");
  assert.equal((await f.settle()).state, "done");
});
test("context snapshots match the actual Pi input and omit private reasoning", async (t) => {
  const f = fixture(t);
  f.setRun(async (_r, _s, on) => {
    await checkpoint(
      on,
      response([
        {
          type: "thinking",
          thinking: "private reasoning",
          thinkingSignature: "signature",
        },
        { type: "text", text: "Answer" },
      ]),
    );
  });
  await f.start();
  await f.settle();
  await f.start(f.agent, "Follow-up");
  const result = await f.settle();
  const context = f.agent.context("one", f.id, result.runId!);
  assert.equal(context.payload!.pendingUserMessage, "Follow-up");
  assert.equal(JSON.stringify(context).includes("private reasoning"), false);
  assert.equal(JSON.stringify(context).includes("signature"), false);
  assert.equal(
    JSON.stringify(context).includes("test-session-only-key"),
    false,
  );
  assert.deepEqual(context.payload!.tools, f.requests.at(-1)!.tools);
  assert.equal(context.payload!.instructions, f.requests.at(-1)!.instructions);
});
for (const state of ["missing", "disconnected"] as const)
  test(`Pi chat works with a ${state} folder and never exposes file tools`, async (t) => {
    const f = fixture(t);
    if (state === "missing") rmSync(f.root.path, { recursive: true });
    else f.folders.disconnect("one");
    f.setRun(async (request, _s, on) => {
      assert.equal(
        request.tools.some((t) =>
          ["files_list", "file_read", "file_write"].includes(t.name),
        ),
        false,
      );
      await checkpoint(on, response());
    });
    await f.start();
    assert.equal((await f.settle()).state, "done");
  });
test("permission revocation at the file commit boundary prevents overwriting user content", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.root.path, "protected.txt"), "original");
  const original = f.folders.write.bind(f.folders);
  t.mock.method(f.folders, "write", (...args: Parameters<typeof original>) => {
    const p = f.agent.permissions("one");
    f.agent.setPermissions("one", { ...p.values, files: "none" }, p.revision);
    return original(...args);
  });
  f.setRun(async (_r, _s, on) => {
    const read = (await tool(
      on,
      "file_read",
      { path: "protected.txt" },
      "read",
    )) as any;
    await tool(
      on,
      "file_write",
      { path: "protected.txt", text: "replacement", expectedHash: read.hash },
      "write",
    );
  });
  await f.start();
  assert.equal((await f.settle()).state, "cancelled");
  assert.equal(
    readFileSync(join(f.root.path, "protected.txt"), "utf8"),
    "original",
  );
});

test("deadline preserves partial output and rejects completion arriving after timeout", async (t) => {
  const f = fixture(t);
  let release!: () => void, finished!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    done = new Promise<void>((r) => (finished = r));
  f.setRun(async (_r, _s, on) => {
    await on({ type: "text", text: "Partial before timeout" });
    await gate;
    await assert.rejects(checkpoint(on, response()), /Cancelled/);
    finished();
  });
  await f.start();
  await until(() => !!f.agent.get("one", f.id).liveText);
  const run = (f.agent as any).runs.get(f.id);
  (f.agent as any).timeout(run);
  release();
  await done;
  const result = f.agent.get("one", f.id);
  assert.equal(result.state, "failed");
  assert.match(result.messages.at(-2)!.text, /Partial before timeout/);
  assert.match(result.messages.at(-1)!.text, /timed out/);
});

test("per-window model switch preserves history, records a marker and leaves default unchanged", async (t) => {
  const f = fixture(t);
  await f.start();
  await f.settle();
  f.agent.saveKey("test-openrouter-session", true, "openrouter");
  f.agent.selectThreadModel("one", f.id, "openrouter", "x-ai/grok-4.6");
  assert.equal(f.agent.settings().provider, "anthropic");
  assert.equal(
    f.agent.view("one", f.id).pendingSelection?.provider,
    "openrouter",
  );
  f.setRun(async (request, _signal, on) => {
    assert.equal(request.selection.provider, "openrouter");
    assert.ok(request.messages.length > 0);
    await checkpoint(on, {
      ...response(),
      provider: "openrouter",
      model: "x-ai/grok-4.6",
    });
  });
  await f.start(f.agent, "Continue with this model");
  const result = await f.settle();
  assert.equal(result.state, "done");
  assert.equal(result.selection?.provider, "openrouter");
  assert.equal(result.pendingSelection, undefined);
  assert.ok(
    result.messages.some(
      (m) => m.role === "system" && m.text.includes("OpenRouter"),
    ),
  );
  assert.equal(
    f.agent.get("one", f.agent.createThread("one").threadId).selection
      ?.provider,
    "anthropic",
  );
});

test("selecting a model during work defers the change until the next message", async (t) => {
  const f = fixture(t);
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.setRun(async (_request, _signal, on) => {
    await waiting;
    await checkpoint(on, response());
  });
  await f.start();
  await until(() => f.requests.length === 1);
  f.agent.selectThreadModel("one", f.id, "anthropic", "claude-opus-5");
  assert.equal(f.agent.get("one", f.id).selection?.model, "claude-sonnet-5");
  release();
  await f.settle();
  assert.equal(
    f.agent.get("one", f.id).pendingSelection?.model,
    "claude-opus-5",
  );
  f.setRun(async (request, _signal, on) => {
    assert.equal(request.selection.model, "claude-opus-5");
    await checkpoint(on, { ...response(), model: "claude-opus-5" });
  });
  await f.start(f.agent, "Next");
  assert.equal((await f.settle()).state, "done");
});

test("thinking effort persists per conversation, reaches Pi and resets for a new model", async (t) => {
  const f = fixture(t);
  f.agent.selectThreadReasoning("one", f.id, "high");
  assert.equal(f.make().get("one", f.id).reasoning, "high");
  await f.start();
  await f.settle();
  assert.equal(f.requests.at(-1)?.reasoning, "high");
  assert.throws(
    () => f.agent.selectThreadReasoning("one", f.id, "invalid"),
    /supported/,
  );
  f.agent.selectThreadModel("one", f.id, "openrouter", "moonshotai/kimi-k3");
  assert.equal(f.agent.get("one", f.id).reasoning, undefined);
  assert.throws(
    () => f.agent.selectThreadReasoning("one", f.id, "medium"),
    /supported/,
  );
  f.agent.selectThreadReasoning("one", f.id, "max");
  assert.equal(f.agent.get("one", f.id).reasoning, "max");
});

test("Canvas research branches retain a bounded read-only scope and cannot recursively delegate", async (t) => {
  const f = fixture(t);
  (f.agent as any).environment = {
    browser: {
      owns: (ws: string, id?: string) =>
        ws === "one" && (!id || ["source-a", "brief"].includes(id)),
    },
  };
  const args = {
    requestId: "alternative-1",
    purpose: "Explore a train alternative",
    windowIds: ["source-a", "brief"],
  };
  const child = f.agent.canvasBranch("one", f.id, args);
  assert.deepEqual(f.agent.canvasBranch("one", f.id, args), child);
  assert.throws(
    () =>
      f.agent.canvasBranch("one", f.id, {
        ...args,
        purpose: "Conflicting purpose",
      }),
    /different inputs/,
  );
  assert.throws(
    () =>
      f.agent.canvasBranch("one", child.threadId, {
        ...args,
        requestId: "nested",
      }),
    /cannot create/,
  );
  assert.throws(
    () =>
      f.agent.canvasBranch("one", f.id, {
        ...args,
        requestId: "foreign",
        windowIds: ["not-owned"],
      }),
    /owned input/,
  );
  const preview = f.agent.contextPreview("one", child.threadId);
  const names = preview.payload.tools.map((tool: any) => tool.name);
  assert.ok(names.includes("trip_read"));
  assert.ok(names.includes("page_read"));
  assert.ok(!names.includes("file_read"));
  assert.ok(!names.includes("file_write"));
  assert.ok(!names.includes("canvas_branch"));
  assert.ok(!names.includes("window_open"));
  await assert.rejects(
    f.agent.start({
      workspaceId: "one",
      threadId: child.threadId,
      text: "Read something else",
      sourceWindowId: "not-owned",
    }),
    /allowed windows/,
  );
  const loaded = f.make();
  assert.deepEqual(loaded.get("one", child.threadId).canvasScope, {
    purpose: args.purpose,
    windowIds: args.windowIds,
    parentThreadId: f.id,
  });
});

test("Pi system messages never become project history or restored tool grants", () => {
  const internal = {
    role: "system",
    content: "old instructions",
    timestamp: 1,
    toolsAdded: [
      {
        name: "file_write",
        description: "Old permission",
        parameters: { type: "object" },
      },
    ],
  } as const;
  const messages: Message[] = [
    { ...internal, toolsAdded: [...internal.toolsAdded] },
    { role: "user", content: "hello", timestamp: 2 },
  ];
  assert.throws(() => piMessage(internal), /Invalid Pi message/);
  assert.deepEqual(piConversation(messages), [
    { role: "user", content: "hello" },
  ]);
  assert.deepEqual(piContextMessages(messages), [
    { role: "user", content: "hello" },
  ]);
});
