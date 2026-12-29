import {
  existsSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_LMSTUDIO_URL,
  localBaseUrl,
  localModelId,
  type LocalModel,
  type LocalModelStatus,
  type LocalRuntime,
} from "../shared/local-models";

type Storage = {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
};
type Saved = {
  version: 1;
  baseUrl: string;
  models: LocalModel[];
  checkedAt?: string;
  authentication: "none" | "stored" | "session";
};
type Connect = {
  baseUrl?: unknown;
  token?: unknown;
  removeToken?: unknown;
  sessionOnly?: unknown;
};
const contextSize = (n: unknown): n is number =>
  Number.isSafeInteger(n) &&
  (n as number) >= 1024 &&
  (n as number) <= 10_000_000;
const copy = <T>(value: T): T => structuredClone(value);

export function parseLocalModels(
  list: unknown,
  metadata?: unknown,
): LocalModel[] {
  const data = (list as any)?.data;
  if (!Array.isArray(data) || data.length > 1000)
    throw Error(
      "The local server returned an invalid model list. Check its OpenAI-compatible API.",
    );
  const extra = Array.isArray((metadata as any)?.models)
    ? (metadata as any).models.slice(0, 1000)
    : [];
  const seen = new Set<string>();
  const result: LocalModel[] = [];
  for (const item of data) {
    let id: string;
    try {
      id = localModelId(item?.id);
    } catch {
      continue; // One unusable server entry must not hide valid chat models.
    }
    if (seen.has(id)) continue;
    seen.add(id);
    const detail = extra.find(
      (m: any) =>
        m?.key === id ||
        (Array.isArray(m?.loaded_instances) &&
          m.loaded_instances.some((i: any) => i?.id === id)),
    );
    if (
      [detail?.type, item.type].some(
        (type) =>
          typeof type === "string" &&
          /embed|rerank|speech|audio|image|transcri|tts/i.test(type),
      ) ||
      /(?:^|[-_/.:])(?:embeddings?|embed|rerank(?:er)?|whisper|tts)(?:[-_/.:]|$)/i.test(
        id,
      )
    )
      continue;
    const instances = Array.isArray(detail?.loaded_instances)
      ? detail.loaded_instances
      : [];
    const instance = instances.find((i: any) => i?.id === id) ?? instances[0];
    const size =
      instance?.config?.context_length ??
      item.loaded_context_length ??
      item.context_length;
    // Advertised max_context_length is not the context actually loaded on a Mac.
    const label =
      typeof detail?.display_name === "string" &&
      detail.display_name.trim() &&
      detail.display_name.length <= 256
        ? detail.display_name.replace(/[\u0000-\u001f\u007f]/g, " ")
        : id;
    result.push({
      id,
      label,
      contextWindow: contextSize(size) ? size : 8192,
      contextKnown: contextSize(size),
      loaded: detail ? !!instances.length : null,
      vision: detail?.capabilities?.vision === true,
      toolUse:
        typeof detail?.capabilities?.trained_for_tool_use === "boolean"
          ? detail.capabilities.trained_for_tool_use
          : null,
    });
  }
  return result.sort((a, b) => a.label.localeCompare(b.label));
}

async function json(
  url: string,
  token: string,
  signal: AbortSignal,
  optional = false,
) {
  const response = await fetch(url, {
    signal,
    redirect: "error",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (optional && [404, 405].includes(response.status)) {
    await response.body?.cancel();
    return undefined;
  }
  if (!response.ok) {
    await response.body?.cancel();
    if ([401, 403].includes(response.status))
      throw Error(
        "The local server requires a valid API key. Check the key and try again.",
      );
    throw Error(
      "The local server could not list its models. Check the server and try again.",
    );
  }
  const reader = response.body?.getReader();
  if (!reader) throw Error("The local server returned an empty response.");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 2_000_000)
        throw Error("The local server returned an oversized model list.");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export class LMStudioConnection {
  private saved: Saved = {
    version: 1,
    baseUrl: DEFAULT_LMSTUDIO_URL,
    models: [],
    authentication: "none",
  };
  private state: LocalModelStatus["state"] = "not-tested";
  private sessionToken: string | undefined;
  private revision = 0;
  private controller?: AbortController;
  private readonly path: string;
  private readonly tokenPath: string;
  constructor(
    internal: string,
    private storage: Storage,
  ) {
    this.path = join(internal, "lmstudio.json");
    this.tokenPath = join(internal, "lmstudio-token.bin");
    try {
      const data = JSON.parse(readFileSync(this.path, "utf8"));
      if (
        data.version !== 1 ||
        !["none", "stored", "session"].includes(data.authentication) ||
        !Array.isArray(data.models) ||
        data.models.length > 1000
      )
        return;
      const baseUrl = localBaseUrl(data.baseUrl);
      const models: LocalModel[] = data.models.map((m: any) => {
        const id = localModelId(m.id);
        if (
          typeof m.label !== "string" ||
          m.label.length > 512 ||
          !contextSize(m.contextWindow) ||
          typeof m.vision !== "boolean"
        )
          throw Error("Invalid local catalog");
        return {
          id,
          label: m.label,
          contextWindow: m.contextWindow,
          contextKnown: m.contextKnown === true,
          loaded: null,
          vision: m.vision,
          toolUse: typeof m.toolUse === "boolean" ? m.toolUse : null,
        };
      });
      this.saved = {
        version: 1,
        baseUrl,
        models,
        authentication: data.authentication,
        ...(typeof data.checkedAt === "string"
          ? { checkedAt: data.checkedAt }
          : {}),
      };
    } catch {
      /* Preserve damaged settings and credentials; setup can replace settings. */
    }
  }
  status(): LocalModelStatus {
    const tokenConfigured =
      this.sessionToken !== undefined ||
      (this.saved.authentication === "stored" && existsSync(this.tokenPath));
    const missing = this.saved.authentication !== "none" && !tokenConfigured;
    return {
      baseUrl: this.saved.baseUrl,
      models: copy(this.saved.models),
      checkedAt: this.saved.checkedAt,
      state: missing ? "token-needed" : this.state,
      configured:
        !!this.saved.checkedAt && !!this.saved.models.length && !missing,
      tokenConfigured,
      sessionOnly: this.sessionToken !== undefined,
    };
  }
  token() {
    if (this.sessionToken !== undefined) return this.sessionToken;
    if (this.saved.authentication === "none") return "";
    if (
      this.saved.authentication !== "stored" ||
      !this.storage.isEncryptionAvailable()
    )
      throw Error("Enter the local API key again in Intelligence settings.");
    try {
      return this.storage.decryptString(readFileSync(this.tokenPath));
    } catch {
      throw Error(
        "The local API key could not be read. Enter it again in Intelligence settings.",
      );
    }
  }
  runtime(model: unknown, expectedBaseUrl?: string): LocalRuntime {
    if (expectedBaseUrl !== undefined && expectedBaseUrl !== this.saved.baseUrl)
      throw Error(
        "This conversation uses a different local server. Restore that address or open a new agent window.",
      );
    const selected = this.saved.models.find((m) => m.id === model);
    if (!this.status().configured || !selected)
      throw Error(
        "Connect a local server and choose a model reported by it in Intelligence settings.",
      );
    return { baseUrl: this.saved.baseUrl, model: copy(selected) };
  }
  async prepare(
    model: unknown,
    expectedBaseUrl: string | undefined,
    signal: AbortSignal,
  ): Promise<LocalRuntime> {
    const { baseUrl } = this.runtime(model, expectedBaseUrl);
    const token = this.token();
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    try {
      const list = await json(`${baseUrl}/models`, token, bounded);
      let metadata;
      try {
        metadata = await json(
          `${new URL(baseUrl).origin}/api/v1/models`,
          token,
          AbortSignal.any([bounded, AbortSignal.timeout(2500)]),
          true,
        );
      } catch {
        bounded.throwIfAborted();
      }
      const selected = parseLocalModels(list, metadata).find(
        (m) => m.id === model,
      );
      this.runtime(model, baseUrl);
      bounded.throwIfAborted();
      if (!selected)
        throw Error(
          "The local server no longer reports this model. Refresh the list and choose an available model.",
        );
      return { baseUrl, model: selected };
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof Error &&
        /^(The local server|This conversation)/.test(error.message)
      )
        throw error;
      throw Error(
        "Cannot reach the local server. Start it, check the address and try again.",
      );
    }
  }
  async connect(input: Connect = {}) {
    const baseUrl = localBaseUrl(input.baseUrl ?? this.saved.baseUrl);
    if (
      input.token !== undefined &&
      (typeof input.token !== "string" ||
        input.token.length > 4096 ||
        /\s/.test(input.token))
    )
      throw Error("Enter a valid local API key.");
    const supplied = typeof input.token === "string" && input.token.length > 0;
    const retain =
      !supplied && input.removeToken !== true && baseUrl === this.saved.baseUrl;
    const token = supplied
      ? (input.token as string)
      : retain
        ? this.token()
        : "";
    const revision = ++this.revision;
    this.controller?.abort();
    const controller = (this.controller = new AbortController());
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(10_000),
    ]);
    try {
      const list = await json(`${baseUrl}/models`, token, signal);
      let metadata;
      try {
        metadata = await json(
          `${new URL(baseUrl).origin}/api/v1/models`,
          token,
          AbortSignal.any([signal, AbortSignal.timeout(2500)]),
          true,
        );
      } catch {
        signal.throwIfAborted(); /* Older servers still supply OpenAI model IDs. */
      }
      const models = parseLocalModels(list, metadata);
      signal.throwIfAborted();
      if (revision !== this.revision)
        throw Error(
          "Connection settings changed. Test the current address again.",
        );
      const authentication = retain
        ? this.saved.authentication
        : token
          ? input.sessionOnly === true
            ? "session"
            : "stored"
          : "none";
      if (authentication === "stored" && !retain) {
        if (!this.storage.isEncryptionAvailable())
          throw Error(
            "Secure storage is unavailable. Keep the key for this session only.",
          );
        writeFileSync(
          this.tokenPath + ".tmp",
          this.storage.encryptString(token),
          { mode: 0o600 },
        );
        renameSync(this.tokenPath + ".tmp", this.tokenPath);
      }
      const saved: Saved = {
        version: 1,
        baseUrl,
        models,
        checkedAt: new Date().toISOString(),
        authentication,
      };
      writeFileSync(this.path + ".tmp", JSON.stringify(saved), { mode: 0o600 });
      renameSync(this.path + ".tmp", this.path);
      this.saved = saved;
      this.sessionToken = authentication === "session" ? token : undefined;
      if (authentication !== "stored" && existsSync(this.tokenPath))
        unlinkSync(this.tokenPath);
      this.state = "ready";
      return this.status();
    } catch (error) {
      if (revision === this.revision) this.state = "unavailable";
      if (
        error instanceof Error &&
        /^(The local server|Enter |Secure storage|Connection settings)/.test(
          error.message,
        )
      )
        throw error;
      throw Error(
        "Cannot reach the local server. Start it, check the address and try again.",
      );
    } finally {
      if (this.controller === controller) this.controller = undefined;
    }
  }
}
