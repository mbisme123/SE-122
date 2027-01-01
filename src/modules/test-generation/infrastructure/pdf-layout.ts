/**
 * Turns the lines of PDF pages into source lines. A PDF has no headings, no
 * table of contents and no running header as such: they are recognised by how
 * they look. Nothing here uses a pattern that can back up over a long line.
 */
import { PLAIN_HEADING, type SourceLine } from "../domain/segments.ts";
import { normalizeForMatch } from "../domain/text.ts";

export type PdfLine = {
  text: string;
  x: number;
  y: number;
  size: number;
  bold: boolean;
  /** Drawn invisibly, on the same baseline. */
  hidden?: string;
};
export type PdfPage = { height: number; lines: PdfLine[] };

/**
 * Where running headers and page numbers sit, as a share of the page. The
 * text of a page with the usual 2.5 cm margins starts below this.
 */
const MARGIN = 0.08;
const MAX_HEADING = 200;
/** Section numbers and requirement codes. */
const NUMBERED =
  /^(?:\d{1,3}(?:\.\d{1,3}){0,6}\.?\s|(?:UC|FR|NFR|REQ|BR)[-\u2010-\u2015 ]?\d)/u;
/** Word writes its bullets with symbol fonts. */
const SYMBOL_BULLET = /^[\uf000-\uf0ff\u25aa\u25e6\u2023\u25cf]\s*/u;
const BULLET = /^(?:[•*+]|[-\u2013\u2014]\s)/u;

const isDigit = (char: string) => char >= "0" && char <= "9";

/** "2.3. Tác nhân ........ 7": read backwards, so a long line costs no more. */
function contentsEntry(text: string) {
  let end = text.length;
  while (end > 0 && isDigit(text[end - 1]!)) end--;
  if (end === text.length) return null;
  const number = Number(text.slice(end));
  let dots = 0;
  for (; end > 0; end--) {
    const char = text[end - 1]!;
    if (char === ".") dots++;
    else if (char === "\u2026") dots += 3;
    else if (char !== " ") break;
  }
  return dots >= 4 && end > 0 ? { title: text.slice(0, end), number } : null;
}

const plainTitle = (text: string) => normalizeForMatch(text).toLowerCase();
/** A wrapped entry may leave a line or two without dots inside the block. */
const CONTENTS_GAP = 2;

/**
 * The lines of a table of contents that can be told apart for sure: at least
 * three near each other whose titles all come again later and whose page
 * numbers do not run backwards. Anything less certain is kept.
 */
function contentsLines(pages: readonly PdfLine[][]): Set<PdfLine> {
  const lines = pages.flat();
  const entries = lines.map((line) => contentsEntry(line.text));
  // Where each text last stands, also for a title that wraps in the body.
  const last = new Map<string, number>();
  for (const [index, line] of lines.entries()) {
    if (entries[index] || !line.text) continue;
    last.set(plainTitle(line.text), index);
    const next = lines[index + 1];
    if (next && !entries[index + 1])
      last.set(plainTitle(`${line.text} ${next.text}`), index);
  }
  const found = new Set<PdfLine>();
  for (let start = 0; start < lines.length; start++) {
    if (!entries[start]) continue;
    const block = [start];
    const titles = new Set([plainTitle(entries[start]!.title)]);
    for (
      let i = start + 1;
      i < lines.length && i - block.at(-1)! <= CONTENTS_GAP + 1;
      i++
    ) {
      if (entries[i]) {
        block.push(i);
        titles.add(plainTitle(entries[i]!.title));
      } else if (titles.has(plainTitle(lines[i]!.text))) break; // The body.
    }
    const end = block.at(-1)!;
    const sure = block.filter(
      (i) =>
        entries[i]!.number <= pages.length &&
        (last.get(plainTitle(entries[i]!.title)) ?? -1) > end,
    );
    if (
      sure.length >= 3 &&
      sure.every(
        (i, at) => !at || entries[i]!.number >= entries[sure[at - 1]!]!.number,
      )
    )
      for (const i of sure) found.add(lines[i]!);
    start = end;
  }
  return found;
}

const inMargin = (page: PdfPage, line: PdfLine) =>
  line.y > page.height * (1 - MARGIN) || line.y < page.height * MARGIN;

const marginKey = (page: PdfPage, line: PdfLine) =>
  `${line.y > page.height / 2 ? "top" : "bottom"}:${line.text.replace(/\d+/g, "#")}`;

/** Each page without the lines most pages repeat in their margins. */
function withoutRunningLines(pages: readonly PdfPage[]): PdfLine[][] {
  const seen = new Map<string, number>();
  for (const page of pages) {
    const keys = new Set(
      page.lines
        .filter((line) => inMargin(page, line))
        .map((line) => marginKey(page, line)),
    );
    for (const key of keys) seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const running = (page: PdfPage, line: PdfLine) =>
    line.text !== "" &&
    inMargin(page, line) &&
    // A number on its own in the margin is a page number.
    (/^\d{1,4}$/.test(line.text) ||
      (pages.length >= 3 &&
        seen.get(marginKey(page, line))! >= pages.length * 0.6));
  return pages.map((page) => page.lines.filter((line) => !running(page, line)));
}

/** The largest size that a fair share of the ordinary text uses. */
function bodySize(pages: readonly PdfLine[][]): number {
  const chars = new Map<number, number>();
  let total = 0;
  for (const lines of pages)
    for (const line of lines)
      if (!line.bold) {
        const size = Math.round(line.size * 10) / 10;
        chars.set(size, (chars.get(size) ?? 0) + line.text.length);
        total += line.text.length;
      }
  let largest = Infinity;
  for (const [size, count] of chars)
    if (count >= total / 10 && (largest === Infinity || size > largest))
      largest = size;
  return largest;
}

type Row = PdfLine & { page: number; heading: boolean; lastY: number };

/**
 * `keepTitles` keeps bold titles as headings even when sections are numbered
 * only in plain text, which is right for a rules file and not for a source.
 */
export function layoutPdf(
  pages: readonly PdfPage[],
  keepTitles = false,
): {
  lines: (SourceLine & { x: number })[];
  emptyPages: number[];
  /** Lines of the table of contents that were left out. */
  dropped: { page: number; text: string }[];
} {
  const running = withoutRunningLines(pages);
  const contents = contentsLines(running);
  const emptyPages = running.flatMap((lines, index) =>
    lines.length ? [] : [index + 1],
  );
  const dropped = running.flatMap((lines, index) =>
    lines
      .filter((line) => contents.has(line))
      .map((line) => ({
        page: index + 1,
        text: contentsEntry(line.text)!.title.trim(),
      })),
  );
  const kept = running.map((lines) => lines.filter((l) => !contents.has(l)));
  const body = bodySize(kept);
  const rows: Row[] = [];
  for (const [index, lines] of kept.entries()) {
    for (const line of lines) {
      const text = line.text.replace(SYMBOL_BULLET, "• ");
      const heading =
        text !== "" &&
        line.bold &&
        line.size >= body - 0.2 &&
        text.length <= MAX_HEADING &&
        !/[.:;,]$/.test(text) &&
        !BULLET.test(text);
      const last = rows.at(-1);
      // A long title runs over two lines of the same size.
      if (
        heading &&
        last?.heading &&
        last.page === index + 1 &&
        Math.abs(last.size - line.size) < 0.2 &&
        last.lastY - line.y > 0 &&
        last.lastY - line.y <= line.size * 1.8 &&
        !NUMBERED.test(text) &&
        last.text.length + text.length < MAX_HEADING
      ) {
        last.text = `${last.text} ${text}`;
        last.hidden = [last.hidden, line.hidden].filter(Boolean).join(" ");
        last.lastY = line.y;
        continue;
      }
      rows.push({
        ...line,
        text,
        page: index + 1,
        heading,
        lastY: line.y,
      });
    }
  }

  const sizeOf = (row: Row) => Math.round(row.size * 10) / 10;
  const headings = rows.filter((row) => row.heading);
  const uses = new Map<number, number>();
  for (const row of headings)
    uses.set(sizeOf(row), (uses.get(sizeOf(row)) ?? 0) + 1);
  // A size used once or twice, as on a cover, does not make its own level.
  const common = [...uses].filter(([, count]) => count >= 3);
  const sizes = (common.length ? common : [...uses])
    .map(([size]) => size)
    .sort((a, b) => b - a)
    .slice(0, 6);
  const levelOf = (row: Row) => {
    const at = sizes.findIndex((size) => size <= sizeOf(row));
    return at < 0 ? sizes.length : at + 1;
  };
  // Titles only, while the sections are numbered in plain text: the numbers
  // say more about the structure than the bold titles do.
  const titlesOnly =
    !keepTitles &&
    !headings.some((row) => NUMBERED.test(row.text)) &&
    rows.some((row) => !row.heading && PLAIN_HEADING.test(row.text));

  const result: (SourceLine & { x: number })[] = [];
  let previous: Row | undefined;
  for (const row of rows) {
    // A wider gap separates paragraphs, which matters without headings.
    if (
      previous &&
      previous.page === row.page &&
      previous.lastY - row.y > row.size * 2
    )
      result.push({
        text: "",
        headingLevel: null,
        hidden: "",
        line: null,
        page: row.page,
        x: row.x,
      });
    previous = row;
    const invisible = row.text.match(/\p{Cf}+/gu)?.join("") ?? "";
    result.push({
      text: row.text.replace(/\p{Cf}/gu, ""),
      headingLevel: row.heading && !titlesOnly ? levelOf(row) : null,
      // A soft hyphen only marks where a word may break.
      hidden: [row.hidden, invisible.replaceAll("\u00ad", "")]
        .filter(Boolean)
        .join(" "),
      line: null,
      page: row.page,
      x: row.x,
    });
  }
  return { lines: result, emptyPages, dropped };
}
