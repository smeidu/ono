import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
  readdir,
  lstat,
  realpath,
} from "node:fs/promises";
import { join } from "node:path";
import {
  ONEPASSWORD_EXTENSION_ID,
  ONEPASSWORD_PACKAGE_LIMITS,
  unpackOnePasswordPackage,
  type UnpackedExtensionPackage,
} from "./onepassword-package";

export interface OnePasswordInstallationState {
  version: string;
  sha256: string;
  enabled: boolean;
}

export function onePasswordDownloadURL(chromiumVersion: string) {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(chromiumVersion))
    throw Error("Invalid Chromium version");
  const url = new URL("https://clients2.google.com/service/update2/crx");
  url.searchParams.set("response", "redirect");
  url.searchParams.set("prodversion", chromiumVersion);
  url.searchParams.set("acceptformat", "crx3");
  url.searchParams.set("x", `id=${ONEPASSWORD_EXTENSION_ID}&uc`);
  return url.href;
}

export function compareExtensionVersions(a: string, b: string) {
  const parse = (value: string) => {
    if (!/^\d+(?:\.\d+){0,3}$/.test(value))
      throw Error("Invalid extension version");
    const parts = value.split(".").map(Number);
    if (parts.some((n) => !Number.isSafeInteger(n) || n > 65535))
      throw Error("Invalid extension version");
    return parts;
  };
  const left = parse(a),
    right = parse(b);
  for (let i = 0; i < 4; i++) {
    const delta = (left[i] ?? 0) - (right[i] ?? 0);
    if (delta) return Math.sign(delta);
  }
  return 0;
}

/** Fixed official endpoint, no cookies/account data, bounded streamed response. */
export async function downloadOnePassword(
  chromiumVersion: string,
  fetcher: typeof fetch = fetch,
): Promise<Buffer> {
  const response = await fetcher(onePasswordDownloadURL(chromiumVersion), {
    credentials: "omit",
    signal: AbortSignal.timeout(45_000),
    redirect: "follow",
  });
  if (!response.ok || !response.body)
    throw Error("1Password download failed. Try again later.");
  const maximum = ONEPASSWORD_PACKAGE_LIMITS.maxPackageBytes;
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > maximum) {
    await response.body.cancel();
    throw Error("1Password download exceeds the package limit");
  }
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum)
        throw Error("1Password download exceeds the package limit");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

export interface OnePasswordInstallationDependencies {
  /** Test seam; production always uses the official-ID-pinned verifier. */
  unpack?: typeof unpackOnePasswordPackage;
  /** Best-effort cleanup of retired/staging paths, never active package state. */
  remove?: (path: string) => Promise<void>;
  /** Atomic state replacement; defaults to the filesystem rename. */
  replaceState?: typeof rename;
  /** Read-only process existence check for reclaiming this application's cache. */
  isProcessRunning?: (pid: number) => boolean;
}

/** Disk packages contain the original signed CRX; extracted code is regenerated
 * from that package at launch. Extension account storage stays in its session.
 * Operations fail fast while another operation owns the lock; none may observe
 * or modify an installation transaction midway through activation or persistence.
 */
export class OnePasswordInstallation {
  private root: string;
  private activeDirectory?: string;
  private state?: OnePasswordInstallationState;
  private busy = false;
  private unpack: typeof unpackOnePasswordPackage;
  private remove: (path: string) => Promise<void>;
  private replaceState: typeof rename;
  private prunedCache = false;
  private isProcessRunning: (pid: number) => boolean;

  constructor(
    runtime: string,
    dependencies: OnePasswordInstallationDependencies = {},
  ) {
    this.root = join(runtime, "onepassword");
    this.unpack = dependencies.unpack ?? unpackOnePasswordPackage;
    this.remove =
      dependencies.remove ??
      ((path) => rm(path, { recursive: true, force: true }));
    this.replaceState = dependencies.replaceState ?? rename;
    this.isProcessRunning =
      dependencies.isProcessRunning ??
      ((pid) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch (error) {
          return (error as NodeJS.ErrnoException).code !== "ESRCH";
        }
      });
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.busy)
      throw Error("A 1Password installation operation is already in progress");
    this.busy = true;
    try {
      return await operation();
    } finally {
      this.busy = false;
    }
  }

  private async cleanup(path: string) {
    // Cache cleanup must neither hide the activation/persistence error nor turn
    // a successfully committed installation into a reported failure. Unremoved
    // private staging files can be reclaimed later; never delete active state.
    await this.remove(path).catch(() => {});
  }

  private async markOwnedCache(directory: string) {
    await writeFile(
      join(directory, ".ono-cache-owner.json"),
      JSON.stringify({ pid: process.pid }),
      { mode: 0o600, flag: "wx" },
    );
  }

  /** Only directories with our explicit process lease can be reclaimed. PID reuse
   * conservatively keeps a cache; an old timestamp never proves it is unused. */
  private async pruneStoppedCaches() {
    if (this.prunedCache) return;
    this.prunedCache = true;
    try {
      // Never traverse a replacement cache root or ancestor symlink.
      if ((await realpath(this.root)) !== this.root) return;
      const entries = (await readdir(this.root, { withFileTypes: true }))
        .filter(
          (entry) =>
            entry.isDirectory() &&
            /^\.onepassword-[A-Za-z0-9]{6}$/.test(entry.name),
        )
        .slice(0, 128);
      for (const entry of entries) {
        const path = join(this.root, entry.name);
        if (path === this.activeDirectory) continue;
        try {
          const marker = join(path, ".ono-cache-owner.json"),
            details = await lstat(marker);
          if (!details.isFile() || details.size > 256) continue;
          const owner = JSON.parse(await readFile(marker, "utf8"));
          if (
            !Number.isSafeInteger(owner?.pid) ||
            owner.pid < 1 ||
            owner.pid > 2_147_483_647 ||
            this.isProcessRunning(owner.pid)
          )
            continue;
          await this.cleanup(path);
        } catch {
          /* Unknown, malformed or active caches are left alone. */
        }
      }
    } catch {
      /* Cache maintenance must not block the extension. */
    }
  }

  /** Call only after the extension has unloaded. Removes this instance's extracted
   * code, never signed packages, saved settings, or another instance's cache. */
  release() {
    return this.exclusive(async () => {
      const directory = this.activeDirectory;
      this.activeDirectory = undefined;
      if (directory) await this.cleanup(directory);
    });
  }

  readState() {
    return this.exclusive(() => this.readStateUnlocked());
  }

  private async readStateUnlocked() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await this.pruneStoppedCaches();
    try {
      const path = join(this.root, "installation.json");
      if ((await stat(path)).size > 4096)
        throw Error("1Password installation record is invalid");
      const value = JSON.parse(await readFile(path, "utf8"));
      if (
        !value ||
        typeof value.enabled !== "boolean" ||
        typeof value.version !== "string" ||
        typeof value.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(value.sha256)
      )
        throw Error("1Password installation record is invalid");
      compareExtensionVersions(value.version, "0");
      this.state = {
        version: value.version,
        sha256: value.sha256,
        enabled: value.enabled,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.state = undefined;
    }
    return this.state && { ...this.state };
  }

  private async save(state: OnePasswordInstallationState) {
    const temp = join(this.root, `installation-${randomUUID()}.json`);
    try {
      await writeFile(temp, JSON.stringify(state) + "\n", {
        mode: 0o600,
        flag: "wx",
      });
      await this.replaceState(temp, join(this.root, "installation.json"));
      this.state = state;
    } finally {
      await this.cleanup(temp);
    }
  }

  restore(): Promise<UnpackedExtensionPackage | undefined> {
    return this.exclusive(async () => {
      const state = await this.readStateUnlocked();
      if (!state?.enabled) return;
      const file = join(this.root, `${state.sha256}.crx`);
      if ((await stat(file)).size > ONEPASSWORD_PACKAGE_LIMITS.maxPackageBytes)
        throw Error("1Password package exceeds the limit");
      const bytes = await readFile(file);
      if (createHash("sha256").update(bytes).digest("hex") !== state.sha256)
        throw Error("1Password package changed. Reinstall it from Settings.");
      const unpacked = await this.unpack(bytes, this.root);
      if (
        unpacked.version !== state.version ||
        unpacked.sha256 !== state.sha256 ||
        unpacked.id !== ONEPASSWORD_EXTENSION_ID
      ) {
        await this.cleanup(unpacked.directory);
        throw Error("1Password package does not match its installation record");
      }
      try {
        await this.markOwnedCache(unpacked.directory);
      } catch (error) {
        await this.cleanup(unpacked.directory);
        throw error;
      }
      const previous = this.activeDirectory;
      this.activeDirectory = unpacked.directory;
      if (previous && previous !== unpacked.directory)
        await this.cleanup(previous);
      return unpacked;
    });
  }

  /** activate must rollback its runtime load on rejection. Disk state changes only
   * after successful load, and activate receives the previous directory to recover.
   * A state-write failure keeps the active directory valid but explicitly reports
   * that this running version was not committed as the next startup version.
   */
  async install(
    bytes: Buffer,
    activate: (
      next: UnpackedExtensionPackage,
      previousDirectory?: string,
    ) => Promise<void>,
  ) {
    // Snapshot synchronously, before any await: callers may reuse their download
    // buffer while extraction/activation waits. Persist the same verified bytes.
    if (bytes.byteLength > ONEPASSWORD_PACKAGE_LIMITS.maxPackageBytes)
      throw Error("1Password package exceeds the limit");
    const snapshot = Buffer.from(bytes);
    return this.exclusive(async () => {
      let next: UnpackedExtensionPackage | undefined;
      try {
        await this.readStateUnlocked();
        next = await this.unpack(snapshot, this.root);
        if (
          next.id !== ONEPASSWORD_EXTENSION_ID ||
          createHash("sha256").update(snapshot).digest("hex") !== next.sha256
        )
          throw Error(
            "1Password verified package identity or digest does not match",
          );
        if (
          this.state &&
          compareExtensionVersions(next.version, this.state.version) < 0
        )
          throw Error(
            "An older 1Password version will not replace the installed version",
          );
        const packageFile = join(this.root, `${next.sha256}.crx`);
        const temp = `${packageFile}.${randomUUID()}.tmp`;
        try {
          await writeFile(temp, snapshot, { mode: 0o600, flag: "wx" });
          await rename(temp, packageFile);
        } finally {
          await this.cleanup(temp);
        }
        await this.markOwnedCache(next.directory);
        const previous = this.activeDirectory;
        await activate(next, previous);
        this.activeDirectory = next.directory;
        try {
          await this.save({
            version: next.version,
            sha256: next.sha256,
            enabled: true,
          });
        } catch (error) {
          throw new Error(
            "1Password is running, but its installation could not be saved. " +
              (this.state
                ? "Restarting will use the previous saved installation."
                : "It will need to be installed again after restarting."),
            { cause: error },
          );
        }
        if (previous && previous !== next.directory)
          await this.cleanup(previous);
        return { ...this.state! };
      } finally {
        if (next && next.directory !== this.activeDirectory)
          await this.cleanup(next.directory);
      }
    });
  }

  setEnabled(enabled: boolean) {
    return this.exclusive(async () => {
      await this.readStateUnlocked();
      if (!this.state) throw Error("Install 1Password first");
      await this.save({ ...this.state, enabled });
    });
  }
}
