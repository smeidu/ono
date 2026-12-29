import { t as uiText } from "../../../shared/i18n";
import { useState } from "react";
import type { Workspace } from "../../../shared/contracts";
import { useOS } from "../os/store";
import { WorkspaceIconPicker } from "./WorkspaceIconPicker";

export function WorkspaceWelcome({
  workspace,
  onAction,
}: {
  workspace: Workspace;
  onAction(action: string): void;
}) {
  const [title, setTitle] = useState(workspace.title);
  const update = (icon = workspace.icon ?? "home") => {
    const nextTitle = title.trim() || workspace.title;
    setTitle(nextTitle);
    useOS.getState().updateWorkspace(workspace.id, { title: nextTitle, icon });
  };
  return (
    <div className="empty">
      <div className="monogram">ONO</div>
      <h1>{uiText("Make room for something new.")}</h1>
      <p>
        {uiText(
          "Name your project, choose an icon, then open a website or agent.",
        )}
      </p>
      <div className="workspace-welcome-identity">
        <label>
          {uiText("Project name")}
          <input
            value={title}
            maxLength={120}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => update()}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                update();
                e.currentTarget.blur();
              }
            }}
          />
        </label>
        <WorkspaceIconPicker
          value={workspace.icon ?? "home"}
          onChange={update}
        />
      </div>
      <button className="text-button" onClick={() => onAction("files")}>
        {uiText("Open project files")}
      </button>
      <button className="text-button" onClick={() => onAction("new-web")}>
        {uiText("New Browser Window")}
      </button>
      <button className="text-button" onClick={() => onAction("new-thread")}>
        {uiText("New Agent Window")}
      </button>
    </div>
  );
}
