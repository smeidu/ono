import { t as uiText } from "../../../shared/i18n";
import { IconButton } from "./IconButton";
import { useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { NavigationPreferences, Theme } from "../../../shared/contracts";
import { THEMES, themeLabel } from "../../../shared/appearance";
import mark from "../../../../assets/brand/menu-mark.svg";
import { Icon } from "./Icon";
import { useOS } from "../os/store";
import { useAppUpdates } from "../os/app-updates";
import "../design/os-menu.css";
type NavigationMode = NavigationPreferences["navigationMode"];
type Submenu = "mode" | "theme";

export function OSMenu({
  mode,
  onMode,
  theme,
  onTheme,
  onSettings,
  onQuit,
  onOpen,
}: {
  mode: NavigationMode;
  onMode(mode: NavigationMode): void;
  theme: Theme;
  onTheme(theme: Theme): void;
  onSettings(): void;
  onQuit(): void;
  onOpen(): void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const submenuItems = useRef<Record<Submenu, HTMLButtonElement | null>>({
    mode: null,
    theme: null,
  });
  const submenus = useRef<Record<Submenu, HTMLDivElement | null>>({
    mode: null,
    theme: null,
  });
  const [position, setPosition] = useState({ left: 16, top: 48 });
  const [open, setOpen] = useState(false);
  const [showSubmenu, setShowSubmenu] = useState<Submenu | null>(null);

  function close() {
    menu.current?.hidePopover();
    trigger.current?.focus();
  }
  function enterSubmenu(value: Submenu) {
    setShowSubmenu(value);
    requestAnimationFrame(() => {
      const submenu = submenus.current[value];
      if (menu.current?.matches(":popover-open") && !submenu?.hidden)
        submenu?.querySelector<HTMLButtonElement>("button")?.focus();
    });
  }
  function keydown(e: KeyboardEvent<HTMLDivElement>) {
    const submenu = showSubmenu ? submenus.current[showSubmenu] : null;
    const inSubmenu = submenu?.contains(e.target as Node);
    const container = inSubmenu ? submenu : menu.current;
    const items = Array.from(
      container?.querySelectorAll<HTMLButtonElement>(
        inSubmenu ? '[role="menuitemradio"]' : '[role="menuitem"]',
      ) ?? [],
    );
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const step = e.key === "ArrowDown" ? 1 : -1;
      items[(index + step + items.length) % items.length]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      (e.key === "Home" ? items[0] : items.at(-1))?.focus();
    } else if (e.key === "ArrowRight") {
      const value = (["mode", "theme"] as const).find(
        (value) => e.target === submenuItems.current[value],
      );
      if (!value) return;
      enterSubmenu(value);
    } else if ((e.key === "ArrowLeft" || e.key === "Escape") && showSubmenu) {
      setShowSubmenu(null);
      submenuItems.current[showSubmenu]?.focus();
    } else if (e.key === "Escape" || e.key === "Tab") {
      close();
      if (e.key === "Tab") return;
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  return (
    <>
      <IconButton
        ref={trigger}
        className="os-menu-trigger"
        aria-label={uiText("ONO menu")}
        title={uiText("Open ONO menu")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="os-menu"
        popoverTarget="os-menu"
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          menu.current?.showPopover();
        }}
      >
        <span
          className="os-menu-mark"
          style={{ maskImage: `url("${mark}")` }}
          aria-hidden="true"
        />
      </IconButton>
      {open &&
        createPortal(
          // A guest webview consumes clicks before the document's popover
          // dismissal handler sees them. Cover guests while this menu is open.
          <div
            className="os-menu-dismiss"
            aria-hidden="true"
            onPointerDown={(e) => {
              e.preventDefault();
              close();
            }}
          />,
          document.body,
        )}
      <div
        ref={menu}
        id="os-menu"
        data-os-menu
        className="os-menu"
        style={position}
        popover="auto"
        role="menu"
        aria-label="ONO"
        onKeyDown={keydown}
        onToggle={(e) => {
          const isOpen = e.newState === "open";
          setOpen(isOpen);
          setShowSubmenu(null);
          if (isOpen) {
            const rect = trigger.current!.getBoundingClientRect();
            setPosition({
              left: Math.max(8, Math.min(rect.left, innerWidth - 200)),
              top: rect.bottom + 6,
            });
            onOpen();
            menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
          }
        }}
      >
        <button
          role="menuitem"
          tabIndex={-1}
          onPointerEnter={() => setShowSubmenu(null)}
          onFocus={() => setShowSubmenu(null)}
          onClick={() => {
            close();
            onSettings();
          }}
        >
          <span>{uiText("Settings")}</span>
          <kbd aria-hidden="true">⌘,</kbd>
        </button>
        <button
          role="menuitem"
          tabIndex={-1}
          onPointerEnter={() => setShowSubmenu(null)}
          onFocus={() => setShowSubmenu(null)}
          onClick={() => {
            close();
            window.dispatchEvent(new Event("ono:downloads"));
          }}
        >
          <span>{uiText("Downloads")}</span>
          <kbd aria-hidden="true">⌘⇧J</kbd>
        </button>
        <button
          role="menuitem"
          tabIndex={-1}
          onPointerEnter={() => setShowSubmenu(null)}
          onFocus={() => setShowSubmenu(null)}
          onClick={() => {
            close();
            useOS.getState().openSettings("updates");
            void useAppUpdates.getState().request({ action: "check" });
          }}
        >
          {uiText("Check for Updates…")}
        </button>
        <div
          className="os-mode-menu"
          onPointerEnter={() => setShowSubmenu("mode")}
        >
          <button
            ref={(element) => {
              submenuItems.current.mode = element;
            }}
            role="menuitem"
            tabIndex={-1}
            aria-haspopup="menu"
            aria-expanded={showSubmenu === "mode"}
            aria-controls="os-ui-modes"
            onFocus={() =>
              setShowSubmenu((value) => (value === "mode" ? value : null))
            }
            onClick={() => enterSubmenu("mode")}
          >
            <span>{uiText("UI mode")}</span>
            <Icon name="right" size={13} />
          </button>
          <div
            ref={(element) => {
              submenus.current.mode = element;
            }}
            id="os-ui-modes"
            className="os-submenu"
            role="menu"
            aria-label={uiText("UI mode")}
            hidden={showSubmenu !== "mode"}
          >
            {(
              [
                ["workspace", uiText("Tabs UI")],
                ["sidebar", uiText("Sidebar UI")],
                ["canvas", uiText("Canvas UI · Preview")],
                ["handsFree", uiText("Hands-free UI · Preview")],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                role="menuitemradio"
                aria-checked={mode === value}
                tabIndex={-1}
                onClick={() => {
                  close();
                  onMode(value);
                }}
              >
                <span className="os-mode-check" aria-hidden="true">
                  {mode === value && <Icon name="check" size={14} />}
                </span>
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
        <div
          className="os-mode-menu"
          onPointerEnter={() => setShowSubmenu("theme")}
        >
          <button
            ref={(element) => {
              submenuItems.current.theme = element;
            }}
            role="menuitem"
            tabIndex={-1}
            aria-haspopup="menu"
            aria-expanded={showSubmenu === "theme"}
            aria-controls="os-themes"
            onFocus={() =>
              setShowSubmenu((value) => (value === "theme" ? value : null))
            }
            onClick={() => enterSubmenu("theme")}
          >
            <span>{uiText("Theme")}</span>
            <Icon name="right" size={13} />
          </button>
          <div
            ref={(element) => {
              submenus.current.theme = element;
            }}
            id="os-themes"
            className="os-submenu"
            role="menu"
            aria-label={uiText("Theme")}
            hidden={showSubmenu !== "theme"}
          >
            {THEMES.map((value) => (
              <button
                key={value}
                role="menuitemradio"
                aria-checked={theme === value}
                tabIndex={-1}
                onClick={() => {
                  close();
                  onTheme(value);
                }}
              >
                <span className="os-mode-check" aria-hidden="true">
                  {theme === value && <Icon name="check" size={14} />}
                </span>
                <span>{themeLabel(value)}</span>
              </button>
            ))}
          </div>
        </div>
        <button
          role="menuitem"
          tabIndex={-1}
          onPointerEnter={() => setShowSubmenu(null)}
          onFocus={() => setShowSubmenu(null)}
          onClick={() => {
            close();
            useOS.getState().openWelcomeTour();
          }}
        >
          {uiText("Welcome tour")}
        </button>
        <hr />
        <button
          role="menuitem"
          tabIndex={-1}
          onPointerEnter={() => setShowSubmenu(null)}
          onFocus={() => setShowSubmenu(null)}
          onClick={() => {
            close();
            onQuit();
          }}
        >
          <span>{uiText("Quit ONO")}</span>
          <kbd aria-hidden="true">⌘Q</kbd>
        </button>
      </div>
    </>
  );
}
