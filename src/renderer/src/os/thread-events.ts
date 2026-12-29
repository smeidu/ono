import { useOS } from "./store";
import { useAgentState } from "./agent-state";

/** One receiver per subscription; late events must not recreate closed surfaces. */
export function threadEventReceiver() {
  const seen = new Map<
    string,
    { sequence: number; runId?: string; ended: boolean; state: string }
  >();
  return (e: any) => {
    if (
      e.thread?.id !== e.threadId ||
      e.thread.workspaceId !== e.workspaceId ||
      !Number.isSafeInteger(e.sequence)
    )
      return;
    const state = useOS.getState();
    const workspace = state.workspaces.find((w) => w.id === e.workspaceId);
    if (!workspace) return;
    const key = `${e.workspaceId}:${e.threadId}`;
    const prior = seen.get(key);
    if (
      prior &&
      (e.sequence <= prior.sequence ||
        (prior.ended &&
          prior.runId === e.runId &&
          e.thread.state !== prior.state))
    )
      return;
    seen.set(key, {
      sequence: e.sequence,
      runId: e.runId,
      state: e.thread.state,
      ended: ["done", "failed", "cancelled", "interrupted"].includes(
        e.thread.state,
      ),
    });
    useAgentState.getState().update(e.workspaceId, e.threadId, e.thread.state);
    const attention = ["blocked", "failed"].includes(e.thread.state)
      ? "blocked"
      : e.thread.state === "done"
        ? "done"
        : undefined;
    if (e.thread.browserWindowId) {
      const browser = workspace.windows.find(
        (w) => w.kind === "web" && w.id === e.thread.browserWindowId,
      );
      const conversation = workspace.windows.find(
        (w) => w.kind === "thread" && w.refId === e.threadId,
      );
      if (!browser && !conversation) return;
      if (browser)
        state.update(browser.id, { browserThreadId: e.threadId, attention });
      if (conversation)
        state.update(conversation.id, { title: e.thread.title, attention });
    } else {
      const current = workspace.windows.find(
        (w) => w.kind === "thread" && w.refId === e.threadId,
      );
      if (
        !current &&
        state.closed.some(
          (w) =>
            w.workspaceId === e.workspaceId &&
            w.kind === "thread" &&
            w.refId === e.threadId,
        )
      )
        return;
      state.peer(e.workspaceId, "thread", e.threadId, false);
      const item = useOS
        .getState()
        .workspaces.find((w) => w.id === e.workspaceId)
        ?.windows.find((w) => w.kind === "thread" && w.refId === e.threadId);
      if (item)
        state.update(item.id, {
          title: e.thread.title,
          attention,
          workspaceAgent: e.thread.workspaceAgent === true,
        });
    }
    if (e.thread.state === "done" && e.thread.artifactId) {
      const closed = state.closed.some(
        (w) =>
          w.workspaceId === e.workspaceId &&
          w.kind === "artifact" &&
          w.refId === e.thread.artifactId,
      );
      if (!closed)
        state.peer(e.workspaceId, "artifact", e.thread.artifactId, false);
    }
  };
}
