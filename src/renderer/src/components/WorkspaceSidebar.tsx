import { t as uiText } from "../../../shared/i18n";
import { TabContextMenu, type TabMenuTarget } from "./TabContextMenu";
import { MacWindowControls } from "./MacWindowControls";
import { BrowserStatus } from "./BrowserStatus";
import { AgentStatus } from "./AgentStatus";
import { openWorkspaceAgent } from "../os/workspace-agent";
import { IconButton } from "./IconButton";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { BrowserWindowState, Workspace } from "../../../shared/contracts";
import { displayWindows, windowGlyph } from "../../../shared/navigation";
import { useOS } from "../os/store";
import { closeWindow } from "../os/close";
import { Icon } from "./Icon";
import { WebsiteIcon } from "./WebsiteIcon";
import { webviews } from "./WebSurface";
import { NewViewMenu } from "./NewViewMenu";
import "../design/sidebar.css";

function Attention({ windows }: { windows: BrowserWindowState[] }) {
  const blocked = windows.filter((w) => w.attention === "blocked").length;
  const done = windows.filter((w) => w.attention === "done").length;
  if (!blocked && !done) return null;
  const label = [
    blocked && uiText("{0} needs attention", blocked),
    done && uiText("{0} complete", done),
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <span
      role="img"
      className={`sidebar-attention ${blocked ? "blocked" : "done"}`}
      aria-label={label}
      title={label}
    >
      {blocked ? "!" : "✓"}
    </span>
  );
}

function WindowRow({
  item,
  active,
}: {
  item: BrowserWindowState;
  active: boolean;
}) {
  const os = useOS();
  const [tabMenu, setTabMenu] = useState<TabMenuTarget | null>(null);
  const description =
    item.kind === "document"
      ? item.refId
      : item.kind === "web"
        ? item.url
        : item.kind;
  return (
    <div
      className={`sidebar-window-row ${item.pinned ? "sidebar-pinned-tile" : ""} ${active ? "selected" : ""}`}
      data-sidebar-row
      data-pinned={item.pinned || undefined}
      data-owner={item.workspaceId}
    >
      <button
        className="sidebar-window"
        data-sidebar-nav
        onContextMenu={(event) => {
          event.preventDefault();
          setTabMenu({
            workspaceId: item.workspaceId,
            windowId: item.id,
            x: event.clientX,
            y: event.clientY,
            source: event.currentTarget,
          });
        }}
        onKeyDown={(event) => {
          if (
            event.key === "ContextMenu" ||
            (event.shiftKey && event.key === "F10")
          ) {
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            setTabMenu({
              workspaceId: item.workspaceId,
              windowId: item.id,
              x: rect.left,
              y: rect.bottom,
              source: event.currentTarget,
            });
          }
        }}
        data-sidebar-window={item.id}
        data-window-kind={item.kind}
        aria-current={active ? "page" : undefined}
        aria-label={item.title}
        title={`${item.title}\n${description ?? ""}`}
        onClick={() => {
          os.activateWindow(item.workspaceId, item.id);
          if (item.attention && item.kind === "web" && item.browserThreadId)
            os.update(item.id, { chatOpen: true });
        }}
      >
        {item.kind === "web" ? (
          <WebsiteIcon
            key={item.webNavigationId ?? item.id}
            src={item.faviconURL}
            candidates={item.faviconCandidates}
          />
        ) : item.kind === "thread" ? (
          <AgentStatus
            workspaceId={item.workspaceId}
            threadId={item.refId}
            size={16}
          />
        ) : (
          <Icon name={windowGlyph(item)} size={16} />
        )}
        {!item.pinned && <span className="sidebar-label">{item.title}</span>}
        <BrowserStatus item={item} />
        <Attention windows={[item]} />
      </button>
      {!item.pinned && (
        <>
          <IconButton
            title={item.pinned ? uiText("Unpin view") : uiText("Pin view")}
            className="sidebar-tool sidebar-pin"
            aria-label={`${item.pinned ? uiText("Unpin") : uiText("Pin")} ${item.title}`}
            aria-pressed={Boolean(item.pinned)}
            onClick={() => os.update(item.id, { pinned: !item.pinned })}
          >
            <Icon name="pin" size={13} />
          </IconButton>
          <IconButton
            title={uiText("Close view")}
            className="sidebar-tool sidebar-close"
            aria-label={uiText("Close {0}", item.title)}
            onClick={() => void closeWindow(item)}
          >
            <Icon name="close" size={13} />
          </IconButton>
        </>
      )}
      {tabMenu && (
        <TabContextMenu target={tabMenu} onClose={() => setTabMenu(null)} />
      )}
    </div>
  );
}

export function WorkspaceSidebar({
  visible,
  width,
  drawer,
  onAction,
  onResize,
  controls,
  status,
}: {
  controls?: ReactNode;
  status?: ReactNode;
  visible: boolean;
  width: number;
  drawer: boolean;
  onAction(action: string): void;
  onResize(value: number | null): void;
}) {
  const os = useOS();
  const nav = useRef<HTMLElement>(null);
  const resizing = useRef<number | null>(null);
  const revealedRevision = useRef(-1);
  const active = os.workspaces.find((w) => w.id === os.activeWorkspaceId)!;
  const selected =
    os.sidebarPresentation === "overview"
      ? undefined
      : active.windows[active.focusIndex];
  useEffect(() => {
    if (!visible) {
      nav.current
        ?.querySelectorAll<HTMLElement>(":popover-open")
        .forEach((el) => el.hidePopover());
      return;
    }
    if (revealedRevision.current === os.navigationRevision) return;
    revealedRevision.current = os.navigationRevision;
    const row = nav.current?.querySelector<HTMLElement>(
      selected
        ? `[data-sidebar-window="${selected.id}"]`
        : ".workspace-trigger",
    );
    row?.scrollIntoView({ block: "nearest" });
  }, [visible, os.navigationRevision]);
  useEffect(() => {
    if (drawer && visible)
      nav.current
        ?.querySelector<HTMLButtonElement>("[data-sidebar-nav]")
        ?.focus();
  }, [drawer, visible]);
  return (
    <>
      {drawer && visible && (
        <button
          className="sidebar-scrim"
          aria-label={uiText("Close project sidebar")}
          onClick={() => os.setSidebarDrawer(false)}
        />
      )}
      <aside
        ref={nav}
        className={`workspace-sidebar ${drawer ? "drawer" : ""}`}
        style={{ width }}
        hidden={!visible}
        inert={os.managementBusy}
        aria-label={uiText("Project sidebar")}
        onKeyDown={(e) => {
          if (
            e.metaKey ||
            e.ctrlKey ||
            e.altKey ||
            (e.target as Element).closest("input,select,textarea,[popover]")
          )
            return;
          const target = (e.target as HTMLElement).closest<HTMLElement>(
            "[data-sidebar-row]",
          );
          if (!target) return;
          const rows = [
            ...nav.current!.querySelectorAll<HTMLButtonElement>(
              "[data-sidebar-nav]",
            ),
          ].filter((el) => el.getClientRects().length > 0);
          const button =
            target.querySelector<HTMLButtonElement>("[data-sidebar-nav]")!;
          const index = rows.indexOf(button);
          let next: HTMLButtonElement | undefined;
          if (e.key === "ArrowDown")
            next = rows[Math.min(rows.length - 1, index + 1)];
          else if (e.key === "ArrowUp") next = rows[Math.max(0, index - 1)];
          else if (e.key === "Home") next = rows[0];
          else if (e.key === "End") next = rows.at(-1);
          else if (e.key === "ArrowLeft") {
            next =
              nav.current!.querySelector<HTMLButtonElement>(
                ".workspace-trigger",
              ) ?? undefined;
          } else if (e.key === "Enter" && e.shiftKey) {
            button.click();
            requestAnimationFrame(() => {
              const state = useOS.getState(),
                ws = state.workspaces.find(
                  (w) => w.id === state.activeWorkspaceId,
                )!;
              if (state.sidebarPresentation === "overview") return;
              const item = ws.windows[ws.focusIndex];
              if (item?.kind === "web") webviews.get(item.id)?.focus();
              else
                document
                  .querySelector<HTMLElement>(`.window[data-id="${item?.id}"]`)
                  ?.focus();
            });
          } else return;
          e.preventDefault();
          e.stopPropagation();
          next?.focus();
        }}
      >
        {controls && (
          <div className="sidebar-app-controls">
            <MacWindowControls />
            {controls}
          </div>
        )}
        {drawer && (
          <header className="sidebar-heading">
            <IconButton
              title={uiText("Close project sidebar")}
              aria-label={uiText("Close project sidebar")}
              onClick={() => os.setSidebarDrawer(false)}
            >
              <Icon name="close" size={16} />
            </IconButton>
          </header>
        )}
        <nav
          className="sidebar-list"
          aria-label={uiText("Active project and windows")}
        >
          {[active].map((ws) => {
            const windows = displayWindows(ws.windows).filter(
              (w) => !w.workspaceAgent,
            );
            const pinned = windows.filter((w) => w.pinned);
            return (
              <section
                className="sidebar-workspace-group"
                key={ws.id}
                aria-label={ws.title}
              >
                <div
                  id={`sidebar-children-${ws.id}`}
                  className="sidebar-children"
                >
                  {!!pinned.length && (
                    <div
                      className="sidebar-pinned-grid"
                      role="group"
                      aria-label={uiText("Pinned tabs")}
                    >
                      {pinned.map((w) => (
                        <WindowRow
                          key={w.id}
                          item={w}
                          active={ws.id === active.id && w.id === selected?.id}
                        />
                      ))}
                    </div>
                  )}
                  <div
                    className={`sidebar-window-row ${ws.id === active.id && selected?.workspaceAgent ? "selected" : ""}`}
                    data-sidebar-row
                    data-owner={ws.id}
                  >
                    <button
                      className="sidebar-window"
                      data-sidebar-nav
                      aria-label={uiText("Project Agent in {0}", ws.title)}
                      data-sidebar-window={
                        ws.windows.find((w) => w.workspaceAgent)?.id
                      }
                      aria-current={
                        ws.id === active.id && selected?.workspaceAgent
                          ? "page"
                          : undefined
                      }
                      onClick={() => {
                        os.switchWorkspace(ws.id);
                        void openWorkspaceAgent(ws.id);
                      }}
                    >
                      <Icon name="bot" size={16} />
                      <span className="sidebar-label">
                        {uiText("Project Agent")}
                      </span>
                    </button>
                  </div>
                  {windows
                    .filter((w) => !w.pinned)
                    .map((w) => (
                      <WindowRow
                        key={w.id}
                        item={w}
                        active={ws.id === active.id && w.id === selected?.id}
                      />
                    ))}
                  <NewViewMenu workspace={ws} sidebar onAction={onAction} />
                </div>
              </section>
            );
          })}
        </nav>
        {status && <div className="sidebar-status">{status}</div>}
        {!drawer && (
          <button
            className="sidebar-resize"
            role="slider"
            aria-label={uiText("Sidebar width")}
            aria-valuemin={220}
            aria-valuemax={380}
            aria-valuenow={Math.round(width)}
            aria-valuetext={uiText("{0} pixels", Math.round(width))}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              resizing.current = width;
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (resizing.current !== null) {
                resizing.current = Math.max(220, Math.min(380, e.clientX));
                onResize(resizing.current);
              }
            }}
            onPointerUp={(e) => {
              if (resizing.current === null) return;
              os.setSidebarWidth(resizing.current);
              resizing.current = null;
              onResize(null);
              e.currentTarget.releasePointerCapture(e.pointerId);
            }}
            onLostPointerCapture={() => {
              resizing.current = null;
              onResize(null);
            }}
            onDoubleClick={() => os.setSidebarWidth(280)}
            onKeyDown={(e) => {
              const next =
                e.key === "ArrowRight"
                  ? width + 10
                  : e.key === "ArrowLeft"
                    ? width - 10
                    : e.key === "Home"
                      ? 220
                      : e.key === "End"
                        ? 380
                        : null;
              if (next !== null) {
                e.preventDefault();
                e.stopPropagation();
                os.setSidebarWidth(next);
              }
            }}
          />
        )}
        <span className="sidebar-announcement" role="status">
          {active.title}
          {selected
            ? `: ${selected.title}`
            : os.sidebarPresentation === "overview"
              ? uiText(": Overview")
              : uiText(": No open windows")}
        </span>
      </aside>
    </>
  );
}
