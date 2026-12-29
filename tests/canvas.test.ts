import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CAMERA,
  worldToViewport,
  viewportToWorld,
  panBy,
  zoomAt,
  fitBounds,
  normalizeCanvas,
  connectionEnds,
  nextPlacement,
  validCamera,
  canvasScreenLayout,
} from "../src/shared/canvas";
import { serializeState, validateSaved } from "../src/shared/persistence";
import { useOS } from "../src/renderer/src/os/store";
const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));
test("Canvas coordinates round trip and pointer anchors survive clamped zoom", () => {
  for (const zoom of [0.15, 0.3, 1, 2])
    for (const point of [
      { x: -500, y: 77 },
      { x: 0, y: 0 },
      { x: 5555, y: -987 },
    ]) {
      const c = { originX: -231, originY: 448, zoom };
      const mapped = viewportToWorld(worldToViewport(point, c), c);
      assert.ok(Math.abs(mapped.x - point.x) < 1e-8);
      assert.ok(Math.abs(mapped.y - point.y) < 1e-8);
      const p = { x: 600, y: 350 },
        anchor = viewportToWorld(p, c),
        next = zoomAt(c, p, zoom * 20);
      assert.deepEqual(viewportToWorld(p, next), anchor);
      assert.equal(panBy(c, { x: 32, y: -48 }).originX, c.originX - 32 / zoom);
    }
  assert.deepEqual(zoomAt(DEFAULT_CAMERA, { x: 0, y: 0 }, NaN), DEFAULT_CAMERA);
});
test("Fit handles empty, negative, degenerate viewports and large layouts", () => {
  assert.deepEqual(fitBounds([], { width: 800, height: 600 }), DEFAULT_CAMERA);
  for (const size of [
    { width: 0, height: 0 },
    { width: 100, height: 100 },
    { width: 1800, height: 900 },
  ]) {
    assert.ok(
      validCamera(
        fitBounds([{ x: -10000, y: -20000, width: 500, height: 300 }], size),
      ),
    );
  }
  const c = fitBounds([{ x: -300, y: -200, width: 500, height: 300 }], {
    width: 1000,
    height: 700,
  });
  const p = worldToViewport({ x: -300, y: -200 }, c);
  assert.ok(p.x >= 48 && p.y >= 48);
});
test("Migration preserves content identities and independent creation, pin and stacking order", () => {
  const s = useOS.getState(),
    a = s.open("https://example.com/a"),
    b = s.open("https://example.com/b");
  s.chooseUIMode("canvas");
  const ws = useOS.getState().workspaces[0];
  assert.deepEqual(
    ws.windows.map((w) => w.id),
    [a, b],
  );
  const sequences = new Map(ws.windows.map((w) => [w.id, w.createdSequence]));
  const p = ws.canvas!.placements[a];
  assert.ok(
    s.setCanvasPlacement(ws.id, a, { ...p, x: -200, z: 100 }, p.revision),
  );
  assert.equal(
    s.setCanvasPlacement(ws.id, a, { ...p, x: 999 }, p.revision),
    false,
  );
  s.pin(b);
  assert.deepEqual(
    useOS.getState().workspaces[0].windows.map((w) => w.id),
    [b, a],
  );
  assert.ok(
    useOS
      .getState()
      .workspaces[0].windows.every(
        (w) => w.createdSequence === sequences.get(w.id),
      ),
  );
  const saved = serializeState(useOS.getState());
  const restored = validateSaved(JSON.parse(JSON.stringify(saved)));
  assert.equal(restored.navigationMode, "canvas");
  assert.equal(restored.workspaces[0].canvas!.placements[a].x, -200);
  s.chooseUIMode("sidebar");
  s.chooseUIMode("workspace");
  assert.equal(useOS.getState().workspaces[0].canvas!.placements[a].x, -200);
});
test("Damaged Canvas repairs only layout; invalid and cross-workspace connections are removed", () => {
  const s = useOS.getState(),
    id = s.open("https://example.com");
  s.chooseUIMode("canvas");
  const saved = serializeState(useOS.getState());
  const bad: any = structuredClone(saved);
  bad.workspaces[0].canvas.placements[id].x = Infinity;
  bad.workspaces[0].canvas.camera.zoom = 0;
  bad.workspaces[0].canvas.relationships = [
    { id: "bad", from: id, to: "other-workspace", kind: "source-for" },
  ];
  const next = validateSaved(bad).workspaces[0];
  assert.equal(next.windows[0].id, id);
  assert.equal(next.windows[0].url, "https://example.com");
  assert.ok(Number.isFinite(next.canvas!.placements[id].x));
  assert.ok(validCamera(next.canvas!.camera));
  assert.equal(next.canvas!.relationships.length, 0);
  assert.equal(normalizeCanvas(next), next);
});
test("Close cleans geometry and connections, focus returns to Canvas, content moves never accept foreign IDs", () => {
  const s = useOS.getState(),
    a = s.open("https://example.com/a"),
    b = s.open("https://example.com/b");
  s.chooseUIMode("canvas");
  s.connectCanvas("hq", { id: "rel", from: a, to: b, kind: "source-for" });
  s.setCanvasFocus(a);
  s.close(a);
  const ws = useOS.getState().workspaces[0];
  assert.equal(useOS.getState().canvasFocusedId, null);
  assert.equal(ws.canvas!.placements[a], undefined);
  assert.equal(ws.canvas!.relationships.length, 0);
  assert.equal(
    s.setCanvasPlacement("missing", b, ws.canvas!.placements[b]),
    false,
  );
});
test("Connections remain finite at coincident centers and touch rectangle boundaries", () => {
  const a = { x: -200, y: 50, width: 600, height: 400 },
    b = { x: 1000, y: 100, width: 720, height: 500 };
  const [from, to] = connectionEnds(a, b);
  assert.equal(from.x, a.x + a.width);
  assert.equal(to.x, b.x);
  assert.ok(
    connectionEnds(a, a).every(
      (p) => Number.isFinite(p.x) && Number.isFinite(p.y),
    ),
  );
  const p = nextPlacement([]),
    next = nextPlacement([p], p);
  assert.ok(next.x >= p.x + p.width + 32);
});
test("Live presentation and operator safe areas never overlap on desktop and small screens", () => {
  for (const width of [700, 1000, 1280, 1920]) {
    const l = canvasScreenLayout(width, 800, true);
    assert.ok(
      l.live.x + l.live.width <= l.operator.x ||
        l.live.y + l.live.height <= l.operator.y,
    );
    assert.ok(l.live.width > 300 && l.live.height > 180);
    if (width >= 1000) {
      assert.equal(l.live.y, l.operator.y);
      assert.equal(l.live.height, l.operator.height);
    }
  }
});
