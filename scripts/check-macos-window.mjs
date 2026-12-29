import { _electron as electron } from "playwright";
import { openTestDesktop } from "./open-test-desktop.mjs";
import { isDeepStrictEqual } from "node:util";
import { setTimeout } from "node:timers/promises";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";

assert.equal(process.platform, "darwin", "This check requires macOS");
const runtime = await mkdtemp("/tmp/smeidu-ono-macos-");
const output = path.resolve(
  process.env.SMEIDU_ONO_EVIDENCE_DIR || path.join(runtime, "evidence"),
);
await mkdir(output, { recursive: true });
const report = {
  date: new Date().toISOString(),
  checks: [],
  errors: [],
  chrome: [],
};
let app, page;
const launch = async (escapeFailure = false) => {
  const executablePath =
    process.env.SMEIDU_ONO_TEST_EXECUTABLE ||
    process.env.SMEIDAIOS_TEST_EXECUTABLE;
  app = await electron.launch({
    ...(executablePath
      ? { executablePath, args: ["--use-mock-keychain"] }
      : { args: [".", "--use-mock-keychain"] }),
    env: {
      ...process.env,
      SMEIDU_ONO_RUNTIME_DIR: path.join(
        runtime,
        escapeFailure ? "failure" : "state",
      ),
      SMEIDU_ONO_CONTENT_DIR: path.join(runtime, "content"),
      PAGI_TEST_ESCAPE_FAILURE: escapeFailure ? "1" : "0",
    },
    timeout: 30000,
  });
  const page = await app.firstWindow();
  await openTestDesktop(page);
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => report.errors.push(error.message));
  await page.waitForSelector('[data-fonts-ready="true"]');
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow());
    globalThis.__onoSettledFullscreen = win.isFullScreen();
    globalThis.__onoFullscreenEvents = [];
    for (const [event, fullscreen] of [
      ["enter-full-screen", true],
      ["leave-full-screen", false],
    ]) {
      win.on(event, () => {
        globalThis.__onoSettledFullscreen = fullscreen;
        globalThis.__onoFullscreenEvents.push({
          event,
          bounds: win.getBounds(),
          normalBounds: win.getNormalBounds(),
        });
      });
    }
  });
  return page;
};
const state = () =>
  app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.getParentWindow());
    return {
      simple: win.isSimpleFullScreen(),
      fullscreen: win.isFullScreen(),
      settledFullscreen: globalThis.__onoSettledFullscreen,
      fullscreenEvents: globalThis.__onoFullscreenEvents,
      maximized: win.isMaximized(),
      strictKiosk: win.isKiosk(),
      bounds: win.getBounds(),
      normalBounds: win.getNormalBounds(),
      visible: win.isVisible(),
      content: win.getContentBounds(),
      movable: win.isMovable(),
      resizable: win.isResizable(),
      minimizable: win.isMinimizable(),
      closable: win.isClosable(),
    };
  });
const waitFor = async (read, expected) => {
  const deadline = Date.now() + 10000;
  let value;
  do {
    value = await read();
    if (isDeepStrictEqual(value, expected)) return;
    await setTimeout(100);
  } while (Date.now() < deadline);
  assert.deepEqual(value, expected);
};
const check = (message) => {
  report.checks.push(message);
  console.log(message);
};
const chrome = () =>
  page.evaluate(() => ({
    spacer: document
      .querySelector(".window-bar > .window-controls-space")
      .getBoundingClientRect().width,
    controlsLeft: document
      .querySelector(".window-bar > .app-controls")
      .getBoundingClientRect().left,
  }));
const expectChrome = async (kiosk, label) => {
  // isFullScreen() can change before the Space animation completes. Do not
  // exercise the next control until the native completion event has fired.
  await waitFor(async () => (await state()).settledFullscreen, kiosk);
  assert.equal((await state()).fullscreen, kiosk);
  await page.waitForFunction((kiosk) => {
    const spacer = document
      .querySelector(".window-bar > .window-controls-space")
      .getBoundingClientRect().width;
    const tabsLeft = document
      .querySelector(".window-bar > .app-controls")
      .getBoundingClientRect().left;
    return kiosk
      ? spacer === 0 && tabsLeft === 0
      : spacer >= 88 && Math.abs(tabsLeft - spacer) < 1;
  }, kiosk);
  report.chrome.push({ label, kiosk, ...(await chrome()) });
};

try {
  page = await launch();
  report.boot = await page.evaluate(() => window.pagi.boot(true));
  assert.equal(
    report.boot.escapesReady,
    true,
    "Quit any other demo instance before running this check",
  );
  await waitFor(async () => (await state()).visible, true);
  report.initial = await app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0];
    return {
      bounds: win.getBounds(),
      workArea: screen.getPrimaryDisplay().workArea,
    };
  });
  assert.ok(report.initial.bounds.width <= report.initial.workArea.width);
  assert.ok(report.initial.bounds.height <= report.initial.workArea.height);
  check("The initial native window fits the available display");
  // The initial frame fills the work area. Cocoa can report that frame as
  // zoomed even though it has no earlier, smaller frame to unzoom to.
  // Establish a real normal frame before checking native restoration.
  const targetBounds = await app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0];
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    // Hosted Macs may have only a 1024px display. Keep the fixture entirely
    // on screen and wait for Cocoa's normal frame before entering a Space.
    const width = Math.min(1000, Math.max(900, area.width - 96));
    const height = Math.min(700, Math.max(600, area.height - 96));
    const bounds = {
      x: area.x + Math.floor((area.width - width) / 2),
      y: area.y + Math.floor((area.height - height) / 2),
      width,
      height,
    };
    win.setBounds(bounds);
    win.focus();
    return bounds;
  });
  await waitFor(async () => (await state()).maximized, false);
  await waitFor(async () => (await state()).bounds, targetBounds);
  await waitFor(async () => (await state()).normalBounds, targetBounds);
  const windowed = await state();
  assert.equal(
    windowed.maximized,
    false,
    "Exercise restoration from a normal window",
  );
  report.windowed = windowed;
  await expectChrome(false, "Initial windowed mode");
  await page.screenshot({ path: path.join(output, "windowed.png") });
  assert.equal(windowed.simple, false);
  assert.equal(windowed.fullscreen, false);
  assert.ok(
    windowed.content.y === windowed.bounds.y,
    "Native controls must share the renderer's unified title bar",
  );
  assert.ok(windowed.movable && windowed.resizable && windowed.minimizable);
  assert.equal(
    await app.evaluate(
      ({ globalShortcut }) =>
        globalShortcut.isRegistered("Command+Tab") ||
        globalShortcut.isRegistered("Command+Shift+Tab"),
    ),
    false,
  );
  check(
    "Windowed mode has a unified title bar and native window controls; app-switching shortcuts are not registered",
  );

  await page.keyboard.press("Meta+,");
  await page.getByRole("tab", { name: "Appearance", exact: true }).click();
  await page.getByRole("button", { name: "Enter kiosk", exact: true }).click();
  await waitFor(async () => (await state()).fullscreen, true);
  const fullscreen = await state();
  assert.equal(fullscreen.strictKiosk, false);
  assert.equal(fullscreen.simple, false);
  assert.equal(fullscreen.content.y, fullscreen.bounds.y);
  await expectChrome(true, "Settings enters kiosk");
  await page.screenshot({ path: path.join(output, "kiosk.png") });

  await page.getByRole("button", { name: "Leave kiosk", exact: true }).click();
  await waitFor(async () => (await state()).bounds, windowed.bounds);
  await expectChrome(false, "Settings leaves kiosk");
  assert.ok(
    (await state()).movable &&
      (await state()).resizable &&
      (await state()).minimizable,
  );
  check(
    "Appearance kiosk entry removes the native-control spacer so ONO starts at zero; exit restores bounds, controls, and spacer",
  );

  await page
    .getByRole("button", { name: "Close Settings", exact: true })
    .click();
  const origin = report.boot.fixtureOrigin;
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send("pagi:action", "new-web"),
  );
  await page.locator(".window.focused .address input").fill(`${origin}/form`);
  await page.locator(".window.focused .address input").press("Enter");
  await waitFor(
    () =>
      app.evaluate(({ webContents }) =>
        webContents
          .getAllWebContents()
          .some(
            (w) =>
              w.getType() === "webview" &&
              w.getURL().endsWith("/form") &&
              !w.isLoading(),
          ),
      ),
    true,
  );
  await app.evaluate(async ({ webContents }) => {
    const guest = webContents
      .getAllWebContents()
      .find((w) => w.getType() === "webview" && w.getURL().endsWith("/form"));
    guest.focus();
    await guest.executeJavaScript("document.querySelector('input').focus()");
    guest.insertText("kiosk focus check");
  });
  for (let cycle = 0; cycle < 3; cycle++) {
    // Both entry points use native fullscreen and keep it across app switching.
    await app.evaluate(({ app, BrowserWindow }) => {
      app.focus({ steal: true });
      BrowserWindow.getAllWindows()[0].focus();
    });
    await waitFor(
      () =>
        app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].isFocused(),
        ),
      true,
    );
    assert.equal(
      await page.evaluate(() => window.pagi.shell("enter-kiosk")),
      true,
    );
    await waitFor(async () => (await state()).fullscreen, true);
    assert.equal((await state()).simple, false);
    await expectChrome(true, `Shell kiosk entry ${cycle + 1}`);
    // Exercise the app-deactivation listener deterministically. Native app
    // switching is verified separately through the packaged app's UI.
    await app.evaluate(({ app }) => app.emit("did-resign-active", {}));
    assert.equal((await state()).fullscreen, true);
    assert.deepEqual(
      await app.evaluate(({ globalShortcut }) => [
        globalShortcut.isRegistered("CommandOrControl+Q"),
        globalShortcut.isRegistered("CommandOrControl+Shift+E"),
      ]),
      [false, false],
    );
    await expectChrome(true, `App deactivation keeps fullscreen ${cycle + 1}`);
    await app.evaluate(({ app }) => app.emit("did-become-active", {}));
    assert.deepEqual(
      await app.evaluate(({ globalShortcut }) => [
        globalShortcut.isRegistered("CommandOrControl+Q"),
        globalShortcut.isRegistered("CommandOrControl+Shift+E"),
      ]),
      [true, true],
    );
    await page.evaluate(() => window.pagi.shell("exit-kiosk"));
    await waitFor(async () => (await state()).fullscreen, false);
    await waitFor(async () => (await state()).bounds, windowed.bounds);
    await expectChrome(false, `Explicit fullscreen exit ${cycle + 1}`);
    assert.equal((await state()).simple, false);
  }
  assert.equal(
    await app.evaluate(async ({ webContents }) =>
      webContents
        .getAllWebContents()
        .find((w) => w.getType() === "webview" && w.getURL().endsWith("/form"))
        .executeJavaScript("document.querySelector('input').value"),
    ),
    "kiosk focus check",
  );
  check(
    "Three fullscreen cycles preserve mode on app deactivation, release other apps' shortcuts, restore them on activation, and retain bounds and guest input",
  );

  assert.equal(
    await app.evaluate(({ globalShortcut }) =>
      globalShortcut.isRegistered("CommandOrControl+Shift+E"),
    ),
    true,
  );
  await page.evaluate(() => window.pagi.shell("enter-kiosk"));
  await expectChrome(true, "Kiosk before guest shortcut escape");
  await app.evaluate(async ({ webContents }) => {
    const guest = webContents
      .getAllWebContents()
      .find(
        (contents) =>
          contents.getType() === "webview" &&
          contents.getURL().endsWith("/form"),
      );
    guest.focus();
    await guest.executeJavaScript("document.querySelector('input').focus()");
    guest.sendInputEvent({
      type: "keyDown",
      keyCode: "E",
      modifiers: ["meta", "shift"],
    });
    guest.sendInputEvent({
      type: "keyUp",
      keyCode: "E",
      modifiers: ["meta", "shift"],
    });
  });
  await waitFor(async () => (await state()).fullscreen, false);
  await waitFor(async () => (await state()).bounds, windowed.bounds);
  await expectChrome(false, "Guest shortcut escape");
  check(
    "The registered Cmd+Shift+E escape works through guest input and restores the windowed spacer",
  );

  await page.evaluate(() => window.pagi.shell("enter-kiosk"));
  await expectChrome(true, "Kiosk before renderer reload");
  await page.reload();
  await page.waitForSelector('[data-fonts-ready="true"]');
  assert.equal((await state()).simple, false);
  assert.equal((await state()).fullscreen, true);
  await expectChrome(true, "Renderer reload while kiosk");
  await page.screenshot({ path: path.join(output, "kiosk-after-reload.png") });
  await page.evaluate(() => window.pagi.shell("exit-kiosk"));
  await waitFor(async () => (await state()).bounds, windowed.bounds);
  await expectChrome(false, "Shell exits kiosk after renderer reload");
  check(
    "Reloading the renderer while in kiosk initializes tabs at the left edge and subsequent exit restores the spacer",
  );

  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setFullScreen(true),
  );
  await waitFor(async () => (await state()).fullscreen, true);
  assert.equal((await state()).simple, false);
  await expectChrome(true, "Native macOS fullscreen hides the controls spacer");
  await page.screenshot({ path: path.join(output, "native-fullscreen.png") });
  await page.reload();
  await page.waitForSelector('[data-fonts-ready="true"]');
  await expectChrome(true, "Renderer reload while native fullscreen");
  assert.equal(
    await page.evaluate(() => window.pagi.shell("exit-kiosk")),
    true,
  );
  await waitFor(async () => (await state()).bounds, windowed.bounds);
  await waitFor(async () => (await state()).resizable, true);
  await expectChrome(false, "Exit native macOS fullscreen");
  check(
    "Native macOS fullscreen and renderer reload reclaim the controls spacer; the same exit restores the window from either entry point",
  );

  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].maximize(),
  );
  await waitFor(async () => (await state()).maximized, true);
  const maximizedBounds = (await state()).bounds;
  await page.evaluate(() => window.pagi.shell("enter-kiosk"));
  await expectChrome(true, "Fullscreen from a maximized window");
  await page.evaluate(() => window.pagi.shell("exit-kiosk"));
  await expectChrome(false, "Exit to a maximized window");
  await waitFor(async () => (await state()).maximized, true);
  await waitFor(async () => (await state()).bounds, maximizedBounds);
  check(
    "Fullscreen exit retains a previously maximized window's zoom state and bounds",
  );

  // Native red-button Cancel/Save is checked through macOS UI automation,
  // separately from this inspector-driven harness; see the evidence README.
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await app.close();
  app = undefined;

  page = await launch(true);
  assert.equal(
    (await page.evaluate(() => window.pagi.boot())).escapesReady,
    false,
  );
  assert.equal(
    await page.evaluate(() => window.pagi.shell("enter-kiosk")),
    true,
  );
  await waitFor(async () => (await state()).fullscreen, true);
  assert.equal((await state()).simple, false);
  await expectChrome(
    true,
    "Native fullscreen does not depend on global shortcut registration",
  );
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setFullScreen(false),
  );
  await waitFor(async () => (await state()).fullscreen, false);
  await expectChrome(false, "Native exit works without ONO global shortcuts");
  check(
    "Native fullscreen entry and exit remain available if optional ONO global shortcuts cannot register",
  );
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.failure = String(error.stack || error);
  if (page) {
    report.failureChrome = await chrome().catch(() => null);
    report.failureWindow = await state().catch(() => null);
    console.error("Native window state:", JSON.stringify(report.failureWindow));
    await page
      .screenshot({ path: path.join(output, "failure.png"), timeout: 5000 })
      .catch(() => {});
  }
  console.error(report.failure);
  throw error;
} finally {
  await writeFile(
    path.join(output, "report.json"),
    JSON.stringify(report, null, 2),
  );
  // Failure cleanup must not wait on the very unsaved-document flow under test.
  // This process owns only the temporary profile and fixture files above.
  if (app) {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await app.close();
  }
  console.log(`Evidence: ${output}`);
}
