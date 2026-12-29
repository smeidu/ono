import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { browserAddress } from "../src/shared/browser-search";
import { serializeState, validateSaved } from "../src/shared/persistence";
import { savedChange } from "../src/shared/workspace-management";
import { WorkspaceSession } from "../src/main/workspace-session";
import { useOS } from "../src/renderer/src/os/store";

const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));

test("address searches use Google by default and encode the exact query for either engine", () => {
  for (const query of [
    "cats",
    "blue whales in Sri Lanka",
    "c++ & café #1?",
    "site:example.com hello",
    "weather: Vienna",
    "東京 天気",
  ]) {
    for (const engine of ["google", "duckduckgo"] as const) {
      const url = new URL(browserAddress(`  ${query}  `, engine)!);
      assert.equal(
        url.origin,
        engine === "google"
          ? "https://www.google.com"
          : "https://duckduckgo.com",
      );
      assert.equal(url.pathname, engine === "google" ? "/search" : "/");
      assert.deepEqual([...url.searchParams], [["q", query]]);
    }
  }
  assert.equal(browserAddress("cats"), "https://www.google.com/search?q=cats");
  assert.equal(browserAddress("   "), null);
});

test("web addresses navigate directly regardless of search engine", () => {
  for (const [input, expected] of [
    ["  https://example.com/a?q=1#part  ", "https://example.com/a?q=1#part"],
    ["http://localhost:8080/path", "http://localhost:8080/path"],
    ["example.com/path?foo=bar#part", "https://example.com/path?foo=bar#part"],
    ["localhost:3000", "https://localhost:3000/"],
    ["127.0.0.1:8080/path", "https://127.0.0.1:8080/path"],
    ["[::1]:8080/path", "https://[::1]:8080/path"],
    ["münchen.de", "https://xn--mnchen-3ya.de/"],
    ["https://example.com/a b", "https://example.com/a%20b"],
    [
      "example.com/a b?q=hello world",
      "https://example.com/a%20b?q=hello%20world",
    ],
  ]) {
    assert.equal(browserAddress(input, "google"), expected);
    assert.equal(browserAddress(input, "duckduckgo"), expected);
  }
});

test("unsupported protocols and malformed explicit URLs never become web searches", () => {
  for (const input of [
    "javascript:alert(1)",
    "data:text/html,private",
    "file:///private/file",
    "blob:https://example.com/id",
    "about:blank",
    "ftp://example.com",
    "https://",
    "http://exa mple.com",
    "https://user:password@example.com",
  ]) {
    assert.throws(() => browserAddress(input));
  }
});

test("old and unrecognized preferences default to Google without losing workspaces", () => {
  const saved = serializeState(initial);
  for (const version of [1, 2, 3, 4]) {
    const { searchEngine, ...old } = saved;
    const restored = validateSaved({ ...old, version });
    assert.equal(restored.searchEngine, "google");
    assert.deepEqual(restored.workspaces, saved.workspaces);
  }
  assert.equal(
    validateSaved({ ...saved, searchEngine: "unknown" }).searchEngine,
    "google",
  );
});

test("the app-wide engine survives workspace switches, deletion and disk restart", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ono-search-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const s = useOS.getState();
  s.setSearchEngine("duckduckgo");
  s.newWorkspace();
  s.switchWorkspace("hq");
  assert.equal(useOS.getState().searchEngine, "duckduckgo");
  const saved = savedChange(serializeState(useOS.getState()), {
    action: "delete",
    workspaceId: "hq",
    confirmationId: "test",
  });
  const session = new WorkspaceSession(dir);
  session.save(saved, session.load().revision);
  useOS.setState(initial, true);
  s.hydrate(new WorkspaceSession(dir).load().state);
  assert.equal(useOS.getState().searchEngine, "duckduckgo");
  assert.deepEqual(serializeState(useOS.getState()), saved);
});
