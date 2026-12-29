import { useState } from "react";
import type { CanvasPlacement } from "../../../shared/canvas";
import { cleanDrawings, type Drawing } from "../../../shared/canvas-drawings";
import { t } from "../../../shared/i18n";
import { useOS } from "./store";

type Frames = Record<string, CanvasPlacement>;
type Edit = {
  frames: Frames;
  expected: Record<string, number>;
  drawings?: Drawing[];
};
type History = { undo: Edit[]; redo: Edit[] };

/** One local history for windows and ink. Never roll back tabs, camera or agent state. */
export function useCanvasHistory(project: string) {
  const [history, setHistory] = useState<History>({ undo: [], redo: [] });
  const board = () =>
    useOS.getState().workspaces.find((w) => w.id === project)?.canvas;
  const snapshot = (frames: Frames, drawings?: Drawing[]): Edit => ({
    frames,
    drawings,
    expected: Object.fromEntries(
      Object.entries(frames).map(([id, p]) => [id, p.revision + 1]),
    ),
  });
  const remember = (edit: Edit) =>
    setHistory((h) => ({ undo: [...h.undo.slice(-29), edit], redo: [] }));
  function write(
    next: Frames,
    expected: Record<string, number>,
    drawings?: Drawing[],
  ) {
    const os = useOS.getState();
    if (
      os.setCanvasPlacements(
        project,
        Object.entries(next).map(([id, placement]) => ({
          id,
          placement,
          revision: expected[id],
        })),
        drawings,
      )
    )
      return true;
    os.setNotice(
      drawings && !Object.keys(next).length
        ? t(
            "This drawing exceeds the canvas limits. Try a shorter stroke or remove an item.",
          )
        : t(
            "This layout changed while you were arranging it. The newer positions were kept.",
          ),
    );
    return false;
  }
  function applyLayout(next: Frames, before?: Frames, drawings?: Drawing[]) {
    const canvas = board();
    if (!canvas || (!Object.keys(next).length && !drawings)) return false;
    const frames =
      before ??
      Object.fromEntries(
        Object.keys(next).map((id) => [id, canvas.placements[id]]),
      );
    const edit = snapshot(
      frames,
      drawings ? (canvas.drawings ?? []) : undefined,
    );
    const revisions = Object.fromEntries(
      Object.entries(frames).map(([id, p]) => [id, p.revision]),
    );
    if (!write(next, revisions, drawings)) return false;
    remember(edit);
    return true;
  }
  function travel(direction: keyof History) {
    const edit = history[direction].at(-1),
      canvas = board();
    if (!edit || !canvas) return;
    const reverse = direction === "undo" ? "redo" : "undo";
    // A window may have closed while its connector was in history.
    const drawings =
      edit.drawings &&
      cleanDrawings(edit.drawings, new Set(Object.keys(canvas.placements)));
    const remaining = history[direction].slice(0, -1);
    if (!write(edit.frames, edit.expected, drawings)) {
      setHistory({ ...history, [direction]: remaining });
      return;
    }
    const ids = Object.keys(edit.frames);
    const inverse = snapshot(
      Object.fromEntries(ids.map((id) => [id, canvas.placements[id]])),
      drawings ? (canvas.drawings ?? []) : undefined,
    );
    for (const id of ids) {
      const index = remaining.findLastIndex(
        (prior) => prior.expected[id] !== undefined,
      );
      if (index < 0) continue;
      const prior = remaining[index];
      // Only chain consecutive local moves. A newer agent layout between
      // them must still trip the stale revision check on the next undo.
      if (
        direction === "undo" &&
        prior.expected[id] !== edit.frames[id].revision
      )
        continue;
      remaining[index] = {
        ...prior,
        expected: { ...prior.expected, [id]: edit.expected[id] + 1 },
      };
    }
    setHistory({
      [direction]: remaining,
      [reverse]: [...history[reverse], inverse],
    } as History);
  }
  return {
    applyLayout,
    travel,
    canUndo: !!history.undo.length,
    canRedo: !!history.redo.length,
    undoLayout: !!Object.keys(history.undo.at(-1)?.frames ?? {}).length,
    // Persist typing immediately. One editing session is a single undo step.
    saveText: (drawings: Drawing[]) => write({}, {}, drawings),
    rememberText: (before: Drawing[]) => remember(snapshot({}, before)),
  };
}
