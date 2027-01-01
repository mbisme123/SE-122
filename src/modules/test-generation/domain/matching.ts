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

function features(text: string) {
  const all = words(text);
  const single = new Set(
    all.filter((word) => !COMMON.has(word) && !/^\d+$/.test(word)),
  );
  const pairs = new Set<string>();
  for (let i = 1; i < all.length; i++)
    if (!(COMMON.has(all[i - 1]!) && COMMON.has(all[i]!)))
      pairs.add(`${all[i - 1]} ${all[i]}`);
  return { single, pairs, numbers: new Set(numbersIn(text)) };
}

/** How strongly each rule and requirement share uncommon words. */
function scores(rules: readonly Rule[], requirements: readonly Requirement[]) {
  const needs = requirements.map((r) => ({
    code: r.code,
    ...features(`${r.module}\n${r.statement}\n${r.quote}`),
  }));
  const frequency = new Map<string, number>();
  for (const need of needs)
    for (const term of [...need.single, ...need.pairs])
      frequency.set(term, (frequency.get(term) ?? 0) + 1);
  const usual = Math.max(3, needs.length * 0.2);
  const weight = (term: string) =>
    Math.log(1 + needs.length / (frequency.get(term) ?? 1));

  return rules.map((rule) => {
    const wanted = features(rule.text);
    return {
      id: rule.id,
      matches: needs.map((need) => {
        const shared = (mine: Set<string>, theirs: Set<string>) =>
          [...mine].filter((term) => theirs.has(term));
        const uncommon = (term: string) => frequency.get(term)! <= usual;
        const pairs = shared(wanted.pairs, need.pairs).filter(uncommon);
        const single = shared(wanted.single, need.single).filter(uncommon);
        const numbers = shared(wanted.numbers, need.numbers);
        return {
          code: need.code,
          score:
            [...pairs, ...single].reduce((sum, t) => sum + weight(t), 0) +
            2 * numbers.length,
          strong: pairs.length >= 2 || (pairs.length > 0 && numbers.length > 0),
          possible: pairs.length > 0 || single.length >= 2,
        };
      }),
    };
  });
}

const HINTS = 3;

/** For each requirement, the rules that are clearly about it. */
export function relatedRules(
  rules: readonly Rule[],
  requirements: readonly Requirement[],
): Map<string, string[]> {
  const table = scores(rules, requirements);
  return new Map(
    requirements.map((r, index) => [
      r.code,
      table
        .map((row) => ({ id: row.id, ...row.matches[index]! }))
        .filter((match) => match.strong)
        .sort((a, b) => b.score - a.score)
        .slice(0, HINTS)
        .map((match) => match.id),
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
        .replace(CLOCK, " ");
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
 * requirements, then the rules marked with their prefix.
 */
export function planSupplement(
  rules: readonly Rule[],
  requirements: readonly Requirement[],
): { batches: string[][]; skipped: string[] } {
  const groups: { codes: Set<string>; rules: string[] }[] = [];
  const skipped: string[] = [];
  for (const row of scores(rules, requirements)) {
    const codes = row.matches
      .filter((match) => match.possible)
      .sort((a, b) => b.score - a.score)
      .slice(0, PER_RULE)
      .map((match) => match.code);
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

const ALIKE = 0.6;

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
