import test from "node:test";
import assert from "node:assert/strict";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LMStudioConnection, parseLocalModels } from "../src/main/lmstudio";
import { localBaseUrl, localModelId } from "../src/shared/local-models";
import { ProviderSettings } from "../src/main/provider-settings";
import { piSession } from "../src/main/pi-session";
import { localInferenceFetch } from "../src/main/local-inference-fetch";

const model = "qwen/qwen3.6-35b-a3b";
const list = { data: [{ id: "embedding-model" }, { id: model }] };
const native = {
  models: [
    { key: "embedding-model", type: "embedding" },
    {
      key: model,
      type: "llm",
      display_name: "Qwen3.6 35B-A3B",
      max_context_length: 262144,
      loaded_instances: [{ id: model, config: { context_length: 32768 } }],
      capabilities: { vision: true, trained_for_tool_use: true },
    },
  ],
};
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) =>
    Buffer.from(Buffer.from(s).map((b) => b ^ 0x55)),
  decryptString: (b: Buffer) => Buffer.from(b.map((n) => n ^ 0x55)).toString(),
};
async function server(
  t: any,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
) {
  const srv = createServer(handler);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  return `http://127.0.0.1:${(srv.address() as any).port}/v1`;
}
function folder(t: any) {
  const path = mkdtempSync(join(tmpdir(), "ono-lmstudio-settings-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
test("local addresses cannot send context or tokens to a remote server or URL credentials", () => {
  assert.equal(
    localBaseUrl("http://localhost:1234"),
    "http://127.0.0.1:1234/v1",
  );
  assert.equal(localBaseUrl("http://[::1]:1234/v1/"), "http://[::1]:1234/v1");
  for (const url of [
    "https://example.com",
    "http://192.168.1.2:1234",
    "http://127.0.0.1.example.com",
    "http://user:password@localhost:1234",
    "http://localhost:1234/v1?key=secret",
    "http://localhost:1234/api/v1",
    "http://localhost:1234/#remote",
    "file:///tmp/model",
  ])
    assert.throws(() => localBaseUrl(url));
  assert.throws(() => localModelId("qwen\nother"));
});
test("model discovery excludes embeddings and uses loaded context instead of advertised maximum", () => {
  assert.deepEqual(parseLocalModels(list, native), [
    {
      id: model,
      label: "Qwen3.6 35B-A3B",
      contextWindow: 32768,
      contextKnown: true,
      loaded: true,
      vision: true,
      toolUse: true,
    },
  ]);
  const unknown = parseLocalModels({ data: [{ id: "custom model" }] })[0];
  assert.equal(unknown.contextWindow, 8192);
  assert.equal(unknown.contextKnown, false);
  assert.equal(unknown.vision, false);
  assert.equal(
    parseLocalModels(
      { data: [{ id: model }] },
      { models: [{ key: model, loaded_instances: "invalid" }] },
    )[0].loaded,
    false,
  );
  assert.throws(() => parseLocalModels({ models: [] }));
});
test("keyless connection, dynamic selection and local metadata survive relaunch without touching cloud credentials", async (t) => {
  const dir = folder(t);
  const url = await server(t, (req, res) => {
    assert.equal(req.headers.authorization, undefined);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(req.url === "/v1/models" ? list : native));
  });
  const p = new ProviderSettings(dir, storage);
  p.saveKey("anthropic", "synthetic-cloud-key", false);
  await p.local.connect({ baseUrl: url });
  assert.equal(p.selection().provider, "anthropic");
  p.select("lmstudio", model);
  assert.deepEqual(p.selection(), {
    provider: "lmstudio",
    model,
    localBaseUrl: url,
  });
  assert.equal(p.key("lmstudio"), "");
  assert.equal(p.key("anthropic"), "synthetic-cloud-key");
  assert.equal(existsSync(join(dir, "lmstudio-token.bin")), false);
  assert.throws(() => p.select("lmstudio", "made-up-model"), /reported/);
  const next = new ProviderSettings(dir, storage);
  assert.deepEqual(next.selection(), p.selection());
  assert.equal(next.local.status().state, "not-tested");
  assert.equal(next.local.status().configured, true);
  assert.equal(next.local.runtime(model).model.vision, true);
  const session = piSession(undefined, p.selection(), "revision", "root");
  assert.throws(
    () =>
      piSession(
        session,
        { ...p.selection(), localBaseUrl: "http://127.0.0.1:9999/v1" },
        "revision",
        "root",
      ),
    /original model/,
  );
  assert.throws(
    () => next.local.runtime(model, "http://127.0.0.1:9999/v1"),
    /different local server/,
  );
});
test("optional tokens remain encrypted and are not reused for another server", async (t) => {
  const dir = folder(t);
  const token = "synthetic-local-token";
  const url = await server(t, (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401);
      res.end("private server text");
      return;
    }
    res.end(JSON.stringify(req.url === "/v1/models" ? list : native));
  });
  const local = new LMStudioConnection(dir, storage);
  await assert.rejects(local.connect({ baseUrl: url }), /valid API key/);
  await local.connect({ baseUrl: url, token });
  assert.equal(new LMStudioConnection(dir, storage).token(), token);
  assert.ok(
    !readFileSync(join(dir, "lmstudio-token.bin")).includes(Buffer.from(token)),
  );
  assert.ok(
    !readFileSync(join(dir, "lmstudio.json")).includes(Buffer.from(token)),
  );
  assert.ok(!JSON.stringify(local.status()).includes(token));
  let leaked = false;
  const other = await server(t, (req, res) => {
    leaked ||= !!req.headers.authorization;
    res.end(JSON.stringify(req.url === "/v1/models" ? list : native));
  });
  await local.connect({ baseUrl: other });
  assert.equal(leaked, false);
  assert.equal(local.token(), "");
});
test("session tokens expire on relaunch while settings remain editable and model list is preserved", async (t) => {
  const dir = folder(t);
  const url = await server(t, (_req, res) => res.end(JSON.stringify(list)));
  const p = new ProviderSettings(dir, {
    ...storage,
    isEncryptionAvailable: () => false,
  });
  await p.local.connect({
    baseUrl: url,
    token: "session-token",
    sessionOnly: true,
  });
  p.select("lmstudio", model);
  const next = new ProviderSettings(dir, storage);
  assert.equal(next.status().provider, "lmstudio");
  assert.equal(next.local.status().state, "token-needed");
  assert.equal(next.local.status().configured, false);
  assert.ok(next.local.status().models.length);
  assert.throws(() => next.local.token(), /again/);
});
test("failed draft connection preserves the working address and model; redirects are not followed", async (t) => {
  const local = new LMStudioConnection(folder(t), storage);
  const url = await server(t, (req, res) =>
    res.end(JSON.stringify(req.url === "/v1/models" ? list : native)),
  );
  await local.connect({ baseUrl: url });
  let reached = 0;
  const forbidden = await server(t, (_req, res) => {
    reached++;
    res.end("{}");
  });
  const redirect = await server(t, (_req, res) => {
    res.writeHead(302, { Location: `${forbidden}/models` });
    res.end();
  });
  await assert.rejects(local.connect({ baseUrl: redirect }), /Cannot reach/);
  assert.equal(local.status().baseUrl, url);
  assert.equal(local.runtime(model).model.id, model);
  assert.equal(reached, 0);
  await assert.rejects(
    localInferenceFetch(url)(`${redirect}/chat/completions`),
    /cannot leave/,
  );
  await assert.rejects(
    localInferenceFetch(redirect)(`${redirect}/chat/completions`),
  );
  assert.equal(reached, 0);
});

test("each run rechecks the loaded context, catches removed models and honors Stop", async (t) => {
  let context = 32768,
    missing = false;
  const url = await server(t, (req, res) => {
    const meta = structuredClone(native);
    (meta.models[1] as any).loaded_instances[0].config.context_length = context;
    res.end(
      JSON.stringify(
        req.url === "/v1/models" ? (missing ? { data: [] } : list) : meta,
      ),
    );
  });
  const local = new LMStudioConnection(folder(t), storage);
  await local.connect({ baseUrl: url });
  context = 4096;
  const current = await local.prepare(model, url, AbortSignal.timeout(1000));
  assert.equal(current.model.contextWindow, 4096);
  assert.equal(local.status().models[0].contextWindow, 32768);
  missing = true;
  await assert.rejects(
    local.prepare(model, url, AbortSignal.timeout(1000)),
    /no longer reports/,
  );
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(local.prepare(model, url, stopped.signal), /abort/i);
});

test("a newer connection check supersedes an older one without stale publication", async (t) => {
  let signalStarted!: () => void;
  const started = new Promise<void>((r) => {
    signalStarted = r;
  });
  const slow = await server(t, (_req, _res) => {
    signalStarted();
  });
  const fast = await server(t, (req, res) =>
    res.end(JSON.stringify(req.url === "/v1/models" ? list : native)),
  );
  const local = new LMStudioConnection(folder(t), storage);
  const old = local.connect({ baseUrl: slow }).catch((e) => e);
  await started;
  await local.connect({ baseUrl: fast });
  assert.ok((await old) instanceof Error);
  assert.equal(local.status().baseUrl, fast);
  assert.equal(local.status().state, "ready");
  assert.equal(local.status().models[0].id, model);
});

test("a plain OpenAI-compatible server needs no native model metadata or placeholder authorization", async (t) => {
  const local = new LMStudioConnection(folder(t), storage);
  const url = await server(t, (req, res) => {
    assert.equal(req.headers.authorization, undefined);
    if (req.url === "/v1/models") {
      res.end(
        JSON.stringify({
          data: [
            null,
            { id: "llama3:8b", type: "model", context_length: 16384 },
            { id: "embeddings:small" },
            { id: "chat/test", type: "chat" },
            { id: "audio", type: "audio" },
          ],
        }),
      );
    } else if (req.url === "/v1/chat/completions") res.end("ok");
    else {
      res.writeHead(404);
      res.end();
    }
  });
  const result = await local.connect({ baseUrl: url });
  assert.deepEqual(
    result.models.map((m) => m.id),
    ["chat/test", "llama3:8b"],
  );
  assert.equal(
    (await local.prepare("llama3:8b", url, AbortSignal.timeout(2000))).model
      .contextWindow,
    16384,
  );
  const response = await localInferenceFetch(url, false)(
    url + "/chat/completions",
    { headers: { Authorization: "Bearer placeholder" } },
  );
  assert.equal(await response.text(), "ok");
});
