import type { Point, Rect } from "./canvas";

export const inks = ["graphite", "blue", "green", "rose", "gold"] as const;
export type Ink = (typeof inks)[number];
export type Anchor = Point & { anchor?: string };
type Base = { id: string; ink: Ink; z?: number };
export type Box = Base &
  Rect & {
    kind: "text" | "note" | "rectangle" | "ellipse";
    text: string;
  };
export type Arrow = Base & { kind: "arrow"; from: Anchor; to: Anchor };
export type Stroke = Base & { kind: "pen"; points: Point[] };
export type Drawing = Box | Arrow | Stroke;
export type DrawingTool = Drawing["kind"];
export type Target = Rect & { id: string; oval?: boolean };

export const MAX_DRAWINGS = 512;
export const MAX_TEXT = 2000;
export const MAX_POINTS = 1024;
const MAX_BOARD_POINTS = 32768;
const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[-\w]{1,80}$/.test(id);
function point(p: unknown): p is Point {
  return (
    !!p &&
    typeof p === "object" &&
    "x" in p &&
    "y" in p &&
    typeof p.x === "number" &&
    Math.abs(p.x) <= 1e6 &&
    typeof p.y === "number" &&
    Math.abs(p.y) <= 1e6
  );
}
function anchor(p: Anchor): Anchor | null {
  if (!point(p)) return null;
  if (p.anchor === undefined) return { x: p.x, y: p.y };
  return validId(p.anchor) ? { x: p.x, y: p.y, anchor: p.anchor } : null;
}
export function isBox(item: Drawing): item is Box {
  return item.kind !== "arrow" && item.kind !== "pen";
}

/** Rebuild only supported fields. Corrupt artwork must never invalidate a project. */
export function cleanDrawings(raw: unknown, windows: Set<string>): Drawing[] {
  if (!Array.isArray(raw)) return [];
  let budget = MAX_BOARD_POINTS;
  const ids = new Set(windows),
    targets = new Set(windows);
  const items: Drawing[] = [];
  for (const item of raw.slice(0, MAX_DRAWINGS) as Drawing[]) {
    if (
      !item ||
      !validId(item.id) ||
      ids.has(item.id) ||
      !inks.includes(item.ink)
    )
      continue;
    const { id, ink, kind } = item;
    if (item.kind === "arrow") {
      const from = anchor(item.from),
        to = anchor(item.to);
      if (!from || !to || (from.anchor && from.anchor === to.anchor)) continue;
      items.push({ id, ink, kind: "arrow", from, to });
    } else if (item.kind === "pen") {
      const { points } = item;
      if (
        !Array.isArray(points) ||
        !points.length ||
        points.length > Math.min(budget, MAX_POINTS) ||
        !points.every(point)
      )
        continue;
      budget -= points.length;
      items.push({
        id,
        ink,
        kind: "pen",
        points: points.map(({ x, y }) => ({ x, y })),
      });
    } else {
      if (
        !["note", "text", "rectangle", "ellipse"].includes(kind) ||
        !point(item) ||
        typeof item.text !== "string" ||
        item.text.length > MAX_TEXT ||
        ![item.width, item.height].every(
          (n) => Number.isFinite(n) && n >= 1 && n <= 20000,
        )
      )
        continue;
      items.push({
        id,
        ink,
        kind: item.kind,
        x: item.x,
        y: item.y,
        width: item.width,
        height: item.height,
        text: item.text,
      });
      targets.add(id);
    }
    if (item.z !== undefined && Number.isSafeInteger(item.z) && item.z >= 0)
      items[items.length - 1].z = item.z;
    ids.add(id);
  }
  return items.filter(
    (item) =>
      item.kind !== "arrow" ||
      [item.from, item.to].every((p) => !p.anchor || targets.has(p.anchor)),
  );
}

export function drawingTargets(
  windows: Target[],
  drawings: Drawing[],
  layers?: Map<string, number>,
) {
  return new Map(
    [
      ...windows,
      ...drawings
        .filter(isBox)
        .map((d) => ({ ...d, oval: d.kind === "ellipse" })),
    ]
      .sort((a, b) =>
        layers ? (layers.get(a.id) ?? 0) - (layers.get(b.id) ?? 0) : 0,
      )
      .map((t) => [t.id, t]),
  );
}
export function snapPoint(
  p: Point,
  targets: Map<string, Target>,
  exclude?: string,
): Anchor {
  let anchor: string | undefined;
  for (const t of targets.values()) {
    if (t.id === exclude) continue;
    const x = ((p.x - t.x) / t.width) * 2 - 1,
      y = ((p.y - t.y) / t.height) * 2 - 1;
    if (t.oval ? x * x + y * y <= 1 : Math.max(Math.abs(x), Math.abs(y)) <= 1)
      anchor = t.id;
  }
  return anchor ? { ...p, anchor } : p;
}

/** Resolve both endpoints from live frames so a drag never rewrites attached arrows. */
export function arrowEnds(
  arrow: Arrow,
  targets: Map<string, Target>,
): [Point, Point] {
  const a = targets.get(arrow.from.anchor ?? ""),
    b = targets.get(arrow.to.anchor ?? "");
  function center(t: Target | undefined, p: Point) {
    return t
      ? { x: t.x + t.width / 2, y: t.y + t.height / 2 }
      : { x: p.x, y: p.y };
  }
  const start = center(a, arrow.from),
    end = center(b, arrow.to);
  function edge(t: Target | undefined, p: Point, q: Point) {
    if (!t) return p;
    const dx = q.x - p.x,
      dy = q.y - p.y,
      x = (2 * Math.abs(dx)) / t.width,
      y = (2 * Math.abs(dy)) / t.height;
    const scale = (t.oval ? Math.hypot(x, y) : Math.max(x, y)) || 1;
    return { x: p.x + dx / scale, y: p.y + dy / scale };
  }
  return [edge(a, start, end), edge(b, end, start)];
}
export function drawingBounds(
  item: Drawing,
  targets: Map<string, Target>,
): Rect {
  if (isBox(item)) return item;
  const points = item.kind === "arrow" ? arrowEnds(item, targets) : item.points;
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  return {
    x,
    y,
    width: Math.max(1, Math.max(...xs) - x),
    height: Math.max(1, Math.max(...ys) - y),
  };
}

export function moveDrawing(
  item: Drawing,
  delta: Point,
  targets: Map<string, Target>,
  selected: Set<string>,
): Drawing {
  const move = (p: Point) => ({ x: p.x + delta.x, y: p.y + delta.y });
  if (item.kind === "pen") return { ...item, points: item.points.map(move) };
  if (item.kind === "arrow") {
    const [a, b] = arrowEnds(item, targets);
    const shift = (p: Anchor, end: Point) =>
      p.anchor && selected.has(p.anchor) ? p : move(end);
    return { ...item, from: shift(item.from, a), to: shift(item.to, b) };
  }
  return { ...item, ...move(item) };
}
export function resizeDrawing(item: Box | Stroke, delta: Point): Box | Stroke {
  if (item.kind === "pen") {
    const r = drawingBounds(item, new Map());
    const sx = Math.max(1, r.width + delta.x) / r.width,
      sy = Math.max(1, r.height + delta.y) / r.height;
    return {
      ...item,
      points: item.points.map((p) => ({
        x: r.x + (p.x - r.x) * sx,
        y: r.y + (p.y - r.y) * sy,
      })),
    };
  }
  const minimum = item.kind === "note" ? 96 : item.kind === "text" ? 48 : 16;
  return {
    ...item,
    width: Math.max(minimum, item.width + delta.x),
    height: Math.max(minimum, item.height + delta.y),
  };
}

/** Sample at screen resolution, thinning a long stroke instead of dropping its tail. */
export function appendPoint(points: Point[], p: Point, zoom: number) {
  const last = points.at(-1)!;
  if (Math.hypot(p.x - last.x, p.y - last.y) * zoom < 1.5) return points;
  if (points.length >= MAX_POINTS)
    points = points.filter((_, i) => i % 2 === 0);
  return [...points, p];
}
