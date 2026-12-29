import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatGPTAuth } from "../src/main/chatgpt-auth";
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) =>
    Buffer.from(Buffer.from(s).map((b) => b ^ 0x55)),
  decryptString: (s: Buffer) => Buffer.from(s.map((b) => b ^ 0x55)).toString(),
};
async function settled(auth: ChatGPTAuth) {
  for (let i = 0; i < 100 && auth.status().state === "connecting"; i++)
    await new Promise((r) => setTimeout(r, 5));
  assert.notEqual(auth.status().state, "connecting");
}
test("ChatGPT credentials are encrypted, refresh is serialized, logout prevents reuse", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ono-oauth-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const auth = new ChatGPTAuth(root, storage);
  const models = await (auth as any).models;
  const provider = models.getProvider("openai-codex");
  let refreshes = 0;
  models.setProvider({
    ...provider,
    auth: {
      oauth: {
        name: "Fixture",
        isSubscription: true,
        login: async () => ({
          type: "oauth",
          access: "secret-access",
          refresh: "secret-refresh",
          expires: 0,
        }),
        refresh: async () => {
          refreshes++;
          await new Promise((r) => setTimeout(r, 10));
          return {
            type: "oauth",
            access: "new-access",
            refresh: "rotated-refresh",
            expires: Date.now() + 3600000,
          };
        },
        toAuth: async (c: any) => ({ apiKey: c.access }),
      },
    },
  });
  auth.start(async () => {});
  await settled(auth);
  assert.equal(auth.status().configured, true);
  assert.equal(
    readFileSync(join(root, "chatgpt-oauth.bin")).includes(
      Buffer.from("secret"),
    ),
    false,
  );
  assert.equal(JSON.stringify(auth.status()).includes("secret"), false);
  assert.deepEqual(await Promise.all([auth.key(), auth.key()]), [
    "new-access",
    "new-access",
  ]);
  assert.equal(refreshes, 1);
  const restarted = new ChatGPTAuth(root, storage);
  assert.equal(restarted.status().configured, true);
  assert.equal(await restarted.key(), "new-access");
  await auth.logout();
  assert.equal(auth.status().configured, false);
  await assert.rejects(auth.key(), /Reconnect ChatGPT/);
});
test("ChatGPT cancel discards unfinished login and insecure storage blocks connection", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ono-oauth-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const auth = new ChatGPTAuth(root, storage);
  const models = await (auth as any).models;
  const provider = models.getProvider("openai-codex");
  models.setProvider({
    ...provider,
    auth: {
      oauth: {
        ...provider.auth.oauth,
        login: async ({ signal }: any) =>
          new Promise((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(Error("cancel"))),
          ),
      },
    },
  });
  auth.start(async () => {});
  await new Promise((r) => setTimeout(r, 10));
  auth.cancel();
  await settled(auth);
  assert.equal(auth.status().configured, false);
  const insecure = new ChatGPTAuth(root, {
    ...storage,
    isEncryptionAvailable: () => false,
  });
  assert.throws(() => insecure.start(async () => {}), /secure storage/);
});
