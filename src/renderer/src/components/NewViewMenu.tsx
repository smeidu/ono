import { t as uiText } from "../../../shared/i18n";
import { IconButton } from "./IconButton";
import { useRef, useState } from "react";
import type { Workspace } from "../../../shared/contracts";
import { useOS } from "../os/store";
import { Icon } from "./Icon";

export function NewViewMenu({
  workspace,
  sidebar = false,
  onAction,
}: {
  workspace: Workspace;
  sidebar?: boolean;
  onAction(action: string): void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const id = sidebar ? `new-window-menu-${workspace.id}` : "new-window-menu";
  const close = () => menu.current?.hidePopover();
  function create(action: string) {
    close();
    useOS.getState().switchWorkspace(workspace.id);
    onAction(action);
  }
  return (
    <>
      <IconButton
        ref={trigger}
        className={sidebar ? "sidebar-tool sidebar-new-view" : undefined}
        aria-label={
          sidebar
            ? uiText("New view in {0}", workspace.title)
            : uiText("New Window")
        }
        title={uiText("Create browser or agent view")}
        aria-haspopup="menu"
        aria-expanded={open}
        popoverTarget={id}
        onClick={() => {
          const rect = trigger.current!.getBoundingClientRect();
          setPosition({
            left: Math.max(
              8,
              Math.min(
                sidebar ? rect.left : rect.right - 288,
                innerWidth - 296,
              ),
            ),
            top: Math.max(8, Math.min(rect.bottom + 6, innerHeight - 168)),
          });
        }}
      >
        <Icon name="plus" size={sidebar ? 16 : 20} />
      </IconButton>
      <div
        ref={menu}
        id={id}
        popover="auto"
        role="menu"
        aria-label={uiText("New view in {0}", workspace.title)}
        className="new-window-menu"
        style={{ ...position, right: "auto", bottom: "auto", width: 288 }}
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
            e.stopPropagation();
            const buttons = [
              ...menu.current!.querySelectorAll<HTMLButtonElement>("button"),
            ];
            const index = buttons.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            const next =
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? buttons.length - 1
                  : (index +
                      (e.key === "ArrowDown" ? 1 : -1) +
                      buttons.length) %
                    buttons.length;
            buttons[next]?.focus();
          }
        }}
      >
        <button role="menuitem" onClick={() => create("new-web")}>
          <Icon name="globe" size={17} />
          {" " + uiText("New Browser Window") + " "}
          <kbd>⌘T</kbd>
        </button>
        <button role="menuitem" onClick={() => create("new-thread")}>
          <Icon name="bot" size={17} />
          {" " + uiText("New Agent Window") + " "}
          <kbd>⌘N</kbd>
        </button>
        <button role="menuitem" onClick={() => create("files")}>
          <Icon name="files" size={17} />
          {" " + uiText("Project files")}
        </button>
        <button role="menuitem" onClick={() => create("workspace-agent")}>
          <Icon name="bot" size={17} />
          {" " + uiText("Project Agent")}
        </button>
      </div>
    </>
  );
}
