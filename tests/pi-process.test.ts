import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { fork } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { PiProcesses, type PiProcess } from "../src/main/pi-process";
import type { PiRequest } from "../src/main/pi-protocol";

const request: PiRequest = {
  runId: "run-1",
  selection: { provider: "anthropic", model: "claude-sonnet-5" },
  key: "synthetic-test-key",
  instructions: "Read hello.txt then finish.",
  messages: [],
  prompt: "Read hello.txt",
  tools: [
    {
      name: "file_read",
      description: "Read file",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
    },
  ],
};
class FakeChild extends EventEmitter implements PiProcess {
  sent: any[] = [];
  postMessage(value: unknown) {
    this.sent.push(value);
  }
}
test("Stop before spawn sends no credential or request to the child; late events are ignored", async () => {
  const child = new FakeChild(),
    processes = new PiProcesses(() => child),
    controller = new AbortController();
  let calls = 0;
  const running = processes.run(request, controller.signal, async () => {
    calls++;
  });
  controller.abort();
  await assert.rejects(running, /stopped/);
  child.emit("spawn");
  child.emit("message", {
    type: "event",
    runId: "run-1",
    seq: 1,
    event: { type: "text", text: "late" },
  });
  child.emit("exit", 0);
  assert.equal(child.sent.length, 0);
  assert.equal(calls, 0);
});
test("Pi bridge rejects events from another run and raw provider failures remain private", async () => {
  const child = new FakeChild(),
    processes = new PiProcesses(() => child);
  const running = processes.run(
    request,
    new AbortController().signal,
    async () => assert.fail("must not dispatch"),
  );
  child.emit("spawn");
  child.emit("message", {
    type: "event",
    runId: "wrong",
    seq: 1,
    error: "synthetic-test-key",
    event: { type: "text", text: "unexpected" },
  });
  await assert.rejects(
    running,
    (e: Error) =>
      !e.message.includes("synthetic-test-key") &&
      /stopped unexpectedly/.test(e.message),
  );
  child.emit("exit", 1);
});
test("Stop during a host operation never acknowledges its delayed result", async () => {
  const child = new FakeChild(),
    processes = new PiProcesses(() => child),
    controller = new AbortController();
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const running = processes.run(request, controller.signal, async () => gate);
  child.emit("spawn");
  child.emit("message", {
    type: "event",
    runId: "run-1",
    seq: 1,
    event: { type: "text", text: "partial" },
  });
  controller.abort();
  finish();
  await assert.rejects(running, /stopped/);
  await new Promise((r) => setImmediate(r));
  assert.equal(child.sent.length, 1);
  child.emit("exit", 0);
});
test("built Pi worker runs the actual provider loop across IPC and is reaped on completion", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ono-pi-process-"));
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
  writeFileSync(
    join(dir, "fixture.cjs"),
    `
let turn = 0;
globalThis.fetch = async () => {
 const final = ++turn > 1;
 const events = [
  {type:'message_start',message:{id:'m'+turn,type:'message',role:'assistant',model:'claude-sonnet-5',content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:12,output_tokens:0}}},
  {type:'content_block_start',index:0,content_block:final?{type:'text',text:''}:{type:'tool_use',id:'c1',name:'file_read',input:{}}},
  {type:'content_block_delta',index:0,delta:final?{type:'text_delta',text:'Finished'}:{type:'input_json_delta',partial_json:JSON.stringify({path:'hello.txt'})}},
  {type:'content_block_stop',index:0},
  {type:'message_delta',delta:{stop_reason:final?'end_turn':'tool_use',stop_sequence:null},usage:{output_tokens:5}},
  {type:'message_stop'}
 ];
 return new Response(events.map(e=>'event: '+e.type+'\\ndata: '+JSON.stringify(e)+'\\n\\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
};
require('./worker.cjs');
`,
  );
  let child: ReturnType<typeof fork>;
  let reaped!: () => void;
  const exited = new Promise<void>((resolve) => {
    reaped = resolve;
  });
  const processes = new PiProcesses(() => {
    child = fork(join(dir, "fixture.cjs"), [], {
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      execArgv: [],
    });
    child.once("exit", reaped);
    return Object.assign(child, {
      postMessage: (value: any) => {
        child.send(value);
      },
    });
  });
  t.after(() => processes.dispose());
  const events: any[] = [];
  await processes.run(request, AbortSignal.timeout(15000), async (event) => {
    events.push(event);
    if (event.type === "tool") {
      assert.equal(event.name, "file_read");
      assert.deepEqual(event.args, { path: "hello.txt" });
      return { text: "Hello", hash: "fixture-hash" };
    }
  });
  await exited;
  assert.ok(events.some((e) => e.type === "text" && e.text === "Finished"));
  assert.ok(
    events.some((e) => e.type === "message" && e.message.role === "toolResult"),
  );
  assert.equal(events.filter((e) => e.type === "tool").length, 1);
});

test("ChatGPT worker uses main-process OAuth without a second credential store", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ono-codex-worker-"));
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
  const token = `e30.${Buffer.from(
    JSON.stringify({
      "https://api.openai.com/auth": { chatgpt_account_id: "fixture-account" },
    }),
  ).toString("base64url")}.fixture`;
  writeFileSync(
    join(dir, "fixture.cjs"),
    `
const assert = require('node:assert/strict');
globalThis.fetch = async (url, options) => {
  assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer ' + ${JSON.stringify(token)});
  assert.equal(new Headers(options.headers).get('chatgpt-account-id'), 'fixture-account');
  assert.equal(JSON.parse(new Headers(options.headers).get('content-encoding') === 'zstd' ? require('node:zlib').zstdDecompressSync(options.body).toString() : options.body).model, 'gpt-6.2-astra');
  const message = {id:'m1',type:'message',role:'assistant',content:[{type:'output_text',text:'Connected',annotations:[]}]};
  const events = [
    {type:'response.created',response:{id:'r1',status:'in_progress'}},
    {type:'response.output_item.added',output_index:0,item:{...message,content:[]}},
    {type:'response.content_part.added',output_index:0,content_index:0,part:{type:'output_text',text:'',annotations:[]}},
    {type:'response.output_text.delta',output_index:0,content_index:0,delta:'Connected'},
    {type:'response.output_item.done',output_index:0,item:message},
    {type:'response.completed',response:{id:'r1',status:'completed',output:[message],usage:{input_tokens:2,output_tokens:1,total_tokens:3}}}
  ];
  return new Response(events.map(e=>'data: '+JSON.stringify(e)+'\\n\\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
};
require('./worker.cjs');
`,
  );
  const processes = new PiProcesses(() => {
    const child = fork(join(dir, "fixture.cjs"), [], {
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      execArgv: [],
    });
    return Object.assign(child, {
      postMessage: (value: any) => child.send(value),
    });
  });
  t.after(() => processes.dispose());
  const events: any[] = [];
  await processes.run(
    {
      ...request,
      selection: { provider: "openai-codex", model: "gpt-6.2-astra" },
      chatgptModel: {
        id: "gpt-6.2-astra",
        label: "GPT-6.2 Astra",
        contextWindow: 1050000,
        maxTokens: 128000,
        input: ["text", "image"],
      },
      key: "initial-token-must-not-be-used",
      prompt: "test",
      tools: [],
    },
    AbortSignal.timeout(15000),
    async (event) => {
      events.push(event);
      if (event.type === "auth") return token;
    },
  );
  assert.equal(events.filter((e) => e.type === "auth").length, 1);
  assert.ok(events.some((e) => e.type === "text" && e.text === "Connected"));
  assert.ok(
    events.some((e) => e.type === "message" && e.message.stopReason === "stop"),
  );
});
