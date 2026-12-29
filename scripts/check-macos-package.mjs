import { open, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as asar from "@electron/asar";
import { FuseState, FuseV1Options, getCurrentFuseWire } from "@electron/fuses";
import { inspectMacSignature } from "./macos-signing.mjs";
import { inspectAppSourceBundle } from "./app-source-bundle.mjs";

const [input, arch, reportFile, expectedIdentity] = process.argv.slice(2);
assert.ok(
  input && ["arm64", "x64"].includes(arch),
  "Usage: check-macos-package.mjs APP arm64|x64 [REPORT] [EXPECTED_CERT_SHA1]",
);
const app = path.resolve(input);
const shell = (cmd, args) =>
  execFileSync(cmd, args, { encoding: "utf8" }).trim();
const plist = (key) =>
  shell("/usr/libexec/PlistBuddy", [
    "-c",
    `Print ${key}`,
    path.join(app, "Contents/Info.plist"),
  ]);
assert.equal(plist("LSMinimumSystemVersion"), "26.0");
assert.equal(plist("CFBundleIdentifier"), "local.pagi.os");
assert.equal(plist("CFBundleDevelopmentRegion"), "en");
const localizations = JSON.parse(
  shell("/usr/bin/plutil", [
    "-extract",
    "CFBundleLocalizations",
    "json",
    "-o",
    "-",
    path.join(app, "Contents/Info.plist"),
  ]),
);
assert.deepEqual(localizations, ["en", "de"]);
for (const language of localizations) {
  const resource = `${language}.lproj/InfoPlist.strings`;
  const installed = path.join(app, "Contents/Resources", resource);
  shell("/usr/bin/plutil", ["-lint", installed]);
  assert.deepEqual(
    await readFile(installed),
    await readFile(
      fileURLToPath(
        new URL(`../assets/localization/${resource}`, import.meta.url),
      ),
    ),
    `Stale native localization: ${language}`,
  );
}
for (const purpose of [
  "NSMicrophoneUsageDescription",
  "NSCameraUsageDescription",
])
  assert.ok(
    plist(purpose).includes("ONO"),
    `Missing device purpose: ${purpose}`,
  );
const entitlements = shell("/usr/bin/codesign", [
  "-d",
  "--entitlements",
  "-",
  app,
]);
// Depending on the macOS version, codesign prints either a typed dictionary
// or an XML property list. Require a true value for every intended grant.
const grants = new Set(
  Array.from(
    entitlements.matchAll(
      /\[Key\]\s+(\S+)\s+\[Value\]\s+\[Bool\]\s+true\b|<key>([^<]+)<\/key>\s*<true\s*\/>/g,
    ),
    (match) => match[1] ?? match[2],
  ),
);
for (const capability of [
  "com.apple.security.cs.allow-jit",
  "com.apple.security.device.audio-input",
  "com.apple.security.device.camera",
])
  assert.ok(grants.has(capability), "Missing signed capability " + capability);
const archive = path.join(app, "Contents/Resources/app.asar");
for (const exception of [
  "com.apple.security.cs.allow-unsigned-executable-memory",
  "com.apple.security.cs.disable-library-validation",
])
  assert.ok(
    !entitlements.includes(exception),
    "Unexpected entitlement " + exception,
  );
const fuses = await getCurrentFuseWire(app);
const updatePolicy = JSON.parse(
  await readFile(path.join(app, "Contents/Resources/ono-updates.json"), "utf8"),
);
assert.equal(typeof updatePolicy.hardened, "boolean");
if (updatePolicy.enabled) assert.equal(updatePolicy.hardened, true);
const protections = {
  EnableCookieEncryption: true,
  EnableNodeCliInspectArguments: !updatePolicy.hardened,
  GrantFileProtocolExtraPrivileges: false,
  RunAsNode: false,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableEmbeddedAsarIntegrityValidation: true,
  OnlyLoadAppFromAsar: true,
};
for (const [name, enabled] of Object.entries(protections)) {
  assert.equal(
    fuses[FuseV1Options[name]],
    enabled ? FuseState.ENABLE : FuseState.DISABLE,
    "Unexpected Electron fuse " + name,
  );
}
const headerHash = createHash("sha256")
  .update(asar.getRawHeader(archive).headerString)
  .digest("hex");
assert.equal(
  plist("ElectronAsarIntegrity:Resources/app.asar:algorithm"),
  "SHA256",
);
assert.equal(
  plist("ElectronAsarIntegrity:Resources/app.asar:hash"),
  headerHash,
  "App archive integrity mismatch",
);
const pkg = JSON.parse(asar.extractFile(archive, "package.json"));
assert.equal(plist("CFBundleShortVersionString"), pkg.version);
assert.equal(pkg.name, "ono");
assert.equal(pkg.license, "GPL-3.0-only");
assert.ok(
  asar
    .extractFile(archive, "LICENSE")
    .toString()
    .includes("GNU GENERAL PUBLIC LICENSE"),
);
assert.ok(
  asar
    .extractFile(archive, "docs/licensing.md")
    .toString()
    .includes("GPL-3.0-only"),
);
const sourceBundle = await inspectAppSourceBundle(
  path.join(app, "Contents/Resources/source"),
  pkg.version,
);
const bridgeRoot = fileURLToPath(
  new URL("../vendor/electron-chrome-extensions/", import.meta.url),
);
const bridgePackage = JSON.parse(
  asar.extractFile(
    archive,
    "node_modules/@ono/electron-chrome-extensions/package.json",
  ),
);
assert.equal(
  bridgePackage.version,
  JSON.parse(await readFile(path.join(bridgeRoot, "package.json"), "utf8"))
    .version,
);
let bridgeFilesCompared = 0;
for (const file of await readdir(path.join(bridgeRoot, "dist"), {
  recursive: true,
})) {
  if (!(await stat(path.join(bridgeRoot, "dist", file))).isFile()) continue;
  assert.deepEqual(
    asar.extractFile(
      archive,
      "node_modules/@ono/electron-chrome-extensions/dist/" + file,
    ),
    await readFile(path.join(bridgeRoot, "dist", file)),
    `Stale extension bridge payload: ${file}`,
  );
  bridgeFilesCompared++;
}
for (const key of ["CFBundleName", "CFBundleDisplayName", "CFBundleExecutable"])
  assert.equal(plist(key), "ONO", `Unexpected macOS product name in ${key}`);
assert.equal(path.basename(app), "ONO.app");
const compiled = fileURLToPath(new URL("../out/", import.meta.url));
let compiledFilesCompared = 0;
for (const file of await readdir(compiled, { recursive: true })) {
  if (!(await stat(path.join(compiled, file))).isFile()) continue;
  assert.deepEqual(
    asar.extractFile(archive, "out/" + file),
    await readFile(path.join(compiled, file)),
    `Stale compiled payload: ${file}`,
  );
  compiledFilesCompared++;
}
const expected = arch === "x64" ? "x86_64" : "arm64";
const binaries = [];
async function inspect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await inspect(file);
    else if (entry.isFile()) {
      const handle = await open(file, "r");
      const header = Buffer.alloc(4);
      try {
        await handle.read(header, 0, 4, 0);
      } finally {
        await handle.close();
      }
      if (
        ![
          "cffaedfe",
          "cefaedfe",
          "feedfacf",
          "feedface",
          "cafebabe",
          "cafebabf",
          "bebafeca",
          "bfbafeca",
        ].includes(header.toString("hex"))
      )
        continue;
      const architectures = shell("/usr/bin/lipo", ["-archs", file]).split(
        /\s+/,
      );
      assert.ok(
        architectures.includes(expected),
        `Wrong CPU in ${file}: ${architectures}`,
      );
      const loads = shell("/usr/bin/xcrun", ["vtool", "-show-build", file]);
      // LC_BUILD_VERSION uses minos. Only legacy LC_VERSION_MIN_MACOSX has a
      // 'version' field; dylib compatibility/current versions are not OS floors.
      const osMinimums = [
        ...loads.matchAll(
          /cmd LC_BUILD_VERSION[\s\S]*?\bminos (\S+)|cmd LC_VERSION_MIN_MACOSX[\s\S]*?\bversion (\S+)/g,
        ),
      ].map((m) => m[1] || m[2]);
      assert.ok(
        osMinimums.every(
          (v) =>
            Number(v.split(".")[0]) <= 26 &&
            (Number(v.split(".")[0]) < 26 ||
              v
                .split(".")
                .slice(1)
                .every((n) => Number(n) === 0)),
        ),
        `Binary requires newer than macOS 26.0: ${file}`,
      );
      binaries.push({
        path: path.relative(app, file),
        architectures,
        minimums: osMinimums,
      });
    }
  }
}
await inspect(app);
assert.ok(binaries.some((b) => b.path === "Contents/MacOS/ONO"));
assert.ok(
  binaries.some(
    (b) =>
      b.path.includes(`/@img/sharp-darwin-${arch}/`) &&
      b.path.endsWith(".node"),
  ),
  "Target-native image addon missing",
);
assert.ok(
  binaries.some((b) => b.path.includes("libvips")),
  "Target-native libvips missing",
);
shell("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
const signing = await inspectMacSignature(app, expectedIdentity);
if (signing.mode === "certificate")
  assert.ok(signing.hardenedRuntime, "Signed ONO must use hardened runtime");
assert.equal(updatePolicy.schema, 1);
assert.equal(updatePolicy.version, pkg.version);
assert.equal(updatePolicy.bundleId, "local.pagi.os");
assert.equal(updatePolicy.teamIdentifier, "JF6BAV5NEF");
assert.equal(typeof updatePolicy.enabled, "boolean");
if (updatePolicy.enabled) {
  assert.match(signing.authority || "", /^Developer ID Application:/);
  assert.equal(signing.teamIdentifier, updatePolicy.teamIdentifier);
  assert.equal(pkg.version.includes("-"), false);
}
const report = {
  version: pkg.version,
  productName: plist("CFBundleDisplayName"),
  arch,
  minimumMacOS: plist("LSMinimumSystemVersion"),
  bundleId: plist("CFBundleIdentifier"),
  localizations,
  protections,
  headerHash,
  appAsarSha256: createHash("sha256")
    .update(await readFile(archive))
    .digest("hex"),
  signature: `${signing.mode} signature verified; notarization not checked`,
  signing,
  compiledFilesCompared,
  sourceBundle,
  updatePolicy,
  extensionBridge: {
    version: bridgePackage.version,
    compiledFilesCompared: bridgeFilesCompared,
  },
  binaries,
  passed: true,
};
if (reportFile)
  await writeFile(reportFile, JSON.stringify(report, null, 2) + "\n");
console.log(
  `Verified ${arch}: ${binaries.length} native binaries, macOS 26.0 minimum, intact signature`,
);
