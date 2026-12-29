import { _electron as electron } from "playwright";
import { openTestDesktop } from "./open-test-desktop.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
const output = path.resolve("evidence/m1");
await mkdir(output, { recursive: true });
const report = { date: new Date().toISOString(), checks: [], errors: [] };
let app;
try {
  app = await electron.launch({
    args: ["."],
    env: {
      ...process.env,
      PAGI_RUNTIME_DIR: path.resolve(".pagi-runtime/check"),
    },
    timeout: 30000,
  });
  const page = await app.firstWindow();
  await openTestDesktop(page);
  page.on("pageerror", (e) => report.errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") report.errors.push(m.text());
  });
  await page.waitForSelector('[data-fonts-ready="true"]', { timeout: 20000 });
  report.boot = await page.evaluate(() => window.pagi.boot());
  report.fonts = await page.evaluate(() =>
    [...document.fonts].map((f) => ({
      family: f.family,
      status: f.status,
      weight: f.weight,
    })),
  );
  report.checks.push("Shell loaded with both bundled variable fonts");
  await page.screenshot({ path: path.join(output, "empty-neutral.png") });
  await page.getByText("Open browser check", { exact: true }).click();
  await page.waitForFunction(
    () => document.querySelectorAll("webview").length === 5,
  );
  await page.waitForTimeout(12000);
  report.guests = await app.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .filter((w) => w.getType() === "webview")
      .map((w) => ({
        id: w.id,
        url: w.getURL(),
        loading: w.isLoading(),
        sandbox: w.getLastWebPreferences().sandbox,
        nodeIntegration: w.getLastWebPreferences().nodeIntegration,
        contextIsolation: w.getLastWebPreferences().contextIsolation,
      })),
  );
  assert.equal(report.guests.length, 5);
  assert.ok(
    report.guests.every(
      (g) => g.sandbox && !g.nodeIntegration && g.contextIsolation,
    ),
  );
  const read = await page.evaluate(async () => {
    const views = [...document.querySelectorAll("webview")];
    const view = views.find((v) => v.getURL().endsWith("/auth"));
    const id = view.dataset.windowId;
    const snapshot = await window.pagi.readPage({
      workspaceId: "hq",
      windowId: id,
    });
    const bytes = await window.pagi.imageBytes({
      workspaceId: "hq",
      windowId: id,
      navigationId: snapshot.navigationId,
      candidateId: snapshot.images[0].id,
    });
    return { snapshot, bytes };
  });
  assert.ok(read.bytes.bytes > 100);
  report.authImage = read;
  report.checks.push(
    "Five sandboxed live guests; authenticated source bytes extracted through guest session",
  );
  report.scopeRejected = await page.evaluate(async () => {
    try {
      await window.pagi.readPage({
        workspaceId: "other",
        windowId: document.querySelector("webview").dataset.windowId,
      });
      return false;
    } catch {
      return true;
    }
  });
  assert.equal(report.scopeRejected, true);
  await page.screenshot({ path: path.join(output, "five-pages-neutral.png") });
  // Drive the real guest input event path, not host synthetic keyboard events.
  const form = report.guests.find((g) => g.url.endsWith("/form"));
  await app.evaluate(async ({ webContents }, id) => {
    const g = webContents.fromId(id);
    g.focus();
    await g.executeJavaScript(`document.querySelector('input').focus()`);
    g.insertText("alpha beta");
    g.sendInputEvent({ type: "keyDown", keyCode: "Left", modifiers: ["meta"] });
    g.sendInputEvent({ type: "keyUp", keyCode: "Left", modifiers: ["meta"] });
  }, form.id);
  report.input = await app.evaluate(
    async ({ webContents }, id) =>
      webContents
        .fromId(id)
        .executeJavaScript(
          `({value:document.querySelector('input').value,selection:document.querySelector('input').selectionStart})`,
        ),
    form.id,
  );
  assert.equal(report.input.value, "alpha beta");
  assert.equal(report.input.selection, 0);
  await app.evaluate(({ webContents }, id) => {
    const g = webContents.fromId(id);
    g.sendInputEvent({ type: "keyDown", keyCode: "k", modifiers: ["meta"] });
    g.sendInputEvent({ type: "keyUp", keyCode: "k", modifiers: ["meta"] });
  }, form.id);
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "Command",
  );
  report.checks.push(
    "Guest Cmd+Left preserves caret edit; guest Cmd+K reaches shared command field",
  );
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+,");
  await page.waitForSelector(".settings-content");
  for (const theme of ["terminal", "daylight", "aurora", "neutral"]) {
    await page.locator(`[data-theme-choice="${theme}"]`).click();
    await page.waitForTimeout(300);
    const count = await page.locator("webview").count();
    assert.equal(count, 5);
    await page.screenshot({ path: path.join(output, `theme-${theme}.png`) });
  }
  report.checks.push("Four themes switch with all five guests still mounted");
  await page.keyboard.press("Meta+w");
  await page.locator(".tab").first().click();
  report.memoryBefore = await app.evaluate(({ app }) =>
    app.getAppMetrics().map((m) => ({ type: m.type, memory: m.memory })),
  );
  await page.evaluate(() => {
    window.__frames = [];
    let last = performance.now();
    window.__record = true;
    function tick(now) {
      if (window.__record) {
        window.__frames.push(now - last);
        last = now;
        requestAnimationFrame(tick);
      }
    }
    requestAnimationFrame(tick);
  });
  console.log("Running 30 traversal/fullscreen cycles…");
  for (let cycle = 0; cycle < 30; cycle++) {
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Meta+Alt+ArrowRight");
      await page.waitForTimeout(110);
    }
    await page.keyboard.press("Meta+Enter");
    await page.waitForTimeout(150);
    await page.keyboard.press("Meta+Enter");
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Meta+Alt+ArrowLeft");
      await page.waitForTimeout(110);
    }
  }
  report.frames = await page.evaluate(() => {
    window.__record = false;
    const f = window.__frames.slice(2).sort((a, b) => a - b);
    return {
      samples: f.length,
      median: f[Math.floor(f.length * 0.5)],
      p95: f[Math.floor(f.length * 0.95)],
      max: Math.max(...f),
      over33: f.filter((x) => x > 33.4).length,
    };
  });
  report.memoryAfter = await app.evaluate(({ app }) =>
    app.getAppMetrics().map((m) => ({ type: m.type, memory: m.memory })),
  );
  assert.equal(await page.locator("webview").count(), 5);
  report.checks.push(
    "30 complete traverse/fullscreen cycles finished; frame and memory observations recorded",
  );
  await page.screenshot({ path: path.join(output, "after-cycles.png") });
  report.nativeLimitations = [
    "No physical trackpad/IME session exercised by this automated check",
    "Kiosk mouse-to-edge, escape while unresponsive and packaged metadata require separate checks",
    "Frame pacing from shell RAF is not a compositor tear measurement",
  ];
} catch (e) {
  report.failure = e.stack;
  console.error(e);
  process.exitCode = 1;
} finally {
  await writeFile(
    path.join(output, "automated.json"),
    JSON.stringify(report, null, 2),
  );
  if (app) await app.close();
}
