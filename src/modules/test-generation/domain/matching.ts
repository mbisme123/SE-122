/**
 * Which requirements a rule is about, which of a rule's limits no case tries,
 * and which requirements say nearly the same thing. Plain word matching, so it
 * works for any rules file and costs no AI call; it can miss, never invents.
 */
import { numbersIn } from "./arithmetic.ts";
import { plain } from "./text.ts";

export const RULE_PREFIX = "rule:";

type Rule = { id: string; text: string };
type Requirement = {
  code: string;
  module: string;
  statement: string;
  quote: string;
};

/** Words too common in Vietnamese requirements to say what one is about. */
const COMMON = new Set(
  (
    "va hoac cua cho cac mot la duoc phai khi thi co khong trong voi de tu " +
    "den neu sau truoc moi nhung da se bi do he thong nguoi dung chuc nang"
  ).split(" "),
);

const words = (text: string) => plain(text).match(/[a-z0-9]+/g) ?? [];

/** The words that say what a text is about: no common words, no numbers. */
export const ownWords = (text: string) =>
  words(text).filter((word) => !COMMON.has(word) && !/^\d+$/.test(word));

function features(text: string) {
  const all = words(text);
  const single = new Set(ownWords(text));
  const pairs = new Set<string>();
  for (let i = 1; i < all.length; i++)
    if (!(COMMON.has(all[i - 1]!) && COMMON.has(all[i]!)))
      pairs.add(`${all[i - 1]} ${all[i]}`);
  return { single, pairs, numbers: new Set(numbersIn(text)) };
}

/** Names written in capitals, such as ZIP or CSV. */
const namesIn = (text: string) =>
  text.match(/(?<![\p{L}\d])[A-Z]{2,}(?![\p{L}\d])/gu) ?? [];

/** Share of a rule's own words and word pairs a requirement must repeat. */
const ABOUT = { words: 0.45, pairs: 0.25 };

/**
 * For each rule, the requirements that are about it, the closest first. Measured
 * against the rule's own words, so it does not depend on how many requirements
 * there are.
 */
function matches(rules: readonly Rule[], requirements: readonly Requirement[]) {
  const needs = requirements.map((r) => {
    const text = `${r.module}\n${r.statement}\n${r.quote}`;
    return { code: r.code, names: new Set(namesIn(text)), ...features(text) };
  });
  return rules.map((rule) => {
    const wanted = features(rule.text);
    const share = (mine: Set<string>, theirs: Set<string>) =>
      mine.size ? [...mine].filter((t) => theirs.has(t)).length / mine.size : 0;
    return {
      id: rule.id,
      about: needs
        .map((need) => {
          const words = share(wanted.single, need.single);
          const pairs = share(wanted.pairs, need.pairs);
          return {
            code: need.code,
            enough:
              words >= ABOUT.words &&
              pairs >= ABOUT.pairs &&
              // A rule about ZIP files is not about a CSV file.
              namesIn(rule.text).every((name) => need.names.has(name)),
            score: words + 2 * pairs + share(wanted.numbers, need.numbers),
          };
        })
        .filter((match) => match.enough)
        .sort((a, b) => b.score - a.score),
    };
  });
}

const HINTS = 3;

/** For each requirement, the rules that are clearly about it. */
export function relatedRules(
  rules: readonly Rule[],
  requirements: readonly Requirement[],
): Map<string, string[]> {
  const found = new Map(
    requirements.map((r) => [r.code, [] as { id: string; score: number }[]]),
  );
  for (const rule of matches(rules, requirements))
    for (const match of rule.about)
      found.get(match.code)!.push({ id: rule.id, score: match.score });
  return new Map(
    [...found].map(([code, list]) => [
      code,
      list
        .sort((a, b) => b.score - a.score)
        .slice(0, HINTS)
        .map((item) => item.id),
    ]),
  );
}

export type RuleGap = {
  ruleId: string;
  /** false: no case names this rule at all. */
  used: boolean;
  /** Limits of the rule that no case naming it tries. */
  missingNumbers: string[];
};

const CLOCK = /\b\d{1,2}:\d{2}(?::\d{2})?\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b/g;
/** Class names and codes, such as 10A1, H01 or HS-001: no value is tried. */
const CODE =
  /(?<![\p{L}\d])(?:\p{L}+[-_]?\d[\p{L}\d_-]*|\d+\p{Lu}(?!\p{Ll})\d*)/gu;
/** Words after a number that are not what it counts. */
const NOT_UNIT = new Set("va hoac den toi thi la van khi truoc sau".split(" "));

/** A rule's numbers, each with the word it counts, such as "30" and "phut". */
function limits(text: string): { number: string; unit: string }[] {
  const found = new Map<string, string>();
  for (const [, written, next] of plain(text.replace(CLOCK, " ")).matchAll(
    /(\d+(?:[.,]\d+)*)(?:\s*([a-z]+))?/g,
  ))
    for (const number of numbersIn(written!))
      if (!found.has(number))
        found.set(number, next && !NOT_UNIT.has(next) ? next : "");
  return [...found].map(([number, unit]) => ({ number, unit }));
}

export function ruleGaps(
  rules: readonly Rule[],
  cases: readonly {
    ruleIds: readonly string[];
    title: string;
    preconditions: string;
    steps: readonly string[];
    testData: string;
    expected: string;
    note: string;
  }[],
): RuleGap[] {
  return rules.flatMap((rule): RuleGap[] => {
    const citing = cases.filter((item) => item.ruleIds.includes(rule.id));
    if (!citing.length)
      return [{ ruleId: rule.id, used: false, missingNumbers: [] }];
    // What was put in, not what came out: a result may only recite the rule.
    const tried = citing.map((item) => {
      const text = [
        item.title,
        item.preconditions,
        ...item.steps,
        item.testData,
        ...item.note.split("\n").filter((l) => l.startsWith("Phép tính:")),
      ]
        .join("\n")
        .replace(CLOCK, " ")
        .replace(CODE, " ")
        // "64KiB" is a number and its unit.
        .replace(/(\d)(?=\p{L})/gu, "$1 ");
      return {
        numbers: new Set(numbersIn(text)),
        words: new Set(words(text)),
      };
    });
    const missing = limits(rule.text)
      .filter(
        ({ number, unit }) =>
          !tried.some(
            (item) =>
              item.numbers.has(number) && (!unit || item.words.has(unit)),
          ),
      )
      .map(({ number }) => number.replace(".", ","));
    return missing.length
      ? [{ ruleId: rule.id, used: true, missingNumbers: missing }]
      : [];
  });
}

const PER_RULE = 2;
const PER_BATCH = { rules: 2, requirements: 3 };

/**
 * Batches that ask again for the rules still short of cases: a few related
 * requirements, then the rules marked with their prefix. A rule that cases
 * already name is asked for with the requirements of those cases.
 */
export function planSupplement(
  rules: readonly Rule[],
  requirements: readonly Requirement[],
  citing: ReadonlyMap<string, readonly string[]> = new Map(),
): { batches: string[][]; skipped: string[] } {
  const groups: { codes: Set<string>; rules: string[] }[] = [];
  const skipped: string[] = [];
  const known = new Set(requirements.map((r) => r.code));
  for (const row of matches(rules, requirements)) {
    const named = (citing.get(row.id) ?? []).filter((code) => known.has(code));
    const codes = [
      ...new Set(named.length ? named : row.about.map((match) => match.code)),
    ].slice(0, PER_RULE);
    if (!codes.length) {
      skipped.push(row.id);
      continue;
    }
    const group = groups.find(
      (g) =>
        g.rules.length < PER_BATCH.rules &&
        new Set([...g.codes, ...codes]).size <= PER_BATCH.requirements,
    );
    if (group) {
      codes.forEach((code) => group.codes.add(code));
      group.rules.push(row.id);
    } else groups.push({ codes: new Set(codes), rules: [row.id] });
  }
  return {
    batches: groups.map((g) => [
      ...g.codes,
      ...g.rules.map((id) => RULE_PREFIX + id),
    ]),
    skipped,
  };
}

// Rows of one table share their wording; 0.6 flagged different features.
const ALIKE = 0.75;

/** Maps a requirement to the earlier one it nearly repeats. */
export function similarRequirements(
  requirements: readonly Requirement[],
): Map<string, string> {
  const seen: { code: string; words: Set<string>; numbers: string }[] = [];
  const found = new Map<string, string>();
  for (const item of requirements) {
    const mine = {
      code: item.code,
      words: features(item.statement).single,
      numbers: numbersIn(item.statement).sort().join(" "),
    };
    for (const number of numbersIn(item.statement)) mine.words.add(number);
    const twin = seen.find((other) => {
      // Two limits that differ are two requirements, however alike the words.
      if (other.numbers !== mine.numbers) return false;
      let shared = 0;
      for (const word of mine.words) if (other.words.has(word)) shared++;
      const all = mine.words.size + other.words.size - shared;
      return all > 0 && shared / all >= ALIKE;
    });
    if (twin) found.set(item.code, twin.code);
    else seen.push(mine);
  }
  return found;
}
