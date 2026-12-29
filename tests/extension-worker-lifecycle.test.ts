import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

test("bridge retains late workers, delivers after startup callbacks and releases stopped workers", async () => {
  const source = transformSync(
    readFileSync(
      new URL(
        "../vendor/electron-chrome-extensions/src/browser/router.ts",
        import.meta.url,
      ),
      "utf8",
    ),
    { loader: "ts", format: "cjs" },
  ).code;
  const ipc = () =>
    Object.assign(new EventEmitter(), {
      handlers: new Map<string, Function>(),
      handle(name: string, callback: Function) {
        this.handlers.set(name, callback);
      },
    });
  const ses = Object.assign(new EventEmitter(), {
    extensions: Object.assign(new EventEmitter(), {
      getExtension: () => ({
        id: "aeblfdkhhhdcdjpifhhbdiojplfjncoa",
        manifest: {},
      }),
    }),
    serviceWorkers: Object.assign(new EventEmitter(), {
      getWorkerFromVersionID: () => worker,
      startWorkerForScope: async (_scope: string) => worker,
    }),
  });
  let worker: any;
  const debug = Object.assign(() => () => {}, { formatters: {} });
  const module = { exports: {} as any };
  runInNewContext(`(function(module,exports,require){${source}\n})`, {
    console,
    URL,
    setImmediate,
  })(module, module.exports, (name: string) => {
    if (name === "electron") return { app: new EventEmitter(), ipcMain: ipc() };
    if (name === "debug") return debug;
    if (name === "./partition") return { resolvePartition: () => ses };
    throw Error(name);
  });
  const router = new module.exports.ExtensionRouter(ses);
  ses.serviceWorkers.emit("running-status-changed", {
    runningStatus: "starting",
    versionId: 7,
  });
  assert.equal(router.extensionWorkers.size, 0);
  let destroyed = false;
  const delivered: unknown[] = [];
  worker = {
    versionId: 7,
    scope: "chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/",
    ipc: ipc(),
    isDestroyed: () => destroyed,
    send: (...args: unknown[]) => delivered.push(args),
  };
  ses.serviceWorkers.emit("running-status-changed", {
    runningStatus: "running",
    versionId: 7,
  });
  assert.equal(router.extensionWorkers.has(worker), true);
  assert.equal(worker.ipc.handlers.has("crx-msg"), true);
  ses.serviceWorkers.emit("running-status-changed", {
    runningStatus: "running",
    versionId: 7,
  });
  assert.equal(router.extensionWorkers.size, 1);
  router.addListener(
    { type: "service-worker", extensionId: "aeblfdkhhhdcdjpifhhbdiojplfjncoa" },
    "aeblfdkhhhdcdjpifhhbdiojplfjncoa",
    "tabs.onActivated",
  );
  router.sendEvent("aeblfdkhhhdcdjpifhhbdiojplfjncoa", "tabs.onActivated", {
    tabId: 7,
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(
    delivered.length,
    0,
    "No reentrant IPC from the native startup callback",
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(delivered, [["crx-tabs.onActivated", { tabId: 7 }]]);
  destroyed = true;
  router.sendEvent("aeblfdkhhhdcdjpifhhbdiojplfjncoa", "tabs.onActivated", {
    tabId: 8,
  });
  await new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
  assert.equal(
    delivered.length,
    1,
    "A stopped worker never receives another IPC",
  );
  ses.serviceWorkers.emit("running-status-changed", {
    runningStatus: "stopped",
    versionId: 7,
  });
  assert.equal(router.extensionWorkers.size, 0);
});
