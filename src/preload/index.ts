import { contextBridge, ipcRenderer } from "electron";
import type { PagiBridge } from "../shared/contracts";
let workspaceRevision: string | undefined;
const subscribe = (channel: string, cb: (value: any) => void) => {
  const listener = (_event: Electron.IpcRendererEvent, value: unknown) =>
    cb(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};
const api: PagiBridge = {
  language: process.argv.includes("--ono-ui-language=de") ? "de" : "en",
  appUpdate: (command) =>
    ipcRenderer.invoke("ono:app-update", command, workspaceRevision),
  onAppUpdate: (callback) => subscribe("ono:app-update", callback),
  passwordManager: (action) =>
    ipcRenderer.invoke("ono:password-manager", action),
  onePassword: (command) => ipcRenderer.invoke("ono:onepassword", command),
  onOnePassword: (callback) => subscribe("ono:onepassword-status", callback),
  onOnePasswordWindowRequest: (callback) =>
    subscribe("ono:onepassword-window", callback),
  claimOnePasswordWindowRequest: (id) =>
    ipcRenderer.invoke("ono:onepassword-window-claim", id),
  completeOnePasswordWindowRequest: (id, result) =>
    ipcRenderer.invoke("ono:onepassword-window-complete", id, result),
  voice: (input) => ipcRenderer.invoke("ono:voice", input),
  onVoice: (cb) => subscribe("ono:voice", cb),
  onMediaSuspended: (cb) => subscribe("ono:media-suspended", cb),
  canvasInteraction: (input) =>
    ipcRenderer.invoke("pagi:canvas-interaction", input),
  onBattery: (cb) => subscribe("pagi:battery", cb),
  downloads: (command) => ipcRenderer.invoke("pagi:downloads", command),
  onDownloads: (cb) => subscribe("pagi:downloads", cb),
  allowDownloads: (guestId) =>
    ipcRenderer.invoke("pagi:allow-downloads", guestId),
  onBrowserSave: (cb) => subscribe("pagi:browser-save", cb),
  onFavicon: (cb) => subscribe("pagi:favicon", cb),
  onAgentWindowRequest: (cb) => subscribe("pagi:agent-window-request", cb),
  claimAgentWindowRequest: (id) =>
    ipcRenderer.invoke("pagi:agent-window-claim", id),
  agentWindowRequestActive: (id) =>
    ipcRenderer.invoke("pagi:agent-window-active", id),
  completeAgentWindowRequest: (id, result) =>
    ipcRenderer.invoke("pagi:agent-window-complete", id, result),
  chooseWorkspaceBackground: (projectId) =>
    ipcRenderer.invoke("pagi:choose-background", projectId),
  readWorkspaceBackground: (assetId) =>
    ipcRenderer.invoke("pagi:read-background", assetId),
  folder: (input) => ipcRenderer.invoke("pagi:folder", input),
  intelligence: (input) => ipcRenderer.invoke("pagi:intelligence", input),
  websiteStyle: (input) => ipcRenderer.invoke("pagi:website-style", input),
  onWebsiteStyles: (cb) => subscribe("pagi:website-styles", cb),
  onFolderChanged: (cb) => subscribe("pagi:folder-changed", cb),
  onModelsChanged: (cb) => subscribe("ono:models-changed", cb),
  onThread: (cb) => subscribe("pagi:thread", cb),
  onPermissions: (cb) => subscribe("pagi:permissions", cb),
  loadState: async () => {
    const result = await ipcRenderer.invoke("pagi:load-state");
    workspaceRevision = result.revision;
    return result;
  },
  saveState: (state) =>
    ipcRenderer.invoke("pagi:save-state", state, workspaceRevision),
  workspace: async (input) => {
    const result = await ipcRenderer.invoke(
      "pagi:workspace",
      input,
      workspaceRevision,
    );
    if (result?.revision) workspaceRevision = result.revision;
    return result;
  },
  metrics: () => ipcRenderer.invoke("pagi:metrics"),
  saveCheck: (report) => ipcRenderer.invoke("pagi:save-check", report),
  boot: (startBrowserCheck) =>
    ipcRenderer.invoke("pagi:boot", startBrowserCheck === true),
  onKiosk: (cb) => subscribe("pagi:kiosk", cb),
  onNativeFullscreen: (cb) => subscribe("pagi:native-fullscreen", cb),
  registerGuest: (input) => ipcRenderer.invoke("pagi:register", input),
  readPage: (input) => ipcRenderer.invoke("pagi:read", input),
  imageBytes: (input) => ipcRenderer.invoke("pagi:image", input),
  capture: (input) => ipcRenderer.invoke("pagi:capture", input),
  browserExternal: (input) => ipcRenderer.invoke("ono:browser-external", input),
  shell: (action) => ipcRenderer.invoke("pagi:shell", action),
  allowPopups: (input) => ipcRenderer.invoke("pagi:allow-popups", input),
  onPopupBlocked: (cb) => subscribe("pagi:popup-blocked", cb),
  onAction: (cb) => subscribe("pagi:action", cb),
  onNotice: (cb) => subscribe("pagi:notice", cb),
  onOpen: (cb) => subscribe("pagi:open", cb),
};
contextBridge.exposeInMainWorld("pagi", api);
