import {
  app,
  ipcMain,
  session,
  shell,
  type BrowserWindow,
  type WebContents,
} from "electron";
import { DownloadManager } from "./downloads";

export function installBrowserDownloads(
  runtime: string,
  win: BrowserWindow,
  attached: Set<number>,
  assertSender: (event: Electron.IpcMainInvokeEvent) => void,
  restoredURLs: string[],
) {
  const browserSession = session.fromPartition("persist:pagi-os");
  const restored = new Set(restoredURLs);
  const awaitingInteraction = new Set<number>();
  const releasedGuests = new Set<number>();
  function allowGuest(guestId: number) {
    releasedGuests.add(guestId);
    awaitingInteraction.delete(guestId);
  }
  function watchGuest(guest: WebContents) {
    const initialNavigation = (
      details: Electron.WebContentsDidStartNavigationEventParams,
    ) => {
      if (
        !details.isMainFrame ||
        details.isSameDocument ||
        details.url === "about:blank"
      )
        return;
      guest.removeListener("did-start-navigation", initialNavigation);
      if (restored.has(details.url) && !releasedGuests.has(guest.id))
        awaitingInteraction.add(guest.id);
    };
    guest.on("did-start-navigation", initialNavigation);
    guest.on("before-mouse-event", (_event, input) => {
      if (input.type === "mouseDown") allowGuest(guest.id);
    });
    guest.on("before-input-event", (_event, input) => {
      if (
        input.type === "keyDown" &&
        !input.meta &&
        !input.control &&
        !input.alt
      )
        allowGuest(guest.id);
    });
    guest.once("destroyed", () => {
      awaitingInteraction.delete(guest.id);
      releasedGuests.delete(guest.id);
    });
  }
  // The first navigation can precede did-attach-webview in packaged apps.
  // Observe creation so even direct attachment URLs are guarded in time;
  // will-download still requires ownership in the attached set below.
  const created = (_event: Electron.Event, contents: WebContents) => {
    if (contents.getType() === "webview") watchGuest(contents);
  };
  app.on("web-contents-created", created);
  const pending = new Map<
    string,
    {
      resolve(): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const downloads = new DownloadManager(runtime, {
    directory: app.getPath("downloads"),
    open: (path) => shell.openPath(path),
    reveal: (path) => shell.showItemInFolder(path),
    publish: (snapshot) => {
      if (win.isDestroyed()) return;
      if (!win.webContents.isDestroyed())
        win.webContents.send("pagi:downloads", snapshot);
      const active = snapshot.items.filter((r) => r.active);
      const total = active.reduce((n, r) => n + r.totalBytes, 0);
      const received = active.reduce((n, r) => n + r.receivedBytes, 0);
      win.setProgressBar(
        !active.length
          ? -1
          : active.some((r) => !r.totalBytes)
            ? 2
            : Math.min(1, received / Math.max(1, total)),
      );
    },
    retry: (url) =>
      new Promise<void>((resolve, reject) => {
        if (pending.has(url)) {
          reject(Error("This download is already restarting."));
          return;
        }
        const timer = setTimeout(() => {
          pending.delete(url);
          reject(
            Error(
              "The download did not restart. Open its website and try downloading again.",
            ),
          );
        }, 15_000);
        pending.set(url, { resolve, reject, timer });
        try {
          browserSession.downloadURL(url);
        } catch (error) {
          clearTimeout(timer);
          pending.delete(url);
          reject(error);
        }
      }),
  });
  browserSession.on("will-download", (event, item, contents) => {
    const url = item.getURLChain()[0] || item.getURL();
    const retry = pending.get(url);
    // Only owned website guests or an explicitly requested retry may write files.
    if (!(contents && attached.has(contents.id)) && !retry) {
      event.preventDefault();
      return;
    }
    if (!retry && contents && awaitingInteraction.has(contents.id)) {
      try {
        downloads.holdAutomatic(item, contents.getURL());
      } catch {
        // A disappearing item must still be cancelled, never crash the shell.
      } finally {
        // Cancel before Chromium opens its Save dialog or writes a file.
        event.preventDefault();
      }
      return;
    }
    if (retry) {
      clearTimeout(retry.timer);
      pending.delete(url);
    }
    try {
      downloads.track(
        item,
        contents && !contents.isDestroyed() ? contents.getURL() : url,
      );
      retry?.resolve();
    } catch {
      event.preventDefault();
      retry?.reject(Error("The download could not be started."));
    }
  });
  ipcMain.handle("pagi:downloads", (event, input) => {
    assertSender(event);
    return downloads.command(input);
  });
  ipcMain.handle("pagi:allow-downloads", (event, guestId) => {
    assertSender(event);
    if (!Number.isInteger(guestId) || !attached.has(guestId))
      throw Error("Unknown browser view");
    allowGuest(guestId);
  });
  return {
    allowGuest,
    get activeCount() {
      return downloads.activeCount;
    },
    dispose: () => {
      app.removeListener("web-contents-created", created);
      downloads.dispose();
    },
  };
}
