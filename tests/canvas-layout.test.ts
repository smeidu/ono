import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { useOS } from "../src/renderer/src/os/store";
import {
  canvasGroupKey,
  relatedCanvasWindows,
  organizeCanvas,
  gatherCanvas,
  intersects,
} from "../src/shared/canvas-layout";
import { validPlacement } from "../src/shared/canvas";
import { serializeState } from "../src/shared/persistence";
const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));
function fixture() {
  const s = useOS.getState();
  const a = s.open("https://example.com/a"),
    b = s.open("https://www.example.com/b"),
    c = s.open("https://different.example/a");
  s.chooseUIMode("canvas");
  return { s, a, b, c, ws: useOS.getState().workspaces[0] };
}
test("related windows use website/type metadata without reading document or conversation content", () => {
  const { ws, a, b } = fixture();
  assert.deepEqual(relatedCanvasWindows(ws.windows, a), [a, b]);
  assert.equal(
    canvasGroupKey({ kind: "web", url: "https://www.example.com/path" }),
    canvasGroupKey({ kind: "web", url: "https://example.com/another" }),
  );
  assert.notEqual(
    canvasGroupKey({ kind: "web", url: "http://localhost:3000" }),
    canvasGroupKey({ kind: "web", url: "http://localhost:4000" }),
  );
  assert.deepEqual(relatedCanvasWindows(ws.windows, "foreign"), []);
});
test("gathering and website organization preserve sizes and create non-overlapping placements", () => {
  const { a, b, ws } = fixture(),
    placements = ws.canvas!.placements;
  const gathered = gatherCanvas([a, b, a], placements, { x: 0, y: 0 });
  assert.equal(Object.keys(gathered).length, 2);
  for (const [id, p] of Object.entries(gathered)) {
    assert.ok(validPlacement(p));
    assert.equal(p.width, placements[id].width);
    assert.equal(p.height, placements[id].height);
  }
  const next = organizeCanvas(ws.windows, placements),
    values = Object.values(next);
  assert.deepEqual(
    Object.keys(next).sort(),
    ws.windows.map((w) => w.id).sort(),
  );
  for (let i = 0; i < values.length; i++)
    for (let j = i + 1; j < values.length; j++)
      assert.equal(intersects(values[i], values[j]), false);
  assert.deepEqual(gatherCanvas([a], placements, { x: NaN, y: 0 }), {});
});
test("batch layout changes commit atomically and reject stale/foreign edits without moving other windows", () => {
  const { s, a, b, c, ws } = fixture(),
    p = ws.canvas!.placements;
  const next = gatherCanvas([a, b], p, { x: 1000, y: 2000 });
  const edits = Object.entries(next).map(([id, placement]) => ({
    id,
    placement,
    revision: p[id].revision,
  }));
  assert.equal(s.setCanvasPlacements(ws.id, edits), true);
  const after = serializeState(useOS.getState());
  assert.equal(s.setCanvasPlacements(ws.id, edits), false);
  assert.deepEqual(serializeState(useOS.getState()), after);
  assert.equal(
    s.setCanvasPlacements(ws.id, [
      { id: a, placement: p[a], revision: p[a].revision + 1 },
      { id: "foreign", placement: p[b], revision: 0 },
    ]),
    false,
  );
  assert.deepEqual(serializeState(useOS.getState()), after);
  assert.deepEqual(useOS.getState().workspaces[0].canvas!.placements[c], p[c]);
  assert.equal(
    s.setCanvasPlacements(
      ws.id,
      edits.map((e) => ({
        ...e,
        placement: p[e.id],
        revision: e.revision + 1,
      })),
    ),
    true,
  );
  for (const id of [a, b]) {
    const restored = useOS.getState().workspaces[0].canvas!.placements[id];
    assert.equal(restored.x, p[id].x);
    assert.equal(restored.y, p[id].y);
    assert.equal(restored.revision, p[id].revision + 2);
  }
});
