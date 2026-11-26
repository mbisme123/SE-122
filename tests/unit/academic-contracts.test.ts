import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  computeAcademicRecordChecksum,
  computeFixtureChecksum,
  parseAcademicLabFixture,
} from "../../src/contracts/academic.ts";

const manifest = JSON.parse(
  readFileSync(resolve("data/corpus/manifest.json"), "utf8"),
) as { items: Array<{ id: string }> };
const allowedCorpusIds = new Set(manifest.items.map((item) => item.id));

function makeValidRawFixture() {
  return {
    schemaVersion: "thpt-v1",
    school: "THPT Nguyễn Thượng Hiền, TP.HCM",
    schoolYear: "2025-2026",
    referenceDate: "2026-10-24",
    rules: [
      {
        ruleSetCode: "THPT-PROMOTION",
        version: 1,
        applicableGrades: [10, 11],
        effectiveFrom: "2021-09-05T00:00:00+07:00",
        effectiveTo: "2026-12-01T00:00:00+07:00",
        maxAbsences: 45,
        minLearningRating: "dat",
        minConductRating: "dat",
        requiresStaffReview: false,
        corpusSourceIds: ["MOET-22-2021", "MOET-GUIDANCE-2025"],
        verifiedBy: "project-author",
        verifiedAt: "2026-11-26T00:00:00Z",
      },
      {
        ruleSetCode: "THPT-PROMOTION",
        version: 2,
        applicableGrades: [10, 11],
        effectiveFrom: "2026-12-01T00:00:00+07:00",
        effectiveTo: null,
        maxAbsences: 45,
        minLearningRating: "dat",
        minConductRating: "dat",
        requiresStaffReview: true,
        corpusSourceIds: ["MOET-22-2021", "MOET-GUIDANCE-2025", "MOET-89-2026"],
        verifiedBy: "project-author",
        verifiedAt: "2026-11-26T00:00:00Z",
      },
    ],
    students: [
      {
        studentCode: "HS-LAB-001",
        fullName: "Nguyễn Văn An",
        gradeLevel: 10,
        className: "10A1",
        schoolYear: "2025-2026",
        status: "active",
        identity: {
          issuer: "http://127.0.0.1:8080/realms/doan2-lab",
          subject: "58e56aef-bf9e-464f-bf19-f85880452701",
        },
      },
      {
        studentCode: "HS-LAB-002",
        fullName: "Trần Thị Bình",
        gradeLevel: 11,
        className: "11A2",
        schoolYear: "2025-2026",
        status: "active",
        identity: null,
      },
      {
        studentCode: "HS-LAB-015",
        fullName: "Lê Minh Châu",
        gradeLevel: 12,
        className: "12A1",
        schoolYear: "2025-2026",
        status: "active",
        identity: null,
      },
    ],
    snapshots: [
      {
        studentCode: "HS-LAB-001",
        schoolYear: "2025-2026",
        gradeLevel: 10,
        version: 1,
        asOf: "2026-05-30T17:00:00+07:00",
        phase: "end_of_year",
        learningRating: "tot",
        conductRating: "tot",
        absences: 0,
        snapshotComplete: true,
      },
      {
        studentCode: "HS-LAB-002",
        schoolYear: "2025-2026",
        gradeLevel: 11,
        version: 1,
        asOf: "2026-05-30T17:00:00+07:00",
        phase: "end_of_year",
        learningRating: "tot",
        conductRating: "kha",
        absences: null,
        snapshotComplete: true,
      },
      {
        studentCode: "HS-LAB-015",
        schoolYear: "2025-2026",
        gradeLevel: 12,
        version: 1,
        asOf: "2026-05-30T17:00:00+07:00",
        phase: "end_of_year",
        learningRating: "tot",
        conductRating: "tot",
        absences: 0,
        snapshotComplete: true,
      },
    ],
    oracleCases: [
      {
        caseId: "T07-001",
        studentCode: "HS-LAB-001",
        schoolYear: "2025-2026",
        referenceAt: "2026-10-24T12:00:00+07:00",
        expectedSnapshot: {
          schoolYear: "2025-2026",
          version: 1,
          asOf: "2026-05-30T17:00:00+07:00",
        },
        expectedRule: { ruleSetCode: "THPT-PROMOTION", version: 1 },
        expectedConditions: {
          "THPT-LEARNING": "met",
          "THPT-CONDUCT": "met",
          "THPT-ABSENCES": "met",
        },
        expectedOverall: "met",
        requiresStaffReview: false,
        reason: "conditions_met",
        rationale: "Đủ cả 3 điều kiện theo TT22/2021.",
        corpusSourceIds: ["MOET-22-2021", "MOET-GUIDANCE-2025"],
      },
    ],
  };
}

test("parseAcademicLabFixture rejects negative absences, duplicate student codes, invalid ratings and unknown corpus sources", () => {
  for (const badAbsences of [-1, 1.5, 366, NaN]) {
    const raw = makeValidRawFixture();
    raw.snapshots[0].absences = badAbsences;
    assert.throws(
      () => parseAcademicLabFixture(raw, allowedCorpusIds),
      /absences/i,
    );
  }

  {
    const raw = makeValidRawFixture();
    raw.students[1].studentCode = " HS-LAB-001 ";
    assert.throws(
      () => parseAcademicLabFixture(raw, allowedCorpusIds),
      /duplicate student code/i,
    );
  }

  {
    const raw = makeValidRawFixture();
    raw.students[1].identity = { ...raw.students[0].identity! };
    assert.throws(
      () => parseAcademicLabFixture(raw, allowedCorpusIds),
      /duplicate identity link/i,
    );
  }

  {
    const raw = makeValidRawFixture();
    (raw.snapshots[0] as Record<string, unknown>).learningRating = "gioi";
    assert.throws(
      () => parseAcademicLabFixture(raw, allowedCorpusIds),
      /rating/i,
    );
  }

  {
    const raw = makeValidRawFixture();
    raw.rules[0].corpusSourceIds = ["UNKNOWN-SOURCE"];
    assert.throws(
      () => parseAcademicLabFixture(raw, allowedCorpusIds),
      /corpus source/i,
    );
  }

  {
    const raw = makeValidRawFixture();
    raw.rules[1].effectiveFrom = "2026-11-30T23:59:59+07:00";
    assert.throws(
      () => parseAcademicLabFixture(raw, allowedCorpusIds),
      /overlapping rule/i,
    );
  }

  {
    const raw = makeValidRawFixture();
    const parsed = parseAcademicLabFixture(raw, allowedCorpusIds);
    assert.strictEqual(parsed.snapshots[0].absences, 0);
    assert.strictEqual(parsed.snapshots[1].absences, null);
    assert.strictEqual(parsed.students[2].gradeLevel, 12);
  }

  {
    const raw = makeValidRawFixture();
    raw.students[0].identity = {
      issuer: "http://127.0.0.1:8080/realms/doan2-lab",
      subject: "Ho\u0300a",
    };
    raw.students[1].identity = {
      issuer: "http://127.0.0.1:8080/realms/doan2-lab",
      subject: "H\u00f2a",
    };
    const parsed = parseAcademicLabFixture(raw, allowedCorpusIds);
    assert.equal(parsed.students[0].identity?.subject, "Ho\u0300a");
    assert.equal(parsed.students[1].identity?.subject, "H\u00f2a");

    raw.students[1].identity = {
      issuer: "http://127.0.0.1:8080/realms/doan2-lab",
      subject: "ho\u0300a",
    };
    assert.doesNotThrow(() => parseAcademicLabFixture(raw, allowedCorpusIds));
  }

  {
    const raw = makeValidRawFixture();
    raw.snapshots[0].studentCode = "HS-MISSING";
    assert.throws(() => parseAcademicLabFixture(raw, allowedCorpusIds));
  }
  {
    const raw = makeValidRawFixture();
    raw.snapshots[0].schoolYear = "2024-2025";
    assert.throws(() => parseAcademicLabFixture(raw, allowedCorpusIds));
  }
  {
    const raw = makeValidRawFixture();
    raw.snapshots[0].gradeLevel = 11;
    assert.throws(() => parseAcademicLabFixture(raw, allowedCorpusIds));
  }

  for (const badYear of ["2025-2027", "2026-2025", "2025/2026"]) {
    const raw = makeValidRawFixture();
    raw.schoolYear = badYear;
    assert.throws(() => parseAcademicLabFixture(raw, allowedCorpusIds));
  }
  for (const badGrades of [[], [10, 10], [10, 12]]) {
    const raw = makeValidRawFixture();
    raw.rules[0].applicableGrades = badGrades;
    assert.throws(() => parseAcademicLabFixture(raw, allowedCorpusIds));
  }
  {
    const raw = makeValidRawFixture();
    raw.rules[0].corpusSourceIds = [];
    assert.throws(() => parseAcademicLabFixture(raw, allowedCorpusIds));
  }

  for (const badGrade of [9, 13]) {
    const raw = makeValidRawFixture();
    raw.students[2].gradeLevel = badGrade;
    assert.throws(() => parseAcademicLabFixture(raw, allowedCorpusIds));
  }

  {
    const raw = makeValidRawFixture();
    raw.oracleCases.push({ ...raw.oracleCases[0] });
    assert.throws(() => parseAcademicLabFixture(raw, allowedCorpusIds));
  }
  {
    const raw = makeValidRawFixture();
    raw.oracleCases[0].expectedSnapshot = {
      schoolYear: "2025-2026",
      version: 99,
      asOf: "2026-05-30T17:00:00+07:00",
    };
    assert.throws(() => parseAcademicLabFixture(raw, allowedCorpusIds));
  }
  {
    const raw = makeValidRawFixture();
    raw.oracleCases[0].expectedRule = {
      ruleSetCode: "THPT-PROMOTION",
      version: 99,
    };
    assert.throws(() => parseAcademicLabFixture(raw, allowedCorpusIds));
  }
});

test("computeFixtureChecksum and computeAcademicRecordChecksum are deterministic regardless of object key order", () => {
  const first = parseAcademicLabFixture(
    makeValidRawFixture(),
    allowedCorpusIds,
  );
  const rawReordered = makeValidRawFixture();
  rawReordered.snapshots = rawReordered.snapshots.map((s) => ({
    snapshotComplete: s.snapshotComplete,
    absences: s.absences,
    conductRating: s.conductRating,
    learningRating: s.learningRating,
    phase: s.phase,
    asOf: "2026-05-30T10:00:00.000Z",
    version: s.version,
    gradeLevel: s.gradeLevel,
    schoolYear: s.schoolYear,
    studentCode: s.studentCode,
  }));
  const second = parseAcademicLabFixture(rawReordered, allowedCorpusIds);

  const hashA = computeFixtureChecksum(first);
  const hashB = computeFixtureChecksum(second);
  assert.match(hashA, /^[0-9a-f]{64}$/);
  assert.equal(hashA, hashB);

  const snapHashA = computeAcademicRecordChecksum(first.snapshots[0]);
  const snapHashB = computeAcademicRecordChecksum(second.snapshots[0]);
  assert.equal(snapHashA, snapHashB);

  const changed = parseAcademicLabFixture(
    makeValidRawFixture(),
    allowedCorpusIds,
  );
  changed.snapshots[0].absences = 1;
  assert.notEqual(
    computeAcademicRecordChecksum(changed.snapshots[0]),
    snapHashA,
  );
  assert.notEqual(computeFixtureChecksum(changed), hashA);
});
