import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { artwork, centeredMark } from "./brand-mark.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, "assets/app-icon");
const icon = (
  small = false,
) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <title>ONO macOS app icon</title>
  <defs>
    <linearGradient id="charcoal" x1="0" y1="0" x2="0.7" y2="1">
      <stop stop-color="#293229"/><stop offset="1" stop-color="#111610"/>
    </linearGradient>
    <linearGradient id="edge" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#ffffff" stop-opacity=".16"/><stop offset="1" stop-color="#ffffff" stop-opacity=".025"/>
    </linearGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="12"/>
    </filter>
  </defs>
  <rect x="100" y="112" width="824" height="824" rx="184" fill="#000000" opacity=".24" filter="url(#shadow)"/>
  <rect x="100" y="100" width="824" height="824" rx="184" fill="url(#charcoal)"/>
  <rect x="102" y="102" width="820" height="820" rx="182" fill="none" stroke="url(#edge)" stroke-width="3"/>
  <g transform="${centeredMark(512, 512, small ? 792 : 672)}">${artwork}</g>
</svg>\n`;

await mkdir(output, { recursive: true });
const svg = icon();
await writeFile(path.join(output, "ONO.svg"), svg);
const scratch = await mkdtemp(path.join(tmpdir(), "ONO-icon-"));
const iconset = path.join(scratch, "ONO.iconset");
await mkdir(iconset);
const sizes = [16, 32, 128, 256, 512];
const pngs = new Map();
try {
  for (const points of sizes) {
    for (const scale of [1, 2]) {
      const pixels = points * scale;
      if (!pngs.has(pixels)) {
        pngs.set(
          pixels,
          await sharp(Buffer.from(icon(pixels <= 64)))
            .resize(pixels, pixels)
            .toColourspace("srgb")
            .png()
            .toBuffer(),
        );
      }
      await writeFile(
        path.join(
          iconset,
          `icon_${points}x${points}${scale === 2 ? "@2x" : ""}.png`,
        ),
        pngs.get(pixels),
      );
    }
  }
  await writeFile(path.join(output, "ONO.png"), pngs.get(1024));
  execFileSync("/usr/bin/iconutil", [
    "--convert",
    "icns",
    "--output",
    path.join(output, "ONO.icns"),
    iconset,
  ]);

  const displaySizes = [16, 32, 64, 128, 256];
  const swatches = displaySizes
    .map((size, i) => {
      const x = 64 + i * 194;
      const data = pngs.get(size).toString("base64");
      return `<image x="${x + (160 - size) / 2}" y="${438 + (256 - size) / 2}" width="${size}" height="${size}" href="data:image/png;base64,${data}"/><text x="${x + 80}" y="742" text-anchor="middle">${size} px</text>`;
    })
    .join("");
  const preview = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="800" viewBox="0 0 1080 800">
    <rect width="1080" height="800" fill="#e8eae5"/>
    <rect width="540" height="404" fill="#101310"/>
    <image x="124" y="48" width="292" height="292" href="data:image/png;base64,${pngs.get(512).toString("base64")}"/>
    <image x="664" y="48" width="292" height="292" href="data:image/png;base64,${pngs.get(512).toString("base64")}"/>
    <g font-family="Helvetica, Arial, sans-serif" font-size="18" fill="#283128">
      <text x="270" y="368" text-anchor="middle" fill="#d7ee85">ONO</text>
      <text x="810" y="368" text-anchor="middle">ONO</text>
      ${swatches}
    </g>
  </svg>`;
  await sharp(Buffer.from(preview))
    .png()
    .toFile(path.join(output, "preview.png"));
  console.log(
    "Built ONO.icns with ten 1×/2× representations from 16 to 1024 px.",
  );
} finally {
  await rm(scratch, { recursive: true, force: true });
}
