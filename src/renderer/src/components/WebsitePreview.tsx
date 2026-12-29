import { t as uiText } from "../../../shared/i18n";
import { useEffect, useState, type CSSProperties } from "react";
import { Icon } from "./Icon";
import { errorMessage } from "../os/errors";
export type WebsitePreviewRequest = {
  workspaceId: string;
  path: string;
  name: string;
};
export function WebsitePreview({
  request,
  style,
  onClose,
}: {
  request: WebsitePreviewRequest;
  style: CSSProperties;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<any>(null),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true,
      pending = false;
    setPreview(null);
    setError("");
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const next = await window.pagi.intelligence({
          action: "result-preview",
          workspaceId: request.workspaceId,
          payload: { path: request.path },
        });
        if (live) {
          setPreview((current: any) =>
            current?.url === next.url && current?.text === next.text
              ? current
              : next,
          );
          setError("");
        }
      } catch (e) {
        if (live) setError(errorMessage(e));
      } finally {
        pending = false;
      }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    const changed = (event: Event) => {
      if ((event as CustomEvent).detail?.workspaceId === request.workspaceId)
        void refresh();
    };
    window.addEventListener("workspace-files-changed", changed);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("workspace-files-changed", changed);
    };
  }, [request.workspaceId, request.path, revision]);
  return (
    <aside
      className="agent-website-preview"
      style={style}
      aria-label={uiText("Website preview")}
    >
      <header>
        <Icon name="globe" size={17} />
        <span>
          <strong>{request.name}</strong>
          <small>{uiText("Live preview · updates when files are saved")}</small>
        </span>
        <button
          aria-label={uiText("Refresh website preview")}
          title={uiText("Refresh website preview")}
          onClick={() => setRevision((n) => n + 1)}
        >
          <Icon name="reload" size={16} />
        </button>
        <button
          aria-label={uiText("Close website preview")}
          title={uiText("Close website preview")}
          onClick={onClose}
        >
          <Icon name="close" size={17} />
        </button>
      </header>
      {error && (
        <p className="surface-error" role="alert">
          {error}
        </p>
      )}
      {!preview && !error && (
        <p role="status">{uiText("Opening website preview…")}</p>
      )}
      {preview && (
        <iframe
          title={uiText("Website preview: {0}", request.name)}
          sandbox="allow-scripts"
          src={preview.url}
          srcDoc={preview.text ?? preview.html}
        />
      )}
    </aside>
  );
}
