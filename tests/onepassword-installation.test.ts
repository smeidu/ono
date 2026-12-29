import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  rm,
  writeFile,
  mkdir,
  readFile,
  rename,
  stat,
  readdir,
  realpath,
  symlink,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  compareExtensionVersions,
  downloadOnePassword,
  onePasswordDownloadURL,
  OnePasswordInstallation,
  type OnePasswordInstallationDependencies,
} from "../src/main/onepassword-installation";
import {
  ONEPASSWORD_EXTENSION_ID,
  type UnpackedExtensionPackage,
} from "../src/main/onepassword-package";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function packageBytes(version = "8.12.38.34", content = "fixture") {
  return Buffer.from(JSON.stringify({ version, content }));
}
const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

/** Fake code packages isolate transaction semantics. Actual cryptographic and
 * extraction behavior is covered in onepassword-package.test.ts, with production
 * fixed-ID checking additionally covered by the default-constructor test below. */
async function fakeUnpack(
  bytes: Uint8Array,
  root: string,
): Promise<UnpackedExtensionPackage> {
  const { version, content } = JSON.parse(Buffer.from(bytes).toString("utf8"));
  const directory = await mkdtemp(join(root, ".fixture-"));
  await writeFile(join(directory, "fixture.txt"), String(content), {
    mode: 0o600,
  });
  return {
    directory,
    version,
    id: ONEPASSWORD_EXTENSION_ID,
    sha256: hash(Buffer.from(bytes)),
    publicKey: "fixture",
    fileCount: 1,
    uncompressedBytes: String(content).length,
  };
}

async function fixture(
  t: { after(fn: () => Promise<void>): void },
  dependencies: OnePasswordInstallationDependencies = {},
) {
  const root = await mkdtemp(join(tmpdir(), "ono-extension-install-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return {
    root,
    disk: join(root, "onepassword"),
    packages: new OnePasswordInstallation(root, {
      unpack: fakeUnpack,
      ...dependencies,
    }),
  };
}

test("1Password updates use only the official exact extension endpoint", () => {
  const url = new URL(onePasswordDownloadURL("152.0.7977.76"));
  assert.equal(url.origin, "https://clients2.google.com");
  assert.equal(
    url.searchParams.get("x"),
    "id=aeblfdkhhhdcdjpifhhbdiojplfjncoa&uc",
  );
  assert.throws(() => onePasswordDownloadURL("152&x=other"));
  assert.equal(compareExtensionVersions("8.12.38.34", "8.12.34.34"), 1);
  assert.equal(compareExtensionVersions("8.12", "8.12.0.0"), 0);
  assert.equal(compareExtensionVersions("8.12.9", "8.12.38"), -1);
  for (const invalid of ["../x", "8.12.bad", "8.12.1.2.3", "99999999"]) {
    assert.throws(() => compareExtensionVersions(invalid, "1"));
  }
});

test("1Password download has an abort deadline, no credentials and bounded responses", async () => {
  const bytes = await downloadOnePassword("152.0.0.0", async (url, options) => {
    assert.equal(new URL(String(url)).hostname, "clients2.google.com");
    assert.equal(options?.credentials, "omit");
    assert.ok(options?.signal);
    return new Response(new Uint8Array([1, 2, 3]));
  });
  assert.deepEqual(bytes, Buffer.from([1, 2, 3]));
  await assert.rejects(
    downloadOnePassword(
      "152.0.0.0",
      async () => new Response("", { status: 503 }),
    ),
  );
  await assert.rejects(
    downloadOnePassword(
      "152.0.0.0",
      async () =>
        new Response("", { headers: { "content-length": "9999999999" } }),
    ),
    /limit/,
  );
});

test("Installation state cannot select a path or silently load changed code", async () => {
  const root = await mkdtemp(join(tmpdir(), "ono-extension-install-"));
  try {
    const packages = new OnePasswordInstallation(root);
    assert.equal(await packages.restore(), undefined);
    await mkdir(join(root, "onepassword"), { recursive: true });
    await writeFile(
      join(root, "onepassword/installation.json"),
      JSON.stringify({
        enabled: true,
        version: "8.12.38.34",
        sha256: "../outside",
      }),
    );
    await assert.rejects(packages.restore(), /invalid/);
    const sha = "0".repeat(64);
    await writeFile(
      join(root, "onepassword/installation.json"),
      JSON.stringify({ enabled: true, version: "8.12.38.34", sha256: sha }),
    );
    await writeFile(join(root, "onepassword", `${sha}.crx`), "changed");
    await assert.rejects(packages.restore(), /changed/);
    await packages.setEnabled(false);
    assert.equal(await packages.restore(), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("successful installation persists only authenticated bytes and restores in a fresh instance", async (t) => {
  const { root, disk, packages } = await fixture(t);
  const bytes = packageBytes();
  let firstDirectory = "";
  const saved = await packages.install(bytes, async (next, previous) => {
    assert.equal(previous, undefined);
    assert.equal(next.version, "8.12.38.34");
    firstDirectory = next.directory;
  });
  assert.deepEqual(saved, {
    version: "8.12.38.34",
    sha256: hash(bytes),
    enabled: true,
  });
  assert.deepEqual(await readFile(join(disk, `${saved.sha256}.crx`)), bytes);
  const restarted = new OnePasswordInstallation(root, { unpack: fakeUnpack });
  const restored = await restarted.restore();
  assert.equal(restored?.version, saved.version);
  assert.notEqual(restored?.directory, firstDirectory);
  assert.equal(
    await readFile(join(restored!.directory, "fixture.txt"), "utf8"),
    "fixture",
  );
  const returnedState = await packages.readState();
  returnedState!.enabled = false;
  assert.equal((await packages.readState())!.enabled, true);
  await packages.setEnabled(false);
  assert.equal(await restarted.restore(), undefined);
  await packages.setEnabled(true);
  assert.equal((await restarted.restore())?.version, saved.version);
});

test("failed activation preserves previous state and recoverable package, and removes the rejected extraction", async (t) => {
  const { root, disk, packages } = await fixture(t);
  const old = packageBytes("8.12.38.34", "old");
  let previousDirectory = "";
  const oldState = await packages.install(old, async (next) => {
    previousDirectory = next.directory;
  });
  let rejectedDirectory = "";
  const failure = new Error("activation rejected");
  await assert.rejects(
    packages.install(
      packageBytes("8.12.39.1", "new"),
      async (next, previous) => {
        assert.equal(previous, previousDirectory);
        assert.ok(await stat(previous!));
        rejectedDirectory = next.directory;
        throw failure; // Runtime callback must restore the previous load before rejecting.
      },
    ),
    (error) => error === failure,
  );
  assert.deepEqual(await packages.readState(), oldState);
  assert.deepEqual(await readFile(join(disk, `${oldState.sha256}.crx`)), old);
  assert.ok(await stat(previousDirectory));
  await assert.rejects(stat(rejectedDirectory), { code: "ENOENT" });
  assert.equal(
    (await new OnePasswordInstallation(root, { unpack: fakeUnpack }).restore())
      ?.version,
    oldState.version,
  );
});

test("downgrade is rejected before activation without disturbing the loaded installation", async (t) => {
  const { disk, packages } = await fixture(t);
  const current = await packages.install(packageBytes(), async () => {});
  let activated = false;
  await assert.rejects(
    packages.install(packageBytes("8.12.1"), async () => {
      activated = true;
    }),
    /older/,
  );
  assert.equal(activated, false);
  assert.deepEqual(await packages.readState(), current);
  assert.equal(
    (await readdir(disk)).filter((name) => name.startsWith(".fixture-")).length,
    1,
  );
});

test("all public operations refuse concurrent access while an install is awaiting activation", async (t) => {
  const { packages } = await fixture(t);
  const entered = deferred(),
    release = deferred();
  const installing = packages.install(packageBytes(), async () => {
    entered.resolve();
    await release.promise;
  });
  await entered.promise;
  try {
    await Promise.all([
      assert.rejects(packages.readState(), /already in progress/),
      assert.rejects(packages.restore(), /already in progress/),
      assert.rejects(packages.setEnabled(false), /already in progress/),
      assert.rejects(packages.release(), /already in progress/),
      assert.rejects(
        packages.install(packageBytes(), async () => {}),
        /already in progress/,
      ),
    ]);
  } finally {
    release.resolve();
  }
  await installing;
  assert.equal((await packages.readState())?.enabled, true);
});

test("restore and enable changes own the same lock as install and reads", async (t) => {
  const entered = deferred(),
    release = deferred();
  let pauseRestore = false;
  const { packages } = await fixture(t, {
    unpack: async (bytes, root) => {
      if (pauseRestore) {
        entered.resolve();
        await release.promise;
      }
      return fakeUnpack(bytes, root);
    },
  });
  await packages.install(packageBytes(), async () => {});
  pauseRestore = true;
  const restoring = packages.restore();
  await entered.promise;
  try {
    await assert.rejects(packages.setEnabled(false), /already in progress/);
    await assert.rejects(
      packages.install(packageBytes(), async () => {}),
      /already in progress/,
    );
    await assert.rejects(packages.readState(), /already in progress/);
  } finally {
    release.resolve();
  }
  await restoring;
  const changing = packages.setEnabled(false);
  await assert.rejects(packages.restore(), /already in progress/);
  await assert.rejects(packages.readState(), /already in progress/);
  await changing;
  assert.equal(await packages.restore(), undefined);
  const reading = packages.readState();
  await assert.rejects(packages.setEnabled(true), /already in progress/);
  await reading;
});

test("install snapshots its input before yielding and persisted bytes match the verified digest", async (t) => {
  const entered = deferred(),
    release = deferred();
  const { disk, packages } = await fixture(t, {
    unpack: async (bytes, root) => {
      entered.resolve();
      await release.promise;
      return fakeUnpack(bytes, root);
    },
  });
  const input = packageBytes();
  const original = Buffer.from(input);
  const installing = packages.install(input, async () => {});
  input.fill(0);
  await entered.promise;
  release.resolve();
  const state = await installing;
  assert.equal(state.sha256, hash(original));
  assert.deepEqual(await readFile(join(disk, `${state.sha256}.crx`)), original);
});

test("digest mismatch from a verifier aborts before caching or activation", async (t) => {
  const { disk, packages } = await fixture(t, {
    unpack: async (bytes, root) => ({
      ...(await fakeUnpack(bytes, root)),
      sha256: "0".repeat(64),
    }),
  });
  let activated = false;
  await assert.rejects(
    packages.install(packageBytes(), async () => {
      activated = true;
    }),
    /digest/,
  );
  assert.equal(activated, false);
  assert.deepEqual(await readdir(disk), []);
  assert.equal(await packages.readState(), undefined);
});

test("state write failure keeps the new runtime files and previous durable state with explicit recovery guidance", async (t) => {
  let failState = false;
  const { root, disk, packages } = await fixture(t, {
    replaceState: async (from, to) => {
      if (failState) throw new Error("simulated disk failure");
      return rename(from, to);
    },
  });
  let oldDirectory = "",
    newDirectory = "";
  const oldState = await packages.install(packageBytes(), async (next) => {
    oldDirectory = next.directory;
  });
  failState = true;
  await assert.rejects(
    packages.install(packageBytes("8.12.39.1"), async (next) => {
      newDirectory = next.directory;
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(
        error.message,
        /running.*could not be saved.*previous saved installation/,
      );
      assert.equal((error.cause as Error).message, "simulated disk failure");
      return true;
    },
  );
  assert.ok(await stat(newDirectory));
  assert.ok(await stat(oldDirectory));
  assert.deepEqual(
    JSON.parse(await readFile(join(disk, "installation.json"), "utf8")),
    oldState,
  );
  assert.deepEqual(await packages.readState(), oldState);
  assert.equal(
    (await new OnePasswordInstallation(root, { unpack: fakeUnpack }).restore())
      ?.version,
    oldState.version,
  );
  failState = false;
  await packages.install(packageBytes("8.12.40.1"), async (_next, previous) => {
    assert.equal(previous, newDirectory); // Rollback target is the actually running version.
  });
});

test("cleanup failure cannot mask activation errors, poison the lock, or undo a successful commit", async (t) => {
  const { packages } = await fixture(t, {
    remove: async () => {
      throw new Error("cleanup denied");
    },
  });
  const failure = new Error("primary activation failure");
  await assert.rejects(
    packages.install(packageBytes(), async () => {
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.equal(await packages.readState(), undefined);
  const saved = await packages.install(packageBytes(), async () => {});
  assert.equal(saved.enabled, true);
  await packages.setEnabled(false);
  assert.equal(await packages.restore(), undefined);
});

test("the default installer still rejects unsigned data and releases its lock", async (t) => {
  const { root } = await fixture(t);
  const packages = new OnePasswordInstallation(root);
  await assert.rejects(
    packages.install(packageBytes(), async () => {}),
    /CRX3/,
  );
  assert.equal(await packages.readState(), undefined);
});

test("release removes only this instance's extracted code, preserving another instance and signed package", async (t) => {
  const { root, disk, packages } = await fixture(t);
  const bytes = packageBytes();
  let own = "";
  await packages.install(bytes, async (next) => {
    own = next.directory;
  });
  const other = new OnePasswordInstallation(root, { unpack: fakeUnpack });
  const otherCode = await other.restore();
  const state = await packages.readState();
  assert.equal(
    JSON.parse(await readFile(join(own, ".ono-cache-owner.json"), "utf8")).pid,
    process.pid,
  );
  await packages.release();
  await assert.rejects(stat(own), { code: "ENOENT" });
  assert.ok(await stat(otherCode!.directory));
  assert.deepEqual(await readFile(join(disk, `${hash(bytes)}.crx`)), bytes);
  assert.deepEqual(await packages.readState(), state);
  await packages.release();
  assert.ok(await stat(otherCode!.directory));
});

test("cache pruning reclaims only a stopped owner's strictly named directory", async (t) => {
  const { root, disk } = await fixture(t);
  await mkdir(disk, { recursive: true });
  const canonical = await realpath(root);
  const paths = {
    dead: join(disk, ".onepassword-AAAAAA"),
    active: join(disk, ".onepassword-BBBBBB"),
    unknown: join(disk, ".onepassword-CCCCCC"),
    malformed: join(disk, ".onepassword-DDDDDD"),
    outside: join(root, "outside"),
  };
  for (const path of Object.values(paths)) await mkdir(path);
  await writeFile(
    join(paths.dead, ".ono-cache-owner.json"),
    JSON.stringify({ pid: 424242 }),
  );
  await writeFile(
    join(paths.active, ".ono-cache-owner.json"),
    JSON.stringify({ pid: process.pid }),
  );
  await writeFile(join(paths.malformed, ".ono-cache-owner.json"), '{"pid":-1}');
  await writeFile(
    join(paths.outside, ".ono-cache-owner.json"),
    JSON.stringify({ pid: 424242 }),
  );
  await symlink(paths.outside, join(disk, ".onepassword-EEEEEE"));
  const packages = new OnePasswordInstallation(canonical, {
    unpack: fakeUnpack,
    isProcessRunning: (pid) => pid === process.pid,
  });
  await packages.readState();
  await assert.rejects(stat(paths.dead), { code: "ENOENT" });
  for (const path of [
    paths.active,
    paths.unknown,
    paths.malformed,
    paths.outside,
  ])
    assert.ok(await stat(path));
});

test("cache maintenance does not traverse a replacement cache root symlink", async (t) => {
  const { root, disk } = await fixture(t);
  const outside = join(root, "other-cache"),
    dead = join(outside, ".onepassword-AAAAAA");
  await mkdir(dead, { recursive: true });
  await writeFile(
    join(dead, ".ono-cache-owner.json"),
    JSON.stringify({ pid: 424242 }),
  );
  await symlink(outside, disk);
  const packages = new OnePasswordInstallation(await realpath(root), {
    isProcessRunning: () => false,
  });
  await packages.readState();
  assert.ok(await stat(dead));
});
