import { TestGenerationError } from "../domain/errors.ts";
import type { SourceReader, UploadedFile } from "../ports/reader.ts";
import { isCode, readCodeLines, readCodeZip } from "./code-reader.ts";
import { readDocx } from "./docx-reader.ts";
import { layoutPdf } from "./pdf-layout.ts";
import { readPdfPages } from "./pdf-reader.ts";
import { createTextReader, extensionOf } from "./text-reader.ts";

const MARKER = /^(?:[-*+•]|\d{1,3}[.)])\s/;

/** The lines, and what the reader of the run must know was left out. */
async function readPdf(bytes: Uint8Array, keepTitles: boolean) {
  const { lines, emptyPages, dropped } = layoutPdf(
    await readPdfPages(bytes),
    keepTitles,
  );
  const pagesOf = (kept: typeof lines) => [
    ...new Set(kept.map((line) => line.page!)),
  ];
  const shown = new Set(pagesOf(lines.filter((line) => line.text)));
  const hidden = pagesOf(lines.filter((line) => line.hidden.trim()));
  if (!shown.size)
    throw new TestGenerationError(
      "UNSUPPORTED_FILE",
      hidden.length
        ? "Chữ trong PDF đều ở chế độ ẩn (thường là bản quét đã qua nhận dạng chữ). Hệ thống không dùng chữ ẩn; hãy dùng bản có chữ thật hoặc file Word."
        : "PDF không có chữ đọc được (có thể là bản quét ảnh). Hệ thống không đọc chữ trong ảnh; hãy dùng bản có chữ hoặc file Word.",
    );
  const empty = emptyPages.map((page) => ({
    path: `trang ${page}`,
    reason: "không có chữ, có thể là ảnh",
  }));
  const contents = dropped.map((line) => ({
    path: `trang ${line.page}: ${line.text}`,
    reason: "dòng mục lục",
  }));
  return { lines, empty, contents, hidden, shown };
}

/** The rules as Markdown: titles as headings, wrapped bullets indented. */
function asMarkdown(lines: ReturnType<typeof layoutPdf>["lines"]) {
  let bullet: number | null = null;
  return lines
    .map((line) => {
      if (line.headingLevel) {
        bullet = null;
        return `${"#".repeat(line.headingLevel)} ${line.text}`;
      }
      if (MARKER.test(line.text)) bullet = line.x;
      else if (bullet !== null && line.x > bullet + 3) return `  ${line.text}`;
      else bullet = null;
      return line.text;
    })
    .join("\n");
}

/** Chooses a reader by extension; each reader checks the real content. */
export function createDocumentReader(): SourceReader {
  const text = createTextReader();
  const isWord = (file: UploadedFile) => extensionOf(file.name) === "docx";
  const isPdf = (file: UploadedFile) => extensionOf(file.name) === "pdf";
  return {
    async read(file) {
      if (isCode(file.name))
        return { kind: "code", lines: readCodeLines(file.bytes), skipped: [] };
      if (extensionOf(file.name) === "zip") return readCodeZip(file.bytes);
      if (isPdf(file)) {
        const pdf = await readPdf(file.bytes, false);
        const unseen = pdf.hidden
          .filter((page) => !pdf.shown.has(page))
          .map((page) => ({ path: `trang ${page}`, reason: "chỉ có chữ ẩn" }));
        return {
          kind: "srs",
          lines: pdf.lines,
          skipped: [...pdf.empty, ...unseen, ...pdf.contents],
        };
      }
      if (!isWord(file)) return text.read(file);
      return { kind: "srs", lines: readDocx(file.bytes), skipped: [] };
    },
    async readText(file) {
      if (isPdf(file)) {
        const pdf = await readPdf(file.bytes, true);
        const unseen = pdf.hidden.map((page) => ({
          path: `trang ${page}`,
          reason: "có chữ ẩn, không đọc vào rules",
        }));
        return {
          text: asMarkdown(pdf.lines),
          skipped: [...pdf.empty, ...unseen, ...pdf.contents],
        };
      }
      if (!isWord(file)) return text.readText(file);
      const markdown = readDocx(file.bytes)
        .map((line) =>
          line.headingLevel
            ? `${"#".repeat(Math.min(6, line.headingLevel))} ${line.text}`
            : line.text,
        )
        .join("\n");
      return { text: markdown, skipped: [] };
    },
  };
}
