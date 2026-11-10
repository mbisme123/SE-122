import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const fixtureDirectory = dirname(fileURLToPath(import.meta.url));

function escapePdfString(value) {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
}

function createPdf(pages, { externalAction = false } = {}) {
  const objects = [];
  const addObject = (body) => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObject("");
  const pagesId = addObject("");
  const fontId = addObject(
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  );
  const pageIds = [];

  for (const text of pages) {
    const pageId = objects.length + 1;
    const contentId = pageId + 1;
    pageIds.push(pageId);
    addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    const commands = text
      ? `BT /F1 0.5 Tf 72 720 Td (${escapePdfString(text)}) Tj ET`
      : "";
    addObject(
      `<< /Length ${Buffer.byteLength(commands)} >>\nstream\n${commands}\nendstream`,
    );
  }

  const actionId = externalAction
    ? addObject(
        "<< /Type /Action /S /URI /URI (https://example.invalid/external) >>",
      )
    : null;
  objects[catalogId - 1] =
    `<< /Type /Catalog /Pages ${pagesId} 0 R${actionId ? ` /OpenAction ${actionId} 0 R` : ""} >>`;
  objects[pagesId - 1] =
    `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] >>`;

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\n`;
  pdf += `startxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

const longPage = `${"a".repeat(1201)}`;
const fixtures = new Map([
  ["two-page-text.pdf", createPdf([longPage, "Second page text"])],
  ["mixed-blank-text.pdf", createPdf(["", "Only text page"])],
  [
    "two-hundred-pages.pdf",
    createPdf(Array.from({ length: 200 }, (_, index) => `Page ${index + 1}`)),
  ],
  [
    "two-hundred-one-pages.pdf",
    createPdf(Array.from({ length: 201 }, (_, index) => `Page ${index + 1}`)),
  ],
  ["no-text.pdf", createPdf(["", ""])],
  [
    "external-action.pdf",
    createPdf(["Local text only"], { externalAction: true }),
  ],
]);

await mkdir(fixtureDirectory, { recursive: true });
for (const [name, bytes] of fixtures) {
  await writeFile(join(fixtureDirectory, name), bytes);
}
