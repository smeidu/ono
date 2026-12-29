import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ContentFolders } from "../src/main/content-folders";
import { FilePreviews } from "../src/main/file-preview";

test("file previews stream ranges, scope URLs to one file and revoke old grants", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ono-preview-"));
  const folders = new ContentFolders(
    join(dir, "state"),
    join(dir, "files"),
    () => true,
  );
  const previews = new FilePreviews(folders);
  try {
    const g = folders.ensure("a");
    writeFileSync(join(g.path, "movie.mp4"), "0123456789");
    writeFileSync(join(g.path, "note.md"), "# A note");
    writeFileSync(join(g.path, "binary.dat"), Buffer.from([1, 0, 2]));
    const p = await previews.open("a", g.token, "movie.mp4");
    assert.equal(p.mime, "video/mp4");
    const range = await fetch(p.url!, { headers: { Range: "bytes=2-5" } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get("content-range"), "bytes 2-5/10");
    assert.equal(await range.text(), "2345");
    assert.equal(
      (await fetch(p.url!, { headers: { Range: "bytes=100-" } })).status,
      416,
    );
    assert.equal((await fetch(p.url! + "/note.md")).status, 404);
    assert.equal(
      (await previews.open("a", g.token, "note.md")).text,
      "# A note",
    );
    assert.match(
      (await previews.open("a", g.token, "binary.dat")).unavailable!,
      /No preview/,
    );
    symlinkSync(join(g.path, "movie.mp4"), join(g.path, "linked.mp4"));
    await assert.rejects(previews.open("a", g.token, "linked.mp4"), /links/);
    await assert.rejects(previews.open("a", g.token, "../outside.pdf"));
    folders.disconnect("a");
    assert.equal((await fetch(p.url!)).status, 404);
  } finally {
    previews.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
