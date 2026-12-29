import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const rootFiles = new Set([
  "LICENSE",
  "package.json",
  "package-lock.json",
  "electron.vite.config.ts",
  "tsconfig.json",
  "docs/licensing.md",
  "assets/entitlements.mac.plist",
]);
const sourceDirectories = [
  "src/",
  "tests/",
  "scripts/",
  "assets/app-icon/",
  "assets/brand/",
  "assets/gestures/",
  "assets/localization/",
  "assets/third-party/",
  "vendor/electron-chrome-extensions/",
];
const generatedFiles = new Set(["SOURCE-MANIFEST.json", "SOURCE-README.md"]);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function isAppSourcePath(file) {
  if (
    typeof file !== "string" ||
    !file ||
    file.includes("\\") ||
    /[\0\r\n]/.test(file) ||
    path.posix.isAbsolute(file)
  )
    return false;
  const components = file.split("/");
  if (
    components.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        part.startsWith(".") ||
        part === "node_modules",
    )
  )
    return false;
  if (/\.(?:pem|p12|pfx|key|mobileprovision|crx)$/i.test(file)) return false;
  return (
    rootFiles.has(file) ||
    sourceDirectories.some((directory) => file.startsWith(directory))
  );
}

const git = (root, args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });

export async function createAppSourceBundle(root, destination) {
  const sourceCommit = git(root, ["rev-parse", "HEAD"]).trim();
  assert.match(sourceCommit, /^[a-f0-9]{40}$/);
  // Repository migration tooling and publication templates are not app source.
  // Keep the archive reader compatible with earlier releases that included them.
  const include = (file) =>
    isAppSourcePath(file) && !file.startsWith("scripts/repository-split/");
  const files = git(root, ["ls-files", "-z"])
    .split("\0")
    .filter(include)
    .sort();
  for (const required of rootFiles)
    assert.ok(
      files.includes(required),
      `Required source file is not committed: ${required}`,
    );
  const untracked = git(root, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ])
    .split("\0")
    .filter(include);
  assert.deepEqual(
    untracked,
    [],
    "Commit new app source before packaging; refusing an incomplete source archive",
  );
  const changes = git(root, [
    "diff",
    "--name-only",
    "HEAD",
    "--",
    ...files,
  ]).trim();
  assert.equal(
    changes,
    "",
    "Commit app-source changes before packaging so the source revision is exact",
  );
  const pkg = JSON.parse(
    await readFile(path.join(root, "package.json"), "utf8"),
  );
  assert.equal(
    pkg.license,
    "GPL-3.0-only",
    "Source bundle requires the approved application license",
  );
  const staging = await mkdtemp(path.join(tmpdir(), "ono-source-stage-"));
  try {
    const entries = [];
    for (const file of files) {
      const source = path.join(root, file);
      assert.ok(
        (await lstat(source)).isFile(),
        `Source archive only accepts regular files: ${file}`,
      );
      const bytes = await readFile(source);
      // An exact committed snapshot, even if another task edits during copying.
      const committed = execFileSync(
        "git",
        ["show", `${sourceCommit}:${file}`],
        { cwd: root, maxBuffer: 64 * 1024 * 1024 },
      );
      assert.equal(
        sha256(bytes),
        sha256(committed),
        `Source changed while packaging: ${file}`,
      );
      await mkdir(path.dirname(path.join(staging, file)), { recursive: true });
      await cp(source, path.join(staging, file));
      entries.push({ path: file, bytes: bytes.length, sha256: sha256(bytes) });
    }
    const manifest = {
      schema: 1,
      product: "ONO",
      version: pkg.version,
      license: pkg.license,
      sourceCommit,
      createdAt: new Date().toISOString(),
      files: entries,
      exclusions: [
        "Git history",
        "website",
        "internal planning/research/evidence",
        "user profiles and data",
        "credentials and signing material",
        "node_modules",
        "generated builds",
        "official 1Password extension",
      ],
    };
    const instructions = `# ONO ${pkg.version} application source\n\nSource revision: ${sourceCommit}\nLicense: GPL-3.0-only. Read LICENSE and docs/licensing.md.\n\nBuild on macOS 26+ with Node/npm and Apple's command-line tools:\n\n\`\`\`sh\nnpm ci\nnpm test\nnpm run typecheck\nnpm run build\nnpm run dev\n\`\`\`\n\nThe lockfile pins dependency versions and integrity. Network access is needed for dependencies and Electron. Signing keys, service accounts, user profiles and the official 1Password extension are not included or required to compile. See assets/third-party for upstream notices and source. For modified packages, initialize your own Git repository and commit changes before running the packaging helper; use your own signing identity or explicit developer-only ONO_ALLOW_ADHOC_SIGNING=1.\n`;
    await writeFile(
      path.join(staging, "SOURCE-MANIFEST.json"),
      JSON.stringify(manifest, null, 2) + "\n",
    );
    await writeFile(path.join(staging, "SOURCE-README.md"), instructions);
    await mkdir(destination, { recursive: true });
    const filename = `ONO-${pkg.version}-source.tar.gz`;
    const archive = path.join(destination, filename);
    execFileSync("/usr/bin/tar", ["-czf", archive, "-C", staging, "."], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    const delivery = {
      ...manifest,
      archive: filename,
      archiveSha256: sha256(await readFile(archive)),
    };
    await writeFile(
      path.join(destination, "source-manifest.json"),
      JSON.stringify(delivery, null, 2) + "\n",
    );
    await writeFile(path.join(destination, "README.md"), instructions);
    return delivery;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function inspectAppSourceBundle(directory, expectedVersion) {
  const manifest = JSON.parse(
    await readFile(path.join(directory, "source-manifest.json"), "utf8"),
  );
  assert.equal(manifest.schema, 1);
  assert.equal(manifest.version, expectedVersion);
  assert.equal(manifest.license, "GPL-3.0-only");
  assert.match(manifest.sourceCommit, /^[a-f0-9]{40}$/);
  assert.equal(manifest.archive, `ONO-${expectedVersion}-source.tar.gz`);
  assert.ok(manifest.files.length > 0);
  const archive = path.join(directory, manifest.archive);
  assert.equal(
    sha256(await readFile(archive)),
    manifest.archiveSha256,
    "App source archive checksum mismatch",
  );
  const listing = execFileSync("/usr/bin/tar", ["-tzf", archive], {
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
  for (const entry of listing) {
    const file = entry.replace(/^\.\//, "");
    if (!file || file.endsWith("/")) {
      assert.ok(
        !path.posix.isAbsolute(file) && !file.split("/").includes(".."),
        `Unsafe source directory: ${file}`,
      );
      continue;
    }
    assert.ok(
      isAppSourcePath(file) || generatedFiles.has(file),
      `Source archive contains an excluded path: ${file}`,
    );
  }
  // Reject links before extracting, including hard links that could alias files.
  const types = execFileSync("/usr/bin/tar", ["-tvzf", archive], {
    encoding: "utf8",
  })
    .trim()
    .split("\n");
  assert.ok(
    types.every((entry) => entry[0] === "-" || entry[0] === "d"),
    "Source archive contains links or special files",
  );
  const staging = await mkdtemp(path.join(tmpdir(), "ono-source-check-"));
  try {
    execFileSync("/usr/bin/tar", ["-xzf", archive, "-C", staging]);
    const inner = JSON.parse(
      await readFile(path.join(staging, "SOURCE-MANIFEST.json"), "utf8"),
    );
    const {
      archive: _archive,
      archiveSha256: _checksum,
      ...expected
    } = manifest;
    assert.deepEqual(inner, expected, "Source manifests disagree");
    const manifestPaths = new Set();
    for (const file of manifest.files) {
      assert.ok(
        isAppSourcePath(file.path),
        `Excluded source manifest path: ${file.path}`,
      );
      assert.ok(
        !manifestPaths.has(file.path),
        `Duplicate source path: ${file.path}`,
      );
      manifestPaths.add(file.path);
      assert.ok((await lstat(path.join(staging, file.path))).isFile());
      const bytes = await readFile(path.join(staging, file.path));
      assert.equal(
        bytes.length,
        file.bytes,
        `Source file length mismatch: ${file.path}`,
      );
      assert.equal(
        sha256(bytes),
        file.sha256,
        `Source file checksum mismatch: ${file.path}`,
      );
    }
    for (const file of await readdir(staging, { recursive: true })) {
      if (!(await lstat(path.join(staging, file))).isFile()) continue;
      assert.ok(
        manifestPaths.has(file) || generatedFiles.has(file),
        `Unlisted source file: ${file}`,
      );
    }
    for (const file of rootFiles)
      assert.ok(
        manifestPaths.has(file),
        `Missing required app source: ${file}`,
      );
    const pkg = JSON.parse(
      await readFile(path.join(staging, "package.json"), "utf8"),
    );
    assert.equal(pkg.version, expectedVersion);
    assert.equal(pkg.license, manifest.license);
    return {
      sourceCommit: manifest.sourceCommit,
      archive: manifest.archive,
      archiveSha256: manifest.archiveSha256,
      sourceFilesVerified: manifest.files.length,
      license: manifest.license,
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
