import {
  constants,
  createHash,
  createPublicKey,
  createVerify,
} from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import JSZip from "jszip";

export const ONEPASSWORD_EXTENSION_ID = "aeblfdkhhhdcdjpifhhbdiojplfjncoa";

export interface ExtensionPackageLimits {
  maxPackageBytes: number;
  maxHeaderBytes: number;
  maxFiles: number;
  maxFileBytes: number;
  maxUncompressedBytes: number;
  maxManifestBytes: number;
}

export const ONEPASSWORD_PACKAGE_LIMITS: Readonly<ExtensionPackageLimits> =
  Object.freeze({
    maxPackageBytes: 100 * 1024 * 1024,
    maxHeaderBytes: 1024 * 1024,
    maxFiles: 10_000,
    maxFileBytes: 128 * 1024 * 1024,
    maxUncompressedBytes: 512 * 1024 * 1024,
    maxManifestBytes: 1024 * 1024,
  });

export interface VerifiedCrxPackage {
  readonly id: string;
  readonly sha256: string;
  readonly publicKey: string;
}

export interface UnpackedExtensionPackage extends VerifiedCrxPackage {
  directory: string;
  version: string;
  fileCount: number;
  uncompressedBytes: number;
}

// Keep the authenticated bytes private, so callers cannot swap the archive after
// verification or manufacture a "verified" object. No downloaded code executes.
const verifiedPackages = new WeakMap<
  VerifiedCrxPackage,
  { archive: Buffer; limits: ExtensionPackageLimits }
>();

function fail(reason: string): never {
  throw new Error(`Invalid extension package: ${reason}`);
}

function packageLimits(
  overrides: Partial<ExtensionPackageLimits> = {},
): ExtensionPackageLimits {
  const limits = { ...ONEPASSWORD_PACKAGE_LIMITS, ...overrides };
  for (const value of Object.values(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) fail("invalid size limit");
  }
  return limits;
}

type ProtoField = { number: number; wire: number; bytes?: Buffer };

// Independent, bounded reader for the CRX3 wire format. Schema reference:
// https://chromium.googlesource.com/chromium/src/+/main/components/crx_file/crx3.proto
function protobuf(data: Buffer): ProtoField[] {
  let offset = 0;
  const fields: ProtoField[] = [];
  const varint = () => {
    let value = 0n;
    for (let count = 0; count < 10; count++) {
      if (offset >= data.length) fail("truncated protobuf");
      const byte = data[offset++];
      if (count === 9 && byte > 1) fail("protobuf integer overflow");
      value |= BigInt(byte & 127) << BigInt(count * 7);
      if (!(byte & 128)) return value;
    }
    return fail("oversized protobuf integer");
  };
  while (offset < data.length) {
    if (fields.length >= 256) fail("too many protobuf fields");
    const tag = varint();
    if (tag > 0xffffffffn || tag < 8n) fail("invalid protobuf field");
    const number = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    if (wire === 2) {
      const size = varint();
      if (size > BigInt(data.length - offset)) fail("truncated protobuf bytes");
      const end = offset + Number(size);
      fields.push({ number, wire, bytes: data.subarray(offset, end) });
      offset = end;
    } else if (wire === 0) {
      varint();
      fields.push({ number, wire });
    } else if (wire === 1 || wire === 5) {
      offset += wire === 1 ? 8 : 4;
      if (offset > data.length) fail("truncated protobuf scalar");
      fields.push({ number, wire });
    } else {
      fail("unsupported protobuf wire type");
    }
  }
  return fields;
}

function onlyBytes(fields: ProtoField[], number: number): Buffer {
  const matching = fields.filter((field) => field.number === number);
  if (matching.length !== 1 || !matching[0].bytes)
    fail("missing or duplicated protobuf value");
  return matching[0].bytes;
}

export function extensionIdFromPublicKey(publicKey: Uint8Array): string {
  return createHash("sha256")
    .update(publicKey)
    .digest("hex")
    .slice(0, 32)
    .replace(/[0-9a-f]/g, (digit) =>
      String.fromCharCode(97 + Number.parseInt(digit, 16)),
    );
}

/** Verify the full archive against its developer key and exact expected ID.
 * The default is permanently pinned to 1Password. The explicit ID argument is
 * useful for independent cryptographic fixtures; the installer never supplies it.
 * This proves developer-key authenticity, not a Chrome Web Store review status.
 */
export function verifyCrx3Package(
  input: Uint8Array,
  expectedExtensionId = ONEPASSWORD_EXTENSION_ID,
  overrides: Partial<ExtensionPackageLimits> = {},
): VerifiedCrxPackage {
  const limits = packageLimits(overrides);
  if (!/^[a-p]{32}$/.test(expectedExtensionId)) fail("invalid expected ID");
  if (input.byteLength > limits.maxPackageBytes) fail("package size limit");
  if (input.byteLength < 12) fail("truncated CRX3 prefix");
  const data = Buffer.from(input);
  if (data.toString("ascii", 0, 4) !== "Cr24" || data.readUInt32LE(4) !== 3)
    fail("CRX3 required");
  const headerSize = data.readUInt32LE(8);
  if (
    headerSize === 0 ||
    headerSize > limits.maxHeaderBytes ||
    headerSize > data.length - 12
  )
    fail("invalid CRX3 header size");
  const header = protobuf(data.subarray(12, 12 + headerSize));
  const signedHeader = onlyBytes(header, 10000);
  const declaredId = onlyBytes(protobuf(signedHeader), 1);
  const expectedBytes = Buffer.from(
    [...expectedExtensionId]
      .map((letter) => (letter.charCodeAt(0) - 97).toString(16))
      .join(""),
    "hex",
  );
  if (declaredId.length !== 16 || !declaredId.equals(expectedBytes))
    fail("signed extension ID mismatch");
  const archive = data.subarray(12 + headerSize);
  if (archive.length < 22) fail("missing ZIP archive");
  const proofs = header.filter(
    (field) => field.number === 2 || field.number === 3,
  );
  if (proofs.length === 0 || proofs.length > 32)
    fail("invalid CRX3 proof count");
  const signedLength = Buffer.alloc(4);
  signedLength.writeUInt32LE(signedHeader.length);
  let developerKey: Buffer | undefined;
  for (const proof of proofs) {
    if (!proof.bytes) fail("invalid CRX3 proof");
    const fields = protobuf(proof.bytes);
    const publicKey = onlyBytes(fields, 1);
    const signature = onlyBytes(fields, 2);
    if (
      publicKey.length === 0 ||
      publicKey.length > 16_384 ||
      signature.length === 0 ||
      signature.length > 16_384
    )
      fail("invalid CRX3 key or signature size");
    try {
      const key = createPublicKey({
        key: publicKey,
        format: "der",
        type: "spki",
      });
      if (
        (proof.number === 2 &&
          (key.asymmetricKeyType !== "rsa" ||
            (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)) ||
        (proof.number === 3 &&
          (key.asymmetricKeyType !== "ec" ||
            key.asymmetricKeyDetails?.namedCurve !== "prime256v1"))
      )
        fail("unsupported CRX3 public key");
      const verifier = createVerify("sha256");
      verifier.update(Buffer.from("CRX3 SignedData\0", "utf8"));
      verifier.update(signedLength);
      verifier.update(signedHeader);
      verifier.update(archive);
      // Chromium verifies the RSA proof with PKCS#1 v1.5, despite the old
      // proto comment calling it PSS. EC signatures use ASN.1 DER encoding.
      const valid = verifier.verify(
        { key, padding: constants.RSA_PKCS1_PADDING },
        signature,
      );
      if (!valid) fail("CRX3 signature verification failed");
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith("Invalid extension")
      )
        throw error;
      fail("invalid CRX3 public key or signature");
    }
    if (extensionIdFromPublicKey(publicKey) === expectedExtensionId)
      developerKey = publicKey;
  }
  if (!developerKey) fail("matching developer proof missing");
  const result = Object.freeze({
    id: expectedExtensionId,
    sha256: createHash("sha256").update(data).digest("hex"),
    publicKey: developerKey.toString("base64"),
  });
  verifiedPackages.set(result, { archive, limits });
  return result;
}

type ArchiveEntry = {
  name: string;
  directory: boolean;
  size: number;
  compressedSize: number;
  crc: number;
  localOffset: number;
  endOffset: number;
};

function checkExtra(data: Buffer) {
  for (let offset = 0; offset < data.length;) {
    if (offset + 4 > data.length) fail("invalid ZIP extra field");
    const type = data.readUInt16LE(offset);
    const size = data.readUInt16LE(offset + 2);
    // Avoid ZIP64 and alternative Unicode path interpretations by unzip libraries.
    if (type === 1 || type === 0x7075)
      fail("unsupported ZIP path or ZIP64 field");
    offset += size + 4;
    if (offset > data.length) fail("truncated ZIP extra field");
  }
}

function archivePath(name: string): string {
  if (
    !name ||
    name.length > 1024 ||
    /[\x00-\x1f\x7f\\:]/.test(name) ||
    name.startsWith("/")
  )
    fail("unsafe ZIP path");
  const parts = name.replace(/\/$/, "").split("/");
  if (
    parts.length > 32 ||
    parts.some(
      (part) => !part || part === "." || part === ".." || /[. ]$/.test(part),
    )
  )
    fail("unsafe ZIP path component");
  return parts.map((part) => part.normalize("NFC").toLowerCase()).join("/");
}

// Inspect raw directory names before JSZip can sanitize or merge duplicates.
// Intentionally supports only conventional, single-disk, non-ZIP64 archives.
function inspectArchive(
  data: Buffer,
  limits: ExtensionPackageLimits,
): ArchiveEntry[] {
  let end = -1;
  for (
    let offset = data.length - 22;
    offset >= Math.max(0, data.length - 65_557);
    offset--
  ) {
    if (
      data.readUInt32LE(offset) === 0x06054b50 &&
      offset + 22 + data.readUInt16LE(offset + 20) === data.length
    ) {
      end = offset;
      break;
    }
  }
  if (end < 0) fail("missing ZIP directory");
  if (data.readUInt16LE(end + 4) || data.readUInt16LE(end + 6))
    fail("multipart ZIP unsupported");
  const count = data.readUInt16LE(end + 10);
  const directorySize = data.readUInt32LE(end + 12);
  const directoryStart = data.readUInt32LE(end + 16);
  if (
    count === 0 ||
    count === 0xffff ||
    count > limits.maxFiles ||
    count !== data.readUInt16LE(end + 8) ||
    directoryStart === 0xffffffff ||
    directorySize === 0xffffffff ||
    directoryStart + directorySize !== end
  )
    fail("invalid ZIP directory or file count limit");
  const entries: ArchiveEntry[] = [];
  const names = new Map<string, { directory: boolean; original: string }>();
  let offset = directoryStart;
  let total = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || data.readUInt32LE(offset) !== 0x02014b50)
      fail("truncated ZIP directory entry");
    const flags = data.readUInt16LE(offset + 8);
    const method = data.readUInt16LE(offset + 10);
    const crc = data.readUInt32LE(offset + 16);
    const compressedSize = data.readUInt32LE(offset + 20);
    const size = data.readUInt32LE(offset + 24);
    const nameSize = data.readUInt16LE(offset + 28);
    const extraSize = data.readUInt16LE(offset + 30);
    const commentSize = data.readUInt16LE(offset + 32);
    const externalAttributes = data.readUInt32LE(offset + 38);
    const localOffset = data.readUInt32LE(offset + 42);
    const entryEnd = offset + 46 + nameSize + extraSize + commentSize;
    if (entryEnd > end || data.readUInt16LE(offset + 34))
      fail("invalid ZIP entry");
    if (flags & ~0x080e || (method !== 0 && method !== 8))
      fail("encrypted or unsupported ZIP compression");
    const rawName = data.subarray(offset + 46, offset + 46 + nameSize);
    if (!(flags & 0x800) && rawName.some((byte) => byte > 127))
      fail("ambiguous ZIP filename encoding");
    let name: string;
    try {
      name = decoder.decode(rawName);
    } catch {
      fail("invalid ZIP filename encoding");
    }
    const canonical = archivePath(name);
    const directory = name.endsWith("/");
    const unixType = (externalAttributes >>> 16) & 0xf000;
    if (unixType && unixType !== (directory ? 0x4000 : 0x8000))
      fail("ZIP symlink or special file forbidden");
    if (Boolean(externalAttributes & 0x10) && !directory)
      fail("inconsistent ZIP directory attribute");
    if (names.has(canonical)) fail("duplicate or colliding ZIP path");
    names.set(canonical, { directory, original: name.replace(/\/$/, "") });
    if (
      size > limits.maxFileBytes ||
      (directory && (size || crc || compressedSize > 2))
    )
      fail("ZIP file size limit or nonempty directory");
    total += size;
    if (total > limits.maxUncompressedBytes)
      fail("ZIP uncompressed size limit");
    checkExtra(
      data.subarray(offset + 46 + nameSize, offset + 46 + nameSize + extraSize),
    );
    if (
      localOffset + 30 > directoryStart ||
      data.readUInt32LE(localOffset) !== 0x04034b50
    )
      fail("invalid ZIP local header");
    const localNameSize = data.readUInt16LE(localOffset + 26);
    const localExtraSize = data.readUInt16LE(localOffset + 28);
    const bodyStart = localOffset + 30 + localNameSize + localExtraSize;
    let endOffset = bodyStart + compressedSize;
    if (
      endOffset > directoryStart ||
      flags !== data.readUInt16LE(localOffset + 6) ||
      method !== data.readUInt16LE(localOffset + 8) ||
      !rawName.equals(
        data.subarray(localOffset + 30, localOffset + 30 + localNameSize),
      )
    )
      fail("inconsistent ZIP local header");
    checkExtra(data.subarray(localOffset + 30 + localNameSize, bodyStart));
    // Google packages explicit directories as a two-byte empty DEFLATE stream.
    // JSZip discards directory payloads, so validate the only accepted encoding
    // here instead of letting hidden directory content bypass output limits.
    if (
      directory &&
      !(
        (method === 0 && compressedSize === 0) ||
        (method === 8 &&
          compressedSize === 2 &&
          data[bodyStart] === 3 &&
          data[bodyStart + 1] === 0)
      )
    )
      fail("nonempty or unsupported ZIP directory data");
    if (flags & 8) {
      if (endOffset + 12 > directoryStart) fail("missing ZIP data descriptor");
      if (data.readUInt32LE(endOffset) === 0x08074b50) endOffset += 4;
      if (
        endOffset + 12 > directoryStart ||
        data.readUInt32LE(endOffset) !== crc ||
        data.readUInt32LE(endOffset + 4) !== compressedSize ||
        data.readUInt32LE(endOffset + 8) !== size
      )
        fail("invalid ZIP data descriptor");
      endOffset += 12;
    } else if (
      data.readUInt32LE(localOffset + 14) !== crc ||
      data.readUInt32LE(localOffset + 18) !== compressedSize ||
      data.readUInt32LE(localOffset + 22) !== size
    )
      fail("inconsistent ZIP local sizes");
    entries.push({
      name,
      directory,
      size,
      compressedSize,
      crc,
      localOffset,
      endOffset,
    });
    offset = entryEnd;
  }
  if (offset !== end) fail("extra ZIP directory data");
  // Reject case/Unicode aliases even in implicit parent directories on macOS.
  const parents = new Map<string, string>();
  for (const entry of entries) {
    const parts = entry.name.replace(/\/$/, "").split("/");
    for (let depth = 1; depth < parts.length; depth++) {
      const original = parts.slice(0, depth).join("/");
      const key = archivePath(original);
      const existing = names.get(key);
      if (existing && (!existing.directory || existing.original !== original))
        fail("ZIP file/directory path conflict");
      if (parents.has(key) && parents.get(key) !== original)
        fail("colliding ZIP parent path");
      parents.set(key, original);
    }
  }
  let next = 0;
  for (const entry of [...entries].sort(
    (a, b) => a.localOffset - b.localOffset,
  )) {
    if (entry.localOffset !== next) fail("overlapping or unlisted ZIP data");
    next = entry.endOffset;
  }
  if (next !== directoryStart) fail("unlisted ZIP data");
  return entries;
}

const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++)
    value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value >>> 0;
});

function boundedOutput(entry: ArchiveEntry, maxBytes: number) {
  let bytes = 0;
  let crc = 0xffffffff;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > maxBytes || bytes > entry.size) {
        callback(
          new Error("Invalid extension package: actual ZIP output limit"),
        );
        return;
      }
      for (const byte of chunk)
        crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
      callback(null, chunk);
    },
    flush(callback) {
      callback(
        bytes !== entry.size || (crc ^ 0xffffffff) >>> 0 !== entry.crc
          ? new Error("Invalid extension package: ZIP size or CRC mismatch")
          : undefined,
      );
    },
  });
}

/** Extracts only authenticated packages into a new, private child directory.
 * The caller owns parentDirectory; it must not be a shared attacker-writable path.
 * On any extraction failure the new child is removed; existing installs stay intact.
 */
export async function unpackVerifiedCrxPackage(
  verified: VerifiedCrxPackage,
  parentDirectory: string,
): Promise<UnpackedExtensionPackage> {
  const authenticated = verifiedPackages.get(verified);
  if (!authenticated) fail("package has not been verified");
  const { archive, limits } = authenticated;
  const entries = inspectArchive(archive, limits);
  const manifestEntry = entries.find(
    (entry) => entry.name === "manifest.json" && !entry.directory,
  );
  if (!manifestEntry || manifestEntry.size > limits.maxManifestBytes)
    fail("missing or oversized manifest");
  const zip = await JSZip.loadAsync(archive, {
    createFolders: false,
    checkCRC32: false, // Stream and check each entry below, with bounded output.
    decodeFileName: (bytes) =>
      new TextDecoder("utf-8", { fatal: true }).decode(
        Buffer.from(bytes as Uint8Array),
      ),
  });
  if (Object.keys(zip.files).length !== entries.length)
    fail("ZIP parser entry mismatch");
  for (const entry of entries) {
    const file = zip.files[entry.name];
    if (!file || file.name !== entry.name || file.dir !== entry.directory)
      fail("ZIP parser path mismatch");
  }
  const manifestChunks: Buffer[] = [];
  await pipeline(
    zip.files["manifest.json"].nodeStream(),
    boundedOutput(manifestEntry, limits.maxManifestBytes),
    new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        manifestChunks.push(chunk);
        callback();
      },
    }),
  );
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(Buffer.concat(manifestChunks).toString("utf8"));
  } catch {
    fail("invalid manifest JSON");
  }
  if (
    !manifest ||
    Array.isArray(manifest) ||
    typeof manifest !== "object" ||
    manifest.manifest_version !== 3 ||
    typeof manifest.version !== "string" ||
    !/^\d+(?:\.\d+){0,3}$/.test(manifest.version) ||
    manifest.version
      .split(".")
      .some(
        (part) =>
          Number(part) > 65535 || (part.length > 1 && part.startsWith("0")),
      )
  )
    fail("invalid extension manifest or version");
  const version = manifest.version;
  // Only this manifest property is changed, deriving the unpacked extension ID
  // from the cryptographically verified developer key rather than its directory.
  manifest.key = verified.publicKey;
  await mkdir(parentDirectory, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(
    join(resolve(parentDirectory), ".onepassword-"),
  );
  try {
    await chmod(directory, 0o700);
    for (const entry of entries) {
      const target = join(directory, entry.name);
      if (entry.directory) {
        await mkdir(target, { recursive: true, mode: 0o700 });
        continue;
      }
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      if (entry.name === "manifest.json") {
        await writeFile(target, JSON.stringify(manifest, null, 2) + "\n", {
          flag: "wx",
          mode: 0o600,
        });
      } else {
        await pipeline(
          zip.files[entry.name].nodeStream(),
          boundedOutput(entry, limits.maxFileBytes),
          createWriteStream(target, { flags: "wx", mode: 0o600 }),
        );
      }
    }
    return {
      ...verified,
      directory,
      version,
      fileCount: entries.filter((entry) => !entry.directory).length,
      uncompressedBytes: entries.reduce(
        (total, entry) => total + entry.size,
        0,
      ),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

/** Production entry point: the official 1Password extension ID cannot be changed. */
export function unpackOnePasswordPackage(
  bytes: Uint8Array,
  parentDirectory: string,
  limits?: Partial<ExtensionPackageLimits>,
): Promise<UnpackedExtensionPackage> {
  return unpackVerifiedCrxPackage(
    verifyCrx3Package(bytes, ONEPASSWORD_EXTENSION_ID, limits),
    parentDirectory,
  );
}
