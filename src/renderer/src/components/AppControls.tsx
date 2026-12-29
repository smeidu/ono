import { t as uiText, locale } from "../../../shared/i18n";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useOS } from "../os/store";
import { OSMenu } from "./OSMenu";
import { WorkspaceActions } from "./WorkspaceActions";
import { Icon } from "./Icon";
import { BatteryIndicator } from "./BatteryIndicator";
import type { BatteryStatus } from "../../../shared/battery";
import { layoutShortcuts } from "../../../shared/keymap";
import "../design/app-controls.css";

export function SystemStatus({ battery }: { battery: BatteryStatus | null }) {
  const [time, setTime] = useState(new Date());
  useEffect(() => {
    const timer = setInterval(() => setTime(new Date()), 10000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="status" aria-label={uiText("System status")}>
      <time
        dateTime={time.toISOString()}
        title={time.toLocaleDateString(locale(), { dateStyle: "full" })}
        aria-label={time.toLocaleString(locale(), {
          dateStyle: "full",
          timeStyle: "short",
        })}
      >
        {time.toLocaleTimeString(locale(), {
          hour: "2-digit",
          minute: "2-digit",
        })}
      </time>
      <BatteryIndicator battery={battery} />
    </div>
  );
}

export function AppControls({ onAction }: { onAction(action: string): void }) {
  const os = useOS(),
    active = os.workspaces.find((w) => w.id === os.activeWorkspaceId)!;
  const menu = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const matches = os.workspaces.filter((w) =>
    w.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  );
  const [position, setPosition] = useState({ left: 0, top: 48 });
  const close = () => menu.current?.hidePopover();
  useEffect(close, [active.id, os.navigationMode]);
  function action(value: string) {
    close();
    onAction(value);
  }
  return (
    <div className="app-controls">
      <OSMenu
        mode={os.navigationMode}
        onMode={os.chooseUIMode}
        theme={os.theme}
        onTheme={os.setTheme}
        onSettings={() => action("settings")}
        onQuit={() => action("quit")}
        onOpen={close}
      />
      {os.navigationMode !== "handsFree" && (
        <span className="app-controls-divider" aria-hidden="true" />
      )}
      <div
        className="workspace-control"
        hidden={os.navigationMode === "handsFree"}
      >
        <button
          ref={trigger}
          className="workspace-trigger"
          title={active.title}
          aria-label={uiText("Switch project")}
          aria-haspopup="menu"
          aria-expanded={open}
          popoverTarget="workspace-switcher"
          onClick={() => {
            const rect = trigger.current!.getBoundingClientRect();
            setPosition({
              left: Math.max(8, Math.min(rect.left, innerWidth - 296)),
              top: rect.bottom + 6,
            });
          }}
        >
          <Icon name={active.icon ?? "home"} size={16} />
          <span>{active.title}</span>
          {active.windows.some((w) => w.attention) && (
            <i
              className={`attention ${active.windows.some((w) => w.attention === "blocked") ? "blocked" : "done"}`}
            />
          )}
          <Icon
            name="chevron"
            size={12}
            style={{ transform: open ? undefined : "rotate(180deg)" }}
          />
        </button>
        {open &&
          createPortal(
            <div
              className="workspace-menu-dismiss"
              aria-hidden="true"
              onPointerDown={(event) => {
                event.preventDefault();
                close();
                trigger.current?.focus();
              }}
            />,
            document.body,
          )}
        <div
          ref={menu}
          id="workspace-switcher"
          className="workspace-menu"
          popover="auto"
          role="menu"
          aria-label={uiText("Projects")}
          style={position}
          onToggle={(e) => {
            setOpen(e.newState === "open");
            if (e.newState !== "open") setSearch("");
            if (e.newState === "open")
              menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
          }}
          onKeyDown={(e) => {
            if ((e.target as Element).matches("input,textarea,select")) return;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
              trigger.current?.focus();
              return;
            }
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key))
              return;
            const items = [
              ...menu.current!.querySelectorAll<HTMLButtonElement>(
                "button:not(:disabled)",
              ),
            ].filter((b) => b.getClientRects().length > 0);
            if (!items.length) return;
            const index = items.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            const next =
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? items.length - 1
                  : (index + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
                    items.length;
            e.preventDefault();
            items[next]?.focus();
          }}
        >
          {active.windows.some((w) => w.attention) && (
            <div
              className="window-attention-list"
              aria-label={uiText("Windows needing attention")}
            >
              <p>{uiText("In this project")}</p>
              {[...active.windows]
                .filter((w) => w.attention)
                .sort(
                  (a, b) =>
                    Number(b.attention === "blocked") -
                    Number(a.attention === "blocked"),
                )
                .map((w) => (
                  <button
                    key={w.id}
                    role="menuitem"
                    onClick={() => {
                      os.activateWindow(active.id, w.id);
                      if (w.kind === "web" && w.browserThreadId)
                        os.update(w.id, { chatOpen: true });
                      close();
                    }}
                  >
                    <i className={`attention ${w.attention}`} />
                    <span>{w.title}</span>
                    <small>
                      {w.attention === "blocked"
                        ? uiText("Needs attention")
                        : uiText("Complete")}
                    </small>
                  </button>
                ))}
            </div>
          )}
          <div className="projects-header">
            <strong>{uiText("Projects")}</strong>
            <button role="menuitem" onClick={() => action("new-workspace")}>
              <Icon name="plus" size={14} /> {uiText("New project")}
            </button>
          </div>
          {os.workspaces.length > 4 && (
            <input
              type="search"
              value={search}
              placeholder={uiText("Search projects")}
              aria-label={uiText("Search projects")}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  menu.current
                    ?.querySelector<HTMLButtonElement>("[role=menuitemradio]")
                    ?.focus();
                }
                if (e.key === "Enter" && matches.length === 1) {
                  os.switchWorkspace(
                    matches[0].id,
                    os.navigationMode === "sidebar",
                  );
                  close();
                }
              }}
            />
          )}
          {!matches.length && <p>{uiText("No matching projects")}</p>}
          {os.workspaces.map(
            (w, i) =>
              matches.includes(w) && (
                <button
                  key={w.id}
                  role="menuitemradio"
                  aria-checked={w.id === active.id}
                  onClick={() => {
                    os.switchWorkspace(w.id, os.navigationMode === "sidebar");
                    close();
                  }}
                >
                  <span className="project-choice">
                    <Icon name={w.icon ?? "files"} size={16} />
                    <span>
                      {w.title}
                      {w.windows.some((x) => x.attention)
                        ? uiText(" · needs attention")
                        : ""}
                    </span>
                  </span>
                  <small>
                    {w.id === active.id ? "✓" : i < 9 ? `⌃⌘${i + 1}` : ""}
                  </small>
                </button>
              ),
          )}
          <hr />
          <button role="menuitem" onClick={() => action("project-overview")}>
            {uiText("Project overview")}
            <Icon name="overview" size={14} />
          </button>
          <button role="menuitem" onClick={() => action("files")}>
            {uiText("Open project files") + " "}
            <Icon name="files" size={14} />
          </button>
          <WorkspaceActions key={active.id} workspace={active} onDone={close} />
          <button role="menuitem" onClick={() => action("workspace-settings")}>
            {uiText("Project settings…") + " "}
            <Icon name="gear" size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

export function CompactLayoutMenu() {
  const os = useOS();
  const menu = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 48 });
  const [open, setOpen] = useState(false);
  const close = () => menu.current?.hidePopover();
  return (
    <div className="compact-layout-menu">
      <button
        ref={trigger}
        aria-label={uiText("View layout")}
        aria-haspopup="menu"
        aria-expanded={open}
        popoverTarget="compact-layout-options"
        onClick={() => {
          const rect = trigger.current!.getBoundingClientRect();
          setPosition({
            left: Math.max(8, Math.min(rect.right - 180, innerWidth - 188)),
            top: rect.bottom + 6,
          });
        }}
      >
        <Icon name="overview" size={18} />
      </button>
      <div
        ref={menu}
        id="compact-layout-options"
        className="compact-layout-options"
        popover="auto"
        role="menu"
        aria-label={uiText("View layout")}
        style={position}
        onToggle={(e) => {
          setOpen(e.newState === "open");
          if (e.newState === "open")
            menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close();
            trigger.current?.focus();
          } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
            e.preventDefault();
            const items = [
                ...menu.current!.querySelectorAll<HTMLButtonElement>("button"),
              ],
              current = items.indexOf(
                document.activeElement as HTMLButtonElement,
              );
            items[
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? items.length - 1
                  : (current +
                      (e.key === "ArrowDown" ? 1 : -1) +
                      items.length) %
                    items.length
            ]?.focus();
          }
        }}
      >
        {layoutShortcuts.map(({ layout, label, key, shortcut }) => (
          <button
            key={layout}
            role="menuitem"
            aria-keyshortcuts={`Meta+Alt+${key}`}
            data-tooltip={`${label} (${shortcut})`}
            onClick={() => {
              os.chooseView(layout);
              close();
              trigger.current?.focus();
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
