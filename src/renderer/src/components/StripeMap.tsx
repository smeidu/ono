import { t as uiText } from "../../../shared/i18n";
import { useEffect, useRef, useState } from "react";
import type { Workspace } from "../../../shared/contracts";
import { stripeMap } from "../../../shared/stripe";
import { useOS } from "../os/store";
import { Icon } from "./Icon";
import "../design/stripe-map.css";

export function StripeMap({
  workspace,
  width,
  enabled,
  revision,
}: {
  workspace: Workspace;
  width: number;
  enabled: boolean;
  revision: number;
}) {
  const [visible, setVisible] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const prior = useRef("");
  const selected = workspace.windows[workspace.focusIndex];
  const stamp = JSON.stringify([
    workspace.id,
    enabled,
    revision,
    workspace.focusIndex,
    workspace.splitWidth,
    workspace.windows.map((w) => [w.id, w.preferredWidth]),
  ]);
  useEffect(() => {
    if (!enabled || workspace.windows.length < 2) {
      setVisible(false);
      prior.current = "";
      return;
    }
    if (prior.current !== stamp) {
      prior.current = stamp;
      setVisible(true);
    }
    if (hovered || focused) return;
    const timer = setTimeout(() => setVisible(false), 3000);
    return () => clearTimeout(timer);
  }, [stamp, enabled, hovered, focused, workspace.windows.length]);
  const map = stripeMap(workspace, width);
  return (
    <nav
      className="stripe-map"
      aria-label={uiText("Project stripe navigator")}
      hidden={!enabled || !visible || !selected}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node))
          setFocused(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setVisible(false);
        }
      }}
    >
      <div className="stripe-map-caption">
        <span>
          {workspace.focusIndex + 1} / {workspace.windows.length}
          {" " + uiText("windows")}
        </span>
        <strong>{selected?.title}</strong>
        <button
          title={uiText("Dismiss stripe map")}
          aria-label={uiText("Dismiss stripe map")}
          onClick={() => setVisible(false)}
        >
          <Icon name="close" size={13} />
        </button>
      </div>
      <div className="stripe-map-controls">
        <button
          title={uiText("Previous window (⌘⌥←)")}
          aria-label={uiText("Previous stripe window")}
          onClick={() => useOS.getState().step(-1)}
        >
          <Icon name="left" size={16} />
        </button>
        <button
          className="stripe-map-diagram"
          title={uiText("Open Overview (⌘⌥1)")}
          aria-label={uiText(
            "Show all {0} windows in Overview",
            workspace.windows.length,
          )}
          onClick={() => useOS.getState().overview()}
        >
          <svg
            viewBox="0 0 1000 44"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {map.tiles.map((t) => (
              <rect
                key={t.id}
                x={t.x * 1000}
                y="8"
                width={Math.max(1, t.width * 1000 - 2)}
                height="28"
                rx="3"
                className={t.selected ? "selected" : ""}
              />
            ))}
            <rect
              className="stripe-map-viewport"
              x={map.viewport.x * 1000}
              y="2"
              width={map.viewport.width * 1000}
              height="40"
              rx="4"
            />
          </svg>
        </button>
        <button
          title={uiText("Next window (⌘⌥→)")}
          aria-label={uiText("Next stripe window")}
          onClick={() => useOS.getState().step(1)}
        >
          <Icon name="right" size={16} />
        </button>
      </div>
    </nav>
  );
}
