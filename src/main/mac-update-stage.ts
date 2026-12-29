import { writableInstallation } from "./update-location";
import { app, autoUpdater } from "electron";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AppUpdateRelease } from "../shared/app-updates";
import { UPDATE_BUNDLE } from "../shared/app-updates";
import type { UpdateInstaller } from "./app-updates";

/** Squirrel verifies the signed app against the running app's designated requirement.
 * It receives only the local ZIP that AppUpdates has already checked by size/SHA-256.
 * Application replacement is performed by Squirrel after quit, never by this process.
 */
export class MacUpdateInstaller implements UpdateInstaller {
  private ready = false;
  constructor(private bundleId: string = UPDATE_BUNDLE) {
    // Native errors must never become unhandled EventEmitter exceptions.
    autoUpdater.on("error", () => {});
  }
  async stage(archive: string, release: AppUpdateRelease) {
    const execute = promisify(execFile);
    // Bind feed metadata to the bundle that Squirrel will authenticate. Reading
    // only Info.plist avoids extracting an untrusted app or loading its code.
    const entries = (
      await execute("/usr/bin/zipinfo", ["-1", archive], {
        maxBuffer: 8 * 1024 * 1024,
        timeout: 15_000,
      })
    ).stdout.split("\n");
    const files = new Set<string>();
    for (const name of entries.filter(Boolean)) {
      const parts = name.split("/");
      const appleDouble =
        name.startsWith("__MACOSX/") &&
        (name.endsWith("/") || parts.at(-1)!.startsWith("._"));
      if (
        parts.some((part) => part === "." || part === "..") ||
        !(name.startsWith("ONO.app/") || appleDouble)
      )
        throw Error(
          "The update archive contains an unexpected application or path.",
        );
      if (!name.endsWith("/")) {
        const canonical = name.normalize("NFD").toLowerCase();
        if (files.has(canonical))
          throw Error("The update archive contains conflicting file paths.");
        files.add(canonical);
      }
    }
    if (
      entries.filter((name) => name === "ONO.app/Contents/Info.plist")
        .length !== 1
    )
      throw Error(
        "The archive must contain exactly one ONO application manifest.",
      );
    const info = await execute(
      "/usr/bin/unzip",
      ["-p", archive, "ONO.app/Contents/Info.plist"],
      { encoding: "buffer", maxBuffer: 256_000, timeout: 15_000 },
    );
    const infoPath = join(dirname(archive), "candidate-info.plist");
    await writeFile(infoPath, info.stdout, { mode: 0o600 });
    const field = async (name: string) =>
      (
        await execute(
          "/usr/bin/plutil",
          ["-extract", name, "raw", "-o", "-", infoPath],
          { maxBuffer: 4096, timeout: 5000 },
        )
      ).stdout.trim();
    if (
      (await field("CFBundleIdentifier")) !== this.bundleId ||
      (await field("CFBundleShortVersionString")) !== release.version ||
      (await field("LSMinimumSystemVersion")) !== "26.0"
    )
      throw Error(
        "The downloaded app does not match the offered version, application or supported macOS.",
      );
    const feed = join(dirname(archive), "squirrel-feed.json");
    await mkdir(dirname(feed), { recursive: true, mode: 0o700 });
    await writeFile(
      feed,
      JSON.stringify({
        url: pathToFileURL(archive).href,
        name: release.version,
        notes:
          "Restart ONO to apply this update. Your saved workspaces will reopen.",
        pub_date: release.releasedAt,
      }),
      { mode: 0o600 },
    );
    if (
      this.bundleId === UPDATE_BUNDLE &&
      !writableInstallation(app.getPath("exe"), app.getPath("home"))
    )
      throw Error("The ONO installation is no longer writable.");
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        autoUpdater.removeListener("update-downloaded", downloaded);
        autoUpdater.removeListener("error", failed);
        autoUpdater.removeListener("update-not-available", unavailable);
      };
      const downloaded = () => {
        cleanup();
        this.ready = true;
        resolve();
      };
      const failed = (error: Error) => {
        cleanup();
        reject(error);
      };
      const unavailable = () =>
        failed(Error("The native updater did not accept the update."));
      autoUpdater.once("update-downloaded", downloaded);
      autoUpdater.once("error", failed);
      autoUpdater.once("update-not-available", unavailable);
      try {
        autoUpdater.setFeedURL({ url: pathToFileURL(feed).href });
        autoUpdater.checkForUpdates();
      } catch (error) {
        failed(error as Error);
      }
    });
  }
  install() {
    if (!this.ready) throw Error("The signed update has not been prepared.");
    autoUpdater.quitAndInstall();
  }
}
