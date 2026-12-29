import { t as uiText, locale } from "../../../shared/i18n";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import type { BrowserWindowState, Workspace } from "../../../shared/contracts";
import {
  gatherCanvas,
  canvasLayers,
  reorderLayers,
  type LayerAction,
  organizeCanvas,
  relatedCanvasWindows,
  intersects,
} from "../../../shared/canvas-layout";
import { matchesOverview } from "../../../shared/persistence";
import {
  centerOn,
  connectionEnds,
  fitBounds,
  panBy,
  unionBounds,
  viewportToWorld,
  worldToViewport,
  zoomAt,
  type CanvasCamera,
  type CanvasPlacement,
  type Point,
  type Rect,
} from "../../../shared/canvas";
import { emptyTripValues, tripStale } from "../../../shared/trip";
import { canvasPreviews as shots } from "../os/canvas-previews";
import { useOS } from "../os/store";
import { closeWindow } from "../os/close";
import { webviews } from "./WebSurface";
import { Icon } from "./Icon";
import { CanvasLayerMenu } from "./CanvasLayerMenu";
import { IconButton } from "./IconButton";
import { AgentStatus } from "./AgentStatus";
import { windowGlyph } from "../../../shared/navigation";
import "../design/canvas.css";
import { useCanvasHistory } from "../os/canvas-history";
import {
  tools,
  CanvasDrawing,
  DrawingPalette,
  DrawingTools,
  drawingHint,
  type Tool,
  type Handle,
} from "./CanvasDrawings";
import {
  appendPoint,
  drawingBounds,
  drawingTargets,
  isBox,
  moveDrawing,
  resizeDrawing,
  snapPoint,
  type Drawing,
  type Box,
  type Ink,
  type DrawingTool,
} from "../../../shared/canvas-drawings";

let captureQueue: Promise<void> = Promise.resolve();
function origin(item: BrowserWindowState) {
  try {
    return new URL(item.url).host || uiText("New website");
  } catch {
    return item.kind === "thread"
      ? uiText("Conversation")
      : item.kind === "document"
        ? uiText("Document")
        : item.kind === "files"
          ? uiText("Project files")
          : uiText("Result");
  }
}
type Gesture = {
  pointer: number;
  start: Point;
  camera: CanvasCamera;
  kind: "pan" | Handle | "select" | "draw";
  draft?: Drawing;
  world?: Point;
  moving?: Set<string>;
  artwork?: Drawing[];
  id?: string;
  placement?: CanvasPlacement;
  placements?: Record<string, CanvasPlacement>;
  selectionBefore?: string[];
  additive?: boolean;
};
export function CanvasView({
  workspace,
  width,
  height,
  top,
  toolbarHost,
  onAction,
}: {
  workspace: Workspace;
  width: number;
  height: number;
  top: number;
  toolbarHost: HTMLElement | null;
  onAction(action: string): void;
}) {
  const os = useOS();
  const canvas = workspace.canvas!;
  const [camera, setCamera] = useState(canvas.camera);
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const viewport = useRef<HTMLElement>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const selected = selectedIds.at(-1) ?? null;
  const setSelected = (id: string | null) => setSelectedIds(id ? [id] : []);
  const [layerMenu, setLayerMenu] = useState<Point | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [ink, setInk] = useState<Ink>("graphite");
  const [paper, setPaper] = useState<Ink>("gold");
  const [editing, setEditing] = useState<string | null>(null);
  const editSession = useRef<{
    id: string;
    before: Drawing[];
    fresh: boolean;
  } | null>(null);
  const [artPreview, setArtPreview] = useState<Drawing[] | null>(null);
  const history = useCanvasHistory(workspace.id);
  const { applyLayout } = history;
  const drawings = canvas.drawings ?? [];
  const art = artPreview ?? drawings;
  const selectedArt = art.filter((item) => selectedIds.includes(item.id));
  const selectedDrawing =
    selectedArt.length === 1 && selectedIds.length === 1
      ? selectedArt[0]
      : undefined;
  const drawTool = tool === "select" || tool === "pan" ? null : tool;
  const [spacePan, setSpacePan] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [groupPreview, setGroupPreview] = useState<Record<
    string,
    CanvasPlacement
  > | null>(null);
  const groupPreviewRef = useRef(groupPreview);
  groupPreviewRef.current = groupPreview;
  const [preview, setPreview] = useState<{
    id: string;
    placement: CanvasPlacement;
  } | null>(null);
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const gesture = useRef<Gesture | null>(null);
  const [list, setList] = useState(false);
  const listTrigger = useRef<HTMLButtonElement>(null);
  const listMenu = useRef<HTMLDivElement>(null);
  const [listPosition, setListPosition] = useState({ left: 8, top: top + 8 });
  const [linkTo, setLinkTo] = useState("");
  const [windowQuery, setWindowQuery] = useState("");
  const [, refreshShots] = useState(0);
  const [readyRevision, setReadyRevision] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setReadyRevision((n) => n + 1), 100);
    };
    window.addEventListener("ono:canvas-preview", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("ono:canvas-preview", refresh);
    };
  }, []);
  const [announcement, setAnnouncement] = useState("");
  const focusId = workspace.windows.some((w) => w.id === os.canvasFocusedId)
    ? os.canvasFocusedId
    : null;
  useEffect(() => {
    listMenu.current?.hidePopover();
    setLayerMenu(null);
  }, [width, height, focusId, os.canvasOverview]);
  const windows = workspace.windows
    .filter((w) => !w.workspaceAgent)
    .sort((a, b) => a.createdSequence! - b.createdSequence!);
  const size = { width, height };
  const place = (id: string) =>
    groupPreview?.[id] ??
    (preview?.id === id ? preview.placement : canvas.placements[id]);
  const cards = windows.map((w) => ({ ...place(w.id), id: w.id }));
  const layers = canvasLayers(cards, art);
  const targets = drawingTargets(cards, art, layers);
  const rects = [
    ...windows.map((w) => place(w.id)),
    ...art.map((item) => drawingBounds(item, targets)),
  ];
  const snapped = gesture.current?.draft;
  const snapId =
    snapped?.kind === "arrow"
      ? gesture.current?.kind === "from"
        ? snapped.from.anchor
        : snapped.to.anchor
      : undefined;
  const compact = width < 820;
  const dockStyle = {
    left: width / 2,
    maxWidth: width - (compact ? 24 : 400),
  };
  const selectedItem = windows.find((w) => w.id === selected);
  const related = selected ? relatedCanvasWindows(windows, selected) : [];
  const filteredWindows = windows.filter((w) =>
    matchesOverview(w, windowQuery),
  );
  useEffect(() => {
    if (!gesture.current) setCamera(canvas.camera);
  }, [canvas.camera.originX, canvas.camera.originY, canvas.camera.zoom]);
  useEffect(() => {
    setSelectedIds((ids) =>
      ids.filter(
        (id) =>
          windows.some((w) => w.id === id) || drawings.some((d) => d.id === id),
      ),
    );
  }, [workspace.windows, canvas.drawings]);
  const previousLive = useRef<string | null>(null);
  const generation = useRef(0);
  useEffect(() => {
    const token = ++generation.current;
    const last = previousLive.current;
    previousLive.current = focusId;
    const ids = new Set(
      useOS.getState().workspaces.flatMap((w) => w.windows.map((i) => i.id)),
    );
    for (const id of shots.keys()) if (!ids.has(id)) shots.delete(id);
    // Serial captures on board entry/return only; no polling or camera-frame work.
    if (!focusId && !os.canvasOverview)
      void (async () => {
        const candidates = windows
          .filter(
            (w) =>
              w.kind === "web" &&
              (w.id === last || shots.get(w.id)?.url !== w.url),
          )
          .slice(0, 25);
        for (const item of candidates) {
          if (generation.current !== token) return;
          try {
            const capture = captureQueue.then(async () => {
              if (generation.current !== token)
                throw Error("Preview superseded");
              const article = document.querySelector<HTMLElement>(
                `[data-id="${item.id}"]`,
              );
              if (!article) throw Error("Window closed");
              // Webviews hidden with CSS stop producing compositor frames on macOS.
              // Briefly paint one inert surface behind the opaque overview, never on top.
              article.dataset.canvasCapture = "true";
              try {
                await new Promise<void>((resolve) =>
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve()),
                  ),
                );
                if (generation.current !== token)
                  throw Error("Preview superseded");
                return await window.pagi.capture({
                  workspaceId: workspace.id,
                  windowId: item.id,
                });
              } finally {
                delete article.dataset.canvasCapture;
              }
            });
            captureQueue = capture.then(
              () => {},
              () => {},
            );
            const src = await capture;
            const current = useOS
              .getState()
              .workspaces.find((w) => w.id === workspace.id)
              ?.windows.find((w) => w.id === item.id);
            if (generation.current !== token || current?.url !== item.url)
              continue;
            shots.delete(item.id);
            shots.set(item.id, { src, url: item.url, at: Date.now() });
            while (shots.size > 40) shots.delete(shots.keys().next().value!);
            refreshShots((r) => r + 1);
          } catch {
            /* Origin/title is the recoverable preview. */
          }
        }
      })();
    return () => {
      generation.current++;
    };
  }, [
    workspace.id,
    focusId,
    os.canvasOverview,
    readyRevision,
    windows.map((w) => `${w.id}:${w.url}`).join("|"),
  ]);
  useLayoutEffect(() => {
    if (os.canvasOverview) return;
    if (!focusId) {
      viewport.current?.focus({ preventScroll: true });
      return;
    }
    // The entry activation is consumed by trusted chrome. Focus after a settled frame.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (useOS.getState().canvasFocusedId !== focusId) return;
        // A menu opened after entry owns focus, even before these frames settle.
        if (document.querySelector(":popover-open")) return;
        const article = document.querySelector<HTMLElement>(
          `[data-id="${focusId}"]`,
        );
        if (article && article.getBoundingClientRect().width > 0)
          (webviews.get(focusId) ?? article).focus();
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [focusId, os.canvasOverview]);
  const commitCamera = (value: CanvasCamera) => {
    setCamera(value);
    os.setCanvasCamera(workspace.id, value);
  };
  function selectWindow(id: string, additive = false) {
    const ids = selectedIds;
    const next = additive
      ? ids.includes(id)
        ? ids.filter((value) => value !== id)
        : [...ids, id]
      : [id];
    setSelectedIds(next);
    if (next.length && canvas.placements[next.at(-1)!]) os.focus(next.at(-1)!);
  }
  function focusBoard() {
    viewport.current?.focus({ preventScroll: true });
  }
  function chooseTool(next: Tool) {
    focusBoard();
    if (gesture.current) gestureEnd(true);
    setTool(next);
    if (next !== "select" && next !== "pan") setSelected(null);
  }
  function travel(direction: "undo" | "redo") {
    focusBoard();
    if (gesture.current) {
      gestureEnd(true);
      return;
    }
    history.travel(direction);
    setTool("select");
  }
  function removeArt(ids = selectedIds) {
    const remove = new Set(ids);
    const next = drawings.filter(
      (d) =>
        !remove.has(d.id) &&
        (d.kind !== "arrow" ||
          ![d.from, d.to].some((p) => p.anchor && remove.has(p.anchor))),
    );
    if (next.length !== drawings.length && applyLayout({}, {}, next))
      setSelected(null);
    focusBoard();
  }
  function arrange(action: LayerAction) {
    const order = reorderLayers(layers, selectedIds, action);
    if (!order) return;
    const updated: Record<string, CanvasPlacement> = {};
    for (const w of windows) {
      const p = canvas.placements[w.id];
      const z = order.get(w.id)!;
      if (p.z !== z) updated[w.id] = { ...p, z };
    }
    const artwork = drawings.map((d) => ({ ...d, z: order.get(d.id)! }));
    applyLayout(
      updated,
      undefined,
      artwork.some((d, i) => d.z !== drawings[i].z) ? artwork : undefined,
    );
  }
  function duplicateDrawing(item: Drawing) {
    const moved = moveDrawing(
      item,
      { x: 24 / camera.zoom, y: 24 / camera.zoom },
      targets,
      new Set(),
    );
    const copy = { ...moved, id: crypto.randomUUID() };
    delete copy.z;
    if (applyLayout({}, {}, [...drawings, copy])) setSelected(copy.id);
  }
  function showLayers(id: string, point: Point) {
    if (!selectedIds.includes(id)) setSelected(id);
    setLayerMenu(point);
  }
  function changeInk(value: Ink) {
    focusBoard();
    if (tool === "note" || selectedDrawing?.kind === "note") setPaper(value);
    else setInk(value);
    if (selectedArt.length && selectedArt.some((d) => d.ink !== value))
      applyLayout(
        {},
        {},
        drawings.map((d) =>
          selectedIds.includes(d.id) ? { ...d, ink: value } : d,
        ),
      );
  }
  function editBox(item: Box, fresh = false) {
    if (editSession.current?.id === item.id) return;
    const before = drawings;
    if (fresh && !history.saveText([...before, item])) return;
    // Keep the new editor in view without scrolling the transformed world.
    const at = worldToViewport(item, camera);
    const dx = Math.min(0, width - 16 - at.x - item.width * camera.zoom);
    const dy = Math.min(0, height - 82 - at.y - item.height * camera.zoom);
    if (dx || dy)
      commitCamera(
        panBy(camera, {
          x: Math.max(dx, 16 - at.x),
          y: Math.max(dy, 16 - at.y),
        }),
      );
    editSession.current = { id: item.id, before, fresh };
    setSelected(item.id);
    setEditing(item.id);
  }
  function finishEditing(cancel = false) {
    const session = editSession.current;
    if (!session) return;
    editSession.current = null;
    setEditing(null);
    const current =
      useOS.getState().workspaces.find((w) => w.id === workspace.id)?.canvas
        ?.drawings ?? [];
    const item = current.find((d) => d.id === session.id);
    if (!item || !isBox(item)) return;
    if (cancel || (session.fresh && !item.text.trim())) {
      const previous = session.before.find((d) => d.id === session.id);
      history.saveText(
        previous
          ? current.map((d) => (d.id === session.id ? previous : d))
          : current.filter((d) => d.id !== session.id),
      );
      if (session.fresh) setSelected(null);
    } else if (JSON.stringify(current) !== JSON.stringify(session.before))
      history.rememberText(session.before);
    if (document.activeElement === document.body) focusBoard();
  }
  function startDrawing(
    tool: DrawingTool,
    start: Point,
    free: boolean,
  ): Drawing {
    const id = crypto.randomUUID();
    if (tool === "arrow")
      return {
        id,
        ink,
        kind: tool,
        from: free ? start : snapPoint(start, targets),
        to: start,
      };
    if (tool === "pen") return { id, ink, kind: tool, points: [start] };
    const note = tool === "note";
    return {
      id,
      kind: tool,
      ink: note ? paper : ink,
      text: "",
      ...start,
      width: note ? 240 : tool === "text" ? 340 : 210,
      height: note ? 220 : tool === "text" ? 64 : 150,
    };
  }
  function previewArt(g: Gesture, items: Drawing[]) {
    g.artwork = items;
    setArtPreview(items);
  }
  function drawingDrag(g: Gesture, p: Point, shift: boolean) {
    const d = g.draft!,
      start = g.world!;
    if (d.kind === "pen") {
      g.draft = { ...d, points: appendPoint(d.points, p, g.camera.zoom) };
    } else if (d.kind === "arrow") {
      const end = g.kind === "from" ? "from" : "to";
      g.draft = {
        ...d,
        [end]: shift
          ? p
          : snapPoint(p, targets, d[end === "from" ? "to" : "from"].anchor),
      };
    } else if (g.kind === "draw") {
      const dx = p.x - start.x,
        dy = p.y - start.y;
      if (Math.hypot(dx, dy) * g.camera.zoom < 4) return;
      const square = shift && (d.kind === "rectangle" || d.kind === "ellipse");
      const min = d.kind === "text" ? 48 : d.kind === "note" ? 96 : 16;
      const width = Math.max(min, Math.abs(dx), square ? Math.abs(dy) : 0);
      const height = square ? width : Math.max(min, Math.abs(dy));
      g.draft = {
        ...d,
        x: start.x - (dx < 0 ? width : 0),
        y: start.y - (dy < 0 ? height : 0),
        width,
        height,
      };
    }
    previewArt(
      g,
      g.kind === "draw"
        ? [...drawings, g.draft!]
        : drawings.map((i) => (i.id === g.id ? g.draft! : i)),
    );
  }
  function gather(ids: string[]) {
    const anchor =
      (selected && canvas.placements[selected]) ||
      viewportToWorld({ x: width / 2, y: height / 2 }, cameraRef.current);
    const next = gatherCanvas(ids, canvas.placements, anchor);
    if (!applyLayout(next)) return;
    setSelectedIds(Object.keys(next));
    commitCamera(fitBounds(Object.values(next), size, 100));
    setAnnouncement(uiText("{0} windows gathered", ids.length));
    listMenu.current?.hidePopover();
  }
  const gestureEnd = (cancel = false) => {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    setDragging(false);
    if (g.kind === "pan") {
      if (cancel) {
        cameraRef.current = g.camera;
        setCamera(g.camera);
      } else os.setCanvasCamera(workspace.id, cameraRef.current);
    } else if (g.kind === "select") {
      if (cancel) setSelectedIds(g.selectionBefore ?? []);
    } else if (!cancel && g.kind === "draw" && g.draft) {
      const d = g.draft;
      if (d.kind !== "pen") setTool("select");
      if (d.kind === "text" || d.kind === "note") editBox(d, true);
      else if (
        d.kind !== "arrow" ||
        Math.hypot(d.from.x - d.to.x, d.from.y - d.to.y) * g.camera.zoom >= 4
      ) {
        if (applyLayout({}, {}, [...drawings, d]) && d.kind !== "pen")
          setSelected(d.id);
      }
    } else if (!cancel && (groupPreviewRef.current || g.artwork)) {
      applyLayout(groupPreviewRef.current ?? {}, g.placements ?? {}, g.artwork);
    } else if (!cancel && g.id && g.placement && previewRef.current) {
      const next = previewRef.current.placement;
      applyLayout({ [g.id]: next }, { [g.id]: g.placement });
    }
    setArtPreview(null);
    setPreview(null);
    previewRef.current = null;
    setGroupPreview(null);
    groupPreviewRef.current = null;
    setMarquee(null);
  };
  useEffect(() => {
    const cancel = () => {
      gestureEnd(true);
      setSpacePan(false);
    };
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  });
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout>;
    const wheel = (e: WheelEvent) => {
      if (
        focusId ||
        gesture.current ||
        (e.target as Element).closest(
          "button,input,select,textarea,.canvas-controls",
        )
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      const r = el.getBoundingClientRect(),
        c = cameraRef.current;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? height : 1;
      const next =
        e.ctrlKey || e.metaKey
          ? zoomAt(
              c,
              { x: e.clientX - r.left, y: e.clientY - r.top },
              c.zoom * Math.exp(-e.deltaY * unit * 0.005),
            )
          : panBy(c, { x: -e.deltaX * unit, y: -e.deltaY * unit });
      cameraRef.current = next;
      setCamera(next);
      clearTimeout(timer);
      timer = setTimeout(
        () => useOS.getState().setCanvasCamera(workspace.id, cameraRef.current),
        160,
      );
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", wheel);
      clearTimeout(timer);
      useOS.getState().setCanvasCamera(workspace.id, cameraRef.current);
    };
  }, [workspace.id, focusId, height, os.canvasOverview]);
  function begin(e: ReactPointerEvent, kind: Gesture["kind"], id?: string) {
    if (e.button !== 0 || focusId || gesture.current) return;
    e.preventDefault();
    e.stopPropagation();
    focusBoard();
    const p = id ? canvas.placements[id] : undefined;
    const item = drawings.find((i) => i.id === id);
    const frame = viewport.current!.getBoundingClientRect();
    const world = viewportToWorld(
      { x: e.clientX - frame.left, y: e.clientY - frame.top },
      camera,
    );
    const draft =
      kind === "draw" && drawTool
        ? startDrawing(drawTool, world, e.shiftKey)
        : item;
    if (kind === "move" && id && (e.shiftKey || e.metaKey)) {
      selectWindow(id, true);
      return;
    }
    const moving =
      id && kind === "move"
        ? selectedIds.includes(id)
          ? selectedIds
          : [id]
        : [];
    if (id) {
      if (kind !== "move" || !selectedIds.includes(id)) setSelected(id);
      else if (kind === "move")
        setSelectedIds((ids) => [...ids.filter((value) => value !== id), id]);
      if (p) os.focus(id);
    }
    if (kind === "draw") setSelected(null);
    if (kind === "select" && !e.shiftKey) setSelected(null);
    setDragging(true);
    gesture.current = {
      pointer: e.pointerId,
      kind,
      id,
      placement: p,
      draft,
      world,
      moving: new Set(moving),
      placements: moving.length
        ? Object.fromEntries(
            moving
              .filter((id) => canvas.placements[id])
              .map((id) => [id, canvas.placements[id]]),
          )
        : undefined,
      selectionBefore: selectedIds,
      additive: e.shiftKey,
      camera,
      start: { x: e.clientX, y: e.clientY },
    };
    if (kind === "draw" && draft)
      previewArt(gesture.current, [...drawings, draft]);
    // Capture on the viewport for new objects, on the item for double-click editing.
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: ReactPointerEvent) {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    const d = { x: e.clientX - g.start.x, y: e.clientY - g.start.y };
    const delta = { x: d.x / g.camera.zoom, y: d.y / g.camera.zoom };
    if (g.kind === "draw" || g.kind === "from" || g.kind === "to") {
      drawingDrag(
        g,
        { x: g.world!.x + delta.x, y: g.world!.y + delta.y },
        e.shiftKey,
      );
    } else if (g.kind === "resize" && g.draft && g.draft.kind !== "arrow") {
      const resized = resizeDrawing(g.draft, delta);
      previewArt(
        g,
        drawings.map((i) => (i.id === g.id ? resized : i)),
      );
    } else if (g.kind === "pan") {
      const next = panBy(g.camera, d);
      cameraRef.current = next;
      setCamera(next);
    } else if (g.kind === "select") {
      const frame = viewport.current!.getBoundingClientRect();
      const a = { x: g.start.x - frame.left, y: g.start.y - frame.top },
        b = { x: e.clientX - frame.left, y: e.clientY - frame.top };
      setMarquee({
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        width: Math.abs(a.x - b.x),
        height: Math.abs(a.y - b.y),
      });
      const from = viewportToWorld(a, g.camera),
        to = viewportToWorld(b, g.camera);
      const area = {
        x: Math.min(from.x, to.x),
        y: Math.min(from.y, to.y),
        width: Math.abs(from.x - to.x),
        height: Math.abs(from.y - to.y),
      };
      const ids = windows
        .filter((w) => intersects(area, canvas.placements[w.id]))
        .map((w) => w.id);
      for (const item of drawings)
        if (intersects(area, drawingBounds(item, targets))) ids.push(item.id);
      setSelectedIds([
        ...new Set([...(g.additive ? (g.selectionBefore ?? []) : []), ...ids]),
      ]);
    } else if (g.kind === "move" && g.placements) {
      const next = Object.fromEntries(
        Object.entries(g.placements).map(([id, p]) => [
          id,
          {
            ...p,
            x: Math.max(-1e6, Math.min(1e6, p.x + d.x / g.camera.zoom)),
            y: Math.max(-1e6, Math.min(1e6, p.y + d.y / g.camera.zoom)),
            userPositioned: true,
          },
        ]),
      );
      if (drawings.some((i) => g.moving!.has(i.id))) {
        const original = drawingTargets(
          windows.map((w) => ({ ...canvas.placements[w.id], id: w.id })),
          drawings,
        );
        previewArt(
          g,
          drawings.map((i) =>
            g.moving!.has(i.id)
              ? moveDrawing(i, delta, original, g.moving!)
              : i,
          ),
        );
      }
      if (Object.keys(next).length) {
        groupPreviewRef.current = next;
        setGroupPreview(next);
      }
    } else if (g.placement && g.id) {
      const p = g.placement;
      const next = {
        id: g.id,
        placement: {
          ...p,
          userPositioned: true,
          ...{
            width: Math.max(320, Math.min(2400, p.width + d.x / g.camera.zoom)),
            height: Math.max(
              220,
              Math.min(2000, p.height + d.y / g.camera.zoom),
            ),
          },
        },
      };
      previewRef.current = next;
      setPreview(next);
    }
  }
  function locate(id: string) {
    const p = canvas.placements[id];
    if (!p) return;
    chooseTool("select");
    os.setCanvasFocus(null);
    setSelected(id);
    os.focus(id);
    commitCamera(
      centerOn(
        cameraRef.current,
        { x: p.x + p.width / 2, y: p.y + p.height / 2 },
        size,
      ),
    );
    setAnnouncement(
      `Selected ${windows.find((w) => w.id === id)?.title ?? "window"}`,
    );
  }
  function enter(id: string) {
    chooseTool("select");
    setSelected(id);
    os.setCanvasFocus(id);
  }
  function step(delta: number) {
    const index = windows.findIndex((w) => w.id === (focusId ?? selected));
    const next = windows[index + delta];
    if (next) locate(next.id);
  }
  useEffect(() => {
    const action = (event: Event) => {
      const name = (event as CustomEvent<string>).detail;
      if (name === "return") {
        gestureEnd(true);
        if (!focusId) {
          if (editSession.current) finishEditing(true);
          else setSelected(null);
          setTool("select");
          if (document.activeElement?.closest(".canvas-viewport")) focusBoard();
          return;
        }
        os.setCanvasFocus(null);
      } else if (name === "next") step(1);
      else if (name === "previous") step(-1);
      else if (name === "fit") {
        os.setCanvasFocus(null);
        commitCamera(fitBounds(rects, size));
      }
    };
    window.addEventListener("ono:canvas", action);
    return () => window.removeEventListener("ono:canvas", action);
  });
  useLayoutEffect(() => {
    if (!os.canvasOverview) return;
    gestureEnd(true);
    setSpacePan(false);
    finishEditing();
  }, [os.canvasOverview]);
  // Keep the board and undo stack alive while Project Overview owns focus.
  if (os.canvasOverview) return null;
  const miniBounds = unionBounds(
    [
      ...rects,
      {
        x: camera.originX,
        y: camera.originY,
        width: width / camera.zoom,
        height: height / camera.zoom,
      },
    ],
    100,
  );
  const miniScale = Math.min(160 / miniBounds.width, 100 / miniBounds.height);
  const mini = (p: Point) => ({
    x: (p.x - miniBounds.x) * miniScale,
    y: (p.y - miniBounds.y) * miniScale,
  });
  const currentIndex = windows.findIndex((w) => w.id === (focusId ?? selected));
  return (
    <>
      <section
        ref={viewport}
        className="canvas-viewport"
        style={{ top, width, height }}
        tabIndex={0}
        aria-label={uiText("Project canvas")}
        data-canvas-focus={focusId ?? "overview"}
        data-tool={spacePan ? "pan" : tool}
        data-dragging={dragging || undefined}
        data-draw={(!spacePan && drawTool) || undefined}
        onContextMenu={(e) => {
          const el = (e.target as Element).closest<HTMLElement>(
            "[data-drawing],[data-canvas-window]",
          );
          const id = el?.dataset.drawing ?? el?.dataset.canvasWindow;
          if (!id || editing || drawTool || gesture.current) return;
          e.preventDefault();
          showLayers(id, { x: e.clientX, y: e.clientY });
        }}
        onPointerDown={(e) => {
          if (
            e.target === e.currentTarget ||
            (e.target as Element).classList.contains("canvas-world")
          )
            begin(
              e,
              tool === "pan" || spacePan || e.altKey
                ? "pan"
                : drawTool
                  ? "draw"
                  : "select",
            );
        }}
        onPointerMove={move}
        onPointerUp={(e) => {
          const g = gesture.current;
          if (!g || e.pointerId !== g.pointer) return;
          if (
            (g.kind === "draw" || g.kind === "from" || g.kind === "to") &&
            (g.start.x !== e.clientX || g.start.y !== e.clientY)
          )
            move(e);
          gestureEnd();
        }}
        onPointerCancel={() => gestureEnd(true)}
        onLostPointerCapture={() => gestureEnd(true)}
        onKeyUp={(e) => {
          if (e.code === "Space") {
            setSpacePan(false);
            e.preventDefault();
          }
        }}
        onKeyDown={(e) => {
          if (
            (e.target as Element).closest(
              "input,textarea,select,button,[contenteditable=true]",
            ) ||
            focusId
          )
            return;
          const shortcut = tools.find(([, key]) => key === e.key.toLowerCase());
          if (
            selected &&
            (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))
          ) {
            const rect = (e.target as Element).getBoundingClientRect();
            showLayers(selected, {
              x: rect.x + rect.width / 2,
              y: rect.y + rect.height / 2,
            });
          } else if (e.key === "Escape") {
            gestureEnd(true);
            setTool("select");
            setSelected(null);
          } else if (e.code === "Space") {
            setSpacePan(true);
          } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
            setSelectedIds([...windows, ...drawings].map((w) => w.id));
          } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
            travel(e.shiftKey ? "redo" : "undo");
          } else if (!e.metaKey && !e.ctrlKey && !e.altKey && shortcut) {
            chooseTool(shortcut[0]);
          } else if (
            e.key === "Enter" &&
            selectedDrawing &&
            isBox(selectedDrawing)
          )
            editBox(selectedDrawing);
          else if (e.key === "Enter" && selectedItem) enter(selectedItem.id);
          else if (
            (e.key === "Delete" || e.key === "Backspace") &&
            selectedArt.length
          )
            removeArt();
          else if (
            (e.key === "Backspace" || e.key === "Delete") &&
            selectedIds.length === 1 &&
            selectedItem
          )
            void closeWindow(selectedItem);
          else if (
            ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)
          ) {
            const dx =
                e.key === "ArrowLeft" ? -32 : e.key === "ArrowRight" ? 32 : 0,
              dy = e.key === "ArrowUp" ? -32 : e.key === "ArrowDown" ? 32 : 0;
            if (selected && (e.shiftKey || selectedArt.length)) {
              const ids = new Set(selectedIds);
              const artMove = selectedArt.length
                ? drawings.map((d) =>
                    ids.has(d.id)
                      ? moveDrawing(d, { x: dx, y: dy }, targets, ids)
                      : d,
                  )
                : undefined;
              applyLayout(
                Object.fromEntries(
                  selectedIds
                    .filter((id) => canvas.placements[id])
                    .map((id) => {
                      const p = canvas.placements[id];
                      return [
                        id,
                        {
                          ...p,
                          x: p.x + dx,
                          y: p.y + dy,
                          userPositioned: true,
                        },
                      ];
                    }),
                ),
                undefined,
                artMove,
              );
            } else commitCamera(panBy(camera, { x: -dx, y: -dy }));
          } else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        {!focusId && (
          <div
            className="canvas-world"
            style={{
              transform: `translate(${-camera.originX * camera.zoom}px, ${-camera.originY * camera.zoom}px) scale(${camera.zoom})`,
            }}
          >
            <svg className="canvas-connections" aria-hidden="true">
              {canvas.relationships.map((r) => {
                const a = place(r.from),
                  b = place(r.to);
                if (!a || !b) return null;
                const [from, to] = connectionEnds(a, b);
                return (
                  <g key={r.id}>
                    <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} />
                    <text x={(from.x + to.x) / 2} y={(from.y + to.y) / 2 - 10}>
                      {r.label || r.kind.replaceAll("-", " ")}
                    </text>
                  </g>
                );
              })}
            </svg>
            {windows.map((item) => {
              const p = place(item.id),
                shot = shots.get(item.id),
                captured = shot?.url === item.url ? shot : undefined;
              return (
                <article
                  key={item.id}
                  className="canvas-card"
                  data-canvas-window={item.id}
                  data-snap={snapId === item.id || undefined}
                  data-selected={selectedIds.includes(item.id) || undefined}
                  style={{
                    left: p.x,
                    top: p.y,
                    width: p.width,
                    height: p.height,
                    zIndex: layers.get(item.id),
                  }}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    if (
                      (tool === "pan" || spacePan) &&
                      (e.target as Element).closest(".canvas-preview")
                    ) {
                      begin(e, "pan");
                      return;
                    }
                    e.stopPropagation();
                    if (!(e.target as Element).closest(".canvas-preview"))
                      selectWindow(item.id, e.shiftKey || e.metaKey);
                    os.focus(item.id);
                  }}
                >
                  <header
                    onPointerDown={(e) => {
                      if (!(e.target as Element).closest("button"))
                        begin(
                          e,
                          tool === "pan" || spacePan ? "pan" : "move",
                          tool === "pan" || spacePan ? undefined : item.id,
                        );
                    }}
                  >
                    {item.kind === "thread" ? (
                      <AgentStatus
                        workspaceId={workspace.id}
                        threadId={item.refId}
                      />
                    ) : (
                      <Icon name={windowGlyph(item)} size={18} />
                    )}
                    <span>
                      <strong>{item.title}</strong>
                      <small>{origin(item)}</small>
                    </span>
                    <IconButton
                      title={uiText("Close {0}", item.title)}
                      onClick={() => void closeWindow(item)}
                    >
                      <Icon name="close" size={16} />
                    </IconButton>
                  </header>
                  <button
                    className="canvas-preview"
                    onClick={(event) => {
                      if (tool === "pan" || spacePan) return;
                      selectWindow(item.id, event.shiftKey || event.metaKey);
                      viewport.current?.focus();
                    }}
                    onDoubleClick={() => {
                      if (tool === "select" && !spacePan) enter(item.id);
                    }}
                    aria-label={uiText("Select {0}", item.title)}
                    aria-pressed={selectedIds.includes(item.id)}
                  >
                    {captured ? (
                      <img src={captured.src} alt="" draggable={false} />
                    ) : (
                      <div className="canvas-placeholder">
                        <Icon name={windowGlyph(item)} size={40} />
                        <strong>{item.title}</strong>
                        <span>
                          {item.trip
                            ? tripStale(item.trip, workspace.windows)
                              ? "Needs refresh"
                              : item.trip.type === "preferences"
                                ? item.trip.values.destinations ||
                                  "Set your trip brief"
                                : item.trip.type === "comparison"
                                  ? `${item.trip.options.length} alternatives · ${item.trip.conditions.destinations}`
                                  : "Saved decisions and sources"
                            : origin(item)}
                        </span>
                      </div>
                    )}
                  </button>
                  <footer>
                    <span
                      title={
                        captured
                          ? new Date(captured.at).toLocaleString(locale())
                          : undefined
                      }
                    >
                      {captured
                        ? "Preview · " +
                          new Date(captured.at).toLocaleTimeString(locale(), {
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        : uiText("Preview")}
                      {item.attention
                        ? ` · ${item.attention === "blocked" ? uiText("Needs attention") : uiText("Complete")}`
                        : ""}
                    </span>
                    <button onClick={() => enter(item.id)}>
                      {item.kind === "web"
                        ? uiText("Enter website")
                        : uiText("Open window")}
                      <Icon name="right" size={14} />
                    </button>
                  </footer>
                  <button
                    className="canvas-resize"
                    aria-label={uiText("Resize {0}", item.title)}
                    title={uiText("Drag to resize; arrow keys adjust size")}
                    onPointerDown={(e) => begin(e, "resize", item.id)}
                    onKeyDown={(e) => {
                      if (
                        ![
                          "ArrowLeft",
                          "ArrowRight",
                          "ArrowUp",
                          "ArrowDown",
                        ].includes(e.key)
                      )
                        return;
                      e.preventDefault();
                      e.stopPropagation();
                      applyLayout({
                        [item.id]: {
                          ...p,
                          userPositioned: true,
                          width: Math.max(
                            320,
                            Math.min(
                              2400,
                              p.width +
                                (e.key === "ArrowRight"
                                  ? 32
                                  : e.key === "ArrowLeft"
                                    ? -32
                                    : 0),
                            ),
                          ),
                          height: Math.max(
                            220,
                            Math.min(
                              2000,
                              p.height +
                                (e.key === "ArrowDown"
                                  ? 32
                                  : e.key === "ArrowUp"
                                    ? -32
                                    : 0),
                            ),
                          ),
                        },
                      });
                    }}
                  >
                    ◢
                  </button>
                </article>
              );
            })}
            <div className="canvas-drawings">
              {art.map((item) => (
                <CanvasDrawing
                  key={item.id}
                  item={item}
                  layer={layers.get(item.id)!}
                  targets={targets}
                  selected={selectedIds.includes(item.id)}
                  editing={editing === item.id}
                  zoom={camera.zoom}
                  snap={snapId === item.id}
                  begin={begin}
                  edit={editBox}
                  select={setSelected}
                  finish={(cancel) => {
                    finishEditing(cancel);
                    if (cancel) focusBoard();
                  }}
                  change={(next) =>
                    history.saveText(
                      drawings.map((d) => (d.id === next.id ? next : d)),
                    )
                  }
                />
              ))}
            </div>
          </div>
        )}
        {marquee && !focusId && (
          <div
            className="canvas-marquee"
            aria-hidden="true"
            style={{
              left: marquee.x,
              top: marquee.y,
              width: marquee.width,
              height: marquee.height,
            }}
          />
        )}
        {!windows.length && !art.length && !drawTool && (
          <div className="canvas-empty">
            <Icon name="overview" size={36} />
            <h1>{uiText("Room for your next idea.")}</h1>
            <p>
              {uiText("Open a website or ask your Project Agent.")}
              <br />
              {uiText(
                "Use the tools below to write, sketch or add a sticky note.",
              )}
            </p>
            <button onClick={() => onAction("new-web")}>
              <Icon name="plus" size={16} />
              {uiText("Open a website")}
            </button>
          </div>
        )}
      </section>
      {toolbarHost &&
        createPortal(
          <>
            <div
              className="canvas-toolbar canvas-controls"
              role="toolbar"
              aria-label={uiText("Canvas navigation")}
            >
              <IconButton
                title={uiText("Project overview")}
                aria-keyshortcuts="Meta+Shift+A"
                onClick={() => onAction("project-overview")}
              >
                <Icon name="overview" size={16} />
              </IconButton>
              {focusId ? (
                <button
                  data-canvas-return
                  onClick={() => os.setCanvasFocus(null)}
                >
                  <Icon name="left" size={16} />
                  {uiText("Return to canvas")}
                </button>
              ) : (
                <>
                  <strong>{uiText("Canvas")}</strong>
                  <button
                    onClick={() => {
                      commitCamera(fitBounds(rects, size));
                      focusBoard();
                    }}
                  >
                    {uiText("Fit all")}
                  </button>
                  <IconButton
                    title={uiText("Arrange by website and window type")}
                    disabled={windows.length < 2}
                    onClick={() => {
                      const next = organizeCanvas(windows, canvas.placements);
                      if (applyLayout(next)) {
                        chooseTool("select");
                        setSelectedIds(windows.map((w) => w.id));
                        commitCamera(fitBounds(Object.values(next), size, 100));
                        setAnnouncement(
                          uiText("{0} windows arranged", windows.length),
                        );
                      }
                    }}
                  >
                    <Icon name="overview" size={17} />
                  </IconButton>
                  <IconButton
                    title={uiText("Zoom out")}
                    onClick={() =>
                      commitCamera(
                        zoomAt(
                          camera,
                          { x: width / 2, y: height / 2 },
                          camera.zoom / 1.25,
                        ),
                      )
                    }
                  >
                    <span>−</span>
                  </IconButton>
                  <button
                    title={uiText("Reset canvas zoom")}
                    onClick={() =>
                      commitCamera(
                        zoomAt(camera, { x: width / 2, y: height / 2 }, 1),
                      )
                    }
                  >
                    {Math.round(camera.zoom * 100)}%
                  </button>
                  <IconButton
                    title={uiText("Zoom in")}
                    onClick={() =>
                      commitCamera(
                        zoomAt(
                          camera,
                          { x: width / 2, y: height / 2 },
                          camera.zoom * 1.25,
                        ),
                      )
                    }
                  >
                    <span>+</span>
                  </IconButton>
                </>
              )}
              <IconButton
                title={uiText("Previous window by creation order")}
                disabled={currentIndex <= 0}
                onClick={() => step(-1)}
              >
                <Icon name="left" size={16} />
              </IconButton>
              <IconButton
                title={uiText("Next window by creation order")}
                disabled={currentIndex >= windows.length - 1}
                onClick={() => step(1)}
              >
                <Icon name="right" size={16} />
              </IconButton>
              <IconButton
                title={uiText("Trip preferences")}
                onClick={() => {
                  const existing = workspace.windows.find(
                    (w) => w.trip?.type === "preferences",
                  );
                  if (!existing && workspace.windows.length >= 128) {
                    os.setNotice(uiText("Close a window before opening more."));
                    return;
                  }
                  const id =
                    existing?.id ??
                    os.addTrip(workspace.id, uiText("Trip preferences"), {
                      version: 1,
                      type: "preferences",
                      revision: 0,
                      values: emptyTripValues(),
                    });
                  os.setCanvasFocus(id);
                }}
              >
                <Icon name="files" size={16} />
              </IconButton>
              <button
                ref={listTrigger}
                aria-expanded={list}
                aria-haspopup="dialog"
                popoverTarget="canvas-window-list"
                onClick={() => {
                  const rect = listTrigger.current!.getBoundingClientRect();
                  setListPosition({
                    left: Math.max(8, Math.min(rect.left, innerWidth - 328)),
                    top: rect.bottom + 8,
                  });
                }}
              >
                {uiText("Windows") + " "}
                <span>{windows.length}</span>
              </button>
              <IconButton
                title={
                  os.canvasOperatorOpen
                    ? uiText("Hide Project Agent")
                    : uiText("Show Project Agent")
                }
                onClick={() => os.setCanvasOperator(!os.canvasOperatorOpen)}
              >
                <Icon name="bot" size={18} />
              </IconButton>
            </div>
            <div
              ref={listMenu}
              id="canvas-window-list"
              popover="auto"
              role="dialog"
              className="canvas-window-list canvas-controls"
              style={listPosition}
              aria-label={uiText("Canvas windows")}
              onToggle={(e) => {
                setList(e.newState === "open");
                if (e.newState === "open")
                  listMenu.current
                    ?.querySelector<HTMLInputElement>("input")
                    ?.focus();
              }}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.preventDefault();
                e.stopPropagation();
                listMenu.current?.hidePopover();
                listTrigger.current?.focus();
              }}
            >
              <p>{uiText("In creation order")}</p>
              <input
                className="canvas-window-search"
                type="search"
                value={windowQuery}
                aria-label={uiText("Find a window")}
                placeholder={uiText("Search titles or websites…")}
                onChange={(event) => setWindowQuery(event.target.value)}
              />
              {windowQuery && filteredWindows.length > 1 && (
                <button
                  className="canvas-gather-search"
                  onClick={() => gather(filteredWindows.map((w) => w.id))}
                >
                  <Icon name="magnet" size={16} />
                  {uiText(
                    "Gather {0} matching windows",
                    filteredWindows.length,
                  )}
                </button>
              )}
              {filteredWindows.map((w) => (
                <div key={w.id}>
                  <button
                    onClick={() => {
                      locate(w.id);
                      listMenu.current?.hidePopover();
                    }}
                  >
                    {w.title}
                  </button>
                  <button
                    aria-label={uiText("Enter {0}", w.title)}
                    onClick={() => {
                      enter(w.id);
                      listMenu.current?.hidePopover();
                    }}
                  >
                    {uiText("Open")}
                  </button>
                </div>
              ))}
              {!filteredWindows.length && (
                <p>
                  {windowQuery
                    ? uiText("No matching windows.")
                    : uiText("No windows yet.")}
                </p>
              )}
            </div>
          </>,
          toolbarHost,
        )}
      {!focusId && (
        <>
          <button
            className="canvas-minimap canvas-controls"
            style={{
              top: top + height - (compact ? 248 : 128),
              left: Math.max(16, width - 188),
              display: compact && height < 500 ? "none" : undefined,
            }}
            aria-label={uiText(
              "Canvas minimap. Click to center; use arrow keys to pan",
            )}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const p = {
                x: miniBounds.x + (e.clientX - r.left - 10) / miniScale,
                y: miniBounds.y + (e.clientY - r.top - 10) / miniScale,
              };
              commitCamera(centerOn(camera, p, size));
            }}
            onKeyDown={(e) => {
              if (!e.key.startsWith("Arrow")) return;
              e.preventDefault();
              commitCamera(
                panBy(camera, {
                  x:
                    e.key === "ArrowLeft"
                      ? 100
                      : e.key === "ArrowRight"
                        ? -100
                        : 0,
                  y:
                    e.key === "ArrowUp"
                      ? 100
                      : e.key === "ArrowDown"
                        ? -100
                        : 0,
                }),
              );
            }}
          >
            <svg
              width="160"
              height="100"
              viewBox="0 0 160 100"
              aria-hidden="true"
            >
              {rects.map((r, i) => {
                const p = mini(r);
                return (
                  <rect
                    key={i}
                    data-mini-drawing={i >= windows.length || undefined}
                    x={p.x}
                    y={p.y}
                    width={r.width * miniScale}
                    height={r.height * miniScale}
                  />
                );
              })}
              <rect
                className="canvas-minimap-viewport"
                x={mini({ x: camera.originX, y: camera.originY }).x}
                y={mini({ x: camera.originX, y: camera.originY }).y}
                width={(width / camera.zoom) * miniScale}
                height={(height / camera.zoom) * miniScale}
              />
            </svg>
          </button>
          <div
            className="canvas-bottom canvas-controls drawing-tools"
            style={{ ...dockStyle, top: top + height - 64 }}
            role="toolbar"
            aria-label={uiText("Canvas tools")}
          >
            <DrawingTools
              tool={spacePan ? "pan" : tool}
              choose={chooseTool}
              history={travel}
              undo={history.canUndo}
              redo={history.canRedo}
              layout={history.undoLayout}
            />
          </div>
          {(drawTool || selectedIds.length > 0) && !editing && (
            <div
              className="canvas-actions canvas-controls"
              style={{ ...dockStyle, top: top + height - 116 }}
              role="toolbar"
              aria-label={uiText("Canvas selection")}
            >
              {!drawTool && (
                <IconButton
                  title={uiText("Layer order")}
                  aria-haspopup="menu"
                  aria-expanded={!!layerMenu}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setLayerMenu({ x: r.left, y: r.top - 270 });
                  }}
                >
                  <Icon name="layers" size={17} />
                </IconButton>
              )}
              {drawTool || selectedArt.length ? (
                <>
                  <DrawingPalette
                    ink={
                      drawTool
                        ? drawTool === "note"
                          ? paper
                          : ink
                        : selectedArt.every((d) => d.ink === selectedArt[0].ink)
                          ? selectedArt[0]?.ink
                          : undefined
                    }
                    choose={changeInk}
                  />
                  {drawTool ? (
                    <span>{drawingHint(drawTool)}</span>
                  ) : (
                    <>
                      {selectedIds.length > 1 && (
                        <strong>
                          {uiText("{0} selected", selectedIds.length)}
                        </strong>
                      )}
                      {selectedDrawing && isBox(selectedDrawing) && (
                        <button onClick={() => editBox(selectedDrawing)}>
                          <Icon name="edit" size={15} />
                          {uiText("Edit text")}
                        </button>
                      )}
                      <IconButton
                        title={uiText("Delete drawings")}
                        onClick={() => removeArt()}
                      >
                        <Icon name="trash" size={16} />
                      </IconButton>
                      <IconButton
                        title={uiText("Clear selection")}
                        onClick={() => {
                          setSelected(null);
                          focusBoard();
                        }}
                      >
                        <Icon name="close" size={16} />
                      </IconButton>
                    </>
                  )}
                </>
              ) : selectedIds.length > 1 ? (
                <>
                  <strong>{uiText("{0} selected", selectedIds.length)}</strong>
                  <button
                    onClick={() =>
                      commitCamera(
                        fitBounds(
                          selectedIds.map((id) => place(id)).filter(Boolean),
                          size,
                          100,
                        ),
                      )
                    }
                  >
                    {uiText("Fit selection")}
                  </button>
                  <button onClick={() => gather(selectedIds)}>
                    <Icon name="magnet" size={15} />
                    {uiText("Gather selection")}
                  </button>
                  <button onClick={() => setSelected(null)}>
                    {uiText("Clear selection")}
                  </button>
                </>
              ) : selectedItem ? (
                <>
                  <button onClick={() => enter(selectedItem.id)}>
                    {uiText("Open") + " "}
                    {selectedItem.title.slice(0, 24)}
                  </button>
                  {related.length > 1 && (
                    <button
                      title={uiText(
                        "Gather windows from the same website or of the same type",
                      )}
                      onClick={() => gather(related)}
                    >
                      <Icon name="magnet" size={15} />
                      {uiText("Gather related ({0})", related.length)}
                    </button>
                  )}
                  <label>
                    {uiText("Connect to")}{" "}
                    <select
                      aria-label={uiText("Connect selected window to")}
                      value={linkTo}
                      onChange={(e) => setLinkTo(e.target.value)}
                    >
                      <option value="">{uiText("Choose window")}</option>
                      {windows
                        .filter((w) => w.id !== selected)
                        .map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.title}
                          </option>
                        ))}
                    </select>
                  </label>
                  <button
                    disabled={!linkTo}
                    onClick={() => {
                      os.connectCanvas(workspace.id, {
                        id: crypto.randomUUID(),
                        from: selectedItem.id,
                        to: linkTo,
                        kind: "source-for",
                      });
                      setLinkTo("");
                    }}
                  >
                    {uiText("Connect")}
                  </button>
                </>
              ) : null}
            </div>
          )}
          {selected &&
            canvas.relationships.some(
              (r) => r.from === selected || r.to === selected,
            ) && (
              <div
                className="canvas-links canvas-controls"
                style={{ top: top + height - 160 }}
              >
                {canvas.relationships
                  .filter((r) => r.from === selected || r.to === selected)
                  .map((r) => (
                    <button
                      key={r.id}
                      onClick={() => os.disconnectCanvas(workspace.id, r.id)}
                    >
                      {uiText("Remove connection to")}{" "}
                      {windows
                        .find(
                          (w) => w.id === (r.from === selected ? r.to : r.from),
                        )
                        ?.title.slice(0, 24)}
                    </button>
                  ))}
              </div>
            )}
        </>
      )}
      {layerMenu && !focusId && selectedIds.length > 0 && (
        <CanvasLayerMenu
          point={layerMenu}
          close={() => {
            setLayerMenu(null);
            focusBoard();
          }}
          arrange={arrange}
          canArrange={(action) => !!reorderLayers(layers, selectedIds, action)}
          edit={
            selectedDrawing && isBox(selectedDrawing)
              ? () => editBox(selectedDrawing)
              : undefined
          }
          duplicate={
            selectedDrawing
              ? () => duplicateDrawing(selectedDrawing)
              : undefined
          }
          remove={selectedArt.length ? () => removeArt() : undefined}
          open={
            selectedItem && selectedIds.length === 1
              ? () => enter(selectedItem.id)
              : undefined
          }
        />
      )}
      <span className="sr-only" role="status">
        {announcement}
      </span>
    </>
  );
}
