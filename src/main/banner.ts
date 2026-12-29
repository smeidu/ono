import sharp from "sharp";
export interface BannerOperations {
  width: number;
  height: number;
  crop: { x: number; y: number; width: number; height: number };
  blackOverlay: number;
  title: string | null;
}
export type BannerResult = {
  png: Buffer;
  metadata: { width: number; height: number; format: string };
};
export type BannerComposer = (
  bytes: Buffer,
  args: BannerOperations,
  signal: AbortSignal,
) => Promise<BannerResult>;
export function operations(value: any): BannerOperations {
  const c = value?.crop;
  if (
    !value ||
    !Number.isInteger(value.width) ||
    !Number.isInteger(value.height) ||
    value.width < 64 ||
    value.height < 64 ||
    value.width > 4096 ||
    value.height > 4096 ||
    !Number.isFinite(value.blackOverlay) ||
    value.blackOverlay < 0 ||
    value.blackOverlay > 1 ||
    !c ||
    ![c.x, c.y, c.width, c.height].every(Number.isFinite) ||
    c.x < 0 ||
    c.y < 0 ||
    c.width <= 0 ||
    c.height <= 0 ||
    c.x + c.width > 1.000001 ||
    c.y + c.height > 1.000001 ||
    (value.title !== null &&
      (typeof value.title !== "string" || value.title.length > 200))
  )
    throw new Error("Invalid banner operations");
  return {
    width: value.width,
    height: value.height,
    crop: { x: c.x, y: c.y, width: c.width, height: c.height },
    blackOverlay: value.blackOverlay,
    title: value.title,
  };
}
export const defaultOperations: BannerOperations = {
  width: 1600,
  height: 600,
  crop: { x: 0, y: 0, width: 1, height: 1 },
  blackOverlay: 0.55,
  title: null,
};
export async function imageMetadata(bytes: Buffer) {
  if (bytes.length > 20 * 1024 * 1024)
    throw new Error("Source image exceeds 20 MiB");
  const m = await sharp(bytes, { limitInputPixels: 40_000_000 }).metadata();
  if (
    !["png", "jpeg", "webp"].includes(m.format ?? "") ||
    !m.width ||
    !m.height ||
    m.width * m.height > 40_000_000
  )
    throw new Error("Unsupported image bytes");
  return { width: m.width, height: m.height, format: m.format };
}
const xml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c]!,
  );
export async function composeBanner(bytes: Buffer, args: unknown) {
  return (await renderBanner(bytes, args)).png;
}
export async function renderBanner(
  bytes: Buffer,
  args: unknown,
  processing?: () => void,
): Promise<BannerResult> {
  const op = operations(args),
    m = await imageMetadata(bytes);
  const left = Math.min(m.width - 1, Math.floor(op.crop.x * m.width)),
    top = Math.min(m.height - 1, Math.floor(op.crop.y * m.height));
  const crop = {
    left,
    top,
    width: Math.max(
      1,
      Math.min(m.width - left, Math.round(op.crop.width * m.width)),
    ),
    height: Math.max(
      1,
      Math.min(m.height - top, Math.round(op.crop.height * m.height)),
    ),
  };
  const lines = op.title?.match(/.{1,38}(?:\s|$)|.{1,38}/g)?.slice(0, 4) ?? [];
  const font = Math.max(16, Math.round(op.width * 0.036));
  const text = lines
    .map(
      (line, i) =>
        `<text x="${op.width * 0.06}" y="${op.height * 0.48 + i * font * 1.25}" fill="white" font-family="sans-serif" font-weight="600" font-size="${font}">${xml(line.trim())}</text>`,
    )
    .join("");
  const overlay = Buffer.from(
    `<svg width="${op.width}" height="${op.height}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="black" opacity="${op.blackOverlay}"/>${text}</svg>`,
  );
  const pending = sharp(bytes, { limitInputPixels: 40_000_000 })
    .extract(crop)
    .resize(op.width, op.height, { fit: "cover", position: "centre" })
    .composite([{ input: overlay }])
    .png()
    .toBuffer();
  processing?.();
  return { png: await pending, metadata: m };
}
