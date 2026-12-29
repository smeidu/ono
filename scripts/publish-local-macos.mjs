import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { link, mkdir, readFile, unlink } from "node:fs/promises";
import path from "node:path";

export async function publishLocalMacBuild(zip, runtimeDirectory, destination) {
  const runtime = JSON.parse(
    await readFile(path.join(runtimeDirectory, "runtime.json"), "utf8"),
  );
  const bundle = JSON.parse(
    await readFile(
      path.join(runtimeDirectory, "extracted-package.json"),
      "utf8",
    ),
  );
  assert.equal(
    runtime.passed,
    true,
    "A passing extracted-app check is required before delivery",
  );
  assert.equal(bundle.passed, true);
  assert.equal(
    bundle.signing?.mode,
    "certificate",
    "User builds require certificate signing",
  );
  assert.equal(runtime.arch, "arm64");
  assert.equal(bundle.arch, "arm64");
  assert.equal(runtime.runtime.version, bundle.version);
  assert.equal(path.basename(zip), `ONO-${bundle.version}-mac-arm64.zip`);
  const hash = createHash("sha256")
    .update(await readFile(zip))
    .digest("hex");
  assert.equal(
    hash,
    runtime.zipSha256,
    "The archive changed after runtime verification",
  );
  await mkdir(destination, { recursive: true });
  const target = path.join(destination, path.basename(zip));
  // Both folders are on the checkout's volume. Publish the complete file
  // atomically, without overwriting a prior delivery or exposing a partial ZIP.
  await link(zip, target);
  // Keep one delivered ZIP per version; reports/checksums stay in release/.
  await unlink(zip);
  return target;
}
