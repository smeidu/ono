import { t as uiText } from "../../../shared/i18n";
import { cleanDrawings, type Drawing } from "../../../shared/canvas-drawings";
import {
  normalizeCanvas,
  validCamera,
  validPlacement,
  type CanvasCamera,
  type CanvasPlacement,
  type CanvasRelationship,
  type CanvasState,
} from "../../../shared/canvas";
import {
  DEFAULT_THEME,
  einkWebApps,
  type EinkWebApp,
} from "../../../shared/appearance";
import type { OnboardingStatus } from "../../../shared/onboarding";
import { clampSplitWidth, splitAnchor } from "../../../shared/geometry";
import { validateSaved } from "../../../shared/persistence";
import {
  DEFAULT_SEARCH_ENGINE,
  searchEngine,
  type SearchEngine,
} from "../../../shared/browser-search";
import { validWorkspaceBackground } from "../../../shared/workspace-background";
import { create } from "zustand";
import {
  clampSidebarWidth,
  groupWorkspaceWindows,
  DEFAULT_SIDEBAR_WIDTH,
} from "../../../shared/navigation";
import {
  changeWorkspaces,
  type StorageRecovery,
  type WorkspaceChange,
} from "../../../shared/workspace-management";
import type {
  Workspace,
  WorkspaceBackground,
  BrowserWindowState,
  Theme,
  NavigationPreferences,
  SidebarPresentation,
  View,
} from "../../../shared/contracts";
const workspace = (id: string, title: string): Workspace => ({
  id,
  title,
  icon: "home",
  windows: [],
  focusIndex: -1,
  layoutMode: "half",
  priorLayout: "half",
  overviewQuery: "",
  selection: [],
});
export type SettingsSection =
  | "voice"
  | "appearance"
  | "intelligence"
  | "agent"
  | "browsing"
  | "passwords"
  | "keyboard"
  | "updates"
  | "advanced";
interface State extends NavigationPreferences {
  onboarding: OnboardingStatus;
  onboardingOpen: boolean;
  openWelcomeTour(): void;
  handsFreeOverview: boolean;
  canvasOverview: boolean;
  canvasFocusedId: string | null;
  canvasOperatorOpen: boolean;
  setCanvasFocus(id: string | null): void;
  setCanvasOperator(open: boolean): void;
  setCanvasCamera(workspaceId: string, camera: CanvasCamera): void;
  setCanvasPlacement(
    workspaceId: string,
    id: string,
    placement: CanvasPlacement,
    revision?: number,
  ): boolean;
  setCanvasPlacements(
    workspaceId: string,
    changes: { id: string; placement: CanvasPlacement; revision: number }[],
    drawings?: Drawing[],
  ): boolean;
  connectCanvas(workspaceId: string, relationship: CanvasRelationship): void;
  disconnectCanvas(workspaceId: string, id: string): void;
  restoreCanvas(workspaceId: string, canvas: CanvasState): void;
  addTrip(
    workspaceId: string,
    title: string,
    trip: import("../../../shared/trip").TripPanel,
  ): string;
  settingsOpen: boolean;
  settingsSection: SettingsSection;
  openSettings(section?: SettingsSection): void;
  closeSettings(): void;
  sidebarPresentation: SidebarPresentation;
  sidebarOverviewOrigin: "focused" | "full";
  sidebarDrawerOpen: boolean;
  navigationRevision: number;
  directNavigationRevision: number;
  chooseUIMode(mode: NavigationPreferences["navigationMode"]): void;
  chooseView(view: View): void;
  activateWindow(workspaceId: string, windowId: string): void;
  setWorkspaceExpanded(id: string, expanded: boolean): void;
  setSidebarWidth(width: number): void;
  setSidebarDrawer(open: boolean): void;
  workspaces: Workspace[];
  activeWorkspaceId: string;
  theme: Theme;
  einkWebApps: EinkWebApp[];
  setEinkWebApp(app: EinkWebApp, enabled: boolean): void;
  searchEngine: SearchEngine;
  notice: string;
  noticeRevision: number;
  noticePersistent: boolean;
  closed: BrowserWindowState[];
  managementBusy: boolean;
  storageRecovery: StorageRecovery | null;
  applyWorkspaceChange(
    change: WorkspaceChange,
    moved?: BrowserWindowState,
  ): void;
  setTheme(t: Theme): void;
  setSearchEngine(engine: SearchEngine): void;
  setNotice(n: string, persistent?: boolean): void;
  open(
    url: string,
    workspaceId?: string,
    kind?: "web" | "system",
    focus?: boolean,
  ): string;
  focus(id: string): void;
  reorderWindow(
    workspaceId: string,
    sourceId: string,
    targetId: string,
    placement: "before" | "after",
  ): void;
  step(d: number): void;
  close(id?: string, workspaceId?: string): void;
  pin(id?: string): void;
  hydrate(value: unknown): void;
  peer(
    workspaceId: string,
    kind: "files" | "document" | "thread" | "artifact",
    refId?: string,
    focus?: boolean,
  ): void;
  overview(id?: string): void;
  query(value: string): void;
  full(): void;
  setSplitWidth(value: number, workspaceId?: string): void;
  setWindowWidth(id: string, value?: number): void;
  switchWorkspace(id: string, showOverview?: boolean): void;
  newWorkspace(project?: Workspace): void;
  setFilesLocation(id: string, token: string, directory: string): void;
  setProjectInstructions(id: string, value: string): void;
  updateWorkspace(id: string, patch: Pick<Workspace, "title" | "icon">): void;
  setWorkspaceBackground(id: string, background?: WorkspaceBackground): void;
  reopen(): void;
  update(id: string, patch: Partial<BrowserWindowState>): void;
}
const reveal = (s: State, id: string) =>
  s.navigationMode === "sidebar" && !s.expandedWorkspaceIds.includes(id)
    ? [...s.expandedWorkspaceIds, id]
    : s.expandedWorkspaceIds;
const focusWithinSplit = (w: Workspace, index: number): Workspace => {
  const currentAnchor = splitAnchor(
    w.windows.length,
    w.focusIndex,
    w.windows.findIndex((item) => item.id === w.splitAnchorId),
  );
  return {
    ...w,
    focusIndex: index,
    splitAnchorId:
      w.windows[splitAnchor(w.windows.length, index, currentAnchor)]?.id,
  };
};
const leaveOverview = (w: Workspace): Workspace => ({
  ...w,
  overviewQuery: "",
  selection: [],
  layoutMode: w.layoutMode === "overview" ? w.priorLayout : w.layoutMode,
});
export const useOS = create<State>((rawSet, get) => {
  // Enforce the same order after every source of windows: opens, moves, pinning,
  // reopening and restoration. Preserve identity so live guests are not remounted.
  const set = (update: Partial<State> | ((state: State) => Partial<State>)) =>
    rawSet((state) => {
      const next = typeof update === "function" ? update(state) : update;
      if (!next.workspaces) return next;
      const workspaces = next.workspaces.map((w) =>
        groupWorkspaceWindows(
          normalizeCanvas(
            w,
            (next.navigationMode ?? state.navigationMode) === "canvas",
          ),
        ),
      );
      return workspaces.every((w, index) => w === next.workspaces![index])
        ? next
        : { ...next, workspaces };
    });
  return {
    onboarding: "pending",
    onboardingOpen: false,
    openWelcomeTour: () => set({ onboardingOpen: true, settingsOpen: false }),
    canvasFocusedId: null,
    canvasOperatorOpen: true,
    setCanvasFocus: (id) =>
      set((s) => {
        const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId)!;
        const item = ws.windows.find((w) => w.id === id);
        if (id && !item) return {};
        return {
          canvasOverview: false,
          canvasFocusedId: item?.workspaceAgent ? null : id,
          ...(item?.workspaceAgent ? { canvasOperatorOpen: true } : {}),
          navigationRevision: s.navigationRevision + 1,
          ...(item
            ? {
                workspaces: s.workspaces.map((w) =>
                  w.id === ws.id
                    ? { ...w, focusIndex: w.windows.indexOf(item) }
                    : w,
                ),
              }
            : {}),
        };
      }),
    setCanvasOperator: (canvasOperatorOpen) => set({ canvasOperatorOpen }),
    setCanvasCamera: (workspaceId, camera) => {
      if (!validCamera(camera)) return;
      set((s) => ({
        workspaces: s.workspaces.map((w) =>
          w.id === workspaceId && w.canvas
            ? { ...w, canvas: { ...w.canvas, camera } }
            : w,
        ),
      }));
    },
    setCanvasPlacements: (workspaceId, changes, drawings) => {
      const ws = get().workspaces.find((w) => w.id === workspaceId);
      if (
        !ws?.canvas ||
        (!changes.length && !drawings) ||
        (drawings &&
          cleanDrawings(drawings, new Set(ws.windows.map((w) => w.id)))
            .length !== drawings.length) ||
        changes.length > 512 ||
        new Set(changes.map((c) => c.id)).size !== changes.length ||
        changes.some(
          (c) =>
            !Number.isSafeInteger(c.revision) ||
            c.revision < 0 ||
            !validPlacement(c.placement) ||
            !ws.windows.some((w) => w.id === c.id) ||
            !ws.canvas!.placements[c.id] ||
            ws.canvas!.placements[c.id]?.revision !== c.revision,
        )
      )
        return false;
      set((s) => ({
        workspaces: s.workspaces.map((w) =>
          w.id === workspaceId && w.canvas
            ? {
                ...w,
                canvas: {
                  ...w.canvas,
                  ...(drawings ? { drawings } : {}),
                  placements: {
                    ...w.canvas.placements,
                    ...Object.fromEntries(
                      changes.map((c) => [
                        c.id,
                        { ...c.placement, revision: c.revision + 1 },
                      ]),
                    ),
                  },
                },
              }
            : w,
        ),
      }));
      return true;
    },
    setCanvasPlacement: (workspaceId, id, placement, revision) => {
      if (!validPlacement(placement)) return false;
      const ws = get().workspaces.find((w) => w.id === workspaceId);
      const current = ws?.canvas?.placements[id];
      if (
        !ws?.windows.some((w) => w.id === id) ||
        !current ||
        (revision !== undefined && current.revision !== revision)
      )
        return false;
      set((s) => ({
        workspaces: s.workspaces.map((w) =>
          w.id === workspaceId && w.canvas
            ? {
                ...w,
                canvas: {
                  ...w.canvas,
                  placements: {
                    ...w.canvas.placements,
                    [id]: { ...placement, revision: current.revision + 1 },
                  },
                },
              }
            : w,
        ),
      }));
      return true;
    },
    connectCanvas: (workspaceId, relationship) =>
      set((s) => ({
        workspaces: s.workspaces.map((w) =>
          w.id === workspaceId && w.canvas
            ? {
                ...w,
                canvas: {
                  ...w.canvas,
                  relationships: [
                    ...w.canvas.relationships.filter(
                      (r) => r.id !== relationship.id,
                    ),
                    relationship,
                  ],
                },
              }
            : w,
        ),
      })),
    disconnectCanvas: (workspaceId, id) =>
      set((s) => ({
        workspaces: s.workspaces.map((w) =>
          w.id === workspaceId && w.canvas
            ? {
                ...w,
                canvas: {
                  ...w.canvas,
                  relationships: w.canvas.relationships.filter(
                    (r) => r.id !== id,
                  ),
                },
              }
            : w,
        ),
      })),
    restoreCanvas: (workspaceId, canvas) =>
      set((s) => ({
        workspaces: s.workspaces.map((w) =>
          w.id === workspaceId ? { ...w, canvas } : w,
        ),
      })),
    addTrip: (workspaceId, title, trip) => {
      const id = crypto.randomUUID();
      set((s) => ({
        workspaces: s.workspaces.map((w) =>
          w.id === workspaceId
            ? {
                ...w,
                windows: [
                  ...w.windows,
                  {
                    id,
                    workspaceId,
                    kind: "trip" as const,
                    title,
                    trip,
                    url: "",
                    pinned: false,
                  },
                ],
                focusIndex: Math.max(w.focusIndex, 0),
              }
            : w,
        ),
      }));
      return id;
    },
    settingsOpen: false,
    settingsSection: "appearance",
    openSettings: (section) =>
      set({
        settingsOpen: true,
        ...(section ? { settingsSection: section } : {}),
      }),
    closeSettings: () => set({ settingsOpen: false }),
    handsFreeOverview: false,
    canvasOverview: false,
    navigationMode: "workspace",
    sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
    expandedWorkspaceIds: ["hq"],
    sidebarPresentation: "focused",
    sidebarOverviewOrigin: "focused",
    sidebarDrawerOpen: false,
    navigationRevision: 0,
    directNavigationRevision: -1,
    setSidebarWidth: (width) => set({ sidebarWidth: clampSidebarWidth(width) }),
    setSidebarDrawer: (sidebarDrawerOpen) => set({ sidebarDrawerOpen }),
    setWorkspaceExpanded: (id, expanded) =>
      set((s) =>
        !s.workspaces.some((w) => w.id === id)
          ? {}
          : {
              expandedWorkspaceIds: expanded
                ? [...new Set([...s.expandedWorkspaceIds, id])]
                : s.expandedWorkspaceIds.filter((x) => x !== id),
            },
      ),
    chooseUIMode: (navigationMode) =>
      set((s) =>
        s.navigationMode === navigationMode
          ? s
          : {
              navigationMode,
              handsFreeOverview: false,
              canvasOverview: false,
              canvasFocusedId: s.canvasFocusedId,
              workspaces: s.workspaces,
              sidebarPresentation: "focused",
              sidebarOverviewOrigin: "focused",
              sidebarDrawerOpen: false,
              navigationRevision: s.navigationRevision + 1,
              expandedWorkspaceIds:
                navigationMode === "sidebar"
                  ? [
                      ...new Set([
                        ...s.expandedWorkspaceIds,
                        s.activeWorkspaceId,
                      ]),
                    ]
                  : s.expandedWorkspaceIds,
            },
      ),
    chooseView: (view) => {
      const s = get();
      if (s.navigationMode === "handsFree") {
        set({
          handsFreeOverview: view === "overview",
          navigationRevision: s.navigationRevision + 1,
        });
        return;
      }
      if (
        s.navigationMode === "canvas" &&
        (view === "canvas" || view === "overview")
      ) {
        if (s.canvasOverview !== (view === "overview")) s.overview();
        return;
      }
      if (view === "canvas") {
        s.chooseUIMode("canvas");
        return;
      }
      if (s.navigationMode === "canvas") s.chooseUIMode("workspace");
      if (view === "sidebar") {
        s.chooseUIMode("sidebar");
        return;
      }
      if (s.navigationMode === "sidebar") {
        if (view === "overview" && s.sidebarPresentation !== "overview")
          s.overview();
        return;
      }
      if (view === "overview") {
        if (
          s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.layoutMode !==
          "overview"
        )
          s.overview();
        return;
      }
      set((s) => ({
        sidebarDrawerOpen: false,
        navigationRevision: s.navigationRevision + 1,
        workspaces: s.workspaces.map((w) =>
          w.id === s.activeWorkspaceId
            ? {
                ...leaveOverview(w),
                layoutMode: w.windows.length ? view : "half",
              }
            : w,
        ),
      }));
    },
    activateWindow: (workspaceId, windowId) =>
      set((s) => {
        const owner = s.workspaces.find((w) => w.id === workspaceId);
        const index = owner?.windows.findIndex((w) => w.id === windowId) ?? -1;
        if (index < 0)
          return {
            notice: uiText("That window is no longer available."),
            noticeRevision: s.noticeRevision + 1,
            noticePersistent: false,
          };
        return {
          activeWorkspaceId: workspaceId,
          handsFreeOverview: false,
          canvasOverview: false,
          ...(s.navigationMode === "canvas"
            ? {
                canvasFocusedId: owner!.windows[index].workspaceAgent
                  ? null
                  : windowId,
                canvasOperatorOpen: true,
              }
            : {}),
          sidebarPresentation: "focused",
          sidebarDrawerOpen: false,
          navigationRevision: s.navigationRevision + 1,
          expandedWorkspaceIds: reveal(s, workspaceId),
          workspaces: s.workspaces.map((w) => {
            const next = ["sidebar", "handsFree"].includes(s.navigationMode)
              ? w
              : leaveOverview(w);
            return w.id === workspaceId
              ? s.navigationMode === "handsFree"
                ? { ...next, focusIndex: index }
                : focusWithinSplit(next, index)
              : next;
          }),
        };
      }),
    workspaces: [workspace("hq", "HQ")],
    activeWorkspaceId: "hq",
    theme: DEFAULT_THEME,
    einkWebApps: [],
    searchEngine: DEFAULT_SEARCH_ENGINE,
    notice: "",
    noticeRevision: 0,
    noticePersistent: false,
    closed: [],
    managementBusy: false,
    storageRecovery: null,
    applyWorkspaceChange: (change, moved) =>
      set((s) => {
        const next = changeWorkspaces(s, change, moved);
        return {
          ...next,
          canvasOverview:
            s.canvasOverview && next.activeWorkspaceId === s.activeWorkspaceId,
          expandedWorkspaceIds: next.expandedWorkspaceIds.filter((id) =>
            next.workspaces.some((w) => w.id === id),
          ),
          sidebarPresentation:
            next.activeWorkspaceId !== s.activeWorkspaceId
              ? "focused"
              : s.sidebarPresentation,
          navigationRevision: s.navigationRevision + 1,
          closed: s.closed.filter((w) =>
            change.action === "delete"
              ? w.workspaceId !== change.workspaceId
              : w.id !== change.windowId,
          ),
        };
      }),
    setTheme: (theme) => set({ theme }),
    setEinkWebApp: (app, enabled) =>
      set((s) => ({
        einkWebApps: einkWebApps(
          enabled
            ? [...s.einkWebApps, app]
            : s.einkWebApps.filter((id) => id !== app),
        ),
      })),
    setSearchEngine: (engine) => set({ searchEngine: searchEngine(engine) }),
    setNotice: (notice, persistent = false) =>
      set((state) => ({
        notice,
        noticeRevision: state.noticeRevision + 1,
        noticePersistent: persistent,
      })),
    setWorkspaceBackground: (id, background) => {
      if (background !== undefined && !validWorkspaceBackground(background))
        return;
      set((s) => ({
        workspaces: s.workspaces.map((w) =>
          w.id === id ? { ...w, background } : w,
        ),
      }));
    },
    updateWorkspace: (id, patch) => {
      const title = patch.title.trim();
      if (!title || title.length > 120 || !patch.icon || patch.icon.length > 32)
        return;
      set((s) => ({
        workspaces: s.workspaces.map((w) =>
          w.id === id ? { ...w, title, icon: patch.icon } : w,
        ),
      }));
    },
    open: (
      url,
      workspaceId = get().activeWorkspaceId,
      kind = "web",
      focus = true,
    ) => {
      // Compatibility for older internal callers; Settings is never a workspace view.
      if (kind === "system") {
        get().openSettings();
        return "settings";
      }
      const id = crypto.randomUUID();
      set((s) => ({
        ...(focus && workspaceId === s.activeWorkspaceId
          ? {
              ...(s.navigationMode === "canvas" ? { canvasFocusedId: id } : {}),
              expandedWorkspaceIds: reveal(s, workspaceId),
              navigationRevision: s.navigationRevision + 1,
              sidebarDrawerOpen: false,
              sidebarPresentation: "focused" as const,
              handsFreeOverview: false,
              canvasOverview: false,
            }
          : {}),
        workspaces: s.workspaces.map((w) => {
          if (w.id !== workspaceId) return w;
          const next = [...w.windows];
          next.splice(w.focusIndex + 1, 0, {
            id,
            workspaceId,
            kind,
            url,
            title: uiText("New Browser Window"),
            pinned: false,
          });
          return {
            ...(focus && s.navigationMode === "workspace"
              ? leaveOverview(w)
              : w),
            windows: next,
            splitAnchorId:
              focus && s.navigationMode !== "handsFree"
                ? undefined
                : w.splitAnchorId,
            focusIndex:
              focus || w.focusIndex < 0 ? w.focusIndex + 1 : w.focusIndex,
          };
        }),
      }));
      return id;
    },
    focus: (id) =>
      set((s) => {
        const active = s.workspaces.find((w) => w.id === s.activeWorkspaceId)!;
        const selecting =
          active.windows.some((w) => w.id === id) &&
          active.windows[active.focusIndex]?.id !== id;
        return {
          ...(selecting
            ? {
                expandedWorkspaceIds: reveal(s, active.id),
                navigationRevision: s.navigationRevision + 1,
                sidebarDrawerOpen: false,
              }
            : {}),
          workspaces: s.workspaces.map((w) => {
            const i = w.windows.findIndex((x) => x.id === id);
            return i < 0 || i === w.focusIndex
              ? w
              : s.navigationMode === "handsFree"
                ? { ...w, focusIndex: i }
                : focusWithinSplit(w, i);
          }),
        };
      }),
    reorderWindow: (workspaceId, sourceId, targetId, placement) =>
      set((s) => {
        if (
          s.managementBusy ||
          workspaceId !== s.activeWorkspaceId ||
          sourceId === targetId ||
          !["before", "after"].includes(placement)
        )
          return s;
        const workspace = s.workspaces.find((w) => w.id === workspaceId);
        if (!workspace) return s;
        const sourceIndex = workspace.windows.findIndex(
          (w) => w.id === sourceId && w.workspaceId === workspaceId,
        );
        const targetIndex = workspace.windows.findIndex(
          (w) => w.id === targetId && w.workspaceId === workspaceId,
        );
        if (sourceIndex < 0 || targetIndex < 0) return s;
        const insertionIndex =
          targetIndex +
          Number(placement === "after") -
          Number(sourceIndex < targetIndex);
        if (
          sourceIndex === insertionIndex ||
          workspace.windows[sourceIndex].pinned !==
            workspace.windows[targetIndex].pinned
        )
          return s;
        const focusedId = workspace.windows[workspace.focusIndex]?.id;
        const windows = [...workspace.windows];
        const [source] = windows.splice(sourceIndex, 1);
        windows.splice(insertionIndex, 0, source);
        return {
          workspaces: s.workspaces.map((w) =>
            w === workspace
              ? {
                  ...w,
                  windows,
                  focusIndex: windows.findIndex((x) => x.id === focusedId),
                }
              : w,
          ),
        };
      }),
    step: (d) =>
      set((s) => ({
        expandedWorkspaceIds: reveal(s, s.activeWorkspaceId),
        navigationRevision: s.navigationRevision + 1,
        sidebarDrawerOpen: false,
        workspaces: s.workspaces.map((w) =>
          w.id === s.activeWorkspaceId
            ? {
                ...w,
                splitAnchorId:
                  s.navigationMode === "handsFree"
                    ? w.splitAnchorId
                    : undefined,
                focusIndex: w.windows.length
                  ? (((w.focusIndex + d) % w.windows.length) +
                      w.windows.length) %
                    w.windows.length
                  : -1,
              }
            : w,
        ),
      })),
    close: (id, workspaceId) =>
      set((s) => {
        const w = s.workspaces.find(
          (w) => w.id === (workspaceId ?? s.activeWorkspaceId),
        )!;
        if (!w) return {};
        const closeId = id ?? w.windows[w.focusIndex]?.id;
        const item = w.windows.find((x) => x.id === closeId);
        if (!item) return {};
        return {
          navigationRevision:
            s.navigationRevision + Number(w.id === s.activeWorkspaceId),
          directNavigationRevision:
            w.id === s.activeWorkspaceId
              ? s.navigationRevision + 1
              : s.directNavigationRevision,
          sidebarPresentation:
            w.id === s.activeWorkspaceId &&
            w.windows.length === 1 &&
            s.sidebarPresentation === "full"
              ? "focused"
              : s.sidebarPresentation,
          canvasFocusedId:
            s.canvasFocusedId === closeId ? null : s.canvasFocusedId,
          closed: [...s.closed, item],
          workspaces: s.workspaces.map((ws) => {
            if (ws.id !== w.id) return ws;
            const prior = ws.windows[ws.focusIndex]?.id;
            const windows = ws.windows.filter((x) => x.id !== closeId);
            const focusIndex =
              prior === closeId
                ? Math.min(ws.focusIndex, windows.length - 1)
                : windows.findIndex((x) => x.id === prior);
            return {
              ...ws,
              windows,
              focusIndex,
              layoutMode:
                windows.length || ws.layoutMode === "overview"
                  ? ws.layoutMode
                  : "half",
            };
          }),
        };
      }),
    peer: (workspaceId, kind, refId, focus = true) => {
      set((s) => ({
        ...(focus && workspaceId === s.activeWorkspaceId
          ? {
              expandedWorkspaceIds: reveal(s, workspaceId),
              navigationRevision: s.navigationRevision + 1,
              sidebarDrawerOpen: false,
              sidebarPresentation: "focused" as const,
              handsFreeOverview: false,
              canvasOverview: false,
            }
          : {}),
        workspaces: s.workspaces.map((w) => {
          if (w.id !== workspaceId) return w;
          const existing = w.windows.findIndex(
            (x) => x.kind === kind && x.refId === refId,
          );
          const owner =
            focus && s.navigationMode === "workspace" ? leaveOverview(w) : w;
          if (existing >= 0)
            return focus
              ? s.navigationMode === "handsFree"
                ? { ...owner, focusIndex: existing }
                : focusWithinSplit(owner, existing)
              : w;
          const item: BrowserWindowState = {
            id: crypto.randomUUID(),
            workspaceId,
            kind,
            refId,
            url: kind === "document" ? (refId ?? "") : "",
            title:
              kind === "files"
                ? uiText("Files")
                : kind === "document"
                  ? (refId?.split("/").pop() ?? uiText("Document"))
                  : kind === "thread"
                    ? uiText("Conversation")
                    : uiText("Dark banner"),
            pinned: kind !== "thread",
          };
          const windows = [...w.windows];
          windows.splice(w.focusIndex + 1, 0, item);
          return {
            ...owner,
            windows,
            splitAnchorId:
              focus && s.navigationMode !== "handsFree"
                ? undefined
                : w.splitAnchorId,
            focusIndex: focus ? w.focusIndex + 1 : Math.max(0, w.focusIndex),
          };
        }),
      }));
      if (
        focus &&
        get().navigationMode === "canvas" &&
        get().activeWorkspaceId === workspaceId
      ) {
        const item = get()
          .workspaces.find((w) => w.id === workspaceId)
          ?.windows.find((w) => w.kind === kind && w.refId === refId);
        if (item) get().setCanvasFocus(item.id);
      }
    },
    hydrate: (value) => {
      const saved = validateSaved(value);
      set({
        workspaces: saved.workspaces,
        activeWorkspaceId: saved.activeWorkspaceId,
        theme: saved.theme,
        onboarding: saved.onboarding,
        einkWebApps: einkWebApps(saved.einkWebApps),
        searchEngine: saved.searchEngine,
        navigationMode: saved.navigationMode,
        sidebarWidth: saved.sidebarWidth,
        expandedWorkspaceIds: saved.expandedWorkspaceIds,
        sidebarPresentation: "focused",
        handsFreeOverview: false,
        canvasOverview: false,
        sidebarDrawerOpen: false,
        settingsOpen: false,
      });
    },
    overview: (id) => {
      const current = get();
      if (current.navigationMode === "canvas") {
        current.query("");
        if (id) current.setCanvasFocus(id);
        else
          set({
            canvasOverview: !current.canvasOverview,
            navigationRevision: current.navigationRevision + 1,
          });
        return;
      }
      set((s) =>
        s.navigationMode === "handsFree"
          ? {
              handsFreeOverview: id ? false : !s.handsFreeOverview,
              navigationRevision: s.navigationRevision + 1,
              workspaces: s.workspaces.map((w) =>
                w.id === s.activeWorkspaceId &&
                id &&
                w.windows.some((x) => x.id === id)
                  ? {
                      ...w,
                      focusIndex: w.windows.findIndex((x) => x.id === id),
                    }
                  : w,
              ),
            }
          : s.navigationMode === "sidebar"
            ? {
                navigationRevision: s.navigationRevision + 1,
                sidebarPresentation:
                  id || s.sidebarPresentation === "overview"
                    ? "focused"
                    : "overview",
                sidebarDrawerOpen: false,
                workspaces: s.workspaces.map((w) => {
                  if (w.id !== s.activeWorkspaceId) return w;
                  const index = w.windows.findIndex((item) => item.id === id);
                  return {
                    ...(index >= 0 ? focusWithinSplit(w, index) : w),
                    overviewQuery: "",
                    selection: [],
                  };
                }),
              }
            : {
                navigationRevision: s.navigationRevision + 1,
                workspaces: s.workspaces.map((w) => {
                  if (w.id !== s.activeWorkspaceId) return w;
                  if (w.layoutMode === "overview")
                    return {
                      ...w,
                      layoutMode: w.windows.length ? w.priorLayout : "half",
                      overviewQuery: "",
                      selection: [],
                      focusIndex:
                        id && w.windows.some((x) => x.id === id)
                          ? w.windows.findIndex((x) => x.id === id)
                          : w.focusIndex,
                    };
                  return {
                    ...w,
                    priorLayout: w.layoutMode,
                    layoutMode: "overview",
                    overviewQuery: "",
                    selection: [],
                  };
                }),
              },
      );
    },
    query: (overviewQuery) =>
      set((s) => ({
        workspaces: s.workspaces.map((w) =>
          w.id === s.activeWorkspaceId ? { ...w, overviewQuery } : w,
        ),
      })),
    pin: (id) => {
      const s = get(),
        w = s.workspaces.find((w) =>
          id
            ? w.windows.some((x) => x.id === id)
            : w.id === s.activeWorkspaceId,
        )!,
        item = id
          ? w?.windows.find((x) => x.id === id)
          : w?.windows[w.focusIndex];
      if (item) get().update(item.id, { pinned: !item.pinned });
    },
    setWindowWidth: (id, value) =>
      get().update(id, {
        preferredWidth:
          value === undefined ? undefined : clampSplitWidth(value),
      }),
    setSplitWidth: (value, workspaceId = get().activeWorkspaceId) =>
      set((s) => ({
        workspaces: s.workspaces.map((w) =>
          w.id === workspaceId
            ? {
                ...w,
                splitWidth: clampSplitWidth(value),
                windows: w.windows.map((item) => ({
                  ...item,
                  preferredWidth: undefined,
                })),
              }
            : w,
        ),
      })),
    full: () =>
      set((s) =>
        ["sidebar", "handsFree"].includes(s.navigationMode)
          ? s
          : {
              navigationRevision: s.navigationRevision + 1,
              workspaces: s.workspaces.map((w) =>
                w.id === s.activeWorkspaceId && w.windows.length
                  ? {
                      ...w,
                      layoutMode: w.layoutMode === "full" ? "half" : "full",
                    }
                  : w,
              ),
            },
      ),
    switchWorkspace: (id, showOverview = false) =>
      set((s) =>
        !s.workspaces.some((w) => w.id === id)
          ? {}
          : {
              activeWorkspaceId: id,
              handsFreeOverview: false,
              canvasOverview: false,
              canvasFocusedId: null,
              sidebarPresentation: showOverview ? "overview" : "focused",
              sidebarDrawerOpen: false,
              expandedWorkspaceIds: reveal(s, id),
              navigationRevision: s.navigationRevision + 1,
              workspaces: ["sidebar", "handsFree"].includes(s.navigationMode)
                ? s.workspaces
                : s.workspaces.map(leaveOverview),
            },
      ),
    setFilesLocation: (id, token, directory) =>
      set((s) => ({
        workspaces: s.workspaces.map((w) =>
          w.id === id ? { ...w, filesLocation: { token, directory } } : w,
        ),
      })),
    setProjectInstructions: (id, value) =>
      set((s) => ({
        workspaces: s.workspaces.map((w) =>
          w.id === id ? { ...w, instructions: value.slice(0, 2000) } : w,
        ),
      })),
    newWorkspace: (project) => {
      const id = project?.id ?? crypto.randomUUID();
      set((s) => ({
        canvasFocusedId: null,
        expandedWorkspaceIds: reveal(s, id),
        sidebarPresentation: "focused",
        handsFreeOverview: false,
        canvasOverview: false,
        sidebarDrawerOpen: false,
        navigationRevision: s.navigationRevision + 1,
        workspaces: [
          ...(["sidebar", "handsFree"].includes(s.navigationMode)
            ? s.workspaces
            : s.workspaces.map(leaveOverview)),
          project ??
            workspace(id, uiText("Project {0}", s.workspaces.length + 1)),
        ],
        activeWorkspaceId: id,
      }));
    },
    reopen: () => {
      const s = get();
      const index = s.closed.findLastIndex(
        (w) => w.workspaceId === s.activeWorkspaceId,
      );
      if (index < 0) return;
      const item = s.closed[index];
      set({ closed: s.closed.filter((_, i) => i !== index) });
      if (item.kind === "trip" && item.trip) {
        set((s) => ({
          workspaces: s.workspaces.map((w) =>
            w.id === item.workspaceId
              ? {
                  ...w,
                  windows: [...w.windows, item],
                  focusIndex: w.windows.length,
                }
              : w,
          ),
        }));
        get().activateWindow(item.workspaceId, item.id);
        return;
      }
      if (["files", "document", "thread", "artifact"].includes(item.kind))
        get().peer(
          item.workspaceId,
          item.kind as "files" | "document" | "thread" | "artifact",
          item.refId,
        );
      else {
        get().open(item.url, item.workspaceId, item.kind as "web" | "system");
        const ws = get().workspaces.find((w) => w.id === item.workspaceId)!;
        const newId = ws.windows[ws.focusIndex].id;
        set((s) => ({
          workspaces: s.workspaces.map((w) =>
            w.id === item.workspaceId
              ? {
                  ...w,
                  windows: w.windows.map((x) =>
                    x.id === newId ? { ...item } : x,
                  ),
                }
              : w,
          ),
        }));
      }
      if (["files", "document", "thread", "artifact"].includes(item.kind)) {
        const restored = get()
          .workspaces.find((w) => w.id === item.workspaceId)
          ?.windows.find((w) => w.kind === item.kind && w.refId === item.refId);
        if (restored)
          get().update(restored.id, {
            pinned: item.pinned,
            preferredWidth: item.preferredWidth,
            ...(item.kind === "thread" ? { agentView: item.agentView } : {}),
            ...(item.kind === "document"
              ? { documentMode: item.documentMode }
              : {}),
          });
      }
    },
    update: (id, patch) =>
      set((s) => ({
        workspaces: s.workspaces.map((w) => ({
          ...w,
          windows: w.windows.map((x) =>
            x.id === id
              ? { ...x, ...patch, id: x.id, workspaceId: x.workspaceId }
              : x,
          ),
        })),
      })),
  };
});
