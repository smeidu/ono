import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  PROVIDERS,
  apiProviders,
  isApiProvider,
  azureBaseUrl,
  providerId,
  modelId,
  type Provider,
  type ApiProvider,
  type Selection,
} from "../shared/intelligence";
import { ApiCatalog, apiModel } from "./api-models";
import { ChatGPTModels } from "./chatgpt-models";
import { LMStudioConnection } from "./lmstudio";
type Storage = {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
};
type Credential = { key: string; endpoint?: string };

export class ProviderSettings {
  readonly chatgptModels: ChatGPTModels;
  readonly local: LMStudioConnection;
  private provider: Provider = "anthropic";
  private models: Partial<Record<Provider, string>> = {};
  private sessions = new Map<ApiProvider, Credential>();
  private catalogs = new Map<ApiProvider, ApiCatalog>();
  private azureEndpoint?: string;
  constructor(
    private internal: string,
    private storage: Storage,
  ) {
    this.chatgptModels = new ChatGPTModels(internal);
    this.local = new LMStudioConnection(internal, storage);
    for (const provider of apiProviders) this.resetCatalog(provider);
    try {
      const saved = JSON.parse(
        readFileSync(join(internal, "intelligence.json"), "utf8"),
      );
      this.provider = providerId(saved.provider);
      for (const p of Object.keys(PROVIDERS) as Provider[]) {
        if (p === "azure" && saved.azureEndpoint !== this.azureEndpoint)
          continue;
        try {
          this.models[p] = modelId(p, saved.models?.[p]);
        } catch {
          /* Missing or malformed choice. */
        }
      }
    } catch {
      /* A missing preference file never requires decrypting keys. */
    }
  }

  private keyPath(provider: ApiProvider) {
    // Older builds stored a speech key in secrets.bin. Do not opt that key
    // into API discovery or agent billing when upgrading.
    return join(this.internal, "secrets-" + provider + ".bin");
  }
  private resetCatalog(provider: ApiProvider) {
    this.catalogs.get(provider)?.cancel();
    const session = this.sessions.get(provider);
    let fingerprint;
    if (provider === "azure") this.azureEndpoint = session?.endpoint;
    if (!session && existsSync(this.keyPath(provider))) {
      try {
        const bytes = readFileSync(this.keyPath(provider));
        if (provider === "azure")
          this.azureEndpoint = azureBaseUrl(
            JSON.parse(bytes.toString()).endpoint,
          );
        fingerprint = createHash("sha256").update(bytes).digest("hex");
      } catch {
        /* Fail closed for a damaged credential. */
      }
    }
    this.catalogs.set(
      provider,
      new ApiCatalog(provider, this.internal, fingerprint),
    );
  }
  private configured(p: ApiProvider) {
    return (
      (p !== "azure" || !!this.azureEndpoint) &&
      (this.sessions.has(p) || existsSync(this.keyPath(p)))
    );
  }
  private choices(p: ApiProvider) {
    const models = this.catalogs.get(p)!.status().models;
    return models.length ? models : PROVIDERS[p].models;
  }
  private preferred(p: Provider) {
    if (this.models[p]) return this.models[p];
    if (p === "lmstudio") return this.local.status().models[0]?.id ?? "";
    if (p === "azure") return ""; // A resource's model IDs may differ from its deployment names.
    const options =
      p === "openai-codex"
        ? this.chatgptModels.status().models
        : this.choices(p);
    const fallback = PROVIDERS[p].defaultModel;
    return !options.length || options.some((m) => m.id === fallback)
      ? fallback
      : options[0].id;
  }
  selection(): Selection {
    return {
      provider: this.provider,
      model: this.preferred(this.provider),
      ...(this.provider === "lmstudio"
        ? { localBaseUrl: this.local.status().baseUrl }
        : {}),
      ...(this.provider === "azure"
        ? { azureBaseUrl: this.azureEndpoint }
        : {}),
    };
  }
  validateSelection(value: unknown, model: unknown): Selection {
    const provider = providerId(value);
    const id = modelId(provider, model);
    if (
      provider === "openai-codex" &&
      !this.chatgptModels.find(id) &&
      !PROVIDERS[provider].models.some((m) => m.id === id)
    )
      throw Error(
        "Refresh ChatGPT models in Intelligence settings before choosing this model.",
      );
    if (provider === "lmstudio") {
      const { baseUrl } = this.local.runtime(id);
      return { provider, model: id, localBaseUrl: baseUrl };
    }
    if (provider === "azure")
      return {
        provider,
        model: id,
        azureBaseUrl: azureBaseUrl(this.azureEndpoint),
      };
    if (
      isApiProvider(provider) &&
      !this.choices(provider).some((m) => m.id === id)
    )
      throw Error("Refresh models and choose an available model.");
    return { provider, model: id };
  }
  select(value: unknown, model: unknown) {
    const provider = providerId(value);
    const selection = this.validateSelection(
      provider,
      model ?? this.preferred(provider),
    );
    const models = { ...this.models, [provider]: selection.model };
    const path = join(this.internal, "intelligence.json");
    writeFileSync(
      path + ".tmp",
      JSON.stringify({
        version: 1,
        provider,
        models,
        azureEndpoint: this.azureEndpoint,
      }),
      { mode: 0o600 },
    );
    renameSync(path + ".tmp", path);
    this.models = models;
    this.provider = provider;
    return this.status();
  }
  status() {
    const local = this.local.status();
    return {
      ...this.selection(),
      secureStorage: this.storage.isEncryptionAvailable(),
      providers: Object.fromEntries(
        (Object.keys(PROVIDERS) as Provider[]).map((p) => [
          p,
          {
            configured:
              p === "lmstudio"
                ? local.configured
                : isApiProvider(p) && this.configured(p),
            sessionOnly: isApiProvider(p) && this.sessions.has(p),
            model: this.preferred(p),
            ...(p === "azure" ? { endpoint: this.azureEndpoint } : {}),
            ...(isApiProvider(p)
              ? { catalog: this.catalogs.get(p)!.status() }
              : {}),
          },
        ]),
      ),
      local,
      chatgptModels: this.chatgptModels.status(),
    };
  }
  refresh(value: unknown, fetcher?: typeof fetch) {
    if (!isApiProvider(value) || !this.configured(value))
      throw Error("Connect this provider in Intelligence settings first.");
    return this.catalogs
      .get(value)!
      .refresh(
        () => this.key(value),
        value === "azure" ? this.azureEndpoint : undefined,
        fetcher,
      );
  }
  // An existing thread can retain a retired ID. Never substitute a different
  // model, provider or Azure resource when its catalog changes.
  runtimeModel(selection: Selection) {
    const { provider, model } = selection;
    if (!isApiProvider(provider)) return;
    if (provider === "azure" && !model)
      throw Error("Choose an Azure deployment in Intelligence settings first.");
    if (
      provider === "azure" &&
      (!selection.azureBaseUrl || selection.azureBaseUrl !== this.azureEndpoint)
    )
      throw Error(
        "The Azure resource changed. Choose a deployment again in this conversation.",
      );
    return (
      this.catalogs.get(provider)!.find(model) ??
      apiModel(provider, { id: model })
    );
  }
  saveKey(
    value: unknown,
    key: unknown,
    sessionOnly: boolean,
    resource?: unknown,
  ) {
    const provider = providerId(value);
    if (provider === "openai-codex")
      throw Error("Use Sign in with ChatGPT for subscriptions.");
    if (provider === "lmstudio")
      throw Error("Use the local server settings for its optional key.");
    if (
      typeof key !== "string" ||
      key.length < 16 ||
      key.length > 512 ||
      /[^\x21-\x7e]/.test(key)
    )
      throw Error("Enter a valid API key");
    const endpoint = provider === "azure" ? azureBaseUrl(resource) : undefined;
    if (sessionOnly) {
      this.sessions.set(provider, { key, endpoint });
    } else {
      if (!this.storage.isEncryptionAvailable())
        throw Error(
          "Secure storage unavailable. Choose session-only key storage.",
        );
      const path = this.keyPath(provider);
      // Bind the resource inside the encrypted record as well as the visible
      // endpoint, so an edited preference cannot redirect an existing key.
      const bytes = endpoint
        ? JSON.stringify({
            endpoint,
            encrypted: this.storage
              .encryptString(JSON.stringify({ key, endpoint }))
              .toString("base64"),
          })
        : this.storage.encryptString(key);
      writeFileSync(path + ".tmp", bytes, { mode: 0o600 });
      renameSync(path + ".tmp", path);
      this.sessions.delete(provider);
    }
    if (provider === "azure" && this.azureEndpoint !== endpoint)
      delete this.models.azure;
    this.resetCatalog(provider);
  }
  private get speechPath() {
    return join(this.internal, "secrets.bin");
  }
  speechConfigured() {
    return this.configured("openai") || existsSync(this.speechPath);
  }
  speechKey() {
    if (existsSync(this.speechPath) && this.storage.isEncryptionAvailable())
      return this.storage.decryptString(readFileSync(this.speechPath));
    return this.key("openai");
  }
  key(provider: Provider) {
    if (provider === "lmstudio") return this.local.token();
    if (!isApiProvider(provider))
      throw Error("Use Sign in with ChatGPT for subscriptions.");
    const session = this.sessions.get(provider);
    if (session) return session.key;
    if (!this.configured(provider) || !this.storage.isEncryptionAvailable())
      throw Error(
        "Add a " + PROVIDERS[provider].label + " key in Intelligence settings.",
      );
    try {
      const bytes = readFileSync(this.keyPath(provider));
      if (provider !== "azure") return this.storage.decryptString(bytes);
      const data = JSON.parse(bytes.toString());
      const saved = JSON.parse(
        this.storage.decryptString(Buffer.from(data.encrypted, "base64")),
      );
      if (
        saved.endpoint !== this.azureEndpoint ||
        data.endpoint !== saved.endpoint ||
        typeof saved.key !== "string"
      )
        throw Error("endpoint");
      return saved.key as string;
    } catch {
      throw Error(
        "Stored key could not be decrypted. Enter it again in Intelligence settings.",
      );
    }
  }
}
