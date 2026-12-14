import assert from "node:assert/strict";
import test from "node:test";
import { SUBJECT_CODES, type SubjectCode } from "../../src/contracts/grades.ts";
import { GradesError } from "../../src/modules/grades/domain/errors.ts";
import {
  calculateSubjectTotal,
  calculateSubjectTotalThousandths,
  calculateTermTotal,
  calculateTermTotalFromThousandths,
  formatScoreTwoDecimals,
  normalizeScoreToHundredths,
  parseGradeCsvRecords,
  roundHalfUpThousandthsToHundredths,
} from "../../src/modules/grades/domain/rules.ts";

test("calculateSubjectTotal computes weighted average, preserves 0, and returns null when incomplete", () => {
  const total = calculateSubjectTotal({
    oral: 8,
    quiz15m: 7,
    midterm: 9,
    final: 8,
  });
  assert.equal(total, 8.2);
  assert.equal(formatScoreTwoDecimals(total), "8.20");

  assert.equal(
    calculateSubjectTotal({ oral: 0, quiz15m: 0, midterm: 0, final: 0 }),
    0,
  );
  assert.equal(formatScoreTwoDecimals(0), "0.00");

  assert.equal(
    calculateSubjectTotal({ oral: 0, quiz15m: 10, midterm: 10, final: 10 }),
    9,
  );

  for (const missingField of ["oral", "quiz15m", "midterm", "final"] as const) {
    const partial = { oral: 8, quiz15m: 7, midterm: 9, final: 8, [missingField]: null };
    assert.equal(calculateSubjectTotal(partial), null);
  }
  assert.equal(formatScoreTwoDecimals(null), null);
});

test("calculateTermTotal computes exact average from 6 subjects, returns null with 5, and preserves intermediate precision", () => {
  const sixSubjects: Record<SubjectCode, number | null> = {
    MATH: 8.2,
    PHYSICS: 7.0,
    CHEMISTRY: 8.0,
    LITERATURE: 9.0,
    ENGLISH: 6.0,
    BIOLOGY: 10.0,
  };
  assert.equal(calculateTermTotal(sixSubjects), 8.03);
  assert.equal(formatScoreTwoDecimals(calculateTermTotal(sixSubjects)), "8.03");

  const fiveSubjects: Record<SubjectCode, number | null> = {
    ...sixSubjects,
    BIOLOGY: null,
  };
  assert.equal(calculateTermTotal(fiveSubjects), null);

  // Check full-precision intermediate preservation before rounding:
  // Suppose 6 subjects have raw thousandths 8205, 8205, 8205, 8205, 8205, 8205 (each 8.205, rounded display = 8.21).
  // Average of rounded display (8.21 * 6 / 6) would be 8.21, whereas full-precision average is 8.205 -> half-up = 8.21.
  // More sharply: 8.005 * 2 + 8.000 * 4 = 48.010 / 6 = 8.001666 -> 8.00,
  // whereas rounded display 8.01 * 2 + 8.00 * 4 = 48.02 / 6 = 8.0033 -> 8.00.
  // With 8.005 * 6 = 48.030 -> /6 = 8.005 -> 8.01 vs 8.004 * 6 = 48.024 -> 8.00:
  // Take 8.205, 8.205, 8.205, 8.205, 8.205, 8.195 -> sum = 49.220 -> /6 = 8.2033... -> 8.20 (NOT average of [8.21*5 + 8.20] = 8.2083 -> 8.21!).
  const thousandths = {
    MATH: calculateSubjectTotalThousandths({
      oral: 8.05,
      quiz15m: 8,
      midterm: 8,
      final: 8.4,
    }), // 805 + 800 + 2400 + 4200 = 8205 (8.205)
    PHYSICS: 8205,
    CHEMISTRY: 8205,
    LITERATURE: 8205,
    ENGLISH: 8205,
    BIOLOGY: 8195, // 8.195
  };
  assert.equal(thousandths.MATH, 8205);
  assert.equal(roundHalfUpThousandthsToHundredths(8205), 821); // 8.21
  const termFullPrecision = calculateTermTotalFromThousandths(thousandths);
  assert.ok(termFullPrecision);
  assert.equal(termFullPrecision.total, 8.2);
});

test("score normalization and rounding handle boundaries, invalid inputs, and exact half-up", () => {
  assert.equal(normalizeScoreToHundredths(0), 0);
  assert.equal(normalizeScoreToHundredths(10), 1000);
  assert.equal(normalizeScoreToHundredths("0.00"), 0);
  assert.equal(normalizeScoreToHundredths("10.00"), 1000);
  assert.equal(normalizeScoreToHundredths("7.5"), 750);
  assert.equal(normalizeScoreToHundredths(8.25), 825);

  // Exact half-up cases
  assert.equal(roundHalfUpThousandthsToHundredths(8205), 821);
  assert.equal(roundHalfUpThousandthsToHundredths(8204), 820);
  assert.equal(roundHalfUpThousandthsToHundredths(0), 0);
  assert.equal(roundHalfUpThousandthsToHundredths(10000), 1000);
  // Term half-up: sum 48210 / 60 = 803.5 hundredths -> 804 (8.04)
  const exactHalfTerm = calculateTermTotalFromThousandths({
    MATH: 8035,
    PHYSICS: 8035,
    CHEMISTRY: 8035,
    LITERATURE: 8035,
    ENGLISH: 8035,
    BIOLOGY: 8035,
  });
  assert.equal(exactHalfTerm?.total, 8.04);

  for (const bad of [-0.01, 10.01, 8.125, Number.NaN, Number.POSITIVE_INFINITY, "7,5", "08", ""]) {
    assert.throws(
      () => normalizeScoreToHundredths(bad),
      (err: unknown) => err instanceof GradesError && err.code === "INVALID_SCORE",
      `Expected INVALID_SCORE for ${String(bad)}`,
    );
  }

  assert.equal(SUBJECT_CODES.length, 6);
});

test("parseGradeCsvRecords validates headers, leading zeros, empty vs 0, duplicates, and row limits", () => {
  const parsed = parseGradeCsvRecords([
    ["student_code", "oral", "quiz_15m", "midterm", "final"],
    ["00101", "8", "7", "", ""],
    ["00102", "", "0", "7.5", ""],
  ]);
  assert.equal(parsed.fatalError, null);
  assert.equal(parsed.rows.length, 2);
  assert.deepEqual(parsed.rows[0], {
    rowNumber: 2,
    studentCode: "00101",
    scores: { oral: 8, quiz15m: 7 },
    errorCode: null,
    errorMessage: null,
  });
  assert.deepEqual(parsed.rows[1], {
    rowNumber: 3,
    studentCode: "00102",
    scores: { quiz15m: 0, midterm: 7.5 },
    errorCode: null,
    errorMessage: null,
  });

  // Duplicate student_code flagged per row
  const dup = parseGradeCsvRecords([
    ["student_code", "oral", "quiz_15m", "midterm", "final"],
    ["00101", "8", "", "", ""],
    ["00101", "9", "", "", ""],
  ]);
  assert.equal(dup.fatalError, null);
  assert.equal(dup.rows[1]?.errorCode, "DUPLICATE_STUDENT_CODE");

  // Comma decimal flagged per row
  const comma = parseGradeCsvRecords([
    ["student_code", "oral", "quiz_15m", "midterm", "final"],
    ["00101", "7,5", "", "", ""],
  ]);
  assert.equal(comma.rows[0]?.errorCode, "INVALID_SCORE");

  // Wrong header fails fatally
  const badHeader = parseGradeCsvRecords([["student_code", "oral"]]);
  assert.ok(badHeader.fatalError);

  // > 100 rows fails fatally
  const tooMany = [["student_code", "oral", "quiz_15m", "midterm", "final"]];
  for (let i = 1; i <= 101; i += 1) {
    tooMany.push([`00${i}`, "8", "", "", ""]);
  }
  assert.ok(parseGradeCsvRecords(tooMany).fatalError);
});
