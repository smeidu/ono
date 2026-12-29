import { test } from "node:test";
import assert from "node:assert/strict";
import PDFDocument from "pdfkit";
import JSZip from "jszip";
import { extractDocumentText } from "../src/main/document-text";

async function pdf(pages: string[], options: PDFKit.PDFDocumentOptions = {}) {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      autoFirstPage: false,
      compress: false,
      ...options,
    });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    for (const text of pages) {
      doc.addPage();
      if (text)
        doc.font("Helvetica").fontSize(12).text(text, { lineBreak: false });
    }
    doc.end();
  });
}
const xml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
async function docx(texts: string[], extras: Record<string, string> = {}) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    "word/document.xml",
    '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      texts
        .map(
          (text) =>
            `<w:p><w:r><w:t xml:space="preserve">${xml(text)}</w:t></w:r></w:p>`,
        )
        .join("") +
      "</w:body></w:document>",
  );
  for (const [name, text] of Object.entries(extras)) zip.file(name, text);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

test("real locally generated PDF text is extracted page by page without changing input bytes", async () => {
  const bytes = await pdf(["A useful native PDF.", "Second page checklist."]);
  const original = Buffer.from(bytes);
  const text = await extractDocumentText("report.PDF", bytes);
  assert.match(text!, /\[Page 1\]\nA useful native PDF/);
  assert.match(text!, /\[Page 2\]\nSecond page checklist/);
  assert.deepEqual(bytes, original);
});

test("real locally generated DOCX returns raw paragraphs and Unicode rather than HTML", async () => {
  const text = await extractDocumentText(
    "notes.docx",
    await docx(["First paragraph.", "Grüße aus Österreich & <plain text>."]),
  );
  assert.equal(
    text,
    "First paragraph.\n\nGrüße aus Österreich & <plain text>.",
  );
  assert.doesNotMatch(text!, /<w:|<p>/);
});

test("scanned or blank PDFs and empty DOCX files explain the lack of readable text", async () => {
  await assert.rejects(
    extractDocumentText("scan.pdf", await pdf([""])),
    /no selectable text.*OCR/,
  );
  await assert.rejects(
    extractDocumentText("blank.docx", await docx([""])),
    /no readable text/,
  );
});

test("password-protected PDF provides an actionable local-unlock message", async () => {
  const bytes = await pdf(["Protected fixture."], {
    userPassword: "fixture-only-password",
    ownerPassword: "fixture-owner-password",
    pdfVersion: "1.7",
  });
  await assert.rejects(
    extractDocumentText("protected.pdf", bytes),
    /password-protected.*Unlock/,
  );
});

test("truncated and invalid documents are rejected instead of treating binary bytes as text", async () => {
  const p = await pdf(["Complete original."]),
    d = await docx(["Complete original."]);
  await assert.rejects(
    extractDocumentText("broken.pdf", p.subarray(0, p.length - 100)),
    /incomplete or damaged/,
  );
  await assert.rejects(
    extractDocumentText("broken.docx", d.subarray(0, d.length - 10)),
    /incomplete or damaged/,
  );
  await assert.rejects(
    extractDocumentText("fake.pdf", Buffer.from("ordinary text")),
    /incomplete or damaged/,
  );
  await assert.rejects(
    extractDocumentText("fake.docx", Buffer.from("ordinary text")),
    /incomplete or damaged/,
  );
});

test("document extraction enforces byte, page and expanded ZIP limits", async () => {
  await assert.rejects(
    extractDocumentText("oversized.pdf", Buffer.alloc(20 * 1024 * 1024 + 1)),
    /20 MB/,
  );
  await assert.rejects(
    extractDocumentText("empty.docx", Buffer.alloc(0)),
    /nonempty/,
  );
  await assert.rejects(
    extractDocumentText(
      "many.pdf",
      await pdf(Array.from({ length: 201 }, () => "")),
    ),
    /up to 200 pages/,
  );
  await assert.rejects(
    extractDocumentText(
      "bomb.docx",
      await docx(["Small document"], {
        "word/oversized.xml": "x".repeat(8 * 1024 * 1024 + 1),
      }),
    ),
    /extraction limits/,
  );
});

test("long DOCX text is explicitly truncated at the model content limit", async () => {
  const text = await extractDocumentText(
    "long.docx",
    await docx(["A long document. ".repeat(10_000)]),
  );
  assert.equal(text?.length, 100_000);
  assert.match(text!, /Document text truncated at 100,000 characters/);
});

test("untrusted DOCX XML declarations cannot request external entities", async () => {
  const bytes = await docx(["Ordinary text"], {
    "word/extra.xml":
      '<!DOCTYPE payload [<!ENTITY secret SYSTEM "file:///private/secret">]><payload>&secret;</payload>',
  });
  await assert.rejects(
    extractDocumentText("external.docx", bytes),
    /unsupported XML declarations/,
  );
});

test("Stop cancels a real parser worker and unsupported formats stay with the caller", async () => {
  const bytes = await pdf(["Cancel before publishing."]);
  const controller = new AbortController();
  const promise = extractDocumentText("cancel.pdf", bytes, controller.signal);
  controller.abort();
  await assert.rejects(promise, /cancelled/);
  await assert.rejects(
    extractDocumentText("cancel.pdf", bytes, controller.signal),
  );
  assert.equal(
    await extractDocumentText("notes.txt", Buffer.from("caller handles text")),
    undefined,
  );
});
