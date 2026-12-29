import { t as uiText } from "../../../shared/i18n";
import type { Workspace } from "../../../shared/contracts";
import { AgentPermissionControls } from "./AgentPermissions";
import { WorkspaceBackgroundSettings } from "./WorkspaceBackground";
import { useOS } from "../os/store";
import { ProjectInstructions } from "./CreateProjectDialog";
import { Icon } from "./Icon";
import "../design/workspace-settings.css";

export function WorkspaceSettings({
  workspace,
  onOpenFiles,
}: {
  workspace: Workspace;
  onOpenFiles(): void;
}) {
  return (
    <div
      className="workspace-settings"
      role="region"
      aria-label={uiText("Settings for {0}", workspace.title)}
    >
      <p className="workspace-settings-scope">
        {uiText("These settings apply to") + " "}
        <strong>{workspace.title}</strong>.
      </p>
      <div className="workspace-settings-columns">
        <div>
          <ProjectInstructions
            value={workspace.instructions ?? ""}
            onChange={(value) =>
              useOS.getState().setProjectInstructions(workspace.id, value)
            }
          />
          <WorkspaceBackgroundSettings workspace={workspace} />
          <section className="workspace-files-settings">
            <h2>{uiText("Project files")}</h2>
            <p>
              {uiText("Manage the folder and files connected to this project.")}
            </p>
            <button className="text-button" onClick={onOpenFiles}>
              <Icon name="files" size={16} />
              {" " + uiText("Open project files")}
            </button>
          </section>
        </div>
        <section aria-label={uiText("Agent access for {0}", workspace.title)}>
          <h2>{uiText("Agent access")}</h2>
          <AgentPermissionControls
            key={workspace.id}
            workspaceId={workspace.id}
          />
        </section>
      </div>
    </div>
  );
}
