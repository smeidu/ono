import test from "node:test";
import assert from "node:assert/strict";
import {
  faviconOrigin,
  faviconURLs,
  savedFavicon,
} from "../src/shared/favicons";
import { serializeState, validateSaved } from "../src/shared/persistence";
import { useOS } from "../src/renderer/src/os/store";

test("favicon candidates reject privileged protocols, credentials and oversized descriptors", () => {
  assert.equal(
    faviconOrigin("https://example.com/a?q=1"),
    "https://example.com",
  );
  assert.equal(faviconOrigin("file:///private/example.png"), undefined);
  assert.deepEqual(
    faviconURLs([
      "file:///private/x",
      "javascript:bad()",
      "https://user:secret@example.com/icon",
      "data:text/html,bad",
      "https://example.com/icon.png",
      "https://example.com/icon.png",
      "data:image/svg+xml,%3Csvg%3E",
    ]),
    ["https://example.com/icon.png", "data:image/svg+xml,%3Csvg%3E"],
  );
  assert.equal(
    faviconURLs(
      Array.from({ length: 10 }, (_, n) => `https://example.com/${n}.png`),
    ).length,
    5,
  );
  assert.deepEqual(
    faviconURLs(["data:image/png;base64," + "a".repeat(9000)]),
    [],
  );
});
test("favicon persistence is origin scoped, bounded, and retains tabs and pin state", () => {
  const original = useOS.getState();
  try {
    const id = original.open("https://example.com/first");
    original.pin(id);
    const png = "data:image/png;base64,iVBORw0KGgo=";
    original.update(id, {
      faviconOrigin: "https://example.com",
      faviconURL: png,
      faviconCandidates: ["file:///private/no"],
    });
    const saved = serializeState(useOS.getState());
    const tab = saved.workspaces[0].windows.find((w) => w.id === id)!;
    assert.equal(tab.faviconURL, png);
    assert.equal(tab.faviconOrigin, "https://example.com");
    assert.equal(tab.pinned, true);
    assert.equal(tab.faviconCandidates, undefined);
    assert.equal(
      validateSaved(saved).workspaces[0].windows.find((w) => w.id === id)
        ?.faviconURL,
      png,
    );
    original.update(id, { url: "https://different.example/" });
    assert.equal(
      serializeState(useOS.getState()).workspaces[0].windows.find(
        (w) => w.id === id,
      )?.faviconURL,
      undefined,
    );
    assert.deepEqual(
      savedFavicon({
        url: "https://example.com/",
        faviconOrigin: "https://example.com",
        faviconURL: "file:///private/x",
      }),
      {},
    );
    assert.deepEqual(
      savedFavicon({
        url: "https://example.com/",
        faviconOrigin: "https://example.com",
        faviconURL: "data:image/png;base64," + "a".repeat(5000),
      }),
      {},
    );
  } finally {
    useOS.setState(original, true);
  }
});
