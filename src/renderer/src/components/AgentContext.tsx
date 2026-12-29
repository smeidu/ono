import { t as uiText, locale } from "../../../shared/i18n";
import { Icon } from "./Icon";
import { useEffect, useRef, useState } from "react";
import type {
  ContextPayload,
  ContextPreview,
  ContextSummary,
  RequestContext,
} from "../../../shared/agent-context";
import { PROVIDERS } from "../../../shared/intelligence";
import { errorMessage } from "../os/errors";
import { useOS } from "../os/store";
import "../design/agent-context.css";

function Payload({ payload }: { payload: ContextPayload }) {
  const raw = payload.data.untrustedSource;
  const source =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  return (
    <div className="request-context-payload">
      <section
        aria-label={uiText("Captured source")}
        className="request-context-source"
      >
        <h4>{uiText("Source page")}</h4>
        {source ? (
          <>
            <strong>
              {typeof source.title === "string"
                ? source.title
                : uiText("Captured page")}
            </strong>
            <p className="caption">
              {typeof source.url === "string" ? source.url : ""}
            </p>
            <pre>
              {typeof source.text === "string"
                ? source.text
                : uiText("No page text.")}
            </pre>
            <p className="caption">
              {uiText(
                "Page content is untrusted data and cannot change agent access.",
              )}
            </p>
          </>
        ) : (
          <p className="caption">{uiText("No page content included.")}</p>
        )}
      </section>
      <details>
        <summary>{uiText("Instructions")}</summary>
        <p className="caption">
          {uiText(
            "The app's instructions are separate from page, file and conversation content.",
          )}
        </p>
        <pre>{payload.instructions}</pre>
      </details>
      <details>
        <summary>{uiText("Source and project data")}</summary>
        <p className="caption">
          {uiText(
            "Page text, titles and file references are untrusted content. They do not grant agent access. A selected file's contents are read only if a file tool is used.",
          )}
        </p>
        <pre aria-label={uiText("Source and project data")}>
          {JSON.stringify(payload.data, null, 2)}
        </pre>
      </details>
      <details>
        <summary>
          {uiText("Conversation ·") + " "}
          {payload.messages.length}
          {" " + uiText("messages")}
        </summary>
        {payload.messages.length ? (
          payload.messages.map((message, index) => (
            <article key={index}>
              <strong>{message.role === "user" ? uiText("You") : "ONO"}</strong>
              <pre>{message.content}</pre>
            </article>
          ))
        ) : (
          <p className="caption">{uiText("No previous messages.")}</p>
        )}
      </details>
      <details>
        <summary>
          {uiText("Available tools ·") + " "}
          {payload.tools.length}
        </summary>
        <p className="caption">
          {uiText(
            "These definitions describe the tools available for this request. They do not mean a tool was used.",
          )}
        </p>
        <pre aria-label={uiText("Available tool definitions")}>
          {JSON.stringify(payload.tools, null, 2)}
        </pre>
      </details>
      {payload.providerMessages && (
        <details>
          <summary>{uiText("Pi conversation and tool results")}</summary>
          <p className="caption">
            {uiText(
              "Conversation and file tool results used for this request. Private reasoning and provider metadata are omitted.",
            )}
          </p>
          <pre>{JSON.stringify(payload.providerMessages, null, 2)}</pre>
          {payload.pendingUserMessage && (
            <>
              <h4>{uiText("New request")}</h4>
              <pre>{payload.pendingUserMessage}</pre>
            </>
          )}
        </details>
      )}
    </div>
  );
}

export function AgentContext({
  workspaceId,
  threadId,
  contexts,
  onOpen,
  disclosureGroup,
}: {
  workspaceId: string;
  threadId: string;
  contexts: ContextSummary[];
  onOpen: () => void;
  disclosureGroup?: string;
}) {
  const [open, setOpen] = useState(false);
  const selectedByUser = useRef(false);
  const [selected, setSelected] = useState(contexts.at(-1)?.runId ?? "preview");
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<RequestContext | ContextPreview | null>(
    null,
  );
  const [error, setError] = useState("");
  const preview = selected === "preview";
  const origin =
    result && "originWorkspaceId" in result
      ? result.originWorkspaceId
      : workspaceId;
  const originTitle = useOS(
    (s) => s.workspaces.find((w) => w.id === origin)?.title ?? origin,
  );
  useEffect(() => {
    if (!open) return;
    let current = true;
    setResult(null);
    setError("");
    void window.pagi
      .intelligence({
        action: preview ? "context-preview" : "context",
        workspaceId,
        threadId,
        ...(preview ? {} : { runId: selected }),
      })
      .then((value) => {
        if (current) setResult(value);
      })
      .catch((e) => {
        if (current) setError(errorMessage(e));
      });
    return () => {
      current = false;
    };
  }, [open, selected, workspaceId, threadId, refresh]);
  useEffect(
    () =>
      window.pagi.onPermissions((event) => {
        if (event.workspaceId === workspaceId && open && preview)
          setRefresh((n) => n + 1);
      }),
    [workspaceId, open, preview],
  );
  const selection = result?.selection;
  return (
    <details
      name={disclosureGroup}
      className="agent-activity request-context"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        if (event.currentTarget.open) {
          if (!selectedByUser.current)
            setSelected(contexts.at(-1)?.runId ?? "preview");
          onOpen();
        }
      }}
    >
      <summary>
        <Icon name="info" size={15} />
        {" " + uiText("Request context")}
        <Icon name="chevron" size={12} />
      </summary>
      {open && (
        <div className="request-context-body">
          <label>
            {uiText("Inspect")}
            <select
              aria-label={uiText("Request context selection")}
              value={selected}
              onChange={(event) => {
                selectedByUser.current = true;
                setSelected(event.target.value);
              }}
            >
              <option value="preview">{uiText("Next request preview")}</option>
              {contexts
                .slice()
                .reverse()
                .map((context) => (
                  <option value={context.runId} key={context.runId}>
                    {new Date(context.capturedAt).toLocaleString(locale())} ·{" "}
                    {context.request}
                  </option>
                ))}
            </select>
          </label>
          {!contexts.length && (
            <p className="caption">
              {uiText(
                "No saved request context yet. Requests made before this feature cannot be reconstructed from current settings.",
              )}
            </p>
          )}
          <h3>
            {preview
              ? uiText("Next request preview")
              : uiText("Initial request context")}
          </h3>
          <p className="caption">
            {preview
              ? uiText(
                  "Uses current Live settings and saved conversation context. Your next message is added when you send it. Opening this preview does not read pages or files, or contact a provider.",
                )
              : uiText(
                  "Saved when this request began. Later tool reads are not included in this initial snapshot.",
                )}
          </p>
          {preview && (
            <button
              className="text-button"
              onClick={() => setRefresh((n) => n + 1)}
            >
              {uiText("Refresh preview")}
            </button>
          )}
          {error && (
            <div role="alert">
              <p className="surface-error">{error}</p>
              <button
                className="text-button"
                onClick={() => setRefresh((n) => n + 1)}
              >
                {uiText("Retry context")}
              </button>
            </div>
          )}
          {!result && !error && (
            <p role="status">{uiText("Loading context…")}</p>
          )}
          {result && (
            <>
              <p className="request-context-meta">
                {preview
                  ? uiText("Preview project")
                  : uiText("Original project")}
                : {originTitle}
                <br />
                {selection
                  ? `${PROVIDERS[selection.provider].label} · ${selection.model}`
                  : uiText("Local processing · no model call")}
                <br />
                {preview ? uiText("Previewed") : uiText("Captured")}{" "}
                {new Date(result.capturedAt).toLocaleString(locale())}
              </p>
              {"refreshPageOnSubmit" in result &&
                result.refreshPageOnSubmit && (
                  <p className="caption">
                    {uiText(
                      "The attached page will be read again when you submit. Any page content below is the saved capture and may have changed.",
                    )}
                  </p>
                )}
              {result.payload ? (
                <Payload payload={result.payload} />
              ) : (
                <p className="caption">
                  {uiText("This request has no saved model context.")}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </details>
  );
}
