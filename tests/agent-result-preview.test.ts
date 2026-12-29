import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isImageResult,
  isWebsiteResult,
  normalizeAgentPreviewResult,
} from "../src/renderer/src/components/AgentResultPreview";

test("saved results from older string and current object records keep their workspace path", () => {
  assert.deepEqual(normalizeAgentPreviewResult("site/index.html"), {
    path: "site/index.html",
    name: "index.html",
  });
  assert.deepEqual(
    normalizeAgentPreviewResult({
      path: "results/hero.avif",
      name: "Homepage hero",
      kind: "image",
      mime: "image/avif",
      unrelated: "Not copied into preview state",
    }),
    {
      path: "results/hero.avif",
      name: "Homepage hero",
      kind: "image",
      mime: "image/avif",
    },
  );
  assert.deepEqual(
    normalizeAgentPreviewResult({ path: "drafts/brief.md", name: " " }),
    { path: "drafts/brief.md", name: "brief.md" },
  );
});

test("malformed result records do not become preview or external-open targets", () => {
  for (const input of [null, undefined, 1, false, "", "  ", {}, { path: 1 }])
    assert.equal(normalizeAgentPreviewResult(input), null);
  assert.deepEqual(
    normalizeAgentPreviewResult({
      path: "note.txt",
      name: 7,
      kind: [],
      mime: {},
    }),
    { path: "note.txt", name: "note.txt" },
  );
});

test("preview classification recognizes supported image formats and HTML without requiring kind metadata", () => {
  assert.equal(
    isWebsiteResult(normalizeAgentPreviewResult("site/INDEX.HTM")),
    true,
  );
  assert.equal(isImageResult(normalizeAgentPreviewResult("hero.AVIF")), true);
  assert.equal(
    isImageResult(
      normalizeAgentPreviewResult({ path: "asset", mime: "image/png" }),
    ),
    true,
  );
  assert.equal(isWebsiteResult(normalizeAgentPreviewResult("notes.md")), false);
  assert.equal(isImageResult(normalizeAgentPreviewResult("notes.md")), false);
  assert.equal(isWebsiteResult(null), false);
  assert.equal(isImageResult(null), false);
});
