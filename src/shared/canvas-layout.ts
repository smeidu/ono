import type { Drawing } from "./canvas-drawings";
import type { BrowserWindowState } from "./contracts";
import {
  unionBounds,
  validPlacement,
  type CanvasPlacement,
  type Point,
  type Rect,
} from "./canvas";

export function canvasGroupKey(item: Pick<BrowserWindowState, "kind" | "url">) {
  if (item.kind === "web") {
    try {
      const u = new URL(item.url);
      if (["https:", "http:"].includes(u.protocol))
        return "web:" + u.host.toLowerCase().replace(/^www\./, "");
    } catch {}
  }
  return "kind:" + item.kind;
}
export function relatedCanvasWindows(items: BrowserWindowState[], id: string) {
  const selected = items.find((item) => item.id === id);
  return selected
    ? items
        .filter((item) => canvasGroupKey(item) === canvasGroupKey(selected))
        .map((item) => item.id)
    : [];
}
export function intersects(a: Rect, b: Rect) {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

/** Preserve window sizes and identity; only make a proposed layout. */
export function gatherCanvas(
  ids: string[],
  placements: Record<string, CanvasPlacement>,
  anchor: Point,
  avoidOthers = true,
) {
  const items = [...new Set(ids)].filter((id) => placements[id]);
  const columns = Math.max(1, Math.ceil(Math.sqrt(items.length)));
  const next: Record<string, CanvasPlacement> = {};
  let y = anchor.y;
  for (let start = 0; start < items.length; start += columns) {
    const row = items.slice(start, start + columns);
    let x = anchor.x;
    for (const id of row) {
      const p = placements[id];
      next[id] = { ...p, x, y, userPositioned: true };
      x += p.width + 48;
    }
    y += Math.max(...row.map((id) => placements[id].height)) + 48;
  }
  if (!items.length) return next;
  const others = Object.entries(placements)
    .filter(([id]) => !items.includes(id))
    .map(([, p]) => p);
  const box = unionBounds(Object.values(next));
  if (avoidOthers && others.some((p) => intersects(box, p))) {
    const right = Math.max(...others.map((p) => p.x + p.width)) + 96;
    for (const p of Object.values(next)) p.x += right - box.x;
  }
  return Object.values(next).every(validPlacement) ? next : {};
}

export function organizeCanvas(
  items: BrowserWindowState[],
  placements: Record<string, CanvasPlacement>,
) {
  const groups = new Map<string, string[]>();
  for (const item of items) {
    const key = canvasGroupKey(item);
    groups.set(key, [...(groups.get(key) ?? []), item.id]);
  }
  const clusters = [...groups.values()];
  const columns = Math.max(1, Math.ceil(Math.sqrt(clusters.length)));
  const result: Record<string, CanvasPlacement> = {};
  let y = 0;
  for (let start = 0; start < clusters.length; start += columns) {
    let x = 0,
      rowHeight = 0;
    for (const ids of clusters.slice(start, start + columns)) {
      const cluster = gatherCanvas(ids, placements, { x, y }, false);
      const bounds = unionBounds(Object.values(cluster), 0);
      Object.assign(result, cluster);
      x += bounds.width + 128;
      rowHeight = Math.max(rowHeight, bounds.height);
    }
    y += rowHeight + 128;
  }
  return result;
}

// Legacy drawings and new ink start above the windows in creation order.
export function canvasLayers(
  windows: { id: string; z: number }[],
  drawings: Drawing[],
) {
  return new Map(
    [...windows, ...drawings]
      .sort((a, b) => (a.z ?? Infinity) - (b.z ?? Infinity))
      .map((item, i) => [item.id, i + 1]),
  );
}
export type LayerAction = "front" | "forward" | "backward" | "back";
export function reorderLayers(
  layers: Map<string, number>,
  selection: string[],
  action: LayerAction,
) {
  const selected = new Set(selection);
  const order = [...layers.keys()];
  const up = action === "forward" || action === "front";
  if (!up) order.reverse();
  if (action === "front" || action === "back") {
    order.sort((a, b) => Number(selected.has(a)) - Number(selected.has(b)));
  } else {
    // Walk from the leading edge so each selected group crosses one neighbour.
    for (let i = order.length - 2; i >= 0; i--)
      if (selected.has(order[i]) && !selected.has(order[i + 1]))
        [order[i], order[i + 1]] = [order[i + 1], order[i]];
  }
  if (!up) order.reverse();
  if (order.every((id, i) => layers.get(id) === i + 1)) return null;
  return new Map(order.map((id, i) => [id, i + 1]));
}
