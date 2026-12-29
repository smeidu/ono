import { Worker } from "node:worker_threads";
import { extname } from "node:path";

const MAX_INPUT = 20 * 1024 * 1024;
const MAX_TEXT = 100_000;
// Fixed parser code only. Document bytes and resolved library locations travel
// as workerData; no document content is ever evaluated as JavaScript.
const PARSER = String.raw`
"use strict";
const {parentPort, workerData} = require("node:worker_threads");
const {inflateRawSync} = require("node:zlib");
const bytes = Buffer.from(workerData.bytes);
const MAX_TEXT = 100000;
function bounded(text) {
  const clean = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").trim();
  if (clean.length <= MAX_TEXT) return clean;
  const note = "\n\n[Document text truncated at 100,000 characters.]";
  return clean.slice(0, MAX_TEXT - note.length) + note;
}
function checkDocxZip() {
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--)
    if (bytes.readUInt32LE(i) === 0x06054b50 && i + 22 + bytes.readUInt16LE(i + 20) === bytes.length) { end = i; break; }
  if (end < 0) throw Error("DOCX is incomplete or damaged. Export a new .docx copy and attach it again.");
  const count = bytes.readUInt16LE(end + 10), directorySize = bytes.readUInt32LE(end + 12), start = bytes.readUInt32LE(end + 16);
  if (bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6) || count !== bytes.readUInt16LE(end + 8) ||
      !count || count > 2048 || directorySize === 0xffffffff || start + directorySize !== end)
    throw Error("DOCX archive exceeds supported limits. Export a smaller .docx copy.");
  let offset = start, total = 0, document = false;
  const names = new Set();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) throw Error("DOCX archive is damaged.");
    const flags = bytes.readUInt16LE(offset + 8), method = bytes.readUInt16LE(offset + 10),
      compressed = bytes.readUInt32LE(offset + 20), expanded = bytes.readUInt32LE(offset + 24),
      nameLength = bytes.readUInt16LE(offset + 28), extraLength = bytes.readUInt16LE(offset + 30),
      commentLength = bytes.readUInt16LE(offset + 32), local = bytes.readUInt32LE(offset + 42);
    if (flags & 1) throw Error("DOCX is password-protected. Unlock it and export a new .docx copy.");
    if (![0,8].includes(method) || expanded > 8 * 1024 * 1024 || (total += expanded) > 25 * 1024 * 1024 ||
        offset + 46 + nameLength + extraLength + commentLength > end || local + 30 > start ||
        bytes.readUInt32LE(local) !== 0x04034b50) throw Error("DOCX archive exceeds safe extraction limits or is damaged.");
    const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    if (!name || names.has(name) || name.startsWith("/") || name.includes("\\") || name.split("/").includes(".."))
      throw Error("DOCX archive contains invalid entries.");
    names.add(name);
    const dataStart = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    if (dataStart + compressed > start) throw Error("DOCX archive is incomplete.");
    const compressedBytes = bytes.subarray(dataStart, dataStart + compressed);
    const data = method === 8 ? inflateRawSync(compressedBytes, {maxOutputLength: 8 * 1024 * 1024}) : compressedBytes;
    if (data.length !== expanded) throw Error("DOCX archive size does not match its contents.");
    if (/\.xml$|\.rels$/i.test(name) && /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(data.toString("utf8")))
      throw Error("DOCX contains unsupported XML declarations. Export a new .docx copy.");
    if (name === "word/document.xml") document = true;
    offset += 46 + nameLength + extraLength + commentLength;
  }
  if (offset !== end || !document || !names.has("[Content_Types].xml")) throw Error("This file is not a valid Word .docx document.");
}
(async () => {
  let pdf, outcome;
  try {
    let text;
    if (workerData.kind === "pdf") {
      if (!/%PDF-[12]\.\d/.test(bytes.subarray(0, 1024).toString("latin1")) ||
          !bytes.subarray(Math.max(0, bytes.length - 2048)).includes(Buffer.from("%%EOF")))
        throw Error("PDF is incomplete or damaged. Export a new PDF copy and attach it again.");
      const {getDocumentProxy} = require(workerData.pdfModule);
      pdf = await getDocumentProxy(new Uint8Array(bytes), {isEvalSupported:false, useSystemFonts:false,
        disableFontFace:true, useWorkerFetch:false, isOffscreenCanvasSupported:false,
        maxImageSize:16777216, stopAtErrors:true, verbosity:0});
      if (!Number.isInteger(pdf.numPages) || pdf.numPages < 1 || pdf.numPages > 200)
        throw Error("PDF attachments support up to 200 pages. Split this document and attach the relevant pages.");
      const pages = [];
      let count = 0;
      for (let n = 1; n <= pdf.numPages; n++) {
        const page = await pdf.getPage(n), content = await page.getTextContent();
        let line = "";
        for (const item of content.items) {
          if (typeof item.str !== "string") continue;
          line += item.str + (item.hasEOL ? "\n" : " ");
          if (line.length + count > MAX_TEXT) break;
        }
        const value = "[Page " + n + "]\n" + line.trim();
        // Empty pages do not falsely make a scanned PDF appear to contain text.
        if (line.trim()) { pages.push(value); count += value.length + 2; }
        page.cleanup();
        if (count > MAX_TEXT) break;
      }
      if (!pages.length) throw Error("PDF contains no selectable text. It may be scanned; use OCR to export a text PDF or attach page images.");
      text = pages.join("\n\n");
    } else {
      checkDocxZip();
      const mammoth = require(workerData.docxModule);
      // Buffer-only raw text: no HTML rendering, path resolution, image
      // conversion, embedded style maps or external file access.
      const result = await mammoth.extractRawText({buffer:bytes});
      if (typeof result.value !== "string" || !result.value.trim())
        throw Error("DOCX contains no readable text. Export text or attach page images.");
      text = result.value;
    }
    outcome = {text:bounded(text)};
  } catch (error) {
    const message = error && error.name === "PasswordException" ?
      "PDF is password-protected. Unlock it and export a new PDF copy before attaching." :
      error && /^(?:PDF|DOCX|This file)/.test(error.message) ? error.message :
      "Document could not be read. It may be damaged or unsupported; export a new PDF or .docx copy.";
    outcome = {error:message};
  } finally {
    // unpdf's pinned PDF.js releases document resources through loadingTask.
    // Settle cleanup before posting, so a teardown exception can never race a
    // successful result and incorrectly fail a valid attachment under load.
    if (pdf) {
      try { await pdf.loadingTask.destroy(); } catch {}
    }
    parentPort.postMessage(outcome);
    parentPort.close();
  }
})();
`;

/** Read native PDF text or DOCX text locally; images/scans are never sent for OCR. */
export async function extractDocumentText(
  name: string,
  bytes: Buffer,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const kind = extname(name).slice(1).toLowerCase();
  if (!["pdf", "docx"].includes(kind)) return undefined;
  signal?.throwIfAborted();
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_INPUT)
    throw new Error(
      "PDF and DOCX attachments must be nonempty and no larger than 20 MB.",
    );
  const data = new Uint8Array(bytes);
  return new Promise((resolve, reject) => {
    const worker = new Worker(PARSER, {
      eval: true,
      workerData: {
        kind,
        bytes: data,
        pdfModule: require.resolve("unpdf"),
        docxModule: require.resolve("mammoth"),
      },
      transferList: [data.buffer],
      resourceLimits: {
        maxOldGenerationSizeMb: 128,
        maxYoungGenerationSizeMb: 32,
        stackSizeMb: 4,
      },
      name: "ONO-document-text",
    });
    let settled = false;
    const finish = (error?: Error, text?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      void worker.terminate().catch(() => {});
      error ? reject(error) : resolve(text);
    };
    const abort = () => finish(new Error("Document attachment cancelled."));
    const timer = setTimeout(
      () =>
        finish(
          new Error(
            "Document extraction timed out. Split the document or export a smaller text copy.",
          ),
        ),
      15_000,
    );
    worker.once("message", (result: unknown) => {
      if (signal?.aborted) {
        abort();
        return;
      }
      const data = result as { text?: unknown; error?: unknown };
      if (typeof data?.error === "string" && data.error.length <= 500)
        finish(new Error(data.error));
      else if (
        typeof data?.text === "string" &&
        data.text.length > 0 &&
        data.text.length <= MAX_TEXT
      )
        finish(undefined, data.text);
      else finish(new Error("Document parser returned an invalid result."));
    });
    worker.once("error", () =>
      finish(
        new Error(
          "Document exceeded parsing limits or could not be read. Export a smaller copy.",
        ),
      ),
    );
    worker.once("exit", () => {
      if (!settled)
        finish(
          new Error("Document parsing was interrupted. Attach the file again."),
        );
    });
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
