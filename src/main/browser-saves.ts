import sharp from "sharp";
import type {
  ClientRequest,
  ClientRequestConstructorOptions,
  ContextMenuParams,
  WebContents,
} from "electron";
import type { ContentFolders } from "./content-folders";

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_PIXELS = 40_000_000;
const TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;

type SaveSource = {
  guest: WebContents;
  folders: ContentFolders;
  workspaceId: string;
  alive: () => void;
  request?: (options: ClientRequestConstructorOptions) => ClientRequest;
};

function bounded(bytes: Buffer) {
  if (!bytes.length || bytes.length > MAX_BYTES)
    throw new Error("Choose an image smaller than 20 MiB.");
  return bytes;
}

function filenameStem(value: string, fallback: string) {
  const characters = Array.from(
    value
      .normalize("NFKC")
      .replace(/\.[a-z0-9]{1,10}$/i, "")
      .replace(/[\x00-\x1f\x7f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, "-")
      .replace(/\s+/g, " ")
      .replace(/^[.\s-]+|[.\s-]+$/g, "")
      .trim(),
  ).slice(0, 120);
  while (Buffer.byteLength(characters.join("")) > 120) characters.pop();
  return characters.join("") || fallback;
}

function imageName(params: ContextMenuParams) {
  let name = params.altText || params.titleText;
  try {
    const url = new URL(params.srcURL);
    if (["http:", "https:"].includes(url.protocol))
      name = decodeURIComponent(url.pathname.split("/").at(-1) || "") || name;
  } catch {}
  return filenameStem(name, "Image");
}

function httpURL(value: string) {
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("This image address cannot be saved.");
  return url;
}

async function fetchImage(source: SaveSource, params: ContextMenuParams) {
  const { guest, alive } = source;
  let url = httpURL(params.srcURL);
  const policy = params.referrerPolicy?.policy;
  const referrerPolicy =
    policy && policy !== "default" ? policy : "strict-origin-when-cross-origin";
  let referrer: string | undefined;
  try {
    const referringURL = httpURL(
      params.referrerPolicy?.url || params.frameURL || params.pageURL,
    );
    referringURL.hash = "";
    const sameOrigin = referringURL.origin === url.origin;
    const downgrade =
      referringURL.protocol === "https:" && url.protocol !== "https:";
    if (
      referrerPolicy !== "no-referrer" &&
      !(referrerPolicy === "same-origin" && !sameOrigin) &&
      !(
        downgrade &&
        [
          "no-referrer-when-downgrade",
          "strict-origin",
          "strict-origin-when-cross-origin",
        ].includes(referrerPolicy)
      )
    )
      referrer =
        ["origin", "strict-origin"].includes(referrerPolicy) ||
        (!sameOrigin &&
          [
            "strict-origin-when-cross-origin",
            "origin-when-cross-origin",
          ].includes(referrerPolicy))
          ? referringURL.origin + "/"
          : referringURL.href;
  } catch {}
  const createRequest =
    source.request ?? (await import("electron")).net.request;
  alive();
  return new Promise<Buffer>((resolve, reject) => {
    // Electron session.fetch rejects manual redirects before exposing the response.
    // net.request provides synchronous redirect approval while retaining this guest's cookies.
    const request = createRequest({
      url: url.href,
      session: guest.session,
      useSessionCookies: true,
      credentials: "include",
      redirect: "manual",
      referrerPolicy,
      headers: referrer ? { Referer: referrer } : undefined,
      bypassCustomProtocolHandlers: true,
    });
    let done = false;
    let redirects = 0;
    let length = 0;
    const parts: Buffer[] = [];
    const timeout = setTimeout(
      () => fail(new Error("Image request timed out.")),
      TIMEOUT_MS,
    );
    function fail(error: unknown) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      request.abort();
      reject(error);
    }
    request.on("error", () =>
      fail(new Error("This image could not be downloaded.")),
    );
    request.on("abort", () => fail(new Error("Image request was cancelled.")));
    // ClientRequest may close its sending side before redirects/response arrive.
    // Only response completion, explicit errors/abort, or the timeout finish a save.
    request.on("login", (_authInfo, callback) => callback());
    request.on("redirect", (_status, _method, location) => {
      if (done) return;
      try {
        alive();
        if (++redirects > MAX_REDIRECTS)
          throw new Error("This image redirects too many times.");
        const next = httpURL(new URL(location, url).href);
        if (url.protocol === "https:" && next.protocol !== "https:")
          throw new Error("This image redirects to an insecure address.");
        url = next;
        request.followRedirect();
      } catch (error) {
        fail(error);
      }
    });
    request.on("response", (response) => {
      response.on("error", () =>
        fail(new Error("This image could not be downloaded.")),
      );
      response.on("aborted", () =>
        fail(new Error("Image request was cancelled.")),
      );
      if (done) return;
      try {
        alive();
        if (response.statusCode < 200 || response.statusCode >= 300)
          throw new Error(`Image request failed (${response.statusCode}).`);
        if (Number(response.headers["content-length"]) > MAX_BYTES)
          throw new Error("Choose an image smaller than 20 MiB.");
      } catch (error) {
        fail(error);
        return;
      }
      // Electron requires the end listener to be attached before data.
      response.on("end", () => {
        if (done) return;
        try {
          alive();
          const bytes = bounded(Buffer.concat(parts, length));
          done = true;
          clearTimeout(timeout);
          resolve(bytes);
        } catch (error) {
          fail(error);
        }
      });
      response.on("data", (chunk) => {
        if (done) return;
        try {
          alive();
          length += chunk.length;
          if (length > MAX_BYTES)
            throw new Error("Choose an image smaller than 20 MiB.");
          parts.push(Buffer.from(chunk));
        } catch (error) {
          fail(error);
        }
      });
    });
    try {
      request.end();
    } catch {
      fail(new Error("This image could not be downloaded."));
    }
  });
}

function dataImage(src: string) {
  const comma = src.indexOf(",");
  if (comma < 0 || !/^data:image\/[a-z0-9.+-]+(?:;|,)/i.test(src))
    throw new Error("This image address cannot be saved.");
  const metadata = src.slice(0, comma);
  const payload = src.slice(comma + 1);
  if (/;base64$/i.test(metadata)) {
    if (payload.length > Math.ceil(MAX_BYTES / 3) * 4)
      throw new Error("Choose an image smaller than 20 MiB.");
    return bounded(Buffer.from(payload, "base64"));
  }
  if (payload.length > MAX_BYTES * 3)
    throw new Error("Choose an image smaller than 20 MiB.");
  const bytes = Buffer.alloc(Math.min(payload.length, MAX_BYTES));
  let length = 0;
  for (let i = 0; i < payload.length; i++) {
    if (length === MAX_BYTES)
      throw new Error("Choose an image smaller than 20 MiB.");
    if (payload[i] === "%") {
      const hex = payload.slice(i + 1, i + 3);
      if (!/^[\da-f]{2}$/i.test(hex))
        throw new Error("This image address is invalid.");
      bytes[length++] = parseInt(hex, 16);
      i += 2;
    } else {
      const code = payload.charCodeAt(i);
      if (code > 127) throw new Error("This image address is invalid.");
      bytes[length++] = code;
    }
  }
  return bounded(bytes.subarray(0, length));
}

async function blobImage(guest: WebContents, params: ContextMenuParams) {
  const frame = params.frame;
  if (
    !frame ||
    frame.isDestroyed() ||
    frame.detached ||
    !guest.mainFrame.framesInSubtree.includes(frame)
  )
    throw new Error("The image's page is no longer available.");
  // Blob URLs belong to their originating frame, including cross-origin iframes.
  // Return only bounded image bytes; no clipboard or browser download is used.
  const script = `(async () => {
    const response = await fetch(${JSON.stringify(params.srcURL)}, {signal: AbortSignal.timeout(${TIMEOUT_MS})});
    if (!response.ok || !response.body) throw new Error('This image is unavailable.');
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.length;
        if (size > ${MAX_BYTES}) throw new Error('Choose an image smaller than 20 MiB.');
        for (let i = 0; i < value.length; i += 8192)
          chunks.push(String.fromCharCode(...value.subarray(i, i + 8192)));
      }
      return btoa(chunks.join(''));
    } finally { await reader.cancel(); }
  })()`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const encoded = await Promise.race([
      frame.executeJavaScript(script),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Image request timed out.")),
          TIMEOUT_MS,
        );
      }),
    ]);
    if (
      typeof encoded !== "string" ||
      encoded.length > Math.ceil(MAX_BYTES / 3) * 4
    )
      throw new Error("This image exceeds the 20 MiB limit.");
    return bounded(Buffer.from(encoded, "base64"));
  } finally {
    clearTimeout(timer);
  }
}

async function validatedImage(bytes: Buffer) {
  try {
    const image = sharp(bounded(bytes), {
      limitInputPixels: MAX_PIXELS,
      failOn: "warning",
    });
    const metadata = await image.metadata();
    // Save SVG artwork as passive PNG pixels; never write active vector content.
    if (metadata.format === "svg")
      return { bytes: bounded(await image.png().toBuffer()), extension: "png" };
    const extensions: Record<string, string> = {
      jpeg: "jpg",
      png: "png",
      webp: "webp",
      gif: "gif",
      heif: "avif",
    };
    const extension = extensions[metadata.format ?? ""];
    if (
      !extension ||
      (metadata.format === "heif" && metadata.compression !== "av1")
    )
      throw new Error("Unsupported image format");
    await image.resize(1, 1).raw().toBuffer();
    return { bytes, extension };
  } catch {
    throw new Error(
      "This is not a supported image. Choose a valid PNG, JPG, WebP, GIF, AVIF or SVG image up to 40 megapixels.",
    );
  }
}

function save(
  source: SaveSource,
  token: string,
  name: string,
  extension: string,
  bytes: Buffer,
) {
  source.alive();
  source.folders.grant(source.workspaceId, token);
  const existing = new Set(
    source.folders
      .list(source.workspaceId, token)
      .map((entry) => entry.name.toLowerCase()),
  );
  let path = `${name}.${extension}`;
  for (let index = 2; existing.has(path.toLowerCase()); index++)
    path = `${name} (${index}).${extension}`;
  source.folders.write(
    source.workspaceId,
    token,
    path,
    bytes,
    null,
    source.alive,
  );
  return { path };
}

export async function saveBrowserImage(
  source: SaveSource & { params: ContextMenuParams },
): Promise<{ path: string }> {
  const { guest, params, folders, workspaceId, alive } = source;
  alive();
  if (params.mediaType !== "image" || !params.hasImageContents)
    throw new Error("Select an image with loaded contents.");
  const grant = folders.ensure(workspaceId);
  folders.grant(workspaceId, grant.token);
  const name = imageName(params);
  const protocol = new URL(params.srcURL).protocol;
  const bytes =
    protocol === "data:"
      ? dataImage(params.srcURL)
      : protocol === "blob:"
        ? await blobImage(guest, params)
        : await fetchImage(source, params);
  alive();
  const image = await validatedImage(bytes);
  return save(source, grant.token, name, image.extension, image.bytes);
}

export async function saveBrowserScreenshot(
  source: SaveSource,
): Promise<{ path: string }> {
  const { guest, folders, workspaceId, alive } = source;
  alive();
  const grant = folders.ensure(workspaceId);
  folders.grant(workspaceId, grant.token);
  const name = `${filenameStem(guest.getTitle(), "Page")}-screenshot`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let bytes: Buffer;
  try {
    const capture = await Promise.race([
      guest.capturePage(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Screenshot capture timed out.")),
          TIMEOUT_MS,
        );
      }),
    ]);
    bytes = bounded(capture.toPNG());
  } finally {
    clearTimeout(timer);
  }
  alive();
  await validatedImage(bytes);
  return save(source, grant.token, name, "png", bytes);
}
