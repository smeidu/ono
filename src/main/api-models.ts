import { readFileSync, writeFileSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  azureBaseUrl,
  modelId,
  type ApiProvider,
  type ApiModel,
} from "../shared/intelligence";

// Endpoints and protocols belong to ONO. Only model identifiers and bounded
// display/capability data may come from a catalog (including the disk cache).
const roots = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta",
  deepseek: "https://api.deepseek.com",
  openrouter: "https://openrouter.ai/api/v1",
};
export function apiRoot(provider: ApiProvider, endpoint?: string) {
  return provider === "azure" ? azureBaseUrl(endpoint) : roots[provider];
}

const bound = (n: unknown, fallback: number) =>
  typeof n === "number" &&
  Number.isSafeInteger(n) &&
  n >= 1024 &&
  n <= 10_000_000
    ? n
    : fallback;

export function apiModel(
  provider: ApiProvider,
  data: Partial<ApiModel>,
): ApiModel {
  const id = modelId(provider, data.id);
  const label =
    typeof data.label === "string" &&
    data.label.trim() &&
    data.label.length <= 160 &&
    !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(data.label)
      ? data.label.trim()
      : id;
  return {
    id,
    label,
    contextWindow: bound(data.contextWindow, 32768),
    maxTokens: bound(data.maxTokens, 8192),
    vision: data.vision === true,
  };
}

function parse(provider: ApiProvider, row: any) {
  if (!row || typeof row !== "object") return;
  const raw =
    provider === "google"
      ? typeof row.name === "string"
        ? row.name.replace(/^models\//, "")
        : undefined
      : row.id;
  if (typeof raw !== "string") return;
  // Do not offer speech, image, embedding or other non-chat endpoints.
  if (provider === "openai" && !/^(?:gpt-|o\d|chatgpt-|codex-)/i.test(raw))
    return;
  if (
    provider === "google" &&
    (!/^gemini-/i.test(raw) ||
      !(
        Array.isArray(row.supportedGenerationMethods) &&
        row.supportedGenerationMethods.includes("generateContent")
      ))
  )
    return;
  if (
    provider !== "openrouter" &&
    provider !== "azure" &&
    /(?:^|[-_])(?:audio|image|embedding|tts|realtime|transcribe|live|moderation|robotics|deep-research|search|computer-use)(?:[-_]|$)/i.test(
      raw,
    )
  )
    return;
  if (
    provider === "openrouter" &&
    !(
      Array.isArray(row.supported_parameters) &&
      row.supported_parameters.includes("tools")
    )
  )
    return;
  const output = row.architecture?.output_modalities ?? row.output_modalities;
  const input = row.architecture?.input_modalities ?? row.input_modalities;
  if (
    (Array.isArray(output) && !output.includes("text")) ||
    (Array.isArray(input) && !input.includes("text")) ||
    row.capabilities?.tool_use?.supported === false
  )
    return;
  try {
    return apiModel(provider, {
      id: raw,
      label:
        row.display_name ??
        row.displayName ??
        (provider === "google" ? raw : row.name),
      contextWindow:
        row.max_input_tokens ??
        row.inputTokenLimit ??
        row.context_length ??
        row.context_window,
      maxTokens:
        row.max_output_tokens ??
        row.outputTokenLimit ??
        row.top_provider?.max_completion_tokens,
      vision:
        (Array.isArray(input) && input.includes("image")) ||
        row.capabilities?.image_input?.supported === true,
    });
  } catch {
    return;
  }
}

const sizeLimit = 6_000_000;
async function discover(
  provider: ApiProvider,
  key: string,
  endpoint: string | undefined,
  fetcher: typeof fetch,
  signal: AbortSignal,
) {
  const url = new URL(apiRoot(provider, endpoint) + "/models");
  const headers = new Headers();
  if (provider === "anthropic") {
    headers.set("x-api-key", key);
    headers.set("anthropic-version", "2023-06-01");
    url.searchParams.set("limit", "100");
  } else if (provider === "google") {
    headers.set("x-goog-api-key", key);
    url.searchParams.set("pageSize", "100");
  } else if (provider === "azure") headers.set("api-key", key);
  else headers.set("Authorization", "Bearer " + key);

  let bytes = 0;
  const result = new Map<string, ApiModel>();
  const seen = new Set<string>();
  for (let page = 0; page < 20; page++) {
    const response = await fetcher(url.href, {
      headers,
      signal,
      redirect: "error",
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw Error([401, 403].includes(response.status) ? "auth" : "http");
    }
    const chunks: Uint8Array[] = [];
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > sizeLimit) throw Error("oversize");
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const rows = provider === "google" ? body.models : body.data;
    if (!Array.isArray(rows) || rows.length > 3000) throw Error("invalid");
    for (const row of rows) {
      const entry = parse(provider, row);
      if (entry && !entry.label.includes(key) && !entry.id.includes(key))
        result.set(entry.id, entry);
      if (result.size > 3000) throw Error("oversize");
    }
    const cursor =
      provider === "google"
        ? body.nextPageToken
        : provider === "anthropic" && body.has_more
          ? body.last_id
          : null;
    if (!cursor) {
      if (!result.size || (body.has_more && provider === "anthropic"))
        throw Error("empty");
      return [...result.values()].sort((a, b) =>
        a.label.localeCompare(b.label, "en", { numeric: true }),
      );
    }
    if (typeof cursor !== "string" || cursor.length > 2048 || seen.has(cursor))
      throw Error("pagination");
    seen.add(cursor);
    url.searchParams.set(
      provider === "google" ? "pageToken" : "after_id",
      cursor,
    );
  }
  throw Error("pagination");
}

export class ApiCatalog {
  private entries: ApiModel[] = [];
  private checkedAt = 0;
  private error = "";
  private pending?: Promise<void>;
  private controller = new AbortController();
  private path: string;
  // The cache belongs to one encrypted credential file. Session-only credentials
  // have no fingerprint and never load or write catalogs on disk.
  constructor(
    private provider: ApiProvider,
    internal: string,
    private fingerprint?: string,
  ) {
    this.path = join(internal, "models-" + provider + ".json");
    if (!fingerprint) return;
    try {
      if (statSync(this.path).size > sizeLimit) return;
      const saved = JSON.parse(readFileSync(this.path, "utf8"));
      if (
        saved.version !== 1 ||
        saved.fingerprint !== fingerprint ||
        !Number.isSafeInteger(saved.checkedAt) ||
        !Array.isArray(saved.models) ||
        saved.models.length > 3000
      )
        return;
      this.entries = saved.models.map((m: ApiModel) => apiModel(provider, m));
      this.checkedAt = saved.checkedAt;
    } catch {
      /* Missing or unusable cache. Retry at startup. */
    }
  }
  find(id: string) {
    return this.entries.find((m) => m.id === id);
  }
  status() {
    return {
      models: this.entries,
      checkedAt: this.checkedAt || null,
      error: this.error,
      refreshing: !!this.pending,
    };
  }
  cancel() {
    this.controller.abort();
  }
  refresh(key: () => string, endpoint?: string, fetcher: typeof fetch = fetch) {
    if (this.pending) return this.pending;
    const signal = AbortSignal.any([
      this.controller.signal,
      AbortSignal.timeout(10000),
    ]);
    this.error = "";
    this.pending = (async () => {
      try {
        const models = await discover(
          this.provider,
          key(),
          endpoint,
          fetcher,
          signal,
        );
        signal.throwIfAborted();
        this.entries = models;
        this.checkedAt = Date.now();
        if (this.fingerprint) {
          try {
            writeFileSync(
              this.path + ".tmp",
              JSON.stringify({
                version: 1,
                fingerprint: this.fingerprint,
                checkedAt: this.checkedAt,
                models,
              }),
              { mode: 0o600 },
            );
            renameSync(this.path + ".tmp", this.path);
          } catch {
            this.error =
              "Models refreshed for this session. ONO could not save the list.";
          }
        }
      } catch (e) {
        if (!this.controller.signal.aborted)
          this.error =
            e instanceof Error && e.message === "auth"
              ? "The provider rejected the model request. Check the API key and account permissions."
              : "Could not refresh models. Any previously saved choices are still available.";
      }
    })().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }
}
