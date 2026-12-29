/** Session-only, bounded by CanvasView. Never written to disk or sent to an agent. */
export const canvasPreviews = new Map<
  string,
  { url: string; src: string; at: number }
>();
export function invalidateCanvasPreview(id: string) {
  canvasPreviews.delete(id);
  window.dispatchEvent(new CustomEvent("ono:canvas-preview", { detail: id }));
}
