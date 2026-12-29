import {
  type ConversationCodec,
  legacyRecords,
  overhead,
} from "./conversation-storage";
import { extractDocumentText } from "./document-text";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  lstatSync,
  existsSync,
  openSync,
  fstatSync,
  closeSync,
  constants,
} from "node:fs";
import { join, basename, extname } from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { validId, digest } from "./content-folders";
import type { ImageContent } from "@earendil-works/pi-ai";

export type Attachment = {
  id: string;
  workspaceId: string;
  name: string;
  mime: string;
  size: number;
  hash: string;
  preview?: string;
  text?: string;
};
const textExtensions = new Set(
  "txt md markdown csv tsv json jsonl yaml yml xml html htm css js jsx ts tsx py rb rs go java c cpp h sh sql toml ini log svg".split(
    " ",
  ),
);
export class AgentAttachments {
  constructor(
    private root: string,
    private owns: (ws: string) => boolean,
    private records: ConversationCodec = legacyRecords,
  ) {
    mkdirSync(join(root, "attachments"), { recursive: true });
  }
  private path(ws: string, id: string) {
    if (!this.owns(ws) || !validId(ws) || !validId(id))
      throw Error("Invalid attachment ownership");
    return join(this.root, "attachments", ws, id);
  }
  async add(
    ws: string,
    name: string,
    mime: string,
    bytes: Buffer,
    signal?: AbortSignal,
  ): Promise<Attachment> {
    signal?.throwIfAborted();
    if (!this.owns(ws) || !validId(ws)) throw Error("Unknown project");
    if (
      !name ||
      basename(name) !== name ||
      name.length > 240 ||
      /[\x00-\x1f]/.test(name)
    )
      throw Error("Invalid attachment name");
    if (!bytes.length || bytes.length > 20 * 1024 * 1024)
      throw Error("Choose a nonempty file up to 20 MB");
    let text: string | undefined, preview: string | undefined;
    if (
      /^image\/(png|jpeg|webp|gif|avif)$/.test(mime) ||
      /\.(png|jpe?g|webp|gif|avif)$/i.test(name)
    ) {
      const image = sharp(bytes, {
        limitInputPixels: 40_000_000,
        animated: false,
      });
      const meta = await image.metadata();
      if (!meta.width || !meta.height) throw Error("Image could not be read");
      bytes = await image
        .resize({
          width: 1600,
          height: 1600,
          fit: "inside",
          withoutEnlargement: true,
        })
        .png()
        .toBuffer();
      if (bytes.length > 2_500_000)
        throw Error("Image is too complex for chat; use a smaller image");
      mime = "image/png";
      preview = "data:image/png;base64," + bytes.toString("base64");
    } else {
      const documentText = await extractDocumentText(name, bytes, signal);
      if (documentText !== undefined) {
        bytes = Buffer.from(documentText);
        mime = "text/plain";
      }
      if (
        !mime.startsWith("text/") &&
        !textExtensions.has(extname(name).slice(1).toLowerCase())
      )
        throw Error("Attach images, PDF, Word .docx, or text/code files.");
      if (bytes.length > 1024 * 1024)
        throw Error("Text attachments are limited to 1 MB");
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (text.includes("\0"))
        throw Error("This file is binary; choose a text file or image");
      mime = "text/plain";
    }
    signal?.throwIfAborted();
    if (!this.owns(ws))
      throw Error("Workspace was removed while reading the attachment");
    const id = randomUUID(),
      dir = this.path(ws, id);
    const parent = join(this.root, "attachments", ws);
    mkdirSync(parent, { recursive: true });
    this.safeDirectory(parent);
    mkdirSync(dir, { recursive: false });
    const metadata = {
      id,
      workspaceId: ws,
      name,
      mime,
      size: bytes.length,
      hash: digest(bytes),
    };
    writeFileSync(
      join(dir, "content"),
      this.records.seal("content/" + ws + "/" + id, bytes),
      { mode: 0o600, flag: "wx" },
    );
    writeFileSync(
      join(dir, "meta.json"),
      this.records.seal(
        "metadata/" + ws + "/" + id,
        Buffer.from(JSON.stringify(metadata)),
      ),
      {
        mode: 0o600,
        flag: "wx",
      },
    );
    return { ...metadata, preview };
  }
  private safeDirectory(dir: string) {
    for (const p of [join(this.root, "attachments"), dir])
      if (
        !existsSync(p) ||
        !lstatSync(p).isDirectory() ||
        lstatSync(p).isSymbolicLink()
      )
        throw Error("Attachment storage is unavailable or linked");
  }
  private readSafe(path: string, max: number) {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > max)
        throw Error("Attachment storage is damaged or exceeds its limit");
      return readFileSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  get(ws: string, id: string): Attachment {
    const dir = this.path(ws, id);
    this.safeDirectory(join(this.root, "attachments", ws));
    this.safeDirectory(dir);
    const a = JSON.parse(
      this.records
        .read(
          "metadata/" + ws + "/" + id,
          this.readSafe(join(dir, "meta.json"), 4096 + overhead),
        )
        .toString("utf8"),
    );
    if (a.id !== id || a.workspaceId !== ws)
      throw Error("Attachment does not belong to this workspace");
    const bytes = this.records.read(
      "content/" + ws + "/" + id,
      this.readSafe(join(dir, "content"), 3_000_000 + overhead),
    );
    if (
      bytes.length > 3_000_000 ||
      bytes.length !== a.size ||
      digest(bytes) !== a.hash
    )
      throw Error("Attachment changed or is damaged");
    return {
      ...a,
      ...(a.mime === "image/png"
        ? { preview: "data:image/png;base64," + bytes.toString("base64") }
        : { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) }),
    };
  }
  context(ws: string, ids: unknown) {
    if (!Array.isArray(ids) || ids.length > 5 || !ids.every(validId))
      throw Error("Attach up to five files or images");
    const items = ids.map((id) => this.get(ws, id));
    if (items.reduce((n, a) => n + a.size, 0) > 5_000_000)
      throw Error("Attachments exceed the 5 MB conversation limit");
    const images: ImageContent[] = items
      .filter((a) => a.mime === "image/png")
      .map((a) => ({
        type: "image",
        data: a.preview!.split(",")[1],
        mimeType: "image/png",
      }));
    const text = items
      .filter((a) => a.text !== undefined)
      .map(
        (a) =>
          `<attached-file name=${JSON.stringify(a.name)}>\n${a.text!.slice(0, 100000)}${a.text!.length > 100000 ? "\n[Attachment truncated at 100,000 characters]" : ""}\n</attached-file>`,
      )
      .join("\n");
    return { items: items.map(({ text: _text, ...a }) => a), images, text };
  }
}
