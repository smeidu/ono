import type { Message, ImageContent } from "@earendil-works/pi-ai";
import type { Selection } from "../shared/intelligence";

export type PiTool = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};
export type PiRequest = {
  runId: string;
  selection: Selection;
  reasoning?: import("../shared/reasoning").Reasoning;
  key: string;
  instructions: string;
  messages: Message[];
  prompt?: string;
  images?: ImageContent[];
  tools: PiTool[];
  apiModel?: import("../shared/intelligence").ApiModel;
  chatgptModel?: import("../shared/chatgpt-models").ChatGPTModel;
  local?: import("../shared/local-models").LocalRuntime;
};
export type PiEvent =
  | { type: "auth" }
  | { type: "model"; contextWindow: number }
  | { type: "text"; text: string }
  | { type: "message"; message: Message }
  | { type: "tool"; callId: string; name: string; args: unknown };
export type PiRunner = (
  request: PiRequest,
  signal: AbortSignal,
  event: (event: PiEvent) => Promise<unknown>,
) => Promise<void>;

// The child is trusted application code, but its messages include provider input.
// Reject malformed/oversized data before saving it or dispatching a tool.
export function piMessage(value: unknown): Message {
  const m = value as Message;
  if (
    !m ||
    !["user", "assistant", "toolResult"].includes(m.role) ||
    !Number.isFinite(m.timestamp) ||
    JSON.stringify(m).length > 10_000_000
  )
    throw new Error("Invalid Pi message");
  if (
    !(m.role === "user" && typeof m.content === "string") &&
    (!Array.isArray(m.content) ||
      !m.content.every(
        (c: any) =>
          (c.type === "text" && typeof c.text === "string") ||
          (c.type === "image" &&
            m.role === "user" &&
            c.mimeType === "image/png" &&
            typeof c.data === "string" &&
            c.data.length <= 3_500_000 &&
            /^[A-Za-z0-9+/]*={0,2}$/.test(c.data)) ||
          (c.type === "thinking" && typeof c.thinking === "string") ||
          (c.type === "toolCall" &&
            typeof c.id === "string" &&
            c.id.length <= 256 &&
            typeof c.name === "string" &&
            !!c.arguments &&
            typeof c.arguments === "object"),
      ))
  )
    throw new Error("Invalid Pi content");
  if (m.role === "assistant") {
    if (
      !m.usage ||
      ![
        m.usage.input,
        m.usage.output,
        m.usage.cacheRead,
        m.usage.cacheWrite,
        m.usage.cost?.total,
      ].every((n) => Number.isFinite(n) && n >= 0) ||
      !["stop", "length", "toolUse", "error", "aborted"].includes(m.stopReason)
    )
      throw new Error("Invalid Pi usage");
    // Never retain raw SDK/provider diagnostics in a conversation.
    if (m.errorMessage) m.errorMessage = "Provider request did not complete.";
  }
  if (
    m.role === "toolResult" &&
    (typeof m.toolCallId !== "string" ||
      typeof m.toolName !== "string" ||
      typeof m.isError !== "boolean")
  )
    throw new Error("Invalid Pi tool result");
  return m;
}

export function piEvent(value: unknown): PiEvent {
  const e = value as PiEvent;
  if (e?.type === "auth") return { type: "auth" };
  if (
    e?.type === "text" &&
    typeof e.text === "string" &&
    e.text.length <= 100_000
  )
    return e;
  if (
    e?.type === "model" &&
    Number.isSafeInteger(e.contextWindow) &&
    e.contextWindow > 0 &&
    e.contextWindow <= 100_000_000
  )
    return e;
  if (e?.type === "message")
    return { type: "message", message: piMessage(e.message) };
  if (
    e?.type === "tool" &&
    typeof e.callId === "string" &&
    e.callId.length <= 256 &&
    typeof e.name === "string" &&
    e.args &&
    typeof e.args === "object" &&
    !Array.isArray(e.args) &&
    JSON.stringify(e.args).length <= 2_000_000
  )
    return e;
  throw new Error("Invalid Pi event");
}
