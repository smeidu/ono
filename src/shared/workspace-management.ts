import { t as uiText } from "./i18n";
import type { BrowserWindowState, Workspace } from "./contracts";
import {
  serializeState,
  validateSaved,
  SESSION_VERSION,
  type SavedState,
} from "./persistence";

export type WorkspaceChange =
  | { action: "delete"; workspaceId: string; confirmationId: string }
  | {
      action: "move";
      workspaceId: string;
      windowId: string;
      destinationId: string;
    };
export type WorkspaceResult = {
  state: SavedState;
  revision: string;
  warning?: string;
  moved?: BrowserWindowState;
  backupName?: string;
};
export type StorageRecovery = {
  warning: string;
  recoverable: boolean;
  workspaceCount: number;
};

/** Validate the live snapshot, including unpinned windows, through the saved schema. */
export function liveState(value: unknown): SavedState {
  const raw = value as SavedState;
  if (
    !raw ||
    ![1, 2, 3, SESSION_VERSION].includes(raw.version) ||
    !Array.isArray(raw.workspaces)
  )
    throw new Error(uiText("Invalid project snapshot"));
  return validateSaved({
    ...raw,
    version: SESSION_VERSION,
    workspaces: raw.workspaces.map((w) => ({
      ...w,
      layoutMode: w.layoutMode === "overview" ? w.priorLayout : w.layoutMode,
    })),
  });
}
function removeWindow(w: Workspace, id: string): Workspace {
  const focused = w.windows[w.focusIndex]?.id;
  const windows = w.windows.filter((x) => x.id !== id);
  const index = windows.findIndex((x) => x.id === focused);
  const layoutMode = windows.length
    ? w.layoutMode === "overview"
      ? w.priorLayout
      : w.layoutMode
    : "half";
  return {
    ...w,
    windows,
    focusIndex: index < 0 ? Math.min(w.focusIndex, windows.length - 1) : index,
    layoutMode,
    selection: [],
    overviewQuery: "",
  };
}
/** Apply a main-approved operation without replacing unrelated, newer UI state. */
export function changeWorkspaces<
  T extends { workspaces: Workspace[]; activeWorkspaceId: string },
>(state: T, change: WorkspaceChange, moved?: BrowserWindowState): T {
  const from = state.workspaces.find((w) => w.id === change.workspaceId);
  if (!from) throw new Error(uiText("Project no longer exists"));
  if (change.action === "delete") {
    if (state.workspaces.length === 1)
      throw new Error(uiText("The last project cannot be deleted"));
    const index = state.workspaces.indexOf(from);
    const workspaces = state.workspaces.filter((w) => w.id !== from.id);
    return {
      ...state,
      workspaces,
      activeWorkspaceId:
        state.activeWorkspaceId === from.id
          ? workspaces[Math.min(index, workspaces.length - 1)].id
          : state.activeWorkspaceId,
    };
  }
  if (
    !moved ||
    moved.id !== change.windowId ||
    moved.workspaceId !== change.destinationId ||
    change.destinationId === from.id ||
    !from.windows.some((w) => w.id === change.windowId) ||
    !state.workspaces.some((w) => w.id === change.destinationId)
  )
    throw new Error(
      uiText("Window or destination changed. Reopen Move to project."),
    );
  return {
    ...state,
    workspaces: state.workspaces.map((w) =>
      w.id === from.id
        ? removeWindow(w, moved.id)
        : w.id === moved.workspaceId
          ? {
              ...w,
              windows: [...w.windows, moved],
              focusIndex: w.windows.length ? w.focusIndex : 0,
              layoutMode:
                w.layoutMode === "overview" ? w.priorLayout : w.layoutMode,
              selection: [],
              overviewQuery: "",
            }
          : w,
    ),
  };
}
export const savedChange = (
  state: SavedState,
  change: WorkspaceChange,
  moved?: BrowserWindowState,
) => serializeState(changeWorkspaces(state, change, moved));
