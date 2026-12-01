import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { RequestContext } from "../contracts/identity.ts";
import {
  checkEligibility,
  getOwnAcademicProfile,
} from "./academic-eligibility.ts";
import { AcademicError } from "./academic-errors.ts";
import { readAuthConfig, validCsrf, type AuthConfig } from "./auth-config.ts";
import { resolveSession } from "./identity-access.ts";
import { SESSION_COOKIE } from "./next-adapter.ts";

const MAX_BODY_BYTES = 1024;
const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

class RequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message = "Yêu cầu không hợp lệ.") {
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
  if (cause instanceof AcademicError) {
    const statuses = {
      FORBIDDEN: 403,
      INVALID_INPUT: 422,
      CHECK_BUSY: 409,
      DEPENDENCY_UNAVAILABLE: 503,
    } as const;
    return errorResponse(statuses[cause.code], cause.code);
  }
  return errorResponse(503, "DEPENDENCY_UNAVAILABLE");
}

async function authenticateStudent(
  request: NextRequest,
): Promise<{ ctx: RequestContext; config: AuthConfig }> {
  const config = readAuthConfig();
  const ctx = await resolveSession(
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
  if (ctx.actor.role !== "student") {
    throw new RequestError(403, "FORBIDDEN", "Bạn không có quyền truy cập.");
  }
  return { ctx, config };
}

function hasDuplicateJsonKeys(raw: string): boolean {
  let i = 0;
  const skipWs = () => {
    while (i < raw.length && /\s/.test(raw[i]!)) i++;
  };
  const readStringSlice = (): string => {
    const start = i;
    i++;
    while (i < raw.length) {
      const ch = raw[i]!;
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i++;
        return raw.slice(start, i);
      }
      i++;
    }
    return raw.slice(start, i);
  };
  const visitValue = (): boolean => {
    skipWs();
    const ch = raw[i];
    if (ch === "{") {
      i++;
      skipWs();
      if (raw[i] === "}") {
        i++;
        return false;
      }
      const keys = new Set<string>();
      while (i < raw.length) {
        skipWs();
        const key = JSON.parse(readStringSlice()) as string;
        if (keys.has(key)) return true;
        keys.add(key);
        skipWs();
        i++;
        if (visitValue()) return true;
        skipWs();
        if (raw[i] === ",") {
          i++;
          continue;
        }
        if (raw[i] === "}") {
          i++;
          return false;
        }
        return false;
      }
      return false;
    }
    if (ch === "[") {
      i++;
      skipWs();
      if (raw[i] === "]") {
        i++;
        return false;
      }
      while (i < raw.length) {
        if (visitValue()) return true;
        skipWs();
        if (raw[i] === ",") {
          i++;
          continue;
        }
        if (raw[i] === "]") {
          i++;
          return false;
        }
        return false;
      }
      return false;
    }
    if (ch === '"') {
      readStringSlice();
      return false;
    }
    while (i < raw.length && !/[\s,\]\}]/.test(raw[i]!)) {
      i++;
    }
    return false;
  };
  return visitValue();
}

async function readStrictEmptyBody(request: NextRequest): Promise<void> {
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

  if (size === 0) return;

  if (
    !/^application\/json(?:\s*;|\s*$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  ) {
    throw new RequestError(400, "INVALID_REQUEST");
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
  if (hasDuplicateJsonKeys(raw)) {
    throw new RequestError(400, "INVALID_REQUEST");
  }
  if (Object.getOwnPropertyNames(parsed).length > 0) {
    throw new AcademicError("INVALID_INPUT");
  }
}

export async function academicProfileGet(
  request: NextRequest,
): Promise<NextResponse> {
  try {
    const { ctx } = await authenticateStudent(request);
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    const profile = await getOwnAcademicProfile(ctx);
    return jsonResponse(profile, ctx.requestId, 200);
  } catch (cause) {
    return handleFailure(cause);
  }
}

export async function eligibilityChecksPost(
  request: NextRequest,
): Promise<NextResponse> {
  try {
    const { ctx, config } = await authenticateStudent(request);
    if (
      request.headers.get("origin") !== config.appUrl.origin ||
      !validCsrf(
        ctx.sessionBindingHash,
        request.headers.get("x-csrf-token") ?? "",
        config,
      )
    ) {
      throw new RequestError(403, "FORBIDDEN", "Không thể xác thực yêu cầu.");
    }
    if (request.nextUrl.searchParams.size > 0) {
      throw new RequestError(400, "INVALID_REQUEST");
    }
    await readStrictEmptyBody(request);
    const check = await checkEligibility(ctx);
    return jsonResponse(check, ctx.requestId, 201);
  } catch (cause) {
    return handleFailure(cause);
  }
}
