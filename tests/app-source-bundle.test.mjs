import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  createAppSourceBundle,
  inspectAppSourceBundle,
  isAppSourcePath,
} from "../scripts/app-source-bundle.mjs";

test("application source allowlist excludes private and generated material", () => {
  for (const file of [
    "src/main/index.ts",
    "tests/fixture.ts",
    "scripts/pack-macos.mjs",
    "assets/gestures/hand_landmarker.task",
    "assets/third-party/bridge/source.tar.gz",
    "LICENSE",
  ])
    assert.equal(isAppSourcePath(file), true, file);
  for (const file of [
    "website/index.html",
    "planning/secret.md",
    "evidence/report.json",
    "experiments/source.ts",
    "node_modules/pkg/index.js",
    ".ono-signing.json",
    ".git/config",
    "release/ONO.zip",
    "_LatestVersion/ONO.zip",
    "src/.env",
    "src/../credentials",
    "src/keys.p12",
    "assets/third-party/1password.crx",
    "/src/main.ts",
    "src/a\nsecret",
    "src/node_modules/pkg.js",
  ])
    assert.equal(isAppSourcePath(file), false, file);
});

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "ono-source-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const content = {
    LICENSE: "GNU GENERAL PUBLIC LICENSE Version 3",
    "package.json": JSON.stringify({
      name: "ono",
      version: "1.2.3-test.1",
      license: "GPL-3.0-only",
    }),
    "package-lock.json": "{}",
    "electron.vite.config.ts": "export default {}",
    "tsconfig.json": "{}",
    "docs/licensing.md": "App license",
    "assets/entitlements.mac.plist": "<plist/>",
    "src/main/index.ts": "console.log('source fixture')",
    "website/private.txt": "Do not distribute",
    ".ono-signing.json": "not-a-real-signing-identity",
    "scripts/build.mjs": "// build",
    "scripts/repository-split/export.py": "# internal only",
    "assets/localization/de.lproj/InfoPlist.strings": "localized",
  };
  for (const [file, value] of Object.entries(content)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), value);
  }
  const git = (args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git(["init", "-q"]);
  git(["add", "."]);
  git([
    "-c",
    "user.name=ONO source fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "Source fixture",
  ]);
  return { root, output: path.join(root, "release"), git };
}

test("archive pins the exact revision and validates all source bytes without private files", async (t) => {
  const f = await fixture(t);
  const made = await createAppSourceBundle(f.root, f.output);
  assert.equal(
    made.sourceCommit,
    f.git(["rev-parse", "HEAD"]).toString().trim(),
  );
  assert.ok(
    !made.files.some(
      (file) =>
        file.path.includes("website") || file.path.includes("signing.json"),
    ),
  );
  const paths = made.files.map((file) => file.path);
  assert.ok(paths.includes("assets/localization/de.lproj/InfoPlist.strings"));
  assert.ok(!paths.includes("scripts/repository-split/export.py"));
  const inspected = await inspectAppSourceBundle(f.output, "1.2.3-test.1");
  assert.equal(inspected.sourceFilesVerified, made.files.length);
  await assert.rejects(inspectAppSourceBundle(f.output, "1.2.3-test.2"));
  await writeFile(path.join(f.output, made.archive), "tampered archive");
  await assert.rejects(
    inspectAppSourceBundle(f.output, "1.2.3-test.1"),
    /checksum mismatch/,
  );
});

test("packaging rejects uncommitted source and symbolic links", async (t) => {
  const f = await fixture(t);
  await writeFile(
    path.join(f.root, "src/main/index.ts"),
    "changed after commit",
  );
  await assert.rejects(
    createAppSourceBundle(f.root, f.output),
    /Commit app-source/,
  );
  f.git(["checkout", "--", "src/main/index.ts"]);
  await writeFile(path.join(f.root, "src/new.ts"), "uncommitted");
  await assert.rejects(
    createAppSourceBundle(f.root, f.output),
    /Commit new app source/,
  );
  await rm(path.join(f.root, "src/new.ts"));
  await symlink("../website/private.txt", path.join(f.root, "src/linked.ts"));
  f.git(["add", "src/linked.ts"]);
  f.git([
    "-c",
    "user.name=ONO source fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "Link fixture",
  ]);
  await assert.rejects(
    createAppSourceBundle(f.root, f.output),
    /regular files/,
  );
});
