import type { Model, Provider } from "@earendil-works/pi-ai";

// The bundled Pi catalog predates this release. Metadata comes from
// https://openrouter.ai/api/v1/models (2026-10-03), not a renamed older model.
const grok47: Model<"openai-completions"> = {
  id: "x-ai/grok-4.7",
  name: "Grok 4.7",
  api: "openai-completions",
  provider: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  reasoning: true,
  thinkingLevelMap: {
    off: null,
    minimal: null,
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: null,
  },
  input: ["text", "image"],
  cost: { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 0 },
  contextWindow: 500_000,
  maxTokens: 450_000,
  compat: { supportsDeveloperRole: false, thinkingFormat: "openrouter" },
};

export function withOnoOpenRouterModels(
  provider: Provider<"anthropic-messages" | "openai-completions">,
) {
  return {
    ...provider,
    getModels() {
      const models = provider.getModels();
      return models.some((model) => model.id === grok47.id)
        ? models
        : [...models, grok47];
    },
  };
}
