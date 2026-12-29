import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { lstat, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspectMacSignature, loadMacSigning } from "./macos-signing.mjs";

const finderInfo = "com.apple.FinderInfo";
const run = (command, args) =>
  execFileSync(command, args, { encoding: "utf8", stdio: "pipe" });

// Finder or a sync provider can add this attribute AFTER a verified ZIP is
// extracted. Never clear all xattrs: quarantine and other protections stay intact.
export async function repairFinderMetadata(input) {
  const app = path.resolve(input);
  assert.ok(app.endsWith(".app"), "Expected an app bundle");
  const root = await lstat(app);
  assert.ok(root.isDirectory() && !root.isSymbolicLink());
  const entries = [];
  async function visit(file) {
    const stat = await lstat(file);
    // Framework aliases and external links must never be traversed or modified.
    if (stat.isSymbolicLink()) return;
    const attributes = run("/usr/bin/xattr", [file]).split("\n");
    if (attributes.includes(finderInfo)) {
      entries.push({
        path: file,
        attribute: finderInfo,
        valueHex: run("/usr/bin/xattr", ["-px", finderInfo, file]).replace(
          /\s/g,
          "",
        ),
      });
    }
    if (stat.isDirectory())
      for (const child of await readdir(file))
        await visit(path.join(file, child));
  }
  await visit(app);
  if (!entries.length) return { removed: 0 };
  const backup = path.join(
    await mkdtemp(path.join(tmpdir(), "ono-finder-metadata-")),
    "attributes.json",
  );
  await writeFile(backup, JSON.stringify(entries, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
  for (const entry of entries) {
    // Refuse a changed path or attribute rather than removing concurrent edits.
    assert.equal((await lstat(entry.path)).isSymbolicLink(), false);
    assert.equal(
      run("/usr/bin/xattr", ["-px", finderInfo, entry.path]).replace(/\s/g, ""),
      entry.valueHex,
    );
    run("/usr/bin/xattr", ["-d", finderInfo, entry.path]);
  }
  return { removed: entries.length, backup };
}

export async function checkMacInstallation(app, identity, repair = false) {
  app = path.resolve(app);
  const plist = path.join(app, "Contents/Info.plist");
  assert.equal(
    run("/usr/libexec/PlistBuddy", [
      "-c",
      "Print CFBundleIdentifier",
      plist,
    ]).trim(),
    "local.pagi.os",
    "Expected the ONO bundle identity",
  );
  // Inspect the pinned signer before touching metadata. This is not yet a full
  // integrity check; only the final deep/strict verification can pass the app.
  const signing = await inspectMacSignature(app, identity);
  assert.equal(
    signing.mode,
    "certificate",
    "Expected a certificate-signed ONO",
  );
  const verify = () =>
    spawnSync(
      "/usr/bin/codesign",
      ["--verify", "--deep", "--strict", "--verbose=2", app],
      {
        encoding: "utf8",
      },
    );
  let result = verify();
  let metadata = { removed: 0 };
  if (
    result.status !== 0 &&
    repair &&
    /com\.apple\.FinderInfo|resource fork, Finder information, or similar detritus/.test(
      result.stderr,
    )
  ) {
    metadata = await repairFinderMetadata(app);
    result = verify();
  }
  assert.equal(
    result.status,
    0,
    result.stderr || "App signature verification failed",
  );
  return {
    passed: true,
    app,
    version: run("/usr/libexec/PlistBuddy", [
      "-c",
      "Print CFBundleShortVersionString",
      plist,
    ]).trim(),
    signing,
    metadata,
    scope:
      "Installed bundle integrity only. No app launch, Keychain secrets or access-rule changes. Repeated-launch consent still requires user verification.",
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [app = "/Applications/ONO.app", option, ...extra] =
    process.argv.slice(2);
  assert.ok(
    !extra.length && (!option || option === "--repair-finder-info"),
    "Usage: node scripts/macos-installation.mjs [ONO.app] [--repair-finder-info]",
  );
  const root = fileURLToPath(new URL("..", import.meta.url));
  const signer = await loadMacSigning(root);
  assert.notEqual(signer.mode, "ad-hoc");
  console.log(
    JSON.stringify(
      await checkMacInstallation(app, signer.identity, Boolean(option)),
      null,
      2,
    ),
  );
}
