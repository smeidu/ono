export type WorkspaceTask = {
  id: string;
  request: string;
  status:
    "running" | "waiting" | "completed" | "failed" | "stopped" | "interrupted";
  runId: string;
  startMessage: number;
  endMessage: number;
  createdAt: string;
  updatedAt: string;
  source?: {
    windowId: string;
    title: string;
    url: string;
    navigationId: string;
  };
};

export function taskStatus(state: string): WorkspaceTask["status"] {
  switch (state) {
    case "working":
      return "running";
    case "blocked":
    case "waiting":
      return "waiting";
    case "done":
      return "completed";
    case "cancelled":
      return "stopped";
    case "failed":
      return "failed";
    default:
      return "interrupted";
  }
}

export function validWorkspaceTasks(tasks: unknown): tasks is WorkspaceTask[] {
  if (!Array.isArray(tasks) || tasks.length > 10000) return false;
  const ids = new Set<string>();
  return tasks.every((t) => {
    if (
      !t ||
      typeof t.id !== "string" ||
      !/^[-\w]{1,80}$/.test(t.id) ||
      ids.has(t.id) ||
      typeof t.request !== "string" ||
      t.request.length > 100000 ||
      ![
        "running",
        "waiting",
        "completed",
        "failed",
        "stopped",
        "interrupted",
      ].includes(t.status) ||
      typeof t.runId !== "string" ||
      !/^[-\w]{1,80}$/.test(t.runId) ||
      !Number.isSafeInteger(t.startMessage) ||
      t.startMessage < 0 ||
      !Number.isSafeInteger(t.endMessage) ||
      t.endMessage < t.startMessage ||
      typeof t.createdAt !== "string" ||
      typeof t.updatedAt !== "string" ||
      (t.source !== undefined &&
        (!t.source ||
          typeof t.source.windowId !== "string" ||
          typeof t.source.title !== "string" ||
          typeof t.source.url !== "string" ||
          typeof t.source.navigationId !== "string"))
    )
      return false;
    ids.add(t.id);
    return true;
  });
}
