import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { WorkspaceBackgrounds } from "../src/main/workspace-backgrounds";

test("background import keeps a durable optimized copy and deduplicates images", async () => {
  const root = await mkdtemp(join(tmpdir(), "pagi-background-"));
  try {
    const path = join(root, "My landscape.png");
    await sharp({
      create: { width: 4000, height: 2500, channels: 3, background: "#39567b" },
    })
      .png()
      .toFile(path);
    const backgrounds = new WorkspaceBackgrounds(join(root, "runtime"));
    const background = await backgrounds.importFile(path);
    assert.equal(background.name, "My landscape.png");
    assert.deepEqual(await backgrounds.importFile(path), background);
    await rm(path);
    const restored = new WorkspaceBackgrounds(join(root, "runtime"));
    const data = await restored.read(background.assetId);
    assert.ok(data.startsWith("data:image/webp;base64,"));
    const meta = await sharp(
      Buffer.from(data.split(",")[1], "base64"),
    ).metadata();
    assert.equal(meta.format, "webp");
    assert.equal(meta.height, 2160);
    assert.ok(meta.width! <= 3840);
    assert.equal(meta.exif, undefined);
    assert.deepEqual(
      await readdir(join(root, "runtime", "workspace-backgrounds")),
      [`${background.assetId}.webp`],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("invalid, oversized and non-raster files are rejected without creating assets", async () => {
  const root = await mkdtemp(join(tmpdir(), "pagi-background-"));
  try {
    const backgrounds = new WorkspaceBackgrounds(join(root, "runtime"));
    for (const [name, bytes, message] of [
      ["broken.png", Buffer.from("not an image"), /could not be opened/],
      ["large.jpg", Buffer.alloc(20 * 1024 * 1024 + 1), /smaller than 20 MB/],
      [
        "vector.svg",
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>',
        ),
        /could not be opened/,
      ],
    ] as const) {
      const path = join(root, name);
      await writeFile(path, bytes);
      await assert.rejects(backgrounds.importFile(path), message);
    }
    const tooManyPixels = join(root, "huge.png");
    await sharp({
      create: { width: 6500, height: 6500, channels: 3, background: "#fff" },
    })
      .png()
      .toFile(tooManyPixels);
    await assert.rejects(
      backgrounds.importFile(tooManyPixels),
      /40 megapixels/,
    );
    await assert.rejects(
      backgrounds.read("../../private"),
      /Invalid background/,
    );
    await assert.rejects(backgrounds.read("a".repeat(64)), /unavailable/);
    await assert.rejects(
      readdir(join(root, "runtime", "workspace-backgrounds")),
      { code: "ENOENT" },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
