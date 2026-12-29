import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  unlinkSync,
  rmSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import PDFDocument from "pdfkit";
import JSZip from "jszip";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { AgentAttachments } from "../src/main/agent-attachments";
import { WebsitePreview } from "../src/main/website-preview";
import { ImageGeneration } from "../src/main/image-generation";
import { AgentUsage } from "../src/main/agent-usage";
import { ContentFolders, digest } from "../src/main/content-folders";
import type { UsageEntry } from "../src/shared/agent-library";

function directory(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "ono-environment-services-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const png = () =>
  sharp({
    create: { width: 12, height: 8, channels: 4, background: "#2233ee" },
  })
    .png()
    .toBuffer();

test("attachment text and image context stays in its workspace and preserves original input", async (t) => {
  const root = directory(t),
    files = new AgentAttachments(root, (ws) => ["one", "two"].includes(ws));
  const text = Buffer.from("A locally attached note."),
    image = await png(),
    original = Buffer.from(image);
  const a = await files.add("one", "note.md", "text/markdown", text);
  const b = await files.add("one", "figure.png", "image/png", image);
  const context = files.context("one", [a.id, b.id]);
  assert.match(context.text, /note.md.*A locally attached note/s);
  assert.equal(context.images.length, 1);
  assert.equal(context.images[0].mimeType, "image/png");
  assert.equal(Object.hasOwn(context.items[0], "text"), false);
  assert.deepEqual(image, original);
  assert.equal(files.get("one", a.id).text, text.toString());
  assert.throws(() => files.get("two", a.id));
  assert.throws(
    () =>
      files.context(
        "one",
        Array.from({ length: 6 }, () => a.id),
      ),
    /five/,
  );
  assert.throws(() => files.context("one", ["../one"]));
});

test("attachments reject binary impostors, path traversal, oversized input and revoked ownership", async (t) => {
  const root = directory(t);
  let owned = true;
  const files = new AgentAttachments(root, () => owned);
  await assert.rejects(
    files.add("one", "../escape.txt", "text/plain", Buffer.from("bad")),
    /name/,
  );
  await assert.rejects(
    files.add("one", "binary.txt", "text/plain", Buffer.from([65, 0, 66])),
    /binary/,
  );
  await assert.rejects(
    files.add("one", "invalid.txt", "text/plain", Buffer.from([0xff, 0xfe])),
  );
  await assert.rejects(
    files.add(
      "one",
      "big.txt",
      "text/plain",
      Buffer.alloc(20 * 1024 * 1024 + 1),
    ),
    /20 MB/,
  );
  const input = await png();
  const pending = files.add("one", "image.png", "image/png", input);
  owned = false;
  await assert.rejects(pending, /ownership|workspace/i);
  assert.deepEqual(readdirSync(join(root, "attachments")), []);
});

test("attachment tampering and linked content are rejected without modifying the outside file", async (t) => {
  const root = directory(t),
    files = new AgentAttachments(root, () => true);
  const a = await files.add(
    "one",
    "note.txt",
    "text/plain",
    Buffer.from("Original note"),
  );
  const content = join(root, "attachments", "one", a.id, "content");
  writeFileSync(content, "Changed note");
  assert.throws(() => files.get("one", a.id), /changed|damaged/i);
  const outside = join(root, "outside.txt");
  writeFileSync(outside, "Original note");
  unlinkSync(content);
  symlinkSync(outside, content);
  assert.throws(
    () => files.get("one", a.id),
    /linked|symbolic|unavailable|storage|regular/i,
  );
  assert.equal(readFileSync(outside, "utf8"), "Original note");
});

test("attachment metadata cannot forge size accounting or redirect another workspace", async (t) => {
  const root = directory(t),
    files = new AgentAttachments(root, () => true);
  const a = await files.add(
    "one",
    "note.txt",
    "text/plain",
    Buffer.from("Original note"),
  );
  const path = join(root, "attachments", "one", a.id, "meta.json"),
    saved = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...saved, size: 0 }));
  assert.throws(
    () => files.get("one", a.id),
    /changed|damaged|metadata|invalid/i,
  );
  writeFileSync(path, JSON.stringify({ ...saved, workspaceId: "two" }));
  assert.throws(() => files.get("one", a.id), /workspace|ownership/i);
});

async function pdfFixture() {
  return new Promise<Buffer>((resolve) => {
    const doc = new PDFDocument(),
      chunks: Buffer[] = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.text("Native PDF attachment evidence.");
    doc.end();
  });
}
async function docxFixture() {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    "word/document.xml",
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word attachment evidence.</w:t></w:r></w:p></w:body></w:document>',
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

test("actual PDF and DOCX attachment imports persist readable context across service restart", async (t) => {
  const root = directory(t),
    files = new AgentAttachments(root, () => true);
  const pdf = await pdfFixture(),
    originalHash = digest(pdf);
  const a = await files.add("one", "source.pdf", "application/pdf", pdf);
  const b = await files.add(
    "one",
    "source.docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    await docxFixture(),
  );
  const restored = new AgentAttachments(root, () => true).context("one", [
    a.id,
    b.id,
  ]);
  assert.match(
    restored.text,
    /source.pdf.*Native PDF attachment evidence.*source.docx.*Word attachment evidence/s,
  );
  assert.equal(digest(pdf), originalHash);
  assert.equal(restored.images.length, 0);
});

function previewFixture(t: TestContext) {
  const root = directory(t),
    folders = new ContentFolders(
      join(root, "internal"),
      join(root, "files"),
      (ws) => ["one", "two"].includes(ws),
    );
  const grant = folders.ensure("one"),
    preview = new WebsitePreview(folders);
  t.after(() => preview.close());
  folders.mkdir("one", grant.token, "site/assets");
  folders.write(
    "one",
    grant.token,
    "site/index.html",
    Buffer.from(
      '<h1>Original site</h1><link rel="stylesheet" href="assets/style.css">',
    ),
    null,
  );
  folders.write(
    "one",
    grant.token,
    "site/assets/style.css",
    Buffer.from("body { color: blue; }"),
    null,
  );
  folders.write(
    "one",
    grant.token,
    "private.txt",
    Buffer.from("Workspace private root"),
    null,
  );
  return { root, folders, grant, preview };
}

test("static preview serves saved HTML and assets with restrictive policy and reflects saved edits", async (t) => {
  const f = previewFixture(t),
    first = await f.preview.open("one", f.grant.token, "site/index.html");
  const response = await fetch(first.url);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type")!, /text\/html/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(
    response.headers.get("content-security-policy")!,
    /sandbox allow-scripts/,
  );
  assert.match(
    response.headers.get("content-security-policy")!,
    /connect-src 'none'/,
  );
  assert.match(
    response.headers.get("content-security-policy")!,
    /form-action 'none'/,
  );
  assert.doesNotMatch(
    response.headers.get("content-security-policy")!,
    /allow-same-origin/,
  );
  assert.match(await response.text(), /Original site/);
  const css = await fetch(new URL("assets/style.css", first.url));
  assert.equal(css.status, 200);
  assert.match(await css.text(), /color: blue/);
  const read = f.folders.read("one", f.grant.token, "site/index.html");
  f.folders.write(
    "one",
    f.grant.token,
    "site/index.html",
    Buffer.from("<h1>Changed saved site</h1>"),
    read.hash,
  );
  const second = await f.preview.open("one", f.grant.token, "site/index.html");
  assert.notEqual(new URL(first.url).search, new URL(second.url).search);
  assert.match(await (await fetch(second.url)).text(), /Changed saved site/);
  assert.equal((await fetch(second.url, { method: "HEAD" })).status, 200);
});

test("preview rejects mutation, traversal and links outside the selected project without changing files", async (t) => {
  const f = previewFixture(t),
    item = await f.preview.open("one", f.grant.token, "site/index.html"),
    url = new URL(item.url);
  const before = f.folders.read("one", f.grant.token, "site/index.html").hash;
  assert.equal(
    (await fetch(item.url, { method: "POST", body: "replace page" })).status,
    404,
  );
  assert.equal(
    f.folders.read("one", f.grant.token, "site/index.html").hash,
    before,
  );
  const prefix =
    url.origin + url.pathname.slice(0, url.pathname.lastIndexOf("/") + 1);
  for (const tail of [
    "%2e%2e/private.txt",
    "%2e%2e%2fprivate.txt",
    "..%5cprivate.txt",
    "assets/missing.png",
    "secret.exe",
  ])
    assert.equal((await fetch(prefix + tail)).status, 404, tail);
  const outside = join(f.root, "outside.txt");
  writeFileSync(outside, "Outside secret");
  symlinkSync(outside, join(f.grant.path, "site", "linked.txt"));
  assert.equal((await fetch(prefix + "linked.txt")).status, 404);
  assert.equal(readFileSync(outside, "utf8"), "Outside secret");
});

test("preview access expires on source revocation or folder reconnect and never crosses workspace grants", async (t) => {
  const f = previewFixture(t),
    item = await f.preview.open("one", f.grant.token, "site/index.html");
  await assert.rejects(f.preview.open("two", f.grant.token, "site/index.html"));
  f.preview.revoke("one");
  assert.equal((await fetch(item.url)).status, 404);
  const reopened = await f.preview.open(
    "one",
    f.grant.token,
    "site/index.html",
  );
  f.folders.disconnect("one");
  assert.equal((await fetch(reopened.url)).status, 404);
  assert.match(
    readFileSync(join(f.grant.path, "site", "index.html"), "utf8"),
    /Original site/,
  );
});

const imageModels = () => ({
  data: [
    {
      id: "test/image-model",
      name: "Test image",
      architecture: {
        input_modalities: ["text"],
        output_modalities: ["image"],
      },
    },
    { id: "test/text-only", architecture: { output_modalities: ["text"] } },
  ],
});
async function imageFixture(
  t: TestContext,
  override?: (url: string, init?: RequestInit) => Promise<Response>,
) {
  const root = directory(t),
    input = await png(),
    requests: { url: string; init?: RequestInit }[] = [];
  const transport: typeof fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    if (String(url).endsWith("images/models"))
      return Response.json(imageModels());
    return override
      ? override(String(url), init)
      : Response.json({
          data: [
            { b64_json: input.toString("base64"), media_type: "image/png" },
          ],
          usage: { cost: 0.025 },
        });
  };
  const images = new ImageGeneration(
    root,
    () => "synthetic-image-key",
    transport,
  );
  await images.configure({ enabled: true, model: "test/image-model" });
  requests.length = 0;
  return { root, images, requests, input, transport };
}

test("image service selects a separate available model and normalizes real returned raster bytes", async (t) => {
  const f = await imageFixture(t);
  const result = await f.images.generate(
    "A blue square",
    new AbortController().signal,
  );
  assert.equal(result.provider, "openrouter");
  assert.equal(result.model, "test/image-model");
  assert.equal(result.cost, 0.025);
  const info = await sharp(result.png).metadata();
  assert.equal(info.format, "png");
  assert.equal(info.width, 12);
  assert.equal(f.requests[0].url, "https://openrouter.ai/api/v1/images");
  assert.equal(f.requests[0].init?.redirect, "error");
  assert.deepEqual(JSON.parse(String(f.requests[0].init?.body)), {
    model: "test/image-model",
    prompt: "A blue square",
  });
  assert.doesNotMatch(String(f.requests[0].init?.body), /synthetic-image-key/);
  assert.deepEqual(
    new ImageGeneration(f.root, () => "other", f.transport).status(),
    f.images.status(),
  );
  await assert.rejects(
    f.images.configure({ enabled: true, model: "test/text-only" }),
    /available/,
  );
  assert.equal(f.images.status().model, "test/image-model");
});

test("image generation stops before dispatch and rejects a late result after Stop", async (t) => {
  const f = await imageFixture(t),
    before = new AbortController();
  before.abort();
  await assert.rejects(
    f.images.generate("No request should be sent", before.signal),
  );
  assert.equal(f.requests.length, 0);
  let release!: () => void;
  const g = await imageFixture(t, async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return Response.json({
      data: [
        { b64_json: (await png()).toString("base64"), media_type: "image/png" },
      ],
    });
  });
  const during = new AbortController(),
    pending = g.images.generate("Stop while pending", during.signal);
  during.abort();
  release();
  await assert.rejects(pending);
  assert.equal(
    readdirSync(g.root).filter((name) => /\.png$/.test(name)).length,
    0,
  );
});

test("image service rejects mislabeled SVG and unsupported provider output", async (t) => {
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><rect width="12" height="8" fill="blue"/></svg>',
  );
  for (const data of [
    [{ b64_json: svg.toString("base64"), media_type: "image/png" }],
    [
      {
        url: "https://unknown.example.com/download.png",
        media_type: "image/png",
      },
    ],
    [{ b64_json: "not a real image", media_type: "image/png" }],
  ]) {
    const f = await imageFixture(t, async () => Response.json({ data }));
    await assert.rejects(
      f.images.generate("Generate image", new AbortController().signal),
    );
  }
});

test("image provider failures and malformed bodies never expose credential-bearing transport details", async (t) => {
  for (const response of [
    async () => {
      throw new Error("request failed with synthetic-image-key");
    },
    async () => new Response('broken json "synthetic-image-key"'),
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(
              new Error("stream failed with synthetic-image-key"),
            );
          },
        }),
      ),
  ]) {
    const f = await imageFixture(t, response);
    await assert.rejects(
      f.images.generate("Generate image", new AbortController().signal),
      (error: any) => {
        assert.doesNotMatch(error.message, /synthetic-image-key/);
        return true;
      },
    );
  }
});

test("image model discovery omits malformed rows and missing cost stays unavailable", async (t) => {
  const root = directory(t);
  const images = new ImageGeneration(
    root,
    () => "synthetic",
    async () => Response.json({ data: [null, {}, ...imageModels().data] }),
  );
  assert.deepEqual(
    (await images.models()).map((m: { id: string }) => m.id),
    ["test/image-model"],
  );
  const f = await imageFixture(t, async () =>
    Response.json({
      data: [
        { b64_json: (await png()).toString("base64"), media_type: "image/png" },
      ],
    }),
  );
  assert.equal(
    (await f.images.generate("Generate image", new AbortController().signal))
      .cost,
    null,
  );
});

function usageMessage(timestamp = 1_783_500_000_000): AssistantMessage {
  return {
    role: "assistant",
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-sonnet-5",
    timestamp,
    stopReason: "stop",
    content: [{ type: "text", text: "Completed." }],
    usage: {
      input: 10,
      output: 5,
      cacheRead: 3,
      cacheWrite: 2,
      totalTokens: 20,
      cost: {
        input: 0.01,
        output: 0.02,
        cacheRead: 0.003,
        cacheWrite: 0.002,
        total: 0.035,
      },
    },
  };
}
const usageEntry = (): UsageEntry => ({
  workspaceId: "one",
  threadId: "thread",
  provider: "openrouter",
  inputTokens: 5,
  outputTokens: 2,
  cost: null,
  at: "2026-09-09T12:00:00Z",
});

test("usage deduplicates restored provider messages while counting distinct later requests and unpriced tools", (t) => {
  const root = directory(t),
    usage = new AgentUsage(root),
    message = usageMessage();
  usage.message("one", "thread", message);
  usage.message("one", "thread", structuredClone(message));
  usage.record("unpriced-tool", usageEntry());
  const restarted = new AgentUsage(root);
  restarted.message("one", "thread", message);
  assert.equal(restarted.entries().length, 2);
  assert.deepEqual(restarted.totals("thread"), {
    inputTokens: 20,
    outputTokens: 7,
    estimatedCost: 0.035,
    unpriced: 1,
  });
  restarted.message("one", "thread", usageMessage(message.timestamp + 1));
  assert.equal(restarted.entries().length, 3);
  assert.deepEqual(restarted.totals("other-thread"), {
    inputTokens: 0,
    outputTokens: 0,
    estimatedCost: 0,
    unpriced: 0,
  });
});

test("usage entries are immutable snapshots and caller mutation cannot corrupt durable totals", (t) => {
  const root = directory(t),
    usage = new AgentUsage(root),
    entry = usageEntry();
  usage.record("event", entry);
  entry.inputTokens = 900;
  assert.equal(usage.totals("thread").inputTokens, 5);
  usage.entries()[0].outputTokens = 700;
  assert.equal(usage.totals("thread").outputTokens, 2);
  assert.deepEqual(
    new AgentUsage(root).totals("thread"),
    usage.totals("thread"),
  );
});

test("invalid usage input and malformed saved records cannot poison totals or overwrite original evidence", (t) => {
  const root = directory(t),
    usage = new AgentUsage(root);
  assert.throws(() =>
    usage.record("negative", { ...usageEntry(), inputTokens: -1 }),
  );
  assert.throws(() =>
    usage.record("nonfinite", { ...usageEntry(), cost: Number.NaN }),
  );
  const file = join(root, "agent-usage.json"),
    broken = '{"version":1,"events":[]}';
  writeFileSync(file, broken);
  assert.throws(() => new AgentUsage(root), /recovery|invalid/i);
  assert.equal(readFileSync(file, "utf8"), broken);
});
