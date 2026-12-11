import {
  MAX_ZIP_ROWS,
  normalizeStudentCode,
} from "../../../contracts/students.ts";
import {
  ROSTER_CSV_MAX_BYTES,
  ROSTER_CSV_MAX_ROWS,
} from "../../../contracts/rosters.ts";
import type { TeacherDetails } from "../../../contracts/students.ts";
import { StudentManagementError } from "./errors.ts";

export const EXPECTED_STUDENT_CSV_HEADERS = [
  "student_code",
  "email",
  "full_name",
  "birth_year",
  "gender",
  "class_code",
  "school_year",
  "avatar_file",
] as const;

const EXPECTED_TEACHER_CSV_HEADERS = [
  "teacher_code",
  ...EXPECTED_STUDENT_CSV_HEADERS.slice(1),
  "qualification",
  "subject",
];

export interface ParsedStudentCsvRow {
  teacher?: TeacherDetails;
  rowNumber: number;
  student_code: string;
  email: string;
  full_name: string;
  birth_year: string;
  gender: string;
  class_code: string;
  school_year: string;
  avatar_file: string;
}

export interface ParsedRosterCsvRow {
  rowNumber: number;
  studentCode: string;
}

function decodeUtf8Strict(
  bytes: Uint8Array,
  errorCode: "INVALID_ZIP" | "INVALID_CSV" = "INVALID_ZIP",
  sourceLabel = "students.csv",
): string {
  try {
    let text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.startsWith("\uFEFF")) {
      text = text.slice(1);
    }
    return text;
  } catch {
    throw new StudentManagementError(
      errorCode,
      `Tệp ${sourceLabel} phải dùng mã hóa UTF-8 hợp lệ.`,
    );
  }
}

function parseCsvRecords(
  text: string,
  errorCode: "INVALID_ZIP" | "INVALID_CSV" = "INVALID_ZIP",
  sourceLabel = "students.csv",
): string[][] {
  if (text.includes("\0")) {
    throw new StudentManagementError(
      errorCode,
      `Tệp ${sourceLabel} chứa ký tự không hợp lệ.`,
    );
  }
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let field = "";
  let inQuotes = false;
  let justClosedQuote = false;
  let fieldStart = true;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
          justClosedQuote = true;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (justClosedQuote) {
      if (ch === ",") {
        currentRow.push(field);
        field = "";
        justClosedQuote = false;
        fieldStart = true;
        continue;
      }
      if (ch === "\r") {
        if (text[i + 1] === "\n") i += 1;
        currentRow.push(field);
        rows.push(currentRow);
        currentRow = [];
        field = "";
        justClosedQuote = false;
        fieldStart = true;
        continue;
      }
      if (ch === "\n") {
        currentRow.push(field);
        rows.push(currentRow);
        currentRow = [];
        field = "";
        justClosedQuote = false;
        fieldStart = true;
        continue;
      }
      throw new StudentManagementError(
        errorCode,
        `Định dạng dấu nháy kép trong ${sourceLabel} không hợp lệ.`,
      );
    }

    if (fieldStart && ch === '"') {
      inQuotes = true;
      fieldStart = false;
      continue;
    }

    if (ch === '"') {
      throw new StudentManagementError(
        errorCode,
        `Định dạng dấu nháy kép trong ${sourceLabel} không hợp lệ.`,
      );
    }

    if (ch === ",") {
      currentRow.push(field);
      field = "";
      fieldStart = true;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i += 1;
      }
      currentRow.push(field);
      rows.push(currentRow);
      currentRow = [];
      field = "";
      fieldStart = true;
      continue;
    }

    field += ch;
    fieldStart = false;
  }

  if (inQuotes) {
    throw new StudentManagementError(
      errorCode,
      `Tệp ${sourceLabel} có dấu nháy kép chưa được đóng.`,
    );
  }

  if (!fieldStart || currentRow.length > 0) {
    currentRow.push(field);
    rows.push(currentRow);
  }

  // Drop trailing blank lines (empty single-cell rows at end/anywhere)
  return rows.filter((row) => !(row.length === 1 && row[0]!.trim() === ""));
}

export function parseStudentsCsv(bytes: Uint8Array): ParsedStudentCsvRow[] {
  const text = decodeUtf8Strict(bytes);
  const records = parseCsvRecords(text);
  if (records.length === 0) {
    throw new StudentManagementError(
      "INVALID_ZIP",
      "Tệp students.csv không có dòng tiêu đề.",
    );
  }

  const headerRow = records[0]!.map((cell) => cell.trim());
  const teacher = headerRow[0] === "teacher_code";
  const expected = teacher
    ? EXPECTED_TEACHER_CSV_HEADERS
    : EXPECTED_STUDENT_CSV_HEADERS;
  if (
    headerRow.length !== expected.length ||
    headerRow.some((col, index) => col !== expected[index])
  ) {
    throw new StudentManagementError(
      "INVALID_ZIP",
      "Cột tiêu đề trong students.csv không khớp mẫu quy định.",
    );
  }

  const dataRows = records.slice(1);
  if (dataRows.length === 0) {
    throw new StudentManagementError(
      "INVALID_ZIP",
      "Tệp students.csv không có dữ liệu học sinh.",
    );
  }
  if (dataRows.length > MAX_ZIP_ROWS) {
    throw new StudentManagementError(
      "INVALID_ZIP",
      `Bản nhập vượt quá giới hạn ${MAX_ZIP_ROWS} dòng.`,
    );
  }

  return dataRows.map((cells, index) => {
    const rowNumber = index + 2;
    if (cells.length !== expected.length) {
      throw new StudentManagementError(
        "INVALID_ZIP",
        `Dòng ${rowNumber} trong students.csv có số cột không khớp.`,
      );
    }
    return {
      ...(teacher
        ? { teacher: { qualification: cells[8]!, subject: cells[9]! } }
        : {}),
      rowNumber,
      student_code: cells[0]!,
      email: cells[1]!,
      full_name: cells[2]!,
      birth_year: cells[3]!,
      gender: cells[4]!,
      class_code: cells[5]!,
      school_year: cells[6]!,
      avatar_file: cells[7]!,
    };
  });
}

export function parseRosterStudentCodesCsv(
  bytes: Uint8Array,
): ParsedRosterCsvRow[] {
  if (bytes.byteLength === 0) {
    throw new StudentManagementError(
      "INVALID_CSV",
      "Tệp CSV xếp lớp không được để trống.",
    );
  }
  if (bytes.byteLength > ROSTER_CSV_MAX_BYTES) {
    throw new StudentManagementError(
      "CSV_TOO_LARGE",
      "Tệp CSV xếp lớp vượt quá giới hạn 64 KiB.",
    );
  }

  const text = decodeUtf8Strict(bytes, "INVALID_CSV", "CSV xếp lớp");
  const records = parseCsvRecords(text, "INVALID_CSV", "CSV xếp lớp");
  if (records.length === 0) {
    throw new StudentManagementError(
      "INVALID_CSV",
      "Tệp CSV xếp lớp không có dòng tiêu đề.",
    );
  }

  const headerRow = records[0]!.map((cell) => cell.trim());
  if (headerRow.length !== 1 || headerRow[0] !== "student_code") {
    throw new StudentManagementError(
      "INVALID_CSV",
      "Tệp CSV xếp lớp phải có đúng 1 cột tiêu đề student_code.",
    );
  }

  const rows: ParsedRosterCsvRow[] = [];
  for (let i = 1; i < records.length; i += 1) {
    const cells = records[i]!;
    const rowNumber = i + 1;
    if (cells.length === 1 && cells[0]!.trim() === "") {
      continue;
    }
    if (cells.length !== 1) {
      throw new StudentManagementError(
        "INVALID_CSV",
        `Dòng ${rowNumber} trong CSV xếp lớp có số cột không khớp.`,
      );
    }
    const parsedCode = normalizeStudentCode(cells[0]!);
    if (!parsedCode.ok) {
      throw new StudentManagementError(
        "INVALID_CSV",
        `Dòng ${rowNumber}: ${parsedCode.error}`,
      );
    }
    rows.push({ rowNumber, studentCode: parsedCode.value });
  }

  if (rows.length === 0) {
    throw new StudentManagementError(
      "INVALID_CSV",
      "Tệp CSV xếp lớp không có dữ liệu học sinh.",
    );
  }
  if (rows.length > ROSTER_CSV_MAX_ROWS) {
    throw new StudentManagementError(
      "INVALID_CSV",
      `Tệp CSV xếp lớp vượt quá giới hạn ${ROSTER_CSV_MAX_ROWS} dòng.`,
    );
  }

  return rows;
}
