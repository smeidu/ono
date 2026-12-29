import type {
  BrowserWindowState,
  NavigationPreferences,
  Workspace,
  View,
} from "./contracts";

export const DEFAULT_SIDEBAR_WIDTH = 280;
export function clampSidebarWidth(width: number) {
  return Number.isFinite(width)
    ? Math.max(220, Math.min(380, width))
    : DEFAULT_SIDEBAR_WIDTH;
}
export function sidebarSpace(viewport: number, width: number) {
  return viewport < 700
    ? 0
    : Math.min(clampSidebarWidth(width), viewport - 480);
}
export function displayWindows(windows: BrowserWindowState[]) {
  return [
    ...windows.filter((w) => w.pinned),
    ...windows.filter((w) => !w.pinned),
  ];
}
/** Keep one pinned-first order for the strip, shortcuts, Overview and saved state. */
export function groupWorkspaceWindows(workspace: Workspace): Workspace {
  const windows = displayWindows(workspace.windows);
  if (windows.every((item, index) => item === workspace.windows[index]))
    return workspace;
  const focusedId = workspace.windows[workspace.focusIndex]?.id;
  return {
    ...workspace,
    windows,
    focusIndex: windows.findIndex((item) => item.id === focusedId),
  };
}
export function effectiveView(
  state: Pick<NavigationPreferences, "navigationMode"> & {
    activeWorkspaceId: string;
    workspaces: Workspace[];
    sidebarPresentation?: "focused" | "full" | "overview";
    handsFreeOverview?: boolean;
    canvasOverview?: boolean;
  },
): View {
  if (state.navigationMode === "handsFree")
    return state.handsFreeOverview ? "overview" : "full";
  if (state.navigationMode === "canvas")
    return state.canvasOverview ? "overview" : "canvas";
  if (state.navigationMode === "sidebar")
    return state.sidebarPresentation === "overview" ? "overview" : "sidebar";
  return (
    state.workspaces.find((w) => w.id === state.activeWorkspaceId)
      ?.layoutMode ?? "half"
  );
}
export function windowGlyph(item: BrowserWindowState) {
  return {
    web: "globe",
    thread: "bot",
    files: "files",
    document: "edit",
    artifact: "image",
    trip: "files",
    system: "gear",
  }[item.kind];
}
