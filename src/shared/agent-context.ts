import type { Selection } from "./intelligence";

export type ContextMessage = { role: "user" | "assistant"; content: string };
export type ContextPayload = {
  instructions: string;
  data: Record<string, unknown>;
  messages: ContextMessage[];
  tools: unknown[];
  providerMessages?: unknown[];
  pendingUserMessage?: string;
};
export type ContextSummary = {
  runId: string;
  capturedAt: string;
  request: string;
  kind: "live" | "sample" | "navigation";
};
export type RequestContext = ContextSummary & {
  version: 1;
  originWorkspaceId: string;
  originThreadId: string;
  selection: Selection | null;
  payload: ContextPayload | null;
};
export type ContextPreview = {
  selection: Selection;
  payload: ContextPayload;
  refreshPageOnSubmit: boolean;
  capturedAt: string;
};
