import { randomUUID } from "node:crypto";
import type { AgentWindowRequest, WindowHost } from "../shared/agent-windows";

/** Only the trusted shell can claim and acknowledge these one-use requests. */
export class AgentWindowBroker {
  private pending = new Map<
    string,
    {
      request: AgentWindowRequest;
      claimed: boolean;
      finish: (error?: Error, value?: unknown) => void;
    }
  >();
  constructor(
    private send: (request: AgentWindowRequest) => void,
    private owns: (workspaceId: string) => boolean,
    private timeoutMs = 85000,
  ) {}
  request: WindowHost = (scope, operation, signal) => {
    if (signal.aborted) return Promise.reject(new Error("Cancelled"));
    if (!this.owns(scope.workspaceId))
      return Promise.reject(new Error("Unknown project"));
    return new Promise((resolve, reject) => {
      const request = { ...scope, requestId: randomUUID(), operation };
      const finish = (error?: Error, value?: unknown) => {
        if (!this.pending.delete(request.requestId)) return;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        error ? reject(error) : resolve(value);
      };
      const abort = () => finish(new Error("Cancelled"));
      const timer = setTimeout(
        () => finish(new Error("Window operation timed out. Try a new turn.")),
        this.timeoutMs,
      );
      this.pending.set(request.requestId, { request, claimed: false, finish });
      signal.addEventListener("abort", abort, { once: true });
      try {
        this.send(request);
      } catch {
        finish(
          new Error(
            "Workspace window controls are unavailable. Try again after reopening the workspace.",
          ),
        );
      }
    });
  };
  active(id: string) {
    const p = this.pending.get(id);
    return !!p && this.owns(p.request.workspaceId);
  }
  claim(id: string) {
    const p = this.pending.get(id);
    if (!p || p.claimed || !this.active(id)) return null;
    p.claimed = true;
    return p.request;
  }
  complete(id: string, result: { value?: unknown; error?: string }) {
    const p = this.pending.get(id);
    if (!p?.claimed || !this.active(id)) return;
    p.finish(
      result?.error ? new Error(String(result.error).slice(0, 500)) : undefined,
      result?.value,
    );
  }
}
