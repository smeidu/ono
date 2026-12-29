import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import sharp from "sharp";
import type { WorkspaceBackground } from "../shared/contracts";
import { backgroundAssetId } from "../shared/workspace-background";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_PIXELS = 40_000_000;

/** Imported copies are immutable; workspace state only stores their IDs. */
export class WorkspaceBackgrounds {
  private directory: string;

  constructor(runtime: string) {
    this.directory = join(runtime, "workspace-backgrounds");
  }

  async importFile(path: string): Promise<WorkspaceBackground> {
    const file = await open(path, "r");
    let bytes: Buffer;
    try {
      const stat = await file.stat();
      if (!stat.isFile()) throw new Error("Choose an image file.");
      if (stat.size > MAX_FILE_BYTES)
        throw new Error("Choose an image smaller than 20 MB.");
      // Bound the read even if the source file grows after stat().
      const buffer = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead > MAX_FILE_BYTES)
        throw new Error("Choose an image smaller than 20 MB.");
      bytes = buffer.subarray(0, bytesRead);
    } finally {
      await file.close();
    }

    let image: Buffer;
    try {
      const source = sharp(bytes, { limitInputPixels: MAX_PIXELS });
      const metadata = await source.metadata();
      if (
        !metadata.format ||
        !["jpeg", "png", "webp", "gif", "heif"].includes(metadata.format)
      )
        throw new Error("Unsupported format");
      image = await source
        .rotate()
        .resize({
          width: 3840,
          height: 2160,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: 85 })
        .toBuffer();
    } catch {
      throw new Error(
        "This image could not be opened. Choose a valid PNG, JPG, WebP, GIF or AVIF image up to 40 megapixels.",
      );
    }
    const assetId = createHash("sha256").update(image).digest("hex");
    await mkdir(this.directory, { recursive: true });
    const temporary = join(this.directory, `${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, image, { flag: "wx", mode: 0o600 });
      await rename(temporary, join(this.directory, `${assetId}.webp`));
    } finally {
      await rm(temporary, { force: true });
    }
    return {
      assetId,
      name:
        basename(path)
          .replace(/[\x00-\x1f]/g, "")
          .trim()
          .slice(0, 255) || "Background image",
    };
  }

  async read(assetId: unknown): Promise<string> {
    if (!backgroundAssetId(assetId))
      throw new Error("Invalid background image");
    try {
      const image = await readFile(join(this.directory, `${assetId}.webp`));
      return `data:image/webp;base64,${image.toString("base64")}`;
    } catch {
      throw new Error(
        "This background image is unavailable. Choose another image or remove it to use the theme background.",
      );
    }
  }
}
