import { before, test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import type {
  ClientRequest,
  ClientRequestConstructorOptions,
  ContextMenuParams,
  WebContents,
} from "electron";
import sharp from "sharp";
import { ContentFolders } from "../src/main/content-folders";
import {
  saveBrowserImage,
  saveBrowserScreenshot,
} from "../src/main/browser-saves";

let png: Buffer;
before(async () => {
  png = await sharp({
    create: { width: 9, height: 7, channels: 3, background: "#305070" },
  })
    .png()
    .toBuffer();
});
function setup(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), "ono-browser-save-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const existing = new Set(["hq", "other"]);
  const folders = new ContentFolders(
    join(dir, "internal"),
    join(dir, "content"),
    (id) => existing.has(id),
  );
  const grant = folders.ensure("hq");
  const requests: { url: string; options: RequestInit }[] = [];
  const guest = {
    getTitle: () => "Useful page",
    capturePage: async () => ({ toPNG: () => png }),
    session: {
      fetch: async (url: string, options: RequestInit) => {
        requests.push({ url, options });
        return new Response(new Uint8Array(png), {
          headers: { "content-type": "image/png" },
        });
      },
    },
  } as unknown as WebContents;
  const params = {
    srcURL: "https://images.example/picture.jpg?token=private",
    frameURL: "https://example.com/article",
    pageURL: "https://example.com/article",
    mediaType: "image",
    hasImageContents: true,
    altText: "Picture",
    titleText: "",
    referrerPolicy: {
      policy: "strict-origin-when-cross-origin",
      url: "https://example.com/article",
    },
  } as ContextMenuParams;
  const transport = {
    aborts: 0,
    options: [] as ClientRequestConstructorOptions[],
  };
  const request = (options: ClientRequestConstructorOptions) => {
    transport.options.push(options);
    const events = new EventEmitter();
    let aborted = false;
    let following = false;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    Object.assign(events, {
      abort() {
        if (aborted) return;
        aborted = true;
        transport.aborts++;
        void reader?.cancel();
        events.emit("abort");
      },
      followRedirect() {
        following = true;
      },
      end() {
        // Electron 44 closes the sending side before redirects and the response.
        events.emit("finish");
        events.emit("close");
        void (async () => {
          let url = options.url!;
          while (!aborted) {
            const response = await guest.session.fetch(url, {
              credentials: options.credentials,
              redirect: options.redirect,
              referrer: options.headers?.Referer as string | undefined,
              referrerPolicy: options.referrerPolicy,
            });
            if (aborted) {
              await response.body?.cancel();
              return;
            }
            if ([301, 302, 303, 307, 308].includes(response.status)) {
              following = false;
              events.emit(
                "redirect",
                response.status,
                "GET",
                response.headers.get("location"),
              );
              await response.body?.cancel();
              if (aborted) return;
              assert.equal(
                following,
                true,
                "Redirect must be approved synchronously",
              );
              url = new URL(response.headers.get("location")!, url).href;
              continue;
            }
            const incoming = Object.assign(new EventEmitter(), {
              statusCode: response.status,
              headers: Object.fromEntries(response.headers),
            });
            events.emit("response", incoming);
            if (aborted) {
              await response.body?.cancel();
              return;
            }
            reader = response.body?.getReader();
            while (reader && !aborted) {
              const { done, value } = await reader.read();
              if (done) break;
              incoming.emit("data", Buffer.from(value));
            }
            if (!aborted) {
              incoming.emit("end");
              events.emit("close");
            }
            return;
          }
        })().catch((error) => events.emit("error", error));
      },
    });
    return events as unknown as ClientRequest;
  };
  const source = {
    guest,
    params,
    folders,
    workspaceId: "hq",
    alive: () => {},
    request,
  };
  return {
    dir,
    existing,
    folders,
    grant,
    guest,
    params,
    source,
    requests,
    transport,
  };
}

test("image saves preserve actual raster format, use the guest session, and never overwrite an existing file", async (t) => {
  const { source, folders, grant, requests, transport } = setup(t);
  const original = Buffer.from("user content");
  writeFileSync(join(grant.path, "picture.png"), original);
  const first = await saveBrowserImage(source);
  assert.equal(first.path, "picture (2).png");
  assert.deepEqual(folders.read("hq", grant.token, first.path).bytes, png);
  const second = await saveBrowserImage(source);
  assert.notEqual(second.path, first.path);
  assert.deepEqual(readFileSync(join(grant.path, "picture.png")), original);
  assert.equal(requests[0].options.credentials, "include");
  assert.equal(requests[0].options.redirect, "manual");
  assert.equal(requests[0].options.referrer, "https://example.com/");
  assert.equal(
    requests[0].options.referrerPolicy,
    "strict-origin-when-cross-origin",
  );
  assert.equal(transport.options[0].session, source.guest.session);
  assert.equal(transport.options[0].useSessionCookies, true);
  assert.equal(folders.list("hq", grant.token).length, 3);
});

test("data images and screenshots use bounded descriptive filenames without path traversal", async (t) => {
  const { source, guest, params, folders, grant, requests } = setup(t);
  params.srcURL = `data:image/png;base64,${png.toString("base64")}`;
  params.altText = "../../outside\\secret.html";
  const image = await saveBrowserImage(source);
  assert.ok(!image.path.includes("/") && !image.path.includes("\\"));
  assert.ok(!image.path.startsWith("."));
  assert.equal(requests.length, 0);
  params.srcURL = `data:image/png,${Array.from(png)
    .map((b) => `%${b.toString(16).padStart(2, "0")}`)
    .join("")}`;
  assert.deepEqual(
    folders.read("hq", grant.token, (await saveBrowserImage(source)).path)
      .bytes,
    png,
  );
  guest.getTitle = () => "🖼️".repeat(200);
  const screenshot = await saveBrowserScreenshot(source);
  assert.match(screenshot.path, /-screenshot\.png$/);
  assert.ok(Buffer.byteLength(screenshot.path) < 255);
  const saved = folders.read("hq", grant.token, screenshot.path).bytes;
  assert.deepEqual(saved, png);
  const metadata = await sharp(saved).metadata();
  assert.deepEqual([metadata.width, metadata.height], [9, 7]);
});

test("HTML, dimensionless vectors, invalid raster bytes, and oversized responses do not create files", async (t) => {
  const { source, guest, grant } = setup(t);
  for (const bytes of [
    Buffer.from("<html><script>alert(1)</script></html>"),
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    ),
    png.subarray(0, 24),
  ]) {
    guest.session.fetch = async () =>
      new Response(new Uint8Array(bytes), {
        headers: { "content-type": "image/png" },
      });
    await assert.rejects(saveBrowserImage(source), /not a supported image/);
  }
  guest.session.fetch = async () =>
    new Response(new Uint8Array(png), {
      headers: { "content-length": String(21 * 1024 * 1024) },
    });
  await assert.rejects(saveBrowserImage(source), /20 MiB/);
  guest.session.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(20 * 1024 * 1024));
          controller.enqueue(new Uint8Array(1));
          controller.close();
        },
      }),
    );
  await assert.rejects(saveBrowserImage(source), /20 MiB/);
  assert.deepEqual(readdirSync(grant.path), []);
});

test("redirects stay bounded and cannot turn image downloads into local or insecure fetches", async (t) => {
  const { source, guest, grant } = setup(t);
  for (const location of [
    "file:///etc/passwd",
    "data:image/png;base64,AA==",
    "http://images.example/photo.png",
  ]) {
    guest.session.fetch = async () =>
      new Response(null, { status: 302, headers: { location } });
    await assert.rejects(
      saveBrowserImage(source),
      /cannot be saved|insecure address/,
    );
  }
  let calls = 0;
  guest.session.fetch = async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: "/loop" } });
  };
  await assert.rejects(saveBrowserImage(source), /redirects too many/);
  assert.equal(calls, 6);
  assert.deepEqual(readdirSync(grant.path), []);
});

test("folder disconnect or reassignment during acquisition cannot save through a stale grant", async (t) => {
  const { source, guest, folders, grant, dir } = setup(t);
  guest.session.fetch = async () => {
    folders.disconnect("hq");
    return new Response(new Uint8Array(png));
  };
  await assert.rejects(saveBrowserImage(source), /Folder access changed/);
  assert.deepEqual(readdirSync(grant.path), []);
  await assert.rejects(saveBrowserImage(source), /disconnected/);
  folders.attach("hq", grant.path);
  const replacement = join(dir, "replacement");
  mkdirSync(replacement);
  guest.session.fetch = async () => {
    folders.attach("hq", replacement);
    return new Response(new Uint8Array(png));
  };
  await assert.rejects(saveBrowserImage(source), /Folder access changed/);
  assert.deepEqual(readdirSync(grant.path), []);
  assert.deepEqual(readdirSync(replacement), []);
});

test("changed sources and deleted workspaces cannot commit images or screenshots", async (t) => {
  const { source, guest, existing, grant } = setup(t);
  let current = true;
  source.alive = () => {
    if (!current) throw new Error("Source changed");
  };
  guest.session.fetch = async () => {
    current = false;
    return new Response(new Uint8Array(png));
  };
  await assert.rejects(saveBrowserImage(source), /Source changed/);
  current = true;
  guest.capturePage = async () => {
    current = false;
    return { toPNG: () => png } as Electron.NativeImage;
  };
  await assert.rejects(saveBrowserScreenshot(source), /Source changed/);
  current = true;
  guest.session.fetch = async () => {
    existing.delete("hq");
    return new Response(new Uint8Array(png));
  };
  await assert.rejects(saveBrowserImage(source), /Unknown project/);
  assert.deepEqual(readdirSync(grant.path), []);
});

test("blob images are read only from their originating live frame", async (t) => {
  const { source, guest, params, folders, grant } = setup(t);
  let script = "";
  const frame = {
    isDestroyed: () => false,
    detached: false,
    executeJavaScript: async (code: string) => {
      script = code;
      return png.toString("base64");
    },
  } as Electron.WebFrameMain;
  Object.defineProperty(guest, "mainFrame", {
    value: { framesInSubtree: [frame] },
  });
  params.frame = frame;
  params.srcURL = "blob:https://example.com/image";
  const saved = await saveBrowserImage(source);
  assert.ok(script.includes(JSON.stringify(params.srcURL)));
  assert.deepEqual(folders.read("hq", grant.token, saved.path).bytes, png);
  params.frame = { ...frame } as Electron.WebFrameMain;
  await assert.rejects(saveBrowserImage(source), /no longer available/);
});

test("SVG artwork is saved as PNG pixels at its original dimensions", async (t) => {
  const { source, guest, params, folders, grant } = setup(t);
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="31" height="19"><script>alert("not executed")</script><rect width="31" height="19" fill="#305070"/></svg>';
  params.srcURL = "https://images.example/logo.svg";
  guest.session.fetch = async () =>
    new Response(svg, { headers: { "content-type": "image/svg+xml" } });
  const result = await saveBrowserImage(source);
  assert.equal(result.path, "logo.png");
  const bytes = folders.read("hq", grant.token, result.path).bytes;
  const metadata = await sharp(bytes).metadata();
  assert.equal(metadata.format, "png");
  assert.deepEqual([metadata.width, metadata.height], [31, 19]);
  assert.equal(bytes.includes(Buffer.from("<script>")), false);
});

test("permitted redirects finish after request close, while referrer headers respect cross-origin policy", async (t) => {
  const { source, guest, params, transport } = setup(t);
  const visited: string[] = [];
  guest.session.fetch = async (url) => {
    visited.push(String(url));
    return String(url).endsWith("/final.png")
      ? new Response(new Uint8Array(png))
      : new Response(null, {
          status: 302,
          headers: { location: "/final.png" },
        });
  };
  await saveBrowserImage(source);
  assert.deepEqual(visited, [
    params.srcURL,
    "https://images.example/final.png",
  ]);
  for (const [policy, expected] of [
    ["origin-when-cross-origin", "https://example.com/"],
    ["no-referrer", undefined],
    ["same-origin", undefined],
    ["unsafe-url", "https://example.com/article?source=private"],
  ] as const) {
    params.referrerPolicy = {
      // Electron's Referrer typing omits this valid policy emitted by Chromium.
      policy: policy as ContextMenuParams["referrerPolicy"]["policy"],
      url: "https://example.com/article?source=private#section",
    };
    await saveBrowserImage(source);
    assert.equal(transport.options.at(-1)?.headers?.Referer, expected);
  }
});

test("failed status and invalidated sources abort the response instead of leaving a download running", async (t) => {
  const { source, guest, transport, grant } = setup(t);
  guest.session.fetch = async () =>
    new Response(new Uint8Array(png), { status: 403 });
  await assert.rejects(saveBrowserImage(source), /403/);
  assert.equal(transport.aborts, 1);
  let valid = true;
  source.alive = () => {
    if (!valid) throw new Error("Source changed");
  };
  guest.session.fetch = async () => {
    valid = false;
    return new Response(new Uint8Array(png));
  };
  await assert.rejects(saveBrowserImage(source), /Source changed/);
  assert.equal(transport.aborts, 2);
  assert.deepEqual(readdirSync(grant.path), []);
});

test("hanging image requests and screenshot captures time out without writing files", async (t) => {
  const { source, guest, transport, grant } = setup(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  guest.capturePage = () => new Promise(() => {});
  const screenshot = assert.rejects(
    saveBrowserScreenshot(source),
    /Screenshot capture timed out/,
  );
  t.mock.timers.tick(20_001);
  await screenshot;
  guest.session.fetch = () => new Promise(() => {});
  const image = assert.rejects(
    saveBrowserImage(source),
    /Image request timed out/,
  );
  t.mock.timers.tick(20_001);
  await image;
  assert.equal(transport.aborts, 1);
  assert.deepEqual(readdirSync(grant.path), []);
});
