import { t as uiText } from "../../../shared/i18n";
import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { errorMessage } from "../os/errors";

export type AgentPreviewResult = {
  path: string;
  name: string;
  kind?: string;
  mime?: string;
};

export function normalizeAgentPreviewResult(
  input: unknown,
): AgentPreviewResult | null {
  const record =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : undefined;
  const path = typeof input === "string" ? input : record?.path;
  if (typeof path !== "string" || !path.trim()) return null;
  const name =
    typeof record?.name === "string" && record.name.trim()
      ? record.name
      : path.split(/[\\/]/).filter(Boolean).at(-1) || path;
  return {
    path,
    name,
    ...(typeof record?.kind === "string" ? { kind: record.kind } : {}),
    ...(typeof record?.mime === "string" ? { mime: record.mime } : {}),
  };
}

export const isWebsiteResult = (result: AgentPreviewResult | null) =>
  result?.kind === "website" || /\.html?$/i.test(result?.path ?? "");

export const isImageResult = (result: AgentPreviewResult | null) =>
  result?.kind === "image" ||
  /\.(png|jpe?g|webp|gif|avif)$/i.test(result?.path ?? "") ||
  !!result?.mime?.startsWith("image/");

type Preview = {
  kind: string;
  url?: string;
  data?: string;
  text?: string;
};

/** A view owns its reads. Closing or changing the result invalidates pending reads. */
export function useAgentResultPreview(
  workspaceId: string,
  result: AgentPreviewResult | null,
  enabled: boolean,
  liveRefresh = false,
  active = true,
) {
  const path = result?.path ?? "";
  const key = JSON.stringify([workspaceId, path]);
  const refreshWebsite = liveRefresh && isWebsiteResult(result);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    key: string;
    preview?: Preview;
    loading: boolean;
    error: string;
  }>({ key, loading: enabled, error: "" });

  useEffect(() => {
    if (!enabled || !path || !active) return;
    let live = true;
    let pending = false;
    let refreshAgain = false;
    async function refresh() {
      if (!live) return;
      if (pending) {
        refreshAgain = true;
        return;
      }
      pending = true;
      setState((current) => ({
        key,
        preview: current.key === key ? current.preview : undefined,
        loading: true,
        error: "",
      }));
      try {
        const next = await window.pagi.intelligence({
          action: "result-preview",
          workspaceId,
          payload: { path },
        });
        if (live) setState({ key, preview: next, loading: false, error: "" });
      } catch (error) {
        // A revoked or missing source must not leave its old content visible.
        if (live) setState({ key, loading: false, error: errorMessage(error) });
      } finally {
        pending = false;
        if (refreshAgain && live) {
          refreshAgain = false;
          void refresh();
        }
      }
    }
    void refresh();
    const changed = (event: Event) => {
      if ((event as CustomEvent).detail?.workspaceId === workspaceId)
        void refresh();
    };
    const becameVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const timer = refreshWebsite
      ? setInterval(() => {
          if (document.visibilityState !== "hidden") void refresh();
        }, 2000)
      : undefined;
    window.addEventListener("workspace-files-changed", changed);
    document.addEventListener("visibilitychange", becameVisible);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("workspace-files-changed", changed);
      document.removeEventListener("visibilitychange", becameVisible);
    };
  }, [workspaceId, path, key, enabled, active, refreshWebsite, revision]);

  const current = state.key === key && enabled ? state : undefined;
  return {
    preview: current?.preview,
    loading: current?.loading ?? enabled,
    error: current?.error ?? "",
    revision,
    refresh: () => setRevision((n) => n + 1),
  };
}

export function useAgentResultActions(workspaceId: string, path: string) {
  const generation = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    generation.current++;
    setBusy(false);
    setError("");
    return () => {
      generation.current++;
    };
  }, [workspaceId, path]);
  async function act(action: "result-open" | "result-reveal") {
    const request = generation.current;
    setBusy(true);
    setError("");
    try {
      await window.pagi.intelligence({
        action,
        workspaceId,
        payload: { path },
      });
    } catch (error) {
      if (request === generation.current) setError(errorMessage(error));
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }
  return { act, busy, error };
}

export function AgentResultPreview({
  result,
  workspaceId,
  onClose,
  active = true,
}: {
  result: AgentPreviewResult;
  workspaceId: string;
  onClose: () => void;
  active?: boolean;
}) {
  const { preview, loading, error, revision, refresh } = useAgentResultPreview(
    workspaceId,
    result,
    true,
    true,
    active,
  );
  const actions = useAgentResultActions(workspaceId, result.path);
  const supported =
    (preview?.kind === "html" && !!preview.url) ||
    (preview?.kind === "image" && !!preview.data) ||
    (preview?.kind === "text" && typeof preview.text === "string");
  return (
    <aside className="agent-studio" aria-label={uiText("Result preview")}>
      <header className="agent-studio-header">
        <Icon
          name={
            isWebsiteResult(result)
              ? "globe"
              : isImageResult(result)
                ? "image"
                : "file"
          }
          size={18}
        />
        <span className="agent-studio-title">
          <strong>{result.name}</strong>
          <small title={result.path}>{result.path}</small>
        </span>
        <div className="agent-studio-actions">
          <button
            type="button"
            aria-label={uiText("Refresh result preview")}
            title={uiText("Refresh result preview")}
            disabled={loading}
            onClick={refresh}
          >
            <Icon name="reload" size={16} />
          </button>
          <button
            type="button"
            aria-label={uiText("Open {0} in default app", result.name)}
            title={uiText("Open in default app")}
            disabled={actions.busy}
            onClick={() => void actions.act("result-open")}
          >
            <Icon name="expand" size={16} />
          </button>
          <button
            type="button"
            aria-label={uiText("Show {0} in Finder", result.name)}
            title={uiText("Show in Finder")}
            disabled={actions.busy}
            onClick={() => void actions.act("result-reveal")}
          >
            <Icon name="files" size={16} />
          </button>
          <button
            type="button"
            aria-label={uiText("Close preview")}
            title={uiText("Close preview")}
            onClick={onClose}
          >
            <Icon name="close" size={17} />
            <span className="agent-studio-back-label">
              {uiText("Back to conversation")}
            </span>
          </button>
        </div>
      </header>
      <div className="agent-studio-body" aria-busy={loading && !preview}>
        {!preview && loading && (
          <p role="status">{uiText("Opening preview…")}</p>
        )}
        {(error || actions.error) && (
          <p className="surface-error" role="alert">
            {error || actions.error}
          </p>
        )}
        {preview?.kind === "html" && preview.url ? (
          <iframe
            key={JSON.stringify([workspaceId, result.path, revision])}
            title={uiText("Website preview: {0}", result.name)}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            src={preview.url}
          />
        ) : preview?.kind === "image" && preview.data ? (
          <img
            className="agent-studio-image"
            src={preview.data}
            alt={result.name}
          />
        ) : preview?.kind === "text" && typeof preview.text === "string" ? (
          <pre className="agent-studio-text">{preview.text}</pre>
        ) : !loading ? (
          <div className="agent-studio-unavailable">
            <Icon name="file" size={30} />
            <p>
              {error
                ? uiText(
                    "The preview could not be loaded. Try again or open the saved file.",
                  )
                : uiText("Preview is not available for this file.")}
            </p>
            {error && (
              <button type="button" className="agent-action" onClick={refresh}>
                <Icon name="reload" size={15} />
                {" " + uiText("Try again")}
              </button>
            )}
            <button
              type="button"
              className="agent-action"
              disabled={actions.busy}
              onClick={() => void actions.act("result-open")}
            >
              {uiText("Open in default app") + " "}
              <Icon name="expand" size={15} />
            </button>
          </div>
        ) : null}
      </div>
      {supported && (
        <footer className="agent-studio-footer">
          <Icon name="check" size={13} />
          {uiText("Saved in project · updates when files are saved")}
        </footer>
      )}
    </aside>
  );
}
