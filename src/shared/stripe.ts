import type { Workspace } from "./contracts";
import { clampSplitWidth, geometry } from "./geometry";

export const STRIPE_WIDTHS = [1 / 3, 0.5, 2 / 3, 0.8] as const;
export function cycleStripeWidth(value: number, direction = 1) {
  const epsilon = 0.001;
  return direction > 0
    ? (STRIPE_WIDTHS.find((width) => width > value + epsilon) ??
        STRIPE_WIDTHS[0])
    : ([...STRIPE_WIDTHS].reverse().find((width) => width < value - epsilon) ??
        STRIPE_WIDTHS.at(-1)!);
}
export function stripeMap(workspace: Workspace, viewport: number) {
  const g = geometry(
    viewport,
    workspace.windows.length,
    workspace.focusIndex,
    false,
    workspace.splitWidth,
    workspace.windows.findIndex((w) => w.id === workspace.splitAnchorId),
    workspace.windows.map((w) => w.preferredWidth),
  );
  const widths = workspace.windows.map((_, i) => g.width(i));
  const total = Math.max(
    1,
    widths.reduce((sum, width) => sum + width, 0) +
      Math.max(0, widths.length - 1) * g.gap,
  );
  let x = 0;
  const tiles = widths.map((width, i) => {
    const tile = {
      id: workspace.windows[i].id,
      x: x / total,
      width: width / total,
      selected: i === workspace.focusIndex,
    };
    x += width + g.gap;
    return tile;
  });
  const left = Math.max(0, Math.min(total, -g.x(0)));
  const right = Math.max(left, Math.min(total, viewport - g.x(0)));
  return {
    tiles,
    viewport: { x: left / total, width: (right - left) / total },
  };
}
export function nudgeStripeWidth(value: number, direction: number) {
  return clampSplitWidth(Math.round((value + direction * 0.05) * 100) / 100);
}
