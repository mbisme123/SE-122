import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  GRADEBOOK_SCHOOL_YEAR,
  SUBJECT_CODES,
  SUBJECT_LABELS,
  type StudentTranscriptDto,
} from "../../src/contracts/grades.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import {
  GradesError,
  getOwnTranscript,
  parseTranscriptQueryParams,
  type GradesStore,
} from "../../src/modules/grades/public.ts";
import {
  formatTranscriptCell,
  formatTranscriptTotal,
} from "../../src/app/(protected)/my-grades/transcript-view.ts";

function makeCtx(role: "student" | "teacher" | "staff"): RequestContext {
  return {
    actor: { id: randomUUID(), role },
    sessionBindingHash: "0".repeat(64),
    requestId: randomUUID(),
    now: new Date("2026-12-14T09:00:00Z"),
  };
}

function makeStubTranscript(term: 1 | 2 = 1): StudentTranscriptDto {
  return {
    schoolYear: GRADEBOOK_SCHOOL_YEAR,
    term,
    linked: true,
    hasGrades: true,
    student: {
      studentCode: "00101",
      fullName: "Nguyễn Văn An",
      gradeLevel: 10,
      className: "10A1",
      schoolYear: GRADEBOOK_SCHOOL_YEAR,
    },
    subjects: SUBJECT_CODES.map((subjectCode, idx) => ({
      subjectCode,
      subjectLabel: SUBJECT_LABELS[subjectCode],
      cells: {
        oral: idx === 0 ? { status: "scored", score: 0 } : { status: "empty", score: null },
        quiz15m: idx === 0 ? { status: "voided", score: null } : { status: "empty", score: null },
        midterm: { status: "empty", score: null },
        final: { status: "empty", score: null },
      },
      subjectTotal: null,
      subjectTotalFormatted: null,
    })),
    completedSubjectCount: 0,
    totalSubjectCount: SUBJECT_CODES.length,
    isComplete: false,
    termTotal: null,
    termTotalFormatted: null,
    updatedAt: "2026-12-14T09:00:00.000Z",
  };
}

function makeStubStore(
  impl: Partial<Pick<GradesStore, "getOwnTranscript">>,
): GradesStore {
  return impl as unknown as GradesStore;
}

test("parseTranscriptQueryParams defaults empty query to term 1, accepts 1 or 2, and rejects invalid/extra params", () => {
  assert.equal(parseTranscriptQueryParams(new URLSearchParams("")), 1);
  assert.equal(parseTranscriptQueryParams(new URLSearchParams("term=1")), 1);
  assert.equal(parseTranscriptQueryParams(new URLSearchParams("term=2")), 2);

  for (const qs of ["term=", "term=0", "term=3", "term=abc", "term=1&term=2", "term=1&term=1"]) {
    assert.throws(
      () => parseTranscriptQueryParams(new URLSearchParams(qs)),
      (err: unknown) => err instanceof GradesError && err.code === "INVALID_TERM",
      `Expected INVALID_TERM for ?${qs}`,
    );
  }

  for (const qs of [
    "studentId=00000000-0000-0000-0000-000000000001",
    "userId=00000000-0000-0000-0000-000000000001",
    "term=1&studentId=abc",
    "schoolYear=2026-2027",
  ]) {
    assert.throws(
      () => parseTranscriptQueryParams(new URLSearchParams(qs)),
      (err: unknown) => err instanceof GradesError && err.code === "INVALID_REQUEST",
      `Expected INVALID_REQUEST for ?${qs}`,
    );
  }
});

test("getOwnTranscript enforces student role, validates term, and delegates with GRADEBOOK_SCHOOL_YEAR", async () => {
  let called = 0;
  const seenInputs: Array<{ schoolYear: string; term: 1 | 2 }> = [];
  const store = makeStubStore({
    async getOwnTranscript(_ctx, input) {
      called += 1;
      seenInputs.push(input);
      return makeStubTranscript(input.term);
    },
  });

  for (const role of ["teacher", "staff"] as const) {
    await assert.rejects(
      () => getOwnTranscript(makeCtx(role), 1, { store }),
      (err: unknown) => err instanceof GradesError && err.code === "FORBIDDEN",
    );
  }
  assert.equal(called, 0);

  for (const badTerm of [0, 3, "", null, "abc", "1.5"]) {
    await assert.rejects(
      () => getOwnTranscript(makeCtx("student"), badTerm, { store }),
      (err: unknown) => err instanceof GradesError && err.code === "INVALID_TERM",
    );
  }
  assert.equal(called, 0);

  const defaultResult = await getOwnTranscript(makeCtx("student"), undefined, {
    store,
  });
  assert.equal(defaultResult.term, 1);

  const term2Result = await getOwnTranscript(makeCtx("student"), "2", { store });
  assert.equal(term2Result.term, 2);

  assert.deepEqual(seenInputs, [
    { schoolYear: GRADEBOOK_SCHOOL_YEAR, term: 1 },
    { schoolYear: GRADEBOOK_SCHOOL_YEAR, term: 2 },
  ]);

  const unauthStore = makeStubStore({
    async getOwnTranscript() {
      throw new GradesError("UNAUTHENTICATED", "Phiên đã hết hạn.");
    },
  });
  await assert.rejects(
    () => getOwnTranscript(makeCtx("student"), 1, { store: unauthStore }),
    (err: unknown) =>
      err instanceof GradesError && err.code === "UNAUTHENTICATED",
  );
});

test("formatTranscriptCell and formatTranscriptTotal keep 0, Chưa nhập, and Đã hủy distinct", () => {
  assert.deepEqual(formatTranscriptCell({ status: "scored", score: 0 }), {
    label: "0",
    kind: "scored",
  });
  assert.deepEqual(formatTranscriptCell({ status: "scored", score: 8.5 }), {
    label: "8.5",
    kind: "scored",
  });
  assert.deepEqual(formatTranscriptCell({ status: "empty", score: null }), {
    label: "Chưa nhập",
    kind: "empty",
  });
  assert.deepEqual(formatTranscriptCell({ status: "voided", score: null }), {
    label: "Đã hủy",
    kind: "voided",
  });

  assert.equal(formatTranscriptTotal("0.00"), "0.00");
  assert.equal(formatTranscriptTotal("8.03"), "8.03");
  assert.equal(formatTranscriptTotal(null), "Chưa đủ điểm");
});
