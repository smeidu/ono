import {
  PROVIDER_FAILURE_MESSAGES,
  type ProviderFailure,
} from "../shared/provider-failure";
import type { EventEmitter } from "node:events";
import { piEvent, type PiRunner } from "./pi-protocol";

export interface PiProcess extends EventEmitter {
  readonly pid?: number;
  postMessage(value: unknown): void;
}
const failed = () =>
  new Error(
    "Pi stopped unexpectedly. Review saved work, then choose Resume interrupted task.",
  );

/** One owned utility process per run; only the main process performs file actions. */
export class PiProcesses {
  private children = new Set<PiProcess>();
  private shutdown = new AbortController();
  constructor(private spawn: () => PiProcess) {}
  run: PiRunner = async (request, signal, event) => {
    const lifetime = AbortSignal.any([signal, this.shutdown.signal]);
    lifetime.throwIfAborted();
    if (this.children.size >= 4)
      throw new Error(
        "Four Pi tasks are already running. Stop or finish one first.",
      );
    return new Promise<void>((resolve, reject) => {
      let child: PiProcess;
      try {
        child = this.spawn();
      } catch {
        reject(failed());
        return;
      }
      this.children.add(child);
      let ended = false,
        exited = false,
        seq = 0;
      let pending = false;
      const kill = () => {
        if (!exited && child.pid)
          try {
            process.kill(child.pid, "SIGKILL");
          } catch {
            /* already exited */
          }
      };
      const finish = (error?: Error) => {
        if (ended) return;
        ended = true;
        lifetime.removeEventListener("abort", abort);
        kill();
        error ? reject(error) : resolve();
      };
      const abort = () => finish(new Error("Pi request stopped."));
      child.on("spawn", () => {
        if (ended) {
          kill();
          return;
        }
        try {
          child.postMessage({ type: "start", ...request });
        } catch {
          finish(failed());
        }
      });
      child.on("message", (value: any) => {
        if (ended) return;
        if (value?.runId !== request.runId) {
          finish(failed());
          return;
        }
        if (
          value.type === "failed" &&
          !pending &&
          Object.hasOwn(PROVIDER_FAILURE_MESSAGES, value.failure)
        ) {
          finish(
            new Error(
              PROVIDER_FAILURE_MESSAGES[value.failure as ProviderFailure],
            ),
          );
          return;
        }
        if (value.type === "done" && !pending) {
          finish();
          return;
        }
        if (value.type !== "event" || pending || value.seq !== seq + 1) {
          finish(failed());
          return;
        }
        seq = value.seq;
        pending = true;
        void (async () => {
          try {
            lifetime.throwIfAborted();
            const result = await event(piEvent(value.event));
            lifetime.throwIfAborted();
            if (!ended)
              child.postMessage({
                type: "ack",
                runId: request.runId,
                seq,
                result,
              });
          } catch {
            finish(failed());
          } finally {
            pending = false;
          }
        })();
      });
      child.on("error", () => finish(failed()));
      child.once("exit", () => {
        exited = true;
        this.children.delete(child);
        finish(failed());
      });
      lifetime.addEventListener("abort", abort, { once: true });
      if (lifetime.aborted) abort();
    });
  };
  dispose() {
    this.shutdown.abort();
    for (const child of this.children)
      if (child.pid)
        try {
          process.kill(child.pid, "SIGKILL");
        } catch {
          /* already exited */
        }
  }
}
