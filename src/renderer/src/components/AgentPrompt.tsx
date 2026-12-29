import { t as uiText } from "../../../shared/i18n";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { BrowserWindowState } from "../../../shared/contracts";
import { effectiveView } from "../../../shared/navigation";
import { agentBusy, useAgentState } from "../os/agent-state";
import { useOS } from "../os/store";
import {
  attachToPrompt,
  changePrompt,
  emptyPrompt,
  promptKey,
  promptOwner,
  sendPrompt,
  usePrompts,
} from "../os/agent-prompts";
import { AttachmentList } from "./AgentConversation";
import { SkillPicker } from "./SkillPicker";
import { IconButton } from "./IconButton";
import { Icon } from "./Icon";
import "../design/agent-prompt.css";

export function AgentPrompt({
  item,
  footer,
}: {
  item: BrowserWindowState;
  footer?: ReactNode;
}) {
  const owner = promptOwner(item)!;
  const key = promptKey(owner);
  const draft = usePrompts((s) => s.drafts[key] ?? emptyPrompt);
  const focus = usePrompts((s) => s.focus);
  const state = useAgentState(
    (s) => s.threads[`${owner.workspaceId}:${owner.threadId}`],
  );
  const input = useRef<HTMLTextAreaElement>(null);
  const [dropping, setDropping] = useState(false);
  const disabled = draft.attaching || draft.sending;
  const requestLabel =
    state === "blocked"
      ? uiText("Reply to the agent")
      : agentBusy(state)
        ? uiText("Queue a follow-up")
        : item.workspaceAgent
          ? uiText("New task or message for this project")
          : uiText("Message this agent");
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(132, Math.max(40, el.scrollHeight))}px`;
  }, [draft.text]);
  useEffect(() => {
    if (focus.key !== key) return;
    const frame = requestAnimationFrame(() => {
      const s = useOS.getState(),
        ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
      if (
        ws?.id === owner.workspaceId &&
        ws.windows[ws.focusIndex]?.id === owner.windowId &&
        effectiveView(s) !== "overview" &&
        input.current?.getClientRects().length
      )
        input.current.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focus, key]);

  async function dropFiles(files: File[]) {
    setDropping(false);
    await attachToPrompt(owner, async () => {
      if (files.length > 5 || files.some((f) => f.size > 20 * 1024 * 1024))
        throw new Error(
          uiText("Attach up to 5 files, each smaller than 20 MB."),
        );
      const encoded = await Promise.all(
        files.map(
          (file) =>
            new Promise<{ name: string; mime: string; data: string }>(
              (resolve, reject) => {
                const reader = new FileReader();
                reader.onerror = () =>
                  reject(new Error(uiText("Could not read {0}.", file.name)));
                reader.onload = () =>
                  resolve({
                    name: file.name,
                    mime: file.type,
                    data: String(reader.result).split(",", 2)[1],
                  });
                reader.readAsDataURL(file);
              },
            ),
        ),
      );
      return window.pagi.intelligence({
        action: "attachments-drop",
        workspaceId: owner.workspaceId,
        payload: { files: encoded },
      });
    });
  }
  return (
    <form
      className={`agent-prompt ${dropping ? "attachment-drop" : ""}`}
      data-prompt-window={owner.windowId}
      data-prompt-thread={owner.threadId}
      aria-label={uiText("Message {0}", item.title)}
      onFocus={() => useOS.getState().focus(owner.windowId)}
      onSubmit={(event) => {
        event.preventDefault();
        void sendPrompt(owner);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(uiText("Files"))) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDropping(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node))
          setDropping(false);
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length) {
          e.preventDefault();
          void dropFiles([...e.dataTransfer.files]);
        }
      }}
    >
      {draft.source && (
        <div className="agent-prompt-source">
          <Icon
            name={
              draft.source.kind === "artifact"
                ? "image"
                : draft.source.kind === "web"
                  ? "globe"
                  : "files"
            }
            size={14}
          />
          <span title={draft.source.url}>{draft.source.title}</span>
          <IconButton
            type="button"
            aria-label={uiText("Remove source")}
            title={uiText("Remove source from this request")}
            onClick={() =>
              changePrompt(owner, { source: undefined, error: "" })
            }
          >
            <Icon name="close" size={13} />
          </IconButton>
        </div>
      )}
      {draft.attachments.length > 0 && (
        <AttachmentList
          items={draft.attachments}
          onRemove={(id) =>
            changePrompt(owner, {
              attachments: draft.attachments.filter((a) => a.id !== id),
            })
          }
        />
      )}
      <div className="agent-prompt-field command-field">
        <textarea
          ref={input}
          aria-label={uiText("Message this agent")}
          placeholder={`${requestLabel}…`}
          rows={1}
          value={draft.text}
          onChange={(e) => changePrompt(owner, { text: e.target.value })}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault();
              void dropFiles([...e.clipboardData.files]);
            }
          }}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.metaKey &&
              !e.ctrlKey &&
              !e.altKey &&
              !e.nativeEvent.isComposing &&
              e.nativeEvent.keyCode !== 229
            ) {
              e.preventDefault();
              void sendPrompt(owner);
            }
          }}
        />
        <div className="agent-prompt-tools">
          <IconButton
            type="button"
            disabled={disabled}
            title={
              draft.attaching
                ? uiText("Adding attachments…")
                : uiText("Attach files or images")
            }
            aria-label={uiText("Attach files or images")}
            onClick={() =>
              void attachToPrompt(owner, () =>
                window.pagi.intelligence({
                  action: "attachments-pick",
                  workspaceId: owner.workspaceId,
                }),
              )
            }
          >
            <Icon name="attach" size={17} />
          </IconButton>
          <SkillPicker
            workspaceId={owner.workspaceId}
            selected={draft.skills}
            onChange={(skills) => changePrompt(owner, { skills })}
          />
          <IconButton
            type="submit"
            disabled={disabled || !draft.text.trim()}
            className="agent-prompt-send"
            title={`${requestLabel} (Enter)`}
            aria-label={
              state === "blocked"
                ? uiText("Send reply")
                : agentBusy(state)
                  ? uiText("Queue message")
                  : uiText("Send message")
            }
          >
            <Icon name="send" size={16} />
          </IconButton>
        </div>
        {footer}
      </div>
      {draft.error && (
        <p className="agent-prompt-error" role="alert">
          {draft.error}
        </p>
      )}
      {draft.attaching && (
        <span className="agent-prompt-progress" role="status">
          {uiText("Adding attachments…")}
        </span>
      )}
    </form>
  );
}
