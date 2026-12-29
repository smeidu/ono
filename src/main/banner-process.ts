import type { EventEmitter } from "node:events";
import { operations, type BannerComposer, type BannerResult } from "./banner";

export interface ImageProcess extends EventEmitter {
  readonly pid?: number;
  postMessage(value: unknown): void;
}
const cancelled = () =>
  new DOMException("Image processing cancelled", "AbortError");
const failed = () =>
  new Error("Image processing failed. Try another image or retry the request.");

export class BannerProcesses {
  private active = 0;
  private queue = new Set<() => void>();
  private children = new Set<ImageProcess>();
  private shutdown = new AbortController();
  constructor(private spawn: () => ImageProcess) {}

  compose: BannerComposer = async (bytes, args, signal) => {
    const op = operations(args);
    if (bytes.length > 20 * 1024 * 1024)
      throw new Error("Source image exceeds 20 MiB");
    const lifetime = AbortSignal.any([signal, this.shutdown.signal]);
    lifetime.throwIfAborted();
    await this.acquire(lifetime);
    try {
      lifetime.throwIfAborted();
      return await this.run(bytes, op, lifetime);
    } finally {
      this.active--;
      this.queue.values().next().value?.();
    }
  };

  private acquire(signal: AbortSignal) {
    if (this.active < 2) {
      this.active++;
      return Promise.resolve();
    }
    if (this.queue.size >= 16)
      return Promise.reject(
        new Error("Image processing is busy. Try again shortly."),
      );
    return new Promise<void>((resolve, reject) => {
      const abort = () => {
        this.queue.delete(start);
        reject(cancelled());
      };
      const start = () => {
        this.queue.delete(start);
        signal.removeEventListener("abort", abort);
        this.active++;
        resolve();
      };
      this.queue.add(start);
      signal.addEventListener("abort", abort, { once: true });
    });
  }

  private run(bytes: Buffer, op: unknown, signal: AbortSignal) {
    return new Promise<BannerResult>((resolve, reject) => {
      let child: ImageProcess;
      try {
        child = this.spawn();
      } catch {
        reject(failed());
        return;
      }
      this.children.add(child);
      let result: BannerResult | undefined;
      let error: Error | undefined;
      let ending = false;
      let exited = false;
      const terminate = () => {
        ending = true;
        // This child never writes files and needs no graceful shutdown. Electron's
        // synchronous kill() can wait seconds for a suspended child; signal only
        // our owned PID directly, then await Electron's exit/reaping event.
        if (!exited && child.pid) {
          try {
            process.kill(child.pid, "SIGKILL");
          } catch {
            /* already exited; still wait for its exit event */
          }
        }
      };
      const abort = () => {
        error = cancelled();
        result = undefined;
        terminate();
      };
      child.on("spawn", () => {
        if (ending) terminate();
        else {
          try {
            child.postMessage({ bytes, operations: op });
          } catch {
            error = failed();
            terminate();
          }
        }
      });
      child.on("message", (value: any) => {
        if (ending || value?.type === "processing") return;
        const m = value?.metadata;
        if (
          value?.type === "result" &&
          value.png instanceof Uint8Array &&
          value.png.length > 0 &&
          value.png.length <= 80 * 1024 * 1024 &&
          Number.isInteger(m?.width) &&
          Number.isInteger(m?.height) &&
          m.width > 0 &&
          m.height > 0 &&
          m.width * m.height <= 40_000_000 &&
          ["png", "jpeg", "webp"].includes(m.format)
        )
          result = { png: Buffer.from(value.png), metadata: m };
        else error = failed();
        terminate();
      });
      child.on("error", () => {
        error = failed();
        terminate();
      });
      child.once("exit", () => {
        exited = true;
        signal.removeEventListener("abort", abort);
        this.children.delete(child);
        if (error || !result) reject(error || failed());
        else resolve(result);
      });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
  }

  dispose() {
    this.shutdown.abort(cancelled());
    // will-quit cannot rely on a later timer firing.
    for (const child of this.children)
      if (child.pid) {
        try {
          process.kill(child.pid, "SIGKILL");
        } catch {
          /* already exited */
        }
      }
  }
}
