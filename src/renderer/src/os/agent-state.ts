import { t as uiText, locale } from "../../../shared/i18n";
import { create } from "zustand";

export const agentBusy = (state?: string) =>
  ["working", "waiting", "blocked"].includes(state ?? "");
export const agentStateLabel = (state?: string) =>
  ({
    idle: uiText("Ready"),
    working: uiText("Thinking"),
    waiting: uiText("Working"),
    blocked: uiText("Your reply is needed"),
    done: uiText("Complete"),
    failed: uiText("Needs attention"),
    cancelled: uiText("Stopped"),
    interrupted: uiText("Interrupted"),
  })[state ?? "idle"] ?? uiText("Ready");

/** Transient status comes from live events and restored thread snapshots. */
export const useAgentState = create<{
  threads: Record<string, string>;
  update(workspaceId: string, id: string, state: string): void;
}>((set) => ({
  threads: {},
  update: (workspaceId, id, state) =>
    set((current) => ({
      threads: { ...current.threads, [`${workspaceId}:${id}`]: state },
    })),
}));

/** Missing price data must not be presented as free usage. */
export function agentCostLabel(usage: {
  estimatedCost?: number;
  unpriced?: number;
}) {
  if (
    typeof usage.estimatedCost !== "number" ||
    !Number.isFinite(usage.estimatedCost)
  )
    return uiText("Cost unavailable");
  const amount = usage.estimatedCost.toLocaleString(locale(), {
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  });
  if ((usage.unpriced ?? 0) > 0)
    return usage.estimatedCost > 0
      ? uiText("~${0} + unpriced usage", amount)
      : uiText("Cost unavailable");
  return `~$${amount}`;
}
