import { t as uiText } from "../../../shared/i18n";
import { PDFPreview } from "./PDFPreview";
import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { FilePreview as Preview } from "../../../shared/file-preview";
import { LocalImage } from "./Document";
export function FilePreview({
  workspaceId,
  token,
  path,
}: {
  workspaceId: string;
  token: string;
  path: string;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setPreview(undefined);
    setError("");
    window.pagi
      .folder({ workspaceId, token, path, action: "preview" })
      .then((p) => {
        if (alive) setPreview(p);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      });
    return () => {
      alive = false;
    };
  }, [workspaceId, token, path]);
  return (
    <div className="file-preview" aria-label={uiText("Preview of {0}", path)}>
      {error ? (
        <p role="status">{error}</p>
      ) : !preview ? (
        <p role="status">{uiText("Loading preview…")}</p>
      ) : preview.mime?.startsWith("image/") ? (
        <img
          src={preview.url}
          alt={path}
          onError={() =>
            setError(
              uiText(
                "This image cannot be previewed. Its file details are still available.",
              ),
            )
          }
        />
      ) : preview.mime?.startsWith("video/") ? (
        <video
          key={preview.url}
          src={preview.url}
          controls
          preload="metadata"
          onError={() =>
            setError(
              uiText(
                "This video format cannot be played in ONO. Its file details are still available.",
              ),
            )
          }
        />
      ) : preview.mime?.startsWith("audio/") ? (
        <audio
          key={preview.url}
          src={preview.url}
          controls
          preload="metadata"
          onError={() =>
            setError(
              uiText(
                "This audio format cannot be played in ONO. Its file details are still available.",
              ),
            )
          }
        />
      ) : preview.mime === "application/pdf" ? (
        <PDFPreview data={preview.data!} name={path} />
      ) : preview.text !== undefined ? (
        /\.(md|markdown)$/i.test(path) ? (
          <div className="markdown-preview">
            <Markdown
              remarkPlugins={[remarkGfm]}
              skipHtml
              components={{
                img: ({ src, alt }) => (
                  <LocalImage
                    src={typeof src === "string" ? src : undefined}
                    alt={alt}
                    source={path}
                    workspaceId={workspaceId}
                    token={token}
                  />
                ),
                a: ({ children }) => <span>{children}</span>,
              }}
            >
              {preview.text || uiText("This file is empty.")}
            </Markdown>
          </div>
        ) : (
          <pre>{preview.text || uiText("This file is empty.")}</pre>
        )
      ) : (
        <p>{preview.unavailable}</p>
      )}
    </div>
  );
}
