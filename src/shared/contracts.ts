export type Theme =
  "neutral" | "terminal" | "daylight" | "aurora" | "eink" | "dropbox";
export type Layout = "half" | "full" | "overview";
export type View = Layout | "sidebar" | "canvas";
export interface NavigationPreferences {
  navigationMode: "workspace" | "sidebar" | "canvas" | "handsFree";
  sidebarWidth: number;
  expandedWorkspaceIds: string[];
}
export type SidebarPresentation = "focused" | "full" | "overview";
export interface BrowserWindowState {
  id: string;
  workspaceId: string;
  kind:
    "web" | "system" | "files" | "document" | "thread" | "artifact" | "trip";
  trip?: import("./trip").TripPanel;
  refId?: string;
  browserThreadId?: string;
  /** Live document identity; deliberately omitted by persisted validation. */
  webNavigationId?: string;
  chatOpen?: boolean;
  documentMode?: "edit" | "preview";
  /** Conversation layout; opening a result temporarily presents Studio. */
  agentView?: "quiet" | "workbench";
  workspaceAgent?: boolean;
  attention?: "done" | "blocked";
  url: string;
  title: string;
  faviconURL?: string;
  faviconOrigin?: string;
  faviconCandidates?: string[];
  muted?: boolean;
  webUnread?: boolean;
  pinned: boolean;
  /** Preferred split width; absent means use the workspace default. */
  preferredWidth?: number;
  /** Immutable per-workspace order, independent of pinning and Canvas stacking. */
  createdSequence?: number;
}
export interface WorkspaceBackground {
  assetId: string;
  name: string;
}
export interface Workspace {
  id: string;
  title: string;
  icon?: string;
  /** Shared by the card and Files window for the current folder grant only. */
  filesLocation?: { token: string; directory: string };
  instructions?: string;
  background?: WorkspaceBackground;
  windows: BrowserWindowState[];
  focusIndex: number;
  layoutMode: Layout;
  priorLayout: "half" | "full";
  splitWidth?: number;
  splitAnchorId?: string;
  overviewQuery: string;
  selection: string[];
  canvas?: import("./canvas").CanvasState;
}
export interface PageSnapshot {
  windowId: string;
  workspaceId: string;
  navigationId: string;
  title: string;
  url: string;
  text: string;
  images: {
    id: string;
    url: string;
    alt: string;
    width: number;
    height: number;
  }[];
}
export interface BootInfo {
  fixtureOrigin: string;
  escapesReady: boolean;
  /** Compatibility alias: Kiosk and native fullscreen are the same mode. */
  kiosk: boolean;
  nativeFullscreen: boolean;
  platform: string;
  electron: string;
  chrome: string;
  display: {
    width: number;
    height: number;
    scaleFactor: number;
    refreshRate: number;
  };
  battery: import("./battery").BatteryStatus;
}
export type BrowserSaveEvent = {
  workspaceId: string;
  windowId: string;
  kind: "image" | "screenshot";
} & (
  | { status: "saving" }
  | { status: "saved"; path: string }
  | { status: "error"; message: string }
);
export interface PagiBridge {
  readonly language: import("./i18n").Language;
  appUpdate(
    command: import("./app-updates").AppUpdateCommand,
  ): Promise<import("./app-updates").AppUpdateSnapshot>;
  onAppUpdate(
    callback: (snapshot: import("./app-updates").AppUpdateSnapshot) => void,
  ): () => void;
  passwordManager(
    action: import("./password-managers").PasswordManagerAction,
  ): Promise<void>;
  onePassword(
    command: import("./onepassword").OnePasswordCommand,
  ): Promise<import("./onepassword").OnePasswordStatus>;
  onOnePassword(
    callback: (status: import("./onepassword").OnePasswordStatus) => void,
  ): () => void;
  onOnePasswordWindowRequest(
    callback: (
      request: import("./onepassword").OnePasswordWindowRequest,
    ) => void,
  ): () => void;
  claimOnePasswordWindowRequest(
    id: string,
  ): Promise<import("./onepassword").OnePasswordWindowRequest | null>;
  completeOnePasswordWindowRequest(
    id: string,
    result: { windowId?: string; error?: string },
  ): Promise<void>;
  voice(input: import("./hands-free").VoiceCommand): Promise<any>;
  onVoice(cb: (event: import("./hands-free").VoiceEvent) => void): () => void;
  onMediaSuspended(cb: (reason: string) => void): () => void;
  canvasInteraction(input: {
    workspaceId: string;
    windowId: string | null;
  }): Promise<void>;
  onFolderChanged(cb: (workspaceId: string) => void): () => void;
  onBattery(
    cb: (status: import("./battery").BatteryStatus) => void,
  ): () => void;
  allowDownloads(guestId: number): Promise<void>;
  downloads(
    command: import("./downloads").DownloadCommand,
  ): Promise<import("./downloads").DownloadsSnapshot>;
  onDownloads(
    cb: (snapshot: import("./downloads").DownloadsSnapshot) => void,
  ): () => void;
  onBrowserSave(cb: (event: BrowserSaveEvent) => void): () => void;
  onFavicon(
    cb: (event: {
      workspaceId: string;
      windowId: string;
      pageURL: string;
      dataURL: string;
    }) => void,
  ): () => void;
  onAgentWindowRequest(
    cb: (request: import("./agent-windows").AgentWindowRequest) => void,
  ): () => void;
  claimAgentWindowRequest(
    id: string,
  ): Promise<import("./agent-windows").AgentWindowRequest | null>;
  agentWindowRequestActive(id: string): Promise<boolean>;
  completeAgentWindowRequest(
    id: string,
    result: { value?: unknown; error?: string },
  ): Promise<void>;
  chooseWorkspaceBackground(
    projectId?: string,
  ): Promise<WorkspaceBackground | null>;
  readWorkspaceBackground(assetId: string): Promise<string>;
  folder(input: {
    workspaceId: string;
    action: string;
    token?: string;
    path?: string;
    destination?: string;
    identity?: string;
    levelsUp?: number;
    text?: string;
    expected?: string | null;
    revision?: string;
  }): Promise<any>;
  intelligence(input: {
    action: string;
    payload?: any;
    workspaceId?: string;
    threadId?: string;
    runId?: string;
    artifactId?: string;
    sourceWindowId?: string;
    browserWindowId?: string;
    filePath?: string;
    text?: string;
    plan?: boolean;
    reasoning?: string;
    provider?: import("./intelligence").Provider;
    model?: string;
    key?: string;
    code?: string;
    sessionOnly?: boolean;
    blockId?: string;
    permissions?: import("./agent-permissions").AgentPermissions;
    permissionRevision?: string;
    revision?: string;
  }): Promise<any>;
  websiteStyle(
    input: import("./website-style").WebsiteStyleCommand,
  ): Promise<import("./website-style").WebsiteStyleStatus>;
  onWebsiteStyles(cb: () => void): () => void;
  onModelsChanged(cb: () => void): () => void;
  onThread(cb: (event: any) => void): () => void;
  onPermissions(
    cb: (event: {
      workspaceId: string;
      status: import("./agent-permissions").PermissionStatus;
    }) => void,
  ): () => void;

  workspace(
    input:
      | { action: "project-file-access" }
      | { action: "pick-project-folder" | "discard-project-folder" }
      | {
          action: "create-project";
          title: string;
          folderToken?: string;
          files?: import("./agent-permissions").AgentPermissions["files"];
          instructions?: string;
        }
      | { action: "prepare-delete"; workspaceId: string }
      | {
          action: "change";
          change: import("./workspace-management").WorkspaceChange;
          state: unknown;
        }
      | { action: "recovery-status" | "recover" },
  ): Promise<any>;
  loadState(): Promise<{
    state: unknown;
    warning?: string;
    recovery?: import("./workspace-management").StorageRecovery;
  }>;
  saveState(state: unknown): Promise<void>;
  metrics(): Promise<unknown>;
  saveCheck(report: unknown): Promise<void>;
  boot(startBrowserCheck?: boolean): Promise<BootInfo>;
  onKiosk(cb: (active: boolean) => void): () => void;
  onNativeFullscreen(cb: (active: boolean) => void): () => void;
  registerGuest(input: {
    guestId: number;
    workspaceId: string;
    windowId: string;
  }): Promise<void>;
  readPage(input: {
    workspaceId: string;
    windowId: string;
  }): Promise<PageSnapshot>;
  imageBytes(input: {
    workspaceId: string;
    windowId: string;
    candidateId: string;
    navigationId: string;
  }): Promise<{ mime: string; bytes: number; sha256: string }>;
  capture(input: { workspaceId: string; windowId: string }): Promise<string>;
  browserExternal(
    command: import("./browser-external").BrowserExternalCommand,
  ): Promise<import("./browser-external").BrowserExternalPage>;
  shell(
    action:
      | "quit"
      | "request-quit"
      | "save-before-quit"
      | "exit-kiosk"
      | "enter-kiosk"
      | "cancel-quit"
      | "close-window"
      | "minimize",
  ): Promise<boolean>;
  allowPopups(input: { workspaceId: string; windowId: string }): Promise<void>;
  onPopupBlocked(
    cb: (input: { workspaceId: string; windowId: string }) => void,
  ): () => void;
  onAction(cb: (action: string) => void): () => void;
  onNotice(cb: (message: string) => void): () => void;
  onOpen(cb: (input: { workspaceId: string; url: string }) => void): () => void;
}
