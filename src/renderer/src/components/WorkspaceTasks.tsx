import { t as uiText } from "../../../shared/i18n";
import type { WorkspaceTask } from "../../../shared/workspace-agent";
import { useEffect, useState } from "react";
import { Icon } from "./Icon";
import { openWorkspaceAgent } from "../os/workspace-agent";
import { useOS } from "../os/store";
import { CitedAnswer } from "./CitedAnswer";
import { ResultCard } from "./AgentConversation";
import "../design/workspace-agent.css";

export function WorkspaceAgentSummary({
  workspaceId,
}: {
  workspaceId: string;
}) {
  const [summary, setSummary] = useState(uiText("Your agent and tasks"));
  useEffect(() => {
    let live = true;
    let received = false;
    const apply = (t: any) => {
      if (!live || !t) return;
      const tasks = t.tasks ?? [];
      const completed = tasks.filter(
        (x: WorkspaceTask) => x.status === "completed",
      ).length;
      setSummary(
        t.state === "blocked"
          ? uiText("Your reply is needed")
          : ["working", "waiting"].includes(t.state)
            ? uiText("Working on your task")
            : ["failed", "interrupted", "cancelled"].includes(t.state)
              ? uiText("Review saved work before continuing")
              : completed
                ? uiText(
                    "{0} completed · Open tasks and conversation",
                    completed,
                  )
                : uiText("Your agent and tasks"),
      );
    };
    const off = window.pagi.onThread((e) => {
      if (e.workspaceId === workspaceId && e.thread?.workspaceAgent) {
        received = true;
        apply(e.thread);
      }
    });
    window.pagi
      .intelligence({ action: "list", workspaceId })
      .then((list) => {
        if (!received) apply(list.find((t: any) => t.workspaceAgent));
      })
      .catch(() => {
        if (live) setSummary(uiText("Open agent to check saved tasks"));
      });
    return () => {
      live = false;
      off();
    };
  }, [workspaceId]);
  return (
    <button
      className="text-button workspace-agent-summary"
      aria-label={uiText("Project Agent")}
      aria-description={summary}
      title={summary}
      onClick={() => {
        useOS.getState().switchWorkspace(workspaceId);
        void openWorkspaceAgent(workspaceId);
      }}
    >
      <Icon name="bot" size={16} />
      <span>{uiText("Project Agent")}</span>
    </button>
  );
}

export function WorkspaceTasks({
  thread,
  workspaceId,
}: {
  thread: any;
  workspaceId: string;
}) {
  const [all, setAll] = useState(false);
  const tasks: WorkspaceTask[] = thread.tasks ?? [];
  const displayed = [...tasks].reverse().slice(0, all ? undefined : 20);
  return (
    <section className="workspace-tasks" aria-label={uiText("Project tasks")}>
      <header>
        <strong>{uiText("Tasks")}</strong>
        <span>{uiText("One at a time · Saved in this project")}</span>
      </header>
      {!tasks.length && (
        <p>
          {uiText(
            "Describe what you need below. Your tasks and their results stay here.",
          )}
        </p>
      )}
      <div className="workspace-task-list">
        {displayed.map((task) => (
          <details
            key={task.id}
            className="workspace-task"
            data-task-status={task.status}
          >
            <summary>
              <Icon name="chevron" size={14} />
              <span>{task.request}</span>
              <small>
                {task.status === "waiting"
                  ? uiText("Needs attention")
                  : uiText(task.status)}
              </small>
            </summary>
            <div className="workspace-task-result">
              {task.source && (
                <p className="caption">
                  {uiText("Source:") + " "}
                  {task.source.title} · {task.source.url}
                </p>
              )}
              {(thread.messages ?? [])
                .slice(task.startMessage, task.endMessage)
                .map((m: any, i: number) => (
                  <div key={i}>
                    <small>{m.role === "user" ? uiText("You") : "ONO"}</small>
                    <CitedAnswer
                      parts={m.parts}
                      fallback={m.text ?? ""}
                      workspaceId={workspaceId}
                    />
                    {m.results?.map((result: any, n: number) => (
                      <ResultCard
                        key={n}
                        result={result}
                        workspaceId={workspaceId}
                      />
                    ))}
                  </div>
                ))}
              {["running", "waiting"].includes(task.status) && (
                <p>
                  {uiText(
                    "Current activity and questions appear in the conversation below.",
                  )}
                </p>
              )}
              {["stopped", "interrupted", "failed"].includes(task.status) && (
                <p>
                  {uiText(
                    "Review saved work before continuing through the recovery controls below. Nothing is replayed automatically.",
                  )}
                </p>
              )}
            </div>
          </details>
        ))}
      </div>
      {tasks.length > 20 && (
        <button className="text-button" onClick={() => setAll(!all)}>
          {all
            ? uiText("Show recent tasks")
            : uiText("Show all {0} tasks", tasks.length)}
        </button>
      )}
    </section>
  );
}
