import type { RequestContext } from "../../../contracts/identity.ts";
import {
  GRADE_CSV_MAX_BYTES,
  GRADE_SCORE_FIELDS,
  type GradeImportConfirmResultDto,
  type GradeImportPreviewDto,
  type GradeScoreField,
} from "../../../contracts/grades.ts";
import { parseUtf8CsvTable } from "../../student-management/public.ts";
import { GradesError } from "../domain/errors.ts";
import {
  normalizeScoreToHundredths,
  parseGradeCsvRecords,
  parseTerm,
} from "../domain/rules.ts";
import type { GradeImportPreviewRowInput, GradesStore } from "../ports/store.ts";

export interface GradeImportServiceDeps {
  store: GradesStore;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertTeacherRole(ctx: RequestContext): void {
  if (ctx.actor.role !== "teacher") {
    throw new GradesError(
      "FORBIDDEN",
      "Chỉ tài khoản giáo viên mới được nhập điểm từ CSV.",
    );
  }
}

export async function previewGradeImport(
  ctx: RequestContext,
  input: {
    classId: string;
    term: unknown;
    filename: string;
    bytes: Uint8Array;
  },
  deps: GradeImportServiceDeps,
): Promise<GradeImportPreviewDto> {
  assertTeacherRole(ctx);
  if (!UUID_RE.test(input.classId)) {
    throw new GradesError(
      "NOT_FOUND",
      "Không tìm thấy lớp học trong phạm vi nhập điểm.",
    );
  }
  const term = parseTerm(input.term);

  const tableResult = parseUtf8CsvTable(input.bytes, {
    maxBytes: GRADE_CSV_MAX_BYTES,
    sourceLabel: "CSV điểm",
  });
  if (!tableResult.ok) {
    throw new GradesError(
      tableResult.code === "TOO_LARGE" ? "CSV_TOO_LARGE" : "INVALID_CSV",
      tableResult.message,
    );
  }

  const parsed = parseGradeCsvRecords(tableResult.records);
  if (parsed.fatalError) {
    throw new GradesError("INVALID_CSV", parsed.fatalError);
  }

  const normalizedRows: GradeImportPreviewRowInput[] = parsed.rows.map((row) => {
    const patchHundredths: Partial<Record<GradeScoreField, number>> = {};
    if (!row.errorCode) {
      for (const field of GRADE_SCORE_FIELDS) {
        const val = row.scores[field];
        if (val !== undefined) {
          patchHundredths[field] = normalizeScoreToHundredths(val);
        }
      }
    }
    return {
      rowNumber: row.rowNumber,
      studentCode: row.studentCode,
      patchHundredths,
      errorCode: row.errorCode,
      errorMessage: row.errorMessage,
    };
  });

  const safeFilename =
    input.filename.normalize("NFC").trim().slice(0, 255) || "grades.csv";

  return deps.store.previewGradeImport(ctx, {
    classId: input.classId,
    term,
    filename: safeFilename,
    rows: normalizedRows,
  });
}

export async function confirmGradeImport(
  ctx: RequestContext,
  input: {
    classId: string;
    term: unknown;
    importId: string;
  },
  deps: GradeImportServiceDeps,
): Promise<GradeImportConfirmResultDto> {
  assertTeacherRole(ctx);
  if (!UUID_RE.test(input.classId) || !UUID_RE.test(input.importId)) {
    throw new GradesError(
      "NOT_FOUND",
      "Không tìm thấy bản xem trước nhập điểm.",
    );
  }
  const term = parseTerm(input.term);

  return deps.store.confirmGradeImport(ctx, {
    classId: input.classId,
    term,
    importId: input.importId,
  });
}
