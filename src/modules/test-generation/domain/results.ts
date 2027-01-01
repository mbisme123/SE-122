import type {
  Technique,
  TestGenProfile,
} from "../../../contracts/test-generation.ts";
import { calculationWarning } from "./arithmetic.ts";
import { cutText, normalizeForMatch, plain } from "./text.ts";

export type RawRequirement = {
  segmentId: string;
  module: string;
  statement: string;
  quote: string;
  /** Set by the model when the requirement is about an excluded module. */
  excludedModule?: string;
};
export type RawCase = {
  requirementId: string;
  title: string;
  technique: string;
  ruleIds: string[];
  preconditions: string;
  steps: string[];
  testData: string;
  expected: string;
  note: string;
  quote: string;
  /** The sum behind a number in the expected result, if there is one. */
  calculation?: string;
};
export type AcceptedRequirement = {
  segmentRef: string;
  module: string;
  statement: string;
  quote: string;
  evidenceOk: boolean;
};
export type AcceptedCase = {
  requirementCode: string;
  title: string;
  technique: Technique;
  ruleIds: string[];
  preconditions: string;
  steps: string[];
  testData: string;
  expected: string;
  /** What is shown: the person's or model's note, then the warnings. */
  note: string;
  /** The note without the warnings. */
  ownNote: string;
  quote: string;
  evidenceOk: boolean;
};
export type Rejected = Record<string, number>;

export const OTHER_MODULE = "Khác";
const MIN_QUOTE = 8;

export const requirementKey = (
  module: string,
  statement: string,
  quote: string,
) => [plain(module), plain(statement), normalizeForMatch(quote)].join("\n");

export function quoteMatches(segmentText: string, quote: string): boolean {
  const wanted = normalizeForMatch(quote);
  return (
    wanted.length >= MIN_QUOTE &&
    normalizeForMatch(segmentText).includes(wanted)
  );
}

export const tidy = (value: string) =>
  value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\p{Cs}/gu, "\ufffd")
    .trim();

/** Cuts a value that is too long, shows it, and records which one it was. */
function fit(
  value: string,
  max: number,
  name = "",
  cuts?: Set<string>,
  marker = "…",
): string {
  const text = tidy(value);
  if (text.length <= max) return text;
  cuts?.add(name);
  return cutText(text, max - marker.length) + marker;
}

export function acceptRequirements(
  raw: readonly RawRequirement[],
  segments: readonly { ref: string; text: string }[],
  modules: readonly string[],
  profile: TestGenProfile,
  excluded: readonly string[] = [],
): { accepted: AcceptedRequirement[]; rejected: Rejected } {
  const texts = new Map(segments.map((item) => [item.ref, item.text]));
  const names = new Map(modules.map((name) => [plain(name), name]));
  const seen = new Set<string>();
  const accepted: AcceptedRequirement[] = [];
  const rejected: Rejected = {};
  const reject = (reason: string) => {
    rejected[reason] = (rejected[reason] ?? 0) + 1;
  };
  for (const item of raw) {
    const text = texts.get(item.segmentId);
    const statement = fit(
      item.statement,
      1000,
      "",
      undefined,
      " … [đã cắt vì quá dài]",
    );
    if (text === undefined) reject("unknown_segment");
    else if (!statement) reject("missing_field");
    else {
      // A quote is compared with the source, so it is cut without a marker.
      const quote = cutText(tidy(item.quote), 1000);
      const name = fit(item.module, 100);
      // A shared rule may name a module the rules say not to write for. The
      // model is wrong often enough that the sentence must name it too.
      const left = excluded.find(
        (one) =>
          plain(one) === plain(item.excludedModule ?? "") &&
          mentions(`${statement} ${quote}`, one, modules),
      );
      const moduleName =
        left ??
        (modules.length
          ? (names.get(plain(name)) ?? OTHER_MODULE)
          : name || "Chung");
      // The same sentence for another module or from other words is kept.
      const key = requirementKey(moduleName, statement, quote);
      if (seen.has(key)) {
        reject("duplicate");
        continue;
      }
      const evidenceOk = quoteMatches(text, quote);
      if (!evidenceOk && profile === "B3") {
        reject("quote_mismatch");
        continue;
      }
      seen.add(key);
      accepted.push({
        segmentRef: item.segmentId,
        module: moduleName,
        statement,
        quote,
        evidenceOk,
      });
    }
  }
  return { accepted, rejected };
}

export type CaseContext = {
  requirements: readonly { code: string; segmentRef: string }[];
  segments: readonly { ref: string; text: string }[];
  ruleIds: readonly string[];
  techniques: readonly Technique[];
  maxCasesPerRequirement: number;
  /** Used to check numbers and copied sentences. */
  ruleTexts?: readonly string[];
  /** When set, a case must name one of these rules. */
  focus?: readonly string[];
  /** Cases already written, which must not be written twice. */
  existing?: readonly (Pick<
    AcceptedCase,
    | "requirementCode"
    | "title"
    | "preconditions"
    | "testData"
    | "expected"
    | "steps"
  > & { removed?: boolean })[];
};

/** Pairs of words in a name that are common in any requirement. */
const GENERIC_PAIRS = new Set(["quan ly", "quy dinh"]);

const pairsOf = (text: string) => {
  const words = plain(text).match(/[a-z0-9]+/g) ?? [];
  return words.slice(1).map((word, i) => `${words[i]} ${word}`);
};

/** Whether a text names a module by words no wanted module shares. */
function mentions(
  text: string,
  name: string,
  wanted: readonly string[],
): boolean {
  const theirs = new Set(wanted.flatMap(pairsOf));
  const said = new Set(pairsOf(text));
  return pairsOf(name).some(
    (pair) => said.has(pair) && !theirs.has(pair) && !GENERIC_PAIRS.has(pair),
  );
}

/** An expected result must describe the situation, not recite the rule. */
function copiesRule(expected: string, rules: readonly string[]): boolean {
  const said = plain(expected).replace(/[.\s]+$/, "");
  return said.length >= 30 && rules.some((rule) => plain(rule).includes(said));
}

/** Words a model writes where it had nothing to say. */
const isPlaceholder = (text: string) =>
  /^(?:(?:test|todo|tbd|n\/a|none|null|undefined|string|placeholder|x{2,})\.?|[-._…]+)$/.test(
    plain(text),
  );

/** What a reader should look at again in one case. */
export function caseWarnings(item: {
  title: string;
  preconditions: string;
  steps: readonly string[];
  testData: string;
  expected: string;
  calculation: string;
  segmentText: string;
  ruleTexts: readonly string[];
}): string[] {
  return [
    calculationWarning({
      expected: item.expected,
      calculation: item.calculation,
      inputs: [
        item.testData,
        item.preconditions,
        ...item.steps,
        item.segmentText,
        ...item.ruleTexts,
      ].join("\n"),
    }),
    copiesRule(item.expected, item.ruleTexts)
      ? "Cần xem lại: kết quả mong đợi chép nguyên câu quy tắc."
      : "",
    // It may be a clear result, or one that says nothing to check.
    plain(item.expected) === plain(item.title)
      ? "Cần xem lại: kết quả mong đợi trùng tên test case."
      : "",
  ].filter(Boolean);
}

/** Two cases are the same when a tester would do and see the same. */
const caseContent = (item: {
  requirement: string;
  preconditions: string;
  testData: string;
  expected: string;
  steps: readonly string[];
}) =>
  [
    item.requirement,
    tidy(item.preconditions),
    item.testData,
    item.expected,
    ...item.steps,
  ]
    .map(plain)
    .join("\n");

const caseKey = (item: Parameters<typeof caseContent>[0] & { title: string }) =>
  `${plain(item.title)}\n${caseContent(item)}`;

export function acceptCases(
  raw: readonly RawCase[],
  context: CaseContext,
  profile: TestGenProfile,
): { accepted: AcceptedCase[]; rejected: Rejected } {
  const sources = new Map(
    context.requirements.map((item) => [item.code, item.segmentRef]),
  );
  const texts = new Map(context.segments.map((item) => [item.ref, item.text]));
  const rules = new Set(context.ruleIds);
  const counts = new Map<string, number>();
  const existing = (context.existing ?? []).map((item) => ({
    ...item,
    requirement: item.requirementCode,
  }));
  const seen = new Set<string>(existing.map(caseKey));
  // A deleted case does not come back just because it is named differently.
  const deleted = new Set<string>(
    existing.filter((item) => item.removed).map(caseContent),
  );
  const accepted: AcceptedCase[] = [];
  const rejected: Rejected = {};
  const reject = (reason: string) => {
    rejected[reason] = (rejected[reason] ?? 0) + 1;
  };
  for (const item of raw) {
    const segmentRef = sources.get(item.requirementId);
    const technique = context.techniques.find((id) => id === item.technique);
    const cuts = new Set<string>();
    const title = fit(item.title, 300, "tên", cuts);
    const all = item.steps.map(tidy).filter(Boolean);
    const steps = all
      .slice(0, 30)
      .map((step) => fit(step, 1000, "các bước", cuts));
    const expected = fit(item.expected, 2000, "kết quả mong đợi", cuts);
    const testData = fit(item.testData, 2000, "dữ liệu thử", cuts);
    const written = {
      requirement: item.requirementId,
      title,
      preconditions: item.preconditions,
      testData,
      expected,
      steps,
    };
    const key = caseKey(written);
    const count = counts.get(item.requirementId) ?? 0;
    if (segmentRef === undefined) reject("unknown_requirement");
    else if (!technique) reject("unknown_technique");
    else if (item.ruleIds.some((id) => !rules.has(id))) reject("unknown_rule");
    else if (
      context.focus &&
      !item.ruleIds.some((id) => context.focus!.includes(id))
    )
      reject("off_focus");
    else if (!title || !steps.length || !expected || isPlaceholder(expected))
      reject("missing_field");
    else if (seen.has(key) || deleted.has(caseContent(written)))
      reject("duplicate");
    else if (count >= context.maxCasesPerRequirement) reject("over_limit");
    else {
      const quote = cutText(tidy(item.quote), 1000);
      const evidenceOk = quoteMatches(texts.get(segmentRef) ?? "", quote);
      if (!evidenceOk && profile === "B3") {
        reject("quote_mismatch");
        continue;
      }
      seen.add(key);
      counts.set(item.requirementId, count + 1);
      const preconditions = fit(
        item.preconditions,
        2000,
        "điều kiện trước",
        cuts,
      );
      const calculation = fit(item.calculation ?? "", 500, "phép tính", cuts);
      const note = [
        fit(item.note, 2000, "ghi chú", cuts),
        calculation ? `Phép tính: ${calculation}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const lost = [
        ...caseWarnings({
          title,
          preconditions,
          steps,
          testData,
          expected,
          calculation,
          segmentText: texts.get(segmentRef) ?? "",
          ruleTexts: context.ruleTexts ?? [],
        }),
        cuts.size ? `Đã cắt bớt vì quá dài: ${[...cuts].join(", ")}.` : "",
        all.length > steps.length
          ? `Đã bỏ ${all.length - steps.length} bước sau bước 30.`
          : "",
      ];
      accepted.push({
        requirementCode: item.requirementId,
        title,
        technique,
        ruleIds: [...new Set(item.ruleIds)],
        preconditions,
        steps,
        testData,
        expected,
        note: [note, ...lost].filter(Boolean).join("\n"),
        ownNote: note,
        quote,
        evidenceOk,
      });
    }
  }
  return { accepted, rejected };
}
