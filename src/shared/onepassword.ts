export type OnePasswordDesktopIssue =
  "unknown-browser" | "signature-invalid" | "verification-failed";

/** Presentation health only, never an account, unlock or autofill result. */
export type OnePasswordPopupHealth =
  "never-opened" | "opening" | "ready" | "unresponsive";

export interface OnePasswordStatus {
  installed: boolean;
  enabled: boolean;
  loaded: boolean;
  version?: string;
  busy: boolean;
  error?: string;
  popup?: "opening" | "ready" | "unresponsive";
  lastPopupHealth?: OnePasswordPopupHealth;
  desktopIntegration: boolean;
  desktopConnection?: "waiting" | "connecting" | "available" | "unavailable";
  desktopIssue?: OnePasswordDesktopIssue;
  diagnostics?: OnePasswordDiagnostics;
}
export interface OnePasswordDiagnostics {
  format: 1;
  ono: string;
  electron: string;
  chromium: string;
  extension: string | null;
  enabled: boolean;
  loaded: boolean;
  popup: OnePasswordStatus["popup"] | "closed";
  lastPopupLifecycle:
    "never-opened" | "loading" | "loaded" | "load-failed" | "renderer-gone";
  lastPopupHealth: OnePasswordPopupHealth;
  workerRunning: boolean | null;
  desktopIntegration: boolean;
  desktopConnection: OnePasswordStatus["desktopConnection"] | "off";
  apiFailures: {
    api: string;
    context: "frame" | "service-worker";
    count: number;
  }[];
}
export interface OnePasswordTarget {
  workspaceId: string;
  windowId: string;
}
export interface OnePasswordCommand {
  action:
    | "status"
    | "diagnostics"
    | "copy-diagnostics"
    | "install"
    | "update"
    | "open"
    | "lock"
    | "help"
    | "set-enabled"
    | "set-desktop"
    | "restart"
    | "focus";
  enabled?: boolean;
  target?: OnePasswordTarget;
  focused?: boolean;
  anchor?: OnePasswordAnchor;
}
/** Toolbar bounds in the trusted shell's CSS pixels, never a guest-page rect. */
export interface OnePasswordAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface OnePasswordWindowRequest {
  requestId: string;
  workspaceId: string;
  action: "create" | "select" | "close";
  url?: string;
  windowId?: string;
  active?: boolean;
}
