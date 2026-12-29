import { t as uiText } from "../../../shared/i18n";
import { useEffect, useRef, useState } from "react";

/** Render document pages only; PDF JavaScript, forms and external actions are never executed. */
export function PDFPreview({ data, name }: { data: string; name: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPDF] = useState<any>();
  const [page, setPage] = useState(1);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [rendered, setRendered] = useState(false);
  useEffect(() => {
    let alive = true;
    let task: any;
    setError("");
    setRendered(false);
    setText("");
    const el = canvas.current;
    if (el) el.getContext("2d")?.clearRect(0, 0, el.width, el.height);
    setPDF(undefined);
    setPage(1);
    void import("unpdf/pdfjs")
      .then(async ({ getDocument }) => {
        if (!alive) return;
        task = getDocument({
          data: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
          ...{ isEvalSupported: false },
          useSystemFonts: true,
          disableFontFace: true,
        });
        const doc = await task.promise;
        if (alive) setPDF(doc);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      });
    return () => {
      alive = false;
      void task?.destroy();
    };
  }, [data]);
  useEffect(() => {
    if (!pdf) return;
    let alive = true,
      rendering: any;
    setRendered(false);
    setText("");
    void (async () => {
      const p = await pdf.getPage(page);
      if (!alive || !canvas.current) return;
      const natural = p.getViewport({ scale: 1 });
      const scale = Math.min(
        1.6,
        1600 / Math.max(natural.width, natural.height),
      );
      const viewport = p.getViewport({ scale });
      const el = canvas.current;
      el.width = viewport.width;
      el.height = viewport.height;
      rendering = p.render({
        canvas: el,
        canvasContext: el.getContext("2d"),
        viewport,
      });
      await rendering.promise;
      const content = await p.getTextContent();
      if (alive) {
        setRendered(true);
        setText(content.items.map((i: any) => i.str ?? "").join(" "));
      }
    })().catch((e) => {
      if (alive) setError(String(e));
    });
    return () => {
      alive = false;
      rendering?.cancel();
    };
  }, [pdf, page]);
  return (
    <div className="pdf-preview" data-rendered={rendered}>
      <div className="pdf-page-controls" aria-label={uiText("PDF pages")}>
        <button
          aria-label={uiText("Previous PDF page")}
          disabled={page <= 1}
          onClick={() => setPage((p) => p - 1)}
        >
          ‹
        </button>
        <span role="status">
          {pdf
            ? uiText("Page {0} of {1}", page, pdf.numPages)
            : uiText("Loading PDF…")}
        </span>
        <button
          aria-label={uiText("Next PDF page")}
          disabled={!pdf || page >= pdf.numPages}
          onClick={() => setPage((p) => p + 1)}
        >
          ›
        </button>
      </div>
      {error && (
        <p role="alert">
          {uiText("Unable to preview this PDF:") + " "}
          {error}
        </p>
      )}
      <canvas
        ref={canvas}
        aria-label={uiText("{0}, page {1}", name, page)}
        role="img"
      />
      <p className="sr-only">{text}</p>
    </div>
  );
}
