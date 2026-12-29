import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
  mkdirSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { websiteOrigin } from "../src/shared/website-style";
import { ContentFolders } from "../src/main/content-folders";
import { WebsiteStyles } from "../src/main/website-styles";
import { validateWebsiteCSS } from "../src/main/website-style-css";
import { websiteStyleHost } from "../src/main/website-style-host";

const paper =
  "body { background-color: #f5f5f3; color: #111; } button[aria-pressed='true'] { background-color: #111; color: white; border-width: 2px; border-style: solid; }";
function fixture(t: any) {
  const dir = mkdtempSync(join(tmpdir(), "ono-site-style-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const internal = join(dir, "internal");
  const folders = new ContentFolders(internal, join(dir, "workspaces"), (ws) =>
    ["one", "two"].includes(ws),
  );
  const root = folders.ensure("one");
  folders.ensure("two");
  let changes = 0;
  const styles = new WebsiteStyles(folders, internal, () => changes++);
  return { dir, internal, folders, root, styles, changes: () => changes };
}
test("website styles use exact origins and reject executable or layout-changing CSS", () => {
  assert.equal(
    websiteOrigin("https://example.test:443/inbox?secret=1#draft"),
    "https://example.test",
  );
  for (const url of [
    "file:///tmp/a",
    "about:blank",
    "javascript:alert(1)",
    "https://u:p@example.test/",
  ])
    assert.equal(websiteOrigin(url), null);
  assert.match(validateWebsiteCSS(paper), /!important/);
  for (const css of [
    "@import 'https://evil.test';",
    "@media all { body {color:red} }",
    "body {background-image:url(https://evil.test/x)}",
    "body {fill:u\\72l(https://evil.test/x)}",
    "body {--leak:url(https://evil.test/x)}",
    "body{color:var(--unknown)}",
    "body{color:attr(value type(<color>))}",
    "body{color:}",
    "body{display:none}",
    "body{position:fixed}",
    "body{opacity:0}",
    "body::before{content:'sign in again'}",
    "body{font-size:0}",
    "body{border-width:1000px}",
    "body{animation:pulse 1s}",
    "body{& p {color:black}}",
    "/* empty */",
  ])
    assert.throws(() => validateWebsiteCSS(css), css);
});
test("styles are workspace files, opt-out survives restart, and origins and folder grants stay isolated", (t) => {
  const f = fixture(t),
    url = "https://example.test/path?private=value";
  const inspection = f.styles.read("one", f.root.token, url);
  assert.equal(inspection.css, null);
  const saved = f.styles.save(inspection, paper, () => {});
  assert.match(saved.path, /^e-ink\/example.test-[a-f0-9]{16}\.css$/);
  assert.ok(
    !readFileSync(join(f.root.path, saved.path), "utf8").includes("private"),
  );
  assert.match(f.styles.resolve("one", url)!, /background-color/);
  for (const other of [
    "http://example.test",
    "https://example.test:444",
    "https://sub.example.test",
    "https://example.test.evil.test",
  ])
    assert.equal(f.styles.resolve("one", other), undefined);
  assert.equal(f.styles.resolve("two", url), undefined);
  f.styles.toggle("one", url, false);
  assert.equal(
    new WebsiteStyles(f.folders, f.internal, () => {}).status("one", url)
      .enabled,
    false,
  );
  f.styles.toggle("one", url, true);
  f.folders.disconnect("one");
  assert.equal(f.styles.resolve("one", url), undefined);
  f.folders.attach("one", f.root.path);
  assert.equal(f.styles.status("one", url).enabled, false);
  assert.equal(f.styles.status("one", url).available, true);
});
test("edited CSS is validated on load; conflicts, opt-out, stale grants and symlinks prevent generation writes", (t) => {
  const f = fixture(t),
    url = "https://example.test";
  f.styles.save(f.styles.read("one", f.root.token, url), paper, () => {});
  let read = f.styles.read("one", f.root.token, url);
  writeFileSync(
    join(f.root.path, read.path),
    "body{background-image:url(https://evil.test)}",
  );
  assert.equal(f.styles.resolve("one", url), "");
  assert.ok(f.styles.status("one", url).error);
  assert.throws(() => f.styles.save(read, paper, () => {}), /changed/);
  read = f.styles.read("one", f.root.token, url);
  f.styles.toggle("one", url, false);
  assert.throws(() => f.styles.save(read, paper, () => {}), /settings changed/);
  read = f.styles.read("one", f.root.token, url);
  f.folders.disconnect("one");
  assert.throws(() => f.styles.save(read, paper, () => {}), /access changed/);
  const two = f.folders.info("two")!;
  symlinkSync(f.root.path, join(two.path, "e-ink"));
  assert.throws(() => f.styles.read("two", two.token, url), /Symbolic/);
});
test("style host binds saving to the inspected navigation and cancellation, while exposing no page contents", async (t) => {
  const f = fixture(t),
    signal = new AbortController();
  let url = "https://example.test/inbox",
    navigationId = "nav1",
    owned = true;
  const state = {
    get navigationId() {
      return navigationId;
    },
  };
  const wc = {
    getURL: () => url,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    executeJavaScriptInIsolatedWorld: async (world: number, scripts: any[]) => {
      assert.equal(world, 998);
      assert.ok(!scripts[0].code.includes("textContent"));
      assert.ok(!scripts[0].code.includes(".value"));
      return { samples: [{ selector: "body", color: "rgb(20,20,20)" }] };
    },
  };
  const host = websiteStyleHost(f.styles, (scope) => {
    if (!owned || scope.workspaceId !== "one" || scope.windowId !== "page")
      throw Error("Not owned");
    return { wc, state };
  });
  let inspection = await host.inspect(
    "one",
    f.root.token,
    "page",
    "https://example.test",
    signal.signal,
  );
  navigationId = "nav2";
  assert.throws(() => host.save(inspection, paper, () => {}), /changed/);
  inspection = await host.inspect(
    "one",
    f.root.token,
    "page",
    "https://example.test",
    signal.signal,
  );
  host.save(inspection, paper, () => {});
  inspection = await host.inspect(
    "one",
    f.root.token,
    "page",
    "https://example.test",
    signal.signal,
  );
  assert.throws(
    () =>
      host.save(inspection, paper, () => {
        throw Error("Cancelled");
      }),
    /Cancelled/,
  );
  owned = false;
  assert.throws(() => host.save(inspection, paper, () => {}), /Not owned/);
  owned = true;
  url = "https://other.test";
  await assert.rejects(
    host.inspect(
      "one",
      f.root.token,
      "page",
      "https://example.test",
      signal.signal,
    ),
    /changed/,
  );
});
test("corrupted preferences remain intact and missing or dangling files are never silently adopted", (t) => {
  const f = fixture(t),
    url = "https://example.test";
  writeFileSync(join(f.internal, "website-styles.json"), "broken");
  const broken = new WebsiteStyles(f.folders, f.internal, () => {});
  assert.ok(broken.status("one", url).error);
  assert.throws(
    () => broken.save(broken.read("one", f.root.token, url), paper, () => {}),
    /recovery/,
  );
  assert.equal(
    readFileSync(join(f.internal, "website-styles.json"), "utf8"),
    "broken",
  );
  mkdirSync(join(f.root.path, "e-ink"));
  symlinkSync(join(f.dir, "missing"), join(f.root.path, f.styles.file(url)));
  assert.throws(() => f.styles.read("one", f.root.token, url), /Symbolic/);
});
