import { t as uiText } from "./i18n";
import { savedFavicon } from "./favicons";
import { tripPanel } from "./trip";
import { normalizeCanvas } from "./canvas";
import { THEMES, einkWebApps, type EinkWebApp } from "./appearance";
import { clampSplitWidth, DEFAULT_SPLIT_WIDTH } from "./geometry";
import type { Workspace, Theme, NavigationPreferences } from "./contracts";
import {
  clampSidebarWidth,
  DEFAULT_SIDEBAR_WIDTH,
  groupWorkspaceWindows,
} from "./navigation";
import { validWorkspaceBackground } from "./workspace-background";
import { searchEngine, type SearchEngine } from "./browser-search";
import { onboardingStatus, type OnboardingStatus } from "./onboarding";
export const SESSION_VERSION = 4;
export interface SavedState extends NavigationPreferences {
  version: typeof SESSION_VERSION;
  theme: Theme;
  onboarding: OnboardingStatus;
  einkWebApps?: EinkWebApp[];
  searchEngine: SearchEngine;
  activeWorkspaceId: string;
  workspaces: Workspace[];
}

const object = (x: unknown): x is Record<string, any> =>
  !!x && typeof x === "object" && !Array.isArray(x);
const id = (x: unknown): x is string =>
  typeof x === "string" && /^[-\w]{1,80}$/.test(x);
export function websiteURL(x: unknown): x is string {
  if (x === "about:blank") return true;
  if (typeof x !== "string" || x.length > 8192) return false;
  try {
    const u = new URL(x);
    return (
      ["https:", "http:"].includes(u.protocol) && !u.username && !u.password
    );
  } catch {
    return false;
  }
}
/** Reject unknown versions/malformed records, and construct only explicitly supported fields. */
export function validateSaved(value: unknown): SavedState {
  if (
    !object(value) ||
    ![1, 2, 3, SESSION_VERSION].includes(value.version) ||
    !THEMES.includes(value.theme) ||
    !id(value.activeWorkspaceId) ||
    !Array.isArray(value.workspaces) ||
    !value.workspaces.length ||
    value.workspaces.length > 32
  )
    throw new Error(uiText("Unsupported or damaged saved project data"));
  const ids = new Set<string>();
  let total = 0;
  let faviconBudget = 256 * 1024;
  const workspaces = value.workspaces.map((w: unknown): Workspace => {
    if (
      !object(w) ||
      !id(w.id) ||
      ids.has(w.id) ||
      typeof w.title !== "string" ||
      !w.title.trim() ||
      w.title.length > 120 ||
      (w.instructions !== undefined &&
        (typeof w.instructions !== "string" || w.instructions.length > 2000)) ||
      typeof w.icon !== "string" ||
      w.icon.length > 32 ||
      (w.background !== undefined && !validWorkspaceBackground(w.background)) ||
      !["half", "full"].includes(w.layoutMode) ||
      !Array.isArray(w.windows) ||
      !Number.isInteger(w.focusIndex)
    )
      throw new Error(uiText("Invalid project descriptor"));
    ids.add(w.id);
    const records = w.windows.map((x: unknown) => {
      if (
        !object(x) ||
        !id(x.id) ||
        ids.has(x.id) ||
        x.workspaceId !== w.id ||
        ![
          "web",
          "system",
          "files",
          "document",
          "thread",
          "artifact",
          "trip",
        ].includes(x.kind) ||
        (value.version < 4 && x.kind === "system") ||
        (value.version === 1 && x.kind !== "web") ||
        (["thread", "artifact"].includes(x.kind) && !id(x.refId)) ||
        (x.kind === "document" &&
          (typeof x.refId !== "string" ||
            !x.refId ||
            x.refId.length > 4096 ||
            x.refId.startsWith("/") ||
            x.refId.includes("\\") ||
            x.refId
              .split("/")
              .some((p: string) => p === ".." || p === "." || !p) ||
            /[\x00-\x1f]/.test(x.refId))) ||
        typeof x.pinned !== "boolean" ||
        (value.version < 4 && !x.pinned) ||
        (x.kind === "web" && !websiteURL(x.url)) ||
        typeof x.title !== "string" ||
        x.title.length > 500 ||
        ++total > 512
      )
        throw new Error(uiText("Invalid saved tab descriptor"));
      ids.add(x.id);
      let icon = x.kind === "web" ? savedFavicon(x) : {};
      if (icon.faviconURL && icon.faviconURL.length <= faviconBudget)
        faviconBudget -= icon.faviconURL.length;
      else icon = {};
      return {
        id: x.id,
        workspaceId: w.id,
        kind: x.kind,
        ...icon,
        ...(x.kind === "trip" ? { trip: tripPanel(x.trip) } : {}),
        ...(x.kind === "web"
          ? {
              ...(id(x.browserThreadId)
                ? { browserThreadId: x.browserThreadId }
                : {}),
              chatOpen: x.chatOpen === true,
              muted: x.muted === true,
            }
          : {}),
        ...(["document", "thread", "artifact"].includes(x.kind)
          ? { refId: x.refId }
          : {}),
        ...(x.kind === "document"
          ? {
              documentMode:
                x.documentMode === "edit"
                  ? ("edit" as const)
                  : ("preview" as const),
            }
          : {}),
        pinned: x.pinned,
        ...(Number.isSafeInteger(x.createdSequence) && x.createdSequence >= 0
          ? { createdSequence: x.createdSequence }
          : {}),
        ...(x.kind === "thread" && x.agentView === "workbench"
          ? { agentView: "workbench" as const }
          : {}),
        ...(x.kind === "thread" && x.workspaceAgent === true
          ? { workspaceAgent: true }
          : {}),
        ...(typeof x.preferredWidth === "number" &&
        Number.isFinite(x.preferredWidth)
          ? { preferredWidth: clampSplitWidth(x.preferredWidth) }
          : {}),
        url: x.kind === "web" ? x.url : x.kind === "document" ? x.refId : "",
        title: x.title,
      };
    });
    if (
      w.focusIndex < (records.length ? 0 : -1) ||
      w.focusIndex >= records.length
    )
      throw new Error(uiText("Invalid saved focus"));
    // v4 used to save app Settings as a tab. Remove those descriptors only after
    // validating the original focus, then retain the selected content by identity.
    const windows = records.filter((item) => item.kind !== "system");
    const selectedIndex = windows.findIndex(
      (item) => item.id === records[w.focusIndex]?.id,
    );
    const focusIndex =
      selectedIndex >= 0
        ? selectedIndex
        : Math.min(
            records
              .slice(0, w.focusIndex)
              .filter((item) => item.kind !== "system").length,
            windows.length - 1,
          );
    const layoutMode = windows.length
      ? (w.layoutMode as "half" | "full")
      : "half";
    return groupWorkspaceWindows(
      normalizeCanvas({
        id: w.id,
        title: w.title,
        ...(w.instructions ? { instructions: w.instructions } : {}),
        icon: w.icon,
        ...(w.background
          ? {
              background: {
                assetId: w.background.assetId,
                name: w.background.name,
              },
            }
          : {}),
        windows,
        ...(w.canvas ? { canvas: w.canvas } : {}),
        focusIndex,
        ...(typeof w.splitAnchorId === "string" &&
        windows.some((item) => item.id === w.splitAnchorId)
          ? { splitAnchorId: w.splitAnchorId }
          : {}),
        layoutMode,
        priorLayout: layoutMode,
        splitWidth: clampSplitWidth(
          typeof w.splitWidth === "number" ? w.splitWidth : DEFAULT_SPLIT_WIDTH,
        ),
        overviewQuery: "",
        selection: [],
      }),
    );
  });
  if (!workspaces.some((w) => w.id === value.activeWorkspaceId))
    throw new Error(uiText("Unknown active project"));
  if (
    value.version >= 3 &&
    (!["workspace", "sidebar", "canvas", "handsFree"].includes(
      value.navigationMode,
    ) ||
      typeof value.sidebarWidth !== "number" ||
      !Array.isArray(value.expandedWorkspaceIds) ||
      value.expandedWorkspaceIds.length > 32 ||
      !value.expandedWorkspaceIds.every(id))
  )
    throw new Error(uiText("Invalid navigation preferences"));
  return {
    version: SESSION_VERSION,
    navigationMode: value.version >= 3 ? value.navigationMode : "workspace",
    sidebarWidth:
      value.version >= 3
        ? clampSidebarWidth(value.sidebarWidth)
        : DEFAULT_SIDEBAR_WIDTH,
    expandedWorkspaceIds:
      value.version >= 3
        ? [...new Set<string>(value.expandedWorkspaceIds)].filter((id) =>
            workspaces.some((w) => w.id === id),
          )
        : [value.activeWorkspaceId],
    theme: value.theme,
    onboarding: onboardingStatus(value.onboarding),
    einkWebApps: einkWebApps(value.einkWebApps),
    searchEngine: searchEngine(value.searchEngine),
    activeWorkspaceId: value.activeWorkspaceId,
    workspaces,
  };
}
export function serializeState(
  state: Partial<NavigationPreferences> & {
    theme: Theme;
    onboarding?: OnboardingStatus;
    einkWebApps?: EinkWebApp[];
    searchEngine?: SearchEngine;
    activeWorkspaceId: string;
    workspaces: Workspace[];
  },
): SavedState {
  return validateSaved({
    version: SESSION_VERSION,
    navigationMode: state.navigationMode ?? "workspace",
    sidebarWidth: state.sidebarWidth ?? DEFAULT_SIDEBAR_WIDTH,
    expandedWorkspaceIds: state.expandedWorkspaceIds ?? [
      state.activeWorkspaceId,
    ],
    theme: state.theme,
    onboarding: onboardingStatus(state.onboarding),
    einkWebApps: einkWebApps(state.einkWebApps),
    searchEngine: searchEngine(state.searchEngine),
    activeWorkspaceId: state.activeWorkspaceId,
    workspaces: state.workspaces.map((w) => {
      // Pinning controls presentation, not whether a tab survives reopening.
      // Keep unsupported/transient browser addresses as blank tabs, never executable URLs.
      const windows = w.windows.map((x) => ({
        ...x,
        url: x.kind === "web" && !websiteURL(x.url) ? "about:blank" : x.url,
        title: x.title.slice(0, 500),
      }));
      return {
        ...w,
        icon: w.icon ?? "home",
        windows,
        focusIndex: w.focusIndex,
        layoutMode: windows.length
          ? w.layoutMode === "overview"
            ? w.priorLayout
            : w.layoutMode
          : "half",
      };
    }),
  });
}
export function matchesOverview(
  item: { title: string; url: string },
  query: string,
): boolean {
  let host = "";
  try {
    host = new URL(item.url).hostname;
  } catch {}
  return `${item.title}\n${host}`
    .toLocaleLowerCase()
    .includes(query.trim().toLocaleLowerCase());
}
