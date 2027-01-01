import { TestGenerationError } from "../domain/errors.ts";
import type { SourceReader, UploadedFile } from "../ports/reader.ts";
import { isCode, readCodeLines, readCodeZip } from "./code-reader.ts";
import { readDocx } from "./docx-reader.ts";
import { layoutPdf } from "./pdf-layout.ts";
import { readPdfPages } from "./pdf-reader.ts";
import { createTextReader, extensionOf } from "./text-reader.ts";

const MARKER = /^(?:[-*+•]|\d{1,3}[.)])\s/;

async function readPdf(bytes: Uint8Array, keepTitles: boolean) {
  const result = layoutPdf(await readPdfPages(bytes), keepTitles);
  if (!result.lines.some((line) => line.text))
    throw new TestGenerationError(
      "UNSUPPORTED_FILE",
      "PDF không có chữ đọc được (có thể là bản quét ảnh). Hệ thống không đọc chữ trong ảnh; hãy dùng bản có chữ hoặc file Word.",
    );
  return result;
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
        const { lines, emptyPages } = await readPdf(file.bytes, false);
        return {
          kind: "srs",
          lines,
          skipped: emptyPages.map((page) => ({
            path: `trang ${page}`,
            reason: "không có chữ, có thể là ảnh",
          })),
        };
      }
      if (!isWord(file)) return text.read(file);
      return { kind: "srs", lines: readDocx(file.bytes), skipped: [] };
    },
    async readText(file) {
      if (isPdf(file))
        return asMarkdown((await readPdf(file.bytes, true)).lines);
      if (!isWord(file)) return text.readText(file);
      return readDocx(file.bytes)
        .map((line) =>
          line.headingLevel
            ? `${"#".repeat(Math.min(6, line.headingLevel))} ${line.text}`
            : line.text,
        )
        .join("\n");
    },
  };
}
