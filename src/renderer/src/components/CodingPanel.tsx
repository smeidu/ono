import { t as uiText } from "../../../shared/i18n";
import { useEffect, useState } from "react";
import type {
  CodingProcess,
  CodingSession,
  CodingReview,
} from "../../../shared/coding";
import { useOS } from "../os/store";
import { guardDocuments } from "../os/close";
export function CodingPanel({
  workspaceId,
  threadId,
  running,
}: {
  workspaceId: string;
  threadId: string;
  running: boolean;
}) {
  const [state, setState] = useState<{
    session?: CodingSession;
    processes: CodingProcess[];
  }>({ processes: [] });
  const [review, setReview] = useState<CodingReview>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const call = (action: string, extra = {}) =>
    window.pagi.intelligence({
      action: "coding",
      workspaceId,
      threadId,
      payload: { action, ...extra },
    });
  const commandsRunning = state.processes.some((p) => p.state === "running");
  useEffect(() => {
    let alive = true;
    const refresh = () =>
      call("status")
        .then((value) => {
          if (alive) setState(value);
        })
        .catch((e) => {
          if (alive) setError(String(e));
        });
    void refresh();
    const timer =
      running || commandsRunning
        ? setInterval(() => void refresh(), 1000)
        : undefined;
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [workspaceId, threadId, running, commandsRunning]);
  if (!state.session) return null;
  async function act(action: string, extra = {}) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (action === "apply" && !(await guardDocuments(workspaceId))) return;
      const result = await call(action, extra);
      if (action === "review") setReview(result);
      if (action === "apply") {
        setReview(undefined);
        setNotice(
          uiText(
            "{0} {1} applied to your project.",
            result.applied,
            result.applied === 1 ? "file" : "files",
          ),
        );
        window.dispatchEvent(
          new CustomEvent("workspace-files-changed", {
            detail: { workspaceId },
          }),
        );
      }
      setState(await call("status"));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="coding-panel" aria-label={uiText("Coding project")}>
      <div className="coding-heading">
        <strong>
          {state.session.isolated
            ? uiText("Isolated coding copy")
            : uiText("Coding in project")}
        </strong>
        <button
          disabled={busy || running || commandsRunning}
          onClick={() => void act("review")}
        >
          {uiText("Review changes")}
        </button>
      </div>
      <p className="caption" title={state.session.path}>
        {state.session.isolated
          ? uiText("Your project stays unchanged until you apply a review.")
          : uiText("File changes are saved directly in this project.")}
      </p>
      {state.processes.map((p) => (
        <details
          className="coding-command"
          key={p.id}
          open={p.state === "running" ? true : undefined}
        >
          <summary>
            <code>{p.command}</code>
            <span>
              {uiText(p.state)}
              {p.exitCode != null ? uiText(" · exit {0}", p.exitCode) : ""}
            </span>
          </summary>
          <pre aria-label={uiText("Output: {0}", p.command)}>
            {p.output || uiText("Waiting for output…")}
          </pre>
          <div className="surface-actions">
            {p.state === "running" && (
              <button
                disabled={busy}
                onClick={() => void act("stop", { id: p.id })}
              >
                {uiText("Stop command")}
              </button>
            )}
            {p.previewUrl && p.state === "running" && (
              <button
                onClick={() =>
                  useOS.getState().open(p.previewUrl!, workspaceId)
                }
              >
                {uiText("Open preview")}
              </button>
            )}
          </div>
        </details>
      ))}
      {review && (
        <div
          className="coding-review"
          aria-label={uiText("Coding change review")}
        >
          <strong>
            {review.isolated
              ? uiText(
                  "{0} changed {1}",
                  review.files.length,
                  review.files.length === 1 ? "file" : "files",
                )
              : uiText("Direct project edits")}
          </strong>
          <pre>{review.diff || uiText("No changes to apply.")}</pre>
          <div className="surface-actions">
            {review.isolated && !!review.files.length && (
              <button
                disabled={busy || running || commandsRunning}
                onClick={() => void act("apply", { token: review.token })}
              >
                {uiText("Apply to project")}
              </button>
            )}
            <button onClick={() => setReview(undefined)}>
              {uiText("Close review")}
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="surface-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
