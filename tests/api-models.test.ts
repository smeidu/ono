import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderSettings } from "../src/main/provider-settings";
import { apiProviders, azureBaseUrl } from "../src/shared/intelligence";
import { AgentRuntime } from "../src/main/agent";
import { ContentFolders } from "../src/main/content-folders";

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s).map((b) => b ^ 0x55) as Buffer,
  decryptString: (s: Buffer) => Buffer.from(s.map((b) => b ^ 0x55)).toString(),
};
const key = "fixture-credential-never-publish";
const endpoint = "https://test.openai.azure.com";
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "ono-catalog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, settings: new ProviderSettings(dir, storage) };
}
const json = (data: unknown) => new Response(JSON.stringify(data));
const payload = (id: string) => json({ data: [{ id }] });
test("provider catalogs use scoped credentials, follow bounded cursors and accept only chat metadata", async (t) => {
  const { dir, settings } = fixture(t);
  const paths = {
    openai: "https://api.openai.com/v1/models",
    anthropic: "https://api.anthropic.com/v1/models",
    google: "https://generativelanguage.googleapis.com/v1beta/models",
    deepseek: "https://api.deepseek.com/models",
    openrouter: "https://openrouter.ai/api/v1/models",
    azure: endpoint + "/openai/v1/models",
  };
  const expected = {
    openai: ["gpt-test"],
    anthropic: ["claude-one", "claude-two"],
    google: ["gemini-one", "gemini-two"],
    azure: ["my-deployment"],
    openrouter: ["maker/next:free"],
    deepseek: ["deepseek-new"],
  };
  for (const provider of apiProviders) {
    const secret = key + provider;
    settings.saveKey(provider, secret, false, endpoint);
    let count = 0;
    await settings.refresh(provider, async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin + url.pathname, paths[provider]);
      assert.equal(init?.redirect, "error");
      assert.ok(!url.href.includes(secret));
      const h = new Headers(init?.headers);
      const field =
        provider === "google"
          ? "x-goog-api-key"
          : provider === "anthropic"
            ? "x-api-key"
            : provider === "azure"
              ? "api-key"
              : "authorization";
      assert.equal(
        h.get(field),
        field === "authorization" ? "Bearer " + secret : secret,
      );
      count++;
      if (provider === "google") {
        const pages = url.searchParams.get("pageToken");
        assert.equal(pages, count === 1 ? null : "more");
        return json({
          models: [
            {
              name: pages ? "models/gemini-two" : "models/gemini-one",
              supportedGenerationMethods: ["generateContent"],
              displayName: pages ? "Two" : "One",
              inputTokenLimit: 98304,
            },
            {
              name: "models/gemini-embedding",
              supportedGenerationMethods: ["embedContent"],
            },
            {
              name: "models/gemini-image-v2",
              supportedGenerationMethods: ["generateContent"],
            },
          ],
          nextPageToken: pages ? undefined : "more",
        });
      }
      if (provider === "anthropic") {
        assert.equal(h.get("anthropic-version"), "2023-06-01");
        assert.equal(
          url.searchParams.get("after_id"),
          count === 1 ? null : "cursor",
        );
        return json({
          data: [
            { id: count === 1 ? "claude-one" : "claude-two" },
            {
              id: "no-tools",
              capabilities: { tool_use: { supported: false } },
            },
          ],
          has_more: count === 1,
          last_id: "cursor",
        });
      }
      if (provider === "openrouter")
        return json({
          data: [
            {
              id: "maker/next:free",
              supported_parameters: ["tools"],
              context_length: 131072,
              architecture: { input_modalities: ["text", "image"] },
            },
            { id: "maker/no-tools", supported_parameters: ["temperature"] },
            {
              id: "maker/image",
              architecture: { output_modalities: ["image"] },
              supported_parameters: ["tools"],
            },
          ],
        });
      if (provider === "openai")
        return json({
          data: [
            {
              id: "gpt-test",
              baseUrl: "https://invalid.example",
              headers: { Authorization: secret },
            },
            { id: "gpt-test" },
            { id: "gpt-realtime" },
            { id: "gpt-image-1" },
            { id: "embedding" },
            { id: "gpt-../../evil" },
            { id: "gpt-" + secret },
          ],
        });
      return payload(expected[provider][0]);
    });
    const saved = settings.status().providers[provider].catalog!;
    assert.equal(saved.error, "", provider);
    assert.deepEqual(
      saved.models.map((m) => m.id),
      expected[provider],
    );
    assert.equal(count, expected[provider].length);
    const disk = readFileSync(
      join(dir, "models-" + provider + ".json"),
      "utf8",
    );
    assert.doesNotMatch(
      disk,
      /fixture-credential|invalid.example|Authorization/,
    );
    assert.doesNotMatch(
      JSON.stringify(settings.status()),
      /fixture-credential/,
    );
    settings.select(provider, expected[provider][0]);
    const restored = new ProviderSettings(dir, storage);
    assert.deepEqual(restored.selection(), settings.selection());
    assert.deepEqual(restored.status().providers[provider].catalog, saved);
  }
  assert.equal(
    settings.status().providers.google.catalog!.models[0].contextWindow,
    98304,
  );
  assert.equal(
    settings.status().providers.openrouter.catalog!.models[0].vision,
    true,
  );
});
test("refresh failure retains the last catalog, retirement preserves threads, changing credentials invalidates old results", async (t) => {
  const { settings, dir } = fixture(t);
  settings.saveKey("deepseek", key, false);
  await settings.refresh("deepseek", async () => payload("deepseek-one"));
  settings.select("deepseek", "deepseek-one");
  const original = settings.selection();
  const catalog = () => settings.status().providers.deepseek.catalog!;
  for (const failure of [
    () => new Response(key, { status: 401 }),
    () => json({ data: [] }),
    () => new Response("{"),
    () => {
      throw Error(key);
    },
  ]) {
    await settings.refresh("deepseek", async () => failure());
    assert.ok(catalog().error && !catalog().error.includes(key));
    assert.equal(catalog().models[0].id, "deepseek-one");
  }
  await settings.refresh("deepseek", async () => payload("deepseek-two"));
  assert.deepEqual(settings.selection(), original);
  assert.equal(settings.runtimeModel(original)?.id, original.model);
  assert.throws(() => settings.validateSelection("deepseek", original.model));
  let finish!: (r: Response) => void;
  const pending = settings.refresh(
    "deepseek",
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  assert.equal(
    settings.refresh("deepseek", async () => payload("duplicate")),
    pending,
  );
  assert.ok(catalog().refreshing);
  settings.saveKey("deepseek", key + "next", false);
  finish(payload("stale"));
  await pending;
  assert.equal(catalog().models.length, 0);
  assert.equal(
    new ProviderSettings(dir, storage).status().providers.deepseek.catalog!
      .models.length,
    0,
  );
});
test("session-only catalogs remain in memory and speech keys stay separate", async (t) => {
  const { dir, settings } = fixture(t);
  writeFileSync(join(dir, "secrets.bin"), storage.encryptString("speech"));
  assert.equal(settings.speechKey(), "speech");
  assert.equal(settings.status().providers.openai.configured, false);
  assert.throws(() => settings.refresh("openai"));
  settings.saveKey("openai", key, true);
  await settings.refresh("openai", async () => payload("gpt-session"));
  assert.equal(settings.speechKey(), "speech");
  assert.equal(settings.key("openai"), key);
  assert.equal(
    settings.status().providers.openai.catalog!.models[0].id,
    "gpt-session",
  );
  assert.ok(!existsSync(join(dir, "models-openai.json")));
  assert.equal(
    new ProviderSettings(dir, storage).status().providers.openai.configured,
    false,
  );
});
test("Azure uses explicit resource-bound deployment names and cannot be redirected by a preference", async (t) => {
  const { dir, settings } = fixture(t);
  for (const bad of [
    "http://test.openai.azure.com",
    endpoint + "@evil.invalid",
    endpoint + ".evil.invalid",
    endpoint + "/path",
    endpoint + "?api-key=abc",
    "https://example.com",
  ])
    assert.throws(() => settings.saveKey("azure", key, false, bad));
  settings.saveKey("azure", key, false, endpoint);
  await settings.refresh("azure", async () => payload("base-model"));
  settings.select("azure", "production");
  const old = settings.selection();
  assert.equal(old.azureBaseUrl, azureBaseUrl(endpoint));
  assert.equal(settings.runtimeModel(old)?.id, "production");
  assert.equal(settings.key("azure"), key);
  assert.throws(() => settings.select("azure", "../wrong"));
  settings.saveKey(
    "azure",
    key + "2",
    false,
    "https://other.services.ai.azure.com/openai/v1/",
  );
  assert.throws(() => settings.runtimeModel(old), /Azure resource changed/);
  assert.equal(settings.status().providers.azure.model, "");
  assert.throws(
    () => settings.runtimeModel(settings.selection()),
    /Choose an Azure deployment/,
  );
  const path = join(dir, "secrets-azure.bin");
  const record = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...record, endpoint }));
  assert.throws(
    () => new ProviderSettings(dir, storage).key("azure"),
    /decrypted/,
  );
});
test("app start discovers only configured API providers without blocking on the network", async (t) => {
  const { dir, settings } = fixture(t);
  const folders = new ContentFolders(dir, join(dir, "files"), () => true);
  const agent = new AgentRuntime(
    dir,
    folders,
    () => true,
    () => {},
  );
  t.after(() => agent.cancelAll());
  agent["providerSettings"] = settings; // No Electron Keychain in Node tests.
  agent.saveKey(key, true, "deepseek");
  const requests: string[] = [];
  let reply!: (v: Response) => void;
  t.mock.method(globalThis, "fetch", (url: string) => {
    requests.push(url);
    return new Promise<Response>((resolve) => {
      reply = resolve;
    });
  });
  let done!: () => void;
  const refreshed = new Promise<void>((resolve) => {
    done = resolve;
  });
  agent.refreshConnectedModels(done);
  assert.deepEqual(requests, ["https://api.deepseek.com/models"]);
  reply(payload("deepseek-next"));
  await refreshed;
  assert.equal(
    agent.selectProvider("deepseek", "deepseek-next").model,
    "deepseek-next",
  );
});
