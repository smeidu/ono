import type { Model } from "@earendil-works/pi-ai";
export type ChatGPTModel = {
  id: string;
  label: string;
  contextWindow: number;
  maxTokens: number;
  input: ("text" | "image")[];
};
export function chatGPTModelId(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/.test(value)
  )
    throw Error("Choose a current model for this provider");
  return value;
}
export function parseChatGPTModels(value: unknown): ChatGPTModel[] {
  const rows = (value as any)?.models;
  if (!Array.isArray(rows) || rows.length > 500)
    throw Error("Invalid model catalogue");
  const result: ChatGPTModel[] = [];
  for (const row of rows) {
    if (row?.visibility !== "list") continue;
    try {
      const id = chatGPTModelId(row.slug);
      if (result.some((m) => m.id === id)) continue;
      if (
        typeof row.display_name !== "string" ||
        !row.display_name.trim() ||
        row.display_name.length > 160 ||
        /[\x00-\x1f]/.test(row.display_name)
      )
        continue;
      const bounded = (n: unknown, fallback: number) =>
        typeof n === "number" &&
        Number.isInteger(n) &&
        n >= 1024 &&
        n <= 4000000
          ? n
          : fallback;
      result.push({
        id,
        label: row.display_name,
        contextWindow: bounded(row.context_window, 32768),
        maxTokens: bounded(row.max_output_tokens, 8192),
        input: row.input_modalities?.includes("image")
          ? ["text", "image"]
          : ["text"],
      });
    } catch {
      /* Skip malformed entries without accepting executable metadata. */
    }
  }
  if (!result.length) throw Error("No supported models returned");
  return result;
}
export function chatGPTWorkerModel(
  entry: ChatGPTModel,
): Model<"openai-codex-responses"> {
  return {
    id: chatGPTModelId(entry.id),
    name: entry.label,
    provider: "openai-codex",
    api: "openai-codex-responses",
    baseUrl: "https://chatgpt.com/backend-api",
    reasoning: false,
    input: entry.input,
    contextWindow: entry.contextWindow,
    maxTokens: entry.maxTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}
