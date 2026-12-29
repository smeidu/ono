import { randomUUID } from "node:crypto";
import {
  liveState,
  savedChange,
  type WorkspaceChange,
} from "../shared/workspace-management";
import { WorkspaceSession } from "./workspace-session";
import { AgentRuntime } from "./agent";
import { ContentFolders, validId } from "./content-folders";

/** Trusted UI entry point only. Never offered to provider tools. */
export class WorkspaceManager {
  private confirmations = new Map<
    string,
    { workspaceId: string; title: string; revision: string; expires: number }
  >();
  constructor(
    private session: WorkspaceSession,
    private agent: AgentRuntime,
    private folders: ContentFolders,
    private changed: () => void,
  ) {}
  private selection?: ReturnType<ContentFolders["inspectFolder"]>;
  selectProjectFolder(path?: string) {
    if (!path) {
      this.selection = undefined;
      return null;
    }
    this.selection = this.folders.inspectFolder(path);
    const { path: canonical, token } = this.selection;
    return { path: canonical, token };
  }
  createProject(
    input: {
      title: string;
      instructions?: string;
      folderToken?: string;
      files?: import("../shared/agent-permissions").AgentPermissions["files"];
    },
    revision: string,
  ) {
    this.session.check(revision);
    const state = this.session.load().state;
    if (!state || state.workspaces.length >= 32)
      throw Error("ONO supports up to 32 projects.");
    if (
      typeof input.title !== "string" ||
      !input.title.trim() ||
      input.title.length > 120 ||
      (input.instructions !== undefined &&
        (typeof input.instructions !== "string" ||
          input.instructions.length > 2000))
    )
      throw Error("Invalid project details");
    if (
      input.folderToken !== undefined &&
      (!this.selection || this.selection.token !== input.folderToken)
    )
      throw Error("The selected folder changed. Choose it again.");
    const id = randomUUID();
    const title = input.title.trim();
    state.workspaces.push({
      id,
      title,
      icon: "files",
      instructions: input.instructions?.trim(),
      windows: [],
      focusIndex: -1,
      layoutMode: "half",
      priorLayout: "half",
      overviewQuery: "",
      selection: [],
    });
    state.activeWorkspaceId = id;
    if (state.navigationMode === "sidebar") state.expandedWorkspaceIds.push(id);
    const access =
      input.files === undefined
        ? undefined
        : this.agent.prepareProjectAccess(id, input.files);
    const result = this.folders.addProject(
      id,
      title,
      input.folderToken ? this.selection : undefined,
      (change) =>
        this.session.commit(
          state,
          access ? [change, access.change] : [change],
          revision,
        ),
    );
    access?.accept();
    this.selection = undefined;
    this.changed();
    return result;
  }
  prepareDelete(ws: string, revision: string) {
    this.session.check(revision);
    const state = this.session.load().state;
    const w = state?.workspaces.find((w) => w.id === ws);
    if (!w) throw new Error("Project no longer exists");
    if (state!.workspaces.length === 1)
      throw new Error("The last project cannot be deleted");
    this.confirmations.clear();
    const confirmationId = randomUUID();
    this.confirmations.set(confirmationId, {
      workspaceId: ws,
      title: w.title,
      revision,
      expires: Date.now() + 120000,
    });
    return { confirmationId, title: w.title };
  }
  apply(change: WorkspaceChange, snapshot: unknown, revision: string) {
    this.session.check(revision);
    if (!change || !validId(change.workspaceId))
      throw new Error("Invalid workspace change");
    const state = liveState(snapshot),
      known = this.session.ids();
    this.session.assertWindowOwners(state);
    if (
      state.workspaces.length !== known.size ||
      state.workspaces.some((w) => !known.has(w.id))
    )
      throw new Error(
        "Project list changed. Reopen this control and try again.",
      );
    const from = state.workspaces.find((w) => w.id === change.workspaceId);
    if (!from) throw new Error("Unknown project");
    if (change.action === "delete") {
      const confirmation = this.confirmations.get(change.confirmationId);
      this.confirmations.delete(change.confirmationId);
      if (
        !confirmation ||
        confirmation.workspaceId !== from.id ||
        confirmation.title !== from.title ||
        confirmation.revision !== revision ||
        confirmation.expires < Date.now()
      )
        throw new Error(
          "Deletion confirmation expired or changed. Review the project name again.",
        );
      const next = savedChange(state, change);
      this.agent.cancelWorkspace(
        from.id,
        "Cancelled because this project is being deleted. Exported files stay in the content folder.",
      );
      const changes = [
        ...this.agent.deletionChanges(from.id),
        this.folders.removal(from.id),
      ];
      const result = this.session.commit(next, changes, revision, from.id);
      this.agent.forgetWorkspace(from.id);
      this.folders.forgetSaved(from.id);
      this.changed();
      return result;
    }
    if (
      change.action !== "move" ||
      !validId(change.destinationId) ||
      !validId(change.windowId) ||
      !known.has(change.destinationId)
    )
      throw new Error("Invalid destination");
    const item = from.windows.find((w) => w.id === change.windowId);
    if (!item) throw new Error("Window no longer exists");
    const plan = this.agent.planMove(from.id, change.destinationId, item);
    const result = this.session.commit(
      savedChange(state, change, plan.moved),
      plan.changes,
      revision,
      undefined,
      plan.moved,
    );
    plan.accept();
    this.changed();
    return { ...result, moved: plan.moved };
  }
}
