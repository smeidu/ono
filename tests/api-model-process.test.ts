import test from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { PiProcesses } from "../src/main/pi-process";
import { apiModel } from "../src/main/api-models";
import { apiProviders } from "../src/shared/intelligence";

const targets = {
  openai: ["gpt-test-future", "https://api.openai.com/v1/responses"],
  anthropic: ["claude-test-future", "https://api.anthropic.com/v1/messages"],
  google: [
    "gemini-9-flash",
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-9-flash:streamGenerateContent",
  ],
  azure: ["my-deployment", "https://test.openai.azure.com/openai/v1/responses"],
  deepseek: [
    "deepseek-test-future",
    "https://api.deepseek.com/chat/completions",
  ],
  openrouter: ["acme/future", "https://openrouter.ai/api/v1/chat/completions"],
};

// These run the bundled Pi worker and real SDK serializers. The child has no
// access to parent environment credentials and never makes a network request.
test("every API transport can stream a newly discovered ID", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ono-apis-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const worker = join(dir, "worker.cjs");
  if (process.env.ONO_CHECK_BUILT_WORKER === "1") {
    // Use Electron Vite's real split chunks, including lazy SDK imports.
    writeFileSync(
      worker,
      `require(${JSON.stringify(resolve("out/main/pi-worker.js"))});`,
    );
  } else
    await build({
      entryPoints: [resolve("src/main/pi-worker.ts")],
      outfile: worker,
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      logLevel: "silent",
    });
  writeFileSync(
    join(dir, "fixture.cjs"),
    `
const assert = require("node:assert/strict");
const [provider,id,endpoint]=process.argv.slice(2);
globalThis.fetch=async (url,options)=>{
 try{
  const path = new URL(url);
  assert.equal(path.origin+path.pathname,endpoint);
  const headers=new Headers(options.headers);
  const name=provider==="google"?"x-goog-api-key":provider==="anthropic"?"x-api-key":"authorization";
  assert.equal(headers.get(name),(name==="authorization"?"Bearer ":"")+"synthetic-test-"+provider);
  assert.equal(options.redirect,"error");
  const body=JSON.parse(options.body);
  assert.match(JSON.stringify(body.tools), /file_read/);
  if(provider!=="google")assert.equal(body.model,id);
  const stream=events=>new Response(events.map(e=>(provider==="anthropic"?"event: "+e.type+"\\n":"")+"data: "+(typeof e==="string"?e:JSON.stringify(e))+"\\n\\n").join(""),{headers:{"Content-Type":"text/event-stream"}});
  if(provider==="google")return stream([{candidates:[{index:0,finishReason:"STOP",content:{role:"model",parts:[{text:"Connected"}]}}],usageMetadata:{promptTokenCount:3,candidatesTokenCount:2,totalTokenCount:5}}]);
  if(provider==="anthropic")return stream([
    {type:"message_start",message:{id:"m1",type:"message",role:"assistant",model:id,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:12,output_tokens:0}}},
    {type:"content_block_start",index:0,content_block:{type:"text",text:""}},
    {type:"content_block_delta",index:0,delta:{type:"text_delta",text:"Connected"}},
    {type:"content_block_stop",index:0},
    {type:"message_delta",delta:{stop_reason:"end_turn",stop_sequence:null},usage:{output_tokens:5}},
    {type:"message_stop"}
  ]);
  if(provider==="deepseek" || provider==="openrouter")return stream([
    {choices:[{index:0,delta:{role:"assistant",content:"Connected"},finish_reason:null}]},
    {choices:[{index:0,delta:{},finish_reason:"stop"}],usage:{prompt_tokens:2,completion_tokens:1,total_tokens:3}},"[DONE]"
  ]);
  const message = {id:"m1",type:"message",role:"assistant",content:[{type:"output_text",text:"Connected",annotations:[]}]};
  return stream([
    {type:"response.created",response:{id:"r1",status:"in_progress"}},
    {type:"response.output_item.added",output_index:0,item:{...message,content:[]}},
    {type:"response.content_part.added",output_index:0,content_index:0,part:{type:"output_text",text:"",annotations:[]}},
    {type:"response.output_text.delta",output_index:0,content_index:0,delta:"Connected"},
    {type:"response.output_item.done",output_index:0,item:message},
    {type:"response.completed",response:{id:"r1",status:"completed",output:[message],usage:{input_tokens:2,output_tokens:1,total_tokens:3}}}
  ]);
 }catch (e){console.error(e.message);throw e;}
};
require("./worker.cjs");
`,
  );
  for (const provider of apiProviders)
    await t.test(provider, async (t) => {
      const [model, endpoint] = targets[provider];
      const processes = new PiProcesses(() => {
        const child = fork(
          join(dir, "fixture.cjs"),
          [provider, model, endpoint],
          {
            stdio: ["ignore", "ignore", "inherit", "ipc"],
            execArgv: [],
            env: {},
          },
        );
        return Object.assign(child, {
          postMessage: (v: unknown) => child.send(v as any),
        });
      });
      t.after(() => processes.dispose());
      const events: any[] = [];
      await processes.run(
        {
          runId: "new-api-test",
          selection: {
            provider,
            model,
            ...(provider === "azure"
              ? { azureBaseUrl: "https://test.openai.azure.com/openai/v1" }
              : {}),
          },
          apiModel: apiModel(provider, { id: model }),
          key: "synthetic-test-" + provider,
          messages: [],
          prompt: "hi",
          tools: [
            {
              name: "file_read",
              description: "Read a project file.",
              parameters: {
                type: "object",
                properties: { path: { type: "string" } },
                required: ["path"],
                additionalProperties: false,
              },
            },
          ],
          instructions: "Reply briefly.",
        },
        AbortSignal.timeout(15000),
        async (e) => {
          events.push(e);
        },
      );
      assert.ok(
        events.some((e) => e.type === "text" && e.text === "Connected"),
      );
      const reply = events.find(
        (e) => e.type === "message" && e.message.role === "assistant",
      )?.message;
      assert.equal(reply.model, model);
      assert.equal(reply.provider, provider);
      assert.equal(reply.stopReason, "stop");
    });
});
