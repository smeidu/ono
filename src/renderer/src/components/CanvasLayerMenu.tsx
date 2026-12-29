import { useLayoutEffect, useRef } from "react";
import { t } from "../../../shared/i18n";
import type { Point } from "../../../shared/canvas";
import type { LayerAction } from "../../../shared/canvas-layout";
import { Icon } from "./Icon";
import "../design/window-menu.css";

export function CanvasLayerMenu({
  point,
  close,
  arrange,
  canArrange,
  edit,
  duplicate,
  remove,
  open,
}: {
  point: Point;
  close: () => void;
  arrange: (action: LayerAction) => void;
  canArrange: (action: LayerAction) => boolean;
  edit?: () => void;
  duplicate?: () => void;
  remove?: () => void;
  open?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current!;
    menu.showPopover();
    const rect = menu.getBoundingClientRect();
    menu.style.left =
      Math.max(8, Math.min(point.x, innerWidth - rect.width - 8)) + "px";
    menu.style.top =
      Math.max(8, Math.min(point.y, innerHeight - rect.height - 8)) + "px";
    menu
      .querySelector<HTMLButtonElement>("button:enabled")
      ?.focus({ preventScroll: true });
    const dismiss = () => menu.hidePopover();
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [point]);
  function command(
    label: string,
    action: () => void,
    icon: string,
    disabled = false,
  ) {
    return (
      <button
        key={label}
        role="menuitem"
        disabled={disabled}
        onClick={() => {
          close();
          action();
        }}
      >
        {label}
        <Icon name={icon} size={15} />
      </button>
    );
  }
  return (
    <>
      <div
        className="tab-context-dismiss"
        aria-hidden
        onPointerDown={(e) => {
          e.preventDefault();
          close();
        }}
        onContextMenu={(e) => e.preventDefault()}
      />
      <div
        ref={ref}
        popover="manual"
        className="window-menu tab-context-menu canvas-layer-menu"
        role="menu"
        aria-label={t("Layer order")}
        onToggle={(e) => {
          if (e.newState === "closed") close();
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" || e.key === "Tab") {
            e.preventDefault();
            close();
            return;
          }
          if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
          e.preventDefault();
          const options = [
            ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
              "button:enabled",
            ),
          ];
          const i = options.indexOf(
            document.activeElement as HTMLButtonElement,
          );
          const next =
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? options.length - 1
                : (i + (e.key === "ArrowUp" ? -1 : 1) + options.length) %
                  options.length;
          options[next]?.focus();
        }}
      >
        {open && command(t("Open"), open, "expand")}
        {edit && command(t("Edit text"), edit, "edit")}
        {duplicate && command(t("Duplicate"), duplicate, "copy")}
        {(edit || duplicate || open) && <hr />}
        {(
          [
            ["front", t("Bring to front")],
            ["forward", t("Bring forward")],
            ["backward", t("Send backward")],
            ["back", t("Send to back")],
          ] as const
        ).map(([key, title]) =>
          command(title, () => arrange(key), "layers", !canArrange(key)),
        )}
        {remove && (
          <>
            <hr />
            {command(t("Delete drawings"), remove, "trash")}
          </>
        )}
      </div>
    </>
  );
}
