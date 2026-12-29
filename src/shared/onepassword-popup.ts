import type { OnePasswordAnchor } from "./onepassword";

/** Constrain extension UI to the host window and its screen's work area.
 * Shell CSS coordinates include Canvas transforms; convert zoom only once. */
export function onePasswordPopupBounds(
  content: OnePasswordAnchor,
  workArea: OnePasswordAnchor,
  zoom: number,
  anchor?: OnePasswordAnchor,
): OnePasswordAnchor {
  const left = Math.max(content.x, workArea.x) + 8;
  const top = Math.max(content.y, workArea.y) + 8;
  const right =
    Math.min(content.x + content.width, workArea.x + workArea.width) - 8;
  const bottom =
    Math.min(content.y + content.height, workArea.y + workArea.height) - 8;
  const width = Math.min(400, Math.max(1, right - left));
  const height = Math.min(600, Math.max(1, bottom - top));
  const valid =
    anchor &&
    [anchor.x, anchor.y, anchor.width, anchor.height].every(Number.isFinite) &&
    anchor.width > 0 &&
    anchor.height > 0 &&
    anchor.x >= 0 &&
    anchor.y >= 0 &&
    (anchor.x + anchor.width) * zoom <= content.width + 1 &&
    (anchor.y + anchor.height) * zoom <= content.height + 1;
  const x = valid
    ? content.x + (anchor.x + anchor.width) * zoom - width
    : right - width;
  const y = valid
    ? content.y + (anchor.y + anchor.height) * zoom + 6
    : top + 40;
  return {
    x: Math.round(Math.max(left, Math.min(x, right - width))),
    y: Math.round(Math.max(top, Math.min(y, bottom - height))),
    width: Math.round(width),
    height: Math.round(height),
  };
}
