import { t as uiText } from "./i18n";
import levels from "./reasoning-levels.json";
import type { Selection } from "./intelligence";
export type Reasoning =
  "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
// Generated from the bundled Pi model catalog. The worker checks the live catalog too.
export function reasoningLevels(selection: Selection): Reasoning[] {
  return ((levels as Record<string, string[]>)[
    `${selection.provider}:${selection.model}`
  ] ?? []) as Reasoning[];
}
export function reasoningChoice(
  selection: Selection,
  value: unknown,
): Reasoning | undefined {
  if (value === undefined || value === "") return undefined;
  if (!reasoningLevels(selection).includes(value as Reasoning))
    throw Error(uiText("Choose a supported thinking effort for this model."));
  return value as Reasoning;
}
