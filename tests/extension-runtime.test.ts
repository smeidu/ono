import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

function inject(nativeChrome: Record<string, unknown>) {
  const code = transformSync(
    readFileSync(
      new URL(
        "../vendor/electron-chrome-extensions/src/renderer/index.ts",
        import.meta.url,
      ),
      "utf8",
    ),
    { loader: "ts", format: "cjs" },
  ).code;
  const module = { exports: {} as { injectExtensionAPIs(): void } };
  const errors: unknown[] = [];
  const context: any = {
    module,
    exports: module.exports,
    chrome: {
      runtime: {
        id: "fixture",
        getManifest: () => ({ manifest_version: 3 }),
      },
      i18n: {},
      ...nativeChrome,
    },
    process: { contextIsolated: true },
    location: { href: "chrome-extension://fixture/" },
    console: {
      warn() {},
      error(error: unknown) {
        errors.push(String(error));
      },
    },
    queueMicrotask,
  };
  context.require = (name: string) => {
    if (name === "./event")
      return { addExtensionListener() {}, removeExtensionListener() {} };
    if (name === "electron")
      return {
        ipcRenderer: { invoke: async () => undefined },
        contextBridge: {
          exposeInMainWorld: (key: string, value: unknown) => {
            context[key] = value;
          },
          executeInMainWorld: ({ func }: { func(): unknown }) => func(),
        },
      };
    throw Error(name);
  };
  runInNewContext(code, context);
  module.exports.injectExtensionAPIs();
  assert.deepEqual(errors, []);
  return context;
}

test("extension bridge retains native install/update events and runtime identity", () => {
  let installed: ((details: unknown) => void) | undefined;
  const onInstalled = {
    addListener: (callback: typeof installed) => {
      installed = callback;
    },
  };
  const runtime = {
    id: "fixture",
    getManifest: () => ({ manifest_version: 3 }),
    onInstalled,
  };
  const context = inject({ runtime });
  assert.equal(context.chrome.runtime, runtime);
  assert.equal(context.chrome.runtime.onInstalled, onInstalled);
  const received: unknown[] = [];
  context.chrome.runtime.onInstalled.addListener((details: unknown) =>
    received.push(details),
  );
  const update = { reason: "update", previousVersion: "1.0" };
  installed!(update);
  assert.deepEqual(received, [update]);
});

test("extension headers listeners receive native requests and preserve filters", () => {
  const listeners = new Set<(details: unknown) => void>();
  const registrations: unknown[][] = [];
  const onHeadersReceived = {
    addListener(
      callback: (details: unknown) => void,
      filter: unknown,
      options: unknown,
    ) {
      listeners.add(callback);
      registrations.push([filter, options]);
    },
    removeListener(callback: (details: unknown) => void) {
      listeners.delete(callback);
    },
  };
  const webRequest = { onHeadersReceived };
  const context = inject({ webRequest });
  assert.equal(context.chrome.webRequest, webRequest);
  const received: unknown[] = [];
  const callback = (details: unknown) => received.push(details);
  const filter = { tabId: 7, urls: ["http://127.0.0.1/*"] };
  const options = ["responseHeaders"];
  context.chrome.webRequest.onHeadersReceived.addListener(
    callback,
    filter,
    options,
  );
  assert.deepEqual(registrations, [[filter, options]]);
  const response = { tabId: 7, statusCode: 200 };
  for (const listener of listeners) listener(response);
  assert.deepEqual(received, [response]);
  context.chrome.webRequest.onHeadersReceived.removeListener(callback);
  assert.equal(listeners.size, 0);
});

test("saved-account startup can disable or release browser autofill before serving requests", async () => {
  // 1Password applies its saved default-password-manager choice only when
  // accounts exist, before resolving the gate used by popup/inline messages.
  // Exercise both choices without making up an account or any vault contents.
  for (const defaultPasswordManager of [true, false]) {
    const context = inject({});
    let completeInitialization!: () => void;
    const initialized = new Promise<void>((resolve) => {
      completeInitialization = resolve;
    });
    const popupRequest = initialized.then(() => "handler-reached");
    assert.doesNotThrow(() => {
      const setting = context.chrome.privacy.services.passwordSavingEnabled;
      if (defaultPasswordManager) setting.set({ value: false });
      else setting.clear({});
      completeInitialization();
    });
    assert.equal(await popupRequest, "handler-reached");
  }
});

test("absent browser autofill accepts idempotent disable and clear in both API forms", async () => {
  const context = inject({});
  for (const name of [
    "autofillAddressEnabled",
    "autofillCreditCardEnabled",
    "passwordSavingEnabled",
  ]) {
    const setting = context.chrome.privacy.services[name];
    let changeCount = 0;
    setting.onChange.addListener(() => changeCount++);
    await setting.set({ value: false });
    await setting.clear({});
    for (const operation of ["set", "clear"]) {
      let returned = false;
      await new Promise<void>((resolve) => {
        const result = setting[operation](
          operation === "set" ? { value: false } : {},
          (...args: unknown[]) => {
            assert.equal(returned, true, "callbacks must be asynchronous");
            assert.deepEqual(args, []);
            resolve();
          },
        );
        assert.equal(result, undefined);
        returned = true;
      });
    }
    const state = await setting.get({});
    assert.equal(state.value, false);
    assert.equal(state.levelOfControl, "not_controllable");
    assert.equal(changeCount, 0, "an unchanged value emits no change event");
  }
});

test("absent browser autofill never reports enabling unsupported capabilities", async () => {
  const context = inject({});
  for (const setting of Object.values(
    context.chrome.privacy.services,
  ) as any[]) {
    for (const value of [true, undefined, "false", 0])
      assert.throws(() => setting.set({ value }), /no built-in autofill/);
    assert.equal((await setting.get({})).value, false);
  }
});
