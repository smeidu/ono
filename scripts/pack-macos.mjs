import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { requirePublicSigning, publicMacReport } from "./public-macos.mjs";
import { loadMacSigning, inspectMacSignature } from "./macos-signing.mjs";
import { publishLocalMacBuild } from "./publish-local-macos.mjs";
import {
  createAppSourceBundle,
  inspectAppSourceBundle,
} from "./app-source-bundle.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
assert.equal(process.platform, "darwin", "Package ONO on a Mac");
const args = process.argv.slice(2);
assert.ok(
  !args.length ||
    (args.length === 1 && args[0] === "--all") ||
    (args.length === 2 && args[0] === "--arch"),
  "Usage: npm run pack [-- --arch arm64|x64], or npm run pack:mac",
);
const architectures =
  // Early test distribution is Apple Silicon only. Other targets remain explicit.
  args[0] === "--all" ? ["arm64", "x64"] : [args[1] || "arm64"];
assert.ok(architectures.every((a) => ["arm64", "x64"].includes(a)));
const pkg = JSON.parse(await readFile(path.join(root, "package.json")));
const signing = await loadMacSigning(root);
const publicRelease = process.env.ONO_PUBLIC_RELEASE === "1";
const hardened = publicRelease || process.env.ONO_HARDENED_TEST === "1";
if (publicRelease) {
  assert.match(
    pkg.version,
    /^\d+\.\d+\.\d+$/,
    "Only numeric releases may be published",
  );
  assert.deepEqual(
    architectures,
    ["arm64"],
    "Public downloads currently target Apple Silicon only",
  );
  requirePublicSigning(signing);
}
console.log(`Signing mode: ${signing.mode}`);
assert.ok(
  !hardened || signing.mode !== "ad-hoc",
  "Hardened test packages require certificate signing",
);
const output = path.join(root, "release", `macos-${pkg.version}`);
const latest = path.join(root, "_LatestVersion");
if (signing.mode !== "ad-hoc" && architectures.includes("arm64")) {
  const target = path.join(latest, `ONO-${pkg.version}-mac-arm64.zip`);
  let exists = false;
  try {
    await access(target);
    exists = true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  assert.ok(
    !exists,
    "This version is already delivered in _LatestVersion; choose a new test version",
  );
}
await mkdir(output, { recursive: true });
function run(command, argv, cwd = root) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, {
      cwd,
      stdio: "inherit",
      env: { ...process.env, SHARP_IGNORE_GLOBAL_LIBVIPS: "1" },
    });
    child.on("error", reject);
    child.on("exit", (code, signal) =>
      code === 0
        ? resolve()
        : reject(Error(`${command} failed (${signal || code})`)),
    );
  });
}
await run(process.execPath, [
  path.join(root, "vendor/electron-chrome-extensions/build.mjs"),
  "--check",
]);
for (const arch of architectures) {
  const stage = await mkdtemp(path.join(tmpdir(), `ono-package-${arch}-`));
  try {
    for (const file of [
      "package.json",
      "package-lock.json",
      "out",
      "assets/app-icon",
      "assets/entitlements.mac.plist",
      "assets/localization",
      "assets/gestures/LICENSE.txt",
      "assets/gestures/README.md",
      "LICENSE",
      "docs/licensing.md",
      "assets/third-party",
      "vendor/electron-chrome-extensions",
    ])
      await cp(path.join(root, file), path.join(stage, file), {
        recursive: true,
      });
    const sourceDirectory = path.join(stage, "app-source");
    const source = await createAppSourceBundle(root, sourceDirectory);
    await inspectAppSourceBundle(sourceDirectory, pkg.version);
    console.log(
      `Source bundle: ${source.sourceCommit} (${source.files.length} files)`,
    );
    // Install from the lockfile for the target CPU, without changing the working
    // checkout's native modules. Sharp and libvips ship precompiled Node-API files.
    await run(
      "npm",
      [
        "ci",
        "--omit=dev",
        "--include=optional",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--os=darwin",
        `--cpu=${arch}`,
      ],
      stage,
    );
    const config = {
      ...pkg.build,
      electronFuses: {
        ...pkg.build.electronFuses,
        enableCookieEncryption: true,
        enableNodeCliInspectArguments: !hardened,
        grantFileProtocolExtraPrivileges: false,
      },
      extraResources: [
        ...(pkg.build.extraResources || []),
        ...["en", "de"].map((language) => ({
          from: path.join(stage, "assets/localization", `${language}.lproj`),
          to: `${language}.lproj`,
        })),
        { from: sourceDirectory, to: "source" },
        { from: path.join(stage, "ono-updates.json"), to: "ono-updates.json" },
      ],
      forceCodeSigning: signing.mode !== "ad-hoc",
      mac: {
        ...pkg.build.mac,
        identity: signing.identity,
        type: signing.type,
        // Ad-hoc development copies have no Team ID for framework validation.
        // Never add a library-validation exception or relax certificate builds.
        hardenedRuntime: signing.mode !== "ad-hoc",
        ...(publicRelease ? { notarize: true } : {}),
        // Locale packs are data sealed by the enclosing signed framework.
        // Individually signing them adds hundreds of redundant timestamp requests,
        // including through framework symlink aliases; no executable is excluded.
        signIgnore: [
          ...(pkg.build.mac.signIgnore || []),
          "/Electron Framework\\.framework/(?:Versions/[^/]+/)?Resources/.*\\.pak$",
        ],
      },
      directories: {
        ...pkg.build.directories,
        output: path.join(stage, "build"),
      },
      electronVersion: pkg.devDependencies.electron,
      npmRebuild: false,
    };
    await writeFile(
      path.join(stage, "ono-updates.json"),
      JSON.stringify({
        schema: 1,
        enabled: publicRelease,
        hardened,
        version: pkg.version,
        bundleId: pkg.build.appId,
        teamIdentifier: "JF6BAV5NEF",
      }),
    );
    await writeFile(
      path.join(stage, "package.json"),
      JSON.stringify({ ...pkg, build: config }, null, 2),
    );
    await run(process.execPath, [
      path.join(root, "node_modules/electron-builder/cli.js"),
      "--projectDir",
      stage,
      "--dir",
      "--mac",
      `--${arch}`,
      "--publish",
      "never",
    ]);
    const appPath = path.join(
      stage,
      "build",
      arch === "arm64" ? "mac-arm64" : "mac",
      `${pkg.build.productName}.app`,
    );
    await run(process.execPath, [
      path.join(root, "scripts/check-macos-package.mjs"),
      appPath,
      arch,
      path.join(output, `${arch}-package.json`),
      signing.identity,
    ]);
    if (publicRelease) {
      await run("/usr/bin/xcrun", ["stapler", "validate", appPath]);
      await run("/usr/sbin/spctl", [
        "--assess",
        "--type",
        "execute",
        "--verbose=2",
        appPath,
      ]);
      const report = publicMacReport(
        {
          version: pkg.version,
          arch,
          signing: await inspectMacSignature(appPath, signing.identity),
          sourceCommit: source.sourceCommit,
          stapled: true,
          gatekeeper: true,
        },
        process.env.APPLE_TEAM_ID,
      );
      await writeFile(
        path.join(output, `${arch}-public.json`),
        JSON.stringify(report, null, 2),
      );
    }
    const zip = path.join(
      output,
      `${pkg.build.productName}-${pkg.version}-mac-${arch}.zip`,
    );
    const temporaryZip = path.join(stage, path.basename(zip));
    await run("/usr/bin/ditto", [
      "-c",
      "-k",
      "--sequesterRsrc",
      "--keepParent",
      appPath,
      temporaryZip,
    ]);
    // Transfer one archive through sync providers. Live framework symlinks and
    // signature resources must stay intact throughout building and signing.
    await cp(temporaryZip, zip);
    const hash = createHash("sha256")
      .update(await readFile(zip))
      .digest("hex");
    await writeFile(zip + ".sha256", `${hash}  ${path.basename(zip)}\n`);
    if (arch === "arm64" && signing.mode !== "ad-hoc") {
      const runtime = path.join(output, "runtime");
      await run(process.execPath, [
        path.join(root, "scripts/check-macos-runtime.mjs"),
        zip,
        arch,
        runtime,
      ]);
      const delivered = await publishLocalMacBuild(zip, runtime, latest);
      console.log(`Ready: ${delivered}`);
    } else {
      console.log(`Compatibility artifact: ${zip}`);
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
