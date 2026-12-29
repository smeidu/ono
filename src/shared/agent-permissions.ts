import { t as uiText } from "./i18n";
export type AgentPermissions = {
  web: boolean;
  pages: boolean;
  windows: boolean;
  files: "none" | "read" | "write";
  banners: boolean;
  coding?: boolean;
  browserInteraction?: boolean;
};
export type PermissionStatus = {
  values: AgentPermissions;
  revision: string;
  warning?: string;
};
export const DEFAULT_PERMISSIONS: AgentPermissions = {
  web: true,
  pages: true,
  windows: true,
  files: "write",
  banners: true,
  coding: false,
  browserInteraction: false,
};
export const NO_PERMISSIONS: AgentPermissions = {
  web: false,
  pages: false,
  windows: false,
  files: "none",
  banners: false,
  coding: false,
  browserInteraction: false,
};
export function permissionValues(value: unknown): AgentPermissions {
  const p = value as AgentPermissions;
  if (
    !p ||
    typeof p !== "object" ||
    Array.isArray(p) ||
    ![5, 6, 7].includes(Object.keys(p).length) ||
    Object.keys(p).some((k) => !Object.hasOwn(DEFAULT_PERMISSIONS, k)) ||
    [p.web, p.pages, p.windows, p.banners].some(
      (v) => typeof v !== "boolean",
    ) ||
    (p.coding !== undefined && typeof p.coding !== "boolean") ||
    (p.browserInteraction !== undefined &&
      typeof p.browserInteraction !== "boolean") ||
    !["none", "read", "write"].includes(p.files)
  )
    throw new Error(uiText("Invalid agent permissions"));
  return {
    web: p.web,
    pages: p.pages,
    windows: p.windows,
    files: p.files,
    banners: p.banners,
    coding: p.coding ?? false,
    browserInteraction: p.browserInteraction ?? false,
  };
}
export function toolPermission(
  name: string,
  p: AgentPermissions,
  hasArtifact = false,
) {
  switch (name) {
    case "weather_forecast":
      return p.web;
    case "page_action":
      return p.pages && p.windows && p.browserInteraction === true;
    case "page_targets":
    case "page_inspect":
    case "page_read":
      return p.pages;
    case "canvas_branch":
    case "canvas_arrange":
    case "canvas_connect":
    case "canvas_disconnect":
    case "trip_preferences":
    case "trip_read":
    case "trip_comparison":
    case "trip_summary":
    case "windows_list":
    case "window_open":
    case "window_control":
      return p.windows;
    case "browser_navigate":
      return p.windows && p.pages;
    case "files_list":
    case "file_read":
      return p.files !== "none";
    case "file_write":
      return p.files === "write";
    case "image_edit":
      return p.banners && p.files === "write" && (p.pages || hasArtifact);
    default:
      return false;
  }
}
export class PermissionDenied extends Error {
  constructor() {
    super(
      uiText(
        "This action is disabled in Agent access for this project. Review agent access, then send a new request.",
      ),
    );
  }
}
export type ProviderTools = { names: string[]; web: boolean };
