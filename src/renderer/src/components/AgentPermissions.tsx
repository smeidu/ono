import { t as uiText } from "../../../shared/i18n";
import { useEffect, useState } from "react";
import type {
  AgentPermissions,
  PermissionStatus,
} from "../../../shared/agent-permissions";

export function AgentPermissionControls({
  workspaceId,
}: {
  workspaceId: string;
}) {
  const [status, setStatus] = useState<PermissionStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => {
    let live = true,
      changed = false;
    setStatus(null);
    setError("");
    setNotice("");
    void window.pagi
      .intelligence({ action: "permissions", workspaceId })
      .then((value) => {
        if (live && !changed) setStatus(value);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    const off = window.pagi.onPermissions((e) => {
      if (e.workspaceId === workspaceId && live) {
        changed = true;
        setStatus(e.status);
      }
    });
    return () => {
      live = false;
      off();
    };
  }, [workspaceId]);
  async function update(change: Partial<AgentPermissions>) {
    if (!status || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await window.pagi.intelligence({
        action: "set-permissions",
        workspaceId,
        permissions: { ...status.values, ...change },
        permissionRevision: status.revision,
      });
      setStatus(result);
      setNotice(
        uiText(
          "Access saved. Any active requests in this project were stopped. Send a new request to continue.",
        ),
      );
    } catch (e) {
      setError(String(e));
      try {
        setStatus(
          await window.pagi.intelligence({
            action: "permissions",
            workspaceId,
          }),
        );
      } catch {}
    } finally {
      setBusy(false);
    }
  }
  async function recover() {
    if (!status?.warning || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await window.pagi.intelligence({
        action: "recover-permissions",
        workspaceId,
        permissionRevision: status.revision,
      });
      setStatus(result.status);
      setConfirmReset(false);
      setNotice(
        uiText(
          "Old settings were backed up. Agent tools are off in every project. Enable the access you need, then send a new request.",
        ),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      className="agent-permissions"
      aria-label={uiText("Project agent permissions")}
    >
      <p className="caption">
        {uiText(
          "Applies to agents in this project. Your own browser and Files controls stay available. Earlier conversation messages remain in history.",
        )}
      </p>
      {error && (
        <p role="alert" className="surface-error">
          {error}
        </p>
      )}
      {status?.warning && (
        <p role="alert" className="surface-error">
          {status.warning}
        </p>
      )}
      {status?.warning && (
        <div className="permission-recovery">
          {confirmReset ? (
            <>
              <p className="caption">
                {uiText(
                  "Back up the old settings and reset agent access in all projects? All agent tools will stay off until you enable them. Current requests will stop; conversations and files stay available.",
                )}
              </p>
              <div className="surface-actions">
                <button
                  className="text-button"
                  disabled={busy}
                  onClick={() => void recover()}
                >
                  {uiText("Back up and reset agent access")}
                </button>
                <button
                  className="text-button"
                  disabled={busy}
                  onClick={() => setConfirmReset(false)}
                >
                  {uiText("Keep current settings")}
                </button>
              </div>
            </>
          ) : (
            <button
              className="text-button"
              disabled={busy}
              onClick={() => setConfirmReset(true)}
            >
              {uiText("Recover agent access")}
            </button>
          )}
        </div>
      )}
      <fieldset disabled={!status || busy || !!status.warning}>
        <legend className="sr-only">
          {uiText("Agent access in this project")}
        </legend>
        {(
          [
            [
              "coding",
              uiText("Project coding"),
              uiText(
                "Run commands, builds and tests. Git projects use an isolated copy. Dependency installs and pushes ask first. Requires Read and save file access.",
              ),
            ],
            [
              "pages",
              uiText("Page context"),
              uiText("Read the webpage attached to this conversation."),
            ],
            [
              "web",
              uiText("Web research"),
              uiText("Search, read public webpages, and check weather."),
            ],
            [
              "windows",
              uiText("Project windows"),
              uiText(
                "Open pages and navigate project windows in Execute mode.",
              ),
            ],
            [
              "browserInteraction",
              uiText("Website interaction"),
              uiText(
                "Click, fill and scroll visible controls on project pages. Requires Page context and Project windows. Sends, purchases and destructive actions ask first.",
              ),
            ],
            [
              "banners",
              uiText("Images"),
              uiText(
                "Generate images or create revisions with the configured image model.",
              ),
            ],
          ] as const
        ).map(([key, title, description]) => (
          <label className="agent-permission-row" key={key}>
            <input
              type="checkbox"
              checked={status?.values[key] ?? false}
              onChange={(e) => void update({ [key]: e.target.checked })}
            />
            <span>
              <strong>{title}</strong>
              <small>{description}</small>
            </span>
          </label>
        ))}
        <label className="agent-permission-files">
          <span>
            <strong>{uiText("Project files")}</strong>
            <small>
              {uiText(
                "Use only the folder connected in Files, including new project folders.",
              )}
            </small>
          </span>
          <select
            aria-label={uiText("Agent project file access")}
            value={status?.values.files ?? "none"}
            onChange={(e) =>
              void update({
                files: e.target.value as AgentPermissions["files"],
              })
            }
          >
            <option value="none">{uiText("No access")}</option>
            <option value="read">{uiText("Read only")}</option>
            <option value="write">{uiText("Read and save")}</option>
          </select>
        </label>
      </fieldset>
      <p className="caption" role="status">
        {busy
          ? uiText("Saving access…")
          : notice ||
            (!status
              ? uiText("Loading agent access…")
              : uiText(
                  "Changes stop active requests here. Restoring access does not resend them.",
                ))}
      </p>
    </div>
  );
}
