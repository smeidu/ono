import { t as uiText } from "../../../shared/i18n";
import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useOS } from "../os/store";
import { closeWindow } from "../os/close";
import { errorMessage } from "../os/errors";
import { webviews } from "./WebSurface";
import { MoveWindow } from "./WorkspaceActions";
import "../design/window-menu.css";

export type TabMenuTarget = {
  workspaceId: string;
  windowId: string;
  x: number;
  y: number;
  source: HTMLButtonElement;
};

/** Context commands retain their target without activating a background tab. */
export function TabContextMenu({
  target,
  onClose,
}: {
  target: TabMenuTarget;
  onClose(): void;
}) {
  const os = useOS();
  const openedMode = useRef(os.navigationMode);
  const item = os.workspaces
    .find((w) => w.id === target.workspaceId)
    ?.windows.find((w) => w.id === target.windowId);
  const menu = useRef<HTMLDivElement>(null);
  const close = (restoreFocus = true) => {
    onClose();
    if (restoreFocus && target.source.isConnected)
      target.source.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (
      !item ||
      !target.source.isConnected ||
      os.navigationMode !== openedMode.current
    )
      onClose();
  }, [
    !!item,
    os.activeWorkspaceId,
    os.navigationMode,
    target.workspaceId,
    onClose,
  ]);
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    if (!element.matches(":popover-open")) element.showPopover();
    const rect = element.getBoundingClientRect();
    element.style.left = `${Math.max(8, Math.min(target.x, innerWidth - rect.width - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(target.y, innerHeight - rect.height - 8))}px`;
    element.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [target]);
  useEffect(() => {
    const dismiss = () => onClose();
    window.addEventListener("blur", dismiss);
    window.addEventListener("resize", dismiss);
    return () => {
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("resize", dismiss);
    };
  }, [onClose]);
  if (!item) return null;
  return createPortal(
    <>
      <div
        className="tab-context-dismiss"
        aria-hidden="true"
        onPointerDown={(e) => {
          e.preventDefault();
          close();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          close();
        }}
      />
      <div
        ref={menu}
        className="window-menu tab-context-menu"
        // Right-click opens during pointerdown on macOS. Auto light-dismiss
        // would immediately close it on the matching pointerup outside.
        popover="manual"
        role="menu"
        aria-label={uiText("Tab controls for {0}", item.title)}
        style={{ left: target.x, top: target.y }}
        onToggle={(e) => {
          if (e.newState === "closed") onClose();
        }}
        onKeyDown={(e) => {
          if ((e.target as Element).closest("[popover]") !== menu.current)
            return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close();
            return;
          }
          if (e.key === "Tab") {
            close(false);
            return;
          }
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "w") {
            e.preventDefault();
            e.stopPropagation();
            close(false);
            void closeWindow(item);
            return;
          }
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
          const buttons = [
            ...menu.current!.querySelectorAll<HTMLButtonElement>(
              "button:not(:disabled)",
            ),
          ].filter(
            (b) =>
              b.closest("[popover]") === menu.current &&
              b.getClientRects().length,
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
        {item.kind === "web" && (
          <button
            role="menuitem"
            disabled={os.managementBusy || !webviews.has(item.id)}
            onClick={() => {
              close();
              try {
                webviews.get(item.id)?.reload();
              } catch (error) {
                useOS.getState().setNotice(errorMessage(error));
              }
            }}
          >
            {uiText("Reload tab")}
          </button>
        )}
        {item.kind === "web" && (
          <button
            role="menuitem"
            disabled={os.managementBusy}
            onClick={() => {
              os.update(item.id, { muted: !item.muted });
              close();
            }}
          >
            {item.muted ? uiText("Unmute tab") : uiText("Mute tab")}
          </button>
        )}
        <button
          role="menuitem"
          disabled={os.managementBusy}
          onClick={() => {
            os.pin(item.id);
            close();
          }}
        >
          {item.pinned ? uiText("Unpin tab") : uiText("Pin tab")}
        </button>
        {!item.workspaceAgent && (
          <MoveWindow
            item={item}
            idPrefix="tab-move"
            label={uiText("Move to project…")}
            onDone={() => close(false)}
          />
        )}
        <hr />
        <button
          role="menuitem"
          aria-label={uiText("Close tab")}
          aria-keyshortcuts="Meta+W Control+W"
          disabled={os.managementBusy}
          onClick={() => {
            close(false);
            void closeWindow(item);
          }}
        >
          {uiText("Close tab") + " "}
          <kbd aria-hidden="true">⌘W</kbd>
        </button>
      </div>
    </>,
    document.body,
  );
}
