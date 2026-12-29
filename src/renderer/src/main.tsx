import { t as uiText } from "../../shared/i18n";
import { errorMessage } from "./os/errors";
import { StripeMap } from "./components/StripeMap";
import { language } from "../../shared/i18n";
import { WelcomeTour } from "./components/WelcomeTour";
import { AppUpdateNotice, UpdateRestartOverlay } from "./components/AppUpdates";
import { connectAppUpdates, useAppUpdates } from "./os/app-updates";
import { cycleStripeWidth, nudgeStripeWidth } from "../../shared/stripe";
import { HandsFree } from "./components/HandsFree";
import { CanvasView } from "./components/CanvasView";
import { TripPanel } from "./components/TripPanel";
import { canvasScreenLayout } from "../../shared/canvas";
import { MacWindowControls } from "./components/MacWindowControls";
import { BrowserStatus } from "./components/BrowserStatus";
import { CreateProjectDialog } from "./components/CreateProjectDialog";
import { WorkspaceWelcome } from "./components/WorkspaceWelcome";
import {
  TabContextMenu,
  type TabMenuTarget,
} from "./components/TabContextMenu";
import { openWorkspaceAgent } from "./os/workspace-agent";
import {
  WebsitePreview,
  type WebsitePreviewRequest,
} from "./components/WebsitePreview";
import { AgentStatus } from "./components/AgentStatus";
import { IconButton } from "./components/IconButton";
import {
  AppControls,
  SystemStatus,
  CompactLayoutMenu,
} from "./components/AppControls";
import {
  changePrompt,
  getPrompt,
  openContextPrompt,
  promptOwner,
  requestPromptFocus,
} from "./os/agent-prompts";
import type { BatteryStatus } from "../../shared/battery";
import { Tooltips } from "./components/Tooltips";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useOS } from "./os/store";
import { useWindowReorder } from "./os/window-reorder";
import { connectAgentWindows } from "./os/agent-windows";
import {
  connectOnePassword,
  openOnePassword,
  sendOnePassword,
} from "./os/onepassword";
import { threadEventReceiver } from "./os/thread-events";
import { closeWindow, guardDocuments } from "./os/close";
import { Document } from "./components/Document";
import { Files } from "./components/Files";
import { WorkspaceBackdrop } from "./components/WorkspaceBackground";
import {
  ThreadSurface,
  ArtifactSurface,
  type AgentRecovery,
} from "./components/Intelligence";
import {
  Overview,
  overviewZoom,
  type OverviewFrames,
} from "./components/Overview";
import { initializePersistence, saveCurrent } from "./os/session";
import { SettingsDialog } from "./components/SettingsDialog";
import { NewViewMenu } from "./components/NewViewMenu";
import { WindowMenu } from "./components/WindowMenu";
import { WorkspaceSidebar } from "./components/WorkspaceSidebar";
import { WebsiteIcon } from "./components/WebsiteIcon";
import { Notice } from "./components/Notice";
import { Downloads } from "./components/Downloads";
import {
  displayWindows,
  effectiveView,
  sidebarSpace,
} from "../../shared/navigation";
import { SplitResize } from "./components/SplitResize";
import {
  DEFAULT_SPLIT_WIDTH,
  WINDOW_BAR_HEIGHT,
  geometry,
  resizeSplitWidth,
} from "../../shared/geometry";
import { fromDOM, layoutShortcuts, resolveKey } from "../../shared/keymap";
import type {
  BootInfo,
  BrowserWindowState,
  NavigationPreferences,
} from "../../shared/contracts";
import { Icon } from "./components/Icon";
import { WebSurface, webviews } from "./components/WebSurface";
import "./design/tokens.css";
import "./design/eink.css";
import "./design/feedback-october.css";
function App() {
  const quitting = useRef(false);
  useEffect(
    () =>
      window.pagi.onNotice((message) => useOS.getState().setNotice(message)),
    [],
  );
  const [tabMenu, setTabMenu] = useState<TabMenuTarget | null>(null);
  const closeTabMenu = useCallback(() => setTabMenu(null), []);
  const [escapeNoticeDismissed, setEscapeNoticeDismissed] = useState(false);
  useEffect(connectAgentWindows, []);
  useEffect(connectOnePassword, []);
  useEffect(
    () =>
      window.pagi.onFolderChanged((workspaceId) => {
        window.dispatchEvent(
          new CustomEvent("workspace-files-changed", {
            detail: { workspaceId },
          }),
        );
      }),
    [],
  );
  useEffect(
    () =>
      window.pagi.onBrowserSave((event) => {
        const state = useOS.getState();
        const workspace = state.workspaces.find(
          (item) => item.id === event.workspaceId,
        );
        if (!workspace) return;
        if (event.status === "saved") {
          window.dispatchEvent(
            new CustomEvent("workspace-files-changed", {
              detail: { workspaceId: event.workspaceId },
            }),
          );
          state.setNotice(
            uiText("Saved {0} to {1} Files.", event.path, workspace.title),
          );
        } else if (event.status === "saving") {
          state.setNotice(
            uiText("Saving {0} to {1} Files…", event.kind, workspace.title),
          );
        } else {
          state.setNotice(
            uiText("Could not save {0}: {1}", event.kind, event.message),
          );
        }
      }),
    [],
  );
  const prefersReduced = useReducedMotion();
  const eink = useOS((s) => s.theme === "eink");
  const reduced = prefersReduced || eink;
  const transition = reduced
    ? { duration: eink ? 0 : 0.2 }
    : { type: "spring" as const, stiffness: 320, damping: 38, mass: 0.9 };
  const os = useOS(),
    active = os.workspaces.find((w) => w.id === os.activeWorkspaceId)!,
    selected = active.windows[active.focusIndex];
  // A page-opened tab is a direct navigation, not a carousel traversal.
  // Match the navigation revision so subsequent keyboard/layout actions animate.
  const directOpen = useRef<{ workspaceId: string; revision: number } | null>(
    null,
  );
  const tabReorder = useWindowReorder(active.id);
  // Moving an Electron webview in the DOM recreates its guest. Keep mounted
  // surfaces in creation order; their geometry still follows the user's order.
  const mountOrder = useRef<string[]>([]);
  const windowIds = os.workspaces.flatMap((ws) => ws.windows.map((w) => w.id));
  const currentIds = new Set(windowIds);
  const priorIds = new Set(mountOrder.current);
  mountOrder.current = [
    ...mountOrder.current.filter((id) => currentIds.has(id)),
    ...windowIds.filter((id) => !priorIds.has(id)),
  ];
  const mountIndex = new Map(mountOrder.current.map((id, i) => [id, i]));
  const inMountOrder = (windows: BrowserWindowState[]) =>
    [...windows].sort((a, b) => mountIndex.get(a.id)! - mountIndex.get(b.id)!);
  const [boot, setBoot] = useState<BootInfo | null>(null),
    [canvasToolbarHost, setCanvasToolbarHost] = useState<HTMLDivElement | null>(
      null,
    ),
    [battery, setBattery] = useState<BatteryStatus | null>(null),
    [fullscreen, setFullscreen] = useState<boolean | null>(null),
    [width, setWidth] = useState(innerWidth),
    [height, setHeight] = useState(innerHeight),
    [creatingProject, setCreatingProject] = useState(false),
    [workspaceSettingsOpen, setWorkspaceSettingsOpen] = useState(false),
    [websitePreview, setWebsitePreview] =
      useState<WebsitePreviewRequest | null>(null),
    [fontsReady, setFontsReady] = useState(false);
  useEffect(() => {
    const open = (event: Event) =>
      setWebsitePreview((event as CustomEvent<WebsitePreviewRequest>).detail);
    window.addEventListener("agent-preview-open", open);
    return () => window.removeEventListener("agent-preview-open", open);
  }, []);
  const drag = useRef<{ x: number; at: number } | null>(null),
    [offset, setOffset] = useState(0);
  const [stripePan, setStripePan] = useState(false);
  useEffect(() => {
    const enabled =
      effectiveView(os) === "half" &&
      os.navigationMode === "workspace" &&
      !os.settingsOpen;
    const stop = () => {
      setStripePan(false);
      drag.current = null;
      setOffset(0);
    };
    const down = (e: KeyboardEvent) => {
      if (
        !enabled ||
        e.code !== "Space" ||
        fromDOM(e).editable ||
        e.isComposing ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        document.querySelector("dialog[open], [popover]:popover-open")
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setStripePan(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") stop();
    };
    const guest = (event: Event) => {
      if (enabled && (event as CustomEvent).detail === true) setStripePan(true);
      else stop();
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", stop);
    window.addEventListener("ono-stripe-pan", guest);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", stop);
      window.removeEventListener("ono-stripe-pan", guest);
      stop();
    };
  }, [effectiveView(os), os.navigationMode, os.settingsOpen, active.id]);
  const [splitPreview, setSplitPreview] = useState<{
    id: string;
    value: number;
  } | null>(null);
  const [overviewFrames, setOverviewFrames] = useState<OverviewFrames | null>(
    null,
  );
  const [overviewSettled, setOverviewSettled] = useState(false);
  const settleOverview = useCallback(() => setOverviewSettled(true), []);
  // CSS-hidden guests stop producing capture frames. Keep them paintable behind
  // Overview's opaque preview cards until the serial snapshot pass has finished.
  const [overviewCaptured, setOverviewCaptured] = useState(false);
  const finishOverviewCapture = useCallback(
    () => setOverviewCaptured(true),
    [],
  );
  useEffect(() => setWorkspaceSettingsOpen(false), [active.id]);

  useEffect(() => setSplitPreview(null), [active.id, active.layoutMode, width]);
  const view = effectiveView(os);
  useEffect(() => {
    if (view !== "overview") setWorkspaceSettingsOpen(false);
  }, [view]);
  const inCanvas = view === "canvas";
  const inHandsFree = os.navigationMode === "handsFree";
  const handsFreeHeight = inHandsFree
    ? Math.min(228, Math.max(198, Math.round(height * 0.27)))
    : 0;
  const canvasOperator = active.windows.find((w) => w.workspaceAgent);
  const canvasFocus = active.windows.find(
    (w) => w.id === os.canvasFocusedId && !w.workspaceAgent,
  );
  useEffect(() => {
    let cancelled = false;
    void saveCurrent()
      .then(() => {
        if (!cancelled)
          return window.pagi.canvasInteraction({
            workspaceId: active.id,
            windowId:
              inCanvas && canvasFocus?.kind === "web" ? canvasFocus.id : null,
          });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [active.id, inCanvas, canvasFocus?.id]);
  const canvasScreen = canvasScreenLayout(
    width,
    height - WINDOW_BAR_HEIGHT,
    os.canvasOperatorOpen,
  );
  useEffect(() => {
    if (inCanvas && os.canvasOperatorOpen && !canvasOperator)
      void openWorkspaceAgent(active.id);
  }, [inCanvas, active.id, os.canvasOperatorOpen, canvasOperator?.id]);
  const layoutChange = useRef({ view, revision: os.navigationRevision });
  if (layoutChange.current.view !== view)
    layoutChange.current = { view, revision: os.navigationRevision };
  // Preserve layout/Overview transitions; subsequent Fullscreen navigation is instant.
  const instantFullscreen =
    view === "full" && layoutChange.current.revision !== os.navigationRevision;
  const inOverview = view === "overview";
  const [sidebarPreview, setSidebarPreview] = useState<number | null>(null);
  const sidebarBase = os.navigationMode === "sidebar";
  const showSystemStatus = !!fullscreen;
  const contentLeft = sidebarBase
    ? sidebarSpace(width, sidebarPreview ?? os.sidebarWidth)
    : 0;
  const previewVisible =
    websitePreview?.workspaceId === active.id && !inOverview && !inCanvas;
  const previewStacked = width - contentLeft < 760;
  const previewWidth =
    previewVisible && !previewStacked
      ? Math.max(340, Math.min(680, (width - contentLeft) * 0.5))
      : 0;
  const previewHeight =
    previewVisible && previewStacked ? Math.round((height - 100) * 0.43) : 0;
  const contentWidth = width - contentLeft - previewWidth;
  const sidebarDrawer = width < 700;
  const desktopTop = sidebarBase ? 0 : WINDOW_BAR_HEIGHT;
  useEffect(() => {
    if (view !== "sidebar")
      document
        .querySelector('.tab[aria-current="page"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected?.id, view, width, fullscreen]);
  const drawerVisible = sidebarBase && sidebarDrawer && os.sidebarDrawerOpen;
  useEffect(() => {
    setSidebarPreview(null);
  }, [view, active.id]);
  const zoomed = inOverview && overviewFrames?.workspaceId === active.id;
  useLayoutEffect(() => {
    setOverviewSettled(false);
    setOverviewCaptured(false);
  }, [inOverview, active.id]);
  const shape = geometry(
    contentWidth,
    active.windows.length,
    active.focusIndex,
    previewVisible ||
      os.navigationMode === "sidebar" ||
      (inOverview ? active.priorLayout : view) === "full",
    active.splitWidth,
    active.windows.findIndex((item) => item.id === active.splitAnchorId),
    active.windows.map((item) =>
      splitPreview?.id === item.id ? splitPreview.value : item.preferredWidth,
    ),
  );
  useEffect(() => {
    const focused = document.activeElement as HTMLElement | null;
    if (
      focused?.tagName === "WEBVIEW" &&
      focused.dataset.windowId !== selected?.id
    ) {
      // Moving the carousel must also release the previous guest's native focus.
      document.body.tabIndex = -1;
      document.body.focus();
      if (
        selected?.kind === "web" &&
        (!inCanvas || selected.id === os.canvasFocusedId)
      )
        webviews.get(selected.id)?.focus();
    }
  }, [active.id, selected?.id]);
  useEffect(() => {
    const offFullscreen = window.pagi.onNativeFullscreen(setFullscreen);
    const offBattery = window.pagi.onBattery(setBattery);
    window.pagi
      .boot()
      .then((info) => {
        setBoot(info);
        setBattery((current) => current ?? info.battery);
        // A live transition may arrive while the boot snapshot is loading.
        setFullscreen((current) => current ?? info.nativeFullscreen);
      })
      .catch((e) =>
        useOS
          .getState()
          .setNotice(uiText("Shell connection unavailable: {0}", String(e))),
      );
    const resize = () => {
      setWidth(innerWidth);
      setHeight(innerHeight);
    };
    addEventListener("resize", resize);
    Promise.all(
      ["Roboto", "Roboto Mono"].flatMap((f) =>
        [400, 500, 600].map((w) => document.fonts.load(`${w} 12px "${f}"`)),
      ),
    ).then((f) => setFontsReady(f.every((faces) => faces.length > 0)));
    return () => {
      offFullscreen();
      offBattery();
      removeEventListener("resize", resize);
    };
  }, []);
  const action = useCallback((a: string) => {
    if (
      useOS.getState().onboardingOpen &&
      !["quit", "persist-quit", "exit-kiosk", "onepassword-lock"].includes(a)
    )
      return;
    if (a === "onepassword-lock") {
      void sendOnePassword({ action: "lock" }).catch((error) =>
        useOS.getState().setNotice(String(error)),
      );
      return;
    }
    const projectDialog = document.querySelector<HTMLDialogElement>(
      "dialog.create-project[open]",
    );
    if (projectDialog && !["quit", "persist-quit", "exit-kiosk"].includes(a)) {
      if (a === "escape" || a === "close") projectDialog.requestClose();
      return;
    }
    if (a === "downloads") {
      window.dispatchEvent(new Event("ono:downloads"));
      return;
    }
    const downloadsPanel = document.querySelector<HTMLElement>(
      "#downloads-panel:popover-open",
    );
    if (downloadsPanel) {
      if (["escape", "close"].includes(a)) {
        downloadsPanel
          .querySelector<HTMLButtonElement>("[data-close-downloads]")
          ?.click();
        return;
      }
      if (!["quit", "persist-quit", "exit-kiosk"].includes(a)) return;
    }
    const s = useOS.getState(),
      ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId)!,
      current = ws.windows[ws.focusIndex];
    if (s.settingsOpen) {
      if (["escape", "close"].includes(a)) {
        s.closeSettings();
        return;
      }
      if (a === "settings") return;
      if (!["quit", "persist-quit", "exit-kiosk"].includes(a)) return;
    }
    if (s.managementBusy) return;
    if (a === "onepassword-open") {
      void openOnePassword(
        current?.kind === "web"
          ? { workspaceId: ws.id, windowId: current.id }
          : undefined,
      ).catch((error) => s.setNotice(String(error)));
      return;
    }
    if (a === "escape" && effectiveView(s) === "canvas") {
      const open = document.querySelector<HTMLElement>(":popover-open");
      if (open) {
        open.hidePopover();
        return;
      }
      const transient = document.querySelector(
        `[data-id="${current?.id}"] .find-bar,[data-id="${current?.id}"] .address.expanded`,
      );
      if (transient) {
        document
          .querySelector(`[data-id="${current?.id}"]`)
          ?.dispatchEvent(
            new CustomEvent("browser-action", { detail: "escape" }),
          );
        return;
      }
    }
    if (a !== "escape")
      document
        .querySelector<HTMLElement>("[data-os-menu]:popover-open")
        ?.hidePopover();
    if (a === "check-for-updates") {
      s.openSettings("updates");
      void useAppUpdates.getState().request({ action: "check" });
      return;
    }
    if (
      ["back", "forward", "reload", "hard-reload", "find", "url"].includes(a)
    ) {
      if (current?.kind === "web")
        document
          .querySelector(`[data-id="${current.id}"]`)
          ?.dispatchEvent(new CustomEvent("browser-action", { detail: a }));
      else if (a === "url") s.open("about:blank");
      return;
    }
    if (a === "persist-quit") {
      if (quitting.current) return;
      quitting.current = true;
      void (async () => {
        // A person considering an unsaved-document prompt is not a hung save.
        await window.pagi.shell("cancel-quit");
        if (!(await guardDocuments())) {
          return;
        }
        await window.pagi.shell("save-before-quit");
        await saveCurrent();
        await window.pagi.shell("quit");
      })()
        .catch((error) => {
          void window.pagi.shell("save-before-quit");
          // Keep the native fallback alive: a storage failure must never trap
          // people in the app or silently discard their unsaved session.
          s.setNotice(
            uiText(
              "Project changes could not be saved: {0}. Choose whether to keep ONO open or quit in the confirmation.",
              errorMessage(error),
            ),
          );
        })
        .finally(() => {
          quitting.current = false;
        });
      return;
    }
    const currentView = effectiveView(s);
    const layoutShortcut = layoutShortcuts.find(
      ({ layout }) => a === `layout:${layout}`,
    );
    if (layoutShortcut) {
      s.chooseView(layoutShortcut.layout);
      return;
    }
    if (a.startsWith("stripe:")) {
      if (
        s.navigationMode !== "workspace" ||
        !current ||
        currentView === "overview"
      )
        return;
      if (a === "stripe:move-left" || a === "stripe:move-right") {
        const direction = a === "stripe:move-left" ? -1 : 1;
        const neighbor = ws.windows[ws.focusIndex + direction];
        if (neighbor)
          s.reorderWindow(
            ws.id,
            current.id,
            neighbor.id,
            direction < 0 ? "before" : "after",
          );
      } else {
        const width =
          current.preferredWidth ?? ws.splitWidth ?? DEFAULT_SPLIT_WIDTH;
        if (a === "stripe:cycle-width")
          s.setWindowWidth(current.id, cycleStripeWidth(width));
        else if (a === "stripe:wider" || a === "stripe:narrower")
          s.setWindowWidth(
            current.id,
            nudgeStripeWidth(width, a === "stripe:wider" ? 1 : -1),
          );
        s.chooseView("half");
      }
      return;
    }
    if (
      ["ui-canvas", "ui-workspace", "ui-sidebar", "ui-handsFree"].includes(a)
    ) {
      s.chooseUIMode(
        a.slice(3) as "canvas" | "workspace" | "sidebar" | "handsFree",
      );
      return;
    }
    if (
      currentView === "canvas" &&
      ["next", "previous", "full", "escape", "command"].includes(a)
    ) {
      if (a === "command") {
        s.setCanvasOperator(true);
        void openWorkspaceAgent(ws.id);
      } else if (
        a === "full" &&
        !s.canvasFocusedId &&
        current &&
        !current.workspaceAgent
      )
        s.setCanvasFocus(current.id);
      else
        window.dispatchEvent(
          new CustomEvent("ono:canvas", {
            detail: ["escape", "full"].includes(a) ? "return" : a,
          }),
        );
      return;
    }
    if (a === "overview") s.overview();
    else if (a === "workspace-settings" || a === "project-overview") {
      if (currentView !== "overview") s.overview();
      setWorkspaceSettingsOpen(a === "workspace-settings");
    } else if (a === "next" && currentView !== "overview") s.step(1);
    else if (a === "previous" && currentView !== "overview") s.step(-1);
    else if (a === "full") s.full();
    else if (a === "close" && current) void closeWindow(current);
    else if (a === "close-unpinned")
      void (async () => {
        for (const w of ws.windows.filter((w) => !w.pinned))
          if (!(await closeWindow(w))) break;
      })();
    else if (a === "pin") s.pin();
    else if (a === "reopen") s.reopen();
    else if (a === "new-web") {
      s.open("about:blank");
    } else if (a === "new-thread") {
      void openContextPrompt(ws.id);
    } else if (a === "workspace-agent") {
      void openWorkspaceAgent(ws.id);
    } else if (a === "files") s.peer(ws.id, "files");
    else if (a === "command") {
      if (currentView === "overview" || !current)
        void openWorkspaceAgent(ws.id);
      else void openContextPrompt(ws.id, current);
    } else if (a === "new-workspace") setCreatingProject(true);
    else if (a === "settings") {
      s.openSettings();
    } else if (a === "quit") void window.pagi.shell("request-quit");
    else if (a === "exit-kiosk") void window.pagi.shell(a);
    else if (a === "escape") {
      const popover = document.querySelector<HTMLElement>(
        "[popover]:popover-open",
      );
      if (popover) {
        popover.hidePopover();
        return;
      }
      if (s.sidebarDrawerOpen) {
        s.setSidebarDrawer(false);
        return;
      }
      const cancelWorkspaceEdit = document.querySelector<HTMLButtonElement>(
        "[data-cancel-workspace-edit]",
      );
      if (cancelWorkspaceEdit) {
        cancelWorkspaceEdit.click();
        return;
      }
      if (s.canvasOverview) {
        if (ws.overviewQuery) s.query("");
        else s.overview();
        return;
      }
      const transient = document.querySelector(
        `[data-id="${current?.id}"] .find-bar,[data-id="${current?.id}"] .address.expanded`,
      );
      if (transient) {
        document
          .querySelector(`[data-id="${current?.id}"]`)
          ?.dispatchEvent(
            new CustomEvent("browser-action", { detail: "escape" }),
          );
        return;
      }
      if (
        currentView === "overview" &&
        !document.activeElement?.closest(".command-field")
      ) {
        if (ws.overviewQuery) s.query("");
        return;
      }
      if (
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement
      ) {
        document.activeElement.blur();
        return;
      }
      if (s.notice) {
        s.setNotice("");
        return;
      }
    } else if (a.startsWith("tab:")) {
      const n = Number(a.split(":")[1]),
        tabs = displayWindows(ws.windows),
        target = n === 9 ? tabs.at(-1) : tabs[n - 1];
      if (target)
        currentView === "overview" ? s.overview(target.id) : s.focus(target.id);
    } else if (a.startsWith("workspace:")) {
      const target = s.workspaces[Number(a.split(":")[1]) - 1];
      if (target) s.switchWorkspace(target.id);
    }
  }, []);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (useOS.getState().onboardingOpen) return;
      // The board editor owns cancellation and line breaks, even when a
      // hidden guest has an expanded address field or an open find bar.
      if (
        (e.key === "Escape" || e.key === "Enter") &&
        (e.target as Element)?.closest?.(".canvas-drawing textarea")
      )
        return;
      // Let the open OS menu handle its own keyboard navigation and dismissal.
      if (
        e.key === "Escape" &&
        (e.target as Element)?.closest?.(
          "[data-os-menu], .workspace-menu, .window-menu, .new-window-menu, .compact-layout-options, .agent-skill-menu, .canvas-window-list, #downloads-panel",
        )
      )
        return;
      const a = resolveKey(fromDOM(e));
      if (a) {
        e.preventDefault();
        action(a);
      }
    };
    addEventListener("keydown", handler, true);
    const off = window.pagi.onAction(action),
      updates = window.pagi.onThread(threadEventReceiver()),
      open = window.pagi.onOpen(({ workspaceId, url }) => {
        const state = useOS.getState();
        if (workspaceId === state.activeWorkspaceId)
          directOpen.current = {
            workspaceId,
            revision: state.navigationRevision + 1,
          };
        state.open(url, workspaceId);
      });
    return () => {
      removeEventListener("keydown", handler, true);
      off();
      updates();
      open();
    };
  }, [action]);
  async function openCheck() {
    const info = await window.pagi.boot(true).catch((error) => {
      os.setNotice(uiText("Shell connection unavailable: {0}", String(error)));
    });
    if (!info?.fixtureOrigin) return;
    [
      "https://en.wikipedia.org/wiki/Ambient_intelligence",
      "https://www.electronjs.org/docs/latest/api/webview-tag",
      `${info.fixtureOrigin}/form`,
      `${info.fixtureOrigin}/navigation`,
      `${info.fixtureOrigin}/auth`,
    ].forEach((url) => os.open(url));
    useOS
      .getState()
      .focus(
        useOS.getState().workspaces.find((w) => w.id === os.activeWorkspaceId)!
          .windows[0].id,
      );
  }
  const recoverAgent: AgentRecovery = (item, recovery, text) => {
    const state = useOS.getState();
    if (recovery === "settings") {
      state.openSettings("intelligence");
      return;
    }
    const owner = promptOwner(item);
    if (!owner || item.workspaceId !== state.activeWorkspaceId) return;
    state.focus(item.id);
    if (getPrompt(owner).text.trim()) {
      changePrompt(owner, {
        error: uiText(
          "This agent already has a draft. The earlier request is still in the conversation.",
        ),
      });
    } else changePrompt(owner, { text: text ?? "", error: "" });
    requestPromptFocus(owner);
  };
  const wheelTimer = useRef<ReturnType<typeof setTimeout> | null>(null),
    wheelTotal = useRef(0);
  function rubberOffset(delta: number) {
    const beyond =
      (active.focusIndex <= 0 && delta > 0) ||
      (active.focusIndex >= active.windows.length - 1 && delta < 0);
    return delta * (beyond ? 0.35 : 1);
  }
  useEffect(() => {
    if (wheelTimer.current) clearTimeout(wheelTimer.current);
    wheelTotal.current = 0;
    drag.current = null;
    setOffset(0);
  }, [view, active.id]);
  function wheel(e: React.WheelEvent) {
    if (os.navigationMode === "sidebar" || inOverview || inCanvas) return;
    if (
      (e.target as Element).closest(
        "button,input,textarea,select,form,summary,.workspace-welcome-identity,.files-content,.document-content,.artifact-content,.trip-content",
      ) ||
      ((e.target as Element).closest(".thread-content") &&
        !(e.target as Element).closest(
          ".agent-window-header > .agent-heading-main",
        ))
    )
      return;
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    wheelTotal.current += e.deltaX;
    setOffset(rubberOffset(-wheelTotal.current));
    if (wheelTimer.current) clearTimeout(wheelTimer.current);
    wheelTimer.current = setTimeout(() => {
      if (Math.abs(wheelTotal.current) > 40)
        useOS.getState().step(wheelTotal.current > 0 ? 1 : -1);
      wheelTotal.current = 0;
      setOffset(0);
    }, 120);
  }
  return (
    <main
      data-settings-open={os.settingsOpen || undefined}
      data-view={view}
      data-fonts-ready={fontsReady}
      data-workspace-background={!inCanvas && !!active.background}
      data-macos={boot?.platform.startsWith("darwin/") || undefined}
      data-hands-free={inHandsFree || undefined}
      data-fullscreen={fullscreen || undefined}
      data-kiosk={fullscreen || undefined}
      data-sidebar-drawer={(sidebarBase && sidebarDrawer) || undefined}
      data-window-controls-hidden={fullscreen || undefined}
      style={
        {
          "--wbar-h": `${WINDOW_BAR_HEIGHT}px`,
          "--hands-free-height": `${handsFreeHeight}px`,
        } as React.CSSProperties
      }
    >
      {!inCanvas && <WorkspaceBackdrop workspace={active} />}
      <WorkspaceSidebar
        visible={sidebarBase && (!sidebarDrawer || drawerVisible)}
        width={
          sidebarDrawer
            ? Math.min(os.sidebarWidth, width - 40)
            : sidebarSpace(width, sidebarPreview ?? os.sidebarWidth)
        }
        drawer={sidebarDrawer}
        onAction={action}
        onResize={setSidebarPreview}
        controls={sidebarBase ? <AppControls onAction={action} /> : undefined}
        status={
          sidebarBase && showSystemStatus ? (
            <SystemStatus battery={battery} />
          ) : undefined
        }
      />
      {sidebarBase && sidebarDrawer && !drawerVisible && (
        <div className="sidebar-reveal">
          <MacWindowControls />
          <IconButton
            title={uiText("Open project sidebar")}
            aria-label={uiText("Open project sidebar")}
            aria-expanded={false}
            onClick={() => os.setSidebarDrawer(true)}
          >
            <Icon name="sidebar" size={18} />
          </IconButton>
        </div>
      )}
      <div
        className="window-bar"
        hidden={sidebarBase}
        inert={os.managementBusy}
      >
        <MacWindowControls />
        {!sidebarBase && <AppControls onAction={action} />}
        {inCanvas && (
          <div ref={setCanvasToolbarHost} className="canvas-toolbar-slot" />
        )}
        {os.canvasOverview && (
          <button className="overview-return" onClick={() => os.overview()}>
            <Icon name="left" size={16} />
            {uiText("Return to canvas")}
          </button>
        )}
        <div
          className="tabs"
          hidden={inHandsFree || os.canvasOverview}
          {...tabReorder.containerProps}
        >
          {displayWindows(active.windows).map((w, index, windows) => (
            <div
              key={w.id}
              data-tab-id={w.id}
              data-pin-boundary={
                (!w.pinned && index > 0 && windows[index - 1].pinned) ||
                undefined
              }
              {...tabReorder.itemProps(w.id)}
              className={`tab ${w.pinned ? "pinned" : ""} ${w.id === selected?.id ? "active" : ""}`}
              title={w.title}
              aria-current={w.id === selected?.id ? "page" : undefined}
              onContextMenu={(event) => {
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                setTabMenu({
                  workspaceId: w.workspaceId,
                  windowId: w.id,
                  source:
                    event.currentTarget.querySelector<HTMLButtonElement>(
                      ".tab-select",
                    )!,
                  x: event.clientX || rect.left,
                  y: event.clientY || rect.bottom,
                });
              }}
              onKeyDown={(event) => {
                if (
                  event.key !== "ContextMenu" &&
                  !(event.shiftKey && event.key === "F10")
                )
                  return;
                event.preventDefault();
                event.stopPropagation();
                const rect = event.currentTarget.getBoundingClientRect();
                setTabMenu({
                  workspaceId: w.workspaceId,
                  windowId: w.id,
                  source:
                    event.currentTarget.querySelector<HTMLButtonElement>(
                      ".tab-select",
                    )!,
                  x: rect.left,
                  y: rect.bottom,
                });
              }}
            >
              <button
                className="tab-select"
                aria-label={w.title}
                aria-current={w.id === selected?.id ? "page" : undefined}
                onClick={() =>
                  inOverview ? os.overview(w.id) : os.focus(w.id)
                }
              >
                {w.kind === "web" ? (
                  <WebsiteIcon
                    key={w.webNavigationId ?? w.id}
                    src={w.faviconURL}
                    candidates={w.faviconCandidates}
                  />
                ) : w.kind === "thread" ? (
                  <AgentStatus
                    workspaceId={w.workspaceId}
                    threadId={w.refId}
                    size={16}
                  />
                ) : (
                  <Icon
                    name={
                      w.kind === "system"
                        ? "gear"
                        : w.kind === "files"
                          ? "files"
                          : w.kind === "document"
                            ? "edit"
                            : "image"
                    }
                    size={16}
                  />
                )}
                {!w.pinned && <span className="tab-title">{w.title}</span>}
                <BrowserStatus item={w} />
                {w.attention && (
                  <i
                    className={`attention ${w.attention}`}
                    title={w.attention}
                  />
                )}
              </button>
              {!w.pinned && (
                <IconButton
                  className="tab-close"
                  title={uiText("Close tab: {0}", w.title)}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    void closeWindow(w, undefined, false);
                  }}
                >
                  <Icon name="close" size={13} />
                </IconButton>
              )}
            </div>
          ))}
        </div>
        <div className="window-drag-space" aria-hidden="true" />
        <div className="tab-tools" hidden={inHandsFree || os.canvasOverview}>
          <NewViewMenu workspace={active} onAction={action} />
          <div
            className="tab-layouts"
            role="group"
            aria-label={uiText("Tabs layout")}
          >
            {layoutShortcuts.map(({ layout, label, key, shortcut }) => (
              <IconButton
                key={layout}
                title={`${layout === "overview" ? uiText("Show") : uiText("Switch to")} ${label} (${shortcut})`}
                aria-label={label}
                aria-keyshortcuts={`Meta+Alt+${key}`}
                aria-pressed={view === layout}
                onClick={() => os.chooseView(layout)}
              >
                <Icon
                  name={
                    layout === "half"
                      ? "split"
                      : layout === "full"
                        ? "singleWindow"
                        : "overview"
                  }
                  size={16}
                />
              </IconButton>
            ))}
          </div>
          <CompactLayoutMenu />
        </div>
        {!sidebarBase && showSystemStatus && <SystemStatus battery={battery} />}
      </div>
      {tabMenu && <TabContextMenu target={tabMenu} onClose={closeTabMenu} />}
      <motion.section
        className={`desktop ${stripePan ? "stripe-panning" : ""} ${inCanvas ? "canvas-desktop" : ""} ${splitPreview !== null || sidebarPreview !== null ? "resizing" : ""} ${sidebarBase ? "sidebar-desktop" : ""} ${drawerVisible ? "sidebar-obscured" : ""}`}
        initial={false}
        animate={{
          opacity:
            !inCanvas && zoomed && overviewCaptured ? [1, 1, 0] : [1, 1, 1],
          visibility: "visible",
          transitionEnd: {
            visibility:
              !inCanvas && zoomed && overviewCaptured ? "hidden" : "visible",
          },
        }}
        transition={{
          duration: reduced || inCanvas ? 0 : overviewZoom.duration,
          times: [0, 0.75, 1],
        }}
        onAnimationComplete={() => {
          if (!inOverview) setOverviewFrames(null);
        }}
        inert={inOverview || drawerVisible || os.managementBusy}
        aria-hidden={inOverview || drawerVisible}
        style={{
          top: desktopTop + previewHeight,
          left: contentLeft,
          right: previewWidth,
          bottom: handsFreeHeight,
        }}
        onWheel={wheel}
        onPointerDown={(e) => {
          if (os.navigationMode === "sidebar" || inOverview || inCanvas) return;
          if (
            (e.target as Element).closest(
              "button,input,textarea,select,form,summary,.workspace-welcome-identity,.web-content,.settings-content,.files-content,.document-content,.artifact-content,.trip-content",
            ) ||
            ((e.target as Element).closest(".thread-content") &&
              !(e.target as Element).closest(
                ".agent-window-header > .agent-heading-main",
              ))
          )
            return;
          if (stripePan) e.preventDefault();
          drag.current = { x: e.clientX, at: performance.now() };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (drag.current) setOffset(rubberOffset(e.clientX - drag.current.x));
        }}
        onPointerUp={(e) => {
          if (drag.current) {
            const delta = e.clientX - drag.current.x;
            if (Math.abs(delta) > 40) os.step(delta < 0 ? 1 : -1);
            drag.current = null;
            setOffset(0);
          }
        }}
        onPointerCancel={() => {
          drag.current = null;
          setOffset(0);
        }}
      >
        {stripePan && <div className="stripe-pan-overlay" aria-hidden="true" />}
        {os.workspaces.map((ws) => (
          <div
            key={ws.id}
            style={{
              display: ws.id === os.activeWorkspaceId ? "contents" : "none",
            }}
          >
            {inMountOrder(ws.windows).map((item) => {
              const i = ws.windows.indexOf(item);
              // Keep the original viewport throughout the zoom; resizing a guest
              // would reflow its page instead of shrinking the window.
              const full =
                previewVisible ||
                inHandsFree ||
                os.navigationMode === "sidebar" ||
                (ws.layoutMode === "overview"
                  ? ws.priorLayout
                  : ws.layoutMode) === "full";
              const g =
                ws.id === os.activeWorkspaceId
                  ? shape
                  : geometry(
                      contentWidth,
                      ws.windows.length,
                      ws.focusIndex,
                      full,
                      ws.splitWidth,
                      ws.windows.findIndex(
                        (item) => item.id === ws.splitAnchorId,
                      ),
                      ws.windows.map((item) => item.preferredWidth),
                    );
              const canvasLive =
                inCanvas && ws.id === active.id && item.id === canvasFocus?.id;
              const canvasAgent =
                inCanvas &&
                ws.id === active.id &&
                item.id === canvasOperator?.id &&
                os.canvasOperatorOpen;
              const canvasHidden = inCanvas && !canvasLive && !canvasAgent;
              const canvasRect = canvasAgent
                ? canvasScreen.operator
                : canvasScreen.live;
              const cardWidth = inCanvas ? canvasRect.width : g.width(i);
              const focused = i === ws.focusIndex;
              // Mounted guests retain their sessions, but invisible panes must
              // not receive Tab focus or restore focus behind the selected tab.
              const outsideViewport =
                !inOverview &&
                !inCanvas &&
                (g.x(i) + cardWidth <= 0 || g.x(i) >= contentWidth);
              const unavailable =
                canvasHidden ||
                (!inOverview && !inCanvas && full && !focused) ||
                outsideViewport;
              const frame = zoomed
                ? overviewFrames.windows[item.id]
                : undefined;
              const top = full ? 0 : 16;
              const windowHeight = Math.max(
                1,
                height - desktopTop - top * 2 - handsFreeHeight,
              );
              const scale = frame
                ? Math.min(frame.width / cardWidth, frame.height / windowHeight)
                : 1;
              const windowControls = (
                <div className="window-controls">
                  <IconButton
                    title={
                      canvasAgent
                        ? uiText("Hide Project Agent")
                        : uiText("Close window (⌘W)")
                    }
                    onClick={() =>
                      canvasAgent
                        ? os.setCanvasOperator(false)
                        : void closeWindow(item)
                    }
                  >
                    <Icon name="close" size={14} />
                  </IconButton>
                </div>
              );
              return (
                <motion.article
                  key={item.id}
                  initial={false}
                  data-id={item.id}
                  data-canvas-hidden={canvasHidden || undefined}
                  data-canvas-live={canvasLive || undefined}
                  data-canvas-operator={canvasAgent || undefined}
                  className={`window ${focused ? "focused" : "inactive"} ${full && !inCanvas ? "immersive" : ""}`}
                  tabIndex={-1}
                  inert={unavailable}
                  aria-hidden={unavailable}
                  style={{
                    transformOrigin: "0 0",
                    visibility:
                      os.navigationMode === "sidebar" && !focused && !inOverview
                        ? "hidden"
                        : undefined,
                  }}
                  animate={{
                    x: inCanvas
                      ? canvasRect.x
                      : frame
                        ? frame.x -
                          contentLeft +
                          (frame.width - cardWidth * scale) / 2
                        : g.x(i) + (view === "half" ? offset : 0),
                    y: inCanvas
                      ? canvasRect.y
                      : frame
                        ? frame.y -
                          desktopTop -
                          top +
                          (frame.height - windowHeight * scale) / 2
                        : 0,
                    scale: inCanvas ? 1 : scale,
                    height: inCanvas ? canvasRect.height : windowHeight,
                    width: cardWidth,
                    opacity: 1,
                  }}
                  transition={
                    inCanvas ||
                    reduced ||
                    instantFullscreen ||
                    (!inOverview &&
                      os.directNavigationRevision === os.navigationRevision) ||
                    (!inOverview &&
                      directOpen.current?.workspaceId === ws.id &&
                      directOpen.current.revision === os.navigationRevision) ||
                    splitPreview !== null ||
                    sidebarPreview !== null ||
                    (os.navigationMode === "sidebar" && !inOverview) ||
                    (inOverview && overviewSettled)
                      ? { duration: 0 }
                      : inOverview || overviewFrames?.workspaceId === active.id
                        ? overviewZoom
                        : transition
                  }
                  onPointerDown={() => os.focus(item.id)}
                >
                  {view === "half" &&
                    ws.id === active.id &&
                    (["left", "right"] as const).map((edge) => (
                      <SplitResize
                        key={edge}
                        value={
                          splitPreview?.id === item.id
                            ? splitPreview.value
                            : (item.preferredWidth ??
                              ws.splitWidth ??
                              DEFAULT_SPLIT_WIDTH)
                        }
                        edge={edge}
                        onStart={() => os.focus(item.id)}
                        resizeBy={(delta) =>
                          edge !== (i === g.anchor + 1 ? "left" : "right")
                            ? (item.preferredWidth ??
                                ws.splitWidth ??
                                DEFAULT_SPLIT_WIDTH) +
                              (edge === "right" ? delta : -delta) / contentWidth
                            : resizeSplitWidth(
                                contentWidth,
                                ws.windows.length,
                                i,
                                ws.splitWidth,
                                g.anchor,
                                ws.windows.map((item) => item.preferredWidth),
                                edge,
                                delta,
                              )
                        }
                        title={item.title}
                        onPreview={(value) =>
                          setSplitPreview(
                            value === null ? null : { id: item.id, value },
                          )
                        }
                        onCommit={(value) => {
                          os.focus(item.id);
                          os.setWindowWidth(item.id, value);
                        }}
                        onReset={() => os.setWindowWidth(item.id)}
                      />
                    ))}
                  {item.kind !== "thread" && (
                    <header className="window-header">
                      {windowControls}
                      <WindowMenu item={item} />
                    </header>
                  )}
                  {item.kind === "web" ? (
                    <WebSurface
                      item={item}
                      onAction={action}
                      onRecovery={recoverAgent}
                    />
                  ) : item.kind === "files" ? (
                    <Files item={item} />
                  ) : item.kind === "document" ? (
                    <Document item={item} />
                  ) : item.kind === "thread" ? (
                    <ThreadSurface
                      item={item}
                      onRecovery={recoverAgent}
                      chrome={{
                        controls: windowControls,
                        menu: <WindowMenu item={item} />,
                      }}
                    />
                  ) : item.kind === "trip" ? (
                    <TripPanel item={item} />
                  ) : item.kind === "artifact" ? (
                    <ArtifactSurface item={item} />
                  ) : null}
                </motion.article>
              );
            })}
          </div>
        ))}
        {!inCanvas && !active.windows.length && (
          <WorkspaceWelcome
            key={active.id}
            workspace={active}
            onAction={action}
          />
        )}
      </motion.section>
      <StripeMap
        workspace={active}
        width={contentWidth}
        enabled={
          view === "half" &&
          !previewVisible &&
          !os.settingsOpen &&
          !os.managementBusy
        }
        revision={os.navigationRevision}
      />
      {inHandsFree && <HandsFree onAction={action} />}
      {os.navigationMode === "canvas" && active.canvas && (
        <CanvasView
          key={active.id}
          workspace={active}
          width={canvasScreen.viewport.width}
          height={canvasScreen.viewport.height}
          top={desktopTop}
          toolbarHost={canvasToolbarHost}
          onAction={action}
        />
      )}
      <AnimatePresence>
        {inOverview && (
          <Overview
            key={active.id}
            workspace={active}
            width={contentWidth}
            left={contentLeft}
            top={desktopTop}
            onFrames={setOverviewFrames}
            captureReady={overviewSettled}
            onCaptureReady={settleOverview}
            onCaptured={finishOverviewCapture}
            onAction={action}
            settingsOpen={workspaceSettingsOpen}
            onSettingsOpen={setWorkspaceSettingsOpen}
            onOpenFiles={() => {
              os.overview();
              action("files");
            }}
          />
        )}
      </AnimatePresence>
      <Downloads />
      {os.managementBusy && (
        <p className="workspace-operation-status" role="status">
          {uiText("Saving project change…")}
        </p>
      )}
      {(os.notice ||
        (boot && !boot.escapesReady && !escapeNoticeDismissed)) && (
        <Notice
          key={os.noticeRevision}
          message={
            os.notice ||
            uiText(
              "Some ONO keyboard shortcuts are unavailable. App menus and window controls still work.",
            )
          }
          persistent={os.noticePersistent}
          onDismiss={() => {
            os.setNotice("");
            setEscapeNoticeDismissed(true);
          }}
        />
      )}
      {previewVisible && websitePreview && (
        <WebsitePreview
          key={`${websitePreview.workspaceId}:${websitePreview.path}`}
          request={websitePreview}
          onClose={() => setWebsitePreview(null)}
          style={{
            top: desktopTop + 16,
            right: 16,
            ...(previewStacked
              ? { left: contentLeft + 16, height: previewHeight - 20 }
              : { width: previewWidth - 16, bottom: 16 + handsFreeHeight }),
          }}
        />
      )}
      {creatingProject && (
        <CreateProjectDialog onClose={() => setCreatingProject(false)} />
      )}
      <SettingsDialog openCheck={openCheck} />
      <AppUpdateNotice />
      <Tooltips />
    </main>
  );
}
function Application() {
  useEffect(connectAppUpdates, []);
  const [ready, setReady] = useState(false),
    [entered, setEntered] = useState(false);
  const theme = useOS((s) => s.theme),
    tour = useOS((s) => s.onboardingOpen);
  const updating = useAppUpdates((s) => s.installing);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    let mounted = true,
      stop = () => {};
    initializePersistence()
      .then((unsubscribe) => {
        if (mounted) {
          stop = unsubscribe;
          setReady(true);
        } else unsubscribe();
      })
      .catch(() => {
        if (!mounted) return;
        useOS.setState({
          onboardingOpen: false,
          notice: uiText(
            "Saved projects could not be loaded. Saving is disabled to protect them.",
          ),
        });
        setReady(true);
      });
    return () => {
      mounted = false;
      stop();
    };
  }, []);
  useEffect(() => {
    if (ready && !tour) setEntered(true);
  }, [ready, tour]);
  const finish = useCallback(
    async (mode: NavigationPreferences["navigationMode"], skipped: boolean) => {
      const original = useOS.getState();
      original.chooseUIMode(mode);
      if (original.onboarding === "pending")
        useOS.setState({ onboarding: skipped ? "skipped" : "completed" });
      try {
        await saveCurrent();
        useOS.setState({ onboardingOpen: false });
      } catch (error) {
        useOS.getState().chooseUIMode(original.navigationMode);
        useOS.setState({ onboarding: original.onboarding });
        throw error;
      }
    },
    [],
  );
  if (!ready)
    return (
      <div className="welcome-loading" role="status">
        {uiText("Opening ONO…")}
      </div>
    );
  return (
    <>
      {(!tour || entered) && (
        <div
          className="application-shell"
          inert={tour || updating}
          aria-hidden={tour || updating || undefined}
        >
          <App />
        </div>
      )}
      {tour && <WelcomeTour replay={entered} onFinish={finish} />}
      {updating && <UpdateRestartOverlay />}
    </>
  );
}
document.documentElement.lang = language();
createRoot(document.getElementById("root")!).render(<Application />);
