import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import {
  ipcMain,
  systemPreferences,
  shell,
  powerMonitor,
  app,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from "electron";
import {
  handsFreeSettings,
  type VoiceCommand,
  type MediaDeviceKind,
} from "../shared/hands-free";
import { VoiceService } from "./voice-service";

export function installHandsFree(options: {
  win: BrowserWindow;
  runtime: string;
  background: boolean;
  verify(event: IpcMainInvokeEvent): void;
  mode(): string | undefined;
  key(): string;
  configured(): boolean;
}) {
  const { win } = options;
  const path = join(options.runtime, "hands-free.json");
  let settings = handsFreeSettings(null);
  try {
    settings = handsFreeSettings(JSON.parse(readFileSync(path, "utf8")));
  } catch {}
  const devices = new Set<MediaDeviceKind>();
  const service = new VoiceService({
    key: options.key,
    emit: (event) => {
      if (!win.isDestroyed()) win.webContents.send("ono:voice", event);
    },
  });
  const status = () => ({
    settings,
    configured: options.configured(),
    microphone: systemPreferences.getMediaAccessStatus("microphone"),
    camera: systemPreferences.getMediaAccessStatus("camera"),
  });
  const suspend = (reason: string) => {
    service.end(undefined, reason);
    devices.clear();
    if (!win.isDestroyed()) win.webContents.send("ono:media-suspended", reason);
  };
  const mediaAllowed = (
    wc: Electron.WebContents | null,
    permission: string,
    types: string[],
    mainFrame: boolean,
  ) =>
    wc === win.webContents &&
    mainFrame &&
    permission === "media" &&
    !options.background &&
    win.isFocused() &&
    options.mode() === "handsFree" &&
    types.length > 0 &&
    types.every(
      (type) =>
        (type === "audio" || type === "video") &&
        devices.has(type === "audio" ? "microphone" : "camera"),
    );
  win.webContents.session.setPermissionRequestHandler(
    (wc, permission, cb, details) =>
      cb(
        mediaAllowed(
          wc,
          permission,
          "mediaTypes" in details ? (details.mediaTypes ?? []) : [],
          details.isMainFrame,
        ),
      ),
  );
  win.webContents.session.setPermissionCheckHandler(
    (wc, permission, _origin, details) =>
      mediaAllowed(
        wc,
        permission,
        details.mediaType ? [details.mediaType] : [],
        details.isMainFrame,
      ),
  );
  ipcMain.handle("ono:voice", async (event, value: unknown) => {
    options.verify(event);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw Error("Invalid voice request");
    const input = value as VoiceCommand;
    if (input.action === "status") return status();
    if (input.action === "settings") {
      settings = handsFreeSettings(input.settings);
      writeFileSync(path + ".tmp", JSON.stringify(settings), { mode: 0o600 });
      renameSync(path + ".tmp", path);
      return status();
    }
    if (
      ["permission", "privacy", "device-off", "device-on"].includes(
        input.action,
      )
    ) {
      const device = (input as { device: MediaDeviceKind }).device;
      if (device !== "microphone" && device !== "camera")
        throw Error("Invalid device");
      if (input.action === "device-off") {
        devices.delete(device);
        if (device === "microphone") service.end();
        return status();
      }
      if (options.background || !win.isFocused())
        throw Error("Bring ONO to the foreground to enable a device.");
      if (input.action === "privacy") {
        await shell.openExternal(
          `x-apple.systempreferences:com.apple.preference.security?Privacy_${device === "camera" ? "Camera" : "Microphone"}`,
        );
        return status();
      }
      if (input.action === "permission") {
        await systemPreferences.askForMediaAccess(device);
        return status();
      }
      if (
        options.mode() !== "handsFree" ||
        systemPreferences.getMediaAccessStatus(device) !== "granted"
      )
        throw Error("Set up device access, then start it in Hands-free UI.");
      devices.add(device);
      return status();
    }
    if (input.action === "end") {
      service.end(input.sessionId);
      devices.delete("microphone");
      return;
    }
    if (input.action === "stop-speech") {
      service.stopSpeech(input.sessionId);
      return;
    }
    if (
      options.mode() !== "handsFree" ||
      options.background ||
      !win.isFocused() ||
      !devices.has("microphone")
    )
      throw Error("Start voice explicitly in the active Hands-free window.");
    switch (input.action) {
      case "start":
        return service.start(input.sessionId, settings.sessionMinutes);
      case "audio":
        return service.audio(input.sessionId, input.pcm);
      case "commit":
        return service.commit(input.sessionId, input.turnId);
      case "speak":
        return service.speak(input.sessionId, input.speechId, input.text);
      default:
        throw Error("Unknown voice operation");
    }
  });
  win.on("blur", () =>
    suspend("Voice and camera paused because ONO is in the background."),
  );
  win.webContents.on("render-process-gone", () => suspend("Capture stopped."));
  win.webContents.on(
    "did-start-navigation",
    (_event, _url, _inPlace, mainFrame) => {
      if (mainFrame) suspend("Capture stopped for reload.");
    },
  );
  powerMonitor.on("suspend", () => suspend("Capture stopped for sleep."));
  powerMonitor.on("lock-screen", () =>
    suspend("Capture stopped while the screen is locked."),
  );
  app.on("will-quit", () => service.end());
  return { suspend };
}
