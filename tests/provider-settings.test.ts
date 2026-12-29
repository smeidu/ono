import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderSettings } from "../src/main/provider-settings";
import { PROVIDERS } from "../src/shared/intelligence";
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) =>
    Buffer.from(Buffer.from(s).map((b) => b ^ 0x55)),
  decryptString: (s: Buffer) =>
    Buffer.from(s)
      .map((b) => b ^ 0x55)
      .toString(),
};
test("provider keys are isolated; model selections survive restart; session keys do not", () => {
  const dir = mkdtempSync(join(tmpdir(), "pagi-providers-"));
  try {
    const p = new ProviderSettings(dir, storage);
    p.saveKey("openai", "test-openai-key-only", false);
    p.saveKey("anthropic", "test-anthropic-key-only", false);
    p.saveKey("openrouter", "test-router-key-only", true);
    p.select("anthropic", "claude-opus-5");
    p.select("openrouter", "moonshotai/kimi-k3");
    assert.equal(p.key("openai"), "test-openai-key-only");
    assert.equal(p.key("anthropic"), "test-anthropic-key-only");
    assert.equal(p.key("openrouter"), "test-router-key-only");
    assert.equal(existsSync(join(dir, "secrets-openrouter.bin")), false);
    assert.ok(
      !readFileSync(join(dir, "secrets-anthropic.bin")).includes(
        Buffer.from("test-anthropic-key-only"),
      ),
    );
    assert.ok(!JSON.stringify(p.status()).includes("test-"));
    const next = new ProviderSettings(dir, storage);
    assert.deepEqual(next.selection(), {
      provider: "openrouter",
      model: "moonshotai/kimi-k3",
    });
    assert.equal(next.status().providers.anthropic.model, "claude-opus-5");
    assert.equal(next.key("openai"), "test-openai-key-only");
    assert.throws(() => next.key("openrouter"), /OpenRouter/);
    assert.throws(() => next.select("anthropic", "x-ai/grok-4.6"));
    assert.throws(() =>
      next.saveKey("../../escape", "test-invalid-only", false),
    );
    assert.throws(() => next.select("openrouter", "moonshotai/kimi-k2"));
    assert.deepEqual(next.selection(), p.selection());
    for (const provider of Object.values(PROVIDERS))
      assert.equal(
        new Set(provider.models.map((m) => m.id)).size,
        provider.models.length,
      );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("secure storage unavailable cannot persist a plaintext key", () => {
  const dir = mkdtempSync(join(tmpdir(), "pagi-key-"));
  try {
    const p = new ProviderSettings(dir, {
      ...storage,
      isEncryptionAvailable: () => false,
    });
    assert.throws(
      () => p.saveKey("anthropic", "test-anthropic-key-only", false),
      /Secure storage/,
    );
    assert.equal(existsSync(join(dir, "secrets-anthropic.bin")), false);
    p.saveKey("anthropic", "test-session-key-only", true);
    assert.equal(p.key("anthropic"), "test-session-key-only");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
