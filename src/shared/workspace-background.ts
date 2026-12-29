import type { WorkspaceBackground } from "./contracts";

export const backgroundAssetId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export function validWorkspaceBackground(
  value: unknown,
): value is WorkspaceBackground {
  if (!value || typeof value !== "object") return false;
  const background = value as WorkspaceBackground;
  return (
    backgroundAssetId(background.assetId) &&
    typeof background.name === "string" &&
    background.name.trim().length > 0 &&
    background.name.length <= 255 &&
    !/[\x00-\x1f]/.test(background.name)
  );
}
