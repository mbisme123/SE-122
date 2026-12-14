import { createHash } from "node:crypto";
import {
  GRADEBOOK_SCHOOL_YEAR,
  GRADE_CSV_HEADERS,
  GRADE_CSV_MAX_ROWS,
  GRADE_IDEMPOTENCY_KEY_RE,
  GRADE_SCORE_FIELDS,
  SUBJECT_CODES,
  type GradeScoreField,
  type GradeScorePatch,
  type GradeScores,
  type SubjectCode,
  type Term,
} from "../../../contracts/grades.ts";
import { normalizeStudentCode } from "../../../contracts/students.ts";
import { GradesError } from "./errors.ts";

const SCORE_TEXT_RE = /^(?:10(?:\.0{1,2})?|[0-9](?:\.[0-9]{1,2})?)$/;
const THOUSANDTHS_TEXT_RE = /^(?:10(?:\.0{1,3})?|[0-9](?:\.[0-9]{1,3})?)$/;

export function normalizeScoreToHundredths(raw: number | string): number {
  let normalizedText: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0 || raw > 10) {
      throw new GradesError(
        "INVALID_SCORE",
        "Điểm phải nằm trong khoảng từ 0 đến 10 và tối đa 2 chữ số thập phân.",
      );
    }
    const rounded = Math.round(raw * 100);
    if (Math.abs(raw * 100 - rounded) > 1e-9) {
      throw new GradesError(
        "INVALID_SCORE",
        "Điểm chỉ được có tối đa 2 chữ số thập phân.",
      );
    }
    return rounded;
  }
  if (typeof raw === "string") {
    normalizedText = raw.trim();
    if (!SCORE_TEXT_RE.test(normalizedText)) {
      throw new GradesError(
        "INVALID_SCORE",
        "Điểm phải từ 0 đến 10, dùng dấu chấm thập phân và tối đa 2 chữ số thập phân.",
      );
    }
    const parts = normalizedText.split(".");
    const whole = Number.parseInt(parts[0]!, 10);
    const frac = (parts[1] ?? "").padEnd(2, "0");
    return whole * 100 + Number.parseInt(frac, 10);
  }
  throw new GradesError(
    "INVALID_SCORE",
    "Giá trị điểm không hợp lệ.",
  );
}

export function hundredthsToScore(hundredths: number): number {
  return hundredths / 100;
}

export function roundHalfUpThousandthsToHundredths(thousandths: number): number {
  return Math.floor((thousandths + 5) / 10);
}

export function formatScoreTwoDecimals(score: number | null): string | null {
  if (score === null) return null;
  return score.toFixed(2);
}

export function calculateSubjectTotalThousandths(
  scores: GradeScores,
): number | null {
  if (
    scores.oral === null ||
    scores.quiz15m === null ||
    scores.midterm === null ||
    scores.final === null
  ) {
    return null;
  }
  const oralH = normalizeScoreToHundredths(scores.oral);
  const quiz15mH = normalizeScoreToHundredths(scores.quiz15m);
  const midtermH = normalizeScoreToHundredths(scores.midterm);
  const finalH = normalizeScoreToHundredths(scores.final);
  return oralH + quiz15mH + 3 * midtermH + 5 * finalH;
}

export function calculateSubjectTotal(scores: GradeScores): number | null {
  const thousandths = calculateSubjectTotalThousandths(scores);
  if (thousandths === null) return null;
  return roundHalfUpThousandthsToHundredths(thousandths) / 100;
}

export function calculateTermTotalFromThousandths(
  totals: Record<SubjectCode, number | null>,
): { sumThousandths: number; hundredths: number; total: number } | null {
  let sumThousandths = 0;
  for (const subject of SUBJECT_CODES) {
    const val = totals[subject];
    if (val === null || val === undefined) {
      return null;
    }
    if (!Number.isInteger(val) || val < 0 || val > 10000) {
      throw new GradesError(
        "INVALID_SCORE",
        "Tổng kết môn dạng phần nghìn không hợp lệ.",
      );
    }
    sumThousandths += val;
  }
  // Exact half-up division of sumThousandths / 60 to integer hundredths:
  // floor((S + 30) / 60)
  const hundredths = Math.floor((sumThousandths + 30) / 60);
  return {
    sumThousandths,
    hundredths,
    total: hundredths / 100,
  };
}

function normalizeTotalToThousandths(raw: number): number {
  if (!Number.isFinite(raw) || raw < 0 || raw > 10) {
    throw new GradesError(
      "INVALID_SCORE",
      "Tổng kết môn phải nằm trong khoảng từ 0 đến 10.",
    );
  }
  const fixed = raw.toFixed(3);
  if (!THOUSANDTHS_TEXT_RE.test(fixed) || Math.abs(raw * 1000 - Math.round(raw * 1000)) > 1e-7) {
    throw new GradesError(
      "INVALID_SCORE",
      "Tổng kết môn không hợp lệ.",
    );
  }
  return Math.round(raw * 1000);
}

export function calculateTermTotal(
  totals: Record<SubjectCode, number | null>,
): number | null {
  const thousandthsRecord = {} as Record<SubjectCode, number | null>;
  for (const subject of SUBJECT_CODES) {
    const val = totals[subject];
    if (val === null || val === undefined) {
      return null;
    }
    thousandthsRecord[subject] = normalizeTotalToThousandths(val);
  }
  const result = calculateTermTotalFromThousandths(thousandthsRecord);
  return result ? result.total : null;
}

export function parseSubjectCode(raw: unknown): SubjectCode {
  if (
    typeof raw !== "string" ||
    !(SUBJECT_CODES as readonly string[]).includes(raw)
  ) {
    throw new GradesError(
      "INVALID_REQUEST",
      "Mã môn học không hợp lệ.",
      { subject: "Mã môn học phải là một trong 6 môn quy định." },
    );
  }
  return raw as SubjectCode;
}

export function parseTerm(raw: unknown): Term {
  if (raw === 1 || raw === "1") return 1;
  if (raw === 2 || raw === "2") return 2;
  throw new GradesError(
    "INVALID_TERM",
    "Học kỳ không hợp lệ. Chỉ hỗ trợ học kỳ 1 hoặc 2.",
    { term: "Học kỳ phải là 1 hoặc 2." },
  );
}

export function parseTranscriptQueryParams(searchParams: URLSearchParams): Term {
  for (const key of searchParams.keys()) {
    if (key !== "term") {
      throw new GradesError(
        "INVALID_REQUEST",
        "Tham số truy vấn không hợp lệ.",
      );
    }
  }
  const values = searchParams.getAll("term");
  if (values.length === 0) {
    return 1;
  }
  if (values.length > 1) {
    throw new GradesError(
      "INVALID_TERM",
      "Chỉ được truyền một tham số học kỳ (1 hoặc 2).",
      { term: "Không được lặp tham số term." },
    );
  }
  return parseTerm(values[0]);
}

export function parseSchoolYear(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") {
    return GRADEBOOK_SCHOOL_YEAR;
  }
  if (typeof raw !== "string" || raw.trim() !== GRADEBOOK_SCHOOL_YEAR) {
    throw new GradesError(
      "INVALID_REQUEST",
      `Năm học không hợp lệ. Hệ thống hiện chỉ mở ${GRADEBOOK_SCHOOL_YEAR}.`,
      { schoolYear: `Chỉ hỗ trợ năm học ${GRADEBOOK_SCHOOL_YEAR}.` },
    );
  }
  return GRADEBOOK_SCHOOL_YEAR;
}

export function parseScoreField(raw: unknown): GradeScoreField {
  if (
    typeof raw !== "string" ||
    !(GRADE_SCORE_FIELDS as readonly string[]).includes(raw)
  ) {
    throw new GradesError(
      "INVALID_REQUEST",
      "Cột điểm không hợp lệ.",
      { field: "Cột điểm phải là oral, quiz15m, midterm hoặc final." },
    );
  }
  return raw as GradeScoreField;
}

export function normalizeVoidReason(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new GradesError(
      "INVALID_REQUEST",
      "Lý do hủy hiệu lực điểm là bắt buộc.",
      { reason: "Vui lòng nhập lý do hủy điểm." },
    );
  }
  const normalized = raw.normalize("NFC").trim();
  if (
    normalized.length < 1 ||
    normalized.length > 500 ||
    /[\u0000-\u001f\u007f]/.test(normalized)
  ) {
    throw new GradesError(
      "INVALID_REQUEST",
      "Lý do hủy điểm phải dài từ 1 đến 500 ký tự hợp lệ.",
      { reason: "Lý do hủy điểm phải từ 1 đến 500 ký tự và không chứa ký tự điều khiển." },
    );
  }
  return normalized;
}

export function parseIdempotencyKey(raw: unknown): string {
  if (typeof raw !== "string" || !GRADE_IDEMPOTENCY_KEY_RE.test(raw)) {
    throw new GradesError(
      "INVALID_REQUEST",
      "Thiếu hoặc sai định dạng khóa Idempotency-Key.",
    );
  }
  return raw;
}

export function validateGradeScorePatch(
  raw: unknown,
): { patchHundredths: Partial<Record<GradeScoreField, number>>; scores: GradeScorePatch } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new GradesError(
      "INVALID_REQUEST",
      "Dữ liệu điểm gửi lên không hợp lệ.",
    );
  }
  const record = raw as Record<string, unknown>;
  const fieldErrors: Record<string, string> = {};
  const patchHundredths: Partial<Record<GradeScoreField, number>> = {};
  const scores: GradeScorePatch = {};

  for (const key of Object.keys(record)) {
    if (key === "subject" || key === "subjectCode") {
      throw new GradesError(
        "SUBJECT_OVERRIDE_FORBIDDEN",
        "Không được chỉ định môn học trong yêu cầu ghi điểm; môn học được xác định từ phân công của phiên đăng nhập.",
        { [key]: "Trường môn học không được phép gửi lên." },
      );
    }
    if (!(GRADE_SCORE_FIELDS as readonly string[]).includes(key)) {
      throw new GradesError(
        "INVALID_REQUEST",
        `Trường "${key}" không hợp lệ trong danh sách điểm.`,
        { [key]: "Trường không hợp lệ." },
      );
    }
    const field = key as GradeScoreField;
    const val = record[key];
    if (val === undefined) continue;
    if (typeof val !== "number" && typeof val !== "string") {
      fieldErrors[field] = "Điểm phải là số từ 0 đến 10.";
      continue;
    }
    try {
      const hundredths = normalizeScoreToHundredths(val);
      patchHundredths[field] = hundredths;
      scores[field] = hundredthsToScore(hundredths);
    } catch (err) {
      fieldErrors[field] =
        err instanceof GradesError ? err.message : "Điểm không hợp lệ.";
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new GradesError(
      "INVALID_SCORE",
      "Có cột điểm không hợp lệ.",
      fieldErrors,
    );
  }

  if (Object.keys(patchHundredths).length === 0) {
    throw new GradesError(
      "INVALID_REQUEST",
      "Cần gửi ít nhất một cột điểm để lưu.",
    );
  }

  return { patchHundredths, scores };
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    if (obj[key] !== undefined) {
      sorted[key] = canonicalizeValue(obj[key]);
    }
  }
  return sorted;
}

export function canonicalJsonSha256(value: unknown): string {
  const serialized = JSON.stringify(canonicalizeValue(value));
  return createHash("sha256").update(serialized, "utf8").digest("hex");
}

export interface ParsedGradeCsvRow {
  rowNumber: number;
  studentCode: string;
  scores: GradeScorePatch;
  errorCode: string | null;
  errorMessage: string | null;
}

export function parseGradeCsvRecords(records: string[][]): {
  fatalError: string | null;
  rows: ParsedGradeCsvRow[];
} {
  if (records.length === 0) {
    return {
      fatalError: "Tệp CSV điểm không có dòng tiêu đề.",
      rows: [],
    };
  }
  const headerRow = records[0]!.map((cell) => cell.trim());
  if (
    headerRow.length !== GRADE_CSV_HEADERS.length ||
    headerRow.some((col, index) => col !== GRADE_CSV_HEADERS[index])
  ) {
    return {
      fatalError:
        "Tiêu đề CSV điểm phải đúng định dạng: student_code,oral,quiz_15m,midterm,final.",
      rows: [],
    };
  }

  const dataRecords = records
    .slice(1)
    .map((cells, idx) => ({ cells, rowNumber: idx + 2 }))
    .filter(({ cells }) => !(cells.length === 1 && cells[0]!.trim() === ""));

  if (dataRecords.length === 0) {
    return {
      fatalError: "Tệp CSV điểm không có dòng dữ liệu nào.",
      rows: [],
    };
  }
  if (dataRecords.length > GRADE_CSV_MAX_ROWS) {
    return {
      fatalError: `Tệp CSV điểm vượt quá giới hạn ${GRADE_CSV_MAX_ROWS} dòng dữ liệu.`,
      rows: [],
    };
  }

  const seenCodes = new Set<string>();
  const rows: ParsedGradeCsvRow[] = [];

  for (const { cells, rowNumber } of dataRecords) {
    if (cells.length !== GRADE_CSV_HEADERS.length) {
      rows.push({
        rowNumber,
        studentCode: (cells[0] ?? "").trim(),
        scores: {},
        errorCode: "INVALID_COLUMN_COUNT",
        errorMessage: `Dòng ${rowNumber} phải có đúng 5 cột.`,
      });
      continue;
    }

    const codeResult = normalizeStudentCode(cells[0]!);
    if (!codeResult.ok) {
      rows.push({
        rowNumber,
        studentCode: cells[0]!.trim(),
        scores: {},
        errorCode: "INVALID_STUDENT_CODE",
        errorMessage: codeResult.error,
      });
      continue;
    }
    const studentCode = codeResult.value;
    if (seenCodes.has(studentCode)) {
      rows.push({
        rowNumber,
        studentCode,
        scores: {},
        errorCode: "DUPLICATE_STUDENT_CODE",
        errorMessage: `Mã học sinh ${studentCode} bị lặp lại trong tệp CSV.`,
      });
      continue;
    }
    seenCodes.add(studentCode);

    const scores: GradeScorePatch = {};
    let rowErrCode: string | null = null;
    let rowErrMsg: string | null = null;

    const csvFieldMap: readonly [GradeScoreField, string, string][] = [
      ["oral", cells[1]!, "Miệng"],
      ["quiz15m", cells[2]!, "15 phút"],
      ["midterm", cells[3]!, "Giữa kỳ"],
      ["final", cells[4]!, "Cuối kỳ"],
    ];

    for (const [field, rawCell, label] of csvFieldMap) {
      const trimmed = rawCell.trim();
      if (trimmed === "") continue;
      try {
        const hundredths = normalizeScoreToHundredths(trimmed);
        scores[field] = hundredthsToScore(hundredths);
      } catch (err) {
        rowErrCode = "INVALID_SCORE";
        rowErrMsg = `Cột ${label}: ${err instanceof GradesError ? err.message : "Điểm không hợp lệ."}`;
        break;
      }
    }

    rows.push({
      rowNumber,
      studentCode,
      scores,
      errorCode: rowErrCode,
      errorMessage: rowErrMsg,
    });
  }

  return { fatalError: null, rows };
}
