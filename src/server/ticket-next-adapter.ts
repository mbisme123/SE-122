import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { RequestContext } from "../contracts/identity.ts";
import {
  parseConfirmActionInput,
  parseIdempotencyKey,
  parseTicketCloseInput,
  parseTicketListQuery,
  parseTicketSubmissionPreviewInput,
  type ReplyDraftInput,
  type ReplyPreviewInput,
  type TicketDraftInput,
  type TicketEditInput,
} from "../contracts/tickets.ts";
import {
  closeTicket,
  createTicketDraft,
  draftTicketReply,
  editTicketDraft,
  getTicket,
  listTickets,
  previewReply,
  previewSubmission,
  publishReply,
  submitTicket,
} from "./advisory-tickets.ts";
import { readAuthConfig, validCsrf, type AuthConfig } from "./auth-config.ts";
import {
  touchSessionNonBlocking,
  verifySessionReadOnly,
} from "./identity-access.ts";
import { inspectJsonStructure } from "./json-request.ts";
import { SESSION_COOKIE } from "./next-adapter.ts";
import { TicketError } from "./ticket-errors.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
  if (cause instanceof TicketError) {
    const statuses = {
      UNAUTHENTICATED: 401,
      INVALID_INPUT: 422,
      FORBIDDEN: 403,
      CONFIRMATION_INVALID: 403,
      NOT_FOUND: 404,
      TICKET_CONFLICT: 409,
      TICKET_BUSY: 409,
      TICKET_CAPACITY: 429,
      DEFAULT_STAFF_UNAVAILABLE: 503,
      AI_DRAFT_BLOCKED: 422,
      AI_DRAFT_UNAVAILABLE: 503,
      DEPENDENCY_UNAVAILABLE: 503,
    } as const;
    return errorResponse(statuses[cause.code], cause.code);
  }
  return errorResponse(503, "DEPENDENCY_UNAVAILABLE");
}

async function authenticate(
  request: NextRequest,
  options?: {
    requireStudent?: boolean;
    requireRole?: "student" | "staff";
    requireMutationCsrf?: boolean;
  },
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
  const requiredRole =
    options?.requireRole ?? (options?.requireStudent ? "student" : undefined);
  if (requiredRole && ctx.actor.role !== requiredRole) {
    throw new RequestError(403, "FORBIDDEN", "Bạn không có quyền truy cập.");
  }
  if (
    options?.requireMutationCsrf &&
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

  let raw: string;
  let parsed: unknown;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    parsed = JSON.parse(raw);
  } catch {
    throw new RequestError(400, "INVALID_REQUEST");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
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

  return parsed as Record<string, unknown>;
}

export async function ticketsGet(request: NextRequest): Promise<NextResponse> {
  try {
    const { ctx } = await authenticate(request);
    let query: ReturnType<typeof parseTicketListQuery>;
    try {
      query = parseTicketListQuery(request.nextUrl.searchParams);
    } catch {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const page = await listTickets(ctx, query);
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

export async function ticketsPost(request: NextRequest): Promise<NextResponse> {
  try {
    const { ctx } = await authenticate(request, {
      requireStudent: true,
      requireMutationCsrf: true,
    });
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const body = await readJsonObjectBody(request);
    const created = await createTicketDraft(ctx, body as TicketDraftInput);
    return jsonResponse(created, ctx.requestId, 201);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function ticketGet(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticate(request);
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (!UUID_RE.test(id)) {
      throw new TicketError("NOT_FOUND");
    }
    const ticket = await getTicket(ctx, id);
    return jsonResponse(ticket, ctx.requestId, 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function ticketPatch(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticate(request, {
      requireStudent: true,
      requireMutationCsrf: true,
    });
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (!UUID_RE.test(id)) {
      throw new TicketError("NOT_FOUND");
    }
    const body = await readJsonObjectBody(request);
    const updated = await editTicketDraft(ctx, id, body as TicketEditInput);
    return jsonResponse(updated, ctx.requestId, 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function ticketSubmissionPreviewPost(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticate(request, {
      requireStudent: true,
      requireMutationCsrf: true,
    });
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (!UUID_RE.test(id)) {
      throw new TicketError("NOT_FOUND");
    }
    const body = await readJsonObjectBody(request);
    let parsed: ReturnType<typeof parseTicketSubmissionPreviewInput>;
    try {
      parsed = parseTicketSubmissionPreviewInput(body);
    } catch {
      throw new TicketError("INVALID_INPUT");
    }
    const preview = await previewSubmission(ctx, id, parsed.expectedRevision);
    return jsonResponse(preview, ctx.requestId, 201);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function ticketSubmissionPost(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticate(request, {
      requireStudent: true,
      requireMutationCsrf: true,
    });
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (!UUID_RE.test(id)) {
      throw new TicketError("NOT_FOUND");
    }
    const body = await readJsonObjectBody(request);
    let parsed: ReturnType<typeof parseConfirmActionInput>;
    let idempotencyKey: string;
    try {
      idempotencyKey = parseIdempotencyKey(
        request.headers.get("idempotency-key") ?? "",
      );
      parsed = parseConfirmActionInput(body);
    } catch {
      throw new TicketError("INVALID_INPUT");
    }
    const submitted = await submitTicket(ctx, id, parsed, idempotencyKey);
    return jsonResponse(submitted, ctx.requestId, 201);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function ticketReplyDraftPost(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticate(request, {
      requireRole: "staff",
      requireMutationCsrf: true,
    });
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (!UUID_RE.test(id)) {
      throw new TicketError("NOT_FOUND");
    }
    const body = await readJsonObjectBody(request);
    const drafted = await draftTicketReply(ctx, id, body as ReplyDraftInput);
    return jsonResponse(drafted, ctx.requestId, 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function ticketReplyPreviewPost(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticate(request, {
      requireRole: "staff",
      requireMutationCsrf: true,
    });
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (!UUID_RE.test(id)) {
      throw new TicketError("NOT_FOUND");
    }
    const body = await readJsonObjectBody(request);
    const preview = await previewReply(ctx, id, body as ReplyPreviewInput);
    return jsonResponse(preview, ctx.requestId, 201);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function ticketReplyPost(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticate(request, {
      requireRole: "staff",
      requireMutationCsrf: true,
    });
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (!UUID_RE.test(id)) {
      throw new TicketError("NOT_FOUND");
    }
    const body = await readJsonObjectBody(request);
    let parsed: ReturnType<typeof parseConfirmActionInput>;
    let idempotencyKey: string;
    try {
      idempotencyKey = parseIdempotencyKey(
        request.headers.get("idempotency-key") ?? "",
      );
      parsed = parseConfirmActionInput(body);
    } catch {
      throw new TicketError("INVALID_INPUT");
    }
    const answered = await publishReply(ctx, id, parsed, idempotencyKey);
    return jsonResponse(answered, ctx.requestId, 201);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function ticketClosurePost(
  request: NextRequest,
  id: string,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticate(request, {
      requireRole: "student",
      requireMutationCsrf: true,
    });
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    if (!UUID_RE.test(id)) {
      throw new TicketError("NOT_FOUND");
    }
    const body = await readJsonObjectBody(request);
    let parsed: ReturnType<typeof parseTicketCloseInput>;
    let idempotencyKey: string;
    try {
      idempotencyKey = parseIdempotencyKey(
        request.headers.get("idempotency-key") ?? "",
      );
      parsed = parseTicketCloseInput(body);
    } catch {
      throw new TicketError("INVALID_INPUT");
    }
    const closed = await closeTicket(ctx, id, parsed, idempotencyKey);
    return jsonResponse(closed, ctx.requestId, 201);
  } catch (cause) {
    return handleFailure(cause);
  }
}
