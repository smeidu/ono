import { isApiProvider } from "../shared/intelligence";
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { digest } from "./content-folders";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { UsageEntry } from "../shared/agent-library";
/** Durable usage independent of conversation deletion, branching, and compaction. */
export class AgentUsage {
  private events: Record<string, UsageEntry> = Object.create(null);
  constructor(private root: string) {
    const p = join(root, "agent-usage.json");
    if (existsSync(p)) {
      const s = JSON.parse(readFileSync(p, "utf8"));
      if (
        s.version !== 1 ||
        !s.events ||
        typeof s.events !== "object" ||
        Array.isArray(s.events)
      )
        throw Error("Usage records need recovery");
      for (const [id, entry] of Object.entries(s.events)) {
        this.validate(entry as UsageEntry);
        Object.defineProperty(this.events, id, {
          value: structuredClone(entry),
          writable: true,
          enumerable: true,
          configurable: true,
        });
      }
    }
  }
  private validate(entry: UsageEntry) {
    if (
      !entry ||
      typeof entry.workspaceId !== "string" ||
      typeof entry.threadId !== "string" ||
      typeof entry.provider !== "string" ||
      !Number.isFinite(Date.parse(entry.at)) ||
      ![entry.inputTokens, entry.outputTokens].every(
        (n) => Number.isFinite(n) && n >= 0,
      ) ||
      (entry.cost !== null && (!Number.isFinite(entry.cost) || entry.cost < 0))
    )
      throw Error("Usage records need recovery");
  }
  record(id: string, entry: UsageEntry) {
    this.validate(entry);
    if (typeof id !== "string" || !id || id.length > 256)
      throw Error("Invalid usage record");
    if (Object.hasOwn(this.events, id)) return;
    Object.defineProperty(this.events, id, {
      value: structuredClone(entry),
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const p = join(this.root, "agent-usage.json");
    writeFileSync(
      p + ".tmp",
      JSON.stringify({ version: 1, events: this.events }),
      { mode: 0o600 },
    );
    renameSync(p + ".tmp", p);
  }
  message(ws: string, thread: string, m: AssistantMessage) {
    const id = digest(
      JSON.stringify([thread, m.timestamp, m.content, m.usage]),
    );
    this.record(id, {
      workspaceId: ws,
      threadId: thread,
      provider: m.provider,
      inputTokens: m.usage.input + m.usage.cacheRead + m.usage.cacheWrite,
      outputTokens: m.usage.output,
      cost:
        m.provider === "openai-codex" ||
        (isApiProvider(m.provider) &&
          m.usage.cost.total === 0 &&
          m.usage.totalTokens > 0)
          ? null
          : m.usage.cost.total,
      at: new Date(m.timestamp).toISOString(),
    });
  }
  entries() {
    return Object.values(this.events).map((v) => ({ ...v }));
  }
  totals(threadId: string) {
    return this.entries()
      .filter((e) => e.threadId === threadId)
      .reduce(
        (s, e) => ({
          inputTokens: s.inputTokens + e.inputTokens,
          outputTokens: s.outputTokens + e.outputTokens,
          estimatedCost: s.estimatedCost + (e.cost ?? 0),
          unpriced: s.unpriced + (e.cost === null ? 1 : 0),
        }),
        { inputTokens: 0, outputTokens: 0, estimatedCost: 0, unpriced: 0 },
      );
  }
}
