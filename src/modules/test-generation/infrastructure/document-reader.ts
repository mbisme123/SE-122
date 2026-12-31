import type { SourceReader, UploadedFile } from "../ports/reader.ts";
import { isCode, readCodeLines } from "./code-reader.ts";
import { readDocx } from "./docx-reader.ts";
import { createTextReader, extensionOf } from "./text-reader.ts";

/** Chooses a reader by extension; each reader checks the real content. */
export function createDocumentReader(): SourceReader {
  const text = createTextReader();
  const isWord = (file: UploadedFile) => extensionOf(file.name) === "docx";
  return {
    async read(file) {
      if (isCode(file.name))
        return { kind: "code", lines: readCodeLines(file.bytes), skipped: [] };
      if (!isWord(file)) return text.read(file);
      return { kind: "srs", lines: readDocx(file.bytes), skipped: [] };
    },
    async readText(file) {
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
