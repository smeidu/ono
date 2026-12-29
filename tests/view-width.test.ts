import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { useOS } from "../src/renderer/src/os/store";
import {
  geometry,
  clampSplitWidth,
  resizeSplitWidth,
} from "../src/shared/geometry";
import { serializeState, validateSaved } from "../src/shared/persistence";

const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));
const current = () => useOS.getState().workspaces[0];

test("per-view widths survive restart, pinning and reopening without altering other views", () => {
  const s = useOS.getState(),
    a = s.open("https://a.example"),
    b = s.open("https://b.example");
  s.setWindowWidth(a, 0.35);
  s.setWindowWidth(b, 0.46);
  s.pin(b);
  s.peer("hq", "thread", "thread-a");
  const thread = current().windows.find((w) => w.kind === "thread")!;
  s.setWindowWidth(thread.id, 0.4);
  s.close(thread.id);
  s.reopen();
  assert.equal(
    current().windows.find((w) => w.kind === "thread")?.preferredWidth,
    0.4,
  );
  s.hydrate(JSON.parse(JSON.stringify(serializeState(useOS.getState()))));
  assert.equal(current().windows.find((w) => w.id === a)?.preferredWidth, 0.35);
  assert.equal(current().windows.find((w) => w.id === b)?.preferredWidth, 0.46);
  assert.equal(current().splitWidth, 0.5);
  const saved = serializeState(useOS.getState());
  saved.workspaces[0].windows[0].preferredWidth = NaN;
  assert.equal(
    validateSaved(saved).workspaces[0].windows[0].preferredWidth,
    undefined,
  );
});

test("reset one view uses its workspace default; apply-all changes only the chosen workspace", () => {
  const s = useOS.getState(),
    a = s.open("https://a.example"),
    b = s.open("https://b.example");
  s.setSplitWidth(0.41);
  s.setWindowWidth(a, 0.32);
  s.setWindowWidth(b, 0.48);
  s.setWindowWidth(a);
  assert.equal(
    current().windows.find((w) => w.id === a)?.preferredWidth,
    undefined,
  );
  assert.equal(current().windows.find((w) => w.id === b)?.preferredWidth, 0.48);
  s.newWorkspace();
  const other = useOS.getState().activeWorkspaceId;
  s.setSplitWidth(0.51);
  s.setSplitWidth(0.38, "hq");
  assert.equal(current().splitWidth, 0.38);
  assert.ok(current().windows.every((w) => w.preferredWidth === undefined));
  assert.equal(
    useOS.getState().workspaces.find((w) => w.id === other)?.splitWidth,
    0.51,
  );
  s.setSplitWidth(0.5, "hq");
  assert.equal(current().splitWidth, 0.5);
});

test("mixed widths stay adjacent, centered and stable as focus changes in a split pair", () => {
  for (const viewport of [700, 1280, 2560, 5000]) {
    const widths = [0.35, 0.5, 0.42, 0.3];
    const left = geometry(viewport, 4, 0, false, 0.5, 0, widths);
    const right = geometry(viewport, 4, 1, false, 0.5, 0, widths);
    assert.ok(left.width(0) < left.width(1));
    assert.ok(left.x(0) >= 0);
    assert.ok(left.x(1) + left.width(1) <= viewport);
    assert.ok(Math.abs(left.x(1) - left.x(0) - left.width(0) - 16) < 0.001);
    assert.ok(
      Math.abs(left.x(0) - (viewport - left.x(1) - left.width(1))) < 0.001,
    );
    for (let i = 0; i < 4; i++) {
      assert.equal(left.x(i), right.x(i));
      assert.equal(left.width(i), right.width(i));
    }
    const full = geometry(viewport, 4, 1, true, 0.5, 0, widths);
    assert.equal(full.width(1), viewport);
  }
});

test("wide panes retain independent widths and reveal the focused pane without reordering", () => {
  for (const viewport of [700, 1280, 2560, 5000]) {
    for (const widths of [
      [0.8, 0.5],
      [0.5, 0.8],
      [0.7, 0.8],
      [0.8, 0.8],
    ]) {
      const left = geometry(viewport, 2, 0, false, 0.5, 0, widths);
      const right = geometry(viewport, 2, 1, false, 0.5, 0, widths);
      for (const [focused, g] of [left, right].entries()) {
        assert.ok(g.x(focused) >= 16 - 0.001);
        assert.ok(g.x(focused) + g.width(focused) <= viewport - 16 + 0.001);
        assert.ok(Math.abs(g.x(1) - g.x(0) - g.width(0) - g.gap) < 0.001);
        assert.equal(g.anchor, 0);
        widths.forEach((width, i) =>
          assert.equal(g.width(i), (viewport - 96) * width),
        );
      }
      assert.ok(left.x(1) + left.width(1) > viewport);
      assert.ok(right.x(0) < 0);
      assert.equal(left.width(0), right.width(0));
      assert.equal(left.width(1), right.width(1));
    }
  }
});

test("resizing follows the pointer through centered and overflowing layouts on either inner edge", () => {
  const viewport = 1512;
  for (const [index, edge] of [
    [0, "right"],
    [1, "left"],
  ] as const) {
    for (const neighbor of [0.3, 0.5, 0.8]) {
      const widths = index === 0 ? [0.5, neighbor] : [neighbor, 0.5];
      const start = geometry(viewport, 2, index, false, 0.5, 0, widths);
      const startEdge =
        start.x(index) + (edge === "right" ? start.width(index) : 0);
      for (const target of [0.3, 0.4, 0.7, 0.8]) {
        const next = [...widths];
        next[index] = target;
        const end = geometry(viewport, 2, index, false, 0.5, 0, next);
        const endEdge =
          end.x(index) + (edge === "right" ? end.width(index) : 0);
        const actual = resizeSplitWidth(
          viewport,
          2,
          index,
          0.5,
          0,
          widths,
          edge,
          endEdge - startEdge,
        );
        assert.ok(
          Math.abs(actual - target) < 0.000001,
          `${index} ${neighbor} ${target}: ${actual}`,
        );
        assert.ok(endEdge >= 16 && endEdge <= viewport - 16);
      }
    }
  }
});

test("wide width preferences persist across restart, reset and workspace defaults", () => {
  const s = useOS.getState();
  const a = s.open("https://a.example"),
    b = s.open("https://b.example");
  s.setWindowWidth(a, 0.8);
  s.setWindowWidth(b, 0.7);
  s.hydrate(JSON.parse(JSON.stringify(serializeState(useOS.getState()))));
  assert.equal(current().windows.find((w) => w.id === a)?.preferredWidth, 0.8);
  assert.equal(current().windows.find((w) => w.id === b)?.preferredWidth, 0.7);
  s.setWindowWidth(a, 1);
  assert.equal(current().windows.find((w) => w.id === a)?.preferredWidth, 0.8);
  s.setWindowWidth(a);
  assert.equal(
    current().windows.find((w) => w.id === a)?.preferredWidth,
    undefined,
  );
  assert.equal(current().windows.find((w) => w.id === b)?.preferredWidth, 0.7);
  s.setSplitWidth(0.75);
  s.hydrate(JSON.parse(JSON.stringify(serializeState(useOS.getState()))));
  assert.equal(current().splitWidth, 0.75);
  assert.ok(current().windows.every((w) => w.preferredWidth === undefined));
  assert.equal(clampSplitWidth(-1), 0.3);
  assert.equal(clampSplitWidth(Infinity), 0.5);
});

test("closing a view settles directly but the next intentional navigation animates", () => {
  const s = useOS.getState(),
    a = s.open("https://a.example");
  s.open("https://b.example");
  s.open("https://c.example");
  s.close(a);
  assert.equal(
    useOS.getState().directNavigationRevision,
    useOS.getState().navigationRevision,
  );
  s.step(-1);
  assert.notEqual(
    useOS.getState().directNavigationRevision,
    useOS.getState().navigationRevision,
  );
  s.close();
  assert.equal(
    useOS.getState().directNavigationRevision,
    useOS.getState().navigationRevision,
  );
  s.chooseView("full");
  assert.notEqual(
    useOS.getState().directNavigationRevision,
    useOS.getState().navigationRevision,
  );
});
