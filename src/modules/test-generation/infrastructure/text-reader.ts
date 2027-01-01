import { TestGenerationError } from "../domain/errors.ts";
import type { SourceLine } from "../domain/segments.ts";
import type { SourceReader, UploadedFile } from "../ports/reader.ts";

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export function decodeText(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new TestGenerationError(
      "UNSUPPORTED_FILE",
      "File chữ phải dùng mã UTF-8.",
    );
  }
  if (text.includes("\0"))
    throw new TestGenerationError("UNSUPPORTED_FILE", "File không phải chữ.");
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

/** Comments and invisible characters are kept apart from visible text. */
export function readMarkdownLines(text: string): SourceLine[] {
  let inComment = false;
  let inFence = false;
  return text.split("\n").map((raw, index) => {
    let visible = "";
    let hidden = "";
    let rest = raw;
    while (rest) {
      if (inComment) {
        const end = rest.indexOf("-->");
        hidden += end < 0 ? rest : rest.slice(0, end);
        inComment = end < 0;
        rest = end < 0 ? "" : rest.slice(end + 3);
      } else {
        const start = rest.indexOf("<!--");
        visible += start < 0 ? rest : rest.slice(0, start);
        inComment = start >= 0;
        rest = start < 0 ? "" : rest.slice(start + 4);
      }
    }
    const invisible = visible.match(/\p{Cf}+/gu);
    if (invisible) {
      // The words they sit in, as a model would read them.
      hidden += ` ${invisible.join("")}`;
      visible = visible.replace(/\p{Cf}/gu, "");
    }
    if (/^\s*(```|~~~)/.test(visible)) inFence = !inFence;
    // One space then anything: two repeats over the same spaces are too slow.
    const heading = inFence
      ? null
      : /^\s{0,3}(#{1,6})\s([\s\S]*)$/.exec(visible);
    return {
      text: heading ? heading[2]!.trim() : visible.trimEnd(),
      headingLevel: heading ? heading[1]!.length : null,
      hidden: hidden.trim(),
      line: index + 1,
      page: null,
    };
  });
}

const TEXT_EXTENSIONS = new Set(["md", "markdown", "txt"]);

export function createTextReader(): SourceReader {
  const open = (file: UploadedFile) => {
    if (!TEXT_EXTENSIONS.has(extensionOf(file.name)))
      throw new TestGenerationError(
        "UNSUPPORTED_FILE",
        "Chưa đọc được loại file này.",
      );
    return decodeText(file.bytes);
  };
  return {
    async read(file) {
      return {
        kind: "srs",
        lines: readMarkdownLines(open(file)),
        skipped: [],
      };
    },
    async readText(file) {
      return { text: open(file), skipped: [] };
    },
  };
}
