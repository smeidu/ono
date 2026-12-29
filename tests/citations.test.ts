import { test } from "node:test";
import assert from "node:assert/strict";
import {
  answerParts,
  citationURL,
  citedMarkdown,
} from "../src/shared/citations";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CitedAnswer } from "../src/renderer/src/components/CitedAnswer";
import { anthropicAnnotations } from "../src/main/web-tools";
test("citation normalization handles provider offsets and rejects executable URLs", () => {
  const output = [
    {
      type: "message",
      content: [
        {
          type: "output_text",
          text: "Forecast",
          annotations: [
            {
              url: "https://example.org/report",
              title: "Source",
              start_index: 0,
              end_index: 8,
            },
            {
              url_citation: {
                url: "https://example.com",
                title: "Other",
                start_index: 99,
                end_index: 100,
              },
            },
            { url: "javascript:alert(1)" },
            { url: "file:///tmp/key" },
            { url: "https://user:pass@example.com" },
          ],
        },
      ],
    },
  ];
  const parts = answerParts(output);
  assert.equal(parts[0].citations.length, 2);
  assert.equal(parts[0].citations[1].start, 8);
  assert.equal(parts[0].citations[1].end, 8);
  assert.equal(citationURL("data:text/html,<script>"), null);
  assert.deepEqual(
    answerParts([{ type: "provider_message", message: { content: "opaque" } }]),
    [],
  );
  assert.deepEqual(JSON.parse(JSON.stringify(parts)), parts);
});
test("Anthropic search citations and fetch document citations map to their real source", () => {
  const doc = { url: "https://example.org/page", content: { title: "Page" } };
  const annotations = anthropicAnnotations(
    {
      text: "Fact",
      citations: [
        {
          url: "https://example.org/search",
          title: "Search",
          cited_text: "Supporting passage.",
        },
        { document_index: 0 },
        { document_index: 9 },
      ],
    },
    [doc],
  );
  assert.equal(annotations.length, 2);
  assert.equal(annotations[0].start_index, 4);
  assert.equal(annotations[1].url, doc.url);
  assert.equal(annotations[0].cited_text, "Supporting passage.");
});

test("citations retain evidence and overlapping claim ranges without dropping words or adding paragraph breaks", () => {
  const parts = answerParts([
    {
      type: "message",
      content: [
        {
          type: "output_text",
          text: "Alpha beta",
          annotations: [
            {
              url: "https://example.org/a",
              title: "First",
              start_index: 0,
              end_index: 5,
              cited_text: "Alpha comes first.",
            },
            {
              url: "https://example.org/b",
              title: "Second",
              start_index: 3,
              end_index: 10,
            },
          ],
        },
        {
          type: "output_text",
          text: " gamma",
          annotations: [
            {
              url: "https://example.org/a",
              start_index: 6,
              end_index: 6,
              cited_text: "Alpha comes first.",
            },
          ],
        },
      ],
    },
  ]);
  const result = citedMarkdown(JSON.parse(JSON.stringify(parts)), "");
  assert.equal(result.sources.length, 2);
  assert.deepEqual(result.sources[0].excerpts, ["Alpha comes first."]);
  assert.equal(
    result.markdown,
    "Alpha [1](<https://example.org/a>) beta [2](<https://example.org/b>) gamma [1](<https://example.org/a>)",
  );
  const marker = "Fact citesource";
  assert.equal(
    citedMarkdown(
      [
        {
          text: marker,
          citations: [
            {
              url: "https://example.org/",
              title: "Source",
              start: 5,
              end: marker.length,
            },
          ],
        },
      ],
      "",
    ).markdown,
    "Fact  [1](<https://example.org/>)",
  );
});

test("answer Markdown renders with sources while executable links, raw HTML and remote images cannot load", () => {
  const html = renderToStaticMarkup(
    createElement(CitedAnswer, {
      workspaceId: "a",
      fallback: "",
      parts: [
        {
          text: "**Forecast**\n\n- Readable list.\n\n[bad](javascript:alert(1))\n\n![tracker](https://example.org/track.png)\n\n<script>attack()</script>",
          citations: [
            {
              url: "https://example.org/report",
              title: "Report",
              start: 12,
              end: 12,
              excerpt: "<script>quoted as text</script>",
            },
          ],
        },
      ],
    }),
  );
  assert.match(html, /<strong>Forecast<\/strong>/);
  assert.match(html, /<ul>/);
  assert.match(html, /Sources · 1/);
  assert.match(html, /&lt;script&gt;quoted as text&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script|<img|javascript:|track\.png/);
  assert.match(html, /href="https:\/\/example.org\/report"/);
});
