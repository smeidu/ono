import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, writeFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import type { SafeStorage } from "electron";

type Vault = Pick<
  SafeStorage,
  "isAsyncEncryptionAvailable" | "encryptStringAsync" | "decryptStringAsync"
>;
const magic = Buffer.from("ONOCHAT\x01");
const nonceSize = 12;
const tagSize = 16;
export const overhead = magic.length + nonceSize + tagSize;

// Wrap a random profile key once with macOS Keychain. No Keychain operation
// on the token streaming path. Bind ciphertext to its intended record.
export class ConversationStorage {
  private constructor(private readonly key: Buffer) {}
  static async load(root: string, vault: Vault) {
    if (!(await vault.isAsyncEncryptionAvailable()))
      throw Error("Secure storage unavailable");
    const file = join(root, "conversation-key-v1.bin");
    let handle;
    try {
      handle = await open(
        file,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // Never silently start a second key lineage in a profile whose key
      // disappeared. The marker contains no secret material.
      await lstat(file + ".initialized").then(
        () => {
          throw Error("Restore the missing profile key");
        },
        (error) => {
          if (error.code !== "ENOENT") throw error;
        },
      );
      const secret = randomBytes(32).toString("base64");
      const wrapped = await vault.encryptStringAsync(secret);
      if ((await vault.decryptStringAsync(wrapped)).result !== secret)
        throw Error("Key verification failed");
      await writeFile(file, wrapped, { flag: "wx", mode: 0o600, flush: true });
      await writeFile(file + ".initialized", "1", { flag: "wx", mode: 0o600 });
      return new ConversationStorage(Buffer.from(secret, "base64"));
    }
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || !stat.size || stat.size > 16384)
        throw Error("Invalid protected profile key");
      const { result } = await vault.decryptStringAsync(
        await handle.readFile(),
      );
      const key = Buffer.from(result, "base64");
      if (key.length !== 32 || key.toString("base64") !== result)
        throw Error("Invalid protected profile key");
      return new ConversationStorage(key);
    } finally {
      await handle.close();
    }
  }
  seal(id: string, content: Buffer): Buffer {
    const nonce = randomBytes(nonceSize);
    const cipher = createCipheriv("aes-256-gcm", this.key, nonce);
    cipher.setAAD(Buffer.from(id));
    const data = Buffer.concat([cipher.update(content), cipher.final()]);
    return Buffer.concat([magic, nonce, cipher.getAuthTag(), data]);
  }
  read(id: string, record: Buffer) {
    // Pre-alpha JSON and attachments remain readable. Encrypt on the next save.
    if (!record.subarray(0, magic.length).equals(magic)) return record;
    if (record.length < overhead) throw Error("Invalid conversation record");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.key,
      record.subarray(magic.length, magic.length + nonceSize),
    );
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(record.subarray(overhead - tagSize, overhead));
    return Buffer.concat([
      decipher.update(record.subarray(overhead)),
      decipher.final(),
    ]);
  }
}

// Unpackaged development and test fixtures use the legacy codec. Mac builds
// must obtain the profile key before constructing the agent.
export type ConversationCodec = Pick<ConversationStorage, "seal" | "read">;
export const legacyRecords: ConversationCodec = {
  seal: (_, data) => data,
  read: (_, data) => data,
};
