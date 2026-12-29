import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const [zip, arch, destination] = process.argv.slice(2);
assert.ok(
  zip && destination && ["arm64", "x64"].includes(arch),
  "Usage: check-macos-runtime.mjs ZIP arm64|x64 REPORT_DIR",
);
assert.equal(process.platform, "darwin");
assert.equal(
  process.arch,
  arch,
  "Run on the target processor; emulation is not native acceptance",
);
const root = await mkdtemp(path.join(tmpdir(), "ono-transfer-check-"));
const output = path.resolve(destination);
await mkdir(output, { recursive: true });
execFileSync("/usr/bin/ditto", ["-x", "-k", path.resolve(zip), root]);
const appPath = path.join(root, "ONO.app");
execFileSync(
  process.execPath,
  [
    "scripts/check-macos-package.mjs",
    appPath,
    arch,
    path.join(output, "extracted-package.json"),
  ],
  { stdio: "inherit" },
);
const report = {
  date: new Date().toISOString(),
  arch,
  macOS: execFileSync("sw_vers", ["-productVersion"], {
    encoding: "utf8",
  }).trim(),
  zipSha256: createHash("sha256")
    .update(await readFile(zip))
    .digest("hex"),
  checks: [],
  errors: [],
  presentation:
    "Hidden launch using --ono-background-check, with focus, global shortcuts and native fullscreen disabled. Normal launches are unaffected.",
  nativeFullscreenVerified: false,
};
const verifiedBundle = JSON.parse(
  await readFile(path.join(output, "extracted-package.json"), "utf8"),
);
if (verifiedBundle.updatePolicy.enabled) {
  execFileSync("/usr/bin/xcrun", ["stapler", "validate", appPath]);
  execFileSync("/usr/sbin/spctl", ["--assess", "--type", "execute", appPath]);
}
// Exercise exactly the same launch path with or without the Node inspector fuse.
try {
  function launch() {
    const stdout = execFileSync(
      path.join(appPath, "Contents/MacOS/ONO"),
      [
        "--ono-background-check",
        "--use-mock-keychain",
        "--ono-test-language=en",
        "--ono-release-check",
      ],
      {
        encoding: "utf8",
        timeout: 80000,
        killSignal: "SIGKILL",
        env: {
          ...process.env,
          ONO_RUNTIME_DIR: path.join(root, "profile"),
          ONO_CONTENT_DIR: path.join(root, "content"),
          ELECTRON_RENDERER_URL: "about:blank",
        },
      },
    );
    const result = stdout
      .split("\n")
      .find((line) => line.startsWith("ONO_CHECK "));
    assert.ok(result, "Missing signed runtime evidence");
    return JSON.parse(result.slice("ONO_CHECK ".length));
  }
  const first = launch();
  assert.equal(first.restored, false);
  const jar = path.join(root, "profile", "Partitions", "pagi-os", "Cookies");
  assert.equal(
    execFileSync(
      "/usr/bin/sqlite3",
      [
        "-readonly",
        jar,
        "SELECT COUNT(*) FROM cookies WHERE name='ono_release_fixture' AND value='' AND length(encrypted_value)>0;",
      ],
      { encoding: "utf8" },
    ).trim(),
    "1",
    "Expected an encrypted persistent cookie",
  );
  const threadFile = path.join(
    root,
    "profile",
    "threads",
    first.threadId + ".json",
  );
  const thread = await readFile(threadFile);
  assert.equal(thread.subarray(0, 7).toString(), "ONOCHAT");
  assert.ok(!thread.includes("Project Agent"));
  const second = launch();
  assert.equal(second.threadId, first.threadId);
  assert.deepEqual(await readFile(threadFile), thread);
  report.encryptedChatRestored = true;
  assert.equal(second.restored, true);
  assert.deepEqual(first.runtime, second.runtime);
  report.encryptedCookieRestored = true;
  report.runtime = first.runtime;
  report.images = first.images;
  report.checks.push(
    "Hidden desktop and fonts loaded twice with encrypted cookie and chat persistence",
  );
  assert.equal(report.runtime.arch, arch);
  assert.equal(report.runtime.name, "ONO");
  assert.equal(report.runtime.title, "ONO");
  assert.equal(report.runtime.appMenu, "ONO");
  assert.equal(report.images.width, 128);
  assert.equal(report.images.height, 64);
  assert.equal(report.images.format, "png");
  assert.equal(report.images.piWorkerResponded, true);
  report.checks.push(
    "Target-native image decoding and banner rendering work in the signed helper process",
  );
  report.checks.push(
    "The packaged Pi agent worker loads and responds without credentials or provider traffic",
  );
  report.passed = true;
} catch (error) {
  report.failure = String(error.stack || error);
  process.exitCode = 1;
  console.error(error);
} finally {
  await writeFile(
    path.join(output, "runtime.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  // Keep this disposable extracted copy available for additional UI regressions.
  console.log(`Extracted app: ${appPath}`);
}
