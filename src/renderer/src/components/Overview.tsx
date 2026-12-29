import { t as uiText } from "../../../shared/i18n";
import { windowGlyph } from "../../../shared/navigation";
import { MoveWindow } from "./WorkspaceActions";
import { WorkspaceIconPicker } from "./WorkspaceIconPicker";
import { usesEinkWebApp } from "../../../shared/appearance";
import { useWebsiteStyle } from "../os/website-styles";
import { IconButton } from "./IconButton";
import { WorkspaceFiles } from "./Files";
import { WorkspaceAgentSummary } from "./WorkspaceTasks";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { motion, useIsPresent, useReducedMotion } from "motion/react";
import type { Workspace, BrowserWindowState } from "../../../shared/contracts";
import { matchesOverview } from "../../../shared/persistence";
import { closeWindow } from "../os/close";
import { useOS } from "../os/store";
import { useWindowReorder } from "../os/window-reorder";
import { webviews } from "./WebSurface";
import { Icon } from "./Icon";
import { WorkspaceSettings } from "./WorkspaceSettings";
export const overviewZoom = {
  duration: 0.48,
  ease: [0.22, 1, 0.36, 1] as [number, number, number, number],
};
export type OverviewFrames = {
  workspaceId: string;
  windows: Record<
    string,
    { x: number; y: number; width: number; height: number }
  >;
};
function OverviewImage({
  item,
  src,
}: {
  item: BrowserWindowState;
  src: string;
}) {
  const { status } = useWebsiteStyle({
    ...item,
    url: item.kind === "web" ? item.url : "",
  });
  const eink = useOS(
    (s) =>
      s.theme === "eink" &&
      (status?.configured || status?.available
        ? !!status.enabled
        : usesEinkWebApp(item.url, s)),
  );
  return (
    <img
      src={src}
      data-eink={eink ? "true" : undefined}
      alt={uiText("Snapshot of {0}", item.title)}
      draggable={false}
    />
  );
}
export function Overview({
  workspace,
  width,
  left = 0,
  top,
  onFrames,
  captureReady,
  onCaptureReady,
  onCaptured,
  settingsOpen,
  onSettingsOpen,
  onOpenFiles,
  onAction,
}: {
  workspace: Workspace;
  width: number;
  left?: number;
  top?: number;
  onFrames: (frames: OverviewFrames) => void;
  captureReady: boolean;
  onCaptureReady(): void;
  onCaptured(): void;
  settingsOpen: boolean;
  onSettingsOpen(open: boolean): void;
  onOpenFiles(): void;
  onAction(action: string): void;
}) {
  const os = useOS();
  const reorder = useWindowReorder(workspace.id);
  const windowOrder = workspace.windows
    .map((w) => `${w.id}:${w.pinned}`)
    .join(",");
  const prefersReduced = useReducedMotion();
  const reduced = prefersReduced || os.theme === "eink";
  const present = useIsPresent();
  const section = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [shots, setShots] = useState<Record<string, string | null>>({});
  const [entered, setEntered] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(workspace.title);
  const [icon, setIcon] = useState(workspace.icon ?? "home");
  const editButton = useRef<HTMLButtonElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!present || !entered) return;
    // The reveal and guest transforms finish together. Give the compositor a
    // painted frame even when e-ink/reduced motion makes the transition instant.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(onCaptureReady);
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [present, entered, onCaptureReady]);
  useEffect(() => {
    if (settingsOpen) section.current?.scrollTo(0, 0);
  }, [settingsOpen]);
  function finishEditing() {
    setEditing(false);
    editButton.current?.focus();
  }
  useEffect(() => {
    if (!present) return;
    if (!document.activeElement?.closest(".command-field"))
      (settingsOpen ? settingsButton : input).current?.focus({
        preventScroll: true,
      });
  }, [workspace.id, present]);
  useEffect(() => {
    if (!present || !captureReady) return;
    let cancelled = false;
    // Serial capture bounds simultaneous compositor work and drops stale replies on exit.
    (async () => {
      let pending = workspace.windows.filter((item) => item.kind === "web");
      // Resizing an off-screen guest can briefly yield an empty compositor frame.
      // Retry only failed captures once, before the desktop becomes CSS-hidden.
      for (let attempt = 0; attempt < 2 && pending.length; attempt++) {
        const failed: typeof pending = [];
        for (const item of pending) {
          if (cancelled) return;
          let shot: string | null = null;
          try {
            shot = await window.pagi.capture({
              workspaceId: workspace.id,
              windowId: item.id,
            });
          } catch {}
          if (!shot) failed.push(item);
          if (!cancelled && (shot || attempt === 1))
            setShots((s) => ({ ...s, [item.id]: shot }));
        }
        pending = failed;
        if (!attempt && pending.length)
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
      }
      if (!cancelled) onCaptured();
    })();
    return () => {
      cancelled = true;
    };
  }, [workspace.id, present, captureReady, onCaptured]);
  useLayoutEffect(() => {
    if (!present) return;
    const element = section.current!;
    const measure = () => {
      const windows: OverviewFrames["windows"] = {};
      element
        .querySelectorAll<HTMLElement>("[data-overview-id]")
        .forEach((tile) => {
          const frame = tile
            .querySelector(".overview-image")!
            .getBoundingClientRect();
          windows[tile.dataset.overviewId!] = {
            x: frame.x,
            y: frame.y,
            width: frame.width,
            height: frame.height,
          };
        });
      onFrames({ workspaceId: workspace.id, windows });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element
      .querySelectorAll(".overview-grid")
      .forEach((grid) => observer.observe(grid));
    const settings = element.querySelector(".overview-workspace-settings");
    if (settings) observer.observe(settings);
    element.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", measure);
    };
  }, [
    workspace.id,
    windowOrder,
    width,
    left,
    top,
    editing,
    settingsOpen,
    present,
    onFrames,
  ]);
  const matches = workspace.windows.filter((w) =>
    matchesOverview(w, workspace.overviewQuery),
  );
  function activate(id: string) {
    os.overview(id);
    requestAnimationFrame(() => webviews.get(id)?.focus());
  }
  const renderTile = (item: BrowserWindowState) => {
    const match = matchesOverview(item, workspace.overviewQuery);
    const kind = {
      web: uiText("Browser"),
      thread: item.workspaceAgent
        ? uiText("Project Agent")
        : uiText("Conversation"),
      files: uiText("Project files"),
      document: uiText("Editor"),
      artifact: uiText("Image"),
      trip: uiText("Trip"),
      system: uiText("Settings"),
    }[item.kind];
    let domain = kind;
    if (item.kind === "web") {
      try {
        domain = new URL(item.url).hostname || kind;
      } catch {}
    } else if (item.kind === "document" && item.refId?.includes("/")) {
      domain = item.refId;
    }
    return (
      <motion.article
        key={item.id}
        data-overview-id={item.id}
        {...reorder.itemProps(item.id)}
        className={`overview-tile ${match ? "match" : "dimmed"} ${item.id === workspace.windows[workspace.focusIndex]?.id ? "selected" : ""}`}
        initial={false}
        animate={{ opacity: match ? 1 : 0.25 }}
        transition={{ duration: reduced ? 0 : 0.15 }}
      >
        <button
          className="overview-activate"
          aria-label={uiText("Focus {0}", item.title)}
          onClick={() => activate(item.id)}
        >
          <div className="overview-image">
            {shots[item.id] ? (
              <OverviewImage item={item} src={shots[item.id]!} />
            ) : (
              <div className="snapshot-placeholder">
                <Icon name={windowGlyph(item)} size={30} />
                <span>
                  {item.kind === "system"
                    ? uiText("Settings")
                    : item.kind !== "web"
                      ? item.title
                      : shots[item.id] === null
                        ? uiText("Preview unavailable")
                        : uiText("Capturing preview…")}
                </span>
              </div>
            )}
            <small>{item.kind === "web" ? uiText("Snapshot") : kind}</small>
          </div>
          <div className="overview-caption">
            <strong>
              {item.pinned && (
                <span
                  className="overview-pin"
                  role="img"
                  aria-label={uiText("Pinned")}
                >
                  <Icon name="pin" size={12} />
                </span>
              )}
              {item.title}
            </strong>
            <span>{domain}</span>
          </div>
        </button>
        <div className="overview-actions">
          {!item.workspaceAgent && (
            <MoveWindow item={item} idPrefix="overview-move" />
          )}
          <IconButton
            aria-label={uiText("Close {0}", item.title)}
            title={uiText("Close view")}
            onClick={() => void closeWindow(item)}
          >
            <Icon name="close" size={14} />
          </IconButton>
          {
            <IconButton
              aria-label={`${item.pinned ? uiText("Unpin") : uiText("Pin")} ${item.title}`}
              title={item.pinned ? uiText("Unpin view") : uiText("Pin view")}
              aria-pressed={item.pinned}
              onClick={() => os.pin(item.id)}
            >
              <Icon name="pin" size={14} />
            </IconButton>
          }
        </div>
      </motion.article>
    );
  };
  const columns = Math.max(1, Math.floor((width - 80) / 238));
  return (
    <motion.section
      ref={section}
      className="overview"
      style={{ left, top }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      onAnimationComplete={() => setEntered(true)}
      exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.1 } }}
      transition={{ duration: reduced ? 0 : 0.14, delay: reduced ? 0 : 0.34 }}
      inert={!present}
      aria-hidden={!present}
      aria-label={uiText("Overview")}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (
          e.nativeEvent.isComposing ||
          e.metaKey ||
          e.ctrlKey ||
          e.altKey ||
          (e.target as Element).closest(
            "input,textarea,select,button,summary,[contenteditable],.workspace-editor,.workspace-settings",
          )
        )
          return;
        if (e.key.length === 1) {
          e.preventDefault();
          os.query(workspace.overviewQuery + e.key);
          input.current?.focus();
        }
      }}
    >
      <header className="overview-heading">
        <div>
          <IconButton
            title={uiText("Edit project name and icon")}
            ref={editButton}
            className="workspace-identity"
            aria-label={uiText("Edit project name and icon")}
            aria-expanded={editing}
            onClick={() => {
              setTitle(workspace.title);
              setIcon(workspace.icon ?? "home");
              setEditing(true);
            }}
          >
            <Icon name={workspace.icon ?? "home"} size={18} />
            <strong>{workspace.title}</strong>
            <small>{uiText("Edit")}</small>
          </IconButton>
          <h1>{uiText("Project overview")}</h1>
        </div>
        <div className="overview-filter">
          <Icon name="overview" size={18} />
          <input
            ref={input}
            aria-label={uiText("Filter windows")}
            placeholder={uiText("Filter by title or domain")}
            value={workspace.overviewQuery}
            onChange={(e) => os.query(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.nativeEvent.isComposing &&
                matches.length === 1
              ) {
                e.preventDefault();
                activate(matches[0].id);
              }
            }}
          />
          <span>
            {matches.length} / {workspace.windows.length}
          </span>
        </div>
        <div className="overview-heading-actions">
          <WorkspaceAgentSummary workspaceId={workspace.id} />
          <button
            ref={settingsButton}
            className="text-button overview-settings-button"
            aria-label={uiText("Project settings")}
            title={uiText("Project settings")}
            aria-expanded={settingsOpen}
            aria-controls="overview-workspace-settings"
            onClick={() => onSettingsOpen(!settingsOpen)}
          >
            <Icon name="gear" size={16} />{" "}
            <span>{uiText("Project settings")}</span>
          </button>
          <IconButton
            title={uiText("Exit Overview (⌘⇧A)")}
            onClick={() => os.overview()}
          >
            <Icon name="close" />
          </IconButton>
        </div>
      </header>
      {editing && (
        <form
          className="workspace-editor"
          aria-label={uiText("Edit project")}
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim()) return;
            os.updateWorkspace(workspace.id, { title, icon });
            finishEditing();
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              finishEditing();
            }
          }}
        >
          <label>
            {uiText("Project name")}
            <input
              autoFocus
              value={title}
              maxLength={120}
              required
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <WorkspaceIconPicker value={icon} onChange={setIcon} />
          <div className="workspace-editor-actions">
            <button type="submit" disabled={!title.trim()}>
              {uiText("Save")}
            </button>
            <button
              type="button"
              data-cancel-workspace-edit
              onClick={finishEditing}
            >
              {uiText("Cancel")}
            </button>
          </div>
        </form>
      )}
      {settingsOpen && (
        <section
          id="overview-workspace-settings"
          className="overview-workspace-settings"
        >
          <WorkspaceSettings
            key={workspace.id}
            workspace={workspace}
            onOpenFiles={onOpenFiles}
          />
        </section>
      )}
      <div className="project-windows">
        <h2>
          {uiText("Open windows")} <span>{workspace.windows.length}</span>
        </h2>
        <button onClick={() => onAction("new-web")}>
          <Icon name="globe" size={16} />
          {uiText("New browser window")}
        </button>
        <button onClick={() => onAction("new-thread")}>
          <Icon name="chat" size={16} />
          {uiText("New chat")}
        </button>
      </div>
      <div
        className="overview-grid"
        aria-label={uiText("Open windows")}
        style={{ gridTemplateColumns: `repeat(${columns},minmax(0,1fr))` }}
        {...reorder.containerProps}
      >
        {workspace.windows.map(renderTile)}
      </div>
      {workspace.windows.length > 0 && !matches.length && (
        <p className="overview-empty">
          {uiText(
            "No matching titles or domains. Your windows stay in their places.",
          )}
        </p>
      )}
      <WorkspaceFiles
        key={workspace.id}
        workspaceId={workspace.id}
        onOpenFiles={onOpenFiles}
      />
    </motion.section>
  );
}
