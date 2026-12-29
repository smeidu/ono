import { t as uiText } from "../../../shared/i18n";
import { einkWebApp } from "../../../shared/appearance";
import { websiteOrigin } from "../../../shared/website-style";
import { generateWebsiteStyle, useWebsiteStyle } from "../os/website-styles";
import { openContextPrompt } from "../os/agent-prompts";
import { IconButton } from "./IconButton";
import { useRef, useState } from "react";
import type { BrowserWindowState } from "../../../shared/contracts";
import { useOS } from "../os/store";
import { closeWindow } from "../os/close";
import { errorMessage } from "../os/errors";
import { openBrowserPage } from "../os/browser-external";
import { Icon } from "./Icon";
import { MoveWindow } from "./WorkspaceActions";
import { webviews } from "./WebSurface";
import {
  DEFAULT_SPLIT_WIDTH,
  MIN_SPLIT_WIDTH,
  MAX_SPLIT_WIDTH,
} from "../../../shared/geometry";
import "../design/window-menu.css";

const zoomLevels = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
];
export function WindowMenu({ item }: { item: BrowserWindowState }) {
  const menu = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false),
    [zoom, setZoom] = useState(1),
    [ready, setReady] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const [widthControls, setWidthControls] = useState(false);
  const workspace = useOS((s) =>
    s.workspaces.find((w) => w.id === item.workspaceId),
  );
  const width =
    item.preferredWidth ?? workspace?.splitWidth ?? DEFAULT_SPLIT_WIDTH;
  const app = einkWebApp(item.url);
  const eink = useOS((s) => s.theme === "eink");
  const appEnabled = useOS((s) => !!app && s.einkWebApps.includes(app));
  const website = useWebsiteStyle({
    ...item,
    url: item.kind === "web" ? item.url : "",
  });
  const [generating, setGenerating] = useState(false);
  const custom = website.status?.configured || website.status?.available;
  const styleEnabled = custom ? !!website.status?.enabled : appEnabled;
  const styleAction = async (
    action: "enable" | "disable" | "reload" | "reveal",
  ) => {
    close();
    try {
      await window.pagi.websiteStyle({
        action,
        workspaceId: item.workspaceId,
        windowId: item.id,
        url: item.url,
      });
      await website.refresh();
    } catch (error) {
      showError(error);
    }
  };
  const generateStyle = async () => {
    close();
    setGenerating(true);
    try {
      await generateWebsiteStyle({ ...item });
    } catch (error) {
      showError(error);
    } finally {
      setGenerating(false);
    }
  };
  const busy = useOS((s) => s.managementBusy);
  const close = () => menu.current?.hidePopover();
  const showError = (error: unknown) =>
    useOS.getState().setNotice(errorMessage(error));
  const browserAction = (action: string) => {
    close();
    trigger.current
      ?.closest(".window")
      ?.dispatchEvent(new CustomEvent("browser-action", { detail: action }));
  };
  const changeZoom = (direction: -1 | 0 | 1) => {
    try {
      const view = webviews.get(item.id);
      if (!view) return;
      const current = view.getZoomFactor();
      const next =
        direction === 0
          ? 1
          : direction > 0
            ? (zoomLevels.find((value) => value > current + 0.001) ?? 5)
            : (zoomLevels.findLast((value) => value < current - 0.001) ?? 0.25);
      view.setZoomFactor(next);
      setZoom(next);
    } catch (error) {
      showError(error);
    }
  };
  return (
    <div className="window-overflow">
      <IconButton
        ref={trigger}
        className="window-overflow-trigger"
        title={uiText("Show view controls")}
        aria-label={uiText("View controls for {0}", item.title)}
        aria-expanded={open}
        aria-controls={`window-menu-${item.id}`}
        aria-haspopup="menu"
        popoverTarget={`window-menu-${item.id}`}
        disabled={busy}
        onClick={() => {
          void website.refresh();
          const rect = trigger.current!.getBoundingClientRect();
          setPosition({
            left: Math.max(8, Math.min(rect.right - 272, innerWidth - 280)),
            top: rect.bottom + 6,
          });
          try {
            const view = webviews.get(item.id);
            setReady(!!view && !!view.getURL());
            setZoom(view?.getZoomFactor() ?? 1);
          } catch {
            setReady(false);
          }
        }}
      >
        <Icon name="more" size={18} />
      </IconButton>
      <div
        ref={menu}
        id={`window-menu-${item.id}`}
        className="window-menu"
        popover="auto"
        role="menu"
        aria-label={uiText("View controls for {0}", item.title)}
        style={position}
        onToggle={(e) => {
          setOpen(e.newState === "open");
          if (e.newState === "closed") setWidthControls(false);
          if (e.newState === "open")
            menu.current
              ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
              ?.focus();
        }}
        onKeyDown={(e) => {
          if ((e.target as Element).closest("[popover]") !== menu.current)
            return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            if (widthControls) {
              setWidthControls(false);
              requestAnimationFrame(() =>
                menu.current
                  ?.querySelector<HTMLButtonElement>("[data-width-menu]")
                  ?.focus(),
              );
              return;
            }
            close();
            trigger.current?.focus();
            return;
          }
          const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
          if ((e.target as Element).matches("input")) return;
          if (!keys.includes(e.key)) return;
          const buttons = [
            ...menu.current!.querySelectorAll<HTMLButtonElement>(
              "button:not(:disabled)",
            ),
          ].filter(
            (button) =>
              button.closest("[popover]") === menu.current &&
              button.getClientRects().length > 0,
          );
          const index = buttons.indexOf(
            document.activeElement as HTMLButtonElement,
          );
          const next =
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? buttons.length - 1
                : (index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) %
                  buttons.length;
          e.preventDefault();
          e.stopPropagation();
          buttons[next]?.focus();
        }}
      >
        {widthControls ? (
          <>
            <button
              role="menuitem"
              onClick={() => {
                setWidthControls(false);
                requestAnimationFrame(() =>
                  menu.current
                    ?.querySelector<HTMLButtonElement>("[data-width-menu]")
                    ?.focus(),
                );
              }}
            >
              <Icon name="left" size={14} />
              {" " + uiText("View controls")}
            </button>
            <label className="view-width-setting">
              <span>
                {uiText("Stripe View width") + " "}
                <output>{Math.round(width * 100)}%</output>
              </span>
              <input
                aria-label={uiText("Preferred view width")}
                type="range"
                min={MIN_SPLIT_WIDTH * 100}
                max={MAX_SPLIT_WIDTH * 100}
                step="1"
                value={Math.round(width * 100)}
                onChange={(e) => {
                  const state = useOS.getState();
                  state.focus(item.id);
                  state.setWindowWidth(item.id, Number(e.target.value) / 100);
                }}
              />
            </label>
            <button
              role="menuitem"
              onClick={() => useOS.getState().setWindowWidth(item.id)}
            >
              {uiText("Reset this view")}
            </button>
            <hr />
            <p className="view-width-scope">
              {uiText("All views in") + " "}
              {workspace?.title}
            </p>
            <button
              role="menuitem"
              onClick={() => {
                useOS.getState().setSplitWidth(width, item.workspaceId);
                close();
              }}
            >
              {uiText("Use this width for all views")}
            </button>
            <button
              role="menuitem"
              onClick={() => {
                useOS
                  .getState()
                  .setSplitWidth(DEFAULT_SPLIT_WIDTH, item.workspaceId);
                close();
              }}
            >
              {uiText("Reset all project widths")}
            </button>
          </>
        ) : (
          <>
            {["files", "document", "artifact"].includes(item.kind) && (
              <button
                role="menuitem"
                onClick={() => {
                  close();
                  void openContextPrompt(item.workspaceId, item);
                }}
              >
                {uiText("Ask agent") + " "}
                <Icon name="bot" size={15} />
              </button>
            )}
            {item.kind === "thread" && (
              <>
                <button
                  role="menuitemcheckbox"
                  aria-checked={item.agentView === "workbench"}
                  onClick={() => {
                    useOS.getState().update(item.id, {
                      agentView:
                        item.agentView === "workbench" ? "quiet" : "workbench",
                    });
                    close();
                    trigger.current?.focus();
                  }}
                >
                  {uiText("Workbench view")}
                  {item.agentView === "workbench" && (
                    <Icon name="check" size={15} />
                  )}
                </button>
                <hr />
              </>
            )}
            {item.kind === "web" && (
              <>
                <button
                  role="menuitem"
                  onClick={() => {
                    useOS.getState().update(item.id, { muted: !item.muted });
                    menu.current?.hidePopover();
                  }}
                >
                  {item.muted ? uiText("Unmute tab") : uiText("Mute tab")}
                </button>
                {eink && websiteOrigin(item.url) && (
                  <>
                    <button
                      role="menuitemcheckbox"
                      aria-checked={styleEnabled}
                      disabled={!ready || generating}
                      onClick={() => {
                        if (
                          custom &&
                          (styleEnabled || website.status?.available)
                        )
                          void styleAction(styleEnabled ? "disable" : "enable");
                        else if (app && !custom) {
                          useOS.getState().setEinkWebApp(app, !appEnabled);
                          close();
                          trigger.current?.focus();
                        } else void generateStyle();
                      }}
                    >
                      {uiText("e-ink for this website")}{" "}
                      {styleEnabled && <Icon name="check" size={15} />}
                    </button>
                    {(custom || app) && (
                      <button
                        role="menuitem"
                        disabled={!ready || generating}
                        onClick={() => void generateStyle()}
                      >
                        {custom ? uiText("Regenerate") : uiText("Customize")}
                        {" " + uiText("with Project Agent")}
                      </button>
                    )}
                    {custom && (
                      <>
                        <button
                          role="menuitem"
                          onClick={() => void styleAction("reload")}
                        >
                          {uiText("Reload website style")}
                        </button>
                        <button
                          role="menuitem"
                          onClick={() => void styleAction("reveal")}
                        >
                          {uiText("Show stylesheet in Finder")}
                        </button>
                      </>
                    )}
                    <hr />
                  </>
                )}
                <button
                  role="menuitem"
                  disabled={!ready}
                  onClick={() => browserAction("find")}
                >
                  {uiText("Find in page") + " "}
                  <kbd>⌘F</kbd>
                </button>
                <button
                  role="menuitem"
                  disabled={!ready || !/^https?:\/\//.test(item.url)}
                  onClick={() => {
                    close();
                    void openBrowserPage(item).catch(showError);
                  }}
                >
                  {uiText("Open in default browser")}{" "}
                  <Icon name="material:e89e" size={15} />
                </button>
                <button
                  role="menuitem"
                  disabled={!ready}
                  onClick={() => {
                    close();
                    void webviews.get(item.id)?.print().catch(showError);
                  }}
                >
                  {uiText("Print…")}
                </button>
                <div
                  className="window-menu-zoom"
                  role="group"
                  aria-label={uiText("Page zoom")}
                >
                  <span>{uiText("Zoom")}</span>
                  <IconButton
                    title={uiText("Zoom out")}
                    role="menuitem"
                    aria-label={uiText("Zoom out")}
                    disabled={!ready || zoom <= 0.25}
                    onClick={() => changeZoom(-1)}
                  >
                    −
                  </IconButton>
                  <button
                    role="menuitem"
                    className="zoom-reset"
                    aria-label={uiText(
                      "Reset zoom ({0}%)",
                      Math.round(zoom * 100),
                    )}
                    title={uiText("Reset zoom")}
                    disabled={!ready}
                    onClick={() => changeZoom(0)}
                  >
                    {Math.round(zoom * 100)}%
                  </button>
                  <IconButton
                    title={uiText("Zoom in")}
                    role="menuitem"
                    aria-label={uiText("Zoom in")}
                    disabled={!ready || zoom >= 5}
                    onClick={() => changeZoom(1)}
                  >
                    +
                  </IconButton>
                </div>
                <hr />
              </>
            )}
            {
              <button
                role="menuitem"
                onClick={() => {
                  useOS.getState().pin(item.id);
                  close();
                }}
              >
                {item.pinned ? uiText("Unpin window") : uiText("Pin window")}
                <kbd>⌘D</kbd>
              </button>
            }
            {!item.workspaceAgent && item.kind !== "trip" && (
              <MoveWindow
                item={item}
                label={uiText("Move to project…")}
                onDone={close}
              />
            )}
            <button
              role="menuitem"
              data-width-menu
              aria-haspopup="menu"
              onClick={() => {
                setWidthControls(true);
                requestAnimationFrame(() =>
                  menu.current
                    ?.querySelector<HTMLInputElement>("input")
                    ?.focus(),
                );
              }}
            >
              {uiText("View width") + " "}
              <Icon name="right" size={14} />
            </button>
            <button
              role="menuitem"
              onClick={() => {
                close();
                void closeWindow(item);
              }}
            >
              {uiText("Close window") + " "}
              <kbd>⌘W</kbd>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
