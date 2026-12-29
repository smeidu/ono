// Hosted read-only tools: no browser cookies, local network access, or execution tools.
export const anthropicWebTools = [
  { type: "web_search_20250305", name: "web_search", max_uses: 3 },
  {
    type: "web_fetch_20250910",
    name: "web_fetch",
    max_uses: 3,
    max_content_tokens: 12000,
    citations: { enabled: true },
  },
];
export const openrouterWebTools = [
  {
    type: "openrouter:web_search",
    parameters: { max_uses: 3, max_results: 5, max_total_results: 10 },
  },
  {
    type: "openrouter:web_fetch",
    parameters: { max_uses: 3, max_content_tokens: 12000 },
  },
];
export function anthropicAnnotations(block: any, documents: any[]) {
  return (block.citations ?? []).flatMap((c: any) => {
    const doc = Number.isInteger(c.document_index)
      ? documents[c.document_index]
      : null;
    const url = c.url ?? doc?.url;
    return url
      ? [
          {
            type: "url_citation",
            url,
            title: c.title ?? c.document_title ?? doc?.content?.title,
            cited_text:
              typeof c.cited_text === "string" ? c.cited_text : undefined,
            start_index: block.text.length,
            end_index: block.text.length,
          },
        ]
      : [];
  });
}
