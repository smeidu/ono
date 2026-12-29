import { t as uiText } from "../../../shared/i18n";
import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { errorMessage } from "../os/errors";
import { useOS } from "../os/store";
import { saveCurrent } from "../os/session";
import {
  isImageResult,
  isWebsiteResult,
  normalizeAgentPreviewResult,
  useAgentResultActions,
  useAgentResultPreview,
  type AgentPreviewResult,
} from "./AgentResultPreview";

export type Attachment = {
  id: string;
  name: string;
  mime: string;
  size: number;
  preview?: string;
};
export function AttachmentList({
  items,
  onRemove,
}: {
  items: Attachment[];
  onRemove?: (id: string) => void;
}) {
  return (
    <div
      className="agent-attachments"
      aria-label={
        onRemove
          ? uiText("Attached to next message")
          : uiText("Message attachments")
      }
    >
      {items.map((a) => (
        <span
          className="agent-attachment"
          key={a.id}
          title={`${a.name} · ${Math.ceil(a.size / 1024)} KB`}
        >
          {a.preview?.startsWith("data:image/") ? (
            <img src={a.preview} alt="" />
          ) : (
            <Icon
              name={a.mime?.startsWith("image/") ? "image" : "file"}
              size={16}
            />
          )}
          <span>{a.name}</span>
          {onRemove && (
            <button
              type="button"
              aria-label={uiText("Remove {0}", a.name)}
              onClick={() => onRemove(a.id)}
            >
              <Icon name="close" size={13} />
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

export function QuestionCard({
  block,
  workspaceId,
  threadId,
}: {
  block: any;
  workspaceId: string;
  threadId: string;
}) {
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function reply(text: string) {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await window.pagi.intelligence({
        action: "resume",
        workspaceId,
        threadId,
        blockId: block.id,
        text: text.trim(),
      });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <aside className="agent-question" aria-label={uiText("Agent question")}>
      <span className="agent-label">
        <span className="question-mark" aria-hidden="true">
          !
        </span>
        {uiText("Your reply is needed")}
      </span>
      <p>{block.prompt}</p>
      {!!block.options?.length && (
        <div className="agent-question-options">
          {block.options.map((option: any, i: number) => {
            const label = typeof option === "string" ? option : option.label;
            return (
              <button
                className="agent-action"
                key={i}
                disabled={busy}
                onClick={() => void reply(label)}
              >
                {label}
                {option.description && <small>{option.description}</small>}
              </button>
            );
          })}
        </div>
      )}
      {(block.allowCustom !== false || !block.options?.length) && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void reply(answer);
          }}
        >
          <label className="sr-only" htmlFor={`answer-${block.id}`}>
            {uiText("Your answer")}
          </label>
          <textarea
            id={`answer-${block.id}`}
            value={answer}
            placeholder={uiText("Write your answer…")}
            rows={2}
            disabled={busy}
            onChange={(e) => setAnswer(e.target.value)}
          />
          <button className="agent-action" disabled={busy || !answer.trim()}>
            {uiText("Send answer") + " "}
            <Icon name="send" size={15} />
          </button>
        </form>
      )}
      {busy && <p role="status">{uiText("Sending answer…")}</p>}
      {error && (
        <p role="alert" className="surface-error">
          {error}
        </p>
      )}
    </aside>
  );
}

export async function openDerivedConversation(
  workspaceId: string,
  threadId: string,
  action: "branch-thread" | "continue-thread",
  payload?: any,
) {
  const created = await window.pagi.intelligence({
    action,
    workspaceId,
    threadId,
    payload,
  });
  useOS.getState().peer(workspaceId, "thread", created.threadId, true);
  await saveCurrent();
  if (created.request)
    await window.pagi.intelligence({
      action: "start",
      workspaceId,
      threadId: created.threadId,
      text: created.request,
      payload: { attachments: created.attachments ?? [] },
    });
  return created;
}

export function MessageActions({
  workspaceId,
  threadId,
  index,
  message,
  disabled,
}: {
  workspaceId: string;
  threadId: string;
  index: number;
  message: any;
  disabled: boolean;
}) {
  const [editing, setEditing] = useState(false),
    [text, setText] = useState(message.text ?? ""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const menu = useRef<HTMLDetailsElement>(null);
  async function branch(payload: any) {
    setBusy(true);
    setError("");
    try {
      await openDerivedConversation(workspaceId, threadId, "branch-thread", {
        messageIndex: index,
        ...payload,
      });
      setEditing(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="agent-message-actions">
      <button
        type="button"
        onClick={async () => {
          setError("");
          try {
            await navigator.clipboard.writeText(message.text ?? "");
            setCopied(true);
          } catch {
            setError(
              uiText("Could not copy the message. Select its text to copy it."),
            );
          }
        }}
      >
        <Icon name={copied ? "check" : "copy"} size={13} />
        {copied ? uiText("Copied") : uiText("Copy")}
      </button>
      <details
        ref={menu}
        className="agent-message-menu"
        onKeyDown={(event) => {
          if (event.key === "Escape" && menu.current?.open) {
            event.preventDefault();
            event.stopPropagation();
            menu.current.open = false;
            menu.current.querySelector("summary")?.focus();
          }
        }}
      >
        <summary aria-label={uiText("More message actions")}>
          <Icon name="more" size={16} />
        </summary>
        <div className="agent-message-menu-items">
          <button
            type="button"
            disabled={busy || disabled}
            onClick={() => void branch({})}
          >
            <Icon name="branch" size={13} />
            {" " + uiText("Branch from here")}
          </button>
          {message.role === "user" ? (
            <button
              type="button"
              disabled={busy || disabled}
              onClick={() => {
                setEditing(!editing);
                if (menu.current) menu.current.open = false;
              }}
            >
              <Icon name="edit" size={13} />
              {" " + uiText("Edit")}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || disabled}
              onClick={() => void branch({ retry: true })}
            >
              <Icon name="reload" size={13} />
              {" " + uiText("Retry")}
            </button>
          )}
        </div>
      </details>
      {editing && (
        <form
          className="agent-message-editor"
          onSubmit={(e) => {
            e.preventDefault();
            void branch({ text: text.trim() });
          }}
        >
          <label>
            {uiText("Edit your message")}
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              autoFocus
            />
          </label>
          <p className="caption">
            {uiText(
              "Continues in a new conversation. This history stays available.",
            )}
          </p>
          <button disabled={busy || !text.trim()}>
            {uiText("Save and continue")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setEditing(false)}
          >
            {uiText("Cancel edit")}
          </button>
        </form>
      )}
      {error && (
        <p className="surface-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function QueueCard({
  queue,
  workspaceId,
  threadId,
  running,
}: {
  queue: any[];
  workspaceId: string;
  threadId: string;
  running: boolean;
}) {
  const [editing, setEditing] = useState<string>(),
    [text, setText] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function action(action: string, payload?: any) {
    setBusy(true);
    setError("");
    try {
      await window.pagi.intelligence({
        action,
        workspaceId,
        threadId,
        payload,
      });
      setEditing(undefined);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (!queue?.length) return null;
  return (
    <aside className="agent-queue" aria-label={uiText("Queued messages")}>
      <div className="agent-queue-heading">
        <strong>
          {uiText("Up next ·") + " "}
          {queue.length}
        </strong>
        <span>
          {running
            ? uiText("After this run")
            : uiText("Held until you continue")}
        </span>
      </div>
      <ol>
        {queue.map((q) => (
          <li key={q.id}>
            {editing === q.id ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void action("queue-edit", { id: q.id, text });
                }}
              >
                <textarea
                  aria-label={uiText("Edit queued message")}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
                <button disabled={busy || !text.trim()}>
                  {uiText("Save")}
                </button>
                <button type="button" onClick={() => setEditing(undefined)}>
                  {uiText("Cancel edit")}
                </button>
              </form>
            ) : (
              <>
                <p>{q.text}</p>
                {q.attachments?.length > 0 && (
                  <span className="caption">
                    {q.attachments.length}
                    {" " + uiText("attachments")}
                  </span>
                )}
                <div>
                  <button
                    disabled={busy}
                    onClick={() => {
                      setText(q.text);
                      setEditing(q.id);
                    }}
                  >
                    {uiText("Edit")}
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => void action("queue-remove", { id: q.id })}
                  >
                    {uiText("Remove")}
                  </button>
                </div>
              </>
            )}
          </li>
        ))}
      </ol>
      {!running && (
        <button
          className="agent-action"
          disabled={busy}
          onClick={() => void action("queue-run")}
        >
          {uiText("Continue queued messages") + " "}
          <Icon name="send" size={14} />
        </button>
      )}
      {error && (
        <p className="surface-error" role="alert">
          {error}
        </p>
      )}
    </aside>
  );
}

export function ResultCard({
  result,
  workspaceId,
  onPreview,
}: {
  result: any;
  workspaceId: string;
  onPreview?: (result: AgentPreviewResult, trigger: HTMLButtonElement) => void;
}) {
  const normalized = normalizeAgentPreviewResult(result);
  const path = normalized?.path ?? "";
  const name = normalized?.name ?? "";
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const isWebsite = isWebsiteResult(normalized);
  const isImage = isImageResult(normalized);
  const {
    preview,
    loading,
    error: previewError,
    revision,
    refresh,
  } = useAgentResultPreview(
    workspaceId,
    normalized,
    !!normalized && (isImage || open),
    open,
  );
  const actions = useAgentResultActions(workspaceId, path);
  const error = actions.error || previewError;
  function showPreview(trigger: HTMLButtonElement) {
    if (!normalized) return;
    if (onPreview) onPreview(normalized, trigger);
    else if (isWebsite)
      window.dispatchEvent(
        new CustomEvent("agent-preview-open", {
          detail: { workspaceId, path, name },
        }),
      );
    else setOpen(true);
  }
  useEffect(() => {
    setOpen(false);
  }, [workspaceId, path]);
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    else if (!open) dialog.current?.close();
  }, [open]);
  if (!path) return null;
  const data = preview?.data;
  return (
    <div className="agent-result">
      {isImage && data && (
        <button
          className="agent-result-image"
          onClick={(event) => showPreview(event.currentTarget)}
          aria-label={uiText("Expand {0}", name)}
        >
          <img src={data} alt={name} />
        </button>
      )}
      <div className="agent-result-body">
        <Icon name={isImage ? "image" : "file"} size={22} />
        <span>
          <strong>{name}</strong>
          <small>
            {uiText("Saved in project ·") + " "}
            {path}
          </small>
        </span>
      </div>
      <div className="agent-result-actions">
        <button onClick={(event) => showPreview(event.currentTarget)}>
          <Icon name="preview" size={14} />
          {uiText("Preview")}
        </button>
        <button
          disabled={actions.busy}
          onClick={(event) =>
            isWebsite
              ? showPreview(event.currentTarget)
              : void actions.act("result-open")
          }
        >
          {uiText("Open")}
        </button>
        <button
          disabled={actions.busy}
          onClick={() => void actions.act("result-reveal")}
        >
          {uiText("Show in Finder")}
        </button>
      </div>
      {error && (
        <p className="surface-error" role="alert">
          {error}
        </p>
      )}
      <dialog
        ref={dialog}
        className="agent-preview-dialog"
        onCancel={(e) => {
          e.preventDefault();
          setOpen(false);
        }}
        onClose={() => setOpen(false)}
        aria-label={uiText("Preview {0}", name)}
      >
        <header>
          <strong>{name}</strong>
          <button disabled={loading} onClick={refresh}>
            <Icon name="reload" size={15} />
            {uiText("Refresh")}
          </button>
          <button
            aria-label={uiText("Close preview")}
            onClick={() => setOpen(false)}
          >
            <Icon name="close" size={18} />
          </button>
        </header>
        {loading && !preview && (
          <p role="status">{uiText("Opening preview…")}</p>
        )}
        {preview?.kind === "html" ? (
          <iframe
            key={JSON.stringify([workspaceId, path, revision])}
            title={uiText("Website preview: {0}", name)}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            src={preview.url}
          />
        ) : data && isImage ? (
          <img src={data} alt={name} />
        ) : (
          <pre>
            {preview?.text ??
              (loading
                ? ""
                : uiText(
                    "Preview is not available for this file. Use Open to view it.",
                  ))}
          </pre>
        )}
        {error && <p role="alert">{error}</p>}
      </dialog>
    </div>
  );
}
