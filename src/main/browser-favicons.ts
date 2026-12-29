import type { WebContents } from "electron";
import sharp from "sharp";
import { faviconURLs } from "../shared/favicons";

// Modern ICO files often contain PNG representations. Keep decoding bounded;
// unsupported formats still use the renderer's ordinary image candidates.
function pngRepresentation(bytes: Buffer) {
  if (bytes.length < 6 || bytes.readUInt32LE(0) !== 65536) return bytes;
  const count = bytes.readUInt16LE(4);
  for (let i = 0; i < Math.min(count, 256); i++) {
    const at = 6 + i * 16;
    if (at + 16 > bytes.length) break;
    const size = bytes.readUInt32LE(at + 8),
      offset = bytes.readUInt32LE(at + 12);
    if (
      offset >= at + 16 &&
      size >= 8 &&
      offset + size <= bytes.length &&
      bytes.subarray(offset, offset + 8).toString("hex") === "89504e470d0a1a0a"
    )
      return bytes.subarray(offset, offset + size);
  }
  return bytes;
}

/** Use the guest cookie jar, never export its credentials to the shell. */
export async function browserFavicon(
  guest: WebContents,
  values: unknown,
  alive: () => boolean,
) {
  for (const url of faviconURLs(values)) {
    if (!alive()) return;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 3000);
    try {
      const response = await guest.session.fetch(url, {
        signal: abort.signal,
        credentials: "include",
        redirect: "error",
      });
      if (
        !response.ok ||
        !response.body ||
        Number(response.headers.get("content-length")) > 262144
      ) {
        await response.body?.cancel();
        continue;
      }
      const reader = response.body.getReader(),
        chunks: Uint8Array[] = [];
      let length = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.length;
          if (length > 262144 || !alive()) {
            await reader.cancel();
            break;
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      if (!alive()) return;
      if (length > 262144) continue;
      const bytes = pngRepresentation(Buffer.concat(chunks));
      const signature = bytes.subarray(0, 12);
      const raster =
        signature.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ||
        signature.subarray(0, 2).toString("hex") === "ffd8" ||
        signature.subarray(0, 3).toString() === "GIF" ||
        (signature.subarray(0, 4).toString() === "RIFF" &&
          signature.subarray(8, 12).toString() === "WEBP");
      if (!raster) continue;
      const png = await sharp(bytes, {
        limitInputPixels: 1048576,
        failOn: "error",
      })
        .resize(32, 32, { fit: "fill" })
        .png()
        .toBuffer();
      if (!alive()) return;
      let data = "data:image/png;base64," + png.toString("base64");
      if (data.length > 4096)
        data =
          "data:image/png;base64," +
          (await sharp(png).resize(16, 16).png().toBuffer()).toString("base64");
      if (data.length <= 4096) return data;
    } catch {
      /* Try the next icon; page loading never depends on this. */
    } finally {
      clearTimeout(timer);
    }
  }
}
