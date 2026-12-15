import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { TimetableErrorCode } from "../contracts/timetable.ts";
import {
  TimetableError,
  parseTimetableViewQueryParams,
} from "../modules/timetable/public.ts";
import {
  hasPermission,
  readAuthConfig,
  resolveSession,
  validCsrf,
} from "./composition/identity.ts";
import {
  cloneTimetableToDraft,
  generateTimetableDraft,
  getMyTimetable,
  getTimetablePlan,
  publishTimetableDraft,
  saveTimetableDraft,
} from "./composition/timetable.ts";
import { hasDuplicateJsonKeys } from "./json-request.ts";
import { SESSION_COOKIE } from "./next-adapter.ts";

const noStore = { "Cache-Control": "private, no-store" };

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

async function readJsonObject(
  request: NextRequest,
  maxBytes = 128 * 1024,
): Promise<Record<string, unknown>> {
  if (
    !/^application\/json(?:\s*;|\s*$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  ) {
    throw new RequestError(400, "INVALID_REQUEST", "Yêu cầu phải gửi JSON.");
  }
  const length = request.headers.get("content-length");
  if (length && /^\d+$/.test(length) && Number(length) > maxBytes) {
    throw new RequestError(413, "INVALID_REQUEST", "Dữ liệu yêu cầu quá lớn.");
  }
  if (!request.body) return {};
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new RequestError(
          413,
          "INVALID_REQUEST",
          "Dữ liệu yêu cầu quá lớn.",
        );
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
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    throw new RequestError(
      400,
      "INVALID_REQUEST",
      "Dữ liệu UTF-8 không hợp lệ.",
    );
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
  if (cause instanceof TimetableError) {
    const statuses: Record<TimetableErrorCode, number> = {
      UNAUTHENTICATED: 401,
      FORBIDDEN: 403,
      NOT_FOUND: 404,
      INVALID_REQUEST: 400,
      REVISION_CONFLICT: 409,
      LOCKED_SLOT_CONFLICT: 409,
      VALIDATION_FAILED: 422,
      SOLVER_INFEASIBLE: 422,
      SOLVER_LIMIT: 422,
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
    "Chưa thể xử lý yêu cầu thời khóa biểu. Vui lòng thử lại sau.",
  );
}

async function requireTimetableAdmin(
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
        "Bạn không có quyền quản lý thời khóa biểu.",
      ),
    };
  }
  return { ctx, failure: null };
}

export async function timetablesGet(request: NextRequest) {
  try {
    const auth = await requireTimetableAdmin(request, { mutate: false });
    if (auth.failure) return auth.failure;
    const schoolYear =
      request.nextUrl.searchParams.get("schoolYear")?.trim() || undefined;
    const term = request.nextUrl.searchParams.get("term") ?? undefined;
    const data = await getTimetablePlan(auth.ctx, { schoolYear, term });
    return json({ data, requestId: auth.ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function timetablesPut(request: NextRequest) {
  try {
    const auth = await requireTimetableAdmin(request, { mutate: true });
    if (auth.failure) return auth.failure;
    const body = await readJsonObject(request);

    if (body.cloneFromVersionId !== undefined) {
      const allowedCloneKeys = new Set([
        "schoolYear",
        "term",
        "cloneFromVersionId",
        "expectedVersionId",
        "expectedRevision",
      ]);
      for (const key of Object.keys(body)) {
        if (!allowedCloneKeys.has(key)) {
          return error(
            400,
            "INVALID_REQUEST",
            `Trường "${key}" không được phép gửi khi sao chép phiên bản.`,
          );
        }
      }
      const data = await cloneTimetableToDraft(auth.ctx, {
        schoolYear: body.schoolYear,
        term: body.term,
        sourceVersionId: body.cloneFromVersionId,
        expectedVersionId: body.expectedVersionId,
        expectedRevision: body.expectedRevision,
      });
      return json({ data, requestId: auth.ctx.requestId });
    }

    const allowedKeys = new Set([
      "schoolYear",
      "term",
      "expectedVersionId",
      "expectedRevision",
      "activeDays",
      "periods",
      "gradeSlots",
      "quotas",
      "lessons",
    ]);
    for (const key of Object.keys(body)) {
      if (!allowedKeys.has(key)) {
        return error(
          400,
          "INVALID_REQUEST",
          `Trường "${key}" không được phép gửi khi lưu bản nháp thời khóa biểu.`,
        );
      }
    }

    const data = await saveTimetableDraft(auth.ctx, {
      schoolYear: body.schoolYear,
      term: body.term,
      expectedVersionId: body.expectedVersionId,
      expectedRevision: body.expectedRevision,
      activeDays: body.activeDays,
      periods: body.periods,
      gradeSlots: body.gradeSlots,
      quotas: body.quotas,
      lessons: body.lessons,
    });
    return json({ data, requestId: auth.ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function timetablesGeneratePost(request: NextRequest) {
  try {
    const auth = await requireTimetableAdmin(request, { mutate: true });
    if (auth.failure) return auth.failure;
    const body = await readJsonObject(request);
    const allowedKeys = new Set([
      "schoolYear",
      "term",
      "expectedVersionId",
      "expectedRevision",
      "maxNodes",
    ]);
    for (const key of Object.keys(body)) {
      if (!allowedKeys.has(key)) {
        return error(
          400,
          "INVALID_REQUEST",
          `Trường "${key}" không được phép gửi khi sinh lịch.`,
        );
      }
    }
    const data = await generateTimetableDraft(auth.ctx, {
      schoolYear: body.schoolYear,
      term: body.term,
      expectedVersionId: body.expectedVersionId,
      expectedRevision: body.expectedRevision,
      maxNodes: body.maxNodes,
    });
    return json({ data, requestId: auth.ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function timetablesPublishPost(request: NextRequest) {
  try {
    const auth = await requireTimetableAdmin(request, { mutate: true });
    if (auth.failure) return auth.failure;
    const body = await readJsonObject(request);
    const allowedKeys = new Set([
      "schoolYear",
      "term",
      "expectedVersionId",
      "expectedRevision",
    ]);
    for (const key of Object.keys(body)) {
      if (!allowedKeys.has(key)) {
        return error(
          400,
          "INVALID_REQUEST",
          `Trường "${key}" không được phép gửi khi công bố lịch.`,
        );
      }
    }
    const data = await publishTimetableDraft(auth.ctx, {
      schoolYear: body.schoolYear,
      term: body.term,
      expectedVersionId: body.expectedVersionId,
      expectedRevision: body.expectedRevision,
    });
    return json({ data, requestId: auth.ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function myTimetableGet(request: NextRequest) {
  try {
    const { ctx } = await authenticate(request);
    if (!ctx) {
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    }
    if (ctx.actor.role !== "student" && ctx.actor.role !== "teacher") {
      return error(
        403,
        "FORBIDDEN",
        "Chỉ tài khoản học sinh hoặc giáo viên mới được xem thời khóa biểu cá nhân tại đây.",
      );
    }
    const term = parseTimetableViewQueryParams(request.nextUrl.searchParams);
    const data = await getMyTimetable(ctx, term);
    return json({ data, requestId: ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}
