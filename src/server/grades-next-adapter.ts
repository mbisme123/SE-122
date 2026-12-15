import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  GRADE_CSV_MAX_BYTES,
  type GradesErrorCode,
} from "../contracts/grades.ts";
import {
  GradesError,
  parseTranscriptQueryParams,
} from "../modules/grades/public.ts";
import {
  hasPermission,
  readAuthConfig,
  resolveSession,
  validCsrf,
} from "./composition/identity.ts";
import {
  confirmGradeImport,
  getOwnTranscript,
  getTeacherGradebook,
  listTeacherGradebooks,
  listTeachingAssignments,
  previewGradeImport,
  saveGrade,
  setTeachingAssignment,
  voidGrade,
} from "./composition/grades.ts";
import { hasDuplicateJsonKeys } from "./json-request.ts";
import { SESSION_COOKIE } from "./next-adapter.ts";

const noStore = { "Cache-Control": "private, no-store" };
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_GRADE_CSV_MULTIPART_BYTES = GRADE_CSV_MAX_BYTES + 64 * 1024;

class RequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: noStore });
}

function error(
  status: number,
  code: string,
  message: string,
  fieldErrors?: Readonly<Record<string, string>>,
  details?: Readonly<Record<string, unknown>>,
) {
  return json(
    {
      error: {
        code,
        message,
        ...(fieldErrors ? { fieldErrors } : {}),
        ...(details ? { details } : {}),
      },
      requestId: randomUUID(),
    },
    status,
  );
}

async function authenticate(request: NextRequest) {
  const config = readAuthConfig();
  const ctx = await resolveSession(
    request.cookies.get(SESSION_COOKIE)?.value ?? "",
    new Date(),
  );
  return { config, ctx };
}

function verifyMutationSecurity(
  request: NextRequest,
  config: ReturnType<typeof readAuthConfig>,
  ctx: NonNullable<Awaited<ReturnType<typeof authenticate>>["ctx"]>,
): boolean {
  return (
    request.headers.get("origin") === config.appUrl.origin &&
    validCsrf(
      ctx.sessionBindingHash,
      request.headers.get("x-csrf-token") ?? "",
      config,
    )
  );
}

async function readBounded(
  request: NextRequest,
  limit: number,
  tooLargeCode: "CSV_TOO_LARGE" | "INVALID_REQUEST",
  tooLargeMessage: string,
): Promise<Uint8Array> {
  const length = request.headers.get("content-length");
  if (length && /^\d+$/.test(length) && Number(length) > limit) {
    throw new RequestError(413, tooLargeCode, tooLargeMessage);
  }
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw new RequestError(413, tooLargeCode, tooLargeMessage);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data;
}

async function readJsonObject(
  request: NextRequest,
  maxBytes = 16 * 1024,
): Promise<Record<string, unknown>> {
  if (
    !/^application\/json(?:\s*;|\s*$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  ) {
    throw new RequestError(400, "INVALID_REQUEST", "Yêu cầu phải gửi JSON.");
  }
  const bytes = await readBounded(
    request,
    maxBytes,
    "INVALID_REQUEST",
    "Yêu cầu quá lớn.",
  );
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new RequestError(400, "INVALID_REQUEST", "Dữ liệu UTF-8 không hợp lệ.");
  }
  if (hasDuplicateJsonKeys(text)) {
    throw new RequestError(400, "INVALID_REQUEST", "JSON không hợp lệ.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RequestError(400, "INVALID_REQUEST", "JSON không hợp lệ.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new RequestError(
      400,
      "INVALID_REQUEST",
      "Dữ liệu gửi lên không đúng định dạng đối tượng JSON.",
    );
  }
  return parsed as Record<string, unknown>;
}

function mapFailure(cause: unknown) {
  if (cause instanceof RequestError) {
    return error(cause.status, cause.code, cause.message);
  }
  if (cause instanceof GradesError) {
    const statuses: Record<GradesErrorCode, number> = {
      UNAUTHENTICATED: 401,
      FORBIDDEN: 403,
      NOT_FOUND: 404,
      INVALID_REQUEST: 400,
      INVALID_TERM: 400,
      INVALID_SCORE: 400,
      SUBJECT_OVERRIDE_FORBIDDEN: 400,
      INVALID_TEACHER: 422,
      TEACHER_ALREADY_ASSIGNED: 409,
      REVISION_CONFLICT: 409,
      IDEMPOTENCY_CONFLICT: 422,
      GRADE_FIELD_NOT_SCORED: 409,
      INVALID_CSV: 422,
      CSV_TOO_LARGE: 413,
      IMPORT_EXPIRED: 409,
      IMPORT_HAS_INVALID_ROWS: 422,
      STALE_IMPORT_PREVIEW: 409,
      CONFLICT: 409,
      TIMETABLE_CONFLICT: 409,
      DEPENDENCY_UNAVAILABLE: 503,
    };
    return error(
      statuses[cause.code],
      cause.code,
      cause.message,
      cause.fieldErrors,
      cause.details,
    );
  }
  return error(
    503,
    "DEPENDENCY_UNAVAILABLE",
    "Chưa thể xử lý yêu cầu quản lý điểm. Vui lòng thử lại sau.",
  );
}

async function requireAssignmentAdmin(
  request: NextRequest,
  opts: { mutate: boolean },
) {
  const { config, ctx } = await authenticate(request);
  if (!ctx) {
    return {
      ctx: null,
      failure: error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      ),
    };
  }
  if (
    ctx.actor.role !== "staff" ||
    !hasPermission(ctx, "students:manage") ||
    (opts.mutate && !verifyMutationSecurity(request, config, ctx))
  ) {
    return {
      ctx: null,
      failure: error(
        403,
        "FORBIDDEN",
        "Bạn không có quyền quản lý phân công giảng dạy.",
      ),
    };
  }
  return { ctx, failure: null };
}

async function requireTeacherActor(
  request: NextRequest,
  opts: { mutate: boolean },
) {
  const { config, ctx } = await authenticate(request);
  if (!ctx) {
    return {
      ctx: null,
      failure: error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      ),
    };
  }
  if (
    ctx.actor.role !== "teacher" ||
    (opts.mutate && !verifyMutationSecurity(request, config, ctx))
  ) {
    return {
      ctx: null,
      failure: error(
        403,
        "FORBIDDEN",
        "Chỉ tài khoản giáo viên hợp lệ mới được truy cập bảng điểm.",
      ),
    };
  }
  return { ctx, failure: null };
}

async function requireStudentActor(request: NextRequest) {
  const { ctx } = await authenticate(request);
  if (!ctx) {
    return {
      ctx: null,
      failure: error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      ),
    };
  }
  if (ctx.actor.role !== "student") {
    return {
      ctx: null,
      failure: error(
        403,
        "FORBIDDEN",
        "Chỉ tài khoản học sinh mới được xem bảng điểm cá nhân.",
      ),
    };
  }
  return { ctx, failure: null };
}

export async function studentTranscriptGet(request: NextRequest) {
  try {
    const auth = await requireStudentActor(request);
    if (auth.failure) return auth.failure;
    const term = parseTranscriptQueryParams(request.nextUrl.searchParams);
    const data = await getOwnTranscript(auth.ctx, term);
    return json({ data, requestId: auth.ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function teachingAssignmentsGet(request: NextRequest) {
  try {
    const auth = await requireAssignmentAdmin(request, { mutate: false });
    if (auth.failure) return auth.failure;
    const schoolYear =
      request.nextUrl.searchParams.get("schoolYear")?.trim() || undefined;
    const data = await listTeachingAssignments(auth.ctx, schoolYear);
    return json({ data, requestId: auth.ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function teachingAssignmentsPut(request: NextRequest) {
  try {
    const auth = await requireAssignmentAdmin(request, { mutate: true });
    if (auth.failure) return auth.failure;
    const body = await readJsonObject(request);
    const allowedKeys = new Set([
      "schoolYear",
      "classId",
      "subject",
      "teacherId",
      "expectedRevision",
    ]);
    for (const key of Object.keys(body)) {
      if (!allowedKeys.has(key)) {
        return error(
          400,
          "INVALID_REQUEST",
          `Trường "${key}" không được phép gửi khi lưu phân công.`,
        );
      }
    }
    const expectedRevision =
      body.expectedRevision === undefined
        ? undefined
        : typeof body.expectedRevision === "number" &&
            Number.isInteger(body.expectedRevision) &&
            body.expectedRevision >= 0
          ? body.expectedRevision
          : NaN;
    if (expectedRevision !== undefined && Number.isNaN(expectedRevision)) {
      return error(400, "INVALID_REQUEST", "expectedRevision không hợp lệ.");
    }

    const data = await setTeachingAssignment(auth.ctx, {
      schoolYear:
        typeof body.schoolYear === "string" ? body.schoolYear : undefined,
      classId: body.classId,
      subject: body.subject,
      teacherId: body.teacherId,
      expectedRevision,
    });
    return json({ data, requestId: auth.ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function gradebooksGet(request: NextRequest) {
  try {
    const auth = await requireTeacherActor(request, { mutate: false });
    if (auth.failure) return auth.failure;
    if (
      request.nextUrl.searchParams.has("subject") ||
      request.nextUrl.searchParams.has("subjectCode")
    ) {
      return error(
        400,
        "SUBJECT_OVERRIDE_FORBIDDEN",
        "Không được chỉ định môn học; môn học được xác định từ phân công của phiên đăng nhập.",
        { subject: "Không được truyền tham số môn học." },
      );
    }
    const schoolYear =
      request.nextUrl.searchParams.get("schoolYear")?.trim() || undefined;
    const data = await listTeacherGradebooks(auth.ctx, schoolYear);
    return json({ data, requestId: auth.ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function gradebookTermGet(
  request: NextRequest,
  classId: string,
  termParam: string,
) {
  try {
    const auth = await requireTeacherActor(request, { mutate: false });
    if (auth.failure) return auth.failure;
    if (
      request.nextUrl.searchParams.has("subject") ||
      request.nextUrl.searchParams.has("subjectCode")
    ) {
      return error(
        400,
        "SUBJECT_OVERRIDE_FORBIDDEN",
        "Không được chỉ định môn học; môn học được xác định từ phân công của phiên đăng nhập.",
        { subject: "Không được truyền tham số môn học." },
      );
    }
    if (!UUID_RE.test(classId)) {
      return error(
        404,
        "NOT_FOUND",
        "Không tìm thấy lớp học trong phạm vi nhập điểm.",
      );
    }
    const data = await getTeacherGradebook(auth.ctx, {
      classId,
      term: termParam,
    });
    return json({ data, requestId: auth.ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function gradebookStudentPatch(
  request: NextRequest,
  classId: string,
  termParam: string,
  studentId: string,
) {
  try {
    const auth = await requireTeacherActor(request, { mutate: true });
    if (auth.failure) return auth.failure;
    if (
      request.nextUrl.searchParams.has("subject") ||
      request.nextUrl.searchParams.has("subjectCode")
    ) {
      return error(
        400,
        "SUBJECT_OVERRIDE_FORBIDDEN",
        "Không được chỉ định môn học; môn học được xác định từ phân công của phiên đăng nhập.",
        { subject: "Không được truyền tham số môn học." },
      );
    }
    if (!UUID_RE.test(classId) || !UUID_RE.test(studentId)) {
      return error(
        404,
        "NOT_FOUND",
        "Không tìm thấy lớp hoặc học sinh trong phạm vi bảng điểm.",
      );
    }
    const idempotencyKey = request.headers.get("idempotency-key") ?? "";
    const body = await readJsonObject(request);
    for (const key of Object.keys(body)) {
      if (key === "subject" || key === "subjectCode") {
        return error(
          400,
          "SUBJECT_OVERRIDE_FORBIDDEN",
          "Không được chỉ định môn học trong yêu cầu ghi điểm.",
          { [key]: "Trường môn học không được phép gửi lên." },
        );
      }
      if (key !== "expectedRevision" && key !== "scores") {
        return error(
          400,
          "INVALID_REQUEST",
          `Trường "${key}" không hợp lệ trong yêu cầu lưu điểm.`,
          { [key]: "Trường không được phép gửi." },
        );
      }
    }
    const data = await saveGrade(auth.ctx, {
      classId,
      term: termParam,
      studentId,
      expectedRevision: body.expectedRevision,
      scores: body.scores,
      idempotencyKey,
    });
    return json({ data, requestId: auth.ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function gradebookStudentVoidPost(
  request: NextRequest,
  classId: string,
  termParam: string,
  studentId: string,
) {
  try {
    const auth = await requireTeacherActor(request, { mutate: true });
    if (auth.failure) return auth.failure;
    if (
      request.nextUrl.searchParams.has("subject") ||
      request.nextUrl.searchParams.has("subjectCode")
    ) {
      return error(
        400,
        "SUBJECT_OVERRIDE_FORBIDDEN",
        "Không được chỉ định môn học; môn học được xác định từ phân công của phiên đăng nhập.",
        { subject: "Không được truyền tham số môn học." },
      );
    }
    if (!UUID_RE.test(classId) || !UUID_RE.test(studentId)) {
      return error(
        404,
        "NOT_FOUND",
        "Không tìm thấy lớp hoặc học sinh trong phạm vi bảng điểm.",
      );
    }
    const idempotencyKey = request.headers.get("idempotency-key") ?? "";
    const body = await readJsonObject(request);
    for (const key of Object.keys(body)) {
      if (key === "subject" || key === "subjectCode") {
        return error(
          400,
          "SUBJECT_OVERRIDE_FORBIDDEN",
          "Không được chỉ định môn học trong yêu cầu hủy điểm.",
          { [key]: "Trường môn học không được phép gửi lên." },
        );
      }
      if (
        key !== "expectedRevision" &&
        key !== "field" &&
        key !== "reason"
      ) {
        return error(
          400,
          "INVALID_REQUEST",
          `Trường "${key}" không hợp lệ trong yêu cầu hủy điểm.`,
          { [key]: "Trường không được phép gửi." },
        );
      }
    }
    const data = await voidGrade(auth.ctx, {
      classId,
      term: termParam,
      studentId,
      expectedRevision: body.expectedRevision,
      field: body.field,
      reason: body.reason,
      idempotencyKey,
    });
    return json({ data, requestId: auth.ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function gradebookImportsPost(
  request: NextRequest,
  classId: string,
  termParam: string,
) {
  try {
    const auth = await requireTeacherActor(request, { mutate: true });
    if (auth.failure) return auth.failure;
    if (
      request.nextUrl.searchParams.has("subject") ||
      request.nextUrl.searchParams.has("subjectCode")
    ) {
      return error(
        400,
        "SUBJECT_OVERRIDE_FORBIDDEN",
        "Không được chỉ định môn học; môn học được xác định từ phân công của phiên đăng nhập.",
        { subject: "Không được truyền tham số môn học." },
      );
    }
    if (!UUID_RE.test(classId)) {
      return error(
        404,
        "NOT_FOUND",
        "Không tìm thấy lớp học trong phạm vi nhập điểm.",
      );
    }
    if (
      !/multipart\/form-data/i.test(request.headers.get("content-type") ?? "")
    ) {
      return error(
        400,
        "INVALID_CSV",
        "Yêu cầu phải gửi tệp CSV dạng multipart/form-data.",
      );
    }
    const bodyBytes = await readBounded(
      request,
      MAX_GRADE_CSV_MULTIPART_BYTES,
      "CSV_TOO_LARGE",
      "Tệp CSV điểm vượt quá giới hạn 64 KiB.",
    );
    let form: FormData;
    try {
      form = await new Request("http://internal/upload", {
        method: "POST",
        headers: {
          "content-type": request.headers.get("content-type") ?? "",
        },
        body: new Uint8Array(bodyBytes),
      }).formData();
    } catch {
      return error(400, "INVALID_CSV", "Không thể đọc biểu mẫu tải tệp CSV.");
    }
    const keys = [...form.keys()];
    if (keys.some((k) => k === "subject" || k === "subjectCode")) {
      return error(
        400,
        "SUBJECT_OVERRIDE_FORBIDDEN",
        "Không được chỉ định môn học khi nhập CSV điểm.",
      );
    }
    if (keys.length !== 1 || keys[0] !== "file" || form.getAll("file").length !== 1) {
      return error(
        422,
        "INVALID_CSV",
        "Yêu cầu phải gửi đúng một tệp ở trường file.",
      );
    }
    const file = form.get("file");
    if (!(file instanceof File)) {
      return error(422, "INVALID_CSV", "Vui lòng chọn tệp CSV để nhập điểm.");
    }
    const csvBytes = new Uint8Array(await file.arrayBuffer());
    const data = await previewGradeImport(auth.ctx, {
      classId,
      term: termParam,
      filename: file.name || "grades.csv",
      bytes: csvBytes,
    });
    return json({ data, requestId: auth.ctx.requestId }, 201);
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function gradebookImportConfirmPost(
  request: NextRequest,
  classId: string,
  termParam: string,
  importId: string,
) {
  try {
    const auth = await requireTeacherActor(request, { mutate: true });
    if (auth.failure) return auth.failure;
    if (
      request.nextUrl.searchParams.has("subject") ||
      request.nextUrl.searchParams.has("subjectCode")
    ) {
      return error(
        400,
        "SUBJECT_OVERRIDE_FORBIDDEN",
        "Không được chỉ định môn học; môn học được xác định từ phân công của phiên đăng nhập.",
        { subject: "Không được truyền tham số môn học." },
      );
    }
    if (!UUID_RE.test(classId) || !UUID_RE.test(importId)) {
      return error(
        404,
        "NOT_FOUND",
        "Không tìm thấy bản xem trước nhập điểm.",
      );
    }
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType) {
      const body = await readJsonObject(request, 8 * 1024);
      const keys = Object.keys(body);
      if (keys.some((k) => k === "subject" || k === "subjectCode")) {
        return error(
          400,
          "SUBJECT_OVERRIDE_FORBIDDEN",
          "Không được chỉ định môn học khi xác nhận CSV.",
        );
      }
      if (keys.length > 0) {
        return error(
          400,
          "INVALID_REQUEST",
          "Nội dung xác nhận CSV không chấp nhận trường bổ sung.",
        );
      }
    }
    const data = await confirmGradeImport(auth.ctx, {
      classId,
      term: termParam,
      importId,
    });
    return json({ data, requestId: auth.ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}
