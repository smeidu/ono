import { t as uiText } from "../shared/i18n";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import type { DownloadItem } from "electron";
import type {
  DownloadCommand,
  DownloadRecord,
  DownloadsSnapshot,
  DownloadState,
} from "../shared/downloads";

type SavedDownload = Omit<
  DownloadRecord,
  "active" | "canResume" | "canRetry" | "retrying"
> & { retryURL: string };
interface Dependencies {
  directory: string;
  publish(snapshot: DownloadsSnapshot): void;
  retry(url: string): Promise<void>;
  open(path: string): Promise<string>;
  reveal(path: string): void;
}
const states: DownloadState[] = [
  "awaiting-save",
  "downloading",
  "paused",
  "interrupted",
  "completed",
  "cancelled",
];
const number = (x: unknown): x is number =>
  typeof x === "number" && Number.isFinite(x) && x >= 0;
const automaticMessage =
  "A restored page requested this download automatically. Choose Download to start it, or download it again from its website.";
export function retryURL(value: string): string {
  try {
    const url = new URL(value);
    return value.length <= 8192 &&
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? value
      : "";
  } catch {
    return "";
  }
}
export function downloadFilename(value: string): string {
  const name = basename(value.replace(/\\/g, "/"))
    .replace(/[\x00-\x1f\x7f]/g, "")
    .slice(0, 180)
    .trim();
  return !name || /^\.+$/.test(name) ? "download" : name;
}
function sourceName(url: string) {
  try {
    return new URL(url).hostname || "Generated file";
  } catch {
    return "Website";
  }
}

/** Owns only browser download history and Electron DownloadItems; never deletes downloaded files. */
export class DownloadManager {
  private records: SavedDownload[] = [];
  private live = new Map<string, DownloadItem>();
  private retrying = new Set<string>();
  private revision = 0;
  private warning?: string;
  private historyWritable = true;
  private timer?: ReturnType<typeof setTimeout>;
  private file: string;
  constructor(
    runtime: string,
    private deps: Dependencies,
  ) {
    this.file = join(runtime, "downloads-v1.json");
    if (!existsSync(this.file)) return;
    try {
      if (lstatSync(this.file).size > 2_000_000)
        throw Error("Oversized history");
      const saved = JSON.parse(readFileSync(this.file, "utf8"));
      if (
        saved?.version !== 1 ||
        !Array.isArray(saved.items) ||
        saved.items.length > 1000
      )
        throw Error("Invalid history");
      const ids = new Set<string>();
      this.records = saved.items
        .map((r: any): SavedDownload => {
          if (
            !r ||
            typeof r.id !== "string" ||
            !/^[\w-]{1,80}$/.test(r.id) ||
            ids.has(r.id) ||
            typeof r.filename !== "string" ||
            r.filename.length > 500 ||
            typeof r.source !== "string" ||
            r.source.length > 500 ||
            typeof r.path !== "string" ||
            r.path.length > 4096 ||
            (r.path && !isAbsolute(r.path)) ||
            !states.includes(r.state) ||
            !number(r.receivedBytes) ||
            !number(r.totalBytes) ||
            !number(r.startedAt) ||
            !number(r.updatedAt) ||
            typeof r.retryURL !== "string"
          )
            throw Error("Invalid record");
          ids.add(r.id);
          const interrupted = [
            "awaiting-save",
            "downloading",
            "paused",
            "interrupted",
          ].includes(r.state);
          return {
            id: r.id,
            filename: downloadFilename(r.filename),
            source: r.source,
            path: r.path,
            state: interrupted ? "interrupted" : r.state,
            receivedBytes: r.receivedBytes,
            totalBytes: r.totalBytes,
            startedAt: r.startedAt,
            updatedAt: r.updatedAt,
            retryURL: retryURL(r.retryURL),
            ...(r.blockedAutomatic === true
              ? { blockedAutomatic: true, message: automaticMessage }
              : {}),
            ...(interrupted
              ? {
                  message:
                    "This download did not finish. Retry or download it again from the website.",
                }
              : {}),
          };
        })
        .slice(0, 200);
    } catch {
      this.records = [];
      // Preserve unreadable history before creating any new history.
      try {
        renameSync(this.file, this.file + `.unreadable-${randomUUID()}`);
      } catch {
        this.historyWritable = false;
        this.warning =
          "Download history could not be loaded or saved. Your downloaded files are unaffected.";
        return;
      }
      this.warning =
        "Previous download history could not be loaded. A backup was preserved; your files are unaffected.";
    }
  }
  get activeCount() {
    return this.live.size + this.retrying.size;
  }
  snapshot(): DownloadsSnapshot {
    return {
      revision: this.revision,
      items: this.records.map(({ retryURL: url, ...r }) => ({
        ...r,
        active: this.live.has(r.id),
        canResume: this.live.get(r.id)?.canResume() ?? false,
        canRetry:
          !this.live.has(r.id) &&
          !!url &&
          r.state !== "completed" &&
          !this.retrying.has(r.id),
        retrying: this.retrying.has(r.id),
      })),
      ...(this.warning ? { warning: this.warning } : {}),
    };
  }
  private publish(persist = false) {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (persist) {
      // Keep every in-flight download and the newest 200 finished entries.
      let finished = 0;
      this.records = this.records.filter(
        (r) =>
          this.live.has(r.id) || this.retrying.has(r.id) || ++finished <= 200,
      );
      try {
        if (!this.historyWritable) throw Error("History unavailable");
        const temp = this.file + `.${process.pid}.tmp`;
        writeFileSync(
          temp,
          JSON.stringify({ version: 1, items: this.records }),
          { mode: 0o600 },
        );
        renameSync(temp, this.file);
      } catch {
        this.warning =
          "Download history could not be saved. Downloads can continue; check that app storage is writable.";
      }
    }
    this.revision++;
    this.deps.publish(this.snapshot());
  }
  holdAutomatic(item: DownloadItem, sourceURL: string) {
    const now = Date.now();
    const url = retryURL(item.getURLChain()[0] || item.getURL());
    const existing = this.records.find(
      (r) =>
        r.blockedAutomatic &&
        r.retryURL === url &&
        r.filename === downloadFilename(item.getFilename()),
    );
    if (existing) return existing.id;
    const record: SavedDownload = {
      id: randomUUID(),
      filename: downloadFilename(item.getFilename()),
      source: sourceName(sourceURL || item.getURL()),
      path: "",
      // Older builds can still read this history as a cancelled transfer.
      state: "cancelled",
      blockedAutomatic: true,
      message: automaticMessage,
      receivedBytes: 0,
      totalBytes: item.getTotalBytes(),
      startedAt: now,
      updatedAt: now,
      retryURL: url,
    };
    this.records.unshift(record);
    this.publish(true);
    return record.id;
  }
  track(item: DownloadItem, sourceURL: string) {
    const now = Date.now();
    const record: SavedDownload = {
      id: randomUUID(),
      filename: downloadFilename(item.getFilename()),
      source: sourceName(sourceURL || item.getURL()),
      path: "",
      state: "awaiting-save",
      receivedBytes: 0,
      totalBytes: item.getTotalBytes(),
      startedAt: now,
      updatedAt: now,
      retryURL: retryURL(item.getURLChain()[0] || item.getURL()),
    };
    item.setSaveDialogOptions({
      title: uiText("Save download"),
      defaultPath: join(this.deps.directory, record.filename),
    });
    this.records.unshift(record);
    this.live.set(record.id, item);
    const update = () => {
      record.path = item.getSavePath();
      if (record.path) record.filename = basename(record.path);
      record.receivedBytes = item.getReceivedBytes();
      record.totalBytes = item.getTotalBytes();
      record.updatedAt = Date.now();
    };
    item.on("updated", (_event, state) => {
      update();
      record.state =
        state === "interrupted"
          ? "interrupted"
          : item.isPaused()
            ? "paused"
            : record.path
              ? "downloading"
              : "awaiting-save";
      record.message =
        state === "interrupted"
          ? "Connection interrupted. Resume if available, or cancel and retry."
          : undefined;
      if (!this.timer) this.timer = setTimeout(() => this.publish(), 200);
    });
    item.once("done", (_event, state) => {
      update();
      this.live.delete(record.id);
      record.state = state;
      record.message =
        state === "interrupted"
          ? "Download failed. Retry or download it again from the website."
          : undefined;
      this.publish(true);
    });
    this.publish(true);
    return record.id;
  }
  async command(input: DownloadCommand): Promise<DownloadsSnapshot> {
    if (!input || typeof input !== "object")
      throw Error("Invalid download action");
    if (input.action === "list") return this.snapshot();
    if (input.action === "open-folder") {
      const error = await this.deps.open(this.deps.directory);
      if (error) throw Error(error);
      return this.snapshot();
    }
    if (input.action === "clear-finished") {
      this.records = this.records.filter(
        (r) => this.live.has(r.id) || this.retrying.has(r.id),
      );
      this.publish(true);
      return this.snapshot();
    }
    const record = this.records.find(
      (r) => r.id === (input as { id?: unknown }).id,
    );
    if (!record) throw Error("This download is no longer in the list.");
    const item = this.live.get(record.id);
    switch (input.action) {
      case "pause":
        if (!item || record.state !== "downloading")
          throw Error("This download cannot be paused.");
        item.pause();
        record.state = "paused";
        break;
      case "resume":
        if (
          !item ||
          !item.canResume() ||
          !["paused", "interrupted"].includes(record.state)
        )
          throw Error("This download cannot resume. Cancel it and retry.");
        item.resume();
        record.state = "downloading";
        record.message = undefined;
        break;
      case "cancel":
        if (!item) throw Error("This download has already finished.");
        item.cancel();
        return this.snapshot();
      case "retry":
        if (
          item ||
          !record.retryURL ||
          record.state === "completed" ||
          this.retrying.has(record.id)
        )
          throw Error("Download this file again from its original website.");
        this.retrying.add(record.id);
        this.publish();
        try {
          await this.deps.retry(record.retryURL);
        } finally {
          this.retrying.delete(record.id);
          this.publish();
        }
        return this.snapshot();
      case "open":
      case "reveal":
        if (
          record.state !== "completed" ||
          !record.path ||
          !existsSync(record.path) ||
          !lstatSync(record.path).isFile()
        )
          throw Error(
            "This file was moved or removed. Check Finder for its current location.",
          );
        if (input.action === "reveal") this.deps.reveal(record.path);
        else {
          const error = await this.deps.open(record.path);
          if (error) throw Error(error);
        }
        return this.snapshot();
      case "remove":
        if (item || this.retrying.has(record.id))
          throw Error("Cancel this download before removing it from the list.");
        this.records = this.records.filter((r) => r !== record);
        break;
      default:
        throw Error("Unknown download action");
    }
    record.updatedAt = Date.now();
    this.publish(true);
    return this.snapshot();
  }
  dispose() {
    for (const item of this.live.values()) item.cancel();
    clearTimeout(this.timer);
    this.timer = undefined;
    this.publish(true);
  }
}
