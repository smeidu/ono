import { t as uiText } from "../../../shared/i18n";
import { useRef } from "react";
import {
  clampSplitWidth,
  MIN_SPLIT_WIDTH,
  MAX_SPLIT_WIDTH,
} from "../../../shared/geometry";

/** Both edges remain available, including the last view in the strip. */
export function SplitResize({
  value,
  edge,
  resizeBy,
  onStart,
  title,
  onPreview,
  onCommit,
  onReset,
}: {
  value: number;
  edge: "left" | "right";
  resizeBy(delta: number): number;
  onStart(): void;
  title: string;
  onPreview(value: number | null): void;
  onCommit(value: number): void;
  onReset(): void;
}) {
  const drag = useRef<{
    x: number;
    next: number;
    resizeBy(delta: number): number;
  } | null>(null);
  return (
    <button
      className="split-resize"
      data-edge={edge}
      role="slider"
      aria-label={uiText("Width of {0}", title)}
      aria-valuemin={MIN_SPLIT_WIDTH * 100}
      aria-valuemax={MAX_SPLIT_WIDTH * 100}
      aria-valuenow={Math.round(value * 100)}
      aria-valuetext={uiText("{0}% preferred width", Math.round(value * 100))}
      title={uiText(
        "Drag to resize this view · Double-click to use project default",
      )}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        drag.current = { x: e.clientX, next: value, resizeBy };
        e.currentTarget.setPointerCapture(e.pointerId);
        onStart();
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        drag.current.next = clampSplitWidth(
          drag.current.resizeBy(e.clientX - drag.current.x),
        );
        onPreview(drag.current.next);
      }}
      onPointerUp={(e) => {
        if (!drag.current) return;
        onCommit(drag.current.next);
        drag.current = null;
        onPreview(null);
        e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
        onPreview(null);
      }}
      onPointerCancel={() => {
        drag.current = null;
        onPreview(null);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onReset();
      }}
      onKeyDown={(e) => {
        const next =
          e.key === "ArrowRight"
            ? value + 0.01
            : e.key === "ArrowLeft"
              ? value - 0.01
              : e.key === "Home"
                ? MIN_SPLIT_WIDTH
                : e.key === "End"
                  ? MAX_SPLIT_WIDTH
                  : null;
        if (next === null) return;
        e.preventDefault();
        e.stopPropagation();
        onCommit(clampSplitWidth(next));
      }}
    >
      <span />
    </button>
  );
}
