import type { BrowserWindowState } from "../../../shared/contracts";
import { useOS } from "./store";
export const documentGuards = new Map<
  string,
  (options?: { allowFocus: boolean }) => Promise<boolean>
>();
export async function guardDocuments(workspaceId?: string) {
  const items = useOS
    .getState()
    .workspaces.filter((w) => !workspaceId || w.id === workspaceId)
    .flatMap((w) => w.windows);
  for (const item of items) {
    const guard = documentGuards.get(item.id);
    if (guard && !(await guard())) return false;
  }
  return true;
}
export async function closeWindow(
  item: BrowserWindowState,
  allowed: () => Promise<boolean> = async () => true,
  allowFocus = true,
) {
  try {
    const guard = documentGuards.get(item.id);
    if (guard && !(await guard({ allowFocus }))) return false;
    if (!(await allowed())) return false;
    if (
      item.kind === "thread" &&
      item.refId &&
      !(await window.pagi.intelligence({
        action: "confirm-close-pi",
        workspaceId: item.workspaceId,
        threadId: item.refId,
      }))
    )
      return false;
    if (item.kind === "web")
      await window.pagi.intelligence({
        action: "cancel-browser",
        workspaceId: item.workspaceId,
        browserWindowId: item.id,
      });
    else if (item.kind === "thread")
      await window.pagi.intelligence({
        action: "cancel",
        workspaceId: item.workspaceId,
        threadId: item.browserThreadId ?? item.refId,
      });
    if (item.kind === "artifact")
      await window.pagi.intelligence({
        action: "cancel-artifact",
        workspaceId: item.workspaceId,
        artifactId: item.refId,
      });
    if (!(await allowed())) return false;
    useOS.getState().close(item.id, item.workspaceId);
    return true;
  } catch (e) {
    useOS.getState().setNotice(String(e));
    return false;
  }
}
