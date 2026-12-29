import { t as uiText } from "../../../shared/i18n";
import { serializeState, SESSION_VERSION } from "../../../shared/persistence";
import type { WorkspaceChange } from "../../../shared/workspace-management";
import { useOS } from "./store";
import { guardDocuments } from "./close";
import { errorMessage } from "./errors";

let ready = false,
  readOnly = false,
  lastSaved = "";
let saving: Promise<void> = Promise.resolve();
export function saveCurrent() {
  saving = saving
    .catch(() => {})
    .then(async () => {
      if (!ready || readOnly || useOS.getState().managementBusy) return;
      const value = serializeState(useOS.getState()),
        raw = JSON.stringify(value);
      if (raw !== lastSaved) {
        await window.pagi.saveState(value);
        lastSaved = raw;
      }
    });
  return saving;
}
export async function initializePersistence() {
  const { state, warning, recovery } = await window.pagi.loadState();
  if (state) useOS.getState().hydrate(state);
  readOnly = !!warning;
  useOS.setState({
    storageRecovery: recovery ?? null,
    onboardingOpen: !warning && useOS.getState().onboarding === "pending",
  });
  if (warning) useOS.getState().setNotice(warning, true);
  ready = true;
  // Register initial HQ ownership before the first agent request.
  await saveCurrent();
  return useOS.subscribe(() => {
    void saveCurrent().catch((error) => {
      if (!useOS.getState().notice.includes(uiText("could not be saved")))
        useOS
          .getState()
          .setNotice(
            uiText(
              "Project changes could not be saved. Keep the app open and try again. {0}",
              errorMessage(error),
            ),
            true,
          );
    });
  });
}
export async function saveUpdateCheckpoint() {
  if (!ready || readOnly || useOS.getState().managementBusy)
    throw Error(
      uiText(
        "Project saving is unavailable. Keep ONO open and resolve the storage issue before updating.",
      ),
    );
  await saveCurrent();
  if (readOnly || useOS.getState().managementBusy)
    throw Error(
      uiText(
        "A project change is still being saved. Please try restarting again.",
      ),
    );
  return serializeState(useOS.getState());
}
export async function createProject(
  title: string,
  instructions: string,
  folderToken?: string,
  files?: import("../../../shared/agent-permissions").AgentPermissions["files"],
) {
  await saveCurrent();
  if (!ready || readOnly || useOS.getState().managementBusy)
    throw Error(
      uiText("Project storage is unavailable. Check your storage settings."),
    );
  useOS.setState({ managementBusy: true });
  try {
    const result = await window.pagi.workspace({
      action: "create-project",
      title,
      instructions,
      folderToken,
      files,
    });
    const state: import("../../../shared/persistence").SavedState =
      result.state;
    const project = state.workspaces.find(
      (w) => w.id === state.activeWorkspaceId,
    )!;
    const os = useOS.getState();
    os.newWorkspace(project);
    if (os.navigationMode !== "canvas") os.overview();
    if (result.warning) {
      readOnly = true;
      useOS.setState({ storageRecovery: result.recovery });
      os.setNotice(result.warning, true);
    }
  } finally {
    useOS.setState({ managementBusy: false });
  }
}
export async function prepareWorkspaceDeletion(workspaceId: string) {
  await saveCurrent();
  return window.pagi.workspace({ action: "prepare-delete", workspaceId });
}
export async function manageWorkspace(change: WorkspaceChange) {
  if (useOS.getState().managementBusy)
    throw new Error(uiText("A project change is already being saved"));
  if (change.action === "delete" && !(await guardDocuments(change.workspaceId)))
    return false;
  await saveCurrent();
  useOS.setState({ managementBusy: true });
  try {
    const result = await window.pagi.workspace({
      action: "change",
      change,
      state: {
        version: SESSION_VERSION,
        navigationMode: useOS.getState().navigationMode,
        sidebarWidth: useOS.getState().sidebarWidth,
        expandedWorkspaceIds: useOS.getState().expandedWorkspaceIds,
        theme: useOS.getState().theme,
        onboarding: useOS.getState().onboarding,
        einkWebApps: useOS.getState().einkWebApps,
        searchEngine: useOS.getState().searchEngine,
        activeWorkspaceId: useOS.getState().activeWorkspaceId,
        workspaces: useOS.getState().workspaces,
      },
    });
    useOS.getState().applyWorkspaceChange(change, result.moved);
    useOS
      .getState()
      .setNotice(
        result.warning ??
          (change.action === "delete"
            ? uiText(
                "Project deleted. Its content folder and exported files are still on disk.",
              )
            : uiText(
                "Window moved. The destination’s agent access applies; no request was started.",
              )),
        !!result.warning,
      );
    if (result.warning) {
      readOnly = true;
      useOS.setState({ storageRecovery: result.recovery ?? null });
    }
    return true;
  } finally {
    useOS.setState({ managementBusy: false });
  }
}
export async function recoverWorkspaces() {
  if (useOS.getState().managementBusy || !(await guardDocuments()))
    return false;
  useOS.setState({ managementBusy: true });
  try {
    const result = await window.pagi.workspace({ action: "recover" });
    useOS.getState().hydrate(result.state);
    useOS.setState({ closed: [], storageRecovery: null });
    readOnly = false;
    lastSaved = JSON.stringify(serializeState(useOS.getState()));
    useOS
      .getState()
      .setNotice(
        uiText(
          "Project saving is restored. A backup of the original session was preserved. No requests were replayed.",
        ),
      );
    return true;
  } finally {
    useOS.setState({ managementBusy: false });
  }
}
