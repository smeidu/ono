import { createProvider, type Model, type Api } from "@earendil-works/pi-ai";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { withOnoOpenRouterModels } from "./pi-openrouter-provider";
import { apiModel, apiRoot } from "./api-models";
import type { ApiModel, ApiProvider } from "../shared/intelligence";

export function piApiProvider(provider: ApiProvider, endpoint?: string) {
  switch (provider) {
    case "google":
      return googleProvider();
    case "anthropic":
      return anthropicProvider();
    case "openai":
      return openaiProvider();
    case "openrouter":
      return withOnoOpenRouterModels(openrouterProvider());
    case "deepseek":
      return deepseekProvider();
    case "azure":
      // Azure v1 Responses accepts bearer keys and takes the deployment name
      // in the request body. Never inherit a resource from the environment.
      return createProvider({
        id: "azure",
        name: "Azure OpenAI",
        baseUrl: apiRoot("azure", endpoint),
        models: [],
        api: openAIResponsesApi(),
        auth: {
          apiKey: { name: "Azure API key", resolve: async () => undefined },
        },
      });
  }
}

// Pi ships model-specific tuning for known IDs. For newer releases use the
// same transports, without guessing reasoning options or borrowing prices.
export function discoveredModel(
  provider: ApiProvider,
  entry: ApiModel,
  endpoint?: string,
): Model<Api> {
  const { id, label, contextWindow, maxTokens, vision } = apiModel(
    provider,
    entry,
  );
  const api = {
    openai: "openai-responses",
    azure: "openai-responses",
    google: "google-generative-ai",
    deepseek: "openai-completions",
    anthropic: "anthropic-messages",
    openrouter: "openai-completions",
  } as const;
  return {
    id,
    name: label,
    provider,
    api: api[provider],
    baseUrl:
      provider === "anthropic"
        ? "https://api.anthropic.com"
        : apiRoot(provider, endpoint),
    input: vision ? ["text", "image"] : ["text"],
    reasoning: false,
    contextWindow,
    maxTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ...(provider === "deepseek"
      ? {
          compat: {
            supportsStore: false,
            supportsDeveloperRole: false,
            maxTokensField: "max_tokens",
            requiresReasoningContentOnAssistantMessages: true,
            thinkingFormat: "deepseek",
          },
        }
      : {}),
    ...(provider === "openrouter"
      ? {
          compat: {
            supportsDeveloperRole: false,
            thinkingFormat: "openrouter",
          },
        }
      : {}),
  };
}
