import assert from "node:assert/strict";
import test from "node:test";
import { ROSTER_CSV_MAX_BYTES } from "../../src/contracts/rosters.ts";
import {
  StudentManagementError,
  parseRosterStudentCodesCsv,
} from "../../src/modules/student-management/public.ts";

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

test("parseRosterStudentCodesCsv parses UTF-8, BOM, CRLF, blank lines, and preserves leading zeros", () => {
  const bytes = utf8("\uFEFFstudent_code\r\n00101\r\n\r\n00102\r\nHS-03 \r\n");
  const rows = parseRosterStudentCodesCsv(bytes);
  assert.deepEqual(rows, [
    { rowNumber: 2, studentCode: "00101" },
    { rowNumber: 3, studentCode: "00102" },
    { rowNumber: 4, studentCode: "HS-03" },
  ]);
});

test("parseRosterStudentCodesCsv rejects wrong header", () => {
  assert.throws(
    () => parseRosterStudentCodesCsv(utf8("ma_hs\n00101\n")),
    (err: unknown) =>
      err instanceof StudentManagementError && err.code === "INVALID_CSV",
  );
});

test("parseRosterStudentCodesCsv rejects extra columns", () => {
  assert.throws(
    () => parseRosterStudentCodesCsv(utf8("student_code\n00101,Nguyen An\n")),
    (err: unknown) =>
      err instanceof StudentManagementError && err.code === "INVALID_CSV",
  );
});

test("parseRosterStudentCodesCsv rejects > 100 data rows", () => {
  const lines = ["student_code"];
  for (let i = 1; i <= 101; i += 1) {
    lines.push(`HS${String(i).padStart(4, "0")}`);
  }
  assert.throws(
    () => parseRosterStudentCodesCsv(utf8(lines.join("\n"))),
    (err: unknown) =>
      err instanceof StudentManagementError && err.code === "INVALID_CSV",
  );
});

test("parseRosterStudentCodesCsv rejects files exceeding 64 KiB", () => {
  const oversized = new Uint8Array(ROSTER_CSV_MAX_BYTES + 1);
  oversized.fill(0x30);
  assert.throws(
    () => parseRosterStudentCodesCsv(oversized),
    (err: unknown) =>
      err instanceof StudentManagementError && err.code === "CSV_TOO_LARGE",
  );
});

test("parseRosterStudentCodesCsv rejects empty files and invalid UTF-8", () => {
  assert.throws(
    () => parseRosterStudentCodesCsv(new Uint8Array(0)),
    (err: unknown) =>
      err instanceof StudentManagementError && err.code === "INVALID_CSV",
  );
  assert.throws(
    () => parseRosterStudentCodesCsv(new Uint8Array([0xff, 0xfe, 0x00])),
    (err: unknown) =>
      err instanceof StudentManagementError && err.code === "INVALID_CSV",
  );
});
