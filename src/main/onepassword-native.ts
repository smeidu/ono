import {
  execFile,
  spawn,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { open, realpath, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import type { OnePasswordDesktopIssue } from "../shared/onepassword";

export const ONEPASSWORD_NATIVE_HOST = "com.1password.1password";
export const ONEPASSWORD_EXTENSION_ORIGIN =
  "chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/";
export const ONEPASSWORD_APP = "/Applications/1Password.app";
export const NATIVE_MESSAGE_LIMIT = 1024 * 1024;

const messageError = () => new Error("Invalid 1Password native message.");

/** Retain only a fixed rejection code. Never expose native payloads or account
 * state to the shell. Both notification envelopes are used by the official host. */
export function onePasswordNativeRejection(
  message: unknown,
): OnePasswordDesktopIssue | undefined {
  if (!message || typeof message !== "object") return;
  const envelope = message as { type?: unknown; content?: any };
  const notification =
    envelope.type === "NotificationModern"
      ? envelope.content?.content
      : envelope.type === "Notification"
        ? envelope.content
        : undefined;
  if (notification?.type !== "BrowserVerificationFailed") return;
  if (notification.content === "UnknownBrowser") return "unknown-browser";
  if (notification.content === "BrowserSignatureInvalid")
    return "signature-invalid";
  return "verification-failed";
}

/** Chromium native messaging uses UTF-8 byte lengths, not JS string lengths. */
export function encodeNativeMessage(
  value: unknown,
  limit = NATIVE_MESSAGE_LIMIT,
) {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    throw messageError();
  }
  if (json === undefined) throw messageError();
  const size = Buffer.byteLength(json, "utf8");
  if (!size || size > limit) throw messageError();
  const bytes = Buffer.allocUnsafe(size + 4);
  bytes.writeUInt32LE(size, 0);
  bytes.write(json, 4, size, "utf8");
  return bytes;
}

/** Incremental bounded decoder: one frame may span reads; one read may contain many frames. */
export class NativeMessageDecoder {
  private header = Buffer.alloc(4);
  private headerBytes = 0;
  private body?: Buffer;
  private bodyBytes = 0;
  private failed = false;
  constructor(private limit = NATIVE_MESSAGE_LIMIT) {}

  push(chunk: Buffer, receive: (message: unknown) => void) {
    if (this.failed) throw messageError();
    try {
      let offset = 0;
      while (offset < chunk.length) {
        if (!this.body) {
          const count = Math.min(4 - this.headerBytes, chunk.length - offset);
          chunk.copy(this.header, this.headerBytes, offset, offset + count);
          this.headerBytes += count;
          offset += count;
          if (this.headerBytes !== 4) continue;
          const size = this.header.readUInt32LE(0);
          if (!size || size > this.limit) throw messageError();
          this.body = Buffer.allocUnsafe(size);
          this.bodyBytes = 0;
        }
        const count = Math.min(
          this.body.length - this.bodyBytes,
          chunk.length - offset,
        );
        chunk.copy(this.body, this.bodyBytes, offset, offset + count);
        this.bodyBytes += count;
        offset += count;
        if (this.bodyBytes === this.body.length) {
          let message: unknown;
          try {
            message = JSON.parse(
              new TextDecoder("utf-8", { fatal: true }).decode(this.body),
            );
          } catch {
            throw messageError();
          }
          this.clear();
          receive(message);
        }
      }
    } catch {
      this.failed = true;
      this.clear();
      throw messageError();
    }
  }
  finish() {
    if (this.failed || this.headerBytes || this.body) {
      this.failed = true;
      this.clear();
      throw messageError();
    }
  }
  clear() {
    this.body?.fill(0);
    this.body = undefined;
    this.bodyBytes = 0;
    this.header.fill(0);
    this.headerBytes = 0;
  }
}

export interface NativeHostDiscovery {
  home: string;
  platform: string;
  readManifest(path: string): Promise<string>;
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<{ isFile(): boolean; mode: number }>;
}
async function readManifest(path: string) {
  const file = await open(path, "r");
  try {
    const details = await file.stat();
    if (!details.isFile() || details.size > 64 * 1024)
      throw Error("Invalid manifest");
    const bytes = Buffer.alloc(64 * 1024 + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > 64 * 1024) throw Error("Invalid manifest");
    return new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(0, bytesRead),
    );
  } finally {
    await file.close();
  }
}
function insideApp(path: string) {
  const child = relative(ONEPASSWORD_APP, path);
  return (
    !!child &&
    !isAbsolute(child) &&
    child !== ".." &&
    !child.startsWith(`..${sep}`)
  );
}
/** Read installation metadata only. No vault paths or arbitrary native host names. */
export async function discoverOnePasswordNativeHost(
  supplied: Partial<NativeHostDiscovery> = {},
) {
  const dependencies: NativeHostDiscovery = {
    home: homedir(),
    platform: process.platform,
    readManifest,
    realpath,
    stat,
    ...supplied,
  };
  if (dependencies.platform !== "darwin")
    throw Error("1Password desktop integration requires macOS.");
  const paths = [
    join(
      "/Library/Google/Chrome/NativeMessagingHosts",
      `${ONEPASSWORD_NATIVE_HOST}.json`,
    ),
    join(
      dependencies.home,
      "Library/Application Support/Google/Chrome/NativeMessagingHosts",
      `${ONEPASSWORD_NATIVE_HOST}.json`,
    ),
  ];
  for (const path of paths) {
    try {
      const manifest = JSON.parse(await dependencies.readManifest(path));
      if (
        manifest?.name !== ONEPASSWORD_NATIVE_HOST ||
        manifest.type !== "stdio" ||
        !Array.isArray(manifest.allowed_origins) ||
        !manifest.allowed_origins.includes(ONEPASSWORD_EXTENSION_ORIGIN) ||
        typeof manifest.path !== "string" ||
        !isAbsolute(manifest.path) ||
        !insideApp(manifest.path)
      )
        continue;
      const appPath = await dependencies.realpath(ONEPASSWORD_APP);
      const executable = await dependencies.realpath(manifest.path);
      // Reject a replacement app symlink or a host symlink escaping the signed bundle.
      if (appPath !== ONEPASSWORD_APP || !insideApp(executable)) continue;
      const details = await dependencies.stat(executable);
      if (!details.isFile() || !(details.mode & 0o111)) continue;
      return executable;
    } catch {
      // A stale system manifest may coexist with a current user installation.
    }
  }
  throw Error(
    "Install 1Password in Applications and enable its browser integration.",
  );
}

const exec = promisify(execFile);
/** Pinned publisher from https://support.1password.com/verify-download/. */
export async function verifyOnePasswordNativeHost(executable: string) {
  if (!insideApp(executable)) throw Error("Invalid 1Password browser helper.");
  const requirement =
    '=anchor apple generic and certificate leaf[subject.OU] = "2BUA8C4S2C"';
  // codesign interprets requirements without a leading '=' as a file path.
  try {
    for (const path of [ONEPASSWORD_APP, executable]) {
      await exec(
        "/usr/bin/codesign",
        [
          "--verify",
          "--strict",
          "--all-architectures",
          "-R",
          requirement,
          path,
        ],
        {
          timeout: 10000,
          maxBuffer: 64 * 1024,
          env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
        },
      );
    }
  } catch {
    // Never surface command output, host messages or local diagnostics to the extension.
    throw Error(
      "The 1Password app or browser helper could not be verified. Reinstall 1Password from its official source.",
    );
  }
}

export type NativeHostProcess = Pick<
  ChildProcessWithoutNullStreams,
  "stdin" | "stdout" | "stderr" | "on" | "once" | "removeListener" | "kill"
>;
export interface NativeMessagingDependencies {
  discoverHost(): Promise<string>;
  verifyHost(executable: string): Promise<void>;
  spawnHost(
    executable: string,
    args: string[],
    options: {
      shell: false;
      stdio: ["pipe", "pipe", "pipe"];
      env: NodeJS.ProcessEnv;
    },
  ): NativeHostProcess;
  handshakeTimeoutMs: number;
  lifetimeMs: number;
  setupTimeoutMs: number;
  maxPendingBytes: number;
}
export interface OnePasswordNativeOptions {
  enabled: boolean;
  backgroundCheck: boolean;
  origin: string;
  host: string;
  signal?: AbortSignal;
  onMessage(message: unknown): void;
  onDisconnect(reason?: string): void;
}
export interface OnePasswordNativeConnection {
  postMessage(message: unknown): void;
  disconnect(): void;
  readonly connected: boolean;
}

/** Caller must bind origin to the actual authenticated extension frame/worker,
 * never a renderer-supplied extension ID, and disconnect on disable/unload/quit.
 * This transport does not edit 1Password's browser trust or unlock anything. */
export async function connectOnePasswordNative(
  options: OnePasswordNativeOptions,
  supplied: Partial<NativeMessagingDependencies> = {},
): Promise<OnePasswordNativeConnection> {
  if (!options.enabled || options.backgroundCheck)
    throw Error("1Password desktop integration is disabled.");
  if (
    options.origin !== ONEPASSWORD_EXTENSION_ORIGIN ||
    options.host !== ONEPASSWORD_NATIVE_HOST
  )
    throw Error(
      "Native messaging is restricted to the official 1Password extension and helper.",
    );
  if (options.signal?.aborted)
    throw Error("1Password native connection cancelled.");
  const dependencies: NativeMessagingDependencies = {
    discoverHost: discoverOnePasswordNativeHost,
    verifyHost: verifyOnePasswordNativeHost,
    spawnHost: (file, args, settings) => spawn(file, args, settings),
    handshakeTimeoutMs: 30000,
    lifetimeMs: 24 * 60 * 60 * 1000,
    setupTimeoutMs: 25000,
    maxPendingBytes: 2 * NATIVE_MESSAGE_LIMIT,
    ...supplied,
  };
  let setupTimer: ReturnType<typeof setTimeout> | undefined;
  let setupAbort: (() => void) | undefined;
  let executable: string;
  try {
    executable = await Promise.race([
      (async () => {
        const host = await dependencies.discoverHost();
        if (options.signal?.aborted) throw Error("Cancelled");
        await dependencies.verifyHost(host);
        return host;
      })(),
      new Promise<never>((_, reject) => {
        setupTimer = setTimeout(
          () => reject(Error("1Password native setup timed out.")),
          dependencies.setupTimeoutMs,
        );
        setupAbort = () =>
          reject(Error("1Password native connection cancelled."));
        options.signal?.addEventListener("abort", setupAbort, { once: true });
      }),
    ]);
  } catch {
    throw Error(
      "1Password desktop integration could not start. Check that the app is installed and browser integration is enabled.",
    );
  } finally {
    clearTimeout(setupTimer);
    if (setupAbort) options.signal?.removeEventListener("abort", setupAbort);
  }
  if (options.signal?.aborted)
    throw Error("1Password native connection cancelled.");
  let child: NativeHostProcess;
  try {
    child = dependencies.spawnHost(executable, [ONEPASSWORD_EXTENSION_ORIGIN], {
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        HOME: homedir(),
        TMPDIR: tmpdir(),
        LANG: "en_US.UTF-8",
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      },
    });
  } catch {
    throw Error("The 1Password browser helper could not start.");
  }
  let connected = true,
    pendingBytes = 0;
  const decoder = new NativeMessageDecoder();
  const finish = (reason?: string) => {
    if (!connected) return;
    connected = false;
    clearTimeout(handshake);
    clearTimeout(lifetime);
    options.signal?.removeEventListener("abort", abort);
    child.stdout.removeListener("data", receive);
    decoder.clear();
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    // This is a private child for one extension port; close it promptly, even if hung.
    try {
      child.kill("SIGKILL");
    } catch {
      /* Already exited. */
    }
    try {
      options.onDisconnect(reason);
    } catch {
      /* Owner already closed. */
    }
  };
  const abort = () => finish("1Password native connection cancelled.");
  const handshake = setTimeout(
    () =>
      finish(
        "1Password did not respond. Check its browser connection settings.",
      ),
    dependencies.handshakeTimeoutMs,
  );
  const lifetime = setTimeout(
    () => finish("1Password native connection expired. Reconnect to continue."),
    dependencies.lifetimeMs,
  );
  handshake.unref();
  lifetime.unref();
  const receive = (chunk: Buffer) => {
    if (!connected) return;
    try {
      decoder.push(chunk, (message) => {
        if (!connected) return;
        clearTimeout(handshake);
        options.onMessage(message);
      });
    } catch {
      finish("The 1Password browser helper sent an invalid message.");
    }
  };
  child.stdout.on("data", receive);
  child.stdout.on("end", () => {
    try {
      decoder.finish();
      finish("The 1Password browser helper disconnected.");
    } catch {
      finish("The 1Password browser helper sent an incomplete message.");
    }
  });
  // Drain without retaining or logging secret-bearing native output.
  child.stderr.resume();
  child.on("error", () => finish("The 1Password browser helper failed."));
  child.on("exit", () => finish("The 1Password browser helper disconnected."));
  for (const stream of [child.stdin, child.stdout, child.stderr])
    stream.on("error", () =>
      finish("The 1Password browser helper connection failed."),
    );
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();
  return {
    get connected() {
      return connected;
    },
    disconnect: () => finish(),
    postMessage(message) {
      if (!connected) throw Error("1Password native connection is closed.");
      let frame: Buffer;
      try {
        frame = encodeNativeMessage(message);
      } catch {
        finish("Invalid 1Password native message.");
        throw messageError();
      }
      if (pendingBytes + frame.length > dependencies.maxPendingBytes) {
        frame.fill(0);
        finish("The 1Password browser helper is not accepting messages.");
        throw Error("1Password native message queue is full.");
      }
      pendingBytes += frame.length;
      try {
        child.stdin.write(frame, (error) => {
          pendingBytes -= frame.length;
          frame.fill(0);
          if (error) finish("The 1Password browser helper connection failed.");
        });
      } catch {
        pendingBytes -= frame.length;
        frame.fill(0);
        finish("The 1Password browser helper connection failed.");
      }
    },
  };
}
