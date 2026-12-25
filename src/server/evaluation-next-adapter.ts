import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  EvaluationContractError,
  isPlainRecord,
  isValidBlindGroupId,
  isValidUuid,
  parseConfigVersionListQuery,
  parseExperimentResultListQuery,
  parseExperimentRunListQuery,
  parseRunExportQuery,
  parseTestSuiteVersionListQuery,
  type BlindVerdictReceiptDto,
} from "../contracts/evaluation.ts";
import type { RequestContext } from "../contracts/identity.ts";
import { EvaluationError } from "../modules/evaluation/public.ts";
import {
  cancelExperimentRun,
  closeBlindGradingSession,
  createBlindGradingSession,
  createConfigVersion,
  createExperimentRun,
  createTestSuiteVersion,
  exportExperimentRun,
  freezeConfig,
  freezeTestSuite,
  getBlindGradingSession,
  getBlindGradingSessionStats,
  getExperimentRun,
  listBlindGradingSessions,
  listConfigVersions,
  listExperimentResults,
  listExperimentRuns,
  listTestResultManualGradings,
  listTestSuiteVersions,
  recordTestResultManualGrading,
  submitGroupVerdict,
  summarizeExperimentRun,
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
const MAX_TEST_SUITE_BODY_BYTES = 1_048_576;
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
      TEST_SUITE_INTEGRITY_FAILED: 422,
      RUN_INTEGRITY_FAILED: 409,
      VECTOR_INDEX_MISMATCH: 409,
      VECTOR_INDEX_UNAVAILABLE: 503,
      DEPENDENCY_UNAVAILABLE: 503,
    } as const;
    return errorResponse(statuses[cause.code], cause.code);
  }
  return errorResponse(503, "DEPENDENCY_UNAVAILABLE");
}

/** Held-out cases go in through this API and never come back out. */
function withoutHeldoutCases<T extends { split: string; cases: unknown }>(
  suite: T,
): T | Omit<T, "cases"> {
  if (suite.split !== "heldout") return suite;
  const { cases, ...summary } = suite;
  void cases;
  return summary;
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

async function readBoundedBody(
  request: NextRequest,
  maxBytes = MAX_BODY_BYTES,
): Promise<Uint8Array> {
  const lengthHeader = request.headers.get("content-length")?.trim();
  if (
    lengthHeader &&
    /^\d+$/.test(lengthHeader) &&
    Number(lengthHeader) > maxBytes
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
        if (size > maxBytes) {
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
  maxBytes = MAX_BODY_BYTES,
): Promise<Record<string, unknown>> {
  if (
    !/^application\/json(?:\s*;|\s*$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  ) {
    throw new RequestError(400, "INVALID_REQUEST");
  }
  const bytes = await readBoundedBody(request, maxBytes);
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

export async function testSuiteVersionsGet(
  request: NextRequest,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, false);
    let query: ReturnType<typeof parseTestSuiteVersionListQuery>;
    try {
      query = parseTestSuiteVersionListQuery(request.nextUrl.searchParams);
    } catch {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const page = await listTestSuiteVersions(ctx, query);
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

export async function testSuiteVersionsPost(
  request: NextRequest,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, true);
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const body = await readJsonObjectBody(request, MAX_TEST_SUITE_BODY_BYTES);
    const created = withoutHeldoutCases(
      await createTestSuiteVersion(ctx, body),
    );
    return jsonResponse(created, ctx.requestId, 201);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function testSuiteVersionFreezePost(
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
    const frozen = withoutHeldoutCases(await freezeTestSuite(ctx, id));
    return jsonResponse(frozen, ctx.requestId, 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function experimentRunsGet(
  request: NextRequest,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, false);
    let query: ReturnType<typeof parseExperimentRunListQuery>;
    try {
      query = parseExperimentRunListQuery(request.nextUrl.searchParams);
    } catch {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const page = await listExperimentRuns(ctx, query);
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

export async function experimentRunsPost(
  request: NextRequest,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, true);
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const idempotencyKey = request.headers.get("idempotency-key");
    const body = await readJsonObjectBody(request);
    const { run } = await createExperimentRun(ctx, body, idempotencyKey);
    return jsonResponse(run, ctx.requestId, 202);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function experimentRunGet(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, false);
    if (!isValidUuid(id)) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const run = await getExperimentRun(ctx, id);
    return jsonResponse(run, ctx.requestId, 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function experimentRunResultsGet(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, false);
    if (!isValidUuid(id)) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    let query: ReturnType<typeof parseExperimentResultListQuery>;
    try {
      query = parseExperimentResultListQuery(request.nextUrl.searchParams);
    } catch {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const page = await listExperimentResults(ctx, id, query);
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

export async function experimentRunCancelPost(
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
    const body = await readJsonObjectBody(request);
    const updated = await cancelExperimentRun(ctx, id, body);
    return jsonResponse(updated, ctx.requestId, 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function experimentRunSummaryGet(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, false);
    if (!isValidUuid(id)) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const summary = await summarizeExperimentRun(ctx, id);
    return jsonResponse(summary, ctx.requestId, 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function experimentRunExportGet(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, false);
    if (!isValidUuid(id)) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    let query: ReturnType<typeof parseRunExportQuery>;
    try {
      query = parseRunExportQuery(request.nextUrl.searchParams);
    } catch {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const artifact = await exportExperimentRun(ctx, id, query.format);
    return new NextResponse(artifact.body, {
      status: 200,
      headers: {
        ...NO_STORE_HEADERS,
        "Content-Type": artifact.contentType,
        "Content-Disposition": `attachment; filename="${artifact.filename}"`,
        "X-Content-Type-Options": "nosniff",
        "X-Export-Sha256": artifact.sha256,
        "X-Export-Rows": String(artifact.rowCount),
        "X-Request-Id": ctx.requestId,
      },
    });
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function testResultGradingsGet(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, false);
    if (!isValidUuid(id)) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const gradings = await listTestResultManualGradings(ctx, id);
    return jsonResponse(gradings, ctx.requestId, 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function testResultGradingsPost(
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
    const idempotencyKey = request.headers.get("idempotency-key");
    const body = await readJsonObjectBody(request);
    const { audit, created } = await recordTestResultManualGrading(
      ctx,
      id,
      body,
      idempotencyKey,
    );
    return jsonResponse(audit, ctx.requestId, created ? 201 : 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function blindGradingSessionsGet(
  request: NextRequest,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, false);
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const sessions = await listBlindGradingSessions(ctx);
    return jsonResponse({ sessions }, ctx.requestId, 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function blindGradingSessionsPost(
  request: NextRequest,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, true);
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const body = await readJsonObjectBody(request);
    const session = await createBlindGradingSession(ctx, body);
    return jsonResponse(session, ctx.requestId, 201);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function blindGradingSessionGet(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, false);
    if (!isValidUuid(id)) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const session = await getBlindGradingSession(ctx, id);
    return jsonResponse(session, ctx.requestId, 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function blindGradingSessionClose(
  request: NextRequest, id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, true);
    if (!isValidUuid(id) || request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    return jsonResponse(await closeBlindGradingSession(ctx, id), ctx.requestId, 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function blindGradingSessionStatsGet(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, false);
    if (!isValidUuid(id)) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const stats = await getBlindGradingSessionStats(ctx, id);
    return jsonResponse(stats, ctx.requestId, 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function blindGradingGroupVerdictsPost(
  request: NextRequest,
  groupId: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStaff(request, true);
    if (!isValidBlindGroupId(groupId)) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const idempotencyKey = request.headers.get("idempotency-key");
    const body = await readJsonObjectBody(request);
    const result = await submitGroupVerdict(ctx, groupId, body, idempotencyKey);
    const recordedCount =
      result.mode === "recheck" ? result.rechecks.length : result.audits.length;
    const submittedAt =
      result.mode === "recheck"
        ? (result.rechecks[0]?.submittedAt ?? new Date().toISOString())
        : (result.audits[0]?.submittedAt ?? new Date().toISOString());
    const receipt: BlindVerdictReceiptDto = {
      groupId,
      mode: result.mode,
      recordedCount,
      graded: true,
      revision: result.audits[0]?.revision,
      submittedAt,
    };
    return jsonResponse(receipt, ctx.requestId, result.created ? 201 : 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}
