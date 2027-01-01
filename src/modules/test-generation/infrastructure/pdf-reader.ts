import {
  AnnotationMode,
  getDocument,
  OPS,
  PasswordException,
  VerbosityLevel,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import { TESTGEN_LIMITS } from "../../../contracts/test-generation.ts";
import { TestGenerationError } from "../domain/errors.ts";
import type { PdfPage } from "./pdf-layout.ts";

const MAX_PAGES = 200;
/** Far above what a run accepts; stops a file that unpacks into huge text. */
const MAX_CHARS = TESTGEN_LIMITS.sourceChars * 2;
/** Checked between pages: a file may not keep the server busy for long. */
const BUDGET_MS = 30_000;
/** Text rendering mode that paints nothing, as scanned text layers use. */
const INVISIBLE = 3;

const refuse = (message: string) =>
  new TestGenerationError("UNSUPPORTED_FILE", message);

type Page = Awaited<
  ReturnType<Awaited<ReturnType<typeof getDocument>["promise"]>["getPage"]>
>;
type Operators = Awaited<ReturnType<Page["getOperatorList"]>>;
type Glyphs = { chars: string[]; hidden: boolean[] };

const letters = (text: string) => text.normalize("NFKC").replace(/\s/g, "");

/** Every character drawn, spaces aside; null when none is drawn invisibly. */
function drawnGlyphs({ fnArray, argsArray }: Operators): Glyphs | null {
  const glyphs: Glyphs = { chars: [], hidden: [] };
  const saved: number[] = [];
  let mode = 0;
  let any = false;
  for (const [index, operator] of fnArray.entries()) {
    if (operator === OPS.save || operator === OPS.paintFormXObjectBegin)
      saved.push(mode);
    else if (operator === OPS.restore || operator === OPS.paintFormXObjectEnd)
      mode = saved.pop() ?? mode;
    else if (operator === OPS.setTextRenderingMode)
      mode = Number(argsArray[index][0]);
    else if (operator === OPS.showText)
      for (const glyph of argsArray[index][0] as (
        { unicode?: string } | number
      )[]) {
        if (typeof glyph === "number") continue;
        for (const char of letters(glyph.unicode ?? "")) {
          glyphs.chars.push(char);
          glyphs.hidden.push(mode === INVISIBLE);
          any ||= mode === INVISIBLE;
        }
      }
  }
  return any ? glyphs : null;
}

/**
 * Each item cut into what is seen and what is not, matched character by
 * character with what was drawn; null when the two do not agree.
 */
function splitHidden(texts: readonly string[], glyphs: Glyphs) {
  let at = 0;
  let invisible = false;
  const parts: { seen: string; hidden: string }[] = [];
  for (const text of texts) {
    const part = { seen: "", hidden: "" };
    for (const char of text) {
      for (const letter of letters(char)) {
        if (glyphs.chars[at] !== letter) return null;
        invisible = glyphs.hidden[at++]!;
      }
      if (invisible) part.hidden += char;
      else part.seen += char;
    }
    parts.push(part);
  }
  return at === glyphs.chars.length ? parts : null;
}

/** A font says it is bold only by its name, known once the page is drawn. */
function learnFonts(
  page: Page,
  names: readonly string[],
  bold: Map<string, boolean>,
) {
  for (const name of names.filter((name) => !bold.has(name))) {
    const font = page.commonObjs.has(name)
      ? (page.commonObjs.get(name) as { name?: string } | null)
      : null;
    bold.set(name, /bold|black|heavy/i.test(font?.name ?? ""));
  }
}

/** A copy of the bytes: the library takes the buffer over. */
const open = (bytes: Uint8Array, stopAtErrors: boolean) =>
  getDocument({
    data: new Uint8Array(bytes),
    stopAtErrors,
    useWorkerFetch: false,
    useSystemFonts: false,
    useWasm: false,
    enableXfa: false,
    // Pictures are never decoded: only text is read.
    maxImageSize: 0,
    verbosity: VerbosityLevel.ERRORS,
  });

async function readLines(page: Page, bold: Map<string, boolean>) {
  const content = await page.getTextContent();
  const items = content.items.flatMap((item) => ("str" in item ? [item] : []));
  let operators: Operators | null = null;
  try {
    // Annotations are not part of the text.
    operators = await page.getOperatorList({
      annotationMode: AnnotationMode.DISABLE,
    });
  } catch {
    // Without it no line is bold and no text is known to be invisible.
  }
  learnFonts(page, [...new Set(items.map((i) => i.fontName))], bold);
  const glyphs = operators && drawnGlyphs(operators);
  const split =
    glyphs &&
    splitHidden(
      items.map((item) => item.str),
      glyphs,
    );
  const lines: PdfPage["lines"] = [];
  let parts: string[] = [];
  let unseen: string[] = [];
  let start: { x: number; y: number } | null = null;
  let size = 0;
  let allBold = true;
  const clean = (pieces: string[]) =>
    pieces
      .join("")
      .normalize("NFC")
      .replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const flush = () => {
    const text = clean(parts);
    const hidden = clean(unseen);
    if ((text || hidden) && start)
      lines.push({
        text,
        ...start,
        size,
        bold: allBold,
        ...(hidden ? { hidden } : {}),
      });
    parts = [];
    unseen = [];
    start = null;
    size = 0;
    allBold = true;
  };
  for (const [index, item] of items.entries()) {
    const seen = split ? split[index]!.seen : item.str;
    parts.push(seen);
    if (split) unseen.push(split[index]!.hidden);
    if (item.str.trim()) {
      start ??= { x: Number(item.transform[4]), y: Number(item.transform[5]) };
      size = Math.max(size, item.height);
    }
    if (seen.trim()) allBold &&= bold.get(item.fontName) === true;
    if (item.hasEOL) flush();
  }
  flush();
  return lines;
}

/** The text of each page; nothing in the file is run or fetched. */
export async function readPdfPages(
  bytes: Uint8Array,
  { budgetMs = BUDGET_MS } = {},
): Promise<PdfPage[]> {
  const deadline = Date.now() + budgetMs;
  if (!Buffer.from(bytes.subarray(0, 5)).equals(Buffer.from("%PDF-")))
    throw refuse("File không phải PDF.");
  // A damaged file is refused by the strict reading. What is drawn is read a
  // second time leniently: a strict reading stops at the first picture, which
  // is left out on purpose.
  const task = open(bytes, true);
  const lenient = open(bytes, false);
  try {
    const document = await task.promise;
    const drawing = await lenient.promise;
    const { info } = await document.getMetadata();
    if ((info as { EncryptFilterName?: string | null }).EncryptFilterName)
      throw refuse("PDF có mật khẩu hoặc bị mã hóa.");
    if (document.numPages > MAX_PAGES)
      throw refuse("PDF dài hơn 200 trang. Hãy tách file.");
    const bold = new Map<string, boolean>();
    const pages: PdfPage[] = [];
    let chars = 0;
    for (let number = 1; number <= document.numPages; number++) {
      if (Date.now() > deadline)
        throw refuse("PDF đọc quá lâu. Hãy tách file.");
      const checked = await document.getPage(number);
      const page = await drawing.getPage(number);
      try {
        await checked.getTextContent();
        const lines = await readLines(page, bold);
        for (const line of lines)
          chars += line.text.length + (line.hidden?.length ?? 0);
        if (chars > MAX_CHARS)
          throw new TestGenerationError(
            "SOURCE_TOO_LONG",
            "Nội dung dài hơn 240.000 ký tự. Hãy tách file.",
          );
        pages.push({ height: page.view[3]! - page.view[1]!, lines });
      } finally {
        checked.cleanup();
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
    await lenient.destroy().catch(() => undefined);
  }
}
