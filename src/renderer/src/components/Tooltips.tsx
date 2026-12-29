import { useEffect } from "react";
import "../design/tooltips.css";

// Product timing: pause briefly before explaining an icon; allow crossing the
// small gap to the help tag without dismissing it under the pointer.
const SHOW_DELAY = 500;
const HIDE_DELAY = 150;
const TOOLTIP_ID = "ono-action-tooltip";

export function Tooltips() {
  useEffect(() => {
    const element = document.createElement("div");
    element.id = TOOLTIP_ID;
    element.className = "action-tooltip";
    element.role = "tooltip";
    element.popover = "manual";
    document.body.append(element);
    let anchor: HTMLElement | null = null;
    let trigger: "pointer" | "focus" = "pointer";
    let showTimer: ReturnType<typeof setTimeout> | undefined;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    let observer: MutationObserver | undefined;
    const cancelTimers = () => {
      clearTimeout(showTimer);
      clearTimeout(hideTimer);
    };
    const hide = () => {
      cancelTimers();
      observer?.disconnect();
      if (anchor) {
        const ids = (anchor.getAttribute("aria-describedby") ?? "")
          .split(/\s+/)
          .filter((id) => id && id !== TOOLTIP_ID);
        if (ids.length) anchor.setAttribute("aria-describedby", ids.join(" "));
        else anchor.removeAttribute("aria-describedby");
      }
      anchor = null;
      element.hidePopover();
    };
    const show = () => {
      if (
        !anchor?.isConnected ||
        !anchor.checkVisibility() ||
        anchor.closest("[inert]")
      ) {
        hide();
        return;
      }
      const text = anchor.dataset.tooltip;
      if (!text) return hide();
      // Keep help inside the active modal's accessible subtree when needed.
      (anchor.closest("dialog[open]") ?? document.body).append(element);
      element.textContent = text;
      element.showPopover();
      const rect = anchor.getBoundingClientRect();
      const bounds = element.getBoundingClientRect();
      const below = rect.bottom + 8;
      element.style.left = `${Math.max(8, Math.min(rect.left + (rect.width - bounds.width) / 2, innerWidth - bounds.width - 8))}px`;
      element.style.top = `${Math.max(8, below + bounds.height <= innerHeight - 8 ? below : rect.top - bounds.height - 8)}px`;
      const ids = new Set(
        (anchor.getAttribute("aria-describedby") ?? "")
          .split(/\s+/)
          .filter(Boolean),
      );
      ids.add(TOOLTIP_ID);
      anchor.setAttribute("aria-describedby", [...ids].join(" "));
      observer = new MutationObserver((records) => {
        if (
          !anchor?.isConnected ||
          records.some((record) => record.type === "attributes")
        )
          hide();
      });
      observer.observe(anchor, {
        attributes: true,
        attributeFilter: ["data-tooltip", "hidden", "aria-expanded"],
      });
      observer.observe(document.body, { childList: true, subtree: true });
    };
    const enter = (event: Event) => {
      if (
        event instanceof PointerEvent &&
        (event.pointerType === "touch" || event.buttons)
      )
        return;
      const target = event.target instanceof Element ? event.target : null;
      if (target && element.contains(target)) {
        clearTimeout(hideTimer);
        return;
      }
      const next = target?.closest<HTMLElement>("[data-tooltip]") ?? null;
      if (!next) {
        if (trigger === "focus" && event instanceof PointerEvent) return;
        clearTimeout(hideTimer);
        hideTimer = setTimeout(hide, HIDE_DELAY);
        return;
      }
      if (next === anchor) {
        if (event.type === "focusin") trigger = "focus";
        clearTimeout(hideTimer);
        return;
      }
      hide();
      if (
        next.closest("[inert]") ||
        (next.hasAttribute("aria-haspopup") &&
          next.getAttribute("aria-expanded") === "true")
      )
        return;
      anchor = next;
      trigger = event.type === "focusin" ? "focus" : "pointer";
      showTimer = setTimeout(show, SHOW_DELAY);
    };
    const leave = (event: Event) => {
      if (trigger === "focus" && event.type === "pointerout") return;
      const related = (event as PointerEvent | FocusEvent).relatedTarget;
      if (
        related instanceof Node &&
        (anchor?.contains(related) || element.contains(related))
      )
        return;
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hide, HIDE_DELAY);
    };
    // Capture handles disabled controls too. This stays in the shell document:
    // no page scripts, webview lifecycle changes, or navigation state updates.
    document.addEventListener("pointerover", enter, true);
    document.addEventListener("pointerout", leave, true);
    document.addEventListener("focusin", enter, true);
    document.addEventListener("focusout", leave, true);
    for (const event of ["pointerdown", "keydown", "scroll", "dragstart"])
      document.addEventListener(event, hide, true);
    window.addEventListener("blur", hide);
    window.addEventListener("resize", hide);
    return () => {
      hide();
      document.removeEventListener("pointerover", enter, true);
      document.removeEventListener("pointerout", leave, true);
      document.removeEventListener("focusin", enter, true);
      document.removeEventListener("focusout", leave, true);
      for (const event of ["pointerdown", "keydown", "scroll", "dragstart"])
        document.removeEventListener(event, hide, true);
      window.removeEventListener("blur", hide);
      window.removeEventListener("resize", hide);
      element.remove();
    };
  }, []);
  return null;
}
