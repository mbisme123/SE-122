/** What a person may change in a test case, checked like reviewed text. */
import type { Technique } from "../../../contracts/test-generation.ts";
import { TestGenerationError } from "./errors.ts";
import { maskSecrets } from "./masking.ts";
import { caseWarnings, tidy } from "./results.ts";

export type CaseFields = {
  title: string;
  preconditions: string;
  steps: readonly string[];
  testData: string;
  expected: string;
  note: string;
  technique: string;
};

// Only the sentences written by this program, so a person's note is kept.
const WARNING =
  /^(?:Cần kiểm tra lại số: (?:kết quả mong đợi có số không thấy trong dữ liệu và không kèm phép tính|phép tính ghi [\d,.-]+, đúng là [\d,.-]+|hệ thống không kiểm được phép tính|kết quả mong đợi không khớp phép tính)\.|Cần xem lại: kết quả mong đợi (?:chép nguyên câu quy tắc|trùng tên test case)\.|Đã cắt bớt vì quá dài: [^.]*\.|Đã bỏ \d+ bước sau bước 30\.)$/;

/**
 * A note without the warnings, for rows written before the two were kept
 * apart. A newer row says which part a person wrote.
 */
export const ownNote = (note: string) =>
  note
    .split("\n")
    .filter((line) => !WARNING.test(line))
    .join("\n")
    .trim();

export const hasWarning = (note: string) =>
  note.split("\n").some((line) => WARNING.test(line));

const CALCULATION = "Phép tính:";

function clean(value: string, max: number, name: string, required = false) {
  const typed = tidy(value.replace(/\r\n?/g, "\n"));
  const refused = () =>
    new TestGenerationError(
      "INVALID_INPUT",
      required
        ? `${name} không được trống và dài tối đa ${max} ký tự.`
        : `${name} dài tối đa ${max} ký tự.`,
    );
  // Before hiding secrets, so the patterns never read an oversized field.
  if (typed.length > max) throw refused();
  const text = maskSecrets(typed).text;
  if ((required && !text) || text.length > max) throw refused();
  return text;
}

export function editedCase(
  fields: CaseFields,
  context: {
    techniques: readonly Technique[];
    segmentText: string;
    ruleTexts: readonly string[];
  },
) {
  const technique = context.techniques.find((id) => id === fields.technique);
  if (!technique)
    throw new TestGenerationError(
      "INVALID_INPUT",
      "Kỹ thuật này không có trong file rules.",
    );
  const steps = fields.steps.map((step) => step.trim()).filter(Boolean);
  if (!steps.length || steps.length > 30)
    throw new TestGenerationError("INVALID_INPUT", "Cần từ 1 đến 30 bước.");
  const saved = {
    title: clean(fields.title, 300, "Tên", true),
    preconditions: clean(fields.preconditions, 2000, "Điều kiện trước"),
    steps: steps.map((step) => clean(step, 1000, "Mỗi bước", true)),
    testData: clean(fields.testData, 2000, "Dữ liệu"),
    expected: clean(fields.expected, 2000, "Kết quả mong đợi", true),
    technique,
  };
  // Kept as typed: the warnings are worked out here and added after it.
  const note = clean(fields.note, 3000, "Ghi chú");
  const warnings = caseWarnings({
    ...saved,
    calculation: note
      .split("\n")
      .filter((line) => line.startsWith(CALCULATION))
      .map((line) => line.slice(CALCULATION.length))
      .join("\n")
      .trim(),
    segmentText: context.segmentText,
    ruleTexts: context.ruleTexts,
  });
  return {
    ...saved,
    note: [note, ...warnings].filter(Boolean).join("\n"),
    ownNote: note,
  };
}
