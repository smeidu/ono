import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createSign, type KeyObject } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import {
  ONEPASSWORD_EXTENSION_ID,
  extensionIdFromPublicKey,
  verifyCrx3Package,
  unpackVerifiedCrxPackage,
  unpackOnePasswordPackage,
  type ExtensionPackageLimits,
} from "../src/main/onepassword-package";

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const publicBytes = (key: KeyObject) =>
  key.export({ type: "spki", format: "der" });
const rsaId = extensionIdFromPublicKey(publicBytes(rsa.publicKey));

function varint(value: number) {
  const bytes: number[] = [];
  do {
    bytes.push((value & 127) | (value > 127 ? 128 : 0));
    value = Math.floor(value / 128);
  } while (value);
  return Buffer.from(bytes);
}
function field(number: number, bytes: Buffer) {
  return Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes]);
}
function crx(
  archive: Buffer,
  options: {
    keys?: { publicKey: KeyObject; privateKey: KeyObject };
    id?: string;
    duplicateHeader?: boolean;
    extraHeader?: Buffer;
  } = {},
) {
  const keys = options.keys ?? rsa;
  const key = publicBytes(keys.publicKey);
  const id = options.id ?? extensionIdFromPublicKey(key);
  const signedHeader = field(
    1,
    Buffer.from(
      [...id]
        .map((letter) => (letter.charCodeAt(0) - 97).toString(16))
        .join(""),
      "hex",
    ),
  );
  const size = Buffer.alloc(4);
  size.writeUInt32LE(signedHeader.length);
  const signer = createSign("sha256");
  signer.update(Buffer.from("CRX3 SignedData\0"));
  signer.update(size);
  signer.update(signedHeader);
  signer.update(archive);
  const proof = Buffer.concat([
    field(1, key),
    field(2, signer.sign(keys.privateKey)),
  ]);
  const header = Buffer.concat([
    field(keys.publicKey.asymmetricKeyType === "rsa" ? 2 : 3, proof),
    field(10000, signedHeader),
    options.duplicateHeader ? field(10000, signedHeader) : Buffer.alloc(0),
    options.extraHeader ?? Buffer.alloc(0),
  ]);
  const prefix = Buffer.alloc(12);
  prefix.write("Cr24");
  prefix.writeUInt32LE(3, 4);
  prefix.writeUInt32LE(header.length, 8);
  return Buffer.concat([prefix, header, archive]);
}

async function archive(
  configure?: (zip: JSZip) => void,
  options: JSZip.JSZipGeneratorOptions<"nodebuffer"> = {},
) {
  const zip = new JSZip();
  zip.file(
    "manifest.json",
    JSON.stringify({
      manifest_version: 3,
      version: "8.12.38.1",
      name: "Test extension",
      key: "untrusted manifest key",
      background: { service_worker: "worker.js" },
    }),
  );
  zip.file("worker.js", "throw new Error('must never execute');");
  configure?.(zip);
  return zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    ...options,
  });
}

async function destination(t: { after(fn: () => Promise<void>): void }) {
  const dir = await mkdtemp(join(tmpdir(), "ono-crx-package-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function unpack(
  bytes: Buffer,
  directory: string,
  limits?: Partial<ExtensionPackageLimits>,
) {
  return unpackVerifiedCrxPackage(
    verifyCrx3Package(crx(bytes), rsaId, limits),
    directory,
  );
}

function entries(bytes: Buffer) {
  const result: { name: string; central: number; local: number }[] = [];
  let end = bytes.length - 22;
  while (bytes.readUInt32LE(end) !== 0x06054b50) end--;
  let offset = bytes.readUInt32LE(end + 16);
  while (offset < end) {
    const nameSize = bytes.readUInt16LE(offset + 28);
    result.push({
      name: bytes.toString("utf8", offset + 46, offset + 46 + nameSize),
      central: offset,
      local: bytes.readUInt32LE(offset + 42),
    });
    offset +=
      46 +
      nameSize +
      bytes.readUInt16LE(offset + 30) +
      bytes.readUInt16LE(offset + 32);
  }
  return result;
}

test("CRX3 verifies RSA and EC proofs, and the production default pins 1Password's exact ID", async () => {
  const zip = await archive();
  for (const keys of [rsa, ec]) {
    const id = extensionIdFromPublicKey(publicBytes(keys.publicKey));
    const result = verifyCrx3Package(crx(zip, { keys }), id);
    assert.equal(result.id, id);
    assert.equal(
      result.publicKey,
      publicBytes(keys.publicKey).toString("base64"),
    );
    assert.match(result.sha256, /^[0-9a-f]{64}$/);
    assert.ok(Object.isFrozen(result));
  }
  assert.equal(ONEPASSWORD_EXTENSION_ID, "aeblfdkhhhdcdjpifhhbdiojplfjncoa");
  assert.throws(
    () => verifyCrx3Package(crx(zip)),
    /signed extension ID mismatch/,
  );
});

test("signature binds the archive and signed header; unrelated signer cannot claim expected ID", async () => {
  const valid = crx(await archive());
  const mutated = Buffer.from(valid);
  mutated[mutated.length - 15] ^= 1;
  assert.throws(
    () => verifyCrx3Package(mutated, rsaId),
    /signature verification failed/,
  );
  assert.throws(
    () =>
      verifyCrx3Package(crx(awaitedEmptyZip(), { id: rsaId, keys: ec }), rsaId),
    /developer proof missing/,
  );
  assert.throws(
    () => verifyCrx3Package(valid, "a".repeat(32)),
    /signed extension ID mismatch/,
  );
});

function awaitedEmptyZip() {
  // Empty conventional ZIP is enough to test proof validation (not extraction).
  const bytes = Buffer.alloc(22);
  bytes.writeUInt32LE(0x06054b50);
  return bytes;
}

test("rejects malformed, duplicated and oversized CRX header data before extraction", async () => {
  const zip = await archive();
  assert.throws(
    () => verifyCrx3Package(Buffer.from("Cr24"), rsaId),
    /truncated/,
  );
  const wrongVersion = crx(zip);
  wrongVersion.writeUInt32LE(2, 4);
  assert.throws(() => verifyCrx3Package(wrongVersion, rsaId), /CRX3 required/);
  const hugeHeader = crx(zip);
  hugeHeader.writeUInt32LE(0xffffffff, 8);
  assert.throws(() => verifyCrx3Package(hugeHeader, rsaId), /header size/);
  assert.throws(
    () => verifyCrx3Package(crx(zip, { duplicateHeader: true }), rsaId),
    /duplicated/,
  );
  assert.throws(
    () =>
      verifyCrx3Package(crx(zip, { extraHeader: Buffer.from([0x80]) }), rsaId),
    /truncated protobuf/,
  );
  assert.throws(
    () => verifyCrx3Package(crx(zip), rsaId, { maxHeaderBytes: 20 }),
    /header size/,
  );
  assert.throws(
    () => verifyCrx3Package(crx(zip), rsaId, { maxPackageBytes: 20 }),
    /package size limit/,
  );
  assert.throws(
    () => verifyCrx3Package(crx(zip), rsaId, { maxFiles: NaN }),
    /invalid size limit/,
  );
});

test("extracts authentic content privately, derives manifest key, and never executes scripts", async (t) => {
  const parent = await destination(t);
  const input = crx(await archive((zip) => zip.file("icons/logo.txt", "logo")));
  const verified = verifyCrx3Package(input, rsaId);
  input.fill(0); // Caller cannot swap authenticated content through a shared Buffer.
  const result = await unpackVerifiedCrxPackage(verified, parent);
  assert.equal(result.id, rsaId);
  assert.equal(result.version, "8.12.38.1");
  assert.equal(result.fileCount, 3);
  assert.equal((await stat(result.directory)).mode & 0o777, 0o700);
  assert.equal(
    (await stat(join(result.directory, "worker.js"))).mode & 0o777,
    0o600,
  );
  const manifest = JSON.parse(
    await readFile(join(result.directory, "manifest.json"), "utf8"),
  );
  assert.equal(manifest.key, publicBytes(rsa.publicKey).toString("base64"));
  assert.deepEqual(manifest.background, { service_worker: "worker.js" });
  assert.equal(
    await readFile(join(result.directory, "worker.js"), "utf8"),
    "throw new Error('must never execute');",
  );
  assert.equal(
    await readFile(join(result.directory, "icons/logo.txt"), "utf8"),
    "logo",
  );
  await assert.rejects(
    () => unpackVerifiedCrxPackage({ ...verified }, parent),
    /has not been verified/,
  );
  assert.throws(
    () => unpackOnePasswordPackage(crx(awaitedEmptyZip()), parent),
    /ID mismatch/,
  );
});

test("supports streaming ZIP data descriptors with bounded actual output", async (t) => {
  const parent = await destination(t);
  const result = await unpack(
    await archive(undefined, { streamFiles: true }),
    parent,
  );
  assert.equal(result.fileCount, 2);
});

test("accepts Google's empty DEFLATE directory encoding but rejects hidden directory content", async (t) => {
  const parent = await destination(t);
  const good = addDeflatedDirectory(await archive(), Buffer.from([3, 0]));
  const result = await unpack(good, parent);
  assert.ok((await stat(join(result.directory, "empty"))).isDirectory());
  const bad = addDeflatedDirectory(await archive(), Buffer.from([3, 1]));
  await assert.rejects(
    () => unpack(bad, parent),
    /unsupported ZIP directory data/,
  );
});

function addDeflatedDirectory(original: Buffer, payload: Buffer) {
  const end = Buffer.from(original.subarray(original.length - 22));
  const start = end.readUInt32LE(16);
  const name = Buffer.from("empty/");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(payload.length, 20);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0x10, 38);
  central.writeUInt32LE(start, 42);
  end.writeUInt16LE(end.readUInt16LE(8) + 1, 8);
  end.writeUInt16LE(end.readUInt16LE(10) + 1, 10);
  end.writeUInt32LE(end.readUInt32LE(12) + central.length + name.length, 12);
  end.writeUInt32LE(start + local.length + name.length + payload.length, 16);
  return Buffer.concat([
    original.subarray(0, start),
    local,
    name,
    payload,
    original.subarray(start, original.length - 22),
    central,
    name,
    end,
  ]);
}

test("rejects traversal, absolute, separator and file/directory collisions", async (t) => {
  const parent = await destination(t);
  for (const name of [
    "../outside",
    "/absolute",
    "dir/../../outside",
    "dir\\escape",
    "C:escape",
    "a//b",
    "a/./b",
    "a./b",
  ]) {
    const bytes = await archive((zip) =>
      zip.file(name, "bad", { createFolders: false }),
    );
    await assert.rejects(() => unpack(bytes, parent), /unsafe ZIP path/);
  }
  for (const pair of [
    ["parent", "parent/child"],
    ["ICON/a", "icon/b"],
    ["icons/", "ICONS/b"],
  ]) {
    await assert.rejects(
      () => unpackOnePair(pair, parent),
      /conflict|colliding/,
    );
  }
  assert.deepEqual(await readdir(parent), []);
});

async function unpackOnePair(names: string[], parent: string) {
  return unpack(
    await archive((zip) => {
      for (const name of names)
        zip.file(name, name.endsWith("/") ? "" : "test", {
          createFolders: false,
        });
    }),
    parent,
  );
}

test("rejects duplicates before JSZip silently merges them, including case aliases", async (t) => {
  const parent = await destination(t);
  const bytes = await archive((zip) => {
    zip.file("a.txt", "a");
    zip.file("b.txt", "b");
  });
  const b = entries(bytes).find((entry) => entry.name === "b.txt")!;
  bytes.write("a.txt", b.central + 46);
  bytes.write("a.txt", b.local + 30);
  await assert.rejects(() => unpack(bytes, parent), /duplicate or colliding/);
  await assert.rejects(
    () => unpackOnePair(["A.txt", "a.txt"], parent),
    /duplicate or colliding/,
  );
});

test("rejects symlinks, special files, encryption, unsupported compression and local-header disagreement", async (t) => {
  const parent = await destination(t);
  const symlink = await archive(
    (zip) => zip.file("link", "../outside", { unixPermissions: 0o120777 }),
    { platform: "UNIX" },
  );
  await assert.rejects(
    () => unpack(symlink, parent),
    /symlink or special file/,
  );
  for (const mutate of [
    (b: Buffer, e: ReturnType<typeof entries>[number]) =>
      b.writeUInt16LE(1, e.central + 8),
    (b: Buffer, e: ReturnType<typeof entries>[number]) =>
      b.writeUInt16LE(99, e.central + 10),
    (b: Buffer, e: ReturnType<typeof entries>[number]) =>
      b.writeUInt16LE(0xffff, e.local + 28),
    (b: Buffer, e: ReturnType<typeof entries>[number]) =>
      b.write("x", e.local + 30),
  ]) {
    const bytes = await archive();
    mutate(bytes, entries(bytes)[0]);
    await assert.rejects(
      () => unpack(bytes, parent),
      /unsupported|inconsistent/,
    );
  }
});

test("enforces file count, per-file, total and manifest size limits", async (t) => {
  const parent = await destination(t);
  const bytes = await archive((zip) => zip.file("large.txt", "a".repeat(1024)));
  for (const limits of [
    { maxFiles: 2 },
    { maxFileBytes: 512 },
    { maxUncompressedBytes: 1050 },
    { maxManifestBytes: 10 },
  ])
    await assert.rejects(
      () => unpack(bytes, parent, limits),
      /limit|oversized/,
    );
  assert.deepEqual(await readdir(parent), []);
});

test("rejects forged smaller inflated size and bad CRC and removes only its new directory", async (t) => {
  const parent = await destination(t);
  const baseline = await unpack(await archive(), parent);
  for (const kind of ["size", "crc"]) {
    const bytes = await archive((zip) =>
      zip.file("large.txt", "a".repeat(100_000)),
    );
    const entry = entries(bytes).find((entry) => entry.name === "large.txt")!;
    if (kind === "size") {
      bytes.writeUInt32LE(1, entry.central + 24);
      bytes.writeUInt32LE(1, entry.local + 22);
    } else {
      bytes.writeUInt32LE(123, entry.central + 16);
      bytes.writeUInt32LE(123, entry.local + 14);
    }
    await assert.rejects(
      () => unpack(bytes, parent),
      /actual ZIP output limit|CRC mismatch/,
    );
    assert.equal((await readdir(parent)).length, 1);
    assert.ok(await stat(join(baseline.directory, "manifest.json")));
  }
});

test("rejects bad manifest, unsafe versions and ZIP64/multipart/trailing bytes", async (t) => {
  const parent = await destination(t);
  for (const text of [
    "null",
    "[]",
    "broken JSON",
    JSON.stringify({ manifest_version: 2, version: "1" }),
    JSON.stringify({ manifest_version: 3, version: "../1" }),
    JSON.stringify({ manifest_version: 3, version: "01.2" }),
  ]) {
    await assert.rejects(
      () => unpack(awaitedArchiveText(text), parent),
      /manifest|version/,
    );
  }
  for (const mutate of [
    (b: Buffer) => b.writeUInt16LE(0xffff, b.length - 12),
    (b: Buffer) => b.writeUInt16LE(1, b.length - 18),
  ]) {
    const bytes = await archive();
    mutate(bytes);
    await assert.rejects(() => unpack(bytes, parent), /directory|multipart/);
  }
  await assert.rejects(
    async () =>
      unpack(Buffer.concat([await archive(), Buffer.from("tail")]), parent),
    /directory/,
  );
});

// Small sync STORE archive helper keeps malformed manifest fixtures independent
// of the parser under test, without downloading or checking in binary fixtures.
function awaitedArchiveText(text: string): Buffer {
  const name = Buffer.from("manifest.json");
  const body = Buffer.from(text);
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(body.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(body.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + body.length, 16);
  return Buffer.concat([local, name, body, central, name, end]);
}
