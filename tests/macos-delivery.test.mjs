import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { publishLocalMacBuild } from "../scripts/publish-local-macos.mjs";

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "ono-delivery-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const zip = path.join(root, "ONO-0.1.11-test.2-mac-arm64.zip");
  const runtimeDirectory = path.join(root, "runtime");
  const destination = path.join(root, "_LatestVersion");
  await mkdir(runtimeDirectory);
  await writeFile(zip, "fixture archive bytes");
  const runtime = {
    passed: true,
    arch: "arm64",
    runtime: { version: "0.1.11-test.2" },
    zipSha256: createHash("sha256")
      .update(await readFile(zip))
      .digest("hex"),
  };
  const bundle = {
    passed: true,
    arch: "arm64",
    version: "0.1.11-test.2",
    signing: { mode: "certificate" },
  };
  const save = async () => {
    await writeFile(
      path.join(runtimeDirectory, "runtime.json"),
      JSON.stringify(runtime),
    );
    await writeFile(
      path.join(runtimeDirectory, "extracted-package.json"),
      JSON.stringify(bundle),
    );
  };
  await save();
  return {
    zip,
    runtimeDirectory,
    destination,
    runtime,
    bundle,
    save,
    publish: () => publishLocalMacBuild(zip, runtimeDirectory, destination),
  };
}

test("delivery moves only the verified Apple Silicon ZIP into the user folder", async (t) => {
  const f = await fixture(t);
  const delivered = await f.publish();
  assert.equal(await readFile(delivered, "utf8"), "fixture archive bytes");
  assert.deepEqual(await readdir(f.destination), [path.basename(f.zip)]);
  await assert.rejects(readFile(f.zip), { code: "ENOENT" });
});

test("delivery rejects failed checks, ad-hoc packages and archives changed after verification", async (t) => {
  const f = await fixture(t);
  f.runtime.passed = false;
  await f.save();
  await assert.rejects(f.publish());
  f.runtime.passed = true;
  f.bundle.signing.mode = "ad-hoc";
  await f.save();
  await assert.rejects(f.publish());
  f.bundle.signing.mode = "certificate";
  await f.save();
  await writeFile(f.zip, "changed archive");
  await assert.rejects(f.publish(), /changed after runtime verification/);
});

test("delivery never replaces an existing version or removes the source on conflict", async (t) => {
  const f = await fixture(t);
  await mkdir(f.destination);
  const existing = path.join(f.destination, path.basename(f.zip));
  await writeFile(existing, "older delivery");
  await assert.rejects(f.publish(), { code: "EEXIST" });
  assert.equal(await readFile(existing, "utf8"), "older delivery");
  assert.equal(await readFile(f.zip, "utf8"), "fixture archive bytes");
});
