// Actual ONO settings -> main process -> Pi utility worker -> local HTTP fixture.
// No model download, real account, cloud request, personal profile or system Keychain.
// node scripts/check-lmstudio.mjs [ZIP-extracted executable]
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { openTestDesktop } from "./open-test-desktop.mjs";

const root = await mkdtemp("/tmp/ono-lmstudio-ui-");
const runtime = join(root, "runtime"),
  content = join(root, "content");
await mkdir(runtime);
await mkdir(content);
const modelId = "qwen/qwen3.6-35b-a3b";
const report = {
  at: new Date().toISOString(),
  checkSourceCommit: execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim(),
  executable: process.argv[2]
    ? resolve(process.argv[2])
    : "Repository Electron / out/main/index.js",
  scope:
    "Real hidden ONO and Pi runtime with simulated local model HTTP responses; actual Qwen weights, hardware performance, real Keychain and physical keyboard are unverified.",
  checks: [],
  errors: [],
  screenshots: [],
  passed: false,
};
const check = (name) => {
  report.checks.push(name);
  console.log("PASS", name);
};
let behavior = "tools",
  offline = false,
  calls = 0,
  denied = false,
  stopped = false;
const server = createServer(async (req, res) => {
  if (offline) {
    res.writeHead(503);
    res.end("{}");
    return;
  }
  res.setHeader("Content-Type", "application/json");
  if (req.url === "/v1/models") {
    res.end(
      JSON.stringify({ data: [{ id: "embedding-fixture" }, { id: modelId }] }),
    );
    return;
  }
  if (req.url === "/api/v1/models") {
    res.end(
      JSON.stringify({
        models: [
          { key: "embedding-fixture", type: "embedding" },
          {
            key: modelId,
            type: "llm",
            display_name: "Qwen3.6 35B-A3B",
            loaded_instances: [
              { id: modelId, config: { context_length: 32768 } },
            ],
            max_context_length: 262144,
            capabilities: { vision: false, trained_for_tool_use: true },
          },
        ],
      }),
    );
    return;
  }
  assert.equal(req.url, "/v1/chat/completions");
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  assert.equal(body.model, modelId);
  assert.equal(req.headers.authorization, undefined);
  calls++;
  const result = body.messages.filter((m) => m.role === "tool").at(-1);
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const emit = (delta, finish_reason = null) =>
    res.write(
      `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", model: modelId, choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
  if (behavior === "stop") {
    res.on("close", () => {
      stopped = true;
    });
    emit({ role: "assistant", content: "Partial local response" });
    return;
  }
  const offered = body.tools?.some((t) => t.function?.name === "file_read");
  if (!result) {
    if (behavior === "denied") {
      assert.equal(offered, false);
      denied = true;
    } else assert.equal(offered, true);
    emit(
      {
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: "local_fixture_read",
            type: "function",
            function: { name: "file_read", arguments: '{"path":"hello.txt"}' },
          },
        ],
      },
      "tool_calls",
    );
  } else {
    if (behavior === "denied")
      assert.ok(!result.content.includes("Hello from the workspace"));
    else
      assert.equal(JSON.parse(result.content).text, "Hello from the workspace");
    emit(
      {
        role: "assistant",
        content:
          behavior === "denied"
            ? "Unavailable tool was blocked."
            : "Read hello.txt. Finished locally.",
      },
      "stop",
    );
  }
  res.write(
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 300, completion_tokens: 25, total_tokens: 325 } })}\n\n`,
  );
  res.end("data: [DONE]\n\n");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
await writeFile(
  join(runtime, "workspaces-v1.json"),
  JSON.stringify({
    version: 4,
    theme: "dropbox",
    activeWorkspaceId: "hq",
    navigationMode: "workspace",
    sidebarWidth: 280,
    expandedWorkspaceIds: ["hq"],
    workspaces: [
      {
        id: "hq",
        title: "Local fixture",
        icon: "home",
        layoutMode: "full",
        focusIndex: -1,
        windows: [],
      },
    ],
  }),
);
let app, page, deadline;
const intel = (input) =>
  page.evaluate((input) => window.pagi.intelligence(input), {
    workspaceId: "hq",
    ...input,
  });
async function until(read, predicate = Boolean, timeout = 15_000) {
  const end = Date.now() + timeout;
  do {
    const result = await read();
    if (predicate(result)) return result;
    await new Promise((r) => setTimeout(r, 60));
  } while (Date.now() < end);
  throw Error("Local model check timed out");
}
async function action(name) {
  await app.evaluate(
    ({ BrowserWindow }, name) =>
      BrowserWindow.getAllWindows()[0].webContents.send("pagi:action", name),
    name,
  );
}
async function hidden() {
  const result = await app.evaluate(({ BrowserWindow }) => ({
    events: globalThis.__localVisible,
    allHidden: BrowserWindow.getAllWindows().every(
      (w) => !w.isVisible() && !w.isFocused() && !w.isFullScreen(),
    ),
  }));
  assert.deepEqual(result.events, []);
  assert.equal(result.allHidden, true);
}
async function launch() {
  const env = {
    ...process.env,
    ONO_RUNTIME_DIR: runtime,
    ONO_CONTENT_DIR: content,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({
    ...(process.argv[2] ? { executablePath: resolve(process.argv[2]) } : {}),
    args: [
      ...(process.argv[2] ? [] : ["."]),
      "--ono-background-check",
      "--use-mock-keychain",
    ],
    env,
    timeout: 20000,
  });
  const child = app.process();
  deadline = setTimeout(() => child.kill("SIGKILL"), 120000);
  await app.evaluate(({ app, BrowserWindow }) => {
    globalThis.__localVisible = [];
    const watch = (w) => {
      if (w.isVisible() || w.isFocused() || w.isFullScreen())
        globalThis.__localVisible.push("initial-visible");
      for (const event of ["show", "focus", "enter-full-screen"])
        w.on(event, () => globalThis.__localVisible.push(event));
    };
    BrowserWindow.getAllWindows().forEach(watch);
    app.on("browser-window-created", (_e, w) => watch(w));
  });
  page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setMinimumSize(600, 600);
    w.setSize(1200, 1000);
  });
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => report.errors.push(e.message));
  await openTestDesktop(page);
  await page.waitForSelector('[data-fonts-ready="true"]');
  await hidden();
  report.version = await app.evaluate(({ app }) => app.getVersion());
}
async function stop() {
  if (!app) return;
  const current = app;
  app = undefined;
  page = undefined;
  clearTimeout(deadline);
  const child = current.process();
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once("exit", r));
  let forced = false;
  const kill = setTimeout(() => {
    forced = true;
    child.kill("SIGKILL");
  }, 2500);
  void current.evaluate(({ app }) => app.quit()).catch(() => {});
  await exited;
  clearTimeout(kill);
  assert.equal(forced, false);
  assert.equal(child.exitCode, 0);
}
async function newAgent() {
  const previous = await page
    .locator(".window.focused")
    .getAttribute("data-id")
    .catch(() => null);
  await action("new-thread");
  const id = await until(
    () =>
      page
        .locator(".window.focused")
        .getAttribute("data-id")
        .catch(() => null),
    (id) => id && id !== previous,
  );
  const descriptor = await until(async () => {
    const saved = (await page.evaluate(() => window.pagi.loadState())).state;
    return saved.workspaces
      .flatMap((w) => w.windows)
      .find((w) => w.id === id && w.refId);
  });
  return descriptor.refId;
}
async function prompt(text, id) {
  await page.locator(".window.focused .agent-prompt textarea").fill(text);
  await page
    .locator(".window.focused")
    .getByRole("button", { name: "Send message", exact: true })
    .click();
  return until(
    () => intel({ action: "thread", threadId: id }),
    (t) => ["done", "failed", "cancelled", "interrupted"].includes(t.state),
    25000,
  );
}
try {
  await launch();
  await action("settings");
  await page.getByRole("tab", { name: "Intelligence", exact: true }).click();
  await page.getByRole("tab", { name: "Local AI", exact: true }).click();
  await page.getByLabel("Local server address", { exact: true }).fill(baseUrl);
  await page
    .getByRole("button", {
      name: "Test connection & refresh models",
      exact: true,
    })
    .click();
  await page
    .getByRole("status")
    .filter({ hasText: "Connected · 1 language model available" })
    .waitFor();
  const options = await page
    .getByLabel("Local model", { exact: true })
    .locator("option")
    .allTextContents();
  assert.equal(options.length, 1);
  assert.match(options[0], /Qwen3.6 35B-A3B/);
  assert.equal((await intel({ action: "settings" })).provider, "anthropic");
  await page
    .getByRole("button", { name: "Use for new agents", exact: true })
    .click();
  await until(
    () => intel({ action: "settings" }),
    (s) => s.provider === "lmstudio",
  );
  check(
    "Real settings discover Qwen, exclude embeddings and explicitly select local inference without an API key",
  );
  for (const [width, height] of [
    [1200, 1000],
    [660, 850],
  ]) {
    await app.evaluate(
      ({ BrowserWindow }, size) =>
        BrowserWindow.getAllWindows()[0].setSize(...size),
      [width, height],
    );
    for (const theme of [
      "neutral",
      "terminal",
      "daylight",
      "aurora",
      "eink",
      "dropbox",
    ]) {
      const layout = await page.evaluate((theme) => {
        document
          .querySelector("[data-theme]")
          .setAttribute("data-theme", theme);
        const el = document.querySelector(".local-model-settings");
        return {
          overflow: el.scrollWidth > el.clientWidth + 1,
          background: getComputedStyle(el.querySelector("input"))
            .backgroundColor,
        };
      }, theme);
      assert.equal(layout.overflow, false);
      const name = `settings-${theme}-${width}.png`;
      await page
        .locator(".settings-dialog")
        .screenshot({ path: join(root, name) });
      report.screenshots.push(name);
    }
  }
  check("Local settings fit two window sizes across six themes");
  await page
    .getByRole("button", { name: "Close Settings", exact: true })
    .click();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1200, 1000),
  );
  const folder = await page.evaluate(() =>
    window.pagi.folder({ action: "info", workspaceId: "hq" }),
  );
  await page.evaluate(
    (token) =>
      window.pagi.folder({
        action: "write",
        workspaceId: "hq",
        token,
        path: "hello.txt",
        text: "Hello from the workspace",
        expected: null,
      }),
    folder.token,
  );
  const id = await newAgent();
  const done = await prompt("Read hello.txt with file_read, then finish.", id);
  assert.equal(done.state, "done");
  assert.equal(done.selection.provider, "lmstudio");
  assert.ok(
    done.messages.some(
      (m) => m.role === "assistant" && m.text.includes("Finished locally"),
    ),
  );
  assert.ok(calls >= 2);
  assert.equal(done.usage.estimatedCost, 0);
  check(
    "Actual agent prompt streams through the packaged Pi worker, reads a permitted workspace file and finishes locally",
  );
  await intel({
    action: "select-provider",
    provider: "anthropic",
    model: "claude-sonnet-5",
  });
  const switching = await newAgent();
  await page
    .locator(".window.focused")
    .getByRole("button", { name: "Agent details", exact: true })
    .click();
  await page
    .locator(".window.focused")
    .getByRole("button", { name: "Choose connection and model", exact: true })
    .click();
  const picker = page.getByRole("dialog", {
    name: "Connection and model",
    exact: true,
  });
  await picker
    .getByLabel("Agent connection", { exact: true })
    .selectOption("lmstudio");
  await until(
    () => intel({ action: "thread", threadId: switching }),
    (t) => t.pendingSelection?.provider === "lmstudio",
  );
  assert.equal(
    await picker.getByLabel("Agent model", { exact: true }).inputValue(),
    modelId,
  );
  await picker
    .getByRole("button", { name: "Refresh local models", exact: true })
    .click();
  await until(() =>
    picker
      .getByRole("button", { name: "Refresh local models", exact: true })
      .isEnabled(),
  );
  await picker
    .getByRole("button", { name: "Close model selection", exact: true })
    .click();
  await intel({
    action: "select-provider",
    provider: "lmstudio",
    model: modelId,
  });
  check(
    "An existing agent can switch from a cloud choice to the discovered local model and refresh its model list",
  );
  const permissions = await intel({ action: "permissions" });
  await intel({
    action: "set-permissions",
    permissions: { ...permissions.values, files: "none" },
    permissionRevision: permissions.revision,
  });
  behavior = "denied";
  const blocked = await newAgent();
  const deniedDone = await prompt("Try to read hello.txt.", blocked);
  assert.equal(deniedDone.state, "done");
  assert.equal(denied, true);
  check(
    "Workspace file permissions still remove the tool; an attempted unoffered tool exposes no file content",
  );
  behavior = "stop";
  const stopping = await newAgent();
  await page
    .locator(".window.focused .agent-prompt textarea")
    .fill("Continue slowly.");
  await page
    .locator(".window.focused")
    .getByRole("button", { name: "Send message", exact: true })
    .click();
  await until(
    () => intel({ action: "thread", threadId: stopping }),
    (t) => t.liveText?.includes("Partial local response"),
  );
  await page
    .locator(".window.focused")
    .getByRole("button", { name: "Stop run", exact: true })
    .click();
  await until(
    () => intel({ action: "thread", threadId: stopping }),
    (t) => t.state === "cancelled",
  );
  await until(() => stopped);
  check("Stop in the actual agent window terminates the local stream");
  offline = true;
  const unavailable = await newAgent();
  const failed = await prompt(
    "Answer while server is unavailable.",
    unavailable,
  );
  assert.ok(["failed", "interrupted"].includes(failed.state));
  assert.match(JSON.stringify(failed), /local server/i);
  check(
    "Unavailable local server produces an actionable error without selecting a cloud provider",
  );
  offline = false;
  await hidden();
  await stop();
  await launch();
  const settings = await intel({ action: "settings" });
  assert.equal(settings.provider, "lmstudio");
  assert.equal(settings.model, modelId);
  assert.equal(settings.local.baseUrl, baseUrl);
  assert.equal(settings.local.tokenConfigured, false);
  assert.equal(settings.local.models[0].id, modelId);
  const restored = await intel({ action: "thread", threadId: id });
  assert.equal(restored.selection.provider, "lmstudio");
  assert.equal(restored.state, "done");
  assert.ok(
    restored.messages.some((m) => m.text?.includes("Finished locally")),
  );
  await hidden();
  await stop();
  check(
    "Normal quit and relaunch preserve local selection, model catalog and completed conversation",
  );
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  await page?.screenshot({ path: join(root, "failure.png") }).catch(() => {});
  report.error = String(error.stack || error);
  process.exitCode = 1;
} finally {
  await stop().catch(() => {
    report.cleanupFailed = true;
    process.exitCode = 1;
  });
  clearTimeout(deadline);
  server.closeAllConnections();
  server.close();
  await writeFile(join(root, "report.json"), JSON.stringify(report, null, 2));
  console.log("Report:", join(root, "report.json"));
}
