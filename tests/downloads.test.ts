import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { DownloadItem } from "electron";
import {
  DownloadManager,
  downloadFilename,
  retryURL,
} from "../src/main/downloads";
import { downloadBytes, type DownloadsSnapshot } from "../src/shared/downloads";

class Item extends EventEmitter {
  filename = "example.zip";
  path = "";
  url = "https://files.example/download.zip?signature=local-private";
  received = 0;
  total = 1000;
  paused = false;
  resumable = true;
  options: any;
  getFilename() {
    return this.filename;
  }
  getSavePath() {
    return this.path;
  }
  getURL() {
    return this.url;
  }
  getURLChain() {
    return [this.url];
  }
  getReceivedBytes() {
    return this.received;
  }
  getTotalBytes() {
    return this.total;
  }
  canResume() {
    return this.resumable;
  }
  isPaused() {
    return this.paused;
  }
  setSaveDialogOptions(options: unknown) {
    this.options = options;
  }
  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
  }
  cancel() {
    this.emit("done", {}, "cancelled");
  }
  asItem() {
    return this as unknown as DownloadItem;
  }
}
function fixture(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), "ono-download-test-"));
  const snapshots: DownloadsSnapshot[] = [],
    opened: string[] = [],
    revealed: string[] = [],
    retries: string[] = [];
  const deps = {
    directory: dir,
    publish: (s: DownloadsSnapshot) => snapshots.push(s),
    open: async (p: string) => {
      opened.push(p);
      return "";
    },
    reveal: (p: string) => {
      revealed.push(p);
    },
    retry: async (url: string) => {
      retries.push(url);
    },
  };
  const manager = new DownloadManager(dir, deps);
  t.after(() => {
    manager.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  const item = new Item();
  const start = () =>
    manager.track(
      item.asItem(),
      "https://website.example/private/page?token=secret",
    );
  return {
    dir,
    manager,
    item,
    start,
    deps,
    snapshots,
    opened,
    revealed,
    retries,
  };
}

test("downloads expose progress and native save choices without exposing request URLs to the renderer", async (t) => {
  const { dir, manager, item, start, opened } = fixture(t);
  item.filename = "../../example.zip";
  const id = start();
  assert.equal(item.options.defaultPath, join(dir, "example.zip"));
  assert.equal(manager.snapshot().items[0].state, "awaiting-save");
  item.path = join(dir, "user-renamed.zip");
  item.received = 350;
  item.emit("updated", {}, "progressing");
  const r = manager.snapshot().items[0];
  assert.equal(r.filename, "user-renamed.zip");
  assert.equal(r.state, "downloading");
  assert.equal(r.receivedBytes, 350);
  assert.equal(r.source, "website.example");
  assert.ok(!JSON.stringify(r).includes("signature"));
  await assert.rejects(
    manager.command({ action: "open", id }),
    /moved or removed/,
  );
  assert.deepEqual(opened, []);
});

test("pause/resume/cancel work per download and completed files require explicit open/reveal", async (t) => {
  const { dir, manager, item, start, opened, revealed } = fixture(t);
  const id = start();
  item.path = join(dir, "example.zip");
  item.received = 10;
  item.emit("updated", {}, "progressing");
  await manager.command({ action: "pause", id });
  assert.equal(item.paused, true);
  assert.equal(manager.snapshot().items[0].state, "paused");
  await manager.command({ action: "resume", id });
  assert.equal(item.paused, false);
  writeFileSync(item.path, "downloaded bytes");
  item.received = item.total;
  item.emit("done", {}, "completed");
  assert.equal(manager.activeCount, 0);
  assert.deepEqual(opened, []);
  assert.deepEqual(revealed, []);
  await manager.command({ action: "open", id });
  await manager.command({ action: "reveal", id });
  assert.deepEqual(opened, [item.path]);
  assert.deepEqual(revealed, [item.path]);
  await assert.rejects(manager.command({ action: "retry", id }));
  rmSync(item.path);
  await assert.rejects(
    manager.command({ action: "open", id }),
    /moved or removed/,
  );
});

test("cancel, failed retry and invalid actions do not affect unrelated downloads", async (t) => {
  const { manager, item, start, retries } = fixture(t);
  const id = start();
  const other = new Item();
  const otherId = manager.track(other.asItem(), "https://other.example");
  await manager.command({ action: "cancel", id });
  assert.equal(
    manager.snapshot().items.find((r) => r.id === id)?.state,
    "cancelled",
  );
  assert.equal(
    manager.snapshot().items.find((r) => r.id === otherId)?.active,
    true,
  );
  await manager.command({ action: "retry", id });
  assert.deepEqual(retries, [item.url]);
  await assert.rejects(
    manager.command({ action: "remove", id: otherId }),
    /Cancel/,
  );
  await assert.rejects(
    manager.command({ action: "open", id: "/tmp/arbitrary" }),
    /no longer/,
  );
  await assert.rejects(
    manager.command({ action: "unknown", id } as any),
    /Unknown/,
  );
});

test("clear finished and remove only forget history, preserving files and active downloads", async (t) => {
  const { dir, manager, item, start } = fixture(t);
  const id = start();
  item.path = join(dir, "example.zip");
  writeFileSync(item.path, "ZIP");
  item.emit("done", {}, "completed");
  await manager.command({ action: "remove", id });
  assert.equal(readFileSync(item.path, "utf8"), "ZIP");
  const activeId = manager.track(new Item().asItem(), "https://example.org");
  const done = new Item();
  done.path = join(dir, "another.zip");
  writeFileSync(done.path, "ANOTHER");
  manager.track(done.asItem(), "https://example.org");
  done.emit("done", {}, "completed");
  await manager.command({ action: "clear-finished" });
  assert.deepEqual(
    manager.snapshot().items.map((r) => r.id),
    [activeId],
  );
  assert.equal(readFileSync(done.path, "utf8"), "ANOTHER");
});

test("reopening preserves finished history and marks unfinished transfers interrupted without restarting requests", async (t) => {
  const { dir, manager, item, start, deps, retries } = fixture(t);
  const activeId = start();
  const done = new Item();
  done.path = join(dir, "done.zip");
  const doneId = manager.track(done.asItem(), "https://example.org");
  done.emit("done", {}, "completed");
  const restored = new DownloadManager(dir, deps);
  assert.equal(restored.activeCount, 0);
  const active = restored.snapshot().items.find((r) => r.id === activeId)!;
  assert.equal(active.state, "interrupted");
  assert.equal(active.canResume, false);
  assert.equal(active.canRetry, true);
  assert.equal(
    restored.snapshot().items.find((r) => r.id === doneId)?.state,
    "completed",
  );
  assert.deepEqual(retries, []);
  assert.equal(statSync(join(dir, "downloads-v1.json")).mode & 0o777, 0o600);
  item.cancel();
});

test("malformed history is preserved; generated-file and credential URLs are not retryable", async (t) => {
  const { dir, deps, manager } = fixture(t);
  const file = join(dir, "downloads-v1.json");
  writeFileSync(file, "broken history");
  const restored = new DownloadManager(dir, deps);
  assert.match(restored.snapshot().warning!, /backup/);
  const backup = readdirSync(dir).find((p) => p.includes("unreadable"))!;
  assert.equal(readFileSync(join(dir, backup), "utf8"), "broken history");
  const item = new Item();
  item.url = "blob:https://example.org/secret";
  const id = manager.track(item.asItem(), "https://example.org");
  item.cancel();
  assert.equal(manager.snapshot().items[0].canRetry, false);
  await assert.rejects(
    manager.command({ action: "retry", id }),
    /original website/,
  );
  assert.equal(retryURL("https://user:password@example.org/a.zip"), "");
  assert.equal(retryURL("file:///tmp/a"), "");
  assert.equal(downloadFilename("../bad\nname.zip"), "badname.zip");
  assert.equal(downloadBytes(0), "0 B");
  assert.equal(downloadBytes(1000000), "1.0 MB");
});

test("automatic downloads from restoration are held without a Save dialog or replay, including after restart", async (t) => {
  const { dir, manager, item, deps, retries } = fixture(t);
  const id = manager.holdAutomatic(
    item.asItem(),
    "https://website.example/start",
  );
  assert.equal(item.options, undefined);
  assert.equal(manager.activeCount, 0);
  const held = manager.snapshot().items[0];
  assert.equal(held.blockedAutomatic, true);
  assert.equal(held.active, false);
  assert.equal(held.canRetry, true);
  assert.equal(held.receivedBytes, 0);
  assert.equal(
    manager.holdAutomatic(item.asItem(), "https://website.example/start"),
    id,
  );
  assert.equal(manager.snapshot().items.length, 1);
  const reopened = new DownloadManager(dir, deps);
  assert.equal(reopened.snapshot().items[0].blockedAutomatic, true);
  await reopened.command({ action: "list" });
  assert.deepEqual(retries, []);
  await reopened.command({ action: "retry", id });
  assert.deepEqual(retries, [item.url]);
  reopened.dispose();
});
