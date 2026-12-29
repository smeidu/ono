import { test } from "node:test";
import assert from "node:assert/strict";
import { documentLink } from "../src/shared/document-links";
import { useOS } from "../src/renderer/src/os/store";
import { serializeState, validateSaved } from "../src/shared/persistence";
test("document links resolve nested assets and refuse workspace escapes", () => {
  assert.deepEqual(documentLink("docs/readme.md", "../images/a%20b.png"), {
    path: "images/a b.png",
    hash: "",
  });
  assert.deepEqual(documentLink("docs/readme.md", "#hello"), {
    path: "docs/readme.md",
    hash: "hello",
  });
  for (const link of [
    "../../private",
    "%2e%2e/%2e%2e/private",
    "/etc/passwd",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://example.com",
    "//example.com/a",
    "%5csecret",
    "%00",
    "%invalid",
  ])
    assert.equal(documentLink("docs/readme.md", link), null, link);
});
test("document windows deduplicate, restore their path and mode, and reject unsafe persisted paths", () => {
  const initial = useOS.getState();
  try {
    initial.peer("hq", "document", "docs/readme.md");
    initial.peer("hq", "document", "docs/readme.md");
    const docs = useOS
      .getState()
      .workspaces[0].windows.filter((w) => w.kind === "document");
    assert.equal(docs.length, 1);
    initial.update(docs[0].id, { documentMode: "edit" });
    const saved = serializeState(useOS.getState());
    const restored = validateSaved(saved).workspaces[0].windows.find(
      (w) => w.kind === "document",
    )!;
    assert.equal(restored.refId, "docs/readme.md");
    assert.equal(restored.documentMode, "edit");
    initial.close(docs[0].id);
    initial.reopen();
    assert.equal(
      useOS.getState().workspaces[0].windows.at(-1)?.refId,
      "docs/readme.md",
    );
    for (const path of [
      "../secret",
      "/secret",
      "a/../../secret",
      "a\\secret",
    ]) {
      const broken = structuredClone(saved);
      broken.workspaces[0].windows[0].refId = path;
      assert.throws(() => validateSaved(broken));
    }
  } finally {
    useOS.setState(initial, true);
  }
});
