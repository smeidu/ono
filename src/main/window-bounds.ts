import type { Rectangle } from "electron";

/** Preserve a normal window's frame, fitting it if its display was removed. */
export function restoredWindowBounds(
  saved: Rectangle,
  workArea: Rectangle,
): Rectangle {
  const width = Math.min(saved.width, workArea.width);
  const height = Math.min(saved.height, workArea.height);
  return {
    x: Math.max(
      workArea.x,
      Math.min(saved.x, workArea.x + workArea.width - width),
    ),
    y: Math.max(
      workArea.y,
      Math.min(saved.y, workArea.y + workArea.height - height),
    ),
    width,
    height,
  };
}
