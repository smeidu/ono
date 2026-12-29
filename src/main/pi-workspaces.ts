import type { SavedState } from "../shared/persistence";

/** Omit obsolete conversations; keep current/recoverable windows and their focus. */
export function piWorkspaceState(
  state: SavedState | null,
  keepThreadWindow: (workspaceId: string, threadId: string) => boolean,
): SavedState | null {
  if (!state) return null;
  return {
    ...state,
    workspaces: state.workspaces.map((workspace) => {
      const focused = workspace.windows[workspace.focusIndex]?.id;
      const windows = workspace.windows
        .filter(
          (w) =>
            w.kind !== "thread" ||
            (!!w.refId && keepThreadWindow(workspace.id, w.refId)),
        )
        .map((w) =>
          w.kind === "web" &&
          !(
            w.browserThreadId &&
            keepThreadWindow(workspace.id, w.browserThreadId)
          )
            ? {
                ...w,
                browserThreadId: undefined,
                chatOpen: false,
                attention: undefined,
              }
            : w,
        );
      const focus = windows.findIndex((w) => w.id === focused);
      return {
        ...workspace,
        windows,
        focusIndex:
          focus >= 0
            ? focus
            : Math.min(workspace.focusIndex, windows.length - 1),
      };
    }),
  };
}
