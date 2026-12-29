export type Citation = {
  url: string;
  title: string;
  start: number;
  end: number;
  excerpt?: string;
};
export type AnswerPart = { text: string; citations: Citation[] };
export function citationURL(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 8192) return null;
  try {
    const url = new URL(value);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}
export function answerParts(output: any[]): AnswerPart[] {
  return output
    .filter((o) => o.type === "message")
    .flatMap((o) => o.content ?? [])
    .filter((c) => c.type === "output_text" && typeof c.text === "string")
    .map((c) => ({
      text: c.text,
      citations: (Array.isArray(c.annotations) ? c.annotations : [])
        .flatMap((a: any) => {
          const raw = a.url_citation ?? a,
            url = citationURL(raw.url);
          if (!url) return [];
          const start = Number.isInteger(raw.start_index)
            ? Math.max(0, Math.min(c.text.length, raw.start_index))
            : c.text.length;
          const end = Number.isInteger(raw.end_index)
            ? Math.max(start, Math.min(c.text.length, raw.end_index))
            : start;
          return [
            {
              url,
              title:
                typeof raw.title === "string"
                  ? raw.title.slice(0, 500)
                  : new URL(url).hostname,
              start,
              end,
              ...(typeof raw.cited_text === "string" && raw.cited_text.trim()
                ? { excerpt: raw.cited_text.trim().slice(0, 500) }
                : {}),
            },
          ];
        })
        .slice(0, 100),
    }));
}

export function citedMarkdown(
  parts: AnswerPart[] | undefined,
  fallback: string,
) {
  const sources: { url: string; title: string; excerpts: string[] }[] = [];
  if (!parts?.length) return { markdown: fallback, sources };
  const markdown = parts
    .map((part) => {
      let cursor = 0,
        text = "";
      for (const citation of [...(part.citations ?? [])].sort(
        (a, b) => a.end - b.end || a.start - b.start,
      )) {
        const url = citationURL(citation.url);
        if (
          !url ||
          !Number.isInteger(citation.start) ||
          !Number.isInteger(citation.end)
        )
          continue;
        let index = sources.findIndex((s) => s.url === url);
        if (index < 0) {
          if (sources.length >= 100) continue;
          index = sources.length;
          sources.push({
            url,
            title: citation.title || new URL(url).hostname,
            excerpts: [],
          });
        }
        const source = sources[index];
        if (
          typeof citation.excerpt === "string" &&
          citation.excerpt.trim() &&
          source.excerpts.length < 3
        ) {
          const excerpt = citation.excerpt.trim().slice(0, 500);
          if (!source.excerpts.includes(excerpt)) source.excerpts.push(excerpt);
        }
        const end = Math.max(cursor, Math.min(part.text.length, citation.end));
        const start = Math.max(cursor, Math.min(end, citation.start));
        const cited = part.text.slice(start, end);
        // Replace only provider marker spans; never remove the cited claim itself.
        text += part.text.slice(
          cursor,
          /^[\ue200-\ue203][\s\S]*[\ue200-\ue203]$/.test(cited) ? start : end,
        );
        text += ` [${index + 1}](<${url}>)`;
        cursor = end;
      }
      return text + part.text.slice(cursor);
    })
    .join("");
  return { markdown, sources };
}
