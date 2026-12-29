import { createProvider, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {
  localBaseUrl,
  localModelId,
  type LocalRuntime,
} from "../shared/local-models";

export function lmstudioProvider(local: LocalRuntime) {
  const baseUrl = localBaseUrl(local.baseUrl);
  const selected = local.model;
  const contextWindow = selected.contextWindow;
  if (
    !Number.isSafeInteger(contextWindow) ||
    contextWindow < 1024 ||
    contextWindow > 10_000_000
  )
    throw Error("Invalid local model context size");
  const model: Model<"openai-completions"> = {
    id: localModelId(selected.id),
    name: selected.label,
    api: "openai-completions",
    provider: "lmstudio",
    baseUrl,
    // The server owns the selected model's reasoning configuration. Do not send
    // cloud-provider effort controls to a local model with an unknown template.
    reasoning: false,
    input: selected.vision ? ["text", "image"] : ["text"],
    contextWindow,
    maxTokens: Math.min(8192, Math.floor(contextWindow / 4)),
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
      supportsStrictMode: false,
      supportsLongCacheRetention: false,
      maxTokensField: "max_tokens",
      requiresReasoningContentOnAssistantMessages: true,
    },
  };
  return createProvider({
    id: "lmstudio",
    name: "Local AI",
    baseUrl,
    auth: {
      apiKey: {
        name: "Optional local API key",
        resolve: async () => ({
          auth: { apiKey: "local" },
          source: "local server",
        }),
      },
    },
    models: [model],
    api: openAICompletionsApi(),
  });
}
