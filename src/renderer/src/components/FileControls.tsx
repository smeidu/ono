import {
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type RefObject,
} from "react";
import { t as uiText } from "../../../shared/i18n";
import { Icon } from "./Icon";

export type Entry = {
  name: string;
  path: string;
  identity?: string;
  kind: string;
  size: number;
  modified: string;
  created: string;
};
export type FileMenuTarget = {
  entry: Entry;
  source: HTMLButtonElement;
  x: number;
  y: number;
};
export type FileCommand = "open" | "rename" | "reveal" | "trash";

export function FolderPath({
  path,
  open,
}: {
  path: string;
  open(levelsUp: number): void;
}) {
  const ref = useRef<HTMLElement>(null);
  const parents = useRef<HTMLDivElement>(null);
  const id = useId();
  const [limit, setLimit] = useState(4);
  const parts = path.split("/").filter(Boolean);
  const hidden = Math.max(0, parts.length - limit);
  useLayoutEffect(() => {
    const nav = ref.current!;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      setLimit(Math.max(1, Math.min(4, Math.floor(width / 90))));
      parents.current?.hidePopover();
    });
    observer.observe(nav);
    return () => observer.disconnect();
  }, []);
  const crumb = (part: string, index: number) => (
    <button
      key={index}
      type="button"
      title={uiText("Show {0} in Finder", part)}
      onClick={() => {
        parents.current?.hidePopover();
        open(parts.length - 1 - index);
      }}
    >
      {part}
    </button>
  );
  return (
    <nav
      ref={ref}
      className="file-breadcrumbs finder-path"
      aria-label={uiText("Folder path")}
      title={path}
    >
      {hidden > 0 && (
        <>
          <button
            popoverTarget={id}
            aria-label={uiText("Parent folders")}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              const el = parents.current!;
              el.style.left =
                Math.max(8, Math.min(rect.left, innerWidth - 248)) + "px";
              el.style.top = rect.bottom + 5 + "px";
            }}
          >
            …
          </button>
          <div
            ref={parents}
            id={id}
            popover="auto"
            data-os-menu=""
            className="window-menu finder-parents"
          >
            {parts.slice(0, hidden).map(crumb)}
          </div>
        </>
      )}
      {parts.slice(hidden).map((part, i) => (
        <span key={hidden + i}>
          <span aria-hidden="true">/</span>
          {crumb(part, hidden + i)}
        </span>
      ))}
    </nav>
  );
}

// Native macOS contextmenu can arrive on pointerdown. A manual popover
// survives that click's pointerup and still closes on the next outside press.
export function useFileMenuDismiss(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  close: () => void,
) {
  useEffect(() => {
    if (!active) return;
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [active, close, ref]);
}

export function FileEntryMenu({
  target,
  close,
  run,
}: {
  target: FileMenuTarget;
  close(): void;
  run(command: FileCommand): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFileMenuDismiss(ref, true, close);
  useLayoutEffect(() => {
    const el = ref.current!;
    if (!el.matches(":popover-open")) el.showPopover();
    const rect = el.getBoundingClientRect();
    el.style.left =
      Math.max(8, Math.min(target.x, innerWidth - rect.width - 8)) + "px";
    el.style.top =
      Math.max(8, Math.min(target.y, innerHeight - rect.height - 8)) + "px";
    el.querySelector("button")?.focus({ preventScroll: true });
  }, [target]);
  const choose = (command: FileCommand) => {
    close();
    target.source.focus({ preventScroll: true });
    run(command);
  };
  return (
    <div
      ref={ref}
      popover="manual"
      onToggle={(event) => {
        if (event.newState === "closed") close();
      }}
      className="window-menu file-entry-menu"
      data-os-menu=""
      role="menu"
      aria-label={target.entry.name}
      onKeyDown={(event) => {
        if (event.key === "Escape" || event.key === "Tab") {
          if (event.key === "Escape") event.preventDefault();
          close();
          target.source.focus({ preventScroll: true });
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
          return;
        event.preventDefault();
        event.stopPropagation();
        const buttons = [...event.currentTarget.querySelectorAll("button")];
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : (at + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
                buttons.length;
        buttons[next]?.focus();
      }}
    >
      <button role="menuitem" onClick={() => choose("open")}>
        <Icon
          name={target.entry.kind === "directory" ? "files" : "file"}
          size={16}
        />
        {target.entry.kind === "directory"
          ? uiText("Open")
          : uiText("Open in ONO")}
      </button>
      <button role="menuitem" onClick={() => choose("reveal")}>
        <Icon name="finder" size={16} />
        {uiText("Show in Finder")}
      </button>
      <button role="menuitem" onClick={() => choose("rename")}>
        <Icon name="edit" size={16} />
        {uiText("Rename…")}
      </button>
      <hr />
      <button role="menuitem" onClick={() => choose("trash")}>
        <Icon name="trash" size={16} />
        {uiText("Move to Trash")}
      </button>
    </div>
  );
}
