import { t as uiText } from "../../../shared/i18n";
import type { BrowserWindowState } from "../../../shared/contracts";
import { useOS } from "./store";
import { saveCurrent } from "./session";
import { changePrompt, promptOwner, requestPromptFocus } from "./agent-prompts";
import { errorMessage } from "./errors";

const opening = new Map<string, Promise<BrowserWindowState | undefined>>();
export async function openWorkspaceAgent(
  workspaceId: string,
  source?: BrowserWindowState,
) {
  // Embedded chats add their conversation reference to the view they render.
  // Capture the actual browser record so page ownership is checked against the
  // page, not that presentation-only conversation reference.
  if (source?.kind === "web") {
    const sourceId = source.id;
    const current = useOS
      .getState()
      .workspaces.find((w) => w.id === workspaceId)
      ?.windows.find((w) => w.id === sourceId);
    if (!current || current.kind !== "web" || current.url !== source.url) {
      useOS
        .getState()
        .setNotice(
          uiText("The source page changed. Open its chat and attach it again."),
        );
      return;
    }
    source = { ...current };
  }
  let work = opening.get(workspaceId);
  if (!work) {
    const revision = useOS.getState().navigationRevision;
    work = (async () => {
      await saveCurrent();
      const created = await window.pagi.intelligence({
        action: "workspace-agent",
        workspaceId,
      });
      let state = useOS.getState();
      if (!state.workspaces.some((w) => w.id === workspaceId)) return;
      state.peer(workspaceId, "thread", created.threadId, false);
      state = useOS.getState();
      const item = state.workspaces
        .find((w) => w.id === workspaceId)!
        .windows.find(
          (w) => w.refId === created.threadId && w.kind === "thread",
        )!;
      state.update(item.id, {
        title: uiText("Project Agent"),
        workspaceAgent: true,
      });
      if (
        state.navigationRevision === revision &&
        state.activeWorkspaceId === workspaceId
      )
        state.activateWindow(workspaceId, item.id);
      await saveCurrent();
      return { ...item, workspaceAgent: true };
    })()
      .catch((error) => {
        useOS.getState().setNotice(errorMessage(error));
        return undefined;
      })
      .finally(() => opening.delete(workspaceId));
    opening.set(workspaceId, work);
  }
  const item = await work;
  if (item) {
    const owner = promptOwner(item)!;
    if (source) changePrompt(owner, { source: { ...source } });
    requestPromptFocus(owner);
  }
  return item;
}
