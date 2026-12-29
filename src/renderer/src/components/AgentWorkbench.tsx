import { t as uiText } from "../../../shared/i18n";
import { Icon } from "./Icon";
import {
  normalizeAgentPreviewResult,
  type AgentPreviewResult,
} from "./AgentResultPreview";

/** Keep one entry per saved path, using the latest available result metadata. */
export function conversationResults(thread: any): AgentPreviewResult[] {
  const results = new Map<string, AgentPreviewResult>();
  const sources = [
    ...(thread?.messages ?? []).flatMap(
      (message: any) => message.results ?? [],
    ),
    ...(thread?.results ?? []),
  ];
  for (const source of sources) {
    const result = normalizeAgentPreviewResult(source);
    if (result) results.set(result.path, result);
  }
  return [...results.values()];
}

export function AgentWorkbench({
  thread,
  stateLabel,
  onPreview,
}: {
  thread: any;
  stateLabel: string;
  onPreview: (result: AgentPreviewResult, trigger: HTMLButtonElement) => void;
}) {
  const results = conversationResults(thread);
  const steps: string[] = thread?.steps ?? [];
  return (
    <aside className="agent-workbench" aria-label={uiText("Workbench")}>
      <header>
        <Icon name="sidebar" size={17} />
        <h2>{uiText("Workbench")}</h2>
      </header>
      <section aria-label={uiText("Task activity")}>
        <h3>{uiText("This task")}</h3>
        {steps.length ? (
          <ol className="agent-workbench-steps">
            {steps.map((step, index) => (
              <li key={index}>
                <span>{step}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="caption">
            {uiText("Activity appears as the agent works.")}
          </p>
        )}
        <p className="agent-workbench-state">{stateLabel}</p>
      </section>
      <section aria-label={uiText("Conversation files")}>
        <h3>{uiText("Files from this conversation")}</h3>
        {results.length ? (
          results.map((result) => (
            <button
              className="agent-workbench-file"
              key={result.path}
              data-result-path={result.path}
              onClick={(event) => onPreview(result, event.currentTarget)}
              aria-label={uiText("Preview {0}", result.name)}
              title={result.path}
            >
              <Icon name="file" size={16} />
              <span>
                <strong>{result.name}</strong>
                <small>{result.path}</small>
              </span>
              <Icon name="right" size={13} />
            </button>
          ))
        ) : (
          <p className="caption">{uiText("Saved results will appear here.")}</p>
        )}
      </section>
    </aside>
  );
}
