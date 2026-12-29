import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { Point } from "../../../shared/canvas";
import {
  type Drawing,
  type DrawingTool,
  type Target,
  type Ink,
  type Box,
  inks,
  arrowEnds,
  drawingBounds,
  isBox,
  MAX_TEXT,
} from "../../../shared/canvas-drawings";
import { t } from "../../../shared/i18n";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import "../design/canvas-drawings.css";

export type Tool = DrawingTool | "select" | "pan";
export const tools = [
  ["select", "v", "cursor", "Select windows (V)"],
  ["pan", "h", "hand", "Pan canvas (H or Space)"],
  ["text", "t", "type", "Text (T)"],
  ["note", "n", "sticky", "Sticky note (N)"],
  ["rectangle", "r", "rectangle", "Rectangle (R)"],
  ["ellipse", "o", "ellipse", "Ellipse (O)"],
  ["arrow", "a", "arrow", "Arrow and connector (A)"],
  ["pen", "p", "pen", "Draw freehand (P)"],
] as const;
const names: Record<DrawingTool, string> = {
  text: "Text",
  note: "Sticky note",
  rectangle: "Rectangle",
  ellipse: "Ellipse",
  arrow: "Arrow",
  pen: "Freehand drawing",
};
const colors: Record<Ink, string> = {
  graphite: "Graphite",
  gold: "Yellow",
  green: "Green",
  blue: "Blue",
  rose: "Pink",
};
export const drawingHint = (tool: DrawingTool) =>
  ({
    text: t("Click to write"),
    note: t("Click to add a sticky note"),
    rectangle: t("Drag to draw · Hold Shift for a square"),
    ellipse: t("Drag to draw · Hold Shift for a circle"),
    arrow: t("Drag between objects to connect them"),
    pen: t("Drag to draw · Press V to select"),
  })[tool];
export function DrawingTools({
  tool,
  choose,
  history,
  undo,
  redo,
  layout,
}: {
  tool: Tool;
  choose: (tool: Tool) => void;
  history: (direction: "undo" | "redo") => void;
  undo: boolean;
  redo: boolean;
  layout: boolean;
}) {
  return (
    <>
      {tools.map(([key, shortcut, icon, label]) => (
        <IconButton
          key={key}
          title={t(label)}
          data-canvas-tool={key}
          aria-keyshortcuts={shortcut.toUpperCase()}
          aria-pressed={tool === key}
          onClick={() => choose(key)}
        >
          <Icon name={icon} size={19} />
        </IconButton>
      ))}
      <span className="canvas-divider" />
      <IconButton
        title={layout ? t("Undo layout") : t("Undo")}
        disabled={!undo}
        aria-keyshortcuts="Meta+z"
        onClick={() => history("undo")}
      >
        <Icon name="undo" size={18} />
      </IconButton>
      <IconButton
        title={t("Redo")}
        disabled={!redo}
        aria-keyshortcuts="Meta+Shift+z"
        onClick={() => history("redo")}
      >
        <Icon name="redo" size={18} />
      </IconButton>
    </>
  );
}
export function DrawingPalette({
  ink,
  choose,
}: {
  ink?: Ink;
  choose: (ink: Ink) => void;
}) {
  return (
    <div
      className="drawing-palette"
      role="group"
      aria-label={t("Drawing colour")}
    >
      {inks.map((i) => (
        <IconButton
          key={i}
          title={t(colors[i])}
          data-ink={i}
          aria-pressed={ink === i}
          onClick={() => choose(i)}
        >
          <span>{ink === i && <Icon name="check" size={13} />}</span>
        </IconButton>
      ))}
    </div>
  );
}

export type Handle = "move" | "resize" | "from" | "to";
type DrawingProps = {
  snap: boolean;
  item: Drawing;
  targets: Map<string, Target>;
  layer: number;
  selected: boolean;
  editing: boolean;
  zoom: number;
  begin: (e: ReactPointerEvent, action: Handle, id: string) => void;
  edit: (item: Box) => void;
  change: (item: Box) => void;
  finish: (cancel?: boolean) => void;
  select: (id: string) => void;
};
function pathData(points: Point[]) {
  const first = points[0];
  let d = "M" + first.x + " " + first.y;
  if (points.length === 1) return d + "l.01 0";
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i],
      b = points[i + 1];
    d += " Q" + a.x + " " + a.y + " " + (a.x + b.x) / 2 + " " + (a.y + b.y) / 2;
  }
  const last = points.at(-1)!;
  return d + " L" + last.x + " " + last.y;
}
export function CanvasDrawing({
  snap,
  item,
  targets,
  layer,
  selected,
  editing,
  zoom,
  begin,
  edit,
  change,
  finish,
  select,
}: DrawingProps) {
  const box = drawingBounds(item, targets);
  const endpoints =
    item.kind === "arrow" ? arrowEnds(item, targets) : undefined;
  const path = endpoints ?? (item.kind === "pen" ? item.points : null);
  const bounds = {
    zIndex: editing ? 1000 : layer,
    left: box.x,
    top: box.y,
    width: box.width,
    height: box.height,
  };
  const label = t(names[item.kind]);
  const handle = (action: Handle, p: Point) => (
    <span
      className="drawing-handle"
      data-handle={action}
      style={{ left: p.x - box.x, top: p.y - box.y }}
      onPointerDown={(e) => begin(e, action, item.id)}
    />
  );
  const d =
    path && pathData(path.map((p) => ({ x: p.x - box.x, y: p.y - box.y })));
  return (
    <div
      data-snap={snap || undefined}
      data-drawing={item.id}
      data-kind={item.kind}
      data-ink={item.ink}
      className="canvas-drawing"
      data-selected={selected || undefined}
      data-editing={editing || undefined}
      style={{ ...bounds, "--inverse-zoom": 1 / zoom } as CSSProperties}
      tabIndex={editing ? -1 : 0}
      role="group"
      aria-label={isBox(item) && item.text ? label + " · " + item.text : label}
      onFocus={(e) => {
        if (e.target === e.currentTarget) select(item.id);
      }}
      onPointerDown={(e) => {
        if (!editing) begin(e, "move", item.id);
      }}
      onDoubleClick={() => {
        if (isBox(item) && !editing) edit(item);
      }}
    >
      {isBox(item) ? (
        <div className="drawing-box">
          {editing ? (
            <textarea
              autoFocus
              maxLength={MAX_TEXT}
              aria-label={label}
              placeholder={t("Write here…")}
              value={item.text}
              onChange={(e) => {
                const field = e.currentTarget;
                const extra =
                  item.kind === "text" || item.kind === "note"
                    ? Math.max(0, field.scrollHeight - field.clientHeight)
                    : 0;
                change({
                  ...item,
                  text: field.value,
                  height: Math.min(20000, item.height + extra),
                });
              }}
              onBlur={() => finish()}
              onKeyDown={(e) => {
                if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.stopPropagation();
                  finish(true);
                  return;
                }
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
            />
          ) : (
            <span dir="auto">{item.text}</span>
          )}
        </div>
      ) : (
        d && (
          <svg className="drawing-stroke" aria-hidden="true">
            <path
              d={d}
              stroke="transparent"
              strokeWidth={Math.max(14 / zoom, 6)}
              className="drawing-hit"
            />
            <path
              d={d}
              stroke="currentColor"
              strokeWidth={item.kind === "pen" ? 4 : 3.5}
            />
            {endpoints && (
              <path
                d="M-15 -8 L0 0 L-15 8"
                strokeWidth={3.5}
                stroke="currentColor"
                transform={`translate(${endpoints[1].x - box.x} ${endpoints[1].y - box.y}) rotate(${(Math.atan2(endpoints[1].y - endpoints[0].y, endpoints[1].x - endpoints[0].x) * 180) / Math.PI})`}
              />
            )}
          </svg>
        )
      )}
      {selected &&
        !editing &&
        (endpoints ? (
          <>
            {handle("from", endpoints[0])}
            {handle("to", endpoints[1])}
          </>
        ) : (
          handle("resize", { x: box.x + box.width, y: box.y + box.height })
        ))}
    </div>
  );
}
