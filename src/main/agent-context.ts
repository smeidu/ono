import {
  type ConversationCodec,
  legacyRecords,
  overhead,
} from "./conversation-storage";
import { PROVIDERS } from "../shared/intelligence";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { validId } from "./content-folders";
import type { RequestContext } from "../shared/agent-context";
import type { WorkspaceFileChange } from "./workspace-session";

const limit = 2_000_000;
const unavailable =
  "This saved request context is missing, damaged or from an unsupported version. Its original data is preserved. The conversation is still available; older context is never rebuilt from today's settings.";

/** Initial context only. Never accept provider headers, credentials or reasoning. */
export class ContextStore {
  constructor(
    private internal: string,
    private records: ConversationCodec = legacyRecords,
  ) {}
  private directory(threadId: string) {
    if (!validId(threadId)) throw new Error("Invalid conversation");
    const root = join(this.internal, "contexts");
    const dir = join(root, threadId);
    for (const p of [root, dir])
      if (existsSync(p) && lstatSync(p).isSymbolicLink())
        throw new Error("Linked request context storage is unavailable");
    return dir;
  }
  save(workspaceId: string, threadId: string, snapshot: RequestContext) {
    if (!validId(workspaceId) || !validId(snapshot.runId))
      throw new Error("Invalid request context");
    const dir = this.directory(threadId);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, snapshot.runId + ".json");
    if (existsSync(file)) throw new Error("Request context is already saved");
    const bytes = Buffer.from(
      JSON.stringify({ version: 1, workspaceId, threadId, snapshot }),
    );
    if (bytes.length > limit)
      throw new Error(
        "This request context is too large. Start a shorter conversation.",
      );
    writeFileSync(
      file + ".tmp",
      this.records.seal("contexts/" + threadId + "/" + snapshot.runId, bytes),
      { mode: 0o600, flag: "wx" },
    );
    renameSync(file + ".tmp", file);
  }
  read(workspaceId: string, threadId: string, runId: string): RequestContext {
    if (!validId(workspaceId) || !validId(runId))
      throw new Error("Invalid request context");
    try {
      const file = join(this.directory(threadId), runId + ".json");
      const stat = lstatSync(file);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.size > limit + overhead
      )
        throw new Error("Invalid context file");
      const bytes = this.records.read(
        "contexts/" + threadId + "/" + runId,
        readFileSync(file),
      );
      if (bytes.length > limit) throw Error("Oversized context");
      const record = JSON.parse(bytes.toString());
      const s = record.snapshot;
      if (
        record.version !== 1 ||
        record.workspaceId !== workspaceId ||
        record.threadId !== threadId ||
        s?.version !== 1 ||
        s.runId !== runId ||
        !validId(s.originWorkspaceId) ||
        !validId(s.originThreadId) ||
        typeof s.capturedAt !== "string" ||
        typeof s.request !== "string" ||
        !["live", "sample", "navigation"].includes(s.kind) ||
        (s.kind === "live" &&
          (!s.selection ||
            !(
              typeof s.selection.provider === "string" &&
              Object.hasOwn(PROVIDERS, s.selection.provider)
            ) ||
            typeof s.selection.model !== "string" ||
            typeof s.payload?.instructions !== "string" ||
            !s.payload.data ||
            typeof s.payload.data !== "object" ||
            Array.isArray(s.payload.data) ||
            !Array.isArray(s.payload.tools) ||
            !Array.isArray(s.payload.messages) ||
            !s.payload.messages.every(
              (m: any) =>
                m &&
                ["user", "assistant"].includes(m.role) &&
                typeof m.content === "string",
            ))) ||
        (s.kind !== "live" && (s.payload !== null || s.selection !== null))
      )
        throw new Error("Invalid context record");
      return s;
    } catch {
      throw new Error(unavailable);
    }
  }
  copy(
    workspaceId: string,
    threadId: string,
    to: string,
    copiedThreadId: string,
    runIds: string[],
  ): WorkspaceFileChange | null {
    if (!runIds.length) return null;
    this.directory(copiedThreadId);
    const files: Record<string, Buffer> = {};
    let total = 0;
    for (const runId of runIds) {
      const snapshot = this.read(workspaceId, threadId, runId);
      const bytes = Buffer.from(
        JSON.stringify({
          version: 1,
          workspaceId: to,
          threadId: copiedThreadId,
          snapshot,
        }),
      );
      total += bytes.length;
      if (total > 32_000_000)
        throw new Error(
          "This conversation has too much saved context to move in one operation.",
        );
      files[runId + ".json"] = this.records.seal(
        "contexts/" + copiedThreadId + "/" + runId,
        bytes,
      );
    }
    return { path: `contexts/${copiedThreadId}`, files };
  }
}
