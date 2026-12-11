import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  MAX_AVATAR_BYTES,
  MAX_ZIP_BYTES,
  type StudentManagementErrorCode,
} from "../contracts/students.ts";
import {
  hasPermission,
  readAuthConfig,
  resolveSession,
  validCsrf,
} from "./composition/identity.ts";
import {
  confirmStudentImport,
  createSingleStudent,
  listStudentsAndCatalog,
  previewStudentImport,
  provisionStudentAccount,
  provisionStudentAccountsBatch,
  readStagedImportAvatar,
  readStudentAvatar,
} from "./composition/student-management.ts";
import { StudentManagementError } from "../modules/student-management/public.ts";
import { SESSION_COOKIE } from "./next-adapter.ts";

const noStore = { "Cache-Control": "private, no-store" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SINGLE_MULTIPART_BYTES = MAX_AVATAR_BYTES + 64 * 1024;
const MAX_ZIP_MULTIPART_BYTES = MAX_ZIP_BYTES + 64 * 1024;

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
) {
  return json(
    {
      error: fieldErrors ? { code, message, fieldErrors } : { code, message },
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
  tooLargeCode: "AVATAR_TOO_LARGE" | "ZIP_TOO_LARGE" | "INVALID_REQUEST",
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

function mapFailure(cause: unknown) {
  if (cause instanceof RequestError) {
    return error(cause.status, cause.code, cause.message);
  }
  if (cause instanceof StudentManagementError) {
    const statuses: Record<StudentManagementErrorCode, number> = {
      FORBIDDEN: 403,
      NOT_FOUND: 404,
      INVALID_STUDENT: 422,
      INVALID_AVATAR: 422,
      AVATAR_TOO_LARGE: 413,
      AVATAR_LOCKED: 409,
      DUPLICATE_STUDENT_CODE: 409,
      DUPLICATE_EMAIL: 409,
      INVALID_CLASS: 422,
      INVALID_ZIP: 422,
      ZIP_TOO_LARGE: 413,
      IMPORT_EXPIRED: 409,
      IMPORT_INVALID_STATE: 409,
      EMAIL_CONFLICT: 409,
      PROVISIONING_IN_PROGRESS: 409,
      KEYCLOAK_UNAVAILABLE: 503,
      DEPENDENCY_UNAVAILABLE: 503,
    };
    return error(
      statuses[cause.code],
      cause.code,
      cause.message,
      cause.fieldErrors,
    );
  }
  return error(
    503,
    "STUDENTS_UNAVAILABLE",
    "Chưa thể xử lý yêu cầu quản lý học sinh. Vui lòng thử lại sau.",
  );
}

function imageResponse(bytes: Uint8Array, mediaType: string) {
  return new Response(new Uint8Array(bytes).buffer, {
    headers: {
      ...noStore,
      "Content-Type": mediaType,
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": "sandbox",
    },
  });
}

export async function studentsGet(request: NextRequest) {
  try {
    const { ctx } = await authenticate(request);
    if (!ctx) {
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    }
    const result = await listStudentsAndCatalog(ctx);
    return json({ data: result, requestId: ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function studentsPost(request: NextRequest) {
  try {
    const { config, ctx } = await authenticate(request);
    if (!ctx) {
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    }
    if (
      ctx.actor.role !== "staff" ||
      !hasPermission(ctx, "students:manage") ||
      !verifyMutationSecurity(request, config, ctx)
    ) {
      return error(403, "FORBIDDEN", "Bạn không có quyền quản lý học sinh.");
    }

    const bytes = await readBounded(
      request,
      MAX_SINGLE_MULTIPART_BYTES,
      "AVATAR_TOO_LARGE",
      "Tệp ảnh đại diện vượt quá giới hạn 2 MiB.",
    );
    let form: FormData;
    try {
      form = await new Response(new Uint8Array(bytes).buffer, {
        headers: { "content-type": request.headers.get("content-type") ?? "" },
      }).formData();
    } catch {
      throw new RequestError(
        400,
        "INVALID_REQUEST",
        "Biểu mẫu tạo học sinh không hợp lệ.",
      );
    }

    const expectedFields = [
      "studentCode",
      "email",
      "fullName",
      "birthYear",
      "gender",
      "classCode",
      "schoolYear",
      "qualification",
      "subject",
      "avatar",
    ];
    if (
      [...form.keys()].some(
        (k) => !expectedFields.includes(k) || form.getAll(k).length !== 1,
      )
    ) {
      throw new RequestError(
        422,
        "INVALID_STUDENT",
        "Danh sách trường gửi lên không khớp hợp đồng.",
      );
    }
    const text = (key: string) => {
      const value = form.get(key);
      if (typeof value !== "string") {
        throw new RequestError(
          422,
          "INVALID_STUDENT",
          "Dữ liệu văn bản không hợp lệ.",
        );
      }
      return value;
    };
    const avatarFile = form.get("avatar");
    if (!(avatarFile instanceof File)) {
      throw new RequestError(
        422,
        "INVALID_AVATAR",
        "Ảnh đại diện là bắt buộc.",
      );
    }

    const created = await createSingleStudent(ctx, {
      ...(form.has("qualification") || form.has("subject")
        ? {
            teacher: {
              qualification: form.has("qualification")
                ? text("qualification")
                : "",
              subject: form.has("subject") ? text("subject") : "",
            },
          }
        : {}),
      studentCode: text("studentCode"),
      email: text("email"),
      fullName: text("fullName"),
      birthYear: text("birthYear"),
      gender: text("gender"),
      classCode: text("classCode"),
      schoolYear: text("schoolYear"),
      avatar: {
        name: avatarFile.name,
        mediaType: avatarFile.type,
        bytes: new Uint8Array(await avatarFile.arrayBuffer()),
      },
    });
    return json({ data: created, requestId: ctx.requestId }, 201);
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function studentPatch(request: NextRequest, id: string) {
  try {
    const { config, ctx } = await authenticate(request);
    if (!ctx) {
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    }
    if (
      ctx.actor.role !== "staff" ||
      !hasPermission(ctx, "students:manage") ||
      !verifyMutationSecurity(request, config, ctx)
    ) {
      return error(403, "FORBIDDEN", "Bạn không có quyền quản lý học sinh.");
    }
    if (!UUID.test(id)) {
      return error(400, "INVALID_REQUEST", "Mã hồ sơ học sinh không hợp lệ.");
    }
    const contentType = request.headers.get("content-type") ?? "";
    if (/multipart\/form-data/i.test(contentType)) {
      return error(
        409,
        "AVATAR_LOCKED",
        "Ảnh đại diện đã bị khóa sau khi tạo hồ sơ và không thể thay đổi.",
      );
    }
    const bytes = await readBounded(
      request,
      8 * 1024,
      "INVALID_REQUEST",
      "Yêu cầu quá lớn.",
    );
    let body: Record<string, unknown> = {};
    if (bytes.byteLength > 0) {
      try {
        const parsed = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        );
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return error(
            400,
            "INVALID_REQUEST",
            "Dữ liệu cập nhật không hợp lệ.",
          );
        }
        body = parsed as Record<string, unknown>;
      } catch {
        return error(400, "INVALID_REQUEST", "JSON không hợp lệ.");
      }
    }
    const avatarKeys = [
      "avatar",
      "avatarStorageKey",
      "avatar_storage_key",
      "avatarMediaType",
      "avatar_media_type",
      "avatarByteSize",
      "avatar_byte_size",
      "avatarSha256",
      "avatar_sha256",
      "avatarLockedAt",
      "avatar_locked_at",
    ];
    if (avatarKeys.some((key) => Object.hasOwn(body, key))) {
      return error(
        409,
        "AVATAR_LOCKED",
        "Ảnh đại diện đã bị khóa sau khi tạo hồ sơ và không thể thay đổi.",
      );
    }
    return error(
      400,
      "INVALID_REQUEST",
      "Thao tác cập nhật này không được hỗ trợ trong phạm vi T23.",
    );
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function studentAvatarGet(request: NextRequest, id: string) {
  try {
    const { ctx } = await authenticate(request);
    if (!ctx) {
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    }
    if (!UUID.test(id)) {
      return error(400, "INVALID_REQUEST", "Mã hồ sơ học sinh không hợp lệ.");
    }
    const avatar = await readStudentAvatar(ctx, id);
    return imageResponse(avatar.bytes, avatar.mediaType);
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function studentAvatarMutateBlocked(
  request: NextRequest,
  id: string,
) {
  try {
    const { config, ctx } = await authenticate(request);
    if (!ctx) {
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    }
    if (
      ctx.actor.role !== "staff" ||
      !hasPermission(ctx, "students:manage") ||
      !verifyMutationSecurity(request, config, ctx)
    ) {
      return error(403, "FORBIDDEN", "Bạn không có quyền quản lý học sinh.");
    }
    if (!UUID.test(id)) {
      return error(400, "INVALID_REQUEST", "Mã hồ sơ học sinh không hợp lệ.");
    }
    return error(
      409,
      "AVATAR_LOCKED",
      "Ảnh đại diện đã bị khóa sau khi tạo hồ sơ và không thể thay đổi hoặc xóa.",
    );
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function studentImportsPost(request: NextRequest) {
  try {
    const { config, ctx } = await authenticate(request);
    if (!ctx) {
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    }
    if (
      ctx.actor.role !== "staff" ||
      !hasPermission(ctx, "students:manage") ||
      !verifyMutationSecurity(request, config, ctx)
    ) {
      return error(
        403,
        "FORBIDDEN",
        "Bạn không có quyền nhập danh sách học sinh.",
      );
    }

    const bytes = await readBounded(
      request,
      MAX_ZIP_MULTIPART_BYTES,
      "ZIP_TOO_LARGE",
      "Tệp ZIP vượt quá giới hạn 25 MiB.",
    );
    let form: FormData;
    try {
      form = await new Response(new Uint8Array(bytes).buffer, {
        headers: { "content-type": request.headers.get("content-type") ?? "" },
      }).formData();
    } catch {
      throw new RequestError(
        400,
        "INVALID_REQUEST",
        "Biểu mẫu tải lên ZIP không hợp lệ.",
      );
    }

    const keys = [...form.keys()];
    if (
      keys.length !== 1 ||
      keys[0] !== "file" ||
      form.getAll("file").length !== 1
    ) {
      throw new RequestError(
        422,
        "INVALID_ZIP",
        "Yêu cầu phải gửi đúng một tệp ở trường file.",
      );
    }
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new RequestError(422, "INVALID_ZIP", "Thiếu tệp ZIP tải lên.");
    }
    const preview = await previewStudentImport(ctx, {
      filename: file.name || "students.zip",
      bytes: new Uint8Array(await file.arrayBuffer()),
    });
    return json({ data: preview, requestId: ctx.requestId }, 201);
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function studentImportRowAvatarGet(
  request: NextRequest,
  id: string,
  rowNumberRaw: string,
) {
  try {
    const { ctx } = await authenticate(request);
    if (!ctx) {
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    }
    if (!UUID.test(id) || !/^[1-9]\d*$/.test(rowNumberRaw)) {
      return error(400, "INVALID_REQUEST", "Tham số xem trước không hợp lệ.");
    }
    const rowNumber = Number(rowNumberRaw);
    if (!Number.isSafeInteger(rowNumber)) {
      return error(400, "INVALID_REQUEST", "Số dòng không hợp lệ.");
    }
    const staged = await readStagedImportAvatar(ctx, id, rowNumber);
    return imageResponse(staged.bytes, staged.mediaType);
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function studentImportConfirmationsPost(
  request: NextRequest,
  id: string,
) {
  try {
    const { config, ctx } = await authenticate(request);
    if (!ctx) {
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    }
    if (
      ctx.actor.role !== "staff" ||
      !hasPermission(ctx, "students:manage") ||
      !verifyMutationSecurity(request, config, ctx)
    ) {
      return error(
        403,
        "FORBIDDEN",
        "Bạn không có quyền xác nhận nhập học sinh.",
      );
    }
    if (!UUID.test(id)) {
      return error(400, "INVALID_REQUEST", "Mã phiên nhập không hợp lệ.");
    }
    const body = await readBounded(
      request,
      1024,
      "INVALID_REQUEST",
      "Yêu cầu quá lớn.",
    );
    if (body.byteLength > 0) {
      try {
        const parsed = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(body),
        );
        if (
          !parsed ||
          typeof parsed !== "object" ||
          Array.isArray(parsed) ||
          Object.keys(parsed).length > 0
        ) {
          return error(
            400,
            "INVALID_REQUEST",
            "Nội dung xác nhận không hợp lệ.",
          );
        }
      } catch {
        return error(400, "INVALID_REQUEST", "JSON không hợp lệ.");
      }
    }
    const confirmed = await confirmStudentImport(ctx, id);
    return json({ data: confirmed, requestId: ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function studentAccountProvisioningPost(
  request: NextRequest,
  id: string,
) {
  try {
    const { config, ctx } = await authenticate(request);
    if (!ctx) {
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    }
    if (
      ctx.actor.role !== "staff" ||
      !hasPermission(ctx, "students:manage") ||
      !verifyMutationSecurity(request, config, ctx)
    ) {
      return error(
        403,
        "FORBIDDEN",
        "Bạn không có quyền cấp tài khoản học sinh.",
      );
    }
    if (!UUID.test(id)) {
      return error(400, "INVALID_REQUEST", "Mã học sinh không hợp lệ.");
    }
    const result = await provisionStudentAccount(ctx, id);
    return json({ data: result, requestId: ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}

export async function studentsBatchAccountProvisioningPost(
  request: NextRequest,
) {
  try {
    const { config, ctx } = await authenticate(request);
    if (!ctx) {
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    }
    if (
      ctx.actor.role !== "staff" ||
      !hasPermission(ctx, "students:manage") ||
      !verifyMutationSecurity(request, config, ctx)
    ) {
      return error(
        403,
        "FORBIDDEN",
        "Bạn không có quyền cấp tài khoản học sinh.",
      );
    }
    if (
      !/^application\/json(?:\s*;|\s*$)/i.test(
        request.headers.get("content-type") ?? "",
      )
    ) {
      return error(400, "INVALID_REQUEST", "Yêu cầu phải gửi JSON.");
    }
    const bytes = await readBounded(
      request,
      32 * 1024,
      "INVALID_REQUEST",
      "Yêu cầu quá lớn.",
    );
    let body: unknown;
    try {
      body = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
    } catch {
      return error(400, "INVALID_REQUEST", "JSON không hợp lệ.");
    }
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1 ||
      !("studentIds" in body) ||
      !Array.isArray(body.studentIds) ||
      body.studentIds.some((id) => typeof id !== "string" || !UUID.test(id))
    ) {
      return error(
        422,
        "INVALID_STUDENT",
        "Danh sách mã học sinh cấp tài khoản không hợp lệ.",
      );
    }
    const result = await provisionStudentAccountsBatch(ctx, body.studentIds);
    return json({ data: result, requestId: ctx.requestId });
  } catch (cause) {
    return mapFailure(cause);
  }
}
