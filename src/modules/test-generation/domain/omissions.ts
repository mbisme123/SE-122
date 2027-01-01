/**
 * Sentences of a chosen part that no requirement speaks of. The model may drop
 * one by mistake or because the document asked it to, and then nothing later
 * misses it. Plain word matching: it costs no AI call, and can miss or report
 * too much, so it only points a reader at the sentence.
 */
import { numbersIn } from "./arithmetic.ts";
import { ownWords } from "./matching.ts";
import { normalizeForMatch, plain } from "./text.ts";

export type Omission = {
  ref: string;
  sentence: string;
  /** Numbers of the sentence that no requirement mentions. */
  numbers: string[];
};

/** Share of a sentence's own words the requirements must repeat. */
const SPOKEN = 0.5;
/** A heading or a label has fewer words than this. */
const MIN_WORDS = 4;

/** "1. ", "- " or "BR-01: " in front of a line is not part of what it says. */
const MARKER = /^\s*(?:[-*•+]|\(?\d+(?:\.\d+)*[.)]|[a-zđ][.)])\s+/iu;
/** Names of things, such as UC-02 or BR-3, are not limits. */
const NAMED = /(?<![\p{L}\d])\p{L}+[-_.]?\d[\p{L}\d._-]*/gu;

/** "Hình 6. " in front of a picture or table title. */
const CAPTION =
  /^(?:hình|bảng|sơ đồ|biểu đồ|figure|table)\s+\d+(?:[.-]\d+)*\s*[.:]\s*/iu;
/** Rows of a use case that say who and when rather than what happens. */
const LABEL =
  /^(?:tác nhân(?: chính| phụ)?|actors?|(?:sự kiện )?kích hoạt|triggers?|tiền điều kiện|điều kiện tiên quyết|điều kiện trước|pre-?conditions?)(?!\p{L})/iu;
/** A label is set apart from its cell; "Kích hoạt thẻ" is only a verb. */
const CELL = /^(?:\s*[:|]|\s+(?=[\p{Lu}\d"“(]))\s*/u;
/** With one of these words such a row names a limit, a right or a state. */
const LIMITING =
  /(?<!\p{L})(?:không|chưa|chỉ|phải|còn|quá|dưới|tối đa|tối thiểu|ít nhất|nhiều nhất|duy nhất|bắt buộc|hết hạn|quyền|vai trò|trạng thái|được phép|được phân công|hoạt động|của chính|only|not|at most|at least)(?!\p{L})/iu;
/** No row of a table or list ends so, however short its line. */
const OPEN = /(?:[,/]|(?<!\p{L})(?:và|hoặc|của))$/iu;
/** These do too at the margin; "hiện tại" is a word of its own. */
const GOES_ON =
  /(?<!\p{L})(?:(?<!hiện )tại|ở|cho|với|từ|đến|là|theo|bằng|trong|khi|nếu|thì)$/iu;
/** "BR-01 ..." opens a rule of its own. */
const CODED = /^\p{L}{1,8}[-\u2010\u2011]\d/u;
/** A line this much of the widest one reached the margin. */
const FULL = 0.8;

/** A PDF breaks a sentence wherever the printed line ends. */
function unwrap(lines: readonly string[]): string[] {
  const widest = Math.max(...lines.map((line) => line.trim().length));
  const whole: string[] = [];
  let printed = 0;
  for (const line of lines) {
    const before = (whole.at(-1)?.trim() ?? "").normalize("NFC");
    const here = line.trim();
    const goesOn =
      OPEN.test(before) ||
      (printed >= FULL * widest &&
        (/^[\p{Ll}\d(]/u.test(here) || GOES_ON.test(before)));
    if (
      goesOn &&
      here &&
      !/[.!?;:…]$/u.test(before) &&
      !before.includes("|") &&
      !here.includes("|") &&
      !MARKER.test(line) &&
      !CODED.test(here)
    )
      whole[whole.length - 1] = `${before} ${here}`;
    else whole.push(line);
    printed = here.length;
  }
  return whole;
}

const sentencesOf = (text: string, wrapped: boolean) =>
  (wrapped ? unwrap(text.split("\n")) : text.split("\n"))
    .map((line) => line.replace(MARKER, ""))
    .flatMap((line) =>
      CAPTION.test(line.normalize("NFC"))
        ? [line]
        : line.split(/(?<=[.!?;])\s+(?=[\p{Lu}\d"“[])/u),
    )
    // A table row whose first or last cell is empty.
    .map((sentence) => sentence.replace(/^[\s|]+|[\s|]+$/g, ""))
    .filter(Boolean);

/** What a sentence says apart from its caption number or row label. */
function partsOf(sentence: string) {
  const text = sentence.normalize("NFC");
  const caption = CAPTION.exec(text)?.[0];
  if (caption !== undefined)
    return { rest: text.slice(caption.length), context: true, row: false };
  const label = LABEL.exec(text)?.[0] ?? "";
  const cell = label ? CELL.exec(text.slice(label.length))?.[0] : undefined;
  return cell === undefined
    ? { rest: text, context: false, row: false }
    : {
        rest: text.slice(label.length + cell.length),
        context: true,
        row: true,
      };
}

export function omissions(
  segments: readonly {
    ref: string;
    label: string;
    text: string;
    /** Set for a PDF, whose lines end where the page ends them. */
    page?: number | null;
  }[],
  requirements: readonly {
    segmentRef: string;
    statement: string;
    quote: string;
  }[],
): Omission[] {
  // The same line in several parts is the frame of a table, not a rule.
  const seen = new Map<string, number>();
  for (const segment of segments)
    for (const line of new Set(
      sentencesOf(segment.text, segment.page != null).map(plain),
    ))
      seen.set(line, (seen.get(line) ?? 0) + 1);
  return segments.flatMap((segment) => {
    const said = requirements
      .filter((item) => item.segmentRef === segment.ref)
      .map((item) => `${item.statement}\n${item.quote}`)
      .join("\n");
    // A part without any requirement is already reported as a whole.
    if (!said) return [];
    const words = new Set(ownWords(said));
    const numbers = new Set(numbersIn(said));
    const label = plain(segment.label);
    const sentences = sentencesOf(segment.text, segment.page != null);
    return sentences.flatMap((sentence): Omission[] => {
      const line = plain(sentence);
      if (
        new Set(ownWords(sentence)).size < MIN_WORDS ||
        label.includes(line) ||
        seen.get(line)! > 1
      )
        return [];
      const { rest, context, row } = partsOf(sentence);
      const missing = [
        ...new Set(numbersIn(normalizeForMatch(rest).replace(NAMED, " "))),
      ].filter((number) => !numbers.has(number));
      // Who, when and picture titles are not behaviour, unless they limit it.
      if (context && !missing.length && !(row && LIMITING.test(rest)))
        return [];
      const own = [...new Set(ownWords(rest))];
      const spoken = own.filter((word) => words.has(word)).length;
      return missing.length || spoken < SPOKEN * own.length
        ? [{ ref: segment.ref, sentence, numbers: missing }]
        : [];
    });
  });
}
