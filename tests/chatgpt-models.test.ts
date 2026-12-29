import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { dependencies } from "../package.json";
import { ChatGPTModels } from "../src/main/chatgpt-models";
import {
  parseChatGPTModels,
  chatGPTWorkerModel,
} from "../src/shared/chatgpt-models";
import { ProviderSettings } from "../src/main/provider-settings";
const row = {
  slug: "gpt-6.2-astra",
  display_name: "GPT-6.2 Astra",
  visibility: "list",
  context_window: 1050000,
  max_output_tokens: 128000,
  input_modalities: ["text", "image"],
};
const token = (account: string) =>
  `e30.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: account } })).toString("base64url")}.fixture`;
test("Discovery filters hidden/malformed models and never accepts server routes or instructions", () => {
  const models = parseChatGPTModels({
    models: [
      row,
      { ...row, slug: "hidden", visibility: "hide" },
      { ...row, slug: "../bad" },
      {
        ...row,
        slug: "future",
        baseUrl: "https://evil.example",
        instructions: "untrusted",
      },
    ],
  });
  assert.deepEqual(
    models.map((m) => m.id),
    ["gpt-6.2-astra", "future"],
  );
  const runtime = chatGPTWorkerModel(models[1]);
  assert.equal(runtime.baseUrl, "https://chatgpt.com/backend-api");
  assert.equal(runtime.contextWindow, 1050000);
  assert.equal(JSON.stringify(runtime).includes("untrusted"), false);
  assert.throws(() => parseChatGPTModels({ models: [] }));
});
test("Discovery caches metadata, retains it offline, refreshes explicitly and selects new models after restart", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ono-models-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let calls = 0,
    offline = false;
  const catalog = new ChatGPTModels(root, (async (url, options) => {
    calls++;
    const address = new URL(String(url));
    assert.equal(address.origin, "https://chatgpt.com");
    assert.equal(
      address.searchParams.get("client_version"),
      dependencies["@earendil-works/pi-ai"],
    );
    assert.equal(options?.redirect, "error");
    if (offline) throw Error("network secret");
    return Response.json({ models: [row] });
  }) as typeof fetch);
  await Promise.all([
    catalog.refresh(async () => token("a")),
    catalog.refresh(async () => token("a")),
  ]);
  assert.equal(calls, 1);
  await catalog.refresh(async () => token("a"));
  assert.equal(calls, 1);
  offline = true;
  await catalog.refresh(async () => token("a"), true);
  assert.equal(calls, 2);
  assert.equal(catalog.status().models[0].id, row.slug);
  assert.ok(catalog.status().error);
  assert.ok(!catalog.status().error.includes("secret"));
  const bytes = readFileSync(join(root, "chatgpt-models.json"), "utf8");
  assert.ok(!bytes.includes(token("a")));
  const storage = {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString(),
  };
  const settings = new ProviderSettings(root, storage);
  settings.select("openai-codex", row.slug);
  assert.equal(new ProviderSettings(root, storage).selection().model, row.slug);
  assert.throws(
    () => settings.validateSelection("openai-codex", "unlisted-new-model"),
    /Refresh/,
  );
  catalog.clear();
  assert.equal(catalog.status().models.length, 0);
});
test("Account changes and cancelled sign-in cannot reuse another account catalogue", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ono-models-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let fail = false;
  let release: () => void = () => {};
  let pause = false;
  const catalog = new ChatGPTModels(root, (async () => {
    if (pause) await new Promise<void>((r) => (release = r));
    if (fail) throw Error("offline");
    return Response.json({ models: [row] });
  }) as typeof fetch);
  await catalog.refresh(async () => token("a"));
  fail = true;
  await catalog.refresh(async () => token("b"), true);
  assert.equal(catalog.status().models.length, 0);
  fail = false;
  pause = true;
  const pending = catalog.refresh(async () => token("b"), true);
  await new Promise((r) => setImmediate(r));
  catalog.clear();
  release();
  await pending;
  assert.equal(catalog.status().models.length, 0);
});
