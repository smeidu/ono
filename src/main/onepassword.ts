import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  session,
  screen,
  shell,
  type WebContents,
} from "electron";
import { ElectronChromeExtensions } from "@ono/electron-chrome-extensions";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFile, writeFile, rename, mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  OnePasswordInstallation,
  downloadOnePassword,
} from "./onepassword-installation";
import { ONEPASSWORD_EXTENSION_ID } from "./onepassword-package";
import {
  connectOnePasswordNative,
  encodeNativeMessage,
  onePasswordNativeRejection,
  ONEPASSWORD_EXTENSION_ORIGIN,
  ONEPASSWORD_NATIVE_HOST,
} from "./onepassword-native";
import { websiteURL } from "../shared/persistence";
import { onePasswordPopupBounds } from "../shared/onepassword-popup";
import type {
  OnePasswordStatus,
  OnePasswordCommand,
  OnePasswordWindowRequest,
  OnePasswordAnchor,
  OnePasswordDiagnostics,
} from "../shared/onepassword";

type Owner = { workspaceId: string; windowId: string };
type Options = {
  win: BrowserWindow;
  runtime: string;
  background: boolean;
  verify(event: Electron.IpcMainInvokeEvent): void;
  owner(id: number): Owner | undefined;
  guest(owner: Owner): WebContents | undefined;
  workspace(): string | undefined;
  ownsWorkspace(id: string): boolean;
  windowIndex(owner: Owner): number;
};
function extensionURL(url: unknown): url is string {
  if (typeof url !== "string" || url.length > 8192) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "chrome-extension:" &&
      parsed.hostname === ONEPASSWORD_EXTENSION_ID &&
      !parsed.username &&
      !parsed.password &&
      !parsed.port
    );
  } catch {
    return false;
  }
}
const webURL = websiteURL;
type Invocation = {
  type: "frame" | "service-worker";
  sender: WebContents | Electron.ServiceWorkerMain;
  frame?: Electron.WebFrameMain;
};
/** The adapter intentionally pins a tested bridge version. Its private router is
 * wrapped here to authenticate real frame/worker origins and replace native I/O. */
export class OnePasswordBrowser {
  private ses = session.fromPartition("persist:pagi-os");
  private bridge: ElectronChromeExtensions;
  private internal: any;
  private packages: OnePasswordInstallation;
  private status: OnePasswordStatus = {
    installed: false,
    enabled: false,
    loaded: false,
    busy: false,
    desktopIntegration: false,
  };
  private registered = new Map<number, WebContents>();
  private selected?: number;
  private hostUpdateDepth = 0;
  private extensionTabs = new Map<number, BrowserWindow>();
  private popup?: BrowserWindow;
  private popupMonitor?: ReturnType<typeof setTimeout>;
  private popupMonitorAbort?: AbortController;
  private lastPopupLifecycle: OnePasswordDiagnostics["lastPopupLifecycle"] =
    "never-opened";
  private lastPopupHealth: OnePasswordDiagnostics["lastPopupHealth"] =
    "never-opened";
  private popupIntent?: {
    tabId: number;
    url: string;
    owner: Owner;
    anchor?: OnePasswordAnchor;
  };
  private connections = new Map<string, AbortController>();
  private generation = 0;
  private pending = new Map<
    string,
    {
      request: OnePasswordWindowRequest;
      claimed: boolean;
      timer: ReturnType<typeof setTimeout>;
      resolve(value: string | undefined): void;
      reject(error: Error): void;
    }
  >();
  private destroyed = false;
  private workerIPC = new WeakSet<Electron.ServiceWorkerMain>();
  private apiFailures = new Map<
    string,
    OnePasswordDiagnostics["apiFailures"][number]
  >();
  private invocation = new AsyncLocalStorage<Invocation>();
  private cleanupListeners: Array<() => void> = [];
  private windowWorkspaces = new Map<number, string>();
  private browserPopups = new Map<
    number,
    { child: BrowserWindow; owner: Owner }
  >();

  constructor(private options: Options) {
    this.packages = new OnePasswordInstallation(options.runtime);
    // The upstream debug router serializes arguments/results. Password payloads
    // must never be logged even when a parent process exports DEBUG=*.
    require("debug").disable();
    this.bridge = new ElectronChromeExtensions({
      license: "GPL-3.0",
      session: this.ses,
      modulePath: join(
        dirname(require.resolve("@ono/electron-chrome-extensions")),
        "../..",
      ),
      createTab: async (details) => {
        if (this.destroyed || !this.status.enabled)
          throw Error("1Password is disabled");
        const url = details.url || "about:blank";
        if (extensionURL(url)) {
          const child = await this.openExtensionTab(url);
          return [child.webContents, child];
        }
        if (!webURL(url)) throw Error("Unsupported extension destination");
        const ws = this.invocationWorkspace();
        if (!ws) throw Error("Choose a workspace first");
        const id = await this.request({
          action: "create",
          workspaceId: ws,
          url,
          active: details.active !== false,
        });
        const wc =
          id && (await this.waitForGuest({ workspaceId: ws, windowId: id }));
        if (!wc) throw Error("The new browser window did not become available");
        return [wc, options.win];
      },
      selectTab: (wc) => {
        if (this.hostUpdateDepth || this.destroyed) return;
        const child = this.extensionTabs.get(wc.id);
        if (child) {
          if (!child.isDestroyed() && !options.background) child.show();
          return;
        }
        const popup = this.browserPopups.get(wc.id)?.child;
        if (popup) {
          if (!popup.isDestroyed() && !options.background) popup.show();
          return;
        }
        const owner = options.owner(wc.id);
        if (owner) {
          const previous = this.selected;
          this.selected = wc.id;
          void this.request({ ...owner, action: "select" }).catch(() => {
            if (this.selected === wc.id) this.selected = previous;
          });
        }
      },
      removeTab: (wc) => {
        const child = this.extensionTabs.get(wc.id);
        if (child) {
          if (!child.isDestroyed()) child.destroy();
          return;
        }
        const popup = this.browserPopups.get(wc.id)?.child;
        if (popup) {
          if (!popup.isDestroyed()) popup.close();
          return;
        }
        const owner = options.owner(wc.id);
        if (owner)
          void this.request({ ...owner, action: "close" }).catch(() => {});
      },
      createWindow: async (details) => {
        const url =
          typeof details.url === "string" ? details.url : details.url?.[0];
        if (!url || !extensionURL(url))
          throw Error("1Password can open its own app window only");
        return this.openExtensionTab(url);
      },
      removeWindow: (window) => {
        if (
          window !== options.win &&
          ([...this.extensionTabs.values()].includes(window as BrowserWindow) ||
            [...this.browserPopups.values()].some(
              ({ child }) => child === window,
            ))
        ) {
          if (!window.isDestroyed()) window.close();
        }
      },
      assignTabDetails: (details, wc) => {
        const owner = options.owner(wc.id);
        if (owner) details.index = options.windowIndex(owner);
        if (owner || this.browserPopups.has(wc.id))
          details.active = details.highlighted = this.selected === wc.id;
      },
      requestPermissions: async () => false,
    });
    this.internal = this.bridge as any;
    this.hardenRouter();
    this.installNativeTransport();
    const tabs = this.internal.api.tabs;
    const handle = this.internal.ctx.router.apiHandler();
    handle("tabs.query", (event: unknown, info: any = {}) => {
      if (!info || typeof info !== "object" || Array.isArray(info))
        throw Error("Invalid tab query");
      if (!info.currentWindow && !info.lastFocusedWindow)
        return tabs.query(event, info);
      const {
        currentWindow: _current,
        lastFocusedWindow: _last,
        ...query
      } = info;
      const popup =
        this.selected === undefined
          ? undefined
          : this.browserPopups.get(this.selected)?.child;
      return tabs.query(event, {
        ...query,
        windowId: popup && !popup.isDestroyed() ? popup.id : options.win.id,
      });
    });
    handle(
      "tabs.update",
      async (event: unknown, first?: unknown, second?: unknown) => {
        const id = typeof first === "number" ? first : this.selected;
        const properties = typeof first === "object" ? first : second;
        if (
          !properties ||
          typeof properties !== "object" ||
          Array.isArray(properties)
        )
          throw Error("Invalid tab update");
        const wc =
          id === undefined
            ? undefined
            : (this.internal.ctx.store.getTabById(id) as
                WebContents | undefined);
        if (!wc || wc.isDestroyed())
          throw Error("Browser window is unavailable");
        const ownPage = this.extensionTabs.has(wc.id);
        if (
          !ownPage &&
          !this.options.owner(wc.id) &&
          !this.browserPopups.has(wc.id)
        )
          throw Error("Browser window is unavailable");
        const url = (properties as { url?: unknown }).url;
        if (url !== undefined && !(ownPage ? extensionURL(url) : webURL(url)))
          throw Error("Unsupported extension destination");
        return tabs.update(event, wc.id, properties);
      },
    );
    const originalRemoveWindow =
      this.internal.ctx.router.getHandler("windows.remove").callback;
    handle("windows.remove", (event: unknown, requestedId?: number) => {
      const source = this.invocation.getStore();
      const callerWindow =
        source?.type === "frame"
          ? this.extensionTabs.get((source.sender as WebContents).id)
          : undefined;
      const id =
        requestedId === undefined || requestedId === -2
          ? callerWindow?.id
          : requestedId;
      const child = [
        ...this.extensionTabs.values(),
        ...[...this.browserPopups.values()].map((entry) => entry.child),
      ].find((window) => !window.isDestroyed() && window.id === id);
      if (!child) throw Error("1Password can close its own windows only");
      return originalRemoveWindow(event, child.id);
    });
    const originalSetPopup = this.internal.ctx.router.getHandler(
      "browserAction.setPopup",
    ).callback;
    handle(
      "browserAction.setPopup",
      async (event: unknown, details: { tabId?: number; popup?: string }) => {
        const result = await originalSetPopup(event, details);
        const intent = this.popupIntent;
        if (
          !intent ||
          !this.popup ||
          this.popup.isDestroyed() ||
          (details?.tabId !== undefined && details.tabId !== intent.tabId)
        )
          return result;
        const nextURL = this.internal.api.browserAction.getPopupUrl(
          ONEPASSWORD_EXTENSION_ID,
          intent.tabId,
        );
        if (nextURL !== intent.url) {
          // Preserve an explicit early toolbar click while the official worker
          // replaces its manifest popup with the current onboarding/unlock action.
          // This never creates a popup without a still-open user request.
          this.closeAction();
          if (this.selected === intent.tabId)
            void this.openAction(intent.owner, intent.anchor).catch(() => {});
        }
        return result;
      },
    );
    // Use ONO's constrained popup, including explicit hidden-test presentation.
    this.internal.ctx.router.apiHandler()("browserAction.openPopup", async () =>
      this.openAction(),
    );
    this.internal.api.browserAction.openPopup = async () => this.openAction();
    ipcMain.handle("ono:onepassword", async (event, command) => {
      options.verify(event);
      return this.command(command);
    });
    ipcMain.handle("ono:onepassword-window-claim", (event, id) => {
      options.verify(event);
      const pending = this.pending.get(id);
      if (
        !pending ||
        pending.claimed ||
        !options.ownsWorkspace(pending.request.workspaceId)
      )
        return null;
      pending.claimed = true;
      return pending.request;
    });
    ipcMain.handle("ono:onepassword-window-complete", (event, id, result) => {
      options.verify(event);
      const pending = typeof id === "string" ? this.pending.get(id) : undefined;
      if (!pending?.claimed) return;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if (!options.ownsWorkspace(pending.request.workspaceId)) {
        pending.reject(Error("Workspace unavailable"));
        return;
      }
      if (typeof result?.error === "string") {
        pending.reject(Error("The requested browser window operation failed"));
        return;
      }
      const windowId = result?.windowId;
      if (
        typeof windowId !== "string" ||
        !windowId ||
        windowId.length > 200 ||
        (pending.request.action !== "create" &&
          windowId !== pending.request.windowId)
      ) {
        pending.reject(Error("Invalid browser window response"));
        return;
      }
      pending.resolve(windowId);
    });
    options.win.on("closed", () => this.destroy());
  }

  private authentic(event: any) {
    try {
      if (this.destroyed || !this.status.enabled) return false;
      if (event.type === "service-worker")
        return (
          event.session === this.ses &&
          !event.serviceWorker?.isDestroyed() &&
          extensionURL(event.serviceWorker?.scope) &&
          extensionURL(event.serviceWorker?.scriptURL)
        );
      return (
        event.type === "frame" &&
        !event.sender?.isDestroyed() &&
        event.sender?.session === this.ses &&
        extensionURL(event.senderFrame?.url)
      );
    } catch {
      return false;
    }
  }
  private hardenRouter() {
    const router = this.internal.ctx.router,
      original = router.onExtensionMessage.bind(router);
    router.onExtensionMessage = (
      event: any,
      extensionId: string,
      handler: string,
      ...args: any[]
    ) => {
      if (!this.authentic(event) || extensionId !== ONEPASSWORD_EXTENSION_ID)
        throw Error("Extension sender is not authorized");
      return this.invocation.run(
        {
          type: event.type,
          sender: event.type === "frame" ? event.sender : event.serviceWorker,
          frame: event.senderFrame,
        },
        () => {
          const failed = (error: unknown): never => {
            // Registered method names only; never retain arguments, results,
            // exception text, URLs, account data or extension console messages.
            let api = "unregistered-api";
            try {
              router.getHandler(handler);
              api = handler;
            } catch {}
            const key = `${event.type}:${api}`;
            const entry = this.apiFailures.get(key);
            if (entry) entry.count = Math.min(999, entry.count + 1);
            else {
              if (this.apiFailures.size >= 8)
                this.apiFailures.delete(this.apiFailures.keys().next().value!);
              this.apiFailures.set(key, { api, context: event.type, count: 1 });
            }
            throw error;
          };
          try {
            const result = original(event, extensionId, handler, ...args);
            return result && typeof result.then === "function"
              ? result.catch(failed)
              : result;
          } catch (error) {
            return failed(error);
          }
        },
      );
    };
    const listeners = (ipc: any) => {
      for (const [channel, method] of [
        ["crx-add-listener", "addListener"],
        ["crx-remove-listener", "removeListener"],
      ]) {
        ipc.removeAllListeners(channel);
        const listener = (
          event: any,
          extensionId: string,
          eventName: string,
        ) => {
          if (
            !this.authentic(event) ||
            extensionId !== ONEPASSWORD_EXTENSION_ID ||
            typeof eventName !== "string" ||
            eventName.length > 100
          )
            return;
          // The bridge broadcasts events to the top frame. Never subscribe a
          // web page using an embedded extension resource as its authority.
          if (
            event.type === "frame" &&
            event.senderFrame !== event.sender.mainFrame
          )
            return;
          router[method](
            event.type === "frame"
              ? { type: "frame", host: event.sender, extensionId }
              : { type: "service-worker", extensionId },
            extensionId,
            eventName,
          );
        };
        ipc.on(channel, listener);
        if (ipc === ipcMain)
          this.cleanupListeners.push(() => ipc.off(channel, listener));
      }
    };
    listeners(ipcMain);
    const onWorker = ({
      runningStatus,
      versionId,
    }: Electron.ServiceWorkersRunningStatusChangedEventParams) => {
      if (runningStatus !== "starting" && runningStatus !== "running") return;
      const worker = this.ses.serviceWorkers.getWorkerFromVersionID(versionId);
      if (worker && !this.workerIPC.has(worker) && extensionURL(worker.scope)) {
        this.workerIPC.add(worker);
        listeners(worker.ipc);
      }
    };
    this.ses.serviceWorkers.on("running-status-changed", onWorker);
    this.cleanupListeners.push(() =>
      this.ses.serviceWorkers.off("running-status-changed", onWorker),
    );
  }
  private nativeCaller(event: any) {
    const caller = this.invocation.getStore();
    if (
      !caller ||
      caller.sender !== event.sender ||
      caller.type !== event.type ||
      caller.sender.isDestroyed()
    )
      throw Error("Native sender is unavailable");
    return caller;
  }
  private nativeKey(caller: Invocation, id: string) {
    if (typeof id !== "string" || !/^[\w-]{1,100}$/.test(id))
      throw Error("Invalid native connection");
    return caller.type === "frame"
      ? `frame-${(caller.sender as WebContents).id}-${caller.frame?.processId}-${caller.frame?.routingId}:${id}`
      : `worker-${(caller.sender as Electron.ServiceWorkerMain).versionId}:${id}`;
  }
  private watchNativeCaller(caller: Invocation, abort: AbortController) {
    const stop = () => abort.abort();
    if (caller.type === "frame") {
      const wc = caller.sender as WebContents;
      wc.once("destroyed", stop);
      // Stop on all navigations, including subframe navigation, before another
      // document can inherit this Port's message channel.
      wc.on("did-start-navigation", stop);
      return () => {
        wc.off("destroyed", stop);
        wc.off("did-start-navigation", stop);
      };
    }
    const worker = caller.sender as Electron.ServiceWorkerMain;
    const endTask = worker.startTask().end;
    const onStatus = ({
      runningStatus,
      versionId,
    }: Electron.ServiceWorkersRunningStatusChangedEventParams) => {
      if (
        versionId === worker.versionId &&
        (runningStatus === "stopping" || runningStatus === "stopped")
      )
        stop();
    };
    this.ses.serviceWorkers.on("running-status-changed", onStatus);
    return () => {
      this.ses.serviceWorkers.off("running-status-changed", onStatus);
      try {
        endTask();
      } catch {}
    };
  }
  private installNativeTransport() {
    const handle = this.internal.ctx.router.apiHandler();
    handle(
      "runtime.connectNative",
      async (event: any, connectionId: string, host: string) => {
        const desktopHost = host === ONEPASSWORD_NATIVE_HOST;
        const caller = this.nativeCaller(event),
          sender = caller.sender;
        const key = this.nativeKey(caller, connectionId),
          channel = `crx-native-msg-${connectionId}`;
        if (this.connections.size >= 8 || this.connections.has(key))
          throw Error("Native connection limit reached");
        const abort = new AbortController();
        this.connections.set(key, abort);
        let connection:
          Awaited<ReturnType<typeof connectOnePasswordNative>> | undefined;
        let queued: unknown[] = [],
          queueBytes = 0;
        let unwatch = () => {};
        const safeSend = (name: string, ...args: unknown[]) => {
          try {
            if (sender.isDestroyed()) return;
            if (caller.type === "frame") {
              if (extensionURL(caller.frame?.url))
                caller.frame?.send(name, ...args);
            } else sender.send(name, ...args);
          } catch {
            abort.abort();
          }
        };
        const receive = (ipcEvent: any, value: unknown) => {
          if (
            !this.authentic(ipcEvent) ||
            !this.status.desktopIntegration ||
            !this.status.enabled ||
            abort.signal.aborted
          )
            return;
          if (
            caller.type === "frame"
              ? ipcEvent.sender !== sender ||
                ipcEvent.senderFrame !== caller.frame
              : ipcEvent.serviceWorker !== sender
          )
            return;
          try {
            if (connection) connection.postMessage(value);
            else {
              const encoded = encodeNativeMessage(value);
              queueBytes += encoded.byteLength;
              encoded.fill(0);
              if (queueBytes > 2 * 1024 * 1024 || queued.length >= 64)
                throw Error("Native queue limit reached");
              queued.push(value);
            }
          } catch {
            abort.abort();
          }
        };
        const cleanup = () => {
          if (!this.connections.delete(key)) return;
          if (
            !this.connections.size &&
            this.status.desktopConnection !== "unavailable"
          ) {
            this.status.desktopConnection = "waiting";
            this.publish();
          }
          sender.ipc.off(channel, receive);
          unwatch();
          queued = [];
          queueBytes = 0;
          abort.signal.removeEventListener("abort", cleanup);
          connection?.disconnect();
          safeSend(`${channel}-disconnect`);
          if (!abort.signal.aborted) abort.abort();
        };
        abort.signal.addEventListener("abort", cleanup, { once: true });
        // A Port may post immediately, while manifest/signature checks await I/O.
        // Install the authenticated listener before starting that asynchronous work.
        sender.ipc.on(channel, receive);
        try {
          unwatch = this.watchNativeCaller(caller, abort);
          if (
            desktopHost &&
            this.status.desktopIntegration &&
            !this.status.desktopIssue
          ) {
            this.status.desktopConnection = "connecting";
            this.publish();
          }
          connection = await connectOnePasswordNative({
            enabled: this.status.enabled && this.status.desktopIntegration,
            backgroundCheck: this.options.background,
            origin: ONEPASSWORD_EXTENSION_ORIGIN,
            host,
            signal: abort.signal,
            onMessage: (value) => {
              const issue = onePasswordNativeRejection(value);
              if (
                desktopHost &&
                !abort.signal.aborted &&
                (issue || !this.status.desktopIssue)
              ) {
                // A rejection is a response too, but must never look connected.
                // Keep it through the extension's subsequent disconnect/fallback
                // until an explicit reload or retry starts a new attempt.
                const next = issue ? "unavailable" : "available";
                if (
                  this.status.desktopIssue !== issue ||
                  this.status.desktopConnection !== next
                ) {
                  if (issue) this.status.desktopIssue = issue;
                  this.status.desktopConnection = next;
                  this.publish();
                }
              }
              safeSend(channel, value);
            },
            onDisconnect: () => {
              if (desktopHost && !abort.signal.aborted)
                this.nativeUnavailable();
              cleanup();
            },
          });
          if (abort.signal.aborted) {
            connection.disconnect();
            return;
          }
          for (const value of queued) connection.postMessage(value);
          queued = [];
          queueBytes = 0;
        } catch {
          if (desktopHost && !abort.signal.aborted) this.nativeUnavailable();
          cleanup();
        }
      },
      { permission: "nativeMessaging" },
    );
    handle(
      "runtime.disconnectNative",
      (event: any, connectionId: string) => {
        this.connections
          .get(this.nativeKey(this.nativeCaller(event), connectionId))
          ?.abort();
      },
      { permission: "nativeMessaging" },
    );
    handle(
      "runtime.sendNativeMessage",
      async (event: any, host: string, message: unknown) => {
        const caller = this.nativeCaller(event),
          abort = new AbortController();
        const id = `once:${randomUUID()}`;
        if (this.connections.size >= 8)
          throw Error("Native connection limit reached");
        this.connections.set(id, abort);
        return new Promise((resolve, reject) => {
          let done = false,
            unwatch = () => {};
          const timer = setTimeout(
            () => finish(Error("1Password native response timed out")),
            30_000,
          );
          const stopped = () =>
            finish(Error("1Password native connection ended"));
          const finish = (error?: Error, result?: unknown) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            unwatch();
            this.connections.delete(id);
            abort.signal.removeEventListener("abort", stopped);
            abort.abort();
            error ? reject(error) : resolve(result);
          };
          abort.signal.addEventListener("abort", stopped, { once: true });
          try {
            unwatch = this.watchNativeCaller(caller, abort);
          } catch {
            finish(Error("Native sender is unavailable"));
            return;
          }
          void connectOnePasswordNative({
            enabled: this.status.enabled && this.status.desktopIntegration,
            backgroundCheck: this.options.background,
            origin: ONEPASSWORD_EXTENSION_ORIGIN,
            host,
            signal: abort.signal,
            onMessage: (value) => finish(undefined, value),
            onDisconnect: stopped,
          })
            .then((connection) => {
              if (done) connection.disconnect();
              else connection.postMessage(message);
            })
            .catch(() =>
              finish(Error("1Password Mac app connection is unavailable")),
            );
        });
      },
      { permission: "nativeMessaging" },
    );
  }
  private nativeUnavailable() {
    if (
      !this.status.desktopIntegration ||
      !this.status.enabled ||
      this.destroyed
    )
      return;
    // A transport outcome only; never infer account/lock state or echo payloads.
    this.status.desktopConnection = "unavailable";
    this.publish();
  }
  private publish() {
    const status = { ...this.status, lastPopupHealth: this.lastPopupHealth };
    if (
      !this.destroyed &&
      !this.options.win.isDestroyed() &&
      !this.options.win.webContents.isDestroyed()
    )
      this.options.win.webContents.send("ono:onepassword-status", status);
    return status;
  }
  private diagnostics(): OnePasswordDiagnostics {
    let workerRunning: boolean | null = null;
    try {
      workerRunning = Object.values(
        this.ses.serviceWorkers.getAllRunning(),
      ).some((info) => extensionURL(info.scriptUrl));
    } catch {}
    return {
      format: 1,
      ono: app.getVersion(),
      electron: process.versions.electron || "unknown",
      chromium: process.versions.chrome || "unknown",
      extension: this.status.version ?? null,
      enabled: this.status.enabled,
      loaded: this.status.loaded,
      popup: this.status.popup ?? "closed",
      lastPopupLifecycle: this.lastPopupLifecycle,
      lastPopupHealth: this.lastPopupHealth,
      workerRunning,
      desktopIntegration: this.status.desktopIntegration,
      desktopConnection: this.status.desktopIntegration
        ? this.status.desktopConnection
        : "off",
      apiFailures: [...this.apiFailures.values()].map((entry) => ({
        ...entry,
      })),
    };
  }
  async start() {
    if (this.destroyed || this.status.busy) return this.publish();
    this.status.busy = true;
    const generation = this.generation;
    try {
      try {
        const path = join(this.options.runtime, "onepassword-desktop.json");
        if ((await stat(path)).size <= 1000)
          this.status.desktopIntegration =
            JSON.parse(await readFile(path, "utf8")).enabled === true;
      } catch {
        /* Separate opt-in; absent/invalid means off. */
      }
      const state = await this.packages.readState();
      if (this.destroyed || generation !== this.generation)
        return this.publish();
      if (state)
        Object.assign(this.status, {
          installed: true,
          enabled: state.enabled,
          version: state.version,
        });
      if (state?.enabled) {
        const restored = await this.packages.restore();
        if (restored && !this.destroyed && generation === this.generation)
          await this.load(restored.directory);
      }
    } catch (error) {
      this.status.error = this.message(error);
    } finally {
      this.status.busy = false;
    }
    return this.publish();
  }
  private hostUpdate<T>(operation: () => T): T {
    this.hostUpdateDepth++;
    try {
      return operation();
    } finally {
      this.hostUpdateDepth--;
    }
  }
  private trackTab(wc: WebContents, parent: BrowserWindow) {
    // Bridge addTab announces activation for each newly mounted guest. Tracking
    // a webview is not a user request to switch workspace or selected pane.
    this.hostUpdate(() => {
      this.bridge.addTab(wc, parent);
      const selected =
        this.selected === undefined
          ? undefined
          : (this.registered.get(this.selected) ??
            this.browserPopups.get(this.selected)?.child.webContents);
      if (selected && !selected.isDestroyed()) this.bridge.selectTab(selected);
    });
  }
  private selectBrowserTab(wc: WebContents) {
    this.hostUpdate(() => this.bridge.selectTab(wc));
  }
  register(wc: WebContents) {
    if (
      this.destroyed ||
      wc.isDestroyed() ||
      this.registered.has(wc.id) ||
      !this.options.owner(wc.id)
    )
      return;
    const id = wc.id;
    this.registered.set(id, wc);
    this.trackTab(wc, this.options.win);
    wc.once("destroyed", () => {
      this.registered.delete(id);
      if (this.selected === id) {
        this.selected = undefined;
        this.closeAction();
      }
    });
  }
  /** Auth popups retain their opener/session and are available to 1Password,
   * without becoming workspace agent browser targets. */
  registerPopup(child: BrowserWindow, owner: Owner) {
    if (
      this.destroyed ||
      child.isDestroyed() ||
      !this.options.ownsWorkspace(owner.workspaceId)
    )
      return;
    const wc = child.webContents,
      id = wc.id;
    if (wc.session !== this.ses || this.browserPopups.has(id)) return;
    this.browserPopups.set(id, { child, owner });
    this.trackTab(wc, child);
    wc.on("before-input-event", (event, input) => {
      if (
        input.type !== "keyDown" ||
        !input.meta ||
        !input.shift ||
        input.control ||
        input.alt ||
        input.isAutoRepeat
      )
        return;
      const key = input.key.toLowerCase();
      if (key !== "x" && key !== "l") return;
      event.preventDefault();
      if (key === "x") {
        this.selected = id;
        this.selectBrowserTab(wc);
        void this.openAction().catch(() => {});
      } else if (this.status.enabled && this.status.loaded) {
        this.internal.ctx.router.sendEvent(
          ONEPASSWORD_EXTENSION_ID,
          "commands.onCommand",
          "lock",
        );
      }
    });
    child.on("focus", () => {
      if (this.destroyed || child.isDestroyed()) return;
      this.selected = id;
      this.selectBrowserTab(wc);
    });
    child.once("closed", () => {
      this.browserPopups.delete(id);
      if (this.selected !== id) return;
      this.closeAction();
      const opener = this.options.guest(owner);
      this.selected = opener && !opener.isDestroyed() ? opener.id : undefined;
      if (opener && !opener.isDestroyed()) this.selectBrowserTab(opener);
    });
  }
  private async load(directory: string) {
    if (this.destroyed || !this.status.enabled)
      throw Error("1Password is disabled");
    const generation = this.generation;
    const extension = await this.ses.extensions.loadExtension(directory, {
      allowFileAccess: false,
    });
    if (extension.id !== ONEPASSWORD_EXTENSION_ID) {
      this.ses.extensions.removeExtension(extension.id);
      throw Error("Unexpected extension identity");
    }
    if (
      this.destroyed ||
      generation !== this.generation ||
      !this.status.enabled
    ) {
      this.ses.extensions.removeExtension(extension.id);
      throw Error("1Password was stopped");
    }
    this.status.loaded = true;
  }
  private closeAction() {
    clearTimeout(this.popupMonitor);
    this.popupMonitor = undefined;
    this.popupMonitorAbort?.abort();
    this.popupMonitorAbort = undefined;
    delete this.status.popup;
    const popup = this.popup;
    this.popup = undefined;
    this.popupIntent = undefined;
    if (popup && !popup.isDestroyed()) popup.destroy();
    if (popup) this.publish();
  }
  /** Wake the official worker before presenting UI and retain its scoped IPC
   * wrapper while the popup is open. The extension owns its runtime lifetime. */
  private async popupWorker() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const generation = this.generation;
    const failure = () =>
      Error(
        "1Password did not start. Use Restart 1Password in Settings → Password managers.",
      );
    const start = async () => {
      // Loading resolves before MV3 worker registration is ready after a reload.
      while (
        !cancelled &&
        !this.destroyed &&
        this.status.enabled &&
        generation === this.generation
      ) {
        try {
          return await this.ses.serviceWorkers.startWorkerForScope(
            ONEPASSWORD_EXTENSION_ORIGIN,
          );
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      throw failure();
    };
    try {
      const worker = await Promise.race([
        start(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(failure()), 8000);
        }),
      ]);
      if (this.destroyed || !this.status.enabled || worker.isDestroyed())
        throw Error("1Password was stopped");
      let retained: Electron.ServiceWorkerMain | undefined = worker;
      return () => {
        if (retained) retained = undefined;
      };
    } finally {
      cancelled = true;
      clearTimeout(timer);
    }
  }
  private watchPopup(child: BrowserWindow) {
    this.popupMonitorAbort?.abort();
    const contents = child.webContents;
    const abort = new AbortController();
    this.popupMonitorAbort = abort;
    let unhealthySince: number | undefined = Date.now();
    let probe: { generation: number; promise: Promise<boolean> } | undefined;
    let probeGeneration = 0;
    let navigationPending = false;
    const navigate = (
      _event: Electron.Event,
      _url: string,
      inPlace: boolean,
      mainFrame: boolean,
    ) => {
      if (abort.signal.aborted || !mainFrame || inPlace) return;
      // A provisional navigation has not discarded the old document yet.
      // Invalidate its health result, but retain its outstanding native probe
      // and pause new probes until commit or cancellation.
      navigationPending = true;
      probeGeneration++;
      unhealthySince = Date.now();
    };
    const commit = () => {
      if (abort.signal.aborted) return;
      navigationPending = false;
      probeGeneration++;
      // did-navigate is a main-frame document commit. Only now can a new
      // context be probed independently of an unresolved old-context call.
      probe = undefined;
      unhealthySince = Date.now();
    };
    const resume = () => {
      if (abort.signal.aborted || !navigationPending) return;
      // An older cancelled request may report ERR_ABORTED while a newer
      // provisional navigation is still loading. Do not resume that old page.
      try {
        if (!contents.isLoadingMainFrame()) navigationPending = false;
      } catch {}
      // A cancellation never clears an unresolved probe for the live document.
    };
    const cancel = (
      _event: Electron.Event,
      code: number,
      _description: string,
      _url: string,
      mainFrame: boolean,
    ) => {
      if (mainFrame && code === -3) resume();
    };
    contents.on("did-start-navigation", navigate);
    contents.on("did-navigate", commit);
    contents.on("did-fail-provisional-load", cancel);
    contents.on("did-fail-load", cancel);
    contents.on("did-stop-loading", resume);
    abort.signal.addEventListener(
      "abort",
      () => {
        contents.off("did-start-navigation", navigate);
        contents.off("did-navigate", commit);
        contents.off("did-fail-provisional-load", cancel);
        contents.off("did-fail-load", cancel);
        contents.off("did-stop-loading", resume);
        probe = undefined;
        probeGeneration++;
      },
      { once: true },
    );
    const schedule = (delay: number) => {
      if (!abort.signal.aborted)
        this.popupMonitor = setTimeout(
          () => void check().catch(() => {}),
          delay,
        );
    };
    const check = async () => {
      if (abort.signal.aborted || this.popup !== child || child.isDestroyed())
        return;
      // Boolean UI health only. Never read text, input values or vault contents.
      let queryTimer: ReturnType<typeof setTimeout> | undefined;
      let cancelQuery: (() => void) | undefined;
      const failed = () =>
        this.lastPopupLifecycle === "load-failed" ||
        this.lastPopupLifecycle === "renderer-gone";
      const requestedProbe = probeGeneration;
      if (navigationPending) {
        if (
          unhealthySince !== undefined &&
          Date.now() - unhealthySince >= 15000 &&
          this.status.popup !== "unresponsive"
        ) {
          this.status.popup = "unresponsive";
          this.lastPopupHealth = "unresponsive";
          this.publish();
        }
        schedule(500);
        return;
      }
      if (!failed() && !probe) {
        const pending = Promise.resolve()
          .then(() =>
            contents.executeJavaScript(
              `Boolean([...document.querySelectorAll('button,input,select,textarea,a[href],[role="button"]')].some(el => !el.disabled && !el.closest('[hidden],[aria-hidden="true"]') && el.getClientRects().length))`,
            ),
          )
          .catch(() => false);
        const nextProbe = { generation: requestedProbe, promise: pending };
        probe = nextProbe;
        void pending.then(() => {
          if (probe === nextProbe) probe = undefined;
        });
      }
      const checking = probe;
      const interactive =
        !failed() &&
        (await Promise.race([
          checking!.promise,
          new Promise<boolean>((resolve) => {
            cancelQuery = () => resolve(false);
            abort.signal.addEventListener("abort", cancelQuery, {
              once: true,
            });
            queryTimer = setTimeout(cancelQuery, 1000);
          }),
        ]).finally(() => {
          clearTimeout(queryTimer);
          if (cancelQuery)
            abort.signal.removeEventListener("abort", cancelQuery);
        }));
      if (abort.signal.aborted || this.popup !== child || child.isDestroyed())
        return;
      if (requestedProbe !== probeGeneration || navigationPending) {
        schedule(500);
        return;
      }
      let next = this.status.popup;
      if (interactive && checking?.generation === requestedProbe && !failed()) {
        unhealthySince = undefined;
        next = "ready";
      } else {
        unhealthySince ??= Date.now();
        if (failed() || Date.now() - unhealthySince >= 15000)
          next = "unresponsive";
      }
      if (next !== this.status.popup) {
        this.status.popup = next;
        if (next) this.lastPopupHealth = next;
        this.publish();
      }
      // A slow recovery or a later stall must update the same open popup too.
      // A timeout never starts a second underlying evaluation in a hung context.
      // Dismissal cancels polling and any pending query's timeout/listeners.
      schedule(1000);
    };
    schedule(500);
  }
  private unload() {
    this.generation++;
    for (const abort of [...this.connections.values()]) abort.abort();
    this.connections.clear();
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(Error("1Password was stopped"));
    }
    this.pending.clear();
    this.closeAction();
    for (const child of this.extensionTabs.values())
      if (!child.isDestroyed()) child.destroy();
    this.extensionTabs.clear();
    this.windowWorkspaces.clear();
    this.ses.extensions.removeExtension(ONEPASSWORD_EXTENSION_ID);
    this.status.loaded = false;
    this.status.desktopConnection = "waiting";
    delete this.status.desktopIssue;
  }
  private message(error: unknown) {
    return error instanceof Error
      ? error.message.slice(0, 400)
      : "1Password is unavailable. Try again.";
  }
  private request(input: Omit<OnePasswordWindowRequest, "requestId">) {
    if (
      this.destroyed ||
      this.options.win.isDestroyed() ||
      !this.status.enabled ||
      !this.options.ownsWorkspace(input.workspaceId)
    )
      return Promise.reject(Error("Workspace unavailable"));
    if (input.action === "create" && !webURL(input.url))
      return Promise.reject(Error("Unsupported extension destination"));
    if (this.pending.size >= 10)
      return Promise.reject(Error("Too many extension window requests"));
    return new Promise<string | undefined>((resolve, reject) => {
      const request = { ...input, requestId: randomUUID() };
      const timer = setTimeout(() => {
        this.pending.delete(request.requestId);
        reject(Error("Browser window request timed out"));
      }, 15_000);
      this.pending.set(request.requestId, {
        request,
        claimed: false,
        timer,
        resolve,
        reject,
      });
      try {
        this.options.win.webContents.send("ono:onepassword-window", request);
      } catch {
        clearTimeout(timer);
        this.pending.delete(request.requestId);
        reject(Error("Browser window is unavailable"));
      }
    });
  }
  private async waitForGuest(owner: Owner) {
    const generation = this.generation;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (
        this.destroyed ||
        generation !== this.generation ||
        !this.status.enabled ||
        !this.options.ownsWorkspace(owner.workspaceId)
      )
        return;
      const wc = this.options.guest(owner);
      if (wc && !wc.isDestroyed() && this.registered.has(wc.id)) return wc;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  private owner(id: number) {
    return this.options.owner(id) ?? this.browserPopups.get(id)?.owner;
  }
  private invocationWorkspace() {
    const context = this.invocation.getStore();
    const id =
      context?.type === "frame"
        ? (context.sender as WebContents).id
        : undefined;
    return (
      (id === undefined
        ? undefined
        : (this.windowWorkspaces.get(id) ?? this.owner(id)?.workspaceId)) ??
      (this.selected === undefined
        ? undefined
        : this.owner(this.selected)?.workspaceId) ??
      this.options.workspace()
    );
  }
  private secureWindow(child: BrowserWindow, workspaceId: string) {
    const wc = child.webContents,
      id = wc.id;
    this.windowWorkspaces.set(id, workspaceId);
    child.once("closed", () => this.windowWorkspaces.delete(id));
    const open = (url: string) => {
      if (
        this.destroyed ||
        !this.status.enabled ||
        !this.options.ownsWorkspace(workspaceId)
      )
        return;
      if (extensionURL(url))
        void this.openExtensionTab(url, workspaceId).catch(() => {});
      else if (webURL(url))
        void this.request({
          action: "create",
          workspaceId,
          url,
          active: true,
        }).catch(() => {});
    };
    wc.setWindowOpenHandler(({ url }) => {
      open(url);
      return { action: "deny" };
    });
    const navigate = (event: Electron.Event, url: string) => {
      if (!extensionURL(url)) {
        event.preventDefault();
        open(url);
      }
    };
    wc.on("will-navigate", navigate);
    wc.on("will-redirect", navigate);
  }
  private async openExtensionTab(
    url: string,
    workspaceId = this.invocationWorkspace(),
  ) {
    if (
      this.destroyed ||
      !this.status.enabled ||
      !extensionURL(url) ||
      !workspaceId ||
      !this.options.ownsWorkspace(workspaceId)
    )
      throw Error("Extension window unavailable");
    const existing = [...this.extensionTabs.values()].find(
      (w) =>
        !w.isDestroyed() &&
        this.windowWorkspaces.get(w.webContents.id) === workspaceId &&
        w.webContents.getURL() === url,
    );
    if (existing) {
      if (!this.options.background) existing.show();
      return existing;
    }
    if (this.extensionTabs.size >= 4)
      throw Error("Extension window limit reached");
    const generation = this.generation;
    const child = new BrowserWindow({
      parent: this.options.win,
      title: "1Password — ONO",
      width: 900,
      height: 720,
      show: false,
      fullscreenable: false,
      ...(this.options.background ? { focusable: false } : {}),
      webPreferences: {
        session: this.ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        backgroundThrottling: false,
      },
    });
    const id = child.webContents.id;
    this.extensionTabs.set(id, child);
    this.secureWindow(child, workspaceId);
    this.trackTab(child.webContents, child);
    child.once("closed", () => this.extensionTabs.delete(id));
    try {
      await child.loadURL(url);
      if (
        this.destroyed ||
        child.isDestroyed() ||
        generation !== this.generation ||
        !this.options.ownsWorkspace(workspaceId)
      )
        throw Error("Extension window was closed");
      if (!this.options.background) child.show();
      return child;
    } catch (error) {
      if (!child.isDestroyed()) child.destroy();
      throw error;
    }
  }
  private async openAction(target?: Owner, anchor?: OnePasswordAnchor) {
    if (this.destroyed || !this.status.loaded || !this.status.enabled)
      throw Error(
        "Install and enable 1Password in Settings → Password managers first",
      );
    const wc = target
      ? this.options.guest(target)
      : this.selected === undefined
        ? undefined
        : (this.registered.get(this.selected) ??
          this.browserPopups.get(this.selected)?.child.webContents);
    const owner = wc && !wc.isDestroyed() ? this.owner(wc.id) : undefined;
    if (
      !wc ||
      !owner ||
      !this.options.ownsWorkspace(owner.workspaceId) ||
      (target &&
        (target.workspaceId !== owner.workspaceId ||
          target.windowId !== owner.windowId))
    )
      throw Error("Choose a browser window first");
    this.selected = wc.id;
    this.selectBrowserTab(wc);
    if (this.popup && !this.popup.isDestroyed()) {
      this.closeAction();
      return;
    }
    const requestedGeneration = this.generation;
    const releaseWorker = await this.popupWorker();
    if (
      this.destroyed ||
      requestedGeneration !== this.generation ||
      !this.status.loaded ||
      !this.status.enabled ||
      this.selected !== wc.id ||
      wc.isDestroyed()
    ) {
      releaseWorker();
      return;
    }
    if (this.popup && !this.popup.isDestroyed()) {
      releaseWorker();
      return;
    }
    const url = this.internal.api.browserAction.getPopupUrl(
      ONEPASSWORD_EXTENSION_ID,
      wc.id,
    );
    if (!url) {
      const deadline = Date.now() + 8000;
      // setPopup("") can precede the worker's onClicked subscription during
      // startup. Keep the explicit click until the action can receive it.
      while (
        !this.internal.ctx.router.listeners
          ?.get("browserAction.onClicked")
          ?.some(
            (listener: { extensionId: string }) =>
              listener.extensionId === ONEPASSWORD_EXTENSION_ID,
          )
      ) {
        if (
          this.destroyed ||
          !this.status.enabled ||
          requestedGeneration !== this.generation ||
          this.selected !== wc.id ||
          Date.now() >= deadline
        ) {
          releaseWorker();
          throw Error(
            "1Password is still starting. Try its toolbar icon again, or use Restart 1Password in Settings → Password managers.",
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      this.internal.ctx.router.sendEvent(
        ONEPASSWORD_EXTENSION_ID,
        "browserAction.onClicked",
        this.internal.api.tabs.getTabDetails(wc),
      );
      releaseWorker();
      return;
    }
    if (!extensionURL(url)) {
      releaseWorker();
      throw Error("Unsupported 1Password popup URL");
    }
    const generation = this.generation;
    const intent = { tabId: wc.id, url, owner: { ...owner }, anchor };
    this.popupIntent = intent;
    const child = new BrowserWindow({
      parent: this.options.win,
      ...onePasswordPopupBounds(
        this.options.win.getContentBounds(),
        screen.getDisplayMatching(this.options.win.getBounds()).workArea,
        this.options.win.webContents.getZoomFactor(),
        anchor,
      ),
      title: "1Password — ONO",
      frame: false,
      resizable: false,
      skipTaskbar: true,
      show: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      ...(this.options.background ? { focusable: false } : {}),
      webPreferences: {
        session: this.ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        backgroundThrottling: false,
      },
    });
    this.popup = child;
    this.lastPopupLifecycle = "loading";
    this.status.popup = "opening";
    this.lastPopupHealth = "opening";
    this.publish();
    this.secureWindow(child, owner.workspaceId);
    const dismiss = () => {
      if (this.popup === child) this.closeAction();
    };
    child.on("blur", dismiss);
    const lifecycle = (value: OnePasswordDiagnostics["lastPopupLifecycle"]) => {
      if (this.popup !== child || child.isDestroyed()) return;
      if (this.lastPopupLifecycle === "renderer-gone" && value !== "loading")
        return;
      this.lastPopupLifecycle = value;
      if (value === "load-failed" || value === "renderer-gone") {
        this.status.popup = "unresponsive";
        this.lastPopupHealth = "unresponsive";
        this.publish();
      }
    };
    child.webContents.on("did-start-loading", () => lifecycle("loading"));
    child.webContents.on("did-finish-load", () => lifecycle("loaded"));
    child.webContents.on(
      "did-fail-load",
      (_event, code, _description, _url, mainFrame) => {
        // Chromium also reports ERR_ABORTED when a navigation replaces itself.
        if (mainFrame && code !== -3) lifecycle("load-failed");
      },
    );
    child.webContents.on("render-process-gone", () =>
      lifecycle("renderer-gone"),
    );
    child.webContents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && input.key === "Escape") {
        event.preventDefault();
        dismiss();
      }
    });
    this.options.win.on("move", dismiss);
    this.options.win.on("resize", dismiss);
    child.on("closed", () => {
      releaseWorker();
      this.options.win.off("move", dismiss);
      this.options.win.off("resize", dismiss);
      if (this.popup === child) {
        clearTimeout(this.popupMonitor);
        this.popupMonitor = undefined;
        this.popupMonitorAbort?.abort();
        this.popupMonitorAbort = undefined;
        delete this.status.popup;
        this.popup = undefined;
        if (this.popupIntent === intent) this.popupIntent = undefined;
        this.publish();
      }
    });
    try {
      await child.loadURL(url);
      if (this.popupIntent !== intent) return;
      if (
        this.destroyed ||
        child.isDestroyed() ||
        generation !== this.generation ||
        this.selected !== wc.id
      )
        throw Error("1Password popup was closed");
      if (!this.options.background) child.show();
      lifecycle("loaded");
      this.watchPopup(child);
    } catch (error) {
      const replaced = this.popupIntent !== intent;
      if (!replaced) lifecycle("load-failed");
      if (!child.isDestroyed()) child.destroy();
      if (replaced) return;
      throw error;
    }
  }
  async command(command: OnePasswordCommand) {
    if (this.destroyed) throw Error("1Password was stopped");
    if (!command || typeof command !== "object" || Array.isArray(command))
      throw Error("Invalid 1Password command");
    if (command.action === "status") return this.publish();
    if (command.action === "diagnostics")
      return { ...this.publish(), diagnostics: this.diagnostics() };
    if (command.action === "copy-diagnostics") {
      // The shell-authenticated command copies only main-generated metadata.
      // No renderer text, clipboard reads or website permissions are exposed.
      const diagnostics = this.diagnostics();
      clipboard.writeText(JSON.stringify(diagnostics, null, 2));
      return { ...this.publish(), diagnostics };
    }
    if (command.action === "focus") {
      const target = command.target,
        wc = target && this.options.guest(target);
      const owner =
        wc && !wc.isDestroyed() ? this.options.owner(wc.id) : undefined;
      if (
        !wc ||
        !owner ||
        owner.workspaceId !== target?.workspaceId ||
        owner.windowId !== target?.windowId
      )
        return this.publish();
      if (command.focused === true) {
        if (this.selected !== wc.id) this.closeAction();
        this.selected = wc.id;
        this.selectBrowserTab(wc);
      } else if (command.focused === false && this.selected === wc.id) {
        this.selected = undefined;
        this.closeAction();
      }
      return { ...this.status };
    }
    if (command.action === "help") {
      if (!this.options.background)
        await shell.openExternal(
          "https://support.1password.com/additional-browsers/",
        );
      return this.publish();
    }
    if (command.action === "open") {
      await this.openAction(command.target, command.anchor);
      return this.publish();
    }
    if (command.action === "lock") {
      if (this.status.enabled && this.status.loaded)
        this.internal.ctx.router.sendEvent(
          ONEPASSWORD_EXTENSION_ID,
          "commands.onCommand",
          "lock",
        );
      return this.publish();
    }
    if (this.status.busy)
      throw Error("Wait for the 1Password operation to finish");
    this.status.busy = true;
    this.status.error = undefined;
    this.publish();
    try {
      if (command.action === "install" || command.action === "update") {
        if (this.options.background)
          throw Error(
            "Background checks cannot download or install extensions",
          );
        const bytes = await downloadOnePassword(process.versions.chrome!);
        if (this.destroyed) throw Error("1Password was stopped");
        const previousEnabled = this.status.enabled;
        const state = await this.packages.install(
          bytes,
          async (next, previous) => {
            this.unload();
            this.status.enabled = true;
            try {
              await this.load(next.directory);
            } catch (error) {
              this.unload();
              this.status.enabled = previousEnabled;
              if (previous && previousEnabled && !this.destroyed)
                await this.load(previous);
              throw error;
            }
          },
        );
        Object.assign(this.status, {
          enabled: state.enabled,
          version: state.version,
          installed: true,
        });
        if (command.action === "update" && !previousEnabled) {
          await this.packages.setEnabled(false);
          this.status.enabled = false;
          this.unload();
        }
      } else if (command.action === "set-enabled") {
        if (typeof command.enabled !== "boolean")
          throw Error("Choose an enabled state");
        await this.packages.setEnabled(command.enabled);
        this.unload();
        this.status.enabled = command.enabled;
        if (command.enabled && !this.destroyed) {
          const restored = await this.packages.restore();
          if (restored) await this.load(restored.directory);
        }
      } else if (command.action === "restart") {
        if (!this.status.enabled) throw Error("Enable 1Password first");
        this.unload();
        const restored = await this.packages.restore();
        if (!restored)
          throw Error(
            "The installed 1Password package is unavailable. Check for updates to reinstall it.",
          );
        await this.load(restored.directory);
      } else if (command.action === "set-desktop") {
        if (typeof command.enabled !== "boolean")
          throw Error("Choose a Mac app connection state");
        const file = join(this.options.runtime, "onepassword-desktop.json"),
          temp = `${file}.${randomUUID()}.tmp`;
        await mkdir(this.options.runtime, { recursive: true });
        await writeFile(temp, JSON.stringify({ enabled: command.enabled }), {
          mode: 0o600,
          flag: "wx",
        });
        await rename(temp, file);
        this.status.desktopIntegration = command.enabled;
        this.unload();
        if (this.status.enabled && !this.destroyed) {
          const restored = await this.packages.restore();
          if (restored) await this.load(restored.directory);
        }
      } else throw Error("Unknown 1Password command");
    } catch (error) {
      this.status.error = this.message(error);
    } finally {
      this.status.busy = false;
    }
    return this.publish();
  }
  menu(
    wc: WebContents,
    params: Electron.ContextMenuParams,
  ): Electron.MenuItem[] {
    if (
      this.destroyed ||
      wc.isDestroyed() ||
      !this.status.enabled ||
      !this.status.loaded ||
      !this.owner(wc.id)
    )
      return [];
    this.selected = wc.id;
    this.selectBrowserTab(wc);
    return this.bridge.getContextMenuItems(wc, params) as Electron.MenuItem[];
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unload();
    // Best effort at shutdown; the next launch also prunes caches whose owning
    // process exited before asynchronous cleanup could complete.
    void this.packages.release().catch(() => {});
    for (const cleanup of this.cleanupListeners.splice(0)) cleanup();
    for (const channel of [
      "ono:onepassword",
      "ono:onepassword-window-claim",
      "ono:onepassword-window-complete",
    ])
      ipcMain.removeHandler(channel);
  }
}
