import { access, copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { artwork, centeredMark, geometry, mark } from "./brand-mark.mjs";

// The approved Shared Frame silhouette is the ONO wordmark.
const root = fileURLToPath(new URL("../", import.meta.url));
const brand = path.join(root, "assets/brand");
const svg = (width, height, title, content) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><title>${title}</title>${content}</svg>\n`;
// Keep existing asset entrypoints usable without recreating the retired
// compound-name lockup. ONO's symbol already spells the whole product name.
const lockup = mark;
const wordmark = mark.replaceAll("#D7EE85", "#F0F2E9");
const makeFavicon = (background, foreground, size = 32, touch = false) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 32 32"><title>ONO</title><rect width="32" height="32" rx="${touch ? 0 : 6}" fill="${background}"/><g transform="${centeredMark(16, 16, touch ? 26 : 28)}">${artwork.replaceAll("#D7EE85", foreground)}</g></svg>\n`;

// Each ICO entry embeds a separate PNG. First-image readers get the largest.
function faviconIco(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  for (const [index, png] of images.entries()) {
    const entry = 6 + 16 * index;
    header[entry] = header[entry + 1] = png.readUInt32BE(16);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  }
  return Buffer.concat([header, ...images]);
}
const favicon = makeFavicon("#101310", "#D7EE85");
const menu = mark.replaceAll("#D7EE85", "#A6AAAD");
for (const [name, content] of Object.entries({
  "lockup.svg": lockup,
  "wordmark.svg": wordmark,
  "favicon.svg": favicon,
  "menu-mark.svg": menu,
})) {
  await writeFile(path.join(brand, name), content);
}

// Website copies are prepared here; the standalone Astro build needs no Sharp.
const website = path.join(root, "website/public/brand");
if (
  await access(path.dirname(website)).then(
    () => true,
    () => false,
  )
) {
  await mkdir(website, { recursive: true });
  // Keep the site's ink-on-paper treatment when rebuilding app artwork.
  const webFavicon = makeFavicon("#f7f5f2", "#1e1919", 512);
  await writeFile(
    path.join(website, "mark.svg"),
    mark.replaceAll("#D7EE85", "#1e1919"),
  );
  await writeFile(path.join(website, "favicon.svg"), webFavicon);
  const ico = [];
  for (const size of [512, 192, 64, 48, 32, 16]) {
    const png = await sharp(Buffer.from(webFavicon))
      .resize(size)
      .png()
      .toBuffer();
    if (size <= 64) ico.push(png);
    if (size !== 48)
      await writeFile(path.join(website, `favicon-${size}.png`), png);
  }
  await writeFile(path.join(website, "../favicon.ico"), faviconIco(ico));
  // iOS supplies its own rounded mask. Avoid black corners from alpha.
  const touch = makeFavicon("#f7f5f2", "#1e1919", 180, true);
  const apple = await sharp(Buffer.from(touch)).removeAlpha().png().toBuffer();
  await writeFile(path.join(website, "../apple-touch-icon.png"), apple);
  await writeFile(path.join(website, "favicon-180.png"), apple);
  const appIcon = path.join(root, "assets/app-icon/ONO.png");
  await copyFile(appIcon, path.join(website, "app-icon.png"));
  await copyFile(
    path.join(brand, "syne-OFL.txt"),
    path.join(website, "syne-OFL.txt"),
  );
}

const image = (source, x, y, width, height) =>
  `<image x="${x}" y="${y}" width="${width}" height="${height}" href="data:image/svg+xml;base64,${Buffer.from(source).toString("base64")}"/>`;
const previewMark = (source, x, centerY, width) => {
  const height = (width * geometry.markHeight) / geometry.markWidth;
  return image(source, x, centerY - height / 2, width, height);
};
const text = (x, y, value, size = 18) =>
  `<text x="${x}" y="${y}" font-family="Arial, sans-serif" font-size="${size}" fill="#A6AEA0">${value}</text>`;
let examples = "";
for (const [index, size] of [16, 32, 64].entries()) {
  for (const [row, bg] of ["#202420", "#F0F2E9"].entries()) {
    const x = 640 + index * 126,
      y = 366 + row * 108;
    examples +=
      `<rect x="${x}" y="${y}" width="104" height="88" rx="10" fill="${bg}"/>` +
      image(favicon, x + (104 - size) / 2, y + (88 - size) / 2, size, size);
  }
  examples += text(640 + index * 126, 598, `${size} px`);
}
const preview = svg(
  1080,
  700,
  "ONO production assets",
  `<rect width="1080" height="700" fill="#101310"/>${text(48, 48, "ONO / Shared Frame • Orbitron 630", 24)}${previewMark(lockup, 48, 144, 360)}<path d="M48 236H1032" stroke="#384131"/>${text(48, 288, "APP MENU / Neutral control color")}${text(640, 288, "FAVICON / Actual pixel sizes")}${previewMark(menu, 48, 382, 336)}<rect x="48" y="484" width="520" height="64" rx="10" fill="#202420"/><rect x="64" y="500" width="32" height="32" rx="7" fill="#303530"/>${previewMark(menu, 67, 516, 26)}${text(118, 521, "Project", 14)}${examples}${text(48, 644, "Lime for the app icon. Neutral gray for the menu. Ink on paper for website favicons.", 19)}`,
);
await writeFile(path.join(brand, "preview.svg"), preview);
await sharp(Buffer.from(preview)).png().toFile(path.join(brand, "preview.png"));
console.log("Shared Frame derivatives generated from the vector master.");
