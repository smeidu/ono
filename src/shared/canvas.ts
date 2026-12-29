import type { Workspace } from "./contracts";
import { cleanDrawings, type Drawing } from "./canvas-drawings";

export type Point = { x: number; y: number };
export type Rect = Point & { width: number; height: number };
export type CanvasCamera = { originX: number; originY: number; zoom: number };
export type CanvasPlacement = Rect & {
  z: number;
  revision: number;
  userPositioned: boolean;
};
export type CanvasRelationship = {
  id: string;
  from: string;
  to: string;
  kind: "source-for" | "alternative-to" | "compared-with" | "summarizes";
  label?: string;
};
export type CanvasState = {
  version: 1;
  nextSequence: number;
  camera: CanvasCamera;
  placements: Record<string, CanvasPlacement>;
  relationships: CanvasRelationship[];
  drawings?: Drawing[];
};
export const DEFAULT_CAMERA: CanvasCamera = {
  originX: -40,
  originY: -110,
  zoom: 0.65,
};
export const MIN_ZOOM = 0.15,
  MAX_ZOOM = 2;
const finite = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n);
const coordinate = (n: unknown): n is number =>
  finite(n) && Math.abs(n) <= 1_000_000;
const integer = (n: unknown): n is number =>
  Number.isSafeInteger(n) && (n as number) >= 0;
export function validCamera(c: any): c is CanvasCamera {
  return (
    !!c &&
    coordinate(c.originX) &&
    coordinate(c.originY) &&
    finite(c.zoom) &&
    c.zoom >= MIN_ZOOM &&
    c.zoom <= MAX_ZOOM
  );
}
export function validPlacement(p: any): p is CanvasPlacement {
  return (
    !!p &&
    coordinate(p.x) &&
    coordinate(p.y) &&
    finite(p.width) &&
    p.width >= 320 &&
    p.width <= 2400 &&
    finite(p.height) &&
    p.height >= 220 &&
    p.height <= 2000 &&
    integer(p.z) &&
    integer(p.revision) &&
    typeof p.userPositioned === "boolean"
  );
}
export function worldToViewport(p: Point, c: CanvasCamera): Point {
  return { x: (p.x - c.originX) * c.zoom, y: (p.y - c.originY) * c.zoom };
}
export function viewportToWorld(p: Point, c: CanvasCamera): Point {
  return { x: c.originX + p.x / c.zoom, y: c.originY + p.y / c.zoom };
}
export function panBy(c: CanvasCamera, d: Point): CanvasCamera {
  const next = {
    ...c,
    originX: c.originX - d.x / c.zoom,
    originY: c.originY - d.y / c.zoom,
  };
  return validCamera(next) ? next : c;
}
export function zoomAt(c: CanvasCamera, p: Point, zoom: number): CanvasCamera {
  if (!finite(zoom) || !finite(p.x) || !finite(p.y)) return c;
  const anchor = viewportToWorld(p, c),
    z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
  const next = {
    originX: anchor.x - p.x / z,
    originY: anchor.y - p.y / z,
    zoom: z,
  };
  return validCamera(next) ? next : c;
}
export function unionBounds(rects: Rect[], padding = 0): Rect {
  if (!rects.length)
    return {
      x: -padding,
      y: -padding,
      width: 1000 + padding * 2,
      height: 700 + padding * 2,
    };
  const x = Math.min(...rects.map((r) => r.x)) - padding,
    y = Math.min(...rects.map((r) => r.y)) - padding;
  return {
    x,
    y,
    width: Math.max(...rects.map((r) => r.x + r.width)) - x + padding,
    height: Math.max(...rects.map((r) => r.y + r.height)) - y + padding,
  };
}
export function fitBounds(
  rects: Rect[],
  viewport: Pick<Rect, "width" | "height">,
  padding = 64,
): CanvasCamera {
  if (!rects.length || viewport.width <= 0 || viewport.height <= 0)
    return { ...DEFAULT_CAMERA };
  const b = unionBounds(rects),
    zoom = Math.max(
      MIN_ZOOM,
      Math.min(
        1,
        (viewport.width - padding * 2) / Math.max(1, b.width),
        (viewport.height - padding * 2) / Math.max(1, b.height),
      ),
    );
  return {
    originX: b.x + b.width / 2 - viewport.width / zoom / 2,
    originY: b.y + b.height / 2 - viewport.height / zoom / 2,
    zoom,
  };
}
export function centerOn(
  c: CanvasCamera,
  p: Point,
  viewport: Pick<Rect, "width" | "height">,
): CanvasCamera {
  return {
    ...c,
    originX: p.x - viewport.width / c.zoom / 2,
    originY: p.y - viewport.height / c.zoom / 2,
  };
}
export function connectionEnds(a: Rect, b: Rect): [Point, Point] {
  const ac = { x: a.x + a.width / 2, y: a.y + a.height / 2 },
    bc = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const dx = bc.x - ac.x,
    dy = bc.y - ac.y;
  if (!dx && !dy) return [ac, bc];
  const edge = (r: Rect, c: Point, sign: number) => {
    const t = Math.min(
      dx ? r.width / 2 / Math.abs(dx) : Infinity,
      dy ? r.height / 2 / Math.abs(dy) : Infinity,
    );
    return { x: c.x + sign * dx * t, y: c.y + sign * dy * t };
  };
  return [edge(a, ac, 1), edge(b, bc, -1)];
}
export function nextPlacement(
  existing: CanvasPlacement[],
  source?: CanvasPlacement,
): CanvasPlacement {
  const base = source
    ? { x: source.x + source.width + 64, y: source.y }
    : { x: 0, y: 0 };
  const size = { width: 720, height: 500 };
  const occupied = (r: Rect) =>
    existing.some(
      (e) =>
        r.x < e.x + e.width + 32 &&
        r.x + r.width + 32 > e.x &&
        r.y < e.y + e.height + 32 &&
        r.y + r.height + 32 > e.y,
    );
  for (let i = 0; i < 24; i++) {
    const r = {
      ...size,
      x: base.x + (i % 3) * 784,
      y: base.y + Math.floor(i / 3) * 564,
    };
    if (!occupied(r))
      return { ...r, z: existing.length, revision: 0, userPositioned: false };
  }
  return {
    ...size,
    x: unionBounds(existing).x,
    y: Math.max(...existing.map((p) => p.y + p.height), 0) + 64,
    z: existing.length,
    revision: 0,
    userPositioned: false,
  };
}

/** Canvas corruption repairs optional layout only. Never rejects the underlying tabs. */
export function normalizeCanvas(
  workspace: Workspace,
  initialize = false,
): Workspace {
  if (!workspace.canvas && !initialize) return workspace;
  const raw = workspace.canvas as CanvasState | undefined;
  const compatible = raw?.version === 1;
  const ids = new Set(workspace.windows.map((w) => w.id));
  let nextSequence =
    compatible && integer(raw.nextSequence) ? raw.nextSequence : 0;
  const used = new Set<number>();
  for (const w of workspace.windows)
    if (integer(w.createdSequence))
      nextSequence = Math.max(nextSequence, w.createdSequence + 1);
  const windows = workspace.windows.map((w) => {
    if (integer(w.createdSequence) && !used.has(w.createdSequence)) {
      used.add(w.createdSequence);
      return w;
    }
    const createdSequence = nextSequence++;
    used.add(createdSequence);
    return { ...w, createdSequence };
  });
  const placements: CanvasState["placements"] = Object.create(null);
  for (const w of [...windows].sort(
    (a, b) => a.createdSequence! - b.createdSequence!,
  )) {
    const candidate = compatible ? raw.placements?.[w.id] : undefined;
    const p = validPlacement(candidate)
      ? candidate
      : nextPlacement(Object.values(placements));
    placements[w.id] = {
      x: p.x,
      y: p.y,
      width: p.width,
      height: p.height,
      z: p.z,
      revision: p.revision,
      userPositioned: p.userPositioned,
    };
  }
  const relationships =
    compatible && Array.isArray(raw.relationships)
      ? raw.relationships
          .slice(0, 1024)
          .filter(
            (r, i, all) =>
              r &&
              typeof r.id === "string" &&
              /^[-\w]{1,80}$/.test(r.id) &&
              all.findIndex((a) => a?.id === r.id) === i &&
              ids.has(r.from) &&
              ids.has(r.to) &&
              r.from !== r.to &&
              [
                "source-for",
                "alternative-to",
                "compared-with",
                "summarizes",
              ].includes(r.kind),
          )
          .map((r) => ({
            id: r.id,
            from: r.from,
            to: r.to,
            kind: r.kind,
            ...(typeof r.label === "string"
              ? { label: r.label.slice(0, 120) }
              : {}),
          }))
      : [];
  const c = compatible && validCamera(raw.camera) ? raw.camera : DEFAULT_CAMERA;
  const drawings = compatible ? cleanDrawings(raw.drawings, ids) : [];
  const canvas: CanvasState = {
    version: 1,
    nextSequence,
    camera: { originX: c.originX, originY: c.originY, zoom: c.zoom },
    placements,
    relationships,
    ...(drawings.length ? { drawings } : {}),
  };
  if (
    windows.every((w, i) => w === workspace.windows[i]) &&
    JSON.stringify(canvas) === JSON.stringify(raw)
  )
    return workspace;
  return { ...workspace, windows, canvas };
}

/** Browser presentation is always 1:1 and never overlaps the operator safe area. */
export function canvasScreenLayout(
  width: number,
  height: number,
  operator: boolean,
) {
  const dockWidth =
    operator && width >= 1000 ? Math.min(420, Math.round(width * 0.32)) : 0;
  const dockHeight =
    operator && !dockWidth ? Math.min(300, Math.round(height * 0.4)) : 0;
  const viewport = {
    x: 0,
    y: 0,
    width: Math.max(320, width - dockWidth),
    height: Math.max(220, height - dockHeight),
  };
  return {
    viewport,
    live: {
      x: 16,
      y: 16,
      width: viewport.width - 32,
      height: Math.max(180, viewport.height - 32),
    },
    operator: {
      x: dockWidth ? width - dockWidth + 8 : 16,
      y: dockWidth ? 16 : height - dockHeight + 8,
      width: dockWidth ? dockWidth - 24 : width - 32,
      height: dockWidth ? height - 32 : dockHeight - 24,
    },
  };
}
