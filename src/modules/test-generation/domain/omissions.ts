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

const sentencesOf = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(MARKER, ""))
    .flatMap((line) => line.split(/(?<=[.!?;])\s+(?=[\p{Lu}\d"“[])/u))
    // A table row whose first or last cell is empty.
    .map((sentence) => sentence.replace(/^[\s|]+|[\s|]+$/g, ""))
    .filter(Boolean);

export function omissions(
  segments: readonly { ref: string; label: string; text: string }[],
  requirements: readonly {
    segmentRef: string;
    statement: string;
    quote: string;
  }[],
): Omission[] {
  // The same line in several parts is the frame of a table, not a rule.
  const seen = new Map<string, number>();
  for (const segment of segments)
    for (const line of new Set(sentencesOf(segment.text).map(plain)))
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
    return sentencesOf(segment.text).flatMap((sentence): Omission[] => {
      const own = [...new Set(ownWords(sentence))];
      const line = plain(sentence);
      if (own.length < MIN_WORDS || label.includes(line) || seen.get(line)! > 1)
        return [];
      const missing = [
        ...new Set(numbersIn(normalizeForMatch(sentence).replace(NAMED, " "))),
      ].filter((number) => !numbers.has(number));
      const spoken = own.filter((word) => words.has(word)).length / own.length;
      return missing.length || spoken < SPOKEN
        ? [{ ref: segment.ref, sentence, numbers: missing }]
        : [];
    });
  });
}
