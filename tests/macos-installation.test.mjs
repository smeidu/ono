import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { repairFinderMetadata } from "../scripts/macos-installation.mjs";

const run = (...args) =>
  execFileSync("/usr/bin/xattr", args, { encoding: "utf8" });
test(
  "Finder metadata repair preserves bytes, quarantine, unrelated attributes and symlink targets",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "ono-install-test-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const app = path.join(root, "ONO.app");
    const framework = path.join(app, "Contents/Frameworks/Fixture.framework");
    await mkdir(framework, { recursive: true });
    const payload = path.join(framework, "binary");
    await writeFile(payload, "signed bytes fixture");
    const outside = path.join(root, "outside");
    await mkdir(outside);
    const hex =
      "0000000000000000040000000000000000000000000000000000000000000000";
    for (const file of [framework, payload, outside])
      run("-wx", "com.apple.FinderInfo", hex, file);
    run("-w", "com.apple.quarantine", "0081;fixture;ONO-Test;", app);
    run("-w", "ono.test.keep", "keep", payload);
    await symlink(outside, path.join(app, "outside-link"));
    await symlink(
      "Fixture.framework",
      path.join(app, "Contents/Frameworks/alias"),
    );
    const result = await repairFinderMetadata(app);
    assert.equal(result.removed, 2);
    t.after(() =>
      rm(path.dirname(result.backup), { recursive: true, force: true }),
    );
    const backup = JSON.parse(await readFile(result.backup, "utf8"));
    assert.deepEqual(
      new Set(backup.map((entry) => entry.path)),
      new Set([framework, payload]),
    );
    assert.ok(backup.every((entry) => entry.valueHex === hex));
    assert.equal(await readFile(payload, "utf8"), "signed bytes fixture");
    assert.equal(run("-p", "ono.test.keep", payload).trim(), "keep");
    assert.equal(
      run("-p", "com.apple.quarantine", app).trim(),
      "0081;fixture;ONO-Test;",
    );
    assert.equal(
      run("-px", "com.apple.FinderInfo", outside).replace(/\s/g, ""),
      hex.toUpperCase(),
    );
    assert.deepEqual(await repairFinderMetadata(app), { removed: 0 });
    const link = path.join(root, "Alias.app");
    await symlink(app, link);
    await assert.rejects(repairFinderMetadata(link));
  },
);
