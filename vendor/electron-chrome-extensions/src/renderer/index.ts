import { ipcRenderer, contextBridge, webFrame } from "electron";
import { addExtensionListener, removeExtensionListener } from "./event";

export const injectExtensionAPIs = () => {
  interface ExtensionMessageOptions {
    noop?: boolean;
    defaultResponse?: any;
    serialize?: (...args: any[]) => any[];
  }

  const invokeExtension = async function (
    extensionId: string,
    fnName: string,
    options: ExtensionMessageOptions = {},
    ...args: any[]
  ) {
    const callback =
      typeof args[args.length - 1] === "function" ? args.pop() : undefined;

    if (options.noop) {
      // Do not report successful writes for an unsupported browser capability.
      if (
        fnName === "extension.isAllowedFileSchemeAccess" ||
        fnName === "extension.isAllowedIncognitoAccess"
      ) {
        if (callback) callback(false);
        return false;
      }
      throw new Error(`${fnName} is not supported by ONO's extension bridge`);
    }

    if (options.serialize) {
      args = options.serialize(...args);
    }

    let result;

    try {
      result = await ipcRenderer.invoke(
        "crx-msg",
        extensionId,
        fnName,
        ...args,
      );
    } catch (e) {
      // Preserve Promise failures; callback compatibility remains upstream behavior.
      if (!callback) throw e;
      result = undefined;
    }

    if (callback) {
      callback(result);
    } else {
      return result;
    }
  };

  type ConnectNativeCallback = (
    connectionId: string,
    send: (message: any) => void,
  ) => void;
  const connectNative = (
    extensionId: string,
    application: string,
    receive: (message: any) => void,
    disconnect: () => void,
    callback: ConnectNativeCallback,
  ) => {
    const connectionId = (contextBridge as any).executeInMainWorld({
      func: () => crypto.randomUUID(),
    });
    invokeExtension(
      extensionId,
      "runtime.connectNative",
      {},
      connectionId,
      application,
    );
    const onMessage = (_event: Electron.IpcRendererEvent, message: any) => {
      receive(message);
    };
    ipcRenderer.on(`crx-native-msg-${connectionId}`, onMessage);
    ipcRenderer.once(`crx-native-msg-${connectionId}-disconnect`, () => {
      ipcRenderer.off(`crx-native-msg-${connectionId}`, onMessage);
      disconnect();
    });
    const send = (message: any) => {
      ipcRenderer.send(`crx-native-msg-${connectionId}`, message);
    };
    callback(connectionId, send);
  };

  const disconnectNative = (extensionId: string, connectionId: string) => {
    invokeExtension(extensionId, "runtime.disconnectNative", {}, connectionId);
  };

  const electronContext = {
    invokeExtension,
    addExtensionListener,
    removeExtensionListener,
    connectNative,
    disconnectNative,
  };

  // Function body to run in the main world.
  // IMPORTANT: This must be self-contained, no closure variable will be included!
  function mainWorldScript() {
    // Use context bridge API or closure variable when context isolation is disabled.
    const electron =
      ((globalThis as any).electron as typeof electronContext) ||
      electronContext;

    const chrome = globalThis.chrome || {};
    const browserAlias = (globalThis as any).browser;
    const extensionId = chrome.runtime?.id;

    // NOTE: This uses a synchronous IPC to get the extension manifest.
    // To avoid this, JS bindings for RendererExtensionRegistry would be
    // required.
    // OFFSCREEN_DOCUMENT contexts do not have this function defined.
    const manifest: chrome.runtime.Manifest =
      (extensionId && chrome.runtime.getManifest?.()) || ({} as any);

    const invokeExtension =
      (fnName: string, opts: ExtensionMessageOptions = {}) =>
      (...args: any[]) =>
        electron.invokeExtension(extensionId, fnName, opts, ...args);

    function imageData2base64(imageData: ImageData) {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;

      canvas.width = imageData.width;
      canvas.height = imageData.height;
      ctx.putImageData(imageData, 0, 0);

      return canvas.toDataURL();
    }

    class ExtensionEvent<T extends Function> implements chrome.events.Event<T> {
      private callbacks = new Set<T>();
      constructor(private name: string) {}

      addListener(callback: T) {
        if (this.callbacks.has(callback)) return;
        this.callbacks.add(callback);
        electron.addExtensionListener(extensionId, this.name, callback);
      }
      removeListener(callback: T) {
        if (!this.callbacks.delete(callback)) return;
        electron.removeExtensionListener(extensionId, this.name, callback);
      }

      getRules(callback: (rules: chrome.events.Rule[]) => void): void;
      getRules(
        ruleIdentifiers: string[],
        callback: (rules: chrome.events.Rule[]) => void,
      ): void;
      getRules(ruleIdentifiers: any, callback?: any) {
        throw new Error("Method not implemented.");
      }
      hasListener(callback: T): boolean {
        return this.callbacks.has(callback);
      }
      removeRules(
        ruleIdentifiers?: string[] | undefined,
        callback?: (() => void) | undefined,
      ): void;
      removeRules(callback?: (() => void) | undefined): void;
      removeRules(ruleIdentifiers?: any, callback?: any) {
        throw new Error("Method not implemented.");
      }
      addRules(
        rules: chrome.events.Rule[],
        callback?: ((rules: chrome.events.Rule[]) => void) | undefined,
      ): void {
        throw new Error("Method not implemented.");
      }
      hasListeners(): boolean {
        return this.callbacks.size > 0;
      }
    }

    // chrome.types.ChromeSetting<any>
    class ChromeSetting {
      set() {
        throw new Error(
          "Changing Chrome privacy settings is not supported by ONO",
        );
      }
      get() {
        throw new Error(
          "Reading Chrome privacy settings is not supported by ONO",
        );
      }
      clear() {
        throw new Error(
          "Changing Chrome privacy settings is not supported by ONO",
        );
      }
      onChange = {
        addListener: () => {
          throw new Error("Chrome privacy events are not supported by ONO");
        },
      };
    }

    class Event<T extends Function> implements Partial<chrome.events.Event<T>> {
      private listeners: T[] = [];

      _emit(...args: any[]) {
        this.listeners.forEach((listener) => {
          listener(...args);
        });
      }

      addListener(callback: T): void {
        this.listeners.push(callback);
      }
      removeListener(callback: T): void {
        const index = this.listeners.indexOf(callback);
        if (index > -1) {
          this.listeners.splice(index, 1);
        }
      }
    }

    // ONO has no built-in address/card/password autofill. Disabling it and
    // clearing an extension's override therefore both leave the actual false
    // state unchanged. Password extensions apply these operations when saved
    // accounts initialize, so they must complete without aborting that startup.
    class DisabledAutofillSetting {
      get(_details?: unknown, callback?: Function) {
        const details = { value: false, levelOfControl: "not_controllable" };
        if (callback) callback(details);
        else return Promise.resolve(details);
      }
      set(details: { value?: unknown }, callback?: Function) {
        if (details?.value !== false)
          throw new Error("ONO has no built-in autofill setting to enable");
        if (callback) queueMicrotask(() => callback());
        else return Promise.resolve();
      }
      clear(_details?: unknown, callback?: Function) {
        if (callback) queueMicrotask(() => callback());
        else return Promise.resolve();
      }
      onChange = new Event();
    }

    class NativePort implements chrome.runtime.Port {
      private connectionId: string = "";
      private connected = false;
      private pending: any[] = [];

      name: string = "";

      _init = (connectionId: string, send: (message: any) => void) => {
        this.connected = true;
        this.connectionId = connectionId;
        this._send = send;

        this.pending.forEach((msg) => this.postMessage(msg));
        this.pending = [];

        Object.defineProperty(this, "_init", { value: undefined });
      };

      _send(message: any) {
        this.pending.push(message);
      }

      _receive(message: any) {
        (this.onMessage as any)._emit(message);
      }

      _disconnect() {
        this.disconnect();
      }

      postMessage(message: any) {
        this._send(message);
      }
      disconnect() {
        if (this.connected) {
          electron.disconnectNative(extensionId, this.connectionId);
          (this.onDisconnect as any)._emit();
          this.connected = false;
        }
      }
      onMessage: chrome.runtime.PortMessageEvent = new Event() as any;
      onDisconnect: chrome.runtime.PortDisconnectEvent = new Event() as any;
    }

    // Preserve Chromium-owned API object identity and non-enumerable methods.
    const patchApiObject = (base: any, changes: any) => {
      const target = base || {};
      Object.defineProperties(
        target,
        Object.getOwnPropertyDescriptors(changes),
      );
      return target;
    };

    type DeepPartial<T> = {
      [P in keyof T]?: DeepPartial<T[P]>;
    };

    type APIFactoryMap = {
      [apiName in keyof typeof chrome]: {
        shouldInject?: () => boolean;
        factory: (
          base: DeepPartial<(typeof chrome)[apiName]>,
        ) => DeepPartial<(typeof chrome)[apiName]>;
      };
    };

    const browserActionFactory = (
      base: DeepPartial<typeof globalThis.chrome.browserAction>,
    ) => {
      const api = {
        ...base,

        setTitle: invokeExtension("browserAction.setTitle"),
        getTitle: invokeExtension("browserAction.getTitle"),

        setIcon: invokeExtension("browserAction.setIcon", {
          serialize: (details: chrome.action.TabIconDetails) => {
            if (details.imageData) {
              if (manifest.manifest_version === 3) {
                // TODO(mv3): might need to use offscreen document to serialize
                console.warn(
                  "action.setIcon with imageData is not yet supported by electron-chrome-extensions",
                );
                details.imageData = undefined;
              } else if (details.imageData instanceof ImageData) {
                details.imageData = imageData2base64(details.imageData) as any;
              } else {
                details.imageData = Object.entries(details.imageData).reduce(
                  (obj: any, pair: any[]) => {
                    obj[pair[0]] = imageData2base64(pair[1]);
                    return obj;
                  },
                  {},
                );
              }
            }

            return [details];
          },
        }),

        setPopup: invokeExtension("browserAction.setPopup"),
        getPopup: invokeExtension("browserAction.getPopup"),

        setBadgeText: invokeExtension("browserAction.setBadgeText"),
        getBadgeText: invokeExtension("browserAction.getBadgeText"),

        setBadgeBackgroundColor: invokeExtension(
          "browserAction.setBadgeBackgroundColor",
        ),
        getBadgeBackgroundColor: invokeExtension(
          "browserAction.getBadgeBackgroundColor",
        ),

        getUserSettings: invokeExtension("browserAction.getUserSettings"),

        enable: invokeExtension("browserAction.enable", { noop: true }),
        disable: invokeExtension("browserAction.disable", { noop: true }),

        openPopup: invokeExtension("browserAction.openPopup"),

        onClicked: new ExtensionEvent("browserAction.onClicked"),
      };

      return api;
    };

    /**
     * Factories for each additional chrome.* API.
     */
    const apiDefinitions: Partial<APIFactoryMap> = {
      action: {
        shouldInject: () =>
          manifest.manifest_version === 3 && !!manifest.action,
        factory: browserActionFactory,
      },

      browserAction: {
        shouldInject: () =>
          manifest.manifest_version === 2 && !!manifest.browser_action,
        factory: browserActionFactory,
      },

      commands: {
        factory: (base) => {
          return {
            ...base,
            getAll: invokeExtension("commands.getAll"),
            onCommand: new ExtensionEvent("commands.onCommand"),
          };
        },
      },

      contextMenus: {
        factory: (base) => {
          let menuCounter = 0;
          const menuCallbacks: {
            [key: string]: chrome.contextMenus.CreateProperties["onclick"];
          } = {};
          const menuCreate = invokeExtension("contextMenus.create");

          let hasInternalListener = false;
          const addInternalListener = () => {
            api.onClicked.addListener((info, tab) => {
              const callback = menuCallbacks[info.menuItemId];
              if (callback && tab) callback(info, tab);
            });
            hasInternalListener = true;
          };

          const api = {
            ...base,
            create: function (
              createProperties: chrome.contextMenus.CreateProperties,
              callback?: Function,
            ) {
              if (typeof createProperties.id === "undefined") {
                createProperties.id = `${++menuCounter}`;
              }
              if (createProperties.onclick) {
                if (!hasInternalListener) addInternalListener();
                menuCallbacks[createProperties.id] = createProperties.onclick;
                delete createProperties.onclick;
              }
              menuCreate(createProperties, callback);
              return createProperties.id;
            },
            update: invokeExtension("contextMenus.update"),
            remove: invokeExtension("contextMenus.remove"),
            removeAll: invokeExtension("contextMenus.removeAll"),
            onClicked: new ExtensionEvent<
              (
                info: chrome.contextMenus.OnClickData,
                tab: chrome.tabs.Tab,
              ) => void
            >("contextMenus.onClicked"),
          };

          return api;
        },
      },

      cookies: {
        factory: (base) => {
          return {
            ...base,
            get: invokeExtension("cookies.get"),
            getAll: invokeExtension("cookies.getAll"),
            set: invokeExtension("cookies.set"),
            remove: invokeExtension("cookies.remove"),
            getAllCookieStores: invokeExtension("cookies.getAllCookieStores"),
            onChanged: new ExtensionEvent("cookies.onChanged"),
          };
        },
      },

      // TODO: implement
      downloads: {
        factory: (base) => {
          return {
            ...base,
            acceptDanger: invokeExtension("downloads.acceptDanger", {
              noop: true,
            }),
            cancel: invokeExtension("downloads.cancel", { noop: true }),
            download: invokeExtension("downloads.download", { noop: true }),
            erase: invokeExtension("downloads.erase", { noop: true }),
            getFileIcon: invokeExtension("downloads.getFileIcon", {
              noop: true,
            }),
            open: invokeExtension("downloads.open", { noop: true }),
            pause: invokeExtension("downloads.pause", { noop: true }),
            removeFile: invokeExtension("downloads.removeFile", { noop: true }),
            resume: invokeExtension("downloads.resume", { noop: true }),
            search: invokeExtension("downloads.search", { noop: true }),
            setUiOptions: invokeExtension("downloads.setUiOptions", {
              noop: true,
            }),
            show: invokeExtension("downloads.show", { noop: true }),
            showDefaultFolder: invokeExtension("downloads.showDefaultFolder", {
              noop: true,
            }),
            onChanged: new ExtensionEvent("downloads.onChanged"),
            onCreated: new ExtensionEvent("downloads.onCreated"),
            onDeterminingFilename: new ExtensionEvent(
              "downloads.onDeterminingFilename",
            ),
            onErased: new ExtensionEvent("downloads.onErased"),
          };
        },
      },

      extension: {
        factory: (base) => {
          return {
            ...base,
            isAllowedFileSchemeAccess: invokeExtension(
              "extension.isAllowedFileSchemeAccess",
              {
                noop: true,
                defaultResponse: false,
              },
            ),
            isAllowedIncognitoAccess: invokeExtension(
              "extension.isAllowedIncognitoAccess",
              {
                noop: true,
                defaultResponse: false,
              },
            ),
            // TODO: Add native implementation
            getViews: () => {
              throw new Error(
                "Cross-process extension views are not supported by ONO",
              );
            },
          };
        },
      },

      i18n: {
        shouldInject: () => manifest.manifest_version === 3,
        factory: (base) => {
          // Electron configuration prevented this API from being available.
          // https://github.com/electron/electron/pull/45031
          if (base.getMessage) {
            return base;
          }

          return {
            ...base,
            getUILanguage: () => "en-US",
            getAcceptLanguages: (callback: any) => {
              const results = ["en-US"];
              if (callback) {
                queueMicrotask(() => callback(results));
              }
              return Promise.resolve(results);
            },
            getMessage: (messageName: string) => messageName,
          };
        },
      },

      notifications: {
        factory: (base) => {
          return {
            ...base,
            clear: invokeExtension("notifications.clear"),
            create: invokeExtension("notifications.create"),
            getAll: invokeExtension("notifications.getAll"),
            getPermissionLevel: invokeExtension(
              "notifications.getPermissionLevel",
            ),
            update: invokeExtension("notifications.update"),
            onClicked: new ExtensionEvent("notifications.onClicked"),
            onButtonClicked: new ExtensionEvent(
              "notifications.onButtonClicked",
            ),
            onClosed: new ExtensionEvent("notifications.onClosed"),
          };
        },
      },

      permissions: {
        factory: (base) => {
          return {
            ...base,
            contains: invokeExtension("permissions.contains"),
            getAll: invokeExtension("permissions.getAll"),
            remove: invokeExtension("permissions.remove"),
            request: invokeExtension("permissions.request"),
            onAdded: new ExtensionEvent("permissions.onAdded"),
            onRemoved: new ExtensionEvent("permissions.onRemoved"),
          };
        },
      },

      privacy: {
        factory: (base) => {
          return {
            ...base,
            network: {
              networkPredictionEnabled: new ChromeSetting(),
              webRTCIPHandlingPolicy: new ChromeSetting(),
            },
            services: {
              autofillAddressEnabled: new DisabledAutofillSetting(),
              autofillCreditCardEnabled: new DisabledAutofillSetting(),
              passwordSavingEnabled: new DisabledAutofillSetting(),
            },
            websites: {
              hyperlinkAuditingEnabled: new ChromeSetting(),
            },
          };
        },
      },

      runtime: {
        factory: (base) => {
          return patchApiObject(base, {
            // Electron owns install/update delivery. Replacing this event with
            // a bridge event that is never emitted loses extension migrations.
            onInstalled:
              base?.onInstalled || new ExtensionEvent("runtime.onInstalled"),
            connectNative: (application: string) => {
              const port = new NativePort();
              const receive = port._receive.bind(port);
              const disconnect = port._disconnect.bind(port);
              const callback: ConnectNativeCallback = (connectionId, send) => {
                port._init(connectionId, send);
              };
              electron.connectNative(
                extensionId,
                application,
                receive,
                disconnect,
                callback,
              );
              return port;
            },
            openOptionsPage: invokeExtension("runtime.openOptionsPage"),
            sendNativeMessage: invokeExtension("runtime.sendNativeMessage"),
          });
        },
      },

      storage: {
        factory: (base) => {
          const local = base && base.local;
          const sessionEvents = new ExtensionEvent<Function>(
            "storage.session.onChanged",
          );
          const session = {
            QUOTA_BYTES: 10 * 1024 * 1024,
            onChanged: sessionEvents,
            get: invokeExtension("storage.session.get"),
            set: invokeExtension("storage.session.set"),
            remove: invokeExtension("storage.session.remove"),
            clear: invokeExtension("storage.session.clear"),
            getKeys: invokeExtension("storage.session.getKeys"),
            getBytesInUse: invokeExtension("storage.session.getBytesInUse"),
            setAccessLevel: invokeExtension("storage.session.setAccessLevel"),
          };
          // Forward native local/sync events and our actual session events together.
          const sessionListeners = new Map<Function, Function>();
          const nativeChanged = base?.onChanged;
          const onChanged = {
            addListener(callback: Function) {
              if (sessionListeners.has(callback)) return;
              const wrapper = (changes: unknown) =>
                callback(changes, "session");
              sessionListeners.set(callback, wrapper);
              nativeChanged?.addListener?.(callback as any);
              sessionEvents.addListener(wrapper);
            },
            removeListener(callback: Function) {
              const wrapper = sessionListeners.get(callback);
              if (!wrapper) return;
              nativeChanged?.removeListener?.(callback as any);
              sessionEvents.removeListener(wrapper);
              sessionListeners.delete(callback);
            },
            hasListener(callback: Function) {
              return sessionListeners.has(callback);
            },
            hasListeners() {
              return sessionListeners.size > 0;
            },
          };
          return {
            ...base,
            session,
            onChanged,
            // TODO: provide a backend for browsers to opt-in to
            managed: local,
            sync: local,
          };
        },
      },

      tabs: {
        factory: (base) => {
          const api = {
            ...base,
            create: invokeExtension("tabs.create"),
            executeScript: async function (
              arg1: unknown,
              arg2: unknown,
              arg3: unknown,
            ): Promise<any> {
              // Electron's implementation of chrome.tabs.executeScript is in
              // C++, but it doesn't support implicit execution in the active
              // tab. To handle this, we need to get the active tab ID and
              // pass it into the C++ implementation ourselves.
              if (typeof arg1 === "object") {
                const [activeTab] = await api.query({
                  active: true,
                  windowId: chrome.windows.WINDOW_ID_CURRENT,
                });
                return api.executeScript(activeTab.id, arg1, arg2);
              } else {
                return (base.executeScript as typeof chrome.tabs.executeScript)(
                  arg1 as number,
                  arg2 as chrome.tabs.InjectDetails,
                  arg3 as () => {},
                );
              }
            },
            get: invokeExtension("tabs.get"),
            getCurrent: invokeExtension("tabs.getCurrent"),
            getAllInWindow: invokeExtension("tabs.getAllInWindow"),
            insertCSS: invokeExtension("tabs.insertCSS"),
            query: invokeExtension("tabs.query"),
            reload: invokeExtension("tabs.reload"),
            update: invokeExtension("tabs.update"),
            remove: invokeExtension("tabs.remove"),
            goBack: invokeExtension("tabs.goBack"),
            goForward: invokeExtension("tabs.goForward"),
            onCreated: new ExtensionEvent("tabs.onCreated"),
            onRemoved: new ExtensionEvent("tabs.onRemoved"),
            onUpdated: new ExtensionEvent("tabs.onUpdated"),
            onActivated: new ExtensionEvent("tabs.onActivated"),
            onReplaced: new ExtensionEvent("tabs.onReplaced"),
          };
          return api;
        },
      },

      topSites: {
        factory: () => {
          return {
            get: invokeExtension("topSites.get", {
              noop: true,
              defaultResponse: [],
            }),
          };
        },
      },

      webNavigation: {
        factory: (base) => {
          return {
            ...base,
            getFrame: invokeExtension("webNavigation.getFrame"),
            getAllFrames: invokeExtension("webNavigation.getAllFrames"),
            onBeforeNavigate: new ExtensionEvent(
              "webNavigation.onBeforeNavigate",
            ),
            onCommitted: new ExtensionEvent("webNavigation.onCommitted"),
            onCompleted: new ExtensionEvent("webNavigation.onCompleted"),
            onCreatedNavigationTarget: new ExtensionEvent(
              "webNavigation.onCreatedNavigationTarget",
            ),
            onDOMContentLoaded: new ExtensionEvent(
              "webNavigation.onDOMContentLoaded",
            ),
            onErrorOccurred: new ExtensionEvent(
              "webNavigation.onErrorOccurred",
            ),
            onHistoryStateUpdated: new ExtensionEvent(
              "webNavigation.onHistoryStateUpdated",
            ),
            onReferenceFragmentUpdated: new ExtensionEvent(
              "webNavigation.onReferenceFragmentUpdated",
            ),
            onTabReplaced: new ExtensionEvent("webNavigation.onTabReplaced"),
          };
        },
      },

      windows: {
        factory: (base) => {
          return {
            ...base,
            WINDOW_ID_NONE: -1,
            WINDOW_ID_CURRENT: -2,
            get: invokeExtension("windows.get"),
            getCurrent: invokeExtension("windows.getCurrent"),
            getLastFocused: invokeExtension("windows.getLastFocused"),
            getAll: invokeExtension("windows.getAll"),
            create: invokeExtension("windows.create"),
            update: invokeExtension("windows.update"),
            remove: invokeExtension("windows.remove"),
            onCreated: new ExtensionEvent("windows.onCreated"),
            onRemoved: new ExtensionEvent("windows.onRemoved"),
            onFocusChanged: new ExtensionEvent("windows.onFocusChanged"),
            onBoundsChanged: new ExtensionEvent("windows.onBoundsChanged"),
          };
        },
      },
    };

    // Initialize APIs
    Object.keys(apiDefinitions).forEach((key: any) => {
      const apiName: keyof typeof chrome = key;
      const baseApi = chrome[apiName] as any;
      const api = apiDefinitions[apiName]!;

      // Allow APIs to opt-out of being available in this context.
      if (api.shouldInject && !api.shouldInject()) return;

      const injected = api.factory(baseApi);
      if (injected === baseApi && baseApi) return;
      Object.defineProperty(chrome, apiName, {
        value: injected,
        enumerable: true,
        configurable: true,
      });
    });

    // Remove access to internals
    delete (globalThis as any).electron;

    // Electron 44 provides a distinct browser alias; extensions can use either.
    if (browserAlias && browserAlias !== chrome) {
      Object.defineProperty(globalThis, "browser", {
        value: chrome,
        configurable: true,
        enumerable: true,
      });
    }

    void 0; // no return
  }

  if (!process.contextIsolated) {
    console.warn(
      `injectExtensionAPIs: context isolation disabled in ${location.href}`,
    );
    mainWorldScript();
    return;
  }

  try {
    // Expose extension IPC to main world
    contextBridge.exposeInMainWorld("electron", electronContext);

    // Mutate global 'chrome' object with additional APIs in the main world.
    if ("executeInMainWorld" in contextBridge) {
      (contextBridge as any).executeInMainWorld({
        func: mainWorldScript,
      });
    } else {
      // TODO(mv3): remove webFrame usage
      webFrame.executeJavaScript(`(${mainWorldScript}());`);
    }
  } catch (error) {
    console.error(`injectExtensionAPIs error (${location.href})`);
    console.error(error);
  }
};
