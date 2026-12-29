import type { AgentPermissions } from "../../../shared/agent-permissions";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../../shared/i18n";
import { createProject } from "../os/session";
import { errorMessage } from "../os/errors";
import { Icon } from "./Icon";
import "../design/projects.css";

export function ProjectInstructions({
  value,
  onChange,
}: {
  value: string;
  onChange(value: string): void;
}) {
  return (
    <label className="project-instructions">
      <span>{t("Project instructions")}</span>
      <textarea
        rows={3}
        maxLength={2000}
        value={value}
        placeholder={t("For example, write in German and use euros.")}
        onChange={(event) => onChange(event.target.value)}
      />
      <small>
        {t("Sent to the selected model with agent requests in this project.")}
      </small>
    </label>
  );
}

export function CreateProjectDialog({ onClose }: { onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [folder, setFolder] = useState<{ path: string; token: string } | null>(
    null,
  );
  type Access = AgentPermissions["files"];
  const [defaults, setDefaults] = useState<Access>();
  const [choice, setChoice] = useState<Access>();
  const files = choice ?? (folder && defaults === "write" ? "read" : defaults);
  useEffect(() => {
    let live = true;
    window.pagi
      .workspace({ action: "project-file-access" })
      .then((value) => {
        if (live) setDefaults(value);
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    const dialog = ref.current!;
    document
      .querySelectorAll<HTMLElement>("[popover]:popover-open")
      .forEach((el) => el.hidePopover());
    dialog.showModal();
    dialog.querySelector("input")?.focus();
    return () => dialog.close();
  }, []);
  function cancel() {
    if (busy) return;
    if (folder)
      void window.pagi
        .workspace({ action: "discard-project-folder" })
        .catch(() => {});
    onClose();
  }
  async function pick() {
    setBusy(true);
    setError("");
    try {
      const chosen = await window.pagi.workspace({
        action: "pick-project-folder",
      });
      if (!chosen) return;
      setFolder(chosen);
      if (!title.trim() || title === folder?.path.split("/").pop())
        setTitle(chosen.path.split("/").pop().slice(0, 120));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (!title.trim() || busy || !files) return;
    setError("");
    setBusy(true);
    try {
      await createProject(
        title.trim(),
        instructions.trim(),
        folder?.token,
        files,
      );
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className="create-project"
      aria-labelledby="create-project-title"
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <header>
          <h1 id="create-project-title">{t("Create project")}</h1>
          <button
            type="button"
            disabled={busy}
            aria-label={t("Close")}
            onClick={cancel}
          >
            <Icon name="close" />
          </button>
        </header>
        <label>
          {t("Project name")}
          <span className="project-name-input">
            <Icon name="files" />
            <input
              required
              maxLength={120}
              placeholder={t("Copenhagen trip")}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </span>
        </label>
        <section>
          <h2>{t("Source folder")}</h2>
          <div className="project-source">
            {folder ? (
              <>
                <button
                  type="button"
                  className="project-path"
                  disabled={busy}
                  onClick={() => void pick()}
                  title={t("Choose another folder")}
                >
                  <Icon name="files" size={24} />
                  <span>
                    <strong>{folder.path.split("/").pop()}</strong>
                    <small>{folder.path}</small>
                  </span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={t("Remove folder")}
                  onClick={() => {
                    setFolder(null);
                    setError("");
                    void window.pagi
                      .workspace({ action: "discard-project-folder" })
                      .catch(() => {});
                  }}
                >
                  <Icon name="close" size={16} />
                </button>
              </>
            ) : (
              <div>
                <button
                  type="button"
                  className="project-pick"
                  disabled={busy}
                  onClick={() => void pick()}
                >
                  <Icon name="plus" size={16} />
                  {t("Add a folder on this Mac")}
                </button>
                <small>
                  {t("Leave empty to create a new folder in Documents/ONO.")}
                </small>
              </div>
            )}
          </div>
        </section>
        <details>
          <summary>
            {t("Project instructions")} <small>{t("Optional")}</small>
          </summary>
          <ProjectInstructions
            value={instructions}
            onChange={setInstructions}
          />
        </details>
        <p className="project-tip">
          <Icon name="info" size={18} />
          {t(
            "Keep browser windows, editors, chats and files together. Manage agent access in project settings.",
          )}
        </p>
        {error && <p role="alert">{error}</p>}
        <footer>
          <label className="project-access">
            {t("Agent file access")}
            <select
              disabled={busy || !defaults}
              value={files ?? "none"}
              onChange={(event) => setChoice(event.target.value as Access)}
            >
              <option value="none">{t("No access")}</option>
              <option value="read">{t("Read only")}</option>
              <option value="write">{t("Read and save")}</option>
            </select>
          </label>
          <button type="button" disabled={busy} onClick={cancel}>
            {t("Cancel")}
          </button>
          <button type="submit" disabled={!title.trim() || busy || !files}>
            {t("Create project")}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
