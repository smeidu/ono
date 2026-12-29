// Shared by the native macOS controls and the renderer's content geometry.
export const WINDOW_BAR_HEIGHT = 48;
export const DEFAULT_SPLIT_WIDTH = 0.5;
export const MIN_SPLIT_WIDTH = 0.3;
export const MAX_SPLIT_WIDTH = 0.8;
export function clampSplitWidth(value: number) {
  return Number.isFinite(value)
    ? Math.max(MIN_SPLIT_WIDTH, Math.min(MAX_SPLIT_WIDTH, value))
    : DEFAULT_SPLIT_WIDTH;
}
// The visible pair is independent of which member owns keyboard focus.
export function splitAnchor(count: number, focus: number, preferred = focus) {
  const last = Math.max(0, count - 2);
  const fallback = Math.max(0, Math.min(focus, last));
  const anchor =
    Number.isInteger(preferred) && preferred >= 0
      ? Math.min(preferred, last)
      : fallback;
  return focus >= anchor && focus <= anchor + 1 ? anchor : fallback;
}
export function geometry(
  viewport: number,
  count: number,
  focus: number,
  full: boolean,
  splitWidth = DEFAULT_SPLIT_WIDTH,
  preferredAnchor?: number,
  preferredWidths: (number | undefined)[] = [],
) {
  const gap = 16;
  const windowWidth = (i: number) =>
    full
      ? viewport
      : Math.max(
          120,
          (viewport - 96) * clampSplitWidth(preferredWidths[i] ?? splitWidth),
        );
  const anchor = splitAnchor(count, focus, preferredAnchor);
  const peek =
    (viewport - windowWidth(anchor) - windowWidth(anchor + 1) - 3 * gap) / 2;
  const positions = [0];
  for (let i = 0; i < count; i++)
    positions.push(positions[i] + windowWidth(i) + gap);
  const focused = Math.max(0, focus);
  const focusOffset = (positions[focused] ?? 0) - (positions[anchor] ?? 0);
  // Center pairs that fit. Wider views retain their own widths; reveal the
  // focused view while letting its neighbors continue beyond the viewport.
  const start = Math.max(
    gap - focusOffset,
    Math.min(peek + gap, viewport - gap - focusOffset - windowWidth(focused)),
  );
  return {
    card: windowWidth(focus),
    width: windowWidth,
    gap,
    peek,
    anchor,
    x: (i: number) =>
      full
        ? (i - focus) * (viewport + gap)
        : count === 1
          ? (viewport - windowWidth(0)) / 2
          : start + positions[i] - positions[anchor],
  };
}

// Invert the actual edge position instead of assuming a fixed drag multiplier:
// centering moves an edge at half speed, while revealing overflow moves it fully.
export function resizeSplitWidth(
  viewport: number,
  count: number,
  index: number,
  splitWidth: number | undefined,
  anchor: number,
  preferredWidths: (number | undefined)[],
  edge: "left" | "right",
  delta: number,
) {
  const direction = edge === "right" ? 1 : -1;
  const widths = [...preferredWidths];
  const edgeAt = (value: number) => {
    widths[index] = value;
    const g = geometry(
      viewport,
      count,
      index,
      false,
      splitWidth,
      anchor,
      widths,
    );
    return direction * (g.x(index) + (edge === "right" ? g.width(index) : 0));
  };
  const value = clampSplitWidth(
    preferredWidths[index] ?? splitWidth ?? DEFAULT_SPLIT_WIDTH,
  );
  const target = edgeAt(value) + direction * delta;
  if (target <= edgeAt(MIN_SPLIT_WIDTH)) return MIN_SPLIT_WIDTH;
  if (target >= edgeAt(MAX_SPLIT_WIDTH)) return MAX_SPLIT_WIDTH;
  let low = MIN_SPLIT_WIDTH,
    high = MAX_SPLIT_WIDTH;
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2;
    if (edgeAt(mid) < target) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}
