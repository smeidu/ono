import { readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { dependencies } from "../../package.json";
import {
  parseChatGPTModels,
  type ChatGPTModel,
} from "../shared/chatgpt-models";

/** Account-specific Codex catalogue. Never persists OAuth or server-supplied routes/prompts. */
export class ChatGPTModels {
  private path: string;
  private entries: ChatGPTModel[] = [];
  private account = "";
  private checkedAt = 0;
  private attemptedAt = 0;
  private error = "";
  private pending?: Promise<void>;
  private generation = 0;
  constructor(
    internal: string,
    private fetcher: typeof fetch = fetch,
  ) {
    this.path = join(internal, "chatgpt-models.json");
    try {
      const saved = JSON.parse(readFileSync(this.path, "utf8"));
      if (
        saved.version !== 1 ||
        typeof saved.account !== "string" ||
        !Number.isFinite(saved.checkedAt)
      )
        return;
      this.entries = parseChatGPTModels({
        models: saved.models.map((m: ChatGPTModel) => ({
          slug: m.id,
          display_name: m.label,
          visibility: "list",
          context_window: m.contextWindow,
          max_output_tokens: m.maxTokens,
          input_modalities: m.input,
        })),
      });
      this.account = saved.account;
      this.checkedAt = saved.checkedAt;
    } catch {
      /* Use bundled choices until discovery succeeds. */
    }
  }
  status() {
    return {
      refreshing: !!this.pending,
      models: this.entries,
      checkedAt: this.checkedAt || null,
      error: this.error,
      source: this.entries.length ? "cached" : "bundled",
    };
  }
  find(id: string) {
    return this.entries.find((m) => m.id === id);
  }
  clear() {
    this.generation++;
    this.entries = [];
    this.account = "";
    this.checkedAt = 0;
    this.attemptedAt = 0;
    this.error = "";
    rmSync(this.path, { force: true });
  }
  refresh(key: () => Promise<string>, force = false): Promise<void> {
    if (this.pending) return this.pending;
    if (
      !force &&
      Date.now() - Math.max(this.checkedAt, this.attemptedAt) <
        (this.error ? 60000 : 3600000)
    )
      return Promise.resolve();
    const generation = this.generation;
    this.pending = (async () => {
      this.attemptedAt = Date.now();
      try {
        const token = await key();
        const payload = JSON.parse(
          Buffer.from(token.split(".")[1], "base64url").toString(),
        );
        const accountId =
          payload?.["https://api.openai.com/auth"]?.chatgpt_account_id;
        if (
          typeof accountId !== "string" ||
          !accountId ||
          accountId.length > 256
        )
          throw Error("auth");
        const account = createHash("sha256").update(accountId).digest("hex");
        if (generation !== this.generation) return;
        if (this.account && this.account !== account) {
          this.entries = [];
          this.checkedAt = 0;
          rmSync(this.path, { force: true });
        }
        this.account = account;
        const response = await this.fetcher(
          `https://chatgpt.com/backend-api/codex/models?client_version=${encodeURIComponent(dependencies["@earendil-works/pi-ai"])}`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
              "ChatGPT-Account-Id": accountId,
              originator: "pi",
            },
            redirect: "error",
            signal: AbortSignal.timeout(10000),
          },
        );
        if (!response.ok) throw Error("http");
        const reader = response.body?.getReader();
        if (!reader) throw Error("body");
        let size = 0;
        const chunks: Uint8Array[] = [];
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > 2000000) throw Error("size");
            chunks.push(value);
          }
        } finally {
          await reader.cancel();
        }
        const entries = parseChatGPTModels(
          JSON.parse(Buffer.concat(chunks).toString()),
        );
        if (generation !== this.generation) return;
        const checkedAt = Date.now();
        writeFileSync(
          this.path + ".tmp",
          JSON.stringify({ version: 1, account, checkedAt, models: entries }),
          { mode: 0o600 },
        );
        renameSync(this.path + ".tmp", this.path);
        this.entries = entries;
        this.checkedAt = checkedAt;
        this.error = "";
      } catch {
        if (generation === this.generation)
          this.error =
            "Could not refresh ChatGPT models. Keeping the last available list. Try again later.";
      }
    })().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }
}
