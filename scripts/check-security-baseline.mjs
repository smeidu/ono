// Repeatable local policy checks. No real accounts, browser data, devices or external pages.
import assert from "node:assert/strict";
import { _electron as electron } from "playwright";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { openTestDesktop } from "./open-test-desktop.mjs";

const root = await mkdtemp(join(tmpdir(), "ono-baseline-"));
const executablePath = process.argv[2] && resolve(process.argv[2]);
const report = { checks: [], passed: false };
function pass(name) {
  report.checks.push(name);
  console.log("PASS", name);
}
const env = {
  ...process.env,
  ONO_RUNTIME_DIR: join(root, "profile"),
  ONO_CONTENT_DIR: join(root, "projects"),
};
delete env.ELECTRON_RUN_AS_NODE;
if (executablePath) env.ELECTRON_RENDERER_URL = "about:blank";
else delete env.ELECTRON_RENDERER_URL;
let instance;
try {
  instance = await electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [
      ...(executablePath ? [] : ["."]),
      "--ono-background-check",
      "--use-mock-keychain",
      "--ono-test-language=en",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
    env,
    timeout: 20000,
  });
  const page = await instance.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openTestDesktop(page);
  const status = await instance.evaluate(({ app, BrowserWindow }) => {
    const shell = BrowserWindow.getAllWindows()[0].webContents;
    const prefs = shell.getLastWebPreferences();
    return {
      packaged: app.isPackaged,
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      sandbox: prefs.sandbox,
      isolated: prefs.contextIsolation,
      node: prefs.nodeIntegration,
      url: shell.getURL(),
      userData: app.getPath("userData"),
    };
  });
  assert.equal(status.packaged, !!executablePath);
  assert.equal(status.userData, env.ONO_RUNTIME_DIR);
  assert.equal(status.sandbox, true);
  assert.equal(status.isolated, true);
  assert.equal(status.node, false);
  assert.equal(status.url, "ono://app/index.html");
  assert.deepEqual(
    await page.evaluate(async () =>
      Promise.all(
        [
          "/package.json",
          "/assets/%2e%2e/package.json",
          "/assets/bad%2Fname.js",
        ].map(async (path) => (await fetch(path)).status),
      ),
    ),
    [404, 404, 404],
  );
  report.runtime = {
    version: status.version,
    electron: status.electron,
    chrome: status.chrome,
    packaged: status.packaged,
  };
  const policy = await page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute("content");
  assert.match(policy, /connect-src 'self';/);
  assert.doesNotMatch(policy, /ws:\/\//);
  assert.match(policy, /object-src 'none'/);
  assert.match(policy, /base-uri 'none'/);
  assert.match(policy, /script-src 'self' 'wasm-unsafe-eval';/);
  pass(
    "Local app renderer uses the disposable profile, sandbox, context isolation and bundled script policy",
  );
  const boot = await page.evaluate(() => window.pagi.boot());
  assert.equal(boot.fixtureOrigin, "");
  const origin = await page.evaluate(
    async () => (await window.pagi.boot(true)).fixtureOrigin,
  );
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal((await fetch(origin + "/article")).status, 200);
  assert.equal((await fetch(origin + "/private.png")).status, 401);
  assert.equal(
    (await fetch(origin + "/article", { method: "POST" })).status,
    400,
  );
  pass(
    "Browser self-check server starts only on request, binds to loopback and restricts fixture access",
  );
  await instance.evaluate(({ BrowserWindow }, url) => {
    BrowserWindow.getAllWindows()[0].webContents.send("pagi:open", {
      workspaceId: "hq",
      url,
    });
  }, origin + "/article");
  // Initial navigation can replace the guest. Inspect only the settled document.
  const guest = await instance.evaluate(
    async ({ webContents, BrowserWindow }, url) => {
      const current = () =>
        webContents
          .getAllWebContents()
          .find(
            (w) =>
              w.getType() === "webview" && w.getURL() === url && !w.isLoading(),
          );
      const deadline = Date.now() + 10000;
      let wc;
      while (Date.now() < deadline) {
        const candidate = current();
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (candidate && candidate === current()) {
          wc = candidate;
          break;
        }
      }
      if (!wc) throw Error("The local test page did not finish loading");
      const prefs = wc.getLastWebPreferences();
      return {
        sandbox: prefs.sandbox,
        isolated: prefs.contextIsolation,
        node: prefs.nodeIntegration,
        webSecurity: prefs.webSecurity,
        insecure: prefs.allowRunningInsecureContent,
        separate:
          wc.session !== BrowserWindow.getAllWindows()[0].webContents.session,
        globals: await wc.executeJavaScript(
          "[typeof window.pagi, typeof window.require, typeof window.process]",
        ),
        permissions: await wc.executeJavaScript(
          "Promise.all(['geolocation','notifications','camera','microphone'].map(async name => (await navigator.permissions.query({name})).state))",
        ),
      };
    },
    origin + "/article",
  );
  assert.deepEqual(guest, {
    sandbox: true,
    isolated: true,
    node: false,
    webSecurity: true,
    insecure: false,
    separate: true,
    globals: ["undefined", "undefined", "undefined"],
    permissions: Array(4).fill("denied"),
  });
  pass(
    "Web content has a separate session, web security, no Node or ONO bridge and no camera, microphone, location or notification grants",
  );
  const voice = await page.evaluate(() =>
    window.pagi.voice({ action: "status" }),
  );
  assert.equal(voice.configured, false);
  assert.equal(
    await instance.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every(
        (w) => !w.isVisible() && !w.isFocused() && !w.isFullScreen(),
      ),
    ),
    true,
  );
  assert.deepEqual(errors, []);
  pass("No speech credentials or visible windows in the isolated check");
  report.passed = true;
} catch (error) {
  report.error = String(error);
  throw error;
} finally {
  await instance?.close().catch(() => instance.process().kill("SIGKILL"));
  await writeFile(join(root, "report.json"), JSON.stringify(report, null, 2));
  console.log(root);
}
