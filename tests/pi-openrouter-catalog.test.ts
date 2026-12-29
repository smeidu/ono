import { test } from "node:test";
import assert from "node:assert/strict";
import { withOnoOpenRouterModels } from "../src/main/pi-openrouter-provider";
import { PROVIDERS, modelId } from "../src/shared/intelligence";
import { reasoningChoice, reasoningLevels } from "../src/shared/reasoning";

test("every selectable OpenRouter model resolves in the worker catalog with matching reasoning controls", async () => {
  const { createModels, getSupportedThinkingLevels } =
    await import("@earendil-works/pi-ai");
  const { openrouterProvider } =
    await import("@earendil-works/pi-ai/providers/openrouter");
  const models = createModels();
  models.setProvider(withOnoOpenRouterModels(openrouterProvider()));
  for (const { id } of PROVIDERS.openrouter.models) {
    assert.equal(modelId("openrouter", id), id);
    const model = models.getModel("openrouter", id);
    assert.ok(model, id);
    assert.deepEqual(
      getSupportedThinkingLevels(model),
      reasoningLevels({ provider: "openrouter", model: id }),
    );
  }
  const grok = models.getModel("openrouter", "x-ai/grok-4.7")!;
  assert.equal(grok.contextWindow, 500_000);
  assert.equal(grok.baseUrl, "https://openrouter.ai/api/v1");
  assert.throws(() =>
    reasoningChoice({ provider: "openrouter", model: grok.id }, "off"),
  );
});
