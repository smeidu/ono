import { t as uiText } from "./i18n";
import { chatGPTModelId } from "./chatgpt-models";
import codexModels from "./codex-models.json";
import { localModelId } from "./local-models";
// Keep the stored "lmstudio" identifier so existing local threads stay connected.
export const apiProviders = [
  "openai",
  "anthropic",
  "google",
  "azure",
  "deepseek",
  "openrouter",
] as const;
export type ApiProvider = (typeof apiProviders)[number];
export type Provider = ApiProvider | "openai-codex" | "lmstudio";
export function isApiProvider(value: unknown): value is ApiProvider {
  return apiProviders.some((id) => value === id);
}
// Bundled choices support older profiles and offline startup. A successful
// discovery takes precedence in both pickers, even for newly released models.
export const PROVIDERS: Record<
  Provider,
  {
    label: string;
    models: { id: string; label: string }[];
    defaultModel: string;
  }
> = {
  lmstudio: {
    label: uiText("Local AI"),
    defaultModel: "",
    models: [],
  },
  "openai-codex": {
    label: "OpenAI ChatGPT",
    defaultModel: "gpt-6-astra",
    models: codexModels,
  },
  openai: {
    label: "OpenAI",
    defaultModel: "gpt-5.6-luna",
    models: [
      { id: "gpt-6-astra", label: "GPT-6 Astra" },
      { id: "gpt-5.6-sol", label: "GPT-5.6 Sol" },
      { id: "gpt-5.6-terra", label: "GPT-5.6 Terra" },
      { id: "gpt-5.6-luna", label: "GPT-5.6 Luna" },
    ],
  },
  anthropic: {
    label: "Anthropic",
    defaultModel: "claude-sonnet-5",
    models: [
      { id: "claude-fable-5-1", label: "Claude Fable 5.1" },
      { id: "claude-opus-5", label: "Claude Opus 5" },
      { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
      { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5" },
    ],
  },
  google: { label: "Google Gemini", defaultModel: "", models: [] },
  azure: { label: "Azure OpenAI", defaultModel: "", models: [] },
  deepseek: { label: "DeepSeek", defaultModel: "", models: [] },
  openrouter: {
    label: "OpenRouter",
    defaultModel: "x-ai/grok-4.6",
    models: [
      // OpenRouter's public catalog, verified 2026-10-03.
      { id: "x-ai/grok-4.7", label: "Grok 4.7" },
      { id: "x-ai/grok-4.6", label: "Grok 4.6" },
      { id: "moonshotai/kimi-k3", label: "Kimi K3" },
    ],
  },
};
export function providerId(value: unknown): Provider {
  if (!isApiProvider(value) && value !== "openai-codex" && value !== "lmstudio")
    throw new Error(uiText("Unknown intelligence provider"));
  return value;
}
export function modelId(provider: Provider, value: unknown): string {
  if (provider === "lmstudio") return localModelId(value);
  if (provider === "openai-codex") return chatGPTModelId(value);
  // Syntax only. New choices must also appear in the connection's catalog.
  // Restored threads keep the exact saved ID when a provider delists a model.
  if (
    typeof value !== "string" ||
    value.length > 200 ||
    !(
      provider === "openrouter"
        ? /^[A-Za-z0-9][A-Za-z0-9._+-]*\/[A-Za-z0-9][A-Za-z0-9._:+-]*$/
        : /^[A-Za-z0-9][A-Za-z0-9._-]*$/
    ).test(value)
  )
    throw new Error(uiText("Choose a current model for this provider"));
  return value;
}
export function azureBaseUrl(input: unknown) {
  if (
    typeof input !== "string" ||
    !/^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.(?:openai|services\.ai)\.azure\.com(?:\/openai\/v1)?\/?$/i.test(
      input.trim(),
    )
  )
    throw Error(uiText("Enter your Azure HTTPS resource endpoint."));
  return new URL(input.trim()).origin + "/openai/v1";
}
export type ApiModel = {
  id: string;
  label: string;
  contextWindow: number;
  maxTokens: number;
  vision: boolean;
};
export type Selection = {
  provider: Provider;
  model: string;
  localBaseUrl?: string;
  azureBaseUrl?: string;
};
