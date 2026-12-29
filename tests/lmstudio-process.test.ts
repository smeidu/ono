import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fork } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { PiProcesses } from "../src/main/pi-process";
import type { PiRequest } from "../src/main/pi-protocol";

test("local Pi uses the real OpenAI-compatible stream and tool loop in an owned process", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ono-local-pi-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await build({
    entryPoints: [resolve("src/main/pi-worker.ts")],
    outfile: join(dir, "worker.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    logLevel: "silent",
  });
  let behavior: "tool" | "auth" | "context" | "stop" = "tool";
  const bodies: any[] = [];
  let closed = false;
  const server = createServer(async (req, res) => {
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(req.headers.authorization, "Bearer synthetic-local-token");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    bodies.push(body);
    assert.equal(body.model, "qwen/qwen3.6-35b-a3b");
    assert.equal(body.stream, true);
    assert.equal(body.store, undefined);
    assert.ok(body.max_tokens <= 8192);
    if (behavior === "auth") {
      res.writeHead(401);
      res.end('{"error":{"message":"private provider token detail"}}');
      return;
    }
    if (behavior === "context") {
      res.writeHead(400);
      res.end('{"error":{"message":"model context is too small"}}');
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const emit = (delta: any, finish_reason: string | null = null) =>
      res.write(
        `data: ${JSON.stringify({ id: "local-fixture", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
      );
    if (behavior === "stop") {
      res.on("close", () => {
        closed = true;
      });
      emit({ role: "assistant", content: "Partial response" });
      return;
    }
    const result = body.messages.find((m: any) => m.role === "tool");
    if (!result) {
      emit({
        role: "assistant",
        reasoning_content: "Read the permitted fixture first.",
      });
      emit({
        tool_calls: [
          {
            index: 0,
            id: "local_call_1",
            type: "function",
            function: { name: "file_read", arguments: '{"path":' },
          },
        ],
      });
      emit({
        tool_calls: [{ index: 0, function: { arguments: '"hello.txt"}' } }],
      });
      emit({}, "tool_calls");
    } else {
      assert.equal(result.tool_call_id, "local_call_1");
      assert.equal(JSON.parse(result.content).text, "Hello from the workspace");
      const call = body.messages.find((m: any) => m.tool_calls?.length);
      assert.equal(call.tool_calls[0].function.name, "file_read");
      emit({ role: "assistant", content: "Read the file. " });
      emit({ content: "Finished locally." }, "stop");
    }
    res.write(
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })}\n\n`,
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  const request: PiRequest = {
    runId: "local-run",
    selection: {
      provider: "lmstudio",
      model: "qwen/qwen3.6-35b-a3b",
      localBaseUrl: baseUrl,
    },
    local: {
      baseUrl,
      model: {
        id: "qwen/qwen3.6-35b-a3b",
        label: "Qwen3.6 35B-A3B",
        contextWindow: 32768,
        contextKnown: true,
        loaded: true,
        vision: false,
        toolUse: true,
      },
    },
    key: "synthetic-local-token",
    instructions: "Read the supplied workspace file, then finish.",
    messages: [],
    prompt: "Read hello.txt",
    tools: [
      {
        name: "file_read",
        description: "Read a permitted workspace file",
        parameters: {
          type: "object",
          properties: { path: { type: "string" } },
          required: ["path"],
        },
      },
    ],
  };
  function processes() {
    const children: ReturnType<typeof fork>[] = [];
    const exited: Promise<unknown>[] = [];
    const pool = new PiProcesses(() => {
      const child = fork(join(dir, "worker.cjs"), [], {
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        execArgv: [],
        env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir },
      });
      children.push(child);
      exited.push(new Promise((resolve) => child.once("exit", resolve)));
      return Object.assign(child, {
        postMessage: (value: any) => {
          child.send(value);
        },
      });
    });
    t.after(() => pool.dispose());
    return { pool, children, exited };
  }
  await t.test(
    "fragmented tool arguments, streamed reasoning and text complete with zero API cost",
    async () => {
      const { pool, exited } = processes();
      const events: any[] = [];
      await pool.run(request, AbortSignal.timeout(15_000), async (e) => {
        events.push(e);
        if (e.type === "tool") {
          assert.equal(e.name, "file_read");
          assert.deepEqual(e.args, { path: "hello.txt" });
          return { text: "Hello from the workspace", hash: "fixture-hash" };
        }
      });
      await Promise.all(exited);
      assert.equal(bodies.length, 2);
      assert.equal(events.filter((e) => e.type === "tool").length, 1);
      assert.equal(
        events
          .filter((e) => e.type === "text")
          .map((e) => e.text)
          .join(""),
        "Read the file. Finished locally.",
      );
      const messages = events
        .filter((e) => e.type === "message")
        .map((e) => e.message);
      assert.ok(messages.some((m) => m.role === "toolResult"));
      const final = messages.at(-1);
      assert.equal(final.provider, "lmstudio");
      assert.equal(final.stopReason, "stop");
      assert.equal(final.usage.cost.total, 0);
      assert.ok(final.usage.input > 0);
    },
  );
  await t.test(
    "authentication failure is actionable and never returns raw provider text",
    async () => {
      behavior = "auth";
      const { pool, exited } = processes();
      await assert.rejects(
        pool.run(
          { ...request, runId: "auth" },
          AbortSignal.timeout(10_000),
          async () => {},
        ),
        (e: Error) =>
          /local server rejected the API key/.test(e.message) &&
          !e.message.includes("private"),
      );
      await Promise.all(exited);
    },
  );
  await t.test(
    "local context failures tell users to check the loaded model",
    async () => {
      behavior = "context";
      const { pool, exited } = processes();
      await assert.rejects(
        pool.run(
          { ...request, runId: "context" },
          AbortSignal.timeout(10_000),
          async () => {},
        ),
        /enough context/,
      );
      await Promise.all(exited);
    },
  );
  await t.test(
    "Stop terminates an unfinished stream and its owned process",
    async () => {
      behavior = "stop";
      const { pool, children, exited } = processes();
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(), 10_000);
      try {
        await assert.rejects(
          pool.run(
            { ...request, runId: "stop" },
            controller.signal,
            async (e) => {
              if (e.type === "text") controller.abort();
            },
          ),
          /stopped/,
        );
        await Promise.all(exited);
        for (let i = 0; i < 50 && !closed; i++)
          await new Promise((r) => setTimeout(r, 10));
        assert.equal(closed, true);
        assert.ok(
          children.every(
            (child) => child.signalCode !== null || child.exitCode !== null,
          ),
        );
      } finally {
        clearTimeout(deadline);
      }
    },
  );
});
