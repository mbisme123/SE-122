import {
  TECHNIQUES,
  TESTGEN_LIMITS,
  type ParsedRules,
  type RuleItem,
  type RuleKind,
  type Technique,
} from "../../../contracts/test-generation.ts";
import { TestGenerationError } from "./errors.ts";
import { normalizeForMatch, plain } from "./text.ts";

const PREFIX: Record<RuleKind, string> = {
  technique: "KT",
  style: "CV",
  scope: "PV",
  exclusion: "NT",
  business: "NV",
  general: "QT",
};

const NAMES: Record<Technique, string> = {
  equivalence: "(?:phan (?:vung|lop|hoach) tuong duong|equivalence)",
  boundary: "(?:(?:phan tich )?gia tri bien|boundary)",
  decision_table: "(?:bang quyet dinh|decision table)",
  state_transition: "(?:chuyen trang thai|state transition)",
  use_case: "(?:(?:kiem thu )?(?:theo )?use[ -]?case)",
  error_guessing: "(?:doan loi|error guessing)",
};
const BLACK_BOX = /hop den|black[ -]?box/;
const WHITE_BOX = /hop trang|white[ -]?box/;

const HEADING = /^\s{0,3}#{1,6}\s+(.*)$/;
const BULLET = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+/;
const REFERENCE = /^(?:\p{L}{1,8}-\d+|\d+(?:\.\d+)+)$/u;

/**
 * A line outside the exclusion section that says not to write for a module:
 * a refusal, then "phần", "module" or "chức năng", then its name.
 */
const LEAVE_OUT =
  /^(?:(?:(?:xin |vui lòng )?(?:không|đừng|chưa|khỏi)(?: cần| phải)? (?:(?:viết|kiểm thử|test)(?: (?:test ?case|ca kiểm thử|ca test|ca))?(?: (?:cho|về))?|tạo (?:test ?case|ca kiểm thử|ca test|ca) (?:cho|về)))|bỏ qua|loại trừ) (?:phần|module|chức năng|phân hệ) (.+)$/iu;
/** With one of these words the rest of the line is not simply a name. */
const NOT_A_NAME = new Set(
  (
    "khi nếu mà trừ nhưng này đó đấy kia nào còn trên dưới sau trước mỗi " +
    "các những mọi tất không chỉ có bị quá ít nhiều hơn của trong ngoài " +
    "gì test ca trăm bằng theo như thành vào"
  ).split(" "),
);
/** Parts of a test case or of a document, which writing rules speak of. */
const FIELDS =
  /^(?:(?:ghi chú|kết quả mong đợi|điều kiện trước|dữ liệu thử|dữ liệu test|tên test|mã test|tiêu đề|(?:các )?bước|trích dẫn|mô tả|giải thích|giới thiệu|mở đầu|tóm tắt|kết luận)(?!\p{L}).*|kết quả|điều kiện|dữ liệu|tên|mã|quote)$/iu;
/** A reason or a note after the name that narrows what is left out. */
const EXCEPT = /(?<!\p{L})(?:trừ|chỉ|khi|nếu|nhưng|ngoại)(?!\p{L})/iu;

/** The module a free-text line leaves out; null when it is not clearly one. */
function leftOut(text: string): string | null {
  const line = text.normalize("NFC").replace(/[*`]/g, "").trim();
  const said = LEAVE_OUT.exec(line)?.[1];
  const tail = /(?:,? vì | \()[^]*$/u.exec(said ?? "")?.[0] ?? "";
  if (EXCEPT.test(tail)) return null;
  const name = said
    ?.slice(0, said.length - tail.length)
    .replace(/[.;!\s]+$/u, "")
    .replace(/ (?:nhé|nha|nhá|ạ|nữa)$/iu, "");
  if (!name || /[,;:.!?"“”]/u.test(name) || FIELDS.test(name)) return null;
  const words = name.toLowerCase().split(/\s+/u);
  return words.length <= 6 && !words.some((word) => NOT_A_NAME.has(word))
    ? name
    : null;
}

function sectionKind(heading: string): RuleKind {
  const title = plain(heading);
  if (/module|pham vi|scope/.test(title))
    return /\b(?:khong|ngoai|out of|exclude)/.test(title)
      ? "exclusion"
      : "scope";
  if (/ky thuat|technique/.test(title)) return "technique";
  if (/cach viet|liet ke|trinh bay|style/.test(title)) return "style";
  if (/nghiep vu|rang buoc|business/.test(title)) return "business";
  return "general";
}

function findTechniques(text: string, atStart: boolean): Technique[] {
  const value = plain(text);
  return TECHNIQUES.filter((technique) =>
    new RegExp(`${atStart ? "^" : "\\b"}${NAMES[technique]}`).test(value),
  );
}

export function parseRulesFile(text: string): ParsedRules {
  if (text.length > TESTGEN_LIMITS.rulesChars)
    throw new TestGenerationError(
      "INVALID_RULES",
      "File rules dài hơn 8.000 ký tự.",
    );
  const result: ParsedRules = {
    items: [],
    techniques: [],
    modules: [],
    excludedModules: [],
    maxCasesPerRequirement: 5,
    codePattern: "TC-{STT}",
    groupBy: "requirement",
    warnings: [],
  };
  const raw: { kind: RuleKind; text: string }[] = [];
  let kind: RuleKind = "general";
  let openBullet = false;
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const heading = HEADING.exec(line);
    if (heading) {
      kind = sectionKind(heading[1]!);
      openBullet = false;
      continue;
    }
    if (!line.trim() || line.trimStart().startsWith(">")) {
      openBullet = false;
      continue;
    }
    const bullet = BULLET.test(line);
    const value = line.replace(BULLET, "").trim();
    if (!value) continue;
    if (setting(value, result)) {
      openBullet = false;
      continue;
    }
    if (openBullet && !bullet && /^\s/.test(line)) {
      raw.at(-1)!.text += ` ${value}`;
      continue;
    }
    raw.push({ kind, text: value });
    openBullet = bullet;
  }
  if (!raw.length)
    throw new TestGenerationError(
      "INVALID_RULES",
      "File rules không có quy tắc nào.",
    );
  if (raw.length > TESTGEN_LIMITS.rulesItems)
    throw new TestGenerationError(
      "INVALID_RULES",
      "File rules có hơn 100 quy tắc.",
    );

  const counts = new Map<RuleKind, number>();
  const hasTechniqueSection = raw.some((item) => item.kind === "technique");
  for (const line of raw) {
    const excludes =
      line.kind === "exclusion" || line.kind === "technique"
        ? null
        : leftOut(line.text);
    const item = excludes
      ? { kind: "exclusion" as const, text: line.text }
      : line;
    const number = (counts.get(item.kind) ?? 0) + 1;
    counts.set(item.kind, number);
    const entry: RuleItem = {
      id: `${PREFIX[item.kind]}-${String(number).padStart(2, "0")}`,
      kind: item.kind,
      text: item.text,
      ...(excludes ? { excludes } : {}),
    };
    const named = namedTechniques(item, hasTechniqueSection);
    if (item.kind === "technique" && named[0]) entry.technique = named[0];
    result.items.push(entry);
  }
  Object.assign(result, derive(result.items));
  if (result.techniques.length === TECHNIQUES.length) {
    if (
      !result.items.some(
        (item) => namedTechniques(item, hasTechniqueSection)[0],
      ) &&
      !raw.some((item) => BLACK_BOX.test(plain(item.text)))
    )
      result.warnings.push(
        "File rules không nêu kỹ thuật nào nên dùng cả sáu kỹ thuật hộp đen.",
      );
  }
  if (raw.some((item) => WHITE_BOX.test(plain(item.text))))
    result.warnings.push("Chưa hỗ trợ kiểm thử hộp trắng.");
  return result;
}

function namedTechniques(
  item: { kind: RuleKind; text: string },
  hasTechniqueSection: boolean,
): Technique[] {
  if (item.kind === "technique") return findTechniques(item.text, true);
  if (hasTechniqueSection || item.kind === "scope") return [];
  return item.kind === "exclusion" ? [] : findTechniques(item.text, false);
}

/** Everything the program takes from the rule lines themselves. */
function derive(items: readonly RuleItem[]) {
  const hasTechniqueSection = items.some((item) => item.kind === "technique");
  const found = new Set(
    items.flatMap((item) => namedTechniques(item, hasTechniqueSection)),
  );
  const chosen = TECHNIQUES.filter((technique) => found.has(technique));
  return {
    techniques: chosen.length ? chosen : [...TECHNIQUES],
    modules: items
      .filter((item) => item.kind === "scope")
      .map((item) => scopeModule(item.text)),
    excludedModules: items
      .filter((item) => item.kind === "exclusion")
      .map((item) => item.excludes ?? item.text),
  };
}

/** The rules without the quarantined lines and everything drawn from them. */
export function effectiveRules(
  rules: ParsedRules,
  quarantinedIds: readonly string[],
): ParsedRules {
  const items = rules.items.filter((item) => !quarantinedIds.includes(item.id));
  return { ...rules, items, ...derive(items) };
}

/** A module name without "Module" or "Chức năng" in front, "và" or signs. */
const moduleKey = (name: string) =>
  plain(
    name
      .normalize("NFC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      .replace(/^(?:(?:module|phần|chức năng|phân hệ) )+/u, "")
      .replace(/ và(?= )/gu, ""),
  );

/**
 * Whether a requirement's module is one the rules say not to write for. The
 * model may name it a little differently: a longer name counts when it begins
 * with an excluded name of three words or more.
 */
export const isExcludedModule = (excluded: readonly string[], module: string) =>
  excluded.some((name) => {
    if (plain(name) === plain(module)) return true;
    const [wanted, said] = [moduleKey(name), moduleKey(module)];
    return (
      !!wanted &&
      (said === wanted ||
        (wanted.split(" ").length >= 3 && said.startsWith(`${wanted} `)))
    );
  });

/** An exclusion line may name section codes like a scope line does. */
export const moduleOf = (text: string) => scopeModule(text);

/** The three lines the program reads itself. */
function setting(value: string, result: ParsedRules): boolean {
  const separator = value.indexOf(":");
  if (separator < 0) return false;
  const key = plain(value.slice(0, separator)).replaceAll("*", "");
  const rest = value
    .slice(separator + 1)
    .replace(/[`*]/g, "")
    .trim();
  if (key === "ma test case") {
    let pattern = rest.slice(0, 80);
    if (!pattern.includes("{STT}")) {
      pattern = `${pattern || "TC"}-{STT}`;
      result.warnings.push(
        "Mẫu mã test case thiếu {STT} nên đã thêm vào cuối.",
      );
    }
    result.codePattern = pattern;
    return true;
  }
  if (key === "liet ke theo") {
    const group = plain(rest);
    if (group.startsWith("module")) result.groupBy = "module";
    else if (/^(ky thuat|technique)/.test(group)) result.groupBy = "technique";
    else if (/^(yeu cau|requirement)/.test(group))
      result.groupBy = "requirement";
    else result.warnings.push('Không hiểu cách liệt kê, dùng "yêu cầu".');
    return true;
  }
  if (/^so test case toi da( cho)? moi yeu cau$/.test(key)) {
    const count = Number(rest);
    if (Number.isInteger(count) && count >= 1 && count <= 8)
      result.maxCasesPerRequirement = count;
    else
      result.warnings.push(
        "Số test case tối đa phải từ 1 đến 8, dùng mặc định 5.",
      );
    return true;
  }
  return false;
}

function scopeModule(text: string): { name: string; refs: string[] } {
  const separator = text.lastIndexOf(":");
  if (separator > 0) {
    const refs = text
      .slice(separator + 1)
      .split(/[,;]/)
      .map((ref) => normalizeForMatch(ref).replace(/\.$/, ""))
      .filter(Boolean);
    if (refs.length && refs.every((ref) => REFERENCE.test(ref)))
      return { name: text.slice(0, separator).trim(), refs };
  }
  return { name: text, refs: [] };
}
