import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  statfs,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  UPDATE_FEED,
  UPDATE_ORIGIN,
  appUpdateRelease,
  compareUpdateVersions,
  type AppUpdatePreferences,
  type AppUpdateRelease,
  type AppUpdateSnapshot,
} from "../shared/app-updates";

export interface UpdateInstaller {
  stage(archive: string, release: AppUpdateRelease): Promise<void>;
  install(): void;
}
type Options = {
  runtime: string;
  version: string;
  canCheck: boolean;
  installationNote?: string;
  installer?: UpdateInstaller;
  fetch: typeof fetch;
  publish(snapshot: AppUpdateSnapshot): void;
};
const INTERVAL = 4 * 60 * 60 * 1000;
async function hashFile(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export class AppUpdates {
  private state: AppUpdateSnapshot;
  private timer?: ReturnType<typeof setTimeout>;
  private operation?: Promise<AppUpdateSnapshot>;
  private abort?: AbortController;
  private automaticDownload = false;
  private started = false;
  private disposed = false;
  private lastAttempt = 0;
  private settingsWrites: Promise<void> = Promise.resolve();
  private readonly settings: string;
  private readonly cache: string;
  private constructor(
    private options: Options,
    state: AppUpdateSnapshot,
  ) {
    this.state = state;
    this.settings = join(options.runtime, "app-updates.json");
    this.cache = join(options.runtime, "app-update-cache");
  }
  static async create(options: Options) {
    // Only a public Mac installation with a writable update destination gets
    // automatic traffic by default. Saved choices always take precedence.
    const automatic = options.canCheck && !!options.installer;
    let preferences = { autoCheck: automatic, autoDownload: automatic },
      lastChecked: number | undefined,
      message: string | undefined;
    try {
      const saved = JSON.parse(
        await readFile(join(options.runtime, "app-updates.json"), "utf8"),
      );
      if (
        (saved.schema !== 1 && saved.schema !== 2) ||
        typeof saved.autoCheck !== "boolean" ||
        typeof saved.autoDownload !== "boolean" ||
        (saved.lastChecked !== undefined &&
          (!Number.isSafeInteger(saved.lastChecked) || saved.lastChecked < 0))
      )
        throw Error("Invalid preferences");
      preferences = {
        // Keep pre-alpha profiles paused as in 0.1.29 and 0.1.30.
        autoCheck: saved.schema === 2 && saved.autoCheck,
        autoDownload:
          saved.schema === 2 && saved.autoCheck && saved.autoDownload,
      };
      lastChecked = saved.lastChecked;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        preferences = { autoCheck: false, autoDownload: false };
        message =
          "Update preferences could not be read. Automatic checks are paused; choose your preferences again.";
      }
    }
    return new AppUpdates(options, {
      revision: 0,
      currentVersion: options.version,
      phase: "idle",
      preferences,
      canCheck: options.canCheck,
      canInstall: !!options.installer,
      installationNote: options.installationNote,
      lastChecked,
      message,
    });
  }
  snapshot() {
    return structuredClone(this.state);
  }
  private publish(value: Partial<AppUpdateSnapshot>) {
    if (this.disposed) return;
    this.state = { ...this.state, ...value, revision: this.state.revision + 1 };
    this.options.publish(this.snapshot());
  }
  private persist(change: {
    preferences?: AppUpdatePreferences;
    lastChecked?: number;
  }) {
    this.settingsWrites = this.settingsWrites
      .catch(() => {})
      .then(async () => {
        const preferences = change.preferences ?? this.state.preferences;
        const lastChecked = change.lastChecked ?? this.state.lastChecked;
        await mkdir(this.options.runtime, { recursive: true, mode: 0o700 });
        const path = this.settings + ".tmp";
        await writeFile(
          path,
          JSON.stringify({ schema: 2, ...preferences, lastChecked }),
          { mode: 0o600 },
        );
        await rename(path, this.settings);
        this.publish({ preferences, lastChecked });
      });
    return this.settingsWrites;
  }
  async preferences(value: AppUpdatePreferences) {
    if (
      typeof value.autoCheck !== "boolean" ||
      typeof value.autoDownload !== "boolean"
    )
      throw Error("Invalid update preferences");
    const preferences = {
      autoCheck: value.autoCheck,
      autoDownload: value.autoCheck && value.autoDownload,
    };
    await this.persist({ preferences });
    if (
      (!preferences.autoDownload || !preferences.autoCheck) &&
      this.automaticDownload
    )
      this.cancel();
    this.schedule();
    if (
      preferences.autoCheck &&
      preferences.autoDownload &&
      this.options.installer &&
      this.state.phase === "available" &&
      !this.operation
    ) {
      this.automaticDownload = true;
      void this.download().catch(() => {});
    }
    return this.snapshot();
  }
  start() {
    this.started = true;
    this.schedule(true);
  }
  private schedule(afterLaunch = false) {
    clearTimeout(this.timer);
    if (
      !this.started ||
      this.disposed ||
      !this.state.canCheck ||
      !this.state.preferences.autoCheck
    )
      return;
    const remaining =
      INTERVAL -
      (Date.now() - Math.max(this.state.lastChecked ?? 0, this.lastAttempt));
    this.timer = setTimeout(
      () => {
        void this.check();
      },
      afterLaunch ? 10_000 : Math.min(INTERVAL, Math.max(10_000, remaining)),
    );
    this.timer.unref?.();
  }
  private run(task: () => Promise<void>) {
    if (this.operation) return this.operation;
    const abort = (this.abort = new AbortController());
    this.operation = (async () => {
      try {
        await task();
      } catch (error) {
        if (abort.signal.aborted)
          this.publish({
            phase: this.state.release ? "available" : "idle",
            progress: undefined,
            message: undefined,
          });
        else
          this.publish({
            phase: "error",
            progress: undefined,
            message:
              error instanceof UpdateFailure
                ? error.message
                : "The update could not be completed. Your current ONO installation is unchanged. Try again when you’re online.",
          });
      } finally {
        abort.abort(); // Close any unread HTTP response after a failure as well.
        this.operation = undefined;
        this.abort = undefined;
        this.automaticDownload = false;
        this.schedule();
      }
      return this.snapshot();
    })();
    return this.operation;
  }
  check() {
    if (
      !this.state.canCheck ||
      ["ready", "restarting", "verifying"].includes(this.state.phase)
    )
      return Promise.resolve(this.snapshot());
    return this.run(async () => {
      this.lastAttempt = Date.now();
      this.publish({
        phase: "checking",
        message: undefined,
        progress: undefined,
      });
      const reply = await this.options.fetch(UPDATE_FEED, {
        redirect: "error",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: AbortSignal.any([
          this.abort!.signal,
          AbortSignal.timeout(15_000),
        ]),
      });
      if (reply.status !== 404 && !reply.ok)
        throw Error("Update service unavailable");
      let release: AppUpdateRelease | undefined;
      if (reply.status !== 404) {
        const reader = reply.body?.getReader();
        if (!reader) throw Error("Missing update information");
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            bytes += chunk.value.length;
            if (bytes > 64_000)
              throw new UpdateFailure(
                "The update information could not be verified.",
              );
            chunks.push(chunk.value);
          }
          release = appUpdateRelease(
            JSON.parse(Buffer.concat(chunks).toString("utf8")),
          );
        } finally {
          await reader.cancel().catch(() => {});
        }
      }
      this.abort!.signal.throwIfAborted();
      const lastChecked = Date.now();
      await this.persist({ lastChecked });
      if (
        !release ||
        compareUpdateVersions(release.version, this.options.version) <= 0
      ) {
        this.publish({
          phase: "idle",
          release: undefined,
          lastChecked,
          message: release
            ? "You’re up to date."
            : "No public update has been published yet.",
        });
        return;
      }
      this.publish({ phase: "available", release, lastChecked });
      if (
        this.state.preferences.autoCheck &&
        this.state.preferences.autoDownload &&
        this.options.installer
      ) {
        this.automaticDownload = true;
        await this.downloadRelease(release);
      }
    });
  }
  download() {
    if (!this.options.installer)
      return Promise.reject(
        new UpdateFailure(
          this.state.installationNote ||
            "Install the public ONO app to enable automatic updates.",
        ),
      );
    if (["ready", "restarting", "verifying"].includes(this.state.phase))
      return Promise.resolve(this.snapshot());
    const release = this.state.release;
    if (!release)
      return Promise.reject(new UpdateFailure("Check for an update first."));
    return this.run(() => this.downloadRelease(release));
  }
  private async downloadRelease(release: AppUpdateRelease) {
    const installer = this.options.installer!;
    await mkdir(this.cache, { recursive: true, mode: 0o700 });
    const archive = join(this.cache, release.sha256 + ".zip");
    this.publish({
      phase: "downloading",
      message: undefined,
      progress: { transferred: 0, total: release.bytes, percent: 0 },
    });
    let cached = false;
    try {
      cached = (await hashFile(archive)) === release.sha256;
    } catch {
      /* Download a fresh verified archive. */
    }
    if (!cached) {
      const disk = await statfs(this.cache);
      if (disk.bavail * disk.bsize < release.bytes * 4 + 150_000_000)
        throw new UpdateFailure(
          "There isn’t enough free space to prepare the update. Free some storage and try again.",
        );
      const directory = await mkdtemp(join(this.cache, "download-"));
      const partial = join(directory, "update.part");
      const timeout = new AbortController();
      let idle: ReturnType<typeof setTimeout>;
      const touch = () => {
        clearTimeout(idle);
        idle = setTimeout(() => timeout.abort(), 60_000);
        idle.unref?.();
      };
      const signal = AbortSignal.any([
        this.abort!.signal,
        timeout.signal,
        AbortSignal.timeout(20 * 60_000),
      ]);
      let file: Awaited<ReturnType<typeof open>> | undefined;
      try {
        touch();
        const reply = await this.options.fetch(UPDATE_ORIGIN + release.url, {
          redirect: "error",
          cache: "no-store",
          signal,
        });
        if (!reply.ok || !reply.body) throw Error("Download unavailable");
        const length = reply.headers.get("content-length");
        if (length !== null && Number(length) !== release.bytes)
          throw new UpdateFailure(
            "The update download did not match its published size. Please try again.",
          );
        file = await open(partial, "wx", 0o600);
        const reader = reply.body.getReader(),
          hash = createHash("sha256");
        let transferred = 0,
          lastProgress = 0;
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            signal.throwIfAborted();
            touch();
            transferred += chunk.value.length;
            if (transferred > release.bytes)
              throw new UpdateFailure(
                "The update download did not match its published size.",
              );
            hash.update(chunk.value);
            await file.writeFile(chunk.value);
            if (
              Date.now() - lastProgress > 150 ||
              transferred === release.bytes
            ) {
              lastProgress = Date.now();
              this.publish({
                progress: {
                  transferred,
                  total: release.bytes,
                  percent: Math.floor((transferred / release.bytes) * 100),
                },
              });
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
        if (
          transferred !== release.bytes ||
          hash.digest("hex") !== release.sha256
        )
          throw new UpdateFailure(
            "The update download could not be verified. Your current ONO installation is unchanged; please try again.",
          );
        await file.sync();
        await file.close();
        file = undefined;
        signal.throwIfAborted();
        await rename(partial, archive);
      } finally {
        clearTimeout(idle!);
        await file?.close().catch(() => {});
        await rm(directory, { recursive: true, force: true });
      }
    }
    this.abort!.signal.throwIfAborted();
    this.publish({ phase: "verifying", progress: undefined });
    try {
      await installer.stage(archive, release);
    } catch {
      await rm(archive, { force: true });
      throw new UpdateFailure(
        "The update could not be verified or prepared. Your current ONO installation is unchanged. Try again, or download ONO from the website.",
      );
    }
    this.publish({ phase: "ready", message: undefined });
    for (const name of await readdir(this.cache).catch(() => [])) {
      if (/^[a-f0-9]{64}\.zip$/.test(name) && name !== release.sha256 + ".zip")
        await rm(join(this.cache, name), { force: true }).catch(() => {});
    }
  }
  cancel() {
    if (["checking", "downloading"].includes(this.state.phase))
      this.abort?.abort();
    return this.snapshot();
  }
  assertReady() {
    if (this.state.phase !== "ready" || !this.options.installer)
      throw Error("The update is not ready to install.");
  }
  install() {
    this.assertReady();
    this.publish({ phase: "restarting" });
    try {
      this.options.installer!.install();
    } catch (error) {
      this.publish({
        phase: "ready",
        message: "Restart could not be started. Please try again.",
      });
      throw error;
    }
  }
  restartDidNotExit() {
    if (this.state.phase === "restarting")
      this.publish({
        phase: "ready",
        message:
          "Restart did not finish. Your current ONO is still open; please try again.",
      });
  }
  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.abort?.abort();
  }
}
class UpdateFailure extends Error {}
