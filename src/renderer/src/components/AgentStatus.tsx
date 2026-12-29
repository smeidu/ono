import { t as uiText } from "../../../shared/i18n";
import { Icon } from "./Icon";
import { agentStateLabel, useAgentState } from "../os/agent-state";
export function AgentStatus({
  workspaceId,
  threadId,
  state,
  size = 18,
}: {
  workspaceId?: string;
  threadId?: string;
  state?: string;
  size?: number;
}) {
  const saved = useAgentState((s) => s.threads[`${workspaceId}:${threadId}`]);
  const value = state ?? saved ?? "idle";
  return (
    <span
      className="agent-status-icon"
      data-state={value}
      role="img"
      aria-label={uiText("Agent · {0}", agentStateLabel(value))}
      title={agentStateLabel(value)}
    >
      <Icon name="bot" size={size} />
      {["working", "waiting"].includes(value) && (
        <i aria-hidden="true">
          <svg
            className="agent-status-activity"
            width="9"
            height="9"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <path d="M6 2a4 4 0 1 1-4 4" />
          </svg>
        </i>
      )}
      {["blocked", "failed", "interrupted"].includes(value) && (
        <b aria-hidden="true">!</b>
      )}
      {value === "done" && (
        <i aria-hidden="true">
          <Icon name="check" size={9} />
        </i>
      )}
      {value === "cancelled" && <i aria-hidden="true">■</i>}
    </span>
  );
}
