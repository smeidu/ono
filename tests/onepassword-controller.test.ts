import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { websiteURL } from "../src/shared/persistence";
import {
  encodeNativeMessage,
  onePasswordNativeRejection,
  ONEPASSWORD_NATIVE_HOST,
} from "../src/main/onepassword-native";
import { onePasswordPopupBounds } from "../src/shared/onepassword-popup";

const ID = "aeblfdkhhhdcdjpifhhbdiojplfjncoa";
const EXT = `chrome-extension://${ID}/`;
const require = createRequire(import.meta.url);
const controllerCode = transformSync(
  readFileSync(new URL("../src/main/onepassword.ts", import.meta.url), "utf8"),
  { loader: "ts", format: "cjs", target: "node22" },
).code;

/** Run the real controller against host doubles. No Electron process, network,
 * real extension, native helper, user profile, or vault is accessed. */
function fixture(native?: (options: any) => Promise<any>) {
  let now = Date.now();
  let nextId = 0;
  const clipboardWrites: string[] = [];
  const clipboard = {
    writeText: (text: string) => clipboardWrites.push(text),
  };
  const session: any = new EventEmitter();
  session.serviceWorkers = new EventEmitter();
  session.serviceWorkers.getWorkerFromVersionID = () => undefined;
  const popupWorker = {
    isDestroyed: () => false,
    startTask: () => ({ end() {} }),
  };
  session.serviceWorkers.startWorkerForScope = async () => popupWorker;
  session.extensions = {
    removeExtension() {},
    loadExtension: async () => ({ id: ID }),
  };
  const ipcMain: any = new EventEmitter();
  ipcMain.handlers = new Map();
  ipcMain.handle = (name: string, fn: Function) =>
    ipcMain.handlers.set(name, fn);
  ipcMain.removeHandler = (name: string) => ipcMain.handlers.delete(name);
  class Contents extends EventEmitter {
    id = ++nextId;
    session = session;
    ipc = new EventEmitter();
    destroyed = false;
    loadingMainFrame = false;
    url = "https://example.test/";
    sent: any[] = [];
    mainFrame = {
      processId: this.id,
      routingId: 1,
      url: this.url,
      send: (name: string, ...args: any[]) => this.sent.push([name, ...args]),
    };
    isDestroyed() {
      return this.destroyed;
    }
    getURL() {
      return this.url;
    }
    getZoomFactor() {
      return 1;
    }
    isLoadingMainFrame() {
      return this.loadingMainFrame;
    }
    send(name: string, ...args: any[]) {
      this.sent.push([name, ...args]);
    }
    setWindowOpenHandler(callback: Function) {
      (this as any).open = callback;
    }
    async loadURL(url: string) {
      this.url = url;
      this.mainFrame.url = url;
    }
    async executeJavaScript() {
      return true;
    }
  }
  const windows: Window[] = [];
  class Window extends EventEmitter {
    id = ++nextId;
    contents = new Contents();
    destroyed = false;
    shows = 0;
    constructor(public options: any = {}) {
      super();
      windows.push(this);
    }
    get webContents() {
      if (this.destroyed) throw Error("Object has been destroyed");
      return this.contents;
    }
    isDestroyed() {
      return this.destroyed;
    }
    getContentBounds() {
      return { x: 100, y: 100, width: 1200, height: 850 };
    }
    getBounds() {
      return this.getContentBounds();
    }
    show() {
      this.shows++;
    }
    close() {
      this.destroy();
    }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.contents.destroyed = true;
      this.contents.emit("destroyed");
      this.emit("closed");
    }
    loadURL(url: string) {
      return this.contents.loadURL(url);
    }
  }
  let bridge: any;
  class Bridge {
    ctx: any;
    api: any;
    updated: any[] = [];
    popupURL = `${EXT}popup.html`;
    events: any[] = [];
    constructor(public options: any) {
      bridge = this;
      const tabs = new Map<number, Contents>();
      const handlers = new Map<string, Function>();
      handlers.set(
        "browserAction.setPopup",
        (_event: unknown, details: any) => {
          this.popupURL = details.popup ? `${EXT}${details.popup}` : "";
        },
      );
      this.ctx = {
        store: { getTabById: (id: number) => tabs.get(id), tabs },
        router: {
          listeners: new Map([
            ["browserAction.onClicked", [{ extensionId: ID }]],
          ]),
          apiHandler: () => (name: string, callback: Function) =>
            handlers.set(name, callback),
          onExtensionMessage: (
            event: any,
            _extension: string,
            name: string,
            ...args: any[]
          ) => {
            const sender =
              event.type === "frame" ? event.sender : event.serviceWorker;
            return handlers.get(name)!(
              { type: event.type, sender, extension: { id: ID } },
              ...args,
            );
          },
          addListener() {},
          removeListener() {},
          sendEvent: (...args: any[]) => this.events.push(args),
          getHandler: (name: string) => ({
            callback: handlers.get(name) ?? (() => {}),
          }),
        },
      };
      this.api = {
        tabs: {
          getTabDetails: (wc: Contents) => ({ id: wc.id }),
          query: () => [],
          update: (...args: any[]) => {
            this.updated.push(args);
            return {};
          },
        },
        browserAction: { getPopupUrl: () => this.popupURL },
      };
    }
    addTab(wc: Contents) {
      this.ctx.store.tabs.set(wc.id, wc);
      this.ctx.store.active = wc.id;
      this.options.selectTab(wc);
    }
    selectTab(wc: Contents) {
      this.ctx.store.active = wc.id;
      this.options.selectTab(wc);
    }
    getContextMenuItems() {
      return [];
    }
  }
  const module = { exports: {} as any };
  const localRequire: any = (name: string) => {
    if (name === "electron")
      return {
        app: { getVersion: () => "test-fixture" },
        BrowserWindow: Window,
        clipboard,
        screen: {
          getDisplayMatching: () => ({
            workArea: { x: 0, y: 0, width: 1920, height: 1080 },
          }),
        },
        ipcMain,
        session: { fromPartition: () => session },
        shell: { openExternal: async () => {} },
      };
    if (name === "@ono/electron-chrome-extensions")
      return { ElectronChromeExtensions: Bridge };
    if (name === "debug") return { disable() {} };
    if (name === "./onepassword-package")
      return { ONEPASSWORD_EXTENSION_ID: ID };
    if (name === "./onepassword-installation")
      return {
        OnePasswordInstallation: class {
          async release() {}
          async restore() {
            return { directory: "/verified-extension" };
          }
        },
      };
    if (name === "../shared/persistence") return { websiteURL };
    if (name === "../shared/onepassword-popup")
      return { onePasswordPopupBounds };
    if (name === "./onepassword-native")
      return {
        ONEPASSWORD_EXTENSION_ORIGIN: EXT,
        ONEPASSWORD_NATIVE_HOST,
        encodeNativeMessage,
        onePasswordNativeRejection,
        connectOnePasswordNative:
          native ??
          (async () => {
            throw Error("Disabled");
          }),
      };
    return require(name);
  };
  localRequire.resolve = () =>
    "/fake/node_modules/@ono/electron-chrome-extensions/dist/cjs/index.js";
  runInNewContext(`(function(module,exports,require){${controllerCode}\n})`, {
    console,
    URL,
    setTimeout,
    clearTimeout,
    process,
    Buffer,
    AbortController,
    Date: class extends Date {
      static now() {
        return now;
      }
    },
  })(module, module.exports, localRequire);
  const parent = new Window();
  const owners = new Map<number, { workspaceId: string; windowId: string }>();
  const guests = new Map<string, Contents>();
  const controller = new module.exports.OnePasswordBrowser({
    win: parent,
    runtime: "/unused",
    background: true,
    verify() {},
    workspace: () => "ws",
    ownsWorkspace: (id: string) => id === "ws" || id === "other",
    owner: (id: number) => owners.get(id),
    guest: (owner: any) => guests.get(`${owner.workspaceId}:${owner.windowId}`),
    windowIndex: () => 0,
  });
  controller.status.enabled = true;
  controller.status.loaded = true;
  controller.status.desktopIntegration = true;
  function guest(workspaceId = "ws", windowId = "tab") {
    const wc = new Contents();
    const owner = { workspaceId, windowId };
    owners.set(wc.id, owner);
    guests.set(`${workspaceId}:${windowId}`, wc);
    controller.register(wc);
    return { wc, owner };
  }
  function worker() {
    let ended = 0;
    const worker = {
      ipc: new EventEmitter(),
      versionId: ++nextId,
      scope: EXT,
      scriptURL: `${EXT}background.js`,
      isDestroyed: () => false,
      sent: [] as any[],
      send(name: string, ...args: any[]) {
        this.sent.push([name, ...args]);
      },
      startTask: () => ({
        end() {
          ended++;
        },
      }),
    };
    return {
      worker,
      raw: { type: "service-worker", session, serviceWorker: worker },
      ended: () => ended,
    };
  }
  const invoke = (event: any, method: string, ...args: any[]) =>
    bridge.ctx.router.onExtensionMessage(event, ID, method, ...args);
  return {
    advanceClock: (ms: number) => {
      now += ms;
    },
    controller,
    parent,
    session,
    ipcMain,
    windows,
    bridge,
    guest,
    worker,
    invoke,
    Contents,
    clipboard,
    clipboardWrites,
  };
}

test("troubleshooting report contains bounded metadata and no API payloads or exception text", async () => {
  const f = fixture();
  try {
    const { wc } = f.guest();
    wc.mainFrame.url = `${EXT}popup.html`;
    const event = { type: "frame", sender: wc, senderFrame: wc.mainFrame };
    const secret = "private-login-secret";
    f.bridge.api.tabs.update = () => {
      throw Error(`https://private.test/${secret}`);
    };
    for (let i = 0; i < 2; i++)
      await assert.rejects(async () =>
        f.invoke(event, "tabs.update", wc.id, {
          url: `https://private.test/${secret}`,
        }),
      );
    f.session.serviceWorkers.getAllRunning = () => ({
      4: { scriptUrl: `${EXT}background.js` },
    });
    f.controller.status.popup = "unresponsive";
    const report = (await f.controller.command({ action: "diagnostics" }))
      .diagnostics;
    assert.equal(report.ono, "test-fixture");
    assert.equal(report.workerRunning, true);
    assert.equal(report.popup, "unresponsive");
    assert.equal(report.apiFailures[0].api, "tabs.update");
    assert.equal(report.apiFailures[0].count, 2);
    assert.ok(!JSON.stringify(report).includes(secret));
    assert.ok(!JSON.stringify(report).includes("https://private.test"));
    const getHandler = f.bridge.ctx.router.getHandler;
    f.bridge.ctx.router.getHandler = (name: string) => {
      if (name === secret) throw Error(secret);
      return getHandler(name);
    };
    await assert.rejects(async () => f.invoke(event, secret));
    assert.ok(
      !JSON.stringify(
        (await f.controller.command({ action: "diagnostics" })).diagnostics,
      ).includes(secret),
    );
    report.apiFailures[0].count = 300;
    assert.equal(
      (await f.controller.command({ action: "diagnostics" })).diagnostics
        .apiFailures[0].count,
      2,
    );
  } finally {
    f.controller.destroy();
  }
});

test("popup waits for worker registration after extension reload", async () => {
  const f = fixture();
  let attempts = 0;
  f.session.serviceWorkers.startWorkerForScope = async () => {
    if (++attempts === 1) throw Error("Failed to start service worker");
    return { isDestroyed: () => false, startTask: () => ({ end() {} }) };
  };
  try {
    const { owner } = f.guest();
    await f.controller.command({ action: "open", target: owner });
    assert.equal(attempts, 2);
    assert.ok(f.controller.popup);
  } finally {
    f.controller.destroy();
  }
});

test("diagnostics copy authenticates the shell and copies only main-generated metadata, with retry after failure", async () => {
  const f = fixture();
  try {
    f.controller.options.verify = (event: any) => {
      if (
        event.sender !== f.parent.webContents ||
        event.senderFrame !== f.parent.webContents.mainFrame
      )
        throw Error("Untrusted sender");
    };
    const copy = f.ipcMain.handlers.get("ono:onepassword");
    const { wc } = f.guest();
    const command = {
      action: "copy-diagnostics",
      text: "injected-secret-never-copied",
    };
    for (const sender of [wc, f.parent.webContents])
      await assert.rejects(
        copy({ sender, senderFrame: { url: `${EXT}embedded.html` } }, command),
        /Untrusted/,
      );
    assert.equal(f.clipboardWrites.length, 0);
    const event = {
      sender: f.parent.webContents,
      senderFrame: f.parent.webContents.mainFrame,
    };
    const write = f.clipboard.writeText;
    f.clipboard.writeText = () => {
      throw Error("Clipboard unavailable");
    };
    await assert.rejects(copy(event, command), /Clipboard unavailable/);
    assert.equal(f.clipboardWrites.length, 0);
    f.clipboard.writeText = write;
    const next = await copy(event, command);
    assert.equal(f.clipboardWrites.length, 1);
    const copied = JSON.parse(f.clipboardWrites[0]);
    assert.equal(copied.ono, "test-fixture");
    assert.equal(copied.lastPopupLifecycle, "never-opened");
    assert.equal(copied.lastPopupHealth, "never-opened");
    assert.equal(JSON.stringify(copied), JSON.stringify(next.diagnostics));
    assert.ok(!f.clipboardWrites[0].includes(command.text));
    assert.ok(!f.clipboardWrites[0].includes(wc.getURL()));
  } finally {
    f.controller.destroy();
  }
});

test("popup health recovers after timeout, detects later stalls and publishes dismissal", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  try {
    const { owner } = f.guest();
    await f.controller.command({ action: "open", target: owner });
    const child = f.controller.popup;
    let interactive = false;
    child.webContents.executeJavaScript = async (code: string) => {
      assert.ok(!code.includes("innerText") && !code.includes(".value"));
      return interactive;
    };
    f.advanceClock(16000);
    t.mock.timers.tick(500);
    await flush();
    assert.equal(f.controller.status.popup, "unresponsive");
    interactive = true;
    t.mock.timers.tick(1000);
    await flush();
    assert.equal(f.controller.status.popup, "ready");
    interactive = false;
    t.mock.timers.tick(1000);
    await flush();
    assert.equal(f.controller.status.popup, "ready");
    f.advanceClock(16000);
    t.mock.timers.tick(1000);
    await flush();
    assert.equal(f.controller.status.popup, "unresponsive");
    child.emit("blur");
    const events = f.parent.webContents.sent.filter(
      (entry: any[]) => entry[0] === "ono:onepassword-status",
    );
    assert.equal(events.at(-1)?.[1].popup, undefined);
    assert.equal(events.at(-1)?.[1].lastPopupHealth, "unresponsive");
    const report = (await f.controller.command({ action: "diagnostics" }))
      .diagnostics;
    assert.equal(report.popup, "closed");
    assert.equal(report.lastPopupLifecycle, "loaded");
    assert.equal(report.lastPopupHealth, "unresponsive");
    assert.equal(f.controller.popupMonitor, undefined);
    assert.equal(f.controller.popup, undefined);
    const count = f.parent.webContents.sent.filter(
      (entry: any[]) => entry[0] === "ono:onepassword-status",
    ).length;
    t.mock.timers.tick(60000);
    await flush();
    assert.equal(
      f.parent.webContents.sent.filter(
        (entry: any[]) => entry[0] === "ono:onepassword-status",
      ).length,
      count,
    );
    await f.controller.command({ action: "open", target: owner });
    assert.equal(
      (await f.controller.command({ action: "diagnostics" })).diagnostics
        .lastPopupHealth,
      "opening",
    );
    f.controller.popup.webContents.executeJavaScript = async () => true;
    t.mock.timers.tick(500);
    await flush();
    f.controller.popup.emit("blur");
    const recovered = (await f.controller.command({ action: "diagnostics" }))
      .diagnostics;
    assert.equal(recovered.popup, "closed");
    assert.equal(recovered.lastPopupHealth, "ready");
  } finally {
    f.controller.destroy();
  }
});

test("popup diagnostics retain fixed lifecycle outcomes without URLs, crash payloads or account text", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  try {
    const { owner } = f.guest();
    await f.controller.command({ action: "open", target: owner });
    const child = f.controller.popup;
    child.webContents.emit(
      "did-fail-load",
      {},
      -2,
      "private-account-error",
      "https://secret.example/login",
      false,
    );
    assert.equal(f.controller.status.popup, "opening");
    child.webContents.emit(
      "did-fail-load",
      {},
      -3,
      "navigation-replaced",
      "https://secret.example/login",
      true,
    );
    assert.equal(f.controller.status.popup, "opening");
    child.webContents.emit(
      "did-fail-load",
      {},
      -2,
      "private-account-error",
      "https://secret.example/login",
      true,
    );
    assert.equal(f.controller.status.popup, "unresponsive");
    let report = (await f.controller.command({ action: "diagnostics" }))
      .diagnostics;
    assert.equal(report.lastPopupLifecycle, "load-failed");
    assert.equal(report.lastPopupHealth, "unresponsive");
    child.webContents.emit(
      "render-process-gone",
      {},
      {
        reason: "private-account-error",
        exitCode: 1234,
      },
    );
    child.emit("blur");
    report = (await f.controller.command({ action: "diagnostics" }))
      .diagnostics;
    assert.equal(report.popup, "closed");
    assert.equal(report.lastPopupLifecycle, "renderer-gone");
    assert.ok(!JSON.stringify(report).includes("private-account-error"));
    assert.ok(!JSON.stringify(report).includes("secret.example"));
    assert.ok(!JSON.stringify(report).includes("1234"));
  } finally {
    f.controller.destroy();
  }
});

test("popup pauses probes until main-frame commit, including older cancellation and late replies", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  try {
    const { owner } = f.guest();
    await f.controller.command({ action: "open", target: owner });
    const child = f.controller.popup;
    let queries = 0;
    let resolveOld!: (value: boolean) => void;
    child.webContents.executeJavaScript = () => {
      if (++queries === 1)
        return new Promise((resolve) => {
          resolveOld = resolve;
        });
      return Promise.resolve(true);
    };
    t.mock.timers.tick(500);
    await flush();
    child.contents.loadingMainFrame = true;
    child.webContents.emit(
      "did-start-navigation",
      {},
      `${EXT}new-document.html`,
      false,
      true,
    );
    t.mock.timers.tick(1000);
    await flush();
    // An older cancelled request cannot resume probes while another main-frame
    // request is still loading, even if the old document's probe settles.
    child.webContents.emit(
      "did-fail-provisional-load",
      {},
      -3,
      "older-navigation-cancelled",
      `${EXT}older-document.html`,
      true,
    );
    resolveOld(true);
    await flush();
    assert.equal(f.controller.status.popup, "opening");
    for (let i = 0; i < 4; i++) {
      t.mock.timers.tick(500);
      await flush();
    }
    assert.equal(queries, 1, "no new probe before document commit");
    child.webContents.emit(
      "did-navigate",
      {},
      `${EXT}new-document.html`,
      -1,
      "",
    );
    t.mock.timers.tick(500);
    await flush();
    assert.equal(f.controller.status.popup, "ready");
    assert.equal(queries, 2);
    child.close();
    for (const name of [
      "did-start-navigation",
      "did-navigate",
      "did-fail-provisional-load",
      "did-stop-loading",
    ])
      assert.equal(child.contents.listenerCount(name), 0);
    // Only the separate lifecycle recorder remains, not the monitor's listener.
    assert.equal(child.contents.listenerCount("did-fail-load"), 1);
  } finally {
    f.controller.destroy();
  }
});

test("cancelled main-frame navigation retains its unresolved old probe and rejects its stale result", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  try {
    const { owner } = f.guest();
    await f.controller.command({ action: "open", target: owner });
    const child = f.controller.popup;
    let queries = 0;
    let resolveOld!: (value: boolean) => void;
    child.webContents.executeJavaScript = () => {
      if (++queries === 1)
        return new Promise((resolve) => {
          resolveOld = resolve;
        });
      return Promise.resolve(true);
    };
    t.mock.timers.tick(500);
    await flush();
    child.contents.loadingMainFrame = true;
    child.webContents.emit(
      "did-start-navigation",
      {},
      `${EXT}cancelled.html`,
      false,
      true,
    );
    child.contents.loadingMainFrame = false;
    child.webContents.emit(
      "did-fail-provisional-load",
      {},
      -3,
      "cancelled",
      `${EXT}cancelled.html`,
      true,
    );
    for (let i = 0; i < 5; i++) {
      t.mock.timers.tick(1000);
      await flush();
    }
    assert.equal(
      queries,
      1,
      "cancellation does not duplicate a live document's probe",
    );
    resolveOld(true);
    await flush();
    assert.equal(
      f.controller.status.popup,
      "opening",
      "pre-navigation health is stale after cancellation",
    );
    t.mock.timers.tick(1000);
    await flush();
    assert.equal(queries, 2);
    assert.equal(f.controller.status.popup, "ready");
  } finally {
    f.controller.destroy();
  }
});

test("popup health contains synchronous renderer failures and aborts an in-flight query on unload", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  try {
    const { owner } = f.guest();
    await f.controller.command({ action: "open", target: owner });
    const child = f.controller.popup;
    let queries = 0;
    child.webContents.executeJavaScript = () => {
      queries++;
      throw Error("Object has been destroyed");
    };
    f.advanceClock(16000);
    t.mock.timers.tick(500);
    await flush();
    assert.equal(f.controller.status.popup, "unresponsive");
    let resolveQuery!: (value: boolean) => void;
    child.webContents.executeJavaScript = () => {
      queries++;
      return new Promise((resolve) => {
        resolveQuery = resolve;
      });
    };
    t.mock.timers.tick(1000);
    await flush();
    assert.equal(queries, 2);
    for (let i = 0; i < 5; i++) {
      f.advanceClock(1000);
      t.mock.timers.tick(1000);
      await flush();
    }
    assert.equal(queries, 2, "a hung renderer has at most one native probe");
    f.controller.unload();
    await flush();
    assert.equal(f.controller.popup, undefined);
    assert.equal(f.controller.popupMonitor, undefined);
    assert.equal(f.controller.popupMonitorAbort, undefined);
    const events = f.parent.webContents.sent.length;
    resolveQuery(true);
    await flush();
    assert.equal(f.parent.webContents.sent.length, events);
    t.mock.timers.tick(60000);
    await flush();
    assert.equal(queries, 2);
  } finally {
    f.controller.destroy();
  }
});

test("a stalled popup reports recovery without reading text or values and clears when dismissed", async () => {
  const f = fixture();
  try {
    const { owner } = f.guest();
    await f.controller.command({ action: "open", target: owner });
    f.controller.popup.webContents.executeJavaScript = async (code: string) => {
      assert.ok(!code.includes("innerText") && !code.includes(".value"));
      return new Promise(() => {});
    };
    f.advanceClock(16000);
    await new Promise((resolve) => setTimeout(resolve, 1700));
    assert.equal(
      (await f.controller.command({ action: "status" })).popup,
      "unresponsive",
    );
    f.controller.popup.emit("blur");
    assert.equal(
      (await f.controller.command({ action: "status" })).popup,
      undefined,
    );
  } finally {
    f.controller.destroy();
  }
});

test("an action click waits for the official worker's late listener instead of dropping it", async () => {
  const f = fixture();
  try {
    const { owner } = f.guest();
    f.bridge.popupURL = "";
    f.bridge.ctx.router.listeners.clear();
    const opening = f.controller.command({ action: "open", target: owner });
    await new Promise((resolve) => setTimeout(resolve, 75));
    assert.equal(
      f.bridge.events.filter((e: any[]) => e[1] === "browserAction.onClicked")
        .length,
      0,
    );
    f.bridge.ctx.router.listeners.set("browserAction.onClicked", [
      { extensionId: ID },
    ]);
    await opening;
    assert.equal(
      f.bridge.events.filter((e: any[]) => e[1] === "browserAction.onClicked")
        .length,
      1,
    );
  } finally {
    f.controller.destroy();
  }
});

test("controller rejects forged web-page/worker senders and privileged URL updates", async () => {
  const f = fixture();
  try {
    const { wc } = f.guest();
    const web = { type: "frame", sender: wc, senderFrame: wc.mainFrame };
    assert.throws(() => f.invoke(web, "tabs.query", {}), /not authorized/);
    const w = f.worker();
    assert.throws(
      () => f.invoke({ ...w.raw, session: {} }, "tabs.query", {}),
      /not authorized/,
    );
    assert.throws(
      () => f.invoke(w.raw, "windows.remove", f.parent.id),
      /own windows/,
    );
    for (const url of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      `${EXT}popup.html`,
      "https://username:secret@example.test/",
    ]) {
      await assert.rejects(
        f.invoke(w.raw, "tabs.update", wc.id, { url }),
        /Unsupported/,
      );
    }
    await f.invoke(w.raw, "tabs.update", wc.id, {
      url: "https://example.test/signin",
    });
    assert.equal(f.bridge.updated.length, 1);
    f.controller.status.enabled = false;
    assert.throws(() => f.invoke(w.raw, "tabs.query", {}), /not authorized/);
  } finally {
    f.controller.destroy();
  }
});

test("toolbar wakes its worker without overriding its runtime lifetime and refuses a stopped worker", async () => {
  const f = fixture();
  let starts = 0,
    ends = 0;
  f.session.serviceWorkers.startWorkerForScope = async (scope: string) => {
    assert.equal(scope, EXT);
    starts++;
    return {
      isDestroyed: () => false,
      startTask: () => {
        throw Error("Popup must retain its wrapper without a native task");
      },
    };
  };
  try {
    const { owner } = f.guest();
    await f.controller.command({ action: "open", target: owner });
    assert.equal(starts, 1);
    assert.equal(ends, 0);
    f.controller.popup.emit("blur");
    assert.equal(ends, 0);
    f.session.serviceWorkers.startWorkerForScope = async () => ({
      isDestroyed: () => true,
    });
    await assert.rejects(
      f.controller.command({ action: "open", target: owner }),
      /stopped/,
    );
    assert.equal(f.controller.popup, undefined);
  } finally {
    f.controller.destroy();
  }
});

test("restart restores the existing verified installation and preserves the desktop preference", async () => {
  const f = fixture();
  try {
    const { owner } = f.guest();
    await f.controller.command({ action: "open", target: owner });
    const old = f.controller.popup;
    const state = await f.controller.command({ action: "restart" });
    assert.equal(old.isDestroyed(), true);
    assert.equal(state.loaded, true);
    assert.equal(state.enabled, true);
    assert.equal(state.desktopIntegration, true);
    assert.equal(state.busy, false);
    assert.equal(state.error, undefined);
    f.controller.status.enabled = false;
    assert.match(
      (await f.controller.command({ action: "restart" })).error,
      /Enable/,
    );
  } finally {
    f.controller.destroy();
  }
});

test("native Port queues initial messages during setup and cleans up on worker stop", async () => {
  let resolve!: (value: any) => void, options: any;
  const posted: unknown[] = [];
  let disconnected = 0;
  const f = fixture((value) => {
    options = value;
    return new Promise((yes) => {
      resolve = yes;
    });
  });
  try {
    const w = f.worker();
    const pending = f.invoke(
      w.raw,
      "runtime.connectNative",
      "port",
      "com.1password.1password",
    );
    w.worker.ipc.emit("crx-native-msg-port", w.raw, { hello: "Grüße 🔐" });
    w.worker.ipc.emit(
      "crx-native-msg-port",
      { ...w.raw, serviceWorker: f.worker().worker },
      { forged: true },
    );
    assert.equal(posted.length, 0);
    resolve({
      postMessage(value: unknown) {
        posted.push(value);
      },
      disconnect() {
        disconnected++;
      },
    });
    await pending;
    assert.deepEqual(posted, [{ hello: "Grüße 🔐" }]);
    assert.equal(f.controller.status.desktopConnection, "connecting");
    options.onMessage({ reply: true });
    assert.equal(f.controller.status.desktopConnection, "available");
    assert.deepEqual(w.worker.sent[0], [
      "crx-native-msg-port",
      { reply: true },
    ]);
    f.session.serviceWorkers.emit("running-status-changed", {
      runningStatus: "stopping",
      versionId: w.worker.versionId,
    });
    assert.equal(options.signal.aborted, true);
    assert.equal(disconnected, 1);
    assert.equal(w.worker.ipc.listenerCount("crx-native-msg-port"), 0);
    assert.equal(w.ended(), 1);
    assert.equal(f.controller.connections.size, 0);
    assert.equal(f.controller.status.desktopConnection, "waiting");
  } finally {
    f.controller.destroy();
  }
});

test("native failures surface a transport status without exposing helper output", async () => {
  const f = fixture(async () => {
    throw Error("private helper details");
  });
  try {
    const w = f.worker();
    await f.invoke(
      w.raw,
      "runtime.connectNative",
      "failed",
      "com.1password.1password",
    );
    const state = await f.controller.command({ action: "status" });
    assert.equal(state.desktopConnection, "unavailable");
    assert.ok(!JSON.stringify(state).includes("private helper details"));
    assert.equal(f.controller.connections.size, 0);
  } finally {
    f.controller.destroy();
  }
});

test("browser rejection survives extension disconnect and legacy fallback without exposing payloads", async () => {
  let options: any;
  const f = fixture(async (value) => {
    if (value.host !== ONEPASSWORD_NATIVE_HOST) throw Error("Unsupported host");
    options = value;
    return { postMessage() {}, disconnect() {} };
  });
  try {
    const w = f.worker();
    await f.invoke(
      w.raw,
      "runtime.connectNative",
      "rejected",
      ONEPASSWORD_NATIVE_HOST,
    );
    const rejection = {
      type: "NotificationModern",
      content: {
        content: {
          type: "BrowserVerificationFailed",
          content: "UnknownBrowser",
        },
        browser_state: {
          type: "Untrusted",
          content: { id: "private-browser-details" },
        },
      },
    };
    options.onMessage(rejection);
    const state = await f.controller.command({ action: "status" });
    assert.equal(state.desktopConnection, "unavailable");
    assert.equal(state.desktopIssue, "unknown-browser");
    assert.ok(!JSON.stringify(state).includes("private-browser-details"));
    // Still deliver the unmodified protocol message to its rightful extension.
    assert.deepEqual(w.worker.sent[0], ["crx-native-msg-rejected", rejection]);
    options.onMessage({ type: "Notification", content: { type: "AppQuit" } });
    await f.invoke(w.raw, "runtime.disconnectNative", "rejected");
    await f.invoke(
      w.raw,
      "runtime.connectNative",
      "legacy",
      "com.1password.1password7",
    );
    assert.equal(f.controller.status.desktopConnection, "unavailable");
    assert.equal(f.controller.status.desktopIssue, "unknown-browser");
    // The explicit reload used by Retry clears the previous attempt's diagnosis.
    f.controller.unload();
    assert.equal(f.controller.status.desktopIssue, undefined);
    await f.invoke(
      w.raw,
      "runtime.connectNative",
      "retry",
      ONEPASSWORD_NATIVE_HOST,
    );
    options.onMessage({ reply: true });
    assert.equal(f.controller.status.desktopConnection, "available");
  } finally {
    f.controller.destroy();
  }
});

test("toolbar action creates a frameless anchored popup, dismissed by Escape, blur or host movement", async () => {
  const f = fixture();
  try {
    const { owner } = f.guest();
    for (const trigger of ["escape", "blur", "move", "resize"]) {
      await f.controller.command({
        action: "open",
        target: owner,
        anchor: { x: 600, y: 10, width: 24, height: 26 },
      });
      const popup = f.controller.popup;
      assert.equal(popup.options.frame, false);
      assert.equal(popup.options.resizable, false);
      assert.equal(popup.options.x, 324);
      assert.equal(popup.options.y, 142);
      assert.equal(popup.shows, 0);
      if (trigger === "escape") {
        let prevented = false;
        popup.webContents.emit(
          "before-input-event",
          {
            preventDefault() {
              prevented = true;
            },
          },
          { type: "keyDown", key: "Escape" },
        );
        assert.equal(prevented, true);
      } else if (trigger === "blur") popup.emit("blur");
      else f.parent.emit(trigger);
      assert.equal(popup.isDestroyed(), true);
      assert.equal(f.controller.popup, undefined);
      assert.equal(f.parent.listenerCount("move"), 0);
      assert.equal(f.parent.listenerCount("resize"), 0);
    }
  } finally {
    f.controller.destroy();
  }
});

test("native pre-connect queue is bounded and closed before delayed setup resolves", async () => {
  let resolve!: (value: any) => void,
    options: any,
    disconnected = 0;
  const f = fixture((value) => {
    options = value;
    return new Promise((yes) => {
      resolve = yes;
    });
  });
  try {
    const w = f.worker();
    const pending = f.invoke(
      w.raw,
      "runtime.connectNative",
      "bounded",
      "com.1password.1password",
    );
    for (let i = 0; i < 65; i++)
      w.worker.ipc.emit("crx-native-msg-bounded", w.raw, { i });
    assert.equal(options.signal.aborted, true);
    assert.equal(w.worker.ipc.listenerCount("crx-native-msg-bounded"), 0);
    resolve({
      postMessage() {
        assert.fail("aborted queue must not be delivered");
      },
      disconnect() {
        disconnected++;
      },
    });
    await pending;
    assert.equal(disconnected, 1);
  } finally {
    f.controller.destroy();
  }
});

test("native frame Port binds to its original frame and aborts on navigation", async () => {
  const posted: unknown[] = [];
  let options: any;
  const f = fixture(async (value) => {
    options = value;
    return {
      postMessage(value: unknown) {
        posted.push(value);
      },
      disconnect() {},
    };
  });
  try {
    const wc = new f.Contents();
    wc.mainFrame.url = `${EXT}popup.html`;
    const raw = { type: "frame", sender: wc, senderFrame: wc.mainFrame };
    await f.invoke(
      raw,
      "runtime.connectNative",
      "frame-port",
      "com.1password.1password",
    );
    wc.ipc.emit(
      "crx-native-msg-frame-port",
      { ...raw, senderFrame: { ...wc.mainFrame, routingId: 2 } },
      { wrong: true },
    );
    wc.ipc.emit("crx-native-msg-frame-port", raw, { correct: true });
    assert.deepEqual(posted, [{ correct: true }]);
    wc.emit("did-start-navigation");
    assert.equal(options.signal.aborted, true);
    assert.equal(wc.listenerCount("did-start-navigation"), 0);
  } finally {
    f.controller.destroy();
  }
});

test("extension windows remain hidden and retain their initiating workspace on navigation", async () => {
  const f = fixture();
  try {
    const child = await f.controller.openExtensionTab(
      `${EXT}options.html`,
      "other",
    );
    assert.equal(child.shows, 0);
    assert.equal(child.options.webPreferences.preload, undefined);
    assert.equal(child.options.webPreferences.nodeIntegration, false);
    let prevented = false;
    child.webContents.emit(
      "will-navigate",
      {
        preventDefault() {
          prevented = true;
        },
      },
      "https://example.test/signup",
    );
    assert.equal(prevented, true);
    const request = f.parent.webContents.sent.find(
      (entry: any[]) => entry[0] === "ono:onepassword-window",
    )[1];
    assert.equal(request.workspaceId, "other");
    assert.doesNotThrow(() => child.destroy());
    assert.equal(f.controller.extensionTabs.size, 0);
    assert.equal(f.controller.windowWorkspaces.size, 0);
  } finally {
    f.controller.destroy();
  }
});

test("browser authentication popup is an extension tab but never a workspace guest", async () => {
  const f = fixture();
  try {
    const { wc, owner } = f.guest();
    const child = new (f.parent.constructor as any)();
    f.controller.registerPopup(child, owner);
    const id = child.webContents.id;
    child.emit("focus");
    assert.equal(f.controller.selected, id);
    assert.equal(f.controller.registered.has(id), false);
    assert.equal(f.bridge.ctx.store.tabs.has(id), true);
    child.destroy();
    assert.equal(f.controller.selected, wc.id);
    assert.equal(f.controller.browserPopups.size, 0);
  } finally {
    f.controller.destroy();
  }
});

test("mounting guests and host focus updates never trigger extension workspace selection", async () => {
  const f = fixture();
  try {
    const a = f.guest("ws", "first");
    await f.controller.command({
      action: "focus",
      target: a.owner,
      focused: true,
    });
    f.guest("other", "second");
    assert.equal(f.controller.selected, a.wc.id);
    assert.equal(f.bridge.ctx.store.active, a.wc.id);
    assert.equal(f.controller.pending.size, 0);
    assert.equal(
      f.parent.webContents.sent.some(
        (entry: any[]) => entry[0] === "ono:onepassword-window",
      ),
      false,
    );
  } finally {
    f.controller.destroy();
  }
});

test("an early toolbar popup follows the official worker's onboarding action after startup", async () => {
  const f = fixture();
  try {
    const { owner, wc } = f.guest();
    await f.controller.command({ action: "open", target: owner });
    const initialPopup = f.controller.popup;
    assert.ok(initialPopup);
    const w = f.worker();
    await f.invoke(w.raw, "browserAction.setPopup", { popup: "" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(initialPopup.isDestroyed(), true);
    assert.equal(f.controller.popup, undefined);
    assert.equal(
      f.bridge.events.filter(
        (entry: any[]) => entry[1] === "browserAction.onClicked",
      ).length,
      1,
    );
    assert.equal(
      f.bridge.events.find(
        (entry: any[]) => entry[1] === "browserAction.onClicked",
      )[2].id,
      wc.id,
    );
    await f.invoke(w.raw, "browserAction.setPopup", { popup: "later.html" });
    assert.equal(
      f.controller.popup,
      undefined,
      "background changes cannot reopen a dismissed popup",
    );
  } finally {
    f.controller.destroy();
  }
});
