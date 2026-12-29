import { t as uiText } from "../../../shared/i18n";
import { IconButton } from "./IconButton";
import { useLayoutEffect, useRef, useState, useId } from "react";
import { createPortal } from "react-dom";
import type { BrowserWindowState, Workspace } from "../../../shared/contracts";
import { useOS } from "../os/store";
import {
  manageWorkspace,
  prepareWorkspaceDeletion,
  recoverWorkspaces,
} from "../os/session";
import { Icon } from "./Icon";
import "../design/workspaces.css";
import { errorMessage } from "../os/errors";

export function WorkspaceActions({
  workspace,
  onDone,
}: {
  workspace: Workspace;
  onDone: () => void;
}) {
  const [confirmation, setConfirmation] = useState<{
      confirmationId: string;
      title: string;
    } | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const heading = useId(),
    description = useId();
  useLayoutEffect(() => {
    if (!confirmation || !dialog.current) return;
    const element = dialog.current;
    element.showModal();
    element
      .querySelector<HTMLButtonElement>("[data-cancel-workspace-edit]")
      ?.focus();
    return () => {
      element.close();
      if (returnFocus.current?.isConnected)
        returnFocus.current.focus({ preventScroll: true });
    };
  }, [confirmation]);
  const cancel = () => {
    if (!busy) {
      setConfirmation(null);
      setError("");
    }
  };
  const count = useOS((s) => s.workspaces.length),
    recovery = useOS((s) => s.storageRecovery);
  return (
    <div className="workspace-actions">
      <button
        disabled={busy || count < 2 || !!recovery}
        title={
          count < 2 ? uiText("The last project cannot be deleted") : undefined
        }
        onClick={async (event) => {
          const popover = event.currentTarget.closest("[popover]");
          returnFocus.current = popover?.id
            ? document.querySelector<HTMLElement>(
                `[popovertarget="${CSS.escape(popover.id)}"]`,
              )
            : event.currentTarget;
          setBusy(true);
          setError("");
          try {
            setConfirmation(await prepareWorkspaceDeletion(workspace.id));
          } catch (e) {
            setError(errorMessage(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {uiText("Delete project…")}
      </button>
      {confirmation &&
        createPortal(
          <dialog
            ref={dialog}
            className="workspace-confirmation workspace-delete-dialog"
            role="alertdialog"
            aria-labelledby={heading}
            aria-describedby={description}
            aria-busy={busy}
            onCancel={(event) => {
              event.preventDefault();
              cancel();
            }}
          >
            <h2 id={heading}>{uiText("Delete {0}?", confirmation.title)}</h2>
            <p id={description}>
              {uiText(
                "Active work will stop. Windows, saved conversations and internal image history will be removed. Your content folder and exported files stay on disk.",
              )}
            </p>
            <div className="workspace-delete-buttons">
              <button
                disabled={busy}
                data-cancel-workspace-edit
                onClick={cancel}
              >
                {uiText("Keep project")}
              </button>
              <button
                disabled={busy}
                className="destructive"
                onClick={async () => {
                  setBusy(true);
                  setError("");
                  try {
                    if (
                      await manageWorkspace({
                        action: "delete",
                        workspaceId: workspace.id,
                        confirmationId: confirmation.confirmationId,
                      })
                    )
                      onDone();
                    setConfirmation(null);
                  } catch (e) {
                    const message = errorMessage(e);
                    setError(message);
                    useOS.getState().setNotice(message);
                    setConfirmation(null);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {uiText("Cancel work and delete project")}
              </button>
            </div>
          </dialog>,
          document.body,
        )}
      {error && (
        <p role="alert" className="surface-error">
          {error}
        </p>
      )}
    </div>
  );
}
export function MoveWindow({
  item,
  idPrefix = "move",
  label,
  onDone,
}: {
  item: BrowserWindowState;
  idPrefix?: string;
  label?: string;
  onDone?: () => void;
}) {
  const workspaces = useOS((s) => s.workspaces),
    recovery = useOS((s) => s.storageRecovery);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  if (
    !["web", "thread", "artifact"].includes(item.kind) ||
    workspaces.length < 2
  )
    return null;
  const id = `${idPrefix}-${item.id}`;
  return (
    <div className="window-move">
      <IconButton
        className="window-move-trigger"
        data-move-label={uiText("Move to project…")}
        role={label ? "menuitem" : undefined}
        title={uiText("Move to project")}
        aria-label={uiText("Move {0} to project", item.title)}
        popoverTarget={id}
        disabled={!!recovery}
      >
        {label && <span>{label}</span>}
        <Icon name="right" size={14} />
      </IconButton>
      <div
        id={id}
        popover="auto"
        className="move-menu"
        onToggle={(e) => {
          if (e.newState === "open") setError("");
        }}
      >
        <p>
          {uiText("Move") + " "}
          <strong>{item.title}</strong>
          {" " + uiText("to")}
        </p>
        {workspaces
          .filter((w) => w.id !== item.workspaceId)
          .map((w) => (
            <button
              key={w.id}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  if (
                    await manageWorkspace({
                      action: "move",
                      workspaceId: item.workspaceId,
                      windowId: item.id,
                      destinationId: w.id,
                    })
                  ) {
                    document.getElementById(id)?.hidePopover();
                    onDone?.();
                  }
                } catch (e) {
                  setError(errorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {w.title}
            </button>
          ))}
        <p className="caption">
          {uiText(
            "Active work must finish or be cancelled first. The destination’s agent access applies.",
          )}
        </p>
        {error && (
          <p role="alert" className="surface-error">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
export function WorkspaceRecovery() {
  const recovery = useOS((s) => s.storageRecovery);
  const [confirm, setConfirm] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  if (!recovery) return null;
  return (
    <section
      className="workspace-recovery"
      aria-label={uiText("Project storage recovery")}
    >
      <h2>{uiText("Project recovery")}</h2>
      <p>{recovery.warning}</p>
      {recovery.recoverable &&
        (confirm ? (
          <>
            <p>
              {uiText("Keep a backup of the original session, then")}{" "}
              {recovery.workspaceCount
                ? recovery.workspaceCount === 1
                  ? uiText("restore saving for one readable project")
                  : uiText(
                      "restore saving for {0} readable projects",
                      recovery.workspaceCount,
                    )
                : uiText("start with one empty project")}
              {uiText(
                ". Unreadable records remain in the backup. Temporary changes made since this warning will be replaced. Active requests stop; content folders and saved images stay on disk.",
              )}
            </p>
            <button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await recoverWorkspaces();
                } catch (e) {
                  setError(errorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {uiText("Back up and recover projects")}
            </button>
            <button disabled={busy} onClick={() => setConfirm(false)}>
              {uiText("Keep current session")}
            </button>
          </>
        ) : (
          <button onClick={() => setConfirm(true)}>
            {uiText("Review project recovery")}
          </button>
        ))}
      {error && (
        <p role="alert" className="surface-error">
          {error}
        </p>
      )}
    </section>
  );
}
