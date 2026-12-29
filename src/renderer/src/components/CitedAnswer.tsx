import { t as uiText } from "../../../shared/i18n";
import { useMemo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  citedMarkdown,
  citationURL,
  type AnswerPart,
} from "../../../shared/citations";
import { useOS } from "../os/store";
export function CitedAnswer({
  parts,
  fallback,
  workspaceId,
}: {
  parts?: AnswerPart[];
  fallback: string;
  workspaceId: string;
}) {
  const { markdown, sources } = citedMarkdown(parts, fallback);
  const open = (url: string) => useOS.getState().open(url, workspaceId);
  // Window focus updates during pointerdown. Keep component identities stable
  // so anchors survive until pointerup/click instead of being remounted.
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) => {
        const url = citationURL(href);
        return url ? (
          <a
            className="answer-citation"
            href={url}
            title={url}
            onClick={(event) => {
              event.preventDefault();
              useOS.getState().open(url, workspaceId);
            }}
          >
            {children}
          </a>
        ) : (
          <span>{children}</span>
        );
      },
      img: ({ alt }) => <span>{alt || uiText("Image")}</span>,
    }),
    [workspaceId],
  );
  return (
    <div className="cited-answer">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        urlTransform={(url) => citationURL(url) ?? ""}
        components={components}
      >
        {markdown}
      </Markdown>
      {sources.length > 0 && (
        <details className="agent-sources">
          <summary>
            {uiText("Sources ·") + " "}
            {sources.length}
          </summary>
          <ol>
            {sources.map((source) => (
              <li key={source.url}>
                <a
                  href={source.url}
                  title={source.url}
                  onClick={(event) => {
                    event.preventDefault();
                    open(source.url);
                  }}
                >
                  {source.title}
                </a>
                <small>{new URL(source.url).hostname}</small>
                {source.excerpts.map((excerpt, index) => (
                  <blockquote key={index}>{excerpt}</blockquote>
                ))}
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}
