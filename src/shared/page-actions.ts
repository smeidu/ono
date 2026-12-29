import { t as uiText } from "./i18n";
export type PageControl = {
  id: string;
  label: string;
  tag: string;
  role: string;
  type: string;
  requiresReview: boolean;
};
export interface PageTargets {
  workspaceId: string;
  windowId: string;
  navigationId: string;
  snapshotId: string;
  url: string;
  title: string;
  controls: PageControl[];
  note: string;
}
export type PageAction = {
  snapshotId: string;
  action: "click" | "fill" | "select" | "scroll" | "key";
  targetId: string | null;
  value: string | null;
};
export function pageAction(value: unknown): PageAction {
  const v = value as PageAction;
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).some(
      (k) => !["snapshotId", "action", "targetId", "value"].includes(k),
    ) ||
    typeof v.snapshotId !== "string" ||
    !/^[-\w]{1,80}$/.test(v.snapshotId) ||
    !["click", "fill", "select", "scroll", "key"].includes(v.action) ||
    !(
      v.targetId === null ||
      (typeof v.targetId === "string" && /^t\d{1,3}$/.test(v.targetId))
    ) ||
    !(
      v.value === null ||
      (typeof v.value === "string" && v.value.length <= 4000)
    )
  )
    throw Error(uiText("Invalid website action"));
  if (["click", "fill", "select", "key"].includes(v.action) && !v.targetId)
    throw Error(uiText("Choose a control from page_targets first"));
  if (
    v.action === "scroll" &&
    !["up", "down", "left", "right"].includes(v.value ?? "")
  )
    throw Error(uiText("Choose a scroll direction"));
  if (
    v.action === "key" &&
    ![
      "Enter",
      "Escape",
      "Tab",
      "ArrowDown",
      "ArrowUp",
      "ArrowLeft",
      "ArrowRight",
      "Space",
    ].includes(v.value ?? "")
  )
    throw Error(uiText("Unsupported website key"));
  return { ...v };
}
export function actionReview(targets: PageTargets, action: PageAction) {
  const control = targets.controls.find((c) => c.id === action.targetId);
  return (
    control?.requiresReview ||
    (action.action === "key" && action.value === "Enter")
  );
}
