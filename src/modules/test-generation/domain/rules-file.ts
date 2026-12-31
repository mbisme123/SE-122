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
  const found = new Set<Technique>();
  for (const item of raw) {
    const number = (counts.get(item.kind) ?? 0) + 1;
    counts.set(item.kind, number);
    const entry: RuleItem = {
      id: `${PREFIX[item.kind]}-${String(number).padStart(2, "0")}`,
      kind: item.kind,
      text: item.text,
    };
    const named =
      item.kind === "technique"
        ? findTechniques(item.text, true)
        : !hasTechniqueSection &&
            item.kind !== "scope" &&
            item.kind !== "exclusion"
          ? findTechniques(item.text, false)
          : [];
    for (const technique of named) found.add(technique);
    if (item.kind === "technique" && named[0]) entry.technique = named[0];
    result.items.push(entry);
    if (item.kind === "scope") result.modules.push(scopeModule(item.text));
    if (item.kind === "exclusion") result.excludedModules.push(item.text);
  }

  result.techniques = TECHNIQUES.filter((technique) => found.has(technique));
  if (!result.techniques.length) {
    result.techniques = [...TECHNIQUES];
    if (!raw.some((item) => BLACK_BOX.test(plain(item.text))))
      result.warnings.push(
        "File rules không nêu kỹ thuật nào nên dùng cả sáu kỹ thuật hộp đen.",
      );
  }
  if (raw.some((item) => WHITE_BOX.test(plain(item.text))))
    result.warnings.push("Chưa hỗ trợ kiểm thử hộp trắng.");
  return result;
}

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
