import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  cleanDrawings,
  arrowEnds,
  snapPoint,
  drawingBounds,
  drawingTargets,
  MAX_DRAWINGS,
  MAX_POINTS,
  MAX_TEXT,
  moveDrawing,
  resizeDrawing,
  appendPoint,
  type Box,
  type Arrow,
  type Stroke,
} from "../src/shared/canvas-drawings";
import { serializeState, validateSaved } from "../src/shared/persistence";
import { useOS } from "../src/renderer/src/os/store";

import { canvasLayers, reorderLayers } from "../src/shared/canvas-layout";
import { effectiveView } from "../src/shared/navigation";

const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));
const note: Box = {
  id: "note",
  kind: "note",
  ink: "gold",
  x: -200,
  y: 0,
  width: 200,
  height: 200,
  text: "One\nZwei",
};
const oval: Box = {
  ...note,
  id: "oval",
  kind: "ellipse",
  x: 100,
  ink: "green",
};
const arrow: Arrow = {
  id: "arrow",
  kind: "arrow",
  ink: "blue",
  from: { x: -100, y: 100, anchor: "note" },
  to: { x: 200, y: 100, anchor: "oval" },
};
const path: Stroke = {
  id: "ink",
  kind: "pen",
  ink: "rose",
  points: [
    { x: 0, y: 0 },
    { x: 20, y: -20 },
    { x: 100, y: 80 },
  ],
};

test("All six drawing tools survive project persistence without adding tabs or leaking into other projects", () => {
  const os = useOS.getState();
  os.chooseUIMode("canvas");
  const items = [
    note,
    arrow,
    oval,
    path,
    { ...note, id: "txt", kind: "text" as const },
    { ...note, id: "box", kind: "rectangle" as const },
  ];
  assert.ok(os.setCanvasPlacements("hq", [], items));
  os.newWorkspace();
  os.chooseUIMode("workspace");
  const state = validateSaved(
    JSON.parse(JSON.stringify(serializeState(useOS.getState()))),
  );
  assert.deepEqual(state.workspaces[0].canvas?.drawings, items);
  assert.equal(state.workspaces[0].windows.length, 0);
  assert.equal(state.workspaces[1].canvas?.drawings, undefined);
  assert.ok(os.setCanvasPlacements("hq", [], []));
  assert.equal(useOS.getState().workspaces[0].canvas?.drawings, undefined);
});
test("Invalid objects, dangling links and oversized data cannot displace good artwork or tabs", () => {
  const os = useOS.getState(),
    web = os.open("https://example.com");
  os.chooseUIMode("canvas");
  const state: any = serializeState(useOS.getState());
  state.workspaces[0].canvas.drawings = [
    null,
    { ...note, extra: "ignored" },
    note,
    { ...oval, width: Infinity },
    { ...oval, ink: "url(bad)" },
    { ...oval, id: web },
    { ...oval, text: "a".repeat(MAX_TEXT + 1) },
    arrow,
    { ...path, points: [{ x: NaN, y: 0 }] },
    { ...path, points: [null] },
    { ...path, points: Array(MAX_POINTS + 1).fill({ x: 1, y: 2 }) },
    path,
  ];
  const next = validateSaved(state).workspaces[0];
  assert.equal(next.windows[0].id, web);
  assert.deepEqual(next.canvas?.drawings, [note, path]);
  const all = Array.from({ length: MAX_DRAWINGS + 1 }, (_, i) => ({
    ...note,
    id: String(i),
  }));
  assert.equal(cleanDrawings(all, new Set()).length, MAX_DRAWINGS);
  assert.equal(os.setCanvasPlacements("hq", [], all), false);
});
test("A mixed move checks window revisions before touching drawings and closing a window drops only its arrows", () => {
  const os = useOS.getState(),
    web = os.open("https://example.com");
  os.chooseUIMode("canvas");
  const board = () => useOS.getState().workspaces[0].canvas!;
  const placement = { ...board().placements[web], x: 700 };
  const link = { ...arrow, to: { ...arrow.to, anchor: web } };
  const changes = [{ id: web, placement, revision: 0 }];
  assert.ok(os.setCanvasPlacements("hq", changes, [note, link]));
  assert.equal(os.setCanvasPlacements("hq", changes, [path]), false);
  assert.deepEqual(board().drawings, [note, link]);
  assert.equal(board().placements[web].x, 700);
  os.close(web);
  assert.deepEqual(board().drawings, [note]);
});
test("Arrow snapping uses the visible shape perimeter and follows repositioning and resizing", () => {
  const t = drawingTargets([], [note, oval]);
  assert.deepEqual(arrowEnds(arrow, t), [
    { x: 0, y: 100 },
    { x: 100, y: 100 },
  ]);
  assert.equal(snapPoint({ x: 101, y: 2 }, t).anchor, undefined);
  assert.equal(snapPoint({ x: 200, y: 2 }, t).anchor, "oval");
  assert.equal(snapPoint({ x: 200, y: 2 }, t, "oval").anchor, undefined);
  const moved = drawingTargets([], [note, { ...oval, x: 200, y: 300 }]);
  const [, end] = arrowEnds(arrow, moved);
  assert.ok(Math.abs(Math.hypot(end.x - 300, end.y - 400) - 100) < 0.001);
  const detached = moveDrawing(arrow, { x: 10, y: 15 }, t, new Set());
  assert.deepEqual(detached, {
    ...arrow,
    from: { x: 10, y: 115 },
    to: { x: 110, y: 115 },
  });
  assert.deepEqual(
    moveDrawing(arrow, { x: 10, y: 15 }, t, new Set(["note", "oval"])),
    arrow,
  );
});
test("Pen sampling keeps the last point within a bounded stroke, resizing is relative to its top-left", () => {
  let points = [{ x: 0, y: 0 }];
  for (let i = 1; i < 2000; i++)
    points = appendPoint(points, { x: i * 3, y: i * 2 }, 1);
  assert.ok(points.length <= MAX_POINTS);
  assert.deepEqual(points.at(-1), { x: 5997, y: 3998 });
  const resized = resizeDrawing(path, { x: 20, y: -20 });
  assert.deepEqual(drawingBounds(resized, new Map()), {
    x: 0,
    y: -20,
    width: 120,
    height: 80,
  });
});

test("Mixed Canvas selections keep relative order and move one step or all the way", () => {
  const layers = canvasLayers(
    [
      { id: "web", z: 1 },
      { id: "files", z: 2 },
    ],
    [note, oval, path],
  );
  assert.deepEqual([...layers.keys()], ["web", "files", "note", "oval", "ink"]);
  const selection = ["note", "files"];
  const next = reorderLayers(layers, selection, "forward")!;
  assert.deepEqual([...next.keys()], ["web", "oval", "files", "note", "ink"]);
  assert.deepEqual(reorderLayers(next, selection, "backward"), layers);
  const front = reorderLayers(layers, selection, "front")!;
  assert.deepEqual([...front.keys()], ["web", "oval", "ink", "files", "note"]);
  assert.equal(reorderLayers(front, selection, "forward"), null);
  const back = reorderLayers(front, selection, "back")!;
  assert.deepEqual([...back.keys()], ["files", "note", "web", "oval", "ink"]);
  assert.equal(reorderLayers(back, selection, "back"), null);
  const clean = cleanDrawings(
    [
      { ...note, z: 1 },
      { ...oval, z: -1 },
    ],
    new Set(),
  );
  assert.deepEqual(clean, [{ ...note, z: 1 }, oval]);
  assert.deepEqual(
    [...canvasLayers([{ id: "web", z: 2 }], clean).keys()],
    ["note", "web", "oval"],
  );
});

test("Canvas overview is transient and can focus a window without moving the board", () => {
  const os = useOS.getState(),
    id = os.open("https://example.com");
  os.chooseUIMode("canvas");
  const camera = { originX: 360, originY: -75, zoom: 0.75 };
  os.setCanvasCamera("hq", camera);
  os.overview();
  assert.equal(effectiveView(useOS.getState()), "overview");
  assert.equal("canvasOverview" in serializeState(useOS.getState()), false);
  os.overview(id);
  assert.equal(effectiveView(useOS.getState()), "canvas");
  assert.equal(useOS.getState().canvasFocusedId, id);
  os.chooseView("overview");
  assert.equal(effectiveView(useOS.getState()), "overview");
  os.chooseView("canvas");
  assert.equal(useOS.getState().navigationMode, "canvas");
  assert.equal(useOS.getState().canvasOverview, false);
  assert.deepEqual(useOS.getState().workspaces[0].canvas?.camera, camera);
});
