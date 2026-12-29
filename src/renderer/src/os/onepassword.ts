import { t as uiText } from "../../../shared/i18n";
import { create } from "zustand";
import type {
  OnePasswordCommand,
  OnePasswordAnchor,
  OnePasswordStatus,
  OnePasswordTarget,
  OnePasswordWindowRequest,
} from "../../../shared/onepassword";
import { useOS } from "./store";
import { closeWindow } from "./close";
import { saveCurrent } from "./session";
import { websiteURL } from "../../../shared/persistence";

export const useOnePassword = create<{
  status?: OnePasswordStatus;
  error?: string;
}>(() => ({}));

export async function sendOnePassword(command: OnePasswordCommand) {
  const status = await window.pagi.onePassword(command);
  useOnePassword.setState({ status, error: undefined });
  return status;
}
export function focusOnePassword(target: OnePasswordTarget, focused: boolean) {
  // Focus traffic must not overwrite a newer settings/status event.
  void window.pagi
    .onePassword({ action: "focus", target, focused })
    .catch(() => {});
}
export async function openOnePassword(
  target?: OnePasswordTarget,
  anchor?: OnePasswordAnchor,
) {
  const status =
    useOnePassword.getState().status ??
    (await sendOnePassword({ action: "status" }));
  if (!status.installed || !status.enabled) {
    useOS.getState().openSettings("passwords");
    return;
  }
  await sendOnePassword({
    action: "open",
    target,
    ...(anchor ? { anchor } : {}),
  });
}

function selectWindow(workspaceId: string, windowId: string) {
  // Also leave Overview in the current workspace; focus() alone keeps it open.
  useOS.getState().switchWorkspace(workspaceId, false);
  useOS.getState().focus(windowId);
  if (useOS.getState().navigationMode === "canvas")
    useOS.getState().setCanvasFocus(windowId);
}

/** Only execute the main-owned, claimed request. Event payloads are notifications. */
export async function operateOnePasswordWindow(
  request: OnePasswordWindowRequest,
) {
  const state = useOS.getState();
  if (state.managementBusy)
    throw Error(uiText("A project change is in progress."));
  const workspace = state.workspaces.find(
    (item) => item.id === request.workspaceId,
  );
  if (!workspace) throw Error(uiText("This project is no longer available."));
  if (request.action === "create") {
    const url = request.url ?? "about:blank";
    if (!websiteURL(url)) throw Error(uiText("Unsupported browser address."));
    if (workspace.windows.length >= 128)
      throw Error(uiText("Close a window before opening more."));
    const windowId = state.open(
      url,
      workspace.id,
      "web",
      request.active !== false,
    );
    if (request.active !== false) selectWindow(workspace.id, windowId);
    await saveCurrent();
    return { windowId };
  }
  const item = workspace.windows.find(
    (item) => item.id === request.windowId && item.kind === "web",
  );
  if (!item) throw Error(uiText("This browser window is no longer available."));
  if (request.action === "select") {
    selectWindow(workspace.id, item.id);
  } else if (request.action === "close") {
    if (!(await closeWindow(item)))
      throw Error(uiText("The browser window was kept open."));
  } else throw Error(uiText("Unknown browser window request."));
  await saveCurrent();
  return { windowId: item.id };
}

export function connectOnePassword() {
  let mounted = true;
  const offStatus = window.pagi.onOnePassword((status) => {
    if (
      status.popup === "unresponsive" &&
      useOnePassword.getState().status?.popup !== "unresponsive"
    )
      useOS
        .getState()
        .setNotice(
          uiText(
            "1Password is not responding. Open ONO → Settings → Password managers. If restarting it does not help, copy the troubleshooting information there.",
          ),
        );
    useOnePassword.setState({ status, error: undefined });
  });
  void sendOnePassword({ action: "status" }).catch(() => {
    if (mounted)
      useOnePassword.setState({
        error: uiText("1Password is unavailable. Reopen ONO to try again."),
      });
  });
  const offRequests = window.pagi.onOnePasswordWindowRequest((incoming) => {
    void (async () => {
      const request = await window.pagi.claimOnePasswordWindowRequest(
        incoming.requestId,
      );
      if (!request || !mounted) return;
      try {
        const result = await operateOnePasswordWindow(request);
        await window.pagi.completeOnePasswordWindowRequest(
          request.requestId,
          result,
        );
      } catch (error) {
        await window.pagi.completeOnePasswordWindowRequest(request.requestId, {
          error:
            error instanceof Error
              ? error.message.slice(0, 300)
              : uiText("Browser window operation failed."),
        });
      }
    })().catch(() => {});
  });
  return () => {
    mounted = false;
    offStatus();
    offRequests();
  };
}
