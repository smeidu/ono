import { PageActions } from "./page-actions";
import { localizedNativeMenu } from "./native-menu";
import {
  resolveLanguage,
  setLanguage,
  language,
  t as uiText,
} from "../shared/i18n";
import { OnePasswordBrowser } from "./onepassword";
import { passwordManagerDestination } from "../shared/password-managers";
import { installHandsFree } from "./hands-free-media";
import { BrowserAppearance } from "./browser-appearance";
import { WebsiteStyles } from "./website-styles";
import { websiteStyleHost } from "./website-style-host";
import { websiteOrigin } from "../shared/website-style";
import { DEFAULT_THEME, themeBackground } from "../shared/appearance";
import { AgentLibrary } from "./agent-library";
import { piWorkspaceState } from "./pi-workspaces";
import { writableInstallation } from "./update-location";
import { AppUpdates } from "./app-updates";
import { MacUpdateInstaller } from "./mac-update-stage";
import { restartForUpdate } from "./update-restart";
import {
  UPDATE_BUNDLE,
  UPDATE_TEAM,
  UPDATE_ORIGIN,
} from "../shared/app-updates";
import {
  app,
  BrowserWindow,
  Menu,
  globalShortcut,
  ipcMain,
  webContents,
  screen,
  powerMonitor,
  nativeImage,
  dialog,
  shell,
  utilityProcess,
  safeStorage,
  systemPreferences,
  net,
  protocol,
} from "electron";
import { join, basename, extname } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { mkdirSync, readFileSync, writeFileSync, lstatSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { BatteryMonitor } from "./battery";
import { ContentFolders } from "./content-folders";
import { FilePreviews } from "./file-preview";
import { saveBrowserImage, saveBrowserScreenshot } from "./browser-saves";
import { browserFavicon } from "./browser-favicons";
import { faviconOrigin } from "../shared/favicons";
import { installBrowserDownloads } from "./browser-downloads";
import { chromeUserAgent } from "./browser-identity";
import { browserExternal } from "./browser-external";
import { WorkspaceBackgrounds } from "./workspace-backgrounds";
import { AgentRuntime } from "./agent";
import { BannerProcesses } from "./banner-process";
import { PiProcesses } from "./pi-process";
import { WorkspaceSession } from "./workspace-session";
import { WorkspaceManager } from "./workspace-manager";
import { AgentWindowBroker } from "./agent-window-broker";
import { installBrowserPopups } from "./browser-popups";
import { pageStructureScript } from "./page-structure";
import { pageExtractor } from "./page-extractor";
import { websiteURL } from "../shared/persistence";
import { WINDOW_BAR_HEIGHT } from "../shared/geometry";
import { restoredWindowBounds } from "./window-bounds";
import { readWindowState, writeWindowState } from "./window-state";
import { startFixtures } from "./fixtures";
import type { BrowserSaveEvent, PageSnapshot } from "../shared/contracts";

import { ConversationStorage } from "./conversation-storage";
import { checkRelease } from "./release-check";
const appName = "ONO";
const shellURL = "ono://app/index.html";
protocol.registerSchemesAsPrivileged([
  {
    scheme: "ono",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);
if (app.isPackaged) {
  // Only private, inspector-enabled builds support external UI automation.
  let allowAutomation = false;
  try {
    const policy = JSON.parse(
      readFileSync(join(process.resourcesPath, "ono-updates.json"), "utf8"),
    );
    allowAutomation = policy.enabled === false && policy.hardened === false;
  } catch {
    /* Missing release metadata keeps debugging disabled. */
  }
  if (!allowAutomation || !app.commandLine.hasSwitch("ono-background-check")) {
    app.commandLine.removeSwitch("remote-debugging-port");
    app.commandLine.removeSwitch("remote-debugging-pipe");
  }
  if (!app.commandLine.hasSwitch("ono-background-check"))
    app.commandLine.removeSwitch("use-mock-keychain");
}
// Explicit test presentation only. Require isolated storage and a mock Keychain;
// normal launches never inherit hidden windows or disabled native fullscreen.
const backgroundCheck = app.commandLine.hasSwitch("ono-background-check");
const uiLanguage = resolveLanguage(
  backgroundCheck && app.commandLine.hasSwitch("ono-test-language")
    ? [app.commandLine.getSwitchValue("ono-test-language")]
    : app.getPreferredSystemLanguages(),
);
setLanguage(uiLanguage);
// Chromium's own controls (including the PDF viewer) use the same UI language.
app.commandLine.appendSwitch("lang", uiLanguage);
if (
  backgroundCheck &&
  (!process.env.ONO_RUNTIME_DIR ||
    !process.env.ONO_CONTENT_DIR ||
    !app.commandLine.hasSwitch("use-mock-keychain"))
) {
  console.error(
    "Background checks require disposable runtime/content paths and --use-mock-keychain",
  );
  app.exit(1);
}
if (backgroundCheck && process.platform === "darwin")
  app.setActivationPolicy("prohibited");
const runtime =
  process.env.ONO_RUNTIME_DIR ||
  process.env.SMEIDU_ONO_RUNTIME_DIR ||
  process.env.SMEIDAIOS_RUNTIME_DIR ||
  process.env.PAGI_RUNTIME_DIR ||
  join(
    // Keep the original profile location through the product rename so saved
    // workspaces, folder grants, conversations and browser sessions still load.
    app.isPackaged ? join(app.getPath("appData"), "pagi-os") : process.cwd(),
    ".pagi-runtime",
  );
mkdirSync(runtime, { recursive: true });
app.setPath("userData", runtime);
// Every copy of ONO using this profile must share a single writer. Separate
// disposable test profiles still run independently and never focus a window.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on("second-instance", () => {
  if (backgroundCheck || !win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});
// Electron 44 captures the macOS Keychain service/account before ready. Keep
// that identity stable through the rename, then set the display name below.
// See D51/D66 and scripts/check-ono-rename.mjs before changing this initialization.
app.setName(process.platform === "darwin" ? "SmeidaiOS" : appName);
// Set the global identity before any session, webview or worker is created,
// including the first request from restored tabs. The bundled Chromium supplies
// the browser version, so this follows Electron updates without a fixed UA.
app.userAgentFallback = chromeUserAgent(app.userAgentFallback, app.getName());
if (process.platform === "darwin") {
  // App-domain preference only: native overlay scrollbars fade when idle.
  // This does not change the user's global macOS scrollbar preference.
  systemPreferences.setUserDefault(
    "AppleShowScrollBars",
    "string",
    "WhenScrolling",
  );
}
let allowQuit = false;
let quitTimer: ReturnType<typeof setTimeout> | undefined;
let quitPrompt = false;
function clearQuitTimer() {
  clearTimeout(quitTimer);
  quitTimer = undefined;
}
const workspaceSession = new WorkspaceSession(runtime);
let websiteStyles: WebsiteStyles | undefined;
const browserAppearance = new BrowserAppearance(
  () => workspaceSession.load().state ?? { theme: DEFAULT_THEME },
);
let knownWorkspaces = workspaceSession.ids();
let folders: ContentFolders | undefined;
let agent: AgentRuntime | undefined;
let chatLocked = false;
let appUpdates: AppUpdates | undefined;
const bannerProcesses = new BannerProcesses(() =>
  utilityProcess.fork(join(__dirname, "banner-worker.js"), [], {
    stdio: "ignore",
    serviceName: "ONO image processor",
    execArgv: [],
    // Do not inherit provider keys, inspector flags or NODE_OPTIONS.
    env: Object.fromEntries(
      ["HOME", "TMPDIR", "LANG", "LC_ALL", "PATH", "SystemRoot"]
        .filter((name) => process.env[name] !== undefined)
        .map((name) => [name, process.env[name]!]),
    ),
  }),
);
const piProcesses = new PiProcesses(() =>
  utilityProcess.fork(join(__dirname, "pi-worker.js"), [], {
    stdio: "ignore",
    serviceName: "ONO Pi agent",
    execArgv: [],
    env: Object.fromEntries(
      ["HOME", "TMPDIR", "LANG", "LC_ALL", "PATH", "SystemRoot"]
        .filter((name) => process.env[name] !== undefined)
        .map((name) => [name, process.env[name]!]),
    ),
  }),
);
let workspaceManager: WorkspaceManager | undefined;
const backgrounds = new WorkspaceBackgrounds(runtime);
let win: BrowserWindow,
  escapesReady = false;
const agentWindows = new AgentWindowBroker(
  (request) => win.webContents.send("pagi:agent-window-request", request),
  (id) => knownWorkspaces.has(id),
);
const attached = new Set<number>();
const guests = new Map<
  number,
  {
    workspaceId: string;
    windowId: string;
    navigationId: string;
    images: PageSnapshot["images"];
  }
>();
function allowed(url: string) {
  try {
    return ["http:", "https:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}
function shellSender(e: Electron.IpcMainInvokeEvent) {
  if (
    e.sender !== win.webContents ||
    e.senderFrame !== win.webContents.mainFrame ||
    (app.isPackaged && e.senderFrame.url !== shellURL)
  )
    throw new Error("Untrusted sender");
}
function target(input: any) {
  if (
    !input ||
    typeof input.workspaceId !== "string" ||
    typeof input.windowId !== "string" ||
    !knownWorkspaces.has(input.workspaceId)
  )
    throw new Error("Invalid target");
  const pair = [...guests].find(
    ([, g]) =>
      g.windowId === input.windowId && g.workspaceId === input.workspaceId,
  );
  if (!pair) throw new Error("Window is not owned by this workspace");
  const wc = webContents.fromId(pair[0]);
  if (!wc || wc.isDestroyed()) throw new Error(uiText("Source unavailable"));
  return { wc, state: pair[1] };
}
function isFullscreen() {
  return win.isFullScreen();
}
function publishFullscreen() {
  if (!win.isDestroyed()) {
    win.webContents.send("pagi:kiosk", isFullscreen());
    win.webContents.send("pagi:native-fullscreen", win.isFullScreen());
  }
}
function browserSaveNotice(event: BrowserSaveEvent) {
  if (!win.isDestroyed() && !win.webContents.isDestroyed())
    win.webContents.send("pagi:browser-save", event);
}
function exitFullscreen() {
  if (win && !win.isDestroyed()) {
    if (win.isFullScreen()) win.setFullScreen(false);
    publishFullscreen();
  }
  return true;
}

app.whenReady().then(async () => {
  app.setName(appName);
  // Only serve the built shell from the default session. Guest sessions have
  // no handler. A URL may request a single generated asset, never a file path.
  protocol.handle("ono", (request) => {
    const { url } = request;
    if (
      request.method !== "GET" ||
      (url !== shellURL &&
        !/^ono:\/\/app\/assets\/[a-zA-Z0-9_-]+\.(?:css|js|woff2|wasm|task|svg|png|webp)$/.test(
          url,
        ))
    )
      return new Response(null, { status: 404 });
    return net.fetch(
      pathToFileURL(join(__dirname, "../renderer", new URL(url).pathname)).href,
    );
  });
  // Only the optional browser self-check needs the loopback sample pages.
  let fixtures: ReturnType<typeof startFixtures> | undefined;
  let windowBackground = themeBackground(
    workspaceSession.load().state?.theme ?? DEFAULT_THEME,
  );
  const savedWindow = readWindowState(runtime);
  const workArea = (
    savedWindow
      ? screen.getDisplayMatching(savedWindow.bounds)
      : screen.getPrimaryDisplay()
  ).workArea;
  const initialBounds = savedWindow
    ? restoredWindowBounds(savedWindow.bounds, workArea)
    : workArea;
  let normalBounds = initialBounds,
    restoringWindow = true;
  let windowStateTimer: ReturnType<typeof setTimeout> | undefined;
  win = new BrowserWindow({
    title: appName,
    ...initialBounds,
    minWidth: Math.min(900, initialBounds.width),
    minHeight: Math.min(600, initialBounds.height),
    // Native traffic lights share the renderer header; fullscreen is managed by macOS.
    frame: false,
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hidden" as const,
          titleBarOverlay: { height: WINDOW_BAR_HEIGHT },
          trafficLightPosition: { x: 16, y: (WINDOW_BAR_HEIGHT - 14) / 2 },
        }
      : {}),
    // Both the green button and ONO’s Kiosk entry use native fullscreen.
    backgroundColor: windowBackground,
    show: false,
    ...(backgroundCheck ? { focusable: false, fullscreenable: false } : {}),
    webPreferences: {
      additionalArguments: [`--ono-ui-language=${language()}`],
      preload: join(__dirname, "../preload/index.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      ...(backgroundCheck
        ? {
            backgroundThrottling: false,
            disableHtmlFullscreenWindowResize: true,
          }
        : {}),
    },
  });
  const refreshAppearance = () => {
    browserAppearance.refresh();
    if (process.platform === "darwin")
      win.setWindowButtonVisibility(
        workspaceSession.load().state?.theme !== "eink",
      );
    const next = themeBackground(
      workspaceSession.load().state?.theme ?? DEFAULT_THEME,
    );
    if (next !== windowBackground) {
      windowBackground = next;
      win.setBackgroundColor(next);
    }
  };
  refreshAppearance();
  const battery = new BatteryMonitor(powerMonitor, (status) => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed())
      win.webContents.send("pagi:battery", status);
  });
  win.on("focus", () => {
    void battery.refresh();
  });
  win.once("closed", () => battery.dispose());
  app.once("will-quit", () => battery.dispose());
  const downloads = installBrowserDownloads(
    runtime,
    win,
    attached,
    shellSender,
    workspaceSession
      .load()
      .state?.workspaces.flatMap((ws) =>
        ws.windows
          .filter((view) => view.kind === "web")
          .map((view) => view.url),
      ) ?? [],
  );
  app.on("will-quit", () => downloads.dispose());
  let publicUpdateBuild = false;
  try {
    const config = JSON.parse(
      readFileSync(join(process.resourcesPath, "ono-updates.json"), "utf8"),
    );
    publicUpdateBuild =
      config.schema === 1 &&
      config.enabled === true &&
      config.hardened === true &&
      config.version === app.getVersion() &&
      config.bundleId === UPDATE_BUNDLE &&
      config.teamIdentifier === UPDATE_TEAM;
  } catch {
    /* Local/development builds never silently opt into a public signer migration. */
  }
  let installationNote: string | undefined;
  const canCheckUpdates =
    app.isPackaged && process.platform === "darwin" && process.arch === "arm64";
  if (!canCheckUpdates)
    installationNote = uiText(
      "Update checks are available in the installed Apple Silicon Mac app.",
    );
  else if (!publicUpdateBuild)
    installationNote = uiText(
      "This locally signed test build uses manual installation. Automatic updates start with a public Developer ID–signed release.",
    );
  else if (!writableInstallation(app.getPath("exe"), app.getPath("home")))
    installationNote = uiText(
      "Quit ONO and move the app to ~/Applications in your home folder, then reopen it. Updates need write access to ONO.app and its folder.",
    );
  appUpdates = await AppUpdates.create({
    runtime,
    version: app.getVersion(),
    canCheck: canCheckUpdates,
    installationNote,
    ...(!installationNote && !backgroundCheck
      ? { installer: new MacUpdateInstaller() }
      : {}),
    fetch: (input, init) => net.fetch(input as string, init),
    publish: (snapshot) => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed())
        win.webContents.send("ono:app-update", snapshot);
    },
  });
  let restartingUpdate = false;
  let updateExitTimer: ReturnType<typeof setTimeout> | undefined;
  app.once("will-quit", () => clearTimeout(updateExitTimer));
  ipcMain.handle("ono:app-update", async (event, command, revision) => {
    shellSender(event);
    if (!command || typeof command !== "object")
      throw Error("Invalid update command");
    const updates = appUpdates!;
    if (command.action === "status") return updates.snapshot();
    if (command.action === "check") return updates.check();
    if (command.action === "download") return updates.download();
    if (command.action === "cancel") return updates.cancel();
    if (command.action === "preferences") return updates.preferences(command);
    if (command.action === "open-download") {
      if (backgroundCheck)
        throw Error("Background checks cannot open external websites");
      await shell.openExternal(UPDATE_ORIGIN + "/downloads/");
      return updates.snapshot();
    }
    if (command.action !== "restart") throw Error("Unknown update command");
    if (backgroundCheck)
      throw Error(
        "Background checks cannot replace or restart the installed app",
      );
    if (restartingUpdate)
      throw Error(uiText("An update restart is already being prepared"));
    restartingUpdate = true;
    try {
      await restartForUpdate({
        assertReady: () => updates.assertReady(),
        confirm: async () => {
          if (!agent?.hasActiveUpdateWork() && !downloads.activeCount)
            return true;
          const { response } = await dialog.showMessageBox(win, {
            type: "question",
            title: uiText("Restart to update ONO?"),
            message: uiText(
              "Restarting stops active agent work and unfinished downloads.",
            ),
            detail: uiText(
              "Saved work, tabs and projects will reopen. You can keep working and restart when these tasks finish.",
            ),
            buttons: [uiText("Later"), uiText("Stop work and restart")],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
          });
          return response === 1;
        },
        checkpoint: () => workspaceSession.save(command.state, revision),
        flush: async () => {
          const sessions = new Set(
            webContents.getAllWebContents().map((wc) => wc.session),
          );
          for (const session of sessions) {
            session.flushStorageData();
            await session.cookies.flushStore();
          }
        },
        stopWork: () =>
          agent?.cancelAll(
            uiText(
              "ONO is restarting to apply an update. Saved work remains available; unfinished tasks are not replayed.",
            ),
          ),
        install: () => {
          clearQuitTimer();
          allowQuit = true;
          try {
            updates.install();
            updateExitTimer = setTimeout(() => {
              if (!win.isDestroyed()) {
                allowQuit = false;
                updates.restartDidNotExit();
              }
            }, 15_000);
            updateExitTimer.unref();
          } catch (error) {
            allowQuit = false;
            throw error;
          }
        },
      });
      return updates.snapshot();
    } finally {
      restartingUpdate = false;
    }
  });
  if (!backgroundCheck) appUpdates.start();
  // Cocoa can report a zoomed window *after* leaving a Space even if the
  // window was resized before entry. Remember the pre-transition state.
  let windowedZoom = savedWindow?.maximized ?? false;
  let beforeFullscreen:
    { bounds: Electron.Rectangle; maximized: boolean } | undefined;
  const enterFullscreen = () => {
    if (win.isFullScreen()) return;
    beforeFullscreen = {
      bounds: win.getNormalBounds(),
      maximized: win.isMaximized(),
    };
    win.setFullScreen(true);
  };
  const persistWindow = () => {
    clearTimeout(windowStateTimer);
    if (restoringWindow || win.isDestroyed() || win.isMinimized()) return;
    if (!win.isFullScreen() && !beforeFullscreen) {
      windowedZoom = win.isMaximized();
      if (!windowedZoom) normalBounds = win.getBounds();
    }
    writeWindowState(runtime, {
      version: 1,
      bounds: beforeFullscreen?.bounds ?? normalBounds,
      maximized: beforeFullscreen?.maximized ?? windowedZoom,
      fullscreen: win.isFullScreen(),
    });
  };
  const scheduleWindowSave = () => {
    clearTimeout(windowStateTimer);
    windowStateTimer = setTimeout(persistWindow, 250);
  };
  win.on("move", scheduleWindowSave);
  win.on("resize", scheduleWindowSave);
  win.on("maximize", scheduleWindowSave);
  win.on("unmaximize", scheduleWindowSave);
  app.once("before-quit", persistWindow);
  app.once("will-quit", () => clearTimeout(windowStateTimer));
  win.on("enter-full-screen", () => {
    // The native green button and macOS shortcuts bypass enterFullscreen.
    beforeFullscreen ??= {
      bounds: win.getNormalBounds(),
      maximized: windowedZoom,
    };
    publishFullscreen();
    scheduleWindowSave();
  });
  win.on("leave-full-screen", () => {
    const saved = beforeFullscreen;
    beforeFullscreen = undefined;
    refreshAppearance();
    publishFullscreen();
    scheduleWindowSave();
    // Cocoa can restore the startup frame instead of the user's resized frame.
    // Wait until its completion callback returns before correcting that frame.
    // A maximized window must keep its native zoom state.
    setImmediate(() => {
      if (!saved || win.isDestroyed() || win.isFullScreen() || beforeFullscreen)
        return;
      if (saved.maximized) {
        if (!win.isMaximized()) win.maximize();
        return;
      }
      const bounds = restoredWindowBounds(
        saved.bounds,
        screen.getDisplayMatching(saved.bounds).workArea,
      );
      const current = win.getBounds();
      if (
        current.x !== bounds.x ||
        current.y !== bounds.y ||
        current.width !== bounds.width ||
        current.height !== bounds.height
      )
        win.setBounds(bounds);
    });
  });
  // macOS dispatches standard editing shortcuts through native menu roles.
  // Keep tab close/reload shortcuts in the shared shell and guest keymap.
  Menu.setApplicationMenu(
    process.platform === "darwin"
      ? localizedNativeMenu(
          Menu.buildFromTemplate([
            {
              role: "appMenu",
              submenu: [
                { role: "about" },
                {
                  label: uiText("Check for Updates…"),
                  click: () =>
                    win.webContents.send("pagi:action", "check-for-updates"),
                },
                { type: "separator" },
                {
                  label: uiText("Settings…"),
                  accelerator: "CommandOrControl+,",
                  registerAccelerator: false,
                  click: () => win.webContents.send("pagi:action", "settings"),
                },
                { type: "separator" },
                { role: "services" },
                { type: "separator" },
                { role: "hide" },
                { role: "hideOthers" },
                { role: "unhide" },
                { type: "separator" },
                { role: "quit" },
              ],
            },
            { role: "editMenu" },
            {
              label: uiText("View"),
              submenu: [
                {
                  label: uiText("Canvas UI (Preview)"),
                  click: () => win.webContents.send("pagi:action", "ui-canvas"),
                },
                {
                  label: uiText("Tabs UI"),
                  click: () =>
                    win.webContents.send("pagi:action", "ui-workspace"),
                },
                {
                  label: uiText("Sidebar UI"),
                  click: () =>
                    win.webContents.send("pagi:action", "ui-sidebar"),
                },
                {
                  label: uiText("Hands-free UI (Preview)"),
                  click: () =>
                    win.webContents.send("pagi:action", "ui-handsFree"),
                },
                { type: "separator" },
                {
                  label: uiText("Downloads"),
                  accelerator: "CommandOrControl+Shift+J",
                  // The shared keymap handles this in both shell and guest webviews.
                  registerAccelerator: false,
                  click: () => win.webContents.send("pagi:action", "downloads"),
                },
              ],
            },
          ]),
        )
      : null,
  );
  const escapeShortcuts = [
    ["CommandOrControl+Q", () => app.quit()],
    ["CommandOrControl+Shift+E", exitFullscreen],
  ] as const;
  function registerEscapes() {
    if (backgroundCheck || process.env.PAGI_TEST_ESCAPE_FAILURE === "1") return;
    escapesReady = escapeShortcuts
      .map(
        ([key, action]) =>
          globalShortcut.isRegistered(key) ||
          globalShortcut.register(key, () => {
            if (BrowserWindow.getFocusedWindow() === win) action();
          }),
      )
      .every(Boolean);
  }
  function releaseEscapes() {
    for (const [key] of escapeShortcuts) globalShortcut.unregister(key);
  }
  registerEscapes();
  win.on("focus", registerEscapes);
  app.on("did-become-active", registerEscapes);
  app.on("did-resign-active", releaseEscapes);
  // App switching and fullscreen Spaces remain under macOS control. Leaving
  // ONO does not collapse its fullscreen window or change the user's layout.
  let pageInteractionRevision = 0;
  const pageActions = new PageActions(target, () => {
    const state = workspaceSession.load().state,
      workspace = state?.workspaces.find(
        (w) => w.id === state.activeWorkspaceId,
      );
    return JSON.stringify([
      pageInteractionRevision,
      state?.activeWorkspaceId,
      workspace?.windows[workspace.focusIndex]?.id,
      state?.navigationMode,
    ]);
  });
  let voiceMode = workspaceSession.load().state?.navigationMode;
  const handsFreeMedia = installHandsFree({
    win,
    runtime,
    background: backgroundCheck,
    verify: shellSender,
    mode: () => voiceMode,
    key: () => {
      if (!agent) throw Error("Intelligence storage unavailable");
      return agent.speechKey();
    },
    configured: () => !!agent?.speechConfigured(),
  });
  const onePassword = new OnePasswordBrowser({
    win,
    runtime,
    background: backgroundCheck,
    verify: shellSender,
    owner: (id) => {
      const owner = guests.get(id);
      return owner && knownWorkspaces.has(owner.workspaceId)
        ? owner
        : undefined;
    },
    guest: (owner) => {
      try {
        return target(owner).wc;
      } catch {
        return undefined;
      }
    },
    workspace: () => workspaceSession.load().state?.activeWorkspaceId,
    ownsWorkspace: (id) => knownWorkspaces.has(id),
    windowIndex: (owner) =>
      workspaceSession
        .load()
        .state?.workspaces.find(
          (workspace) => workspace.id === owner.workspaceId,
        )
        ?.windows.findIndex((window) => window.id === owner.windowId) ?? -1,
  });
  await onePassword.start();
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-attach-webview", (event, prefs, params) => {
    if (
      !(params.src === "about:blank" || allowed(params.src)) ||
      params.partition !== "persist:pagi-os"
    ) {
      event.preventDefault();
      return;
    }
    prefs.preload = join(__dirname, "../preload/guest.js");
    prefs.sandbox = true;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
    prefs.webSecurity = true;
    prefs.allowRunningInsecureContent = false;
  });
  const popupControls = new Map<
    number,
    ReturnType<typeof installBrowserPopups>
  >();
  win.webContents.on("did-attach-webview", (_e, guest) => {
    attached.add(guest.id);
    browserAppearance.attach(guest, (url) => {
      const owner = guests.get(guest.id);
      return owner ? websiteStyles?.resolve(owner.workspaceId, url) : undefined;
    });
    // Allow standard website copy and gesture-driven fullscreen only.
    // Clipboard reads and all other permissions remain denied. Chromium still
    // enforces document focus, secure contexts and iframe permissions policy.
    const browserPermissionAllowed = (
      wc: Electron.WebContents | null,
      permission: string,
    ) =>
      !!wc &&
      attached.has(wc.id) &&
      (permission === "fullscreen" ||
        permission === "clipboard-sanitized-write");
    guest.session.setPermissionRequestHandler((wc, permission, cb) =>
      cb(browserPermissionAllowed(wc, permission)),
    );
    guest.session.setPermissionCheckHandler(browserPermissionAllowed);
    const popups = installBrowserPopups(guest, win, {
      background: backgroundCheck,
      created: (child) => {
        const owner = guests.get(guest.id);
        if (owner) onePassword.registerPopup(child, owner);
      },
      tab: (url) => {
        const g = guests.get(guest.id);
        if (g)
          win.webContents.send("pagi:open", {
            workspaceId: g.workspaceId,
            url,
          });
      },
      blocked: () => {
        const g = guests.get(guest.id);
        if (g)
          win.webContents.send("pagi:popup-blocked", {
            workspaceId: g.workspaceId,
            windowId: g.windowId,
          });
      },
    });
    popupControls.set(guest.id, popups);
    guest.once("destroyed", () => popupControls.delete(guest.id));
    let popupOrigin = "";
    guest.on("did-navigate", (_event, url) => {
      let origin = "";
      try {
        origin = new URL(url).origin;
      } catch {}
      if (origin !== popupOrigin) {
        popups.reset();
        popupOrigin = origin;
      }
    });
    let faviconGeneration = 0;
    let faviconQueue: Promise<void> = Promise.resolve();
    guest.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) faviconGeneration++;
    });
    guest.on("page-favicon-updated", (_event, urls) => {
      const pageURL = guest.getURL(),
        generation = ++faviconGeneration;
      if (!faviconOrigin(pageURL)) return;
      const alive = () =>
        !guest.isDestroyed() &&
        guest.getURL() === pageURL &&
        generation === faviconGeneration;
      faviconQueue = faviconQueue
        .catch(() => {})
        .then(async () => {
          const dataURL = await browserFavicon(guest, urls, alive);
          const owner = guests.get(guest.id);
          if (
            !dataURL ||
            !alive() ||
            !owner ||
            !knownWorkspaces.has(owner.workspaceId) ||
            win.isDestroyed()
          )
            return;
          win.webContents.send("pagi:favicon", {
            workspaceId: owner.workspaceId,
            windowId: owner.windowId,
            pageURL,
            dataURL,
          });
        })
        .catch(() => {});
    });
    guest.on("context-menu", (event, params) => {
      event.preventDefault();
      const source = guests.get(guest.id);
      if (!source || !knownWorkspaces.has(source.workspaceId)) return;
      const { workspaceId, windowId, navigationId } = source;
      const frame = params.frame;
      const frameURL = frame?.url;
      const alive = () => {
        if (
          guest.isDestroyed() ||
          guests.get(guest.id) !== source ||
          source.navigationId !== navigationId ||
          !knownWorkspaces.has(workspaceId) ||
          (frame &&
            (frame.isDestroyed() || frame.detached || frame.url !== frameURL))
        )
          throw new Error(
            uiText(
              "The source page changed or closed. Try again on the current page.",
            ),
          );
      };
      const save = async (kind: "image" | "screenshot") => {
        try {
          alive();
          if (!folders)
            throw new Error(
              uiText("Project Files needs storage recovery before saving."),
            );
          browserSaveNotice({ workspaceId, windowId, kind, status: "saving" });
          const input = { guest, folders, workspaceId, alive };
          const result =
            kind === "image"
              ? await saveBrowserImage({ ...input, params })
              : await saveBrowserScreenshot(input);
          browserSaveNotice({
            workspaceId,
            windowId,
            kind,
            status: "saved",
            path: result.path,
          });
        } catch (error) {
          browserSaveNotice({
            workspaceId,
            windowId,
            kind,
            status: "error",
            message:
              error instanceof Error
                ? error.message
                : uiText("The file could not be saved."),
          });
        }
      };
      const items: (Electron.MenuItemConstructorOptions | Electron.MenuItem)[] =
        [];
      if (params.linkURL && allowed(params.linkURL))
        items.push({
          label: uiText("Download Linked File…"),
          click: () => {
            if (!guest.isDestroyed()) {
              downloads.allowGuest(guest.id);
              guest.downloadURL(params.linkURL);
            }
          },
        });
      if (params.mediaType === "image" && params.hasImageContents)
        items.push({
          label: uiText("Copy Image"),
          click: () => {
            try {
              alive();
              // Chromium already has the pixels, including authenticated blob
              // images. Do not fetch a URL or require a workspace folder grant.
              guest.copyImageAt(params.x, params.y);
            } catch (error) {
              if (!win.isDestroyed())
                win.webContents.send(
                  "pagi:notice",
                  uiText(
                    "The image could not be copied. Try again on the current page.",
                  ),
                );
            }
          },
        });
      if (
        params.mediaType === "image" &&
        params.hasImageContents &&
        params.srcURL
      )
        items.push({
          label: uiText("Save Image to Project"),
          click: () => void save("image"),
        });
      items.push({
        label: uiText("Save Screenshot to Project"),
        click: () => void save("screenshot"),
      });
      const extensionItems = onePassword.menu(guest, params);
      if (extensionItems.length)
        items.push({ type: "separator" }, ...extensionItems);
      Menu.buildFromTemplate(items).popup({ window: win });
    });
    guest.on("before-mouse-event", (_event, input) => {
      if (input.type === "mouseDown" || input.type === "mouseWheel")
        pageInteractionRevision++;
    });
    guest.on("before-input-event", (_event, input) => {
      if (input.type === "keyDown") pageInteractionRevision++;
    });
    guest.on("will-navigate", (event, url) => {
      if (url !== "about:blank" && !allowed(url)) event.preventDefault();
    });
    guest.on("will-redirect", (event, url) => {
      if (url !== "about:blank" && !allowed(url)) event.preventDefault();
    });
    guest.on("did-start-navigation", (_e, _url, _inPlace, isMain) => {
      const g = guests.get(guest.id);
      if (g && isMain) {
        g.navigationId = randomUUID();
        g.images = [];
      }
    });
    guest.once("destroyed", () => {
      attached.delete(guest.id);
      guests.delete(guest.id);
    });
  });
  let choosingBackground = false;
  ipcMain.handle("pagi:choose-background", async (e, projectId?: string) => {
    shellSender(e);
    if (choosingBackground) return null;
    choosingBackground = true;
    try {
      // Resolve the registered folder here. Never create or reattach a folder
      // just to set a starting directory for the image picker.
      const source = projectId ? folders?.status(projectId) : null;
      if (projectId && (!source?.path || source.issue))
        throw new Error(
          uiText(
            "Project folder unavailable. Reconnect it in Files or choose an image from your Mac.",
          ),
        );
      const result = await dialog.showOpenDialog(win, {
        ...(source?.path ? { defaultPath: source.path } : {}),
        title: uiText("Choose project background"),
        buttonLabel: uiText("Use image"),
        properties: ["openFile"],
        filters: [
          {
            name: uiText("Images"),
            extensions: ["png", "jpg", "jpeg", "webp", "gif", "avif"],
          },
        ],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      return await backgrounds.importFile(result.filePaths[0]);
    } finally {
      choosingBackground = false;
    }
  });
  ipcMain.handle("pagi:read-background", (e, assetId) => {
    shellSender(e);
    return backgrounds.read(assetId);
  });
  ipcMain.handle("pagi:load-state", (e) => {
    shellSender(e);
    const saved = workspaceSession.load();
    return agent && !saved.warning
      ? {
          ...saved,
          state: piWorkspaceState(saved.state, (ws, id) =>
            agent!.keepThreadWindow(ws, id),
          ),
        }
      : saved;
  });
  ipcMain.handle("pagi:save-state", (e, value, revision) => {
    shellSender(e);
    workspaceSession.save(value, revision);
    const nextMode = workspaceSession.load().state?.navigationMode;
    if (voiceMode === "handsFree" && nextMode !== voiceMode)
      handsFreeMedia.suspend(uiText("Hands-free mode closed."));
    voiceMode = nextMode;
    refreshAppearance();
    agent?.cancelClosedPiWindows();
    knownWorkspaces = workspaceSession.ids();
    for (const id of knownWorkspaces) {
      try {
        folders?.ensure(id);
      } catch {}
    }
  });
  ipcMain.handle("pagi:workspace", async (e, input, revision) => {
    shellSender(e);
    if (input?.action === "recovery-status") return workspaceSession.recovery();
    if (input?.action === "recover") {
      agent?.cancelAll(
        uiText(
          "Stopped for project storage recovery. Send a new request after recovery.",
        ),
      );
      const result = workspaceSession.recover(revision);
      refreshAppearance();
      knownWorkspaces = workspaceSession.ids();
      return result;
    }
    if (chatLocked)
      throw Error(
        uiText(
          "ONO couldn’t unlock your conversations. Unlock your login keychain and reopen ONO. Keep your original profile and key file.",
        ),
      );
    if (!workspaceManager)
      throw new Error(
        uiText("Project storage needs recovery before it can be changed."),
      );
    if (input?.action === "project-file-access")
      return agent!.projectFileAccess();
    if (input?.action === "pick-project-folder") {
      const result = await dialog.showOpenDialog(win, {
        title: uiText("Choose a project folder"),
        properties: ["openDirectory", "createDirectory"],
      });
      if (result.canceled) return null;
      return workspaceManager.selectProjectFolder(result.filePaths[0]);
    }
    if (input?.action === "discard-project-folder")
      return workspaceManager.selectProjectFolder();
    if (input?.action === "create-project") {
      const result = workspaceManager.createProject(input, revision);
      refreshAppearance();
      return result;
    }
    if (input?.action === "prepare-delete")
      return workspaceManager.prepareDelete(input.workspaceId, revision);
    const result = workspaceManager.apply(
      input?.change,
      input?.state,
      revision,
    );
    refreshAppearance();
    const valid = workspaceSession.ids();
    for (const [id, guest] of guests) {
      if (
        !valid.has(guest.workspaceId) ||
        (input.change.action === "move" &&
          guest.windowId === input.change.windowId)
      )
        guests.delete(id);
    }
    return result;
  });
  ipcMain.handle("pagi:metrics", (e) => {
    shellSender(e);
    return {
      processes: app
        .getAppMetrics()
        .map((m) => ({ type: m.type, memory: m.memory })),
      guests: [...guests].map(([id, g]) => {
        const wc = webContents.fromId(id)!;
        const p = (
          wc as Electron.WebContents & {
            getLastWebPreferences(): Electron.WebPreferences;
          }
        ).getLastWebPreferences();
        return {
          windowId: g.windowId,
          workspaceId: g.workspaceId,
          url: wc.getURL(),
          sandbox: p.sandbox,
          contextIsolation: p.contextIsolation,
          nodeIntegration: p.nodeIntegration,
        };
      }),
    };
  });
  ipcMain.handle("pagi:save-check", (e, report) => {
    shellSender(e);
    const raw = JSON.stringify(report);
    if (raw.length > 1_000_000) throw new Error("Check report too large");
    writeFileSync(join(runtime, "browser-check.json"), raw, { mode: 0o600 });
  });
  ipcMain.handle("pagi:boot", async (e, startBrowserCheck) => {
    shellSender(e);
    if (startBrowserCheck === true) {
      fixtures ??= startFixtures().catch((error) => {
        fixtures = undefined;
        throw error;
      });
    }
    const d = screen.getPrimaryDisplay();
    return {
      fixtureOrigin: (await fixtures)?.origin ?? "",
      escapesReady,
      kiosk: isFullscreen(),
      nativeFullscreen: win.isFullScreen(),
      platform: `${process.platform}/${process.arch}`,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      display: {
        width: d.size.width,
        height: d.size.height,
        scaleFactor: d.scaleFactor,
        refreshRate: d.displayFrequency,
      },
      battery: await battery.refresh(),
    };
  });
  ipcMain.handle("pagi:register", (e, input) => {
    shellSender(e);
    if (
      !input ||
      typeof input.windowId !== "string" ||
      typeof input.workspaceId !== "string" ||
      !Number.isInteger(input.guestId) ||
      !attached.has(input.guestId) ||
      !/^[-\w]{1,80}$/.test(input.windowId) ||
      !/^[-\w]{1,80}$/.test(input.workspaceId) ||
      !knownWorkspaces.has(input.workspaceId)
    )
      throw new Error("Invalid guest registration");
    const existing = guests.get(input.guestId);
    if (existing) {
      if (
        existing.windowId !== input.windowId ||
        existing.workspaceId !== input.workspaceId
      )
        throw new Error("Ownership mismatch");
      return;
    }
    if ([...guests.values()].some((g) => g.windowId === input.windowId))
      throw new Error("Window already registered");
    guests.set(input.guestId, {
      workspaceId: input.workspaceId,
      windowId: input.windowId,
      navigationId: randomUUID(),
      images: [],
    });
    const registeredGuest = webContents.fromId(input.guestId);
    if (registeredGuest) onePassword.register(registeredGuest);
    browserAppearance.refresh(true);
    win.webContents.send("pagi:website-styles");
  });
  ipcMain.handle("pagi:allow-popups", (event, input) => {
    shellSender(event);
    const { wc } = target(input);
    popupControls.get(wc.id)?.allow();
  });
  async function readPage(input: any) {
    const { wc, state } = target(input);
    const nav = state.navigationId;
    const result = await wc.executeJavaScript(pageExtractor);
    if (target(input).state !== state)
      throw new Error("Source ownership changed during extraction");
    if (nav !== state.navigationId)
      throw new Error("Source navigated during extraction");
    state.images = result.images
      .filter((i: any) => allowed(i.url))
      .map((i: any) => ({ ...i, id: randomUUID() }));
    return {
      ...result,
      windowId: state.windowId,
      workspaceId: state.workspaceId,
      navigationId: nav,
      images: state.images,
    };
  }
  async function readImage(input: any, signal?: AbortSignal) {
    const { wc, state } = target(input);
    if (state.navigationId !== input.navigationId)
      throw new Error("Stale source");
    const image = state.images.find((i) => i.id === input.candidateId);
    if (!image) throw new Error("Unknown source image");
    const closed = new AbortController();
    const onClosed = () => closed.abort();
    const deadline = AbortSignal.timeout(15000);
    const transport = AbortSignal.any([
      closed.signal,
      deadline,
      ...(signal ? [signal] : []),
    ]);
    let res: Response | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    wc.once("destroyed", onClosed);
    try {
      transport.throwIfAborted();
      res = await wc.session
        .fetch(image.url, {
          credentials: "include",
          redirect: "error",
          signal: transport,
        })
        .catch(() => {
          throw new Error(
            uiText(
              "Source image could not be loaded. Reopen its page or choose another image.",
            ),
          );
        });
      if (!res.ok)
        throw new Error(uiText("Source image unavailable ({0})", res.status));
      const mime = res.headers.get("content-type")?.split(";")[0] ?? "";
      if (!["image/png", "image/jpeg", "image/webp"].includes(mime))
        throw new Error("Unsupported image");
      const chunks: Uint8Array[] = [];
      let size = 0;
      reader = res.body?.getReader();
      if (!reader) throw new Error("No image bytes");
      for (;;) {
        const { done, value } = await reader.read().catch(() => {
          throw new Error(
            uiText(
              "Source image download was interrupted. Reopen its page or choose another image.",
            ),
          );
        });
        transport.throwIfAborted();
        if (done) break;
        size += value.length;
        if (size > 20 * 1024 * 1024) throw new Error("Image too large");
        chunks.push(value);
      }
      target(input);
      if (state.navigationId !== input.navigationId)
        throw new Error("Source changed");
      const bytes = Buffer.concat(chunks);
      const decoded = nativeImage.createFromBuffer(bytes);
      const sizeOfImage = decoded.getSize();
      if (
        decoded.isEmpty() ||
        sizeOfImage.width * sizeOfImage.height > 40000000
      )
        throw new Error("Invalid or oversized image");
      return {
        mime,
        bytes,
        byteLength: size,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    } catch (e) {
      if (signal?.aborted) throw new Error(uiText("Cancelled"));
      if (closed.signal.aborted)
        throw new Error(
          uiText(
            "The source browser was closed before its image was saved. Choose another article or open the sample.",
          ),
        );
      if (deadline.aborted)
        throw new Error(
          uiText(
            "Loading the source image timed out. Reopen its page or choose another image.",
          ),
        );
      throw e;
    } finally {
      wc.removeListener("destroyed", onClosed);
      if (reader) {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      } else await res?.body?.cancel().catch(() => {});
    }
  }
  ipcMain.handle("pagi:read", (e, input) => {
    shellSender(e);
    return readPage(input);
  });
  ipcMain.handle("pagi:image", async (e, input) => {
    shellSender(e);
    const v = await readImage(input);
    return { mime: v.mime, bytes: v.byteLength, sha256: v.sha256 };
  });
  let humanCanvasWindow: string | null = null;
  const canvasNavigations = new Map<string, () => void>();
  win.webContents.on("did-start-loading", () => {
    humanCanvasWindow = null;
  });
  ipcMain.handle("pagi:canvas-interaction", (e, input) => {
    shellSender(e);
    if (
      !input ||
      (input.windowId !== null &&
        !ownsWindow(input.workspaceId, input.windowId))
    )
      throw Error("Unknown Canvas window");
    humanCanvasWindow = input.windowId;
    if (humanCanvasWindow) canvasNavigations.get(humanCanvasWindow)?.();
  });
  async function navigateBrowser(
    scope: any,
    command: any,
    signal: AbortSignal,
  ) {
    const { wc, state } = target(scope);
    if (humanCanvasWindow === state.windowId)
      throw Error(
        uiText(
          "The user is interacting with this Canvas page. Return to Canvas before asking the agent to navigate it.",
        ),
      );
    if (canvasNavigations.has(state.windowId))
      throw Error(
        uiText(
          "Another agent navigation is still running in this browser window.",
        ),
      );
    if (state.navigationId !== scope.navigationId)
      throw new Error(
        uiText(
          "The page changed during this request. Send a new message to use the current page.",
        ),
      );
    if (signal.aborted) throw new Error(uiText("Cancelled"));
    if (!["navigate", "back", "forward"].includes(command.action))
      throw new Error("Unknown browser action");
    if (
      command.action === "navigate" &&
      (!websiteURL(command.url) || command.url === "about:blank")
    )
      throw new Error(uiText("Enter an HTTP or HTTPS address."));
    if (command.action === "back" && !wc.navigationHistory.canGoBack())
      throw new Error(
        uiText("There is no previous page in this browser window."),
      );
    if (command.action === "forward" && !wc.navigationHistory.canGoForward())
      throw new Error(uiText("There is no next page in this browser window."));
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        wc.removeListener("did-stop-loading", done);
        wc.removeListener("did-navigate-in-page", done);
        wc.removeListener("did-fail-load", failed);
        wc.removeListener("destroyed", destroyed);
        signal.removeEventListener("abort", cancelled);
        if (canvasNavigations.get(state.windowId) === takeover)
          canvasNavigations.delete(state.windowId);
        error ? reject(error) : resolve();
      };
      const done = () => finish();
      const destroyed = () =>
        finish(new Error(uiText("The browser window was closed.")));
      const cancelled = () => {
        finish(new Error(uiText("Cancelled")));
        if (!wc.isDestroyed()) wc.stop();
      };
      const takeover = () => {
        finish(
          new Error(
            uiText(
              "The user took control of this Canvas page. Navigation was stopped.",
            ),
          ),
        );
        if (!wc.isDestroyed()) wc.stop();
      };
      const failed = (
        _e: unknown,
        code: number,
        description: string,
        _url: string,
        main: boolean,
      ) => {
        if (main && code !== -3)
          finish(new Error(uiText("Navigation failed: {0}", description)));
      };
      const timer = setTimeout(() => {
        finish(new Error(uiText("Navigation timed out. Try again.")));
        if (!wc.isDestroyed()) wc.stop();
      }, 20000);
      wc.once("did-stop-loading", done);
      wc.once("did-navigate-in-page", done);
      wc.on("did-fail-load", failed);
      wc.once("destroyed", destroyed);
      signal.addEventListener("abort", cancelled, { once: true });
      canvasNavigations.set(state.windowId, takeover);
      try {
        if (command.action === "navigate")
          void wc.loadURL(command.url!).catch((e) => finish(e));
        else if (command.action === "back") wc.navigationHistory.goBack();
        else wc.navigationHistory.goForward();
      } catch (e) {
        finish(e as Error);
      }
    });
    if (signal.aborted) throw new Error(uiText("Cancelled"));
    return readPage(scope);
  }
  async function awaitPage(scope: any, signal: AbortSignal) {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const entry = [...guests.entries()].find(
        ([, g]) =>
          g.workspaceId === scope.workspaceId && g.windowId === scope.windowId,
      );
      const wc = entry && webContents.fromId(entry[0]);
      if (wc && !wc.isDestroyed() && !wc.isLoadingMainFrame())
        return readPage(scope);
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    throw Error(uiText("The browser page did not finish loading. Try again."));
  }
  const ownsWindow = (ws: string, id?: string) => {
    const workspace = workspaceSession
      .load()
      .state?.workspaces.find((w) => w.id === ws);
    return !!workspace && (!id || workspace.windows.some((w) => w.id === id));
  };
  const modelsChanged = () => {
    if (!win.isDestroyed()) win.webContents.send("ono:models-changed");
  };
  const refreshWebsiteStyles = () => {
    browserAppearance.refresh(true);
    if (!win.isDestroyed()) win.webContents.send("pagi:website-styles");
  };
  const styleTarget = (scope: { workspaceId: string; windowId: string }) => {
    if (!ownsWindow(scope.workspaceId, scope.windowId))
      throw Error(uiText("This website no longer belongs to the project."));
    return target(scope);
  };
  try {
    folders = new ContentFolders(
      runtime,
      process.env.ONO_CONTENT_DIR ||
        process.env.SMEIDU_ONO_CONTENT_DIR ||
        process.env.SMEIDAIOS_CONTENT_DIR ||
        process.env.PAGI_CONTENT_DIR ||
        join(app.getPath("documents"), appName),
      (id) => knownWorkspaces.has(id),
      (id) =>
        workspaceSession.load().state?.workspaces.find((w) => w.id === id)
          ?.title ?? uiText("Project"),
      (id) => !agent?.workspaceActive(id),
      (id) => {
        if (!win.isDestroyed()) win.webContents.send("pagi:folder-changed", id);
      },
    );
    for (const id of knownWorkspaces) {
      try {
        folders.ensure(id);
      } catch {}
    }
    websiteStyles = new WebsiteStyles(folders, runtime, refreshWebsiteStyles);
    const library = new AgentLibrary(runtime, {
      storage: safeStorage,
      workspaceFolder: (ws) => {
        try {
          const root = folders!.info(ws);
          return root ? folders!.grant(ws, root.token).path : null;
        } catch {
          return null;
        }
      },
      usage: () => agent?.usageEntries() ?? [],
    });
    const records =
      app.isPackaged && process.platform === "darwin"
        ? await ConversationStorage.load(runtime, safeStorage).catch(
            (error) => {
              chatLocked = true;
              throw error;
            },
          )
        : undefined;
    agent = new AgentRuntime(
      runtime,
      folders,
      (id) => knownWorkspaces.has(id),
      (e) => {
        win.webContents.send("pagi:thread", e);
        if (!["working", "waiting", "blocked"].includes(e.thread.state))
          setImmediate(() => {
            try {
              folders?.ensure(e.workspaceId);
            } catch {}
          });
      },
      piProcesses.run,
      (ws, threadId) => {
        if (win.isDestroyed()) return false;
        const windows =
          workspaceSession.load().state?.workspaces.find((w) => w.id === ws)
            ?.windows ?? [];
        const t = agent?.get(ws, threadId);
        return windows.some(
          (w) =>
            (w.kind === "thread" && w.refId === threadId) ||
            (w.kind === "web" && w.id === t?.browserWindowId) ||
            (w.kind === "artifact" && w.refId === t?.artifactId),
        );
      },
      {
        library,
        projectInstructions: (id) =>
          workspaceSession.load().state?.workspaces.find((w) => w.id === id)
            ?.instructions,
        websiteStyles: websiteStyleHost(websiteStyles, styleTarget),
        compose: bannerProcesses.compose,
        readImage,
        browser: {
          pageTargets: (scope, signal) => pageActions.observe(scope, signal),
          pageAction: (scope, action, operationId, signal) =>
            pageActions.act(scope, action, operationId, signal),
          readPage: async (scope, signal) => {
            signal.throwIfAborted();
            const page = await readPage(scope);
            signal.throwIfAborted();
            return page;
          },
          inspectPage: async (scope, signal) => {
            signal.throwIfAborted();
            const { wc, state } = target(scope);
            const nav = state.navigationId;
            const structure = await wc.executeJavaScriptInIsolatedWorld(997, [
              { code: pageStructureScript },
            ]);
            signal.throwIfAborted();
            if (target(scope).state !== state || nav !== state.navigationId)
              throw Error(
                uiText(
                  "Source navigated during inspection. Read the current page again.",
                ),
              );
            return {
              workspaceId: state.workspaceId,
              windowId: state.windowId,
              navigationId: nav,
              title: wc.getTitle(),
              url: wc.getURL(),
              images: [],
              text: structure.nodes
                .map((node: { label: string }) => node.label)
                .join("\n")
                .slice(0, 6000),
              structure,
            };
          },
          navigate: navigateBrowser,
          awaitPage,
          owns: ownsWindow,
          windowRequest: agentWindows.request,
        },
      },
      records,
    );
    agent.refreshConnectedModels(modelsChanged);
    workspaceManager = new WorkspaceManager(
      workspaceSession,
      agent,
      folders,
      () => {
        knownWorkspaces = workspaceSession.ids();
      },
    );
  } catch {
    /* Files reports recovery while the browser shell remains usable. */
  }
  ipcMain.handle("pagi:website-style", (e, input) => {
    shellSender(e);
    if (!websiteStyles || !folders)
      throw Error(uiText("Project website styles are unavailable."));
    const { wc } = styleTarget(input);
    const origin = websiteOrigin(input?.url);
    if (!origin || websiteOrigin(wc.getURL()) !== origin)
      throw Error(uiText("The website changed. Reopen its view menu."));
    const { workspaceId: ws, action } = input;
    if (action === "enable" || action === "disable")
      return websiteStyles.toggle(ws, origin, action === "enable");
    if (!["status", "reload", "reveal"].includes(action))
      throw Error("Unknown website style action.");
    const status = websiteStyles.status(ws, origin);
    if (action === "reveal") {
      const root = folders.info(ws);
      if (!root) throw Error(uiText("Connect the project folder first."));
      shell.showItemInFolder(folders.path(ws, root.token, status.path));
    }
    if (action === "reload") {
      browserAppearance.refresh(true);
      win.webContents.send("pagi:website-styles");
      if (status.error) throw Error(status.error);
    }
    return status;
  });
  let filePreviews: FilePreviews | undefined;
  app.once("will-quit", () => filePreviews?.close());
  ipcMain.handle("pagi:folder", async (e, input) => {
    shellSender(e);
    if (!folders)
      throw new Error(
        uiText("Folder registry needs recovery. Existing files are preserved."),
      );
    const { workspaceId: ws, action, token, path = "" } = input ?? {};
    if (action === "status") return folders.status(ws);
    if (action === "info") return folders.ensure(ws);
    if (action === "create") {
      const old = folders.info(ws);
      if (old) agent?.revokeSource(ws, `file:${ws}:${old.token}`);
      agent?.cancelWorkspace(ws);
      const result = folders.create(ws);
      refreshWebsiteStyles();
      return result;
    }
    if (action === "choose") {
      folders.info(ws);
      const result = await dialog.showOpenDialog(win, {
        title: uiText("Choose this project’s content folder"),
        properties: ["openDirectory", "createDirectory"],
      });
      if (result.canceled) return null;
      const old = folders.info(ws);
      if (old) agent?.revokeSource(ws, `file:${ws}:${old.token}`);
      agent?.cancelWorkspace(ws);
      const root = folders.attach(ws, result.filePaths[0]);
      refreshWebsiteStyles();
      return root;
    }
    if (action === "disconnect") {
      const old = folders.info(ws);
      if (old) agent?.revokeSource(ws, `file:${ws}:${old.token}`);
      agent?.cancelWorkspace(ws);
      folders.disconnect(ws);
      refreshWebsiteStyles();
      return null;
    }
    if (action === "preview")
      return (filePreviews ??= new FilePreviews(folders)).open(ws, token, path);
    if (action === "list") return folders.list(ws, token, path, true);
    if (action === "finder-directory") {
      const directory = folders.finderDirectory(
        ws,
        token,
        path,
        input.levelsUp,
      );
      // Ask Finder specifically, never launch the default handler for a package.
      if (process.platform === "darwin") {
        await promisify(execFile)("/usr/bin/open", [
          "-b",
          "com.apple.finder",
          directory,
        ]);
      } else {
        const error = await shell.openPath(directory);
        if (error) throw Error(error);
      }
      return true;
    }
    if (action === "move" || action === "trash") {
      const active = () => agent?.workspaceActive(ws);
      const busy = {
        error: uiText(
          "Wait for the project agent to finish before changing files.",
        ),
      };
      if (active()) return busy;
      let history;
      if (action === "trash") {
        const source = folders.checkedEntry(ws, token, path, input.identity);
        const { response } = await dialog.showMessageBox(win, {
          type: "warning",
          message: uiText("Move “{0}” to the Trash?", basename(source)),
          detail: source,
          buttons: [uiText("Cancel"), uiText("Move to Trash")],
          cancelId: 0,
          defaultId: 0,
          noLink: true,
        });
        if (response !== 1) return { canceled: true };
        if (active()) return busy;
        const confirmed = folders.checkedEntry(ws, token, path, input.identity);
        if (confirmed !== source)
          throw Error("Folder changed during confirmation");
        await shell.trashItem(confirmed);
        history = folders.relocateRevisions(ws, path);
      } else {
        const result = folders.move(
          ws,
          token,
          path,
          input.identity,
          input.destination,
        );
        if (result.conflict)
          return {
            error: uiText("A file or folder with that name already exists."),
          };
        history = result.history;
      }
      refreshWebsiteStyles();
      return { changed: true, history };
    }
    if (action === "mkdir") {
      if (typeof path !== "string" || path.length > 1024)
        throw Error("Invalid folder name");
      return folders.mkdir(ws, token, path);
    }
    if (action === "reveal") {
      const p = folders.path(ws, token, path);
      shell.showItemInFolder(p);
      return true;
    }
    if (action === "read") {
      const f = folders.read(ws, token, path);
      const mime = /\.png$/i.test(path)
        ? "image/png"
        : /\.jpe?g$/i.test(path)
          ? "image/jpeg"
          : /\.webp$/i.test(path)
            ? "image/webp"
            : /\.gif$/i.test(path)
              ? "image/gif"
              : /\.avif$/i.test(path)
                ? "image/avif"
                : null;
      if (mime)
        return {
          hash: f.hash,
          image: `data:${mime};base64,${f.bytes.toString("base64")}`,
        };
      if (f.bytes.includes(0))
        throw new Error(
          uiText(
            "This binary file cannot be edited as text. Use Show in Finder to open it in another app.",
          ),
        );
      if (f.bytes.length > 1024 * 1024)
        throw new Error(uiText("Text preview is limited to 1 MiB"));
      return {
        hash: f.hash,
        text: new TextDecoder("utf-8", { fatal: true }).decode(f.bytes),
      };
    }
    if (action === "write") {
      if (
        typeof input.text !== "string" ||
        Buffer.byteLength(input.text) > 1024 * 1024
      )
        throw new Error(uiText("Text writes are limited to 1 MiB"));
      const result = folders.write(
        ws,
        token,
        path,
        Buffer.from(input.text),
        input.expected ?? null,
      );
      if (path.startsWith("e-ink/")) refreshWebsiteStyles();
      return result;
    }
    if (action === "revisions") return folders.revisions(ws, token, path);
    if (action === "restore") {
      const result = folders.restore(
        ws,
        token,
        path,
        input.revision,
        input.expected,
      );
      if (path.startsWith("e-ink/")) refreshWebsiteStyles();
      return result;
    }
    throw new Error("Unknown folder operation");
  });
  ipcMain.handle("pagi:intelligence", async (e, input) => {
    shellSender(e);
    if (chatLocked)
      throw Error(
        uiText(
          "ONO couldn’t unlock your conversations. Unlock your login keychain and reopen ONO. Keep your original profile and key file.",
        ),
      );
    if (!agent) throw new Error("Intelligence storage needs recovery");
    const { action, workspaceId: ws } = input ?? {};
    if (action === "library") return agent.libraryHandle(ws, input.payload);
    if (action === "coding")
      return agent.codingAction(
        ws,
        input.threadId,
        input.payload?.action,
        input.payload,
      );
    if (action === "image-settings")
      return input.payload
        ? agent.images.configure(input.payload)
        : agent.images.status();
    if (action === "image-models") return agent.images.models();
    if (action === "branch-thread")
      return agent.branchThread(ws, input.threadId, input.payload);
    if (action === "continue-thread")
      return agent.branchThread(ws, input.threadId, input.payload, true);
    if (action?.startsWith("queue-"))
      return agent.queueAction(
        ws,
        input.threadId,
        action,
        input.payload,
        input.text,
      );
    if (action === "attachments-pick") {
      if (!knownWorkspaces.has(ws)) throw Error(uiText("Unknown project"));
      const choice = await dialog.showOpenDialog(win, {
        title: uiText("Attach files or images"),
        properties: ["openFile", "multiSelections"],
      });
      if (choice.canceled) return [];
      if (choice.filePaths.length > 5)
        throw Error(uiText("Attach up to five files or images"));
      const result = [];
      for (const path of choice.filePaths) {
        const st = lstatSync(path);
        if (!st.isFile() || st.size > 20 * 1024 * 1024)
          throw Error(uiText("Choose files up to 20 MB"));
        result.push(
          await agent.attachments.add(
            ws,
            basename(path),
            "",
            readFileSync(path),
          ),
        );
      }
      return result;
    }
    if (action === "attachments-drop") {
      const files = input.payload?.files;
      if (!Array.isArray(files) || files.length > 5)
        throw Error(uiText("Attach up to five files or images"));
      const result = [];
      for (const f of files) {
        if (
          !f ||
          typeof f.data !== "string" ||
          f.data.length > 28_000_000 ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(f.data)
        )
          throw Error("Invalid attachment");
        result.push(
          await agent.attachments.add(
            ws,
            f.name,
            String(f.mime ?? ""),
            Buffer.from(f.data, "base64"),
          ),
        );
      }
      return result;
    }
    if (action === "result-preview")
      return agent.resultPreview(ws, input.payload?.path);
    if (action === "result-open" || action === "result-reveal") {
      const root = folders!.info(ws);
      if (!root) throw Error(uiText("Reconnect the project folder"));
      const path = folders!.path(ws, root.token, input.payload?.path);
      if (action === "result-reveal") shell.showItemInFolder(path);
      else {
        const error = await shell.openPath(path);
        if (error) throw Error(error);
      }
      return true;
    }
    if (action === "settings") return agent.refreshChatGPTModels();
    if (
      action === "chatgpt-models-refresh" ||
      action === "api-models-refresh" ||
      action === "lmstudio-connect" ||
      action === "lmstudio-refresh" ||
      action === "save-key"
    ) {
      if (action === "save-key") {
        agent.saveKey(
          input.key,
          input.sessionOnly === true,
          input.provider,
          input.payload?.endpoint,
        );
        // Only the interactive connection flow opts into immediate discovery.
        if (input.payload?.refresh !== true) {
          modelsChanged();
          return agent.settings();
        }
      }
      const result = await (action === "chatgpt-models-refresh"
        ? agent.refreshChatGPTModels(true)
        : action === "lmstudio-connect"
          ? agent.connectLocal(input.payload)
          : action === "lmstudio-refresh"
            ? agent.refreshLocal()
            : agent.refreshApiModels(input.provider ?? "openai"));
      modelsChanged();
      return result;
    }
    if (action === "permissions") return agent.permissions(ws);
    if (action === "recover-permissions") {
      const result = agent.recoverPermissions(ws, input.permissionRevision);
      for (const workspaceId of knownWorkspaces)
        win.webContents.send("pagi:permissions", {
          workspaceId,
          status: agent.permissions(workspaceId),
        });
      return result;
    }
    if (action === "set-permissions") {
      const status = agent.setPermissions(
        ws,
        input.permissions,
        input.permissionRevision,
      );
      win.webContents.send("pagi:permissions", { workspaceId: ws, status });
      return status;
    }
    if (action === "create-thread")
      return agent.createThread(ws, input.browserWindowId);
    if (action === "workspace-agent") return agent.workspaceAgent(ws);
    if (action === "canvas-branch")
      return agent.canvasBranch(ws, input.threadId, input.payload);
    if (action === "configure-thread")
      return agent.configureThread(ws, input.threadId, input.plan);
    if (action === "resume-pi") return agent.resumePi(ws, input.threadId);
    if (action === "confirm-close-pi") {
      const t = agent.get(ws, input.threadId);
      if (!["working", "blocked", "waiting"].includes(t.state)) return true;
      const { response } = await dialog.showMessageBox(win, {
        type: "warning",
        message: uiText("Closing this window stops its task."),
        detail: uiText(
          "Keep the agent window open to let the task finish. Saved work will remain available if you stop it.",
        ),
        buttons: [uiText("Keep window open"), uiText("Stop task and close")],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return response === 1;
    }
    if (action === "chatgpt-login") {
      agent.startChatGPT();
      return agent.settings();
    }
    if (action === "chatgpt-cancel") {
      agent.chatgpt.cancel();
      return agent.settings();
    }
    if (action === "chatgpt-answer") {
      agent.chatgpt.answer(input.code);
      return agent.settings();
    }
    if (action === "chatgpt-logout") {
      await agent.logoutChatGPT();
      return agent.settings();
    }
    if (action === "select-thread-reasoning")
      return agent.selectThreadReasoning(ws, input.threadId, input.reasoning);
    if (action === "select-thread-model")
      return agent.selectThreadModel(
        ws,
        input.threadId,
        input.provider,
        input.model,
      );
    if (action === "select-provider")
      return agent.selectProvider(input.provider, input.model);
    if (action === "list") return agent.list(ws);
    if (action === "context")
      return agent.context(ws, input.threadId, input.runId);
    if (action === "context-preview")
      return agent.contextPreview(ws, input.threadId);
    if (action === "thread") return agent.view(ws, input.threadId);
    if (action === "start") return agent.start(input);
    if (action === "export-artifact")
      return agent.exportArtifact(ws, input.artifactId);
    if (action === "cancel-artifact") {
      for (const t of agent.list(ws))
        if (t.artifactId === input.artifactId) agent.cancel(ws, t.id);
      return;
    }
    if (action === "cancel")
      return agent.cancel(ws, input.threadId, undefined, input.runId);
    if (action === "cancel-browser")
      return agent.cancelBrowser(ws, input.browserWindowId);
    if (action === "resume")
      return agent.resume(ws, input.threadId, input.blockId, input.text);
    if (action === "artifact") {
      return agent.artifactView(ws, input.artifactId, input.revision);
    }
    if (action === "artifact-source")
      return agent.artifactSource(ws, input.artifactId);
    if (action === "restore-artifact-png")
      return agent.restoreArtifactPNG(ws, input.artifactId, input.revision);
    throw new Error("Unknown intelligence operation");
  });
  ipcMain.handle("pagi:agent-window-claim", (e, id) => {
    shellSender(e);
    return agentWindows.claim(id);
  });
  ipcMain.handle("pagi:agent-window-active", (e, id) => {
    shellSender(e);
    return agentWindows.active(id);
  });
  ipcMain.handle("pagi:agent-window-complete", (e, id, result) => {
    shellSender(e);
    agentWindows.complete(id, result);
  });
  ipcMain.handle("pagi:capture", async (e, input) => {
    shellSender(e);
    const captured = target(input);
    const navigationId = captured.state.navigationId;
    const image = await Promise.race([
      captured.wc.capturePage(undefined, {
        stayHidden: true,
        stayAwake: true,
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Preview timed out")), 4000),
      ),
    ]);
    if (
      target(input).wc !== captured.wc ||
      captured.state.navigationId !== navigationId
    )
      throw new Error("Page changed during preview");
    if (image.isEmpty()) throw new Error(uiText("Preview unavailable"));
    return image.resize({ width: 520 }).toDataURL();
  });
  ipcMain.handle("ono:browser-external", (event, input) =>
    browserExternal(event, input, {
      verify: shellSender,
      target,
      background: backgroundCheck,
      open: (url) => shell.openExternal(url),
    }),
  );
  function scheduleQuitFallback() {
    if (quitTimer || quitPrompt) return;
    // Keep the native escape available even when the shell cannot save or
    // answer IPC. Never discard an unsaved session without a user choice.
    quitTimer = setTimeout(async () => {
      quitTimer = undefined;
      quitPrompt = true;
      exitFullscreen();
      try {
        const { response } = await dialog.showMessageBox(win, {
          type: "warning",
          title: uiText("{0} is not ready to quit", appName),
          message: uiText("The project has not finished saving."),
          detail: uiText(
            "You can keep waiting or quit now. Quitting now may lose changes since the last save.",
          ),
          buttons: [uiText("Keep waiting"), uiText("Quit now")],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (response === 1) {
          agent?.cancelAll();
          allowQuit = true;
          app.quit();
        }
      } catch {
        // A native dialog may reject if its parent closes while it is open.
        // Leave the process alive on any other dialog failure; a later quit
        // request can retry without an unhandled rejection.
      } finally {
        quitPrompt = false;
      }
    }, 5000);
  }
  let confirmingDownloadQuit = false;
  let confirmingPiQuit = false;
  ipcMain.handle("ono:password-manager", async (e, action) => {
    shellSender(e);
    const destination = passwordManagerDestination(action);
    if (backgroundCheck)
      throw Error("Background checks cannot open password managers");
    if (action === "apple-app") {
      const error = await shell.openPath(destination);
      if (error)
        throw Error(uiText("Apple Passwords could not be opened on this Mac."));
    } else await shell.openExternal(destination);
  });
  ipcMain.handle("pagi:shell", async (e, action) => {
    shellSender(e);
    if (action === "save-before-quit") {
      scheduleQuitFallback();
      return true;
    }
    if (action === "request-quit") {
      app.quit();
      return true;
    }
    if (action === "quit") {
      clearQuitTimer();
      if (confirmingPiQuit) return false;
      if (agent?.hasActivePi()) {
        confirmingPiQuit = true;
        try {
          const { response } = await dialog.showMessageBox(win, {
            type: "warning",
            message: uiText("Quitting stops your agent tasks."),
            detail: uiText(
              "Keep the app open to let the tasks finish. Saved work will remain available if you quit.",
            ),
            buttons: [uiText("Keep app open"), uiText("Stop tasks and quit")],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
          });
          if (response !== 1) return false;
        } finally {
          confirmingPiQuit = false;
        }
      }
      if (confirmingDownloadQuit) return false;
      if (downloads.activeCount) {
        confirmingDownloadQuit = true;
        try {
          const { response } = await dialog.showMessageBox(win, {
            type: "question",
            title: uiText("Downloads in progress"),
            message: uiText("Quit and cancel your downloads?"),
            detail: uiText(
              "You can keep downloading, or quit and retry unfinished downloads later.",
            ),
            buttons: [
              uiText("Keep downloading"),
              uiText("Quit and cancel downloads"),
            ],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
          });
          if (response !== 1) return false;
        } finally {
          confirmingDownloadQuit = false;
        }
      }
      agent?.cancelAll();
      allowQuit = true;
      app.quit();
      return true;
    }
    if (action === "cancel-quit") {
      clearQuitTimer();
      return true;
    }
    if (action === "close-window") {
      win.close();
      return true;
    }
    if (action === "minimize") {
      win.minimize();
      return true;
    }
    if (action === "exit-kiosk") return exitFullscreen();
    if (action === "enter-kiosk") {
      // Keep the existing ONO entry point; there is only one fullscreen mode.
      enterFullscreen();
      return true;
    }
    return false;
  });
  const dev = !app.isPackaged && process.env.ELECTRON_RENDERER_URL;
  await win.loadURL(dev || shellURL);
  if (backgroundCheck && app.commandLine.hasSwitch("ono-release-check")) {
    try {
      console.log(
        "ONO_CHECK " + JSON.stringify(await checkRelease(win, shellURL)),
      );
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
    return;
  }
  if (!backgroundCheck) {
    if (savedWindow?.maximized) win.maximize();
    if (savedWindow?.fullscreen) enterFullscreen();
    win.show();
  }
  restoringWindow = false;
  win.on("close", (event) => {
    persistWindow();
    if (!allowQuit) {
      // The native red button must use the same save/unsaved-document flow
      // as Cmd+Q, while the renderer and its workspace are still available.
      event.preventDefault();
      setImmediate(() => app.quit());
    }
  });
  app.on("before-quit", (event) => {
    if (!allowQuit && win && !win.isDestroyed()) {
      event.preventDefault();
      if (quitTimer || quitPrompt) return;
      scheduleQuitFallback();
      if (!win.webContents.isDestroyed())
        win.webContents.send("pagi:action", "persist-quit");
    } else {
      clearQuitTimer();
      void fixtures?.then(
        (server) => server.close(),
        () => {},
      );
    }
  });
});
app.on("will-quit", () => {
  appUpdates?.dispose();
  agent?.dispose();
  piProcesses.dispose();
  bannerProcesses.dispose();
  globalShortcut.unregisterAll();
});
app.on("window-all-closed", () => app.quit());
