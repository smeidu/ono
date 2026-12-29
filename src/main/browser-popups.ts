import { BrowserWindow, type WebContents } from "electron";
import { websiteURL } from "../shared/persistence";
export function popupKind(details: {
  url: string;
  frameName: string;
  features: string;
  disposition: string;
  postBody?: unknown;
}) {
  if (!websiteURL(details.url)) return "deny";
  if (
    details.url === "about:blank" ||
    details.postBody ||
    details.features ||
    (details.frameName && details.frameName !== "_blank") ||
    details.disposition === "new-window" ||
    /(?:oauth|signin|sign-in|login|authorize|accounts\.google\.com)/i.test(
      details.url,
    )
  )
    return "popup";
  return "tab";
}
/** Native child windows retain Chromium opener, POST bodies and the guest session. */
export function installBrowserPopups(
  guest: WebContents,
  parent: BrowserWindow,
  callbacks: {
    tab(url: string): void;
    blocked(): void;
    created?(child: BrowserWindow): void;
    background?: boolean;
  },
) {
  const children = new Set<BrowserWindow>();
  let gesture = 0,
    allow = false;
  guest.on("before-mouse-event", (_event, input) => {
    if (input.type === "mouseDown") gesture = Date.now();
  });
  guest.on("before-input-event", (_event, input) => {
    if (input.type === "keyDown") gesture = Date.now();
  });
  guest.setWindowOpenHandler((details) => {
    const kind = popupKind(details);
    if (kind === "deny") return { action: "deny" };
    const initiated = Date.now() - gesture < 5000;
    if ((!initiated && !allow) || children.size >= 3) {
      callbacks.blocked();
      return { action: "deny" };
    }
    if (kind === "tab") {
      callbacks.tab(details.url);
      return { action: "deny" };
    }
    gesture = 0;
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        parent,
        width: 600,
        height: 760,
        minWidth: 360,
        minHeight: 400,
        show: !callbacks.background,
        ...(callbacks.background ? { focusable: false } : {}),
        autoHideMenuBar: true,
        fullscreenable: false,
        webPreferences: {
          session: guest.session,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          allowRunningInsecureContent: false,
          webviewTag: false,
          preload: "",
        },
      },
    };
  });
  guest.on("did-create-window", (child) => {
    children.add(child);
    const wc = child.webContents;
    callbacks.created?.(child);
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    const guard = (event: Electron.Event, url: string) => {
      if (!websiteURL(url)) event.preventDefault();
    };
    wc.on("will-navigate", guard);
    wc.on("will-redirect", guard);
    const title = () => {
      if (child.isDestroyed()) return;
      let host = "Sign in";
      try {
        host = new URL(wc.getURL()).host || host;
      } catch {}
      child.setTitle(`${host} — ONO`);
    };
    wc.on("page-title-updated", (event) => {
      event.preventDefault();
      title();
    });
    wc.on("did-navigate", title);
    child.once("closed", () => children.delete(child));
  });
  guest.once("destroyed", () => {
    for (const child of children) if (!child.isDestroyed()) child.destroy();
    children.clear();
  });
  return {
    allow: () => {
      allow = true;
    },
    reset: () => {
      allow = false;
      gesture = 0;
    },
  };
}
