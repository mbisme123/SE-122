import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  EvaluationContractError,
  isPlainRecord,
  isValidUuid,
  parseConfigVersionListQuery,
} from "../contracts/evaluation.ts";
import type { RequestContext } from "../contracts/identity.ts";
import { EvaluationError } from "../modules/evaluation/public.ts";
import {
  createConfigVersion,
  freezeConfig,
  listConfigVersions,
} from "./composition/evaluation.ts";
import {
  readAuthConfig,
  touchSessionNonBlocking,
  validCsrf,
  verifySessionReadOnly,
  type AuthConfig,
} from "./composition/identity.ts";
import { inspectJsonStructure } from "./json-request.ts";
import { SESSION_COOKIE } from "./next-adapter.ts";

const MAX_BODY_BYTES = 131_072;
const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

class RequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(
    status: number,
    code: string,
    message = "Không thể xử lý yêu cầu.",
  ) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function jsonResponse(data: unknown, requestId: string, status = 200) {
  return NextResponse.json(
    { data, requestId },
    { status, headers: NO_STORE_HEADERS },
  );
}

function errorResponse(
  status: number,
  code: string,
  message = "Không thể xử lý yêu cầu.",
) {
  return NextResponse.json(
    { error: { code, message }, requestId: randomUUID() },
    { status, headers: NO_STORE_HEADERS },
  );
}

function handleFailure(cause: unknown): NextResponse {
  if (cause instanceof RequestError) {
    return errorResponse(cause.status, cause.code, cause.message);
  }
  if (cause instanceof EvaluationContractError) {
    return errorResponse(422, cause.code, "Dữ liệu cấu hình không hợp lệ.");
  }
  if (cause instanceof EvaluationError) {
    const statuses = {
      UNAUTHENTICATED: 401,
      FORBIDDEN: 403,
      INVALID_INPUT: 422,
      UNSUPPORTED_CAPABILITY: 422,
      NOT_FOUND: 404,
      CONFLICT: 409,
      CORPUS_INTEGRITY_FAILED: 409,
      VECTOR_INDEX_MISMATCH: 409,
      VECTOR_INDEX_UNAVAILABLE: 503,
      DEPENDENCY_UNAVAILABLE: 503,
    } as const;
    return errorResponse(statuses[cause.code], cause.code);
  }
  return errorResponse(503, "DEPENDENCY_UNAVAILABLE");
}

async function authenticateStaff(
  request: NextRequest,
  requireMutationCsrf: boolean,
): Promise<{ ctx: RequestContext; config: AuthConfig }> {
  const config = readAuthConfig();
  const ctx = await verifySessionReadOnly(
    request.cookies.get(SESSION_COOKIE)?.value ?? "",
    new Date(),
  );
  if (!ctx) {
    throw new RequestError(
      401,
      "UNAUTHENTICATED",
      "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
    );
  }
  if (ctx.actor.role !== "staff") {
    throw new RequestError(403, "FORBIDDEN", "Bạn không có quyền truy cập.");
  }
  if (
    requireMutationCsrf &&
    (request.headers.get("origin") !== config.appUrl.origin ||
      !validCsrf(
        ctx.sessionBindingHash,
        request.headers.get("x-csrf-token") ?? "",
        config,
      ))
  ) {
    throw new RequestError(403, "FORBIDDEN", "Không thể xác thực yêu cầu.");
  }
  await touchSessionNonBlocking(ctx.sessionBindingHash, ctx.now);
  return { ctx, config };
}

async function readBoundedBody(request: NextRequest): Promise<Uint8Array> {
  const lengthHeader = request.headers.get("content-length")?.trim();
  if (
    lengthHeader &&
    /^\d+$/.test(lengthHeader) &&
    Number(lengthHeader) > MAX_BODY_BYTES
  ) {
    throw new RequestError(413, "INVALID_REQUEST");
  }

  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.length;
        if (size > MAX_BODY_BYTES) {
          await reader.cancel().catch(() => {});
          throw new RequestError(413, "INVALID_REQUEST");
        }
        chunks.push(part.value);
      }
    } finally {
      reader.releaseLock();
    }
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function parseJsonObjectBytes(bytes: Uint8Array): Record<string, unknown> {
  let raw: string;
  let parsed: unknown;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    parsed = JSON.parse(raw);
  } catch {
    throw new RequestError(400, "INVALID_REQUEST");
  }

  if (!isPlainRecord(parsed)) {
    throw new RequestError(400, "INVALID_REQUEST");
  }

  const inspection = inspectJsonStructure(raw, 32);
  if (
    !inspection.valid ||
    inspection.hasDuplicateKeys ||
    inspection.depthExceeded
  ) {
    throw new RequestError(400, "INVALID_REQUEST");
  }

  return parsed;
}

async function readJsonObjectBody(
  request: NextRequest,
): Promise<Record<string, unknown>> {
  if (
    !/^application\/json(?:\s*;|\s*$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  ) {
    throw new RequestError(400, "INVALID_REQUEST");
  }
  const bytes = await readBoundedBody(request);
  return parseJsonObjectBytes(bytes);
}

async function readEmptyOrEmptyObjectBody(request: NextRequest): Promise<void> {
  const bytes = await readBoundedBody(request);
  if (bytes.byteLength === 0) return;

  if (
    !/^application\/json(?:\s*;|\s*$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  ) {
    throw new RequestError(400, "INVALID_REQUEST");
  }
  const parsed = parseJsonObjectBytes(bytes);
  if (Object.getOwnPropertyNames(parsed).length > 0) {
    throw new RequestError(
      422,
      "INVALID_INPUT",
      "Yêu cầu đóng băng không nhận thêm trường dữ liệu.",
    );
  }
}

export async function configVersionsGet(
  request: NextRequest,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, false);
    let query: ReturnType<typeof parseConfigVersionListQuery>;
    try {
      query = parseConfigVersionListQuery(request.nextUrl.searchParams);
    } catch {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const page = await listConfigVersions(
      ctx,
      new URLSearchParams({
        page: String(query.page),
        pageSize: String(query.pageSize),
      }),
    );
    return NextResponse.json(
      {
        data: page.items,
        pagination: page.pagination,
        requestId: ctx.requestId,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function configVersionsPost(
  request: NextRequest,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, true);
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const body = await readJsonObjectBody(request);
    const created = await createConfigVersion(ctx, body);
    return jsonResponse(created, ctx.requestId, 201);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function configVersionFreezePost(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, true);
    if (!isValidUuid(id)) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    await readEmptyOrEmptyObjectBody(request);
    const frozen = await freezeConfig(ctx, id);
    return jsonResponse(frozen, ctx.requestId, 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}
