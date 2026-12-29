// Fixed self-check for a sealed binary. No runtime debugger, remote commands,
// profile dumps or real credentials. Only called for hidden disposable checks.
import {
  app,
  Menu,
  session,
  utilityProcess,
  type BrowserWindow,
} from "electron";
import assert from "node:assert/strict";
import { join } from "node:path";
import sharp from "sharp";

export async function checkRelease(win: BrowserWindow, shellURL: string) {
  function hidden() {
    assert.ok(
      !win.isVisible() &&
        !win.isFocused() &&
        !win.isFullScreen() &&
        !win.isFullScreenable(),
    );
    assert.equal(win.webContents.getURL(), shellURL);
  }
  hidden();
  await win.webContents.executeJavaScript(`(async () => {
    for(let i=0; i<300; i++) {
      const skip = [...document.querySelectorAll(".welcome-tour button")].find(b => b.textContent.includes("Skip tour"));
      if (skip) skip.click();
      if (document.querySelector('[data-fonts-ready="true"]') &&
          document.querySelector('[aria-label="ONO menu"]') && document.title === "ONO") return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error("ONO desktop not ready");
  })()`);
  // Require the real agent storage path to be usable across both launches.
  const threadId = await win.webContents.executeJavaScript(
    '(async () => { const {threadId} = await window.pagi.intelligence({action:"workspace-agent",workspaceId:"hq"}); const t = await window.pagi.intelligence({action:"thread",workspaceId:"hq",threadId}); return t.id; })()',
  );
  assert.match(threadId, /^workspace-[a-f0-9]{40}$/);
  const cookies = session.fromPartition("persist:pagi-os").cookies;
  const url = "https://ono.invalid";
  const name = "ono_release_fixture";
  const restored = (await cookies.get({ url, name })).some(
    (c) => c.value === "synthetic-only",
  );
  await cookies.set({
    url,
    name,
    value: "synthetic-only",
    secure: true,
    expirationDate: Date.now() / 1000 + 600,
  });
  await cookies.flushStore();
  const images = await checkHelpers();
  hidden();
  return {
    threadId,
    restored,
    images,
    runtime: {
      arch: process.arch,
      version: app.getVersion(),
      name: app.getName(),
      title: win.getTitle(),
      appMenu: Menu.getApplicationMenu()?.items[0].label,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
    },
  };
}
async function checkHelpers() {
  const bytes = await sharp({
    create: { width: 100, height: 100, channels: 4, background: "#438876" },
  })
    .png()
    .toBuffer();
  async function worker(name: string, message: object, expected: string) {
    return new Promise<{ png: Uint8Array; runId: string }>(
      (resolve, reject) => {
        const child = utilityProcess.fork(
          join(app.getAppPath(), "out/main", name),
          [],
          {
            execArgv: [],
            env: {
              PATH: process.env.PATH ?? "",
              HOME: process.env.HOME ?? "",
              TMPDIR: process.env.TMPDIR ?? "",
            },
            stdio: "ignore",
          },
        );
        const timer = setTimeout(() => {
          child.kill();
          reject(Error("Worker timed out: " + name));
        }, 20000);
        child.once("spawn", () => child.postMessage(message));
        child.on("message", (response) => {
          if (response.type !== expected && response.type !== "error") return;
          clearTimeout(timer);
          child.kill();
          response.type === expected
            ? resolve(response)
            : reject(Error("Worker failed: " + name));
        });
        child.once("exit", () => {
          clearTimeout(timer);
          reject(Error("Worker exited before responding: " + name));
        });
      },
    );
  }
  const banner = await worker(
    "banner-worker.js",
    {
      bytes,
      operations: {
        width: 128,
        height: 64,
        crop: { x: 0, y: 0, width: 1, height: 1 },
        blackOverlay: 0.5,
        title: "ONO",
      },
    },
    "result",
  );
  const metadata = await sharp(Buffer.from(banner.png)).metadata();
  // Empty credentials cause validation failure before any provider request.
  const pi = await worker(
    "pi-worker.js",
    {
      type: "start",
      runId: "compatibility",
      selection: { provider: "anthropic", model: "claude-sonnet-5" },
      key: "",
      messages: [],
      tools: [],
      instructions: "",
    },
    "failed",
  );
  return {
    width: metadata.width,
    height: metadata.height,
    format: metadata.format,
    piWorkerResponded: pi.runId === "compatibility",
    sharp: sharp.versions.sharp,
    vips: sharp.versions.vips,
  };
}
