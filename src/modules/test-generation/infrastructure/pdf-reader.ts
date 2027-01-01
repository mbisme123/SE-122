import {
  getDocument,
  PasswordException,
  VerbosityLevel,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import { TESTGEN_LIMITS } from "../../../contracts/test-generation.ts";
import { TestGenerationError } from "../domain/errors.ts";
import type { PdfPage } from "./pdf-layout.ts";

const MAX_PAGES = 200;
/** Far above what a run accepts; stops a file that unpacks into huge text. */
const MAX_CHARS = TESTGEN_LIMITS.sourceChars * 2;

const refuse = (message: string) =>
  new TestGenerationError("UNSUPPORTED_FILE", message);

type Page = Awaited<
  ReturnType<Awaited<ReturnType<typeof getDocument>["promise"]>["getPage"]>
>;

/** A font says it is bold only by its name, known once the page is drawn. */
async function learnFonts(
  page: Page,
  names: readonly string[],
  bold: Map<string, boolean>,
) {
  const unknown = names.filter((name) => !bold.has(name));
  if (!unknown.length) return;
  try {
    await page.getOperatorList();
  } catch {
    // Without it no line is bold, and headings are found by their numbers.
  }
  for (const name of unknown) {
    const font = page.commonObjs.has(name)
      ? (page.commonObjs.get(name) as { name?: string } | null)
      : null;
    bold.set(name, /bold|black|heavy/i.test(font?.name ?? ""));
  }
}

async function readLines(page: Page, bold: Map<string, boolean>) {
  const content = await page.getTextContent();
  const items = content.items.flatMap((item) => ("str" in item ? [item] : []));
  await learnFonts(page, [...new Set(items.map((i) => i.fontName))], bold);
  const lines: PdfPage["lines"] = [];
  let parts: string[] = [];
  let start: { x: number; y: number } | null = null;
  let size = 0;
  let allBold = true;
  const flush = () => {
    const text = parts
      .join("")
      .normalize("NFC")
      .replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (text && start) lines.push({ text, ...start, size, bold: allBold });
    parts = [];
    start = null;
    size = 0;
    allBold = true;
  };
  for (const item of items) {
    parts.push(item.str);
    if (item.str.trim()) {
      start ??= { x: Number(item.transform[4]), y: Number(item.transform[5]) };
      size = Math.max(size, item.height);
      allBold &&= bold.get(item.fontName) === true;
    }
    if (item.hasEOL) flush();
  }
  flush();
  return lines;
}

/** The text of each page; nothing in the file is run or fetched. */
export async function readPdfPages(bytes: Uint8Array): Promise<PdfPage[]> {
  if (!Buffer.from(bytes.subarray(0, 5)).equals(Buffer.from("%PDF-")))
    throw refuse("File không phải PDF.");
  const task = getDocument({
    // A copy: the library takes the buffer over.
    data: new Uint8Array(bytes),
    stopAtErrors: true,
    useWorkerFetch: false,
    useSystemFonts: false,
    useWasm: false,
    enableXfa: false,
    // Pictures are never decoded: only text is read.
    maxImageSize: 0,
    verbosity: VerbosityLevel.ERRORS,
  });
  try {
    const document = await task.promise;
    const { info } = await document.getMetadata();
    if ((info as { EncryptFilterName?: string | null }).EncryptFilterName)
      throw refuse("PDF có mật khẩu hoặc bị mã hóa.");
    if (document.numPages > MAX_PAGES)
      throw refuse("PDF dài hơn 200 trang. Hãy tách file.");
    const bold = new Map<string, boolean>();
    const pages: PdfPage[] = [];
    let chars = 0;
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      try {
        const lines = await readLines(page, bold);
        for (const line of lines) chars += line.text.length;
        if (chars > MAX_CHARS)
          throw new TestGenerationError(
            "SOURCE_TOO_LONG",
            "Nội dung dài hơn 240.000 ký tự. Hãy tách file.",
          );
        pages.push({ height: page.view[3]! - page.view[1]!, lines });
      } finally {
        page.cleanup();
      }
    }
    return pages;
  } catch (error) {
    if (error instanceof TestGenerationError) throw error;
    if (error instanceof PasswordException)
      throw refuse("PDF có mật khẩu hoặc bị mã hóa.");
    throw refuse("PDF bị hỏng hoặc không đọc được.");
  } finally {
    await task.destroy().catch(() => undefined);
  }
}
