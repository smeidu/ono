import { useEffect, useEffectEvent, useRef, useState } from "react";
import { t as uiText } from "../../../shared/i18n";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";

const lifetime = 5000;

// Each delivery mounts a new notice, even when the message text is identical.
export function Notice({
  message,
  persistent,
  onDismiss,
}: {
  message: string;
  persistent: boolean;
  onDismiss(): void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const remaining = useRef(lifetime);
  const expire = useEffectEvent(onDismiss);
  useEffect(() => {
    if (paused || persistent) return;
    const start = performance.now();
    const timer = window.setTimeout(() => expire(), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current -= performance.now() - start;
    };
  }, [paused, persistent]);

  return (
    <div
      className="notice"
      role="status"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      {message}
      <IconButton
        className="notice-dismiss"
        aria-label={uiText("Dismiss")}
        title={uiText("Dismiss notification")}
        onClick={onDismiss}
      >
        {!persistent && (
          <svg
            className="notice-countdown"
            viewBox="0 0 28 28"
            aria-hidden="true"
          >
            <circle
              cx="14"
              cy="14"
              r="12"
              pathLength="100"
              style={{
                animationDuration: lifetime + "ms",
                animationPlayState: paused ? "paused" : "running",
              }}
            />
          </svg>
        )}
        <Icon name="close" size={14} />
      </IconButton>
    </div>
  );
}
