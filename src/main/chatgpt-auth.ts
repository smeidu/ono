import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import type {
  Models,
  Credential,
  CredentialStore,
} from "@earendil-works/pi-ai";

type Storage = {
  isEncryptionAvailable(): boolean;
  encryptString(s: string): Buffer;
  decryptString(b: Buffer): string;
};
// This store lives only in the main process. Every refresh and logout shares one lock.
export class ChatGPTAuth {
  private tail: Promise<unknown> = Promise.resolve();
  private controller?: AbortController;
  private input?: (value: string) => void;
  private state = "idle";
  private error = "";
  private prompt = "";
  private account = "";
  private models: Promise<Models>;
  private path: string;
  constructor(
    internal: string,
    private storage: Storage,
  ) {
    this.path = join(internal, "chatgpt-oauth.bin");
    const read = async (): Promise<Credential | undefined> => {
      if (!existsSync(this.path)) return undefined;
      if (!storage.isEncryptionAvailable())
        throw Error("Secure storage unavailable");
      const credential = JSON.parse(
        storage.decryptString(readFileSync(this.path)),
      );
      this.account =
        typeof credential.accountId === "string"
          ? `Account …${credential.accountId.slice(-6)}`
          : "ChatGPT account";
      return credential;
    };
    void read().catch(() => {
      this.error = "Stored sign-in could not be read. Reconnect ChatGPT.";
    });
    const store: CredentialStore = {
      read,
      list: async () =>
        existsSync(this.path)
          ? [{ providerId: "openai-codex", type: "oauth" }]
          : [],
      modify: (_id, fn, options) =>
        this.serial(async () => {
          options?.signal?.throwIfAborted();
          const current = await read();
          const next = await fn(current);
          options?.signal?.throwIfAborted();
          if (next) {
            this.account =
              next.type === "oauth" && typeof next.accountId === "string"
                ? `Account …${next.accountId.slice(-6)}`
                : "ChatGPT account";
            if (!storage.isEncryptionAvailable())
              throw Error("Secure storage unavailable");
            writeFileSync(
              this.path + ".tmp",
              storage.encryptString(JSON.stringify(next)),
              { mode: 0o600 },
            );
            renameSync(this.path + ".tmp", this.path);
          }
          return next ?? current;
        }),
      delete: () =>
        this.serial(async () => {
          rmSync(this.path, { force: true });
        }),
    };
    this.models = Promise.all([
      import("@earendil-works/pi-ai"),
      import("@earendil-works/pi-ai/providers/openai-codex"),
      import("@earendil-works/pi-ai/bun-oauth"),
    ]).then(
      ([
        { createModels },
        { openaiCodexProvider },
        { registerBunOAuthFlows },
      ]) => {
        // Pi exposes static OAuth loaders for bundlers; these flows use Node APIs, not Bun.
        registerBunOAuthFlows();
        const models = createModels({ credentials: store });
        models.setProvider(openaiCodexProvider());
        return models;
      },
    );
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn, fn);
    this.tail = result.catch(() => {});
    return result;
  }
  status() {
    return {
      configured: existsSync(this.path),
      state: this.state,
      error: this.error,
      prompt: this.prompt,
      account: this.account,
    };
  }
  start(open: (url: string) => Promise<void>) {
    if (this.controller) return this.status();
    if (!this.storage.isEncryptionAvailable())
      throw Error("Enable macOS secure storage before connecting ChatGPT.");
    const controller = new AbortController();
    this.controller = controller;
    this.state = "connecting";
    this.error = "";
    const timer = setTimeout(() => controller.abort(), 180_000);
    void this.models
      .then((models) =>
        models.login("openai-codex", "oauth", {
          signal: controller.signal,
          notify: (event) => {
            if (event.type === "auth_url") {
              const url = new URL(event.url);
              if (
                url.protocol !== "https:" ||
                url.hostname !== "auth.openai.com"
              ) {
                controller.abort();
                return;
              }
              void open(event.url).catch(() => controller.abort());
            }
          },
          prompt: async (prompt) => {
            if (prompt.type === "select") return prompt.options[0].id;
            this.prompt =
              "Finish signing in in your browser. If it cannot return to ONO, paste the full redirect URL here.";
            return new Promise<string>((resolve, reject) => {
              const abort = () => {
                this.input = undefined;
                reject(Error("Sign-in cancelled"));
              };
              controller.signal.addEventListener("abort", abort, {
                once: true,
              });
              prompt.signal?.addEventListener("abort", abort, { once: true });
              this.input = (value) => {
                controller.signal.removeEventListener("abort", abort);
                prompt.signal?.removeEventListener("abort", abort);
                resolve(value);
              };
            });
          },
        }),
      )
      .then(() => {
        this.state = "connected";
      })
      .catch(() => {
        this.state = "idle";
        this.error = controller.signal.aborted
          ? "Sign-in cancelled or timed out. You can try again."
          : "ChatGPT sign-in failed. Please try again.";
      })
      .finally(() => {
        clearTimeout(timer);
        this.controller = undefined;
        this.input = undefined;
        this.prompt = "";
      });
    return this.status();
  }
  answer(value: unknown) {
    if (typeof value !== "string" || value.length > 8192 || !this.input)
      throw Error("No sign-in response is expected.");
    this.input(value.trim());
    this.input = undefined;
  }
  cancel() {
    this.controller?.abort();
  }
  async logout() {
    this.cancel();
    // Wait for an in-flight login before deleting, so it cannot restore credentials.
    while (this.controller)
      await new Promise((resolve) => setTimeout(resolve, 20));
    await (await this.models).logout("openai-codex");
    this.state = "idle";
    this.error = "";
    this.account = "";
  }
  async key() {
    try {
      const result = await (await this.models).getAuth("openai-codex");
      if (!result?.auth.apiKey) throw Error("Not connected");
      return result.auth.apiKey;
    } catch {
      this.error = "Reconnect ChatGPT to restore account access.";
      throw Error(
        "Reconnect ChatGPT in Intelligence settings to continue. No API fallback was used.",
      );
    }
  }
}
